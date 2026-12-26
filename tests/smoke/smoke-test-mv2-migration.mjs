#!/usr/bin/env node
/**
 * smoke-test-mv2-migration —— lib/memory-v2-migration.js 纯函数迁移冒烟测试
 * 真执行被测模块导出函数 + node:assert/strict 断言；零 IO、禁止源码静态匹配。
 */
import assert from "node:assert/strict"
import {
  MEMORY_ARCH_V2_VERSION,
  MEMORY_V2_SWITCH_KEYS,
  MEMORY_V2_DEPRECATED_KEYS,
  LEGACY_RITUAL_KEYS,
  validateMemoryV2SwitchPatchPre,
  migrateMemoryV2ConfigPre,
  restoreLegacyRitualConfigPre,
} from "../../lib/memory-v2-migration.js"

const DEFAULTS = {
  ledgerDocEnabled: false,
  planAutoRedrawEnabled: false,
  waterLevelAutoHandoff: true,
  autoContinueRefreshRitual: true,
  autoContinueRefreshAttempts: 2,
  autoContinueRefreshTimeoutSeconds: 600,
}

const EXPECTED_SWITCH_DEFAULTS = {
  memoryWriteFallbackMode: "inbox",
  promptPolicyMode: "unified",
  projectionMode: "event_views",
  continueDeliveryMode: "compact_card",
  eventVisibilityMode: "focus_first",
  eventUnarchivedNoticeEnabled: false,
}

function deepFreeze(obj) {
  if (obj && typeof obj === "object" && !Object.isFrozen(obj)) {
    Object.freeze(obj)
    for (const k of Object.keys(obj)) deepFreeze(obj[k])
  }
  return obj
}

const cases = []
const test = (name, fn) => cases.push({ name, fn })

// 接口常量签名核对
test("导出常量与 SWITCH/DEPRECATED/LEGACY_RITUAL 键列表严格一致且冻结", () => {
  assert.equal(MEMORY_ARCH_V2_VERSION, 1)
  assert.deepEqual(Array.from(MEMORY_V2_SWITCH_KEYS), [
    "memoryWriteFallbackMode", "promptPolicyMode", "projectionMode",
    "continueDeliveryMode", "eventVisibilityMode", "eventUnarchivedNoticeEnabled",
  ])
  assert.deepEqual(Array.from(MEMORY_V2_DEPRECATED_KEYS), [
    "ledgerDocEnabled", "planAutoRedrawEnabled", "waterLevelAutoHandoff",
    "autoContinueRefreshRitual", "autoContinueRefreshAttempts", "autoContinueRefreshTimeoutSeconds",
  ])
  assert.deepEqual(Array.from(LEGACY_RITUAL_KEYS), ["autoContinueRefreshAttempts", "autoContinueRefreshTimeoutSeconds"])
  assert.ok(Object.isFrozen(MEMORY_V2_SWITCH_KEYS))
  assert.ok(Object.isFrozen(MEMORY_V2_DEPRECATED_KEYS))
  assert.ok(Object.isFrozen(LEGACY_RITUAL_KEYS))
})

// ① 空配置迁移出全部新默认且幂等
test("① 空配置迁移出全部新默认，且第二次运行幂等 changed=false", () => {
  for (const defaults of [DEFAULTS, {}]) {
    const first = migrateMemoryV2ConfigPre({}, defaults)
    for (const [k, v] of Object.entries(EXPECTED_SWITCH_DEFAULTS)) {
      assert.deepEqual(first.config[k], v, k + " 应为新默认")
      assert.ok(first.report.switchedDefaults.includes(k), k + " 应在 switchedDefaults")
    }
    assert.equal(first.config.memoryArchV2Version, 1)
    assert.deepEqual(first.config.memoryArchV2LegacyBackup, {})
    assert.equal(first.report.changed, true)
    assert.equal(first.report.version, 1)
    assert.deepEqual(first.report.preservedCustom, [])
    assert.deepEqual(first.report.restoredLegacyKeys, [])

    const snapshot1 = JSON.stringify(first.config)
    const second = migrateMemoryV2ConfigPre(first.config, defaults)
    assert.equal(second.report.changed, false, "第二次 changed 必须为 false")
    assert.equal(JSON.stringify(second.config), snapshot1, "两次 config JSON.stringify 必须完全一致")
    assert.deepEqual(second.report.switchedDefaults, [])
    assert.deepEqual(second.report.backedUpLegacyKeys, [])
    assert.deepEqual(second.report.preservedCustom, [])
  }
})

test("①b 无关用户自定义配置键在迁移中原样保留", () => {
  const raw = { userMemoryDir: "D:/custom-mem", customNested: { a: [1, 2, { b: true }] } }
  const { config } = migrateMemoryV2ConfigPre(raw, DEFAULTS)
  assert.equal(config.userMemoryDir, "D:/custom-mem")
  assert.deepEqual(config.customNested, { a: [1, 2, { b: true }] })
})

// ② 自定义非默认 continueDeliveryMode 不受影响保留
test("② 自定义非默认 continueDeliveryMode 保留并记入 preservedCustom", () => {
  for (const mode of ["no_ritual_carry", "legacy_ritual"]) {
    const raw = { continueDeliveryMode: mode, projectionMode: "hybrid_views" }
    const first = migrateMemoryV2ConfigPre(raw, DEFAULTS)
    assert.equal(first.config.continueDeliveryMode, mode)
    assert.equal(first.config.projectionMode, "hybrid_views")
    assert.equal(first.config.promptPolicyMode, "unified")
    assert.ok(first.report.preservedCustom.includes("continueDeliveryMode"))
    assert.ok(first.report.preservedCustom.includes("projectionMode"))
    assert.ok(!first.report.preservedCustom.includes("promptPolicyMode"))
    assert.ok(!first.report.switchedDefaults.includes("continueDeliveryMode"))

    const second = migrateMemoryV2ConfigPre(first.config, DEFAULTS)
    assert.equal(second.config.continueDeliveryMode, mode)
    assert.equal(second.report.changed, false)
    assert.equal(JSON.stringify(second.config), JSON.stringify(first.config))
  }
})

// ③ 非法开关值被 validateMemoryV2SwitchPatchPre 拒绝
test("③ validateMemoryV2SwitchPatchPre 拒绝非法枚举与字符串布尔，忽略其余键", () => {
  const okRes = validateMemoryV2SwitchPatchPre({
    memoryWriteFallbackMode: "reject",
    promptPolicyMode: "compat",
    projectionMode: "legacy_files",
    continueDeliveryMode: "legacy_ritual",
    eventVisibilityMode: "legacy",
    eventUnarchivedNoticeEnabled: true,
    unrelatedKey: "anything",
  })
  assert.equal(okRes.valid, true)
  assert.deepEqual(okRes.errors, {})

  const badBool = validateMemoryV2SwitchPatchPre({ eventUnarchivedNoticeEnabled: "false" })
  assert.equal(badBool.valid, false)
  assert.equal(typeof badBool.errors.eventUnarchivedNoticeEnabled, "string")
  assert.ok(badBool.errors.eventUnarchivedNoticeEnabled.length > 0)

  for (const badVal of ["true", 0, 1, null, undefined, {}, []]) {
    const r = validateMemoryV2SwitchPatchPre({ eventUnarchivedNoticeEnabled: badVal })
    assert.equal(r.valid, false, "布尔键应拒绝 " + JSON.stringify(badVal))
  }

  const enumCases = [
    ["memoryWriteFallbackMode", "bogus"],
    ["promptPolicyMode", "INBOX"],
    ["projectionMode", 123],
    ["continueDeliveryMode", true],
    ["eventVisibilityMode", null],
  ]
  for (const [k, v] of enumCases) {
    const r = validateMemoryV2SwitchPatchPre({ [k]: v })
    assert.equal(r.valid, false, k + " 应拒绝 " + JSON.stringify(v))
    assert.ok(r.errors[k])
  }

  const onlyOther = validateMemoryV2SwitchPatchPre({ ledgerDocEnabled: "not-bool", foo: 1 })
  assert.equal(onlyOther.valid, true)
  assert.deepEqual(onlyOther, { valid: true, errors: {} })
})

test("③b 迁移对已写入配置的非法开关值做合法性兜底重置为新默认", () => {
  const raw = {
    memoryArchV2Version: 1,
    memoryArchV2LegacyBackup: { ledgerDocEnabled: true },
    eventUnarchivedNoticeEnabled: "false",
    continueDeliveryMode: "not-a-mode",
  }
  const { config, report } = migrateMemoryV2ConfigPre(raw, DEFAULTS)
  assert.equal(config.eventUnarchivedNoticeEnabled, false)
  assert.equal(config.continueDeliveryMode, "compact_card")
  assert.equal(config.memoryArchV2LegacyBackup.ledgerDocEnabled, true, "既有备份不得被覆盖")
  assert.ok(report.changed)
})

// ④ autoContinueRefreshTimeoutSeconds=90 备份与切回 legacy_ritual 还原
test("④ timeout=90 首次备份保留、废弃键重置默认，切回 legacy_ritual 调恢复器还原 90", () => {
  const raw = {
    continueDeliveryMode: "compact_card",
    autoContinueRefreshTimeoutSeconds: 90,
    autoContinueRefreshAttempts: 3,
    autoContinueRefreshRitual: true,
  }
  const first = migrateMemoryV2ConfigPre(raw, DEFAULTS)
  assert.equal(first.config.memoryArchV2LegacyBackup.autoContinueRefreshTimeoutSeconds, 90)
  assert.equal(first.config.memoryArchV2LegacyBackup.autoContinueRefreshAttempts, 3)
  assert.equal(first.config.autoContinueRefreshTimeoutSeconds, 600)
  assert.equal(first.config.autoContinueRefreshAttempts, 2)
  assert.ok(first.report.backedUpLegacyKeys.includes("autoContinueRefreshTimeoutSeconds"))

  // 重复迁移不得用默认值 600 覆盖更早备份的 90
  const again = migrateMemoryV2ConfigPre(first.config, DEFAULTS)
  assert.equal(again.config.memoryArchV2LegacyBackup.autoContinueRefreshTimeoutSeconds, 90)
  assert.equal(again.report.backedUpLegacyKeys.includes("autoContinueRefreshTimeoutSeconds"), false)

  // 旧备份已有更早真值时优先保留更早真值
  const earlier = migrateMemoryV2ConfigPre({
    autoContinueRefreshTimeoutSeconds: 120,
    memoryArchV2LegacyBackup: { autoContinueRefreshTimeoutSeconds: 45 },
  }, DEFAULTS)
  assert.equal(earlier.config.memoryArchV2LegacyBackup.autoContinueRefreshTimeoutSeconds, 45)

  // 用户手动切到 legacy_ritual 后调用恢复器
  const switchedByUser = Object.assign({}, first.config, { continueDeliveryMode: "legacy_ritual" })
  const restored = restoreLegacyRitualConfigPre(switchedByUser)
  assert.equal(restored.autoContinueRefreshTimeoutSeconds, 90)
  assert.equal(restored.autoContinueRefreshAttempts, 3)
  assert.equal(restored.continueDeliveryMode, "legacy_ritual")
  assert.equal(switchedByUser.autoContinueRefreshTimeoutSeconds, 600, "恢复器不得修改入参")
  assert.notEqual(restored, switchedByUser)
})

test("④b defaults 缺省 ritual 键时回落内置默认 true/2/600 并正确备份", () => {
  const partialDefaults = { ledgerDocEnabled: false, planAutoRedrawEnabled: false }
  const { config } = migrateMemoryV2ConfigPre({ autoContinueRefreshTimeoutSeconds: 90 }, partialDefaults)
  assert.equal(config.autoContinueRefreshTimeoutSeconds, 600)
  assert.equal(config.autoContinueRefreshAttempts, 2)
  assert.equal(config.autoContinueRefreshRitual, true)
  assert.equal(config.memoryArchV2LegacyBackup.autoContinueRefreshTimeoutSeconds, 90)
})

test("④c 其余废弃键按规则备份、重置与备注（ledgerDocEnabled / planAutoRedrawEnabled / waterLevelAutoHandoff）", () => {
  const raw = { ledgerDocEnabled: true, planAutoRedrawEnabled: true, waterLevelAutoHandoff: false }
  const { config, report } = migrateMemoryV2ConfigPre(raw, DEFAULTS)
  assert.equal(config.memoryArchV2LegacyBackup.ledgerDocEnabled, true)
  assert.equal(config.memoryArchV2LegacyBackup.planAutoRedrawEnabled, true)
  assert.equal(config.memoryArchV2LegacyBackup.waterLevelAutoHandoff, false)
  assert.equal(config.ledgerDocEnabled, false)
  assert.equal(config.planAutoRedrawEnabled, false)
  assert.equal(config.waterLevelAutoHandoff, true)
  assert.notEqual(config.projectionMode, "legacy_files")
  assert.ok(report.notes.includes("用户曾开启 R4 ledgerDocEnabled=true，新版已转为只读兼容"))

  // waterLevelAutoHandoff 为 true（同为非默认默认关闭语义以外的显式值）也原样备份
  const rawTrue = migrateMemoryV2ConfigPre({ waterLevelAutoHandoff: true }, DEFAULTS)
  assert.equal(rawTrue.config.memoryArchV2LegacyBackup.waterLevelAutoHandoff, true)
})

// ⑤ 输入原对象未被 mutate（深冻结测试）
test("⑤ 深冻结 rawConfig / defaults / opts 不抛错且原对象完全未被修改", () => {
  const raw = deepFreeze({
    ledgerDocEnabled: true,
    autoContinueRefreshTimeoutSeconds: 90,
    continueDeliveryMode: "no_ritual_carry",
    nested: { list: [1, { deep: [2, 3] }] },
    memoryArchV2LegacyBackup: { legacyKeep: "yes" },
  })
  const before = JSON.stringify(raw)
  const frozenDefaults = deepFreeze(Object.assign({}, DEFAULTS))
  const frozenOpts = deepFreeze({ migrationBackupPrompt: true })

  const { config, report } = migrateMemoryV2ConfigPre(raw, frozenDefaults, frozenOpts)
  assert.equal(JSON.stringify(raw), before)
  assert.equal(raw.ledgerDocEnabled, true)
  assert.equal(raw.autoContinueRefreshTimeoutSeconds, 90)
  assert.notEqual(config, raw)
  assert.notEqual(config.memoryArchV2LegacyBackup, raw.memoryArchV2LegacyBackup)
  assert.equal(config.memoryArchV2LegacyBackup.legacyKeep, "yes")
  assert.equal(config.memoryArchV2LegacyBackup.ledgerDocEnabled, true)
  assert.ok(report.preservedCustom.includes("continueDeliveryMode"))

  // 非冻结输入也不共享可变嵌套引用
  const unfrozen = { nested: { list: [1, 2] } }
  const out = migrateMemoryV2ConfigPre(unfrozen, DEFAULTS)
  out.config.nested.list.push(99)
  assert.deepEqual(unfrozen.nested.list, [1, 2])

  const frozenV2 = deepFreeze({
    memoryArchV2Version: 1,
    continueDeliveryMode: "legacy_ritual",
    memoryArchV2LegacyBackup: { autoContinueRefreshTimeoutSeconds: 90, autoContinueRefreshAttempts: 2 },
  })
  const restored = restoreLegacyRitualConfigPre(frozenV2)
  assert.equal(restored.autoContinueRefreshTimeoutSeconds, 90)
  assert.equal(restored.autoContinueRefreshAttempts, 2)
  assert.ok(Object.isFrozen(frozenV2))
  assert.equal(frozenV2.autoContinueRefreshTimeoutSeconds, undefined)

  const frozenPatch = deepFreeze({ eventUnarchivedNoticeEnabled: "false", continueDeliveryMode: "compact_card" })
  const v = validateMemoryV2SwitchPatchPre(frozenPatch)
  assert.equal(v.valid, false)
  assert.equal(Object.keys(v.errors).length, 1)
})

let passCount = 0
for (const c of cases) {
  try {
    await c.fn()
    passCount++
    console.log("ok - " + c.name)
  } catch (err) {
    console.error("FAIL - " + c.name)
    console.error(err)
    process.exit(1)
  }
}
console.log("PASS " + passCount + " migration smoke tests")
process.exit(0)
