import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

const home = await mkdtemp(path.join(tmpdir(), 'dam-handoff-water-'))
const previousHome = process.env.DSH_HOME
process.env.DSH_HOME = home
let internals
try {
  internals = await import('../lib/audit-engine.mjs')
  const engine = new internals.MemoryEngine()
  Object.assign(engine.config, {
    boardMode: 'graph',
    handoffEnabled: false,
    waterLevelThresholdMode: 'auto',
    waterLevelThreshold: 0.75,
    waterLevelWindowTokens: 1000,
    officialCompactionRatio: 0.6,
    officialHeadroomTokens: 100,
    waterLevelAutoMargin: 0.5,
  })
  engine.configLoaded = true
  engine.resolvePathsForSession = async () => ({ handoffDir: home, wsBound: false })
  engine.waterWindowForSession = async () => ({ window: 2000, source: 'official-context', model: 'cold-model' })

  async function measure(sessionId, maxTokens, totalTokens) {
    await engine.checkWaterLevel({
      session: {
        id: sessionId,
        events: [{ type: 'request/header', seq: 1, data: { header: { config: { maxTokens } } } }],
      },
      ctx: { get: key => key === 'tokenMeter' ? { measure: () => ({ totalTokens, baseline: { kind: 'usage' } }) } : undefined },
    })
  }

  async function waterFor(sessionId) {
    const { waterLevel } = await engine.handoffPanelData(null, sessionId)
    return JSON.parse(JSON.stringify(waterLevel))
  }

  await measure('session-auto', 0, 0)
  await measure('session-fixed-fallback', 900, 200)
  engine.config.waterLevelThresholdMode = 'fixed'
  engine.config.waterLevelThreshold = 0.92

  Object.assign(engine.state, {
    handoffDir: home,
    waterLevelWindow: 4000,
    waterLevelThreshold: 0.44,
    waterLevelThresholdMode: 'fixed',
    waterLevelParamSource: 'fixed-config',
    waterLevelAt: Date.now(),
  })

  const auto = await waterFor('auto')
  assert.equal(auto.live, true)
  assert.equal(auto.threshold, 0.3, 'use the effective threshold from the saved measurement')
  assert.equal(auto.thresholdMode, 'auto', 'keep the measured mode after the config changes')
  assert.equal(auto.paramSource, 'plugin-config')
  assert.equal(auto.measuredRatio, 0, 'zero is a valid measured ratio')

  const fixed = await waterFor('fixed-fallback')
  assert.equal(fixed.threshold, 0.75)
  assert.equal(fixed.thresholdMode, 'fixed', 'auto configuration can resolve to fixed mode for a sample')
  assert.equal(fixed.paramSource, 'fallback-window-unknown')
  assert.equal(fixed.ratio, 0.75, 'the arm ratio remains compatible for callers that use it')
  assert.equal(fixed.measuredRatio, 0.2, 'the measured ratio excludes arm inflation on a hard trigger')

  const oldRecord = { ratio: 0.4, tokens: 400, window: 1000, at: Date.now(), live: true }
  engine.rememberWaterRecord('session-old', { ...oldRecord, threshold: 0.52 })
  engine.rememberWaterRecord('session-older', oldRecord)
  const old = await waterFor('old')
  assert.equal(old.threshold, 0.52)
  // 2026-12-23 契约校准：原断言要求 undefined，与**已跟踪**的 smoke-test-issue588-water-evidence:152
  //   （要求旧记录 thresholdMode === ''）互斥。按「已跟踪 + 有 issue 号优先」裁定：以 588 为准。
  assert.equal(old.thresholdMode, '')
  assert.equal(old.paramSource, '')
  assert.equal(old.measuredRatio, undefined)
  assert.equal((await waterFor('older')).threshold, 0.92)

  engine.rememberWaterRecord('session-expired', { ...engine.waterRecordFor('auto'), at: Date.now() - 600_001 })
  for (const sessionId of ['cold', 'expired']) {
    const water = await waterFor(sessionId)
    assert.equal(water.live, false)
    assert.equal(water.window, 2000)
    assert.equal(water.model, 'cold-model')
    assert.equal(water.threshold, 0.92)
    assert.equal(water.thresholdMode, undefined)
    assert.equal(water.paramSource, undefined)
    assert.equal(water.measuredRatio, undefined)
  }

  const global = await waterFor(null)
  assert.equal(global.threshold, 0.44)
  assert.equal(global.thresholdMode, 'fixed')
  assert.equal(global.paramSource, 'fixed-config')
  console.log('[settings-handoff-water] measured, older, cold, expired, and unscoped water projections passed')
} finally {
  await internals?.flushDiagnostics()
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await rm(home, { recursive: true, force: true })
}
