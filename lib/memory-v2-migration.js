/**
 * memory-v2-migration —— V2 记忆架构用户配置迁移（纯函数、零 IO）
 *
 * 约定：
 *  - 不读写磁盘、不依赖运行时全局状态、不修改入参（rawConfig / defaults / opts / config 均可被 Object.freeze 深冻结）。
 *  - 首次升级（memoryArchV2Version !== 1）：备份存在的废弃键原值到 memoryArchV2LegacyBackup
 *    （已有备份键不覆盖），废弃键在运行配置中重置回出厂默认；新开关缺省/非法回落新默认，合法非默认自定义值保留。
 *  - 已升级（memoryArchV2Version === 1）：不重复覆盖既有备份、不把已写入配置的废弃键默认值误当用户原值再次备份；
 *    仅对新开关做合法性兜底并维持废弃键处于默认值，保证幂等（第二次 changed=false 且 config 序列化完全一致）。
 */

export const MEMORY_ARCH_V2_VERSION = 1

export const MEMORY_V2_SWITCH_KEYS = Object.freeze([
  "memoryWriteFallbackMode",
  "promptPolicyMode",
  "projectionMode",
  "continueDeliveryMode",
  "eventVisibilityMode",
  "eventUnarchivedNoticeEnabled",
])

export const MEMORY_V2_DEPRECATED_KEYS = Object.freeze([
  "ledgerDocEnabled",
  "planAutoRedrawEnabled",
  "waterLevelAutoHandoff",
  "autoContinueRefreshRitual",
  "autoContinueRefreshAttempts",
  "autoContinueRefreshTimeoutSeconds",
])

export const LEGACY_RITUAL_KEYS = Object.freeze([
  "autoContinueRefreshAttempts",
  "autoContinueRefreshTimeoutSeconds",
])

/** 新开关的新出厂默认值（与写入 DEFAULT_CONFIG 的值一致）。 */
export const MEMORY_V2_SWITCH_DEFAULTS = Object.freeze({
  memoryWriteFallbackMode: "inbox",
  promptPolicyMode: "unified",
  projectionMode: "event_views",
  continueDeliveryMode: "compact_card",
  eventVisibilityMode: "focus_first",
  eventUnarchivedNoticeEnabled: false,
})

const SWITCH_ENUMS = Object.freeze({
  memoryWriteFallbackMode: Object.freeze(["inbox", "reject", "legacy"]),
  promptPolicyMode: Object.freeze(["unified", "compat", "legacy"]),
  projectionMode: Object.freeze(["event_views", "hybrid_views", "legacy_files"]),
  continueDeliveryMode: Object.freeze(["compact_card", "no_ritual_carry", "legacy_ritual"]),
  eventVisibilityMode: Object.freeze(["focus_first", "no_paused_catalog", "legacy"]),
  autoConsolidateWriteMode: Object.freeze(["inbox", "bound_event", "legacy"]),
})

/** 废弃键在 defaults 未提供时的安全回落默认值（对齐 lib/index.js 既有 DEFAULT_CONFIG）。 */
const LEGACY_FALLBACK_DEFAULTS = Object.freeze({
  ledgerDocEnabled: false,
  planAutoRedrawEnabled: false,
  waterLevelAutoHandoff: false,
  autoContinueRefreshRitual: true,
  autoContinueRefreshAttempts: 2,
  autoContinueRefreshTimeoutSeconds: 600,
})

function hasOwn(obj, key) {
  return obj !== null && typeof obj === "object" && Object.prototype.hasOwnProperty.call(obj, key)
}

function isPlainObject(v) {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false
  const proto = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

/** 递归深拷贝 JSON 风格值；绝不返回与入参共享的可变引用。 */
function deepClone(value) {
  if (value === null || typeof value !== "object") return value
  if (Array.isArray(value)) {
    const arr = []
    for (let i = 0; i < value.length; i++) arr.push(deepClone(value[i]))
    return arr
  }
  const out = {}
  for (const k of Object.keys(value)) {
    Object.defineProperty(out, k, {
      value: deepClone(value[k]),
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }
  return out
}

function deepEqual(a, b) {
  if (a === b) return true
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false
    }
    return true
  }
  const ka = Object.keys(a)
  const kb = Object.keys(b)
  if (ka.length !== kb.length) return false
  for (const k of ka) {
    if (!hasOwn(b, k) || !deepEqual(a[k], b[k])) return false
  }
  return true
}

function formatValue(v) {
  if (typeof v === "string") return JSON.stringify(v)
  if (v === undefined) return "undefined"
  try {
    const s = JSON.stringify(v)
    return s === undefined ? String(v) : s
  } catch {
    return String(v)
  }
}

/** 返回 null 表示合法，否则返回原因字符串（严格区分布尔与字符串，拒绝 "false" 写入布尔键）。 */
function switchValueError(key, value) {
  if (key === "eventUnarchivedNoticeEnabled") {
    if (typeof value !== "boolean") {
      return "eventUnarchivedNoticeEnabled 必须是布尔值 true/false，收到 " + typeof value + " 类型值 " + formatValue(value) + "（拒绝字符串 \"false\"/\"true\"）"
    }
    return null
  }
  const allowed = SWITCH_ENUMS[key]
  if (!allowed) return null
  if (typeof value !== "string") {
    return key + " 必须是字符串枚举（" + allowed.join(" / ") + "），收到 " + typeof value + " 类型值 " + formatValue(value)
  }
  if (!allowed.includes(value)) {
    return key + " 的值 " + formatValue(value) + " 不在合法枚举内（可选：" + allowed.join(" / ") + "）"
  }
  return null
}

/**
 * 校验包含新开关的补丁对象。
 * 只检查 patch 自有且值 !== undefined 的 SWITCH_KEYS 键，其余键一律不管。
 * @param {object} patch
 * @returns {{ valid: boolean, errors: Record<string, string> }}
 */
export function validateMemoryV2SwitchPatchPre(patch) {
  const errors = {}
  if (patch !== null && typeof patch === "object") {
    for (const key of [...MEMORY_V2_SWITCH_KEYS, "autoConsolidateWriteMode"]) {
      if (!hasOwn(patch, key)) continue
      const value = patch[key]
      const err = switchValueError(key, value)
      if (err !== null) errors[key] = err
    }
    if (hasOwn(patch, "retiredWakeGuard") && !["targeted_once", "off"].includes(patch.retiredWakeGuard)) {
      errors.retiredWakeGuard = 'retiredWakeGuard 必须是 targeted_once 或 off'
    }
  }
  return { valid: Object.keys(errors).length === 0, errors }
}

function deprecatedDefaultFor(key, defaults) {
  if (hasOwn(defaults, key) && defaults[key] !== undefined) return defaults[key]
  return LEGACY_FALLBACK_DEFAULTS[key]
}

/**
 * V2 配置迁移纯函数。
 * @param {object} rawConfig 原配置（不会被修改）
 * @param {object} defaults 出厂默认配置（通常是 DEFAULT_CONFIG，提供废弃键重置目标值）
 * @param {object} [opts] 选项：migrationBackupPrompt === false 可关闭 R4 备份提示 note
 * @returns {{ config: object, report: { changed: boolean, version: number, switchedDefaults: string[], preservedCustom: string[], backedUpLegacyKeys: string[], restoredLegacyKeys: string[], notes: string[] } }}
 */
export function migrateMemoryV2ConfigPre(rawConfig, defaults, opts = {}) {
  const raw = isPlainObject(rawConfig) || (rawConfig !== null && typeof rawConfig === "object" && !Array.isArray(rawConfig)) ? rawConfig : {}
  const def = defaults !== null && typeof defaults === "object" && !Array.isArray(defaults) ? defaults : {}
  const options = optionsOrEmpty(opts)

  const config = deepClone(raw)
  const report = {
    changed: false,
    version: MEMORY_ARCH_V2_VERSION,
    switchedDefaults: [],
    preservedCustom: [],
    backedUpLegacyKeys: [],
    restoredLegacyKeys: [],
    notes: [],
  }

  const setConfigValue = (key, value) => {
    if (!hasOwn(config, key) || !deepEqual(config[key], value)) {
      config[key] = value
      report.changed = true
    } else {
      config[key] = value
    }
  }

  const alreadyV2 = raw.memoryArchV2Version === MEMORY_ARCH_V2_VERSION
  const existingBackup = isPlainObject(raw.memoryArchV2LegacyBackup) ? raw.memoryArchV2LegacyBackup : {}
  const mergedBackup = deepClone(existingBackup)

  // 1) 废弃键备份：首次升级把 rawConfig 中存在的废弃键原值并入备份（旧备份已有的键不覆盖，保留更早真值）。
  //    已处于 V2 时不再从顶层废弃键补备份——那些值可能是上次迁移刚写入的默认值，避免污染备份并保证幂等。
  if (!alreadyV2) {
    for (const key of MEMORY_V2_DEPRECATED_KEYS) {
      if (!hasOwn(raw, key) || raw[key] === undefined) continue
      if (!hasOwn(mergedBackup, key)) {
        mergedBackup[key] = deepClone(raw[key])
        report.backedUpLegacyKeys.push(key)
      }
    }
  }

  if (Number(raw.memoryArchV2Version) > MEMORY_ARCH_V2_VERSION) {
    report.notes.push("配置版本戳高于当前支持的 V2 版本，保留原配置不降级")
    return { config, report }
  }

  // 2) 废弃键处理：
  //    - 首次升级（!alreadyV2）：备份原值后重置为出厂默认；
  //    - 已升级（alreadyV2）：保留用户当前合法值（不强行洗回默认）；仅对非法值做合法性兜底修复。
  for (const key of MEMORY_V2_DEPRECATED_KEYS) {
    if (!alreadyV2) {
      setConfigValue(key, deepClone(deprecatedDefaultFor(key, def)))
    } else if (hasOwn(raw, key) && !validHistoricalSetting(key, raw[key])) {
      setConfigValue(key, deepClone(deprecatedDefaultFor(key, def)))
      report.notes.push(key + " 的值无效，已按默认值修复")
    }
  }
  if (!alreadyV2 && report.backedUpLegacyKeys.length > 0) {
    report.notes.push(
      "已备份 " + report.backedUpLegacyKeys.length + " 个废弃旧开关原值到 memoryArchV2LegacyBackup，运行配置已重置回默认值（需要时可从备份追溯）"
    )
  }

  // 3) 针对具体废弃键的可追溯说明 / 自定义意图去向说明。
  const ledgerOriginal = alreadyV2 ? mergedBackup.ledgerDocEnabled : raw.ledgerDocEnabled
  if (raw.ledgerDocEnabled === true || (!alreadyV2 && ledgerOriginal === true)) {
    if (options.migrationBackupPrompt !== false) {
      report.notes.push("用户曾开启 R4 ledgerDocEnabled=true，新版已转为只读兼容")
    }
  }

  const planRedrawOriginal = hasOwn(raw, "planAutoRedrawEnabled") ? raw.planAutoRedrawEnabled : (!alreadyV2 ? undefined : mergedBackup.planAutoRedrawEnabled)
  if (planRedrawOriginal === true) {
    report.notes.push("planAutoRedrawEnabled=true 的自定义开启意图已由事件视图自动重绘覆盖（projectionMode !== \"legacy_files\" 时生效），原值已备份")
  }

  if (hasOwn(mergedBackup, "waterLevelAutoHandoff") && !alreadyV2) {
    report.notes.push("waterLevelAutoHandoff（原值 " + formatValue(mergedBackup.waterLevelAutoHandoff) + "）已备份，水位提示现由 waterLevelAdvisory 统一管理")
  }

  // 4) 新开关：缺失或非法 -> 新出厂默认；合法且非默认 -> 尊重保留并记入 preservedCustom。
  for (const key of MEMORY_V2_SWITCH_KEYS) {
    const defaultValue = MEMORY_V2_SWITCH_DEFAULTS[key]
    const present = hasOwn(raw, key) && raw[key] !== undefined
    if (!present) {
      setConfigValue(key, defaultValue)
      report.switchedDefaults.push(key)
      continue
    }
    const err = switchValueError(key, raw[key])
    if (err !== null) {
      setConfigValue(key, defaultValue)
      if (!report.switchedDefaults.includes(key)) report.switchedDefaults.push(key)
      report.notes.push("开关 " + key + " 原值不合法（" + err + "），已重置为新出厂默认 " + formatValue(defaultValue))
      continue
    }
    const validValue = raw[key]
    setConfigValue(key, validValue)
    if (validValue !== defaultValue) {
      if (!report.preservedCustom.includes(key)) report.preservedCustom.push(key)
    } else if (!alreadyV2) {
      // 首次升级时显式等于新默认的值：确认落入新默认集合（若配置里已有同值则 setConfigValue 不会标 changed）。
      if (!report.switchedDefaults.includes(key)) report.switchedDefaults.push(key)
    }
  }

  // 5) 版本戳与备份对象落盘到副本。
  setConfigValue("memoryArchV2Version", MEMORY_ARCH_V2_VERSION)
  setConfigValue("memoryArchV2LegacyBackup", mergedBackup)

  return { config, report }
}

function optionsOrEmpty(opts) {
  return opts !== null && typeof opts === "object" && !Array.isArray(opts) ? opts : {}
}

/**
 * 当用户把 continueDeliveryMode 切到 "legacy_ritual" 时调用：
 * 从 config.memoryArchV2LegacyBackup 恢复 LEGACY_RITUAL_KEYS 原值（若备份里有）到新 config 副本，绝不修改入参。
 * @param {object} config
 * @returns {object} 新 config 对象
 */
export function restoreLegacyRitualConfigPre(config) {
  const next = (config !== null && typeof config === "object" && !Array.isArray(config)) ? deepClone(config) : {}
  const backup = isPlainObject(next.memoryArchV2LegacyBackup) ? next.memoryArchV2LegacyBackup : null
  if (backup) {
    for (const key of LEGACY_RITUAL_KEYS) {
      if (hasOwn(backup, key) && backup[key] !== undefined) {
        next[key] = deepClone(backup[key])
      }
    }
  }
  return next
}

function validHistoricalSetting(key, value) {
  if (key === "autoContinueRefreshAttempts") {
    const n = (typeof value === "number" || typeof value === "string") ? Number(value) : NaN
    return Number.isInteger(n) && n >= 1 && n <= 3
  }
  if (key === "autoContinueRefreshTimeoutSeconds") {
    const n = (typeof value === "number" || typeof value === "string") ? Number(value) : NaN
    return Number.isFinite(n) && n >= 15 && n <= 14400
  }
  return typeof value === "boolean"
}

/**
 * 在保存入口（patch 校验通过后）应用旧仪式键恢复策略：
 * 仅当本次请求从非 legacy_ritual 显式切到 legacy_ritual 时恢复一次备份；
 * 显式 patch 中携带的合法 timeout/attempts 优先于备份，不被覆盖。
 * 纯迁移器 migrateMemoryV2ConfigPre 不在 loadConfig 里恢复任何备份，保证重启与手改持久化。
 */
export function applyRitualTransitionPre(oldConfig, next, patch) {
  const oldMode = oldConfig && oldConfig.continueDeliveryMode
  if (patch.continueDeliveryMode !== "legacy_ritual" || oldMode === "legacy_ritual") return next
  const result = { ...next }
  const stored = oldConfig && oldConfig.memoryArchV2LegacyBackup
  for (const key of LEGACY_RITUAL_KEYS) {
    if (hasOwn(patch, key) && patch[key] !== undefined) {
      if (validHistoricalSetting(key, patch[key])) result[key] = patch[key]
      continue
    }
    // ONLY restore from backup when coming from compact_card (where ritual keys were inactive and hidden).
    // In no_ritual_carry, timeout/attempts are visible active settings even if their value equals 600/2.
    if (isPlainObject(stored) && hasOwn(stored, key) && validHistoricalSetting(key, stored[key]) && oldMode === "compact_card") {
      result[key] = stored[key]
    }
  }
  return result
}
