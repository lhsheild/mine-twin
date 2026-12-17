import * as THREE from 'three/webgpu';
import { uniform } from 'three/tsl';
import {
  R_EARTH,
  tdtUrl,
  tileFToLonLat,
  lonLatToTileF,
  lonLatToDir,
  lonLatToLocal,
  localToLonLat,
  tileBounds,
  metersPerTile,
} from '../geo/mercator';
import { loadImageRetry } from '../geo/loader';
import { getTerrainTile, sampleHeightGrid, type HeightGrid } from '../geo/dem';
import { applySynthetic, siteTintAt, SITE_INFLUENCE, type SiteRefs } from '../terrain/siteFeatures';

/**
 * 球面四叉树瓦片金字塔（类 Cesium 的地球 LOD）：
 * - 所有影像与地形都贴在同一个球面（R = 6371 km，锚点位于球顶）上；
 * - 从 z=2 的 16 张根瓦片出发，按「瓦片在屏幕上的像素边长」递归四分，直到边长 < splitPx；
 * - 只加载视锥内（并做地平线剔除、雾剔除）的可见瓦片；
 * - 调度优先级：根瓦片 > 各级祖先（粗→细）> 叶子（按屏幕尺寸）；
 * - 渲染兜底：叶子未就绪时渲染最近的已就绪祖先，就绪后 0.22 s 淡入覆盖。
 *   根瓦片常驻（不淘汰、始终优先加载），因此任何可见叶子都必然有已就绪祖先兜底，不会出现空洞；
 * - 影像 img_w + 注记 cia_w 合成 256² 纹理（注记最高 z15，z16 从 z15 祖先裁切 2× 放大，z17 不带注记）；
 * - 高程分级共享：z≤10 不用 DEM（球面）；z11–13 共用 z9/z10 粗 DEM（4×/8× 上采样，预取常驻）；
 *   z≥14 用 z14 精细 DEM；z≥14 且落在场地范围内的瓦片叠加合成采场/排土场/尾矿库/选厂；
 * - LRU 只淘汰「不在当前渲染路径上」的 ready 瓦片，根瓦片与当前叶子祖先链永不淘汰。
 */

export interface TileLayerStats {
  nodes: number;
  ready: number;
  loading: number;
  queued: number;
  leaves: number;
  rendered: number;
  minZ: number;
  maxZ: number;
  pending: number;
}

interface TileNode {
  key: string;
  z: number;
  x: number;
  y: number;
  lonW: number;
  lonE: number;
  latN: number;
  latS: number;
  lonC: number;
  latC: number;
  /** 球心指向瓦片中心（单位向量） */
  dirX: number;
  dirY: number;
  dirZ: number;
  center: THREE.Vector3;
  radius: number;
  /** 瓦片在球面上的角半径（弧度，含缓冲） */
  angRad: number;
  /** 瓦片东西向世界边长（米） */
  edge: number;
  state: 'idle' | 'queued' | 'loading' | 'ready' | 'failed';
  mesh: THREE.Mesh | null;
  tex: THREE.Texture | null;
  alpha: { value: number } | null;
  fade: number;
  priority: number;
  /** 最近一次被需要的时间（秒） */
  lastWanted: number;
  /** 最近一次被渲染的时间（秒） */
  lastUsed: number;
  children: TileNode[] | null;
  parent: TileNode | null;
  nearSite: boolean;
  retries: number;
  /** 建网时的网格分段数 / 高程来源 / DEM 瓦片坐标（供地面碰撞查询复现同一张网格） */
  seg: number;
  grid: HeightGrid | null;
  tz: number;
  tx: number;
  ty: number;
  /** buildTile 时每个网格顶点最终高度（与 GPU 网格完全一致，供贴地采样直接插值） */
  heights: Float32Array | null;
}

const ROOT_Z = 2;
export const MAX_TILE_Z = 17;
const SPLIT_PX = 380;
const FADE_TIME = 0.22;
const MAX_NODES = 720;
const MAX_JOBS = 20;
const LABEL_MAX_Z = 15;
/** 队列里的请求超过这么久没再被需要就丢弃 */
const STALE_TIME = 0.6;
/** 空闲/失败节点超过这么久没被需要就回收 */
const IDLE_CLEAN_TIME = 2.5;
/** 调度优先级分层：根 > 祖先 > 叶子 */
const PRIO_ROOT = 2e6;
const PRIO_ANCESTOR = 1e6;

/** 性能档位（移动端降 splitPx / 并发 / 节点上限，减少请求量与显存占用） */
export interface TileLayerOptions {
  splitPx?: number;
  maxJobs?: number;
  maxNodes?: number;
}

const _m4 = new THREE.Matrix4();
const _v = new THREE.Vector3();
const _s = new THREE.Sphere();

// ---------- 注记瓦片缓存（z15 及以下，供子瓦片裁切复用） ----------
const labelCache = new Map<string, Promise<HTMLImageElement | null>>();
function getLabelTile(z: number, x: number, y: number): Promise<HTMLImageElement | null> {
  const key = `${z}/${x}/${y}`;
  let p = labelCache.get(key);
  if (!p) {
    p = loadImageRetry(tdtUrl('cia_w', x, y, z), 1).catch(() => null);
    labelCache.set(key, p);
    if (labelCache.size > 400) {
      const first = labelCache.keys().next().value;
      if (first !== undefined) labelCache.delete(first);
    }
  }
  return p;
}

/** 瓦片对应的 DEM 层级：z≤10 不用（球面）；z11–13 共用 z9 / z10 粗 DEM；z≥14 用 z14 */
export function demLevelFor(z: number): number {
  if (z <= 10) return 0;
  if (z <= 12) return 9;
  if (z === 13) return 10;
  return 14;
}

/** 平面高程网格（无 DEM 时使用） */
const FLAT_GRID: HeightGrid = new Float32Array(256 * 256);

export class TileLayer {
  private nodes = new Map<string, TileNode>();
  private roots: TileNode[] = [];
  private queue: TileNode[] = [];
  private active = 0;
  private frame = 0;
  private time = 0;
  private focal = 1000;
  private camPos = new THREE.Vector3();
  private camDirX = 0;
  private camDirY = 1;
  private camDirZ = 0;
  private limbCos = 1;
  private limbSin = 0;
  private frustum = new THREE.Frustum();
  private leaves: TileNode[] = [];
  private renderSet = new Set<TileNode>();
  private shownSet = new Set<TileNode>();
  private modeAlphaNode: any;
  private solid = true;
  private loadedCount = 0;
  private evictTimer = 0;
  private maxPending = 8;
  private fogFar = 1e12;
  private splitPx = SPLIT_PX;
  private maxJobs = MAX_JOBS;
  private maxNodes = MAX_NODES;
  private demFailed = 0;
  /** 渲染集（实际绘制的地表瓦片集合）变化计数：贴地网格（路面/路肩/警示桩）据此重新贴合当前渲染地表 */
  surfaceRev = 0;
  private surfaceHash = 0;

  constructor(
    private scene: THREE.Scene,
    private refs: SiteRefs,
    private onProgress?: (label: string) => void,
    opts: TileLayerOptions = {},
  ) {
    this.splitPx = opts.splitPx ?? SPLIT_PX;
    this.maxJobs = opts.maxJobs ?? MAX_JOBS;
    this.maxNodes = opts.maxNodes ?? MAX_NODES;
    this.modeAlphaNode = uniform(1.0);
    for (let y = 0; y < 1 << ROOT_Z; y++) {
      for (let x = 0; x < 1 << ROOT_Z; x++) {
        this.roots.push(this.getNode(ROOT_Z, x, y, null));
      }
    }
  }

  setMode(xray: boolean): void {
    this.solid = !xray;
    this.modeAlphaNode.value = xray ? 0.26 : 1;
    for (const n of this.nodes.values()) {
      if (n.mesh && n.nearSite) n.mesh.castShadow = !xray && n.z >= 15;
    }
  }

  /** 雾的远端距离：完全被雾吞没（颜色 = 背景色）的瓦片直接剔除，不请求不渲染 */
  setFogFar(far: number): void {
    this.fogFar = far;
  }

  /** 已请求/加载但尚未完成的瓦片数（用于加载进度与首屏判定） */
  pending(): number {
    return this.active + this.queue.reduce((a, n) => a + (n.state === 'queued' ? 1 : 0), 0);
  }

  /** 当前视口的所有叶子瓦片都已就绪（或失败） */
  isInitialReady(): boolean {
    if (this.leaves.length === 0) return false;
    if (this.pending() > 0) return false;
    for (const l of this.leaves) if (l.state !== 'ready' && l.state !== 'failed') return false;
    return true;
  }

  stats(): TileLayerStats {
    let ready = 0;
    for (const n of this.nodes.values()) if (n.state === 'ready') ready++;
    let minZ = 99;
    let maxZ = 0;
    for (const l of this.leaves) {
      if (l.z < minZ) minZ = l.z;
      if (l.z > maxZ) maxZ = l.z;
    }
    const p = this.pending();
    if (p > this.maxPending) this.maxPending = p;
    return {
      nodes: this.nodes.size,
      ready,
      loading: this.active,
      queued: this.queue.length,
      leaves: this.leaves.length,
      rendered: this.renderSet.size,
      minZ: minZ === 99 ? 0 : minZ,
      maxZ,
      pending: p,
    };
  }

  /** 加载进度 0..1（pending 相对峰值下降的比例） */
  progress(): number {
    const p = this.pending();
    if (p > this.maxPending) this.maxPending = p;
    return Math.min(1, Math.max(0, 1 - p / Math.max(8, this.maxPending)));
  }

  // -------------------------------------------------------------------------
  private getNode(z: number, x: number, y: number, parent: TileNode | null): TileNode {
    const key = `${z}/${x}/${y}`;
    const hit = this.nodes.get(key);
    if (hit) return hit;
    const b = tileBounds(z, x, y);
    const dir = lonLatToDir(b.lonC, b.latC);
    const center = new THREE.Vector3(dir.x * R_EARTH, dir.y * R_EARTH - R_EARTH, dir.z * R_EARTH);
    const corner = lonLatToDir(b.lonW, b.latN);
    _v.set(corner.x * R_EARTH, corner.y * R_EARTH - R_EARTH, corner.z * R_EARTH);
    const radius = _v.distanceTo(center) * 1.06 + 700;
    const node: TileNode = {
      key,
      z,
      x,
      y,
      ...b,
      dirX: dir.x,
      dirY: dir.y,
      dirZ: dir.z,
      center,
      radius,
      angRad: Math.min(1.45, radius / R_EARTH),
      edge: metersPerTile(z, b.latC),
      state: 'idle',
      mesh: null,
      tex: null,
      alpha: null,
      fade: 0,
      priority: 0,
      lastWanted: -999,
      lastUsed: 0,
      children: null,
      parent,
      nearSite: false,
      retries: 0,
      seg: 1,
      grid: null,
      tz: 0,
      tx: 0,
      ty: 0,
      heights: null,
    };
    this.nodes.set(key, node);
    return node;
  }

  private ensure(node: TileNode, priority: number): void {
    node.lastWanted = this.time;
    if (priority > node.priority) node.priority = priority;
    if (node.state === 'idle') {
      node.state = 'queued';
      this.queue.push(node);
    }
  }

  private visit(node: TileNode): boolean {
    // 球面地平线/背面剔除：相机到地心的距离决定可见球冠（地平线角），瓦片角半径内任一角落入球冠即可见
    const cosC = node.dirX * this.camDirX + node.dirY * this.camDirY + node.dirZ * this.camDirZ;
    const ca = Math.cos(node.angRad);
    const sa = Math.sin(node.angRad);
    if (cosC < this.limbCos * ca - this.limbSin * sa) return false;

    _s.center.copy(node.center);
    _s.radius = node.radius;
    if (!this.frustum.intersectsSphere(_s)) return false;

    const d = Math.max(1, this.camPos.distanceTo(node.center));
    // 完全没入雾中的远瓦片：颜色与背景一致，直接剔除
    if (d - node.radius > this.fogFar + 300) return false;
    const edgePx = (node.edge / Math.max(1, d - node.radius * 0.25)) * this.focal;

    if (edgePx > this.splitPx && node.z < MAX_TILE_Z) {
      if (!node.children) {
        const x2 = node.x * 2;
        const y2 = node.y * 2;
        node.children = [
          this.getNode(node.z + 1, x2, y2, node),
          this.getNode(node.z + 1, x2 + 1, y2, node),
          this.getNode(node.z + 1, x2, y2 + 1, node),
          this.getNode(node.z + 1, x2 + 1, y2 + 1, node),
        ];
      }
      for (const c of node.children) if (c) this.visit(c);
      return true;
    }

    node.priority = Math.max(node.priority, edgePx);
    node.lastWanted = this.time;
    this.leaves.push(node);
    return true;
  }

  private nearestReadyAncestor(node: TileNode): TileNode | null {
    let a = node.parent;
    while (a && a.state !== 'ready') a = a.parent;
    return a;
  }

  /** 每帧调用：视锥遍历 → 请求瓦片 → 计算渲染集（含祖先兜底与淡入） */
  update(camera: THREE.PerspectiveCamera, heightPx: number, dt: number, time: number): void {
    this.frame++;
    this.time = time;
    this.camPos.copy(camera.position);
    // 相机相对地心 (0,-R,0) 的方向与地平线角
    const cx = this.camPos.x;
    const cy = this.camPos.y + R_EARTH;
    const cz = this.camPos.z;
    const D = Math.hypot(cx, cy, cz) || 1;
    this.camDirX = cx / D;
    this.camDirY = cy / D;
    this.camDirZ = cz / D;
    this.limbCos = Math.min(1, R_EARTH / D);
    this.limbSin = Math.sqrt(Math.max(0, 1 - this.limbCos * this.limbCos));
    this.focal = heightPx / (2 * Math.tan((camera.fov * Math.PI) / 360));
    _m4.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(_m4);

    for (const n of this.nodes.values()) n.priority = 0;
    this.leaves.length = 0;
    for (const r of this.roots) this.visit(r);

    // 1) 请求：叶子 + 祖先链。祖先（粗→细）绝对优先，保证任何时刻都有已就绪祖先兜底
    for (const leaf of this.leaves) {
      this.ensure(leaf, leaf.priority);
      let p = leaf.parent;
      while (p) {
        if (p.state !== 'ready') this.ensure(p, PRIO_ANCESTOR + (MAX_TILE_Z - p.z) * 1000);
        p = p.parent;
      }
    }
    // 根瓦片常驻：无论当前是否可见都确保就绪（地球视图与任何缩放级别的兜底基础）
    for (const r of this.roots) if (r.state !== 'ready') this.ensure(r, PRIO_ROOT);

    // 2) 渲染集：叶子就绪则渲染叶子（淡入中再垫一层最近就绪祖先）；否则由最近就绪祖先兜底
    this.renderSet.clear();
    for (const leaf of this.leaves) {
      if (leaf.state === 'ready') {
        this.renderSet.add(leaf);
        if (leaf.fade < 1) {
          const a = this.nearestReadyAncestor(leaf);
          if (a) this.renderSet.add(a);
        }
      } else {
        const a = this.nearestReadyAncestor(leaf);
        if (a) this.renderSet.add(a);
      }
    }

    // 应用可见性 / 淡入 / 透明度
    for (const n of this.shownSet) {
      if (!this.renderSet.has(n) && n.mesh) n.mesh.visible = false;
    }
    for (const n of this.renderSet) {
      if (!n.mesh) continue;
      if (n.state === 'ready') {
        n.fade = Math.min(1, n.fade + dt / FADE_TIME);
        n.lastUsed = this.time;
      }
      n.mesh.visible = true;
      n.mesh.renderOrder = 4 + n.z;
      if (n.alpha) n.alpha.value = (this.solid ? 1 : 0.26) * n.fade;
    }
    this.shownSet.clear();
    for (const n of this.renderSet) this.shownSet.add(n);

    // 渲染集签名：瓦片集合变化（LOD 切换 / 淡入完成 / 淘汰）时递增，供贴地网格重新取样渲染地表
    let sh = 0;
    for (const n of this.renderSet) {
      if (!n.mesh) continue;
      sh = (Math.imul(sh, 31) + (((n.x * 73856093) ^ (n.y * 19349663) ^ (n.z * 83492791)) | 0)) | 0;
    }
    if (sh !== this.surfaceHash) {
      this.surfaceHash = sh;
      this.surfaceRev++;
    }

    // 3) 请求队列：丢弃已不在视野内的陈旧请求，再按优先级（根 > 祖先 > 叶子）调度
    if (this.queue.length) {
      const keep: TileNode[] = [];
      for (const n of this.queue) {
        if (n.state !== 'queued') continue;
        if (this.time - n.lastWanted > STALE_TIME) {
          n.state = 'idle';
          continue;
        }
        keep.push(n);
      }
      this.queue = keep;
    }
    if (this.queue.length > 1) this.queue.sort((a, b) => b.priority - a.priority);
    while (this.active < this.maxJobs && this.queue.length) {
      const node = this.queue.shift()!;
      if (node.state !== 'queued') continue;
      this.startJob(node);
    }

    // 4) 定期淘汰离屏瓦片
    this.evictTimer += dt;
    if (this.evictTimer > 1.2) {
      this.evictTimer = 0;
      this.evict();
    }
  }

  // -------------------------------------------------------------------------
  private startJob(node: TileNode): void {
    node.state = 'loading';
    this.active++;
    this.loadTile(node)
      .catch((e) => {
        node.retries++;
        if (node.retries <= 3 || node.z <= ROOT_Z) {
          // 瞬时失败（如代理 502）：放回空闲队列，下一帧仍被需要时会重新入队；根瓦片无限重试
          node.state = 'idle';
          node.lastWanted = this.time;
        } else {
          console.warn('[MineTwin] 瓦片加载失败', node.key, e);
          node.state = 'failed';
        }
      })
      .finally(() => {
        this.active--;
      });
  }

  private async loadTile(node: TileNode): Promise<void> {
    const { z, x, y } = node;
    const imgP = loadImageRetry(tdtUrl('img_w', x, y, z), 2);
    // 注记：z<=15 用本级，z>15 从 z15 祖先裁切放大
    const lz = Math.min(z, LABEL_MAX_Z);
    const ldz = z - lz;
    const labP = getLabelTile(lz, x >> ldz, y >> ldz);
    // 地形：按分级共享的 DEM 瓦片（z≤10 不需要高程，用平面网格）
    const dz = demLevelFor(z);
    let gridP: Promise<HeightGrid | null>;
    let tx = 0;
    let ty = 0;
    if (dz === 0) {
      gridP = Promise.resolve(null);
    } else {
      const tdz = z - dz;
      tx = x >> tdz;
      ty = y >> tdz;
      // DEM 失败不拖垮影像：降级为平面网格
      gridP = getTerrainTile(dz, tx, ty).catch((e) => {
        if (this.demFailed < 3) {
          this.demFailed++;
          console.warn('[MineTwin] DEM 瓦片加载失败，降级为平面', `${dz}/${tx}/${ty}`, e);
        }
        return null;
      });
    }
    const [img, lab, grid] = await Promise.all([imgP, labP, gridP]);
    if (node.state !== 'loading') return; // 期间被回收/重置
    this.buildTile(node, img, lab, grid ?? FLAT_GRID, dz, tx, ty, ldz);
  }

  private buildTile(
    node: TileNode,
    img: HTMLImageElement,
    lab: HTMLImageElement | null,
    grid: HeightGrid,
    tz: number,
    tx: number,
    ty: number,
    ldz: number,
  ): void {
    // 1) 影像 + 注记合成 256² 纹理
    const cv = document.createElement('canvas');
    cv.width = 256;
    cv.height = 256;
    const ctx = cv.getContext('2d')!;
    ctx.drawImage(img, 0, 0, 256, 256);
    // 注记只放大到 2×（z16 用 z15 祖先裁切，透明度略降）；z17 不再放大，避免 4× 模糊大字
    if (lab && ldz <= 1) {
      const n = 1 << ldz;
      const sub = 256 / n;
      const sx = (node.x - ((node.x >> ldz) << ldz)) * sub;
      const sy = (node.y - ((node.y >> ldz) << ldz)) * sub;
      ctx.globalAlpha = ldz === 0 ? 1 : 0.8;
      ctx.drawImage(lab, sx, sy, sub, sub, 0, 0, 256, 256);
      ctx.globalAlpha = 1;
    }
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;

    // 2) 球面网格（顶点按墨卡托网格采样 DEM 高程，z≥14 且靠近场地时叠加合成工程）
    // 近景加密：z16 ≈ 9 m、z17 ≈ 3.5 m 顶点间距，保证采场 12 m 台阶与矿车贴地
    const seg = node.z <= 7 ? 8 : node.z <= 10 ? 12 : node.z <= 13 ? 16 : node.z === 14 ? 28 : node.z === 15 ? 40 : node.z === 16 ? 60 : 80;
    const n = seg + 1;
    const pos = new Float32Array(n * n * 3);
    const uvs = new Float32Array(n * n * 2);
    const cols = new Float32Array(n * n * 3);
    const heights = new Float32Array(n * n);
    const idx = new Uint32Array(seg * seg * 6);

    const localC = lonLatToLocal(node.lonC, node.latC);
    const nearSite =
      node.z >= 14 && Math.abs(localC.x) < SITE_INFLUENCE + node.edge && Math.abs(localC.z) < SITE_INFLUENCE + node.edge;

    const lats = new Float32Array(n);
    for (let j = 0; j < n; j++) {
      lats[j] = tileFToLonLat(node.x + 0.5, node.y + j / seg, node.z).lat;
    }
    const col = new THREE.Color();
    const { lonW, lonE } = node;
    const hasDem = tz > 0;
    for (let i = 0; i < n; i++) {
      const lon = lonW + (i / seg) * (lonE - lonW);
      for (let j = 0; j < n; j++) {
        const lat = lats[j];
        let h = 0;
        if (hasDem) {
          const tf = lonLatToTileF(lon, lat, tz);
          h = sampleHeightGrid(grid, tf.x - tx, tf.y - ty);
        }
        let r = 1;
        let g = 1;
        let b = 1;
        if (nearSite) {
          const loc = lonLatToLocal(lon, lat);
          if (Math.abs(loc.x) < SITE_INFLUENCE && Math.abs(loc.z) < SITE_INFLUENCE) {
            h = applySynthetic(loc.x, loc.z, h, this.refs);
            siteTintAt(loc.x, loc.z, h, this.refs, col);
            r = col.r;
            g = col.g;
            b = col.b;
          }
        }
        const d = lonLatToDir(lon, lat);
        const rr = R_EARTH + h;
        const k = j * n + i;
        pos[k * 3] = d.x * rr;
        pos[k * 3 + 1] = d.y * rr - R_EARTH;
        pos[k * 3 + 2] = d.z * rr;
        uvs[k * 2] = i / seg;
        uvs[k * 2 + 1] = 1 - j / seg;
        cols[k * 3] = r;
        cols[k * 3 + 1] = g;
        cols[k * 3 + 2] = b;
        heights[k] = h;
      }
    }
    let p = 0;
    for (let j = 0; j < seg; j++) {
      for (let i = 0; i < seg; i++) {
        const a = j * n + i;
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
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeVertexNormals();
    geo.computeBoundingSphere();

    const alpha = uniform(1.0);
    const mat = new THREE.MeshStandardNodeMaterial({
      vertexColors: true,
      roughness: 0.95,
      metalness: 0,
      map: tex,
      transparent: true,
      depthWrite: false,
    });
    mat.opacityNode = alpha.mul(this.modeAlphaNode);

    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = `tile-${node.key}`;
    mesh.receiveShadow = true;
    mesh.castShadow = this.solid && nearSite && node.z >= 15;
    mesh.visible = false;
    mesh.renderOrder = 4 + node.z;

    node.mesh = mesh;
    node.tex = tex;
    node.alpha = alpha;
    node.nearSite = nearSite;
    node.seg = seg;
    node.grid = hasDem ? grid : null;
    node.tz = tz;
    node.tx = tx;
    node.ty = ty;
    node.heights = heights;
    node.state = 'ready';
    node.fade = 0;
    node.lastUsed = this.time;
    this.scene.add(mesh);
    this.loadedCount++;
    this.onProgress?.(`瓦片 z${node.z} · ${this.loadedCount}`);
  }

  private disposeNode(node: TileNode): void {
    if (node.mesh) {
      this.scene.remove(node.mesh);
      node.mesh.geometry.dispose();
      (node.mesh.material as THREE.Material).dispose();
      node.mesh = null;
    }
    if (node.tex) {
      node.tex.dispose();
      node.tex = null;
    }
    node.alpha = null;
    node.heights = null;
    node.state = 'idle';
    node.fade = 0;
    this.shownSet.delete(node);
  }

  /** 从节点表里移除节点，并让父节点下次分裂时重建子节点 */
  private dropNode(node: TileNode): void {
    this.disposeNode(node);
    this.nodes.delete(node.key);
    if (node.parent) node.parent.children = null;
  }

  private evict(): void {
    // 1) 当前渲染路径（渲染集 + 叶子祖先链 + 根瓦片）永不淘汰
    const keep = new Set<TileNode>();
    for (const n of this.renderSet) keep.add(n);
    for (const leaf of this.leaves) {
      let p: TileNode | null = leaf.parent;
      while (p) {
        keep.add(p);
        p = p.parent;
      }
    }
    for (const r of this.roots) keep.add(r);

    // 2) 回收长期不再需要的空闲/失败节点（无 GPU 资源，仅回收节点表）
    for (const n of [...this.nodes.values()]) {
      if ((n.state === 'idle' || n.state === 'failed') && !keep.has(n) && this.time - n.lastWanted > IDLE_CLEAN_TIME) {
        this.dropNode(n);
      }
    }

    // 3) 超出上限时，按 LRU 淘汰不在当前渲染路径上的 ready 瓦片
    let readyCount = 0;
    for (const n of this.nodes.values()) if (n.state === 'ready') readyCount++;
    if (readyCount <= this.maxNodes) return;
    const cands: TileNode[] = [];
    for (const n of this.nodes.values()) {
      if (n.state === 'ready' && !keep.has(n)) cands.push(n);
    }
    cands.sort((a, b) => a.lastUsed - b.lastUsed);
    let count = readyCount;
    for (const n of cands) {
      if (count <= this.maxNodes * 0.85) break;
      this.dropNode(n);
      count--;
    }
  }

  dispose(): void {
    for (const n of this.nodes.values()) this.disposeNode(n);
    this.nodes.clear();
    this.leaves.length = 0;
    this.renderSet.clear();
    this.shownSet.clear();
    this.queue.length = 0;
  }

  // -------------------------------------------------------------------------
  // 地面碰撞查询：返回「当前实际渲染的瓦片网格」在本地坐标 (x, z) 处的高度，
  // 与 GPU 上的三角剖分逐三角形一致（同一份 DEM + 合成工程 + 同一网格分段）。
  // 矿车/贴地物体据此落位，避免用更细的场地高程场导致「飘在地表上方」。
  // -------------------------------------------------------------------------
  sampleSurfaceHeight(x: number, z: number): number | null {
    const ll = localToLonLat(x, z);
    const n = 1 << ROOT_Z;
    const t2 = lonLatToTileF(ll.lon, ll.lat, ROOT_Z);
    const rx = Math.floor(t2.x);
    const ry = Math.floor(t2.y);
    if (rx < 0 || ry < 0 || rx >= n || ry >= n) return null;
    let cur: TileNode | undefined = this.nodes.get(`${ROOT_Z}/${rx}/${ry}`);
    if (!cur || !cur.mesh) return null;
    // 沿已就绪的子瓦片向下走到覆盖该点的最深瓦片
    for (;;) {
      const node: TileNode = cur;
      if (!node.children) break;
      const tf = lonLatToTileF(ll.lon, ll.lat, node.z + 1);
      const dx = Math.floor(tf.x) - node.x * 2;
      const dy = Math.floor(tf.y) - node.y * 2;
      if (dx < 0 || dx > 1 || dy < 0 || dy > 1) break;
      const child: TileNode | null = node.children[dx + dy * 2] ?? null;
      if (!child || !child.mesh) break;
      cur = child;
    }
    // 该节点此刻不一定在渲染集里（例如相机已拉远、它只是旧的子瓦片）：上溯到最近的实际渲染祖先
    let drawn: TileNode | null = cur;
    while (drawn && !(drawn.mesh && this.renderSet.has(drawn))) drawn = drawn.parent;
    if (!drawn) return null;
    return this.sampleNodeHeight(drawn, ll.lon, ll.lat);
  }

  /** 射线拾取当前渲染的瓦片地表（返回世界坐标交点，无命中返回 null） */
  pickTerrain(raycaster: THREE.Raycaster): THREE.Vector3 | null {
    const sph = new THREE.Sphere();
    const cands: TileNode[] = [];
    for (const n of this.renderSet) {
      if (!n.mesh) continue;
      sph.center.copy(n.center);
      sph.radius = n.radius;
      if (!raycaster.ray.intersectsSphere(sph)) continue;
      cands.push(n);
    }
    const o = raycaster.ray.origin;
    cands.sort((a, b) => o.distanceTo(a.center) - a.radius - (o.distanceTo(b.center) - b.radius));
    for (const n of cands) {
      const hits = raycaster.intersectObject(n.mesh!, false);
      if (hits.length) return hits[0].point.clone();
    }
    return null;
  }

  /** 复现 buildTile 中某个网格顶点的高度 */
  private vertexHeight(node: TileNode, i: number, j: number): number {
    const seg = node.seg || 1;
    const lon = node.lonW + (i / seg) * (node.lonE - node.lonW);
    // buildTile 把纬度先写进 Float32Array 再使用；这里必须同样降精度，
    // 否则在采场台阶陡坎（12 m 高差、路面过渡带）处会因浮点舍入翻转台阶序号，复现高度偏差可达 9 m
    const lat = Math.fround(tileFToLonLat(node.x + 0.5, node.y + j / seg, node.z).lat);
    let h = 0;
    if (node.grid && node.tz > 0) {
      const tf = lonLatToTileF(lon, lat, node.tz);
      h = sampleHeightGrid(node.grid, tf.x - node.tx, tf.y - node.ty);
    }
    if (node.nearSite) {
      const loc = lonLatToLocal(lon, lat);
      if (Math.abs(loc.x) < SITE_INFLUENCE && Math.abs(loc.z) < SITE_INFLUENCE) {
        h = applySynthetic(loc.x, loc.z, h, this.refs);
      }
    }
    return h;
  }

  /** 在瓦片网格上按三角剖分（对角线 b–c）取高度 */
  private sampleNodeHeight(node: TileNode, lon: number, lat: number): number {
    const seg = Math.max(1, node.seg);
    const tf = lonLatToTileF(lon, lat, node.z);
    const fx = Math.min(seg - 1e-6, Math.max(0, (tf.x - node.x) * seg));
    const fy = Math.min(seg - 1e-6, Math.max(0, (tf.y - node.y) * seg));
    const i = Math.floor(fx);
    const j = Math.floor(fy);
    const u = fx - i;
    const v = fy - j;
    const heights = node.heights;
    let ha: number;
    let hb: number;
    let hc: number;
    let hd: number;
    if (heights) {
      const n = seg + 1;
      const o = j * n + i;
      ha = heights[o];
      hb = heights[o + 1];
      hc = heights[o + n];
      hd = heights[o + n + 1];
    } else {
      ha = this.vertexHeight(node, i, j);
      hb = this.vertexHeight(node, i + 1, j);
      hc = this.vertexHeight(node, i, j + 1);
      hd = this.vertexHeight(node, i + 1, j + 1);
    }
    if (u + v <= 1) return ha + (hb - ha) * u + (hc - ha) * v;
    return hd + (hc - hd) * (1 - u) + (hb - hd) * (1 - v);
  }
}
