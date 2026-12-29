# 投递校验矩阵 · 2026-11-24

**真机历史确认了同轮工具步误投全文。修前冻结树的 31 个相关套件全部通过。** 两者可以同时成立。旧运行时夹具在每个请求新开 turn 并直接设置真人待办，原来覆盖的是另一种输入序列。下文的本地结果绑定冻结树，修复后的宿主判档与界面列在最后的待验项。[现场报告](AUDIT-DELIVERY-TURN4-20261124.md) · [旧夹具](../../tests/smoke/smoke-test-delivery-policy-runtime.mjs#L139)

## 真机历史 · 宿主提交

直接从根会话读取原始事件。先按 `seq` 定位并核对 `step/start`，投递只认 `type=user/message`、`surfaceOp=append`、`data.source.kind=runtime-context`、`form=snapshot` 和 `source.sections` 里的**精确名称**。主段和 M6 分开取 `section.text`，各算 UTF-8 字节和 SHA-256。投递时刻取宿主事件时间。原始文字仅在内存中计算，报告保存计数和指纹。进一步判断段内是否真的含白板、账本或原文时，按该档的独立段边界和非空正文核对。日志或检索指引中出现 `PLAN.md`、`docs/...` 或 `memory_read(...)` 只属于该日志或指引，不另计成一次白板/账本投递。

| 根会话取样 | 主段 UTF-8 B | M6 UTF-8 B | 证据 |
|---|---:|---:|---|
| 第 4 轮第 1 步，真人 seq 534 | 沿用 4,820 | 沿用 0 | 上一快照 seq 526。534 的 source.kind 为 user，新增主段计数为 0 |
| 第 4 轮第 5 步，seq 609 | 103,467 | 0 | 主段 SHA-256 `63520d4eba20fb418e34a19e450dae1c25d2c3de16a743c3af4f1d7730a2f94a` |
| 第 4 轮第 30–67 步，列出的 8 次新增 | 每份 6,727 | 合计 15,528 | 主段 SHA 前 12 位均为 `29c812918143`。移除 M6 后按原序序列化其余全部命名段，8 份仅 1 个摘要 |
| 重启后第 6 轮第 1 步，seq 1929 | 5,038 | 3,211 | 真人输入 seq 1928。主段摘要 `f11bef834fba` |
| 第 6 轮第 2 步，seq 1936 | 102,691 | 0 | `step/start` 为 1935，当步没有新真人消息。主段摘要 `217d6c00f782` |
| 第 6 轮第 3 步，seq 1948 | 4,872 | 0 | `step/start` 为 1947。主段摘要 `453ec8437af5` |

按现场报告给出的第 4 轮 21 个新增序号逐一回读，主段合计 **215,649 B**，独立 M6 在 7 个序号中合计 **27,333 B**。第 30–67 步的后 7 次随命名段整组变化重复携带相同主段 **47,089 B**。这组总量只累加新增宿主消息中的两个段，计费量与模型对文本的实际注意程度不在这项计量内。[取样序号](AUDIT-DELIVERY-TURN4-20261124.md#全轮回放所列步骤区间内沿用同一运行时快照)

真机复算入口是 `session_event_read({session_id: 根会话ID, seq})`。对返回的原始事件应用以下判据。同名工具输出、日志里出现的段名、相对工程引用都通过来源筛选排除。第 6 轮的 `seq 1940` 实为 `tool/ptc-dispatch`，计数为零。

```js
function delivery(event) {
  const source = event.data?.source;
  if (event.type !== 'user/message' || event.surfaceOp !== 'append' ||
      source?.kind !== 'runtime-context' || source.form !== 'snapshot' ||
      !Array.isArray(source.sections)) return null;
  const bytes = name => {
    const section = source.sections.find(s => s.name === name);
    return section ? Buffer.byteLength(section.text, 'utf8') : 0;
  };
  return { main: bytes('dsh:auto-memory-pre'), m6: bytes('dsh:m6-reference-tail-pre') };
}
// 第 4 轮现场报告列出的新增序号。526 仅作上一快照对照。
const seqs = [555,570,588,609,625,697,719,735,813,831,907,919,931,945,1117,1125,1213,1231,1276,1292,1409];
```

## 本地冻结树 · 模块及交界

在 Windows 临时目录复制运行时、语言包、两套皮肤源和测试依赖，使用独立的 DSH_HOME 与用户目录。一条车道串行启动 31 个独立 Node 进程，逐个读取退出码和断言摘要。该树 HEAD 为 `35042f2a6bcd`，Node 为 `v24.18.0`，工作树入口文件 SHA-256 为 `45f15eb30effe69eb2afec6ee91baab5de7e2fe40cf056e46f9ff0dc79a0c0af`。修前未提交内容已随副本冻结。

| 环节 | 本地执行方式及测得行为 | 证据边界 |
|---|---|---|
| 配置读写、开关优先级 | 真配置路由在隔离磁盘执行保存、非法提交、清空和重读。缺 policy 时读旧字段，模式缺省 eventView。非法 mode 读时报告降级，用 eventView 在内存计算，保存时拒绝。显式 saved.enabled 优先于旧 injectEnabled。 | policy 的来源 `legacy`、投递模式 `legacy`、兼容内容档 `legacy` 是三个不同字段。[策略读器](../../lib/injection/policy-runtime.js#L7) |
| 模式与内容档 | 独立 API 探针跑三模式 × 八个源档（四个真人/运行档、压缩、工作区未就绪交接、挂机补偿、兼容），共 24 组。核对 `sourceTier` 与 `contentTier`、锁定源和预览 `hostObservation=unknown`。U3B 另外对三模式的空、普通、丰富语料跑真实渲染并对照冻结帧。 | legacy 取旧事件展示，eventView 取事件投影，units 才把模块策略、配额、表示选择接入单位组帧。默认模式的 workspaceMap 由旧段开关控制，已用冲突开关对照验证。[模式实现](../../lib/index.js#L10435) · [三模式基线](../../tests/smoke/smoke-test-batch3-closure-u3b.mjs#L125) · [旧段开关对照](../../tests/smoke/smoke-test-delivery-policy-runtime.mjs#L786) |
| 来源 → 候选 → 组成 | SR/RC 验证来源和缺失状态，RP/BD/EV 区分规则、白板、账本、事件及检查点，PJ 投影；unit adapters 绑定身份、视图与数量选择，FM 输出实际文字、保留段和计量。独立探针为 11 个模块分别提供唯一记号并逐个关闭，再读最终正文，见下表。 | `candidateAccount` 是备选。`deliveredAccount` 是组帧结果。二者离宿主提交还隔着宿主装配与去重。[投影](../../lib/injection/projection.js#L172) · [units 组成](../../lib/injection/unit-delivery.js#L486) · [最终帧计量](../../lib/injection/final-frame.js#L118) |
| 请求节奏和例外 | CA / runtime 覆盖 15/40、0/1、自定义阈值、真人水位、重复装配、首帧、压缩序号、交接与补偿。运行时比较不同配置时的真实返回正文；关后提醒、开后运行档及特殊帧各有对照。 | `15/40` 的单位是模型请求。旧夹具以新 turn 和手置待办驱动，同一 turn 内一次真人后持续工具步的判档须单独验证。纯 CA 的 grant 是独立判定结果，旧生产还有普通间隔和待办分支。[请求装配测试](../../tests/smoke/smoke-test-inject-frame-fidelity.mjs#L103) · [旧运行时入口](../../tests/smoke/smoke-test-delivery-policy-runtime.mjs#L139) |
| 分项预算、单位限额与整帧传输 | 既有测试给分项、优先级、表示降级、身份/家族配额、锁定源、整帧设置分别做正负例。独立 Unicode 样本 `留🧪` 占 3 JS 字符、7 B。硬字节上限 7 放行、6 拒绝；软目标 6 加容许 1 放行、容许 0 拒绝。旧实现硬拒绝后重试保留待消费水位。 | saved.transport 对 legacy/eventView 的主动态帧测量，units 将静态成本纳入组帧账并保留超额的锁定窗口。M6 独立。预览和实际 units 在同一 1 B 上限下会给出不同结果。[传输规则](../../lib/injection/policy-runtime.js#L53) · [units 锁定例外](../../lib/injection/unit-delivery.js#L503) · [拒绝与水位](../../tests/smoke/smoke-test-delivery-policy-runtime.mjs#L797) |
| 准备、定稿、通知记账 | 在内存注入有版本的 keep、omit 通知，成帧文字只含 keep。定稿选中 keep，首次提交写一次，同请求重试跳过，篡改 finalizedText 抛错。真实通知存储另测写失败、重试与同版本并发。 | 定稿中的宿主 retained 仍是 unknown。通知 CAS、投递诊断与渲染次数各有独立含义。[定稿与提交契约](../../lib/injection/notification.js#L125) |
| 静态纪律、主动态、M6 | 分别注册到 systemPrompt.section、主 context、独立尾注 context。M6-1/2/3 检查领取、冷却/过期、同 pre-step 再装配逐字节相同、seen 只记一次。关闭主动态的对照里静态仍有内容；M6 关后 section 字节稳定。 | 在 M6 客户端，`delivered` 发生在 renderTailFor 返回时。`seq 609/1936` 的真实 M6 名字均缺席；相对路径、规则文字里提到 M6 均不入账。[注册与渲染](../../lib/index.js#L25484) · [M6 运行时对照](../../tests/smoke/smoke-test-m63.mjs#L148) |
| 设置、预览、诊断 | 隔离后端运行真实 config/preview 路由。两套设置界面在 VM 中操作真实控件和保存分支，包含失败对照。预览给出 partial、unsupported 及 unknown，独立源/限额试验可明确地区分“算出了什么”与“提交了什么”。 | 这批结果覆盖修前设置行为；修后最近一步的档、原因、字节、去重状态须与根会话原始序号逐项对齐。[预览契约](../../lib/injection/preview.js#L44) · [修前设置页](../../skins/iter5/policy-settings.js#L619) |

## 独立黑盒 · 实际组帧和预算

探针从冻结树直接导入 `PRODUCER_IDS`、`validatePolicy`、`collectDeliveryEventUnitsPre`、`composeUnitDeliveryPre` 与 `previewDelivery`。每一轮先构造全开 `human_full` 策略，再构造恰好关闭一个模块的策略。规则用 user 层条目，白板和账本给带标题的正文，事件给 active 记录，画像同时给 accepted 和 mentioned，日历同时给当日和前日条目，其余五种来源给原生段。每个来源的识别串为 `@` + 模块名大写 + `!`。预览侧给各 module.view 对应的显式表示，画像仍用结构化条目。两侧读最终 text 判定出现和消失；对照同时检查两段锁定源在场、mentioned 与前一日日历缺席。两条通路各自完成 12 轮。

| 关闭的 producer | 全部仍出现的生产者个数：units / 预览 | units 动态 B | 预览 B |
|---|---|---:|---:|
| 全开 | 11 / 11 | 242 | 156 |
| rules | 10 / 10 | 225 | 147 |
| plan | 10 / 10 | 227 | 148 |
| handoff | 10 / 10 | 210 | 145 |
| events | 10 / 10 | 202 | 146 |
| portrait | 10 / 10 | 231 | 142 |
| semantic | 10 / 10 | 231 | 144 |
| calendar | 10 / 10 | 202 | 144 |
| externalMemory | 10 / 10 | 225 | 138 |
| workspaceMap | 10 / 10 | 227 | 140 |
| recentLogs | 10 / 10 | 229 | 142 |
| reflection | 10 / 10 | 229 | 142 |

`recentLogs` 和旧名 `logs` 对应同一生产者；maintenance 归 rules。`diagnostics` 另走脱敏代码摘要，`user-memory` / `project-notes` 是锁定源，各自单测。`semantic` 表示主动态帧中的来源，独立 `dsh:m6-reference-tail-pre` 由宿主命名段另算。[注册表](../../lib/injection/policy-v2.js#L79) · [脱敏摘要](../../lib/injection/diagnostics.js#L113)

<details><summary>复算上表的完整输入（Node ESM）</summary>

```js
import assert from 'node:assert/strict';
import { PRODUCER_IDS, validatePolicy, resolvePolicy } from './lib/injection/policy-v2.js';
import { collectDeliveryEventUnitsPre, composeUnitDeliveryPre } from './lib/injection/unit-delivery.js';
import { previewDelivery } from './lib/injection/preview.js';

const mark = id => '@' + id.toUpperCase() + '!';
const policyFor = off => validatePolicy({ schemaVersion: 2, presetId: 'human_full', deliveryMode: 'units',
  modules: Object.fromEntries(PRODUCER_IDS.map(k => [k, { enabled: k !== off }])) });
const at = Date.UTC(2026, 10, 22);
const portraitItems = [{ kind: 'preference', stage: 'accepted', text: mark('portrait') },
  { kind: 'state', stage: 'mentioned', text: '@MENTIONED!' }];
const sourceSnapshot = collectDeliveryEventUnitsPre({ now: at, portraitItems, events: [{
  id: 'evt_12345678', status: 'active', name: mark('events'), createdAt: at, updatedAt: at,
  sections: { goal: 'G' }, checkpoints: [],
}] });
const sources = { rules: { rules: [{ layer: 'user', text: mark('rules'), id: 'rule-id',
  revision: 'r0', entryIndex: 0, itemIndex: 0, segmentIndex: 0 }] },
  planText: '## goal\n' + mark('plan'), handoffText: '# H\n## 目标 [type:goal]\n' + mark('handoff'),
  today: '2026-11-22', calendarEntries: [
    { date: '2026-11-22', time: '10:00', quadrant: 'Q', title: mark('calendar'), done: false },
    { date: '2026-11-21', time: '10:00', quadrant: 'Q', title: '@YESTERDAY!', done: false },
  ] };
const parts = [['semantic-recall','semantic'],['external-memory','externalMemory'],['workspace-map','workspaceMap'],
  ['recent-logs','recentLogs'],['reflection','reflection'],['user-memory','u-lock'],['project-notes','p-lock']]
  .map(([kind, id]) => ({ kind, text: mark(id) }));
const pv = { ...Object.fromEntries(PRODUCER_IDS.map(id => [id, {
  representations: { [policyFor().modules[id].view]: mark(id) },
}])), userMemory: mark('u-lock'), projectNotes: mark('p-lock'), portraitItems };
for (const off of [undefined, ...PRODUCER_IDS]) {
  const policy = policyFor(off);
  const units = composeUnitDeliveryPre({ policy, phase: 'human_full', sourceSnapshot, sources, parts,
    staticText: 'STATIC', budgetChars: 20000 });
  const preview = previewDelivery({ policy, sources: pv });
  for (const text of [units.text, preview.text]) {
    assert.deepEqual(PRODUCER_IDS.filter(k => text.includes(mark(k))), PRODUCER_IDS.filter(k => k !== off));
    assert.ok(text.includes(mark('u-lock')) && text.includes(mark('p-lock')));
    assert.ok(!text.includes('@MENTIONED!') && !text.includes('@YESTERDAY!'));
  }
  assert.equal(preview.receipt.hostObservation, 'unknown');
  console.log(off ?? 'all', Buffer.byteLength(units.text), Buffer.byteLength(preview.text));
}
const cases = { human_full: 'human_full', human_slim: 'human_slim', run_full: 'run_full', run_slim: 'run_slim',
  post_compact: 'human_full', handoff_carry: 'human_full', hang_compensate: 'run_full', legacy: 'run_slim' };
for (const deliveryMode of ['legacy','eventView','units']) {
  const policy = validatePolicy({ schemaVersion: 2, presetId: 'human_full', deliveryMode });
  for (const [tier, expected] of Object.entries(cases)) {
    const resolved = resolvePolicy({ tier, overrides: policy });
    const { receipt } = previewDelivery({ policy, tier, sources: { userMemory: '个人🧪', projectNotes: '项目' } });
    assert.deepEqual([resolved.sourceTier, resolved.contentTier, receipt.contentTier, receipt.counts.lockedModules,
      receipt.status, receipt.hostObservation], [tier, expected, expected, 2, 'partial-preview', 'unknown']);
  }
}
```

</details>

两个可独立复跑的边界样本。将代码作为 ESM 从项目根目录执行，只使用合成文本，无需启动宿主、读取用户数据或加载测试夹具。

```js
import assert from 'node:assert/strict';
import { validatePolicy } from './lib/injection/policy-v2.js';
import { composeUnitDeliveryPre } from './lib/injection/unit-delivery.js';
import { composeFinalEnvelopePre } from './lib/injection/final-frame.js';
import { measureFrame } from './lib/injection/policy-runtime.js';
import { previewDelivery } from './lib/injection/preview.js';

const candidates = [
  { id: 'retained', kind: 'body', bucket: 'body', priority: 2, text: '留🧪' },
  { id: 'omitted', kind: 'body', bucket: 'body', priority: 1, text: '甲乙' },
];
const frame = composeFinalEnvelopePre({ tier: 'human_full', candidates,
  budgetPolicy: { mode: 'hard', capChars: 3, separator: '|' } });
assert.equal(frame.candidateAccount.total, 2);
assert.equal(frame.deliveredAccount.segments, 1);
assert.equal(frame.text, '留🧪');
assert.equal(frame.chars.bytes, 7);
for (const [strength, utf8Bytes, allowance, expected] of [
  ['hard', 7, 0, true], ['hard', 6, 0, false], ['soft', 6, 1, true], ['soft', 6, 0, false],
]) {
  const measured = measureFrame(frame.text, { strength, jsChars: 3, utf8Bytes,
    ...(strength === 'soft' ? { overflowAllowance: { utf8Bytes: allowance } } : {}) });
  assert.equal(measured.ok, expected);
}
const policy = validatePolicy({ schemaVersion: 2, presetId: 'human_full', deliveryMode: 'units',
  transport: { strength: 'hard', utf8Bytes: 1 } });
const sources = { userMemory: '个人🧪', projectNotes: '项目' };
const parts = [{ kind: 'user-memory', text: sources.userMemory },
  { kind: 'project-notes', text: sources.projectNotes }, { kind: 'recent-logs', text: 'optional-marker' }];
const result = composeUnitDeliveryPre({ policy, phase: 'human_full', parts, staticText: '静态', budgetChars: 80 });
assert.ok(result.text.includes(sources.userMemory) && result.text.includes(sources.projectNotes));
assert.ok(!result.text.includes('optional-marker'));
assert.deepEqual([result.receipt.dynamicCost.utf8Bytes, result.receipt.staticCost.utf8Bytes,
  result.receipt.cost.utf8Bytes, result.receipt.budgetOvercommit, result.receipt.m6Included], [18, 6, 24, true, false]);
const preview = previewDelivery({ policy, sources });
assert.deepEqual([preview.text, preview.receipt.status, preview.receipt.hostObservation],
  ['', 'unfulfillable-preview', 'unknown']);
```

## 可复跑的定向套件

以下为 31 个实际执行的脚本后缀，均以 `tests/smoke/smoke-test-` 开头、`.mjs` 结尾。每个单进程退出 0，PASS 31 / FAIL 0。各套件打印的断言单位不同，未把 Node 子测试、脚本断言和套件个数相加。例：policy-runtime 17 个 Node 测试，settings-backend 13 个，settings-ui 32 个守卫，closure-u3b 19 个 Node 测试，m63 29 个断言。

```text
delivery-policy-v2 delivery-cadence-contract delivery-diagnostics delivery-settings-backend delivery-settings-ui delivery-policy-runtime
batch3-contract batch3-sources batch3-rules-render batch3-events batch3-cadence-projection batch3-ca-adapter batch3-rp-adapter batch3-bd-adapter batch3-cb batch3-event-frame batch3-final-frame
batch3-unit-policy batch3-unit-adapters batch3-unit-shadow batch3-closure-u3b batch3-closure-ev batch3-notification-store
inject-frame-fidelity tiered-cadence-runtime context-observer m61 m62 m63 batch-y-frontend v5-p6-r4-scope-filter
```

复算时把以上名字填入隔离源码副本的命令 `node tests/smoke/smoke-test-<name>.mjs`。副本使用工作树原始字节，包含 `lib`、`locale`、`skins`、`python`、`tools`、`tests/lib`、`tests/fixtures` 及上述脚本。历史对照的 git show 读取原仓 .git。将进程的 `DSH_HOME`、`USERPROFILE`、`HOME` 分别指向临时空目录。文件集摘要对排序后的每个斜杠相对路径拼接 `路径 + 空格 + 文件SHA256小写十六进制 + LF`，再取整串 UTF-8 的 SHA-256。

| 文件集 | 原始字节指纹 SHA-256 |
|---|---|
| 以上 31 个测试 | `c9966b9c380abf90ad12d29481d43a74fe7eeeab513efcacfaa49849e9abd8c7` |
| 35 个产品文件，`lib/injection/*.js` 及下列 8 个文件 | `bd015ca827cd94738acc8e71cba78ea44b374cbce825c2dce924780df30dc32c` |

8 个文件为 `lib/index.js`、`lib/client.js`、`lib/context-host.js`、`lib/activation-host.js`、`lib/activation-inbox.js`、`skins/iter5/policy-settings.js`、`skins/iter5/settings-copy.js`、`skins/legacy/iter5-325.js.frozen`。

## 未测 · 修后宿主验收

修前另有两个边界已能定位。正常 40/15 时，同一 turn 中第二次真人插话曾复用上一步全文。把 fullGap 设置为 0 后，旧真人待办也可影响后续代理请求。压缩提示开关和实际重建分别观察。现场报告的隔离对照关闭旧 `snapshotReinjectOnCompact` 后仍能重建全文，隐藏了提示。runtime 套件在旧开关开着、仅把 saved.triggers.postCompact 设为 off 时同样得到两份完整帧。[历史隔离对照](AUDIT-DELIVERY-TURN4-20261124.md#额外复现不是第-4-轮第-5-步的原因) · [预览触发字段对照](../../tests/smoke/smoke-test-delivery-policy-runtime.mjs#L777)

1. 新判档套件由 cadence-audit 独立编写。修后先比对同 turn 真人首步、同一请求两次装配、其后至少 45 个空工具步和中途真人插话。检查实际第二次装配返回的命名段形态；每个普通无人步应得到关闭后短提醒，中插真人重新按真人节奏，Run 开作正对照。压缩、交接、冷首帧、挂机补偿、水位和 gap=0 单独驱动，以保留各自优先级。
2. 宿主重启加载修复后，按上述真实事件选择器抽样。记录每个请求的轮/步、新真人事实、实际主/M6 字节、是否新增快照、沿用来源及原因。首次尚无历史快照或缺少宿主证据时标记未知。M6 增删要特别核对其余命名段是否一致。未对修后进程、重新装载的实际设置页面或服务端计费做测量。
3. 最近一步 UI 的观测值与同一会话、同一步实际 `source.sections` 交叉核对。改草稿预览场景时应只改变模拟结果。两套皮肤各走保存成功、失败和缺少宿主观测三条路径。同一次装配返回非空与收到宿主 append 需要分别记录。

## 修后工作树独立复跑 · 2026-11-24 16:43（UTC+8）

16:43:28 冻结工作树，HEAD 为 `35042f2a6bcd3db8cfd4708918b568259672d9b2`，Node 为 `v24.18.0`。原清单中的 28 个分配套件各在独立进程中串行运行，**PASS 28 / FAIL 0，24.171 秒**。task-4 负责另外三个套件 `delivery-policy-runtime`、`inject-frame-fidelity`、`tiered-cadence-runtime`。此次内部读数包括节奏契约 11 个 Node 测试、诊断 19 个、设置后端 13 个、U3B 组帧 19 个、设置 UI 32 个守卫，以及 M6-1/2/3 各 69、55、29 个断言。

从此报告原文提取两段以 `import assert` 开头的 ESM，保留源码和末尾单个 LF，各自用 Node 执行，**2/2 退出 0**。首段验证全开时 11 个生产者都出现，逐个关闭时仅余其余 10 个，同时验证三模式 × 八个档位的 24 组组合。12 行字节输出逐项复现上表，全开时 units 242 B、预览 156 B，关闭 events 时分别为 202 B、146 B。stdout 的 LF 归一化结果 203 B，SHA-256 为 `96050c3883a743236666a1303cf5ad7a6352fd69ecb649657ae25e7ba39992cd`。第二段验证 2 个候选保留 1 段，3 个 JS 字符占 7 B，硬上限与软容许量有四组边界。在 1 B 上限下，units 的锁定窗口仍为动态 18 B，加静态 6 B 共 24 B，`budgetOvercommit=true`。同一输入的预览报告 `unfulfillable-preview`，宿主观测为 `unknown`。

| 本次冻结样本 | SHA-256 |
|---|---|
| 28 个定向测试文件，排序和字节规则同上 | `65a73922f73e46c70cf3801b89394589d5e43a2fae72d191bc58dfae98143f04` |
| 36 个产品文件，含新增 request-scope 模块，沿用上文产品文件集规则 | `571de990026728ff61969cb76d619b666f6def6475fd203e80f9c732630f8d82` |
| `lib/index.js` | `ea0174e451ef2f3d7f0d0a80aea3e085855a8d0e5d8a07a9986630984c4fc15b` |
| `lib/injection/request-scope.js` | `436ca58e69355e18b15aa6e980e8cc28369431502dcb543dfcbf8512d38f6969` |
| ESM 一，3,577 B | `e57335f13f230899c3ab07437d05be82e79618ae177ac3500af9ee3fc66e979c` |
| ESM 二，2,306 B | `78895aefdbf117d3830ba0f33a723d5c4b721e003bd0321d328116ec42a9804e` |

本节对应上述冻结树的本地复跑。修后宿主提交与最近一步设置页的核对仍按上文真机验收项执行。

## 判档修复与最终验收

入口原始字节 SHA-256 为 `05fb49c27a6c516fc2e33484ddcc02073656243e7a7f7558eebd36056fa55bc7`，请求识别模块为 `d9c4ad627ba241dac66582afbfe31466e4d209d7cf37e7f7d203da4be1953cde`。本次在最终工作树逐套运行 65 个 smoke 脚本和一次文档校验，66 项退出码均为 0。每个子进程各有独立的临时 HOME。测试集按路径排序后，将“路径、空格、文件 SHA-256”以 LF 连接，摘要为 `db766c619756061783f88837d077b495a88da45e0378467f23015fdaa9d441f8`。另核过实际模块导入、源码语法和 git 空白检查，入口保留 27 个导出。

同样的 17 个宿主装配用例在修前为 4 项通过、13 项失败，修后为 17 项通过。另有 3 个用例直接校验请求键、真假人来源和宿主替换过的命名段。将历史真人继承、跨请求全文复用、预备装配提前写入分别放回隔离副本，分别检出了 11、12、4 项失败。

| 场景 | 修后实际输出 |
|---|---|
| Run 关，真人发言后跟 45 个同轮工具请求 | 45 次返回运行提醒，宿主按命名段去重后新增主提醒 1 次。真人中途继续发言时，准入的精简正文含真人事件。 |
| 按真实第 1–4 轮的真人到达位置回放，记忆正文用隔离夹具 | 第 4 轮 67 个请求。第 1 步有真人，按普通 40 步门槛给全文。其余 66 个请求均为运行提醒，第 5 步沿用提醒。此次回放只取输入位置，使用可控内容和水位。 |
| 水位、压缩、首步交接、0 间隔、纯代理与混合输入 | 验证真实注册的 pre-step 和主段渲染。压缩前已有的摘要只建基线，新压缩在准入时触发一次。旧设置 snapshotReinjectOnCompact=false 时普通请求走原档位。 |
| 运行中收到 M6 或一次性通知 | 独立 M6 与主记忆各有命名段。已在预备装配观测到的唤回，以及两次装配之间新到的通知，都能在对应准入阶段读到。 |

复跑以上请求测试可用 `node --test tests/smoke/smoke-test-delivery-request-tier.mjs tests/smoke/smoke-test-delivery-request-scope.mjs`。[装配用例](../../tests/smoke/smoke-test-delivery-request-tier.mjs) · [请求边界](../../lib/injection/request-scope.js)

**仍需单独处理的投递行为**

- 普通 Run 关闭后，提醒包含维护指引与铭文。第 4 轮历史样本为 6,727 UTF-8 字节。M6 的增删仍可能使宿主重发整组命名段。
- units 模式将静态与动态一起计入预算。在 8,000 JS 字符上限、134 字符的模拟工作区名下，原版和修后都省略了整个运行提醒。该组静态成本 4,328 字符，动态结果 0 字节。功能回归使用固定模拟工作区，以便用同一内容验证判档。
- 预览给出假定场景的组帧结果。前文的 1 B 硬预算样本仍显示预览与 units 实际锁定内容存在差异。当前设置页仍显示 15/40 的共享模型请求节奏。

**桌面验收**

当前桌面进程启动于本次修复之前。重启加载更新后，在现有 Run 关闭配置中发起一个含连续工具步骤的任务。对照同一轮的首条真人输入和随后的工具步骤，读取实际提交的 dsh:auto-memory-pre 与 dsh:m6-reference-tail-pre 两段。首步按真人规则，普通工具步只出现或沿用运行提醒，中途插话再进入真人档。自动唤回字节和主段字节分别核验。

<details><summary>最终复验的 65 个 smoke 脚本</summary>

以下为 tests/smoke/ 下的脚本后缀，基础脚本为 smoke-test.mjs。另执行 tools/verify-docs.mjs。

```text
(基础 smoke-test)
a09-compaction-inherit
a11-tier0-status-filter
a12-tier0-exclude
a13-inject-seg-chars
batch-y-frontend
batch3-bd-adapter
batch3-ca-adapter
batch3-cadence-projection
batch3-cb
batch3-closure-co
batch3-closure-ev
batch3-closure-u3b
batch3-contract
batch3-event-frame
batch3-events
batch3-final-frame
batch3-notification-store
batch3-rp-adapter
batch3-rules-render
batch3-sources
batch3-unit-adapters
batch3-unit-policy
batch3-unit-shadow
c5-tier-inject
cold-start-prewarm
cold-start-ready
context-observer
delivery-cadence-contract
delivery-diagnostics
delivery-policy-runtime
delivery-policy-v2
delivery-request-scope
delivery-request-tier
delivery-settings-backend
delivery-settings-ui
human-turn-grant
inj3-same-turn-dedup
inj4-slim-throttle
inj5-step-cadence
inject-frame-fidelity
issue349-water-window-cache
issue363-request-admission
m61
m62
m63
m83-skill-packet
m84-intent-clean
memory-recall-quote
p0-4d-inject-exclude
p6a-rules-layer
r0-recall-availability
r26-cross-layer
tier0-catalog
tiered-branches
tiered-cadence-runtime
v4-c3-inject-segments
v5-p1-inject-throttle
v5-p2-water-pct
v5-p3-tier-content
v5-p4-content-tier
v5-p5-tier-plan-real
v5-p6-r4-scope-filter
water-pct-tier
water-window
```

</details>

