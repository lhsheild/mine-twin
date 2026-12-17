/**
 * 渲染后端偏好：'webgpu' = 优先 WebGPU（不支持时自动回退 WebGL2），'webgl2' = 强制 WebGL2。
 * 优先级：URL 参数 ?backend=webgl2|webgpu > localStorage > 默认 'webgpu'。
 */
export type BackendPref = 'webgpu' | 'webgl2';

/** WebGPU 不可用（回退 WebGL2）的原因：'' = 可用 / 未探测 */
export type WebGPUReason = '' | 'insecure' | 'no-api' | 'no-adapter';

export function webgpuReasonText(reason: WebGPUReason): string {
  switch (reason) {
    case 'insecure':
      return 'WebGPU 仅向安全上下文（HTTPS 或 localhost / 127.0.0.1）开放；当前页面是 http:// 公网/局域网地址，浏览器不提供 navigator.gpu，只能回退 WebGL2';
    case 'no-api':
      return '当前浏览器未提供 WebGPU（navigator.gpu 不存在），请使用 Chrome / Edge 113+ 等支持 WebGPU 的浏览器';
    case 'no-adapter':
      return '浏览器支持 WebGPU，但未能创建 GPU 适配器（显卡被禁用或驱动在黑名单中），已回退 WebGL2';
    default:
      return '';
  }
}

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
