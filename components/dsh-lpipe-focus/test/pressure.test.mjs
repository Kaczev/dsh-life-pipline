import assert from 'node:assert/strict';
import test from 'node:test';
import { estimateBudget, evaluatePressure, measurePressure, resolveStepBudget } from '../src/pressure.mjs';
import { FOCUS_SOURCE_KIND } from '../src/render.mjs';
import { DEFAULT_CONFIG as config } from '../src/config.mjs';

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
    session: session(72_768), config, evs: messages.map(event),
    tokenMeter: {
      measure: () => ({ totalTokens: tokens }),
      estimateMessage: msg => msg.content.reduce((n, b) => n + (b.text?.length ?? 0), 0),
    },
    ...extra,
  };
}

test('DSH pressure uses window and headroom without subtracting the output cap', () => {
  assert.equal(estimateBudget(session(272_000)), 239_232);
  assert.equal(estimateBudget(session(272_000, 8192)), 239_232);
  assert.equal(estimateBudget(session(1_048_576, 256_000)), 943_718);
  assert.equal(estimateBudget(session(1_000_000, 4096)), 900_000);
  assert.equal(estimateBudget(session(36_000)), 3232, 'without tail retention the positive host trigger wins');
  assert.equal(estimateBudget(session(32_000, 2000)), 21_000);
  assert.equal(estimateBudget(session(4096, 4096)), Infinity);
  assert.equal(estimateBudget({}), Infinity);
});

const sourceRoute = { provider: 'local', model: 'large' };
const targetRoute = { provider: 'cloud', model: 'small' };
function routedAgent(adapterDefault = true) {
  const header = Object.freeze({
    config: Object.freeze({ ...sourceRoute, maxTokens: 8000, reasoningEffort: 'high' }),
    ...(adapterDefault && { adapterDefaults: { maxTokens: true } }),
    tools: [{ name: 'example' }],
  });
  return { session: {
    id: 'routed', requestHeader: () => header, requestContext: () => ({ ...sourceRoute, contextWindow: 1_000_000 }),
  } };
}

test('target pricing matches host model switches, partial overrides and the shared pressure meter', async () => {
  const agent = routedAgent();
  const { signal } = new AbortController();
  const calls = [];
  const llm = { resolveModelInfo: async (...args) => {
    calls.push(args);
    return { context: { contextWindow: 100_001 }, defaultMaxTokens: 2000 };
  } };
  const compaction = { config: { thresholdRatio: 0.75, headroomTokens: 10_000, modelPolicies: [
    { ...targetRoute, provider: 'local', thresholdRatio: 0.2 },
    { ...targetRoute, model: 'other', thresholdRatio: 0.3 },
    { ...targetRoute, headroomTokens: 20_000 },
  ] } };
  const step = await resolveStepBudget({ agent, signal, llm, modelSelection: targetRoute, compaction });
  assert.deepEqual(calls, [['cloud', 'small', signal]]);
  assert.deepEqual(step.header, { config: targetRoute, tools: agent.session.requestHeader().tools });
  assert.equal(step.budget, 75_000);
  compaction.config.modelPolicies.at(-1).headroomTokens = 40_000;
  assert.equal((await resolveStepBudget({ agent, llm, modelSelection: targetRoute, compaction })).budget, 60_001);
  const args = options(0, [], { ...step, session: agent.session, incoming: [text(100)] });
  args.tokenMeter.measure = (s, h) => {
    assert.equal(s, agent.session);
    assert.equal(h, step.header);
    return { totalTokens: step.budget - 100 };
  };
  assert.equal(measurePressure(args).tokens, step.budget, 'pending input counted exactly once');
  assert.equal(evaluatePressure(args).level, 'critical');
  assert.equal(evaluatePressure(args).budget, 75_000);
});

test('route fallback retains only caller limits, honors custom small-window headroom and an explicit zero', async () => {
  const llm = { resolveModelInfo: () => ({ context: { contextWindow: 32_000 }, defaultMaxTokens: 2000 }) };
  const modelSelection = { ...targetRoute, reasoningEffort: 'low' };
  const switched = await resolveStepBudget({ agent: routedAgent(false), llm, modelSelection });
  assert.deepEqual(switched.header.config, { ...modelSelection, maxTokens: 8000 });
  assert.equal(switched.budget, 16_800);
  const opts = { agent: routedAgent(), llm, modelSelection };
  assert.equal((await resolveStepBudget(opts)).budget, 21_000);
  const config = { headroomTokens: 24_000, thresholdRatio: 0.8, retainTail: true, retainTokens: 10_000,
    modelPolicies: [{ ...targetRoute, retainRatio: 0.1 }] };
  const resolve = () => resolveStepBudget({ ...opts, compaction: { config } });
  assert.equal((await resolve()).budget, 8000, 'route retention ratio replaces inherited absolute retention');
  config.modelPolicies = [{ ...targetRoute, headroomTokens: 0 }];
  assert.equal((await resolve()).budget, 25_600);
});

test('model lookup failure may reuse matching capacity but not stale switch capacity; abort propagates', async () => {
  const agent = routedAgent();
  const logs = [];
  const ctx = { agent, llm: { resolveModelInfo() { throw new Error('unavailable'); } }, onDiagnostic: d => logs.push(d) };
  assert.deepEqual(await resolveStepBudget({ ...ctx, modelSelection: sourceRoute }),
    { budget: 900_000, header: agent.session.requestHeader() });
  const step = await resolveStepBudget({ ...ctx, modelSelection: targetRoute });
  assert.equal(step.budget, Infinity);
  assert.equal(evaluatePressure(options(950_000, undefined, { ...step, session: agent.session })).level, 'elevated', 'only comfort window applies');
  assert.equal(evaluatePressure(options(950_000, undefined, { ...step, session: agent.session, config: { ...config, comfortTokens: 0 } })), null);
  assert.equal(logs[0].event, 'model-budget-error');
  assert.equal((await resolveStepBudget({ agent: { session: {} } })).budget, Infinity);
  const controller = new AbortController();
  await assert.rejects(resolveStepBudget({ agent, signal: controller.signal,
    llm: { async resolveModelInfo() { controller.abort(); } } }), { name: 'AbortError' });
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

test('the optional decimal comfort window only caps the normal reminder, not critical or recovery budgets', () => {
  const pressure = (tokens, comfortTokens = 256_000) => evaluatePressure(options(tokens, undefined,
    { budget: 900_000, config: { ...config, comfortTokens } }));
  assert.equal(pressure(255_999), null);
  assert.equal(pressure(256_000).level, 'elevated');
  assert.equal(pressure(256_000).budget, 900_000);
  assert.equal(pressure(764_999).level, 'elevated');
  assert.equal(pressure(765_000).level, 'critical');
  assert.equal(pressure(629_999, 0), null);
  assert.equal(pressure(630_000, 0).level, 'elevated');
  assert.equal(pressure(630_000, 640_000).level, 'elevated');
  assert.equal(pressure(765_000, 0).level, 'critical');
});

test('visible images include tool and incoming pictures but exclude projected and pre-marked omissions', () => {
  const args = options(0, [], { incoming: [user(2)] });
  const raw = { role: 'tool', content: pictures(50) };
  const tool = { seq: 42, type: 'tool/result', data: { message: raw } };
  args.evs.push(tool);
  args.session.deriveEventMessage = ev => {
    assert.equal(ev, tool);
    return { ...raw, content: raw.content.map((b, i) => ({ ...b, offloaded: i < 12 })) };
  };
  assert.deepEqual(evaluatePressure(args), { level: 'elevated', reason: 'image', imageCount: 40, budget: 40_000, tokens: 0 });
  assert.equal(raw.content[0].offloaded, undefined);
  args.incoming[0].content[1].offloaded = true;
  assert.equal(evaluatePressure(args), null);
});

test('only uncommitted images need route pricing; count actual images independently from the text projection', () => {
  const incoming = user(2);
  incoming.content[1].offloaded = true;
  incoming.content.push({ type: 'text', text: 'abc' });
  const calls = [];
  const llm = { imageRequestPricing(provider, model) {
    assert.deepEqual({ provider, model }, targetRoute);
    return { priceImages(images) {
      calls.push(images.length);
      return images.map(b => ({ visualTokens: b.offloaded ? 0 : 1500, text: 'img' }));
    } };
  } };
  const args = options(27_000, [user(2)], { incoming: [incoming], llm, header: { config: targetRoute } });
  args.tokenMeter.measure = () => ({ totalTokens: 27_000, nodes: [{ seq: 0, tokens: 3000 }] });
  assert.deepEqual(measurePressure(args), { tokens: 28_509, budget: 40_000, imageCount: 3, level: 'elevated', reason: 'context' });
  assert.deepEqual(calls, [2]);
  assert.equal(incoming.content[0].type, 'image');
  for (const priceImages of [() => [], () => { throw Error('gone'); }, () => [null, null]]) {
    llm.imageRequestPricing = () => ({ priceImages });
    assert.equal(measurePressure(args).tokens, 27_003);
  }
});

test('image and context signals coalesce at the highest attained level', () => {
  assert.equal(evaluatePressure(options(0, [user(39)])), null);
  assert.equal(evaluatePressure(options(28_000, [user(32)])).reason, 'context');
  assert.equal(evaluatePressure(options(34_000, [user(32)])).reason, 'context');
  assert.equal(evaluatePressure(options(28_000, [user(40)])).reason, 'both');
  assert.equal(evaluatePressure(options(34_000, [user(40)])).reason, 'both');
  assert.equal(evaluatePressure(options(34_000, [user(40)])).level, 'critical');
  assert.equal(evaluatePressure(options(0, [user(48)])).level, 'elevated');
  assert.equal(evaluatePressure(options(0, [user(8)], { config: { ...config, imageLimit: 8 } })).reason, 'image');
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

test('legacy character pressure can escalate once without suppressing the independent image reminder', () => {
  const legacy = user(0, focus('pressure', { form: 'notice', summary: '聚焦 · 上下文空间提醒' }));
  assert.equal(evaluatePressure(options(28_000, [text(500), legacy])), null);
  const history = [text(500), legacy];
  const critical = evaluatePressure(options(34_000, history));
  assert.equal(critical.level, 'critical');
  assert.equal(critical.reason, 'context');
  history.push(warn(critical));
  assert.equal(evaluatePressure(options(34_000, history)), null);
  history.push(user(40));
  const image = evaluatePressure(options(35_000, history));
  assert.equal(image.level, 'elevated');
  assert.equal(image.reason, 'image');
  history.push(warn(image));
  const retry = evaluatePressure(options(36_000, history));
  assert.equal(retry.level, 'critical');
  assert.equal(retry.reason, 'context');
  history.push(warn(retry), user(4));
  assert.equal(evaluatePressure(options(38_000, history)), null);
});

test('image and text nudges each fire once and an image-only change resets only image pacing', () => {
  const history = [user(40)];
  history.push(warn(evaluatePressure(options(0, history))), user(8));
  assert.equal(evaluatePressure(options(10_000, history)), null);
  history.push(text(100));
  const textWarning = evaluatePressure(options(28_000, history));
  assert.equal(textWarning.reason, 'context');
  history.push(warn(textWarning), user(40, focus('image-selection')));
  assert.equal(evaluatePressure(options(28_000, history)), null);
  history.push(user(1));
  const image = evaluatePressure(options(28_000, history));
  assert.equal(image.reason, 'image');
  history.push(warn(image));
  assert.equal(evaluatePressure(options(34_000, history)).reason, 'context');
});

test('a retained-heavy prefix gets one non-fold notice until enough genuine work arrives', () => {
  const history = [text(5000), user(0, focus('memory')), user(40, focus('references')), user(0, focus('continuity')),
    user(0, focus('image-ids')), user(0, focus('outstanding')), user(0, { kind: 'time-context' })];
  const state = { lastLayerIdx: 1 };
  assert.deepEqual(measurePressure(options(35_000, history, state)),
    { tokens: 35_000, budget: 40_000, imageCount: 40, level: 'critical', reason: 'both' });
  assert.equal(evaluatePressure(options(30_000, history, state)), null);
  const retained = evaluatePressure(options(35_000, history, state));
  assert.equal(retained.reason, 'context');
  assert.equal(retained.retained, true);
  history.push(warn(retained));
  assert.equal(evaluatePressure(options(35_000, history, state)), null);
  history.push(text(399));
  assert.equal(evaluatePressure(options(35_000, history, state)), null);
  history.push(text(1));
  assert.equal(evaluatePressure(options(35_000, history, state)).reason, 'context');
  assert.equal(evaluatePressure(options(35_000, history, state)).retained, undefined);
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
