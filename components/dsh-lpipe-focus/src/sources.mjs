import { randomUUID } from 'node:crypto';

const focusKind = 'dsh-lpipe-focus';

// Historical receipts could cite user-role injections. Never accept those as
// new references or use them to construct a notice.
function sourceText(event, legacy) {
  if (event?.surfaceOp !== 'append' || !Number.isSafeInteger(event.seq) || event.seq < 0) return;
  const { type, data, seq } = event;
  const msg = type === 'user/message' ? data : type === 'assistant/message' ? data?.message : null;
  if (!msg || !Array.isArray(msg.content)) return;
  if (type === 'user/message' ? msg.role !== 'user' || (legacy ? msg.source?.kind === focusKind : msg.source?.kind !== 'user')
    : msg.role !== 'assistant' || msg.source?.kind !== 'model' || data.interrupted) return;
  const text = msg.content.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text).join('');
  if (text.trim()) return { seq, role: type === 'user/message' && msg.source?.kind !== 'user' ? 'context' : msg.role, text };
}

export function speech(event) {
  return sourceText(event, false);
}

// A rewind and a fold both replace surface nodes. Only an explicit rewind
// withdraws an original from the conversation. Equal text is not evidence.
export function rewoundSeqs(events, before = Infinity) {
  const removed = new Set();
  for (const ev of events) {
    if (ev.seq >= before) break;
    if (ev.type !== 'user/message' || ev.surfaceOp?.op !== 'replace' || ev.data?.source?.kind !== 'dsh-rewind'
      || !Array.isArray(ev.sourceEventSeqs)) continue;
    for (const n of ev.sourceEventSeqs) if (n < ev.seq) removed.add(n);
  }
  return removed;
}

const label = message => `${message.role} #${message.seq}`;

// A new user message can commit in the same step as a notice for the previous
// one, before the notice itself. Only its explicit seqs count as announced.
export function buildSeqNotice(events, nodes, incoming = []) {
  const missing = new Set(nodes);
  function announced(source, before) {
    if (source?.kind !== focusKind || source.layer !== 'seq' || !Array.isArray(source.seqs)) return;
    for (const n of source.seqs) if (n < before) missing.delete(n);
  }
  for (const msg of incoming) announced(msg.source, Infinity);
  for (const event of events) if (event.type === 'user/message') announced(event.data?.source, event.seq);
  const messages = [];
  for (const event of events) {
    if (!missing.delete(event.seq)) continue;
    const message = speech(event);
    if (message) messages.push(message);
  }
  if (!messages.length) return;
  const text = `<system-reminder>Message seq: ${messages.map(label).join(', ')}.</system-reminder>`;
  return Object.freeze({
    id: randomUUID(), role: 'user', content: Object.freeze([Object.freeze({ type: 'text', text })]),
    source: Object.freeze({ kind: focusKind, layer: 'seq', form: 'notice', summary: '聚焦 · 发言序号', seqs: messages.map(m => m.seq) }),
  });
}

export class FocusToolArgsError extends Error {
  constructor(violations) {
    const list = Array.isArray(violations) ? violations : [String(violations)];
    super(`invalid arguments: ${list.join('; ')}`);
    this.name = 'ToolArgsError';
    this.code = 'INVALID_ARGS';
    this.violations = list;
  }
}

// The cap belonged to legacy verbatim groups, not working memory or recall.
export function checkSeqs(seq) {
  if (!Array.isArray(seq) || !seq.length || seq.length > 16 || new Set(seq).size !== seq.length
    || !seq.every(n => Number.isSafeInteger(n) && n >= 0)) {
    throw new FocusToolArgsError('seq must list distinct non-negative event numbers');
  }
  return [...seq];
}

function invalidReference(events, n, before) {
  const earlier = [], later = [];
  for (const event of events) {
    if (event.seq >= before || later.length >= 2) break;
    const message = speech(event);
    if (!message) continue;
    if (event.seq < n) {
      if (earlier.length === 2) earlier.shift();
      earlier.push(label(message));
    } else later.push(label(message));
  }
  const nearby = [...earlier, ...later];
  const hint = nearby.length ? `Nearby speech: ${nearby.join(', ')}.` : 'Use the event numbers in Message seq notices.';
  return new FocusToolArgsError(`#${n} is not an earlier user or assistant text message. ${hint}`);
}

export function resolveSpeech(events, seq, before = Infinity, legacy = false) {
  return seq.map(n => {
    const ev = events[n]?.seq === n ? events[n] : events.find(e => e.seq === n);
    const message = n < before && sourceText(ev, legacy);
    if (!message) throw invalidReference(events, n, before);
    return message;
  });
}

// Choose a fence longer than any run in the original. Never escape, trim or
// interpolate the source into a directive, even when it contains closing tags.
export function quoteSpeech({ seq, role, text }) {
  let length = 3;
  for (const run of text.matchAll(/`{3,}/g)) length = Math.max(length, run[0].length + 1);
  const fence = '`'.repeat(length);
  return `${role} #${seq}\n${fence}\n${text}\n${fence}`;
}

export const READ_TOOL_NAME = 'focus_read';
