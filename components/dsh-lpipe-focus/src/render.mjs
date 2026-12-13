import { randomUUID } from 'node:crypto';

export const FOCUS_SOURCE_KIND = 'dsh-lpipe-focus';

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
  if (layer.supersedes.length) sections.unshift(`Supersedes: ${layer.supersedes.join(', ')}`);
  return [`<equivalence key="${layer.key}" source="model-history">`, sections.join('\n\n'), '</equivalence>'].join('\n');
}

export function buildFocusLayerMessage(args, now = Date.now()) {
  const layer = { key: args.key, supersedes: Object.freeze([...args.supersedes]) };
  if (args.context) layer.context = args.context;
  for (const [field] of layerSections) if (args[field]) layer[field] = args[field];
  return createFocusUserMessage({
    text: renderFocusLayerText(layer),
    source: { kind: FOCUS_SOURCE_KIND, layer: 'equivalence', ...layer, createdAt: now },
  });
}

export function buildPressureMessage() {
  return createFocusUserMessage({
    text: '<system-reminder>\nContext has reached the size threshold.\n</system-reminder>',
    source: { kind: FOCUS_SOURCE_KIND, layer: 'pressure', form: 'notice', summary: '聚焦 · 上下文空间提醒' },
  });
}

export function buildNudgeMessage() {
  return createFocusUserMessage({
    text: '<system-reminder>\nUnfolded context has reached the reminder threshold.\n</system-reminder>',
    source: {
      kind: FOCUS_SOURCE_KIND,
      layer: 'nudge',
      form: 'notice',
      summary: '聚焦 · 整理提醒',
    },
  });
}
