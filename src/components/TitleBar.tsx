import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Copy, Minus, Square, X } from 'lucide-react';

import { AppIcon } from './AppIcon';
import { useT } from '../i18n';
import { hasTextSelection, isEditableElement, runEditCommand } from '../lib/editCommands';
import { useTodoStore } from '../stores/todoStore';
import { useUiStore } from '../stores/uiStore';
import { useUpdateStore } from '../stores/updateStore';

type MenuKey = 'file' | 'edit' | 'window' | 'help';

type MenuItemDef =
  | { key: string; separator: true }
  | {
      key: string;
      label: string;
      shortcut?: string;
      disabled?: boolean;
      onSelect: () => void;
    };

const appWindow = getCurrentWindow();

function MenuPanel({ items, onClose }: { items: MenuItemDef[]; onClose: () => void }) {
  return (
    <div
      role="menu"
      className="absolute left-0 top-[36px] z-50 min-w-[220px] rounded-lg border border-border bg-elevated py-1 shadow-2xl"
    >
      {items.map(item =>
        'separator' in item ? (
          <div key={item.key} className="my-1 h-px bg-border/60" />
        ) : (
          <button
            key={item.key}
            role="menuitem"
            disabled={item.disabled}
            onMouseDown={e => e.preventDefault()}
            onClick={() => {
              onClose();
              item.onSelect();
            }}
            className="flex h-8 w-full items-center gap-3 px-3 text-left text-[13px] text-primary transition-colors hover:bg-base focus-visible:bg-base focus-visible:outline-none disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent"
          >
            <span className="truncate">{item.label}</span>
            {item.shortcut && (
              <span className="ml-auto shrink-0 text-[10.5px] tabular-nums text-muted/70">
                {item.shortcut}
              </span>
            )}
          </button>
        ),
      )}
    </div>
  );
}

/**
 * 自绘标题栏（Windows / Linux）：品牌 + 文件 / 编辑 / 窗口 / 帮助 + 窗口按钮。
 * 原生标题栏已在 Rust 侧通过 decorations(false) 关闭；拖动区和缩放热区分别在
 * 本组件与 WindowResizeHandles 中实现。
 */
export function TitleBar() {
  const t = useT();
  const exportAll = useTodoStore(s => s.exportAll);
  const importBundle = useTodoStore(s => s.importBundle);
  const viewMode = useTodoStore(s => s.viewMode);
  const selectedId = useTodoStore(s => s.selectedId);
  const selectedIds = useTodoStore(s => s.selectedIds);
  const clipboard = useTodoStore(s => s.clipboard);
  const checkUpdate = useUpdateStore(s => s.check);
  const setShortcutHelpOpen = useUiStore(s => s.setShortcutHelpOpen);
  const setAboutOpen = useUiStore(s => s.setAboutOpen);

  const [openMenu, setOpenMenu] = useState<MenuKey | null>(null);
  const [isMaximized, setIsMaximized] = useState(false);
  const barRef = useRef<HTMLElement>(null);
  const editTargetRef = useRef<HTMLElement | null>(null);
  const hoverOpenedRef = useRef<MenuKey | null>(null);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void appWindow
      .isMaximized()
      .then(v => {
        if (!disposed) setIsMaximized(v);
      })
      .catch(() => {});
    void appWindow
      .onResized(() => {
        void appWindow
          .isMaximized()
          .then(v => {
            if (!disposed) setIsMaximized(v);
          })
          .catch(() => {});
      })
      .then(fn => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!openMenu) return;
    const onDown = (e: MouseEvent) => {
      if (barRef.current?.contains(e.target as Node)) return;
      setOpenMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [openMenu]);

  const toggleMaximize = () => {
    void appWindow.toggleMaximize().catch(() => {});
  };

  const onMenuMouseDown = (key: MenuKey) => (e: ReactMouseEvent) => {
    // 避免菜单按钮抢走输入框焦点；编辑菜单据此判断该按文本还是按节点操作。
    e.preventDefault();
    if (key === 'edit') {
      editTargetRef.current = isEditableElement(document.activeElement)
        ? (document.activeElement as HTMLElement)
        : null;
    }
  };

  const editTarget = isEditableElement(document.activeElement)
    ? (document.activeElement as HTMLElement)
    : editTargetRef.current;
  const textMode = isEditableElement(editTarget);
  const nodeEditing = viewMode === 'tree';
  const hasNodeSelection = !!selectedId || selectedIds.length > 0;
  const canCopyCut = textMode ? hasTextSelection(editTarget) : nodeEditing && hasNodeSelection;
  const canPaste = textMode || (nodeEditing && !!clipboard);

  const edit = (command: 'undo' | 'redo' | 'cut' | 'copy' | 'paste') => {
    void runEditCommand(command, editTarget);
  };

  const menus: { key: MenuKey; label: string; items: MenuItemDef[] }[] = [
    {
      key: 'file',
      label: t('文件'),
      items: [
        {
          key: 'export-all',
          label: t('导出全部…'),
          shortcut: 'Ctrl+Shift+E',
          onSelect: () => void exportAll(),
        },
        {
          key: 'import',
          label: t('导入…'),
          shortcut: 'Ctrl+Shift+I',
          onSelect: () => void importBundle(null),
        },
        { key: 'sep-file', separator: true },
        {
          key: 'exit',
          label: t('退出'),
          shortcut: 'Alt+F4',
          onSelect: () => void appWindow.close().catch(() => {}),
        },
      ],
    },
    {
      key: 'edit',
      label: t('编辑'),
      items: [
        {
          key: 'undo',
          label: t('撤销'),
          shortcut: 'Ctrl+Z',
          onSelect: () => edit('undo'),
        },
        {
          key: 'redo',
          label: t('重做'),
          shortcut: 'Ctrl+Shift+Z',
          onSelect: () => edit('redo'),
        },
        { key: 'sep-edit', separator: true },
        {
          key: 'cut',
          label: t('剪切'),
          shortcut: 'Ctrl+X',
          disabled: !canCopyCut,
          onSelect: () => edit('cut'),
        },
        {
          key: 'copy',
          label: t('复制'),
          shortcut: 'Ctrl+C',
          disabled: !canCopyCut,
          onSelect: () => edit('copy'),
        },
        {
          key: 'paste',
          label: t('粘贴'),
          shortcut: 'Ctrl+V',
          disabled: !canPaste,
          onSelect: () => edit('paste'),
        },
      ],
    },
    {
      key: 'window',
      label: t('窗口'),
      items: [
        {
          key: 'minimize',
          label: t('最小化'),
          onSelect: () => void appWindow.minimize().catch(() => {}),
        },
        {
          key: 'maximize',
          label: isMaximized ? t('还原') : t('最大化'),
          onSelect: toggleMaximize,
        },
        { key: 'sep-window', separator: true },
        {
          key: 'close',
          label: t('关闭窗口'),
          shortcut: 'Alt+F4',
          onSelect: () => void appWindow.close().catch(() => {}),
        },
      ],
    },
    {
      key: 'help',
      label: t('帮助'),
      items: [
        {
          key: 'shortcuts',
          label: t('常用快捷键'),
          onSelect: () => setShortcutHelpOpen(true),
        },
        {
          key: 'check-update',
          label: t('检查更新…'),
          onSelect: () => void checkUpdate({ manual: true }),
        },
        { key: 'sep-help', separator: true },
        {
          key: 'about',
          label: t('关于 Tree Todo'),
          onSelect: () => setAboutOpen(true),
        },
      ],
    },
  ];

  const menuButtonClass = (open: boolean) =>
    [
      'h-7 rounded px-2.5 text-[12.5px] leading-none transition-colors',
      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
      open
        ? 'bg-elevated text-primary'
        : 'text-muted hover:bg-elevated/70 hover:text-primary',
    ].join(' ');

  return (
    <header
      ref={barRef}
      className="relative z-50 flex h-10 shrink-0 select-none items-stretch border-b border-border bg-surface"
    >
      <div
        data-tauri-drag-region
        onDoubleClick={toggleMaximize}
        className="flex h-full items-center gap-2 pl-3 pr-2"
      >
        <AppIcon size={18} />
        <span className="text-[13px] font-semibold tracking-tight text-primary">Tree Todo</span>
      </div>
      <div className="mx-1 my-2 w-px bg-border/70" />

      <nav role="menubar" className="flex items-center gap-0.5">
        {menus.map(menu => (
          <div key={menu.key} className="relative flex h-full items-center">
            <button
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={openMenu === menu.key}
              onMouseDown={onMenuMouseDown(menu.key)}
              onClick={() => {
                // 从一个已打开的菜单悬停切过来时，点击只保持打开，不立刻关掉。
                if (openMenu === menu.key && hoverOpenedRef.current === menu.key) {
                  hoverOpenedRef.current = null;
                  return;
                }
                setOpenMenu(v => (v === menu.key ? null : menu.key));
                hoverOpenedRef.current = null;
              }}
              onMouseEnter={() => {
                if (openMenu && openMenu !== menu.key) {
                  setOpenMenu(menu.key);
                  hoverOpenedRef.current = menu.key;
                }
              }}
              className={menuButtonClass(openMenu === menu.key)}
            >
              {menu.label}
            </button>
            {openMenu === menu.key && (
              <MenuPanel items={menu.items} onClose={() => setOpenMenu(null)} />
            )}
          </div>
        ))}
      </nav>

      <div data-tauri-drag-region onDoubleClick={toggleMaximize} className="h-full flex-1" />

      <div className="flex h-full items-stretch">
        <button
          onClick={() => void appWindow.minimize().catch(() => {})}
          title={t('最小化')}
          aria-label={t('最小化')}
          className="flex w-12 items-center justify-center text-muted transition-colors hover:bg-base hover:text-primary focus-visible:bg-base focus-visible:text-primary focus-visible:outline-none"
        >
          <Minus className="h-4 w-4" />
        </button>
        <button
          onClick={toggleMaximize}
          title={isMaximized ? t('还原') : t('最大化')}
          aria-label={isMaximized ? t('还原') : t('最大化')}
          className="flex w-12 items-center justify-center text-muted transition-colors hover:bg-base hover:text-primary focus-visible:bg-base focus-visible:text-primary focus-visible:outline-none"
        >
          {isMaximized ? <Copy className="h-3.5 w-3.5" /> : <Square className="h-3.5 w-3.5" />}
        </button>
        <button
          onClick={() => void appWindow.close().catch(() => {})}
          title={t('关闭窗口')}
          aria-label={t('关闭窗口')}
          className="flex w-12 items-center justify-center text-muted transition-colors hover:bg-red-600 hover:text-white focus-visible:bg-red-600 focus-visible:text-white focus-visible:outline-none"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </header>
  );
}
