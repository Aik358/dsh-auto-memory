import * as fs from 'node:fs/promises'
import path from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { withSharedStateLock } from '../../../../lib/shared-state-lock.js'

const clone = (value) => JSON.parse(JSON.stringify(value))
const digest = (value) => 'sha256:' + createHash('sha256').update(JSON.stringify(value), 'utf8').digest('hex')
const failure = (error, extra = {}) => ({ ok: false, error, ...extra })

/** Synthetic, append-only event sink; no production event-store import. */
export class SyntheticEventSink {
  constructor(filePath, { appliedOpsCap = 500 } = {}) {
    if (!path.isAbsolute(filePath)) throw new TypeError('sink-path-invalid')
    this.filePath = filePath
    this.appliedOpsCap = appliedOpsCap
    this.failures = []
    this.appendCalls = 0
    this.onAppend = arguments[1]?.onAppend || null
  }

  async _read() {
    try { return JSON.parse(await fs.readFile(this.filePath, 'utf8')) } catch (error) {
      if (error.code !== 'ENOENT') throw error
      return { schema: 'r4-synthetic-sink-v1', events: [], appliedOps: {} }
    }
  }
  async _write(state) {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true })
    const temp = this.filePath + '.' + process.pid + '.' + randomBytes(4).toString('hex') + '.tmp'
    try { await fs.writeFile(temp, JSON.stringify(state, null, 2) + String.fromCharCode(10)); await fs.rename(temp, this.filePath) }
    finally { try { await fs.unlink(temp) } catch (error) { if (error.code !== 'ENOENT') throw error } }
  }
  failAppend({ eventId, phase, call }) {
    this.failures.push({ eventId, phase, call, error: 'synthetic-' + phase + '-failure' })
  }
  _injected(eventId, phase) {
    const index = this.failures.findIndex((item) => item.eventId === eventId && item.phase === phase)
    if (index < 0) return null
    return this.failures.splice(index, 1)[0]
  }
  _recoverLedger(state, eventId, key) {
    const ev = state.events.find((item) => item.id === eventId)
    const checkpoint = ev?.checkpoints.find((item) => item.storageOpId === key)
    if (!checkpoint) return null
    return { at: checkpoint.at, operationDigest: checkpoint.operationDigest, payloadDigest: checkpoint.payloadDigest }
  }
  async append(eventId, { phase, opId, operationDigest, checkpoint }) {
    return withSharedStateLock(this.filePath, async () => {
      const state = await this._read()
      const ev = state.events.find((item) => item.id === eventId)
      if (!ev) return failure('event-id-unavailable')
      const storageOpId = opId + ':' + phase
      this.appendCalls++
      const injected = this._injected(eventId, phase)
      if (injected) return failure(injected.error, { eventId, phase })
      const payloadDigest = digest({ operationDigest, checkpoint })
      const key = eventId + ':' + storageOpId
      const existing = Object.prototype.hasOwnProperty.call(state.appliedOps, key)
        ? state.appliedOps[key] : this._recoverLedger(state, eventId, storageOpId)
      if (existing !== null && existing !== undefined) {
        if (typeof existing === 'number') return failure('op-payload-unverifiable', { eventId, phase })
        if (!existing || existing.operationDigest !== operationDigest || existing.payloadDigest !== payloadDigest) {
          return failure('op-payload-mismatch', { eventId, phase })
        }
        const found = ev.checkpoints.find((item) => item.storageOpId === storageOpId)
        return { ok: true, deduped: true, replayed: true, checkpointId: found.checkpointId, checkpoint: clone(found), persisted: clone(found), eventId, phase }
      }
      const duplicate = ev.checkpoints.find((item) => item.storageOpId === storageOpId)
      if (duplicate) return failure('op-payload-mismatch', { eventId, phase })
      const record = { ...clone(checkpoint), checkpointId: 'ckpt_' + randomBytes(8).toString('hex'), at: Date.now(), eventId, opId, phase, storageOpId, operationDigest, payloadDigest }
      if (ev.checkpoints.some((item) => item.checkpointId === record.checkpointId)) return failure('checkpoint-id-conflict')
      ev.checkpoints.push(record)
      state.appliedOps[key] = { at: record.at, operationDigest, payloadDigest }
      const keys = Object.keys(state.appliedOps)
      if (keys.length > this.appliedOpsCap) {
        keys.sort((a, b) => state.appliedOps[a].at - state.appliedOps[b].at)
        for (const old of keys.slice(0, keys.length - this.appliedOpsCap)) delete state.appliedOps[old]
      }
      await this._write(state)
      if (this.onAppend) await this.onAppend(clone(record))
      return { ok: true, deduped: false, replayed: false, checkpointId: record.checkpointId, checkpoint: clone(record), persisted: clone(record), eventId, phase }
    })
  }
  async listCheckpoints(opId) {
    const state = await this._read()
    return state.events.flatMap((event) => event.checkpoints.filter((item) => item.opId === opId).map((item) => clone(item)))
  }
  async operations() {
    const state = await this._read()
    const groups = new Map()
    for (const event of state.events) for (const checkpoint of event.checkpoints) {
      if (!checkpoint.opId) continue
      if (!groups.has(checkpoint.opId)) groups.set(checkpoint.opId, [])
      groups.get(checkpoint.opId).push(clone(checkpoint))
    }
    return [...groups].map(([opId, checkpoints]) => ({ opId, checkpoints }))
  }
  async setLegacyAppliedOp(eventId, storageOpId, at = 1) {
    return withSharedStateLock(this.filePath, async () => {
      const state = await this._read()
      state.appliedOps[eventId + ':' + storageOpId] = at
      await this._write(state)
    })
  }
  async evictLedger() {
    return withSharedStateLock(this.filePath, async () => {
      const state = await this._read()
      state.appliedOps = {}
      await this._write(state)
    })
  }
}
