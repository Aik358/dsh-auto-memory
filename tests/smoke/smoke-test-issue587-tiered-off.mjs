import assert from 'node:assert/strict'
import { test } from 'node:test'
import { message, startDeliveryHost } from '../lib/delivery-step-fixture.mjs'

const title = '[精简快照 · 第 '
const human = () => message('user')
const settings = { snapshotMinGapRounds: 40, slimEveryRounds: 1 }

function recentLogChanged(session) {
  // Simulate the last committed fingerprint belonging to yesterday's log.
  session.state._snapLogFp = 'older-log-fingerprint'
}

test('closing tiered delivery keeps the committed snapshot through log churn', async () => {
  const host = await startDeliveryHost()
  try {
    for (const runTierInjectEnabled of [false, true]) {
      const session = host.session({ ...settings, snapshotTieredInject: false, runTierInjectEnabled })
      const seed = await session.request([human()], { toolStep: true })
      assert.equal(seed.kind, 'full')
      const next = await session.request([human()], {
        newTurn: true, repeat: true, beforeRefresh: () => recentLogChanged(session),
      })
      assert(!next.firstPostText.includes(title), 'a disabled slim frame must not consist of a count marker')
      assert.equal(next.firstPostText, seed.text, 're-use the exact admitted main section while its replacement is throttled')
      assert.equal(next.changed, false, 'the same named context must not trigger another runtime-context append')
      assert.equal(session.state._slimGranted ?? 0, 0)
    }
  } finally {
    await host.close()
  }
})

test('enabled tiered delivery and compaction keep their original behavior', async () => {
  const host = await startDeliveryHost()
  try {
    const enabled = host.session({ ...settings, snapshotTieredInject: true, runTierInjectEnabled: true })
    assert.equal((await enabled.request([human()], { toolStep: true })).kind, 'full')
    const next = await enabled.request([human()], { newTurn: true, beforeRefresh: () => recentLogChanged(enabled) })
    assert.equal(next.kind, 'human-slim')
    assert(next.firstPostText.includes(title))

    const disabled = host.session({ ...settings, snapshotTieredInject: false })
    await disabled.request([human()], { toolStep: true })
    const rebuilt = await disabled.request([], { newTurn: true, compactDuringPreStep: true })
    assert.equal(rebuilt.kind, 'full')
    assert(rebuilt.text.includes('[上下文已压缩]'))
  } finally {
    await host.close()
  }
})
