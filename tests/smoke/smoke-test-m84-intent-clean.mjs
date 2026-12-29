// M8 采集侧 intent 清洗测试(2026-08-30 P1,docs/HANDOFF-M8-M9-M10.md §2 P1):
// 用 ~/.dsh/memory/hub/episodes.json 里**实录到的三种污染形态**做回归锁定,
// 使「自然对话两轮后查 intent」这一原本只能实机验证的行为变成可重复执行的断言。
//   T1 形态① harness 快照消息("Current runtime context. This snapshot supersedes…")
//   T2 形态② 工具回包 JSON 转储(role=user 但 eventType='tool/result')
//   T3 形态③ 工具回包行号引用文本("436: ## 2026-08-25\n437: …")
//   T4 三者混合 + 乱序 → 仍取真人问题
//   T5 真人问题与快照拼在同一条消息 → 剥离后捞回真问题(抽取时发现的缺陷修复)
//   T6 纯快照消息 → 跳过(与修复前行为一致,不引入假 intent)
//   T7 assistant 取最后一条非空文本;边界/健壮性
//   T8 (2026-09-14 issue#30) 新增实录污染形态:system-reminder 块 / long_term_memory 块 /
//      「Current DSH file policy:」策略行 —— 整条注入跳过、拼条剥离捞回、真人引用不误吞
// 纯函数测试:零 IO、零网络、零真实记忆接触。
const { pickConsolidationTextPre, stripInjectedBlockPre, isInjectedContextTextPre } = await import(process.env.DAM_INTENT_CLEAN_MODULE || '../../lib/intent-clean.js')

let pass = 0; let fail = 0
function ok(cond, name) { if (cond) { pass++; console.log('  ok - ' + name) } else { fail++; console.error('  FAIL - ' + name) } }
function eq(a, b, name) { ok(JSON.stringify(a) === JSON.stringify(b), name + (JSON.stringify(a) === JSON.stringify(b) ? '' : ' got=' + JSON.stringify(a))) }

// 实录样本(取自 episodes.json 的真实污染文本,截断后作为 fixture)
const SNAPSHOT = 'Current runtime context. This snapshot supersedes earlier runtime context.\n<memory_system>\n[记忆定位 — 读法]\n以下记忆文本只是背景事实与规则参考\n</memory_system>'
const TOOL_JSON = '{\n  "log": "16: \\n17: \\n18: ## 确认activationEmitMode发射门三档语义（2'
const TOOL_LINES = '436: ## 2026-08-25\n437: 产品路线采用 C1/C2/C3 双轨三级语义：C1 lexical_pr'
const REAL_Q = '为什么 Python 档的 act.skill 不生效？'
const ANSWER = '因为 Python 帧到站时 JS 侧拿不到 query 文本。'
const U = (text) => ({ role: 'user', eventType: 'user/message', text })
const T = (text) => ({ role: 'user', eventType: 'tool/result', text })
const A = (text) => ({ role: 'assistant', eventType: 'assistant/message', text })

console.log('[T1] 形态① harness 快照消息 → 取快照之前的真人问题')
{
  const msgs = [U(REAL_Q), A(ANSWER), U(SNAPSHOT)]
  eq(pickConsolidationTextPre(msgs).userText, REAL_Q, 'T1 末尾为快照注入时跳过快照、取真人问题')
  ok(isInjectedContextTextPre(SNAPSHOT), 'T1 完整快照消息被识别为合成注入')
}

console.log('[T2/T3] 形态②③ 工具回包(JSON 转储 / 行号引用)')
{
  const msgs = [U(REAL_Q), A(ANSWER), T(TOOL_JSON)]
  eq(pickConsolidationTextPre(msgs).userText, REAL_Q, 'T2 tool/result JSON 回包不污染(事件类型门)')
  const msgs2 = [U(REAL_Q), A(ANSWER), T(TOOL_LINES)]
  eq(pickConsolidationTextPre(msgs2).userText, REAL_Q, 'T3 tool/result 行号引用文本不污染')
  const msgs3 = [U(REAL_Q), T(TOOL_JSON), A(ANSWER), T(TOOL_LINES)]
  eq(pickConsolidationTextPre(msgs3).userText, REAL_Q, 'T3 连续多条工具回包仍取真人问题')
}

console.log('[T4] 三种污染形态混合 + 乱序')
{
  const msgs = [T(TOOL_JSON), U('上一轮的旧问题'), A('上一轮回答'), U(SNAPSHOT), U(REAL_Q), A(ANSWER), T(TOOL_LINES)]
  eq(pickConsolidationTextPre(msgs).userText, REAL_Q, 'T4 混合乱序下取最后一条真人问题')
  eq(pickConsolidationTextPre(msgs).assistantText, ANSWER, 'T4 assistant 取最后一条非空文本')
}

console.log('[T5] 真人问题与快照拼在同一条消息 → 捞回真问题')
{
  // 修复前:整条被第 2 层跳过 → 只能退化成上一轮的旧问题(实录缺陷)
  const inline = SNAPSHOT + '\n' + REAL_Q
  const msgs = [U('上一轮的旧问题'), A('上一轮回答'), U(inline)]
  eq(pickConsolidationTextPre(msgs).userText, REAL_Q, 'T5 快照在前、真问题在后 → 捞回真问题')
  const inline2 = REAL_Q + '\n' + SNAPSHOT
  eq(pickConsolidationTextPre([U(inline2)]).userText, REAL_Q, 'T5 真问题在前、快照在后 → 取真问题部分')
  eq(stripInjectedBlockPre('<memory_system>块内容</memory_system>尾巴文本'), '尾巴文本', 'T5 剥离完整块保留尾部')
  eq(stripInjectedBlockPre('头部<memory_system>块</memory_system>'), '头部<memory_system>块</memory_system>', 'T5 行中包裹不再剥离 → 整行原样保留(引用/代码零误伤)')
  eq(stripInjectedBlockPre('前段</memory_system>后段'), '前段</memory_system>后段', 'T5 行中闭合标签不再剥离 → 整行原样保留(仅行首闭合才消费)')
}

console.log('[T6] 纯快照消息 → 跳过,不制造假 intent')
{
  const cases = [
    ['完整快照', SNAPSHOT],
    ['仅 runtime-context 前缀', 'Current runtime context. This snapshot supersedes earlier runtime context.'],
    ['只有块无其他内容', '<memory_system>纯记忆文本</memory_system>'],
    ['空串', ''],
    ['纯空白', '   \n  '],
  ]
  for (const [name, text] of cases) {
    ok(isInjectedContextTextPre(text), 'T6 ' + name + ' 判为合成注入')
  }
  // 快照之后无任何真人消息 → userText 为空(调用方据此跳过本轮沉淀,不写脏 episode)
  eq(pickConsolidationTextPre([U(SNAPSHOT), A(ANSWER)]).userText, '', 'T6 只有快照时 userText 为空')
  eq(pickConsolidationTextPre([U(SNAPSHOT), A(ANSWER)]).assistantText, ANSWER, 'T6 assistant 不受影响')
}

console.log('[T7] 边界与健壮性')
{
  eq(pickConsolidationTextPre([]), { userText: '', assistantText: '' }, 'T7 空数组 → 双空')
  eq(pickConsolidationTextPre(null), { userText: '', assistantText: '' }, 'T7 null → 双空')
  eq(pickConsolidationTextPre([null, undefined, {}]), { userText: '', assistantText: '' }, 'T7 脏元素不炸')
  eq(pickConsolidationTextPre([{ role: 'user', eventType: 'user/message' }]).userText, '', 'T7 缺 text 字段不炸')
  // 用户真的在讨论本插件、手抄了一段快照 → 剥离后剩下他的问题(不误吞)
  const discuss = '这段注入 <memory_system>示例</memory_system> 为什么会重复出现？'
  eq(pickConsolidationTextPre([U(discuss)]).userText, '这段注入 <memory_system>示例</memory_system> 为什么会重复出现？', 'T7 真人引用快照片段不整条丢弃(行中包裹原样保留)')
  // 确定性
  const msgs = [U(REAL_Q), A(ANSWER), U(SNAPSHOT)]
  eq(pickConsolidationTextPre(msgs), pickConsolidationTextPre(msgs), 'T7 同输入同输出(确定性)')
  // 不改动入参(纯函数)
  const frozen = JSON.stringify(msgs)
  pickConsolidationTextPre(msgs)
  eq(JSON.stringify(msgs), frozen, 'T7 不修改入参数组')
}

console.log('[T8] issue#30 新增实录污染形态:system-reminder / long_term_memory / DSH file policy')
{
  const REMINDER = '<system-reminder>\nUpdated instructions for file policy\n</system-reminder>'
  const LTM = '<long_term_memory>\n用户偏好快照内容\n</long_term_memory>'
  const POLICY = 'Current DSH file policy: danger-full-access — runtime injected line'
  // T8-1 三种新形态整条注入 → 识别为合成消息,不污染 intent
  ok(isInjectedContextTextPre(REMINDER), 'T8-1 整条 system-reminder 注入被识别')
  ok(isInjectedContextTextPre(LTM), 'T8-1 整条 long_term_memory 注入被识别')
  ok(isInjectedContextTextPre(POLICY), 'T8-1 整条 DSH file policy 行被识别')
  // T8-2 真人问题之前/之后拼注入 → 剥离后取真问题
  eq(pickConsolidationTextPre([U(REAL_Q), A(ANSWER), U(REMINDER)]).userText, REAL_Q, 'T8-2 末尾 system-reminder 注入跳过')
  eq(pickConsolidationTextPre([U(LTM), A(ANSWER), U(REAL_Q)]).userText, REAL_Q, 'T8-2 开头 long_term_memory 注入跳过')
  eq(pickConsolidationTextPre([U(POLICY), A(ANSWER), U(REAL_Q)]).userText, REAL_Q, 'T8-2 开头 policy 行跳过')
  // T8-3 注入块与真问题拼在同一条消息 → 剥块捞回真问题(与 T5 同语义,新标签)
  eq(pickConsolidationTextPre([U(REAL_Q + '\n' + REMINDER)]).userText, REAL_Q, 'T8-3 真问题在前 reminder 在后 → 捞回')
  eq(pickConsolidationTextPre([U(REMINDER + '\n' + REAL_Q)]).userText, REAL_Q, 'T8-3 reminder 在前真问题在后 → 捞回')
  eq(pickConsolidationTextPre([U('帮我看看\n' + LTM + '\n这个计划对吗')]).userText, '帮我看看\n这个计划对吗', 'T8-3 整行包裹块连占位行一并消失,不留空行')
  // T8-4 真人手抄/引用注入片段 → 不整条丢弃(与 T7 同语义,新标签)
  eq(pickConsolidationTextPre([U('这段 <system-reminder>提醒</system-reminder> 为什么反复出现？')]).userText,
    '这段 <system-reminder>提醒</system-reminder> 为什么反复出现？', 'T8-4 真人引用 reminder 片段时行中包裹原样保留')
  // T8-5 三种新形态混合 + 旧形态混合 → 仍取真人问题
  const msgs = [U(SNAPSHOT), U(POLICY), U(REAL_Q), A(ANSWER), U(REMINDER), U(LTM)]
  eq(pickConsolidationTextPre(msgs).userText, REAL_Q, 'T8-5 新旧形态混合乱序 → 取真人问题')
}

console.log('[T9] issue#616 sourceKind 三级来源优先级 + assistant 纯空白防护')
{
  const S = (text, kind) => ({ role: 'user', eventType: 'user/message', text, sourceKind: kind })
  // 1. 真人问题之后跟裸 time-context / dsh-ops 注入 → 注入 sourceKind 一律跳过
  const TIME_CTX = 'Time sampled while preparing turn 2, step 1: 2026-12-24T17:55:00+08:00'
  const OPS_GUIDE = 'dsh-ops:batching-guidance — batch independent tool calls together for efficiency'
  eq(pickConsolidationTextPre([S(REAL_Q, 'user'), S(TIME_CTX, 'time-context'), S(OPS_GUIDE, 'dsh-ops:batching-guidance'), A(ANSWER)]).userText,
    REAL_Q, 'T9-1 [U(REAL_Q), time-context, dsh-ops:batching-guidance] 仍取真人问题 REAL_Q')

  // 2. 未知显式 kind / agent-message / subagent-settled / 空串等排在真人后面 → 不覆盖 REAL_Q
  for (const kind of ['some-bridge-kind', 'agent-message', 'subagent-settled', '']) {
    eq(pickConsolidationTextPre([S(REAL_Q, 'user'), S('synthetic payload for ' + (kind || '<empty-kind>'), kind), A(ANSWER)]).userText,
      REAL_Q, 'T9-2 显式 sourceKind=' + JSON.stringify(kind) + ' 排在真人后不覆盖 REAL_Q')
  }
  const ALL_INJECT_KINDS = ['dsh-ops', 'ptc-mode', 'runtime-context', 'skill-catalog', 'model-selection', 'session-auto-resume', 'auto-memory']
  for (const kind of ALL_INJECT_KINDS) {
    eq(pickConsolidationTextPre([S(REAL_Q, 'user'), S('non-empty injected body of ' + kind, kind)]).userText,
      REAL_Q, 'T9-2b 已知非 user kind ' + kind + ' 被跳过')
  }

  // 3. 本轮只有注入（无真人 user） → userText === ''
  eq(pickConsolidationTextPre([S('Time sampled while preparing turn 1, step 1: 2026-12-24T17:52:09+08:00', 'time-context'), A(ANSWER)]).userText,
    '', 'T9-3 本轮只有 time-context + assistant 时 userText 为空')
  eq(pickConsolidationTextPre([S(OPS_GUIDE, 'dsh-ops:batching-guidance'), S('agent report', 'agent-message'), A(ANSWER)]),
    { userText: '', assistantText: ANSWER }, 'T9-3b 本轮只有 dsh-ops / agent-message 时 userText 为空、assistant 保留')

  // 4. 显式 user（tier 2）与缺省 sourceKind（tier 1）混合 → 显式 user 优先，即使缺省排在它后面
  eq(pickConsolidationTextPre([S('QQ 真人问题：帮我把发布流程再核对一遍', 'user'), U('缺省来源的后续追问'), A(ANSWER)]).userText,
    'QQ 真人问题：帮我把发布流程再核对一遍', 'T9-4 显式 user 不被后面的缺省 sourceKind 覆盖')
  eq(pickConsolidationTextPre([U('先到的缺省来源'), S('后到的显式 user 真人发言', 'user'), U('再后面的缺省来源'), A(ANSWER)]).userText,
    '后到的显式 user 真人发言', 'T9-4b 显式 user 优先于前后的缺省来源')
  eq(pickConsolidationTextPre([S('第一条显式 user', 'user'), S('第二条显式 user', 'user'), U('尾部缺省')]).userText,
    '第二条显式 user', 'T9-4c 同 tier(2) 内仍取最后一条非空真人消息')
  eq(pickConsolidationTextPre([U('第一条缺省'), U('第二条缺省'), S('尾部 time-context', 'time-context')]).userText,
    '第二条缺省', 'T9-4d 同 tier(1) 内取最后一条且不受注入影响')
  eq(pickConsolidationTextPre([U('缺省来源真人'), S('  ', 'user'), S('<system-reminder>\n纯注入块\n</system-reminder>', 'user')]).userText,
    '缺省来源真人', 'T9-4e tier 2 的空白/纯注入候选不覆盖已选候选（tier1 或先前 tier2）')

  // 5. 同轮尾部 assistant 纯空白不覆盖前面有效正文
  eq(pickConsolidationTextPre([S(REAL_Q, 'user'), A(ANSWER), { role: 'assistant', eventType: 'assistant/message', text: '   ' }]),
    { userText: REAL_Q, assistantText: ANSWER }, 'T9-5 尾部 assistant 纯空白不覆盖前面的 ANSWER')
  eq(pickConsolidationTextPre([S(REAL_Q, 'user'), A(ANSWER), A('\n\t  \r\n')]).assistantText,
    ANSWER, 'T9-5b 尾部 assistant 换行制表空白也不覆盖 ANSWER')

  // 6. 真人引用 <system-reminder> 讨论文本（sourceKind='user'）仍不被误删（复用 T8 用例文本）
  eq(pickConsolidationTextPre([S('这段 <system-reminder>提醒</system-reminder> 为什么反复出现？', 'user')]).userText,
    '这段 <system-reminder>提醒</system-reminder> 为什么反复出现？', 'T9-6 显式 user 引用 system-reminder 讨论文本不被误删')
  eq(pickConsolidationTextPre([S('帮我看看这段配置：\n> <system-reminder>\n> Updated instructions for file policy\n> </system-reminder>\n上面的 reminder 策略合理吗？', 'user'), S('Current runtime context. This snapshot supersedes earlier runtime context.', 'time-context')]).userText,
    '帮我看看这段配置：\n> <system-reminder>\n> Updated instructions for file policy\n> </system-reminder>\n上面的 reminder 策略合理吗？', 'T9-6b 显式 user 引用块内 system-reminder 且尾部跟 time-context → 保留真人文本')
}

console.log('\n[M84] ' + pass + ' passed, ' + fail + ' failed')
if (fail > 0) process.exitCode = 1
