/**
 * 总览（docs/10 §7、docs/13）：全局层唯一入口，跨全部活动文档的叶子完成 / 创建记录。
 * 数据来自 global.db 聚合（Rust 侧计算），本组件不做统计运算。
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  CalendarDays,
  CirclePlus,
  Flame,
  Gauge,
  Info,
  Layers,
  Loader2,
  TrendingUp,
} from 'lucide-react';

import { DocPicker } from '../../components/DocPicker';
import { useT } from '../../i18n';
import type { DayCount, OverviewMetric } from '../../ipc/types';
import { availableYears, formatDay } from '../../lib/heatmap';
import { useOverviewStore } from '../../stores/overviewStore';
import { useTodoStore } from '../../stores/todoStore';
import { DailyBarChart } from './DailyBarChart';
import { DayDetailPanel } from './DayDetailPanel';
import { HeatmapGrid } from './HeatmapGrid';

export function OverviewView() {
  const t = useT();
  const response = useOverviewStore(s => s.response);
  const loading = useOverviewStore(s => s.loading);
  const error = useOverviewStore(s => s.error);
  const selectedDate = useOverviewStore(s => s.selectedDate);
  const range = useOverviewStore(s => s.range);
  const year = useOverviewStore(s => s.year);
  const scope = useOverviewStore(s => s.scope);
  const load = useOverviewStore(s => s.load);
  const selectDate = useOverviewStore(s => s.selectDate);
  const setRange = useOverviewStore(s => s.setRange);
  const setYear = useOverviewStore(s => s.setYear);
  const setScope = useOverviewStore(s => s.setScope);

  const documents = useTodoStore(s => s.documents);
  const folders = useTodoStore(s => s.folders);
  /** 已归档的文档 / 目录 id：范围选择器里只做标记，统计口径照常包含。 */
  const archivedIds = useMemo(
    () =>
      new Set([
        ...documents.filter(d => d.archivedAt).map(d => d.id),
        ...folders.filter(f => f.archivedAt).map(f => f.id),
      ]),
    [documents, folders],
  );

  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  /** 柱状图口径独立于右侧明细表口径。 */
  const [chartMetric, setChartMetric] = useState<OverviewMetric>('done');

  useEffect(() => {
    void load();
  }, [load]);

  // 断点按「主区实际宽度」而不是视口宽度：带侧栏时 800px 窗口主区只有 ~534px，
  // 用 sm:/lg: 这类视口断点会把 KPI 挤成折行的两行字。
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new ResizeObserver(entries => {
      setWidth(entries[0]?.contentRect.width ?? 0);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const wide = width >= 1040;

  // 年份从发布年推到今年，不在代码里逐年写死（2026 只有 1 个，2027 有 2 个…）
  const years = availableYears();

  const scopeDocId = scope.kind === 'document' ? scope.docId : null;
  const scopeDoc = scopeDocId ? documents.find(d => d.id === scopeDocId) : undefined;

  // 选中的文档被删除 / 移入回收站后，自动回到「全部文档」，避免停在一个不存在的范围上。
  useEffect(() => {
    if (scopeDocId && documents.length > 0 && !scopeDoc) setScope({ kind: 'all' });
  }, [scopeDocId, scopeDoc, documents, setScope]);

  const days = response?.days ?? [];
  const hasAny = (response?.totalLeafDone ?? 0) > 0 || (response?.totalLeafCreated ?? 0) > 0;
  const infoText = t(
    '总览同时统计完成与创建：都只数当前仍存在的叶子任务。父节点是分类，不计入；归档的文档仍计入统计；删除任务、或把文档移入回收站，会让对应日期的数字减少。回收站里的文档从恢复那一刻起重新计入。按当前时区划分日期，更换时区后历史会重新归位。',
  );
  const avgText = formatAverage(response?.avgDailyDone ?? 0);

  return (
    <div ref={containerRef} className="h-full overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[1320px] flex-col gap-4 px-6 py-5">
        {/* 页头：外层顶栏已经显示「总览」，这里不再重复标题 */}
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-1.5">
            <p className="min-w-0 text-[12px] text-muted">
              {scopeDoc
                ? t('「{name}」的叶子任务完成与创建记录 · 不含回收站', { name: scopeDoc.name })
                : t('全部文档（含已归档）的叶子任务完成与创建记录 · 不含回收站')}
            </p>
            <span
              title={infoText}
              aria-label={infoText}
              className="shrink-0 cursor-help text-muted/70 hover:text-muted"
            >
              <Info className="w-3.5 h-3.5" />
            </span>
          </div>

          <div className="flex items-center gap-2">
            <DocPicker
              documents={documents}
              folders={folders}
              archivedIds={archivedIds}
              value={scopeDoc?.id ?? null}
              onChange={id => setScope(id ? { kind: 'document', docId: id } : { kind: 'all' })}
              allLabel={t('全部文档')}
              ariaLabel={t('统计范围')}
            />
            <select
              value={range === 'last12m' ? 'last12m' : String(year)}
              onChange={e => {
                const value = e.target.value;
                if (value === 'last12m') setRange('last12m');
                else setYear(Number(value));
              }}
              aria-label={t('时间范围')}
              className="h-8 rounded-md border border-border bg-surface px-2 text-[12px] text-primary outline-none focus:border-accent/60"
            >
              <option value="last12m">{t('近 12 个月')}</option>
              {years.map(y => (
                <option key={y} value={y}>
                  {t('{year} 年', { year: y })}
                </option>
              ))}
            </select>
          </div>
        </header>

        {/* KPI：宽屏 6 × 2 列（与主体 8/4 分界对齐），中屏 3 × 2，小屏 2 × 3 */}
        <div
          className={
            wide
              ? 'grid grid-cols-12 gap-4'
              : width >= 620
                ? 'grid grid-cols-3 gap-4'
                : 'grid grid-cols-2 gap-4'
          }
        >
          <Kpi
            className={wide ? 'col-span-2' : ''}
            icon={<TrendingUp className="w-3.5 h-3.5" />}
            label={t('范围内完成')}
            value={response?.totalLeafDone ?? 0}
            hint={t('范围内完成的叶子任务数')}
          />
          <Kpi
            className={wide ? 'col-span-2' : ''}
            icon={<CirclePlus className="w-3.5 h-3.5" />}
            label={t('范围内创建')}
            value={response?.totalLeafCreated ?? 0}
            hint={t('范围内创建、且当前仍存在的叶子任务数')}
          />
          <Kpi
            className={wide ? 'col-span-2' : ''}
            icon={<CalendarDays className="w-3.5 h-3.5" />}
            label={t('活跃天数')}
            value={response?.activeDays ?? 0}
            hint={t('至少完成 1 个叶子任务的天数')}
          />
          <Kpi
            className={wide ? 'col-span-2' : ''}
            icon={<Flame className="w-3.5 h-3.5" />}
            label={t('当前连续')}
            value={response?.currentStreak ?? 0}
            unit={t('天')}
            hint={t('今天未完成不打断昨天延续的段')}
          />
          <Kpi
            className={wide ? 'col-span-2' : ''}
            icon={<Layers className="w-3.5 h-3.5" />}
            label={t('最长连续')}
            value={response?.longestStreak ?? 0}
            unit={t('天')}
            hint={t('所选范围内最长的连续完成段')}
          />
          <Kpi
            className={wide ? 'col-span-2' : ''}
            icon={<Gauge className="w-3.5 h-3.5" />}
            label={t('日均完成')}
            value={avgText}
            unit={t('个/天')}
            hint={t('范围内完成总数 ÷ 已过自然日天数（含 0 完成日）')}
          />
        </div>

        {error && (
          <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-surface px-4 py-2.5 text-[12px]">
            <span className="text-warning">{t('数据读取失败：{error}', { error })}</span>
            <button
              type="button"
              onClick={() => void load()}
              className="text-accent hover:underline shrink-0"
            >
              {t('重试')}
            </button>
          </div>
        )}

        {response?.stale && (
          <div className="flex items-center gap-2 rounded-lg border border-border bg-surface px-4 py-2 text-[11.5px] text-muted">
            <Loader2 className="w-3 h-3 animate-spin" />
            {t('正在同步历史数据…')}
          </div>
        )}

        {wide ? (
          <div className="grid grid-cols-12 items-stretch gap-4">
            <div className="col-span-8 flex min-w-0 flex-col gap-4">
              <HeatmapCard
                days={days}
                selectedDate={selectedDate}
                loading={loading}
                total={response?.totalLeafDone ?? 0}
                empty={!loading && !!response && !hasAny}
                onSelect={date => void selectDate(date)}
              />
              <DailyBarChart
                days={days}
                metric={chartMetric}
                selectedDate={selectedDate}
                today={formatDay(new Date())}
                loading={loading}
                totalDone={response?.totalLeafDone ?? 0}
                totalCreated={response?.totalLeafCreated ?? 0}
                onMetricChange={setChartMetric}
                onSelect={date => void selectDate(date)}
              />
            </div>
            <div className="col-span-4 min-w-0">
              <DayDetailPanel wide />
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <HeatmapCard
              days={days}
              selectedDate={selectedDate}
              loading={loading}
              total={response?.totalLeafDone ?? 0}
              empty={!loading && !!response && !hasAny}
              onSelect={date => void selectDate(date)}
            />
            <DailyBarChart
              days={days}
              metric={chartMetric}
              selectedDate={selectedDate}
              today={formatDay(new Date())}
              loading={loading}
              totalDone={response?.totalLeafDone ?? 0}
              totalCreated={response?.totalLeafCreated ?? 0}
              onMetricChange={setChartMetric}
              onSelect={date => void selectDate(date)}
            />
            <DayDetailPanel />
          </div>
        )}

        <p className="pb-1 text-[10.5px] leading-4 text-muted/70">
          {t(
            '只看「当前仍存在」的叶子任务：父节点是分类，永不计数。文档进回收站后其完成与创建记录一并移出，恢复后重新计入。',
          )}
        </p>
      </div>
    </div>
  );
}

function HeatmapCard({
  days,
  selectedDate,
  loading,
  total,
  empty,
  onSelect,
}: {
  days: DayCount[];
  selectedDate: string | null;
  loading: boolean;
  total: number;
  empty: boolean;
  onSelect: (date: string) => void;
}) {
  const t = useT();
  return (
    <section className="rounded-xl border border-border bg-surface p-4">
      <header className="mb-3 flex items-center justify-between gap-3 border-b border-border/70 pb-2.5">
        <h2 className="text-[13px] font-semibold text-primary">{t('完成记录')}</h2>
        <span className="text-[11px] text-muted tabular-nums">
          {loading && !days.length ? t('读取中…') : t('{n} 个任务', { n: total })}
        </span>
      </header>
      <HeatmapGrid
        days={days}
        selectedDate={selectedDate}
        loading={loading}
        onSelect={onSelect}
      />
      {empty && (
        <p className="mt-3 rounded-md bg-base px-3 py-2 text-[11.5px] text-muted">
          {t('完成第一个任务后，这里会亮起第一格。')}
        </p>
      )}
    </section>
  );
}

function Kpi({
  icon,
  label,
  value,
  unit,
  hint,
  className = '',
}: {
  icon: ReactNode;
  label: string;
  value: number | string;
  unit?: string;
  hint?: string;
  className?: string;
}) {
  return (
    <div
      className={`min-h-[76px] min-w-0 rounded-xl border border-border bg-surface px-4 py-3 ${className}`}
      title={hint}
    >
      <div className="flex items-center gap-1.5 text-[11px] text-muted select-none whitespace-nowrap">
        <span className="text-muted/80">{icon}</span>
        {label}
      </div>
      <div className="mt-1 text-[22px] font-semibold leading-7 text-primary tabular-nums whitespace-nowrap">
        {value}
        {unit && <span className="ml-0.5 text-[11px] font-normal text-muted">{unit}</span>}
      </div>
    </div>
  );
}

/** 0.0 → 0，2.0 → 2，2.25 → 2.3（Rust 已按 1 位小数取整，这里只负责显示）。 */
function formatAverage(value: number): string {
  if (!Number.isFinite(value)) return '0';
  if (Number.isInteger(value)) return String(value);
  return value.toFixed(1);
}
