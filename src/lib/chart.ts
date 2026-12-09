/**
 * 每日任务柱状图的纯几何函数（docs/13 §6.3）。
 *
 * 约定：一天一个 x 槽位，**不按 0 值过滤**；0 值日也占位、也有命中区。
 * 所有日期都用 `YYYY-MM-DD` 字符串切分，避免 `new Date('YYYY-MM-DD')` 的 UTC 偏移。
 */
import type { DayCount, OverviewMetric } from '../ipc/types';

export interface BarSlot {
  date: string;
  /** 0..N-1，0 值日同样占位。 */
  index: number;
  x: number;
  width: number;
  value: number;
  /** 0 值日为 0，但仍保留槽位。 */
  height: number;
  y: number;
  zero: boolean;
}

export interface MonthTick {
  x: number;
  label: string;
  year: number;
  /** 是否在月份下方显示年份（首个刻度 + 每年 1 月）。 */
  showYear: boolean;
}

/** 1 / 2 / 5 × 10^n 向上取整，避免 y 轴顶部出现 17、23 这类怪数。 */
export function niceMax(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1;
  const exp = 10 ** Math.floor(Math.log10(value));
  const fraction = value / exp;
  const nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10;
  return nice * exp;
}

/** 0 / 中值 / 最大值三条刻度；最大值 ≤ 1 时只给 0 和 1。 */
export function chartTicks(max: number): number[] {
  const top = Math.max(1, Math.round(max));
  if (top <= 1) return [0, 1];
  return [0, Math.max(1, Math.round(top / 2)), top];
}

/**
 * 生成每一根柱子的几何信息。
 * `days` 必须已补齐 0 值（Rust `overview()` 的返回值天然满足）。
 */
export function buildBarSlots(
  days: DayCount[],
  metric: OverviewMetric,
  plotWidth: number,
  plotHeight: number,
  yMax: number,
): BarSlot[] {
  if (days.length === 0 || plotWidth <= 0) return [];
  const slot = plotWidth / days.length;
  const gap = slot >= 4 ? 1 : 0;
  const width = Math.max(1, slot - gap);
  const max = Math.max(1, yMax);

  return days.map((day, index) => {
    const value = metric === 'done' ? day.leafDone : day.leafCreated;
    const ratio = Math.min(1, Math.max(0, value / max));
    const height = ratio * plotHeight;
    return {
      date: day.date,
      index,
      x: index * slot,
      width,
      value,
      height,
      y: plotHeight - height,
      zero: value <= 0,
    };
  });
}

/**
 * 月份刻度：以每月 1 日为锚点；间距不足 `minGap` 时跳过，保证标签不重叠。
 * 首个刻度与每年 1 月额外带年份，避免「近 12 个月」首尾都是「12月」时读不出年份。
 */
export function monthTicks(
  days: DayCount[],
  plotWidth: number,
  slot: number,
  minGap = 24,
): MonthTick[] {
  if (days.length === 0 || plotWidth <= 0) return [];
  const ticks: MonthTick[] = [];
  let previousMonth = -1;
  let lastX = Number.NEGATIVE_INFINITY;

  for (let index = 0; index < days.length; index += 1) {
    const [yearText, monthText] = days[index].date.split('-');
    const month = Number(monthText);
    if (month === previousMonth) continue;
    previousMonth = month;

    const x = index * slot;
    if (x - lastX < minGap) continue;
    lastX = x;
    ticks.push({
      x,
      label: `${month}月`,
      year: Number(yearText),
      showYear: index === 0 || month === 1,
    });
  }
  return ticks;
}
