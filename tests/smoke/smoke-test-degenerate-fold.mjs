#!/usr/bin/env node
/**
 * smoke-test-degenerate-fold.mjs
 *
 * 背景：接续（continue）材料分四层，其中第 2 层「近期线程」与第 3 层「完整转写」都是**原文切片**
 *   （`msgs.slice(-20)` 与 `text.slice(0, perMsg)`）。若模型把循环复读块混进正文输出，这些块会被**逐字**
 *   搬进新会话：既吃满单条上限（真正的结论被挤出窗口），又把退化文风当示范。
 *   实测形态：`**执行**。` 与 `**时间**：23:30。` 交替重复 20+ 次。
 *
 * 为什么不用既有 `detectStutter`：它只覆盖 ①英文单词复读 ②**单 token** 周期 ③CJK **单字**≥5 连读；
 *   JS 正则 `\w` 不含汉字 ⇒「执行」这类 **CJK 多字 token** 的周期复读全部漏检。
 *
 * 判据：
 *   D1 周期块识别（CJK 多字 token 交替重复）；正常多行文本不误伤；
 *   D2 折叠不删信息：保留首段 + 一行标注，真正的结论仍在；
 *   D3 折叠在**截断之前**：复读块超过单条上限时结论仍活；反例自检「先截断必丢结论」；
 *   D4 无损回退：正常文本逐字节不变；D4b 单字符填充串（x*5000 / -----）**不折叠**；
 *   D5 接线守卫 + 旧截断口径字面量保持不变（兼容性）。
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const asUrl = (p) => new URL('file://' + p.replace(/\\/g, '/'))
const deg = await import(asUrl(path.join(ROOT, 'lib', 'degenerate-text.js')))
const idx = await import(asUrl(path.join(ROOT, 'lib', 'index.js')))
const SRC = readFileSync(path.join(ROOT, 'lib', 'index.js'), 'utf8')

let pass = 0, fail = 0
const ok = (c, n, x) => { if (c) { pass++; console.log('  ok - ' + n) } else { fail++; console.error('  FAIL - ' + n + (x == null ? '' : ' << ' + x)) } }
const LOOP = '**执行**。\n\n**时间**：23:30。\n\n'

console.log('[D1] 周期块识别（CJK 多字 token 交替重复）')
{
  const hit = deg.findRepeatCyclePre(LOOP.repeat(8) + '**执行**。')
  ok(hit !== null && hit.repeats >= 8, 'D1a 交替复读块被识别', JSON.stringify(hit && { period: hit.period, repeats: hit.repeats }))
  ok(deg.findRepeatCyclePre('第一行结论。\n第二行补充。\n第三行结论不同。') === null, 'D1b 正常多行文本不判退化（不误伤）')
}

console.log('[D2] 折叠不删信息')
{
  const conclusion = '最终结论：这个 GGUF 只有文本权重。'
  const src = LOOP.repeat(10) + conclusion
  const r = deg.collapseRepetitionPre(src)
  ok(r.collapsed === true, 'D2a 触发折叠', r.collapsed)
  ok(r.text.indexOf('**执行**。') >= 0, 'D2b 首段保留（不是全删）')
  ok(r.text.indexOf('同一段重复') >= 0, 'D2c 有可读标注')
  ok(r.text.indexOf(conclusion) >= 0, 'D2d 真正的结论仍在（信息不丢）')
  ok(r.text.length * 2 < src.length, 'D2e 体积显著下降（≥50%）')
}

console.log('[D3] 折叠必须在截断之前（复读块超单条上限时结论必须活下来）')
{
  const big = LOOP.repeat(40)
  const conclusion = '最终结论：vision-like = 0，需要单独 mmproj。'
  const slim = idx.slimTranscriptPre([{ role: 'user', text: '查 GGUF' }, { role: 'assistant', text: big + conclusion }], { perMsgChars: 700 })
  ok(slim.body.indexOf(conclusion) >= 0, 'D3a 结论在 slim 转写里保留', slim.body.slice(-100))
  ok(slim.body.indexOf('同一段重复') >= 0, 'D3b 折叠标注可见')
  const naive = ('**assistant**: ' + (big + conclusion)).slice(0, 714)
  ok(naive.indexOf(conclusion) < 0, 'D3c 反例自检：先按上限截断 ⇒ 结论必丢失（判据非恒真）')
}

console.log('[D4] 无损回退')
{
  const normal = '用户: 跑一下回归\n助手: 27 套件全绿。'
  const r = deg.collapseRepetitionPre(normal)
  ok(r.collapsed === false && r.text === normal && r.saved === 0, 'D4a 无周期 ⇒ 逐字节原样返回')
}

console.log('[D4b] 单字符填充串不折叠（上游既有套件依赖该长度语义）')
{
  ok(deg.collapseRepetitionPre('x'.repeat(5000)).collapsed === false, 'D4b-1 x*5000 不折叠（否则会打破转写单条截断判据）')
  ok(deg.collapseRepetitionPre('-----'.repeat(200)).collapsed === false, 'D4b-2 分隔线不折叠')
}

console.log('[D5] 接线守卫 + 兼容性')
ok(SRC.indexOf("from './degenerate-text.js'") >= 0, 'D5a index.js 导入折叠模块')
ok((SRC.match(/collapseRepetitionPre\(/g) || []).length >= 2, 'D5b 两处接线（slim 转写 + 第 2 层）')
ok(SRC.indexOf('条含循环复读，已折叠为一行标注') >= 0, 'D5c 第 2 层标题自述折叠条数（不静默）')
ok(SRC.indexOf('m.text.slice(0, 700)') >= 0 && SRC.indexOf('text.slice(0, perMsg)') >= 0, 'D5d 旧截断口径字面量保持不变（上游既有判据不必改）')

console.log('\n[degenerate-fold] ' + pass + ' passed, ' + fail + ' failed')
process.exit(fail === 0 ? 0 : 1)