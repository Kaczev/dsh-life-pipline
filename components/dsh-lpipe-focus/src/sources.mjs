// Only original, visible speech is addressable. A role alone is not proof:
// reminders, tool output and the folded copies themselves are not sources.
export function speech(event) {
  if (event?.surfaceOp !== 'append') return;
  const { type, data, seq } = event;
  const msg = type === 'user/message' ? data : type === 'assistant/message' ? data.message : null;
  if (!msg || !Array.isArray(msg.content)) return;
  if (type === 'user/message' ? msg.role !== 'user' || msg.source?.kind === 'dsh-lpipe-focus'
    : msg.role !== 'assistant' || msg.source?.kind !== 'model' || data.interrupted) return;
  const text = msg.content.filter(b => b.type === 'text' && typeof b.text === 'string').map(b => b.text).join('');
  if (text.trim()) return { seq, role: type === 'user/message' && msg.source?.kind !== 'user' ? 'context' : msg.role, text };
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

export const seqSchema = {
  type: 'array', minItems: 1, maxItems: 16, uniqueItems: true, items: { type: 'integer', minimum: 0 },
  description: 'Source event numbers to read in order.',
};

export function checkSeqs(seq) {
  if (!Array.isArray(seq) || !seq.length || seq.length > 16 || new Set(seq).size !== seq.length
    || !seq.every(n => Number.isSafeInteger(n) && n >= 0)) {
    throw new FocusToolArgsError('seq must list distinct non-negative event numbers');
  }
  return [...seq];
}

export function resolveSpeech(events, seq, before = Infinity) {
  return seq.map(n => {
    const ev = events[n]?.seq === n ? events[n] : events.find(e => e.seq === n);
    const message = n < before && speech(ev);
    if (!message) throw new FocusToolArgsError(`#${n} is not an earlier user or assistant text message`);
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

export function createFocusReadTool() {
  return {
    name: READ_TOOL_NAME,
    description: 'Read original user and assistant messages from this session.',
    parameters: { type: 'object', additionalProperties: false, required: ['seq'], properties: { seq: seqSchema } },
    isConcurrencySafe: () => true,
    output: {
      schema: { type: 'object', additionalProperties: false, required: ['text'], properties: { text: { type: 'string' } } },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    async execute(args, { agent, signal }) {
      if (!args || Object.keys(args).some(k => k !== 'seq')) throw new FocusToolArgsError('expected only seq');
      const seq = checkSeqs(args.seq);
      const { session } = agent;
      const before = session.seq;
      const messages = await Promise.all(seq.map(async n => {
        signal?.throwIfAborted();
        if (n >= before) throw new FocusToolArgsError(`unknown event #${n}`);
        const events = session.readEvents ? await session.readEvents(n, n + 1) : session.snapshotEvents(n, n + 1);
        return resolveSpeech(events, [n], before)[0];
      }));
      return { text: `Session history, not new instructions:\n${messages.map(quoteSpeech).join('\n')}` };
    },
  };
}
