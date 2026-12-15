import * as THREE from 'three/webgpu';
import * as BufferGeometryUtils from 'three/addons/utils/BufferGeometryUtils.js';
import { sampleHeight, type TerrainData } from '../terrain/heightfield';
import { TRUCK_ROUTE } from '../terrain/haulRoute';

export interface TruckSystem {
  mesh: THREE.InstancedMesh;
  count: number;
  update(dt: number): void;
}

/** 地表高度查询（本地坐标 x, z → 高程，米） */
export type GroundFn = (x: number, z: number) => number;

function paint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    arr[i * 3] = c.r;
    arr[i * 3 + 1] = c.g;
    arr[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

function buildTruckGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  const bed = new THREE.BoxGeometry(3.6, 2.6, 5.4);
  bed.translate(0, 3.3, -1.3);
  parts.push(paint(bed, 0xd2692b));

  const load = new THREE.BoxGeometry(3.0, 0.7, 4.6);
  load.translate(0, 4.8, -1.3);
  parts.push(paint(load, 0xa8482a));

  const cab = new THREE.BoxGeometry(3.2, 2.5, 2.4);
  cab.translate(0, 2.7, 2.5);
  parts.push(paint(cab, 0xe9e4d6));

  const wheelPos: [number, number][] = [
    [1.9, 2.2],
    [-1.9, 2.2],
    [1.9, -0.4],
    [-1.9, -0.4],
    [1.9, -2.5],
    [-1.9, -2.5],
  ];
  for (const [wx, wz] of wheelPos) {
    const w = new THREE.CylinderGeometry(1.0, 1.0, 0.8, 10);
    w.rotateZ(Math.PI / 2);
    w.translate(wx, 1.0, wz);
    parts.push(paint(w, 0x2a2c2e));
  }

  const merged = BufferGeometryUtils.mergeGeometries(parts, false);
  if (!merged) throw new Error('truck geometry merge failed');
  return merged;
}

const SCALE = 1.5;
/** 六轮接地点在车身局部坐标下的 (前向 z, 右向 x)（世界尺度，米；轮底在 y=0） */
const WHEEL_POINTS: [number, number][] = [
  [2.2 * SCALE, 1.9 * SCALE],
  [2.2 * SCALE, -1.9 * SCALE],
  [-0.4 * SCALE, 1.9 * SCALE],
  [-0.4 * SCALE, -1.9 * SCALE],
  [-2.5 * SCALE, 1.9 * SCALE],
  [-2.5 * SCALE, -1.9 * SCALE],
];
const WHEELBASE = (2.2 + 2.5) * SCALE;

/**
 * 矿卡：路线只定义 XZ 平面轨迹（TRUCK_ROUTE，与地形里的运输道路开挖共用同一份），
 * 高度/俯仰/侧倾每帧从「当前实际渲染的地表」在六个车轮接地点采样后做最小二乘平面拟合：
 * - 平面 y = a + b·前向 + c·右向 → 车身高度 a、俯仰 -atan(b)、侧倾 atan(c)；
 * - 车轮底部在模型 y=0，车身原点直接落在拟合平面上（贴地，不飘不陷）；
 * - 高度与姿态用一阶低通平滑（等效悬挂，时间常数约 45 ms），抵消瓦片 LOD 切换时的细微跳变；
 * - 坡度对车速做轻微重力调制（上坡减速、下坡略快）。
 */
export function createTrucks(terrain: TerrainData, count = 20, ground?: GroundFn): TruckSystem {
  const g: GroundFn = ground ?? ((x, z) => sampleHeight(terrain, x, z));

  // 路线（仅 XZ；y 留 0，由地表采样决定）
  const pts = TRUCK_ROUTE.map(([x, z]) => new THREE.Vector3(x, 0, z));

  const curve = new THREE.CatmullRomCurve3(pts, true, 'centripetal', 0.5);
  curve.arcLengthDivisions = 1000;
  const length = curve.getLength();

  const geo = buildTruckGeometry();
  const mat = new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.72, metalness: 0.12 });
  const mesh = new THREE.InstancedMesh(geo, mat, count);
  mesh.castShadow = true;
  mesh.receiveShadow = false;
  mesh.name = 'trucks';
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;

  const states = Array.from({ length: count }, (_, i) => ({
    t: (i / count + (i % 3) * 0.013) % 1,
    baseSpeed: 9.5 + ((i * 37) % 30) / 10,
    speed: 9.5 + ((i * 37) % 30) / 10,
    y: 0,
    pitch: 0,
    roll: 0,
    init: false,
  }));

  const dummy = new THREE.Object3D();
  const pos = new THREE.Vector3();
  const tan = new THREE.Vector3();
  const qYaw = new THREE.Quaternion();
  const qPitch = new THREE.Quaternion();
  const qRoll = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const right = new THREE.Vector3(1, 0, 0);
  const fwd = new THREE.Vector3(0, 0, 1);

  const update = (dt: number) => {
    // 悬挂/贴地平滑系数（时间常数约 45 ms，与帧率无关）
    const k = 1 - Math.exp(-Math.max(0, dt) * 22);
    for (let i = 0; i < count; i++) {
      const s = states[i];
      curve.getPointAt(s.t, pos);
      curve.getTangentAt(s.t, tan);
      const hl = Math.hypot(tan.x, tan.z) || 1;
      const fx = tan.x / hl;
      const fz = tan.z / hl;
      const yaw = Math.atan2(fx, fz);
      // 车身本地 +X（右侧）在世界中的方向
      const rx = Math.cos(yaw);
      const rz = -Math.sin(yaw);
      const x = pos.x;
      const z = pos.z;

      // 六轮接地点采样渲染地表，最小二乘拟合平面 y = a + b·f + c·r
      let n = 0;
      let sumY = 0;
      let sumF = 0;
      let sumR = 0;
      let sumFF = 0;
      let sumRR = 0;
      let sumFR = 0;
      let sumFY = 0;
      let sumRY = 0;
      let hFront = 0;
      let hRear = 0;
      for (const [f, r] of WHEEL_POINTS) {
        const h = g(x + fx * f + rx * r, z + fz * f + rz * r);
        n++;
        sumY += h;
        sumF += f;
        sumR += r;
        sumFF += f * f;
        sumRR += r * r;
        sumFR += f * r;
        sumFY += f * h;
        sumRY += r * h;
        if (f > 0) hFront += h * 0.5;
        else if (f < -2) hRear += h * 0.5;
      }
      // 正规方程（3×3）显式求解
      const A = n;
      const B = sumF;
      const C = sumR;
      const D = sumFF;
      const E = sumFR;
      const F = sumRR;
      const det = A * (D * F - E * E) - B * (B * F - E * C) + C * (B * E - D * C);
      let a = 0;
      let b = 0;
      let c = 0;
      if (Math.abs(det) > 1e-6) {
        const y1 = sumY;
        const y2 = sumFY;
        const y3 = sumRY;
        a = (y1 * (D * F - E * E) - B * (y2 * F - E * y3) + C * (y2 * E - D * y3)) / det;
        b = (A * (y2 * F - E * y3) - y1 * (B * F - E * C) + C * (B * y3 - y2 * C)) / det;
        c = (A * (D * y3 - y2 * E) - B * (B * y3 - y2 * C) + y1 * (B * E - D * C)) / det;
      } else {
        a = sumY / n;
      }
      const targetY = a;
      const targetPitch = -Math.atan(b);
      const targetRoll = Math.atan(c);

      if (!s.init) {
        s.y = targetY;
        s.pitch = targetPitch;
        s.roll = targetRoll;
        s.init = true;
      } else {
        s.y += (targetY - s.y) * k;
        s.pitch += (targetPitch - s.pitch) * k;
        s.roll += (targetRoll - s.roll) * k;
      }

      // 重力沿坡分量：上坡减速、下坡略快
      const slope = (hFront - hRear) / WHEELBASE;
      const targetSpeed = s.baseSpeed * THREE.MathUtils.clamp(1 - slope * 1.4, 0.55, 1.25);
      s.speed += (targetSpeed - s.speed) * Math.min(1, dt * 2);
      s.t = (s.t + (s.speed * dt) / length) % 1;

      qYaw.setFromAxisAngle(up, yaw);
      qPitch.setFromAxisAngle(right, s.pitch);
      qRoll.setFromAxisAngle(fwd, s.roll);
      dummy.position.set(x, s.y + 0.02, z);
      dummy.quaternion.copy(qYaw).multiply(qPitch).multiply(qRoll);
      dummy.scale.setScalar(SCALE);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  };

  update(0);

  return { mesh, count, update };
}
