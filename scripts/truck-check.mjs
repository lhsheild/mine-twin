// 真 GPU：验证矿车四轮是否贴合渲染地表（轮底高度 vs 瓦片网格高度），并截图近景
import { chromium } from 'playwright-core';
import path from 'node:path';
import fs from 'node:fs';
import { chromePath, targetUrl } from './browser.mjs';

const exe = chromePath();
const url = targetUrl();
const outDir = path.resolve('screenshots/trucks');
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ executablePath: exe, args: ['--enable-gpu', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 800 } });
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
await page.goto(url, { waitUntil: 'load' });
await page.waitForFunction(() => window.__mine && window.__mine.tileStats, null, { timeout: 60000 });
await page.waitForFunction(() => !document.querySelector('.loading'), null, { timeout: 120000 });

// 1) 在多个视距下检查车轮与渲染地表的贴合误差
const measure = () => page.evaluate(() => {
  const m = window.__mine;
  const THREE = m.THREE;
  const mesh = m.trucks.mesh;
  const mat = new THREE.Matrix4();
  const v = new THREE.Vector3();
  const wheels = [[1.9, 0, 2.2], [-1.9, 0, 2.2], [1.9, 0, -0.4], [-1.9, 0, -0.4], [1.9, 0, -2.5], [-1.9, 0, -2.5]];
  const S = 1.5;
  let maxGap = 0;
  let sumAbs = 0;
  let n = 0;
  let maxOld = 0;
  const bad = [];
  for (let i = 0; i < m.trucks.count; i++) {
    mesh.getMatrixAt(i, mat);
    for (const [wx, wy, wz] of wheels) {
      v.set(wx, wy, wz).applyMatrix4(mat);
      const surf = m.surfaceHeight(v.x, v.z);
      if (surf == null) continue;
      // 车轮落在路面面片上：面片相对道路平台抬高 m.roadLift（未暴露时按 0）
      const gap = v.y - (surf + (m.roadLift ?? 0)); // 正 = 悬空，负 = 陷入
      maxGap = Math.max(maxGap, Math.abs(gap));
      sumAbs += Math.abs(gap);
      n++;
      // 旧实现（场地细高程场）与渲染地表的差异，作为对照
      const oldH = m.terrain ? null : null;
      if (gap > 1.5) bad.push({ i, gap: +gap.toFixed(2), x: Math.round(v.x), z: Math.round(v.z) });
    }
  }
  return { d: Math.round(m.camera.position.distanceTo(m.controls.target)), wheels: n, maxGapM: +maxGap.toFixed(3), avgAbsGapM: +(sumAbs / Math.max(1, n)).toFixed(3), bad: bad.slice(0, 6) };
});

const setView = async (px, py, pz, tx, ty, tz) => {
  await page.evaluate(([px, py, pz, tx, ty, tz]) => {
    const m = window.__mine;
    m.camera.position.set(px, py, pz);
    m.controls.target.set(tx, ty, tz);
    m.controls.update();
  }, [px, py, pz, tx, ty, tz]);
  await page.waitForTimeout(1200);
};

let maxGapOverall = 0;
const reportMeasure = async (tag) => {
  const r = await measure();
  maxGapOverall = Math.max(maxGapOverall, r.maxGapM);
  console.log(tag, JSON.stringify(r));
  return r;
};

await page.waitForTimeout(1500);
await reportMeasure('OVERVIEW');
await page.screenshot({ path: path.join(outDir, 't1-overview.png') });

// 2) 近景：坑内俯视矿卡
const pitY = await page.evaluate(() => {
  const m = window.__mine;
  return m.terrain ? m.terrain.pitTop : 100;
});
await setView(260, pitY + 180, 330, 40, pitY - 60, 60);
await reportMeasure('PIT_NEAR');
await page.screenshot({ path: path.join(outDir, 't2-pit.png') });

// 3) 贴地跟拍一辆车：找第 0 辆车位置，把相机放到它侧后方
const truckInfo = await page.evaluate(() => {
  const m = window.__mine;
  const THREE = m.THREE;
  const mat = new THREE.Matrix4();
  m.trucks.mesh.getMatrixAt(0, mat);
  const p = new THREE.Vector3().setFromMatrixPosition(mat);
  const q = new THREE.Quaternion().setFromRotationMatrix(mat);
  const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
  return { x: p.x, y: p.y, z: p.z, fx: fwd.x, fz: fwd.z };
});
console.log('TRUCK0', JSON.stringify(truckInfo));
const side = { x: -truckInfo.fz, z: truckInfo.fx };
await setView(
  truckInfo.x + side.x * 26 - truckInfo.fx * 14,
  truckInfo.y + 9,
  truckInfo.z + side.z * 26 - truckInfo.fz * 14,
  truckInfo.x, truckInfo.y + 2, truckInfo.z,
);
await reportMeasure('CLOSEUP');
await page.screenshot({ path: path.join(outDir, 't3-closeup.png') });
// 等 0.6s 再拍一张，确认行驶中仍贴地
await page.waitForTimeout(700);
await reportMeasure('CLOSEUP2');
await page.screenshot({ path: path.join(outDir, 't4-closeup-b.png') });

console.log('ERRS', errs.slice(0, 5), 'MAX_GAP_M', maxGapOverall.toFixed(3));
const MAX_GAP_LIMIT = 1.5;
if (errs.length > 0 || maxGapOverall > MAX_GAP_LIMIT) {
  console.error(`TRUCK CHECK FAIL: 页面异常或车轮贴地误差超过 ${MAX_GAP_LIMIT} m`);
  process.exitCode = 1;
} else {
  console.log('TRUCK CHECK PASS');
}
await browser.close();
