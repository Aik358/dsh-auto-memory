/**
 * marker-strip —— 接续搬运时的**协议标记折叠**（与 degenerate-text 同族的兄弟模块）。
 *
 * 缺陷通道（TTA 两月扫描定位）：模型偶发把协议标记写进 reasoning / 正文 / toolArgs；
 *   而接续材料第 2 层「近期线程」与第 3 层「完整转写」是**原文切片** ⇒ 标记被逐字搬进新会话，
 *   新会话继续模仿（自催化）。本模块只在**搬运时**折叠，不改已落盘转写（那是证据）。
 *
 * 纪律（与 degenerate-text 逐条一致）：
 *   ① 折叠不删除：保留首段 + 一行标注（「…（此处 N 处协议标记已折叠）」），让「模型在此退化过」不丢；
 *   ② 无损回退：检测不到标记 ⇒ 逐字节原样返回；
 *   ③ 纯函数 · 零 IO · 零依赖 · 全同步；
 *   ④ 代码块/行内代码/引号内的同名 token **不误伤**（文档里正当地讨论标记是最常见的假阳源）；
 *   ⑤ 不新增配置项 / 依赖 / 状态。
 *
 * 标记族（三类，判据分别可断言）：
 *   A. DSML 三字标记：由 U+FF5C（全角竖线）或其 ASCII 变体分隔、成对尖括号包裹；含**无空格形态**；
 *   B. 闭合标签尾巴：斜杠 + 标签名收尾（description / analysis / thinking），**无对应开标签**；
 *   C. 残片：只出现闭合标签、或只出现前后半截。
 */

export const MARKER_STRIP_VERSION = 'memory_marker_strip_pre_v1'

/** 折叠标注（一行，人可读；N 由调用处填） */
export const MARKER_FOLD_PREFIX = '…（此处 '
export const MARKER_FOLD_SUFFIX = ' 处协议标记已折叠）'

/** U+FF5C 全角竖线（用码点构造：源码里不出现肉眼可见的标记字符，避免「记录即示范」） */
const FULL_BAR = String.fromCharCode(0xff5c)
const BAR_CLASS = '[' + FULL_BAR + '|]'
/** 协议前缀（三字母，用码点构造，同上） */
const PROTO = String.fromCharCode(68, 83, 77, 76)
/** 闭合标签尾巴涉及的标签名（只认这三个） */
const TAIL_TAGS = ['description', 'analysis', 'thinking']

/** 受保护区：围栏代码块 / 行内代码 / 单双引号与中文引号包裹片段（文档里正当讨论标记的情形） */
const PROTECTED_RE = /```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]{1,400}`|"[^"\n]{1,400}"|'[^'\n]{1,400}'|“[^”\n]{1,400}”|‘[^’\n]{1,400}’/g

function buildRules() {
  return [
    // A 成对尖括号 + 竖线分隔（可带斜杠、可无空格：标签后紧跟参数）
    { family: 'dsmlTag', re: new RegExp('</?' + BAR_CLASS + PROTO + BAR_CLASS + '[A-Za-z_]{1,40}>?', 'g') },
    // C 残片：裸标记（两侧都有竖线）——只出现半截时也能认
    { family: 'fragment', re: new RegExp(BAR_CLASS + PROTO + BAR_CLASS + '[A-Za-z_]{1,40}', 'g') },
    // B 闭合标签尾巴：斜杠 + 标签名收尾（带尖括号）
    { family: 'closeTail', re: new RegExp('</?(?:' + TAIL_TAGS.join('|') + ')\\s*>', 'g') },
    // C 残片：只有斜杠 + 标签名（无尖括号），前置须是行首/空白/竖线/尖括号（避开路径与单词内部）
    // C 残片：只有斜杠 + 标签名（无尖括号）。前置不得是字母/数字/下划线/斜杠（避开路径 a/description）
    { family: 'fragment', re: new RegExp('(?<![A-Za-z0-9_/])/(?:' + TAIL_TAGS.join('|') + ')\\b', 'g') },
  ]
}

/** 切分受保护区：返回 [{text, safe}]；safe=false 的片段原样保留、不参与折叠 */
export function splitProtectedPre(text) {
  const src = String(text == null ? '' : text)
  const out = []
  let last = 0
  PROTECTED_RE.lastIndex = 0
  let m
  while ((m = PROTECTED_RE.exec(src)) !== null) {
    if (m.index > last) out.push({ text: src.slice(last, m.index), safe: true })
    out.push({ text: m[0], safe: false })
    last = m.index + m[0].length
  }
  if (last < src.length) out.push({ text: src.slice(last), safe: true })
  return out.length ? out : [{ text: src, safe: true }]
}

/** 一行折叠标注 */
export function foldMarkPre(n) { return MARKER_FOLD_PREFIX + String(n) + MARKER_FOLD_SUFFIX }

/**
 * 检测并折叠协议标记（纯函数、无副作用）。
 * @param {string} text
 * @param {{gapTolerance?:number}} opts 两个标记间隔 ≤ 该值时合并为同一处标注（默认 200）
 * @returns {{stripped:boolean,text:string,count:number,families:{dsmlTag:number,closeTail:number,fragment:number}}}
 */
export function stripMarkersPre(text, opts = {}) {
  const src = String(text == null ? '' : text)
  const empty = { stripped: false, text: src, count: 0, families: { dsmlTag: 0, closeTail: 0, fragment: 0 } }
  if (!src) return empty
  const gap = Number(opts.gapTolerance) >= 0 ? Number(opts.gapTolerance) : 200
  const rules = buildRules()
  const families = { dsmlTag: 0, closeTail: 0, fragment: 0 }
  let out = ''
  let total = 0
  for (const part of splitProtectedPre(src)) {
    if (!part.safe || !part.text) { out += part.text; continue }
    const raw = []
    for (const rule of rules) {
      rule.re.lastIndex = 0
      let m
      while ((m = rule.re.exec(part.text)) !== null) {
        if (!m[0]) { rule.re.lastIndex++; continue }
        raw.push({ s: m.index, e: m.index + m[0].length, f: rule.family })
      }
    }
    if (!raw.length) { out += part.text; continue }
    // ★去重叠：同一处可能被「带尖括号」与「裸标记」两条规则同时命中 ⇒ 只认最长的那条
    //   否则 count 会翻倍（本轮实测 A 组 2 个标记被计成 4 处），标注里的 N 就不再可信。
    raw.sort((a, b) => (a.s - b.s) || (b.e - a.e))
    const hits = []
    for (const h of raw) {
      const lastH = hits[hits.length - 1]
      if (lastH && h.s >= lastH.s && h.e <= lastH.e) continue
      hits.push(h)
    }
    for (const h of hits) families[h.f] += 1
    const merged = []
    for (const h of hits) {
      const lastH = merged[merged.length - 1]
      if (lastH && h.s - lastH.e <= gap) { lastH.e = Math.max(lastH.e, h.e); lastH.n += 1 }
      else merged.push({ s: h.s, e: h.e, n: 1 })
    }
    let cursor = 0
    for (const g of merged) {
      out += part.text.slice(cursor, g.s)
      // 折叠不删除：保留该命中区首段（≤40 字符）再一行标注
      out += part.text.slice(g.s, Math.min(g.e, g.s + 40)) + foldMarkPre(g.n)
      cursor = g.e
      total += g.n
    }
    out += part.text.slice(cursor)
  }
  if (!total) return empty
  return { stripped: true, text: out, count: total, families }
}

export default { MARKER_STRIP_VERSION, MARKER_FOLD_PREFIX, MARKER_FOLD_SUFFIX, foldMarkPre, splitProtectedPre, stripMarkersPre }