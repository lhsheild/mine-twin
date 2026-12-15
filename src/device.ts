/** 终端能力探测：触屏 / 移动布局 / 低性能档位 */

export function isCoarsePointer(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(pointer: coarse)').matches;
}

/** 布局断点：窄屏（手机竖屏 / 横屏小屏 / 平板竖屏）走移动端 HUD */
export const MOBILE_QUERY = '(max-width: 900px)';

export function isMobileLayout(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia(MOBILE_QUERY).matches;
}

/** 低性能档：触屏设备（手机/平板）或窄屏 —— 降像素比、关阴影、降瓦片并发 */
export function isLowPowerDevice(): boolean {
  return isCoarsePointer() || isMobileLayout();
}
