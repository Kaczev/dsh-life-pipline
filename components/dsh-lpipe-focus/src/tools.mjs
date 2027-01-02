import { isDeepStrictEqual } from 'node:util';
import { FOCUS_SOURCE_KIND, MAX_RECENT_DIALOGUE_CHARS, renderFocusLayerText } from './render.mjs';
import { ImageCatalog, ImageReferenceError, pictureSourceSeq, verifySelection } from './images.mjs';
import { checkSeqs, FocusToolArgsError, resolveSpeech, rewoundSeqs, sourceNumbers, speech } from './sources.mjs';
import { ANCHOR_KEY, checkKey, checkText, groups, nonblank, selection, updatePending, validateFocusEquateArgs as decodeThreads } from './threads.mjs';
import { batchEntries, decodeMemorySource, isImageUpdate, memoryDescription, memoryParameters, recordMemory, validateFocusEquateArgs } from './memory.mjs';
import { availableSelection, commitAttention, initialAttention, planAttention, validSelection } from './attention.mjs';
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

const decode = raw => typeof raw === 'string' ? JSON.parse(raw) : raw;
const isInvalid = error => error instanceof FocusToolArgsError || error instanceof SyntaxError || error instanceof ImageReferenceError;

function findCall(calls) {
  const focus = calls.filter(call => call.name === FOCUS_TOOL_NAME);
  if (focus.length !== 1 || calls.some(c => typeof c.id !== 'string' || !c.id || !c.name)
    || new Set(calls.map(c => c.id)).size !== calls.length) return;
  return focus[0];
}

// The durable log, not the current surface, reserves a key. A successful receipt
// can precede its folded layer on restore. Never derive identity from message text.
export function collectFocusHistory(events, beforeSeq = Infinity, session) {
  const layersByKey = new Map(), batches = new Map(), currentPending = new Map();
  const anchors = new Map(), retired = new Set();
  const visibleLayers = new Map();
  const catalog = new ImageCatalog(), withdrawn = rewoundSeqs(events, beforeSeq);
  const state = { layersByKey, currentPending, anchors, retired, nextBatch: 1, catalog, ...initialAttention(),
    memories: [], current: new Map(), versions: new Map() };
  function legacySelection(ids) {
    if (ids) state.currentImages = state.desiredImages = state.unboundImages = ids;
  }
  let turn = 0;
  const legacyVersions = new Map();
  function legacy(name, value) {
    const current = state.current.get(name);
    if (!value && (!current || !current.legacy)) return;
    if (value && current?.text === value.text && isDeepStrictEqual(current?.seq, value.seq)) return;
    const version = (legacyVersions.get(name) ?? 0) + 1;
    legacyVersions.set(name, version);
    const entry = { name, mode: value ? 'keep' : 'retired', key: `legacy/${name}/${version}`, turn, legacy: true, ...value };
    recordMemory(state, entry);
    state.displayed.set(name, entry);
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
      for (const entry of batchEntries(layer)) if (!state.versions.has(entry.key)) recordMemory(state, entry);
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
      return validateFocusEquateArgs(args, state, events, before, turn, true);
    }
    return args && Object.hasOwn(args, 'threads') ? decodeThreads(args, state)
      : decodeLayer(args, batches, currentTodos, anchors);
  }
  const checkpoints = new Map();
  const sources = new Map();
  let currentTodos = [];
  let pending = null;
  function startCall(ev) {
    const { data, seq } = ev, content = data?.message?.content;
    if (data?.interrupted || withdrawn.has(seq) || !Number.isSafeInteger(data?.turn) || !Number.isSafeInteger(data?.step) || !Array.isArray(content)) return;
    const calls = content.filter(b => b?.type === 'tool-call');
    const call = findCall(calls);
    if (!call) return;
    const siblings = new Map(calls.filter(c => c !== call).map(c => [c.id, c.name]));
    const match = { seq, id: call.id, turn: data.turn, step: data.step, raw: call.arguments ?? call.input, siblings };
    // Resolve at the call, not at the receipt: a faster sibling may already
    // have committed a new attachment by the time the result reaches the log.
    try {
      const args = decode(match.raw);
      if (siblings.size && args?.prepare !== true) return;
      if (args && !['threads', 'context', 'key'].some(k => Object.hasOwn(args, k))) {
        const layer = validateFocusEquateArgs(args, state, events, seq, data.turn);
        match.modern = { args, layer, plan: planAttention(state, layer, args) };
      }
    } catch (error) { if (!isInvalid(error)) throw error; }
    return match;
  }
  for (const ev of events) {
    if (ev.seq >= beforeSeq) break;
    const observed = catalog.observe(ev, session);
    const data = ev.data;
    if (Number.isSafeInteger(data?.turn)) turn = data.turn;
    switch (ev.type) {
      case 'assistant/message': {
        pending = startCall(ev);
        break;
      }
      case 'tool/call':
        if (pending) {
          if (data?.turn !== pending.turn || data.step !== pending.step || withdrawn.has(ev.seq)) pending = null;
          else if (pending.siblings.has(data.callId) && pending.siblings.get(data.callId) === data.name) break;
          else if (pending.traced || data.name !== FOCUS_TOOL_NAME || data.callId !== pending.id) pending = null;
          else { pending.trace = data.arguments; pending.traced = true; }
        }
        break;
      case 'tool/result': {
        const match = pending;
        const msg = data?.message;
        const id = msg?.toolCallId ?? msg?.source?.callId;
        if (match?.siblings.has(id) && data.turn === match.turn && data.step === match.step
          && (!msg.source?.callId || msg.source.callId === id)) { match.siblings.delete(id); break; }
        pending = null;
        if (!match || !msg || data.turn !== match.turn || data.step !== match.step || msg.isError || data.error !== undefined
          || data.interrupted || withdrawn.has(ev.seq) || id !== match.id || (msg.source?.callId !== undefined && msg.source.callId !== match.id)) break;
        try {
          if (data.meta?.focusVersion !== undefined && data.meta.focusVersion !== 71) break;
          const modern = data.meta?.focusVersion === 71;
          if (modern && !match.modern) break;
          const args = modern ? match.modern.args : decode(match.raw ?? match.trace);
          const layer = modern ? match.modern.layer : decodeAccount(args, match.seq);
          if (modern) {
            if (match.traced && !isDeepStrictEqual(args, decode(match.trace))) break;
            const { plan } = match.modern;
            if (layer.prepare) {
              if (!match.traced || data.meta.imageIds || data.meta.recentSeqs || data.meta.trailChars) break;
              if (layer.entries.some(e => e.seq?.some(n => withdrawn.has(n)) || e.pictures?.some(p => withdrawn.has(pictureSourceSeq(p.source))))) break;
            } else if (!validSelection(plan, data.meta.imageIds ?? [])) break;
            commitAttention(state, layer, plan, data.meta.imageIds ?? []);
            if (!layer.prepare) state.selectionSeq = ev.seq;
            if (layer.imageOnly) for (const entry of layer.entries) {
              if (entry.mode === 'retired' && !state.prepared.has(entry.name)) state.displayed.delete(entry.name);
            }
          } else {
            if (match.traced && match.raw != null && match.trace !== match.raw
              && !isDeepStrictEqual(layer, decodeAccount(decode(match.trace), match.seq))) break;
            verifySources(layer, events, match.seq);
            if (layer.images) layer.images = catalog.selection(layer.images);
            if (data.meta?.imageIds !== undefined && !isDeepStrictEqual(data.meta.imageIds, layer.images)) break;
            legacySelection(layer.images);
          }
          const recentDialogue = data.meta?.recentDialogue;
          if (!layer.entries && !layer.threads && typeof recentDialogue === 'string' && recentDialogue.length > 0
            && recentDialogue.length <= MAX_RECENT_DIALOGUE_CHARS) layer.recentDialogue = recentDialogue;
          if (Object.hasOwn(layer, 'todos')) setTodos(layer.todos, layer.threads);
          const recentSeqs = Array.isArray(data.meta?.recentSeqs) ? data.meta.recentSeqs : undefined;
          const trailChars = modern && Number.isSafeInteger(data.meta.trailChars) && data.meta.trailChars <= 16384 ? data.meta.trailChars : 0;
          if (!layer.prepare) checkpoints.set(match.seq, { layer, args, currentTodos, currentImages: state.currentImages,
            links: state.links, touched: match.modern?.plan.touched, recentSeqs, trailChars });
          remember(layer);
        } catch (error) {
          if (!isInvalid(error)) throw error;
        }
        break;
      }
      case 'user/message': {
        pending = null;
        const source = data?.source;
        // Closing a historical gap can put an older layer at a newer log
        // position. An exact re-projection must not replay its writes over
        // newer values, consume registrations or change image selections.
        const original = ev.surfaceOp?.endSeq;
        if (source?.kind === FOCUS_SOURCE_KIND && visibleLayers.has(original)) {
          const prior = events[original]?.seq === original ? events[original] : events.find(e => e.seq === original);
          if (isDeepStrictEqual(source, prior?.data.source) && isDeepStrictEqual(data.content, prior.data.content)) {
            visibleLayers.set(ev.seq, visibleLayers.get(original));
            if (sources.has(original)) sources.set(ev.seq, sources.get(original));
            break;
          }
        }
        if (source?.kind === FOCUS_SOURCE_KIND && source.layer === 'memory') {
          try {
            const prior = batches.get(source.key);
            const batch = decodeMemorySource(source, state, events, ev.seq, prior);
            if (!batch) break;
            const carry = readView(source.carry, state);
            if (source.carry && !carry) break;
            if (!prior) {
              if (batch.images) legacySelection(catalog.selection(batch.images));
              remember(batch);
              for (const entry of batchEntries(batch)) {
                if (entry.pictures) state.links.set(entry.name, entry.pictures);
                else state.links.delete(entry.name);
              }
              const bound = new Set([...state.links.values()].flat().map(p => p.id));
              state.unboundImages = state.unboundImages.filter(id => !bound.has(id));
            }
            // A restored materialization may have its own deserialized copy of
            // a registration. Reuse the validated version used by later views.
            const entries = batchEntries(batch).map(entry => state.versions.get(entry.key));
            for (const entry of entries) {
              state.displayed.set(entry.name, entry);
              const prepared = state.prepared.get(entry.name);
              if (prepared && Number(prepared.key.split('.')[0].slice(1)) < Number(batch.key.slice(1))) state.prepared.delete(entry.name);
            }
            if (!state.prepared.size) { state.preparedIds.clear(); state.preparedSelection = false; }
            sources.set(ev.seq, batch);
            visibleLayers.set(ev.seq, { kind: 'memory', entries: [...(carry?.entries ?? []), ...entries], short: carry?.short ?? [] });
          } catch (error) {
            if (!(error instanceof FocusToolArgsError || error instanceof ImageReferenceError)) throw error;
          }
          break;
        }
        if (source?.kind === FOCUS_SOURCE_KIND && ['memory-view', 'recovery'].includes(source.layer)) {
          const view = readView(source.view, state);
          if (!view) break;
          if (source.layer === 'memory-view') {
            const from = [...sourceNumbers(ev)];
            if (ev.surfaceOp?.op !== 'replace' || !Array.isArray(from) || !from.length || !from.every(n => visibleLayers.has(n))) break;
          }
          visibleLayers.set(ev.seq, { kind: source.layer, ...view });
          break;
        }
        if (!checkpoints.size && source?.kind === FOCUS_SOURCE_KIND && source.layer === 'image-selection' && catalog.matchesUpdate(source.images, observed)) {
          legacySelection(source.images);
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
              legacySelection(batch.images);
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
              legacySelection(batch.images);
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
          legacySelection(observed);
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
  return { ...state, keys: new Set([...layersByKey.keys(), ...anchors.keys()]), visibleLayers, checkpoints, sources, currentTodos };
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
    isConcurrencySafe: args => args?.prepare === true,
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['summary', 'key'],
        properties: {
          summary: { type: 'string' }, key: { type: 'string' },
          imageIds: { type: 'array', items: { type: 'string' } },
          recentSeqs: { type: 'array', items: { type: 'integer' } },
          trailChars: { type: 'integer' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.summary }],
      presentationMeta: (_args, { imageIds, recentSeqs, trailChars }) => ({
        focusVersion: 71, ...(imageIds && { imageIds }), ...(recentSeqs && { recentSeqs }), ...(trailChars && { trailChars }),
      }),
    },
    async execute(args, exec) {
      const session = exec?.agent?.session;
      const events = readSessionEvents(session);
      const last = events.findLastIndex(e => e.type === 'assistant/message');
      const candidate = events[last];
      const focusId = candidate?.data?.message?.content?.find?.(b => b.type === 'tool-call' && b.name === FOCUS_TOOL_NAME)?.id;
      const latest = events.slice(last + 1).some(e => ['turn/end', 'step/end', 'user/message'].includes(e.type)
        || (e.type === 'tool/result' && e.data?.message?.toolCallId === focusId)) ? undefined : candidate;
      const content = latest?.data?.message?.content;
      const siblingCalls = Array.isArray(content) ? content.filter(b => b.type === 'tool-call') : [];
      const call = findCall(siblingCalls);
      if (siblingCalls.length > 1 && (!call || args?.prepare !== true)) {
        onDiagnostic({
          event: 'rejected-parallel',
          sessionId: session?.id ?? null,
          toolCallCount: siblingCalls.length,
          siblingTools: siblingCalls.map((call) => call?.name).filter(Boolean),
        });
        throw new FocusToolArgsError(
          `${FOCUS_TOOL_NAME} must be called alone unless registering changes once with prepare set to true`,
        );
      }
      exec?.signal?.throwIfAborted();
      const before = call ? latest.seq : session?.seq ?? Infinity;
      const history = collectFocusHistory(events, before, session);
      const layer = validateFocusEquateArgs(args, history, events, before, latest?.data?.turn);
      const { key } = layer;
      if (layer.prepare) {
        if (session && (!call || latest.data.interrupted)) throw new FocusToolArgsError('registration needs one active focus_equate call');
        return { key, summary: 'Registered for the next fold.' };
      }
      if (!layer.entries.length && !isImageUpdate(layer) && (!session?.surface || !preflight)) {
        throw new FocusToolArgsError('a fold needs a verifiable conversation and budget');
      }
      const runtime = services();
      const plan = planAttention(history, layer, args);
      const ids = availableSelection(plan, session, events, history.selectionSeq);
      const projection = { ids, links: plan.links, touched: plan.touched };
      let recentSeqs;
      try {
        await verifySelection(ids, history.catalog, runtime.attachments, exec?.signal, { session, llm: runtime.llm });
        if (session?.surface) recentSeqs = preflight?.(session, layer, history, runtime, projection);
        exec?.signal?.throwIfAborted();
      } catch (error) {
        exec?.signal?.throwIfAborted();
        throw new FocusToolArgsError(error.message);
      }
      return {
        key,
        summary: isImageUpdate(layer) ? 'Updated image selection.' : `Updated ${batchEntries(layer).length} working memory entries.`,
        ...((ids.length || layer.images) && { imageIds: ids }),
        ...(recentSeqs && { recentSeqs }),
        ...(projection.trailChars && { trailChars: projection.trailChars }),
      };
    },
  };
}
