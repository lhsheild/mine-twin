// 真 GPU：从地球连续快速滚轮回矿区（中途不停），检查每一帧是否存在「无已就绪祖先」的叶子（=空洞）
import { chromium } from 'playwright-core';
import path from 'node:path';
import fs from 'node:fs';
import { chromePath, targetUrl } from './browser.mjs';

const exe = chromePath();
const url = targetUrl();
const outDir = path.resolve('screenshots/zoom');
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ executablePath: exe, args: ['--enable-gpu', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 800 } });
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
await page.goto(url, { waitUntil: 'load' });
await page.waitForFunction(() => window.__mine && window.__mine.tileStats, null, { timeout: 60000 });
await page.waitForFunction(() => !document.querySelector('.loading'), null, { timeout: 120000 });
console.log('BACKEND', await page.evaluate(() => window.__mine.backendLabel || (window.__mine.renderer.backend?.isWebGPUBackend ? 'WebGPU' : 'WebGL2')));

await page.locator('.view-btn', { hasText: '地球' }).click();
await page.waitForFunction(() => window.__mine.camera.position.distanceTo(window.__mine.controls.target) > 2e7, null, { timeout: 60000 });
await page.waitForTimeout(1500);

const probe = () => page.evaluate(() => {
  const m = window.__mine;
  const d = m.camera.position.distanceTo(m.controls.target);
  let holes = 0;
  let notReady = 0;
  for (const leaf of m.layer.leaves) {
    if (leaf.state === 'ready') continue;
    notReady++;
    let a = leaf.parent;
    while (a && a.state !== 'ready') a = a.parent;
    if (!a) holes++;
  }
  let rootsReady = 0;
  for (const r of m.layer.roots) if (r.state === 'ready') rootsReady++;
  const st = m.tileStats();
  return { d: Math.round(d), leaves: st.leaves, notReady, holes, rootsReady, rendered: st.rendered, pending: st.pending, nodes: st.nodes };
});

const canvas = page.locator('canvas');
const box = await canvas.boundingBox();
await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);

let maxHoles = 0;
let worst = null;
let shot = 0;
for (let i = 0; i < 240; i++) {
  await page.mouse.wheel(0, -150);
  await page.waitForTimeout(12);
  if (i % 12 === 0) {
    const p = await probe();
    if (p.holes > maxHoles) { maxHoles = p.holes; worst = p; }
    if (p.holes > 0 || p.rootsReady < 16) console.log('HOLE_AT', JSON.stringify(p));
    await page.screenshot({ path: path.join(outDir, `c-${String(shot).padStart(3, '0')}-d${Math.round(p.d / 1000)}km.png`) });
    shot++;
    if (p.d < 1700) break;
  }
}
// 到达近景后再快速拉回地球
for (let i = 0; i < 240; i++) {
  await page.mouse.wheel(0, 150);
  await page.waitForTimeout(12);
  if (i % 12 === 0) {
    const p = await probe();
    if (p.holes > maxHoles) { maxHoles = p.holes; worst = p; }
    if (p.holes > 0 || p.rootsReady < 16) console.log('HOLE_AT_BACK', JSON.stringify(p));
    if (p.d > 2.2e7) break;
  }
}
await page.waitForTimeout(1200);
await page.screenshot({ path: path.join(outDir, 'z-back-globe.png') });
console.log('MAX_HOLES', maxHoles, JSON.stringify(worst), 'SHOTS', shot, 'ERRS', errs.slice(0, 5));
if (maxHoles > 0 || errs.length > 0) {
  console.error('RESULT FAIL: 检测到空洞或页面异常');
  process.exitCode = 1;
} else {
  console.log('RESULT PASS');
}
await browser.close();
