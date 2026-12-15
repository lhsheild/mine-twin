import * as THREE from 'three/webgpu';
import { SITE } from '../config';
import { smoothstep } from '../util/noise';
import type { SiteRefs } from './siteFeatures';

/**
 * 矿区运输路线（XZ 控制点，闭环）：
 * 坑底螺旋上行 → 东帮运输道 → 破碎站/选厂环线 → 北侧回程 → 西帮螺旋下行回坑底。
 * 矿车（trucks.ts）与合成地形里的「运输道路开挖」（siteFeatures.ts）共用这一份路线。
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

/** 道路半宽（完全按路面高度）与边坡过渡外缘（米） */
export const ROAD_HALF = 5.5;
export const ROAD_FADE = 13;

interface RoadQuery {
  dist: number;
  h: number;
}

interface RoadCorridor {
  /** 采样点（仅采场范围内）：x, z, h, 切向 tx, tz */
  xs: Float32Array;
  zs: Float32Array;
  hs: Float32Array;
  /** 每段起点累计弧长，用于沿路插值 */
  cell: number;
  grid: Map<number, number[]>;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

const keyOf = (cx: number, cz: number) => cx * 73856093 + cz * 19349663;

let roadCache: { key: string; road: RoadCorridor } | null = null;

/**
 * 构建采场内运输道路走廊（惰性、按 SiteRefs 缓存）。
 * 路面高程取「光滑锥面」 pitFloor + (pitTop - pitFloor) * rf：沿螺旋路线连续无台阶，
 * 相当于在 10 级台阶之间切出一条连续下行的运输坡道（真实露天矿的盘山坡道）。
 */
function getRoad(refs: SiteRefs): RoadCorridor {
  const key = `${refs.pitTop.toFixed(2)}|${refs.pitFloor.toFixed(2)}`;
  if (roadCache && roadCache.key === key) return roadCache.road;

  const { pit } = SITE;
  const curve = new THREE.CatmullRomCurve3(
    TRUCK_ROUTE.map(([x, z]) => new THREE.Vector3(x, 0, z)),
    true,
    'centripetal',
    0.5,
  );
  const N = 1200;
  const pts = curve.getSpacedPoints(N);
  const xs: number[] = [];
  const zs: number[] = [];
  const hs: number[] = [];
  const cell = 24;
  const grid = new Map<number, number[]>();
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < N; i++) {
    const p = pts[i];
    const rf = Math.sqrt((p.x / pit.rx) ** 2 + (p.z / pit.rz) ** 2);
    if (rf > 1.02) continue; // 采场外为自然地形，无需开挖道路
    const h = refs.pitFloor + (refs.pitTop - refs.pitFloor) * Math.min(1, rf);
    const idx = xs.length;
    xs.push(p.x);
    zs.push(p.z);
    hs.push(h);
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minZ = Math.min(minZ, p.z);
    maxZ = Math.max(maxZ, p.z);
    const gx = Math.floor(p.x / cell);
    const gz = Math.floor(p.z / cell);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const k = keyOf(gx + dx, gz + dz);
        let list = grid.get(k);
        if (!list) {
          list = [];
          grid.set(k, list);
        }
        list.push(idx);
      }
    }
  }

  const road: RoadCorridor = {
    xs: Float32Array.from(xs),
    zs: Float32Array.from(zs),
    hs: Float32Array.from(hs),
    cell,
    grid,
    minX,
    maxX,
    minZ,
    maxZ,
  };
  roadCache = { key, road };
  return road;
}

const _q: RoadQuery = { dist: Infinity, h: 0 };

/** 查询 (x,z) 到运输道路中心线的距离与路面高程（超出采场或过远返回 null） */
export function queryRoad(x: number, z: number, refs: SiteRefs): RoadQuery | null {
  const road = getRoad(refs);
  if (x < road.minX - ROAD_FADE || x > road.maxX + ROAD_FADE || z < road.minZ - ROAD_FADE || z > road.maxZ + ROAD_FADE) {
    return null;
  }
  const gx = Math.floor(x / road.cell);
  const gz = Math.floor(z / road.cell);
  const list = road.grid.get(keyOf(gx, gz));
  if (!list || !list.length) return null;

  let best = ROAD_FADE * ROAD_FADE;
  let bestI = -1;
  let bestT = 0;
  // 在候选点与其前后相邻点构成的线段上求最近投影，并沿路插值高程
  const seen = new Set<number>();
  for (const i of list) {
    for (const j of [i, (i + 1) % road.xs.length]) {
      const segKey = i * 100000 + j;
      if (seen.has(segKey)) continue;
      seen.add(segKey);
      const ax = road.xs[i];
      const az = road.zs[i];
      const bx = road.xs[j];
      const bz = road.zs[j];
      const dx = bx - ax;
      const dz = bz - az;
      const len2 = dx * dx + dz * dz;
      if (len2 < 1e-6) continue;
      let t = ((x - ax) * dx + (z - az) * dz) / len2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const px = ax + dx * t;
      const pz = az + dz * t;
      const d2 = (x - px) * (x - px) + (z - pz) * (z - pz);
      if (d2 < best) {
        best = d2;
        bestI = i;
        bestT = t;
      }
    }
  }
  if (bestI < 0) return null;
  const j = (bestI + 1) % road.xs.length;
  _q.dist = Math.sqrt(best);
  _q.h = road.hs[bestI] + (road.hs[j] - road.hs[bestI]) * bestT;
  return _q;
}

/** 道路对地形的权重（1 = 完全路面，0 = 无影响） */
export function roadWeight(dist: number): number {
  return 1 - smoothstep(ROAD_HALF, ROAD_FADE, dist);
}
