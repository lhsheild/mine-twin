<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { createMineEngine, type MineEngine } from './engine';
import { store } from './store';
import { MOBILE_QUERY } from './device';
import TopBar from './components/TopBar.vue';
import LeftPanel from './components/LeftPanel.vue';
import RightPanel from './components/RightPanel.vue';
import AlarmBanner from './components/AlarmBanner.vue';
import Legend from './components/Legend.vue';
import BoreholeCard from './components/BoreholeCard.vue';

const viewport = ref<HTMLDivElement | null>(null);
const error = ref<string | null>(null);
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

onMounted(async () => {
  mq = window.matchMedia(MOBILE_QUERY);
  syncMobile();
  mq.addEventListener('change', syncMobile);
  if (!viewport.value) return;
  try {
    engine = await createMineEngine(viewport.value);
  } catch (e: any) {
    console.error(e);
    error.value = e?.message ?? String(e);
  }
});

onBeforeUnmount(() => {
  mq?.removeEventListener('change', syncMobile);
  engine?.dispose();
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
      <button class="mb-btn" :class="{ on: store.sheet === 'left' }" @click="toggleSheet('left')">
        <span class="mb-ico">☰</span>控制
      </button>
      <button class="mb-btn" :class="{ on: store.sheet === 'right' }" @click="toggleSheet('right')">
        <span class="mb-ico">◉</span>监测
        <i v-if="store.alarm" class="mb-dot"></i>
      </button>
      <button class="mb-btn" :class="{ on: store.mode === 'xray' }" @click="toggleMode">
        <span class="mb-ico">◈</span>{{ store.mode === 'xray' ? '实景' : '透视' }}
      </button>
    </div>
    <div
      v-if="store.isMobile && store.sheet !== 'none'"
      class="sheet-mask"
      @click="store.sheet = 'none'"
    ></div>

    <div v-if="store.loading.active && !error" class="loading">
      <div class="load-box">
        <div class="load-title">MineTwin · 正在加载真实地理数据</div>
        <div class="load-bar"><i :style="{ width: store.loading.pct + '%' }"></i></div>
        <div class="load-text">
          <span>{{ store.loading.text }}</span>
          <span class="num">{{ store.loading.pct }}%</span>
        </div>
      </div>
    </div>
    <div v-if="error" class="loading error">初始化失败：{{ error }}</div>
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
