/**
 * P2a legacy-compat/consolidation.js —— 旧日志沉淀 prompt 与 [PROJECT]/[USER] marker 解析（consolidateMemory 旧回退分支专用）。
 *
 * 严禁 import 回 lib/index.js；truncateTail 通过 deps 注入（与 index.js 截断口径一致）。
 */
import path from 'node:path'

export function parseLegacyConsolidationPre(text) {
    if (text.includes('(无)')) return { reason: 'none-marker' }
    const projectPts = []
    const userPts = []
    let section = ''
    for (const raw of text.split('\n')) {
      const l = raw.trim()
      if (!l) continue
      if (l === '[PROJECT]') { section = 'project'; continue }
      if (l === '[USER]') { section = 'user'; continue }
      if (l.startsWith('- ') && section) {
        const pt = l.slice(2).trim()
        if (pt) { if (section === 'project') projectPts.push(pt); else userPts.push(pt) }
      }
    }
    return { projectPts, userPts }
  }

export function create(deps = {}) {
  const { truncateTail } = deps || {}
  if (typeof truncateTail !== 'function') throw new Error('legacy-compat/consolidation: 缺少注入的 truncateTail 函数')

  async function legacyConsolidationPromptPre(p, days) {
      const logs = await this.listDailyLogs(p.projectDir, 60)
      const recent = []
      for (const log of logs) {
        if (recent.length >= days) break
        const text = await this.readTextSafe(path.join(p.projectDir, log.name))
        if (text && text.trim()) recent.push({ date: log.date, text: truncateTail(text, 2500) })
      }
      if (!recent.length) return { message: 'memory_consolidate: 最近 ' + days + ' 天没有日志,没有可提炼的内容。' }
      const prompt = [
        '你是用户的长期记忆管家。请阅读下面的工作日志,发散提炼出值得长期记住的内容,把记忆固化成条目。',
        '规则:',
        '- 只提炼有跨会话长期价值的:技术决策、架构约定、关键路径、用户偏好/习惯、踩过的坑及其规则',
        '- 不记临时信息(某次具体修 bug 的过程省略,但其背后的规则/约定值得记)',
        '- 语体: 条目用第三人称客观陈述, 只落可复用结论; 禁止第一人称思维叙述与思考腔',
        '- 项目专属 → [PROJECT];跨项目通用的用户硬性规则/偏好 → [USER]',
        '- 每条一句话,简短明确;已经在下方"已有记忆"里出现的不要重复',
        '输出格式(严格遵守):',
        '[PROJECT]',
        '- 要点1',
        '- 要点2',
        '[USER]',
        '- 规则1',
        '若没有任何值得长期记录的内容,只输出一行:(无)',
        '',
        '最近 ' + days + ' 天日志:',
        recent.map((r) => '### ' + r.date + '\n' + r.text).join('\n\n'),
        '',
        '已有项目笔记(尾部):',
        truncateTail(this.state.notesText || '', 1200) || '(空)',
        '',
        '已有用户级记忆(尾部):',
        truncateTail(this.state.userText || '', 1200) || '(空)',
      ].join('\n')
      return { prompt }
    }

  return Object.freeze({ legacyConsolidationPromptPre, parseLegacyConsolidationPre })
}
