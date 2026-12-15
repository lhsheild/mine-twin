/** 瓦片图片加载（带重试）+ 全局并发限制 */

let maxConcurrent = 16;
let active = 0;
const waiting: (() => void)[] = [];

/** 移动端 / 低性能设备可下调并发（在首次加载瓦片前调用） */
export function setImageConcurrency(n: number): void {
  maxConcurrent = Math.max(2, Math.floor(n));
  while (active < maxConcurrent && waiting.length) {
    const next = waiting.shift()!;
    next();
  }
}

function acquire(): Promise<void> {
  if (active < maxConcurrent) {
    active++;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    waiting.push(() => {
      active++;
      resolve();
    });
  });
}

function release(): void {
  active--;
  const next = waiting.shift();
  if (next) next();
}

/** 单张图片请求超时（毫秒）：避免个别挂起的请求长期占用并发槽位与瓦片任务 */
const LOAD_TIMEOUT = 20000;

export function loadImage(url: string, timeoutMs = LOAD_TIMEOUT): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    let timer = 0;
    const done = (fn: () => void) => {
      window.clearTimeout(timer);
      img.onload = null;
      img.onerror = null;
      fn();
    };
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.onload = () => done(() => resolve(img));
    img.onerror = () => done(() => reject(new Error('tile load failed: ' + url)));
    timer = window.setTimeout(() => {
      done(() => reject(new Error('tile load timeout: ' + url)));
      img.src = '';
    }, timeoutMs);
    img.src = url;
  });
}

export async function loadImageRetry(url: string, retries = 1): Promise<HTMLImageElement> {
  await acquire();
  try {
    let lastErr: unknown;
    for (let i = 0; i <= retries; i++) {
      try {
        return await loadImage(url);
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr;
  } finally {
    release();
  }
}

/** 并发池：按 limit 并发执行 worker（受全局并发上限约束） */
export async function runPool<T>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
}
