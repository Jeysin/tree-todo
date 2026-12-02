//! 归档命令（v2.2）：归档只是索引元数据标记，不移动文件、不切换当前文档、
//! 不影响编辑与总览统计。恢复仅清除标记。

use tauri::State;

use crate::error::AppResult;
use crate::model::{ArchiveItem, DocIndex};
use crate::AppState;

/// 归档文档：写入 `archivedAt`；已归档 / 已随目录归档时幂等返回。
#[tauri::command]
pub fn archive_document(state: State<'_, AppState>, id: String) -> AppResult<DocIndex> {
    state.docs.archive_document(&id)
}

/// 归档目录：整棵子树隐藏为一个归档条目，并收编子树内已有的独立归档标记。
#[tauri::command]
pub fn archive_folder(state: State<'_, AppState>, id: String) -> AppResult<DocIndex> {
    state.docs.archive_folder(&id)
}

/// 归档页列表（文档 + 目录，按归档时间倒序）。
#[tauri::command]
pub fn list_archive(state: State<'_, AppState>) -> AppResult<Vec<ArchiveItem>> {
    state.docs.archive_list()
}

/// 从归档恢复文档或目录（只清除归档标记）。
#[tauri::command]
pub fn restore_archive(state: State<'_, AppState>, id: String) -> AppResult<DocIndex> {
    state.docs.restore_archive(&id)
}
