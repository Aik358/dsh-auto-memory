# F 线前端接入边界

公共布局沿用冻结版 F V1.1（541e6daf）的图标、导航样式与交互。独立工作台和宿主兼容包分别构建，复用页面、路由和数据服务。以下为前端暂定约定，尚未与后端确认。

## 独立工作台

在项目根目录执行以下命令。构建和隔离检查只依赖 Node 内置模块。

```sh
node tools/build-f-frontend.mjs
node tools/check-f-frontend.mjs
```

默认目录为 `artifacts/f-frontend/`，也可在构建命令后指定输出目录。产物为 `auto-memory-f.js`、`auto-memory-f.css` 和 `auto-memory-f.d.ts`。构建输入清单在 [build-f-frontend.mjs](../../tools/build-f-frontend.mjs)。隔离检查仅复制清单中的文件到临时目录，重新构建并逐字比较全部产物。独立构建不读写 `lib/client.js`，不需要旧皮肤、React 安装包或模拟数据。

### 最小接入

宿主提供有明确高度的空容器、React 18 和同版本 ReactDOM。加载 CSS 和脚本各一次，CSS 使用 `@scope` 限定在独立工作台内。使用打包器时将 ReactDOM 的 `createRoot` 和 `createPortal` 一起传入。类型声明供有 React 类型依赖的集成项目参考。

```js
const workbench = AutoMemoryF.mount(container, {
  React,
  ReactDOM: {createRoot, createPortal},
  source: adapter,
  tab: 'overview'
})
// 宿主关闭该页签时调用
workbench.unmount()
```

- [适配器类型草案](../../frontend/f/adapter.d.ts) 定义 UI 所需的数据和操作。只提供可用能力。单工作区固定实例至少要实现同步的 `scope()` 和 `current(scope)`。作用域为不可变快照，`identity` 非空，切换工作区或会话时必须改变。工作区标识和会话标识分别由 `ws`、`sessionId` 提供。
- 动态宿主必须实现 `subscribeScope(notify)` 并返回解除订阅的函数。切换时先更新快照，再通知前端重读。旧请求返回时 `current` 必须能拒绝过期快照。没有订阅能力时，切换前先卸载，使用新适配器重新挂载。独立版不轮询宿主，也不读取宿主输入框位置。前端丢弃过期响应无法撤回后端已执行的操作，写入前的目标校验由适配器负责。
- 一个容器同时只能挂载一个实例。关闭前由宿主确认未保存内容。`unmount()` 可重复调用，清理视图、监听和订阅。默认外观、导航与草稿只在当前实例内保存。传入 `storage` 后仅持久化显示偏好，键带 `auto-memory.f.<storageId>.` 前缀，默认分区为 `default`。同一存储内需要独立偏好的实例请分配不同 `storageId`。
- 记忆库提供 `catalog` 和 `file`。设置读取和写入分开，缺少读取时入口置灰，缺少保存时只读。写入请按后文约定返回回执。开发者参数还要求 `preferenceAccess.developer`。可查看[纯模拟数据源](../../tools/f-workbench-fixture.cjs)和[设置样例](../../tools/iter5-preference-fixture.cjs)，两者均不进入模块。
- 工作台包含 12 个页面注册项。偏好冲突暂提供只读列表，用量统计展示各通道事件数。备份维护默认展示索引。导入预览、备份导出和诊断分别留给 `views.importPack`、`views.exportPack`、`views.diagnostics`。宿主可以注入可信 React 组件，缺少组件时相关按钮禁用。团队、日志和接续白板扩展位分别为 `views.team`、`views.logs`、`views.plan`。宿主侧栏助手、独立白板页和 DSH 设置面板不在本模块内。

### 本地验证

以下命令使用[离线测试环境](f-frontend-test-environment.md)。HTML 只供本地验收，刷新重置。浏览器用例检查 12 个目的地、导航保护、图节点切换、笔记和日程模拟写入、缺能力、过期请求、存储隔离和重复卸载。字段用例覆盖日常和开发者目录及 122 个搜索定位目标。

```sh
node tools/check-f-browser.mjs
node tools/preview-f-frontend.mjs
node tools/check-iter5-preferences.cjs artifacts/f-frontend/preview.html
```

## 宿主兼容包的入口与兼容期

客户端工厂启动时只读取一次本地键 `dsh-auto-memory.frontend.v1`。默认值和未识别值进入 F。仅显式指定 `classic` 或 `legacy` 并重新加载客户端，才进入经典或冻结兼容页。移除该键并重新加载恢复 F。此开关用于维护回滚，外观设置不提供切换版本的操作。

- `MemoryPageView` 在 F 路径直接渲染 `Iter5Page`。渲染异常只允许重试当前前端。数据部分不可用时，首页保留其余内容并提供重读。
- `dsh-auto-memory.presentation.v1` 控制仪器、编辑、活水三种呈现。仅当新偏好为空时读取旧样式偏好。旧的 classic、legacy 和 original 偏好不能把 F 切回兼容页。日常首页与开发者工作台互斥。
- 左下角记忆助手从路由表展开目的地，复用编辑离开保护。助手挂载仍受宿主入口注册和面板位置限制。白板为单独的宿主视图，不在这套入口验收中。

## F V1.2 本地预览的设置边界

记忆页的 `settings` 和 `tuning` 共用任务目录、控件和一份编辑草稿。目录对应冻结原型的 14 个日常任务和 10 个专业任务。专业工作台仅保留参数入口。DSH 的宿主设置继续使用原来的兼容表单。

以下为前端暂定接口，尚未与后端约定。由 `createIter5Services(source)` 在装配时接收，浏览器不直接调用旧版配置 API。

| 来源 | 前端约定 |
| --- | --- |
| `source.preferenceAccess` | `developer`、`team`、`skills` 按可用能力提供布尔值。缺少读取能力时，「全部功能」将两个入口置灰。缺少写入能力时只读。 |
| `readPreferences(scope)` | 返回 `{revision,values,defaults,policy}`。只传当前范围的可展示值，不传密钥。场景预览由 `policy.scenarios`、`links` 和 `needsHandoff` 提供。模拟实例另带 `simulated: true`。 |
| `savePreferences(scope,{revision,patch})` | 只提交变动项。成功时返回 `{ok:true,revision,values}`，含新版本号和完整展示值。版本冲突、回执缺失、写入值不符均保留待保存项。查找方式和提供时机单独即时保存，可撤销。 |
| 字段映射 | `preference-catalog.js` 保存页面语义、搜索别名、字段标识和范围。候选预设与自定义值分离，冷却开关和时长共用一个可空值。场景额外选项使用本地键 `module:<场景>:<模块>`，不代表服务端字段。 |

`tools/iter5-preference-fixture.cjs` 只注入离线预览和测试。按作用域隔离，刷新后重置。演示数据源不会写入宿主。未接入适配层时，F 不回退到旧表单。

本地可用 `node tools/build-iter5-skin.mjs --frontend-only --check` 核对工作台。此模式保留兼容页与宿主表单的现有产物，不能代替发布前的全量校验。用已有 React 18 和浏览器测试环境运行 `node tools/check-iter5-preferences.cjs`，也可以追加离线 HTML 路径验证打包结果和字段搜索。

## 如何增加页面

在 skins/iter5/routes.js 为页面登记一次 id、宿主页签 tab、组件、名称、分组和说明。旧页签名放 aliases，数组顺序决定默认侧栏顺序。hint 和 hintEn 提供用途说明，required 标记常驻入口，unlisted 标记默认仅在全部功能中显示的入口。local 表示从页内打开时无需调用宿主 setPanelTab。保持 home 作为未知宿主页签的回退。入口不得与既有 id 或 tab 别名冲突。

新增页面文件先列入 `tools/build-f-frontend.mjs`，宿主兼容包也需要时再加入 `tools/build-iter5-skin.mjs` 的 ui 清单。使用函数声明供工厂初始化时绑定。侧栏、编辑预览和全部功能读取同一份页面清单。能力齐备时默认显示 9 项，用量统计、记忆设置和开发者参数默认不固定。展示分组与后端模块可以独立调整。

## 记忆库

记忆页签由 skins/iter5/library.js 和 library.css 实现，沿用冻结版 studio/collection 的目录和正文排版。页面操作通过 actionHost 放入当前工作台顶栏。缺少 createPortal 时回退到页内按钮。不要往 DSH 文档顶栏插入元素。原有 Iter5Browse 仍供快捷面板的日志入口使用。

目录只在本地筛选标题、路径、类型和项目范围。列表使用已有文件名和大小。正文经 iter5Reads.file 读取，用户可将关键词带入 Iter5Search 主动检索。不得因渲染摘要而遍历请求文件。追加笔记复用 Iter5Note 的目标校验、草稿与写入保护。笔记操作复用原有检索、冲突、日志和反思组件，返回后保留列表状态。

tools/check-iter5-layout.cjs 使用隔离样例验证首次文件读取次数、输入过滤、正文独立滚动、窄窗返回、取消草稿、标题避让和工具返回。真实宿主验收另需检查会话切换、写入回执、反思生成和跨工作区隔离。

## 会话接续与唤回记录

接续页默认只读一次交接状态。展开历史目录复用同一份清单，选中文件才读正文。工作区笔记按需读取，外部来源与完整计划按需挂载。草稿只在本页编辑和复制，宿主的一键接续仍独立调用 runContinueFlow。若接入对话预填，需单独提供不发送消息的能力。

唤回页分开读取判定和反馈队列。按判定筛选与展开依据都在本地完成，投递判定与真实回执分开呈现。反馈仅向原接口追加，队列未读到、缺少记录标识、已有反馈或正在提交时禁止重复提交。两页共用 flows.js 的标题栏动作及 flows.css 的列表样式。

## 技能管理与备份维护

技能管理从 memory-hub 读取审批队列和已启用技能，筛选与搜索共用一次结果。iter5SkillActions 按宿主下发的状态列出动作，提交仍由宿主裁决。新增动作时同步检查宿主动作集合、显示条件和确认测试。批准与激活分开提交。只展示宿主提供的状态，弃用不承诺可以恢复。

备份维护默认导出 .dam-pack，进入索引检查才读 storage-manage。调试中心按需挂载。迁移继续复用宿主控制器，导入前核对预览令牌、冲突策略与工作区。切换文件、旧包授权或策略都会使旧预览失效。删除只在有可选来源并开启索引时提供，经确认后才写入。逐篇归档恢复和清理缓存没有接入对应接口。

## 团队协作

团队页只挂载一次既有 TeamTab，归属、冲突、成员与同步控制继续使用宿主当前接口。不要再在同页复制归属表、同步摘要或折叠嵌套另一份完整面板。页面抬头负责说明本页用途并提供团队设置入口，运行状态与具体操作以宿主返回为准。本轮只改页面组织和样式，不改变团队权限、同步和冲突写入语义。

## 工作边界与待交接事项

先把不依赖 DSH 运行时或新增后端能力的工作留在本地完成。它们由当前前端实现负责，改动后可用隔离页面和固定夹具回归。

| 归属 | 可以完成的事项 | 验收依据 |
| --- | --- | --- |
| 本地前端 | 页面结构、入口和返回路径、导航编辑保护、已有功能的布局与文案、现有 API 调用的状态呈现、加载/空态/错误态、重复点击保护、草稿保留与模拟回执 | 生成源与客户端同步、smoke 检查、隔离浏览器页面中的确定性交互回归 |
| 本地前端 | 对既有宿主接口的读取按需触发、页面内过滤、取消操作、预览失效、可用功能灰显、皮肤配置字段校验 | 固定 API 夹具、请求次数和 DOM 状态断言 |
| 维护者 / 开发者 | 确认现有接口能否稳定提供所需数据、字段版本、权限边界和错误语义；决定是否增加 API 或适配层能力；确认跨插件功能包接入契约 | 接口文档或实现者确认，并明确旧客户端兼容方式 |
| 真实 DSH 实验区 | 验证真实 API 的读写回执、跨会话和工作区隔离、工作区切换时未完成操作的处置、宿主工具栏与字体缩放、多个插件共存及性能 | 在隔离工作区实际运行并记录结果；不得把浏览器夹具通过当成宿主验收 |

当前仍需外部确认或实机验证的条目：

- 维护者确认当前 DSH API 的可用读取能力、数据版本和错误语义。前端先复用已存在的调用，不预设新的后台协议。
- 现有顶栏和工作台分别读取状态及检索档位。是否合并请求要等真实请求重叠与宿主缓存行为的观测结果。
- 日程写入、笔记保存、设置写入、记忆反馈及撤销操作的模拟路径可在本地回归；实际落盘、权限拒绝、回执字段和跨工作区隔离需在 DSH 实验区确认。
- 在隔离 DSH 工作区检查两种首页、三种导航密度、浮动面板、会话与工作区切换、部分读取失败、笔记目标以及插件共存和性能。
- 任何需要新增端点、修改服务端写入语义、读取宿主私有状态或跨插件注册的任务，先记为开发者对接项，不用前端 mock 结果替代接口约定。

## 如何替换读取来源

装配点为 `skins/iter5/memory-reads.js` 的 `createIter5Services(source, policy)`。目前集成构建传入 `skins/iter5/host-reads.js` 中的 `iter5HostReads()`，仍能操作现有宿主。离线验证在装配时换入样例来源，运行时不开放全局替换入口。每次装配只使用一个来源，未提供的操作不向其他来源补发请求。

页面通过 `iter5Services.scope()` 获取会话与工作区，通过 `iter5Reads` 读取聚合数据，通过 `iter5Ops` 发起操作。提供者必须实现 scope 和 current。scope 同步返回 identity、sessionId、ws，identity 在工作区或会话变化时必须改变。current 同步判断捕获的作用域是否仍有效。常规操作的过期结果拒绝交付。接续可能主动改变会话，故在交接流程中单独处理。

| 需要维护者明确的能力 | 前端目前使用的约定 |
| --- | --- |
| 写入与权限 | 通过 supports 判断方法是否存在。仍需明确服务端授权、失败类型和可否安全重试 |
| 草稿提交 | submitDraft 同步取得提交锁，随后沿用宿主回执。缺少方法返回 false，不伪造成功 |
| 设置保存 | saveConfig 保留原 Promise 和成功、失败回调，避免重复提交和未捕获拒绝 |
| 部分数据缺失 | 首页区分空列表、零值和不可用。未约定统一错误码前不根据错误文本推测能力 |

独立装配点位于 `frontend/f/services.js`。宿主兼容包使用 `skins/iter5/host-services.js` 和 `host-reads.js`，保留既有控制器与旧版迁移组件。两条构建路径均检查页面对宿主传输的直接调用。独立构建通过不能证明宿主整包同步。正式适配协议、真实写入验收、兼容包退役仍待维护者确认。

| 来源方法 | 当前职责 |
| --- | --- |
| scope()、current(scope) | 捕获一次会话与工作区，检查结果是否仍可显示 |
| catalog(scope) | 先 state 后 list，校验项目根目录，返回 rows、ws、notesPath、noteSessionId、autoStats |
| file(scope, path) | 读取正文，返回 content 与可选的 path |
| state(scope)、semantic(scope) | 提供顶部自动沉淀统计和检索档位 |
| handoff(scope)、calendar(scope) | 提供接续水位和日程，沿用已有返回结构 |

页面调用 library()、file(catalog, path)、quickPanel()、overview()、rail()。详情只允许选择目录内的路径。工作区切换时丢弃失效结果。总览和顶栏的独立数据源可部分失败，缺失值用 null，真实的 0 和空列表保留。单条预览失败使用标题或日期兜底。

可在工厂第二个参数中分别覆写 quickPanel 和 overview 的 limit、length、stripBullets。默认分别为 3 条 140 字符和 8 条 120 字符。limit 为 0 时保留目录且跳过预览正文读取。策略只接受可信的前端配置，不向普通用户增加调参项。

## 合并前仍需确认

- 与维护者确认可用的读取能力、数据版本及错误语义。当前没有增加后台请求类型、重试、轮询、跨工作区缓存或全局注册接口。
- 顶栏和工作台仍分别读取状态及检索档位。待实测请求重叠和宿主缓存行为后再决定是否合并并发请求。
- 记忆冲突提示、搜索、设置写入、笔记保存、白板反馈继续使用现有路径。写入协议、草稿隔离和撤销由对应模块单独验证。
- 在隔离的 DSH 测试工作区加载新客户端，检查两种首页、三种导航密度和浮动面板、切换工作区、部分读取失败和笔记目标。不要把 VM 测试当成桌面端验收。

## 本地验证

从仓库根目录执行。修改生成源后先运行生成器，核对其报告的被替换内容，避免覆盖客户端特有修改。

~~~powershell
node tools/build-iter5-skin.mjs --check --strict
node --check lib/client.js
node tests/smoke/smoke-test-iter5-skin.mjs
node tests/smoke/smoke-test-client-loadable.mjs
node tests/smoke/smoke-test-batch-y-frontend.mjs
node tests/smoke/smoke-test-p3-default-fullscreen.mjs
node tests/smoke/smoke-test-delivery-settings-ui.mjs
~~~

## 公共布局与皮肤

公共滚动区与对话框由 skins/iter5/layout.css 负责。skins/iter5/navigation.js 和 navigation.css 负责单行顶栏、路径、侧栏、全部功能、导航编辑和外观设置。图标取自冻结版 workbench/app.js，导航规则来自 studio/navigation.css。宿主入口由启动模式决定，外观变化只更新当前前端。

导航偏好保存在 dsh-auto-memory.navigation.v1.1，仅读取已登记的页面 ID。自动模式按插件可用宽度判断，1120 px 起常驻，手动固定在 981 px 起生效。小于阈值或进入专注查看时改为浮层。编辑时左栏临时固定，只接受排序，取消恢复原配置。新增入口保留现有排序并追加到末尾。首页视图从「更多」或外观设置切换。

组件保留自己的布局特例，如模型选择器宽度和活水首页专用背景。工作区的高度测量、页面跳转、权限和事件绑定继续由客户端管理。通用布局使用现有 DOM，不增加包裹层。已有呈现方式依然由 data-i5-style 标识，装饰皮肤单独使用 data-am-skin。

**接入点**  修改 skins/iter5/appearance.json，通过 tools/iter5-appearance.mjs 的 compileAppearance 编译。当前只随包构建一个配置。未来需要运行时切换时，可在构建阶段预编译多个已校验配置，统一给工作台、嵌入设置、快捷面板和独立弹层设置匹配的皮肤 ID。不要把标签挂到 DSH 文档根节点。没有增加皮肤下载、远程资源、监听器、额外样式注入或运行时配置解析。

| 字段 | 允许值和约束 |
| --- | --- |
| id | 小写字母开头，最多 40 位小写字母、数字或连字符 |
| metrics | controlHeight 32–40、controlRadius 0–12、cardRadius 0–18、gutter 14–24、gap 10–18，单位为 CSS px。edgeWidth 1–3 为 SVG 用户单位 |
| light 和 dark | 可分别设 button 和 buttonText，必须成对且对比度至少 4.5。graphNode 调整工作区标识色，graphEdge 调整普通主题边色。只接受六位十六进制颜色 |
| pattern | none、dots、lines。仅作用于使用通用底纹的主阅读面，专用背景优先 |

只开放上述字段。新增字段先在编译器定义类型和有效范围，之后由组件消费相应变量。禁止任意 CSS、URL、HTML、脚本、业务动作、排序及隐藏规则。关系图坐标、跨工作区连线语义、选中与聚焦状态保持原实现。对比度检查只覆盖配置的主按钮色对，仍需对其他状态进行视觉验收。

### 检查方法

修改配置后用 node tools/build-iter5-skin.mjs 重新生成客户端。若被生成器拦截，逐项核对待替换内容是否均由源码变更引起。保留上文的严格一致性检查。

- node tests/smoke/smoke-test-iter5-appearance.mjs 检查配置约束与非法输入。
- node tools/check-iter5-layout.cjs 使用测试环境可解析的 React 18、React DOM 18 UMD 和 playwright-core，DSH_BROWSER 指向本机 Chromium 内核浏览器。可以用 NODE_PATH 指向已有测试依赖目录，无需给插件安装运行时依赖。
- 同一命令先运行 tools/check-iter5-entry.cjs。在新浏览器上下文中拦截网络，禁用旧渲染入口及旧传输，验证样例首页、缺失日程和写入能力、异常重试、皮肤按钮和显式回滚。该用例还从最近记录打开正文，验证关系图按数据来源定位工作区并进入会话接续。完整的 11 个路由另以模拟宿主传输进行回归。
- 浏览器检查在隔离页面加载实际生成的客户端工厂，用固定数据代替宿主 API，检查顶栏与主体、窗口和容器宽度变化、三种呈现方式、弹层、明暗色、测试皮肤与关系图。测试用 probe 皮肤仅在测试进程中生成。仍需在真实 DSH 中复核宿主工具条、字体缩放、插件同时加载和性能。
- 日程写入在同一隔离浏览器检查取消确认、失败后草稿保留、提交期间重复点击拦截和成功回执。该结果只证明前端状态流，不能证明 DSH 已真实写入。
- 本地隔离依赖安装、环境变量和安全测试临时根目录见 [F 前端本地测试环境](f-frontend-test-environment.md)。
