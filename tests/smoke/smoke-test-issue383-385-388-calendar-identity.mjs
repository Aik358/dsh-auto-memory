import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { loadPrivateEngine } from '../lib/load-private-engine.mjs'
import { calendarMergePre } from '../../lib/migrate-pack.js'

const { MemoryEngine } = await loadPrivateEngine()
const dir = await fs.mkdtemp(path.join(tmpdir(), 'dam-calendar-identity-'))
const file = path.join(dir, 'CALENDAR.md')
const engine = Object.create(MemoryEngine.prototype)
Object.defineProperty(engine, 'state', { value: {} })
engine.resolvePaths = async () => ({ calendarPath: file })
engine._assertTeamActionPre = () => {}
engine.writeFullRaw = async (file, body) => fs.writeFile(file, body)
const indexSource = (await fs.readFile(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'lib', 'index.js'), 'utf8')).replace(/\r\n/g, '\n')
const calendarRoute = indexSource.indexOf('path: API.calendar,')
const routeMarker = 'handler: async (req, res) => {'
const routeStart = indexSource.indexOf(routeMarker, calendarRoute)
const routeEnd = indexSource.indexOf('\n      },\n    },\n    {', routeStart)
assert.ok(calendarRoute >= 0 && routeStart > calendarRoute && routeEnd > routeStart, 'actual calendar loopback route seam exists')
const routeSource = 'async (req, res) => {' + indexSource.slice(routeStart + routeMarker.length, routeEnd) + '\n}'
const routeHandler = vm.runInNewContext('(' + routeSource + ')', {
  isLoopbackRequest: () => true, panelAllowedHosts: [], forbiddenPanelPayloadPre: () => ({ error: 'forbidden' }),
  readJsonBody: async req => req.body, writeJson: (res, status, payload) => { res.status = status; res.payload = payload }, engine,
})
try {
  const literal = '## 2026-10-14\n- [ ] 08:00 | 未分类 | C:\\docs\\|literal'
  const parsedLiteral = engine.parseCalendar(literal)
  assert.equal(parsedLiteral[0].title, 'C:\\docs\\|literal', 'old files do not opt into the new escape encoding')
  assert.equal(engine.parseCalendar(engine.renderCalendar(parsedLiteral))[0].title, parsedLiteral[0].title)
  const legacy = '## 2026-10-14\n- [ ] 09:00 | 不重要紧急 | legacy-one\n- [ ] 10:00 | 历史自定义优先级 | keep-custom'
  await fs.writeFile(file, legacy)
  await engine.calendarAdd({ date: '2026-10-14', time: '11:00', title: 'A | B \\ 中文 🙂', note: 'N | extra \\ chars\nsecond | line', quadrant: '不重要紧急', operationId: 'fixture-operation' })
  let rows = engine.calendarEntriesPre(await fs.readFile(file, 'utf8'))
  assert.equal(rows.length, 3, 'legacy aliases and unknown historical priorities must survive rewrites')
  assert.equal(rows[0].quadrant, '紧急不重要')
  assert.equal(rows[1].quadrant, '历史自定义优先级')
  assert.equal(rows[2].title, 'A | B \\ 中文 🙂')
  assert.equal(rows[2].note, 'N | extra \\ chars\nsecond | line')
  await engine.calendarAdd({ date: '2026-10-14', time: '11:00', title: 'A | B \\ 中文 🙂', note: rows[2].note, quadrant: '不重要紧急', operationId: 'fixture-operation' })
  assert.equal(engine.calendarEntriesPre(await fs.readFile(file, 'utf8')).length, 3, 'a lost response retry is idempotent')
  await engine.calendarAdd({ date: '2026-10-14', time: '11:00', title: rows[2].title, note: 'different note', quadrant: '重要紧急' })
  rows = engine.calendarEntriesPre(await fs.readFile(file, 'utf8'))
  assert.equal(new Set(rows.map((row) => row.id)).size, 4)
  const second = rows[3]
  await assert.rejects(engine.calendarRemove(second.date, second.time, second.title), /ambiguous/)
  await engine.calendarDone(second.date, second.time, second.title, undefined, second.id)
  rows = engine.calendarEntriesPre(await fs.readFile(file, 'utf8'))
  assert.equal(rows[2].done, false); assert.equal(rows[3].done, true)
  await engine.calendarRemove(second.date, second.time, second.title, undefined, second.id)
  rows = engine.calendarEntriesPre(await fs.readFile(file, 'utf8'))
  assert.equal(rows.length, 3); assert.equal(rows[2].note, 'N | extra \\ chars\nsecond | line')
  const removedSnapshot = Object.assign({}, second, { done: true })
  await engine.calendarRestore(removedSnapshot)
  rows = engine.calendarEntriesPre(await fs.readFile(file, 'utf8'))
  const restored = rows.find((row) => row.id === removedSnapshot.id)
  assert.deepEqual(restored, removedSnapshot, 'restore preserves stable id, all fields, and completion state')
  await assert.rejects(engine.calendarRestore({ ...removedSnapshot, title: 'conflicting replacement' }), /conflicts/)
  assert.equal(engine.calendarEntriesPre(await fs.readFile(file, 'utf8')).length, 4, 'conflicting restore never overwrites an existing calendar id')
  const undone = await engine.calendarUndone(restored.date, restored.time, restored.title, undefined, restored.id)
  assert.match(undone, /已撤销完成/)
  rows = engine.calendarEntriesPre(await fs.readFile(file, 'utf8'))
  assert.deepEqual(rows.find((row) => row.id === restored.id), { ...restored, done:false }, 'undo completion changes only done and preserves stable id/date/time/quadrant/title/note')
  const customPriority = rows.find((row) => row.quadrant === '历史自定义优先级')
  await engine.calendarRemove(customPriority.date, customPriority.time, customPriority.title, undefined, customPriority.id)
  await engine.calendarRestore(customPriority)
  rows = engine.calendarEntriesPre(await fs.readFile(file, 'utf8'))
  assert.deepEqual(rows.find((row) => row.id === customPriority.id), customPriority, 'delete restore preserves an existing custom priority verbatim')
  const routeTarget=rows.find(row=>row.id===restored.id)
  let routeRes={}
  await routeHandler({method:'POST',body:{action:'done',id:routeTarget.id,date:routeTarget.date,time:routeTarget.time,title:routeTarget.title}},routeRes)
  assert.equal(routeRes.status,200);assert.equal(engine.calendarEntriesPre(await fs.readFile(file,'utf8')).find(row=>row.id===routeTarget.id).done,true,'calendar route dispatches done')
  routeRes={}
  await routeHandler({method:'POST',body:{action:'undone',id:routeTarget.id,date:routeTarget.date,time:routeTarget.time,title:routeTarget.title}},routeRes)
  assert.equal(routeRes.status,200);assert.equal(engine.calendarEntriesPre(await fs.readFile(file,'utf8')).find(row=>row.id===routeTarget.id).done,false,'calendar route dispatches undone')
  routeRes={}
  await routeHandler({method:'POST',body:{action:'remove',id:customPriority.id,date:customPriority.date,time:customPriority.time,title:customPriority.title}},routeRes)
  assert.equal(routeRes.status,200);assert.equal(engine.calendarEntriesPre(await fs.readFile(file,'utf8')).some(row=>row.id===customPriority.id),false,'calendar route dispatches remove')
  routeRes={}
  await routeHandler({method:'POST',body:{action:'restore',item:customPriority}},routeRes)
  assert.equal(routeRes.status,200);assert.deepEqual(engine.calendarEntriesPre(await fs.readFile(file,'utf8')).find(row=>row.id===customPriority.id),customPriority,'calendar route restores the full original object')
  routeRes={}
  await routeHandler({method:'POST',body:{action:'restore',item:{...customPriority,title:'conflict'}}},routeRes)
  assert.equal(routeRes.status,409,'calendar route surfaces id conflict without overwrite')
  const merged = calendarMergePre('', await fs.readFile(file, 'utf8'))
  const back = engine.calendarEntriesPre(merged.text)
  assert.deepEqual(back, rows, 'migration preserves stable IDs, aliases and escaped fields')
  console.log('PASS #383/#385/#388 calendar identity, field round trips and safe retry')
} finally { await fs.rm(dir, { recursive: true, force: true }) }
