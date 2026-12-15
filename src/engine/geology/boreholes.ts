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

export interface BoreholeInfo {
  id: string;
  x: number;
  z: number;
  depth: number;
  grade: number;
}

export interface Boreholes {
  group: THREE.Group;
  list: BoreholeInfo[];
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
    STRATA.forEach((s, si) => {
      const len = s.min + rnd() * (s.max - s.min);
      const mesh = new THREE.Mesh(unitCyl, getMat(s.color));
      mesh.position.set(x, y - len / 2, z);
      mesh.scale.set(1.6, len, 1.6);
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      group.add(mesh);
      y -= len;
      total += len;
      if (si === 2) {
        list.push({ id: `ZK${String(i + 1).padStart(2, '0')}`, x, z, depth: Math.round(total + 60), grade: 42 + rnd() * 20 });
      }
    });
  }

  return { group, list };
}
