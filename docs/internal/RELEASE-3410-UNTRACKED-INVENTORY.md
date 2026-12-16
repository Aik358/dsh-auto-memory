# 3.4.10 候选工作树未跟踪物清单（终审，2026-12-15/16）

> 目的：把原候选树 `D:\dam-release-3.4.10` 的未跟踪文件说清楚（数量、类型、来源、是否入发布物），供维护者决定去留。**本清单不删除任何文件**；清理与否由维护者裁定。

## 1. 口径与命令

```powershell
cd D:\dam-release-3.4.10
git status --porcelain=v1 --untracked-files=all
```

测得（2026-12-15 22:40 许，复核于 2026-12-16）：
- tracked 改动（`git status --porcelain -uno`）：**0**；HEAD = `7044ba5127292cdbebab86b309c0a879b14c8483`（`release/3.4.10`）。
- 未跟踪：**1944 个文件 / 约 34.96 MB**；mtime 2026-12-14 04:24 至 2026-12-15 04:52。
- 扩展名分布：`.md` 837、`.json` 782、`.js` 319、`.jsonl` 4、无扩展 1、`.mjs` 1。

## 2. 分类

| 桶 | 文件数 | 内容 | 产生者 / 说明 |
|---|---:|---|---|
| `artifacts/**` | 1941 | 历史测试夹具、变异副本（lib/index.js 的变异化身）、dsh-home 合成夹具、推导/重绘测试输出 | 既有 smoke 套件运行生成；最大桶 `artifacts/_r4-p2b-fixtures` 1158 个。mtime 2026-12-14 04:24–2026-12-15 04:52 |
| `_r4-acceptance-fix-readonly/` | 2 | `handoff/documents/synthetic-fix-261111-0001.md`（383 B）、`handoff/event-store.json`（5123 B） | `tests/smoke/smoke-test-r4-acceptance-fix.mjs` 用字面量 `path.resolve('_r4-acceptance-fix-readonly')` 在 cwd 下写（套件先 rm 后重建） |
| `_index_testglobal.mjs` | 1 | 1,703,706 B / 31,240 行；sha256 前 16 `aae01ea2c5e17604` | `lib/index.js` 的副本 + 两行测试钩子（`globalThis.__DAM_TEST_ENGINE__` / `export const __testEngine`）；原 #606 cancel-http 套件硬依赖它（审查分支已改为套件自生成到 mkdtemp） |

## 3. 是否进入发布物

**不会。**
- `tools/release.mjs` 是显式白名单拷贝：`lib/`、`tests/`（排除 node_modules|bak）、`python/`、`skins`、`docs` 与 `.gitattributes, cordis.patch.yml, README*, LICENSE, notices.json, social-preview.html, .github, CHANGELOG.md, icon.svg, locale` 等；**没有** 任何拷贝 `artifacts`、`_r4-acceptance-fix-readonly`、`_index_testglobal.mjs` 的代码（全脚本对 `artifacts` 的 2 处引用是上游回流产物清单语义）。
- `package.json` 的 `files` 仅 `lib,python,skins,icon.svg,locale,cordis.patch.yml`。
- `.gitignore` 只忽略了 artifacts 下少数子路径（m7-* 等），不覆盖整个目录；所以它们仍显示为未跟踪。

## 4. 数据性质（抽查）

- 抽检未发现真实用户记忆内容指纹（对一段真实笔记特征串检索：0 命中）；均为合成夹具（`dsh-home`/`memory` 等合成目录；`synthetic-…` 文件名）。
- 少数文件提到真实本机路径（如 `C:\Users\JH Z\…`），是历史诊断/配置夹具引用，不是凭据。
- 不排除其中有旧的运行观察；若维护者要清理，建议先按「保留审计现场」或「整目录移到仓库外」处理，不要逐文件删。

## 5. 本轮处置

- **未删除、未提交、未 .gitignore 它们**；原样保留给维护者。
- 审查分支 `release/3.4.10-final-review` 上的 #606 cancel-http 套件已不依赖 `_index_testglobal.mjs`（自己生成临时副本），因此**可以**在不带这些未跟踪物的干净克隆上运行；但原候选分支 `release/3.4.10`（`7044ba51`）仍指向它，还需要并入审查修复才成立。
- 审查 worktree 在本轮两次全量后也生成了同型 1943 项未跟踪物（`artifacts` 1941 + `_r4-acceptance-fix-readonly` 2，未包含 `_index_testglobal.mjs`），属测试运行的正常副作用，未清。
- `run-smoke` 及官方发布步骤对未跟踪物的要求：`release.mjs` 白名单复制不受影响；但 `git add -A` 式提交会把它们带进 git，故不要在含这些未跟踪物的树上直接 `git add -A`。

## 6. 复算

```powershell
cd D:\dam-release-3.4.10
(git status --porcelain=v1 --untracked-files=all | Where-Object { $_ -match '^\?\?' }).Count     # 1944
git status --porcelain=v1 -uno | Measure-Object                                                   # 0
(Get-ChildItem artifacts -Recurse -File | Measure-Object Length -Sum).Sum                         # ~34.96MB
```
