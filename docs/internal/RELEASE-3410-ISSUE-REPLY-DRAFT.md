# 3.4.10 候选 · Issue 回复草稿（**仅是草稿，未发送**）

> 本文件由终审整理，供维护者在决定发布后**自行**核对并发送。**本轮没有向 GitHub 发过任何评论、没有关闭任何 Issue、没有 @ 任何人。** #602–#606 五条截至 2026-12-16 均为 `open`（#603 为 PR，`open`，`mergeable=true`）。
> 发送前请核对：① 发布是否真的完成（本候选 **未发布**，npm latest 仍 3.4.9，无 v3.4.10 tag）；② 是否已有改动/新评论；③ 文字里的“已验证 / 未验证”是否与最终发布版本一致。

## 通用前言（若五条逐一回复，可各自带一句）

> 这条是 `3.4.10` 候选（基于 `9de89105` / v3.4.9）里的改动。它已在本地候选上通过定向套件，但**当前尚未发布**（本地候选终审结论为 NOT RELEASE-READY），所以现在还不算“已修复发布”。下面是具体的落地情况与仍未验证的边界；等正式发布后欢迎再验证。

---

## #602（`[Bug] Semantic worker is killed by the watchdog while loading the embedding model…`，open，0 comments，报告者 nsonline）

```
感谢报告。这个现象在本候选里对应两处改动：

1) 冷启动回收：semantic worker 现在有独立的「按进程代」启动宽限（startupDeadlineMs=180s）与 startup-reclaim 回收码，首次加载 ONNX 模型不再被 5s 帧看门狗连续超时 kill；普通短请求仍按它自己的截止时间返回，没有抬高任何业务超时。
2) 空 switchId 守卫：idle 状态下 reportFailed 的空/缺失 switchId 不再累加 failed、不再覆盖 error、不再落盘（只有真实且匹配的 switchId 才记账），避免每次索引同步失败都写进一个不存在的切换。

本地验证：smoke-test-p2-delta-engine 33/0（删空 id 守卫的隔离变异为 30/3，红在 #602-A1）、smoke-test-sidecar-watchdog 136/0（单跑；全量并发时曾 FLAKY，串行重跑通过）、smoke-test-m70 92/0。
仍未验证：真实 bge-m3 int8 全量模型首次启动的耗时没有计时实测；“不再被 40s 截断”也没有做跨 40 秒窗口的时延实测（隔离套件用显式 coldStartTimeoutMs）。
```

## #603（PR `fix(carry): 接续材料去污染双通道…`，open，报告者/作者 Xu3Zhen1）

```
感谢这个 PR 和对退化文本的定位。3.4.10 候选纳入了这个方向的**有限折叠**版本（lib/degenerate-text.js）：只对「无附件的助手展示副本」做折叠，用户原文、附件与底层会话日志保持原样；长文本预算与不可折叠路径都有覆盖（smoke-test-issue603-limited-fold 8/0）。

需要明确的是：候选里的实现范围比原 PR 描述更窄（仅助手展示副本），这与原 PR 的「第2层/第3层接续材料折叠」不是逐字相同；最终发布前请以维护者复核的版本为准。
本地验证：上面那套；本轮未验证 Android/proot。
这是本地候选内容，尚未发布；不表示已经合入或关闭本 PR。
```

## #604（`[Bug] DSH 0.2.2-rc.5 移除了 subagents.list()…`，open，0 comments，报告者 Xu3Zhen1）

```
感谢报告和版本信息（DSH 0.2.2-rc.5 / host protocol 4 / dsh-auto-memory 9de89105）。3.4.10 候选针对这个兼容问题做了：
- 新增 lib/subagent-compat.js：runSubagentOutcomePre 与 runSubagent 共用 _promptKey + _runSubagentOnce(typed=true)；selectSubagentImplementationPre 取代裸 list()，不再因 list() 被移除而恒回落 spawn（多实现时不再 NO_PROVIDER）。
- 结算回执按类型区分：拒绝 / 无正文 / 超时 / 成功——blocked 或 refusal 不归档、不写笔记；可重试分支受次数与间隔限制；终态拒绝不重试；#582 的子代理初始任务仍放行，仅抑制发往中枢本体的结算通知。

本地验证：smoke-test-issue604-rc1-receipts 11/0、issue604-implementation-selection 9/0、maintain-typed-outcomes 9/0、issue604-rc1-native-contract PASS。
版本边界：本机 DSH Desktop 已由 0.3.0-rc.1 升到 0.3.0-rc.2；rc.2 上重测五个源码契约属性仍为 true；你报告的 0.2.2-rc.5 环境没有本机复现（不同宿主版本线），请以实际发布版的行为为准。
以上为 3.4.10 本地候选（尚未发布，npm latest 3.4.9）。
```

## #605（`[Feature] 希望增加开关：让记忆中枢后台静默运行…`，open，0 comments，报告者 842840076）

```
感谢建议。3.4.10 候选新增「静默工作台」开关：默认关闭；开启后只跳过「自动初始化确认」，不阻止后台任务，也不伪造 visibleAt——与您提到的“不要冒出来打扰、但继续后台工作”对齐；而 workbenchEnabled=false 仍然会停掉后台整理，不是本开关的替代。

本地验证：smoke-test-issue605-quiet-workbench 7/0；client-loadable 34/0（真执行 factory）；iter5-skin 通过。
未验证：Android/proot 上的工作台行为（Windows 结果不能替代）。
这是本地候选内容，尚未发布（npm latest 3.4.9）。
```

## #606（`[Bug][3.4.9] 迁移子代理能写事件却写不了白板…`，open，0 comments，报告者 A-Button）

```
感谢这份详细复现（插件 3.4.9 / DSH Web / 14 个工作区）。3.4.10 候选对此做了两件事：
1) PLAN 终态与取消：cancelUpgradeJobPre 与 _finishUpgradeJobLockedPre 共用同一 state 锁；每次 PLAN rename 重试前同步复核任务身份与取消状态；取消、显式失败与不可读状态（fail-closed 读）分开结算；「白板派生」只在稳定事件证据合格且任务仍在飞/父身份未换代/未取消时进行。
2) 新增取消入口 POST /api/dsh-auto-memory/upgrade-cancel（loopback，jobId 必填）——此前取消函数没有调用者。路由 87→88。
3) 迁移子代理写白板被 plan 预检与 hub 授权挡住的问题，也在同批 PLAN 派生/回执的改动中处理（本候选的工作区隔离白板派生路径）。

本地验证：smoke-test-issue606-host-plan-redraw 14/0、issue606-cancel-http 9/0（经真实注册路由打 HTTP 的隔离套件）；三组隔离变异（删取消闸/每次重试重检/空 switchId）均可让对应套件变红，还原后复绿。
未验证/边界：真 Desktop 宿主上的 upgrade-cancel HTTP 没做（鉴权限制，只有隔离 9/0 证据）；PLAN.md 与 upgrade-state.json 是两次独立原子写，之间的进程崩溃恢复未验证；Android/proot 未验证。
另外需要留意：3.4.9 上 task31-p0p2 / v4-h3-c1-c2-legacy 这两条测试本身在干净 3.4.9 上就 FAIL（与 #603 作者同轮 CI 记录一致），不要把它们当作本候选引入。
以上为本地候选内容，尚未发布（npm latest 3.4.9；无 v3.4.10 tag）。
```

---

## 发布后可用的简短收尾（可选，给维护者）

> 3.4.10 已发布：npm @a9i5k4/dsh-auto-memory@3.4.10，tag v3.4.10。请更新后复测；若仍有复现，请附版本号、宿主版本与日志另开或在本 Issue 回复。

**不要**在还没发布时发送上述任何内容；也不要因为本候选而关闭这些 Issue。
