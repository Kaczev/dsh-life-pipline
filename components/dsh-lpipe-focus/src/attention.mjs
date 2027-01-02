import { requestedPictureIds } from './pictures.mjs';
import { visibleImageIds } from './images.mjs';
import { isImageUpdate } from './memory.mjs';

// A registration changes the next fold's intended links, not the displayed
// links. An intervening image-only edit must not promote unrelated intentions.
export function initialAttention() {
  return { prepared: new Map(), preparedIds: new Set(), preparedSelection: false,
    displayed: new Map(), links: new Map(), currentImages: [], desiredImages: [], unboundImages: [] };
}

function applyLinks(links, entries) {
  for (const entry of entries) {
    if (entry.pictures?.length) links.set(entry.name, entry.pictures);
    else links.delete(entry.name);
  }
  return links;
}

function patchLinks(links, args, entries) {
  for (const entry of entries) {
    const update = args.images[entry.name];
    if (!update) continue;
    const all = update.keep === true || update.remember === true;
    const touched = new Set([...Object.keys(update.keep ?? {}), ...Object.keys(update.remember ?? {})]);
    const explicit = row => all || touched.has(row.purpose);
    const next = (entry.pictures ?? []).filter(explicit);
    const prior = (links.get(entry.name) ?? []).filter(row => !explicit(row) && !(row.auto && next.some(p => p.source === row.source)));
    if (next.length || prior.length) links.set(entry.name, [...prior, ...next]);
    else links.delete(entry.name);
  }
  return links;
}

const boundIds = links => new Set([...links.values()].flat().map(row => row.id));

export function planAttention(history, layer, args) {
  const desired = layer.images ?? history.desiredImages;
  const requested = requestedPictureIds(args, layer.entries, history);
  const full = Array.isArray(args.images);
  const future = applyLinks(applyLinks(new Map(), history.current.values()), layer.entries);
  const linked = boundIds(future);
  const unbound = (full ? desired : history.unboundImages).filter(id => !linked.has(id));
  const result = { desired, unbound, requested, full };
  if (isImageUpdate(layer) && !full) {
    // A named edit owns only the affected links. Other raw images remain in
    // their original messages until a fold or an explicit global selection.
    result.touched = new Set();
    for (const entry of layer.entries) {
      const { keep, remember } = args.images[entry.name];
      const all = keep === true || remember === true;
      for (const p of [...(history.links.get(entry.name) ?? []), ...(entry.pictures ?? [])]) {
        if (all || Object.hasOwn(keep ?? {}, p.purpose) || Object.hasOwn(remember ?? {}, p.purpose)) result.touched.add(p.id);
      }
    }
  }
  if (layer.prepare) return result;
  if (!isImageUpdate(layer)) {
    for (const id of history.preparedIds) requested.add(id);
  } else if (!full && (history.prepared.size || history.preparedSelection)) {
    const links = patchLinks(new Map(history.links), args, layer.entries);
    const previouslyBound = boundIds(history.links), bound = boundIds(links);
    const ids = new Set(history.currentImages.filter(id => !previouslyBound.has(id) && !bound.has(id)));
    for (const pictures of links.values()) for (const p of pictures) if (p.mode === 'keep') ids.add(p.id);
    return { ...result, links, ids: [...ids] };
  }
  return { ...result, links: future, ids: desired };
}

// A host or pressure offload is not a new choice to display the picture.
// Record the exact subset at execution; replay must not consult today's view.
export function availableSelection(plan, session, events, selectionSeq = -1) {
  if (!session?.surface || !plan.ids.length) return plan.ids;
  // A temporary recall after an offload must not silently pin the image on
  // the next fold. An explicit update may adopt a copy already on screen.
  const visible = visibleImageIds(session, events, ev => !ev.data?.meta?.focusRecallImages || ev.seq < selectionSeq);
  return plan.ids.filter(id => plan.requested.has(id) || visible.has(id));
}

export function validSelection(plan, ids) {
  if (!Array.isArray(ids)) return false;
  const selected = new Set(ids);
  let i = 0;
  for (const id of plan.ids) {
    if (selected.has(id)) { if (ids[i++] !== id) return false; }
    else if (plan.requested.has(id)) return false;
  }
  return i === ids.length;
}

export function commitAttention(state, layer, plan, ids) {
  state.unboundImages = plan.unbound;
  state.desiredImages = plan.desired;
  if (layer.prepare) {
    state.preparedSelection ||= plan.full;
    for (const entry of layer.entries) state.prepared.set(entry.name, entry);
    for (const id of plan.requested) state.preparedIds.add(id);
  } else {
    state.currentImages = ids;
    state.links = plan.links;
    if (isImageUpdate(layer)) {
      for (const entry of layer.entries) if (state.prepared.has(entry.name)) state.prepared.set(entry.name, entry);
      if (plan.full) state.preparedSelection = false;
      for (const id of ids) state.preparedIds.delete(id);
    }
  }
  for (const id of state.preparedIds) if (!plan.desired.includes(id)) state.preparedIds.delete(id);
}

// Preserve link identity separately from visibility. The image blocks, not
// this historical legend, determine what can actually be seen on later steps.
export function pictureLegend(links, ids, added, edits, limit = 4096) {
  if (!links?.size && !edits?.length) return '';
  const selected = new Set(ids), lines = ['Image links (at this update; focus_read checks current availability):'];
  let size = lines[0].length;
  const rows = [];
  // A delta must also make the removal of a memory's last link legible.
  for (const e of edits ?? []) if (!links?.has(e.name)) {
    rows.push({ live: true, text: e.mode === 'retired' ? `Removed: ${JSON.stringify(e.name)}` : `${JSON.stringify(e.name)}: no linked images.` });
  }
  for (const [name, pictures] of links ?? []) for (const p of pictures) {
    const at = added.indexOf(p.id);
    const state = at >= 0 ? `image ${at + 1}` : selected.has(p.id) ? 'in context' : 'recall';
    rows.push({ live: selected.has(p.id), text: `${JSON.stringify(name)} / ${JSON.stringify(p.purpose)}: ${p.source} (${p.mode}; ${state})` });
  }
  let skipped = 0;
  for (const { text } of rows.sort((a, b) => Number(b.live) - Number(a.live))) {
    if (size + text.length + 1 > limit) { skipped++; continue; }
    size += text.length + 1;
    lines.push(text);
  }
  if (skipped) lines.push(`${skipped} more links: focus_read.`);
  return lines.join('\n');
}
