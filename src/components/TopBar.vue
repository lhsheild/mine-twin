<script setup lang="ts">
import { computed, watch, onBeforeUnmount } from 'vue';
import { engineApi, store } from '../store';
import { webgpuReasonText } from '../engine/backend';

type ViewKey = 'globe' | 'overview' | 'pit' | 'plant' | 'pond';

const views = [
  { key: 'globe', label: '地球' },
  { key: 'overview', label: '全景' },
  { key: 'pit', label: '采场' },
  { key: 'plant', label: '选厂' },
  { key: 'pond', label: '尾矿库' },
] as const;

function go(key: ViewKey) {
  if (key !== 'globe') store.currentView = key;
  engineApi.focusView?.(key);
}

let noticeTimer: number | undefined;
// 切换失败等提示：App.vue / 本组件写入 store.backendNotice 后，7 秒自动消失
watch(
  () => store.backendNotice,
  (v) => {
    window.clearTimeout(noticeTimer);
    if (v) {
      noticeTimer = window.setTimeout(() => {
        store.backendNotice = '';
      }, 7000);
    }
  },
);
onBeforeUnmount(() => window.clearTimeout(noticeTimer));

const clock = computed(() => {
  const t = store.stats.simTime;
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
});

/** 点击后端徽标切换渲染后端：WebGPU（优先，不可用时自动回退 WebGL2）↔ 强制 WebGL2 */
const backendTitle = computed(() => {
  if (store.backendBusy) return '正在切换渲染后端…';
  if (store.backendPref === 'webgpu' && store.backend === 'WebGL2' && store.webgpuReason) {
    return `当前渲染后端：WebGL2（WebGPU 不可用：${webgpuReasonText(store.webgpuReason)}）`;
  }
  const next = store.backendPref === 'webgl2' ? 'WebGPU（不可用时自动回退 WebGL2）' : 'WebGL2';
  return `当前渲染后端：${store.backend}，点击切换到 ${next}`;
});

async function toggleBackend() {
  if (store.backendBusy || !engineApi.switchBackend) return;
  // 偏好已是 WebGPU 但浏览器回退到 WebGL2：直接提示原因，不做无意义的重建
  if (store.backendPref === 'webgpu' && store.backend === 'WebGL2' && store.webgpuReason) {
    store.backendNotice = `无法切换到 WebGPU：${webgpuReasonText(store.webgpuReason)}`;
    return;
  }
  const target = store.backendPref === 'webgl2' ? 'webgpu' : 'webgl2';
  await engineApi.switchBackend(target);
}
</script>

<template>
  <header class="topbar panel">
    <div class="brand">
      <div class="mark">
        <span class="mark-inner"></span>
      </div>
      <div class="brand-text">
        <div class="title">MineTwin <span class="dot">·</span> 透明矿山数字孪生</div>
        <div class="sub">广西平果 · 天地图影像 + Terrarium 高程 · 球面四叉树瓦片按需加载 · Three.js WebGPURenderer</div>
      </div>
    </div>

    <nav class="views">
      <button
        v-for="v in views"
        :key="v.key"
        type="button"
        class="view-btn"
        :class="{
          on: store.view === 'globe' ? v.key === 'globe' : v.key !== 'globe' && v.key === store.currentView,
        }"
        :aria-pressed="
          store.view === 'globe' ? v.key === 'globe' : v.key !== 'globe' && v.key === store.currentView
        "
        @click="go(v.key)"
      >
        {{ v.label }}
      </button>
    </nav>

    <div class="meta">
      <button
        type="button"
        class="chip chip-btn"
        :class="store.backend === 'WebGPU' ? 'chip-ok' : 'chip-cyan'"
        :title="backendTitle"
        :disabled="store.backendBusy"
        @click="toggleBackend"
      >
        <span class="led"></span>{{ store.backendBusy ? '切换中…' : store.backend }}
        <span class="chip-swap" aria-hidden="true">⇄</span>
      </button>
      <div class="metric">
        <span class="k">FPS</span>
        <span class="v num">{{ store.fps || '—' }}</span>
      </div>
      <div class="metric">
        <span class="k">运行时长</span>
        <span class="v num">{{ clock }}</span>
      </div>
      <div v-if="store.backendNotice" class="backend-tip" role="status" aria-live="polite" @click="store.backendNotice = ''">
        <span>{{ store.backendNotice }}</span>
        <button type="button" class="tip-close" aria-label="关闭后端提示" @click.stop="store.backendNotice = ''">×</button>
      </div>
    </div>
  </header>
</template>

<style scoped>
.topbar {
  position: absolute;
  top: 14px;
  left: 16px;
  right: 16px;
  height: 58px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 18px;
  z-index: 20;
}

.brand {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.mark {
  width: 34px;
  height: 34px;
  border-radius: 9px;
  background: var(--accent);
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
}

.mark-inner {
  width: 14px;
  height: 14px;
  background: #0a1017;
  transform: rotate(45deg);
  border-radius: 2px;
}

.title {
  font-size: 16px;
  font-weight: 600;
  letter-spacing: 0.02em;
  white-space: nowrap;
}

.dot {
  color: var(--accent);
  margin: 0 2px;
}

.sub {
  margin-top: 2px;
  font-size: 11.5px;
  color: var(--text-3);
  white-space: nowrap;
}

.views {
  display: flex;
  gap: 6px;
  background: var(--panel-2);
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 4px;
}

.view-btn {
  padding: 6px 14px;
  border-radius: 7px;
  font-size: 12.5px;
  color: var(--text-2);
  transition: background 0.15s, color 0.15s;
}

@media (hover: hover) {
  .view-btn:hover {
    background: rgba(95, 211, 255, 0.12);
    color: var(--text);
  }
}

.view-btn.on {
  background: rgba(255, 154, 60, 0.18);
  color: var(--accent);
}

.meta {
  position: relative;
  display: flex;
  align-items: center;
  gap: 18px;
}

.backend-tip {
  position: absolute;
  top: calc(100% + 12px);
  right: 0;
  width: min(420px, 72vw);
  padding: 10px 12px;
  border-radius: 10px;
  background: rgba(22, 30, 40, 0.94);
  border: 1px solid rgba(255, 154, 60, 0.45);
  color: var(--text);
  font-size: 12px;
  line-height: 1.55;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
  z-index: 30;
  cursor: pointer;
  display: flex;
  align-items: flex-start;
  gap: 8px;
}

.tip-close {
  flex: none;
  width: 20px;
  height: 20px;
  border-radius: 5px;
  color: var(--text-2);
  font-size: 15px;
  line-height: 1;
}

@media (hover: hover) {
  .tip-close:hover {
    background: rgba(126, 180, 220, 0.14);
    color: var(--text);
  }
}

.chip {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 5px 11px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.04em;
  border: 1px solid transparent;
}

.chip-btn {
  cursor: pointer;
  font-family: inherit;
  line-height: inherit;
  transition: background 0.15s, border-color 0.15s, filter 0.15s;
}

@media (hover: hover) {
  .chip-btn:hover:not(:disabled) {
    filter: brightness(1.18);
  }
}

.chip-btn:disabled {
  cursor: progress;
  opacity: 0.75;
}

.chip-swap {
  font-size: 11px;
  opacity: 0.7;
  margin-left: 1px;
}

.chip-ok {
  color: var(--ok);
  background: rgba(62, 207, 122, 0.12);
  border-color: rgba(62, 207, 122, 0.35);
}

.chip-cyan {
  color: var(--cyan);
  background: rgba(95, 211, 255, 0.1);
  border-color: rgba(95, 211, 255, 0.3);
}

.led {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: currentColor;
  box-shadow: 0 0 8px currentColor;
}

.metric {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  line-height: 1.15;
}

.metric .k {
  font-size: 10.5px;
  color: var(--text-3);
}

.metric .v {
  font-size: 15px;
  color: var(--text);
}

.brand-text {
  min-width: 0;
}

/* ---------- 移动端：两行紧凑布局，视图按钮独立一行可横向滑动 ---------- */
@media (max-width: 900px) {
  .topbar {
    top: calc(6px + env(safe-area-inset-top, 0px));
    left: 8px;
    right: 8px;
    height: auto;
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas:
      'brand meta'
      'views views';
    row-gap: 7px;
    padding: 8px 10px;
    border-radius: 14px;
  }

  .brand {
    grid-area: brand;
    gap: 8px;
  }

  .mark {
    width: 28px;
    height: 28px;
    border-radius: 8px;
  }

  .mark-inner {
    width: 11px;
    height: 11px;
  }

  .title {
    font-size: 13.5px;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .sub {
    display: none;
  }

  .meta {
    grid-area: meta;
    gap: 10px;
  }

  .metric:nth-child(3) {
    display: none;
  }

  .metric .k {
    font-size: 9.5px;
  }

  .metric .v {
    font-size: 13px;
  }

  .chip {
    padding: 4px 8px;
    font-size: 11px;
    gap: 5px;
  }

  .views {
    grid-area: views;
    gap: 4px;
    padding: 3px;
    overflow-x: auto;
    scrollbar-width: none;
    -webkit-overflow-scrolling: touch;
  }

  .views::-webkit-scrollbar {
    display: none;
  }

  .view-btn {
    flex: 1 0 auto;
    padding: 8px 10px;
    min-height: 36px;
    font-size: 12.5px;
    text-align: center;
  }
}

/* 手机横屏（高度很小）：压缩成单行，把纵向空间让给 3D 画面 */
@media (max-width: 900px) and (max-height: 480px) {
  .topbar {
    grid-template-columns: auto minmax(0, 1fr) auto;
    grid-template-areas: 'brand views meta';
    align-items: center;
    column-gap: 8px;
    row-gap: 0;
    padding: 5px 8px;
  }

  .mark {
    width: 24px;
    height: 24px;
  }

  .mark-inner {
    width: 9px;
    height: 9px;
  }

  .title {
    font-size: 12px;
  }

  .views {
    padding: 2px;
  }

  .view-btn {
    padding: 5px 8px;
    min-height: 30px;
    font-size: 12px;
  }

  .chip {
    padding: 3px 7px;
    font-size: 10.5px;
  }

  .meta {
    gap: 8px;
  }
}
</style>
