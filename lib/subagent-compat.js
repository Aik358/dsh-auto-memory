// Subagent host compatibility for DSH 0.2.x/0.3.x.
// Pure functions only: no IO, timers, environment reads, or host object mutation.
// Implementation names and LLM provider names are separate namespaces.

const START_REJECTION_CODES = new Set([
  'NO_PROVIDER',
  'UNAUTHORIZED',
  'PROVIDER_CHANGED',
  'UNSUPPORTED_CAPABILITY',
  'DUPLICATE_PROVIDER',
  'CONTINUATION_UNAVAILABLE',
])
const RETRYABLE_CODES = new Set([
  'ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'EPIPE', 'RATE_LIMIT', 'RATE_LIMITED',
  'OVERLOADED', 'SERVICE_UNAVAILABLE', 'GATEWAY_TIMEOUT',
])
const SECRET_SHAPE_RE = /(bearer\s+\S+|(?:token|password|passwd|secret|api[_-]?key)\s*[=:]\s*\S+)/gi
const DIAGNOSTIC_MAX_CHARS = 500

function safeText(value) {
  try {
    if (value == null) return ''
    if (typeof value === 'string') return value
    if (typeof value === 'number' || typeof value === 'boolean') return String(value)
    if (typeof value === 'object') {
      const code = typeof value.code === 'string' ? value.code.trim() : ''
      const message = typeof value.message === 'string' ? value.message.trim() : ''
      const error = typeof value.error === 'string' ? value.error.trim() : ''
      const status = Number.isFinite(value.status) ? String(value.status) : ''
      const detail = message || error
      if (code && detail) return code + ': ' + detail
      if (detail) return detail
      if (code) return code
      if (status) return 'HTTP status: ' + status
      return ''
    }
    return ''
  } catch (_) {
    return ''
  }
}

export function subagentDiagnosticTextPre(value) {
  let text = safeText(value)
  if (!text) return ''
  try {
    text = text.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ')
    text = text.replace(SECRET_SHAPE_RE, '[secret-redacted]')
    text = text.replace(/\s+/g, ' ').trim()
    if (text.length > DIAGNOSTIC_MAX_CHARS) text = text.slice(0, DIAGNOSTIC_MAX_CHARS - 1) + '…'
    return text
  } catch (_) {
    return ''
  }
}

function errorCodePre(value) {
  try {
    if (value && typeof value.code === 'string' && value.code.trim()) return value.code.trim()
  } catch (_) {}
  try {
    const text = safeText(value).slice(0, 2048)
    const tokens = text.match(/\b[A-Z][A-Z0-9_]+\b/g) || []
    return tokens.find(token => START_REJECTION_CODES.has(token))
      || (text.match(/\bcode:\s*([A-Z][A-Z0-9_]+)/) || [])[1]
      || ''
  } catch (_) {
    return ''
  }
}

export function subagentResultErrorMessagePre(value) {
  const outputError = (() => {
    try {
      return value && Array.isArray(value.output) ? value.output.find(block => block && block.type === 'error') : null
    } catch (_) {
      return null
    }
  })()
  const candidates = [
    value && value.error,
    value && value.reason && value.reason.error,
    value && value.data && value.data.reason && value.data.reason.error,
    value && value.turn && value.turn.reason && value.turn.reason.error,
    outputError,
    value && value.diagnostic,
  ]
  for (const item of candidates) {
    const detail = subagentDiagnosticTextPre(item)
    if (!detail) continue
    const code = errorCodePre(item)
    return code && !detail.includes(code) ? code + ': ' + detail : detail
  }
  return ''
}

function retryableFailurePre(code, diagnostic) {
  const normalizedCode = String(code || '').toUpperCase()
  if (RETRYABLE_CODES.has(normalizedCode)) return true
  return /\b(?:429|502|503|504|ECONNRESET|ETIMEDOUT|EAI_AGAIN|OVERLOADED|RATE_LIMIT)\b/i.test(String(diagnostic || ''))
}

/** Safe settlement projection: never carries prompts, memory text, session ids or credentials. */
export function subagentOutcomeSummaryPre(outcome) {
  const value = outcome && typeof outcome === 'object' ? outcome : {}
  const terminal = String(value.terminal || '').trim().slice(0, 80)
  const stopReason = String(value.stopReason || '').trim().slice(0, 80)
  const code = String(value.code || '').trim().slice(0, 80)
  const reason = subagentDiagnosticTextPre(value.reason)
  const diagnostic = subagentDiagnosticTextPre(value.diagnostic)
  const timeoutMs = Number.isFinite(value.timeoutMs) && value.timeoutMs > 0 ? Math.round(value.timeoutMs) : 0
  const retryable = value.retryable === true || terminal === 'timeout'
    || ((terminal === 'execution-failed' || terminal === 'start-failed' || terminal === 'result-rejected')
      && retryableFailurePre(code, diagnostic || reason))
  return {
    kind: String(value.kind || 'uncertain').slice(0, 40),
    terminal,
    ...(stopReason ? { stopReason } : {}),
    ...(code ? { code } : {}),
    ...(reason ? { reason } : {}),
    ...(diagnostic ? { diagnostic } : {}),
    ...(timeoutMs ? { timeoutMs } : {}),
    retryable,
  }
}

function listedNamesPre(subagents) {
  const names = []
  try {
    if (typeof subagents.list !== 'function') return names
    const listed = subagents.list()
    if (!Array.isArray(listed)) return names
    for (const item of listed) {
      const name = typeof item === 'string' ? item.trim() : safeText(item && (item.name || item.id))
      if (name && !names.includes(name)) names.push(name)
    }
  } catch (_) {}
  return names
}

function registryNamesPre(subagents) {
  const names = []
  try {
    const registry = subagents.providers
    if (!registry || typeof registry.keys !== 'function') return names
    for (const key of registry.keys()) {
      const name = String(key || '').trim()
      if (name && !names.includes(name)) names.push(name)
    }
  } catch (_) {}
  return names
}

function capabilityViewPre(provider) {
  try {
    const capabilities = provider && provider.capabilities && typeof provider.capabilities === 'object' ? provider.capabilities : {}
    return {
      agentOptions: capabilities.agentOptions === true,
      agentPreset: capabilities.agentPreset === true,
      outputSchema: capabilities.outputSchema === true,
      depthLimit: capabilities.depthLimit === true,
    }
  } catch (_) {
    return { agentOptions: false, agentPreset: false, outputSchema: false, depthLimit: false }
  }
}

export function subagentImplementationInventoryPre(subagents) {
  if (!subagents || typeof subagents !== 'object') {
    return { available: false, enumerable: false, source: 'none', providers: [], reason: 'subagents-unavailable' }
  }
  const hasGetProvider = typeof subagents.getProvider === 'function'
  const listed = listedNamesPre(subagents)
  const registry = registryNamesPre(subagents)
  if (!hasGetProvider) {
    if (!listed.length) {
      return { available: false, enumerable: false, source: 'none', providers: [], reason: 'registry-unavailable' }
    }
    return {
      available: true,
      enumerable: true,
      source: 'legacy-list',
      providers: listed.map(name => ({
        name,
        source: 'legacy-list',
        registered: true,
        local: name === 'spawn' || name === 'fork' ? true : null,
        continuable: name === 'spawn' || name === 'fork' ? true : null,
        capabilities: null,
      })),
      reason: '',
    }
  }

  const candidates = []
  for (const name of ['spawn', 'fork', ...registry, ...listed]) {
    if (name && !candidates.includes(name)) candidates.push(name)
  }
  const providers = []
  for (const name of candidates) {
    let provider = null
    let lookupError = ''
    try {
      provider = subagents.getProvider(name)
    } catch (error) {
      lookupError = subagentDiagnosticTextPre(error)
    }
    if (!provider && !listed.includes(name) && !registry.includes(name)) continue
    let continuable = null
    let inheritsParentContext = null
    try {
      if (provider) {
        continuable = provider.continuable === true
        inheritsParentContext = provider.inheritsParentContext === true
      }
    } catch (_) {}
    providers.push({
      name,
      source: 'getProvider',
      registered: !!provider,
      local: provider ? continuable : null,
      continuable: provider ? continuable : null,
      inheritsParentContext: provider ? inheritsParentContext : null,
      capabilities: provider ? capabilityViewPre(provider) : null,
      ...(lookupError ? { lookupError } : {}),
    })
  }
  const enumerable = registry.length > 0 || listed.length > 0
  const available = providers.some(row => row.registered)
  const reason = available ? '' : (enumerable ? 'no-registered-implementation' : 'registry-unenumerable')
  return { available, enumerable, source: 'getProvider', providers, reason }
}

function qualifyImplementationPre(row, options) {
  if (!row.provider) return { qualified: null, disqualifiers: [] }
  const provider = row.provider
  const local = provider.continuable === true
  const capabilities = capabilityViewPre(provider)
  const disqualifiers = []
  if (options.requireLocal && !local) disqualifiers.push('external-implementation')
  if (!local && !options.allowExternal) disqualifiers.push('external-implementation-not-authorized')
  if (options.needsAgentOptions && !capabilities.agentOptions) disqualifiers.push('missing-agentOptions')
  if (options.agentPreset !== undefined && (!capabilities.agentPreset || provider.inheritsParentContext === true)) disqualifiers.push('missing-agentPreset')
  if (options.outputSchema !== undefined && !capabilities.outputSchema) disqualifiers.push('missing-outputSchema')
  if (options.maxDepth !== undefined && !capabilities.depthLimit) disqualifiers.push('missing-depthLimit')
  if (options.reservedChildId && !local) disqualifiers.push('reserved-child-id-requires-local')
  return { qualified: disqualifiers.length === 0, local, capabilities, disqualifiers }
}

export function selectSubagentImplementationPre(subagents, options = {}) {
  const inventory = subagentImplementationInventoryPre(subagents)
  const evaluated = inventory.providers.map(row => {
    let provider = null
    if (row.source === 'getProvider' && row.registered) {
      try { provider = subagents.getProvider(row.name) } catch (_) {}
    }
    const qualified = qualifyImplementationPre({ ...row, provider }, options)
    return { ...row, ...qualified }
  })
  const view = { ...inventory, providers: evaluated }
  const qualified = evaluated.filter(row => row.qualified === true)
  const local = qualified.filter(row => row.local === true)
  const selected = local.find(row => row.name === 'spawn')
    || local.find(row => row.name === 'fork')
    || local[0]
    || (options.allowExternal === true ? qualified.find(row => row.local !== true) : null)
  if (selected) {
    return {
      ok: true,
      name: selected.name,
      local: selected.local === true,
      source: selected.source,
      capabilities: selected.capabilities,
      inventory: view,
    }
  }
  if (inventory.source === 'legacy-list') {
    // list() has no locality/capability metadata for custom names. Fail closed
    // by default; selecting an unclassified implementation requires explicit
    // external authorization. Known spawn/fork entries remain trusted local.
    const allowed = evaluated.filter(row => {
      if (options.requireLocal) return row.local === true
      return row.local === true || options.allowExternal === true
    })
    const legacy = allowed.find(row => row.name === 'spawn') || allowed.find(row => row.name === 'fork') || allowed[0]
    if (legacy) {
      return {
        ok: true,
        name: legacy.name,
        local: legacy.local === true,
        source: 'legacy-list',
        capabilities: null,
        compatibility: 'legacy-list',
        inventory: view,
      }
    }
  }
  return {
    ok: false,
    reason: !inventory.available && inventory.reason ? inventory.reason : (evaluated.length ? 'no-qualified-implementation' : inventory.reason),
    code: 'NO_QUALIFIED_IMPLEMENTATION',
    inventory: view,
  }
}

export function subagentResultReceiptPre(value, options = {}) {
  const result = value && typeof value === 'object' ? value : null
  if (!result) return { kind: 'uncertain', reason: 'invalid-activation-result', terminal: 'invalid-result' }
  const output = Array.isArray(result.output) ? result.output : null
  const textBlocks = output ? output.filter(block => block && block.type === 'text' && typeof block.text === 'string') : []
  const body = textBlocks.map(block => block.text).join('').trim()
  const stopReason = typeof result.stopReason === 'string' ? result.stopReason.trim() : ''
  const diagnostic = subagentDiagnosticTextPre(result.diagnostic)
  const explicitError = subagentResultErrorMessagePre(result)
  const code = errorCodePre(result.error || (result.reason && result.reason.error) || (result.turn && result.turn.reason && result.turn.reason.error) || result.diagnostic)

  if (stopReason === 'error') {
    const terminalDiagnostic = subagentDiagnosticTextPre(options.terminalError)
    const terminalCode = code || errorCodePre(options.terminalError)
    const detail = explicitError || terminalDiagnostic
    return {
      kind: 'failed',
      reason: detail ? 'subagent-stop-error: ' + detail : 'subagent-stop-error',
      terminal: 'execution-failed',
      ...(terminalCode ? { code: terminalCode } : {}),
      ...(detail ? { diagnostic: detail } : {}),
      ...(!detail ? { needsSessionDetail: true } : {}),
      retryable: retryableFailurePre(terminalCode, detail),
      textBlocks: textBlocks.length,
      outputBlocks: output ? output.length : 0,
      stopReason,
    }
  }
  if (stopReason === 'refusal' || stopReason === 'blocked') {
    return {
      kind: 'refusal',
      reason: 'subagent-stop-' + stopReason,
      terminal: stopReason,
      retryable: false,
      ...(diagnostic ? { diagnostic } : {}),
      textBlocks: textBlocks.length,
      outputBlocks: output ? output.length : 0,
      stopReason,
    }
  }
  if (stopReason && stopReason !== 'completed') {
    const terminal = stopReason === 'cancelled' || stopReason === 'aborted'
      ? 'cancelled'
      : stopReason === 'timeout' ? 'timeout' : 'execution-failed'
    return {
      kind: terminal === 'timeout' ? 'uncertain' : 'failed',
      reason: 'subagent-stop-' + stopReason,
      terminal,
      retryable: terminal === 'timeout',
      ...(diagnostic ? { diagnostic } : {}),
      textBlocks: textBlocks.length,
      outputBlocks: output ? output.length : 0,
      stopReason,
    }
  }
  if (!stopReason && !options.allowMissingStopReason) {
    return {
      kind: 'uncertain',
      reason: 'missing-stop-reason',
      terminal: 'unknown',
      textBlocks: textBlocks.length,
      outputBlocks: output ? output.length : 0,
      ...(diagnostic ? { diagnostic } : {}),
    }
  }
  if (explicitError) {
    return {
      kind: 'failed',
      reason: 'subagent-result-error: ' + explicitError,
      terminal: 'result-rejected',
      ...(code ? { code } : {}),
      diagnostic: explicitError,
      retryable: retryableFailurePre(code, explicitError),
      textBlocks: textBlocks.length,
      outputBlocks: output ? output.length : 0,
      stopReason,
    }
  }
  if (!output) return { kind: 'uncertain', reason: 'invalid-activation-result', terminal: 'invalid-result', stopReason }
  return body
    ? { kind: 'ok', text: body, terminal: 'completed', textBlocks: textBlocks.length, outputBlocks: output.length, stopReason }
    : { kind: 'empty', reason: 'completed-without-text', terminal: 'completed', textBlocks: 0, outputBlocks: output.length, stopReason }
}

export function subagentStartErrorOutcomePre(error, options = {}) {
  const code = errorCodePre(error)
  const diagnostic = subagentDiagnosticTextPre(error)
  if (options.aborted) {
    return { kind: 'failed', reason: 'subagent-cancelled', terminal: 'cancelled', ...(code ? { code } : {}) }
  }
  if (code && START_REJECTION_CODES.has(code)) {
    return {
      kind: 'blocked',
      reason: diagnostic ? 'subagent-start-rejected: ' + diagnostic : 'subagent-start-rejected',
      terminal: 'start-rejected',
      code,
      ...(diagnostic ? { diagnostic } : {}),
    }
  }
  return {
    kind: 'failed',
    reason: diagnostic ? 'subagent-start-failed: ' + diagnostic : 'subagent-start-failed',
    terminal: 'start-failed',
    retryable: retryableFailurePre(code, diagnostic),
    ...(code ? { code } : {}),
    ...(diagnostic ? { diagnostic } : {}),
  }
}
