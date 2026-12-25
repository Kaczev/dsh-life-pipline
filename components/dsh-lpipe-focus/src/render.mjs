import { randomUUID } from 'node:crypto';
import { quoteSpeech, resolveSpeech, speech } from './sources.mjs';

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
  return (layer.verbatim ?? []).map((group, i) => ({ key: `${layer.key}-v${i + 1}`, ...group }))
    .filter(group => !retired?.has(group.key));
}

function renderGroups(groups, events) {
  return groups.map(({ key, note, seq }) => {
    const title = `${key}: ${JSON.stringify(note)}`;
    if (!events) return `${title} — seq [${seq.join(', ')}]`;
    return `${title}\n${resolveSpeech(events, seq).map(quoteSpeech).join('\n')}`;
  }).join('\n');
}

export function buildAnchorMessage(groups) {
  return createFocusUserMessage({
    text: `Source anchors (focus_read):\n${renderGroups(groups)}`,
    source: { kind: FOCUS_SOURCE_KIND, layer: 'anchors', groups },
  });
}

export function buildFocusLayerMessage(args, now = Date.now(), events, retired) {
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

// Sequence numbers are assigned on commit. Only announce the last admitted
// step's original speech, never guess numbers for uncommitted input.
export function buildSeqNotice(events, nodes, incoming) {
  const noticeEvent = events.findLast(e => e.type === 'user/message' && e.data?.source?.kind === FOCUS_SOURCE_KIND && e.data.source.layer === 'seq');
  const notice = noticeEvent?.seq ?? -1;
  if (incoming.some(m => m.source?.kind === FOCUS_SOURCE_KIND && m.source.layer === 'seq')) return;
  const available = events.filter(event => event.seq > notice && nodes.includes(event.seq)).map(speech).filter(Boolean);
  const lastAssistant = available.findLastIndex(message => message.role === 'assistant');
  const currentUsers = available.slice(lastAssistant + 1).filter(message => message.role !== 'assistant');
  const messages = currentUsers.length ? [...(lastAssistant >= 0 ? [available[lastAssistant]] : []), ...currentUsers]
    : lastAssistant >= 0 ? [available[lastAssistant]] : [];
  if (!messages.length) return;
  return createFocusUserMessage({
    text: `<system-reminder>Previous step seq: ${messages.map(m => `${m.role} #${m.seq}`).join(', ')}.</system-reminder>`,
    source: { kind: FOCUS_SOURCE_KIND, layer: 'seq', form: 'notice', summary: '聚焦 · 发言序号', seqs: messages.map(message => message.seq) },
  });
}

export function buildPressureMessage(state) {
  const critical = state.level === 'critical';
  const subject = state.reason === 'both' ? 'context and image' : state.reason;
  const action = critical ? 'Call `focus_equate` before other work.' : 'Fold with `focus_equate` soon.';
  return createFocusUserMessage({
    text: `<system-reminder>\nFocus reminder: ${subject} pressure is ${state.level}. ${action}\n</system-reminder>`,
    source: {
      ...state,
      kind: FOCUS_SOURCE_KIND,
      layer: critical ? 'pressure' : 'nudge',
      form: 'notice',
      summary: critical ? '聚焦 · 紧迫提醒' : '聚焦 · 整理提醒',
    },
  });
}
