import assert from 'node:assert/strict';
import test from 'node:test';
import { planCollection } from '../src/reclaim.mjs';
import { buildFocusLayerMessage } from '../src/render.mjs';
import { collectFocusHistory } from '../src/tools.mjs';

// Use one token per character to make the budget and the stopping point exact.
function fixture() {
  const meter = { estimateMessage: msg => msg.content[0].text.length };
  const evs = [], events = [];
  const history = { visibleLayers: new Map(), retired: new Set(), currentPending: new Map(), layersByKey: new Map() };
  const event = data => {
    const ev = { seq: events.length, type: 'user/message', data };
    events.push(ev);
    if (data.source.layer === 'equivalence') history.visibleLayers.set(ev.seq, { kind: 'equivalence', layer: data.source });
    return ev;
  };
  const add = (id, size) => {
    const n = history.layersByKey.size + 1;
    const layer = { id, key: `${id}:${n}`, context: 'x'.repeat(size), supersedes: [] };
    history.layersByKey.set(layer.key, layer);
    evs.push(event(buildFocusLayerMessage({ key: `f${n}`, threads: [layer] })));
  };
  const total = () => evs.reduce((sum, ev) => sum + meter.estimateMessage(ev.data), 20);
  const collect = () => {
    const tokens = total();
    const plan = planCollection({ evs, events, history, tokens, budget: 1000, meter, config: { targetPercent: 40, nudgePercent: 70 } });
    assert.ok(plan);
    for (const { start, end, msg } of [...plan.spans].reverse()) {
      assert.deepEqual(JSON.parse(JSON.stringify(msg)), msg);
      evs.splice(start, end - start + 1, event(msg));
    }
    assert.equal(tokens - total(), plan.stats.net);
    return plan.stats;
  };
  return { evs, history, add, collect, total, event };
}

// A fully retired batch can disappear without ever emitting a projection.
// Leave one sibling active so the replacement itself must survive persistence.
function partiallyRetired(projection) {
  const first = buildFocusLayerMessage({ key: 'f1', todos: [], threads: [
    { id: 'old', key: 'old:1', context: 'obsolete.'.repeat(500), supersedes: [] },
    { id: 'other', key: 'other:1', context: 'still needed', supersedes: [] },
  ], ...(projection && { projection }) });
  const second = buildFocusLayerMessage({ key: 'f2', todos: [], threads: [
    { id: 'old', key: 'old:2', context: 'updated', supersedes: ['old:1'] },
  ] });
  const events = [first, second].map((data, seq) => ({ type: 'user/message', seq, data, surfaceOp: 'append' }));
  const tokens = events.reduce((sum, ev) => sum + Math.ceil(ev.data.content[0].text.length / 4), 0);
  const history = collectFocusHistory(events);
  assert.ok(history.retired.has('old:1'));
  return { evs: events, events, history, tokens, config: { nudgePercent: 70, targetPercent: 40 } };
}

for (const idle of [true, false]) {
  test(`a partial legacy batch without a prior projection survives ${idle ? 'idle' : 'pressure'} collection losslessly`, () => {
    const input = partiallyRetired();
    const plan = planCollection({ ...input, idle, budget: idle ? 900_000 : input.tokens });
    assert.equal(plan.stats.reason, idle ? 'idle' : 'threshold');
    assert.deepEqual(plan.spans.map(({ start, end }) => [start, end]), [[0, 0]]);
    const { msg } = plan.spans[0];
    assert.match(msg.content[0].text, /still needed/);
    assert.doesNotMatch(msg.content[0].text, /obsolete/);
    assert.deepEqual(msg.source.projection, { archived: [], short: [], omit: [] });
    assert.deepEqual(JSON.parse(JSON.stringify(msg)), msg);
    assert.equal(Object.hasOwn(input.events[0].data.source, 'projection'), false);
  });
}

test('idle collection preserves defined legacy directory fields independently', () => {
  for (const fields of [{ index: 'old directory' }, { ids: ['topic'] }, { index: 'directory', ids: ['topic'] }, { index: null }]) {
    const input = partiallyRetired(fields);
    const { spans: [{ msg }] } = planCollection({ ...input, idle: true, budget: 900_000 });
    assert.deepEqual(msg.source.projection, { archived: [], short: [], omit: [], ...fields });
    assert.deepEqual(JSON.parse(JSON.stringify(msg)), msg);
  }
});

test('retiring an old layer reaches 40% without reserving a hypothetical directory or archiving pending work', () => {
  const { evs, history, add, collect, total } = fixture();
  add('old', 630);
  add('pending', 290);
  history.retired.add('old:1');
  history.currentPending.set('pending', 'Await reply');
  assert.ok(total() >= 1000);
  const survivor = evs[1].data.content[0].text;
  assert.ok(survivor.length + 20 <= 400);
  assert.deepEqual(collect().archived, []);
  assert.deepEqual(evs.map(ev => ev.data.content[0].text), [survivor]);
});

test('repeated pressure collapses prior archive entries into one bounded, readable directory', () => {
  const { evs, add, collect, total } = fixture();
  for (let i = 0; i < 7; i++) {
    add('topic', 460);
    add('topic', 460);
    collect();
    assert.equal(evs.length, 1);
    assert.match(evs[0].data.content[0].text, /focus_read.*: topic$/);
    assert.ok(total() <= 400);
  }
  add('other', 460);
  add('other', 460);
  collect();
  assert.equal(evs.length, 1);
  assert.match(evs[0].data.content[0].text, /focus_read.*: topic, other$/);
});

test('old duplicate directories without structured IDs are consolidated from durable history', () => {
  const { evs, add, collect, event } = fixture();
  add('topic', 460);
  add('topic', 460);
  collect();
  const legacy = structuredClone(evs.pop().data);
  delete legacy.source.ids;
  for (let i = 0; i < 7; i++) evs.push(event(legacy));
  add('second', 660);
  collect();
  assert.equal(evs.length, 1);
  assert.deepEqual(evs[0].data.source.ids, ['topic', 'second']);
  assert.match(evs[0].data.content[0].text, /focus_read.*: topic, second$/);
});
