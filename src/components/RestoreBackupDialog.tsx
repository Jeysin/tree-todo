/**
 * 从 WebDAV 恢复（docs/14 §6.4）：远程列表 → 二次确认 → 下载校验 → 重启换装。
 * 恢复只能由用户手动触发；本组件不提供任何自动恢复入口。
 */
import { useEffect, useState } from 'react';
import { AlertTriangle, Loader2, RefreshCw, X } from 'lucide-react';

import { locale, localizedError, useT } from '../i18n';
import { updaterIpc } from '../ipc/update';
import type { BackupItems, RemoteBackup } from '../ipc/types';
import { useBackupStore } from '../stores/backupStore';
import { useTodoStore } from '../stores/todoStore';

interface Props {
  open: boolean;
  onClose: () => void;
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatTime(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(locale(), {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function itemLabels(items: BackupItems, t: (zh: string) => string): string {
  const out: string[] = [];
  if (items.documents) out.push(t('文档与目录'));
  if (items.trash) out.push(t('回收站'));
  if (items.settings) out.push(t('应用设置'));
  if (items.mcpCredentials) out.push(t('MCP 凭据'));
  return out.join('、');
}

export function RestoreBackupDialog({ open, onClose }: Props) {
  const t = useT();
  const showToast = useTodoStore(s => s.showToast);
  const listRemote = useBackupStore(s => s.listRemote);
  const stageRestore = useBackupStore(s => s.stageRestore);

  const [list, setList] = useState<RemoteBackup[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [phase, setPhase] = useState<'list' | 'confirm' | 'running'>('list');
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await listRemote();
      setList(next);
    } catch (e) {
      setError(localizedError(e, t('读取远程备份列表失败')));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setPhase('list');
    setSelected(null);
    setList(null);
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open || phase === 'running') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (phase === 'confirm') setPhase('list');
        else onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, phase, onClose]);

  if (!open) return null;

  const chosen = list?.find(x => x.fileName === selected) ?? null;

  const startRestore = async () => {
    if (!chosen) return;
    setPhase('running');
    setError(null);
    try {
      const staged = await stageRestore(chosen.fileName);
      showToast(
        t('恢复包已准备好（{items}），应用即将重启…', {
          items: itemLabels(staged.items, t),
        }),
      );
      onClose();
      await updaterIpc.relaunch();
    } catch (e) {
      setError(localizedError(e, t('恢复失败')));
      setPhase('confirm');
    }
  };

  const overlay = 'fixed inset-0 z-[60] flex items-center justify-center bg-black/45';

  if (phase === 'confirm' && chosen) {
    return (
      <div className={overlay} role="dialog" aria-modal="true">
        <div className="w-[420px] overflow-hidden rounded-xl border border-border bg-elevated shadow-2xl">
          <header className="flex items-center gap-2 border-b border-border px-4 py-3">
            <AlertTriangle className="h-4 w-4 text-warning" />
            <h2 className="text-[13px] font-medium text-primary">{t('确认覆盖本机数据？')}</h2>
          </header>
          <div className="space-y-2 px-4 py-4 text-[12px] leading-5 text-muted">
            <p>
              {t('将使用 {file}（{time}）恢复。恢复范围以备份包内实际包含的数据项为准：', {
                file: chosen.fileName,
                time: formatTime(chosen.modifiedAt),
              })}
            </p>
            <p className="rounded-md border border-border bg-base px-2.5 py-1.5 text-primary">
              {t('文档与目录、回收站、应用设置、MCP 凭据')}
            </p>
            <p className="text-warning">
              {t('本机对应数据会被覆盖；换装前会自动保留一份本机安全快照。')}
            </p>
            {error && <p className="text-red-500">{error}</p>}
          </div>
          <footer className="flex items-center justify-end gap-2 border-t border-border px-4 py-3">
            <button
              onClick={() => setPhase('list')}
              className="h-8 rounded-lg border border-border px-3 text-xs text-muted hover:text-primary"
            >
              {t('取消')}
            </button>
            <button
              onClick={() => void startRestore()}
              className="h-8 rounded-lg bg-accent px-3 text-xs font-medium text-white hover:opacity-90"
            >
              {t('确认覆盖并重启')}
            </button>
          </footer>
        </div>
      </div>
    );
  }

  return (
    <div className={overlay} role="dialog" aria-modal="true">
      <div className="w-[520px] overflow-hidden rounded-xl border border-border bg-elevated shadow-2xl">
        <header className="flex items-center justify-between border-b border-border px-4 py-3">
          <h2 className="text-[13px] font-medium text-primary">{t('从 WebDAV 恢复')}</h2>
          <button
            onClick={onClose}
            disabled={phase === 'running'}
            className="flex h-7 w-7 items-center justify-center rounded-md text-muted transition-colors hover:bg-base hover:text-primary disabled:opacity-40"
            title={t('关闭')}
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="space-y-3 px-4 py-4">
          <p className="rounded-md border border-warning/30 bg-warning/10 px-2.5 py-1.5 text-[11px] leading-4 text-warning">
            {t('恢复会覆盖本机所选数据项；未包含在备份中的项保持本机现状。换装前会自动保留本机安全快照。')}
          </p>

          <div className="flex items-center justify-between">
            <span className="text-[11px] text-muted">{t('远程备份')}</span>
            <button
              onClick={() => void load()}
              disabled={loading || phase === 'running'}
              className="inline-flex h-6 items-center gap-1 rounded border border-border px-2 text-[11px] text-muted hover:text-primary disabled:opacity-40"
            >
              <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} /> {t('刷新')}
            </button>
          </div>

          <div className="max-h-[260px] overflow-y-auto rounded-lg border border-border bg-base">
            {loading && (
              <div className="flex items-center gap-2 px-3 py-6 text-xs text-muted">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> {t('读取远程备份…')}
              </div>
            )}
            {!loading && list && list.length === 0 && (
              <div className="px-3 py-6 text-center text-xs text-muted">
                {t('远程目录还没有备份')}
              </div>
            )}
            {!loading &&
              list?.map(item => (
                <label
                  key={item.fileName}
                  className={[
                    'flex cursor-pointer items-center gap-2.5 border-b border-border/60 px-3 py-2.5 text-xs last:border-b-0',
                    selected === item.fileName ? 'bg-accent/10' : 'hover:bg-elevated',
                  ].join(' ')}
                >
                  <input
                    type="radio"
                    name="remote-backup"
                    checked={selected === item.fileName}
                    onChange={() => setSelected(item.fileName)}
                    disabled={phase === 'running'}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-mono text-[11.5px] text-primary">
                      {item.fileName}
                    </span>
                    <span className="mt-0.5 block text-[10.5px] text-muted/70">
                      {formatTime(item.modifiedAt)} · {formatSize(item.sizeBytes)} ·{' '}
                      {item.trigger === 'auto'
                        ? t('自动')
                        : item.trigger === 'manual'
                          ? t('手动')
                          : t('其他')}
                    </span>
                  </span>
                </label>
              ))}
          </div>

          {error && <p className="text-[12px] text-red-500">{error}</p>}

          {phase === 'running' && (
            <div className="flex items-center gap-2 rounded-md border border-border bg-base px-2.5 py-2 text-[11px] text-muted">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              {t('正在下载并校验备份包…完成后应用将自动重启')}
            </div>
          )}
        </div>

        <footer className="flex items-center justify-end gap-2 border-t border-border px-4 py-3">
          <button
            onClick={onClose}
            disabled={phase === 'running'}
            className="h-8 rounded-lg border border-border px-3 text-xs text-muted hover:text-primary disabled:opacity-40"
          >
            {t('取消')}
          </button>
          <button
            onClick={() => setPhase('confirm')}
            disabled={!chosen || phase === 'running'}
            className="h-8 rounded-lg bg-accent px-3 text-xs font-medium text-white hover:opacity-90 disabled:opacity-40"
          >
            {t('恢复并重启')}
          </button>
        </footer>
      </div>
    </div>
  );
}
