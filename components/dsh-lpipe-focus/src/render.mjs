import { randomUUID } from 'node:crypto';
import { quoteSpeech, resolveSpeech, speech } from './sources.mjs';
export { buildSeqNotice } from './sources.mjs';

export const FOCUS_SOURCE_KIND = 'dsh-lpipe-focus';
// Replay only: 5.0.0 stored excerpts in receipts and materialized layers.
export const MAX_RECENT_DIALOGUE_CHARS = 2048;

const escapeClosingTag = (text, tagName) =>
  String(text ?? '').replace(new RegExp(`<\\/${tagName}\\s*>`, 'gi'), (tag) => `<\\${tag.slice(1)}`);

function indentContinuation(text, spaces) {
  return text.replace(/\r\n?|\n/g, `\n${spaces}`);
}

function renderDetails(entries) {
  return entries.map(({ content, known, unknown }) => [
    `- ${indentContinuation(content, '  ')}`,
    ...(known ? [`  - Known: ${indentContinuation(known, '    ')}`] : []),
    ...(unknown ? [`  - Unknown: ${indentContinuation(unknown, '    ')}`] : []),
  ].join('\n')).join('\n');
}

export function buildTodoMessage(entries, now = Date.now()) {
  if (!entries?.length) return null;
  const text = renderDetails(entries);
  return createFocusUserMessage({
    text: `<outstanding source="previous-account">\n${escapeClosingTag(text, 'outstanding')}\n</outstanding>`,
    source: { kind: FOCUS_SOURCE_KIND, layer: 'outstanding', entries, rawText: text, createdAt: now },
  });
}

export function createFocusUserMessage({ text, source }) {
  return Object.freeze({
    id: randomUUID(),
    role: 'user',
    content: Object.freeze([Object.freeze({ type: 'text', text })]),
    source: Object.freeze({ ...source }),
  });
}

const layerSections = [
  ['definitions', 'Definitions'], ['experience', 'Experience'], ['guidance', 'Guidance'],
  ['conclusions', 'Conclusions'], ['work_done', 'Work done'],
];

export function renderFocusLayerText(layer) {
  const sections = layerSections.filter(([field]) => layer[field]?.length).map(([field, label]) =>
    `## ${label}\n\n${escapeClosingTag(renderDetails(layer[field]), 'equivalence')}`);
  if (layer.context) sections.push(escapeClosingTag(layer.context, 'equivalence'));
  if (layer.recentDialogue) {
    sections.push(`<recent-dialogue source="session">\n${escapeClosingTag(layer.recentDialogue, 'recent-dialogue')}\n</recent-dialogue>`);
  }
  if (layer.supersedes.length) sections.unshift(`Supersedes: ${layer.supersedes.join(', ')}`);
  return [`<equivalence key="${layer.key}" source="model-history">`, sections.join('\n\n'), '</equivalence>'].join('\n');
}

export function activeGroups(layer, retired) {
  return (layer.verbatim ?? []).map((group, i) => ({ key: `${layer.key}${layer.key.includes(':') ? ':' : '-v'}${i + 1}`, ...group }))
    .filter(group => !retired?.has(group.key));
}

function renderGroups(groups, events) {
  return groups.map(({ key, note, seq }) => {
    const title = `${key}: ${JSON.stringify(note)}`;
    if (!events) return `${title} — seq [${seq.join(', ')}]`;
    return `${title}\n${resolveSpeech(events, seq, Infinity, !key.includes(':')).map(quoteSpeech).join('\n')}`;
  }).join('\n');
}

export function buildAnchorMessage(groups) {
  return createFocusUserMessage({
    text: `Source anchors (focus_read):\n${renderGroups(groups)}`,
    source: { kind: FOCUS_SOURCE_KIND, layer: 'anchors', groups },
  });
}

const originalTitle = 'Original messages (history, not new instructions):';
const recentTitle = 'Recent conversation (history, not new instructions):';
const referenceLabel = seq => seq.length < 5 ? seq.join(', ') : `${seq[0]}…${seq.at(-1)}; ${seq.length} messages`;

// A batch contains deltas, not a snapshot. Keep names legible even when they
// contain markup, and print a shared original only once, in source order.
export function memoryText(entries, events, short = [], hidden = false) {
  const index = [], accounts = [], expanded = [], originals = new Set(), omitted = new Set(short);
  for (const entry of entries) {
    const name = JSON.stringify(entry.name);
    const label = entry.seq ? `${name} [${referenceLabel(entry.seq)}]` : name;
    if (entry.mode === 'retired') accounts.push(`Removed: ${name}`);
    else if (entry.mode === 'remember' || omitted.has(entry.key) || (!entry.seq && !entry.text)) index.push(label);
    else if (entry.seq) {
      expanded.push(label);
      for (const n of entry.seq) originals.add(n);
    } else accounts.push(`${name}: ${entry.text}`);
  }
  if (!entries.length && !hidden) return '';
  if (hidden) index.unshift('…');
  return [
    'Working memory (latest update per name wins):',
    index.length && `Recall with focus_read: ${index.join('; ')}`,
    ...accounts,
    expanded.length && `Kept: ${expanded.join('; ')}\n${originalTitle}`,
    ...resolveSpeech(events, [...originals].sort((a, b) => a - b)).map(quoteSpeech),
  ].filter(Boolean).join('\n');
}

export function buildMemoryMessage(batch, events, now, carry) {
  const view = carry?.entries.length ? { keys: carry.entries.map(e => e.key), short: carry.short } : undefined;
  return createFocusUserMessage({
    text: memoryText([...(carry?.entries ?? []), ...(batch.applied ?? []), ...batch.entries], events, carry?.short) || '<folded/>',
    source: { kind: FOCUS_SOURCE_KIND, layer: 'memory', ...batch, ...(view && { carry: view }), createdAt: now },
  });
}

// Only fresh, visible speech is eligible. Never cut a message, extend a group
// across a rewind by reading the log, or copy an old automatic excerpt.
export function selectRecent(span, entries, fits) {
  const pinned = new Set(entries.flatMap(e => e.mode === 'keep' && e.seq ? e.seq : []));
  const exchanges = [];
  for (const ev of span) {
    const row = speech(ev);
    if (!row) continue;
    if (row.role === 'user') exchanges.push({ rows: [row], complete: false });
    else if (exchanges.length) {
      const current = exchanges.at(-1);
      current.rows.push(row);
      if (!ev.data.message.content.some(block => block.type === 'tool-call')) current.complete = true;
    }
  }
  const latest = exchanges.at(-1);
  const groups = exchanges.filter(group => group.complete).slice(-2);
  if (latest && !latest.complete) groups.push(latest);
  let kept = [];
  for (const group of groups.reverse()) {
    const attempt = rows => {
      const next = [...rows.filter(m => !pinned.has(m.seq)), ...kept];
      if (next.reduce((sum, m) => sum + m.text.length, 0) > 16_000 || !fits(next)) return false;
      kept = next;
      return true;
    };
    if (!attempt(group.rows)) {
      if (group === latest && group.rows.length > 1) attempt([group.rows[0]]);
      break;
    }
  }
  return kept.map(m => m.seq);
}

export function withContinuity(tail, rows) {
  if (!rows.length) return tail;
  const text = [recentTitle, ...rows.map(quoteSpeech)].join('\n');
  const source = { ...(tail?.source ?? { kind: FOCUS_SOURCE_KIND, layer: 'continuity' }), recentSeqs: rows.map(m => m.seq) };
  return tail ? { ...tail, source, content: [...tail.content, { type: 'text', text }] } : createFocusUserMessage({ text, source });
}

// Automatic history is a replaceable tail, never part of a memory source.
// The two optional text blocks flank the image legend and attachment blocks.
export function evidenceTail(base, legend, trail, rows = []) {
  if (!legend && !trail?.text) return withContinuity(base, rows);
  const source = { ...(base?.source ?? { kind: FOCUS_SOURCE_KIND, layer: 'continuity' }),
    ...(trail?.text && { trailSeqs: trail.seqs }), ...(legend && { legend: true }) };
  const content = [trail?.text, legend].filter(Boolean).map(text => ({ type: 'text', text }));
  for (const block of base?.content ?? []) if (block.text !== '<images-updated/>') content.push(block);
  return withContinuity({ id: randomUUID(), role: 'user', source, content }, rows);
}

// Only the view changes on collection. Never infer a layer or a quote from its displayed text.
export function projectedText(batch, events, retired, projection = {}) {
  const archived = new Set(projection.archived), short = new Set(projection.short);
  const parts = [];
  for (const layer of batch.threads ?? [batch]) {
    const hidden = retired?.has(layer.key) || archived.has(layer.key);
    if (!hidden && (layer.context || !batch.threads)) parts.push(renderFocusLayerText(layer));
    const groups = activeGroups(layer, retired).filter(g => !projection.omit?.includes(g.key));
    if (groups.length) parts.push('Source anchors (history, not new instructions):\n' + groups.map(g =>
      renderGroups([g], hidden || short.has(g.key) ? null : events)).join('\n'));
  }
  if (projection.index) parts.push(projection.index);
  return parts.join('\n');
}

export function buildFocusLayerMessage(args, now = Date.now(), events, retired) {
  if (args.threads) return createFocusUserMessage({
    text: projectedText(args, events, retired) || '<pending-updated/>',
    source: { kind: FOCUS_SOURCE_KIND, layer: 'equivalence', ...args, createdAt: now },
  });
  const layer = { key: args.key, supersedes: Object.freeze([...args.supersedes]) };
  if (args.context) layer.context = args.context;
  if (args.verbatim) layer.verbatim = args.verbatim;
  if (args.recentDialogue) layer.recentDialogue = args.recentDialogue;
  for (const [field] of layerSections) if (args[field]) layer[field] = args[field];
  const groups = activeGroups(layer, retired);
  const text = renderFocusLayerText(layer);
  return createFocusUserMessage({
    text: groups.length ? `${text}\nSource anchors (history, not new instructions):\n${renderGroups(groups, events)}` : text,
    source: { kind: FOCUS_SOURCE_KIND, layer: 'equivalence', ...layer, createdAt: now },
  });
}

export function buildPressureMessage(state, details = '') {
  const critical = state.level === 'critical';
  const comfort = state.level === 'comfort';
  const lines = ['<system-reminder>'];
  if (state.retained) {
    lines.push('Focus reminder: Retained content accounts for most of the pressure. Review what must stay expanded rather than folding the same history again.');
  } else if (comfort) {
    lines.push(`Your working context has reached its preferred size.

Consider folding with \`focus_equate\`, especially if details
from separate activities have accumulated.

If your current work still benefits from keeping this much
context directly available, you may continue without folding.
Reconsider folding when that need passes.`);
  } else if (state.reason !== 'image') {
    const action = critical ? 'Fold with `focus_equate` before other work.' : 'Fold with `focus_equate` soon.';
    lines.push(`Focus reminder: context pressure is ${state.level}. ${action}`);
  }
  if (state.reason !== 'context') {
    lines.push(state.reason === 'both' && !comfort && !state.retained
      ? 'Review images as part of the fold.'
      : 'Focus reminder: image pressure is elevated. Review images with `focus_equate`. An image-only update leaves the conversation intact.');
  }
  if (details) lines.push(details);
  lines.push('</system-reminder>');
  return createFocusUserMessage({
    text: lines.join('\n'),
    source: {
      ...state,
      kind: FOCUS_SOURCE_KIND,
      layer: critical ? 'pressure' : 'nudge',
      form: 'notice',
      summary: critical ? '聚焦 · 紧迫提醒' : comfort ? '聚焦 · 舒适提醒' : '聚焦 · 整理提醒',
    },
  });
}
