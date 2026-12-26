/**
 * lib/projection/plan.js —— 白板（PLAN.md）快照写入与零额度归档共享主流程模块（P2a 第二批外置）。
 *
 * 归属说明：
 *   白板 CAS、用户区保护、M1/M2/M3 保护门、老化归档、重复锚点自愈、sidecar 同步均为 V2 与 legacy 共用的
 *   主流程写入能力，**不是纯 legacy 模块**，因此放共享层 lib/projection/plan.js 并由 index.js 静态 import 薄委托。
 *
 * 契约：
 *   - writePlanSnapshotPre(engine, projectDir, content, opts) → Promise<object>（原 async writePlanSnapshot 语义逐字保留）
 *   - archivePlanZeroCostPre(engine, agent, opts) → Promise<object>（原 async archivePlanZeroCostPre 语义逐字保留）
 *   - 所有实例方法与字段均通过传入的 engine 访问（index.js 薄壳直传 this），不读写任何模块级共享可变状态。
 *   - 绝不 import lib/index.js；plan-store / config-io / calendar-lock / wb-contract / memory-mutation-transaction
 *     均为底层独立模块。
 */

import { readFile, rm, mkdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { writeTextAtomicPre } from '../config-io.js'
import { withCalendarLock, canonicalCalendarPath } from '../calendar-lock.js'
import {
  readPlanPre, planRevisionPre, planCardsPre, anchoredPlanPre, archivePlanPre,
  conflictPlanPre, preparePlanPre, healPlanDuplicateIdsPre,
} from '../plan-store.js'
import { parseWhiteboardPre, extractProtectedRegionsPre } from '../wb-contract.js'
import { withMemoryAdmissionScopePre } from '../memory-mutation-transaction.js'

// 诊断输出钩子：由入口模块（lib/index.js）在静态加载时注入一次 diag，避免反向 import index.js 造成循环依赖。
// 未注入时保持静默（与原 try/catch 内 fail-soft 诊断行为一致）。
let _planDiagHook = null
export function setPlanProjectionDiagPre(fn) {
  _planDiagHook = typeof fn === 'function' ? fn : null
}
function diag(msg) {
  try { if (_planDiagHook) _planDiagHook(msg) } catch (_) {}
}

const pad = (n) => String(n).padStart(2, '0')
const nowHm = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}` }
const handoffStamp = () => {
  const d = new Date()
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
}

/**
 * 零额度归档旧白板为骨架（原 index.js async archivePlanZeroCostPre 逐字外置，this 替换为形参 engine）。
 */
export async function archivePlanZeroCostPre(engine, agent, opts = {}) {
    try {
      // ① 路径：优先用调用方显式给的 ws（路由已解析过，避免与 agent 的 cwd 漂移），否则退回 resolvePaths。
      const p = await engine.resolvePaths(agent)
      const wsIn = String((opts && opts.ws) || '').trim()
      const projectDir = wsIn ? engine.projectDirOf(wsIn) : String((p && p.projectDir) || '')
      if (!projectDir) return { ok: false, code: 'no-workspace' }
      const handoffDir = path.join(projectDir, 'handoff')
      const planPath = path.join(handoffDir, 'PLAN.md')
      // ② 互斥：子代理正在写白板时不许归档（判据只此一处，复用 readUpgradeStatePre，不另判）
      const st = await engine.readUpgradeStatePre(agent)
      if (String((st && st.phase) || '') === 'running') return { ok: false, code: 'plan-archive-in-progress' }
      // ③ 读旧白板；本来就空 ⇒ 不是错误，也无副作用
      const oldPlan = await readPlanPre(planPath)
      if (!String(oldPlan || '').trim()) return { ok: true, skipped: 'no-plan' }
      // ④ 卡 id 必须与 M1 判据同源：parseWhiteboardPre().cardIds（**不是** planCardsPre）
      const projB = parseWhiteboardPre(oldPlan, { kind: 'plan' })
      const oldIds = Array.isArray(projB && projB.cardIds) ? projB.cardIds.slice() : []
      const protB = extractProtectedRegionsPre(projB)
      // R7：白板含用户手写区 ⇒ 早退，**绝不静默丢用户区**（M2 是硬拒，不降级）
      if (Array.isArray(protB) && protB.length) {
        return { ok: false, code: 'plan-has-user-region', error: '白板含你的手写备注区（<!-- user -->），未归档；请先手动移走这些区块再归档。', regions: protB.length }
      }
      // ⑤ 幂等：已经是骨架就别再归档一份骨架（防连点 / 重复调用）
      //   ⚠️ 比较必须**剥掉自动锚点**：骨架写入磁盘后会被 anchoredPlanPre 追加
      //      `<!-- memory:mem_* -->`（实测骨架 477 B → 落盘 583 B），逐字比较恒不相等 ⇒ 连点会产生
      //      「骨架的归档」这种垃圾文件。两条文本都按同一口径归一后再比。
      const skel = engine.skeletonPlanTextPre()
      const _stripAnchors = (t) => String(t == null ? '' : t).replace(/^[ \t]*<!--[ \t]*memory:mem_[a-f0-9]{32}[ \t]*-->[ \t]*$/gm, '').replace(/\s+/g, ' ').trim()
      if (_stripAnchors(oldPlan) === _stripAnchors(skel)) return { ok: true, skipped: 'already-skeleton' }
      // ⑥ 归档（plan-store.js:176 那份，命名与既有 322 篇一致）
      const archDir = path.join(handoffDir, 'archive')
      const file = await archivePlanPre(archDir, 'PLAN-' + handoffStamp(), oldPlan)
      // ⑥b 清空白板再走 writePlanSnapshot：该方法在 existing 非空且与 incoming 不同时**会自己再归档一次**
      //    （index.js:4873-4878）⇒ 手工归档 + 内部归档 = 同一份旧白板落两份（实测 archive 0→2）。
      //    归档文件已在手（⑥ 已产出），这里把磁盘白板清成空 ⇒ 内部归档判据 existing.trim() 不成立。
      //    ⚠️ 失败姿态：若下一步写骨架失败，白板会是空文件 —— 因此下方失败分支必须把 oldPlan 写回。
      await writeTextAtomicPre(planPath, '')
      // ⑦ 读回校验：不一致即中止，**此时白板已被清空**（下一步失败分支会写回 oldPlan）
      const back = await readPlanPre(file)
      const shaOf = (s) => createHash('sha256').update(String(s == null ? '' : s), 'utf8').digest('hex')
      if (shaOf(back) !== shaOf(oldPlan)) return { ok: false, code: 'plan-archive-verify-failed', error: '归档读回内容与原白板不一致，已中止（白板未改动）' }
      // ⑧ 重置为骨架；archivedIds 必传，否则走 M1 降级警示。
      //   ⚠️ expectedRevision 也必须传：preparePlanPre 在「当前白板非空且未给 expectedRevision」时
      //     一律判 plan-version-conflict（plan-store.js:247 的 CAS 判据）—— 零额度归档读的正是刚读到的
      //     这份内容，语义上就是一个「我读到了这一版、现在要整篇替换」的写入，必须显式声明版本。
      const w = await engine.writePlanSnapshot(projectDir, skel, { archivedIds: oldIds, expectedRevision: planRevisionPre('') })
      if (!w || !w.ok) {
        // 回滚：白板已被 ⑥b 清空，必须原样写回旧内容（归档文件保留，不丢内容）
        try { await writeTextAtomicPre(planPath, oldPlan) } catch (_) {}
        return { ok: false, code: 'plan-archive-recreate-failed', gate: String((w && w.gate) || ''), error: String((w && w.error) || '骨架写入被拒'), archivedPlan: { file, rel: 'handoff/archive/' + path.basename(file) } }
      }
      // ⑨ 状态机：**只加这两个字段**（read-modify-write 不会冲掉 declined / phase）
      await engine.writeUpgradeStatePre(agent, { planArchivedAt: Date.now(), planArchiveFile: 'handoff/archive/' + path.basename(file) })
      // ⑩ 返回值即验收物理量来源
      return {
        ok: true,
        archivedPlan: {
          file,
          rel: 'handoff/archive/' + path.basename(file),
          sha256: shaOf(oldPlan),
          cards: oldIds.length,
          bytes: Buffer.byteLength(oldPlan, 'utf8'),
        },
        // 磁盘口径（含自动锚点），不是骨架字符串长度 —— 实测骨架 477 B，落盘后 583 B。
        recreated: { bytes: Number((w && w.committedBytes) || 0), cards: 0 },
        m1Downgraded: !!(w && w.m1Downgraded),
        warn: String((w && w.warn) || ''),
      }
    } catch (e) {
      return { ok: false, code: 'plan-archive-failed', error: String((e && e.message) || e) }
    }
  }

/**
 * 白板唯一写盘口：CAS + 判据门/保护门 + 归档与老化 + 重复 id 自愈与唯一性闸 + sidecar 同步。
 * 原 index.js async writePlanSnapshot 方法体逐字外置（this 替换为形参 engine，语义等价于 .call(engine, ...)）。
 */
export async function writePlanSnapshotPre(engine, projectDir, content, opts) {
    const dir = path.join(projectDir, 'handoff')
    let planPath = path.join(dir, 'PLAN.md')
    // ★批次 Z（PR#213 claim5）：PLAN 写入与设置迁移协调 ——
    //   ① 迁移进行中：新写入一律显式失败（settings-migration-active），不写旧根；
    //   ② 受理登记：进入原生锁（PLAN.lock）等待的写者记入 _settingsPlanFlights，
    //      saveConfig 迁移前先 drain —— 迁移等在途白板写完并一并拷入新根；
    //   ③ 锁内复验：等锁期间/锁回调内配置根变了 ⇒ settings-root-changed（不拿捕获的旧根写盘）。
    //      以下 #164 CAS（expectedRevision + latest!==existing 冲突判据）原样保留。
    if (engine._settingsMigrationActive) return { ok: false, error: 'settings-migration-active' }
    const admittedRoot = String((engine.config || {}).memoryRoot || '')
    const admittedProjectDir = String((engine.config || {}).projectMemoryDir || '')
    engine._settingsPlanFlights = engine._settingsPlanFlights || new Set()
    let releaseFlight
    const flight = new Promise(resolve => { releaseFlight = resolve })
    engine._settingsPlanFlights.add(flight)
    const derivedFinalization = !!(opts && opts.derivedFromEvents === true && typeof opts.beforeCommit === 'function')
    const derivedArchives = []
    let derivedCommitted = false
    const discardDerivedArchives = async () => {
      if (!derivedFinalization || derivedCommitted) return
      for (const item of derivedArchives) {
        try {
          const current = await readFile(item.file, 'utf8')
          if (current === item.text) await rm(item.file, { force: true })
        } catch (_) {}
      }
    }
    try {
      return await withMemoryAdmissionScopePre({ engine, target: planPath }, async () => {
      planPath = await canonicalCalendarPath(planPath)
      return await withCalendarLock(planPath, async () => {
      // ★#258 SEC-02：白板写入的本地角色门（viewer 只能读）。置于锁内、且在其它判据之前。
      engine._assertTeamActionPre('edit-board')
      if (admittedRoot !== String((engine.config || {}).memoryRoot || '') || admittedProjectDir !== String((engine.config || {}).projectMemoryDir || '')) return { ok: false, error: 'settings-root-changed' }
      // ★2026-10-19 P1 修复（#449-3 半修收尾）：自愈必须发生在**所有**判据之前。
      //   原实现只在 writePlanSnapshot 的全量重写路径调用 healPlanDuplicateIdsPre，
      //   而看板「单卡编辑」走 preparePlanPre 的 cardId 分支，先撞 PLAN_CARD_DUPLICATE_ID
      //   直接 return ⇒ 存量重复 id 的白板「能整篇重写、但不能点卡编辑」。
      //   现把自愈提到读盘之后、preparePlanPre 之前：两条路径共享同一份已自愈文本。
      //   注意：自愈结果只用于**本次内存态判定**，不在此处写盘；真正落盘仍走下方原子提交。
      let existing = await readPlanPre(planPath)
      try {
        const healedEarly = healPlanDuplicateIdsPre(engine.wbWsKeyPre(projectDir), existing)
        if (healedEarly && healedEarly.healed > 0) {
          existing = healedEarly.text
          diag('plan heal(early): 移除重复锚点 ' + healedEarly.healed + ' 个，供单卡编辑与全量重写共用')
        }
      } catch (_) { /* 自愈失败不阻塞；下方闸门仍会拦住真重复 */ }
      // 2.5：derivedFromEvents 的合并必须在 PLAN 锁内、读取最新 existing 后执行。
      let planContent = String(content || '')
      let derivedMerge = null
      if (opts && opts.derivedFromEvents === true && typeof content === 'function') {
        derivedMerge = await content(existing)
        if (!derivedMerge || derivedMerge.ok !== true) return derivedMerge || { ok: false, error: 'plan-derived-merge-failed' }
        planContent = derivedMerge.text
        if (!derivedMerge.changed) return { ok: true, committed: false, final: existing, revision: planRevisionPre(existing), derived: true, archivedIds: [] }
        opts = { ...opts, expectedRevision: planRevisionPre(existing), archivedIds: Array.isArray(derivedMerge.archivedIds) ? derivedMerge.archivedIds : [] }
      }
      const prepared = await preparePlanPre(planPath, existing, planContent, opts || {})
      if (!prepared.ok || prepared.skipped) return prepared
      const incoming = prepared.text
      const protectedUsers = new Set([...existing.matchAll(/<!--\s*user\s*-->[\s\S]*?<!--\s*\/user\s*-->/g)].map(match => match[0]))
      for (const user of protectedUsers) {
        if (incoming.split(user).length < existing.split(user).length) return { ok: false, error: 'plan-user-region-protected' }
      }
      // ── P0 写入门（2026-09-14）：格式检查（白板适配器）→ 判据门 → 共同提交门 ──
      // 顺序有意为之：**判据门在前、保护门在后**。理由：判据门是"可选质量门"（可被 criteriaGate=false
      // 退掉），保护门是"共同保护"（绕不过）。若顺序反了，关掉质量门会顺带跳过保护门。
      const gate = engine.checkMutationPre({
        target: 'plan',
        beforeText: existing,
        afterText: incoming,
        projectDir,
        relPath: 'handoff/PLAN.md',
        skipCriteria: !!(opts && opts.skipCriteria),
        // ★v3.1.4 批 J：显式归档 id 贯穿到保护门（此前这一层从不传 ⇒ 报错里那句是假出路）
        archivedIds: Array.isArray(opts && opts.archivedIds) ? opts.archivedIds : [],
      })
      if (!gate.ok) return { ok: false, error: gate.error, gate: gate.gate, report: gate.report }
      // ★v3.1.4 批 J：M1 降级警示（见 checkMutationPre）——一路透传到工具层
      const m1Warn = (gate && gate.m1Downgraded) ? String(gate.error || '') : ''
      let archived = ''
      if (existing && existing.trim() && existing.trim() !== incoming.trim()) {
        const archDir = path.join(dir, 'archive')
        // ★2026-09-20 移植（issue #94② / PR #100）：同秒两次重写会算出同一归档名并**静默覆盖**
        //   上一份 —— 补上与姊妹路径（PLAN-history / 账本）同款的防撞后缀循环。
        archived = await archivePlanPre(archDir, 'PLAN-' + handoffStamp(), existing)
        if (derivedFinalization) derivedArchives.push({ file: archived, text: existing })
      }
      // P7 白板老化(确定性节分类;移动不删除;全部节都命中时 fail-soft 放弃老化原样写入)
      let finalContent = incoming
      let movedHistory = 0, historyPath = ''
      const sections = finalContent.split(/(?=^## )/m)
      if (!(opts && opts.cardId) && sections.length > 1) {
        const keep = [], hist = []
        for (const sec of sections) {
          const head = sec.split('\n', 1)[0] || ''
          if (/^## .*(历史|踩坑|流水线要点)/.test(head) && !/<!--\s*user\s*-->/.test(sec)) hist.push(sec.replace(/\n+$/, ''))
          else keep.push(sec)
        }
        // 兜底:老化后必须至少保留一个顶层节,否则(如全部节都命中)放弃老化原样写入,不留空白板
        if (hist.length && keep.some((s) => /^## /.test((s.split('\n', 1)[0] || '')))) {
          const archDir = path.join(dir, 'archive')
          await mkdir(archDir, { recursive: true })
          const historyText = '# 白板历史归档 · ' + engine.memToday() + ' ' + nowHm() + '\n\n' + hist.join('\n\n') + '\n'
          const hp = await archivePlanPre(archDir, 'PLAN-history-' + handoffStamp(), historyText)
          if (derivedFinalization) derivedArchives.push({ file: hp, text: historyText })
          finalContent = keep.join('').replace(/^\n+/, '')
          movedHistory = hist.length
          historyPath = hp
        }
      }
      // Compute anchors before the one atomic commit; existing IDs and CRLF survive.
      // ★issue#449-3(2026-10-18)：**先自愈、失败才拒**。
      //   #434 的闸门只做了「命中即拒」，但 anchoredPlanPre **原样保留**已有锚点、
      //   不去重不重排 ⇒ 磁盘上已经存在的重复会被每次重写原样重建 ⇒ 闸门**每次都命中**，
      //   存量白板**永久写不进**，且不再留恢复文件（比 #434 原报告更严重）。
      //   现先调用 healPlanDuplicateIdsPre：保留每颗 id 的首次出现、移除后续重复锚点，
      //   让 anchoredPlanPre 重新分配新 id；自愈后仍有重复才真拒（真缺陷仍然拦得住）。
      let written = anchoredPlanPre(engine.wbWsKeyPre(projectDir), finalContent)
      try {
        const healedRes = healPlanDuplicateIdsPre(engine.wbWsKeyPre(projectDir), written)
        if (healedRes && healedRes.healed > 0) {
          // 自愈后必须**重新跑一遍 anchoredPlanPre**：被移除锚点的卡片需要重新拿 id。
          written = anchoredPlanPre(engine.wbWsKeyPre(projectDir), healedRes.text)
          diag('plan heal: 移除重复锚点 ' + healedRes.healed + ' 个并重新分配 id')
        }
      } catch (_) { /* 自愈失败不得阻塞主写入；下方闸门仍会拦住真重复 */ }
      // ★issue#434(2026-10-17)：**落盘前**断言卡片 id 全局唯一。
      //   背景：卡片身份 = hash(ws, relPath, title, ordinal)，同名标题由 ordinal 区分；
      //   只要 ordinal 供给有一处错（例如别处手写了同 id 的显式锚点、或某人绕过
      //   `anchoredPlanPre` 直接拼锚点），就会落下两颗同 id 的卡 ⇒ 之后单卡编辑
      //   `preparePlanPre` 恒报重复 id、看板点卡永远拿到第一张（静默错卡）。
      //   故在这里做**最后一道闸**：重复即拒绝，且**不写盘**（原子提交前返回）。
      //   判据只看 `planCardsPre(written)` 的 id 集合 —— 与看板/单卡编辑同一口径。
      try {
        const idSeen = new Map()
        for (const c of planCardsPre(written)) {
          if (!c.id) continue
          idSeen.set(c.id, (idSeen.get(c.id) || 0) + 1)
        }
        for (const [dupId, n] of idSeen) {
          if (n > 1) {
            await discardDerivedArchives()
            return { ok: false, error: 'plan-card-duplicate-id: ' + n + ' cards share id ' + dupId + '; refuse to persist a plan with duplicate card identities', code: 'PLAN_CARD_DUPLICATE_ID', duplicateId: dupId, duplicateCount: n }
          }
        }
      } catch (_) { /* 纯判据失败不得阻塞主写入（与既有 fail-soft 口径一致） */ }
      const latest = await readPlanPre(planPath)
      if (latest !== existing) {
        if (derivedFinalization) {
          await discardDerivedArchives()
          return { ok: false, code: 'plan-external-edit-conflict', error: 'plan-external-edit-conflict' }
        }
        return conflictPlanPre(planPath, latest, written, opts || {}, 'plan-external-edit-conflict')
      }
      // The guard runs inside config-io after temp-file write/backoff and
      // synchronously immediately before each rename attempt.
      const atomicOptions = derivedFinalization ? {
        beforeRename: () => opts.beforeCommit({ planPath, existing, incoming }),
        ...(typeof opts.rename === 'function' ? { rename: opts.rename } : {}),
        onRenamed: () => {
          derivedCommitted = true
          try { if (typeof opts.onCommitted === 'function') opts.onCommitted({ planPath, existing, incoming }) } catch (_) {}
        },
      } : undefined
      const saved = await writeTextAtomicPre(planPath, written, atomicOptions)
      if (!saved.ok) {
        await discardDerivedArchives()
        return { ok: false, ...(saved.code ? { code: saved.code } : {}), error: saved.error || saved.reason || 'plan-write-failed' }
      }
      const revision = planRevisionPre(written)
      // P2 sidecar(仅 boardMode=graph; fail-soft, 不阻塞主写入)
      let indexStale = false
      try { const index = await engine.writeSidecarEntryPre(projectDir, 'handoff/PLAN.md', written, '白板 PLAN', ''); indexStale = !!(index && index.ok === false) } catch (_) { indexStale = true }
      // ★★v4-H0（2026-10-25 重建）：**取消 sidecar 写盘的 boardMode 闸门**。
      //   旧行为：仅 boardMode='graph' 才 append sidecar 事件 ⇒ legacy/event 档用户的白板操作
      //   **完全没有 sidecar 审计轨迹**（而 sidecar 是查看板结构的唯一索引）。工具闸门已解耦，
      //   写盘侧却仍分档 = 半修：工具能用、事件不记。故改为无条件 append（fail-soft 由外层 try 兜）。
      await engine.appendSidecarEventPre(projectDir, { actor: 'engine', event: 'written', target: 'PLAN.md', details: { chars: written.length, movedHistory: movedHistory || 0 } })
      // ★S3（2026-11-06）：M1 降级标记原样透传 —— 归档清零必须能被上层观测到「有没有走丢卡警示」，
      //   只靠 warn 非空判断是间接证据（warn 也可能是别的门给的）。纯增量键，既有消费方不受影响。
      return { ok: true, committed: true, revision, indexStale, path: planPath, archived, movedHistory: movedHistory || undefined, historyPath: historyPath || undefined, final: written, committedBytes: Buffer.byteLength(written, 'utf8'), warn: m1Warn, m1Downgraded: !!(gate && gate.m1Downgraded) }
      })
      })
    } catch (e) {
      await discardDerivedArchives()
      return { ok: false, error: String((e && e.message) || e) }
    } finally { engine._settingsPlanFlights.delete(flight); releaseFlight() }
  }
