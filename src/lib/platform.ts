/** 平台判断（渲染进程）。标题栏与菜单仅在非 macOS 上自绘。 */
export const IS_MAC =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

export const IS_WINDOWS =
  typeof navigator !== 'undefined' && /Win/i.test(navigator.platform);
