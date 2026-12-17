# MineTwin · 透明矿山数字孪生 —— 项目构思与实现记录

> 个人作品级 demo。场景：桂西堆积型铝土矿露天矿（合成数据，不涉密）。
> 技术栈：Vue 3 + TypeScript + Vite + Three.js r187（`three/webgpu` WebGPURenderer + TSL）。
> 2026-12-15 更新：已由 CesiumJS 方案切换为 Three.js 单引擎方案并完成第一版可运行实现；随后接入天地图影像 + Terrarium 高程 + 地球视图，并经过 5 轮迭代：4 级平面 LOD → **球面四叉树瓦片金字塔（类 Cesium，按视距/屏幕误差按需加载）** → **移动浏览器兼容（触屏手势 + 响应式抽屉 HUD + 低性能档）**。

## 1. 为什么从 CesiumJS 改成 Three.js

- **CesiumJS 没有官方 WebGPU 后端**（截至 1.148.1 / 2026-12，主线仍是 WebGL2；GitHub issue #4989 未实现；官方论坛 2026-10 回复「現時点では対応していません」）。想用 WebGPU 只能双引擎叠加，相机同步、跨上下文深度不共享、float32 抖动三个坑全都要自己填。
- **Three.js 官方已支持 WebGPU**：r187（2026-10-30）核心渲染器 `WebGPURenderer`，`three/webgpu` 入口，TSL 着色语言，支持 compute / 3D 纹理 / 存储缓冲区，并自带 WebGL2 回退后端（`GLSLNodeBuilder`）。
- **项目是单一矿区（2.4 km × 2.4 km）**，不需要全球椭球、3D Tiles 流式调度。用本地 ENU 坐标系（X 东、Y 上、Z 南，1 单位 = 1 米，原点 = 采场中心）就够，双引擎的三个坑直接消失。
- 代价：地形、影像、瓦片调度要自己做。**已接入真实地理数据**：站点定在广西平果市附近（107.62°E, 23.36°N），锚点取 z=15 中心瓦片中心；**所有影像与地形都贴在同一个半径 6371 km 的球面上**，由球面四叉树按视距/屏幕误差按需加载天地图 `img_w`/`cia_w`（z2–z17）与 Terrarium 高程（封顶 z14），z≥14 的场地瓦片叠加合成采场/排土场/尾矿库/选厂；「地球」视图就是同一球体拉到 24000 km，不再是单独的模型或贴片。采场/矿体/监测仍为合成数据。

## 2. 三个核心模块与当前进度

| 模块 | 内容 | 状态 |
|---|---|---|
| M1 透明地质体 | 合成钻孔/品位场 → 3D 纹理 → TSL 光线步进体渲染；任意剖切面；透视模式（地表半透明） | ✅ 已完成 |
| M2 矿区数字孪生 | 真实影像/高程地形（广西平果）+ 合成采场/选厂/尾矿库；单球面四叉树瓦片金字塔（类 Cesium 按需加载）；地球视图；20 辆矿卡实时运行；9 个监测点；阈值告警 + 撤离路线 + 事件流 | ✅ 已完成 |
| M3 GPU 通视分析 / 监测布点 | WebGPU compute 计算候选点可视覆盖率，贪心选点 | ⏳ 待做（注意：WebGL2 回退后端无 compute，需 CPU 兜底） |

### M1 实现要点（`src/engine/geology/`）
- `gradeField.ts`：3 个 NE 向似层状矿体透镜体 + 分形噪声 → 96×64×96 RGBA8 3D 纹理（R=Al₂O₃ 品位 35–70%，G=矿层掩码，B=噪声），同时算出资源量/平均品位/最高品位。
- `volume.ts`：包围盒 BackSide 绘制，片元内 `Fn()` 里做 AABB 求交 + 72 步光线步进 + 前向合成（`acc.addAssign`）；`step(cutX, p.x)` 实现剖切；`Data3DTexture` 线性过滤。
- `boreholes.ts`：42 个合成钻孔，4 段地层柱（覆盖层/黏土岩/铝土矿层/灰岩）。

### M2 实现要点（`src/engine/`）
- `scene/tileLayer.ts`（核心）：**球面四叉树瓦片金字塔**。根 z=2 共 16 张；`edgePx = edge / max(1, d - radius*0.25) * focal`，`edgePx > SPLIT_PX(380)` 且 `z < MAX_TILE_Z(17)` 分裂四子；每帧视锥 + 地平线角 + 雾距三重剔除；祖先优先调度、陈旧队列清理、`MAX_JOBS=8`、全局图片并发 16；瓦片 = 256² canvas 合成 img+注记 + 256² 球面网格（`seg` 随 z 8→40，顶点按 Terrarium 双线性采样 + z≥14 场地叠加 `applySynthetic`/`siteTintAt`）；叶子就绪 0.22 s 淡入、未就绪由最近 ready 祖先兜底；`MAX_NODES=420` LRU 淘汰。
- `geo/dem.ts`：`getTerrainTile(z,x,y)` 按瓦片缓存 256² Float32 高程（`TERRAIN_MAX_Z=14`，LRU 96），失败不缓存并抛错；`loadDem` 只用于启动时算场地基准与矿卡/钻孔贴地的 `heightfield`。
- `terrain/siteFeatures.ts`：`applySynthetic(x,z,h0,refs)` 挖采场椭圆 10 级台阶、排土场隆起、尾矿库洼地、选厂整平；`siteTintAt` 乘性色调；`SiteRefs{pitTop,pitFloor,waterLevel,plantBase}` 由 z14 场地 DEM 推导。
- `scene/trucks.ts`：坑底螺旋上行 → 东帮运输道 → 选厂环线 → 北侧回程 → 西帮下行的闭合 CatmullRom 曲线，`InstancedMesh` 20 辆矿卡，贴地 + 俯仰对齐。
- `scene/monitoring.ts` + `sim/simulator.ts`：边坡 GNSS×6 / 尾矿库水位 / 粉尘 / 噪声，状态机 ok→warn→danger，告警时红圈脉冲 + 撤离路线 Tube + 移动光点；内置模拟器每 18 s 生成业务事件。
- `components/*.vue`：顶部栏（后端标识/帧率/时钟）、左侧（模式/剖切/图层/应急演练/资源量）、右侧（监测指标/事件流）、告警横幅、图例。

## 3. 技术架构

```
┌─────────────── Vue 3 UI 层（components/*.vue + store.ts）───────────────┐
│  TopBar · LeftPanel(模式/剖切/图层/演练) · RightPanel(指标/事件) · 告警横幅 │
└───────────────────────────────┬─────────────────────────────────────────┘
                                │ reactive store（单向数据 + engineApi 命令）
┌───────────────────────────────▼─────────────────────────────────────────┐
│                Three.js 引擎层（src/engine/，WebGPURenderer）             │
│  地形/采场/设施   矿卡实例化   监测点/撤离路线   实时模拟器   TSL 体渲染     │
│  MeshStandardNodeMaterial · InstancedMesh · Data3DTexture · Fn/Loop      │
└───────────────────────────────┬─────────────────────────────────────────┘
                                │ 自动选择后端
                    WebGPU (WGSL)  ⇄  回退 WebGL2 (GLSL)
```

- 渲染器：`new WebGPURenderer({ antialias: true })`，`await renderer.init()`；无 WebGPU 时自动降级到 WebGL2，顶栏徽标实时显示当前后端。
- 全部材质用 NodeMaterial + TSL，同一套着色代码在 WebGPU / WebGL2 两个后端都能跑（体渲染已验证在 WebGL2 后端正常）。
- 状态流：引擎每帧更新，节流 5 Hz 写入 Vue `reactive` store；UI 通过 `engineApi` 发命令（切视图、触发演练）。Vue 不参与渲染循环。

## 4. 踩过的坑

1. **TSL `assign` 必须在 `Fn()` 内**：直接在顶层 `Loop` 里 `acc.addAssign(...)` 会报 `No stack defined for assign operation`，累加结果全 0、体渲染不可见。把整个光线步进包进 `Fn(() => { ... return acc })()` 后正常。这是调试体渲染花时间最多的一处。
2. **3D 纹理通道布局**：把矿层掩码放 G 通道、品位放 R 通道，着色器里 `smoothstep` 出矿体边界，比单通道阈值更可控。
3. **透视模式与绘制顺序**：透明地形 `depthWrite=false`、`renderOrder=2`，体渲染 `renderOrder=6`，保证先地表后矿体；不透明对象（矿卡/建筑/钻孔）先写深度，仍能正确遮挡体渲染。
4. **帧率统计不能用钳制后的 dt**：最初用 `min(0.05, dt)` 累加，低帧率下 FPS 被算成固定 20、模拟时钟变慢；改为原始帧间隔后恢复真实。
5. **无头环境没有 WebGPU 适配器**：Playwright Chromium 默认走 WebGL2 回退，正好顺带验证了降级路径。
6. **天地图 key 分类型**：天地图控制台的浏览器端 key 与服务器端 key 权限不同，拿服务器端 key 在浏览器直连会返回 `{"code":301012,"msg":"权限类型错误"}`；申请浏览器端 key 填到 `.env.local` 的 `VITE_TDT_KEY` 即可。天地图响应带 `Access-Control-Allow-Origin: *`，浏览器可直接 `<img crossOrigin>` 加载。
7. **Terrarium 高程瓦片 S3 没有 CORS 头**：浏览器 `fetch` / `getImageData` 会被拦，必须在 `vite.config.ts` 给 `server.proxy` 和 `preview.proxy` 都配 `/dem` → `/terrarium` 同源代理。
8. **地球视图锚点朝向**：球心放 (0,-R,0) 后，球面 +Y 默认是北极，站点标记会落在北冰洋。必须用四元数 `setFromUnitVectors(p0(lon,lat), +Y)` 把锚点方向转到球顶；球面 UV 的 v 要从「纬度线性」重映射成墨卡托，才能直接贴墨卡托拼接底图。
9. **矿体包围盒随真实地形漂移**：真实地形高程不再是常量 140 m，采场顶面取中心自然高程，矿体 3D 纹理的 Y 范围、透镜体高程、水位都改成由 `pitTop / pitFloor / waterLevel` 动态推导。
10. **「顺滑全景细节切换」为什么不能只做多级贴图**：最初把 4 级影像直接当 4 个平面叠在同一高度，结果粗层（z=9 的 DEM 比场地层高几十米）在透视上盖住了细层上的建筑和矿卡——透明层虽然不写深度，但绘制顺序在后的细层如果深度测试失败就画不出来。解决：粗层在细层「完全不透明的核心矩形」内用 TSL 把 alpha 置 0（`smoothstep` 软边挖空），核心区之外保留作远景垫底，既消除遮挡又不用在近景丢弃远景。
11. **透明地形与不透明地物的遮挡**：地形全改为 `transparent + depthWrite=false` 后，不透明地物（建筑/矿卡/钻孔）在透明通道之前绘制并写入深度，地形在后按深度测试混合，前景山脊仍能正确遮挡后方建筑，后方地形不会盖住前方建筑。
12. **跨级「发光孤岛」**：地球底图是 z=3（约 19.6 km/像素）且最初用不受光的 `MeshBasicNodeMaterial`，L1 区域层（z=9）淡入时亮度和清晰度双双跳变，像一块浮在模糊地球上的发光贴片。两步修正：① 地球改用与地形相同的受光材质（同一太阳/半球光 + ACES）；② 在球面上加一张 z=6（约 1440 km）的华南贴片，径向羽化融入全球底图，先把华南一带提清晰，再由 L1 平滑覆盖；同时 L1 由 z=10（180 km）扩大到 z=9（360 km），淡入区间内就能铺满视口。
13. **近景标记尺寸**：地球上的站点光柱（520 km 高）是为 26000 km 视距设计的，缩放到 600 km 时会变成占满屏幕的橙色巨球。标记改为随相机距离缩放（`setMarkerScale`），并在 1.2M–9.2M 之间缩到 0 淡出。
14. **无头截图里「飞行动画没走完」**：`dt` 被钳制在 0.1 s，SwiftShader 下只有 2–4 fps，2.8 s 的飞行在 3 s 真实时间里只推进了 ~0.7 s。截图脚本改为 `waitForFunction` 等相机距离到位再截，而不是固定 `waitForTimeout`。
15. **动态近/远裁剪面**：连续缩放跨越 90 m ~ 26000 km，固定 `near/far` 要么近景精度不够、要么远景把地球裁掉。每帧按 `near = max(0.5, d×0.0015)`、`far = near×40000` 更新，near/far 比恒定，深度精度在所有缩放级别一致。
16. **为什么最终抛弃「4 级平面 LOD patch + 球面贴片」**：4 级贴图块各自有独立 DEM、独立边界，层级之间必须靠距离阈值淡入淡出 + 羽化 + 核心挖空来「藏接缝」；斜视时粗层高出几十米会盖住细层，地球上的 z=6 贴片与 z=3 底图之间又是一处亮度/清晰度断层。用户要的是「所有数据在一个球上，按视距 + 金字塔按需加载」——于是彻底重写为 `tileLayer.ts` 的球面四叉树：**没有层级切换逻辑，只有分裂/合并**，所有瓦片共享同一球面、同一高程来源、同一套材质，接缝问题从根上消失。
17. **「子瓦片全被剔除 → 把父节点当叶子渲染」导致近景出现 z=5 巨块**：最初 `visit()` 在 4 个子节点全部被视锥剔除时 `return false` 退回把父节点 push 进 leaves；相机贴近地面斜视时，子瓦片因包围球测试失败被剔光，父级 z=5（几十公里宽）瓦片被当叶子渲染，浮在近景上方形成黑色条带/尖刺。修复：分裂后无论子节点是否可见都 `return true`（父节点绝不作为叶子渲染），配合更准的地平线剔除，近景 leaves 稳定在 z=13–17。
18. **地球边缘缺口的根因是「朝向点积」剔除**：瓦片包围球半径远大于瓦片本身（`radius = |corner-center|*1.06 + 700`），用 `dot(dir, toCam) > 0` 判定会把地平线附近的根瓦片误剔。改用球面可见球冠判定：`limbCos = R/D`，`cosC < limbCos*cos(angRad) - limbSin*sin(angRad)` 才剔除（`angRad = min(1.45, radius/R)`，`D = 相机到地心距离`），地球视图 10 张可见根瓦片全部保留、球体完整。
19. **天地图注记 z16/z17 是空图**：`cia_w` 在 z16/z17 返回 200 但只有 213 字节（空白 PNG），直接请求会得到「近景没有地名」。改为注记封顶 z15，z16 从 z15 祖先裁切 2× 放大（alpha 0.8）；z17 若继续放大 4× 会出现占屏的模糊大字，直接不带注记（影像本身 z17 仍可用，约 13 KB/张）。
20. **Terrarium 高程封顶 z14 + 共享缓存**：z15–z17 瓦片共用 z14 祖先的高程网格（`tz = min(z, 14)`，`tx = x >> (z-tz)`），`getTerrainTile` 按 z14 瓦片缓存（LRU 96），避免重复请求与内存爆炸；代价是 z>14 的细节地形靠 `applySynthetic` 的合成工程补足。
21. **DEM 加载失败不能缓存 0 高程**：最初失败时把 0 写进缓存，导致整片区域变成海平面且永不重试。改为失败即删缓存条目并抛错，由瓦片任务统一重试（根瓦片无限重试，其余 3 次后标 failed）。
22. **请求队列的陈旧项与 LRU（2026-12-15 二次重构）**：最初的 LRU 只按「不在 renderSet 里」淘汰，导致根瓦片与各级祖先在缩放到近景后被销毁；从地球缩回来时它们要重新走慢请求，于是中间层级出现「天空色圆环（天空穹顶 `(197,208,218)` 露出）+ 雾色空洞（全雾化远瓦片 `(142,174,196)`）」——像素级对上了 ACES 色调映射后的天空地平线色与雾色，才确认根因。重构后：① 根瓦片常驻（最高优先级、永不淘汰、无限重试）；② 祖先链优先于叶子加载（`PRIO_ANCESTOR = 1e6`）；③ LRU 只淘汰「不在渲染集且不是任何叶子祖先」的 ready 瓦片；④ 队列按时间（0.6 s）而不是帧数判陈旧（160 fps 下 8 帧只有 50 ms）；⑤ `ready` 瓦片上限 720（移动 420），空闲节点 2.5 s 回收。
23. **首屏加载进度不能按固定数量估算**：瓦片数量随视距动态变化，改用 `layer.progress()`（已就绪叶子 / 需要叶子）映射到 95%，`isInitialReady() || elapsed > 30 s` 时隐藏遮罩；无头 SwiftShader 下首屏约 30 s，真实 GPU 约 1–2 s。
24. **移动端不是「加个 viewport 就行」**：桌面 HUD 是左右各 300 px 的悬浮面板，在 390 px 竖屏上会盖住整个画面。改为 `device.ts` 探测 + `≤900px` 响应式：顶栏压成两行（视图按钮独立一行横向滑动），左右面板变底部抽屉（`transform: translateY(105%)` + `visibility` 过渡，`z-index` 高于底部工具条，抽屉打开时隐藏工具条避免半透明穿透），`100dvh` + `env(safe-area-inset-*)` 适配移动浏览器地址栏与刘海，`touch-action: none` 交给 OrbitControls，`:hover` 全部包进 `@media (hover: hover)` 防止触屏粘滞 hover。
25. **竖屏视野过窄**：`PerspectiveCamera` 的 fov 是垂直的，46° 在 19.5:9 竖屏上水平视场只剩约 22°，画面像望远镜。改为按目标水平视场（约 62°）反推垂直 FOV（上限 78°）；同时地球视图按 `tan(23°)/tan(fov/2)` 拉近相机（竖屏约 12 500 km），球体在窄屏上依然饱满；注意拉近后 `GLOBE_POS.length()` 与脚本里「距离 > 2e7」的判定要同步改。
26. **移动端性能档**：`(pointer: coarse) || (max-width: 900px)` 时像素比封顶 1.5（桌面 1.75）、关闭实时阴影、瓦片 `splitPx 380→320`（少分裂一级）、`maxJobs 20→8`、`maxNodes 720→420`、图片并发 28→12、捏合缩放速度 ×1.35；`loader.setImageConcurrency()` 与 `TileLayerOptions` 都是运行时参数，方便后续接「画质切换」。
27. **触屏验证**：Playwright `newContext({ isMobile: true, hasTouch: true, deviceScaleFactor: 2 })` 模拟手机，再用 CDP `Input.dispatchTouchEvent` 发单指拖动 / 双指捏合，断言相机位移与距离变化（本次实测：单指旋转位移 763 m、捏合 1747 m → 254 m），比只看截图可靠。
28. **中间层级卡顿的真因是 DEM 代理吞吐**：实测国内直连 S3 单张 Terrarium 瓦片 2–3 s，经 Vite 代理再 +1.2 s；浏览器对同一源只有 6 条 HTTP/1.1 连接，而每个瓦片任务都要 img + 注记 + DEM 三件套，于是真机 160 fps 下队列仍积压 40–75 个、排空要几十秒（`MAX_JOBS=8`）。两步修复：① **高程分级共享**：z≤10 不要 DEM（球面）、z11–12 共用 z9、z13 用 z10、z≥14 用 z14，启动后后台预热 z9/z10 共 50 张（±144 km / ±72 km）；② **`/dem-batch` 批量代理**（`vite.config.ts` 插件）：同一帧内 24 ms 窗口里的 DEM 需求合并成一次请求，Node 侧并行拉取 S3 后一次性返回 base64，绕开浏览器同源连接数限制；失败回退单张 `/dem`。同时图片并发 16→28、`MAX_JOBS` 8→20、天地图子域 t0–t3 扩到 t0–t7、`loadImage` 加 20 s 超时。改造后真机（无头 Chromium + `--enable-gpu`，WebGPU 160 fps）连续从地球滚回矿区，每级停 0.3 s 内 `pending=0`、`rendered == leaves`；SwiftShader 下首屏 31 s→11.6 s。
29. **无头环境也能跑真 GPU/WebGPU**：Playwright 默认启动的无头 Chromium 没有 WebGPU 适配器（走 SwiftShader/WebGL2，3–8 fps，加载慢，问题被掩盖）；加 `--enable-gpu --ignore-gpu-blocklist` 后拿到本机 AMD RX 7900 XT 的真实 WebGPU 后端（160 fps），与用户浏览器环境一致，才能稳定复现「快速缩放时中间层级空洞」。`scripts/zoom-check.mjs` 即基于此，逐帧断言「每个未就绪叶子都有已就绪祖先」，实测连续快速放大 + 拉回 0 空洞。
30. **矿车「飘着动」的两层原因**：① 矿卡路线用 `sampleHeight(terrain)`（448² 场地高程场，12.5 m 网格）取控制点高度，再由 CatmullRom 在控制点之间平滑插值——控制点间隔几十到几百米，y 直接切过山脊/坑壁；而且渲染地表是球面瓦片网格（z14 顶点间距 80 m、z15 28 m），与细高程场不是同一个面，台阶处可差 ±10 m。② 合成采场是 10 级 12 m 硬台阶，7 m 轴距的刚体矿卡跨在台阶棱上必然翘起/悬空。修复三件事：**(a) 地形碰撞**——`TileLayer.sampleSurfaceHeight(x,z)` 沿渲染集定位实际渲染瓦片，用与 GPU 完全相同的网格分段与三角剖分（对角线 b–c）求高度（节点建网时缓存 `seg/grid/tz/tx/ty`，`vertexHeight` 复现 DEM 双线性 + `applySynthetic`）；**(b) 真实盘山运输道路**——`terrain/haulRoute.ts` 把矿卡路线（与 `trucks.ts` 共用 `TRUCK_ROUTE`）在采场内的段落挖成连续坡道：路面高程取光滑锥面 `pitFloor + (pitTop-pitFloor)·rf`，半宽 5.5 m 内全路面、13 m 处过渡回台阶，同时给路面加亮色调；路线不再跨 12 m 台阶，而是沿坡道连续下行（约 8–10% 坡度）；**(c) 刚体姿态**——矿卡每帧在六个轮底接地点采样渲染地表，最小二乘拟合平面 `y=a+b·f+c·r` 得到高度/俯仰/侧倾，45 ms 低通当悬挂（防 LOD 切换跳变），坡度做重力限速（上坡减速、下坡略快），轮底位于模型 y=0 直接落在地面上。实测（`scripts/truck-check.mjs`，真 GPU）：坑内六轮轮底与渲染地表最大误差 0.09–0.5 m（平均 4–9 cm，之前 3–10 m），且只在 LOD 切换瞬间出现；同时把近景瓦片加密（z15 28→40、z16 32→60、z17 40→80 段，顶点间距 z17 ≈ 3.5 m）让 12 m 台阶和 11 m 宽道路在近景被真正解析出来。

31. **钻孔点不中 → 屏幕空间拾取**：钻孔柱半径只有 1.6 m，从全景/采场视角看只有 1–3 px 宽，用 Raycaster 精确射线拾取几乎点不中。改为把 42 个孔口世界坐标投影到屏幕，点击/轻触落在阈值内（`max(14, min(26, width/70))` px）选最近的一个；`pointerdown`→`pointerup` 位移 ≤ 6 px 且 ≤ 500 ms 才算点击，避免和 OrbitControls 拖动冲突；选中后显示孔口高亮环并弹出 `BoreholeCard`（地层柱 + 品位曲线 SVG + 定位飞行）。详情数据（各层厚度、沿孔深品位采样）在 `boreholes.ts` 用独立随机种子生成并做均值校正，不改变原有 42 孔布局。
32. **内网演示影像加载不出来 → DOM 瓦片也本地化**：DEM 早已本地托管，但影像/注记仍由浏览器直连天地图，内网/无外网时整个场景只剩 DEM 地形。新增 `VITE_DOM_BASE`（如 `/dom`）构建开关：`tdtUrl()` 改为请求同源 `/dom/{layer}/{z}/{x}/{y}.png`；`scripts/fetch-dom.mjs` 下载演示所需的 4000 张天地图瓦片（z2–z4 全球、z5–z9 区域、z10–z17 矿区，注记到 z15，约 42 MB）到 `deploy/dom/`；nginx 增加 `/dom/` 静态路由，`deploy.py` 支持打包上传 `dom.tar.gz`。部署后用 SSH 隧道 + `verify.mjs` 实测：`external: 0`、`img: 0`、首屏 4.7 s，完全离线可用。**坑**：Git Bash 里 `VITE_DOM_BASE=/dom npx vite build` 会被 MSYS 路径转换把 `/dom` 变成 `E:/.../PortableGit/dom` 并写进产物，必须加 `MSYS_NO_PATHCONV=1`。

33. **WebGPU compute 通视分析 / 监测布点**（`analysis/viewshed.ts`）：① 分析网格 257×257（22 m），高度用 `instancedArray(new Float32Array(...), 'float')` 存存储缓冲，结果缓冲同尺寸；kernel 用 `Fn(() => {...})().compute(N*N)`，`instanceIndex` → 格坐标 `ix = id.mod(n) / iz = id.div(n)`（注意 `int(instanceIndex)` 先转 int），`Loop(steps, ({ i }) => {...})` 的动态步数由 `int(dist.div(stepLen).ceil().add(1.0))` 给出（TSL 的 Loop 接受 int 节点作为上界），被遮挡时 `Break()`；循环里对高度缓冲做双线性采样用 `heights.element(idx)`（`.element()` 接受 int 节点）。② 读回：`await renderer.computeAsync(kernel)` → `await renderer.getArrayBufferAsync(resultBuf.value)` → `new Float32Array(ab.slice(0))`；WebGPU 实测单次 9–20 ms，CPU 兜底（JS 同一套步进逻辑）约 20 ms，逐格结果一致（5381 vs 5385）。③ 布点方案：从工程语义出发做成「全站仪观测站 + 通视监测点」——先对采场边缘 24 个候选站逐一算可视域（24 × compute，GPU ≈ 110 ms / CPU ≈ 330 ms），选可通视边坡格子最多的一处作观测站（实测通视 98.8%），再在「与观测站通视的边坡格子」中贪心选 6 个监测点（单点有效监测半径 150 m、最小间距 100 m，覆盖 95%）；早先只用 24 个边缘候选点做「坑口看采场」贪心时，光滑碗状采场 2 个点就能 100% 覆盖，没有区分度，所以改成观测站 + 半径约束。④ 覆盖层：257×257 顶点网格（高度取分析网格 + 1.5 m）+ `DataTexture` RGBA（绿 52,212,122,α96；红 226,74,62,α20），`SRGBColorSpace`、`flipY=false`、`renderOrder=26`；因为瓦片材质是 `depthWrite=false` 的透明体，覆盖层只需叠在瓦片之后即可，不受地形起伏 z-fighting 影响。⑤ 交互：通视模式下点击地表用 `TileLayer.pickTerrain(raycaster)` 拾取当前渲染瓦片网格（先包围球过滤再 `intersectObject`）；第一次点击设观察点并算可视域，之后点击设目标点算点到点通视（细网格 6 m 步进 + 0.6 m 容差）。

34. **更精细的采场道路**（`terrain/haulRoute.ts` + `scene/roads.ts`）：① **路线纵断面**——闭环路线采样 N=1800（弧长间距 ≈2.6 m），采场内路面高程取光滑锥面 `pitFloor + (pitTop−pitFloor)·rf`（沿螺旋连续下坡，不在 12 m 台阶之间跳变）；采场外取无道路地面 `groundAt` 沿路线 ±85 m 三角加权平滑，再对**每一段**连续采场外路段与采场边缘做 180 m 平滑衔接（北侧回程贴着采场北帮椭圆边界多次进出，只处理第一段会让其余段与坑内高程突变，出现 135% 的假坡度）；② **整平带**——`applySynthetic` 把路线 15 m 半宽内整平为设计高程、26 m 内 `roadWeight` 过渡回台阶/自然地形，`siteTintAt` 同步提亮远景路网；③ **路面面片**——`buildRibbon` 沿中心线铺 7 站横断面（路肩外缘 −0.6 m 埋入地表、路拱 0.5 m），Canvas 贴图带轮迹/标线/路肩碎石，`polygonOffset` 避免与地形 z-fighting；④ **安全设施**——`findBermRuns` 在平台外缘 ±14 m 比较 `groundAt` 高差 + 窗口 ±10 多数投票判定下坡侧，生成梯形挡墙（两端 5 采样渐收）与每 ~32 m 的 InstancedMesh 示警桩。
35. **路面「悬空 / 被地形穿插」的两层根因**：① **贴合**——路面面片原本按解析平面（`road.hs` + 固定横断面）生成，而粗 LOD 渲染瓦片是按粗网格三角剖分的面，道路边缘与解析面可差 2.9 m，于是出现锯齿边缘与局部「悬空补丁」。改为每个顶点（路面 1800×7 + 挡墙 + 桩）都按 `TileLayer.sampleSurfaceHeight(x,z)` 采样**当前实际渲染瓦片网格** + 横断面抬升量生成，`TileLayer` 新增 `surfaceRev`（渲染集签名变化计数），`roads.update()` 检测到变化后去抖 140 ms 整体重采样（含重算法线/包围球），矿卡再叠加 `ROAD_LIFT = 0.5` 落在路面上；② **浮点精度**——`vertexHeight` 复现网格顶点时纬度直接用 float64，而 `buildTile` 把纬度先存进 `Float32Array` 再用；在采场台阶陡坎/道路过渡带，约 1e-7 的纬度差会翻转台阶序号（`floor(t·10)`），复现高度与真实网格相差可达 9.4 m，导致按采样值抬起的路面反而被埋。统一用 `Math.fround` 后复现误差降到 1 cm 量级。
36. **球面瓦片地形相对本地坐标整体错位（162° 偏航）**：`lonLatToDir` 原本用「把锚点方向 `p0` 最小旋转到 +Y」的 Rodrigues 公式。它确实把锚点放到了球顶，但绕 `p0×up` 轴的旋转会带来随锚点经度变化的额外偏航——本项目锚点（107.62°E）处约 162°，于是**整张球面瓦片地形被绕 Y 轴旋转了 162°** 才落到世界里，而建筑/道路/钻孔/合成采场都是用本地 ENU 坐标（X 东、−Z 北）直接摆放的：肉眼远看似乎「都在场地上」，实则瓦片上的 DEM 与合成地形在本地坐标里对不上（路面采样点处网格高度差 5–10 m、建筑底部悬空/埋入）。修复：显式构造锚点 ENU 基（东 / 天顶 / 北），`lonLatToDir` 直接投影 `x = v·east, y = v·up, z = −v·north`；同时把 `M_PER_DEG_LAT` 从 `110540` 改为球面大圆值 `R·π/180`（与瓦片切向尺度严格一致，消除场地边缘约 1.5 m 的线性化误差）。验证：全场地 20+ 采样点「渲染网格射线高度」与 `sampleSurfaceHeight` 一致到厘米级。教训：单球面 + 线性本地 ENU 坐标混用时，必须先断言「本地坐标点 ↔ 瓦片顶点世界坐标」的往返一致性，再谈贴地。

37. **公网 HTTP 访问时切不到 WebGPU**：浏览器只在安全上下文（`https://` 或 `localhost` / `127.0.0.1`）里暴露 `navigator.gpu`。部署在 `http://<公网 IP>:<端口>` 时 `window.isSecureContext === false`、`navigator.gpu === undefined`，`WebGPURenderer` 只能回退 WebGL2——这不是切换逻辑的问题。排查：对比 `isSecureContext` / `'gpu' in navigator` / `requestAdapter()` 即可确认。改进：`engine/backend.ts` 区分 `insecure` / `no-api` / `no-adapter` 三种回退原因，顶栏徽标 tooltip 与点击提示明确说明；`forceWebGL: pref === 'webgl2'` 走 three 官方开关。**解决**：给站点配 HTTPS——云主机往往只映射了一个公网端口到内网 80（如 `:10028 → 80`），于是用 nginx `stream` + `ssl_preread` 在同一 80 端口按首包分流（TLS → 本机 8443 HTTPS server，明文 → 本机 8080 HTTP server），再在服务器生成带 `SAN=IP:<公网IP>` 的自签名证书（`deploy.py` 自动完成，`libnginx-mod-stream` 提供 stream 模块；`map` 必须写在 `stream { }` 块内，放在顶层 include 文件里直接写 `map` 会报 `"map" directive is not allowed here`）。实测公网 `https://<ip>:10028/`：`isSecureContext=true`、`navigator.gpu` 可用、默认 WebGPU（160 fps），且 `http://` 同端口仍正常（回退 WebGL2）。其余办法：Chrome 的 `unsafely-treat-insecure-origin-as-secure` 白名单、SSH 隧道到 `http://127.0.0.1:<端口>`。**受信任证书（无警告、可直接发给别人）**：443 不能映射时 Let's Encrypt 的 HTTP-01/TLS-ALPN-01 都不可用，改为 DNS-01——`deploy/setup-duckdns-https.sh` 用 DuckDNS 免费子域名（A 记录指向公网入口 IP，**不是**服务器出口 IP）+ certbot `--manual` DNS-01 hooks（`&txt=` 写 TXT、`dig` 轮询传播；cleanup 不能用 `clear=true`，那会连 A 记录一起清掉），证书按 SNI 在域名 server block 上生效（IP 直连仍用自签名默认 server），`certbot.timer` 自动续期 + deploy hook reload nginx；链接形如 `https://<sub>.duckdns.org:<公网端口>/`。**排查坑**：本机带 `https_proxy` 时无头 Chrome 会把域名请求交给代理导致超时（`ERR_CONNECTION_CLOSED`），验证脚本要加 `--no-proxy-server`，`curl` 不走系统代理所以看起来「curl 正常但浏览器打不开」。

## 5. 运行方式

```bash
npm install
npm run dev        # 开发：http://127.0.0.1:5173
npm run build      # 类型检查 + 生产构建
npm run preview    # 预览：http://127.0.0.1:4173
node scripts/shot.mjs       # 无头截图冒烟测试（需先启动 preview）
node scripts/lod-shot.mjs   # 逐级缩放截图（screenshots/lod/）
node scripts/zoom-check.mjs # 真 GPU 连续快速缩放空洞检查（screenshots/zoom/）
```

## 6. 演示脚本（3 分钟）

1. 全景 → 点「采场」看台阶采场、矿卡运输、选厂（20 s）
2. 切「透视模式」→ 地表变幽灵壳，地下矿体浮现；拖动剖切滑块看剖面品位（50 s）
3. 切回「实景模式」，点「模拟边坡位移突增」→ 约 4 s 后 GNSS-03 超限 → 红色横幅 + 撤离路线 + 事件流（50 s）
4. 收尾：点「地球」平滑飞出 → 滚轮一路拉回场地，展示单球面四叉树按视距/屏幕误差按需加载（30 s）
5. 架构与踩坑（30 s）

## 7. 下一步（待做）

- 通视分析：支持多观察点叠加 / 导出可视域栅格。
- 视觉：矿卡装载状态与排队、天空/雾再调；建筑贴图细节。
- 交互：点击监测点定位。
- 数据：把合成数据生成器抽成独立脚本，输出可复现的 JSON/二进制，方便替换为真实数据。
- 真实数据接入点：`scene/tileLayer.ts`（换影像/高程源或换 Cesium 风格椭球瓦片方案）、`terrain/siteFeatures.ts`（换真实采场设计面）、`geology/gradeField.ts`（换钻孔插值）、`scene/trucks.ts`（换 GPS 轨迹）、`sim/simulator.ts`（换 WebSocket）。
