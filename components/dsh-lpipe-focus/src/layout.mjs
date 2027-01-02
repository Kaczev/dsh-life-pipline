import { randomUUID } from 'node:crypto';
import { FOCUS_SOURCE_KIND } from './render.mjs';

// On the native path a surface edit starts a new declaration series. This is
// not sufficient for a deferred tool: it can still need its activation message.
function independentTools(session) {
  if (typeof session.requestHeader !== 'function' || typeof session.toolHistory !== 'function'
    || !Number.isSafeInteger(session.surface?.contentGeneration)) return false;
  const tools = session.requestHeader()?.tools;
  const history = session.toolHistory();
  return Array.isArray(history?.tools) && Array.isArray(history.updates) && Array.isArray(tools)
    && tools.every(t => typeof t?.name === 'string' && t.name.length > 0 && typeof t.description === 'string'
      && t.parameters?.type === 'object' && t.deferLoading !== true);
}

const toolChange = b => b?.type === 'tool-addition' || b?.type === 'tool-removal';
function registryDelta(msg) {
  return msg?.role === 'developer' && msg.source?.kind === 'tool-registry'
    && Array.isArray(msg.content) && msg.content.length > 0
    && msg.content.every(b => toolChange(b) && typeof b.toolName === 'string' && b.toolName.length > 0
      && Object.keys(b).every(key => key === 'type' || key === 'toolName'));
}

export function sectionUpdate(ev) {
  if (ev?.type === 'developer/message') return true;
  const msg = ev?.data?.message;
  return ev?.type === 'system/message' && msg?.source?.kind === 'system-prompt'
    && Array.isArray(msg.source.sections) && (msg.source.sections.length > 0 || msg.source.reset === true || msg.content?.length === 0);
}

// Recognize a reload that ended with exactly the old sections. This comparison
// is only a cache optimization; the host remains the sole author of the prompt.
function unchangedHead(systems) {
  const initial = new Map(), current = new Map();
  for (const [i, ev] of systems.entries()) {
    const { source, content } = ev.data.message;
    if (source.complete || (i && source.reset)) return false;
    for (const section of source.sections) {
      if (section.state === 'retired') current.delete(section.name);
      else {
        const value = { order: section.order, text: content[section.contentIndex].text };
        if (!i) initial.set(section.name, value);
        current.set(section.name, value);
      }
    }
  }
  if (initial.size !== current.size) return false;
  for (const [name, old] of initial) {
    const next = current.get(name);
    if (!next || old.order !== next.order || old.text !== next.text) return false;
  }
  return true;
}

// Only DSH can rebuild a system head. Never synthesize system text from the
// conversation, and never write a system event outside the loop's open step.
function rebuildContext(session, events, evs, runtime, measured) {
  const systems = session.surface.systemNodes;
  if (!Array.isArray(systems) || systems[0]?.seq !== evs[0]?.seq || evs[0]?.type !== 'system/message'
    || typeof runtime.systemPrompt?.assemble !== 'function' || !Number.isSafeInteger(session.seq)) return;
  const active = events.findLast(e => ['turn/start', 'turn/end', 'session/end-seed'].includes(e.type));
  if (active?.type !== 'turn/start' || !Number.isSafeInteger(active.data.turn)) return;
  const all = evs.filter(e => e.type === 'system/message');
  if (systems.length !== all.length || !all.every((ev, i) => {
    const msg = ev.data.message;
    return systems[i].seq === ev.seq && sectionUpdate(ev) && msg.role === 'system'
      && msg.content.every(b => b.type === 'text' && typeof b.text === 'string')
      && msg.source.sections.every(s => s?.name && (s.state === 'retired' || (s.state === 'active'
        && Number.isFinite(s.order) && Number.isSafeInteger(s.contentIndex) && msg.content[s.contentIndex])));
  })) return;
  const { provider, model } = session.requestHeader?.()?.config ?? {};
  if (!provider || !model) return;
  const nodes = (measured ?? runtime.tokenMeter?.measure?.(session))?.nodes;
  if (!Array.isArray(nodes) || nodes.length !== evs.length || !nodes.every((n, i) => n.seq === evs[i].seq
    && Number.isSafeInteger(n.heuristicTokens) && n.heuristicTokens >= 0)) return;
  return { turn: active.data.turn, provider, model, systems: all, prices: new Map(nodes.map(n => [n.seq, n.heuristicTokens])) };
}

// The same classification is used for both the savings check and the commit.
// Unknown developer text is never a registry delta. On older hosts the split
// path remains available, so a missing capability cannot silently drop a rule.
export function foldLayout(session, events, inspected, runtime, measured) {
  const { surfaceEvents: evs, lastLayerIdx } = inspected;
  let tools, rebuild;
  const registry = ev => registryDelta(ev.data.message) && (tools ??= independentTools(session));
  const absorb = ev => {
    if (ev.type === 'developer/message') return registry(ev);
    if (ev === evs[0] || ev.type !== 'system/message' || !sectionUpdate(ev)) return false;
    if (ev.data.message.content.length === 0 && !ev.data.message.source.sections.length && !ev.data.message.source.reset) return true;
    // A mixed span can have an instruction immediately before the fold pair.
    // Never manufacture a checkpoint by splitting that pair around a barrier.
    rebuild ??= !evs.some((e, i) => i > lastLayerIdx && e.type === 'developer/message' && !registry(e))
      && (rebuildContext(session, events, evs, runtime, measured) ?? false);
    return Boolean(rebuild);
  };
  let start = lastLayerIdx + 1;
  if (lastLayerIdx < 0) {
    while (start < evs.length && ['system/message', 'developer/message'].includes(evs[start].type) && !absorb(evs[start])) start++;
  }
  return {
    start, absorb,
    get rebuild() { return rebuild; },
    blocksLegacy(ev) {
      const msg = ev.data.message;
      return (msg?.source?.kind === 'tool-registry' || msg?.content?.some(toolChange)) && !absorb(ev);
    },
  };
}

// A pre-7.1.1 fold can have left several covered runs before its body. Absorb
// only those markers and superseded host updates into the exact same body.
// The replay path recognizes this as a copy, not a new memory registration.
function oldGaps({ nodes, surfaceEvents: evs, history, lastLayerIdx, cuts }, layout) {
  const inputs = [];
  if (!history || lastLayerIdx < 1) return inputs;
  const keys = new Set([...history.sources.values()].map(batch => batch.key));
  for (let i = 1; i <= lastLayerIdx; i++) {
    const ev = evs[i];
    if (!history.visibleLayers.has(ev.seq) || !['equivalence', 'memory', 'memory-view', 'anchors'].includes(ev.data.source?.layer)
      || !ev.data.content.every(b => b.type === 'text')) continue;
    let start = i;
    while (start > 1) {
      const before = evs[start - 1], s = before.data?.source;
      const marker = before.type === 'user/message' && before.surfaceOp?.op === 'replace'
        && s?.kind === FOCUS_SOURCE_KIND && s.layer === 'covered' && keys.has(s.key)
        && before.data.content.length === 1 && before.data.content[0].text === `<folded into="${s.key}"/>`;
      if (!marker && !layout.absorb(before)) break;
      start--;
    }
    if (start === i || !cuts[start] || !cuts[i + 1]) continue;
    inputs.push(['user/message', { ...ev.data, id: randomUUID() }, {
      surfaceOp: { op: 'replace', startSeq: nodes[start], endSeq: nodes[i] }, sourceEventSeqs: nodes.slice(start, i + 1),
    }]);
  }
  return inputs;
}

function price({ surfaceOp, sourceEventSeqs }, prices) {
  return {
    shadowedRange: { start: surfaceOp.startSeq, end: surfaceOp.endSeq },
    shadowedSeqs: sourceEventSeqs,
    shadowedTokenCount: sourceEventSeqs.reduce((sum, seq) => sum + prices.get(seq), 0),
  };
}

// A genuine, model-free region compaction is the host's durable signal to
// rebuild current system sections on the next admitted attempt (even on resume).
// Use the already authored memory as the summary. The following same-text
// projection gives Focus its own metadata without claiming a second summary.
export function contiguousInputs(session, inspected, layout, inputs, offset, turn) {
  const body = inputs.find(input => input[1].source.layer === 'memory');
  if (!body) return inputs;
  const edits = [...inputs, ...oldGaps(inspected, layout)];
  const reset = layout.rebuild;
  if (!reset) return edits;
  const removed = new Set(edits.flatMap(([, , opts]) => opts.sourceEventSeqs));
  const changes = reset.systems.slice(1).filter(e => e.data.message.content.length || e.data.message.source.reset);
  if (!changes.some(e => removed.has(e.seq))) return edits;
  if (turn !== reset.turn) throw new Error('The fold no longer belongs to the active turn.');
  const same = changes.every(e => removed.has(e.seq)) && unchangedHead(reset.systems);
  const { nodes, cuts } = inspected;
  const writes = [];
  for (const edit of edits) {
    const [, msg, opts] = edit;
    const priced = price(opts, reset.prices);
    if (same || edit !== body) {
      writes.push(['compaction/prune', priced], edit);
      continue;
    }
    const { start, end } = priced.shadowedRange;
    if (!cuts[nodes.indexOf(start)] || !cuts[nodes.indexOf(end) + 1] || start === nodes[0]) {
      throw new Error('Cannot compact an incomplete tool exchange or the initial system message.');
    }
    const seq = session.seq + offset + writes.length;
    const compactionId = randomUUID();
    writes.push(
      ['compaction/start', { compactionId, turn }],
      ['compaction/summary', { compactionId, ...priced, summary: msg.content, provider: reset.provider, model: reset.model }],
      ['user/message', { ...msg, id: randomUUID(), source: { kind: 'compact-checkpoint', compactionId } }, {
        surfaceOp: opts.surfaceOp, sourceEventSeqs: [seq, seq + 1, ...opts.sourceEventSeqs],
      }],
      ['compaction/end', { compactionId, turn }],
      ['user/message', msg, { surfaceOp: { op: 'replace', startSeq: seq + 2, endSeq: seq + 2 },
        sourceEventSeqs: [seq + 2, ...opts.sourceEventSeqs] }],
    );
  }
  return writes;
}
