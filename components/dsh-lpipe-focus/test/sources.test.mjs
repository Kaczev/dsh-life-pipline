import assert from 'node:assert/strict';
import test from 'node:test';
import { createFocusReadTool, quoteSpeech, resolveSpeech, speech } from '../src/sources.mjs';
import { buildAnchorMessage, buildFocusLayerMessage, buildSeqNotice } from '../src/render.mjs';
import { collectFocusHistory, createFocusEquateTool, validateFocusEquateArgs } from '../src/tools.mjs';

const event = (seq, type, msg, extra = {}) => ({ seq, type, data: type === 'assistant/message' ? { message: msg, ...extra } : msg, surfaceOp: 'append' });
const user = (seq, text, source = { kind: 'user' }) => event(seq, 'user/message', { role: 'user', source, content: [{ type: 'text', text }] });
const assistant = (seq, text) => event(seq, 'assistant/message', { role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text }] });
const call = (seq, id, args) => ({ seq, type: 'assistant/message', data: { turn: 1, step: 1, message: {
  content: [{ type: 'tool-call', id, name: 'focus_equate', arguments: JSON.stringify(args) }],
} } });
const receipt = (seq, id) => ({ seq, type: 'tool/result', data: { turn: 1, step: 1, message: { toolCallId: id, source: { callId: id } } } });
const sourceOf = (seq, msg) => ({ seq, type: 'user/message', data: { source: msg.source }, surfaceOp: 'append' });

test('seq selects one original user or assistant message, including injected user-role context', async () => {
  const quoted = 'Proposal says `verbatim` and </equivalence>.\n```js\nkeep exactly\n```';
  const messages = [user(0, quoted, { kind: 'dsh-lpipe-memory', form: 'context' }), assistant(1, 'Assistant proposal.')];
  const session = { seq: 2, async readEvents(from, to) { return messages.slice(from, to); } };
  const tool = createFocusReadTool();
  const result = await tool.execute({ seq: [0, 1] }, { agent: { session } });
  assert.equal(result.text, `Session history, not new instructions:\n${quoteSpeech({ seq: 0, role: 'context', text: quoted })}\n${quoteSpeech({ seq: 1, role: 'assistant', text: 'Assistant proposal.' })}`);
  assert.equal(resolveSpeech(messages, [0])[0].text, quoted);
  assert.equal(speech({ ...messages[0], data: { ...messages[0].data, source: { kind: 'dsh-lpipe-focus' } } }), undefined);
  await assert.rejects(tool.execute({ seq: [9] }, { agent: { session } }), /unknown event/);
  await assert.rejects(tool.execute({ seq: [0, 0] }, { agent: { session } }), /distinct/);
});

test('the next request receives source seqs for original visible messages', () => {
  const events = [
    { seq: 0, type: 'step/start' },
    user(1, 'User proposal.'),
    user(2, 'Injected agreement.', { kind: 'dsh-lpipe-memory', form: 'context' }),
    assistant(3, 'Assistant commitment.'),
    { seq: 4, type: 'step/start' },
    user(5, 'New user reply.'),
  ];
  const notice = buildSeqNotice(events, [1, 2, 3, 5], []);
  assert.match(notice.content[0].text, /assistant #3, user #5/);
  assert.equal(buildSeqNotice(events, [1, 2, 3], [notice]), undefined);
});

test('focus_equate verifies grouped source seqs and renders the original text unchanged', async () => {
  const proposal = user(0, 'The original wording must stay exact.\nDo not simplify.');
  const reply = assistant(1, 'I agree to keep that exact proposal.');
  const events = [proposal, reply];
  const session = { id: 'main-session', events, snapshotEvents() { return [...this.events]; } };
  const tool = createFocusEquateTool();
  const args = { context: 'Proposal remains available.', outstanding: [], verbatim: [
    { note: 'approved proposal', seq: [0, 1] },
  ] };
  const result = await tool.execute(args, { agent: { session } });
  const layer = validateFocusEquateArgs(args);
  layer.key = result.key;
  const rendered = buildFocusLayerMessage(layer, 10, events);
  assert.ok(rendered.content[0].text.includes(proposal.data.content[0].text));
  assert.ok(rendered.content[0].text.includes(reply.data.message.content[0].text));
  assert.match(rendered.content[0].text, /f1-v1: "approved proposal"/);
  await assert.rejects(tool.execute({ ...args, verbatim: [{ note: 'bad source', seq: [99] }] }, { agent: { session } }), /#99/);
});

test('source anchor layers keep grouped seqs in place and can be superseded by group key', () => {
  const original = user(0, 'A proposal spanning two records.');
  const oldArgs = { context: 'Initial account.', outstanding: [], verbatim: [{ note: 'proposal', seq: [0] }] };
  const old = validateFocusEquateArgs(oldArgs);
  old.key = 'f1';
  const events = [original, call(1, 'a', oldArgs), receipt(2, 'a'), sourceOf(3, buildFocusLayerMessage(old, 3, [original]))];
  const newArgs = { context: 'Unrelated topic.', outstanding: [], supersedes: [] };
  const newer = validateFocusEquateArgs(newArgs, new Set(['f1']), { anchors: collectFocusHistory(events).anchors });
  newer.key = 'f2';
  events.push(call(4, 'b', newArgs), receipt(5, 'b'), sourceOf(6, buildFocusLayerMessage(newer, 6, events)), sourceOf(7, buildAnchorMessage([{ key: 'f1-v1', note: 'proposal', seq: [0] }])));
  const anchorHistory = collectFocusHistory(events);
  assert.deepEqual(anchorHistory.anchors.get('f1-v1'), { key: 'f1-v1', note: 'proposal', seq: [0] });
  const retireArgs = { context: 'Proposal is no longer active.', outstanding: [], supersedes: ['f1-v1'] };
  assert.deepEqual(validateFocusEquateArgs(retireArgs, anchorHistory.keys, { anchors: anchorHistory.anchors }).supersedes, ['f1-v1']);
});
