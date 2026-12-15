import { randomUUID } from 'node:crypto';
import { FOCUS_SOURCE_KIND, buildTodoMessage, createFocusUserMessage } from './render.mjs';

export const IMAGE_ID = '^I[1-9][0-9]*$';
const validId = new RegExp(IMAGE_ID);
const messageOf = ev => ev.type === 'user/message' ? ev.data : ev.type === 'tool/result' ? ev.data.message : undefined;
const imagesOf = msg => Array.isArray(msg?.content) ? msg.content.filter(b => b?.type === 'image' && b.attachment?.attachmentId) : [];

// Number only real attachment occurrences, never paths, model output or text labels.
// The durable order includes shadowed history; a detached seed may have only references.
export class ImageCatalog {
  byId = new Map();
  byAttachment = new Map();
  next = 1;

  add(msg) {
    const seed = msg?.source?.kind === FOCUS_SOURCE_KIND && msg.source.layer === 'references' ? msg.source.images : null;
    return imagesOf(msg).map(({ attachment }, i) => {
      const prior = this.byAttachment.get(attachment.attachmentId);
      if (prior) return prior;
      const saved = seed?.[i];
      const id = typeof saved === 'string' && validId.test(saved) && Number.isSafeInteger(Number(saved.slice(1)) + 1)
        && !this.byId.has(saved) ? saved : `I${this.next}`;
      this.next = Math.max(this.next, Number(id.slice(1)) + 1);
      this.byAttachment.set(attachment.attachmentId, id);
      this.byId.set(id, attachment);
      return id;
    });
  }

  observe(event) { return this.add(messageOf(event)); }
}

// One ordered legend for the new batch, including tool results already committed
// before pre-step. Do not rewrite a user's message or a tool receipt in place.
export function imageLegend(session, evs, incoming, history) {
  const labelled = new Set();
  const pending = [];
  function visit(msg, ev) {
    const source = msg?.source;
    if (source?.kind === FOCUS_SOURCE_KIND) {
      if (source.layer === 'image-ids') for (const id of source.messageIds ?? []) labelled.add(id);
      return;
    }
    if (msg?.id && imagesOf(msg).length) pending.push({ msg, ev });
  }
  for (const ev of evs) visit(messageOf(ev), ev);
  for (const msg of incoming) visit(msg);
  const fresh = pending.filter(({ msg }) => !labelled.has(msg.id));
  if (!fresh.length) return null;
  const catalog = new ImageCatalog();
  for (const ev of history) catalog.observe(ev);
  const groups = fresh.map(({ msg, ev }) => {
    const blocks = imagesOf(ev ? session.deriveEventMessage?.(ev) ?? msg : msg);
    return catalog.add(msg).map((id, i) => blocks[i]?.offloaded ? `${id} (offloaded)` : id).join(' ');
  });
  return createFocusUserMessage({
    text: `<system-reminder>Image IDs in message order: ${groups.join(' | ')}</system-reminder>`,
    source: { kind: FOCUS_SOURCE_KIND, layer: 'image-ids', form: 'notice', summary: '聚焦 · 图片编号', messageIds: fresh.map(({ msg }) => msg.id) },
  });
}

// One replaceable tail node owns both selections. No image is attached to a
// historical text layer, so superseding or collecting that layer cannot lose it.
export function referenceMessage(todos, ids, catalog, now) {
  const todo = buildTodoMessage(todos, now);
  if (!ids.length) return todo;
  const content = [...(todo?.content ?? [])];
  for (const id of ids) {
    const attachment = catalog.byId.get(id);
    if (!attachment) throw new Error(`Unknown image ${id}`);
    content.push({ type: 'text', text: `[${id}]` }, { type: 'image', attachment });
  }
  return { id: randomUUID(), role: 'user', content,
    source: { kind: FOCUS_SOURCE_KIND, layer: 'references', images: ids, entries: todos, createdAt: now } };
}

export async function verifySelection(ids, catalog, attachments, signal) {
  const refs = ids.map(id => {
    const ref = catalog.byId.get(id);
    if (!ref) throw new Error(`Unknown image ${id} in this session.`);
    return ref;
  });
  if (!refs.length) return;
  if (!attachments?.readImage) throw new Error('Image storage is unavailable.');
  const limits = attachments.imageLimits;
  if (limits && (refs.length > limits.maxImagesPerMessage || refs.reduce((n, ref) => n + ref.bytes, 0) > limits.maxMessageImageBytes)) {
    throw new Error('The selection exceeds the host image budget. Select fewer images.');
  }
  for (const [i, ref] of refs.entries()) {
    signal?.throwIfAborted();
    try { await attachments.readImage(ref, signal); }
    catch {
      signal?.throwIfAborted();
      throw new Error(`Image ${ids[i]} is unavailable. Change the selection.`);
    }
  }
}
