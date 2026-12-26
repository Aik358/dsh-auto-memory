#!/usr/bin/env node
/**
 * smoke-test-p0-progress-clock.mjs —— P0 Commit 04 业务时间资格与 Python 缺失时间中性评分验收
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { deriveEventProgressTimesPre } from '../../lib/recall-freshness.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const pyPath = path.resolve(here, '../test_p0_recency.py')
process.env.TEMP = 'D:/mv2-research-output/tmp'
process.env.TMP = 'D:/mv2-research-output/tmp'
process.env.DSH_HOME = 'D:/mv2-research-output/tmp/p0-clock-dsh-home'

let pass = 0, fail = 0
const ok = (c, m, d) => { if (c) { pass++; console.log('  PASS ' + m) } else { fail++; console.log('  FAIL ' + m + (d ? ' ' + d : '')) } }
const now = 1800000000000
const day = 86400000

try {
  const cp = (kind, daysAgo, extra = {}) => ({ kind, text: kind, at: now - daysAgo * day, ...extra })
  const ev1 = { updatedAt: now - 1 * day, checkpoints: [cp('progress', 10), cp('progress', 3), cp('progress', 20)] }
  ok(deriveEventProgressTimesPre(ev1, now).tBiz === now - 3 * day, '无序 checkpoints 取有效实质进展最大时间 tBiz=3天前')

  const ev2 = { updatedAt: now, checkpoints: [cp('plan', 1), cp('plan-write-failed', 2), cp('merge', 0, { idemKey: 'merge:op1:x:y' }), cp('note', 0, { idemKey: 'audit-note:1' })] }
  ok(deriveEventProgressTimesPre(ev2, now).tBiz === null, '纯操作桩/审计检查点业务时间返回 null')

  const ev3 = { updatedAt: now - 1 * day, status: 'closed', checkpoints: [cp('progress', 60), cp('merge', 0, { idemKey: 'merge:op2:s:x' }), cp('note', 0, { idemKey: 'audit-note:x' })] }
  const d3 = deriveEventProgressTimesPre(ev3, now)
  ok(d3.tBiz === now - 60 * day && d3.tOv === now - 46 * day, '60天前实质推进+昨天close审计：tBiz=60天、tOv封顶46天（实得 ' + ((now - d3.tOv) / day) + ' 天）')

  const ev4 = { updatedAt: now, checkpoints: [{ kind: 'progress', text: '我们上周三排查了这个问题', at: now }, cp('progress', 999, { at: 0 }), cp('progress', -5, { at: now + 10 * day })] }
  const d4 = deriveEventProgressTimesPre(ev4, now)
  ok(d4.tBiz === now && d4.businessCount === 1, '未来/零时间忽略；正文「上周三」不被解析降权')

  const snap = JSON.stringify(ev3)
  deriveEventProgressTimesPre(ev3, now)
  ok(JSON.stringify(ev3) === snap, '派生纯函数不改写原事件或检查点数组')

  let pyOut = ''
  try { pyOut = execFileSync('python', [pyPath], { encoding: 'utf8', timeout: 30000 }) } catch (_) { pyOut = execFileSync('py', ['-3', pyPath], { encoding: 'utf8', timeout: 30000 }) }
  ok(pyOut.includes('PY_CASES_OK 13'), 'Python _activation_features 13 个时间边界用例全部通过', pyOut.trim())
} catch (e) { fail++; console.log('FATAL ' + (e && e.stack || e)) }
console.log('SUMMARY PASS ' + pass + ' / FAIL ' + fail)
process.exit(fail > 0 ? 1 : 0)