export type SensorType = 'slope' | 'water' | 'dust' | 'noise';
export type SensorStatus = 'ok' | 'warn' | 'danger';

export interface SensorState {
  id: string;
  name: string;
  type: SensorType;
  value: number;
  unit: string;
  threshold: number;
  warn: number;
  status: SensorStatus;
  /** 展示精度 */
  digits: number;
}

export interface SimEvent {
  id: number;
  time: string;
  level: 'info' | 'warn' | 'danger';
  text: string;
}

export interface AlarmState {
  sensorId: string;
  name: string;
  value: number;
  unit: string;
  threshold: number;
  message: string;
}

function fmtClock(t: number): string {
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/** 前端内置的实时数据模拟器：矿卡/传感器/告警事件，全部为合成数据 */
export class Simulator {
  sensors: SensorState[] = [
    { id: 'GNSS-01', name: '边坡 GNSS-01', type: 'slope', value: 1.1, unit: 'mm/d', threshold: 3.0, warn: 2.0, status: 'ok', digits: 2 },
    { id: 'GNSS-02', name: '边坡 GNSS-02', type: 'slope', value: 1.4, unit: 'mm/d', threshold: 3.0, warn: 2.0, status: 'ok', digits: 2 },
    { id: 'GNSS-03', name: '边坡 GNSS-03', type: 'slope', value: 1.2, unit: 'mm/d', threshold: 3.0, warn: 2.0, status: 'ok', digits: 2 },
    { id: 'GNSS-04', name: '边坡 GNSS-04', type: 'slope', value: 1.0, unit: 'mm/d', threshold: 3.0, warn: 2.0, status: 'ok', digits: 2 },
    { id: 'GNSS-05', name: '边坡 GNSS-05', type: 'slope', value: 1.3, unit: 'mm/d', threshold: 3.0, warn: 2.0, status: 'ok', digits: 2 },
    { id: 'GNSS-06', name: '边坡 GNSS-06', type: 'slope', value: 1.1, unit: 'mm/d', threshold: 3.0, warn: 2.0, status: 'ok', digits: 2 },
    { id: 'WL-01', name: '尾矿库水位', type: 'water', value: 121.8, unit: 'm', threshold: 124.0, warn: 123.0, status: 'ok', digits: 2 },
    { id: 'DUS-01', name: '粉尘 PM10', type: 'dust', value: 1.4, unit: 'mg/m³', threshold: 3.0, warn: 2.2, status: 'ok', digits: 2 },
    { id: 'NOI-01', name: '厂界噪声', type: 'noise', value: 64.2, unit: 'dB', threshold: 75, warn: 70, status: 'ok', digits: 1 },
  ];

  events: SimEvent[] = [];
  alarm: AlarmState | null = null;
  simTime = 0;

  private eventId = 0;
  private spikeStart = -1;
  private spikeDur = 30;
  private lastPeriodic = 0;
  private phase = 0;

  constructor() {
    this.pushEvent('info', '系统就绪：已接入 9 个监测点、20 辆矿卡实时定位');
  }

  private pushEvent(level: SimEvent['level'], text: string) {
    this.events.unshift({ id: ++this.eventId, time: fmtClock(this.simTime), level, text });
    if (this.events.length > 24) this.events.length = 24;
  }

  /** 手动触发边坡位移突增（演示用） */
  triggerSlopeSpike() {
    this.spikeStart = this.simTime;
    this.pushEvent('warn', '人工注入事件：GNSS-03 位移速率开始上升');
  }

  private slopeTarget(id: string): number {
    const idx = Number(id.slice(-2)) - 1;
    const base = [1.1, 1.4, 1.2, 1.0, 1.3, 1.1][idx] ?? 1.1;
    const wobble = Math.sin(this.simTime * 0.45 + idx * 1.7) * 0.25;
    if (id !== 'GNSS-03' || this.spikeStart < 0) return base + wobble;
    const dt = this.simTime - this.spikeStart;
    if (dt > this.spikeDur) return base + wobble + 0.4 * Math.exp(-(dt - this.spikeDur) / 25);
    const ramp = Math.min(1, dt / 7);
    return base + wobble + 7.4 * ramp * ramp * (3 - 2 * ramp);
  }

  private waterTarget(): number {
    return 121.8 + 0.55 * Math.sin(this.simTime * 0.09) + 0.12 * Math.sin(this.simTime * 0.53);
  }

  private dustTarget(): number {
    const base = 1.45 + 0.35 * Math.sin(this.simTime * 0.21 + 1.2);
    return base + 0.25 * Math.abs(Math.sin(this.simTime * 0.7));
  }

  private noiseTarget(): number {
    return 64 + 2.6 * Math.sin(this.simTime * 0.33) + 1.2 * Math.sin(this.simTime * 1.1);
  }

  tick(dt: number) {
    this.simTime += dt;
    this.phase += dt;

    const smooth = 1 - Math.exp(-dt * 2.2);

    for (const s of this.sensors) {
      let target: number;
      if (s.type === 'slope') target = this.slopeTarget(s.id);
      else if (s.type === 'water') target = this.waterTarget();
      else if (s.type === 'dust') target = this.dustTarget();
      else target = this.noiseTarget();

      s.value += (target - s.value) * smooth;
      const prev = s.status;
      s.status = s.value >= s.threshold ? 'danger' : s.value >= s.warn ? 'warn' : 'ok';
      if (s.status !== prev) {
        if (s.status === 'danger') this.pushEvent('danger', `${s.name} 超过阈值：${s.value.toFixed(s.digits)} ${s.unit}（阈值 ${s.threshold} ${s.unit}）`);
        else if (s.status === 'warn') this.pushEvent('warn', `${s.name} 接近阈值：${s.value.toFixed(s.digits)} ${s.unit}`);
        else this.pushEvent('info', `${s.name} 恢复正常：${s.value.toFixed(s.digits)} ${s.unit}`);
      }
    }

    // 告警汇总（取最严重的 danger 项）
    const danger = this.sensors.find((s) => s.status === 'danger');
    if (danger) {
      this.alarm = {
        sensorId: danger.id,
        name: danger.name,
        value: danger.value,
        unit: danger.unit,
        threshold: danger.threshold,
        message: `${danger.name} 位移速率 ${danger.value.toFixed(2)} ${danger.unit}，超过阈值 ${danger.threshold} ${danger.unit}，请立即撤离受影响区域`,
      };
    } else if (this.alarm) {
      this.pushEvent('info', `${this.alarm.name} 预警解除，恢复正常作业`);
      this.alarm = null;
    }

    // 周期性业务事件
    if (this.simTime - this.lastPeriodic > 18) {
      this.lastPeriodic = this.simTime;
      const truckNo = String(Math.floor(this.simTime * 7) % 20 + 1).padStart(2, '0');
      const grade = (50 + ((Math.floor(this.simTime) * 13) % 60) / 10).toFixed(1);
      this.pushEvent('info', `矿卡 T${truckNo} 完成卸载，本次配矿品位 ${grade}%`);
    }
  }
}
