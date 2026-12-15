import { defineConfig, type Plugin } from 'vite';
import vue from '@vitejs/plugin-vue';

// S3 的 Terrarium 高程瓦片没有 CORS 响应头，浏览器里需经同源代理读取像素
const demProxy = {
  '/dem': {
    target: 'https://elevation-tiles-prod.s3.amazonaws.com',
    changeOrigin: true,
    rewrite: (p: string) => p.replace(/^\/dem/, '/terrarium'),
  },
};

/**
 * 批量 DEM 代理：/dem-batch?list=z/x/y,z/x/y,...
 * 浏览器对同一源只有 6 条 HTTP/1.1 连接，而 S3 单张瓦片延迟 1–3 s；
 * 这里由 Node 侧并行拉取整批瓦片，一次性返回 base64，显著缩短中间层级的等待。
 */
function demBatchPlugin(): Plugin {
  const handler = async (req: any, res: any) => {
    try {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1');
      const list = (u.searchParams.get('list') ?? '')
        .split(',')
        .filter((k) => /^\d{1,2}\/\d{1,7}\/\d{1,7}$/.test(k))
        .slice(0, 32);
      const tiles: Record<string, string | null> = {};
      await Promise.all(
        list.map(async (k) => {
          try {
            const r = await fetch(`https://elevation-tiles-prod.s3.amazonaws.com/terrarium/${k}.png`, {
              signal: AbortSignal.timeout(12000),
            });
            if (!r.ok) {
              tiles[k] = null;
              return;
            }
            tiles[k] = Buffer.from(await r.arrayBuffer()).toString('base64');
          } catch {
            tiles[k] = null;
          }
        }),
      );
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Cache-Control', 'no-store');
      res.end(JSON.stringify({ tiles }));
    } catch (e) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: String(e) }));
    }
  };
  return {
    name: 'dem-batch',
    configureServer(server) {
      server.middlewares.use('/dem-batch', handler);
    },
    configurePreviewServer(server) {
      server.middlewares.use('/dem-batch', handler);
    },
  };
}

export default defineConfig({
  plugins: [vue(), demBatchPlugin()],
  server: { host: '127.0.0.1', port: 5173, proxy: demProxy },
  preview: { host: '127.0.0.1', port: 4173, proxy: demProxy },
  build: { target: 'esnext', chunkSizeWarningLimit: 3000 },
});
