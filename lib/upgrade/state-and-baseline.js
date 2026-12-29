import path from 'node:path'
import { mkdir, writeFile } from 'node:fs/promises'
import { existsSync, readFileSync, mkdirSync, copyFileSync, unlinkSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { memoryDir } from '../datadir.js'
import { withSharedStateLock, acquireSharedStateLock, canonicalSharedStatePath } from '../shared-state-lock.js'
import { readUpgradeJobState, publishUpgradeJobState, newUpgradeJobOwner, inspectUpgradeJobOwner } from '../upgrade-job-state.js'
import { EVENT_STORE_FILENAME as V4_EVENT_STORE_FILENAME, withEventStoreLockPre } from '../event-store.js'
import { hasStableEventizedContentPre } from '../rules-layer.js'
import { writeTextAtomicPreSync, readJsonQuarantinePreSync } from '../config-io.js'
import { teamResumeGatePre, TEAM_SYNC_MEMORY_FORMAT_PRE } from '../team-sync.js'
import { packBaselinePre, unpackBaselinePre, buildBaselineWritePlanPre, classifyBaselineRollbackPre } from '../team-baseline.js'
import { readBaselineDocumentsForUploadPre, planBaselineDocumentsPre } from '../ledger-doc/baseline-documents.js'
import { resolveDshHomePre } from '../dsh-home.js'
let _deps = {}
export function setUpgradeBaselineDepsPre(d) { _deps = Object.assign({}, _deps, d || {}) }
const diag = (...a) => _deps.diag(...a)
const damDiagLine = (...a) => _deps.damDiagLine(...a)
const dshHome = () => _deps.dshHome()
export async function upgradeStatePathPreExternalPre(agent) {
    // ★★口径（本轮实测踩坑）：`state.userDir` 只在 refresh 链里赋值，**不是随时可用** ⇒
    //   本方法会在「工具调用」上下文里跑（那时可能还没 refresh 过）⇒ 必须走 authoritative 的 resolvePaths。
    //   这与「混用 this.state 与 stateFor(agent)」是同族问题的第三种表现：**别假设某个 state 字段已就绪**。
    let dir = ''
    try {
      const p = await this.resolvePaths(agent)
      dir = String((p && p.userDir) || '')
    } catch (_) { dir = '' }
    if (!dir) dir = String(this.state.userDir || '')   // 回退（已 refresh 过的场景）
    return dir ? path.join(dir, 'upgrade-state.json') : ''
}
export async function readUpgradeStatePreExternalPre(agent) {
    try {
      const file = await this.upgradeStatePathPre(agent)
      return file ? readUpgradeJobState(file) : {}
    } catch (_) { return {} }
}
export async function upgradeJobStatusPreExternalPre(agent) {
    try {
      const file = await this.upgradeStatePathPre(agent)
      if (!file) throw new Error('user-dir-unavailable')
      const state = readUpgradeJobState(file)
      const recovery = inspectUpgradeJobOwner(state, this._upgradeEpoch, this._inflightUpgradeJobs)
      const needsInspection = recovery.action === 'inspect' || (state.phase === 'running' && state.error && recovery.action !== 'recover')
      const phase = needsInspection ? 'unknown' : recovery.action === 'recover' ? 'failed' : String(state.phase || 'idle')
      return { state, phase, canStart: recovery.action === 'start' || recovery.action === 'recover', error: state.error || recovery.reason || '' }
    } catch (_) {
      return { state: {}, phase: 'unknown', canStart: false, error: 'upgrade-state-unverifiable' }
    }
}
export async function writeUpgradeStatePreExternalPre(agent, patch, options = {}) {
    try {
      const file = options.file || await this.upgradeStatePathPre(agent)
      if (!file) return { ok: false, error: 'user-dir-unavailable' }
      return await withSharedStateLock(file, () => {
        const current = readUpgradeJobState(file)
        const expected = options.expected || {}
        if (Object.keys(expected).some(key => current[key] !== expected[key])) {
          return { ok: false, dropped: true, error: 'upgrade-state-changed' }
        }
        const next = Object.assign({}, current, patch || {})
        publishUpgradeJobState(file, next)
        try { this.state.upgradeState = next } catch (_) {}
        return { ok: true, path: file }
      })
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) }
    }
}
export function writeOwnedUpgradeStatePreExternalPre(agent, job, patch) {
    return this.writeUpgradeStatePre(agent, patch, {
      file: job.file, expected: { phase: 'running', jobId: job.id, epoch: job.epoch },
    })
}
export async function claimUpgradeJobPreExternalPre(agent, opts) {
    const resolved = await this.upgradeStatePathPre(agent)
    if (!resolved) return { ok: false, error: 'user-dir-unavailable' }
    const file = path.join(await canonicalSharedStatePath(path.dirname(resolved)), path.basename(resolved))
    this._inflightUpgradeJobs ??= new Map()
    this._upgradeEpoch ||= randomUUID()
    return withSharedStateLock(file, () => {
      const previous = readUpgradeJobState(file)
      const local = [...this._inflightUpgradeJobs.values()].find(job => job.file === file && !job.terminal)
      if (local && (previous.phase !== 'running' || previous.jobId !== local.id || previous.epoch !== local.epoch)) {
        return { ok: true, jobId: local.id, reused: true, message: '本实例已有整理任务，未重复启动' }
      }
      const recovery = inspectUpgradeJobOwner(previous, this._upgradeEpoch, this._inflightUpgradeJobs)
      if (recovery.action === 'reuse') {
        return { ok: true, jobId: previous.jobId, reused: true, message: '已有实例认领整理任务，未重复启动' }
      }
      if (recovery.action === 'inspect') {
        return { ok: false, error: 'upgrade-state-unverifiable', detail: recovery.reason, message: '上次整理任务的归属或结算无法确认，已暂停再次启动' }
      }
      const owner = newUpgradeJobOwner()
      const job = { id: 'upg_' + randomUUID(), epoch: this._upgradeEpoch, file, owner,
        executorSessionId: '', workspaces: [], pendingWrites: new Set() }
      const next = Object.assign({}, previous, {
        phase: 'running', jobId: job.id, epoch: job.epoch, owner, startedAt: Date.now(), finishedAt: null,
        runId: job.id, scope: (opts && opts.scope) || 'all', perWorkspace: [],
        subagentSessionIds: [], evidenceBaseline: [], evidenceVerdict: null, evidenceNote: '',
        agentOptions: { provider: String((opts && opts.provider) || ''), model: String((opts && opts.model) || ''), effort: String((opts && opts.effort) || '') },
        summary: '', error: '', notified: false,
      })
      publishUpgradeJobState(file, next)
      this._inflightUpgradeJobs.set(job.id, job)
      try { this.state.upgradeState = next } catch (_) {}
      if (recovery.action === 'recover') diag('upgrade recovered proven-dead job ' + previous.jobId)
      return { ok: true, jobId: job.id, job }
    })
}
export async function snapshotUpgradeEvidencePreExternalPre(rows) {
    const out = []
    try {
      const fsp = await import('node:fs/promises')
      const pathm = await import('node:path')
      const crypto2 = await import('node:crypto')
      for (const r of (Array.isArray(rows) ? rows : [])) {
        const rec = { wsKey: String((r && r.wsKey) || ''), name: String((r && (r.name || r.wsKey)) || ''), dir: String((r && r.dir) || ''), ok: false, eventCount: 0, stableEventCount: 0, checkpointCount: 0, planDigest: '', reason: '' }
        if (!rec.dir) { rec.reason = 'no-dir'; out.push(rec); continue }
        try {
          const handoff = pathm.join(rec.dir, 'handoff')
          try {
            const parsed = JSON.parse(await fsp.readFile(pathm.join(handoff, V4_EVENT_STORE_FILENAME), 'utf8'))
            const evs = Array.isArray(parsed && parsed.events) ? parsed.events : []
            rec.eventCount = evs.length
            rec.stableEventCount = evs.filter((event) => hasStableEventizedContentPre([event])).length
            rec.checkpointCount = evs.reduce((acc, e) => acc + (Array.isArray(e && e.checkpoints) ? e.checkpoints.length : 0), 0)
          } catch (eEv) {
            if (eEv && eEv.code === 'ENOENT') { rec.eventCount = 0; rec.checkpointCount = 0 }
            else { rec.reason = 'event-store-unreadable'; out.push(rec); continue }
          }
          try {
            rec.planDigest = crypto2.createHash('sha256').update(await fsp.readFile(pathm.join(handoff, 'PLAN.md'), 'utf8')).digest('hex').slice(0, 16).toLowerCase()
          } catch (ePlan) {
            if (ePlan && ePlan.code === 'ENOENT') rec.planDigest = ''
            else { rec.reason = 'plan-unreadable'; out.push(rec); continue }
          }
          rec.ok = true
          out.push(rec)
        } catch (eOne) { rec.reason = 'snapshot-threw'; out.push(rec) }
      }
    } catch (e) { try { diag('snapshotUpgradeEvidencePre failed: ' + damDiagLine(e)) } catch (_) {} }
    return out
}
export async function uploadBaselinePreExternalPre(opts) {
    try {
      // ★#510（2026-11-02）：**参数契约必须与函数体一致**。
      //   缺陷：方法体上一批改成按工作区解析（resolvePathsSyncForBaseline(o.ws)），但签名仍是无参、
      //   模块作用域里根本没有 o ⇒ 首句即 ReferenceError，被最外层 catch 吞成
      //   {ok:false, reason:'upload-threw: ...'} ⇒ 合法工作区请求也永远失败、队列零新增。
      //   ★教训：那条注释当时写的「★#510 修复」分析完全正确，但**签名与 handler 没同步改**——
      //     修复标记不构成已修证据，必须双向核对形参与实参（静态 grep 与 node --check 全绿也发现不了）。
      //   修法：显式收参数，兼容两种形态（handler 传对象；老调用点传裸 ws 字符串）。
      const o = (opts && typeof opts === 'object') ? opts : { ws: opts }
      const p = this.resolvePathsSyncForBaseline(o.ws)
      if (!p || !p.ok) return { ok: false, reason: (p && p.reason) || 'paths-unavailable' }
      const files = {}
      // ① 必选：事件库
      const evPath = path.join(p.handoffDir, V4_EVENT_STORE_FILENAME)
      if (!existsSync(evPath)) return { ok: false, reason: 'event-store-missing' }
      files['event-store.json'] = readFileSync(evPath, 'utf8')
      // ② 可选：白板 / 项目笔记 / 用户级记忆（有就带，没有不影响）
      const opt = [
        ['PLAN.md', path.join(p.handoffDir, 'PLAN.md')],
        ['MEMORY.project.md', String(p.notesPath || '')],
        ['MEMORY.user.md', String(p.userFile || '')],
      ]
      for (const pair of opt) {
        try { if (pair[1] && existsSync(pair[1])) files[pair[0]] = readFileSync(pair[1], 'utf8') } catch (_) {}
      }
      // ③ 当前维护文档：只读 documents/，不扫描 handoff-*.md 旧快照。
      const documents = await readBaselineDocumentsForUploadPre({ handoffDir: p.handoffDir })
      if (!documents.ok) return { ok: false, reason: 'document-upload-failed: ' + String(documents.reason || '') }
      Object.assign(files, documents.files)
      // ④ 打包（outbox kind/key 与幂等键保持不变）
      const member = (this._teamIdentity && typeof this._teamIdentity === 'object') ? this._teamIdentity : {}
      const packed = packBaselinePre({
        files: files,
        by: { id: String(member.memberId || member.id || ''), name: String(member.name || '') },
        memoryFormat: String(TEAM_SYNC_MEMORY_FORMAT_PRE || ''),
      })
      if (!packed || packed.ok !== true) return { ok: false, reason: 'pack-failed: ' + String((packed && packed.reason) || '') }
      // ④ 入队（固定 key ⇒ outbox 原位替换 + 服务端按 idemKey UPSERT ⇒ 远端永远只有 1 条）
      if (!this._teamOutbox || typeof this._teamOutbox.enqueue !== 'function') return { ok: false, reason: 'team-off' }
      const r = this._teamOutbox.enqueue({ kind: 'baseline', key: 'baseline:current', payload: packed.payload })
      if (!r || r.ok !== true) return { ok: false, reason: String((r && r.reason) || 'enqueue-failed') }
      return {
        ok: true,
        checksum: packed.payload.checksum,
        packedBytes: packed.payload.packedBytes,
        size: Number(r.size) || 0,
        updated: !!(r.updated),
        documents: documents.documents.length,
      }
    } catch (e) {
      return { ok: false, reason: 'upload-threw: ' + damDiagLine(e) }
    }
}
export function readBaselineOfferPreExternalPre() {
    try {
      const f = path.join(dshHome(), 'memory', 'team', 'baseline-offer.json')
      const r = readJsonQuarantinePreSync(f)
      if (!r || r.ok !== true || !r.value || typeof r.value !== 'object') return { ok: true, offer: null }
      const o = r.value
      return {
        ok: true,
        offer: {
          checksum: String(o.checksum || ''),
          at: Number(o.at) || 0,
          by: (o.by && typeof o.by === 'object') ? { id: String(o.by.id || ''), name: String(o.by.name || '') } : { id: '', name: '' },
          memoryFormat: String(o.memoryFormat || ''),
          rawBytes: Number(o.rawBytes) || 0,
          packedBytes: Number(o.packedBytes) || 0,
          names: Array.isArray(o.names) ? o.names : [],
          receivedAt: Number(o.receivedAt) || 0,
        },
      }
    } catch (e) { return { ok: false, reason: 'read-offer-threw: ' + damDiagLine(e) } }
}
export async function applyBaselineOfferPreExternalPre(opts) {
    const o = (opts && typeof opts === 'object') ? opts : {}
    let releaseApply
    const atomicWriter = typeof o.writeTextAtomicPreSync === 'function' ? o.writeTextAtomicPreSync : writeTextAtomicPreSync
    try {
      const offerRes = this.readBaselineOfferPre()
      if (!offerRes.ok) return { ok: false, reason: offerRes.reason }
      const offer = offerRes.offer
      if (!offer || !offer.checksum) return { ok: false, reason: 'no-offer' }
      // ★#485 修复（2026-11-02）：**应用必须绑定用户看到的那个 checksum**。
      //   缺陷：用户先搜到 offer A（界面显示 A 的 checksum），后台下行随时可能把 baseline-offer.json
      //   换成同格式但内容不同的 B ⇒ 点「应用」时实际应用的是 B，且不报错。
      //   ⇒ 请求必须带 expectedChecksum，与当前 offer 不一致要**拒绝并要求刷新重确认**。
      // ★#516（2026-11-02）：**缺失 expectedChecksum 不再放行**。
      //   原判据是 `if (_expSum && _expSum !== ...)` —— 空串直接短路成「通过」，
      //   于是「前端根本不传」这条路把整道校验跳过去了（实测：造一份真 offer、不传 expected，
      //   能一路走到 unpack-failed，说明 checksum 门被完全绕过）。
      //   判据修正：**「用户确认的那一份」必须是被携带的值；缺失 = 拒绝，不是放行。**
      //   引擎层是唯一真源（路由层只是把它翻译成 HTTP 码），两层都必须硬。
      const _expSum = String(o.expectedChecksum || '').trim()
      if (!_expSum) {
        return { ok: false, reason: 'expected-checksum-required', hint: '应用基线必须携带用户看到的 checksum（先搜索再带 offer.checksum）' }
      }
      if (_expSum !== String(offer.checksum || '')) {
        return { ok: false, reason: 'checksum-changed', expected: _expSum, actual: String(offer.checksum || ''), hint: '远端基线已变化，请重新查询后再确认应用' }
      }
      // 读整包原文
      const f = path.join(dshHome(), 'memory', 'team', 'baseline-offer.json')
      const raw = readJsonQuarantinePreSync(f)
      const pkg = (raw && raw.ok === true && raw.value) ? raw.value : null
      if (!pkg || !pkg.body) return { ok: false, reason: 'offer-body-missing' }
      if (String(pkg.checksum || '') !== _expSum) return { ok: false, reason: 'checksum-changed', expected: _expSum, actual: String(pkg.checksum || '') }
      // ② 解包 + 验 checksum（核心安全门）
      const un = unpackBaselinePre(pkg)
      if (!un || un.ok !== true) return { ok: false, reason: 'unpack-failed: ' + String((un && un.reason) || '') }
      // ③ 版本闸门（§B2 已有口径：版本不一致必须先升级，不能硬塞）
      const localFmt = String(TEAM_SYNC_MEMORY_FORMAT_PRE || '')
      const peerFmt = String(un.meta.memoryFormat || '')
      if (peerFmt && localFmt && peerFmt !== localFmt) {
        return { ok: false, reason: 'memory-format-mismatch: peer=' + peerFmt + ' local=' + localFmt }
      }
      // 与当前完全相同 ⇒ 短路（除非 force）
      if (o.force !== true) {
        try {
          const curP = this.resolvePathsSyncForBaseline(o.ws)
          const curEv = curP && curP.ok ? path.join(curP.handoffDir, V4_EVENT_STORE_FILENAME) : ''
          if (curEv && existsSync(curEv)) {
            // 当前库的内容指纹：只算 event-store 单文件（与整包 checksum 不同维度），
            // ⇒ 这里不做「已是最新」短路，交给 force 语义统一处理（少一处判据就少一处漂移）。
            const curSum = { ok: true, same: false }
            if (curSum && curSum.ok === true && curSum.same === true) return { ok: true, applied: [], reason: 'already-current' }
          }
        } catch (_) { /* 短路失败不影响主流程 */ }
      }
      // Serialize baseline preflight against other applies sharing the same team configuration.
      try { releaseApply = await acquireSharedStateLock(this._configPath + '.baseline-apply', { timeoutMs: 250 }) }
      catch (e) { return { ok: false, reason: 'baseline-lock-failed: ' + damDiagLine(e) } }
      // 维护文档冲突必须在任何暂停/写入之前逐文档裁决；force 不等于覆盖授权。
      const bp = this.resolvePathsSyncForBaseline(o.ws)
      if (!bp || !bp.ok) return { ok: false, reason: 'paths-unavailable' }
      const documentPlan = await planBaselineDocumentsPre({ files: un.files, handoffDir: bp.handoffDir, resolutions: o.documentResolutions || {} })
      if (!documentPlan.ok) return { ok: false, reason: documentPlan.reason, conflicts: documentPlan.conflicts || [], documentsAudit: documentPlan.audit || [] }
      const targets = {
        'event-store.json': path.join(bp.handoffDir, V4_EVENT_STORE_FILENAME),
        'PLAN.md': path.join(bp.handoffDir, 'PLAN.md'),
        'MEMORY.project.md': String(bp.notesPath || ''),
        'MEMORY.user.md': String(bp.userFile || ''),
        ...documentPlan.targets,
      }
      const planResult = buildBaselineWritePlanPre(documentPlan.filesToWrite, targets)
      if (!planResult || planResult.ok !== true) {
        return { ok: false, reason: 'write-plan-invalid: ' + String(planResult?.reason || 'unknown'), missingTargets: planResult?.missingTargets || [] }
      }
      const plan = planResult.plan

      const owner = 'baseline-applying:' + randomUUID()
      let initialPause
      try {
        initialPause = await this.saveConfig({ teamPaused: true, teamPausedReason: owner }, cfg => cfg.teamPaused === true ? 'already-paused' : '')
      } catch (e) { return { ok: false, reason: 'pause-failed: ' + damDiagLine(e) } }
      if (!this._teamPaused) {
        this._teamPaused = true
        this._baselinePauseOwner = owner
      }
      this._teamEpoch = (this._teamEpoch || 0) + 1
      const finish = async (result, canResume) => {
        let cfg = initialPause.config
        let resumed = false
        let resumeReason = canResume ? initialPause.pauseSkipped || '' : 'baseline-write-failed'
        if (canResume && !initialPause.pauseSkipped) {
          try {
            const saved = await this.saveConfig({ teamPaused: false, teamPausedReason: '' }, current => {
              if (current.teamPaused !== true || current.teamPausedReason !== owner) return 'pause-changed'
              const gate = teamResumeGatePre({ config: current, _teamSync: this._teamSync })
              return gate.ok === true ? '' : gate.reason
            })
            cfg = saved.config
            resumed = !saved.pauseSkipped
            resumeReason = saved.pauseSkipped || ''
          } catch (e) { resumeReason = 'resume-failed: ' + damDiagLine(e) }
        }
        if (this._baselinePauseOwner === owner) {
          this._teamPaused = cfg.teamPaused === true
          this._baselinePauseOwner = null
        }
        const teamPaused = this._teamPaused === true || cfg.teamPaused === true
        return { ...result, resumed: resumed && !teamPaused, teamPaused, resumeReason: resumeReason || (teamPaused ? 'manual-pause' : '') }
      }

      const ts = new Date().toISOString().replace(/[:.]/g, '-')
      const backupDir = path.join(bp.handoffDir, 'backup-baseline-' + ts + '-' + owner.slice('baseline-applying:'.length))
      const applied = []
      const existed = new Set()
      let phase = 'lock'
      let failure = null
      try {
        await withEventStoreLockPre(targets['event-store.json'], async () => {
          phase = 'backup'
          mkdirSync(backupDir, { recursive: true })
          for (const item of plan) {
            if (!existsSync(item.target)) continue
            const backupPath = path.join(backupDir, item.name)
            mkdirSync(path.dirname(backupPath), { recursive: true })
            copyFileSync(item.target, backupPath)
            existed.add(item.name)
          }
          phase = 'write'
          let writing = null
          try {
            for (const item of plan) {
              writing = item.name
              const written = atomicWriter(item.target, String(documentPlan.filesToWrite[item.name]))
              if (!written || written.ok === false) throw new Error('write failed: ' + item.name + ' ' + String(written?.error || ''))
              applied.push(item.name)
            }
          } catch (error) {
            if (!applied.length) throw error
            // Restore only our successful writes while still holding the same event lock.
            const restored = [], removed = [], failed = []
            for (const item of plan) {
              if (!applied.includes(item.name)) continue
              try {
                if (existed.has(item.name)) {
                  copyFileSync(path.join(backupDir, item.name), item.target)
                  restored.push(item.name)
                } else {
                  if (existsSync(item.target)) unlinkSync(item.target)
                  removed.push(item.name)
                }
              } catch (restoreError) { failed.push({ name: item.name, error: damDiagLine(restoreError) }) }
            }
            const verdict = classifyBaselineRollbackPre({ planned: applied, restored, removed, failed })
            const line = damDiagLine(error)
            failure = {
              ok: false, reason: 'write-failed: ' + verdict.verdict + ' | ' + verdict.reason + ' | ' + line,
              backup: backupDir, applied, rolledBack: verdict.rolledBack || [], rollbackFailed: verdict.failedItems || [],
              failedItems: [{ name: writing, error: line }], documentsAudit: documentPlan.audit,
            }
          }
        })
      } catch (error) {
        const line = damDiagLine(error)
        if (failure) failure.reason += ' | ' + line
        else failure = {
          ok: false, reason: (applied.length ? 'write-unconfirmed: ' : phase === 'backup' ? 'backup-failed: ' : 'write-not-started: ') + line,
          backup: backupDir, applied, rolledBack: [], rollbackFailed: [],
        }
      }
      if (failure) return await finish(failure, applied.length === 0)

      try { await this.refreshEventStatePre(undefined) } catch (_) {}
      return await finish({ ok: true, applied, backup: backupDir, checksum: un.meta.checksum, ...(documentPlan.documents.length ? { documents: documentPlan.documents.length, documentsAudit: documentPlan.audit } : {}) }, true)
    } catch (e) {
      return { ok: false, reason: 'apply-threw: ' + damDiagLine(e) }
    } finally {
      if (releaseApply) {
        try { releaseApply() } catch (e) { diag('baseline lock release failed: ' + damDiagLine(e)) }
      }
    }
}
export function resolvePathsSyncForBaselineExternalPre(ws) {
    try {
      const wantWs = String(ws == null ? '' : ws).trim()
      if (wantWs) {
        const projectDir = this.projectDirOf(wantWs)
        return {
          ok: true, ws: wantWs, wsBound: true, projectDir,
          handoffDir: path.join(projectDir, 'handoff'),
          notesPath: path.join(projectDir, 'MEMORY.md'),
          userFile: path.join(this.userDirOf(), 'MEMORY.md'),
        }
      }
      // 兼容：无 ws 时仍允许用已装配的路径对象（测试桩/老调用点），但**不再读 state 全局槽**
      const p = this._lastPaths || this.paths || null
      if (p && (p.handoffDir || p.userFile)) {
        return Object.assign({ ok: true, wsBound: p.wsBound !== false }, p)
      }
      return { ok: false, reason: 'ws-required' }
    } catch (e) { return { ok: false, reason: 'paths-threw: ' + damDiagLine(e) } }
}
export async function reflectAutoExternalPre(agent) {
    const p = await this.resolvePaths(agent)
    const pending = await this.detectPendingReflection(p.projectDir, p.reflectDir, { strict: true })
    if (!pending) return '没有待反思的日志。'
    const logText = await this.readTextSafe(path.join(p.projectDir, pending.logName))
    if (!logText.trim()) return '没有待反思的日志。'
    const entries = logText.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('- '))
    const bullet = entries.length ? entries.map((l) => '- ' + l.slice(2)).join('\n') : '(无条目)'
    const text = [
      '## 成果回顾',
      bullet,
      '## 问题与教训',
      '- (待补充)',
      '## 下一步要点',
      '- (待补充)',
    ].join('\n\n')
    try {
      return await this.saveReflection(pending.date, text, agent, { expectedDigest: pending.expectedDigest })
    } catch (error) {
      if (error?.code === 'MEMORY_CONFLICT' || error?.message?.includes('failed:conflict-external-edit')) {
        return '该日反思已变更，未覆盖。'
      }
      throw error
    }
}
export async function summarizePeriodExternalPre(period, agent, force) {
    // 全局统揽(2026-09-01):时段总结不再绑定单一工作区——聚合所有工作区的日志,
    // 源文件列表与缓存都走用户级目录(~/.dsh/memory/summaries/),换工作区总结内容与缓存不变。
    const today = this.memToday()
    const gp = this.globalPaths()
    const cacheFile = path.join(gp.summariesDir, today + '-' + period + '.json')
    if (!force && cacheFile) {
      try {
        const raw = await this.readTextSafe(cacheFile)
        if (raw) {
          const j = JSON.parse(raw)
          if (j && j.summary && Array.isArray(j.works)) return { summary: j.summary, works: j.works, generatedAt: j.generatedAt || Date.now(), cached: true }
        }
      } catch (e) {}
    }
    // 候选条目:全局扫描所有工作区(当前时段用今天的日志,昨天用昨天的)
    const scanDate = (period === '昨天') ? (this.state.recentLogs[0] ? this.state.recentLogs[0].date : this.memTodayOfOffset(-1)) : today
    const wsLogs = await this.listAllWorkspaceLogs(scanDate)
    // 兼容:若全局扫描为空(如记忆根迁移中),降级到当前工作区旧路径
    let items = wsLogs.flatMap((w) => w.lines)
    let sourceFiles = wsLogs.map((w) => path.join(this.expandUserPath(this.config.memoryRoot) || memoryDir('workspaces'), w.ws, `${w.date}.md`))
    if (!wsLogs.length) {
      try {
        const paths = await this.resolvePaths(agent)
        const legacy = (period === '昨天')
          ? (this.state.recentLogs[0] ? [{ file: path.join(paths.projectDir, this.state.recentLogs[0].date + '.md'), text: this.state.recentLogs[0].text }] : [])
          : [{ file: paths.logPath, text: '' }]
        items = (period === '昨天') ? legacy.flatMap((x) => x.text.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('- ')).map((l) => l.replace(/^- /, ''))) : (this.periodSummary().groups || {})[period] || []
        sourceFiles = legacy.map((x) => x.file)
      } catch (e) {}
    }
    if (!items.length) return { summary: '', works: [], cached: true, generatedAt: Date.now() }
    const prompt = [
      '你是一个温暖、细腻的生活助理。请只根据本 prompt 下方已聚合的工作条目总结；不要再次读取文件或调用其它工具。',
      '来源文件（仅供出处说明，不要重复读取）：' + sourceFiles.join(' | '),
      '下方条目已按“' + period + '”时段筛选（昨天则为整份昨天日志），共 ' + items.length + ' 条候选记录：',
      items.map((x) => '- ' + String(x)).join('\n'),
      '1. 写一段生活化总结(80-160字),像朋友聊天:概括完成的事、是否收尾、可能的烦恼(温和带过,看不出就跳过);不要列表、不要小标题、不要"总结:"前缀。',
      '2. 把原始记录归纳成若干项“工作”(3-6项),每项给简短标题(8-16字),并列出细点(每项2-4条)。',
      '输出格式(严格遵守,不要多余文字):',
      '[SUMMARY]', '<生活化总结>', '[WORK] <工作标题1>', '- <细点1>', '- <细点2>',
    ].join('\n')
    const text = await this.runSubagent(prompt, 'auto-memory-summarize', agent)
    if (!text) return { summary: '', works: [], cached: false, generatedAt: Date.now() }
    // 解析 [SUMMARY]/[WORK]/- 结构
    let summary = ''
    const works = []
    let cur = null
    for (const raw of text.split('\n')) {
      const l = raw.trim()
      if (!l) continue
      if (l.startsWith('[SUMMARY]')) continue
      if (l.startsWith('[WORK]')) { cur = { title: l.slice(6).trim(), points: [] }; works.push(cur); continue }
      if (l.startsWith('- ') || l.startsWith('• ')) {
        const pt = l.replace(/^[-•]\s*/, '').trim()
        if (cur && pt) cur.points.push(pt)
        else if (pt) summary += (summary ? '\n' : '') + pt
        continue
      }
      if (!cur && l) summary += (summary ? '\n' : '') + l
    }
    const result = { summary, works, generatedAt: Date.now(), cached: false }
    if (cacheFile) {
      try { await mkdir(path.dirname(cacheFile), { recursive: true }); await writeFile(cacheFile, JSON.stringify(result, null, 2), 'utf8') } catch (e) {}
    }
    return result
}
export async function greetTodayExternalPre(agent) {
    const hour = new Date().getHours()
    const seg = hour < 6 ? 'morning' : hour < 9 ? 'morning' : hour < 12 ? 'forenoon' : hour < 14 ? 'noon' : hour < 18 ? 'afternoon' : 'evening'
    const segLabel = { morning: '早上', forenoon: '上午', noon: '中午', afternoon: '下午', evening: '晚上' }[seg]
    // 全局统揽(2026-09-01):问候缓存迁用户级目录(跨工作区共享同一份),引用条目聚合全部工作区今日日志
    const gp = this.globalPaths()
    const greetFile = path.join(gp.greetDir, this.memToday() + '.json')
    // 已有该时段缓存 → 直接返回
    try {
      const raw = await this.readTextSafe(greetFile)
      if (raw) {
        const j = JSON.parse(raw)
        if (j && j[seg]) return { greeting: j[seg], cached: true }
      }
    } catch (e) {}
    // 今日记录(供问候引用最近几条;聚合所有工作区,统揽全局)
    const wsLogs = await this.listAllWorkspaceLogs(this.memToday())
    let items = wsLogs.flatMap((w) => w.lines.map((l) => l.replace(/^- \d{2}:\d{2} /, '').replace(/^- /, ''))).slice(-6)
    if (!items.length) {
      // 兼容降级:全局扫描为空时回落当前工作区
      items = (this.state.logText || '').split('\n').map((l) => l.trim()).filter((l) => l.startsWith('- ')).map((l) => l.replace(/^- \d{2}:\d{2} /, '').replace(/^- /, '')).slice(-6)
    }
    const prompt = [
      '你是一个温暖的生活助理。现在是' + segLabel + ',请给用户写一句简短的拟人化问候(30-60字),像朋友一样:',
      '- 按时间段自然问候(' + segLabel + '好/辛苦了之类),自然提起今天完成的主要工作(挑1-2件最重要的),可以带一句贴心提醒(如早点休息)',
      '- 语气轻松温暖,不要列表、不要"总结:"、不要感叹号堆砌、不要 emoji',
      '- 只输出问候语本身,不要任何前后缀',
      '',
      '今天已记录的工作(选重要的提):',
      (items.length ? items.map((x) => '- ' + x).join('\n') : '(今天还没有记录)'),
    ].join('\n')
    const text = await this.runSubagent(prompt, 'auto-memory-greet', agent)
    if (!text) return { greeting: '', cached: false }
    // 合并写缓存(同一天多时段共存)
    let all = {}
    try { const raw = await this.readTextSafe(greetFile); if (raw) { const j = JSON.parse(raw); if (j) all = j } } catch (e) {}
    all[seg] = text
    try { await mkdir(gp.greetDir, { recursive: true }); await writeFile(greetFile, JSON.stringify(all, null, 2), 'utf8') } catch (e) {}
    return { greeting: text, cached: false }
}
