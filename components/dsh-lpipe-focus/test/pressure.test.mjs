import assert from 'node:assert/strict';
import test from 'node:test';
import { estimateBudget, evaluatePressure, measurePressure, resolveStepBudget } from '../src/pressure.mjs';
import { buildPressureMessage, FOCUS_SOURCE_KIND } from '../src/render.mjs';
import { reviewNotice } from '../src/evidence.mjs';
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
  assert.equal(evaluatePressure(options(950_000, undefined, { ...step, session: agent.session })).level, 'comfort', 'only comfort window applies');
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

test('the optional decimal comfort window leaves percentage thresholds and recovery budgets unchanged', () => {
  const pressure = (tokens, comfortTokens = 256_000) => evaluatePressure(options(tokens, undefined,
    { budget: 900_000, config: { ...config, comfortTokens } }));
  assert.equal(pressure(255_999), null);
  assert.equal(pressure(256_000).level, 'comfort');
  assert.equal(pressure(256_000).budget, 900_000);
  assert.equal(pressure(764_999).level, 'elevated');
  assert.equal(pressure(765_000).level, 'critical');
  assert.equal(pressure(629_999, 0), null);
  assert.equal(pressure(630_000, 0).level, 'elevated');
  assert.equal(pressure(630_000, 640_000).level, 'elevated');
  assert.equal(pressure(765_000, 0).level, 'critical');
});

test('comfort can be deferred without forfeiting the later pressure notices or repeating on growth', () => {
  const history = [text(1)];
  function check(tokens) {
    const result = evaluatePressure(options(tokens, structuredClone(history), { budget: 900_000 }));
    if (!result) return null;
    const notice = buildPressureMessage(result);
    history.push(notice);
    return notice;
  }
  const comfort = check(256_000);
  assert.equal(comfort.source.level, 'comfort');
  assert.equal(comfort.source.summary, '聚焦 · 舒适提醒');
  assert.equal(comfort.content[0].text.replace(/\s+/g, ' '), [
    '<system-reminder> Your working context has reached its preferred size.',
    'Consider folding with `focus_equate`, especially if details from separate activities have accumulated.',
    'If your current work still benefits from keeping this much context directly available, you may continue without folding.',
    'Reconsider folding when that need passes. </system-reminder>',
  ].join(' '));
  assert.doesNotMatch(comfort.content[0].text, /pressure|fold soon/i);
  assert.equal(evaluatePressure(options(256_001, [text(1)], { budget: 900_000, incoming: [comfort] })), null);
  history.push(user(0, focus('image-selection')), text(8000));
  assert.equal(check(320_000), null);
  assert.equal(check(629_999), null);
  assert.equal(check(630_000).source.level, 'elevated');
  assert.equal(check(764_999), null);
  assert.equal(check(765_000).source.level, 'critical');
  assert.equal(check(809_999), null);
  assert.equal(check(810_000).source.level, 'critical');
  assert.equal(check(855_000), null);
});

test('only the highest crossed line fires, with no later backfill or upgrade noise on old nudges', () => {
  const check = (tokens, notices = [], budget = 900_000) => evaluatePressure(options(tokens, [text(1), ...notices], { budget }));
  for (const [amount, budget, level] of [[210_000, 300_000, 'elevated'], [700_000, 900_000, 'elevated'],
    [255_000, 300_000, 'critical'], [780_000, 900_000, 'critical']]) {
    const notice = buildPressureMessage(check(amount, [], budget));
    assert.equal(notice.source.level, level);
    assert.doesNotMatch(notice.content[0].text, /preferred size/);
    assert.equal(check(256_000, [notice]), null, 'a switch to a larger budget does not re-arm comfort');
    assert.equal(check(630_000, [notice]), null);
  }
  for (const old of [{}, { reason: 'context', level: 'elevated', tokens: 256_000, budget: 900_000 }]) {
    const legacy = user(0, focus('nudge', old));
    assert.equal(check(256_000, [legacy]), null);
    assert.equal(check(630_000, [legacy]), null);
    assert.equal(check(765_000, [legacy]).level, 'critical');
  }
  const tied = evaluatePressure(options(630_000, [text(1)], { budget: 900_000, config: { ...config, comfortTokens: 630_000 } }));
  assert.equal(tied.level, 'elevated');
});

test('combined notices preserve the distinct image and text actions and their independent pacing', () => {
  const check = (tokens, messages) => evaluatePressure(options(tokens, messages, { budget: 900_000 }));
  for (const [tokens, level] of [[256_000, 'comfort'], [630_000, 'elevated'], [765_000, 'critical']]) {
    const history = [user(40)];
    const notice = buildPressureMessage(check(tokens, history));
    assert.equal(notice.source.level, level);
    assert.equal(notice.source.reason, 'both');
    assert.match(notice.content[0].text, /Review images/);
    if (level === 'comfort') {
      assert.match(notice.content[0].text, /Reconsider folding when that need passes/);
      assert.doesNotMatch(notice.content[0].text, /context pressure|Fold with `focus_equate` soon/);
    } else assert.match(notice.content[0].text, /Fold with `focus_equate` (?:soon|before other work)/);
    history.push(notice, user(1));
    assert.equal(check(tokens, history), null);
    history.push(user(40, focus('image-selection')), user(1));
    assert.equal(check(tokens, history).reason, 'image');
  }
  const history = [user(40)];
  history.push(buildPressureMessage(check(10_000, history)));
  assert.equal(check(256_000, history).level, 'comfort');
});

test('a light review includes registration names and early history within the entire reminder budget', () => {
  const evs = Array.from({ length: 10 }, (_, seq) => ({ ...event({ ...user(0),
    content: [{ type: 'text', text: `stage ${seq}. ${'z'.repeat(1000)}` }] }, seq), surfaceOp: 'append' }));
  const history = { prepared: new Map([['task', { name: 'task', mode: 'keep', text: 'Not the body.' }]]) };
  const review = (level, tokens) => reviewNotice({ level, tokens, budget: 900_000, reason: 'context' },
    { evs, events: evs, lastLayerIdx: -1, history }).content[0].text;
  const light = review('comfort', 256_000);
  const normal = review('elevated', 630_000);
  for (const msg of [light, normal]) {
    assert.match(msg, /Registered for the next fold: "task" \(keep\)[\s\S]+stage 0[\s\S]+stage 9/);
    assert.doesNotMatch(msg, /Not the body/);
  }
  assert.ok(light.length <= 2048);
  assert.ok(normal.length > 2048 && normal.length <= 5120);
  assert.doesNotMatch(review('critical', 899_999), /Earlier exchanges/);
  for (let i = 0; i < 16; i++) history.prepared.set(i, { name: `entry-${i}-${'a'.repeat(100)}`, mode: 'remember' });
  const crowded = review('comfort', 256_000);
  assert.ok(crowded.length <= 2048);
  assert.match(crowded, /Registered for the next fold: …; [\s\S]+entry-15-[\s\S]+stage 0/);
});

test('registration payloads do not clear the new-work gate even when batched with an independent tool', () => {
  const registration = { type: 'tool-call', name: 'focus_equate', id: 'register',
    arguments: JSON.stringify({ prepare: true, keep: { note: 'a'.repeat(2400) } }) };
  const read = { type: 'tool-call', name: 'read', id: 'read', arguments: '{}' };
  for (const content of [[registration], [registration, read]]) {
    const messages = [user(0, focus('memory')), { role: 'assistant', content },
      { role: 'tool', toolCallId: 'register', content: [{ type: 'text', text: 'Registered.' }] }];
    const args = options(256_000, messages, { budget: 900_000, lastLayerIdx: 0 });
    args.tokenMeter.measure = () => ({ totalTokens: 256_000, nodes: [{}, { seq: 1, tokens: 2500 }] });
    args.tokenMeter.estimateMessage = msg => msg.content.reduce((sum, b) => sum + (b.arguments ?? b.text).length, 0);
    assert.equal(evaluatePressure(args), null);
    args.incoming = [text(2048)];
    assert.equal(evaluatePressure(args).level, 'comfort');
  }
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
  const withImage = buildPressureMessage(evaluatePressure(options(35_000, [...history, user(1)], state)));
  assert.equal(withImage.source.reason, 'both');
  assert.match(withImage.content[0].text, /Review what must stay expanded[\s\S]+Review images/);
  assert.doesNotMatch(withImage.content[0].text, /context pressure is critical|Fold with/);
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
