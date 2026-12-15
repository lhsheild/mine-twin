import * as THREE from 'three/webgpu';
import {
  Fn,
  texture3D,
  uniform,
  vec3,
  vec4,
  float,
  Loop,
  max,
  min,
  mix,
  smoothstep,
  step,
  normalize,
  cameraPosition,
  positionWorld,
} from 'three/tsl';
import type { GradeField, OreBounds } from './gradeField';

export interface OreVolume {
  mesh: THREE.Mesh;
  cutHelper: THREE.Group;
  setCutX(x: number): void;
  setOpacity(o: number): void;
  /** 调试用 */
  tex: THREE.Data3DTexture;
}

/**
 * 矿体品位场体渲染（TSL 光线步进）：
 * 背面绘制包围盒 → 片元内求视线与 AABB 交点 → 定步长采样 3D 纹理 → 前向合成。
 * 剖切面：仅保留 x <= cutX 的采样。
 */
export function createOreVolume(field: GradeField, bounds: OreBounds): OreVolume {
  const { minX, maxX, minY, maxY, minZ, maxZ } = bounds;

  const tex = new THREE.Data3DTexture(field.data, field.w, field.h, field.d);
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.UnsignedByteType;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = tex.wrapR = THREE.ClampToEdgeWrapping;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;

  const cutX = uniform(maxX);
  const opacity = uniform(1);

  const boxMin = vec3(minX, minY, minZ);
  const boxMax = vec3(maxX, maxY, maxZ);
  const boxSize = boxMax.sub(boxMin);

  const mat = new THREE.MeshBasicNodeMaterial({
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
  });
  mat.fog = false;

  const STEPS = 72;

  // 光线步进：必须在 Fn 内进行变量赋值（TSL 要求 assign 处于 stack 中）
  const march = Fn(() => {
    const rayDir = normalize(positionWorld.sub(cameraPosition));
    const invDir = vec3(1, 1, 1).div(rayDir);
    const ta = boxMin.sub(cameraPosition).mul(invDir);
    const tb = boxMax.sub(cameraPosition).mul(invDir);
    const tmin = max(max(min(ta.x, tb.x), min(ta.y, tb.y)), min(ta.z, tb.z));
    const tmax = min(min(max(ta.x, tb.x), max(ta.y, tb.y)), max(ta.z, tb.z));
    const tStart = max(tmin, float(0));
    const tEnd = max(tmax, tStart);
    const dt = tEnd.sub(tStart).div(STEPS);

    const acc = vec4(0, 0, 0, 0).toVar();

    Loop(STEPS, ({ i }) => {
      const t = tStart.add(dt.mul(float(i).add(0.5)));
      const p = cameraPosition.add(rayDir.mul(t));
      const uvw = p.sub(boxMin).div(boxSize);
      const s = texture3D(tex, uvw);

      // 剖切：仅保留 x <= cutX 的采样
      const clip = float(1).sub(step(cutX, p.x));
      const ore = smoothstep(0.35, 0.7, s.g).mul(clip);

      // 品位 → 颜色（低品位赭黄 → 高品位砖红）
      const col = mix(vec3(0.86, 0.5, 0.2), vec3(1.0, 0.2, 0.05), smoothstep(0.2, 0.8, s.r));

      const a = ore.mul(0.16).mul(opacity);
      const wgt = float(1).sub(acc.w);
      acc.addAssign(vec4(col.mul(a).mul(wgt), a.mul(wgt)));
    });

    return acc;
  });

  const acc = march();
  mat.colorNode = acc.xyz.div(max(acc.w, 0.0001));
  mat.opacityNode = acc.w;

  const mesh = new THREE.Mesh(new THREE.BoxGeometry(maxX - minX, maxY - minY, maxZ - minZ), mat);
  mesh.position.set((minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2);
  mesh.renderOrder = 30;
  mesh.frustumCulled = false;
  mesh.name = 'ore-volume';

  // 剖切面辅助显示
  const cutHelper = new THREE.Group();
  const quadGeo = new THREE.PlaneGeometry(maxZ - minZ, maxY - minY);
  const quadMat = new THREE.MeshBasicNodeMaterial({
    color: 0x7fe3ff,
    transparent: true,
    opacity: 0.05,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  quadMat.fog = false;
  const quad = new THREE.Mesh(quadGeo, quadMat);
  quad.rotation.y = Math.PI / 2;
  quad.renderOrder = 31;

  const edgeMat = new THREE.LineBasicMaterial({ color: 0x8fe6ff, transparent: true, opacity: 0.65 });
  const edges = new THREE.LineSegments(new THREE.EdgesGeometry(quadGeo), edgeMat);
  edges.rotation.y = Math.PI / 2;
  edges.renderOrder = 32;

  cutHelper.add(quad, edges);
  cutHelper.position.set(maxX, (minY + maxY) / 2, (minZ + maxZ) / 2);
  cutHelper.visible = false;

  const setCutX = (x: number) => {
    cutX.value = x;
    cutHelper.position.x = x;
    cutHelper.visible = x < maxX - 0.5;
  };
  const setOpacity = (o: number) => {
    opacity.value = o;
  };

  return { mesh, cutHelper, setCutX, setOpacity, tex };
}
