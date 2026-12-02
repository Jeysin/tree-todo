# 12 · 文档 / 目录归档 · 技术方案

> **状态**：v2 方案待评审（按 2026-12-01 评审意见重写；v1 已废弃）
> **目标版本**：v2.2.0（建议）
> **前置阅读**：`01-overview.md`（定位）、`02-data-model.md`（索引与不变量）、`03-feature-design.md`（功能与 IPC）、`04-ui-ux-design.md`（布局与视觉 token）、`AGENTS.md`（领域红线）
> **术语**：**归档** = 把文档或目录暂时移出侧栏的「当前工作集」，数据、统计、编辑能力全部保留；归档不是删除，也不进回收站。

一句话方案：在 `DocMeta` / `FolderMeta` 上增加 `archivedAt` 标记，归档只改变**侧栏可见性**与**归档页归类**，不移动文件、不影响编辑，也不改变总览统计数字；侧栏底部工具区提供「归档 / 回收站 / 设置」三格入口；归档页按本地日期分组、归档时间倒序展示，文档可直接打开编辑，只有点击「恢复」才清除归档标记。

---

## 0. v1 → v2 修订说明

v1 把归档设计成「另一种存储状态」：文件搬到 `archive/`、元数据写入独立快照、统计排除、归档内容只读。评审后产品语义明确为「归档只是暂时不关注」，v1 在三个根本点上不成立，v2 整体替换：

| # | v1 方案 | v2 方案 | 原因 |
|---|---|---|---|
| 1 | 新增 `archive` / `archiveFolders` 快照，db 文件搬到 `archive/` | `DocMeta` / `FolderMeta` 增加 `archivedAt`，文件留在 `docs/` | 归档文档要能直接打开、编辑、保存；文件搬移会让打开路径、当前文档、统计、导出都要写第二套逻辑 |
| 2 | 入口放侧栏导航区「总览」下方 | 入口放底部工具区，三格图标 | 评审选择方案 B |
| 3 | 右键菜单分「归档文档」「归档目录」 | 统一叫「归档」 | 右键时对象类型已确定，文案不必重复 |
| 4 | 归档文档只读，必须先恢复 | 归档文档可直接打开、编辑、保存，归档状态保持不变 | 评审要求；归档不是封存 |
| 5 | 归档不计入总览 / 统计 | **归档计入总览 / 统计** | 归档是常用操作；排除会让全年热力图失去意义 |
| 6 | 恢复时搬回文件 + 合并快照 | 仅清除 `archivedAt` | 没有文件操作，恢复即时、无 id 冲突 |

v1 保留下来的部分：归档页的时间线分组、日期标签规则、目录可展开、空态与可访问性基线。这些与存储模型无关，仍然成立。

---

## 1. 产品语义与范围

### 1.1 三种状态

| 状态 | 数据位置 | 侧栏 | 归档页 | 总览统计 | 可编辑 | 进入方式 |
|---|---|---|---|---|---|---|
| **活动** | `docs/{id}.db` | 显示 | 不显示 | 计入 | 是 | 新建 / 导入 / 恢复 |
| **归档** | `docs/{id}.db`（原地不动） | 隐藏 | 显示 | **计入** | **是** | 右键「归档」 |
| **回收站** | `trash/{id}.db` | 隐藏 | 不显示 | 不计入 | 否 | 删除 |

核心区分：

- **归档 = 暂时不关注**：数据还在、能打开、能改、能统计、能导出，只是不在侧栏占位置。
- **回收站 = 不要了**：数据移出活动索引与统计，等待恢复或彻底删除。
- 两者正交：归档不会让数字下降，删除才会。

### 1.2 需求拆解

| # | 需求 | 验收要点 |
|---|---|---|
| R1 | 侧栏文档 / 目录右键菜单新增「归档」 | 点击后对应条目从侧栏消失 |
| R2 | 归档目录时整棵子树一起隐藏 | 子目录与其中文档都不再出现在侧栏 |
| R3 | 归档数据与活动数据在侧栏分离 | 归档后不出现在侧栏、拖动目标、「移动到…」的目录列表中 |
| R4 | 底部工具区提供归档入口 | 与回收站、设置并排，不拥挤；不显示数量徽标 |
| R5 | 归档页按归档时间倒序 + 日期分组 | 今日 / 昨日 / MM月DD日 / YYYY年M月D日 |
| R6 | 点击归档文档可直接查看、编辑、保存 | 打开后与普通文档完全一致，归档标记不变 |
| R7 | 只有「恢复」才让归档文档回到侧栏 | 恢复即清除标记，不改文件、不丢内容 |
| R8 | 归档数据计入总览统计 | 归档 / 恢复前后热力图数字不变 |

### 1.3 非目标（本版不做）

- **不做归档页内联编辑**：点击归档文档是打开到正常文档视图编辑，不在列表里直接改节点。
- **不做归档页内彻底删除**：删除仍由回收站负责；需要删除请先恢复，再从侧栏删除。
- **不做单个子文档的恢复**：目录条目整体恢复；子文档可以直接打开编辑，但恢复粒度是顶层归档条目。
- **不做归档搜索 / 类型筛选**：归档是小数据集，时间线足够。
- **不做节点级（任务节点）归档**：归档粒度是文档与目录。
- **不移动文件、不建 `archive/` 目录、不做自动清理**：归档不是存储迁移，也不是删除。
- **不进 Ctrl+Z 撤销历史**：归档 / 恢复是索引元数据操作，文档内撤销历史不覆盖它；撤销路径是归档页「恢复」。

---

## 2. 核心决策

| 问题 | 结论 | 理由 |
|---|---|---|
| 归档状态存哪 | `DocMeta.archivedAt` / `FolderMeta.archivedAt`（ISO 8601 UTC） | 单一真相源：文档仍留在 `documents` 数组、文件仍在 `docs/`，所有按索引遍历的功能自动保持一致 |
| 是否移动文件 | **否** | 打开、编辑、统计、MCP、导出、迁移都不需要第二条路径；没有 Windows 文件锁问题 |
| 是否新增索引数组 | **否** | 归档状态是条目自身属性，不需要独立快照；避免 `archive` 与 `documents` 两份元数据漂移 |
| 是否升索引版本 | **否**，`INDEX_SCHEMA_VERSION` 保持 3 | 纯加法字段 + `serde(default)`；与 v0.7 `promptConstraints`、v2.1 `mcpEnabled` 的兼容方式一致 |
| 是否改文档库 schema | **否** | 每个文档的 SQLite 结构保持 v4 |
| 归档当前文档 | 保持打开、继续编辑；侧栏移除该行；顶栏显示「已归档」标记 | 归档不是关闭，用户可能正在整理中 |
| 归档目录 | 整棵子树隐藏；目录条目进归档页；**子树内原有的独立归档标记被收编清除** | 归档整个目录 = 把这一整块收起来，目录成为唯一归档条目；恢复时整体回来 |
| 统计口径 | 归档文档全部计入；回收站仍不计入 | `stats.rs::sync_all` 以 `index.documents` 为活动集合，归档文档仍在其中，无需改统计代码 |
| 恢复 | 只清除 `archivedAt`，不改文件、不改位置 | 配合「归档项不可能位于归档目录内」的不变量，清除标记后必然重新可见 |
| 排序 | 后端按 `archivedAt` 倒序；前端按本地日期分组 | 日期分组依赖用户时区，必须前端做；后端只保证稳定倒序 |
| 撤销 | 不进 Ctrl+Z；归档页「恢复」 | 归档是索引级操作，强行接入节点撤销会扩大事务边界 |

---

## 3. 数据模型

### 3.1 Rust 结构（`src-tauri/src/model.rs`）

```rust
pub struct DocMeta {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub folder_id: Option<String>,
    pub created_at: String,
    #[serde(default)]
    pub position: f64,
    #[serde(default)]
    pub workspace: Option<String>,
    /// v2.2：归档时间；None = 活动文档。
    /// 归档只影响侧栏展示与归档页归类，不改变文件位置、可编辑性与统计口径。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archived_at: Option<String>,
}

pub struct FolderMeta {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub parent_id: Option<String>,
    pub created_at: String,
    #[serde(default)]
    pub position: f64,
    /// v2.2：归档时间；None = 活动目录。归档目录的子树内不存在独立的归档标记。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archived_at: Option<String>,
}
```

`DocIndex` **不新增字段**，`INDEX_SCHEMA_VERSION` 保持 3。`DocStore::ensure`、`create`、`restore` 以及测试里手工构造 `DocMeta` / `FolderMeta` 的位置补 `archived_at: None`（编译器会逐处提示）。

### 3.2 前端类型（`src/ipc/types.ts`）

```ts
export interface DocMeta {
  // ... 既有字段
  /** v2.2：归档时间；缺省 / null 表示活动文档。 */
  archivedAt?: string | null;
}

export interface FolderMeta {
  // ... 既有字段
  /** v2.2：归档时间；缺省 / null 表示活动目录。 */
  archivedAt?: string | null;
}
```

### 3.3 归档页 DTO（Rust）

```rust
/// 归档页列表项。目录条目携带整棵子树的元数据，供前端展开渲染。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveItem {
    pub id: String,
    /// "doc" | "folder"
    pub kind: String,
    pub name: String,
    pub archived_at: String,
    /// 目录条目为子树内文档数；文档条目固定为 1。
    pub document_count: usize,
    /// 目录条目的子目录数（不含自身）；文档条目为 0。
    pub folder_count: usize,
    /// 仅目录条目：包含根目录在内的整棵子树。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub folders: Vec<FolderMeta>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub documents: Vec<DocMeta>,
}
```

`ArchiveItem` 是**运行时 DTO**，不落盘；目录条目的 `folders` / `documents` 从活动索引即时收集。

### 3.4 归档状态判定与不变量

**判定**：一个条目「已归档」= 自身 `archivedAt` 非空，**或**任一祖先目录 `archivedAt` 非空。

**不变量**：

| # | 不变量 |
|---|---|
| A1 | 归档只改元数据：不移动 `docs/{id}.db`，不改文档库 schema，不影响节点编辑与保存 |
| A2 | 归档条目的祖先目录一定不是归档状态（归档目录时收编子树，见下） |
| A3 | 归档目录的子树内不存在独立的 `archivedAt` 标记；目录是唯一归档条目 |
| A4 | 归档文档始终在 `index.documents` 中，因此天然进入总览统计、导出、迁移与过期扫描 |
| A5 | 回收站是唯一移动文件、退出统计的路径；归档不删除、不自动清理 |
| A6 | 归档 / 恢复不切换当前文档、不改 `last_opened`、不进节点撤销历史 |

**目录归档的「收编」规则**：归档目录 F 时：

1. 给 F 写入 `archivedAt = now`；
2. 清空 F 子树内所有目录与文档的 `archivedAt`（如果它们之前被单独归档过）。

效果：F 成为唯一归档条目，归档页只出现一条记录；恢复 F 时整棵子树一起回来。这避免了「子条目既在目录里、又是独立归档项」的嵌套状态，也让 A2/A3 始终成立。

**由 A2/A3 得到的简化**：恢复任意归档条目时，它的父目录一定是活动目录（或根层），因此**清除标记后必然重新可见**，不需要像回收站那样做「原目录不存在则回落根层」的兜底。

### 3.5 索引兼容与降级

- 旧索引没有 `archivedAt` 字段：`serde(default)` 读成 `None`，所有条目为活动状态。
- 不写索引迁移代码，不改 `schemaVersion`。
- **降级使用旧版本**：旧版本会忽略 `archivedAt` 字段，归档内容重新出现在侧栏（表现为普通文档）。数据不丢、不损坏；升级回来后归档状态恢复。发布说明中注明。
- `documents.json` 的体积只增加每条目一个时间字符串，不复制元数据。

### 3.6 存储布局（不变）

```text
app_data_dir/
├── documents.json          # 活动 + 归档共享同一索引（archivedAt 区分）
├── docs/{id}.db            # 活动与归档文档都在这里
└── trash/{id}.db           # 只有回收站文档在这里
```

---

## 4. 后端设计

### 4.1 存储层（`src-tauri/src/storage.rs`）

```rust
impl DocStore {
    pub fn archive_document(&self, id: &str) -> AppResult<DocIndex>;
    pub fn archive_folder(&self, id: &str) -> AppResult<DocIndex>;
    pub fn archive_list(&self) -> AppResult<Vec<ArchiveItem>>;
    pub fn restore_archive(&self, id: &str) -> AppResult<DocIndex>;
}
```

#### 归档文档

```text
archive_document(id):
  idx = load_index()
  doc = documents.find(id) ?? NodeNotFound
  if doc.archivedAt.is_some(): return idx          // 幂等：不刷新时间
  if 任一祖先目录已归档: return idx                 // 已随目录归档，无需单独标记
  doc.archivedAt = now
  save_index(idx)
```

#### 归档目录

```text
archive_folder(id):
  idx = load_index()
  root = folders.find(id) ?? NodeNotFound
  if root.archivedAt.is_some(): return idx         // 幂等
  if 任一祖先目录已归档: return idx                 // 已随祖先归档
  (folder_ids, doc_ids) = folder_subtree_ids(id)
  root.archivedAt = now
  for f in folder_ids（不含 root）: folders[f].archivedAt = None   // 收编
  for d in doc_ids: documents[d].archivedAt = None                // 收编
  save_index(idx)
```

#### 归档列表

```text
archive_list():
  items = []
  for f in folders where f.archivedAt.is_some():
      (folder_ids, doc_ids) = folder_subtree_ids(f.id)
      items.push(ArchiveItem {
          kind: "folder",
          folders: folders[in folder_ids],          // 含根目录
          documents: documents[in doc_ids],
          document_count: doc_ids.len(),
          folder_count: folder_ids.len() - 1,
          archived_at: f.archivedAt,
      })
  for d in documents where d.archivedAt.is_some():
      items.push(ArchiveItem {
          kind: "doc", document_count: 1, folder_count: 0,
          archived_at: d.archivedAt,
      })
  items.sort_by(archived_at DESC)                  // 稳定排序
```

由于 A2/A3 成立，归档条目之间不会嵌套，也不会与目录子树重复。实现时基于同一份 `idx` 做内存子树遍历，不要对每个归档目录重复 `load_index`。

#### 恢复

```text
restore_archive(id):
  if folders 命中 id:
      folder.archivedAt = None
      for 子节点（防御性）: archivedAt = None
      save; return idx
  if documents 命中 id:
      doc.archivedAt = None
      save; return idx
  return NodeNotFound(id)
```

恢复是纯元数据写入，没有文件 I/O，不会失败于文件占用。

### 4.2 命令层（新增 `src-tauri/src/commands/archive.rs`）

| command | 参数 | 返回 | 说明 |
|---|---|---|---|
| `archive_document` | `id` | `DocIndex` | 仅写标记；不切当前文档、不清撤销历史 |
| `archive_folder` | `id` | `DocIndex` | 写目录标记并收编子树标记 |
| `list_archive` | — | `ArchiveItem[]` | 委托 `docs.archive_list()` |
| `restore_archive` | `id` | `DocIndex` | 清除标记；文档 / 目录统一入口 |

命令注册：`commands/mod.rs` 增加 `pub mod archive; pub use archive::*;`；`lib.rs` 的 `generate_handler![]` 增加四项。

**与 v1 的关键差异**：这四个命令**不**调用 `state.stats.sync_all()`、**不**替换 `AppState.current`、**不**调用 `history.clear()`。归档不改变任何文档内容与统计输入。

### 4.3 现有模块审计（软标记最容易出问题的地方）

`documents` 现在同时包含活动与归档文档，下面逐点确认谁该过滤、谁不该：

| 位置 | 用途 | 归档项是否参与 | 处理 |
|---|---|---|---|
| `Sidebar` 文档树 | 侧栏层级与拖拽 | 否 | 前端用 `splitActiveTree` 得到活动列表 |
| `Sidebar` 移动目标 `flatFolders` | 移动到… | 否 | 只列活动目录 |
| `Sidebar` 删除按钮可见性 | 至少保留一个文档 | 是（总数） | 保持 `documents.length > 1` |
| `Sidebar` 当前文档查找 / 新建落点 | 当前文档可能在归档中 | 是 | 用全量查找；当前文档已归档时「新建」落点回根层 |
| `Sidebar` 目录删除确认计数 | 目录子树里可能含归档文档 | 是 | 用全量计数，删除时一起进回收站 |
| `OverviewView` 范围选择器 `DocPicker` | 按文档看统计 | **是** | 传入全量文档 / 目录，归档项加「已归档」标记；与统计口径一致 |
| `TopBar` 当前文档名 | 可能正在查看归档文档 | 是 | 全量查找，并显示「已归档」标记 |
| `stats.rs::sync_all` | 总览统计 | **是** | **不改**：`index.documents` 就是统计集合 |
| `export_all` / `export_folder` | 导出 | **是** | 归档不是删除，导出包含归档内容；导出包暂不携带归档标记 |
| `trash` / `purge` 守卫 | 至少保留一个文档 | 是 | 保持以 `documents` 总数为准 |
| `migrate_remaining` / `expire_loop` | 后台迁移 / 超时收口 | 是 | 归档文档仍在使用，应继续迁移与收口 |
| MCP / Agent | 只操作当前文档 | 仅当前 | 当前文档可以是归档文档，行为不变 |
| `last_opened` | 启动恢复 | 可能是归档文档 | 允许；顶栏「已归档」标记提示 |

**原则**：归档只影响「侧栏工作集」与「归档页归类」，不影响数据生命周期。除侧栏及其派生列表外，其余按索引遍历的功能都保持全量。

### 4.4 与回收站、导出、总览的交互

- **统计**：`stats.rs::sync_all` 从 `index.documents` 构建活动集合，归档文档仍在其中，因此归档 / 恢复前后热力图数字完全不变，无需任何统计代码改动。
- **回收站**：删除仍是唯一移出统计的路径。删除一个活动目录时，若其子树里含有归档内容，`TrashFolder` 会完整保存 `DocMeta` / `FolderMeta`（含 `archivedAt`），恢复后归档子项仍保持归档状态。单个 `TrashDoc` 不保存归档标记，但归档文档在 UI 中不会单独删除（只能随目录一起进回收站），正常路径下不会出现状态丢失。
- **导出**：`export_all` 与 `export_folder` 继续遍历索引，因此包含归档内容；`ExportBundle` 不携带 `archivedAt`，导入后为普通文档。这是「归档不是删除」的直接推论。
- **导入**：新建文档 / 目录默认 `archivedAt = None`。

---

## 5. 前端设计

### 5.1 类型与 IPC

`src/ipc/types.ts`：

```ts
/** 归档页列表项（v2.2）。 */
export interface ArchiveItem {
  id: string;
  kind: 'doc' | 'folder';
  name: string;
  archivedAt: string;
  /** 目录条目为子树文档数；文档条目为 1。 */
  documentCount: number;
  /** 目录条目的子目录数（不含自身）；文档条目为 0。 */
  folderCount: number;
  /** 仅目录条目：包含根目录在内的整棵子树。 */
  folders?: FolderMeta[];
  documents?: DocMeta[];
}
```

`src/ipc/index.ts`：

```ts
// ── 归档（v2.2）──
archiveDocument: (id: string): Promise<DocIndex> => invoke('archive_document', { id }),
archiveFolder: (id: string): Promise<DocIndex> => invoke('archive_folder', { id }),
listArchive: (): Promise<ArchiveItem[]> => invoke('list_archive'),
restoreArchive: (id: string): Promise<DocIndex> => invoke('restore_archive', { id }),
```

### 5.2 store（`src/stores/todoStore.ts`）

```ts
export const GLOBAL_VIEWS = ['overview', 'archive', 'trash', 'settings'] as const;

// state
archive: ArchiveItem[];
archiveLoaded: boolean;

// actions
loadArchive: () => Promise<void>;
archiveDocument: (id: string) => Promise<void>;
archiveFolder: (id: string) => Promise<void>;
restoreArchive: (id: string) => Promise<void>;
/** 从归档页打开文档：已在当前文档则回到上次文档视图，否则切换文档。 */
openArchivedDocument: (id: string) => Promise<void>;
```

行为约定：

- `archiveDocument` / `archiveFolder`：拿到 `DocIndex` 后更新 `documents` / `folders` → `loadArchive()` → toast「已归档「x」，可在归档页恢复」。**不切换当前文档、不 `loadTree()`**（当前文档内容没变，侧栏由活动列表自动重算）。
- `restoreArchive`：更新 `documents` / `folders` → `loadArchive()` → toast「已恢复为正常文档」。**不 `loadTree()`**。
- `openArchivedDocument(id)`：
  - 若 `currentDocId === id`：`setViewMode(lastDocView)`（从归档页回到文档视图）；
  - 否则：`switchDocument(id)`；
  - toast「已打开归档文档「x」，仍处于归档状态」。
- 失败统一走 `localizedError`。
- `App.tsx` 启动时增加 `void loadArchive()`。

### 5.3 活动树辅助（`src/lib/archive.ts`）

```ts
/** 目录自身或任一祖先是否归档。 */
export function isFolderArchived(folderId: string | null, folders: FolderMeta[]): boolean;

/** 文档自身归档，或所在目录被归档。 */
export function isDocArchived(doc: DocMeta, folders: FolderMeta[]): boolean;

/** 过滤出活动文档 / 活动目录：归档目录的整棵子树都要排除。 */
export function splitActiveTree(
  documents: DocMeta[],
  folders: FolderMeta[],
): { activeDocuments: DocMeta[]; activeFolders: FolderMeta[] };
```

`splitActiveTree` 必须**排除归档目录的全部后代**，不能只过滤带标记的条目：否则子目录的父级消失后，会被 `buildDocTree` 当作根层级条目提升上来，导致「归档目录里的内容跑到侧栏根部」。

### 5.4 视图、快捷键与当前文档提示

- `GLOBAL_VIEWS` 增加 `'archive'`；`isViewMode` / `persistViewState` 自动兼容，可记住「上次停留在归档页」。
- `App.tsx` 渲染 `<ArchiveView />`；归档页与总览一样隐藏 `NodeDetailPanel` / `RunDrawer`。
- 快捷键 `Ctrl/⌘ + 5` 进入归档页；`TopBar` 快捷键帮助同步。
- `TopBar` 当前文档名旁增加「已归档」标记：`Archive` 图标 + 文案，点击跳转归档页；判定用 `isDocArchived(currentDoc, folders)`（包含「当前文档在归档目录里」的情况）。
- `OverviewView` 的范围选择器继续使用全量文档 / 目录，并给归档项加「已归档」小标记；副标题与信息文案改为「全部文档（含已归档）· 不含回收站」，明确归档不影响数字。

---

## 6. 归档入口设计

### 6.1 采用方案 B：底部工具区三格

| 方案 | 位置 | 优点 | 缺点 | 结论 |
|---|---|---|---|---|
| A 侧栏导航区「归档」行 | 总览下方 | 可发现性高 | 全局工具挤进内容导航区；评审未选 | 否 |
| **B 底部工具区图标** | 回收站、设置旁边 | 与「文件管理类」操作同组；占用小；三格可做得不拥挤 | 纯图标可发现性低 | **采用（加文字标签解决）** |
| C 设置页入口 | 设置页 | 零改动侧栏 | 路径太深 | 否 |
| D 顶栏更多菜单 | TopBar `…` | 不占侧栏 | 跨文档功能藏太深 | 否 |

方案 B 的拥挤问题不靠「缩小图标」解决，而是把底部工具区改成**三格等宽、图标在上文字在下的分段工具条**，用留白和标签代替挤在一起的小图标。

### 6.2 三格工具条规格

```text
┌────────────────────────────────┐
│  ...文档树...                   │
├────────────────────────────────┤
│ ┌────────┬────────┬────────┐   │
│ │ [归档] │ [回收] │ [设置] │   │
│ │  归档  │ 回收站 │  设置  │   │
│ └────────┴────────┴────────┘   │
└────────────────────────────────┘
```

视觉与尺寸：

- **容器**：底部 `border-t border-border`，内边距 6px；内部是一条 `grid grid-cols-3 gap-[2px] p-[2px] rounded-lg bg-base/60` 的分段底槽。
- **单元**：高 44px，纵向排列：16px 图标 + 4px 间距 + 10.5px 标签；图标与文字水平居中。
- **图标**：`Archive` / `Trash2` / `Settings`，统一 16px 描边风格，视觉重量一致；不混用实心与线性图标。
- **标签**：固定显示「归档 / 回收站 / 设置」。默认侧栏 218px、最小 180px 时，每格约 54–66px，「回收站」在 10.5px 下约 32px，不会折行。
- **激活态**：当前页对应格使用 `bg-elevated text-accent shadow-sm`；图标与文字同时变强调色，不只换图标颜色。
- **悬停态**：`hover:bg-surface/70 hover:text-primary`；键盘焦点 `focus-visible:ring-2 ring-accent/40`。
- **不显示徽标**：归档 / 回收站内的条目数不需要常驻展示，避免在窄工具区制造噪音；数量只在进入对应页面后展示。
- **分隔**：不用竖线，靠 2px 间隙 + 底槽底色区分三格，避免三条线把小区域切碎。
- **高度**：整条约 52px，比原来的两枚 28px 图标更高，但换来可读标签与舒适点击区（44px 满足触控最小高度）。

代码骨架：

```tsx
<div className="border-t border-border px-1.5 py-1.5 shrink-0">
  <div className="grid grid-cols-3 gap-[2px] rounded-lg bg-base/60 p-[2px]">
    {[
      { key: 'archive' as const, icon: Archive, label: t('归档') },
      { key: 'trash' as const, icon: Trash2, label: t('回收站') },
      { key: 'settings' as const, icon: Settings, label: t('设置') },
    ].map(item => (
      <button
        key={item.key}
        type="button"
        aria-current={viewMode === item.key ? 'page' : undefined}
        onClick={() => setViewMode(item.key)}
        title={
          item.key === 'archive'
            ? t('归档箱（Ctrl/⌘+5）')
            : item.key === 'trash'
              ? t('回收站')
              : t('设置（Ctrl+,）')
        }
        className={[
          'relative h-11 rounded-md flex flex-col items-center justify-center gap-1 transition-colors',
          viewMode === item.key
            ? 'bg-elevated text-accent shadow-sm'
            : 'text-muted hover:bg-surface/70 hover:text-primary',
        ].join(' ')}
      >
        <span className="relative">
          <item.icon className="w-4 h-4" />
        </span>
        <span className="text-[10.5px] leading-none">{item.label}</span>
      </button>
    ))}
  </div>
</div>
```

### 6.3 右键菜单：统一「归档」

- 文档菜单、目录菜单各加一项，文案都为 **「归档」**，图标 `Archive`，位置在「重命名」之后、「删除」之前。
- 点击时按 `menu.kind` 分派：`folder → archiveFolder`，`doc → archiveDocument`。
- 不弹确认框（可逆、无数据风险），直接执行并 toast。
- 菜单多了一项，`Sidebar.openMenu` 里原本按菜单高度做的贴边翻转常量（`window.innerHeight - 232`）要同步上调到约 304，避免在窗口底部被裁掉。

文档菜单最终顺序：

```text
导出
移动到…
──────────
重命名
归档            ← 新增
删除文档
```

目录菜单最终顺序：

```text
新建文档
新建子目录
──────────
导出
导入到此目录…
移动到…
──────────
重命名
归档            ← 新增
删除目录
```

### 6.4 归档交互

| 场景 | 行为 |
|---|---|
| 归档普通文档 | 文档从侧栏消失；toast「已归档「x」」 |
| 归档当前正在看的文档 | 文档从侧栏消失，但**保持打开、可继续编辑**；顶栏出现「已归档」标记；toast 提示仍可编辑 |
| 归档目录 | 整棵子树从侧栏消失；归档页出现一个目录条目；若当前文档在子树内，保持打开并显示「已归档」标记 |
| 归档包含独立归档子项的目录 | 子项标记被收编，统一以父目录条目归档 |
| 归档全部文档 | 允许；侧栏只剩「文档 +」与空白右键入口，当前文档保持打开；可从归档页逐条恢复 |
| 右键归档已在归档目录内的条目 | 侧栏不可见，正常 UI 不会触发；IPC 层幂等返回，不产生嵌套归档 |
| 归档失败 | 保持原状，toast 显示错误 |

---

## 7. 归档数据查看页面设计

### 7.1 页面结构

复用回收站页的容器骨架（`src/views/trash/TrashView.tsx`：`absolute inset-0 overflow-y-auto` + 居中 `max-w-3xl`），保持全局页一致。

```text
┌──────────────────────────────────────────────────────────┐
│ 归档箱                                         [返回]     │
│ 共 8 项 · 按归档时间倒序 · 可打开编辑，继续计入总览统计    │
├──────────────────────────────────────────────────────────┤
│ ● 今日 · 3 项                                            │
│ ┃  [文] 产品需求文档    14:32  正在查看        [恢复]     │
│ ┃  ▾ [目] 2025 项目     09:10                 [恢复]     │
│ ┃       [文] 文档 1                                      │
│ ┃       [文] 文档 2                                      │
│ ● 昨日 · 2 项                                            │
│ ┃  [文] 复盘记录        18:20                 [恢复]     │
│ ● 10月01日 · 1 项                                        │
│ ┃  [文] 旧方案          11:05                 [恢复]     │
│ ● 2025年1月2日 · 2 项                                    │
│ ┃  [目] 历史项目        16:40                 [恢复]     │
└──────────────────────────────────────────────────────────┘
```

页头：

- 标题「归档箱」；
- 副标题：`共 N 项 · 按归档时间倒序 · 可打开编辑，继续计入总览统计`；
- 右侧「返回」：回到 `lastDocView`。

### 7.2 排序与日期分组

**排序**：后端按 `archivedAt` 倒序返回；前端分组保持顺序，组内也是倒序，同一时间戳保持后端稳定顺序。

**分组键**：`archivedAt` 转本地时区后的自然日（`YYYY-MM-DD`），与 `src/lib/time.ts` 的 `startOfDay` 方式一致，跨夏令时安全。

| 条件 | 中文 | English |
|---|---|---|
| 与今天同一自然日 | `今日` | `Today` |
| 昨天 | `昨日` | `Yesterday` |
| 同年、非今日 / 昨日 | `MM月DD日`（例：`10月01日`） | `MMM d`（例：`Oct 1`） |
| 往年 | `YYYY年M月D日`（例：`2025年1月2日`） | `MMM d, yyyy` |

- 日期标签固定在 `src/lib/archive.ts`，不散落在组件里。
- 未来时间按真实日期显示；解析失败归入末尾「日期未知」组，不阻塞其他内容。

```ts
export interface ArchiveDayGroup {
  key: string;      // 本地日期 YYYY-MM-DD
  label: string;    // 今日 / 昨日 / 10月01日 / 2025年1月2日
  items: ArchiveItem[];
}

export function groupArchiveByDay(items: ArchiveItem[], now = new Date()): ArchiveDayGroup[];
/** 组内只显示时刻：HH:mm。 */
export function formatArchiveClock(iso: string): string;
```

### 7.3 条目卡片：查看、编辑与恢复

**文档条目**

- 图标：`FileText`；
- 主标题：文档名，单行 `truncate`；
- 次要信息：`归档于 HH:mm`；
- 点击行为：**点击名称 / 行主体打开该文档**，进入正常文档视图（树形 / 平铺 / 统计按 `lastDocView`），可正常编辑并自动保存；
- 归档标记保持不变：打开、编辑、保存都不会清除 `archivedAt`；
- 恢复按钮独立放在右侧，点击时 `stopPropagation`；
- 若该文档就是当前文档，显示「正在查看」小标记。

**目录条目**

- 图标：`Folder` / `FolderOpen`；
- 主标题：目录名；
- 次要信息：`归档于 HH:mm · {n} 个文档 · {m} 个子目录`（数量为 0 时省略）；
- 点击行为：名称 / 展开箭头切换展开，不打开文档；
- 右侧「恢复」按钮：恢复整个目录（含子树）。

**目录展开内容**

- 用 `src/lib/docTree.ts` 的 `buildDocTree(item.documents ?? [], item.folders ?? [])` 还原目录子树，排序复用 `compareDocSiblings`，与侧栏一致；
- 根目录的 `parentId` 可能指向未包含在子树数据内的活动父目录，`buildDocTree` 会把它提升为根，行为正好符合需要；
- 渲染根目录的 `children`；子目录可继续展开；
- **子文档行可点击打开**：它同样处于归档状态，点击后进入正常文档视图编辑；
- 子项区域超过约 12 行时 `max-h-72 overflow-y-auto`；
- 子文档不单独提供「恢复」按钮（恢复粒度是顶层归档条目，见非目标）。

**只读与可编辑的边界**：

- 归档页本身只读：不能在这里改节点、重命名、拖动；
- 想要编辑，点击文档打开到正常视图即可；
- 想要回到侧栏，点击「恢复」；
- 两者互不替代：编辑不会恢复，恢复也不会打开。

### 7.4 打开归档文档后的状态提示

打开归档文档后，用户会离开归档页，侧栏也没有对应高亮，必须有明确提示：

- `TopBar` 当前文档名旁显示「已归档」药丸（`Archive` 图标 + 文案，`bg-accent/12 text-accent`）；
- 点击药丸跳转归档页；
- tooltip：「该文档已归档，仍可编辑；在归档页点击「恢复」后会回到侧栏」；
- 当前文档在归档目录里时，同样显示该药丸（用 `isDocArchived` 判断祖先）；
- 编辑、保存、切换视图都不改变药丸状态；只有「恢复」让它消失。

### 7.5 恢复交互

- 点击「恢复」立即执行，不弹确认框；
- 恢复成功后条目从归档页消失；如果所在日期组清空，整组消失；
- 侧栏立即出现对应条目（目录连同子树）；
- 若恢复的正是当前文档：文档保持打开，顶栏「已归档」药丸消失；若恢复的是当前文档所在目录：同理；
- 恢复不切换当前文档、不改统计数字；
- 恢复失败 toast，列表保持原状。

### 7.6 空态 / 加载态 / 错误态

| 状态 | 展示 |
|---|---|
| 空 | 居中 `Archive` 图标 +「还没有归档的内容」+「在左侧边栏右键文档或目录，选择「归档」即可移入这里」 |
| 加载中 | `archiveLoaded === false` 时「加载中…」 |
| 加载失败 | 「数据读取失败」+「重试」 |
| 恢复失败 | toast，列表不变 |

### 7.7 可访问性与响应式

- 日期组标题 `<h2>`，条目 `<ul>/<li>`；
- 文档名称是 `<button>`，恢复按钮独立，避免按钮嵌套；
- 目录展开按钮 `aria-expanded`；当前文档行 `aria-current="true"`；
- 恢复按钮 `aria-label="恢复「{name}」"`；
- 窄窗口下名称 `truncate`，恢复按钮在 `sm` 以下可只留图标（保留 `aria-label`）；
- 颜色只用主题 token（`border-border` / `bg-surface` / `text-muted` / `text-accent`）。

---

## 8. 关键流程

### 8.1 归档文档

```text
右键「归档」
  → archive_document(id)：doc.archivedAt = now（文件不动）
  → 返回 DocIndex
  → store 更新 documents
  → Sidebar 用 splitActiveTree 重算，条目消失
  → loadArchive()：归档页出现条目
  → 若归档的是当前文档：文档保持打开，TopBar 出现「已归档」
  → toast「已归档「x」」
```

### 8.2 归档目录

```text
右键目录「归档」
  → archive_folder(id)：root.archivedAt = now；子树标记清空（收编）
  → 返回 DocIndex
  → Sidebar 重算，整棵子树消失
  → loadArchive()：出现一个目录条目
  → 若当前文档在子树内：保持打开，TopBar「已归档」
```

### 8.3 打开并编辑归档文档

```text
归档页点击文档名
  → openArchivedDocument(id)
  → 已是当前文档：切回 lastDocView
  → 否则 switch_document(id)：打开 docs/{id}.db，加载树
  → 正常编辑 / 保存（现有 IPC，立即落库）
  → archivedAt 不变：TopBar 始终显示「已归档」
```

### 8.4 恢复

```text
归档页点击「恢复」
  → restore_archive(id)：archivedAt = None
  → 返回 DocIndex
  → Sidebar 重算，条目重新出现
  → loadArchive()：条目消失
  → 若正在看该文档/目录内文档：保持打开，TopBar 药丸消失
  → toast「已恢复为正常文档」
```

---

## 9. 边界与异常

| 场景 | 预期行为 |
|---|---|
| 归档当前正在编辑的文档 | 保持打开、可继续编辑；侧栏移除；顶栏「已归档」 |
| 归档包含当前文档的目录 | 当前文档保持打开；整棵目录从侧栏消失；顶栏「已归档」 |
| 归档全部文档 | 允许；侧栏为空但「文档 +」和空白右键仍可新建；归档页可逐条恢复 |
| 归档唯一文档 | 允许（归档不是删除）；回收站仍禁止删除最后一份文档 |
| 删除当前唯一活动文档（还有归档文档） | 允许；当前文档切到其他文档（可能是归档文档），顶栏会显示「已归档」；归档文档同样可编辑 |
| 目录里有被单独归档的文档 / 子目录 | 归档父目录时**收编**：清除子项标记，统一以父目录条目出现；恢复父目录时一起回来 |
| 归档已在归档目录内的条目 | 正常 UI 不可达；IPC 幂等返回，不产生嵌套 |
| 恢复后父目录情况 | 由不变量保证父目录必为活动状态（或根层），清除标记即重新可见，无需回落逻辑 |
| 打开归档文档并修改 | 正常保存；归档状态不变；统计随之更新 |
| 归档后查看总览 | 数字不变（归档仍计入） |
| 删除含归档文档的活动目录 | 整棵子树（含归档文档）进回收站；`TrashFolder` 完整保存元数据，恢复后归档子项仍保持归档状态（仍不在侧栏、仍在归档页） |
| 恢复已恢复的条目 | 幂等成功（`archivedAt` 已是 None） |
| 归档 / 恢复不存在的 id | `NodeNotFound`，toast 提示 |
| 旧版本打开新索引 | 忽略 `archivedAt`，归档内容显示为普通文档；数据不丢 |
| 归档页打开文档后重启应用 | `last_opened` 正常指向该文档；启动后直接打开，顶栏「已归档」 |
| 当前文档已归档时新建文档 | 新建落点回根层，避免把新文档建进归档目录 |
| 导出全部 / 导出目录 | 包含归档内容；导出包不携带归档标记，导入后为普通文档 |
| Ctrl+Z | 不影响归档 / 恢复；文档内节点编辑仍可正常撤销 |

---

## 10. 实施计划与文件清单

### 10.1 分阶段

| 阶段 | 内容 | 验收 |
|---|---|---|
| P1 数据层 | `model.rs` 加字段与 `ArchiveItem`；`storage.rs` 四个方法；`commands/archive.rs`；命令注册 | `cargo test` / `cargo clippy` 通过；IPC 手测归档、列表、恢复 |
| P2 前端接入 | `ipc/types.ts`、`ipc/index.ts`、`todoStore`、`lib/archive.ts` 活动树；Sidebar 过滤 + 右键「归档」+ 底部三格 | 侧栏归档 / 恢复正确，归档文档仍可打开编辑 |
| P3 归档页 | `lib/archive.ts` 分组 + `views/archive/ArchiveView.tsx` + `App.tsx` + `TopBar` 药丸 + i18n | 时间线、展开、点击打开、恢复符合本文 |
| P4 收尾 | 快捷键 `Ctrl/⌘+5`、Overview 文案与 DocPicker 归档标记、README / CHANGELOG、文档同步 | 全量检查 + 手工回归 |

### 10.2 文件改动清单

| 文件 | 改动 |
|---|---|
| `src-tauri/src/model.rs` | `DocMeta` / `FolderMeta` 加 `archived_at`；新增 `ArchiveItem` |
| `src-tauri/src/storage.rs` | `archive_document` / `archive_folder` / `archive_list` / `restore_archive`；构造处补 `archived_at: None`；单测 |
| `src-tauri/src/commands/archive.rs` | 新增四个薄命令（无统计同步、无当前文档切换） |
| `src-tauri/src/commands/mod.rs` | 注册 `archive` 模块 |
| `src-tauri/src/lib.rs` | 注册四个命令 |
| `src/ipc/types.ts` | `DocMeta` / `FolderMeta` 加 `archivedAt`；新增 `ArchiveItem` |
| `src/ipc/index.ts` | 四个 IPC 封装 |
| `src/stores/todoStore.ts` | `GLOBAL_VIEWS` 加 `'archive'`；归档 state / actions / `openArchivedDocument` |
| `src/lib/archive.ts` | 新增：`isFolderArchived` / `isDocArchived` / `splitActiveTree` / `groupArchiveByDay` / `formatArchiveClock` |
| `src/components/Sidebar.tsx` | 活动树过滤；菜单加「归档」；底部三格工具条；菜单高度常量；新建落点兜底 |
| `src/components/TopBar.tsx` | 全局页标题「归档箱」；当前文档「已归档」药丸；快捷键帮助 |
| `src/components/DocPicker.tsx` | 可选 `archivedIds` 标记（仅在总览范围选择器传入） |
| `src/views/archive/ArchiveView.tsx` | 新增：归档页 |
| `src/views/overview/OverviewView.tsx` | 文案改为「含已归档」；范围选择器传入归档标记 |
| `src/App.tsx` | 启动 `loadArchive`；渲染 `ArchiveView`；隐藏详情面板；快捷键 `Ctrl+5` |
| `src/i18n/en.ts` | 新增英文文案 |
| `docs/02-data-model.md` | 补 `archivedAt` 字段与归档不变量 |
| `docs/03-feature-design.md`、`docs/04-ui-ux-design.md` | 归档功能、入口与页面说明 |
| `CHANGELOG.md` | 版本条目 |

---

## 11. 测试计划

### 11.1 Rust 单测（`storage.rs`）

1. `archive_document_marks_and_keeps_file`：`archivedAt` 写入；`documents` 仍包含该文档；`docs/{id}.db` 仍在原处。
2. `archive_folder_absorbs_descendant_flags`：父目录归档后，子目录 / 文档的 `archivedAt` 均为空，父目录为唯一归档条目。
3. `archive_list_returns_folder_subtree`：目录条目携带根目录、子目录、文档；计数正确；按时间倒序。
4. `restore_archive_clears_flags`：文档与目录分别恢复；条目重新出现在活动索引语义中（`archivedAt = None`）。
5. `archived_documents_remain_in_stats_scope`：归档前后 `stats.sync_all()` 的文档集合 / 完成数不变（与回收站测试对照）。
6. `old_index_without_archived_at_loads`：v3 旧索引读取为 `None`，`schemaVersion` 仍为 3。
7. `trash_still_excludes_archived_docs`：归档文档进回收站后才从统计移除；恢复后按普通文档回根层。
8. `archive_is_idempotent`：重复归档不刷新时间；恢复已恢复条目成功。

### 11.2 前端

- `splitActiveTree`：归档目录的子孙全部排除；不会把子目录提升到根；归档文档排除；活动文档保留。
- `groupArchiveByDay`：今日 / 昨日 / 同年 / 往年；跨年跨月；未来时间；非法时间戳。
- 手工回归矩阵：
  - 归档普通文档 → 侧栏消失 → 归档页打开编辑 → 保存后仍是归档；
  - 归档当前文档 → 保持打开 → 顶栏药丸 → 恢复后药丸消失、侧栏出现；
  - 归档目录（含当前文档）→ 子树消失 → 从归档页打开子文档编辑 → 恢复目录整体回来；
  - 归档全部文档 → 侧栏为空 → 新建文档正常；
  - 归档 / 恢复前后总览热力图数字不变；
  - 总览范围选择器能看到归档项并带标记；
  - 删除含归档文档的目录 → 回收站 → 恢复为普通文档；
  - 重启后归档页、底部入口激活态、顶栏药丸正确；
  - 侧栏 180px 最小宽度下三格工具条不折行、不拥挤；
  - 中文 / 英文、浅色 / 深色。

### 11.3 提交前

```bash
cargo test
cargo clippy --all-targets -- -D warnings
pnpm build
```

---

## 12. 风险与备选

| 风险 | 影响 | 对策 |
|---|---|---|
| 归档项泄漏进「活动列表」 | 侧栏 / 移动目标出现已归档内容 | 所有活动列表统一走 `splitActiveTree`；按 §4.3 审计表逐项检查 |
| 误把归档项排除出统计 | 热力图数字下降，违背需求 | `stats.rs` 不改；加 `archived_documents_remain_in_stats_scope` 单测 |
| 目录归档后子项标记残留 | 归档页重复条目 / 恢复后状态不一致 | 归档目录时收编清空子树标记；单测覆盖 |
| 降级使用旧版本 | 归档内容显示为普通文档 | 数据不丢；发布说明注明；升级后恢复 |
| 导出包含归档内容 | 用户以为导出只有侧栏可见文档 | 文案说明「归档不是删除，导出包含归档」；如需排除，后续在 `export_all` 过滤 |
| 目录归档收编丢失子项原归档时间 | 子项时间被父目录时间覆盖 | 产品语义：归档整个目录以本次时间为准；文档中明确 |
| 无 Ctrl+Z | 误归档后想撤销 | toast 提示 + 归档页「恢复」；归档页是唯一撤销路径 |
| 底部三格在最小宽度拥挤 | 文字折行 | 180px 下每格约 54px，标签最长 3 字；实机验证；必要时 `text-[10px]` |
| 菜单多一项被窗口底部裁切 | 「归档」点不到 | `openMenu` 的贴边高度常量从 232 上调到约 264 |

已否决的备选：

- **v1 的文件搬移 + 独立快照**：与「归档文档可直接打开编辑」「归档计入统计」冲突，且引入两套元数据。否决。
- **复用回收站表达归档**：回收站会自动清理，且语义是「不要了」。否决。
- **归档即只读**：违背「暂时不关注，以后会回顾」的产品语义。否决。

---

## 13. 已确认决策与文档同步

### 13.1 本轮已确认

| # | 决策 |
|---|---|
| 1 | 归档入口采用**方案 B**：底部工具区三格图标（图标 + 文字，分段底槽，不显示数量徽标） |
| 2 | 右键菜单统一叫 **「归档」**，不区分文档 / 目录 |
| 3 | 归档文档**可直接打开、编辑、保存**，归档状态保持不变；只有「恢复」才回到侧栏 |
| 4 | 归档数据**计入总览统计**，归档 / 恢复不改变热力图数字 |
| 5 | 归档是「暂时不关注」，不是删除：不移动文件、不自动清理、可导出、可恢复 |

### 13.2 文档同步义务（实现时执行）

| 改动 | 同步文档 |
|---|---|
| `DocMeta` / `FolderMeta` 新增 `archivedAt` | `docs/02-data-model.md` |
| 归档功能与右键菜单 | `docs/03-feature-design.md` |
| 底部三格入口与归档页 | `docs/04-ui-ux-design.md` |
| 版本与里程碑 | `docs/05-roadmap.md`、`CHANGELOG.md` |
| 总览文案改为「含已归档」 | `docs/10-calendar-heatmap-design.md`（统计口径说明） |
