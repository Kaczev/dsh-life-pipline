import { randomUUID } from 'node:crypto';
import { FOCUS_SOURCE_KIND, buildTodoMessage } from './render.mjs';

const legacyId = /^I[1-9][0-9]*$/;
const digest = /^(?:sha256:)?([a-f0-9]{8,64})$/i;
export const isImageId = id => typeof id === 'string' && (legacyId.test(id) || digest.test(id));
const messageOf = ev => ev.type === 'user/message' ? ev.data : ev.type === 'tool/result' ? ev.data.message : undefined;

// A text-only Imagen result has no image blocks. Require its original, owned
// receipt and ordered metadata together. Never look up arbitrary hashes on disk.
function textOnlyRefs(ev, msg, calls, session) {
  if (!session?.id || (ev.surfaceOp && ev.surfaceOp !== 'append')) return [];
  const { data } = ev;
  const source = msg.source;
  let record;
  if (ev.type === 'tool/result') {
    const call = calls.get(msg.toolCallId);
    if (!call || msg.role !== 'tool' || source?.kind !== 'tool' || source.callId !== msg.toolCallId || data.error || msg.isError
      || call.data.turn !== data.turn || call.data.step !== data.step || (ev.sourceEventSeqs && !ev.sourceEventSeqs.includes(call.seq))) return [];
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

  #bind(label, id) {
    if (!this.#legacy.has(label)) this.#legacy.set(label, id);
    else if (this.#legacy.get(label) !== id) this.#legacy.set(label, null);
  }

  observe(ev, session) {
    if (ev.type === 'tool/call') {
      if (['imagen_generate', 'imagen_task'].includes(ev.data?.name)) this.#calls.set(ev.data.callId, ev);
      else this.#calls.delete(ev.data?.callId);
      return [];
    }
    const msg = messageOf(ev);
    if (!Array.isArray(msg?.content)) return [];
    const ids = [];
    for (const block of msg.content) {
      if (block?.type !== 'image' || !block.attachment?.attachmentId) continue;
      const id = block.attachment.attachmentId;
      if (!this.byId.has(id)) this.byId.set(id, block.attachment);
      ids.push(id);
    }
    if (!ids.length && (ev.data.meta?.images || msg.source?.kind === 'imagen-task')) {
      const own = seq => Number.isSafeInteger(seq) && (session?.isOwnSeq?.(seq) ?? seq >= (session?.inheritedEventCount ?? 0));
      if (own(ev.seq) && (ev.type !== 'tool/result' || own(this.#calls.get(msg.toolCallId)?.seq))) {
        for (const ref of textOnlyRefs(ev, msg, this.#calls, session)) {
          if (!this.byId.has(ref.attachmentId)) this.byId.set(ref.attachmentId, ref);
        }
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
    } else if (this.#legacy.get(value)) return this.#legacy.get(value);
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

// Pass only the nodes that will survive this fold. Keep the earliest selected
// occurrence in place to preserve the longest possible prefix. Offloading is
// permanent per occurrence, not per attachment; a later selection can add a
// fresh block without rewriting the event or reviving an old occurrence.
export function planImageSelection(session, evs, ids, { sessions } = {}) {
  const missing = new Set(ids);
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
      if (block.offloaded !== true && !missing.delete(block.attachment?.attachmentId)) imageIndexes.push(index);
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
