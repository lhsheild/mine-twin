import { ANCHOR, tierBlock } from './geo/mercator';

export { ANCHOR };

/**
 * 矿区场地配置（本地 ENU 坐标系：X 东、Y 上、Z 南，单位：米，原点为锚点）。
 * 地形与影像来自真实数据（天地图多级影像 + Terrarium 高程）；采场/矿体/监测等为程序化合成的演示数据。
 */
export const SITE = {
  /** 场地半边长（z=15 的 5×5 天地图瓦片块 ≈ 2.81 km） */
  half: tierBlock(15, 5).width / 2,
  grid: 448,

  /** 无 DEM 时的程序化回退基准高程 */
  plateau: 140,

  pit: { rx: 360, rz: 290, benches: 10, benchH: 12 },

  dump: { x: -560, z: 430, r: 230, h: 46 },

  pond: { x: -600, z: -420, r: 150, depth: 30, drop: 12 },

  /** 选厂工业场地：r×0.78 以内整平到 plantBase（约 195 m 半径），外圈过渡回自然地形 */
  plant: { x: 560, z: 40, r: 250 },

  /** 矿体品位场水平范围（世界坐标，纵向范围由采场底高程动态决定） */
  ore: { minX: -420, maxX: 420, minZ: -340, maxZ: 340 },

  /** 地质体网格分辨率 */
  oreRes: { w: 96, h: 64, d: 96 },
} as const;

export const GRADE_RANGE = { min: 35, max: 70 } as const;

/** 相机-目标距离小于该值时显示场地细节（建筑/矿卡/钻孔/监测点/矿体） */
export const DETAIL_DIST = 12000;
