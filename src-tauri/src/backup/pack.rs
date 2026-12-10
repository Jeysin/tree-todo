//! 备份打包（docs/14 §4）：SQLite 一致性快照 + 索引裁剪 + manifest + zip。
//!
//! 包内 `documents.json` 永远是「所选数据项 + 实际打包成功的文件」的一致副本；
//! 恢复侧因此可以做严格校验（引用必须存在）。

use std::collections::HashSet;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Duration;

use chrono::Utc;
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

use crate::backup::config::BackupItems;
use crate::db::CURRENT_SCHEMA;
use crate::error::{AppError, AppResult};
use crate::model::DocIndex;
use crate::storage::{DocStore, INDEX_SCHEMA_VERSION};

pub const BACKUP_FORMAT: &str = "tree-todo.backup";
pub const BACKUP_VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestFile {
    pub path: String,
    pub size: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub format: String,
    pub version: u32,
    pub app_version: String,
    pub created_at: String,
    pub trigger: String,
    pub included: BackupItems,
    pub index_schema_version: u32,
    pub app_doc_schema_version: u32,
    pub document_count: usize,
    pub trash_document_count: usize,
    pub total_bytes: u64,
    pub files: Vec<ManifestFile>,
}

#[derive(Debug)]
pub struct PackageResult {
    pub zip_path: PathBuf,
    pub file_name: String,
    pub manifest: Manifest,
}

/// 把 `src` 数据库做一致性快照到 `dest`（`VACUUM INTO`，自动处理 WAL）。
fn snapshot_db(src: &Path, dest: &Path) -> AppResult<()> {
    if !src.exists() {
        return Err(AppError::NodeNotFound(format!(
            "数据库文件不存在: {}",
            src.display()
        )));
    }
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent)?;
    }
    if dest.exists() {
        fs::remove_file(dest)?;
    }
    {
        let conn = Connection::open(src)?;
        conn.busy_timeout(Duration::from_secs(5))?;
        conn.execute(
            "VACUUM INTO ?1",
            params![dest.to_string_lossy().to_string()],
        )?;
    }
    // 快照必须能独立打开且完整。
    let out = Connection::open(dest)?;
    let quick: String = out.query_row("PRAGMA quick_check", [], |r| r.get(0))?;
    if quick != "ok" {
        let _ = fs::remove_file(dest);
        return Err(AppError::BackupFormat(format!(
            "数据库快照校验失败: {}",
            dest.display()
        )));
    }
    Ok(())
}

fn sha256_file(path: &Path) -> AppResult<(u64, String)> {
    let data = fs::read(path)?;
    let mut hasher = Sha256::new();
    hasher.update(&data);
    Ok((data.len() as u64, format!("{:x}", hasher.finalize())))
}

fn collect_files(root: &Path, rel: &str, out: &mut Vec<(String, PathBuf)>) -> AppResult<()> {
    let dir = if rel.is_empty() {
        root.to_path_buf()
    } else {
        root.join(rel)
    };
    if !dir.exists() {
        return Ok(());
    }
    for entry in fs::read_dir(&dir)? {
        let entry = entry?;
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if name == "manifest.json" {
            continue;
        }
        out.push((format!("{rel}{name}"), path));
    }
    Ok(())
}

/// 构建备份包；`temp_root` 必须是本次任务独占的临时目录。
pub fn build_package(
    docs: &DocStore,
    items: &BackupItems,
    trigger: &str,
    temp_root: &Path,
) -> AppResult<PackageResult> {
    let payload = temp_root.join("payload");
    fs::create_dir_all(payload.join("docs"))?;
    fs::create_dir_all(payload.join("trash"))?;

    let mut index: DocIndex = docs.load_index()?;

    if items.documents {
        let mut kept = Vec::new();
        for meta in std::mem::take(&mut index.documents) {
            let src = docs.db_path(&meta.id);
            let dest = payload.join("docs").join(format!("{}.db", meta.id));
            match snapshot_db(&src, &dest) {
                Ok(()) => kept.push(meta),
                Err(err) => eprintln!("备份跳过文档 {}: {err}", meta.id),
            }
        }
        index.documents = kept;
        if index.documents.is_empty() {
            return Err(AppError::BackupFormat("没有可备份的活动文档".into()));
        }
        if !index
            .last_opened
            .as_deref()
            .is_some_and(|id| index.documents.iter().any(|d| d.id == id))
        {
            index.last_opened = index.documents.first().map(|d| d.id.clone());
        }
    } else {
        index.documents.clear();
        index.folders.clear();
        index.last_opened = None;
    }

    if items.trash {
        let ids: HashSet<String> = index
            .trash
            .iter()
            .map(|d| d.id.clone())
            .chain(
                index
                    .trash_folders
                    .iter()
                    .flat_map(|f| f.documents.iter().map(|d| d.id.clone())),
            )
            .collect();
        let mut kept = HashSet::new();
        for id in ids {
            let src = docs.trash_dir().join(format!("{id}.db"));
            let dest = payload.join("trash").join(format!("{id}.db"));
            match snapshot_db(&src, &dest) {
                Ok(()) => {
                    kept.insert(id);
                }
                Err(err) => eprintln!("备份跳过回收站文档 {id}: {err}"),
            }
        }
        index.trash.retain(|d| kept.contains(&d.id));
        for folder in &mut index.trash_folders {
            folder.documents.retain(|d| kept.contains(&d.id));
        }
    } else {
        index.trash.clear();
        index.trash_folders.clear();
    }

    if !items.settings {
        index.prompt_constraints = crate::agents::DEFAULT_PROMPT_CONSTRAINTS.to_string();
        index.trash_retention_days = 30;
        index.mcp_enabled = true;
    }

    if items.mcp_credentials {
        let src = docs.data_dir().join("mcp.json");
        if src.exists() {
            fs::copy(&src, payload.join("mcp.json"))?;
        }
    }

    let index_raw = serde_json::to_string_pretty(&index)
        .map_err(|e| AppError::BackupFormat(format!("索引序列化失败: {e}")))?;
    fs::write(payload.join("documents.json"), index_raw)?;

    let mut files = Vec::new();
    collect_files(&payload, "", &mut files)?;
    collect_files(&payload, "docs/", &mut files)?;
    collect_files(&payload, "trash/", &mut files)?;
    files.sort_by(|a, b| a.0.cmp(&b.0));

    let mut manifest_files = Vec::new();
    let mut total_bytes = 0u64;
    for (rel, path) in &files {
        let (size, sha256) = sha256_file(path)?;
        total_bytes += size;
        manifest_files.push(ManifestFile {
            path: rel.clone(),
            size,
            sha256,
        });
    }

    let manifest = Manifest {
        format: BACKUP_FORMAT.to_string(),
        version: BACKUP_VERSION,
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        created_at: Utc::now().to_rfc3339(),
        trigger: trigger.to_string(),
        included: *items,
        index_schema_version: index.schema_version,
        app_doc_schema_version: CURRENT_SCHEMA,
        document_count: index.documents.len(),
        trash_document_count: index.trash.len()
            + index
                .trash_folders
                .iter()
                .map(|f| f.documents.len())
                .sum::<usize>(),
        total_bytes,
        files: manifest_files,
    };
    let manifest_raw = serde_json::to_string_pretty(&manifest)
        .map_err(|e| AppError::BackupFormat(format!("manifest 序列化失败: {e}")))?;
    fs::write(payload.join("manifest.json"), manifest_raw)?;

    let file_name = format!("{}-{}.zip", trigger, Utc::now().format("%Y%m%d-%H%M%S%3f"));
    let zip_path = temp_root.join("package.zip");
    {
        let file = fs::File::create(&zip_path)?;
        let mut zip = ZipWriter::new(file);
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        // manifest 放最后写入，读取方不依赖顺序。
        let mut all = files;
        all.push((
            "manifest.json".to_string(),
            payload.join("manifest.json").clone(),
        ));
        for (rel, path) in all {
            zip.start_file(rel, options)
                .map_err(|e| AppError::BackupFormat(format!("写入 zip 失败: {e}")))?;
            let data = fs::read(&path)?;
            zip.write_all(&data)?;
        }
        zip.finish()
            .map_err(|e| AppError::BackupFormat(format!("完成 zip 失败: {e}")))?;
    }

    Ok(PackageResult {
        zip_path,
        file_name,
        manifest,
    })
}

/// 恢复时用到的 schema 上限（供 restore 模块引用）。
pub fn index_schema_limit() -> u32 {
    INDEX_SCHEMA_VERSION
}

/// 打开一个包内的 db 只读校验（供 restore 复用统一口径）。
pub fn quick_check_db(path: &Path) -> AppResult<()> {
    let conn = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    conn.busy_timeout(Duration::from_secs(5))?;
    let quick: String = conn.query_row("PRAGMA quick_check", [], |r| r.get(0))?;
    if quick != "ok" {
        return Err(AppError::BackupFormat(format!(
            "数据库校验失败: {}",
            path.display()
        )));
    }
    let version: i64 = conn.query_row(
        "SELECT COALESCE(MAX(version), 0) FROM schema_version",
        [],
        |r| r.get(0),
    )?;
    if version > i64::from(CURRENT_SCHEMA) {
        return Err(AppError::BackupFormat(format!(
            "备份来自更高版本（schema v{version}），请先升级应用"
        )));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backup::config::BackupItems;
    use crate::db::Db;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("tree-todo-pack-{tag}-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn cleanup(dir: &Path) {
        for _ in 0..10 {
            if fs::remove_dir_all(dir).is_ok() {
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    #[test]
    fn builds_manifest_and_zip_with_selected_items() {
        let dir = temp_dir("basic");
        let store = DocStore::new(dir.join("data"));
        fs::create_dir_all(store.data_dir()).unwrap();
        store.ensure().unwrap();
        let second = store.create("第二本", None).unwrap();
        // 保证每个库都有根节点。
        let _ = Db::open(&store.db_path(&second.id)).unwrap();

        let temp = dir.join("work");
        fs::create_dir_all(&temp).unwrap();
        let pkg = build_package(&store, &BackupItems::default(), "manual", &temp).unwrap();
        assert!(pkg.zip_path.exists());
        assert!(pkg.file_name.starts_with("manual-"));
        assert_eq!(pkg.manifest.document_count, 2);
        assert!(pkg.manifest.included.documents);

        let file = fs::File::open(&pkg.zip_path).unwrap();
        let mut archive = zip::ZipArchive::new(file).unwrap();
        assert!(archive.by_name("manifest.json").is_ok());
        assert!(archive.by_name("documents.json").is_ok());

        cleanup(&dir);
    }

    #[test]
    fn excludes_unselected_categories() {
        let dir = temp_dir("items");
        let store = DocStore::new(dir.join("data"));
        fs::create_dir_all(store.data_dir()).unwrap();
        store.ensure().unwrap();

        let items = BackupItems {
            documents: false,
            trash: false,
            settings: true,
            mcp_credentials: false,
        };
        let temp = dir.join("work");
        fs::create_dir_all(&temp).unwrap();
        let pkg = build_package(&store, &items, "manual", &temp).unwrap();
        assert_eq!(pkg.manifest.document_count, 0);
        let file = fs::File::open(&pkg.zip_path).unwrap();
        let archive = zip::ZipArchive::new(file).unwrap();
        let has_docs = archive
            .file_names()
            .filter_map(|n| n.ok())
            .any(|n| n.starts_with("docs/"));
        assert!(!has_docs);

        cleanup(&dir);
    }
}
