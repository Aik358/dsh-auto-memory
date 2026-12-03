import path from 'node:path'
import { writeFile } from 'node:fs/promises'
import { apply, flushDiagnostics } from '../lib/audit-engine.mjs'
import { createHarness } from './_harness.mjs'

const T = createHarness('issue586')
const isolation = T.isolatedHome()
isolation.applyEnv()
const home = isolation.home
const name = 'memory_note'
const foreign = { name, execute: () => 'foreign payload' }
const duplicateError = tool => new Error('tool "' + tool.name + '" is already registered (for a per-agent variant, register through that agent\'s ' + String.fromCharCode(96) + 'agent.ctx' + String.fromCharCode(96) + ' instead)')
const cases = []
const savedFetch = globalThis.fetch
globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) })

function fixture(incumbent, perToolError = () => null) {
  const tools = new Map(incumbent ? [[name, incumbent]] : [])
  const routes = new Map()
  const effects = []
  const sections = []
  const errors = []
  const ctx = {
    get() { return undefined },
    on() { return () => {} },
    effect(fn) { effects.push(fn); return () => {} },
    systemPrompt: {
      section(section) { sections.push(section); return () => {} },
      context() { return () => {} },
    },
    tools: {
      get(toolName) { return tools.get(toolName) },
      register(tool) {
        const error = perToolError(tool)
        if (error) throw error
        if (tools.has(tool.name)) throw duplicateError(tool)
        tools.set(tool.name, tool)
        return () => tools.delete(tool.name)
      },
    },
    webServer: {
      register(route) {
        routes.set(route.path, route)
        return () => routes.delete(route.path)
      },
    },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  }
  const f = {
    tools, routes, sections, errors,
    start() { try { apply(ctx, {}) } catch (error) { errors.push(error) } },
    async stop() {
      for (const setup of effects.reverse()) {
        const dispose = setup()
        if (typeof dispose === 'function') await dispose()
      }
      effects.length = 0
    },
  }
  cases.push(f)
  return f
}

async function get(route) {
  let status
  let body
  await route.handler({ method: 'GET', headers: { host: 'localhost' },
    socket: { remoteAddress: '127.0.0.1' }, url: route.path }, {
    writeHead(code) { status = code }, end(text) { body = JSON.parse(text) },
  })
  return { status, body }
}

try {
  await writeFile(path.join(home, 'dsh-auto-memory.json'), JSON.stringify({
    memoryRoot: path.join(home, 'memory'), userMemoryDir: path.join(home, 'user'),
    externalSources: {}, memoryHubEnabled: false, autoConsolidate: false, pythonBackendEnabled: false,
  }))
  const conflict = fixture(foreign)
  conflict.start()
  T.eq(conflict.errors.length, 0, 'known conflicting global registration is detected without aborting startup')
  T.eq(conflict.tools.get(name), foreign, 'the existing registry owner is untouched')
  T.ok(conflict.tools.has('memory_status'), 'remaining tools register normally')
  const debugRoute = conflict.routes.get('/api/dsh-auto-memory/debug')
  T.ok(Boolean(debugRoute), 'existing diagnostic route stays registered')
  if (debugRoute) {
    const result = await get(debugRoute)
    T.eq(result.status, 200, 'actual diagnostic handler remains readable after the conflict')
    T.eq(result.body.toolRegistrationConflicts, [name], 'the diagnostic response names the skipped tool')
  }
  T.ok(conflict.sections.some(section => String(section.text?.()).includes('自动记忆未注册以下同名工具')), 'instructions mark the conflicting tool as unavailable for this plugin')
  await conflict.stop()
  T.eq(conflict.tools.get(name), foreign, 'unload does not remove the other registration')
  T.eq(conflict.routes.size, 0, 'unload removes only the plugin routes')

  const ordinary = fixture(null)
  ordinary.start()
  T.eq(ordinary.errors.length, 0, 'ordinary startup still succeeds')
  const real = ordinary.tools.get(name)
  T.ok(real && real !== foreign, 'startup uses the actual definition when the tool is free')
  const injected = new Error('schema registration failed')
  const bad = fixture(null, tool => tool.name === name ? injected : null)
  bad.start()
  T.eq(bad.errors[0], injected, 'unrelated registration failures still propagate')
  T.eq(bad.tools.size, 0, 'previous registrations roll back on an unrelated failure')
  T.eq(bad.routes.size, 0, 'no partial routes remain after initialization failed')
} catch (error) {
  T.ok(false, 'startup test must reach the final assertions', error.stack)
} finally {
  for (const f of cases.reverse()) await f.stop()
  await flushDiagnostics()
  globalThis.fetch = savedFetch
  isolation.restoreEnv()
  T.done()
}
