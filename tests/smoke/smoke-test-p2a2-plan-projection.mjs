#!/usr/bin/env node
/**
 * smoke-test-p2a2-plan-projection.mjs —— P2a 第二批第 2 组：lib/projection/plan.js 外置验收。
 *
 * 纪律（CR-10）：真 import 新共享模块导出函数 + 真 MemoryEngine 薄壳双通道对照；真 fs 临时工作区；
 * 覆盖 CAS、user 区保护、老化归档、迁移屏障与 archivePlanZeroCostPre 零额度归档；
 * 对关键闸做「在 projection/plan.js 源码上真实变异 → 动态 import → 原断言判据必红」反证。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { writePlanSnapshotPre, archivePlanZeroCostPre, setPlanProjectionDiagPre } from '../../lib/projection/plan.js'
import { planRevisionPre, planCardsPre, readPlanPre } from '../../lib/plan-store.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const MOD_URL = pathToFileURL(path.join(ROOT, 'lib', 'projection', 'plan.js')).href
const MOD_SRC = fs.readFileSync(new URL(MOD_URL), 'utf8')
const IX_SRC = fs.readFileSync(path.join(ROOT, 'lib', 'index.js'), 'utf8')

const prevHome = process.env.DSH_HOME
const tmpRoot = fs.mkdtempSync(path.join(process.env.TEMP || process.env.TMP || ROOT, 'p2a2-plan-'))
process.env.DSH_HOME = path.join(tmpRoot, 'home')
fs.mkdirSync(process.env.DSH_HOME, { recursive: true })

let pass = 0, fail = 0
const ok = (cond, name, extra) => {
  if (cond) { pass++; console.log('  ok - ' + name + (extra === undefined ? '' : ' (' + extra + ')')) }
  else { fail++; console.error('  FAIL - ' + name + (extra === undefined ? '' : ' | 实得 ' + JSON.stringify(extra))) }
}

let mutCounter = 0
async function importMutated(patches, label) {
  let src = MOD_SRC
  for (const [needle, repl] of patches) {
    assert.ok(src.includes(needle), '变异锚必须存在(' + label + '): ' + needle)
    src = src.replace(needle, repl)
  }
  const rewritten = src.replace(/from '(\.\.\/[^']+)'/g, (_, rel) => 'from ' + JSON.stringify(new URL(rel, MOD_URL).href))
  return import('data:text/javascript;base64,' + Buffer.from(rewritten, 'utf8').toString('base64') + '#' + label + '-' + (mutCounter++))
}

try {
  console.log('=== A. 结构契约与无循环依赖 ===')
  ok(typeof writePlanSnapshotPre === 'function' && writePlanSnapshotPre.constructor.name === 'AsyncFunction',
    'A1 writePlanSnapshotPre 导出为 async 函数')
  ok(typeof archivePlanZeroCostPre === 'function' && archivePlanZeroCostPre.constructor.name === 'AsyncFunction',
    'A2 archivePlanZeroCostPre 导出为 async 函数')
  const codeOnly = MOD_SRC.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
  ok(!/from\s+['"][^'"]*index\.js['"]/.test(codeOnly), 'A3 新模块零 import lib/index.js（无循环依赖）')
  ok(IX_SRC.includes('return writePlanSnapshotPre(this, projectDir, content, opts)') &&
     IX_SRC.includes('return archivePlanZeroCostExternalPre(this, agent, opts)'),
     'A4 index.js 两个薄壳签名与委托原样保留')

  console.log('=== B. writePlanSnapshotPre 真 import 行为（CAS / 用户区 / 老化 / 幂等 / 迁移屏障） ===')
  const { MemoryEngine } = await import('../lib/audit-engine.mjs')
  const eng = new MemoryEngine()
  eng.config = Object.assign({}, eng.config, {
    memoryRoot: path.join(tmpRoot, 'mem-root'),
    projectMemoryDir: '',
    criteriaGate: false,
    boardMode: 'legacy',
    teamEnabled: false,
  })
  eng._assertTeamActionPre = () => {}
  const projectDir = path.join(tmpRoot, 'proj1')
  const planFile = path.join(projectDir, 'handoff', 'PLAN.md')

  const doc1 = '# 项目全貌\n\n## 目标\n构建共享白板模块\n'
  const r1 = await eng.writePlanSnapshot(projectDir, doc1)
  ok(r1 && r1.ok === true && r1.committed === true && !r1.archived && r1.revision === planRevisionPre(r1.final),
    'B1 薄壳首建成功、返回 revision/committed/final 完整', r1 && r1.revision)
  ok(fs.existsSync(planFile) && (await fs.promises.readFile(planFile, 'utf8')).includes('构建共享白板模块'),
    'B2 PLAN.md 真实落盘且含正文')

  const curDisk1 = await readPlanPre(planFile)
  const r2 = await writePlanSnapshotPre(eng, projectDir, curDisk1, { expectedRevision: planRevisionPre(curDisk1) })
  ok(r2 && r2.ok === true && !r2.archived, 'B3 同内容重写幂等、不产生冗余归档')

  const stale = await eng.writePlanSnapshot(projectDir, doc1 + '\n新行', { expectedRevision: 'deadbeef' })
  ok(stale && stale.ok === false, 'B4 CAS 过期 expectedRevision 拒绝写入', stale && (stale.code || stale.error))
  await fs.promises.writeFile(planFile, (await fs.promises.readFile(planFile, 'utf8')) + '\n外部手写追加\n', 'utf8')
  const conflictRes = await eng.writePlanSnapshot(projectDir, doc1 + '\n覆盖内容', { expectedRevision: planRevisionPre(doc1) })
  ok(conflictRes && conflictRes.ok === false, 'B5 外部修改后旧 expectedRevision 拒绝覆盖')

  const withUser = '# 标题\n\n## 当前\n\n<!-- user -->\n用户手写区A\n<!-- /user -->\n'
  const baseUser = await eng.writePlanSnapshot(projectDir, withUser, { expectedRevision: planRevisionPre(await readPlanPre(planFile)) })
  ok(baseUser.ok === true, 'B6 含用户区基线写入成功')
  const curUserDisk = await readPlanPre(planFile)
  const tryStripUser = curUserDisk.replace(/<!--\s*user\s*-->[\s\S]*?<!--\s*\/user\s*-->/, '')
  const rUser = await eng.writePlanSnapshot(projectDir, tryStripUser, { expectedRevision: planRevisionPre(curUserDisk) })
  ok(rUser && rUser.ok === false && rUser.error === 'plan-user-region-protected',
    'B7 ★用户区减少保护：plan-user-region-protected 生效且磁盘未变', rUser && rUser.error)

  const projHist = path.join(tmpRoot, 'proj-hist')
  const histDoc = '# 白板\n\n## 当前状态\n正在做 P2a\n\n## 踩坑记录\n旧坑A\n\n## 历史进展\n旧进展B\n'
  const rHist = await eng.writePlanSnapshot(projHist, histDoc)
  ok(rHist && rHist.ok === true && rHist.movedHistory === 2 && rHist.historyPath && fs.existsSync(rHist.historyPath),
    'B8 老化归档搬移 2 个历史/踩坑节到 history 簿', rHist && rHist.movedHistory)
  const finalPlanText = await readPlanPre(path.join(projHist, 'handoff', 'PLAN.md'))
  ok(finalPlanText.includes('正在做 P2a') && !finalPlanText.includes('旧坑A') && !finalPlanText.includes('旧进展B'),
    'B9 当前 PLAN.md 只保留非历史节')

  // 变异反证 M1：删掉 plan.js 内的用户区减少早退（配 checkMutationPre 恒过桩隔离判据层）⇒ B7 判据必红
  {
    const needleUser = "if (incoming.split(user).length < existing.split(user).length) return { ok: false, error: 'plan-user-region-protected' }"
    const m = await importMutated([[needleUser, 'if (false) return { ok: false, error: \'plan-user-region-protected\' }']], 'M1-user-region-off')
    const fakeE = {
      config: { memoryRoot: '' }, _settingsMigrationActive: false, _settingsPlanFlights: null,
      _assertTeamActionPre() {}, wbWsKeyPre: () => 'ws',
      checkMutationPre: () => ({ ok: true }),
      async writeSidecarEntryPre() { return { ok: true } }, async appendSidecarEventPre() {}, memToday: () => '2026-01-01',
    }
    const projU = path.join(tmpRoot, 'proj-user-mut')
    fs.mkdirSync(path.join(projU, 'handoff'), { recursive: true })
    const uFile = path.join(projU, 'handoff', 'PLAN.md')
    const baseU = '# 基线\n\n## 节\n<!-- user -->\nKEEP_ME_USER\n<!-- /user -->\n'
    fs.writeFileSync(uFile, baseU, 'utf8')
    const curU = fs.readFileSync(uFile, 'utf8')
    const incomingBad = curU.replace(/<!--\s*user\s*-->[\s\S]*?<!--\s*\/user\s*-->/, '')
    fs.writeFileSync(uFile, curU, 'utf8')
    const origRes = await writePlanSnapshotPre(fakeE, projU, incomingBad, { expectedRevision: planRevisionPre(curU) })
    const diskAfterOrig = fs.readFileSync(uFile, 'utf8')
    fs.writeFileSync(uFile, curU, 'utf8')
    const mRes = await m.writePlanSnapshotPre(fakeE, projU, incomingBad, { expectedRevision: planRevisionPre(curU) })
    const diskAfterMut = fs.readFileSync(uFile, 'utf8')
    ok(diskAfterOrig === curU && !diskAfterMut.includes('KEEP_ME_USER'), 'B10b 原实现拒绝后磁盘逐字节不变，而变异体把 user 块覆盖删除落盘')
    ok(origRes && origRes.ok === false && origRes.error === 'plan-user-region-protected' && !(mRes && mRes.ok === false && mRes.error === 'plan-user-region-protected'),
      'B10 ★变异反证：删掉 plan-user-region-protected 早退后，原保护判据在变异体上必红', { orig: origRes && origRes.error, mutOk: mRes && mRes.ok })
  }

  // 变异反证 M2：摘除自愈并关闭 PLAN_CARD_DUPLICATE_ID 最后闸 ⇒ 原判据必红
  {
    const m = await importMutated([
      ['const healedEarly = healPlanDuplicateIdsPre(engine.wbWsKeyPre(projectDir), existing)', 'const healedEarly = { healed: 0, text: existing }'],
      ['const healedRes = healPlanDuplicateIdsPre(engine.wbWsKeyPre(projectDir), written)', 'const healedRes = { healed: 0, text: written }'],
      ['if (n > 1) {', 'if (false) {'],
    ], 'M2-dup-gate-off')
    const fakeE = {
      config: { memoryRoot: '' }, _settingsMigrationActive: false, _settingsPlanFlights: null,
      _assertTeamActionPre() {}, wbWsKeyPre: () => 'ws',
      checkMutationPre: () => ({ ok: true }),
      async writeSidecarEntryPre() { return { ok: true } }, async appendSidecarEventPre() {}, memToday: () => '2026-01-01',
    }
    const dupText = '## A\n<!-- memory:mem_' + 'a'.repeat(32) + ' -->\nx\n\n## B\n<!-- memory:mem_' + 'a'.repeat(32) + ' -->\ny\n'
    const projDup = path.join(tmpRoot, 'proj-dup')
    fs.mkdirSync(path.join(projDup, 'handoff'), { recursive: true })
    const projOrigDup = path.join(tmpRoot, 'proj-dup-orig')
    fs.mkdirSync(path.join(projOrigDup, 'handoff'), { recursive: true })
    const mRes = await m.writePlanSnapshotPre(fakeE, projDup, dupText, {})
    const oRes = await writePlanSnapshotPre(fakeE, projOrigDup, dupText, {})
    const countIds = (txt) => { const ids = planCardsPre(txt).map(c => c.id).filter(Boolean); return ids.length - new Set(ids).size }
    const mText = await readPlanPre(path.join(projDup, 'handoff', 'PLAN.md'))
    const oText = await readPlanPre(path.join(projOrigDup, 'handoff', 'PLAN.md'))
    ok(mRes && mRes.ok === true && countIds(mText) >= 1 && oRes && oRes.ok === true && countIds(oText) === 0,
      'B11 ★变异反证：同时摘除自愈+关闭最后重复闸后，变异体把重复 id 写进了磁盘（重复数=' + countIds(mText) + '），而原实现通过自愈保证落盘 0 重复', { mDup: countIds(mText), oDup: countIds(oText) })
  }

  {
    const projMig = path.join(tmpRoot, 'proj-mig')
    fs.mkdirSync(path.join(projMig, 'handoff'), { recursive: true })
    eng._settingsMigrationActive = true
    const rMig = await eng.writePlanSnapshot(projMig, '# 迁移中禁止写\n')
    eng._settingsMigrationActive = false
    ok(rMig && rMig.ok === false && rMig.error === 'settings-migration-active' && !fs.existsSync(path.join(projMig, 'handoff', 'PLAN.md')),
      'B12 settings-migration-active 迁移窗口拒绝写入且不产生 PLAN.md')
  }

  console.log('=== C. archivePlanZeroCostPre 真 import 行为（薄壳 + 直调一致性 + 变异） ===')
  {
    const wsPath = path.join(tmpRoot, 'ws-arch')
    fs.mkdirSync(path.join(wsPath, 'handoff'), { recursive: true })
    const upgStates = []
    const fakeEng = {
      config: { memoryRoot: '' }, _settingsMigrationActive: false, _settingsPlanFlights: null,
      projectDirOf: (ws) => ws,
      async resolvePaths() { return { projectDir: wsPath } },
      async readUpgradeStatePre() { return { phase: 'idle' } },
      async writeUpgradeStatePre(_a, patch) { upgStates.push(patch); return { ok: true } },
      skeletonPlanTextPre: () => '# 骨架\n\n## 进度\n待填充\n',
      writePlanSnapshot(d, c, o) { return writePlanSnapshotPre(this, d, c, o) },
      async archivePlanZeroCostPre(a, o) { return archivePlanZeroCostPre(this, a, o) },
      checkMutationPre: () => ({ ok: true }),
      _assertTeamActionPre() {}, wbWsKeyPre: () => 'ws-arch',
      async writeSidecarEntryPre() { return { ok: true } }, async appendSidecarEventPre() {}, memToday: () => '2026-12-27',
    }
    await writePlanSnapshotPre(fakeEng, wsPath, '# 真实旧白板\n\n## 目标\n历史目标内容\n')
    const rA = await archivePlanZeroCostPre(fakeEng, undefined, { ws: wsPath })
    ok(rA && rA.ok === true && rA.archivedPlan && fs.existsSync(rA.archivedPlan.file) && rA.recreated,
      'C2 archivePlanZeroCostPre 直调成功归档并重建骨架', rA && rA.code)
    const recreatedText = await readPlanPre(path.join(wsPath, 'handoff', 'PLAN.md'))
    ok(recreatedText.includes('待填充') && !recreatedText.includes('历史目标内容'),
      'C3 白板已重置为骨架且不含旧内容')
    ok(upgStates.length === 1 && typeof upgStates[0].planArchivedAt === 'number' && !('phase' in upgStates[0]) && !('declined' in upgStates[0]),
      'C4 状态机只写 planArchivedAt/planArchiveFile（不碰 phase/declined）')

    const rA2 = await archivePlanZeroCostPre(fakeEng, undefined, { ws: wsPath })
    ok(rA2 && rA2.ok === true && rA2.skipped === 'already-skeleton', 'C5 已是骨架时幂等跳过（already-skeleton）', rA2 && rA2.skipped)

    const curBeforeU = await readPlanPre(path.join(wsPath, 'handoff', 'PLAN.md'))
    const withHandU = curBeforeU + '\n### 用户手写备注卡\n<!-- user -->\n我的手写备注绝不能丢\n<!-- /user -->\n'
    const wUserOk = await writePlanSnapshotPre(fakeEng, wsPath, withHandU, { expectedRevision: planRevisionPre(curBeforeU) })
    ok(wUserOk && wUserOk.ok === true, 'C6a 含手写 user 区白板基线写入成功')
    const diskBeforeArch = await readPlanPre(path.join(wsPath, 'handoff', 'PLAN.md'))
    const rUserA = await fakeEng.archivePlanZeroCostPre(undefined, { ws: wsPath })
    const diskAfterArch = await readPlanPre(path.join(wsPath, 'handoff', 'PLAN.md'))
    ok(rUserA && rUserA.ok === false && rUserA.code === 'plan-has-user-region' && diskAfterArch === diskBeforeArch,
      'C6 薄壳 archivePlanZeroCostPre 对手写 user 区硬拒（plan-has-user-region）且磁盘逐字节不变', rUserA && rUserA.code)

    {
      const m = await importMutated([['if (Array.isArray(protB) && protB.length) {', 'if (false) {']], 'M3-r7-off')
      const rMut = await m.archivePlanZeroCostPre(fakeEng, undefined, { ws: wsPath })
      const diskAfterMut = await readPlanPre(path.join(wsPath, 'handoff', 'PLAN.md'))
      ok(rMut && rMut.ok === true && !diskAfterMut.includes('我的手写备注绝不能丢'),
        'C7 ★变异反证：去掉 R7 手写区检查后变异体把手写 user 区覆盖归档成骨架（手写内容丢失）⇒ C6 保护判据必红', { mutOk: rMut && rMut.ok, code: rMut && rMut.code })
    }
  }
  setPlanProjectionDiagPre(() => {})
} finally {
  if (prevHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prevHome
  fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
}

console.log('\n[P2A2-PLAN-PROJECTION] PASS ' + pass + ' / FAIL ' + fail)
process.exit(fail ? 1 : 0)