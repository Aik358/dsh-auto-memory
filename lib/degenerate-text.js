/**
 * 退化文本折叠 · P4-1（memory_degenerate_text_pre_v1）
 *
 * 问题（用户 2026-12-10 报）：模型偶发把**循环复读文本与思考腔**混进正文输出。这些内容不在记忆里，
 *   但在**会话上下文**里；接续（carry）时第 2 层「近期线程」是**原文切片**，于是复读块被逐字带到新会话，
 *   既浪费预算，又会把退化文风当示范（新会话跟着复读）。实测样本：同一会话里 `**执行**。` / `**时间**：23:30。`
 *   交替重复 20+ 次，占满单条 700 字上限。
 *
 * 为什么不能直接用既有 `detectStutter`：它只覆盖 ①英文单词复读 ②**单 token** 周期复读 ③CJK **单字**≥5 连读。
 *   `\w` 在 JS 里不含汉字 ⇒「执行」这种**CJK 多字 token** 的周期复读全部漏掉，而这正是实测形态。
 *   本模块补的是**块级/短语级周期**：把「重复单元」从 token 提升到任意长度片段（1..400 字）。
 *
 * 判据取向：**折叠而不是删除** —— 保留第 1 次出现 + 标注重复次数，信息（含「模型在这里退化了」这一事实）不丢。
 * 纯函数、零 IO、零依赖、全同步。无损回退：检测不到周期时逐字节原样返回。
 * 有意**不**处理「单字符重复」（`xxxx…`/`-----`）：那属既有 scrub/写入门的职责，本模块不改变其长度语义。
 */

export const DEGENERATE_TEXT_VERSION = 'memory_degenerate_text_pre_v1'

/** 折叠后插入的标注（可被断言）。 */
export const REPEAT_COLLAPSED_MARK = '…（同一段重复 '

/** 判定参数默认值（保守：至少 3 次重复、且重复部分占全文 ≥55% 才算退化）。 */
export const REPEAT_DEFAULTS = Object.freeze({ minRepeats: 3, minPeriod: 6, maxPeriod: 400, minCoverage: 0.55, minUnitDistinct: 2 })

/** 单元必须含**结构**（换行或 CJK/日文假名）才算退化。理由：中文模型的复读块天然带换行/汉字；
 *  而纯 ASCII 无分隔重复（填充串、hex、base64 片段）也可能是**有意的**内容，折叠它会改变长度语义
 *  （实测：上游 smoke-test-la5 用 `'FILLER'.repeat(360)` 造 >2000 字长请求，折叠后目标文本提前可见 ⇒ 判据红）。 */
export function isStructuredUnitPre(unit) {
  const s = String(unit == null ? '' : unit)
  return /[\n\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(s)
}

/**
 * 找出文本里最大的**周期重复块**。
 *
 * 做法：枚举周期 p（minPeriod..maxPeriod），对每个 p 检查 text 是否近似 = 前一个块重复 k 次。
 * 取「覆盖字符数最多」的候选（最贪心、最能说明问题）。返回 null 表示未发现退化。
 *
 * @param {string} text
 * @param {{minRepeats?:number,minPeriod?:number,maxPeriod?:number,minCoverage?:number}} [opts]
 * @returns {{period:number, repeats:number, unit:string, covered:number, start:number, end:number}|null}
 */
export function findRepeatCyclePre(text, opts = {}) {
  const s = String(text == null ? '' : text)
  const cfg = opts && typeof opts === 'object' ? opts : {}
  const minRepeats = Number(cfg.minRepeats) > 0 ? Number(cfg.minRepeats) : REPEAT_DEFAULTS.minRepeats
  const minPeriod = Number(cfg.minPeriod) > 0 ? Number(cfg.minPeriod) : REPEAT_DEFAULTS.minPeriod
  const maxPeriod = Number(cfg.maxPeriod) > 0 ? Number(cfg.maxPeriod) : REPEAT_DEFAULTS.maxPeriod
  const minCoverage = Number(cfg.minCoverage) > 0 ? Number(cfg.minCoverage) : REPEAT_DEFAULTS.minCoverage
  // ★单元必须**有字符多样性**：否则 'xxxx…'（填充串）、'-----'（分隔线）这类「单字符重复」也会被判退化并折叠，
  //   而那类串本来就由既有的 scrubJunkLines / 写入门处理，不该在本模块里改变其长度语义（会打破上游既有判据）。
  const minUnitDistinct = Number(cfg.minUnitDistinct) > 0 ? Number(cfg.minUnitDistinct) : REPEAT_DEFAULTS.minUnitDistinct
  if (s.length < minPeriod * minRepeats) return null
  let best = null
  const pMax = Math.min(maxPeriod, Math.floor(s.length / minRepeats))
  for (let p = minPeriod; p <= pMax; p++) {
    const unit = s.slice(0, p)
    // 从起点开始连续比较同一单元：一次比对就能判定「整段是否为 unit 的重复」或「从某处开始重复」
    let i = 0, reps = 0
    while (i + p <= s.length && s.substr(i, p) === unit) { reps++; i += p }
    if (reps >= minRepeats) {
      const covered = reps * p
      if (covered / s.length >= minCoverage && new Set(unit).size >= minUnitDistinct && isStructuredUnitPre(unit) && (!best || covered > best.covered)) {
        best = { period: p, repeats: reps, unit, covered, start: 0, end: covered }
      }
    }
  }
  if (best) return best
  // 起点不在 0 的情况（前面有正常内容）：从每个位置试，但只在「覆盖后半段」时采信，避免误伤
  for (let start = 1; start < s.length - minPeriod * minRepeats; start++) {
    const pMax2 = Math.min(maxPeriod, Math.floor((s.length - start) / minRepeats))
    for (let p = minPeriod; p <= pMax2; p++) {
      const unit = s.slice(start, start + p)
      let i = start, reps = 0
      while (i + p <= s.length && s.substr(i, p) === unit) { reps++; i += p }
      if (reps >= minRepeats) {
        const covered = reps * p
        if (covered / s.length >= minCoverage && new Set(unit).size >= minUnitDistinct && isStructuredUnitPre(unit) && (!best || covered > best.covered)) {
          best = { period: p, repeats: reps, unit, covered, start, end: i }
        }
      }
    }
  }
  return best
}

/**
 * 折叠周期重复：保留**第 1 次**出现 + 一行标注，其余删掉。
 *
 * @returns {{text:string, collapsed:boolean, repeats:number, saved:number}}
 */
export function collapseRepetitionPre(text, opts = {}) {
  const s = String(text == null ? '' : text)
  const hit = findRepeatCyclePre(s, opts)
  if (!hit) return { text: s, collapsed: false, repeats: 0, saved: 0 }
  const head = s.slice(0, hit.start) + hit.unit
  const mark = REPEAT_COLLAPSED_MARK + hit.repeats + ' 次，已折叠；首段保留）'
  // 尾部残留的「半个周期」（重复块没整除全串时的尾巴）也一并丢：它对读者无新增信息。
  let tail = s.slice(hit.end)
  if (tail && tail.length < hit.unit.length && hit.unit.startsWith(tail)) tail = ''
  const out = head + mark + tail
  return { text: out, collapsed: true, repeats: hit.repeats, saved: s.length - out.length }
}

/**
 * 低信息密度判定：唯一行占比过低 ⇒ 这段基本没有新信息（用于「消息级」筛选，不作为删除依据）。
 * @returns {number} 0..1，越低越退化
 */
export function uniqueLineRatioPre(text) {
  const lines = String(text == null ? '' : text).split('\n').map((x) => x.trim()).filter(Boolean)
  if (!lines.length) return 1
  return new Set(lines).size / lines.length
}