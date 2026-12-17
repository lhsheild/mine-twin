import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { chromePath, targetUrl } from './browser.mjs';

const exe = chromePath();
const url = targetUrl();
const outDir = path.resolve('screenshots/mobile');
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({
  executablePath: exe,
  headless: true,
  args: ['--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--enable-webgl', '--use-angle=swiftshader'],
});

const logs = [];
async function newPage(viewport, dpr = 2) {
  const ctx = await browser.newContext({
    viewport,
    deviceScaleFactor: dpr,
    isMobile: true,
    hasTouch: true,
    userAgent:
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  });
  const page = await ctx.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') logs.push(`[${m.type()}] ${m.text()}`);
  });
  page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
  await page.goto(url, { waitUntil: 'load' });
  return { ctx, page };
}

async function settle(page, maxMs = 40000) {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    const p = await page.evaluate(() => window.__mine?.tileStats?.().pending ?? 0);
    if (p === 0) return;
    await page.waitForTimeout(600);
  }
}

const { ctx, page } = await newPage({ width: 390, height: 844 }, 2);
const t0 = Date.now();
let failed = false;
try {
  await page.waitForSelector('.loading', { state: 'detached', timeout: 150000 });
} catch {
  failed = true;
  logs.push('[mobile] loading overlay still visible');
}
console.log('LOAD_MS', Date.now() - t0);

const info = await page.evaluate(() => {
  const m = window.__mine;
  const r = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) };
  };
  return {
    isMobile: document.querySelector('.app')?.classList.contains('mobile'),
    dpr: window.devicePixelRatio,
    canvas: { w: m?.renderer?.domElement?.width, h: m?.renderer?.domElement?.height },
    fov: m ? Number(m.camera.fov.toFixed(1)) : null,
    topbar: r('.topbar'),
    mobileBar: r('.mobile-bar'),
    legendDisplay: document.querySelector('.legend') ? getComputedStyle(document.querySelector('.legend')).display : 'absent',
    leftVisible: (() => {
      const el = document.querySelector('.left');
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return b.bottom > 0 && b.top < innerHeight && getComputedStyle(el).visibility !== 'hidden';
    })(),
    tile: m?.tileStats?.(),
    fps: document.querySelectorAll('.metric .v')[0]?.textContent,
  };
});
console.log('INFO', JSON.stringify(info));

await settle(page);
await page.waitForTimeout(500);
await page.screenshot({ path: path.join(outDir, 'm1-solid.png') });

// 1) 触屏手势：单指拖动旋转
const before = await page.evaluate(() => window.__mine.camera.position.toArray());
const cdp = await ctx.newCDPSession(page);
const cx = 195;
const cy = 420;
async function touch(type, points) {
  await cdp.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: points.map(([x, y], i) => ({ x, y, id: i + 1 })),
  });
}
await touch('touchStart', [[cx, cy]]);
for (let i = 1; i <= 8; i++) await touch('touchMove', [[cx + i * 12, cy + i * 4]]);
await touch('touchEnd', []);
await page.waitForTimeout(600);
const afterRotate = await page.evaluate(() => window.__mine.camera.position.toArray());
const moved = Math.hypot(...afterRotate.map((v, i) => v - before[i]));
console.log('TOUCH_ROTATE_MOVED', Math.round(moved));
if (moved <= 1) {
  failed = true;
  logs.push('[mobile] touch rotate did not move camera');
}

// 2) 双指捏合放大
const d0 = await page.evaluate(() => window.__mine.camera.position.distanceTo(window.__mine.controls.target));
await touch('touchStart', [
  [cx - 40, cy],
  [cx + 40, cy],
]);
for (let i = 1; i <= 10; i++) {
  await touch('touchMove', [
    [cx - 40 - i * 8, cy],
    [cx + 40 + i * 8, cy],
  ]);
}
await touch('touchEnd', []);
await page.waitForTimeout(700);
const d1 = await page.evaluate(() => window.__mine.camera.position.distanceTo(window.__mine.controls.target));
console.log('PINCH_DIST', Math.round(d0), '->', Math.round(d1), d1 < d0 ? 'ZOOM_IN_OK' : 'NO_ZOOM');
if (!(d1 < d0)) {
  failed = true;
  logs.push('[mobile] pinch zoom did not zoom in');
}

// 回到全景再继续 UI 流程
await page.locator('.view-btn', { hasText: '全景' }).click();
await page.waitForFunction(
  () => {
    const m = window.__mine;
    return m.camera.position.distanceTo(m.controls.target) < 3000;
  },
  { timeout: 60000 },
);
await settle(page, 20000);

// 3) 控制抽屉
await page.locator('.mb-btn', { hasText: '控制' }).click();
await page.waitForTimeout(500);
await page.screenshot({ path: path.join(outDir, 'm2-sheet-left.png') });

// 4) 透视模式（在抽屉里点）
await page.locator('.mode', { hasText: '透视模式' }).click();
await page.waitForTimeout(400);
await page.locator('.left .sheet-close').click();
await page.waitForTimeout(500);
await settle(page, 15000);
await page.waitForTimeout(400);
await page.screenshot({ path: path.join(outDir, 'm3-xray.png') });

// 5) 监测抽屉
await page.locator('.mb-btn', { hasText: '监测' }).click();
await page.waitForTimeout(500);
await page.screenshot({ path: path.join(outDir, 'm4-sheet-right.png') });
await page.locator('.right .sheet-close').click();
await page.waitForTimeout(400);

// 6) 回到实景 → 地球
await page.locator('.mb-btn', { hasText: '实景' }).click();
await page.waitForTimeout(300);
await page.locator('.view-btn', { hasText: '地球' }).click();
await page.waitForFunction(
  () => {
    const m = window.__mine;
    return m.camera.position.distanceTo(m.controls.target) > 8e6;
  },
  { timeout: 90000 },
);
await page.waitForTimeout(1000);
await settle(page, 30000);
await page.waitForTimeout(400);
await page.screenshot({ path: path.join(outDir, 'm5-globe.png') });

// 7) 告警横幅（窄屏）
await page.locator('.view-btn', { hasText: '全景' }).click();
await page.waitForFunction(
  () => {
    const m = window.__mine;
    return m.camera.position.distanceTo(m.controls.target) < 3000;
  },
  { timeout: 90000 },
);
await settle(page, 20000);
await page.evaluate(() => window.__mine.sim.triggerSlopeSpike());
await page.waitForTimeout(12000);
const alarm = await page.evaluate(() => document.querySelector('.banner .msg')?.textContent ?? null);
console.log('ALARM', JSON.stringify(alarm));
await page.screenshot({ path: path.join(outDir, 'm6-alarm.png') });
await ctx.close();

// 8) 横屏
const land = await newPage({ width: 844, height: 390 }, 2);
try {
  await land.page.waitForSelector('.loading', { state: 'detached', timeout: 150000 });
} catch {
  failed = true;
  logs.push('[mobile-land] loading overlay still visible');
}
await settle(land.page, 30000);
await land.page.waitForTimeout(500);
await land.page.screenshot({ path: path.join(outDir, 'm7-landscape.png') });
await land.ctx.close();

console.log('LOGS', logs.slice(0, 12).join('\n'));
if (failed || logs.some((l) => l.startsWith('[pageerror]'))) {
  console.error('MOBILE SHOT FAIL: 加载失败、手势未生效或页面异常');
  process.exitCode = 1;
}
await browser.close();
