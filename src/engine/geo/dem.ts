import { localToLonLat, lonLatToTileF } from './mercator';
import { loadImageRetry, runPool } from './loader';

export interface DemSampler {
  heightAt(lon: number, lat: number): number;
  heightLocal(x: number, z: number): number;
  tileCount: number;
}

/** Terrarium 编码：elevation = (R * 256 + G + B / 256) - 32768 */
function decode(r: number, g: number, b: number): number {
  return r * 256 + g + b / 256 - 32768;
}

/** Terrarium 高程最高可用层级（AWS Terrain Tiles 提供到 z=15，这里封顶 z=14，与场地层一致） */
export const TERRAIN_MAX_Z = 14;
const CACHE_MAX = 160;

export type HeightGrid = Float32Array; // 256*256

interface TerrainEntry {
  promise: Promise<HeightGrid>;
  grid?: HeightGrid;
}

const terrainCache = new Map<string, TerrainEntry>();
const terrainOrder: string[] = [];

function canvasToGrid(img: HTMLImageElement): HeightGrid {
  const cv = document.createElement('canvas');
  cv.width = 256;
  cv.height = 256;
  const ctx = cv.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, 256, 256);
  const d = ctx.getImageData(0, 0, 256, 256).data;
  const out = new Float32Array(256 * 256);
  for (let i = 0, n = 256 * 256; i < n; i++) {
    out[i] = decode(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]);
  }
  return out;
}

function imageFromBase64(b64: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('dem decode failed'));
    img.src = `data:image/png;base64,${b64}`;
  });
}

// ---------------------------------------------------------------------------
// 批量 DEM 代理：浏览器对同一源只有 6 条 HTTP/1.1 连接，而 S3 单张 Terrarium 瓦片
// 延迟可达 2–3 s；把同一批需求合并成一次 /dem-batch 请求，由 Node 侧并行拉取
// （不受浏览器连接数限制），单瓦片失败不影响同批其它瓦片。
// ---------------------------------------------------------------------------
const BATCH_WAIT_MS = 24;
const BATCH_MAX = 24;
/** 部署到静态站点（nginx 直接托管本地 DEM 瓦片、没有 /dem-batch 接口）时用 VITE_DEM_BATCH=0 构建 */
const BATCH_ENABLED = import.meta.env.VITE_DEM_BATCH !== '0';
let batchBroken = false;
let batchQueue: string[] = [];
let batchTimer = 0;
let batchInFlight: Promise<void> | null = null;
const batchWaiters = new Map<string, { resolve: (img: HTMLImageElement) => void; reject: (e: unknown) => void }[]>();

function flushBatch(): void {
  batchTimer = 0;
  const keys = batchQueue.splice(0, BATCH_MAX);
  if (!keys.length) return;
  const run = async () => {
    let tiles: Record<string, string | null> | null = null;
    try {
      const r = await fetch(`/dem-batch?list=${encodeURIComponent(keys.join(','))}`);
      if (r.ok && (r.headers.get('content-type') ?? '').includes('json')) {
        const j = (await r.json()) as { tiles?: Record<string, string | null> };
        tiles = j.tiles ?? null;
      }
    } catch {
      tiles = null;
    }
    if (!tiles) batchBroken = true; // 没有批量接口：本会话后续直接走单张 /dem/
    for (const key of keys) {
      const waiters = batchWaiters.get(key) ?? [];
      batchWaiters.delete(key);
      const b64 = tiles ? tiles[key] : null;
      if (b64) {
        const img = await imageFromBase64(b64).catch(() => null);
        for (const w of waiters) {
          if (img) w.resolve(img);
          else w.reject(new Error('dem decode failed: ' + key));
        }
      } else {
        // 批量接口不可用或单瓦片失败：回退到单张 /dem 代理（由瓦片任务重试兜底）
        for (const w of waiters) w.reject(new Error('dem batch failed: ' + key));
      }
    }
    // 批量接口不可用后，不再调度剩余队列；必须立刻失败并清空所有等待者，避免瓦片任务永久挂起
    if (batchBroken) {
      for (const key of batchQueue.splice(0)) {
        const waiters = batchWaiters.get(key) ?? [];
        batchWaiters.delete(key);
        for (const w of waiters) w.reject(new Error('dem batch disabled: ' + key));
      }
      batchWaiters.forEach((waiters, key) => {
        for (const w of waiters) w.reject(new Error('dem batch disabled: ' + key));
      });
      batchWaiters.clear();
    }
  };
  batchInFlight = run().finally(() => {
    batchInFlight = null;
    if (batchQueue.length && !batchTimer && !batchBroken) scheduleBatch();
  });
}

function scheduleBatch(): void {
  if (batchTimer) return;
  batchTimer = window.setTimeout(flushBatch, BATCH_WAIT_MS);
}

function fetchDemImage(key: string): Promise<HTMLImageElement> {
  if (!BATCH_ENABLED || batchBroken) return Promise.reject(new Error('dem batch disabled'));
  return new Promise((resolve, reject) => {
    let list = batchWaiters.get(key);
    if (!list) {
      list = [];
      batchWaiters.set(key, list);
    }
    list.push({ resolve, reject });
    if (!batchQueue.includes(key)) batchQueue.push(key);
    scheduleBatch();
  });
}

/** 按需加载一张 Terrarium 高程瓦片（带全局缓存、批量代理与 LRU 淘汰） */
export function getTerrainTile(z: number, x: number, y: number): Promise<HeightGrid> {
  const key = `${z}/${x}/${y}`;
  const hit = terrainCache.get(key);
  if (hit) return hit.promise;

  const entry: TerrainEntry = {
    promise: fetchDemImage(key)
      .catch(() => loadImageRetry(`/dem/${key}.png`, 1))
      .then((img) => {
        const grid = canvasToGrid(img);
        entry.grid = grid;
        return grid;
      })
      .catch((e) => {
        // 不缓存失败结果：删除条目并抛出，由瓦片任务重试，避免把整块地形当成 0 高程
        // 仅在缓存仍指向本次请求时删除，避免误删同 key 后被淘汰/重建的新条目
        if (terrainCache.get(key) === entry) terrainCache.delete(key);
        throw e;
      }),
  };
  terrainCache.set(key, entry);
  terrainOrder.push(key);
  // LRU 淘汰（只淘汰已完成的旧瓦片）
  while (terrainOrder.length > CACHE_MAX) {
    const oldKey = terrainOrder[0];
    const old = terrainCache.get(oldKey);
    if (old && old.grid === undefined) break; // 还在加载，跳过
    terrainOrder.shift();
    terrainCache.delete(oldKey);
  }
  return entry.promise;
}

/** 后台预热一片区域的高程瓦片（不抛出错误） */
export function prefetchTerrain(z: number, x0: number, y0: number, x1: number, y1: number): void {
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      getTerrainTile(z, x, y).catch(() => undefined);
    }
  }
}

/** 同步取已缓存的高程瓦片（未加载返回 null） */
export function peekTerrainTile(z: number, x: number, y: number): HeightGrid | null {
  const e = terrainCache.get(`${z}/${x}/${y}`);
  return e?.grid ?? null;
}

/** 在 256×256 高程网格上做双线性采样，fx/fy 为瓦片内归一化坐标（0..1，fy 向南） */
export function sampleHeightGrid(grid: HeightGrid, fx: number, fy: number): number {
  const px = Math.min(255, Math.max(0, fx * 256 - 0.5));
  const py = Math.min(255, Math.max(0, fy * 256 - 0.5));
  const ix = Math.floor(px);
  const iy = Math.floor(py);
  const ix1 = Math.min(255, ix + 1);
  const iy1 = Math.min(255, iy + 1);
  const tx = px - ix;
  const ty = py - iy;
  const o = iy * 256 + ix;
  const h00 = grid[o];
  const h10 = grid[iy * 256 + ix1];
  const h01 = grid[iy1 * 256 + ix];
  const h11 = grid[iy1 * 256 + ix1];
  return (h00 * (1 - tx) + h10 * tx) * (1 - ty) + (h01 * (1 - tx) + h11 * tx) * ty;
}

/**
 * 加载覆盖「以锚点为中心、±halfSpan」范围的高程采样器（用于构建场地层地形与地物落位）。
 * 瓦片走 getTerrainTile 共享缓存，与球面地形瓦片复用同一份数据。
 */
export async function loadDem(z: number, halfSpan: number, onOne: (label: string) => void): Promise<DemSampler> {
  const nw = localToLonLat(-halfSpan, -halfSpan);
  const se = localToLonLat(halfSpan, halfSpan);
  const tNW = lonLatToTileF(nw.lon, nw.lat, z);
  const tSE = lonLatToTileF(se.lon, se.lat, z);
  const x0 = Math.floor(tNW.x);
  const x1 = Math.floor(tSE.x);
  const y0 = Math.floor(tNW.y);
  const y1 = Math.floor(tSE.y);
  const cols = x1 - x0 + 1;
  const rows = y1 - y0 + 1;

  const list: { x: number; y: number }[] = [];
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) list.push({ x: x0 + i, y: y0 + j });

  let done = 0;
  await runPool(list, 8, async (t) => {
    await getTerrainTile(z, t.x, t.y);
    done++;
    onOne(`地形高程 z${z} ${done}/${list.length}`);
  });

  const heightAt = (lon: number, lat: number): number => {
    const tf = lonLatToTileF(lon, lat, z);
    const tx = Math.floor(tf.x);
    const ty = Math.floor(tf.y);
    const grid = peekTerrainTile(z, tx, ty);
    if (!grid) return 0;
    return sampleHeightGrid(grid, tf.x - tx, tf.y - ty);
  };

  return {
    heightAt,
    heightLocal: (x: number, zz: number) => {
      const ll = localToLonLat(x, zz);
      return heightAt(ll.lon, ll.lat);
    },
    tileCount: list.length,
  };
}
