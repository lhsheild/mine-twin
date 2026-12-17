import { reactive } from 'vue';
import { SITE } from './engine/config';
import type { BoreholeInfo } from './engine/geology/boreholes';

export interface SensorView {
  id: string;
  name: string;
  type: string;
  value: number;
  unit: string;
  threshold: number;
  status: 'ok' | 'warn' | 'danger';
  digits: number;
}

export interface EventView {
  id: number;
  time: string;
  level: 'info' | 'warn' | 'danger';
  text: string;
}

export interface AlarmView {
  sensorId: string;
  name: string;
  value: number;
  unit: string;
  threshold: number;
  message: string;
}

export const store = reactive({
  ready: false,
  backend: '—',
  /** 渲染后端偏好：'webgpu' = 优先 WebGPU（不可用时自动回退 WebGL2），'webgl2' = 强制 WebGL2 */
  backendPref: 'webgpu' as 'webgpu' | 'webgl2',
  /** 正在切换渲染后端（重建引擎期间为 true） */
  backendBusy: false,
  /** 偏好 WebGPU 但回退到 WebGL2 的原因（用于提示用户） */
  webgpuReason: '' as '' | 'insecure' | 'no-api' | 'no-adapter',
  /** 顶栏临时提示（如切换 WebGPU 失败原因），数秒后自动消失 */
  backendNotice: '',
  fps: 0,

  /** 移动端布局（窄屏 / 触屏）与底部抽屉：none | left(控制) | right(监测) */
  isMobile: false,
  sheet: 'none' as 'none' | 'left' | 'right',

  /** 视图：地球 / 矿区 */
  view: 'site' as 'site' | 'globe',
  /** 矿区子视图（顶栏高亮用；地球视图由 view 表达） */
  currentView: 'overview' as 'overview' | 'pit' | 'plant' | 'pond',

  loading: {
    active: true,
    text: '准备加载…',
    pct: 0,
  },

  terrainSource: '—' as '—' | 'dem' | 'procedural',
  globeAvailable: false,

  mode: 'solid' as 'solid' | 'xray',
  cutX: SITE.ore.maxX as number,

  showBoreholes: true,
  showTrucks: true,
  showSensors: true,

  /** 当前选中的钻孔（点击场景中的钻孔柱弹出详情卡片） */
  selectedBorehole: null as BoreholeInfo | null,

  /** 通视分析（WebGPU compute / CPU 兜底） */
  viewshed: {
    active: false,
    picking: false,
    busy: false,
    observer: null as { x: number; z: number; h: number } | null,
    target: null as { x: number; z: number; h: number } | null,
    coverage: 0,
    visible: 0,
    total: 0,
    computeMs: 0,
    backend: '' as '' | 'WebGPU' | 'CPU',
    los: '' as '' | 'visible' | 'blocked',
    losDist: 0,
    hint: '点击「通视分析」后在地表选一个观察点',
  },

  /** 监测布点（自动选点方案） */
  placement: {
    active: false,
    busy: false,
    station: null as { x: number; z: number; h: number } | null,
    stationCoverage: 0,
    points: [] as { x: number; z: number; h: number; gain: number }[],
    coverage: 0,
    slopeCells: 0,
    computeMs: 0,
    backend: '' as '' | 'WebGPU' | 'CPU',
    hint: '自动选观测站与 6 个监测点：均与观测站通视并使边坡监测覆盖率最大',
  },

  sensors: [] as SensorView[],
  events: [] as EventView[],
  alarm: null as AlarmView | null,

  stats: {
    oreTons: 0,
    avgGrade: 0,
    maxGrade: 0,
    truckCount: 0,
    boreholeCount: 0,
    simTime: 0,
  },
});

/** 由引擎注册的命令式接口，供 UI 按钮调用 */
export const engineApi: {
  triggerSlopeSpike: (() => void) | null;
  focusView: ((name: 'globe' | 'overview' | 'pit' | 'plant' | 'pond') => void) | null;
  /** 飞到指定钻孔并选中 */
  focusBorehole: ((index: number) => void) | null;
  /** 取消钻孔选中 */
  clearBorehole: (() => void) | null;
  /** 通视分析按钮：未开始→进入选点；选点中→取消；已有结果→清除 */
  toggleViewshed: (() => void) | null;
  /** 监测布点按钮：未开始→计算；已有结果→清除 */
  togglePlacement: (() => void) | null;
  /** 切换渲染后端（重建引擎，不刷新页面） */
  switchBackend: ((pref: 'webgpu' | 'webgl2') => Promise<void>) | null;
} = {
  triggerSlopeSpike: null,
  focusView: null,
  focusBorehole: null,
  clearBorehole: null,
  toggleViewshed: null,
  togglePlacement: null,
  switchBackend: null,
};
