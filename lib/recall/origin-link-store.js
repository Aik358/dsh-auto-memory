import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

const writeQueues = new Map()
let tempCounter = 0

export function computeCheckpointTextFingerprintPre(text) {
  const normalized = String(text == null ? '' : text).normalize('NFKC').replace(/\s+/gu, ' ').trim()
  return createHash('sha256').update(normalized, 'utf8').digest('hex')
}

function storeKey(storePath) {
  if (typeof storePath !== 'string' || !storePath.trim()) throw new TypeError('storePath must be a non-empty string')
  return path.resolve(storePath)
}

async function readStore(filePath) {
  let text
  try { text = await readFile(filePath, 'utf8') }
  catch (error) { if (error && error.code === 'ENOENT') return { found: false, links: {} }; throw error }
  try {
    const parsed = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !parsed.links || typeof parsed.links !== 'object' || Array.isArray(parsed.links)) return { found: false, corrupt: true, links: {} }
    return { found: true, links: parsed.links }
  } catch (_) { return { found: false, corrupt: true, links: {} } }
}

async function withStoreQueue(filePath, operation) {
  const prior = writeQueues.get(filePath) || Promise.resolve()
  let unlock
  const gate = new Promise((resolve) => { unlock = resolve })
  const tail = prior.catch(() => {}).then(() => gate)
  writeQueues.set(filePath, tail)
  await prior.catch(() => {})
  try { return await operation() }
  finally { unlock(); if (writeQueues.get(filePath) === tail) writeQueues.delete(filePath) }
}

async function atomicWriteJson(filePath, value) {
  await mkdir(path.dirname(filePath), { recursive: true })
  const tempPath = filePath + '.tmp-' + process.pid + '-' + (++tempCounter)
  try {
    await writeFile(tempPath, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' })
    await rename(tempPath, filePath)
  } catch (error) { try { await rm(tempPath, { force: true }) } catch (_) {}; throw error }
}

export async function upsertOriginLinkPre(storePath, record, opts = {}) {
  const filePath = storeKey(storePath)
  if (!record || typeof record !== 'object' || Array.isArray(record)) throw new TypeError('record must be an object')
  const eventId = typeof record.eventId === 'string' ? record.eventId : ''
  const cpKey = typeof record.cpKey === 'string' ? record.cpKey : ''
  if (!eventId || !cpKey) throw new TypeError('record.eventId and record.cpKey are required')
  const key = eventId + '#' + cpKey
  return withStoreQueue(filePath, async () => {
    const current = await readStore(filePath)
    const priorLinks = current.corrupt ? {} : current.links
    const { text, textFingerprint, updatedAt: _ignoredUpdatedAt, ...details } = record
    const fingerprint = typeof text === 'string' ? computeCheckpointTextFingerprintPre(text) : (typeof textFingerprint === 'string' ? textFingerprint : '')
    if (!fingerprint) throw new TypeError('record.text or record.textFingerprint is required')
    const now = Number(opts.nowMs)
    const link = { ...details, eventId, cpKey, textFingerprint: fingerprint, algorithmVersion: '1', updatedAt: Number.isFinite(now) ? now : Date.now() }
    const links = { ...priorLinks, [key]: link }
    await atomicWriteJson(filePath, { version: 1, links })
    return { ok: true, key, link }
  })
}

export async function getOriginLinkPre(storePath, eventId, cpKey, currentText) {
  const filePath = storeKey(storePath)
  let current
  try { current = await readStore(filePath) }
  catch (error) { if (error && error.code === 'ENOENT') return { found: false }; throw error }
  if (current.corrupt) return { found: false, error: 'link-store-corrupt' }
  const key = String(eventId || '') + '#' + String(cpKey || '')
  const link = current.links[key]
  if (!link || typeof link !== 'object') return { found: false }
  if (typeof link.textFingerprint !== 'string' || link.textFingerprint !== computeCheckpointTextFingerprintPre(currentText)) return { found: false, stale: true }
  return { found: true, link }
}
