import { isDeepStrictEqual } from 'node:util';
import { experience, FocusToolArgsError, resolveSpeech, rewoundSeqs, speech } from './sources.mjs';
import { nonblank, selection } from './threads.mjs';
import { resolvePictures, validatePictures } from './pictures.mjs';

export const memoryDescription = `Register memories with prepare set to true, without folding
or changing visible images. You may do this once alongside
independent tools. Refer only to earlier, completed events.

Otherwise call alone. A fold replaces the conversation since
the last fold and includes registered updates automatically.
Omit all arguments to fold with unapplied registrations alone.
An image-only update leaves the conversation intact.

Before folding, review the entire span being replaced.
Account for distinct experiences and changes in
understanding, including those outside your current focus.

Name independently changing memories separately. Reuse a
name to update its contents or change how it is retained.
Unmentioned memories persist.

Preserve what happened, why it mattered, and how it should
affect future responses. Distinguish established facts and
decisions from proposals, attempts, and interpretations.
Preserve uncertainty, scope, and conditions.

Use original references when they preserve an experience
better than a retelling. Keep the effects of an experience
even when its details no longer need to remain visible.
When uncertain whether something will matter later,
leave a recognizable way to recall it.

A text value records an account. A reference list selects
original messages by event number or inclusive range and
links their images for recall. True moves an existing memory
without rewriting it. Null retires it and its image links.

Under images, map memory names to keep or remember maps
of purpose to image ID. True moves an existing link, null
removes it. True in place of a purpose map moves all links
of that memory. Text and image visibility are independent.`;

// DSH's raw schema permits only a boolean additionalProperties. Validate each
// dynamic value below, including references that depend on this session's log.
export const memoryParameters = {
  type: 'object', additionalProperties: false, properties: {
    keep: { type: 'object', properties: {}, additionalProperties: true,
      description: 'Named memories to keep directly available as text or\nexpanded original messages.' },
    remember: { type: 'object', properties: {}, additionalProperties: true,
      description: 'Named memories to retain as recognizable entries for\nlater recall.' },
    images: { oneOf: [{ type: 'object', properties: {}, additionalProperties: true },
      { type: 'array', uniqueItems: true, items: { type: 'string' } }],
      description: 'Image links by memory and purpose, using source positions, attachment IDs or unique SHA-256 prefixes of at least eight digits. A list replaces the entire visible selection; an empty list hides all images.' },
    prepare: { type: 'boolean', description: 'Register changes now for the next fold without changing the current view.' },
  },
};

const eventNumber = n => Number.isSafeInteger(n) && n >= 0;
const object = value => value && typeof value === 'object' && !Array.isArray(value);

// Validate every endpoint before merging. Iterate actual events, not a
// possibly sparse or arbitrarily large interval of integers.
export function expandReferences(refs, events, before = Infinity) {
  if (!Array.isArray(refs) || !refs.length) throw new FocusToolArgsError('expected a nonempty reference list');
  const ranges = refs.map(ref => {
    if (eventNumber(ref)) return [ref, ref];
    if (Array.isArray(ref) && ref.length === 2 && ref.every(eventNumber) && ref[0] <= ref[1]) return ref;
    throw new FocusToolArgsError('each reference must be a non-negative event number or an ordered pair of event numbers');
  }).sort(([a], [b]) => a - b);
  const removed = rewoundSeqs(events, before);
  const endpoints = [...new Set(ranges.flat())];
  const withdrawn = endpoints.find(n => removed.has(n));
  if (withdrawn !== undefined) throw new FocusToolArgsError(`#${withdrawn} was withdrawn by a rewind`);
  resolveSpeech(events, endpoints, before);
  if (ranges.every(([a, b]) => a === b)) return [...new Set(ranges.map(([a]) => a))];
  const seq = [];
  let index = 0, end = -1;
  for (const ev of events) {
    if (ev.seq >= before) break;
    while (index < ranges.length && ranges[index][0] <= ev.seq) end = Math.max(end, ranges[index++][1]);
    if (ev.seq <= end && !removed.has(ev.seq) && experience(ev)) seq.push(ev.seq);
  }
  return seq;
}

function checkName(name) {
  if (nonblank(name, 'memory name') !== name || /[\r\n\t]/u.test(name)) throw new FocusToolArgsError('use a single-line name without surrounding spaces');
}

export function validateFocusEquateArgs(args, history = {}, events = [], before = Infinity, turn = 0, legacy = false) {
  if (!object(args) || Object.keys(args).some(k => !Object.hasOwn(memoryParameters.properties, k))) {
    throw new FocusToolArgsError('expected only keep, remember, images and prepare');
  }
  if (Object.hasOwn(args, 'prepare') && (legacy || typeof args.prepare !== 'boolean')) throw new FocusToolArgsError('prepare must be a boolean');
  const key = `m${history.nextBatch ?? 1}`, entries = [], names = new Set();
  for (const mode of ['keep', 'remember']) {
    if (!Object.hasOwn(args, mode)) continue;
    if (!object(args[mode])) throw new FocusToolArgsError(`${mode} must map names to memories`);
    for (const [name, value] of Object.entries(args[mode])) {
      checkName(name);
      if (names.has(name)) throw new FocusToolArgsError(`duplicate memory ${JSON.stringify(name)}`);
      names.add(name);
      const entry = { name, key: `${key}.${entries.length + 1}`, mode, turn };
      if (value === true || value === null) {
        const prior = history.current?.get(name);
        if (!prior) throw new FocusToolArgsError(`unknown memory ${JSON.stringify(name)}`);
        if (value === null) entry.mode = 'retired';
        else if (prior.seq) entry.seq = prior.seq;
        else if (prior.text) entry.text = prior.text;
      } else if (typeof value === 'string') {
        nonblank(value, name);
        entry.text = value;
      } else {
        const seq = expandReferences(value, events, before);
        const text = seq.filter(n => speech(events[n]?.seq === n ? events[n] : events.find(e => e.seq === n)));
        if (legacy && !value.flat().every(n => text.includes(n))) throw new FocusToolArgsError('expected earlier speech');
        if (text.length) entry.seq = text;
      }
      entries.push(entry);
    }
  }
  if (legacy) {
    const images = selection(args);
    if (!entries.length && !images.images) throw new FocusToolArgsError('provide a memory update or an image selection');
    return { key, entries, ...images };
  }
  const imageOnly = !entries.length && Object.hasOwn(args, 'images');
  if (!entries.length && !imageOnly && (args.prepare || Object.keys(args).some(k => k !== 'prepare')
    || !(history.prepared?.size || history.preparedSelection))) {
    throw new FocusToolArgsError('provide changes or fold with unapplied registrations');
  }
  const state = history.desiredImages ? { ...history, currentImages: history.desiredImages } : history;
  const result = resolvePictures({ args, entries, events, before, key, turn, history: state });
  const layer = { key, ...result };
  if (args.prepare) layer.prepare = true;
  else if (imageOnly) layer.imageOnly = true;
  else {
    // Materialize unchanged registrations without creating duplicate versions.
    const changed = new Set(result.entries.map(e => e.name));
    const applied = [...(history.prepared?.values() ?? [])].filter(e => !changed.has(e.name));
    if (applied.length) layer.applied = applied;
    if (history.preparedSelection && !layer.images) layer.images = history.desiredImages;
    if (!applied.length && !result.entries.length) layer.fold = true;
  }
  return layer;
}

export const batchEntries = layer => layer.applied ? [...layer.applied, ...layer.entries] : layer.entries;
export const isImageUpdate = layer => layer.imageOnly === true || (layer.entries?.length === 0 && !layer.applied && !layer.fold);

// On detached replay use the verified materialized values, never displayed text.
// Materialization expands true once, so it can survive a missing older receipt.
export function decodeMemorySource(source, state, events, before, known) {
  const { kind, layer, createdAt, carry, ...batch } = source;
  if (known) return !known.prepare && !isImageUpdate(known) && isDeepStrictEqual(known, batch) ? known : null;
  if (!/^m[1-9][0-9]*$/u.test(batch.key) || !Array.isArray(batch.entries)
    || (batch.applied !== undefined && (!Array.isArray(batch.applied) || !batch.applied.length))
    || (!batch.entries.length && !batch.applied && !(batch.fold === true && batch.images))) return null;
  const nextBatch = Number(batch.key.slice(1));
  if (!Number.isSafeInteger(nextBatch) || nextBatch < state.nextBatch) return null;
  const names = new Set();
  const keys = new Set();
  for (const [i, entry] of batchEntries(batch).entries()) {
    if (!object(entry) || names.has(entry.name) || !eventNumber(entry.turn) || !['keep', 'remember', 'retired'].includes(entry.mode)) return null;
    checkName(entry.name);
    names.add(entry.name);
    const index = i - (batch.applied?.length ?? 0);
    if (index < 0) {
      const match = /^m([1-9][0-9]*)\.[1-9][0-9]*$/u.exec(entry.key);
      if (!match || Number(match[1]) >= nextBatch || keys.has(entry.key)) return null;
      if (state.versions.has(entry.key) && !isDeepStrictEqual(entry, state.prepared.get(entry.name))) return null;
    } else if (entry.key !== `${batch.key}.${index + 1}` || entry.turn !== batch.entries[0].turn) return null;
    keys.add(entry.key);
    if (Object.keys(entry).some(k => !['name', 'mode', 'key', 'turn', 'text', 'seq', 'pictures'].includes(k))) return null;
    if (entry.mode === 'retired') {
      if (entry.text !== undefined || entry.seq !== undefined || entry.pictures !== undefined) return null;
    } else {
      if (entry.text !== undefined) nonblank(entry.text, 'memory');
      if (entry.seq !== undefined && (entry.text !== undefined || !isDeepStrictEqual(entry.seq, expandReferences(entry.seq, events, before)))) return null;
      if (entry.pictures !== undefined) validatePictures(entry.pictures, state.catalog, before);
      if (!entry.text && !entry.seq && !entry.pictures) return null;
    }
  }
  if (Object.hasOwn(batch, 'images')) selection({ images: batch.images });
  return Object.keys(batch).every(k => ['entries', 'applied', 'key', 'images', 'fold'].includes(k)) ? batch : null;
}

export function recordMemory(state, entry) {
  state.memories.push(entry);
  state.versions.set(entry.key, entry);
  state.current.delete(entry.name);
  if (entry.mode !== 'retired') state.current.set(entry.name, entry);
}
