import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  CloudUpload,
  FolderCog,
  Hand,
  Keyboard,
  Languages,
  MessageSquareText,
  Plug,
  RefreshCw,
  Sun,
  Trash2,
} from 'lucide-react';

import { RestoreBackupDialog } from '../../components/RestoreBackupDialog';
import { locale, localizedError, setLang, useLang, useT } from '../../i18n';
import { ipc } from '../../ipc';
import type { BackupConfigInput, BackupItems, McpConfig } from '../../ipc/types';
import { useBackupStore } from '../../stores/backupStore';
import { useTodoStore } from '../../stores/todoStore';
import { useRunStore } from '../../stores/runStore';

/** 约束文本上限（与 Rust `MAX_PROMPT_CONSTRAINTS_CHARS` 保持一致）。 */
const MAX_CONSTRAINTS_CHARS = 2000;

const THEME_KEYS = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
] as const;

/** 触控板平移方向（docs/03 §2.3）：默认自然（Mac 风）。 */
const PAN_MODE_KEYS = [
  { value: 'natural', label: '自然（Mac 风）' },
  { value: 'system', label: '跟随系统' },
] as const;

/** 一键复制 MCP 配置的目标（docs/06 v2 §4.4）。 */
const MCP_TARGETS = [
  { id: 'trae', label: 'Trae / Cursor', agentName: 'Trae' },
  { id: 'claude', label: 'Claude Code', agentName: 'Claude Code' },
  { id: 'codex', label: 'Codex', agentName: 'Codex' },
  { id: 'generic', label: '通用 JSON', agentName: null },
] as const;

/** 备份设置草稿（docs/14 §6.3）；数字字段保留字符串，失焦 / 保存时再校验。 */
interface BackupDraft {
  enabled: boolean;
  url: string;
  username: string;
  password: string;
  remoteDir: string;
  intervalMinutes: string;
  retention: string;
  items: BackupItems;
}

const EMPTY_BACKUP_DRAFT: BackupDraft = {
  enabled: false,
  url: '',
  username: '',
  password: '',
  remoteDir: 'tree-todo/backup',
  intervalMinutes: '30',
  retention: '48',
  items: { documents: true, trash: true, settings: true, mcpCredentials: false },
};

function formatBackupTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(locale(), {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function mcpSnippet(config: McpConfig, agentName: string | null): string {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${config.token}`,
  };
  if (agentName) headers['X-Tree-Todo-Agent'] = agentName;
  return JSON.stringify(
    {
      mcpServers: {
        'tree-todo': {
          url: config.url ?? 'http://127.0.0.1:39401/mcp',
          headers,
        },
      },
    },
    null,
    2,
  );
}

export function SettingsView() {
  const t = useT();
  const lang = useLang();
  const theme = useTodoStore(s => s.theme);
  const setTheme = useTodoStore(s => s.setTheme);
  const panMode = useTodoStore(s => s.panMode);
  const setPanMode = useTodoStore(s => s.setPanMode);
  const invertPanX = useTodoStore(s => s.invertPanX);
  const setInvertPanX = useTodoStore(s => s.setInvertPanX);
  const invertPanY = useTodoStore(s => s.invertPanY);
  const setInvertPanY = useTodoStore(s => s.setInvertPanY);
  const showToast = useTodoStore(s => s.showToast);
  const previousViewMode = useTodoStore(s => s.previousViewMode);
  const setViewMode = useTodoStore(s => s.setViewMode);
  const [purging, setPurging] = useState(false);
  const [mcp, setMcp] = useState<McpConfig | null>(null);
  const [savingMcp, setSavingMcp] = useState(false);
  const [target, setTarget] = useState<(typeof MCP_TARGETS)[number]['id']>('trae');
  /** 回收站保留天数（null = 还没加载完）。 */
  const [retention, setRetention] = useState<number | null>(null);
  const [retentionDraft, setRetentionDraft] = useState('30');
  const [savingRetention, setSavingRetention] = useState(false);
  /** Prompt 约束段：已保存值 / 编辑中的草稿 / 内置默认（均由 Rust 提供）。 */
  const [constraints, setConstraints] = useState('');
  const [constraintsDraft, setConstraintsDraft] = useState('');
  const [defaultConstraints, setDefaultConstraints] = useState('');
  const [savingConstraints, setSavingConstraints] = useState(false);

  // ── WebDAV 备份（docs/14）──
  const backupConfig = useBackupStore(s => s.config);
  const backupStatus = useBackupStore(s => s.status);
  const backupSaving = useBackupStore(s => s.saving);
  const backupTesting = useBackupStore(s => s.testing);
  const backupRunning = useBackupStore(s => s.backingUp);
  const backupRestoring = useBackupStore(s => s.restoring);
  const [backup, setBackup] = useState<BackupDraft>(EMPTY_BACKUP_DRAFT);
  const [restoreOpen, setRestoreOpen] = useState(false);
  const backupInitialized = useRef(false);

  useEffect(() => {
    if (!backupConfig || backupInitialized.current) return;
    backupInitialized.current = true;
    setBackup({
      enabled: backupConfig.enabled,
      url: backupConfig.url,
      username: backupConfig.username,
      password: '',
      remoteDir: backupConfig.remoteDir,
      intervalMinutes: String(backupConfig.intervalMinutes),
      retention: String(backupConfig.retention),
      items: { ...backupConfig.items },
    });
  }, [backupConfig]);

  const loadMcp = async () => {
    try {
      setMcp(await ipc.getMcpConfig());
    } catch (e) {
      showToast(localizedError(e, t('读取 MCP 配置失败')));
    }
  };

  const loadSettings = async () => {
    try {
      const s = await ipc.getSettings();
      setRetention(s.trashRetentionDays);
      setRetentionDraft(String(s.trashRetentionDays));
      setConstraints(s.promptConstraints);
      setConstraintsDraft(s.promptConstraints);
      setDefaultConstraints(s.defaultPromptConstraints);
    } catch (e) {
      showToast(localizedError(e, t('读取设置失败')));
    }
  };

  useEffect(() => {
    if (!mcp) void loadMcp();
    void loadSettings();
    void useBackupStore.getState().load().catch(e => {
      showToast(localizedError(e, t('读取备份配置失败')));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const saveRetention = async () => {
    if (retention === null) return;
    const raw = retentionDraft.trim();
    const days = Number(raw);
    if (raw === '' || !Number.isFinite(days) || days < 0 || days > 3650) {
      showToast(t('保留天数需在 0–3650 之间（0 表示不自动清理）'));
      setRetentionDraft(String(retention));
      return;
    }
    const next = Math.round(days);
    setRetentionDraft(String(next));
    if (next === retention) return;
    setSavingRetention(true);
    try {
      const s = await ipc.setTrashRetentionDays(next);
      setRetention(s.trashRetentionDays);
      showToast(
        next === 0
          ? t('已关闭回收站自动清理')
          : t('回收站将自动清理删除超过 {n} 天的内容', { n: next }),
      );
      await useTodoStore.getState().loadTrash();
    } catch (e) {
      showToast(localizedError(e, t('保存失败')));
      setRetentionDraft(String(retention));
    } finally {
      setSavingRetention(false);
    }
  };

  const snippet = useMemo(() => {
    if (!mcp) return '';
    const targetInfo = MCP_TARGETS.find(x => x.id === target);
    return mcpSnippet(mcp, targetInfo?.agentName ?? null);
  }, [mcp, target]);

  const constraintChars = Array.from(constraintsDraft).length;
  const constraintsDirty = constraintsDraft !== constraints;

  const saveConstraints = async (text: string, okText?: string) => {
    if (Array.from(text).length > MAX_CONSTRAINTS_CHARS) {
      showToast(t('约束最多 {n} 个字符', { n: MAX_CONSTRAINTS_CHARS }));
      return;
    }
    setSavingConstraints(true);
    try {
      const s = await ipc.setPromptConstraints(text);
      // 以 Rust 规整后的文本为准（空行会被去掉、空文本回落默认），不留第二份真相。
      setConstraints(s.promptConstraints);
      setConstraintsDraft(s.promptConstraints);
      setDefaultConstraints(s.defaultPromptConstraints);
      showToast(
        okText ??
          (text.trim() === '' ? t('已恢复默认约束') : t('约束已保存，下次复制 Prompt 生效')),
      );
    } catch (e) {
      showToast(localizedError(e, t('保存失败')));
    } finally {
      setSavingConstraints(false);
    }
  };

  const restoreConstraints = () => {
    setConstraintsDraft(defaultConstraints);
    void saveConstraints(defaultConstraints, t('已恢复默认约束'));
  };

  const copySnippet = async () => {
    try {
      await ipc.copyText(snippet);
      showToast(t('MCP 配置已复制，粘贴到 Agent 的 MCP 设置里即可'));
    } catch (e) {
      showToast(localizedError(e, t('复制失败')));
    }
  };

  const resetToken = async () => {
    try {
      const next = await ipc.resetMcpToken();
      setMcp(next);
      showToast(t('token 已重置；已配置的 Agent 需要更新配置'));
    } catch (e) {
      showToast(localizedError(e, t('重置失败')));
    }
  };

  /** MCP 开关：关闭会立即停止本地监听并释放端口；开启时重新绑定。 */
  const toggleMcp = async (enabled: boolean) => {
    if (savingMcp) return;
    setSavingMcp(true);
    try {
      const next = await ipc.setMcpEnabled(enabled);
      setMcp(next);
      showToast(enabled ? t('MCP 服务已开启') : t('MCP 服务已关闭'));
    } catch (e) {
      showToast(localizedError(e, t('保存失败')));
      await loadMcp();
    } finally {
      setSavingMcp(false);
    }
  };

  const purge = async (beforeDays: number) => {
    setPurging(true);
    try {
      const n = await ipc.purgeRuns(beforeDays);
      showToast(n > 0 ? t('已清理 {n} 条运行记录', { n }) : t('没有可清理的记录'));
      await useRunStore.getState().loadRuns();
    } catch (e) {
      showToast(localizedError(e, t('清理失败')));
    } finally {
      setPurging(false);
    }
  };

  // ── WebDAV 备份操作 ──
  const buildBackupInput = (override?: Partial<BackupConfigInput>): BackupConfigInput | null => {
    const interval = Number(backup.intervalMinutes);
    if (!Number.isFinite(interval) || interval < 1 || interval > 1440) {
      showToast(t('备份间隔需在 1–1440 分钟之间'));
      return null;
    }
    const retention = Number(backup.retention);
    if (!Number.isFinite(retention) || retention < 1 || retention > 200) {
      showToast(t('保留份数需在 1–200 之间'));
      return null;
    }
    const items = override?.items ?? backup.items;
    if (!(items.documents || items.trash || items.settings || items.mcpCredentials)) {
      showToast(t('至少选择一项备份内容'));
      return null;
    }
    const password = backup.password.trim();
    return {
      enabled: override?.enabled ?? backup.enabled,
      url: override?.url ?? backup.url,
      username: override?.username ?? backup.username,
      password: password.length > 0 ? password : undefined,
      remoteDir: override?.remoteDir ?? backup.remoteDir,
      intervalMinutes: Math.round(interval),
      retention: Math.round(retention),
      items,
    };
  };

  const syncDraft = (config: NonNullable<typeof backupConfig>) => {
    setBackup({
      enabled: config.enabled,
      url: config.url,
      username: config.username,
      password: '',
      remoteDir: config.remoteDir,
      intervalMinutes: String(config.intervalMinutes),
      retention: String(config.retention),
      items: { ...config.items },
    });
  };

  const saveBackupDraft = async (
    override?: Partial<BackupConfigInput>,
    silent = false,
  ): Promise<boolean> => {
    const input = buildBackupInput(override);
    if (!input) return false;
    try {
      const view = await useBackupStore.getState().save(input);
      syncDraft(view);
      if (!silent) showToast(t('备份配置已保存'));
      return true;
    } catch (e) {
      showToast(localizedError(e, t('保存备份配置失败')));
      return false;
    }
  };

  const toggleBackup = async (enabled: boolean) => {
    if (backupSaving) return;
    await saveBackupDraft({ enabled });
  };

  const testBackup = async () => {
    const input = buildBackupInput();
    if (!input) return;
    try {
      const result = await useBackupStore.getState().test(input);
      showToast(
        t('连接正常（{ms} ms），远程目录：{dir}', {
          ms: result.latencyMs,
          dir: result.remoteDir,
        }),
      );
    } catch (e) {
      showToast(localizedError(e, t('连接测试失败')));
    }
  };

  const backupNow = async () => {
    if (!(await saveBackupDraft(undefined, true))) return;
    try {
      const result = await useBackupStore.getState().backupNow();
      showToast(
        t('备份成功：{file}（{size}）', {
          file: result.fileName,
          size: formatBytes(result.sizeBytes),
        }),
      );
    } catch (e) {
      showToast(localizedError(e, t('备份失败')));
    }
  };

  const openRestore = async () => {
    if (!backup.url.trim()) {
      showToast(t('请先填写 WebDAV 地址'));
      return;
    }
    if (!(await saveBackupDraft(undefined, true))) return;
    setRestoreOpen(true);
  };

  const mcpStatus = (() => {
    if (!mcp) return { dot: 'bg-muted', text: t('加载中…') };
    if (!mcp.enabled) return { dot: 'bg-muted', text: t('服务已关闭') };
    return mcp.running
      ? { dot: 'bg-success', text: t('服务运行中 · {url}', { url: mcp.url ?? '' }) }
      : { dot: 'bg-red-500', text: t('服务未启动（端口被占用）') };
  })();

  return (
    <div className="absolute inset-0 overflow-y-auto">
      <div className="max-w-2xl mx-auto px-8 py-8 space-y-8">
        <header className="flex items-start justify-between gap-3">
          <div>
            <h1 className="text-lg font-medium text-primary">{t('设置')}</h1>
            <p className="text-xs text-muted mt-1">
              {t('外观、手势、语言、Prompt 约束、MCP 集成、数据备份与数据维护。')}
            </p>
          </div>
          <button
            onClick={() => setViewMode(previousViewMode)}
            className="flex items-center gap-1.5 px-3 h-8 rounded-lg border border-border text-[13px] text-primary hover:bg-base transition-colors shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            {t('返回')}
          </button>
        </header>

        <section>
          <h2 className="text-[11px] font-medium text-muted uppercase tracking-wider mb-2 flex items-center gap-1.5">
            <Sun className="w-3.5 h-3.5" /> {t('外观')}
          </h2>
          <div className="rounded-lg border border-border bg-surface p-3 flex gap-2">
            {THEME_KEYS.map(item => (
              <button
                key={item.value}
                onClick={() => setTheme(item.value)}
                className={[
                  'h-8 px-3 rounded-md text-xs border transition-colors',
                  theme === item.value
                    ? 'border-accent bg-accent/10 text-accent'
                    : 'border-border text-muted hover:text-primary',
                ].join(' ')}
              >
                {t(item.label)}
              </button>
            ))}
          </div>
        </section>

        <section>
          <h2 className="text-[11px] font-medium text-muted uppercase tracking-wider mb-2 flex items-center gap-1.5">
            <Hand className="w-3.5 h-3.5" /> {t('手势')}
          </h2>
          <div className="rounded-lg border border-border bg-surface p-3 space-y-3">
            <div className="space-y-1">
              <div className="text-xs text-primary">{t('触控板平移方向')}</div>
              <div className="flex gap-2">
                {PAN_MODE_KEYS.map(item => (
                  <button
                    key={item.value}
                    onClick={() => setPanMode(item.value)}
                    className={[
                      'h-8 px-3 rounded-md text-xs border transition-colors',
                      panMode === item.value
                        ? 'border-accent bg-accent/10 text-accent'
                        : 'border-border text-muted hover:text-primary',
                    ].join(' ')}
                  >
                    {t(item.label)}
                  </button>
                ))}
              </div>
            </div>
            <p className="text-[11px] text-muted/70 leading-4">
              {t('自然：双指往哪边移动，画布就往哪边（Mac 风），会按系统滚动方向自动校正；「跟随系统」则沿用系统滚动的默认方向。')}
            </p>
            <div className="space-y-2 pt-2 border-t border-border/60">
              <div className="flex items-center gap-3">
                <div className="min-w-0 flex-1 text-xs text-primary">{t('水平方向反向')}</div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={invertPanX}
                  aria-label={t('水平方向反向')}
                  onClick={() => setInvertPanX(!invertPanX)}
                  className={[
                    'relative w-9 h-5 rounded-full transition-colors shrink-0',
                    invertPanX ? 'bg-accent' : 'bg-border',
                  ].join(' ')}
                >
                  <span
                    className={[
                      'absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform',
                      invertPanX ? 'translate-x-4' : '',
                    ].join(' ')}
                  />
                </button>
              </div>
              <div className="flex items-center gap-3">
                <div className="min-w-0 flex-1 text-xs text-primary">{t('垂直方向反向')}</div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={invertPanY}
                  aria-label={t('垂直方向反向')}
                  onClick={() => setInvertPanY(!invertPanY)}
                  className={[
                    'relative w-9 h-5 rounded-full transition-colors shrink-0',
                    invertPanY ? 'bg-accent' : 'bg-border',
                  ].join(' ')}
                >
                  <span
                    className={[
                      'absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform',
                      invertPanY ? 'translate-x-4' : '',
                    ].join(' ')}
                  />
                </button>
              </div>
              <p className="text-[11px] text-muted/70 leading-4">
                {t('个别触控板驱动会把某个轴单独反向；按实际表现打开对应开关。')}
              </p>
            </div>
          </div>
        </section>

        <section>
          <h2 className="text-[11px] font-medium text-muted uppercase tracking-wider mb-2 flex items-center gap-1.5">
            <Languages className="w-3.5 h-3.5" /> {t('语言')}
          </h2>
          <div className="rounded-lg border border-border bg-surface p-3 space-y-2">
            <div className="flex gap-2">
              {(
                [
                  { value: 'zh', label: '中文' },
                  { value: 'en', label: 'English' },
                ] as const
              ).map(item => (
                <button
                  key={item.value}
                  onClick={() => setLang(item.value)}
                  className={[
                    'h-8 px-3 rounded-md text-xs border transition-colors',
                    lang === item.value
                      ? 'border-accent bg-accent/10 text-accent'
                      : 'border-border text-muted hover:text-primary',
                  ].join(' ')}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-muted/70 leading-4">
              {t('安装后默认按系统时区选择；可随时在这里切换。')}
            </p>
          </div>
        </section>

        <section>
          <h2 className="text-[11px] font-medium text-muted uppercase tracking-wider mb-2 flex items-center gap-1.5">
            <MessageSquareText className="w-3.5 h-3.5" /> Prompt
          </h2>
          <div className="rounded-lg border border-border bg-surface px-3 py-3 space-y-2.5">
            <div className="space-y-1">
              <div className="text-xs text-primary">{t('「约束」段')}</div>
              <p className="text-[11px] text-muted/70 leading-4">
                {t('复制 Prompt（纯文本 / 带回执）时附在末尾，两个变体共用。每行一条，复制时自动加上「- 」前缀；清空后保存等于恢复默认。')}
              </p>
            </div>
            <textarea
              value={constraintsDraft}
              onChange={e => setConstraintsDraft(e.target.value)}
              rows={4}
              spellCheck={false}
              placeholder={t('每行一条约束')}
              className="w-full resize-y rounded border border-border bg-base px-2.5 py-2 text-xs leading-5 font-mono text-primary outline-none focus:border-accent"
            />
            <div className="flex items-center gap-2">
              <button
                disabled={!constraintsDirty || savingConstraints}
                onClick={() => void saveConstraints(constraintsDraft)}
                className="h-7 px-2.5 rounded border border-border text-xs text-primary hover:bg-base disabled:opacity-40"
              >
                {savingConstraints ? t('保存中…') : t('保存约束')}
              </button>
              <button
                disabled={savingConstraints || constraints === defaultConstraints}
                onClick={restoreConstraints}
                className="h-7 px-2.5 rounded border border-border text-xs text-muted hover:text-primary disabled:opacity-40"
              >
                {t('恢复默认')}
              </button>
              <span
                className={[
                  'ml-auto text-[11px] tabular-nums',
                  constraintChars > MAX_CONSTRAINTS_CHARS ? 'text-red-500' : 'text-muted/70',
                ].join(' ')}
              >
                {constraintChars}/{MAX_CONSTRAINTS_CHARS}
              </span>
            </div>
          </div>
        </section>

        <section>
          <div className="flex items-center gap-2 mb-2">
            <h2 className="text-[11px] font-medium text-muted uppercase tracking-wider flex items-center gap-1.5">
              <Plug className="w-3.5 h-3.5" /> {t('MCP 集成')}
            </h2>
            <button
              onClick={() => void loadMcp()}
              className="ml-auto h-6 px-2 rounded border border-border text-[11px] text-muted hover:text-primary inline-flex items-center gap-1"
            >
              <RefreshCw className="w-3 h-3" /> {t('刷新')}
            </button>
          </div>
          <div className="rounded-lg border border-border bg-surface px-3 py-3 space-y-3">
            <div className="flex items-center gap-2">
              <div className="flex items-center gap-2 text-xs min-w-0">
                <span className={['w-1.5 h-1.5 rounded-full shrink-0', mcpStatus.dot].join(' ')} />
                <span className="text-primary truncate">{mcpStatus.text}</span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={mcp?.enabled ?? true}
                aria-label={t('启用 MCP 服务')}
                disabled={!mcp || savingMcp}
                onClick={() => void toggleMcp(!(mcp?.enabled ?? true))}
                className={[
                  'ml-auto relative w-9 h-5 rounded-full transition-colors shrink-0 disabled:opacity-40',
                  mcp?.enabled ? 'bg-accent' : 'bg-border',
                ].join(' ')}
              >
                <span
                  className={[
                    'absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform',
                    mcp?.enabled ? 'translate-x-4' : '',
                  ].join(' ')}
                />
              </button>
            </div>

            <div className="space-y-1">
              <div className="text-xs text-primary">{t('启用 MCP 服务')}</div>
              <p className="text-[11px] text-muted/70 leading-4">
                {t('默认开启；关闭后本地 MCP 服务会停止，Agent 无法回写执行状态。')}
              </p>
            </div>

            {mcp?.enabled ? (
              <>
                <div className="space-y-1.5">
                  <div className="text-xs text-muted">{t('三步接入：')}</div>
                  <ol className="text-xs text-muted/80 leading-5 list-decimal pl-5">
                    <li>{t('选目标 Agent，复制下方的 MCP 配置，粘贴进 Agent 的 MCP 设置')}</li>
                    <li>{t('在 tree-todo 里右键「复制 Prompt（带回执）」，粘贴给 Agent')}</li>
                    <li>{t('Agent 开始执行 / 完成时会自动回报，任务节点亮「执行中 / 待验收」')}</li>
                  </ol>
                </div>

                <div className="flex items-center gap-2">
                  <select
                    value={target}
                    onChange={e => setTarget(e.target.value as typeof target)}
                    className="h-7 px-2 rounded border border-border bg-base text-xs text-primary outline-none"
                  >
                    {MCP_TARGETS.map(item => (
                      <option key={item.id} value={item.id}>
                        {t(item.label)}
                      </option>
                    ))}
                  </select>
                  <button
                    onClick={() => void copySnippet()}
                    className="h-7 px-2.5 rounded border border-border text-xs text-primary hover:bg-base"
                  >
                    {t('复制 MCP 配置')}
                  </button>
                  <button
                    onClick={() => void resetToken()}
                    className="ml-auto h-7 px-2.5 rounded border border-border text-xs text-muted hover:text-red-500"
                  >
                    {t('重置 token')}
                  </button>
                </div>

                <pre className="rounded border border-border bg-base px-2.5 py-2 text-[11px] leading-5 text-muted overflow-x-auto font-mono">
                  {snippet || t('加载中…')}
                </pre>

                <p className="text-[11px] text-muted/70 leading-4">
                  {t('token 只在本机回写执行状态（待验收 / 计时），任务完成与否永远由你在 tree-todo 里验收。')}
                </p>
              </>
            ) : (
              <p className="text-[11px] text-muted/70 leading-4">
                {t('MCP 服务已关闭时，复制 Prompt（带回执）仍然可用，但 Agent 不会回写执行状态。')}
              </p>
            )}
          </div>
        </section>

        <section>
          <div className="flex items-center gap-2 mb-2">
            <h2 className="text-[11px] font-medium text-muted uppercase tracking-wider flex items-center gap-1.5">
              <CloudUpload className="w-3.5 h-3.5" /> {t('数据备份')}
            </h2>
            <button
              type="button"
              role="switch"
              aria-checked={backup.enabled}
              aria-label={t('启用自动备份')}
              disabled={backupSaving}
              onClick={() => void toggleBackup(!backup.enabled)}
              className={[
                'ml-auto relative w-9 h-5 rounded-full transition-colors shrink-0 disabled:opacity-40',
                backup.enabled ? 'bg-accent' : 'bg-border',
              ].join(' ')}
            >
              <span
                className={[
                  'absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform',
                  backup.enabled ? 'translate-x-4' : '',
                ].join(' ')}
              />
            </button>
          </div>
          <div className="rounded-lg border border-border bg-surface px-3 py-3 space-y-3">
            <div className="grid grid-cols-[92px_minmax(0,1fr)] items-center gap-2">
              <label className="text-xs text-muted">{t('WebDAV 地址')}</label>
              <input
                value={backup.url}
                onChange={e => setBackup(b => ({ ...b, url: e.target.value }))}
                placeholder="https://dav.example.com/dav/"
                spellCheck={false}
                className="h-7 w-full px-2 rounded border border-border bg-base text-xs text-primary outline-none focus:border-accent"
              />
              <label className="text-xs text-muted">{t('用户名 / 密码')}</label>
              <div className="flex gap-2">
                <input
                  value={backup.username}
                  onChange={e => setBackup(b => ({ ...b, username: e.target.value }))}
                  placeholder={t('用户名（可留空）')}
                  spellCheck={false}
                  className="h-7 w-1/2 px-2 rounded border border-border bg-base text-xs text-primary outline-none focus:border-accent"
                />
                <input
                  type="password"
                  value={backup.password}
                  onChange={e => setBackup(b => ({ ...b, password: e.target.value }))}
                  placeholder={
                    backupConfig?.hasPassword ? t('已保存，留空不修改') : t('密码')
                  }
                  className="h-7 w-1/2 px-2 rounded border border-border bg-base text-xs text-primary outline-none focus:border-accent"
                />
              </div>
              <label className="text-xs text-muted">{t('备份目录')}</label>
              <div className="space-y-1">
                <input
                  value={backup.remoteDir}
                  onChange={e => setBackup(b => ({ ...b, remoteDir: e.target.value }))}
                  placeholder="tree-todo/backup"
                  spellCheck={false}
                  className="h-7 w-full px-2 rounded border border-border bg-base text-xs text-primary outline-none focus:border-accent"
                />
                <p className="text-[11px] text-muted/70 leading-4">
                  {t('支持多级目录，如 tree-todo/backup；不存在时会自动逐级创建。')}
                </p>
              </div>
              <label className="text-xs text-muted">{t('备份间隔 / 保留')}</label>
              <div className="flex items-center gap-2 text-xs text-primary">
                <input
                  type="number"
                  min={1}
                  max={1440}
                  value={backup.intervalMinutes}
                  onChange={e => setBackup(b => ({ ...b, intervalMinutes: e.target.value }))}
                  className="h-7 w-16 px-2 rounded border border-border bg-base text-xs text-primary outline-none focus:border-accent"
                />
                <span>{t('分钟一次')}</span>
                <span className="ml-3 text-muted">{t('自动备份保留')}</span>
                <input
                  type="number"
                  min={1}
                  max={200}
                  value={backup.retention}
                  onChange={e => setBackup(b => ({ ...b, retention: e.target.value }))}
                  className="h-7 w-16 px-2 rounded border border-border bg-base text-xs text-primary outline-none focus:border-accent"
                />
                <span>{t('份')}</span>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-xs text-primary">{t('备份内容')}</div>
              {(
                [
                  {
                    key: 'documents' as const,
                    label: t('文档与目录（活动文档、目录结构、归档与排序）'),
                  },
                  { key: 'trash' as const, label: t('回收站（已删除的文档）') },
                  {
                    key: 'settings' as const,
                    label: t('应用设置（Prompt 约束、回收站保留天数、MCP 开关）'),
                  },
                  {
                    key: 'mcpCredentials' as const,
                    label: t('MCP 凭据（token；恢复后会覆盖本机 Agent 凭据）'),
                  },
                ]
              ).map(item => (
                <label key={item.key} className="flex items-start gap-2 text-xs text-muted">
                  <input
                    type="checkbox"
                    checked={backup.items[item.key]}
                    onChange={e =>
                      setBackup(b => ({
                        ...b,
                        items: { ...b.items, [item.key]: e.target.checked },
                      }))
                    }
                    className="mt-0.5"
                  />
                  <span className="leading-4">{item.label}</span>
                </label>
              ))}
              <p className="text-[11px] text-muted/70 leading-4">
                {t('热力图等派生数据不参与备份，恢复后会自动重建。')}
              </p>
            </div>

            {backup.url.trim().toLowerCase().startsWith('http://') && (
              <p className="rounded-md border border-warning/30 bg-warning/10 px-2.5 py-1.5 text-[11px] leading-4 text-warning">
                {t('当前使用 HTTP，备份数据将明文传输；建议改用 HTTPS。')}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted">
              <span
                className={[
                  'w-1.5 h-1.5 rounded-full',
                  backupStatus?.running
                    ? 'bg-accent animate-pulse'
                    : backupStatus?.lastError
                      ? 'bg-red-500'
                      : backup.enabled
                        ? 'bg-success'
                        : 'bg-muted',
                ].join(' ')}
              />
              <span>
                {backupStatus?.running
                  ? t('正在备份…')
                  : backupStatus?.restorePending
                    ? t('恢复包已就绪，重启后生效')
                    : backup.enabled
                      ? t('自动备份已开启')
                      : t('自动备份已关闭')}
              </span>
              <span>{t('最近备份：{time}', { time: formatBackupTime(backupStatus?.lastBackupAt ?? null) })}</span>
              {backup.enabled && (
                <span>
                  {t('下次约 {time}', {
                    time: formatBackupTime(backupStatus?.nextBackupAt ?? null),
                  })}
                </span>
              )}
            </div>
            {backupStatus?.lastError && (
              <p className="text-[11px] leading-4 text-red-500">
                {t('最近失败：{err}', { err: backupStatus.lastError })}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={() => void saveBackupDraft()}
                disabled={backupSaving}
                className="h-7 px-2.5 rounded border border-border text-xs text-primary hover:bg-base disabled:opacity-40"
              >
                {backupSaving ? t('保存中…') : t('保存配置')}
              </button>
              <button
                onClick={() => void testBackup()}
                disabled={backupTesting || backupSaving}
                className="h-7 px-2.5 rounded border border-border text-xs text-primary hover:bg-base disabled:opacity-40"
              >
                {backupTesting ? t('测试中…') : t('测试连接')}
              </button>
              <button
                onClick={() => void backupNow()}
                disabled={backupRunning || backupSaving}
                className="h-7 px-2.5 rounded border border-border text-xs text-primary hover:bg-base disabled:opacity-40"
              >
                {backupRunning ? t('备份中…') : t('立即备份')}
              </button>
              <button
                onClick={() => void openRestore()}
                disabled={backupRunning || backupRestoring}
                className="h-7 px-2.5 rounded border border-border text-xs text-muted hover:text-primary hover:border-accent/40 disabled:opacity-40"
              >
                {t('从备份恢复…')}
              </button>
            </div>
          </div>
        </section>

        <section>
          <h2 className="text-[11px] font-medium text-muted uppercase tracking-wider mb-2 flex items-center gap-1.5">
            <Trash2 className="w-3.5 h-3.5" /> {t('回收站')}
          </h2>
          <div className="rounded-lg border border-border bg-surface px-3 py-3 space-y-2">
            <div className="flex items-center gap-2 text-xs text-primary">
              <span>{t('自动清理删除超过')}</span>
              <input
                type="number"
                min={0}
                max={3650}
                value={retentionDraft}
                disabled={retention === null || savingRetention}
                onChange={e => setRetentionDraft(e.target.value)}
                onBlur={() => void saveRetention()}
                onKeyDown={e => {
                  e.stopPropagation();
                  if (e.key === 'Enter') e.currentTarget.blur();
                }}
                className="w-16 h-7 px-2 rounded border border-border bg-base text-xs text-primary outline-none focus:border-accent disabled:opacity-40"
              />
              <span>{t('天的内容')}</span>
              {savingRetention && <span className="text-[11px] text-muted">{t('保存中…')}</span>}
            </div>
            <p className="text-[11px] text-muted/70 leading-4">
              {t('回收站里的文档与目录会在启动时和运行期间自动清理；填 0 表示不自动清理。')}
            </p>
          </div>
        </section>

        <section>
          <h2 className="text-[11px] font-medium text-muted uppercase tracking-wider mb-2 flex items-center gap-1.5">
            <FolderCog className="w-3.5 h-3.5" /> {t('数据')}
          </h2>
          <div className="rounded-lg border border-border bg-surface px-3 py-3 text-xs text-muted leading-5 space-y-1">
            <div>{t('文档结构版本：schema v4（执行状态 + 运行账本）')}</div>
            <div>{t('迁移前自动备份到 app_data/backups/v4，失败不会覆盖原文件。')}</div>
          </div>
          <div className="mt-2 flex items-center gap-2">
            <button
              disabled={purging}
              onClick={() => void purge(0)}
              className="h-7 px-2.5 rounded border border-border text-xs text-muted hover:text-primary hover:border-red-500/40 disabled:opacity-40"
            >
              {t('清空执行历史')}
            </button>
            <button
              disabled={purging}
              onClick={() => void purge(7)}
              className="h-7 px-2.5 rounded border border-border text-xs text-muted hover:text-primary disabled:opacity-40"
            >
              {t('清理 7 天前')}
            </button>
            <span className="text-[11px] text-muted/70">{t('待验收的记录不会被清除。')}</span>
          </div>
        </section>

        <section>
          <h2 className="text-[11px] font-medium text-muted uppercase tracking-wider mb-2 flex items-center gap-1.5">
            <Keyboard className="w-3.5 h-3.5" /> {t('快捷键')}
          </h2>
          <div className="rounded-lg border border-border bg-surface px-3 py-3 text-xs text-muted leading-6">
            <div><kbd className="kbd">Alt + Enter</kbd> {t('打开 / 关闭节点详情')}</div>
            <div><kbd className="kbd">Ctrl + Shift + C</kbd> {t('复制 Prompt（纯文本）')}</div>
            <div><kbd className="kbd">Ctrl + Shift + R</kbd> {t('复制 Prompt（带回执）')}</div>
            <div><kbd className="kbd">Ctrl + ,</kbd> {t('打开设置')}</div>
          </div>
        </section>
      </div>
      <RestoreBackupDialog open={restoreOpen} onClose={() => setRestoreOpen(false)} />
    </div>
  );
}
