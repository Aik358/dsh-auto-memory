import fs from 'node:fs'
import path from 'node:path'
import { memoryDir } from './datadir.js'
import { fileWithinRoots } from './file-boundary.js'

function memoryRootOf(engine) {
  try {
    const configured = engine && engine.config && typeof engine.expandUserPath === 'function' ? engine.expandUserPath(engine.config.memoryRoot) : ''
    return path.resolve(configured || memoryDir('workspaces'))
  } catch (_) { return path.resolve(memoryDir('workspaces')) }
}

function safeNotesPath(engine, candidate) {
  const raw = String(candidate == null ? '' : candidate).trim()
  if (!raw || path.basename(raw) !== 'MEMORY.md') return null
  const root = memoryRootOf(engine)
  try { return fileWithinRoots(path.resolve(raw), [root], { strict: true, allowMissing: true }) } catch (_) { return null }
}

function workspaceNotesFromCwd(engine, cwd) {
  const raw = String(cwd == null ? '' : cwd).trim()
  if (!raw || !path.isAbsolute(raw)) return null
  try { if (!fs.statSync(raw).isDirectory()) return null } catch (_) { return null }
  if (!engine || typeof engine.projectDirOf !== 'function') return null
  try {
    const project = engine.projectDirOf(raw)
    return safeNotesPath(engine, path.join(project, 'MEMORY.md'))
  } catch (_) { return null }
}

function scanUniqueEventNotes(engine, sourceEventId) {
  const id = String(sourceEventId == null ? '' : sourceEventId).trim()
  if (!id) return []
  const root = memoryRootOf(engine)
  const hits = new Set()
  let entries = []
  try { entries = fs.readdirSync(root, { withFileTypes: true }) } catch (_) { return [] }
  for (const ent of entries) {
    if (!ent || !ent.isDirectory()) continue
    const dir = path.join(root, ent.name)
    const candidates = [path.join(dir, 'handoff', 'event-store.json'), path.join(dir, 'event-store.json')]
    for (const file of candidates) {
      try {
        if (!fs.statSync(file).isFile()) continue
        const store = JSON.parse(fs.readFileSync(file, 'utf8'))
        if (!Array.isArray(store && store.events) || !store.events.some((e) => e && String(e.id) === id)) continue
        const notes = safeNotesPath(engine, path.join(dir, 'MEMORY.md'))
        if (notes) hits.add(notes)
      } catch (_) {}
    }
  }
  return [...hits]
}

async function resolveProjectNotesPathPre(engine, proposal) {
  const p = proposal && typeof proposal === 'object' ? proposal : {}
  const explicit = safeNotesPath(engine, p.originNotesPath)
  if (explicit) {
    if (p.originCwd) {
      const byCwd = workspaceNotesFromCwd(engine, p.originCwd)
      if (!byCwd || path.resolve(byCwd) !== path.resolve(explicit)) return { ok: false, code: 'origin-workspace-unknown', error: '提案 originNotesPath 与 originCwd 不一致，拒绝跨项目写入' }
    }
    return { ok: true, path: explicit, originResolvedBy: 'originNotesPath' }
  }
  const byCwd = workspaceNotesFromCwd(engine, p.originCwd)
  if (byCwd) return { ok: true, path: byCwd, originResolvedBy: 'originCwd' }
  const byEvent = scanUniqueEventNotes(engine, p.sourceEventId)
  if (byEvent.length === 1) return { ok: true, path: byEvent[0], originResolvedBy: 'sourceEventId' }
  if (byEvent.length > 1) return { ok: false, code: 'origin-workspace-unknown', error: 'sourceEventId 在多个工作区匹配，拒绝猜测来源项目' }
  return { ok: false, code: 'origin-workspace-unknown', error: '提案缺少可验证的来源工作区（originCwd/originNotesPath/sourceEventId），拒绝写入当前项目' }
}

function sanitizeProposalTextPre(raw, maxChars, sanitizeForWrite) {
  const text = String(raw == null ? '' : raw).trim()
  if (!text) return { ok: false, code: 'proposal-apply-failed', error: '提案正文为空，拒绝写入目标' }
  if (typeof sanitizeForWrite !== 'function') return { ok: true, clean: text, truncated: false }
  const gate = sanitizeForWrite(text, { maxEntryChars: maxChars })
  if (!gate || gate.ok !== true) return { ok: false, code: 'proposal-apply-failed', error: '写入门拒绝：' + String((gate && gate.reason) || 'sanitize-failed') }
  if (gate.truncated || text.length > maxChars || String(gate.clean || text).length > maxChars) return { ok: false, code: 'proposal-apply-failed', error: '单条提案超过 ' + maxChars + ' 字上限（不截断否定词），请精简后再批准' }
  return { ok: true, clean: String(gate.clean || text) }
}

export async function writeProposalTargetPre(engine, proposal, opts = {}) {
  const target = String((proposal && proposal.target) || 'user_rule')
  const maxChars = target === 'project_note' ? 8000 : 2000
  const clean = sanitizeProposalTextPre(proposal && proposal.text, maxChars, opts.sanitizeForWrite)
  if (!clean.ok) return clean
  if (target !== 'project_note') {
    if (typeof opts.applyRuleEditPre !== 'function') return { ok: false, code: 'proposal-apply-failed', error: '用户规则写入器不可用' }
    const refreshUserRuleCache = async (filePath) => {
      if (!engine || !engine.state || !filePath) return
      try {
        const fresh = typeof engine.readTextSafe === 'function'
          ? await engine.readTextSafe(filePath)
          : (fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : null)
        if (typeof fresh === 'string') {
          engine.state.userText = fresh
          engine.state.loadedAt = Date.now()
        }
      } catch (_) {}
    }
    const existing = await opts.applyRuleEditPre(engine, 'list', {})
    if (!existing || existing.ok !== true) return { ok: false, code: 'proposal-apply-failed', error: '无法读取用户规则文件' }
    const normalized = clean.clean.replace(/\s+/g, ' ').trim()
    if ((existing.items || []).some((it) => String((it && it.text) || '').replace(/\s+/g, ' ').trim() === normalized)) {
      await refreshUserRuleCache(existing.path)
      return { ok: true, path: existing.path, deduped: true }
    }
    const added = await opts.applyRuleEditPre(engine, 'add', { text: clean.clean })
    if (!added || added.ok !== true) return { ok: false, code: 'proposal-apply-failed', error: String((added && added.error) || '用户规则写入失败') }
    await refreshUserRuleCache(added.path || existing.path)
    return { ok: true, path: added.path, count: (added.items || []).length }
  }
  const resolved = await resolveProjectNotesPathPre(engine, proposal)
  if (!resolved.ok) return resolved
  const targetPath = resolved.path
  let existingText = ''
  try { existingText = fs.existsSync(targetPath) ? fs.readFileSync(targetPath, 'utf8') : '' } catch (e) { return { ok: false, code: 'proposal-apply-failed', error: '读取来源项目笔记失败：' + String(e && e.message || e) } }
  const line = '- ' + clean.clean.replace(/\r?\n/g, '\n  ')
  if (existingText.includes(line)) return { ok: true, path: targetPath, deduped: true, originResolvedBy: resolved.originResolvedBy }
  const today = typeof engine.memToday === 'function' ? engine.memToday() : new Date().toISOString().slice(0, 10)
  const noteChunk = '\n## ' + today + '\n' + line + '\n'
  const limit = typeof engine.capacityLimit === 'function' ? engine.capacityLimit('note') : 24000
  const overhead = typeof engine.appendOverheadChars === 'function' ? engine.appendOverheadChars() : 0
  const need = existingText.length + noteChunk.length + Math.max(0, Number(overhead) || 0)
  if (need > limit) return { ok: false, code: 'proposal-apply-failed', error: '来源项目笔记容量预算未通过：' + need + '/' + limit + ' 字符' }
  try {
    if (typeof engine.appendText === 'function') await engine.appendText(targetPath, noteChunk)
    else { fs.mkdirSync(path.dirname(targetPath), { recursive: true }); fs.appendFileSync(targetPath, noteChunk, 'utf8') }
    return { ok: true, path: targetPath, originResolvedBy: resolved.originResolvedBy }
  } catch (e) { return { ok: false, code: 'proposal-apply-failed', error: '写入来源项目笔记失败：' + String(e && e.message || e) } }
}

export { resolveProjectNotesPathPre, scanUniqueEventNotes }
