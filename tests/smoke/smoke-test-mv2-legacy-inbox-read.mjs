import fs from 'node:fs'
import { dirname } from 'node:path'
import { createHarness } from './_harness.mjs'
import { inboxPathPre } from '../../lib/memory-inbox.js'
import { searchInboxForLegacyRecallPre } from '../../lib/memory-v2-hooks.js'

const T = createHarness('mv2-legacy-inbox-read')
const project = T.tmpdir()
const file = inboxPathPre(project)
const search = (terms, limit) => searchInboxForLegacyRecallPre(project, terms, limit)
const ids = rows => rows.map(row => row.recordId)
T.eq(await search(['needle']), [], '无文件时不报错')
fs.mkdirSync(dirname(file), { recursive: true })
const records = Array.from({ length: 1001 }, (_, i) => ({
  id: 'rec_' + i, at: i, status: 'unassigned', text: i ? 'common' : 'common NEEDLE',
}))
records.push(
  { id: 'claimed', at: 1000, status: 'claimed', linkedEventId: 'evt_abc', text: 'common' },
  { id: 'hidden', at: 1001, status: 'archived', text: 'common needle' },
)
const save = () => fs.writeFileSync(file, JSON.stringify({ schema: 'memory-inbox-v1', records }))
save()

const read = fs.readFileSync
let reads = 0
try {
  fs.readFileSync = (path, ...args) => {
    if (path === file) reads++
    return read(path, ...args)
  }
  const hits = await search(['common', 'needle'], 3)
  T.eq(ids(hits), ['rec_0', 'claimed', 'rec_1000'], '深处强命中优先，同分同时间保持原顺序，排除归档')
  T.eq(reads, 1, '跨过千条边界仍只读一次台账')
} finally {
  fs.readFileSync = read
}
T.eq(ids(await search(['EVT_ABC'])), ['claimed'], '可按关联事件检索')
T.eq(ids(await search([], 2)), ['claimed', 'rec_1000'], '空查询保留排序和条数限制')
records[0].text = 'changed'
save()
T.eq(await search(['needle']), [], '下次查询立即看到修改')
fs.writeFileSync(file, '{')
T.eq(await search(['common']), [], '损坏文件保持原有容错')
T.done()
