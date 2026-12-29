import assert from 'node:assert/strict';
import test from 'node:test';
import { readDeliveryHistoryPage } from '../../lib/injection/delivery-history.js';

const MAIN = 'dsh:auto-memory-pre';
const M6 = 'dsh:m6-reference-tail-pre';
const SECRET = 'PRIVATE-DELIVERY-FIXTURE';
const TIME = 1700000000000;

function sessionFixture() {
  const events = [];
  return {
    get seq() { return events.length; },
    reads: [],
    snapshotEvents(offset, end) {
      assert.ok(Number.isSafeInteger(offset) && offset >= 0);
      assert.ok(Number.isSafeInteger(end) && end <= this.seq);
      assert.ok(end >= offset && end - offset <= 768, 'snapshot stays within the event budget');
      this.reads.push([offset, end]);
      return events.slice(offset, end);
    },
    add(type, data = {}, attributes = {}) {
      const seq = this.seq;
      events.push({ type, data, seq, time: TIME + seq, ...attributes });
      return seq;
    },
  };
}

function section(name, text) {
  return { name, text };
}

function snapshot(channel, sections = [section(channel, 'a')], fields = {}) {
  return { kind: 'auto-memory', form: 'snapshot', channel, sections, ...fields };
}

function append(session, source, attributes = {}) {
  return session.add('user/message', {
    role: 'user',
    id: SECRET + '-id',
    content: [{ type: 'text', text: SECRET + '-body' }],
    source,
  }, { surfaceOp: 'append', ...attributes });
}

function receipt(stepStartSeq, fields = {}) {
  return {
    version: 1, stepStartSeq, stepSeq: 99, tier: 'human_full', trigger: 'water',
    waterBand: 50, waterReset: false, compactionSeq: 0, ...fields,
  };
}

function page(session, options) {
  const reads = session.reads.length;
  const result = readDeliveryHistoryPage(session, options);
  assert.equal(result.status, 'ready');
  assert.ok(session.reads.length - reads <= 1, 'one bounded snapshot per query');
  assert.ok(result.rows.length <= 25);
  return result;
}

function sequences(result) {
  return result.rows.map(row => row.seq);
}

function expectedRow(seq, kind, bytes, fields = {}) {
  return { seq, at: TIME + seq, turn: null, step: null, kind, bytes, ...fields };
}

test('projects only actual delivery appends, named UTF-8 sections, and allowed metadata', () => {
  const session = sessionFixture();
  const oldMain = append(session, snapshot(MAIN, [section(MAIN, '古')], { reason: 'human-input' }));
  session.add('turn/start', { turn: 4 });
  const stepStart = session.add('step/start', { turn: 4, step: 2, model: SECRET + '-model' });
  const main = append(session, snapshot(MAIN, [section(MAIN, '界😀'), section('unrelated', SECRET)], {
    autoMemoryDelivery: receipt(stepStart, { path: SECRET + '-path' }),
  }));
  const m6 = append(session, snapshot(M6, [section(M6, 'é\n'), section(MAIN, SECRET)], {
    autoMemoryDelivery: receipt(stepStart),
  }));
  const clearedMain = append(session, snapshot(MAIN, [], { autoMemoryDelivery: receipt(stepStart) }));
  const clearedM6 = append(session, snapshot(M6, []));
  session.add('step/end', { turn: 4, step: 2 });

  const combined = append(session, {
    kind: 'runtime-context', form: 'snapshot', reason: 'human-input',
    sections: [section(MAIN, '猫'), section('platform', SECRET), section(M6, '🐈'), section(MAIN, 'z')],
  });
  const mainOnly = append(session, { kind: 'runtime-context', form: 'snapshot', sections: [section(MAIN, 'a')] });
  const m6Only = append(session, { kind: 'runtime-context', form: 'snapshot', sections: [section(M6, 'é')] });
  append(session, { kind: 'runtime-context', form: 'snapshot', sections: [] });
  append(session, { kind: 'runtime-context', form: 'snapshot', sections: [section('platform', SECRET)] });
  append(session, snapshot(MAIN), { surfaceOp: { op: 'replace', startSeq: main, endSeq: main } });
  append(session, snapshot(M6), { surfaceOp: undefined });
  append(session, snapshot('unrelated'));
  append(session, snapshot(M6, [section(MAIN, SECRET)]));
  append(session, snapshot(MAIN, [section(MAIN, SECRET)], { form: 'delta' }));
  append(session, { kind: 'user', sections: [section(MAIN, SECRET)] });
  session.add('plugin:auto-memory/delivery-step', receipt(stepStart));

  const position = { turn: 4, step: 2 };
  const result = page(session);
  assert.deepEqual(result, {
    status: 'ready', beforeSeq: 0, afterSeq: session.seq - 1, hasOlder: false, hasNewer: false,
    rows: [
      expectedRow(m6Only, 'legacy-m6', 2),
      expectedRow(mainOnly, 'legacy-main', 1),
      expectedRow(combined, 'legacy-main+m6', 8),
      expectedRow(clearedM6, 'm6-clear', 0, position),
      expectedRow(clearedMain, 'main-clear', 0, position),
      expectedRow(m6, 'm6', 3, position),
      expectedRow(main, 'main', 7, { ...position, tier: 'human_full', trigger: 'water', waterBand: 50 }),
      expectedRow(oldMain, 'main', 3, { trigger: 'human-input' }),
    ],
  });
  assert.ok(!JSON.stringify(result).includes(SECRET));
});

test('keeps trigger and tier unknown for unverified legacy data and redacts malformed receipt fields', () => {
  const session = sessionFixture();
  const stepStart = session.add('step/start', { turn: 5, step: 1 });
  const malformed = append(session, snapshot(MAIN, [section(MAIN, SECRET)], {
    reason: SECRET,
    autoMemoryDelivery: receipt(stepStart, { tier: SECRET, trigger: { model: SECRET }, waterBand: SECRET }),
  }), { time: SECRET });
  const contradictory = append(session, snapshot(MAIN, undefined, {
    autoMemoryDelivery: receipt(stepStart + 1, { tier: 'run_slim', trigger: 'cadence', waterBand: 101 }),
  }));
  const unrecognized = append(session, snapshot(MAIN, undefined, {
    autoMemoryDelivery: receipt(stepStart, { version: 2 }),
  }));
  const reminder = append(session, snapshot(MAIN, undefined, {
    autoMemoryDelivery: receipt(stepStart, { tier: 'run_reminder', trigger: 'reminder', waterBand: null }),
  }));

  const result = page(session);
  assert.deepEqual(result.rows, [
    expectedRow(reminder, 'main', 1, { turn: 5, step: 1, tier: 'run_reminder', trigger: 'reminder' }),
    expectedRow(unrecognized, 'main', 1, { turn: 5, step: 1 }),
    expectedRow(contradictory, 'main', 1, { tier: 'run_slim', trigger: 'cadence' }),
    expectedRow(malformed, 'main', SECRET.length, { at: null, turn: 5, step: 1 }),
  ]);
  const output = JSON.stringify(result);
  assert.ok(!output.includes(SECRET));
  for (const field of ['stepStartSeq', 'stepSeq', 'waterReset', 'compactionSeq']) {
    assert.ok(!output.includes(field));
  }
});

test('binds a native step across the cursor and leaves distant and invalid steps unknown', () => {
  const session = sessionFixture();
  session.add('step/start', { turn: 1, step: 3 });
  session.add('tool/notification');
  const early = append(session, snapshot(MAIN));
  for (let index = 0; index < 70; index++) session.add('tool/notification');
  const distant = append(session, snapshot(M6));
  session.add('step/start', { turn: 2, step: SECRET });
  const invalid = append(session, snapshot(MAIN));
  session.add('step/start', { turn: 2, step: 1 });
  session.add('turn/end', { turn: 2 });
  const closed = append(session, snapshot(MAIN));

  assert.deepEqual(page(session, { afterSeq: early - 1 }).rows, [
    expectedRow(closed, 'main', 1),
    expectedRow(invalid, 'main', 1),
    expectedRow(distant, 'm6', 1),
    expectedRow(early, 'main', 1, { turn: 1, step: 3 }),
  ]);
});

test('caps dense pages at 25 and traverses exclusive cursors without duplicates in either direction', () => {
  const session = sessionFixture();
  for (let index = 0; index < 80; index++) append(session, snapshot(MAIN));

  const tail = page(session);
  assert.deepEqual(sequences(tail), Array.from({ length: 25 }, (_, index) => 79 - index));
  assert.deepEqual([tail.beforeSeq, tail.afterSeq, tail.hasOlder, tail.hasNewer], [55, 79, true, false]);

  const older = page(session, { beforeSeq: tail.beforeSeq });
  assert.deepEqual(sequences(older), Array.from({ length: 25 }, (_, index) => 54 - index));
  assert.deepEqual([older.beforeSeq, older.afterSeq, older.hasOlder, older.hasNewer], [30, 54, true, true]);
  assert.deepEqual(page(session, { afterSeq: older.afterSeq }), tail);

  const newer = page(session, { afterSeq: 29 });
  assert.deepEqual(newer, older);
  const first = page(session, { afterSeq: -1 });
  assert.deepEqual(sequences(first), Array.from({ length: 25 }, (_, index) => 24 - index));
  assert.deepEqual([first.beforeSeq, first.afterSeq, first.hasOlder, first.hasNewer], [0, 24, false, true]);
  assert.deepEqual(sequences(page(session, { beforeSeq: 42, afterSeq: 38 })), [41, 40, 39]);
  assert.deepEqual(sequences(page(session, { beforeSeq: 0 })), []);
  assert.deepEqual(sequences(page(session, { afterSeq: tail.afterSeq })), []);
});

test('sparse pages progress over bounded snapshots in both directions', () => {
  const session = sessionFixture();
  for (let index = 0; index < 4001; index++) {
    if (index === 1850) append(session, snapshot(M6));
    else session.add('tool/notification');
  }

  for (const newer of [false, true]) {
    let cursor = newer ? -1 : session.seq;
    const seen = [];
    let emptyPages = 0;
    for (let index = 0; index < 10; index++) {
      const result = page(session, newer ? { afterSeq: cursor } : { beforeSeq: cursor });
      seen.push(...sequences(result));
      if (result.rows.length === 0) emptyPages++;
      const next = newer ? result.afterSeq : result.beforeSeq;
      assert.ok(newer ? next > cursor : next < cursor, 'sparse pages advance by the consumed event span');
      cursor = next;
      if (newer ? !result.hasNewer : !result.hasOlder) break;
    }
    assert.equal(cursor, newer ? session.seq - 1 : 0);
    assert.deepEqual(seen, [1850]);
    assert.ok(emptyPages > 1);
  }
});

test('empty sessions have ready zero boundaries, incompatible sessions are unavailable', () => {
  const session = sessionFixture();
  assert.deepEqual(page(session), {
    status: 'ready', rows: [], beforeSeq: 0, afterSeq: -1, hasOlder: false, hasNewer: false,
  });
  assert.deepEqual(session.reads, []);
  const unavailable = { status: 'unavailable', rows: [], hasOlder: false, hasNewer: false };
  assert.deepEqual(readDeliveryHistoryPage(), unavailable);
  assert.deepEqual(readDeliveryHistoryPage({ seq: 2, snapshotEvents: () => [] }), unavailable);
});
