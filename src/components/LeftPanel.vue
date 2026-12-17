<script setup lang="ts">
import { computed } from 'vue';
import { engineApi, store } from '../store';
import { SITE } from '../engine/config';

const MIN = SITE.ore.minX;
const MAX = SITE.ore.maxX;

const cutLabel = computed(() => {
  if (store.cutX >= MAX - 0.5) return '全显示（未剖切）';
  return `剖切面 X = ${Math.round(store.cutX)} m`;
});

const cutPercent = computed(() => ((store.cutX - MIN) / (MAX - MIN)) * 100);

function onCutInput(e: Event) {
  const v = Number((e.target as HTMLInputElement).value);
  store.cutX = v;
  if (store.mode !== 'xray') store.mode = 'xray';
}

function setMode(m: 'solid' | 'xray') {
  store.mode = m;
}

function resetCut() {
  store.cutX = MAX;
}

const analysisHint = computed(() => {
  const v = store.viewshed;
  if (v.picking || v.active || v.busy) return v.hint;
  if (store.placement.active || store.placement.busy) return store.placement.hint;
  return v.hint;
});
</script>

<template>
  <aside class="left panel" :class="{ open: store.sheet === 'left' }">
    <div class="sheet-bar">
      <span class="sheet-title">控制面板</span>
      <button type="button" class="sheet-close" @click="store.sheet = 'none'">完成</button>
    </div>
    <section class="block">
      <div class="head">视图模式</div>
      <div class="mode-row">
        <button
          type="button"
          class="mode"
          :class="{ active: store.mode === 'solid' }"
          :aria-pressed="store.mode === 'solid'"
          @click="setMode('solid')"
        >
          <span class="mode-name">实景模式</span>
          <span class="mode-desc">地表 · 生产现场</span>
        </button>
        <button
          type="button"
          class="mode"
          :class="{ active: store.mode === 'xray' }"
          :aria-pressed="store.mode === 'xray'"
          @click="setMode('xray')"
        >
          <span class="mode-name">透视模式</span>
          <span class="mode-desc">地表半透明 · 矿体透视</span>
        </button>
      </div>
    </section>

    <section class="block">
      <div class="head">
        地质剖切
        <span class="val num">{{ cutLabel }}</span>
      </div>
      <div class="slider-wrap">
        <input
          class="slider"
          type="range"
          aria-label="地质剖切位置"
          :aria-valuetext="cutLabel"
          :min="MIN"
          :max="MAX"
          step="5"
          :value="store.cutX"
          :style="{ '--p': cutPercent + '%' }"
          @input="onCutInput"
        />
        <div class="ticks">
          <span>西 −420</span>
          <span>0</span>
          <span>东 +420</span>
        </div>
      </div>
      <div class="hint">拖动滑块沿东西向剖切矿体，观察剖面品位分布</div>
      <button v-if="store.cutX < MAX - 0.5" type="button" class="link-btn" @click="resetCut">恢复完整矿体</button>
    </section>

    <section class="block">
      <div class="head">图层</div>
      <label class="toggle">
        <span>钻孔柱状（{{ store.stats.boreholeCount }} 孔 · 点击查看）</span>
        <input type="checkbox" v-model="store.showBoreholes" />
        <span class="sw"></span>
      </label>
      <label class="toggle">
        <span>矿卡实时定位（{{ store.stats.truckCount }} 辆）</span>
        <input type="checkbox" v-model="store.showTrucks" />
        <span class="sw"></span>
      </label>
      <label class="toggle">
        <span>监测点与撤离路线（{{ store.sensors.length }} 个）</span>
        <input type="checkbox" v-model="store.showSensors" />
        <span class="sw"></span>
      </label>
    </section>

    <section class="block">
      <div class="head">通视分析 · 监测布点</div>
      <div class="vs-row">
        <button
          type="button"
          class="vs-btn"
          :class="{ active: store.viewshed.picking || store.viewshed.active }"
          :aria-pressed="store.viewshed.picking || store.viewshed.active"
          @click="engineApi.toggleViewshed?.()"
        >
          {{ store.viewshed.picking ? '点选观察点…' : store.viewshed.active ? '清除通视' : '通视分析' }}
        </button>
        <button
          type="button"
          class="vs-btn"
          :class="{ active: store.placement.active }"
          :aria-pressed="store.placement.active"
          :disabled="store.placement.busy"
          @click="engineApi.togglePlacement?.()"
        >
          {{ store.placement.busy ? '布点中…' : store.placement.active ? '清除布点' : '自动布点' }}
        </button>
      </div>
      <div v-if="store.viewshed.active || store.viewshed.busy" class="vs-result">
        <div class="vs-line">
          <span class="k">可视域</span>
          <span v-if="store.viewshed.observer" class="num">
            ({{ store.viewshed.observer.x.toFixed(0) }}, {{ store.viewshed.observer.z.toFixed(0) }})
          </span>
        </div>
        <div v-if="store.viewshed.active" class="vs-metrics">
          <span>可视 <b class="num">{{ store.viewshed.coverage }}%</b></span>
          <span><b class="num">{{ store.viewshed.computeMs }}</b> ms</span>
          <span class="tag">{{ store.viewshed.backend }}</span>
        </div>
        <div v-if="store.viewshed.los" class="vs-los" :class="store.viewshed.los">
          目标 {{ store.viewshed.losDist }} m · {{ store.viewshed.los === 'visible' ? '通视' : '被遮挡' }}
        </div>
      </div>
      <div v-if="store.placement.active || store.placement.busy" class="vs-result">
        <div class="vs-line">
          <span class="k">监测布点</span>
          <span class="num">{{ store.placement.points.length }} 点 · 覆盖 {{ store.placement.coverage }}%</span>
        </div>
        <div v-if="store.placement.station" class="vs-sub">
          <span class="k">观测站</span>
          <span class="num">
            ({{ store.placement.station.x.toFixed(0) }}, {{ store.placement.station.z.toFixed(0) }}) · 通视
            {{ store.placement.stationCoverage }}%
          </span>
        </div>
        <div v-if="store.placement.active" class="vs-metrics">
          <span><b class="num">{{ store.placement.computeMs }}</b> ms</span>
          <span class="tag">{{ store.placement.backend }}</span>
        </div>
      </div>
      <div class="hint">{{ analysisHint }}</div>
    </section>

    <section class="block">
      <div class="head">应急演练</div>
      <button type="button" class="danger-btn" @click="engineApi.triggerSlopeSpike?.()">
        模拟边坡位移突增
      </button>
      <div class="hint">向 GNSS-03 注入位移速率突增，触发阈值告警与撤离路线</div>
    </section>

    <section class="block stats">
      <div class="stat">
        <span class="k">矿体资源量</span>
        <span class="v num">{{ (store.stats.oreTons / 10000).toFixed(0) }}<em>万吨</em></span>
      </div>
      <div class="stat">
        <span class="k">平均品位 Al₂O₃</span>
        <span class="v num">{{ store.stats.avgGrade.toFixed(2) }}<em>%</em></span>
      </div>
      <div class="stat">
        <span class="k">最高品位</span>
        <span class="v num">{{ store.stats.maxGrade.toFixed(1) }}<em>%</em></span>
      </div>
    </section>
  </aside>
</template>

<style scoped>
.left {
  position: absolute;
  top: 86px;
  left: 16px;
  width: 286px;
  padding: 6px 16px 14px;
  z-index: 15;
  max-height: calc(100% - 190px);
  overflow-y: auto;
}

.block {
  padding: 12px 0;
  border-bottom: 1px solid var(--line);
}

.block:last-child {
  border-bottom: none;
  padding-bottom: 2px;
}

.head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  font-size: 12px;
  color: var(--text-3);
  letter-spacing: 0.06em;
  margin-bottom: 9px;
}

.val {
  color: var(--accent);
  font-size: 11.5px;
  letter-spacing: 0;
}

.mode-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}

.mode {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 9px 10px;
  border-radius: 9px;
  border: 1px solid var(--line);
  background: var(--panel-2);
  text-align: left;
  transition: border-color 0.15s, background 0.15s;
}

@media (hover: hover) {
  .mode:hover {
    border-color: var(--line-strong);
  }
}

.mode.active {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.mode-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}

.mode.active .mode-name {
  color: var(--accent);
}

.mode-desc {
  font-size: 10.5px;
  color: var(--text-3);
  line-height: 1.3;
}

.slider-wrap {
  padding: 2px 0;
}

.slider {
  -webkit-appearance: none;
  appearance: none;
  width: 100%;
  height: 4px;
  border-radius: 2px;
  background: linear-gradient(
    to right,
    var(--accent) 0%,
    var(--accent) var(--p),
    rgba(126, 180, 220, 0.22) var(--p),
    rgba(126, 180, 220, 0.22) 100%
  );
  cursor: pointer;
}

.slider:focus-visible {
  outline: 2px solid var(--cyan);
  outline-offset: 4px;
}

.slider::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #fff;
  border: 3px solid var(--accent);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.4);
}

.slider::-moz-range-thumb {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: #fff;
  border: 3px solid var(--accent);
}

.ticks {
  display: flex;
  justify-content: space-between;
  margin-top: 6px;
  font-size: 10.5px;
  color: var(--text-3);
}

.hint {
  margin-top: 7px;
  font-size: 11px;
  line-height: 1.5;
  color: var(--text-3);
}

.link-btn {
  margin-top: 8px;
  font-size: 11.5px;
  color: var(--cyan);
  text-decoration: underline;
  text-underline-offset: 3px;
}

.toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 0;
  font-size: 12.5px;
  color: var(--text-2);
  cursor: pointer;
  position: relative;
}

.toggle input {
  position: absolute;
  opacity: 0;
  pointer-events: none;
}

.sw {
  width: 34px;
  height: 19px;
  border-radius: 10px;
  background: rgba(126, 180, 220, 0.2);
  position: relative;
  flex: none;
  transition: background 0.15s;
}

.sw::after {
  content: '';
  position: absolute;
  top: 2.5px;
  left: 2.5px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: #cfd9e2;
  transition: transform 0.15s, background 0.15s;
}

.toggle input:checked + .sw {
  background: rgba(255, 154, 60, 0.5);
}

.toggle input:focus-visible + .sw {
  outline: 2px solid var(--cyan);
  outline-offset: 2px;
}

.toggle input:checked + .sw::after {
  transform: translateX(15px);
  background: #fff;
}

.danger-btn {
  width: 100%;
  padding: 9px 10px;
  border-radius: 9px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--danger);
  background: var(--danger-soft);
  border: 1px solid rgba(255, 91, 91, 0.38);
  transition: background 0.15s;
}

@media (hover: hover) {
  .danger-btn:hover {
    background: rgba(255, 91, 91, 0.24);
  }
}

.vs-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
}

.vs-btn {
  padding: 8px 6px;
  border-radius: 8px;
  font-size: 12px;
  color: var(--text-2);
  background: var(--panel-2);
  border: 1px solid var(--line-strong);
  transition: background 0.15s, color 0.15s, border-color 0.15s;
}

.vs-btn.active {
  color: var(--cyan);
  background: rgba(95, 211, 255, 0.14);
  border-color: rgba(95, 211, 255, 0.55);
}

.vs-btn:disabled {
  opacity: 0.55;
  cursor: default;
}

@media (hover: hover) {
  .vs-btn:hover:not(:disabled) {
    background: rgba(95, 211, 255, 0.12);
    color: var(--text);
  }
}

.vs-result {
  margin-top: 8px;
  padding: 7px 9px;
  border-radius: 8px;
  background: var(--panel-2);
  border: 1px solid var(--line);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.vs-line {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  font-size: 11.5px;
  color: var(--text);
}

.vs-line .k {
  color: var(--text-3);
  font-size: 11px;
  letter-spacing: 0.04em;
}

.vs-metrics {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 11px;
  color: var(--text-2);
}

.vs-metrics b {
  color: var(--text);
  font-weight: 500;
}

.vs-metrics .tag {
  margin-left: auto;
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 10px;
  color: var(--cyan);
  background: rgba(95, 211, 255, 0.12);
  border: 1px solid rgba(95, 211, 255, 0.3);
}

.vs-los {
  font-size: 11.5px;
  color: var(--ok);
}

.vs-los.blocked {
  color: var(--danger);
}

.vs-sub {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 6px;
  font-size: 11px;
  color: var(--text-2);
}

.vs-sub .k {
  color: var(--text-3);
  flex: none;
}

.stats {
  display: grid;
  grid-template-columns: 1fr 1fr 1fr;
  gap: 8px;
}

.stat {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.stat .k {
  font-size: 10.5px;
  color: var(--text-3);
  line-height: 1.3;
}

.stat .v {
  font-size: 16px;
  color: var(--text);
}

.stat em {
  font-style: normal;
  font-size: 10.5px;
  color: var(--text-3);
  margin-left: 2px;
  font-family: 'HarmonyOS Sans SC', 'Microsoft YaHei', sans-serif;
}

.sheet-bar {
  display: none;
}

/* ---------- 移动端：底部抽屉 ---------- */
@media (max-width: 900px) {
  .left {
    position: absolute;
    top: auto;
    left: 0;
    right: 0;
    bottom: 0;
    width: auto;
    max-height: 76dvh;
    padding: 0 14px calc(16px + env(safe-area-inset-bottom, 0px));
    border-radius: 18px 18px 0 0;
    border-left: none;
    border-right: none;
    border-bottom: none;
    z-index: 28;
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
    overscroll-behavior: contain;
    transform: translateY(105%);
    visibility: hidden;
    transition: transform 0.26s cubic-bezier(0.22, 0.8, 0.3, 1), visibility 0s 0.26s;
  }

  .left.open {
    transform: translateY(0);
    visibility: visible;
    transition: transform 0.26s cubic-bezier(0.22, 0.8, 0.3, 1), visibility 0s 0s;
  }

  .sheet-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    position: sticky;
    top: 0;
    z-index: 2;
    margin: 0 -14px;
    padding: 12px 16px 10px;
    background: rgba(12, 20, 29, 0.96);
    border-bottom: 1px solid var(--line);
    border-radius: 18px 18px 0 0;
  }

  .sheet-title {
    font-size: 13.5px;
    font-weight: 600;
    color: var(--text);
    letter-spacing: 0.04em;
  }

  .sheet-close {
    padding: 7px 14px;
    border-radius: 999px;
    font-size: 12.5px;
    color: var(--accent);
    background: var(--accent-soft);
    border: 1px solid rgba(255, 154, 60, 0.4);
    min-height: 34px;
  }

  .block {
    padding: 12px 0;
  }

  .mode {
    padding: 11px 12px;
    min-height: 58px;
  }

  .mode-name {
    font-size: 14px;
  }

  .mode-desc {
    font-size: 11px;
  }

  .slider {
    height: 6px;
  }

  .slider::-webkit-slider-thumb {
    width: 22px;
    height: 22px;
  }

  .slider::-moz-range-thumb {
    width: 18px;
    height: 18px;
  }

  .toggle {
    padding: 11px 0;
    font-size: 13.5px;
  }

  .sw {
    width: 40px;
    height: 23px;
    border-radius: 12px;
  }

  .sw::after {
    width: 18px;
    height: 18px;
  }

  .toggle input:checked + .sw::after {
    transform: translateX(17px);
  }

  .danger-btn {
    min-height: 44px;
    font-size: 13.5px;
  }

  .stat .v {
    font-size: 17px;
  }

  .hint {
    font-size: 11.5px;
  }
}
</style>
