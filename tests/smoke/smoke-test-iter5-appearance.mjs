import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { compileAppearance } from '../../tools/iter5-appearance.mjs'

const current = JSON.parse(readFileSync(new URL('../../skins/iter5/appearance.json',import.meta.url),'utf8'))
const { css } = compileAppearance(current)
assert.equal(compileAppearance(current).css, css)
assert.ok(css.length < 2048)
for (const value of [
  {id:'x] body'}, {pattern:'url(https://example.org)'}, {css:'body{}'}, {onClick:'action'},
  {metrics:{order:0}}, {metrics:{controlHeight:0}}, {metrics:{gap:'18px;display:none'}},
  {metrics:{edgeWidth:Infinity}}, {metrics:{cardRadius:-1}}, {light:{button:'#ffffff'}},
  {light:{button:'#ffffff',buttonText:'#eeeeee'}}, {dark:{graphEdge:'var(--danger)'}},
  {dark:{warning:'#666666'}}, JSON.parse('{"__proto__":{}}')
]) assert.throws(() => compileAppearance({...current,...value}))
const option = compileAppearance({id:'custom',pattern:'dots',metrics:{controlHeight:40},light:{graphEdge:'#205690'}})
assert.ok(option.css.includes('--am-graph-edge:#205690'))
assert.ok(option.css.includes('--i5-compact-control:40px'))
console.log('PASS bounded appearance metrics, palette contrast, scoped patterns and invalid inputs')
