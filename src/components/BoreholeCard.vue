<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { store, engineApi } from '../store';

const b = computed(() => store.selectedBorehole);
const closeBtn = ref<HTMLButtonElement | null>(null);
watch(b, (v, old) => {
  if (v && !old) nextTick(() => closeBtn.value?.focus());
});
const COL_H = 132;
const CHART_W = 200;

/** 地层柱：按厚度比例分段 */
const strataLayout = computed(() => {
  const info = b.value;
  if (!info) return [];
  const total = info.depth || 1;
  let d = 0;
  return info.strata.map((s) => {
    const y = (d / total) * COL_H;
    const h = (s.thickness / total) * COL_H;
    d += s.thickness;
    return { ...s, y, h };
  });
});

/** 品位曲线：横轴 0–80%，纵轴孔深（向下） */
const chart = computed(() => {
  const info = b.value;
  if (!info) return null;
  const padL = 26;
  const padR = 8;
  const padT = 6;
  const padB = 16;
  const plotW = CHART_W - padL - padR;
  const plotH = COL_H - padT - padB;
  const maxG = 80;
  const depth = info.depth || 1;
  const x = (g: number) => padL + (Math.min(maxG, Math.max(0, g)) / maxG) * plotW;
  const y = (d: number) => padT + (d / depth) * plotH;
  const pts = info.profile.map((p) => `${x(p.grade).toFixed(1)},${y(p.depth).toFixed(1)}`).join(' ');
  return {
    W: CHART_W,
    H: COL_H,
    padT,
    plotH,
    x0: x(0),
    xMax: x(maxG),
    pts,
    oreY1: y(info.oreFrom),
    oreH: Math.max(1, y(info.oreTo) - y(info.oreFrom)),
    gridX: [
      { x: x(0), t: '0' },
      { x: x(40), t: '40' },
      { x: x(70), t: '70' },
    ],
  };
});
</script>

<template>
  <div v-if="b && chart" class="borehole panel" role="dialog" aria-label="钻孔详情">
    <div class="bh-head">
      <div class="bh-title">
        <span class="bh-id num">{{ b.id }}</span>
        <span class="bh-sub">钻孔柱状 · 合成数据</span>
      </div>
      <button ref="closeBtn" type="button" class="bh-close" title="关闭" aria-label="关闭" @click="engineApi.clearBorehole?.()">×</button>
    </div>

    <div class="bh-kpis">
      <div class="kpi">
        <span>孔口标高</span>
        <b class="num">{{ b.top.toFixed(1) }}<em>m</em></b>
      </div>
      <div class="kpi">
        <span>孔深</span>
        <b class="num">{{ b.depth.toFixed(1) }}<em>m</em></b>
      </div>
      <div class="kpi">
        <span>矿层厚度</span>
        <b class="num">{{ b.oreThickness.toFixed(1) }}<em>m</em></b>
      </div>
      <div class="kpi hi">
        <span>平均品位 Al₂O₃</span>
        <b class="num">{{ b.grade.toFixed(1) }}<em>%</em></b>
      </div>
    </div>

    <div class="bh-body">
      <div class="bh-col">
        <div class="cap">地层柱</div>
        <div class="strata">
          <svg :viewBox="`0 0 36 ${COL_H}`" :height="COL_H" width="36" aria-hidden="true">
            <rect
              v-for="s in strataLayout"
              :key="s.name"
              x="0"
              :y="s.y"
              width="30"
              :height="Math.max(1, s.h)"
              :fill="s.color"
            />
          </svg>
          <div class="strata-legend">
            <div v-for="s in strataLayout" :key="s.name" class="sl">
              <i :style="{ background: s.color }"></i>
              <span class="sl-name">{{ s.name }}</span>
              <span class="sl-val num">{{ s.thickness.toFixed(1) }} m</span>
            </div>
          </div>
        </div>
      </div>

      <div class="bh-col">
        <div class="cap">Al₂O₃ 品位曲线（%）</div>
        <svg :viewBox="`0 0 ${chart.W} ${chart.H}`" :height="chart.H" class="grade-svg" aria-hidden="true">
          <rect :x="chart.x0" :y="chart.oreY1" :width="chart.xMax - chart.x0" :height="chart.oreH" class="ore-band" />
          <line
            v-for="gx in chart.gridX"
            :key="gx.t"
            :x1="gx.x"
            :x2="gx.x"
            :y1="chart.padT"
            :y2="chart.padT + chart.plotH"
            class="grid"
          />
          <polyline :points="chart.pts" class="curve" />
          <text
            v-for="gx in chart.gridX"
            :key="gx.t"
            :x="gx.x"
            :y="chart.H - 3"
            text-anchor="middle"
            class="tick"
          >
            {{ gx.t }}
          </text>
          <text :x="2" :y="chart.padT + 8" class="tick">0m</text>
          <text :x="2" :y="chart.padT + chart.plotH" class="tick">{{ b.depth.toFixed(0) }}m</text>
        </svg>
      </div>
    </div>

    <div class="bh-foot">
      <span class="bh-pos num">孔口 ({{ b.x.toFixed(0) }}, {{ b.z.toFixed(0) }}) m · 矿层埋深 {{ b.oreFrom.toFixed(0) }}–{{ b.oreTo.toFixed(0) }} m</span>
      <button type="button" class="bh-locate" @click="engineApi.focusBorehole?.(b.index)">定位该孔</button>
    </div>
  </div>
</template>

<style scoped>
.borehole {
  position: absolute;
  left: 50%;
  bottom: 16px;
  transform: translateX(-50%);
  width: min(560px, calc(100% - 700px));
  min-width: 340px;
  padding: 11px 14px 10px;
  z-index: 18;
  pointer-events: auto;
}

.bh-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}

.bh-title {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.bh-id {
  font-size: 15px;
  color: var(--accent);
  letter-spacing: 0.04em;
}

.bh-sub {
  font-size: 11px;
  color: var(--text-3);
}

.bh-close {
  width: 36px;
  height: 36px;
  border-radius: 8px;
  color: var(--text-2);
  font-size: 20px;
  line-height: 1;
}

@media (hover: hover) {
  .bh-close:hover {
    background: rgba(126, 180, 220, 0.14);
    color: var(--text);
  }
}

.bh-kpis {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 6px;
  margin-bottom: 8px;
}

.kpi {
  padding: 6px 8px;
  border-radius: 8px;
  background: var(--panel-2);
  border: 1px solid var(--line);
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.kpi span {
  font-size: 10.5px;
  color: var(--text-3);
  white-space: nowrap;
}

.kpi b {
  font-size: 14px;
  font-weight: 500;
  color: var(--text);
}

.kpi em {
  font-style: normal;
  font-size: 10.5px;
  color: var(--text-3);
  margin-left: 2px;
}

.kpi.hi b {
  color: var(--accent);
}

.bh-body {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}

.bh-col {
  min-width: 0;
}

.cap {
  font-size: 11px;
  color: var(--text-3);
  margin-bottom: 4px;
  letter-spacing: 0.03em;
}

.strata {
  display: flex;
  gap: 10px;
  align-items: flex-start;
}

.strata svg {
  flex: none;
  border-radius: 3px;
  overflow: hidden;
}

.strata-legend {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.sl {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--text-2);
  line-height: 1.2;
}

.sl i {
  width: 8px;
  height: 8px;
  border-radius: 2px;
  flex: none;
}

.sl-name {
  flex: 1;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sl-val {
  color: var(--text);
  font-size: 11px;
  flex: none;
}

.grade-svg {
  width: 100%;
  display: block;
}

.grade-svg .ore-band {
  fill: var(--accent-soft);
}

.grade-svg .grid {
  stroke: var(--line);
  stroke-width: 1;
  stroke-dasharray: 2 3;
}

.grade-svg .curve {
  fill: none;
  stroke: var(--accent);
  stroke-width: 1.8;
  stroke-linejoin: round;
  stroke-linecap: round;
}

.grade-svg .tick {
  font-size: 9.5px;
  fill: var(--text-3);
}

.bh-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--line);
}

.bh-pos {
  font-size: 10.5px;
  color: var(--text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bh-locate {
  flex: none;
  padding: 4px 10px;
  border-radius: 6px;
  border: 1px solid var(--line-strong);
  font-size: 11.5px;
  color: var(--cyan);
  background: rgba(95, 211, 255, 0.08);
}

@media (hover: hover) {
  .bh-locate:hover {
    background: rgba(95, 211, 255, 0.18);
  }
}

@media (max-width: 900px) {
  .bh-close {
    width: 40px;
    height: 40px;
  }
}

@media (max-width: 1100px) {
  .borehole {
    width: min(480px, calc(100% - 40px));
  }
}

@media (max-width: 900px) {
  .borehole {
    left: 8px;
    right: 8px;
    bottom: calc(70px + env(safe-area-inset-bottom, 0px));
    transform: none;
    width: auto;
    min-width: 0;
  }

  .bh-kpis {
    grid-template-columns: repeat(2, 1fr);
  }
}
</style>
