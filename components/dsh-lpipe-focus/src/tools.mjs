import { isDeepStrictEqual } from 'node:util';
import { FOCUS_SOURCE_KIND, MAX_RECENT_DIALOGUE_CHARS } from './render.mjs';
import { isImageId, ImageCatalog, ImageReferenceError, verifySelection } from './images.mjs';
import { checkSeqs, FocusToolArgsError, resolveSpeech, seqSchema } from './sources.mjs';

export const FOCUS_TOOL_NAME = 'focus_equate';

export const MAX_KEY_LENGTH = 120;

const TEXT_FORBIDDEN_CONTROLS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/u;

export { FocusToolArgsError };

export function readSessionEvents(session) {
  if (!session) return [];
  if (typeof session.snapshotEvents === 'function') {
    const events = session.snapshotEvents();
    return Array.isArray(events) ? events : [];
  }
  return Array.isArray(session.events) ? session.events : [];
}

const KEY_PATTERN = '^[a-z0-9]+(?:-[a-z0-9]+)*$';
const KEBAB_KEY = new RegExp(KEY_PATTERN, 'u');
const CONTENT_FIELDS = ['definitions', 'experience', 'conclusions', 'guidance'];
const DETAIL_FIELDS = [...CONTENT_FIELDS, 'work_done', 'todos', 'next'];
const LAYER_FIELDS = new Set(['key', 'supersedes', ...DETAIL_FIELDS]);
const DETAIL_ENTRY_FIELDS = new Set(['content', 'known', 'unknown']);

function checkKey(key, field) {
  if (typeof key !== 'string' || key.length > MAX_KEY_LENGTH || !KEBAB_KEY.test(key)) {
    throw new FocusToolArgsError(`${field} must be a lowercase kebab-case key of 1..${MAX_KEY_LENGTH} characters`);
  }
}

function checkText(text, field) {
  if (typeof text !== 'string' || TEXT_FORBIDDEN_CONTROLS.test(text)) {
    throw new FocusToolArgsError(`${field} must be text without forbidden control characters`);
  }
  return text.trim();
}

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

function nonblank(value, field) {
  const text = checkText(value, field);
  if (!text) throw new FocusToolArgsError(`${field} must be nonblank`);
  return text;
}

function groups(value, key, knownKeys) {
  if (!Array.isArray(value)) throw new FocusToolArgsError('verbatim must be an array');
  return Array.from(value, (group, i) => {
    if (!group || typeof group !== 'object' || Object.keys(group).some(k => !['note', 'seq'].includes(k))) {
      throw new FocusToolArgsError(`verbatim[${i}] requires note and seq`);
    }
    const note = nonblank(group.note, `verbatim[${i}].note`);
    const seq = checkSeqs(group.seq);
    if (knownKeys?.has(`${key}-v${i + 1}`)) throw new FocusToolArgsError('anchor conflicts with a historical key');
    return { note, seq };
  });
}

export function validateFocusEquateArgs(args, knownKeys = new Set(), { requireOutstanding = true, anchors } = {}) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new FocusToolArgsError('arguments must be an object');
  for (const field of Object.keys(args)) {
    if (!['context', 'images', 'outstanding', 'supersedes', 'verbatim'].includes(field)) throw new FocusToolArgsError(`unexpected property "${field}"`);
  }
  if (requireOutstanding && !Object.hasOwn(args, 'outstanding')) {
    throw new FocusToolArgsError('outstanding is required as a complete snapshot; pass [] when none remain');
  }
  // Successful layers, including retired ones, reserve their IDs across restarts.
  const reserved = new Set([...(knownKeys?.keys?.() ?? knownKeys ?? []), ...(anchors?.keys?.() ?? [])]);
  let index = [...reserved].filter(key => typeof key === 'string' && !/-v[1-9][0-9]*$/u.test(key)).length + 1;
  while (reserved.has(`f${index}`)) index++;
  const key = `f${index}`;
  const layer = { key, context: nonblank(args.context, 'context'), supersedes: references(args.supersedes === undefined ? [] : args.supersedes, knownKeys, key, anchors) };
  if (args.verbatim !== undefined) layer.verbatim = groups(args.verbatim, key, reserved);
  if (Object.hasOwn(args, 'images')) {
    if (!Array.isArray(args.images) || !args.images.every(isImageId)) {
      throw new FocusToolArgsError('images must be an array of image IDs');
    }
    if (new Set(args.images).size !== args.images.length) throw new FocusToolArgsError('duplicate image ID');
    layer.images = [...args.images];
  }
  if (Object.hasOwn(args, 'outstanding')) {
    if (!Array.isArray(args.outstanding)) throw new FocusToolArgsError('outstanding must be an array');
    layer.todos = Array.from(args.outstanding, (text, i) => ({ content: nonblank(text, `outstanding[${i}]`) }));
  }
  return layer;
}

// Decode the old contract only on replay. Its action hints never reach the surface.
function decodeLayer(args, knownKeys, currentTodos = [], anchors) {
  if (args && Object.hasOwn(args, 'context')) return validateFocusEquateArgs(args, knownKeys, { requireOutstanding: false, anchors });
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
  const { kind, layer, createdAt, ...args } = source;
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

// The durable log, not the current surface, reserves a key. A successful receipt
// can precede its folded layer on restore. Never derive identity from message text.
export function collectFocusHistory(events, beforeSeq = Infinity, session) {
  const layersByKey = new Map();
  const anchors = new Map(), retired = new Set();
  const visibleLayers = new Map();
  function remember(layer) {
    layersByKey.set(layer.key, layer);
    layer.verbatim?.forEach((group, i) => anchors.set(`${layer.key}-v${i + 1}`, { key: `${layer.key}-v${i + 1}`, ...group }));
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
          const layer = decodeLayer(args, layersByKey, currentTodos, anchors);
          if (match.traced && match.raw != null && match.trace !== match.raw
            && !isDeepStrictEqual(layer, decodeLayer(decode(match.trace), layersByKey, currentTodos, anchors))) break;
          for (const group of layer.verbatim ?? []) resolveSpeech(events, group.seq, match.seq);
          // Resolve legacy receipts at their original log position, before later collisions.
          if (layer.images) layer.images = catalog.selection(layer.images);
          const recentDialogue = data.meta?.recentDialogue;
          if (typeof recentDialogue === 'string' && recentDialogue.length > 0
            && recentDialogue.length <= MAX_RECENT_DIALOGUE_CHARS) layer.recentDialogue = recentDialogue;
          if (data.meta?.imageIds !== undefined && !isDeepStrictEqual(data.meta.imageIds, layer.images)) break;
          currentImages = layer.images ?? currentImages;
          currentTodos = Object.hasOwn(layer, 'todos') ? layer.todos : currentTodos;
          checkpoints.set(match.seq, { layer, args, currentTodos, currentImages });
          remember(layer);
        } catch (error) {
          if (!(error instanceof FocusToolArgsError || error instanceof SyntaxError || error instanceof ImageReferenceError)) throw error;
        }
        break;
      }
      case 'user/message': {
        pending = null;
        const source = data?.source;
        if (source?.kind === FOCUS_SOURCE_KIND && source.layer === 'anchors') {
          const rows = source.groups;
          try {
            if (!Array.isArray(rows) || !rows.length) break;
            const seen = new Set();
            const parsed = rows.map((group, index) => {
              if (!group || typeof group.key !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*-v[1-9][0-9]*$/u.test(group.key)) throw new FocusToolArgsError('invalid anchor key');
              if (seen.has(group.key)) throw new FocusToolArgsError('duplicate anchor key');
              seen.add(group.key);
              return { key: group.key, note: nonblank(group.note, `groups[${index}].note`), seq: checkSeqs(group.seq) };
            });
            for (const group of parsed) resolveSpeech(events, group.seq, ev.seq);
            if (parsed.some(group => anchors.has(group.key) && !isDeepStrictEqual(anchors.get(group.key), group))) break;
            for (const group of parsed) anchors.set(group.key, group);
            visibleLayers.set(ev.seq, { kind: 'anchors', groups: parsed });
            break;
          } catch (error) {
            if (error instanceof FocusToolArgsError) break;
            throw error;
          }
        }
        // A seed may contain only materialized messages. Structured entries are authoritative.
        if (!checkpoints.size && source?.kind === FOCUS_SOURCE_KIND && source.layer === 'references'
          && observed.length && catalog.matchesSeed(source.images, observed)) {
          currentImages = observed;
          currentTodos = normalizeSeedTodos(source) ?? currentTodos;
        }
        if (!checkpoints.size && source?.kind === FOCUS_SOURCE_KIND && ['todos', 'outstanding'].includes(source.layer)) {
          currentTodos = normalizeSeedTodos(source) ?? currentTodos;
        }
        const layer = readFocusLayerSource(source);
        if (!layer || anchors.has(layer.key) || layer.supersedes.some(key => !layersByKey.has(key) && !anchors.has(key))) break;
        const prior = layersByKey.get(layer.key);
        if (prior) {
          const { todos, images, next, ...materialized } = prior;
          // Historical 5.0.0 folds could retire a prior excerpt without changing the account.
          if (!layer.recentDialogue) delete materialized.recentDialogue;
          if (!isDeepStrictEqual(materialized, layer)) break;
        }
        if (!prior && layer.verbatim) {
          try {
            for (const group of groups(layer.verbatim, layer.key, layersByKey)) resolveSpeech(events, group.seq, ev.seq);
          } catch (error) {
            if (error instanceof FocusToolArgsError) break;
            throw error;
          }
        }
        remember(layer);
        visibleLayers.set(ev.seq, { kind: 'equivalence', layer });
        for (const key of layer.supersedes) retired.add(key);
        sources.set(ev.seq, layer);
        break;
      }
      case 'system/message': case 'developer/message': case 'step/start': case 'step/end': case 'turn/start': case 'turn/end':
        pending = null;
        break;
    }
  }
  return { keys: new Set([...layersByKey.keys(), ...anchors.keys()]), anchors, retired, visibleLayers, checkpoints, sources, currentTodos, currentImages, catalog };
}

export function createFocusEquateTool({ onDiagnostic = () => {}, services = () => ({}), preflight } = {}) {
  return {
    name: FOCUS_TOOL_NAME,
    description: [
      'Replace the conversation since the last fold with a self-contained account and selected images. Call alone after other tool calls return.',
      'Preserve what was learned, established, and experienced across topics, including what still matters after work ends or attention shifts. Distinguish requests, proposals, decisions, attempts, and verified results.',
      'Use `verbatim` to keep exact wording available. Group source seqs by the reason they matter.',
      'Earlier layers remain unless superseded.',
    ].join('\n\n'),
    parameters: {
      type: 'object', additionalProperties: false, required: ['outstanding', 'context'],
      properties: {
        outstanding: { type: 'array', items: { type: 'string', pattern: '\\S' },
          description: 'The complete current list of unfulfilled user requests and commitments, including paused or conditional ones. Pass [] if none remain.' },
        context: { type: 'string', pattern: '\\S',
          description: 'The context needed to retain the meaning and effects of the replaced history, including reasoning, constraints, outcomes, and their scope.' },
        verbatim: { type: 'array', description: 'Groups of source event seqs with one brief note explaining why their exact wording matters. Omit when adding no passages.',
          items: { type: 'object', additionalProperties: false, required: ['note', 'seq'], properties: {
            note: { type: 'string', pattern: '\\S', description: 'Briefly identify this group for later recall.' },
            seq: seqSchema,
          } } },
        images: { type: 'array', uniqueItems: true, items: { type: 'string' },
          description: 'Images to keep visible by attachment ID or unique SHA-256 prefix (8+ hex digits). Omit to retain the selection; pass [] to clear it.' },
        supersedes: { type: 'array',
          items: { type: 'string', pattern: KEY_PATTERN, maxLength: MAX_KEY_LENGTH },
          description: 'IDs of earlier equivalence layers or source anchor groups fully replaced by this account.' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['summary', 'key'],
        properties: {
          summary: { type: 'string' }, key: { type: 'string' },
          imageIds: { type: 'array', items: { type: 'string' } },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.summary }],
      presentationMeta: (_args, value) => value.imageIds ? { imageIds: value.imageIds } : {},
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
      const layer = validateFocusEquateArgs(args, history.keys, { anchors: history.anchors });
      const before = siblingCalls[0]?.name === FOCUS_TOOL_NAME ? latest.seq : session?.seq;
      for (const group of layer.verbatim ?? []) resolveSpeech(events, group.seq, before);
      const runtime = services();
      try {
        if (layer.images) layer.images = history.catalog.selection(layer.images);
        const ids = layer.images ?? history.currentImages;
        await verifySelection(ids, history.catalog, runtime.attachments, exec?.signal);
        if (session?.surface) preflight?.(session, layer, history, runtime);
      } catch (error) {
        exec?.signal?.throwIfAborted();
        throw new FocusToolArgsError(error.message);
      }
      const { key } = layer;
      return {
        key,
        summary: `Recorded equivalence layer [${key}].`,
        ...(layer.images && { imageIds: layer.images }),
      };
    },
  };
}
