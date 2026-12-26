/**
 * consolidate-json-codec.js —— consolidate 子代理严格 JSON 编解码与整批 Reject 模块。
 *
 * 纯函数、零 IO：不读写任何文件、不依赖引擎实例。
 * 契约：
 *  - 顶层普通对象 { schemaVersion: 1, items: [...] }，拒绝一切白名单外字段；
 *  - 4 种 kind：event_progress / inbox / project_note / user_rule_candidate；
 *  - 严格层 fail-closed：任何一项不合法 ⇒ ok:false、items:[]（绝不部分通过）；
 *  - 规范化约定：返回的 item 只保留该 kind 的白名单字段（深拷贝新建对象/数组），
 *    text 统一为原文 .trim() 后的字符串（长度上限对原文 length 与 trim 后长度均生效）。
 *  - canRetryFormat：纯格式问题为 true；业务/权限/越权/未知 kind 为 false；
 *    同时含多类错误时，只要有一条业务/权限错误即 canRetryFormat=false。
 *  - 安全默认：event_progress 必须显式提供 validEventIds（Set 或 string[]）且 eventId 命中白名单；
 *    未提供或类型错误的 validEventIds 视为无授权白名单，event_progress 一律拒绝（canRetryFormat=false），
 *    调用方应让模型改用 inbox。
 */

export const CONSOLIDATE_OUTPUT_SCHEMA_DOC = [
  '【输出格式硬性要求】你只允许输出一个 JSON 对象（直接裸 JSON，或用 ```json ... ``` 包裹；除此之外严禁输出任何散文、前言、解释、总结或道歉）。',
  '顶层结构固定为：{"schemaVersion":1,"items":[...]}。schemaVersion 必须是数字 1；items 是数组（没有值得沉淀的内容时输出 {"schemaVersion":1,"items":[]}）；顶层只允许 schemaVersion 和 items 两个键。',
  'items 每项只能是以下四种 kind 之一，且每项只允许列出的字段（严禁任何额外字段）：',
  '1) kind="event_progress"（写已有事件进展）：必填 eventId（非空字符串，必须原样取自本次输入给你的候选事件 eventId 白名单，严禁编造）、text（非空字符串，第三人称客观陈述进展/事实）；可选 idemKey（字符串）、sections（普通对象，只含 goal/doing/deadend/next 四个 string 字段中需要更新的项，表示事件当前四段状态）。',
  '2) kind="inbox"（暂存未归属随记）：必填 text（非空字符串）；可选 reason（字符串，说明为何暂不归属具体事件）。',
  '3) kind="project_note"（项目长期约定/经验）：必填 text（非空字符串，写入项目 MEMORY.md 的稳定决策/架构/约定，非一次性流水账）；可选 supersedes（字符串数组）。',
  '4) kind="user_rule_candidate"（跨项目用户偏好/硬规则候选）：必填 text（非空字符串），无其他字段。',
  '通用约束：所有 text trim 后必须非空且长度不超过上限；不确定归属或 eventId 不在白名单时，宁可归入 inbox，也绝不猜 eventId；禁止输出 archived 等概念。',
].join('\n')

const KIND_WHITELIST = Object.freeze(['event_progress', 'inbox', 'project_note', 'user_rule_candidate'])
const SECTION_KEYS = Object.freeze(['goal', 'doing', 'deadend', 'next'])
const TOP_FIELDS = Object.freeze(['schemaVersion', 'items'])
const KIND_FIELDS = Object.freeze({
  event_progress: Object.freeze(['kind', 'eventId', 'text', 'idemKey', 'sections']),
  inbox: Object.freeze(['kind', 'text', 'reason']),
  project_note: Object.freeze(['kind', 'text', 'supersedes']),
  user_rule_candidate: Object.freeze(['kind', 'text']),
})

function isPlainObject(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false
  const proto = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

function fail(errors, hasBusinessError) {
  return { ok: false, items: [], errors, canRetryFormat: !hasBusinessError }
}

/**
 * 纯词法扫描 JSON 文本中的重复对象键（JSON.parse 会静默用后值覆盖前值，如 {"text":123,"text":"ok"}）。
 * 每个对象作用域维护一个 Set；遇到重复键立即报错。扫描失败（不完整文本）交由 JSON.parse 统一报错。
 */
function findDuplicateJsonKeyPre(text) {
  let i = 0
  const n = text.length
  const stack = [] // elements: { type: 'obj'|'arr', keys?: Set<string>, expectKey: boolean }
  const skipWs = () => { while (i < n && /\s/.test(text[i])) i++ }
  const readString = () => {
    if (text[i] !== '"') return null
    const start = i
    i++
    while (i < n) {
      const ch = text[i]
      if (ch === '\\') { i += 2; continue }
      i++
      if (ch === '"') { try { return JSON.parse(text.slice(start, i)) } catch (_) { return null } }
    }
    return null
  }
  while (i < n) {
    skipWs()
    if (i >= n) break
    const ch = text[i]
    if (ch === '{') { stack.push({ type: 'obj', keys: new Set(), expectKey: true }); i++; continue }
    if (ch === '[') { stack.push({ type: 'arr' }); i++; continue }
    if (ch === '}') { stack.pop(); i++; continue }
    if (ch === ']') { stack.pop(); i++; continue }
    if (ch === ',') {
      const top = stack[stack.length - 1]
      if (top && top.type === 'obj') top.expectKey = true
      i++
      continue
    }
    if (ch === ':') { i++; continue }
    if (ch === '"') {
      const str = readString()
      if (str === null) return { unparseable: true }
      const top = stack[stack.length - 1]
      if (top && top.type === 'obj' && top.expectKey) {
        skipWs()
        if (i < n && text[i] === ':') {
          if (top.keys.has(str)) return { duplicateKey: str }
          top.keys.add(str)
          top.expectKey = false
        }
      }
      continue
    }
    // literal/number
    i++
  }
  return null
}

/**
 * 外壳提取：trim → 剥 ```json 围栏（若首尾成对）→ 若不以 { 开头则提取第一个完整配平的 {...} → 拒绝顶层数组/多对象拼接/重复键 → JSON.parse。
 */
function parseOuterJson(rawText) {
  if (typeof rawText !== 'string') return { ok: false, error: 'rawText 必须是字符串，收到 ' + typeof rawText }
  let s = rawText.trim()
  if (!s) return { ok: false, error: '输出为空字符串（如需空结果请输出 {"schemaVersion":1,"items":[]}）' }
  if (s.startsWith('```') && s.endsWith('```') && s.length >= 6) {
    let inner = s.slice(3, -3).trim()
    const m = inner.match(/^([A-Za-z0-9_-]+)\s*([\s\S]*)$/)
    if (m && m[1].toLowerCase() === 'json') inner = m[2].trim()
    s = inner.trim()
  }
  if (s.startsWith('[')) {
    return { ok: false, error: '顶层结构必须是单个 JSON 对象 {schemaVersion:1, items:[...]}，不接受数组外壳 [...]' }
  }
  if (!s.startsWith('{')) {
    const first = s.indexOf('{')
    if (first === -1) return { ok: false, error: '未找到可提取的 JSON 对象 {...} 子串' }
    // 从第一个 { 起做括号配平提取单个完整对象（避免把 [...] 或两个独立对象的首尾切片拼成假对象）
    let depth = 0, inStr = false, esc = false, end = -1
    for (let k = first; k < s.length; k++) {
      const c = s[k]
      if (inStr) {
        if (esc) { esc = false; continue }
        if (c === '\\') { esc = true; continue }
        if (c === '"') inStr = false
        continue
      }
      if (c === '"') { inStr = true; continue }
      if (c === '{') depth++
      else if (c === '}') { depth--; if (depth === 0) { end = k + 1; break } }
    }
    if (end === -1) return { ok: false, error: '散文中的 JSON 对象括号未闭合' }
    s = s.slice(first, end)
  }
  if (!s.endsWith('}')) {
    return { ok: false, error: 'JSON 对象之后含有非空白尾随内容（不接受多余拼接内容）' }
  }
  const dup = findDuplicateJsonKeyPre(s)
  if (dup && dup.duplicateKey !== undefined) {
    return { ok: false, error: 'JSON 对象存在重复键 "' + String(dup.duplicateKey) + '"（拒绝静默覆盖）' }
  }
  try {
    const parsed = JSON.parse(s)
    return { ok: true, value: parsed }
  } catch (e) {
    return { ok: false, error: 'JSON.parse 失败：' + String(e && e.message || e).slice(0, 160) }
  }
}

/**
 * 严格解析与整批校验 consolidate 子代理输出。
 * @param {*} rawText
 * @param {{validEventIds?: Set<string>|string[], maxItems?: number, maxTextChars?: number, allowEventProgress?: boolean}} [opts]
 * @returns {{ok: boolean, items: object[], errors: string[], canRetryFormat: boolean}}
 */
export function parseAndValidateConsolidateOutputPre(rawText, opts = {}) {
  const o = (opts && typeof opts === 'object') ? opts : {}
  const maxItems = Number.isInteger(o.maxItems) && o.maxItems >= 0 ? o.maxItems : 100
  const maxTextChars = Number.isInteger(o.maxTextChars) && o.maxTextChars > 0 ? o.maxTextChars : 4000
  const allowEventProgress = o.allowEventProgress !== false
  const hasWhitelist = o.validEventIds instanceof Set || Array.isArray(o.validEventIds)
  const validIds = o.validEventIds instanceof Set
    ? new Set([...o.validEventIds].filter((x) => typeof x === 'string'))
    : (Array.isArray(o.validEventIds) ? new Set(o.validEventIds.filter((x) => typeof x === 'string')) : null)

  const outer = parseOuterJson(rawText)
  if (!outer.ok) return fail(['外壳格式: ' + outer.error], false)

  const root = outer.value
  if (!isPlainObject(root)) {
    return fail(['顶层结构: 必须是普通 JSON 对象 {schemaVersion:1, items:[...]}，收到 ' + (Array.isArray(root) ? 'array' : typeof root)], false)
  }
  const errors = []
  let hasBusinessError = false
  if (root.schemaVersion !== 1) {
    errors.push('顶层.schemaVersion: 必须严格等于数字 1，收到 ' + JSON.stringify(root.schemaVersion))
  }
  for (const k of Object.keys(root)) {
    if (!TOP_FIELDS.includes(k)) errors.push('顶层: 含未知字段 "' + k + '"（只允许 schemaVersion, items）')
  }
  if (!Array.isArray(root.items)) {
    errors.push('顶层.items: 缺失或不是数组')
    return fail(errors, false)
  }
  if (root.items.length > maxItems) {
    errors.push('顶层.items: 条数 ' + root.items.length + ' 超过上限 maxItems=' + maxItems)
  }

  const cleanItems = []
  for (let i = 0; i < root.items.length; i++) {
    const it = root.items[i]
    const at = 'items[' + i + ']'
    if (!isPlainObject(it)) {
      errors.push(at + ': 必须是普通对象，收到 ' + (Array.isArray(it) ? 'array' : typeof it))
      continue
    }
    if (typeof it.kind !== 'string' || !it.kind) {
      errors.push(at + '.kind: 缺少必填 kind 字段或不是非空字符串')
      continue
    }
    if (!KIND_WHITELIST.includes(it.kind)) {
      errors.push(at + '.kind: 未知 kind "' + it.kind + '"（只允许 ' + KIND_WHITELIST.join(' / ') + '）')
      hasBusinessError = true
      continue
    }

    const allowed = KIND_FIELDS[it.kind]
    for (const k of Object.keys(it)) {
      if (!allowed.includes(k)) errors.push(at + ' (' + it.kind + '): 含白名单外未知字段 "' + k + '"')
    }

    let textOk = false
    if (it.text === undefined || typeof it.text !== 'string') {
      errors.push(at + '.text: 缺少必填 text 字段或类型不是字符串')
    } else if (!it.text.trim()) {
      errors.push(at + '.text: 不能为空或全空白字符串')
    } else if (it.text.length > maxTextChars || it.text.trim().length > maxTextChars) {
      errors.push(at + '.text: 长度 ' + it.text.length + ' 超过上限 maxTextChars=' + maxTextChars)
    } else {
      textOk = true
    }

    let itemOk = textOk
    if (it.kind === 'event_progress') {
      if (!allowEventProgress) {
        errors.push(at + '.kind: 当前配置 allowEventProgress=false，禁止输出 event_progress（权限/业务限制）')
        hasBusinessError = true
        itemOk = false
      }
      if (typeof it.eventId !== 'string' || !it.eventId.trim()) {
        errors.push(at + '.eventId: event_progress 的 eventId 必须是非空字符串（收到 ' + JSON.stringify(it.eventId) + '）')
        hasBusinessError = true
        itemOk = false
      } else if (!hasWhitelist) {
        errors.push(at + '.eventId: 调用方未提供合法 validEventIds 白名单（Set 或 string[]），fail-closed 拒绝写入 event_progress（请改用 inbox）')
        hasBusinessError = true
        itemOk = false
      } else if (!validIds.has(it.eventId)) {
        errors.push(at + '.eventId: "' + it.eventId + '" 不在本次给定的合法候选事件白名单 validEventIds 内')
        hasBusinessError = true
        itemOk = false
      }
      if (it.idemKey !== undefined && typeof it.idemKey !== 'string') {
        errors.push(at + '.idemKey: 若提供必须是字符串')
        itemOk = false
      }
      if (it.sections !== undefined) {
        if (!isPlainObject(it.sections)) {
          errors.push(at + '.sections: 若提供必须是普通对象')
          itemOk = false
        } else {
          for (const sk of Object.keys(it.sections)) {
            if (!SECTION_KEYS.includes(sk)) {
              errors.push(at + '.sections: 含非法字段 "' + sk + '"（只允许 goal/doing/deadend/next）')
              itemOk = false
            }
          }
          for (const sk of SECTION_KEYS) {
            if (it.sections[sk] !== undefined && typeof it.sections[sk] !== 'string') {
              errors.push(at + '.sections.' + sk + ': 值必须是字符串')
              itemOk = false
            }
          }
        }
      }
    } else if (it.kind === 'inbox') {
      if (it.reason !== undefined && typeof it.reason !== 'string') {
        errors.push(at + '.reason: 若提供必须是字符串')
        itemOk = false
      }
    } else if (it.kind === 'project_note') {
      if (it.supersedes !== undefined) {
        if (!Array.isArray(it.supersedes) || it.supersedes.some((x) => typeof x !== 'string')) {
          errors.push(at + '.supersedes: 若提供必须是字符串数组')
          itemOk = false
        }
      }
    }

    if (itemOk) {
      const clean = { kind: it.kind, text: it.text.trim() }
      if (it.kind === 'event_progress') {
        clean.eventId = it.eventId
        if (typeof it.idemKey === 'string') clean.idemKey = it.idemKey
        if (it.sections !== undefined && isPlainObject(it.sections)) {
          const cs = {}
          for (const sk of SECTION_KEYS) if (typeof it.sections[sk] === 'string') cs[sk] = String(it.sections[sk])
          clean.sections = cs
        }
      } else if (it.kind === 'inbox' && typeof it.reason === 'string') {
        clean.reason = String(it.reason)
      } else if (it.kind === 'project_note' && Array.isArray(it.supersedes)) {
        clean.supersedes = it.supersedes.map((x) => String(x))
      }
      cleanItems.push(clean)
    }
  }

  if (errors.length > 0) return fail(errors, hasBusinessError)
  return { ok: true, items: cleanItems, errors: [], canRetryFormat: false }
}

/**
 * 构造「只重输出一次合规 JSON」的中文格式修正指令（恒 <=1000 字，容错非数组/空数组入参）。
 * @param {string[]} [errors]
 * @returns {string}
 */
export function buildConsolidateFormatRepairPromptPre(errors = []) {
  const list = Array.isArray(errors)
    ? errors.filter((e) => typeof e === 'string' && e.trim()).map((e) => e.trim())
    : (typeof errors === 'string' && errors.trim() ? [errors.trim()] : [])
  const head = '【格式修正指令】你上一次的输出未通过严格 JSON 契约校验，已被整批拒绝（未写入任何记忆）。请只重新输出一次修正后的合规 JSON，不要重复发送旧文本。'
  const tail = '\n重申硬性要求：1) 只输出一个 JSON 对象（裸 JSON 或单个 ```json ... ``` 围栏），严禁散文、解释、道歉或多余文字；2) 顶层必须是 {"schemaVersion":1,"items":[...]}，schemaVersion 为数字 1，不得含未知顶层键；3) kind 只能是 event_progress / inbox / project_note / user_rule_candidate 四选一，严禁编造其他 kind，每项严禁多余字段，必填 text 为非空字符串；4) event_progress 的 eventId 必须原样取自输入给定的候选事件白名单，严禁编造或猜测 eventId（无白名单内目标时改用 inbox）；5) 若无值得记录的内容，输出 {"schemaVersion":1,"items":[]}。'
  const budget = 1000 - head.length - tail.length
  let detail = list.length ? '\n具体错误点：' : '\n上次输出未满足上述格式契约。'
  if (list.length) {
    const restNote = list.length > 3 ? ('（另有 ' + (list.length - 3) + ' 条同类错误从略，请按 schema 全面自查）') : ''
    const count = Math.min(3, list.length)
    const itemBudget = Math.max(0, Math.floor((budget - detail.length - restNote.length - 10) / count))
    const capped = Math.max(8, Math.min(80, itemBudget - 4))
    detail = '\n具体错误点：\n' + list.slice(0, count).map((e, idx) => (idx + 1) + '. ' + e.slice(0, capped)).join('\n') + (restNote ? '\n' + restNote : '')
    if (detail.length > budget) detail = detail.slice(0, Math.max(0, budget))
  }
  return (head + detail + tail).length <= 1000 ? head + detail + tail : (head + tail).slice(0, 1000)
}
