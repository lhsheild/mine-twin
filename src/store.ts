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
  fps: 0,

  /** 移动端布局（窄屏 / 触屏）与底部抽屉：none | left(控制) | right(监测) */
  isMobile: false,
  sheet: 'none' as 'none' | 'left' | 'right',

  /** 视图：地球 / 矿区 */
  view: 'site' as 'site' | 'globe',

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
} = {
  triggerSlopeSpike: null,
  focusView: null,
  focusBorehole: null,
  clearBorehole: null,
};
