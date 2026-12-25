import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readDeliveryCompaction } from '../../lib/injection/delivery-compaction.js';

const MAIN = 'dsh:auto-memory-pre';
const RECALL = 'dsh:m6-reference-tail-pre';
const SPINE = 'spine-checkpoint';
const BASIC = 'compact-checkpoint';
const EMPTY = { fullSeq: 0, latest: null, lostMain: null };

// Session snapshots reuse immutable events at their original log offsets.
// Legacy fixtures can start numbering events at 1.
function log({ inherited = [], firstSeq = 0 } = {}) {
  const events = [...inherited];
  return {
    inheritedEventCount: inherited.length,
    get seq() { return events.length; },
    snapshotEvents(from = 0, to = events.length) { return events.slice(from, to); },
    append(type, data, options) {
      const seq = events.length + firstSeq;
      const event = Object.freeze({ type, seq, time: 1700000000000 + seq, data, ...options });
      events.push(event);
      return event;
    },
  };
}

function user(log, source = { kind: 'user' }, options = { surfaceOp: 'append' }) {
  return log.append('user/message', {
    role: 'user', source, content: [{ type: 'text', text: 'whole message, not a main section' }],
  }, options);
}

function main(log, text) {
  return user(log, { kind: 'auto-memory', channel: MAIN, form: 'snapshot',
    sections: text === undefined ? [] : [{ name: MAIN, text }] });
}

function begin(log, compactionId, shadowedSeqs) {
  const lifecycle = { compactionId, turn: null };
  const start = log.append('compaction/start', lifecycle);
  const shadowedRange = { start: shadowedSeqs[0], end: shadowedSeqs.at(-1) };
  return {
    summary() {
      return log.append('compaction/summary', {
        compactionId, summary: [{ type: 'text', text: 'summary' }], shadowedRange, shadowedSeqs,
        shadowedTokenCount: 10, provider: 'fixture', model: 'fixture',
      });
    },
    replace(summary, kind = SPINE, overrides = {}) {
      return user(log, { kind, compactionId: overrides.compactionId ?? compactionId }, {
        surfaceOp: { op: 'replace', startSeq: shadowedRange.start, endSeq: shadowedRange.end },
        sourceEventSeqs: [start.seq, summary.seq, ...shadowedSeqs],
        ...overrides.options,
      });
    },
    end(data) { return log.append('compaction/end', { ...lifecycle, ...data }); },
  };
}

function compact(log, id, shadowedSeqs, kind = SPINE) {
  const txn = begin(log, id, shadowedSeqs);
  const summary = txn.summary();
  const checkpoint = txn.replace(summary, kind);
  txn.end();
  return { summary, checkpoint };
}

function read(log) {
  return readDeliveryCompaction(log, log.snapshotEvents());
}

function state(seq, kind, { fullSeq = 0, lostMain = null } = {}) {
  return { fullSeq, latest: { seq, kind }, lostMain };
}

test('a full compaction advances at successful end and smaller replacements preserve that sequence', () => {
  const session = log();
  const original = main(session, 'current main');
  const input = user(session);
  const txn = begin(session, 'full', [input.seq]);
  assert.deepEqual(read(session), EMPTY);
  const full = txn.summary();
  assert.deepEqual(read(session), EMPTY);
  const checkpoint = txn.replace(full, BASIC);
  assert.deepEqual(read(session), EMPTY);
  txn.end();
  assert.deepEqual(read(session), state(full.seq, 'full', { fullSeq: full.seq }));

  const small = begin(session, 'small', [checkpoint.seq]);
  const summary = small.summary();
  small.replace(summary, SPINE, { options: { sourceEventSeqs: [summary.seq, checkpoint.seq, original.seq] } });
  small.end();
  assert.deepEqual(read(session), state(summary.seq, 'small-retained', { fullSeq: full.seq }));
});

test('a successful small removal restores just the exact latest main section', () => {
  const session = log();
  const text = '  exact main\r\nsecond line  ';
  const original = main(session, text);
  const recallSource = { kind: 'auto-memory', channel: RECALL, form: 'snapshot',
    sections: [{ name: RECALL, text: 'reference text' }] };
  const reference = user(session, recallSource);
  const txn = begin(session, 'small', [original.seq, reference.seq]);
  const summary = txn.summary();
  txn.replace(summary);
  assert.deepEqual(read(session), EMPTY);
  txn.end();
  const loss = { seq: original.seq, summarySeq: summary.seq, text };
  assert.deepEqual(read(session), state(summary.seq, 'small-removed', { lostMain: loss }));
  user(session, { ...recallSource, sections: [] });
  assert.deepEqual(read(session), state(summary.seq, 'small-removed', { lostMain: loss }));
  main(session, text);
  assert.deepEqual(read(session), state(summary.seq, 'small-removed'));
});

test('a subsequent full compaction supersedes a pending small removal', () => {
  const session = log();
  const original = main(session, 'to be shadowed');
  const small = compact(session, 'small', [original.seq]);
  const input = user(session);
  const unrelated = compact(session, 'unrelated', [input.seq]);
  assert.deepEqual(read(session), state(unrelated.summary.seq, 'small-retained', {
    lostMain: { seq: original.seq, summarySeq: small.summary.seq, text: 'to be shadowed' },
  }));
  const { summary } = compact(session, 'full', [small.checkpoint.seq], BASIC);
  assert.deepEqual(read(session), state(summary.seq, 'full', { fullSeq: summary.seq }));
});

test('an append or clear between replacement and end prevents replay of the replaced frame', () => {
  for (const newText of ['new main', undefined]) {
    const session = log();
    const original = main(session, 'older main');
    const txn = begin(session, 'small', [original.seq]);
    const summary = txn.summary();
    txn.replace(summary);
    main(session, newText);
    txn.end();
    assert.deepEqual(read(session), state(summary.seq, 'small-removed'));
  }
});

test('shadowing an older or cleared main never revives it', () => {
  const session = log();
  const old = main(session, 'older main');
  const original = main(session, 'latest main');
  const first = compact(session, 'old-only', [old.seq]);
  assert.deepEqual(read(session), state(first.summary.seq, 'small-retained'));
  main(session);
  const cleared = compact(session, 'after-clear', [original.seq]);
  assert.deepEqual(read(session), state(cleared.summary.seq, 'small-retained'));
});

test('old runtime-context snapshots contribute and clear their structured main section', () => {
  const source = { kind: 'runtime-context', form: 'snapshot', sections: [] };
  const text = ' legacy main ';
  const sections = [{ name: RECALL, text: 'reference' }, { name: MAIN, text }];
  const session = log();
  const original = user(session, { ...source, sections }, {});
  const { summary } = compact(session, 'old-context', [original.seq]);
  assert.deepEqual(read(session), state(summary.seq, 'small-removed', {
    lostMain: { seq: original.seq, summarySeq: summary.seq, text },
  }));
  user(session, { ...source, sections: [sections[0]] });
  assert.deepEqual(read(session), state(summary.seq, 'small-removed'));

  const cleared = log();
  const old = user(cleared, { ...source, sections });
  user(cleared, source);
  const afterClear = compact(cleared, 'after-shared-clear', [old.seq]);
  assert.deepEqual(read(cleared), state(afterClear.summary.seq, 'small-retained'));
});

test('runtime-context without main leaves an independent main eligible for recovery', () => {
  const session = log();
  const original = main(session, 'independent main');
  user(session, { kind: 'runtime-context', form: 'snapshot', sections: [] });
  const { summary } = compact(session, 'dedicated', [original.seq]);
  assert.deepEqual(read(session), state(summary.seq, 'small-removed', {
    lostMain: { seq: original.seq, summarySeq: summary.seq, text: 'independent main' },
  }));
});

test('the summary must cite a main removal and the replacement must reference the same main', () => {
  const session = log();
  const original = main(session, 'current main');
  const txn = begin(session, 'incomplete-shadow-proof', [original.seq]);
  const summary = txn.summary();
  txn.replace(summary, SPINE, { options: { sourceEventSeqs: [summary.seq] } });
  txn.end();
  assert.deepEqual(read(session), state(summary.seq, 'small-retained'));
});

test('an error, no replacement, an append, a mismatched ID or a missing summary reference does not trigger', () => {
  for (const variant of ['error', 'absent', 'append', 'different-id', 'missing-reference', 'missing-summary']) {
    const session = log();
    const input = user(session);
    const full = compact(session, 'full', [input.seq], BASIC).summary;
    const original = main(session, 'still no recovery');
    const txn = begin(session, 'attempt', [original.seq]);
    if (variant !== 'missing-summary') {
      const summary = txn.summary();
      if (variant === 'error') txn.replace(summary);
      if (variant === 'append') txn.replace(summary, BASIC, { options: { surfaceOp: 'append' } });
      if (variant === 'different-id') txn.replace(summary, BASIC, { compactionId: 'unrelated' });
      if (variant === 'missing-reference') txn.replace(summary, BASIC, { options: { sourceEventSeqs: [original.seq] } });
    }
    const end = txn.end(variant === 'error' ? { error: 'compaction failed' } : {});
    assert.deepEqual(read(session), state(end.seq, 'failed', { fullSeq: full.seq }), variant);
  }
});

test('a summary and checkpoint without their own start or matching end do not complete', () => {
  const session = log();
  const original = main(session, 'original');
  const shadowedSeqs = [original.seq];
  const summary = session.append('compaction/summary', { compactionId: 'orphan', shadowedSeqs });
  user(session, { kind: BASIC, compactionId: 'orphan' }, {
    surfaceOp: { op: 'replace', startSeq: original.seq, endSeq: original.seq },
    sourceEventSeqs: [summary.seq, original.seq],
  });
  session.append('compaction/end', { compactionId: 'orphan', turn: null });
  assert.deepEqual(read(session), EMPTY);

  const txn = begin(session, 'pending', shadowedSeqs);
  txn.replace(txn.summary());
  txn.end({ compactionId: 'other' });
  assert.deepEqual(read(session), EMPTY);
});

test('a fork can recover main inherited from its parent after a child-owned small cut', () => {
  const parent = log();
  const inherited = main(parent, 'inherited main');
  const input = user(parent);
  const full = compact(parent, 'parent-full', [input.seq], BASIC);
  const retained = compact(parent, 'parent-small', [full.checkpoint.seq]);
  assert.deepEqual(read(parent), state(retained.summary.seq, 'small-retained', { fullSeq: full.summary.seq }));
  const child = log({ inherited: parent.snapshotEvents() });
  assert.deepEqual(read(child), EMPTY);
  const { summary } = compact(child, 'child-small', [inherited.seq]);
  assert.deepEqual(read(child), state(summary.seq, 'small-removed', {
    lostMain: { seq: inherited.seq, summarySeq: summary.seq, text: 'inherited main' },
  }));
  assert.deepEqual(read(parent), state(retained.summary.seq, 'small-retained', { fullSeq: full.summary.seq }));
});

test('an inherited removal or partially inherited compaction cannot become a new child attempt', () => {
  const parent = log();
  const inherited = main(parent, 'removed by parent');
  const txn = begin(parent, 'parent-small', [inherited.seq]);
  const summary = txn.summary();
  const checkpoint = txn.replace(summary);
  const partial = log({ inherited: parent.snapshotEvents() });
  partial.append('compaction/end', { compactionId: 'parent-small', turn: null });
  assert.deepEqual(read(partial), EMPTY);

  txn.end();
  assert.deepEqual(read(parent), state(summary.seq, 'small-removed', {
    lostMain: { seq: inherited.seq, summarySeq: summary.seq, text: 'removed by parent' },
  }));
  const child = log({ inherited: parent.snapshotEvents() });
  assert.deepEqual(read(child), EMPTY);
  const childSmall = compact(child, 'child-small', [checkpoint.seq]);
  assert.deepEqual(read(child), state(childSmall.summary.seq, 'small-retained'));
});

test('legacy arrays preserve uncorrelated summary behavior and one-based history offsets', () => {
  const fixture = log({ firstSeq: 1 });
  const original = main(fixture, 'main seq one');
  const legacy = fixture.append('compaction/summary', { turn: 1 });
  const oldSession = { events: fixture.snapshotEvents() };
  assert.deepEqual(readDeliveryCompaction(oldSession), state(legacy.seq, 'full', { fullSeq: legacy.seq }));

  const child = log({ inherited: oldSession.events, firstSeq: 1 });
  assert.deepEqual(read(child), EMPTY);
  const { summary } = compact(child, 'small', [original.seq]);
  assert.deepEqual(read(child), state(summary.seq, 'small-removed', {
    lostMain: { seq: original.seq, summarySeq: summary.seq, text: 'main seq one' },
  }));
});

test('repeated reads of fresh snapshots only fold the new suffix', () => {
  const session = {};
  let priorReads = 0;
  const original = { seq: 0, get type() { priorReads++; return 'compaction/summary'; } };
  const events = [original];
  for (let seq = 1; seq <= 1200; seq++) {
    events.push({ seq, get type() { priorReads++; return 'step/end'; } });
  }
  assert.deepEqual(readDeliveryCompaction(session, events), state(0, 'full'));
  assert.ok(priorReads >= events.length);
  priorReads = 0;
  assert.deepEqual(readDeliveryCompaction(session, events.slice()), state(0, 'full'));
  const newest = { seq: events.length, type: 'compaction/summary', data: {} };
  assert.deepEqual(readDeliveryCompaction(session, [...events, newest]), state(newest.seq, 'full', { fullSeq: newest.seq }));
  assert.equal(priorReads, 0);
  assert.deepEqual(readDeliveryCompaction(session, events.slice(0, 1)), state(0, 'full'));
});
