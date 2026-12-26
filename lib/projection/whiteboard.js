/**
 * lib/projection/whiteboard.js —— 白板看板/矩阵投影共享模块（P2a 第二批外置）。
 *
 * 归属：V2 / graph 档共享渲染读取能力（非 legacy），由 lib/index.js 静态 import 并以薄壳方法接回。
 * 契约：kanbanBoardDataPre.call(engine, sessionId, opts)（内部 this 为引擎实例，与原方法体逐字一致）。
 * 依赖：只 import node:fs/promises、node:path 与底层 lib/wb-sidecar.js，绝不 import lib/index.js。
 */
import { readdir } from 'node:fs/promises'
import path from 'node:path'
import {
  buildKanbanPre, buildSectionCardsPre, dedupeCardsPre, buildKanbanMatrixPre,
  buildStatCardsPre, foldCardsPre, buildMemberListPre, filterCardsPre,
} from '../wb-sidecar.js'

export async function kanbanBoardDataPre(sessionId, opts = {}) {
    if (!this.configLoaded) { try { await this.loadConfig() } catch (e) {} }
    const _bm = String((this.config || {}).boardMode || '').trim().toLowerCase()
    if (!(_bm === 'graph')) {
      // ★v4（2026-10-24）：**event 档必须回专属 reason**，不能复用 legacy-mode。
      //   原因：前端按 reason 分支显示提示（`legacy-mode` → 「白板未启用」），若 event 档也回
      //   legacy-mode，用户在事件视图下会看到「白板未启用」——**这是假承诺的反面：功能选了却像没开**。
      //   判据：reason 是前端文案的唯一输入 ⇒ 每个档位必须能区分。
      return { enabled: false, reason: _bm === 'event' ? 'event-mode' : 'legacy-mode', boardMode: _bm || 'legacy' }
    }
    try {
      let p, wsBound = true
      if (sessionId) {
        p = await this.resolvePathsForSession(sessionId)
        wsBound = p.wsBound !== false
      } else {
        // ★2026-09-24 修:旧实现在无 sessionId 时回落到 this.state.handoffDir/planPath ——
        //   那是「插件最近一次写入的工作区」这一**全局可变状态**,与当前会话毫无关系。
        //   用户实测症状:切来切去都是别的工作区的白板。无会话身份即无法判定工作区,
        //   故**不读任何工作区磁盘**,只用空文档集走完整构建:
        //   形状照常完整(实测空输入仍有 5 泳道 / 6 列),wsBound:false 如实告知前端未绑定。
        //   绝不冒充、也绝不返回空壳(空壳会让看板整块消失,是本条修复第一版踩过的坑)。
        const emptyCards = buildSectionCardsPre('', [])
        const emptyKb = buildKanbanPre({ versions: [] }, { now: new Date().toISOString(), cards: emptyCards, perLaneCap: 0 })
        const emptyMatrix = buildKanbanMatrixPre(emptyCards, { now: new Date().toISOString() })
        return Object.assign({ enabled: true, wsBound: false, reason: 'no-session', ws: '', boardMode: 'graph', cardSource: 'section', matrix: emptyMatrix }, emptyKb)
      }
      if (!wsBound) {
        const emptyCards = buildSectionCardsPre('', [])
        const emptyKb = buildKanbanPre({ versions: [] }, { now: new Date().toISOString(), cards: emptyCards, perLaneCap: 0 })
        const emptyMatrix = buildKanbanMatrixPre(emptyCards, { now: new Date().toISOString() })
        return Object.assign({ enabled: true, wsBound: false, reason: 'unbound-ws', ws: '', boardMode: 'graph', cardSource: 'section', matrix: emptyMatrix }, emptyKb)
      }
      const projectDir = p.projectDir || path.dirname(p.handoffDir)
      // v2(2026-09-16): 数据源改为**小节级卡片** —— 按 §2 锚点契约「每个 ## 小节一张卡」切分。
      // v1 用文件级条目 ⇒ 一篇账本压成一根卡(实测 92 文件仅 92 条, 且 sectionOfPre 无 break
      // 导致整篇归一到最后一个 ## 标题, 三条泳道恒空)。改为小节级后实测 92 → 417 条,
      // 目标/进行中/失败与弯路/进度 四条泳道全部有内容。
      // ★v3.1.2 性能：看板默认不含 archive（用户拍板 C）——归档只做历史留档，不进看板投影。
      // ★R11c（44 卷用户原话「5 个泳道没啥毛病 · 修好或者删掉、换泳道」+ 66 卷 #3）：
      //   归档泳道**修好**但**默认不读盘**（守 lib/index.js 原注释载明的「用户拍板 C：归档默认不进看板投影」性能约束）。
      //   前端「展开更早 N 篇」显式传 includeArchive=true 时才读 archive/ ⇒ 默认路径读盘量与耗时**逐字节不变**。
      const wantArchive = (opts && opts.includeArchive === true) || String((this.config || {}).boardArchive || '') === 'on'
      const docs = await this._collectWhiteboardDocsPre(projectDir, { includeArchive: wantArchive })
      const cards = buildSectionCardsPre(this.wbWsKeyPre(projectDir), docs)
      // ★R11b（看板层去重 · 43 卷环 3 + 66 卷裁定）：同 section 的多张小节卡归并成一张，
      //   标题带「共 N 条」；原始 cards **原样保留**供 kanbanCardBody 按 id 取全文（不受归并影响）。
      const boardCards = dedupeCardsPre(cards)
      const index = await this._loadSidecarIndexPre(projectDir)
      const kb = buildKanbanPre(index, { now: new Date().toISOString(), cards: boardCards, perLaneCap: Number(opts.perLaneCap) || 0 })
      // 归并审计量（可复算）：原始卡数 / 归并后组数 / 是否发生归并。
      //   放在 stats 内（不改 buildKanbanPre 签名，也不动下方被守卫锁定的载荷字面量）。
      if (kb && kb.stats) {
        kb.stats.cardsRaw = cards.length
        kb.stats.cardsMerged = boardCards.length
        kb.stats.deduped = boardCards.length < cards.length
        // ★R11c-4：归档可展开量（供前端渲染「展开更早 N 篇」）。
        //   真值 = 本次是否已读归档 + 归档篇数（读盘时取 docs 里的 archive 篇数；未读盘则为 0 + known 标记）。
        const archDocs = docs.filter((d) => String(d.kind || '') === 'archive').length
        kb.stats.archived = { included: wantArchive, count: archDocs }
        // ★R12（48 卷 L78–L89 四张统计卡）：数值纯函数自 wb-sidecar，宿主只补「归档篇数」。
        //   ★守拍板 C：archiveCount 走 **readdir 计数**（不读内容）⇒ 默认路径读盘内容量逐字节不变。
        let archTotal = 0
        try {
          archTotal = (await readdir(path.join(projectDir, 'handoff', 'archive'))).filter((x) => /\.md$/.test(x)).length
        } catch (e) { archTotal = 0 }
        const stat4 = buildStatCardsPre(boardCards, { now: (opts && opts.now) || Date.now(), archiveCount: archTotal })
        kb.stats.cards4 = stat4.cards
        // ★R13（44 卷 L13 用户原话「只展示前多少个，后面的折叠，点击后就显示」+ 46 卷 L124 折叠条）：
        //   首屏默认 7 天；`foldDays=0` ⇒ 全量（等价「点击后显示」）；stats.fold 供前端渲染折叠条。
        const foldDaysWant = Number(opts && opts.foldDays)
        const foldRes = foldCardsPre(boardCards, {
          now: (opts && opts.now) || Date.now(),
          foldDays: (opts && opts.foldDays !== undefined && Number.isFinite(foldDaysWant)) ? foldDaysWant : undefined,
        })
        kb.stats.fold = { foldDays: foldRes.foldDays, days: foldRes.folded.days, count: foldRes.folded.count, hasMore: foldRes.hasMore }
        // ★R14（70 卷 L95「全部成员」；44 卷 L65「全部成员」筛选下拉；48 卷 L69 胶囊；fe02 屏②）：
        //   14a 成员聚合（个人版无 member 字段 ⇒ members=[] 且 hasActorData=false）；
        //   14b 筛选联动（actor 为空 ⇒ 不筛选）；members + filter 与泳道正交（只读成员维度）。
        const actorWant = typeof opts.actor === 'string' ? opts.actor.trim() : ''
        const memberRes = buildMemberListPre(boardCards, { limit: 200 })
        const filterRes = filterCardsPre(boardCards, { actor: actorWant })
        kb.stats.members = { total: memberRes.total, assigned: memberRes.assigned, unassigned: memberRes.unassigned, hasActorData: memberRes.hasActorData, filtered: filterRes.matched, dropped: filterRes.dropped, actor: filterRes.actor }
        kb.memberList = memberRes.members
      }
      // 2026-09-16「双承载面」批: 同一份小节卡**同时**给出两种形态 ——
      //   列表视图(buildKanbanPre 的 lanes) 供窄容器(侧边面板 440px);
      //   矩阵视图(buildKanbanMatrixPre 的 rows×columns) 供宽容器(conversation.view 整页)。
      // 一个路由喂两种形态, 前端按容器宽度选用, 避免为选形态再打一次请求。
      const matrix = buildKanbanMatrixPre(boardCards, { now: new Date().toISOString() })
      return Object.assign({ enabled: true, wsBound: true, ws: p.ws || '', boardMode: 'graph', cardSource: 'section', matrix }, kb)
    } catch (e) {
      return { enabled: false, reason: 'error', error: String(e && e.message ? e.message : e) }
    }
  }
