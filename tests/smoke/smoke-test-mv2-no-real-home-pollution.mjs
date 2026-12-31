import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import { isDeepStrictEqual } from 'node:util'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createHarness } from './_harness.mjs'
import { workspaceKey, eventStorePath } from '../../lib/datadir.js'
import { inboxPathPre } from '../../lib/memory-inbox.js'

const configPath = root => path.join(root, 'dsh-auto-memory.json')
const project = (root, ws) => path.join(root, 'memory', 'workspaces', workspaceKey(ws))
function snapshot(root, ws) {
  const dir = project(root, ws)
  return [configPath(root), eventStorePath(dir), inboxPathPre(dir)]
    .map(file => fs.existsSync(file) ? fs.readFileSync(file) : null)
}

if (process.argv[2] === 'child') {
  const [, , , mode, next, ws, profile] = process.argv
  const initial = process.env.DSH_HOME
  assert.ok(initial && next && ws)
  assert.equal(path.resolve(os.homedir()), path.resolve(profile))
  globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) })
  const mod = await import('../../lib/index.js')
  if (mode === 'after-import') process.env.DSH_HOME = next

  const tools = []
  mod.apply({
    get: () => undefined, on: () => () => {},
    systemPrompt: { context: () => () => {}, section: () => () => {} },
    tools: { register: t => { tools.push(t); return () => {} } },
    webServer: { register: () => () => {} },
    effect: f => f(),
  }, {})
  const engine = globalThis.__damTestEngineInstance
  if (mode === 'after-apply') {
    assert.equal(engine._configPath, configPath(initial))
    assert.equal(engine.config.recentDaysInjected, 2)
    // 启动时允许同步迁移配置。切换前留存字节，子进程退出后再对比。
    fs.copyFileSync(configPath(initial), path.join(ws, 'config-before-switch.json'))
    process.env.DSH_HOME = next
  }
  await engine.loadConfig()
  assert.equal(engine._configPath, configPath(next))
  assert.equal(engine.config.recentDaysInjected, 6)
  const agent = { session: { id: 's-anti', header: { cwd: ws } } }
  const paths = await engine.resolvePaths(agent)
  assert.equal(paths.userDir, path.join(next, 'memory'))
  assert.equal(paths.projectDir, project(next, ws))
  const note = '防污染护栏测试记录-' + mode
  await tools.find(t => t.name === 'memory_log').execute({ note }, { agent })
  const data = JSON.parse(fs.readFileSync(inboxPathPre(paths.projectDir), 'utf8'))
  assert.ok(data.records.some(record => record.text.includes(note)))
  console.log('child verified', mode)
} else {
  const T = createHarness('mv2-no-real-home-pollution')
  for (const mode of ['after-import', 'after-apply']) {
    // 模拟用户目录、旧根、新根和工作区相互独立。父进程不访问真实用户文件。
    const profile = T.tmpdir()
    const fallback = path.join(profile, '.dsh')
    const initial = T.tmpdir()
    const next = T.tmpdir()
    const ws = T.tmpdir()
    if (mode === 'after-apply') {
      const store = eventStorePath(project(fallback, ws))
      fs.mkdirSync(path.dirname(store), { recursive: true })
      fs.writeFileSync(configPath(fallback), '{"recentDaysInjected":4}')
      fs.writeFileSync(store, '{"events":[]}')
    }
    fs.writeFileSync(configPath(initial), '{"recentDaysInjected":2}')
    fs.writeFileSync(configPath(next), '{"recentDaysInjected":6}')
    const before = snapshot(fallback, ws)
    const old = snapshot(initial, ws)
    const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'child', mode, next, ws, profile], {
      env: { ...process.env, HOME: profile, USERPROFILE: profile, DSH_HOME: initial, DAM_EXPOSE_TEST_ENGINE: '1' },
      // 透传 stderr，让 run-smoke 的异常检测仍能看见宿主错误。
      stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', timeout: 40000,
    })
    T.ok(!r.error && r.status === 0 && r.stdout.includes('child verified ' + mode),
      mode + ' 新根收到 memory_log', r.error || r.signal || r.stdout)
    T.ok(isDeepStrictEqual(snapshot(fallback, ws), before), mode + ' 默认目录不新建或改写配置、事件库和收件箱')
    if (mode === 'after-apply' && r.status === 0) {
      old[0] = fs.readFileSync(path.join(ws, 'config-before-switch.json'))
    }
    T.ok(isDeepStrictEqual(snapshot(initial, ws), old), mode + ' 旧根配置、事件库和收件箱保持不变')
  }
  T.done()
}
