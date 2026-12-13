#!/usr/bin/env node
/**
 * smoke-test-marker-strip.mjs —— 接续搬运期的**协议标记折叠**判据（与 degenerate-fold 同族）。
 *
 * 背景：接续材料 L2「近期线程」与 L3「完整转写」是原文切片；模型偶发把协议标记写进 reasoning/正文/toolArgs，
 *   标记被逐字搬进新会话，新会话继续模仿（自催化）。本判据锁三件事：标记被识别、折叠不丢信息、折叠在截断之前。
 *
 * 判据（三类标记分别可断言 + 四条反例锁）：
 *   D1 三类标记识别（成对尖括号族 / 闭合尾巴 / 残片）+ 代码块与引号内不误伤；
 *   D2 折叠不删信息（保留首段 + 一行标注 + 结论仍在 + 体积显著下降 + 计数可信）；
 *   D3 折叠在**截断之前**（标记块超单条上限时结论仍活）；D3c 反例自检（先截断必丢结论）；
 *   D4 无损回退；D4b 纯 ASCII 重复与单字符填充**不折叠**；
 *   D5 接线守卫（import / 两处调用 / L2 标题自述条数 / 旧截断口径字面量不变）。
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const asUrl = (p) => new URL('file://' + p.replace(/\\/g, '/'))
const ms = await import(asUrl(path.join(ROOT, 'lib', 'marker-strip.js')))
const idx = await import(asUrl(path.join(ROOT, 'lib', 'index.js')))
const SRC = readFileSync(path.join(ROOT, 'lib', 'index.js'), 'utf8')

let pass = 0, fail = 0
const ok = (c, n, x) => { if (c) { pass++; console.log('  ok - ' + n) } else { fail++; console.error('  FAIL - ' + n + (x == null ? '' : ' << ' + x)) } }

// 标记按码点构造（判据源码里不出现肉眼可见的标记串，避免「记录即示范」）
const B = String.fromCharCode(0xff5c)
const P = String.fromCharCode(68, 83, 77, 76)
const TAG_OPEN = '<' + B + P + B + 'tool_calls>'
const TAG_CLOSE = '</' + B + P + B + 'tool_calls>'
const TAG_FN = '<' + B + P + B + 'invoke'
const TAIL_CLOSE = '</analysis>'
const TAIL_BARE = '/description'

console.log('[D1] 三类标记识别（分别可断言）')
{
  const a = ms.stripMarkersPre('前文。' + TAG_OPEN + '中间' + TAG_CLOSE + '结论甲。')
  ok(a.stripped === true && a.families.dsmlTag >= 2, 'D1a 成对尖括号族被识别（≥2 处）', JSON.stringify(a.families))
  const b = ms.stripMarkersPre('尾巴 ' + TAIL_CLOSE + ' 结束。')
  ok(b.stripped === true && b.families.closeTail >= 1, 'D1b 闭合标签尾巴被识别', JSON.stringify(b.families))
  const c = ms.stripMarkersPre('残片 ' + TAIL_BARE + ' 之后是正文。')
  ok(c.stripped === true && c.families.fragment >= 1, 'D1c 残片（只有斜杠+标签名）被识别', JSON.stringify(c.families))
  const d = ms.stripMarkersPre(B + P + B + 'invoke' + B + P + B + 'parameter 无空格形态。')
  ok(d.stripped === true && d.count >= 1, 'D1d 无空格形态（标记紧跟参数）被识别', JSON.stringify(d.families))
  const e = ms.stripMarkersPre('文档里写 `' + TAG_CLOSE + '` 这种形式不算退化。')
  ok(e.stripped === false && e.text.indexOf(TAG_CLOSE) >= 0, 'D1e ★行内代码里的同名 token 不误伤')
  const f = ms.stripMarkersPre('```\n' + TAG_OPEN + '\n```\n正文。')
  ok(f.stripped === false, 'D1f ★围栏代码块里的同名 token 不误伤')
  const g = ms.stripMarkersPre('他说“' + TAIL_CLOSE + '”这是原文引用。')
  ok(g.stripped === false, 'D1g ★引号内引用不误伤')
}

console.log('[D2] 折叠不删信息（保留首段 + 一行标注 + 结论仍在）')
{
  const conclusion = '最终结论：标记只污染表述，不影响数据。'
  const block = (TAG_OPEN + '参数' + TAG_CLOSE + '\n').repeat(12)
  const r = ms.stripMarkersPre(block + conclusion)
  ok(r.stripped === true, 'D2a 触发折叠', r.stripped)
  ok(r.text.indexOf('协议标记') >= 0, 'D2b 有可读标注（不是静默删除）')
  ok(r.text.indexOf(conclusion) >= 0, 'D2c 真正的结论仍在（信息不丢）')
  ok(r.text.length * 2 < (block + conclusion).length, 'D2d 体积显著下降（≥50%）')
  ok(r.count === 24, 'D2e ★计数可信（12 对 = 24 处，不被重叠规则翻倍）', String(r.count))
}

console.log('[D3] 折叠必须在截断之前（标记块超单条上限时结论必须活下来）')
{
  const big = (TAG_OPEN + '参数' + TAG_CLOSE + '\n').repeat(60)
  const conclusion = '最终结论：vision-like = 0，需要单独 mmproj。'
  const slim = idx.slimTranscriptPre([{ role: 'user', text: '查 GGUF' }, { role: 'assistant', text: big + conclusion }], { perMsgChars: 700 })
  ok(slim.body.indexOf(conclusion) >= 0, 'D3a 结论在 slim 转写里保留', slim.body.slice(-80))
  ok(slim.body.indexOf('协议标记') >= 0, 'D3b 折叠标注可见')
  const naive = ('**assistant**: ' + (big + conclusion)).slice(0, 714)
  ok(naive.indexOf(conclusion) < 0, 'D3c 反例自检：先按上限截断 ⇒ 结论必丢失（判据非恒真）')
}

console.log('[D4] 无损回退与反例锁')
{
  const normal = '用户: 跑一下回归\n助手: 27 套件全绿。'
  const r = ms.stripMarkersPre(normal)
  ok(r.stripped === false && r.text === normal && r.count === 0, 'D4a 无标记 ⇒ 逐字节原样返回')
  ok(ms.stripMarkersPre('FILLER '.repeat(200)).stripped === false, 'D4b-1 ★纯 ASCII 无分隔重复不折叠')
  ok(ms.stripMarkersPre('x'.repeat(5000)).stripped === false, 'D4b-2 ★单字符填充串不折叠（旧截断判据依赖该长度语义）')
}

console.log('[D5] 接线守卫 + 兼容性')
ok(SRC.indexOf("from './marker-strip.js'") >= 0, 'D5a index.js 导入 marker-strip')
ok((SRC.match(/stripMarkersPre\(/g) || []).length >= 2, 'D5b 两处接线（slim 转写 + 第 2 层）')
ok(SRC.indexOf('处协议标记已折叠') >= 0, 'D5c 第 2 层标题自述折叠条数（不静默）')
ok(SRC.indexOf('m.text.slice(0, 700)') >= 0 && SRC.indexOf('text.slice(0, perMsg)') >= 0, 'D5d 旧截断口径字面量保持不变（上游既有判据不必改）')
ok(SRC.indexOf('const ms = stripMarkersPre(text)') >= 0 && SRC.indexOf('const ms = stripMarkersPre(text); if (ms.stripped)') >= 0, 'D5e 两处调用都在截断之前（slim 内先折叠后切）')

console.log('\n[marker-strip] ' + pass + ' passed, ' + fail + ' failed')
process.exit(fail === 0 ? 0 : 1)