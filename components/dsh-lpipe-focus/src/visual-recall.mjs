import { pictureSourceSeq, verifySelection, visibleImageIds } from './images.mjs';
import { estimateBudget, estimateUncommitted } from './pressure.mjs';

// Only references enter the result. The attachment store, not the memory or
// cursor, owns the bytes. The model sees the image order in the text legend.
const blocks = (text, images = []) => [
  { type: 'text', text }, ...images.map(attachment => ({ type: 'image', attachment })),
];

export const recallOutput = {
  schema: { type: 'object', additionalProperties: false, required: ['text'], properties: {
    text: { type: 'string' }, cursor: { type: 'string' },
    images: { type: 'array', items: { type: 'object', additionalProperties: true,
      required: ['attachmentId', 'mediaType', 'bytes', 'width', 'height'], properties: {
        attachmentId: { type: 'string' }, mediaType: { type: 'string' },
        bytes: { type: 'integer' }, width: { type: 'integer' }, height: { type: 'integer' },
      } } },
  } },
  render: (_args, { text, images }) => blocks(text, images),
  presentationMeta: (_args, { images }) => images?.length
    ? { focusRecallImages: images.map(ref => ref.attachmentId) } : {},
};

// Check the active request, never the model that originally received the
// picture. Like DSH's read_image, unknown vision capability is not permission.
async function prepare({ agent, signal }, { attachments, llm, tokenMeter, compaction }) {
  const { session } = agent;
  const config = session.requestHeader?.()?.config;
  const provider = config?.provider ?? agent.options?.provider;
  const model = config?.model ?? agent.options?.model;
  if (!provider || !model || !llm?.resolveModelInfo) return { error: 'image capability unknown' };
  const info = await llm.resolveModelInfo(provider, model, signal);
  signal?.throwIfAborted();
  if (!info?.inputModalities?.includes('image')) return { error: 'model does not declare image input' };
  if (!attachments?.readImage) return { error: 'image storage unavailable' };
  const route = { provider, model, maxTokens: config?.maxTokens ?? info.defaultMaxTokens };
  const context = info.context ?? session.requestContext?.();
  if (context?.provider && (context.provider !== provider || context.model !== model)) return { error: 'context budget unavailable' };
  const budget = Math.min(estimateBudget({ requestHeader: () => ({ config: route }),
    requestContext: () => context }, llm, compaction?.config), context?.contextWindow - (route.maxTokens ?? 0));
  const total = tokenMeter?.measure?.(session)?.totalTokens;
  if (!Number.isFinite(budget) || !Number.isFinite(total) || total < 0 || !tokenMeter?.estimateMessage) {
    return { error: 'context budget unavailable' };
  }
  const estimate = msg => tokenMeter.estimateMessage(msg);
  const fits = (text, images) => {
    const content = blocks(`${text}\nMore: cursor "________________".`, images);
    const msg = { role: 'tool', toolCallId: 'focus_read', content };
    try {
      const cost = estimateUncommitted(msg, estimate, llm, route);
      return cost >= 0 && cost < budget - total;
    } catch { return false; }
  };
  return { route, llm, attachments, fits };
}

// A page may be smaller than the Host's hard limits. A refusal for a single
// image yields a reason and advances; a full page resumes at that same image.
export function visualPage(exec, services, catalog, events, { before, attach, pageLimit, heading, previous }) {
  const images = [], seen = new Map(), links = [];
  // A cursor records only the identities actually delivered, not every link
  // we walked past. Share the earlier pages rather than copying their maps.
  for (let page = previous; page; page = page.previous) {
    for (const [id, source] of page.links) seen.set(id, source);
  }
  function record(id, source) {
    seen.set(id, source);
    links.push([id, source]);
  }
  function checkpoint(prior) {
    if (!links.length) return previous;
    // Replaying a cursor can succeed where an earlier attachment read failed.
    if (prior?.links.length === links.length && prior.previous === previous &&
      links.every(([id, source], i) => id === prior.links[i][0] && source === prior.links[i][1])) return prior;
    return { previous, links };
  }
  let visible, limits, bytes = 0;
  const fits = text => !images.length || limits.fits(text, images);
  function visibleAtCall() {
    const { session } = exec.agent;
    if (before === undefined || !session.surface?.nodes) return visibleImageIds(session, events);
    // Exclude sibling projections as well as their source records.
    return visibleImageIds({ surface: { nodes: [...session.surface.nodes].filter(seq => seq < before) },
      deriveEventMessage: session.deriveEventMessage?.bind(session) }, events);
  }
  async function describe({ id, source, purpose, mode }, text) {
    const label = purpose && purpose !== source ? `${JSON.stringify(purpose)} ${source}` : source;
    const line = `Image ${label}${mode ? ` (${mode})` : ''}`;
    if (text.length + line.length + 96 > pageLimit) return;
    const note = status => {
      const piece = `${line}: ${status}.`;
      if (fits(`${text}\n${piece}`)) return piece;
    };
    const valid = catalog.sourcesAt(pictureSourceSeq(source)).some(p => p.source === source && p.id === id);
    if (!valid) return note('original unavailable');
    const shared = seen.get(id);
    if (!attach) {
      visible ??= visibleAtCall();
      const state = `${visible.has(id) ? 'visible' : 'not visible'} on surface`;
      if (shared) return note(`same image as ${shared}; ${state}`);
      record(id, source);
      return note(state);
    }
    if (shared) return note(`same image as ${shared}`);
    try {
      limits ??= await prepare(exec, services());
    } catch {
      exec.signal?.throwIfAborted();
      limits = { error: 'could not check model or context budget' };
    }
    if (limits.error) return note(limits.error);
    const { attachments, llm, route } = limits;
    const ref = catalog.byId.get(id);
    const policy = attachments.imageLimits;
    if (!ref || ![ref.bytes, ref.width, ref.height].every(n => Number.isSafeInteger(n) && n > 0)
      || !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(ref.mediaType)) return note('invalid attachment');
    if (images.length >= Math.min(8, policy?.maxImagesPerMessage ?? 8) || bytes + ref.bytes > (policy?.maxMessageImageBytes ?? 20 * 1024 ** 2)) {
      return images.length ? undefined : note('exceeds host image budget');
    }
    const included = `${line}: attached ${images.length + 1}.`;
    if (!limits.fits(`${text}\n${included}`, [...images, ref])) {
      if (images.length || (text !== heading && limits.fits(`${heading}\n${included}`, [ref]))) return;
      return note('insufficient context space');
    }
    try {
      await verifySelection([id], catalog, attachments, exec.signal);
      const target = llm.imageRequestTarget?.(route.provider, route.model, ref);
      if (target && (ref.bytes > target.maxImageBytes || ref.width > target.width || ref.height > target.height)) {
        const variant = await attachments.readImageRequest?.(ref, target, exec.signal);
        exec.signal?.throwIfAborted();
        if (!variant || ![variant.bytes, variant.width, variant.height].every(n => Number.isSafeInteger(n) && n > 0)
          || variant.bytes > target.maxImageBytes || variant.width > target.width || variant.height > target.height) {
          return note('exceeds model image limits');
        }
      }
    } catch {
      exec.signal?.throwIfAborted();
      return note('unavailable or outside image limits');
    }
    images.push(ref);
    record(id, source);
    bytes += ref.bytes;
    return included;
  }
  return { images, describe, fits, checkpoint };
}
