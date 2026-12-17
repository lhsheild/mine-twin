<script setup lang="ts">
import { store } from '../store';
</script>

<template>
  <Transition name="banner">
    <div v-if="store.alarm" class="banner" role="alert" aria-live="assertive" aria-atomic="true">
      <div class="icon" aria-hidden="true">!</div>
      <div class="body">
        <div class="title">边坡位移预警 · {{ store.alarm.name }}</div>
        <div class="msg">{{ store.alarm.message }}</div>
      </div>
      <div class="tag">撤离路线已推送</div>
    </div>
  </Transition>
</template>

<style scoped>
.banner {
  position: absolute;
  top: 84px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 30;
  display: flex;
  align-items: center;
  gap: 12px;
  max-width: 620px;
  padding: 11px 16px;
  border-radius: 12px;
  background: rgba(46, 12, 14, 0.92);
  border: 1px solid rgba(255, 91, 91, 0.65);
  box-shadow: 0 0 0 4px rgba(255, 91, 91, 0.12), 0 14px 36px rgba(0, 0, 0, 0.45);
  animation: pulse 1.6s ease-in-out infinite;
}

@keyframes pulse {
  0%,
  100% {
    box-shadow: 0 0 0 4px rgba(255, 91, 91, 0.1), 0 14px 36px rgba(0, 0, 0, 0.45);
  }
  50% {
    box-shadow: 0 0 0 8px rgba(255, 91, 91, 0.2), 0 14px 36px rgba(0, 0, 0, 0.45);
  }
}

.icon {
  width: 30px;
  height: 30px;
  border-radius: 50%;
  background: var(--danger);
  color: #1a0607;
  font-weight: 800;
  font-size: 17px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
}

.title {
  font-size: 13.5px;
  font-weight: 600;
  color: #ffd9d9;
  letter-spacing: 0.02em;
}

.msg {
  margin-top: 2px;
  font-size: 11.5px;
  color: #ffb4b4;
  line-height: 1.45;
}

.tag {
  flex: none;
  padding: 5px 10px;
  border-radius: 999px;
  font-size: 11px;
  color: #7dffb6;
  background: rgba(62, 207, 122, 0.14);
  border: 1px solid rgba(62, 207, 122, 0.4);
  white-space: nowrap;
}

.banner-enter-active,
.banner-leave-active {
  transition: opacity 0.25s, transform 0.25s;
}

.banner-enter-from,
.banner-leave-to {
  opacity: 0;
  transform: translateX(-50%) translateY(-8px);
}

@media (prefers-reduced-motion: reduce) {
  .banner {
    animation: none;
  }
}

@media (max-width: 900px) {
  .banner {
    top: calc(104px + env(safe-area-inset-top, 0px));
    left: 10px;
    right: 10px;
    transform: none;
    max-width: none;
    padding: 9px 11px;
    gap: 9px;
    align-items: flex-start;
  }

  .banner-enter-from,
  .banner-leave-to {
    transform: translateY(-8px);
  }

  .icon {
    width: 26px;
    height: 26px;
    font-size: 15px;
  }

  .title {
    font-size: 12.5px;
  }

  .msg {
    font-size: 11px;
  }

  .tag {
    display: none;
  }
}
</style>
