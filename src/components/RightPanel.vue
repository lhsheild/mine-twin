<script setup lang="ts">
import { store } from '../store';

const statusText: Record<string, string> = { ok: '正常', warn: '关注', danger: '超限' };
</script>

<template>
  <aside class="right" :class="{ open: store.sheet === 'right' }">
    <div class="sheet-bar">
      <span class="sheet-title">监测与事件</span>
      <button type="button" class="sheet-close" @click="store.sheet = 'none'">完成</button>
    </div>
    <section class="panel box">
      <div class="head">
        <span>监测指标</span>
        <span class="live"><i></i>实时</span>
      </div>
      <div class="sensors">
        <div
          v-for="s in store.sensors"
          :key="s.id"
          class="sensor"
          :class="[s.status, { on: store.alarm?.sensorId === s.id }]"
        >
          <div class="s-top">
            <span class="s-name">{{ s.name }}</span>
            <span class="s-state"><i></i>{{ statusText[s.status] }}</span>
          </div>
          <div class="s-bottom">
            <span class="s-val num">{{ s.value.toFixed(s.digits) }}<em>{{ s.unit }}</em></span>
            <span class="s-th num">阈值 {{ s.threshold }} {{ s.unit }}</span>
          </div>
        </div>
      </div>
    </section>

    <section class="panel box">
      <div class="head"><span>实时事件</span><span class="count num">{{ store.events.length }}</span></div>
      <div class="events">
        <div v-for="e in store.events" :key="e.id" class="event" :class="e.level">
          <span class="e-time num">{{ e.time }}</span>
          <span class="e-dot"></span>
          <span class="e-text">{{ e.text }}</span>
        </div>
      </div>
    </section>
  </aside>
</template>

<style scoped>
.right {
  position: absolute;
  top: 86px;
  right: 16px;
  width: 320px;
  bottom: 60px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  z-index: 15;
  pointer-events: none;
}

.box {
  pointer-events: auto;
  padding: 12px 14px 12px;
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.box:first-child {
  flex: none;
}

.box:last-child {
  flex: 1;
}

.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  color: var(--text-3);
  letter-spacing: 0.06em;
  margin-bottom: 9px;
}

.live {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--ok);
  font-size: 11px;
  letter-spacing: 0;
}

.live i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--ok);
  box-shadow: 0 0 6px var(--ok);
}

.count {
  color: var(--text-3);
  letter-spacing: 0;
}

.sensors {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.sensor {
  padding: 7px 9px;
  border-radius: 8px;
  background: var(--panel-2);
  border: 1px solid transparent;
}

.sensor.warn {
  border-color: rgba(245, 176, 65, 0.35);
  background: rgba(245, 176, 65, 0.08);
}

.sensor.danger {
  border-color: rgba(255, 91, 91, 0.55);
  background: rgba(255, 91, 91, 0.12);
}

.s-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  color: var(--text-2);
}

.s-state {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--ok);
}

.s-state i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

.sensor.warn .s-state {
  color: var(--warn);
}

.sensor.danger .s-state {
  color: var(--danger);
}

.s-bottom {
  margin-top: 3px;
  display: flex;
  align-items: baseline;
  justify-content: space-between;
}

.s-val {
  font-size: 16px;
  color: var(--text);
}

.s-val em {
  font-style: normal;
  font-size: 10.5px;
  color: var(--text-3);
  margin-left: 3px;
  font-family: 'HarmonyOS Sans SC', 'Microsoft YaHei', sans-serif;
}

.sensor.danger .s-val {
  color: var(--danger);
}

.sensor.warn .s-val {
  color: var(--warn);
}

.s-th {
  font-size: 10.5px;
  color: var(--text-3);
}

.events {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-right: 2px;
}

.event {
  display: grid;
  grid-template-columns: 38px 10px 1fr;
  align-items: start;
  gap: 6px;
  padding: 6px 2px;
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--text-2);
  border-bottom: 1px dashed rgba(126, 180, 220, 0.1);
}

.event:last-child {
  border-bottom: none;
}

.e-time {
  color: var(--text-3);
  font-size: 11px;
  padding-top: 1px;
}

.e-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--cyan);
  margin-top: 5px;
}

.event.warn .e-dot {
  background: var(--warn);
}

.event.warn .e-text {
  color: #f3c87a;
}

.event.danger .e-dot {
  background: var(--danger);
}

.event.danger .e-text {
  color: #ff9a9a;
}

.events::-webkit-scrollbar {
  width: 4px;
}

.events::-webkit-scrollbar-thumb {
  background: rgba(126, 180, 220, 0.25);
  border-radius: 2px;
}

.sheet-bar {
  display: none;
}

/* ---------- 移动端：底部抽屉 ---------- */
@media (max-width: 900px) {
  .right {
    position: absolute;
    top: auto;
    left: 0;
    right: 0;
    bottom: 0;
    width: auto;
    max-height: 78dvh;
    padding: 0 12px calc(14px + env(safe-area-inset-bottom, 0px));
    gap: 8px;
    z-index: 28;
    pointer-events: auto;
    background: var(--panel);
    border: 1px solid var(--line);
    border-bottom: none;
    border-radius: 18px 18px 0 0;
    box-shadow: 0 -12px 32px rgba(0, 0, 0, 0.35);
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
    overscroll-behavior: contain;
    transform: translateY(105%);
    visibility: hidden;
    transition: transform 0.26s cubic-bezier(0.22, 0.8, 0.3, 1), visibility 0s 0.26s;
  }

  .right.open {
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
    margin: 0 -12px;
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

  .box {
    padding: 10px 12px;
    background: rgba(20, 32, 45, 0.55);
    border: none;
    box-shadow: none;
    backdrop-filter: none;
    -webkit-backdrop-filter: none;
    border-radius: 12px;
  }

  .box:last-child {
    flex: none;
  }

  .sensors {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 6px;
  }

  .sensor {
    padding: 7px 8px;
  }

  .s-top {
    font-size: 11.5px;
  }

  .s-val {
    font-size: 15px;
  }

  .s-th {
    font-size: 10px;
  }

  .events {
    overflow: visible;
  }
}
</style>
