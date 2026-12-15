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
}

/** 对单个点叠加合成工程地形（采场 10 级台阶、排土场、尾矿库洼地、选厂整平） */
export function applySynthetic(x: number, z: number, h0: number, refs: SiteRefs): number {
  const { pit, dump, pond, plant } = SITE;
  let h = h0;

  const dp = Math.hypot(x - plant.x, z - plant.z) / plant.r;
  if (dp < 1) h = mix(refs.plantBase, h, smoothstep(0.55, 1, dp));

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

  // 运输道路：沿矿卡路线在台阶之间切出连续下行的盘山坡道（路面光滑无台阶，矿车贴地行驶）
  const road = queryRoad(x, z, refs);
  if (road && road.dist < 13) {
    const w = roadWeight(road.dist);
    h = h + (road.h - h) * w;
  }

  return h;
}

/**
 * 有真实影像时的顶点乘性色调（接近白色，不改动影像本体）：
 * 采场台阶 → 土黄岩灰；排土场 → 红褐；尾矿库底 → 暗灰绿；厂区 → 水泥灰。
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

  // 运输道路：比周围岩面更亮的灰白路面
  const road = queryRoad(x, z, refs);
  if (road && road.dist < 13) {
    const m = roadWeight(road.dist) * 0.7;
    out.setRGB(out.r + (1.16 - out.r) * m, out.g + (1.12 - out.g) * m, out.b + (1.02 - out.b) * m);
  }
}

/** 合成工程影响范围（本地坐标，米）：只在此范围内的瓦片才需要叠加合成地形/色调 */
export const SITE_INFLUENCE = 1100;
