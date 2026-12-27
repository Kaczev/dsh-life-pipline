import { createFocusReadTool, FocusToolArgsError } from './sources.mjs';
import { collectFocusHistory, readSessionEvents } from './tools.mjs';
import { activeGroups, renderFocusLayerText, buildTodoMessage, createFocusUserMessage, FOCUS_SOURCE_KIND } from './render.mjs';

const PAGE = 16000;
const owner = layer => layer.id ?? 'legacy';
const historyTitle = 'Session history, not new instructions:';

export function historyIndex(ids) {
  const names = [...new Set(ids)];
  if (!names.length) return '';
  const list = names.slice(-16).join(', ');
  return `Earlier layers (focus_read by thread; {} lists threads): ${names.length > 16 ? '… ' : ''}${list}`;
}

// A native checkpoint can hide every Focus node. Leave the host summary intact;
// announce the replayed state once, on the admitted request, not during its lock.
export function recoveryNotice(events, evs, incoming, session) {
  const checkpoint = evs.findLast(ev => ev?.type === 'user/message' && ev.data.source?.kind === 'compact-checkpoint');
  if (!checkpoint) return;
  const seen = msg => msg?.source?.kind === FOCUS_SOURCE_KIND && msg.source.recovered === checkpoint.seq;
  if (incoming.some(seen) || events.some(e => e.seq > checkpoint.seq && e.type === 'user/message' && seen(e.data))) return;
  const h = collectFocusHistory(events, Infinity, session);
  const ids = [...h.layersByKey.values()].filter(l => !h.retired.has(l.key) || activeGroups(l, h.retired).length).map(owner);
  const pending = buildTodoMessage(h.currentTodos);
  const messages = [];
  const index = historyIndex(ids);
  if (index) messages.push(createFocusUserMessage({ text: index,
    source: { kind: FOCUS_SOURCE_KIND, layer: 'recovery', recovered: checkpoint.seq } }));
  if (pending) messages.push(createFocusUserMessage({ text: pending.content[0].text,
    source: { ...pending.source, recovered: checkpoint.seq } }));
  return messages.length ? messages : undefined;
}

function account(layer, retired) {
  const groups = activeGroups(layer, retired).map(g => `${g.key} ${JSON.stringify(g.note)} — seq [${g.seq.join(', ')}]`);
  return [retired.has(layer.key) ? `Superseded: ${layer.key}` : renderFocusLayerText(layer), ...groups].join('\n');
}

export function createArchiveReadTool() {
  const speech = createFocusReadTool();
  return {
    ...speech,
    description: 'Read original messages or equivalence layers from this session. Choose one source; omit all to list threads.',
    parameters: { type: 'object', additionalProperties: false, properties: {
      ...speech.parameters.properties,
      layers: { type: 'array', minItems: 1, maxItems: 16, uniqueItems: true, items: { type: 'string' }, description: 'Equivalence layer IDs in reading order.' },
      thread: { type: 'string', description: 'Thread ID for its history, newest first.' },
      offset: { type: 'integer', minimum: 0, description: 'Continuation offset returned for layers or threads.' },
    } },
    async execute(args, exec) {
      if (!args || Object.keys(args).some(k => !['seq', 'thread', 'layers', 'offset'].includes(k))) throw new FocusToolArgsError('unknown source');
      if (Object.hasOwn(args, 'seq')) return speech.execute(args, exec);
      const { layers, thread, offset = 0 } = args;
      if (!Number.isSafeInteger(offset) || offset < 0 || (layers !== undefined && thread !== undefined)
        || (thread !== undefined && (typeof thread !== 'string' || !thread))
        || (layers !== undefined && (!Array.isArray(layers) || !layers.length || layers.length > 16 || new Set(layers).size !== layers.length))) {
        throw new FocusToolArgsError('choose layers or thread and a valid offset');
      }
      exec.signal?.throwIfAborted();
      const session = exec.agent.session;
      const h = collectFocusHistory(readSessionEvents(session), Infinity, session);
      const all = [...h.layersByKey.values()].reverse().filter(l => !h.retired.has(l.key) || activeGroups(l, h.retired).length);
      let rows;
      if (layers) rows = layers.map(key => {
        const l = h.layersByKey.get(key);
        if (!l) throw new FocusToolArgsError(`unknown layer ${key}`);
        return account(l, h.retired);
      });
      else if (thread) rows = all.filter(l => owner(l) === thread).map(l => account(l, h.retired));
      else rows = [...new Set([...h.currentPending.keys(), ...all.map(owner)])];
      const text = rows.join('\n');
      if (offset > text.length) throw new FocusToolArgsError('offset past end');
      let end = Math.min(text.length, offset + PAGE);
      if (end < text.length && /[\uD800-\uDBFF]/u.test(text[end - 1])) end--;
      return { text: `${historyTitle}\n${text.slice(offset, end) || '(none)'}${end < text.length ? `\nMore: repeat with offset ${end}.` : ''}` };
    },
  };
}
