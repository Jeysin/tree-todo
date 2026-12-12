use std::sync::{Arc, Mutex};

use tauri::menu::{IsMenuItem, Menu, MenuItem, MenuItemKind, PredefinedMenuItem, Submenu};
use tauri::{Emitter, Manager};
use tauri_plugin_window_state::StateFlags;

mod agents;
mod backup;
mod clipboard;
mod commands;
mod db;
mod error;
mod gesture;
mod global_db;
mod history;
mod model;
mod propagate;
mod runtime;
mod stats;
mod storage;

use backup::BackupService;
use db::Db;
use history::History;
use stats::StatsService;
use storage::DocStore;

/// 原生菜单里 File 菜单项的 id（前端监听事件做实际导出/导入）。
const MENU_EXPORT_ALL: &str = "export_all";
const MENU_IMPORT: &str = "import_bundle";
/// 系统菜单里的「检查更新…」（docs/08 §5）。
const MENU_CHECK_UPDATE: &str = "check_update";

/// 在系统菜单栏挂全局入口：File → 导出全部 / 导入；以及「检查更新…」
/// （macOS 应用名菜单，Windows Help 菜单）。macOS 是屏幕顶部菜单栏，Windows / Linux 是窗口菜单。
/// 语言由前端启动时同步过来（设置页切换语言后调用 `set_menu_language` 即时重建）。
fn create_menu(app: &tauri::AppHandle, lang: &str) -> tauri::Result<Menu<tauri::Wry>> {
    let en = lang == "en";
    let file_label = if en { "File" } else { "文件" };
    let export_label = if en {
        "Export All…"
    } else {
        "导出全部…"
    };
    let import_label = if en { "Import…" } else { "导入…" };
    let help_label = if en { "Help" } else { "帮助" };
    let check_update_label = if en {
        "Check for Updates…"
    } else {
        "检查更新…"
    };

    let menu = Menu::default(app)?;
    let export = MenuItem::with_id(
        app,
        MENU_EXPORT_ALL,
        export_label,
        true,
        Some("CmdOrCtrl+Shift+E"),
    )?;
    let import = MenuItem::with_id(
        app,
        MENU_IMPORT,
        import_label,
        true,
        Some("CmdOrCtrl+Shift+I"),
    )?;
    let separator = PredefinedMenuItem::separator(app)?;
    let items: [&dyn IsMenuItem<_>; 3] = [&export, &import, &separator];

    // 默认菜单里通常已有 File（Linux 没有），有就插到最前面，没有就自己建一个。
    let mut existing = None;
    for item in menu.items()? {
        if let MenuItemKind::Submenu(sub) = item
            && matches!(sub.text()?.as_str(), "File" | "文件")
        {
            existing = Some(sub);
            break;
        }
    }
    match existing {
        Some(sub) => sub.insert_items(&items, 0)?,
        None => {
            let sub = Submenu::with_items(app, file_label, true, &items)?;
            let index = if cfg!(target_os = "macos") { 1 } else { 0 };
            menu.insert(&sub, index)?;
        }
    }
    // 检查更新入口（docs/08 §5）：
    // - macOS：应用名菜单（第一项）里「关于」之后；
    // - Windows：原生菜单栏没有应用名菜单，放 Help 首项。
    let check_update = MenuItem::with_id(
        app,
        MENU_CHECK_UPDATE,
        check_update_label,
        true,
        None::<&str>,
    )?;
    // 用 cfg! 而不是 #[cfg]：让两个平台的分支都参与编译，交叉检查类型。
    if cfg!(target_os = "macos") {
        // 默认菜单的第一项就是应用名菜单（About / Services / Quit 所在）。
        if let Some(MenuItemKind::Submenu(app_menu)) = menu.items()?.into_iter().next() {
            app_menu.insert(&check_update, 1)?;
        }
    } else {
        let help = menu.items()?.into_iter().find(|item| match item {
            MenuItemKind::Submenu(sub) => {
                matches!(sub.text().as_deref(), Ok("Help") | Ok("帮助"))
            }
            _ => false,
        });
        match help {
            Some(MenuItemKind::Submenu(sub)) => sub.insert(&check_update, 0)?,
            _ => {
                let items: [&dyn IsMenuItem<_>; 1] = [&check_update];
                let sub = Submenu::with_items(app, help_label, true, &items)?;
                menu.append(&sub)?;
            }
        }
    }
    Ok(menu)
}

fn install_menu(app: &tauri::App) -> tauri::Result<()> {
    let menu = create_menu(app.handle(), "zh")?;
    app.set_menu(menu)?;
    Ok(())
}

/// 前端启动 / 切换语言时同步原生菜单文案（仅 macOS 有窗口外菜单栏）。
#[tauri::command]
fn set_menu_language(app: tauri::AppHandle, lang: String) -> Result<(), crate::error::AppError> {
    if !cfg!(target_os = "macos") {
        return Ok(());
    }
    let menu = create_menu(&app, &lang)
        .map_err(|e| crate::error::AppError::Io(std::io::Error::other(e)))?;
    app.set_menu(menu)
        .map_err(|e| crate::error::AppError::Io(std::io::Error::other(e)))?;
    Ok(())
}

/// 当前打开的文档（切换文档 = 替换连接 + 清空撤销历史）。
pub struct CurrentDoc {
    pub id: String,
    pub db: Db,
}

/// 全局状态：当前文档 + 撤销历史 + 多文档仓库 + 节点剪贴板。
/// 领域红线（AGENTS.md）：所有数据变更必须经此数据层，状态传播只在这里发生。
pub struct AppState {
    pub current: Mutex<CurrentDoc>,
    pub history: Mutex<History>,
    pub docs: DocStore,
    /// 应用内节点剪贴板（结构化子树快照）。切换文档时**不清空**，以支持跨文档粘贴；
    /// 进程退出即失效，属于内存态，不落库。
    pub clipboard: Mutex<Option<clipboard::Clipboard>>,
    /// 本地回执服务 + 运行映射（docs/06 §6.3）。
    pub runtime: Arc<runtime::RuntimeState>,
    /// 全局统计（docs/10）：热力图数据，派生自各文档库，可随时重建。
    pub stats: Arc<StatsService>,
    /// WebDAV 数据备份（docs/14）。
    pub backup: Arc<BackupService>,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        // 窗口状态（docs/04 §2）：记忆主窗口位置 / 尺寸 / 最大化状态，重启后恢复。
        // 只保存这三项：可见性与窗口装饰由代码固定，全屏不是本应用功能。
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED,
                )
                .build(),
        )
        // 自动更新（docs/08）：检查 / 下载 / 验签 / 安装，以及安装后的重启。
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            // 主窗口：从配置移到代码里创建，便于按需追加 WebView2 参数。
            // 验收钩子：设置 TREE_TODO_CDP_PORT 后开启远程调试（仅本机验收用，不设则与默认完全一致）。
            let mut win = tauri::WebviewWindowBuilder::new(
                app,
                "main",
                tauri::WebviewUrl::App("index.html".into()),
            )
            .title("Tree Todo")
            .inner_size(1280.0, 800.0)
            .min_inner_size(800.0, 600.0)
            // 先隐藏创建：等 window-state 插件在窗口 ready 时恢复上次的位置与尺寸后再显示，
            // 避免启动瞬间闪一下默认大小（首次启动没有存档时按默认尺寸显示）。
            .visible(false);
            // Windows / Linux 使用前端自绘标题栏（品牌 + 菜单 + 窗口按钮），
            // 因此去掉原生标题栏；macOS 保留系统标题栏与屏幕顶部菜单。
            #[cfg(not(target_os = "macos"))]
            {
                win = win.decorations(false).shadow(true);
            }
            // Windows：WebView2 默认禁止捏合缩放（wry 把它绑在 zoom_hotkeys_enabled 上）。
            // 创建时先打开，保证首次导航前手势通道就是通的；整页 Ctrl+滚轮缩放在
            // gesture::install 里再单独关掉，避免缩掉整个界面。
            #[cfg(windows)]
            {
                win = win.zoom_hotkeys_enabled(true);
            }
            if let Ok(port) = std::env::var("TREE_TODO_CDP_PORT")
                && let Ok(port) = port.trim().parse::<u32>()
                && port > 0
            {
                win = win.additional_browser_args(&format!(
                    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --remote-debugging-port={port}"
                ));
            }
            let window = win.build()?;
            // 触控板捏合 -> 画布缩放（Windows / Linux；macOS 原生已支持）。
            gesture::install(&window);
            window.show()?;

            // Windows / Linux 不安装窗口内原生菜单栏：原生菜单无法与标题栏合并成一行，
            // 全局菜单由前端自绘标题栏承接；macOS 保留系统顶部菜单栏。
            if cfg!(target_os = "macos")
                && let Err(err) = install_menu(app)
            {
                eprintln!("初始化系统菜单失败: {err}");
            }
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            // 恢复换装必须在任何文档连接 / 统计线程启动之前（docs/14 §5.6）。
            if let Some(result) = backup::restore::apply_pending(&data_dir) {
                eprintln!(
                    "启动恢复换装：{} {}",
                    if result.ok { "成功" } else { "失败" },
                    result.message
                );
            }
            let docs = DocStore::new(data_dir.clone());
            let idx = docs.ensure()?;
            // 回收站自动清理（v0.6）：启动时按索引里的保留天数清理一次，之后每小时随
            // expire_loop 再扫一遍；0 表示用户关闭了自动清理。
            if let Err(err) = docs.purge_expired_trash(idx.trash_retention_days) {
                eprintln!("回收站自动清理失败: {err}");
            }
            let current_id = idx
                .last_opened
                .clone()
                .or_else(|| idx.documents.first().map(|d| d.id.clone()))
                .ok_or_else(|| std::io::Error::other("没有可用文档"))?;
            let db_path = docs.db_path(&current_id);
            let db = Db::open(&db_path)?;
            db::exec::reconcile(&db.conn)?;
            let runtime = runtime::start(app.handle().clone(), data_dir.clone(), idx.mcp_enabled)
                .map_err(|e| std::io::Error::other(e.to_string()))?;

            // 全局统计（docs/10）：派生数据，初始化失败不阻止应用启动，降级到内存库。
            let stats = match StatsService::new(docs.clone()) {
                Ok(service) => service,
                Err(err) => {
                    eprintln!("全局统计服务初始化失败，降级为内存库: {err}");
                    StatsService::in_memory(docs.clone())
                        .map_err(|e| std::io::Error::other(e.to_string()))?
                }
            };
            stats.set_current(&current_id);

            // WebDAV 备份服务（docs/14）：只做配置 / 调度 / 手动入口。
            let backup = BackupService::new(app.handle().clone(), docs.clone());

            app.manage(AppState {
                current: Mutex::new(CurrentDoc {
                    id: current_id,
                    db,
                }),
                history: Mutex::new(History::new()),
                docs,
                clipboard: Mutex::new(None),
                runtime,
                stats: Arc::clone(&stats),
                backup: Arc::clone(&backup),
            });

            // 后台补齐其余文档的迁移（docs/06 §7.6），完成后再做统计全量对账。
            // 顺序很重要：迁移会补齐 completed_at 等列，统计服务不能抢在它前面读旧 schema。
            let docs2 = app.state::<AppState>().docs.clone();
            let stats2 = Arc::clone(&stats);
            std::thread::spawn(move || {
                migrate_remaining(&docs2);
                match stats2.sync_all() {
                    Ok(summary) => eprintln!(
                        "全局统计对账完成：{} 个文档，跳过 {} 个",
                        summary.synced, summary.skipped
                    ),
                    Err(err) => eprintln!("全局统计对账失败: {err}"),
                }
                stats2.mark_initial_sync_done();
            });
            stats.start();
            backup.start();

            // 24h 过期收口线程（docs/06 v2 D32）：每小时扫一遍所有文档，
            // dispatched 超过 24h 的 run 收口为 cancelled·expired（无节点投影，无需通知）。
            let docs3 = app.state::<AppState>().docs.clone();
            std::thread::spawn(move || expire_loop(&docs3));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            set_menu_language,
            commands::get_tree,
            commands::create_node,
            commands::update_content,
            commands::update_note,
            commands::toggle_status,
            commands::delete_node,
            commands::move_node,
            commands::set_collapsed,
            commands::expand_nodes,
            commands::collapse_all,
            commands::undo,
            commands::redo,
            commands::copy_nodes,
            commands::cut_nodes,
            commands::paste_nodes,
            commands::clipboard_info,
            commands::list_trash,
            commands::restore_trash,
            commands::purge_trash,
            commands::empty_trash,
            commands::archive_document,
            commands::archive_folder,
            commands::list_archive,
            commands::restore_archive,
            commands::list_documents,
            commands::create_document,
            commands::rename_document,
            commands::delete_document,
            commands::create_folder,
            commands::rename_folder,
            commands::move_folder,
            commands::move_document,
            commands::get_settings,
            commands::get_os_scroll_natural,
            commands::set_trash_retention_days,
            commands::set_prompt_constraints,
            commands::delete_folder,
            commands::switch_document,
            commands::get_current_document,
            commands::export_document,
            commands::export_folder,
            commands::export_all,
            commands::import_bundle,
            commands::copy_prompt,
            commands::preview_prompt,
            commands::list_runs,
            commands::get_run,
            commands::close_run,
            commands::accept_run,
            commands::reject_run,
            commands::accept_node,
            commands::dismiss_node,
            commands::exec_counts,
            commands::list_pending_reviews,
            commands::purge_runs,
            commands::open_path,
            commands::copy_text,
            commands::read_clipboard_text,
            commands::get_mcp_config,
            commands::set_mcp_enabled,
            commands::reset_mcp_token,
            commands::get_overview,
            commands::get_overview_day,
            commands::get_overview_today,
            commands::rebuild_overview,
            commands::get_backup_config,
            commands::save_backup_config,
            commands::test_backup_connection,
            commands::backup_now,
            commands::get_backup_status,
            commands::list_remote_backups,
            commands::restore_backup,
            commands::take_restore_result,
        ])
        .on_menu_event(|app, event| match event.id().as_ref() {
            MENU_EXPORT_ALL => {
                let _ = app.emit("menu:export-all", ());
            }
            MENU_IMPORT => {
                let _ = app.emit("menu:import", ());
            }
            MENU_CHECK_UPDATE => {
                let _ = app.emit("menu:check-update", ());
            }
            _ => {}
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

/// 后台补齐其余文档的 schema 迁移（docs/06 §7.6）。
///
/// 只迁移「还没到当前 schema」的文档；单个文档失败不影响其它文档，
/// 失败信息写日志，等用户切到那个文档时再重试（那时会走同步迁移路径）。
fn migrate_remaining(docs: &DocStore) {
    let Ok(idx) = docs.load_index() else {
        return;
    };
    for doc in &idx.documents {
        let path = docs.db_path(&doc.id);
        if !path.exists() {
            continue;
        }
        match Db::open(&path) {
            Ok(_db) => {
                // 打开即完成迁移；立即 drop，避免长期占用文件句柄。
            }
            Err(e) => {
                eprintln!("迁移文档 {} 失败: {e}", doc.id);
            }
        }
    }
}

/// 24h 过期收口（docs/06 v2 D32）：每小时扫一遍所有文档库，
/// 把 dispatched 超过 24h 的 run 收口为 cancelled·expired。
fn expire_loop(docs: &DocStore) {
    loop {
        std::thread::sleep(std::time::Duration::from_secs(3600));
        let cutoff = (chrono::Utc::now() - chrono::Duration::hours(24)).to_rfc3339();
        let Ok(idx) = docs.load_index() else {
            continue;
        };
        // 回收站自动清理也搭这班每小时的车（启动时已清理过一次）。
        if let Err(e) = docs.purge_expired_trash(idx.trash_retention_days) {
            eprintln!("回收站自动清理失败: {e}");
        }
        for doc in &idx.documents {
            let path = docs.db_path(&doc.id);
            if !path.exists() {
                continue;
            }
            let Ok(conn) = rusqlite::Connection::open(&path) else {
                continue;
            };
            let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
            match db::runs::expire_dispatched(&conn, &cutoff) {
                Ok(0) => {}
                Ok(n) => eprintln!("文档 {} 过期收口 {n} 条 dispatched run", doc.id),
                Err(e) => eprintln!("文档 {} 过期扫描失败: {e}", doc.id),
            }
        }
    }
}
