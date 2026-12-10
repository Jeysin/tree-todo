//! 备份配置（docs/14 §5.2）：`app_data_dir/backup.json`，与文档索引解耦。
//!
//! 密码只写不读：前端保存时 `password = None` 表示保持原值，`Some("")` 表示清除。

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

pub const CONFIG_VERSION: u32 = 1;
pub const DEFAULT_INTERVAL_MINUTES: u32 = 30;
pub const DEFAULT_RETENTION: u32 = 48;
pub const DEFAULT_REMOTE_DIR: &str = "tree-todo/backup";
const MAX_INTERVAL_MINUTES: u32 = 1440;
const MAX_RETENTION: u32 = 200;

/// 备份数据项（docs/14 §2.1）：派生数据不在可选项内。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BackupItems {
    /// 文档与目录：活动文档库 + 索引中的 documents / folders / lastOpened。
    pub documents: bool,
    /// 回收站：trash 库 + 索引中的 trash / trashFolders。
    pub trash: bool,
    /// 应用设置：Prompt 约束 / 回收站保留天数 / MCP 开关。
    pub settings: bool,
    /// MCP 凭据：mcp.json（token / 端口）。
    pub mcp_credentials: bool,
}

impl Default for BackupItems {
    fn default() -> Self {
        Self {
            documents: true,
            trash: true,
            settings: true,
            mcp_credentials: false,
        }
    }
}

impl BackupItems {
    pub fn any(&self) -> bool {
        self.documents || self.trash || self.settings || self.mcp_credentials
    }
}

/// 落盘的完整配置。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BackupConfig {
    pub version: u32,
    pub enabled: bool,
    pub url: String,
    pub username: String,
    pub password: String,
    /// 多级远程目录，如 `tree-todo/backup`（无首尾 `/`）。
    pub remote_dir: String,
    pub interval_minutes: u32,
    pub retention: u32,
    pub items: BackupItems,
    pub last_backup_at: Option<String>,
    pub last_backup_file: Option<String>,
    pub last_error: Option<String>,
    pub last_failure_at: Option<String>,
}

impl Default for BackupConfig {
    fn default() -> Self {
        Self {
            version: CONFIG_VERSION,
            enabled: false,
            url: String::new(),
            username: String::new(),
            password: String::new(),
            remote_dir: DEFAULT_REMOTE_DIR.to_string(),
            interval_minutes: DEFAULT_INTERVAL_MINUTES,
            retention: DEFAULT_RETENTION,
            items: BackupItems::default(),
            last_backup_at: None,
            last_backup_file: None,
            last_error: None,
            last_failure_at: None,
        }
    }
}

/// 前端提交的配置草稿；`password` 缺省表示保持已保存密码。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupConfigInput {
    pub enabled: bool,
    pub url: String,
    pub username: String,
    pub password: Option<String>,
    pub remote_dir: String,
    pub interval_minutes: u32,
    pub retention: u32,
    pub items: BackupItems,
}

/// 返回给前端的配置视图：不含密码明文。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupConfigView {
    pub enabled: bool,
    pub url: String,
    pub username: String,
    pub has_password: bool,
    pub remote_dir: String,
    pub interval_minutes: u32,
    pub retention: u32,
    pub items: BackupItems,
    pub last_backup_at: Option<String>,
    pub last_backup_file: Option<String>,
    pub last_error: Option<String>,
    pub last_failure_at: Option<String>,
    pub next_backup_at: Option<String>,
    pub running: bool,
    pub restore_pending: bool,
}

pub fn config_path(data_dir: &Path) -> PathBuf {
    data_dir.join("backup.json")
}

/// 读取配置；文件不存在返回默认值。
pub fn load(data_dir: &Path) -> AppResult<BackupConfig> {
    let path = config_path(data_dir);
    if !path.exists() {
        return Ok(BackupConfig::default());
    }
    let raw = fs::read_to_string(&path)?;
    serde_json::from_str(&raw)
        .map_err(|e| AppError::BackupConfig(format!("backup.json 解析失败: {e}")))
}

/// 原子写入（tmp → fsync → rename）；Unix 下收紧权限。
pub fn save(data_dir: &Path, config: &BackupConfig) -> AppResult<()> {
    let path = config_path(data_dir);
    let raw = serde_json::to_string_pretty(config)
        .map_err(|e| AppError::BackupConfig(format!("backup.json 序列化失败: {e}")))?;
    let tmp = path.with_extension("json.tmp");
    {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(raw.as_bytes())?;
        f.sync_all()?;
    }
    fs::rename(&tmp, &path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

/// 清洗多级目录：去空段与 `.`，拒绝 `..`；返回 `a/b` 形式。
pub fn normalize_remote_dir(raw: &str) -> AppResult<String> {
    let mut parts = Vec::new();
    for part in raw.trim().replace('\\', "/").split('/') {
        let part = part.trim();
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." {
            return Err(AppError::BackupConfig("备份目录不能包含 ..".into()));
        }
        parts.push(part.to_string());
    }
    if parts.is_empty() {
        return Err(AppError::BackupConfig("请填写备份目录".into()));
    }
    Ok(parts.join("/"))
}

fn normalize_url(raw: &str) -> AppResult<String> {
    let url = raw.trim().trim_end_matches('/').to_string();
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err(AppError::BackupConfig(
            "WebDAV 地址必须以 http:// 或 https:// 开头".into(),
        ));
    }
    Ok(url)
}

/// 将前端草稿与已保存配置合并，并做全部校验。
pub fn apply_input(saved: &BackupConfig, input: BackupConfigInput) -> AppResult<BackupConfig> {
    let url = if input.url.trim().is_empty() {
        String::new()
    } else {
        normalize_url(&input.url)?
    };
    if input.enabled && url.is_empty() {
        return Err(AppError::BackupConfig(
            "开启自动备份前请填写 WebDAV 地址".into(),
        ));
    }
    if !input.items.any() {
        return Err(AppError::BackupConfig("至少选择一项备份内容".into()));
    }
    if !(1..=MAX_INTERVAL_MINUTES).contains(&input.interval_minutes) {
        return Err(AppError::BackupConfig(
            "备份间隔需在 1–1440 分钟之间".into(),
        ));
    }
    if !(1..=MAX_RETENTION).contains(&input.retention) {
        return Err(AppError::BackupConfig(
            "自动备份保留份数需在 1–200 之间".into(),
        ));
    }
    let remote_dir = normalize_remote_dir(&input.remote_dir)?;
    let password = match input.password {
        Some(next) => next,
        None => saved.password.clone(),
    };
    Ok(BackupConfig {
        version: CONFIG_VERSION,
        enabled: input.enabled,
        url,
        username: input.username.trim().to_string(),
        password,
        remote_dir,
        interval_minutes: input.interval_minutes,
        retention: input.retention,
        items: input.items,
        last_backup_at: saved.last_backup_at.clone(),
        last_backup_file: saved.last_backup_file.clone(),
        last_error: saved.last_error.clone(),
        last_failure_at: saved.last_failure_at.clone(),
    })
}

/// 校验一份已落盘配置（自动 / 手动备份前调用）。
pub fn validate(config: &BackupConfig) -> AppResult<()> {
    if config.url.trim().is_empty() {
        return Err(AppError::BackupConfig("尚未配置 WebDAV 地址".into()));
    }
    normalize_url(&config.url)?;
    normalize_remote_dir(&config.remote_dir)?;
    if !config.items.any() {
        return Err(AppError::BackupConfig("至少选择一项备份内容".into()));
    }
    if !(1..=MAX_INTERVAL_MINUTES).contains(&config.interval_minutes) {
        return Err(AppError::BackupConfig(
            "备份间隔需在 1–1440 分钟之间".into(),
        ));
    }
    if !(1..=MAX_RETENTION).contains(&config.retention) {
        return Err(AppError::BackupConfig(
            "自动备份保留份数需在 1–200 之间".into(),
        ));
    }
    Ok(())
}

fn parse_ts(raw: &Option<String>) -> Option<DateTime<Utc>> {
    raw.as_deref()
        .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
        .map(|t| t.with_timezone(&Utc))
}

/// 下一次自动备份时间：以「最近成功 / 最近失败」中较晚者 + 间隔计算。
pub fn next_backup_at(config: &BackupConfig) -> Option<String> {
    if !config.enabled || config.url.is_empty() {
        return None;
    }
    let base = [
        parse_ts(&config.last_backup_at),
        parse_ts(&config.last_failure_at),
    ]
    .into_iter()
    .flatten()
    .max();
    let next = match base {
        Some(t) => t + Duration::minutes(i64::from(config.interval_minutes)),
        None => Utc::now(),
    };
    Some(next.to_rfc3339())
}

/// 是否到期：从未成功 / 失败过，或距离最近一次成功 / 失败已满一个间隔。
pub fn is_due(config: &BackupConfig, now: DateTime<Utc>) -> bool {
    let base = [
        parse_ts(&config.last_backup_at),
        parse_ts(&config.last_failure_at),
    ]
    .into_iter()
    .flatten()
    .max();
    match base {
        Some(t) => now >= t + Duration::minutes(i64::from(config.interval_minutes)),
        None => true,
    }
}

pub fn to_view(config: &BackupConfig, running: bool, restore_pending: bool) -> BackupConfigView {
    BackupConfigView {
        enabled: config.enabled,
        url: config.url.clone(),
        username: config.username.clone(),
        has_password: !config.password.is_empty(),
        remote_dir: config.remote_dir.clone(),
        interval_minutes: config.interval_minutes,
        retention: config.retention,
        items: config.items,
        last_backup_at: config.last_backup_at.clone(),
        last_backup_file: config.last_backup_file.clone(),
        last_error: config.last_error.clone(),
        last_failure_at: config.last_failure_at.clone(),
        next_backup_at: next_backup_at(config),
        running,
        restore_pending,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input() -> BackupConfigInput {
        BackupConfigInput {
            enabled: true,
            url: "http://127.0.0.1:9004".into(),
            username: "u".into(),
            password: Some("p".into()),
            remote_dir: "tree-todo/backup/".into(),
            interval_minutes: 30,
            retention: 48,
            items: BackupItems::default(),
        }
    }

    #[test]
    fn defaults_match_confirmed_decisions() {
        let cfg = BackupConfig::default();
        assert_eq!(cfg.interval_minutes, 30);
        assert_eq!(cfg.retention, 48);
        assert!(cfg.items.documents && cfg.items.trash && cfg.items.settings);
        assert!(!cfg.items.mcp_credentials);
    }

    #[test]
    fn input_normalizes_remote_dir_and_keeps_password() {
        let saved = BackupConfig::default();
        let mut draft = input();
        draft.password = None;
        draft.remote_dir = " /tree-todo//backup/ ".into();
        let cfg = apply_input(&saved, draft).unwrap();
        assert_eq!(cfg.remote_dir, "tree-todo/backup");
        assert_eq!(cfg.password, saved.password);
    }

    #[test]
    fn rejects_dotdot_and_invalid_intervals() {
        let saved = BackupConfig::default();
        let mut draft = input();
        draft.remote_dir = "tree-todo/../etc".into();
        assert!(apply_input(&saved, draft).is_err());

        let mut draft = input();
        draft.interval_minutes = 0;
        assert!(apply_input(&saved, draft).is_err());

        let mut draft = input();
        draft.retention = 0;
        assert!(apply_input(&saved, draft).is_err());

        let mut draft = input();
        draft.items = BackupItems {
            documents: false,
            trash: false,
            settings: false,
            mcp_credentials: false,
        };
        assert!(apply_input(&saved, draft).is_err());
    }

    #[test]
    fn due_uses_latest_success_or_failure() {
        let mut cfg = BackupConfig::default();
        assert!(is_due(&cfg, Utc::now()));
        let now = Utc::now();
        cfg.last_backup_at = Some(now.to_rfc3339());
        assert!(!is_due(&cfg, now + Duration::minutes(10)));
        assert!(is_due(&cfg, now + Duration::minutes(31)));
        cfg.last_failure_at = Some((now + Duration::minutes(40)).to_rfc3339());
        assert!(!is_due(&cfg, now + Duration::minutes(50)));
    }
}
