// 最小 shim：`@deepseek-ai/dsh-llm` 的 `createUserMessage`。
// 背景：把 lib/index.js 复制到临时目录再 import 时，宿主包在本机普通 Node 里解析不到。
// 被测代码只用到 createUserMessage 构造一条 user message，形状与宿主一致。
let _n = 0
export function createUserMessage(input) {
  const m = (input && typeof input === 'object') ? input : { content: input }
  return {
    id: m.id || ('shim-user-' + (++_n) + '-' + Date.now().toString(36)),
    role: 'user',
    content: Array.isArray(m.content) ? m.content : [{ type: 'text', text: String(m.content == null ? '' : m.content) }],
    ...(m.source ? { source: m.source } : {}),
  }
}