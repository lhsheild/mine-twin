<script setup lang="ts">
import { store } from '../store';
</script>

<template>
  <div class="legend panel">
    <div class="row">
      <span class="tag">矿体品位 Al₂O₃</span>
      <div class="ramp"></div>
      <div class="ticks num">
        <span>35%</span>
        <span>50%</span>
        <span>70%</span>
      </div>
    </div>
    <div class="note" :class="{ on: store.mode === 'xray' }">
      {{ store.mode === 'xray' ? '透视模式：矿体按品位着色，剖切面实时生效' : '实景模式：切换到「透视模式」查看地下矿体' }}
    </div>
  </div>
</template>

<style scoped>
.legend {
  position: absolute;
  left: 16px;
  bottom: 14px;
  width: 286px;
  padding: 10px 14px 10px;
  z-index: 15;
}

.row {
  display: grid;
  grid-template-columns: auto 1fr;
  grid-template-rows: auto auto;
  column-gap: 10px;
  row-gap: 4px;
  align-items: center;
}

.tag {
  font-size: 11.5px;
  color: var(--text-2);
  grid-column: 1 / 3;
}

.ramp {
  height: 8px;
  border-radius: 4px;
  background: linear-gradient(to right, #d6943d, #e06a28 55%, #f53d17);
}

.ticks {
  grid-column: 2;
  display: flex;
  justify-content: space-between;
  font-size: 10.5px;
  color: var(--text-3);
}

.note {
  margin-top: 7px;
  font-size: 11px;
  color: var(--text-3);
  line-height: 1.4;
}

.note.on {
  color: var(--cyan);
}

/* 移动端屏幕窄，图例让位给底部工具条与抽屉 */
@media (max-width: 900px) {
  .legend {
    display: none;
  }
}
</style>
