/**
 * memory-v2-inventory —— P3 存量数据安全治理「只读预演清单 + 原件指纹审计」（零写库、零移动、零状态修改）
 *
 * 三条绝对红线（三方终裁与用户拍板）：
 *  1. 绝不移动、改名、覆盖、删除任何历史 handoff-*.md 原件；只记录路径、大小、SHA256、mem_* 锚点与引用事件。
 *  2. 绝不物理搬运检查点、绝不批量 pause/close 任何事件；只做来源关联与只读分类建议。
 *  3. 本模块只向调用方指定的「报告输出目录」写清单 JSON/CSV（不写入 event-store / inbox / handoff 账本）。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { readStorePre } from './event-store.js'
import { listInboxRecordsPre, inboxPathPre } from './memory-inbox.js'

const sha256Hex = (buf) => crypto.createHash('sha256').update(buf).digest('hex')

function parseAnchorIds(text) {
  const out = []
  const re = /<!--\s*memory:(mem_[0-9a-f]{32})\s*-->/g
  let m
  while ((m = re.exec(String(text || ''))) !== null) out.push(m[1])
  return out
}

/**
 * 扫描一个工作区记忆目录，生成 dry-run 治理清单（纯只读扫描，不写任何目标目录文件）。
 * 返回 4 类清单：
 *  - legacyLedgers: 全部 legacy handoff-*.md 的路径、sha256、大小、锚点、被哪些事件 sourceRef 引用（原件不动）
 *  - referencedLedgers / unreferencedLedgers: 按「已被事件 sourceRef 引用 / 未被引用」分类
 *  - shellCandidateEvents: 仅有 1~2 条 log 检查点且 summary 为空的疑似壳事件（仅建议关联主任务，绝不自动 close/pause）
 *  - activeOldEvents: 超过 14 天无更新的 active 事件（仅提示用户逐个确认，绝不批量 pause）
 *  - inboxSummary: Inbox 未认领/已认领计数（不返回敏感全文，仅 id/长度/日期）
 */
export async function buildMemoryInventoryDryRunPre({ projectDir, handoffDir, nowMs = Date.now(), includeSampleText = false } = {}) {
  if (!projectDir) throw new Error('projectDir is required')
  const hDir = handoffDir || path.join(projectDir, 'handoff')
  const storePath = path.join(hDir, 'event-store.json')
  const store = fs.existsSync(storePath) ? await readStorePre(storePath) : { events: [] }
  const events = Array.isArray(store.events) ? store.events : []

  // Map sourceRef basename -> referencing event ids
  const refMap = new Map()
  for (const ev of events) {
    for (const cp of (Array.isArray(ev.checkpoints) ? ev.checkpoints : [])) {
      const sr = cp && cp.sourceRef ? path.basename(String(cp.sourceRef)) : ''
      if (!sr) continue
      if (!refMap.has(sr)) refMap.set(sr, new Set())
      refMap.get(sr).add(String(ev.id))
    }
  }

  const ledgers = []
  if (fs.existsSync(hDir)) {
    for (const name of fs.readdirSync(hDir).filter((n) => /^handoff-\d{8}-\d{6}\.md$/.test(n)).sort()) {
      const full = path.join(hDir, name)
      const buf = fs.readFileSync(full)
      const txt = buf.toString('utf8')
      const refs = Array.from(refMap.get(name) || [])
      ledgers.push({
        fileName: name,
        bytes: buf.length,
        sha256: sha256Hex(buf),
        anchors: parseAnchorIds(txt),
        referencedByEventIds: refs,
        status: refs.length ? 'referenced' : 'unreferenced',
      })
    }
  }

  const shellCandidateEvents = []
  const activeOldEvents = []
  const fourteenDaysMs = 14 * 86400000
  const closedEvents = []
  for (const ev of events) {
    const cps = Array.isArray(ev.checkpoints) ? ev.checkpoints : []
    if (ev.status === 'active') {
      const isShell = cps.length <= 2 && cps.every((c) => String(c.kind || 'log') === 'log') && !String(ev.summary || '').trim()
      if (isShell) {
        shellCandidateEvents.push({ id: ev.id, name: ev.name, checkpointCount: cps.length, updatedAt: ev.updatedAt, suggestedAction: '仅建议：由用户确认后标记 consolidatedInto 关联主事件（本清单不执行）' })
      }
      if (nowMs - (Number(ev.updatedAt) || 0) > fourteenDaysMs) {
        activeOldEvents.push({ id: ev.id, name: ev.name, updatedAt: ev.updatedAt, daysIdle: Math.floor((nowMs - (Number(ev.updatedAt) || 0)) / 86400000), suggestedAction: '仅建议：由用户逐个确认是否已完成或长期搁置（严禁自动批量 pause/close）' })
      }
    } else if (ev.status === 'closed') {
      closedEvents.push({ id: ev.id, name: ev.name, updatedAt: ev.updatedAt, outcomePresent: !!String(ev.outcome || '').trim() })
    }
  }

  let inbox = { unassigned: 0, claimed: 0, archived: 0 }
  try {
    const ip = inboxPathPre(projectDir)
    if (fs.existsSync(ip)) {
      const all = await listInboxRecordsPre(ip, { includeArchived: true, limit: 100000 })
      for (const r of (all.items || [])) {
        if (r.status === 'unassigned') inbox.unassigned++
        else if (r.status === 'claimed') inbox.claimed++
        else if (r.status === 'archived') inbox.archived++
      }
    }
  } catch (_) {}

  return {
    kind: 'memory-v2-inventory-dry-run',
    generatedAtMs: nowMs,
    projectDir,
    readOnly: true,
    eventSummary: { total: events.length, active: events.filter((e) => e.status === 'active').length, paused: events.filter((e) => e.status === 'paused').length, closed: closedEvents.length },
    legacyLedgerSummary: {
      total: ledgers.length,
      referenced: ledgers.filter((l) => l.status === 'referenced').length,
      unreferenced: ledgers.filter((l) => l.status === 'unreferenced').length,
    },
    inboxSummary: inbox,
    legacyLedgers: ledgers,
    shellCandidateEvents: includeSampleText ? shellCandidateEvents : shellCandidateEvents.map(({ id, name, checkpointCount, updatedAt, suggestedAction }) => ({ id, name, checkpointCount, updatedAt, suggestedAction })),
    activeOldEvents: activeOldEvents.map(({ id, name, updatedAt, daysIdle, suggestedAction }) => ({ id, name, updatedAt, daysIdle, suggestedAction })),
    safetyNotice: '本清单为只读 dry-run 预演产物。未修改 event-store.json、未修改任何 handoff-*.md 原件、未修改任何事件状态。任何后续整理动作都必须经用户逐批确认且只建立关联指针。',
  }
}

/**
 * 将只读清单写到指定输出文件（必须显式给 outputFile，绝不触碰记忆目录内原文件），返回文件路径与 sha256。
 */
export function writeMemoryInventoryReportPre(inventory, outputFile) {
  const abs = path.resolve(String(outputFile))
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  const json = JSON.stringify(inventory, null, 2) + '\n'
  const tmp = abs + '.tmp-' + process.pid
  fs.writeFileSync(tmp, json, 'utf8')
  fs.renameSync(tmp, abs)
  return { path: abs, sha256: sha256Hex(Buffer.from(json, 'utf8')), bytes: Buffer.byteLength(json, 'utf8') }
}
