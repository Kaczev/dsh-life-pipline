import { randomUUID } from 'node:crypto';
import { FOCUS_SOURCE_KIND, buildPressureMessage } from './render.mjs';
import { buildTrail } from './trail.mjs';
import { estimateUncommitted } from './pressure.mjs';

function message(ev) {
  return ev.type === 'user/message' ? ev.data : ev.type === 'tool/result' ? ev.data.message : undefined;
}

function isRecall(ev, msg) {
  const ids = ev.data.meta?.focusRecallImages;
  if (ev.type !== 'tool/result' || !Array.isArray(ids) || !ids.length || ev.data.error || msg.isError) return false;
  const images = msg.content.filter(b => b.type === 'image');
  return images.length === ids.length && images.every((b, i) => ids[i] === b.attachment?.attachmentId);
}

function pictureCounts(session, evs, incoming, history) {
  const pinned = new Set(history.currentImages), owners = new Map(), usage = new Map();
  for (const [name, pictures] of history.links) for (const p of pictures) {
    if (!owners.has(p.id)) owners.set(p.id, new Set());
    owners.get(p.id).add(name);
  }
  const count = { kept: 0, temporary: 0, linked: 0, unlinked: 0 };
  function add(msg, temporary) {
    if (!Array.isArray(msg?.content)) return;
    for (const b of msg.content) if (b.type === 'image' && !b.offloaded) {
      const id = b.attachment?.attachmentId;
      count[temporary ? 'temporary' : pinned.has(id) ? 'kept' : owners.has(id) ? 'linked' : 'unlinked']++;
      for (const name of owners.get(id) ?? []) {
        if (!usage.has(name)) usage.set(name, new Set());
        usage.get(name).add(id);
      }
    }
  }
  for (const ev of evs) {
    const msg = message(ev);
    if (msg?.content?.some?.(b => b.type === 'image')) add(session.deriveEventMessage?.(ev) ?? msg, isRecall(ev, msg));
  }
  for (const msg of incoming) add(msg, false);
  const largest = [...usage].sort((a, b) => b[1].size - a[1].size).slice(0, 5)
    .map(([name, ids]) => `${JSON.stringify(name.slice(0, 100).toWellFormed())}: ${ids.size}`);
  return `Visible images: ${count.kept} kept, ${count.temporary} temporary recalls, ${count.linked} other linked, ${count.unlinked} unlinked.`
    + (largest.length ? ` Most images by memory (may overlap): ${largest.join('; ')}.` : '');
}

// Do not spend the remaining context on a review of the context. Charge the
// complete reminder on each attempt and fall back to the short notice.
export function reviewNotice(state, { events, evs, lastLayerIdx, incoming, session, history, tokenMeter }) {
  const estimate = msg => tokenMeter?.estimateMessage?.(msg) ?? msg.content[0].text.length;
  const budget = state.budget ?? Infinity;
  const room = Math.min(state.level === 'comfort' ? 2048 : 5120, Math.floor(budget / 50), Math.floor((budget - state.tokens) / 2));
  const pictures = state.reason !== 'context' && pictureCounts(session, evs, incoming, history);
  const names = [...history.prepared.values()].slice(-16).map(e => `${JSON.stringify(e.name.slice(0, 100).toWellFormed())} (${e.mode})`);
  const make = trail => {
    const items = history.prepared.size > names.length ? ['…', ...names] : [...names];
    if (history.preparedSelection) items.push('image selection');
    const registered = items.length && `Registered for the next fold: ${items.join('; ')}.`;
    return buildPressureMessage(state, [pictures, registered, trail].filter(Boolean).join('\n').replaceAll('<', '\\u003c'));
  };
  let short = make();
  // Long names should not displace the entire review on the smaller budget.
  while (estimate(short) > room) {
    if (!names.length) return buildPressureMessage(state);
    names.splice(0, Math.ceil(names.length / 2));
    short = make();
  }
  if (!state.retained && state.reason !== 'image') {
    const span = evs.slice(lastLayerIdx + 1);
    for (const maxChars of [16384, 12288, 8192, 4096, 2048, 1024, 512]) {
      const trail = buildTrail(span, { catalog: history.catalog, events, maxChars });
      if (!trail.text) break;
      const msg = make(trail.text);
      if (estimate(msg) <= room) return msg;
    }
  }
  return short;
}

// Pressure can project an image out of an existing tool result, but never
// replace that result or its call. A Focus-owned automatic tail may instead
// be rebuilt once, strictly from the still-visible blocks.
export function evidenceReleases({ evs, session, sessions, llm, header, meter, history }) {
  const canOffload = session?.deriveEventMessage && sessions?.messageProjections?.some(p => p.type === 'image/offload');
  const estimate = msg => meter?.estimateMessage?.(msg) ?? msg.content.reduce((n, b) => n +
    (b.type === 'image' ? 1024 : Math.ceil((b.text?.length ?? 0) / 4)), 0);
  const cost = msg => estimateUncommitted(msg, estimate, llm, header?.config ?? session?.requestHeader?.()?.config);
  const rows = [], occurrences = new Map(), actions = [];
  const selected = new Set(history.currentImages);
  for (const [i, ev] of evs.entries()) {
    const raw = message(ev);
    if (!Array.isArray(raw?.content)) continue;
    const source = raw.source;
    const own = ev.type === 'user/message' && source?.kind === FOCUS_SOURCE_KIND
      && ['references', 'continuity', 'image-selection'].includes(source.layer);
    const hasImages = raw.content.some(b => b.type === 'image');
    if (!own && !(canOffload && hasImages)) continue;
    const msg = hasImages && session?.deriveEventMessage ? session.deriveEventMessage(ev) : raw;
    const recall = isRecall(ev, raw);
    const row = { i, ev, msg, own, omit: new Set(), indexes: [], automatic: false };
    rows.push(row);
    if (own && (source.trailSeqs?.length || source.recentSeqs?.length) && (!hasImages || canOffload)) {
      actions.push({ row, tier: 1, auto: true });
    }
    if (!canOffload || !hasImages) continue;
    let index = 0;
    for (const block of msg.content) if (block.type === 'image') {
      const id = block.attachment?.attachmentId;
      if (!block.offloaded && id && history.catalog.byId.has(id)) {
        if (!occurrences.has(id)) occurrences.set(id, []);
        occurrences.get(id).push({ row, block, index, recall });
      }
      index++;
    }
  }
  for (const [id, group] of occurrences) {
    // Prefer an original over a replaceable copy, even if its seq is later.
    const first = group.find(a => !a.row.own && !a.recall) ?? group.find(a => !a.recall) ?? group[0];
    for (const item of group) {
      if (item !== first) actions.push({ ...item, tier: 0 });
      else if (item.recall && !selected.has(id)) actions.push({ ...item, tier: 2 });
      else if (item.row.own || item.recall || selected.has(id)) actions.push({ ...item, tier: 3 });
    }
  }
  function project(row) {
    const { content, source } = row.msg;
    const next = content.filter(b => !b.offloaded && !row.omit.has(b));
    if (!next.length) next.push({ type: 'text', text: '<folded/>' });
    if (!row.automatic) return { ...row.msg, content: next };
    const { recentSeqs, trailSeqs, ...rest } = source;
    if (rest.layer === 'references') rest.images = next.filter(b => b.type === 'image').map(b => b.attachment.attachmentId);
    return { id: randomUUID(), role: 'user', content: next, source: rest };
  }
  function release({ row, auto, block, index }) {
    const before = project(row);
    if (auto) {
      const { source, content } = row.msg;
      if (source.trailSeqs?.length && content[0]?.type === 'text') row.omit.add(content[0]);
      if (source.recentSeqs?.length && content.at(-1)?.type === 'text') row.omit.add(content.at(-1));
      row.automatic = true;
    } else {
      row.omit.add(block);
      row.indexes.push(index);
    }
    return cost(before) - cost(project(row));
  }
  function finish(spans) {
    const targets = [];
    for (const row of rows) {
      if (row.automatic) spans.push({ start: row.i, end: row.i, msg: project(row) });
      else if (row.indexes.length) targets.push({ seq: row.ev.seq, imageIndexes: row.indexes.sort((a, b) => a - b) });
    }
    return targets.length ? [['image/offload', { targets }]] : [];
  }
  return { actions, release, finish };
}
