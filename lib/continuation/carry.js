/**
 * lib/continuation/carry.js —— 接续材料构造共享模块（P2a 第二批外置）。
 *
 * 归属：接续（continuation）与一键/自动接续共享的材料构造能力（非 legacy），由 lib/index.js 静态 import 并以薄壳接回。
 * 契约：buildPrevSessionPackPre.call(engine, preferSid, deps) —— 内部 this 为引擎实例，方法体与原 index.js 逐字一致。
 *   deps 由入口薄壳传入 index.js 中已有的纯函数/解码辅助（foldSessionLogEvents、slimTranscriptPre、
 *   prevSessionSidAnchorPre、prevSessionL0Pre、renderAttachmentLinesPre、zstdDecodeAllFrames、diag），避免把导出函数
 *   重复搬移或反向 import index.js 造成循环依赖。
 * 依赖：只 import node 内置模块、continuation-state.js、degenerate-text.js（均已核实不 import index.js）。
 */
import * as nodeZlib from 'node:zlib'
import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { stateError } from '../continuation-state.js'
import { collapseRepetitionPre } from '../degenerate-text.js'
import { resolveDshHomePre } from '../dsh-home.js'

const zstdDec = typeof nodeZlib.zstdDecompressSync === 'function' ? nodeZlib.zstdDecompressSync : null
const dshHome = () => resolveDshHomePre()

export async function buildPrevSessionPackPre(preferSid, deps = {}) {
    const {
      foldSessionLogEvents, slimTranscriptPre, prevSessionSidAnchorPre, prevSessionL0Pre,
      renderAttachmentLinesPre, zstdDecodeAllFrames,
    } = deps
    const diag = typeof deps.diag === 'function' ? deps.diag : () => {}
    try {
      // 2026-09-10 实机取证:此前只认 this._lastAgent(最近活跃的 agent),而自动接续的旧会话是
      // armed.sessionId —— 二者可以不是同一个会话(14:54:30 实测:armed=de10b34f,却把
      // 1f621132 的转写与 provider/model/effort 当成接续材料,新会话还会被 selectModel 套错模型)。
      // 现在改为:显式传入的旧会话优先;只有它取不到持久化文件时才退回 _lastAgent。
      const agent = this._lastAgent
      const lastSid = agent && agent.session && agent.session.id ? String(agent.session.id) : ''
      const want = String(preferSid || '')
      const cands = []
      if (want) cands.push(want)
      if (lastSid && lastSid !== want) cands.push(lastSid)
      if (!cands.length) return null
      const sessionsDir = path.join(dshHome(), 'sessions')
      const wsDirs = await readdir(sessionsDir).catch(() => [])
      let sid = cands[0]
      let file = null
      for (const cand of cands) {
        // ★2026-09-30 修「A区点击接续,新会话建到B区」(漂移通道②):显式传入了源会话(want)时**只找它的文件**
        //   —— 找不到就诚实降级为 {sessionId: want}(无文件形态,工作区仍可走 registry/持久化头反查),
        //   绝不静默改用 lastSid(最近活跃会话)的转写包顶替:旧实现会把 cwd/模型/转写整体换成别的会话,
        //   且 pack.cwd 存在 ⇒ wsFallback 警告都不触发,新会话静默落进别的工作区(多窗口时=「A 区点接续,
        //   新会话在 B 区」的直接来源)。lastSid 回退仅保留给「未传 want」的旧客户端形态。
        if (want && cand !== want) break
        for (const w of wsDirs) {
          const resolved = await this.resolveSessionFile(path.join(sessionsDir, w, cand))
          if (resolved) { file = resolved; sid = cand; break }
        }
        if (file) break
      }
      if (!file) {
        if (want) diag('buildPrevSessionPack: 显式源会话 ' + want + ' 无持久化文件,拒绝用最近活跃会话 ' + (lastSid || '-') + ' 顶替(防工作区漂移),按无文件形态降级')
        return { sessionId: sid }
      }
      const buf = await readFile(file)
      let text
      if (file.endsWith('.zstd')) {
        if (!zstdDec) return { sessionId: sid }
        // 会话日志是逐事件追加的多帧 zstd，zstdDecompressSync 在部分运行时(Node 24.22+)会解完所有拼接帧——统一按帧扫描逐帧解压
        text = zstdDecodeAllFrames(buf)
      } else {
        text = buf.toString('utf8')
      }
      const lines = text.split('\n').filter((l) => l.trim())
      // 修B(2026-09-08):模型/思考档位取自 request/header 的 data.header.config(官方投影同源),request/context 仅回退。
      const folded = foldSessionLogEvents(lines)
      const preset = folded.preset
      const cwd = folded.cwd
      const provider = folded.provider
      const model = folded.model
      const reasoningEffort = folded.reasoningEffort
      const msgs = folded.msgs
      // ★2026-09-28 修「工作目录不正确」(用户报障;2.2.1 起即错,此前无人动过):包落盘目录此前按
      //   **插件当前工作区**(resolvePaths(undefined) → state.ws/process.cwd())解析,而非源会话的工作区。
      //   实证(2026-09-28 真机):aik 会话 f49ace38(cwd=C:\Users\JH Z\.dsh\aik_auto_memory_use)的转写包
      //   被写进 --D--dsh-auto-memory-- 桶 —— 包内「工作区:」一行与落盘桶自相矛盾。改为按**包内会话 id**
      //   解析(resolvePathsForSession:活 agent→header.cwd;冷会话→registry/持久化头反查;全失→全局回退)。
      const p = await this.resolvePathsForSession(sid)
      const NL = String.fromCharCode(10)
      // ★L3.6(2026-09-17): 稳定锚点 + L0 摘要行(让旧会话转写**可被检索到**, 见 prevSessionSidAnchorPre 注释)
      const PER_MSG = 2000
      const sidAnchor = prevSessionSidAnchorPre(sid, () => createHash('sha256'))
      const l0Line = prevSessionL0Pre(msgs, sid, { cap: 120 }) || '(无可摘要内容)'
      const slim = slimTranscriptPre(msgs, {
        perMsgChars: PER_MSG,
        totalChars: 60000,
        // L3.5 的附件内联行保留在**消息附近**(位置语义: 这张图是在说什么的时候投的)
        decorate: (m) => {
          if (!Array.isArray(m.attachments) || !m.attachments.length) return ''
          const inl = renderAttachmentLinesPre(m.attachments)
          return inl.length ? NL + inl.map((x) => '  - ' + x).join(NL) : ''
        },
      })
      // ★#291（2026-10-08）：转写包文件名必须同时携带「**完整来源身份**」与「**接续序号**」，且写入**拒绝覆盖**。
      //   旧实现 = 'prev-session-' + `sid.slice(0,8)` + '-' + 秒级 HHMMSS + '.md'：只用了 8 字符的**截断**身份
      //   加秒级时间戳 ⇒ 同工作区、同秒、前 8 字符相同的两个来源落到**同一路径**，后写**直接覆盖**前一份；
      //   而先返回的 `transcriptPath`/`carryText` 仍指向该路径 ⇒ 新会话按第 3 层读到时读到的是**别的来源**的任务。
      //   三项收口：
      //   ① 身份用 `sha256(sid)` 前 16 位 hex —— 64 bit。生日界：需约 2^32 个会话才有可观碰撞概率
      //      （实际单机会话数离该量级差若干个数量级），且文件名不再暴露原始会话 id；
      //      ⚠️ 取 16 位是**下限有余量**的选择：即使退一步只看 8 位（32 bit）也比旧 `slice(0,8)` 的
      //      「同前缀即同身份」严格得多 —— 后者在真实场景里已被实测撞上。
      //   ② 并入 `contSeq`：同一来源**多次生成**也各自可区分（旧实现同来源同秒会自撞）。
      //   ③ stamp 带**日期 + 毫秒**：跨日期同一时分秒不再撞（旧实现只有秒级时分秒）。
      //   命名仍匹配既有 lister 正则 `/^prev-session-[\w-]+\.md$/`（:4266）—— 三段均为 [\w-] 字符集。
      const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '')
      // 接续序号 v2(2026-09-13):先持久预留序号、再写包；写包失败保留高水位，允许空洞但不复用
      // （★2026-10-05 批次 W/PR#210：「不跳号」翻转为「允许空洞、永不回收」，用户裁定）。
      // 序号属于这次接续(新会话标题「接续 #N」用),分配即持久化,重启/换工作区都不重号。
      // 预留失败（写盘拒绝等）直接上抛（statePersistence），绝不发出未落盘的号。
      // ★#291：**分配必须先于 outPath 计算** —— 文件名要并入 contSeq；旧实现把 outPath 算在分配之前，
      //   所以旧文件名里根本不含序号（同来源多次生成无法区分）。
      let contSeq = 0
      contSeq = await this.allocContSeq(p.ws)
      const sidHash = createHash('sha256').update(String(sid)).digest('hex').slice(0, 16)
      const outPath = path.join(p.handoffDir, 'prev-session-' + sidHash + '-' + stamp + '-s' + contSeq + '.md')
      const body = [
        '# 旧会话完整转写(' + sid + ')', '',
        '<!-- ' + sidAnchor + ' -->',
        '- 旧会话 ID: ' + sid,
        '- 工作区: ' + (cwd || p.ws || '(未知)'),
        '- 模型: ' + (model || '(未记录)') + (provider ? ' @ ' + provider : ''),
        '- agentPreset: ' + (preset || '(默认)'),
        '- 消息数: ' + msgs.length + '(已瘦身: 仅用户输入与助手最终输出;单条截断 ' + PER_MSG + ' 字符,总长上限 60000)',
        '- **L0**: ' + l0Line,
        '- 原始持久化: ' + file + '(zstd 压缩帧,AI 的 read 工具读不了;本文件是插件解压后的可读转写)', '',
      ]
      // ★L3.5(2026-09-17): 附件清单 —— 把被丢弃的 attachment 字段还原成"去哪儿找"的路径。
      // 旧行为: 附件在 foldSessionLogEvents 里就不进 msgs ⇒ 接续会话完全不知道有这些材料。
      const allAtts = []
      for (const m of msgs) { if (Array.isArray(m.attachments)) for (const a of m.attachments) allAtts.push(a) }
      if (allAtts.length) {
        const attLines = renderAttachmentLinesPre(allAtts)
        body.push('## 附件清单(' + allAtts.length + ' 项,按出现顺序;同一 blob 只列一次)', '')
        for (const ln of attLines) body.push('- ' + ln)
        body.push('', '> 图片是内容寻址 blob,直接 read 上述路径即可看到原图;文件对象同理。', '')
      }
      // ★L3.6(2026-09-17): 正文改用**瘦身**结果 —— 只留用户输入与助手最终输出,
      //   工具调用/结果压成一行计数(实测工具事件是正文的 3 倍以上, 全量转写既费盘又淹没检索)。
      //   附件行仍按消息内联(见 renderAttachmentLinesPre), 位置语义不变。
      body.push(slim.body)
      if (slim.toolCalls || slim.toolResults) {
        body.push('', '> 本次转写已瘦身: 省略了 ' + slim.toolCalls + ' 次工具调用与 ' + slim.toolResults +
          ' 条工具结果(共约 ' + slim.droppedChars + ' 字符)。完整原始事件见上方"原始持久化"所指的会话日志文件。')
      }
      if (slim.trimmed) body.push('', '(更早内容已截断——优先用 memory_recall(scope=\'memory\', query=\'关键词\') 检索事件/记忆要点;确需未记录的精确原话时,再用 memory_recall(scope=\'sessions\', query=\'关键词\') 或 match=\'quote\' 查当前工作区原话,也可直接 read 本文件)')
      try {
        // P2 ALS 修复后 refresh 真正跑起来,与 handoff 写包并发创建同一 handoffDir;
        // Windows 上并发 mkdir(recursive) 有 EEXIST 竞态(nodejs/node#31453 类)——目录已存在即达成目标,
        // 仅吞 EEXIST;其余错误(含 S3 的文件占位堵路)照旧上抛，持久序号预留不回退（允许空洞、永不回收）。
        await mkdir(p.handoffDir, { recursive: true }).catch((eM) => { if (!eM || eM.code !== 'EEXIST') throw eM })
        // ★#291：`wx` = 目标已存在即**拒绝而非覆盖**（旧实现是普通写 ⇒ 静默覆盖）。
        //   正常情况下 contSeq 单调递增、不会被复用 ⇒ 这里永不触发；它是**防御性兜底**，
        //   确保任何未来的命名退化都表现为「明确失败」而不是「悄悄覆盖别人的转写」。
        await writeFile(outPath, body.join(NL), { encoding: 'utf8', flag: 'wx' })
      } catch (eW) {
        // ★#291：`wx` 拒绝（EEXIST）**不得静默** —— 先明确留痕再上抛（外层 catch 会吞非 statePersistence 错）。
        if (eW && eW.code === 'EEXIST') diag('prev-session pack refused: target exists (wx) -> ' + outPath)
        // 包落盘失败仍保留已预留序号；兼容 rollback 入口不再降低高水位（★批次 W 用户裁定）。
        if (contSeq) { try { this.rollbackContSeq(p.ws, contSeq) } catch (eR) {} }
        throw eW
      }
      // ★#302（2026-10-08，按契约 docs/internal/DESIGN-20261008-CONTINUE-USER-REQUEST-PRESERVATION.md 施工）：
      //   **超长用户请求原文保全**。缺陷：单条用户消息 > PER_MSG(2000) 时被 slimTranscriptPre 截断，
      //   且第 2 层近期线程用的是同一份**已截断**的 msgs（`m.text.slice(0,700)`）⇒ 目标位于 2000 之后
      //   的请求在**所有层**都拿不到 ⇒ 新会话拿不到未完成目标与约束，却报告接续成功。
      //   本产物是**按需 read 的逃生通道**：只增不改既有层，路径并入永不截断的导航区。
      //   触发条件：**仅当**存在 role==='user' 且 text.length > PER_MSG 的消息（短请求零影响）。
      const longUserMsgs = msgs.filter((m) => m && m.role === 'user' && String(m.text || '').length > PER_MSG)
      let userReqPath = ''
      if (longUserMsgs.length) {
        // 上限 512 KB：**保留最新的、从旧到新省略**，并在文件头如实标注省略条数与字符数（不沉默截断）。
        // 最新一条无条件保留（最可能承载未完成目标），避免出现空文件。
        const REQ_CAP = 512 * 1024
        const keptMsgs = []
        let keptChars = 0, omittedCount = 0, omittedChars = 0
        for (let i = longUserMsgs.length - 1; i >= 0; i--) {
          const len = String(longUserMsgs[i].text || '').length
          if (keptMsgs.length && keptChars + len > REQ_CAP) {
            omittedCount = i + 1
            for (let j = 0; j <= i; j++) omittedChars += String(longUserMsgs[j].text || '').length
            break
          }
          keptMsgs.unshift(longUserMsgs[i]); keptChars += len
        }
        const reqBody = [
          '# 用户请求原文（不截断）— ' + sid,
          '<!-- ' + sidAnchor + ' -->',
          '- 来源会话: ' + sid,
          '- 接续序号: #' + contSeq,
          '- 记录范围: 最近 ' + keptMsgs.length + ' 条**被截断**的用户消息（单条 >' + PER_MSG + ' 字符），按时间顺序',
          '- 说明: 本文件是**历史消息**原文，可能包含「刷新仪式」等已由宿主投递的条目；请用于核对未完成目标与约束，**不要重做已完成事项**。',
        ]
        if (omittedCount > 0) reqBody.push('- ⚠️ 已省略更早的 ' + omittedCount + ' 条（共 ' + omittedChars + ' 字符）：超出单文件上限 ' + REQ_CAP + ' 字符，按时间从旧到新省略。')
        reqBody.push('')
        for (let i = 0; i < keptMsgs.length; i++) {
          const m = keptMsgs[i]
          const len = String(m.text || '').length
          reqBody.push('## ' + (i + 1) + '. 用户消息（' + len + ' 字符）', '', String(m.text || ''), '')
        }
        // 命名与 #291 转写**同族**（复用同一次已预留的 contSeq、同一份 stamp、同一 sha256 身份）；
        // 但**不用** `prev-session-` 前缀 —— 否则会被 /^prev-session-[\w-]+\.md$/ 当成转写、挤占 8 篇配额。
        userReqPath = path.join(p.handoffDir, 'prev-req-' + sidHash + '-' + stamp + '-s' + contSeq + '.md')
        try {
          await writeFile(userReqPath, reqBody.join(NL), { encoding: 'utf8', flag: 'wx' })
        } catch (eQ) {
          if (eQ && eQ.code === 'EEXIST') diag('user request dump refused: target exists (wx) -> ' + userReqPath)
          // 与转写写失败**同一套 catch 语义**（同一份 rollback + 高水位不回退）。
          if (contSeq) { try { this.rollbackContSeq(p.ws, contSeq) } catch (eR) {} }
          // ★失败必须**中止本次接续**，且必须带 statePersistence 标记才能穿透两处 fail-soft catch
          //   （buildPrevSessionPack 的 `if (e.statePersistence) throw e` 与 buildContinueCarry 的 catch）。
          //   顺序安全性：hostAutoContinue 先 await buildContinueCarry(:5396)、后才 sc.cancel(:5415)。
          //   用既有 stateError() 工厂（lib/continuation-state.js:13），不新建第二套标记。
          throw stateError('user request dump failed: ' + userReqPath + ': ' + ((eQ && eQ.message) || eQ), eQ)
        }
      }
      // ★L3.5: 第2层近期线程也带上附件行(单行), 让"最近投过什么"在层2就可见
      let degCollapsed = 0
      const tail = msgs.slice(-20).map((m) => {
        let displayText = m.text
        if (m.role === 'assistant' && !(Array.isArray(m.attachments) && m.attachments.length)) {
          try {
            const folded = collapseRepetitionPre(displayText)
            if (folded.collapsed) { displayText = folded.text; degCollapsed++ }
          } catch (_) { /* display-only fallback: keep the original bytes */ }
        }
        const base = m.role + ': ' + displayText.slice(0, 700)
        if (!Array.isArray(m.attachments) || !m.attachments.length) return base
        const inl = renderAttachmentLinesPre(m.attachments)
        return inl.length ? base + NL + inl.map((x) => '   ' + x).join(NL) : base
      }).join(NL + '---' + NL)
      const attLines = allAtts.length ? renderAttachmentLinesPre(allAtts) : []
      diag('prev-session pack built: sid=' + sid + ' msgs=' + msgs.length + ' atts=' + allAtts.length + ' model=' + (model || '-') + '@' + (provider || '-') + ' effort=' + (reasoningEffort || '-') + ' contSeq=' + contSeq + ' -> ' + outPath)
      return { sessionId: sid, transcriptPath: outPath, userRequestPath: userReqPath, contSeq, provider, model, reasoningEffort, agentPreset: preset, cwd: cwd || p.ws, tailText: tail, msgCount: msgs.length, degCollapsed, attachmentCount: allAtts.length, attachmentLines: attLines }
    } catch (e) { if (e && e.statePersistence) throw e; diag('buildPrevSessionPack error: ' + (e && e.message)); return null }
  }
