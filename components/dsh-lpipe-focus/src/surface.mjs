import { randomUUID } from 'node:crypto';
import { FOCUS_SOURCE_KIND, activeGroups, buildAnchorMessage, buildFocusLayerMessage, buildPressureMessage, buildSeqNotice, buildTodoMessage, createFocusUserMessage } from './render.mjs';
import { referenceMessage } from './images.mjs';
import { estimateBudget, evaluatePressure, measurePressure } from './pressure.mjs';
import { FOCUS_TOOL_NAME, collectFocusHistory, readSessionEvents } from './tools.mjs';

function sourceOf(ev) { return ev?.type === 'user/message' ? ev.data?.source : undefined; }
function layerOf(ev) { const s = sourceOf(ev); return s?.kind === FOCUS_SOURCE_KIND ? s.layer : undefined; }
function toolCalls(ev) { const c = ev?.type === 'assistant/message' && ev.data?.message?.content; return Array.isArray(c) ? c.filter(b => b?.type === 'tool-call') : []; }
function resultId(ev) {
  const msg = ev?.data?.message;
  if (msg?.toolCallId && msg.source?.callId && msg.toolCallId !== msg.source.callId) return null;
  return msg?.toolCallId ?? msg?.source?.callId;
}
export function charsOfBlocks(content) {
  if (typeof content === 'string') return content.length;
  if (!Array.isArray(content)) return 0;
  let total = 0;
  for (const b of content) {
    if (typeof b === 'string') total += b.length;
    if (typeof b?.text === 'string') total += b.text.length;
    if (typeof b?.thinking === 'string') total += b.thinking.length;
    if (b?.type === 'tool-call') {
      total += String(b.name ?? '').length;
      if (typeof b.arguments === 'string') total += b.arguments.length;
      else if (b.arguments !== undefined) { try { total += JSON.stringify(b.arguments).length; } catch { /* not serializable */ } }
    }
  }
  return total;
}
export function charsOfMessage(msg) { return charsOfBlocks(msg?.content ?? msg?.text); }
export function charsOfSurfaceEvent(ev) { return charsOfMessage(ev?.type === 'user/message' ? ev.data : ev?.data?.message); }
export function hasActiveCompaction(events) {
  for (let i = events.length - 1; i >= 0; i--) {
    const t = events[i]?.type;
    if (t === 'compaction/start') return true;
    if (t === 'compaction/end' || t === 'session/end-seed') break;
  }
  return false;
}
export function lastModelInteractionTime(events) {
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i];
    if ((ev?.type === 'turn/end' || ev?.type === 'assistant/message') && Number.isFinite(ev.time)) return ev.time;
  }
  return null;
}
function inspectSurface(surfaceEvents) {
  const cuts = [true], unmetered = new Set(), open = new Map();
  let valid = true;
  for (const [i, ev] of surfaceEvents.entries()) {
    if (!ev) valid = false;
    if (ev?.type === 'assistant/message') {
      if (open.size) valid = false;
      const calls = toolCalls(ev), skill = calls.some(c => c.name === 'skill');
      if (skill) unmetered.add(i);
      for (const c of calls) {
        if (!c.id || !c.name || open.has(c.id)) valid = false;
        open.set(c.id, { turn: ev.data.turn, step: ev.data.step, skill });
      }
    } else if (ev?.type === 'tool/result') {
      const id = resultId(ev), call = open.get(id);
      if (!call || call.turn !== ev.data.turn || call.step !== ev.data.step) valid = false;
      if (call?.skill) unmetered.add(i);
      open.delete(id);
    }
    cuts.push(valid && !open.size);
  }
  return { cuts, unmetered };
}
export function inspectLayers(session, events = readSessionEvents(session)) {
  const nodes = [...(session.surface?.nodes ?? [])];
  const surfaceEvents = nodes.map(seq => session.eventAt?.(seq) ?? (events[seq]?.seq === seq ? events[seq] : events.find(ev => ev.seq === seq)));
  // The tag alone cannot establish a boundary: its fields and earlier references must agree with the log.
  let history;
  const lastLayerIdx = surfaceEvents.findLastIndex(ev => layerOf(ev) === 'equivalence'
    && (history ??= collectFocusHistory(events, Infinity, session)).sources.has(ev.seq));
  return { nodes, surfaceEvents, history, lastLayerIdx, ...inspectSurface(surfaceEvents) };
}
export function isSurfaceSpanBalanced(events, start, end) {
  const { cuts } = inspectSurface(events);
  return start >= 0 && end >= start && end < events.length && cuts[start] && cuts[end + 1];
}
function replacement(nodes, start, end, msg) {
  return ['user/message', msg, { surfaceOp: { op: 'replace', startSeq: nodes[start], endSeq: nodes[end] }, sourceEventSeqs: nodes.slice(start, end + 1) }];
}
function hasIndependentToolDefinitions(session) {
  // On the native request path a surface edit starts a new declaration series.
  // Require that path and immediate schemas; a deferred tool can still need its activation message.
  if (typeof session.requestHeader !== 'function' || typeof session.toolHistory !== 'function'
    || !Number.isSafeInteger(session.surface?.contentGeneration)) return false;
  const tools = session.requestHeader()?.tools;
  const history = session.toolHistory();
  return Array.isArray(history?.tools) && Array.isArray(history.updates) && Array.isArray(tools)
    && tools.every(t => typeof t?.name === 'string' && t.name.length > 0 && typeof t.description === 'string'
      && t.parameters?.type === 'object' && t.deferLoading !== true);
}
function fixed(ev, independentTools) {
  if (ev?.type === 'system/message') return true;
  if (ev?.type !== 'developer/message') return false;
  const msg = ev.data?.message;
  const registry = msg?.source?.kind === 'tool-registry';
  const toolChange = b => b?.type === 'tool-addition' || b?.type === 'tool-removal';
  if (!registry) return msg?.content?.some(toolChange) === true;
  return !(Array.isArray(msg.content) && msg.content.length &&
    msg.content.every(b => toolChange(b) && typeof b.toolName === 'string' && b.toolName.length > 0
      && Object.keys(b).every(key => key === 'type' || key === 'toolName')) && independentTools());
}
// DSH may insert section updates when plugins reload. Keep each update at its
// original authority and position; never replace an unrecognized system node.
function sectionUpdate(ev) {
  const source = ev?.data?.message?.source;
  return ev?.type === 'system/message' && source?.kind === 'system-prompt'
    && Array.isArray(source.sections) && source.sections.length > 0;
}
function coveredBy(key) {
  return createFocusUserMessage({ text: `<folded into="${key}"/>`, source: { kind: FOCUS_SOURCE_KIND, layer: 'covered', key } });
}
// Validate against the span BEFORE the call. Including the proposed account in
// both sides would make even a larger replacement look like a saving.
export function preflightFold(session, layer, history, { tokenMeter, llm }) {
  const events = readSessionEvents(session);
  if (hasActiveCompaction(events)) throw new Error('Wait for compaction to finish.');
  const { surfaceEvents: evs, cuts, lastLayerIdx } = inspectLayers(session, events);
  const end = evs.findLastIndex(ev => toolCalls(ev).some(c => c.name === FOCUS_TOOL_NAME));
  if (end < 0 || end <= lastLayerIdx) return;
  let independent;
  const protectedNode = ev => fixed(ev, () => (independent ??= hasIndependentToolDefinitions(session)));
  let start = lastLayerIdx + 1;
  if (lastLayerIdx < 0) while (start < end && protectedNode(evs[start])) start++;
  const span = evs.slice(start, end).filter(ev => !sectionUpdate(ev));
  if (!cuts[start] || !cuts[end] || span.some(protectedNode)) throw new Error('Cannot fold across protected instructions or incomplete tool results.');
  const next = [buildFocusLayerMessage(layer, Date.now(), events, history.retired), referenceMessage(layer.todos ?? history.currentTodos,
    layer.images ?? history.currentImages, history.catalog, Date.now())].filter(Boolean);
  const estimate = msg => tokenMeter?.estimateMessage?.(msg) ?? Math.ceil(charsOfMessage(msg) / 4)
    + (msg.content?.filter?.(b => b.type === 'image').length ?? 0) * 1024;
  const old = span.reduce((n, ev) => n + estimate(session.deriveEventMessage?.(ev) ?? (ev.type === 'user/message' ? ev.data : ev.data.message)), 0);
  let cost = next.reduce((n, msg) => n + estimate(msg), 0);
  for (let i = start; i < end; i++) {
    if (!sectionUpdate(evs[i])) continue;
    if (!cuts[i]) throw new Error('Cannot split a tool batch at a system update.');
    if (i > start && !sectionUpdate(evs[i - 1])) cost += estimate(coveredBy(layer.key));
  }
  if (cost >= old) throw new Error('This fold would not shrink the conversation. Keep less or continue without folding.');
  const budget = estimateBudget(session, llm);
  if (Number.isFinite(budget)) {
    const measured = tokenMeter?.measure?.(session);
    const removing = new Set([...span.map(ev => ev.seq), evs[end].seq]);
    const removed = measured?.nodes?.reduce((n, node) => n + (removing.has(node.seq) ? node.tokens : 0), 0);
    const retained = removed === undefined ? 0 : Math.max(0, measured.totalTokens - removed);
    if (retained + cost >= budget) throw new Error('The replacement exceeds the available context budget. Keep less.');
  }
}

export function foldPendingEquivalences(session, { now = Date.now(), turn = 0, step = 0, onDiagnostic = () => {} } = {}) {
  const events = readSessionEvents(session);
  if (hasActiveCompaction(events)) return null;
  const inspected = inspectLayers(session, events);
  const { nodes, surfaceEvents: evs, cuts, lastLayerIdx } = inspected;
  let independentTools;
  const isFixed = ev => fixed(ev, () => (independentTools ??= hasIndependentToolDefinitions(session)));
  let start = lastLayerIdx + 1;
  if (lastLayerIdx < 0) while (start < evs.length && isFixed(evs[start])) start++;
  const first = start;
  const matches = [];
  let history = inspected.history;
  for (let i = start; i + 1 < evs.length; i++) {
    if (sectionUpdate(evs[i]) && cuts[i]) continue;
    if (isFixed(evs[i])) break;
    const calls = toolCalls(evs[i]);
    if (calls.length !== 1 || calls[0].name !== FOCUS_TOOL_NAME || !cuts[i] || !cuts[i + 2]) continue;
    if (evs[i + 1]?.type !== 'tool/result' || resultId(evs[i + 1]) !== calls[0].id) continue;
    history ??= collectFocusHistory(events, Infinity, session);
    const checkpoint = history.checkpoints.get(nodes[i]);
    if (checkpoint) matches.push({ i, ...checkpoint });
  }
  if (!matches.length) {
    // An old session can already have a materialized hint. Retire it in place,
    // without rewriting the archive or touching any later user messages.
    if (lastLayerIdx >= 0) {
      const todo = layerOf(evs[start]) === 'todos';
      const hint = start + Number(todo);
      const hasHint = layerOf(evs[hint]) === 'objective' && sourceOf(evs[hint]).origin === 'model';
      if (hasHint || todo) {
        const prior = todo ? buildTodoMessage(collectFocusHistory(events, nodes[start] + 1, session).currentTodos, now)
          : buildFocusLayerMessage(history.sources.get(nodes[lastLayerIdx]), now, events, history.retired);
        if (prior) session.append([replacement(nodes, todo ? start : lastLayerIdx, hasHint ? hint : start, prior)]);
      }
    }
    return null;
  }
  const inputs = [];
  for (const match of matches) {
    const { i, layer, currentTodos } = match;
    const end = i + 1;
    const tail = match === matches.at(-1) && referenceMessage(currentTodos, match.currentImages, history.catalog, now);
    for (let j = start; j < i; j++) {
      if (!sectionUpdate(evs[j])) continue;
      if (start < j) inputs.push(replacement(nodes, start, j - 1, coveredBy(layer.key)));
      start = j + 1;
    }
    inputs.push(replacement(nodes, start, tail ? i : end, buildFocusLayerMessage(layer, now, events, history.retired)));
    if (tail) inputs.push(replacement(nodes, end, end, tail));
    start = end + 1;
  }
  session.append(inputs);
  const beforeChars = evs.slice(first, start).reduce((n, ev) => n + charsOfSurfaceEvent(ev), 0);
  const afterChars = inputs.reduce((n, [, msg]) => n + charsOfMessage(msg), 0);
  onDiagnostic({
    event: 'folded', sessionId: session.id, turn, step,
    keys: matches.map(m => m.layer.key), equateArgs: matches.map(m => m.args),
    replacedRange: { startSeq: nodes[first], endSeq: nodes[start - 1] }, beforeChars, afterChars,
  });
  return { beforeChars, afterChars };
}
export function compactEquivalencesIfNeeded(session, config, { incomingMessages = [], now = Date.now(), onDiagnostic = () => {}, tokenMeter, llm } = {}) {
  const events = readSessionEvents(session);
  if (hasActiveCompaction(events)) return null;
  const { nodes, surfaceEvents: evs, history } = inspectLayers(session, events);
  const { visibleLayers, retired } = history;
  if (!visibleLayers.size || !retired.size) return null;
  const last = lastModelInteractionTime(events);
  const idle = last !== null && now - last >= config.idleMinutes * 60_000;
  const collect = idle || !!measurePressure({ session, incoming: incomingMessages, evs, config, tokenMeter, llm }).level;
  const targets = new Map(), removedKeys = [];
  for (const [seq, item] of visibleLayers) {
    const index = nodes.indexOf(seq);
    if (index < 0) continue;
    let next;
    if (item.kind === 'equivalence') {
      const { layer } = item;
      const active = activeGroups(layer, retired);
      if (collect && retired.has(layer.key)) {
        next = active.length ? buildAnchorMessage(active) : null;
        removedKeys.push(layer.key);
      } else if (active.length !== (layer.verbatim?.length ?? 0)) {
        next = buildFocusLayerMessage(layer, now, events, retired);
      }
    } else {
      const active = item.groups.filter(group => !retired.has(group.key));
      if (active.length !== item.groups.length) {
        next = active.length ? buildAnchorMessage(active) : null;
        if (!active.length) removedKeys.push(...item.groups.map(group => group.key));
      }
    }
    if (next === undefined) continue;
    const current = evs[index].data;
    if (next && next.content?.[0]?.text === current.content?.[0]?.text && JSON.stringify(next.source) === JSON.stringify(current.source)) continue;
    targets.set(index, next);
  }
  const inputs = [], consumed = new Set();
  for (const [index, message] of targets) {
    if (consumed.has(index)) continue;
    if (message) { inputs.push(replacement(nodes, index, index, message)); continue; }
    const next = index + 1;
    if (next < evs.length && !consumed.has(next) && (!targets.has(next) || targets.get(next))) {
      const neighbor = targets.get(next) ?? { ...evs[next].data, id: randomUUID() };
      inputs.push(replacement(nodes, index, next, neighbor));
      consumed.add(next);
    } else {
      inputs.push(replacement(nodes, index, index, coveredBy('verbatim')));
    }
  }
  if (!inputs.length) return null;
  session.append(inputs);
  const result = { reason: idle ? 'idle' : collect ? 'threshold' : 'supersedes', removedKeys };
  onDiagnostic({ event: 'compacted', sessionId: session.id, ...result });
  return result;
}
export function createPreStepHandler({ loadConfig, allowed, services = () => ({}), now = () => Date.now(), onDiagnostic = () => {} }) {
  return async (payload, next) => {
    const { agent, messages, turn, step, signal } = payload ?? {};
    if (!agent?.session || signal?.aborted || !allowed(agent)) return next();
    const { session } = agent;
    if (hasActiveCompaction(readSessionEvents(session))) return next();
    const report = (event, error) => onDiagnostic({ event, sessionId: session.id, message: String(error?.message ?? error) });
    let config;
    try { config = loadConfig(); } catch (error) { report('config-error', error); return next(); }
    const time = now();
    try { foldPendingEquivalences(session, { now: time, turn, step, onDiagnostic }); } catch (error) { report('fold-error', error); }
    try { compactEquivalencesIfNeeded(session, config, { ...services(), incomingMessages: messages, now: time, onDiagnostic }); } catch (error) { report('compact-error', error); }
    const decision = await next();
    if (!decision || decision.kind === 'reject' || signal?.aborted) return decision;
    const events = readSessionEvents(session);
    const { nodes, surfaceEvents: evs, lastLayerIdx } = inspectLayers(session, events);
    let incoming = decision.messages ?? [];
    try {
      const notice = buildSeqNotice(events, nodes, incoming);
      if (notice) incoming = [...incoming, notice];
      const state = evaluatePressure({ ...services(), session, incoming, evs, lastLayerIdx, config, onDiagnostic });
      if (state) return { ...decision, messages: [...incoming, buildPressureMessage(state)] };
      if (notice) return { ...decision, messages: incoming };
    } catch (error) { report('nudge-error', error); }
    return decision;
  };
}
