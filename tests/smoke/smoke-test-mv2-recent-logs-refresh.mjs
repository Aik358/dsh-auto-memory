import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHarness } from './_harness.mjs'

const T = createHarness('mv2-recent-logs-refresh')
const home = T.isolatedHome()
home.applyEnv()
T.onCleanup(home.restoreEnv)
const { MemoryEngine } = await import('../lib/audit-engine.mjs')
const { refreshInboxVisibilityStatePre } = await import('../../lib/memory-v2-hooks.js')
const { addInboxRecordPre, inboxPathPre } = await import('../../lib/memory-inbox.js')
const engine = new MemoryEngine()
engine.configLoaded = true
Object.assign(engine.config, { teamEnabled: false, externalSources: null, inboxVisibilityMode: 'A' })
const session = id => ({ session: { id, header: { id, cwd: T.tmpdir() } } })
const a = session('a')
const b = session('b')

await engine.withAgent(a, async () => {
  const p = await engine.resolvePaths(a)
  mkdirSync(p.projectDir, { recursive: true })
  const refresh = async text => {
    writeFileSync(p.logPath, text)
    await engine.refresh(a)
    return engine.state.recentLogs.map(row => row.text.trim())
  }
  T.eq(await refresh('LOG_ONE'), ['LOG_ONE'], '首次读盘')
  T.eq(await refresh('LOG_NEW'), ['LOG_NEW'], '同日等长更新替换旧日志')
  const rendered = String(engine.renderMemoryDynamic({ agent: a }))
  T.ok(rendered.includes('LOG_NEW') && !rendered.includes('LOG_ONE'), '动态注入只展示新日志')
  T.eq(await refresh(''), [], '磁盘清空后不复活旧日志')
  T.eq(await refresh('LOG_FIRST'), ['LOG_FIRST'], '空列表之后第一次写入可见')

  await addInboxRecordPre(inboxPathPre(p.projectDir), { text: 'INBOX_NOTE', memDate: engine.memToday() })
  const recompute = async mode => {
    await refreshInboxVisibilityStatePre(engine, p, { mode })
    return engine.state.recentLogs[0]?.text
  }
  const merged = await recompute('B')
  T.eq(merged?.split('INBOX_NOTE').length, 2, 'B 模式追加一次')
  T.eq(await recompute('B'), merged, '重复计算不累积')
  T.eq(await recompute('off'), 'LOG_FIRST', '关闭后恢复最新原文')
  engine.config.inboxVisibilityMode = 'B'
  const [next] = await refresh('LOG_NEXT')
  T.ok(next?.startsWith('LOG_NEXT') && next.split('INBOX_NOTE').length === 2, 'B 模式读盘后重新叠加')
  T.eq(await recompute('A'), 'LOG_NEXT', '切回 A 移除临时行')
  T.eq(readFileSync(p.logPath, 'utf8'), 'LOG_NEXT', '临时行没有写回磁盘')
})

await engine.withAgent(b, async () => {
  await engine.refresh(b)
  T.eq(engine.state.recentLogs, [], '另一会话的空工作区不继承日志')
})

const c = session('c')
await engine.withAgent(c, async () => {
  engine.config.inboxVisibilityMode = 'A'
  const p = await engine.resolvePaths(c)
  mkdirSync(p.projectDir, { recursive: true })
  writeFileSync(p.logPath, 'LOG_ON_DISK')
  await engine.refreshEventStatePre(c)
  T.eq(engine.state._baseRecentLogsPre, [], '单独刷新事件时尚未读取已有的磁盘日志')
  await engine.refresh(c)
  T.eq(engine.state.recentLogs.map(row => row.text.trim()), ['LOG_ON_DISK'], '首次完整刷新用磁盘日志替换空快照')
})
await engine.withAgent(a, () => T.eq(engine.state.recentLogs[0]?.text, 'LOG_NEXT', '原会话保留自己的日志'))
T.done()
