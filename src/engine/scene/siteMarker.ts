import * as THREE from 'three/webgpu';

export interface SiteMarker {
  group: THREE.Group;
  update(time: number): void;
  setVisible(v: boolean): void;
  setScale(s: number): void;
}

/**
 * 远景时的矿区站点标记：光点 + 竖直光柱 + 脉冲环，位于锚点（球面正上方 (0,0,0)）。
 * 尺寸按 26000 km 视距设计，随相机距离缩放并在靠近时淡出。
 */
export function createSiteMarker(): SiteMarker {
  const group = new THREE.Group();
  group.name = 'site-marker';

  const mat = new THREE.MeshBasicNodeMaterial({ color: 0xff9a3c });
  mat.fog = false;

  const dot = new THREE.Mesh(new THREE.SphereGeometry(135000, 20, 14), mat);
  dot.position.set(0, 60000, 0);
  group.add(dot);

  const beam = new THREE.Mesh(new THREE.CylinderGeometry(22000, 22000, 720000, 8), mat);
  beam.position.set(0, 360000, 0);
  group.add(beam);

  const ringMat = new THREE.MeshBasicNodeMaterial({
    color: 0xffb060,
    transparent: true,
    opacity: 0.8,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  ringMat.fog = false;
  const ring = new THREE.Mesh(new THREE.RingGeometry(250000, 330000, 48), ringMat);
  ring.rotation.x = -Math.PI / 2;
  ring.position.set(0, 20000, 0);
  ring.renderOrder = 60;
  group.add(ring);

  group.visible = false;

  const update = (time: number) => {
    const s = Math.sin(time * 2.6);
    ring.scale.setScalar(1 + 0.25 * s);
    ringMat.opacity = 0.5 + 0.35 * s;
  };

  return {
    group,
    update,
    setVisible(v: boolean) {
      group.visible = v;
    },
    setScale(s: number) {
      group.scale.setScalar(Math.max(0.001, s));
    },
  };
}
