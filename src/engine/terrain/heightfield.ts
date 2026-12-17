import { SITE } from '../config';
import { fbm2, smoothstep, mix, clamp } from '../util/noise';
import { localToLonLat } from '../geo/mercator';
import type { DemSampler } from '../geo/dem';
import { applySynthetic, applySyntheticBase, type SiteRefs } from './siteFeatures';

export interface TerrainData {
  size: number;
  half: number;
  step: number;
  /** patch 中心（本地坐标）；场地层为 (0, 0) */
  cx: number;
  cz: number;
  heights: Float32Array;
  /** 尾矿库水面高程 */
  waterLevel: number;
  /** 采场顶面（采场中心自然高程） */
  pitTop: number;
  /** 采场底面 */
  pitFloor: number;
  /** 选厂整平基准高程 */
  plantBase: number;
  source: 'dem' | 'procedural';
}

export interface TerrainOptions {
  half?: number;
  grid?: number;
  /** 是否叠加合成采场/排土场/尾矿库/选厂 */
  synthetic?: boolean;
  cx?: number;
  cz?: number;
}

/** 无 DEM 时的程序化回退地形（喀斯特丘陵） */
function proceduralBase(x: number, z: number): number {
  const { plateau } = SITE;
  const d = Math.hypot(x, z);
  const outer = smoothstep(620, 1500, d);
  const ridge = Math.abs(fbm2(x * 0.0017, z * 0.0017, 4, 7));
  return plateau + ridge * 92 * outer + fbm2(x * 0.005, z * 0.005, 3, 3) * 6 * (0.35 + 0.65 * outer);
}

/** 场地层的合成地形基准（供球面瓦片叠加同一套合成工程时复用） */
export function siteRefsFor(dem: DemSampler | null): SiteRefs {
  const { pit, pond, plant } = SITE;
  const base = (x: number, z: number): number => {
    if (!dem) return proceduralBase(x, z);
    const ll = localToLonLat(x, z);
    return dem.heightAt(ll.lon, ll.lat);
  };
  const pitTop = base(0, 0);
  const refs: SiteRefs = {
    pitTop,
    pitFloor: pitTop - pit.benches * pit.benchH,
    waterLevel: base(pond.x, pond.z) - pond.drop,
    plantBase: base(plant.x, plant.z) + 2,
    groundAt: () => 0,
  };
  // 道路纵断面设计用的「无道路」地面高程（自然地形 + 选厂整平 + 采场台阶 + 排土场 + 尾矿库）
  refs.groundAt = (x: number, z: number) => applySyntheticBase(x, z, base(x, z), refs);
  return refs;
}

/**
 * 真实地形 + 合成采场（同步生成，高程采样器由调用方加载）：
 * 1) 以采场中心自然高程为顶面，向下开挖 10 级台阶；
 * 2) 叠加排土场、尾矿库洼地、选厂整平。
 * 场地层（用于地物落位与相机视点）由此生成；球面瓦片在 z≥14 且靠近场地时叠加同一套合成工程。
 */
export function buildTerrain(dem: DemSampler | null, opts: TerrainOptions = {}): TerrainData {
  const half = opts.half ?? SITE.half;
  const grid = opts.grid ?? SITE.grid;
  const synthetic = opts.synthetic ?? true;
  const cx = opts.cx ?? 0;
  const cz = opts.cz ?? 0;
  const size = grid + 1;
  const step = (half * 2) / grid;

  const sampleBase = (x: number, z: number): number => {
    if (!dem) return proceduralBase(x, z);
    const ll = localToLonLat(x, z);
    return dem.heightAt(ll.lon, ll.lat);
  };

  const refs = siteRefsFor(dem);
  const heights = new Float32Array(size * size);

  for (let iz = 0; iz < size; iz++) {
    const z = cz - half + iz * step;
    for (let ix = 0; ix < size; ix++) {
      const x = cx - half + ix * step;
      let h = sampleBase(x, z);
      if (synthetic) h = applySynthetic(x, z, h, refs);
      heights[iz * size + ix] = h;
    }
  }

  return {
    size,
    half,
    step,
    cx,
    cz,
    heights,
    waterLevel: refs.waterLevel,
    pitTop: refs.pitTop,
    pitFloor: refs.pitFloor,
    plantBase: refs.plantBase,
    source: dem ? 'dem' : 'procedural',
  };
}

/** 双线性采样地形高程 */
export function sampleHeight(t: TerrainData, x: number, z: number): number {
  const fx = clamp((x - t.cx + t.half) / t.step, 0, t.size - 1.001);
  const fz = clamp((z - t.cz + t.half) / t.step, 0, t.size - 1.001);
  const ix = Math.floor(fx);
  const iz = Math.floor(fz);
  const tx = fx - ix;
  const tz = fz - iz;
  const h00 = t.heights[iz * t.size + ix];
  const h10 = t.heights[iz * t.size + ix + 1];
  const h01 = t.heights[(iz + 1) * t.size + ix];
  const h11 = t.heights[(iz + 1) * t.size + ix + 1];
  return mix(mix(h00, h10, tx), mix(h01, h11, tx), tz);
}
