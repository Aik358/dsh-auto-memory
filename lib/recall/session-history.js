/**
 * lib/recall/session-history.js —— 历史会话与交接白板语料检索（P2a 第二批共享外置模块）。
 *
 * 归属说明：
 *   本模块是 **共享主流程只读检索能力**（V2 与 legacy 模式都会使用），不走 compat-loader 懒加载，
 *   由 lib/index.js 顶部静态 import，并在 MemoryEngine.prototype 上保留同名同步/async 薄壳方法。
 *
 * 依赖纪律（防循环依赖）：
 *   - 只 import node 内置模块与底层独立模块（session-recall.js / session-log.js / dsh-home.js /
 *     diagnostic-error.js / degrade.js），**绝不 import lib/index.js**。
 *   - 原 MemoryEngine 方法体逐字保留；薄壳通过 `.call(this, ...)` 调用，使函数内 `this` 仍为原引擎实例，
 *     所有实例字段与方法（this.config / this._sessionQuery / this.lexicalSessionScanFallback 等）语义 100% 不变。
 */

import * as nodeZlib from 'node:zlib'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { SessionRecallReader } from '../session-recall.js'
import { decodeZstdFramesHead } from '../session-log.js'
import { resolveDshHomePre } from '../dsh-home.js'
import { recordDiagnosticErrorPre, classifySessionSearchErrorPre, classifySessionSearchResultPre } from '../diagnostic-error.js'
import { shouldRecordSessionSearchPre } from '../degrade.js'

const dshHome = () => resolveDshHomePre()
const pad = (n) => String(n).padStart(2, '0')
const dateStrOf = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` }
const zstdDec = typeof nodeZlib.zstdDecompressSync === 'function' ? nodeZlib.zstdDecompressSync : null

/** ★R0-1：宿主会话检索失败后的熔断 TTL（10 分钟）；与半开间隔常量保持本模块单一真源。 */
export const R0_SESSION_QUERY_FAIL_TTL_MS = 10 * 60 * 1000
/** ★R0-1b：熔断后的半开重试间隔（60 秒）。 */
export const R0_SESSION_QUERY_RETRY_MS = 60 * 1000

/**
 * M-CM2:交接白板语料检索(PLAN.md+账本+归档+维护文档+旧会话转写;tag/段级结构化臂优先、词法兜底)。
 * 原 index.js async searchHandoffCorpus 方法体外置；调用契约：searchHandoffCorpusPre.call(engine, terms, limit, p)。
 */
export async function searchHandoffCorpusPre(terms, limit, p) {
    const hits = []
    if (this.config.handoffEnabled === false) return hits
    if (this.config.ledgerDocEnabled === true) {
      const selected = await this.readLedgerDocForPre(p.handoffDir)
      const seenChunks = new Set()
      for (const chunk of selected.chunks || []) {
        if (seenChunks.has(chunk.chunkId)) continue
        seenChunks.add(chunk.chunkId)
        const matched = chunk.text.split('\n').map((line) => line.trim()).filter((line) => terms.some((term) => line.toLowerCase().includes(term)))
        if (matched.length) hits.push({ where: '维护文档/' + chunk.documentId + ' revision=' + chunk.revision + ' path=' + chunk.path + ' [' + chunk.chunkId + ']', matches: matched.slice(0, 2), chunkId: chunk.chunkId, memoryId: chunk.chunkId, documentId: chunk.documentId, revision: chunk.revision, sourcePath: chunk.sourcePath, lineStart: chunk.lineStart, lineEnd: chunk.lineEnd, line: matched.slice(0, 2).join('\n') })
      }
      for (const error of selected.readErrors || []) hits.push({ where: '维护文档读取失败/' + error.source, matches: ['读取失败: ' + error.code], readError: true })
    }
    // ① 结构化臂: tag / cue 倒排(tag 命中优先于行内子串)
    if ((String((this.config || {}).boardMode || '').trim().toLowerCase() === 'graph')) {
      try {
        const index = await this._loadSidecarIndexPre(p.projectDir)
        const entries = index && Array.isArray(index.entries) ? index.entries : []
        const byTag = (index && index.by_tag) || {}
        const byCue = (index && index.by_cue) || {}
        const wanted = new Set()
        const low = (x) => String(x || '').toLowerCase()
        for (const t of terms) {
          for (const k of Object.keys(byTag)) if (low(k).includes(t) || low(t).includes(low(k))) (byTag[k] || []).forEach((id) => wanted.add(id))
          for (const k of Object.keys(byCue)) if (low(k).includes(t)) (byCue[k] || []).forEach((id) => wanted.add(id))
        }
        for (const e of entries) {
          if (hits.length >= limit) break
          if (!wanted.has(e.id)) continue
          const cards = []
          if (e.section) cards.push('§' + e.section)
          if (e.preview) cards.push(String(e.preview).slice(0, 160))
          if (Array.isArray(e.cues) && e.cues.length) cards.push('cue: ' + e.cues.slice(0, 3).join(', '))
          if (Array.isArray(e.tags) && e.tags.length) cards.push('tag: ' + e.tags.slice(0, 6).join(' '))
          hits.push({ where: '白板结构化/' + e.source + ' [' + e.id.slice(4, 12) + ']', matches: cards })
        }
      } catch (_) { /* fail-soft: 结构化臂失败即回落纯词法 */ }
    }
    // ② 词法臂(原有逻辑原样保留 = 兜底)
    const scan = async (label, filePath, maxMatches) => {
      const text = await this.readTextSafe(filePath)
      if (!text) return
      const matched = []
      for (const line of text.split('\n')) {
        const low = line.toLowerCase()
        const score = terms.reduce((a, t) => a + (low.includes(t) ? 1 : 0), 0)
        if (score > 0) {
          matched.push({ line: line.trim().slice(0, 200), score })
          if (matched.length >= maxMatches * 4) break
        }
      }
      if (matched.length) {
        matched.sort((a, b) => b.score - a.score)
        hits.push({ where: label, matches: matched.slice(0, maxMatches).map((m) => m.line) })
      }
    }
    await scan('白板 PLAN.md', path.join(p.handoffDir, 'PLAN.md'), 3)
    // ★L3.6(2026-09-17): 旧会话转写此前是**检索孤岛** —— listHandoffLedgers 的正则只认
    //   `handoff-<ts>` / `PLAN-<ts>`, 不认 `prev-session-*` ⇒ scope='handoff' 永远看不见旧会话。
    //   这里显式纳入(最多 8 篇最新), 并**优先用文件头部的 L0 摘要行**做卡片, 让模型先看到
    //   "这个会话在干什么"而不是被整篇正文淹没。fail-soft: 读不到就跳过这一篇, 不阻塞其余语料。
    //   ⚠️ 必须用 typeof 守卫: 本仓老 smoke 用 new Function 从源码重建方法, 重建体里没有本方法
    //   (它挂在类上、不在这段源码里) ⇒ 直接调用会 TypeError 把整条检索打断。
    //   守卫后语义正确: 没有该 lister 的宿主就跳过这一类来源, 其余语料照常返回(fail-soft)。
    const prevList = typeof this.listPrevSessionTranscripts === 'function' ? await this.listPrevSessionTranscripts(p.handoffDir, 8) : []
    for (const n of prevList) {
      if (hits.length >= limit) break
      await scan('旧会话转写/' + n, path.join(p.handoffDir, n), 2)
    }
    for (const n of await this.listHandoffLedgers(p.handoffDir, 12)) {
      if (hits.length >= limit) break
      await scan('交接账本/' + n, path.join(p.handoffDir, n), 2)
    }
    // ★S1 零额度迁移（2026-11-06）：归档窗口由「最近 20 篇」改为**全量 + 限量并发**。
    //   根因：listHandoffLedgers(.., 20) 只取字典序最新 20 篇，本机实测 322 篇匹配归档
    //   ⇒ 302 篇（93.8%）归档后永远召回不到，等于把「归档仍可检索」做成假承诺。
    //   并发度取 8：实测 4–32 之间耗时基本平坦（35.7–40.8 ms），8 路 = 76.3 ms 稀有害最坏值；
    //   不用 Promise.all(map) —— 那会一次性发起 322 次 open，系统调用成为瓶颈。
    //   ⚠️ 两条确定性纪律（不做即引入新缺陷）：
    //     ① 结果带 **原序号** 收集后按序号排序 —— 并发下 push 顺序随机，不排序会让
    //        「同一查询、同一语料」两次召回给出不同结果；
    //     ② 截断后置到并发结束之后 —— 8 个 worker 共享预算，最多会超出 limit-1 条。
    //   失败姿态不变：readTextSafe 全 fail-soft，单篇读失败只少一条来源，绝不打断检索。
    {
      const _archList = await this.listHandoffLedgers(path.join(p.handoffDir, 'archive'), Number.MAX_SAFE_INTEGER)
      const _archBase = hits.length
      const _archPos = new Map()
      for (let _i = 0; _i < _archList.length; _i++) _archPos.set(_archList[_i], _i)
      let _archNext = 0
      const _archWorker = async () => {
        while (_archNext < _archList.length) {
          if (hits.length >= limit) break
          const _n = _archList[_archNext++]
          await scan('白板归档/' + _n, path.join(p.handoffDir, 'archive', _n), 2)
        }
      }
      await Promise.all(Array.from({ length: 8 }, () => _archWorker()))
      // 收齐后按**原序号**重排（并发下 push 顺序 = 完成顺序，不重排则同查询两次结果不同），
      // 再按 limit 后置截断（8 个 worker 共享预算，最多超出 limit-1 条）。
      const _archTail = hits.slice(_archBase)
      if (_archTail.length > 1) {
        _archTail.sort((a, b) => {
          const _an = String(a.where).replace(/^白板归档\//, '')
          const _bn = String(b.where).replace(/^白板归档\//, '')
          return (_archPos.has(_an) ? _archPos.get(_an) : -1) - (_archPos.has(_bn) ? _archPos.get(_bn) : -1)
        })
        hits.length = _archBase
        for (const _h of _archTail) { if (hits.length >= limit) break; hits.push(_h) }
      }
    }
    return hits
  }

/**
 * M-CM2:历史 DSH 会话检索(sessionQuery 部署时可用;返回格式化行)。async 契约不变。
 * 调用契约：await searchSessionHistoryPre.call(engine, query, limit)。
 */
export async function searchSessionHistoryPre(query, limit = 8) {
    const sq = this._sessionQuery
    // ★2026-12-22（P1-3）：授权/排队/取消三件套优先。仅在调用方提供了 agent 且宿主
    //   会话服务存在时启用——缺任一项就整体跳过，落回下方既有链（熔断 + 超时护栏 +
    //   词法兜底）。rails 逐个 try 包住：这里抛错会打断整条 recall，不值得。
    if (this._p13Enabled !== false) {
      const _agent = this._p13AgentOf ? this._p13AgentOf() : null
      if (_agent && sq) {
        try {
          this._sessionRecallReader ??= new SessionRecallReader({
            getService: () => {
              try { return this._ctxRef?.get('sessionQuery') ?? undefined } catch (_) { return undefined }
            },
            getLiveSession: typeof this._sessionsSvc?.get === 'function' ? id => this._sessionsSvc.get(id) : null,
            onFault: fault => {
              try {
                this._degradeSink?.record('session-search',
                  'type=Error; code=' + String(fault && fault.code || 'unknown') + '; stage=' + String(fault && fault.stage || 'unknown'))
              } catch (_) {}
            },
          })
          const _signal = this._p13SignalOf ? this._p13SignalOf() : undefined
          const _lines = await this._sessionRecallReader.search(query, limit, {
            agent: _agent, signal: _signal, allowStoredCaller: !!this._p13AllowStoredCaller,
          })
          // ★2026-12-22 实测修正：`diagnostic` 是给人看的中文文案，**不含 `status=`**
          //   （historyRecallLines 只把 status 交给 describeSessionRecall 渲染成句子）。
          //   第一版按 /status=denied/ 判前置失败，恒不命中 ⇒ 会把「服务没就绪 / 授权
          //   未确认」当成真实检索结论，**静默吞掉既有兜底链**。改为按语义认这两句
          //   精确文案（见 session-recall.js:81 与 :88），命中即落回下方既有链。
          //   只有**前置条件失败**才落回既有链；真实结论（含空结果、索引为空、
          //   索引更新中）一律直接返回 —— 那些结论既有链给不出来，回退反而更差。
          const _st = Array.isArray(_lines) ? String(_lines.diagnostic || '') : ''
          const _preconditionFailed = !Array.isArray(_lines)
            || _st.includes('无法确认历史会话查询的工作区授权')
            || _st.includes('宿主会话检索能力当前不可用')
          if (!_preconditionFailed) return _lines
        } catch (_p13) {
          try { recordDiagnosticErrorPre(this._degradeSink, 'session-recall-reader', _p13) } catch (_) {}
        }
      }
    }
    {
      if (!sq || typeof sq.searchSessions !== 'function') {
        // 可选能力缺席不算异常；用逐调用元数据区分「未提供」与「成功但空结果」。
        return Object.assign([], { diagnostic: '宿主会话检索能力未提供，本次未检索历史会话。' })
      }
      // ★R0-1（2026-10-24 可用性修复）：**宿主检索失败后的短期熔断**。
      //   实测本机 sq.searchSessions 抛 SESSION_QUERY_PERSISTENCE_FAILED，抛错前要跑完整的
      //   persistence observation 重试 —— 单次 ~8.0s，且它内部是「先观察再比对」的固定开销，
      //   不是偶发抖动。旧行为是**每次 recall 都重付这 8 秒**再落词法兜底
      //   ⇒ scope='all' 被拖到 9–12s，用户侧即「调不起来 / 超时」。
      //   R0 修法：失败后记 TTL（R0_SESSION_QUERY_FAIL_TTL_MS），期间**直接走插件内词法兜底**，
      //   并把「已熔断」如实写进 diagnostic（不静默）。成功一次即清标记（自愈）。
      // ⚠️ 本方法体被 tests/smoke/smoke-test-session-search-fallback.mjs 用 new Function 抽出单独求值，
      //   那里看不到模块级 const ⇒ 必须自带等价兜底（与「C2 三层契约 I5 谓词经 env 传入」同一处理方式）。
      //   兜底值必须与模块级常量逐字一致；smoke-test-r0-recall-availability 会断言两者相等。
      // ★#476：分类器同理 —— 本方法体会被 new Function 抽出单独求值，那里看不到模块级 import，
      //   故此处用 typeof 兜底（缺函数时退回「一律记录 + 旧文案」，不改变既有行为）。
      const _ttlMs = typeof R0_SESSION_QUERY_FAIL_TTL_MS === 'number' ? R0_SESSION_QUERY_FAIL_TTL_MS : 600000
      const previous = this._sessionQueryCooldown
      const failAt = previous && previous.provider !== sq ? 0 : Number(this._sessionQueryFailAt) || 0
      const _retryMs = typeof R0_SESSION_QUERY_RETRY_MS === 'number' ? R0_SESSION_QUERY_RETRY_MS : 60000
      const _sinceFail = failAt ? Date.now() - failAt : 0
      // 熔断 = 「距上次失败不足 TTL」且「距上次失败不足半开间隔」（满了就放一次探活）。
      if (failAt && _sinceFail < _ttlMs && _sinceFail < _retryMs) {
        const knownHint = previous && previous.posture !== 'unknown' && previous.hint
        const stuck = knownHint || '宿主会话检索近期失败（' + Math.round(_sinceFail / 1000) + 's 前），本次直接使用插件内词法扫描以避免重付等待。'
        try {
          return await this.lexicalSessionScanFallback(query, limit, stuck)
        } catch (scanErrorFast) {
          try { recordDiagnosticErrorPre(this._degradeSink, 'session-scan', scanErrorFast) } catch (_) {}
          return Object.assign([], { diagnostic: '· [熔断口径] ' + stuck + '词法扫描失败，无法判断是否有匹配会话。' })
        }
      }
      let received = false
      try {
        // 超时护栏：宿主这条链在本机已实测会失败；即便将来修好，也不允许它无限拖住一次工具调用。
        // 用哨兵区分「超时」与「正常返回空」，避免把超时误当成「未命中」。
        const HOST_SESSION_SEARCH_TIMEOUT_MS = 6000
        const _TIMEOUT = Symbol('session-search-timeout')
        // Keep typed host rejections distinct from the deadline sentinel returned by withTimeout.
        const _hostCall = Promise.resolve(sq.searchSessions({ query: String(query || ''), limit: Math.min(limit, 10) }))
          .then(page => ({ page }), error => ({ error }))
        // ⚠️ 本方法体被 tests/smoke/smoke-test-session-search-fallback.mjs 用 new Function 抽出单独求值，
        //   那里没有 this.withTimeout ⇒ 缺这个方法时直连（对产线无影响：engine 上恒有 withTimeout）。
        const pageOrTimeout = typeof this.withTimeout === 'function'
          ? await this.withTimeout(_hostCall, HOST_SESSION_SEARCH_TIMEOUT_MS, _TIMEOUT)
          : await _hostCall
        if (pageOrTimeout === _TIMEOUT) throw new Error('host session search timeout after ' + HOST_SESSION_SEARCH_TIMEOUT_MS + 'ms')
        if ('error' in pageOrTimeout) throw pageOrTimeout.error
        const page = pageOrTimeout.page
        // 成功路径：清熔断标记（自愈），使下一次恢复走宿主索引。
        if (sq === this._sessionQuery) {
          this._sessionQueryFailAt = 0
          this._sessionQueryCooldown = null
        }
        received = true
        // ★#476：成功路径也标姿势（hit / no-hit / index-empty），与失败路径共用同一套词表。
        let _okPosture = 'hit'
        try {
          if (typeof classifySessionSearchResultPre === 'function') _okPosture = classifySessionSearchResultPre(page)
        } catch (_) { _okPosture = 'hit' }
        if (sq === this._sessionQuery) this._lastSessionSearchPosture = _okPosture
        const items = (page && page.items) || []
        const out = []
        for (const it of items) {
          const hdr = it.header || {}
          const when = hdr.createdAt ? dateStrOf(hdr.createdAt) : '?'
          const snippet = it.bestMatch && it.bestMatch.snippet ? String(it.bestMatch.snippet).slice(0, 300) : ''
          out.push('· [' + when + '] ' + (hdr.cwd || hdr.id || '?') + '\n  ' + snippet)
        }
        return out
      } catch (e) {
        // ★R0-1：**只对「宿主调用本身失败」熔断**（received=false），不对「已拿到结果但后处理炸了」熔断
        //   —— 后者再试一次宿主是合理的，不该被前者的问题连坐。
        // ⚠️ 这里**只置熔断标记，不额外写 degrade 台账**：紧随其后的 recordDiagnosticErrorPre 已经记了一条。
        //   本仓有「一次失败 = 一条留痕」的既有断言（smoke-test-issue162：countOf('session-search')===1）；
    //   重复记会让真实失败被计成 2 次，也会污染「哪条臂失效」的判据。
        // ★#476 修复（2026-11-02）：**「预期部署态」不是「宿主抛错」**。
        //   缺陷：SESSION_QUERY_SEARCH_DISABLED（有些部署就是关掉会话检索）与真正的索引故障
        //   被折叠成同一条降级记录 ⇒ 台账里全是「部署本来就如此」的噪声，真故障被淹掉；
        //   诊断文案也一律「具体成因未确定」，用户无从判断是自己关了还是引擎坏了。
        //   修法：分类交给 classifySessionSearchErrorPre（disabled / index-error / unknown），
        //   记账与否交给 shouldRecordSessionSearchPre（预期姿态不记，非预期才记），文案用 c.hint。
        let _ssClass = { posture: 'unknown', hint: '', code: '' }
        try {
          _ssClass = (typeof classifySessionSearchErrorPre === 'function')
            ? classifySessionSearchErrorPre(e)
            : { posture: 'unknown', hint: '', code: '' }
        } catch (_) { _ssClass = { posture: 'unknown', hint: '', code: '' } }
        const _ssPosture = String((_ssClass && _ssClass.posture) || 'unknown')
        let _ssRecord = true
        try {
          _ssRecord = (typeof shouldRecordSessionSearchPre === 'function')
            ? shouldRecordSessionSearchPre(_ssPosture) !== false
            : true
        } catch (_) { _ssRecord = true }
        if (_ssRecord) {
          try { recordDiagnosticErrorPre(this._degradeSink, 'session-search', e) } catch (_) {}
        }
        const _ssHint = String((_ssClass && _ssClass.hint) || '')
        if (sq === this._sessionQuery) {
          this._lastSessionSearchPosture = _ssPosture
          if (!received) {
            this._sessionQueryFailAt = Date.now()
            this._sessionQueryCooldown = { provider: sq, posture: _ssPosture, hint: _ssHint }
          }
        }
        const explanation = _ssHint || (received
          ? '会话检索结果处理失败，已尝试插件内词法扫描；具体成因未确定。'
          : '宿主会话检索抛错（已熔断 ' + Math.round(_ttlMs / 60000) + ' 分钟，期间直接走插件内词法扫描）；具体成因未确定。')
        try { return await this.lexicalSessionScanFallback(query, limit, explanation) } catch (scanError) {
          try { recordDiagnosticErrorPre(this._degradeSink, 'session-scan', scanError) } catch (_) {}
          return Object.assign([], { diagnostic: '· [兜底口径] ' + explanation + '词法扫描失败，无法判断是否有匹配会话。' })
        }
      }
    }
  }

/**
 * sessions 检索的**插件内词法兜底**（宿主 sessionQuery 不可用时自救）。
 * ★同步契约：本函数必须保持同步返回数组（绝不 async 化）；薄壳 lexicalSessionScanFallback 亦同步返回。
 * 调用契约：lexicalSessionScanFallbackPre.call(engine, query, limit, explanation)。
 */
export function lexicalSessionScanFallbackPre(query, limit = 8, explanation = '本次使用插件内词法扫描。') {
    const out = []
    const SCAN_CAP = 80
    const RAW_SKIP_BYTES = 16 * 1024 * 1024
    const DECODE_MAX_FRAMES = 160
    const DECODE_MAX_BYTES = 4 * 1024 * 1024
    // 可选 I/O 依赖注入（仅供测试故障注入与预算计数夹具使用；生产 engine 无 _lexicalScanIo 时 100% 走下方模块级默认实现）。
    const _lexIo = (this && typeof this === 'object' && this._lexicalScanIo) || null
    const _readdirSync = (_lexIo && _lexIo.readdirSync) || readdirSync
    const _readFileSync = (_lexIo && _lexIo.readFileSync) || readFileSync
    const _statSync = (_lexIo && _lexIo.statSync) || statSync
    const _zstdDec = _lexIo && ('zstdDec' in _lexIo) ? _lexIo.zstdDec : zstdDec
    const _decodeHead = (_lexIo && _lexIo.decodeZstdFramesHead) || decodeZstdFramesHead
    const _dshHome = (_lexIo && _lexIo.dshHome) || dshHome
    const _dateStrOf = (_lexIo && _lexIo.dateStrOf) || dateStrOf
    // ★#331（2026-10-12）：**不再用固定候选表**。旧表只列 v3/无版本，宿主迁到 `session.v4.*` 后
    //   一个候选都选不中 ⇒ attempted 恒 0、`scope=sessions` 静默失效（与 #173 同缺陷类，但 #173 只改了别的文件）。
    //   现改为「目录列举 + 结构识别」，判据与 resolveSessionFile(:4668) / session-log 解码同源。
    let attempted = 0, scanned = 0, oversized = 0, unreadable = 0, headLimited = 0
    let firstFailure
    const finish = (summary) => {
      if (unreadable) {
        try { recordDiagnosticErrorPre(this._degradeSink, 'session-scan', firstFailure) } catch (_) {}
      }
      const diagnostic = '· [兜底口径] ' + explanation + summary
        + '按修改时间从新到旧，最多尝试 ' + SCAN_CAP + ' 个会话；本次尝试 ' + attempted
        + ' 个，读到非空头部 ' + scanned + ' 个，超大跳过 ' + oversized + ' 个，目录/文件读取或头部解码失败 '
        + unreadable + ' 次，头部受预算限制 ' + headLimited + ' 个。每文件仅头部最多 ' + DECODE_MAX_FRAMES + ' 帧 / '
        + (DECODE_MAX_BYTES / (1024 * 1024)) + 'MiB，原始文件超过 '
        + (RAW_SKIP_BYTES / (1024 * 1024)) + 'MiB 跳过；仅识别 session[.-]*.jsonl[.zstd]（结构识别，兼容 vN 命名）'
        + '；受预算及结果上限限制，非全量。'
      // Empty hits remain empty. Callers can still show this request's diagnostic.
      out.diagnostic = diagnostic
      if (out.length) out.push(diagnostic)
      return out
    }
    const failed = (e) => { unreadable++; if (firstFailure === undefined) firstFailure = e }
    try {
      if (!_zstdDec) return finish('当前运行时缺少 zstd 解码能力，未扫描。')
      const q = String(query || '').toLowerCase().trim()
      const terms = q.split(/[\s,，、;；。:：]+/).filter((t) => t.length >= 2).slice(0, 8)
      if (!terms.length) return finish('查询没有可扫描的词，未扫描。')
      const root = path.join(_dshHome(), 'sessions')
      let wsList = []
      try { wsList = _readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()) } catch (e) {
        if (e && e.code === 'ENOENT') return finish('本地会话目录不存在，未扫描。')
        failed(e); return finish('本地会话目录读取失败，无法判断是否有匹配会话。')
      }
      const files = []
      for (const ws of wsList) {
        const wsPath = path.join(root, ws.name)
        let sids = []
        try { sids = _readdirSync(wsPath, { withFileTypes: true }).filter((d) => d.isDirectory()) } catch (e) { failed(e); continue }
        for (const sid of sids) {
          const dir = path.join(wsPath, sid.name)
          let selected = null
          // ★#331：结构识别代替固定候选表 —— 认 session[.-]*.jsonl[.zstd]，兼容任意 vN 与未来命名。
          //   正则取**可选中段**形态（session(?:[.-].*)?），不可用 session[.-].*：
          //   后者对**旧名 session.jsonl.zstd 不匹配**（实测 false）⇒ 会回归「旧宿主会话选不中」。
          let dirNames = []
          try { dirNames = _readdirSync(dir) } catch (e) {
            if (!e || e.code !== 'ENOENT') failed(e)
            dirNames = []
          }
          const shaped = dirNames.filter((n) => /^session(?:[.-].*)?\.jsonl(\.zstd)?$/i.test(n) && !/backup|corrupt/i.test(n))
          // 结构性识别一个都没命中（含目录读不到）⇒ 回退固定候选表，行为与历史一致。
          const nameList = shaped.length ? shaped : ['session.v3.jsonl.zstd', 'session.jsonl.zstd']
          for (const name of nameList) {
            const file = path.join(dir, name)
            let st
            try { st = _statSync(file) } catch (e) {
              if (!e || e.code !== 'ENOENT') failed(e)
              continue
            }
            if (!st.isFile()) continue
            // ★选择策略（沿用并显式化原契约，勿退化为「目录枚举顺序」）：
            //   ① mtime 新者优先；② mtime 相同 ⇒ 版本号高者胜（v3 > v2 > 旧名），
            //   即「迁移可能留下不再更新的旧名文件」这一实盘情形。
            const ver = Number((/session\.v(\d+)\./i.exec(name) || [])[1] || 0)
            if (!selected || st.mtimeMs > selected.mt || (st.mtimeMs === selected.mt && ver > selected.ver)) {
              selected = { file, mt: st.mtimeMs, size: st.size, ver }
            }
          }
          if (selected) files.push(selected)
        }
      }
      files.sort((a, b) => b.mt - a.mt)
      const hits = []
      for (const f of files) {
        if (attempted >= SCAN_CAP || hits.length >= Math.max(limit, 8) * 3) break
        attempted++
        if (f.size > RAW_SKIP_BYTES) { oversized++; continue }
        let text = ''
        try {
          const buf = _readFileSync(f.file)
          if (buf.length > RAW_SKIP_BYTES) { oversized++; continue }
          const observation = {}
          text = _decodeHead(buf, DECODE_MAX_FRAMES, DECODE_MAX_BYTES, observation)
          if (observation.limited) headLimited++
          if (observation.failedFrames) failed(undefined)
          if (!text) continue
        } catch (e) { failed(e); continue }
        scanned++
        let hdr = null
        const lines = []
        for (const ln of text.split('\n')) {
          if (!ln || ln.length > 20000) continue
          if (hdr === null && ln.charCodeAt(0) === 0x7b) {
            try {
              const j = JSON.parse(ln)
              if (j && j.type === 'session') hdr = j
            } catch (e) { /* 非头行,忽略 */ }
          }
          // ★#476 修复（2026-11-02）：**词法兜底只扫「对话可见内容」，不扫思考帧**。
          //   缺陷：reasoning / thinking 帧是模型的内部推理，用户从没「说过」这些话；
          //   把它们算进命中 ⇒ 搜一个词会命中一堆「模型想到过但没回答」的会话，
          //   而且 snippet 会把内部推理原样展示给用户（既误导又泄露）。
          //   判据：帧类型取自 JSON 的 type/role（两者都认，宿主两代写法都出现过）。
          if (ln.charCodeAt(0) === 0x7b) {
            let _fr = null
            try { _fr = JSON.parse(ln) } catch (_) { _fr = null }
            if (_fr && typeof _fr === 'object') {
              const _ft = String(_fr.type || _fr.role || '').toLowerCase()
              if (_ft === 'reasoning' || _ft === 'thinking' || _ft === 'reasoning_content') continue
            }
          }
          lines.push(ln)
        }
        // 计分：逐词统计命中行数；记录首个命中行作 snippet 源
        let score = 0
        let snippetSrc = ''
        for (const t of terms) {
          for (const ln of lines) {
            const low = ln.toLowerCase()
            if (low.indexOf(t) < 0) continue
            score += 1
            if (!snippetSrc) snippetSrc = ln
            break
          }
        }
        if (!score || !snippetSrc) continue
        // snippet：命中词位置 ±140 字符窗口，轻量去 JSON 转义
        const lowSrc = snippetSrc.toLowerCase()
        let at = -1
        for (const t of terms) { const p = lowSrc.indexOf(t); if (p >= 0 && (at < 0 || p < at)) at = p }
        const from = Math.max(0, at - 60)
        let snip = snippetSrc.slice(from, Math.min(snippetSrc.length, from + 260))
          .replace(/\\n/g, ' ').replace(/\\"/g, '"').replace(/\s+/g, ' ').trim()
        hits.push({ mt: f.mt, hdr, snippet: snip, score })
      }
      hits.sort((a, b) => (b.score - a.score) || (b.mt - a.mt))
      for (const h of hits.slice(0, Math.min(limit, 10))) {
        const when = h.hdr && h.hdr.createdAt ? _dateStrOf(h.hdr.createdAt) : '?'
        out.push('· [' + when + '] ' + ((h.hdr && (h.hdr.cwd || h.hdr.id)) || '?') + '\n  ' + h.snippet)
      }
      return finish(out.length ? '以下为扫描命中。'
        : (unreadable && !scanned ? '未读到可检索头部，无法判断是否有匹配会话。'
          : '扫描范围内未命中；不能据此判断全部历史会话无匹配。'))
    } catch (e) {
      failed(e)
      return finish('词法扫描未完成，无法判断是否有匹配会话。')
    }
  }
