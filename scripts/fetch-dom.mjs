// 下载矿区演示所需的天地图影像（img_w）与注记（cia_w）瓦片到 deploy/dom/{layer}/{z}/{x}/{y}.png
// 供 nginx 本地托管（配合 VITE_DOM_BASE=/dom 构建），内网/离线也能完整演示。
// 覆盖范围：
//   z2–z4   全球（地球视图）
//   z5–z9   锚点周边（区域视图）
//   z10–z17 矿区（场地/采场近景）；注记天地图只到 z15，z16/z17 由前端从 z15 裁切放大
import fs from 'node:fs';
import path from 'node:path';

const OUT = path.resolve('deploy/dom');
const SUBS = ['t0', 't1', 't2', 't3', 't4', 't5', 't6', 't7'];
const CONCURRENCY = Number(process.env.DOM_CONCURRENCY || 6);

function readEnvLocal(name) {
  try {
    const txt = fs.readFileSync(path.resolve('.env.local'), 'utf8');
    const m = txt.match(new RegExp(`^${name}=(.+)$`, 'm'));
    return m ? m[1].trim() : '';
  } catch {
    return '';
  }
}

const KEY = process.env.VITE_TDT_KEY || readEnvLocal('VITE_TDT_KEY');
if (!KEY) {
  console.error('缺少天地图 key：设置环境变量 VITE_TDT_KEY 或在 .env.local 里配置');
  process.exit(1);
}

// 锚点 = z15 瓦片 (26179, 14196) 的中心（与 mercator.ts 的 ANCHOR 一致）
const N15 = 1 << 15;
const lon = ((26179 + 0.5) / N15) * 360 - 180;
const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (14196 + 0.5)) / N15))) * 180) / Math.PI;

const lonLatToTile = (lo, la, z) => {
  const n = 1 << z;
  const x = ((lo + 180) / 360) * n;
  const r = (la * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n;
  return { x, y };
};

/** 每层覆盖半径（格数）：-1 表示全球 */
const PLAN = [
  { z: 2, r: -1 },
  { z: 3, r: -1 },
  { z: 4, r: -1 },
  { z: 5, r: 3 },
  { z: 6, r: 4 },
  { z: 7, r: 5 },
  { z: 8, r: 6 },
  { z: 9, r: 7 },
  { z: 10, r: 3 },
  { z: 11, r: 3 },
  { z: 12, r: 4 },
  { z: 13, r: 4 },
  { z: 14, r: 6 },
  { z: 15, r: 7 },
  { z: 16, r: 8 },
  { z: 17, r: 10 },
];
const LABEL_MAX_Z = 15;

const jobs = [];
for (const { z, r } of PLAN) {
  const n = 1 << z;
  const t = lonLatToTile(lon, lat, z);
  const cx = Math.floor(t.x);
  const cy = Math.floor(t.y);
  const ranges =
    r < 0
      ? [[0, 0, n - 1, n - 1]]
      : [[Math.max(0, cx - r), Math.max(0, cy - r), Math.min(n - 1, cx + r), Math.min(n - 1, cy + r)]];
  for (const [x0, y0, x1, y1] of ranges) {
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        jobs.push({ layer: 'img_w', z, x, y });
        if (z <= LABEL_MAX_Z) jobs.push({ layer: 'cia_w', z, x, y });
      }
    }
  }
}

let ok = 0;
let skip = 0;
let fail = 0;
let cursor = 0;
const t0 = Date.now();

async function fetchOne(job) {
  const file = path.join(OUT, job.layer, String(job.z), String(job.x), `${job.y}.png`);
  if (fs.existsSync(file) && fs.statSync(file).size > 100) {
    skip++;
    return;
  }
  const s = SUBS[(job.x + job.y) % SUBS.length];
  const url = `https://${s}.tianditu.gov.cn/DataServer?T=${job.layer}&x=${job.x}&y=${job.y}&l=${job.z}&tk=${KEY}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 80) throw new Error('empty tile');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, buf);
      ok++;
      if ((ok + skip) % 200 === 0) {
        console.log(`progress ${ok + skip}/${jobs.length} (ok=${ok} skip=${skip} fail=${fail}) ${((Date.now() - t0) / 1000).toFixed(0)}s`);
      }
      return;
    } catch (e) {
      if (attempt === 2) {
        fail++;
        console.warn('FAIL', job.layer, `${job.z}/${job.x}/${job.y}`, e.message);
      } else {
        await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
      }
    }
  }
}

async function worker() {
  while (cursor < jobs.length) {
    const job = jobs[cursor++];
    await fetchOne(job);
  }
}

console.log(`DOM tiles planned: ${jobs.length} (img + label), concurrency ${CONCURRENCY}`);
await Promise.all(Array.from({ length: CONCURRENCY }, worker));
console.log(
  `DOM tiles done: total=${jobs.length} downloaded=${ok} skipped=${skip} failed=${fail} in ${((Date.now() - t0) / 1000).toFixed(1)}s -> ${OUT}`,
);
if (fail > 0) process.exitCode = 1;
