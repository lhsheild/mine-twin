import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { chromePath, targetUrl } from './browser.mjs';

const exe = chromePath();
const url = targetUrl();
const outDir = path.resolve('screenshots');
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({
  executablePath: exe,
  headless: true,
  args: ['--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--enable-webgl', '--use-angle=swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 860 }, deviceScaleFactor: 1 });

const logs = [];
page.on('console', (m) => {
  if (m.type() === 'error' || m.type() === 'warning') logs.push(`[${m.type()}] ${m.text()}`);
});
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

await page.goto(url, { waitUntil: 'load' });

// 等待真实瓦片加载完成（loading 遮罩消失）
let loadFailed = false;
try {
  await page.waitForSelector('.loading', { state: 'detached', timeout: 120000 });
} catch {
  loadFailed = true;
  logs.push('[shot] loading overlay still visible');
}
await page.waitForTimeout(6000);

const info = await page.evaluate(() => ({
  ready: document.querySelector('.loading') === null,
  chip: document.querySelector('.chip')?.textContent?.trim(),
  fps: document.querySelectorAll('.metric .v')[0]?.textContent,
  sub: document.querySelector('.sub')?.textContent,
}));
console.log('INFO', JSON.stringify(info));

await page.screenshot({ path: path.join(outDir, '01-solid.png') });

// 等可见瓦片全部就绪（pending===0），避免截到还在流式加载的半球
async function settle(maxMs = 25000) {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    const p = await page.evaluate(() => window.__mine?.tileStats?.().pending ?? 0);
    if (p === 0) return;
    await page.waitForTimeout(500);
  }
}

// 地球视图（相机飞入，等飞行结束）
await page.locator('.view-btn', { hasText: '地球' }).click();
await page.waitForFunction(() => {
  const m = window.__mine;
  return m.camera.position.distanceTo(m.controls.target) > 2e7;
}, { timeout: 60000 });
await page.waitForTimeout(1200);
await settle();
await page.waitForTimeout(400);
await page.screenshot({ path: path.join(outDir, '05-globe.png') });

await page.locator('.view-btn', { hasText: '全景' }).click();
await page.waitForFunction(() => {
  const m = window.__mine;
  return m.camera.position.distanceTo(m.controls.target) < 3000;
}, { timeout: 60000 });
await page.waitForTimeout(1200);
await settle();

// 透视模式
await page.locator('.mode', { hasText: '透视模式' }).click();
await page.waitForTimeout(2500);
await page.screenshot({ path: path.join(outDir, '02-xray.png') });

await page.locator('.view-btn', { hasText: '采场' }).click();
await page.waitForFunction(() => {
  const m = window.__mine;
  return m.camera.position.distanceTo(m.controls.target) < 1400;
}, { timeout: 30000 });
await page.waitForTimeout(1000);
await page.screenshot({ path: path.join(outDir, '02b-xray-pit.png') });

const slider = page.locator('input.slider');
await slider.evaluate((el) => {
  el.value = '40';
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
await page.waitForTimeout(2000);
await page.screenshot({ path: path.join(outDir, '03-cut.png') });

await page.locator('.view-btn', { hasText: '全景' }).click();
await page.waitForFunction(() => {
  const m = window.__mine;
  return m.camera.position.distanceTo(m.controls.target) < 3000;
}, { timeout: 30000 });
await page.locator('.danger-btn').click();
await page.waitForTimeout(16000);
await page.screenshot({ path: path.join(outDir, '04-alarm.png') });

const info2 = await page.evaluate(() => ({
  fps: document.querySelectorAll('.metric .v')[0]?.textContent,
  clock: document.querySelectorAll('.metric .v')[1]?.textContent,
  alarm: document.querySelector('.banner .msg')?.textContent ?? null,
}));
console.log('INFO2', JSON.stringify(info2));
console.log('LOGS', logs.slice(0, 20).join('\n'));
if (loadFailed || logs.some((l) => l.startsWith('[pageerror]'))) {
  console.error('SHOT FAIL: 页面加载超时或存在未捕获异常');
  process.exitCode = 1;
}
await browser.close();
