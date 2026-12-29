# RhineLabUI 上游 Web 渲染性能优化参考（外部研究记录）

> **状态**：外部资料 · 2026-12-21 抄录
> **性质**：第三方公开仓库（MIT）的性能验证记录，供本仓 UI 优化参考；**非本仓代码**，无任何运行依赖。
> **来源**：`https://github.com/LBEILC/RhineLabUI`，提交 `928aed6c01d8869254fd62e2a0fce872aeca475a`（2026-12-15）
> **版权**：Copyright (c) 2026 LBEILC，MIT。本文件为原文抄录，未改动技术内容。
> **为什么留这份**：本仓 2026-09-20 曾克隆该仓库做首页调研，结论是「当结构范本不当皮肤」。上游在 10-12 月又做了两轮 Web 渲染优化（PR #15 提取、PR #16 合入），其方法论与配色正交，可直接用于本仓白板/事件视图。
> **原克隆已删**：`artifacts/_repos/clone/RhineLabUI` 已于本次清理移除；需要源码时按上述 URL 重新克隆。

## 与本仓 UI 工作的关联（数据来源见下文原文）

| 上游手法 | 实测收益 | 本仓可套用点 |
|---|---|---|
| 按变化上传（比较 Float32 实际值，只传变化区间） | 阵列缓冲上传 −89%（186,624 B/帧 → 约 20,000 B/帧） | 白板/事件视图的 iframe payload 重建 |
| 静止画面复用（输入全同则跳过绘制，仿真仍跑） | 已稳定阵列/详情三维绘制采样期内 0 次 | 看板静止时不必重排 |
| 同帧阴影复用（一次绘制只生成一次阴影，AO/景深复用） | 绘制调用 102→75 次/帧（−26%） | 多次后处理通道共用一次深度 |
| 布局测量缓存（只在文字/布局变化时测量） | 开场 HUD 650 帧：651 次 → 92 次（−86%），CPU 1638ms→363ms（−78%） | 长列表/卡片测量 |
| 共享深度绘制（AO 与景深共用一次深度输出） | 九组扩展对照截图零像素差异 | 任何多通道后处理 |

**上游自己标注的边界**（引用时必须一并说明，不得只取收益数字）：

- 测机为 RTX 5070 Ti Laptop / ANGLE D3D11，**不外推为所有用户的固定提升幅度**
- 快速切档「早先一批接近持平」，最终三轮才降 13.2%
- 网页端「三维入场的一次样本反而较慢」
- 宿主详情页截图有 4 个像素各差 1/255 RGB，**不能称逐字节一致**
- 未在真实 iPhone/Safari 或其它 GPU 验证

---

## 上游原文
# PERFORMANCE.md

# 保持视觉效果的性能优化

基线：`75f7eac83d65dcb70a6177437d7994ce5a0933f2`，来自 `codex/wallpaper-engine`。本轮工作保留在 `codex/visual-preserving-performance`。网页与壁纸使用同一套主场景优化；开场 HUD 使用既有原生实现。

## 完成的修改

1. **同帧阴影复用**：每次实际绘制只在主画面通道生成一次阴影，环境遮蔽与景深通道复用。场景世界矩阵也在模拟结束后统一更新一次。
2. **阵列数据共享与按变化上传**：五种阵列部件共用一个实例矩阵缓冲。比较实际 Float32 数值，只上传变化区间；主题属性独立更新。包围球仅在实例变换或数量变化时重算。相机、轨道及覆盖参数相同则复用候选列表，逐卡裁剪继续执行。
3. **静止画面复用**：模拟、选档、拾取与界面更新继续执行，仅在相机、实例、材质、纹理及后处理输入均相同时跳过三维绘制。比较的是 GPU 浮点输入，不截断弹簧、不增加动画停止阈值。变化中的实例直接绘制，避免在忙碌帧上额外扫描全部材质。纹理更新、画质、窗口尺寸、上下文恢复等变化会使缓存失效。
4. **开场 HUD 布局缓存**：文字或布局变化时测量原始框体；Logo 位移与欢迎画面缩放从原时间轴变换计算。保留字体完成加载、窗口尺寸、布局模式切换等失效条件。
5. **环境遮蔽与景深共享深度绘制**：在法线通道的第二个颜色附件中，同时输出原 BokehPass 的 RGBA 打包深度，保留 HalfFloat 存储与高精度深度公式。景深使用原着色器。AO 分辨率降低或关闭时继续使用原独立景深深度通道；不以低分辨率深度替代完整深度。

模型、材质参数、光照、阴影分辨率、AO 采样、景深强度、抗锯齿、三维渲染比例和动效时间轴未降低。无新增产品开关。

## 测量方法

- 本机 GPU：NVIDIA GeForce RTX 5070 Ti Laptop GPU，ANGLE / D3D11；主基准为 1920×1080、DPR 1、原始画质。
- Edge 中运行实际 ArchiveScene。固定随机种子以保持 SSAO 样本一致，固定 1/60 秒模拟步长，按场景重建实例。核心每场景采样 48 帧。
- 原生 Wallpaper Engine 测试窗使用相同场景和画质，运行于其 CEF（Chrome 146）中。每场景先运行 60 个实际预热帧，再采样 96 帧；三轮顺序为基线→优化、优化→基线、基线→优化。
- 宿主性能基准隔离真实鼠标转发，选档与音乐频段由脚本提供。正常鼠标、触摸、音乐唤醒等另有运行时回归。
- GPU 时间来自 `EXT_disjoint_timer_query_webgl2`，失效或未就绪的查询记为 `null`，不当作零；CPU 时间是主线程模拟和渲染命令提交耗时。二者不能直接相加推算 FPS。
- 原始记录中的 `total` 仅包含 CPU 提交及 `gl.finish()` 调用返回时间，浏览器可异步处理命令，不能把它当作端到端帧耗时。
- 测试未锁显卡频率、功耗与其他桌面进程，因此同时报告绘制工作量和时间波动。此机器不是低配设备，结果不外推为所有用户的固定提升幅度。

## 已确认的工作量减少

| 场景／指标 | 基线 | 优化后 |
| --- | ---: | ---: |
| 普通呼吸／音乐场景绘制调用 | 102 次/帧 | 75 次/帧 |
| 固定 48 帧快速切档样本的绘制调用中位数 | 308 次/帧 | 225 次/帧 |
| 普通阵列缓冲上传 | 186,624 字节/帧，6 次 | 约 20,000 字节/帧，1 次 |
| 已稳定阵列／详情三维绘制 | 每帧重绘 | 采样期间 0 次 |
| 已稳定阵列／详情缓冲上传 | 每帧上传 | 0 字节 |
| 开场 HUD，650 帧布局测量 | 651 次，含预备帧 | 92 次 |

上传减少约 89%；102→75 的绘制调用减少约 26%。连续呼吸、音乐、切档和开场仍完整运行，静止复用仅在输入一致时生效。

## 时间结果与视觉证据

以下为最终三轮原生宿主各轮中位数的中位数（毫秒），每轮 96 个样本：

| 场景 | CPU 基线→优化 | GPU 基线→优化 | 解读 |
| --- | --- | --- | --- |
| 静止归齐阵列 | 2.60→1.20 | 5.22→0 | 复用已有画面；模拟仍运行 |
| 呼吸阵列 | 2.70→2.40 | 5.23→4.57 | GPU 中位耗时降低 12.6% |
| 连续快速换档 | 5.10→4.60 | 7.09→6.15 | 最终三轮降低 13.2%，早先一批接近持平 |
| 已稳定详情 | 2.00→0.80 | 5.43→0 | 复用已有画面；输入会唤醒 |
| 音乐律动 | 2.80→2.60 | 5.22→4.52 | GPU 中位耗时降低 13.3% |

“0”仅指受测三维场景无重复绘制，不代表整张壁纸零 GPU 占用；界面、窗口合成与其他效果仍可能运行。先前交替采样中快速换档的 GPU 中位数为 6.98→7.05 ms，体现了频率和负载波动，因此不承诺所有机器或每次运行都能得到上述百分比。

网页核心结果：`performance/baseline/results.json`、`performance/candidate/results.json`；逐像素对照：`performance/candidate/comparison-baseline.json`。六个场景的定点截图均无像素差异。网页样本中呼吸和音乐的 GPU 时间有所下降，快速切档接近持平，三维入场的一次样本反而较慢；不据此宣称所有场景都提速。

扩展对照覆盖暗色、半分辨率 AO、关闭 AO、关闭景深、SMAA、2560×1080、900×1600，以及另两种音乐律动，九组截图均无像素差异。见 `performance/candidate-extended/comparison-baseline-extended.json`。

开场 HUD 在 1920×1080、2560×1080、900×1600 连续运行各 650 帧。CPU 总耗时分别由约 1638/1990/1920 ms 降至 363/409/408 ms，减少约 78%–79%。连续投影矩阵的最大数值差约 0.00025（浏览器变换序列化精度）；15 张定点截图逐像素相同。见 `performance/hud/results.json` 和 `performance/hud/images.json`。

原生宿主三轮的逐帧记录、每轮中位数和画面校验位于 `performance/host/runs.json`。汇总脚本保留轮间范围，并单独验证每组画面，见 `performance/host/summary.json`。早期采样发现宿主真实鼠标导致悬停抬起、破坏固定输入，已修订测试程序；不把该批结果用于最终比较。

更严格的重复检查发现：宿主详情页的截图有 **4 个像素，各有一个 RGB 通道相差 1/255**，总绝对通道差为 4，其余像素相同。坐标与逐轮结果完整保留在上述汇总中。人工审阅认定这不构成可见画质损失，但不能称作原生宿主所有画面逐字节一致；汇总脚本如实保留不一致的哈希。此前未保存截图的重复采样也保留为 `performance/host/first-repeated-runs.json`。

完整截图在本机 `verification/performance/`；Git 保存代表性对照图、原始数值、比较报告和完整图片哈希清单 `performance/image-manifest.json`，避免把每次中间运行的截图全部加入仓库。

## 运行时回归

- `check-render-updates.mjs`：实际 Float32 更新范围、尚未提交的区间、纹理与对象变化、显式失效，以及长期运行中超过 2²⁴ 的版本计数。
- `check-performance-invalidation.mjs`：稳定画面、改尺寸、配色、选档、延迟纹理、AO/景深通道切换、SMAA、3D 退场反向、音乐恢复、实例容量扩展后的共享缓冲。
- `check-archive-diagonal.mjs`：桌面、手机竖屏与横屏上的投影轨道、自由拖动、转向。结果见 `performance/runtime/diagonal.json`。
- `check-three-release.mjs`：退场反向、实际上下文释放、零三维画布、图片背景、重新创建上下文、减少动态效果、查看器释放与详情恢复。结果见 `performance/runtime/three-release.json`。
- `check-boot-hud.mjs`：五个开场区域、曲面关闭／静态／追踪、减少动态效果、阶段切换、超宽屏。结果见 `performance/runtime/boot-hud.json`。
- 既有覆盖范围、画质迁移、运动规则与内容检查通过；TypeScript、网页生产构建、Wallpaper Engine 构建通过。

当前机器未安装 Playwright WebKit 运行时，本轮没有真实 iPhone/Safari 或其他 GPU 的验证；不能把 Chromium 的手机视口测试称为 iPhone 实机结果。

## 复现与维护

```powershell
# 如 playwright / pngjs 不在项目依赖中，设置为本机安装路径。
$env:PLAYWRIGHT_MODULE = '<playwright 模块目录>'
$env:PNGJS_MODULE = '<pngjs 模块目录>'
node scripts/build-performance.mjs baseline
node scripts/build-performance.mjs candidate
node scripts/check-performance.mjs baseline
node scripts/check-performance.mjs candidate
node scripts/compare-performance.mjs baseline candidate

# 宿主必须已安装，必要时配置 WALLPAPER_EXE。
$env:HOST_ROUNDS = '3'
node scripts/check-performance-host.mjs
node scripts/summarize-performance.mjs

# 另一个终端启动测试服务器后运行缓存与 HUD 回归。
node scripts/serve-performance.mjs release/performance-candidate 5194
node scripts/check-performance-invalidation.mjs
node scripts/check-hud-performance.mjs
node --experimental-strip-types scripts/check-render-updates.mjs
```

基线构建从上述 Git 提交加载原版 `scene.ts`、`archive-visibility.ts`、`hud-projection.ts`，使用同一资源与测试入口；不切换或改写工作区。测试页面不属于正常生产构建入口。

共享深度针对锁定的 Three.js 0.183.2 实现，使用了 SSAOPass 的 `_renderOverride` 扩展点。升级 Three.js 时必须检查该调用约定、深度着色器、附件清除行为，并重跑视觉及回退通道测试。主场景后续增加新的可变材质、光源或着色器输入时，需要一并加入 RenderState 失效条件。

---

# PR15-B.md

# PR15 B web rendering extraction

Source: PacificSauryMan's [PR #15](https://github.com/LBEILC/RhineLabUI/pull/15), head `257e939a43460332c836498529de003eb54dbe26`. Original visuals, models, scenes, motion and original ambient audio: LBEILC / RhineLabUI. See `PR15-ATTRIBUTION.md` for attribution and scope.

Baseline and current remote main checked on 2026-10-05: `129553bce3496f3826ef343b539ca46d25b94852`.

## Scope

- Frame-local waveform memoization; invalidate projected music samples after camera motion.
- Coalesce uncaptured mouse hover picking to the latest sample once per update. Captured dragging and release handling remain immediate; leave/cancel/down clear pending hover.
- Remove unused depth attachments from fullscreen SSAO and blur targets. Keep the original normal/depth target, AO kernel, blur and packed Bokeh sharing.
- Compact visible drawing while retaining the existing pool for independent offscreen shadow casters. Cache shadow state and invalidate both image and shadow caches on WebGL context restoration.
- Skip waveform work only when the authored envelopes are exactly zero or a theme wave is fully settled.

Excluded: C/new AO filtering, DSH integration, installers, desktop quality presets, model/asset changes, benchmark injection, deployment scripts/configuration. Review-only `reference/pr15-ab.*` is untracked and excluded from this extraction.

## Validation

The declared `prebuild` and `build` steps were executed in order using the bundled Node v24.19.0: patch rolling-number, export records, prepare webfonts, `tsc`, Vite production build and PWA build. All succeeded. Vite processed 102 modules; PWA output `c1d411765a799100`, 818 files, 33.8 MiB. The existing large-chunk advisory remains. Generated archive downloads were restored to their pre-build checkout content and are excluded from the commit. No Cloudflare packaging or deployment command was executed.

```powershell
node --experimental-transform-types --test scripts/check-pr15-port.mjs scripts/check-render-updates.mjs scripts/check-motion.mjs scripts/check-theme.mjs scripts/check-archive-visibility.mjs scripts/check-archive-drag.mjs scripts/check-viewport.mjs
```

10 checks passed: conservative frustum bounds and independent shadow buffers (including growth/count changes), exact waveform boundaries and long-running times, theme reversal/new cells, shared AO/Bokeh depth, upload ranges/cache precision, motion, theme, viewport/coverage and drag math.

```powershell
node scripts/check-pr15-rendering.mjs
```

Against the local Vite fixture in headless Edge, 11 browser checks passed with zero page errors: queued/latest hover, leave/cancel clearing, texture-only shadow reuse, actual WebGL loss/restoration with shadow regeneration, resumed reuse, shared detail depth, exclusion/restoration of shadow-only geometry, AO target depth attachments and shadow mesh disposal. The script only validates behavior and does not call the performance sampling API. Set `PLAYWRIGHT_MODULE` when using a bundled Playwright installation and `REVIEW_URL` for a non-default local server URL.

`git diff --check` passed. Production output contains neither PR15 review pages nor the reference performance fixture.

## Existing performance and image evidence

No benchmark was rerun for this production cleanup. On RTX 5070 Ti Laptop / ANGLE D3D11, 1920x1080 / DPR 1, original quality (32 AO, full-resolution AO, 2048 shadows, DOF 100), existing valid three-round measurements used 3s warm-up plus approximately 10s sampling per round. Aggregate RAF FPS = total sample frames / total measured seconds:

| Scene | A frames / seconds | B frames / seconds | A FPS | B FPS |
|---|---:|---:|---:|---:|
| idle/light | 4538 / 30.0010 | 4733 / 30.0012 | 151.26 | 157.76 |
| navigate/light | 4446 / 30.0008 | 4408 / 30.0064 | 148.20 | 146.90 |

Idle showed a modest improvement, while navigation showed no stable benefit. Median frame interval was about 5.6ms. The invalid occluded initial run was excluded. All six fixed A/B scene PNGs were byte-identical, including the corrected nonblank clear glass detail capture. This is evidence for those snapshots, not all animation times or devices. The context-restoration fix does not change normal scene rendering and was validated separately above.

## Deployment boundary

The initial extraction was prepared with `[CF-Pages-Skip]` and no deployment. On 2026-10-05 the owner explicitly authorized deploying after merging PR #16, superseding that boundary. The PR title and final merge title omit the skip prefix; existing Cloudflare configuration remains unchanged.

PRs #12, #13 and #16 were tested together before merging: production/PWA build, 29 logic checks, 11 Edge rendering checks, and native keyboard checks for custom quality selection and modal license-link navigation passed. PR #16 merged as `d0c023b21a5262f6084c536db91e74a33571a950`. Cloudflare production deployment `8328242d-3ebf-40e3-af7e-cbe1ea05811a` succeeded at 2026-10-05 20:45:16 (UTC+8).

Both the deployment URL and `rhine.lubeiluchen.cc` serve PWA version `c1149b36b86fa692`, with 821 manifest entries. The production JavaScript matches the tested build byte-for-byte; the three licensed webfonts match the local verified sources. Homepage, stylesheet, worker and update entry return 200; update cache policies and missing-asset 404 behavior passed. This is a focused production check, not an exhaustive comparison of all manifest entries.

The owner also confirmed that this repository will maintain only the website. PR #15 was replied to and closed, explaining that its applicable web optimizations were accepted through #16 and recommending independent maintenance of the DSH theme. The contributor branch was not changed.

---

# SUPER-PERFORMANCE.md

# 超级性能模式与自定义画质

2026-09-10。采用现有原生实现，不改变动画或新增美术资产。

现有性能预设仍有 1024 阴影和阵列透射。新独立开关进一步降低三维像素、移除背景阵列透射／清漆与微小紧固件，跳过后处理，屏幕 SVG 滤镜停用，磨砂保留底色而取消模糊。选中模型、内构、解密、三维阵列位置、持续惯性和音乐运动计算均继续原路径。物理材质逐像素开销的依据见 [Three.js 官方材质说明](https://threejs.org/docs/pages/MeshPhysicalMaterial.html)。

## 实际页面验证

通过 scripts/check-super-performance.mjs，在 Edge headless、1920×1080、DPR 1 运行。GPU 报告为 NVIDIA GeForce RTX 5070 Ti Laptop GPU / ANGLE D3D11。这不是低配实机或 Wallpaper Engine 宿主帧率测试。

| 项目 | 原始 | 超级性能 |
| --- | ---: | ---: |
| 三维像素 | 2,073,600 | 746,496（减少 64%） |
| 绘制调用 | 67 | 43 |
| 每帧提交三角形 | 6,061,145 | 1,477,402（约减少 76%） |

统计包含阴影与后处理等多次提交，三角形不是唯一资产面的数量。此运行帧率读数为 5 / 6 FPS，受当前浏览器测试负载影响，不能视为低配收益比例；仅据实际缓冲尺寸与渲染器计数说明资源负担下降。

- 超级模式保留 reduced=false；实际选档与详情正常，着色器和页面均无报错。
- 关闭后恢复原渲染尺寸、阴影与全局效果。自定义 75% → 部分回调 65% 保留其他参数；超级模式中改为 85%，关闭后恢复 85%。
- 3840×2160 下缓冲总量仍不超过 921600 像素；字号不因超级模式改变。
- 修复切档副本在复制标签材质前重复安装主题着色器的问题，消除该路径中 uniform 重复定义。
- 视口／分辨率检查与 HUD 效果检查通过，TypeScript 与壁纸构建通过。

对照：[原始](super-performance/original.png)、[超级性能](super-performance/super.png)、[详情](super-performance/detail.png)。原始结果为 super-performance/results.json。超级模式的代价是模型边缘更软，玻璃感和阴影层次减少；未声称用户已经认可本版视觉取舍。

---

# PERFORMANCE-ARCHITECTURE.md

# 本地文件工具：性能与技术栈评估

日期：2026-09-09。此文是源码、GLB 资源统计与官方架构文档分析，不是跨框架性能跑分。未测得当前设备的 GPU 帧时、整进程内存或文件索引吞吐；系统硬件信息查询在当前权限下未能取得。未修改产品代码或已确认的视觉规范。

## 当前实现的可核实成本

- `src/archive-loop.ts` 固定 9 × 32 = 288 个阵列位置，已经具备可见窗口复用机制。文件总数不必决定 GPU 中的模型数量。
- `src/scene.ts` 从 GLB 选择五个材质组建立 InstancedMesh；没有为阵列复制全部模型。五组分别为 Frosted_Polymer、Ivory_Edges、Optical_Diffuser、Champagne_Index、Titanium_Fasteners。
- 直接读取 `public/assets/archive-cassette.glb` 的 accessor 索引数量，五组每份分别为 188、6248、188、1468、896 个三角形，共 8988。288 个位置在一次遍历全部阵列几何的 pass 中提交约 2,588,544 个三角形。这不是每帧最终总量，也不是最终可见像素量；阴影和透射等 pass 绘制的对象集合不同，隐藏实例通过缩放为零处理，仍占实例提交。
- Ivory_Edges 占阵列几何三角形约 69.5%，是背景模型 LOD 原型最值得检查的部位。原始 GLB 全部 11 个 primitive 共 39544 个三角形，不能直接乘以 288 作为实际阵列负载。
- 五组实例矩阵每帧均标记更新：5 × 288 × 16 × 4 = 92160 字节，约 90 KiB/帧，60 FPS 约 5.27 MiB/s。仅从传输量看并不大；这不等于 CPU 计算耗时已测定。
- `src/scene.ts` 开启物理透射、2048² 阴影、SSAO 和景深。当前 Three.js 的 SSAOPass 额外渲染法线并做屏幕空间处理，BokehPass 另绘深度；透射也有背景捕获与纹理处理。实例化减少提交调用，不能免除几何处理和多 pass 的像素成本。
- 所有阵列 InstancedMesh 设置 `frustumCulled = false`，没有逐实例视锥剔除。外围与雾中的卡片仍可能提交，是否减少窗口或增加分块剔除需检查镜头边界。
- `src/main.ts` 持续 requestAnimationFrame，主场景在独立查看器打开时暂停绘制。档案预览有持续呼吸动画；减少动态效果只改变动效状态，不会停止主渲染循环。启动阶段三维画布透明时也没有在主循环按其可见性跳过场景更新。
- 高画质使用 `min(devicePixelRatio, 1.5)`，再结合固定 1920×1080 舞台的窗口缩放。相同 CSS 视口从有效像素比例 1 提到 1.5，渲染面积增加到 2.25 倍；不能据此声称 FPS 必然变为 1/2.25。低画质同时关闭 AO 和景深，不能用该开关单独归因某一种效果。

结论：GPU 几何、多 pass 与长期持续绘制是优先验证的瓶颈假设。当前没有证据表明 TypeScript 执行速度是主要瓶颈，也没有证据证明更换宿主能自动提升特定倍数的 FPS。

## 文件数据层

文件名、路径、大小和时间戳索引，与三维效果分开测量。缩略图、全文提取、视频解码也应独立排队，不能在初次扫描时读取所有内容。

建议查询层返回有界分页结果，附稳定标识与查询代次；快速输入取消或丢弃旧查询。界面只维护当前结果页和附近卡片，不把百万条记录反复序列化传给前端。收藏与目录绑定等元数据可以用 SQLite；文件名包含匹配的索引策略需要单独设计，普通 B-tree 不能自动加速任意子串查询。

绑定少量目录可用后台枚举、持久缓存与目录变更监听。监听事件需要合并，丢失或溢出后重扫对应范围。全盘搜索优先接入 Everything SDK，避免第一版自行实现完整 NTFS 索引器。SDK 需要 Everything 客户端后台运行；性能统计应把它的索引时间和内存计入总成本。

## 技术栈取舍

| 方案 | 对本项目的判断 | 主要成本或限制 |
| --- | --- | --- |
| Electron + Three.js | 复用现有代码最直接，适合快速产品化 | 携带 Chromium/Node 运行时；不能解决既有 GPU 渲染成本 |
| Tauri 2 + Rust + Three.js | 推荐作为保留当前效果的第一条验证路线；Rust 承担索引和系统操作 | Windows 前端仍是 WebView2。减少自带浏览器的发行负担，不代表运行内存或 FPS 必然优于 Electron |
| C++ + Qt Quick/QML + Qt Quick 3D | 推荐作为非 Web 的工具型应用候选，具备集成的二维控件与三维场景 | UI 和渲染层需迁移；灯光、透射、色彩映射和后处理需重新校准。Qt Quick 3D 官方许可为 GPLv3 或商业许可，选型时需与发行方式匹配 |
| Godot 4 + C#，必要处接原生模块 | 偏三维交互体验的原生候选，场景和动画工作流适合档案阵列 | 工具所需的系统集成、文件预览与列表行为要自行完善；游戏引擎运行成本仍存在，不保证更省电 |
| Windows 原生 UI + Direct3D，或 Rust + wgpu | 对渲染管线、内存和调度控制最多，适合将底层优化作为长期核心投入 | 需要自行搭建较多材质、后处理、文本与输入系统；开发和视觉验证成本最高，并无本项目跑分证明其收益 |

Tauri 是桌面宿主方案，wgpu 是图形 API，二者不处于同一抽象层。wgpu 在原生运行时可以使用 D3D12、Vulkan、Metal，不要求网页或浏览器。WinUI 的 SwapChainPanel 可承载 DirectX，但不直接提供现成的 Three.js 材质与场景移植。

## 验证顺序与验收口径

1. 在相同机器、相同物理输出分辨率、相同画质和电源模式下记录现有生产构建。分别测试启动、闲置、连续换档、详情和独立查看器。记录帧间隔 P50/P95/P99、长帧、CPU、GPU、进程树内存与显存。帧率上限和垂直同步应保持一致。
2. 分别关闭 AO、景深、阴影和透射，分别调低渲染分辨率、引入背景 LOD，定位单项收益；不要以同时关闭多个效果的差值归因某一项。静止、隐藏和最小化状态单独检查绘制调度。
3. 在独立原型中测试背景边框简化，保留当前特写模型；对抽取和归位的材质、几何连续性做对照。涉及美术模型的生成仍遵循项目 Blender MCP 要求。原型不能直接替换用户确认的外观。
4. 用 1万、10万、100万条元数据测查询和分页，以真实目录测磁盘枚举与监听；合成数据不能代替真实磁盘吞吐。分别报告冷启动、热缓存以及缩略图队列负载。
5. 只有在同一资产、相机、输出尺寸、可比材质效果下，才用 Tauri 或原生候选原型进行对比。新引擎默认场景的高帧率不能证明当前画面迁移后更快。

可用的初步目标：60 Hz 下帧预算 16.7 ms；索引就绪后首批结果端到端延迟 P95 小于 100 ms；隐藏和最小化时停止三维绘制。以上是候选验收目标，不是现有成绩，也不保证适用所有硬件。

推荐决策：保留成果并尽快得到本地工具，先验证 Tauri + Rust + Three.js；明确选择完全非 Web 且以桌面工具功能为主，评估 Qt Quick 3D 的同场景原型；若主要价值是三维交互且不选 Qt 的许可路线，评估 Godot。不要仅根据框架名称进行全量重写。

## 官方资料

- [Everything SDK](https://www.voidtools.com/support/everything/sdk/)
- [Tauri 架构](https://v2.tauri.app/concept/architecture/)、[WebView 版本](https://tauri.app/reference/webview-versions/)
- [Electron 性能分析指导](https://www.electronjs.org/docs/latest/tutorial/performance)
- [Qt Quick 3D 功能与许可](https://doc.qt.io/qt-6/qtquick3d-index.html)、[后处理性能成本](https://doc.qt.io/qt-6/qml-qtquick3d-effect.html)
- [Godot MultiMesh](https://docs.godotengine.org/en/stable/tutorials/performance/using_multimesh.html)
- [wgpu 原生后端](https://docs.rs/wgpu/latest/wgpu/)
- [WinUI SwapChainPanel](https://learn.microsoft.com/en-us/windows/windows-app-sdk/api/winrt/microsoft.ui.xaml.controls.swapchainpanel?view=windows-app-sdk-1.8)
- [Windows 目录变化监听](https://learn.microsoft.com/zh-cn/windows/win32/api/winbase/nf-winbase-readdirectorychangesw)