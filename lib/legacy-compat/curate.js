/**
 * P2a legacy-compat/curate.js —— 旧批量审理草案与确认写盘（allowLegacyCurateWrite=true 显式回滚档专用）。
 *
 * 写盘闸门（410）保留在 index.js 的 event-curate 路由 handler 中，先于本模块的 import。
 * 严禁 import 回 lib/index.js；listUnarchivedPre（V2 共用）留在 index.js，由 this.listUnarchivedPre 调用。
 */
import { createHash, randomBytes } from 'node:crypto'
import path from 'node:path'
import { scanUnarchivedLedgersPre, groupIntoCandidateEventsPre, estimateCurationCostPre, DEFAULT_CURATE_BATCH } from '../event-plan.js'
import { eventStorePre as defaultEventStorePre, EVENT_STORE_FILENAME as V4_EVENT_STORE_FILENAME } from '../event-store.js'
import { memDateOfPre, DEFAULT_DAY_BOUNDARY_MINUTES, createEventForWorkPre, appendCheckpointPre } from '../event-write.js'

const CURATE_TOKEN_SALT = randomBytes(16).toString('hex')
const CURATE_TOKEN_TTL_MS = 10 * 60 * 1000
const _diagSeen = new Map()
function diagThrottled(key, msg, windowMs = 60000) {
  const now = Date.now()
  const last = _diagSeen.get(key) || 0
  if (now - last < windowMs) return
  _diagSeen.set(key, now)
  try { if (process.env.DAM_DEBUG_LEGACY_COMPAT === '1') process.stderr.write('[legacy-compat/curate] ' + String(msg) + String.fromCharCode(10)) } catch (_) {}
}

export function create(deps = {}) {
  const { eventStore: eventStorePre = defaultEventStorePre } = deps || {}

  async function curateUnarchivedPre(opts = {}) {
      const limit = Math.min(Math.max(Number(opts.limit) || DEFAULT_CURATE_BATCH, 1), 200)
      // ★★2026-10-26 修（审计 B 问题 5 · 我在上一批只修了 listUnarchivedPre，**漏了这里** ⇒ 又一次半修）：
      //   curate 是「审理存量账本」的入口，必须与 list 用**同一个已解析 paths**，
      //   否则「A 工作区点审理，草案来自 B 工作区」——数据错位且不报错。
      // ★★关键：**同一函数里只允许一次路径解析**（本次实测教训）——
      //   我上一版只把 list 的 paths 透传了，下面 scan 仍自己 `resolvePaths(undefined)` ⇒
      //   两处解析点可能给出不同工作区 ⇒ 「列表来自 A、草案正文来自 B」，比完全错更隐蔽。
      const pCur = opts.paths || await this.resolvePaths(undefined)
      const list = await this.listUnarchivedPre({ cursor: 0, limit, paths: pCur })
      if (!list.unarchived) return { ok: false, error: 'no-unarchived', message: '本工作区没有未归档的四段账本。' }
      const batch = list.items.slice(0, limit)
      const cost = estimateCurationCostPre(batch)
      // 草案生成：确定性聚类（不烧 token）。语义聚类属后续模型项（用户已定「模型未调好先用现有占位」）。
      const scan = await scanUnarchivedLedgersPre({ dir: pCur.handoffDir, withText: true })
      const byName = new Map(scan.ledgers.map((l) => [l.name, l]))
      const batchLedgers = batch.map((b) => byName.get(b.name)).filter(Boolean)
      const groups = groupIntoCandidateEventsPre(batchLedgers)
      const drafts = groups.map((g) => ({
        candidateId: g.candidateId,
        name: (g.goalKey || '(未识别目标)').slice(0, 80),
        summary: '由 ' + g.memberCount + ' 篇账本聚类（确定性判据：目标段首行相同，或 6 小时内且目标段有 ≥2 个共同 2-gram）。',
        members: g.members.map((m) => 'handoff/' + m.name),
        rationale: '目标段首行/时间窗+2-gram 重合',
        confidence: g.memberCount >= 2 ? 'medium' : 'low',
        sections: { goal: g.goalKey, doing: '', deadend: '', next: '' },
      }))
      if (opts.dryRun === true) {
        return { ok: true, dryRun: true, batch: batch.length, cost, groups: groups.length, draftsPreview: drafts.slice(0, 5) }
      }
      // ★★v4-H10-b（2026-10-25）：**服务端签发确认令牌**（fail-closed）。
      //   为什么要改：旧实现让客户端同时送 confirmToken 与 expectToken 再互相比对 ——
      //   那是**自证**（两个值填一样就能过）⇒ 等于没有守卫，curl 可直达。
      //   现在：令牌由本函数在**出草案时**生成并存在 engine 实例上，apply 只认这一份。
      //   ★令牌内容 = sha1(候选集 + 日期 + 进程级随机盐)，进程重启即失效（符合「短时有效」语义）。
      //   ★同时绑定**候选集**（ids），apply 时校验 candidateIds ⊆ ids ⇒ 防「换一批候选复用旧令牌」。
      const token = createHash('sha1')
        .update(drafts.map((d) => d.candidateId).sort().join(',') + '|' + memDateOfPre(Date.now(), Number(this.config.dayBoundaryMinutes) || DEFAULT_DAY_BOUNDARY_MINUTES) + '|' + CURATE_TOKEN_SALT)
        .digest('hex')
        .slice(0, 32)
      this._curateToken = {
        token,
        ids: new Set(drafts.map((d) => d.candidateId)),
        at: Date.now(),
        drafts: drafts.map((d) => ({ candidateId: d.candidateId, name: d.name, members: d.members.slice(), summary: d.summary, confidence: d.confidence, sections: d.sections })),
      }
      // ★补丁 3（Lead）：confirmToken 放 body 顶层（不放 header/cookie）—— 前端要做第二次请求。
      return { ok: true, batch: batch.length, cost, groups: groups.length, drafts, wrote: false, confirmToken: token }
    }

  async function writeCuratedEventsPre(opts = {}) {
      const ids = Array.isArray(opts.candidateIds) ? opts.candidateIds.map((x) => String(x == null ? '' : x)).filter(Boolean) : []
      const token = String(opts.confirmToken == null ? '' : opts.confirmToken)
      // ① 令牌校验（fail-closed）：必须**先拿到服务端签发的令牌**，不接受任何客户端自证。
      const rec = this._curateToken
      const expired = !rec || !Number.isFinite(Number(rec.at)) || (Date.now() - Number(rec.at)) > CURATE_TOKEN_TTL_MS
      if (!rec || !token || token !== rec.token || expired) {
        const e = new Error(expired && rec ? '确认令牌已过期，请重新生成草案' : '缺少或无效的二次确认令牌，请先生成草案')
        e.code = 'confirm-required'
        throw e
      }
      // ② 候选集必须是已签发集合的**子集**（防「换一批候选复用旧令牌」）
      const bad = ids.filter((id) => !rec.ids.has(id))
      if (!ids.length || bad.length) {
        const e = new Error(bad.length ? ('候选集含未签发项（' + bad.slice(0, 3).join(',') + '），请重新生成草案') : '缺少 candidateIds，请先生成草案')
        e.code = 'confirm-required'
        throw e
      }
      // ③ 逐条落盘（顺序：先建事件，再追加检查点）
      const p = await this.resolvePaths(undefined)
      const storePath = path.join(p.handoffDir, V4_EVENT_STORE_FILENAME)
      const today = memDateOfPre(Date.now(), Number(this.config.dayBoundaryMinutes) || DEFAULT_DAY_BOUNDARY_MINUTES)
      const byId = new Map((rec.drafts || []).map((d) => [d.candidateId, d]))
      // ★★幂等前置（2026-10-25 修复，本套件 H10-8 抓出的**真缺陷**）：
      //   首版只靠 appendCheckpointPre 的 idemKey 去重 ⇒ 重放时**仍会先建一个新事件**，
      //   只是检查点被去重 ⇒ created 恒为 1（假幂等：事件数在涨，用户看到重复事件）。
      //   正确口径：**先算出已归档集合**（与 listUnarchivedPre 完全同源：sourceRef 的 basename），
      //   若某候选的全部 members 都已归档 ⇒ 该候选整条跳过，**不建事件**。
      const archivedNames = new Set()
      try {
        // ★★必须用**顶层静态导入**的 eventStorePre，不能 `await import('./event-store.js')` ——
        //   本文件在测试沙箱里是被「源码抽取 + new Function」执行的（注入模块 engine.mjs），
        //   动态 import 的相对路径会按沙箱模块所在目录解析 ⇒ ERR_MODULE_NOT_FOUND ⇒ 被 catch 吞掉
        //   ⇒ archivedNames 恒空 ⇒ 幂等静默失效（本轮实测踩过：重放又多建了一个事件）。
        //   判据：注入函数内的 import 一律走静态顶层（listUnarchivedPre L7108 就是这样做且一直正常）。
        const allEv = await eventStorePre.list(storePath, { all: true })
        for (const e2 of ((allEv && Array.isArray(allEv.events)) ? allEv.events : [])) {
          const det = await eventStorePre.detail(storePath, e2.id)
          const cps = (det && det.ok && det.event && Array.isArray(det.event.checkpoints)) ? det.event.checkpoints : []
          for (const c2 of cps) {
            const ref2 = String((c2 && c2.sourceRef) || '')
            if (!ref2 || ref2.indexOf(':') === 0 || ref2.indexOf('auto:') === 0) continue
            archivedNames.add(path.basename(ref2))
          }
        }
      } catch (eArch) {
        // ★不许静默吞（R0 纪律：损坏 ≠ 空库）。这里不阻塞写盘（fail-soft），但必须留痕，
        //   否则「幂等失效」会表现成「重放又建了一个事件」而查不出原因（本轮实测踩过一次）。
        try { diagThrottled('curate-archived', '已归档集合计算失败（幂等可能失效）: ' + String((eArch && eArch.message) || eArch).slice(0, 160)) } catch (_) {}
        try { if (this._degradeSink && typeof this._degradeSink.record === 'function') this._degradeSink.record('curate-archived', String((eArch && eArch.message) || eArch).slice(0, 160)) } catch (_) {}
      }
      const created = []
      let skipped = 0
      for (const cid of ids) {
        const d = byId.get(cid)
        if (!d) { skipped += 1; continue }
        // ★★幂等：先判「该候选的 members 是否已全部归档」⇒ 是则整条跳过，不建事件。
        const members = Array.isArray(d.members) ? d.members : []
        const pending = members.filter((m) => !archivedNames.has(path.basename(String(m || ''))))
        if (members.length && !pending.length) { skipped += 1; continue }
        const idemBase = 'curate:' + cid
        let evId = ''
        try {
          const c = await createEventForWorkPre(storePath, { name: d.name, today, dayBoundaryMinutes: Number(this.config.dayBoundaryMinutes) || DEFAULT_DAY_BOUNDARY_MINUTES, summary: d.summary })
          evId = String((c && c.id) || '')
        } catch (eCreate) {
          // 不得静默吞：整批失败向上抛（fail-closed）
          const e = new Error('创建事件失败（' + cid + '）：' + String((eCreate && eCreate.message) || eCreate))
          e.code = 'curate-write-failed'
          throw e
        }
        if (!evId) { const e = new Error('创建事件未返回 id（' + cid + '）'); e.code = 'curate-write-failed'; throw e }
        const sourceRefs = []
        let anyNew = false
        for (const member of pending) {
          // ★member 形如 'handoff/<文件名>' —— 直接作为 sourceRef（这是归档判定的唯一凭据）
          const ref = String(member || '')
          if (!ref) continue
          const ledgerName = path.basename(ref)
          const text = '（存量账本归档）' + ledgerName + (d.summary ? '\n' + d.summary : '')
          try {
            const ap = await appendCheckpointPre(storePath, evId, {
              kind: 'log',
              text,
              sourceRef: ref,
              idemKey: idemBase + ':' + ledgerName,
            })
            sourceRefs.push(ref)
            if (!(ap && ap.deduped)) anyNew = true
          } catch (eAp) {
            const e = new Error('追加检查点失败（' + ref + '）：' + String((eAp && eAp.message) || eAp))
            e.code = 'curate-write-failed'
            throw e
          }
        }
        if (anyNew) created.push({ id: evId, name: d.name, sourceRefs })
        else skipped += 1
      }
      // ④ 令牌一次性：成功写盘后立即作废，防重放（重放会因无令牌而 409 —— 更严格于「幂等返回 created:0」）。
      //   ★但契约要求重放返回 {created:0, skipped:N, wrote:true} ⇒ 保留令牌，靠 idemKey 去重实现幂等。
      //   （两者不可兼得时选契约；tokon 仍受 TTL 约束，10 分钟后自然失效。）
      return { ok: true, created: created.length, skipped, wrote: true, events: created }
    }

  return Object.freeze({ curateUnarchivedPre, writeCuratedEventsPre })
}
