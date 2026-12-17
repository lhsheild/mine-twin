// 下载矿区所需 Terrarium DEM 瓦片到 deploy/dem/{z}/{x}/{y}.png，供部署到服务器后由 nginx 本地托管
// 覆盖：z9（z11–12 瓦片共用，±3 格 ≈ ±216 km）、z10（z13 瓦片共用，±3 格 ≈ ±108 km）、z14（z≥14 瓦片，±4 格 ≈ ±9 km）
import fs from 'node:fs';
import path from 'node:path';

const OUT = path.resolve('deploy/dem');
const SRC = 'https://elevation-tiles-prod.s3.amazonaws.com/terrarium';
const CONCURRENCY = 10;

// 锚点 = z15 瓦片 (26179, 14196) 的中心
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

const jobs = [];
const plan = [
  { z: 9, r: 3 },
  { z: 10, r: 3 },
  { z: 14, r: 4 },
];
for (const { z, r } of plan) {
  const t = lonLatToTile(lon, lat, z);
  const cx = Math.floor(t.x);
  const cy = Math.floor(t.y);
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      jobs.push({ z, x: cx + dx, y: cy + dy });
    }
  }
}

let ok = 0;
let skip = 0;
let fail = 0;
let cursor = 0;
const t0 = Date.now();

async function fetchOne(job) {
  const file = path.join(OUT, String(job.z), String(job.x), `${job.y}.png`);
  if (fs.existsSync(file) && fs.statSync(file).size > 200) {
    skip++;
    return;
  }
  const url = `${SRC}/${job.z}/${job.x}/${job.y}.png`;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 100) throw new Error('empty tile');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, buf);
      ok++;
      return;
    } catch (e) {
      if (attempt === 2) {
        fail++;
        console.warn('FAIL', `${job.z}/${job.x}/${job.y}`, e.message);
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

await Promise.all(Array.from({ length: CONCURRENCY }, worker));
console.log(`DEM tiles: total=${jobs.length} downloaded=${ok} skipped=${skip} failed=${fail} in ${((Date.now() - t0) / 1000).toFixed(1)}s -> ${OUT}`);
if (fail > 0) process.exitCode = 1;
