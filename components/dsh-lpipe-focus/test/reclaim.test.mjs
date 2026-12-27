import assert from 'node:assert/strict';
import test from 'node:test';
import { planCollection } from '../src/reclaim.mjs';
import { buildFocusLayerMessage } from '../src/render.mjs';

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
    for (const { start, end, msg } of [...plan.spans].reverse()) evs.splice(start, end - start + 1, event(msg));
    assert.equal(tokens - total(), plan.stats.net);
    return plan.stats;
  };
  return { evs, history, add, collect, total, event };
}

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
