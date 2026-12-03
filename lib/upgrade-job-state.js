import { randomUUID } from 'node:crypto'
import { closeSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'

export function readUpgradeJobState(file) {
  let raw
  try {
    raw = readFileSync(file, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return {}
    throw error
  }
  const state = JSON.parse(raw)
  if (!state || typeof state !== 'object' || Array.isArray(state)) {
    throw new Error('invalid upgrade job state')
  }
  return state
}

// The caller holds the shared state lock. Publish complete JSON for lock-free readers.
export function publishUpgradeJobState(file, state) {
  const temp = file + '.' + randomUUID() + '.tmp'
  const fd = openSync(temp, 'wx')
  try {
    try { writeFileSync(fd, JSON.stringify(state, null, 2), 'utf8') }
    finally { closeSync(fd) }
    renameSync(temp, file)
  } catch (error) {
    try { unlinkSync(temp) } catch (_) {}
    throw error
  }
}

export function newUpgradeJobOwner() {
  return { host: hostname(), pid: process.pid, dispatch: 'unstarted' }
}

export function inspectUpgradeJobOwner(state, epoch, inflightJobs) {
  if (state.phase !== 'running') return { action: 'start' }
  if (!state.jobId || !state.epoch) return { action: 'inspect', reason: 'identity-missing' }
  if (state.epoch === epoch && inflightJobs?.has(state.jobId)) return { action: 'reuse' }
  const owner = state.owner
  if (owner?.host !== hostname() || !Number.isSafeInteger(owner?.pid) || owner.pid <= 0) {
    return { action: 'inspect', reason: 'owner-unverified' }
  }
  try {
    process.kill(owner.pid, 0)
    return { action: 'reuse' }
  } catch (error) {
    if (error.code === 'ESRCH' && (owner.dispatch === 'unstarted' || owner.dispatch === 'local')) {
      return { action: 'recover' }
    }
    return { action: 'inspect', reason: 'execution-unverified' }
  }
}
