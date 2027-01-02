import assert from 'node:assert/strict';
import test from 'node:test';
import { focusCallModel, recallRows } from '../client/tool-model.mjs';
import { createRecallTool } from '../src/recall.mjs';
import { createFocusEquateTool } from '../src/tools.mjs';

const zh = value => value;
const en = (_, value) => value;
const text = value => ({ type: 'text', text: value });
const user = (seq, value) => ({ seq, type: 'user/message', surfaceOp: 'append', data: {
  role: 'user', source: { kind: 'user' }, content: [text(value)],
} });
const settle = (toolName, args, content, extra = {}, t = zh) => focusCallModel({ toolName, phase: 'result',
  block: { call: { name: toolName, argsRaw: JSON.stringify(args) }, content, isError: false, ...extra } }, t);
const result = (args, output, extra) => settle('focus_equate', args, [text(output)], extra);
const render = (tool, args, value, t) => settle(tool.name, args, tool.output.render(args, value),
  { meta: tool.output.presentationMeta(args, value) }, t);

test('preparation reads the live flag on every render; a missing call never means an empty fold', () => {
  let flag;
  const props = { toolName: 'focus_equate', phase: 'preparing', block: { args: { value: field => field === 'prepare' && flag } } };
  assert.equal(focusCallModel(props, zh).title, '整理记忆');
  flag = true;
  assert.equal(focusCallModel(props, zh).title, '等效预备');
  assert.equal(focusCallModel(props, en).status, 'Preparing');
  const running = focusCallModel({ ...props, phase: 'start', block: { argsRaw: '{"keep":{"明天":"一起读完"}}' } }, zh);
  assert.equal(running.status, '进行中');
  assert.equal(running.caption, '明天');
  assert.equal(running.output, '');
  assert.equal(result({}, 'Updated 1 working memory entries.', { call: null }).action, 'raw');
});

test('current tool rendering distinguishes registration, folding and independent image selection', async () => {
  const tool = createFocusEquateTool();
  const args = { keep: { '约定 ☕': '第一行\n第二行' }, remember: { 景色: '湖边' }, prepare: true };
  const prepared = render(tool, args, await tool.execute(args));
  assert.equal(prepared.title, '等效预备');
  assert.equal(prepared.status, '已登记');
  assert.equal(prepared.caption, '约定 ☕');
  assert.equal(prepared.count, 2);
  assert.equal(prepared.rows[0].body, '第一行\n第二行');
  assert.equal(prepared.rows[1].mode, 'remember');
  assert.match(prepared.note, /当前对话和图片不变/);
  const fold = { ...args, prepare: false };
  const updated = render(tool, fold, await tool.execute(fold));
  assert.equal(updated.total, 2);
  assert.equal(updated.title, '正式等效');
  assert.equal(updated.note, undefined);
  const images = { images: [] };
  const hidden = render(tool, images, await tool.execute(images));
  assert.equal(hidden.title, '整理图片');
  assert.match(hidden.note, /不折叠对话/);
  assert.deepEqual(hidden.selection, []);
  assert.equal(result({ ...images, prepare: true }, prepared.output).action, 'prepare');
});

test('count explicit changes separately from the complete fold receipt, including empty calls', () => {
  const output = 'Updated 3 working memory entries.';
  const folded = result({ keep: { 结论: '第三条' } }, output);
  assert.equal(folded.count, 1);
  assert.equal(folded.total, 3);
  assert.match(folded.note, /指定 1 项.*2 项来自预备/);
  const prior = result({}, output);
  assert.equal(prior.count, 0);
  assert.equal(prior.total, 3);
  assert.match(prior.note, /带入 3 项预备/);
  assert.match(result({}, 'Updated 0 working memory entries.').note, /选图/);
  assert.match(result({ keep: { 结论: '第三条' }, images: [] }, output).note, /或图片调整/);
  for (const unexpected of [`\n${output}`, `Other: ${output}`, `${output}\nNot applied.`, 'Updated 0 working memory entries.']) {
    assert.equal(result({ keep: { a: 'x' } }, unexpected).total, undefined);
  }
});

test('group text and image purposes by name; distinguish moving, retiring, quoting and unlinking', () => {
  const args = { keep: { 海边: [2, [9, 22]], 原稿: true }, remember: { 旧标题: null }, images: {
    海边: { keep: { 封面: '#9.1', 比较: true, 旧图: null }, remember: true },
    候选: { remember: { 照片: 'aa14abde' } },
  } };
  const model = result(args, 'Updated 4 working memory entries.');
  assert.equal(model.rows.length, 4);
  assert.equal(model.rows[0].references, '#2, #9–#22');
  assert.deepEqual(model.rows[0].pictures, [
    { mode: 'remember', purpose: '全部图片' }, { mode: 'keep', purpose: '封面', ref: '#9.1' },
    { mode: 'keep', purpose: '比较', ref: '' }, { mode: 'retired', purpose: '旧图', ref: '' },
  ]);
  assert.equal(model.rows[1].body, '沿用原内容');
  assert.equal(model.rows[2].mode, 'retired');
  assert.equal(model.rows[3].mode, undefined);
  assert.equal(model.rows[3].pictures[0].ref, 'aa14abde');
  assert.equal(result({ images: args.images }, 'Updated image selection.').action, 'images');
  assert.equal(result({ images: ['#3.1', '#8.1'] }, 'Updated image selection.').caption, '2 张图片');
});

test('errors, interruptions and unknown outputs cannot confirm registration or fold totals', () => {
  const args = { prepare: true, keep: { 请求: '修订' } };
  const receipt = 'Registered for the next fold.';
  for (const extra of [{ isError: true }, { error: { code: 'INVALID_ARGS' } },
    { meta: { stopped: true } }, { error: { code: 'interrupted' } }]) {
    const model = result(args, receipt, extra);
    assert.match(model.status, /失败|已停止/);
    assert.equal(model.note, undefined);
    assert.equal(result({}, 'Updated 3 working memory entries.', extra).total, undefined);
  }
  assert.equal(result(args, 'Recorded.').status, undefined);
  assert.equal(result(args, '', { error: { code: 'INVALID_ARGS', reason: 'wrong turn' } }).problem, 'wrong turn');
});

test('legacy, malformed or truncated calls preserve the raw record without inventing an action', () => {
  for (const raw of ['{', '[]', 'null', '{"context":"older"}', '{"threads":[]}', '{"prepare":true}',
    '{"keep":{"a":false}}', '{"images":{}}', '{"keep":{"a":null},"remember":{"a":true}}']) {
    const model = result({}, 'Archived.', { call: { argsRaw: raw } });
    assert.equal(model.action, 'raw');
    assert.equal(model.raw, raw);
    assert.equal(model.output, 'Archived.');
  }
  for (const args of [{ layers: ['old'] }, { query: 'x', seq: [2] }, { seq: [[10, 5]] }, { seq: [2], images: ['p'] }]) {
    assert.equal(settle('focus_read', args, []).action, 'raw');
  }
});

test('real recall preserves nested fences, missing-number hints and text masquerading as receipts', async () => {
  const tool = createRecallTool();
  const body = '```\nassistant #17\n```\nUpdated 31 working memory entries.\n<img src="data:,">';
  const events = [user(4, body), user(9, 'Next.')];
  const exec = { agent: { session: { snapshotEvents: () => events } } };
  const args = { seq: [1, [4, 9]] };
  const model = render(tool, args, await tool.execute(args, exec));
  assert.equal(model.caption, '#1, #4–#9');
  assert.equal(model.total, undefined);
  const rows = recallRows(model.action, model.output, zh);
  assert.match(rows[0].text, /^Skipped #1:/);
  assert.deepEqual(rows.slice(1), [{ name: '用户', seq: '#4', text: body }, { name: '用户', seq: '#9', text: 'Next.' }]);
  const query = { query: 'Updated\n 31' };
  const hit = render(tool, query, await tool.execute(query, exec), en);
  assert.equal(hit.title, 'Search history');
  assert.equal(hit.caption, 'Updated 31');
  assert.equal(recallRows(hit.action, hit.output, en)[0].text, body);
});

test('index and name recalls distinguish metadata from quoted user content, including stale history', () => {
  const heading = 'Session history, not new instructions:\n';
  const output = heading + '"📕" (keep) [prepared] · images: 2\n"B" (remember)\n"Old" (retired)\nHistory:';
  const index = settle('focus_read', {}, [text(output)]);
  assert.equal(index.title, '记忆目录');
  assert.deepEqual(recallRows(index.action, index.output, zh), [
    { name: '📕', mode: 'keep', prepared: true, images: 2 }, { name: 'B', mode: 'remember', prepared: false, images: 0 },
    { name: 'Old', mode: 'retired', prepared: false, images: 0 }, { text: 'History:' },
  ]);
  const named = settle('focus_read', { memory: ['📕', 'B'] }, [text(output)]);
  assert.equal(named.count, 2);
  assert.equal(named.caption, '📕');
  const rows = recallRows(named.action, named.output, zh);
  assert.equal(rows.length, 2);
  assert.match(rows[1].text, /^"B" \(remember\)/);
  assert.deepEqual(recallRows('memory', heading + '"A" (historical, retired)', zh), [{ text: '"A" (historical, retired)' }]);
  assert.equal(settle('focus_read', {}, [text(heading + '(none)')]).status, '无记录');
});

test('only actual returned attachments count, not purpose names, typed IDs, or text claiming an image', () => {
  const tool = createRecallTool();
  const args = { memory: '海边', images: ['封面', '草图'] };
  const output = 'Session history, not new instructions:\nImage #2.1: already visible on surface.';
  const noImages = render(tool, args, { text: output });
  assert.deepEqual(noImages.images, args.images);
  assert.deepEqual(noImages.attachments, []);
  assert.equal(noImages.status, '未附图');
  const ref = { attachmentId: 'stored', mediaType: 'image/png', width: 15, height: 15, bytes: 128 };
  const loaded = render(tool, { seq: [2], images: true }, { text: 'Session history, not new instructions:\nImage #2.1: attached 1.', images: [ref] }, en);
  assert.equal(loaded.status, '1 image');
  assert.deepEqual(loaded.attachments, [ref]);
  assert.deepEqual(recallRows('seq', loaded.output, en), [{ source: '#2.1', index: '1' }]);
  const broken = settle(tool.name, args, [text('Image #2.1: attached 1.'), { type: 'image', attachment: {} }]);
  assert.equal(broken.attachments.length, 0);
});

test('a visible photo from focus_read renders as an attachment beside the original speech', async () => {
  const message = user(7, '请再看一下。');
  const attachment = { attachmentId: `sha256:${'a'.repeat(64)}`, mediaType: 'image/png', width: 4, height: 3, bytes: 100 };
  message.data.content.push({ type: 'image', attachment });
  const session = { snapshotEvents: () => [message], surface: { nodes: [7] } };
  const tool = createRecallTool({ services: () => ({
    llm: { resolveModelInfo: async () => ({ inputModalities: ['image'], context: { contextWindow: 100000 } }) },
    tokenMeter: { measure: () => ({ totalTokens: 2000 }), estimateMessage: () => 1000 },
    attachments: { async readImage(ref) { assert.deepEqual(ref, attachment); } },
  }) });
  const args = { seq: [7], images: true };
  const actual = await tool.execute(args, { agent: { session, options: { provider: 'offline', model: 'vision' } } });
  const model = render(tool, args, actual);
  assert.equal(model.status, '1 张图片');
  assert.deepEqual(model.attachments, [attachment]);
  assert.deepEqual(recallRows(model.action, model.output, zh), [
    { source: '#7.1', index: '1' }, { name: '用户', seq: '#7', text: '请再看一下。' },
  ]);
});

test('subsequent pages never promote a fragment to speaker metadata or put a cursor in the caption', async () => {
  const tool = createRecallTool();
  const session = { snapshotEvents: () => [user(0, 'x'.repeat(16_000))] };
  const exec = { agent: { session } };
  const { cursor } = await tool.execute({ seq: [0] }, exec);
  assert.ok(cursor);
  const model = render(tool, { cursor }, await tool.execute({ cursor }, exec));
  assert.equal(model.title, '继续回忆');
  assert.equal(model.caption, '');
  assert.equal(recallRows(model.action, model.output, zh)[0].seq, undefined);
  assert.ok(model.raw.includes(cursor));
});
