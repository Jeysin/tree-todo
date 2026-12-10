//! WebDAV 备份命令（docs/14 §5.8）：薄层，耗时操作放到 blocking 线程池。

use std::sync::Arc;

use tauri::State;

use crate::AppState;
use crate::backup::config::{BackupConfigInput, BackupConfigView};
use crate::backup::restore::{RestoreResult, RestoreStageResult};
use crate::backup::webdav::RemoteBackup;
use crate::backup::{BackupRunResult, BackupStatus, BackupTestResult};
use crate::error::{AppError, AppResult};

fn join_error(err: tauri::Error) -> AppError {
    AppError::BackupConfig(format!("备份任务执行失败: {err}"))
}

#[tauri::command]
pub fn get_backup_config(state: State<'_, AppState>) -> AppResult<BackupConfigView> {
    state.backup.config_view()
}

#[tauri::command]
pub fn save_backup_config(
    state: State<'_, AppState>,
    input: BackupConfigInput,
) -> AppResult<BackupConfigView> {
    state.backup.save_config(input)
}

#[tauri::command]
pub fn get_backup_status(state: State<'_, AppState>) -> AppResult<BackupStatus> {
    Ok(state.backup.status())
}

#[tauri::command]
pub async fn test_backup_connection(
    state: State<'_, AppState>,
    input: BackupConfigInput,
) -> AppResult<BackupTestResult> {
    let svc = Arc::clone(&state.backup);
    tauri::async_runtime::spawn_blocking(move || svc.test_connection(input))
        .await
        .map_err(join_error)?
}

#[tauri::command]
pub async fn backup_now(state: State<'_, AppState>) -> AppResult<BackupRunResult> {
    let svc = Arc::clone(&state.backup);
    tauri::async_runtime::spawn_blocking(move || svc.backup_now())
        .await
        .map_err(join_error)?
}

#[tauri::command]
pub async fn list_remote_backups(state: State<'_, AppState>) -> AppResult<Vec<RemoteBackup>> {
    let svc = Arc::clone(&state.backup);
    tauri::async_runtime::spawn_blocking(move || svc.list_remote())
        .await
        .map_err(join_error)?
}

#[tauri::command]
pub async fn restore_backup(
    state: State<'_, AppState>,
    file_name: String,
) -> AppResult<RestoreStageResult> {
    let svc = Arc::clone(&state.backup);
    tauri::async_runtime::spawn_blocking(move || svc.stage_restore(file_name))
        .await
        .map_err(join_error)?
}

#[tauri::command]
pub fn take_restore_result(state: State<'_, AppState>) -> Option<RestoreResult> {
    crate::backup::restore::take_result(state.docs.data_dir())
}
