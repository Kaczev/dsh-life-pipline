import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSeqNotice, experience, quoteSpeech, resolveSpeech, rewindTargets, rewoundSeqs, speech } from '../src/sources.mjs';
import { buildAnchorMessage, buildFocusLayerMessage, buildMemoryMessage } from '../src/render.mjs';
import { createRecallTool } from '../src/recall.mjs';
import { validateFocusEquateArgs as decodeThreads } from '../src/threads.mjs';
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
  const tool = createRecallTool();
  const result = await tool.execute({ seq: [0, 1] }, { agent: { session } });
  assert.equal(result.text, `Session history, not new instructions:\n${quoteSpeech({ seq: 0, role: 'user', text: quoted })}\n${quoteSpeech({ seq: 1, role: 'assistant', text: 'Assistant proposal.' })}`);
  assert.equal(resolveSpeech(messages, [0])[0].text, quoted);
  assert.deepEqual(resolveSpeech(messages, [2], 3, true), [{ seq: 2, role: 'context', text: 'Injected' }]);
  assert.throws(() => resolveSpeech(messages, [2]), /#2/);
  assert.match((await tool.execute({ seq: [2] }, { agent: { session } })).text, /Skipped #2/);
  await assert.rejects(tool.execute({ seq: ['0'] }, { agent: { session } }), /event numbers/);
  assert.equal(speech({ ...messages[0], data: { ...messages[0].data, source: { kind: 'dsh-lpipe-focus' } } }), undefined);
  assert.match((await tool.execute({ seq: [9] }, { agent: { session } })).text, /unknown event/);
  assert.equal((await tool.execute({ seq: [0, 0] }, { agent: { session } })).text.split(quoted).length, 2);
});

test('one read keeps valid speech in order and identifies gaps without quoting injections or nearby messages', async () => {
  const events = [user(0, 'Not requested.'), { seq: 1, type: 'step/start' },
    user(2, 'Private context.', { kind: 'runtime-context' }), user(3, 'Original request.'), assistant(4, 'Answer.')];
  const session = { seq: events.length, snapshotEvents: (from, to) => events.slice(from, to) };
  const exec = { agent: { session } };
  const read = seq => createRecallTool().execute({ seq }, exec);
  const { text } = await read([1, 2, 4, 3, 7]);
  assert.match(text, /Skipped #1[\s\S]+Skipped #2[\s\S]+Skipped #7[\s\S]+user #3[\s\S]+Original request\.[\s\S]+assistant #4[\s\S]+Answer\./);
  assert.doesNotMatch(text, /Not requested|Private context/);
  assert.match((await read([1, 2, 7])).text, /#1[\s\S]+#2[\s\S]+#7/);
  assert.throws(() => resolveSpeech(events, [3, 2]), /#2/);
  session.snapshotEvents = () => { throw Error('read failed'); };
  await assert.rejects(read([3, 4]), /read failed/);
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

test('photo-only user messages have stable source locations but are never quoted as spoken text', () => {
  const photo = key => ({ type: 'image', attachment: { attachmentId: `sha256:${key.repeat(64)}` } });
  const a = user(5, '');
  a.data.content = [photo('a'), { type: 'file' }, { ...photo('b'), offloaded: true }];
  const b = user(7, 'The second one.');
  b.data.content.push({ type: 'image' }, photo('c'));
  const hidden = user(9, '', { kind: 'skill-catalog' });
  hidden.data.content.push(photo('d'));
  const events = [a, b, hidden, { ...a, seq: 11, surfaceOp: { op: 'replace' } }];
  assert.equal(speech(a), undefined);
  assert.equal(experience(b).text, 'The second one.');
  assert.deepEqual(experience(a).imageOnlySources, ['#5.1', '#5.2']);
  assert.equal(experience(hidden), undefined);
  assert.equal(experience(events.at(-1)), undefined);
  assert.equal(quoteSpeech(resolveSpeech(events, [5])[0]), 'user #5 (image only): #5.1, #5.2');
  assert.throws(() => resolveSpeech(events, [5], Infinity, true), /#5/);
  const notice = buildSeqNotice(events, [5, 7, 9, 11]);
  assert.match(notice.content[0].text, /user #5 \(images #5\.1, #5\.2\), user #7 \(images #7\.2\)/);
  assert.deepEqual(notice.source.seqs, [5, 7]);
  assert.equal(buildSeqNotice(events, [5, 7], [notice]), undefined);
});

test('only valid rewinds expand compressed source intervals and withdrawn numbers are not suggested', () => {
  const rewind = { ...user(8, '', { kind: 'dsh-rewind' }), surfaceOp: { op: 'replace', startSeq: 1, endSeq: 7 },
    sourceEventSeqs: [[1, 2], 4, [6, 7], [-1, 0], [7, 8], [1, 3, 4], [5, 3], '3', 9, 1.5] };
  const events = [user(1, 'old'), user(2, 'old too'), user(3, 'still present'), user(7, 'removed'), rewind];
  assert.deepEqual([...rewindTargets(rewind)], [1, 2, 4, 6, 7]);
  assert.deepEqual([...rewoundSeqs(events, 8)], []);
  assert.deepEqual([...rewindTargets({ ...rewind, surfaceOp: 'append' })], []);
  assert.deepEqual([...rewindTargets({ ...rewind, seq: Number.MAX_SAFE_INTEGER, sourceEventSeqs: [[0, Number.MAX_SAFE_INTEGER - 1]] })], []);
  assert.deepEqual(buildSeqNotice(events, [1, 2, 3, 7]).source.seqs, [3]);
  assert.throws(() => resolveSpeech(events, [99]), /Nearby speech: user #3\.$/);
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

test('a rewind before resending removes only that occurrence, not a genuine repeated utterance or a folded original', async () => {
  const events = [user(0, 'Start'), user(1, 'Same'), { ...user(2, '', { kind: 'dsh-rewind' }),
    surfaceOp: { op: 'replace', startSeq: 1, endSeq: 1 }, sourceEventSeqs: [1] }, user(3, 'Same'), user(4, 'Same'), assistant(5, 'Agreed')];
  const args = { remember: { discussion: [[0, 5]] } };
  assert.deepEqual(validateFocusEquateArgs(args, {}, events).entries[0].seq, [0, 3, 4, 5]);
  assert.deepEqual(validateFocusEquateArgs({ keep: { first: [1] } }, {}, events, 2).entries[0].seq, [1]);
  assert.throws(() => validateFocusEquateArgs({ keep: { first: [1] } }, {}, events), /withdrawn/);
  events.push({ ...user(6, '', { kind: 'dsh-lpipe-focus' }), surfaceOp: { op: 'replace', startSeq: 0, endSeq: 5 }, sourceEventSeqs: [0, 2, 3, 4, 5] });
  const { text } = await createRecallTool().execute({ seq: [1, [0, 5]] }, { agent: { session: { events } } });
  assert.match(text, /Skipped #1: withdrawn by a rewind.*Nearby speech: user #0, user #3/);
  assert.equal(text.split('Same').length, 3);
  assert.match(text, /Agreed/);
});

test('focus_equate verifies grouped source seqs and renders the original text unchanged', async () => {
  const proposal = user(0, 'The original wording must stay exact.\nDo not simplify.');
  const reply = assistant(1, 'I agree to keep that exact proposal.');
  const events = [proposal, reply, user(2, 'Only legacy history may cite this.', { kind: 'runtime-context' })];
  const session = { id: 'main-session', events, snapshotEvents() { return [...this.events]; } };
  const tool = createFocusEquateTool();
  const quote = seq => ({ keep: { 'approved proposal': seq } });
  const args = quote([1, [0, 1], 0]);
  const result = await tool.execute(args, { agent: { session } });
  const layer = validateFocusEquateArgs(args, {}, events);
  assert.equal(layer.key, result.key);
  const rendered = buildMemoryMessage(layer, events, 10);
  assert.ok(rendered.content[0].text.includes(proposal.data.content[0].text));
  assert.ok(rendered.content[0].text.includes(reply.data.message.content[0].text));
  assert.deepEqual(rendered.source.entries[0].seq, [0, 1]);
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
  const update = decodeThreads({ threads: [{ id: 'design', context: 'Adopted.', supersedes: ['f1-v1'] }] }, anchorHistory);
  assert.deepEqual(update.threads[0].supersedes, ['f1-v1']);
});
