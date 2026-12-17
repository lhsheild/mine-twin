import * as THREE from 'three/webgpu';
import { SITE } from '../config';
import { fbm2, smoothstep, mix, clamp } from '../util/noise';
import { queryRoad, roadWeight } from './haulRoute';

/** 合成采场/排土场/尾矿库/选厂所需的高程基准（由场地层真实高程推导） */
export interface SiteRefs {
  pitTop: number;
  pitFloor: number;
  waterLevel: number;
  plantBase: number;
  /** 未经道路整平的地面高程（自然地形 + 选厂整平 + 采场台阶 + 排土场 + 尾矿库），供道路纵断面设计使用 */
  groundAt(x: number, z: number): number;
}

/**
 * 合成工程基础地形（不含运输道路）：
 * 采场 10 级台阶、排土场、尾矿库洼地、选厂整平。
 */
export function applySyntheticBase(x: number, z: number, h0: number, refs: SiteRefs): number {
  const { pit, dump, pond, plant } = SITE;
  let h = h0;

  // 选厂工业场地整平：r×0.78 以内完全整平到 plantBase，向外到 r 过渡回自然地形
  const dp = Math.hypot(x - plant.x, z - plant.z) / plant.r;
  if (dp < 1) h = mix(refs.plantBase, h, smoothstep(0.78, 1, dp));

  const rf = Math.sqrt((x / pit.rx) ** 2 + (z / pit.rz) ** 2);
  if (rf < 1) {
    const t = 1 - rf;
    const b = Math.min(pit.benches - 1, Math.floor(t * pit.benches));
    const frac = t * pit.benches - b;
    h = Math.min(h, refs.pitTop - b * pit.benchH - frac * pit.benchH * 0.22);
  }

  const dd = Math.hypot(x - dump.x, z - dump.z) / dump.r;
  if (dd < 1) {
    const lump = 1 + 0.12 * fbm2(x * 0.012, z * 0.012, 2, 11);
    h += dump.h * (1 - smoothstep(0.32, 1.0, dd)) * lump;
  }

  const dw = Math.hypot(x - pond.x, z - pond.z) / pond.r;
  if (dw < 1) h -= pond.depth * (1 - smoothstep(0.5, 1.0, dw));

  return h;
}

/** 对单个点叠加合成工程地形（基础工程 + 运输道路整平带） */
export function applySynthetic(x: number, z: number, h0: number, refs: SiteRefs): number {
  let h = applySyntheticBase(x, z, h0, refs);

  // 运输道路：整个闭环路线（坑内螺旋坡道 + 东帮运输道 + 选厂环线 + 北侧回程）切出连续整平带，
  // 平台内地形被整平为设计路面高程，向外过渡到台阶 / 自然地形
  const road = queryRoad(x, z, refs);
  if (road) {
    const w = roadWeight(road.dist);
    h = h + (road.h - h) * w;
  }

  return h;
}

/**
 * 有真实影像时的顶点乘性色调（接近白色，不改动影像本体）：
 * 采场台阶 → 土黄岩灰；排土场 → 红褐；尾矿库底 → 暗灰绿；厂区 → 水泥灰；道路平台 → 浅色压实土石。
 */
export function siteTintAt(x: number, z: number, h: number, refs: SiteRefs, out: THREE.Color): void {
  const { pit, dump, pond, plant } = SITE;
  out.setRGB(1, 1, 1);

  const dp = Math.hypot(x - plant.x, z - plant.z) / plant.r;
  if (dp < 1) {
    const m = smoothstep(1, 0.72, dp) * 0.75;
    out.setRGB(1 + (0.86 - 1) * m, 1 + (0.9 - 1) * m, 1 + (0.84 - 1) * m);
  }

  const rf = Math.sqrt((x / pit.rx) ** 2 + (z / pit.rz) ** 2);
  if (rf < 1.03) {
    const mask = smoothstep(1.03, 0.95, rf);
    const t = clamp((refs.pitTop - h) / (pit.benches * pit.benchH), 0, 1);
    const r = 0.95 + (0.68 - 0.95) * t;
    const g = 0.86 + (0.58 - 0.86) * t;
    const b = 0.72 + (0.46 - 0.72) * t;
    const benchPos = (t * pit.benches) % 1;
    const edge = 1 - smoothstep(0.0, 0.16, Math.min(benchPos, 1 - benchPos));
    const er = r + (1.0 - r) * edge * 0.5;
    const eg = g + (0.94 - g) * edge * 0.5;
    const eb = b + (0.82 - b) * edge * 0.5;
    out.setRGB(out.r + (er - out.r) * mask, out.g + (eg - out.g) * mask, out.b + (eb - out.b) * mask);
  }

  const dd = Math.hypot(x - dump.x, z - dump.z) / dump.r;
  if (dd < 1) {
    const m = smoothstep(1, 0.62, dd) * 0.85;
    out.setRGB(out.r + (0.92 - out.r) * m, out.g + (0.8 - out.g) * m, out.b + (0.66 - out.b) * m);
  }

  const dw = Math.hypot(x - pond.x, z - pond.z) / pond.r;
  if (dw < 1) {
    const m = smoothstep(1, 0.72, dw) * 0.85;
    out.setRGB(out.r + (0.52 - out.r) * m, out.g + (0.56 - out.g) * m, out.b + (0.5 - out.b) * m);
  }

  // 运输道路整平带：提亮为浅色压实的土石路面（近景另有独立路面面片，此处保证远景仍可辨认路网）
  const road = queryRoad(x, z, refs);
  if (road) {
    const m = roadWeight(road.dist) * 0.9;
    out.setRGB(out.r + (1.55 - out.r) * m, out.g + (1.44 - out.g) * m, out.b + (1.2 - out.b) * m);
  }
}

/** 合成工程影响范围（本地坐标，米）：只在此范围内的瓦片才需要叠加合成地形/色调 */
export const SITE_INFLUENCE = 1100;
