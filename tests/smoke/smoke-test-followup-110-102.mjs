/**
 * 用户拍板三项的守卫（2026-09-22）—— #110 feed 批量化 / #110 facts 保留上限 / #102 工作区上限。
 *
 * 用户口径（原话要点）：
 *   · 「这个 1 可以直接修」                        → feed 由「一行一次整份写盘」改为**批内合并落盘**
 *   · 「默认 1000…撤销的优先清掉，老的但重要的要再考虑」 → facts **有序淘汰**
 *   · 「30 的上限提高」                            → discoverWorkspaces 上限走配置（默认 200）且按活跃度排序
 *
 * 纪律：行为断言为主（真跑 io 适配器 / 真跑 fact store），源码接线断言为辅。
 *
 * #618 演进（2026-12-24）：discoverWorkspaces 收口为「完整扫描快照（集中 5 分钟 TTL + in-flight 去重）
 * + 按当前 workspaceDiscoverMax 在视图层裁剪」。旧 walkLimit=cap*5 提前停会让目录序靠后但更活跃的 cwd 丢失，
 * 故去掉 walkLimit 静态锁，改为隔离 DSH_HOME 下的真行为验收。
 */
import { readFileSync, readdirSync, mkdtempSync, rmSync, existsSync, mkdirSync, writeFileSync, utimesSync } from 'node:fs'
import { zstdCompressSync } from 'node:zlib'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createHubIoPre, createHubIoHealthPre } from '../../lib/hub-io.js'
import { createFactStorePre } from '../../lib/fact-store.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const INDEX = readFileSync(path.join(ROOT, 'lib', 'index.js'), 'utf8')
const FACT = readFileSync(path.join(ROOT, 'lib', 'fact-store.js'), 'utf8')

let pass = 0, fail = 0
const ok = (cond, msg) => { if (cond) { pass++; console.log('  ✓ ' + msg) } else { fail++; console.log('  ✗ FAIL: ' + msg) } }

const tmp = mkdtempSync(path.join(os.tmpdir(), 'followup110-'))
const dir = path.join(tmp, 'hub')

try {
  // ─────────────────────────────────────────────────────────────
  console.log('== ① #110 feed 批量化：批内只登记，批末一次原子落盘 ==')
  {
    const health = createHubIoHealthPre()
    const io = createHubIoPre({ dir, health })
    const procedures = io('procedures.json')

    ok(typeof io.beginBatch === 'function' && typeof io.endBatch === 'function' && typeof io.batchPending === 'function',
      'io 适配器暴露批控制（beginBatch/endBatch/batchPending）')

    io.beginBatch()
    procedures.save({ procedures: [{ n: 1 }] })
    procedures.save({ procedures: [{ n: 1 }, { n: 2 }] })
    procedures.save({ procedures: [{ n: 1 }, { n: 2 }, { n: 3 }] })
    ok(io.batchPending() === 1, '同文件 3 次 save 在批内合并成 **1** 个待写（这就是消除写放大）')
    ok(!existsSync(path.join(dir, 'procedures.json')), '批内**尚未落盘**（写盘被推迟到批末）')
    const r = io.endBatch()
    ok(r.written === 1 && r.ok === true, '批末一次写出 1 份快照')
    const back = procedures.load()
    ok(back && back.procedures.length === 3 && back.procedures[2].n === 3, '落盘内容是**最后一份**（全量快照 ⇒ 合并语义无损）')
    ok(!readdirSync(dir).some((n) => n.endsWith('.tmp')), '批末落盘后不残留 .tmp')
    ok(health.saves === 3, 'health.saves 仍如实记 3 次 save 调用（诊断面不被合并掩盖）')
  }

  console.log('== ①b 批内 clear 必须取消该文件的待写（否则删掉的快照会被写回来） ==')
  {
    const io = createHubIoPre({ dir, health: createHubIoHealthPre() })
    const f = io('episodes.json')
    f.save({ episodes: [{ a: 1 }] })
    io.beginBatch()
    f.save({ episodes: [{ a: 1 }, { a: 2 }] })
    f.clear()
    const r = io.endBatch()
    ok(r.written === 0, 'clear 之后该文件不再有待写（written=0）')
    ok(f.load() === null, '文件确实处于「已删除」状态，没有被批末写回')
    ok(io.endBatch().ok === true, '多余的 endBatch 是安全空操作（不抛）')
  }

  console.log('== ② #110 facts 保留上限：超限才动手，撤销优先，重要项最后 ==')
  const mk = (maxFacts) => createFactStorePre({ config: { maxFacts }, io: { save() {}, load() { return [] }, clear() {} } })
  const cand = (i, extra = {}) => ({
    scope: 'User', subject: '主体编号' + i, predicate: '取值为', object: '值' + i,
    sourceKind: 'inference', sourceClass: 'semantic-candidate', confidence: 0.5,
    provenance: [], confirmedAt: 1000 + i, ttl: 0, ...extra,
  })
  {
    const s = mk(3)
    ok(s.retentionLimit() === 3, 'retentionLimit() 反映配置上限')
    for (let i = 1; i <= 5; i++) s.upsert(cand(i))
    ok(s.size === 3, '★超出上限后自动淘汰到刚好 3 条（此前只增不减）')
    const remain = s.query().map((f) => f.object).sort()
    ok(remain.join(',') === '值3,值4,值5', '★保留的是**更新的**（值3/4/5），删掉最旧的（值1/值2）')
    const lp = s.getLastPrune()
    ok(lp && lp.limit === 3 && lp.pruned >= 1, '淘汰**不静默**：getLastPrune() 记下条数与上限')
    ok(s.getStats().pruned === 2, '累计淘汰 2 条（每次落盘只删到刚好回到上限，不一次清空）')
  }
  {
    // ★#277 修法（2026-10-08）：原夹具**在调用 revoke 之前**就已经因为上限淘汰了目标值 ——
    //   mk(2) 下 upsert(1..3) 时长度 3 > 2 ⇒ 值1（confirmedAt 最旧）当场被年龄淘汰；
    //   随后的 revokeBySource('src-old') 作用在**已不存在的记录**上 ⇒ 返回 revoked=0，
    //   而两条断言（值1 不在、size=2）都因「它早就没了」而恒真 ⇒ 只验证了普通年龄淘汰，
    //   **撤销优先这条语义从未被验证**（报告者离线复现即此）。
    //   修法：① 上限放宽到 3，使 revoke 在记录**仍在库中**时发生，并断言 revoked > 0；
    //        ② 把被撤销项设为**比另一条更晚**写入 ⇒ 纯年龄淘汰会先删更旧的那条，
    //           只有「撤销优先」才会先删被撤销项 ⇒ 本用例因此具备鉴别力。
    const s = mk(3)
    s.upsert(cand(1))                              // confirmedAt=1001（最旧，未被撤销）
    s.upsert(cand(2, { provenance: ['src-old'] })) // confirmedAt=1002（将被撤销，比值1 新）
    s.upsert(cand(3))                              // confirmedAt=1003
    ok(s.size === 3, '#277 前置：撤销前 3 条都在库中（revoke 作用在真实记录上）')
    const rev = s.revokeBySource('src-old')
    ok(rev && rev.ok === true && rev.revoked > 0,'★#277 revokeBySource 真的撤销了记录（revoked=' + (rev && rev.revoked) + '，旧夹具恒为 0）')
    s.upsert(cand(4)) // 再挤一次，触发淘汰（over=1）
    const objs = s.query().map((f) => f.object)
    ok(!objs.includes('值2'), '★已撤销的（值2）优先被清掉')
    ok(objs.includes('值1'), '★鉴别力：**更旧但未撤销**的（值1）反而存活 ⇒ 清掉的是撤销项而非最旧项')
    ok(!objs.includes('值2') && objs.includes('值1') && objs.includes('值3') && objs.includes('值4'),
      '#277 幸存集合逐字匹配：' + JSON.stringify(objs))
    ok(s.size === 3, '仍收敛到上限 3')
    // 反向对照：把同一批记录按**纯年龄**排序，应删 值1 —— 证明本夹具确实能区分两种口径
    const ageOrder = [1, 2, 3, 4].map((n) => 1000 + n)
    ok(ageOrder[0] === 1001, '#277 反向对照：纯年龄口径下最旧的是 值1（故撤销优先必须删 值2 才具鉴别力）')
  }
  {
    const s = mk(2)
    s.upsert(cand(1, { sourceKind: 'explicit', sourceClass: 'user-memory', confidence: 0.95 })) // 重要
    s.upsert(cand(2))
    s.upsert(cand(3))
    s.upsert(cand(4))
    const objs = s.query().map((f) => f.object)
    ok(objs.includes('值1'), '★「比较老但比较重要」的（用户明说 + 高置信）**没有被先删**')
    ok(!objs.includes('值2') && !objs.includes('值3'), '先删的是不重要的旧推断项')
    const lp = s.getLastPrune()
    ok(lp && lp.protected === 0, 'protected=0：尚未轮到删重要项（上限够用）')
  }
  {
    const s = createFactStorePre({ io: { save() {}, load() { return [] }, clear() {} } })
    ok(s.retentionLimit() === 1000, '★未配置时默认上限 = 1000（用户拍板值）')
    const bad = createFactStorePre({ config: { maxFacts: 'oops' }, io: { save() {}, load() { return [] }, clear() {} } })
    ok(bad.retentionLimit() === 1000, '非法配置值回落默认 1000（不出现 NaN 上限 ⇒ 不误删）')
  }

  console.log('== ③ #102 工作区上限：不再硬编码 30，改配置 + 活跃度排序 ==')
  {
    // 去注释后再断言 —— 否则会命中**我自己写的**「旧实现：`if (out.size >= 30) return`」注释
    // （本仓踩过多次的「子串假通过/假失败」坑）。
    const INDEX_CODE = INDEX.replace(/\/\*[\s\S]*?\*\//g, '').split(/\r?\n/).map((l) => l.replace(/\/\/.*$/, '')).join('\n')
    ok(!/out\.size >= 30/.test(INDEX_CODE), '★硬编码 `out.size >= 30` 已从**可执行代码**中消失（回归即红）')
    ok(/workspaceDiscoverMax: 200/.test(INDEX), 'DEFAULT_CONFIG 有 workspaceDiscoverMax（默认 200）')
    ok(!/out\.size >= walkLimit/.test(INDEX_CODE) && !/const walkLimit = cap \* 5/.test(INDEX_CODE),
      '#618：遍历不再按 walkLimit 提前停（避免漏掉目录序靠后但更活跃的 cwd）')

    // ── #618 真行为验收：隔离 DSH_HOME，真建 session.v4.jsonl.zstd，真调 discoverWorkspaces() ──
    // 必须在动态 import MemoryEngine（audit-engine 内部再加载 lib/index.js）之前设好 DSH_HOME。
    const discTmp = mkdtempSync(path.join('C:/Users/JH Z/AppData/Local/Temp', 'followup-102-i618-'))
    const prevDshHome = process.env.DSH_HOME
    try {
      const home = path.join(discTmp, 'dsh-home')
      const sessionsDir = path.join(home, 'sessions')
      mkdirSync(sessionsDir, { recursive: true })
      process.env.DSH_HOME = home
      const { MemoryEngine } = await import(pathToFileURL(path.join(ROOT, 'tests', 'lib', 'audit-engine.mjs')).href)
      const engine = new MemoryEngine()
      ok(path.resolve(path.dirname(engine._configPath)) === path.resolve(home),
        '隔离前置：MemoryEngine 配置目录指向临时 DSH_HOME（绝不扫真实 ~/.dsh/sessions）')

      const newestCwd = 'D:/i618-ws/zzz-newest'
      const baseMs = Date.now() - 3_600_000
      // 30 个不同 cwd：最新 mtime 的放在字母序最末尾的目录 zzz-newest
      for (let i = 0; i < 30; i++) {
        const isNewest = i === 29
        const slugDir = isNewest ? 'zzz-newest' : 'ws-' + String(i).padStart(3, '0')
        const dirPath = path.join(sessionsDir, slugDir, 's-618-' + i)
        mkdirSync(dirPath, { recursive: true })
        const cwd = isNewest ? newestCwd : 'D:/i618-ws/cwd-' + String(i).padStart(3, '0')
        const filePath = path.join(dirPath, 'session.v4.jsonl.zstd')
        const hdr = JSON.stringify({ type: 'session', version: 4, id: 's-618-' + i, cwd }) + '\n'
        writeFileSync(filePath, zstdCompressSync(Buffer.from(hdr, 'utf8')))
        const mt = isNewest ? baseMs + 100_000_000 : baseMs + i * 1000
        utimesSync(filePath, new Date(mt), new Date(mt))
      }

      engine.config.workspaceDiscoverMax = 3
      const top3 = await engine.discoverWorkspaces()
      ok(Array.isArray(top3) && top3.length === 3 && top3[0] === newestCwd,
        '#618 行为①：cap=3 返回长度 3 且最新 mtime（目录名 zzz-newest 排字母序最后）排第一（got=' + JSON.stringify(top3) + '）')

      engine.config.workspaceDiscoverMax = 50
      const all30 = await engine.discoverWorkspaces()
      ok(Array.isArray(all30) && all30.length === 30 && new Set(all30).size === 30,
        '#102 保护②：cap=50 时 30 个 cwd 全部发现，无硬编码 30 截断（got=' + (all30 && all30.length) + '）')
      ok(all30.discoveryMeta && all30.discoveryMeta.omitted === 0 && all30.discoveryMeta.notice === '',
        '#618 负路径：未超上限时 omitted=0 且不产生 [降级] notice')

      engine.config.workspaceDiscoverMax = 'bad'
      const badCap = await engine.discoverWorkspaces()
      ok(Array.isArray(badCap) && badCap.length === 30 && badCap.discoveryMeta && badCap.discoveryMeta.cap === 200 && !Number.isNaN(badCap.discoveryMeta.cap),
        '#618 行为③：workspaceDiscoverMax="bad" 回落 200、不抛 NaN（got cap=' + (badCap.discoveryMeta && badCap.discoveryMeta.cap) + '）')

      engine.config.workspaceDiscoverMax = 3
      const capped = await engine.discoverWorkspaces()
      ok(!!(capped.discoveryMeta && capped.discoveryMeta.omitted === 27),
        '#618 行为④：cap=3 时 discoveryMeta.omitted === 30 - 3 = 27（got=' + (capped.discoveryMeta && capped.discoveryMeta.omitted) + '）')
      ok(!!(capped.discoveryMeta && typeof capped.discoveryMeta.notice === 'string' && capped.discoveryMeta.notice.includes('[降级]')),
        '#618 行为④：omitted>0 时 discoveryMeta.notice 含 [降级]')
    } catch (eDisc) {
      ok(false, '#618 discoverWorkspaces 行为测试不抛异常：' + ((eDisc && eDisc.stack) || eDisc))
    } finally {
      if (prevDshHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = prevDshHome
      try { rmSync(discTmp, { recursive: true, force: true }) } catch (_) {}
    }
  }

  console.log('== ④ 接线：index.js 确实用了批控制 + 把上限传给了 store ==')
  {
    ok(/engine\._hubIoFactory = hubIo/.test(INDEX), 'io 工厂挂到 engine（跨块可取到批控制）')
    ok(/ioFactory\.beginBatch\(\)/.test(INDEX) && /ioFactory\.endBatch\(\)/.test(INDEX), 'feed 循环确实开关了批')
    ok(/\} finally \{[\s\S]{0,400}endBatch\(\)/.test(INDEX), '★endBatch 放在 finally（任何一行抛错都不把改动留在内存不落盘）')
    // ★2026-11-09（1.2 第1步）：断言意图不变（index.js 必须把 factRetentionMax 传给 store），
    //   但落点从单行对象字面量改成了多行对象（同批加入 maxConflicts）⇒ 正则改为允许任意空白/换行。
    ok(/createFactStorePre\(\{[\s\S]{0,300}?get maxFacts\(\) \{ return Number\(engine\.config\.factRetentionMax\) \|\| 1000 \}/.test(INDEX),
      'index.js 把 factRetentionMax 传给 fact store')
    ok(/factRetentionMax: 1000/.test(INDEX), 'DEFAULT_CONFIG 有 factRetentionMax（默认 1000）')
    ok(/getLastPrune: \(\) =>/.test(FACT) && /const retentionLimit = \(\) =>/.test(FACT) && /retentionLimit,/.test(FACT), 'fact store 暴露淘汰痕迹与上限（可诊断）')
  }
} finally {
  try { rmSync(tmp, { recursive: true, force: true }) } catch (_) {}
}

console.log('\n== followup-110-102 结果 == PASS ' + pass + ' / FAIL ' + fail)
if (fail > 0) process.exitCode = 1