/**
 * 左侧文档边栏（docs/05 M3 / v0.5 / v0.6）：
 * - 目录层级树：目录可嵌套，目录下可新建目录 / 文档；
 * - 拖拽调整同级顺序、拖进 / 拖出目录，拖到空白处回到根层级末尾；
 * - 右键菜单：新建、导出、导入、重命名、归档、删除；空白处右键可新建；
 * - 宽度可拖拽并记忆（localStorage）。
 *
 * 选中态：页面级高亮 = viewMode（总览 / 回收站 / 设置由导航区与工具区负责）；
 * 文档行高亮优先取多选集合 docSelection（Ctrl/⌘ 点选、Shift 连选），集合为空时回退到
 * currentDocId；selectedFolderId 只表示「+」的新建落点，与页面级高亮互斥。
 * 右键落在多选内时，菜单作用于整个选区，可批量归档 / 移动 / 删除文档。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { confirm } from '@tauri-apps/plugin-dialog';
import {
  Archive,
  ChevronDown,
  ChevronRight,
  Download,
  FileText,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  LayoutDashboard,
  Pencil,
  Plus,
  Settings,
  Trash2,
  Upload,
  X,
} from 'lucide-react';

import { useT } from '../i18n';
import { isDocArchived, splitActiveTree } from '../lib/archive';
import { compareDocSiblings as compareSiblings } from '../lib/docTree';
import { useOverviewStore } from '../stores/overviewStore';
import { isDocViewMode, useTodoStore } from '../stores/todoStore';
import type { DocMeta, FolderMeta } from '../ipc/types';

const WIDTH_KEY = 'tree-todo.sidebarWidth';
const COLLAPSED_KEY = 'tree-todo.sidebarCollapsed';
const MIN_WIDTH = 180;
const MAX_WIDTH = 420;
const DEFAULT_WIDTH = 218;

function readWidth(): number {
  try {
    const raw = Number(localStorage.getItem(WIDTH_KEY));
    if (Number.isFinite(raw) && raw >= MIN_WIDTH && raw <= MAX_WIDTH) return raw;
  } catch {
    /* 忽略 */
  }
  return DEFAULT_WIDTH;
}

function readCollapsed(): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]') as unknown;
    if (Array.isArray(raw)) return new Set(raw.filter((x): x is string => typeof x === 'string'));
  } catch {
    /* 忽略 */
  }
  return new Set();
}

function persist(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* 忽略持久化失败 */
  }
}

type ItemKind = 'folder' | 'doc';

interface TreeRow {
  kind: ItemKind;
  id: string;
  name: string;
  depth: number;
  position: number;
  createdAt: string;
  folder?: FolderMeta;
  doc?: DocMeta;
}

/** 拖拽落点：行上方 / 行下方 / 拖进目录 / 列表空白（回根层级末尾）。 */
type DropTarget =
  | { kind: ItemKind; id: string; zone: 'before' | 'after' | 'into' }
  | { kind: 'root' };

type MenuState =
  | { x: number; y: number; kind: 'folder'; id: string; name: string }
  | { x: number; y: number; kind: 'doc'; id: string; name: string }
  /** 多选文档：菜单统一作用于选区内的全部文档。 */
  | { x: number; y: number; kind: 'docs'; ids: string[] }
  | { x: number; y: number; kind: 'blank' };

interface Editing {
  kind: ItemKind;
  id: string;
}

const NEW_DOC_NAME_KEY = '未命名文档';
const NEW_FOLDER_NAME_KEY = '未命名目录';

/** 底部工具区三格按钮：图标在上、文字在下，避免窄侧栏里图标挤在一起。 */
function SidebarToolButton({
  active,
  icon,
  label,
  title,
  onClick,
}: {
  active: boolean;
  icon: React.ReactNode;
  label: string;
  title: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-current={active ? 'page' : undefined}
      aria-label={label}
      onClick={onClick}
      title={title}
      className={[
        'h-11 rounded-md flex flex-col items-center justify-center gap-1 transition-colors',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
        active
          ? 'bg-elevated text-accent shadow-sm'
          : 'text-muted hover:bg-surface/70 hover:text-primary',
      ].join(' ')}
    >
      {icon}
      <span className="text-[10.5px] leading-none">{label}</span>
    </button>
  );
}

export function Sidebar() {
  const t = useT();
  const documents = useTodoStore(s => s.documents);
  const folders = useTodoStore(s => s.folders);
  const currentDocId = useTodoStore(s => s.currentDocId);
  const viewMode = useTodoStore(s => s.viewMode);
  const switchDocument = useTodoStore(s => s.switchDocument);
  const createDocument = useTodoStore(s => s.createDocument);
  const renameDocument = useTodoStore(s => s.renameDocument);
  const deleteDocument = useTodoStore(s => s.deleteDocument);
  const deleteDocuments = useTodoStore(s => s.deleteDocuments);
  const archiveDocuments = useTodoStore(s => s.archiveDocuments);
  const moveDocuments = useTodoStore(s => s.moveDocuments);
  const createFolder = useTodoStore(s => s.createFolder);
  const renameFolder = useTodoStore(s => s.renameFolder);
  const moveDocument = useTodoStore(s => s.moveDocument);
  const moveFolder = useTodoStore(s => s.moveFolder);
  const deleteFolder = useTodoStore(s => s.deleteFolder);
  const archiveDocument = useTodoStore(s => s.archiveDocument);
  const archiveFolder = useTodoStore(s => s.archiveFolder);
  const exportDocument = useTodoStore(s => s.exportDocument);
  const exportFolder = useTodoStore(s => s.exportFolder);
  const importBundle = useTodoStore(s => s.importBundle);
  const setViewMode = useTodoStore(s => s.setViewMode);
  const showToast = useTodoStore(s => s.showToast);
  const lastDocView = useTodoStore(s => s.lastDocView);
  const todayDone = useOverviewStore(s => s.today);

  const [width, setWidth] = useState(readWidth);
  const [collapsed, setCollapsed] = useState<Set<string>>(readCollapsed);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [draftName, setDraftName] = useState('');
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [moveOpen, setMoveOpen] = useState(false);
  /** 侧边栏里选中的目录（= 「+」的新建落点；不表示页面，页面高亮由 viewMode 决定）。 */
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  /** 文档多选集合（Ctrl/⌘ 点选、Shift 连选），用于右键批量操作；为空时高亮回退到 currentDocId。 */
  const [docSelection, setDocSelection] = useState<string[]>([]);
  /** Shift 连选的起点（最近一次单击 / Ctrl 点选的文档）。 */
  const docAnchorRef = useRef<string | null>(null);
  const [addMenu, setAddMenu] = useState(false);
  /** 拖拽源 / 当前落点（指针拖拽，用于排序与换目录）。 */
  const [drag, setDrag] = useState<{ kind: ItemKind; id: string } | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const widthRef = useRef(width);
  const menuRef = useRef<HTMLDivElement>(null);
  const addMenuRef = useRef<HTMLDivElement>(null);
  /** 按下但还没越过阈值的候选拖拽（越过 4px 才真正开始拖）。 */
  const pendingDragRef = useRef<{
    kind: ItemKind;
    id: string;
    name: string;
    x: number;
    y: number;
  } | null>(null);
  const draggingRef = useRef(false);
  const dropTargetRef = useRef<DropTarget | null>(null);
  /** 拖拽结束后紧随的那次 click 要吞掉，避免误切文档 / 误清选中。 */
  const suppressClickRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  /** 悬停在折叠目录中部时的自动展开定时器。 */
  const hoverExpandRef = useRef<{ id: string; timer: number } | null>(null);
  /** window 级指针监听只注册一次，通过 ref 调用最新的处理逻辑。 */
  const pointerApiRef = useRef<{
    move: (e: PointerEvent) => void;
    finish: (apply: boolean) => void;
  }>({ move: () => {}, finish: () => {} });
  /** Esc 取消重命名时，随后的 blur 不应再提交。 */
  const cancelRenameRef = useRef(false);
  widthRef.current = width;
  dropTargetRef.current = dropTarget;

  /** 活动树：归档目录的整棵子树都排除，避免子项被提升到根层级。 */
  const { activeDocuments, activeFolders } = useMemo(
    () => splitActiveTree(documents, folders),
    [documents, folders],
  );

  /** 每个父级下目录与文档合并排序后的条目（v0.6：共享 position 坐标）。 */
  const siblingsByParent = useMemo(() => {
    type Entry = {
      kind: ItemKind;
      id: string;
      name: string;
      position: number;
      createdAt: string;
      folder?: FolderMeta;
      doc?: DocMeta;
    };
    const map = new Map<string | null, Entry[]>();
    const push = (parent: string | null, entry: Entry) => {
      (map.get(parent) ?? map.set(parent, []).get(parent)!).push(entry);
    };
    for (const f of activeFolders) {
      push(f.parentId ?? null, {
        kind: 'folder',
        id: f.id,
        name: f.name,
        position: f.position,
        createdAt: f.createdAt,
        folder: f,
      });
    }
    for (const d of activeDocuments) {
      push(d.folderId ?? null, {
        kind: 'doc',
        id: d.id,
        name: d.name,
        position: d.position,
        createdAt: d.createdAt,
        doc: d,
      });
    }
    for (const list of map.values()) list.sort(compareSiblings);
    return map;
  }, [activeDocuments, activeFolders]);

  const tree = useMemo<TreeRow[]>(() => {
    const rows: TreeRow[] = [];
    const walk = (parentId: string | null, depth: number) => {
      for (const e of siblingsByParent.get(parentId) ?? []) {
        rows.push({
          kind: e.kind,
          id: e.id,
          name: e.name,
          depth,
          position: e.position,
          createdAt: e.createdAt,
          folder: e.folder,
          doc: e.doc,
        });
        if (e.kind === 'folder' && !collapsed.has(e.id)) walk(e.id, depth + 1);
      }
    };
    walk(null, 0);
    return rows;
  }, [siblingsByParent, collapsed]);

  /** 展平目录树（不展开/折叠、按同级排序），用于「移动到…」的目标列表。 */
  const flatFolders = useMemo(() => {
    const out: { id: string; name: string; depth: number }[] = [];
    const walk = (parentId: string | null, depth: number) => {
      for (const e of siblingsByParent.get(parentId) ?? []) {
        if (e.kind === 'folder') {
          out.push({ id: e.id, name: e.name, depth });
          walk(e.id, depth + 1);
        }
      }
    };
    walk(null, 0);
    return out;
  }, [siblingsByParent]);

  const currentDoc = documents.find(d => d.id === currentDocId) ?? null;
  const currentDocArchived = currentDoc ? isDocArchived(currentDoc, folders) : false;
  /** 是否停在文档层（tree / flat / stats）——决定树里是否该有行高亮。 */
  const inDocLayer = isDocViewMode(viewMode);
  // 当前文档已归档时，不把「+」落点放进它所在的（可能已归档的）目录。
  const addTargetId = selectedFolderId ?? (currentDocArchived ? null : (currentDoc?.folderId ?? null));
  const addTargetName = addTargetId
    ? (activeFolders.find(f => f.id === addTargetId)?.name ?? t('根目录'))
    : t('根目录');

  // 选中的目录被删掉 / 归档后清空选中，避免「+」指向不存在的目录。
  useEffect(() => {
    if (!selectedFolderId) return;
    if (!activeFolders.some(f => f.id === selectedFolderId)) setSelectedFolderId(null);
  }, [activeFolders, selectedFolderId]);

  // 进入全局层（总览 / 回收站 / 设置）时清掉目录与文档多选：
  // 树上不再有任何行高亮，视觉上只留导航区那一个「当前页」。
  useEffect(() => {
    if (!inDocLayer) {
      setSelectedFolderId(null);
      setDocSelection([]);
    }
  }, [inDocLayer]);

  // 文档被删除 / 归档 / 恢复后剔除多选里的失效 id，避免批量菜单指向不存在的文档。
  useEffect(() => {
    setDocSelection(prev => {
      if (prev.length === 0) return prev;
      const alive = new Set(activeDocuments.map(d => d.id));
      const next = prev.filter(id => alive.has(id));
      return next.length === prev.length ? prev : next;
    });
    if (docAnchorRef.current && !activeDocuments.some(d => d.id === docAnchorRef.current)) {
      docAnchorRef.current = null;
    }
  }, [activeDocuments]);

  /**
   * 在全局层里操作文档树（点目录 / 新建目录）时先回到文档层：
   * 树上的「选中」只在文档层可见，留在总览页点目录会得到一个看不见的「+」落点。
   */
  const ensureDocLayer = () => {
    if (!inDocLayer) setViewMode(lastDocView);
  };

  const clearDocSelection = () => {
    setDocSelection([]);
    docAnchorRef.current = null;
  };

  /** Shift 连选：取起点到目标之间当前可见的文档行（折叠目录里的文档不参与）。 */
  const docRange = (anchorId: string, targetId: string): string[] => {
    const ids = tree.filter(r => r.kind === 'doc').map(r => r.id);
    const a = ids.indexOf(anchorId);
    const b = ids.indexOf(targetId);
    if (a < 0 || b < 0) return [targetId];
    return ids.slice(Math.min(a, b), Math.max(a, b) + 1);
  };

  /** 移动目标：目录不能移进自己或自己的子孙。 */
  const moveTargets = useMemo(() => {
    if (!menu || menu.kind === 'blank') return [];
    if (menu.kind !== 'folder') return flatFolders;
    const excluded = new Set<string>();
    const collect = (id: string) => {
      excluded.add(id);
      for (const f of activeFolders) if (f.parentId === id) collect(f.id);
    };
    collect(menu.id);
    return flatFolders.filter(f => !excluded.has(f.id));
  }, [menu, activeFolders, flatFolders]);

  const toggleFolder = useCallback((id: string) => {
    setCollapsed(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      persist(COLLAPSED_KEY, Array.from(next));
      return next;
    });
  }, []);

  // ── 宽度拖拽 ──
  const onResizeDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragRef.current = { startX: e.clientX, startWidth: widthRef.current };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* 指针未被捕获时不影响拖拽（仍可收到 move 事件） */
    }
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  };
  const onResizeMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const session = dragRef.current;
    if (!session) return;
    const next = Math.min(
      MAX_WIDTH,
      Math.max(MIN_WIDTH, session.startWidth + e.clientX - session.startX),
    );
    setWidth(next);
  };
  const onResizeUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* 忽略 */
    }
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    persist(WIDTH_KEY, widthRef.current);
  };

  // ── 右键菜单 ──
  useEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current?.contains(e.target as Node)) return;
      setMenu(null);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMenu(null);
    const close = () => setMenu(null);
    window.addEventListener('mousedown', onDown);
    window.addEventListener('blur', close);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('blur', close);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', close);
    };
  }, [menu]);

  useEffect(() => {
    if (!addMenu) return;
    const onDown = (e: MouseEvent) => {
      if (addMenuRef.current?.contains(e.target as Node)) return;
      setAddMenu(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [addMenu]);

  const openMenu = (e: React.MouseEvent, row: TreeRow) => {
    e.preventDefault();
    e.stopPropagation();
    setMoveOpen(false);
    const x = Math.min(e.clientX, window.innerWidth - 208);
    const y = Math.min(e.clientY, window.innerHeight - 304);
    // 右键落在多选内：菜单作用于整个选区；否则收敛为单行菜单。
    if (row.kind === 'doc' && docSelection.length > 1 && docSelection.includes(row.id)) {
      setMenu({ x, y, kind: 'docs', ids: docSelection });
      return;
    }
    clearDocSelection();
    if (row.kind === 'doc') docAnchorRef.current = row.id;
    setMenu({ x, y, kind: row.kind, id: row.id, name: row.name });
  };

  const beginRename = (kind: ItemKind, id: string, name: string) => {
    setEditing({ kind, id });
    setDraftName(name);
  };

  /**
   * 新建后的命名：输入框留空并聚焦，用户直接输入即可；
   * 不输入直接失焦 / Esc 时保留后端的默认名称（未命名文档 / 未命名目录）。
   */
  const beginNewName = (kind: ItemKind, id: string) => {
    setEditing({ kind, id });
    setDraftName('');
  };

  const commitRename = () => {
    const target = editing;
    const name = draftName.trim();
    setEditing(null);
    if (!target || !name) return;
    if (target.kind === 'folder') {
      const cur = folders.find(f => f.id === target.id);
      if (cur && cur.name !== name) void renameFolder(target.id, name);
    } else {
      const cur = documents.find(d => d.id === target.id);
      if (cur && cur.name !== name) void renameDocument(target.id, name);
    }
  };

  const expandFolder = (folderId: string) => {
    setCollapsed(prev => {
      if (!prev.has(folderId)) return prev;
      const next = new Set(prev);
      next.delete(folderId);
      persist(COLLAPSED_KEY, Array.from(next));
      return next;
    });
  };

  const handleNewFolder = async (parentId: string | null) => {
    const meta = await createFolder(t(NEW_FOLDER_NAME_KEY), parentId);
    if (!meta) return;
    if (parentId) expandFolder(parentId);
    setSelectedFolderId(meta.id);
    ensureDocLayer();
    beginNewName('folder', meta.id);
  };

  const handleNewDocument = (folderId: string | null) => {
    // 在目录里新建时确保该目录展开，否则新文档看不见。
    if (folderId) expandFolder(folderId);
    void createDocument(t(NEW_DOC_NAME_KEY), folderId).then(id => {
      if (!id) return;
      // 新文档会成为当前文档，目录落点让位给文档高亮。
      setSelectedFolderId(null);
      beginNewName('doc', id);
    });
  };

  /** 目录子树里待处理/文档数量，用于删除确认文案。 */
  const folderStats = (id: string): { docs: number; folders: number } => {
    const ids = new Set<string>([id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const f of folders) {
        if (f.parentId && ids.has(f.parentId) && !ids.has(f.id)) {
          ids.add(f.id);
          grew = true;
        }
      }
    }
    const docs = documents.filter(d => d.folderId && ids.has(d.folderId)).length;
    return { docs, folders: ids.size - 1 };
  };

  const handleDeleteFolder = async (id: string, name: string) => {
    const stats = folderStats(id);
    const detail =
      stats.docs > 0
        ? t('整个目录（含 {n} 个文档）会移入回收站，可随时整体恢复。', { n: stats.docs })
        : t('目录为空，删除后可从回收站恢复。');
    const ok = await confirm(t('删除目录「{name}」？\n\n{detail}', { name, detail }), {
      title: t('删除目录'),
      kind: 'warning',
      okLabel: t('移入回收站'),
      cancelLabel: t('取消'),
    });
    if (!ok) return;
    void deleteFolder(id);
  };

  const handleDeleteDoc = async (id: string, name: string) => {
    const ok = await confirm(
      t('将文档「{name}」移入回收站？\n\n文档数据会保留，可从回收站恢复。', { name }),
      {
        title: t('删除文档'),
        kind: 'warning',
        okLabel: t('移入回收站'),
        cancelLabel: t('取消'),
      },
    );
    if (!ok) return;
    void deleteDocument(id);
  };

  /** 多选批量删除：至少保留一个文档（与后端 LastDocument 约束一致）。 */
  const handleDeleteDocs = async (ids: string[]) => {
    if (ids.length === 0) return;
    if (ids.length >= documents.length) {
      showToast(t('至少保留一个文档'));
      return;
    }
    const ok = await confirm(
      t('删除选中的 {n} 个文档？\n\n文档会移入回收站，可随时恢复。', { n: ids.length }),
      {
        title: t('删除 {n} 个文档', { n: ids.length }),
        kind: 'warning',
        okLabel: t('移入回收站'),
        cancelLabel: t('取消'),
      },
    );
    if (!ok) return;
    clearDocSelection();
    void deleteDocuments(ids);
  };

  const doMove = (targetFolderId: string | null) => {
    const target = menu;
    setMenu(null);
    setMoveOpen(false);
    if (!target || target.kind === 'blank') return;
    if (target.kind === 'docs') {
      clearDocSelection();
      void moveDocuments(target.ids, targetFolderId);
    } else if (target.kind === 'folder') void moveFolder(target.id, targetFolderId);
    else void moveDocument(target.id, targetFolderId);
  };

  // ── 拖拽排序 / 换目录 ──
  const rowParentId = (row: TreeRow): string | null =>
    row.kind === 'folder' ? (row.folder?.parentId ?? null) : (row.doc?.folderId ?? null);

  /** 目录 ancestorId 是否包含 folderId（含自身）。 */
  const folderContains = useCallback(
    (ancestorId: string, folderId: string | null): boolean => {
      let cur = folderId;
      const seen = new Set<string>();
      while (cur && !seen.has(cur)) {
        if (cur === ancestorId) return true;
        seen.add(cur);
        cur = activeFolders.find(f => f.id === cur)?.parentId ?? null;
      }
      return false;
    },
    [activeFolders],
  );

  const canDrop = (
    source: { kind: ItemKind; id: string },
    row: TreeRow,
    zone: 'before' | 'after' | 'into',
  ): boolean => {
    if (source.kind === row.kind && source.id === row.id) return false;
    // 文档没有子树，可以落到任意行（拖到目录中部即移入该目录）。
    if (source.kind !== 'folder') return true;
    // 目录不能拖进自己或自己的子孙（包括在子树内部做兄弟排序）。
    if (zone === 'into') return row.kind === 'folder' && !folderContains(source.id, row.id);
    if (folderContains(source.id, row.id)) return false;
    const parent = rowParentId(row);
    if (parent && folderContains(source.id, parent)) return false;
    return true;
  };

  /** 落点对应的同级位置（before/after 取相邻位置中点；into 交给后端置顶）。 */
  const dropPositionFor = (
    target: TreeRow,
    zone: 'before' | 'after' | 'into',
    source: { kind: ItemKind; id: string },
  ): number | null => {
    if (zone === 'into') return null;
    const parentId = rowParentId(target);
    const list = (siblingsByParent.get(parentId) ?? []).filter(
      e => !(e.kind === source.kind && e.id === source.id),
    );
    const idx = list.findIndex(e => e.kind === target.kind && e.id === target.id);
    if (idx < 0) return null;
    if (zone === 'before') {
      const prev = idx > 0 ? list[idx - 1] : null;
      return prev ? (prev.position + target.position) / 2 : target.position - 1024;
    }
    const next = idx + 1 < list.length ? list[idx + 1] : null;
    return next ? (target.position + next.position) / 2 : target.position + 1024;
  };

  /** 空白处落点 = 根层级末尾。 */
  const rootEndPosition = (): number => {
    const list = siblingsByParent.get(null) ?? [];
    return list.reduce((acc, e) => Math.max(acc, e.position), 0) + 1024;
  };

  const sameTarget = (a: DropTarget | null, b: DropTarget | null): boolean => {
    if (!a || !b) return a === b;
    if (a.kind === 'root' || b.kind === 'root') return a.kind === b.kind;
    return a.kind === b.kind && a.id === b.id && a.zone === b.zone;
  };

  /** 指针坐标 → 落点（行上方 / 行下方 / 目录中部 / 列表空白）。 */
  const hitTest = (
    x: number,
    y: number,
    source: { kind: ItemKind; id: string },
  ): DropTarget | null => {
    const el = document.elementFromPoint(x, y) as HTMLElement | null;
    const rowEl = el?.closest<HTMLElement>('[data-sidebar-row]');
    if (rowEl) {
      const kind = rowEl.dataset.kind as ItemKind | undefined;
      const id = rowEl.dataset.id;
      if (!kind || !id) return null;
      const rect = rowEl.getBoundingClientRect();
      const ratio = (y - rect.top) / Math.max(1, rect.height);
      const zone: 'before' | 'after' | 'into' =
        kind === 'folder'
          ? ratio < 0.3
            ? 'before'
            : ratio > 0.7
              ? 'after'
              : 'into'
          : ratio < 0.5
            ? 'before'
            : 'after';
      const row = tree.find(r => r.kind === kind && r.id === id);
      if (!row || !canDrop(source, row, zone)) return null;
      return { kind, id, zone };
    }
    // 列表内的空白：把条目拖回根层级末尾（也是「拖出目录」最顺手的方式）。
    if (el && scrollRef.current?.contains(el)) return { kind: 'root' };
    return null;
  };

  const showGhost = (x: number, y: number, name: string) => {
    const el = ghostRef.current;
    if (!el) return;
    el.textContent = name;
    el.style.transform = `translate3d(${x + 14}px, ${y + 12}px, 0)`;
    el.style.display = 'block';
  };

  const hideGhost = () => {
    if (ghostRef.current) ghostRef.current.style.display = 'none';
  };

  /** 结束一次拖拽；apply = false 表示取消（Esc / pointercancel）。 */
  const finishDrag = (apply: boolean) => {
    const source = pendingDragRef.current;
    const wasDragging = draggingRef.current;
    const target = dropTargetRef.current;
    pendingDragRef.current = null;
    draggingRef.current = false;
    dropTargetRef.current = null;
    if (hoverExpandRef.current) {
      window.clearTimeout(hoverExpandRef.current.timer);
      hoverExpandRef.current = null;
    }
    setDrag(null);
    setDropTarget(null);
    hideGhost();
    document.body.style.userSelect = '';
    document.body.style.cursor = '';
    if (!wasDragging) return;
    // 拖拽结束后紧跟一次 click，吞掉它，避免误切文档 / 误清选中。
    suppressClickRef.current = true;
    window.setTimeout(() => {
      suppressClickRef.current = false;
    }, 0);
    if (!apply || !source || !target) return;
    if (target.kind === 'root') {
      const position = rootEndPosition();
      if (source.kind === 'folder') void moveFolder(source.id, null, position);
      else void moveDocument(source.id, null, position);
      return;
    }
    const row = tree.find(r => r.kind === target.kind && r.id === target.id);
    if (!row) return;
    if (target.zone === 'into') {
      expandFolder(row.id);
      if (source.kind === 'folder') void moveFolder(source.id, row.id, null);
      else void moveDocument(source.id, row.id, null);
      return;
    }
    const parentId = rowParentId(row);
    const position = dropPositionFor(row, target.zone, source);
    if (source.kind === 'folder') void moveFolder(source.id, parentId, position);
    else void moveDocument(source.id, parentId, position);
  };

  const handlePointerDown = (e: React.PointerEvent, row: TreeRow) => {
    if (e.button !== 0) return;
    if (editing?.kind === row.kind && editing.id === row.id) return;
    const el = e.target as HTMLElement;
    // 展开箭头 / 删除按钮 / 重命名输入框不参与拖拽。
    if (el.closest('input, button, [data-no-drag]')) return;
    pendingDragRef.current = {
      kind: row.kind,
      id: row.id,
      name: row.name,
      x: e.clientX,
      y: e.clientY,
    };
  };

  const handlePointerMove = (e: PointerEvent) => {
    const source = pendingDragRef.current;
    if (!source) return;
    if (!draggingRef.current) {
      if (Math.abs(e.clientX - source.x) < 4 && Math.abs(e.clientY - source.y) < 4) return;
      draggingRef.current = true;
      setDrag({ kind: source.kind, id: source.id });
      setMenu(null);
      setAddMenu(false);
      document.body.style.userSelect = 'none';
      document.body.style.cursor = 'grabbing';
    }
    showGhost(e.clientX, e.clientY, source.name);
    // 靠边自动滚动，长列表也能拖到看不见的位置。
    const scroller = scrollRef.current;
    if (scroller) {
      const rect = scroller.getBoundingClientRect();
      if (e.clientY < rect.top + 22) scroller.scrollTop -= 12;
      else if (e.clientY > rect.bottom - 22) scroller.scrollTop += 12;
    }
    const next = hitTest(e.clientX, e.clientY, source);
    if (!sameTarget(dropTargetRef.current, next)) {
      dropTargetRef.current = next;
      setDropTarget(next);
    }
    // 悬停在折叠目录中部 0.5s 自动展开，方便继续往子层级里拖。
    const intoFolder = next && next.kind !== 'root' && next.zone === 'into' ? next.id : null;
    if (intoFolder && collapsed.has(intoFolder)) {
      if (hoverExpandRef.current?.id !== intoFolder) {
        if (hoverExpandRef.current) window.clearTimeout(hoverExpandRef.current.timer);
        hoverExpandRef.current = {
          id: intoFolder,
          timer: window.setTimeout(() => {
            expandFolder(intoFolder);
            hoverExpandRef.current = null;
          }, 500),
        };
      }
    } else if (hoverExpandRef.current) {
      window.clearTimeout(hoverExpandRef.current.timer);
      hoverExpandRef.current = null;
    }
  };

  // 指针事件不走 HTML5 拖拽（桌面 webview 里原生拖拽会话会和 dragstart / dragover
  // 抢事件，表现为「按下去拖完全没反应」）；这里自己算落点，行为与平台无关。
  pointerApiRef.current = { move: handlePointerMove, finish: finishDrag };

  useEffect(() => {
    const move = (e: PointerEvent) => pointerApiRef.current.move(e);
    const up = () => pointerApiRef.current.finish(true);
    const cancel = () => pointerApiRef.current.finish(false);
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (draggingRef.current) pointerApiRef.current.finish(false);
      else {
        setDocSelection([]);
        docAnchorRef.current = null;
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    // 拖到窗口外松手收不到 pointerup，失焦时兜底取消，避免拖拽状态卡住。
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', key);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
    };
  }, []);

  const menuItemClass =
    'w-full flex items-center gap-2 px-3 h-8 text-[13px] text-primary hover:bg-base transition-colors';

  return (
    <aside
      style={{ width }}
      className={[
        'relative shrink-0 flex flex-col bg-surface border-r border-border',
        drag ? 'cursor-grabbing [&_*]:cursor-grabbing' : '',
      ].join(' ')}
    >
      {/* 导航区（docs/10 §3.4）：全局层入口常驻，与下方文档树用分隔线隔开 */}
      <div className="px-2 pt-2.5 pb-2 border-b border-border/60 shrink-0">
        <button
          type="button"
          onClick={() => setViewMode('overview')}
          title={t('总览：全部文档的完成记录 (Ctrl/⌘+4)')}
          aria-current={viewMode === 'overview' ? 'page' : undefined}
          className={[
            'group w-full flex items-center gap-2 h-7 px-2 rounded-md text-[13px] transition-colors select-none',
            viewMode === 'overview'
              ? 'bg-accent/12 text-primary font-medium'
              : 'text-muted hover:bg-base hover:text-primary',
          ].join(' ')}
        >
          <LayoutDashboard
            className={[
              'w-3.5 h-3.5 shrink-0',
              viewMode === 'overview' ? 'text-accent' : 'text-muted',
            ].join(' ')}
          />
          <span className="flex-1 text-left">{t('总览')}</span>
          {todayDone > 0 && (
            <span
              className="min-w-5 h-4 px-1 rounded-full bg-accent/15 text-accent text-[10px] leading-4 text-center tabular-nums"
              title={t('今天完成 {n} 个叶子任务', { n: todayDone })}
            >
              +{todayDone}
            </span>
          )}
        </button>
      </div>

      <div
        ref={scrollRef}
        className="flex-1 overflow-y-auto py-2.5 px-2"
        onClick={e => {
          if (suppressClickRef.current) return;
          const el = e.target as HTMLElement;
          if (el.closest('[data-sidebar-row]') || el.closest('[data-sidebar-action]')) return;
          setSelectedFolderId(null);
          clearDocSelection();
        }}
        onContextMenu={e => {
          const el = e.target as HTMLElement;
          if (el.closest('[data-sidebar-row]') || el.closest('[data-sidebar-action]')) return;
          e.preventDefault();
          setAddMenu(false);
          setMoveOpen(false);
          clearDocSelection();
          setMenu({
            x: Math.min(e.clientX, window.innerWidth - 208),
            y: Math.min(e.clientY, window.innerHeight - 132),
            kind: 'blank',
          });
        }}
      >
        <div ref={addMenuRef} className="relative flex items-center justify-between px-2 pb-1.5">
          <span className="text-[11px] font-medium text-muted uppercase tracking-wider select-none">
            {t('文档')}
          </span>
          <button
            data-sidebar-action
            onClick={() => setAddMenu(v => !v)}
            className="w-5 h-5 rounded flex items-center justify-center text-muted hover:text-primary hover:bg-base transition-colors"
            title={t('新建')}
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
          {addMenu && (
            <div
              data-sidebar-action
              className="absolute right-0 top-6 z-50 w-44 rounded-lg border border-border bg-elevated shadow-xl py-1"
            >
              <div className="px-3 pt-1 pb-1.5 text-[11px] text-muted select-none truncate">
                {t('在「{name}」下新建', { name: addTargetName })}
              </div>
              <button
                onClick={() => {
                  setAddMenu(false);
                  handleNewDocument(addTargetId);
                }}
                className={menuItemClass}
              >
                <FileText className="w-3.5 h-3.5 text-muted" />
                {t('新建文档')}
              </button>
              <button
                onClick={() => {
                  setAddMenu(false);
                  void handleNewFolder(addTargetId);
                }}
                className={menuItemClass}
              >
                <FolderPlus className="w-3.5 h-3.5 text-muted" />
                {t('新建目录')}
              </button>
            </div>
          )}
        </div>

        {tree.map(row => {
          const isEditing = editing?.kind === row.kind && editing.id === row.id;
          const isFolder = row.kind === 'folder';
          const selected =
            inDocLayer &&
            (isFolder
              ? row.id === selectedFolderId
              : docSelection.length > 0
                ? docSelection.includes(row.id)
                : !selectedFolderId && row.id === currentDocId);
          const open = isFolder && !collapsed.has(row.id);
          const isDragSource = drag?.kind === row.kind && drag.id === row.id;
          const dropZone =
            dropTarget && dropTarget.kind !== 'root' && dropTarget.kind === row.kind
              ? dropTarget.id === row.id
                ? dropTarget.zone
                : null
              : null;
          return (
            <div
              key={`${row.kind}-${row.id}`}
              data-sidebar-row
              data-kind={row.kind}
              data-id={row.id}
              onPointerDown={e => handlePointerDown(e, row)}
              onClick={e => {
                if (isEditing || suppressClickRef.current) return;
                if (isFolder) {
                  // 单击目录 = 选中（「+」的新建落点）；展开/折叠走左侧箭头
                  clearDocSelection();
                  setSelectedFolderId(row.id);
                  ensureDocLayer();
                  return;
                }
                // Shift 连选 / Ctrl(⌘) 增量选只改变选区，不切换正在编辑的文档。
                if (e.shiftKey && !(e.ctrlKey || e.metaKey)) {
                  const anchor = docAnchorRef.current;
                  setDocSelection(anchor ? docRange(anchor, row.id) : [row.id]);
                  docAnchorRef.current = anchor ?? row.id;
                  setSelectedFolderId(null);
                  ensureDocLayer();
                  return;
                }
                if (e.ctrlKey || e.metaKey) {
                  setDocSelection(prev => {
                    // 首次增量选时把当前文档并入选区，视觉上「已打开的文档」也算选中。
                    const base =
                      prev.length === 0 &&
                      currentDocId &&
                      activeDocuments.some(d => d.id === currentDocId)
                        ? [currentDocId]
                        : prev;
                    return base.includes(row.id)
                      ? base.filter(id => id !== row.id)
                      : [...base, row.id];
                  });
                  docAnchorRef.current = row.id;
                  setSelectedFolderId(null);
                  ensureDocLayer();
                  return;
                }
                // 普通单击 = 单选并打开文档，同时清掉目录落点
                setDocSelection([row.id]);
                docAnchorRef.current = row.id;
                setSelectedFolderId(null);
                if (row.id !== currentDocId) void switchDocument(row.id);
                // 已在同一文档：从全局层（总览 / 回收站 / 设置）回到上次的文档视图
                else if (viewMode !== lastDocView) setViewMode(lastDocView);
              }}
              onDoubleClick={() => {
                if (!isEditing) beginRename(row.kind, row.id, row.name);
              }}
              onContextMenu={e => openMenu(e, row)}
              style={{ paddingLeft: 8 + row.depth * 12 }}
              className={[
                'group relative flex items-center gap-1.5 pr-2 h-7 rounded-md cursor-pointer select-none text-[13px] transition-colors',
                selected
                  ? 'bg-accent/12 text-primary font-medium'
                  : 'text-muted hover:bg-base hover:text-primary',
                isDragSource ? 'opacity-40' : '',
                dropZone === 'into' ? 'bg-accent/15 text-primary ring-1 ring-accent/40' : '',
              ].join(' ')}
              title={isFolder ? row.name : selected ? t('{name}（双击重命名）', { name: row.name }) : row.name}
            >
              {isFolder ? (
                <>
                  <span
                    data-no-drag
                    onClick={e => {
                      e.stopPropagation();
                      toggleFolder(row.id);
                    }}
                    className="w-4 h-4 flex items-center justify-center rounded hover:bg-base shrink-0"
                    title={open ? t('折叠目录') : t('展开目录')}
                  >
                    {open ? (
                      <ChevronDown className="w-3 h-3 text-muted/80" />
                    ) : (
                      <ChevronRight className="w-3 h-3 text-muted/80" />
                    )}
                  </span>
                  {open ? (
                    <FolderOpen
                      className={[
                        'w-3.5 h-3.5 shrink-0',
                        selected ? 'text-accent' : 'text-muted',
                      ].join(' ')}
                    />
                  ) : (
                    <Folder
                      className={[
                        'w-3.5 h-3.5 shrink-0',
                        selected ? 'text-accent' : 'text-muted',
                      ].join(' ')}
                    />
                  )}
                </>
              ) : (
                <>
                  {/* 与目录的箭头占位对齐，保证同级目录/文档图标垂直对齐 */}
                  <span className="w-4 h-4 shrink-0" />
                  <FileText
                    className={['w-3.5 h-3.5 shrink-0', selected ? 'text-accent' : ''].join(' ')}
                  />
                </>
              )}

              {isEditing ? (
                <input
                  autoFocus
                  value={draftName}
                  placeholder={isFolder ? t('未命名目录') : t('未命名文档')}
                  onChange={e => setDraftName(e.target.value)}
                  onFocus={e => e.currentTarget.select()}
                  onBlur={() => {
                    if (cancelRenameRef.current) {
                      cancelRenameRef.current = false;
                      return;
                    }
                    commitRename();
                  }}
                  onClick={e => e.stopPropagation()}
                  onKeyDown={e => {
                    e.stopPropagation();
                    if (e.key === 'Enter') commitRename();
                    if (e.key === 'Escape') {
                      cancelRenameRef.current = true;
                      setEditing(null);
                    }
                  }}
                  className="flex-1 min-w-0 bg-transparent outline-none text-primary border-b border-accent/60 placeholder:text-muted/50"
                />
              ) : (
                <span className="flex-1 truncate">{row.name}</span>
              )}

              {!isEditing && !isFolder && documents.length > 1 && (
                <button
                  onClick={e => {
                    e.stopPropagation();
                    void handleDeleteDoc(row.id, row.name);
                  }}
                  className="opacity-0 group-hover:opacity-100 w-5 h-5 rounded flex items-center justify-center text-muted hover:text-red-500 transition-all"
                  title={t('删除文档')}
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              )}

              {dropZone === 'before' && (
                <span className="pointer-events-none absolute left-2 right-2 -top-[2px] h-0.5 rounded-full bg-accent" />
              )}
              {dropZone === 'after' && (
                <span className="pointer-events-none absolute left-2 right-2 -bottom-[2px] h-0.5 rounded-full bg-accent" />
              )}
            </div>
          );
        })}
        {dropTarget?.kind === 'root' && (
          <div className="mx-2 mt-1 h-0.5 rounded-full bg-accent" title={t('移到根目录末尾')} />
        )}
      </div>

      <div className="border-t border-border px-1.5 py-1.5 shrink-0">
        <div className="grid grid-cols-3 gap-[2px] rounded-lg bg-base/60 p-[2px]">
          <SidebarToolButton
            active={viewMode === 'archive'}
            icon={<Archive className="w-4 h-4" />}
            label={t('归档')}
            title={t('归档箱（Ctrl/⌘+5）')}
            onClick={() => setViewMode('archive')}
          />
          <SidebarToolButton
            active={viewMode === 'trash'}
            icon={<Trash2 className="w-4 h-4" />}
            label={t('回收站')}
            title={t('回收站')}
            onClick={() => setViewMode('trash')}
          />
          <SidebarToolButton
            active={viewMode === 'settings'}
            icon={<Settings className="w-4 h-4" />}
            label={t('设置')}
            title={t('设置（Ctrl+,）')}
            onClick={() => setViewMode('settings')}
          />
        </div>
      </div>

      {/* 宽度拖拽手柄 */}
      <div
        onPointerDown={onResizeDown}
        onPointerMove={onResizeMove}
        onPointerUp={onResizeUp}
        className="absolute top-0 right-0 h-full w-1 cursor-col-resize hover:bg-accent/40 active:bg-accent/60 transition-colors"
        title={t('拖拽调整侧边栏宽度')}
      />

      {/* 拖拽时跟随光标的标签（纯装饰，不参与命中测试） */}
      <div
        ref={ghostRef}
        className="pointer-events-none fixed left-0 top-0 z-[100] max-w-[220px] truncate rounded-md border border-border bg-elevated px-2.5 py-1 text-[12px] text-primary shadow-lg"
        style={{ display: 'none' }}
      />

      {menu && (
        <div
          ref={menuRef}
          style={{ left: menu.x, top: menu.y }}
          className="fixed z-50 w-48 rounded-lg border border-border bg-elevated shadow-xl py-1"
          onContextMenu={e => e.preventDefault()}
        >
          {menu.kind === 'blank' ? (
            <>
              <button
                onClick={() => {
                  setMenu(null);
                  handleNewDocument(null);
                }}
                className={menuItemClass}
              >
                <FileText className="w-3.5 h-3.5 text-muted" />
                {t('新建文档')}
              </button>
              <button
                onClick={() => {
                  setMenu(null);
                  void handleNewFolder(null);
                }}
                className={menuItemClass}
              >
                <FolderPlus className="w-3.5 h-3.5 text-muted" />
                {t('新建目录')}
              </button>
            </>
          ) : menu.kind === 'folder' ? (
            <>
              <button
                onClick={() => {
                  const id = menu.id;
                  setMenu(null);
                  handleNewDocument(id);
                }}
                className={menuItemClass}
              >
                <FileText className="w-3.5 h-3.5 text-muted" />
                {t('新建文档')}
              </button>
              <button
                onClick={() => {
                  const id = menu.id;
                  setMenu(null);
                  void handleNewFolder(id);
                }}
                className={menuItemClass}
              >
                <FolderPlus className="w-3.5 h-3.5 text-muted" />
                {t('新建子目录')}
              </button>
              <div className="my-1 border-t border-border" />
              <button
                onClick={() => {
                  const { id, name } = menu;
                  setMenu(null);
                  void exportFolder(id, name);
                }}
                className={menuItemClass}
              >
                <Download className="w-3.5 h-3.5 text-muted" />
                {t('导出')}
              </button>
              <button
                onClick={() => {
                  const id = menu.id;
                  setMenu(null);
                  void importBundle(id);
                }}
                className={menuItemClass}
              >
                <Upload className="w-3.5 h-3.5 text-muted" />
                {t('导入到此目录…')}
              </button>
              <div
                className="relative"
                onMouseEnter={() => setMoveOpen(true)}
                onMouseLeave={() => setMoveOpen(false)}
              >
                <button onClick={() => setMoveOpen(v => !v)} className={menuItemClass}>
                  <FolderInput className="w-3.5 h-3.5 text-muted" />
                  {t('移动到…')}
                  <ChevronRight className="w-3 h-3 ml-auto text-muted" />
                </button>
                {moveOpen && (
                  <div className="absolute left-full top-0 ml-1 w-52 max-h-64 overflow-y-auto rounded-lg border border-border bg-elevated shadow-xl py-1">
                    <button onClick={() => doMove(null)} className={menuItemClass}>
                      <Folder className="w-3.5 h-3.5 text-muted" />
                      {t('根目录')}
                    </button>
                    {moveTargets.map(f => (
                      <button
                        key={f.id}
                        onClick={() => doMove(f.id)}
                        style={{ paddingLeft: 12 + f.depth * 12 }}
                        className="w-full flex items-center gap-2 pr-3 h-8 text-[13px] text-primary hover:bg-base transition-colors"
                      >
                        <Folder className="w-3 h-3 text-muted shrink-0" />
                        <span className="truncate">{f.name}</span>
                      </button>
                    ))}
                    {moveTargets.length === 0 && (
                      <div className="px-3 py-2 text-[12px] text-muted">{t('没有可选目录')}</div>
                    )}
                  </div>
                )}
              </div>
              <div className="my-1 border-t border-border" />
              <button
                onClick={() => {
                  const { id, name } = menu;
                  setMenu(null);
                  beginRename('folder', id, name);
                }}
                className={menuItemClass}
              >
                <Pencil className="w-3.5 h-3.5 text-muted" />
                {t('重命名')}
              </button>
              <button
                onClick={() => {
                  const id = menu.id;
                  setMenu(null);
                  void archiveFolder(id);
                }}
                className={menuItemClass}
              >
                <Archive className="w-3.5 h-3.5 text-muted" />
                {t('归档')}
              </button>
              <button
                onClick={() => {
                  const { id, name } = menu;
                  setMenu(null);
                  void handleDeleteFolder(id, name);
                }}
                className={menuItemClass}
              >
                <Trash2 className="w-3.5 h-3.5 text-muted" />
                {t('删除目录')}
              </button>
            </>
          ) : menu.kind === 'docs' ? (
            <>
              <div className="px-3 h-7 flex items-center text-[11px] text-muted select-none">
                {t('已选择 {n} 个文档', { n: menu.ids.length })}
              </div>
              <div className="my-1 border-t border-border" />
              <button
                onClick={() => {
                  const ids = menu.ids;
                  setMenu(null);
                  clearDocSelection();
                  void archiveDocuments(ids);
                }}
                className={menuItemClass}
              >
                <Archive className="w-3.5 h-3.5 text-muted" />
                {t('归档 {n} 个文档', { n: menu.ids.length })}
              </button>
              <div
                className="relative"
                onMouseEnter={() => setMoveOpen(true)}
                onMouseLeave={() => setMoveOpen(false)}
              >
                <button onClick={() => setMoveOpen(v => !v)} className={menuItemClass}>
                  <FolderInput className="w-3.5 h-3.5 text-muted" />
                  {t('移动到…')}
                  <ChevronRight className="w-3 h-3 ml-auto text-muted" />
                </button>
                {moveOpen && (
                  <div className="absolute left-full top-0 ml-1 w-52 max-h-64 overflow-y-auto rounded-lg border border-border bg-elevated shadow-xl py-1">
                    <button onClick={() => doMove(null)} className={menuItemClass}>
                      <Folder className="w-3.5 h-3.5 text-muted" />
                      {t('根目录')}
                    </button>
                    {moveTargets.map(f => (
                      <button
                        key={f.id}
                        onClick={() => doMove(f.id)}
                        style={{ paddingLeft: 12 + f.depth * 12 }}
                        className="w-full flex items-center gap-2 pr-3 h-8 text-[13px] text-primary hover:bg-base transition-colors"
                      >
                        <Folder className="w-3 h-3 text-muted shrink-0" />
                        <span className="truncate">{f.name}</span>
                      </button>
                    ))}
                    {moveTargets.length === 0 && (
                      <div className="px-3 py-2 text-[12px] text-muted">{t('没有可选目录')}</div>
                    )}
                  </div>
                )}
              </div>
              <div className="my-1 border-t border-border" />
              <button
                disabled={menu.ids.length >= documents.length}
                title={
                  menu.ids.length >= documents.length ? t('至少保留一个文档') : undefined
                }
                onClick={() => {
                  const ids = menu.ids;
                  setMenu(null);
                  void handleDeleteDocs(ids);
                }}
                className="w-full flex items-center gap-2 px-3 h-8 text-[13px] text-red-500 hover:bg-red-500/10 disabled:text-muted disabled:hover:bg-transparent disabled:cursor-not-allowed transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {t('删除 {n} 个文档', { n: menu.ids.length })}
              </button>
              <div className="my-1 border-t border-border" />
              <button
                onClick={() => {
                  setMenu(null);
                  clearDocSelection();
                }}
                className={menuItemClass}
              >
                <X className="w-3.5 h-3.5 text-muted" />
                {t('取消选择')}
              </button>
            </>
          ) : (
            <>
              <button
                onClick={() => {
                  const { id, name } = menu;
                  setMenu(null);
                  void exportDocument(id, name);
                }}
                className={menuItemClass}
              >
                <Download className="w-3.5 h-3.5 text-muted" />
                {t('导出')}
              </button>
              <div
                className="relative"
                onMouseEnter={() => setMoveOpen(true)}
                onMouseLeave={() => setMoveOpen(false)}
              >
                <button onClick={() => setMoveOpen(v => !v)} className={menuItemClass}>
                  <FolderInput className="w-3.5 h-3.5 text-muted" />
                  {t('移动到…')}
                  <ChevronRight className="w-3 h-3 ml-auto text-muted" />
                </button>
                {moveOpen && (
                  <div className="absolute left-full top-0 ml-1 w-52 max-h-64 overflow-y-auto rounded-lg border border-border bg-elevated shadow-xl py-1">
                    <button onClick={() => doMove(null)} className={menuItemClass}>
                      <Folder className="w-3.5 h-3.5 text-muted" />
                      {t('根目录')}
                    </button>
                    {moveTargets.map(f => (
                      <button
                        key={f.id}
                        onClick={() => doMove(f.id)}
                        style={{ paddingLeft: 12 + f.depth * 12 }}
                        className="w-full flex items-center gap-2 pr-3 h-8 text-[13px] text-primary hover:bg-base transition-colors"
                      >
                        <Folder className="w-3 h-3 text-muted shrink-0" />
                        <span className="truncate">{f.name}</span>
                      </button>
                    ))}
                    {moveTargets.length === 0 && (
                      <div className="px-3 py-2 text-[12px] text-muted">{t('没有可选目录')}</div>
                    )}
                  </div>
                )}
              </div>
              <div className="my-1 border-t border-border" />
              <button
                onClick={() => {
                  const { id, name } = menu;
                  setMenu(null);
                  beginRename('doc', id, name);
                }}
                className={menuItemClass}
              >
                <Pencil className="w-3.5 h-3.5 text-muted" />
                {t('重命名')}
              </button>
              <button
                onClick={() => {
                  const id = menu.id;
                  setMenu(null);
                  void archiveDocument(id);
                }}
                className={menuItemClass}
              >
                <Archive className="w-3.5 h-3.5 text-muted" />
                {t('归档')}
              </button>
              <button
                onClick={() => {
                  const { id, name } = menu;
                  setMenu(null);
                  void handleDeleteDoc(id, name);
                }}
                className={menuItemClass}
              >
                <Trash2 className="w-3.5 h-3.5 text-muted" />
                {t('删除文档')}
              </button>
            </>
          )}
        </div>
      )}
    </aside>
  );
}
