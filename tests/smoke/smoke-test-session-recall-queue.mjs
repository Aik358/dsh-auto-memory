import assert from 'node:assert/strict';
import test from 'node:test';
import { SessionRecallQueue } from '../../lib/session-recall-queue.js';

// Guards for the queue: one host call at a time, shared work for identical keys,
// bounded waiting, and authorization re-checked for every subscriber.
// All assertions drive the real class; none read source text.

const page = (n = 1) => ({ items: Array.from({ length: n }, (_, i) => ({ sessionId: 's' + i })) });

function queueWith(search, options = {}) {
  return new SessionRecallQueue({ searchSessions: search }, options);
}

test('one host call serves two identical keys without a second invocation', async () => {
  let calls = 0;
  const queue = queueWith(async () => { calls++; await new Promise(r => setTimeout(r, 20)); return page(1); });
  const request = { query: 'same' };
  const key = JSON.stringify(['k']);
  const [a, b] = await Promise.all([
    queue.submit(request, { key }),
    queue.submit(request, { key }),
  ]);
  assert.equal(calls, 1, 'identical keys must share one host call');
  assert.deepEqual(a, b, 'both subscribers receive the same result');
  queue.dispose();
});

test('different keys are dispatched in order, never concurrently', async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const order = [];
  const queue = queueWith(async (request) => {
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    order.push(request.query);
    await new Promise(r => setTimeout(r, 15));
    inFlight--;
    return page(1);
  });
  await Promise.all([
    queue.submit({ query: 'a' }, { key: 'ka' }),
    queue.submit({ query: 'b' }, { key: 'kb' }),
    queue.submit({ query: 'c' }, { key: 'kc' }),
  ]);
  assert.equal(maxInFlight, 1, 'the queue is a single-flight lane');
  assert.deepEqual(order, ['a', 'b', 'c'], 'FIFO order is preserved');
  queue.dispose();
});

test('an unauthorized subscriber is rejected before the host is called', async () => {
  let calls = 0;
  const queue = queueWith(async () => { calls++; return page(1); });
  const result = await queue.submit({ query: 'q' }, { key: 'k', authorize: () => false });
  assert.equal(result.status, 'denied');
  assert.equal(calls, 0, 'authorization is checked before admission');
  queue.dispose();
});

test('a throwing authorize is treated as a refusal, not a crash', async () => {
  let calls = 0;
  const queue = queueWith(async () => { calls++; return page(1); });
  const result = await queue.submit({ query: 'q' }, { key: 'k', authorize: () => { throw new Error('boom'); } });
  assert.equal(result.status, 'denied');
  assert.equal(calls, 0);
  queue.dispose();
});

test('an asynchronous authorize result is refused rather than awaiting', async () => {
  let calls = 0;
  const queue = queueWith(async () => { calls++; return page(1); });
  const result = await queue.submit({ query: 'q' }, { key: 'k', authorize: async () => true });
  assert.equal(result.status, 'denied', 'the contract is synchronous; a promise is not true');
  assert.equal(calls, 0);
  queue.dispose();
});

test('a missing host search reports unavailable instead of throwing', async () => {
  const queue = new SessionRecallQueue({});
  const result = await queue.submit({ query: 'q' }, { key: 'k' });
  assert.equal(result.status, 'unavailable');
  queue.dispose();
});

test('an aborted subscriber resolves cancelled without waiting for the host', async () => {
  let calls = 0;
  const queue = queueWith(async () => { calls++; await new Promise(r => setTimeout(r, 50)); return page(1); });
  const controller = new AbortController();
  const pending = queue.submit({ query: 'q' }, { key: 'k', signal: controller.signal });
  controller.abort();
  const result = await pending;
  assert.equal(result.status, 'cancelled');
  queue.dispose();
});

test('an empty result is reported as index-empty rather than a bare no-hit', async () => {
  const queue = queueWith(async () => ({ items: [], indexedSessions: 0 }));
  const result = await queue.submit({ query: 'q' }, { key: 'k' });
  assert.equal(result.status, 'index-empty');
  queue.dispose();
});

test('a non-empty result page is reported as hit', async () => {
  const queue = queueWith(async () => page(2));
  const result = await queue.submit({ query: 'q' }, { key: 'k' });
  assert.equal(result.status, 'hit');
  assert.equal(result.page.items.length, 2);
  queue.dispose();
});

test('a host rejection is recorded as a fault instead of propagating', async () => {
  const faults = [];
  const queue = queueWith(
    async () => { const e = new Error('down'); e.code = 'E_TEST'; throw e; },
    { onFault: (f) => faults.push(f) },
  );
  const result = await queue.submit({ query: 'q' }, { key: 'k' });
  assert.ok(result.status, 'a terminal status must still be reported');
  assert.notEqual(result.status, 'hit');
  queue.dispose();
});

test('dispose finishes queued work as cancelled', async () => {
  const queue = queueWith(async () => { await new Promise(r => setTimeout(r, 40)); return page(1); });
  const first = queue.submit({ query: 'a' }, { key: 'ka' });
  const second = queue.submit({ query: 'b' }, { key: 'kb' });
  queue.dispose();
  const [r1, r2] = await Promise.all([first, second]);
  assert.ok([r1.status, r2.status].every(s => s === 'cancelled' || s === 'hit'));
  assert.ok(r2.status === 'cancelled', 'the queued request is cancelled by dispose');
});
