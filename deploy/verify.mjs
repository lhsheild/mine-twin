// 真 GPU 端到端验证已部署站点：node deploy/verify.mjs <url>
// 检查：加载完成、DEM 请求全部来自同源 /dem/（无 /dem-batch）、瓦片无空洞、从地球缩回矿区 0 空洞、截图
import { chromium } from 'playwright-core';
import path from 'node:path';
import fs from 'node:fs';
import { chromePath, targetUrl } from '../scripts/browser.mjs';

const URL = targetUrl(2, 'http://127.0.0.1:14173/');
const exe = chromePath();
const outDir = path.resolve('screenshots/deploy');
fs.mkdirSync(outDir, { recursive: true });

// --no-proxy-server：避免本机系统代理干扰对目标站点的访问（沙箱/公司网络常设 https_proxy）
const browser = await chromium.launch({ executablePath: exe, args: ['--enable-gpu', '--ignore-gpu-blocklist', '--no-proxy-server'] });
// https 自签名证书时忽略证书错误（与用户首次点「继续访问」等效）
const page = await browser.newPage({ viewport: { width: 1600, height: 800 }, ignoreHTTPSErrors: URL.startsWith('https:') });
const reqs = { dem: 0, demFail: 0, batch: 0, img: 0, imgFail: 0, external: 0, local: 0 };
page.on('response', (r) => {
  const u = r.url();
  if (u.includes('/dem-batch')) reqs.batch++;
  else if (u.includes('/dem/')) { reqs.dem++; if (r.status() !== 200) reqs.demFail++; }
  else if (u.includes('tianditu.gov.cn')) { reqs.img++; if (r.status() !== 200) reqs.imgFail++; }
  if (u.startsWith(URL)) reqs.local++; else if (u.startsWith('http')) reqs.external++;
});
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));

const t0 = Date.now();
await page.goto(URL, { waitUntil: 'load' });
await page.waitForFunction(() => window.__mine && window.__mine.tileStats, null, { timeout: 60000 });
await page.waitForFunction(() => !document.querySelector('.loading'), null, { timeout: 120000 });
const loadMs = Date.now() - t0;
console.log('BACKEND', await page.evaluate(() => (window.__mine.renderer.backend?.isWebGPUBackend ? 'WebGPU' : 'WebGL2')), 'LOAD_MS', loadMs);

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
  const st = m.tileStats();
  return { d: Math.round(d), leaves: st.leaves, notReady, holes, rendered: st.rendered, pending: st.pending, nodes: st.nodes };
});
await page.waitForTimeout(1500);
console.log('SITE', JSON.stringify(await probe()));
await page.screenshot({ path: path.join(outDir, 'site.png') });

// 点「地球」→ 等 → 截图 → 快速滚轮回矿区，逐帧查空洞
await page.locator('.view-btn', { hasText: '地球' }).click();
await page.waitForFunction(() => window.__mine.camera.position.distanceTo(window.__mine.controls.target) > 2e7, null, { timeout: 60000 });
await page.waitForTimeout(1500);
console.log('GLOBE', JSON.stringify(await probe()));
await page.screenshot({ path: path.join(outDir, 'globe.png') });

const canvas = page.locator('canvas');
const box = await canvas.boundingBox();
await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
let maxHoles = 0;
for (let i = 0; i < 260; i++) {
  await page.mouse.wheel(0, -150);
  await page.waitForTimeout(12);
  if (i % 10 === 0) {
    const p = await probe();
    maxHoles = Math.max(maxHoles, p.holes);
    if (p.d < 1700) break;
  }
}
await page.waitForTimeout(1200);
const finalProbe = await probe();
console.log('AFTER_ZOOM', JSON.stringify(finalProbe), 'MAX_HOLES', maxHoles);
await page.screenshot({ path: path.join(outDir, 'zoom-back.png') });
console.log('REQS', JSON.stringify(reqs), 'ERRS', errs.slice(0, 5));
const failed =
  errs.length > 0 ||
  reqs.dem === 0 ||
  reqs.demFail > 0 ||
  reqs.batch > 0 ||
  reqs.external > 0 ||
  reqs.imgFail > 0 ||
  maxHoles > 0 ||
  finalProbe.holes > 0;
if (failed) {
  console.error('VERIFY FAIL: 检查页面错误、同源请求、空洞与外网请求');
  process.exitCode = 1;
} else {
  console.log('VERIFY PASS');
}
await browser.close();
