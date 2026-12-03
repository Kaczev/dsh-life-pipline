import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  applyToolMutation, applyUiMutation, createMemoryState, MemoryError, openMemoryStore,
  validateMemoryState, validateToolInput, validateUiInput, applySceneMutation,
  applyRecollectionMutation, readScene, currentScene, validateSceneInput, validateRecollectionInput, configureReview, nextReviewAt,
} from '../src/store.mjs';

const initialReview = { enabled: true, time: '04:00', nextReviewAt: nextReviewAt('04:00') };
const initialRecollections = { enabled: true, maxScenes: 12, maxEntries: 8, maxThoughts: 4, maxDescriptionLength: 64, maxTextLength: 160, staleAfterDays: 30, scenes: [], selections: [] };
const storeId = '8862812f-5a93-4948-b1ee-ef5417c2fe89';
const update = (id, text) => ({ action: 'update', id, text });
const remove = (id) => ({ action: 'remove', id });
const add = (kind, text) => ({ kind, action: 'add', text });
const config = (kind, enabled, maxEntries, maxTextLength) => ({
  kind, action: 'configure', config: { enabled, maxEntries, maxTextLength },
});
const isError = (code, info = {}) => ({ name: 'MemoryError', code, ...info });

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'dsh-memory-store-'));
  const dir = join(home, 'memory');
  const stores = [];
  t.after(async () => {
    await Promise.all(stores.map((store) => store.close()));
    await rm(home, { recursive: true, force: true });
  });
  return {
    home, dir, file: join(dir, 'state.json'), temp: join(dir, 'state.json.tmp'),
    initTemp: join(dir, 'state.json.init.tmp'), lock: join(dir, 'state.lock'),
    async open() { const store = await openMemoryStore(home); stores.push(store); return store; },
  };
}

const storeUrl = new URL('../src/store.mjs', import.meta.url).href;
function childHost(home, body) {
  return spawn(process.execPath, ['--input-type=module', '--eval', `
    import {openMemoryStore, applyUiMutation} from ${JSON.stringify(storeUrl)};
    import {writeFile} from 'node:fs/promises';
    import {join} from 'node:path';
    const home = process.argv[1];
    try { ${body} }
    catch (error) {
      if (error.code === 'store_locked') { process.send({locked: true}); process.disconnect(); }
      else throw error;
    }
  `, home], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
}

function nextMessage(child) {
  return new Promise((resolve, reject) => {
    const clear = () => { child.off('message', message); child.off('exit', exited); child.off('error', failed); };
    const message = (payload) => { clear(); resolve(payload); };
    const exited = (code, signal) => { clear(); reject(new Error(`Child exited before producing a result: ${code}/${signal}`)); };
    const failed = (error) => { clear(); reject(error); };
    child.once('message', message); child.once('exit', exited); child.once('error', failed);
  });
}

test('tool and UI shapes are exact; only the wish tool accepts a read', () => {
  const empty = {};
  assert.equal(validateToolInput('wishes', empty), empty);
  assert.throws(() => validateToolInput('settings', empty), isError('invalid_input'));
  assert.throws(() => applyToolMutation(createMemoryState(), 'wishes', empty), isError('invalid_input'));
  for (const invalid of [null, [], { id: 'foo' }, update('A', 'x'), update('a\n', 'x'), update('a--b', 'x'),
    update('a'.repeat(33), 'x'), update('a', ''), { ...remove('foo'), text: 'x' },
    { action: 'updat', id: 'foo', text: 'x' }, JSON.parse('{"__proto__":1}')]) {
    assert.throws(() => validateToolInput('wishes', invalid), isError('invalid_input'));
  }
  const long = update('2'.repeat(32), '😀'.repeat(501));
  assert.equal(validateToolInput('settings', long), long);
  const valid = config('wishes', false, 32, 500);
  assert.equal(validateUiInput(valid), valid);
  for (const invalid of [config('bad', false, 32, 500), config('wishes', 'false', 32, 500),
    config('wishes', true, 1.5, 500), config('wishes', true, 0, 500), config('wishes', true, 33, 500),
    config('wishes', true, 1, 501), { ...add('wishes', 'x'), id: 'a' }]) {
    assert.throws(() => validateUiInput(invalid), isError('invalid_input'));
  }
});

test('pure mutations enforce per-kind limits, normalize Unicode text and preserve entry IDs', () => {
  const state = createMemoryState(storeId);
  assert.deepEqual(state, {
    version: 6, modelTextHeadroom: true, review: initialReview, storeId, nextUiId: 1, allSessions: false, sharedLists: { wishes: false, settings: true, recollections: false },
    recollections: initialRecollections,
    wishes: { enabled: true, maxEntries: 8, maxTextLength: 120, entries: [] },
    settings: { enabled: true, maxEntries: 12, maxTextLength: 160, entries: [] },
  });
  assert.deepEqual(applyUiMutation(state, config('wishes', false, 1, 3)), { outcome: 'configured' });
  assert.deepEqual(applyUiMutation(state, add('wishes', ' 😺\r\n字 ')), { outcome: 'created', id: 'ui-1', text: '😺\n字' });
  const before = structuredClone(state);
  assert.throws(() => applyToolMutation(state, 'wishes', update('new', 'x')), isError('entry_limit', { limit: 1 }));
  assert.throws(() => applyToolMutation(state, 'wishes', update('ui-1', 'abcd')), isError('text_limit', { field: 'text', limit: 3 }));
  assert.throws(() => applyToolMutation(state, 'wishes', update('ui-1', ' \r\n ')), isError('empty_text'));
  assert.throws(() => applyUiMutation(state, config('wishes', true, 1, 2)), isError('text_limit', { field: 'maxTextLength', limit: 2 }));
  assert.throws(() => applyUiMutation(state, { kind: 'wishes', ...update('unknown', 'x') }), isError('not_found'));
  assert.throws(() => applyUiMutation(state, { kind: 'wishes', ...remove('unknown') }), isError('not_found'));
  assert.throws(() => applyToolMutation(state, 'wishes', update('ui-2', 'x')), isError('reserved_id'));
  assert.throws(() => applyToolMutation(state, 'wishes', remove('unknown')), isError('not_found'));
  assert.deepEqual(state, before);
  assert.deepEqual(applyToolMutation(state, 'wishes', update('ui-1', '🧪')), { outcome: 'updated', id: 'ui-1', text: '🧪' });
  assert.deepEqual(applyToolMutation(state, 'settings', update('my-id', ' x\ry ')), { outcome: 'created', id: 'my-id', text: 'x\ny' });
  assert.deepEqual(applyToolMutation(state, 'settings', update('my-id', 'x')), { outcome: 'updated', id: 'my-id', text: 'x' });
  assert.deepEqual(applyToolMutation(state, 'wishes', remove('ui-1')), { outcome: 'removed', id: 'ui-1' });
  assert.equal(applyUiMutation(state, add('settings', 'x')).id, 'ui-2');
  assert.throws(() => applyUiMutation(state, config('settings', true, 1, 20)), isError('entry_limit', { field: 'maxEntries', limit: 1 }));
  assert.equal(validateMemoryState(state), state);
});

test('both v1 formats migrate lazily, preserving existing sharing, list configuration and IDs', async t => {
  const f = await fixture(t);
  await mkdir(f.dir);
  const legacy = {
    version: 1, storeId, nextUiId: 4,
    wishes: { enabled: false, maxEntries: 3, maxTextLength: 10, entries: [{ id: 'ui-2', text: 'wish' }] },
    settings: { enabled: true, maxEntries: 4, maxTextLength: 20, entries: [{ id: 'ui-3', text: 'existing' }] },
  };
  for (const scope of [{}, { allSessions: false }, { allSessions: true }]) {
    const source = JSON.stringify({ ...legacy, ...scope });
    await writeFile(f.file, source);
    const store = await f.open();
    const allSessions = scope.allSessions ?? false;
    const expected = { ...legacy, version: 6, modelTextHeadroom: true, review: initialReview, allSessions, sharedLists: { wishes: allSessions, settings: true, recollections: false }, recollections: initialRecollections };
    assert.deepEqual(store.read(), expected);
    assert.equal(await readFile(f.file, 'utf8'), source);
    await store.transact(draft => { draft.sharedLists.settings = false; });
    await store.close();
    expected.sharedLists.settings = false;
    const reopened = await f.open();
    assert.deepEqual(reopened.read(), expected);
    assert.deepEqual(JSON.parse(await readFile(f.file, 'utf8')), expected);
    await reopened.close();
  }
});

test('v2 preserves per-list sharing and entries without rewriting on read', async t => {
  const f = await fixture(t); await mkdir(f.dir);
  const { recollections, review, modelTextHeadroom, ...v2 } = createMemoryState(storeId);
  v2.version = 2; v2.sharedLists = { wishes: true, settings: false }; v2.allSessions = true;
  v2.settings.entries.push({ id: 'existing', text: 'old' });
  const bytes = JSON.stringify(v2); await writeFile(f.file, bytes);
  const store = await f.open();
  assert.deepEqual(store.read(), { ...v2, version: 6, modelTextHeadroom, review: initialReview, sharedLists: { ...v2.sharedLists, recollections: false }, recollections });
  assert.equal(await readFile(f.file, 'utf8'), bytes);
});

test('v3 keeps original IDs and selections; persists the migration baseline alongside review and kinds', async t => {
  const f = await fixture(t); await mkdir(f.dir);
  const state = createMemoryState(storeId);
  applySceneMutation(state, { scene: 'old', description: 'Old scene', select: true }, 'main');
  applyRecollectionMutation(state, { id: 'old-note', text: 'Original' }, 'main');
  delete state.recollections.staleAfterDays; delete state.recollections.scenes[0].createdAt; delete state.recollections.scenes[0].loadedAt;
  delete state.review; delete state.modelTextHeadroom; delete state.recollections.maxThoughts; state.version = 3;
  delete state.recollections.scenes[0].entries[0].kind;
  const original = JSON.stringify(state); await writeFile(f.file, original);
  const store = await f.open();
  assert.deepEqual(JSON.parse(await readFile(f.file, 'utf8')), store.read());
  assert.deepEqual(store.read().review, initialReview);
  assert.equal(currentScene(store.read(), 'main'), 'old');
  assert.deepEqual(readScene(store.read(), 'old').entries, [{ id: 'old-note', text: 'Original', kind: 'recollection' }]);
  await store.transact(s => {
    configureReview(s, { enabled: true, time: '21:00' }, +new Date(2026, 0, 1));
    applyRecollectionMutation(s, { id: 'new-note', text: 'Possibly', kind: 'thought' }, 'main');
  });
  const saved = store.read(); await store.close();
  assert.deepEqual((await f.open()).read(), saved);
});

test('v4 scene migration uses first-open time once and rejects unexpected legacy fields without rewriting', async t => {
  const f = await fixture(t); await mkdir(f.dir);
  const state = createMemoryState(storeId), group = state.recollections;
  state.version = 4; delete state.modelTextHeadroom; delete group.staleAfterDays;
  group.scenes.push({ scene: 'old', description: 'Old scene', entries: [{ id: 'idea', text: 'Keep', kind: 'thought' }] });
  group.selections.push({ sessionId: 'other', scene: 'old' });
  for (const version of [3, 4]) {
    const legacy = structuredClone(state); legacy.version = version;
    if (version === 3) { delete legacy.review; delete legacy.recollections.maxThoughts; delete legacy.recollections.scenes[0].entries[0].kind; }
    for (const mutate of [s => { s.recollections.staleAfterDays = 99; }, s => { s.recollections.scenes[0].loadedAt = 20; }]) {
      const bad = structuredClone(legacy); mutate(bad);
      const bytes = JSON.stringify(bad); await writeFile(f.file, bytes);
      await assert.rejects(f.open(), isError('store_corrupt'));
      assert.equal(await readFile(f.file, 'utf8'), bytes);
    }
  }
  await writeFile(f.file, JSON.stringify(state));
  const start = Date.now(), store = await f.open(), migrated = store.read();
  const scene = migrated.recollections.scenes[0];
  assert.ok(scene.loadedAt >= start && scene.loadedAt <= Date.now());
  assert.equal(scene.createdAt, scene.loadedAt);
  assert.deepEqual(scene.entries, group.scenes[0].entries);
  assert.deepEqual(migrated.review, state.review);
  assert.equal(currentScene(migrated, 'other'), 'old');
  await store.close();
  assert.deepEqual((await f.open()).read(), migrated);
});

test('v5 opts into headroom without rewriting existing data; opting out survives reopening', async t => {
  const f = await fixture(t); await mkdir(f.dir);
  const { modelTextHeadroom, ...v5 } = createMemoryState(storeId);
  v5.version = 5;
  applySceneMutation(v5, { scene: 'books', description: 'Reading', select: true }, 'main');
  applyRecollectionMutation(v5, { id: 'keep', text: 'Original', kind: 'thought' }, 'main');
  applyToolMutation(v5, 'settings', update('stable', 'User setting'));
  const bytes = JSON.stringify(v5);
  await writeFile(f.file, bytes);
  const store = await f.open();
  const expected = { ...v5, version: 6, modelTextHeadroom };
  assert.deepEqual(store.read(), expected);
  assert.equal(await readFile(f.file, 'utf8'), bytes);
  await store.transact(state => { state.modelTextHeadroom = false; });
  await store.close();
  assert.deepEqual((await f.open()).read(), { ...expected, modelTextHeadroom: false });
  for (const modelTextHeadroom of [null, 0, 'false', undefined]) {
    assert.throws(() => validateMemoryState({ ...expected, modelTextHeadroom }), isError('store_corrupt'));
  }
});

test('only selection refreshes the load timestamp; exit is session-local and non-destructive', t => {
  let now = 1000; t.mock.method(Date, 'now', () => now);
  const state = createMemoryState(storeId), scene = 'books';
  applySceneMutation(state, { scene, description: 'Reading' });
  assert.equal(readScene(state, scene).loadedAt, null);
  now++; applySceneMutation(state, { scene, select: true }, 'a');
  now++; applySceneMutation(state, { scene, select: true }, 'b');
  const loaded = now; now++;
  applyRecollectionMutation(state, { id: 'note', text: 'Keep' }, 'a');
  applySceneMutation(state, { scene, description: 'Books' });
  assert.equal(readScene(state, scene).loadedAt, loaded);
  for (const args of [{ scene: '', select: true }, { scene: '', remove: true }, { scene: '', description: 'New' }]) {
    assert.throws(() => applySceneMutation(state, args, 'a'), isError('invalid_input'));
  }
  applySceneMutation(state, { scene: '' }, 'a');
  assert.equal(currentScene(state, 'a'), null); assert.equal(currentScene(state, 'b'), scene);
  assert.equal(readScene(state, scene).entries[0].text, 'Keep');
  assert.equal(readScene(state, scene).loadedAt, loaded);
  for (const field of ['createdAt', 'loadedAt']) {
    const bad = structuredClone(state); bad.recollections.scenes[0][field] = 'yesterday';
    assert.throws(() => validateMemoryState(bad), isError('store_corrupt'));
  }
  for (const staleAfterDays of [0, 3651, 1.5, '2']) {
    const { scenes, selections, ...config } = state.recollections;
    assert.throws(() => applyUiMutation(state, { kind: 'recollections', action: 'configure', config: { ...config, staleAfterDays } }), isError('invalid_input', { field: 'staleAfterDays' }));
  }
});

test('kind quotas are independent, conversions atomic and short names shared', () => {
  const state = createMemoryState();
  applySceneMutation(state, { scene: 'scene', description: 'Demo', select: true }, 'session');
  const write = input => applyRecollectionMutation(state, input, 'session');
  const ui = (action, input) => applyUiMutation(state, { kind: 'recollections', scene: 'scene', action, ...input });
  Object.assign(state.recollections, { maxEntries: 1, maxThoughts: 1 });
  write({ id: 'one', text: 'one' });
  ui('addEntry', { id: 'two', text: 'two', entryKind: 'thought' });
  assert.equal(write({ id: 'two', text: 'edited' }).kind, 'thought');
  const before = structuredClone(state);
  assert.throws(() => write({ id: 'one', text: 'new', kind: 'thought' }), isError('entry_limit', { field: 'maxThoughts' }));
  assert.throws(() => ui('updateEntry', { id: 'two', text: 'new', entryKind: 'recollection' }), isError('entry_limit', { field: 'maxEntries' }));
  assert.throws(() => ui('addEntry', { id: 'one', text: 'new', entryKind: 'thought' }), isError('already_exists'));
  assert.throws(() => write({ id: 'two', remove: true, kind: 'thought' }), isError('invalid_input'));
  assert.throws(() => write({ id: 'two', text: 'bad', kind: 'other' }), isError('invalid_input'));
  assert.deepEqual(state, before);
  write({ id: 'one', remove: true });
  assert.equal(ui('updateEntry', { id: 'two', text: 'fact', entryKind: 'recollection' }).kind, 'recollection');
  assert.equal(validateMemoryState(state), state);
});

test('review uses local calendar days and preserves overdue deadlines on unchanged saves', () => {
  const state = createMemoryState(), at = (day, h, m = 0) => +new Date(2026, 0, day, h, m);
  assert.equal(nextReviewAt('04:00', at(1, 3, 59)), at(1, 4));
  assert.equal(nextReviewAt('04:00', at(1, 4)), at(2, 4));
  const on = { enabled: true, time: '04:00' };
  configureReview(state, { ...on, enabled: false }, at(1, 0));
  configureReview(state, on, at(1, 0)); configureReview(state, on, at(3, 10));
  assert.equal(state.review.nextReviewAt, at(1, 4));
  configureReview(state, { ...on, time: '03:30' }, at(3, 10));
  assert.equal(state.review.nextReviewAt, at(4, 3, 30));
  configureReview(state, { enabled: false, time: '19:15' }, at(3, 12));
  assert.equal(state.review.nextReviewAt, null);
  for (const time of ['4:00', '04:00\n', '24:00', '10:60']) assert.throws(() => configureReview(state, { ...on, time }), isError('invalid_input'));
  for (const review of [{ ...on, nextReviewAt: null }, { enabled: false, time: '04:00', nextReviewAt: at(1, 4) }, { ...on, nextReviewAt: 'later' }]) {
    assert.throws(() => validateMemoryState({ ...state, review }), isError('store_corrupt'));
  }
});

test('scene browsing is isolated, selections persist per session, deletion clears all references', async t => {
  const f = await fixture(t), store = await f.open();
  const a = 'session-a', b = '__proto__';
  await store.transact(s => {
    applySceneMutation(s, { scene: 'books', description: 'Reading', select: true }, a);
    applySceneMutation(s, { scene: 'journal', description: 'Life', select: true }, b);
    applyRecollectionMutation(s, { id: 'first-day', text: 'Tea' }, a);
    applyRecollectionMutation(s, { id: 'first-day', text: 'Coffee' }, b);
    assert.throws(() => applySceneMutation(s, { scene: 'books', remove: true }), isError('scene_not_empty'));
  });
  await store.close(); const reopened = await f.open();
  const state = reopened.read(); const other = readScene(state, 'journal'); other.entries[0].text = 'external';
  assert.equal(currentScene(state, a), 'books'); assert.equal(currentScene(state, b), 'journal');
  assert.equal(readScene(state, 'journal').entries[0].text, 'Coffee');
  assert.throws(() => applyRecollectionMutation(state, { id: 'lost', text: 'Tea' }, 'unknown'), isError('no_current_scene'));
  await reopened.transact(s => {
    applySceneMutation(s, { scene: 'books', select: true }, b);
    applyRecollectionMutation(s, { id: 'first-day', remove: true }, a);
    applySceneMutation(s, { scene: 'books', remove: true });
    assert.deepEqual(s.recollections.selections, []);
    assert.equal(readScene(s, 'journal').entries[0].text, 'Coffee');
  });
});

test('recollection settings enforce every capacity without truncating; UI editing is independent of selection', () => {
  const s = createMemoryState(storeId), ui = (action, args) => applyUiMutation(s, {kind:'recollections', action, ...args});
  const config = {enabled:false,maxScenes:2,maxEntries:2,maxThoughts:4,maxDescriptionLength:2,maxTextLength:2,staleAfterDays:30};
  ui('configure', { config });
  for (const scene of ['one','two']) ui('createScene',{scene,description:'🎈字'});
  for (const id of ['first','second']) ui('addEntry',{scene:'one',id,text:'字🎈'});
  assert.throws(() => ui('addEntry',{scene:'one',id:'first',text:'x'}), isError('already_exists'));
  assert.throws(() => ui('updateEntry',{scene:'one',id:'absent',text:'x'}), isError('not_found'));
  assert.throws(() => ui('createScene',{scene:'three',description:'x'}), isError('scene_limit'));
  assert.throws(() => ui('addEntry',{scene:'one',id:'third',text:'x'}), isError('entry_limit'));
  assert.throws(() => ui('updateScene',{scene:'two',description:'abc'}), isError('text_limit'));
  assert.throws(() => ui('updateEntry',{scene:'one',id:'first',text:'abc'}), isError('text_limit'));
  const before = structuredClone(s);
  for (const field of ['maxScenes','maxEntries','maxDescriptionLength','maxTextLength']) {
    assert.throws(() => ui('configure',{config:{...config,[field]:1}}), { field });
  }
  assert.deepEqual(s, before);
  ui('updateScene',{scene:'one',description:'新'}); ui('updateEntry',{scene:'one',id:'first',text:'好'});
  ui('removeEntry',{scene:'one',id:'first'}); ui('removeScene',{scene:'two'});
  assert.equal(validateMemoryState(s), s); assert.deepEqual(s.recollections.selections, []);
});

test('scene and entry tools reject invalid names and contradictory actions', () => {
  for (const valid of ['2d-art', 'a-2', '0', 'a'.repeat(32)]) {
    assert.equal(validateSceneInput({ scene: valid }).scene, valid);
    assert.equal(validateRecollectionInput({ id: valid, text: 'x' }).id, valid);
    assert.equal(validateToolInput('wishes', update(valid, 'x')).id, valid);
  }
  for (const bad of ['A', 'a--b', '-a', 'a-', 'x\n', 'a'.repeat(33), '__proto__', '２d']) {
    assert.throws(() => validateSceneInput({scene:bad}), isError('invalid_input'));
    assert.throws(() => validateRecollectionInput({id:bad,text:'x'}), isError('invalid_input'));
  }
  for (const input of [{scene:'one',select:false},{scene:'one',remove:true,description:'x'},{scene:'one',select:true,remove:true}]) {
    assert.throws(() => validateSceneInput(input), isError('invalid_input'));
  }
  assert.throws(() => validateRecollectionInput({id:'one',remove:true,text:'x'}), isError('invalid_input'));
});

test('malformed scope data is rejected without rewriting the store', async t => {
  const f = await fixture(t);
  await mkdir(f.dir);
  const { sharedLists, ...metadata } = createMemoryState(storeId);
  for (const invalid of [metadata, { ...metadata, version: 1, allSessions: 'false' },
    { ...metadata, version: 1, sharedLists }, { ...metadata, sharedLists: null },
    { ...metadata, sharedLists: { settings: true } }, { ...metadata, sharedLists: { ...sharedLists, wishes: 1 } },
    { ...metadata, sharedLists: { ...sharedLists, extra: true } }]) {
    const source = JSON.stringify(invalid);
    await writeFile(f.file, source);
    await assert.rejects(f.open(), isError('store_corrupt'));
    assert.equal(await readFile(f.file, 'utf8'), source);
  }
});

test('queued writes read their predecessor; rejected drafts and snapshots cannot change state', async (t) => {
  const f = await fixture(t);
  const archive = join(f.home, 'archive');
  await mkdir(archive); await writeFile(join(archive, 'manifest.json'), 'old archive');
  const store = await f.open();
  const storeId = store.read().storeId;
  const seedSnapshot = store.read(); seedSnapshot.wishes.entries.push({ id: 'fake', text: 'x' });
  const gate = Promise.withResolvers(), started = Promise.withResolvers();
  const calls = [];
  const first = store.transact(async (draft) => {
    calls.push(draft.nextUiId);
    started.resolve(); await gate.promise;
    const result = applyUiMutation(draft, add('wishes', 'first'));
    return { result, draft };
  });
  const rejected = store.transact((draft) => {
    calls.push(draft.nextUiId);
    applyUiMutation(draft, add('settings', 'not committed'));
    throw new MemoryError('rejected', 'rejected');
  });
  const rejection = assert.rejects(rejected, isError('rejected'));
  const third = store.transact((draft) => {
    calls.push(draft.nextUiId);
    return applyUiMutation(draft, add('settings', 'second'));
  });
  await started.promise;
  try { assert.equal(store.read().nextUiId, 1); assert.deepEqual(store.read().wishes.entries, []); }
  finally { gate.resolve(); }
  const { result, draft } = await first;
  assert.equal(result.id, 'ui-1'); draft.wishes.entries[0].text = 'external';
  await rejection;
  assert.equal((await third).id, 'ui-2');
  assert.deepEqual(calls, [1, 2, 2]);
  assert.deepEqual(store.read().wishes.entries, [{ id: 'ui-1', text: 'first' }]);
  assert.deepEqual(JSON.parse(await readFile(f.file, 'utf8')), store.read());
  await store.transact((draft) => applyUiMutation(draft, { kind: 'wishes', ...remove('ui-1') }));
  await assert.rejects(store.transact((draft) => { draft.wishes.entries.push({ id: 'ui-1', text: 'reuse' }); }), isError('store_corrupt'));
  await assert.rejects(store.transact((draft) => { draft.nextUiId -= 1; }), isError('store_corrupt'));
  await store.close();
  assert.throws(() => store.read(), isError('store_closed'));
  await assert.rejects(store.transact(() => {}), isError('store_closed'));
  const reopened = await f.open();
  assert.equal(reopened.read().storeId, storeId);
  assert.deepEqual(reopened.read().wishes.entries, []);
  assert.equal((await reopened.transact((draft) => applyUiMutation(draft, add('wishes', 'third')))).id, 'ui-3');
  assert.equal(await readFile(join(archive, 'manifest.json'), 'utf8'), 'old archive');
});

test('close seals the queue but drains already admitted writes before releasing the lock', async (t) => {
  const f = await fixture(t), store = await f.open();
  const gate = Promise.withResolvers();
  const task = store.transact(async (draft) => { await gate.promise; return applyUiMutation(draft, add('wishes', 'queued')); });
  const closing = store.close();
  assert.equal(store.close(), closing);
  try {
    await assert.rejects(store.transact(() => {}), isError('store_closed'));
    await assert.rejects(f.open(), isError('store_locked'));
  } finally { gate.resolve(); }
  assert.equal((await task).id, 'ui-1');
  await closing;
  const reopened = await f.open();
  assert.equal(reopened.read().wishes.entries[0].text, 'queued');
});

test('recovery discards only uncommitted temporary files and fails closed when canonical state is missing or corrupt', async (t) => {
  const f = await fixture(t);
  await mkdir(f.dir);
  await writeFile(f.initTemp, 'incomplete initialization');
  const store = await f.open();
  await store.transact((draft) => applyUiMutation(draft, add('wishes', 'committed')));
  await store.close();
  await writeFile(f.temp, JSON.stringify(createMemoryState(storeId)));
  const reopened = await f.open();
  assert.equal(reopened.read().wishes.entries[0].text, 'committed');
  assert.deepEqual((await readdir(f.dir)).sort(), ['state.json', 'state.lock']);
  await reopened.close();
  const valid = JSON.stringify(createMemoryState(storeId));
  for (const [invalid, code] of [[Buffer.from([0xff]), 'store_corrupt'], ['{', 'store_corrupt'],
    [JSON.stringify({ ...createMemoryState(storeId), version: 7 }), 'store_version'],
    [JSON.stringify({ ...createMemoryState(storeId), nextUiId: 0 }), 'store_corrupt']]) {
    await writeFile(f.file, invalid); await writeFile(f.temp, valid);
    await assert.rejects(f.open(), isError(code));
    assert.deepEqual(await readFile(f.file), Buffer.from(invalid));
    assert.equal(await readFile(f.temp, 'utf8'), valid);
    assert.deepEqual((await readdir(f.dir)).sort(), ['state.json', 'state.json.tmp']);
  }
  await unlink(f.file);
  await assert.rejects(f.open(), isError('store_corrupt'));
  assert.equal(await readFile(f.temp, 'utf8'), valid);
  await writeFile(f.file, valid);
  assert.equal((await f.open()).read().storeId, storeId);
});

test('a transaction I/O fault preserves the canonical state and poisons the handle until reopen', async (t) => {
  const f = await fixture(t), store = await f.open();
  const before = await readFile(f.file, 'utf8');
  await mkdir(f.temp);
  await assert.rejects(store.transact((draft) => applyUiMutation(draft, add('settings', 'not committed'))), isError('store_io'));
  assert.throws(() => store.read(), isError('store_io'));
  await assert.rejects(store.transact(() => {}), isError('store_io'));
  assert.equal(await readFile(f.file, 'utf8'), before);
  await store.close();
  await assert.rejects(f.open(), isError('store_corrupt'));
  await rmdir(f.temp);
  assert.deepEqual((await f.open()).read(), JSON.parse(before));
});

test('cross-process lock excludes a live owner; concurrent stale-lock recovery allows exactly one writer', { timeout: 15_000 }, async (t) => {
  const f = await fixture(t);
  const host = childHost(f.home, `
    const store = await openMemoryStore(home);
    await store.transact(draft => applyUiMutation(draft, {kind:'wishes',action:'add',text:'committed before crash'}));
    await writeFile(join(home, 'memory', 'state.json.tmp'), '{incomplete');
    process.send({held: true}); process.on('message', () => {});
  `);
  const hostExit = once(host, 'exit');
  let deadOwner;
  try {
    assert.deepEqual(await nextMessage(host), { held: true });
    [deadOwner] = await readdir(f.lock);
    // A separate runtime must not steal the lock even though the temp exists.
    const probe = childHost(f.home, `await openMemoryStore(home); throw new Error('Unexpectedly acquired a live lock');`);
    const probeExit = once(probe, 'exit');
    assert.deepEqual(await nextMessage(probe), { locked: true });
    assert.equal((await probeExit)[0], 0);
  } finally {
    host.kill('SIGKILL'); await hostExit;
  }
  await mkdir(join(f.dir, `lock-${deadOwner}`, deadOwner), { recursive: true });
  const raceBody = `
    const store = await openMemoryStore(home);
    const previous = store.read().wishes.entries;
    const result = await store.transact(draft => applyUiMutation(draft, {kind:'settings',action:'add',text:'after recovery'}));
    process.on('message', async () => { await store.close(); process.disconnect(); });
    process.send({previous, result});
  `;
  const racers = Array.from({ length: 5 }, () => childHost(f.home, raceBody));
  const exits = racers.map((child) => once(child, 'exit'));
  try {
    const results = await Promise.all(racers.map(nextMessage));
    assert.equal(results.filter((result) => result.locked).length, 4);
    const winner = results.findIndex((result) => !result.locked);
    assert.deepEqual(results[winner], {
      previous: [{ id: 'ui-1', text: 'committed before crash' }],
      result: { outcome: 'created', id: 'ui-2', text: 'after recovery' },
    });
    racers[winner].send('close');
    assert.deepEqual((await Promise.all(exits)).map(([code]) => code), [0, 0, 0, 0, 0]);
  } finally {
    for (const child of racers) if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
    await Promise.allSettled(exits);
  }
  const final = await f.open();
  assert.equal(final.read().nextUiId, 3);
  assert.deepEqual((await readdir(f.dir)).sort(), ['state.json', 'state.lock']);
});

test('unverifiable owners are left in place and empty interrupted locks can be acquired', async (t) => {
  const f = await fixture(t);
  await mkdir(f.lock, { recursive: true }); await mkdir(join(f.lock, 'unknown-owner'));
  await assert.rejects(f.open(), isError('store_locked'));
  assert.deepEqual(await readdir(f.lock), ['unknown-owner']);
  await rm(join(f.lock, 'unknown-owner'), { recursive: true });
  assert.equal((await f.open()).read().version, 6);
});
