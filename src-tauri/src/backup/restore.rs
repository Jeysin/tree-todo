//! 恢复（docs/14 §5.6）：下载校验 + 暂存 + 重启后启动最早期换装。
//!
//! 触发约束：只有用户手动调用 `restore_backup` 才会写入 `pending.json`；
//! 启动路径只处理「已存在的待换装标记」，绝不会主动从远端拉取数据。

use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use chrono::Utc;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zip::ZipArchive;

use crate::backup::config::BackupItems;
use crate::backup::pack::{
    BACKUP_FORMAT, BACKUP_VERSION, Manifest, index_schema_limit, quick_check_db,
};
use crate::backup::webdav::WebdavClient;
use crate::error::{AppError, AppResult};
use crate::model::DocIndex;
use crate::storage::DocStore;

const PENDING_VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestorePending {
    pub version: u32,
    pub staging_dir: PathBuf,
    pub file_name: String,
    pub created_at: String,
    pub items: BackupItems,
    /// staged = 已下载校验完成；applying = 正在换装。
    pub phase: String,
    pub safety_dir: Option<PathBuf>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreResult {
    pub ok: bool,
    pub file_name: String,
    pub applied_at: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreStageResult {
    pub file_name: String,
    pub created_at: String,
    pub items: BackupItems,
}

fn restore_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("restore")
}

fn pending_path(data_dir: &Path) -> PathBuf {
    restore_dir(data_dir).join("pending.json")
}

fn result_path(data_dir: &Path) -> PathBuf {
    restore_dir(data_dir).join("last-result.json")
}

pub fn has_pending(data_dir: &Path) -> bool {
    pending_path(data_dir).exists()
}

fn write_json<T: Serialize>(path: &Path, value: &T) -> AppResult<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let raw = serde_json::to_string_pretty(value)
        .map_err(|e| AppError::BackupFormat(format!("JSON 序列化失败: {e}")))?;
    let tmp = path.with_extension("json.tmp");
    {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(raw.as_bytes())?;
        f.sync_all()?;
    }
    fs::rename(&tmp, path)?;
    Ok(())
}

fn write_result(data_dir: &Path, result: &RestoreResult) {
    let _ = write_json(&result_path(data_dir), result);
}

/// 启动后由前端调用一次：读取并删除换装结果。
pub fn take_result(data_dir: &Path) -> Option<RestoreResult> {
    let path = result_path(data_dir);
    if !path.exists() {
        return None;
    }
    let raw = fs::read_to_string(&path).ok();
    let _ = fs::remove_file(&path);
    raw.and_then(|s| serde_json::from_str(&s).ok())
}

fn safe_entry(path: &str) -> bool {
    if path.contains("..") || path.contains('\\') || path.starts_with('/') {
        return false;
    }
    if path == "documents.json" || path == "mcp.json" {
        return true;
    }
    let (prefix, rest) = if let Some(rest) = path.strip_prefix("docs/") {
        ("docs/", rest)
    } else if let Some(rest) = path.strip_prefix("trash/") {
        ("trash/", rest)
    } else {
        return false;
    };
    let Some(name) = rest.strip_suffix(".db") else {
        return false;
    };
    !prefix.is_empty()
        && !name.is_empty()
        && !name.contains('/')
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn read_json_entry<T: DeserializeOwned>(
    archive: &mut ZipArchive<fs::File>,
    name: &str,
) -> AppResult<T> {
    let mut entry = archive
        .by_name(name)
        .map_err(|_| AppError::BackupFormat(format!("备份包缺少 {name}")))?;
    let mut raw = String::new();
    entry
        .read_to_string(&mut raw)
        .map_err(|e| AppError::BackupFormat(format!("读取 {name} 失败: {e}")))?;
    serde_json::from_str(&raw).map_err(|e| AppError::BackupFormat(format!("{name} 解析失败: {e}")))
}

/// 下载一个远程备份包并校验、解压到暂存区，写入待换装标记。
pub fn stage_restore(
    data_dir: &Path,
    client: &WebdavClient,
    file_name: &str,
) -> AppResult<RestoreStageResult> {
    let base = Path::new(file_name)
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| AppError::BackupFormat("备份文件名不合法".into()))?;
    if base != file_name || !file_name.ends_with(".zip") {
        return Err(AppError::BackupFormat("备份文件名不合法".into()));
    }
    if has_pending(data_dir) {
        return Err(AppError::BackupBusy);
    }

    let root = restore_dir(data_dir);
    fs::create_dir_all(&root)?;
    let staging = root.join(format!("staging-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&staging)?;
    let download = root.join(format!("download-{}.zip", uuid::Uuid::new_v4()));

    let manifest = match extract_and_verify(client, file_name, &download, &staging) {
        Ok(manifest) => manifest,
        Err(err) => {
            let _ = fs::remove_file(&download);
            let _ = fs::remove_dir_all(&staging);
            return Err(err);
        }
    };
    let _ = fs::remove_file(&download);

    let pending = RestorePending {
        version: PENDING_VERSION,
        staging_dir: staging.clone(),
        file_name: file_name.to_string(),
        created_at: Utc::now().to_rfc3339(),
        items: manifest.included,
        phase: "staged".to_string(),
        safety_dir: None,
    };
    if let Err(err) = write_json(&pending_path(data_dir), &pending) {
        let _ = fs::remove_dir_all(&staging);
        return Err(err);
    }
    Ok(RestoreStageResult {
        file_name: pending.file_name,
        created_at: pending.created_at,
        items: pending.items,
    })
}

fn extract_and_verify(
    client: &WebdavClient,
    file_name: &str,
    download: &Path,
    staging: &Path,
) -> AppResult<Manifest> {
    client.download(file_name, download)?;
    let file = fs::File::open(download)?;
    let mut archive = ZipArchive::new(file)
        .map_err(|e| AppError::BackupFormat(format!("备份包不是有效的 zip: {e}")))?;
    let manifest: Manifest = read_json_entry(&mut archive, "manifest.json")?;
    if manifest.format != BACKUP_FORMAT {
        return Err(AppError::BackupFormat("不是 tree-todo 备份包".into()));
    }
    if manifest.version > BACKUP_VERSION {
        return Err(AppError::BackupFormat(format!(
            "备份包版本过高（v{}），请先升级应用",
            manifest.version
        )));
    }
    if !manifest.included.any() {
        return Err(AppError::BackupFormat("备份包未包含任何数据项".into()));
    }

    let mut seen = std::collections::HashSet::new();
    let mut has_docs = false;
    for mf in &manifest.files {
        if !safe_entry(&mf.path) {
            return Err(AppError::BackupFormat(format!(
                "备份包含不安全路径: {}",
                mf.path
            )));
        }
        if !seen.insert(mf.path.clone()) {
            return Err(AppError::BackupFormat(format!(
                "备份包含重复文件: {}",
                mf.path
            )));
        }
        if mf.path.starts_with("docs/") {
            has_docs = true;
        }
        let mut entry = archive
            .by_name(&mf.path)
            .map_err(|_| AppError::BackupFormat(format!("备份包缺少 {}", mf.path)))?;
        if entry.size() != mf.size {
            return Err(AppError::BackupFormat(format!(
                "{} 大小不一致（期望 {}，实际 {}）",
                mf.path,
                mf.size,
                entry.size()
            )));
        }
        let dest = staging.join(&mf.path);
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut out = fs::File::create(&dest)?;
        let mut hasher = Sha256::new();
        let mut total = 0u64;
        let mut buf = [0u8; 64 * 1024];
        loop {
            let n = entry
                .read(&mut buf)
                .map_err(|e| AppError::BackupFormat(format!("解压 {} 失败: {e}", mf.path)))?;
            if n == 0 {
                break;
            }
            hasher.update(&buf[..n]);
            out.write_all(&buf[..n])?;
            total += n as u64;
        }
        out.sync_all()?;
        let digest = format!("{:x}", hasher.finalize());
        if total != mf.size || digest != mf.sha256 {
            return Err(AppError::BackupFormat(format!(
                "{} 校验失败，备份包可能已损坏",
                mf.path
            )));
        }
    }

    if !seen.contains("documents.json") {
        return Err(AppError::BackupFormat("备份包缺少 documents.json".into()));
    }
    if manifest.included.documents && !has_docs {
        return Err(AppError::BackupFormat("备份包缺少文档数据".into()));
    }

    let index: DocIndex = serde_json::from_str(
        &fs::read_to_string(staging.join("documents.json"))
            .map_err(|e| AppError::BackupFormat(format!("读取 documents.json 失败: {e}")))?,
    )
    .map_err(|e| AppError::BackupFormat(format!("documents.json 解析失败: {e}")))?;
    if index.schema_version > index_schema_limit() {
        return Err(AppError::BackupFormat(
            "备份索引来自更高版本，请先升级应用".into(),
        ));
    }

    if manifest.included.documents {
        for doc in &index.documents {
            let path = staging.join("docs").join(format!("{}.db", doc.id));
            if !path.exists() {
                return Err(AppError::BackupFormat(format!(
                    "备份包缺少文档 {} 的数据文件",
                    doc.id
                )));
            }
        }
    }
    if manifest.included.trash {
        let trash_ids: Vec<&str> = index
            .trash
            .iter()
            .map(|d| d.id.as_str())
            .chain(
                index
                    .trash_folders
                    .iter()
                    .flat_map(|f| f.documents.iter().map(|d| d.id.as_str())),
            )
            .collect();
        for id in trash_ids {
            let path = staging.join("trash").join(format!("{id}.db"));
            if !path.exists() {
                return Err(AppError::BackupFormat(format!(
                    "备份包缺少回收站文档 {id} 的数据文件"
                )));
            }
        }
    }

    for mf in &manifest.files {
        if mf.path.starts_with("docs/") || mf.path.starts_with("trash/") {
            quick_check_db(&staging.join(&mf.path))?;
        }
    }
    if manifest.included.mcp_credentials && staging.join("mcp.json").exists() {
        let raw = fs::read_to_string(staging.join("mcp.json"))?;
        let _: serde_json::Value = serde_json::from_str(&raw)
            .map_err(|e| AppError::BackupFormat(format!("mcp.json 解析失败: {e}")))?;
    }
    Ok(manifest)
}

fn safety_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("backups").join(format!(
        "pre-restore-{}",
        Utc::now().format("%Y%m%d-%H%M%S%3f")
    ))
}

fn copy_if_exists(from: &Path, to: &Path) {
    if from.exists() {
        let _ = fs::create_dir_all(to.parent().unwrap_or(to));
        let _ = fs::copy(from, to);
    }
}

/// 回滚到安全快照；只动恢复涉及的项。
fn rollback(data_dir: &Path, safety: &Path, items: &BackupItems) {
    if items.documents {
        let _ = fs::remove_dir_all(data_dir.join("docs"));
        if safety.join("docs").exists() {
            let _ = fs::rename(safety.join("docs"), data_dir.join("docs"));
        }
    }
    if items.trash {
        let _ = fs::remove_dir_all(data_dir.join("trash"));
        if safety.join("trash").exists() {
            let _ = fs::rename(safety.join("trash"), data_dir.join("trash"));
        }
    }
    if safety.join("documents.json").exists() {
        let _ = fs::copy(
            safety.join("documents.json"),
            data_dir.join("documents.json"),
        );
    }
    if items.mcp_credentials {
        if safety.join("mcp.json").exists() {
            let _ = fs::copy(safety.join("mcp.json"), data_dir.join("mcp.json"));
        } else {
            let _ = fs::remove_file(data_dir.join("mcp.json"));
        }
    }
}

/// 启动最早期应用待换装恢复；返回结果供日志 / 前端提示。
pub fn apply_pending(data_dir: &Path) -> Option<RestoreResult> {
    let path = pending_path(data_dir);
    if !path.exists() {
        return None;
    }
    let mut pending: RestorePending = match fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
    {
        Some(p) => p,
        None => {
            let _ = fs::remove_file(&path);
            let result = RestoreResult {
                ok: false,
                file_name: String::new(),
                applied_at: Utc::now().to_rfc3339(),
                message: "待恢复标记损坏，已忽略".into(),
            };
            write_result(data_dir, &result);
            return Some(result);
        }
    };

    if pending.phase == "applying"
        && let Some(safety) = pending.safety_dir.as_deref()
        && safety.join(".applied").exists()
    {
        let _ = fs::remove_dir_all(&pending.staging_dir);
        let _ = fs::remove_file(&path);
        let result = RestoreResult {
            ok: true,
            file_name: pending.file_name,
            applied_at: Utc::now().to_rfc3339(),
            message: "恢复已完成".into(),
        };
        write_result(data_dir, &result);
        return Some(result);
    }

    if pending.phase == "applying" {
        // 换装中断：回到安全快照，避免半换装状态。
        if let Some(safety) = pending.safety_dir.as_deref() {
            rollback(data_dir, safety, &pending.items);
        }
        let _ = fs::remove_dir_all(&pending.staging_dir);
        let _ = fs::remove_file(&path);
        let result = RestoreResult {
            ok: false,
            file_name: pending.file_name,
            applied_at: Utc::now().to_rfc3339(),
            message: "上次恢复在换装过程中中断，已回滚到恢复前的数据".into(),
        };
        write_result(data_dir, &result);
        return Some(result);
    }

    match apply_staged(data_dir, &mut pending) {
        Ok(result) => {
            write_result(data_dir, &result);
            Some(result)
        }
        Err(err) => {
            if let Some(safety) = pending.safety_dir.as_deref() {
                rollback(data_dir, safety, &pending.items);
            }
            let _ = fs::remove_dir_all(&pending.staging_dir);
            let _ = fs::remove_file(&path);
            let result = RestoreResult {
                ok: false,
                file_name: pending.file_name.clone(),
                applied_at: Utc::now().to_rfc3339(),
                message: format!("恢复失败，已保留恢复前数据: {err}"),
            };
            write_result(data_dir, &result);
            Some(result)
        }
    }
}

/// 按勾选项合并：只覆盖备份包实际包含的数据项，未勾选项保持本机值。
fn merge_index(mut local: DocIndex, package: DocIndex, items: &BackupItems) -> DocIndex {
    if items.documents {
        local.schema_version = package.schema_version;
        local.documents = package.documents;
        local.folders = package.folders;
        local.last_opened = package.last_opened;
    }
    if items.trash {
        local.trash = package.trash;
        local.trash_folders = package.trash_folders;
    }
    if items.settings {
        local.trash_retention_days = package.trash_retention_days;
        local.prompt_constraints = package.prompt_constraints;
        local.mcp_enabled = package.mcp_enabled;
    }
    local
}

fn apply_staged(data_dir: &Path, pending: &mut RestorePending) -> AppResult<RestoreResult> {
    let staging = pending.staging_dir.clone();
    if !staging.join("documents.json").exists() {
        return Err(AppError::BackupFormat("暂存区缺少 documents.json".into()));
    }
    let safety = safety_dir(data_dir);
    fs::create_dir_all(&safety)?;
    copy_if_exists(
        &data_dir.join("documents.json"),
        &safety.join("documents.json"),
    );
    copy_if_exists(&data_dir.join("mcp.json"), &safety.join("mcp.json"));

    pending.phase = "applying".into();
    pending.safety_dir = Some(safety.clone());
    write_json(&pending_path(data_dir), pending)?;

    let local_index = DocStore::new(data_dir.to_path_buf())
        .load_index()
        .unwrap_or_default();
    let package_index: DocIndex = serde_json::from_str(
        &fs::read_to_string(staging.join("documents.json"))
            .map_err(|e| AppError::BackupFormat(format!("读取暂存索引失败: {e}")))?,
    )
    .map_err(|e| AppError::BackupFormat(format!("暂存索引解析失败: {e}")))?;

    let target = merge_index(local_index, package_index, &pending.items);

    let local_docs = data_dir.join("docs");
    let local_trash = data_dir.join("trash");
    if pending.items.documents && local_docs.exists() {
        fs::rename(&local_docs, safety.join("docs"))?;
    }
    if pending.items.trash && local_trash.exists() {
        fs::rename(&local_trash, safety.join("trash"))?;
    }

    if pending.items.documents {
        let staged_docs = staging.join("docs");
        if !staged_docs.exists() {
            return Err(AppError::BackupFormat("暂存区缺少文档目录".into()));
        }
        fs::rename(&staged_docs, &local_docs)?;
    }
    if pending.items.trash {
        let staged_trash = staging.join("trash");
        if staged_trash.exists() {
            fs::rename(&staged_trash, &local_trash)?;
        } else {
            fs::create_dir_all(&local_trash)?;
        }
    }
    if pending.items.mcp_credentials && staging.join("mcp.json").exists() {
        fs::copy(staging.join("mcp.json"), data_dir.join("mcp.json"))?;
    }

    DocStore::new(data_dir.to_path_buf()).save_index(&target)?;

    fs::write(safety.join(".applied"), b"ok")?;
    let _ = fs::remove_dir_all(&staging);
    let _ = fs::remove_file(pending_path(data_dir));
    retain_safety_snapshots(data_dir, 3);
    Ok(RestoreResult {
        ok: true,
        file_name: pending.file_name.clone(),
        applied_at: Utc::now().to_rfc3339(),
        message: "恢复成功".into(),
    })
}

fn retain_safety_snapshots(data_dir: &Path, keep: usize) {
    let dir = data_dir.join("backups");
    let Ok(entries) = fs::read_dir(&dir) else {
        return;
    };
    let mut snapshots: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.is_dir()
                && p.file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.starts_with("pre-restore-"))
        })
        .collect();
    snapshots.sort();
    if snapshots.len() <= keep {
        return;
    }
    for old in &snapshots[..snapshots.len() - keep] {
        let _ = fs::remove_dir_all(old);
    }
}

/// 启动时清理上次异常退出留下的临时目录（保留待换装的 staging）。
pub fn cleanup_stale(data_dir: &Path) {
    let root = restore_dir(data_dir);
    let pending_staging = fs::read_to_string(pending_path(data_dir))
        .ok()
        .and_then(|s| serde_json::from_str::<RestorePending>(&s).ok())
        .map(|p| p.staging_dir);
    if let Ok(entries) = fs::read_dir(&root) {
        for entry in entries.flatten() {
            let path = entry.path();
            if Some(&path) == pending_staging.as_ref() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with("staging-") || name.starts_with("download-") {
                let _ = fs::remove_dir_all(&path);
                let _ = fs::remove_file(&path);
            }
        }
    }
    let tmp = data_dir.join("tmp");
    if let Ok(entries) = fs::read_dir(&tmp) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with("backup-") {
                let _ = fs::remove_dir_all(entry.path());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn rejects_unsafe_entries() {
        assert!(safe_entry("documents.json"));
        assert!(safe_entry("docs/1f0c-abc.db"));
        assert!(safe_entry("trash/9ab2.db"));
        assert!(!safe_entry("../documents.json"));
        assert!(!safe_entry("docs/../evil.db"));
        assert!(!safe_entry("docs/a/b.db"));
        assert!(!safe_entry("/etc/passwd"));
        assert!(!safe_entry("docs/evil.sh"));
    }

    fn index(doc: &str, trash: &str, retention: u32, constraints: &str) -> DocIndex {
        serde_json::from_value(json!({
            "schemaVersion": 3,
            "documents": [{
                "id": doc,
                "name": doc,
                "folderId": null,
                "createdAt": "2026-01-01T00:00:00+00:00",
                "position": 1024.0
            }],
            "folders": [],
            "lastOpened": doc,
            "trash": [{
                "id": trash,
                "name": trash,
                "createdAt": "2026-01-01T00:00:00+00:00",
                "deletedAt": "2026-01-02T00:00:00+00:00"
            }],
            "trashFolders": [],
            "trashRetentionDays": retention,
            "promptConstraints": constraints,
            "mcpEnabled": true
        }))
        .unwrap()
    }

    #[test]
    fn merge_only_overwrites_selected_items() {
        let local = index("local-doc", "local-trash", 30, "local");
        let package = index("package-doc", "package-trash", 7, "package");
        let items = BackupItems {
            documents: false,
            trash: true,
            settings: false,
            mcp_credentials: false,
        };
        let merged = merge_index(local, package, &items);
        assert_eq!(merged.documents[0].id, "local-doc");
        assert_eq!(merged.last_opened.as_deref(), Some("local-doc"));
        assert_eq!(merged.trash[0].id, "package-trash");
        assert_eq!(merged.trash_retention_days, 30);
        assert_eq!(merged.prompt_constraints, "local");
    }

    #[test]
    fn merge_settings_only_keeps_local_documents() {
        let local = index("local-doc", "local-trash", 30, "local");
        let package = index("package-doc", "package-trash", 7, "package");
        let items = BackupItems {
            documents: false,
            trash: false,
            settings: true,
            mcp_credentials: false,
        };
        let merged = merge_index(local, package, &items);
        assert_eq!(merged.documents[0].id, "local-doc");
        assert_eq!(merged.trash[0].id, "local-trash");
        assert_eq!(merged.trash_retention_days, 7);
        assert_eq!(merged.prompt_constraints, "package");
    }
}
