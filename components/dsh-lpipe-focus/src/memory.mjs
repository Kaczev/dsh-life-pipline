import { isDeepStrictEqual } from 'node:util';
import { FocusToolArgsError, resolveSpeech, rewoundSeqs, speech } from './sources.mjs';
import { nonblank, selection } from './threads.mjs';

export const memoryDescription = `Replace the conversation since the previous fold with
updates to working memory. Call alone after other tools
return.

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

A text value records an account. A reference list selects
original messages by event number or inclusive range.
True moves an existing memory without rewriting it.
Null removes it from working memory.

An image-only update leaves the conversation intact.`;

// DSH's raw schema permits only a boolean additionalProperties. Validate each
// dynamic value below, including references that depend on this session's log.
export const memoryParameters = {
  type: 'object', additionalProperties: false, properties: {
    keep: { type: 'object', properties: {}, additionalProperties: true,
      description: 'Named memories to keep directly available as text or\nexpanded original messages.' },
    remember: { type: 'object', properties: {}, additionalProperties: true,
      description: 'Named memories to retain as recognizable entries for\nlater recall.' },
    images: { type: 'array', uniqueItems: true, items: { type: 'string' },
      description: 'Images to keep visible by attachment ID or unique SHA-256\nprefix of at least eight hexadecimal digits. Omit to retain\nthe selection. An empty list clears it.' },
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
    if (ev.seq <= end && !removed.has(ev.seq) && speech(ev)) seq.push(ev.seq);
  }
  return seq;
}

export function validateFocusEquateArgs(args, history = {}, events = [], before = Infinity, turn = 0) {
  if (!object(args) || Object.keys(args).some(k => !Object.hasOwn(memoryParameters.properties, k))) {
    throw new FocusToolArgsError('expected only keep, remember and images');
  }
  const key = `m${history.nextBatch ?? 1}`, entries = [], names = new Set();
  for (const mode of ['keep', 'remember']) {
    if (!Object.hasOwn(args, mode)) continue;
    if (!object(args[mode])) throw new FocusToolArgsError(`${mode} must map names to memories`);
    for (const [name, value] of Object.entries(args[mode])) {
      if (nonblank(name, 'memory name') !== name || /[\r\n\t]/u.test(name)) throw new FocusToolArgsError('use a single-line name without surrounding spaces');
      if (names.has(name)) throw new FocusToolArgsError(`duplicate memory ${JSON.stringify(name)}`);
      names.add(name);
      const entry = { name, key: `${key}.${entries.length + 1}`, mode, turn };
      if (value === true || value === null) {
        const prior = history.current?.get(name);
        if (!prior) throw new FocusToolArgsError(`unknown memory ${JSON.stringify(name)}`);
        if (value === null) entry.mode = 'retired';
        else if (prior.seq) entry.seq = prior.seq;
        else entry.text = prior.text;
      } else if (typeof value === 'string') {
        nonblank(value, name);
        entry.text = value;
      } else entry.seq = expandReferences(value, events, before);
      entries.push(entry);
    }
  }
  const images = selection(args);
  if (!entries.length && !images.images) throw new FocusToolArgsError('provide a memory update or an image selection');
  return { key, entries, ...images };
}

// On detached replay use the verified materialized values, never displayed text.
// Materialization expands true once, so it can survive a missing older receipt.
export function decodeMemorySource(source, state, events, before, known) {
  const { kind, layer, createdAt, carry, ...batch } = source;
  if (known) return isDeepStrictEqual(known, batch) ? known : null;
  if (!/^m[1-9][0-9]*$/u.test(batch.key) || !Array.isArray(batch.entries) || !batch.entries.length) return null;
  const nextBatch = Number(batch.key.slice(1));
  if (!Number.isSafeInteger(nextBatch) || nextBatch < state.nextBatch) return null;
  const turn = batch.entries[0]?.turn;
  if (!eventNumber(turn)) return null;
  const names = new Set();
  for (const [i, entry] of batch.entries.entries()) {
    if (!object(entry) || names.has(entry.name) || !['keep', 'remember', 'retired'].includes(entry.mode)) return null;
    names.add(entry.name);
    const args = { [entry.mode === 'retired' ? 'keep' : entry.mode]: { [entry.name]: entry.mode === 'retired' ? null : entry.seq ?? entry.text } };
    const [expected] = validateFocusEquateArgs(args, { ...state, nextBatch }, events, before, turn).entries;
    if (!isDeepStrictEqual(entry, { ...expected, key: `${batch.key}.${i + 1}` })) return null;
  }
  if (Object.hasOwn(batch, 'images')) selection({ images: batch.images });
  return Object.keys(batch).every(k => ['entries', 'key', 'images'].includes(k)) ? batch : null;
}

export function recordMemory(state, entry) {
  state.memories.push(entry);
  state.versions.set(entry.key, entry);
  state.current.delete(entry.name);
  if (entry.mode !== 'retired') state.current.set(entry.name, entry);
}
