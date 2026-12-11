//! 多文档 / 目录命令（docs/05 M3、v0.5 目录层级）：列表 / 新建 / 重命名 / 删除 / 切换。

use tauri::State;

use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::model::{AppSettings, DocIndex, DocMeta, FolderMeta};
use crate::{AppState, CurrentDoc};

#[tauri::command]
pub fn list_documents(state: State<'_, AppState>) -> AppResult<DocIndex> {
    state.docs.load_index()
}

/// 新建文档；`folder_id` 为空表示放在根层级。
#[tauri::command]
pub fn create_document(
    state: State<'_, AppState>,
    name: String,
    folder_id: Option<String>,
) -> AppResult<DocMeta> {
    state.docs.create(&name, folder_id)
}

#[tauri::command]
pub fn rename_document(state: State<'_, AppState>, id: String, name: String) -> AppResult<DocMeta> {
    state.docs.rename(&id, &name)
}

/// 新建目录；`parent_id` 为空表示放在根层级。
#[tauri::command]
pub fn create_folder(
    state: State<'_, AppState>,
    name: String,
    parent_id: Option<String>,
) -> AppResult<FolderMeta> {
    state.docs.create_folder(&name, parent_id)
}

#[tauri::command]
pub fn rename_folder(
    state: State<'_, AppState>,
    id: String,
    name: String,
) -> AppResult<FolderMeta> {
    state.docs.rename_folder(&id, &name)
}

/// 把文档移动到目录并指定同级位置（folder_id = None 表示根层级；
/// position = None 时放到目标同级最上方）。
#[tauri::command]
pub fn move_document(
    state: State<'_, AppState>,
    id: String,
    folder_id: Option<String>,
    position: Option<f64>,
) -> AppResult<DocMeta> {
    state.docs.move_document(&id, folder_id, position)
}

/// 把目录移动到另一个目录并指定同级位置（parent_id = None 表示根层级）；
/// 禁止移进自身子树。
#[tauri::command]
pub fn move_folder(
    state: State<'_, AppState>,
    id: String,
    parent_id: Option<String>,
    position: Option<f64>,
) -> AppResult<FolderMeta> {
    state.docs.move_folder(&id, parent_id, position)
}

/// 设置页快照：回收站阈值 + Prompt 约束（含内置默认，供「恢复默认」用）。
fn settings_snapshot(state: &State<'_, AppState>) -> AppResult<AppSettings> {
    Ok(AppSettings {
        trash_retention_days: state.docs.trash_retention_days()?,
        prompt_constraints: state.docs.prompt_constraints()?,
        default_prompt_constraints: crate::agents::DEFAULT_PROMPT_CONSTRAINTS.to_string(),
    })
}

/// 应用设置（设置页读取）。
#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> AppResult<AppSettings> {
    settings_snapshot(&state)
}

/// 修改回收站保留天数并立即清理过期条目（0 = 不自动清理）。
#[tauri::command]
pub fn set_trash_retention_days(state: State<'_, AppState>, days: u32) -> AppResult<AppSettings> {
    if days > 3650 {
        return Err(AppError::BadRequest("保留天数需在 0–3650 之间".into()));
    }
    state.docs.set_trash_retention_days(days)?;
    state.docs.purge_expired_trash(days)?;
    settings_snapshot(&state)
}

/// 修改「复制 Prompt」末尾的约束段（docs/06 §5.1）。
///
/// 空文本 = 恢复默认：约束段永远存在，用户改的是内容而不是「有没有」。
/// 每行一条，渲染时统一加 `- ` 前缀；用户自己写的列表符号会被去掉。
#[tauri::command]
pub fn set_prompt_constraints(state: State<'_, AppState>, text: String) -> AppResult<AppSettings> {
    let count = text.chars().count();
    if count > crate::agents::MAX_PROMPT_CONSTRAINTS_CHARS {
        return Err(AppError::BadRequest(format!(
            "约束最多 {} 个字符（当前 {count}）",
            crate::agents::MAX_PROMPT_CONSTRAINTS_CHARS
        )));
    }
    state.docs.set_prompt_constraints(&text)?;
    settings_snapshot(&state)
}

/// 删除目录：目录与子目录移除，里面的文档移入回收站（可恢复）。
#[tauri::command]
pub fn delete_folder(state: State<'_, AppState>, id: String) -> AppResult<DocIndex> {
    let (_, doc_ids) = state.docs.folder_subtree_ids(&id)?;
    let mut cur = state.current.lock().expect("current doc mutex poisoned");

    // 当前文档就在待删除目录里：先切到别的文档，避免 Windows 下文件被占用。
    if doc_ids.contains(&cur.id) {
        let index = state.docs.load_index()?;
        let next = index
            .documents
            .iter()
            .find(|d| !doc_ids.contains(&d.id))
            .map(|d| d.id.clone())
            .ok_or(AppError::LastDocument)?;
        let db = Db::open(&state.docs.db_path(&next))?;
        *cur = CurrentDoc { id: next, db };
        state
            .history
            .lock()
            .expect("history mutex poisoned")
            .clear();
    }

    let idx = state.docs.delete_folder(&id)?;
    // 目录内文档整体进回收站：它们的历史必须立即从总览消失（docs/10 决策 3）。
    if let Err(err) = state.stats.sync_all() {
        eprintln!("删除目录后同步总览失败: {err}");
    }
    Ok(idx)
}

/// 删除文档：移入文档回收站（至少保留一个活动文档）。若删的是当前文档，先关闭连接再切换。
#[tauri::command]
pub fn delete_document(state: State<'_, AppState>, id: String) -> AppResult<DocIndex> {
    let mut cur = state.current.lock().expect("current doc mutex poisoned");
    let index = state.docs.load_index()?;
    let is_current = cur.id == id;

    // Windows 下不能 rename 正在打开的 SQLite 文件，先切换连接再移动文件。
    if is_current {
        let next = index
            .documents
            .iter()
            .find(|d| d.id != id)
            .map(|d| d.id.clone())
            .ok_or(AppError::LastDocument)?;
        let db = Db::open(&state.docs.db_path(&next))?;
        *cur = CurrentDoc { id: next, db };
        state
            .history
            .lock()
            .expect("history mutex poisoned")
            .clear();
    }

    let mut idx = state.docs.trash(&id)?;
    if is_current {
        idx.last_opened = Some(cur.id.clone());
        state.docs.set_last_opened(&cur.id)?;
    }
    // 进回收站 = 该文档全部完成记录从总览移除；恢复后会自动回来。
    if let Err(err) = state.stats.sync_all() {
        eprintln!("移入回收站后同步总览失败: {err}");
    }
    Ok(idx)
}

/// 切换当前文档：打开新连接、清空撤销历史、记录 last_opened。
#[tauri::command]
pub fn switch_document(state: State<'_, AppState>, id: String) -> AppResult<()> {
    let path = state.docs.db_path(&id);
    let new_db = Db::open(&path)?;
    crate::db::exec::reconcile(&new_db.conn)?;
    let mut cur = state.current.lock().expect("current doc mutex poisoned");
    if cur.id == id {
        return Ok(());
    }
    *cur = CurrentDoc {
        id: id.clone(),
        db: new_db,
    };
    state
        .history
        .lock()
        .expect("history mutex poisoned")
        .clear();
    state.docs.set_last_opened(&id)?;
    // 后台巡检只盯当前文档：切过来先告诉统计服务（docs/10 §4.7）。
    state.stats.set_current(&id);
    Ok(())
}

#[tauri::command]
pub fn get_current_document(state: State<'_, AppState>) -> AppResult<DocMeta> {
    let cur = state.current.lock().expect("current doc mutex poisoned");
    let idx = state.docs.load_index()?;
    idx.documents
        .into_iter()
        .find(|d| d.id == cur.id)
        .ok_or_else(|| AppError::NodeNotFound(format!("文档 {}", cur.id)))
}
