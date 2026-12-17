/**
 * Web Mercator 瓦片数学 + 场地地理锚点 + 分级瓦片块（LOD tier）。
 * 站点：广西平果市附近（约 107.62°E, 23.34°N）。
 * 本地坐标：X 东、Y 上、Z 南，单位米，原点 = 锚点（中心瓦片中心）。
 */
export const R_WORLD = 40075016.686;
export const R_EARTH = 6371000;

/** 天地图浏览器端 key：从环境变量 VITE_TDT_KEY 读取（本地放 .env.local，参考 .env.example；勿提交到仓库） */
export const TIANDITU_KEY = (import.meta.env.VITE_TDT_KEY as string | undefined) ?? '';

export function lonLatToTileF(lon: number, lat: number, z: number) {
  const n = 2 ** z;
  const x = ((lon + 180) / 360) * n;
  const r = (lat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n;
  return { x, y };
}

export function tileFToLonLat(x: number, y: number, z: number) {
  const n = 2 ** z;
  const lon = (x / n) * 360 - 180;
  const mercN = y / n;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - 2 * mercN))) * 180) / Math.PI;
  return { lon, lat };
}

export function metersPerTile(z: number, lat: number) {
  return (R_WORLD * Math.cos((lat * Math.PI) / 180)) / 2 ** z;
}

/** 站点锚点：z=15 中心瓦片的中心 */
const anchorTile = lonLatToTileF(107.619, 23.357, 15);
export const ANCHOR = tileFToLonLat(Math.floor(anchorTile.x) + 0.5, Math.floor(anchorTile.y) + 0.5, 15);

const M_PER_DEG_LAT = 110540;
const mPerDegLon = () => 111320 * Math.cos((ANCHOR.lat * Math.PI) / 180);

export function localToLonLat(x: number, z: number) {
  return { lon: ANCHOR.lon + x / mPerDegLon(), lat: ANCHOR.lat - z / M_PER_DEG_LAT };
}

export function lonLatToLocal(lon: number, lat: number) {
  return { x: (lon - ANCHOR.lon) * mPerDegLon(), z: -(lat - ANCHOR.lat) * M_PER_DEG_LAT };
}

export interface TierBlock {
  z: number;
  N: number;
  x0: number;
  y0: number;
  xMin: number;
  xMax: number;
  zMin: number;
  zMax: number;
  width: number;
  /** 方块中心（本地坐标） */
  cx: number;
  cz: number;
  /** 方块半边长（取东西/南北向较大者，保证为正方形 patch） */
  half: number;
  /** 屏幕填满时对应的相机高度（patch 宽度 / 1.26） */
  sweet: number;
}

const blockCache = new Map<string, TierBlock>();

/** 以锚点为中心、N×N（奇数）张瓦片的方块 */
export function tierBlock(z: number, N: number): TierBlock {
  const key = `${z}_${N}`;
  const hit = blockCache.get(key);
  if (hit) return hit;

  const t = lonLatToTileF(ANCHOR.lon, ANCHOR.lat, z);
  const x0 = Math.floor(t.x) - (N - 1) / 2;
  const y0 = Math.floor(t.y) - (N - 1) / 2;
  const nw = tileFToLonLat(x0, y0, z);
  const se = tileFToLonLat(x0 + N, y0 + N, z);
  const a = lonLatToLocal(nw.lon, nw.lat);
  const b = lonLatToLocal(se.lon, se.lat);
  const width = b.x - a.x;
  const height = b.z - a.z;
  const block: TierBlock = {
    z,
    N,
    x0,
    y0,
    xMin: a.x,
    xMax: b.x,
    zMin: a.z,
    zMax: b.z,
    width,
    cx: (a.x + b.x) / 2,
    cz: (a.z + b.z) / 2,
    half: Math.max(width, height) / 2,
    sweet: width / 1.26,
  };
  blockCache.set(key, block);
  return block;
}

/** 本地坐标 → 某瓦片块内的纹理 UV（0..1，v=0 为南边） */
export function localToBlockUV(x: number, z: number, block: TierBlock) {
  const { lon, lat } = localToLonLat(x, z);
  const tf = lonLatToTileF(lon, lat, block.z);
  return { u: (tf.x - block.x0) / block.N, v: 1 - (tf.y - block.y0) / block.N };
}

const SUBS = ['t0', 't1', 't2', 't3', 't4', 't5', 't6', 't7'];

/**
 * 本地影像瓦片目录（可选）：构建时设 VITE_DOM_BASE=/dom 后，影像/注记改为请求同源
 * /dom/{layer}/{z}/{x}/{y}.png（由 nginx 托管本地瓦片），内网/离线环境不再依赖天地图外网。
 */
const DOM_BASE = ((import.meta.env.VITE_DOM_BASE as string | undefined) ?? '').replace(/\/+$/, '');

/** 影像 / 注记瓦片地址（默认天地图 DataServer；配置 VITE_DOM_BASE 后走本地瓦片） */
export function tdtUrl(layer: 'img_w' | 'cia_w', x: number, y: number, z: number) {
  if (DOM_BASE) return `${DOM_BASE}/${layer}/${z}/${x}/${y}.png`;
  const s = SUBS[(x + y) & 7];
  return `https://${s}.tianditu.gov.cn/DataServer?T=${layer}&x=${x}&y=${y}&l=${z}&tk=${TIANDITU_KEY}`;
}

// ---------------------------------------------------------------------------
// 球面映射：把经纬度变成「以锚点为球面正上方」的本地世界坐标方向
// 世界系：球心 C = (0, -R, 0)，锚点（ANCHOR）位于 (0, 0, 0)。
// 锚点处：+X 东、+Y 天顶、-Z 北（与场地 ENU 一致）。
// ---------------------------------------------------------------------------

const _p0 = (() => {
  const lon = (ANCHOR.lon * Math.PI) / 180;
  const lat = (ANCHOR.lat * Math.PI) / 180;
  return { x: Math.cos(lat) * Math.cos(lon), y: Math.sin(lat), z: -Math.cos(lat) * Math.sin(lon) };
})();
// 旋转轴 k = normalize(p0 × up)，cosθ = p0·up，把 p0 转到 +Y
const _k = (() => {
  const kx = -_p0.z;
  const kz = _p0.x;
  const len = Math.hypot(kx, kz) || 1;
  return { x: kx / len, y: 0, z: kz / len };
})();
const _cos = _p0.y;
const _sin = Math.sqrt(Math.max(0, 1 - _cos * _cos));

/** 经纬度 → 世界系单位方向向量（锚点为 +Y） */
export function lonLatToDir(lon: number, lat: number): { x: number; y: number; z: number } {
  const lo = (lon * Math.PI) / 180;
  const la = (lat * Math.PI) / 180;
  const vx = Math.cos(la) * Math.cos(lo);
  const vy = Math.sin(la);
  const vz = -Math.cos(la) * Math.sin(lo);
  // Rodrigues：v' = v cosθ + (k×v) sinθ + k (k·v)(1-cosθ)
  const kxv = { x: _k.y * vz - _k.z * vy, y: _k.z * vx - _k.x * vz, z: _k.x * vy - _k.y * vx };
  const kdv = _k.x * vx + _k.y * vy + _k.z * vz;
  const c1 = 1 - _cos;
  return {
    x: vx * _cos + kxv.x * _sin + _k.x * kdv * c1,
    y: vy * _cos + kxv.y * _sin + _k.y * kdv * c1,
    z: vz * _cos + kxv.z * _sin + _k.z * kdv * c1,
  };
}

/** 瓦片在球面上的几何信息 */
export interface TileBounds {
  lonW: number;
  lonE: number;
  latN: number;
  latS: number;
  lonC: number;
  latC: number;
}

export function tileBounds(z: number, x: number, y: number): TileBounds {
  const nw = tileFToLonLat(x, y, z);
  const se = tileFToLonLat(x + 1, y + 1, z);
  return {
    lonW: nw.lon,
    lonE: se.lon,
    latN: nw.lat,
    latS: se.lat,
    lonC: (nw.lon + se.lon) / 2,
    latC: (nw.lat + se.lat) / 2,
  };
}
