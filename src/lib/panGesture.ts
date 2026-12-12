/**
 * 触控板双指平移的方向计算（树形 / 脑图画布）。
 *
 * 产品约定：画布跟随手指，即「自然（Mac 风）」——
 * 双指往左，画布往左；双指往上，画布往上。
 *
 * 但 wheel 事件的 delta 符号由系统「滚动方向」决定，浏览器不会告诉我们手指的真实方向：
 * 自然滚动时 delta 与手指反向，传统滚动时同向。因此「自然」模式需要先知道系统开关，
 * 由 Rust 侧读取（Windows 注册表 / macOS defaults / Linux gsettings），读不到时按平台默认值兜底。
 */
import { IS_WINDOWS } from './platform';

/** 平移方向模式：自然（画布跟手）/ 跟随系统。 */
export type PanMode = 'natural' | 'system';

export interface PanWheelInput {
  deltaX: number;
  deltaY: number;
  shiftKey: boolean;
}

export interface PanWheelConfig {
  mode: PanMode;
  /** 系统滚动方向是否为自然（来自 Rust 读取；未知时用平台默认值）。 */
  osNatural: boolean;
  /** 仅水平轴再取反：修正个别触控板驱动把左右单独反了一次。 */
  invertX: boolean;
  /** 仅垂直轴再取反：修正个别设备的方向识别偏差。 */
  invertY: boolean;
}

/** 平台默认滚动方向是否为自然滚动（系统开关读取失败时的兜底）。 */
export function platformDefaultNatural(): boolean {
  return !IS_WINDOWS;
}

let cachedOsNatural: boolean | null = null;

/** 缓存系统滚动方向（App 启动 / 窗口重新获得焦点时刷新）。 */
export function setOsNaturalScroll(value: boolean): void {
  cachedOsNatural = value;
}

/** 当前系统滚动方向；Rust 尚未返回时按平台默认值兜底。 */
export function osNaturalScroll(): boolean {
  return cachedOsNatural ?? platformDefaultNatural();
}

/**
 * 把 wheel 事件换算成 Mind Elixir 的 `move(dx, dy)` 平移量。
 *
 * `move(-deltaX, -deltaY)` 是 Mind Elixir 的默认行为，在自然滚动系统上正好跟手；
 * 传统滚动系统需要整体再取反一次。Shift + 滚轮是鼠标水平滚动的通用快捷键，
 * 保持系统方向，只受「水平反向」开关影响。
 */
export function panDelta(
  input: PanWheelInput,
  config: PanWheelConfig,
): { dx: number; dy: number } {
  const flip = config.mode === 'natural' && !config.osNatural ? -1 : 1;
  const horizontal = config.invertX ? -1 : 1;
  const vertical = config.invertY ? -1 : 1;
  return {
    dx: (input.shiftKey ? -input.deltaY : -input.deltaX * flip) * horizontal,
    dy: input.shiftKey ? 0 : -input.deltaY * flip * vertical,
  };
}
