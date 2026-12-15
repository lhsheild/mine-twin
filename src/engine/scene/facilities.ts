import * as THREE from 'three/webgpu';
import { SITE } from '../config';
import { sampleHeight, type TerrainData } from '../terrain/heightfield';

interface BoxDef {
  w: number;
  h: number;
  d: number;
  x: number;
  z: number;
  color: number;
  rotY?: number;
  yBase?: number;
}

export function createFacilities(terrain: TerrainData): THREE.Group {
  const group = new THREE.Group();
  group.name = 'facilities';

  const matCache = new Map<number, THREE.MeshStandardNodeMaterial>();
  const getMat = (color: number, rough = 0.8, metal = 0.05) => {
    const key = color * 1000 + Math.round(rough * 100);
    let m = matCache.get(key);
    if (!m) {
      m = new THREE.MeshStandardNodeMaterial({ color, roughness: rough, metalness: metal });
      matCache.set(key, m);
    }
    return m;
  };

  const addBox = (b: BoxDef) => {
    const base = b.yBase ?? sampleHeight(terrain, b.x, b.z);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(b.w, b.h, b.d), getMat(b.color));
    mesh.position.set(b.x, base + b.h / 2, b.z);
    if (b.rotY) mesh.rotation.y = b.rotY;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  };

  const addCylinder = (r: number, h: number, x: number, z: number, color: number, yBase?: number) => {
    const base = yBase ?? sampleHeight(terrain, x, z);
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, 28), getMat(color, 0.55, 0.2));
    mesh.position.set(x, base + h / 2, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  };

  const P = SITE.plant;

  // 破碎站
  addBox({ w: 46, h: 28, d: 36, x: P.x - 78, z: P.z - 66, color: 0x8f9aa3, rotY: 0.1 });

  // 主厂房 + 屋面
  addBox({ w: 100, h: 26, d: 52, x: P.x + 52, z: P.z + 12, color: 0xb9c2c8 });
  addBox({ w: 104, h: 3, d: 56, x: P.x + 52, z: P.z + 12, color: 0x3e5a78, yBase: sampleHeight(terrain, P.x + 52, P.z + 12) + 26 });

  // 输送廊道（破碎站 → 主厂房）
  const x1 = P.x - 78, z1 = P.z - 66;
  const x2 = P.x + 52, z2 = P.z + 12;
  const len = Math.hypot(x2 - x1, z2 - z1);
  const gallery = addBox({
    w: len,
    h: 4.5,
    d: 9,
    x: (x1 + x2) / 2,
    z: (z1 + z2) / 2,
    color: 0x7d8892,
    rotY: -Math.atan2(z2 - z1, x2 - x1),
    yBase: sampleHeight(terrain, (x1 + x2) / 2, (z1 + z2) / 2) + 22,
  });
  gallery.castShadow = true;

  // 浓密池
  addCylinder(22, 12, P.x - 16, P.z - 132, 0x9fb0b8);
  addCylinder(22, 12, P.x + 42, P.z - 132, 0x9fb0b8);

  // 仓库
  addBox({ w: 66, h: 14, d: 34, x: P.x + 118, z: P.z - 78, color: 0xc9c2b0 });

  // 办公区
  addBox({ w: 40, h: 16, d: 16, x: P.x + 70, z: P.z + 96, color: 0xe3e0d6 });
  addBox({ w: 40, h: 16, d: 16, x: P.x + 116, z: P.z + 96, color: 0xe3e0d6 });
  addBox({ w: 16, h: 11, d: 28, x: P.x + 150, z: P.z + 96, color: 0xd8d2c2 });

  // 尾矿库水面
  const pond = SITE.pond;
  const waterMat = new THREE.MeshStandardNodeMaterial({
    color: 0x3c7c88,
    roughness: 0.16,
    metalness: 0.35,
    transparent: true,
    opacity: 0.88,
  });
  const water = new THREE.Mesh(new THREE.CircleGeometry(pond.r * 0.99, 56), waterMat);
  water.rotation.x = -Math.PI / 2;
  water.position.set(pond.x, terrain.waterLevel, pond.z);
  water.receiveShadow = true;
  water.name = 'tailings-water';
  group.add(water);

  return group;
}
