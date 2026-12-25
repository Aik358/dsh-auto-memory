import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  appendAutoMemoryContext, partitionAutoMemoryContext, sharedRuntimeContextSections, stageAutoMemoryDelivery,
} from '../../lib/injection/independent-delivery.js';
import { retainedSection } from '../../lib/injection/request-scope.js';

const main = { name: 'dsh:auto-memory-pre', text: 'Current memory reminder' };
const recall = { name: 'dsh:m6-reference-tail-pre', text: 'First recalled reference' };
const platform = { name: 'dsh:platform', text: 'Platform state before' };
const changedPlatform = { ...platform, text: 'Platform state after' };

// Session.seq is the next offset. Event positions are zero-based and snapshots
// take [from, to) offsets. A replacement preserves the log and changes the surface.
function sessionFixture() {
  const events = [];
  const nodes = [];
  return {
    get seq() { return events.length; },
    surface: { get nodes() { return nodes.slice(); } },
    snapshotEvents(from = 0, to = this.seq) {
      return events.slice(from, to);
    },
    append(type, data, options = {}) {
      const seq = this.seq;
      const event = structuredClone({ type, seq, time: 1700000000000 + seq, data, ...options });
      const op = event.surfaceOp;
      if (op === 'append') {
        nodes.push(seq);
      } else if (op?.op === 'replace') {
        const start = nodes.indexOf(op.startSeq);
        const end = nodes.indexOf(op.endSeq);
        assert.ok(start >= 0 && end >= start, 'replacement targets a visible span');
        nodes.splice(start, end - start + 1, seq);
      }
      events.push(event);
      return event;
    },
  };
}

function createUserMessage(input) {
  return structuredClone({ ...input, role: 'user', id: randomUUID() });
}

function userMessage(source, text) {
  return createUserMessage({ source, content: [{ type: 'text', text }] });
}

function sharedSnapshot(sections) {
  return userMessage({ kind: 'runtime-context', form: 'snapshot', sections },
    sections.map(section => section.text).join('\n\n'));
}

function prepare(session, sections, accepted = []) {
  return partitionAutoMemoryContext(session, sections, accepted, createUserMessage);
}

function appendUser(session, message) {
  return session.append('user/message', message, { surfaceOp: 'append' });
}

function appendMemory(session, delivery) {
  return delivery.memory.map(message => appendUser(session, message));
}

function memorySource(channel, sections, reason) {
  return { kind: 'auto-memory', channel, form: 'snapshot', sections, ...(reason ? { reason } : {}) };
}

function assertMemory(delivery, ...sources) {
  assert.deepEqual(delivery.memory.map(message => message.source), sources);
}

test('preparing a delivery leaves it pending until the Session append', () => {
  const session = sessionFixture();
  const sections = [platform, main];
  const source = memorySource(main.name, [main]);
  const start = session.append('turn/start', { turn: 1 });
  const step = session.append('step/start', { turn: 1, step: 1 });
  assert.equal(start.seq, 0);
  assert.equal(session.seq, 2);
  assert.deepEqual(session.snapshotEvents(1, 2), [step]);

  const abandoned = prepare(session, sections);
  assertMemory(abandoned, source);
  assert.deepEqual(abandoned.shared, [platform]);
  assert.equal(abandoned.memory[0].role, 'user');
  assert.equal(abandoned.memory[0].content.length, 1);
  assert.equal(abandoned.memory[0].content[0].type, 'text');
  assert.ok(abandoned.memory[0].content[0].text.includes(main.text));
  assert.deepEqual(session.snapshotEvents(), [start, step]);
  assert.deepEqual(session.surface.nodes, []);

  const retried = prepare(session, sections);
  assertMemory(retried, source);
  const [committed] = appendMemory(session, retried);
  assert.equal(committed.seq, 2);
  assert.deepEqual(session.snapshotEvents(2, session.seq), [committed]);
  assert.deepEqual(session.surface.nodes, [committed.seq]);
  assertMemory(prepare(session, structuredClone(sections)));
});

test('each of two identical human inputs receives one reminder across retries', () => {
  const session = sessionFixture();
  const sections = [main];
  appendMemory(session, prepare(session, sections));
  const inputs = [];
  const reminders = [];
  for (const turn of [1, 2]) {
    session.append('turn/start', { turn });
    session.append('step/start', { turn, step: 1 });
    const input = userMessage({ kind: 'user' }, 'Identical user text');
    const firstAttempt = prepare(session, sections, [input]);
    assertMemory(firstAttempt, memorySource(main.name, [main], 'human-input'));
    inputs.push(appendUser(session, input));
    reminders.push(...appendMemory(session, firstAttempt));

    // The host passes accepted messages on the first attempt only.
    assertMemory(prepare(session, sections));
    assertMemory(prepare(session, sections));
    session.append('step/end', { turn, step: 1, reason: { kind: 'completed' } });
    session.append('turn/end', { turn, reason: { kind: 'completed' } });
  }
  assert.deepEqual(inputs[0].data.content, inputs[1].data.content);
  assert.notEqual(inputs[0].data.id, inputs[1].data.id);
  assert.deepEqual(reminders[0].data.content, reminders[1].data.content);
  assert.deepEqual(session.snapshotEvents().filter(event => event.data.source?.reason === 'human-input'), reminders);
  assert.deepEqual(session.surface.nodes.slice(1), [inputs[0].seq, reminders[0].seq, inputs[1].seq, reminders[1].seq]);
});

test('agent and runtime user-role messages do not trigger a human reminder', () => {
  const session = sessionFixture();
  const sections = [main];
  appendMemory(session, prepare(session, sections));
  const agent = userMessage({ kind: 'agent-message' }, 'Identical user text');
  const runtime = sharedSnapshot([platform]);
  for (const message of [agent, runtime]) {
    assert.equal(message.role, 'user');
    const delivery = prepare(session, sections, [message]);
    assert.deepEqual(delivery.memory, [], message.source.kind);
    appendUser(session, message);
  }
  assertMemory(prepare(session, sections, [userMessage({ kind: 'user' }, 'Identical user text')]),
    memorySource(main.name, [main], 'human-input'));
});

test('a platform change keeps both memory channels stable and preserves the historical prefix', () => {
  const session = sessionFixture();
  const other = { name: 'fixture:other-plugin', text: 'Other plugin state' };
  appendUser(session, userMessage({ kind: 'user' }, 'Earlier conversation'));
  session.append('assistant/message', {
    turn: 1, step: 1,
    message: {
      id: randomUUID(), role: 'assistant', source: { kind: 'model', provider: 'fixture', model: 'fixture' },
      content: [{ type: 'text', text: 'Earlier response' }],
    },
  }, { surfaceOp: 'append' });
  appendUser(session, sharedSnapshot([platform, other]));
  const first = prepare(session, [platform, main, other, recall]);
  assertMemory(first, memorySource(main.name, [main]), memorySource(recall.name, [recall]));
  appendMemory(session, first);

  const prefixEnd = session.seq;
  const prefixBytes = JSON.stringify(session.snapshotEvents());
  const prefixNodes = session.surface.nodes;
  const sections = structuredClone([changedPlatform, main, other, recall]);
  const expectedShared = [changedPlatform, other];
  assert.deepEqual(sharedRuntimeContextSections(sections), expectedShared);
  const next = prepare(session, sections);
  assert.deepEqual(next.shared, expectedShared);
  assertMemory(next);
  assert.deepEqual(sections, [changedPlatform, main, other, recall]);
  const shared = appendUser(session, sharedSnapshot(next.shared));
  assert.equal(JSON.stringify(session.snapshotEvents(0, prefixEnd)), prefixBytes);
  assert.deepEqual(session.surface.nodes, [...prefixNodes, shared.seq]);
  assertMemory(prepare(session, sections));
});

test('M6 changes and expiry deliver only an M6 snapshot or clear', () => {
  const session = sessionFixture();
  const changedRecall = { ...recall, text: 'Second recalled reference' };
  const beforeRecall = [platform, main];
  appendMemory(session, prepare(session, beforeRecall));
  assertMemory(prepare(session, beforeRecall));

  for (const section of [recall, changedRecall]) {
    const update = prepare(session, [...beforeRecall, section]);
    assertMemory(update, memorySource(recall.name, [section]));
    assert.deepEqual(update.shared, [platform]);
    assert.ok(update.memory[0].content[0].text.includes(section.text));
    appendMemory(session, update);
    assert.equal(retainedSection(session.snapshotEvents(), recall.name), section.text);
  }

  // An expired tail is absent from the rendered named sections.
  const cleared = prepare(session, beforeRecall);
  assertMemory(cleared, memorySource(recall.name, []));
  assert.match(cleared.memory[0].content[0].text, /is cleared/);
  assert.ok(!cleared.memory[0].content[0].text.includes(changedRecall.text));
  assert.equal(retainedSection(session.snapshotEvents(), recall.name), changedRecall.text);
  appendMemory(session, cleared);
  assert.equal(retainedSection(session.snapshotEvents(), recall.name), '');
  assert.equal(retainedSection(session.snapshotEvents(), main.name), main.text);
  assertMemory(prepare(session, beforeRecall));
  assertMemory(prepare(session, [...beforeRecall, changedRecall]), memorySource(recall.name, [changedRecall]));
});

test('a compacted memory seq is redelivered once while a retained channel stays put', () => {
  const session = sessionFixture();
  const shared = appendUser(session, sharedSnapshot([platform, { ...main, text: 'Legacy memory' }]));
  const [original] = appendMemory(session, prepare(session, [platform, main]));
  const sections = [platform, main, recall];
  const [stillVisible] = appendMemory(session, prepare(session, sections));
  assertMemory(prepare(session, sections));
  const prefixEnd = session.seq;
  const prefixBytes = JSON.stringify(session.snapshotEvents());

  const compactionId = randomUUID();
  const start = session.append('compaction/start', { compactionId, turn: 1 });
  const summary = session.append('compaction/summary', {
    compactionId, summary: 'Compacted context',
    shadowedRange: { start: original.seq, end: original.seq },
    shadowedSeqs: [original.seq], shadowedTokenCount: 30, provider: 'fixture', model: 'fixture',
  });
  const checkpoint = session.append('user/message',
    userMessage({ kind: 'compact-checkpoint', compactionId }, 'Compacted context'), {
      surfaceOp: { op: 'replace', startSeq: original.seq, endSeq: original.seq },
      sourceEventSeqs: [start.seq, summary.seq, original.seq],
    });
  assert.deepEqual(session.surface.nodes, [shared.seq, checkpoint.seq, stillVisible.seq]);
  assert.deepEqual(session.snapshotEvents(original.seq, original.seq + 1), [original]);
  assert.equal(retainedSection(session.snapshotEvents(), main.name), '');

  const delivery = prepare(session, sections);
  assertMemory(delivery, memorySource(main.name, [main]));
  const [redelivered] = appendMemory(session, delivery);
  assert.equal(JSON.stringify(session.snapshotEvents(0, prefixEnd)), prefixBytes);
  assert.deepEqual(session.surface.nodes, [shared.seq, checkpoint.seq, stillVisible.seq, redelivered.seq]);
  assert.equal(retainedSection(session.snapshotEvents(), main.name), main.text);
  assertMemory(prepare(session, sections));
});

test('legacy shared snapshots can be read until a channel is independently delivered and cleared', () => {
  const session = sessionFixture();
  const legacyMain = { ...main, text: 'Memory in former shared context' };
  const legacyRecall = { ...recall, text: 'Recall in former shared context' };
  appendUser(session, sharedSnapshot([platform, legacyMain, legacyRecall]));
  assert.equal(retainedSection(session.snapshotEvents(), main.name), legacyMain.text);
  assert.equal(retainedSection(session.snapshotEvents(), recall.name), legacyRecall.text);

  const first = prepare(session, [platform, legacyMain, legacyRecall]);
  assertMemory(first, memorySource(main.name, [legacyMain]), memorySource(recall.name, [legacyRecall]));
  appendMemory(session, first);
  const update = prepare(session, [platform, main, legacyRecall]);
  assertMemory(update, memorySource(main.name, [main]));
  appendMemory(session, update);
  appendUser(session, sharedSnapshot([changedPlatform]));
  assert.equal(retainedSection(session.snapshotEvents(), main.name), main.text);
  assert.equal(retainedSection(session.snapshotEvents(), recall.name), legacyRecall.text);

  const clearMain = prepare(session, [changedPlatform, legacyRecall]);
  assertMemory(clearMain, memorySource(main.name, []));
  appendMemory(session, clearMain);
  appendUser(session, sharedSnapshot([platform]));
  assert.equal(retainedSection(session.snapshotEvents(), main.name), '');
  assert.equal(retainedSection(session.snapshotEvents(), recall.name), legacyRecall.text);
  assertMemory(prepare(session, [platform, legacyRecall]));
});

function recorderOptions(session, turn, step, text, overrides = {}) {
  const stepStartSeq = session.snapshotEvents().findLast(event => event.type === 'step/start').seq;
  const receipt = { version: 1, stepStartSeq, stepSeq: step, tier: 'human_full', trigger: 'water',
    waterBand: 25, waterReset: false, compactionSeq: 0, ...overrides };
  stageAutoMemoryDelivery(session, { stepStartSeq, text, receipt });
  return { position: { turn, step }, receipt };
}

function writeObservation(session, type, data) {
  return session.append(type, data, { ignorable: true });
}

test('only a matching committed main frame carries a grant and no prompt bytes change', () => {
  const session = sessionFixture();
  session.append('turn/start', { turn: 1 });
  session.append('step/start', { turn: 1, step: 1 });
  const historyBefore = session.snapshotEvents();
  const plain = prepare(session, [platform, main, recall]);
  const { position, receipt } = recorderOptions(session, 1, 1, main.text);
  const staged = partitionAutoMemoryContext(session, [platform, main, recall], [], createUserMessage, position);
  assert.deepEqual(staged.memory.map(m => m.content), plain.memory.map(m => m.content));
  assert.deepEqual(session.snapshotEvents(), historyBefore);
  assert.deepEqual(staged.memory[0].source.autoMemoryDelivery, receipt);
  assert.equal(staged.memory[1].source.autoMemoryDelivery, undefined);
  appendAutoMemoryContext(session, staged, writeObservation);
  assert.equal(session.snapshotEvents().filter(e => e.ignorable).length, 0);
  const originalNodes = session.surface.nodes;
  appendAutoMemoryContext(session, partitionAutoMemoryContext(session, [platform, main, recall], [], createUserMessage, position), writeObservation);
  assert.deepEqual(session.surface.nodes, originalNodes);
  assert.equal(session.snapshotEvents().filter(e => e.ignorable).length, 0, 'a retry records no second observation');
});

test('a staged frame matches the host contribution before interpolation without changing the rendered body', () => {
  const session = sessionFixture();
  session.append('turn/start', { turn: 1 });
  session.append('step/start', { turn: 1, step: 1 });
  const raw = { ...main, text: 'Context for {{model}}' };
  const rendered = { ...main, text: 'Context for fixture' };
  const { position, receipt } = recorderOptions(session, 1, 1, raw.text);
  const delivery = partitionAutoMemoryContext(session, [rendered], [], createUserMessage,
    { ...position, contexts: [raw] });
  assert.deepEqual(delivery.memory[0].source.autoMemoryDelivery, receipt);
  assert.ok(delivery.memory[0].content[0].text.includes(rendered.text));
  assert.ok(!delivery.memory[0].content[0].text.includes(raw.text));
});

test('only the admitted step is observed without a grant when the body never enters the request', () => {
  const session = sessionFixture();
  session.append('turn/start', { turn: 1 });
  session.append('step/start', { turn: 1, step: 1 });
  const { position, receipt } = recorderOptions(session, 1, 1, 'candidate that did not reach the final context');
  const wrongPosition = partitionAutoMemoryContext(session, [main], [], createUserMessage, { turn: 1, step: 2 });
  assert.equal(wrongPosition.observation, undefined);
  assert.equal(wrongPosition.memory[0].source.autoMemoryDelivery, undefined);
  const final = partitionAutoMemoryContext(session, [recall], [], createUserMessage, position);
  assert.equal(final.memory[0].source.autoMemoryDelivery, undefined);
  assert.equal(session.seq, 2);
  appendAutoMemoryContext(session, final, writeObservation);
  const [record] = session.snapshotEvents().filter(e => e.ignorable);
  assert.deepEqual(record.data, { version: 1, stepStartSeq: receipt.stepStartSeq, stepSeq: 1, waterReset: false });
  assert.equal(record.surfaceOp, undefined);
  assert.equal(session.surface.nodes.includes(record.seq), false);
  appendAutoMemoryContext(session, partitionAutoMemoryContext(session, [recall], [], createUserMessage, position), writeObservation);
  assert.equal(session.snapshotEvents().filter(e => e.ignorable).length, 1);
});

test('a legacy shared snapshot omitting a section supersedes the older combined value', () => {
  const session = sessionFixture();
  appendUser(session, sharedSnapshot([platform, main, recall]));
  appendUser(session, sharedSnapshot([changedPlatform, recall]));
  assert.equal(retainedSection(session.snapshotEvents(), main.name), '');
  assert.equal(retainedSection(session.snapshotEvents(), recall.name), recall.text);
  assertMemory(prepare(session, [changedPlatform]));
});
