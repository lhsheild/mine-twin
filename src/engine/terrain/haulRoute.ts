import * as THREE from 'three/webgpu';
import { SITE } from '../config';
import { smoothstep } from '../util/noise';
import type { SiteRefs } from './siteFeatures';

/**
 * 矿区运输路线（XZ 控制点，闭环）：
 * 坑底螺旋上行 → 东帮运输道 → 破碎站/选厂环线 → 北侧回程 → 西帮螺旋下行回坑底。
 * 矿车（trucks.ts）、合成地形里的「运输道路开挖 / 整平」（siteFeatures.ts）
 * 与路面面片（scene/roads.ts）共用这一份路线。
 */
export const TRUCK_ROUTE: [number, number][] = (() => {
  const pts: [number, number][] = [];
  // 坑底螺旋上行
  for (let i = 0; i <= 9; i++) {
    const u = i / 9;
    const th = -0.6 + u * 1.75 * Math.PI;
    const r = 80 + u * 280;
    pts.push([Math.cos(th) * r, Math.sin(th) * r * 0.8]);
  }
  // 东帮运输道
  pts.push([430, -110], [470, -150]);
  // 选厂环线
  pts.push([570, -140], [690, -125], [745, -10], [735, 100], [645, 172], [520, 182]);
  // 北侧回程
  pts.push([300, 212], [80, 250], [-140, 250], [-330, 190]);
  // 西帮螺旋下行
  for (let i = 1; i <= 7; i++) {
    const u = i / 7;
    const th = 2.58 - u * 2.05 * Math.PI;
    const r = 372 - u * 288;
    pts.push([Math.cos(th) * r, Math.sin(th) * r * 0.8]);
  }
  return pts;
})();

/** 地形上的道路平台（整平带）：半宽内地形被整平为路面高程，向外过渡到自然地形/台阶 */
export const ROAD_HALF = 15;
export const ROAD_FADE = 26;

/** 路面面片（压实的碎石路面）：铺装半宽（14 m 宽双车道）、路肩外缘 */
export const ROAD_PAVED = 7.0;
export const ROAD_SHOULDER = 8.4;
/** 路面面片相对道路平台高程的抬升（矿车贴地采样需加此值，车轮落在面片上） */
export const ROAD_LIFT = 0.5;

export interface RoadQuery {
  /** 到路线中心线的水平距离（m） */
  dist: number;
  /** 路面设计高程（该处中心线高程，沿路线线性插值） */
  h: number;
  /** 相对行进方向的横向偏移（m，右为正） */
  lat: number;
  /** 沿路线的弧长（m） */
  s: number;
}

/** 路线采样线（地形开挖、路面面片、路肩与警示桩共用） */
export interface RoadLine {
  n: number;
  xs: Float32Array;
  zs: Float32Array;
  /** 路面设计高程（采场内为光滑锥面坡道，采场外为沿路线平滑后的纵断面 + 与采场边缘的衔接） */
  hs: Float32Array;
  /** 单位切向（行进方向） */
  tx: Float32Array;
  tz: Float32Array;
  /** 采场归一化半径（<1 为采场内） */
  rf: Float32Array;
  spacing: number;
  length: number;
  cell: number;
  grid: Map<number, number[]>;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

const keyOf = (cx: number, cz: number) => cx * 73856093 + cz * 19349663;

let roadCache: { key: string; road: RoadLine } | null = null;

/**
 * 构建整条运输道路的采样线与设计高程（惰性、按 SiteRefs 缓存）。
 * - 采场内：路面高程取光滑锥面 pitFloor + (pitTop - pitFloor) * rf —— 沿螺旋路线连续下行，
 *   相当于在 10 级台阶之间切出一条连续下坡的运输坡道；
 * - 采场外（东帮运输道 - 选厂环线 - 北侧回程）：取自然地面（含选厂整平）沿路线 ±85 m 加权平滑后的纵断面，
 *   并在与采场相接的两端按 180 m 平滑过渡回采场边缘高程，形成连续的出坑/入坑坡道。
 */
function getRoad(refs: SiteRefs): RoadLine {
  const key = `${refs.pitTop.toFixed(2)}|${refs.pitFloor.toFixed(2)}|${refs.plantBase.toFixed(2)}`;
  if (roadCache && roadCache.key === key) return roadCache.road;

  const { pit } = SITE;
  const curve = new THREE.CatmullRomCurve3(
    TRUCK_ROUTE.map(([x, z]) => new THREE.Vector3(x, 0, z)),
    true,
    'centripetal',
    0.5,
  );
  curve.arcLengthDivisions = 3000;
  const N = 1800;
  const length = curve.getLength();
  const spacing = length / N;
  const pt = new THREE.Vector3();
  const tg = new THREE.Vector3();

  const xs = new Float32Array(N);
  const zs = new Float32Array(N);
  const tx = new Float32Array(N);
  const tz = new Float32Array(N);
  const rf = new Float32Array(N);
  const raw = new Float64Array(N);
  const inPit = new Uint8Array(N);

  for (let i = 0; i < N; i++) {
    const u = i / N;
    curve.getPointAt(u, pt);
    curve.getTangentAt(u, tg);
    xs[i] = pt.x;
    zs[i] = pt.z;
    const hl = Math.hypot(tg.x, tg.z) || 1;
    tx[i] = tg.x / hl;
    tz[i] = tg.z / hl;
    const r = Math.sqrt((pt.x / pit.rx) ** 2 + (pt.z / pit.rz) ** 2);
    rf[i] = r;
    if (r <= 1.0) {
      inPit[i] = 1;
      raw[i] = refs.pitFloor + (refs.pitTop - refs.pitFloor) * r;
    } else {
      raw[i] = refs.groundAt(pt.x, pt.z);
    }
  }

  // 1) 采场外路段：自然地面纵断面沿路线 ±85 m 三角加权平滑（去掉 DEM 噪声与台阶抖动）
  const W = Math.max(4, Math.round(85 / spacing));
  const gs = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    if (inPit[i]) {
      gs[i] = raw[i];
      continue;
    }
    let s = 0;
    let c = 0;
    for (let d = -W; d <= W; d++) {
      const j = (i + d + N) % N;
      if (inPit[j]) continue;
      const w = 1 - Math.abs(d) / (W + 1);
      s += raw[j] * w;
      c += w;
    }
    gs[i] = c > 0 ? s / c : raw[i];
  }

  // 2) 采场外路段与采场相接的两端：保持与采场边缘高程连续，按 180 m 平滑过渡回平滑纵断面。
  //    路线（北侧回程）会贴着采场北帮在椭圆内外多次进出，因此逐段处理所有「连续采场外段」。
  const hs = new Float32Array(N);
  for (let i = 0; i < N; i++) hs[i] = inPit[i] ? raw[i] : gs[i];
  const JUNCTION = 180;
  // 找一个采场内的起点，再沿环形扫描出所有连续段
  let s0 = 0;
  for (let i = 0; i < N; i++) {
    if (inPit[i]) {
      s0 = i;
      break;
    }
  }
  let k = s0;
  for (let scanned = 0; scanned < N; ) {
    if (inPit[k]) {
      k = (k + 1) % N;
      scanned++;
      continue;
    }
    // 连续采场外段
    const run: number[] = [];
    while (!inPit[k] && run.length < N) {
      run.push(k);
      k = (k + 1) % N;
      scanned++;
    }
    const n = run.length;
    if (n === 0) continue;
    const hStart = raw[(run[0] - 1 + N) % N];
    const hEnd = raw[(run[n - 1] + 1) % N];
    const offS = hStart - gs[run[0]];
    const offE = hEnd - gs[run[n - 1]];
    for (let j = 0; j < n; j++) {
      const wS = 1 - smoothstep(0, JUNCTION, j * spacing);
      const wE = 1 - smoothstep(0, JUNCTION, (n - 1 - j) * spacing);
      hs[run[j]] = gs[run[j]] + offS * wS + offE * wE;
    }
  }

  // 3) 空间网格（cell 24 m；查询时取所在格候选，±1 格覆盖 26 m 过渡带）
  const cell = 24;
  const grid = new Map<number, number[]>();
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < N; i++) {
    if (xs[i] < minX) minX = xs[i];
    if (xs[i] > maxX) maxX = xs[i];
    if (zs[i] < minZ) minZ = zs[i];
    if (zs[i] > maxZ) maxZ = zs[i];
    const gx = Math.floor(xs[i] / cell);
    const gz = Math.floor(zs[i] / cell);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const k = keyOf(gx + dx, gz + dz);
        let list = grid.get(k);
        if (!list) {
          list = [];
          grid.set(k, list);
        }
        list.push(i);
      }
    }
  }

  const road: RoadLine = { n: N, xs, zs, hs, tx, tz, rf, spacing, length, cell, grid, minX, maxX, minZ, maxZ };
  roadCache = { key, road };
  return road;
}

/** 获取路线采样线（供路面面片 / 路肩 / 警示桩构建使用） */
export function getRoadLine(refs: SiteRefs): RoadLine {
  return getRoad(refs);
}

const _q: RoadQuery = { dist: Infinity, h: 0, lat: 0, s: 0 };

/** 查询 (x,z) 到运输道路中心线的距离与路面高程（超出影响范围返回 null） */
export function queryRoad(x: number, z: number, refs: SiteRefs): RoadQuery | null {
  const road = getRoad(refs);
  if (x < road.minX - ROAD_FADE || x > road.maxX + ROAD_FADE || z < road.minZ - ROAD_FADE || z > road.maxZ + ROAD_FADE) {
    return null;
  }
  const list = road.grid.get(keyOf(Math.floor(x / road.cell), Math.floor(z / road.cell)));
  if (!list || !list.length) return null;

  const n = road.n;
  let best = ROAD_FADE * ROAD_FADE;
  let bestI = -1;
  let bestT = 0;
  let bestPx = 0;
  let bestPz = 0;
  for (let k = 0; k < list.length; k++) {
    const i = list[k];
    const j = i + 1 === n ? 0 : i + 1;
    const ax = road.xs[i];
    const az = road.zs[i];
    const dx = road.xs[j] - ax;
    const dz = road.zs[j] - az;
    const len2 = dx * dx + dz * dz;
    if (len2 < 1e-8) continue;
    let t = ((x - ax) * dx + (z - az) * dz) / len2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const px = ax + dx * t;
    const pz = az + dz * t;
    const d2 = (x - px) * (x - px) + (z - pz) * (z - pz);
    if (d2 < best) {
      best = d2;
      bestI = i;
      bestT = t;
      bestPx = px;
      bestPz = pz;
    }
  }
  if (bestI < 0) return null;
  const j = bestI + 1 === n ? 0 : bestI + 1;
  const h = road.hs[bestI] + (road.hs[j] - road.hs[bestI]) * bestT;
  _q.dist = Math.sqrt(best);
  _q.h = h;
  _q.lat = (x - bestPx) * -road.tz[bestI] + (z - bestPz) * road.tx[bestI];
  _q.s = ((bestI + bestT) * road.spacing) % road.length;
  return _q;
}

/** 道路对地形的权重（1 = 完全平台高程，0 = 无影响） */
export function roadWeight(dist: number): number {
  return 1 - smoothstep(ROAD_HALF, ROAD_FADE, dist);
}
