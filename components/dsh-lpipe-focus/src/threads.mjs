import { FocusToolArgsError, checkSeqs, seqSchema } from './sources.mjs';
import { isImageId } from './images.mjs';

export const MAX_KEY_LENGTH = 120;
const KEY_PATTERN = '^[a-z0-9]+(?:-[a-z0-9]+)*$';
const KEBAB_KEY = new RegExp(KEY_PATTERN, 'u');
const TEXT_FORBIDDEN_CONTROLS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/u;
export const ANCHOR_KEY = /^(?:[a-z0-9]+(?:-[a-z0-9]+)*)(?:-v[1-9][0-9]*|:[1-9][0-9]*:[1-9][0-9]*)$/u;

export const threadParameters = {
  type: 'object', additionalProperties: false, required: ['threads'],
  properties: {
    threads: {
      type: 'array', minItems: 1,
      description: 'New equivalence layers or pending updates, one entry per thread.',
      items: { type: 'object', additionalProperties: false, required: ['id'], properties: {
        id: { type: 'string', pattern: KEY_PATTERN, maxLength: MAX_KEY_LENGTH,
          description: 'Descriptive thread ID using lowercase letters, digits, and single hyphens. Reuse it to continue a thread.' },
        context: { type: 'string', pattern: '\\S',
          description: 'The meaning and effects of this part of the thread, including reasoning, constraints, outcomes, and their scope.' },
        pending: { type: ['string', 'null'], pattern: '\\S',
          description: 'All unresolved requests, commitments, and follow-up in this thread, including paused or conditional ones. Use null to clear. Required when continuing a thread with pending items.' },
        verbatim: { type: 'array', description: 'Groups of original messages whose exact wording must remain available.',
          items: { type: 'object', additionalProperties: false, required: ['note', 'seq'], properties: {
            note: { type: 'string', pattern: '\\S', description: 'Why these messages matter together.' },
            seq: seqSchema,
          } } },
        supersedes: { type: 'array', uniqueItems: true, items: { type: 'string' },
          description: 'Earlier layer or source anchor IDs fully replaced by this entry, alone or together with other entries in this call. May span threads.' },
      } },
    },
    images: { type: 'array', uniqueItems: true, items: { type: 'string' },
      description: 'Images to keep visible by attachment ID or unique SHA-256 prefix (8+ hex digits). Omit to retain the selection; pass [] to clear it.' },
  },
};

export function checkKey(key, field) {
  if (typeof key !== 'string' || key.length > MAX_KEY_LENGTH || !KEBAB_KEY.test(key)) {
    throw new FocusToolArgsError(`${field} must be a lowercase kebab-case key of 1..${MAX_KEY_LENGTH} characters`);
  }
}

export function checkText(text, field) {
  if (typeof text !== 'string' || TEXT_FORBIDDEN_CONTROLS.test(text)) {
    throw new FocusToolArgsError(`${field} must be text without forbidden control characters`);
  }
  return text.trim();
}

export function nonblank(value, field) {
  const text = checkText(value, field);
  if (!text) throw new FocusToolArgsError(`${field} must be nonblank`);
  return text;
}

export function groups(value, key, knownKeys) {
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

export function selection(args) {
  if (!Object.hasOwn(args, 'images')) return {};
  if (!Array.isArray(args.images) || !args.images.every(isImageId)) throw new FocusToolArgsError('images must be an array of image IDs');
  if (new Set(args.images).size !== args.images.length) throw new FocusToolArgsError('duplicate image ID');
  return { images: [...args.images] };
}

function checkFields(object, properties, field) {
  if (!object || typeof object !== 'object' || Array.isArray(object)) throw new FocusToolArgsError(`${field} must be an object`);
  for (const name of Object.keys(object)) {
    if (!Object.hasOwn(properties, name)) throw new FocusToolArgsError(`unexpected property "${field}.${name}"`);
  }
}

export function updatePending(map, threads) {
  for (const { id, pending } of threads) {
    if (pending === null) map.delete(id);
    else if (pending !== undefined) map.set(id, pending);
  }
}

// All entries are checked against the same pre-call state, so a split may name
// the same old layer twice but never rely on its sibling's newly minted key.
export function validateFocusEquateArgs(args, history = {}) {
  const { nextBatch = 1, layersByKey = new Map(), currentPending = new Map(), anchors = new Map(), retired = new Set() } = history;
  const { properties } = threadParameters;
  checkFields(args, properties, 'arguments');
  if (!Array.isArray(args.threads) || !args.threads.length) throw new FocusToolArgsError('threads must be a nonempty array');
  const ids = new Set(), replaced = new Set(), pending = new Map(currentPending);
  const threads = Array.from(args.threads, (row, i) => {
    checkFields(row, properties.threads.items.properties, `threads[${i}]`);
    const { id } = row;
    checkKey(id, `threads[${i}].id`);
    if (ids.has(id)) throw new FocusToolArgsError(`duplicate thread "${id}"`);
    ids.add(id);
    const key = `${id}:${nextBatch}`;
    const entry = { id, key, supersedes: [] };
    if (Object.hasOwn(row, 'pending')) entry.pending = row.pending === null ? null : nonblank(row.pending, `${id}.pending`);
    else if (pending.has(id)) throw new FocusToolArgsError(`confirm ${id}.pending or use null to clear`);
    if (!Object.hasOwn(row, 'context')) {
      if (!Object.hasOwn(entry, 'pending') || Object.hasOwn(row, 'verbatim') || Object.hasOwn(row, 'supersedes')
        || (!pending.has(id) && ![...layersByKey.values()].some(layer => layer.id === id))) {
        throw new FocusToolArgsError(`${id}.context is required except for pending-only updates to existing threads`);
      }
      return entry;
    }
    entry.context = nonblank(row.context, `${id}.context`);
    if (Object.hasOwn(row, 'verbatim')) entry.verbatim = groups(row.verbatim);
    if (Object.hasOwn(row, 'supersedes')) {
      if (!Array.isArray(row.supersedes)) throw new FocusToolArgsError(`${id}.supersedes must be an array`);
      const refs = new Set();
      for (const ref of row.supersedes) {
        if (typeof ref !== 'string' || (!layersByKey.has(ref) && !anchors.has(ref))) throw new FocusToolArgsError(`unknown earlier layer or anchor "${ref}"`);
        if (refs.has(ref)) throw new FocusToolArgsError(`duplicate supersedes key "${ref}"`);
        refs.add(ref);
        replaced.add(ref);
      }
      entry.supersedes = [...refs];
    }
    return entry;
  });
  // Only threads actually losing their last body need an explicit disposition.
  const losing = new Set();
  for (const key of replaced) {
    const id = layersByKey.get(key)?.id;
    if (!retired.has(key) && pending.has(id) && !ids.has(id)) losing.add(id);
  }
  if (losing.size) {
    for (const [key, layer] of layersByKey) if (!retired.has(key) && !replaced.has(key)) losing.delete(layer.id);
    if (losing.size) throw new FocusToolArgsError(`update pending for replaced threads: ${[...losing].join(', ')}`);
  }
  updatePending(pending, threads);
  const todos = [...pending].map(([id, text]) => ({ content: `${id}: ${text}` }));
  return { key: `f${nextBatch}`, threads, todos, ...selection(args) };
}
