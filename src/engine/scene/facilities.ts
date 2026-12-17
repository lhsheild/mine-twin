import * as THREE from 'three/webgpu';
import * as BufferGeometryUtils from 'three/addons/utils/BufferGeometryUtils.js';
import { SITE } from '../config';
import { mulberry32 } from '../util/noise';
import type { TerrainData } from '../terrain/heightfield';

type Bucket = 'matte' | 'metal' | 'glass';
type V3 = [number, number, number];

/** 三棱柱（山墙/双坡屋面下的墙体）：脊线沿 X，宽 w、深 d、脊高 rise，底面在 y=0 */
function makePrismGeometry(w: number, d: number, rise: number): THREE.BufferGeometry {
  const hw = w / 2;
  const hd = d / 2;
  const A0: V3 = [-hw, 0, -hd];
  const A1: V3 = [-hw, 0, hd];
  const A2: V3 = [-hw, rise, 0];
  const B0: V3 = [hw, 0, -hd];
  const B1: V3 = [hw, 0, hd];
  const B2: V3 = [hw, rise, 0];
  const tris: [V3, V3, V3][] = [
    [A0, B0, B2],
    [A0, B2, A2],
    [A1, A2, B2],
    [A1, B2, B1],
    [A0, A1, A2],
    [B0, B2, B1],
  ];
  const C: V3 = [0, rise * 0.3, 0];
  const pos: number[] = [];
  const push = (p: V3) => pos.push(p[0], p[1], p[2]);
  for (const [p, q, r] of tris) {
    const ux = q[0] - p[0], uy = q[1] - p[1], uz = q[2] - p[2];
    const vx = r[0] - p[0], vy = r[1] - p[1], vz = r[2] - p[2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const fx = (p[0] + q[0] + r[0]) / 3 - C[0];
    const fy = (p[1] + q[1] + r[1]) / 3 - C[1];
    const fz = (p[2] + q[2] + r[2]) / 3 - C[2];
    if (nx * fx + ny * fy + nz * fz < 0) {
      push(p);
      push(r);
      push(q);
    } else {
      push(p);
      push(q);
      push(r);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array((pos.length / 3) * 2), 2));
  geo.computeVertexNormals();
  return geo;
}

/**
 * 选厂几何累加器：所有静态构件按材质桶合并（顶点色），最终每种材质只产生 1 个 draw call。
 * 局部坐标：原点在选厂整平中心，+X 东、+Z 南、y=0 为选厂整平基准高程。
 */
class PlantBuilder {
  private buckets: Record<Bucket, THREE.BufferGeometry[]> = { matte: [], metal: [], glass: [] };

  private addGeo(bucket: Bucket, geo: THREE.BufferGeometry, color: THREE.ColorRepresentation, matrix: THREE.Matrix4) {
    const g = geo.index ? geo.toNonIndexed() : geo;
    if (g !== geo) geo.dispose();
    g.applyMatrix4(matrix);
    const c = color instanceof THREE.Color ? color : new THREE.Color(color);
    const cnt = g.attributes.position.count;
    const arr = new Float32Array(cnt * 3);
    for (let i = 0; i < cnt; i++) {
      arr[i * 3] = c.r;
      arr[i * 3 + 1] = c.g;
      arr[i * 3 + 2] = c.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    this.buckets[bucket].push(g);
  }

  private place(
    bucket: Bucket,
    geo: THREE.BufferGeometry,
    color: THREE.ColorRepresentation,
    x: number,
    y: number,
    z: number,
    ry = 0,
    rx = 0,
    rz = 0,
  ) {
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ'));
    const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(1, 1, 1));
    this.addGeo(bucket, geo, color, m);
  }

  /** 底面中心在 (x, yBase, z) 的盒子 */
  box(
    bucket: Bucket,
    color: THREE.ColorRepresentation,
    w: number,
    h: number,
    d: number,
    x: number,
    yBase: number,
    z: number,
    ry = 0,
    rx = 0,
    rz = 0,
  ) {
    const g = new THREE.BoxGeometry(w, h, d);
    g.translate(0, h / 2, 0);
    this.place(bucket, g, color, x, yBase, z, ry, rx, rz);
  }

  /** 竖直圆柱 / 圆台 / 圆锥（rTop=0） */
  cyl(
    bucket: Bucket,
    color: THREE.ColorRepresentation,
    rTop: number,
    rBot: number,
    h: number,
    x: number,
    yBase: number,
    z: number,
    seg = 16,
    open = false,
  ) {
    const g = new THREE.CylinderGeometry(rTop, rBot, h, seg, 1, open);
    g.translate(0, h / 2, 0);
    this.place(bucket, g, color, x, yBase, z);
  }

  /** 山墙三棱柱 */
  prism(bucket: Bucket, color: THREE.ColorRepresentation, w: number, d: number, rise: number, x: number, yBase: number, z: number, ry = 0) {
    this.place(bucket, makePrismGeometry(w, d, rise), color, x, yBase, z, ry);
  }

  /** 双坡屋面建筑：山墙体（墙色三棱柱）+ 金属屋面板（带挑檐）+ 屋脊盖板 */
  gable(
    x: number,
    yBase: number,
    z: number,
    w: number,
    d: number,
    rise: number,
    wallColor: THREE.ColorRepresentation,
    roofColor: THREE.ColorRepresentation,
    ry = 0,
    ov = 0.55,
    thick = 0.34,
  ) {
    this.prism('matte', wallColor, w, d, rise, x, yBase, z, ry);
    const angle = Math.atan2(rise, d / 2);
    const len = Math.hypot(d / 2, rise) + ov * 2;
    for (const sign of [1, -1]) {
      const g = new THREE.BoxGeometry(w + ov * 2, thick, len);
      g.rotateX(sign * angle);
      // 屋面沿法向抬离山墙三棱柱斜面（避免共面 z-fighting，同时留出檐口板厚）
      g.translate(0, rise / 2 + thick * 0.85, sign * (d / 4 + thick * 0.28));
      this.place('metal', g, roofColor, x, yBase, z, ry);
    }
    const cap = new THREE.BoxGeometry(w + ov * 2 + 0.1, 0.3, 1.15);
    cap.translate(0, rise + 0.43, 0);
    this.place('metal', cap, new THREE.Color(roofColor).multiplyScalar(0.82), x, yBase, z, ry);
  }

  /** 两点之间的矩形梁/板：截面 w（水平）× h（法向） */
  beam(bucket: Bucket, color: THREE.ColorRepresentation, p1: V3, p2: V3, w: number, h: number) {
    const dx = p2[0] - p1[0];
    const dy = p2[1] - p1[1];
    const dz = p2[2] - p1[2];
    const L = Math.hypot(dx, dy, dz);
    const horiz = Math.hypot(dx, dz);
    if (L < 1e-4) return;
    const g = new THREE.BoxGeometry(L, h, w);
    const pitch = Math.atan2(dy, horiz);
    const yaw = Math.atan2(-dz, dx);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    q.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), pitch));
    const mid = new THREE.Vector3((p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2, (p1[2] + p2[2]) / 2);
    const m = new THREE.Matrix4().compose(mid, q, new THREE.Vector3(1, 1, 1));
    this.addGeo(bucket, g, color, m);
  }

  /** 两点之间的圆管 */
  tube(bucket: Bucket, color: THREE.ColorRepresentation, p1: V3, p2: V3, r: number, seg = 8) {
    const a = new THREE.Vector3(p1[0], p1[1], p1[2]);
    const b = new THREE.Vector3(p2[0], p2[1], p2[2]);
    const dir = b.clone().sub(a);
    const L = dir.length();
    if (L < 1e-4) return;
    const g = new THREE.CylinderGeometry(r, r, L, seg, 1, false);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
    const mid = a.clone().add(b).multiplyScalar(0.5);
    const m = new THREE.Matrix4().compose(mid, q, new THREE.Vector3(1, 1, 1));
    this.addGeo(bucket, g, color, m);
  }

  /** 水平圆环（管道/护栏等）：中心 (x,y,z) */
  torus(bucket: Bucket, color: THREE.ColorRepresentation, R: number, tube: number, x: number, y: number, z: number) {
    const g = new THREE.TorusGeometry(R, tube, 6, 48);
    g.rotateX(Math.PI / 2);
    this.place(bucket, g, color, x, y, z);
  }

  /** 水平环带（平放在 y 高度） */
  ring(bucket: Bucket, color: THREE.ColorRepresentation, rIn: number, rOut: number, x: number, y: number, z: number, seg = 40) {
    const g = new THREE.RingGeometry(rIn, rOut, seg);
    g.rotateX(-Math.PI / 2);
    this.place(bucket, g, color, x, y, z);
  }

  /** 低多边形树冠球 */
  ball(bucket: Bucket, color: THREE.ColorRepresentation, r: number, x: number, y: number, z: number) {
    this.place(bucket, new THREE.IcosahedronGeometry(r, 1), color, x, y, z);
  }

  build(): THREE.Group {
    const group = new THREE.Group();
    group.name = 'plant-site';
    const mats: Record<Bucket, THREE.MeshStandardNodeMaterial> = {
      matte: new THREE.MeshStandardNodeMaterial({
        vertexColors: true,
        roughness: 0.9,
        metalness: 0.02,
        side: THREE.DoubleSide,
      }),
      metal: new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.48, metalness: 0.32 }),
      glass: new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.14, metalness: 0.55 }),
    };
    const names: Record<Bucket, string> = { matte: 'plant-matte', metal: 'plant-metal', glass: 'plant-glass' };
    for (const key of ['matte', 'metal', 'glass'] as Bucket[]) {
      const list = this.buckets[key];
      if (!list.length) continue;
      const merged = BufferGeometryUtils.mergeGeometries(list, false);
      for (const g of list) g.dispose();
      if (!merged) continue;
      merged.computeBoundingSphere();
      const mesh = new THREE.Mesh(merged, mats[key]);
      mesh.name = names[key];
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);
    }
    return group;
  }
}

/** 选厂建筑群与配套设施（按局部坐标建模，整体放在选厂整平中心） */
export function createFacilities(terrain: TerrainData): THREE.Group {
  const group = new THREE.Group();
  group.name = 'facilities';

  const P = SITE.plant;
  const baseY = terrain.plantBase;
  const b = new PlantBuilder();

  // 常用配色
  const C_WALL = 0xc9cfd2;
  const C_WALL2 = 0xb9c2c6;
  const C_ROOF = 0x3d5c78;
  const C_ROOF2 = 0x466884;
  const C_STEEL = 0xaab3b8;
  const C_STEEL_D = 0x7c8b96;
  const C_CONC = 0x8e9599;
  const C_GLASS = 0x2f4858;
  const C_FRAME = 0xc3c8c4;
  const C_YELLOW = 0xd0a43c;

  // 在 z = zFace 的墙面放窗（dir = +1 朝 +z，-1 朝 -z）
  const winX = (x: number, y: number, zFace: number, dir: 1 | -1, w: number, h: number, frameColor = C_FRAME) => {
    b.box('matte', frameColor, w + 0.5, h + 0.5, 0.2, x, y - h / 2 - 0.25, zFace + dir * 0.05);
    b.box('glass', C_GLASS, w, h, 0.26, x, y - h / 2, zFace + dir * 0.12);
  };
  // 在 x = xFace 的墙面放窗（dir = +1 朝 +x，-1 朝 -x）
  const winZ = (z: number, y: number, xFace: number, dir: 1 | -1, w: number, h: number, frameColor = C_FRAME) => {
    b.box('matte', frameColor, 0.2, h + 0.5, w + 0.5, xFace + dir * 0.05, y - h / 2 - 0.25, z);
    b.box('glass', C_GLASS, 0.26, h, w, xFace + dir * 0.12, y - h / 2, z);
  };

  // -------------------------------------------------------------------------
  // 1) 主厂房（磨矿 + 浮选联合车间）：北跨磨矿高跨 + 南跨浮选低跨
  // -------------------------------------------------------------------------
  {
    const xC = 52;
    // 混凝土基座
    b.box('matte', C_CONC, 102, 2.2, 54, xC, -0.8, 12);
    // 高跨（磨矿跨）：x[2,102], z[-14,10], 墙顶 26.2
    b.box('matte', C_WALL, 100, 25, 24, xC, 1.2, -2);
    b.gable(xC, 26.2, -2, 100, 24, 4.5, C_WALL, C_ROOF);
    // 低跨（浮选跨）：x[2,102], z[10,38], 墙顶 19.7
    b.box('matte', C_WALL2, 100, 18.5, 28, xC, 1.2, 24);
    b.gable(xC, 19.7, 24, 100, 28, 3.5, C_WALL2, C_ROOF2);

    // 高跨立面柱
    for (let k = 0; k <= 10; k++) {
      const x = 2 + k * 10;
      b.box('metal', C_STEEL, 0.8, 25, 0.5, x, 1.2, -14.15);
    }
    // 高跨北立面：上下两排带形窗（每跨 7.2 m）
    for (let k = 0; k < 10; k++) {
      const x = 7 + k * 10;
      winX(x, 21.6, -14, -1, 7.2, 2.4);
      winX(x, 10.6, -14, -1, 7.2, 2.6);
    }
    // 高跨南立面：低跨屋面上方的气窗带
    for (let k = 0; k < 10; k++) winX(7 + k * 10, 22.4, 10, 1, 7.2, 2.2);
    // 高跨东山墙（百叶两侧窄窗）与西山墙窗
    winZ(-11, 17.5, 102, 1, 3.2, 2.2);
    winZ(7, 17.5, 102, 1, 3.2, 2.2);
    winZ(-8, 20.0, 2, -1, 5.6, 2.6);
    // 东山大百叶通风口
    b.box('metal', 0x66757f, 0.35, 7.0, 12.5, 102.18, 13.2, -2);
    for (let k = 0; k < 4; k++) b.box('metal', 0x9fb0b8, 0.12, 0.45, 12.0, 102.4, 13.9 + k * 1.75, -2);

    // 低跨南立面柱 + 带形窗 + 设备大门
    for (let k = 0; k <= 10; k++) {
      const x = 2 + k * 10;
      b.box('metal', C_STEEL, 0.8, 18.5, 0.5, x, 1.2, 38.15);
    }
    const doorBays = new Set([2, 5, 8]);
    for (let k = 0; k < 10; k++) {
      const x = 7 + k * 10;
      winX(x, 15.4, 38, 1, 7.2, 2.2);
      if (doorBays.has(k)) {
        // 设备大门：深色门扇 + 黄色门框 + 雨棚
        b.box('glass', 0x3f4a52, 6.2, 6.8, 0.35, x, 1.2, 38.26);
        b.box('metal', C_YELLOW, 6.9, 0.45, 0.4, x, 8.0, 38.3);
        b.box('metal', C_YELLOW, 0.38, 6.8, 0.4, x - 3.25, 1.2, 38.3);
        b.box('metal', C_YELLOW, 0.38, 6.8, 0.4, x + 3.25, 1.2, 38.3);
        b.box('metal', C_STEEL_D, 7.2, 0.25, 1.8, x, 8.65, 39.0);
      } else {
        winX(x, 6.6, 38, 1, 7.2, 2.4);
      }
    }
    // 低跨东山墙：卷帘门 + 靠窗
    b.box('glass', 0x3f4a52, 0.35, 6.8, 8.0, 102.24, 1.2, 29);
    b.box('metal', C_YELLOW, 0.4, 0.45, 8.7, 102.28, 8.0, 29);
    for (const zz of [14.5, 21]) winZ(zz, 14.2, 102, 1, 5.0, 2.2);
    // 低跨西山墙
    for (const zz of [17, 27, 34]) winZ(zz, 12.5, 2, -1, 4.6, 2.2);

    // 架空管道（沿南墙外）与雨水管
    b.tube('metal', 0x9fb3bf, [4.5, 17.8, 38.6], [99.5, 17.8, 38.6], 0.45, 8);
    b.tube('metal', 0xc0ad8f, [4.5, 16.7, 39.3], [99.5, 16.7, 39.3], 0.3, 8);
    for (let k = 0; k <= 10; k++) {
      const x = 2 + k * 10;
      b.box('metal', C_STEEL_D, 0.25, 16.2, 0.25, x - 0.9, 1.2, 38.75);
      b.beam('metal', 0x8c9aa4, [x - 0.9, 15.7, 38.75], [x + 0.5, 17.4, 38.75], 0.18, 0.18);
    }

    // 屋脊通风器 + 采光带 + 屋面排风筒
    b.box('metal', 0xa6b3bb, 70, 1.9, 3.6, 52, 29.4, -2);
    b.box('metal', 0x40525f, 66, 0.55, 0.25, 52, 30.35, -3.85);
    b.box('metal', 0x40525f, 66, 0.55, 0.25, 52, 30.35, -0.15);
    b.box('metal', C_ROOF, 74, 0.28, 4.3, 52, 31.3, -2);
    b.box('metal', 0xa6b3bb, 58, 1.5, 2.8, 52, 22.4, 24);
    b.box('metal', 0x40525f, 54, 0.45, 0.22, 52, 23.1, 22.85);
    b.box('metal', 0x40525f, 54, 0.45, 0.22, 52, 23.1, 25.15);
    b.box('metal', C_ROOF2, 62, 0.24, 3.4, 52, 23.9, 24);
    // 屋面采光带（南坡 z=3.6、北坡 z=-8.2），沿坡面倾斜贴合
    {
      const southY = (z: number) => 30.7 - 0.375 * (z + 2);
      const northY = (z: number) => 30.7 + 0.375 * (z + 2);
      const slope = Math.atan2(4.5, 12);
      const sc = Math.cos(slope), ss = Math.sin(slope);
      for (const [x0, x1] of [
        [12, 48],
        [56, 92],
      ] as [number, number][]) {
        const L = x1 - x0, xc = (x0 + x1) / 2;
        const zS = 3.6;
        b.box('glass', 0x7d9ab0, L, 0.12, 1.9, xc, southY(zS) + 0.56 * sc, zS + 0.56 * ss, 0, slope, 0);
        const zN = -8.2;
        b.box('glass', 0x7d9ab0, L, 0.12, 1.9, xc, northY(zN) + 0.56 * sc, zN - 0.56 * ss, 0, -slope, 0);
      }
      // 排风筒 / 洗涤塔
      b.cyl('metal', 0xb4bfc5, 0.85, 0.95, 3.8, 15, southY(-7) - 0.4, -7, 12);
      b.cyl('metal', 0x8c9aa4, 0.98, 1.0, 0.35, 15, southY(-7) + 3.4, -7, 12);
      b.cyl('metal', 0xb4bfc5, 0.85, 0.95, 3.8, 26, southY(-7) - 0.4, -7, 12);
      b.cyl('metal', 0x8c9aa4, 0.98, 1.0, 0.35, 26, southY(-7) + 3.4, -7, 12);
      b.cyl('metal', 0xaab8bf, 1.55, 1.75, 5.2, 88, southY(5) - 1.8, 5, 14);
      b.cyl('metal', 0x8998a2, 1.78, 1.8, 0.4, 88, southY(5) + 3.4, 5, 14);
    }

    // 东侧室外钢梯塔（磨矿跨检修通道）
    {
      const tx0 = 103.7, tx1 = 107.3, tz0 = -7.4, tz1 = 1.4, th = 27.6;
      for (const [px, pz] of [
        [tx0, tz0],
        [tx1, tz0],
        [tx0, tz1],
        [tx1, tz1],
      ]) {
        b.box('metal', C_STEEL_D, 0.32, th, 0.32, px, 0, pz);
      }
      const landings = [8.6, 17.2, 25.6];
      for (const ly of landings) {
        b.box('metal', 0x8e9ba4, tx1 - tx0, 0.22, tz1 - tz0 + 0.4, (tx0 + tx1) / 2, ly, (tz0 + tz1) / 2);
        // 平台栏杆
        b.box('metal', 0xb3bfc6, 0.12, 1.0, tz1 - tz0 + 0.4, tx1 + 0.06, ly + 1.0, (tz0 + tz1) / 2);
        b.box('metal', 0xb3bfc6, tx1 - tx0, 1.0, 0.12, (tx0 + tx1) / 2, ly + 1.0, tz1 + 0.14);
        b.box('metal', 0xb3bfc6, tx1 - tx0, 1.0, 0.12, (tx0 + tx1) / 2, ly + 1.0, tz0 - 0.14);
      }
      // 之字形梯段
      let cy = 0.3;
      for (let i = 0; i < 6; i++) {
        const ny = Math.min(25.6, cy + 4.0);
        const za = i % 2 === 0 ? tz0 + 0.7 : tz1 - 0.7;
        const zb = i % 2 === 0 ? tz1 - 0.7 : tz0 + 0.7;
        b.beam('metal', 0x93a2ac, [tx0 + 0.9, cy, za], [tx0 + 0.9, ny, zb], 1.15, 0.16);
        // 简化扶手
        b.beam('metal', 0xb3bfc6, [tx0 + 0.35, cy + 0.95, za], [tx0 + 0.35, ny + 0.95, zb], 0.1, 0.1);
        b.beam('metal', 0xb3bfc6, [tx0 + 1.45, cy + 0.95, za], [tx0 + 1.45, ny + 0.95, zb], 0.1, 0.1);
        cy = ny;
      }
      // 顶层连接平台到东墙
      b.box('metal', 0x8e9ba4, 2.2, 0.22, 5.4, 103.0, 25.5, -2);
    }
  }

  // -------------------------------------------------------------------------
  // 2) 粗碎站（破碎厂房 + 受矿仓 + 除尘器 + 烟囱）
  // -------------------------------------------------------------------------
  {
    const cx = -92, cz = -62;
    // 基座 + 墙体 + 双坡屋面
    b.box('matte', C_CONC, 31, 2.6, 25, cx, -0.8, cz);
    b.box('matte', 0xaeb9c0, 30, 21.5, 24, cx, 1.0, cz);
    b.gable(cx, 22.5, cz, 30, 24, 3.5, 0xaeb9c0, 0x3f5e7a);
    // 立面柱与窗
    for (const x of [-107, -99, -92, -85, -77]) b.box('metal', C_STEEL, 0.65, 21.5, 0.45, x, 1.0, -49.85);
    for (const z of [-71, -62, -53]) b.box('metal', C_STEEL, 0.45, 21.5, 0.65, -76.85, 1.0, z);
    for (const x of [-99, -92, -85]) {
      winX(x, 15.4, -50, 1, 5.2, 2.2);
      winX(x, 8.8, -50, 1, 5.2, 2.4);
    }
    for (const z of [-65.5, -57.5]) {
      winZ(z, 15.4, -77, 1, 5.2, 2.2);
      winZ(z, 8.8, -77, 1, 5.2, 2.4);
    }
    // 屋面排风小塔
    b.box('metal', 0xa6b3bb, 8, 1.3, 2.6, cx + 4, 25.2, cz);
    b.box('metal', 0x40525f, 6.4, 0.4, 0.22, cx + 4, 25.75, cz - 1.32);

    // 受矿仓（东侧，带仓壁、矿石料面与警示压顶）
    {
      const hx = -64, hz = -72, h = 6.5;
      b.box('matte', 0x9aa1a4, 24, h, 1.3, hx, 0, hz - 8.35);
      b.box('matte', 0x9aa1a4, 24, h, 1.3, hx, 0, hz + 8.35);
      b.box('matte', 0x9aa1a4, 1.3, h, 15.4, hx - 11.35, 0, hz);
      b.box('matte', 0x9aa1a4, 1.3, h, 15.4, hx + 11.35, 0, hz);
      b.box('matte', 0x4d3f33, 21.4, 0.5, 15.4, hx, 4.7, hz);
      // 粗矿堆（仓内隆起）
      b.cyl('matte', 0x5d4c3d, 2.0, 8.6, 2.4, hx, 5.0, hz, 14);
      b.box('matte', 0x3e3934, 21.4, 0.4, 0.35, hx, 0.2, hz - 7.5);
      // 压顶警示条
      b.box('metal', C_YELLOW, 24.5, 0.35, 0.36, hx, h, hz + 8.35);
      b.box('metal', C_YELLOW, 24.5, 0.35, 0.36, hx, h, hz - 8.35);
      b.box('metal', C_YELLOW, 0.36, 0.35, 17.1, hx - 11.35, h, hz);
      b.box('metal', C_YELLOW, 0.36, 0.35, 17.1, hx + 11.35, h, hz);
    }

    // 除尘器（布袋除尘房 + 灰斗）+ 烟囱 + 风管
    {
      const bx = -101, bz = -44;
      b.box('metal', 0x96a2a9, 9, 11, 8, bx, 0.2, bz);
      b.box('metal', 0x7f8d96, 7.4, 1.0, 6.4, bx, 11.2, bz);
      b.cyl('metal', 0x8a979f, 2.6, 0.8, 2.8, bx, 1.0, bz, 12); // 灰斗（倒锥）
      b.cyl('metal', 0xb8c2c8, 0.55, 0.55, 4.2, bx - 1.2, 12.2, bz, 10);
      b.cyl('metal', 0xb8c2c8, 0.55, 0.55, 4.2, bx + 1.2, 12.2, bz, 10);
      b.tube('metal', 0x9aa6ad, [bx, 11.0, bz + 3.4], [-94, 15.5, -51.5], 0.48, 8);

      const sx = -108.5, sz = -70;
      b.cyl('matte', 0x9aa1a4, 2.3, 2.6, 2.6, sx, -0.4, sz, 16);
      b.cyl('metal', 0xcfd5d7, 1.32, 1.78, 33, sx, 2.0, sz, 18);
      b.cyl('metal', 0xc5503a, 1.48, 1.56, 2.0, sx, 25.4, sz, 18);
      b.cyl('metal', 0xc5503a, 1.4, 1.47, 2.0, sx, 29.6, sz, 18);
      b.cyl('metal', 0x8f9aa1, 1.46, 1.46, 0.55, sx, 34.7, sz, 18);
      b.tube('metal', 0x9aa6ad, [-100, 22.0, -64], [-107.2, 24.2, -69.4], 0.52, 8);
    }
  }

  // -------------------------------------------------------------------------
  // 3) 皮带输送廊道（粗碎站 → 转运塔 → 主厂房）+ 钢支腿
  // -------------------------------------------------------------------------
  {
    const steel = 0x75838d;
    const buildGallery = (p1: V3, p2: V3, supports: number[]) => {
      b.beam('metal', 0xa7b6c1, p1, p2, 4.4, 3.6);
      const dx = p2[0] - p1[0], dy = p2[1] - p1[1], dz = p2[2] - p1[2];
      const horiz = Math.hypot(dx, dz);
      const ux = -dz / horiz, uz = dx / horiz; // 水平横向单位向量
      // 屋面压条 + 底部走道
      b.beam('metal', C_ROOF, [p1[0], p1[1] + 1.95, p1[2]], [p2[0], p2[1] + 1.95, p2[2]], 4.9, 0.3);
      b.beam('metal', 0x6c7a85, [p1[0], p1[1] - 1.92, p1[2]], [p2[0], p2[1] - 1.92, p2[2]], 4.9, 0.26);
      // 两侧采光带
      for (const s of [1, -1]) {
        b.beam(
          'glass',
          0x6d8da4,
          [p1[0] + ux * 2.22 * s, p1[1] + 0.35, p1[2] + uz * 2.22 * s],
          [p2[0] + ux * 2.22 * s, p2[1] + 0.35, p2[2] + uz * 2.22 * s],
          0.18,
          0.95,
        );
      }
      // 钢支腿（门式桁架）
      for (const t of supports) {
        const cx = p1[0] + dx * t;
        const cy = p1[1] + dy * t;
        const cz = p1[2] + dz * t;
        const topY = cy - 2.05;
        if (topY < 1.5) continue;
        const lx = cx + ux * 1.8, lz = cz + uz * 1.8;
        const rx = cx - ux * 1.8, rz = cz - uz * 1.8;
        b.box('metal', steel, 0.34, topY + 0.3, 0.34, lx, -0.3, lz);
        b.box('metal', steel, 0.34, topY + 0.3, 0.34, rx, -0.3, rz);
        b.beam('metal', steel, [lx, topY, lz], [rx, topY, rz], 0.3, 0.32);
        b.beam('metal', steel, [lx, topY * 0.35, lz], [rx, topY, rz], 0.22, 0.24);
        b.beam('metal', steel, [rx, topY * 0.35, rz], [lx, topY, lz], 0.22, 0.24);
      }
    };
    const pA: V3 = [-76.5, 19.2, -58];
    const pT1: V3 = [-50.5, 17.0, -37.2];
    const pT2: V3 = [-41.5, 17.8, -33.5];
    const pB: V3 = [1.5, 23.8, -4.5];
    buildGallery(pA, pT1, [0.3, 0.62, 0.9]);
    buildGallery(pT2, pB, [0.22, 0.46, 0.7]);

    // 转运塔
    {
      const tx = -46, tz = -35.3;
      b.box('matte', C_CONC, 10, 2.6, 10, tx, -0.8, tz);
      b.box('metal', 0xb0bcc3, 9, 16.2, 9, tx, 1.0, tz);
      b.box('metal', 0x566a78, 10.4, 0.5, 10.4, tx, 17.2, tz);
      b.box('metal', 0xa6b3bb, 4.2, 1.4, 4.2, tx, 17.7, tz);
      for (const x of [tx - 2.6, tx, tx + 2.6]) {
        b.box('metal', C_STEEL, 0.55, 16.2, 0.45, x, 1.0, tz + 4.35);
      }
      winX(tx, 12.2, tz + 4.5, 1, 5.6, 1.9);
      winX(tx, 7.2, tz + 4.5, 1, 5.6, 1.9);
      winZ(tz, 12.2, tx + 4.5, 1, 5.6, 1.9);
      winZ(tz, 7.2, tx + 4.5, 1, 5.6, 1.9);
    }
  }

  // -------------------------------------------------------------------------
  // 4) 浓密池 ×2（敞开式钢混浓密机，含中心柱、旋转耙架、周边溢流槽与栏杆、斜梯）
  // -------------------------------------------------------------------------
  const liquids: { x: number; y: number; z: number; r: number }[] = [];
  {
    const buildThickener = (cx: number, cz: number, rot: number, stairAngle: number) => {
      const R = 23.5;
      b.cyl('matte', 0xa4aaac, R, R, 5.8, cx, -0.8, cz, 40, true); // 外壁
      b.cyl('matte', 0x8d9496, R - 1.4, R - 1.4, 5.2, cx, -0.5, cz, 40, true); // 内壁
      b.ring('matte', 0xbcc1c2, R - 1.5, R + 0.2, cx, 5.0, cz, 40); // 池顶压顶
      liquids.push({ x: cx, y: 4.35, z: cz, r: R - 1.45 });

      // 周边走道 + 双层护栏
      b.ring('matte', 0xb6bbba, R - 0.1, R + 1.7, cx, 4.78, cz, 40);
      b.torus('metal', 0xb7c2c8, R + 1.55, 0.075, cx, 5.72, cz);
      b.torus('metal', 0xb7c2c8, R + 1.55, 0.07, cx, 5.25, cz);
      for (let k = 0; k < 24; k++) {
        const a = (k / 24) * Math.PI * 2;
        const px = cx + Math.cos(a) * (R + 1.55);
        const pz = cz + Math.sin(a) * (R + 1.55);
        b.box('metal', 0xb7c2c8, 0.1, 1.0, 0.1, px, 4.78, pz);
      }

      // 中心柱 + 驱动头
      b.cyl('metal', 0xc4cbce, 1.45, 1.45, 8.2, cx, -0.2, cz, 16);
      b.box('metal', 0x7b8b96, 3.4, 1.3, 3.4, cx, 8.0, cz, rot);
      b.box('metal', 0x4f6f8c, 2.2, 1.0, 1.4, cx + Math.cos(rot) * 2.6, 8.15, cz - Math.sin(rot) * 2.6, rot);

      // 旋转耙架桥（横跨池面）+ 栏杆
      const bridgeLen = (R - 0.3) * 2;
      b.box('metal', 0x7d8f9a, bridgeLen, 0.65, 2.4, cx, 5.7, cz, rot);
      const cosR = Math.cos(rot), sinR = Math.sin(rot);
      for (const side of [1, -1]) {
        const ox = side * 1.08 * sinR, oz = side * 1.08 * cosR;
        b.box('metal', 0xb7c2c8, bridgeLen, 0.12, 0.13, cx + ox, 7.1, cz + oz, rot);
        b.box('metal', 0xb7c2c8, bridgeLen, 0.1, 0.12, cx + ox, 6.5, cz + oz, rot);
        for (let p = -22; p <= 22; p += 5.5) {
          const lx = p * cosR + side * 1.08 * sinR;
          const lz = -p * sinR + side * 1.08 * cosR;
          b.box('metal', 0xb7c2c8, 0.13, 1.05, 0.13, cx + lx, 6.35, cz + lz);
        }
      }

      // 斜梯（地面 → 周边走道）
      const a0 = stairAngle, a1 = stairAngle - 0.2;
      const gx = cx + Math.cos(a0) * (R + 3.2), gz = cz + Math.sin(a0) * (R + 3.2);
      const tx2 = cx + Math.cos(a1) * (R + 0.9), tz2 = cz + Math.sin(a1) * (R + 0.9);
      b.beam('metal', 0x8f9da6, [gx, 0.15, gz], [tx2, 4.78, tz2], 1.7, 0.2);
      b.beam('metal', 0xb7c2c8, [gx, 1.05, gz], [tx2, 5.7, tz2], 0.1, 0.1);
      b.beam('metal', 0xb7c2c8, [gx, 0.65, gz], [tx2, 5.3, tz2], 0.1, 0.1);
    };
    buildThickener(-16, -132, 0.42, 1.1);
    buildThickener(42, -132, -0.35, 1.72);
  }

  // 絮凝剂制备间 + 药剂罐
  {
    const x = 88, z = -120;
    b.box('matte', C_CONC, 19, 2.0, 12, x, -0.8, z);
    b.box('matte', 0xd7d2c2, 18, 6.0, 11, x, 0.5, z);
    b.gable(x, 6.5, z, 18, 11, 2.0, 0xd7d2c2, 0x48657e);
    for (const xx of [81.5, 88, 94.5]) {
      winX(xx, 4.2, -114.5, 1, 3.6, 1.6);
      winX(xx, 4.2, -125.5, -1, 3.6, 1.6);
    }
    b.box('glass', 0x3f4a52, 2.4, 3.0, 0.3, 79.06, 0.5, -120); // 西山墙门
    for (const [tx, tz, r, h] of [
      [74, -124.5, 1.6, 4.6],
      [70, -124.5, 1.6, 4.6],
    ] as [number, number, number, number][]) {
      b.cyl('metal', 0xc9d0d2, r, r, h, tx, 0.2, tz, 14);
      b.cyl('metal', 0x8f9aa1, r + 0.08, r + 0.08, 0.3, tx, 4.8, tz, 14);
      b.cyl('metal', 0x7d8f9a, r + 0.35, r + 0.35, 0.25, tx, 5.1, tz, 14);
    }
  }

  // -------------------------------------------------------------------------
  // 5) 成品库 / 备件库（钢结构门式刚架，带装卸月台与雨棚）
  // -------------------------------------------------------------------------
  {
    const cx = 118, cz = -78;
    b.box('matte', C_CONC, 67, 1.9, 35, cx, -0.8, cz);
    b.box('matte', 0xd3ccbb, 66, 11.2, 34, cx, 0.7, cz);
    b.gable(cx, 11.9, cz, 66, 34, 3.8, 0xd3ccbb, 0x3f5d7a);
    for (let k = 0; k < 9; k++) {
      const x = 88 + k * 7.5;
      b.box('metal', 0xb9b09c, 0.6, 11.2, 0.45, x, 0.7, -60.85);
      b.box('metal', 0xb9b09c, 0.6, 11.2, 0.45, x, 0.7, -95.15);
    }
    // 南立面卷帘门（3 扇）+ 黄色防撞柱 + 门头雨棚
    for (const dx of [101, 118, 135]) {
      b.box('metal', 0xb7ad96, 7.8, 7.5, 0.25, dx, 0.7, -60.8);
      b.box('glass', 0x4c5862, 7.2, 7.0, 0.34, dx, 0.9, -60.66);
      b.box('metal', C_YELLOW, 7.3, 0.35, 0.38, dx, 7.8, -60.64);
      for (const s of [-1, 1]) b.cyl('metal', C_YELLOW, 0.24, 0.24, 1.15, dx + s * 4.1, 0.8, -59.4, 10);
      // 装车月台
      b.box('matte', 0x9aa0a0, 8.4, 1.05, 6.0, dx, -0.25, -57.6);
      b.box('metal', 0x5c6973, 2.5, 0.12, 1.7, dx, 0.8, -55.1);
      b.beam('matte', 0xa9aead, [dx - 3.4, 0.8, -55.0], [dx - 3.4, 0.0, -53.6], 1.8, 0.22);
    }
    // 通长雨棚
    b.box('metal', 0x4a6680, 54, 0.26, 3.0, cx, 8.9, -59.4);
    for (const x of [92, 109.5, 126.5, 144]) b.cyl('metal', C_STEEL_D, 0.13, 0.16, 8.3, x, 0.5, -58.2, 8);
    // 东西山墙门窗
    for (const zz of [-88, -78, -68]) {
      winZ(zz, 7.8, 151, 1, 5.2, 1.8);
      winZ(zz, 7.8, 85, -1, 5.2, 1.8);
    }
    winX(cx, 8.2, -95, -1, 46, 2.0);
    // 屋脊通风器
    b.box('metal', 0xa8b4bb, 44, 0.95, 1.7, cx, 15.5, cz);
    b.box('metal', C_ROOF, 48, 0.24, 2.4, cx, 16.4, cz);
    // 北侧附房（备件棚，避让东侧环线道路）
    b.box('matte', 0xc8c2b2, 16, 4.8, 8, 110, 0, -99);
    b.box('metal', 0x4a6680, 17, 0.3, 9, 110, 4.9, -99);
    b.box('glass', 0x3f4a52, 0.3, 3.5, 4.2, 118.05, 0.1, -99);
  }

  // -------------------------------------------------------------------------
  // 6) 办公生活区（办公楼 A + 综合楼/食堂 B + 维修车库 C）
  // -------------------------------------------------------------------------
  const windowGridX = (cx: number, zFace: number, dir: 1 | -1, xs: number[], ys: number[], w: number, h: number) => {
    for (const x of xs) for (const y of ys) winX(cx + x, y, zFace, dir, w, h);
  };
  const windowGridZ = (cz: number, xFace: number, dir: 1 | -1, zs: number[], ys: number[], w: number, h: number) => {
    for (const z of zs) for (const y of ys) winZ(cz + z, y, xFace, dir, w, h);
  };

  // A. 办公楼（3 层，平屋顶）
  {
    const cx = 66, cz = 96;
    b.box('matte', 0x999f9f, 43, 1.4, 17, cx, -0.8, cz);
    b.box('matte', 0xece8db, 42, 11.0, 16, cx, 0.5, cz);
    b.box('matte', 0xd7d1c0, 42.3, 0.32, 16.3, cx, 4.15, cz);
    b.box('matte', 0xd7d1c0, 42.3, 0.32, 16.3, cx, 7.85, cz);
    b.box('matte', 0xd6d1c2, 43.2, 0.45, 17.2, cx, 11.5, cz); // 女儿墙压顶
    b.box('matte', 0xcdc8ba, 43.2, 0.45, 0.35, cx, 11.95, cz - 8.4);
    b.box('matte', 0xcdc8ba, 43.2, 0.45, 0.35, cx, 11.95, cz + 8.4);
    b.box('matte', 0xcdc8ba, 0.35, 0.45, 17.15, cx - 21.4, 11.95, cz);
    b.box('matte', 0xcdc8ba, 0.35, 0.45, 17.15, cx + 21.4, 11.95, cz);
    // 屋顶设备
    b.box('matte', 0xe6e1d2, 7, 2.6, 5, cx + 14, 11.95, cz);
    b.box('glass', 0x3d4b55, 1.2, 2.1, 0.2, cx + 14, 12.0, cz + 2.56);
    b.box('metal', 0xb3bcc1, 3.4, 1.3, 2.2, cx - 10, 11.95, cz - 3);
    b.box('metal', 0xb3bcc1, 3.4, 1.3, 2.2, cx - 5, 11.95, cz + 3);
    // 窗格
    const xs = Array.from({ length: 11 }, (_, k) => -18 + k * 3.6);
    const ys = [2.65, 6.35, 10.05];
    windowGridX(cx, cz + 8, 1, xs, ys, 2.4, 1.75);
    windowGridX(cx, cz - 8, -1, xs, ys, 2.4, 1.75);
    windowGridZ(cx, cx + 21, 1, [-3.5, 3.5], ys, 1.8, 1.75);
    windowGridZ(cx, cx - 21, -1, [-3.5, 3.5], ys, 1.8, 1.75);
    // 入口门厅 + 雨棚 + 台阶
    b.box('glass', 0x334d5e, 3.8, 3.0, 0.32, cx, 0.55, cz + 8.12);
    b.box('metal', C_ROOF, 8, 0.32, 3.4, cx, 4.35, cz + 9.5);
    b.cyl('metal', C_STEEL_D, 0.22, 0.22, 3.85, cx - 3.4, 0.5, cz + 10.8, 8);
    b.cyl('metal', C_STEEL_D, 0.22, 0.22, 3.85, cx + 3.4, 0.5, cz + 10.8, 8);
    b.box('matte', 0xb9b7ae, 8.4, 0.32, 2.6, cx, 0.12, cz + 9.6);
    b.box('matte', 0xb9b7ae, 7.4, 0.32, 1.8, cx, 0.12, cz + 8.5);
    b.box('metal', C_ROOF, 3.4, 0.5, 0.14, cx, 4.55, cz + 11.24);
  }

  // B. 综合楼 / 食堂（2 层，坡屋顶；位于主厂房与办公楼之间的中庭北侧，避开东南环线）
  {
    const cx = 84, cz = 66;
    b.box('matte', 0x999f9f, 39, 1.4, 17, cx, -0.8, cz);
    b.box('matte', 0xe4ddcb, 38, 7.6, 16, cx, 0.4, cz);
    b.gable(cx, 8.0, cz, 38, 16, 2.9, 0xe4ddcb, 0x96573f);
    b.box('matte', 0xd0c7b1, 38.3, 0.3, 16.3, cx, 4.15, cz);
    const xs = Array.from({ length: 9 }, (_, k) => -15 + k * 3.75);
    const ys = [2.55, 6.3];
    windowGridX(cx, cz + 8, 1, xs, ys, 2.2, 1.6);
    windowGridX(cx, cz - 8, -1, xs, ys, 2.2, 1.6);
    windowGridZ(cx, cx + 19, 1, [-3.6, 3.6], ys, 1.8, 1.6);
    windowGridZ(cx, cx - 19, -1, [-3.6, 3.6], ys, 1.8, 1.6);
    // 入口
    b.box('glass', 0x334d5e, 3.2, 2.8, 0.3, cx, 0.45, cz + 8.12);
    b.box('metal', 0x48657e, 6.2, 0.28, 2.6, cx, 3.65, cz + 9.3);
    b.cyl('metal', C_STEEL_D, 0.18, 0.18, 3.2, cx - 2.6, 0.45, cz + 10.3, 8);
    b.cyl('metal', C_STEEL_D, 0.18, 0.18, 3.2, cx + 2.6, 0.45, cz + 10.3, 8);
    b.box('matte', 0xb9b7ae, 6.6, 0.3, 2.0, cx, 0.1, cz + 9.3);
    // 屋顶烟道
    b.cyl('metal', 0xaab3b8, 0.55, 0.55, 2.4, cx + 11, 10.2, cz + 2, 10);
    b.cyl('metal', 0x8998a2, 0.75, 0.2, 0.4, cx + 11, 12.6, cz + 2, 10);
  }

  // C. 维修车库（单层，脊线沿 Z；停车场北侧）
  {
    const cx = 26, cz = 64;
    b.box('matte', 0x999f9f, 17, 1.3, 29, cx, -0.8, cz);
    b.box('matte', 0xd6cfbe, 16, 6.3, 28, cx, 0.4, cz);
    b.gable(cx, 6.7, cz, 28, 16, 2.4, 0xd6cfbe, 0x4c657c, Math.PI / 2);
    // 南山墙两扇卷帘门
    for (const dx of [-3.6, 3.6]) {
      b.box('metal', 0xb7ad96, 5.3, 5.8, 0.25, cx + dx, 0.4, cz + 14.08);
      b.box('glass', 0x46525a, 4.7, 5.3, 0.32, cx + dx, 0.5, cz + 14.18);
      b.box('metal', C_YELLOW, 4.8, 0.32, 0.36, cx + dx, 5.7, cz + 14.2);
    }
    for (const zz of [-8, 0, 8]) winZ(cz + zz, 4.2, cx + 8, 1, 3.2, 1.5);
    winZ(cz + 4, 4.2, cx - 8, -1, 3.2, 1.5);
    // 侧面空压机储罐
    b.cyl('metal', 0xb8c2c6, 1.0, 1.0, 3.2, cx + 11.5, 0, cz + 8, 12);
    b.cyl('metal', 0x8b98a1, 0.35, 1.0, 0.6, cx + 11.5, 3.2, cz + 8, 12);
  }

  // 办公楼西侧停车场（7 个车位 + 5 辆轿车）
  {
    const lotX = 32, lotZ = 96;
    b.box('matte', 0x6b7073, 24, 0.14, 24, lotX, 0.0, lotZ);
    for (let k = 0; k <= 7; k++) {
      b.box('matte', 0xdfe2df, 0.14, 0.03, 5.2, 21.6 + k * 3.2, 0.14, 89.5);
    }
    const carColors = [0xe6e6e2, 0xb9bec2, 0x40484e, 0xa24036, 0x3c5a7a];
    const carX = [23.2, 26.4, 32.8, 36.0, 39.2];
    for (let i = 0; i < carX.length; i++) {
      const x = carX[i], z = 89.5, col = carColors[i];
      b.box('matte', col, 1.76, 0.68, 4.1, x, 0.4, z);
      b.box('glass', 0x2b4352, 1.56, 0.52, 2.0, x, 1.08, z);
      b.box('matte', col, 1.5, 0.1, 1.7, x, 1.6, z);
      for (const [wx, wz] of [
        [-0.86, -1.32],
        [0.86, -1.32],
        [-0.86, 1.32],
        [0.86, 1.32],
      ]) {
        b.tube('matte', 0x24282b, [x + wx - 0.11, 0.33, z + wz], [x + wx + 0.11, 0.33, z + wz], 0.33, 10);
      }
    }
  }

  // -------------------------------------------------------------------------
  // 7) 110 kV 变电站（露天配电装置 + 2 台主变 + 门型构架 + 控制室 + 围墙）
  // -------------------------------------------------------------------------
  {
    const yx = 114, yz = -34, w = 36, d = 36;
    const cx = yx + w / 2, cz = yz + d / 2; // (132, -16)
    b.box('matte', 0xa6a8a3, w, 0.32, d, cx, -0.06, cz);
    // 围墙 + 立柱
    const fenceCol = 0xb7bfc2;
    const postCol = 0x7d8a92;
    const north = yz, south = yz + d, west = yx, east = yx + w;
    b.box('metal', fenceCol, w, 2.2, 0.12, cx, 0.24, north);
    b.box('metal', fenceCol, 19.5, 2.2, 0.12, west + 9.75, 0.24, south);
    b.box('metal', fenceCol, 10.5, 2.2, 0.12, east - 5.25, 0.24, south);
    b.box('metal', fenceCol, 0.12, 2.2, d, west, 0.24, cz);
    b.box('metal', fenceCol, 0.12, 2.2, d, east, 0.24, cz);
    for (let k = 0; k <= 7; k++) {
      const x = west + (k / 7) * w;
      b.box('metal', postCol, 0.24, 2.7, 0.24, x, 0.2, north);
      if (k <= 4 || k >= 6) b.box('metal', postCol, 0.24, 2.7, 0.24, x, 0.2, south);
    }
    for (let k = 1; k < 7; k++) {
      const z = north + (k / 7) * d;
      b.box('metal', postCol, 0.24, 2.7, 0.24, west, 0.2, z);
      b.box('metal', postCol, 0.24, 2.7, 0.24, east, 0.2, z);
    }
    // 大门立柱（对应南侧围栏 6 m 缺口）
    b.box('metal', C_YELLOW, 0.5, 3.0, 0.5, west + 19.5, 0.2, south);
    b.box('metal', C_YELLOW, 0.5, 3.0, 0.5, west + 25.5, 0.2, south);

    // 2 台主变压器
    for (const tx of [123, 135]) {
      const tz = -18;
      b.box('matte', 0xa2a6a5, 6, 0.35, 5.6, tx, 0.22, tz);
      b.box('metal', 0x8996a0, 4.2, 3.1, 4.6, tx, 0.55, tz);
      for (const s of [-1, 1]) {
        for (const fz of [-1.5, -0.5, 0.5, 1.5]) {
          b.box('metal', 0x75828c, 0.3, 1.9, 0.5, tx + s * 2.36, 1.1, tz + fz);
        }
      }
      for (const bx of [-1.2, 0, 1.2]) {
        b.cyl('metal', 0xd9d4c8, 0.2, 0.24, 1.5, tx + bx, 3.65, tz - 0.8, 8);
      }
      b.tube('metal', 0x8a97a0, [tx - 1.4, 4.55, tz + 1.7], [tx + 1.4, 4.55, tz + 1.7], 0.42, 10);
    }

    // 门型构架（2 跨）+ 母线
    const gantryZ = [-8, 0];
    for (const gz of gantryZ) {
      for (const gx of [117.5, 146.5]) {
        b.box('metal', 0x8b98a2, 0.42, 11, 0.42, gx, 0.2, gz);
        b.beam('metal', 0x8b98a2, [gx, 9.6, gz], [gx + (gx < 130 ? 2.2 : -2.2), 11.1, gz], 0.22, 0.24);
      }
      b.box('metal', 0x8b98a2, 30.2, 0.52, 0.42, 132, 10.8, gz);
      for (const ix of [124, 132, 140]) b.cyl('metal', 0xcfd5d5, 0.14, 0.16, 1.35, ix, 9.5, gz, 8);
    }
    for (const ix of [124, 132, 140]) {
      b.tube('metal', 0xa8b4bc, [ix, 11.45, -8], [ix, 11.45, 0], 0.09, 6);
      b.tube('metal', 0xa8b4bc, [ix, 10.95, -8], [ix, 10.95, 0], 0.07, 6);
    }

    // 控制室
    {
      const kx = 142, kz = -28;
      b.box('matte', 0xe0dbcd, 10, 5.4, 5, kx, 0.22, kz);
      b.box('metal', 0x6a7d8a, 10.6, 0.3, 5.6, kx, 5.62, kz);
      b.box('glass', 0x334d5e, 1.5, 2.3, 0.24, kx - 2, 0.32, kz + 2.53);
      winX(kx + 2, 3.4, kz + 2.5, 1, 2.6, 1.4);
      b.box('metal', 0xb3bcc1, 2.4, 1.0, 1.6, kx + 2.5, 5.92, kz);
    }
  }

  // -------------------------------------------------------------------------
  // 8) 水塔（支腿 + 环梁 + 储水罐 + 锥顶）
  // -------------------------------------------------------------------------
  {
    const cx = 132, cz = 56;
    b.cyl('matte', 0x9aa1a3, 2.6, 2.9, 1.2, cx, -0.4, cz, 18);
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2 + 0.3;
      const px = cx + Math.cos(a) * 5.6, pz = cz + Math.sin(a) * 5.6;
      b.cyl('metal', 0x8d9aa4, 0.24, 0.3, 17.4, px, 0.3, pz, 8);
      b.beam('metal', 0x8d9aa4, [cx + Math.cos(a) * 5.6, 0.8, cz + Math.sin(a) * 5.6], [cx + Math.cos(a + 1.047) * 5.6, 8.5, cz + Math.sin(a + 1.047) * 5.6], 0.14, 0.14);
    }
    for (const ry of [6.2, 11.4, 16.6]) b.torus('metal', 0x8d9aa4, 5.6, 0.11, cx, ry, cz);
    b.cyl('metal', 0x8d99a1, 0.4, 0.4, 17.2, cx, 0.4, cz, 10);
    b.cyl('matte', 0xe2e5e3, 7.4, 7.4, 7.5, cx, 17.5, cz, 28);
    b.cyl('matte', 0x3f6c8e, 7.48, 7.48, 0.8, cx, 19.1, cz, 28);
    b.cyl('matte', 0x3f6c8e, 7.48, 7.48, 0.8, cx, 23.2, cz, 28);
    b.cyl('metal', 0x42607c, 0.45, 7.95, 2.35, cx, 25.0, cz, 28);
    b.cyl('metal', 0x8d9aa4, 0.22, 0.22, 1.0, cx, 27.3, cz, 8);
    // 附壁爬梯
    b.box('metal', C_STEEL_D, 0.5, 24, 0.14, cx - 7.55, 1.2, cz, 0);
  }

  // -------------------------------------------------------------------------
  // 9) 机修车间（西侧）：两跨大门 + 雨棚
  // -------------------------------------------------------------------------
  {
    const cx = -76, cz = 52;
    b.box('matte', C_CONC, 31, 2.2, 19, cx, -0.8, cz);
    b.box('matte', 0xd1cab8, 30, 8.0, 18, cx, 0.5, cz);
    b.gable(cx, 8.5, cz, 30, 18, 2.6, 0xd1cab8, 0x56646f);
    for (const zz of [43.85, 61.15]) {
      for (const x of [-86, -76, -66]) b.box('metal', C_STEEL, 0.6, 8.0, 0.4, x, 0.5, zz);
    }
    for (const zz of [47.5, 56.5]) {
      b.box('metal', 0xb7ad96, 0.22, 5.6, 6.9, -60.86, 0.5, zz);
      b.box('glass', 0x3f4a52, 0.3, 5.3, 6.4, -60.76, 0.6, zz);
      b.box('metal', C_YELLOW, 0.36, 0.34, 6.5, -60.74, 5.8, zz);
    }
    for (const x of [-82, -70]) winX(x, 4.4, 61, 1, 4.2, 1.7);
    for (const x of [-82, -70]) winX(x, 4.4, 43, -1, 4.2, 1.7);
    winZ(52, 4.4, -91, -1, 3.6, 1.7);
    // 东侧检修雨棚
    b.box('metal', 0x7a8a94, 4.4, 0.28, 14, -58.8, 6.5, 52);
    for (const zz of [46.2, 57.8]) b.cyl('metal', C_STEEL_D, 0.15, 0.18, 6.0, -56.8, 0.4, zz, 8);
    b.box('metal', 0xa6b3bb, 10, 1.1, 1.9, cx, 11.0, cz);
  }

  // -------------------------------------------------------------------------
  // 10) 堆场：粗矿堆 + 废石/表土堆
  // -------------------------------------------------------------------------
  {
    // 粗矿堆（选厂西侧）
    b.cyl('matte', 0x54463b, 1.0, 15, 6.8, -72, -0.2, 14, 22);
    b.cyl('matte', 0x5f4f42, 0.7, 9, 4.2, -57, -0.2, 23, 18);
    // 废石 / 表土堆
    b.cyl('matte', 0x7f786c, 0.8, 11, 4.8, -72, -0.2, 100, 20);
    b.cyl('matte', 0x8b8476, 0.5, 6.2, 3.0, -59, -0.2, 104, 16);
  }

  // -------------------------------------------------------------------------
  // 11) 管廊（主厂房北墙 → 浓密池）：钢支架 + 双管 + 阀组
  // -------------------------------------------------------------------------
  {
    const px = 30;
    for (const z of [-24, -40, -56, -72, -88, -100]) {
      b.box('metal', 0x7a8994, 0.28, 8.2, 0.28, px - 1.8, 0, z);
      b.box('metal', 0x7a8994, 0.28, 8.2, 0.28, px + 1.8, 0, z);
      b.box('metal', 0x7a8994, 4.5, 0.28, 0.32, px, 8.0, z);
      b.beam('metal', 0x7a8994, [px - 1.8, 1.2, z], [px + 1.8, 7.6, z], 0.16, 0.16);
    }
    b.tube('metal', 0x9fb3bf, [px - 0.95, 8.9, -14], [px - 0.95, 8.9, -106], 0.5, 10);
    b.tube('metal', 0xc0ad8f, [px + 0.95, 8.68, -14], [px + 0.95, 8.68, -106], 0.36, 10);
    b.tube('metal', 0x8fa0aa, [px + 0.1, 9.55, -30], [px + 0.1, 9.55, -106], 0.2, 8);
    b.box('metal', 0x7d8f9a, 3.6, 1.3, 1.8, px, 8.3, -104.5);
    b.cyl('metal', 0xb7a98d, 0.35, 0.35, 1.6, px - 1.0, 9.6, -104.5, 10);
    b.cyl('metal', 0x9fb3bf, 0.35, 0.35, 1.6, px + 1.0, 9.6, -104.5, 10);
  }

  // -------------------------------------------------------------------------
  // 12) 路灯、高杆灯
  // -------------------------------------------------------------------------
  {
    const lamp = (x: number, z: number, yaw: number) => {
      b.cyl('matte', 0x9aa1a3, 0.32, 0.38, 0.7, x, -0.2, z, 8);
      b.cyl('metal', 0x8b979e, 0.11, 0.18, 9.2, x, 0.4, z, 8);
      const ax = x + Math.cos(yaw) * 1.85;
      const az = z + Math.sin(yaw) * 1.85;
      b.beam('metal', 0x8b979e, [x, 9.45, z], [ax, 9.65, az], 0.15, 0.15);
      b.box('glass', 0xf2eecb, 0.85, 0.2, 0.42, ax + Math.cos(yaw) * 0.35, 9.55, az + Math.sin(yaw) * 0.35, -yaw);
    };
    // 北侧道路（臂朝北 -z）
    for (const [x, z] of [
      [-40, -168],
      [10, -160],
      [70, -153],
      [117, -143],
    ]) {
      lamp(x, z, -Math.PI / 2);
    }
    // 东侧道路（臂朝东 +x）
    for (const [x, z] of [
      [163, -55],
      [158, -2],
      [156, 50],
    ]) {
      lamp(x, z, 0);
    }
    // 南侧道路（臂朝南 +z；退至路面平台外 2 m 以上）
    for (const [x, z] of [
      [90, 110],
      [36, 116],
      [-14, 119],
    ]) {
      lamp(x, z, Math.PI / 2);
    }

    const flood = (x: number, z: number) => {
      b.box('matte', 0x9aa1a3, 2.2, 1.0, 2.2, x, -0.4, z);
      b.cyl('metal', 0x8d99a0, 0.22, 0.52, 30, x, 0.2, z, 12);
      b.box('metal', 0x5a6872, 4.8, 0.35, 0.4, x, 29.5, z);
      for (let k = -2; k <= 2; k++) {
        b.box('metal', 0x4f5c66, 0.62, 0.62, 0.24, x + k * 0.85, 29.95, z + 0.16);
        b.box('glass', 0xf5efc4, 0.5, 0.48, 0.1, x + k * 0.85, 30.02, z + 0.3);
      }
    };
    flood(-50, -20);
    flood(76, -104);
  }

  // -------------------------------------------------------------------------
  // 13) 绿化（低多边形行道树 / 绿篱）
  // -------------------------------------------------------------------------
  {
    const rnd = mulberry32(20261218);
    const rr = (a: number, b: number) => a + (b - a) * rnd();
    const greens = [0x3f6b3a, 0x4a7a42, 0x35603a, 0x527f47, 0x456f3d];
    const tree = (x: number, z: number, scale = 1) => {
      const s = scale * rr(0.85, 1.18);
      b.cyl('matte', 0x6a5741, 0.2 * s, 0.34 * s, 2.4 * s, x, -0.1, z, 7);
      const g1 = greens[Math.floor(rnd() * greens.length)];
      const g2 = greens[Math.floor(rnd() * greens.length)];
      b.ball('matte', g1, 2.35 * s, x, 4.35 * s, z);
      b.ball('matte', g2, 1.65 * s, x + rr(-0.9, 0.9), 3.45 * s, z + rr(-0.9, 0.9));
    };
    const spots: [number, number, number?][] = [
      // 办公楼南侧行道树（仅西段，东段让位给东南环线；避开集结点 x≈60~84）
      [44, 111.5], [52, 112],
      // 办公楼与综合楼之间的中庭树列
      [48, 81.5], [58, 81], [68, 81.5], [80, 81.5], [92, 81], [100, 82],
      // 停车场西侧
      [17.5, 85], [17, 92.5], [17, 100], [17.5, 107.5],
      // 车库北侧 / 西侧
      [12, 56], [12, 68], [12, 78],
      // 车库与综合楼之间
      [42, 58], [48, 70], [56, 62],
      // 主厂房东侧 / 变电站南侧隔离绿带
      [110, 34], [116, 38], [122, 30], [148, 24],
      // 仓库南侧（装卸区西端）
      [86, -56], [94, -55.5],
    ];
    for (const [x, z, s] of spots) tree(x, z, s ?? 1);
  }

  const plant = b.build();
  plant.position.set(P.x, baseY, P.z);
  group.add(plant);

  // 浓密池液面（半透明矿浆色）
  const slurryMat = new THREE.MeshStandardNodeMaterial({
    color: 0x5f6a52,
    roughness: 0.24,
    metalness: 0.18,
    transparent: true,
    opacity: 0.94,
  });
  for (const l of liquids) {
    const disc = new THREE.Mesh(new THREE.CircleGeometry(l.r, 40), slurryMat);
    disc.rotation.x = -Math.PI / 2;
    disc.position.set(l.x, l.y, l.z);
    disc.receiveShadow = true;
    disc.name = 'thickener-slurry';
    plant.add(disc);
  }

  // 尾矿库水面（世界坐标）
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
