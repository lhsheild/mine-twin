import * as THREE from 'three/webgpu';
import { SITE } from '../config';
import { mulberry32 } from '../util/noise';
import { sampleHeight, type TerrainData } from '../terrain/heightfield';

interface Stratum {
  name: string;
  min: number;
  max: number;
  color: number;
}

/** 简化地层柱：第四系覆盖层 → 黏土岩 → 铝土矿层 → 灰岩基岩 */
const STRATA: Stratum[] = [
  { name: '第四系覆盖层', min: 4, max: 7, color: 0x9a7b52 },
  { name: '黏土岩', min: 18, max: 26, color: 0xa89574 },
  { name: '铝土矿层', min: 13, max: 21, color: 0xd9572b },
  { name: '灰岩基岩', min: 55, max: 85, color: 0x76858a },
];

const ORE_STRATUM = 2;

export interface BoreholeStrata {
  name: string;
  thickness: number;
  color: string;
}

export interface BoreholeGradePoint {
  /** 孔深（米） */
  depth: number;
  /** Al₂O₃ 品位（%） */
  grade: number;
}

export interface BoreholeInfo {
  index: number;
  id: string;
  /** 孔口本地坐标（X 东 / Z 南，米） */
  x: number;
  z: number;
  /** 孔口标高（米） */
  top: number;
  /** 孔深（米） */
  depth: number;
  /** 铝土矿层平均品位 Al₂O₃（%） */
  grade: number;
  /** 矿层顶 / 底埋深（米） */
  oreFrom: number;
  oreTo: number;
  oreThickness: number;
  strata: BoreholeStrata[];
  /** 沿孔深的品位采样点（0..depth） */
  profile: BoreholeGradePoint[];
}

export interface Boreholes {
  group: THREE.Group;
  list: BoreholeInfo[];
}

const hex = (c: number) => `#${c.toString(16).padStart(6, '0')}`;

/** 合成沿孔深的品位曲线：矿层内高品位（均值 = grade），上下围岩低品位 */
function buildProfile(depth: number, oreFrom: number, oreTo: number, grade: number, seed: number): BoreholeGradePoint[] {
  const rnd = mulberry32(seed);
  const n = 17;
  const pts: BoreholeGradePoint[] = [];
  const oreVals: number[] = [];
  for (let k = 0; k < n; k++) {
    const d = (k / (n - 1)) * depth;
    let g: number;
    if (d >= oreFrom && d <= oreTo) {
      g = grade + Math.sin((d - oreFrom) * 0.45 + seed) * 6 + (rnd() - 0.5) * 8;
      g = Math.max(36, Math.min(70, g));
      oreVals.push(g);
    } else {
      const distEdge = d < oreFrom ? oreFrom - d : d - oreTo;
      g = 4 + rnd() * 6;
      if (distEdge < 6) {
        // 靠近矿层边界时向矿层品位过渡（矿化渐变）
        const t = 1 - distEdge / 6;
        g = g + (grade * 0.55 - g) * t * 0.6;
      }
    }
    pts.push({ depth: +d.toFixed(1), grade: +g.toFixed(1) });
  }
  // 让矿层内采样均值贴近该孔平均品位
  if (oreVals.length) {
    const mean = oreVals.reduce((a, b) => a + b, 0) / oreVals.length;
    const shift = grade - mean;
    for (const p of pts) {
      if (p.depth >= oreFrom && p.depth <= oreTo) {
        p.grade = +Math.max(35, Math.min(70, p.grade + shift)).toFixed(1);
      }
    }
  }
  return pts;
}

export function createBoreholes(terrain: TerrainData): Boreholes {
  const rnd = mulberry32(20261215);
  const group = new THREE.Group();
  group.name = 'boreholes';

  const unitCyl = new THREE.CylinderGeometry(1, 1, 1, 8);
  const mats = new Map<number, THREE.MeshStandardNodeMaterial>();
  const getMat = (color: number) => {
    let m = mats.get(color);
    if (!m) {
      m = new THREE.MeshStandardNodeMaterial({ color, roughness: 0.8, metalness: 0.05 });
      mats.set(color, m);
    }
    return m;
  };

  const list: BoreholeInfo[] = [];
  const { pit } = SITE;

  for (let i = 0; i < 42; i++) {
    const ang = rnd() * Math.PI * 2;
    const rr = Math.sqrt(rnd()) * 0.92;
    const x = Math.cos(ang) * pit.rx * rr;
    const z = Math.sin(ang) * pit.rz * rr;
    const top = sampleHeight(terrain, x, z);

    let y = top;
    let total = 0;
    const strata: BoreholeStrata[] = [];
    let oreFrom = 0;
    let oreTo = 0;
    STRATA.forEach((s, si) => {
      const len = s.min + rnd() * (s.max - s.min);
      const mesh = new THREE.Mesh(unitCyl, getMat(s.color));
      mesh.position.set(x, y - len / 2, z);
      mesh.scale.set(1.6, len, 1.6);
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.userData.holeIndex = i;
      group.add(mesh);
      strata.push({ name: s.name, thickness: +len.toFixed(1), color: hex(s.color) });
      if (si === ORE_STRATUM) {
        oreFrom = total;
        oreTo = total + len;
      }
      y -= len;
      total += len;
    });

    const grade = +(42 + rnd() * 20).toFixed(1);
    list.push({
      index: i,
      id: `ZK${String(i + 1).padStart(2, '0')}`,
      x,
      z,
      top: +top.toFixed(1),
      depth: +total.toFixed(1),
      grade,
      oreFrom: +oreFrom.toFixed(1),
      oreTo: +oreTo.toFixed(1),
      oreThickness: +(oreTo - oreFrom).toFixed(1),
      strata,
      profile: buildProfile(total, oreFrom, oreTo, grade, 1000 + i * 17),
    });
  }

  return { group, list };
}
