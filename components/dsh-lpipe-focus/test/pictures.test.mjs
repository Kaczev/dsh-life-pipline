import assert from 'node:assert/strict';
import test from 'node:test';
import { ImageCatalog } from '../src/images.mjs';
import { isImageUpdate, validateFocusEquateArgs } from '../src/memory.mjs';
import { resolvePictures, requestedPictureIds, validatePictures } from '../src/pictures.mjs';
import { FocusToolArgsError } from '../src/sources.mjs';
import { collectFocusHistory } from '../src/tools.mjs';

const id = key => `sha256:${key.repeat(64)}`;
const image = key => ({ type: 'image', attachment: { attachmentId: id(key), mediaType: 'image/png', width: 15, height: 20, bytes: 101 } });
const user = (seq, ...content) => ({ type: 'user/message', surfaceOp: 'append', seq, data: { source: { kind: 'user' }, role: 'user', content } });
const events = [user(1, image('a'), image('b')),
  { type: 'tool/call', seq: 2, data: { name: 'read_image', callId: 'ref', turn: 1, step: 2 } },
  { type: 'tool/result', seq: 3, surfaceOp: 'append', data: { turn: 1, step: 2, message: { role: 'tool', toolCallId: 'ref',
    source: { kind: 'tool', callId: 'ref' }, content: [image('c')] } } },
  user(5, { type: 'text', text: 'Done.' }, image('a')), user(8, image('d'))];
const catalog = new ImageCatalog();
for (const ev of events) catalog.observe(ev);
const source = (key, purpose, position, mode = 'remember') => ({ purpose, mode, id: id(key), source: position });
const initial = { ...source('a', '领口', '#1.1', 'keep') };
const first = { key: 'm1.1', turn: 1, name: '睡裙', mode: 'keep', text: '留下领口。', pictures: [initial, source('b', '长度', '#1.2')] };
const second = { key: 'm1.2', turn: 1, name: '配色', mode: 'remember', pictures: [source('a', '暖白', '#5.1', 'keep')] };
function update(args, current = [], entries = [], extra = {}) {
  const history = { current: new Map(current.map(e => [e.name, e])), catalog, ...extra };
  const params = { args, history, events, entries, before: 9, key: 'm2', turn: 2 };
  const snapshot = structuredClone({ args, current, entries, extra });
  try { return resolvePictures(params); }
  finally { assert.deepEqual({ args, current, entries, extra }, snapshot, 'never mutate an input or an old version'); }
}

test('quoted intervals record both user and tool image positions in order without restoring visual blocks', () => {
  const entry = { name: '讨论', key: 'm2.1', turn: 2, mode: 'keep', seq: [5] };
  const args = { keep: { 讨论: [5, [1, 5], 1] } };
  const result = update(args, [], [entry]);
  assert.equal(result.images, undefined);
  const pictures = result.entries[0].pictures;
  assert.deepEqual(pictures.map(p => p.source), ['#1.1', '#1.2', '#3.1', '#5.1']);
  assert.ok(pictures.every(p => p.purpose === p.source && p.auto && p.mode === 'remember'));
  assert.equal(validatePictures(pictures, catalog, 6), pictures);
  const discrete = resolvePictures({ args: { keep: { 讨论: [1, 5] } }, entries: [entry], events });
  assert.deepEqual(discrete.entries[0].pictures.map(p => p.source), ['#1.1', '#1.2', '#5.1']);
});

test('one combined delta edits image uses without replacing text, and recomputes only automatic links on a new span', () => {
  const entry = { name: '睡裙', mode: 'keep', key: 'm2.1', turn: 2, seq: [5] };
  const args = { keep: { 睡裙: [[1, 5]] }, images: { 睡裙: { keep: { 袖型: '#3.1' }, remember: { 领口: true } } } };
  const updated = update(args, [first], [entry], { currentImages: [id('a')] });
  assert.equal(updated.entries.length, 1);
  const [memory] = updated.entries;
  assert.deepEqual(memory.pictures.map(p => p.purpose), ['领口', '长度', '#5.1', '袖型']);
  assert.deepEqual(updated.images, [id('c')]);
  assert.deepEqual([...requestedPictureIds(args, updated.entries, { catalog })], [id('c')]);
  const moved = update({ remember: { 睡裙: true } }, [memory], [{ ...entry, mode: 'remember' }], { currentImages: [id('c')] });
  assert.deepEqual(moved.entries[0].pictures, memory.pictures);
  assert.equal(moved.images, undefined);
  const changed = update({ keep: { 睡裙: [8] } }, [memory], [{ ...entry, seq: [8] }], { currentImages: [id('c')] });
  assert.deepEqual(changed.entries[0].pictures.map(p => p.purpose), ['领口', '长度', '袖型', '#8.1']);
  const newPhoto = update({ images: { 睡裙: { keep: { 领口: 'dddddddd' } } } }, [first], [], { currentImages: [id('a')] });
  assert.equal(newPhoto.entries[0].text, first.text);
  assert.deepEqual(newPhoto.entries[0].pictures, [source('d', '领口', '#8.1', 'keep'), first.pictures[1]]);
  assert.deepEqual(newPhoto.images, [id('d')]);
});

test('shared demand keeps an image once until the final association releases it; an empty image-only memory is retired', () => {
  const args = { images: { 睡裙: { remember: true } } };
  const result = update(args, [first, second], [], { currentImages: [id('a')] });
  assert.deepEqual(result.images, [id('a')]);
  assert.equal(result.entries.length, 1);
  assert.ok(result.entries[0].pictures.every(p => p.mode === 'remember'));
  const drop = update({ images: { 配色: { remember: { 暖白: null } } } }, [...result.entries, second], [], { currentImages: [id('a')] });
  assert.deepEqual(drop.images, []);
  assert.deepEqual(drop.entries, [{ name: '配色', key: 'm2.1', mode: 'retired', turn: 2 }]);
  const only = update({ images: { 相册: { keep: { 原图: '#5.1' }, remember: { 另一处: '#1.1' } } } });
  assert.equal(only.entries[0].mode, 'remember');
  assert.equal(only.entries[0].text, undefined);
  assert.deepEqual(only.images, [id('a')]);
  const retire = { key: 'm2.1', name: '睡裙', turn: 2, mode: 'retired' };
  const retired = update({ keep: { 睡裙: null } }, [first], [retire], { currentImages: [id('a')] });
  assert.deepEqual(retired, { entries: [retire], images: [] });
});

test('legacy image lists assign a single selection, keep unrelated unbound images, and can clear without deleting associations', () => {
  const unbound = { currentImages: [id('a'), id('c')], unboundImages: [id('c')] };
  const change = update({ images: { 睡裙: { remember: { 领口: true } } } }, [first], [], unbound);
  assert.deepEqual(change.images, [id('c')]);
  const list = { images: ['#8.1', 'bbbbbbbb'] };
  const reset = update(list, [first], [], unbound);
  assert.deepEqual(reset.images, ['d', 'b'].map(id));
  assert.deepEqual([...requestedPictureIds(list, reset.entries, { catalog })], reset.images);
  assert.deepEqual(reset.entries[0].pictures.map(p => p.mode), ['remember', 'keep']);
  const clear = update({ images: [] }, reset.entries, [], { currentImages: reset.images });
  assert.deepEqual(clear.images, []);
  assert.equal(clear.entries[0].pictures.length, 2);
  assert.ok(clear.entries[0].pictures.every(p => p.mode === 'remember'));
  assert.deepEqual(update({ images: ['#1.1'] }), { entries: [], images: [id('a')] });
  const entry = { name: 'another', mode: 'keep', text: 'A', key: 'm2.1', turn: 2 };
  assert.deepEqual(update({ keep: { another: 'A' } }, [first], [entry], unbound), { entries: [entry] });
});

test('first automatic ownership inherits a flat selection, and a local hash resolves to this memory’s occurrence', () => {
  const entry = { name: 'later', mode: 'keep', seq: [5], key: 'm2.1', turn: 2 };
  const args = { keep: { later: [5] } };
  const selected = { currentImages: [id('a')], unboundImages: [id('a')] };
  const attached = update(args, [], [entry], selected);
  assert.deepEqual(attached.entries[0].pictures, [{ ...source('a', '#5.1', '#5.1', 'keep'), auto: true }]);
  assert.equal(attached.images, undefined);
  const named = update({ ...args, images: { later: { remember: { photo: 'aaaaaaaa' } } } }, [], [entry], selected);
  assert.deepEqual(named.entries[0].pictures, [source('a', 'photo', '#5.1')]);
  assert.deepEqual(named.images, []);
  const explicit = update({ ...args, images: { later: { keep: { first: '#1.1' } } } }, [], [entry]);
  assert.deepEqual(explicit.entries[0].pictures.map(p => p.source), ['#5.1', '#1.1']);
});

test('explicit same-mode requests are distinct from inherited image state after offload or preparation', () => {
  const args = { prepare: true, images: { 睡裙: { keep: { 领口: true } } } };
  const reselect = update(args, [first], [], { currentImages: [id('a')] });
  assert.deepEqual([...requestedPictureIds(args, reselect.entries, { catalog })], [id('a')]);
  assert.deepEqual([...requestedPictureIds({ keep: { 睡裙: true } }, reselect.entries, { catalog })], []);
  const all = { images: { 睡裙: { keep: true } } };
  const keep = update(all, [first], [], { currentImages: [id('a')] });
  assert.deepEqual([...requestedPictureIds(all, keep.entries, { catalog })], ['a', 'b'].map(id));
  assert.equal(keep.entries[0].text, first.text);
});

test('an empty fold consumes pre-registered flat selections, including a clear, exactly once across replay', () => {
  for (const images of [['#0.1'], [], { album: { keep: { original: '#0.1' } } }]) {
    const log = [user(0, image('a'))];
    const record = (args, meta = {}) => {
      const step = log.length, name = 'focus_equate', callId = `call-${step}`, raw = JSON.stringify(args);
      log.push({ type: 'assistant/message', surfaceOp: 'append', seq: step, data: { turn: 1, step, message: {
        role: 'assistant', source: { kind: 'model' }, content: [{ type: 'tool-call', name, id: callId, arguments: raw }],
      } } }, { type: 'tool/call', seq: step + 1, data: { turn: 1, step, name, callId, arguments: raw } },
      { type: 'tool/result', surfaceOp: 'append', seq: step + 2, sourceEventSeqs: [step + 1], data: {
        turn: 1, step, meta: { focusVersion: 71, ...meta }, message: { role: 'tool', toolCallId: callId, source: { kind: 'tool', callId }, content: [] },
      } });
    };
    record({ prepare: true, images });
    const registered = collectFocusHistory(log);
    const wanted = images.length === 0 ? [] : [id('a')];
    assert.deepEqual(registered.desiredImages, wanted);
    assert.deepEqual(registered.currentImages, []);
    assert.equal(registered.checkpoints.size, 0);
    const layer = validateFocusEquateArgs({}, registered, log, log.length, 1);
    assert.equal(isImageUpdate(layer), false);
    record({}, { imageIds: wanted });
    assert.deepEqual(collectFocusHistory(log).currentImages, wanted);
    log.push({ type: 'user/message', seq: 7, surfaceOp: { op: 'replace', startSeq: 0, endSeq: 6 }, sourceEventSeqs: [0, 1, 3, 4, 6],
      data: { role: 'user', source: { ...layer, kind: 'dsh-lpipe-focus', layer: 'memory', createdAt: 1 }, content: [] } });
    const restored = collectFocusHistory(structuredClone(log));
    assert.equal(restored.prepared.size, 0);
    assert.equal(restored.preparedSelection, false);
    assert.throws(() => validateFocusEquateArgs({}, restored, log), FocusToolArgsError);
  }
});

test('invalid patches, invented sources and mismatching detached records are rejected atomically', () => {
  for (const images of [null, 'x', {}, ['#1.1', 'aaaaaaaa'], { '': { keep: { a: '#1.1' } } }, { 睡裙: {} },
    { 睡裙: { extraneous: 1 } }, { 睡裙: { keep: true, remember: true } }, { 睡裙: { keep: [] } },
    { 睡裙: { keep: { 新图: null } } }, { 睡裙: { keep: { 新图: true } } }, { 睡裙: { keep: { 新图: false } } },
    { 睡裙: { keep: { 领口: true }, remember: { 领口: '#5.1' } } }, { 睡裙: { keep: { '#1.2': '#5.1' } } },
    { 睡裙: { keep: { 领口: '#3.2' } } }, { 睡裙: { keep: { 领口: '#3.0' } } }, { 睡裙: { keep: { 领口: 'ffffffffff' } } },
    { 新记忆: { remember: true } }, { 睡裙: { keep: { '领口 ': 'aaaaaaaa' } } }]) {
    assert.throws(() => update({ images }, [first]), FocusToolArgsError);
  }
  const remove = { name: '睡裙', mode: 'retired', key: 'm2.1', turn: 2 };
  assert.throws(() => update({ keep: { 睡裙: null }, images: { 睡裙: { keep: { 领口: true } } } }, [first], [remove]), /removed memory/);
  for (const selector of ['#8.1', 'dddddddd']) assert.throws(() => resolvePictures({ args: { images: { name: { keep: { photo: selector } } } },
    history: { catalog }, before: 8, entries: [], key: 'm1' }), /before this call/);
  for (const rows of [[], {}, [null], [initial, initial], [{ ...initial, id: id('b') }], [{ ...initial, mode: 'retired' }],
    [{ ...initial, auto: true }], [{ ...initial, note: 'bad' }], [{ ...initial, source: 'aaaaaaaa' }]]) {
    assert.throws(() => validatePictures(rows, catalog, 9), FocusToolArgsError);
  }
  assert.throws(() => validatePictures([initial], catalog, 1), /before this call/);
});
