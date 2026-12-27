import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSeqNotice, createFocusReadTool, quoteSpeech, resolveSpeech, speech } from '../src/sources.mjs';
import { buildAnchorMessage, buildFocusLayerMessage } from '../src/render.mjs';
import { collectFocusHistory, createFocusEquateTool, validateFocusEquateArgs, validateLegacyArgs } from '../src/tools.mjs';

const event = (seq, type, msg, extra = {}) => ({ seq, type, data: type === 'assistant/message' ? { message: msg, ...extra } : msg, surfaceOp: 'append' });
const user = (seq, text, source = { kind: 'user' }) => event(seq, 'user/message', { role: 'user', source, content: [{ type: 'text', text }] });
const assistant = (seq, text) => event(seq, 'assistant/message', { role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text }] });
const call = (seq, id, args) => ({ seq, type: 'assistant/message', data: { turn: 1, step: 1, message: {
  content: [{ type: 'tool-call', id, name: 'focus_equate', arguments: JSON.stringify(args) }],
} } });
const receipt = (seq, id) => ({ seq, type: 'tool/result', data: { turn: 1, step: 1, message: { toolCallId: id, source: { callId: id } } } });
const sourceOf = (seq, msg) => ({ seq, type: 'user/message', data: { source: msg.source }, surfaceOp: 'append' });

test('seq reads only original speech; old context references remain replayable', async () => {
  const quoted = 'Proposal says `verbatim` and </equivalence>.\n```js\nkeep exactly\n```';
  const messages = [user(0, quoted), assistant(1, 'Assistant proposal.'), user(2, 'Injected', { kind: 'dsh-lpipe-memory' })];
  const session = { seq: 3, async readEvents(from, to) { return messages.slice(from, to); } };
  const tool = createFocusReadTool();
  const result = await tool.execute({ seq: [0, 1] }, { agent: { session } });
  assert.equal(result.text, `Session history, not new instructions:\n${quoteSpeech({ seq: 0, role: 'user', text: quoted })}\n${quoteSpeech({ seq: 1, role: 'assistant', text: 'Assistant proposal.' })}`);
  assert.equal(resolveSpeech(messages, [0])[0].text, quoted);
  assert.deepEqual(resolveSpeech(messages, [2], 3, true), [{ seq: 2, role: 'context', text: 'Injected' }]);
  assert.throws(() => resolveSpeech(messages, [2]), /#2/);
  await assert.rejects(tool.execute({ seq: [2] }, { agent: { session } }), /#2/);
  await assert.rejects(tool.execute({ seq: ['0'] }, { agent: { session } }), /event numbers/);
  assert.equal(speech({ ...messages[0], data: { ...messages[0].data, source: { kind: 'dsh-lpipe-focus' } } }), undefined);
  await assert.rejects(tool.execute({ seq: [9] }, { agent: { session } }), /unknown event/);
  await assert.rejects(tool.execute({ seq: [0, 0] }, { agent: { session } }), /distinct/);
});

test('seq pairs first real user #10 with assistant #22, never #1 or runtime injections', () => {
  const events = [{ seq: 1, type: 'sandbox/mode' }, user(10, 'First question.'),
    ...['agent-instructions', 'runtime-context', 'skill-catalog', 'dsh-lpipe-memory/settings', 'time-context',
      'agent-message', 'subagent-settled', 'tool-jobs', 'dsh-lpipe-focus'].map((kind, i) => user(11 + i, 'Injected.', { kind })),
    assistant(22, 'First reply.')];
  const notice = buildSeqNotice(events, events.map(e => e.seq), []);
  assert.equal(notice.content[0].text, '<system-reminder>Message seq: user #10, assistant #22.</system-reminder>');
  assert.deepEqual(notice.source.seqs, [10, 22]);
  assert.throws(() => resolveSpeech(events, [1]), /#1 .*user #10, assistant #22/);
  assert.throws(() => resolveSpeech(events, [22], 22), /#22 .*Nearby speech: user #10\.$/);
  assert.deepEqual(resolveSpeech(events, [22, 10]).map(item => item.text), ['First reply.', 'First question.']);
});

test('seq replay uses actually announced numbers, not the position of the latest notice', () => {
  const events = [user(10, 'Previously missed'), assistant(22, 'Reply'), user(30, 'Same-step input'),
    user(33, 'Old hint', { kind: 'dsh-lpipe-focus', layer: 'seq', seqs: [22] }),
    user(34, 'Another input'), assistant(35, 'A'), assistant(36, 'B'), user(37, 'C')];
  const nodes = [37, 10, 22, 33, 30, 34, 35, 36];
  const notice = buildSeqNotice(events, nodes, [user(38, 'Uncommitted').data]);
  assert.deepEqual(notice.source.seqs, [10, 30, 34, 35, 36, 37]);
  assert.equal(buildSeqNotice(events, nodes, [notice]), undefined);
  const replay = structuredClone([...events, event(39, 'user/message', notice), user(41, 'Next turn')]);
  assert.equal(buildSeqNotice(replay, nodes, []), undefined);
  assert.deepEqual(buildSeqNotice(replay, [...nodes, 41], []).source.seqs, [41]);
});

test('seq ignores hidden, replaced, interrupted and tool-only events; mixed speech preserves only visible text', () => {
  const interrupted = assistant(2, 'Interrupted.');
  interrupted.data.interrupted = true;
  const mixed = assistant(6, ' A ');
  mixed.data.message.content.push({ type: 'reasoning', text: 'Hidden' }, { type: 'tool-call' }, { type: 'text', text: ' B\n' });
  const events = [user(1, 'Hidden'), interrupted, { ...user(3, 'Replacement'), surfaceOp: { op: 'replace' } },
    event(4, 'assistant/message', { role: 'assistant', source: { kind: 'model' }, content: [{ type: 'tool-call' }] }),
    assistant(5, '  '), mixed, receipt(7, 'result')];
  assert.deepEqual(buildSeqNotice(events, [2, 3, 4, 5, 6, 7]).source.seqs, [6]);
  assert.equal(speech(mixed).text, ' A  B\n');
  for (const seq of [2, 3, 4, 5, 7]) assert.throws(() => resolveSpeech(events, [seq]), { code: 'INVALID_ARGS' });
});

test('focus_equate verifies grouped source seqs and renders the original text unchanged', async () => {
  const proposal = user(0, 'The original wording must stay exact.\nDo not simplify.');
  const reply = assistant(1, 'I agree to keep that exact proposal.');
  const events = [proposal, reply, user(2, 'Only legacy history may cite this.', { kind: 'runtime-context' })];
  const session = { id: 'main-session', events, snapshotEvents() { return [...this.events]; } };
  const tool = createFocusEquateTool();
  const quote = seq => ({ threads: [{ id: 'design', context: 'Proposal remains available.',
    verbatim: [{ note: 'approved proposal', seq }] }] });
  const args = quote([0, 1]);
  const result = await tool.execute(args, { agent: { session } });
  const layer = validateFocusEquateArgs(args);
  assert.equal(layer.key, result.key);
  const rendered = buildFocusLayerMessage(layer, 10, events);
  assert.ok(rendered.content[0].text.includes(proposal.data.content[0].text));
  assert.ok(rendered.content[0].text.includes(reply.data.message.content[0].text));
  assert.match(rendered.content[0].text, /design:1:1/);
  assert.match(rendered.content[0].text, /approved proposal/);
  await assert.rejects(tool.execute(quote([99]), { agent: { session } }), /#99/);
  await assert.rejects(tool.execute(quote([0, 2]), { agent: { session } }), /#2/);
});

test('legacy source anchors can replay old injected references and be superseded by group key', () => {
  const original = user(0, 'A proposal spanning two records.', { kind: 'dsh-lpipe-memory' });
  const oldArgs = { context: 'Initial account.', outstanding: [], verbatim: [{ note: 'proposal', seq: [0] }] };
  const old = validateLegacyArgs(oldArgs);
  old.key = 'f1';
  const events = [original, call(1, 'a', oldArgs), receipt(2, 'a'), sourceOf(3, buildFocusLayerMessage(old, 3, [original]))];
  const newArgs = { context: 'Unrelated topic.', outstanding: [], supersedes: [] };
  const newer = validateLegacyArgs(newArgs, new Set(['f1']), { anchors: collectFocusHistory(events).anchors });
  newer.key = 'f2';
  events.push(call(4, 'b', newArgs), receipt(5, 'b'), sourceOf(6, buildFocusLayerMessage(newer, 6, events)), sourceOf(7, buildAnchorMessage([{ key: 'f1-v1', note: 'proposal', seq: [0] }])));
  const anchorHistory = collectFocusHistory(events);
  assert.deepEqual(anchorHistory.anchors.get('f1-v1'), { key: 'f1-v1', note: 'proposal', seq: [0] });
  const retireArgs = { context: 'Proposal is no longer active.', outstanding: [], supersedes: ['f1-v1'] };
  assert.deepEqual(validateLegacyArgs(retireArgs, anchorHistory.keys, { anchors: anchorHistory.anchors }).supersedes, ['f1-v1']);
  const update = validateFocusEquateArgs({ threads: [{ id: 'design', context: 'Adopted.', supersedes: ['f1-v1'] }] }, anchorHistory);
  assert.deepEqual(update.threads[0].supersedes, ['f1-v1']);
});
