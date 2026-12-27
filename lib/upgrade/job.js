import path from 'node:path'
import { rename } from 'node:fs/promises'
import { memoryDir } from '../datadir.js'
import { resolveDshHomePre } from '../dsh-home.js'
import { EVENT_STORE_FILENAME as V4_EVENT_STORE_FILENAME } from '../event-store.js'
import { readEventStorePre } from '../event-write.js'
import { acquireSharedStateLock } from '../shared-state-lock.js'
import { readUpgradeJobState, publishUpgradeJobState } from '../upgrade-job-state.js'
import { inspectWorkspaceSourcesPre, buildMigrationSourceGuidePre } from '../upgrade-source-coverage.js'
import { MEMORY_BASIS_MIGRATION_PROMPT } from '../migration-prompt.js'
import { subagentOutcomeSummaryPre } from '../subagent-compat.js'
import { redrawPlanAfterEventPre } from '../plan-redraw.js'
import { validatePendingEntryPre, replayPendingWritesPre, countPendingWritesPre } from '../upgrade-pending.js'
let _deps = {}
export function setUpgradeJobDepsPre(d) { _deps = Object.assign({}, _deps, d || {}) }
const diag = (...a) => _deps.diag(...a)
const damDiagLine = (...a) => _deps.damDiagLine(...a)
const dshHome = () => resolveDshHomePre()
const resolveSubAgentOptionsPre = (...a) => _deps.resolveSubAgentOptionsPre(...a)
const resolveSubagentReasoningEffortsPre = (...a) => _deps.resolveSubagentReasoningEffortsPre(...a)
const validateSubagentReasoningEffortPre = (...a) => _deps.validateSubagentReasoningEffortPre(...a)
const judgeUpgradeEvidencePre = (...a) => _deps.judgeUpgradeEvidencePre(...a)
const UPGRADE_SUMMARY_MAX_CHARS = 400
const UPGRADE_ERROR_MAX_CHARS = 200
const UPGRADE_SUBAGENT_TIMEOUT_MS = Number.POSITIVE_INFINITY
const UPGRADE_SUBAGENT_LABEL = 'auto-memory-upgrade'
const PENDING_REPLAY_STALL_MS = 120000
export function resolveUpgradeScopeRowsPreExternalPre(scope, workspaceKeys, currentWs, rows) {
  const all = Array.isArray(rows) ? rows : []
  const passthrough = { rows: all, scope: 'all', scopedOut: 0, unmatched: false }
  try {
    const s = String(scope == null ? '' : scope).trim().toLowerCase()
    if (s !== 'current' && s !== 'subset') return passthrough
    const keyOf = (r) => String((r && (r.wsKey || r.name)) || '')
    let want = null
    if (s === 'current') {
      const ws = String(currentWs == null ? '' : currentWs).trim()
      // ★#557：unmatched 只是**信号**，不改 fail-open 行为（既有 8 条断言守的是「绝不返回空清单」
      //   这条不变量 —— 空清单会让子代理空转）⇒ 由**路由层**据它 400，而不是 resolver 自己扩大。
      if (!ws) return passthrough                      // 拿不到当前区 ⇒ fail-open
      want = this.wsKey(ws)
    } else {
      const keys = Array.isArray(workspaceKeys)
        ? workspaceKeys.map((k) => String(k == null ? '' : k).trim()).filter(Boolean)
        : []
      if (!keys.length) return passthrough             // 空选 ⇒ fail-open
      want = keys
    }
    // ★不能用 `want instanceof Array`：跨 realm（vm 抽取/沙箱/worker）恒为 false ⇒ subset 静默退化成
    //   「按字符串全等匹配一个数组」⇒ 恒 0 命中 ⇒ fail-open 回全量 ⇒ 范围选择又变假。
    //   改显式布尔标记：不依赖 realm，也不与「字符串也可迭代」混淆。
    const isSubset = (s === 'subset')
    const picked = isSubset
      ? all.filter((r) => want.indexOf(keyOf(r)) >= 0)
      : all.filter((r) => keyOf(r) === want)
    // 命中的区为 0 ⇒ fail-open（不缩小成空清单）
    // ★#557：仅 current 档未命中时额外置 unmatched=true（用户范围失效 ⇒ 路由层拒绝并提示重选）；
    //   其余档位 unmatched 恒 false，语义不扩张。
    if (!picked.length) {
      return (s === 'current') ? { rows: all, scope: 'all', scopedOut: 0, unmatched: true } : passthrough
    }
    return { rows: picked, scope: s, scopedOut: all.length - picked.length, unmatched: false }
  } catch (e) {
    try { diag('resolveUpgradeScopeRowsPre failed: ' + String((e && e.message) || e)) } catch (_) {}
    return passthrough
  }
}
export async function buildWorkspaceManifestPreExternalPre(scope, workspaceKeys, currentWs, scopedInventory) {
  try {
    const fsp = await import('node:fs/promises')
    const path = await import('node:path')
    const root = this.expandUserPath(this.config.memoryRoot) || memoryDir('workspaces')
    if (!root) return ''
    let entries = []
    if (!scopedInventory) {
      try { entries = await fsp.readdir(root, { withFileTypes: true }) } catch (e) { return '' }
    }
    const JUNK = /AppData-Local-Temp|dam-consolidate|dam-isolation|dam-plan-cas|migration-workspace|\.cdp/i
    const rows = []
    const selected = scopedInventory ? scopedInventory.rows : entries
      .filter((ent) => ent.isDirectory() && !JUNK.test(ent.name))
      .map((ent) => ({ wsKey: ent.name, wsPath: path.join(root, ent.name) }))
    for (const rowEnt of selected) {
      const name = String(rowEnt.wsKey || rowEnt.name || '')
      const dir = String(rowEnt.wsPath || rowEnt.dir || path.join(root, name))
      const si = (typeof inspectWorkspaceSourcesPre === 'function') ? (inspectWorkspaceSourcesPre(dir) || null) : null
      let planChars = 0, logCount = 0, logChars = 0, hasPlan = false
      if (si) {
        planChars = Number(si.planChars) || 0; logCount = Number(si.logCount) || 0; logChars = Number(si.logChars) || 0; hasPlan = !!si.hasPlan
      } else {
        try { planChars = (await fsp.readFile(path.join(dir, 'handoff', 'PLAN.md'), 'utf8')).length } catch (e) {}
        hasPlan = planChars > 0
        try {
          const files = (await fsp.readdir(dir)).filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f))
          logCount = files.length
          for (const f of files) { try { logChars += (await fsp.readFile(path.join(dir, f), 'utf8')).length } catch (e) {} }
        } catch (e) {}
      }
      const ledgerCount = si ? (Number(si.ledgerCount) || 0) : 0
      const memoryNotesChars = si ? (Number(si.memoryNotesChars) || 0) : 0
      const summaryLine = (si && si.summaryLine) ? String(si.summaryLine) : ('白板 ' + planChars + ' 字 · 日志 ' + logCount + ' 篇' + (ledgerCount ? ' · 旧账本 ' + ledgerCount + ' 篇' : '') + (memoryNotesChars ? ' · MEMORY.md ' + memoryNotesChars + ' 字' : ''))
      const hasAny = si ? !!si.hasAnyMigratableContent : (hasPlan || logCount > 0)
      if (!scopedInventory && !hasAny) continue
      const srcInfoForGuide = { ...(si || {}), planChars, logCount, logChars, ledgerCount, memoryNotesChars, hasPlan, hasAnyMigratableContent: hasAny }
      rows.push({ name, wsKey: name, dir, wsPath: dir, planChars, logCount, logChars, ledgerCount, memoryNotesChars, hasPlan, sourceInfo: srcInfoForGuide, sourceSummary: summaryLine })
    }
    if (!rows.length) return ''
    // 排序：有白板的优先（白板是记忆主承载面）
    rows.sort((a, b) => (b.planChars > 0) - (a.planChars > 0) || b.planChars - a.planChars)
    // ★批0（2026-11-05）：按用户选择的范围收窄清单。**唯一判据**在 resolveUpgradeScopeRowsPre。
    //   收窄后若一个区都没有 ⇒ 该方法 fail-open 回全量（绝不返回空清单）。
    const _scoped = scopedInventory ? { ...scopedInventory, rows } : this.resolveUpgradeScopeRowsPre(scope, workspaceKeys, currentWs, rows)
    const _allCount = _scoped.rows.length + _scoped.scopedOut
    const scopedRows = _scoped.rows
    const withPlan = scopedRows.filter((r) => r.planChars > 0)
    const totalPlan = scopedRows.reduce((s, r) => s + r.planChars, 0)
    const lines = []
    lines.push('<!-- WORKSPACE-MANIFEST:BEGIN （这张清单由程序扫描生成，是权威边界，不要自己再扫） -->')
    lines.push('')
    lines.push('## 阶段 -1：你是谁、你要做什么（**读完这一段立刻开工，不要推演**）')
    lines.push('')
    lines.push('### 你的身份')
    lines.push('')
    lines.push('你是「记忆中枢」的迁移子代理。你**不需要**知道自己在哪个 cwd，')
    lines.push('也**不需要**判断「记忆中枢」是哪个工作区——下面的清单就是全部答案。')
    lines.push('')
    lines.push('### 你要处理的工作区清单（**程序已算好，共 ' + scopedRows.length + ' 个，其中 ' + withPlan.length + ' 个有白板**）')
    lines.push('')
    lines.push('| # | 工作区目录名 | 白板字符 | 日志 | 记忆笔记/旧账本 | 优先级 |')
    lines.push('|---|---|---|---|---|---|')
    // ★#557（task-38 · 第 5 个易漏点）：文本表也标出「哪一行是当前区」。
    //   只改 HTTP 清单不改这张表，子代理仍然看不见自己是哪个区 —— 与「有数据但不往下传」同一形态。
    //   判据用与本方法**同一个** this.wsKey(currentWs)，不另立口径。
    const _curKeyM = String(currentWs == null ? '' : currentWs).trim() ? this.wsKey(String(currentWs).trim()) : ''
    scopedRows.forEach((r, i) => {
      const _isCur = !!_curKeyM && String(r.name) === _curKeyM
      const _extraCol = [r.memoryNotesChars > 0 ? ('笔记' + r.memoryNotesChars + '字') : '', r.ledgerCount > 0 ? ('旧账本' + r.ledgerCount + '篇') : ''].filter(Boolean).join(' / ') || '—'
      lines.push('| ' + (i + 1) + ' | `' + r.name + '`' + (_isCur ? ' ★当前' : '') + ' | ' + (r.planChars || '—') + ' | ' + (r.logCount ? r.logCount + ' 篇' : '—') + ' | ' + _extraCol + ' | ' + (r.planChars > 0 ? '**先做**' : (r.logCount > 0 ? '后做' : '补充源')) + ' |')
    })
    lines.push('')
    lines.push('完整绝对路径 = `' + root + '` + `/` + 上表目录名。')
    lines.push('\n### 各工作区来源明细与补读指引（含 MEMORY.md 与旧 handoff-*.md 账本，不只 PLAN/日期日志）\n')
    for (const r of scopedRows) {
      lines.push('- `' + r.name + '`：' + (r.sourceSummary || ''))
      if (typeof buildMigrationSourceGuidePre === 'function' && (r.ledgerCount > 0 || r.memoryNotesChars > 0)) {
        try { const _gd = buildMigrationSourceGuidePre(r.sourceInfo || r); if (_gd) lines.push('  - 指引：' + String(_gd).replace(/\n+/g, ' ')) } catch (_) {}
      }
    }
    lines.push('')
    lines.push('### ★边界（钉死，不许自己推演，不许去查证）')
    lines.push('')
    lines.push('```')
    // ★★批0 退出条件（2026-11-05）：这句必须随 scope 变。
    //   若清单已按用户选择收窄、而这里仍写「一个不许漏」，子代理会以为漏扫 ⇒ **自行补扫**
    //   （v5 首跑 55 次调用 0 写盘的同一形态）⇒ 范围选择反而比不缩更糟。
    if (_scoped.scope === 'all') {
      lines.push('✅ 只处理上表这 ' + scopedRows.length + ' 个工作区，一个不许漏，也一个不许加')
    } else {
      // 用户明确缩小了范围：上表就是**全部**要处理的区，不要去别处找补。
      lines.push('✅ 本次范围由用户指定（' + (_scoped.scope === 'current' ? '仅当前工作区' : '用户勾选的 ' + scopedRows.length + ' 个区') + '）：只处理上表这 ' + scopedRows.length + ' 个工作区')
      lines.push('🚫 目录下另有 ' + _scoped.scopedOut + ' 个工作区**不在本次范围**——这是用户的选择，**不要**去扫、不要补做、不要在报告里报成「遗漏」')
    }
    lines.push('❌ 不要去读 D:/dsh-auto-memory/lib/ 下任何源码（你不需要知道实现）')
    lines.push('❌ 不要用 session_trace / session_event_search 查「我是谁」')
    lines.push('❌ 不要 grep「工作区错配」这类历史诊断词（那是上一个子代理的遗留物，与你无关）')
    lines.push('❌ 不要读 .dsh-memory/migration-*/SELFCHECK.md 等前序报告并逐条核对')
    lines.push('❌ 不要纠结「记忆中枢是哪个工作区」——你就是中枢，处理上表全部')
    lines.push('')
    lines.push('### ★写入口径（2026-11-02 补充，#503 实证事故）')
    lines.push('')
    lines.push('```')
    // ★★#556（2026-11-07）：**写入口径改写**。旧文案教的是「只对中枢这一个工作区做、其余跳过」，
    //   那正是 issue #556 的源头：子代理照着示例调 memory_event/memory_note **不传 workspace**，
    //   于是全部写回会话绑定区（中枢），报告却写「已完成」—— 用户看到的是「整理完了但别的区没变」。
    //   现在的通道：#548 已让整理子代理有跨区写身份、memory_event/memory_note 有 workspace 参数，
    //   所以文案必须改成「每区都写、每次都传 workspace」，否则代码修好了提示词还在反向误导。
    lines.push('🔴 你能**读**上表任意工作区的文件；**写入**落点由 `workspace` 参数显式决定。')
    lines.push('🔴 不传 `workspace` ⇒ 回落到「会话绑定工作区」（= 中枢那一行）—— 这就是 #556 的原始症状：')
    lines.push('   子代理报告「写完了」，实际全写进中枢、别的区一条没变。')
    lines.push('🔴 `working_directory` 切 cwd **不改变写入落点**（落点看 `workspace`，不看 cwd）。')
    lines.push('✅ **每一次** create / append / set / plan 都必须显式传 `workspace`，')
    lines.push('   值只从下表「工作区目录名」列照抄，同一个区全程**逐字相同**（不要一半目录名一半绝对路径）。')
    lines.push('✅ 引擎按本清单做白名单校验：不在清单里的值会被直接拒绝（所以不要自己拼路径）。')
    lines.push('✅ 因此第 5 步（渲染新白板）**每个工作区都要做**，各自带自己的 `workspace`。')
    lines.push('❌ 不要因为「上一次写成功了」就省掉下一次的 `workspace` —— 省掉就会写回中枢、落错库。')
    lines.push('```')
    lines.push('```')
    lines.push('')
    lines.push('### 成本预算（程序实测）')
    lines.push('')
    lines.push('- 白板总量 **' + totalPlan + ' 字符** ≈ ' + Math.round(totalPlan * 0.85 / 1000) + 'K token ⇒ 一次装得下')
    lines.push('- 目标耗时：**< 10 分钟**（硬上限 20 分钟）')
    lines.push('- 判据：总工具调用次数应 ≈ ' + (scopedRows.length + 20) + ' 次以内（≈工作区数+事件数），不是几百次')
    lines.push('')
    lines.push('<!-- WORKSPACE-MANIFEST:END -->')
    return lines.join('\n')
  } catch (e) {
    try { diag('buildWorkspaceManifestPre failed: ' + (e && e.message)) } catch (e2) {}
    return ''
  }
}
export async function startUpgradeJobPreExternalPre(agent, opts) {
    let claim
    try {
      if (this._disposed) return { ok: false, error: 'plugin-disposed', message: '插件正在卸载/重启，无法派子代理' }
      if (!this._subagents) return { ok: false, error: 'subagents-unavailable', message: '宿主未提供 subagents 服务，无法派子代理' }
      try {
        claim = await this.claimUpgradeJobPre(agent, opts)
      } catch (e) {
        return { ok: false, error: 'state-write-failed', detail: damDiagLine(e) }
      }
      if (!claim.ok || claim.reused) {
        const existing = claim.reused && this._inflightUpgradeJobs.get(claim.jobId)
        if (existing?.terminal) {
          const saved = await this.writeOwnedUpgradeStatePre(agent, existing, existing.terminal)
          if (saved.ok || saved.dropped) this._inflightUpgradeJobs.delete(existing.id)
        }
        return claim
      }
      const { jobId, job } = claim
      const engineRef = this
      // #606：宿主收尾重绘必须绑定本任务实际父会话，工作台换代后不借新父身份补写旧任务。
      job.parentAgent = this._workbenchParent || agent
      job.parentSessionId = String((job.parentAgent && job.parentAgent.session && job.parentAgent.session.id) || '')
      // ★v5.1（2026-10-27）：工作区清单由程序算好并**前置**到提示词。
      //   实测事故（v5 首跑）：子代理 55 次调用 0 写盘，全程在推演
      //   「我该在哪个工作区干活」——grep 历史诊断词、读 lib/ 源码、
      //   session_trace 查自己是谁，陷入身份死循环。边界必须由程序钉死。
      // ★批0（2026-11-05）：把用户选择的范围传下去 —— 否则清单恒为全部工作区
      //   （前端发了 scope/workspaceKeys，后端零读取 ⇒ 范围选择是假功能）。
      //   ★当前区取「本子代理的会话绑定工作区」：与清单里 wsKey 同源（都走 wsKey(ws)）。
      // ★#557（task-38 面③）：**优先用调用方显式给出的 ws**，回退才自己解析 agent。
      //   旧实现只认 resolvePaths(agent) ⇒ 路由即便拿到用户所在区也传不进来，scope=current 会按
      //   「选出的 agent 的 cwd」算（该 agent 可能是中枢）⇒ 要么扩大为全部、要么选错中枢。
      let _scopeWs = String((opts && opts.ws) || '').trim()
      if (!_scopeWs) {
        try {
          const _rp2 = await this.resolvePaths(agent)
          _scopeWs = String((_rp2 && _rp2.ws) || '')
        } catch (_) { _scopeWs = '' }
      }
      const _scopeOpt = String((opts && opts.scope) || 'all')
      const _scopeKeys = Array.isArray(opts && opts.workspaceKeys) ? opts.workspaceKeys : []
      // perWorkspace 初始化：用同一判据（resolveUpgradeScopeRowsPre）算**将处理的区**，
      //   ★必须与 manifest 同源，否则进度条会显示与子代理实际处理的区不一致。
      //   ★真的「逐区完成时间」本批**没有**（一个子代理顺序处理，无天然逐区时序）；
      //     这里只写「纳入范围的区 + pending」，终态由 finishUpgradeJobPre 整批落 done/failed。
      let evidenceBaseline = Promise.resolve()
      let scopedInventory = { rows: [], scope: _scopeOpt, scopedOut: 0 }
      try {
        const _invRows = await engineRef.buildWorkspaceInventoryPre()
        const _scopedInv = engineRef.resolveUpgradeScopeRowsPre(_scopeOpt, _scopeKeys, _scopeWs, _invRows)
        if ((_scopeOpt === 'current' || _scopeOpt === 'subset') && _scopedInv.scope !== _scopeOpt) {
          await engineRef.finishUpgradeJobPre(agent, jobId, { phase: 'failed', finishedAt: Date.now(), error: 'workspace-not-in-manifest' })
          return { ok: false, error: 'workspace-not-in-manifest' }
        }
        scopedInventory = _scopedInv
        job.workspaces = scopedInventory.rows
        const _perWs = job.workspaces.map((r) => ({ wsKey: r.wsKey, phase: 'pending' }))
        if (_perWs.length) {
          const progress = await engineRef.writeOwnedUpgradeStatePre(agent, job, { perWorkspace: _perWs })
          if (!progress.ok) {
            await engineRef.finishUpgradeJobPre(agent, jobId, { phase: 'failed', finishedAt: Date.now(), error: 'upgrade-progress-write-failed' })
            return { ok: false, error: 'state-write-failed', detail: progress.error }
          }
        }
        // 与 start 响应分离，但必须先采样再启动执行者，避免把首批写入计入基线。
        evidenceBaseline = new Promise((resolve) => setImmediate(resolve))
          .then(() => engineRef.snapshotUpgradeEvidencePre(job.workspaces.map((row) => ({ wsKey: row.wsKey, dir: row.wsPath }))))
          .then(async (rows) => {
            if (rows.length && engineRef._inflightUpgradeJobs.get(jobId) === job) {
              await engineRef.writeOwnedUpgradeStatePre(agent, job, { evidenceBaseline: rows })
            }
          })
          .catch((e) => diag('evidence baseline snapshot failed: ' + damDiagLine(e)))
      } catch (_) { /* 清单读取失败时没有可授权的工作区 */ }
      // ★★#558②：把落盘的 agentOptions 解析成 runSubagent 的 override。
      //   ★校验用**同一份** resolveSubAgentOptionsPre（与下发口同源，不另写判据）。
      //   非法强度（如向导历史版本传下的 'medium'）⇒ **明确报错并拒绝启动**，
      //   而不是带着宿主不认的值派子代理（那会触发 UNSUPPORTED_REASONING_EFFORT 熔断，
      //   用户只看到「子代理不干活」）。
      // ★★存量兼容（Lead 2026-11-08 裁决①）：**历史值 medium 必须能续跑**。
      //   缺陷形态：向导旧版本把 'medium' 写进了 upgrade-state.agentOptions.effort，
      //   而宿主白名单是 off|low|high|max ⇒ 直接走下面的 bad-agent-options 分支会把
      //   **老任务**判成 failed 且再也起不来（用户只看到「所选强度不支持」却无从选起）。
      //   ⇒ 历史值在**入口**归一为宿主接受的上界等价档（medium → high），并记 diag 留痕；
      //     只对「新传进来的非法值」报错（那才是用户当场能改的）。
      //   ★为什么不是悄悄丢弃：丢弃会让 medium 记录落到「用全局配置」——与用户当时的选择不符；
      //     映射到 high 是**最接近其原意**的可用档（medium 本就介于 low/high 之间、宿主默认也是 high）。
      const LEGACY_EFFORT_ALIAS_PRE = Object.freeze({ medium: 'high' })
      const _aoRaw0 = (opts && opts.agentOptions) || { model: (opts && opts.model) || '', effort: (opts && opts.effort) || '' }
      const _aoRaw = (function () {
        const rawEffort = String(_aoRaw0.effort || _aoRaw0.reasoningEffort || '').trim().toLowerCase()
        const mapped = Object.prototype.hasOwnProperty.call(LEGACY_EFFORT_ALIAS_PRE, rawEffort) ? LEGACY_EFFORT_ALIAS_PRE[rawEffort] : rawEffort
        if (mapped !== rawEffort) {
          try { diag('upgrade agentOptions legacy effort mapped: ' + rawEffort + ' -> ' + mapped) } catch (_) {}
        }
        return { model: _aoRaw0.model, effort: mapped }
      })()
      const _aoModel = String(_aoRaw.model || '').trim()
      const _aoEffort = String(_aoRaw.effort || _aoRaw.reasoningEffort || '').trim().toLowerCase()
      const _omitReasoningEffort = !_aoEffort
      const _aoTry = resolveSubAgentOptionsPre(
        { provider: String((opts && opts.provider) || ''), model: _aoModel, reasoningEffort: _aoEffort, omitReasoningEffort: _omitReasoningEffort },
        this.config,
        'long',
      )
      const _failedWorkspaceRows = (reason) => job.workspaces.map((row) => ({ wsKey: row.wsKey, phase: 'failed', error: reason }))
      if (_aoTry && _aoTry.ok === false) {
        const detail = _aoTry.detail || {}
        const message = '所选的思考强度宿主不支持（允许：' + (detail.allowed || []).join('/') + '），已拒绝启动；请重新选择'
        await this.finishUpgradeJobPre(agent, jobId, {
          phase: 'failed', finishedAt: Date.now(), summary: '', notified: false,
          error: 'bad-agent-options: ' + String(_aoTry.code) + ' ' + JSON.stringify(detail),
          perWorkspace: _failedWorkspaceRows('bad-agent-options'),
        })
        return { ok: false, error: 'bad-agent-options', detail, message }
      }
      if (_aoEffort) {
        const resolved = (_aoTry && _aoTry.value) || {}
        const caps = await resolveSubagentReasoningEffortsPre(this._llm, resolved.provider, resolved.model)
        const effortGate = validateSubagentReasoningEffortPre(caps, _aoEffort)
        if (!effortGate.ok) {
          const detail = effortGate.detail || {}
          const message = '所选模型未声明支持该思考强度；请选择「跟随模型默认」或支持该档位的模型'
          await this.finishUpgradeJobPre(agent, jobId, {
            phase: 'failed', finishedAt: Date.now(), summary: '', notified: false,
            error: 'unsupported-reasoning-effort: ' + JSON.stringify(detail),
            perWorkspace: _failedWorkspaceRows('unsupported-reasoning-effort'),
          })
          return { ok: false, error: 'unsupported-reasoning-effort', detail, message }
        }
      }
      // 空强度表示由模型自行决定；不继承插件全局档位，避免给不支持该参数的 provider 下发字段。
      const _aoProvider = String((opts && opts.provider) || '').trim()
      const _aoCommit = { override: (_aoProvider || _aoModel || _aoEffort || _omitReasoningEffort) ? { provider: _aoProvider, model: _aoModel, reasoningEffort: _aoEffort, omitReasoningEffort: _omitReasoningEffort } : undefined }
      if (_aoCommit.override) diag('upgrade subagent agentOptions override: ' + JSON.stringify(_aoCommit.override))
      Promise.resolve()
        .then(() => evidenceBaseline)
        .then(() => engineRef.buildWorkspaceManifestPre(_scopeOpt, _scopeKeys, _scopeWs, scopedInventory))
        .then((manifest) => String(manifest || '').trim())
        .then((manifest) => engineRef.runSubagent(
          (manifest ? manifest + '\n\n---\n\n' : '') + MEMORY_BASIS_MIGRATION_PROMPT,
        UPGRADE_SUBAGENT_LABEL,
        // ★与 consolidate / greet 同构：把调用方 agent 透传下去（原为 null）。
        //   runSubagent 内部 parent = this._workbenchParent || agent || this._lastAgent ——
        //   传 agent 才有兜底，否则 _workbenchParent 为空时直接判 incomplete parent 而返回空。
        agent,
        UPGRADE_SUBAGENT_TIMEOUT_MS,
        // ★★#558②（2026-11-08）：**把向导第 3 页选的模型/强度真正传给子代理**。
        //   缺陷原状：这两项只写进 upgrade-state.agentOptions，却**没有任何人读** ⇒
        //   runSubagent 走 subAgentOptions(this.config, lane) 的全局配置，用户的选择是假的。
        //   口径：用户选「跟随路由默认」时 model/effort 都为空 ⇒ override 退化为「全回落全局配置」，
        //   与改造前逐字节一致。
        _aoCommit.override,
        jobId,
      )).then((summary) => {
        const _s = String(summary == null ? '' : summary).trim()
        if (!_s) {
          // ★2026-10-26：失败必须**带出可定位的现场**，不能再只给一句笼统的 subagent-gated。
          //   旧文案把 4 种原因揉成一句 ⇒ 用户与作者都无法区分是 disposed / 服务缺失 /
          //   工作台门控 / 并发闸门 / parent 不完整 / 子代理真跑完但返回空。
          const _diagSnap = (function () {
            try {
              return JSON.stringify({
                disposed: !!engineRef._disposed,
                hasSubagents: !!engineRef._subagents,
                workbenchReady: !!engineRef._workbenchReady,
                workbenchReason: String(engineRef._workbenchReason || ''),
                hasParent: !!engineRef._workbenchParent,
                parentEpoch: String(engineRef._workbenchParentEpoch || ''),
                inflight: Number(engineRef._subagentInflight) || 0,
                circuit: engineRef._subagentCircuit ? String(engineRef._subagentCircuit.reason || '') : '',
                agentGiven: !!agent,
              })
            } catch (eD) { return '{"diagError":"' + String((eD && eD.message) || eD) + '"}' }
          })()
          diag('upgrade subagent returned empty: ' + _diagSnap)
          engineRef.finishUpgradeJobPre(agent, jobId, {
            phase: 'failed', finishedAt: Date.now(),
            error: 'subagent 返回空（诊断快照：' + _diagSnap + '）',
            notified: false, jobId, epoch: engineRef._upgradeEpoch,
          })
          return
        }
        // ★#491：**迟到 Promise 不得覆盖新任务**。只有仍是本 jobId 且本世代在飞时，才允许回写终态。
        engineRef.finishUpgradeJobPre(agent, jobId, {
          phase: 'done', finishedAt: Date.now(),
          summary: _s.slice(0, UPGRADE_SUMMARY_MAX_CHARS),
          error: '', notified: false, jobId, epoch: engineRef._upgradeEpoch,
        })
      }).catch((e) => {
        return engineRef.finishUpgradeJobPre(agent, jobId, {
          phase: 'failed', finishedAt: Date.now(),
          error: String((e && e.message) || e).slice(0, UPGRADE_ERROR_MAX_CHARS),
          notified: false, jobId, epoch: engineRef._upgradeEpoch,
          subagentOutcome: e?.subagentOutcome || '',
          subagentTerminal: e?.subagentTerminal || '',
          subagentStopReason: e?.subagentStopReason || '',
          subagentCode: e?.subagentCode || '',
          subagentDiagnostic: e?.subagentDiagnostic || '',
        })
      })
      return { ok: true, jobId, message: '已在记忆中枢启动子代理整理记忆；完成后会提醒你（不阻塞当前对话）' }
    } catch (e) {
      if (claim?.job) await this.finishUpgradeJobPre(agent, claim.jobId, { phase: 'failed', finishedAt: Date.now(), error: damDiagLine(e) })
      return { ok: false, error: String((e && e.message) || e) }
    }
}
export async function replayUpgradePendingWritesPreExternalPre(opts = {}) {
    const o = opts && typeof opts === 'object' ? opts : {}
    const now = Date.now()
    const guard = this._pendingReplayInflight || null
    // ★闸门必须写成 `this._pendingReplayInflight` 直接判定（而不是只读局部 guard）：
    //   smoke-test-gate-atomicity 的判据 D 要求「每个非释放形态占位都配一个同名字段闸门」，
    //   只读局部变量会让该套件把它判成「孤立占位」；而这条判据本身是对的 —— 单飞锁就该
    //   闸门与占位同字段可见，便于人审计。
    if (this._pendingReplayInflight && (now - Number(this._pendingReplayInflight.startedAt || 0)) < PENDING_REPLAY_STALL_MS) {
      diag('pending replay skipped: inflight since ' + String(guard.startedAt || 0) + ' (runId=' + String(guard.runId || '') + ')')
      return { ok: true, skipped: 'inflight', replayed: 0, failed: 0, remaining: -1 }
    }
    if (guard) diag('pending replay takeover: previous round stalled ' + Math.round((now - Number(guard.startedAt || 0)) / 1000) + 's (runId=' + String(guard.runId || '') + ')')
    this._pendingReplayInflight = { startedAt: now, runId: String(o.runId || '') }
    try {
      const pRoot = this.expandUserPath(this.config.userMemoryDir) || path.join(dshHome(), 'memory')
      const runId = String(o.runId || '').trim()
      const res = await replayPendingWritesPre({
        root: pRoot,
        ...(runId ? { runId } : {}),
        apply: (entry, meta) => this._applyPendingEntryPre(entry, meta),
      })
      const cnt = await countPendingWritesPre({ root: pRoot })
      const out = {
        ok: res.ok !== false,
        replayed: Number(res.replayed) || 0,
        failed: Number(res.failed) || 0,
        remaining: Number(res.remaining) || 0,
        skipped: Number(res.skipped) || 0,
        totalRemaining: Number(cnt.total) || 0,
        results: Array.isArray(res.results) ? res.results : [],
        runIds: Array.isArray(res.runIds) ? res.runIds : [],
      }
      if (out.replayed || out.failed) diag('pending replay: replayed=' + out.replayed + ' failed=' + out.failed + ' remaining=' + out.remaining)
      return out
    } catch (e) {
      diag('pending replay threw: ' + damDiagLine(e))
      return { ok: false, error: damDiagLine(e), replayed: 0, failed: 0, remaining: -1 }
    } finally {
      this._pendingReplayInflight = null
    }
}
export async function _applyPendingEntryPreExternalPre(entry, meta) {
    const e = entry && typeof entry === 'object' ? entry : null
    if (!e) return { ok: false, code: 'bad-entry', error: '补写条目不是对象' }
    const v = validatePendingEntryPre(e)
    if (!v.ok) return { ok: false, code: v.code, error: v.error }
    const tool = String(e.tool)
    const projectDir = String((e.target && e.target.projectDir) || '')
    const cwd = String((e.target && e.target.cwd) || '')
    if (!projectDir) return { ok: false, code: 'missing-target', error: '补写条目缺 projectDir，无法确定原库' }
    const rawExec = this._toolRawExec && this._toolRawExec.get(tool)
    if (typeof rawExec !== 'function') return { ok: false, code: 'no-handler', error: '拿不到 ' + tool + ' 的原始 handler（本进程未注册）' }
    const sid = String(e.sessionId || '')
    let agent = null
    try { agent = sid ? this.agentForSessionId(sid) : null } catch (_) { agent = null }
    const args = Object.assign({}, e.args)
    const explicit = typeof args.workspace === 'string' && args.workspace.trim()
    // 隐式写回放绑定入队时的 cwd。当前会话可能已切换到其他工作区。
    const shelled = !agent || !explicit
    if (shelled) agent = { session: { id: sid || ('pending-' + String((meta && meta.file) || '')), header: { cwd } } }
    try {
      const resolved = explicit ? await this.resolveWriteTargetPre(agent, args.workspace) : null
      const paths = explicit ? resolved.paths : await this.withAgent(agent, () => this.resolvePaths(agent))
      if (!paths?.wsBound || !paths.projectDir || path.relative(projectDir, paths.projectDir) !== '') {
        return { ok: false, code: 'target-changed', error: '补写落点与入队时不一致，已保留待补写条目' }
      }
      const replay = { paths, applied: false }
      const out = await this.withAgent(agent, () => rawExec(args, { agent }, replay))
      const text = String(out == null ? '' : out)
      if (!replay.applied) return { ok: false, code: 'handler-refused', error: text.slice(0, 300) || '没有已落盘的写入回执' }
      return { ok: true, shellAgent: shelled, handlerText: text.slice(0, 200) }
    } catch (err) {
      // ★②（2026-11-07 Lead 复核要求）：**壳 agent 路径失败必须点名缺什么**。
      //   壳只带 { session:{id,header:{cwd}} }，**没有 ctx**（也没有 session 的其余成员）。
      //   现有三个写工具 handler 只依赖 session.id 与 header.cwd，所以现在走不通的概率是 0；
      //   但将来若有 handler 读 exec.agent.ctx / parent / 其它会话成员，静默回 'handler-threw'
      //   会让人误以为是磁盘/权限问题。⇒ 这条路径的错误码必须是 shell-agent-missing-ctx，
      //   并把缺失的能力点名写进 message，让加工具的人一眼知道是这条路。
      const em = String((err && err.message) || err).slice(0, 300)
      if (shelled) {
        return {
          ok: false,
          code: 'shell-agent-missing-ctx',
          error: '壳 agent 缺少完整会话上下文（无 ctx/parent），handler 需要它才能工作：' + em,
          shellAgent: true,
        }
      }
      return { ok: false, code: 'handler-threw', error: em }
    }
}
export async function redrawUpgradePlansPreExternalPre(agent, job, cur, patch, verdict, finalizeGuard) {
    const out = { overall: 'skipped', counts: { redrawn: 0, unchanged: 0, skipped: 0, conflict: 0, failed: 0 }, rows: [] }
    if (!job || typeof job !== 'object') return out
    const inflight = this._inflightUpgradeJobs || new Map()
    const taskCurrent = inflight.get(job.id) === job && !job.terminal
    const cancelled = patch?.cancelled === true || job.cancelled === true || cur?.cancelled === true
    const parent = job.parentAgent || this._workbenchParent || null
    const parentId = String((job.parentSessionId || (parent && parent.session && parent.session.id)) || '')
    const liveParentId = String((this._workbenchParent && this._workbenchParent.session && this._workbenchParent.session.id) || '')
    const parentCurrent = !!parentId && !!liveParentId && parentId === liveParentId
    const manifest = Array.isArray(job.workspaces) ? job.workspaces : []
    const evidenceByKey = new Map((Array.isArray(verdict?.rows) ? verdict.rows : []).map((row) => [String((row && row.wsKey) || ''), row]))
    const rows = []
    for (const item of manifest) {
      const wsKey = String((item && item.wsKey) || '')
      const rec = { wsKey, status: 'skipped', reason: '' }
      if (!taskCurrent) rec.reason = 'task-not-current'
      else if (cancelled) rec.reason = 'task-cancelled'
      else if (!parentCurrent) rec.reason = 'workbench-parent-changed'
      else if (!wsKey || !item.wsPath) rec.reason = 'manifest-target-missing'
      else {
        const evidence = evidenceByKey.get(wsKey)
        const stableEvents = Number(evidence && evidence.evidence && evidence.evidence.stableEventCount) || 0
        if (!evidence || evidence.phase !== 'done' || stableEvents <= 0) rec.reason = 'event-evidence-insufficient'
        else {
          try {
            const target = await this.resolveWriteTargetPre(parent, wsKey)
            if (!target.ok) {
              rec.status = /conflict/i.test(String(target.code || '')) ? 'conflict' : 'failed'
              rec.reason = String(target.code || 'target-resolution-failed')
            } else if (path.relative(String(target.paths.projectDir), String(item.wsPath)) !== '') {
              rec.status = 'failed'
              rec.reason = 'target-changed'
            } else {
              if (typeof finalizeGuard === 'function') {
                const guard = finalizeGuard()
                if (!guard || guard.ok !== true) {
                  rec.status = 'conflict'
                  rec.reason = String(guard?.error || 'upgrade-finalization-stale')
                  out.finalizationInvalid = true
                  rows.push(rec)
                  out.counts[rec.status] = (out.counts[rec.status] || 0) + 1
                  continue
                }
              }
              const store = await readEventStorePre(path.join(target.paths.handoffDir, V4_EVENT_STORE_FILENAME))
              const redraw = await redrawPlanAfterEventPre({
                projectDir: target.paths.projectDir,
                ws: target.paths.ws,
                store,
                writePlanSnapshot: (dir, content, opts) => this.writePlanSnapshot(dir, content, opts),
                workspaceKey: target.paths.workspaceKey,
                beforeCommit: finalizeGuard,
                rename: typeof job.beforePlanRename === 'function' ? job.beforePlanRename : undefined,
                onCommitted: () => {
                  job.planCommittedWorkspaces ||= new Set()
                  job.planCommittedWorkspaces.add(wsKey)
                },
              })
              if (redraw.ok) {
                rec.status = redraw.status === 'redrawn' ? 'redrawn' : 'unchanged'
                rec.changed = redraw.changed === true
                if (redraw.sidecar) rec.sidecar = redraw.sidecar
              } else {
                const detail = [String(redraw.code || ''), String(redraw.error || '')].filter(Boolean).join(': ') || 'plan-redraw-failed'
                rec.status = /conflict/i.test(detail) ? 'conflict' : 'failed'
                rec.reason = detail
                if (redraw.error) rec.error = String(redraw.error)
                if (['plan-finalization-stale', 'PLAN_FINALIZATION_STALE', 'upgrade-finalization-stale'].includes(String(redraw.code || '')) || /upgrade-finalization-stale/.test(detail)) out.finalizationInvalid = true
              }
            }
          } catch (eRedraw) {
            rec.status = 'failed'
            rec.reason = 'plan-redraw-threw'
            rec.error = damDiagLine(eRedraw)
          }
        }
      }
      rows.push(rec)
      out.counts[rec.status] = (out.counts[rec.status] || 0) + 1
    }
    out.rows = rows
    out.overall = !rows.length ? 'skipped' : (out.counts.failed || out.counts.conflict) ? 'failed' : out.counts.skipped ? 'partial' : 'done'
    const currentRows = Array.isArray(patch?.perWorkspace) ? patch.perWorkspace : (Array.isArray(cur?.perWorkspace) ? cur.perWorkspace : [])
    const byKey = new Map(rows.map((row) => [row.wsKey, row]))
    if (patch && typeof patch === 'object') {
      patch.perWorkspace = currentRows.map((row) => Object.assign({}, row, {
        planRedraw: byKey.get(String((row && row.wsKey) || '')) || { wsKey: String((row && row.wsKey) || ''), status: 'skipped', reason: 'not-in-manifest' },
      }))
      patch.planRedraw = out
      if (patch.phase === 'done' && rows.length > 0 && out.overall !== 'done') {
        patch.phase = 'partial'
        if (!patch.error) patch.error = 'plan-redraw-incomplete: ' + out.overall
      }
    }
    return out
}
export async function finishUpgradeJobPreExternalPre(agent, jobId, next) {
    const jid = String(jobId || '')
    this._inflightUpgradeJobs = this._inflightUpgradeJobs || new Map()
    if (!jid || !this._inflightUpgradeJobs.has(jid)) {
      diag('finishUpgradeJobPre: drop late result for ' + (jid || '(empty)') + ' (not inflight)')
      return { ok: false, dropped: true, reason: 'not-inflight' }
    }
    const job = this._inflightUpgradeJobs.get(jid)
    let release
    try { release = await acquireSharedStateLock(job.file) } catch (error) {
      return { ok: false, reason: 'state-lock-failed', detail: damDiagLine(error) }
    }
    try {
      const result = await this._finishUpgradeJobLockedPre(agent, job, next)
      if (result.replay) {
        const runId = String(result.runId || jid)
        try {
          Promise.allSettled(job.pendingWrites)
            .then(() => this.replayUpgradePendingWritesPre({ runId }))
            .catch(error => diag('finish replay (runId) failed: ' + damDiagLine(error)))
        } catch (error) { diag('finish replay schedule failed: ' + damDiagLine(error)) }
      }
      return result
    } finally { release() }
}
export async function _finishUpgradeJobLockedPreExternalPre(agent, job, next) {
    const jid = String(job.id || '')
    const dropLocalJob = reason => {
      if (this._inflightUpgradeJobs.get(jid) !== job) return
      job.terminal = { phase: 'stale', reason: String(reason || 'finalization-stale') }
      this._inflightUpgradeJobs.delete(jid)
    }
    try {
      let cur
      try { cur = readUpgradeJobState(job.file) } catch (_) { dropLocalJob('state-unreadable'); return { ok: false, reason: 'state-unreadable' } }
      if (this._inflightUpgradeJobs.get(jid) !== job || job.terminal || !cur.jobId || !cur.epoch || cur.phase !== 'running' || cur.jobId !== jid || cur.epoch !== job.epoch) {
        diag('finishUpgradeJobPre: drop late result for ' + jid + ' (disk jobId=' + String(cur.jobId || '') + ' phase=' + String(cur.phase || '') + ')')
        dropLocalJob('jobid-mismatch')
        return { ok: false, dropped: true, reason: 'jobid-mismatch' }
      }
      const identityGuard = () => {
        if (this._inflightUpgradeJobs.get(jid) !== job || job.terminal) return { ok: false, code: 'upgrade-finalization-stale', error: 'task-not-current' }
        let disk
        try { disk = readUpgradeJobState(job.file) } catch (_) { return { ok: false, code: 'upgrade-finalization-stale', error: 'state-unreadable' } }
        if (!disk.jobId || !disk.epoch || disk.phase !== 'running' || disk.jobId !== jid || disk.epoch !== job.epoch) {
          return { ok: false, code: 'upgrade-finalization-stale', error: 'upgrade-state-changed' }
        }
        return { ok: true }
      }
      const finalizeGuard = () => {
        const identity = identityGuard()
        if (!identity.ok) return identity
        if (job.cancelled === true || cur.cancelled === true) return { ok: false, code: 'upgrade-finalization-stale', error: 'task-cancelled' }
        const parentId = String(job.parentSessionId || (job.parentAgent && job.parentAgent.session && job.parentAgent.session.id) || '')
        const liveParentId = String((this._workbenchParent && this._workbenchParent.session && this._workbenchParent.session.id) || '')
        if (!parentId || !liveParentId || parentId !== liveParentId) return { ok: false, code: 'upgrade-finalization-stale', error: 'workbench-parent-changed' }
        return { ok: true }
      }
      // ★批0（2026-11-05）：终态时把 perWorkspace 每一项标成终态 —— 否则进度卡永远停在 pending。
      //   ★如实口径：一个子代理顺序处理全部区，**没有逐区完成时间**；这里只是「纳入范围的区」
      //     整批标注结果，**不是**「每个区各自何时完成」。UI 文案不得暗示实时逐区进度。
      const _patch = Object.assign({}, next || {})
      const _terminal = String(_patch.subagentTerminal || _patch.terminal || '')
      if (_terminal) {
        _patch.subagent = subagentOutcomeSummaryPre({
          kind: _patch.subagentOutcome || 'failed', terminal: _terminal, stopReason: _patch.subagentStopReason,
          code: _patch.subagentCode, diagnostic: _patch.subagentDiagnostic,
        })
        if (_terminal === 'cancelled') {
          _patch.phase = 'cancelled'; _patch.cancelled = true
          if (!_patch.error) _patch.error = 'subagent-cancelled'
        } else if (['refusal', 'blocked', 'start-rejected', 'result-rejected'].includes(_terminal)) {
          _patch.phase = 'failed'
          if (!_patch.error) _patch.error = 'subagent-terminal-' + _terminal
        } else if (_terminal === 'timeout') {
          _patch.phase = 'unknown'
          if (!_patch.error) _patch.error = 'subagent-timeout'
        }
      }
      if (job.cancelled === true && _patch.phase === 'done') { _patch.phase = 'cancelled'; _patch.cancelled = true }
      let _planVerdict = null
      try {
        const _curPer = Array.isArray(cur && cur.perWorkspace) ? cur.perWorkspace : []
        const _finalPhase = String((_patch && _patch.phase) || '')
        // ★★#554（2026-11-08）：**done 不能只看非空文本**。
        //   调方（startUpgradeJobPre）在子代理返回非空串时传 phase:'done' —— 但这只证明
        //   「子代理说了话」，不证明「它真写了盘」。这里用**逐区证据比对**改写终态：
        //     全部区有证据 ⇒ done；部分有 ⇒ partial；全无 ⇒ failed；读不到 ⇒ unknown。
        //   ★保留 jobId 迟到结果保护（本函数开头已判 inflight + disk jobId，此处不改）。
        if (!Array.isArray(_patch.perWorkspace) && ['done', 'partial', 'failed', 'cancelled'].includes(_finalPhase)) {
          const _rowsForSnap = _curPer.map((r) => ({
            wsKey: String((r && r.wsKey) || ''),
            name: String((r && (r.name || r.wsKey)) || ''),
            dir: String((r && r.dir) || ''),
          }))
          // ★#554 收口：baseline 里带过 dir 就优先复用它。
          //   ★★**故意不在 perWorkspace 里存 dir**（2026-11-08 Lead 裁定）：那是存储 schema 变更，
          //     会影响存量 upgrade-state 的解析；而这里已有两条反查通道可用 ——
          //     ① evidenceBaseline[wsKey].dir（本批 start 时已落盘） ② memoryRoot/wsKey（同源推导）。
          //     能反查就不加字段。若将来改了 memoryRoot 布局，改扩展第 ① 条，不要往 perWorkspace 里塞。
          try {
            const _baseRows0 = Array.isArray(cur && cur.evidenceBaseline) ? cur.evidenceBaseline : []
            const _dirByKey = new Map(_baseRows0.map((x) => [String((x && x.wsKey) || ''), String((x && x.dir) || '')]))
            for (const r of _rowsForSnap) {
              if (!r.dir) r.dir = String(_dirByKey.get(r.wsKey) || '')
            }
          } catch (_) {}
          // perWorkspace 行里没存 dir ⇒ 用 wsKey 反查真实目录（与 manifest 同源：memoryRoot/wsKey）
          const _root = this.expandUserPath(this.config.memoryRoot) || memoryDir('workspaces')
          const _patm = await import('node:path')
          for (const r of _rowsForSnap) {
            if (!r.dir && r.wsKey && _root) r.dir = _patm.join(_root, r.wsKey)
          }
          const _after = await this.snapshotUpgradeEvidencePre(_rowsForSnap)
          const _base = Array.isArray(cur && cur.evidenceBaseline) ? cur.evidenceBaseline : []
          const _verdict = judgeUpgradeEvidencePre(_base, _after)
          _planVerdict = _verdict
          _patch.evidenceVerdict = {
            overall: _verdict.overall,
            verifiable: _verdict.verifiable === true,
            at: Date.now(),
            rows: _verdict.rows,
          }
          // 终态以证据为准；但 failed/unavailable 等既有语义不被「证据好看」翻案。
          if (_finalPhase === 'done') {
            if (_verdict.verifiable === false) {
              // 有目标却无可核实证据时保留 unknown，避免把未核实的工作区报成完成。
              _patch.phase = _curPer.length ? 'unknown' : 'done'
              _patch.evidenceNote = 'unverified: 本批工作区磁盘目录均不可读，逐区落盘证据无法核实（不代表未写入）'
            } else {
              _patch.phase = (_verdict.overall === 'done') ? 'done' : (_verdict.overall === 'failed' ? 'failed' : (_verdict.overall === 'unknown' ? 'unknown' : 'partial'))
              if (_patch.phase !== 'done' && !_patch.error) {
                _patch.error = 'evidence-insufficient: 子代理返回了文字，但逐区落盘证据不足（' + _verdict.overall + '）'
              }
            }
          }
          if (_curPer.length) {
            const _byKey = new Map(_verdict.rows.map((r) => [r.wsKey, r]))
            if (_finalPhase === 'cancelled') {
              _patch.perWorkspace = _curPer.map((r) => {
                const v = _byKey.get(String((r && r.wsKey) || ''))
                return Object.assign({}, r, { phase: 'cancelled', evidence: v ? v.evidence : null })
              })
            } else if (_finalPhase === 'failed' || (Array.isArray(_patch.perWorkspace) && _patch.perWorkspace.some((r) => r && r.phase === 'failed'))) {
              // Explicit child/option failures stay failed even when old disk evidence is stable.
              const _explicitFail = new Map((Array.isArray(_patch.perWorkspace) ? _patch.perWorkspace : []).filter((r) => r && r.phase === 'failed').map((r) => [String(r.wsKey || ''), r]))
              _patch.perWorkspace = _curPer.map((r) => {
                const key = String((r && r.wsKey) || '')
                const v = _byKey.get(key)
                const failed = _explicitFail.get(key)
                return failed ? Object.assign({}, r, failed, { phase: 'failed', evidence: v ? v.evidence : null })
                  : Object.assign({}, r, { phase: _finalPhase === 'failed' ? 'failed' : (v ? v.phase : 'unknown'), error: _finalPhase === 'failed' ? String((_patch && _patch.error) || (r && r.error) || 'upgrade-failed') : r.error, evidence: v ? v.evidence : null })
              })
            } else {
              _patch.perWorkspace = _curPer.map((r) => {
                const v = _byKey.get(String((r && r.wsKey) || ''))
                return Object.assign({}, r, { phase: v ? v.phase : 'unknown', evidence: v ? v.evidence : null })
              })
            }
          }
        } else if (_curPer.length && _finalPhase === 'unavailable') {
          _patch.perWorkspace = _curPer.map((r) => Object.assign({}, r, { phase: 'skipped' }))
        }
      } catch (_) {
        if (_patch.phase === 'done') {
          _patch.phase = 'unknown'
          _patch.error = 'evidence-unverified: 无法核对落盘结果'
        }
      }
      // #606：事件证据与白板派生分开结算。只补绘本任务 manifest 内、稳定事件证据合格的区；
      //   任一国白板失败/冲突都不回滚事件，也不允许整批继续报 done。
      let planFinalizationRequired = false
      if (['done', 'partial'].includes(_patch.phase)) {
        try {
          const redraw = await this.redrawUpgradePlansPre(agent, job, cur, _patch, _planVerdict, finalizeGuard)
          if (redraw.finalizationInvalid) {
            // Stop further projection writes and preserve already-migrated event
            // evidence as partial. Any already-committed PLAN rows are recorded
            // by onCommitted; identityGuard still protects replacement jobs.
            if (_patch.phase === 'done') _patch.phase = 'partial'
            if (!_patch.error) _patch.error = 'plan-redraw-finalization-stale'
          }
        } catch (ePlan) {
          _patch.planRedraw = { overall: 'failed', error: damDiagLine(ePlan), counts: { redrawn: 0, unchanged: 0, skipped: 0, conflict: 0, failed: 1 }, rows: [] }
          if (_patch.phase === 'done') _patch.phase = 'partial'
          if (!_patch.error) _patch.error = 'plan-redraw-failed: ' + damDiagLine(ePlan)
        }
      }
      planFinalizationRequired = Array.isArray(job.workspaces) && job.workspaces.length > 0 && ['done', 'partial'].includes(_patch.phase)
      const parentChangedAfterProjection = _patch.planRedraw?.finalizationInvalid === true
      const planCommitAlreadyLinearized = !!(job.planCommittedWorkspaces && job.planCommittedWorkspaces.size)
      let commitGuard = (_patch.phase === 'cancelled' || !planFinalizationRequired || parentChangedAfterProjection || planCommitAlreadyLinearized) ? identityGuard() : finalizeGuard()
      if (!commitGuard.ok && commitGuard.error === 'workbench-parent-changed' && _patch.phase !== 'cancelled') {
        _patch.phase = 'partial'
        _patch.error ||= 'plan-finalization-parent-changed'
        _patch.planRedraw ||= { overall: 'partial', reason: 'workbench-parent-changed' }
        commitGuard = identityGuard()
      }
      if (!commitGuard.ok) {
        dropLocalJob(commitGuard.error || 'finalization-stale')
        return { ok: false, dropped: true, reason: 'finalization-stale', detail: commitGuard.error }
      }
      const nextState = Object.assign({}, cur, _patch, { jobId: jid, epoch: job.epoch })
      try { publishUpgradeJobState(job.file, nextState) }
      catch (error) { return { ok: false, reason: 'state-write-failed', detail: damDiagLine(error) } }
      job.terminal = _patch
      this._inflightUpgradeJobs.delete(jid)
      try { this.state.upgradeState = nextState } catch (_) {}
      return { ok: true, replay: true, runId: String(_patch.runId || _patch.jobId || jid) }
    } catch (e) {
      return { ok: false, reason: 'finish-threw: ' + damDiagLine(e) }
    }
}
export async function cancelUpgradeJobPreExternalPre(agent, jobId, reason = 'user-cancelled') {
    const jid = String(jobId || '')
    this._inflightUpgradeJobs = this._inflightUpgradeJobs || new Map()
    const job = this._inflightUpgradeJobs.get(jid)
    if (!job) return { ok: false, dropped: true, reason: 'not-inflight' }
    // Cancellation and finalization serialize on the same state lock. Do not
    // publish an out-of-lock cancellation flag: PLAN rename may already be
    // inside its atomic commit point while finalization owns this lock.
    let release
    try { release = await acquireSharedStateLock(job.file) } catch (error) {
      return { ok: false, reason: 'state-lock-failed', detail: damDiagLine(error) }
    }
    try {
      if (this._inflightUpgradeJobs.get(jid) !== job || job.terminal) return { ok: false, dropped: true, reason: 'already-terminal' }
      let cur
      try { cur = readUpgradeJobState(job.file) } catch (_) { return { ok: false, reason: 'state-unreadable' } }
      if (!cur.jobId || !cur.epoch || cur.phase !== 'running' || cur.jobId !== jid || cur.epoch !== job.epoch) {
        if (this._inflightUpgradeJobs.get(jid) === job) this._inflightUpgradeJobs.delete(jid)
        return { ok: false, dropped: true, reason: 'jobid-mismatch' }
      }
      const patch = { phase: 'cancelled', cancelled: true, finishedAt: Date.now(), error: String(reason || 'user-cancelled').slice(0, UPGRADE_ERROR_MAX_CHARS), notified: false, jobId: jid, epoch: job.epoch }
      const nextState = Object.assign({}, cur, patch)
      try { publishUpgradeJobState(job.file, nextState) }
      catch (error) { return { ok: false, reason: 'state-write-failed', detail: damDiagLine(error) } }
      job.cancelled = true
      job.terminal = patch
      this._inflightUpgradeJobs.delete(jid)
      try { this.state.upgradeState = nextState } catch (_) {}
      return { ok: true }
    } finally { release() }
}
