//! WebDAV 客户端（docs/14 §5.5）：Basic Auth + 多级目录自动创建。
//!
//! 只实现备份所需的六件事：测试连接、确保目录、上传、列表、下载、删除。

use std::fs;
use std::io;
use std::path::Path;
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
use quick_xml::Reader;
use quick_xml::events::Event;
use reqwest::blocking::{Client, Response};
use reqwest::{Method, Url};
use serde::Serialize;

use crate::backup::config::BackupConfig;
use crate::error::{AppError, AppResult};

const PROPFIND_BODY: &str = r#"<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:">
  <d:prop>
    <d:resourcetype/>
    <d:getcontentlength/>
    <d:getlastmodified/>
  </d:prop>
</d:propfind>"#;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteBackup {
    pub file_name: String,
    pub size_bytes: u64,
    pub modified_at: Option<String>,
    pub trigger: String,
}

pub struct WebdavClient {
    client: Client,
    base: Url,
    dir_segments: Vec<String>,
    username: String,
    password: String,
    remote_dir: String,
}

/// 把非 ASCII 文件名也安全放进 URL 的路径段。
fn push_segments(url: &mut Url, segments: &[&str]) -> AppResult<()> {
    let mut path = url
        .path_segments_mut()
        .map_err(|_| AppError::BackupConfig("WebDAV 地址不能作为目录基址".into()))?;
    path.pop_if_empty();
    for part in segments {
        path.push(part);
    }
    Ok(())
}

impl WebdavClient {
    pub fn new(config: &BackupConfig) -> AppResult<Self> {
        if config.url.trim().is_empty() {
            return Err(AppError::BackupConfig("尚未配置 WebDAV 地址".into()));
        }
        let dir_segments: Vec<String> = config
            .remote_dir
            .split('/')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .collect();
        if dir_segments.is_empty() {
            return Err(AppError::BackupConfig("请填写备份目录".into()));
        }
        let mut base = Url::parse(&format!("{}/", config.url.trim().trim_end_matches('/')))
            .map_err(|e| AppError::BackupConfig(format!("WebDAV 地址不合法: {e}")))?;
        base.set_query(None);
        base.set_fragment(None);
        let client = Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(120))
            .build()
            .map_err(|e| AppError::BackupNetwork(e.to_string()))?;
        Ok(Self {
            client,
            base,
            dir_segments,
            username: config.username.clone(),
            password: config.password.clone(),
            remote_dir: config.remote_dir.clone(),
        })
    }

    pub fn remote_dir(&self) -> &str {
        &self.remote_dir
    }

    fn url_from_segments(&self, extra: &[&str]) -> AppResult<Url> {
        let mut url = self.base.clone();
        let mut all: Vec<&str> = self.dir_segments.iter().map(String::as_str).collect();
        all.extend_from_slice(extra);
        push_segments(&mut url, &all)?;
        Ok(url)
    }

    fn url_for(&self, extra: &[&str]) -> AppResult<Url> {
        self.url_from_segments(extra)
    }

    fn send(
        &self,
        method: Method,
        url: Url,
        body: Option<Vec<u8>>,
        headers: &[(&str, &str)],
    ) -> AppResult<Response> {
        let mut req = self.client.request(method, url);
        if !self.username.is_empty() {
            req = req.basic_auth(&self.username, Some(&self.password));
        }
        for (k, v) in headers {
            req = req.header(*k, *v);
        }
        if let Some(body) = body {
            req = req.body(body);
        }
        req.send().map_err(map_network_error)
    }

    fn expect(resp: Response, expected: &[u16]) -> AppResult<Response> {
        let status = resp.status().as_u16();
        if expected.contains(&status) {
            return Ok(resp);
        }
        Err(AppError::BackupRemote {
            status,
            message: friendly_status(status).to_string(),
        })
    }

    /// 逐级 MKCOL；已存在（405）视为成功。
    pub fn ensure_dir(&self) -> AppResult<()> {
        let method = Method::from_bytes(b"MKCOL").expect("MKCOL 是合法方法");
        for i in 1..=self.dir_segments.len() {
            let parts: Vec<&str> = self.dir_segments[..i].iter().map(String::as_str).collect();
            let mut url = self.base.clone();
            push_segments(&mut url, &parts)?;
            let resp = self.send(method.clone(), url, None, &[])?;
            let status = resp.status().as_u16();
            // 201 创建成功 / 200/204 已存在 / 405 已存在（RFC 4918）
            if !matches!(status, 200 | 201 | 204 | 405) {
                return Err(AppError::BackupRemote {
                    status,
                    message: friendly_status(status).to_string(),
                });
            }
        }
        Ok(())
    }

    /// 测试连接：目录可创建、可列举、可写可删。
    pub fn test(&self) -> AppResult<u64> {
        let started = Instant::now();
        self.ensure_dir()?;
        let dir = self.url_for(&[])?;
        self.propfind(&dir, "0")?;

        let name = format!("tree-todo-write-test-{}.tmp", uuid::Uuid::new_v4());
        let url = self.url_for(&[&name])?;
        let resp = self.send(
            Method::PUT,
            url,
            Some(b"ok".to_vec()),
            &[("Content-Type", "text/plain")],
        )?;
        Self::expect(resp, &[200, 201, 204])?;
        let url = self.url_for(&[&name])?;
        if let Ok(resp) = self.send(Method::DELETE, url, None, &[]) {
            let _ = Self::expect(resp, &[200, 204, 404]);
        }
        Ok(started.elapsed().as_millis() as u64)
    }

    fn propfind(&self, url: &Url, depth: &str) -> AppResult<String> {
        let resp = self.send(
            Method::from_bytes(b"PROPFIND").expect("PROPFIND 是合法方法"),
            url.clone(),
            Some(PROPFIND_BODY.as_bytes().to_vec()),
            &[("Depth", depth), ("Content-Type", "application/xml")],
        )?;
        let resp = Self::expect(resp, &[200, 207])?;
        resp.text().map_err(map_network_error)
    }

    pub fn put_file(&self, file_name: &str, path: &Path) -> AppResult<u64> {
        let size = fs::metadata(path)?.len();
        let body = fs::read(path)?;
        let url = self.url_for(&[file_name])?;
        let resp = self.send(
            Method::PUT,
            url,
            Some(body),
            &[("Content-Type", "application/zip")],
        )?;
        Self::expect(resp, &[200, 201, 204])?;
        Ok(size)
    }

    pub fn download(&self, file_name: &str, dest: &Path) -> AppResult<()> {
        let url = self.url_for(&[file_name])?;
        let mut resp = self.send(Method::GET, url, None, &[])?;
        resp = Self::expect(resp, &[200])?;
        let expected = resp.content_length();
        let mut file = fs::File::create(dest)?;
        let copied = io::copy(&mut resp, &mut file)?;
        file.sync_all()?;
        if let Some(expected) = expected
            && expected != copied
        {
            return Err(AppError::BackupFormat(format!(
                "备份包下载不完整：期望 {expected} 字节，实际 {copied} 字节"
            )));
        }
        Ok(())
    }

    pub fn list(&self) -> AppResult<Vec<RemoteBackup>> {
        let dir = self.url_for(&[])?;
        let xml = self.propfind(&dir, "1")?;
        let mut entries = parse_propfind(&xml);
        entries.retain(|e| e.file_name.ends_with(".zip"));
        entries.sort_by(|a, b| {
            b.modified_at
                .as_deref()
                .unwrap_or_default()
                .cmp(a.modified_at.as_deref().unwrap_or_default())
        });
        Ok(entries)
    }

    pub fn delete(&self, file_name: &str) -> AppResult<()> {
        let url = self.url_for(&[file_name])?;
        let resp = self.send(Method::DELETE, url, None, &[])?;
        Self::expect(resp, &[200, 202, 204, 404])?;
        Ok(())
    }

    /// 自动备份保留策略：只清理 `auto-` 前缀，按时间保留最新 N 份。
    pub fn prune_auto(&self, retention: u32) -> AppResult<usize> {
        let mut autos: Vec<RemoteBackup> = self
            .list()?
            .into_iter()
            .filter(|e| e.trigger == "auto")
            .collect();
        autos.sort_by(|a, b| {
            b.modified_at
                .as_deref()
                .unwrap_or_default()
                .cmp(a.modified_at.as_deref().unwrap_or_default())
        });
        let mut removed = 0usize;
        for entry in autos.into_iter().skip(retention as usize) {
            if self.delete(&entry.file_name).is_ok() {
                removed += 1;
            }
        }
        Ok(removed)
    }
}

fn map_network_error(err: reqwest::Error) -> AppError {
    if err.is_timeout() {
        AppError::BackupNetwork("连接 WebDAV 超时，请检查网络或服务器地址".into())
    } else if err.is_connect() {
        AppError::BackupNetwork(format!("无法连接 WebDAV 服务器: {err}"))
    } else {
        AppError::BackupNetwork(err.to_string())
    }
}

fn friendly_status(status: u16) -> &'static str {
    match status {
        401 => "认证失败，请检查用户名 / 密码（坚果云等需使用应用密码）",
        403 => "没有访问权限",
        404 => "远程路径不存在",
        405 => "服务器不支持该 WebDAV 操作",
        409 => "远程父目录不存在",
        507 => "WebDAV 空间不足",
        500..=599 => "WebDAV 服务暂不可用",
        _ => "WebDAV 请求失败",
    }
}

struct RawEntry {
    href: String,
    is_collection: bool,
    size: Option<u64>,
    modified: Option<String>,
}

/// 解析 PROPFIND 的 multistatus；按 local name 匹配，兼容不同命名空间前缀。
fn parse_propfind(xml: &str) -> Vec<RemoteBackup> {
    let mut reader = Reader::from_str(xml);
    let mut current: Option<RawEntry> = None;
    let mut capture: Option<&str> = None;
    let mut out = Vec::new();

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let name = e.name();
                match name.local_name().as_ref() {
                    "response" => {
                        current = Some(RawEntry {
                            href: String::new(),
                            is_collection: false,
                            size: None,
                            modified: None,
                        })
                    }
                    "collection" => {
                        if let Some(entry) = current.as_mut() {
                            entry.is_collection = true;
                        }
                    }
                    "href" => capture = Some("href"),
                    "getcontentlength" => capture = Some("size"),
                    "getlastmodified" => capture = Some("modified"),
                    _ => {}
                }
            }
            Ok(Event::Empty(e)) => {
                if e.name().local_name().as_ref() == "collection"
                    && let Some(entry) = current.as_mut()
                {
                    entry.is_collection = true;
                }
            }
            Ok(Event::Text(e)) => {
                if let (Some(field), Some(entry)) = (capture, current.as_mut()) {
                    let text = e.as_ref().trim().to_string();
                    match field {
                        "href" => entry.href.push_str(&text),
                        "size" => entry.size = text.parse::<u64>().ok(),
                        "modified" => entry.modified = Some(text),
                        _ => {}
                    }
                }
            }
            Ok(Event::End(e)) => {
                let local = e.name().local_name();
                let local = local.as_ref();
                if local == "response" {
                    if let Some(entry) = current.take() {
                        capture = None;
                        if entry.is_collection || entry.href.is_empty() {
                            continue;
                        }
                        let file_name = entry
                            .href
                            .trim_end_matches('/')
                            .rsplit('/')
                            .next()
                            .unwrap_or_default()
                            .to_string();
                        if file_name.is_empty() {
                            continue;
                        }
                        let trigger = if file_name.starts_with("auto-") {
                            "auto"
                        } else if file_name.starts_with("manual-") {
                            "manual"
                        } else {
                            "other"
                        };
                        out.push(RemoteBackup {
                            file_name,
                            size_bytes: entry.size.unwrap_or(0),
                            modified_at: entry.modified.and_then(parse_http_date),
                            trigger: trigger.to_string(),
                        });
                    }
                } else if matches!(local, "href" | "getcontentlength" | "getlastmodified") {
                    capture = None;
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => break,
            _ => {}
        }
    }
    out
}

/// HTTP-date（RFC 1123 / RFC 2822）转 RFC 3339，供前端本地化显示。
fn parse_http_date(raw: String) -> Option<String> {
    DateTime::parse_from_rfc2822(raw.trim())
        .ok()
        .map(|t| t.with_timezone(&Utc).to_rfc3339())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_paths_without_duplicating_remote_dir() {
        let cfg = BackupConfig {
            url: "http://127.0.0.1:9004/dav".into(),
            remote_dir: "tree-todo/backup".into(),
            ..BackupConfig::default()
        };
        let client = WebdavClient::new(&cfg).unwrap();
        assert_eq!(
            client.url_for(&["a.zip"]).unwrap().path(),
            "/dav/tree-todo/backup/a.zip"
        );
        assert_eq!(client.url_for(&[]).unwrap().path(), "/dav/tree-todo/backup");
    }

    #[test]
    fn parses_multistatus_with_namespaces() {
        let xml = r#"<?xml version="1.0"?>
        <D:multistatus xmlns:D="DAV:">
          <D:response>
            <D:href>/dav/tree-todo/backup/</D:href>
            <D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat>
          </D:response>
          <D:response>
            <D:href>/dav/tree-todo/backup/auto-20261210-062000.zip</D:href>
            <D:propstat><D:prop>
              <D:resourcetype/>
              <D:getcontentlength>2048</D:getcontentlength>
              <D:getlastmodified>Thu, 10 Dec 2026 06:20:00 GMT</D:getlastmodified>
            </D:prop></D:propstat>
          </D:response>
        </D:multistatus>"#;
        let entries = parse_propfind(xml);
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].file_name, "auto-20261210-062000.zip");
        assert_eq!(entries[0].size_bytes, 2048);
        assert_eq!(entries[0].trigger, "auto");
        assert!(entries[0].modified_at.is_some());
    }
}
