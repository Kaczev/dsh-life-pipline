import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { cacheObservation, createCacheProtection, learnProtection } from '../src/cache.mjs';

const MINUTE = 60_000;
const initial = { minutes: 60, misses: 0 };
const learned = { minutes: 240, misses: 0 };
const longHit = { gapMs: 12_587_516, input: 287_447, read: 287_360, rewritten: false };
const nearMiss = { ...longHit, read: 0 };

function pair({ provider = 'main', read = longHit.read, gapMs = longHit.gapMs } = {}) {
  const source = { kind: 'model', provider, model: 'model' };
  const start = (turn, time) => ({ type: 'step/start', time, data: { turn, step: 1 } });
  const message = (turn, time, usage) => ({
    type: 'assistant/message', time, surfaceOp: 'append',
    data: { turn, step: 1, message: { role: 'assistant', source: { ...source } }, usage },
  });
  return [
    start(1, 0),
    message(1, 5000, { inputTokens: 447, cacheReadTokens: 286_000, cacheWriteTokens: 1000, outputTokens: 200 }),
    { type: 'turn/end', time: 5000, data: { turn: 1, reason: { kind: 'completed' } } },
    start(2, 5000 + gapMs),
    message(2, 6500 + gapMs, { inputTokens: 288_000 - read, outputTokens: 15, cacheReadTokens: read }),
  ].map((ev, seq) => ({ ...ev, seq }));
}

test('DSH uses the previous total input and the actual idle period, never output or request duration', () => {
  const sample = cacheObservation(pair());
  assert.deepEqual(sample, { provider: 'main', ...longHit });
  assert.deepEqual(learnProtection({ minutes: 120, misses: 1 }, sample, 60), learned);
});

test('large stable hits jump to the next hour; partial hits and hits after rewrites extend by an hour', () => {
  const update = patch => learnProtection(initial, { ...longHit, ...patch }, 60).minutes;
  assert.equal(update({ input: 1000, read: 900 }), 240);
  assert.equal(update({ input: 1000, read: 899 }), 120);
  assert.equal(update({ read: 1 }), 120);
  assert.equal(update({ rewritten: true }), 120);
  assert.equal(update({ gapMs: 59 * MINUTE }), 60);
  assert.equal(update({ gapMs: 60 * MINUTE }), 120);
  assert.equal(update({ gapMs: 180 * MINUTE }), 240);
  assert.equal(update({ gapMs: 8 * 60 * MINUTE }), 360);
  assert.equal(learnProtection(learned, { ...longHit, gapMs: 9 * 60 * MINUTE }, 450).minutes, 450);
  assert.equal(learnProtection(initial, { ...longHit, gapMs: 90 * MINUTE, read: 1 }, 90).minutes, 150);
});

test('only three trustworthy explicit zeroes in the final hour shorten protection; valid reads clear misses', () => {
  let state = learned;
  const take = (patch = {}, floor = 60) => state = learnProtection(state, { ...nearMiss, ...patch }, floor);
  for (const patch of [{ gapMs: 240 * MINUTE }, { gapMs: 179 * MINUTE }, { rewritten: true }, { read: undefined }]) {
    assert.deepEqual(take(patch), learned);
  }
  assert.equal(take({ gapMs: 180 * MINUTE }).misses, 1);
  assert.equal(take().misses, 2);
  assert.deepEqual(take({ read: 1, gapMs: 5 * MINUTE }), learned);
  assert.equal(take().misses, 1);
  assert.equal(take().misses, 2);
  assert.deepEqual(take(), { minutes: 180, misses: 0 });
  state = { minutes: 100, misses: 2 };
  assert.deepEqual(take({ gapMs: 98 * MINUTE }, 90), { minutes: 90, misses: 0 });
  assert.deepEqual(take({ gapMs: 89 * MINUTE }, 90), { minutes: 90, misses: 0 });
});

test('a missing statistic, invalid route, failed attempt or incomplete pair cannot become a negative observation', () => {
  for (const mutate of [
    evs => { delete evs.at(-1).data.usage.cacheReadTokens; },
    evs => { delete evs[1].data.usage; },
    evs => { evs.at(-1).data.usage.inputTokens = NaN; },
    evs => { evs[1].data.usage.cacheWriteTokens = -1; },
    evs => { evs[1].data.message.source.provider = 'other'; },
    evs => { evs[1].data.message.source.model = 'other'; },
    evs => { evs[1].data.interrupted = true; },
    evs => { evs.at(-1).data.interrupted = true; },
    evs => { evs[2].data.reason.kind = 'error'; },
    evs => evs.splice(1, 0, { type: 'assistant/attempt' }),
    evs => evs.splice(4, 0, { type: 'assistant/attempt' }),
    evs => evs.splice(3, 0, { type: 'session/end-seed', data: { inherited: true } }),
    evs => evs.shift(), evs => evs.splice(3, 1),
  ]) {
    const events = pair({ read: 0 });
    mutate(events);
    assert.equal(cacheObservation(events), undefined, String(mutate));
  }
});

test('a changed prefix rules out misses but still admits positive observations', () => {
  for (const event of [
    { type: 'user/message', surfaceOp: { op: 'replace' } }, { type: 'request/header' }, { type: 'image/offload' },
    { type: 'developer/message' }, { type: 'system/message' }, { type: 'compaction/start' },
  ]) {
    for (const read of [0, 150_000]) {
      const events = pair({ read });
      events.splice(3, 0, event);
      const sample = cacheObservation(events);
      assert.equal(sample.rewritten, true);
      assert.deepEqual(learnProtection(learned, sample, 60), learned);
      if (read) assert.equal(learnProtection(initial, sample, 60).minutes, 120);
    }
  }
  const shorter = pair({ read: 0 });
  shorter.at(-1).data.usage.inputTokens = 1000;
  assert.equal(cacheObservation(shorter).rewritten, true);
});

function storage(t) {
  const root = mkdtempSync(join(tmpdir(), 'lpipe-focus-cache-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function harness(root, profile = 'desktop') {
  const hooks = new Map(), logs = [], disposers = [];
  const session = { id: 's', inheritedEventCount: 0 };
  const agent = { session };
  const services = {
    agents: { get: id => id === session.id ? agent : undefined },
    profileContext: { name: profile },
    llm: { listProviders: () => h.routes, listConfigurableProviders: () => h.directory },
    configEditor: { entries: () => h.rows },
  };
  const ctx = { get: key => services[key], on: (name, fn) => hooks.set(name, fn), effect: fn => disposers.push(fn()) };
  const h = {
    session, hooks, logs, enabled: true, floor: 60,
    routes: [{ id: 'other' }, { id: 'main' }],
    directory: [
      { provider: 'main', settingsNs: 'adapter', settingsPath: ['providers', 'main'], declared: true },
      { provider: 'other', settingsNs: 'row', settingsPath: [], declared: true },
      { provider: 'builtin', settingsNs: 'adapter', settingsPath: ['providers', 'builtin'], declared: false },
    ],
    rows: [{ options: { id: 'adapter', config: { providers: { main: { notForPersistence: true } } } } }, { options: { id: 'row' } }],
    emit(data) {
      const events = pair(data);
      session.readEvents = async (from, to) => events.slice(from, to);
      return hooks.get('session/event')(session, events.at(-1));
    },
    dispose: () => disposers.forEach(fn => fn()),
  };
  h.cache = createCacheProtection(ctx, { root, allowed: a => h.enabled && a === agent,
    loadConfig: () => ({ idleMinutes: h.floor }), onDiagnostic: entry => logs.push(entry) });
  return h;
}

test('live observation is gated and bounded; records survive reload without persisting prompt data or other profile settings', async t => {
  const root = storage(t), file = join(root, 'cache-desktop.json');
  const h = harness(root);
  h.enabled = false;
  await h.emit();
  h.enabled = true;
  h.session.inheritedEventCount = 2;
  await h.emit();
  h.session.inheritedEventCount = 0;
  await h.emit({ gapMs: MINUTE });
  assert.equal(existsSync(file), false);
  await h.emit();
  assert.deepEqual(h.cache.list(60), [{ provider: 'main', minutes: 240 }, { provider: 'other', minutes: 60 }]);
  assert.equal(h.cache.minutes('main', 450), 450);
  await h.emit({ read: 0 });
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { main: { minutes: 240, misses: 1, ns: 'adapter', path: ['providers', 'main'] } });
  h.dispose();
  const loaded = harness(root);
  assert.equal(loaded.cache.minutes('main', 60), 240);
  assert.equal(harness(root, 'web').cache.minutes('main', 60), 60);
  await loaded.emit({ read: 0 });
  await loaded.emit({ read: 0 });
  assert.equal(loaded.cache.minutes('main', 60), 180);
  assert.equal(loaded.logs.some(entry => entry.event === 'cache-error'), false);
});

test('a transient unload preserves learned protection; a settled provider deletion clears only its own record', async t => {
  const root = storage(t), h = harness(root);
  await h.emit();
  await h.emit({ provider: 'other' });
  const directory = h.directory;
  h.routes = [];
  h.directory = [];
  h.hooks.get('app-boot/config-reload')();
  assert.equal(h.cache.minutes('main', 60), 240);
  h.directory = [directory.at(-1)];
  h.hooks.get('settings/document-updated')('adapter');
  assert.equal(h.cache.minutes('main', 60), 240, 'still configured in the adapter dictionary');
  assert.equal(h.cache.minutes('other', 60), 240, 'standalone row still exists');
  delete h.rows[0].options.config.providers.main;
  h.hooks.get('settings/document-updated')('adapter');
  assert.equal(h.cache.minutes('main', 60), 60);
  assert.equal(h.cache.minutes('other', 60), 240);
  h.rows.pop();
  h.hooks.get('app-boot/config-reload')();
  assert.equal(h.cache.minutes('other', 60), 60);
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'cache-desktop.json'), 'utf8')), {});
});

test('a catalog-only route becoming dormant is not an explicit configuration deletion', async t => {
  const h = harness(storage(t));
  h.routes.push({ id: 'builtin' });
  await h.emit({ provider: 'builtin' });
  h.routes.pop();
  h.hooks.get('app-boot/config-reload')();
  assert.equal(h.cache.minutes('builtin', 60), 240);
  assert.ok(!h.cache.list(60).some(row => row.provider === 'builtin'));
});

test('failures and plugin disposal do not mutate a damaged file or late samples', async t => {
  const root = storage(t), file = join(root, 'cache-desktop.json');
  writeFileSync(file, '{oops');
  const h = harness(root);
  await h.emit();
  assert.ok(h.logs.some(entry => entry.event === 'cache-error'));
  assert.equal(readFileSync(file, 'utf8'), '{oops');
  const late = harness(root, 'web');
  const work = late.emit();
  late.dispose();
  await work;
  assert.equal(late.cache.minutes('main', 60), 60);
  assert.equal(existsSync(join(root, 'cache-web.json')), false);
});
