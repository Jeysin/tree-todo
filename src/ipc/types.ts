/** 节点状态（docs/02 §2）：与 Rust 侧 NodeStatus 一一对应。 */
export type NodeStatus = 'pending' | 'done';

/** 待办节点（Rust serde camelCase 序列化）。 */
export interface TodoNode {
  id: string;
  parentId: string | null;
  content: string;
  note: string;
  status: NodeStatus;
  position: number;
  collapsed: boolean;
  createdAt: string;
  updatedAt: string;
  /** 旧版节点软删除字段；v0.4 起节点删除是物理删除，该值恒为 null。 */
  deletedAt: string | null;
  /** v0.3 完成时间（统计用；pending 时为 null）。 */
  completedAt: string | null;
  /** v1.1 执行状态（docs/06 §3.2）；没有执行时为 null / 缺省。 */
  execution?: NodeExecution | null;
}

export type ExecState = 'queued' | 'running' | 'awaiting_review' | 'failed';

/** 节点执行态（docs/06 v2 §3.2，读自 nodes.exec_* 列）。 */
export interface NodeExecution {
  state: ExecState;
  runId?: string;
  source?: 'run' | 'import';
  agentId?: string;
  agentName: string;
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  needsConfirmation?: boolean;
  model?: string;
  workspace?: string;
  reported?: 'done' | 'skipped' | 'failed';
  summary?: string;
}

export type RunStatus =
  | 'dispatched'
  | 'queued'
  | 'running'
  | 'awaiting_review'
  | 'reviewed'
  | 'failed'
  | 'blocked'
  | 'cancelled'
  | 'interrupted';

export interface Run {
  id: string;
  agentId: string;
  status: RunStatus;
  mode: string;
  needsConfirmation: boolean;
  workspace: string | null;
  model: string | null;
  prompt: string;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  error: string | null;
  summary: string | null;
  reviewedAt: string | null;
  dismissedAt: string | null;
}

export interface RunNode {
  runId: string;
  nodeId: string;
  report: 'pending' | 'done' | 'skipped' | 'failed';
  /** 'dismissed'：节点被「忽略」时收口（Rust dismiss_node 写入）。 */
  review: 'pending' | 'accepted' | 'rejected' | 'dismissed';
  summary: string | null;
  content: string;
}

export type RunView = Run & { nodes: RunNode[] };

/** 「复制 Prompt」的结果：带回执变体携带 runId（docs/06 v2 §5.1）。 */
export interface CopyResult {
  prompt: string;
  runId: string | null;
  reused: boolean;
  /** 归一化后的任务数（去重 + 剔除祖先已选中的后代后的段数）。 */
  taskCount: number;
}

/** MCP 服务配置（设置页展示与一键复制，docs/06 v2 §4.4）。 */
export interface McpConfig {
  /** 用户设置里的开关（持久化，默认开启）。 */
  enabled: boolean;
  /** 本次运行中服务是否真正监听成功（关闭或端口全被占用时为 false）。 */
  running: boolean;
  port: number | null;
  url: string | null;
  token: string;
}

export interface ExecCounts {
  running: number;
  awaiting: number;
  failed: number;
}

/** 变更类 command 的统一返回（docs/01 D6：受影响快照）。 */
export interface Affected {
  upserted: TodoNode[];
  removed: string[];
}

/** create_node 专属返回：额外标出新节点 id。 */
export interface CreateResult {
  newId: string;
  upserted: TodoNode[];
}

/** 应用内节点剪贴板摘要（Rust 内存快照，跨文档保留；进程重启后失效）。 */
export interface ClipboardInfo {
  /** 顶层节点数（粘贴后新增的直接子节点数）。 */
  nodeCount: number;
  /** 含全部子孙的节点总数。 */
  totalCount: number;
  /** 简短摘要，如「买域名」「买域名 等 3 项」。 */
  summary: string;
  sourceDocId: string;
  sourceDocName: string;
}

/** paste_nodes 返回：新建的顶层节点 id + 统一的受影响快照。 */
export interface PasteResult extends Affected {
  newIds: string[];
}

/** cut_nodes 返回：剪切后的剪贴板摘要 + 统一的受影响快照。 */
export interface CutResult extends Affected {
  info: ClipboardInfo;
}

/** Rust 侧 AppError 的序列化形态（docs/01 D6：带错误码）。 */
export interface AppError {
  code:
    | 'Db'
    | 'Io'
    | 'NodeNotFound'
    | 'CyclicMove'
    | 'ImportFormat'
    | 'LastDocument'
    | 'RootProtected'
    | 'SchemaTooNew'
    | 'Migration'
    | 'RunNotFound'
    | 'BadRequest';
  message: string;
}

/** 回收站文档（v0.4：回收对象是文档，节点删除不再进回收站）。 */
export interface TrashDoc {
  id: string;
  name: string;
  createdAt: string;
  deletedAt: string;
}

/** 回收站列表项（v0.6：文档与整个目录混合展示）。 */
export interface TrashItem {
  id: string;
  kind: 'doc' | 'folder';
  name: string;
  createdAt: string;
  deletedAt: string;
  /** 目录条目携带的文档数；文档条目为 1。 */
  documentCount: number;
  /** 目录条目的子目录数（不含自身）；文档条目为 0。 */
  folderCount: number;
}

/** 文档元数据（v0.3 多文档；v0.5 起支持目录层级）。 */
export interface DocMeta {
  id: string;
  name: string;
  /** 所属目录 id；null 表示位于根层级。 */
  folderId: string | null;
  createdAt: string;
  /** 侧边栏同级排序（v0.6：与目录共享坐标）。 */
  position: number;
  /** v2.2：归档时间；缺省 / null 表示活动文档。归档不影响文件位置与统计。 */
  archivedAt?: string | null;
}

/** 目录元数据（v0.5）：可嵌套，只存在于 documents.json 索引里。 */
export interface FolderMeta {
  id: string;
  name: string;
  parentId: string | null;
  createdAt: string;
  /** 侧边栏同级排序（v0.6：与文档共享坐标）。 */
  position: number;
  /** v2.2：归档时间；缺省 / null 表示活动目录。 */
  archivedAt?: string | null;
}

/** 归档页列表项（v2.2）：文档 / 目录统一形态。 */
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

/** 应用设置（v0.6：设置页读写）。 */
export interface AppSettings {
  /** 回收站自动清理阈值（天）；0 表示不自动清理。 */
  trashRetentionDays: number;
  /** 「复制 Prompt」末尾「约束」段的自定义文本（已规整，非空）。 */
  promptConstraints: string;
  /** 内置默认约束：设置页「恢复默认」直接用，前端不再复刻文案。 */
  defaultPromptConstraints: string;
}

/** 文档索引（documents.json）。 */
export interface DocIndex {
  documents: DocMeta[];
  folders: FolderMeta[];
  lastOpened: string | null;
  trash: TrashDoc[];
}

/** 导入结果（v0.5：整体还原为新的文档 / 目录）。 */
export interface ImportResult {
  documentIds: string[];
  folderIds: string[];
  firstDocumentId: string | null;
}

// ── 总览 / 日历热力图（docs/10）──

/** 统计范围：全部活动文档 / 某个目录子树 / 某份文档（回收站永不计入）。 */
export type OverviewScope =
  | { kind: 'all' }
  | { kind: 'folder'; folderId: string }
  | { kind: 'document'; docId: string };

export interface OverviewQuery {
  /** 含端点，YYYY-MM-DD（前端按「近 12 个月 / 自然年」算好）。 */
  startDate: string;
  endDate: string;
  scope: OverviewScope;
}

/** 总览明细口径：完成 / 创建。 */
export type OverviewMetric = 'done' | 'created';

export interface DayCount {
  /** YYYY-MM-DD */
  date: string;
  leafDone: number;
  /** 当天创建、且当前仍存在的叶子数。 */
  leafCreated: number;
}

export interface OverviewResponse {
  /** 已补齐 0 值，按日期升序。 */
  days: DayCount[];
  totalLeafDone: number;
  totalLeafCreated: number;
  activeDays: number;
  currentStreak: number;
  longestStreak: number;
  /** 范围内完成总数 ÷ 自然日天数（含 0 完成日），保留 1 位小数。 */
  avgDailyDone: number;
  todayLeafDone: number;
  syncedDocs: number;
  skippedDocs: number;
  /** 启动全量对账尚未完成。 */
  stale: boolean;
  generatedAt: string;
}

export interface DayDetailItem {
  docId: string;
  docName: string;
  nodeId: string;
  content: string;
  kind: OverviewMetric;
  /** done 时为 completedAt，created 时为 createdAt（UTC RFC3339）。 */
  time: string;
  /** 创建口径下用于显示待办 / 已完成状态点。 */
  status: NodeStatus;
}

export interface RebuildResult {
  docs: number;
  ms: number;
}

// ── WebDAV 备份与恢复（docs/14）──

/** 备份数据项：派生数据（global.db）不在可选项内。 */
export interface BackupItems {
  documents: boolean;
  trash: boolean;
  settings: boolean;
  mcpCredentials: boolean;
}

export interface BackupConfigView {
  enabled: boolean;
  url: string;
  username: string;
  hasPassword: boolean;
  remoteDir: string;
  intervalMinutes: number;
  retention: number;
  items: BackupItems;
  lastBackupAt: string | null;
  lastBackupFile: string | null;
  lastError: string | null;
  lastFailureAt: string | null;
  nextBackupAt: string | null;
  running: boolean;
  restorePending: boolean;
}

/** 保存配置草稿：password 缺省 = 保持已保存密码，空串 = 清除。 */
export interface BackupConfigInput {
  enabled: boolean;
  url: string;
  username: string;
  password?: string;
  remoteDir: string;
  intervalMinutes: number;
  retention: number;
  items: BackupItems;
}

export interface BackupStatus {
  running: boolean;
  restorePending: boolean;
  lastBackupAt: string | null;
  lastBackupFile: string | null;
  lastError: string | null;
  lastFailureAt: string | null;
  nextBackupAt: string | null;
}

export interface BackupTestResult {
  latencyMs: number;
  remoteDir: string;
}

export interface BackupRunResult {
  fileName: string;
  sizeBytes: number;
  durationMs: number;
  documentCount: number;
  trashDocumentCount: number;
}

export interface RemoteBackup {
  fileName: string;
  sizeBytes: number;
  modifiedAt: string | null;
  /** auto | manual | other */
  trigger: string;
}

export interface RestoreStageResult {
  fileName: string;
  createdAt: string;
  items: BackupItems;
}

export interface RestoreResult {
  ok: boolean;
  fileName: string;
  appliedAt: string;
  message: string;
}

