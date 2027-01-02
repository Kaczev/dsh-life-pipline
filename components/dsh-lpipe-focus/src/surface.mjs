import { randomUUID } from 'node:crypto';
import { FOCUS_SOURCE_KIND, buildFocusLayerMessage, buildMemoryMessage, buildSeqNotice, buildTodoMessage, createFocusUserMessage, evidenceTail, selectRecent, withContinuity } from './render.mjs';
import { imageUpdateMessage, planImageSelection, referenceMessage } from './images.mjs';
import { experience, resolveSpeech, speech } from './sources.mjs';
import { batchEntries, isImageUpdate } from './memory.mjs';
import { pictureLegend } from './attention.mjs';
import { buildTrail } from './trail.mjs';
import { reviewNotice } from './evidence.mjs';
import { estimateBudget, estimateUncommitted, evaluatePressure, measurePressure, resolveStepBudget } from './pressure.mjs';
import { planCollection } from './reclaim.mjs';
import { historyIndex, recoveryNotice } from './archive.mjs';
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
export function inspectLayers(session, events = readSessionEvents(session), history) {
  const nodes = [...(session.surface?.nodes ?? [])];
  const surfaceEvents = nodes.map(seq => session.eventAt?.(seq) ?? (events[seq]?.seq === seq ? events[seq] : events.find(ev => ev.seq === seq)));
  // The tag alone cannot establish a boundary: its fields and earlier references must agree with the log.
  const lastLayerIdx = surfaceEvents.findLastIndex(ev => layerOf(ev) === 'archive'
    || sourceOf(ev)?.kind === 'compact-checkpoint' || (['anchors', 'equivalence', 'memory', 'memory-view'].includes(layerOf(ev))
    && (history ??= collectFocusHistory(events, Infinity, session)).visibleLayers.has(ev.seq)));
  if (lastLayerIdx >= 0) history ??= collectFocusHistory(events, Infinity, session);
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
  if (ev?.type === 'developer/message') return true;
  const source = ev?.data?.message?.source;
  return ev?.type === 'system/message' && source?.kind === 'system-prompt'
    && Array.isArray(source.sections) && source.sections.length > 0;
}
function coveredBy(key) {
  return createFocusUserMessage({ text: `<folded into="${key}"/>`, source: { kind: FOCUS_SOURCE_KIND, layer: 'covered', key } });
}
// Pre-step runs outside an open step. Re-emitting a system message here would
// invalidate log replay. Leave the original in place and cover only nonempty
// runs before it; the final run receives the actual equivalence layer.
function splitAtUpdates(evs, cuts, start, end, key) {
  const covered = [];
  for (let i = start; i < end; i++) {
    if (!sectionUpdate(evs[i])) continue;
    if (!cuts[i]) throw new Error('Cannot split a tool batch at a system update.');
    if (start < i) covered.push({ start, end: i - 1, msg: coveredBy(key) });
    start = i + 1;
  }
  return { covered, start };
}
const stateOnly = batch => batch.threads?.every(t => !t.context);
// Recovery can be delivered after raw messages retained by the host. It is
// not a cut. Carry its visible state forward without swallowing those messages.
function carryOver(span, layer, history) {
  const names = new Set(batchEntries(layer).map(entry => entry.name));
  const entries = [], short = [];
  function add(entry, brief) {
    if (!entry || names.has(entry.name) || history.current.get(entry.name) !== entry) return;
    names.add(entry.name);
    entries.push(entry);
    if (brief) short.push(entry.key);
  }
  for (const ev of span) {
    const kind = layerOf(ev);
    if (kind === 'recovery') {
      const view = history.visibleLayers.get(ev.seq);
      for (const entry of view?.entries ?? []) add(entry, view.short.includes(entry.key));
    } else if (['outstanding', 'todos', 'pending-state'].includes(kind) || (kind === 'references' && ev.data.source.entries?.length)) {
      for (const id of history.currentPending.keys()) add(history.current.get(`pending:${id}`));
    }
  }
  return { entries, short };
}

const trailSizes = [16384, 12288, 8192, 4096, 2048, 1024, 512];

function trailFor(span, events, catalog, entries, recent, maxChars) {
  const exclude = new Set(recent);
  for (const e of entries) if (e.mode === 'keep' && e.seq) for (const n of e.seq) exclude.add(n);
  return buildTrail(span, { events, catalog, exclude, maxChars });
}

function hasNewWork(span) {
  return span.some(ev => experience(ev) || sourceOf(ev)?.kind === 'dsh-lpipe-chat'
    || toolCalls(ev).some(c => c.name !== FOCUS_TOOL_NAME));
}

// Validate against the span BEFORE the call. Including the proposed account in
// both sides would make even a larger replacement look like a saving.
export function preflightFold(session, layer, history, runtime, projection = {}) {
  const { tokenMeter, llm, compaction } = runtime;
  const events = readSessionEvents(session);
  if (hasActiveCompaction(events)) throw new Error('Wait for compaction to finish.');
  const { surfaceEvents: evs, cuts, lastLayerIdx } = inspectLayers(session, events, history);
  const end = evs.findLastIndex(ev => toolCalls(ev).some(c => c.name === FOCUS_TOOL_NAME));
  if (end <= lastLayerIdx || !cuts[end]) throw new Error('No isolated fold call on the current conversation.');
  const ids = projection.ids ?? layer.images ?? history.currentImages;
  const fallback = msg => tokenMeter?.estimateMessage?.(msg) ?? Math.ceil(charsOfMessage(msg) / 4)
    + (msg.content?.filter?.(b => b.type === 'image').length ?? 0) * 1024;
  const route = session.requestHeader?.()?.config;
  const estimate = msg => estimateUncommitted(msg, fallback, llm, route);
  const budget = estimateBudget(session, llm, compaction?.config);
  if (isImageUpdate(layer)) {
    const plan = planImageSelection(session, evs.slice(0, end), ids, { ...runtime, touched: projection.touched });
    if (!layer.entries.length && !plan.inputs.length && !plan.missing.length && ids.length === history.currentImages.length && ids.every((id, i) => id === history.currentImages[i])) {
      throw new Error('The image selection is already current.');
    }
    const legend = pictureLegend(projection.links, ids, plan.missing, layer.entries);
    if ((legend || plan.missing.length) && Number.isFinite(budget)) {
      const measured = tokenMeter?.measure?.(session);
      const target = new Map((plan.inputs[0]?.[1].targets ?? []).map(t => [t.seq, new Set(t.imageIndexes)]));
      const released = evs.slice(0, end).reduce((sum, ev) => {
        const dropped = target.get(ev.seq);
        if (!dropped) return sum;
        const msg = session.deriveEventMessage(ev);
        let index = 0;
        const content = msg.content.filter(b => b.type !== 'image' || !dropped.has(index++));
        return sum + Math.max(0, estimate(msg) - estimate({ ...msg, content }));
      }, 0);
      const spoken = speech(evs[end]);
      const added = estimate(evidenceTail(imageUpdateMessage(ids, plan.missing, history.catalog), legend, null, spoken ? [spoken] : []));
      const retained = (measured?.totalTokens ?? 0) - (measured?.nodes?.find(node => node.seq === evs[end].seq)?.tokens ?? 0);
      if (added > released && retained + added - released >= budget) throw new Error('The selected images exceed the available context budget. Select fewer images.');
    }
    return;
  }
  let start = lastLayerIdx + 1;
  if (lastLayerIdx < 0) while (start < end && ['system/message', 'developer/message'].includes(evs[start].type)) start++;
  const span = evs.slice(start, end).filter(ev => !sectionUpdate(ev));
  if (!cuts[start] || span.some(ev => ev.type === 'system/message')) throw new Error('Cannot fold across protected instructions or incomplete tool results.');
  if (span.some(ev => {
    const previous = history.checkpoints.get(ev.seq)?.layer;
    return previous?.entries && !isImageUpdate(previous);
  })) throw new Error('Wait for the previous fold to be applied.');
  if (!hasNewWork(span)) throw new Error('No new work to fold. Continue without folding.');
  const { missing } = planImageSelection(session, evs.slice(0, start), ids, runtime);
  const carry = carryOver(span, layer, history);
  const body = buildMemoryMessage(layer, events, Date.now(), carry);
  const base = referenceMessage([], missing, history.catalog, Date.now());
  const legend = pictureLegend(projection.links, ids, missing);
  const tail = evidenceTail(base, legend);
  const measured = tokenMeter?.measure?.(session);
  const prices = new Map(measured?.nodes?.map(node => [node.seq, node.tokens]));
  const receipts = new Set();
  let old = 0, replaced = 0;
  for (const ev of span) {
    const price = prices.get(ev.seq) ?? estimate(session.deriveEventMessage?.(ev)
      ?? (ev.type === 'user/message' ? ev.data : ev.data.message));
    replaced += price;
    // Neither an automatic tail nor the registration payload is fresh work.
    // Do not pay for the new body by counting a prior copy of the same body.
    const focus = toolCalls(ev).find(c => c.name === FOCUS_TOOL_NAME);
    if (focus) receipts.add(focus.id);
    if (!focus && !receipts.delete(resultId(ev)) && !layerOf(ev)) old += price;
  }
  const { covered } = splitAtUpdates(evs, cuts, start, end, layer.key);
  const tailCost = tail ? estimate(tail) : 0;
  const cost = estimate(body) + tailCost + covered.reduce((n, part) => n + estimate(part.msg), 0);
  if (cost >= old) throw new Error('This fold would not shrink the conversation. Keep less or continue without folding.');
  let room = Math.min(8192, Math.floor((old - cost) / 4));
  if (Number.isFinite(budget)) {
    const retained = measured?.nodes ? Math.max(0, measured.totalTokens - replaced - (prices.get(evs[end].seq) ?? 0)) : 0;
    if (retained + cost >= budget) throw new Error('The replacement exceeds the available context budget. Keep less.');
    room = Math.min(room, budget - retained - cost - 1);
  }
  // Optional evidence must never turn a valid fold into an error or crowd out a chosen quote.
  if (room > 0) {
    const entries = [...carry.entries.filter(e => !carry.short.includes(e.key)), ...batchEntries(layer)];
    const seqs = selectRecent(span, entries, rows => !rows.length || estimate(withContinuity(tail, rows)) - tailCost <= Math.min(4096, room));
    const rows = resolveSpeech(events, seqs);
    for (const maxChars of trailSizes) {
      const trail = trailFor(span, events, history.catalog, entries, seqs, maxChars);
      if (!trail.text) break;
      if (estimate(evidenceTail(base, legend, trail, rows)) - tailCost <= room) {
        projection.trailChars = maxChars;
        break;
      }
    }
    if (seqs.length) return seqs;
  }
}

export function foldPendingEquivalences(session, { now = Date.now(), turn = 0, step = 0, onDiagnostic = () => {}, ...runtime } = {}) {
  const events = readSessionEvents(session);
  if (hasActiveCompaction(events)) return null;
  const inspected = inspectLayers(session, events);
  const { nodes, surfaceEvents: evs, cuts, lastLayerIdx } = inspected;
  let independentTools;
  const isFixed = ev => fixed(ev, () => (independentTools ??= hasIndependentToolDefinitions(session)));
  let start = lastLayerIdx + 1;
  if (lastLayerIdx < 0) while (start < evs.length && ['system/message', 'developer/message'].includes(evs[start].type)) start++;
  const first = start;
  const matches = [];
  let history = inspected.history;
  let blocked = false, legacyBlocked = false;
  for (let i = start; i + 1 < evs.length; i++) {
    if (sectionUpdate(evs[i]) && cuts[i]) {
      if (evs[i].type === 'developer/message' && isFixed(evs[i])) legacyBlocked = true;
      continue;
    }
    if (isFixed(evs[i])) blocked = true;
    const calls = toolCalls(evs[i]);
    if (calls.length !== 1 || calls[0].name !== FOCUS_TOOL_NAME || !cuts[i] || !cuts[i + 2]) continue;
    if (evs[i + 1]?.type !== 'tool/result' || resultId(evs[i + 1]) !== calls[0].id) continue;
    history ??= collectFocusHistory(events, Infinity, session);
    const checkpoint = history.checkpoints.get(nodes[i]);
    if (checkpoint && (isImageUpdate(checkpoint.layer) || (!blocked && (!legacyBlocked || checkpoint.layer.entries)))) matches.push({ i, ...checkpoint });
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
  const updates = [];
  let projection = [];
  // If several receipts await a pre-step after recovery, the last one owns
  // the final selection, but all their explicit removals must be projected.
  const touched = matches.every(m => m.touched) ? new Set(matches.flatMap(m => [...m.touched])) : undefined;
  for (const match of matches) {
    const { i, layer, currentTodos } = match;
    const end = i + 1;
    if (layer.entries) {
      const final = match === matches.at(-1);
      if (isImageUpdate(layer)) {
        if (!final && matches.some(m => m.i > i && !isImageUpdate(m.layer))) continue;
        const plan = final && planImageSelection(session, [...evs.slice(0, first), ...evs.slice(start, i)], match.currentImages,
          { ...runtime, touched });
        if (final) projection = plan.inputs;
        const message = imageUpdateMessage(match.currentImages, final ? plan.missing : [], history.catalog, now);
        const spoken = speech(evs[i]);
        const legend = final && pictureLegend(match.links, match.currentImages, plan.missing, layer.entries);
        inputs.push(replacement(nodes, i, end, evidenceTail(message, legend, null, spoken ? [spoken] : [])));
        continue;
      }
      const span = evs.slice(start, i);
      const carry = carryOver(span, layer, history);
      const entries = [...carry.entries.filter(e => !carry.short.includes(e.key)), ...batchEntries(layer)];
      const selected = new Set(match.recentSeqs);
      const recent = selected.size ? selectRecent(span, entries, rows => rows.every(m => selected.has(m.seq))) : [];
      const split = splitAtUpdates(evs, cuts, start, i, layer.key);
      for (const part of split.covered) inputs.push(replacement(nodes, part.start, part.end, part.msg));
      let tail;
      if (final) {
        const plan = planImageSelection(session, evs.slice(0, first), match.currentImages, runtime);
        projection = plan.inputs;
        const trail = match.trailChars > 0 && trailFor(span, events, history.catalog, entries, recent, match.trailChars);
        const legend = pictureLegend(match.links, match.currentImages, plan.missing);
        tail = evidenceTail(referenceMessage([], plan.missing, history.catalog, now), legend, trail, resolveSpeech(events, recent));
      }
      inputs.push(replacement(nodes, split.start, tail ? i : end, buildMemoryMessage(layer, events, now, carry)));
      if (tail) inputs.push(replacement(nodes, end, end, tail));
      start = end + 1;
      continue;
    }
    const tail = match === matches.at(-1) && referenceMessage(currentTodos, match.currentImages, history.catalog, now);
    if (stateOnly(layer)) {
      // State changes are not a summary of the raw conversation. Consume only
      // this tool pair and its previous replaceable state, never advance the fold boundary.
      if (match !== matches.at(-1)) { updates.push(layer); continue; }
      let from = i;
      for (let j = i - 1; j >= start; j--) {
        const layerName = layerOf(evs[j]);
        if (layerName === 'recovery') {
          const index = historyIndex([...history.layersByKey.values()].map(l => l.id));
          if (index && evs[j].data.content[0]?.text !== index) {
            inputs.push(replacement(nodes, j, j, createFocusUserMessage({ text: index, source: sourceOf(evs[j]) })));
          }
        } else if (['references', 'outstanding', 'todos', 'pending-state'].includes(layerName)) {
          if (j === from - 1) from = j;
          else inputs.push(replacement(nodes, j, j, coveredBy(layer.key)));
        }
      }
      const snapshot = {
        id: randomUUID(), role: 'user', content: tail?.content ?? [{ type: 'text', text: '<pending-updated/>' }],
        source: { kind: FOCUS_SOURCE_KIND, layer: 'pending-state', updates: [...updates, layer], createdAt: now },
      };
      inputs.push(replacement(nodes, from, end, snapshot));
      continue;
    }
    const split = splitAtUpdates(evs, cuts, start, i, layer.key);
    for (const part of split.covered) inputs.push(replacement(nodes, part.start, part.end, part.msg));
    start = split.start;
    const body = buildFocusLayerMessage(layer, now, events, history.retired);
    inputs.push(replacement(nodes, start, tail ? i : end, updates.length
      ? { ...body, source: { ...body.source, updates: updates.splice(0) } } : body));
    if (tail) inputs.push(replacement(nodes, end, end, tail));
    start = end + 1;
  }
  session.append([...projection, ...inputs]);
  const shadowed = new Set(inputs.flatMap(([, , opts]) => opts.sourceEventSeqs));
  const beforeChars = evs.reduce((n, ev) => n + (shadowed.has(ev.seq) ? charsOfSurfaceEvent(ev) : 0), 0);
  const afterChars = inputs.reduce((n, [type, data]) => n + charsOfSurfaceEvent({ type, data }), 0);
  onDiagnostic({
    event: 'folded', sessionId: session.id, turn, step,
    keys: matches.map(m => m.layer.key), equateArgs: matches.map(m => m.args),
    replacedRange: { startSeq: inputs[0][2].surfaceOp.startSeq, endSeq: inputs.at(-1)[2].surfaceOp.endSeq }, beforeChars, afterChars,
  });
  return { beforeChars, afterChars };
}
export function compactEquivalencesIfNeeded(session, config, { incomingMessages = [], now = Date.now(), onDiagnostic = () => {}, tokenMeter, llm, budget, header, cache, sessions } = {}) {
  const events = readSessionEvents(session);
  if (hasActiveCompaction(events)) return null;
  const { nodes, surfaceEvents: evs, history } = inspectLayers(session, events);
  if (!history?.visibleLayers.size && !evs.some(e => e.data?.meta?.focusRecallImages || layerOf(e) === 'image-selection')) return null;
  const last = lastModelInteractionTime(events);
  const minutes = cache?.minutes(header?.config?.provider ?? session.requestHeader?.()?.config?.provider, config.idleMinutes) ?? config.idleMinutes;
  const idle = last !== null && now - last >= minutes * 60_000;
  const stats = measurePressure({ session, incoming: incomingMessages, evs, config, tokenMeter, llm, budget, header });
  if (!idle && stats.tokens < stats.budget) return null;
  const plan = planCollection({ ...stats, evs, events, history: history ?? collectFocusHistory(events, Infinity, session),
    idle, config, session, sessions, llm, header, meter: tokenMeter,
    measurement: tokenMeter?.measure?.(session, header) });
  if (!plan) return null;
  session.append([...(plan.inputs ?? []), ...plan.spans.map(({ start, end, msg }) => replacement(nodes, start, end, msg))]);
  const result = plan.stats;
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
    const runtime = services();
    try { foldPendingEquivalences(session, { ...runtime, now: time, turn, step, onDiagnostic }); } catch (error) { report('fold-error', error); }
    let route;
    try {
      route = await resolveStepBudget({ ...runtime, agent, modelSelection: payload.modelSelection, signal, onDiagnostic });
      if (!signal?.aborted) compactEquivalencesIfNeeded(session, config, { ...runtime, ...route, incomingMessages: messages, now: time, onDiagnostic });
    } catch (error) { report('compact-error', error); }
    const decision = await next();
    if (!decision || decision.kind === 'reject' || signal?.aborted) return decision;
    const events = readSessionEvents(session);
    const { nodes, surfaceEvents: evs, lastLayerIdx, history: existing } = inspectLayers(session, events);
    let incoming = decision.messages ?? [];
    try {
      if (hasActiveCompaction(events)) return decision;
      const history = existing ?? collectFocusHistory(events, Infinity, session);
      const recovery = recoveryNotice(events, evs, incoming, session, { ...runtime, ...route, history });
      if (recovery) incoming = [...incoming, ...recovery];
      const notice = buildSeqNotice(events, nodes, incoming, history.catalog);
      if (notice) incoming = [...incoming, notice];
      const state = evaluatePressure({ ...runtime, ...route, session, incoming, evs, lastLayerIdx, config, onDiagnostic });
      if (state) return { ...decision, messages: [...incoming, reviewNotice(state, { events, evs, lastLayerIdx, incoming, session, history, tokenMeter: runtime.tokenMeter })] };
      if (notice || recovery) return { ...decision, messages: incoming };
    } catch (error) { report('nudge-error', error); }
    return decision;
  };
}
