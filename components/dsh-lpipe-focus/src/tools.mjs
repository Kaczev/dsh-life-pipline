import { isDeepStrictEqual } from 'node:util';
import { FOCUS_SOURCE_KIND, MAX_RECENT_DIALOGUE_CHARS, renderFocusLayerText } from './render.mjs';
import { ImageCatalog, ImageReferenceError, verifySelection } from './images.mjs';
import { checkSeqs, FocusToolArgsError, resolveSpeech, speech } from './sources.mjs';
import { ANCHOR_KEY, checkKey, checkText, groups, nonblank, selection, updatePending, validateFocusEquateArgs as decodeThreads } from './threads.mjs';
import { decodeMemorySource, memoryDescription, memoryParameters, recordMemory, validateFocusEquateArgs } from './memory.mjs';
export { validateFocusEquateArgs };

export const FOCUS_TOOL_NAME = 'focus_equate';

export { FocusToolArgsError };

export function readSessionEvents(session) {
  if (!session) return [];
  if (typeof session.snapshotEvents === 'function') {
    const events = session.snapshotEvents();
    return Array.isArray(events) ? events : [];
  }
  return Array.isArray(session.events) ? session.events : [];
}

const CONTENT_FIELDS = ['definitions', 'experience', 'conclusions', 'guidance'];
const DETAIL_FIELDS = [...CONTENT_FIELDS, 'work_done', 'todos', 'next'];
const LAYER_FIELDS = new Set(['key', 'supersedes', ...DETAIL_FIELDS]);
const DETAIL_ENTRY_FIELDS = new Set(['content', 'known', 'unknown']);

function normalizeDetailEntry(entry, field, index) {
  const location = `${field}[${index}]`;
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new FocusToolArgsError(`${location} must be a detail entry object`);
  }
  for (const property of Object.keys(entry)) {
    if (!DETAIL_ENTRY_FIELDS.has(property)) throw new FocusToolArgsError(`unexpected property "${location}.${property}"`);
  }
  if (!Object.hasOwn(entry, 'content')) throw new FocusToolArgsError(`${location}.content is required`);
  const content = checkText(entry.content, `${location}.content`);
  if (!content) throw new FocusToolArgsError(`${location}.content must be nonblank`);
  const result = { content };
  for (const property of ['known', 'unknown']) {
    if (!Object.hasOwn(entry, property) || entry[property] === '') continue;
    const text = checkText(entry[property], `${location}.${property}`);
    if (!text) throw new FocusToolArgsError(`${location}.${property} must be nonblank when provided`);
    result[property] = text;
  }
  return result;
}

function normalizeDetailList(value, field) {
  if (!Array.isArray(value)) throw new FocusToolArgsError(`${field} must be a detail list array`);
  const entries = Array.from(value, (entry, index) => normalizeDetailEntry(entry, field, index));
  return entries;
}

function references(supersedes, knownKeys, key, anchors) {
  if (!Array.isArray(supersedes)) throw new FocusToolArgsError('supersedes must be an array of earlier layer keys');
  const refs = new Set();
  for (const ref of supersedes) {
    checkKey(ref, 'supersedes item');
    if (ref === key) throw new FocusToolArgsError('a layer cannot supersede itself');
    if (refs.has(ref)) throw new FocusToolArgsError(`duplicate supersedes key "${ref}"`);
    if (knownKeys && !knownKeys.has(ref) && !anchors?.has(ref)) throw new FocusToolArgsError(`unknown earlier layer key "${ref}"`);
    refs.add(ref);
  }
  return [...refs];
}

export function validateLegacyArgs(args, knownKeys = new Set(), { anchors } = {}) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new FocusToolArgsError('arguments must be an object');
  for (const field of Object.keys(args)) {
    if (!['context', 'images', 'outstanding', 'supersedes', 'verbatim'].includes(field)) throw new FocusToolArgsError(`unexpected property "${field}"`);
  }
  // Successful layers, including retired ones, reserve their IDs across restarts.
  const reserved = new Set([...(knownKeys?.keys?.() ?? knownKeys ?? []), ...(anchors?.keys?.() ?? [])]);
  let index = [...reserved].filter(key => typeof key === 'string' && !/-v[1-9][0-9]*$/u.test(key)).length + 1;
  while (reserved.has(`f${index}`)) index++;
  const key = `f${index}`;
  const layer = { key, context: nonblank(args.context, 'context'), supersedes: references(args.supersedes === undefined ? [] : args.supersedes, knownKeys, key, anchors) };
  if (args.verbatim !== undefined) layer.verbatim = groups(args.verbatim, key, reserved);
  Object.assign(layer, selection(args));
  if (Object.hasOwn(args, 'outstanding')) {
    if (!Array.isArray(args.outstanding)) throw new FocusToolArgsError('outstanding must be an array');
    layer.todos = Array.from(args.outstanding, (text, i) => ({ content: nonblank(text, `outstanding[${i}]`) }));
  }
  return layer;
}

// Decode the old contract only on replay. Its action hints never reach the surface.
function decodeLayer(args, knownKeys, currentTodos = [], anchors) {
  if (args && Object.hasOwn(args, 'context')) return validateLegacyArgs(args, knownKeys, { anchors });
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new FocusToolArgsError('invalid legacy layer');
  for (const field of Object.keys(args)) {
    if (!LAYER_FIELDS.has(field)) throw new FocusToolArgsError(`unexpected legacy field "${field}"`);
  }
  const { key } = args;
  checkKey(key, 'key');
  if (knownKeys?.has(key)) throw new FocusToolArgsError(`duplicate key "${key}"`);
  const layer = { key, supersedes: references(args.supersedes, knownKeys, key) };
  for (const field of DETAIL_FIELDS) {
    if (!Object.hasOwn(args, field)) continue;
    const entries = normalizeDetailList(args[field], field);
    if (entries.length || field === 'todos' || field === 'next') layer[field] = entries;
  }
  if (!CONTENT_FIELDS.some(field => layer[field]?.length)) {
    throw new FocusToolArgsError('at least one of definitions, experience, conclusions, or guidance must contain an entry');
  }
  const resultingTodos = Object.hasOwn(layer, 'todos') ? layer.todos : currentTodos;
  if (resultingTodos.length && !layer.next?.length) {
    throw new FocusToolArgsError('next must contain at least one entry while unfinished user work remains');
  }
  return layer;
}

export function readFocusLayerSource(source, knownKeys, anchors = new Map()) {
  if (source?.kind !== FOCUS_SOURCE_KIND || source.layer !== 'equivalence') return null;
  const { kind, layer, createdAt, projection, ...args } = source;
  if (Object.hasOwn(args, 'todos') || Object.hasOwn(args, 'next')) return null;
  try {
    if (Object.hasOwn(args, 'context')) {
      const { key, context, supersedes, recentDialogue, verbatim, ...extra } = args;
      checkKey(key, 'key');
      if (Object.keys(extra).length || knownKeys?.has(key)) return null;
      const result = { key, context: nonblank(context, 'context'), supersedes: references(supersedes, knownKeys, key, anchors) };
      if (verbatim !== undefined) result.verbatim = groups(verbatim, key, new Set([...(knownKeys?.keys?.() ?? knownKeys ?? []), ...(anchors?.keys?.() ?? [])]));
      if (recentDialogue !== undefined) {
        if (typeof recentDialogue !== 'string' || recentDialogue.length > MAX_RECENT_DIALOGUE_CHARS) return null;
        if (recentDialogue) result.recentDialogue = recentDialogue;
      }
      return result;
    }
    return decodeLayer(args, knownKeys);
  } catch (error) {
    if (error instanceof FocusToolArgsError) return null;
    throw error;
  }
}

function normalizeSeedTodos(source) {
  try {
    if (Object.hasOwn(source, 'entries')) return normalizeDetailList(source.entries, 'todos');
    return null;
  } catch (error) {
    if (error instanceof FocusToolArgsError) return null;
    throw error;
  }
}

function verifySources(layer, events, before) {
  for (const row of layer.threads ?? [layer]) {
    for (const group of row.verbatim ?? []) resolveSpeech(events, group.seq, before, !layer.threads);
  }
}

// A detached materialized batch must satisfy the same contract as a receipt.
// Projection changes only visibility; it is never a new pending snapshot.
function readBatch(source, state, batches, events, before) {
  const { kind, layer, createdAt, projection, updates, ...batch } = source;
  const known = batches.get(batch.key);
  if (known) return isDeepStrictEqual(known, batch) ? known : null;
  if (typeof batch.key !== 'string' || !/^f[1-9][0-9]*$/u.test(batch.key) || !Array.isArray(batch.threads)) return null;
  const nextBatch = Number(batch.key.slice(1));
  if (!Number.isSafeInteger(nextBatch) || nextBatch < state.nextBatch) return null;
  const threads = batch.threads.map(row => {
    const { key, ...args } = row ?? {};
    if (!Object.hasOwn(args, 'context') && Array.isArray(args.supersedes) && !args.supersedes.length) delete args.supersedes;
    return args;
  });
  const decoded = decodeThreads({ threads, ...selection(batch) }, { ...state, nextBatch });
  if (!isDeepStrictEqual(decoded, batch)) return null;
  verifySources(decoded, events, before);
  return decoded;
}

// The durable log, not the current surface, reserves a key. A successful receipt
// can precede its folded layer on restore. Never derive identity from message text.
export function collectFocusHistory(events, beforeSeq = Infinity, session) {
  const layersByKey = new Map(), batches = new Map(), currentPending = new Map();
  const anchors = new Map(), retired = new Set();
  const visibleLayers = new Map();
  const state = { layersByKey, currentPending, anchors, retired, nextBatch: 1,
    memories: [], current: new Map(), versions: new Map() };
  let turn = 0;
  const legacyVersions = new Map();
  function legacy(name, value) {
    const current = state.current.get(name);
    if (!value && (!current || !current.legacy)) return;
    if (value && current?.text === value.text && isDeepStrictEqual(current?.seq, value.seq)) return;
    const version = (legacyVersions.get(name) ?? 0) + 1;
    legacyVersions.set(name, version);
    recordMemory(state, { name, mode: value ? 'keep' : 'retired', key: `legacy/${name}/${version}`, turn, legacy: true, ...value });
  }
  function retire(key) {
    if (!retired.has(key)) legacy(key, null);
    retired.add(key);
  }
  function anchor(group) {
    if (anchors.has(group.key)) return;
    anchors.set(group.key, group);
    const seq = group.seq.filter(n => speech(events[n]?.seq === n ? events[n] : events.find(e => e.seq === n)));
    legacy(group.key, seq.length ? { seq, note: group.note } : { text: `${group.note} (legacy context, not speech)` });
  }
  let hasThreadBatch = false;
  function reserve(index) {
    if (Number.isSafeInteger(index) && index < Number.MAX_SAFE_INTEGER) state.nextBatch = Math.max(index + 1, state.nextBatch);
  }
  function remember(layer) {
    batches.set(layer.key, layer);
    if (layer.threads) hasThreadBatch = true;
    reserve(batches.size);
    if (/^[fm][1-9][0-9]*$/u.test(layer.key)) reserve(Number(layer.key.slice(1)));
    if (layer.entries) {
      for (const entry of layer.entries) recordMemory(state, entry);
      return;
    }
    for (const row of layer.threads ?? [layer]) {
      if (layer.threads && !row.context) continue;
      layersByKey.set(row.key, layer.threads ? row : { ...row, id: 'legacy' });
      legacy(row.key, { text: row.context ?? renderFocusLayerText(row) });
      row.verbatim?.forEach((group, i) => {
        const key = `${row.key}${layer.threads ? ':' : '-v'}${i + 1}`;
        anchor({ key, ...group });
      });
    }
  }
  function setTodos(todos, threads) {
    currentTodos = todos;
    const previous = new Map(currentPending);
    if (threads) updatePending(currentPending, threads);
    else {
      currentPending.clear();
      if (todos.length) currentPending.set('legacy', todos.map(({ content, known, unknown }) =>
        [content, known && `Known: ${known}`, unknown && `Unknown: ${unknown}`].filter(Boolean).join('\n')).join('\n'));
    }
    for (const id of new Set([...previous.keys(), ...currentPending.keys()])) {
      const text = currentPending.get(id);
      if (text !== previous.get(id)) legacy(`pending:${id}`, text ? { text, pending: true } : null);
    }
  }
  function decodeAccount(args, before) {
    if (args && (Object.hasOwn(args, 'keep') || Object.hasOwn(args, 'remember') || (Object.hasOwn(args, 'images') && Object.keys(args).length === 1))) {
      return validateFocusEquateArgs(args, state, events, before, turn);
    }
    return args && Object.hasOwn(args, 'threads') ? decodeThreads(args, state)
      : decodeLayer(args, batches, currentTodos, anchors);
  }
  const checkpoints = new Map();
  const sources = new Map();
  const catalog = new ImageCatalog();
  let currentImages = [];
  let currentTodos = [];
  let pending = null;
  for (const ev of events) {
    if (ev.seq >= beforeSeq) break;
    const observed = catalog.observe(ev, session);
    const data = ev.data;
    if (Number.isSafeInteger(data?.turn)) turn = data.turn;
    switch (ev.type) {
      case 'assistant/message': {
        const content = data?.message?.content;
        const calls = Array.isArray(content) ? content.filter(b => b?.type === 'tool-call') : [];
        const call = calls[0];
        pending = !data?.interrupted && Number.isSafeInteger(data?.turn) && Number.isSafeInteger(data?.step)
          && calls.length === 1 && call.name === FOCUS_TOOL_NAME && typeof call.id === 'string' && call.id
          ? { seq: ev.seq, id: call.id, turn: data.turn, step: data.step, raw: call.arguments ?? call.input } : null;
        break;
      }
      case 'tool/call':
        if (pending) {
          if (pending.traced || data?.name !== FOCUS_TOOL_NAME || data.callId !== pending.id || data.turn !== pending.turn || data.step !== pending.step) pending = null;
          else { pending.trace = data.arguments; pending.traced = true; }
        }
        break;
      case 'tool/result': {
        const match = pending;
        pending = null;
        const msg = data?.message;
        if (!match || !msg || data.turn !== match.turn || data.step !== match.step || msg.isError || data.error !== undefined
          || (msg.toolCallId ?? msg.source?.callId) !== match.id || (msg.source?.callId !== undefined && msg.source.callId !== match.id)) break;
        try {
          const decode = raw => typeof raw === 'string' ? JSON.parse(raw) : raw;
          const args = decode(match.raw ?? match.trace);
          const layer = decodeAccount(args, match.seq);
          if (match.traced && match.raw != null && match.trace !== match.raw
            && !isDeepStrictEqual(layer, decodeAccount(decode(match.trace), match.seq))) break;
          verifySources(layer, events, match.seq);
          // Resolve legacy receipts at their original log position, before later collisions.
          if (layer.images) layer.images = catalog.selection(layer.images);
          const recentDialogue = data.meta?.recentDialogue;
          if (!layer.entries && !layer.threads && typeof recentDialogue === 'string' && recentDialogue.length > 0
            && recentDialogue.length <= MAX_RECENT_DIALOGUE_CHARS) layer.recentDialogue = recentDialogue;
          if (data.meta?.imageIds !== undefined && !isDeepStrictEqual(data.meta.imageIds, layer.images)) break;
          currentImages = layer.images ?? currentImages;
          if (Object.hasOwn(layer, 'todos')) setTodos(layer.todos, layer.threads);
          const recentSeqs = Array.isArray(data.meta?.recentSeqs) ? data.meta.recentSeqs : undefined;
          checkpoints.set(match.seq, { layer, args, currentTodos, currentImages, recentSeqs });
          remember(layer);
        } catch (error) {
          if (!(error instanceof FocusToolArgsError || error instanceof SyntaxError || error instanceof ImageReferenceError)) throw error;
        }
        break;
      }
      case 'user/message': {
        pending = null;
        const source = data?.source;
        if (source?.kind === FOCUS_SOURCE_KIND && source.layer === 'memory') {
          try {
            const prior = batches.get(source.key);
            const batch = decodeMemorySource(source, state, events, ev.seq, prior);
            if (!batch) break;
            const carry = readView(source.carry, state);
            if (source.carry && !carry) break;
            if (!prior) {
              if (batch.images) currentImages = catalog.selection(batch.images);
              remember(batch);
            }
            sources.set(ev.seq, batch);
            visibleLayers.set(ev.seq, { kind: 'memory', entries: [...(carry?.entries ?? []), ...batch.entries], short: carry?.short ?? [] });
          } catch (error) {
            if (!(error instanceof FocusToolArgsError || error instanceof ImageReferenceError)) throw error;
          }
          break;
        }
        if (source?.kind === FOCUS_SOURCE_KIND && ['memory-view', 'recovery'].includes(source.layer)) {
          const view = readView(source.view, state);
          if (!view) break;
          if (source.layer === 'memory-view') {
            const from = ev.sourceEventSeqs;
            if (ev.surfaceOp?.op !== 'replace' || !Array.isArray(from) || !from.length || !from.every(n => visibleLayers.has(n))) break;
          }
          visibleLayers.set(ev.seq, { kind: source.layer, ...view });
          break;
        }
        if (!checkpoints.size && source?.kind === FOCUS_SOURCE_KIND && source.layer === 'image-selection' && catalog.matchesUpdate(source.images, observed)) {
          currentImages = source.images;
          break;
        }
        if (source?.kind === FOCUS_SOURCE_KIND && ['pending-state', 'equivalence'].includes(source.layer) && Array.isArray(source.updates)) {
          try {
            for (const update of source.updates) {
              if (!update || batches.has(update.key)) continue;
              const batch = readBatch(update, state, batches, events, ev.seq);
              if (!batch?.threads?.every(row => !row.context)) continue;
              remember(batch);
              setTodos(batch.todos, batch.threads);
              currentImages = batch.images ?? currentImages;
            }
          } catch (error) {
            if (!(error instanceof FocusToolArgsError)) throw error;
          }
          if (source.layer === 'pending-state') break;
        }
        if (source?.kind === FOCUS_SOURCE_KIND && source.layer === 'anchors') {
          const rows = source.groups;
          try {
            if (!Array.isArray(rows) || !rows.length) break;
            const seen = new Set();
            const parsed = rows.map((group, index) => {
              if (!group || typeof group.key !== 'string' || !ANCHOR_KEY.test(group.key)) throw new FocusToolArgsError('invalid anchor key');
              if (seen.has(group.key)) throw new FocusToolArgsError('duplicate anchor key');
              seen.add(group.key);
              return { key: group.key, note: nonblank(group.note, `groups[${index}].note`), seq: checkSeqs(group.seq) };
            });
            for (const group of parsed) resolveSpeech(events, group.seq, ev.seq, !group.key.includes(':'));
            if (parsed.some(group => anchors.has(group.key) && !isDeepStrictEqual(anchors.get(group.key), group))) break;
            for (const group of parsed) {
              anchor(group);
              if (group.key.includes(':')) reserve(Number(group.key.split(':')[1]));
              else if (/^f[1-9][0-9]*-v/u.test(group.key)) reserve(Number(group.key.slice(1).split('-')[0]));
            }
            visibleLayers.set(ev.seq, { kind: 'anchors', groups: parsed });
            break;
          } catch (error) {
            if (error instanceof FocusToolArgsError) break;
            throw error;
          }
        }
        // A seed may contain only materialized messages. Structured entries are authoritative.
        if (source?.kind === FOCUS_SOURCE_KIND && source.layer === 'equivalence' && Object.hasOwn(source, 'threads')) {
          try {
            const batch = readBatch(source, state, batches, events, ev.seq);
            if (!batch) break;
            if (!batches.has(batch.key)) {
              remember(batch);
              setTodos(batch.todos, batch.threads);
              currentImages = batch.images ?? currentImages;
            }
            for (const row of batch.threads) for (const key of row.supersedes) retire(key);
            sources.set(ev.seq, batch);
            visibleLayers.set(ev.seq, { kind: 'equivalence', layer: batch });
          } catch (error) {
            if (!(error instanceof FocusToolArgsError)) throw error;
          }
          break;
        }
        if (!checkpoints.size && source?.kind === FOCUS_SOURCE_KIND && source.layer === 'references'
          && observed.length && catalog.matchesSeed(source.images, observed)) {
          currentImages = observed;
          if (!hasThreadBatch) setTodos(normalizeSeedTodos(source) ?? currentTodos);
        }
        if (!checkpoints.size && !hasThreadBatch && source?.kind === FOCUS_SOURCE_KIND && ['todos', 'outstanding'].includes(source.layer)) {
          setTodos(normalizeSeedTodos(source) ?? currentTodos);
        }
        const layer = readFocusLayerSource(source);
        if (!layer || anchors.has(layer.key) || layer.supersedes.some(key => !layersByKey.has(key) && !anchors.has(key))) break;
        const prior = batches.get(layer.key);
        if (prior) {
          const { todos, images, next, ...materialized } = prior;
          // Historical 5.0.0 folds could retire a prior excerpt without changing the account.
          if (!layer.recentDialogue) delete materialized.recentDialogue;
          if (!isDeepStrictEqual(materialized, layer)) break;
        }
        if (!prior && layer.verbatim) {
          try {
            for (const group of groups(layer.verbatim, layer.key, layersByKey)) resolveSpeech(events, group.seq, ev.seq, true);
          } catch (error) {
            if (error instanceof FocusToolArgsError) break;
            throw error;
          }
        }
        if (!prior) remember(layer);
        visibleLayers.set(ev.seq, { kind: 'equivalence', layer });
        for (const key of layer.supersedes) retire(key);
        sources.set(ev.seq, layer);
        break;
      }
      case 'system/message': case 'developer/message': case 'step/start': case 'step/end': case 'turn/start': case 'turn/end':
        pending = null;
        break;
    }
  }
  return { ...state, keys: new Set([...layersByKey.keys(), ...anchors.keys()]), visibleLayers, checkpoints, sources, currentTodos, currentImages, catalog };
}

function readView(view, state) {
  if (!Array.isArray(view?.keys) || !Array.isArray(view.short) || new Set(view.keys).size !== view.keys.length) return;
  const entries = view.keys.map(key => state.versions.get(key));
  if (entries.some(entry => !entry) || view.short.some(key => !view.keys.includes(key))) return;
  return { entries, short: view.short };
}

export function createFocusEquateTool({ onDiagnostic = () => {}, services = () => ({}), preflight } = {}) {
  return {
    name: FOCUS_TOOL_NAME,
    description: memoryDescription,
    parameters: memoryParameters,
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['summary', 'key'],
        properties: {
          summary: { type: 'string' }, key: { type: 'string' },
          imageIds: { type: 'array', items: { type: 'string' } },
          recentSeqs: { type: 'array', items: { type: 'integer' } },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.summary }],
      presentationMeta: (_args, { imageIds, recentSeqs }) => ({
        ...(imageIds && { imageIds }), ...(recentSeqs && { recentSeqs }),
      }),
    },
    async execute(args, exec) {
      const session = exec?.agent?.session;
      const events = readSessionEvents(session);
      const latest = events.findLast(e => e.type === 'assistant/message');
      const content = latest?.data?.message?.content;
      const siblingCalls = Array.isArray(content) ? content.filter(b => b.type === 'tool-call') : [];
      if (siblingCalls.length > 1) {
        onDiagnostic({
          event: 'rejected-parallel',
          sessionId: session?.id ?? null,
          toolCallCount: siblingCalls.length,
          siblingTools: siblingCalls.map((call) => call?.name).filter(Boolean),
        });
        throw new FocusToolArgsError(
          `${FOCUS_TOOL_NAME} must be called alone; wait for all sibling tool results to finish first`,
        );
      }
      const history = collectFocusHistory(events, Infinity, session);
      const before = siblingCalls[0]?.name === FOCUS_TOOL_NAME ? latest.seq : session?.seq;
      const layer = validateFocusEquateArgs(args, history, events, before, latest?.data?.turn);
      const runtime = services();
      let recentSeqs;
      try {
        if (layer.images) layer.images = history.catalog.selection(layer.images);
        const ids = layer.images ?? history.currentImages;
        await verifySelection(ids, history.catalog, runtime.attachments, exec?.signal, layer.images ? { session, llm: runtime.llm } : undefined);
        if (session?.surface) recentSeqs = preflight?.(session, layer, history, runtime);
      } catch (error) {
        exec?.signal?.throwIfAborted();
        throw new FocusToolArgsError(error.message);
      }
      const { key } = layer;
      return {
        key,
        summary: layer.entries.length ? `Updated ${layer.entries.length} working memory entries.` : 'Updated image selection.',
        ...(layer.images && { imageIds: layer.images }),
        ...(recentSeqs && { recentSeqs }),
      };
    },
  };
}
