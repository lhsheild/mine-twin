# 部署说明（静态站点 + nginx 本地 DEM / DOM 瓦片，可完全离线）

适用于任意一台 Linux 服务器（Ubuntu 22.04+，已装/可装 nginx）。示例里用占位符 `<server>`、`<ssh-port>` 表示你自己的服务器地址与 SSH 端口。

## 服务器目录与 nginx 路由

| 项 | 值 |
|---|---|
| 站点目录 | `/var/www/mine-twin/`（`dist` 静态文件 + `dem/` 本地 DEM 瓦片 + `dom/` 本地影像/注记瓦片） |
| nginx 配置 | `/etc/nginx/conf.d/mine-twin.conf`（监听 80，脚本会禁用 Ubuntu 默认站点） |
| 回源缓存 | `/var/cache/nginx/mine_dem`（缺失 DEM 瓦片回源 S3 后缓存 60 天） |

nginx 路由：

- `/` → 静态站点（SPA 回退 `/index.html`；`/assets/*` 长缓存）
- `/dem/{z}/{x}/{y}.png` → 优先本地 `/var/www/mine-twin/dem/{z}/{x}/{y}.png`；缺失时 `@dem_s3` 反代 `https://elevation-tiles-prod.s3.amazonaws.com/terrarium/{z}/{x}/{y}.png` 并写入 proxy_cache
- `/dom/{layer}/{z}/{x}/{y}.png` → 本地影像/注记瓦片（`layer` = `img_w` 影像 / `cia_w` 注记），缺失返回 404
- `/dem-batch` → 404（静态部署没有 Node 批量接口，前端用 `VITE_DEM_BATCH=0` 构建后直接请求 `/dem/`）

本地 DEM 瓦片（`deploy/dem/`，共 179 张 ≈ 16 MB，`scripts/fetch-dem.mjs` 下载）：

- z9：锚点周围 7×7（±3 格 ≈ ±216 km）——供 z11–12 瓦片共用
- z10：锚点周围 7×7（±3 格 ≈ ±108 km）——供 z13 瓦片共用
- z14：锚点周围 9×9（±4 格 ≈ ±9 km）——供 z≥14 瓦片使用

本地 DOM 瓦片（`deploy/dom/`，共 4000 张 ≈ 42 MB，`scripts/fetch-dom.mjs` 下载，需要天地图 key 只在下载时用）：

- `img_w`（影像）：z2–z4 全球；z5–z9 锚点周边（±3…±7 格）；z10–z17 矿区（±3…±10 格）
- `cia_w`（注记）：z2–z15（天地图注记封顶 z15，z16/z17 由前端从 z15 裁切放大）

## 部署步骤（离线模式：不依赖外网）

```bash
# 0) 服务器装 nginx（若未安装）
ssh -p <ssh-port> root@<server> 'apt-get update && apt-get install -y nginx'

# 1) 下载瓦片（已下载过的会跳过）
node scripts/fetch-dem.mjs      # -> deploy/dem/（179 张）
node scripts/fetch-dom.mjs      # -> deploy/dom/（4000 张，读 .env.local 的 VITE_TDT_KEY）

# 2) 构建离线包：DEM 走同源 /dem/，影像/注记走同源 /dom/
#    （Git Bash 下务必加 MSYS_NO_PATHCONV=1，否则 /dom 会被转换成 Windows 路径）
MSYS_NO_PATHCONV=1 VITE_DEM_BATCH=0 VITE_DOM_BASE=/dom npx tsc --noEmit
MSYS_NO_PATHCONV=1 VITE_DEM_BATCH=0 VITE_DOM_BASE=/dom npx vite build

# 3) 打包
tar -czf deploy/dist.tar.gz -C dist .
tar -czf deploy/dem.tar.gz -C deploy/dem .
tar -czf deploy/dom.tar.gz -C deploy/dom .

# 4) 上传并应用（服务器信息与密码全部走环境变量，不落盘）
MINE_SSH_HOST=<server> MINE_SSH_PORT=<ssh-port> MINE_SSH_USER=root MINE_SSH_PASS='<密码>' \
  python deploy/deploy.py
```

`deploy/deploy.py` 做的事：上传 `dist.tar.gz` / `dem.tar.gz`（以及存在时的 `dom.tar.gz`）与 nginx 配置 → 清空 `/var/www/mine-twin`（保留 `dem/`、`dom/`）→ 解包 → 安装 `/etc/nginx/conf.d/mine-twin.conf` 并禁用默认站点 → `nginx -t` → reload → 服务器本机 curl 自检（含 `/dom/img_w/...`、`/dom/cia_w/...`）。

> 只用在线天地图影像（不下载 DOM 瓦片）也可以：去掉 `VITE_DOM_BASE=/dom` 构建、不打包 `dom.tar.gz` 即可；此时用户浏览器需能访问 `t0`–`t7.tianditu.gov.cn`。

## 公网访问与本地验证

如果云厂商只做了 SSH 端口映射（`<ssh-port> → 22`）而没把 80 暴露出来，需要再加一条端口映射（`外部端口 → 内网:80`）。端口未映射前，可以走 SSH 隧道验证：

```bash
# 终端 A：本地 14173 → 服务器 127.0.0.1:80
MINE_SSH_HOST=<server> MINE_SSH_PORT=<ssh-port> MINE_SSH_PASS='<密码>' python deploy/tunnel.py 14173 80

# 终端 B：真 GPU 浏览器端到端验证（加载、DEM/DOM 同源、无空洞、地球往返、零外网请求）
node deploy/verify.mjs http://127.0.0.1:14173/
```

离线模式下 `verify.mjs` 的 `REQS` 应满足：`external: 0`、`img: 0`、`imgFail: 0`、`demFail: 0`。

## HTTPS（自签名证书 + 同一端口同时支持 HTTP/HTTPS）

`deploy.py` 会自动完成 HTTPS 配置，无需额外操作：

- **证书**：首次部署时在服务器生成自签名证书 `/etc/nginx/ssl/mine-twin.{crt,key}`（RSA 2048、10 年、`SAN=IP:<MINE_SSH_HOST>`，可用 `MINE_TLS_SAN` 覆盖，如 `MINE_TLS_SAN="DNS:mine.example.com,IP:1.2.3.4"`）；已有证书不覆盖。换成受信任证书时，把证书/私钥放到这两个路径后 `nginx -s reload` 即可。
- **80 端口 HTTP/HTTPS 分流**（`nginx-mine-twin-stream.conf`，依赖 `libnginx-mod-stream`，`deploy.py` 会检查/安装）：公网只映射了一个端口到内网 80（例如 `<server>:10028 → 80`）时，用 `stream` + `ssl_preread` 读首包——TLS 握手转发本机 `8443`（HTTPS server），明文转发本机 `8080`（HTTP server）。所以同一个地址**既能 `http://` 也能 `https://`**，不需要再申请端口映射。
- **443 也已监听**：若以后在云控制台把某个公网端口映射到内网 `443`（或直接映射 443），可访问 `https://<host>:443/`。
- **为什么值得上 HTTPS**：浏览器只在安全上下文（HTTPS 或 localhost）暴露 `navigator.gpu`——纯 HTTP 公网地址只能用 WebGL2；上 HTTPS 后站点默认使用 WebGPU（通视分析/监测布点也走 GPU compute），顶栏徽标可随时手动切回 WebGL2。
- **首次访问提示**：自签名证书会显示「您的连接不是私密连接」，点「高级 → 继续前往」即可（或把 `/etc/nginx/ssl/mine-twin.crt` 导入系统/浏览器受信任根证书，之后不再提示）。

```bash
# 验证 HTTPS（verify.mjs 对 https 自动忽略自签名证书错误）
node deploy/verify.mjs https://<host>:<port>/
# 期望：BACKEND WebGPU（真 GPU 浏览器），REQS 全部同源、ERRS []
```

## 注意

- 服务器地址、端口、密码只在环境变量里传入（`MINE_SSH_HOST` / `MINE_SSH_PORT` / `MINE_SSH_USER` / `MINE_SSH_PASS`），不写入仓库。
- `dist/` 默认构建仍是本地开发/预览用的在线模式（`/dem-batch` + 天地图直连）；部署包请按上面离线命令重新构建。
- Git Bash 里给 `VITE_DOM_BASE=/dom` 这类以 `/` 开头的环境变量赋值会被 MSYS 转成 Windows 路径，导致产物里出现 `.../PortableGit/dom`——构建前加 `MSYS_NO_PATHCONV=1`（或改用 cmd/PowerShell）。
- 天地图影像/注记、AWS Terrarium 数据遵循各自许可；`deploy/dem/` 与 `deploy/dom/` 不入库。
