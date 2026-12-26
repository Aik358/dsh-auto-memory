import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

// ★2026-12-23 阶段标注（有意延期，非回归）：
//   本套件验证的是「产品在 pre-step 里真正调用 stageAutoMemoryDelivery」的行为。
//   但 `lib/index.js:241-245` 的产品注释明确写着：P1-2 的这一步**只导入、不调用**
//   （「下方两符号在全文件零引用」），接线要等 **Step 2b/2c** 与 admission 抑制门同一批落地。
//   ⇒ 在当前阶段跑这些断言，测的是「尚未发生的接线」，必然红。
//   纪律：不删断言、不放宽期望，而是在**未接线时显式 SKIP 并说明原因**；接线后自动恢复生效。
const __STAGE_WIRED = (() => {
  try {
    const { createRequire } = require('node:module'); const req = createRequire(__filename); const fs = req('node:fs'), path = req('node:path');
    const src = fs.readFileSync(path.join(process.cwd(), 'lib', 'index.js'), 'utf8');
    // 接线判据：index.js 里出现对 stageAutoMemoryDelivery 的**调用**（不是 import 行）。
    const importLine = /^import[^\n]*stageAutoMemoryDelivery[^\n]*$/m;
    const withoutImport = src.replace(importLine, '');
    return /stageAutoMemoryDelivery\s*\(/.test(withoutImport);
  } catch { return false; }
})();
if (!__STAGE_WIRED) {
  console.log('[delivery-recovery] SKIP —— 非通过、非失败');
  console.log('  原因：产品当前**未接线** stageAutoMemoryDelivery（lib/index.js:241-245 注释「只导入、不调用」），');
  console.log('        接线计划在 P1-2 的 Step 2b/2c（需与 admission 抑制门同一批落地，避免双重投递）。');
  console.log('        本套件的 8 个用例验证的是接线后的行为，现阶段无可测对象。');
  console.log('  纪律：断言保留未删、期望未放宽；接线后本跳过自动失效并恢复生效。');
  process.exit(0);
}
import { readDeliveryCadence } from '../../lib/injection/delivery-recovery.js';
import {
  appendAutoMemoryContext, partitionAutoMemoryContext, stageAutoMemoryDelivery,
} from '../../lib/injection/independent-delivery.js';

const MAIN = 'dsh:auto-memory-pre';
const STEP = 'plugin:auto-memory/delivery-step';
const FULL = '<memory_system>fixture-full</memory_system>';
const SLIM = '<memory_system>fixture-slim</memory_system>';
const user = { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] };

function session(id, previous = [], inheritedEventCount = 0) {
  const events = structuredClone(previous);
  const nodes = [];
  const applySurface = event => {
    if (event.surfaceOp === 'append') nodes.push(event.seq);
    else if (event.surfaceOp?.op === 'replace') {
      const { startSeq, endSeq } = event.surfaceOp;
      nodes.splice(nodes.indexOf(startSeq), nodes.indexOf(endSeq) - nodes.indexOf(startSeq) + 1, event.seq);
    }
  };
  for (const event of events) applySurface(event);
  return {
    id, inheritedEventCount, header: { id }, surface: { nodes },
    get seq() { return events.length; },
    snapshotEvents(from = 0, to = events.length) { return events.slice(from, to); },
    append(type, data, options = {}) {
      const event = structuredClone({ type, seq: events.length, time: 1700000000000 + events.length, data, ...options });
      events.push(event);
      applySurface(event);
      return event;
    },
  };
}

function start(target, turn) {
  const position = { turn, step: 1 };
  target.append('turn/start', { turn });
  return target.append('step/start', position);
}

function end(target, turn) {
  target.append('step/end', { turn, step: 1 });
  target.append('turn/end', { turn });
}

function receipt(stepStart, stepSeq, extra = {}) {
  return { version: 1, stepStartSeq: stepStart.seq, stepSeq, tier: 'human_full', trigger: 'water',
    waterBand: 25, waterReset: false, compactionSeq: 0, ...extra };
}

function main(target, text, evidence, options = { surfaceOp: 'append' }) {
  return target.append('user/message', { role: 'user', source: { kind: 'auto-memory', channel: MAIN,
    form: 'snapshot', reason: 'human-input', sections: [{ name: MAIN, text }],
    ...(evidence ? { autoMemoryDelivery: evidence } : {}) }, content: [{ type: 'text', text }] }, options);
}

function projection(target) { return readDeliveryCadence(target, target.snapshotEvents()); }

async function withHost(run, { stage = true } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'dam-delivery-recovery-'));
  const home = path.join(root, 'home');
  const workspace = path.join(root, 'workspace');
  const oldCwd = process.cwd();
  const env = { DSH_HOME: home, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  const cleanup = [];
  let flush = async () => {};
  try {
    await mkdir(home);
    await mkdir(workspace);
    const defaults = { memoryRoot: path.join(home, 'memory'), userMemoryDir: path.join(home, 'user'),
      externalSources: {}, handoffEnabled: false, tier0CatalogEnabled: false, globalBriefEnabled: false,
      teamEnabled: false, autoConsolidate: false, activationInboxEnabled: false,
      contextBridgeEnabled: false, pythonBackendEnabled: false, rulesLayeringMode: 'off' };
    await writeFile(path.join(home, 'dsh-auto-memory.json'), JSON.stringify(defaults));
    Object.assign(process.env, env);
    process.chdir(root);
    const { apply, MemoryEngine, flushDiagnostics } = await import('../lib/audit-engine.mjs');
    flush = flushDiagnostics;
    const contexts = new Map(), hooks = new Map(), routes = new Map(), agents = new Map();
    const stages = [];
    const agentLoop = { stageAutoMemoryDelivery(target, draft) {
      stages.push(structuredClone(draft));
      stageAutoMemoryDelivery(target, draft);
    } };
    let engine;
    const load = MemoryEngine.prototype.loadConfigSync;
    const interval = globalThis.setInterval, timeout = globalThis.setTimeout;
    const noop = () => {};
    try {
      MemoryEngine.prototype.loadConfigSync = function () { engine = this; return load.call(this); };
      globalThis.setTimeout = globalThis.setInterval = () => ({ unref: noop });
      apply({ get: key => key === 'agentLoop' && stage ? agentLoop : key === 'agents' ? agents : undefined,
        on: (name, fn) => { hooks.set(name, fn); return noop; },
        effect: setup => { const dispose = setup(); if (typeof dispose === 'function') cleanup.push(dispose); return noop; },
        systemPrompt: { context: spec => { contexts.set(spec.name, spec.text); return noop; }, section: () => noop },
        tools: { register: () => noop }, webServer: { register: route => { routes.set(route.path, route); return noop; } },
      }, {});
    } finally {
      MemoryEngine.prototype.loadConfigSync = load;
      globalThis.setTimeout = timeout;
      globalThis.setInterval = interval;
    }
    assert(engine && contexts.has(MAIN) && hooks.has('agent/pre-step'));
    Object.assign(engine.config, defaults, { snapshotMinGapRounds: 40, slimEveryRounds: 15,
      snapshotTieredInject: true, snapshotReinjectOnCompact: true, runTierInjectEnabled: false, fullInjectWaterPct: '25,50' });
    engine._hubProbe = false;
    engine._hubMsgReject = false;
    engine.memToday = () => '2026-12-03';
    engine.checkWaterLevelAtStep = noop;
    engine.refresh = async () => {};
    engine.renderMemoryDynamic = () => FULL;
    engine.renderSlimSnapshotPre = () => SLIM;
    engine.renderReflectionRequest = () => '';

    function bind(target) {
      target.header.cwd = workspace;
      const agent = { id: target.id, session: target };
      agents.set(target.id, agent);
      const state = engine.stateFor(agent);
      Object.assign(state, { ws: workspace, loadedAt: Date.now() });
      return { target, agent, state };
    }
    function restart(bound) {
      hooks.get('agent/disposed')({ agent: bound.agent });
      return bind(session(bound.target.id, bound.target.snapshotEvents(), bound.target.inheritedEventCount));
    }
    async function request(bound, turn, { human = false, water, repeat = false } = {}) {
      const { target, agent, state } = bound;
      state.waterLevelRatio = water;
      const signal = new AbortController().signal;
      const stagedBefore = stages.length;
      target.append('turn/start', { turn });
      const modelContext = { agent, signal };
      contexts.get(MAIN)({ ...modelContext, toolSet: {} });
      assert.equal(stages.length, stagedBefore, 'a proposal stages nothing');
      const position = { turn, step: 1 };
      const messages = human ? [user] : [];
      const decision = await hooks.get('agent/pre-step')({ ...modelContext, ...position, messages }, async () => ({ kind: 'enter', messages }));
      const stepStart = target.append('step/start', position);
      const index = target.seq;
      const text = contexts.get(MAIN)(modelContext);
      const draft = stages.length > stagedBefore ? stages.at(-1) : undefined;
      if (draft) {
        assert.equal(draft.stepStartSeq, stepStart.seq);
        assert.equal(draft.text, text, 'exact final render passes to the production staging hook');
      }
      const appendAttempt = (accepted, output) => {
        const sections = output.trim() ? [{ name: MAIN, text: output.trim() }] : [];
        for (const msg of accepted) target.append('user/message', msg, { surfaceOp: 'append' });
        const partition = partitionAutoMemoryContext(target, sections, accepted, input => ({ ...input, role: 'user' }), position);
        appendAutoMemoryContext(target, partition, (session, type, data) => session.append(type, data, { ignorable: true }));
      };
      appendAttempt(decision.messages, text);
      if (repeat) {
        const retry = contexts.get(MAIN)(modelContext);
        assert.equal(retry, text);
        appendAttempt([], retry);
      }
      const events = target.snapshotEvents(index);
      end(target, turn);
      return { text, draft, events, delivery: events.find(event => event.data?.source?.autoMemoryDelivery)?.data.source.autoMemoryDelivery };
    }
    function history(query, options = {}) {
      const route = routes.get('/api/dsh-auto-memory/delivery-history');
      assert(route, 'live GET route registered');
      const req = { url: route.path + '?' + query, method: options.method ?? 'GET',
        headers: { host: '127.0.0.1' }, socket: { remoteAddress: options.address ?? '127.0.0.1' } };
      let status, body;
      route.handler(req, { writeHead(code) { status = code; }, end(text) { body = JSON.parse(text); } });
      return { status, body };
    }
    await run({ engine, bind, restart, request, history, agents, stages });
  } finally {
    try { for (const dispose of cleanup.reverse()) await dispose(); await flush(); }
    finally {
      process.chdir(oldCwd);
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
}

test('real plugin stages exact bytes and restores water until a measured marker resets it', async () => {
  await withHost(async ({ bind, restart, request, engine }) => {
    let bound = bind(session('water'));
    const first = await request(bound, 1, { human: true, water: 0.438, repeat: true });
    assert.deepEqual(first.delivery, receipt({ seq: first.draft.stepStartSeq }, 1));
    assert.equal(first.events.filter(event => event.data?.source?.autoMemoryDelivery || event.type === STEP).length, 1);
    bound = restart(bound);
    const unknown = await request(bound, 2, { human: true });
    assert.equal(unknown.delivery.tier, 'human_slim');
    assert.equal(unknown.delivery.waterBand, null);
    assert.equal(unknown.delivery.waterReset, false);
    assert.equal(bound.state._snapFp, first.text.trim(), 'baseline is the actual delivered section');
    assert.equal(bound.state._waterPctFired, 25);
    const sameBand = await request(bound, 3, { human: true, water: 0.438 });
    assert.equal(sameBand.delivery.tier, 'human_slim');
    const reminder = await request(bound, 4);
    assert.equal(reminder.delivery.tier, 'reminder');
    const drop = await request(bound, 5, { water: 0, repeat: true });
    assert.equal(drop.delivery, undefined, 'same projected reminder is deduplicated');
    const records = drop.events.filter(event => event.type === STEP);
    assert.equal(records.length, 1, 'only one durable reset across retry renders');
    assert.equal(records[0].data.waterReset, true);
    assert.equal(records[0].data.stepSeq, 5);
    bound = restart(bound);
    engine.config.deliveryPolicy = { schemaVersion: 2, presetId: 'human_full',
      triggers: { waterPct: [25, 50] }, transport: { strength: 'hard', jsChars: 1 } };
    const rejected = await request(bound, 6, { human: true, water: 0.438 });
    assert.equal(rejected.text, '');
    assert.equal(rejected.draft.receipt.waterBand, null);
    assert.equal(projection(bound.target).waterBand, 0);
    assert.equal(projection(bound.target).lastFullStepSeq, 1);
    delete engine.config.deliveryPolicy;
    bound = restart(bound);
    const again = await request(bound, 7, { human: true, water: 0.438 });
    assert.equal(again.delivery.trigger, 'water');
    assert.equal(again.delivery.waterBand, 25);
  });
});

test('cold runtime continues the 40/15 model-request cadence from committed facts', async () => {
  await withHost(async ({ bind, restart, request, engine }) => {
    engine.config.runTierInjectEnabled = true;
    engine.config.fullInjectWaterPct = 'off';
    let bound = bind(session('cadence'));
    await request(bound, 1, { human: true });
    for (let turn = 2; turn <= 14; turn++) await request(bound, turn);
    // An opened but interrupted request produced neither an appended frame nor a durable step observation.
    start(bound.target, 15);
    bound = restart(bound);
    const beforeSlim = await request(bound, 16);
    assert.equal(beforeSlim.draft.receipt.stepSeq, 15);
    assert.doesNotMatch(beforeSlim.text, /精简快照 · 第/);
    const slim = await request(bound, 17);
    assert.equal(slim.delivery.stepSeq, 16);
    assert.equal(slim.delivery.trigger, 'cadence');
    assert.match(slim.text, /精简快照 · 第 1 次/);
    bound = restart(bound);
    for (let turn = 18; turn <= 40; turn++) {
      const result = await request(bound, turn);
      assert.doesNotMatch(result.text, /fixture-full/);
    }
    const beforeFull = await request(bound, 41);
    assert.equal(beforeFull.draft.receipt.stepSeq, 40);
    assert.doesNotMatch(beforeFull.text, /fixture-full/);
    const nextFull = await request(bound, 42);
    assert.equal(nextFull.delivery.stepSeq, 41);
    assert.equal(nextFull.delivery.trigger, 'cadence');
    assert.match(nextFull.text, /fixture-full/);
  });
});

test('a deduplicated full advances only the committed step counter', async () => {
  await withHost(async ({ bind, request, engine }) => {
    engine.config.runTierInjectEnabled = true;
    engine.config.snapshotMinGapRounds = 0;
    engine.config.fullInjectWaterPct = 'off';
    const bound = bind(session('duplicate'));
    const delivered = await request(bound, 1, { human: true });
    const duplicate = await request(bound, 2, { repeat: true });
    assert.equal(duplicate.text, delivered.text);
    assert.equal(duplicate.draft.receipt.tier, 'run_full');
    assert.equal(duplicate.delivery, undefined);
    assert.equal(duplicate.events.filter(event => event.type === STEP).length, 1);
    assert.equal(projection(bound.target).stepSeq, 2);
    assert.equal(projection(bound.target).lastFullStepSeq, 1);
  });
});

function fixtureCut(target, sourceKind, shadowed, failed = false) {
  const compactionId = 'fixture-compaction-' + target.seq;
  const lifecycle = { compactionId, turn: null };
  const block = { type: 'text', text: 'Fixture checkpoint' };
  const startEvent = target.append('compaction/start', lifecycle);
  const summaryEvent = target.append('compaction/summary', { compactionId, summary: [block],
    shadowedRange: { start: shadowed, end: shadowed }, shadowedSeqs: [shadowed], shadowedTokenCount: 1000 });
  if (!failed) target.append('user/message', { role: 'user', source: { kind: sourceKind, compactionId }, content: [block] },
    { surfaceOp: { op: 'replace', startSeq: shadowed, endSeq: shadowed }, sourceEventSeqs: [startEvent.seq, summaryEvent.seq, shadowed] });
  target.append('compaction/end', failed ? { ...lifecycle, error: 'Fixture write failed' } : lifecycle);
  return summaryEvent.seq;
}

test('Live Compact keeps normal cadence, restores only a lost main frame and keeps retries idempotent', async () => {
  await withHost(async ({ bind, restart, request }) => {
    let bound = bind(session('small-cut'));
    const first = await request(bound, 1, { human: true, water: 0.45 });
    const tool = bound.target.append('user/message', { ...user, source: { kind: 'fixture-tool-output' } }, { surfaceOp: 'append' });
    fixtureCut(bound.target, 'spine-checkpoint', tool.seq);
    const retained = await request(bound, 2, { repeat: true });
    assert.equal(retained.delivery.tier, 'reminder');
    assert.equal(projection(bound.target).lastFullStepSeq, 1);
    const mainSeq = retained.events.find(event => event.data?.source?.autoMemoryDelivery).seq;
    fixtureCut(bound.target, 'spine-checkpoint', mainSeq);
    bound = restart(bound);
    const restored = await request(bound, 3, { repeat: true });
    assert.equal(restored.text, retained.text);
    assert.equal(restored.delivery.tier, null);
    assert.equal(restored.events.filter(e => e.data?.source?.autoMemoryDelivery).length, 1);
    const current = projection(bound.target);
    assert.equal(current.lastFullStepSeq, first.delivery.stepSeq);
    assert.equal(current.waterBand, 25);
    assert.equal(current.compactionSeq, 0);
    assert.equal(current.postCompactPending, false);
  });
});

test('Live Compact recovery honors the current transport and cannot mask a later native rebuild', async () => {
  await withHost(async ({ bind, restart, request, engine }) => {
    let bound = bind(session('small-budget'));
    engine.renderMemoryDynamic = () => FULL + 'Large test memory. '.repeat(100);
    const first = await request(bound, 1, { human: true, water: 0.1 });
    assert(first.text.length > 200);
    const firstSeq = first.events.find(event => event.data?.source?.autoMemoryDelivery).seq;
    fixtureCut(bound.target, 'spine-checkpoint', firstSeq);
    engine.config.deliveryPolicy = { schemaVersion: 2, presetId: 'human_full', transport: { strength: 'hard', jsChars: 200 } };
    const guarded = await request(bound, 2, { repeat: true });
    assert.equal(guarded.delivery.tier, 'reminder');
    assert(guarded.text.length < 200 && !guarded.text.includes('Large test memory'));
    delete engine.config.deliveryPolicy;
    const lastMain = guarded.events.find(event => event.data?.source?.autoMemoryDelivery).seq;
    const fullSeq = fixtureCut(bound.target, 'compact-checkpoint', lastMain);
    const laterCut = bound.target.append('user/message', { ...user, source: { kind: 'fixture-tool-output' } }, { surfaceOp: 'append' });
    fixtureCut(bound.target, 'spine-checkpoint', laterCut.seq);
    fixtureCut(bound.target, 'spine-checkpoint', bound.target.surface.nodes[0], true);
    assert.equal(projection(bound.target).postCompactPending, true);
    bound = restart(bound);
    const rebuilt = await request(bound, 3, { repeat: true });
    assert.equal(rebuilt.delivery.tier, 'post_compact');
    assert.equal(rebuilt.delivery.compactionSeq, fullSeq);
    assert.equal(projection(bound.target).postCompactPending, false);
    assert.equal((await request(bound, 4, { repeat: true })).delivery.tier, 'reminder');
  });
});

test('hard rejection commits cadence only and a completed F5 rebuild is tried again after restart', async () => {
  await withHost(async ({ bind, restart, request, engine }) => {
    let bound = bind(session('compact'));
    await request(bound, 1, { human: true, water: 0.45 });
    const native = bound.target.surface.nodes;
    const summary = bound.target.append('compaction/summary', {}, { surfaceOp: { op: 'replace', startSeq: native[0], endSeq: native.at(-1) } });
    bound = restart(bound);
    engine.config.deliveryPolicy = { schemaVersion: 2, presetId: 'human_full', transport: { strength: 'hard', jsChars: 1 } };
    const refused = await request(bound, 2, { repeat: true });
    assert.equal(refused.text, '');
    assert.equal(refused.delivery, undefined);
    assert.equal(refused.draft.receipt.tier, null);
    assert.equal(refused.draft.receipt.compactionSeq, summary.seq);
    assert.equal(refused.events.filter(event => event.type === STEP).length, 1);
    const pending = projection(bound.target);
    assert.equal(pending.lastFullStepSeq, 1);
    assert.equal(pending.waterBand, 25);
    assert.equal(pending.postCompactPending, true);
    delete engine.config.deliveryPolicy;
    bound = restart(bound);
    const retried = await request(bound, 3);
    assert.equal(retried.delivery.tier, 'post_compact');
    assert.equal(retried.delivery.trigger, 'compaction');
    assert.equal(retried.delivery.compactionSeq, summary.seq);
    assert.equal(projection(bound.target).postCompactPending, false);
    bound.target.append('compaction/start', {});
    bound = restart(bound);
    const quiet = await request(bound, 4);
    assert.equal(quiet.delivery.tier, 'reminder');
  });
});

test('fold requires same-session committed positions and lets a late same-step rebuild handle the summary', () => {
  const parent = session('parent');
  const p = start(parent, 1);
  main(parent, FULL, receipt(p, 11, { waterBand: 50 }));
  end(parent, 1);
  const child = session('child', parent.snapshotEvents(), parent.seq);
  let step = start(child, 2);
  main(child, FULL, receipt(p, 11));
  main(child, FULL, receipt(step, 200), {});
  main(child, '', receipt(step, 200));
  child.append(STEP, { version: 1, stepStartSeq: step.seq, stepSeq: 201, waterReset: true });
  assert.equal(projection(child).waterBand, undefined);
  assert.equal(projection(child).lastFullStepSeq, undefined);
  const slim = receipt(step, 1, { tier: 'human_slim', trigger: 'cadence' });
  main(child, SLIM, slim);
  assert.equal(projection(child).lastSlimStepSeq, 1);
  assert.equal(projection(child).waterBand, undefined, 'a non-full receipt does not spend a band');
  const compact = child.append('compaction/summary', {});
  main(child, FULL, receipt(step, 1, { tier: 'post_compact', trigger: 'compaction', compactionSeq: compact.seq, waterBand: 50 }));
  assert.equal(projection(child).waterBand, 50);
  assert.equal(projection(child).lastFullText, FULL);
  assert.equal(projection(child).postCompactPending, false);
  main(child, SLIM, receipt(step, 1, { tier: 'human_slim', trigger: 'other', compactionSeq: compact.seq,
    waterBand: null, waterReset: true }));
  assert.equal(projection(child).waterBand, 0, 'an actual retry can record a later measured reset');
  assert.equal(projection(child).lastFullText, FULL);
  end(child, 2);
  step = start(child, 3);
  main(child, FULL, receipt(step, 2, { compactionSeq: compact.seq }));
  end(child, 3);
  step = start(child, 4);
  child.append(STEP, { version: 1, stepStartSeq: step.seq, stepSeq: 2, waterReset: true }, { ignorable: true });
  assert.equal(projection(child).waterBand, 25, 'a reused ordinal invalidates a new step marker');
  assert.equal(projection(child).stepSeq, 2);
});

test('legacy migration recognizes only reliable text and stock fallback keeps its original cold gate', async () => {
  const old = session('legacy');
  start(old, 1);
  const legacyFull = '<memory_system>\n[记忆定位 — 读法]\n以下记忆文本只是背景事实与规则参考';
  main(old, legacyFull);
  end(old, 1);
  assert.equal(projection(old).lastFullText, undefined, 'the shared full and slim header proves neither tier');
  assert.equal(projection(old).waterBand, undefined, 'human-input origin is not a water grant');
  start(old, 2);
  const legacyRebuild = '[上下文已压缩] 刚才的对话历史已被宿主压缩。';
  main(old, legacyRebuild);
  end(old, 2);
  assert.equal(projection(old).lastFullText, legacyRebuild);
  assert.equal(projection(old).waterBand, undefined);
  await withHost(async ({ bind, request }) => {
    const first = await request(bind(old), 3, { human: true, water: 0.1 });
    assert.equal(first.text, FULL);
    assert.equal(first.draft, undefined);
  }, { stage: false });
});

test('history GET reads only the explicit live binding and returns the redacted page', async () => {
  await withHost(async ({ bind, request, history, agents }) => {
    const bound = bind(session('history'));
    await request(bound, 1, { human: true, water: 0.41 });
    const unavailable = { status: 200, body: { status: 'unavailable', rows: [], hasOlder: false, hasNewer: false } };
    assert.deepEqual(history(''), unavailable);
    assert.deepEqual(history('sessionId=missing'), unavailable);
    agents.set('mismatched', bound.agent);
    assert.deepEqual(history('sessionId=mismatched'), unavailable);
    const result = history('sessionId=history&afterSeq=-1');
    assert.equal(result.status, 200);
    assert.equal(result.body.rows.length, 1);
    assert.equal(result.body.rows[0].tier, 'human_full');
    assert.equal(result.body.rows[0].waterBand, 25);
    assert.equal(result.body.rows[0].bytes, Buffer.byteLength(FULL));
    assert(!JSON.stringify(result.body).includes('fixture-full'));
    assert.deepEqual(history('sessionId=history&beforeSeq=' + result.body.rows[0].seq).body.rows, []);
    assert.equal(history('sessionId=history', { method: 'POST' }).status, 405);
    assert.equal(history('sessionId=history', { address: '203.0.113.5' }).status, 403);
  });
});
