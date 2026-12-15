import * as THREE from 'three/webgpu';
import { vec3, mix, positionWorld, clamp } from 'three/tsl';

export interface EnvHandles {
  sun: THREE.DirectionalLight;
  hemi: THREE.HemisphereLight;
  sky: THREE.Mesh;
  fog: THREE.Fog;
  fogColor: number;
}

export function createEnvironment(scene: THREE.Scene): EnvHandles {
  const fogColor = 0x7ea2c2;
  const fog = new THREE.Fog(fogColor, 2800, 8400);
  scene.background = new THREE.Color(fogColor);
  scene.fog = fog;

  // 渐变天穹
  const skyMat = new THREE.MeshBasicNodeMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });
  const t = clamp(positionWorld.y.div(2600), 0, 1);
  skyMat.colorNode = mix(vec3(0.5, 0.66, 0.84), vec3(0.1, 0.28, 0.6), t);
  const sky = new THREE.Mesh(new THREE.SphereGeometry(6500, 32, 16), skyMat);
  sky.frustumCulled = false;
  sky.name = 'sky';
  scene.add(sky);

  const hemi = new THREE.HemisphereLight(0xdceaf7, 0x6b5f4c, 0.8);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(0xfff0d8, 2.7);
  sun.position.set(760, 980, 420);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const cam = sun.shadow.camera;
  cam.left = -1300;
  cam.right = 1300;
  cam.top = 1300;
  cam.bottom = -1300;
  cam.near = 100;
  cam.far = 3200;
  sun.shadow.bias = -0.0006;
  sun.shadow.normalBias = 1.5;
  scene.add(sun);
  scene.add(sun.target);

  return { sun, hemi, sky, fog, fogColor };
}
