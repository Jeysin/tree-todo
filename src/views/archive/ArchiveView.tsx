/**
 * 归档箱（v2.2）：归档只是「暂时不关注」，文档仍可打开编辑、继续计入总览统计。
 * 列表按归档时间倒序 + 本地日期分组；目录条目可展开查看子树，子文档点击即可打开。
 */
import { useEffect, useMemo, useState } from 'react';
import {
  Archive,
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  FolderOpen,
  Loader2,
  RotateCcw,
} from 'lucide-react';

import { useT } from '../../i18n';
import type { ArchiveItem } from '../../ipc/types';
import { formatArchiveClock, groupArchiveByDay } from '../../lib/archive';
import { buildDocTree, type DocTreeNode } from '../../lib/docTree';
import { useTodoStore } from '../../stores/todoStore';

export function ArchiveView() {
  const t = useT();
  const archive = useTodoStore(s => s.archive);
  const archiveLoaded = useTodoStore(s => s.archiveLoaded);
  const archiveError = useTodoStore(s => s.archiveError);
  const loadArchive = useTodoStore(s => s.loadArchive);
  const restoreArchive = useTodoStore(s => s.restoreArchive);
  const openArchivedDocument = useTodoStore(s => s.openArchivedDocument);
  const currentDocId = useTodoStore(s => s.currentDocId);
  const setViewMode = useTodoStore(s => s.setViewMode);
  const lastDocView = useTodoStore(s => s.lastDocView);

  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    void loadArchive();
  }, [loadArchive]);

  const groups = groupArchiveByDay(archive);

  const toggle = (id: string) => {
    setExpanded(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const openDoc = (id: string) => {
    void openArchivedDocument(id);
  };
  const restore = (id: string) => {
    void restoreArchive(id);
  };

  return (
    <div className="absolute inset-0 overflow-y-auto">
      <div className="max-w-3xl mx-auto py-6 px-4">
        <header className="flex items-start justify-between gap-3 mb-5">
          <div>
            <h1 className="text-lg font-semibold text-primary">{t('归档箱')}</h1>
            <p className="text-xs text-muted mt-1">
              {t('共 {n} 项 · 按归档时间倒序 · 可打开编辑，继续计入总览统计', { n: archive.length })}
            </p>
          </div>
          <button
            onClick={() => setViewMode(lastDocView)}
            className="flex items-center gap-1.5 px-3 h-8 rounded-lg border border-border text-[13px] text-primary hover:bg-base transition-colors shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            {t('返回')}
          </button>
        </header>

        {!archiveLoaded ? (
          <div className="py-20 flex items-center justify-center gap-2 text-sm text-muted">
            <Loader2 className="w-4 h-4 animate-spin" />
            {t('加载中…')}
          </div>
        ) : archiveError ? (
          <div className="py-20 text-center">
            <p className="text-sm text-muted">{archiveError}</p>
            <button
              onClick={() => void loadArchive()}
              className="mt-3 px-3 h-8 rounded-lg border border-border text-[13px] text-primary hover:bg-base transition-colors"
            >
              {t('重试')}
            </button>
          </div>
        ) : groups.length === 0 ? (
          <div className="py-20 text-center">
            <Archive className="w-10 h-10 mx-auto text-muted/40 mb-3" />
            <p className="text-sm text-muted">{t('还没有归档的内容')}</p>
            <p className="mt-2 text-xs text-muted/70">
              {t('在左侧边栏右键文档或目录，选择「归档」即可移入这里')}
            </p>
          </div>
        ) : (
          <div className="relative pl-5">
            <span className="pointer-events-none absolute left-[5px] top-2 bottom-2 w-px bg-border" />
            {groups.map(group => (
              <section key={group.key} className="relative mb-6 last:mb-0">
                <span className="absolute -left-5 top-1.5 w-2 h-2 rounded-full bg-accent/70 ring-4 ring-base" />
                <h2 className="mb-2 flex items-center gap-1 text-[12px] font-medium text-muted">
                  {group.label}
                  <span className="text-muted/60">· {t('{n} 项', { n: group.items.length })}</span>
                </h2>
                <ul className="flex flex-col gap-2">
                  {group.items.map(item =>
                    item.kind === 'folder' ? (
                      <FolderArchiveRow
                        key={`f:${item.id}`}
                        item={item}
                        expanded={expanded.has(item.id)}
                        expandedIds={expanded}
                        onToggle={toggle}
                        onOpen={openDoc}
                        onRestore={restore}
                      />
                    ) : (
                      <DocArchiveRow
                        key={`d:${item.id}`}
                        item={item}
                        current={currentDocId === item.id}
                        onOpen={openDoc}
                        onRestore={restore}
                      />
                    ),
                  )}
                </ul>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function RestoreButton({ title, onClick }: { title: string; onClick: () => void }) {
  const t = useT();
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-label={title}
      className="shrink-0 inline-flex items-center gap-1 h-7 px-2.5 rounded-md border border-border text-xs text-primary hover:bg-base transition-colors"
    >
      <RotateCcw className="w-3 h-3" />
      <span className="hidden sm:inline">{t('恢复')}</span>
    </button>
  );
}

function DocArchiveRow({
  item,
  current,
  onOpen,
  onRestore,
}: {
  item: ArchiveItem;
  current: boolean;
  onOpen: (id: string) => void;
  onRestore: (id: string) => void;
}) {
  const t = useT();
  return (
    <li className="group flex items-center gap-3 rounded-xl border border-border bg-surface px-4 py-3 transition-colors hover:border-accent/30">
      <button
        type="button"
        onClick={() => onOpen(item.id)}
        title={t('点击打开并编辑（仍保持归档状态）')}
        className="flex min-w-0 flex-1 items-center gap-3 text-left"
      >
        <FileText className="w-4 h-4 shrink-0 text-muted" />
        <span className="flex min-w-0 flex-col">
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate text-sm text-primary transition-colors group-hover:text-accent">
              {item.name || t('未命名文档')}
            </span>
            {current && (
              <span className="shrink-0 text-[10.5px] text-accent">{t('正在查看')}</span>
            )}
          </span>
          <span className="mt-0.5 text-xs text-muted/70">
            {t('归档于 {time}', { time: formatArchiveClock(item.archivedAt) })}
          </span>
        </span>
      </button>
      <RestoreButton title={t('恢复文档到侧栏')} onClick={() => onRestore(item.id)} />
    </li>
  );
}

function FolderArchiveRow({
  item,
  expanded,
  expandedIds,
  onToggle,
  onOpen,
  onRestore,
}: {
  item: ArchiveItem;
  expanded: boolean;
  expandedIds: Set<string>;
  onToggle: (id: string) => void;
  onOpen: (id: string) => void;
  onRestore: (id: string) => void;
}) {
  const t = useT();
  const tree = useMemo(
    () => buildDocTree(item.documents ?? [], item.folders ?? []),
    [item],
  );
  const root = tree.find(node => node.kind === 'folder' && node.id === item.id);
  const children = root?.kind === 'folder' ? root.children : tree;

  const meta = [
    t('归档于 {time}', { time: formatArchiveClock(item.archivedAt) }),
    item.documentCount > 0 ? t('{n} 个文档', { n: item.documentCount }) : '',
    item.folderCount > 0 ? t('{n} 个子目录', { n: item.folderCount }) : '',
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <li className="rounded-xl border border-border bg-surface transition-colors hover:border-accent/30">
      <div className="flex items-center gap-3 px-4 py-3">
        <button
          type="button"
          onClick={() => onToggle(item.id)}
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
        >
          {expanded ? (
            <ChevronDown className="w-3.5 h-3.5 shrink-0 text-muted" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 shrink-0 text-muted" />
          )}
          {expanded ? (
            <FolderOpen className="w-4 h-4 shrink-0 text-accent/80" />
          ) : (
            <Folder className="w-4 h-4 shrink-0 text-accent/80" />
          )}
          <span className="flex min-w-0 flex-col">
            <span className="truncate text-sm text-primary">
              {item.name || t('未命名目录')}
            </span>
            <span className="mt-0.5 text-xs text-muted/70">{meta}</span>
          </span>
        </button>
        <RestoreButton
          title={t('恢复目录（含其中的文档）')}
          onClick={() => onRestore(item.id)}
        />
      </div>
      {expanded && children.length > 0 && (
        <div className="max-h-72 overflow-y-auto border-t border-border/60 py-1">
          <ArchiveTree
            nodes={children}
            depth={0}
            expandedIds={expandedIds}
            onToggle={onToggle}
            onOpen={onOpen}
          />
        </div>
      )}
    </li>
  );
}

function ArchiveTree({
  nodes,
  depth,
  expandedIds,
  onToggle,
  onOpen,
}: {
  nodes: DocTreeNode[];
  depth: number;
  expandedIds: Set<string>;
  onToggle: (id: string) => void;
  onOpen: (id: string) => void;
}) {
  const t = useT();
  return (
    <ul className="flex flex-col">
      {nodes.map(node => {
        if (node.kind === 'folder') {
          const open = expandedIds.has(node.id);
          return (
            <li key={`f:${node.id}`}>
              <button
                type="button"
                onClick={() => onToggle(node.id)}
                aria-expanded={open}
                style={{ paddingLeft: 12 + depth * 14 }}
                className="flex w-full items-center gap-1.5 h-7 pr-2 text-left text-[12.5px] text-muted transition-colors hover:text-primary"
              >
                {open ? (
                  <ChevronDown className="w-3 h-3 shrink-0" />
                ) : (
                  <ChevronRight className="w-3 h-3 shrink-0" />
                )}
                {open ? (
                  <FolderOpen className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <Folder className="w-3.5 h-3.5 shrink-0" />
                )}
                <span className="truncate">{node.name || t('未命名目录')}</span>
              </button>
              {open && (
                <ArchiveTree
                  nodes={node.children}
                  depth={depth + 1}
                  expandedIds={expandedIds}
                  onToggle={onToggle}
                  onOpen={onOpen}
                />
              )}
            </li>
          );
        }
        return (
          <li key={`d:${node.id}`}>
            <button
              type="button"
              onClick={() => onOpen(node.id)}
              title={t('点击打开并编辑（仍保持归档状态）')}
              style={{ paddingLeft: 12 + depth * 14 + 18 }}
              className="flex w-full items-center gap-1.5 h-7 pr-2 text-left text-[12.5px] text-primary/85 transition-colors hover:text-accent"
            >
              <FileText className="w-3.5 h-3.5 shrink-0 text-muted" />
              <span className="truncate">{node.name || t('未命名文档')}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
