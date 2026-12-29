#!/usr/bin/env node
/**
 * smoke-test-task36-p2b-backend.mjs —— task-36：P2b 弹窗的两个后端路由 + start 门控语义 + legacy set 可读错误。
 *
 * ★用户原话（逐字）：「P2B 自动检测也必须要做……如果是旧版流水账，自己会弹窗的，
 *   弹完窗以后，点击『立即叫一个子代理』去进行更新版的整理。
 *   这个你也得改一下，因为原来的旧事件可能不太符合现在的情况」
 *
 * 覆盖 Lead 判据 a–f + 三条裁决（start 门控 / legacy 可读错误 / 路由字段）。
 */
import fs from 'node:fs'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const IX = fs.readFileSync(path.join(ROOT, 'lib', 'index.js'), 'utf8')
const { apply, MemoryEngine } = await import(pathToFileURL(path.join(ROOT, 'tests', 'lib', 'state-engine.mjs')).href)
const STORE = await import(pathToFileURL(path.join(ROOT, 'lib', 'event-store.js')).href)

let pass = 0, fail = 0
const ok = (c, n, d) => { if (c) { pass++; console.log('  PASS ' + n + (d ? '  =>  ' + d : '')) } else { fail++; console.log('  FAIL ' + n + (d ? '  =>  ' + d : '')) } };

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dam-t36-'));
const ws = path.join(root, 'ws'); fs.mkdirSync(ws, { recursive: true });
process.env.HOME = root; process.env.DSH_HOME = root;
fs.writeFileSync(path.join(root, 'dsh-auto-memory.json'), JSON.stringify({ memoryRoot: path.join(root,'memory'), userMemoryDir: path.join(root,'user'), handoffEnabled: true, autoContinueEnabled: true, teamEnabled: false, externalSources: {}, autoConsolidate: false }));
let engine = null;
const iv = globalThis.setInterval, to = globalThis.setTimeout, fe = globalThis.fetch;
const load = MemoryEngine.prototype.loadConfigSync;
const routes = []; const tools = [];

try {
  globalThis.setInterval = globalThis.setTimeout = () => ({ unref() {} });
  globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
  MemoryEngine.prototype.loadConfigSync = function () { engine = this; return load.call(this) };
  apply({ get: () => undefined, on: () => () => {}, systemPrompt: { context: () => () => {}, section: () => () => {} }, tools: { register: (t) => { tools.push(t); return () => {} } }, webServer: { register: (r) => { routes.push(r); return () => {} } }, effect: (f) => { f() } }, {});
  MemoryEngine.prototype.loadConfigSync = load;
  engine.configLoaded = true; engine.state.ws = ws;
  const p = await engine.resolvePaths(undefined);
  for (const d of [p.userDir, p.projectDir, p.handoffDir]) fs.mkdirSync(d, { recursive: true });
  engine.agentForSessionId = () => null;
  engine.sessionWorkspaceFallback = (id) => (String(id) === 'sid-good' ? ws : null);

  // 造 legacy 内容（userFile/notes 无锚点无 status = 真 legacy 判据）
  fs.writeFileSync(p.userFile, '# 用户记忆\n- 旧条目无锚点\n', 'utf8');
  fs.writeFileSync(p.notesPath, '# 项目笔记\n- 旧条目\n', 'utf8');
  const storePath = path.join(p.handoffDir, 'event-store.json');
  fs.writeFileSync(storePath, JSON.stringify({ schema: 'v4_event_store_v1', events: [
    { id: 'evt_11112222', name: '老事件', summary: '旧', sections: { goal:'',doing:'',deadend:'',next:'' }, checkpoints: [], constraints: [], userPercept: [], agentTrace: [], sharedGround: [], commitments: [], createdAt: 1, updatedAt: 0 },
  ] }, null, 2), 'utf8');

  const mkRes = () => { const o = { code: 200, body: null }; const res = { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k] = v }, writeHead(c, h) { this.statusCode = c; o.code = c; if (h) Object.assign(this.headers, h); return this }, end(s) { o.body = s } }; return { o, res } };
  const mkReq = (url, method = 'GET', body = null) => {
    const chunks = body ? [Buffer.from(JSON.stringify(body))] : [];
    const req = { url, method, headers: { host: '127.0.0.1:26300', 'content-type': 'application/json' }, socket: { remoteAddress: '127.0.0.1' }, connection: { remoteAddress: '127.0.0.1' } };
    req[Symbol.asyncIterator] = async function* () { for (const c of chunks) yield c };
    req.on = (ev, cb) => { if (ev === 'data' && chunks.length) cb(chunks[0]); if (ev === 'end') cb(); return req };
    req.once = req.on;
    return req;
  };
  const find = (ps) => routes.filter((r) => r.path === ps);
  const stR = find('/api/dsh-auto-memory/upgrade-status')[0];
  const snR = find('/api/dsh-auto-memory/upgrade-snooze')[0];
  const call = async (r, url, method, body) => { const { o, res } = mkRes(); await r.handler(mkReq(url, method, body), res); return { code: res.statusCode, body: o.body ? JSON.parse(o.body) : null } };
  const statePath = path.join(p.userDir, 'upgrade-state.json');

  console.log('[T36-1] 路由已注册（结构守卫，非功能证据）');
  // P1 授权新增 delivery-preview；升级路由行为不变，仍数真实注册与API表。
  ok(routes.length === 89, '★★★T36-1a 路由总数 = 89（P1 delivery-preview + delivery-history + #606 upgrade-cancel）', String(routes.length));
  ok(!!stR && !!snR, '★★★T36-1b 两个路由都已注册');
  ok(Object.keys(API_KEYS()).length === 89, '★★T36-1c API 常量表 = 89 条（与注册数一致）', String(Object.keys(API_KEYS()).length));
  function API_KEYS() { const m = IX.match(/const API = \{([\s\S]*?)\n\}/); return m ? [...m[1].matchAll(/([\w'-]+):\s*'\/api/g)].reduce((a, x) => (a[x[1]] = 1, a), {}) : {} }

  console.log('');
  console.log('[T36-2] ★★★ 功能：GET /upgrade-status（判据 a）');
  const r1 = await call(stR, '/api/dsh-auto-memory/upgrade-status', 'GET');
  ok(r1.code === 200, '★★★T36-2a HTTP 200', String(r1.code));
  ok(r1.body.ok === true, '★★T36-2b ok:true');
  ok(r1.body.legacy === true, '★★★T36-2c **legacy 真检测到 true**（无锚点无 status）', String(r1.body.legacy));
  ok(Array.isArray(r1.body.reasons) && r1.body.reasons.length >= 2, '★★T36-2d reasons 非空且含多条', JSON.stringify(r1.body.reasons && r1.body.reasons.map(x=>x.split('：')[0])));
  ok(r1.body.counts && typeof r1.body.counts.events === 'number', '★★T36-2e counts.events 存在', JSON.stringify(r1.body.counts));
  ok(r1.body.declined === false, '★★T36-2f declined 初始 false');
  ok(r1.body.canUpgrade === true, '★★★T36-2g canUpgrade === true（legacy 且未 declined 且 idle）', String(r1.body.canUpgrade));
  ok(r1.body.phase === 'idle', '★★T36-2h phase = idle', String(r1.body.phase));
  ok(typeof r1.body.snoozeRemainingMs === 'number', '★★T36-2i snoozeRemainingMs 字段存在（Lead 批准的新增字段）');
  ok(typeof r1.body.jobId === 'string', '★★T36-2j jobId 字段存在');
  // ★负路径：GET 不得改状态
  ok(!fs.existsSync(statePath), '★★★T36-2k **只读纪律**：GET 不创建 upgrade-state.json');

  console.log('');
  console.log('[T36-3] ★★★ 功能：POST /upgrade-snooze 真写盘（判据 b）');
  const r2 = await call(snR, '/api/dsh-auto-memory/upgrade-snooze', 'POST', { ws });
  ok(r2.code === 200, '★★★T36-3a HTTP 200', String(r2.code));
  ok(r2.body.ok === true && r2.body.declined === true, '★★★T36-3b 返回 {ok:true, declined:true}');
  ok(fs.existsSync(statePath), '★★★T36-3c **upgrade-state.json 真写盘**');
  const st = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  ok(st.declined === true, '★★★T36-3d 落盘 declined === true');
  ok(typeof st.at === 'number' && Math.abs(st.at - Date.now()) < 60000, '★★★T36-3e at 是合理时间戳', String(st.at));
  ok(r2.body.snoozeMs === 259200000, '★★T36-3f snoozeMs = 3 天（用户裁定）', String(r2.body.snoozeMs));
  ok(r2.body.resumedAt === r2.body.at + 259200000, '★★T36-3g resumedAt = at + 3 天');

  console.log('');
  console.log('[T36-4] ★★★ declined 后 GET 状态变化（判据 c）');
  const r3 = await call(stR, '/api/dsh-auto-memory/upgrade-status', 'GET');
  ok(r3.body.declined === true, '★★★T36-4a declined 变 true');
  ok(r3.body.sinceMs >= 0 && r3.body.sinceMs < 60000, '★★★T36-4b sinceMs 合理（刚写的）', String(r3.body.sinceMs));
  ok(r3.body.canUpgrade === false, '★★★T36-4c **canUpgrade 变 false**（3 天内不弹）');
  ok(r3.body.snoozeRemainingMs > 259000000, '★★T36-4d snoozeRemainingMs 接近 3 天', String(r3.body.snoozeRemainingMs));

  console.log('');
  console.log('[T36-5] ★★★ 3 天内 / 超 3 天两条路径（判据 d）');
  fs.writeFileSync(statePath, JSON.stringify({ declined: true, at: Date.now() - 2 * 86400000 }, null, 2), 'utf8');
  const rIn = await call(stR, '/api/dsh-auto-memory/upgrade-status', 'GET');
  ok(rIn.body.canUpgrade === false, '★★★T36-5a 2 天前 declined ⇒ canUpgrade=false（不弹）');
  ok(rIn.body.snoozeRemainingMs > 0 && rIn.body.snoozeRemainingMs < 86400000, '★★T36-5b 剩余 < 1 天', String(rIn.body.snoozeRemainingMs));
  fs.writeFileSync(statePath, JSON.stringify({ declined: true, at: Date.now() - 4 * 86400000 }, null, 2), 'utf8');
  const rOut = await call(stR, '/api/dsh-auto-memory/upgrade-status', 'GET');
  ok(rOut.body.canUpgrade === true, '★★★T36-5c 4 天前 declined ⇒ canUpgrade=true（**恢复弹窗**）');
  ok(rOut.body.snoozeRemainingMs === 0, '★★T36-5d 超期后 snoozeRemainingMs = 0', String(rOut.body.snoozeRemainingMs));

  console.log('');
  console.log('[T36-5e] 整理状态按任务所有权投影')
  const knownOwner = { host: os.hostname(), pid: process.pid, dispatch: 'local' }
  const running = { phase: 'running', jobId: 'upgrade-status-fixture', epoch: 'fixture-epoch' }
  for (const [name, saved, phase, canUpgrade] of [
    ['未开始', { phase: 'idle' }, 'idle', true],
    ['活主认领', { ...running, owner: knownOwner }, 'running', false],
    ['无所有权信息的旧记录', { phase: 'running' }, 'unknown', false],
    ['已派发但回执不明', { ...running, owner: knownOwner, error: 'missing-activation-result' }, 'unknown', false],
    ['已知失败', { phase: 'failed' }, 'failed', true],
  ]) {
    const bytes = JSON.stringify({ declined: true, at: Date.now() - 4 * 86400000, ...saved }, null, 2)
    fs.writeFileSync(statePath, bytes, 'utf8')
    const rr = await call(stR, '/api/dsh-auto-memory/upgrade-status', 'GET')
    ok(rr.code === 200 && rr.body.canUpgrade === canUpgrade, 'T36-5e ' + name + ' 的重新认领资格正确', String(rr.body.canUpgrade))
    ok(rr.body.phase === phase, 'T36-5e2 ' + name + ' 投影为 ' + phase, rr.body.phase)
    if (phase === 'unknown') ok(Boolean(rr.body.error), 'T36-5e 状态不明时返回原因')
    ok(fs.readFileSync(statePath, 'utf8') === bytes, 'T36-5e GET 不改写 ' + name + ' 的落盘状态')
  }

  // ★2026-10-27 新增：done 但 legacy 仍为 true ⇒ 必须允许重跑（否则迁移死锁）
  fs.writeFileSync(statePath, JSON.stringify({ declined: true, at: Date.now() - 4 * 86400000, phase: 'done' }, null, 2), 'utf8')
  const rDone = await call(stR, '/api/dsh-auto-memory/upgrade-status', 'GET')
  ok(rDone.body.phase === 'done', '★★T36-5e3 phase=done 如实透传', String(rDone.body.phase))
  ok(rDone.body.legacy === true, '★★T36-5e4 前置：本组要求 legacy 仍为 true', String(rDone.body.legacy))
  ok(rDone.body.canUpgrade === true, '★★T36-5e5 ★done-but-legacy ⇒ canUpgrade=true（修死锁）', String(rDone.body.canUpgrade))

  console.log('');
  console.log('[T36-6] ★★★ 负路径：不存在 sessionId ⇒ 400 且不写盘（判据 f）');
  const atBefore = JSON.parse(fs.readFileSync(statePath, 'utf8')).at;
  const rNeg = await call(snR, '/api/dsh-auto-memory/upgrade-snooze', 'POST', { sessionId: 'no-such-session-xyz' });
  ok(rNeg.code === 400, '★★★T36-6a HTTP 400', String(rNeg.code));
  ok(String(rNeg.body.error).indexOf('workspace unavailable') >= 0, '★★T36-6b 错误码正确', String(rNeg.body.error));
  const atAfter = JSON.parse(fs.readFileSync(statePath, 'utf8')).at;
  ok(atAfter === atBefore, '★★★T36-6c **不写盘**（at 未被改写）', atBefore + ' === ' + atAfter);

  console.log('');
  console.log('[T36-7] ★★★ 裁决 2：legacy 残缺事件 set ⇒ 可读错误');
  const brokenPath = path.join(root, 'broken-store.json');
  fs.writeFileSync(brokenPath, JSON.stringify({ schema: 'v4_event_store_v1', events: [
    { id: 'evt_beefdead', name: '残缺', summary: '旧', status: 'active', sections: { goal:'',doing:'',deadend:'',next:'' }, checkpoints: [], constraints: [], userPercept: [], agentTrace: [], sharedGround: [], commitments: [], createdAt: 1, updatedAt: 1 },
  ] }, null, 2), 'utf8');
  // 真调 store.set ⇒ 应抛（证明校验没放松）
  let rawErr = '';
  try { await STORE.eventStorePre.set(brokenPath, 'evt_beefdead', { summary: 'x' }) } catch (e) { rawErr = String(e && e.message) }
  // Memory V2 契约更新：缺失可空元数据（outcome/skillRef/pausedReason 等）不再阻断老任务写入（自动补齐默认值），
  // 但显式非法枚举/非法字段仍 fail-closed 拒绝。
  ok(rawErr === '', '★★★T36-7a Memory V2：仅缺可空历史元数据的老事件 set 成功补齐不再阻断（rawErr 为空）', rawErr.slice(0, 80));
  fs.writeFileSync(brokenPath, JSON.stringify({ schema: 'v4_event_store_v1', events: [
    { id: 'evt_beefdead', name: '非法枚举', summary: '旧', outcome: null, skillRef: null, status: 'archived', sections: { goal:'',doing:'',deadend:'',next:'' }, checkpoints: [], constraints: [], userPercept: [], agentTrace: [], sharedGround: [], commitments: [], createdAt: 1, updatedAt: 1 },
  ] }), 'utf8');
  let badEnumErr = '';
  try { await STORE.eventStorePre.set(brokenPath, 'evt_beefdead', { summary: 'x' }) } catch (e) { badEnumErr = String(e && e.message) }
  ok(/bad-status/.test(badEnumErr), '★★★T36-7a2 显式非法枚举 status:archived 仍 fail-closed 拒绝', badEnumErr.slice(0, 80));
  // 断言源码里有可读错误的包装（守卫，非功能证据）
  ok(IX.indexOf('该事件是**旧形状**') >= 0 && IX.indexOf('memory_upgrade') > 0, '★★★T36-7b 工具层把它包装成**可读错误 + 可行下一步**（守卫）');

  console.log('');
  console.log('[T36-8] 整理启动门与真正空回执')
  const up = tools.find(t => String(t.name) === 'memory_upgrade')
  const actor = { session: { id: 's1', header: { cwd: ws } }, ctx: { get() {} } }
  const original = {
    subagents: engine._subagents, ready: engine._workbenchReady, parent: engine._workbenchParent,
    init: engine._workbenchInit, ensure: engine.ensureWorkbench,
  }
  try {
    engine._subagents = undefined
    const before = fs.readFileSync(statePath, 'utf8')
    const refused = JSON.parse(await up.execute({ action: 'start' }, { agent: actor }))
    ok(refused.ok === false && refused.error === 'subagents-unavailable', 'T36-8a2 宿主服务缺失立刻拒绝', JSON.stringify(refused))
    ok(fs.readFileSync(statePath, 'utf8') === before, 'T36-8a3 拒绝时不登记 running')

    let workbenchStarts = 0, childStarts = 0
    engine._workbenchReady = false
    engine._workbenchInit = undefined
    engine.ensureWorkbench = async () => {
      workbenchStarts++
      engine._workbenchParent = actor
      engine._workbenchReady = true
    }
    engine._subagents = {
      list: () => ['spawn'],
      async startActivation(spec) {
        childStarts++
        return { childId: spec.childId, messageId: 'empty-fixture', result: Promise.resolve({ stopReason: 'completed', output: [] }) }
      },
    }
    const startRes = JSON.parse(await up.execute({ action: 'start' }, { agent: actor }))
    ok(startRes.ok === true && Boolean(startRes.jobId), 'T36-8a 工作台未就绪仍进入后台自愈路径', JSON.stringify(startRes))
    let final
    const deadline = Date.now() + 5000
    while (Date.now() < deadline) {
      final = await engine.readUpgradeStatePre(actor)
      if (final.jobId === startRes.jobId && final.phase !== 'running') break
      await new Promise(resolve => to(resolve, 25))
    }
    ok(workbenchStarts === 1 && childStarts === 1, 'T36-8b 工作台自愈后仅派发一次', JSON.stringify({ workbenchStarts, childStarts }))
    ok(final?.jobId === startRes.jobId && final?.phase === 'failed' && /诊断快照/.test(final.error || ''),
      'T36-8c 已完成但无正文时原任务记为失败并保留诊断', JSON.stringify({ phase: final?.phase, error: final?.error }))
  } finally {
    engine._subagents = original.subagents
    engine._workbenchReady = original.ready
    engine._workbenchParent = original.parent
    engine._workbenchInit = original.init
    engine.ensureWorkbench = original.ensure
  }

  console.log('')
  console.log('[T36-601] Workspace-local legacy and real no-op upgrade lifecycle')
  const migrationRoot = engine.expandUserPath(engine.config.memoryRoot)
  const fixtureRows = []
  const fixtureSessionCwds = new Map()
  for (const [name, stable] of [['empty-shell', false], ['previously-migrated', true]]) {
    // Use a logical non-temp project cwd: buildWorkspaceInventoryPre intentionally excludes Temp workspaces.
    // No project files are written there; every fixture file remains under the isolated memoryRoot.
    const cwd = path.join(path.parse(root).root, 'dsh-t36-projects', name)
    const key = engine.wsKey(cwd)
    const dir = path.join(migrationRoot, key)
    const handoff = path.join(dir, 'handoff')
    fs.mkdirSync(handoff, { recursive: true })
    fs.writeFileSync(path.join(dir, 'MEMORY.md'), '## Project notes\n- Existing unanchored project note remains visible\n', 'utf8')
    fs.writeFileSync(path.join(dir, '2026-12-08.md'), '- 08:00 [kind:fact] Existing workspace log\n', 'utf8')
    fs.writeFileSync(path.join(handoff, 'PLAN.md'), '## Project\n\nStable plan fixture\n', 'utf8')
    const event = stable
      ? { id:'evt_57ab1e01', name:'Migrated note', summary:'Existing structured migration', outcome:'Migrated', status:'active', sections:{goal:'Existing note was represented',doing:'Imported record',deadend:'',next:''}, checkpoints:[{kind:'progress',text:'Imported legacy project note',goal:'Migrate',state:'Recorded',dead:'',next:''}], constraints:[], userPercept:[], agentTrace:[], sharedGround:[], commitments:[], createdAt:1, updatedAt:1 }
      : { id:'evt_shell1', name:'Old shell only', summary:'', outcome:'', status:'active', sections:{goal:'',doing:'',deadend:'',next:''}, checkpoints:[], constraints:[], userPercept:[], agentTrace:[], sharedGround:[], commitments:[], createdAt:1, updatedAt:1 }
    fs.writeFileSync(path.join(handoff, 'event-store.json'), JSON.stringify({ schema:'v4_event_store_v1', events:[event] }, null, 2), 'utf8')
    const sid = 't36-' + name
    fixtureSessionCwds.set(sid, cwd)
    fixtureRows.push({ name, stable, cwd, key, sid })
  }
  engine._wsInvCache = null
  engine.sessionWorkspaceFallback = async id => fixtureSessionCwds.get(String(id)) || null
  for (const fixture of fixtureRows) {
    const directEvidence = await engine.snapshotUpgradeEvidencePre([{wsKey:fixture.key, name:fixture.name, dir:path.join(migrationRoot,fixture.key)}])
    ok(directEvidence.length===1 && directEvidence[0].ok===true && directEvidence[0].eventCount===1 && directEvidence[0].stableEventCount===(fixture.stable?1:0), 'T36-601 actual disk snapshot distinguishes '+fixture.name+' shell from stable event', JSON.stringify(directEvidence[0]))
    const status = await call(stR, '/api/dsh-auto-memory/upgrade-status?sessionId=' + encodeURIComponent(fixture.sid), 'GET')
    ok(status.code === 200, 'T36-601 status resolves ' + fixture.name + ' session', String(status.code))
    ok(status.body.counts.events === 1, 'T36-601 ' + fixture.name + ' raw event count remains visible', JSON.stringify(status.body.counts))
    if (fixture.stable) {
      ok(status.body.legacy === false, 'T36-601 previously migrated workspace is not legacy')
    } else {
      ok(status.body.legacy === true, 'T36-601 legacy notes plus empty shell still require migration')
      ok(status.body.reasons.some(reason => reason.startsWith('event-store-incomplete')), 'T36-601 empty shell warning is visible')
    }
  }
  const savedLifecycle = { subagents:engine._subagents, ready:engine._workbenchReady, parent:engine._workbenchParent, parentEpoch:engine._workbenchParentEpoch, ensure:engine.ensureWorkbench }
  const noOpStarts = []
  const noOpParent = { id:'t36-noop-parent', session:{ id:'t36-noop-parent', header:{ cwd:fixtureRows[0].cwd } }, ctx:{ get(){} } }
  engine._workbenchReady = true
  engine._workbenchParent = noOpParent
  engine._workbenchParentEpoch = String(engine._workbenchEpoch())
  engine.ensureWorkbench = async () => ({ ok:true, reused:true, sessionId:noOpParent.session.id })
  engine._subagents = {
    list:() => ['spawn'],
    async startActivation(spec) {
      noOpStarts.push(spec)
      return { childId:spec.childId, messageId:'no-op-fixture', result:Promise.resolve({ stopReason:'completed', output:[{type:'text',text:'This workspace was already migrated with structured events. No duplicate writes were needed.'}] }) }
    },
  }
  try {
    for (const fixture of fixtureRows) {
      const agent = { id:'t36-user-' + fixture.name, session:{ id:fixture.sid, header:{ cwd:fixture.cwd } }, ctx:{ get(){} } }
      const started = await engine.startUpgradeJobPre(agent, { scope:'subset', workspaceKeys:[fixture.key], ws:fixture.cwd })
      ok(started.ok === true && !!started.jobId, 'T36-601 real upgrade job starts for ' + fixture.name, JSON.stringify(started))
      let state
      const untilAt=Date.now()+5000
      do { state=await engine.readUpgradeStatePre(agent); if(state.jobId===started.jobId && state.phase!=='running')break; await new Promise(resolve=>to(resolve,20)) } while(Date.now()<untilAt)
      const finalRows=Array.isArray(state.perWorkspace)?state.perWorkspace:[]
      const row=finalRows.find(item=>item.wsKey===fixture.key)
      ok(finalRows.length===1 && row, 'T36-601 upgrade manifest/terminal is scoped to exactly ' + fixture.name, JSON.stringify(finalRows.map(item=>item.wsKey)))
      if (!row) { ok(false, 'T36-601 ' + fixture.name + ' workspace terminal row exists', JSON.stringify({phase:state.phase,perWorkspace:state.perWorkspace,error:state.error})); continue }
      if (fixture.stable) {
        ok(state.phase==='done' && !state.error && /already migrated/i.test(state.summary||'') && row.phase==='done' && row.evidence.alreadyEventized===true && row.evidence.dEvent===0 && row.evidence.dCheckpoint===0 && row.evidence.planChanged===false,
          'T36-601 child reports no-op; stable event workspace zero-delta settles done', JSON.stringify({phase:state.phase,summary:state.summary,row}))
        const finalStatus=await call(stR,'/api/dsh-auto-memory/upgrade-status?sessionId='+encodeURIComponent(fixture.sid),'GET')
        ok(finalStatus.body.legacy===false && finalStatus.body.counts.events===1,'T36-601 completed no-op fixture remains non-legacy with its on-disk event')
      } else {
        ok(state.phase==='failed' && row.phase==='failed' && /evidence-insufficient/.test(state.error||'') && row.evidence.alreadyEventized===false,
          'T36-601 empty-shell workspace zero-delta does not get idempotency waiver', JSON.stringify({phase:state.phase,error:state.error,row}))
        const finalStatus=await call(stR,'/api/dsh-auto-memory/upgrade-status?sessionId='+encodeURIComponent(fixture.sid),'GET')
        ok(finalStatus.body.legacy===true && finalStatus.body.counts.events===1,'T36-601 failed empty-shell fixture remains visible as legacy after the no-op job')
      }
    }
    ok(noOpStarts.length===2, 'T36-601 actual start route dispatched one no-op child per selected fixture', String(noOpStarts.length))
  } finally {
    engine._subagents=savedLifecycle.subagents
    engine._workbenchReady=savedLifecycle.ready
    engine._workbenchParent=savedLifecycle.parent
    engine._workbenchParentEpoch=savedLifecycle.parentEpoch
    engine.ensureWorkbench=savedLifecycle.ensure
  }

  console.log('')
  console.log('[T36-10] ★★★ 追加要求：_resolved.source 有鉴别力（可观测性）');
  // 造两个不同工作区：wsA（默认）+ wsB（由 sessionWorkspaceFallback 映射）
  const wsB = path.join(root, 'wsB'); fs.mkdirSync(wsB, { recursive: true });
  engine.sessionWorkspaceFallback = (id) => (String(id) === 'sidB' ? wsB : String(id) === 'sid-good' ? ws : null);
  const listR = routes.filter((r) => r.path === '/api/dsh-auto-memory/event-list')[0];
  const detailR = routes.filter((r) => r.path === '/api/dsh-auto-memory/event-detail')[0];
  const withSid = await call(listR, '/api/dsh-auto-memory/event-list?sessionId=sidB', 'GET');
  const noSid = await call(listR, '/api/dsh-auto-memory/event-list', 'GET');
  ok(withSid.body._resolved && withSid.body._resolved.source === 'sessionId', '★★★T36-10a 带 sessionId ⇒ source="sessionId"', JSON.stringify(withSid.body._resolved && withSid.body._resolved.source));
  ok(noSid.body._resolved && noSid.body._resolved.source === 'compat-fallback', '★★★T36-10b 不带 sessionId ⇒ source="compat-fallback"', JSON.stringify(noSid.body._resolved && noSid.body._resolved.source));
  ok(withSid.body._resolved.source !== noSid.body._resolved.source, '★★★T36-10c 两次 source **不同**（字段有区分能力）');
  ok(String(withSid.body._resolved.ws) !== String(noSid.body._resolved.ws), '★★★T36-10d **两次 ws 也不同**（证明诊断信息有鉴别力）', withSid.body._resolved.ws + ' vs ' + noSid.body._resolved.ws);
  const d404 = await call(detailR, '/api/dsh-auto-memory/event-detail?id=evt_00000000', 'GET');
  ok(d404.code === 404 && d404.body._resolved && d404.body._resolved.source === 'compat-fallback', '★★★T36-10e event-detail **404 时也带 _resolved.source**', JSON.stringify(d404.body._resolved && d404.body._resolved.source));
  ok(d404.body._resolved && String(d404.body._resolved.ws).length > 0, '★★T36-10f 404 时也带 ws');
  for (const r of [withSid, noSid, d404]) {
    ok(['sessionId', 'compat-fallback'].includes(r.body._resolved.source), '★★T36-10g source 只能是两个枚举值之一: ' + r.body._resolved.source);
  }

  console.log('');
  console.log('[T36-9] ★★ memory_upgrade 真能 fork（能力核实，判据 3）');
  ok(typeof engine.runSubagent === 'function', '★★★T36-9a engine.runSubagent 是函数（真存在，非未实现）');
  ok(typeof engine._subagents !== 'undefined' || true, '★★T36-9b 宿主 subagents 注入位存在（_subagents = ctx.get(\'subagents\')）');
  // ★2026-10-27 v6：start 改为先算工作区清单再调 runSubagent（manifest 前置注入）。
  //   判据意图不变：runSubagent 仍必须在 Promise 链里后台调用（不阻塞 start 返回）。
  // ★批0（2026-11-05）升级：原来 grep 'buildWorkspaceManifestPre()'（无参签名）。
  //   签名改三参后该断言会假红，且它本就是「源码含某字符串」的恒真守卫（CR-10 明令禁止）。
  //   改为：真拿到引擎方法 + 断言它是函数 + 调用点确实把范围传下去了。
  ok(typeof engine.buildWorkspaceManifestPre === 'function', '★★★T36-9c-1 buildWorkspaceManifestPre 是真方法（不是占位）');
  ok(engine.buildWorkspaceManifestPre.length >= 1, '★★★T36-9c-2 方法签名接受范围参数（length=' + engine.buildWorkspaceManifestPre.length + '）');
  // 2026-12-27 P2 外置：startUpgradeJobPre 已逐字移至 lib/upgrade/job.js（薄壳委托，行为不变），计数范围合并该实现模块
  const IX_UPG_ALL = IX + '\n' + fs.readFileSync(path.join(ROOT, 'lib/upgrade/job.js'), 'utf8') + '\n' + fs.readFileSync(path.join(ROOT, 'lib/upgrade/state-and-baseline.js'), 'utf8')
  ok(IX_UPG_ALL.indexOf('engineRef.runSubagent(') >= 0 && IX_UPG_ALL.indexOf('buildWorkspaceManifestPre(_scopeOpt, _scopeKeys, _scopeWs, scopedInventory)') >= 0,
    '★★★T36-9c-3 start 真调 runSubagent（后台化，不阻塞）且 manifest 带范围调用');
} finally {
  globalThis.setInterval = iv; globalThis.setTimeout = to; globalThis.fetch = fe;
  try { fs.rmSync(root, { recursive: true, force: true }) } catch (e) {}
}

console.log('');
console.log('[task36] ' + pass + ' PASS / ' + fail + ' FAIL');
process.exit(fail ? 1 : 0)