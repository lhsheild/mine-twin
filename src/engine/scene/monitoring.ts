import * as THREE from 'three/webgpu';
import { SITE } from '../config';
import { sampleHeight, type TerrainData } from '../terrain/heightfield';
import type { SensorState, Simulator, SensorStatus } from '../sim/simulator';

const STATUS_COLOR: Record<SensorStatus, number> = {
  ok: 0x36c26b,
  warn: 0xf2a93b,
  danger: 0xe5484d,
};

export interface MonitoringSystem {
  group: THREE.Group;
  update(time: number): void;
}

interface SensorVisual {
  id: string;
  sensor: SensorState;
  lastStatus: SensorStatus;
  head: THREE.MeshStandardNodeMaterial;
  ring: THREE.Mesh;
  ringMat: THREE.MeshBasicNodeMaterial;
}

export function createMonitoring(terrain: TerrainData, sim: Simulator): MonitoringSystem {
  const group = new THREE.Group();
  group.name = 'monitoring';

  const poleGeo = new THREE.CylinderGeometry(0.8, 0.8, 11, 8);
  const poleMat = new THREE.MeshStandardNodeMaterial({ color: 0xcbd3d9, roughness: 0.5, metalness: 0.4 });
  const headGeo = new THREE.SphereGeometry(2.6, 16, 12);
  const ringGeo = new THREE.RingGeometry(10, 13.5, 40);

  const { pit, pond, plant } = SITE;

  const positions: Record<string, [number, number]> = {};
  const slopeIds = ['GNSS-01', 'GNSS-02', 'GNSS-03', 'GNSS-04', 'GNSS-05', 'GNSS-06'];
  const angles = [15, 75, 135, 195, 255, 315];
  slopeIds.forEach((id, i) => {
    const a = (angles[i] * Math.PI) / 180;
    positions[id] = [Math.cos(a) * pit.rx * 1.05, Math.sin(a) * pit.rz * 1.05];
  });
  positions['WL-01'] = [pond.x + pond.r * 0.55, pond.z + pond.r * 0.22];
  positions['DUS-01'] = [plant.x - 95, plant.z + 78];
  positions['NOI-01'] = [plant.x - 30, plant.z + 132];

  const visuals: SensorVisual[] = [];

  for (const s of sim.sensors) {
    const [x, z] = positions[s.id] ?? [0, 0];
    const y = sampleHeight(terrain, x, z);

    const g = new THREE.Group();
    g.position.set(x, y, z);

    const pole = new THREE.Mesh(poleGeo, poleMat);
    pole.position.y = 5.5;
    pole.castShadow = true;
    g.add(pole);

    const headMat = new THREE.MeshStandardNodeMaterial({
      color: STATUS_COLOR[s.status],
      roughness: 0.4,
      metalness: 0.1,
      emissive: STATUS_COLOR[s.status],
      emissiveIntensity: 0.55,
    });
    const head = new THREE.Mesh(headGeo, headMat);
    head.position.y = 12.5;
    g.add(head);

    const ringMat = new THREE.MeshBasicNodeMaterial({
      color: 0xe5484d,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    ringMat.fog = false;
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.8;
    ring.visible = false;
    ring.renderOrder = 40;
    g.add(ring);

    group.add(g);
    visuals.push({ id: s.id, sensor: s, lastStatus: s.status, head: headMat, ring, ringMat });
  }

  // 撤离路线：坑底 → 螺旋上行 → 东帮运输道 → 办公区集合点
  const evacPts: THREE.Vector3[] = [];
  for (let i = 0; i <= 8; i++) {
    const u = i / 8;
    const th = -0.3 + u * 1.6 * Math.PI;
    const r = 60 + u * 300;
    const x = Math.cos(th) * r;
    const z = Math.sin(th) * r * 0.8;
    evacPts.push(new THREE.Vector3(x, sampleHeight(terrain, x, z) + 4, z));
  }
  const tail: [number, number][] = [
    [430, 30],
    [500, 70],
    [560, 100],
    [615, 125],
    [632, 150],
  ];
  for (const [x, z] of tail) evacPts.push(new THREE.Vector3(x, sampleHeight(terrain, x, z) + 4, z));

  const evacCurve = new THREE.CatmullRomCurve3(evacPts, false, 'centripetal', 0.5);
  const evacMat = new THREE.MeshBasicNodeMaterial({ color: 0x35ff9a, transparent: true, opacity: 0.85 });
  evacMat.fog = false;
  const evacMesh = new THREE.Mesh(new THREE.TubeGeometry(evacCurve, 220, 1.9, 6, false), evacMat);
  evacMesh.visible = false;
  evacMesh.renderOrder = 42;
  group.add(evacMesh);

  const pulseMat = new THREE.MeshBasicNodeMaterial({ color: 0xd8ffe9 });
  pulseMat.fog = false;
  const pulse = new THREE.Mesh(new THREE.SphereGeometry(5, 14, 10), pulseMat);
  pulse.visible = false;
  pulse.renderOrder = 44;
  group.add(pulse);

  const update = (time: number) => {
    for (const v of visuals) {
      // Simulator 原地更新同一批 SensorState，直接持引用即可，避免每帧 find 闭包与重复写颜色
      const status = v.sensor.status;
      if (status !== v.lastStatus) {
        v.lastStatus = status;
        const c = STATUS_COLOR[status];
        v.head.color.setHex(c);
        v.head.emissive.setHex(c);
      }
      const danger = status === 'danger';
      v.ring.visible = danger;
      if (danger) {
        const pulse = Math.sin(time * 5.5);
        v.ring.scale.setScalar(1 + 0.28 * pulse);
        v.ringMat.opacity = 0.55 + 0.3 * pulse;
      }
    }

    const alarm = sim.alarm != null;
    evacMesh.visible = alarm;
    pulse.visible = alarm;
    if (alarm) {
      const t = (time * 0.16) % 1;
      evacCurve.getPointAt(t, pulse.position);
    }
  };

  return { group, update };
}
