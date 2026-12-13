import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { collapseRepetitionPre, REPEAT_COLLAPSED_MARK } from '../../lib/degenerate-text.js'
import { slimTranscriptPre } from '../../lib/index.js'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const unit = '**执行**。\n**时间**：23:30。\n'
const bt = String.fromCharCode(96)
let pass = 0, fail = 0
async function check(name, fn) {
  try { await fn(); pass++; console.log('PASS ' + name) }
  catch (error) { fail++; console.error('FAIL ' + name + ': ' + error.stack) }
}

await check('complete CJK cycle folds and keeps the first unit plus conclusion', () => {
  const out = collapseRepetitionPre(unit.repeat(20) + '最终结论：只保留这一句。')
  assert.equal(out.collapsed, true)
  assert.equal(out.repeats, 20)
  assert.ok(out.text.includes(REPEAT_COLLAPSED_MARK))
  assert.ok(out.text.endsWith('最终结论：只保留这一句。'))
  assert.ok(out.text.length < unit.repeat(20).length)
})

await check('partial cycle tail is preserved byte-for-byte', () => {
  const tail = unit.slice(0, 5)
  const out = collapseRepetitionPre(unit.repeat(3) + tail)
  assert.equal(out.collapsed, true)
  assert.ok(out.text.endsWith(tail))
})

await check('normal, locally similar and ASCII filler text remain unchanged', () => {
  for (const text of ['普通说明，没有重复周期。', unit.repeat(2) + unit.replace('23:30', '23:31') + unit.slice(0, 4), 'FILLER'.repeat(360)]) {
    const out = collapseRepetitionPre(text)
    assert.equal(out.collapsed, false)
    assert.equal(out.text, text)
  }
})

await check('code, blockquote, inline code and indented code are protected', () => {
  const samples = [
    bt.repeat(3) + 'js\n' + 'const x = 1;\n'.repeat(20) + bt.repeat(3),
    '> ' + unit.repeat(20),
    bt + '**执行**。'.repeat(20) + bt,
    '    ' + 'const x = 1;\n'.repeat(20),
  ]
  for (const text of samples) {
    const out = collapseRepetitionPre(text)
    assert.equal(out.collapsed, false)
    assert.equal(out.text, text)
  }
})

await check('scan budget fails closed without truncating or rewriting', () => {
  const text = unit.repeat(2000)
  const out = collapseRepetitionPre(text)
  assert.equal(out.collapsed, false)
  assert.equal(out.text, text)
  const tiny = collapseRepetitionPre(unit.repeat(20), { maxComparisons: 1 })
  assert.equal(tiny.collapsed, false)
  assert.equal(tiny.text, unit.repeat(20))
})

await check('collapseRepetitionPre has no role guard; production callers enforce assistant-only display copies', () => {
  const rawUserLikeText = unit.repeat(20)
  assert.equal(collapseRepetitionPre(rawUserLikeText).collapsed, true)
  const guarded = slimTranscriptPre([{ role: 'user', text: rawUserLikeText }])
  assert.equal(guarded.body.split('**执行**。').length - 1, 20)
})

await check('slimTranscriptPre folds only assistant display copies and preserves user/code/attachments', () => {
  const userText = '请逐字转发：' + '保留原句。'.repeat(10)
  const code = bt.repeat(3) + 'js\n' + 'const x = 1;\n'.repeat(20) + bt.repeat(3)
  const result = slimTranscriptPre([
    { role: 'user', text: userText },
    { role: 'assistant', text: unit.repeat(40) + '结论保留' },
    { role: 'assistant', text: code },
    { role: 'assistant', text: unit.repeat(20), attachments: [{ kind: 'image', id: 'a'.repeat(64), bytes: 1 }] },
  ])
  assert.ok(result.body.includes(userText))
  assert.equal(result.body.split('保留原句。').length - 1, 10)
  assert.ok(result.body.includes(REPEAT_COLLAPSED_MARK))
  assert.ok(result.body.includes('结论保留'))
  assert.ok(result.body.includes(code))
  assert.ok(result.body.includes(unit.repeat(20)), 'attachment message must not be folded')
})

await check('buildPrevSessionPack uses the limited fold and leaves the source session untouched', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dam-603-pack-'))
  const home = path.join(root, 'home')
  const wsReal = path.join(root, 'ws')
  const handoff = path.join(home, 'memory', 'workspaces', 'fixture', 'handoff')
  await mkdir(handoff, { recursive: true })
  await mkdir(wsReal, { recursive: true })
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, DSH_HOME: process.env.DSH_HOME }
  for (const key of Object.keys(saved)) process.env[key] = home
  try {
    const mod = await import(pathToFileURL(path.join(ROOT, 'tests', 'lib', 'state-engine.mjs')).href + '?issue603=' + Date.now())
    const engine = new mod.MemoryEngine()
    engine.config = { ...engine.config, memoryRoot: path.join(home, 'memory', 'workspaces'), userMemoryDir: path.join(home, 'user'), handoffEnabled: true, autoContinueEnabled: true, teamEnabled: false, externalSources: {}, autoConsolidate: false }
    engine.configLoaded = true
    engine.state.ws = wsReal
    const sid = 'aaaaaaaa-1111-2222-3333-444444444444'
    const wsKey = engine.wsKey(wsReal)
    const sessionDir = path.join(home, 'sessions', wsKey, sid)
    await mkdir(sessionDir, { recursive: true })
    const userText = '请逐字转发：' + '保留原句。'.repeat(10)
    const code = bt.repeat(3) + 'js\n' + 'const x = 1;\n'.repeat(20) + bt.repeat(3)
    const imagePart = { type: 'image', attachment: { attachmentId: 'sha256:' + 'a'.repeat(64), mediaType: 'image/png', width: 800, height: 600, bytes: 20480, name: 'shot.png' } }
    const events = [
      { type: 'request/header', data: { header: { config: { provider: 'p1', model: 'm1' } } }, cwd: wsReal },
      { type: 'request/context', data: { contextWindow: 100000, cwd: wsReal } },
      { type: 'user/message', data: { message: { role: 'user', content: [{ type: 'text', text: userText }] } } },
      { type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: unit.repeat(40) + '最终结论：只保留这一句。' }] } } },
      { type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: code }] } } },
      { type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: unit.repeat(20) }, imagePart] } } },
    ]
    const sessionPath = path.join(sessionDir, 'session.jsonl')
    const raw = events.map(event => JSON.stringify(event)).join('\n') + '\n'
    await writeFile(sessionPath, raw, 'utf8')
    const pack = await engine.buildPrevSessionPack(sid)
    assert.ok(pack && pack.tailText)
    assert.equal(pack.degCollapsed, 1)
    assert.ok(pack.tailText.includes(REPEAT_COLLAPSED_MARK))
    assert.ok(pack.tailText.includes('最终结论：只保留这一句。'))
    assert.equal(pack.tailText.split('保留原句。').length - 1, 10)
    assert.ok(pack.tailText.includes(code))
    assert.equal(pack.attachmentCount, 1)
    assert.equal(pack.attachmentLines.length, 1)
    assert.equal(await readFile(sessionPath, 'utf8'), raw)
    const transcript = await readFile(pack.transcriptPath, 'utf8')
    assert.ok(transcript.includes(REPEAT_COLLAPSED_MARK))
    assert.ok(transcript.includes('最终结论：只保留这一句。'))
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
})

console.log(pass + ' PASS / ' + fail + ' FAIL')
if (fail) process.exitCode = 1
