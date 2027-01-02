import { randomUUID } from 'node:crypto';
import { FOCUS_SOURCE_KIND, buildTodoMessage } from './render.mjs';
import { rewindTargets, sourceNumbers } from './sources.mjs';

const legacyId = /^I[1-9][0-9]*$/;
const digest = /^(?:sha256:)?([a-f0-9]{8,64})$/i;
const canonical = /^sha256:[a-f0-9]{64}$/;
const position = /^#(0|[1-9][0-9]*)\.([1-9][0-9]*)$/;
export function pictureSourceSeq(value) {
  const parts = typeof value === 'string' && position.exec(value);
  if (parts && Number.isSafeInteger(+parts[1]) && Number.isSafeInteger(+parts[2])) return +parts[1];
}
export const isImageId = id => typeof id === 'string' && (legacyId.test(id) || digest.test(id) || pictureSourceSeq(id) !== undefined);
const messageOf = ev => ev.type === 'user/message' ? ev.data : ev.type === 'tool/result' ? ev.data.message : undefined;

function pairedResult(ev, msg, call) {
  if (!call || msg.role !== 'tool' || msg.source?.kind !== 'tool' || !msg.toolCallId || msg.source.callId !== msg.toolCallId
    || ev.data.error || msg.isError || ev.data.interrupted || ev.data.turn !== call.data.turn || ev.data.step !== call.data.step
    || !Number.isSafeInteger(ev.data.turn) || !Number.isSafeInteger(ev.data.step) || !Number.isSafeInteger(call.seq)
    || call.seq >= ev.seq || typeof call.data.name !== 'string' || !call.data.name || ['focus_equate', 'focus_read'].includes(call.data.name)
    || Array.isArray(ev.data.meta?.focusRecallImages)) return false;
  if (ev.sourceEventSeqs && call.type === 'tool/call') {
    for (const seq of sourceNumbers(ev)) if (seq === call.seq) return true;
    return false;
  }
  return true;
}

// A text-only Imagen result has no image blocks. Require its original, owned
// receipt and ordered metadata together. Never look up arbitrary hashes on disk.
function textOnlyRefs(ev, msg, calls, session) {
  if (!session?.id || (ev.surfaceOp && ev.surfaceOp !== 'append')) return [];
  const { data } = ev;
  const source = msg.source;
  let record;
  if (ev.type === 'tool/result') {
    const call = calls.get(msg.toolCallId);
    if (call?.type !== 'tool/call' || !['imagen_generate', 'imagen_task'].includes(call.data.name) || !pairedResult(ev, msg, call)) return [];
    record = data.meta;
    if (record?.status !== 'completed' || record.frames) return [];
  } else {
    if (msg.role !== 'user' || source?.kind !== 'imagen-task' || source.form !== 'notice' || source.session_id !== session.id) return [];
    record = source;
  }
  if (!record.task_id || !Array.isArray(record.images) || (record.session_id && record.session_id !== session.id)) return [];
  let summary;
  try { summary = JSON.parse(msg.content[0]?.text); } catch { return []; }
  if (summary?.status !== 'completed' || summary.task_id !== record.task_id || summary.frames
    || (summary.session_id && summary.session_id !== session.id) || !Array.isArray(summary.images)
    || summary.images.length !== record.images.length) return [];
  if (summary.images_are === 'first_frames' || record.animations) {
    const files = msg.content.filter(b => b?.type === 'file').map(b => b.attachment);
    if (!Array.isArray(record.animations) || record.animations.length !== record.images.length
      || !record.animations.every((item, i) => item?.file?.attachmentId && files[i]?.attachmentId === item.file.attachmentId
        && files[i].bytes === item.file.bytes && files[i].name === item.file.name)) return [];
  }
  return record.images.every((ref, i) => {
    const prefix = typeof summary.images[i] === 'string' && digest.exec(summary.images[i])?.[1];
    return prefix && /^sha256:[a-f0-9]{64}$/.test(ref?.attachmentId) && ref.attachmentId.startsWith(`sha256:${prefix.toLowerCase()}`)
      && /^image\/(png|jpeg|webp|gif)$/.test(ref.mediaType) && [ref.width, ref.height, ref.bytes].every(n => Number.isSafeInteger(n) && n > 0);
  }) ? record.images : [];
}

// Only old Focus notices can bind labels to earlier image blocks. Never infer a
// number from the current message order or from a user's copy of a notice.
function readLegend(msg, messages) {
  const text = msg.content?.[0]?.text;
  const match = typeof text === 'string' && /^<system-reminder>Image IDs in message order: (.+)<\/system-reminder>$/.exec(text);
  if (!match || msg.source.form !== 'notice' || !Array.isArray(msg.source.messageIds)) return [];
  const groups = match[1].split(' | ');
  if (groups.length !== msg.source.messageIds.length) return [];
  return groups.flatMap((group, i) => {
    const ids = messages.get(msg.source.messageIds[i]);
    const labels = group.replaceAll(' (offloaded)', '').split(' ');
    return ids?.length === labels.length && labels.every(id => legacyId.test(id))
      ? labels.map((label, j) => [label, ids[j]]) : [];
  });
}

export class ImageReferenceError extends Error {}

export class ImageCatalog {
  byId = new Map();
  #messages = new Map();
  #legacy = new Map();
  #calls = new Map();
  #sources = new Map();
  #locations = new Map();
  #withdrawn = new Set();

  // A reference identifies one original occurrence, not a position in the
  // current image projection. Multiple occurrences can share the same bytes.
  sourcesAt(seq) { return this.#sources.get(seq) ?? []; }
  sourcesOf(id) { return [...(this.#locations.get(id) ?? [])]; }
  sourceOf(id) { return this.#locations.get(id)?.values().next().value; }

  // Keep the caller's interval boundaries: an intervening tool result is not
  // in the flattened list of speech, and two singleton references are not a range.
  *sourcesIn(refs, before = Infinity) {
    const ranges = refs.map(ref => Array.isArray(ref) ? ref : [ref, ref]).sort(([a], [b]) => a - b);
    let index = 0, last = -1;
    for (const [seq, rows] of this.#sources) {
      if (seq >= before) break;
      while (index < ranges.length && ranges[index][0] <= seq) last = Math.max(last, ranges[index++][1]);
      if (seq <= last) yield* rows;
    }
  }

  #record(seq, refs) {
    if (!Number.isSafeInteger(seq) || seq < 0 || this.#sources.has(seq)) return;
    const rows = [];
    for (const [i, ref] of refs.entries()) {
      const id = ref?.attachmentId;
      if (typeof id !== 'string' || !canonical.test(id)) continue;
      const source = `#${seq}.${i + 1}`;
      if (!this.#locations.has(id)) {
        this.#locations.set(id, new Set());
        this.byId.set(id, ref);
        this.#withdrawn.delete(id);
      }
      this.#locations.get(id).add(source);
      rows.push(Object.freeze({ source, id }));
    }
    if (rows.length) this.#sources.set(seq, Object.freeze(rows));
  }

  #withdraw(seq) {
    for (const { source, id } of this.sourcesAt(seq)) {
      const locations = this.#locations.get(id);
      locations.delete(source);
      if (!locations.size) {
        this.#locations.delete(id);
        this.byId.delete(id);
        this.#withdrawn.add(id);
      }
    }
    this.#sources.delete(seq);
  }

  #bind(label, id) {
    if (!this.#legacy.has(label)) this.#legacy.set(label, id);
    else if (this.#legacy.get(label) !== id) this.#legacy.set(label, null);
  }

  observe(ev, session) {
    if (ev.type === 'assistant/message') {
      // Some seeds retain the assistant block but not the tool/call trace.
      const msg = ev.data?.message;
      if (!ev.data?.interrupted && msg?.role === 'assistant' && msg.source?.kind === 'model' && Array.isArray(msg.content)) {
        for (const block of msg.content) if (block?.type === 'tool-call' && block.id) {
          this.#calls.set(block.id, { seq: ev.seq, type: ev.type, data: { turn: ev.data.turn, step: ev.data.step, name: block.name } });
        }
      }
      return [];
    }
    if (ev.type === 'tool/call') {
      if (ev.data?.callId) this.#calls.set(ev.data.callId, ev);
      return [];
    }
    if (ev.type === 'user/message' && ev.data?.source?.kind === 'dsh-rewind') {
      for (const seq of rewindTargets(ev)) this.#withdraw(seq);
      return [];
    }
    const msg = messageOf(ev);
    if (!Array.isArray(msg?.content)) return [];
    const refs = msg.content.filter(b => b?.type === 'image').map(b => b.attachment);
    const ids = refs.map(ref => ref?.attachmentId).filter(Boolean);
    const original = ev.surfaceOp === 'append' && (ev.type === 'user/message'
      ? msg.role === 'user' && msg.source?.kind === 'user' : pairedResult(ev, msg, this.#calls.get(msg.toolCallId)));
    if (original && ids.length) this.#record(ev.seq, refs);
    // Keep 7.0 attachment selection for already materialized or detached
    // blocks, but never make those a new source or revive a withdrawn ID.
    for (const ref of refs) {
      const id = ref?.attachmentId;
      if (typeof id === 'string' && id && !this.byId.has(id) && !this.#withdrawn.has(id)) this.byId.set(id, ref);
    }
    if (!ids.length && (ev.data.meta?.images || msg.source?.kind === 'imagen-task')) {
      const own = seq => Number.isSafeInteger(seq) && (session?.isOwnSeq?.(seq) ?? seq >= (session?.inheritedEventCount ?? 0));
      if (own(ev.seq) && (ev.type !== 'tool/result' || own(this.#calls.get(msg.toolCallId)?.seq))) {
        this.#record(ev.seq, textOnlyRefs(ev, msg, this.#calls, session));
      }
    }
    if (ev.type === 'tool/result') this.#calls.delete(msg.toolCallId);
    if (msg.id && ids.length && msg.source?.kind !== FOCUS_SOURCE_KIND) this.#messages.set(msg.id, ids);
    const source = msg?.source;
    if (ev.type === 'user/message' && source?.kind === FOCUS_SOURCE_KIND) {
      if (source.layer === 'image-ids') {
        for (const [label, id] of readLegend(msg, this.#messages)) this.#bind(label, id);
      } else if (source.layer === 'references' && Array.isArray(source.images) && source.images.length === ids.length
        && source.images.every(id => typeof id === 'string' && legacyId.test(id))) {
        source.images.forEach((label, i) => this.#bind(label, ids[i]));
      }
    }
    return ids;
  }

  resolve(value) {
    const seq = pictureSourceSeq(value);
    if (seq !== undefined) {
      const source = this.sourcesAt(seq).find(item => item.source === value);
      if (!source) throw new ImageReferenceError(`Unknown or withdrawn image ${value} in this session.`);
      return source.id;
    }
    const prefix = digest.exec(value)?.[1].toLowerCase();
    if (prefix) {
      const matches = [...this.byId.keys()].filter(id => /^sha256:[0-9a-f]{64}$/.test(id) && id.startsWith(`sha256:${prefix}`));
      if (matches.length === 1) return matches[0];
      if (matches.length > 1) {
        let size = prefix.length;
        let choices;
        do {
          size++;
          choices = matches.map(id => id.slice(7, 7 + size));
        } while (size < 64 && new Set(choices).size < matches.length);
        throw new ImageReferenceError(`Ambiguous image ${value}. Use one of: ${choices.join(', ')}.`);
      }
    } else if (this.byId.has(this.#legacy.get(value))) return this.#legacy.get(value);
    throw new ImageReferenceError(`Unknown image ${value} in this session.`);
  }

  selection(values) {
    const ids = values.map(value => this.resolve(value));
    if (new Set(ids).size !== ids.length) throw new ImageReferenceError('Duplicate image attachment.');
    return ids;
  }

  matchesSeed(values, ids) {
    return Array.isArray(values) && values.length === ids.length && values.every((value, i) =>
      value === ids[i] || this.#legacy.get(value) === ids[i]);
  }

  // An image-only receipt carries the entire choice, but only reattaches the
  // ordered subset that no longer had a visible occurrence in the conversation.
  matchesUpdate(values, observed) {
    if (!Array.isArray(values) || new Set(values).size !== values.length) return false;
    let next = 0;
    for (const id of values) {
      if (!this.byId.has(id) || !/^sha256:[a-f0-9]{64}$/.test(id)) return false;
      if (id === observed[next]) next++;
    }
    return next === observed.length;
  }
}

export function visibleImageIds(session, events = [], includeEvent = () => true) {
  const visible = new Set();
  const include = msg => {
    if (!Array.isArray(msg?.content)) return;
    for (const b of msg.content) if (b?.type === 'image' && !b.offloaded && b.attachment?.attachmentId) {
      visible.add(b.attachment.attachmentId);
    }
  };
  if (session?.surface?.nodes && session.deriveEventMessage) {
    for (const seq of session.surface.nodes) {
      const ev = session.eventAt?.(seq) ?? (events[seq]?.seq === seq ? events[seq] : events.find(e => e.seq === seq));
      if (ev && includeEvent(ev) && messageOf(ev)?.content?.some?.(b => b?.type === 'image')) include(session.deriveEventMessage(ev));
    }
  } else if (session?.deriveMessages) {
    for (const msg of session.deriveMessages()) include(msg);
  } else if (session?.surface?.nodes) {
    const nodes = new Set(session.surface.nodes);
    for (const ev of events) if (nodes.has(ev.seq) && includeEvent(ev)) include(messageOf(ev));
  }
  return visible;
}

// Pass only the nodes that will survive this fold. Keep the earliest selected
// occurrence in place to preserve the longest possible prefix. Offloading is
// permanent per occurrence, not per attachment; a later selection can add a
// fresh block without rewriting the event or reviving an old occurrence.
export function planImageSelection(session, evs, ids, { sessions, touched } = {}) {
  const missing = new Set(ids);
  // An incremental update owns only the requested and touched references.
  // A flat selection (no touched set) still owns the full visual context.
  const managed = touched && new Set([...touched, ...ids]);
  const targets = [];
  for (const ev of evs) {
    const msg = messageOf(ev);
    if (!Array.isArray(msg?.content) || !msg.content.some(b => b?.type === 'image')) continue;
    const projected = session.deriveEventMessage ? session.deriveEventMessage(ev) : msg;
    if (!Array.isArray(projected?.content)) throw new ImageReferenceError('Cannot inspect the current image projection.');
    const imageIndexes = [];
    let index = 0;
    for (const block of projected.content) {
      if (block?.type !== 'image') continue;
      // DSH counts all images, including earlier omissions, but rejects a
      // second offload of an already omitted occurrence.
      const id = block.attachment?.attachmentId;
      if ((!managed || managed.has(id)) && block.offloaded !== true && !missing.delete(id)) imageIndexes.push(index);
      index++;
    }
    if (imageIndexes.length) targets.push({ seq: ev.seq, imageIndexes });
  }
  if (targets.length && (!session.deriveEventMessage || !sessions?.messageProjections?.some(p => p.type === 'image/offload'))) {
    throw new ImageReferenceError('This host cannot offload the existing images independently.');
  }
  // The caller commits the projection and the receipt as one validated batch.
  return { inputs: targets.length ? [['image/offload', { targets }]] : [], missing: [...missing] };
}

function imageRefs(ids, catalog) {
  return ids.map(id => {
    const attachment = catalog.byId.get(id);
    if (!attachment) throw new ImageReferenceError(`Unknown image ${id} in this session.`);
    return attachment;
  });
}

const imageBlocks = (ids, catalog) => imageRefs(ids, catalog).map(attachment => ({ type: 'image', attachment }));

export function imageUpdateMessage(ids, missing, catalog, now = Date.now()) {
  const content = imageBlocks(missing, catalog);
  if (!content.length) content.push({ type: 'text', text: '<images-updated/>' });
  return { id: randomUUID(), role: 'user', content,
    source: { kind: FOCUS_SOURCE_KIND, layer: 'image-selection', images: ids, createdAt: now } };
}

// Ordinary folds keep their replaceable references separate from text memory.
export function referenceMessage(todos, ids, catalog, now) {
  const todo = buildTodoMessage(todos, now);
  if (!ids.length) return todo;
  const content = [...(todo?.content ?? []), ...imageBlocks(ids, catalog)];
  return { id: randomUUID(), role: 'user', content,
    source: { kind: FOCUS_SOURCE_KIND, layer: 'references', images: ids, entries: todos, createdAt: now } };
}

export async function verifySelection(ids, catalog, attachments, signal, { session, llm } = {}) {
  signal?.throwIfAborted();
  if (!ids.length) return;
  const refs = imageRefs(ids, catalog);
  if (!attachments?.readImage) throw new Error('Image storage is unavailable.');
  const limits = attachments.imageLimits;
  if (limits) {
    if (refs.length > limits.maxImagesPerMessage || refs.reduce((n, ref) => n + ref.bytes, 0) > limits.maxMessageImageBytes) {
      throw new ImageReferenceError('The selection exceeds the host image budget. Select fewer images.');
    }
    for (const ref of refs) {
      if (ref.bytes > limits.maxImageBytes || ref.width * ref.height > limits.maxImagePixels
        || Math.max(ref.width, ref.height) > limits.maxImageDimension || (limits.mediaTypes && !limits.mediaTypes.includes(ref.mediaType))) {
        throw new ImageReferenceError(`Image ${ref.attachmentId} does not meet the host image limits.`);
      }
    }
  }
  const route = session?.requestHeader?.()?.config;
  if (route?.provider && route.model && llm?.resolveModelInfo) {
    const info = await llm.resolveModelInfo(route.provider, route.model, signal);
    signal?.throwIfAborted();
    // Unspecified modalities are unknown, not a declaration of text-only input.
    if (info?.inputModalities && !info.inputModalities.includes('image')) {
      throw new ImageReferenceError('The current model does not accept image input.');
    }
  }
  for (const [i, ref] of refs.entries()) {
    signal?.throwIfAborted();
    try { await attachments.readImage(ref, signal); }
    catch {
      signal?.throwIfAborted();
      throw new Error(`Image ${ids[i]} is unavailable. Change the selection.`);
    }
  }
  signal?.throwIfAborted();
}
