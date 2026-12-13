// Bounded repetition folding for continuation display copies only.
// Pure functions: no IO, timers, environment reads, or session mutation.

export const DEGENERATE_TEXT_VERSION = 'memory_degenerate_text_pre_v1'
export const REPEAT_COLLAPSED_MARK = '…（同一段重复 '
export const REPEAT_DEFAULTS = Object.freeze({
  minRepeats: 3,
  minPeriod: 6,
  maxPeriod: 400,
  minCoverage: 0.55,
  minUnitDistinct: 2,
  maxScanChars: 20000,
  maxComparisons: 2000000,
})

export function isStructuredUnitPre(unit) {
  const s = String(unit == null ? '' : unit)
  return /[\n\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(s)
}

/** Code, quotations and literal-looking runs are outside the folding contract. */
export function isProtectedRepetitionTextPre(text) {
  const s = String(text == null ? '' : text)
  const bt = String.fromCharCode(96)
  return /\x60\x60\x60/.test(s)
    || /(^|\n)[ \t]{2,}\S/.test(s)
    || /(^|\n)>\s?/.test(s)
    || new RegExp(bt + '[^' + bt + '\\n]+' + bt).test(s)
}

function repeatConfig(opts) {
  const cfg = opts && typeof opts === 'object' ? opts : {}
  const positive = (value, fallback) => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : fallback
  return {
    minRepeats: positive(cfg.minRepeats, REPEAT_DEFAULTS.minRepeats),
    minPeriod: positive(cfg.minPeriod, REPEAT_DEFAULTS.minPeriod),
    maxPeriod: positive(cfg.maxPeriod, REPEAT_DEFAULTS.maxPeriod),
    minCoverage: positive(cfg.minCoverage, REPEAT_DEFAULTS.minCoverage),
    minUnitDistinct: positive(cfg.minUnitDistinct, REPEAT_DEFAULTS.minUnitDistinct),
    maxScanChars: positive(cfg.maxScanChars, REPEAT_DEFAULTS.maxScanChars),
    maxComparisons: positive(cfg.maxComparisons, REPEAT_DEFAULTS.maxComparisons),
  }
}

/**
 * Find the largest exact periodic run. Only complete repetitions count; any
 * trailing bytes are left to the caller. Scan budgets fail closed to no match.
 */
export function findRepeatCyclePre(text, opts = {}) {
  const s = String(text == null ? '' : text)
  const cfg = repeatConfig(opts)
  if (s.length > cfg.maxScanChars || s.length < cfg.minPeriod * cfg.minRepeats) return null
  let comparisons = 0
  const spend = () => { comparisons++; return comparisons <= cfg.maxComparisons }
  const consider = (unit, start, repeats) => {
    const covered = repeats * unit.length
    return covered / s.length >= cfg.minCoverage
      && new Set(unit).size >= cfg.minUnitDistinct
      && isStructuredUnitPre(unit)
  }
  let best = null
  const pMax = Math.min(cfg.maxPeriod, Math.floor(s.length / cfg.minRepeats))
  for (let p = cfg.minPeriod; p <= pMax; p++) {
    const unit = s.slice(0, p)
    let i = 0, reps = 0
    while (i + p <= s.length) {
      if (!spend()) return null
      if (s.slice(i, i + p) !== unit) break
      reps++; i += p
    }
    if (reps >= cfg.minRepeats && consider(unit, 0, reps) && (!best || reps * p > best.covered)) {
      best = { period: p, repeats: reps, unit, covered: reps * p, start: 0, end: i }
    }
  }
  if (best) return best
  for (let start = 1; start < s.length - cfg.minPeriod * cfg.minRepeats; start++) {
    const pMax2 = Math.min(cfg.maxPeriod, Math.floor((s.length - start) / cfg.minRepeats))
    for (let p = cfg.minPeriod; p <= pMax2; p++) {
      const unit = s.slice(start, start + p)
      let i = start, reps = 0
      while (i + p <= s.length) {
        if (!spend()) return null
        if (s.slice(i, i + p) !== unit) break
        reps++; i += p
      }
      if (reps >= cfg.minRepeats && consider(unit, start, reps) && (!best || reps * p > best.covered)) {
        best = { period: p, repeats: reps, unit, covered: reps * p, start, end: i }
      }
    }
  }
  return best
}

/**
 * Fold one proven cycle and preserve every non-repeated prefix/suffix byte.
 * This function has no role or message metadata. Callers must pass only an
 * assistant display copy without attachments; never pass raw user text or the
 * underlying session source.
 */
export function collapseRepetitionPre(text, opts = {}) {
  const s = String(text == null ? '' : text)
  if (isProtectedRepetitionTextPre(s)) return { text: s, collapsed: false, repeats: 0, saved: 0, protected: true }
  const hit = findRepeatCyclePre(s, opts)
  if (!hit) return { text: s, collapsed: false, repeats: 0, saved: 0 }
  const head = s.slice(0, hit.start) + hit.unit
  const mark = REPEAT_COLLAPSED_MARK + hit.repeats + ' 次，已折叠；首段保留）'
  const tail = s.slice(hit.end)
  const out = head + mark + tail
  return { text: out, collapsed: true, repeats: hit.repeats, saved: s.length - out.length }
}
