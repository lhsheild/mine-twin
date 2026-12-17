import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { chromePath, targetUrl } from './browser.mjs';

const exe = chromePath();
const url = targetUrl();
const outDir = path.resolve('screenshots/lod');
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

const t0 = Date.now();
await page.goto(url, { waitUntil: 'load' });
let loadFailed = false;
try {
  await page.waitForSelector('.loading', { state: 'detached', timeout: 180000 });
} catch {
  loadFailed = true;
  logs.push('[shot] loading overlay still visible');
}
console.log('LOAD_MS', Date.now() - t0);
await page.waitForTimeout(4000);

const settle = async (timeout = 30000) => {
  const start = Date.now();
  await page.waitForTimeout(600);
  while (Date.now() - start < timeout) {
    const st = await page.evaluate(() => window.__mine.tileStats());
    if (st.pending === 0) break;
    await page.waitForTimeout(400);
  }
  await page.waitForTimeout(900);
};

const report = async (name) => {
  const st = await page.evaluate(() => {
    const m = window.__mine;
    return {
      d: Math.round(m.camera.position.distanceTo(m.controls.target)),
      ...m.tileStats(),
      detail: m.detailRoot.visible,
      fps: document.querySelectorAll('.metric .v')[0]?.textContent,
    };
  });
  console.log('STATE', name, JSON.stringify(st));
};

// 从近到远设置相机距离，逐一截图（等瓦片流式加载完成）
const dists = [1700, 6000, 14000, 25000, 45000, 80000, 150000, 300000, 480000, 650000, 900000, 1400000, 3000000, 8000000];
for (const d of dists) {
  await page.evaluate((dd) => {
    const m = window.__mine;
    m.controls.target.set(0, 110, 0);
    m.setDistance(dd);
  }, d);
  await settle();
  const name = `d-${String(d).padStart(8, '0')}.png`;
  await page.screenshot({ path: path.join(outDir, name) });
  await report(name);
}

// 地球视图（按钮飞入）
await page.locator('.view-btn', { hasText: '地球' }).click();
await page.waitForFunction(
  () => {
    const m = window.__mine;
    return m.camera.position.distanceTo(m.controls.target) > 2e7;
  },
  { timeout: 60000 },
);
await settle();
await page.screenshot({ path: path.join(outDir, 'd-26000000.png') });
await report('globe');

// 再点全景飞回
await page.locator('.view-btn', { hasText: '全景' }).click();
await page.waitForFunction(
  () => {
    const m = window.__mine;
    return m.camera.position.distanceTo(m.controls.target) < 3000;
  },
  { timeout: 60000 },
);
await settle();
await page.screenshot({ path: path.join(outDir, 'd-00001700b.png') });
await report('overview-return');

console.log('LOGS', logs.slice(0, 30).join('\n'));
if (loadFailed || logs.some((l) => l.startsWith('[pageerror]'))) {
  console.error('LOD SHOT FAIL: 页面加载超时或存在未捕获异常');
  process.exitCode = 1;
}
await browser.close();
