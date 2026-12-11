# 14 · WebDAV 数据备份与恢复 · 技术方案

> **状态**：已评审确认（2026-12-10），按确认结果实施并随 v2.2.0 发布（2026-12-11）
> **目标版本**：v2.2.0
> **需求来源**：2026-12-10 需求 + 评审决策——设置中配置 WebDAV（地址 / 用户名 / 密码 / 多级备份目录）；开启后默认每 30 分钟自动备份（可改）；手动备份；仅手动触发恢复且需二次确认；备份数据项由用户勾选。
> **前置阅读**：`01-overview.md`、`02-data-model.md` §6、`04-ui-ux-design.md`、`06-agent-integration.md`、`AGENTS.md`
> **术语**：**远程备份包** = 本机所选数据项打成的 zip 快照；**恢复** = 用远程备份包替换本机**所选数据项**，不做文档级合并。

一句话方案：Rust 后台按间隔把用户勾选的数据项（活动文档 / 回收站 / 应用设置 / 可选 MCP 凭据）打成带校验清单的 zip，上传到用户配置的 WebDAV 多级目录；恢复**只在用户点击按钮并二次确认后**执行：下载 → 校验 → 暂存 → 重启 → 启动最早期换装，换装前自动生成本机安全快照。

---

## 0. 结论先行

| 项 | 结论 |
|---|---|
| 网络层位置 | **Rust 后端**（新增 `backup/` 模块），前端只走 Tauri command；不新增插件权限 |
| WebDAV 客户端 | `reqwest`（blocking + rustls），Basic Auth；自动 MKCOL 创建多级远程目录 |
| 备份范围 | **用户勾选的数据项**：文档与目录（默认开）、回收站（默认开）、应用设置（默认开）、MCP 凭据（默认关）；派生数据不提供勾选项 |
| 备份包 | zip：`manifest.json`（格式版本 / 数据项开关 / 文件 SHA-256 清单）+ 所选数据 |
| 一致性 | 每个 SQLite 用 `VACUUM INTO` 生成快照；包内索引按「所选数据项 + 实际成功打包的文件」裁剪 |
| 调度 | Rust 后台线程，30s tick；默认 **30 分钟**（1–1440 可配）；应用未运行不备份，启动后补一次到期备份 |
| 命名 / 保留 | `auto-*.zip` / `manual-*.zip`；自动备份保留最近 **48 份**（1–200 可配），手动备份不自动删除 |
| 恢复触发 | **仅手动**：设置页「从备份恢复…」→ 选择备份 → 二次确认 → 暂存 → 重启换装。**没有任何自动拉取 / 自动恢复逻辑** |
| 恢复粒度 | 按数据项替换：包里勾选的项覆盖本机；未勾选的项保持本机现状 |
| 配置存储 | `app_data_dir/backup.json`（独立文件）；密码只写不读，前端拿不到明文回显 |
| 主要新增依赖 | `reqwest`（blocking/rustls）、`zip`、`sha2`、`quick-xml`（均已在 `Cargo.lock` 中作为传递依赖存在） |

**一句话数据流**：

```
定时器/手动 ──► 读取勾选项 ──► 快照所选文档库 ──► 裁剪索引 + manifest(哈希)
      ──► 打 zip ──► MKCOL 多级目录 ──► PUT ──► 清理超出保留数的 auto 包

点击「从备份恢复…」──► 列表（PROPFIND）──► 选择 ──► 二次确认
      ──► GET ──► 校验 ──► 解到 restore/staging ──► 写 pending.json ──► 重启
      ──► 启动最早期：本机安全快照 + 按数据项换装 ──► 正常启动
```

---

## 1. 需求拆解与验收口径

| ID | 需求 | 验收口径 |
|---|---|---|
| R1 | 设置中开启 / 关闭 WebDAV 数据备份 | 关闭后不再自动备份；配置保留；手动备份 / 恢复仍可用 |
| R2 | 配置项：地址、用户名、密码、**多级备份目录** | 支持 `tree-todo/backup/` 这类多级目录；系统用 MKCOL 逐级自动创建；地址支持带子路径 |
| R3 | 自动备份，默认 **30 分钟**一次 | 开启后首次自动备份在 30s 内执行；间隔可改为 1–1440 分钟，保存即生效 |
| R4 | 手动备份 | 立即执行；有进行中 / 成功 / 失败反馈；不要求自动备份处于开启状态 |
| R5 | 手动恢复 | **仅在用户点击「从备份恢复…」并二次确认后执行**；无任何自动恢复路径 |
| R6 | 备份数据项可选 | 四类：文档与目录、回收站、应用设置、MCP 凭据；默认前三项勾选、MCP 凭据不勾选；至少勾选一项 |
| R7 | 自动备份失败不打扰 | 失败只更新设置页状态与日志；手动操作失败必须 toast 明确原因 |
| R8 | 恢复安全 | 恢复前自动保留本机安全快照；校验失败不动本机数据；换装失败自动回滚 |
| R9 | 派生数据不参与 | `global.db`（热力图聚合）不提供备份选项，启动后自动重建 |
| R10 | 不阻塞界面 | 备份 / 下载在 Rust 后台线程执行；同一时间最多一个备份或恢复任务 |
| R11 | 备份保留份数 | 自动包默认保留 **48 份**（1–200 可配）；手动包永不自动删除 |
| R12 | 状态可见 | 设置页展示最近成功时间、最近错误、下次预计时间、进行中状态 |

---

## 2. 备份范围与产品语义

### 2.1 数据分类与默认勾选

| 数据项 | 包含内容 | 默认 | 说明 |
|---|---|---|---|
| **文档与目录** | `docs/{id}.db`（活动文档，含节点、备注、执行账本、run 记录）+ `documents.json` 中的 `documents` / `folders` / `lastOpened` / 归档标记 / 排序 | ✅ | 核心数据。若不勾选，恢复时本机活动文档与目录保持不变 |
| **回收站** | `trash/{id}.db` + `documents.json` 中的 `trash` / `trashFolders` | ✅ | 不勾选则包里不含回收站，恢复时本机回收站保持不变 |
| **应用设置** | `documents.json` 中的 `promptConstraints` / `trashRetentionDays` / `mcpEnabled` | ✅ | 不勾选则恢复时保留本机设置 |
| **MCP 凭据** | `mcp.json`（token、端口） | ❌ | 含敏感凭据；跨设备恢复后 Agent 侧配置可能需要同步更新 |
| **本机备份配置** | `backup.json`（WebDAV 地址 / 账号 / 密码） | — | **永不备份**：自引用凭据，且换机应重新填写 |
| **派生数据** | `global.db`（热力图 / 总览聚合） | — | **不提供勾选项**（红线 11）；启动后 `stats.sync_all()` 重建 |
| **设备偏好** | 窗口状态、主题、语言（localStorage / 插件文件） | — | 设备本地偏好，不参与数据备份 |

约束：

- 四项至少勾选一项，否则保存配置时报错。
- 只勾选「MCP 凭据」或「应用设置」时，包内没有文档数据；恢复时按数据项替换，本机文档不受影响。
- 若勾选「文档与目录」但备份时一个活动文档都取不到快照 → 本次备份失败，避免生成无法恢复的空包。

### 2.2 备份 / 恢复语义

| 概念 | 语义 |
|---|---|
| **备份** | 只读快照，不修改本机数据；成功后只更新本机状态（最近备份时间 / 文件名） |
| **恢复触发** | **只有用户手动路径**：设置页按钮 → 选择远程备份 → 二次确认 → 暂存 → 重启换装。应用启动、定时器、网络恢复都不会自动恢复 |
| **恢复粒度** | 按数据项：包内勾选项覆盖本机对应数据；未勾选项保留本机现状（见 §5.6 合并规则） |
| **本机安全快照** | 换装前自动把本机 `documents.json` + `docs/` + `trash/` + `mcp.json` 备份到 `backups/pre-restore-<时间>/`；失败自动回滚 |

### 2.3 非目标（本期不做）

- **不做自动恢复 / 启动自动拉取**：远端数据绝不主动覆盖本机。
- **不做双向同步 / 文档级冲突合并**：多设备同用一个远程目录时，备份是新增版本，恢复是整包替换。
- **不做增量 / 差分备份**：每次打包所选数据项的完整快照。
- **不做备份包加密**：包内 SQLite / JSON 为明文；凭据传输依赖 HTTPS，页面明确提示。
- **不做应用关闭后的定时任务**：应用不运行就不备份。
- **不做单文档 / 单节点级恢复**：恢复粒度是整包（按数据项）。
- **不做系统钥匙串集成**：首版密码存本机配置文件，不写日志、不回显前端。

---

## 3. 核心决策

| # | 问题 | 结论 | 理由 |
|---|---|---|---|
| D1 | 备份逻辑放前端还是 Rust | **Rust** | 需要遍历多文档、SQLite 一致性快照、启动早期换装；也避免给 WebView 新增网络权限 |
| D2 | 包格式 | **新格式 zip + manifest** | 现有 `tree-todo.bundle` 是内容导出，不含回收站 / 目录索引 / 原始 id，不足以整机恢复 |
| D3 | 配置存储 | `app_data_dir/backup.json` | 含凭据且与索引 schema 无关；不污染 `documents.json` |
| D4 | 密码存储 | 本机明文（Unix 0600），前端只写不读 | 跨平台最稳；后续可替换系统钥匙串，接口不变 |
| D5 | 一致性快照 | 每个库 `VACUUM INTO` | 官方推荐、自动处理 WAL、产出单文件；`busy_timeout` 兜住并发写 |
| D6 | 恢复落地方式 | **暂存 + 待换装标记 + 重启后启动最早期换装** | 运行中换 `docs/` 会撞 Windows 文件锁 / 连接句柄 / 统计线程；重启换装无并发写，失败可回滚 |
| D7 | 自动包保留 | `auto-*` 保留最近 **48 份**（1–200 可配）；`manual-*` 永不自动删除 | 30 分钟间隔 ≈ 覆盖 24 小时；手动包代表用户明确意图 |
| D8 | 自动间隔 | 默认 **30 分钟**，1–1440 可配 | 评审确认 |
| D9 | 首次开启 | 30s 内立即备份一次 | 用户填完配置即可验证链路 |
| D10 | 自动失败 | 静默记录，等待一个完整间隔再试 | 离线是常态，不打断用户；避免每 30s 重试 |
| D11 | 备份项 | 文档与目录 / 回收站 / 应用设置 / MCP 凭据，前三个默认开 | 评审要求把决定权交给用户；派生数据不提供选项 |
| D12 | 恢复触发 | **仅手动 + 二次确认**；无自动恢复 | 评审明确要求，避免远端覆盖本机 |
| D13 | 恢复时的未勾选项 | 保留本机现状，不删除、不重置 | 用户没有选择备份的数据，不应在恢复时被动消失 |
| D14 | 远程目录 | 多级路径（如 `tree-todo/backup/`），MKCOL 逐级创建 | 评审要求 |

---

## 4. 备份包格式

### 4.1 zip 结构

```
manifest.json               # 清单（不参与自身哈希）
documents.json              # 索引副本（按数据项与成功文件裁剪）
docs/{id}.db                # 勾选「文档与目录」时存在
trash/{id}.db               # 勾选「回收站」时存在
mcp.json                    # 勾选「MCP 凭据」且本机存在时存在
```

- 不写 `-wal` / `-shm`：`VACUUM INTO` 产物是完整单文件。
- 目录结构与 `app_data_dir` 保持一致，恢复时直接换装。

### 4.2 manifest.json

```json
{
  "format": "tree-todo.backup",
  "version": 1,
  "appVersion": "2.2.0",
  "createdAt": "2026-12-10T06:20:00Z",
  "trigger": "auto",
  "included": {
    "documents": true,
    "trash": true,
    "settings": true,
    "mcpCredentials": false
  },
  "indexSchemaVersion": 3,
  "appDocSchemaVersion": 4,
  "documentCount": 3,
  "trashDocumentCount": 1,
  "totalBytes": 524288,
  "files": [
    { "path": "documents.json", "size": 2048, "sha256": "…" },
    { "path": "docs/1f0c….db", "size": 81920, "sha256": "…" },
    { "path": "trash/9ab2….db", "size": 40960, "sha256": "…" }
  ]
}
```

- `format` 不匹配 → 拒绝；`version` 高于当前支持 → 拒绝并提示升级。
- `files` 覆盖除 `manifest.json` 外的全部条目；恢复时逐项校验大小与 SHA-256。
- `appDocSchemaVersion` 只是打包时应用的当前 schema；恢复校验以每个 db 内的 `schema_version` 为准（允许 ≤ 当前 `CURRENT_SCHEMA`）。
- `included` 决定恢复时的合并范围，不依赖包内字段猜测。

### 4.3 包内自洽规则

1. 活动文档：快照成功 → 保留在包内 `documents`；失败 / 文件不存在 → 从包内索引移除该条目并记录 warning，不阻断整体备份。
2. 回收站：同理；快照失败的文档从 `trash` / `trashFolders[].documents` 剔除，空目录条目保留。
3. 未勾选的数据项：包内对应数组清空 / 字段置默认 / 文件不写入，避免「没勾选却上传了」。
4. `lastOpened` 指向被剔除文档时回落到第一个活动文档；没有活动文档时置 `null`。
5. 勾选「文档与目录」但最终没有任何活动文档快照 → 本次备份失败（不生成空包）。

### 4.4 命名与保留

- 文件名使用 UTC：`auto-20261210-062000.zip`、`manual-20261210-071500.zip`。
- 上传成功后 `PROPFIND` 列目录，仅处理 `auto-` 前缀 `.zip`，按 `getlastmodified` 倒序，超出 `retention` 份的逐个 `DELETE`；删除失败只记日志。
- 手动包不参与清理。

---

## 5. Rust 设计

### 5.1 模块划分

```
src-tauri/src/backup/
  mod.rs        # BackupService：配置、状态、定时线程、入口编排
  config.rs     # BackupConfig / BackupConfigView / backup.json 原子读写
  pack.rs       # VACUUM INTO、索引裁剪、zip、manifest、SHA-256
  webdav.rs     # PROPFIND / MKCOL / PUT / GET / DELETE
  restore.rs    # 下载校验、staging、pending 标记、启动换装、安全快照
src-tauri/src/commands/backup.rs   # 薄命令层：参数校验 + 调用 backup/
```

### 5.2 配置与状态文件

`app_data_dir/backup.json`：

```json
{
  "version": 1,
  "enabled": false,
  "url": "https://dav.example.com/dav/",
  "username": "user",
  "password": "app-password",
  "remoteDir": "tree-todo/backup",
  "intervalMinutes": 30,
  "retention": 48,
  "items": {
    "documents": true,
    "trash": true,
    "settings": true,
    "mcpCredentials": false
  },
  "lastBackupAt": null,
  "lastBackupFile": null,
  "lastError": null,
  "lastFailureAt": null
}
```

- 校验：`url` 必须 `http(s)://`；`remoteDir` 逐段清洗（去空段 / `.`，拒绝 `..`），合法多级路径；`intervalMinutes` 1–1440；`retention` 1–200；四项至少选一。
- 原子写：`tmp → fsync → rename`；Unix 写后 `chmod 600`。
- `lastBackupAt` 只在成功后更新；失败只更新 `lastError` / `lastFailureAt`。
- 失败重试节奏：`max(lastBackupAt, lastFailureAt) + interval`，避免每 30s 重试。
- `get_backup_config` 不返回密码，只返回 `hasPassword`。

### 5.3 服务与调度

```rust
pub struct BackupService {
    app: AppHandle,
    docs: DocStore,
    config_path: PathBuf,
    running: AtomicBool,
    restore_pending: AtomicBool,
    status: Mutex<BackupStatus>,
}
```

- 调度线程：首次 sleep 60s（避开启动迁移 / 统计对账），之后每 30s tick；配置启用且到期 → 自动备份。
- 应用未运行 = 不备份；启动后只补一次，不追补多个周期。
- `running` 用 `compare_exchange` 抢占；手动撞自动返回 `BackupBusy`；恢复前同样抢占并置 `restore_pending`。
- 配置保存不等待当前任务；当前任务使用开始时快照的配置。

### 5.4 备份流程

```
1. 抢占 running；读取配置并校验（至少一个数据项）
2. 临时目录 app_data/tmp/backup-<uuid>/
3. load_index() 取索引快照
4. 勾选「文档与目录」→ 逐文档 VACUUM INTO temp/docs/{id}.db（失败剔除条目）
5. 勾选「回收站」→ 逐回收站文档 VACUUM INTO temp/trash/{id}.db（失败剔除条目）
6. 勾选「MCP 凭据」且 mcp.json 存在 → 复制到 temp/mcp.json
7. 按勾选项裁剪索引副本，写入 temp/documents.json
8. 计算 SHA-256 + 生成 manifest.json
9. 打 zip 到临时文件
10. WebDAV：MKCOL 多级目录（逐级，405 视为已存在）→ PUT
11. 成功：更新 lastBackupAt / lastBackupFile / lastError=null；清理超出保留数的 auto 包
12. 释放 running；删除临时目录；推送 backup:status
```

- 备份不阻塞编辑；SQLite 快照读与写入并发由 WAL + busy_timeout 保证。
- 成功 / 失败 / 超时都清理临时目录；启动时清理残留 `tmp/backup-*`。

### 5.5 WebDAV 客户端

| 操作 | 方法 | 说明 |
|---|---|---|
| 测试连接 | `PROPFIND` Depth:0 远程目录 | 404 先 MKCOL 创建；认证 / 权限错误明确提示 |
| 写权限测试 | `PUT` 远程目录 `.write-test` 后 `DELETE` | 只读账号在测试阶段暴露 |
| 确保多级目录 | `MKCOL` 逐级 | `405 Already Exists` 视为成功；`409` 父级缺失则继续向上创建 |
| 上传 | `PUT` | `Content-Type: application/zip`；超时 120s |
| 列表 | `PROPFIND` Depth:1 | 解析 `getcontentlength` / `getlastmodified` / `resourcetype`，只保留 `.zip` |
| 下载 | `GET` | 写临时文件；大小与 Content-Length 不一致视为失败 |
| 删除 | `DELETE` | 404 视为已删除 |

- `reqwest::blocking::Client`，rustls + 系统根证书；connect 15s / 总 120s；Basic Auth 预置。
- URL 用 `reqwest::Url` 的 path segments 拼接，自动 percent-encode。
- PROPFIND XML 用 `quick-xml` 按 local name 解析（兼容 Nextcloud / 坚果云 / 群晖）。
- 错误映射：401 认证失败；403 无权限；404 文件不存在；507 空间不足；5xx / 超时服务不可用。
- 日志与错误**不得**包含密码；不记录带 userinfo 的 URL。

### 5.6 恢复设计

#### 触发约束

- 只有 `restore_backup` 命令会创建待换装标记；没有定时触发、没有启动自动拉取。
- 前端流程强制二次确认：点击「从备份恢复…」（第一个弹窗：列表 + 风险说明）→ 选中备份点「恢复并重启」→ 第二个确认弹窗（明确覆盖风险）→ 才调用命令。

#### 阶段 A：下载、校验、暂存（应用运行中）

```
1. 抢占 running；要求配置已保存（enabled 不是前提）
2. GET 远程包 → restore/download-<uuid>.zip
3. 校验：
   a. zip 可读；manifest 存在；format / version 支持
   b. 路径白名单：manifest.json、documents.json、docs/<id>.db、trash/<id>.db、mcp.json；禁止 .. / 绝对路径
   c. 每个文件 size + SHA-256 与 manifest 一致
   d. documents.json 可解析，schemaVersion ≤ INDEX_SCHEMA_VERSION
   e. 按 manifest.included 严格校验：勾选项引用的 db 必须存在
   f. 每个 db 只读打开：PRAGMA quick_check == ok；schema_version ≤ CURRENT_SCHEMA
4. 解压到 restore/staging-<uuid>/
5. 写 restore/pending.json（含 stagingDir / fileName / items / phase=staged）
6. 置 restore_pending=true；返回 RestoreStageResult
7. 前端确认后半段：调用 relaunch() 重启
```

任一步失败：删除下载与暂存，返回错误，本机数据完全不动。

#### 阶段 B：启动换装（`lib.rs` setup 最早期）

在 `DocStore::new` / `ensure()` / 打开当前文档 / 统计线程之前：

```
1. 读取 restore/pending.json；无则跳过
2. 校验 staging 完整
3. 把 pending.phase 改为 applying，并记录 safetyDir
4. 本机安全快照 backups/pre-restore-<时间>/：documents.json + docs/ + trash/ + mcp.json
5. 按数据项合并索引：
   - included.documents → 包内 documents/folders/lastOpened
   - included.trash     → 包内 trash/trashFolders
   - included.settings  → 包内 promptConstraints/trashRetentionDays/mcpEnabled
   - 未勾选的数组 / 字段保持本机值
6. 按数据项换文件：
   - included.documents → 替换 docs/
   - included.trash     → 替换 trash/
   - included.mcpCredentials 且包内有 mcp.json → 替换 mcp.json
7. 写 safety/.applied → 清理 pending/staging → 写 restore/last-result.json（成功）
8. 失败 / 启动时发现 applying 但无 .applied → 从安全快照回滚，写失败结果，继续用旧数据启动
```

要点：

- 启动最早期没有 SQLite 连接 / 统计线程 / MCP 服务，天然无文件锁竞争。
- 中断可恢复：`pending.phase=applying` + `safety/.applied` 判断「继续完成」还是「回滚」。
- 安全快照保留最近 3 份；不占用用户备份目录。
- 恢复成功后正常启动：`ensure()` 补索引、`Db::open` 迁移旧 schema、`stats.sync_all()` 重建 `global.db`。
- 前端启动后调用 `take_restore_result()` 读取并删除结果文件，toast 展示「恢复成功 / 失败原因」。

### 5.7 错误类型（`error.rs`）

| 变体 | code | 场景 |
|---|---|---|
| `BackupConfig(String)` | `BackupConfig` | 配置缺失 / URL 非法 / 间隔越界 / 目录非法 / 未选数据项 |
| `BackupNetwork(String)` | `BackupNetwork` | 连接失败、超时、DNS、TLS |
| `BackupRemote { status: u16, message: String }` | `BackupRemote` | HTTP 401/403/404/507/5xx |
| `BackupFormat(String)` | `BackupFormat` | 包结构 / 版本 / 哈希 / SQLite 校验失败 |
| `BackupBusy` | `BackupBusy` | 已有备份或恢复任务 |

### 5.8 Tauri commands（`commands/backup.rs`）

| command | 入参 | 返回 | 说明 |
|---|---|---|---|
| `get_backup_config` | — | `BackupConfigView` | 不含密码，`hasPassword` 标识 |
| `save_backup_config` | `input: BackupConfigInput` | `BackupConfigView` | `password: Option<String>`：缺省 = 保持，空串 = 清除 |
| `test_backup_connection` | `input: BackupConfigInput` | `BackupTestResult` | 允许测试未保存草稿 |
| `backup_now` | — | `BackupRunResult` | 手动备份；不要求 `enabled=true` |
| `get_backup_status` | — | `BackupStatus` | 最近成功 / 失败 / 下次预计 / running / restorePending |
| `list_remote_backups` | — | `Vec<RemoteBackup>` | 按时间倒序 |
| `restore_backup` | `fileName: String` | `RestoreStageResult` | 下载 + 校验 + 暂存；成功后前端重启 |
| `take_restore_result` | — | `Option<RestoreResult>` | 启动后取一次结果并清除 |

- 耗时命令（`test` / `list` / `backup_now` / `restore_backup`）使用 `async fn` + `spawn_blocking`，避免阻塞主线程。
- 事件：`backup:status`（开始 / 成功 / 失败）与 `backup:restore-progress`（downloading / verifying / staging）。

### 5.9 `lib.rs` 改动顺序

1. `setup` 创建 `DocStore` 之前：`backup::restore::apply_pending(&data_dir)`。
2. 现有初始化完成后：构造 `BackupService`，`app.manage(...)`。
3. 启动调度线程（服务内部先等 60s）。
4. 注册 §5.8 的 8 个命令。
5. 不新增 Tauri 插件、不改 capabilities。

---

## 6. 前端设计

### 6.1 IPC 与类型

- `src/ipc/types.ts`：`BackupItems`、`BackupConfigView`、`BackupConfigInput`、`BackupStatus`、`BackupTestResult`、`BackupRunResult`、`RemoteBackup`、`RestoreStageResult`、`RestoreResult`。
- `src/ipc/index.ts`：追加 8 个函数，组件禁止裸调 `invoke`。

### 6.2 `src/stores/backupStore.ts`（新增）

```ts
interface BackupState {
  config: BackupConfigView | null;
  status: BackupStatus | null;
  loading: boolean;
  saving: boolean;
  testing: boolean;
  backingUp: boolean;
  restoring: boolean;
  load(): Promise<void>;
  save(input: BackupConfigInput): Promise<boolean>;
  test(input: BackupConfigInput): Promise<BackupTestResult | null>;
  backupNow(): Promise<void>;
  listRemote(): Promise<RemoteBackup[]>;
  restore(fileName: string): Promise<boolean>;
}
```

- `App.tsx` 启动订阅 `backup:status`、调用 `takeRestoreResult()` 展示结果 toast。

### 6.3 设置页「数据备份」区块

位置：`SettingsView.tsx`，「MCP 集成」之后、「回收站」之前；沿用现有 `section` 与 token 样式。

```
┌ 数据备份 ─────────────────────────────────────────── [开关] ┐
│ WebDAV 地址    [https://dav.example.com/dav/            ] │
│ 用户名 / 密码  [user                  ] [•••• 已保存    ] │
│ 备份目录       [tree-todo/backup       ] 多级目录自动创建 │
│ 备份间隔       [30] 分钟      自动备份保留 [48] 份        │
│ 备份内容                                                    │
│  ☑ 文档与目录（活动文档、目录结构、归档与排序）             │
│  ☑ 回收站（已删除的文档）                                   │
│  ☑ 应用设置（Prompt 约束、回收站保留天数、MCP 开关）        │
│  ☐ MCP 凭据（token，恢复后会覆盖本机 Agent 凭据）           │
│ 状态：最近备份 2026-12-10 14:20 成功 · 下次约 14:50         │
│ [保存配置] [测试连接] [立即备份] [从备份恢复…]              │
└────────────────────────────────────────────────────────────┘
```

- 开关 / 表单修改后点「保存配置」；「测试连接」直接用当前草稿。
- 「立即备份」若草稿有未保存修改，先保存再执行。
- 未配置地址时禁用「立即备份 / 从备份恢复…」。
- 密码框留空 = 保持已保存密码；`hasPassword=false` 时按需填写。
- 备份中按钮显示「备份中…」；状态点：灰（关闭）/ 蓝（已开启）/ 旋转（进行中）/ 红（最近失败）。

### 6.4 恢复弹窗（`RestoreBackupDialog.tsx`，新增）

**第一层：列表 + 风险说明**

```
┌ 从 WebDAV 恢复 ───────────────────────────────────── ✕ ┐
│ ⚠ 恢复会用远程备份覆盖本机所选数据项。                    │
│   未包含在备份中的项保持本机现状；换装前会自动生成本机安全快照。│
│ [刷新]                                                  │
│ ┌─────────────────────────────────────────────────────┐ │
│ │ ○ auto-20261210-062000.zip   1.2 MB   14:20 自动    │ │
│ │ ○ manual-20261210-071500.zip 1.2 MB   15:15 手动    │ │
│ └─────────────────────────────────────────────────────┘ │
│                            取消        恢复并重启       │
└─────────────────────────────────────────────────────────┘
```

**第二层：二次确认（点击「恢复并重启」后）**

```
┌ 确认覆盖本机数据？ ─────────────────────────────────┐
│ 将使用 auto-20261210-062000.zip（2026-12-10 14:20） │
│ 恢复以下数据项：文档与目录、回收站、应用设置。        │
│ 本机对应数据会被覆盖；换装前自动保留安全快照。         │
│                        取消        确认覆盖并重启     │
└──────────────────────────────────────────────────────┘
```

- 阶段提示：下载 → 校验 → 暂存 → 重启。
- 远程列表空态：「远程目录还没有备份」。
- 暂存成功 → toast「恢复包已准备好，应用即将重启」→ `relaunch()`。
- 重启后由 `takeRestoreResult()` 展示最终结果。

### 6.5 i18n

中文原文即 key，新增文案同时补 `src/i18n/en.ts`；错误码补 `ERROR_CODE_EN`。

---

## 7. 安全

| 项 | 措施 |
|---|---|
| 传输 | 默认要求 HTTPS；填写 HTTP 时展示黄色「明文传输」警告但允许（局域网 / 自建） |
| 凭据存储 | `backup.json` 本机明文；Unix 0600；日志与错误不含密码 |
| 凭据回显 | `get_backup_config` 不返回密码；留空 = 保持原值 |
| 包安全 | 恢复严格校验路径、大小、SHA-256、SQLite `quick_check`、schema 版本 |
| 数据覆盖 | 仅手动恢复 + 二次确认；换装前安全快照；失败自动回滚 |
| 服务器信任 | rustls 系统根证书；不提供跳过证书校验选项 |
| 权限最小化 | 所有网络请求在 Rust 侧，不新增 WebView 权限 |

> 备份包内是未加密的 SQLite / JSON（含任务正文与备注）；WebDAV 服务商不可信时需自行评估。

---

## 8. 异常与边界

| # | 场景 | 期望行为 |
|---|---|---|
| E1 | 无网络 / 超时 | 自动静默记状态；手动 toast；本机数据不受影响 |
| E2 | 401 / 403 | 明确提示检查账号密码 / 权限；自动静默 |
| E3 | 多级目录不存在 | MKCOL 逐级创建；403 报无权限 |
| E4 | 上传中断 / 应用退出 | 远程留下不完整 zip；恢复校验拒绝；下次备份继续 |
| E5 | 507 空间不足 | 手动提示；自动静默；失败不清理旧包 |
| E6 | 备份中删除 / 切换文档 | 索引快照 + 单库快照；缺失文件从包内索引剔除；包仍自洽 |
| E7 | 备份中强杀 | 临时目录残留，下次启动清理；半成品包被校验拒绝 |
| E8 | 下载中关闭弹窗 | 后台继续到暂存完成；设置页显示「恢复包已就绪」 |
| E9 | 备份包 schema 过新 | 恢复拒绝，提示升级应用 |
| E10 | 包损坏 / 哈希不符 / SQLite 打不开 | 拒绝并清理暂存；本机数据不动 |
| E11 | 换装中断电 | 下次启动按 `pending` + `safety/.applied` 继续或回滚 |
| E12 | 多设备共用远程目录 | auto 包按时间保留 48 份，可能清掉其他设备旧包；建议按设备配置不同目录 |
| E13 | 自动 + 手动同时 | 后到者 `BackupBusy` |
| E14 | 长时间未运行 | 启动 60s 后补一次，不连续补跑 |
| E15 | MCP 执行中恢复 | 弹窗提示重启会断开 Agent；重启后账本随所选文档库还原 |
| E16 | 只勾选非文档项 | 允许；包内无 docs/，恢复时本机文档不受影响 |
| E17 | 系统时间异常 | 到期与文件名用 UTC；时间回拨时可手动备份 |
| E18 | 旧 schema 文档迁移中 | busy_timeout；冲突则本次失败，下个周期重试 |

---

## 9. 测试方案

### 9.1 Rust 单测

| 模块 | 用例 |
|---|---|
| `config.rs` | 默认值 / 区间校验 / 非法 URL / 多级目录清洗 / 密码保持 / 至少一项 / 原子写 |
| `pack.rs` | 打包 → 校验；各数据项组合；缺失文档剔除；manifest 哈希；空文档拒绝；VACUUM 产物可打开 |
| `webdav.rs` | URL 拼接 / MKCOL 多级顺序 / PROPFIND 解析 / HTTP 状态映射 |
| `restore.rs` | 哈希不符 / 路径穿越 / schema 过新 / 按数据项合并 / 回滚 / 重入 |
| `commands` | 参数校验、Busy 互斥、密码不回显 |

### 9.2 联调

- 使用内网 WebDAV 测试服务器（`http://192.168.31.98:9004`，凭据不入库、不写文档），验证多级目录创建、上传、列表、下载、删除。
- 真实服务补充：坚果云、Nextcloud、群晖。

### 9.3 验收用例

| # | 用例 | 预期 |
|---|---|---|
| U-01 | 填配置 → 测试连接 | 成功；错误密码 / 只读账号明确提示 |
| U-02 | 备份目录填 `tree-todo/backup/` | 远程自动创建两级目录 |
| U-03 | 开启自动备份 | 30s 内出现 `auto-*.zip`；状态显示最近 / 下次时间 |
| U-04 | 间隔改为 1 分钟 | 下一周期按新间隔执行 |
| U-05 | 关闭自动备份 | 不再新增自动包；手动仍可用 |
| U-06 | 手动备份 | 出现 `manual-*.zip`；toast 文件名与大小 |
| U-07 | 保留 48 份 | 第 49 个 auto 包出现后最旧的被删；manual 全保留 |
| U-08 | 取消勾选回收站后备份 | 包内无 trash；恢复后本机回收站保持现状 |
| U-09 | 恢复旧包 | 二次确认后下载 → 重启 → 所选数据项回到备份时刻 |
| U-10 | 恢复损坏包 / 高版本包 | 拒绝；本机数据不变 |
| U-11 | 不点恢复按钮 | 无论启动多少次都不会自动恢复 |
| U-12 | 恢复中断电 | 下次启动继续或回滚，不出现空文档 / 坏索引 |
| U-13 | 备份中删除当前文档 | 包可恢复，被删文档不在包内索引 |
| U-14 | 多设备恢复 | 本机被整体替换；恢复前数据在安全快照 |

---

## 10. 实施顺序与改动清单

| 阶段 | 内容 |
|---|---|
| P0 | `backup.json` 配置 + 命令 + 设置页表单 / 测试连接 |
| P1 | 打包 + 上传 + 手动备份 + 远程列表 |
| P2 | 调度线程 + 自动备份 + 保留策略 + 状态事件 |
| P3 | 手动恢复 + 二次确认 + 暂存 + 重启换装 + 安全快照 |
| P4 | 单测 + WebDAV 联调 + 真机截图 + 文档同步 |

| 文件 | 改动 |
|---|---|
| `src-tauri/Cargo.toml` | + `reqwest`（blocking/rustls）、`zip`、`sha2`、`quick-xml` |
| `src-tauri/src/error.rs` | + 5 个备份错误变体与 code |
| `src-tauri/src/backup/*` | 新增（config / pack / webdav / restore / mod） |
| `src-tauri/src/commands/backup.rs` | 新增 8 个命令 |
| `src-tauri/src/commands/mod.rs` | + backup |
| `src-tauri/src/lib.rs` | 启动最早恢复换装；挂载服务；启动调度；注册命令 |
| `src/ipc/types.ts` / `index.ts` | + 备份类型与命令 |
| `src/stores/backupStore.ts` | 新增 |
| `src/components/RestoreBackupDialog.tsx` | 新增 |
| `src/views/settings/SettingsView.tsx` | + 数据备份区块 |
| `src/App.tsx` | 订阅状态事件、恢复结果 toast |
| `src/i18n/en.ts` | + 文案与错误码 |
| `CHANGELOG.md`、`docs/01/03/04/05` | 文档同步 |
| `README.md` / `README.zh-CN.md` | 功能列表（中英同步） |

---

## 11. 评审确认记录（2026-12-10）

| # | 决策 |
|---|---|
| 1 | 配置除地址 / 用户名 / 密码外，增加**多级备份目录**（如 `tree-todo/backup/`），系统自动创建目录结构 |
| 2 | **不做自动恢复**；只有手动点击「从远程备份恢复」并二次确认后才执行覆盖 |
| 3 | 备份数据项由用户勾选；派生数据不做勾选项；默认勾选文档与目录、回收站、应用设置，MCP 凭据默认不勾选 |
| 4 | 自动间隔默认 **30 分钟**（可改）；自动包默认保留 **48 份**（可改） |
| 5 | 回收站作为可勾选项，默认勾选 |
| 6 | 其余未特别说明项按本方案原建议执行 |

---

## 12. 文档同步（合入时）

| 文档 | 更新内容 |
|---|---|
| `01-overview.md` | 架构 / 依赖补备份模块与 `backup.json` |
| `02-data-model.md` | `app_data_dir` 文件清单补 `backup.json`、`restore/`、`backups/pre-restore-*` |
| `03-feature-design.md` | 功能表新增「WebDAV 备份与恢复」 |
| `04-ui-ux-design.md` | 设置页备份区块、恢复双层弹窗 |
| `05-roadmap.md` | 新里程碑（v2.2.0） |
| `AGENTS.md` | 红线：备份只读；恢复仅手动 + 二次确认 + 重启换装；`global.db` 不备份 |
| `CHANGELOG.md` / `README` 中英 | 新功能条目 |
