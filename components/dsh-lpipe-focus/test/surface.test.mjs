import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { configPath } from 'dsh-life-core/internal/paths';
import { refreshAgentToolScopes } from 'dsh-life-core/main-session';
import { apply } from '../src/index.js';
import { DEFAULT_CONFIG, saveConfig } from '../src/config.mjs';
import { FOCUS_SOURCE_KIND } from '../src/render.mjs';
import { charsOfMessage, compactEquivalencesIfNeeded, inspectLayers, preflightFold } from '../src/surface.mjs';
import { FOCUS_TOOL_NAME, FocusToolArgsError, collectFocusHistory, validateFocusEquateArgs } from '../src/tools.mjs';
import { AgentToolRegistry, NativeToolRegistry, ToolStep } from '@deepseek-ai/dsh-tools/pipeline';

const SURFACE_TYPES = new Set([
  'system/message',
  'developer/message',
  'user/message',
  'assistant/message',
  'tool/result',
]);

/**
 * Minimal faithful replica of DSH `Session` + `SurfaceManager`:
 * enforces contiguous `seq`, `surfaceOp: 'append' | { op: 'replace', startSeq, endSeq }`,
 * complete `sourceEventSeqs` coverage over shadowed surface nodes, node 0 system head protection,
 * and monotonic `replaceGeneration` / `contentGeneration`.
 */
class FakeSession {
  constructor(id = 'main-session') {
    this.id = id;
    this.log = [];
    this._nodes = [];
    this._replaceGen = 0;
    this._contentGen = 0;
    this._clock = 1_700_000_000_000;
  }

  get seq() {
    return this.log.length;
  }

  requestContext() { return { contextWindow: 72_768 }; }

  setClock(ms) {
    this._clock = ms;
  }

  advanceClock(deltaMs) {
    this._clock += deltaMs;
  }

  get surface() {
    const self = this;
    return {
      get nodes() { return [...self._nodes]; },
      get systemNodes() {
        return self._nodes.filter(n => self.log[n].type === 'system/message')
          .map(seq => ({ seq, isEmpty: self.log[seq].data.message.content.length === 0 }));
      },
      get replaceGeneration() { return self._replaceGen; },
      get contentGeneration() { return self._contentGen; },
    };
  }

  eventAt(seq) {
    return this.log[seq];
  }

  snapshotEvents() {
    return Object.freeze([...this.log]);
  }

  deriveEventMessage(ev) {
    const msg = ev.type === 'user/message' ? ev.data : ev.data.message;
    const targets = this.log.filter(e => e.type === 'image/offload').flatMap(e => e.data.targets);
    const removed = new Set(targets.filter(t => t.seq === ev.seq).flatMap(t => t.imageIndexes));
    let index = 0;
    return { ...msg, content: msg.content.map(b => b.type === 'image' && removed.has(index++) ? { ...b, offloaded: true } : b) };
  }

  append(type, data, opts) {
    if (Array.isArray(type)) {
      const nodes = this.surface.nodes;
      const { seq, _replaceGen, _contentGen } = this;
      try {
        return type.map(args => this.append(...args));
      } catch (error) {
        this.log.length = seq;
        this._nodes = nodes;
        this._replaceGen = _replaceGen;
        this._contentGen = _contentGen;
        throw error;
      }
    }
    const seq = this.log.length;
    const isSurface = SURFACE_TYPES.has(type);
    if (isSurface) {
      assert.ok(opts && opts.surfaceOp !== undefined, `surface event ${type} requires surfaceOp`);
      const op = opts.surfaceOp;
      if (op === 'append') {
        this._nodes.push(seq);
      } else {
        assert.equal(op.op, 'replace');
        const startIdx = this._nodes.indexOf(op.startSeq);
        const endIdx = this._nodes.indexOf(op.endSeq);
        assert.notEqual(startIdx, -1, `startSeq ${op.startSeq} must exist in surface`);
        assert.notEqual(endIdx, -1, `endSeq ${op.endSeq} must exist in surface`);
        assert.ok(startIdx <= endIdx, 'startIdx <= endIdx');
        if (startIdx === 0 && this.log[this._nodes[0]]?.type === 'system/message') {
          assert.equal(type, 'system/message', 'node 0 system prompt cannot be replaced by non-system event');
          assert.equal(startIdx, endIdx);
        }
        const shadowed = this._nodes.slice(startIdx, endIdx + 1);
        const sources = new Set(opts.sourceEventSeqs ?? []);
        assert.equal(sources.size, (opts.sourceEventSeqs ?? []).length, 'sourceEventSeqs must have no duplicates');
        for (const s of sources) assert.ok(s < seq, 'sourceEventSeqs must precede current seq');
        for (const s of shadowed) assert.ok(sources.has(s), `shadowed node ${s} must be listed in sourceEventSeqs`);
        this._nodes.splice(startIdx, endIdx - startIdx + 1, seq);
        this._replaceGen += 1;
        this._contentGen += 1;
      }
    } else {
      assert.equal(opts, undefined, `non-surface event ${type} must not carry surface opts`);
    }
    const event = Object.freeze({
      type,
      seq,
      time: this._clock,
      data: structuredClone(data),
      ...(opts?.surfaceOp !== undefined ? { surfaceOp: structuredClone(opts.surfaceOp) } : {}),
      ...(opts?.sourceEventSeqs !== undefined ? { sourceEventSeqs: [...opts.sourceEventSeqs] } : {}),
    });
    this.log.push(event);
    return event;
  }
}

const sysMsg = (text = 'System instructions') => ({
  turn: 1,
  step: 1,
  message: { id: randomUUID(), role: 'system', content: [{ type: 'text', text }], source: { kind: 'system-prompt' } },
});

const userMsg = (text, source = { kind: 'user' }) => ({
  id: randomUUID(),
  role: 'user',
  content: [{ type: 'text', text }],
  source,
});

const assistantToolCallMsg = (turn, step, calls, thinkingText = '') => ({
  turn,
  step,
  stream: [],
  message: {
    id: randomUUID(),
    role: 'assistant',
    source: { kind: 'model', provider: 'deepseek', model: 'chat' },
    content: [
      ...(thinkingText ? [{ type: 'thinking', thinking: thinkingText }] : []),
      ...calls.map((c) => ({
        type: 'tool-call',
        id: c.id,
        name: c.name,
        arguments: typeof c.args === 'string' ? c.args : JSON.stringify(c.args),
      })),
    ],
  },
});

const assistantTextMsg = (turn, step, text) => ({
  turn,
  step,
  stream: [],
  message: {
    id: randomUUID(),
    role: 'assistant',
    source: { kind: 'model', provider: 'deepseek', model: 'chat' },
    content: [{ type: 'text', text }],
  },
});

const toolResultMsg = (turn, step, callId, text, isError = false) => ({
  turn,
  step,
  ...(isError ? { error: { name: 'ToolArgsError', code: 'INVALID_ARGS' } } : {}),
  message: {
    id: randomUUID(),
    role: 'tool',
    toolCallId: callId,
    isError,
    source: { kind: 'tool', callId },
    content: [{ type: 'text', text }],
  },
});

const testPressure = { nudgePercent: 50, pressurePercent: 80 };
function createPluginHarness({ registryClass = AgentToolRegistry } = {}) {
  const dshHome = mkdtempSync(join(tmpdir(), 'lpipe-focus-test-'));
  const prevHome = process.env.DSH_HOME;
  process.env.DSH_HOME = dshHome;
  const mainFile = configPath();
  mkdirSync(dirname(mainFile), { recursive: true });
  const bindMain = (id) => writeFileSync(mainFile, JSON.stringify({ mainSessionId: id }));
  bindMain('main-session');

  const focusDir = join(dshHome, 'life-focus');
  let currentNow = 1_700_000_000_000;
  const preStepListeners = [];
  const createdListeners = [];
  const claimedListeners = [];
  const registeredTools = new Map();
  const tools = new NativeToolRegistry();
  const agents = [];
  const sections = [];
  const routes = [];
  const disposers = [];

  const owners = new WeakMap();
  const services = {
    sessions: { messageProjections: [{ type: 'image/offload' }] },
    tokenMeter: {
      estimateMessage: charsOfMessage,
      measure(session) {
        const nodes = session.surface.nodes.map(seq => {
          const ev = session.eventAt(seq);
          const tokens = charsOfMessage(ev.type === 'user/message' ? ev.data : ev.data.message);
          return { seq, tokens, heuristicTokens: Math.ceil(tokens / 4) };
        });
        return { nodes, totalTokens: nodes.reduce((sum, node) => sum + node.tokens, 0) };
      },
    },
    attachments: { async readImage(ref) { if (ref.attachmentId === hash('0')) throw new Error('gone'); } },
  };
  const ctx = {
    get: key => services[key],
    subagents: { rootOf(agent) {
      if (owners.has(agent)) return owners.get(agent);
      if (agent.session?.header?.origin === 'subagent' || agent.options?.subagentDepth) throw Error('not managed');
      return agent;
    } },
    on(event, fn, opts) {
      if (event === 'agent/pre-step') preStepListeners.push({ fn, opts });
      assert.notEqual(event, 'lpipe-focus/image-resolver');
      if (event === 'agent/created') createdListeners.push(fn);
      if (event === 'agent/inbox/claimed') claimedListeners.push(fn);
      return () => {};
    },
    inject(keys, fn) {
      if (keys.includes('pluginManager')) return;
      if (keys.includes('tools')) assert.ok(keys.includes('agents'));
      fn(this);
    },
    effect(fn) {
      const d = fn();
      if (typeof d === 'function') disposers.push(d);
      return d;
    },
    tools,
    agents: { list: () => agents },
    systemPrompt: {
      section(sec) {
        sections.push(sec);
        return () => {
          const i = sections.indexOf(sec);
          if (i >= 0) sections.splice(i, 1);
        };
      },
    },
    connection: {
      fetch: {
        register(route) {
          routes.push(route);
          return () => {};
        },
      },
    },
  };

  class TrackingAgentToolRegistry extends registryClass {
    register(tool) {
      const unregister = super.register(tool);
      registeredTools.set(tool.name, { tool, registry: this, unregister });
      return () => { unregister(); registeredTools.delete(tool.name); };
    }
  }
  apply(ctx, { root: focusDir, now: () => currentNow }, { AgentToolRegistry: TrackingAgentToolRegistry });

  const addAgent = (agent, { announce = true } = {}) => {
    if (agents.includes(agent)) return;
    agents.push(agent);
    if (announce) for (const listener of createdListeners) listener({ agent });
  };

  const runPreStep = async (agent, messages = [], { turn = 1, step = 1, signal = new AbortController().signal, nextDecision } = {}) => {
    addAgent(agent);
    const handler = preStepListeners[0].fn;
    return handler(
      { agent, messages, turn, step, signal },
      async () => nextDecision ?? { kind: 'enter', messages, startsRequestSeries: true },
    );
  };

  const cleanup = () => {
    for (const d of disposers.reverse()) d();
    if (prevHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prevHome;
    rmSync(dshHome, { recursive: true, force: true });
  };

  return {
    dshHome,
    focusDir,
    services,
    bindMain(id) { bindMain(id); refreshAgentToolScopes(); },
    addAgent,
    async saveFocusConfig(patch) {
      const route = routes.find(item => item.path === '/api/dsh-lpipe-focus');
      const response = await route.fetch(new Request('http://localhost/api/dsh-lpipe-focus', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'client-request', rpcId: 'focus-scope', method: 'dsh-lpipe-focus', payload: { method: 'focus.config.save', payload: patch } }),
      }));
      return response.json();
    },
    hasTool(name, agent) { return Boolean(tools.get(name, agent)); },
    capture(agent, kind) {
      // AgentLoop claims synchronously, then pins the tools before assembling the prompt.
      if (kind) for (const listener of claimedListeners) listener({ agent, message: { source: { kind } }, turn: 1 });
      return ToolStep.capture(tools, agent).declarations;
    },
    owners,
    setNow: (ms) => { currentNow = ms; },
    getNow: () => currentNow,
    preStepListeners,
    registeredTools,
    sections,
    routes,
    runPreStep,
    cleanup,
  };
}

function seedBaseLayer(session) {
  const sys = session.append('system/message', sysMsg(), { surfaceOp: 'append' });
  const rt = session.append('user/message', userMsg('<system-reminder>runtime</system-reminder>', { kind: 'runtime-context', form: 'snapshot', sections: [] }), { surfaceOp: 'append' });
  const sk = session.append('user/message', userMsg('<available_skills></available_skills>', { kind: 'skill-catalog', form: 'catalog', entries: [] }), { surfaceOp: 'append' });
  return [sys.seq, rt.seq, sk.seq];
}

test('parallel sibling tool calls with focus_equate are hard-rejected and never fold the surface', async () => {
  const h = createPluginHarness();
  try {
    const session = new FakeSession('main-session');
    const agent = { id: 'main-session', session };
    seedBaseLayer(session);
    session.append('user/message', userMsg('Read file and conclude at once'), { surfaceOp: 'append' });

    // Assistant emits both `read` and `focus_equate` in the same message
    const fcArgs = { key: 'bad-parallel', supersedes: [], conclusions: point('should reject') };
    session.append(
      'assistant/message',
      assistantToolCallMsg(1, 1, [
        { id: 'call-read', name: 'read', args: { file_path: 'a.js' } },
        { id: 'call-fc', name: FOCUS_TOOL_NAME, args: fcArgs },
      ]),
      { surfaceOp: 'append' },
    );

    const toolDef = h.registeredTools.get(FOCUS_TOOL_NAME).tool;
    await assert.rejects(
      () => toolDef.execute(fcArgs, { agent }),
      (err) => err instanceof FocusToolArgsError && err.code === 'INVALID_ARGS' && /alone/.test(err.message),
    );

    // Log sibling success and focus_equate error result
    session.append('tool/result', toolResultMsg(1, 1, 'call-read', 'file content intact'), { surfaceOp: 'append' });
    session.append('tool/result', toolResultMsg(1, 1, 'call-fc', 'invalid arguments: must be called alone', true), { surfaceOp: 'append' });

    const beforeNodes = session.surface.nodes;
    await h.runPreStep(agent, [], { turn: 1, step: 2 });
    assert.deepEqual(session.surface.nodes, beforeNodes, 'surface must not fold after rejected parallel call');

    // Check diagnostic log recorded rejected-parallel
    const diagContent = readFileSync(join(h.focusDir, 'focus.jsonl'), 'utf8');
    assert.match(diagContent, /"rejected-parallel"/);
  } finally {
    h.cleanup();
  }
});

test('unconverted nudge fires once per span, not again on growth or new requests', async () => {
  const h = createPluginHarness();
  try {
    saveConfig({
      idleMinutes: 60,
      ...testPressure, pressurePercent: 95,
    }, h.focusDir);

    const session = new FakeSession('main-session');
    const agent = { id: 'main-session', session };
    seedBaseLayer(session);
    session.append('user/message', userMsg('Start big search'), { surfaceOp: 'append' });
    session.append('assistant/message', assistantToolCallMsg(1, 1, [{ id: 'r1', name: 'read', args: { file_path: 'huge.txt' } }]), { surfaceOp: 'append' });
    session.append('tool/result', toolResultMsg(1, 1, 'r1', 'A'.repeat(21000)), { surfaceOp: 'append' });

    // The test meter charges one token per character against a 40K budget.
    const d1 = await h.runPreStep(agent, [], { turn: 1, step: 2 });
    const nudgeMsg = d1.messages.find(message => message.source?.layer === 'nudge');
    assert.ok(nudgeMsg);
    assert.equal(nudgeMsg.source.kind, FOCUS_SOURCE_KIND);
    assert.equal(nudgeMsg.source.layer, 'nudge');
    assert.doesNotMatch(nudgeMsg.content[0].text, /%/, 'nudge must never display window percentage');
    // Commit the nudge into the session surface just like ReactLoopAgent does
    const nudgeEvent = session.append('user/message', nudgeMsg, { surfaceOp: 'append' });

    // Step 3: add only 3000 chars (< max(8000, 20000/2)=10000) -> must NOT spam another nudge
    session.append('assistant/message', assistantToolCallMsg(1, 2, [{ id: 'r2', name: 'read', args: { file_path: 'small.txt' } }]), { surfaceOp: 'append' });
    session.append('tool/result', toolResultMsg(1, 2, 'r2', 'B'.repeat(3000)), { surfaceOp: 'append' });
    const d2 = await h.runPreStep(agent, [], { turn: 1, step: 3 });
    assert.equal(d2.messages.filter(message => message.source?.layer === 'nudge').length, 0, 'must not spam repeat nudge before half-threshold growth');

    // Even crossing the previous repeat threshold should be quiet.
    session.append('assistant/message', assistantToolCallMsg(1, 3, [{ id: 'r3', name: 'read', args: { file_path: 'more.txt' } }]), { surfaceOp: 'append' });
    session.append('tool/result', toolResultMsg(1, 3, 'r3', 'C'.repeat(9000)), { surfaceOp: 'append' });
    const d3 = await h.runPreStep(agent, [], { turn: 1, step: 4 });
    assert.equal(d3.messages.filter(message => message.source?.layer === 'nudge').length, 0);
    for (const turn of [2, 3]) {
      const request = userMsg('Continue');
      const decision = await h.runPreStep(agent, [request], { turn, step: 1 });
      assert.equal(decision.messages.find(message => message === request), request);
    }
    const fcArgs = { key: 'search-done', supersedes: [], conclusions: point('Summarized huge, small, and more files.') };
    session.append('assistant/message', assistantToolCallMsg(1, 4, [{ id: 'fc-clean', name: FOCUS_TOOL_NAME, args: fcArgs }]), { surfaceOp: 'append' });
    session.append('tool/result', toolResultMsg(1, 4, 'fc-clean', 'ok'), { surfaceOp: 'append' });

    await h.runPreStep(agent, [], { turn: 1, step: 5 });
    assert.equal(session.surface.nodes.includes(nudgeEvent.seq), false, 'first nudge must be shadowed after fold');
  } finally {
    h.cleanup();
  }
});

test('nudge counts unfinished work across turns and replay, pacing reminders until a successful fold', async () => {
  const h = createPluginHarness();
  try {
    saveConfig(testPressure, h.focusDir);
    let session = new FakeSession();
    const append = (type, data) => session.append(type, data, { surfaceOp: 'append' });
    const check = (turn, messages = []) => h.runPreStep({ id: session.id, session }, messages, { turn, step: 1 });
    const work = (turn, size) => append('assistant/message', assistantTextMsg(turn, 1, 'x'.repeat(size)));
    seedBaseLayer(session);
    append('user/message', userMsg('Inspect the first part'));
    work(1, 10000);
    const largeRequest = userMsg('u'.repeat(5000));
    const firstRequest = (await check(1, [largeRequest])).messages;
    assert.equal(firstRequest[0], largeRequest, 'below the shared token threshold');
    assert.equal(firstRequest[1].source.layer, 'seq', 'the request carries a source index');
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } });
    session.append('turn/start', { turn: 2 });
    append('user/message', largeRequest);
    append('assistant/message', assistantToolCallMsg(2, 1, [{ id: 'skill', name: 'skill', args: { name: 'example' } }]));
    append('tool/result', toolResultMsg(2, 1, 'skill', 's'.repeat(3000)));
    const head = session.surface.nodes[0];
    work(2, 1000);
    const skillStep = (await check(2)).messages;
    assert.deepEqual(skillStep.map(message => message.source?.layer), ['seq'], 'the completed assistant response receives its source seq');
    work(2, 1000);
    session = replaySession(session);
    const first = (await check(2)).messages;
    const nudge = first.find(message => message.source?.layer === 'nudge');
    assert.ok(nudge, 'two subthreshold turns reach the threshold together');
    assert.match(nudge.content[0].text, /context pressure is elevated\. Fold with `focus_equate` soon\./);
    assert.deepEqual((await check(2, first)).messages, first, 'do not double-inject an incoming nudge');
    for (const message of first) append('user/message', message);
    work(2, 6000);
    append('user/message', userMsg('Continue'));
    work(3, 3999);
    session = replaySession(session);
    const replayIndex = (await check(3)).messages;
    assert.deepEqual(replayIndex.map(message => message.source?.layer), ['seq'], 'replay emits one source index, not another nudge');
    for (const message of replayIndex) append('user/message', message);
    work(3, 1);
    const repeat = (await check(3)).messages;
    assert.deepEqual(repeat.map(message => message.source?.layer), ['seq'], 'no repeated nudge at half a threshold of new work');
    for (const message of repeat) append('user/message', message);
    appendCheckpoint(session, 'across-turns', { key: 'both-parts', supersedes: [], conclusions: point('Both parts checked.') });
    assert.deepEqual((await check(3)).messages, [], 'successful fold starts a fresh reminder interval');
    const [conclusion] = focusEvents(session, 'equivalence');
    assert.deepEqual(session.surface.nodes, [head, conclusion.seq], 'the whole skill batch folds with earlier work, continue and both nudges');
    session = replaySession(session);
    work(4, 19000);
    const postFoldIndex = (await check(4)).messages;
    assert.deepEqual(postFoldIndex.map(message => message.source?.layer), ['seq'], 'pre-fold work and nudges stay out after resume');
    for (const message of postFoldIndex) append('user/message', message);
    work(4, 1000);
    assert.ok((await check(4)).messages.some(message => message.source?.layer === 'nudge'));
  } finally {
    h.cleanup();
  }
});

test('failed tool registration never blocks an Agent or advertises a missing tool', async t => {
  class RejectFocusRegistration extends AgentToolRegistry {
    register(tool) {
      if (tool.name === FOCUS_TOOL_NAME) throw new Error('unsupported tool output schema');
      return super.register(tool);
    }
  }
  const h = createPluginHarness({ registryClass: RejectFocusRegistration });
  try {
    saveConfig({ allSessions: true }, h.focusDir);
    const session = new FakeSession('main-session');
    const agent = { id: session.id, session };
    seedBaseLayer(session);
    const incoming = [userMsg('Keep the conversation available. '.repeat(1000))];
    assert.deepEqual((await h.runPreStep(agent, incoming)).messages, incoming);
    assert.equal(h.hasTool(FOCUS_TOOL_NAME, agent), false);
    assert.equal(h.sections[0].text({ scope: agent }), '');
  } finally { h.cleanup(); }
});

test('a registered definition can disappear without blocking an Agent', async t => {
  const { h, session, agent, check } = fixture(t, { allSessions: true });
  seedBaseLayer(session);
  const { registry, tool, unregister } = h.registeredTools.get(FOCUS_TOOL_NAME);
  h.addAgent(agent);
  assert.equal(registry.get(FOCUS_TOOL_NAME, agent), tool);
  unregister();
  const incoming = [userMsg('Stay available. '.repeat(2000))];
  assert.deepEqual((await check(incoming)).messages, incoming);
  assert.equal(h.sections[0].text({ scope: agent }), '');
  const remove = registry.register(tool);
  try {
    registry.set(agent, []);
    await check();
    assert.equal(registry.get(FOCUS_TOOL_NAME, agent), tool);
    assert.match(h.sections[0].text({ scope: agent }), /focus_equate/);
  } finally { remove(); }
});

test('the first claim repairs a skipped creation listener before the tool snapshot, not at pre-step', async t => {
  const h = createPluginHarness();
  t.after(h.cleanup);
  for (const kind of ['user', 'dsh-lpipe-wake']) {
    const agent = { id: 'main-session', session: new FakeSession() };
    h.addAgent(agent, { announce: false });
    assert.deepEqual(h.capture(agent), []);
    const first = h.capture(agent, kind);
    assert.deepEqual(first.map(tool => tool.name).sort(), ['focus_equate', 'focus_read']);
    assert.match(h.sections[0].text({ scope: agent }), /focus_equate/);
    await h.runPreStep(agent);
    assert.deepEqual(h.capture(agent), first);
    assert.deepEqual(h.capture(agent, kind), first);
  }
  const outside = { id: 'other', session: new FakeSession('other') };
  h.addAgent(outside, { announce: false });
  assert.deepEqual(h.capture(outside, 'user'), []);
  assert.equal(h.sections[0].text({ scope: outside }), '');
  await h.saveFocusConfig({ allSessions: true });
  const granted = h.capture(outside, 'user');
  assert.equal(granted.length, 2);
  await h.saveFocusConfig({ allSessions: false });
  assert.deepEqual(h.capture(outside, 'user'), []);
  for (const tool of granted) assert.throws(() => tool.execute({}, { agent: outside }), /not enabled/);
});

test('children gain both tools at first claim when ownership becomes available after agent/created', async () => {
  const h = createPluginHarness();
  try {
    const root = { session: new FakeSession('main-session') };
    const child = { session: Object.assign(new FakeSession('late-child'), { header: { origin: 'subagent' } }) };
    h.addAgent(child);
    assert.equal(h.hasTool(FOCUS_TOOL_NAME, child), false);
    h.owners.set(child, root);
    const first = h.capture(child, 'agent-message');
    assert.deepEqual(first.map(tool => tool.name).sort(), ['focus_equate', 'focus_read']);
    await h.runPreStep(child);
    assert.deepEqual(h.capture(child), first);
    h.owners.delete(child);
    assert.deepEqual(h.capture(child, 'agent-message'), []);
    await h.runPreStep(child);
    assert.equal(h.hasTool(FOCUS_TOOL_NAME, child), false);
    h.owners.set(child, root);
    await h.saveFocusConfig({ allSessions: true, includeSubagents: false });
    assert.deepEqual(h.capture(child, 'agent-message'), []);
    assert.equal(h.sections[0].text({ scope: child }), '');
  } finally { h.cleanup(); }
});

test('active compaction lock avoidance, stale pre-seed lock handling, and strict LP main-session isolation', async () => {
  const h = createPluginHarness();
  try {
    saveConfig(testPressure, h.focusDir);

    const session = new FakeSession('main-session');
    const mainAgent = { id: 'main-session', session };
    const otherSession = new FakeSession('other-session');
    const otherAgent = { id: 'other-session', session: otherSession };
    const childSession = Object.assign(new FakeSession('subagent-1'), { header: { origin: 'subagent', delegationDepth: 1, parentSession: 'main-session' } });
    const childAgent = { id: childSession.id, session: childSession };
    const grandchild = { id: 'grandchild', session: new FakeSession('grandchild') };
    h.owners.set(childAgent, mainAgent);
    h.owners.set(grandchild, mainAgent);
    for (const agent of [mainAgent, otherAgent, childAgent, grandchild]) h.addAgent(agent);

    // Tool visibility & execution gate + prompt section isolation
    const { tool, registry } = h.registeredTools.get(FOCUS_TOOL_NAME);
    assert.ok(registry.get(FOCUS_TOOL_NAME, mainAgent));
    assert.equal(registry.get(FOCUS_TOOL_NAME, otherAgent), undefined);
    assert.ok(registry.get(FOCUS_TOOL_NAME, childAgent));
    assert.ok(registry.get(FOCUS_TOOL_NAME, grandchild));
    assert.match(h.sections[0].text({ scope: grandchild }), /focus_equate/);
    seedBaseLayer(grandchild.session);
    appendSurface(grandchild.session, 'user/message', userMsg('Inspect the nested task.'));
    appendSurface(grandchild.session, 'assistant/message', assistantToolCallMsg(1, 1, [{ id: 'nested-read', name: 'read', args: {} }]));
    appendSurface(grandchild.session, 'tool/result', toolResultMsg(1, 1, 'nested-read', 'x'.repeat(20000)));
    assert.ok((await h.runPreStep(grandchild)).messages.some(message => message.source?.layer === 'nudge'));
    assert.throws(() => tool.execute({ key: 'k', supersedes: [], conclusions: point('v') }, { agent: otherAgent }), /not enabled/);

    const section = h.sections[0];
    assert.equal(section.name, 'dsh-lpipe-focus');
    assert.equal(section.order, 712);
    assert.equal(section.interpolate, false);
    assert.match(section.text({ scope: mainAgent }), /focus_equate/);
    assert.equal(section.text({ scope: otherAgent }), '');
    assert.match(section.text({ scope: childAgent }), /focus_equate/);
    const childArgs = { keep: { child: 'OK' } };
    appendSurface(childSession, 'user/message', userMsg('Child work '.repeat(100)));
    appendSurface(childSession, 'assistant/message', assistantToolCallMsg(1, 1, [{ id: 'child', name: FOCUS_TOOL_NAME, args: childArgs }]));
    assert.equal((await tool.execute(childArgs, { agent: childAgent })).key, 'm1');

    // Non-main session does not fold or nudge
    seedBaseLayer(otherSession);
    otherSession.append('user/message', userMsg('X'.repeat(25000)), { surfaceOp: 'append' });
    const otherDecision = await h.runPreStep(otherAgent, [], { turn: 1, step: 1 });
    assert.equal(otherDecision.messages.length, 0);

    // Active compaction lock on main session skips surface rewrite
    seedBaseLayer(session);
    session.append('user/message', userMsg('Work item'), { surfaceOp: 'append' });
    const fcArgs = { key: 'lock-test', supersedes: [], conclusions: point('val1') };
    session.append('assistant/message', assistantToolCallMsg(1, 1, [{ id: 'fc-lock', name: FOCUS_TOOL_NAME, args: fcArgs }]), { surfaceOp: 'append' });
    session.append('tool/result', toolResultMsg(1, 1, 'fc-lock', 'ok'), { surfaceOp: 'append' });
    session.append('compaction/start', { compactionId: 'c-1', turn: 1 });

    const lockedNodes = session.surface.nodes;
    await h.runPreStep(mainAgent, [], { turn: 1, step: 2 });
    assert.deepEqual(session.surface.nodes, lockedNodes, 'unclosed compaction/start must prevent focus surface rewrites');

    // If session/end-seed occurs after an old crash-orphaned compaction/start, it is treated as stale and folding resumes!
    session.append('session/end-seed', {});
    await h.runPreStep(mainAgent, [], { turn: 2, step: 1 });
    assert.notDeepEqual(session.surface.nodes, lockedNodes, 'stale compaction/start before session/end-seed must not block folding');

    // Rebinding main session dynamically isolates previous main session immediately
    h.bindMain('other-session');
    assert.equal(registry.get(FOCUS_TOOL_NAME, mainAgent), undefined);
    assert.ok(registry.get(FOCUS_TOOL_NAME, otherAgent));
    assert.equal(section.text({ scope: mainAgent }), '');
    assert.match(section.text({ scope: otherAgent }), /focus_equate/);

    assert.equal(registry.get(FOCUS_TOOL_NAME, childAgent), undefined, 'child follows the rebound main session');
    // Turning subagent inheritance off leaves the all-top-level setting independent.
    assert.equal((await h.saveFocusConfig({ allSessions: true })).result.ok, true);
    assert.ok(registry.get(FOCUS_TOOL_NAME, mainAgent), 'former main session now admitted via allSessions');
    assert.ok(registry.get(FOCUS_TOOL_NAME, otherAgent));
    assert.match(section.text({ scope: mainAgent }), /focus_equate/);
    assert.ok(registry.get(FOCUS_TOOL_NAME, childAgent));
    const unmanaged = { ...childAgent, session: childSession };
    h.addAgent(unmanaged);
    assert.equal(registry.get(FOCUS_TOOL_NAME, unmanaged), undefined, 'matching ids are not proof of ownership');
    assert.equal((await h.saveFocusConfig({ includeSubagents: false })).result.ok, true);
    assert.equal((await h.runPreStep(grandchild, [userMsg('x'.repeat(20000))])).messages.length, 1);
    for (const sub of [
      childAgent, grandchild,
      { id: 'spawn-sub', options: { subagentDepth: 1 }, session: new FakeSession('spawn-sub') },
      { id: 'resumed-sub', session: Object.assign(new FakeSession('resumed-sub'), { header: { origin: 'subagent', delegationDepth: 1 } }) },
    ]) {
      h.addAgent(sub);
      assert.equal(registry.get(FOCUS_TOOL_NAME, sub), undefined, 'subagent must stay isolated even when allSessions is true');
      assert.equal(section.text({ scope: sub }), '');
      assert.throws(() => tool.execute({ key: 'k', supersedes: [], conclusions: point('v') }, { agent: sub }), /not enabled/);
    }
    const thirdSession = new FakeSession('third-session');
    const thirdAgent = { id: 'third-session', session: thirdSession };
    h.addAgent(thirdAgent);
    seedBaseLayer(thirdSession);
    thirdSession.append('user/message', userMsg('Start non-main task'), { surfaceOp: 'append' });
    thirdSession.append('assistant/message', assistantToolCallMsg(1, 1, [{ id: 't-read', name: 'read', args: { file_path: 'big.txt' } }]), { surfaceOp: 'append' });
    thirdSession.append('tool/result', toolResultMsg(1, 1, 't-read', 'W'.repeat(20000)), { surfaceOp: 'append' });
    const thirdDecision = await h.runPreStep(thirdAgent, [], { turn: 1, step: 2 });
    assert.equal(thirdDecision.messages.filter(message => message.source?.layer === 'nudge').length, 1, 'non-main top-level session receives focus nudge when allSessions is true');

    // Turning allSessions back off immediately restores LP main-session-only isolation
    assert.equal((await h.saveFocusConfig({ allSessions: false })).result.ok, true);
    assert.equal(registry.get(FOCUS_TOOL_NAME, thirdAgent), undefined);
    assert.equal(section.text({ scope: thirdAgent }), '');

    assert.equal(existsSync(join(h.dshHome, 'life-memory')), false, 'must never touch or create life-memory');
  } finally {
    h.cleanup();
  }
});

function appendCheckpoint(session, id, args) {
  const step = session.seq;
  session.append('assistant/message', assistantToolCallMsg(1, step, [{ id, name: FOCUS_TOOL_NAME, args }]), { surfaceOp: 'append' });
  session.append('tool/result', toolResultMsg(1, step, id, 'Recorded'), { surfaceOp: 'append' });
}

function appendRead(session, id, text) {
  const step = session.seq;
  session.append('assistant/message', assistantToolCallMsg(1, step, [{ id, name: 'read', args: { file_path: 'notes.txt' } }]), { surfaceOp: 'append' });
  session.append('tool/result', toolResultMsg(1, step, id, text), { surfaceOp: 'append' });
}

const focusEvents = (session, layer) => session.surface.nodes.map(seq => session.eventAt(seq)).filter(event =>
  event.type === 'user/message' && event.data.source?.kind === FOCUS_SOURCE_KIND && event.data.source.layer === layer);

function replaySession(original) {
  const restored = new FakeSession(original.id);
  for (const { type, time, data, surfaceOp, sourceEventSeqs } of original.snapshotEvents()) {
    restored.setClock(time);
    restored.append(type, data, surfaceOp === undefined ? undefined : { surfaceOp, sourceEventSeqs });
  }
  restored.append('session/end-seed', {});
  assert.deepEqual(restored.surface.nodes, original.surface.nodes, 'seed replay must reconstruct the same visible events');
  return restored;
}

function fixture(t, config) {
  const h = createPluginHarness();
  t.after(h.cleanup);
  if (config) saveConfig(config, h.focusDir);
  const session = new FakeSession();
  const agent = { id: session.id, session };
  const check = (incoming = []) => h.runPreStep(agent, incoming);
  const applyLayer = async args => {
    appendCheckpoint(session, args.key ?? `call-${session.seq}`, args);
    return check();
  };
  return { h, session, agent, check, applyLayer };
}

test('pending-only updates do not swallow raw conversation or rewrite cached layers', async t => {
  const { session, applyLayer } = fixture(t);
  seedBaseLayer(session);
  await applyLayer({ threads: [{ id: 'analog', context: 'Five questions', pending: 'Await answer' }] });
  const first = focusEvents(session, 'equivalence')[0];
  const raw = appendSurface(session, 'user/message', userMsg('Keep this raw message.'));
  await applyLayer({ threads: [{ id: 'analog', pending: null }] });
  assert.ok(session.surface.nodes.includes(raw.seq));
  assert.deepEqual(focusEvents(session, 'equivalence'), [first]);
  assert.equal(focusEvents(session, 'outstanding').length, 0);
  await applyLayer({ threads: [{ id: 'physics', context: 'Covered raw history.' }] });
  assert.ok(!session.surface.nodes.includes(raw.seq));
  assert.equal(collectFocusHistory(session.snapshotEvents()).currentPending.size, 0);
  const restored = collectFocusHistory(session.snapshotEvents().filter(e => e.type === 'user/message'));
  assert.equal(restored.currentPending.size, 0);
  assert.equal(restored.nextBatch, 4);
  assert.deepEqual([...restored.layersByKey.keys()], ['analog:1', 'physics:3']);
});

test('preflight uses the configured compaction policy for the current model', t => {
  const { session } = fixture(t);
  session.requestContext = () => ({ contextWindow: 100000 });
  appendSurface(session, 'system/message', sysMsg('x'.repeat(69000)));
  appendSurface(session, 'user/message', userMsg('y'.repeat(12000)));
  const args = { keep: { topic: 'Short' } };
  appendSurface(session, 'assistant/message', assistantToolCallMsg(1, 1, [{ id: 'fold', name: FOCUS_TOOL_NAME, args }]));
  const history = collectFocusHistory(session.snapshotEvents());
  const layer = validateFocusEquateArgs(args, history);
  const tokenMeter = { estimateMessage: charsOfMessage, measure: () => ({ totalTokens: 82000,
    nodes: [69000, 12000, 1000].map((tokens, seq) => ({ tokens, seq })) }) };
  const run = config => preflightFold(session, layer, history, { tokenMeter, compaction: { config } });
  assert.throws(() => run({}), /exceeds/);
  assert.doesNotThrow(() => run({ thresholdRatio: 0.85, headroomTokens: 10000 }));
});

test('100% with no supersedes: short quotes first, then archive older bodies in one batch', async t => {
  const { session, h, applyLayer, check, agent } = fixture(t);
  seedBaseLayer(session);
  const original = appendSurface(session, 'user/message', userMsg('Exact text ' + 'x'.repeat(35000)));
  await applyLayer({ threads: [
    { id: 'analog', context: 'Circuit', pending: 'Await five answers', verbatim: [{ note: 'Question', seq: [original.seq] }] },
    { id: 'physics', context: 'Audit ' + 'a'.repeat(6000) },
  ] });
  await check();
  const first = focusEvents(session, 'equivalence')[0];
  assert.match(textOf(first), /Circuit[\s\S]+Question[\s\S]+seq \[/);
  assert.doesNotMatch(textOf(first), /Exact text/);
  assert.match(textOf(first), /Audit/);
  for (let i = 1; i <= 4; i++) await applyLayer({ threads: [{ id: 'physics', context: `lesson${i}:` + 'y'.repeat(9000) }] });
  await check();
  const visible = session.surface.nodes.map(seq => session.eventAt(seq)).filter(e => e.type === 'user/message').map(textOf).join('\n');
  assert.ok(visible.length <= 16000);
  assert.match(visible, /focus_read/);
  assert.match(visible, /Await five answers/);
  assert.match(visible, /lesson4/);
  const tool = h.registeredTools.get('focus_read').tool;
  const restored = replaySession(session);
  const read = args => tool.execute(args, { agent: { ...agent, session: restored } });
  assert.match((await read({ memory: 'physics:1' })).text, /Audit/);
  assert.match((await read({ seq: [original.seq] })).text, /Exact text/);
  assert.match((await read({})).text, /analog/);
  const page = await read({ memory: ['physics:5', 'physics:4', 'physics:3'] });
  assert.match(page.text, /lesson4[\s\S]+More:/);
  const nextPage = await read({ cursor: page.cursor });
  assert.match(nextPage.text, /lesson3/);
  assert.match((await read({ cursor: nextPage.cursor })).text, /lesson2/);
  const nodes = restored.surface.nodes;
  await h.runPreStep({ ...agent, session: restored });
  assert.deepEqual(restored.surface.nodes, nodes);
});

test('scenario C leaves history to DSH, then announces pending and archive once, without reinflating it', async t => {
  const { h, session, agent, applyLayer, check } = fixture(t);
  seedBaseLayer(session);
  await applyLayer({ threads: [{ id: 'analog', context: 'Detailed lesson', pending: 'Wait for answers' }] });
  appendSurface(session, 'user/message', userMsg('x'.repeat(41000)));
  const nodes = session.surface.nodes.slice(1);
  const result = await h.preStepListeners[0].fn({ agent, messages: [] }, async () => {
    assert.deepEqual(session.surface.nodes.slice(1), nodes);
    session.append('user/message', userMsg('Native summary', { kind: 'compact-checkpoint', compactionId: 'abc' }),
      { surfaceOp: { op: 'replace', startSeq: nodes[0], endSeq: nodes.at(-1) }, sourceEventSeqs: nodes });
    return { kind: 'enter', messages: [] };
  });
  const recovery = result.messages.find(m => m.source.layer === 'recovery');
  assert.match(recovery.content[0].text, /focus_read[\s\S]+analog/);
  assert.doesNotMatch(recovery.content[0].text, /Detailed lesson|Wait for answers/);
  const status = result.messages.find(m => m.source.layer === 'outstanding');
  assert.match(status.content[0].text, /Wait for answers/);
  for (const msg of [recovery, status]) appendSurface(session, 'user/message', msg);
  assert.equal((await check()).messages.some(m => m.source.layer === 'recovery'), false);
  const restored = replaySession(session);
  assert.equal((await h.runPreStep({ ...agent, session: restored })).messages.length, 0);
  const tool = h.registeredTools.get('focus_read').tool;
  assert.match((await tool.execute({ memory: 'analog:1' }, { agent: { session: restored } })).text, /Detailed lesson/);
  const visible = () => session.surface.nodes.slice(1).map(seq => textOf(session.eventAt(seq))).join('\n');
  await applyLayer({ threads: [{ id: 'analog', pending: 'Await correction' }] });
  assert.match(visible(), /focus_read[\s\S]+Await correction/);
  assert.doesNotMatch(visible(), /Wait for answers/);
  await applyLayer({ threads: [{ id: 'analog', pending: null }] });
  assert.doesNotMatch(visible(), /Wait for answers|Await correction|outstanding/);
  assert.match(visible(), /focus_read/);
  assert.equal((await check()).messages.some(m => m.source.recovered !== undefined), false);
  await applyLayer({ threads: [{ id: 'analog', context: 'Answers received', pending: null }] });
  assert.equal(textOf(session.eventAt(session.surface.nodes[1])), 'Native summary');
});

const point = content => [{ content }];
const detailList = value => typeof value === 'string' ? point(value) : value;
const listFields = ['definitions', 'experience', 'conclusions', 'guidance', 'work_done', 'todos', 'next'];
const layer = (key, conclusions, extra = {}) => Object.fromEntries(Object.entries({ key, supersedes: [], conclusions, ...extra })
  .map(([field, value]) => [field, listFields.includes(field) ? detailList(value) : value]));
const appendSurface = (session, type, data) => session.append(type, data, { surfaceOp: 'append' });
const textOf = event => event.data.content.map(block => block.text).join('\n');

function assertLayer(event, { todos, next, outstanding, ...expected }) {
  assert.ok(event, `expected an equivalence layer for ${expected.key}`);
  const { kind, layer: name, createdAt, ...fields } = event.data.source;
  assert.equal(kind, FOCUS_SOURCE_KIND);
  assert.equal(name, 'equivalence');
  assert.deepEqual(fields, expected, 'only durable fields belong in the layer source');
  const text = textOf(event);
  const opening = `<equivalence key="${expected.key}" source="model-history">`;
  assert.ok(text.startsWith(`${opening}\n`) && text.endsWith('\n</equivalence>'));
  const sections = [['definitions', 'Definitions'], ['experience', 'Experience'], ['guidance', 'Guidance'], ['conclusions', 'Conclusions'], ['work_done', 'Work done']];
  const expectedLines = [opening];
  if (expected.context) expectedLines.push(expected.context);
  if (expected.recentDialogue) {
    if (expectedLines.length > 1) expectedLines.push('');
    expectedLines.push('<recent-dialogue source="session">', expected.recentDialogue, '</recent-dialogue>');
  }
  if (expected.supersedes.length) expectedLines.push(`Supersedes: ${expected.supersedes.join(', ')}`);
  for (const [field, label] of sections) {
    if (!expected[field]?.length) continue;
    if (expectedLines.length > 1) expectedLines.push('');
    expectedLines.push(`## ${label}`, '');
    for (const { content, known, unknown } of expected[field]) {
      expectedLines.push(`- ${content.replaceAll('\n', '\n  ')}`);
      if (known) expectedLines.push(`  - Known: ${known.replaceAll('\n', '\n    ')}`);
      if (unknown) expectedLines.push(`  - Unknown: ${unknown.replaceAll('\n', '\n    ')}`);
    }
  }
  expectedLines.push('</equivalence>');
  assert.equal(text, expectedLines.join('\n'), 'sections and their entries render in order');
  if (next) for (const entry of next) assert.ok(!text.includes(entry.content), 'next is never part of the durable equivalence layer');
}

test('complete tail folds across turns, chat, host updates, skill and parallel results without action hints', async t => {
  const { h, session, agent, check } = fixture(t);
  assert.equal(h.preStepListeners[0].opts?.prepend, true);
  const [system] = seedBaseLayer(session);
  const post = (text, source) => appendSurface(session, 'user/message', userMsg(text, source));
  post('Audit both packages. Do not edit or publish.');
  appendRead(session, 'manifest', 'Raw package metadata');
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } });
  session.append('turn/start', { turn: 2 });
  post('Editor: v2.4 is in staging.', { kind: 'dsh-lpipe-chat', form: 'notice', channels: ['wechat'] });
  post('Check release state', { kind: 'dsh-lpipe-wake', form: 'notice', wake: 'planned' });
  post('Workspace changed', { kind: 'runtime-context', form: 'snapshot', sections: [] });
  post('Updated catalog', { kind: 'skill-catalog', form: 'catalog', entries: [], update: true });
  post('Do not publish', { kind: 'agent-instructions', form: 'instructions', changes: [] });
  post('Skill instructions', { kind: 'skill-invocation', form: 'instructions', name: 'audit' });
  post('Sampled time', { kind: 'time-context', form: 'snapshot', sections: [] });
  const declarations = [{ name: 'audit', description: 'Check the release.', parameters: { type: 'object' } }];
  const header = session.append('request/header', { header: { tools: declarations }, reason: 'change' });
  session.requestHeader = () => header.data.header;
  session.toolHistory = () => ({ tools: declarations, updates: [] });
  appendSurface(session, 'developer/message', {
    turn: 2, step: 1, headerSeq: header.seq,
    message: { id: randomUUID(), role: 'developer', source: { kind: 'tool-registry' }, content: [
      { type: 'tool-removal', toolName: 'old-audit' }, { type: 'tool-addition', toolName: 'audit' },
    ] },
  });
  appendSurface(session, 'developer/message', { turn: 2, step: 1,
    message: { ...userMsg('Preserve the audit scope.', { kind: 'app-context' }), role: 'developer' } });
  const snapshot = post('Earlier settings', { kind: 'dsh-lpipe-memory/settings' });
  session.append('developer/message', { turn: 2, step: 1,
    message: { id: randomUUID(), role: 'developer', source: snapshot.data.source, content: [] } },
  { surfaceOp: { op: 'replace', startSeq: snapshot.seq, endSeq: snapshot.seq }, sourceEventSeqs: [snapshot.seq] });
  post('Consider a checkpoint', { kind: FOCUS_SOURCE_KIND, layer: 'nudge', form: 'notice' });
  const calls = [{ id: 'load-skill', name: 'skill', args: { name: 'audit' } }, { id: 'sibling', name: 'read', args: { file_path: 'input' } }];
  appendSurface(session, 'assistant/message', assistantToolCallMsg(2, 1, calls));
  appendSurface(session, 'tool/result', toolResultMsg(2, 1, 'sibling', 'Package input'));
  appendSurface(session, 'tool/result', toolResultMsg(2, 1, 'load-skill', 'Read-only audit instructions'));
  post('Continue');
  const a = { keep: { audit: 'The user authorized a read-only audit; no publication. The editor reports v2.4 is in staging; this is unverified. Compared both manifests.' } };
  const tool = h.registeredTools.get(FOCUS_TOOL_NAME).tool;
  appendSurface(session, 'assistant/message', assistantToolCallMsg(2, 2, [{ id: 'first', name: FOCUS_TOOL_NAME, args: a }]));
  const output = await tool.execute(a, { agent });
  appendSurface(session, 'tool/result', toolResultMsg(2, 2, 'first', output.summary));
  const consumed = session.surface.nodes.slice(1);
  const protectedNodes = consumed.filter(n => session.eventAt(n).type === 'developer/message'
    && session.eventAt(n).data.message.source.kind !== 'tool-registry');
  const incoming = [userMsg('Start with the integration package.')];
  assert.deepEqual((await check(incoming)).messages, incoming, 'uncommitted directions keep their place');
  const [first] = focusEvents(session, 'memory');
  assert.equal(first.data.source.key, output.key);
  assert.equal(first.data.source.entries[0].text, a.keep.audit);
  assert.ok(textOf(first).includes(a.keep.audit));
  const nodes = session.surface.nodes;
  assert.deepEqual(nodes.filter(n => consumed.includes(n)), protectedNodes);
  assert.equal(nodes[0], system);
  assert.deepEqual([...focusEvents(session, 'covered'), first].flatMap(e => e.sourceEventSeqs),
    consumed.filter(n => !protectedNodes.includes(n)), 'every non-protected tail node is shadowed');

  const restored = replaySession(session);
  const resume = () => h.runPreStep({ id: restored.id, session: restored });
  const end = restored.seq;
  await resume();
  assert.equal(restored.seq, end, 'replaying a successful checkpoint never repeats it');
  appendSurface(restored, 'user/message', userMsg('Check licenses instead.'));
  const b = layer('package-licenses', point('Both packages declare MIT.'));
  appendCheckpoint(restored, 'second', b);
  await resume();
  const [second] = focusEvents(restored, 'equivalence');
  assertLayer(second, b);
  assert.deepEqual(restored.surface.nodes, [...nodes, second.seq]);
  assert.equal(focusEvents(restored, 'objective').length, 0, 'an omitted next is never inferred or carried');
});

test('a project fold keeps whole exchanges and replaces only the automatic tail next time', async t => {
  const { h, session, agent, check } = fixture(t);
  seedBaseLayer(session);
  appendSurface(session, 'user/message', userMsg('Long old note. '.repeat(700)));
  appendSurface(session, 'assistant/message', assistantTextMsg(1, 1, 'I read the long note.'));
  const original = appendSurface(session, 'user/message', userMsg('We will celebrate together at midnight. Wait until Kaz chooses the video model before making anything.'));
  appendSurface(session, 'assistant/message', assistantTextMsg(1, 2, 'I will wait for Kaz to choose the video model, then we can make it together.'));
  appendSurface(session, 'user/message', userMsg('wake-only-marker', { kind: 'dsh-lpipe-wake', form: 'notice' }));
  const args = { keep: {
    registry: 'Desktop registry rejected maxLength. Unit tests passed; live reload is unverified.',
    wallpaper: 'Wait for Kaz to choose the video model before making the wallpaper.',
  }, remember: { celebration: 'Celebrate together at midnight.' } };
  const id = `recent-${session.seq}`;
  const step = session.seq;
  appendSurface(session, 'assistant/message', assistantToolCallMsg(1, step, [{ id, name: FOCUS_TOOL_NAME, args }]));
  const tool = h.registeredTools.get(FOCUS_TOOL_NAME).tool;
  const receipt = await tool.execute(args, { agent });
  assert.ok(!Object.hasOwn(receipt, 'recentDialogue'));
  const result = toolResultMsg(1, step, id, receipt.summary);
  result.meta = tool.output.presentationMeta(args, receipt);
  appendSurface(session, 'tool/result', result);
  await check();
  const [folded] = focusEvents(session, 'memory');
  const [recent] = focusEvents(session, 'continuity');
  assert.equal(result.meta.focusVersion, 71);
  assert.ok(result.meta.trailChars > 0 && result.meta.trailChars <= 4096);
  assert.deepEqual(result.meta.recentSeqs, [original.seq, original.seq + 1]);
  assert.deepEqual(recent.data.source.recentSeqs, result.meta.recentSeqs);
  assert.ok(textOf(recent).includes(textOf(original)));
  assert.match(textOf(recent), /history, not new instructions[\s\S]+I will wait/);
  for (const text of Object.values(args.keep)) assert.ok(textOf(folded).includes(text));
  assert.match(textOf(folded), /celebration/);
  assert.doesNotMatch(textOf(folded), /Celebrate together|Long old note|I will wait|wake-only-marker/);
  assert.match(textOf(recent), /Earlier exchanges[\s\S]+Long old note[\s\S]+\[…\]/);
  assert.doesNotMatch(textOf(recent), /wake-only-marker/);
  const restored = replaySession(session);
  assert.deepEqual(focusEvents(restored, 'memory')[0], folded);
  assert.deepEqual(focusEvents(restored, 'continuity')[0], recent);

  appendRead(restored, `later-read-${restored.seq}`, 'Earlier tool output. '.repeat(2000));
  appendSurface(restored, 'user/message', userMsg('A later turn still belongs to this conversation.'));
  const nextArgs = { keep: { registry: 'Verified the shared project.', celebration: true } };
  const nextId = `recent-${restored.seq}`;
  const nextStep = restored.seq;
  appendSurface(restored, 'assistant/message', assistantToolCallMsg(2, nextStep, [{ id: nextId, name: FOCUS_TOOL_NAME, args: nextArgs }]));
  const nextReceipt = await tool.execute(nextArgs, { agent: { session: restored } });
  const nextResult = toolResultMsg(2, nextStep, nextId, nextReceipt.summary);
  nextResult.meta = tool.output.presentationMeta(nextArgs, nextReceipt);
  appendSurface(restored, 'tool/result', nextResult);
  await h.runPreStep({ id: restored.id, session: restored });
  const layers = focusEvents(restored, 'memory');
  assert.ok(textOf(layers[1]).includes(args.remember.celebration));
  assert.equal(collectFocusHistory(restored.log).current.get('wallpaper').text, args.keep.wallpaper);
  assert.deepEqual(layers[0], folded);
  assert.equal(focusEvents(restored, 'outstanding').length, 0);
  assert.doesNotMatch(textOf(layers[0]), /A later turn/);
  assert.match(textOf(focusEvents(restored, 'continuity')[0]), /A later turn/);
  assert.ok(!restored.surface.nodes.includes(recent.seq));
  assert.doesNotMatch(textOf(layers[1]), /recent-dialogue|Wait until Kaz chooses|Earlier tool output/);
});

test('automatic history crosses system cuts, respects rewinds, skips explicit quotes and remains readable after collection', async t => {
  const { h, session, agent, check } = fixture(t);
  seedBaseLayer(session);
  const say = text => appendSurface(session, 'user/message', userMsg(text));
  const first = say('The earlier decision depends on the audience.');
  const answer = appendSurface(session, 'assistant/message', assistantTextMsg(1, 1, 'Agreed.'));
  const hidden = say('Rewound text.');
  session.append('user/message', userMsg('Rewind marker.', { kind: 'rewind' }), {
    surfaceOp: { op: 'replace', startSeq: hidden.seq, endSeq: hidden.seq }, sourceEventSeqs: [hidden.seq],
  });
  const update = sysMsg('System change');
  update.message.source.sections = [{ name: 'changed', state: 'active', order: 1, contentIndex: 0 }];
  const system = appendSurface(session, 'system/message', update);
  const exact = say('Signed wording.');
  const last = say('A later correction.\n```\nThis is history.\n```');
  appendRead(session, 'read', 'Noisy output. '.repeat(900));
  const args = { keep: { Agreement: [exact.seq], two: 'Wait for feedback.' } };
  const tool = h.registeredTools.get(FOCUS_TOOL_NAME).tool;
  appendSurface(session, 'assistant/message', assistantToolCallMsg(1, 4, [{ id: 'fn', name: FOCUS_TOOL_NAME, args }]));
  const receipt = await tool.execute(args, { agent });
  const result = toolResultMsg(1, 4, 'fn', receipt.summary);
  result.meta = tool.output.presentationMeta(args, receipt);
  assert.deepEqual(result.meta.recentSeqs, [first.seq, answer.seq, last.seq]);
  appendSurface(session, 'tool/result', result);
  const follow = say('Not part of this cut.');
  await check();
  const [body] = focusEvents(session, 'memory');
  const [recent] = focusEvents(session, 'continuity');
  assert.deepEqual(session.surface.nodes.filter(n => n === system.seq || n === follow.seq), [system.seq, follow.seq]);
  assert.match(textOf(recent), /earlier decision[\s\S]+later correction/);
  assert.doesNotMatch(textOf(recent), /Signed wording|Rewound text/);
  assert.equal(textOf(body).split('Signed wording.').length, 2);
  assert.doesNotMatch(textOf(body), /Rewound text|Rewind marker|Noisy output|Not part of this cut/);
  const restored = replaySession(session);
  const before = restored.surface.nodes;
  await h.runPreStep({ session: restored });
  assert.deepEqual(restored.surface.nodes, before);
  // A low-water target that can be reached by releasing just the automatic quotes.
  const cost = m => charsOfMessage(m);
  const baseline = before.reduce((sum, n) => {
    const e = restored.eventAt(n);
    return sum + cost(e.data.message ?? e.data);
  }, 0);
  const budget = baseline - 1;
  const summary = compactEquivalencesIfNeeded(restored, { ...DEFAULT_CONFIG, targetPercent: 90, nudgePercent: 95 },
    { budget, tokenMeter: { estimateMessage: cost, measure: () => ({ totalTokens: baseline }) } });
  assert.deepEqual(summary.shortened, []);
  assert.deepEqual(summary.archived, []);
  const [reduced] = focusEvents(restored, 'memory');
  assert.match(textOf(reduced), /Signed wording/);
  assert.doesNotMatch(textOf(reduced), /earlier decision|later correction/);
  assert.match(textOf(reduced), /Wait for feedback/);
  assert.doesNotMatch(textOf(focusEvents(restored, 'continuity')[0]), /later correction/);
  const readTool = h.registeredTools.get('focus_read').tool;
  const read = args => readTool.execute(args, { agent: { session: replaySession(restored) } });
  assert.doesNotMatch((await read({ memory: 'Agreement' })).text, /later correction/);
  const historical = (await read({ seq: [first.seq, last.seq] })).text;
  assert.equal(historical.split('A later correction.').length, 2);
  assert.match(historical, /earlier decision/);
  assert.doesNotMatch(historical, /Rewound text|Not part of this cut/);
});

test('todo checkpoint keeps its surface range when newer surface context follows it', async t => {
  const { h, session, check } = fixture(t);
  const head = appendSurface(session, 'system/message', sysMsg());
  const args = layer('todo-checkpoint-followed', 'Captured the ongoing review.', {
    todos: point('Review the remaining files.'), next: point('Inspect the next file.'),
  });
  appendCheckpoint(session, 'todo-followed', args);
  const followup = appendSurface(session, 'user/message', userMsg('Also verify the changelog.'));
  await check();
  const [fold] = focusEvents(session, 'equivalence');
  const [todo] = focusEvents(session, 'outstanding');
  assert.deepEqual(session.surface.nodes, [head.seq, fold.seq, todo.seq, followup.seq]);
  assert.equal(session.eventAt(followup.seq).data.content[0].text, 'Also verify the changelog.');
  assert.ok(session.surface.nodes.includes(head.seq));
});

test('a legacy tail checkpoint emits its equivalence and outstanding work only in one batch', async t => {
  const { h, session, applyLayer } = fixture(t);
  const head = appendSurface(session, 'system/message', sysMsg());
  const args = layer('todo-tail', 'The work remains underway.', {
    todos: point('Review the remaining files.'), next: point('Inspect the next file.'),
  });
  let batch;
  const append = session.append.bind(session);
  session.append = function (type, data, opts) {
    if (Array.isArray(type)) batch = type;
    return append(type, data, opts);
  };
  await applyLayer(args);
  assert.ok(Array.isArray(batch), 'tail extras must be committed with a single native append batch');
  assert.deepEqual(batch.map(([type, , opts]) => [type, opts.surfaceOp]), [
    ['user/message', { op: 'replace', startSeq: 1, endSeq: 1 }],
    ['user/message', { op: 'replace', startSeq: 2, endSeq: 2 }],
  ]);
  const [equivalence] = focusEvents(session, 'equivalence');
  const [todo] = focusEvents(session, 'outstanding');
  assertLayer(equivalence, args);
  assert.deepEqual(todo.data.source.entries, args.todos);
  assert.equal(textOf(todo), `<outstanding source="previous-account">\n${todo.data.source.rawText}\n</outstanding>`);
  assert.deepEqual(session.surface.nodes, [head.seq, equivalence.seq, todo.seq]);
});

test('restoring materialized legacy hints leaves the archive and user follow-up untouched', async t => {
  const { session, applyLayer } = fixture(t);
  const head = appendSurface(session, 'system/message', sysMsg());
  const firstArgs = layer('package-scope', 'Read-only audit.', { next: point('Read the manifest.') });
  await applyLayer(firstArgs);
  const [first] = focusEvents(session, 'equivalence');
  assertLayer(first, firstArgs);
  const hint = appendSurface(session, 'user/message', userMsg('Run everything again', { kind: FOCUS_SOURCE_KIND, layer: 'objective', origin: 'model' }));
  const followup = appendSurface(session, 'user/message', userMsg('No retest.'));
  const { foldPendingEquivalences } = await import('../src/surface.mjs');
  foldPendingEquivalences(session);
  const [clean] = focusEvents(session, 'equivalence');
  assertLayer(clean, firstArgs);
  assert.deepEqual(session.surface.nodes, [head.seq, clean.seq, followup.seq]);
  assert.equal(session.eventAt(hint.seq), hint);
  const secondArgs = layer('license', 'The manifest declares MIT.');
  await applyLayer(secondArgs);
  const [, second] = focusEvents(session, 'equivalence');
  assertLayer(second, secondArgs);
  assert.deepEqual(session.surface.nodes, [head.seq, clean.seq, second.seq]);
});

test('legacy outstanding entries remain with their own layer on resume, even with a later blocked fold', async t => {
  const { session, check } = fixture(t);
  const head = appendSurface(session, 'system/message', sysMsg());
  const fold = appendSurface(session, 'user/message', userMsg('Historical account', { kind: FOCUS_SOURCE_KIND, layer: 'equivalence', ...layer('older', 'Verified.') }));
  const entries = point('Ship the packages.');
  appendSurface(session, 'user/message', userMsg('Old list', { kind: FOCUS_SOURCE_KIND, layer: 'todos', entries }));
  appendSurface(session, 'user/message', userMsg('Retest', { kind: FOCUS_SOURCE_KIND, layer: 'objective', origin: 'model' }));
  const obstacle = appendSurface(session, 'system/message', sysMsg('Later instructions'));
  appendCheckpoint(session, 'later', { context: 'Later work.', outstanding: ['A later request.'] });
  await check();
  const [work] = focusEvents(session, 'outstanding');
  assert.deepEqual(work.data.source.entries, entries);
  assert.deepEqual(session.surface.nodes.slice(0, 4), [head.seq, fold.seq, work.seq, obstacle.seq]);
  assert.deepEqual(focusEvents(session, 'objective'), []);
  const end = session.seq;
  await check();
  assert.equal(session.seq, end);
});

test('an unsafe span is left untouched, not partially folded after the obstacle', async t => {
  for (const [name, obstacle] of [
    ['later system instructions', s => appendSurface(s, 'system/message', sysMsg('New system instructions'))],
    ['tool update without independent schemas', s => appendSurface(s, 'developer/message', { turn: 1, step: 3, message: { id: randomUUID(), role: 'developer', source: { kind: 'tool-registry' }, content: [{ type: 'tool-removal', toolName: 'audit' }] } })],
    ['missing sibling result', s => {
      appendSurface(s, 'assistant/message', assistantToolCallMsg(1, 3, [{ id: 'a', name: 'read', args: {} }, { id: 'b', name: 'skill', args: {} }]));
      appendSurface(s, 'tool/result', toolResultMsg(1, 3, 'a', 'Only one result'));
    }],
    ['result with wrong call ID', s => {
      appendSurface(s, 'assistant/message', assistantToolCallMsg(1, 3, [{ id: 'a', name: 'read', args: {} }]));
      appendSurface(s, 'tool/result', toolResultMsg(1, 3, 'other', 'Not its result'));
    }],
    ['result from a different step', s => {
      appendSurface(s, 'assistant/message', assistantToolCallMsg(1, 3, [{ id: 'a', name: 'read', args: {} }]));
      appendSurface(s, 'tool/result', toolResultMsg(1, 4, 'a', 'Unrelated step'));
    }],
    ['orphan result', s => appendSurface(s, 'tool/result', toolResultMsg(1, 3, 'unknown', 'Orphan'))],
  ]) {
    await t.test(name, async t => {
      const { session, check } = fixture(t);
      seedBaseLayer(session);
      appendRead(session, 'before', 'Must not be stranded.');
      obstacle(session);
      appendRead(session, 'after', 'Must not be replaced either.');
      appendCheckpoint(session, 'blocked', layer('blocked', 'Do not apply.'));
      const nodes = session.surface.nodes;
      const seq = session.seq;
      await check();
      assert.deepEqual(session.surface.nodes, nodes);
      assert.equal(session.seq, seq, 'no replacements, even an empty placeholder');
    });
  }
});

test('pending, failed, interrupted and invalid checkpoints never authorize a fold on replay', async t => {
  for (const mode of ['pending', 'failed', 'interrupted', 'invalid']) {
    await t.test(mode, async t => {
      const { h, session } = fixture(t);
      seedBaseLayer(session);
      appendRead(session, 'raw', 'This evidence must remain available.');
      const args = mode === 'invalid' ? { conclusions: [{ key: 'legacy', text: 'not accepted' }] } : layer('review', 'Checked the evidence.');
      const call = assistantToolCallMsg(1, 3, [{ id: 'review', name: FOCUS_TOOL_NAME, args }]);
      if (mode === 'interrupted') call.interrupted = true;
      appendSurface(session, 'assistant/message', call);
      if (mode !== 'pending') appendSurface(session, 'tool/result', toolResultMsg(1, 3, 'review', mode, mode === 'failed'));
      const restored = replaySession(session);
      const agent = { id: restored.id, session: restored };
      const end = restored.seq;
      await h.runPreStep(agent);
      assert.deepEqual(restored.surface.nodes, session.surface.nodes);
      assert.equal(restored.seq, end);
      if (mode === 'pending') {
        appendSurface(restored, 'tool/result', toolResultMsg(1, 3, 'review', 'Recorded'));
        await h.runPreStep(agent);
        assertLayer(focusEvents(restored, 'equivalence')[0], args);
      }
    });
  }
});

test('a completed checkpoint before a later committed direction and open batch preserves both', async t => {
  const { h, session } = fixture(t);
  const [head] = seedBaseLayer(session);
  appendRead(session, 'search', 'Located the manifest.');
  const args = layer('manifest-file', 'The manifest is in packages/core.', { next: point('Read its metadata.') });
  appendCheckpoint(session, 'manifest', args);
  const redirect = appendSurface(session, 'user/message', userMsg('Inspect its license first.'));
  const open = appendSurface(session, 'assistant/message', assistantToolCallMsg(2, 1, [{ id: 'later', name: 'read', args: { file_path: 'LICENSE' } }]));
  const restored = replaySession(session);
  await h.runPreStep({ id: restored.id, session: restored });
  const [conclusion] = focusEvents(restored, 'equivalence');
  assertLayer(conclusion, args);
  assert.deepEqual(restored.surface.nodes, [head, conclusion.seq, redirect.seq, open.seq]);
  assert.deepEqual(restored.eventAt(redirect.seq), redirect);
  assert.deepEqual(restored.eventAt(open.seq), open);
});

test('consecutive pending checkpoints retain both durable layers but only the latest outstanding work', async t => {
  const { h, session } = fixture(t);
  const [head] = seedBaseLayer(session);
  const pending = [{ content: 'Review the license.', known: 'Manifest is available.', unknown: 'License version.' }, { content: 'Report to the user.' }];
  const a = layer('package-location', 'The manifest is under packages/core.', { todos: pending, next: point('Inspect the license.') });
  const b = { key: 'license-scope', supersedes: [], guidance: point('The user requires a read-only license review.'),
    next: [{ content: 'Verify the license notice.', known: 'Read-only review.' }, { content: 'Compare it with the manifest.' }] };
  appendCheckpoint(session, 'location', a);
  appendCheckpoint(session, 'license-review', b);
  const restored = replaySession(session);
  const agent = { id: restored.id, session: restored };
  await h.runPreStep(agent);
  const [first, second] = focusEvents(restored, 'equivalence');
  assertLayer(first, a);
  assertLayer(second, b);
  const [todo] = focusEvents(restored, 'outstanding');
  assert.deepEqual(todo.data.source.entries, a.todos, 'the second checkpoint omits todos');
  assert.match(todo.data.source.rawText, /Review the license\./);
  assert.deepEqual(restored.surface.nodes, [head, first.seq, second.seq, todo.seq]);
  const replay = replaySession(restored);
  const resumed = { id: replay.id, session: replay };
  const end = replay.seq;
  await h.runPreStep(resumed);
  assert.equal(replay.seq, end, 'replay does not fold either checkpoint again');

  const clear = layer('license-reviewed', 'The license notice is verified.', { todos: [] });
  appendCheckpoint(replay, 'done', clear);
  await h.runPreStep(resumed);
  const last = focusEvents(replay, 'equivalence').at(-1);
  assertLayer(last, clear);
  assert.deepEqual(replay.surface.nodes, [head, first.seq, second.seq, last.seq], 'a clear removes both prompts');
});

function readFoldDiagnostics(h) {
  return readFileSync(join(h.focusDir, 'focus.jsonl'), 'utf8').trimEnd().split('\n')
    .map(line => JSON.parse(line)).filter(entry => entry.event === 'folded');
}

test('folded diagnostics preserve original arguments in batch order without changing the surface', async t => {
  const { h, session, check } = fixture(t);
  seedBaseLayer(session);
  const a = layer('assistant-args', '  assistant finding\n', {
    work_done: point(' read both files '), next: point(' earlier hint '),
  });
  const b = layer('trace-args', '\ntrace finding\t', { supersedes: [a.key], next: [], definitions: point(' exact term ') });
  const addTraced = (id, assistantArgs, traceArgs) => {
    const step = session.seq;
    appendSurface(session, 'assistant/message', assistantToolCallMsg(1, step, [{ id, name: FOCUS_TOOL_NAME, args: assistantArgs }]));
    session.append('tool/call', { turn: 1, step, callId: id, name: FOCUS_TOOL_NAME, arguments: traceArgs });
    appendSurface(session, 'tool/result', toolResultMsg(1, step, id, 'Recorded'));
  };
  addTraced('first', a, { ...a, conclusions: point('assistant finding') });
  addTraced('second', undefined, b);
  await check();
  await check();
  const rows = readFoldDiagnostics(h);
  assert.equal(rows.length, 1, 'a second pre-step must not duplicate the success');
  assert.deepEqual(rows[0].keys, [a.key, b.key]);
  assert.deepEqual(rows[0].equateArgs, [a, b]);
  const [first, second] = focusEvents(session, 'equivalence');
  assertLayer(first, layer(a.key, 'assistant finding', { work_done: 'read both files' }));
  assertLayer(second, layer(b.key, 'trace finding', { supersedes: [a.key], definitions: 'exact term' }));
  assert.deepEqual(focusEvents(session, 'objective'), []);
});

test('a folded diagnostic exceeding the UTF-8 rolling budget is readable as one complete row', async t => {
  const { h, session, applyLayer } = fixture(t);
  seedBaseLayer(session);
  const args = layer('oversize-audit', 'Verified.', { work_done: '\u3000'.repeat(700000) + ' done ' });
  assert.ok(Buffer.byteLength(args.work_done[0].content, 'utf8') > 2 * 1024 * 1024);
  await applyLayer(args);
  const rows = readFoldDiagnostics(h);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].equateArgs, [args]);
  assertLayer(focusEvents(session, 'equivalence')[0], layer(args.key, 'Verified.', { work_done: 'done' }));
});

test('a changed definition keeps both meanings in order until a later layer explicitly covers both', async t => {
  const { h, session, applyLayer, check } = fixture(t, testPressure);
  const [head] = seedBaseLayer(session);
  const prompt = h.sections[0].text({ scope: { id: session.id, session } });
  assert.match(prompt, /substantial context/i);
  const tool = h.registeredTools.get(FOCUS_TOOL_NAME).tool;
  assert.match(tool.description, /Unmentioned memories persist/i);
  const first = { key: 'launch-in-design', supersedes: [], definitions: point('In design, launch means the first internal demo.') };
  const second = { key: 'launch-in-ops', supersedes: [], definitions: point('In operations, launch means public availability.'), next: point('Ask which audience is in scope.') };
  await applyLayer(first);
  await applyLayer(second);
  const [a, b] = focusEvents(session, 'equivalence');
  assertLayer(a, first);
  assertLayer(b, second);
  const pressure = [userMsg('x'.repeat(32000))];
  const reminder = (await check(pressure)).messages.at(-1);
  assert.equal(reminder.source.layer, 'pressure');
  assert.match(reminder.content[0].text, /Fold with `focus_equate` before other work/);
  assert.deepEqual(session.surface.nodes, [head, a.seq, b.seq]);

  const restored = replaySession(session);
  const agent = { id: restored.id, session: restored };
  const current = { key: 'launch-by-stage', supersedes: [first.key, second.key],
    definitions: [{ content: `${first.definitions[0].content}\n${second.definitions[0].content}` }], experience: point('Check the audience before scheduling a launch.'),
    conclusions: point('The operations launch is still pending.'), guidance: point('Use the team’s stage-specific terminology.'),
    work_done: point('Confirmed the design demo took place.') };
  appendCheckpoint(restored, 'both-meanings', current);
  await h.runPreStep(agent);
  assert.deepEqual(focusEvents(restored, 'equivalence').map(e => e.data.source.key), [first.key, second.key, current.key]);
  await h.runPreStep(agent, pressure);
  assert.deepEqual(restored.surface.nodes.slice(0, 3), [head, a.seq, b.seq], 'critical warning alone leaves the cache prefix untouched');
  const previous = focusEvents(restored, 'equivalence').at(-1);
  h.setNow(h.getNow() + 61 * 60000);
  await h.runPreStep(agent);
  const [survivor] = focusEvents(restored, 'equivalence');
  assert.deepEqual(survivor.sourceEventSeqs, [a.seq, b.seq, previous.seq]);
  assert.deepEqual(restored.surface.nodes, [head, survivor.seq]);
  assertLayer(survivor, current);
  assert.deepEqual(restored.eventAt(a.seq), a);
  assert.deepEqual(restored.eventAt(b.seq), b);
});

test('older tool receipts and conclusion sources are ordinary context, not equivalence boundaries', async t => {
  const { h, session } = fixture(t, testPressure);
  const [head] = seedBaseLayer(session);
  appendSurface(session, 'assistant/message', assistantTextMsg(1, 1, 'a'.repeat(16000)));
  const old = { key: 'old-layer', supersedes: [], result: 'A historical conclusion.' };
  appendSurface(session, 'assistant/message', assistantToolCallMsg(1, 2, [{ id: 'old', name: 'focus_conclude', args: old }]));
  appendSurface(session, 'tool/result', toolResultMsg(1, 2, 'old', 'Recorded'));
  appendSurface(session, 'user/message', userMsg(old.result, { kind: FOCUS_SOURCE_KIND, layer: 'conclusion', ...old }));
  const restored = replaySession(session);
  const agent = { id: restored.id, session: restored };
  const original = restored.surface.nodes;
  const request = userMsg('x'.repeat(32000));
  const { messages } = await h.runPreStep(agent, [request]);
  assert.deepEqual(restored.surface.nodes, original, 'old calls do not materialize on replay');
  assert.deepEqual(messages.map(m => m.source.layer), [undefined, 'seq', 'pressure'], 'pressure takes priority even before the first fold');
  const args = { key: 'observations', supersedes: [], experience: point('Use the trace to distinguish attempts from success.') };
  appendCheckpoint(restored, 'observations', args);
  await h.runPreStep(agent);
  const [current] = focusEvents(restored, 'equivalence');
  assertLayer(current, args);
  assert.deepEqual(restored.surface.nodes, [head, current.seq], 'the old source does not mark the start of the fold');
});

test('invalid equivalence sources do not reset the work meter, trigger pressure or fence off earlier work', async t => {
  const { session, check, applyLayer } = fixture(t, testPressure);
  const [head] = seedBaseLayer(session);
  appendSurface(session, 'assistant/message', assistantTextMsg(1, 1, 'x'.repeat(16000)));
  const source = { kind: FOCUS_SOURCE_KIND, layer: 'equivalence', key: 'mixed', supersedes: [], definitions: point('New spelling.') };
  appendSurface(session, 'user/message', userMsg('Mixed format.', { ...source, result: 'Obsolete field.' }));
  appendSurface(session, 'user/message', userMsg('Unknown reference.', { ...source, key: 'unknown', supersedes: ['missing'] }));
  const before = session.surface.nodes;
  const input = userMsg('x'.repeat(32000));
  const { messages } = await check([input]);
  assert.deepEqual(messages.map(m => m.source.layer), [undefined, 'seq', 'pressure']);
  assert.deepEqual(session.surface.nodes, before);
  const args = layer('verified', 'A valid replacement.');
  await applyLayer(args);
  const [current] = focusEvents(session, 'equivalence');
  assertLayer(current, args);
  assert.deepEqual(session.surface.nodes, [head, current.seq]);
});

test('idle and pressure remove only explicitly superseded layers, preserving full active history and unrelated tail nodes', async t => {
  for (const trigger of ['idle', 'pressure']) {
    await t.test(trigger, async t => {
      const { h, session, check, applyLayer } = fixture(t, { idleMinutes: 5, ...testPressure });
      const [head] = seedBaseLayer(session);
      const a = layer('original-location', 'The first manifest was under src.' + ' prior'.repeat(4300));
      const keep = layer('original-constraints', 'Keep intact: ' + 'x'.repeat(4700) + ' END_OF_RECORD', { work_done: 'Captured the original constraints.' });
      const b = layer('temp-location', 'An intermediate manifest used tmp/.');
      const current = layer('verified-location', 'The current manifest is under pkg/.', { supersedes: [a.key, b.key], next: point('Run the audit without editing.') });
      for (const args of [a, keep, b, current]) await applyLayer(args);
      const [retiredA, kept, retiredB, last] = focusEvents(session, 'equivalence');
      assert.deepEqual(focusEvents(session, 'equivalence').map(e => e.data.source.key), [a.key, keep.key, b.key, current.key], 'ordinary folds stack even explicitly covered layers until cleanup');
      const tail = appendSurface(session, 'user/message', userMsg('Do not edit.'));
      session.append('turn/end', { turn: 1, reason: { kind: 'completed' } });
      // 72,768 context minus 32,768 headroom, at one test token per character.
      const remaining = 40_000 - session.surface.nodes.reduce((n, seq) => {
        const event = session.eventAt(seq);
        return n + charsOfMessage(event.type === 'user/message' ? event.data : event.data.message);
      }, 0);
      const incoming = trigger === 'pressure' ? [userMsg('z'.repeat(remaining))] : [];
      if (trigger === 'pressure') {
        const prefix = session.surface.nodes;
        await check([userMsg('z'.repeat(remaining - 1))]);
        assert.deepEqual(session.surface.nodes, prefix, 'one token below the host threshold keeps every layer');
      }
      if (trigger === 'idle') h.setNow(h.getNow() + 6 * 60000);
      await check(incoming);
      const active = focusEvents(session, 'equivalence');
      assert.deepEqual(active.map(e => e.data.source.key), [keep.key, current.key]);
      assertLayer(active[0], keep);
      assertLayer(active[1], current);
      assert.deepEqual(active.map(event => event.sourceEventSeqs), [[retiredA.seq, kept.seq], [retiredB.seq, last.seq]]);
      assert.deepEqual(session.surface.nodes, [head, ...active.map(e => e.seq), tail.seq]);
      const restored = replaySession(session);
      const gen = restored.surface.replaceGeneration;
      await h.runPreStep({ id: restored.id, session: restored }, incoming);
      assert.equal(restored.surface.replaceGeneration, gen, 'a clean stack cannot be compacted again to meet a character quota');
    });
  }
});

test('large discard migrates exact grouped messages to an in-place source anchor and Focus reads them later', async t => {
  const { h, session, check } = fixture(t, { idleMinutes: 5 });
  seedBaseLayer(session);
  const originalUser = appendSurface(session, 'user/message', userMsg('The approved scene list must remain exact.'));
  const originalAssistant = session.append('assistant/message', assistantTextMsg(1, 1, 'Keep the eight scenes and their order.'), { surfaceOp: 'append' });
  const first = { context: 'Theme planning continues.', outstanding: [], verbatim: [
    { note: 'approved theme proposal', seq: [originalUser.seq, originalAssistant.seq] },
  ] };
  appendCheckpoint(session, 'verbatim-first', first);
  await check();
  const firstLayer = focusEvents(session, 'equivalence')[0];
  assert.match(textOf(firstLayer), /approved theme proposal/);
  assert.ok(textOf(firstLayer).includes('Keep the eight scenes and their order.'));

  appendCheckpoint(session, 'later-topic', { context: 'A separate topic is active.', outstanding: [], supersedes: ['f1'] });
  await check();
  h.setNow(h.getNow() + 6 * 60_000);
  await check();
  const anchorSeq = session.surface.nodes.find(seq => session.eventAt(seq).data.source?.layer === 'anchors');
  assert.ok(Number.isSafeInteger(anchorSeq));
  assert.ok(session.surface.nodes.indexOf(anchorSeq) < session.surface.nodes.indexOf(focusEvents(session, 'equivalence').at(-1).seq),
    'the anchor stays at the old layer position');
  const anchor = session.eventAt(anchorSeq);
  assert.match(textOf(anchor), /f1-v1/);
  assert.match(textOf(anchor), /seq \[/);
  assert.doesNotMatch(textOf(anchor), /The approved scene list must remain exact/);

  const readTool = h.registeredTools.get('focus_read').tool;
  const restored = replaySession(session);
  const reader = h.registeredTools.get('focus_read').tool;
  const result = await reader.execute({ seq: [originalUser.seq, originalAssistant.seq] }, { agent: { id: restored.id, session: restored } });
  assert.ok(result.text.includes('The approved scene list must remain exact.'));
  assert.ok(result.text.includes('Keep the eight scenes and their order.'));
  assert.ok(readTool);

  appendCheckpoint(restored, 'retire-quote', { context: 'The quote is no longer active.', outstanding: [], supersedes: ['f1-v1'] });
  await h.runPreStep({ id: restored.id, session: restored });
  const retired = collectFocusHistory(restored.snapshotEvents());
  assert.ok(retired.retired.has('f1-v1'));
  assert.ok((await reader.execute({ seq: [originalUser.seq] }, { agent: { id: restored.id, session: restored } })).text.includes('The approved scene list must remain exact.'));
});

test('low-space notices do not evict or truncate valid layers and are deduplicated on input and replay', async t => {
  const { h, session, check, applyLayer } = fixture(t, testPressure);
  const [head] = seedBaseLayer(session);
  const record = layer('full-result', 'a'.repeat(7000) + ' EXACT_END', { work_done: point('Verified the full record.') });
  await applyLayer(record);
  const [conclusion] = focusEvents(session, 'equivalence');
  const input = userMsg('z'.repeat(32000));
  const decision = await check([input]);
  assert.equal(decision.messages[0], input);
  const notices = decision.messages.filter(m => m.source?.kind === FOCUS_SOURCE_KIND && m.source.layer === 'pressure');
  assert.equal(notices.length, 1, 'suggest explicit consolidation rather than silently discarding data');
  assert.deepEqual((await check(decision.messages)).messages, decision.messages, 'no duplicate if one is already incoming');
  assert.deepEqual(session.surface.nodes, [head, conclusion.seq]);
  assertLayer(conclusion, record);
  appendSurface(session, 'user/message', notices[0]);
  const restored = replaySession(session);
  const before = restored.surface.nodes;
  assert.deepEqual((await h.runPreStep({ id: restored.id, session: restored }, [input])).messages, [input]);
  assert.deepEqual(restored.surface.nodes, before);
  assertLayer(focusEvents(restored, 'equivalence')[0], record);
});

test('unfolded input alone over budget leaves even retired layers in place for the native compactor', async t => {
  const { session, check, applyLayer } = fixture(t);
  seedBaseLayer(session);
  await applyLayer(layer('early', 'older text'.repeat(700)));
  await applyLayer(layer('latest', 'Only this one is current.', { supersedes: ['early'] }));
  const before = session.surface.nodes;
  const input = userMsg('x'.repeat(41000));
  const decision = await check([input]);
  assert.equal(decision.kind, 'enter');
  assert.equal(decision.messages[0], input);
  assert.deepEqual(session.surface.nodes, before);
  assert.deepEqual(focusEvents(session, 'archive'), []);
});

test('the public tool uses open name maps and rejects stale global snapshots and malformed entries', t => {
  const { h } = fixture(t);
  assert.deepEqual([...h.registeredTools.keys()], ['focus_equate', 'focus_read']);
  const parameters = h.registeredTools.get(FOCUS_TOOL_NAME).tool.parameters;
  assert.deepEqual(Object.keys(parameters.properties), ['keep', 'remember', 'images', 'prepare']);
  assert.equal(parameters.required, undefined);
  assert.equal(parameters.properties.keep.additionalProperties, true);
  assert.throws(() => validateFocusEquateArgs({ context: 'Checked.', outstanding: [] }), FocusToolArgsError);
  for (const extra of [{ context: '' }, { context: '\n\t' }, { context: 'bad\x00char' }, { key: 'old' }, { next: [] }, { objective: 'obsolete' },
    { outstanding: [null] }, { outstanding: [' '] }, { outstanding: 'ship' }, { supersedes: null }, { supersedes: [12] }, { supersedes: ['missing'] },
    { pending: '' }, { pending: ['invalid'] }, { pending: true }, { id: 'bad--id' },
  ]) assert.throws(() => validateFocusEquateArgs({ threads: [{ id: 'review', context: 'Checked.', ...extra }] }), FocusToolArgsError);
});

test('a new fold preserves verified scope and only the promised delivery through replay and cleanup', async t => {
  const { session, h, applyLayer } = fixture(t, { idleMinutes: 5 });
  seedBaseLayer(session);
  const context = 'Intake and Webscope passed and are unchanged. Only Sweeper changed.';
  await applyLayer({ context, outstanding: ['Publish all three packages.'] });
  await applyLayer({ context: 'Sweeper passed after its edit.' });
  const restored = replaySession(session);
  const agent = { id: restored.id, session: restored };
  await h.runPreStep(agent);
  assert.equal(focusEvents(restored, 'equivalence')[0].data.source.context, context);
  assert.deepEqual(focusEvents(restored, 'outstanding').map(e => e.data.source.entries), [point('Publish all three packages.')]);
  assert.deepEqual(focusEvents(restored, 'objective'), []);
  appendCheckpoint(restored, 'done', { context: 'All three shipped.', supersedes: ['f1', 'f2'], outstanding: [] });
  h.setNow(h.getNow() + 6 * 60000);
  await h.runPreStep(agent);
  assert.deepEqual(focusEvents(restored, 'outstanding'), []);
  assert.deepEqual(focusEvents(restored, 'equivalence').map(e => e.data.source.key), ['f3']);
});

test('duplicate keys and unknown references cannot supersede anything, even after cleanup and replay', async t => {
  const { h, session, applyLayer } = fixture(t, { idleMinutes: 5 });
  seedBaseLayer(session);
  const first = layer('manifest-location', 'First manifest location.');
  const latest = layer('verified-manifest', 'Verified new location.', { supersedes: [first.key] });
  await applyLayer(first);
  await applyLayer(latest);
  h.setNow(h.getNow() + 6 * 60000);
  const originalAgent = { id: session.id, session };
  await h.runPreStep(originalAgent);
  assert.deepEqual(focusEvents(session, 'equivalence').map(e => e.data.source.key), [latest.key]);
  const tool = h.registeredTools.get(FOCUS_TOOL_NAME).tool;
  for (const args of [layer(latest.key, 'Implicit overwrite.'), layer(first.key, 'Reused historical key.'), layer('invented-ref', 'No such layer.', { supersedes: ['absent-layer'] })]) {
    const restored = replaySession(session);
    const agent = { id: restored.id, session: restored };
    appendSurface(restored, 'assistant/message', assistantToolCallMsg(2, 1, [{ id: 'invalid', name: FOCUS_TOOL_NAME, args }]));
    await assert.rejects(() => tool.execute(args, { agent }), FocusToolArgsError);
    // A successful-looking historical receipt still cannot bypass state validation during replay.
    appendSurface(restored, 'tool/result', toolResultMsg(2, 1, 'invalid', 'Recorded'));
    const before = restored.surface.nodes;
    await h.runPreStep(agent);
    assert.deepEqual(restored.surface.nodes, before);
    assertLayer(focusEvents(restored, 'equivalence')[0], latest);
  }
});

test('idle, pressure and host compaction leave unconverted snapshots and legacy records alone', async t => {
  for (const mode of ['idle', 'pressure', 'host-compaction']) {
    await t.test(mode, async t => {
      const { h, session, check } = fixture(t);
      seedBaseLayer(session);
      const legacy = userMsg('Older conclusion.', { kind: FOCUS_SOURCE_KIND, layer: 'conclusion', entries: [{ key: 'old.dotted', text: 'Preserve me.' }] });
      appendSurface(session, 'user/message', legacy);
      for (const version of ['old', 'new']) {
        appendSurface(session, 'user/message', userMsg(version, { kind: 'runtime-context', form: 'snapshot', sections: [{ name: 'cwd', text: version }] }));
        appendSurface(session, 'user/message', userMsg(version, { kind: 'skill-catalog', form: 'catalog', entries: [{ name: version, description: version }] }));
      }
      appendRead(session, 'raw-work', 'Do not discard the raw call or its result.');
      session.append('turn/end', { turn: 1, reason: { kind: 'completed' } });
      if (mode === 'idle') h.setNow(h.getNow() + 61 * 60000);
      if (mode === 'host-compaction') {
        session.append('compaction/start', { compactionId: 'native', turn: 1 });
        session.append('compaction/end', { compactionId: 'native', turn: 1 });
      }
      const before = session.surface.nodes;
      await check(mode === 'pressure' ? [userMsg('z'.repeat(DEFAULT_CONFIG.pressurePercent * 400))] : []);
      assert.deepEqual(session.surface.nodes, before);
      assert.equal(session.surface.replaceGeneration, 0);
    });
  }
});

const hash = key => `sha256:${key.padEnd(64, key.at(-1))}`;
const photo = key => ({ type: 'image', attachment: { attachmentId: hash(key), name: 'same.png', mediaType: 'image/png', width: 32, height: 32, bytes: 123 } });
const withPhotos = (msg, ...keys) => ({ ...msg, content: [...msg.content, ...keys.map(photo)] });

test('chat, tool and incoming images still trigger pressure without issuing labels', async t => {
  const { session, check, h } = fixture(t, { imageLimit: 5 });
  seedBaseLayer(session);
  const chat = withPhotos(userMsg('chat', { kind: 'dsh-lpipe-chat' }), 'a');
  appendSurface(session, 'user/message', chat);
  appendSurface(session, 'assistant/message', assistantToolCallMsg(1, 1, [{ id: 'read', name: 'read_image', args: {} }]));
  const result = toolResultMsg(1, 1, 'read', 'Preview');
  result.message = withPhotos(result.message, 'b', 'a');
  appendSurface(session, 'tool/result', result);
  const incoming = withPhotos(userMsg('compare'), 'c', 'd');
  const decision = await check([incoming]);
  assert.equal(decision.messages.filter(message => message.source?.layer === 'nudge').length, 1);
   const original = decision.messages.find(message => message === incoming);
   const reminder = decision.messages.find(message => message.source?.layer === 'nudge');
  assert.equal(original, incoming);
  assert.equal(reminder.source.reason, 'image');
  assert.equal(reminder.source.level, 'elevated');
  assert.match(reminder.content[0].text, /image-only update/);
  assert.match(reminder.content[0].text, /0 kept, 0 temporary recalls, 0 other linked, 5 unlinked/);
  assert.deepEqual((await check(decision.messages)).messages, decision.messages);
  for (const msg of decision.messages) appendSurface(session, 'user/message', msg);
   const index = (await check()).messages;
   assert.ok(index.every(message => message.source?.layer !== 'nudge'));
   for (const message of index) appendSurface(session, 'user/message', message);
  const restored = replaySession(session);
  assert.deepEqual((await h.runPreStep({ session: restored })).messages, []);
  const { catalog } = collectFocusHistory(restored.snapshotEvents());
  assert.deepEqual(catalog.selection(['BBBBBBBB', 'aaaaaaaa', 'sha256:cccccccc', hash('d')]), ['b','a','c','d'].map(hash));
  assert.throws(() => catalog.resolve('I1'), /Unknown/);
  assert.throws(() => catalog.selection(['aaaaaaaa', hash('a')]), /Duplicate/);
});

test('only historical notices or retained blocks bind old labels, even after restore', async t => {
  const { session, check } = fixture(t);
  seedBaseLayer(session);
  const original = withPhotos(userMsg('draft'), 'a', 'b');
  appendSurface(session, 'user/message', original);
  appendSurface(session, 'user/message', userMsg('<system-reminder>Image IDs in message order: I9 (offloaded) I2</system-reminder>',
    { kind: FOCUS_SOURCE_KIND, layer: 'image-ids', form: 'notice', messageIds: [original.id] }));
  appendCheckpoint(session, 'old', { context: 'retain I2', images: ['I2'] });
  await check();
  const restored = replaySession(session);
  appendSurface(restored, 'user/message', withPhotos(userMsg('<system-reminder>Image IDs in message order: I3</system-reminder>'), 'c'));
  const { catalog, currentImages } = collectFocusHistory(restored.snapshotEvents());
  assert.deepEqual(currentImages, [hash('b')]);
  assert.deepEqual(catalog.selection(['I9', 'I2']), [hash('a'), hash('b')]);
  assert.throws(() => catalog.resolve('I3'), /Unknown/);
  const seed = withPhotos(userMsg('[I77]', { kind: FOCUS_SOURCE_KIND, layer: 'references', images: ['I77'] }), 'c');
  const detached = collectFocusHistory([{ type: 'user/message', data: seed, seq: 0 }]);
  assert.deepEqual(detached.currentImages, [hash('c')]);
  assert.equal(detached.catalog.resolve('I77'), hash('c'));
});

test('text-only task results require owned receipts with matching image metadata', () => {
  const summary = { task_id: 'task', status: 'completed', images: ['aaaaaaaa'] };
  const meta = { ...summary, images: [photo('a').attachment] };
  const call = { type: 'tool/call', seq: 0, data: { name: 'imagen_generate', callId: 'gen', turn: 1, step: 1 } };
  const result = { type: 'tool/result', seq: 1, sourceEventSeqs: [0], data: { ...toolResultMsg(1, 1, 'gen', JSON.stringify(summary)), meta } };
  const notice = { type: 'user/message', seq: 2, data: userMsg(JSON.stringify(summary), {
    kind: 'imagen-task', form: 'notice', task_id: 'task', session_id: 's', images: meta.images }) };
  const lookup = (events, inheritedEventCount = 0) => collectFocusHistory(events, Infinity, { id: 's', inheritedEventCount }).catalog.byId.get(hash('a'));
  assert.deepEqual(lookup([call, result]), meta.images[0]);
  assert.deepEqual(lookup([notice]), meta.images[0]);
  assert.equal(lookup([call, result], 2), undefined);
  assert.equal(lookup([result]), undefined);
  assert.equal(lookup([call, { ...result, sourceEventSeqs: [4] }]), undefined);
  notice.data.source.session_id = 'other';
  assert.equal(lookup([notice]), undefined);
  result.data.message.content[0].text = JSON.stringify({ ...summary, images: ['bbbbbbbb'] });
  assert.equal(lookup([call, result]), undefined);
});

test('a later collision cannot change a saved selection and a new ambiguous call reports alternatives', async t => {
  const { session, h, agent } = fixture(t);
  seedBaseLayer(session);
  appendSurface(session, 'user/message', withPhotos(userMsg('initial'), 'deadbeefa'));
  appendCheckpoint(session, 'first', { context: 'original', images: ['deadbeef'] });
  appendSurface(session, 'user/message', withPhotos(userMsg('later'), 'deadbeefb'));
  assert.deepEqual(collectFocusHistory(session.snapshotEvents()).currentImages, [hash('deadbeefa')]);
  const tool = h.registeredTools.get(FOCUS_TOOL_NAME).tool;
  await assert.rejects(tool.execute({ keep: { art: 'ambiguous' }, images: ['deadbeef'] }, { agent }), /deadbeefa, deadbeefb/);
  assert.deepEqual(collectFocusHistory(session.snapshotEvents()).currentImages, [hash('deadbeefa')]);
});

test('without a verified host rebuild, pre-step only folds the runs between prompt updates', async t => {
  const { session, check } = fixture(t);
  session.append('turn/start', { turn: 1 });
  session.append('step/start', { turn: 1, step: 1 });
  const [head] = seedBaseLayer(session);
  const updates = ['team', 'removed', 'enabled'].map((name, i) => {
    if (i !== 1) appendSurface(session, 'user/message', userMsg(`before ${name}`));
    const update = sysMsg(name);
    update.message.source.sections = [{ name, state: 'active', order: 1, contentIndex: 0 }];
    return appendSurface(session, 'system/message', update);
  });
  const args = { keep: { check: 'One account.' } };
  appendSurface(session, 'assistant/message', assistantToolCallMsg(1, 1, [{ id: 'fold', name: FOCUS_TOOL_NAME, args }]));
  appendSurface(session, 'tool/result', toolResultMsg(1, 1, 'fold', 'Recorded'));
  const end = session.append('step/end', { turn: 1, step: 1 });
  await check();
  const written = session.snapshotEvents().slice(end.seq + 1);
  assert.deepEqual(written.map(e => e.type), ['user/message', 'user/message', 'user/message']);
  assert.ok(written.every(e => !updates.some(u => e.sourceEventSeqs.includes(u.seq))));
  const next = session.seq;
  await check();
  assert.equal(session.seq, next);
  for (const s of [session, replaySession(session)]) {
    const nodes = s.surface.nodes.map(n => s.eventAt(n));
    assert.deepEqual(nodes.map(e => e.data.source?.layer ?? e.seq),
      [head, 'covered', updates[0].seq, updates[1].seq, 'covered', updates[2].seq, 'memory']);
    assert.deepEqual(nodes.filter(e => e.type === 'system/message').slice(1), updates);
    assert.ok(focusEvents(s, 'covered').every(e => e.data.source.key === nodes.at(-1).data.source.key));
  }
});

test('preflight charges a marker only for nonempty runs and rejects no-savings folds', t => {
  const { session } = fixture(t);
  appendSurface(session, 'user/message', userMsg('raw'));
  for (const name of ['one', 'two']) {
    const update = sysMsg(name);
    update.message.source.sections = [{ name, state: 'active', order: 1, contentIndex: 0 }];
    appendSurface(session, 'system/message', update);
  }
  const args = { keep: { check: 'One account.' } };
  appendSurface(session, 'assistant/message', assistantToolCallMsg(1, 1, [{ id: 'fold', name: FOCUS_TOOL_NAME, args }]));
  const history = collectFocusHistory(session.snapshotEvents());
  const layer = validateFocusEquateArgs(args, history);
  const run = raw => preflightFold(session, layer, history, {
    tokenMeter: { estimateMessage: msg => msg.source.kind === 'user' ? raw : 1 },
  });
  assert.throws(() => run(2), /would not shrink/);
  assert.doesNotThrow(() => run(3));
});

test('preflight counts the route price of selected images and drops only optional history near the limit', t => {
  const { session } = fixture(t);
  session.requestHeader = () => ({ config: { provider: 'route', model: 'visual' } });
  const image = appendSurface(session, 'user/message', withPhotos(userMsg('A condition.'), 'a'));
  const args = { keep: { test: 'Confirmed.' }, images: [hash('a')] };
  const call = appendSurface(session, 'assistant/message', assistantToolCallMsg(1, 1, [{ id: 'fold', name: FOCUS_TOOL_NAME, args }]));
  const h = collectFocusHistory(session.snapshotEvents());
  const batch = validateFocusEquateArgs(args, h);
  const run = (price, retained) => preflightFold(session, batch, h, {
    tokenMeter: { estimateMessage: charsOfMessage, measure: () => ({ totalTokens: retained + 4100,
      nodes: [{ seq: image.seq, tokens: 4000 }, { seq: call.seq, tokens: 100 }] }) },
    llm: { imageRequestPricing: () => ({ priceImages: () => [{ visualTokens: price, text: 'handle' }] }) },
  });
  assert.throws(() => run(4000, 0), /would not shrink/);
  assert.throws(() => run(1500, 39000), /exceeds/);
  assert.deepEqual(run(1500, 0), [image.seq]);
  assert.equal(run(1500, 38400), undefined, 'the fold itself still succeeds');
});

test('a real tool receipt retains only selected blocks across replay, protected prompt updates, cleanup and clear', async t => {
  const { session, h } = fixture(t, { idleMinutes: 5 });
  seedBaseLayer(session);
  appendSurface(session, 'user/message', withPhotos(userMsg('draft '.repeat(200)), 'a', 'b', 'c'));
  const update = sysMsg('Keep this instruction');
  update.message.source.sections = [{ name: 'tool:changed', state: 'active', order: 1, contentIndex: 0 }];
  const anchor = appendSurface(session, 'system/message', update);
  const tool = h.registeredTools.get(FOCUS_TOOL_NAME).tool;
  const fold = async (s, args) => {
    appendRead(s, `read-${s.seq}`, 'history '.repeat(500));
    const step = s.seq, id = `fold-${step}`;
    appendSurface(s, 'assistant/message', assistantToolCallMsg(1, step, [{ id, name: FOCUS_TOOL_NAME, args }]));
    const receipt = await tool.execute(args, { agent: { session: s } });
    const result = toolResultMsg(1, step, id, receipt.summary);
    result.meta = tool.output.presentationMeta(args, receipt);
    if (args.images) assert.ok(result.meta.imageIds.every(value => /^sha256:[a-f0-9]{64}$/.test(value)));
    appendSurface(s, 'tool/result', result);
    await h.runPreStep({ session: s });
    const updates = s.surface.nodes.map(n => s.eventAt(n)).filter(e => e.type === 'system/message' && e.data.message.source.sections?.length);
    assert.equal(updates.length, 1);
    assert.deepEqual(updates[0], anchor);
    assert.equal(focusEvents(s, 'memory').at(-1).data.source.key, receipt.key);
    return s.surface.nodes.flatMap(n => {
      const ev = s.eventAt(n);
      return (ev.data.content ?? ev.data.message.content).filter(b => b.type === 'image').map(b => b.attachment.attachmentId);
    });
  };
  assert.deepEqual(await fold(session, { keep: { art: 'two images', delivery: 'deliver' }, images: ['cccccccc', hash('a')] }), [hash('c'), hash('a')]);
  assert.deepEqual(focusEvents(session, 'references')[0].data.content.map(b => b.type), ['image', 'image', 'text']);
  assert.match(focusEvents(session, 'references')[0].data.content.at(-1).text, /Recent conversation[\s\S]+draft/);
  const restored = replaySession(session);
  assert.deepEqual(await fold(restored, { keep: { art: 'retain' } }), [hash('c'), hash('a')]);
  assert.equal(collectFocusHistory(restored.log).current.get('delivery').text, 'deliver');
  assert.deepEqual(await fold(restored, { keep: { art: 'change' }, images: ['bbbbbbbb'] }), [hash('b')]);
  h.setNow(h.getNow() + 6 * 60000);
  await h.runPreStep({ session: restored });
  assert.equal(collectFocusHistory(restored.log).current.get('art').text, 'change');
  assert.deepEqual(focusEvents(restored, 'references').map(e => e.data.source.images), [[hash('b')]]);
  restored.setClock(h.getNow());
  assert.deepEqual(await fold(restored, { keep: { art: 'clear' }, images: [] }), []);
  assert.equal(collectFocusHistory(restored.log).current.get('delivery').text, 'deliver');
  assert.deepEqual(await fold(replaySession(restored), { keep: { art: 'still empty' } }), []);
});

test('bad IDs, missing files, excessive cost and replayed invalid references never authorize a replacement', async t => {
  const { h, session, agent, check } = fixture(t);
  seedBaseLayer(session);
  appendSurface(session, 'user/message', withPhotos(userMsg('small'), '0'));
  const tool = h.registeredTools.get(FOCUS_TOOL_NAME).tool;
  const keep = { art: 'image validation' };
  await assert.rejects(tool.execute({ keep, images: ['00000000'] }, { agent }), /unavailable/);
  await assert.rejects(tool.execute({ keep, images: ['0000000'] }, { agent }), /array of image IDs/);
  for (const images of [null, 'I1', ['I0'], ['I1', 'I1'], ['I99'], ['I1'], ['a.png'], [5]]) {
    await assert.rejects(tool.execute({ keep, images }, { agent }), FocusToolArgsError);
  }
  appendCheckpoint(session, 'bad', { context: 'invalid', images: ['eeeeeeee'] });
  appendSurface(session, 'user/message', withPhotos(userMsg('later'), 'e'));
  await check();
  assert.deepEqual(focusEvents(session, 'equivalence'), []);
  const args = { keep: { art: 'larger'.repeat(500) } };
  appendSurface(session, 'assistant/message', assistantToolCallMsg(1, 3, [{ id: 'long', name: FOCUS_TOOL_NAME, args }]));
  await assert.rejects(tool.execute(args, { agent }), /would not shrink/);
  assert.deepEqual(focusEvents(session, 'equivalence'), []);
});

function working(t) {
  const f = fixture(t);
  const { session, agent, h, check } = f;
  const tool = h.registeredTools.get(FOCUS_TOOL_NAME).tool;
  const post = text => appendSurface(session, 'user/message', userMsg(text));
  const reply = text => appendSurface(session, 'assistant/message', assistantTextMsg(1, session.seq, text));
  const write = async (args, { commit = true, noise = true } = {}) => {
    const step = session.seq, id = `fold-${step}`;
    if (noise && !args.prepare && (args.keep || args.remember)) appendRead(session, `log-${step}`, 'completed log. '.repeat(500));
    appendSurface(session, 'assistant/message', assistantToolCallMsg(1, step, [{ id, name: FOCUS_TOOL_NAME, args }]));
    session.append('tool/call', { turn: 1, step, name: FOCUS_TOOL_NAME, callId: id, arguments: JSON.stringify(args) });
    const out = await tool.execute(args, { agent });
    const result = toolResultMsg(1, step, id, out.summary);
    result.meta = tool.output.presentationMeta(args, out);
    appendSurface(session, 'tool/result', result);
    if (commit) await check();
    return out;
  };
  const view = () => session.surface.nodes.map(n => session.eventAt(n)).filter(e => e.type === 'user/message').map(textOf).join('\n');
  const read = args => h.registeredTools.get('focus_read').tool.execute(args, { agent });
  return { ...f, post, reply, write, view, read };
}

function withPromptHistory(t) {
  const f = working(t);
  const { session, h } = f;
  const prompt = (text, name = 'scope') => {
    const event = sysMsg(text);
    event.message.source.sections = [{ name, state: 'active', order: 1, contentIndex: 0 }];
    return appendSurface(session, 'system/message', event);
  };
  session.append('turn/start', { turn: 1 });
  const head = prompt('Original rules.');
  const header = { config: { provider: 'deepseek', model: 'chat' }, tools: [
    { name: 'read', description: 'Read.', parameters: { type: 'object' } },
  ] };
  const declared = session.append('request/header', { header, reason: 'initial' });
  session.requestHeader = () => header;
  session.toolHistory = () => ({ tools: header.tools, updates: [] });
  h.services.systemPrompt = { assemble() { assert.fail('the loop owns assembly'); } };
  const registry = () => appendSurface(session, 'developer/message', {
    turn: 1, step: 2, headerSeq: declared.seq, message: { id: randomUUID(), role: 'developer',
      source: { kind: 'tool-registry' }, content: [{ type: 'tool-addition', toolName: 'read' }] },
  });
  return { ...f, head, prompt, registry, header };
}

test('a tool-only change folds into the next layer without a system rebuild or any prefix rewrite', async t => {
  const { session, head, write, post, registry, view } = withPromptHistory(t);
  await write({ keep: { one: 'Original.' } });
  const [first] = focusEvents(session, 'memory');
  post('Some earlier work.');
  const change = registry();
  post('Some later work.');
  await write({ keep: { two: 'Updated.' } });
  const [, second] = focusEvents(session, 'memory');
  assert.deepEqual(session.surface.nodes.slice(0, 3), [head.seq, first.seq, second.seq]);
  assert.ok(second.sourceEventSeqs.includes(change.seq));
  assert.doesNotMatch(view(), /<folded/);
  assert.ok(!session.log.some(e => e.type.startsWith('compaction/')));
});

test('retiring and restoring identical rules closes the gap without a full prompt reset', async t => {
  const { session, head, post, prompt, write } = withPromptHistory(t);
  await write({ keep: { before: 'A.' } });
  const withdrawal = sysMsg('The previous scope no longer applies.');
  withdrawal.message.source.sections = [{ name: 'scope', state: 'retired', noticeIndex: [0] }];
  appendSurface(session, 'system/message', withdrawal);
  post('In between.');
  prompt('Original rules.');
  await write({ keep: { after: 'B.' } });
  const [a, b] = focusEvents(session, 'memory');
  assert.deepEqual(session.surface.nodes.slice(0, 3), [head.seq, a.seq, b.seq]);
  assert.equal(session.log.filter(e => e.type === 'compaction/summary').length, 0);
  assert.equal(session.log.filter(e => e.type === 'compaction/prune').length, 2);
});

test('a whole-prompt reset with no active sections still needs the host to replace the head', async t => {
  const { session, head, write } = withPromptHistory(t);
  await write({ keep: { before: 'A.' } });
  const update = sysMsg('Earlier sections retired.');
  update.message.source = { kind: 'system-prompt', sections: [], reset: true };
  appendSurface(session, 'system/message', update);
  await write({ keep: { after: 'B.' } });
  const [a, b] = focusEvents(session, 'memory');
  assert.deepEqual(session.surface.nodes, [head.seq, a.seq, b.seq]);
  assert.equal(session.log.filter(e => e.type === 'compaction/summary').length, 1);
  assert.equal(session.log.findLast(e => e.type === 'compaction/summary').data.shadowedSeqs.at(-1),
    session.log.findLast(e => e.type === 'tool/result').seq, 'a fold without a tail includes both sides of the tool pair');
});

test('one balanced local compaction covers prompt changes and preserves images, sources, prices and a recent tail', async t => {
  const { session, head, h, write, post, prompt, registry, read, view, check } = withPromptHistory(t);
  await write({ keep: { one: 'The first decision.' } });
  const [first] = focusEvents(session, 'memory');
  const quote = post('Second decision, use this exact sentence.');
  const change = prompt('Changed rules.');
  const tool = registry();
  prompt('Another change.');
  appendSurface(session, 'user/message', withPhotos(userMsg('Please keep this picture.'), 'a'));
  await write({ prepare: true, keep: { text: [quote.seq] } });
  await write({ keep: { two: 'Use the picture.' }, images: ['aaaaaaaa'] }, { commit: false });
  const before = session.seq, prices = h.services.tokenMeter.measure(session).nodes;
  await check();
  const writes = session.log.slice(before);
  assert.deepEqual(writes.map(e => e.type), ['compaction/start', 'compaction/summary', 'user/message',
    'compaction/end', 'user/message', 'compaction/prune', 'user/message']);
  const [start, summary, checkpoint, end, body, prune, tail] = writes;
  assert.equal(start.data.turn, 1);
  assert.deepEqual(start.data, end.data);
  assert.deepEqual(checkpoint.data.source, { kind: 'compact-checkpoint', compactionId: start.data.compactionId });
  assert.equal(summary.data.compactionId, start.data.compactionId);
  assert.equal(summary.data.llmStreamCall, undefined);
  assert.equal(summary.data.usage, undefined);
  assert.deepEqual(body.data.content, summary.data.summary);
  assert.deepEqual(checkpoint.data.content, body.data.content);
  assert.notEqual(body.data.id, checkpoint.data.id);
  assert.deepEqual(body.sourceEventSeqs, [checkpoint.seq, ...summary.data.shadowedSeqs]);
  assert.ok(summary.data.shadowedSeqs.includes(change.seq) && summary.data.shadowedSeqs.includes(tool.seq));
  assert.deepEqual(checkpoint.sourceEventSeqs, [start.seq, summary.seq, ...summary.data.shadowedSeqs]);
  assert.deepEqual(prune.data.shadowedSeqs.map(n => session.eventAt(n).type), ['assistant/message', 'tool/result']);
  for (const event of [summary, prune]) {
    const ns = event.data.shadowedSeqs;
    assert.deepEqual(event.data.shadowedRange, { start: ns[0], end: ns.at(-1) });
    assert.equal(event.data.shadowedTokenCount, prices.reduce((sum, n) => sum + (ns.includes(n.seq) ? n.heuristicTokens : 0), 0));
  }
  assert.deepEqual(session.surface.nodes, [head.seq, first.seq, body.seq, tail.seq]);
  assert.equal(tail.data.content.filter(b => b.type === 'image').length, 1);
  assert.match(view(), /The first decision[\s\S]+Second decision[\s\S]+Please keep this picture/);
  assert.doesNotMatch(view(), /<folded|Changed rules|Another change/);
  assert.match((await read({})).text, /Earlier exchanges[\s\S]+Second decision/);
  const history = collectFocusHistory(replaySession(session).log);
  assert.equal(history.prepared.size, 0);
  assert.deepEqual(history.current.get('text').seq, [quote.seq]);
  assert.deepEqual(history.currentImages, [hash('a')]);
  const after = session.seq;
  await check();
  assert.equal(session.seq, after);
  await write({ remember: { text: true } });
  assert.deepEqual(session.surface.nodes.slice(0, 3), [head.seq, first.seq, body.seq]);
  assert.equal(session.log.filter(e => e.type === 'compaction/summary').length, 1);
});

test('legacy split layers close once at a real fold without reapplying old versions', async t => {
  const { session, head, h, post, prompt, registry, write, check, view, read } = withPromptHistory(t);
  const live = h.services.systemPrompt;
  delete h.services.systemPrompt;
  await write({ keep: { name: 'First.' } });
  const [first] = focusEvents(session, 'memory');
  post('Before a rule change.');
  prompt('Revised.');
  post('Before another change.');
  prompt('Final.');
  registry();
  await write({ keep: { name: 'Second.', retired: 'A prior fact.' } });
  const [, original] = focusEvents(session, 'memory');
  assert.equal(focusEvents(session, 'covered').length, 2);
  await write({ keep: { name: 'Corrected.', retired: null } });
  const oldNodes = session.surface.nodes;
  h.services.systemPrompt = live;
  await check();
  await write({ prepare: true, keep: { name: 'Latest.' } });
  assert.deepEqual(session.surface.nodes.slice(0, oldNodes.length), oldNodes, 'registration is not a migration');
  await write({ keep: { other: 'Done.' } });
  const [a, b, c, d] = focusEvents(session, 'memory');
  assert.deepEqual(session.surface.nodes.slice(0, 5), [head.seq, a.seq, b.seq, c.seq, d.seq]);
  assert.equal(a, first);
  assert.notEqual(b.seq, original.seq);
  assert.deepEqual(b.data.content, original.data.content);
  assert.deepEqual(b.data.source, original.data.source);
  assert.ok(b.sourceEventSeqs.includes(original.seq));
  assert.doesNotMatch(view(), /<folded/);
  const history = collectFocusHistory(replaySession(session).log);
  assert.equal(history.current.get('name').text, 'Latest.');
  assert.equal(history.displayed.get('name').text, 'Latest.');
  assert.equal(history.displayed.get('retired').mode, 'retired');
  assert.equal(history.current.has('retired'), false);
  assert.equal(history.prepared.size, 0);
  assert.equal(history.nextBatch, 6);
  assert.equal(history.visibleLayers.get(b.seq), history.visibleLayers.get(original.seq));
  assert.equal((await read({})).text.split('Before a rule change.').length, 2);
  await write({ keep: { other: 'Verified.' } });
  assert.equal(session.log.filter(e => e.type === 'compaction/start').length, 1);
  assert.deepEqual(session.surface.nodes.slice(0, 5), [head.seq, a.seq, b.seq, c.seq, d.seq]);
});

test('an unpriced rebuild and a deferred tool preserve the authoritative original events', async t => {
  const { session, h, post, prompt, registry, write, header } = withPromptHistory(t);
  header.tools[0].deferLoading = true;
  post('Before.');
  const update = prompt('Important rule.');
  const tool = registry();
  h.services.tokenMeter.measure = () => ({ totalTokens: 500 });
  await write({ keep: { safe: 'Single entry.' } });
  assert.ok(session.surface.nodes.includes(update.seq) && session.surface.nodes.includes(tool.seq));
  assert.ok(!session.log.some(e => e.type.startsWith('compaction/')));
});

test('a mixed developer notice at the end of a span cannot be mistaken for a registry delta', async t => {
  const { session, post, prompt, write } = withPromptHistory(t);
  post('A promise to keep.');
  const rule = prompt('New rules.');
  appendRead(session, 'test', 'an earlier exchange '.repeat(400));
  const notice = appendSurface(session, 'developer/message', { turn: 1, step: 2, message: {
    id: randomUUID(), role: 'developer', source: { kind: 'tool-registry' },
    content: [{ type: 'tool-removal', toolName: 'test' }, { type: 'text', text: 'Still applicable.' }],
  } });
  await write({ keep: { promise: 'Kept.' } }, { noise: false });
  assert.ok(session.surface.nodes.includes(rule.seq) && session.surface.nodes.includes(notice.seq));
  assert.equal(focusEvents(session, 'memory').length, 1);
  assert.ok(!session.log.some(e => e.type === 'compaction/summary'));
});

test('recent insurance covers the last two exchanges plus a pending user, without duplicating pinned evidence', async t => {
  const { session, post, reply, write, view, read } = working(t);
  seedBaseLayer(session);
  post('Earlier statement.'); reply('Earlier response.');
  const a = post('First.'); const b = reply('My proposal.');
  const c = post('Yes.'); const d = reply('Agreed.');
  const e = post('One more condition.');
  const out = await write({ keep: { promise: 'Do not proceed.', quote: [b.seq] }, remember: { approval: [[a.seq, d.seq]] } });
  assert.deepEqual(out.recentSeqs, [a.seq, c.seq, d.seq, e.seq]);
  assert.match(view(), /Earlier exchanges[\s\S]+Earlier statement[\s\S]+Earlier response[\s\S]+Recent conversation/);
  assert.equal(view().split('My proposal.').length, 2);
  await write({ remember: { quote: true } });
  assert.doesNotMatch(view(), /One more condition|Earlier statement|Earlier response/);
  assert.match((await read({})).text, /Earlier exchanges[\s\S]+Earlier statement/);
  const h = collectFocusHistory(session.log);
  assert.equal(h.current.get('promise').text, 'Do not proceed.');
  assert.equal(h.current.get('quote').mode, 'remember');
  assert.deepEqual(h.current.get('quote').seq, [b.seq]);
  assert.equal(h.current.get('approval').seq.length, 4);
});

test('idle reorganization respects learned time, merges same-name corrections and leaves a stable ordered prefix', async t => {
  const { session, h, post, write, read, view } = working(t);
  seedBaseLayer(session);
  const q = post('Shared exact text.');
  await write({ keep: { rule: 'No publishing.', state: 'Old version. '.repeat(70), words: [q.seq] } });
  const first = focusEvents(session, 'memory')[0];
  await write({ keep: { more: [q.seq], state: 'Withdrawn.' }, remember: { 'Archive entry': 'Cold detail.' } });
  const before = session.surface.nodes;
  assert.deepEqual(focusEvents(session, 'memory')[0], first);
  const collect = gap => compactEquivalencesIfNeeded(session, DEFAULT_CONFIG, {
    now: h.getNow() + gap * 60_000, cache: { minutes: () => 120 }, tokenMeter: { estimateMessage: charsOfMessage, measure: () => ({ totalTokens: 2000 }) }, budget: 10_000,
  });
  assert.equal(collect(119), null);
  assert.deepEqual(session.surface.nodes, before);
  const result = collect(120);
  assert.equal(result.reason, 'idle');
  assert.ok(result.net >= 128);
  assert.equal(focusEvents(session, 'memory-view').length, 1);
  assert.match(view(), /Archive entry[\s\S]+No publishing[\s\S]+Withdrawn[\s\S]+Shared exact/);
  assert.equal(view().split('Shared exact').length, 2);
  assert.doesNotMatch(view(), /Cold detail|Old version/);
  assert.match((await read({ memory: 'Archive entry' })).text, /Cold detail/);
  const after = session.surface.nodes;
  assert.equal(collect(180), null);
  assert.deepEqual(session.surface.nodes, after);
  assert.equal(inspectLayers(replaySession(session)).lastLayerIdx, 1);
  await write({ keep: { state: null }, remember: { more: true } });
  assert.ok(!collectFocusHistory(session.log).current.has('state'));
  assert.match((await read({ memory: 'state' })).text, /historical, retired[\s\S]+Withdrawn/);
  assert.deepEqual(session.surface.nodes.slice(0, 2), after.slice(0, 2));
});

test('under pressure keep accounts survive even when older than all original quotes and directory entries', async t => {
  const { session, post, write, view, read } = working(t);
  seedBaseLayer(session);
  const q = post('Long story: ' + 'S'.repeat(2300));
  const directory = Object.fromEntries(Array.from({ length: 90 }, (_, i) => [`mem-${i}-long-enough`, `Hidden detail ${i}.`]));
  await write({ keep: { old: 'Do this without a reminder.', story: [q.seq] }, remember: directory });
  const size = view().length + 20;
  const options = { budget: 2100, tokenMeter: { estimateMessage: charsOfMessage, measure: () => ({ totalTokens: size }) } };
  const stats = compactEquivalencesIfNeeded(session, DEFAULT_CONFIG, options);
  assert.ok(stats.shortened.length && stats.archived.length);
  assert.ok(view().length < 850);
  assert.match(view(), /Do this without a reminder/);
  assert.doesNotMatch(view(), /Long story|Hidden detail/);
  assert.match((await read({ memory: ['story', 'mem-0-long-enough'] })).text, /Hidden detail 0[\s\S]+Long story/);
  const after = session.surface.nodes;
  assert.equal(compactEquivalencesIfNeeded(session, DEFAULT_CONFIG, { ...options, budget: 100 }), null);
  assert.deepEqual(session.surface.nodes, after, 'no safe gain, let DSH compact');
});

test('native recovery preserves necessary current accounts once, without duplicating or losing raw retained turns', async t => {
  const { session, post, write, check, read, view } = working(t);
  seedBaseLayer(session);
  const q = post('A very specific original.');
  await write({ keep: { rule: 'Wait for sign-off.', story: [q.seq], cancelled: 'Old decision.' }, remember: { detail: 'Cold account.' } });
  await write({ keep: { cancelled: null, schedule: 'Thursday only.' } });
  const nodes = session.surface.nodes.slice(1);
  const checkpoint = session.append('user/message', userMsg('Native summary', { kind: 'compact-checkpoint' }), {
    surfaceOp: { op: 'replace', startSeq: nodes[0], endSeq: nodes.at(-1) }, sourceEventSeqs: nodes });
  const tail = post('After compression.');
  const recovery = (await check()).messages.find(msg => msg.source.layer === 'recovery');
  assert.match(recovery.content[0].text, /story[\s\S]+detail[\s\S]+Wait for sign-off[\s\S]+Thursday/);
  assert.doesNotMatch(recovery.content[0].text, /very specific original|Old decision|Cold account/);
  appendSurface(session, 'user/message', recovery);
  assert.equal((await check()).messages.some(m => m.source.layer === 'recovery'), false);
  assert.equal(inspectLayers(session).lastLayerIdx, 1);
  await write({ keep: { next: 'Keep going.' } });
  assert.ok(session.surface.nodes.includes(checkpoint.seq) && !session.surface.nodes.includes(tail.seq));
  assert.match(view(), /Native summary[\s\S]+Wait for sign-off[\s\S]+Keep going/);
  assert.doesNotMatch(view(), /very specific original|Old decision|Cold account/);
  assert.match((await read({ memory: 'story' })).text, /very specific original/);
});

test('old pending items migrate once, can be released by name and never reactivate after a cleanup', async t => {
  const { session, applyLayer, write, view, h, check } = working(t);
  seedBaseLayer(session);
  await applyLayer({ threads: [{ id: 'review', context: 'Older lesson. '.repeat(40), pending: 'Ask before signing.' }] });
  await write({ keep: { unrelated: 'Other topic.' } });
  assert.equal(view().split('Ask before signing.').length, 2);
  await write({ keep: { 'pending:review': null, 'review:1': 'Revised lesson.' } });
  h.setNow(h.getNow() + 61 * 60_000);
  await check();
  assert.match(view(), /Other topic[\s\S]+Revised lesson/);
  assert.doesNotMatch(view(), /Older lesson|Ask before signing/);
  assert.equal(collectFocusHistory(session.log).current.has('pending:review'), false);
  const detached = collectFocusHistory(session.log.filter(e => e.type === 'user/message'));
  assert.equal(detached.current.get('review:1').text, 'Revised lesson.');
  assert.equal(detached.current.has('pending:review'), false);
});

test('image-only updates never move the validated cut, even after a deferred mixed fold and replay', async t => {
  const { session, write, view, check } = working(t);
  seedBaseLayer(session);
  const raw = appendSurface(session, 'user/message', withPhotos(userMsg('Keep this text.'), 'a', 'b'));
  const ids = () => session.surface.nodes.flatMap(n => session.deriveEventMessage(session.eventAt(n)).content)
    .filter(b => b.type === 'image' && !b.offloaded).map(b => b.attachment.attachmentId);
  await write({ images: ['bbbbbbbb'] });
  assert.deepEqual(ids(), [hash('b')]);
  assert.equal(inspectLayers(session).lastLayerIdx, -1);
  assert.ok(session.surface.nodes.includes(raw.seq));
  await write({ images: [] });
  assert.deepEqual(ids(), []);
  await write({ images: ['aaaaaaaa'] });
  assert.match(view(), /Keep this text/);
  await write({ keep: { notes: 'Reviewed both.' } }, { commit: false });
  await write({ images: ['aaaaaaaa', 'bbbbbbbb'] }, { commit: false });
  await check();
  assert.deepEqual(ids(), [hash('a'), hash('b')]);
  const boundary = inspectLayers(session).lastLayerIdx;
  assert.equal(boundary, 1);
  await write({ images: ['bbbbbbbb'] });
  assert.equal(inspectLayers(replaySession(session)).lastLayerIdx, boundary);
  assert.deepEqual(ids(), [hash('b')]);
  assert.match(view(), /Reviewed both/);
  assert.deepEqual(collectFocusHistory(session.log).currentImages, [hash('b')]);
});

test('a registration takes effect on commit, applies once after a restart, and leaves the original prefix untouched', async t => {
  const { session, write, post, read, view, check } = working(t);
  seedBaseLayer(session);
  const first = post('The first decision.');
  const original = session.surface.nodes;
  const record = await write({ prepare: true, keep: { A: 'Old decision.', B: [first.seq], C: 'Drop this.' } });
  assert.ok(record.summary.length < 40 && !record.summary.includes('decision'));
  assert.deepEqual(session.surface.nodes.slice(0, original.length), original);
  assert.equal(session.surface.replaceGeneration, 0);
  assert.equal(inspectLayers(session).lastLayerIdx, -1);
  assert.doesNotMatch(view(), /Old decision/);
  assert.match((await read({ memory: 'A' })).text, /Old decision/);
  await write({ prepare: true, keep: { A: 'Corrected decision.', C: null }, remember: { B: true } });
  assert.equal(collectFocusHistory(replaySession(session).log).prepared.size, 3);
  appendRead(session, 'output', 'summary '.repeat(900));
  await write({}, { commit: false });
  assert.equal(collectFocusHistory(session.log).prepared.size, 3, 'receipt alone cannot consume registrations');
  await check();
  const h = collectFocusHistory(replaySession(session).log);
  assert.equal(h.prepared.size, 0);
  assert.equal(h.memories.length, 6, 'applying a registration is not a new version');
  assert.equal(h.current.get('B').mode, 'remember');
  assert.equal(h.current.has('C'), false);
  assert.match(view(), /Corrected decision[\s\S]+Removed: "C"/);
  assert.doesNotMatch(view(), /Old decision|Drop this/);
  await assert.rejects(write({}), /unapplied/);
});

test('an explicit fold wins over same-name registrations; empty folds reject no work or negative savings', async t => {
  const { session, post, write, view } = working(t);
  seedBaseLayer(session);
  post('A registration early in the task.');
  await write({ prepare: true, keep: { A: 'Act without prompting.', B: 'earlier answer' } });
  await write({ keep: { B: 'later answer', C: 'new result' } });
  assert.match(view(), /Act without prompting[\s\S]+later answer[\s\S]+new result/);
  assert.doesNotMatch(view(), /earlier answer/);
  await write({ prepare: true, remember: { A: true } });
  await assert.rejects(write({}), /No new work/);
  const other = working(t);
  seedBaseLayer(other.session);
  const long = other.post('long '.repeat(300));
  await other.write({ prepare: true, keep: { repeated: [long.seq], additional: 'extra '.repeat(900) } });
  await assert.rejects(other.write({}), /would not shrink/);
  assert.equal(collectFocusHistory(other.session.log).prepared.size, 2);
});

test('comfort review survives replay and registrations, escalates once and resets on a verified fold', async t => {
  const { session, post, write, check, h } = working(t);
  seedBaseLayer(session);
  session.requestContext = () => ({ contextWindow: 1_000_000 });
  post('Early promise.');
  await write({ prepare: true, keep: { agreement: 'Do not show the body.' } });
  appendRead(session, 'early-log', 'x'.repeat(256_000));
  const first = (await check()).messages;
  const reminder = first.find(m => m.source.layer === 'nudge');
  assert.equal(reminder.source.level, 'comfort');
  assert.match(reminder.content[0].text, /Registered for the next fold: "agreement" \(keep\)[\s\S]+Early promise/);
  assert.doesNotMatch(reminder.content[0].text, /Do not show the body|xxxxxxxxxx/);
  for (const msg of first) appendSurface(session, 'user/message', msg);
  await write({ prepare: true, remember: { report: 'Work complete.' } });
  const restored = replaySession(session);
  restored.requestContext = session.requestContext;
  assert.ok(!(await h.runPreStep({ session: restored })).messages.some(m => m.source.layer === 'nudge'));
  appendRead(session, 'more-log', 'y'.repeat(375_000));
  const next = (await check()).messages.find(m => m.source.layer === 'nudge');
  assert.equal(next.source.level, 'elevated');
  assert.match(next.content[0].text, /Fold with `focus_equate` soon\.[\s\S]+"report" \(remember\)/);
  appendSurface(session, 'user/message', next);
  assert.ok(!(await check()).messages.some(m => m.source.layer === 'nudge'));
  await write({});
  assert.ok(inspectLayers(session).lastLayerIdx >= 0);
  appendRead(session, 'new-log', 'z'.repeat(256_000));
  assert.equal((await check()).messages.find(m => m.source.layer === 'nudge').source.level, 'comfort');
});

test('pressure review includes early history and registrations, not their bodies; native recovery is bounded', async t => {
  const { session, post, write, check } = working(t);
  seedBaseLayer(session);
  post('Early change of pace.');
  await write({ prepare: true, keep: { pace: 'Accelerate unprompted.' } });
  appendRead(session, 'later', 'x'.repeat(29000));
  const reminder = (await check()).messages.find(m => m.source.layer === 'nudge');
  assert.match(reminder.content[0].text, /Registered for the next fold: "pace" \(keep\)[\s\S]+Early change of pace/);
  assert.doesNotMatch(reminder.content[0].text, /Accelerate unprompted|xxxxxxxxxx/);
  const nodes = session.surface.nodes.slice(1);
  session.append('user/message', userMsg('Native summary', { kind: 'compact-checkpoint' }), {
    surfaceOp: { op: 'replace', startSeq: nodes[0], endSeq: nodes.at(-1) }, sourceEventSeqs: nodes });
  const recovery = (await check()).messages.find(m => m.source.layer === 'recovery');
  assert.match(recovery.content[0].text, /Accelerate unprompted/);
  appendSurface(session, 'user/message', recovery);
  assert.equal((await check()).messages.some(m => m.source.layer === 'recovery'), false);
  assert.equal(collectFocusHistory(session.log).prepared.size, 1);
});

test('image updates apply only named purposes; registered pictures, shared IDs and the old text survive', async t => {
  const { session, post, write, read, view, h } = working(t);
  seedBaseLayer(session);
  const ids = () => session.surface.nodes.flatMap(n => session.deriveEventMessage(session.eventAt(n)).content)
    .filter(b => b.type === 'image' && !b.offloaded).map(b => b.attachment.attachmentId);
  await write({ keep: { album: 'Text stays here.', other: 'Old '.repeat(100) } });
  await write({ keep: { other: 'Replacement.' } });
  const image = appendSurface(session, 'user/message', withPhotos(userMsg(''), 'a', 'b', 'c'));
  const pos = i => `#${image.seq}.${i}`;
  await write({ prepare: true, images: { album: { keep: { background: pos(2) } } } });
  assert.deepEqual(ids(), [hash('a'), hash('b'), hash('c')]);
  await write({ images: { album: { remember: { object: pos(1) } } } });
  assert.deepEqual(ids(), [hash('b'), hash('c')]);
  assert.deepEqual(collectFocusHistory(session.log).currentImages, []);
  assert.match((await read({ memory: 'album' })).text, /Text stays here[\s\S]+background[\s\S]+object/);
  h.setNow(h.getNow() + 120 * 60000);
  await h.runPreStep({ session });
  assert.match(view(), /Text stays here/);
  assert.doesNotMatch(view(), /background/);
  post('Continue.');
  await write({ keep: { photo: [image.seq] }, images: { shared: { keep: { sky: pos(2) } } } });
  assert.deepEqual(ids(), [hash('b')]);
  assert.match(view(), /background[\s\S]+sky/);
  await write({ images: { album: { remember: true } } });
  assert.deepEqual(ids(), [hash('b')]);
  await write({ images: { shared: { keep: { sky: null } } } });
  assert.deepEqual(ids(), []);
  assert.match(view(), /Removed: "shared"/);
  assert.equal(collectFocusHistory(replaySession(session).log).current.has('shared'), false);
  assert.match((await read({ memory: 'photo' })).text, new RegExp(`#${image.seq}\\.1`));
});

test('pressure drops automatic text and temporary tool images before kept pictures; no implicit reload', async t => {
  const { session, write, post, view, read } = working(t);
  seedBaseLayer(session);
  appendSurface(session, 'user/message', withPhotos(userMsg('Automatic tail.'), 'a', 'b'));
  await write({ keep: { task: 'Keep this instruction.' }, images: { task: { keep: { front: 'aaaaaaaa' }, remember: { back: 'bbbbbbbb' } } } });
  const step = session.seq;
  const call = appendSurface(session, 'assistant/message', assistantToolCallMsg(1, step, [{ id: 'visual', name: 'focus_read', args: { memory: 'task', images: true } }]));
  const result = toolResultMsg(1, step, 'visual', 'Temporary copy.');
  result.meta = { focusRecallImages: [hash('b')] };
  result.message = withPhotos(result.message, 'b');
  const tool = appendSurface(session, 'tool/result', result);
  const collect = () => compactEquivalencesIfNeeded(session, { ...DEFAULT_CONFIG, targetPercent: 60 }, {
    budget: 2000, sessions: { messageProjections: [{ type: 'image/offload' }] },
    tokenMeter: { measure: () => ({ totalTokens: 2100 }), estimateMessage: msg => charsOfMessage(msg) + msg.content.filter(b => b.type === 'image').length * 1000 },
  });
  assert.equal(collect().images, 1);
  assert.ok(session.surface.nodes.includes(call.seq) && session.surface.nodes.includes(tool.seq));
  assert.ok(session.deriveEventMessage(tool).content.at(-1).offloaded);
  assert.doesNotMatch(view(), /Automatic tail/);
  const visible = () => session.surface.nodes.flatMap(n => session.deriveEventMessage(session.eventAt(n)).content)
    .filter(b => b.type === 'image' && !b.offloaded).map(b => b.attachment.attachmentId);
  assert.deepEqual(visible(), [hash('a')]);
  assert.equal(collect().images, 1);
  assert.deepEqual(visible(), []);
  const reread = session.seq;
  appendSurface(session, 'assistant/message', assistantToolCallMsg(1, reread, [{ id: 'again', name: 'focus_read', args: { memory: 'task', images: true } }]));
  const temporary = toolResultMsg(1, reread, 'again', 'Just looking.');
  temporary.meta = { focusRecallImages: [hash('a')] };
  temporary.message = withPhotos(temporary.message, 'a');
  appendSurface(session, 'tool/result', temporary);
  assert.deepEqual(visible(), [hash('a')]);
  post('Next task.');
  await write({ keep: { second: 'Other work.' } });
  assert.deepEqual(visible(), []);
  assert.match(view(), /Keep this instruction/);
  assert.match((await read({ memory: 'task' })).text, /front.*not visible/);
  await write({ images: { task: { keep: { front: true } } } });
  assert.deepEqual(visible(), [hash('a')]);
});

test('a restored view keeps applied accounts even when only the registration and materialized fold survived', async t => {
  const { session, write, post } = working(t);
  seedBaseLayer(session);
  post('Read the notes.');
  await write({ prepare: true, keep: { A: 'Original agreement. '.repeat(28) } });
  appendRead(session, 'log', 'detail '.repeat(500));
  await write({});
  const body = focusEvents(session, 'memory')[0];
  const key = body.data.source.applied[0].key;
  const view = session.append('user/message', userMsg('A', { kind: FOCUS_SOURCE_KIND, layer: 'memory-view', view: { keys: [key], short: [] } }), {
    surfaceOp: { op: 'replace', startSeq: body.seq, endSeq: body.seq }, sourceEventSeqs: [body.seq] });
  const detached = structuredClone(session.log.filter(e => e.type !== 'tool/result' || e.seq < body.seq - 1));
  const history = collectFocusHistory(detached);
  assert.equal(history.prepared.size, 0);
  assert.equal(history.displayed.get('A'), history.versions.get(key));
  assert.equal(history.visibleLayers.get(view.seq).entries[0], history.displayed.get('A'));
});

test('all deferred purpose edits are applied, not only the last touched image', async t => {
  const { session, write, check } = working(t);
  seedBaseLayer(session);
  const raw = appendSurface(session, 'user/message', withPhotos(userMsg('Three originals.'), 'a', 'b', 'c'));
  await write({ images: { first: { remember: { detail: `#${raw.seq}.1` } } } }, { commit: false });
  await write({ images: { other: { remember: { detail: `#${raw.seq}.2` } } } }, { commit: false });
  await check();
  assert.deepEqual(session.deriveEventMessage(raw).content.filter(b => b.type === 'image' && !b.offloaded)
    .map(b => b.attachment.attachmentId), [hash('c')]);
  assert.equal(inspectLayers(session).lastLayerIdx, -1);
});

test('pressure also releases selected images when there is no named account yet', async t => {
  for (const prepare of [true, false]) {
    const { session, write } = working(t);
    seedBaseLayer(session);
    appendSurface(session, 'user/message', withPhotos(userMsg('One image.'), 'a', 'b'));
    await write({ prepare, images: ['aaaaaaaa'] });
    if (prepare) {
      appendRead(session, 'noise', 'report '.repeat(500));
      await write({});
    }
    assert.equal(collectFocusHistory(session.log).memories.length, 0);
    const stats = compactEquivalencesIfNeeded(session, DEFAULT_CONFIG, {
      budget: 2000, sessions: { messageProjections: [{ type: 'image/offload' }] },
      tokenMeter: { measure: () => ({ totalTokens: 2100 }), estimateMessage: msg => charsOfMessage(msg) + msg.content.filter(b => b.type === 'image').length * 1000 },
    });
    assert.equal(stats.images, 1);
    assert.ok(session.surface.nodes.every(n => session.deriveEventMessage(session.eventAt(n)).content.every(b => b.type !== 'image' || b.offloaded)));
  }
});
