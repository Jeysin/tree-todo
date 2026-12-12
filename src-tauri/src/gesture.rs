//! 触控板双指捏合（pinch）的跨平台补齐。
//!
//! 脑图（Mind Elixir）只认两种缩放输入：带 Ctrl/Cmd 的 `wheel`（桌面触控板捏合的
//! 标准映射）和触摸屏的两指 pointer。macOS 的 WKWebView 原生会把捏合转成
//! ctrl+wheel，而另外两端默认不会：
//! - Windows：wry 把 WebView2 的 `IsPinchZoomEnabled` 跟 `zoom_hotkeys_enabled`
//!   （默认 false）绑在一起，捏合手势在浏览器层就被丢弃，页面收不到任何事件；
//! - Linux：WebKitGTK 的捏合是原生整页缩放，不经过 DOM，页面同样收不到 ctrl+wheel。
//!
//! 这里把两端补齐成和 macOS 一致的效果：捏合 → 画布以手势中心为锚点缩放。

/// 安装当前平台的捏合手势桥接。macOS 原生支持，无需处理。
#[cfg(windows)]
pub fn install(window: &tauri::WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Settings3, ICoreWebView2Settings5,
    };
    use windows_core::Interface;

    let result = window.with_webview(|webview| {
        let controller = webview.controller();
        // Safety: with_webview 保证在 WebView2 的 UI 线程执行；这里只改 Settings，
        // 不把 COM 指针带出闭包。
        let applied = unsafe {
            (|| -> windows_core::Result<()> {
                let core = controller.CoreWebView2()?;
                let settings = core.Settings()?;
                // 触控板捏合在 Windows 上走的是「带 Ctrl 的滚轮」链路，
                // 必须保留 zoom control 打开，否则浏览器进程会直接吞掉手势；
                // 真正的整页缩放由前端在画布之外 preventDefault 拦住。
                settings.SetIsZoomControlEnabled(true)?;
                if let Ok(settings3) = settings.cast::<ICoreWebView2Settings3>() {
                    // 关掉浏览器级快捷键（Ctrl+±/Ctrl+0 等），避免绕过前端拦截缩放整页。
                    settings3.SetAreBrowserAcceleratorKeysEnabled(false)?;
                }
                if let Ok(pinch) = settings.cast::<ICoreWebView2Settings5>() {
                    pinch.SetIsPinchZoomEnabled(true)?;
                }
                Ok(())
            })()
        };
        if let Err(err) = applied {
            eprintln!("启用 WebView2 捏合手势失败: {err}");
        }
    });
    if let Err(err) = result {
        eprintln!("访问 WebView2 失败: {err}");
    }
}

/// Linux：拦截 WebKitGTK 的触控板捏合，转成带 Ctrl 的 wheel 事件派发给页面。
/// 手势由 GTK 在 DOM 之下处理，返回 Stop 阻止 WebKit 的整页缩放。
#[cfg(target_os = "linux")]
pub fn install(window: &tauri::WebviewWindow) {
    use gtk::gdk;
    use gtk::glib::Propagation;
    use gtk::prelude::*;
    use std::cell::Cell;
    use std::rc::Rc;

    let win = window.clone();
    let result = window.with_webview(move |webview| {
        let view = webview.inner();
        // 让 WebView 控件接收 GDK 触控板手势事件。
        view.add_events(gdk::EventMask::TOUCHPAD_GESTURE_MASK);

        let last_scale = Rc::new(Cell::new(1.0_f64));
        let win = win.clone();
        view.connect_event(move |_view, event| {
            if event.event_type() != gdk::EventType::TouchpadPinch {
                return Propagation::Proceed;
            }
            let Some(pinch) = event.downcast_ref::<gdk::EventTouchpadPinch>() else {
                return Propagation::Proceed;
            };
            // gdk 0.18 只暴露了语义不明确的 is_phase()，这里直接读 GDK 原始字段。
            let phase = unsafe {
                (*((pinch.as_ptr()) as *const gdk::ffi::GdkEventTouchpadPinch)).phase as i32
            };
            let scale = pinch.scale();
            if phase == gdk::ffi::GDK_TOUCHPAD_GESTURE_PHASE_BEGIN {
                last_scale.set(scale);
                return Propagation::Stop;
            }
            if phase != gdk::ffi::GDK_TOUCHPAD_GESTURE_PHASE_UPDATE {
                last_scale.set(1.0);
                return Propagation::Stop;
            }

            let prev = last_scale.replace(scale);
            if prev <= 0.0 || scale <= 0.0 {
                return Propagation::Stop;
            }
            let delta = (scale / prev).ln();
            if delta.abs() < 1e-4 {
                return Propagation::Stop;
            }
            let (x, y) = pinch.position();
            // 与 macOS 对齐：折算成 ctrl+wheel，复用脑图自己的 wheel 链路
            // （锚点、缩放上下限、视口持久化都不需要另写一套）。
            let delta_y = -delta * 100.0;
            let script = format!(
                "(()=>{{const el=document.elementFromPoint({x},{y});\
                 if(el)el.dispatchEvent(new WheelEvent('wheel',{{\
                 clientX:{x},clientY:{y},deltaY:{delta_y},ctrlKey:true,bubbles:true,cancelable:true}}));}})();"
            );
            let _ = win.eval(&script);
            Propagation::Stop
        });
    });
    if let Err(err) = result {
        eprintln!("安装触控板捏合手势失败: {err}");
    }
}

/// macOS：WKWebView 已原生把捏合映射为 ctrl+wheel，无需处理。
#[cfg(target_os = "macos")]
pub fn install(_window: &tauri::WebviewWindow) {}
