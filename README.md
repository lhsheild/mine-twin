# MineTwin · 透明矿山数字孪生

[![Three.js](https://img.shields.io/badge/Three.js-0.187-000?logo=three.js&logoColor=white)](https://threejs.org/)
[![WebGPU](https://img.shields.io/badge/WebGPU-WebGL2%20fallback-5a4fcf)](#)
[![Vue 3](https://img.shields.io/badge/Vue-3.5-42b883?logo=vue.js&logoColor=white)](https://vuejs.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**A Cesium-style spherical quadtree tile pyramid built on Three.js WebGPURenderer**, demonstrated with a transparent open-pit mine digital twin (Vue 3 + TypeScript + Vite). All imagery and terrain live on **one 6371 km sphere**; tiles split/merge by on-screen pixel size, load on demand, and stay seamless from a 1700 m site view out to a 24 000 km globe view.

基于 **Vue 3 + Three.js（WebGPURenderer + TSL）** 的数智化矿山演示项目：核心是一套**自研的球面四叉树瓦片金字塔**（类 Cesium 的单球按需加载），外面套了一个桂西堆积型铝土矿露天矿的三维数字孪生场景。
所有地形、地质、生产与监测数据均为**程序化合成的演示数据**，不包含任何真实矿山资料。

![xray](docs/images/hero-xray-pit.jpg)

| 实景模式 | 地球视图（单球面瓦片金字塔） |
|---|---|
| ![solid](docs/images/site-solid.jpg) | ![globe](docs/images/globe.jpg) |
| **近景采场（贴地矿卡）** | **移动端** |
| ![closeup](docs/images/site-closeup.jpg) | ![mobile](docs/images/mobile.jpg) |

## 功能

- **类 Cesium 的球面四叉树瓦片金字塔（按需加载）**：所有影像与地形都贴在**同一个半径 6371 km 的球面**上，一套连续相机从 1700 m 一路拉到 24000 km（地球）**不切模式、不硬切**：
  - 从 z=2 的 16 张根瓦片出发，按「瓦片在屏幕上的像素边长」`edge / (d - radius*0.25) * focal` 递归四分，`edgePx > 380` 且 `z < 17` 才分裂；近景实际只渲染 z=13–17 的叶子（约 110–150 张），远景自动收敛到 z=2–6；
  - 每帧做三重剔除：视锥（`Frustum` 球测试）、地平线（`cosC < limbCos*cos(angRad) - limbSin*sin(angRad)`，球面可见球冠判定）、雾距；只对可见瓦片发起请求；
  - 加载调度（**根瓦片常驻**）：根瓦片永远最高优先级且不淘汰；祖先链（粗→细）优先于叶子（按屏幕尺寸），`MAX_JOBS` 20 个瓦片任务并发 × 28 个图片请求（移动端 8 × 12），单个图片请求 20 s 超时防止挂起占槽；队列中超过 0.6 s 不再需要的请求直接丢弃；失败重试 3 次（根瓦片无限重试）；
  - 渲染兜底：叶子未就绪时由**最近的已就绪祖先兜底**（根瓦片常驻 ⇒ 任何可见叶子必然有已就绪祖先，不会出现空洞），就绪后 0.22 s 内 `opacityNode` 淡入覆盖；
  - 节点 LRU：ready 瓦片上限 720（移动端 420），每 1.2 s 回收 2.5 s 未被需要的空闲/失败节点；超限时只淘汰「不在当前渲染集且不是任何叶子祖先」的 ready 瓦片（根瓦片与当前路径永不淘汰），几何/材质/纹理一并 dispose；
  - 影像 `img_w` 到 z=17（`t0`–`t7` 八个子域轮询）；注记 `cia_w` 实测 z16/z17 为空图，故注记封顶 z15，z16 从 z15 祖先裁切 2× 放大，z17 不带注记（避免 4× 模糊大字）；高程分级共享：z≤10 不用 DEM（球面）、z11–12 共用 z9 粗 DEM、z13 用 z10、z≥14 用 z14 精细 DEM，启动后后台预热 z9/z10 共 50 张粗 DEM（±144 km / ±72 km），中间层级不再等待高程请求；
  - 相机近/远裁剪面按距离动态保持固定比例（`far = near × 40000`），任意缩放级别深度精度一致；雾距、天空/深空背景随高度过渡；
  - 顶部「地球 / 全景 / 采场 / 选厂 / 尾矿库」按钮用球面方向插值 + 对数距离插值的平滑飞行（`startFlight / stepFlight`），用户一拖动/滚轮即中断。
- **真实地形与影像**：站点位于广西平果市附近（107.62°E, 23.36°N），锚点取 z=15 中心瓦片 `(26179,14196)` 的中心；锚点处 +X 东、+Y 天顶、-Z 北，地形瓦片顶点 = `lonLatToDir(lon,lat) * (R + h) + (0,-R,0)`。真实喀斯特山地直接进网格；z≥14 且落在场地范围内的瓦片顶点叠加合成采场（10 级台阶）/排土场/尾矿库/选厂整平与色调。
- **地球视图**：顶部「地球」按钮飞到全球视图——所有内容本来就在球上，飞行只是把相机拉到 24000 km；球体完整无缺口，光点 + 光柱 + 脉冲环标记随距离缩放；底图即同一套 z=2 根瓦片（天地图全球影像）。
- **实景模式**：真实影像地形上叠加合成采场（10 级台阶）、排土场、尾矿库、选矿厂；20 辆矿卡沿运输路线实时运行（六轮采样渲染地表做最小二乘平面拟合，贴地 + 俯仰/侧倾 + 悬挂平滑 + 坡度重力调制）；9 个监测点（边坡 GNSS / 水位 / 粉尘 / 噪声）。
  - **采场运输道路系统**（`terrain/haulRoute.ts` + `scene/roads.ts`）：一条 4.7 km 闭环运输路线（坑底螺旋上行 → 东帮运输道 → 选厂环线 → 北侧回程 → 西帮螺旋下行）。地形在路线两侧 15 m 内整平为设计路面高程、26 m 内过渡回台阶/自然地形（远景 `siteTintAt` 提亮路网）；近景叠一条 14 m 宽双车道硬化路面条带（Canvas 贴图：路拱、轮迹带、白色边线、黄色虚线、路肩碎石），下坡侧自动生成梯形土石安全挡墙（每 ~32 m 一根白柱红帽示警桩）。路面 / 挡墙 / 示警桩的每个顶点都按**当前实际渲染的瓦片网格**（`TileLayer.sampleSurfaceHeight`）采样贴合，瓦片 LOD 切换后去抖（140 ms）自动重采样，粗 LOD 下也不会被地形穿插或悬空；矿卡再叠加 `ROAD_LIFT = 0.5 m` 落在路面上。
  - **精细化选厂建筑群**（`scene/facilities.ts`）：全部静态构件按材质桶（混凝土 / 金属 / 玻璃）合并 + 顶点色，整座选厂仅 3 个 draw call。包含：双跨阶梯主厂房（磨矿高跨 + 浮选低跨，带形窗、设备大门、屋面通风器与采光带、室外钢梯塔、外挂管廊）、粗碎站（受矿仓 + 粗矿堆 + 布袋除尘器 + 红白烟囱）、皮带输送廊道（钢桁架 + 门式支腿 + 转运塔）、两座敞开式浓密池（池壁 + 矿浆液面 + 中心柱 + 耙架桥 + 周边栏杆走道 + 斜梯）、成品库（卷帘门 + 装卸月台 + 雨棚）、办公生活区（3 层办公楼、坡屋顶综合楼、维修车库、停车场与轿车）、110 kV 变电站（两台主变、门型构架与母线、控制室、围墙）、水塔、机修车间、堆场、管廊、路灯/高杆灯与低多边形绿化。
- **钻孔交互**：点击/轻触场景中的钻孔（屏幕空间 18 px 容差拾取）弹出详情卡片——孔口标高、孔深、矿层厚度、平均品位 Al₂O₃，4 层地层柱状图 + 沿孔深品位曲线，带「定位该孔」飞行定位与选中高亮环；点空白处/关闭按钮取消选中。
- **通视分析 · 监测布点（WebGPU compute，WebGL2 走 CPU 兜底）**：点「通视分析」后在地表选观察点，用 TSL compute shader 对 257×257 分析网格逐格做视线步进（每格一个 invocation，WebGPU 实测约 9–20 ms），地表叠加可视域覆盖层（绿=可视 / 红=遮挡）；再点地表检查目标点是否通视（绿/红射线 + 距离）。「自动布点」对采场边缘 24 个候选观测站逐一计算通视（GPU compute），选可通视边坡最多的一处作观测站，再在与其通视的边坡格子里贪心选出 6 个监测点（有效监测半径 150 m、最小间距 100 m），输出观测站通视率与边坡监测覆盖率（实测 6 点覆盖 95%、观测站通视 98.8%、GPU 约 110 ms / CPU 约 330 ms）；场景中显示紫色「站」标记 + 青色编号监测点。
- **透视模式**：地表半透明，地下矿体按 Al₂O₃ 品位体渲染（TSL 光线步进，72 步前向合成），支持东西向任意剖切面。
- **钻孔**：42 个合成钻孔，四段地层柱（覆盖层 / 黏土岩 / 铝土矿层 / 灰岩）。
- **安全预警**：阈值状态机（正常/关注/超限），超限时场景红色脉冲 + 撤离路线动画 + 告警横幅 + 事件流；可点击「模拟边坡位移突增」触发演练。
- **渲染后端**：优先 WebGPU（WGSL），浏览器不支持时自动回退 WebGL2（GLSL），顶栏实时显示当前后端。**可手动切换**：点击顶栏后端徽标（WebGPU ⇄ WebGL2）即可强制切换，或使用 URL 参数 `?backend=webgl2` / `?backend=webgpu`（偏好写入 localStorage）；切换时原地销毁并重建引擎（不刷新页面），WebGL2 后端下通视分析/监测布点自动走 CPU 兜底。**注意**：浏览器只在**安全上下文**（HTTPS 或 `localhost` / `127.0.0.1`）暴露 `navigator.gpu`——用 `http://<公网 IP>:端口` 访问时无法使用 WebGPU，只能回退 WebGL2（点击徽标会给出原因提示；可用 `chrome://flags/#unsafely-treat-insecure-origin-as-secure` 把该源加入白名单，或通过 SSH 隧道映射到本机 localhost 访问）。
- **移动浏览器兼容**：手机 / 平板触屏可用，桌面端布局不受影响：
  - 触屏手势：单指旋转、双指捏合缩放 + 平移（OrbitControls 触摸映射），画布 `touch-action: none`，禁用双击缩放与下拉刷新，`100dvh` 适配地址栏伸缩，`viewport-fit=cover` + `env(safe-area-inset-*)` 适配刘海屏；
  - 响应式 HUD（≤900px）：顶栏压成两行（品牌 + 后端/FPS，视图按钮独立一行可横向滑动），左右面板改为底部抽屉（底部工具条「控制 / 监测 / 透视·实景」切换，带遮罩与「完成」按钮），告警横幅贴顶自适应，图例隐藏，监测指标改两列网格；手机横屏（高度 ≤480px）顶栏再压成单行；
  - 竖屏相机：按目标水平视场（约 62°）反推垂直 FOV（上限 78°），避免窄屏视野过窄；地球视图按 FOV 比例拉近，竖屏下球体依然饱满；
  - 低性能档（触屏 / 窄屏自动启用）：像素比封顶 1.5（桌面 1.75）、关闭实时阴影、瓦片 `splitPx` 380→320、`maxJobs` 20→8、`maxNodes` 720→420、图片并发 28→12、捏合缩放速度 ×1.35。

## 数据来源

| 数据 | 来源 | 说明 |
|---|---|---|
| 影像 / 注记 | 天地图 DataServer（`img_w` 至 z=17、`cia_w` 至 z=15） | **需自备天地图浏览器端 key**：复制 `.env.example` 为 `.env.local` 并填 `VITE_TDT_KEY`（响应带 `Access-Control-Allow-Origin: *`，浏览器直连）；按视距与屏幕误差按需加载四叉树瓦片。**离线/内网部署**：`scripts/fetch-dom.mjs` 把演示所需 4000 张影像/注记瓦片（z2–z4 全球、z5–z9 区域、z10–z17 矿区，约 42 MB）下载到 `deploy/dom/`，由 nginx `/dom/` 本地托管，前端用 `VITE_DOM_BASE=/dom` 构建后完全不再访问外网 |
| 地形高程 | AWS Open Data Terrain Tiles（Terrarium 编码，封顶 z=14） | S3 无 CORS 头且国内单张延迟 1–3 s：浏览器经同源批量代理 `/dem-batch?list=z/x/y,...`（`vite.config.ts` 插件，Node 侧并行拉取后一次返回 base64，绕开浏览器同源 6 连接限制），失败回退单张 `/dem/*` 代理；瓦片按 z9/z10/z14 分级共享并后台预热 |
| 采场 / 矿体 / 钻孔 / 矿卡 / 监测 | 程序化合成 | 仅作演示，不含真实矿山资料 |

> 天地图影像/注记与 AWS Terrarium 数据各有其使用条款，商用/公开部署前请自行确认并遵守数据提供方的许可要求。本仓库不包含任何地图瓦片数据，`.env.local` 与 `deploy/dem/` 均不入库。

加载失败自动降级：影像失败重试 3 次后标 failed（由祖先兜底）；DEM 失败不缓存并抛错重试，最终降级为平面网格而不拖垮影像；根瓦片无限重试保证地球视图始终可用；首屏 `isInitialReady()` 或 30 s 超时隐藏遮罩。

## 运行

> 包管理器统一用 **pnpm**（`pnpm-lock.yaml`；不要混用 npm，否则 pnpm 会把 npm 装的包移到 `node_modules/.ignored`）。项目 `.npmrc` 已把 registry 指向 `registry.npmmirror.com`。

```bash
pnpm install
cp .env.example .env.local   # 填入自己的天地图 key：VITE_TDT_KEY=...
pnpm run dev        # http://127.0.0.1:5173
pnpm run build      # tsc --noEmit && vite build
pnpm run preview    # http://127.0.0.1:4173
node scripts/shot.mjs       # 无头截图冒烟测试（先启动 preview）
node scripts/lod-shot.mjs   # 逐级缩放截图（screenshots/lod/，验证 LOD 过渡）
node scripts/zoom-check.mjs # 真 GPU 连续快速缩放检查（从地球滚回矿区再拉回，逐帧断言 0 空洞，screenshots/zoom/）
node scripts/truck-check.mjs # 真 GPU 矿车贴地检查（六轮轮底高度 vs 渲染地表误差 + 近景截图，screenshots/trucks/）
node scripts/mobile-shot.mjs # 移动端模拟（390×844 @2x 触屏 + 横屏 844×390，screenshots/mobile/）
node scripts/fetch-dem.mjs  # 下载矿区所需 Terrarium DEM 瓦片到 deploy/dem/（部署到服务器用）
node scripts/fetch-dom.mjs  # 下载演示所需天地图影像/注记瓦片到 deploy/dom/（离线/内网部署用）
```

## 部署（静态站点 + nginx 本地 DEM / DOM 瓦片）

`deploy/` 提供一套可直接复用的部署方案：静态站点放在 `/var/www/mine-twin/`，DEM 与 DOM 瓦片下载到本地由 nginx 托管（DEM 缺失时回源 S3 并缓存），前端用 `VITE_DEM_BATCH=0 VITE_DOM_BASE=/dom` 构建后直接请求同源 `/dem/`、`/dom/`，**整个站点不依赖任何外网**（天地图 key 只在下载瓦片时本地用）。部署脚本还会自动配置 **HTTPS**（自签名证书，SAN 为服务器 IP，nginx 直接在 80 端口终止 TLS）——通过 `https://` 访问时站点处于安全上下文，浏览器会开放 WebGPU；如需发给别人直接打开（无证书警告），可用 `deploy/setup-duckdns-https.sh` 或 `deploy/setup-dynv6-https.sh` 配免费子域名 + Let's Encrypt DNS-01 受信任证书。步骤、nginx 配置（`deploy/nginx-mine-twin.conf`、`nginx-mine-twin-locations.inc`；`nginx-mine-twin-stream.conf` 为已废弃的历史分流方案参考）、部署脚本（`deploy/deploy.py`，服务器地址/密码全部走环境变量）与验证脚本（`deploy/verify.mjs`，失败非零退出；`deploy/tunnel.py`、`deploy/ssh.py`）见 [deploy/README.md](deploy/README.md)。

## 目录结构

```
src/
  main.ts / App.vue / style.css
  device.ts                # 终端探测：isCoarsePointer / isMobileLayout / isLowPowerDevice
  store.ts                 # Vue reactive 状态 + engineApi 命令接口 + 移动端抽屉状态
  components/              # TopBar / LeftPanel / RightPanel / AlarmBanner / Legend / BoreholeCard
  engine/
    index.ts               # 渲染器、加载编排、场景装配、视图切换、主循环
    backend.ts             # 渲染后端偏好（?backend=webgl2|webgpu + localStorage，forceWebGL 强制 WebGL2）
    config.ts              # 场地参数（本地 ENU 坐标：X 东 Y 上 Z 南，单位米）
    geo/mercator.ts        # Web Mercator 瓦片数学、锚点、lonLatToDir / lonLatToLocal / tileBounds、天地图 URL
    geo/loader.ts          # 瓦片图片加载（重试 + 20 s 超时）+ 全局并发池（桌面 28 / 移动 12）
    geo/dem.ts             # Terrarium 高程：/dem-batch 批量请求合并 + 缓存（LRU 160）+ prefetchTerrain + 双线性采样 + loadDem
    terrain/siteFeatures.ts # 合成工程：采场 10 级台阶 / 排土场 / 尾矿库 / 选厂整平 / 运输道路整平带 + 顶点色调（applySynthetic / siteTintAt）
    terrain/haulRoute.ts   # 运输路线 TRUCK_ROUTE + 闭环路线采样线（RoadLine）：采场内锥面坡道 / 采场外平滑纵断面 + 多段衔接、queryRoad / roadWeight
    terrain/heightfield.ts # siteRefsFor(dem) 计算合成基准 + buildTerrain / sampleHeight（场地高程场，供钻孔/监测落位）
    geology/gradeField.ts  # 合成矿体透镜体 → 96×64×96 3D 纹理（品位/矿层掩码）
    geology/volume.ts      # TSL 光线步进体渲染 + 剖切面
    geology/boreholes.ts   # 合成钻孔柱状 + 地层/品位剖面数据（供点击详情卡片）
    analysis/viewshed.ts   # 通视分析 / 监测布点：TSL compute kernel（WebGPU）+ CPU 兜底 + 可视域覆盖层/标记/射线
    scene/tileLayer.ts     # 球面四叉树瓦片金字塔：分裂/剔除/调度/合成纹理与网格/淡入/祖先兜底/LRU
    scene/siteMarker.ts    # 地球视图站点标记（光点 + 光柱 + 脉冲环，随距离缩放）
    scene/sky.ts           # 渐变天穹、雾、半球光、平行光阴影
    scene/facilities.ts    # 精细化选厂建筑群（PlantBuilder 顶点色合并：主厂房/粗碎站/廊道/浓密池/成品库/办公区/变电站/水塔/机修/堆场/路灯/绿化）+ 尾矿库水面
    scene/roads.ts         # 运输道路近景：路面条带贴图面片 + 临空侧安全挡墙 + 示警桩，按渲染地表采样贴合（随 surfaceRev 去抖重采样）
    scene/trucks.ts        # InstancedMesh 矿卡：2D 路线取点 + 六轮地表采样最小二乘平面拟合（贴地/俯仰/侧倾/悬挂/坡度限速）
    scene/monitoring.ts    # 监测点可视化 + 撤离路线
    sim/simulator.ts       # 实时数据模拟器（传感器/事件/告警）
scripts/shot.mjs           # Playwright 无头截图（冒烟）
scripts/lod-shot.mjs       # Playwright 逐级缩放截图（LOD 过渡检查）
scripts/mobile-shot.mjs    # Playwright 移动端模拟（触屏手势 / 抽屉 / 横屏）
scripts/zoom-check.mjs     # Playwright 真 GPU 连续缩放检查（逐帧断言无「无已就绪祖先」的叶子）
scripts/truck-check.mjs    # Playwright 真 GPU 矿车贴地检查（六轮轮底 vs 渲染地表误差）
scripts/browser.mjs        # 截图脚本公共工具（CHROME_PATH / Playwright Chromium / SHOT_URL）
scripts/fetch-dem.mjs      # 下载 Terrarium DEM 瓦片到 deploy/dem/（部署用）
scripts/fetch-dom.mjs      # 下载天地图 img_w/cia_w 瓦片到 deploy/dom/（离线/内网部署用）
deploy/                    # nginx 配置、deploy.py、verify.mjs、tunnel.py、ssh.py、HTTPS 脚本
docs/00-concept.md         # 项目构思、架构、踩坑记录、演示脚本
```

## 球面四叉树瓦片金字塔（核心模块）

> 只想要地球组件的话，已抽成独立仓库 **[three-spherical-globe](https://github.com/lhsheild/three-spherical-globe)**：传入 DOM（影像）与 DEM（高程）瓦片地址模板即可复用，本仓库则是带矿山业务场景的完整示例。

只想要「单球面 + 按需加载」这块的话，下面这些文件就是全部核心，与矿山业务代码基本解耦：

| 文件 | 职责 |
|---|---|
| `src/engine/geo/mercator.ts` | 瓦片数学（lon/lat ↔ tile）、锚点、`lonLatToDir / lonLatToLocal` 球面映射、`tileBounds`、天地图 URL |
| `src/engine/geo/loader.ts` | 图片加载（重试 + 超时）+ 全局并发池 |
| `src/engine/geo/dem.ts` | Terrarium 高程：批量请求合并、缓存、双线性采样 |
| `src/engine/scene/tileLayer.ts` | **金字塔本体**：`TileLayer`（分裂 / 剔除 / 调度 / 祖先兜底 / 淡入 / LRU / `sampleSurfaceHeight` 地面碰撞查询） |

用法（`src/engine/index.ts` 里有完整示例）：

```ts
const layer = new TileLayer(scene, refs, onProgress, { splitPx: 380, maxJobs: 20, maxNodes: 720 });
// 每帧：
layer.setFogFar(env.fog.far);
layer.update(camera, container.clientHeight, dt, time);
```

- 换站点：改 `mercator.ts` 的锚点 `ANCHOR` 即可，瓦片、影像、高程全部自动跟随，不绑定广西。
- 换影像 / 高程源：改 `tdtUrl()` 与 `dem.ts` 的取数地址（`demLevelFor()` 决定各层级共享哪一级 DEM）。
- 不要矿山合成工程：`siteFeatures.ts` 的 `applySynthetic` 只作用于 z≥14 且靠近场地的瓦片，去掉后就是纯影像 + DEM 地形。
- 算法细节与踩坑记录见 [docs/00-concept.md](docs/00-concept.md)（含 37 条踩坑：父节点回退渲染巨块、地平线角剔除、根瓦片常驻与 LRU、DEM 批量代理、矿车贴地、道路贴合与锚点 ENU 基等）。

## 技术要点

- `three@0.187` 的 `WebGPURenderer`（`three/webgpu`）+ TSL（`three/tsl`），全部材质为 NodeMaterial，一套代码跑 WebGPU / WebGL2 双后端。
- 世界坐标系：球心 (0, -6371 km, 0)，锚点（矿区）在原点；锚点处 +X 东、+Y 天顶、-Z 北。瓦片顶点 = `lonLatToDir(lon,lat) * (R + h) + (0,-R,0)`，所有瓦片 mesh 都在世界原点，无位置偏移。
- 瓦片纹理：`CanvasTexture` 256²，`ctx.drawImage(img)` 后叠注记（z16 裁切 z15 祖先 2× 放大、alpha 0.8；z17 不带注记）；`colorSpace = SRGB`、`anisotropy = 4`、ClampToEdge。
- 材质：`MeshStandardNodeMaterial({ vertexColors, roughness 0.95, map, transparent: true, depthWrite: false })`，`opacityNode = alpha × modeAlphaNode`（实景 1 / 透视 0.26），`renderOrder = 4 + z`；叠加物 renderOrder：矿体 30 / 剖切面 31 / 边 32 / 监测环 40 / 撤离路线 42 / 脉冲 44 / 站点标记 60。
- 体渲染：`Data3DTexture` + `Fn(() => { Loop(72, ...) })` 光线步进；`assign/addAssign` 必须在 `Fn` 内（TSL 要求有 stack）。
- 透视模式：地形 `transparent + depthWrite=false + renderOrder=4+z`，体渲染 `renderOrder=30`；不透明地物（建筑/矿卡/钻孔）先写深度，透明地形仍能正确遮挡它们。
- 通视分析 / 监测布点（`analysis/viewshed.ts`）：分析网格 257×257（≈22 m 格距，覆盖整个场地），高度存 `instancedArray` 存储缓冲；TSL compute kernel `Fn(() => {...})().compute(N*N)` 每个格子一个 invocation——从观察点（眼高 2 m）到目标格做视线步进（步长 0.8 格），步进点用双线性采样地形高程与视线高度比较（容差 0.6 m），被挡即 `Break()` 写 0；结果用 `renderer.computeAsync()` 计算、`renderer.getArrayBufferAsync()` 读回，与 CPU 兜底（同一套采样逻辑）逐格结果一致（实测 5381 vs 5385 格，差异仅边界舍入）。WebGL2 后端自动走 CPU 路径（`setForceCPU` 可强制）；布点用同一 kernel 跑 24 个候选观测站，贪心最大覆盖选监测点。可视域覆盖层为 257×257 顶点网格 + `DataTexture`（RGBA，绿=可视/红=遮挡），`renderOrder=26` 叠在瓦片之上。
- 钻孔拾取：钻孔柱只有 3 m 宽，远景精确射线拾取几乎点不中，改为**屏幕空间拾取**——把 42 个孔口投影到屏幕，点击/轻触落在 18 px（随屏宽 14–26 px）内选最近钻孔；`pointerdown/up` 位移 ≤ 6 px 且 ≤ 500 ms 才算点击（不干扰 OrbitControls 拖动）。详情数据（地层厚度/品位剖面）在 `boreholes.ts` 用独立随机种子生成，不改变原柱状布局。
- 矿卡贴地/碰撞：`TileLayer.sampleSurfaceHeight(x, z)` 沿当前渲染集找到覆盖该点的实际渲染瓦片，按与 GPU 完全相同的网格分段 + 三角剖分（对角线 b–c）取高度；矿卡每帧在六个车轮接地点采样后做最小二乘平面拟合 `y = a + b·前向 + c·右向`（俯仰 `-atan b`、侧倾 `atan c`），高度/姿态做 45 ms 低通（等效悬挂），上坡减速下坡略快。路线只定义 XZ，高度完全由地表决定。
- 道路贴合：`scene/roads.ts` 的路面条带（1800 行 × 7 站）、挡墙、示警桩都以 `sampleSurfaceHeight` 为唯一高程来源（`road.hs` 仅作瓦片未就绪兜底），`TileLayer.surfaceRev`（渲染集签名变化计数）驱动 140 ms 去抖重采样，因此 LOD 切换、淡入、淘汰后路面仍逐顶点贴合渲染地表。
- 锚点 ENU 基：`lonLatToDir` 显式用锚点的东 / 天顶 / 北三个基向量投影（`world = east·x + up·y − north·z`），**不能**用「把锚点向量最小旋转到 +Y」——后者会引入随锚点经度变化的额外偏航（本项目锚点约 162°），使球面瓦片地形相对本地坐标整体错位；`M_PER_DEG_LAT` 取球面大圆值 `R·π/180`，与瓦片切向尺度严格一致（避免场地边缘 1.5 m 错位）。
- 无头验证环境：SwiftShader 下没有 WebGPU 适配器（走 WebGL2 回退、帧率低）；加 `--enable-gpu --ignore-gpu-blocklist` 可让无头 Chromium 用上本机真实 GPU 与 WebGPU（`zoom-check.mjs` 即如此，160 fps）。真实浏览器（Chrome/Edge 113+）下自动使用 WebGPU。
- 移动端：`device.ts` 用 `(pointer: coarse)` / `(max-width: 900px)` 判断低性能档与移动布局；`loader.setImageConcurrency()` 与 `TileLayerOptions{splitPx,maxJobs,maxNodes}` 可在运行时降档；`scripts/mobile-shot.mjs` 用 Playwright 设备模拟 + CDP `Input.dispatchTouchEvent` 验证单指旋转与双指捏合。

## 待做

- 通视分析支持多观察点叠加 / 导出可视域栅格

## 许可

代码以 [MIT License](LICENSE) 开源。地图影像（天地图）、高程（AWS Open Data Terrain Tiles）与 Three.js 等第三方资源遵循各自许可；本仓库不包含任何瓦片数据与真实矿山资料。
