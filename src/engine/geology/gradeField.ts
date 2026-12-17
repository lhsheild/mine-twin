import { SITE, GRADE_RANGE } from '../config';
import { fbm3, smoothstep, clamp } from '../util/noise';
import type { TerrainData } from '../terrain/heightfield';

export interface OreBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

/** 矿体品位场包围盒：水平固定，纵向跟随采场底高程（矿体位于采场底以下） */
export function oreBoundsFor(terrain: TerrainData): OreBounds {
  const { minX, maxX, minZ, maxZ } = SITE.ore;
  return {
    minX,
    maxX,
    minY: terrain.pitFloor - 140,
    maxY: terrain.pitFloor + 10,
    minZ,
    maxZ,
  };
}

export interface GradeField {
  data: Uint8Array;
  w: number;
  h: number;
  d: number;
  stats: {
    oreVolume: number;
    oreTons: number;
    avgGrade: number;
    maxGrade: number;
  };
}

interface Lens {
  cx: number;
  cz: number;
  /** 相对采场底面的高程偏移 */
  dy: number;
  rx: number;
  ry: number;
  rz: number;
  rot: number;
  amp: number;
  base: number;
}

/** 合成矿体：3 个沿 NE 向延伸的似层状透镜体（桂西堆积型铝土矿的简化隐喻） */
const LENSES: Lens[] = [
  { cx: -90, cz: 20, dy: -48, rx: 235, ry: 26, rz: 112, rot: 0.5, amp: 25, base: 41 },
  { cx: 130, cz: -70, dy: -72, rx: 175, ry: 20, rz: 92, rot: 0.45, amp: 23, base: 40 },
  { cx: -30, cz: 110, dy: -96, rx: 195, ry: 18, rz: 96, rot: 0.55, amp: 21, base: 39 },
];

/**
 * 生成 3D 品位场纹理（RGBA8）：
 *  R = Al2O3 品位（35% ~ 70% 归一化）
 *  G = 矿层掩码（铝土矿层）
 *  B = 噪声（着色扰动）
 */
export function buildGradeField(bounds: OreBounds): GradeField {
  const { minX, maxX, minY, maxY, minZ, maxZ } = bounds;
  const { w, h, d } = SITE.oreRes;
  const data = new Uint8Array(w * h * d * 4);
  const pitFloor = maxY - 10;

  const sx = (maxX - minX) / w;
  const sy = (maxY - minY) / h;
  const sz = (maxZ - minZ) / d;
  const voxelVol = sx * sy * sz;

  let oreVoxels = 0;
  let gradeSum = 0;
  let maxGrade = 0;

  const rotC = LENSES.map((L) => ({ c: Math.cos(L.rot), s: Math.sin(L.rot) }));

  for (let iz = 0; iz < d; iz++) {
    const z = minZ + (iz + 0.5) * sz;
    for (let iy = 0; iy < h; iy++) {
      const y = minY + (iy + 0.5) * sy;
      for (let ix = 0; ix < w; ix++) {
        const x = minX + (ix + 0.5) * sx;

        let mask = 0;
        let grade = 0;
        for (let li = 0; li < LENSES.length; li++) {
          const L = LENSES[li];
          const dx = x - L.cx;
          const dz = z - L.cz;
          const c = rotC[li].c;
          const s = rotC[li].s;
          const u = dx * c + dz * s;
          const v = -dx * s + dz * c;
          const cy = pitFloor + L.dy;
          const q = (u / L.rx) ** 2 + ((y - cy) / L.ry) ** 2 + (v / L.rz) ** 2;
          const e = Math.exp(-q * 1.15);
          mask = Math.max(mask, smoothstep(0.42, 0.8, e));
          grade = Math.max(grade, L.base + L.amp * smoothstep(0.15, 0.85, e));
        }

        // 品位扰动 + 矿层掩码约束
        grade += fbm3(x * 0.012, y * 0.03, z * 0.012, 3, 5) * 4.2;
        const oreMask = mask * smoothstep(43, 47, grade);
        const noise = fbm3(x * 0.02, y * 0.05, z * 0.02, 2, 9) * 0.5 + 0.5;

        const o = (iz * h + iy) * w + ix;
        const gNorm = clamp((grade - GRADE_RANGE.min) / (GRADE_RANGE.max - GRADE_RANGE.min), 0, 1);
        data[o * 4 + 0] = Math.round(gNorm * 255);
        data[o * 4 + 1] = Math.round(clamp(oreMask, 0, 1) * 255);
        data[o * 4 + 2] = Math.round(clamp(noise, 0, 1) * 255);
        data[o * 4 + 3] = 255;

        if (oreMask > 0.5) {
          oreVoxels++;
          gradeSum += grade;
          if (grade > maxGrade) maxGrade = grade;
        }
      }
    }
  }

  const oreVolume = oreVoxels * voxelVol;
  const oreTons = oreVolume * 2.4; // 矿石体重 2.4 t/m³
  const avgGrade = oreVoxels > 0 ? gradeSum / oreVoxels : 0;

  return { data, w, h, d, stats: { oreVolume, oreTons, avgGrade, maxGrade } };
}
