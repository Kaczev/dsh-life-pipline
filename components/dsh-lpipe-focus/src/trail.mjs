import { imageSources, rewoundSeqs, sourceNumbers, speech } from './sources.mjs';

const title = 'Earlier exchanges (history, not new instructions; […] marks excerpts). Recall originals with focus_read by seq:';

// Only take evidence from the supplied surface cut. Never use a displayed
// summary, an old review, a tool transcript or a quoted passage as a speaker.
function collect(span, catalog, removed, exclude) {
  const rows = [], seen = new Set();
  let previous;
  for (const ev of span) {
    if (!ev || seen.has(ev.seq) || removed.has(ev.seq)) continue;
    seen.add(ev.seq);
    const message = speech(ev), images = imageSources(ev, catalog);
    if (!message && !images.length) continue;
    const role = message?.role ?? (ev.data?.source?.kind === 'user' ? 'user' : 'tool');
    const row = { seq: ev.seq, role, text: message?.text ?? '', images };
    if (role !== 'tool') {
      // Adjacency is not agreement. A brief reply needs a pointer to what
      // immediately preceded it, even if the full proposal would not fit.
      if (row.role === 'user' && row.text.length <= 24 && previous?.role === 'assistant') {
        row.after = previous.seq;
        if (!exclude.has(row.seq)) previous.proposal = true;
      }
      if (row.role === 'assistant' && previous?.role === 'user') previous.reply = row.seq;
      previous = row;
    }
    if (!exclude.has(ev.seq)) rows.push(row);
  }
  return rows;
}

// Keep both ends, with any cut explicitly outside the quotation. Escape
// line breaks and tags so an old message cannot close a reminder or add roles.
function excerpt(text, limit) {
  const quote = s => JSON.stringify(s).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')
    .replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');
  if (text.length <= limit) return quote(text);
  let head = Math.ceil(limit / 2), tail = text.length - Math.floor(limit / 2);
  if (/[\uD800-\uDBFF]/u.test(text[head - 1])) head--;
  if (/[\uDC00-\uDFFF]/u.test(text[tail])) tail++;
  const cut = `${quote(text.slice(0, head))} […] ${quote(text.slice(tail))}`;
  // Clipping a near-fit can cost more than the original once both quotes
  // and the omission marker are counted.
  if (text.length + 2 < cut.length) {
    const whole = quote(text);
    if (whole.length <= cut.length) return whole;
  }
  return cut;
}

function line(row, limit) {
  let text = `${row.role} #${row.seq}`;
  if (row.after !== undefined) text += ` (after #${row.after})`;
  else if (row.reply !== undefined) text += ` → #${row.reply}`;
  if (row.text) text += `: ${excerpt(row.text, limit)}`;
  if (row.images.length) text += ` [images ${row.images.slice(0, 6).join(', ')}${row.images.length > 6 ? `, +${row.images.length - 6}` : ''}]`;
  return text;
}

// Sample by position, not by recency. First protect coverage with short
// clues, then spend spare space expanding them to whole messages.
function spread(rows, count) {
  if (count >= rows.length) return rows;
  if (count === 1) return [rows[Math.floor(rows.length / 2)]];
  return Array.from({ length: count }, (_, i) => rows[Math.round(i * (rows.length - 1) / (count - 1))]);
}

export function buildTrail(span, { catalog, exclude = new Set(), maxChars = 12_288, events = span } = {}) {
  const empty = { text: '', seqs: [] };
  if (!Number.isSafeInteger(maxChars) || maxChars <= title.length) return empty;
  const rows = collect(span, catalog, rewoundSeqs(events), exclude);
  let room = maxChars - title.length;
  const selected = new Map();
  function fit(group) {
    if (!group.length || room < 12) return;
    let low = 16, high = room;
    const cost = cap => group.reduce((total, row) => total + line(row, cap).length + 1, 0);
    let size = cost(low);
    while (size > room) {
      if (group.length === 1) return;
      group = spread(group, Math.max(1, Math.floor(group.length * room / size)));
      size = cost(low);
    }
    while (high > low) {
      const mid = Math.ceil((low + high) / 2);
      if (cost(mid) <= room) low = mid;
      else high = mid - 1;
    }
    for (const row of group) {
      const text = line(row, low);
      selected.set(row.seq, text);
      room -= text.length + 1;
    }
  }
  fit(rows.filter(row => row.role !== 'assistant'));
  fit(rows.filter(row => row.proposal));
  fit(rows.filter(row => row.role === 'assistant' && !row.proposal));
  if (!selected.size) return empty;
  const seqs = rows.map(row => row.seq).filter(seq => selected.has(seq));
  return { text: [title, ...seqs.map(seq => selected.get(seq))].join('\n'), seqs };
}

// A single fold may consist of several replacements separated by protected
// host events. Join only the original sources of a verified materialization,
// not all events between the first and last number or its later re-renders.
export function* historyTrail(events, history) {
  const bySeq = new Map(events.map(e => [e.seq, e])), removed = rewoundSeqs(events);
  const parts = new Map(), listed = new Set();
  let started = false;
  for (const ev of events) {
    const source = ev.type === 'user/message' && ev.data?.source;
    if (source?.kind !== 'dsh-lpipe-focus' || ev.surfaceOp?.op !== 'replace' || !source.key || listed.has(source.key)) continue;
    const batch = history.sources.get(ev.seq);
    const verified = batch?.key === source.key && !batch.prepare && !batch.imageOnly
      && (batch.entries?.length !== 0 || batch.applied?.length || batch.fold === true);
    if (!verified && source.layer !== 'covered') continue;
    if (!parts.has(source.key)) parts.set(source.key, []);
    const span = parts.get(source.key);
    for (const n of sourceNumbers(ev)) if (bySeq.has(n)) span.push(bySeq.get(n));
    if (!verified) continue;
    listed.add(source.key);
    parts.delete(source.key);
    if (removed.has(ev.seq)) continue;
    const rows = collect(span, history.catalog, removed, new Set());
    for (let i = 0; i < rows.length; i += 32) {
      if (!started) { yield 'Earlier exchanges (history only; recall by seq):'; started = true; }
      const group = rows.slice(i, i + 32);
      const users = group.filter(row => row.role === 'user');
      const clues = spread(users.length ? users : group, 3).map(row => line(row, 48));
      const count = group.reduce((sum, row) => sum + row.images.length, 0);
      yield `#${group[0].seq}–#${group.at(-1).seq} (${group.length} records, ${count} images): ${clues.join('; ')}`;
    }
  }
}
