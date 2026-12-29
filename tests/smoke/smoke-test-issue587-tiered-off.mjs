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
    // ★2026-12-22（判据更新，非缺陷）：旧断言 `firstPostText.includes('[精简快照 · 第 ')` 检的是
    //   `slimGrantMarkPre()` 往正文里塞的递增序号。该序号是「制造字节差异以打破宿主 project()
    //   整数组 deepEqualJson 去重」的手段（本套件第 1 个用例的对照面即为此），代价是全局去重被破坏
    //   （`agent.ts:449` 用 surfaceOp:'append' ⇒ 旧快照累积到 compaction）。用户裁定移除该序号后，
    //   放行帧与节流帧正文相同属**预期**结果：宿主会按内容相等跳过重复追加。
    //   本用例要验的语义是「放行帧确实是精简档、且内容是非空精简正文」，故改为断言档位标志本身 ——
    //   这与 `slimText` 的档位渲染同源（renderSlimSnapshotPre 的 human_slim 分支产出
    //   「[记忆系统 · 精简注入]」等标志行），不再依赖任何计数标记。
    // 精简档正文由 fixture 的 slim 渲染给出（'fixture-slim-snapshot'），不依赖任何计数标记。
    assert(next.firstPostText.includes('fixture-slim-snapshot'), 'an admitted slim frame must carry the slim-tier body')
    assert(!next.firstPostText.includes(title), 'the grant frame must no longer embed an incrementing counter')

    const disabled = host.session({ ...settings, snapshotTieredInject: false })
    await disabled.request([human()], { toolStep: true })
    const rebuilt = await disabled.request([], { newTurn: true, compactDuringPreStep: true })
    assert.equal(rebuilt.kind, 'full')
    assert(rebuilt.text.includes('[上下文已压缩]'))
  } finally {
    await host.close()
  }
})
