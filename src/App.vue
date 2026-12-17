<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { createMineEngine, type MineEngine } from './engine';
import { setBackendPref, webgpuReasonText } from './engine/backend';
import { engineApi, store } from './store';
import { MOBILE_QUERY } from './device';
import TopBar from './components/TopBar.vue';
import LeftPanel from './components/LeftPanel.vue';
import RightPanel from './components/RightPanel.vue';
import AlarmBanner from './components/AlarmBanner.vue';
import Legend from './components/Legend.vue';
import BoreholeCard from './components/BoreholeCard.vue';

const viewport = ref<HTMLDivElement | null>(null);
const error = ref<string | null>(null);
let mountToken = 0;
let engine: MineEngine | null = null;

let mq: MediaQueryList | null = null;
function syncMobile() {
  store.isMobile = mq?.matches ?? false;
  if (!store.isMobile) store.sheet = 'none';
}

function toggleSheet(which: 'left' | 'right') {
  store.sheet = store.sheet === which ? 'none' : which;
}

function toggleMode() {
  store.mode = store.mode === 'xray' ? 'solid' : 'xray';
}

function onKeydown(e: KeyboardEvent) {
  if (e.key !== 'Escape') return;
  if (store.selectedBorehole) {
    engineApi.clearBorehole?.();
    return;
  }
  if (store.sheet !== 'none') {
    store.sheet = 'none';
    return;
  }
  if (store.viewshed.picking) {
    engineApi.toggleViewshed?.();
    return;
  }
  store.backendNotice = '';
}

/** 重建引擎前清掉依赖旧引擎的瞬时状态（分析结果 / 选中项 / 告警） */
function resetTransientState() {
  store.fps = 0;
  store.view = 'site';
  store.currentView = 'overview';
  store.sheet = 'none';
  store.backendNotice = '';
  store.selectedBorehole = null;
  store.alarm = null;
  store.events = [];
  store.viewshed.active = false;
  store.viewshed.picking = false;
  store.viewshed.busy = false;
  store.viewshed.observer = null;
  store.viewshed.target = null;
  store.viewshed.los = '';
  store.viewshed.losDist = 0;
  store.viewshed.coverage = 0;
  store.viewshed.backend = '';
  store.viewshed.hint = '点击「通视分析」后在地表选一个观察点';
  store.placement.active = false;
  store.placement.busy = false;
  store.placement.station = null;
  store.placement.stationCoverage = 0;
  store.placement.points = [];
  store.placement.coverage = 0;
  store.placement.backend = '';
  store.placement.hint = '自动选观测站与 6 个监测点：均与观测站通视并使边坡监测覆盖率最大';
}

async function mountEngine(label = '准备加载…') {
  const el = viewport.value;
  if (!el) return;
  const token = ++mountToken;
  error.value = null;
  store.loading.active = true;
  store.loading.pct = 0;
  store.loading.text = label;
  store.ready = false;
  try {
    const next = await createMineEngine(el);
    // 初始化期间可能已卸载或切换后端：销毁孤儿引擎，避免泄漏 WebGL/WebGPU 上下文
    if (token !== mountToken || !el.isConnected) {
      next.dispose();
      return;
    }
    engine = next;
  } catch (e: any) {
    if (token !== mountToken) return;
    console.error(e);
    error.value = e?.message ?? String(e);
    store.loading.active = false;
  }
}

/** 手动切换渲染后端（WebGPU ↔ WebGL2）：写偏好 → 销毁旧引擎 → 原地重建，不刷新页面 */
async function switchBackend(pref: 'webgpu' | 'webgl2') {
  if (store.backendBusy) return;
  if (pref === store.backendPref && store.backend !== '—') return;
  store.backendBusy = true;
  setBackendPref(pref);
  try {
    mountToken++;
    engine?.dispose();
    engine = null;
    if (viewport.value) viewport.value.innerHTML = '';
    resetTransientState();
    await mountEngine(pref === 'webgl2' ? '正在切换渲染后端（WebGL2）…' : '正在切换渲染后端（WebGPU）…');
    // 请求 WebGPU 但回退到 WebGL2：明确告诉用户原因，而不是静默停在 WebGL2
    if (pref === 'webgpu' && store.backend !== 'WebGPU') {
      store.backendNotice = `无法切换到 WebGPU：${webgpuReasonText(store.webgpuReason)}`;
    } else {
      store.backendNotice = '';
    }
  } finally {
    store.backendBusy = false;
  }
}

onMounted(async () => {
  mq = window.matchMedia(MOBILE_QUERY);
  syncMobile();
  mq.addEventListener('change', syncMobile);
  window.addEventListener('keydown', onKeydown);
  engineApi.switchBackend = switchBackend;
  await mountEngine();
});

onBeforeUnmount(() => {
  mountToken++;
  engineApi.switchBackend = null;
  mq?.removeEventListener('change', syncMobile);
  window.removeEventListener('keydown', onKeydown);
  engine?.dispose();
  engine = null;
});
</script>

<template>
  <div class="app" :class="{ mobile: store.isMobile }">
    <div ref="viewport" class="viewport"></div>
    <TopBar />
    <LeftPanel />
    <RightPanel />
    <AlarmBanner />
    <Legend />
    <BoreholeCard />

    <!-- 移动端：底部工具条 + 抽屉遮罩 -->
    <div v-if="store.isMobile && store.sheet === 'none'" class="mobile-bar panel">
      <button type="button" class="mb-btn" @click="toggleSheet('left')">
        <span class="mb-ico">☰</span>控制
      </button>
      <button type="button" class="mb-btn" @click="toggleSheet('right')">
        <span class="mb-ico">◉</span>监测
        <i v-if="store.alarm" class="mb-dot"></i>
      </button>
      <button type="button" class="mb-btn" :class="{ on: store.mode === 'xray' }" :aria-pressed="store.mode === 'xray'" @click="toggleMode">
        <span class="mb-ico">◈</span>{{ store.mode === 'xray' ? '实景' : '透视' }}
      </button>
    </div>
    <div
      v-if="store.isMobile && store.sheet !== 'none'"
      class="sheet-mask"
      aria-hidden="true"
      @click="store.sheet = 'none'"
    ></div>

    <div v-if="store.loading.active && !error" class="loading" role="status" aria-live="polite">
      <div class="load-box">
        <div class="load-title">MineTwin · 正在加载真实地理数据</div>
        <div class="load-bar"><i :style="{ width: store.loading.pct + '%' }"></i></div>
        <div class="load-text">
          <span>{{ store.loading.text }}</span>
          <span class="num">{{ store.loading.pct }}%</span>
        </div>
      </div>
    </div>
    <div v-if="error" class="loading error" role="alert">初始化失败：{{ error }}</div>
  </div>
</template>

<style scoped>
.error {
  color: var(--danger);
}

.load-box {
  width: min(340px, 82vw);
}

.load-title {
  font-size: 14px;
  color: var(--text);
  letter-spacing: 0.04em;
  margin-bottom: 14px;
}

.load-bar {
  height: 4px;
  border-radius: 2px;
  background: rgba(126, 180, 220, 0.18);
  overflow: hidden;
}

.load-bar i {
  display: block;
  height: 100%;
  background: var(--accent);
  border-radius: 2px;
  transition: width 0.2s;
}

.load-text {
  margin-top: 10px;
  display: flex;
  justify-content: space-between;
  font-size: 11.5px;
  color: var(--text-3);
}

/* ---------- 移动端底部工具条 ---------- */
.mobile-bar {
  position: absolute;
  left: 50%;
  bottom: calc(10px + env(safe-area-inset-bottom, 0px));
  transform: translateX(-50%);
  z-index: 26;
  display: flex;
  gap: 4px;
  padding: 4px;
  border-radius: 14px;
  white-space: nowrap;
}

.mb-btn {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 9px 14px;
  border-radius: 10px;
  font-size: 12.5px;
  color: var(--text-2);
  min-height: 40px;
  transition: background 0.15s, color 0.15s;
}

.mb-btn.on {
  background: rgba(255, 154, 60, 0.18);
  color: var(--accent);
}

.mb-ico {
  font-size: 13px;
  line-height: 1;
}

.mb-dot {
  position: absolute;
  top: 6px;
  right: 6px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--danger);
  box-shadow: 0 0 6px var(--danger);
}

.sheet-mask {
  position: absolute;
  inset: 0;
  z-index: 24;
  background: rgba(4, 8, 12, 0.45);
}
</style>
