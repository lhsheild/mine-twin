import * as THREE from 'three/webgpu';
import * as BufferGeometryUtils from 'three/addons/utils/BufferGeometryUtils.js';
import { mulberry32 } from '../util/noise';
import { ROAD_HALF, ROAD_PAVED, ROAD_SHOULDER, ROAD_LIFT, getRoadLine, type RoadLine } from '../terrain/haulRoute';
import type { SiteRefs } from '../terrain/siteFeatures';

/** 贴地采样源：路面/挡墙/示警桩按「当前实际渲染的瓦片网格」重采样，避免粗 LOD 下穿插或悬空 */
export interface RoadGround {
  sample(x: number, z: number): number | null;
  /** 渲染集变化计数（变化即需重新贴合） */
  revision(): number;
}

export interface RoadSystem {
  group: THREE.Group;
  /** 按相机到目标距离更新可见性（近景显示精细路面，远景由地形色调表现路网） */
  update(cameraDist: number): void;
  /** 立即按当前地表重采样（测试/外部手动触发用） */
  sync(): void;
}

/** 相机-目标距离超过该值隐藏路面面片（此时地形 LOD 变粗，面片会被粗网格穿插） */
const ROAD_VIS_DIST = 2900;
/** 路面贴图沿路线每 30 m 重复一次 */
const V_REPEAT = 30;
/** 渲染集变化后延迟重采样（去抖：瓦片连续切换期间不反复重建，稳定 140 ms 后再贴合） */
const RESYNC_DEBOUNCE_MS = 140;

function makeRoadTexture(): THREE.CanvasTexture {
  const W = 256;
  const H = 1024;
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext('2d')!;
  const rnd = mulberry32(20261217);
  const rr = (a: number, b: number) => a + (b - a) * rnd();

  // 1) 路肩底色（碎石土） + 颗粒噪点
  ctx.fillStyle = '#6f6656';
  ctx.fillRect(0, 0, W, H);
  for (let i = 0; i < 2600; i++) {
    const g = rr(0, 1);
    ctx.fillStyle = g > 0.5 ? `rgba(160,148,126,${rr(0.1, 0.35)})` : `rgba(56,50,42,${rr(0.1, 0.32)})`;
    const s = rr(1, 2.6);
    ctx.fillRect(rr(0, W), rr(0, H), s, s);
  }

  // 2) 铺装路面：压实的碎石 / 稳定土路面（浅暖灰）
  const P0 = Math.round((ROAD_SHOULDER - ROAD_PAVED) * (W / (2 * ROAD_SHOULDER)));
  const P1 = W - P0;
  const PW = P1 - P0;
  ctx.fillStyle = '#b3a68e';
  ctx.fillRect(P0, 0, PW, H);

  // 大块色斑（压实不均 / 潮湿旧渍），给出纵向变化
  for (let i = 0; i < 26; i++) {
    const cx = rr(P0 + 12, P1 - 12);
    const cy = rr(0, H);
    const rx = rr(18, 64);
    const ry = rr(30, 140);
    const dark = rnd() > 0.45;
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(rx, ry));
    g.addColorStop(0, dark ? `rgba(118,106,88,${rr(0.06, 0.14)})` : `rgba(206,194,170,${rr(0.05, 0.12)})`);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(rx / Math.max(rx, ry), ry / Math.max(rx, ry));
    ctx.translate(-cx, -cy);
    ctx.fillStyle = g;
    ctx.fillRect(cx - 160, cy - 160, 320, 320);
    ctx.restore();
  }

  // 轮迹带：两车道各两条稍暗、被压实的轮迹
  const band = (cx: number, halfW: number, rgb: string, alpha: number) => {
    const g = ctx.createLinearGradient(cx - halfW, 0, cx + halfW, 0);
    g.addColorStop(0, `rgba(${rgb},0)`);
    g.addColorStop(0.5, `rgba(${rgb},${alpha})`);
    g.addColorStop(1, `rgba(${rgb},0)`);
    ctx.fillStyle = g;
    ctx.fillRect(cx - halfW, 0, halfW * 2, H);
  };
  for (const lane of [0.27, 0.73]) {
    for (const off of [-0.085, 0.085]) {
      band(P0 + (lane + off) * PW, PW * 0.05, '104,94,78', 0.34);
    }
  }
  // 路面中央略浅的骨料带（车道之间积尘）
  band(W * 0.5, PW * 0.07, '196,184,160', 0.16);

  // 纵向细颗粒噪点（铺装区域）
  for (let i = 0; i < 5200; i++) {
    const x = rr(P0, P1);
    const y = rr(0, H);
    const g = rr(0, 1);
    ctx.fillStyle = g > 0.52 ? `rgba(214,204,184,${rr(0.08, 0.3)})` : `rgba(96,86,70,${rr(0.08, 0.28)})`;
    const s = rr(1, 2.4);
    ctx.fillRect(x, y, s, s);
  }

  // 3) 标线：两侧白色边线 + 中央黄色虚线（低对比做旧，像矿区硬化路面）
  const lineW = Math.max(2, Math.round(W * 0.011));
  ctx.fillStyle = 'rgba(232,228,216,0.62)';
  ctx.fillRect(P0 + PW * 0.035, 0, lineW, H);
  ctx.fillRect(P1 - PW * 0.035 - lineW, 0, lineW, H);
  // 边线外侧的路缘暗边
  ctx.fillStyle = 'rgba(58,52,42,0.45)';
  ctx.fillRect(P0, 0, 2, H);
  ctx.fillRect(P1 - 2, 0, 2, H);
  ctx.fillRect(P0 + PW * 0.035 + lineW + 1, 0, 1.5, H);
  ctx.fillRect(P1 - PW * 0.035 - lineW - 2.5, 0, 1.5, H);

  const dashW = Math.max(2, Math.round(W * 0.013));
  ctx.fillStyle = 'rgba(230,214,160,0.62)';
  const cycle = H / 4;
  for (let k = 0; k < 4; k++) {
    ctx.fillRect(W / 2 - dashW / 2, k * cycle + cycle * 0.18, dashW, cycle * 0.34);
  }
  // 标线做旧：用噪点打断
  for (let i = 0; i < 700; i++) {
    ctx.fillStyle = `rgba(179,166,142,${rr(0.15, 0.5)})`;
    ctx.fillRect(rr(P0, P1), rr(0, H), rr(1, 3), rr(1, 4));
  }

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

function makeGravelTexture(): THREE.CanvasTexture {
  const W = 128;
  const H = 256;
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext('2d')!;
  const rnd = mulberry32(77123);
  const rr = (a: number, b: number) => a + (b - a) * rnd();
  ctx.fillStyle = '#9d8b70';
  ctx.fillRect(0, 0, W, H);
  for (let i = 0; i < 1800; i++) {
    const g = rr(0, 1);
    ctx.fillStyle = g > 0.5 ? `rgba(196,180,152,${rr(0.15, 0.45)})` : `rgba(88,76,60,${rr(0.15, 0.42)})`;
    const s = rr(1.2, 4.2);
    ctx.fillRect(rr(0, W), rr(0, H), s, s);
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/** 横断面：[横向站距(相对中心，右为正), 相对路面高程(m)]；路肩外缘下沉 0.6 m 埋入地表，消除边缘缝隙 */
const RIBBON_STATIONS: [number, number][] = [
  [-ROAD_SHOULDER, -0.6],
  [-ROAD_PAVED, 0.5],
  [-ROAD_PAVED * 0.5, 0.53],
  [0, ROAD_LIFT + 0.02],
  [ROAD_PAVED * 0.5, 0.53],
  [ROAD_PAVED, 0.5],
  [ROAD_SHOULDER, -0.6],
];

/** 贴地网格的顶点基准：x,z 固定，y = 地表采样(或设计高程) + dy */
interface DrapedBase {
  x: Float32Array;
  z: Float32Array;
  h: Float32Array;
  dy: Float32Array;
}

/**
 * 路面面片：沿路线中心线铺一条 14 m 宽的双车道硬化路面（略带路拱 + 路肩），
 * 顶点高程 = 当前渲染地表 sampleSurfaceHeight(x,z) + 横断面抬升量：
 * 粗 LOD 下渲染地表是按粗网格三角剖分的面，面片按同一张地表采样后不再被地形穿插或悬空。
 */
function buildRibbon(road: RoadLine, ground: RoadGround): { geo: THREE.BufferGeometry; base: DrapedBase } {
  const n = road.n;
  const M = RIBBON_STATIONS.length;
  const rows = n + 1; // 闭合：最后一行重复第 0 行（v 连续）
  const V = rows * M;
  const pos = new Float32Array(V * 3);
  const uv = new Float32Array(V * 2);
  const idx = new Uint32Array(n * (M - 1) * 6);
  const base: DrapedBase = {
    x: new Float32Array(V),
    z: new Float32Array(V),
    h: new Float32Array(V),
    dy: new Float32Array(V),
  };
  let p = 0;
  for (let i = 0; i < rows; i++) {
    const k = i % n;
    const rx = -road.tz[k];
    const rz = road.tx[k];
    const cx = road.xs[k];
    const cz = road.zs[k];
    const ch = road.hs[k];
    const v = (i * road.spacing) / V_REPEAT;
    for (let j = 0; j < M; j++) {
      const [lat, dy] = RIBBON_STATIONS[j];
      const vi = i * M + j;
      const o = vi * 3;
      const px = cx + rx * lat;
      const pz = cz + rz * lat;
      const surf = ground.sample(px, pz);
      pos[o] = px;
      pos[o + 1] = (surf ?? ch) + dy;
      pos[o + 2] = pz;
      base.x[vi] = px;
      base.z[vi] = pz;
      base.h[vi] = ch;
      base.dy[vi] = dy;
      uv[vi * 2] = (lat + ROAD_SHOULDER) / (2 * ROAD_SHOULDER);
      uv[vi * 2 + 1] = v;
    }
  }
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < M - 1; j++) {
      const a = i * M + j;
      const b = a + 1;
      const c = (i + 1) * M + j;
      const d = c + 1;
      idx[p++] = a;
      idx[p++] = b;
      idx[p++] = c;
      idx[p++] = b;
      idx[p++] = d;
      idx[p++] = c;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return { geo, base };
}

/** 按当前渲染地表重写贴地几何的 y（x,z 不变），返回是否全部命中地表采样 */
function resampleBase(geo: THREE.BufferGeometry, base: DrapedBase, ground: RoadGround): boolean {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const arr = pos.array as Float32Array;
  const n = base.dy.length;
  let all = true;
  for (let v = 0; v < n; v++) {
    const surf = ground.sample(base.x[v], base.z[v]);
    if (surf == null) all = false;
    arr[v * 3 + 1] = (surf ?? base.h[v]) + base.dy[v];
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return all;
}

interface BermRun {
  indices: number[];
  side: 1 | -1;
}

/** 判断每段道路的下坡侧：在道路平台外缘 ±14 m 采样无道路地面高程，低的一侧为临空侧（放安全挡墙） */
function findBermRuns(road: RoadLine, refs: SiteRefs): BermRun[] {
  const n = road.n;
  const raw = new Int8Array(n);
  for (let i = 0; i < n; i++) {
    const rx = -road.tz[i];
    const rz = road.tx[i];
    const off = 14;
    const hRight = refs.groundAt(road.xs[i] + rx * off, road.zs[i] + rz * off);
    const hLeft = refs.groundAt(road.xs[i] - rx * off, road.zs[i] - rz * off);
    const diff = hLeft - hRight; // >0：右侧更低
    if (Math.abs(diff) < 1.2) raw[i] = 0;
    else raw[i] = diff > 0 ? 1 : -1;
  }
  // 多数投票平滑，避免单点抖动导致挡墙左右跳
  const sm = new Int8Array(n);
  const w = 10;
  for (let i = 0; i < n; i++) {
    let cp = 0;
    let cn = 0;
    let c0 = 0;
    for (let d = -w; d <= w; d++) {
      const v = raw[(i + d + n) % n];
      if (v > 0) cp++;
      else if (v < 0) cn++;
      else c0++;
    }
    sm[i] = cp > cn && cp >= c0 ? 1 : cn > cp && cn >= c0 ? -1 : 0;
  }
  // 提取连续同号段（环形），跳过过短段
  const runs: BermRun[] = [];
  const MIN_LEN = 16;
  // 找起点：sm[i] != sm[i-1]
  let start = -1;
  for (let i = 0; i < n; i++) {
    if (sm[i] !== sm[(i - 1 + n) % n]) {
      start = i;
      break;
    }
  }
  if (start < 0) {
    if (sm[0] !== 0) {
      const indices: number[] = [];
      for (let i = 0; i < n; i++) indices.push(i);
      return [{ indices, side: sm[0] as 1 | -1 }];
    }
    return runs;
  }
  let i = start;
  let guard = 0;
  while (guard++ < n) {
    const s = sm[i];
    const seg: number[] = [];
    while (sm[i] === s && guard++ < n * 2) {
      seg.push(i);
      i = (i + 1) % n;
      if (i === start) break;
    }
    if (s !== 0 && seg.length >= MIN_LEN) runs.push({ indices: seg, side: s as 1 | -1 });
    if (i === start) break;
  }
  return runs;
}

/**
 * 安全挡墙（土石护堤）：沿下坡侧路缘外侧堆一条梯形断面挡墙（高约 1 m，底宽 2.7 m，顶宽 1.1 m），
 * 两端 5 个采样内渐收，避免突兀截断。脚点下沉 0.14 m，顶点同样按渲染地表贴合。
 */
function buildBermMesh(
  road: RoadLine,
  runs: BermRun[],
  ground: RoadGround,
): { geo: THREE.BufferGeometry; base: DrapedBase } | null {
  const SECT: [number, number][] = [
    [-1.35, -0.14],
    [-0.55, 0.96],
    [0.55, 0.96],
    [1.35, -0.14],
  ];
  const M = SECT.length;
  const BERM_OFF = 9.7;
  const geos: THREE.BufferGeometry[] = [];
  const bx: number[] = [];
  const bz: number[] = [];
  const bh: number[] = [];
  const bdy: number[] = [];
  for (const run of runs) {
    const seg = run.indices;
    const len = seg.length;
    const closed = len >= road.n;
    const rows = closed ? len + 1 : len;
    const pos = new Float32Array(rows * M * 3);
    const uv = new Float32Array(rows * M * 2);
    const idx = new Uint32Array((rows - 1) * (M - 1) * 6);
    for (let r = 0; r < rows; r++) {
      const k = seg[r % len];
      const rxk = -road.tz[k];
      const rzk = road.tx[k];
      const cx = road.xs[k];
      const cz = road.zs[k];
      const ch = road.hs[k];
      // 两端渐收
      let sc = 1;
      if (!closed) {
        const dEnd = Math.min(r, len - 1 - r);
        sc = (dEnd + 1) / 5;
        if (sc > 1) sc = 1;
      }
      const v = (r * road.spacing) / 10;
      for (let j = 0; j < M; j++) {
        const lat = run.side * BERM_OFF + SECT[j][0];
        const vi = r * M + j;
        const o = vi * 3;
        const px = cx + rxk * lat;
        const pz = cz + rzk * lat;
        const dy = SECT[j][1] * sc;
        const surf = ground.sample(px, pz);
        pos[o] = px;
        pos[o + 1] = (surf ?? ch) + dy;
        pos[o + 2] = pz;
        bx.push(px);
        bz.push(pz);
        bh.push(ch);
        bdy.push(dy);
        uv[vi * 2] = (SECT[j][0] + 1.35) / 2.7;
        uv[vi * 2 + 1] = v;
      }
    }
    let p = 0;
    for (let r = 0; r < rows - 1; r++) {
      for (let j = 0; j < M - 1; j++) {
        const a = r * M + j;
        const b = a + 1;
        const c = (r + 1) * M + j;
        const d = c + 1;
        idx[p++] = a;
        idx[p++] = b;
        idx[p++] = c;
        idx[p++] = b;
        idx[p++] = d;
        idx[p++] = c;
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeVertexNormals();
    geos.push(geo);
  }
  if (!geos.length) return null;
  const merged = BufferGeometryUtils.mergeGeometries(geos, false);
  for (const g of geos) g.dispose();
  if (!merged) return null;
  merged.computeBoundingSphere();
  return {
    geo: merged,
    base: {
      x: Float32Array.from(bx),
      z: Float32Array.from(bz),
      h: Float32Array.from(bh),
      dy: Float32Array.from(bdy),
    },
  };
}

interface PostSpot {
  x: number;
  z: number;
  h: number;
}

/** 路边示警桩（白柱红帽，每 ~32 m 一根）：合并成一个 InstancedMesh */
function buildPosts(road: RoadLine, runs: BermRun[], ground: RoadGround): { mesh: THREE.InstancedMesh; spots: PostSpot[] } | null {
  const step = Math.max(1, Math.round(32 / road.spacing));
  const raw: { k: number; side: number }[] = [];
  for (const run of runs) {
    const len = run.indices.length;
    const closed = len >= road.n;
    // 跳过两端 6 个采样（挡墙渐收段）
    for (let k = closed ? 0 : 6; k < (closed ? len : len - 6); k += step) {
      raw.push({ k: run.indices[k], side: run.side });
    }
  }
  if (!raw.length) return null;

  const paint = (geo: THREE.BufferGeometry, hex: number) => {
    const c = new THREE.Color(hex);
    const cnt = geo.attributes.position.count;
    const arr = new Float32Array(cnt * 3);
    for (let i = 0; i < cnt; i++) {
      arr[i * 3] = c.r;
      arr[i * 3 + 1] = c.g;
      arr[i * 3 + 2] = c.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    return geo;
  };
  const body = new THREE.BoxGeometry(0.3, 1.15, 0.3);
  body.translate(0, 0.575, 0);
  paint(body, 0xf4f2ec);
  const cap = new THREE.BoxGeometry(0.34, 0.26, 0.34);
  cap.translate(0, 1.28, 0);
  paint(cap, 0xc9402f);
  const merged = BufferGeometryUtils.mergeGeometries([body, cap], false);
  if (!merged) return null;
  const mat = new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.05 });
  const mesh = new THREE.InstancedMesh(merged, mat, raw.length);
  mesh.name = 'road-posts';
  mesh.castShadow = true;
  const POST_OFF = 11.9;
  const spots: PostSpot[] = [];
  for (const r of raw) {
    const k = r.k;
    const rxk = -road.tz[k];
    const rzk = road.tx[k];
    const lat = r.side * POST_OFF;
    const x = road.xs[k] + rxk * lat;
    const z = road.zs[k] + rzk * lat;
    spots.push({ x, z, h: road.hs[k] });
  }
  syncPosts(mesh, spots, ground);
  return { mesh, spots };
}

function syncPosts(mesh: THREE.InstancedMesh, spots: PostSpot[], ground: RoadGround): void {
  const dummy = new THREE.Object3D();
  for (let i = 0; i < spots.length; i++) {
    const s = spots[i];
    const surf = ground.sample(s.x, s.z);
    dummy.position.set(s.x, (surf ?? s.h) - 0.05, s.z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.setScalar(1);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
  }
  mesh.instanceMatrix.needsUpdate = true;
}

export function createRoads(refs: SiteRefs, ground: RoadGround): RoadSystem {
  const group = new THREE.Group();
  group.name = 'roads';
  const road = getRoadLine(refs);

  // 路面
  const ribbonMat = new THREE.MeshStandardNodeMaterial({
    map: makeRoadTexture(),
    roughness: 0.93,
    metalness: 0.02,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  });
  const ribbonData = buildRibbon(road, ground);
  const ribbon = new THREE.Mesh(ribbonData.geo, ribbonMat);
  ribbon.name = 'road-surface';
  ribbon.receiveShadow = true;
  ribbon.castShadow = false;
  group.add(ribbon);

  // 安全挡墙 + 示警桩
  const runs = findBermRuns(road, refs);
  const bermData = buildBermMesh(road, runs, ground);
  let bermMesh: THREE.Mesh | null = null;
  if (bermData) {
    const bermMat = new THREE.MeshStandardNodeMaterial({
      map: makeGravelTexture(),
      roughness: 0.96,
      metalness: 0,
    });
    bermMesh = new THREE.Mesh(bermData.geo, bermMat);
    bermMesh.name = 'road-berms';
    bermMesh.castShadow = true;
    bermMesh.receiveShadow = true;
    group.add(bermMesh);
  }
  const postData = buildPosts(road, runs, ground);
  if (postData) group.add(postData.mesh);

  const sync = () => {
    resampleBase(ribbonData.geo, ribbonData.base, ground);
    if (bermData) resampleBase(bermData.geo, bermData.base, ground);
    if (postData) syncPosts(postData.mesh, postData.spots, ground);
  };

  let lastRev = ground.revision();
  let dirtyAt = 0;

  return {
    group,
    sync,
    update(cameraDist: number) {
      group.visible = cameraDist < ROAD_VIS_DIST;
      const rev = ground.revision();
      if (rev !== lastRev) {
        lastRev = rev;
        dirtyAt = performance.now();
      }
      if (dirtyAt && group.visible && performance.now() - dirtyAt >= RESYNC_DEBOUNCE_MS) {
        dirtyAt = 0;
        sync();
      }
    },
  };
}
