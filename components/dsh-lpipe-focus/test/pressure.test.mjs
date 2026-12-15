import assert from 'node:assert/strict';
import test from 'node:test';
import { estimateBudget, evaluatePressure, measurePressure } from '../src/pressure.mjs';
import { FOCUS_SOURCE_KIND } from '../src/render.mjs';

const config = { nudgePercent: 70, pressurePercent: 85, nudgeImages: 32, pressureImages: 40 };
const focus = (layer, data = {}) => ({ kind: FOCUS_SOURCE_KIND, layer, ...data });
const pictures = n => Array.from({ length: n }, () => ({ type: 'image' }));
const user = (n, source = { kind: 'user' }) => ({ role: 'user', source, content: pictures(n) });
const text = n => ({ role: 'assistant', content: [{ type: 'text', text: 'a'.repeat(n) }] });
const event = (msg, seq) => ({ seq, type: `${msg.role}/message`, data: msg.role === 'user' ? msg : { message: msg } });
const warn = result => user(0, focus(result.level === 'critical' ? 'pressure' : 'nudge', result));
const session = (contextWindow, maxTokens) => ({
  id: 'test', requestContext: () => ({ contextWindow }), requestHeader: () => ({ config: { maxTokens } }),
});

function options(tokens, messages = [text(1000)], extra = {}) {
  return {
    session: session(105_536), config, evs: messages.map(event),
    tokenMeter: {
      measure: () => ({ totalTokens: tokens }),
      estimateMessage: msg => msg.content.reduce((n, b) => n + (b.text?.length ?? 0), 0),
    },
    ...extra,
  };
}

test('default DSH budget accounts for output reservation and supports smaller or unknown routes', () => {
  assert.equal(estimateBudget(session(272_000)), 206_464);
  assert.equal(estimateBudget(session(272_000, 8192)), 198_272);
  assert.equal(estimateBudget(session(1_000_000, 4096)), 800_000);
  assert.equal(estimateBudget(session(32_000, 2000)), 21_000);
  assert.equal(estimateBudget(session(4096, 4096)), Infinity);
  assert.equal(estimateBudget({}), Infinity);
});

test('actual provider pressure, not character volume, controls the two levels', () => {
  const logs = [];
  assert.equal(evaluatePressure(options(27_999, [text(100_000)])), null);
  assert.deepEqual(evaluatePressure(options(28_000, undefined, { onDiagnostic: d => logs.push(d) })),
    { level: 'elevated', reason: 'context', budget: 40_000, tokens: 28_000, imageCount: 0 });
  assert.equal(logs[0].event, 'nudged');
  assert.equal(evaluatePressure(options(33_999)).level, 'elevated');
  assert.equal(evaluatePressure(options(34_000)).level, 'critical');
  const incoming = [{ ...text(32_000), role: 'user', source: { kind: 'user' } }];
  const args = options(0, [], { incoming, config: { ...config, nudgePercent: 50, pressurePercent: 80 } });
  assert.equal(evaluatePressure(args).level, 'critical');
  assert.equal(measurePressure(args).tokens, 32_000);
});

test('visible images include tool and incoming pictures but exclude projected and pre-marked omissions', () => {
  const args = options(0, [], { incoming: [user(2)] });
  const raw = { role: 'tool', content: pictures(50) };
  const tool = { seq: 42, type: 'tool/result', data: { message: raw } };
  args.evs.push(tool);
  args.session.deriveEventMessage = ev => {
    assert.equal(ev, tool);
    return { ...raw, content: raw.content.map((b, i) => ({ ...b, offloaded: i < 20 })) };
  };
  assert.deepEqual(evaluatePressure(args), { level: 'elevated', reason: 'image', imageCount: 32, budget: 40_000, tokens: 0 });
  assert.equal(raw.content[0].offloaded, undefined);
  args.incoming[0].content[1].offloaded = true;
  assert.equal(evaluatePressure(args), null);
});

test('image and context signals coalesce at the highest attained level', () => {
  assert.equal(evaluatePressure(options(28_000, [user(32)])).reason, 'both');
  assert.equal(evaluatePressure(options(34_000, [user(32)])).reason, 'context');
  assert.equal(evaluatePressure(options(28_000, [user(40)])).reason, 'image');
  assert.equal(evaluatePressure(options(34_000, [user(40)])).reason, 'both');
});

test('image pressure survives missing capacity or meter failure, and receipts stay JSON safe', () => {
  const logs = [];
  const o = options(0, [user(40)], {
    session: {}, tokenMeter: { measure() { throw new Error('no projection'); } }, onDiagnostic: d => logs.push(d),
  });
  const result = evaluatePressure(o);
  assert.equal(result.reason, 'image');
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
  assert.equal(logs[0].event, 'meter-error');
  assert.equal(evaluatePressure(options(99_000, [user(31)], { session: {} })), null);
});

test('incoming, replayed and historical reminders suppress duplication but allow escalation and one paced retry', () => {
  const nudge = warn(evaluatePressure(options(28_000)));
  assert.equal(evaluatePressure(options(28_000, undefined, { incoming: [nudge] })), null);
  const history = [text(1000), nudge];
  assert.equal(evaluatePressure(options(33_000, history)), null);
  const critical = evaluatePressure(options(34_000, history));
  assert.equal(critical.level, 'critical');
  history.push(warn(critical), text(5000));
  assert.equal(evaluatePressure(options(35_999, structuredClone(history))), null);
  assert.equal(evaluatePressure(options(30_000, history)), null);
  const retry = evaluatePressure(options(36_000, history));
  assert.equal(retry.level, 'critical');
  history.push(warn(retry));
  assert.equal(evaluatePressure(options(40_000, history)), null);
});

test('legacy character pressure upgrades without consuming either token or image retry budgets', () => {
  const legacy = user(0, focus('pressure', { form: 'notice', summary: '聚焦 · 上下文空间提醒' }));
  assert.equal(evaluatePressure(options(28_000, [text(500), legacy])), null);
  for (const [work, tokens, reason] of [[text(500), 34_000, 'context'], [user(40), 0, 'image']]) {
    const history = [work, legacy];
    const critical = evaluatePressure(options(tokens, history));
    assert.equal(critical.level, 'critical');
    assert.equal(critical.reason, reason);
    history.push(warn(critical));
    assert.equal(evaluatePressure(options(tokens, history)), null);
    history.push(user(4));
    const retry = evaluatePressure(options(tokens + 2000, history));
    assert.equal(retry.level, 'critical');
    history.push(warn(retry), user(4));
    assert.equal(evaluatePressure(options(tokens + 4000, history)), null);
  }
});

test('image growth can independently trigger a single critical retry', () => {
  const history = [user(40)];
  history.push(warn(evaluatePressure(options(0, history))), user(3));
  assert.equal(evaluatePressure(options(10_000, history)), null);
  history.push(user(1));
  const retry = evaluatePressure(options(10_000, history));
  assert.equal(retry.imageCount, 44);
  history.push(warn(retry), user(10));
  assert.equal(evaluatePressure(options(10_000, history)), null);
});

test('cleanup sees full pressure while new folds ignore fixed references, notices and tiny post-fold tails', () => {
  const history = [text(5000), user(0, focus('equivalence')), user(40, focus('references')),
    user(0, focus('image-ids')), user(0, focus('outstanding')), user(0, { kind: 'time-context' })];
  const state = { lastLayerIdx: 1 };
  assert.deepEqual(measurePressure(options(35_000, history, state)),
    { tokens: 35_000, budget: 40_000, imageCount: 40, level: 'critical', reason: 'both' });
  assert.equal(evaluatePressure(options(35_000, history, state)), null);
  history.push(text(399));
  assert.equal(evaluatePressure(options(35_000, history, state)), null);
  history.push(text(1));
  assert.equal(evaluatePressure(options(35_000, history, state)).reason, 'context');
  assert.equal(evaluatePressure(options(0, history, state)), null);
  history.push(user(1));
  assert.equal(evaluatePressure(options(0, history, state)).reason, 'image');
});

test('the validated layer index resets pacing and projected node prices avoid re-estimating old text', () => {
  const history = [user(0, focus('pressure')), user(0, focus('equivalence')), text(1)];
  const o = options(0, history, { lastLayerIdx: 1 });
  o.tokenMeter.measure = () => ({ totalTokens: 35_000, nodes: [0, 0, 500].map((tokens, seq) => ({ seq, tokens })) });
  o.tokenMeter.estimateMessage = () => assert.fail('price already available');
  assert.equal(evaluatePressure(o).level, 'critical');
});
