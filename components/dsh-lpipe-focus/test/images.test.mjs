import assert from 'node:assert/strict';
import test from 'node:test';
import { ImageCatalog, imageUpdateMessage, planImageSelection, referenceMessage, verifySelection } from '../src/images.mjs';

const id = key => `sha256:${key.repeat(64)}`;
const image = key => ({ type: 'image', attachment: {
  attachmentId: id(key), mediaType: 'image/png', width: 20, height: 30, bytes: 101,
} });
const text = text => ({ type: 'text', text });
const runtime = { sessions: { messageProjections: [{ type: 'image/offload' }] } };
const message = ev => ev.type === 'user/message' ? ev.data : ev.data.message;
const visible = messages => messages.flatMap(m => m.content.filter(b => b.type === 'image' && !b.offloaded).map(b => b.attachment.attachmentId));

function fixture() {
  const user = { seq: 2, type: 'user/message', data: { id: 'u', role: 'user', source: { kind: 'user' },
    content: [text('question'), image('a'), image('b'), text('condition'), image('c')] } };
  const tool = { seq: 6, type: 'tool/result', data: { turn: 1, step: 1, message: { id: 't', role: 'tool',
    source: { kind: 'tool', callId: 'read' }, toolCallId: 'read', content: [image('b'), text('result'), image('d')] } } };
  const catalog = new ImageCatalog();
  for (const ev of [user, tool]) catalog.observe(ev);
  return { user, tool, catalog };
}

// Simulate earlier DSH decisions without modifying the source occurrences.
function projected(...targets) {
  return { deriveEventMessage(ev) {
    const msg = message(ev);
    const hidden = targets.find(t => t.seq === ev.seq)?.imageIndexes ?? [];
    let i = 0;
    return { ...msg, content: msg.content.map(b => b.type === 'image' && hidden.includes(i++) ? { ...b, offloaded: true } : b) };
  } };
}

test('image-only updates keep one occurrence, skip prior omissions and reattach only missing images', () => {
  const { user, tool, catalog } = fixture();
  const original = structuredClone([user, tool]);
  const earlier = { seq: user.seq, imageIndexes: [0] };
  const session = projected(earlier);
  const ids = catalog.selection(['bbbbbbbb', 'AAAAAAAA']);
  const plan = planImageSelection(session, [user, tool], ids, runtime);
  assert.deepEqual(plan, {
    inputs: [['image/offload', { targets: [{ seq: 2, imageIndexes: [2] }, { seq: 6, imageIndexes: [0, 1] }] }]],
    missing: [id('a')],
  });
  const update = imageUpdateMessage(ids, plan.missing, catalog, 55);
  assert.equal(update.source.layer, 'image-selection');
  assert.deepEqual(update.source.images, ids);
  assert.deepEqual(update.content, [image('a')]);
  const after = projected({ seq: 2, imageIndexes: [0, 2] }, { seq: 6, imageIndexes: [0, 1] });
  const messages = [user, tool].map(ev => after.deriveEventMessage(ev));
  assert.deepEqual(visible([...messages, update]), ids);
  assert.deepEqual(messages.flatMap(m => m.content.filter(b => b.type === 'text')), [text('question'), text('condition'), text('result')]);
  assert.deepEqual([user, tool], original);
  const receipt = { type: 'user/message', seq: 10, data: update };
  assert.deepEqual(planImageSelection(after, [user, tool, receipt], ids, runtime), { inputs: [], missing: [] });
  assert.deepEqual(planImageSelection(after, [user, tool, receipt], [], runtime), {
    inputs: [['image/offload', { targets: [{ seq: 2, imageIndexes: [1] }, { seq: 10, imageIndexes: [0] }] }]], missing: [],
  });
  const clear = imageUpdateMessage([], [], catalog);
  assert.deepEqual(clear.source.images, []);
  assert.deepEqual(visible([clear]), []);
  assert.ok(clear.content[0].text);
});

test('normal folds never offload replaced nodes or duplicate a reference retained in the prefix', () => {
  const { user, catalog } = fixture();
  const desired = [id('b'), id('d')];
  const plan = planImageSelection(projected(), [user], desired, runtime);
  assert.deepEqual(plan.inputs, [['image/offload', { targets: [{ seq: 2, imageIndexes: [0, 2] }] }]]);
  assert.deepEqual(plan.missing, [id('d')]);
  const next = referenceMessage([{ content: 'still owed' }], plan.missing, catalog, 56);
  assert.match(next.content[0].text, /still owed/);
  assert.deepEqual(visible([next]), [id('d')]);
  assert.deepEqual(planImageSelection({}, [], desired), { inputs: [], missing: desired });
  assert.throws(() => imageUpdateMessage([id('f')], [id('f')], catalog), /Unknown image/);
});

test('an unavailable native projection rejects independent removal, not additions or already omitted images', () => {
  const { user } = fixture();
  assert.throws(() => planImageSelection({}, [user], [], runtime), /cannot offload/);
  assert.throws(() => planImageSelection(projected(), [user], [], { sessions: { messageProjections: [] } }), /cannot offload/);
  assert.throws(() => planImageSelection({ deriveEventMessage: () => null }, [user], [], runtime), /Cannot inspect/);
  assert.deepEqual(planImageSelection(projected({ seq: 2, imageIndexes: [0, 1, 2] }), [user], [id('a')]),
    { inputs: [], missing: [id('a')] });
});

test('detached image selections only accept canonical, known IDs and ordered attached subsets', () => {
  const { catalog } = fixture();
  const chosen = ['a', 'b', 'c'].map(id);
  assert.ok(catalog.matchesUpdate(chosen, [id('a'), id('c')]));
  assert.ok(catalog.matchesUpdate(chosen, []));
  assert.ok(catalog.matchesUpdate([], []));
  for (const bad of [null, [id('a'), id('a')], ['aaaaaaaa'], [id('f')]]) assert.equal(catalog.matchesUpdate(bad, []), false);
  for (const bad of [[id('b'), id('a')], [id('d')], [id('a'), id('a')]]) assert.equal(catalog.matchesUpdate(chosen, bad), false);
});

test('verification checks count, bytes, raster policy, modality, storage integrity and cancellation before applying', async () => {
  const { catalog } = fixture();
  const ids = [id('a'), id('d')];
  const session = { requestHeader: () => ({ config: { provider: 'p', model: 'm' } }) };
  const controller = new AbortController();
  const { signal } = controller;
  const reads = [];
  const store = { async readImage(ref, passed) { assert.equal(passed, signal); reads.push(ref.attachmentId); } };
  const verify = (imageLimits, inputModalities = ['text', 'image']) => verifySelection(ids, catalog, { ...store, imageLimits }, signal,
    { session, llm: { async resolveModelInfo(...args) { assert.deepEqual(args, ['p', 'm', signal]); return { inputModalities }; } } });
  for (const limits of [{ maxImagesPerMessage: 1 }, { maxMessageImageBytes: 201 }, { maxImageBytes: 100 },
    { maxImageDimension: 29 }, { maxImagePixels: 599 }, { mediaTypes: ['image/jpeg'] }]) {
    await assert.rejects(verify(limits), /host image/);
  }
  await assert.rejects(verify({}, ['text']), /does not accept image/);
  await assert.rejects(verifySelection(ids, catalog, undefined), /storage is unavailable/);
  await assert.rejects(verifySelection(ids, catalog, { async readImage() { throw Error('private storage details'); } }), /is unavailable/);
  await verifySelection([], catalog, undefined, signal, { session, llm: { resolveModelInfo: assert.fail } });
  assert.deepEqual(reads, []);
  await verify({ maxImagesPerMessage: 2, maxMessageImageBytes: 202, maxImageBytes: 101, maxImagePixels: 600, maxImageDimension: 30, mediaTypes: ['image/png'] });
  assert.deepEqual(reads, ids);
  await assert.rejects(verifySelection([ids[0]], catalog, { async readImage() { controller.abort(Error('cancel')); } }, signal), /cancel/);
});
