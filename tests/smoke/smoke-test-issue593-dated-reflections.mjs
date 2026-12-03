import path from 'node:path'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { MemoryEngine, flushDiagnostics } from '../lib/audit-engine.mjs'
import { createHarness } from './_harness.mjs'

const T = createHarness('issue593')
const isolation = T.isolatedHome()
isolation.applyEnv()
const logs = path.join(isolation.home, 'logs')
const reflections = path.join(isolation.home, 'reflections')
const old = '2026-10-17'
const yesterday = '2026-12-02'
const today = '2026-12-03'
const log = date => path.join(logs, date + '.md')
const reflection = date => path.join(reflections, date + '.md')
const engine = Object.create(MemoryEngine.prototype)
engine.memToday = () => today
engine.config = { reflectStyle: 'auto', memoryAnchorEnabled: false }
Object.defineProperty(engine, 'state', { value: { recentLogs: [{ date: today }] } })
engine.resolvePaths = async () => ({ projectDir: logs, reflectDir: reflections })
engine._assertTeamActionPre = () => {}
engine._noteSelfWriteAtPre = () => {}
engine._withMemoryMutationPre = (file, job) => job(file)

try {
  await mkdir(logs)
  await mkdir(reflections)
  await writeFile(log(today), '- Today should never be selected')
  await writeFile(log(old), '- Already reflected')
  await writeFile(reflection(old), 'Completed before the recent window')
  await Promise.all(Array.from({ length: 30 }, (_, i) => {
    const date = '2026-11-' + String(i + 1).padStart(2, '0')
    return writeFile(reflection(date), 'Existing reflection ' + date)
  }))
  await writeFile(path.join(reflections, 'README.md'), 'Not a dated reflection')
  await writeFile(path.join(reflections, '2026-12-01.backup.md'), 'Not a dated reflection')
  T.eq(await engine.detectPendingReflection(logs, reflections), undefined, 'completed reflection outside the display window is never pending')
  T.ok((await engine.listReflections(reflections, Infinity)).every(item => /^\d{4}-\d{2}-\d{2}\.md$/.test(item.name)), 'only dated Markdown appears in the reflection list')
  T.ok((await engine.reflectAuto()).includes('没有待反思'), 'manual draft action with no eligible past date does not use today')

  await writeFile(log(yesterday), '- ' + 'Earlier text '.repeat(164) + '\n- Tail of genuine unfinished log')
  await writeFile(reflection(yesterday), ' \r\n')
  const pending = await engine.detectPendingReflection(logs, reflections)
  T.eq(pending?.date, yesterday, 'a blank reflection remains eligible')
  engine.state.pendingReflection = pending
  T.ok(engine.renderReflectionRequest().includes('[昨日反思 — 待生成]'), 'the previous memory day keeps its heading')
  T.eq(engine.renderReflectionRequest(), '', 'previous memory day appears once per session')
  engine.state.pendingReflection = { date: old, text: 'Older pending excerpt' }
  const historicalPrompt = engine.renderReflectionRequest()
  T.ok(historicalPrompt.includes('[历史反思 — 待生成]') && historicalPrompt.includes(old) && !historicalPrompt.includes('昨天(' + old + ')'), 'an older pending entry carries its actual date')
  engine.state.pendingReflection = { date: today, text: 'Future or current' }
  T.eq(engine.renderReflectionRequest(), '', 'a cached current-day entry cannot request a reflection')

  const realSave = engine.saveReflection.bind(engine)
  engine.saveReflection = async (...args) => {
    await writeFile(reflection(yesterday), 'Completed concurrently')
    return realSave(...args)
  }
  T.ok((await engine.reflectAuto()).includes('未覆盖'), 'the automatic draft compares the original reflection at the write boundary')
  T.eq(await readFile(reflection(yesterday), 'utf8'), 'Completed concurrently', 'a concurrent completion is preserved')
  engine.saveReflection = realSave
  await writeFile(reflection(yesterday), '')
  T.ok((await engine.reflectAuto()).includes('已保存反思'), 'an unchanged empty file can receive the draft')
  const saved = await readFile(reflection(yesterday), 'utf8')
  T.ok(saved.includes('Earlier text') && saved.includes('Tail of genuine unfinished log'), 'draft takes the full log even when the notification excerpt was shortened')
  T.eq(await engine.detectPendingReflection(logs, reflections), undefined, 'completed draft is absent from a fresh pending lookup')

  const older = '2026-08-12'
  await writeFile(log(older), '- Genuine older backlog')
  await Promise.all(Array.from({ length: 30 }, (_, i) => {
    const date = '2026-09-' + String(i + 1).padStart(2, '0')
    return Promise.all([writeFile(log(date), '- Already done'), writeFile(reflection(date), 'Existing')])
  }))
  T.eq(await engine.detectPendingReflection(logs, reflections), undefined, 'the existing active-log window remains bounded')
  const missing = '2026-11-30'
  const missingLog = path.join(logs, missing)
  await writeFile(missingLog, '- Genuine active backlog in the legacy file shape')
  await writeFile(reflection(missing), '')
  T.eq((await engine.detectPendingReflection(logs, reflections))?.date, missing, 'an eligible older log keeps its actual file name and date')
  await writeFile(reflection(missing), 'Completed separately')
  await writeFile(log('2026-12-01'), '- A recently dated inaccessible target')
  await mkdir(reflection('2026-12-01'))
  try {
    await engine.reflectAuto()
    T.ok(false, 'non-regular target must not be treated as absent')
  } catch (error) {
    T.ok(error.message.includes('无法读取'), 'non-regular target is reported and left alone')
  }
} catch (error) {
  T.ok(false, 'reflection test must reach its final assertions', error.stack)
} finally {
  await flushDiagnostics()
  isolation.restoreEnv()
  T.done()
}
