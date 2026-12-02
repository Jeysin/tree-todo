import { useEffect, useRef, useState } from 'react';
import {
  Archive,
  ChevronsDownUp,
  ChevronsUpDown,
  Download,
  Eye,
  EyeOff,
  FileText,
  Keyboard,
  MoreHorizontal,
  Search,
  X,
} from 'lucide-react';

import { useTodoStore, DOC_VIEWS } from '../stores/todoStore';
import { isDocArchived } from '../lib/archive';
import { IS_MAC } from '../lib/platform';
import { useT } from '../i18n';
import { useRunStore } from '../stores/runStore';
import { useUiStore } from '../stores/uiStore';

/** 常用快捷键（docs/04 §5）。macOS 用 ⌘ / ⇧ 展示。 */
function shortcutGroups(t: (zh: string) => string) {
  return [
    {
      title: t('新建与编辑'),
      items: [
        { keys: ['N'], label: t('在根任务下新建') },
        { keys: ['Tab'], label: t('新建子任务') },
        { keys: ['Enter'], label: t('新建同级任务') },
        { keys: ['F2'], label: t('编辑节点') },
        { keys: ['Esc'], label: t('取消编辑 / 关闭搜索') },
      ],
    },
    {
      title: t('状态'),
      items: [
        { keys: ['S'], label: t('完成 / 取消完成') },
        { keys: ['Delete'], label: t('删除节点') },
        { keys: [IS_MAC ? '⌘' : 'Ctrl', 'Z'], label: t('撤销') },
        { keys: [IS_MAC ? '⌘' : 'Ctrl', '⇧', 'Z'], label: t('重做') },
      ],
    },
    {
      title: t('视图'),
      items: [
        { keys: [IS_MAC ? '⌘' : 'Ctrl', '1'], label: t('树形视图') },
        { keys: [IS_MAC ? '⌘' : 'Ctrl', '2'], label: t('平铺视图') },
        { keys: [IS_MAC ? '⌘' : 'Ctrl', '3'], label: t('统计视图') },
        { keys: [IS_MAC ? '⌘' : 'Ctrl', '4'], label: t('总览') },
        { keys: [IS_MAC ? '⌘' : 'Ctrl', '5'], label: t('归档箱') },
        { keys: [IS_MAC ? '⌘' : 'Ctrl', ','], label: t('设置') },
        { keys: [IS_MAC ? '⌘' : 'Ctrl', 'F'], label: t('搜索') },
        { keys: ['⇧', '1'], label: t('适应视图') },
        { keys: ['Space', t('拖拽')], label: t('平移画布') },
        { keys: [IS_MAC ? '⌘' : 'Ctrl', '.'], label: t('折叠 / 展开') },
      ],
    },
    {
      title: t('全局'),
      items: [
        { keys: [IS_MAC ? '⌘' : 'Ctrl', '⇧', 'E'], label: t('导出全部') },
        { keys: [IS_MAC ? '⌘' : 'Ctrl', '⇧', 'I'], label: t('导入') },
      ],
    },
  ];
}

/** 顶栏（docs/04 §2）：当前文档 + 视图切换 + 文档级更多 + 快捷键教程。 */
export function TopBar() {
  const t = useT();
  const SHORTCUT_GROUPS = shortcutGroups(t);
  const viewMode = useTodoStore(s => s.viewMode);
  const setViewMode = useTodoStore(s => s.setViewMode);
  const documents = useTodoStore(s => s.documents);
  const folders = useTodoStore(s => s.folders);
  const currentDocId = useTodoStore(s => s.currentDocId);
  const exportDocument = useTodoStore(s => s.exportDocument);
  const collapseAll = useTodoStore(s => s.collapseAll);
  const setSearchOpen = useTodoStore(s => s.setSearchOpen);
  const hideDone = useTodoStore(s => s.hideDone);
  const setHideDone = useTodoStore(s => s.setHideDone);
  const runs = useRunStore(s => s.runs);
  const helpOpen = useUiStore(s => s.shortcutHelpOpen);
  const setHelpOpen = useUiStore(s => s.setShortcutHelpOpen);

  // 运行 / 待验收计数（从 runs 派生，不额外轮询）。
  const runningCount = runs.filter(r => r.status === 'running' || r.status === 'queued').length;
  const awaitingCount = runs.filter(r => r.status === 'awaiting_review').length;
  const latestRunId =
    runs.find(r => r.status === 'awaiting_review' || r.status === 'running' || r.status === 'queued')
      ?.id ?? null;

  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  const helpButtonRef = useRef<HTMLButtonElement>(null);
  const helpPanelRef = useRef<HTMLDivElement>(null);
  const helpTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!moreOpen) return;
    const onDown = (e: MouseEvent) => {
      if (moreRef.current?.contains(e.target as Node)) return;
      setMoreOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [moreOpen]);

  useEffect(() => () => {
    if (helpTimer.current) clearTimeout(helpTimer.current);
  }, []);

  useEffect(() => {
    if (!helpOpen) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (helpPanelRef.current?.contains(target) || helpButtonRef.current?.contains(target)) {
        return;
      }
      setHelpOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setHelpOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [helpOpen, setHelpOpen]);

  const openHelp = () => {
    if (helpTimer.current) clearTimeout(helpTimer.current);
    setHelpOpen(true);
  };
  const scheduleCloseHelp = () => {
    if (helpTimer.current) clearTimeout(helpTimer.current);
    helpTimer.current = setTimeout(() => setHelpOpen(false), 120);
  };

  const currentDoc = documents.find(d => d.id === currentDocId) ?? null;
  const currentDocArchived = currentDoc ? isDocArchived(currentDoc, folders) : false;
  const isDocView = (DOC_VIEWS as readonly string[]).includes(viewMode);

  useEffect(() => {
    if (!isDocView) setMoreOpen(false);
  }, [isDocView]);

  const globalTitle =
    viewMode === 'overview'
      ? t('总览')
      : viewMode === 'archive'
        ? t('归档箱')
        : viewMode === 'trash'
          ? t('回收站')
          : viewMode === 'settings'
            ? t('设置')
            : '';

  const tab = (active: boolean) =>
    [
      'px-3 h-6 rounded-md text-[13px] leading-6 transition-all duration-150',
      active ? 'bg-surface text-primary shadow-sm font-medium' : 'text-muted hover:text-primary',
    ].join(' ');

  const iconBtn =
    'w-8 h-8 rounded-lg flex items-center justify-center text-muted hover:text-primary hover:bg-base transition-colors';

  const menuItem =
    'w-full flex items-center gap-2 px-3 h-8 text-[13px] text-primary hover:bg-base transition-colors';

  return (
    <header className="relative z-30 flex items-center gap-3 h-12 px-4 border-b border-border bg-surface shrink-0">
      {isDocView ? (
        <>
          {/* 文档名 = 作用域提示：右边三个 tab 都属于这份文档，不是全局统计 */}
          {currentDoc && (
            <div
              className="flex items-center gap-1.5 min-w-0 max-w-[240px] text-[13px] text-muted select-none"
              title={currentDoc.name}
            >
              <FileText className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{currentDoc.name}</span>
              {currentDocArchived && (
                <button
                  type="button"
                  onClick={() => setViewMode('archive')}
                  title={t('该文档已归档，仍可编辑；点击查看归档')}
                  className="shrink-0 inline-flex items-center gap-1 h-5 px-1.5 rounded-full bg-accent/12 text-accent text-[10.5px] transition-colors hover:bg-accent/20"
                >
                  <Archive className="w-3 h-3" />
                  {t('已归档')}
                </button>
              )}
            </div>
          )}
          <nav className="flex items-center gap-0.5 p-0.5 rounded-lg bg-base border border-border">
            <button className={tab(viewMode === 'tree')} onClick={() => setViewMode('tree')} title={t('树形视图 (Ctrl+1)')}>
              {t('树形')}
            </button>
            <button className={tab(viewMode === 'flat')} onClick={() => setViewMode('flat')} title={t('平铺视图 (Ctrl+2)')}>
              {t('平铺')}
            </button>
            <button className={tab(viewMode === 'stats')} onClick={() => setViewMode('stats')} title={t('统计视图 (Ctrl+3)')}>
              {t('统计')}
            </button>
          </nav>
        </>
      ) : (
        <div className="text-[14px] font-medium text-primary select-none">{globalTitle}</div>
      )}

      <div className="flex-1" />

      {/* 待验收 / 运行中 徽标（docs/06 §9.5）：全局可见，点击打开运行抽屉 */}
      {(runningCount > 0 || awaitingCount > 0) && (
        <button
          onClick={() => useRunStore.getState().openRun(latestRunId)}
          title={
            awaitingCount > 0
              ? t('{n} 个任务待验收', { n: awaitingCount })
              : t('{n} 个任务执行中', { n: runningCount })
          }
          className="h-7 px-2.5 rounded-md border border-border text-xs text-muted hover:text-primary hover:bg-base inline-flex items-center gap-1.5"
        >
          {runningCount > 0 && (
            <span className="inline-flex items-center gap-1 text-accent">
              <span className="w-1.5 h-1.5 rounded-full bg-accent animate-pulse" />
              {runningCount}
            </span>
          )}
          {awaitingCount > 0 && (
            <span className="inline-flex items-center gap-1 text-warning">
              <span className="w-1.5 h-1.5 rounded-full bg-warning" />
              {t('待验收 {n}', { n: awaitingCount })}
            </span>
          )}
        </button>
      )}

      {viewMode === 'tree' && (
        <>
          <button className={iconBtn} onClick={() => setSearchOpen(true)} title={t('搜索 (Ctrl+F)')}>
            <Search className="w-4 h-4" />
          </button>
          <button className={iconBtn} onClick={() => void collapseAll(true)} title={t('折叠全部')}>
            <ChevronsDownUp className="w-4 h-4" />
          </button>
          <button className={iconBtn} onClick={() => void collapseAll(false)} title={t('展开全部')}>
            <ChevronsUpDown className="w-4 h-4" />
          </button>
          <button
            onClick={() => setHideDone(!hideDone)}
            aria-pressed={hideDone}
            title={t('隐藏已完成节点')}
            className={[
              'w-8 h-8 rounded-lg flex items-center justify-center transition-colors',
              hideDone
                ? 'text-accent bg-accent/12'
                : 'text-muted hover:text-primary hover:bg-base',
            ].join(' ')}
          >
            {hideDone ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
          </button>
        </>
      )}

      {/* 文档级「更多」：全局操作已移到自绘标题栏菜单，这里只保留当前文档动作 */}
      {isDocView && (
        <div className="relative" ref={moreRef}>
          <button
            className={iconBtn}
            onClick={() => setMoreOpen(v => !v)}
            title={t('更多')}
          >
            <MoreHorizontal className="w-4 h-4" />
          </button>
          {moreOpen && (
            <div className="absolute right-0 top-9 z-40 w-48 rounded-lg border border-border bg-elevated shadow-xl py-1">
              <button
                onClick={() => {
                  setMoreOpen(false);
                  if (currentDoc) void exportDocument(currentDoc.id, currentDoc.name);
                }}
                disabled={!currentDoc}
                className={menuItem + ' disabled:opacity-40'}
              >
                <Download className="w-3.5 h-3.5 text-muted" />
                {t('导出当前文档')}
              </button>
            </div>
          )}
        </div>
      )}

      {viewMode === 'tree' && (
        <button
          ref={helpButtonRef}
          onMouseEnter={openHelp}
          onMouseLeave={scheduleCloseHelp}
          onFocus={openHelp}
          onBlur={scheduleCloseHelp}
          className="flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-border text-[13px] text-muted hover:text-primary hover:bg-base transition-colors"
          title={t('常用快捷键')}
          aria-label={t('常用快捷键')}
        >
          <Keyboard className="w-4 h-4" />
          {t('快捷键')}
        </button>
      )}

      {helpOpen && (
        <div
          ref={helpPanelRef}
          onMouseEnter={openHelp}
          onMouseLeave={scheduleCloseHelp}
          className="absolute right-4 top-[52px] z-40 w-[272px] max-h-[calc(100vh-108px)] overflow-y-auto rounded-xl border border-border/70 bg-elevated/85 backdrop-blur-xl shadow-2xl p-3"
        >
          <div className="flex items-center justify-between px-1 pb-1">
            <div className="text-[11px] font-medium text-muted uppercase tracking-wider select-none">
              {t('常用快捷键')}
            </div>
            <button
              onClick={() => setHelpOpen(false)}
              className="flex h-6 w-6 items-center justify-center rounded text-muted transition-colors hover:bg-base hover:text-primary"
              title={t('关闭')}
              aria-label={t('关闭')}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          {SHORTCUT_GROUPS.map(group => (
            <section key={group.title} className="pt-2">
              <h3 className="px-1 pb-1 text-[11px] text-muted/80 select-none">{group.title}</h3>
              {group.items.map(item => (
                <div
                  key={item.label}
                  className="flex items-center justify-between gap-3 h-7 px-1 text-[12px] text-primary"
                >
                  <span className="truncate">{item.label}</span>
                  <span className="flex items-center gap-1 shrink-0">
                    {item.keys.map(k => (
                      <kbd
                        key={k}
                        className="inline-flex items-center justify-center h-5 min-w-5 px-1 rounded border border-border bg-base text-[11px] font-medium text-muted"
                      >
                        {k}
                      </kbd>
                    ))}
                  </span>
                </div>
              ))}
            </section>
          ))}
        </div>
      )}
    </header>
  );
}
