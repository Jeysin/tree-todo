/**
 * Tauri command 的唯一前端出口（AGENTS.md：组件内禁止裸调 invoke）。
 * 命令参数使用 camelCase，由 Tauri 2 自动映射 Rust 侧 snake_case。
 */
import { getVersion } from '@tauri-apps/api/app';
import { invoke } from '@tauri-apps/api/core';

import type {
  Affected,
  AppSettings,
  ArchiveItem,
  BackupConfigInput,
  BackupConfigView,
  BackupRunResult,
  BackupStatus,
  BackupTestResult,
  ClipboardInfo,
  CopyResult,
  CreateResult,
  CutResult,
  DocIndex,
  DocMeta,
  ExecCounts,
  FolderMeta,
  ImportResult,
  McpConfig,
  OverviewMetric,
  OverviewQuery,
  OverviewResponse,
  PasteResult,
  RebuildResult,
  RemoteBackup,
  RestoreResult,
  RestoreStageResult,
  RunView,
  TodoNode,
  TrashItem,
  DayDetailItem,
  OverviewScope,
} from './types';

export const ipc = {
  /** 全量树（启动加载一次，此后靠变更快照增量合并）。 */
  getTree: (): Promise<TodoNode[]> => invoke('get_tree'),

  /** 创建节点；parentId 为 null 时创建根；position 用于“插入为兄弟”保持顺序。 */
  createNode: (
    parentId: string | null,
    content: string,
    position: number | null = null,
  ): Promise<CreateResult> =>
    invoke('create_node', { parentId, content, position }),

  /** 编辑内容（E1：不触发状态变化）。 */
  updateContent: (id: string, content: string): Promise<Affected> =>
    invoke('update_content', { id, content }),

  /** 切换状态：pending→完成(级联)，done→取消(级联)。 */
  toggleStatus: (id: string): Promise<Affected> => invoke('toggle_status', { id }),

  /** 删除节点（级联删除子孙）。 */
  deleteNode: (id: string): Promise<Affected> => invoke('delete_node', { id }),

  /** 折叠/展开（持久化）。 */
  setCollapsed: (id: string, collapsed: boolean): Promise<Affected> =>
    invoke('set_collapsed', { id, collapsed }),

  /** 批量展开（平铺视图跳转定位用）。 */
  expandNodes: (ids: string[]): Promise<Affected> => invoke('expand_nodes', { ids }),

  /** 编辑备注（E1：不触发状态变化）。 */
  updateNote: (id: string, note: string): Promise<Affected> =>
    invoke('update_note', { id, note }),

  /** 移动节点（MV1）：position 为 null 时追加到新父末尾；防环由 Rust 校验。 */
  moveNode: (id: string, newParentId: string | null, position: number | null): Promise<Affected> =>
    invoke('move_node', { id, newParentId, position }),

  /** 折叠/展开全部（视图操作，不入撤销历史）。 */
  collapseAll: (collapsed: boolean): Promise<Affected> => invoke('collapse_all', { collapsed }),

  /** 撤销 / 重做（无历史时返回 null）。 */
  undo: (): Promise<Affected | null> => invoke('undo'),
  redo: (): Promise<Affected | null> => invoke('redo'),

  // ── 节点复制 / 粘贴（文档内 + 跨文档，剪贴板在 Rust 内存中）──
  /** 复制选中节点及其完整子树；同时把缩进纯文本写入系统剪贴板。 */
  copyNodes: (ids: string[]): Promise<ClipboardInfo> => invoke('copy_nodes', { ids }),
  /** 剪切选中节点及其完整子树：写入剪贴板并立即从当前文档删除，一次撤销可整体恢复。 */
  cutNodes: (ids: string[]): Promise<CutResult> => invoke('cut_nodes', { ids }),
  /** 粘贴为指定节点的子节点；返回新建的顶层节点 id 与受影响快照。 */
  pasteNodes: (parentId: string): Promise<PasteResult> => invoke('paste_nodes', { parentId }),
  /** 当前剪贴板摘要（null = 空）；启动时用于恢复「粘贴」菜单项可用态。 */
  clipboardInfo: (): Promise<ClipboardInfo | null> => invoke('clipboard_info'),

  // ── 导出 / 导入（v0.5：以文档 / 目录 / 全部为单位，导入即整体还原）──
  /** 导出单个文档到指定路径。 */
  exportDocument: (id: string, path: string): Promise<void> =>
    invoke('export_document', { id, path }),
  /** 导出整个目录（含子目录与其中所有文档）。 */
  exportFolder: (id: string, path: string): Promise<void> => invoke('export_folder', { id, path }),
  /** 导出全部文档与目录。 */
  exportAll: (path: string): Promise<void> => invoke('export_all', { path }),
  /** 导入导出包，整体还原为新的文档 / 目录；folderId 指定落在哪个目录下。 */
  importBundle: (path: string, folderId: string | null): Promise<ImportResult> =>
    invoke('import_bundle', { path, folderId }),

  // ── 回收站（v0.6：文档或整个目录）──
  listTrash: (): Promise<TrashItem[]> => invoke('list_trash'),
  restoreTrash: (id: string): Promise<DocIndex> => invoke('restore_trash', { id }),
  purgeTrash: (id: string): Promise<DocIndex> => invoke('purge_trash', { id }),
  emptyTrash: (): Promise<DocIndex> => invoke('empty_trash'),

  // ── 归档（v2.2：只写元数据标记，不移动文件）──
  /** 归档文档；已归档 / 已随目录归档时幂等返回。 */
  archiveDocument: (id: string): Promise<DocIndex> => invoke('archive_document', { id }),
  /** 归档目录（整棵子树隐藏为一个归档条目）。 */
  archiveFolder: (id: string): Promise<DocIndex> => invoke('archive_folder', { id }),
  /** 归档页列表（文档 + 目录，按归档时间倒序）。 */
  listArchive: (): Promise<ArchiveItem[]> => invoke('list_archive'),
  /** 从归档恢复文档或目录（仅清除归档标记）。 */
  restoreArchive: (id: string): Promise<DocIndex> => invoke('restore_archive', { id }),

  // ── 多文档 / 目录（v0.3 / v0.5）──
  listDocuments: (): Promise<DocIndex> => invoke('list_documents'),
  createDocument: (name: string, folderId: string | null): Promise<DocMeta> =>
    invoke('create_document', { name, folderId }),
  renameDocument: (id: string, name: string): Promise<DocMeta> =>
    invoke('rename_document', { id, name }),
  deleteDocument: (id: string): Promise<DocIndex> => invoke('delete_document', { id }),
  createFolder: (name: string, parentId: string | null): Promise<FolderMeta> =>
    invoke('create_folder', { name, parentId }),
  renameFolder: (id: string, name: string): Promise<FolderMeta> =>
    invoke('rename_folder', { id, name }),
  /** 把文档移动到目录并指定同级位置（folderId = null 表示根层级；position = null 表示置顶）。 */
  moveDocument: (
    id: string,
    folderId: string | null,
    position: number | null = null,
  ): Promise<DocMeta> => invoke('move_document', { id, folderId, position }),
  /** 把目录移动到另一个目录并指定同级位置（parentId = null 表示根层级；禁止移进自身子树）。 */
  moveFolder: (
    id: string,
    parentId: string | null,
    position: number | null = null,
  ): Promise<FolderMeta> => invoke('move_folder', { id, parentId, position }),
  /** 应用设置（回收站保留天数等）。 */
  getSettings: (): Promise<AppSettings> => invoke('get_settings'),
  /**
   * 系统「滚动方向」是否为自然滚动（内容跟手）。
   * 树形画布的「自然（Mac 风）」模式据此把 wheel delta 归一成手指方向。
   */
  getOsScrollNatural: (): Promise<boolean> => invoke('get_os_scroll_natural'),
  /** 修改回收站保留天数（0 = 不自动清理），并立即清理过期条目。 */
  setTrashRetentionDays: (days: number): Promise<AppSettings> =>
    invoke('set_trash_retention_days', { days }),
  /** 修改「复制 Prompt」末尾的约束段（每行一条；空文本 = 恢复默认）。 */
  setPromptConstraints: (text: string): Promise<AppSettings> =>
    invoke('set_prompt_constraints', { text }),
  /** 应用版本号（用于左上角展示）。 */
  getAppVersion: (): Promise<string> => getVersion(),
  /** 同步原生菜单文案（启动 / 切换语言时调用）。 */
  setMenuLanguage: (lang: 'zh' | 'en'): Promise<void> =>
    invoke('set_menu_language', { lang }),
  deleteFolder: (id: string): Promise<DocIndex> => invoke('delete_folder', { id }),
  switchDocument: (id: string): Promise<void> => invoke('switch_document', { id }),
  getCurrentDocument: (): Promise<DocMeta> => invoke('get_current_document'),

  // ── AI Agent 协同（docs/06 v2：手动粘贴 + MCP 回执）──
  /** 复制 Prompt。variant = 'plain'（纯文本）| 'receipt'（带回执，建 dispatched run）。 */
  copyPrompt: (nodeIds: string[], variant: 'plain' | 'receipt'): Promise<CopyResult> =>
    invoke('copy_prompt', { nodeIds, variant }),
  /** 预览 Prompt（无副作用）。 */
  previewPrompt: (nodeIds: string[], variant: 'plain' | 'receipt'): Promise<string> =>
    invoke('preview_prompt', { nodeIds, variant }),
  listRuns: (): Promise<RunView[]> => invoke('list_runs'),
  getRun: (runId: string): Promise<RunView> => invoke('get_run', { runId }),
  /** running 卡死时的手动收口（「标记结束」）。 */
  closeRun: (runId: string, reason?: string): Promise<void> =>
    invoke('close_run', { runId, reason: reason ?? null }),
  acceptRun: (runId: string, nodeIds: string[]): Promise<Affected> =>
    invoke('accept_run', { runId, nodeIds }),
  rejectRun: (runId: string, nodeIds: string[], feedback: string): Promise<void> =>
    invoke('reject_run', { runId, nodeIds, feedback }),
  acceptNode: (nodeId: string): Promise<Affected> => invoke('accept_node', { nodeId }),
  dismissNode: (nodeId: string): Promise<Affected> => invoke('dismiss_node', { nodeId }),
  execCounts: (): Promise<ExecCounts> => invoke('exec_counts'),
  listPendingReviews: (): Promise<RunView[]> => invoke('list_pending_reviews'),
  purgeRuns: (beforeDays: number): Promise<number> => invoke('purge_runs', { beforeDays }),
  openPath: (path: string): Promise<void> => invoke('open_path', { path }),
  copyText: (text: string): Promise<void> => invoke('copy_text', { text }),
  readClipboardText: (): Promise<string> => invoke('read_clipboard_text'),
  /** MCP 服务配置（端口 / token / URL）。 */
  getMcpConfig: (): Promise<McpConfig> => invoke('get_mcp_config'),
  /** 开关 MCP 服务：关闭后立即停止本地监听，开启时重新绑定端口。 */
  setMcpEnabled: (enabled: boolean): Promise<McpConfig> =>
    invoke('set_mcp_enabled', { enabled }),
  /** 重置 MCP token（重置后需更新 Agent 侧配置）。 */
  resetMcpToken: (): Promise<McpConfig> => invoke('reset_mcp_token'),

  // ── 总览 / 日历热力图（docs/10）──
  /** 聚合查询：天数补齐 0 值 + KPI + 连续天数。 */
  getOverview: (query: OverviewQuery): Promise<OverviewResponse> =>
    invoke('get_overview', { query }),
  /** 某天的明细（完成 / 创建，只含当前仍存在的叶子）。 */
  getOverviewDay: (
    date: string,
    scope: OverviewScope,
    kind: OverviewMetric,
  ): Promise<DayDetailItem[]> => invoke('get_overview_day', { date, scope, kind }),
  /** 今天的叶子完成数（侧栏徽标）。 */
  getOverviewToday: (): Promise<number> => invoke('get_overview_today'),
  /** 手动全量重建统计（设置页 / 排查用）。 */
  rebuildOverview: (): Promise<RebuildResult> => invoke('rebuild_overview'),

  // ── WebDAV 备份与恢复（docs/14）──
  /** 备份配置（不含密码明文，只返回 hasPassword）。 */
  getBackupConfig: (): Promise<BackupConfigView> => invoke('get_backup_config'),
  /** 保存备份配置；password 缺省表示保持原密码。 */
  saveBackupConfig: (input: BackupConfigInput): Promise<BackupConfigView> =>
    invoke('save_backup_config', { input }),
  /** 测试 WebDAV 连接（可测试未保存草稿）。 */
  testBackupConnection: (input: BackupConfigInput): Promise<BackupTestResult> =>
    invoke('test_backup_connection', { input }),
  /** 手动备份一次。 */
  backupNow: (): Promise<BackupRunResult> => invoke('backup_now'),
  /** 备份运行状态。 */
  getBackupStatus: (): Promise<BackupStatus> => invoke('get_backup_status'),
  /** 远程备份列表（按时间倒序）。 */
  listRemoteBackups: (): Promise<RemoteBackup[]> => invoke('list_remote_backups'),
  /** 手动恢复：下载 + 校验 + 暂存；成功后前端重启应用完成换装。 */
  restoreBackup: (fileName: string): Promise<RestoreStageResult> =>
    invoke('restore_backup', { fileName }),
  /** 启动后取一次换装结果（读取即清除）。 */
  takeRestoreResult: (): Promise<RestoreResult | null> => invoke('take_restore_result'),
};
