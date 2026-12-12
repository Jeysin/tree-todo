/**
 * 全局 store（docs/01 §4 职责边界：前端只持渲染快照，每次变更后以 Rust 返回结果为准）。
 * applyAffected 是唯一的数据合并入口 —— upserted 覆盖、removed 移除，然后重建索引。
 * v0.2：撤销/重做、拖拽移动、备注、导入导出、toast（静默删除 + 撤销）。
 * v0.3：多文档、主题切换（系统/浅色/深色）。
 * v0.4：树形视图迁移到 Mind Elixir；回收站改为文档级（节点删除物理删除）。
 */
import { create } from 'zustand';
import { confirm, open, save } from '@tauri-apps/plugin-dialog';

import { localizedError, t } from '../i18n';
import { ipc } from '../ipc';
import type {
  Affected,
  ArchiveItem,
  ClipboardInfo,
  DocIndex,
  DocMeta,
  FolderMeta,
  PasteResult,
  TodoNode,
  TrashItem,
} from '../ipc/types';
import { isDocArchived } from '../lib/archive';
import type { PanMode } from '../lib/panGesture';
import { useOverviewStore } from './overviewStore';

/** 文档层：换个文档就变的视图（顶栏 tab 组）。 */
export const DOC_VIEWS = ['tree', 'flat', 'stats'] as const;
/** 全局层：跨全部文档的视图（侧栏导航区 / 底部工具区）。 */
export const GLOBAL_VIEWS = ['overview', 'archive', 'trash', 'settings'] as const;

export type DocView = (typeof DOC_VIEWS)[number];
export type GlobalView = (typeof GLOBAL_VIEWS)[number];
export type ViewMode = DocView | GlobalView;
export type Theme = 'system' | 'light' | 'dark';

/** 平铺视图跳转定位请求（MindMapView 消费后清除）。 */
export interface RevealTarget {
  id: string;
  ts: number;
}

/** 底部 toast（删除后撤销等场景）。 */
export interface Toast {
  id: number;
  message: string;
  undoable: boolean;
}

/** 树形视图新建请求：TopBar 等外部入口交给 MindMapView 执行（需要先建 Rust 节点再建本地节点）。 */
export interface CreateRequest {
  parentId: string | null;
  position: number | null;
  token: number;
}

const THEME_KEY = 'tree-todo.theme';
const VIEW_STATE_KEY = 'tree-todo.viewState';
const HIDE_DONE_PREFIX = 'tree-todo.hideDone.';
const PAN_MODE_KEY = 'tree-todo.panMode';
const INVERT_PAN_X_KEY = 'tree-todo.invertPanX';
const INVERT_PAN_Y_KEY = 'tree-todo.invertPanY';

function applyTheme(t: Theme) {
  const root = document.documentElement;
  if (t === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', t);
}

function initialTheme(): Theme {
  try {
    const v = localStorage.getItem(THEME_KEY);
    if (v === 'light' || v === 'dark') return v;
  } catch {
    /* localStorage 不可用时回退系统 */
  }
  return 'system';
}

/**
 * 启动即应用一次：模块求值早于 React 渲染，这里不写的话
 * `<html data-theme>` 会一直是空的，重启就退回「跟随系统」。
 * （index.html 里还有一段等价的防闪屏脚本，key 必须与本文件一致。）
 */
const BOOT_THEME = initialTheme();
applyTheme(BOOT_THEME);

/** 触控板平移方向：默认自然（Mac 风），用户选择后落盘沿用。 */
function initialPanMode(): PanMode {
  try {
    const v = localStorage.getItem(PAN_MODE_KEY);
    if (v === 'natural' || v === 'system') return v;
  } catch {
    /* localStorage 不可用时回退自然 */
  }
  return 'natural';
}

/** 水平轴单独反向：修正个别触控板驱动把左右单独反过来。 */
function initialInvertPanX(): boolean {
  try {
    return localStorage.getItem(INVERT_PAN_X_KEY) === '1';
  } catch {
    return false;
  }
}

/** 垂直轴单独反向：修正个别设备的方向识别偏差。 */
function initialInvertPanY(): boolean {
  try {
    return localStorage.getItem(INVERT_PAN_Y_KEY) === '1';
  } catch {
    return false;
  }
}

const BOOT_PAN_MODE = initialPanMode();
const BOOT_INVERT_PAN_X = initialInvertPanX();
const BOOT_INVERT_PAN_Y = initialInvertPanY();

/** 上次停留的页面（docs/10 §3.6）：重启后直接回到这里，而不是固定回文档树。 */
interface ViewState {
  viewMode: ViewMode;
  lastDocView: DocView;
  previousViewMode: ViewMode;
}

export function isDocViewMode(value: unknown): value is DocView {
  return typeof value === 'string' && (DOC_VIEWS as readonly string[]).includes(value);
}

function isViewMode(value: unknown): value is ViewMode {
  return (
    isDocViewMode(value) ||
    (typeof value === 'string' && (GLOBAL_VIEWS as readonly string[]).includes(value))
  );
}

/**
 * 恢复「最后停留的页面」：在总览 / 统计页关掉窗口的人，下次打开就应该还在那页。
 * 非法值（更老的版本、手改 localStorage）一律退回文档树，不阻塞启动。
 */
function initialViewState(): ViewState {
  const fallback: ViewState = { viewMode: 'tree', lastDocView: 'tree', previousViewMode: 'tree' };
  try {
    const raw = localStorage.getItem(VIEW_STATE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<ViewState>;
    const viewMode = isViewMode(parsed.viewMode) ? parsed.viewMode : 'tree';
    return {
      viewMode,
      lastDocView: isDocViewMode(parsed.lastDocView)
        ? parsed.lastDocView
        : isDocViewMode(viewMode)
          ? viewMode
          : 'tree',
      previousViewMode: isViewMode(parsed.previousViewMode) ? parsed.previousViewMode : viewMode,
    };
  } catch {
    return fallback;
  }
}

function persistViewState(state: ViewState): void {
  try {
    localStorage.setItem(VIEW_STATE_KEY, JSON.stringify(state));
  } catch {
    /* 忽略持久化失败 */
  }
}

const BOOT_VIEW = initialViewState();

/** 「隐藏已完成」按文档记忆：切换文档 / 重启后各自保持。 */
function readHideDone(docId: string | null): boolean {
  if (!docId) return false;
  try {
    return localStorage.getItem(HIDE_DONE_PREFIX + docId) === '1';
  } catch {
    return false;
  }
}

function writeHideDone(docId: string | null, value: boolean): void {
  if (!docId) return;
  try {
    localStorage.setItem(HIDE_DONE_PREFIX + docId, value ? '1' : '0');
  } catch {
    /* 忽略持久化失败 */
  }
}

/** 导出文件名里去掉路径非法字符。 */
function fileSafeName(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|]/g, '_').trim();
  return cleaned || t('未命名');
}

/** 外部入口发起的删除请求（右键菜单「删除节点」）：由 MindMapView 消费，
 *  复用 Del 键的同一套级联删除 / 根节点保护 / 撤销提示逻辑。 */
export interface DeleteRequest {
  nodeIds: string[];
  token: number;
}

interface TodoState {
  // ── 数据快照 ──
  nodes: Record<string, TodoNode>;
  /** 按 position 排序的根 id 列表。 */
  roots: string[];
  /** parent -> 按 position 排序的子 id 列表。 */
  childrenOf: Record<string, string[]>;
  loaded: boolean;

  // ── 多文档 / 目录（v0.3 / v0.5）──
  documents: DocMeta[];
  folders: FolderMeta[];
  currentDocId: string | null;

  // ── 回收站（v0.4：回收文档）──
  trash: TrashItem[];

  // ── 归档（v2.2：只改元数据，不影响编辑与统计）──
  archive: ArchiveItem[];
  archiveLoaded: boolean;
  archiveError: string | null;

  // ── 视图状态 ──
  viewMode: ViewMode;
  /** 上次使用的文档层视图：从总览 / 回收站回到文档时恢复（docs/10 §3.6）。 */
  lastDocView: DocView;
  /** 进入设置页之前所在的视图（设置页「返回」按钮用）。 */
  previousViewMode: ViewMode;
  theme: Theme;
  /** 触控板双指平移方向：自然（画布跟手）/ 跟随系统。 */
  panMode: PanMode;
  /** 仅水平轴反向（个别触控板驱动只反左右）。 */
  invertPanX: boolean;
  /** 仅垂直轴反向（个别设备方向识别偏差）。 */
  invertPanY: boolean;
  selectedId: string | null;
  /** 多选集合（树形视图 Ctrl/⌘ 点选、Shift 范围选、框选）；selectedId 是其中的主节点。 */
  selectedIds: string[];
  flashId: string | null;
  revealTarget: RevealTarget | null;
  /** 外部入口（TopBar）发起的新建请求，由 MindMapView 消费。 */
  createRequest: CreateRequest | null;
  /** 外部入口（右键菜单）发起的删除请求，由 MindMapView 消费。 */
  deleteRequest: DeleteRequest | null;
  /** Mind Elixir 当前缩放百分比。 */
  zoomPercent: number;
  /** 树形视图「隐藏已完成」开关（按文档持久化）。 */
  hideDone: boolean;
  toast: Toast | null;
  /** 搜索浮层开关（TopBar 搜索按钮 / Ctrl+F 触发）。 */
  searchOpen: boolean;
  /** 应用内节点剪贴板摘要（null = 空），决定「粘贴」入口的可用态与提示文案。 */
  clipboard: ClipboardInfo | null;

  // ── actions ──
  loadTree: () => Promise<void>;
  applyAffected: (af: Affected) => void;
  toggle: (id: string) => Promise<Affected | null>;
  collapseAll: (collapsed: boolean) => Promise<void>;
  revealNode: (id: string) => Promise<void>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  // 节点复制 / 剪切 / 粘贴（文档内 + 跨文档）
  refreshClipboard: () => Promise<void>;
  copyNodes: (ids: string[]) => Promise<void>;
  cutNodes: (ids: string[]) => Promise<void>;
  pasteNodes: (parentId: string) => Promise<void>;
  // 导入导出（v0.5：文档 / 目录 / 全部）
  exportDocument: (id: string, name: string) => Promise<void>;
  exportFolder: (id: string, name: string) => Promise<void>;
  exportAll: () => Promise<void>;
  importBundle: (folderId?: string | null) => Promise<void>;
  // 文档 / 目录
  loadDocuments: () => Promise<void>;
  switchDocument: (id: string) => Promise<void>;
  createDocument: (name: string, folderId?: string | null) => Promise<string | null>;
  renameDocument: (id: string, name: string) => Promise<void>;
  deleteDocument: (id: string) => Promise<void>;
  /** 批量删除文档（侧栏多选右键菜单）；逐个移入回收站后统一刷新。 */
  deleteDocuments: (ids: string[]) => Promise<void>;
  /** 批量归档文档；只改元数据，最后统一刷新归档页。 */
  archiveDocuments: (ids: string[]) => Promise<void>;
  /** 批量移动文档到目录（null = 根层级）。 */
  moveDocuments: (ids: string[], folderId: string | null) => Promise<void>;
  createFolder: (name: string, parentId: string | null) => Promise<FolderMeta | null>;
  renameFolder: (id: string, name: string) => Promise<void>;
  moveDocument: (id: string, folderId: string | null, position?: number | null) => Promise<void>;
  moveFolder: (id: string, parentId: string | null, position?: number | null) => Promise<void>;
  deleteFolder: (id: string) => Promise<void>;
  // 回收站
  loadTrash: () => Promise<void>;
  restoreTrash: (id: string) => Promise<void>;
  purgeTrash: (id: string) => Promise<void>;
  emptyTrash: () => Promise<void>;
  // 归档
  loadArchive: () => Promise<void>;
  archiveDocument: (id: string) => Promise<void>;
  archiveFolder: (id: string) => Promise<void>;
  restoreArchive: (id: string) => Promise<void>;
  /** 从归档页打开文档；归档状态保持不变。 */
  openArchivedDocument: (id: string) => Promise<void>;
  // 视图
  select: (id: string | null) => void;
  /** 多选增量同步（Mind Elixir 的 selectNodes 事件只上报新增节点）。 */
  addSelection: (ids: string[], primary?: string | null) => void;
  /** 多选增量移除（unselectNodes / 取消勾选 / 清空选区）。 */
  removeSelection: (ids: string[]) => void;
  setViewMode: (m: ViewMode) => void;
  setTheme: (t: Theme) => void;
  setPanMode: (m: PanMode) => void;
  setInvertPanX: (value: boolean) => void;
  setInvertPanY: (value: boolean) => void;
  setSearchOpen: (open: boolean) => void;
  setHideDone: (value: boolean) => void;
  requestCreate: (parentId: string | null, position?: number | null) => void;
  clearCreateRequest: () => void;
  requestDelete: (nodeIds: string[]) => void;
  clearDeleteRequest: () => void;
  setZoomPercent: (percent: number) => void;
  showToast: (message: string, undoable?: boolean) => void;
  clearToast: () => void;
}

/** 由 nodes 重建 roots / childrenOf 索引（每次变更后全量重建，万级节点 O(n log n) 依然轻松）。 */
function rebuildIndex(nodes: Record<string, TodoNode>) {
  const roots: string[] = [];
  const childrenOf: Record<string, string[]> = {};
  for (const n of Object.values(nodes)) {
    if (n.parentId === null) {
      roots.push(n.id);
    } else {
      (childrenOf[n.parentId] ??= []).push(n.id);
    }
  }
  roots.sort((a, b) => nodes[a].position - nodes[b].position);
  for (const k of Object.keys(childrenOf)) {
    childrenOf[k].sort((a, b) => nodes[a].position - nodes[b].position);
  }
  return { roots, childrenOf };
}

function errMsg(e: unknown, fallback: string): string {
  return localizedError(e, fallback);
}

let flashTimer: ReturnType<typeof setTimeout> | null = null;
let toastSeq = 0;

export const useTodoStore = create<TodoState>((set, get) => ({
  nodes: {},
  roots: [],
  childrenOf: {},
  loaded: false,

  documents: [],
  folders: [],
  currentDocId: null,

  trash: [],

  archive: [],
  archiveLoaded: false,
  archiveError: null,

  ...BOOT_VIEW,
  theme: BOOT_THEME,
  panMode: BOOT_PAN_MODE,
  invertPanX: BOOT_INVERT_PAN_X,
  invertPanY: BOOT_INVERT_PAN_Y,
  selectedId: null,
  selectedIds: [],
  flashId: null,
  revealTarget: null,
  createRequest: null,
  deleteRequest: null,
  zoomPercent: 100,
  hideDone: false,
  toast: null,
  searchOpen: false,
  clipboard: null,

  async loadTree() {
    const list = await ipc.getTree();
    const nodes: Record<string, TodoNode> = {};
    for (const n of list) nodes[n.id] = n;
    set({ nodes, ...rebuildIndex(nodes), loaded: true });
  },

  applyAffected(af) {
    const { nodes, selectedId, selectedIds } = get();
    const next = { ...nodes };
    for (const n of af.upserted) next[n.id] = n;
    for (const id of af.removed) delete next[id];
    // 多选集合里被删掉的节点就地剔除；主节点没了就顺延到剩下的最后一个。
    const alive = selectedIds.filter(id => next[id]);
    const primary = selectedId && next[selectedId] ? selectedId : (alive[alive.length - 1] ?? null);
    const selectedGone = selectedId !== null && primary === null;
    set({
      nodes: next,
      ...rebuildIndex(next),
      ...(alive.length !== selectedIds.length || primary !== selectedId
        ? { selectedId: primary, selectedIds: alive, ...(selectedGone ? { flashId: null } : {}) }
        : {}),
    });
    // 完成 / 删除 / 撤销都会改变今日叶子数：让侧栏徽标跟上（防抖，失败静默）。
    useOverviewStore.getState().scheduleTodayRefresh();
  },

  async toggle(id) {
    try {
      const af = await ipc.toggleStatus(id);
      get().applyAffected(af);
      return af;
    } catch (e) {
      console.error('toggle failed:', e);
      get().showToast(errMsg(e, t('状态切换失败')));
      return null;
    }
  },

  async collapseAll(collapsed) {
    try {
      get().applyAffected(await ipc.collapseAll(collapsed));
    } catch (e) {
      console.error('collapseAll failed:', e);
    }
  },

  async revealNode(id) {
    const { nodes } = get();
    const needExpand: string[] = [];
    let cur = nodes[id]?.parentId ?? null;
    while (cur) {
      if (nodes[cur]?.collapsed) needExpand.push(cur);
      cur = nodes[cur]?.parentId ?? null;
    }
    if (needExpand.length > 0) {
      try {
        get().applyAffected(await ipc.expandNodes(needExpand));
      } catch (e) {
        console.error('expandNodes failed:', e);
      }
    }
    // 目标已完成且开着「隐藏已完成」：关掉开关再定位，否则点了也看不到。
    if (get().hideDone && nodes[id]?.status === 'done') {
      get().setHideDone(false);
      get().showToast(t('已关闭「隐藏已完成」以定位该节点'));
    }
    set({
      viewMode: 'tree',
      lastDocView: 'tree',
      selectedId: id,
      selectedIds: [id],
      flashId: id,
      revealTarget: { id, ts: Date.now() },
    });
    persistViewState({ viewMode: 'tree', lastDocView: 'tree', previousViewMode: get().previousViewMode });
    if (flashTimer) clearTimeout(flashTimer);
    flashTimer = setTimeout(() => set({ flashId: null }), 2400);
  },

  async undo() {
    try {
      const patch = await ipc.undo();
      if (patch) {
        get().applyAffected(patch);
        get().showToast(t('已撤销'));
      } else {
        get().showToast(t('没有可撤销的操作'));
      }
    } catch (e) {
      console.error('undo failed:', e);
      get().showToast(errMsg(e, t('撤销失败')));
    }
  },

  async redo() {
    try {
      const patch = await ipc.redo();
      if (patch) {
        get().applyAffected(patch);
        get().showToast(t('已重做'));
      }
    } catch (e) {
      console.error('redo failed:', e);
      get().showToast(errMsg(e, t('重做失败')));
    }
  },

  // ── 节点复制 / 剪切 / 粘贴 ──
  /** 启动时同步 Rust 侧剪贴板状态（进程内跨文档保留，重启后为空）。 */
  async refreshClipboard() {
    try {
      set({ clipboard: await ipc.clipboardInfo() });
    } catch (e) {
      console.error('clipboardInfo failed:', e);
    }
  },

  /** 复制整棵子树到 Rust 剪贴板；复制本身是只读操作，不进撤销历史。 */
  async copyNodes(ids) {
    if (ids.length === 0) {
      get().showToast(t('请先选中要复制的节点'));
      return;
    }
    try {
      const info = await ipc.copyNodes(ids);
      set({ clipboard: info });
      const extra =
        info.totalCount > info.nodeCount ? t('（共 {n} 个节点）', { n: info.totalCount }) : '';
      get().showToast(t('已复制「{name}」', { name: info.summary }) + extra);
    } catch (e) {
      console.error('copyNodes failed:', e);
      get().showToast(errMsg(e, t('复制失败')));
    }
  },

  /** 剪切整棵子树：快照写入剪贴板后立即从当前文档删除；粘贴仍走 pasteNodes。 */
  async cutNodes(ids) {
    if (ids.length === 0) {
      get().showToast(t('请先选中要剪切的节点'));
      return;
    }
    // 根任务可复制但不可剪切；与删除一样，选区里只要含根就整体拒绝。
    if (ids.some(id => get().nodes[id]?.parentId === null)) {
      get().showToast(t('根任务不可剪切'));
      return;
    }
    try {
      const result = await ipc.cutNodes(ids);
      set({ clipboard: result.info });
      get().applyAffected(result);
      get().showToast(t('已剪切「{name}」· 撤销', { name: result.info.summary }), true);
    } catch (e) {
      console.error('cutNodes failed:', e);
      get().showToast(errMsg(e, t('剪切失败')));
    }
  },

  /** 粘贴为 parentId 的子节点；结构变化由 MindMapView 的 sync effect 全量 refresh。 */
  async pasteNodes(parentId) {
    if (!get().clipboard) {
      get().showToast(t('剪贴板为空，请先复制节点'));
      return;
    }
    try {
      const result: PasteResult = await ipc.pasteNodes(parentId);
      get().applyAffected(result);
      const first = result.newIds[0] ?? parentId;
      set({ selectedId: first, selectedIds: first ? [first] : [], flashId: first });
      if (flashTimer) clearTimeout(flashTimer);
      flashTimer = setTimeout(() => set({ flashId: null }), 2400);
      get().showToast(t('已粘贴 {n} 个节点 · 撤销', { n: result.newIds.length }), true);
    } catch (e) {
      console.error('pasteNodes failed:', e);
      get().showToast(errMsg(e, t('粘贴失败')));
      // 事务失败不写本地快照；刷新一次剪贴板状态，避免菜单停留在过期的可用态。
      void get().refreshClipboard();
    }
  },

  async exportDocument(id, name) {
    try {
      const path = await save({
        title: t('导出文档'),
        defaultPath: `${fileSafeName(name)}.json`,
        filters: [{ name: t('tree-todo 导出'), extensions: ['json'] }],
      });
      if (!path) return;
      await ipc.exportDocument(id, path);
      get().showToast(t('已导出文档「{name}」', { name }));
    } catch (e) {
      console.error('exportDocument failed:', e);
      get().showToast(errMsg(e, t('导出失败')));
    }
  },

  async exportFolder(id, name) {
    try {
      const path = await save({
        title: t('导出目录（含子目录与全部文档）'),
        defaultPath: `${fileSafeName(name)}${t('-目录')}.json`,
        filters: [{ name: t('tree-todo 导出'), extensions: ['json'] }],
      });
      if (!path) return;
      await ipc.exportFolder(id, path);
      get().showToast(t('已导出目录「{name}」', { name }));
    } catch (e) {
      console.error('exportFolder failed:', e);
      get().showToast(errMsg(e, t('导出失败')));
    }
  },

  async exportAll() {
    try {
      const d = new Date();
      const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
      const path = await save({
        title: t('导出全部文档与目录'),
        defaultPath: `tree-todo${t('-全部')}-${stamp}.json`,
        filters: [{ name: t('tree-todo 导出'), extensions: ['json'] }],
      });
      if (!path) return;
      await ipc.exportAll(path);
      get().showToast(t('已导出全部文档与目录'));
    } catch (e) {
      console.error('exportAll failed:', e);
      get().showToast(errMsg(e, t('导出失败')));
    }
  },

  async importBundle(folderId = null) {
    try {
      const path = await open({
        title: t('导入 tree-todo 导出文件（整体还原为文档或目录）'),
        multiple: false,
        filters: [{ name: t('tree-todo 导出'), extensions: ['json'] }],
      });
      if (!path || Array.isArray(path)) return;
      const result = await ipc.importBundle(path, folderId);
      if (result.documentIds.length === 0 && result.folderIds.length === 0) {
        get().showToast(t('文件里没有可导入的内容'));
        return;
      }
      await get().loadDocuments();
      if (result.firstDocumentId) {
        await get().switchDocument(result.firstDocumentId);
        get().showToast(
          result.documentIds.length > 1
            ? t('已导入 {n} 个文档，已打开「{name}」', {
                n: result.documentIds.length,
                name: get().documents.find(d => d.id === result.firstDocumentId)?.name ?? '',
              })
            : t('已导入并打开文档'),
        );
      } else {
        get().showToast(t('已导入目录'));
      }
    } catch (e) {
      console.error('importBundle failed:', e);
      get().showToast(errMsg(e, t('导入失败')));
    }
  },

  // ── 多文档 ──
  async loadDocuments() {
    try {
      const idx = await ipc.listDocuments();
      const nextDoc = idx.lastOpened ?? idx.documents[0]?.id ?? null;
      set({
        documents: idx.documents,
        folders: idx.folders ?? [],
        currentDocId: nextDoc,
        hideDone: readHideDone(nextDoc),
      });
    } catch (e) {
      console.error('loadDocuments failed:', e);
    }
  },

  async switchDocument(id) {
    if (get().currentDocId === id) return;
    try {
      await ipc.switchDocument(id);
      // 从总览 / 回收站 / 设置回到文档层时，恢复上次用的渲染方式
      const nextView = get().lastDocView;
      set({
        currentDocId: id,
        selectedId: null,
        selectedIds: [],
        flashId: null,
        viewMode: nextView,
        hideDone: readHideDone(id),
      });
      persistViewState({ viewMode: nextView, lastDocView: nextView, previousViewMode: get().previousViewMode });
      await get().loadTree();
      await get().loadDocuments();
    } catch (e) {
      console.error('switchDocument failed:', e);
      get().showToast(errMsg(e, t('切换文档失败')));
    }
  },

  async createDocument(name, folderId = null) {
    try {
      const meta = await ipc.createDocument(name, folderId);
      await get().loadDocuments();
      await get().switchDocument(meta.id);
      return meta.id;
    } catch (e) {
      console.error('createDocument failed:', e);
      get().showToast(errMsg(e, t('新建文档失败')));
      return null;
    }
  },

  async createFolder(name, parentId) {
    try {
      const meta = await ipc.createFolder(name, parentId);
      await get().loadDocuments();
      return meta;
    } catch (e) {
      console.error('createFolder failed:', e);
      get().showToast(errMsg(e, t('新建目录失败')));
      return null;
    }
  },

  async renameFolder(id, name) {
    try {
      await ipc.renameFolder(id, name);
      await get().loadDocuments();
    } catch (e) {
      console.error('renameFolder failed:', e);
      get().showToast(errMsg(e, t('重命名失败')));
    }
  },

  async moveDocument(id, folderId, position = null) {
    try {
      await ipc.moveDocument(id, folderId, position);
      await get().loadDocuments();
      get().showToast(t('已移动文档'));
    } catch (e) {
      console.error('moveDocument failed:', e);
      get().showToast(errMsg(e, t('移动失败')));
    }
  },

  async moveFolder(id, parentId, position = null) {
    try {
      await ipc.moveFolder(id, parentId, position);
      await get().loadDocuments();
      get().showToast(t('已移动目录'));
    } catch (e) {
      console.error('moveFolder failed:', e);
      get().showToast(errMsg(e, t('移动失败')));
    }
  },

  async moveDocuments(ids, folderId) {
    if (ids.length === 0) return;
    try {
      for (const id of ids) await ipc.moveDocument(id, folderId, null);
      await get().loadDocuments();
      get().showToast(t('已移动 {n} 个文档', { n: ids.length }));
    } catch (e) {
      console.error('moveDocuments failed:', e);
      // 逐个移动可能只完成了一部分，刷新一次索引让界面与磁盘一致。
      await get().loadDocuments();
      get().showToast(errMsg(e, t('移动失败')));
    }
  },

  async deleteFolder(id) {
    try {
      const folder = get().folders.find(f => f.id === id);
      const idx = await ipc.deleteFolder(id);
      const cur = get().currentDocId;
      const next = idx.documents.some(d => d.id === cur)
        ? cur
        : (idx.lastOpened ?? idx.documents[0]?.id ?? null);
      set({
        documents: idx.documents,
        folders: idx.folders ?? [],
        currentDocId: next,
        selectedId: null,
        selectedIds: [],
        flashId: null,
        hideDone: readHideDone(next),
      });
      await get().loadTree();
      await get().loadTrash();
      get().showToast(
        folder
          ? t('已删除目录「{name}」，可从回收站整体恢复', { name: folder.name })
          : t('已删除目录，可从回收站整体恢复'),
      );
    } catch (e) {
      console.error('deleteFolder failed:', e);
      get().showToast(errMsg(e, t('删除目录失败')));
    }
  },

  async renameDocument(id, name) {
    try {
      await ipc.renameDocument(id, name);
      await get().loadDocuments();
    } catch (e) {
      console.error('renameDocument failed:', e);
      get().showToast(errMsg(e, t('重命名失败')));
    }
  },

  async deleteDocument(id) {
    try {
      const idx = await ipc.deleteDocument(id);
      const next = idx.lastOpened ?? idx.documents[0]?.id ?? null;
      set({
        documents: idx.documents,
        folders: idx.folders ?? [],
        currentDocId: next,
        selectedId: null,
        selectedIds: [],
        flashId: null,
        hideDone: readHideDone(next),
      });
      await get().loadTree();
      await get().loadTrash();
    } catch (e) {
      console.error('deleteDocument failed:', e);
      get().showToast(errMsg(e, t('删除文档失败')));
    }
  },

  async deleteDocuments(ids) {
    if (ids.length === 0) return;
    try {
      let idx: DocIndex | null = null;
      for (const id of ids) idx = await ipc.deleteDocument(id);
      if (!idx) return;
      const next = idx.lastOpened ?? idx.documents[0]?.id ?? null;
      set({
        documents: idx.documents,
        folders: idx.folders ?? [],
        currentDocId: next,
        selectedId: null,
        selectedIds: [],
        flashId: null,
        hideDone: readHideDone(next),
      });
      await get().loadTree();
      await get().loadTrash();
      get().showToast(t('已删除 {n} 个文档，可从回收站恢复', { n: ids.length }));
    } catch (e) {
      console.error('deleteDocuments failed:', e);
      // 批量删除可能只完成了一部分：重新同步索引、树与回收站。
      await get().loadDocuments();
      await get().loadTree();
      await get().loadTrash();
      get().showToast(errMsg(e, t('删除文档失败')));
    }
  },

  // ── 回收站（v0.6：文档或整个目录）──
  async loadTrash() {
    try {
      set({ trash: await ipc.listTrash() });
    } catch (e) {
      console.error('loadTrash failed:', e);
    }
  },

  async restoreTrash(id) {
    try {
      const idx = await ipc.restoreTrash(id);
      set({ documents: idx.documents, folders: idx.folders ?? [] });
      await get().loadTrash();
      get().showToast(t('已恢复'));
    } catch (e) {
      console.error('restoreTrash failed:', e);
      get().showToast(errMsg(e, t('恢复失败')));
    }
  },

  async purgeTrash(id) {
    try {
      const idx = await ipc.purgeTrash(id);
      set({ documents: idx.documents, folders: idx.folders ?? [] });
      await get().loadTrash();
      get().showToast(t('已彻底删除'));
    } catch (e) {
      console.error('purgeTrash failed:', e);
      get().showToast(errMsg(e, t('彻底删除失败')));
    }
  },

  async emptyTrash() {
    try {
      const ok = await confirm(t('清空回收站？回收站内的文档与目录将被永久删除，不可恢复。'), {
        title: t('清空回收站'),
        kind: 'warning',
        okLabel: t('清空'),
        cancelLabel: t('取消'),
      });
      if (!ok) return;
      const idx = await ipc.emptyTrash();
      set({ documents: idx.documents, folders: idx.folders ?? [] });
      await get().loadTrash();
      get().showToast(t('回收站已清空'));
    } catch (e) {
      console.error('emptyTrash failed:', e);
      get().showToast(errMsg(e, t('清空失败')));
    }
  },

  // ── 归档（v2.2：只改元数据，不移动文件、不切换当前文档）──
  async loadArchive() {
    try {
      const list = await ipc.listArchive();
      set({ archive: list, archiveLoaded: true, archiveError: null });
    } catch (e) {
      console.error('loadArchive failed:', e);
      set({ archiveLoaded: true, archiveError: errMsg(e, t('数据读取失败')) });
    }
  },

  async archiveDocument(id) {
    const name = get().documents.find(d => d.id === id)?.name ?? '';
    try {
      const idx = await ipc.archiveDocument(id);
      const keepEditing = get().currentDocId === id;
      set({ documents: idx.documents, folders: idx.folders ?? [] });
      await get().loadArchive();
      get().showToast(
        keepEditing
          ? t('已归档「{name}」，仍可继续编辑', { name })
          : t('已归档「{name}」', { name }),
      );
    } catch (e) {
      console.error('archiveDocument failed:', e);
      get().showToast(errMsg(e, t('归档失败')));
    }
  },

  async archiveFolder(id) {
    const name = get().folders.find(f => f.id === id)?.name ?? '';
    try {
      const idx = await ipc.archiveFolder(id);
      const current = get().documents.find(d => d.id === get().currentDocId);
      // 当前文档在目录子树内时会保持打开，只是进入归档状态。
      const keepEditing = current ? isDocArchived(current, idx.folders ?? []) : false;
      set({ documents: idx.documents, folders: idx.folders ?? [] });
      await get().loadArchive();
      get().showToast(
        keepEditing
          ? t('已归档「{name}」，仍可继续编辑', { name })
          : t('已归档「{name}」', { name }),
      );
    } catch (e) {
      console.error('archiveFolder failed:', e);
      get().showToast(errMsg(e, t('归档失败')));
    }
  },

  async archiveDocuments(ids) {
    if (ids.length === 0) return;
    try {
      let idx: DocIndex | null = null;
      for (const id of ids) idx = await ipc.archiveDocument(id);
      if (idx) set({ documents: idx.documents, folders: idx.folders ?? [] });
      await get().loadArchive();
      get().showToast(t('已归档 {n} 个文档', { n: ids.length }));
    } catch (e) {
      console.error('archiveDocuments failed:', e);
      // 批量归档可能只完成了一部分：重新同步索引与归档列表。
      await get().loadDocuments();
      await get().loadArchive();
      get().showToast(errMsg(e, t('归档失败')));
    }
  },

  async restoreArchive(id) {
    const item = get().archive.find(a => a.id === id);
    try {
      const idx = await ipc.restoreArchive(id);
      set({ documents: idx.documents, folders: idx.folders ?? [] });
      await get().loadArchive();
      get().showToast(
        item?.kind === 'folder'
          ? t('已恢复目录「{name}」', { name: item.name })
          : t('已恢复为正常文档'),
      );
    } catch (e) {
      console.error('restoreArchive failed:', e);
      get().showToast(errMsg(e, t('恢复失败')));
    }
  },

  async openArchivedDocument(id) {
    const doc = get().documents.find(d => d.id === id);
    if (get().currentDocId === id) {
      get().setViewMode(get().lastDocView);
    } else {
      await get().switchDocument(id);
      // 切换失败时 switchDocument 已 toast，这里不再重复提示。
      if (get().currentDocId !== id) return;
    }
    get().showToast(t('已打开归档文档「{name}」，仍处于归档状态', { name: doc?.name ?? '' }));
  },

  // ── 视图 ──
  select(id) {
    set({ selectedId: id, selectedIds: id ? [id] : [] });
  },
  addSelection(ids, primary) {
    if (ids.length === 0) return;
    const { selectedIds, selectedId } = get();
    const merged = [...selectedIds];
    for (const id of ids) if (!merged.includes(id)) merged.push(id);
    set({
      selectedIds: merged,
      // 主节点跟着最新一次点选走；纯框选（无 primary）时保留原主节点。
      selectedId: primary ?? selectedId ?? merged[merged.length - 1] ?? null,
    });
  },
  removeSelection(ids) {
    if (ids.length === 0) return;
    const gone = new Set(ids);
    const { selectedIds, selectedId } = get();
    const alive = selectedIds.filter(id => !gone.has(id));
    if (alive.length === selectedIds.length) return;
    set({
      selectedIds: alive,
      selectedId: selectedId && gone.has(selectedId) ? (alive[alive.length - 1] ?? null) : selectedId,
    });
  },
  setViewMode(m) {
    const { viewMode, lastDocView, previousViewMode } = get();
    // 文档层视图记住「上次用的渲染方式」，供全局层返回时恢复；
    // 设置页记住是从哪来的，供「返回」回到原页面。
    const next: ViewState = {
      viewMode: m,
      lastDocView: isDocViewMode(m) ? m : lastDocView,
      previousViewMode: m === 'settings' && viewMode !== 'settings' ? viewMode : previousViewMode,
    };
    set({
      ...next,
      ...(m !== 'tree' ? { searchOpen: false } : {}),
    });
    // 落盘：下次启动直接回到这一页（G-19）。
    persistViewState(next);
  },
  setTheme(t) {
    applyTheme(t);
    try {
      localStorage.setItem(THEME_KEY, t);
    } catch {
      /* 忽略持久化失败 */
    }
    set({ theme: t });
  },
  setPanMode(m) {
    try {
      localStorage.setItem(PAN_MODE_KEY, m);
    } catch {
      /* 忽略持久化失败 */
    }
    set({ panMode: m });
  },
  setInvertPanX(value) {
    try {
      localStorage.setItem(INVERT_PAN_X_KEY, value ? '1' : '0');
    } catch {
      /* 忽略持久化失败 */
    }
    set({ invertPanX: value });
  },
  setInvertPanY(value) {
    try {
      localStorage.setItem(INVERT_PAN_Y_KEY, value ? '1' : '0');
    } catch {
      /* 忽略持久化失败 */
    }
    set({ invertPanY: value });
  },
  setSearchOpen(open) {
    set({ searchOpen: open });
  },
  setHideDone(value) {
    writeHideDone(get().currentDocId, value);
    set({ hideDone: value });
  },
  requestCreate(parentId, position = null) {
    set({ createRequest: { parentId, position, token: Date.now() } });
  },
  clearCreateRequest() {
    set({ createRequest: null });
  },
  requestDelete(nodeIds) {
    if (nodeIds.length === 0) return;
    set({ deleteRequest: { nodeIds, token: Date.now() } });
  },
  clearDeleteRequest() {
    set({ deleteRequest: null });
  },
  setZoomPercent(percent) {
    set({ zoomPercent: percent });
  },
  showToast(message, undoable = false) {
    toastSeq += 1;
    set({ toast: { id: toastSeq, message, undoable } });
  },
  clearToast() {
    set({ toast: null });
  },
}));

/** 平铺视图与统计用：叶子节点（无子节点的节点）。 */
export function isLeaf(state: Pick<TodoState, 'childrenOf'>, id: string): boolean {
  return (state.childrenOf[id] ?? []).length === 0;
}

/** 从叶子向上收集面包屑路径（不含自身）。 */
export function breadcrumb(state: Pick<TodoState, 'nodes'>, id: string): string[] {
  const parts: string[] = [];
  let cur = state.nodes[id]?.parentId ?? null;
  while (cur) {
    const n = state.nodes[cur];
    if (!n) break;
    parts.unshift(n.content || t('(未命名)'));
    cur = n.parentId;
  }
  return parts;
}
