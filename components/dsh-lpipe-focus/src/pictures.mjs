import { ImageCatalog, ImageReferenceError, isImageId, pictureSourceSeq } from './images.mjs';
import { FocusToolArgsError } from './sources.mjs';
import { nonblank } from './threads.mjs';

const modes = ['keep', 'remember'];
const fields = new Set(['purpose', 'id', 'source', 'mode', 'auto']);
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const invalid = message => { throw new FocusToolArgsError(message); };

function checkName(name) {
  if (nonblank(name, 'image name') !== name || /[\r\n\t]/u.test(name)) invalid('use a single-line image name without surrounding spaces');
}

function resolve(catalog, value, before) {
  if (!isImageId(value)) invalid('expected an image attachment ID, a unique hash prefix or a source position');
  try {
    const id = catalog.resolve(value);
    const source = pictureSourceSeq(value) === undefined ? catalog.sourceOf(id) : value;
    if (!(pictureSourceSeq(source) < before)) invalid(`No original image source before this call for ${value}`);
    return { id, source };
  } catch (error) {
    if (error instanceof ImageReferenceError) invalid(error.message);
    throw error;
  }
}

// Replayed views cannot invent authority by pairing a real position with a
// different attachment. Validate the canonical form without rewriting it.
export function validatePictures(pictures, catalog, before = Infinity) {
  if (!Array.isArray(pictures) || !pictures.length || !catalog) invalid('expected recorded image associations');
  const purposes = new Set();
  for (const row of pictures) {
    if (!object(row) || !modes.includes(row.mode) || Object.keys(row).some(k => !fields.has(k))) invalid('invalid image association');
    checkName(row.purpose);
    if (purposes.has(row.purpose)) invalid(`duplicate image purpose ${JSON.stringify(row.purpose)}`);
    purposes.add(row.purpose);
    if (Object.hasOwn(row, 'auto') && (row.auto !== true || row.purpose !== row.source)) invalid('invalid automatic image source');
    if (pictureSourceSeq(row.source) === undefined || resolve(catalog, row.source, before).id !== row.id) invalid('image source and attachment do not match');
    if (pictureSourceSeq(row.purpose) !== undefined && row.purpose !== row.source) invalid('image position cannot name a different source');
  }
  return pictures;
}

function listSelection(values, catalog, before) {
  if (!values.every(isImageId)) invalid('images must be an array of image IDs or a named image update');
  try {
    const selected = catalog.selection(values);
    for (const [i, id] of selected.entries()) {
      const seq = pictureSourceSeq(values[i]) ?? pictureSourceSeq(catalog.sourceOf(id));
      if (seq >= before) invalid('image must come from before this call');
    }
    return selected;
  } catch (error) {
    if (error instanceof ImageReferenceError) invalid(error.message);
    throw error;
  }
}

// A fresh quotation derives only occurrence links. Explicit purposes survive
// edits to the quoted span and take precedence over the automatic placeholder.
function associated(previous, value, catalog, before, unbound) {
  const pictures = new Map();
  const named = new Set();
  const prior = new Map();
  for (const row of previous ?? []) {
    if (row.auto && Array.isArray(value)) { prior.set(row.source, row.mode); continue; }
    pictures.set(row.purpose, row);
    named.add(row.source);
  }
  if (Array.isArray(value)) {
    for (const { source, id } of catalog.sourcesIn(value, before)) if (!named.has(source)) {
      // Respect a prior flat selection when the attachment first gains an
      // owner. Other newly discovered occurrences never wake an old image.
      const mode = prior.get(source) ?? (unbound.has(id) ? 'keep' : 'remember');
      pictures.set(source, { purpose: source, id, source, mode, auto: true });
    }
  }
  return pictures;
}

function patchPictures(pictures, patch, catalog, before) {
  if (!object(patch) || !Object.keys(patch).length || Object.keys(patch).some(k => !modes.includes(k))) {
    invalid('each image update requires keep or remember');
  }
  const purposes = new Set();
  const bulk = modes.filter(mode => patch[mode] === true);
  if (bulk.length > 1) invalid('choose only one bulk image mode');
  if (bulk.length) {
    if (!pictures.size) invalid('no images to update for this memory');
    for (const [purpose, row] of pictures) {
      if (bulk[0] === 'keep' && resolve(catalog, row.source, before).id !== row.id) invalid('image source and attachment do not match');
      pictures.set(purpose, { ...row, mode: bulk[0] });
    }
  }
  for (const mode of modes) {
    if (!Object.hasOwn(patch, mode) || patch[mode] === true) continue;
    const updates = patch[mode];
    if (!object(updates) || !Object.keys(updates).length) invalid(`${mode} must map image purposes to IDs, true or null`);
    for (const [purpose, value] of Object.entries(updates)) {
      checkName(purpose);
      if (purposes.has(purpose)) invalid(`duplicate image purpose ${JSON.stringify(purpose)}`);
      purposes.add(purpose);
      const prior = pictures.get(purpose);
      if ((value === true || value === null) && !prior) invalid(`unknown image purpose ${JSON.stringify(purpose)}`);
      if (value === null) { pictures.delete(purpose); continue; }
      const ref = resolve(catalog, value === true ? prior.source : value, before);
      if (value === true && ref.id !== prior.id) invalid('image source and attachment do not match');
      const { id } = ref;
      // A hash identifies the bytes, not the conversation. Prefer this
      // memory's own occurrence to an unrelated earlier upload of the file.
      const same = prior?.id === id ? prior : [...pictures.values()].find(p => p.id === id);
      const source = value !== true && pictureSourceSeq(value) === undefined && same && pictureSourceSeq(same.source) < before
        && catalog.sourcesOf(id).includes(same.source) ? same.source : ref.source;
      if (pictureSourceSeq(purpose) !== undefined && purpose !== source) invalid('image position cannot name a different source');
      pictures.set(purpose, { purpose, id, source, mode });
    }
  }
  // Naming a source replaces its anonymous label, not other explicit uses.
  for (const row of pictures.values()) if (row.purpose !== row.source && pictures.get(row.source)?.auto) pictures.delete(row.source);
}

// Called by live validation and receipt replay, with a catalog cut at the
// original assistant call. Return a single immutable-by-convention delta for
// each touched name, even when both text and images changed in this batch.
export function resolvePictures({ args, entries, history = {}, events = [], before = Infinity, key, turn = 0 }) {
  const { current = new Map(), currentImages = [] } = history;
  if (!Object.hasOwn(args, 'images') && entries.every(e => !current.get(e.name)?.pictures && !Array.isArray(args[e.mode]?.[e.name]))) {
    return { entries: [...entries] };
  }
  const list = Array.isArray(args.images);
  const patches = list || !Object.hasOwn(args, 'images') ? undefined : args.images;
  if (!list && Object.hasOwn(args, 'images') && (!object(patches) || !Object.keys(patches).length)) {
    invalid('images must be an array of image IDs or a named image update');
  }
  let catalog = history.catalog;
  if (!catalog) {
    catalog = new ImageCatalog();
    for (const ev of events) {
      if (ev.seq >= before) break;
      catalog.observe(ev);
    }
  }
  const selected = list ? listSelection(args.images, catalog, before) : undefined;
  const unbound = new Set(history.unboundImages ?? currentImages);
  if (!history.unboundImages) for (const row of current.values()) for (const picture of row.pictures ?? []) unbound.delete(picture.id);
  const wanted = new Set(selected);
  const changed = new Map(entries.map(e => [e.name, e]));
  const names = new Set([...changed.keys(), ...Object.keys(patches ?? {})]);
  if (list) for (const [name, old] of current) {
    if (old.pictures?.some(p => wanted.has(p.id) !== (p.mode === 'keep'))) names.add(name);
  }
  for (const name of names) {
    checkName(name);
    const old = current.get(name), text = changed.get(name);
    const patch = patches && Object.hasOwn(patches, name) ? patches[name] : undefined;
    if (text?.mode === 'retired') {
      if (patch !== undefined) invalid('cannot update images of a removed memory');
      continue;
    }
    const entry = text ? { ...text } : { name, key: `${key}.${changed.size + 1}`, mode: old?.mode ?? 'remember', turn };
    if (!text && old?.seq) entry.seq = old.seq;
    if (!text && old?.text !== undefined) entry.text = old.text;
    const value = text && args[text.mode]?.[name];
    const pictures = associated(old?.pictures, value, catalog, before, unbound);
    if (patch !== undefined) patchPictures(pictures, patch, catalog, before);
    if (list) for (const [purpose, row] of pictures) {
      pictures.set(purpose, { ...row, mode: wanted.has(row.id) ? 'keep' : 'remember' });
    }
    if (pictures.size) entry.pictures = [...pictures.values()];
    else if (!entry.text && !entry.seq?.length) entry.mode = 'retired';
    changed.set(name, entry);
  }
  const result = { entries: [...changed.values()] };
  if (list) return { ...result, images: selected };
  const owners = new Set();
  for (const row of new Map([...current, ...changed]).values()) for (const picture of row.pictures ?? []) {
    owners.add(picture.id);
    if (picture.mode === 'keep') wanted.add(picture.id);
  }
  for (const id of unbound) if (!owners.has(id)) wanted.add(id);
  const images = currentImages.filter(id => wanted.has(id));
  for (const id of wanted) if (!currentImages.includes(id)) images.push(id);
  if (patches || images.length !== currentImages.length || images.some((id, i) => id !== currentImages[i])) result.images = images;
  return result;
}

// Pressure may have withdrawn a requested image from the actual projection.
// Re-pin only on explicit demand, never on an unrelated text edit.
export function requestedPictureIds(args, entries, history) {
  if (Array.isArray(args.images)) return new Set(listSelection(args.images, history.catalog, Infinity));
  const requested = new Set();
  for (const entry of entries) {
    const keep = args.images && Object.hasOwn(args.images, entry.name) && args.images[entry.name].keep;
    if (!keep) continue;
    for (const row of entry.pictures ?? []) {
      if (row.mode === 'keep' && (keep === true || Object.hasOwn(keep, row.purpose))) requested.add(row.id);
    }
  }
  return requested;
}
