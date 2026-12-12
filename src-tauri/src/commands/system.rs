//! 系统环境读取（只读，不涉及任何用户数据）。

/// 系统「滚动方向」是否为自然滚动（内容跟随手指）。
///
/// 树形画布的「自然（Mac 风）」平移需要知道 wheel delta 与手指方向的对应关系：
/// 自然滚动时 delta 与手指反向，传统滚动时同向。读取失败时回退到各平台默认值
/// （Windows = 传统，macOS / Linux = 自然）。
#[tauri::command]
pub fn get_os_scroll_natural() -> bool {
    platform::natural_scroll()
}

#[cfg(target_os = "windows")]
mod platform {
    use winreg::RegKey;
    use winreg::enums::HKEY_CURRENT_USER;

    pub fn natural_scroll() -> bool {
        // HKCU\Software\Microsoft\Windows\CurrentVersion\PrecisionTouchPad\ScrollDirection
        // 0 = 标准（传统滚动），非 0 = 反向（自然滚动）。
        RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey(r"Software\Microsoft\Windows\CurrentVersion\PrecisionTouchPad")
            .and_then(|key| key.get_value::<u32, _>("ScrollDirection"))
            .map(|value| value != 0)
            .unwrap_or(false)
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use std::process::Command;

    pub fn natural_scroll() -> bool {
        // com.apple.swipescrolldirection：1 / true = 自然滚动（macOS 默认）。
        Command::new("defaults")
            .args(["read", "-g", "com.apple.swipescrolldirection"])
            .output()
            .ok()
            .filter(|out| out.status.success())
            .and_then(|out| String::from_utf8(out.stdout).ok())
            .map(|text| matches!(text.trim(), "1" | "true" | "YES"))
            .unwrap_or(true)
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use std::process::Command;

    pub fn natural_scroll() -> bool {
        // GNOME（Ubuntu 基线）的触控板自然滚动开关；读不到时按桌面默认（自然）。
        let output = Command::new("gsettings")
            .args([
                "get",
                "org.gnome.desktop.peripherals.touchpad",
                "natural-scroll",
            ])
            .output();
        if let Ok(out) = output
            && out.status.success()
        {
            return String::from_utf8_lossy(&out.stdout).trim() != "false";
        }
        true
    }
}

#[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
mod platform {
    pub fn natural_scroll() -> bool {
        true
    }
}
