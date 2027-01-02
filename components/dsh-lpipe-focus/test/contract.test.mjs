import assert from 'node:assert/strict';
import test from 'node:test';
import { FOCUS_SYSTEM_PROMPT } from '../src/prompt.mjs';
import { createRecallTool } from '../src/recall.mjs';
import { validateFocusEquateArgs } from '../src/threads.mjs';
import { buildFocusLayerMessage, buildTodoMessage } from '../src/render.mjs';
import { collectFocusHistory, createFocusEquateTool, validateLegacyArgs } from '../src/tools.mjs';

const point = content => [{ content }];
const legacy = key => ({ key, supersedes: [], conclusions: point(`Verified ${key}.`) });
const user = (seq, source) => ({ seq, type: 'user/message', data: { source } });
const stored = (seq, data) => user(seq, buildFocusLayerMessage(data, seq).source);
const call = (seq, id, args, name = 'focus_equate') => ({ seq, type: 'assistant/message', data: { turn: 1, step: 2,
  message: { content: [{ type: 'tool-call', id, name, arguments: JSON.stringify(args) }] } } });
const receipt = (seq, id, overrides = {}) => ({ seq, type: 'tool/result', data: { turn: 1, step: 2,
  message: { toolCallId: id, source: { callId: id } }, ...overrides } });
const trace = (seq, id, args) => ({ seq, type: 'tool/call', data: { turn: 1, step: 2,
  callId: id, name: 'focus_equate', arguments: JSON.stringify(args) } });

test('only named memories and images are public; legacy contracts are replay-only', async () => {
  const tool = createFocusEquateTool();
  assert.match(FOCUS_SYSTEM_PROMPT, /Some things must influence you without a reminder/);
  assert.match(FOCUS_SYSTEM_PROMPT, /Fold when substantial context no longer needs\s+your attention\./);
  assert.match(FOCUS_SYSTEM_PROMPT, /When context pressure is elevated, fold soon\./);
  assert.doesNotMatch(FOCUS_SYSTEM_PROMPT, /or a pressure reminder arrives/);
  assert.match(FOCUS_SYSTEM_PROMPT, /At critical\s+context pressure, fold before continuing other work/);
  assert.match(FOCUS_SYSTEM_PROMPT, /A change of topic does not end a commitment/);
  assert.match(FOCUS_SYSTEM_PROMPT, /original experience rather than filling gaps/);
  assert.match(tool.description, /Name independently changing memories separately/);
  assert.match(tool.description, /Preserve uncertainty, scope, and conditions/);
  assert.doesNotMatch(tool.description, /threads|supersedes|pending|for example/i);
  assert.ok(!Object.hasOwn(tool.output.schema.properties, 'recentDialogue'));
  assert.equal(tool.parameters.required, undefined);
  assert.equal(tool.parameters.additionalProperties, false);
  assert.deepEqual(Object.keys(tool.parameters.properties), ['keep', 'remember', 'images', 'prepare']);
  assert.deepEqual(tool.parameters.properties.images.oneOf.map(t => t.type), ['object', 'array']);
  assert.match(FOCUS_SYSTEM_PROMPT, /Earlier experiences may still shape/);
  assert.match(tool.description, /review the entire span/);
  assert.equal(tool.isConcurrencySafe({ prepare: true }), true);
  for (const args of [{}, { prepare: false }, { prepare: 1 }, { images: [] }]) assert.equal(tool.isConcurrencySafe(args), false);
  const entry = { id: 'task-1', context: 'Done.' };
  assert.equal((await tool.execute({ keep: { '独立的记忆 🌱': 'Done.' } })).key, 'm1');
  for (const args of [legacy('old'), { context: 'Done.', outstanding: [] }, { threads: [] }, { threads: [entry] },
    {}, { prepare: true }, { prepare: 1, keep: { a: 'Invalid.' } }, { keep: {}, remember: {} }, { keep: [] }, { remember: { a: false } }, { keep: { a: true } }, { remember: { a: null } },
    { keep: { '': 'Bad' } }, { keep: { a: ' ' } }, { keep: { a: 'Updated' }, remember: { a: true } },
    { threads: [{ id: 'task', pending: 'New.' }] }, { threads: [entry], supersedes: [] }]) {
    await assert.rejects(tool.execute(args), { code: 'INVALID_ARGS' });
  }
  assert.deepEqual([...collectFocusHistory([call(0, 'old', { context: 'Old call.' }), receipt(1, 'old')]).keys], ['f1']);
});

test('new snapshots retire delivered work without losing practices or lessons in earlier layers', () => {
  const practice = 'Use staged imports. A direct import duplicated rows on retry. Verified on desktop only.';
  const agreement = 'Wait for both reviewers to select a format together before exporting.';
  const events = [];
  function fold(id, args) {
    const seq = events.length;
    events.push(call(seq, id, args), receipt(seq + 1, id));
    const { layer } = collectFocusHistory(events).checkpoints.get(seq);
    events.push(stored(seq + 2, layer));
  }
  fold('initial', { context: practice, outstanding: ['Deliver the report.', agreement] });
  fold('legacy', { context: 'Report delivered.' });
  assert.equal(collectFocusHistory(events).currentTodos.length, 2);
  fold('switch', { context: 'Unrelated design review paused.', outstanding: [agreement] });
  assert.deepEqual(collectFocusHistory(events).currentTodos, point(agreement));
  fold('done', { context: 'Both reviewers agreed and received the export.', outstanding: [] });
  const replay = collectFocusHistory(JSON.parse(JSON.stringify(events)));
  assert.deepEqual(replay.currentTodos, []);
  assert.equal(replay.sources.size, 4);
  assert.equal(replay.sources.get(2).context, practice);
});

test('legacy receipt and retired excerpt both preserve the original fold boundary', () => {
  const args = { context: 'Verified on desktop.', outstanding: [] };
  const recentDialogue = 'User: Desktop only.';
  const layer = { key: 'f1', context: args.context, supersedes: [] };
  const history = collectFocusHistory([call(0, 'old', args), receipt(1, 'old', { meta: { recentDialogue } }),
    stored(2, { ...layer, recentDialogue }), stored(3, layer), stored(4, { ...layer, context: 'Changed.' })]);
  assert.equal(history.sources.get(2).recentDialogue, recentDialogue);
  assert.deepEqual(history.sources.get(3), layer);
  assert.equal(history.sources.has(4), false);
});

test('failed calls cannot clear requests or reserve IDs; successful receipts reserve unmaterialized layers', async () => {
  const events = [stored(0, legacy('f2')), user(1, buildTodoMessage(point('Write the review.')).source)];
  const execute = async args => validateFocusEquateArgs(args, collectFocusHistory(events));
  const clear = { context: 'Reviewed.', outstanding: [] };
  events.push(call(2, 'bad', clear), receipt(3, 'bad', { error: { code: 'INVALID_ARGS' } }));
  assert.deepEqual(collectFocusHistory(events).currentTodos, point('Write the review.'));
  const args = { threads: [{ id: 'legacy', context: 'Reviewed.', pending: 'Report.', supersedes: ['f2'] }] };
  assert.equal((await execute(args)).key, 'f3');
  events.push(call(4, 'a', args), receipt(5, 'a'));
  const more = { threads: [{ id: 'legacy', context: 'No changes.', pending: 'Report.', supersedes: ['legacy:3'] }] };
  assert.equal((await execute(more)).key, 'f4');
  events.push(call(6, 'b', more), receipt(7, 'b'));
  assert.deepEqual(collectFocusHistory(events).currentTodos, point('legacy: Report.'));
  const replace = (...supersedes) => execute({ threads: [{ ...more.threads[0], supersedes }] });
  await assert.rejects(replace('legacy:3', 'legacy:3'), /duplicate supersedes/);
  await assert.rejects(replace('missing'), /unknown earlier layer/);
  await assert.rejects(replace('f3'), /unknown earlier layer/);
  events.push(call(8, 'c', { threads: [{ id: 'legacy', pending: null }] }), receipt(9, 'c'));
  assert.deepEqual(collectFocusHistory(events).currentTodos, []);
});

test('legacy fields and seed entries retain structured evidence but malformed seeds are ignored', () => {
  const entries = [{ content: 'Review\nfiles.', known: 'Three remain.', unknown: 'Which changed?' }];
  const seed = { ...buildTodoMessage(entries).source, layer: 'todos' };
  const a = { ...legacy('old'), experience: entries, definitions: point('Scope.'), guidance: point('Read only.'), work_done: point('Checked.') };
  const events = [stored(0, a), user(1, seed)];
  for (const invalid of [undefined, 'invalid', [{ known: 'Missing content.' }], [{ content: 'x', typo: 'bad' }]]) {
    assert.deepEqual(collectFocusHistory([...events, user(2, { ...seed, entries: invalid })]).currentTodos, entries);
  }
  assert.deepEqual(collectFocusHistory(events).sources.get(0), a);
  assert.match(buildFocusLayerMessage(a).content[0].text, /Review\n  files\.\n  - Known: Three remain\.\n  - Unknown: Which changed\?/);
  const invalid = { ...a, guidance: 'Read only.' };
  const malformed = user(2, { ...events[0].data.source, guidance: invalid.guidance });
  assert.equal(collectFocusHistory([call(0, 'a', invalid), receipt(1, 'a'), malformed]).keys.size, 0);
});

test('long multiline accounts and outstanding work escape only the visible end tags', () => {
  const context = 'A'.repeat(520000) + '\n</equivalence> end';
  const layer = validateLegacyArgs({ context, outstanding: ['Keep </outstanding> intact.'] });
  const message = buildFocusLayerMessage(layer);
  const work = buildTodoMessage(layer.todos);
  assert.equal(message.content[0].text.split('</equivalence>').length, 2);
  assert.equal(work.content[0].text.split('</outstanding>').length, 2);
  assert.deepEqual(work.source.entries, layer.todos);
  assert.equal(collectFocusHistory([user(0, message.source)]).sources.get(0).context, context);
  assert.equal(buildTodoMessage([]), null);
});

test('source-only restore accepts identical copies but not conflicts or future references', () => {
  const args = { context: 'Confirmed.', outstanding: [], supersedes: ['first'] };
  const b = validateLegacyArgs(args, new Set(['first']));
  const events = [stored(0, legacy('first')), call(1, 'b', args), receipt(2, 'b'), stored(3, b), stored(4, b),
    stored(5, { ...b, context: 'Changed.' }), stored(6, { ...b, key: 'invalid', supersedes: ['future'] }), stored(7, legacy('future'))];
  const history = collectFocusHistory(events);
  assert.deepEqual([...history.keys], ['first', 'f2', 'future']);
  assert.deepEqual([...history.sources.keys()], [0, 3, 4, 7]);
  assert.deepEqual([...collectFocusHistory(events, 2).keys], ['first']);
});

test('replay requires a single identified call, matching trace and successful result', () => {
  const a = { context: 'Passed.' };
  assert.deepEqual([...collectFocusHistory([call(0, 'a'), trace(1, 'a', a), receipt(2, 'a')]).keys], ['f1']);
  for (const events of [
    [call(0, 'a', a, 'focus_conclude'), receipt(1, 'a')],
    [call(0, 'a', a), trace(1, 'a', { context: 'Different.' }), receipt(2, 'a')],
    [call(0, 'a', a), trace(1, 'a', { ...a, outstanding: [] }), receipt(2, 'a')],
    [call(0, 'a', a), trace(1, 'other', a), receipt(2, 'a')],
    [call(0, 'a', a), receipt(1, 'a', { message: { toolCallId: 'a', source: { callId: 'other' } } })],
    [call(0, 'a', a), receipt(1, 'a', { step: 3 })],
    [call(0, 'a', a), receipt(1, 'a', { message: { toolCallId: 'a', isError: true } })],
    [call(0, 'a', a), user(1, { kind: 'user' }), receipt(2, 'a')],
  ]) assert.equal(collectFocusHistory(events).checkpoints.size, 0);
});

test('a registration may share a batch but only a successful matching receipt can establish it', async () => {
  const args = { prepare: true, keep: { rule: 'Keep the agreed pace.' } };
  const assistant = call(0, 'prep', args);
  assistant.data.message.content.unshift({ type: 'tool-call', name: 'read', id: 'read', arguments: '{}' });
  const other = trace(1, 'read', {});
  other.data.name = 'read';
  const done = receipt(4, 'prep', { meta: { focusVersion: 71 } });
  const batch = [assistant, other, trace(2, 'prep', args), receipt(3, 'read', { error: 'independent failure' }), done];
  const tool = createFocusEquateTool();
  const run = events => tool.execute(args, { agent: { session: { events } } });
  const out = await run(batch.slice(0, -1));
  assert.deepEqual(tool.output.presentationMeta(args, out), done.data.meta);
  const ok = collectFocusHistory(batch);
  assert.equal(ok.prepared.get('rule').text, args.keep.rule);
  assert.equal(ok.current.get('rule'), ok.prepared.get('rule'));
  assert.equal(ok.checkpoints.size, 0);
  assert.equal(ok.displayed.size, 0);
  for (const change of [
    log => log.pop(), log => log.splice(2, 1), log => delete log[4].data.meta,
    log => log[4].data.meta.focusVersion = 99, log => log[0].data.interrupted = true,
    log => log[4].data.step++, log => log[4].data.turn++, log => log[4].data.message.isError = true,
    log => log[4].data.error = { code: 'CANCELLED' }, log => log[4].data.message.source.callId = 'other',
    log => log[2].data.arguments = '{}', log => log[1].data.name = 'other', log => log[2].data.callId = 'wrong',
    log => log[0].data.message.content[0].name = 'focus_equate', log => log[0].data.message.content[0].id = 'prep',
    log => log.push({ ...user(5, { kind: 'dsh-rewind' }), surfaceOp: { op: 'replace' }, sourceEventSeqs: [[0, 4]] }),
  ]) {
    const log = structuredClone(batch);
    change(log);
    assert.equal(collectFocusHistory(log).current.size, 0, String(change));
  }
  const invalid = structuredClone(assistant);
  invalid.data.message.content[0].name = 'focus_equate';
  await assert.rejects(run([invalid]), /alone/);
});

function appendBatch(events, ...threads) {
  const seq = events.length, args = { threads }, id = `call-${seq}`;
  events.push(call(seq, id, args), trace(seq + 1, id, args), receipt(seq + 2, id));
  const history = collectFocusHistory(events);
  const { layer } = history.checkpoints.get(seq);
  events.push(stored(seq + 3, layer));
  return layer;
}

test('paused lessons and conditional plans survive unrelated folds, projections and clearing delivered work', () => {
  const events = [];
  const first = appendBatch(events,
    { id: 'analog', context: 'Adder gain 2, inputs 2V and 4V.', pending: 'Wait for answers to five questions.' },
    { id: 'physics', context: 'Audit eight videos.', pending: 'Check omissions.' },
    { id: 'wallpaper', context: 'Theme delivered.', pending: 'Wait until midnight; choose a model together.' });
  assert.deepEqual(first.threads.map(row => row.key), ['analog:1', 'physics:1', 'wallpaper:1']);
  assert.throws(() => validateFocusEquateArgs({ threads: [{ id: 'physics', context: 'Done.' }] }, collectFocusHistory(events)), /confirm physics.pending/);
  appendBatch(events, { id: 'physics', context: 'Audit done.', pending: null });
  appendBatch(events, { id: 'wallpaper', pending: null });
  events.push(user(events.length, { ...events[3].data.source, projection: { archived: ['analog:1'] } }));
  for (const log of [events, events.filter(e => e.type === 'user/message')]) {
    const h = collectFocusHistory(structuredClone(log));
    assert.deepEqual(h.currentTodos, point('analog: Wait for answers to five questions.'));
    assert.equal(h.sources.size, 4);
    assert.deepEqual([...h.layersByKey.keys()], ['analog:1', 'physics:1', 'wallpaper:1', 'physics:2']);
    assert.equal(h.nextBatch, 4);
  }
});

test('cross-thread split and merge retire exact bodies only upon materialization; anchors remain independent', () => {
  const events = [{ ...user(0, { kind: 'user' }), surfaceOp: 'append' }];
  Object.assign(events[0].data, { role: 'user', content: [{ type: 'text', text: 'Exact plan.' }] });
  appendBatch(events, { id: 'physics', context: 'Both lessons.', pending: 'Two lessons.', verbatim: [{ note: 'Plan', seq: [0] }] });
  const split = ['modern', 'relativity'].map(id => ({ id, context: id, pending: 'Teach.', supersedes: ['physics:1'] }));
  const before = collectFocusHistory(events);
  assert.throws(() => validateFocusEquateArgs({ threads: split }, before), /update pending/);
  const clear = { id: 'physics', pending: null };
  assert.throws(() => validateFocusEquateArgs({ threads: [clear, split[0], { ...split[1], supersedes: ['modern:2'] }] }, before), /unknown earlier/);
  appendBatch(events, clear, ...split);
  assert.equal(collectFocusHistory(events.slice(0, -1)).retired.size, 0);
  let h = collectFocusHistory(events);
  assert.deepEqual([...h.retired], ['physics:1']);
  assert.deepEqual(h.anchors.get('physics:1:1'), { key: 'physics:1:1', note: 'Plan', seq: [0] });
  appendBatch(events, { id: 'modern', pending: null }, { id: 'relativity', pending: null },
    { id: 'combined', context: 'Both completed.', supersedes: ['modern:2', 'relativity:2', 'physics:1:1'] });
  h = collectFocusHistory(events);
  assert.equal(h.currentPending.size, 0);
  assert.deepEqual([...h.retired], ['physics:1', 'modern:2', 'relativity:2', 'physics:1:1']);
  assert.deepEqual([...h.layersByKey.keys()], ['physics:1', 'modern:2', 'relativity:2', 'combined:3']);
});

test('an explicit historical layer read shows its superseded text without restoring old state', async () => {
  const events = [];
  appendBatch(events, { id: 'plan', context: 'Earlier proposal.', pending: 'Draft it.' });
  appendBatch(events, { id: 'plan', context: 'Proposal withdrawn.', pending: null, supersedes: ['plan:1'] });
  const read = args => createRecallTool().execute(args, { agent: { session: { events } } });
  const earlier = await read({ memory: ['plan:1', 'plan:2'] });
  assert.match(earlier.text, /plan:1.*historical, retired[\s\S]+Earlier proposal\.[\s\S]+Proposal withdrawn\./);
  assert.doesNotMatch(earlier.text, /Draft it/);
  assert.doesNotMatch((await read({ memory: 'plan:2' })).text, /Earlier proposal/);
  assert.equal(collectFocusHistory(events).currentPending.size, 0);
});

test('invalid references or a corrupted projected batch cannot partially commit state', () => {
  const events = [];
  appendBatch(events, { id: 'a', context: 'Original', pending: 'Still open' });
  const bad = { threads: [{ id: 'a', pending: null }, { id: 'b', context: 'Oops', verbatim: [{ note: 'Invalid', seq: [99] }] }] };
  events.push(call(4, 'bad', bad), receipt(5, 'bad'));
  const source = events[3].data.source;
  events.push(user(6, { ...source, todos: [], projection: {} }));
  events.push(user(7, { ...source, key: 'f2', threads: [{ ...source.threads[0], key: 'wrong:2' }] }));
  const history = collectFocusHistory(events);
  assert.equal(history.nextBatch, 2);
  assert.equal(history.sources.size, 1);
  assert.equal(history.currentPending.get('a'), 'Still open');
});

test('old projected layers keep their IDs, and loss of the final body requires handling old pending', () => {
  const old = { ...legacy('f8') };
  const events = [stored(0, old), user(1, buildTodoMessage(point('Review.')).source)];
  events.push(user(2, { ...events[0].data.source, projection: { archived: ['f8'] } }));
  const h = collectFocusHistory(events);
  assert.equal(h.sources.size, 2);
  assert.equal(h.layersByKey.get('f8').id, 'legacy');
  assert.equal(h.currentPending.get('legacy'), 'Review.');
  const update = { id: 'review', context: 'Complete.', supersedes: ['f8'] };
  assert.throws(() => validateFocusEquateArgs({ threads: [update] }, h), /update pending/);
  const batch = appendBatch(events, { id: 'legacy', pending: null }, update);
  assert.equal(batch.key, 'f9');
  assert.deepEqual(collectFocusHistory(events).currentTodos, []);
});
