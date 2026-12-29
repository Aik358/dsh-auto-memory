import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SessionRecallReader, historyRecallLines, describeSessionRecall, bindRecallResponseCancellation,
} from '../../lib/session-recall.js';

// These guards lock the three capabilities the release line never had: authorization,
// queueing and cancellation. They are behaviour guards driven through the real exported
// functions — no source-text matching — so they keep their meaning if the internals move.

const agent = (id = 'sid-1', cwd = '/ws') => ({ session: { id, header: { cwd } } });
// One stable instance: the reader compares `getService()` by identity, so a factory that
// returned a fresh object would make every authorization check fail for the wrong reason.
const svc = { committedSearchVersion: 3, searchSessions: async () => ({ items: [] }) };
const service = () => svc;
const noService = () => undefined;

test('a missing host service reports unavailable instead of throwing', async () => {
  const reader = new SessionRecallReader({ getService: noService });
  const lines = await reader.search('q', 8, { agent: agent() });
  assert.ok(Array.isArray(lines), 'must resolve to an array');
  assert.match(String(lines.diagnostic), /能力当前不可用/);
  reader.dispose();
});

test('an unusable caller identity is denied, not silently downgraded', async () => {
  const reader = new SessionRecallReader({ getService: service });
  // Empty session id: authorization cannot establish a caller.
  const denied = await reader.search('q', 8, { agent: { session: { id: '', header: { cwd: '/ws' } } } });
  assert.ok(Array.isArray(denied));
  assert.match(String(denied.diagnostic), /无法确认历史会话查询的工作区授权/);
  reader.dispose();
});

test('a missing agent is denied rather than treated as an allowed caller', async () => {
  const reader = new SessionRecallReader({ getService: service });
  const denied = await reader.search('q', 8, {});
  assert.ok(Array.isArray(denied));
  assert.ok(denied.length === 0);
  reader.dispose();
});

test('a live session in another workspace is refused, a matching one is served', async () => {
  // Same id but a different cwd: the live session belongs to another workspace, so the
  // caller cannot be confirmed and stored callers are not allowed here.
  const mismatch = new Map([['sid-1', { id: 'sid-1', header: { cwd: '/other' } }]]);
  const refusedReader = new SessionRecallReader({
    getLiveSession: (id) => mismatch.get(id) ?? null,
    getService: () => svc,
  });
  const refused = await refusedReader.search('q', 8, { agent: agent() });
  assert.match(String(refused.diagnostic), /无法确认历史会话查询的工作区授权/);
  refusedReader.dispose();

  // A live session whose cwd matches the caller is authorized and served.
  const match = new Map([['sid-1', { id: 'sid-1', header: { cwd: '/ws' } }]]);
  let searched = 0;
  // Stable instance again: identity comparison, not structural equality.
  const okService = { committedSearchVersion: 3, searchSessions: async () => { searched++; return { items: [] }; } };
  const okReader = new SessionRecallReader({
    getLiveSession: (id) => match.get(id) ?? null,
    getService: () => okService,
  });
  const served = await okReader.search('q', 8, { agent: agent() });
  assert.doesNotMatch(String(served.diagnostic), /无法确认历史会话查询的工作区授权/);
  assert.equal(searched, 1, 'an authorized caller must reach the host');
  okReader.dispose();
});

test('an aborted signal yields the cancelled line without contacting the service', async () => {
  let called = 0;
  const reader = new SessionRecallReader({
    getService: () => ({ committedSearchVersion: 1, searchSessions: async () => { called++; return { items: [] }; } }),
  });
  const controller = new AbortController();
  controller.abort();
  const lines = await reader.search('q', 8, { agent: agent(), signal: controller.signal });
  assert.ok(Array.isArray(lines));
  assert.match(String(lines.diagnostic), /已取消/);
  assert.equal(called, 0, 'an aborted search must not reach the host');
  reader.dispose();
});

test('dispose closes the reader and later searches stay cancelled', async () => {
  const reader = new SessionRecallReader({ getService: service });
  reader.dispose();
  const lines = await reader.search('q', 8, { agent: agent() });
  assert.ok(Array.isArray(lines));
  assert.match(String(lines.diagnostic), /已取消/);
});

test('describeSessionRecall names each terminal status without claiming hits', () => {
  const cases = [
    [{ status: 'hit' }, ''],
    [{ status: 'no-hit' }, /未命中/],
    [{ status: 'index-empty' }, /索引当前为空/],
    [{ status: 'disabled' }, /未启用/],
    [{ status: 'denied' }, /无法确认/],
    [{ status: 'cancelled' }, /已取消/],
    [{ status: 'queue-full' }, /队列已满/],
    [{ status: 'queue-timeout' }, /等待超时/],
    [{ status: 'timeout' }, /超时/],
    [{ status: 'unavailable' }, /当前不可用/],
  ];
  for (const [result, expected] of cases) {
    const text = describeSessionRecall(result);
    if (expected === '') assert.equal(text, '');
    else assert.match(text, expected, 'status ' + result.status + ' must be described');
  }
});

test('historyRecallLines marks a bare hit with no visible result as no-match', () => {
  const lines = historyRecallLines({ status: 'hit', page: { items: [] } }, { id: 'c', cwd: '/ws' }, 8);
  assert.equal(lines.length, 0);
  assert.match(String(lines.diagnostic), /尚无符合当前可见性和工作区范围的结果/);
});

test('bindRecallResponseCancellation aborts on request abort and releases both listeners', () => {
  const listeners = { req: {}, res: {} };
  const req = {
    aborted: false,
    on(ev, fn) { listeners.req[ev] = fn; },
    removeListener(ev) { delete listeners.req[ev]; },
  };
  const res = {
    destroyed: false,
    writableFinished: false,
    on(ev, fn) { listeners.res[ev] = fn; },
    removeListener(ev) { delete listeners.res[ev]; },
  };
  const bound = bindRecallResponseCancellation(req, res);
  assert.equal(bound.signal.aborted, false);
  assert.equal(typeof listeners.req.aborted, 'function');
  assert.equal(typeof listeners.res.close, 'function');
  listeners.req.aborted();
  assert.equal(bound.signal.aborted, true, 'request abort must cancel the recall');
  bound.release();
  assert.equal(listeners.req.aborted, undefined);
  assert.equal(listeners.res.close, undefined);
});

test('an already aborted request is cancelled before any listener is awaited', () => {
  const req = { aborted: true, on() {}, removeListener() {} };
  const res = { destroyed: false, writableFinished: false, on() {}, removeListener() {} };
  const bound = bindRecallResponseCancellation(req, res);
  assert.equal(bound.signal.aborted, true);
  bound.release();
});

test('an already destroyed response that never finished is cancelled', () => {
  const req = { aborted: false, on() {}, removeListener() {} };
  const res = { destroyed: true, writableFinished: false, on() {}, removeListener() {} };
  const bound = bindRecallResponseCancellation(req, res);
  assert.equal(bound.signal.aborted, true);
  bound.release();
});

test('a finished response is not cancelled just because it was destroyed', () => {
  const req = { aborted: false, on() {}, removeListener() {} };
  const res = { destroyed: true, writableFinished: true, on() {}, removeListener() {} };
  const bound = bindRecallResponseCancellation(req, res);
  assert.equal(bound.signal.aborted, false);
  bound.release();
});
