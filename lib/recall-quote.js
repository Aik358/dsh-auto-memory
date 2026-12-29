import { createHash } from 'node:crypto'
import { lstat, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { EVENT_STORE_FILENAME, readStorePre } from './event-store.js'
import { fileWithinRoots } from './file-boundary.js'
import { sensitiveSections, stripSensitiveSections } from './injection-policy.js'
import { parseAnchors } from './memory-anchor.js'
import { INDEX_MAX_FILE_BYTES } from './memory-index.js'

const LOG_FILE_NAME = /^\d{4}-\d{2}-\d{2}\.md$/
const LOG_LINE = /^- (\d{2}:\d{2}) \[kind:[^\]]+\] /
const LOG_KEY = /^log:(\d{4}-\d{2}-\d{2}):(\d{2}:\d{2}):([0-9a-f]{12})$/
const PUNCTUATION = { '：': ':', '，': ',', '；': ';', '（': '(', '）': ')', '％': '%', '｛': '{', '｝': '}' }
const PREFIX = '[原话定位] '

function stripStatusPrefix(raw) {
  const s = raw.trim()
  const m = /^dsh-status:\s*(?:current|superseded|retracted)(?![\p{L}\p{N}_-])/i.exec(s)
  if (!m) return s
  let rest = s.slice(m[0].length)
    .replace(/^(?:[ \t]*(?:by|reason)=(?:"[^"]*"|\S+))*/i, '')
    .replace(/^[ \t]+/, '')
  if (/^[:：][ \t]*/.test(rest)) {
    rest = rest.replace(/^[:：][ \t]*/, '')
  } else {
    const dash = /^([-—:：])[ \t]+([\s\S]*)$/.exec(rest)
    if (dash && !/^\d{1,2}:\d{2}(?:\s|$)/.test(dash[2])) rest = dash[2]
  }
  return rest.trim()
}

function normalize(value, stripStatus = true) {
  const cleaned = String(value).normalize('NFC')
    .replace(/<!--\s*(?:dsh-)?memory[^>]*-->/gi, ' ')
    .replace(/<!--\s*dsh-status:[^>]*-->/gi, '\n')
    .replace(/<!--[\s\S]*?-->/g, ' ')
  const lines = cleaned.split(/\r?\n/).map(line => {
    const trimmed = line.trim()
    if (!stripStatus) return trimmed
    return trimmed.replace(/^Reference:\s+(?=dsh-status:)/i, '').split(/;\s+(?=dsh-status:)/i).map(stripStatusPrefix).join(' ')
  }).filter(Boolean)
  return lines.join(' ')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/[：，；（）％｛｝]/g, c => PUNCTUATION[c])
    .replace(/\s+/g, ' ').trim()
}

function matches(text, quote, rawQuote) {
  if (quote && normalize(text).includes(quote)) return true
  if (rawQuote && normalize(text, false).includes(rawQuote)) return true
  if (!quote) return false
  // Automatic recall joins displayed lines with a semicolon. Match that form too,
  // while keeping numbers, case, order and all words significant.
  return text.includes('\n') && normalize(text.split(/\r?\n/).map(line => line.trim()).filter(Boolean).join('; ')).includes(quote)
}

async function trustedFile(file, root) {
  try {
    await lstat(file)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
  const resolved = fileWithinRoots(file, [root], { strict: true })
  if (!resolved || !(await stat(resolved)).isFile()) throw new Error('file-outside-memory-root')
  return resolved
}

function logFileForCheckpoint(checkpoint) {
  const key = LOG_KEY.exec(checkpoint.idemKey || '')
  if (!key || !LOG_LINE.test(checkpoint.text)) return null
  // Event attribution can cross a minute boundary after the visible entry time was captured.
  const writtenHash = createHash('sha1').update(checkpoint.text).digest('hex').slice(0, 12)
  return writtenHash === key[3] ? key[1] + '.md' : null
}

function matchingLines(rows, quote, rawQuote) {
  for (const [q, stripFlag] of [[quote, true], ...(rawQuote && rawQuote !== quote ? [[rawQuote, false]] : [])]) {
  if (!q) continue
  const parts = rows.map((text, i) => ({ text: normalize(text, stripFlag), i })).filter(part => part.text)
  for (const separator of [' ', '; ']) {
    const joined = parts.map(part => part.text).join(separator)
    const first = joined.indexOf(q)
    if (first < 0) continue
    const last = first + q.length - 1
    let start = null
    let offset = 0
    for (const { text, i } of parts) {
      const end = offset + text.length
      if (start === null && first < end) start = i
      if (last < end) return { start, end: i }
      offset = end + separator.length
    }
  }
  }
  return null
}

function sourceHits(buffer, file, daily, quote, rawQuote) {
  const text = buffer.toString('utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  const { lines, blocked } = sensitiveSections(text)
  const parsed = parseAnchors(buffer)
  if (parsed.oversized) throw new Error('source-too-large')
  const hits = []
  function add(start, end) {
    // Preserve physical row numbers without joining text across a sensitive section.
    let first = start
    for (let i = start; i <= end; i++) {
      if (i < end && !blocked[i]) continue
      if (first < i) {
        const rows = lines.slice(first, i)
        const span = matchingLines(rows, quote, rawQuote)
        if (span) hits.push({ file, rows, daily, text: rows.join('\n').trim(),
          firstLine: first + span.start + 1, lastLine: first + span.end + 1, span })
      }
      first = i + 1
    }
  }
  for (const record of parsed.records) {
    const start = record.lineStart - 1
    const end = record.lineEnd
    if (!daily) { add(start, end); continue }
    // Legacy logs can have several timestamped entries in a single unanchored block.
    const entries = []
    for (let i = start; i < end; i++) if (LOG_LINE.test(lines[i])) entries.push(i)
    if (!entries.length) { add(start, end); continue }
    if (entries[0] > start) add(start, entries[0])
    for (let i = 0; i < entries.length; i++) add(entries[i], entries[i + 1] ?? end)
  }
  return hits
}

const origin = hit => hit.file + '（第 ' + hit.firstLine + (hit.firstLine === hit.lastLine ? '' : '–' + hit.lastLine) + ' 行）'
const clip = (text, cap) => text.length <= cap ? text : text.slice(0, cap) + '…（已截取）'

function excerpt(hit) {
  if (hit.text.length <= 2400) return hit.text
  return clip(hit.rows.slice(Math.max(0, hit.span.start - 1), hit.span.end + 2).join('\n'), 2400)
}

function eventDetails({ event, checkpoint, checkpointIndex, source }) {
  const sections = event.sections || {}
  const fields = [
    ['事件总览', event.summary], ['目标', sections.goal], ['进展', sections.doing],
    ['遇到的问题', sections.deadend], ['成果', event.outcome], ['下一步', sections.next],
  ]
  const states = { active: '进行中', paused: '已暂停', closed: '已完成' }
  const lines = [PREFIX + '已匹配原话', '所属事件：' + (event.name || '未命名事件') + '（' + event.id + '，' + (states[event.status] || event.status || '状态未记录') + '）']
  for (const [label, value] of fields) {
    const safe = stripSensitiveSections(String(value || ''))
    if (safe) lines.push(label + '：' + clip(safe, 480))
  }
  lines.push('原话所在检查点：#' + checkpointIndex)
  if (source) lines.push('日志出处：' + origin(source))
  else lines.push('出处：事件检查点。日视图未确认原文行号。')
  lines.push('日志原文：\n' + clip(stripSensitiveSections(checkpoint.text), 2600))
  for (const [offset, label] of [[-1, '前一条记录'], [1, '后一条记录']]) {
    const neighbor = event.checkpoints[checkpointIndex + offset]
    if (!neighbor) continue
    const safe = stripSensitiveSections(String(neighbor.text || ''))
    if (safe) lines.push(label + '（检查点 #' + (checkpointIndex + offset) + '）：' + clip(safe, 480))
  }
  return lines.join('\n')
}

export async function recallQuote({ query, scope = 'all', limit = 8, options, resolvePaths, listDailyLogs }) {
  if (options.match !== 'quote') return PREFIX + 'match 只支持 "quote"。'
  if (['expand', 'eventId', 'checkpointIndex', 'idemKey'].some(key => options[key] != null)) {
    return PREFIX + '原话定位请使用 query 和 match="quote"。按 ID 展开请单独调用。'
  }
  if (scope === 'memory') scope = 'all'
  if (scope !== 'all' && scope !== 'events') return PREFIX + '原话定位仅支持 scope="all" 或 "events"。'
  const quote = typeof query === 'string' ? normalize(query) : ''
  const rawQuote = typeof query === 'string' ? normalize(query, false) : ''
  if (!quote && !rawQuote) return PREFIX + '请将一段连续的原话填入 query。'

  const paths = await resolvePaths()
  const failures = []
  let store = { events: [] }
  try {
    const storePath = await trustedFile(path.join(paths.handoffDir, EVENT_STORE_FILENAME), paths.handoffDir)
    if (storePath) store = await readStorePre(storePath)
  } catch (error) { failures.push('事件库（' + (error.code || error.message) + '）') }

  const eventHits = []
  const files = new Map()
  const addFile = (file, root, daily) => { if (file && root) files.set(file, { root, daily }) }
  for (const event of store.events) {
    if (!event?.id || !Array.isArray(event.checkpoints)) continue
    for (const [checkpointIndex, checkpoint] of event.checkpoints.entries()) {
      if (checkpoint?.kind !== 'log' || typeof checkpoint.text !== 'string') continue
      if (!matches(stripSensitiveSections(checkpoint.text), quote, rawQuote)) continue
      const dateFile = logFileForCheckpoint(checkpoint)
      const file = dateFile && path.join(paths.projectDir, dateFile)
      addFile(file, paths.projectDir, true)
      eventHits.push({ event, checkpoint, checkpointIndex, file })
    }
  }
  if (scope === 'all') {
    addFile(paths.notesPath, paths.projectDir, false)
    if (paths.userFile) addFile(paths.userFile, path.dirname(paths.userFile), false)
    try {
      for (const log of await listDailyLogs(paths.projectDir, 40, true)) {
        if (LOG_FILE_NAME.test(log.name)) addFile(path.join(paths.projectDir, log.name), paths.projectDir, true)
      }
    } catch (error) { failures.push('日志列表（' + (error.code || error.message) + '）') }
  }

  const fileHits = []
  for (const [file, { root, daily }] of files) {
    try {
      const resolved = await trustedFile(file, root)
      if (!resolved) continue
      if ((await stat(resolved)).size > INDEX_MAX_FILE_BYTES) throw new Error('source-too-large')
      fileHits.push(...sourceHits(await readFile(resolved), file, daily, quote, rawQuote))
    } catch (error) { failures.push(path.basename(file) + '（' + (error.code || error.message) + '）') }
  }

  const paired = new Set()
  for (const hit of eventHits) {
    const copies = fileHits.filter(file => file.daily && file.file === hit.file && file.text === hit.checkpoint.text.replace(/\r\n/g, '\n').trim())
    if (copies.length === 1) {
      hit.source = copies[0]
      paired.add(hit.source)
    } else if (copies.length > 1 && scope === 'events') {
      failures.push(path.basename(hit.file) + '（原文有多个位置）')
    }
  }
  const sourceOnly = scope === 'all' ? fileHits.filter(hit => !paired.has(hit)) : []
  const total = eventHits.length + sourceOnly.length
  if (failures.length) return PREFIX + '部分来源无法核对，暂不能确认唯一出处。' + failures.slice(0, 4).join('、')
  if (total === 0) return PREFIX + '未找到这段原话。请核对引文，或用普通 memory_recall 查找相关线索。'
  if (total === 1 && eventHits.length) return eventDetails(eventHits[0])
  if (total === 1) return PREFIX + '找到原文出处，暂无经核对的事件归属。\n出处：' + origin(sourceOnly[0]) + '\n原文：\n' + excerpt(sourceOnly[0])

  const candidates = [
    ...eventHits.map(hit => '事件 ' + hit.event.name + '（' + hit.event.id + '，检查点 #' + hit.checkpointIndex + '）' + (hit.source ? ' · ' + origin(hit.source) : '') + ' · ' + clip(stripSensitiveSections(hit.checkpoint.text), 180)),
    ...sourceOnly.map(hit => '出处 ' + origin(hit) + ' · ' + clip(excerpt(hit), 180)),
  ]
  const shown = candidates.slice(0, Math.min(limit, 12))
  return [PREFIX + '找到 ' + total + ' 个候选。请补充一段更具体的连续原话。', ...shown.map(line => '- ' + line), ...(shown.length < total ? ['另有 ' + (total - shown.length) + ' 个候选未列出。'] : [])].join('\n')
}
