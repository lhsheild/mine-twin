// 浏览器可执行文件与目标地址解析：优先 CHROME_PATH，其次 Playwright 自带 Chromium（含本机已装旧版本兜底）
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

function firstExisting(paths) {
  for (const p of paths) {
    if (p && fs.existsSync(p)) return p;
  }
  return '';
}

function platformRelativeCandidates(versionDir) {
  const names =
    process.platform === 'win32'
      ? ['chrome-win64/chrome.exe', 'chrome-win/chrome.exe']
      : process.platform === 'darwin'
        ? [
            'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
            'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
            'chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium',
            'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
          ]
        : ['chrome-linux64/chrome', 'chrome-linux/chrome'];
  return names.map((n) => path.join(versionDir, n));
}

export function chromePath() {
  const expected = chromium.executablePath();
  const direct = firstExisting([process.env.CHROME_PATH, expected]);
  if (direct) return direct;

  // Playwright 版本升级后本机可能只装有旧版 Chromium：扫描同目录下 chromium-* 兜底
  if (expected) {
    const root = path.dirname(path.dirname(path.dirname(expected)));
    try {
      const dirs = fs
        .readdirSync(root, { withFileTypes: true })
        .filter((d) => d.isDirectory() && /^chromium-\d+$/.test(d.name))
        .map((d) => d.name)
        .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
      const found = firstExisting(dirs.flatMap((d) => platformRelativeCandidates(path.join(root, d))));
      if (found) return found;
    } catch {
      // ignore and show clear error below
    }
  }

  throw new Error(
    process.env.CHROME_PATH
      ? `CHROME_PATH 指向的文件不存在: ${process.env.CHROME_PATH}`
      : '未找到可用的 Chromium/Chrome：请运行 `pnpm exec playwright-core install chromium`，或设置 CHROME_PATH 指向本机浏览器可执行文件',
  );
}

export function targetUrl(argIndex = 2, fallback = 'http://127.0.0.1:4173/') {
  return process.env.SHOT_URL || process.argv[argIndex] || fallback;
}
