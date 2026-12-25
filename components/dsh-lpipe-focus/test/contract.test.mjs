import assert from 'node:assert/strict';
import test from 'node:test';
import { FOCUS_SYSTEM_PROMPT } from '../src/prompt.mjs';
import { buildFocusLayerMessage, buildTodoMessage } from '../src/render.mjs';
import { collectFocusHistory, createFocusEquateTool, validateFocusEquateArgs } from '../src/tools.mjs';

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

test('context and a complete outstanding snapshot are required; replay still accepts older calls', async () => {
  const tool = createFocusEquateTool();
  assert.match(FOCUS_SYSTEM_PROMPT, /substantial history .*context or image pressure reminder/);
  assert.match(FOCUS_SYSTEM_PROMPT, /At critical pressure, fold before continuing other work/);
  assert.match(FOCUS_SYSTEM_PROMPT, /within their original scope unless new evidence changes them/);
  assert.match(FOCUS_SYSTEM_PROMPT, /understanding, responses, and actions across topics/);
  assert.match(tool.description, /self-contained account/);
  assert.match(tool.description, /learned, established, and experienced across topics/);
  assert.match(tool.description, /after work ends or attention shifts/);
  assert.match(tool.description, /requests, proposals, decisions, attempts, and verified results/);
  assert.match(tool.parameters.properties.context.description, /reasoning, constraints, outcomes, and their scope/);
  assert.match(tool.parameters.properties.outstanding.description, /paused or conditional/);
  assert.ok(!Object.hasOwn(tool.output.schema.properties, 'recentDialogue'));
  assert.deepEqual(tool.parameters.required, ['outstanding', 'context']);
  assert.equal(tool.parameters.additionalProperties, false);
  assert.deepEqual(Object.keys(tool.parameters.properties), ['outstanding', 'context', 'verbatim', 'images', 'supersedes']);
  assert.equal(tool.parameters.properties.outstanding.items.type, 'string');
  assert.equal((await tool.execute({ context: 'Done.', outstanding: [] })).key, 'f1');
  await assert.rejects(tool.execute({ context: 'Done.' }), /outstanding is required/);
  for (const extra of [legacy('old'), { next: [] }, { todos: [] }, { outstanding: [{}] }, { context: null }]) {
    await assert.rejects(tool.execute({ context: 'Done.', outstanding: [], ...extra }), { code: 'INVALID_ARGS' });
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

test('failed calls cannot clear requests or reserve IDs; each new call supplies its full snapshot', async () => {
  const events = [stored(0, legacy('f2')), user(1, buildTodoMessage(point('Write the review.')).source)];
  const execute = args => createFocusEquateTool().execute(args, { agent: { session: { events } } });
  const clear = { context: 'Reviewed.', outstanding: [] };
  events.push(call(2, 'bad', clear), receipt(3, 'bad', { error: { code: 'INVALID_ARGS' } }));
  assert.deepEqual(collectFocusHistory(events).currentTodos, point('Write the review.'));
  const args = { context: 'Reviewed.', outstanding: ['Report.'], supersedes: ['f2'] };
  assert.equal((await execute(args)).key, 'f3');
  events.push(call(4, 'a', args), receipt(5, 'a'));
  const more = { context: 'No changes.', outstanding: ['Report.'], supersedes: ['f3'] };
  assert.equal((await execute(more)).key, 'f4');
  events.push(call(6, 'b', more), receipt(7, 'b'));
  assert.deepEqual(collectFocusHistory(events).currentTodos, point('Report.'));
  await assert.rejects(execute({ ...more, supersedes: ['f3', 'f3'] }), /duplicate supersedes/);
  await assert.rejects(execute({ ...more, supersedes: ['missing'] }), /unknown earlier layer/);
  events.push(call(8, 'c', clear), receipt(9, 'c'));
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
  const layer = validateFocusEquateArgs({ context, outstanding: ['Keep </outstanding> intact.'] });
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
  const b = validateFocusEquateArgs(args, new Set(['first']));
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
