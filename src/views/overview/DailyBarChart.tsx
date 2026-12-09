/**
 * 每日任务柱状图（docs/13 §3.6）。
 *
 * 一天一个 x 槽位，0 值日也占位；完成 / 创建两套口径共用 y 轴，
 * 方便直接比较输入与输出。SVG 自绘，不引入图表库。
 */
import { useEffect, useMemo, useRef, useState } from 'react';

import { useT } from '../../i18n';
import type { DayCount, OverviewMetric } from '../../ipc/types';
import { buildBarSlots, chartTicks, monthTicks, niceMax } from '../../lib/chart';
import { formatDateCN } from '../../lib/heatmap';
import { MetricToggle } from './MetricToggle';

const Y_GUTTER = 30;
const PLOT_TOP = 8;
const PLOT_HEIGHT = 112;
const CHART_HEIGHT = PLOT_TOP + PLOT_HEIGHT + 38;

interface Props {
  days: DayCount[];
  metric: OverviewMetric;
  selectedDate: string | null;
  today: string;
  loading: boolean;
  totalDone: number;
  totalCreated: number;
  onMetricChange: (metric: OverviewMetric) => void;
  onSelect: (date: string) => void;
}

export function DailyBarChart({
  days,
  metric,
  selectedDate,
  today,
  loading,
  totalDone,
  totalCreated,
  onMetricChange,
  onSelect,
}: Props) {
  const t = useT();
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const observer = new ResizeObserver(entries => {
      setWidth(entries[0]?.contentRect.width ?? 0);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // 换范围 / 换口径后旧的 hover 下标已无意义。
  useEffect(() => {
    setHover(null);
  }, [days.length, metric, days[0]?.date]);

  const plotWidth = Math.max(0, width - Y_GUTTER - 4);
  const slot = days.length > 0 ? plotWidth / days.length : 0;

  const yMax = useMemo(() => {
    let peak = 0;
    for (const day of days) peak = Math.max(peak, day.leafDone, day.leafCreated);
    return niceMax(peak);
  }, [days]);

  const ticks = useMemo(() => chartTicks(yMax), [yMax]);
  const bars = useMemo(
    () => buildBarSlots(days, metric, plotWidth, PLOT_HEIGHT, yMax),
    [days, metric, plotWidth, yMax],
  );
  const months = useMemo(
    () => monthTicks(days, plotWidth, slot),
    [days, plotWidth, slot],
  );

  const selectedIndex = selectedDate
    ? days.findIndex(day => day.date === selectedDate)
    : -1;
  const todayIndex = days.findIndex(day => day.date === today);
  const total = metric === 'done' ? totalDone : totalCreated;
  const metricLabel = metric === 'done' ? t('完成') : t('创建');
  const otherTotal = metric === 'done' ? totalCreated : totalDone;
  const empty = !loading && total === 0;

  const pickIndex = (clientX: number, rect: DOMRect): number | null => {
    if (days.length === 0 || slot <= 0) return null;
    const x = clientX - rect.left - Y_GUTTER;
    if (x < 0 || x > plotWidth) return null;
    const index = Math.min(days.length - 1, Math.max(0, Math.floor(x / slot)));
    // 与热力图一致：未来日期保留槽位，但不允许选中。
    return days[index].date > today ? null : index;
  };

  const hovered = hover !== null ? bars[hover] : null;
  const hoveredDay = hover !== null ? days[hover] : null;

  return (
    <section className="rounded-xl border border-border bg-surface p-4">
      <header className="mb-3 flex items-center justify-between gap-3 border-b border-border/70 pb-2.5">
        <div className="flex min-w-0 items-baseline gap-2">
          <h2 className="text-[13px] font-semibold text-primary">{t('每日任务量')}</h2>
          <span className="whitespace-nowrap text-[11px] tabular-nums text-muted capitalize">
            {t('{metric} {n} 个', { metric: metricLabel, n: total })}
          </span>
        </div>
        <MetricToggle value={metric} onChange={onMetricChange} ariaLabel={t('柱状图口径')} />
      </header>

      <div
        ref={wrapRef}
        className="relative w-full outline-none focus-visible:ring-1 focus-visible:ring-accent/60 rounded-sm"
        style={{ height: CHART_HEIGHT }}
        tabIndex={0}
        role="img"
        aria-label={t('每日{metric}柱状图，{start} 至 {end}，共 {total} 个', {
          metric: metricLabel,
          start: days[0] ? formatDateCN(days[0].date) : '',
          end: days.length > 0 ? formatDateCN(days[days.length - 1].date) : '',
          total,
        })}
        onMouseMove={e => {
          const index = pickIndex(e.clientX, e.currentTarget.getBoundingClientRect());
          setHover(index);
        }}
        onMouseLeave={() => setHover(null)}
        onClick={e => {
          const index = pickIndex(e.clientX, e.currentTarget.getBoundingClientRect());
          if (index !== null) onSelect(days[index].date);
        }}
        onKeyDown={e => {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          e.preventDefault();
          if (days.length === 0) return;
          const firstFuture = days.findIndex(day => day.date > today);
          const lastSelectable = firstFuture === -1 ? days.length - 1 : firstFuture - 1;
          const base =
            selectedIndex >= 0
              ? Math.min(selectedIndex, lastSelectable)
              : todayIndex >= 0
                ? Math.min(todayIndex, lastSelectable)
                : lastSelectable;
          const next = Math.min(
            lastSelectable,
            Math.max(0, base + (e.key === 'ArrowLeft' ? -1 : 1)),
          );
          if (next >= 0) onSelect(days[next].date);
        }}
      >
        {width > 0 && (
          <svg width={width} height={CHART_HEIGHT} className="block overflow-visible">
            <g transform={`translate(${Y_GUTTER}, ${PLOT_TOP})`}>
              {/* 网格线与 y 轴刻度 */}
              {ticks.map(tick => {
                const y = PLOT_HEIGHT - (tick / yMax) * PLOT_HEIGHT;
                return (
                  <g key={tick}>
                    <line
                      x1={0}
                      x2={plotWidth}
                      y1={y}
                      y2={y}
                      stroke="var(--border-color)"
                      strokeOpacity={tick === 0 ? 0.9 : 0.35}
                      strokeWidth={1}
                    />
                    <text
                      x={-6}
                      y={y}
                      textAnchor="end"
                      dominantBaseline="middle"
                      fontSize={9}
                      fill="var(--text-muted)"
                      className="tabular-nums select-none"
                    >
                      {tick}
                    </text>
                  </g>
                );
              })}

              {/* 选中日期背景带 */}
              {selectedIndex >= 0 && (
                <rect
                  x={bars[selectedIndex]?.x ?? 0}
                  y={0}
                  width={Math.max(1, slot)}
                  height={PLOT_HEIGHT}
                  fill="var(--accent)"
                  opacity={0.1}
                />
              )}

              {/* 柱子：0 值日不画柱，但槽位保留 */}
              {bars.map(bar => (
                <rect
                  key={bar.date}
                  data-bar={bar.date}
                  data-zero={bar.zero ? '1' : '0'}
                  x={bar.x}
                  y={bar.y}
                  width={bar.width}
                  height={Math.max(0, bar.height)}
                  fill={metric === 'done' ? 'var(--success)' : 'var(--accent)'}
                  opacity={hover === null || hover === bar.index ? 0.9 : 0.55}
                  rx={slot >= 4 ? 1 : 0}
                />
              ))}

              {/* 今天 */}
              {todayIndex >= 0 && (
                <rect
                  x={(bars[todayIndex]?.x ?? 0) + Math.max(0, slot / 2 - 1)}
                  y={PLOT_HEIGHT + 2}
                  width={2}
                  height={3}
                  fill="var(--text-muted)"
                  opacity={0.7}
                />
              )}

              {/* hover 参考线 */}
              {hovered && (
                <line
                  x1={hovered.x + hovered.width / 2}
                  x2={hovered.x + hovered.width / 2}
                  y1={0}
                  y2={PLOT_HEIGHT}
                  stroke="var(--text-muted)"
                  strokeOpacity={0.45}
                  strokeWidth={1}
                  strokeDasharray="2 2"
                />
              )}

              {/* 月份刻度 + 年份 */}
              {months.map(tick => (
                <g key={`${tick.x}-${tick.label}`}>
                  <text
                    x={tick.x}
                    y={PLOT_HEIGHT + 17}
                    fontSize={9.5}
                    fill="var(--text-muted)"
                    className="select-none"
                  >
                    {tick.label}
                  </text>
                  {tick.showYear && (
                    <text
                      x={tick.x}
                      y={PLOT_HEIGHT + 29}
                      fontSize={8.5}
                      fill="var(--text-muted)"
                      opacity={0.65}
                      className="select-none"
                    >
                      {tick.year}
                    </text>
                  )}
                </g>
              ))}
            </g>
          </svg>
        )}

        {/* tooltip */}
        {hovered && hoveredDay && (
          <div
            className="pointer-events-none absolute z-20 -translate-x-1/2 rounded-md border border-border bg-elevated px-2 py-1.5 shadow-lg"
            style={{
              left: Math.min(Math.max(Y_GUTTER + hovered.x + hovered.width / 2, 76), Math.max(76, width - 76)),
              top: Math.max(0, Math.min(PLOT_TOP + hovered.y - 44, PLOT_TOP + PLOT_HEIGHT - 44)),
            }}
          >
            <div className="text-[10.5px] text-muted whitespace-nowrap">
              {formatDateCN(hovered.date)}
            </div>
            <div className="mt-0.5 flex items-baseline gap-2 text-[11.5px] tabular-nums whitespace-nowrap">
              <span className={metric === 'done' ? 'font-semibold text-primary' : 'text-muted'}>
                {t('完成 {n}', { n: hoveredDay.leafDone })}
              </span>
              <span className={metric === 'created' ? 'font-semibold text-primary' : 'text-muted'}>
                {t('创建 {n}', { n: hoveredDay.leafCreated })}
              </span>
            </div>
          </div>
        )}

        {loading && days.length === 0 && (
          <div className="absolute inset-0 flex items-center justify-center text-[12px] text-muted">
            {t('读取中…')}
          </div>
        )}

        {empty && days.length > 0 && (
          <div className="pointer-events-none absolute inset-x-0 top-[58px] flex justify-center px-6 text-center text-[11.5px] leading-4 text-muted">
            {otherTotal > 0
              ? t('这段时间没有{metric}记录，切换到「{other}」看看', {
                  metric: metricLabel,
                  other: metric === 'done' ? t('创建') : t('完成'),
                })
              : t('创建或完成第一个任务后，这里会出现每日柱状图')}
          </div>
        )}
      </div>

      <p className="mt-2 text-[10.5px] leading-4 text-muted/70">
        {t('柱高 = 当日{metric}的叶子任务数；没有记录的日期保留空槽位。', {
          metric: metricLabel,
        })}
      </p>
    </section>
  );
}
