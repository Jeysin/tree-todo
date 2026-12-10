//! WebDAV 备份服务（docs/14）：配置、状态、调度与入口编排。
//!
//! 红线：备份只读快照；恢复只有手动命令能触发（前端二次确认），
//! 启动路径仅处理已存在的 `restore/pending.json`，绝不自动拉取远端数据。

pub mod config;
pub mod pack;
pub mod restore;
pub mod webdav;

use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use chrono::Utc;
use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::error::{AppError, AppResult};
use crate::storage::DocStore;
use config::{BackupConfigInput, BackupConfigView};
use restore::RestoreStageResult;
use webdav::{RemoteBackup, WebdavClient};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupTestResult {
    pub latency_ms: u64,
    pub remote_dir: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupRunResult {
    pub file_name: String,
    pub size_bytes: u64,
    pub duration_ms: u64,
    pub document_count: usize,
    pub trash_document_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupStatus {
    pub running: bool,
    pub restore_pending: bool,
    pub last_backup_at: Option<String>,
    pub last_backup_file: Option<String>,
    pub last_error: Option<String>,
    pub last_failure_at: Option<String>,
    pub next_backup_at: Option<String>,
}

/// 运行中的互斥守卫：Drop 时自动释放。
struct RunningGuard<'a> {
    flag: &'a AtomicBool,
}

impl Drop for RunningGuard<'_> {
    fn drop(&mut self) {
        self.flag.store(false, Ordering::Release);
    }
}

pub struct BackupService {
    app: AppHandle,
    docs: DocStore,
    data_dir: PathBuf,
    running: AtomicBool,
    restore_pending: AtomicBool,
}

impl BackupService {
    pub fn new(app: AppHandle, docs: DocStore) -> Arc<Self> {
        let data_dir = docs.data_dir().to_path_buf();
        if let Err(err) = config::load(&data_dir) {
            eprintln!("读取备份配置失败，使用默认配置: {err}");
        }
        restore::cleanup_stale(&data_dir);
        let pending = restore::has_pending(&data_dir);
        Arc::new(Self {
            app,
            docs,
            data_dir,
            running: AtomicBool::new(false),
            restore_pending: AtomicBool::new(pending),
        })
    }

    /// 调度线程：启动 60s 后首次检查，之后每 30s 一次。
    pub fn start(self: &Arc<Self>) {
        let svc = Arc::clone(self);
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(60));
            loop {
                if !svc.restore_pending.load(Ordering::Acquire)
                    && !svc.running.load(Ordering::Acquire)
                    && let Ok(cfg) = config::load(&svc.data_dir)
                    && cfg.enabled
                    && config::is_due(&cfg, Utc::now())
                    && let Err(err) = svc.run_backup("auto")
                {
                    eprintln!("自动备份失败: {err}");
                }
                std::thread::sleep(Duration::from_secs(30));
            }
        });
    }

    pub fn status(&self) -> BackupStatus {
        let cfg = config::load(&self.data_dir).unwrap_or_default();
        let next_backup_at = config::next_backup_at(&cfg);
        BackupStatus {
            running: self.running.load(Ordering::Acquire),
            restore_pending: self.restore_pending.load(Ordering::Acquire),
            last_backup_at: cfg.last_backup_at,
            last_backup_file: cfg.last_backup_file,
            last_error: cfg.last_error,
            last_failure_at: cfg.last_failure_at,
            next_backup_at,
        }
    }

    pub fn config_view(&self) -> AppResult<BackupConfigView> {
        let cfg = config::load(&self.data_dir)?;
        Ok(config::to_view(
            &cfg,
            self.running.load(Ordering::Acquire),
            self.restore_pending.load(Ordering::Acquire),
        ))
    }

    pub fn save_config(&self, input: BackupConfigInput) -> AppResult<BackupConfigView> {
        let saved = config::load(&self.data_dir).unwrap_or_default();
        let next = config::apply_input(&saved, input)?;
        config::save(&self.data_dir, &next)?;
        Ok(config::to_view(
            &next,
            self.running.load(Ordering::Acquire),
            self.restore_pending.load(Ordering::Acquire),
        ))
    }

    pub fn test_connection(&self, input: BackupConfigInput) -> AppResult<BackupTestResult> {
        let saved = config::load(&self.data_dir).unwrap_or_default();
        let cfg = config::apply_input(&saved, input)?;
        config::validate(&cfg)?;
        let client = WebdavClient::new(&cfg)?;
        let latency_ms = client.test()?;
        Ok(BackupTestResult {
            latency_ms,
            remote_dir: client.remote_dir().to_string(),
        })
    }

    pub fn list_remote(&self) -> AppResult<Vec<RemoteBackup>> {
        let cfg = config::load(&self.data_dir)?;
        if cfg.url.trim().is_empty() {
            return Err(AppError::BackupConfig("尚未配置 WebDAV 地址".into()));
        }
        let client = WebdavClient::new(&cfg)?;
        client.ensure_dir()?;
        client.list()
    }

    pub fn backup_now(&self) -> AppResult<BackupRunResult> {
        self.run_backup("manual")
    }

    pub fn stage_restore(&self, file_name: String) -> AppResult<RestoreStageResult> {
        let _guard = self.acquire()?;
        let cfg = config::load(&self.data_dir)?;
        if cfg.url.trim().is_empty() {
            return Err(AppError::BackupConfig("尚未配置 WebDAV 地址".into()));
        }
        let client = WebdavClient::new(&cfg)?;
        client.ensure_dir()?;
        let staged = restore::stage_restore(&self.data_dir, &client, &file_name)?;
        self.restore_pending.store(true, Ordering::Release);
        self.emit_status();
        Ok(staged)
    }

    fn acquire(&self) -> AppResult<RunningGuard<'_>> {
        if self
            .running
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return Err(AppError::BackupBusy);
        }
        Ok(RunningGuard {
            flag: &self.running,
        })
    }

    fn emit_status(&self) {
        let _ = self.app.emit("backup:status", self.status());
    }

    fn record_error(&self, err: &AppError) {
        if let Ok(mut cfg) = config::load(&self.data_dir) {
            cfg.last_error = Some(err.to_string());
            cfg.last_failure_at = Some(Utc::now().to_rfc3339());
            let _ = config::save(&self.data_dir, &cfg);
        }
    }

    fn run_backup(&self, trigger: &str) -> AppResult<BackupRunResult> {
        let _guard = self.acquire()?;
        let started = Instant::now();
        self.emit_status();

        let result = self.run_backup_inner(trigger, started);
        if let Err(err) = &result {
            self.record_error(err);
            eprintln!("备份失败（{trigger}）: {err}");
        }
        self.emit_status();
        result
    }

    fn run_backup_inner(&self, trigger: &str, started: Instant) -> AppResult<BackupRunResult> {
        let cfg = config::load(&self.data_dir)?;
        config::validate(&cfg)?;

        let temp_root = self
            .data_dir
            .join("tmp")
            .join(format!("backup-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&temp_root)?;

        let outcome = (|| -> AppResult<BackupRunResult> {
            let package = pack::build_package(&self.docs, &cfg.items, trigger, &temp_root)?;
            let client = WebdavClient::new(&cfg)?;
            client.ensure_dir()?;
            let size_bytes = client.put_file(&package.file_name, &package.zip_path)?;

            if let Err(err) = client.prune_auto(cfg.retention) {
                eprintln!("清理旧自动备份失败（不影响本次备份）: {err}");
            }

            let mut next = config::load(&self.data_dir)?;
            next.last_backup_at = Some(Utc::now().to_rfc3339());
            next.last_backup_file = Some(package.file_name.clone());
            next.last_error = None;
            config::save(&self.data_dir, &next)?;

            Ok(BackupRunResult {
                file_name: package.file_name,
                size_bytes,
                duration_ms: started.elapsed().as_millis() as u64,
                document_count: package.manifest.document_count,
                trash_document_count: package.manifest.trash_document_count,
            })
        })();

        let _ = fs::remove_dir_all(&temp_root);
        outcome
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backup::config::{BackupConfig, BackupItems};

    #[test]
    fn views_never_expose_password() {
        let cfg = BackupConfig {
            password: "secret".into(),
            ..BackupConfig::default()
        };
        let view = config::to_view(&cfg, false, false);
        assert!(view.has_password);
        let raw = serde_json::to_string(&view).unwrap();
        assert!(!raw.contains("secret"));
    }

    #[test]
    fn default_items_are_documents_trash_settings() {
        let items = BackupItems::default();
        assert!(items.documents && items.trash && items.settings);
        assert!(!items.mcp_credentials);
    }
}
