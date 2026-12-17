/**
 * 渲染后端偏好：'webgpu' = 优先 WebGPU（不支持时自动回退 WebGL2），'webgl2' = 强制 WebGL2。
 * 优先级：URL 参数 ?backend=webgl2|webgpu > localStorage > 默认 'webgpu'。
 */
export type BackendPref = 'webgpu' | 'webgl2';

const STORAGE_KEY = 'minetwin.backend';

export function getBackendPref(): BackendPref {
  try {
    const q = new URLSearchParams(window.location.search).get('backend');
    if (q === 'webgl2' || q === 'webgpu') return q;
  } catch {
    /* ignore */
  }
  try {
    const s = window.localStorage.getItem(STORAGE_KEY);
    if (s === 'webgl2' || s === 'webgpu') return s;
  } catch {
    /* ignore */
  }
  return 'webgpu';
}

export function setBackendPref(pref: BackendPref): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, pref);
  } catch {
    /* ignore */
  }
  // 若当前 URL 带 ?backend=，同步改写，避免刷新后被旧参数覆盖
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.has('backend')) {
      url.searchParams.set('backend', pref);
      window.history.replaceState(null, '', url);
    }
  } catch {
    /* ignore */
  }
}
