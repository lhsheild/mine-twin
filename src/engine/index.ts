import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { SITE, ANCHOR, DETAIL_DIST } from './config';
import { buildTerrain, sampleHeight, siteRefsFor, type TerrainData } from './terrain/heightfield';
import { createEnvironment } from './scene/sky';
import { createFacilities } from './scene/facilities';
import { createRoads } from './scene/roads';
import { createTrucks } from './scene/trucks';
import { ROAD_LIFT, getRoadLine, queryRoad } from './terrain/haulRoute';
import { createBoreholes } from './geology/boreholes';
import { buildGradeField, oreBoundsFor } from './geology/gradeField';
import { createOreVolume } from './geology/volume';
import { createMonitoring } from './scene/monitoring';
import { createAnalysis, type AnalysisPoint } from './analysis/viewshed';
import { TileLayer, MAX_TILE_Z, type TileLayerStats } from './scene/tileLayer';
import { createSiteMarker } from './scene/siteMarker';
import { loadDem, prefetchTerrain } from './geo/dem';
import { lonLatToTileF } from './geo/mercator';
import { setImageConcurrency } from './geo/loader';
import { Simulator } from './sim/simulator';
import { engineApi, store } from '../store';
import { isLowPowerDevice } from '../device';
import { getBackendPref } from './backend';

export interface MineEngine {
  dispose(): void;
}

type ViewName = 'overview' | 'pit' | 'plant' | 'pond';
type FocusName = 'globe' | ViewName;

/** 地球视图的相机位姿：锚点（球面正上方）位于屏幕中心，略俯视使地球居中 */
const GLOBE_POS = new THREE.Vector3(6.29e6, 22.56e6, 5.28e6);
const GLOBE_TARGET = new THREE.Vector3(0, 0, 0);
const SPACE_COLOR = new THREE.Color(0x05070d);
const SKY_COLOR = new THREE.Color(0x7ea2c2);

function buildViews(terrain: TerrainData): Record<ViewName, { pos: [number, number, number]; target: [number, number, number] }> {
  const P = SITE.plant;
  const D = SITE.pond;
  const pTop = terrain.pitTop;
  const plantBase = sampleHeight(terrain, P.x, P.z);
  const pondY = terrain.waterLevel;
  return {
    overview: { pos: [960, pTop + 560, 1330], target: [0, pTop - 40, 0] },
    pit: { pos: [520, pTop + 300, 620], target: [0, pTop - 60, 0] },
    plant: { pos: [P.x + 520, plantBase + 300, P.z + 380], target: [P.x, plantBase + 20, P.z] },
    pond: { pos: [D.x + 340, pondY + 300, D.z + 460], target: [D.x, pondY, D.z] },
  };
}

interface Flight {
  fromTarget: THREE.Vector3;
  toTarget: THREE.Vector3;
  t: number;
  dur: number;
  q: THREE.Quaternion;
  r0: number;
  r1: number;
  dir0: THREE.Vector3;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const smooth01 = (t: number) => t * t * (3 - 2 * t);
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

/** 竖屏时按目标水平视场（约 62°）反推垂直 FOV，避免手机竖屏视野过窄；上限 78° 防止畸变 */
function fovForAspect(aspect: number): number {
  const BASE = 46;
  if (aspect >= 1) return BASE;
  const hHalf = Math.tan((31 * Math.PI) / 180);
  const v = (2 * Math.atan(hHalf / Math.max(0.3, aspect)) * 180) / Math.PI;
  return Math.min(78, Math.max(BASE, v));
}

export async function createMineEngine(container: HTMLElement): Promise<MineEngine> {
  const lowPower = isLowPowerDevice();
  const pref = getBackendPref();
  store.backendPref = pref;
  // 手动指定 WebGL2 时用 forceWebGL 跳过 WebGPU 适配器探测；'webgpu' 偏好下不可用会自动回退 WebGL2
  const renderer = new THREE.WebGPURenderer({
    antialias: true,
    powerPreference: 'high-performance',
    forceWebGL: pref === 'webgl2',
  });
  await renderer.init();
  // 移动端 / 触屏：像素比封顶 1.5、关闭实时阴影、降低瓦片并发与节点上限
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, lowPower ? 1.5 : 1.75));
  renderer.setSize(container.clientWidth, container.clientHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.95;
  renderer.shadowMap.enabled = !lowPower;
  renderer.domElement.style.touchAction = 'none';
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const initAspect = container.clientWidth / Math.max(1, container.clientHeight);
  const camera = new THREE.PerspectiveCamera(fovForAspect(initAspect), initAspect, 4, 40000);
  camera.position.set(960, 760, 1330);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 60, 0);
  controls.enableDamping = true;
  controls.dampingFactor = 0.07;
  controls.zoomSpeed = 1.3;
  controls.rotateSpeed = lowPower ? 0.9 : 0.8;
  controls.maxPolarAngle = 1.47;
  controls.minDistance = 90;
  controls.maxDistance = 6e7;
  // 触屏手势：单指旋转，双指捏合缩放 + 平移
  controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
  controls.update();

  const env = createEnvironment(scene);
  const bgColor = new THREE.Color(SKY_COLOR);

  // ---------- 1) 场地高程（用于地物落位与视点） + 球面瓦片金字塔 ----------
  const progress = (label: string) => {
    store.loading.text = label;
  };

  const siteDem = await loadDem(14, SITE.half * 1.01, progress).catch((e) => {
    console.warn('[MineTwin] 场地高程加载失败，使用程序化地形', e);
    return null;
  });
  const terrain = buildTerrain(siteDem, {});
  store.terrainSource = terrain.source;
  store.globeAvailable = true;
  const refs = siteRefsFor(siteDem);
  const views = buildViews(terrain);

  setImageConcurrency(lowPower ? 12 : 28);
  const layer = new TileLayer(
    scene,
    refs,
    progress,
    lowPower ? { splitPx: 320, maxJobs: 8, maxNodes: 420 } : { maxJobs: 20, maxNodes: 720 },
  );

  // 后台预热中间层级共用的粗 DEM（z9 覆盖 ±144 km、z10 覆盖 ±72 km），
  // 从地球缩放到矿区时中间层级不再等待高程请求
  const prefetchTimer = window.setTimeout(() => {
    const a9 = lonLatToTileF(ANCHOR.lon, ANCHOR.lat, 9);
    const a10 = lonLatToTileF(ANCHOR.lon, ANCHOR.lat, 10);
    prefetchTerrain(9, Math.floor(a9.x) - 2, Math.floor(a9.y) - 2, Math.floor(a9.x) + 2, Math.floor(a9.y) + 2);
    prefetchTerrain(10, Math.floor(a10.x) - 2, Math.floor(a10.y) - 2, Math.floor(a10.x) + 2, Math.floor(a10.y) + 2);
  }, 1200);

  // ---------- 2) 场地细节（近景才显示） ----------
  const detailRoot = new THREE.Group();
  detailRoot.name = 'detail';
  scene.add(detailRoot);

  detailRoot.add(createFacilities(terrain));

  // 运输道路：路面面片（14 m 双车道硬化路面 + 路肩）+ 临空侧安全挡墙 + 示警桩；
  // 按当前渲染瓦片地表采样贴合（粗 LOD 渲染集变化后去抖重采样）
  const roads = createRoads(refs, {
    sample: (x, z) => layer.sampleSurfaceHeight(x, z),
    revision: () => layer.surfaceRev,
  });
  detailRoot.add(roads.group);

  // 矿车贴地：高度取自「当前实际渲染的瓦片网格」（与 GPU 三角剖分一致），
  // 再加上路面面片的抬升量（车轮落在路面上而不是平台地形上）；瓦片未就绪时退回场地高程场
  const trucks = createTrucks(terrain, 20, (x, z) => (layer.sampleSurfaceHeight(x, z) ?? sampleHeight(terrain, x, z)) + ROAD_LIFT);
  detailRoot.add(trucks.mesh);

  const bounds = oreBoundsFor(terrain);
  const field = buildGradeField(bounds);
  const volume = createOreVolume(field, bounds);
  volume.mesh.visible = false;
  detailRoot.add(volume.mesh);
  detailRoot.add(volume.cutHelper);

  const boreholes = createBoreholes(terrain);
  detailRoot.add(boreholes.group);

  // 钻孔选中高亮环（点击/轻触钻孔后显示在孔口）
  const pickRingMat = new THREE.MeshBasicNodeMaterial({
    color: 0xffb060,
    transparent: true,
    opacity: 0.9,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  pickRingMat.fog = false;
  const pickRing = new THREE.Mesh(new THREE.RingGeometry(9, 12, 40), pickRingMat);
  pickRing.rotation.x = -Math.PI / 2;
  pickRing.renderOrder = 60;
  pickRing.visible = false;
  detailRoot.add(pickRing);

  const sim = new Simulator();
  const monitoring = createMonitoring(terrain, sim);
  detailRoot.add(monitoring.group);

  // 通视分析 / 监测布点（WebGPU compute，WebGL2 走 CPU 兜底）
  const analysis = createAnalysis(terrain, renderer, detailRoot);

  // 远景站点标记
  const marker = createSiteMarker();
  scene.add(marker.group);

  camera.position.set(...views.overview.pos);
  controls.target.set(...views.overview.target);
  controls.update();

  store.stats.oreTons = Math.round(field.stats.oreTons);
  store.stats.avgGrade = Number(field.stats.avgGrade.toFixed(2));
  store.stats.maxGrade = Number(field.stats.maxGrade.toFixed(2));
  store.stats.truckCount = trucks.count;
  store.stats.boreholeCount = boreholes.list.length;
  store.backend = (renderer.backend as any)?.isWebGPUBackend ? 'WebGPU' : 'WebGL2';
  // 偏好 WebGPU 却回退到 WebGL2 时记录原因（安全上下文 / 浏览器不支持 / 无适配器），供 UI 提示
  if (pref === 'webgpu' && store.backend !== 'WebGPU') {
    store.webgpuReason = !window.isSecureContext ? 'insecure' : !('gpu' in navigator) ? 'no-api' : 'no-adapter';
  } else {
    store.webgpuReason = '';
  }

  // ---------- 相机飞行（Cesium 式平滑过渡） ----------
  let flight: Flight | null = null;
  const onControlsStart = () => {
    flight = null;
  };
  const idQ = new THREE.Quaternion();
  const tmpQ = new THREE.Quaternion();
  const tmpDir = new THREE.Vector3();

  const startFlight = (toPos: THREE.Vector3, toTarget: THREE.Vector3, dur: number) => {
    const fromTarget = controls.target.clone();
    const fromPos = camera.position.clone();
    const o0 = fromPos.clone().sub(fromTarget);
    const o1 = toPos.clone().sub(toTarget);
    const r0 = Math.max(1, o0.length());
    const r1 = Math.max(1, o1.length());
    const dir0 = o0.normalize();
    const dir1 = o1.normalize();
    const q = new THREE.Quaternion().setFromUnitVectors(dir0, dir1);
    flight = { fromTarget, toTarget, t: 0, dur, q, r0, r1, dir0 };
  };

  const stepFlight = (dt: number) => {
    if (!flight) return;
    flight.t = Math.min(1, flight.t + dt / flight.dur);
    const u = easeInOut(flight.t);
    controls.target.lerpVectors(flight.fromTarget, flight.toTarget, u);
    tmpQ.slerpQuaternions(idQ, flight.q, u);
    tmpDir.copy(flight.dir0).applyQuaternion(tmpQ);
    const r = Math.exp(Math.log(flight.r0) + (Math.log(flight.r1) - Math.log(flight.r0)) * u);
    camera.position.copy(controls.target).addScaledVector(tmpDir, r);
    camera.lookAt(controls.target);
    if (flight.t >= 1) flight = null;
  };

  controls.addEventListener('start', onControlsStart);

  const focusView = (name: FocusName) => {
    if (name === 'globe') {
      store.view = 'globe';
      // 竖屏 / 广角时视场更大，把地球拉近一些让球体在窄屏上依然饱满
      const k = THREE.MathUtils.clamp(
        Math.tan(THREE.MathUtils.degToRad(23)) / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)),
        0.5,
        1,
      );
      const toPos = GLOBE_POS.clone().multiplyScalar(k);
      const r = Math.max(1, camera.position.distanceTo(controls.target));
      const dur = THREE.MathUtils.clamp(0.9 + 0.28 * Math.abs(Math.log(toPos.length() / r)), 1.2, 2.8);
      startFlight(toPos, GLOBE_TARGET, dur);
      return;
    }
    store.view = 'site';
    const v = views[name] ?? views.overview;
    const toPos = new THREE.Vector3(...v.pos);
    const toTarget = new THREE.Vector3(...v.target);
    const r = Math.max(1, camera.position.distanceTo(controls.target));
    const r1 = toPos.distanceTo(toTarget);
    const dur = THREE.MathUtils.clamp(0.9 + 0.3 * Math.abs(Math.log(r1 / r)), 0.9, 2.8);
    startFlight(toPos, toTarget, dur);
  };

  engineApi.triggerSlopeSpike = () => sim.triggerSlopeSpike();
  engineApi.focusView = (name) => focusView(name);

  // ---------- 钻孔选中 / 屏幕空间拾取 ----------
  const selectBorehole = (index: number) => {
    const info = index >= 0 ? boreholes.list.find((b) => b.index === index) ?? null : null;
    store.selectedBorehole = info ? { ...info } : null;
    if (info) {
      pickRing.position.set(info.x, info.top + 0.8, info.z);
      pickRing.visible = true;
    } else {
      pickRing.visible = false;
    }
  };

  engineApi.focusBorehole = (index) => {
    const b = boreholes.list.find((x) => x.index === index);
    if (!b) return;
    selectBorehole(index);
    const toTarget = new THREE.Vector3(b.x, b.top - 15, b.z);
    const toPos = new THREE.Vector3(b.x + 90, b.top + 85, b.z + 110);
    const r = Math.max(1, camera.position.distanceTo(controls.target));
    const r1 = toPos.distanceTo(toTarget);
    const dur = THREE.MathUtils.clamp(0.9 + 0.3 * Math.abs(Math.log(r1 / r)), 0.9, 2.4);
    startFlight(toPos, toTarget, dur);
  };
  engineApi.clearBorehole = () => selectBorehole(-1);

  // ---------- 通视分析 / 监测布点 ----------
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const pickTerrainAt = (clientX: number, clientY: number): AnalysisPoint | null => {
    const rect = renderer.domElement.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    const hit = layer.pickTerrain(raycaster);
    if (!hit) return null;
    return { x: hit.x, z: hit.z, h: hit.y };
  };

  let viewSeq = 0;
  let placementSeq = 0;
  let disposed = false;

  const runViewshedAt = async (pt: AnalysisPoint) => {
    const seq = ++viewSeq;
    store.viewshed.busy = true;
    store.viewshed.observer = { ...pt };
    store.viewshed.target = null;
    store.viewshed.los = '';
    store.viewshed.losDist = 0;
    store.viewshed.hint = '通视计算中…';
    let res: Awaited<ReturnType<typeof analysis.setObserver>> = null;
    try {
      res = await analysis.setObserver(pt);
    } finally {
      if (!disposed && seq === viewSeq) store.viewshed.busy = false;
    }
    if (disposed || seq !== viewSeq) return;
    if (!res) return;
    store.viewshed.active = true;
    store.viewshed.coverage = +(res.coverage * 100).toFixed(1);
    store.viewshed.visible = res.visible;
    store.viewshed.total = res.total;
    store.viewshed.computeMs = +res.ms.toFixed(1);
    store.viewshed.backend = res.backend;
    store.viewshed.hint = '再次点击地表检查目标点是否通视；点「清除」退出';
  };

  const clearViewshedState = () => {
    viewSeq++;
    store.viewshed.active = false;
    store.viewshed.picking = false;
    store.viewshed.busy = false;
    store.viewshed.observer = null;
    store.viewshed.target = null;
    store.viewshed.los = '';
    store.viewshed.losDist = 0;
    store.viewshed.coverage = 0;
    store.viewshed.hint = '点击「通视分析」后在地表选一个观察点';
    analysis.clearViewshed();
  };
  const clearPlacementState = () => {
    placementSeq++;
    store.placement.active = false;
    store.placement.busy = false;
    store.placement.station = null;
    store.placement.stationCoverage = 0;
    store.placement.points = [];
    store.placement.coverage = 0;
    store.placement.hint = '自动选观测站与 6 个监测点：均与观测站通视并使边坡监测覆盖率最大';
    analysis.clearPlacement();
  };
  engineApi.toggleViewshed = () => {
    if (store.viewshed.picking) {
      store.viewshed.picking = false;
      store.viewshed.hint = '点击「通视分析」后在地表选一个观察点';
      return;
    }
    if (store.viewshed.active || store.viewshed.busy) {
      clearViewshedState();
      return;
    }
    store.viewshed.picking = true;
    store.viewshed.hint = '点击地表设置观察点（建议选采场边缘或高处）';
  };
  engineApi.togglePlacement = () => {
    if (store.placement.busy) return;
    if (store.placement.active) {
      clearPlacementState();
      return;
    }
    const seq = ++placementSeq;
    store.placement.busy = true;
    store.placement.hint = '布点计算中…';
    void analysis
      .computePlacement()
      .then((res) => {
        if (disposed || seq !== placementSeq) return;
        store.placement.busy = false;
        store.placement.active = res.points.length > 0;
        store.placement.station = res.station
          ? { x: +res.station.x.toFixed(1), z: +res.station.z.toFixed(1), h: +res.station.h.toFixed(1) }
          : null;
        store.placement.stationCoverage = +(res.stationCoverage * 100).toFixed(1);
        store.placement.points = res.points.map((p) => ({ x: +p.x.toFixed(1), z: +p.z.toFixed(1), h: +p.h.toFixed(1), gain: p.gain }));
        store.placement.coverage = +(res.coverage * 100).toFixed(1);
        store.placement.slopeCells = res.slopeCells;
        store.placement.computeMs = +res.ms.toFixed(1);
        store.placement.backend = res.backend;
        store.placement.hint = `观测站可通视 ${store.placement.stationCoverage}% 边坡；选出 ${res.points.length} 个通视监测点`;
      })
      .catch((e) => {
        if (disposed || seq !== placementSeq) return;
        console.warn('[MineTwin] 自动布点失败', e);
        store.placement.busy = false;
        store.placement.hint = '布点计算失败，请重试';
      });
  };

  // 记录本引擎注册的命令闭包，销毁时仅清空仍指向本引擎的项，避免旧引擎回调误操作新引擎
  const ownApi = {
    triggerSlopeSpike: engineApi.triggerSlopeSpike,
    focusView: engineApi.focusView,
    focusBorehole: engineApi.focusBorehole,
    clearBorehole: engineApi.clearBorehole,
    toggleViewshed: engineApi.toggleViewshed,
    togglePlacement: engineApi.togglePlacement,
  };

  // 点击/轻触落在孔口 18 px 内即选中最近钻孔（钻孔柱只有 3 m 宽，精确射线拾取在远景几乎点不中）
  const projV = new THREE.Vector3();
  const pickScreen = (clientX: number, clientY: number): number => {
    const rect = renderer.domElement.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return -1;
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    const threshold = Math.max(14, Math.min(26, rect.width / 70));
    let best = threshold * threshold;
    let bestIdx = -1;
    for (const b of boreholes.list) {
      projV.set(b.x, b.top + 2, b.z).project(camera);
      if (projV.z < -1 || projV.z > 1) continue;
      const sx = (projV.x * 0.5 + 0.5) * rect.width;
      const sy = (-projV.y * 0.5 + 0.5) * rect.height;
      const d2 = (sx - px) * (sx - px) + (sy - py) * (sy - py);
      if (d2 < best) {
        best = d2;
        bestIdx = b.index;
      }
    }
    return bestIdx;
  };

  let downX = 0;
  let downY = 0;
  let downT = 0;
  const onPointerDown = (e: PointerEvent) => {
    downX = e.clientX;
    downY = e.clientY;
    downT = performance.now();
  };
  const onPointerUp = (e: PointerEvent) => {
    if (performance.now() - downT > 500) return;
    if (Math.hypot(e.clientX - downX, e.clientY - downY) > 6) return;
    if (!detailRoot.visible) return;
    // 通视分析模式：点地表设观察点 / 目标点
    if (store.viewshed.picking || store.viewshed.active) {
      if (store.viewshed.busy) return;
      const pt = pickTerrainAt(e.clientX, e.clientY);
      if (!pt) return;
      if (store.viewshed.picking) {
        store.viewshed.picking = false;
        void runViewshedAt(pt);
      } else {
        store.viewshed.target = { ...pt };
        const res = analysis.setTarget(pt);
        if (res) {
          store.viewshed.los = res.visible ? 'visible' : 'blocked';
          store.viewshed.losDist = Math.round(res.dist);
        }
      }
      return;
    }
    if (!store.showBoreholes) return;
    const idx = pickScreen(e.clientX, e.clientY);
    if (idx >= 0) selectBorehole(idx);
    else if (store.selectedBorehole) selectBorehole(-1);
  };
  renderer.domElement.addEventListener('pointerdown', onPointerDown);
  renderer.domElement.addEventListener('pointerup', onPointerUp);

  // ---------- 状态应用 ----------
  let lastMode = '';
  let lastCut = -99999;
  let lastBore = true;
  let lastTrucks = true;
  let lastSensors = true;
  let lastCursor = '';

  const applyState = () => {
    const cursor = store.viewshed.picking ? 'crosshair' : '';
    if (cursor !== lastCursor) {
      lastCursor = cursor;
      renderer.domElement.style.cursor = cursor;
    }
    if (store.mode !== lastMode) {
      lastMode = store.mode;
      const xray = store.mode === 'xray';
      layer.setMode(xray);
      volume.mesh.visible = xray;
    }
    if (store.cutX !== lastCut) {
      lastCut = store.cutX;
      volume.setCutX(store.cutX);
    }
    volume.cutHelper.visible = store.mode === 'xray' && store.cutX < bounds.maxX - 0.5;

    if (store.showBoreholes !== lastBore) {
      lastBore = store.showBoreholes;
      boreholes.group.visible = lastBore;
      if (!lastBore) selectBorehole(-1);
    }
    if (store.showTrucks !== lastTrucks) {
      lastTrucks = store.showTrucks;
      trucks.mesh.visible = lastTrucks;
    }
    if (store.showSensors !== lastSensors) {
      lastSensors = store.showSensors;
      monitoring.group.visible = lastSensors;
    }
  };

  let time = 0;
  let last = performance.now();
  let frames = 0;
  let fpsAcc = 0;
  let syncAcc = 0;
  let elapsed = 0;
  let initialDone = false;
  let viewH = container.clientHeight;

  const syncStore = (rawDt: number) => {
    frames++;
    fpsAcc += rawDt;
    syncAcc += rawDt;
    if (fpsAcc >= 0.5) {
      store.fps = Math.round(frames / fpsAcc);
      frames = 0;
      fpsAcc = 0;
    }
    if (syncAcc >= 0.2) {
      syncAcc = 0;
      store.sensors = sim.sensors.map((s) => ({ ...s }));
      store.events = sim.events.slice(0, 14).map((e) => ({ ...e }));
      store.alarm = sim.alarm ? { ...sim.alarm } : null;
      store.stats.simTime = sim.simTime;
    }
  };

  renderer.setAnimationLoop(() => {
    const now = performance.now();
    const rawDt = Math.max(0.001, (now - last) / 1000);
    const dt = Math.min(0.1, rawDt);
    last = now;
    time += dt;
    elapsed += rawDt;

    applyState();
    stepFlight(dt);
    if (!flight) controls.update();

    const d = camera.position.distanceTo(controls.target);
    // 远景滚轮/捏合缩放加速：从地球缩放到矿区不必滚上百格；触屏捏合略加快
    controls.zoomSpeed = (d > 3e6 ? 3.2 : d > 3e5 ? 2.4 : 1.3) * (lowPower ? 1.35 : 1);
    if (!flight) {
      const want: 'globe' | 'site' = d > 1.2e6 ? 'globe' : d < 8e5 ? 'site' : store.view;
      if (store.view !== want) store.view = want;
    }

    // 球面四叉树瓦片：按视距与视锥按需加载/渲染
    layer.setFogFar(env.fog.far);
    layer.update(camera, viewH, dt, time);

    // 动态近/远裁剪面：全程保持固定 near/far 比，保证任意缩放级别的深度精度
    const near = Math.max(0.5, d * 0.0015);
    const far = near * 40000;
    if (Math.abs(camera.near - near) > near * 0.02 || Math.abs(camera.far - far) > far * 0.02) {
      camera.near = near;
      camera.far = far;
      camera.updateProjectionMatrix();
    }

    // 近景细节 / 远景标记 / 天穹 / 雾与深空背景
    detailRoot.visible = d < DETAIL_DIST;
    roads.update(d);
    if (!detailRoot.visible && store.selectedBorehole) selectBorehole(-1);
    const ms = clamp01((d - 1.2e6) / 8e6);
    marker.setVisible(ms > 0.01);
    if (ms > 0.01) {
      marker.setScale(0.06 + 0.94 * ms);
      marker.update(time);
    }
    env.sky.visible = d < 6300;
    const k = smooth01(clamp01((d - 15000) / 235000));
    bgColor.copy(SKY_COLOR).lerp(SPACE_COLOR, k);
    (scene.background as THREE.Color).copy(bgColor);
    env.fog.color.copy(bgColor);
    env.fog.near = Math.max(2400, d * 1.5);
    env.fog.far = Math.max(8400, d * 9);

    sim.tick(dt);
    if (detailRoot.visible) {
      if (store.showTrucks) trucks.update(dt);
      if (store.showSensors) monitoring.update(time);
    }
    syncStore(rawDt);

    renderer.render(scene, camera);

    // 首屏加载：可见瓦片全部就绪（或超时 30 s）后隐藏遮罩
    if (!initialDone) {
      store.loading.pct = Math.min(95, Math.round(layer.progress() * 95));
      if (layer.isInitialReady() || elapsed > 30) {
        initialDone = true;
        store.loading.active = false;
        store.loading.pct = 100;
        requestAnimationFrame(() => {
          store.ready = true;
        });
      }
    }
  });

  const onResize = () => {
    const w = container.clientWidth;
    const h = container.clientHeight;
    if (w === 0 || h === 0) return;
    viewH = h;
    const aspect = w / h;
    camera.aspect = aspect;
    camera.fov = fovForAspect(aspect);
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, lowPower ? 1.5 : 1.75));
  };
  const ro = new ResizeObserver(onResize);
  ro.observe(container);
  // 移动端旋转屏幕 / 地址栏伸缩后重新校准（部分浏览器 ResizeObserver 触发滞后）
  window.addEventListener('orientationchange', onResize);
  window.addEventListener('resize', onResize);

  // 调试句柄（控制台/自动化测试用）
  const debugHandle = {
    THREE,
    TSL,
    scene,
    camera,
    controls,
    renderer,
    env,
    layer,
    detailRoot,
    volume,
    trucks,
    boreholes,
    monitoring,
    analysis,
    sim,
    marker,
    terrain,
    refs,
    roads,
    backendPref: pref,
    roadLift: ROAD_LIFT,
    queryRoad: (x: number, z: number) => queryRoad(x, z, refs),
    roadLine: () => getRoadLine(refs),
    focusView,
    selectBorehole,
    tileStats: (): TileLayerStats => layer.stats(),
    surfaceHeight: (x: number, z: number) => layer.sampleSurfaceHeight(x, z),
    setDistance(d: number) {
      flight = null;
      const dir = new THREE.Vector3(0.42, 0.5, 0.62).normalize();
      camera.position.copy(controls.target).addScaledVector(dir, d);
      controls.update();
    },
  };
  (window as any).__mine = debugHandle;

  return {
    dispose() {
      disposed = true;
      viewSeq++;
      placementSeq++;
      window.clearTimeout(prefetchTimer);
      ro.disconnect();
      window.removeEventListener('orientationchange', onResize);
      window.removeEventListener('resize', onResize);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.setAnimationLoop(null);
      controls.removeEventListener('start', onControlsStart);
      controls.dispose();
      layer.dispose();
      // 释放场景内几何/材质/纹理（切换渲染后端会整体重建引擎，避免显存随切换次数累积）
      const mats = new Set<THREE.Material>();
      const texs = new Set<THREE.Texture>();
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose?.();
        const list = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
        for (const mat of list) {
          if (mats.has(mat)) continue;
          mats.add(mat);
          for (const k of Object.keys(mat)) {
            const v = (mat as unknown as Record<string, unknown>)[k] as THREE.Texture | null;
            if (v && (v as THREE.Texture).isTexture && !texs.has(v)) {
              texs.add(v);
              v.dispose?.();
            }
          }
          mat.dispose?.();
        }
      });
      analysis.dispose();
      volume.tex.dispose();
      if ((window as any).__mine === debugHandle) delete (window as any).__mine;
      if (engineApi.triggerSlopeSpike === ownApi.triggerSlopeSpike) engineApi.triggerSlopeSpike = null;
      if (engineApi.focusView === ownApi.focusView) engineApi.focusView = null;
      if (engineApi.focusBorehole === ownApi.focusBorehole) engineApi.focusBorehole = null;
      if (engineApi.clearBorehole === ownApi.clearBorehole) engineApi.clearBorehole = null;
      if (engineApi.toggleViewshed === ownApi.toggleViewshed) engineApi.toggleViewshed = null;
      if (engineApi.togglePlacement === ownApi.togglePlacement) engineApi.togglePlacement = null;
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}

export { sampleHeight, MAX_TILE_Z };
