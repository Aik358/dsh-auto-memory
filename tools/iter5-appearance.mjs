/** Build-time only. Never concatenate a user selector, URL or CSS expression. */
const metrics = {
  controlHeight: ['--i5-compact-control', 32, 40],
  controlRadius: ['--i5-control-radius', 0, 12],
  cardRadius: ['--i5-radius', 0, 18],
  gutter: ['--am-gutter', 14, 24],
  gap: ['--am-gap', 10, 18],
  edgeWidth: ['--am-edge-width', 1, 3, '']
}
const tones = {
  button: '--am-action', buttonText: '--am-action-text',
  graphEdge: '--am-graph-edge', graphNode: '--am-graph-node'
}
const patterns = {
  none: 'none',
  dots: 'radial-gradient(circle,color-mix(in srgb,var(--i5-muted) 12%,transparent) 1px,transparent 1px) 0 0/18px 18px',
  lines: 'repeating-linear-gradient(135deg,transparent 0 11px,color-mix(in srgb,var(--i5-muted) 5%,transparent) 11px 12px)'
}

function keys(value, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Expected appearance object')
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(allowed, key)) throw Error('Unknown appearance field: ' + key)
  }
}

function luminance(hex) {
  return hex.slice(1).match(/../g).reduce((sum, part, i) => {
    const v = parseInt(part, 16) / 255
    return sum + [0.2126, 0.7152, 0.0722][i] * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  }, 0)
}

export function compileAppearance(input) {
  keys(input, {id:1, metrics:1, light:1, dark:1, pattern:1})
  const {id, metrics: dimensions = {}, pattern = 'none'} = input
  if (typeof id !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(id)) throw Error('Invalid appearance id')
  if (typeof pattern !== 'string' || !Object.hasOwn(patterns, pattern)) throw Error('Unknown appearance pattern')
  keys(dimensions, metrics)
  const root = '[data-am-skin="' + id + '"]'
  const shared = ['--am-pattern:' + patterns[pattern]]
  for (const [name, value] of Object.entries(dimensions)) {
    const [token, min, max, unit = 'px'] = metrics[name]
    if (!Number.isFinite(value) || value < min || value > max) throw Error('Invalid appearance metric: ' + name)
    shared.push(token + ':' + value + unit)
  }
  const rules = [root + ':is([data-iter5],[data-dam-theme]){' + shared.join(';') + '}']
  for (const mode of ['light','dark']) {
    const palette = input[mode]
    if (palette === undefined) continue
    keys(palette, tones)
    const vars = Object.entries(palette).map(([name, value]) => {
      if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value)) throw Error('Invalid appearance color: ' + name)
      return tones[name] + ':' + value
    })
    if (palette.button || palette.buttonText) {
      if (!palette.button || !palette.buttonText) throw Error('Supply both button colors')
      const a = luminance(palette.button), b = luminance(palette.buttonText)
      if ((Math.max(a,b)+0.05)/(Math.min(a,b)+0.05) < 4.5) throw Error('Insufficient button contrast')
    }
    const deep = '[data-deep=' + (mode === 'dark') + ']'
    rules.push(root + deep + ',' + '[data-dam-theme]' + deep + ' ' + root + ':not([data-deep]){' + vars.join(';') + '}')
  }
  return {id, css: rules.join('\n')}
}
