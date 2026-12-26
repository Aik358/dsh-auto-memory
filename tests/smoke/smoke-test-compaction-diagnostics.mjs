import assert from 'node:assert/strict';
import test from 'node:test';
import { createCompactionDiagnostics } from '../../lib/injection/compaction-diagnostics.js';

test('logs only allowed outcomes and reads only the two diagnostic fields', () => {
  const lines = [];
  const unexpectedReads = [];
  const session = new Proxy({ id: 'private-session-id' }, {
    get(target, key) {
      unexpectedReads.push(key);
      return Reflect.get(target, key);
    },
  });
  const report = createCompactionDiagnostics(line => { lines.push(line); });
  const kinds = ['small-retained', 'small-removed', 'full', 'failed'];

  report('private-session-id', { seq: 7000, kind: 'full' });
  report(null, { seq: 7000, kind: 'failed' });
  for (const latest of [
    undefined,
    { seq: '7000', kind: 'full' },
    { seq: -1, kind: 'full' },
    { seq: Number.MAX_SAFE_INTEGER + 1, kind: 'full' },
    { seq: 9999, kind: 'full\nprivate-body' },
  ]) {
    report(session, latest);
  }
  for (const [offset, kind] of kinds.entries()) {
    const latest = new Proxy(Object.freeze({ seq: 7000 + offset, kind, body: 'private-body' }), {
      get(target, key) {
        if (key !== 'seq' && key !== 'kind') unexpectedReads.push(key);
        return Reflect.get(target, key);
      },
    });
    report(session, latest);
  }

  assert.deepEqual(unexpectedReads, []);
  assert.deepEqual(lines, kinds.map(kind => '[compaction] kind=' + kind));
});

test('deduplicates repeated or stale sequences by session object across windows', () => {
  let time = 0;
  const lines = [];
  const report = createCompactionDiagnostics(line => { lines.push(line); }, { now: () => time });
  const first = { id: 'same-id' };
  const second = { id: 'same-id' };

  report(first, { seq: 0, kind: 'full' });
  report(first, { seq: 0, kind: 'failed' });
  report(first, { seq: 1, kind: 'small-retained' });
  report(second, { seq: 0, kind: 'small-removed' });
  time = 60_000;
  report(first, { seq: 0, kind: 'full' });
  report(first, { seq: 1, kind: 'small-retained' });
  report(second, { seq: 1, kind: 'failed' });

  assert.deepEqual(lines, [
    '[compaction] kind=full',
    '[compaction] kind=small-retained',
    '[compaction] kind=small-removed',
    '[compaction] kind=failed',
  ]);
});

test('shares eight write slots across sessions and counts each suppressed event once', () => {
  let time = 0;
  const lines = [];
  const report = createCompactionDiagnostics(line => { lines.push(line); }, { now: () => time });
  const sessions = Array.from({ length: 12 }, () => ({}));
  const latest = { seq: 1, kind: 'full' };

  for (const session of sessions) {
    report(session, latest);
    report(session, latest);
  }
  assert.equal(lines.length, 8);
  time = 60_000;
  for (const session of sessions) report(session, latest);
  assert.equal(lines.length, 8);
  report(sessions[0], { seq: 2, kind: 'failed' });
  report(sessions[0], { seq: 3, kind: 'full' });
  assert.equal(lines.length, 10);
  assert.deepEqual(lines.slice(8), ['[compaction] kind=failed suppressed=4', '[compaction] kind=full']);
});

test('releases only the slots at least sixty seconds old', () => {
  let time = 0;
  let seq = 0;
  const lines = [];
  const report = createCompactionDiagnostics(line => { lines.push(line); }, { now: () => time });
  const session = {};
  const observe = () => report(session, { seq: seq++, kind: 'full' });

  observe();
  time = 30_000;
  for (let index = 0; index < 7; index++) observe();
  time = 59_999;
  observe();
  assert.equal(lines.length, 8);
  time = 60_000;
  observe();
  observe();
  assert.equal(lines.length, 9);
  assert.equal(lines[8], '[compaction] kind=full suppressed=1');
  time = 89_999;
  observe();
  assert.equal(lines.length, 9);
  time = 90_000;
  observe();
  assert.equal(lines.length, 10);
  assert.equal(lines[9], '[compaction] kind=full suppressed=2');
});

test('keeps the rolling window ordered when the clock moves backward', () => {
  let time = 60_000;
  const lines = [];
  const report = createCompactionDiagnostics(line => { lines.push(line); }, { now: () => time });
  const session = {};

  report(session, { seq: 0, kind: 'full' });
  time = 0;
  for (let seq = 1; seq < 8; seq++) report(session, { seq, kind: 'full' });
  time = 119_999;
  report(session, { seq: 8, kind: 'full' });
  assert.equal(lines.length, 8);
  time = 120_000;
  report(session, { seq: 9, kind: 'full' });
  assert.equal(lines.length, 9);
  assert.equal(lines[8], '[compaction] kind=full suppressed=1');
});

test('contains writer failures and charges failed attempts to the same budget', async () => {
  let time = 0;
  const attempts = [];
  const report = createCompactionDiagnostics(line => {
    attempts.push(line);
    if (attempts.length === 1 || attempts.length === 9) throw new Error('sync write failed');
    if (attempts.length === 2) return Promise.reject(new Error('async write failed'));
  }, { now: () => time });
  const session = {};

  assert.doesNotThrow(() => report(session, { seq: 0, kind: 'full' }));
  report(session, { seq: 0, kind: 'full' });
  for (let seq = 1; seq < 9; seq++) report(session, { seq, kind: 'full' });
  assert.equal(attempts.length, 8);
  time = 60_000;
  assert.doesNotThrow(() => report(session, { seq: 9, kind: 'failed' }));
  report(session, { seq: 10, kind: 'small-removed' });
  assert.deepEqual(attempts.slice(8), [
    '[compaction] kind=failed suppressed=1',
    '[compaction] kind=small-removed suppressed=1',
  ]);
  await new Promise(resolve => setImmediate(resolve));
});

test('continues after diagnostic metadata and clock failures', () => {
  let now = () => { throw new Error('clock unavailable'); };
  const lines = [];
  const report = createCompactionDiagnostics(line => { lines.push(line); }, { now: () => now() });
  const session = {};

  assert.doesNotThrow(() => report(session, { get seq() { throw new Error('metadata unavailable'); } }));
  assert.doesNotThrow(() => report(session, { seq: 1, kind: 'full' }));
  now = () => NaN;
  report(session, { seq: 2, kind: 'full' });
  now = () => 0;
  report(session, { seq: 3, kind: 'full' });
  assert.deepEqual(lines, ['[compaction] kind=full']);
});
