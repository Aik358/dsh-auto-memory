/**
 * injection-zones.js —— v4 注入面「一框三区」（批次 C-1）
 *
 * 设计依据：MASTER-PLAN §5.5 C-1（INJECTION-PLAN §2）。文档只给了一张表，没有给可执行判据，
 * 因此这里把「区」从**隐式约定**变成**显式契约**：
 *
 *   区 I 遵循区（compliance）：frame-head / frame-meta / frame-tail / rules-section / frame-inscription
 *     → **不参与裁剪、逐字节稳定**。「稳定」是可断言的性质：同一份 state 两次渲染，区 I 文本必须逐字节相等；
 *       且**任何**裁剪发生后，区 I 的文本仍必须与裁剪前逐字节相等。
 *   区 II 记忆区（memory）：每轮都可能变化的证据（Tier-0 目录 / 白板 / 账本 / 事件卡 / 日志 / 笔记…）
 *     → 按 `updatedAt` 倒序是**上游**的事（refresh 已保证），本模块只负责**统一淘汰序**（沿用 envelope 的
 *       priority：low → normal → must，同档内从尾部丢）。
 *   区 III 通道区（channel）：条件式提醒（水位 / 待办索取 / 日历 / 外部记忆 / 欢迎 / 账本指针 / 待审理）
 *     → **触发即清位，合计 ≤300 字符**。超了先丢本区最低优先级段（must 永不丢，与 envelope 同纪律）。
 *
 * 为什么单独成模块而不是改 memory-envelope.js：envelope 被 47 个套件用 `new Function` 抽取执行，
 * 且它的三条不变式（E1/E2/E3）已有 88 条断言在守。本模块是**信封之前的一趟纯预处理**：
 * 输入 `segs`、输出 `segs`，不碰 envelope 的输出格式 ⇒ 零回归面。
 *
 * S9 合规：零 IO、零依赖、纯函数、无网络、无 LLM、全同步。
 */

export const INJECTION_ZONES_VERSION = 'injection_zones_pre_v1'

/** 三区（顺序 = 渲染顺序，也 = 面板展示顺序） */
export const ZONES_PRE_V1 = Object.freeze(['compliance', 'memory', 'channel'])

/** 区 III 合计硬上限（MASTER-PLAN C-1 表：≤300 字符） */
export const CHANNEL_ZONE_MAX_CHARS = 300

/**
 * kind → 区 的唯一真源。
 *
 * ⚠ 新增注入段时**必须**在此登记：未登记的 kind 会 fail-safe 落到 `memory`（证据区，可被淘汰序正常处理），
 *   **不会**默认为 compliance —— 默认给「不可裁剪」待遇会让一个拼写错误变成永久豁免（fail-open）。
 *   代价是漏登记会少一层保护而不是多一层，方向正确。
 */
export const ZONE_BY_KIND_PRE_V1 = Object.freeze({
  // ── 区 I 遵循区（不可裁剪；改这些等于改契约） ──
  'frame-head': 'compliance',
  'frame-meta': 'compliance',
  'frame-tail': 'compliance',
  'rules-section': 'compliance',
  'frame-inscription': 'compliance',
  // ★★2026-10-28（交叉检验 §4 欠条 5）：`post-compact-notice`（「刚才压缩了」提示段）显式登记。
  //   归 compliance 而非 memory：它是**元信息**（告知模型上下文已被压缩），不是可检索证据；
  //   一旦被预算裁掉，模型就会误以为上下文完整 ⇒ 不主动 recall ⇒ 正是本段要防的失效。
  //   ⇒ 与 frame-head / frame-meta / frame-inscription 同区（不可裁剪）。
  //   ⚠️ 该段只在 `POST_COMPACT` 档产出，其余档位零字节 ⇒ 不给常态注入增加成本。
  'post-compact-notice': 'compliance',
  // ── 区 II 记忆区（每轮可变的证据） ──
  'tier0-catalog': 'memory',
  'whiteboard-plan': 'memory',
  'handoff-ledger': 'memory',
  'event-cards': 'memory',
  // ★v4-B1（2026-10-25）：`event-catalog`（T0 事件目录段，B1 接通注入）显式登记。
  //   ★为什么必须在**接通注入的同一次改动**里登记：B2 新增的结构守卫（smoke-test-v4-b2-zone-registry）
  //   会对「pushPart kind vs 登记表键」做差集 ⇒ 接了注入却不登记会**当场红**。这正是那个守卫的价值。
  //   ★为什么是 memory 不是 channel：区 III 硬上限只有 300，而 `water-advisory` 是 must 且独占 273–278，
  //   目录段放进去必被丢（Lead 实测）。memory 区走 memoryReferences 预算，有 memRefLimit(~9.9k) 兜底。
  'event-catalog': 'memory',
  // ★v4-B2（2026-10-25）：`user-portrait`（H5 用户画像段）此前**未登记**，靠 `zoneOfKindPre` 的
  //   fail-safe 兜到 'memory'。当前行为没错，但那是「靠默认值」——本文件头部自己写着：
  //   「未登记会 fail-safe 落到 memory ⇒ 漏登记会少一层保护」。一旦有人改 fail-safe 默认，
  //   该段会**静默变成不可裁剪**（从区 II 掉进无上限分区），而且没有任何断言会红。
  //   ⇒ 显式登记（与同为 otherDynamic bucket 的 event-cards 保持同一口径）。
  'user-portrait': 'memory',
  // ★★2026-10-27（B2 守卫实测抓到的**真缺陷**）：`semantic-recall`（长期关系记忆段，P3 新增）
  //   **从未登记**。它在 lib/index.js L10416 用双引号 pushPart，而 B2 套件的抽取正则只匹配
  //   单引号 ⇒ 一直没被抽到 ⇒ 漏登记从未暴露。
  //   本批修正正则后立刻红（`未登记: semantic-recall`）—— 这正是那个守卫的价值。
  //   归 `memory`（证据区）而非 channel：它是**情境化证据**（情感/共同经历），不是条件式提醒；
  //   与同为 otherDynamic bucket 的 `user-portrait` / `event-cards` 同口径。
  'semantic-recall': 'memory',
  // ★★2026-11-18（A1c · v4-B2 守卫抓到的真契约缺口）：`diagnostic`（P1 可选诊断摘要段，
  //   lib/index.js:13709 pushPart('otherDynamic','diagnostic', …, 'normal')；preview.js:167 同 key）
  //   **从未登记**。未登记 ⇒ fail-safe 落 'memory'，当前行为等价，但属「靠默认值」：
  //   一旦 fail-safe 改动会静默变不可裁剪且无断言会红。显式登记为 memory（证据区、可裁剪），
  //   不选 channel —— channel 上限 300 且 water-advisory(must) 独占 274，进 channel 会被每轮丢弃。
  'diagnostic': 'memory',
  'recent-logs': 'memory',
  'reflection': 'memory',
  'user-memory': 'memory',
  'project-notes': 'memory',
  'workspace-map': 'memory',
  // ── 区 III 通道区（条件式提醒；≤300） ──
  'water-advisory': 'channel',
  // 'inbox-unassigned-notice' 与 mem-legacy-upgrade 同因登记在 memory 区：channel 区 300 字符上限会被 water-advisory(must, ~274字) 独占，放 channel 必被丢。
  'inbox-unassigned-notice': 'memory',
  'calendar': 'channel',
  'external-memory': 'channel',
  'external-sessions': 'channel',
  'welcome-title': 'channel',
  'welcome-body': 'channel',
  'handoff-pointer': 'channel',
  'event-unarchived': 'channel',
  // ★v4-H3-C2（2026-10-25）：`mem-legacy-upgrade`（旧格式升级提醒段）显式登记。
  //
  // ★★2026-10-27 **从 channel 改到 memory**（用户裁定方案 A 的配套修复，实测驱动）：
  //   原登记为 channel 的理由是「实测段长 154 字符，≤200 上限，不会挤压 water-advisory」。
  //   但 10-27 用户要求文案补充「白板仍是旧版 + 两条迁移路径 + 强制汇报原话」后：
  //     · 段长 210+ 字符；而 channel 区上限 300，water-advisory 是 must 且独占 274
  //     ⇒ **余量仅 26 字符** ⇒ 本段**每轮必被淘汰**（实测：注入文本末尾恒定出现
  //       「通道区超出上限 300 字符 → 丢弃本区最低优先级的一段（mem-legacy-upgrade）」）。
  //     · 后果：用户永远看不到迁移提醒（这正是用户实报「白板还是旧样」的成因之一）。
  //
  //   为什么改 memory 而不是「把文案压到 26 字符内」：
  //     用户点名的五要素（局限/优势/触发时机/工具入口/派子代理）+ 新三要素
  //     （旧版说明/两条路径/汇报原话）**合计必然超过 26 字符** ⇒ 在 channel 区无解。
  //   为什么改 memory 是安全的：memory 区（证据区）无限额、按 priority 正常淘汰，
  //     本段 priority=normal ⇒ 仍会排在 must 之后，不会挤掉硬约束。
  //   ★这是**有意违背**原注释「为什么不是 memory」，不是笔误：
  //     原文理由是「段长 154 ≤ 200」，该前提在 10-27 已不成立。
  'mem-legacy-upgrade': 'memory',
  // ★★v4-U7（2026-10-25 Lead 批准方案 ii）：`memory_upgrade` 的完成/失败提醒段。
  //
  //   ★为什么与同为「提醒」的 `mem-legacy-upgrade` **不同区**（它在上一条，登记为 channel）——
  //     四条理由，前三条是实测数字（套件 v4-u7 会断言这些数字，文案变了断言就该红）：
  //     ① channel 区上限 300；`water-advisory` 是 **must** 且实测 **274**（title 18 + body 256）
  //        ⇒ 余量仅 **26 字符**。
  //     ② 实测：`water(278,must) + 任意 low 段(280)` 同处 channel ⇒ **low 段被丢**
  //        （enforceChannelCapPre 丢「最低优先级组的最后一段」，must 永不丢）。
  //     ③ 被丢的代价不同：legacy 段被丢下轮还在、只是催整理；
  //        done 段是「整理完成」的**唯一信号**，连续被丢 = 用户永远不知道整理完成了。
  //     ④ 段长上限 520（summary ≤400）> 300 ⇒ 进 channel **数学上必被丢**。
  //   ⇒ **有意与 mem-legacy-upgrade 不同区，不是笔误，勿改回。**
  'mem-upgrade-done': 'memory',
  'mem-upgrade-failed': 'memory',
  // ★v4-H3-D（2026-10-25）：`memory-usage`（记忆用途说明段，H3-D 新增）显式登记。
  //   ★为什么是 **memory** 不是 channel：它是**每轮都在的说明文**（不是条件提醒），
  //     与 rules-section / event-cards 同性质，属区 II 记忆区（走 memoryReferences 预算）。
  //   ★实测 344 字符，priority='normal'（预算紧时可裁，不挤压 must 的规则段）。
  'memory-usage': 'memory',
})

const ZONE_SET = new Set(ZONES_PRE_V1)
const ZONE_PRIORITY_RANK = Object.freeze({ low: 0, normal: 1, must: 2 })
const normPriority = (v) => (Object.prototype.hasOwnProperty.call(ZONE_PRIORITY_RANK, String(v)) ? String(v) : 'normal')

/** kind → 区（未登记 ⇒ 'memory'，理由见 ZONE_BY_KIND_PRE_V1 注释） */
export function zoneOfKindPre(kind) {
  const k = String(kind == null ? '' : kind)
  const z = ZONE_BY_KIND_PRE_V1[k]
  return ZONE_SET.has(z) ? z : 'memory'
}

/** 给每段附上 zone 字段（不改原对象，返回新数组） */
export function tagZonesPre(segs) {
  const list = Array.isArray(segs) ? segs : []
  return list.filter(Boolean).map((s) => ({
    bucket: s.bucket, kind: s.kind, text: String(s.text == null ? '' : s.text),
    priority: normPriority(s.priority), zone: zoneOfKindPre(s.kind),
  }))
}

/** 分区字符数账本 */
export function zoneCharsPre(segs) {
  const out = { compliance: 0, memory: 0, channel: 0, total: 0 }
  for (const s of tagZonesPre(segs)) { out[s.zone] += s.text.length; out.total += s.text.length }
  return out
}

/** 按区分组（保持输入顺序 ⇒ 渲染顺序不变） */
export function splitByZonePre(segs) {
  const out = { compliance: [], memory: [], channel: [] }
  for (const s of tagZonesPre(segs)) out[s.zone].push(s)
  return out
}

/**
 * 区 III 限额：超 `maxChars` 时**先丢本区最低优先级段**；同档内**从尾部丢**（与 envelope 同纪律）。
 * `must` 段**永不丢**（与 envelope 一致）—— 若全是 must 仍超限，如实报告超额，不牺牲硬性提醒。
 *
 * 返回：{ segs, dropped, degradations, ok }
 *   segs = 处理后的完整段落数组（**顺序不变**，只少了被丢的段）
 */
export function enforceChannelCapPre(segs, maxChars = CHANNEL_ZONE_MAX_CHARS) {
  const list = Array.isArray(segs) ? segs.filter(Boolean) : []
  const cap = Number.isFinite(Number(maxChars)) && Number(maxChars) >= 0 ? Math.floor(Number(maxChars)) : CHANNEL_ZONE_MAX_CHARS
  const dropped = []
  const degradations = []
  // ★关键：**保留调用方传入的原始段落对象**（不重新构造）。
  //   原因：调用方可能携带本模块不认识的字段（如团队段的 `priority: 6` 数字档），
  //   若在这里 tagZonesPre 重建一遍，会把不认识的 priority 归一成 'normal' ⇒ 静默改写上游语义。
  //   本模块只做「标记删除 + 原始顺序过滤」，绝不改写保留段的任何字段。
  const zoneOf = (seg) => zoneOfKindPre(seg && seg.kind)
  const prioOf = (seg) => normPriority(seg && seg.priority)
  const dead = new Set()
  const channelTotal = () => list.reduce((a, seg) => (zoneOf(seg) === 'channel' && !dead.has(seg) ? a + String(seg.text == null ? '' : seg.text).length : a), 0)
  for (;;) {
    if (channelTotal() <= cap) break
    const mine = list.filter((seg) => zoneOf(seg) === 'channel' && !dead.has(seg))
    const droppable = mine.filter((seg) => ZONE_PRIORITY_RANK[prioOf(seg)] < ZONE_PRIORITY_RANK.must)
    if (!droppable.length) {
      degradations.push({
        code: 'channel-over-cap-must', zone: 'channel', inject: true,
        text: '[降级] 通道区超出上限 ' + cap + ' 字符，但剩余 ' + mine.length + ' 段均为 must 级（不可丢）⇒ 本轮保留全部并如实报告超额 ' + (channelTotal() - cap) + ' 字符',
      })
      break
    }
    const minRank = Math.min(...droppable.map((seg) => ZONE_PRIORITY_RANK[prioOf(seg)]))
    const group = droppable.filter((seg) => ZONE_PRIORITY_RANK[prioOf(seg)] === minRank)
    const victim = group[group.length - 1]
    dead.add(victim)
    dropped.push({ bucket: victim.bucket, kind: victim.kind, chars: String(victim.text == null ? '' : victim.text).length, priority: prioOf(victim), zone: 'channel', reason: 'channel-over-cap-dropped' })
    degradations.push({
      code: 'channel-over-cap-dropped', zone: 'channel', inject: true,
      text: '[降级] 通道区超出上限 ' + cap + ' 字符 → 丢弃本区最低优先级的一段（' + victim.kind + '，priority=' + prioOf(victim) + '），未静默',
    })
  }
  return { segs: list.filter((seg) => !dead.has(seg)), dropped, degradations }
}
/**
 * 区 I 稳定性判据：裁剪前后，区 I 的 (kind,text) 序列**逐字节相等**。
 * 这是「不参与裁剪、逐字节稳定」的可执行定义 —— 不是「看起来没动」。
 */
export function complianceStablePre(before, after) {
  const pick = (segs) => tagZonesPre(segs).filter((s) => s.zone === 'compliance').map((s) => s.kind + '\u0000' + s.text)
  const a = pick(before), b = pick(after)
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

/** 汇总（供 meta/面板：一眼看清三区各花多少） */
export function zoneReportPre(segs, maxChars = CHANNEL_ZONE_MAX_CHARS) {
  const chars = zoneCharsPre(segs)
  return {
    version: INJECTION_ZONES_VERSION,
    chars,
    channelCap: maxChars,
    channelOver: Math.max(0, chars.channel - maxChars),
    unknownKinds: tagZonesPre(segs).filter((s) => !Object.prototype.hasOwnProperty.call(ZONE_BY_KIND_PRE_V1, s.kind)).map((s) => s.kind),
  }
}

export default { ZONES_PRE_V1, ZONE_BY_KIND_PRE_V1, CHANNEL_ZONE_MAX_CHARS, zoneOfKindPre, tagZonesPre, zoneCharsPre, splitByZonePre, enforceChannelCapPre, complianceStablePre, zoneReportPre }