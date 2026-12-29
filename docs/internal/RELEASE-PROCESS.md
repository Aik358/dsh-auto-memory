# 发版固定流程（dsh-auto-memory）

> 2026-09-10 固化。本文件是发版的唯一检查表；`tools/release.mjs` 已内置**版本标识一致性闸门**（缺任一项即拒绝构建），所以下面第 2、3 步不是"记得做"，而是"不做就发不出去"。

## 角色分工（2026-09-28 修订：改为对话内亲自执行）

- **执行方式**：**由当前对话亲自逐步执行本清单**。此前「填入版本号 → 派发执行子代理 → 等回报」的流程已废止——实践反复证明子代理会引入额外风险（读不到上下文、误判现状、把已验证的假设重新推翻、以及产出与主对话不一致的结论），而发版是**单向门**、不可回滚，宁可慢也不能失真。
- **执行纪律**：一步一验，**出错即停**。每步的实测输出都要看到，不得凭推断往下走。
- **不得并发**：发版执行期间对同一工作区**禁止其它写操作**（不跑回归以外的任务、不改文件、不并行做别的事）。回归占满 CPU 会影响计时敏感套件，因此回归要单独跑完再做下一步。
- **凭据**：按任务书从 `--D--dsh_debug--` 记忆文件内联读取；**严禁写进任何文件、日志、回报**（回报里一律 `<redacted>`）。
- **历史任务书**（`docs/prompts/*-AGENT.md`）保留作**参考清单**：可照其步骤逐条自跑，但**不再派发**。

## 0. 前置门（不满足不许开工）

### 修复与公开版本验收（#357 / #368）

- 关闭 issue 前，逐项核对原报告与相关生产入口；记录公开提交 SHA、复现命令、结果和剩余项。部分修复、维护者待决或尚无公开源码时保持开放。
- 关键回归保留旧行为失败、修复后通过的对照；跨进程缺陷使用独立进程，UI 验证实际入口。自动化通过、真实宿主验证和用户验收分别记录。
- Release 写明构建源 SHA、Node/Python 与平台、完整测试命令、执行套件数、排除项及理由、失败项和同 SHA 的 CI 链接。数量不一致必须说明，不能把未执行项计为通过。
- 实际发布源通过普通提交同步到公开仓库。移植 PR 后链接最终提交并核对其功能、回归与未吸收项；不得用强推覆盖已接收修复。
- 本地完成、已推送、已合并、已发布分别陈述；没有完成公开候选复核的修复不得标为已发布。

- [ ] 全量回归：`cd D:\dsh-auto-memory; Get-ChildItem tests\smoke -File -Filter *.mjs | ForEach-Object { node $_.FullName }` → **0 失败**
      **★ 2026-10-19 用户裁定（可跳过条件）**：若本次要发布的改动**已全部提交**、且**已在最近 10 分钟内**跑过全量回归且全绿（改动后跑的，不是改动前），本步可**跳过**，只需在发版记录里写明「复用 X 时刻的全量回归：PASS n / FAIL 0」并列出该时刻的 commit。不满足任一条件（有未提交改动、超过 10 分钟、上次全量有红且未定位）⇒ **必须重跑**。判据精神：全量回归的作用是「证明改动没打破既有行为」，改动冻结 + 刚验过即已达成目的。
- [ ] `node --check lib/index.js` 与 `lib/client.js` 通过；改动文件无 BOM
- [ ] **脏树范围核实**：`git status --short` 里只有本次要发布的文件（`release.mjs` 的源就是工作区，脏树会整体进包且不可回溯）
- [ ] **上游回流对账**：`node tools\reconcile-upstream.mjs` → 结论必须是「✓ 上游产物已全部回流开发树」
      （`release.mjs` 已内置同名闸门 §3.7，缺产物即拒绝构建；本步是让人在动手前先看到分叉度与孤儿提交数）

## 0.5 上游修复回流工作树（2026-09-22 固化，事故换来的；2026-09-23 口径更新）

**为什么有这一节**：开发树与 GitHub `main` **自 2026-09-07 起分叉**，而**发布包是从开发树构建的**
（`release.mjs` 从 DEV 树生成 REL 树）。于是「在 `main` 上修」= **白修**：既不影响发布包，
还会被下一次发布强推冲成孤儿。**实证代价**：#103/#104/#105 三条 P1 修了两轮（PR #118/#119/#120，
2026-09-21 16:47 全部 `merged=true`），用户侧**从未拿到** —— 三个合并提交在本机
`git merge-base --is-ancestor … origin/main` 返回 **128（对象不存在）**，只剩 GitHub 侧。
完整取证见 [`WHY-FIXES-MISSING-20260922.md`](WHY-FIXES-MISSING-20260922.md)。

**硬约束（三条，缺一即视为没修）**：

1. **修复必须落在唯一工作树** `D:\dsh-auto-memory`（★2026-09-23 删净 pre 后：**已无 pre 线 / dev 树之分，
   也没有 `-pre` 后缀与 `libModuleRenames` 登记表** —— 构建退化为纯复制 + 身份变换，源码名即发布名）。
2. **合任何 `base=main` 的 PR 之后，立刻回流**：不能等下次发版才想起来。
   命令（只读、无网络）：
   ```powershell
   cd D:\dsh-auto-memory
   node tools\reconcile-upstream.mjs          # 报告：分叉度 + 孤儿提交 + 回流产物清单
   node tools\reconcile-upstream.mjs --strict # 闸门模式：有缺即 exit 1
   ```
3. **产物清单是活文档**：每回流一条上游修复，就把它的**产物**（模块 / 守卫 / 关键修复标记行）
   加进 `tools/reconcile-upstream.mjs` 的 `MUST_BE_IN_PRE` / `MUST_MARKERS`（去 pre 后清单内一律用**裸名**）——
   否则下次同样的事故闸门不会知道该拦。**这条是把「惯例」变成「机制」的关键**：清单不写，等于没立规矩。

**判据（人工复核用）**：`merge-base` 日期若明显落后于最近一次发版，且 `main` 独有提交里有带
`fix(...)` 的合并提交，则**必须**逐条确认其产物是否已在开发树。


## 1. 定版本号

- 纯修复 → patch；有新行为/新键 → minor。写在 `CHANGELOG.md` 与下文各处。

## 2. 必改 CHANGELOG（第 1 笔）

- [ ] `CHANGELOG.md` 顶部新增 `## [<ver>] — <日期> · <一句话主题>` 小节，含：覆盖范围 / 缺陷修复 / 内部重构（若有）/ 流程（若有）/ 验证
- 闸门校验：文件里必须出现 `## [<ver>]`，否则 `release.mjs` 拒绝构建

## 3. 必同步软件内版本标识（第 2 笔）

- [ ] **应用内更新说明字典**：`lib/client.js` 的 `var CHANGELOG = { ... }` 顶部新增 `'<ver>': { zh: [...], en: [...] }`（这是弹窗里的"更新说明"，缺了用户升级后看不到本版说明）
- [ ] **界面指纹行**：`lib/client.js` 第 10 行 `console.log('[dsh-auto-memory] client v<ver> fingerprint: ...')`
- [ ] `package.json.version`：**由 `release.mjs` 自动回写开发树**（面板徽标与「检测更新」读的就是它），构建后复核输出里有 `开发树版本回写: x.y.z → <ver>`
- 闸门校验：以上三项任一与新版本号不一致 → **拒绝构建**（防止检测更新一直拿旧版本号去比对）

## 4. 开发树提交

> **术语（2026-10-19 再确认）**：本流程只涉及两棵树 —— **开发树** `D:\dsh-auto-memory`（唯一工作树，发布源）与 **REL 树** `D:\dsh_debug\_publish_dsh-auto-memory`（发版基座，每次由开发树重新构建）。
> 历史上曾有过的「pre 线 / 预览版 / `-pre` 后缀」**已全部删除**：本机与远端均无 `pre` 分支，`release.mjs` 的 `libModuleRenames` 只保留空登记表用于兜底旧垫片排除，**不再做任何模块改名**。因此文档中不再出现「pre 提交」这类说法；「提交」一律指提交到开发树 `D:\dsh-auto-memory`。

```powershell
cd D:\dsh-auto-memory
git add lib tests CHANGELOG.md tools/release.mjs
git -c user.name="Aik358" -c user.email="aik358@users.noreply.github.com" commit -m "v<ver>: <一句话>"
```

## 5. 先 dry-run 验闸门

```powershell
node tools\release.mjs <ver> --dry-run     # 走临时 staging,不碰发布基座
```
期望看到：`版本标识一致性: OK(CHANGELOG / 应用内更新说明 / 界面指纹行)` + `语法 ✓ BOM ✓ 无 pre/dev 残留 ✓` + `python/ 运行时完整 ✓ bench 已排除 ✓`

## 6. 真构建

```powershell
node tools\release.mjs <ver>               # 写 D:\dsh_debug\_publish_dsh-auto-memory + 回写开发树版本
```

## 7. REL 提交 + 打 tag

```powershell
cd D:\dsh_debug\_publish_dsh-auto-memory
git add -A
git -c user.name="Aik358" -c user.email="aik358@users.noreply.github.com" commit -m "v<ver>: <一句话>"
git tag -f v<ver>
```

## 8. push（必须带 PAT 行内 URL）

```powershell
git -c credential.helper= push https://x-access-token:<PAT>@github.com/Aik358/dsh-auto-memory.git main --tags --force
```

> **★受保护分支（Protected branch / GH006）处理（2026-12-29 实证）**：远端 `main` 若开启分支保护拒绝 force push（`GH006: Protected branch update failed`），不要硬绕保护或删分支保护。先核对远端独有提交（如 squash-merge 的 PR）是否已在开发树有逐行等价的 cherry-pick 实现；确认后在 REL 树执行 `git fetch <带PAT的URL> main` → `git merge --no-ff -s ours FETCH_HEAD -m "Merge remote main into v<ver> release"`（保持 REL 文件树 100% 不变，同时把远端提交纳入祖先链）→ 普通 `push ... main:main`（不加 `--force`）。

## 9. npm publish（单向门，最后一步）

> **★2026-12-29 用户裁定（终端 + 浏览器批准 + computer use 兜底）**：
> 1. **必须用持久终端（`terminal_open` type=`shell`）跑 npm**：本地保存的旧 npm token 极易过期（401），改用 `terminal_open` 在 REL 树目录开一个用户在侧边栏可见、可接管的终端，先执行 `npm login --registry=https://registry.npmjs.org`，再执行 `npm publish . --registry=https://registry.npmjs.org --access public`。
> 2. **登录/发布批准环节**：终端出现 `Press ENTER to open in the browser...`（`https://www.npmjs.com/login?next=/login/cli/...` 或 `https://www.npmjs.com/auth/cli/...`）时，发送回车并用 Node `spawnSync('cmd.exe', ['/c', 'start', '', url])` 在用户**系统默认浏览器**（已有 npm 登录 Cookie，可避开受管浏览器 Cloudflare 人机验证）打开；再用 `browser_*` 点击同意。
> 3. **用户迟迟未批准 ⇒ computer use 直接接管**：若等待约 30~60 秒用户仍未操作（终端仍停在 Press ENTER / 授权页未点确认），**直接加载 `computer-use` skill 用 computer use 接管电脑**：激活该终端窗口点回车拉起浏览器，再在浏览器里帮用户点确认/同意按钮（**绝不代输密码或 OTP**；遇到密码/两步验证码输入框则交由用户输入）。

```powershell
cd D:\dsh_debug\_publish_dsh-auto-memory
npm publish . --registry=https://registry.npmjs.org/ --access public
```

## 10. 三处复核（缺一不算发完）

> **★大包传播时长订正（2026-12-29 用户裁定）**：本包约 26.5 MB（400+ 文件），npm 返回 `+ @a9i5k4/dsh-auto-memory@<ver>` 与 `Your package is being processed` 后，registry `latest` 与元数据回填**可能需要十几分钟（10~20 分钟）**。发布后**不要开高频轮询空等、更不要阻塞后续 GitHub Release 等步骤**——继续做第 10 步之后的 GitHub Release、记忆与汇报即可；需要确认 `latest` 时只做低频单次查询（间隔 ≥5~10 分钟）或由用户后续确认。**绝不因 `latest` 暂时还是旧版本号而重发**（`E409` 即代表该版本已提交成功）。

```powershell
npm view @a9i5k4/dsh-auto-memory version --registry=https://registry.npmjs.org   # 必须显式指定官方 registry
git ls-remote https://github.com/Aik358/dsh-auto-memory.git refs/heads/main
git ls-remote https://github.com/Aik358/dsh-auto-memory.git refs/tags/v<ver>
```
三处 sha/版本必须一致。

**坑（2026-09-10 实测）**：`npm view` 会命中本地 npm 缓存 —— 刚发布后可能仍回读到**上一个版本**（本次 v2.4.2 发布成功后仍回读 2.4.1）。判定以 **registry 权威接口**为准：

```powershell
Invoke-RestMethod 'https://registry.npmjs.org/@a9i5k4%2Fdsh-auto-memory/latest' | Select-Object -ExpandProperty version
npm view @a9i5k4/dsh-auto-memory version --registry=https://registry.npmjs.org --prefer-online
```

## 纪律

- **★ 上游修复必须回流唯一工作树**（2026-09-22 事故固化，见 §0.5）：开发树 `D:\dsh-auto-memory` 与 GitHub `main` 是两条分叉历史（REL 树 `D:\dsh_debug\_publish_dsh-auto-memory` 是每次发版由开发树**全新构建**的发布基座，不是人工维护的分支）⇒ 在 `main` 上改而不回流开发树，下次构建就会被覆盖掉，等于没修。合完上游 PR 立刻 `node tools\reconcile-upstream.mjs`
  对账，并把新产物加进该脚本的清单。`release.mjs` §3.7 会在发版时再拦一次。
- **凭据只走行内 URL / 环境变量，严禁写进任何会上传 GitHub 或 npm 的文件**（本文件亦不写）。
- 本机 `~/.npmrc` 指向 npmmirror → 查询与发布都必须显式 `--registry=https://registry.npmjs.org`，否则会查到旧版本、误判发布失败。
- 发布后实机生效：宿主 `lib/index.js` 需重启；界面半边刷新页面即可。`update-check` 有落盘缓存（`~/.dsh/memory/update-check-pre.json`），需要时用「检查更新」强制刷新。
