/* ══════════════════════════════════════════════════════════════════════════════════
 * 【预留接口 · 严禁在未获官方宿主适配前接线】（2026-12-26 用户明确裁定）
 *   本模块是**预留给未来 DeepSeek Harness / Workspace Agent 官方团队**原生支持
 *   独立记忆投递（例如宿主原生 stageAutoMemoryDelivery / 独立 context 拦截）的接口，
 *   **不是废线，不要删除**。在官方团队正式适配并提供宿主侧支持之前：绝不接入生产链路。
 *   原因：若提前在普通出厂宿主上接线，插件手动 append 一份、宿主自身的 runtime-context
 *   投影又投递一份 ⇒ 双投递、账本/收据失真、KV 前缀膨胀等严重副作用。
 *   若未来官方适配，还需同步：① source 带 plugin/channel 元数据并收口观察防回流；
 *   ② 收紧 request-scope retainedSection 的 form=notice 内层匹配；
 *   ③ 避免向循环终止步（line ~772 空批次检查）的 decision.messages 推送以免续命或落盘不入请求。
 * ══════════════════════════════════════════════════════════════════════════════════ */
import { isDeepStrictEqual } from 'node:util';
import { isUserInput } from './request-scope.js';

const MEMORY_CONTEXT = 'dsh:auto-memory-pre';
const RECALL_CONTEXT = 'dsh:m6-reference-tail-pre';
const CHANNELS = [MEMORY_CONTEXT, RECALL_CONTEXT];
const SOURCE = 'auto-memory';
const STEP_RECORD = 'plugin:auto-memory/delivery-step';
const TIERS = new Set([null, 'legacy', 'human_full', 'human_slim', 'run_full', 'run_slim',
  'run_reminder', 'reminder', 'post_compact', 'hang_compensate', 'handoff_carry']);
const TRIGGERS = new Set(['water', 'cadence', 'first', 'compaction', 'handoff', 'hang', 'reminder', 'other']);
const committedBySession = new WeakMap();
const stagedBySession = new WeakMap();

function observationOf(event) {
  if (event.type === STEP_RECORD && event.ignorable === true) return event.data;
  const source = event.type === 'user/message' && event.surfaceOp === 'append' && event.data.source;
  return source?.kind === SOURCE && source.channel === MEMORY_CONTEXT && source.form === 'snapshot'
    ? source.autoMemoryDelivery : undefined;
}

function trackObservation(history, observation) {
  if (history.observed?.stepStartSeq === observation.stepStartSeq && history.observed.waterReset) return;
  history.observed = observation;
}

export function stageAutoMemoryDelivery(session, draft) {
  stagedBySession.delete(session);
  const r = draft?.receipt;
  if (!r || r.version !== 1 || draft.stepStartSeq !== r.stepStartSeq || !Number.isSafeInteger(r.stepStartSeq)
      || r.stepStartSeq < (session.inheritedEventCount ?? 0) || !Number.isSafeInteger(r.stepSeq) || r.stepSeq < 1
      || !Number.isSafeInteger(r.compactionSeq) || r.compactionSeq < 0
      || (r.waterBand !== null && (!Number.isFinite(r.waterBand) || r.waterBand < 0 || r.waterBand > 100))
      || !TIERS.has(r.tier) || !TRIGGERS.has(r.trigger) || typeof r.waterReset !== 'boolean'
      || typeof draft.text !== 'string') return;
  const { version, stepStartSeq, stepSeq, tier, trigger, waterBand, waterReset, compactionSeq } = r;
  stagedBySession.set(session, {
    text: draft.text.trim(),
    receipt: { version, stepStartSeq, stepSeq, tier, trigger, waterBand, waterReset, compactionSeq },
  });
}

function draftForStep(session, position) {
  const draft = stagedBySession.get(session);
  if (!draft || !position) return;
  const start = draft.receipt.stepStartSeq;
  const [event] = session.snapshotEvents(start, start + 1);
  if (event?.type === 'step/start' && event.data.turn === position.turn && event.data.step === position.step) return draft;
}

export function sharedRuntimeContextSections(sections) {
  return sections.filter(section => !CHANNELS.includes(section.name));
}

function committedChannels(session) {
  let history = committedBySession.get(session);
  if (!history) {
    history = { offset: 0, channels: new Map() };
    committedBySession.set(session, history);
  }
  const end = session.seq;
  if (history.offset === end) return history;
  for (const event of session.snapshotEvents(history.offset, end)) {
    const observation = observationOf(event);
    if (observation?.version === 1 && Number.isSafeInteger(observation.stepStartSeq)
        && observation.stepStartSeq >= (session.inheritedEventCount ?? 0) && observation.stepStartSeq < event.seq) {
      trackObservation(history, observation);
    }
    const source = event.type === 'user/message' ? event.data.source : undefined;
    if (source?.kind === SOURCE && source.form === 'snapshot' && CHANNELS.includes(source.channel)) {
      history.channels.set(source.channel, { seq: event.seq, sections: source.sections });
    }
  }
  history.offset = end;
  return history;
}

/** Partition only after the host has refreshed this attempt's named sections.
 * The host still owns admission. Merely preparing a candidate cannot advance committed state.
 */
export function partitionAutoMemoryContext(session, sections, accepted, createUserMessage, position) {
  const history = committedChannels(session);
  const draft = draftForStep(session, position);
  const rawMemoryText = position?.contexts?.find(section => section.name === MEMORY_CONTEXT)?.text;
  const surface = session.surface.nodes;
  const human = accepted.some(isUserInput);
  const memory = [];
  for (const channel of CHANNELS) {
    const current = sections.filter(section => section.name === channel);
    const last = history.channels.get(channel);
    if (!last && current.length === 0) continue;
    // Each admitted human message gets its own reminder, including identical consecutive slim frames.
    const byHuman = human && channel === MEMORY_CONTEXT && current.length > 0;
    if (!byHuman && last && surface.includes(last.seq) && isDeepStrictEqual(last.sections, current)) continue;

    const body = current.map(section => section.text).join('\n\n')
      .replace(/<\/system-reminder\s*>/gi, tag => '<\\' + tag.slice(1));
    const status = current.length > 0 ? 'Current Auto Memory state for ' + channel + '.'
      : 'Auto Memory state for ' + channel + ' is cleared.';
    const text = '<system-reminder>\n' + status
      + ' Earlier state from this same channel, including in compaction summaries, no longer applies.'
      + '\n\n' + body + '\n</system-reminder>';
    const receipt = channel === MEMORY_CONTEXT && current.length === 1 && draft?.text
      && (rawMemoryText ?? current[0].text).trim() === draft.text ? draft.receipt : undefined;
    memory.push(createUserMessage({
      source: { kind: SOURCE, channel, form: 'snapshot', sections: current,
        ...(byHuman ? { reason: 'human-input' } : {}), ...(receipt ? { autoMemoryDelivery: receipt } : {}) },
      content: [{ type: 'text', text }],
    }));
  }
  return { shared: sharedRuntimeContextSections(sections), memory, observation: draft?.receipt };
}

export function appendAutoMemoryContext(session, partition, appendPluginRecord) {
  const history = committedChannels(session);
  for (const message of partition.memory) {
    session.append('user/message', message, { surfaceOp: 'append' });
    const receipt = message.source.autoMemoryDelivery;
    if (receipt) trackObservation(history, receipt);
  }
  const observation = partition.observation;
  if (!observation) return;
  const last = history.observed;
  if (last?.stepStartSeq === observation.stepStartSeq && (!observation.waterReset || last.waterReset)) return;
  const { version, stepStartSeq, stepSeq, waterReset } = observation;
  appendPluginRecord(session, STEP_RECORD, { version, stepStartSeq, stepSeq, waterReset });
  trackObservation(history, observation);
}
