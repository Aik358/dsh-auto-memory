/**
 * lib/recall-sources/index.js — P1 记忆源只读适配器聚合入口。
 * 汇总 10 个 Markdown 源 + 1 个事件源 + 2 个画像/共同经历源 + 4 个结构化源 = 共 17 个源描述符。
 */
import { buildMarkdownSourceDescriptors } from './markdown.js'
import { buildEventSourceDescriptors } from './event.js'
import { buildPersonSourceDescriptors } from './person.js'
import { buildStructuredSourceDescriptors } from './structured.js'

/**
 * 构建全部 17 个记忆源描述符（全部为只读适配器）。
 * @param {object} [deps] 预留依赖注入口（当前各适配器自带只读 fs/crypto 实现，无需外部注入）。
 * @returns {Array<object>} 17 个 MemorySourceDescriptor
 */
export function buildRecallSourceAdapters(deps = {}) {
  void deps
  const markdown = buildMarkdownSourceDescriptors()
  const events = buildEventSourceDescriptors()
  const persons = buildPersonSourceDescriptors()
  const structured = buildStructuredSourceDescriptors()
  return [...markdown, ...events, ...persons, ...structured]
}

