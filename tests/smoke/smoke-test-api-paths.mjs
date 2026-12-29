// 路径表一致性锁(2026-09-10 · 第 0 步「止血」)
//
// 背景:同一批 HTTP 路由声明了两份 —— 宿主 lib/index.js 的 `export const API`(权威一份)
// 与界面 lib/client.js 的 `var API`。两个半边是独立 bundle(客户端经 __ModuleLoader__ 手写加载),
// 没有共享模块可 import,所以"只有一份事实"这件事**不能靠代码结构保证,只能靠本测试守住**。
//
// 本测试同时是"加端点容易漏一处"这个机制性问题的回归闸:
//    A1 客户端表每条路径都必须存在于宿主表(否则界面在打一个不存在的端点)
//    A2 宿主独有路径必须**正好**是下面 WHITELIST 里那几个(有非界面消费者的端点)
//    A3 客户端表外不得出现裸的 /api/... 字面量(路径表不得再被绕过 —— 本次止血前有 28 处)
//    A4 宿主里 `path: API.<key>` 用到的键必须都在表里(防键名打错)
//
// 任何一条红了,都说明"两份声明开始漂移",请同步后再提交。
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..', '..')
const hostSrc = readFileSync(path.join(root, 'lib', 'index.js'), 'utf8')
const clientSrc = readFileSync(path.join(root, 'lib', 'client.js'), 'utf8')

// 宿主独有(界面侧零引用)但**不是死端点** —— 它们有非界面的消费者,删掉会连带打断:
//   .../activation-inbox : 契约测试与注入入口(docs/M6-CONTRACT.md,tests/smoke/smoke-test-m63/m70)
//   .../subagent-gc          : 退役兼容端点（只回 retired，不扫描、不搬移、不清 catalog）
const HOST_ONLY_WHITELIST = [
  '/api/dsh-auto-memory/activation-inbox',
  '/api/dsh-auto-memory/subagent-gc',
  // ★B0（2026-09-25）：子代理契约探针 —— 消费者是本仓只读取证脚本（artifacts/_b0-probe-call.mjs），
  //   界面侧零引用。**它不是死端点**：可复用子代理（B1）的架构决策依赖它产出的真实契约数据。
  // ★v4 批次 D2/F（2026-10-24）：4 条事件路由**不进本白名单** ——
  //   本轮已在 `lib/client.js` 的 `API` 表里补了它们的键（eventUnarchived/eventCurate/eventList/eventDetail），
  //   A2 的判据是「宿主独有 == 白名单」，既然前端已有键 ⇒ 它们**不再是宿主独有**，列进来反而必红。
  //   （首版列进来是对的——那时前端还没补键；补完键之后就必须移出。这是 A2 判据的正常联动。）
  '/api/dsh-auto-memory/subagent-probe',
  // ★2026-12-23：/delivery-history 与 /upgrade-cancel 是**宿主独有**（前端 API 表尚未补键）。
  //   · delivery-history：消费者是 Debug Center 历史 GET（lib/index.js:573 deliveryHistory），
  //     以及 readDeliveryHistoryPage（lib/injection/delivery-history.js）—— 均为宿主侧读取，界面零直连。
  //   · upgrade-cancel：消费者是 #606 的取消在飞整理链路（lib/index.js:649 / :30701），
  //     由 upgrade 执行器内部调用，非面板直连。
  //   ⇒ 按 A2 判据（宿主独有 == 白名单），两者应进白名单；若将来前端补键，须按联动移出。
  '/api/dsh-auto-memory/delivery-history',
  '/api/dsh-auto-memory/upgrade-cancel',
  // ★R171（2026-11-03 向导 P3）：/upgrade-workspaces 是**新增的只读清单路由**；
  //   ★P4（2026-11-03）前端已接上（client.js：API.upgradeWorkspaces + 向导第 2/3 页真实消费）
  //   ⇒ 按 A2 判据的正常联动**移出本白名单**（与上面 4 条事件路由同理：不再是「宿主独有」）。
  // ★2026-10-02 审计修复批 #174：/team-state、/team-attribution、/team-conflicts、/team-sync-debug
  //   四条**已移出本白名单** —— client.js 团队层已改为真实消费这 4 条专用路由
  //   （fetchTeamState 的 Promise.all），不再是「宿主独有」。这正是 B10 注释预告的收口。
  // ★B11c（2026-09-26）：团队线 8 条路由 —— **已接上界面**（B10 前端团队页签的数据源；
  //   A 档只读 / B 档本机动作）。此注即「界面消费者」标注。
  '/api/dsh-auto-memory/team-members',
  '/api/dsh-auto-memory/team-presence',
  '/api/dsh-auto-memory/team-sync-now',
  '/api/dsh-auto-memory/team-handoffs',
  '/api/dsh-auto-memory/team-skills',
  // ★G-F3/G-F5（2026-09-27）：/team-compliance —— 合规档位**只读明示**（loopback）。
  //   消费者：①本仓合规取证（tests/smoke/smoke-test-team-compliance.mjs）②前端「团队」页签的
  //   「合规」区块（B12 消费；在 B12 落地前暂无界面消费者，故暂列白名单）。
  //   它**不是死端点**：客户环境要求「声明 E2E / 关闭上报」时，这是唯一可被读取的明示出口。
  '/api/dsh-auto-memory/team-compliance',
  // ★★2026-10-26 修正（白名单语义是「**宿主独有** == 白名单」，不是「宿主新增」）：
  //   P2b 的三条通路（upgrade-status / upgrade-snooze / memory-upgrade）**前端 API 表里也有**
  //   ⇒ 它们不属于「宿主独有」⇒ **不应列入本白名单**。
  //   历史：task-36 曾把 upgrade-status/upgrade-snooze 加进来 —— 那是**误判**，
  //   它当时能绿是因为前端 API 表还没加这两个键；本轮前端接上后 A2 立刻暴露出方向反了。
  //   判据：加白名单前先问「前端到底调不调它」；调 ⇒ 不列白名单（A1 会自动覆盖）。
]

function parseHostTable(src) {
  const block = /export const API = \{[\s\S]*?\n\}/.exec(src)
  if (!block) throw new Error('宿主 API 表未找到(lib/index.js 形态变了,本锁需同步更新)')
  return {
    paths: [...block[0].matchAll(/'(\/api\/[^']+)'/g)].map((m) => m[1]),
    keys: [...block[0].matchAll(/^\s*'?([A-Za-z0-9_-]+)'?:\s*'/gm)].map((m) => m[1]),
  }
}

function parseClientTable(src) {
  const pre = /var ROUTE_PREFIX = '([^']+)'/.exec(src)
  if (!pre) throw new Error('客户端 ROUTE_PREFIX 未找到(lib/client.js 形态变了,本锁需同步更新)')
  const block = /var API = \{[\s\S]*?\n    \}/.exec(src)
  if (!block) throw new Error('客户端 API 表未找到(lib/client.js 形态变了,本锁需同步更新)')
  const suffix = [...block[0].matchAll(/ROUTE_PREFIX \+ '([^']+)'/g)].map((m) => m[1])
  return {
    prefix: pre[1],
    paths: suffix.map((s) => pre[1] + s),
    blockStart: block.index,
    blockEnd: block.index + block[0].length,
  }
}

const host = parseHostTable(hostSrc)
const client = parseClientTable(clientSrc)
if (host.paths.length < 40) throw new Error('宿主路径表解析条目过少(' + host.paths.length + '),疑似解析失效')
if (client.paths.length < 35) throw new Error('客户端路径表解析条目过少(' + client.paths.length + '),疑似解析失效')

// A1 客户端 ⊆ 宿主
const missing = client.paths.filter((p) => host.paths.indexOf(p) === -1)
if (missing.length) throw new Error('A1 客户端打了宿主没有的端点:' + missing.join(', '))

// A2 宿主独有 == 白名单
const hostOnly = host.paths.filter((p) => client.paths.indexOf(p) === -1).sort()
const wantOnly = HOST_ONLY_WHITELIST.slice().sort()
if (hostOnly.join('|') !== wantOnly.join('|')) {
  throw new Error('A2 宿主独有路径与白名单不一致。实际=[' + hostOnly.join(', ') +
    '] 期望=[' + wantOnly.join(', ') + ']。' +
    '新增宿主独有端点时:接上界面,或加进 HOST_ONLY_WHITELIST 并注明它的非界面消费者。')
}

// A3 客户端表外无裸字面量
const offenders = []
let offset = 0
for (const line of clientSrc.split('\n')) {
  const start = offset
  offset += line.length + 1
  if (start >= client.blockStart && start <= client.blockEnd) continue
  if (line.indexOf('/api/dsh-auto-memory/') === -1) continue
  const head = line.replace(/^\s+/, '')
  if (head.startsWith('//') || head.startsWith('*') || head.startsWith('/*')) continue // 注释不算
  offenders.push(line.trim())
}
if (offenders.length) throw new Error('A3 客户端表外仍有裸路径字面量(' + offenders.length + ' 处):\n  ' + offenders.join('\n  '))

// A4 宿主注册引用的键都存在
const usedKeys = [...hostSrc.matchAll(/path:\s*API\.([A-Za-z0-9_]+)/g)].map((m) => m[1])
const badKeys = [...new Set(usedKeys)].filter((k) => host.keys.indexOf(k) === -1)
if (badKeys.length) throw new Error('A4 宿主注册引用了表里没有的键:' + badKeys.join(', '))

console.log('API 路径锁: 宿主 ' + host.paths.length + ' 条 / 客户端 ' + client.paths.length + ' 条')
console.log('A1 客户端全部命中宿主: OK(缺失 ' + missing.length + ')')
console.log('A2 宿主独有 == 白名单: OK(' + hostOnly.length + ' 条:' + hostOnly.join(', ') + ')')
console.log('A3 表外裸字面量: OK(0 处)')
console.log('A4 注册键全部在表内: OK(引用 ' + new Set(usedKeys).size + ' 个键)')
console.log('路径表一致性锁通过(4/4)')
