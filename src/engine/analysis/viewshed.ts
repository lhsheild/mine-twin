import * as THREE from 'three/webgpu';
import {
  Break,
  Fn,
  If,
  Loop,
  clamp,
  float,
  floor,
  instanceIndex,
  instancedArray,
  int,
  mix,
  select,
  uniform,
} from 'three/tsl';
import { SITE } from '../config';
import { sampleHeight, type TerrainData } from '../terrain/heightfield';

/**
 * 通视分析 / 监测布点（WebGPU compute，WebGL2 走 CPU 兜底）
 *
 * - 通视分析：给定观察点，对分析网格的每个格子做视线步进（视线高度线性插值 vs 地形双线性采样），
 *   输出可视掩码；GPU 路径用 TSL compute 每个格子一个 invocation，CPU 路径用同一套采样逻辑。
 * - 监测布点：在采场边缘取 24 个候选点，逐个计算对「采场边坡」格子的可视覆盖，
 *   用贪心最大覆盖（带最小间距约束）选出 K 个监测点，给出边坡覆盖率。
 * - 可视化：可视域半透明覆盖层（绿=可视 / 红=遮挡）+ 观察点/目标点标记 + 通视射线 + 布点编号标记。
 */

export interface AnalysisPoint {
  x: number;
  z: number;
  h: number;
}

export interface ViewshedResult {
  visible: number;
  total: number;
  /** 0..1 */
  coverage: number;
  ms: number;
  backend: 'WebGPU' | 'CPU';
}

export interface PlacementPoint extends AnalysisPoint {
  /** 该点新增覆盖的边坡格子数 */
  gain: number;
}

export interface PlacementResult {
  /** 选出的观测站（全站仪基准站）位置 */
  station: AnalysisPoint | null;
  /** 0..1 观测站可通视的边坡格子占比 */
  stationCoverage: number;
  points: PlacementPoint[];
  /** 0..1 监测覆盖率（与观测站通视且在有效监测半径内） */
  coverage: number;
  slopeCells: number;
  ms: number;
  backend: 'WebGPU' | 'CPU';
}

export interface LosResult {
  visible: boolean;
  dist: number;
}

export interface AnalysisSystem {
  group: THREE.Group;
  /** 设置观察点并计算可视域（返回统计；null 表示清除） */
  setObserver(p: AnalysisPoint | null): Promise<ViewshedResult | null>;
  /** 设置目标点，更新通视射线并返回是否通视 */
  setTarget(p: AnalysisPoint | null): LosResult | null;
  /** 自动监测布点 */
  computePlacement(count?: number): Promise<PlacementResult>;
  clearViewshed(): void;
  clearPlacement(): void;
  /** 强制 CPU 路径（测试兜底用） */
  setForceCPU(v: boolean): void;
  dispose(): void;
}

const N_FINE = 257; // 分析网格（≈ 22 m 格距，可视域与布点共用）
const EYE_HEIGHT = 2.0; // 观察点眼高（米）
const TARGET_HEIGHT = 1.5; // 目标点高（米）
const BLOCK_EPS = 0.6; // 遮挡判定容差（米）
const OVERLAY_LIFT = 1.5; // 可视域覆盖层相对地形的抬升（米）
const CANDIDATE_RING = 24; // 采场边缘候选点数
const MIN_SEP = 100; // 布点最小间距（米）
const MONITOR_RADIUS = 150; // 单点有效监测半径（米，只统计此范围内的边坡格子）
const DEFAULT_K = 6;

// ---------------------------------------------------------------------------
// 高程分析网格（从场地高程场双线性采样）
// ---------------------------------------------------------------------------
class HeightGrid {
  readonly N: number;
  readonly cell: number;
  readonly originX: number;
  readonly originZ: number;
  readonly data: Float32Array;

  constructor(terrain: TerrainData, N: number) {
    this.N = N;
    const half = SITE.half;
    this.originX = -half;
    this.originZ = -half;
    this.cell = (2 * half) / (N - 1);
    const d = new Float32Array(N * N);
    for (let iz = 0; iz < N; iz++) {
      const z = this.originZ + iz * this.cell;
      for (let ix = 0; ix < N; ix++) {
        const x = this.originX + ix * this.cell;
        d[iz * N + ix] = sampleHeight(terrain, x, z);
      }
    }
    this.data = d;
  }

  /** 双线性高程采样（与 GPU kernel 内采样公式一致） */
  heightAt(x: number, z: number): number {
    const n = this.N;
    let gx = (x - this.originX) / this.cell;
    let gz = (z - this.originZ) / this.cell;
    gx = gx < 0 ? 0 : gx > n - 1.001 ? n - 1.001 : gx;
    gz = gz < 0 ? 0 : gz > n - 1.001 ? n - 1.001 : gz;
    const ix = Math.floor(gx);
    const iz = Math.floor(gz);
    const fx = gx - ix;
    const fz = gz - iz;
    const o = iz * n + ix;
    const h00 = this.data[o];
    const h10 = this.data[o + 1];
    const h01 = this.data[o + n];
    const h11 = this.data[o + n + 1];
    return (h00 * (1 - fx) + h10 * fx) * (1 - fz) + (h01 * (1 - fx) + h11 * fx) * fz;
  }
}

// ---------------------------------------------------------------------------
// CPU 兜底：与 GPU kernel 相同的视线步进逻辑
// ---------------------------------------------------------------------------
function viewshedCPU(grid: HeightGrid, obs: AnalysisPoint, eyeH: number, out: Float32Array): void {
  const n = grid.N;
  const cell = grid.cell;
  const data = grid.data;
  const ox = grid.originX;
  const oz = grid.originZ;
  const ox0 = obs.x;
  const oz0 = obs.z;
  const h0 = grid.heightAt(ox0, oz0) + eyeH;
  const stepLen = cell * 0.8;
  const maxIdx = n - 1.001;
  for (let iz = 0; iz < n; iz++) {
    const tz = oz + iz * cell;
    for (let ix = 0; ix < n; ix++) {
      const tx = ox + ix * cell;
      const idx = iz * n + ix;
      const dx = tx - ox0;
      const dz = tz - oz0;
      const dist = Math.sqrt(dx * dx + dz * dz);
      if (dist < cell * 0.75) {
        out[idx] = 1;
        continue;
      }
      const th = data[idx];
      const steps = Math.max(2, Math.ceil(dist / stepLen));
      let vis = 1;
      for (let k = 1; k < steps; k++) {
        const t = k / steps;
        const sx = ox0 + dx * t;
        const sz = oz0 + dz * t;
        let gx = (sx - ox) / cell;
        let gz = (sz - oz) / cell;
        gx = gx < 0 ? 0 : gx > maxIdx ? maxIdx : gx;
        gz = gz < 0 ? 0 : gz > maxIdx ? maxIdx : gz;
        const i0 = gx | 0;
        const j0 = gz | 0;
        const fx = gx - i0;
        const fz = gz - j0;
        const o = j0 * n + i0;
        const h = (data[o] * (1 - fx) + data[o + 1] * fx) * (1 - fz) + (data[o + n] * (1 - fx) + data[o + n + 1] * fx) * fz;
        const lineY = h0 + (th - h0) * t;
        if (h > lineY + BLOCK_EPS) {
          vis = 0;
          break;
        }
      }
      out[idx] = vis;
    }
  }
}

// ---------------------------------------------------------------------------
// GPU compute：TSL kernel（每个格子一个 invocation）
// ---------------------------------------------------------------------------
class GpuViewshed {
  private heightsBuf: any = null;
  private resultBuf: any = null;
  private kernel: any = null;
  private built = false;
  private obsX = uniform(0);
  private obsZ = uniform(0);
  private obsH = uniform(0);
  private tail: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(private grid: HeightGrid) {}

  /** 串行化 GPU compute：复用的 uniform / 结果缓冲不能被并发请求覆盖 */
  run(renderer: THREE.WebGPURenderer, obs: AnalysisPoint): Promise<Float32Array> {
    const task = this.tail.then(() => this.runNow(renderer, obs));
    this.tail = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  dispose(): void {
    this.disposed = true;
    (this.heightsBuf as { dispose?: () => void } | null)?.dispose?.();
    (this.resultBuf as { dispose?: () => void } | null)?.dispose?.();
    this.heightsBuf = null;
    this.resultBuf = null;
    this.kernel = null;
    this.built = false;
  }

  private build(): void {
    if (this.built) return;
    const grid = this.grid;
    const N = grid.N;
    const heights = instancedArray(new Float32Array(grid.data), 'float');
    const result = instancedArray(new Float32Array(N * N), 'float');
    const obsX = this.obsX;
    const obsZ = this.obsZ;
    const obsH = this.obsH;
    const kernel = Fn(() => {
      const n = int(N);
      const cell = float(grid.cell);
      const ox = float(grid.originX);
      const oz = float(grid.originZ);
      const id = int(instanceIndex);
      const ix = id.mod(n);
      const iz = id.div(n);
      const idx = iz.mul(n).add(ix);
      const tx = ox.add(float(ix).mul(cell));
      const tz = oz.add(float(iz).mul(cell));
      const th = heights.element(idx);
      const dx = tx.sub(obsX);
      const dz = tz.sub(obsZ);
      const dist = dx.mul(dx).add(dz.mul(dz)).sqrt();
      const vis = float(1).toVar();
      If(dist.greaterThan(cell.mul(0.75)), () => {
        const stepLen = cell.mul(0.8);
        const steps = int(dist.div(stepLen).ceil().add(1.0));
        const blocked = float(0).toVar();
        Loop(steps, ({ i }) => {
          const t = float(int(i).add(1)).div(float(steps));
          const sx = obsX.add(dx.mul(t));
          const sz = obsZ.add(dz.mul(t));
          const gx = clamp(sx.sub(ox).div(cell), float(0), float(N - 1.001));
          const gz = clamp(sz.sub(oz).div(cell), float(0), float(N - 1.001));
          const x0 = floor(gx);
          const z0 = floor(gz);
          const fx = gx.sub(x0);
          const fz = gz.sub(z0);
          const i0 = int(x0);
          const j0 = int(z0);
          const o = j0.mul(n).add(i0);
          const h00 = heights.element(o);
          const h10 = heights.element(o.add(1));
          const h01 = heights.element(o.add(n));
          const h11 = heights.element(o.add(n).add(1));
          const h = mix(mix(h00, h10, fx), mix(h01, h11, fx), fz);
          const lineY = obsH.add(th.sub(obsH).mul(t));
          If(h.greaterThan(lineY.add(BLOCK_EPS)), () => {
            blocked.assign(1);
            Break();
          });
        });
        vis.assign(select(blocked.lessThan(0.5), float(1), float(0)));
      });
      result.element(id).assign(vis);
    })().compute(N * N);
    this.heightsBuf = heights;
    this.resultBuf = result;
    this.kernel = kernel;
    this.built = true;
  }

  private async runNow(renderer: THREE.WebGPURenderer, obs: AnalysisPoint): Promise<Float32Array> {
    if (this.disposed) throw new Error('analysis disposed');
    this.build();
    this.obsX.value = obs.x;
    this.obsZ.value = obs.z;
    this.obsH.value = this.grid.heightAt(obs.x, obs.z) + EYE_HEIGHT;
    await renderer.computeAsync(this.kernel);
    if (this.disposed) throw new Error('analysis disposed');
    const ab = (await renderer.getArrayBufferAsync(this.resultBuf.value)) as ArrayBuffer;
    return new Float32Array(ab.slice(0));
  }
}

// ---------------------------------------------------------------------------
// 分析系统（可视化 + GPU/CPU 调度）
// ---------------------------------------------------------------------------
export function createAnalysis(terrain: TerrainData, renderer: THREE.WebGPURenderer, parent: THREE.Object3D): AnalysisSystem {
  const group = new THREE.Group();
  group.name = 'analysis';
  parent.add(group);

  const fine = new HeightGrid(terrain, N_FINE);
  const gpuFine = new GpuViewshed(fine);
  let forceCPU = false;
  let disposed = false;
  let viewSeq = 0;
  let placementSeq = 0;

  const isWebGPU = () => !forceCPU && !!(renderer.backend as { isWebGPUBackend?: boolean })?.isWebGPUBackend;

  // ---------------- 可视域覆盖层 ----------------
  const texData = new Uint8Array(N_FINE * N_FINE * 4);
  const overlayTex = new THREE.DataTexture(texData, N_FINE, N_FINE, THREE.RGBAFormat, THREE.UnsignedByteType);
  overlayTex.minFilter = THREE.LinearFilter;
  overlayTex.magFilter = THREE.LinearFilter;
  overlayTex.colorSpace = THREE.SRGBColorSpace;
  overlayTex.flipY = false;
  overlayTex.needsUpdate = true;

  const overlayGeo = (() => {
    const n = N_FINE;
    const cell = fine.cell;
    const pos = new Float32Array(n * n * 3);
    const uv = new Float32Array(n * n * 2);
    const idx = new Uint32Array((n - 1) * (n - 1) * 6);
    for (let iz = 0; iz < n; iz++) {
      for (let ix = 0; ix < n; ix++) {
        const k = iz * n + ix;
        pos[k * 3] = fine.originX + ix * cell;
        pos[k * 3 + 1] = fine.data[k] + OVERLAY_LIFT;
        pos[k * 3 + 2] = fine.originZ + iz * cell;
        uv[k * 2] = ix / (n - 1);
        uv[k * 2 + 1] = iz / (n - 1);
      }
    }
    let p = 0;
    for (let iz = 0; iz < n - 1; iz++) {
      for (let ix = 0; ix < n - 1; ix++) {
        const a = iz * n + ix;
        const b = a + 1;
        const c = a + n;
        const d = c + 1;
        idx[p++] = a;
        idx[p++] = c;
        idx[p++] = b;
        idx[p++] = b;
        idx[p++] = c;
        idx[p++] = d;
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    return g;
  })();

  const overlayMat = new THREE.MeshBasicNodeMaterial({
    map: overlayTex,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  overlayMat.fog = false;
  const overlay = new THREE.Mesh(overlayGeo, overlayMat);
  overlay.name = 'viewshed-overlay';
  overlay.renderOrder = 26;
  overlay.visible = false;
  overlay.frustumCulled = false;
  group.add(overlay);

  // ---------------- 观察点 / 目标点 / 通视射线 ----------------
  const mkMat = (color: number, opacity = 1) => {
    const m = new THREE.MeshBasicNodeMaterial({ color, transparent: opacity < 1, opacity, depthWrite: opacity >= 1 });
    m.fog = false;
    return m;
  };
  const poleGeo = new THREE.CylinderGeometry(2.2, 2.2, 1, 10);
  poleGeo.translate(0, 0.5, 0); // 底在原点，向上延伸
  const ringGeo = new THREE.RingGeometry(13, 17, 36);
  ringGeo.rotateX(-Math.PI / 2);
  const beamGeo = new THREE.CylinderGeometry(1, 1, 1, 8, 1, true);
  beamGeo.translate(0, 0.5, 0);
  const dotGeo = new THREE.SphereGeometry(5.5, 14, 10);

  const obsMat = mkMat(0xffb060);
  const tgtMat = mkMat(0x5fd3ff);
  const obsGroup = new THREE.Group();
  const obsPole = new THREE.Mesh(poleGeo, obsMat);
  const obsRing = new THREE.Mesh(ringGeo, obsMat);
  const obsDot = new THREE.Mesh(dotGeo, obsMat);
  obsGroup.add(obsPole, obsRing, obsDot);
  obsGroup.visible = false;
  obsGroup.renderOrder = 62;
  group.add(obsGroup);

  const tgtGroup = new THREE.Group();
  const tgtRing = new THREE.Mesh(ringGeo, tgtMat);
  tgtRing.scale.setScalar(0.8);
  const tgtDot = new THREE.Mesh(dotGeo, tgtMat);
  tgtDot.scale.setScalar(0.8);
  tgtGroup.add(tgtRing, tgtDot);
  tgtGroup.visible = false;
  group.add(tgtGroup);

  const beamVisMat = mkMat(0x3ecf7a);
  const beamBlkMat = mkMat(0xff5b5b);
  const beam = new THREE.Mesh(beamGeo, beamVisMat);
  beam.visible = false;
  beam.renderOrder = 61;
  beam.frustumCulled = false;
  group.add(beam);

  const _up = new THREE.Vector3(0, 1, 0);
  const _a = new THREE.Vector3();
  const _b = new THREE.Vector3();
  const _d = new THREE.Vector3();
  const setBeam = (from: THREE.Vector3, to: THREE.Vector3) => {
    _d.copy(to).sub(from);
    const len = _d.length();
    if (len < 0.01) {
      beam.visible = false;
      return;
    }
    beam.position.copy(from);
    beam.quaternion.setFromUnitVectors(_up, _d.multiplyScalar(1 / len));
    beam.scale.set(2.2, len, 2.2);
    beam.visible = true;
  };

  // ---------------- 布点标记 ----------------
  const placeGroup = new THREE.Group();
  placeGroup.visible = false;
  group.add(placeGroup);
  const placeMat = mkMat(0x5fd3ff);
  const placeGeo = new THREE.CylinderGeometry(2.6, 2.6, 1, 10);
  placeGeo.translate(0, 0.5, 0);
  const placeRingGeo = new THREE.RingGeometry(11, 15, 32);
  placeRingGeo.rotateX(-Math.PI / 2);

  const makeLabel = (text: string | number) => {
    const cv = document.createElement('canvas');
    cv.width = 64;
    cv.height = 64;
    const ctx = cv.getContext('2d')!;
    ctx.beginPath();
    ctx.arc(32, 32, 28, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(8,20,32,0.88)';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#5fd3ff';
    ctx.stroke();
    ctx.fillStyle = '#eaf6ff';
    ctx.font = '500 34px Bahnschrift, "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(text), 32, 34);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false, fog: false });
    const sp = new THREE.Sprite(mat);
    sp.scale.setScalar(46);
    sp.renderOrder = 70;
    return sp;
  };

  // ---------------- 状态 ----------------
  let lastObserver: AnalysisPoint | null = null;
  let lastTarget: AnalysisPoint | null = null;
  let lastLosVisible = false;
  let lastMask: Float32Array | null = null;
  let lastBackend: 'WebGPU' | 'CPU' = 'CPU';

  const updateOverlayTexture = (mask: Float32Array) => {
    for (let i = 0; i < mask.length; i++) {
      const o = i * 4;
      if (mask[i] >= 0.5) {
        texData[o] = 52;
        texData[o + 1] = 212;
        texData[o + 2] = 122;
        texData[o + 3] = 96;
      } else {
        texData[o] = 226;
        texData[o + 1] = 74;
        texData[o + 2] = 62;
        texData[o + 3] = 20;
      }
    }
    overlayTex.needsUpdate = true;
  };

  const positionObserver = (p: AnalysisPoint) => {
    obsGroup.position.set(p.x, p.h, p.z);
    obsPole.scale.set(1, 96, 1);
    obsRing.position.y = 0.8;
    obsDot.position.y = 96;
  };
  const positionTarget = (p: AnalysisPoint) => {
    tgtGroup.position.set(p.x, p.h + 0.5, p.z);
    tgtRing.position.y = 0.3;
    tgtDot.position.y = 1.2;
  };
  const refreshBeam = () => {
    if (!lastObserver || !lastTarget) {
      beam.visible = false;
      return;
    }
    _a.set(lastObserver.x, lastObserver.h + EYE_HEIGHT, lastObserver.z);
    _b.set(lastTarget.x, lastTarget.h + TARGET_HEIGHT, lastTarget.z);
    beam.material = lastLosVisible ? beamVisMat : beamBlkMat;
    setBeam(_a, _b);
  };

  const clearViewshed = () => {
    viewSeq++;
    lastObserver = null;
    lastTarget = null;
    lastMask = null;
    obsGroup.visible = false;
    tgtGroup.visible = false;
    beam.visible = false;
    overlay.visible = false;
  };

  const clearPlacementVisuals = () => {
    placeGroup.visible = false;
    while (placeGroup.children.length) {
      const c = placeGroup.children.pop()!;
      if ((c as THREE.Sprite).isSprite) {
        const m = (c as THREE.Sprite).material as THREE.SpriteMaterial;
        m.map?.dispose();
        m.dispose();
      }
    }
  };
  const clearPlacement = () => {
    placementSeq++;
    clearPlacementVisuals();
  };

  const computeViewshedMask = async (obs: AnalysisPoint): Promise<{ mask: Float32Array; ms: number; backend: 'WebGPU' | 'CPU' }> => {
    const t0 = performance.now();
    let mask: Float32Array;
    let backend: 'WebGPU' | 'CPU';
    if (isWebGPU()) {
      try {
        mask = await gpuFine.run(renderer, obs);
        backend = 'WebGPU';
      } catch (e) {
        console.warn('[MineTwin] WebGPU compute 失败，回退 CPU 通视计算', e);
        mask = new Float32Array(N_FINE * N_FINE);
        viewshedCPU(fine, obs, EYE_HEIGHT, mask);
        backend = 'CPU';
      }
    } else {
      mask = new Float32Array(N_FINE * N_FINE);
      viewshedCPU(fine, obs, EYE_HEIGHT, mask);
      backend = 'CPU';
    }
    return { mask, ms: performance.now() - t0, backend };
  };

  const setObserver = async (p: AnalysisPoint | null): Promise<ViewshedResult | null> => {
    if (!p) {
      clearViewshed();
      return null;
    }
    const seq = ++viewSeq;
    lastObserver = p;
    lastTarget = null;
    positionObserver(p);
    obsGroup.visible = true;
    tgtGroup.visible = false;
    beam.visible = false;

    const { mask, ms, backend } = await computeViewshedMask(p);
    // 异步期间观察点可能被清除/替换，或分析系统已销毁
    if (disposed || seq !== viewSeq || !lastObserver || lastObserver.x !== p.x || lastObserver.z !== p.z) return null;
    lastMask = mask;
    lastBackend = backend;
    let visible = 0;
    for (let i = 0; i < mask.length; i++) if (mask[i] >= 0.5) visible++;
    updateOverlayTexture(mask);
    overlay.visible = true;
    return { visible, total: mask.length, coverage: visible / mask.length, ms, backend };
  };

  /** 观察点与目标点之间是否通视（在细网格上按视线步进判定） */
  const lineOfSight = (a: AnalysisPoint, b: AnalysisPoint): LosResult => {
    const h0 = fine.heightAt(a.x, a.z) + EYE_HEIGHT;
    const h1 = fine.heightAt(b.x, b.z) + TARGET_HEIGHT;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const dist = Math.hypot(dx, dz);
    const steps = Math.max(2, Math.ceil(dist / 6));
    let visible = true;
    for (let k = 1; k < steps; k++) {
      const t = k / steps;
      const sx = a.x + dx * t;
      const sz = a.z + dz * t;
      const h = fine.heightAt(sx, sz);
      const lineY = h0 + (h1 - h0) * t;
      if (h > lineY + BLOCK_EPS) {
        visible = false;
        break;
      }
    }
    return { visible, dist };
  };

  const setTarget = (p: AnalysisPoint | null): LosResult | null => {
    if (!p || !lastObserver) {
      lastTarget = null;
      tgtGroup.visible = false;
      beam.visible = false;
      return null;
    }
    lastTarget = p;
    positionTarget(p);
    tgtGroup.visible = true;
    const res = lineOfSight(lastObserver, p);
    lastLosVisible = res.visible;
    refreshBeam();
    return res;
  };

  const stationMat = mkMat(0xc792ea);

  const computePlacement = async (count = DEFAULT_K): Promise<PlacementResult> => {
    const t0 = performance.now();
    const seq = ++placementSeq;
    const n = fine.N;
    const cell = fine.cell;
    const { pit } = SITE;
    const pitTop = terrain.pitTop;

    // 边坡格子：采场椭圆内且明显低于坑口
    const sX: number[] = [];
    const sZ: number[] = [];
    const sIdx: number[] = [];
    const slopeMask = new Uint8Array(n * n);
    for (let iz = 0; iz < n; iz++) {
      const z = fine.originZ + iz * cell;
      for (let ix = 0; ix < n; ix++) {
        const x = fine.originX + ix * cell;
        const rf = Math.sqrt((x / pit.rx) ** 2 + (z / pit.rz) ** 2);
        const idx = iz * n + ix;
        if (rf < 1.0 && fine.data[idx] < pitTop - 6) {
          sX.push(x);
          sZ.push(z);
          sIdx.push(idx);
          slopeMask[idx] = 1;
        }
      }
    }
    const slopeCount = sIdx.length;

    // 候选观测站（全站仪基准站）：采场边缘外 4% 一圈 24 个方位，
    // 用通视计算（WebGPU compute / CPU）选出可通视边坡格子最多的一处
    const rim: AnalysisPoint[] = [];
    for (let i = 0; i < CANDIDATE_RING; i++) {
      const th = (i / CANDIDATE_RING) * Math.PI * 2;
      const x = Math.cos(th) * pit.rx * 1.04;
      const z = Math.sin(th) * pit.rz * 1.04;
      rim.push({ x, z, h: fine.heightAt(x, z) });
    }

    const useGPU = isWebGPU();
    let backend: 'WebGPU' | 'CPU' = useGPU ? 'WebGPU' : 'CPU';
    const runMask = async (pt: AnalysisPoint): Promise<Float32Array> => {
      if (backend === 'WebGPU') {
        try {
          return await gpuFine.run(renderer, pt);
        } catch (e) {
          console.warn('[MineTwin] WebGPU compute 失败，布点回退 CPU', e);
          backend = 'CPU';
        }
      }
      const m = new Float32Array(n * n);
      viewshedCPU(fine, pt, EYE_HEIGHT, m);
      return m;
    };

    const cancelledPlacement = (): PlacementResult => ({
      station: null,
      stationCoverage: 0,
      points: [],
      coverage: 0,
      slopeCells: slopeCount,
      ms: +(performance.now() - t0).toFixed(1),
      backend,
    });

    let station: AnalysisPoint | null = null;
    let stationMask: Float32Array | null = null;
    let stationVisible = 0;
    for (const cand of rim) {
      if (disposed || seq !== placementSeq) return cancelledPlacement();
      const m = await runMask(cand);
      if (disposed || seq !== placementSeq) return cancelledPlacement();
      let vis = 0;
      for (let ti = 0; ti < slopeCount; ti++) if (m[sIdx[ti]] >= 0.5) vis++;
      if (vis > stationVisible) {
        stationVisible = vis;
        station = cand;
        stationMask = m;
      }
    }
    if (disposed || seq !== placementSeq) return cancelledPlacement();

    // 监测点候选：边坡上每 2 格取一个（≈ 44 m 间距），且与观测站通视
    const monCands: AnalysisPoint[] = [];
    if (stationMask) {
      for (let iz = 2; iz < n - 2; iz += 2) {
        for (let ix = 2; ix < n - 2; ix += 2) {
          const idx = iz * n + ix;
          if (!slopeMask[idx] || stationMask[idx] < 0.5) continue;
          monCands.push({ x: fine.originX + ix * cell, z: fine.originZ + iz * cell, h: fine.data[idx] });
        }
      }
    }

    // 贪心最大覆盖：每点有效监测半径 MONITOR_RADIUS，点间最小间距 MIN_SEP
    const covered = new Uint8Array(n * n);
    const chosen: number[] = [];
    const points: PlacementPoint[] = [];
    let coveredCount = 0;
    for (let k = 0; k < Math.min(count, monCands.length); k++) {
      let best = -1;
      let bestGain = 0;
      for (let ci = 0; ci < monCands.length; ci++) {
        if (chosen.includes(ci)) continue;
        const c0 = monCands[ci];
        let tooClose = false;
        for (const s of chosen) {
          if (Math.hypot(c0.x - monCands[s].x, c0.z - monCands[s].z) < MIN_SEP) {
            tooClose = true;
            break;
          }
        }
        if (tooClose) continue;
        let gain = 0;
        for (let ti = 0; ti < slopeCount; ti++) {
          const idx = sIdx[ti];
          if (covered[idx] || !stationMask || stationMask[idx] < 0.5) continue;
          if (Math.hypot(sX[ti] - c0.x, sZ[ti] - c0.z) > MONITOR_RADIUS) continue;
          gain++;
        }
        if (gain > bestGain) {
          bestGain = gain;
          best = ci;
        }
      }
      if (best < 0) break;
      chosen.push(best);
      const bp = monCands[best];
      points.push({ ...bp, gain: bestGain });
      for (let ti = 0; ti < slopeCount; ti++) {
        const idx = sIdx[ti];
        if (covered[idx] || !stationMask || stationMask[idx] < 0.5) continue;
        if (Math.hypot(sX[ti] - bp.x, sZ[ti] - bp.z) > MONITOR_RADIUS) continue;
        covered[idx] = 1;
        coveredCount++;
      }
    }

    // 绘制标记：观测站（紫色，标「站」）+ 监测点（青色编号 1..K）
    if (disposed || seq !== placementSeq) return cancelledPlacement();
    clearPlacementVisuals();
    if (station) {
      const g = new THREE.Group();
      const pole = new THREE.Mesh(poleGeo, stationMat);
      pole.scale.set(1, 96, 1);
      pole.renderOrder = 62;
      const ring = new THREE.Mesh(ringGeo, stationMat);
      ring.position.y = 0.6;
      ring.renderOrder = 62;
      const label = makeLabel('站');
      label.position.y = 96 + 32;
      g.add(pole, ring, label);
      g.position.set(station.x, station.h, station.z);
      placeGroup.add(g);
    }
    points.forEach((p, i) => {
      const g = new THREE.Group();
      const pole = new THREE.Mesh(placeGeo, placeMat);
      pole.scale.set(1, 84, 1);
      pole.renderOrder = 62;
      const ring = new THREE.Mesh(placeRingGeo, placeMat);
      ring.position.y = 0.6;
      ring.renderOrder = 62;
      const label = makeLabel(i + 1);
      label.position.y = 84 + 30;
      g.add(pole, ring, label);
      g.position.set(p.x, p.h, p.z);
      placeGroup.add(g);
    });
    placeGroup.visible = points.length > 0 || !!station;

    return {
      station,
      stationCoverage: slopeCount ? stationVisible / slopeCount : 0,
      points,
      coverage: slopeCount ? coveredCount / slopeCount : 0,
      slopeCells: slopeCount,
      ms: performance.now() - t0,
      backend,
    };
  };

  return {
    group,
    setObserver,
    setTarget,
    computePlacement,
    clearViewshed,
    clearPlacement,
    setForceCPU(v: boolean) {
      forceCPU = v;
    },
    dispose() {
      disposed = true;
      viewSeq++;
      placementSeq++;
      clearViewshed();
      clearPlacementVisuals();
      gpuFine.dispose();
      overlayGeo.dispose();
      overlayTex.dispose();
      poleGeo.dispose();
      ringGeo.dispose();
      beamGeo.dispose();
      dotGeo.dispose();
      placeGeo.dispose();
      placeRingGeo.dispose();
      obsMat.dispose();
      tgtMat.dispose();
      beamVisMat.dispose();
      beamBlkMat.dispose();
      placeMat.dispose();
      stationMat.dispose();
      parent.remove(group);
    },
  };
}
