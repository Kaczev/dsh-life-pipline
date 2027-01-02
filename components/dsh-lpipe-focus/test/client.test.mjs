import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { DEFAULT_CONFIG, FIELD_BOUNDS } from '../src/config.mjs';
import { clientSource, wrapClient } from '../scripts/build-client.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const panelSource = readFileSync(resolve(here, '../client/panel.js'), 'utf8');
const bundleCode = readFileSync(resolve(here, '../lib/client.js'), 'utf8');

function loadBundle() {
  let captured = null;
  const sandbox = {
    window: { __ModuleLoader__: { load: (entry) => { captured = entry; } } },
    module: { exports: {} },
    exports: {},
    console,
    setTimeout: () => ({ unref() {} }),
    clearTimeout: () => {},
    Date,
    JSON,
    Math,
    Number,
    String,
    Boolean,
    Object,
    Array,
    Error,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(bundleCode, sandbox, { filename: 'lib/client.js' });
  assert.ok(captured, 'bundle must register with window.__ModuleLoader__');
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: (initial) => [initial, () => {}],
    useEffect: () => {},
    useCallback: (fn) => fn,
    useRef: (initial) => ({ current: initial }),
  };
  const exported = captured.factory((name) => {
    if (name === 'react') return react;
    throw new Error(`unexpected require: ${name}`);
  });
  return { id: captured.id, exported };
}

function makeHarness() {
  const states = [];
  const refs = [];
  const effects = [];
  let cursor = 0;
  let refCursor = 0;
  let effectCursor = 0;
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState(initial) {
      const index = cursor++;
      if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial;
      return [states[index], (value) => {
        states[index] = typeof value === 'function' ? value(states[index]) : value;
      }];
    },
    useRef(initial) {
      const index = refCursor++;
      return (refs[index] ??= { current: initial });
    },
    useEffect(fn) {
      const index = effectCursor++;
      effects[index] = fn;
    },
    useCallback: (fn) => fn,
  };
  const module = { exports: {} };
  vm.runInNewContext(
    panelSource,
    { require: () => react, module, console, setTimeout, clearTimeout, setInterval, clearInterval },
    { filename: 'client/panel.js' },
  );
  const api = module.exports.__test__;
  return {
    api,
    states,
    refs,
    effects,
    render(rpcCall) {
      cursor = refCursor = effectCursor = 0;
      return api.FocusSettingsPanel({ rpcCall });
    },
    mount() {
      for (const fn of effects.slice()) fn?.();
    },
  };
}

const tick = async () => {
  for (let i = 0; i < 8; i += 1) await new Promise((done) => setImmediate(done));
};

function walk(node, out = []) {
  if (node === null || node === undefined || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const item of node) walk(item, out);
    return out;
  }
  if (typeof node.type === 'function') {
    walk(node.type(node.props), out);
    return out;
  }
  out.push(node);
  for (const child of node.children ?? []) walk(child, out);
  return out;
}

test('the client build produces identical LF output for LF and CRLF sources', () => {
  const lf = wrapClient("'use strict';\n\nmodule.exports = {};\n");
  const crlf = wrapClient("'use strict';\r\n\r\nmodule.exports = {};\r\n");
  assert.equal(crlf, lf);
  assert.equal(lf.includes('\r'), false);
});

test('the bundle registers the settings and only the two Focus call keys with their slot owners', async () => {
  assert.equal(bundleCode, wrapClient(await clientSource()), 'lib/client.js must stay in sync with all client sources');
  const { id, exported } = loadBundle();
  assert.equal(id, 'dsh-lpipe-focus');

  const registrations = [];
  const disposers = [];
  const mounted = new Set();
  exported.apply({
    connection: { rpc: { call: () => Promise.resolve({ ok: true }) } },
    slots: {
      inject(slotName, fn) {
        disposers.push(fn());
        assert.equal(registrations.at(-1).options.name, slotName);
      },
      register(options, component) {
        registrations.push({ options, component });
        mounted.add(options);
        return () => mounted.delete(options);
      },
    },
  });
  assert.equal(registrations.length, 3);
  const panel = registrations.find(r => r.options.name === 'lpipe.settings.panel');
  assert.equal(panel.options.id, 'focus');
  assert.equal(panel.options.label(), '聚焦管线');
  const tools = registrations.filter(r => r.options.name === 'tool.call.toolview');
  assert.deepEqual(tools.map(r => r.options.key), ['focus_equate', 'focus_read']);
  assert.ok(tools.every(r => typeof r.component === 'function'));
  disposers.forEach(dispose => dispose());
  assert.equal(mounted.size, 0);
});

test('all call headers match the native tool contrast and keep detail colors inside the body', () => {
  const css = readFileSync(resolve(here, '../client/tool-views.css'), 'utf8');
  const head = css.match(/\.lpf-call \.lpf-head\s*\{([^}]+)\}/)?.[1];
  assert.match(head, /color:\s*var\(--dsw-alias-label-tertiary\)/);
  assert.match(css, /button\.lpf-head:hover\s*\{[^}]*color:\s*var\(--dsw-alias-label-secondary\)/);
  assert.doesNotMatch(css, /(?:\[data-state="ok"\]|\[aria-expanded="true"\])[^{}]*\{[^}]*\bcolor:/);
  assert.match(css, /\.lpf-topic::before\s*\{[^}]*var\(--dsw-alias-label-caption\)/);
});

test('panel keeps host neutral and state tokens with a theme-aware focus accent', () => {
  assert.ok(!panelSource.includes('@deepseek-ai/dsh-client-ui-primitives'));
  assert.deepEqual([...new Set(panelSource.match(/#[0-9a-fA-F]{3,8}/g))].sort(), ['#426b9b', '#5985b8']);
  assert.match(panelSource, /color-mix\(in srgb, #5985b8 \d+%, var\(--dsw-alias-label-primary\)\)/);
  assert.match(panelSource, /accent: focusAccent/);
  for (const key of ['text', 'muted', 'faint', 'border', 'borderStrong', 'bg', 'soft', 'hover', 'onAccent', 'thumb', 'success', 'warning', 'danger']) {
    assert.match(panelSource, new RegExp(`\\b${key}: 'var\\(--dsw-alias-[a-z0-9-]+\\)'`));
  }
});

test('panel field defaults and bounds strictly match host config.mjs', () => {
  const h = makeHarness();
  for (const item of h.api.FIELDS) {
    const spec = FIELD_BOUNDS[item.key];
    assert.ok(spec, `unknown field ${item.key}`);
    assert.equal(item.min, spec.min);
    assert.equal(item.max, spec.max);
    assert.equal(item.step, spec.step);
    assert.equal(item.fallback, DEFAULT_CONFIG[item.key]);
  }
  assert.deepEqual({ ...h.api.displayValues(DEFAULT_CONFIG) }, {
    idleMinutes: '60',
    comfortTokens: '256000',
    nudgePercent: '70',
    pressurePercent: '85',
    targetPercent: '40',
    imageLimit: '40',
  });
  assert.deepEqual({ ...h.api.DEFAULT_VALUES }, DEFAULT_CONFIG);
  const low = { ...DEFAULT_CONFIG, nudgePercent: 1, targetPercent: 0.5 };
  assert.deepEqual({ ...h.api.normalizeConfig(low) }, low);
  assert.ok(h.api.draftMatchesConfig(h.api.displayValues(low), low));
  for (const targetPercent of [0, 0.1, 70, 71, 100, '4e1', '']) {
    const config = { ...DEFAULT_CONFIG, targetPercent };
    assert.ok(h.api.validateDraft(config).errors.targetPercent);
    assert.equal(h.api.normalizeConfig(config), null);
  }
  for (const key of ['nudgePercent', 'pressurePercent', 'imageLimit']) {
    for (const value of ['', '4K', '7,0', '1e1', '25.5', '0', '9999']) {
      assert.ok(h.api.validateDraft({ ...DEFAULT_CONFIG, [key]: value }).errors[key], `${key} rejected ${value}`);
    }
  }
  const inverted = { ...DEFAULT_CONFIG, nudgePercent: 85 };
  assert.equal(h.api.validateDraft(inverted).errors.nudgePercent, '上下文整理提醒线必须低于紧迫提醒线。');
  assert.equal(h.api.normalizeConfig(inverted), null);
  for (const comfortTokens of ['', '256K', '4.5', '-1', '100000001']) {
    assert.ok(h.api.validateDraft({ ...DEFAULT_CONFIG, comfortTokens }).errors.comfortTokens);
  }
  assert.equal(h.api.validateDraft({ ...DEFAULT_CONFIG, comfortTokens: '0' }).values.comfortTokens, 0);
  for (const key of ['allSessions', 'includeSubagents']) {
    assert.equal(h.api.normalizeConfig({ ...DEFAULT_CONFIG, [key]: 'false' }), null);
  }
});

test('panel handles load failure with retry protection, and supports edit, reset, revert, save, and late-reply safety', async () => {
  const h = makeHarness();
  let calls = [];
  let failLoad = true;
  let failSave = false;
  let savedState = { ...DEFAULT_CONFIG };
  const rpc = async (method, payload) => {
    calls.push({ method, payload });
    if (method === 'focus.config') {
      if (failLoad) return { ok: false, error: { code: 'focus/corrupt-config', message: '配置文件损坏' } };
      return { ok: true, value: { config: { ...savedState }, defaults: { ...DEFAULT_CONFIG },
        protection: [{ provider: 'route-a', minutes: 120 }, { provider: 'route-b', minutes: 60 }] } };
    }
    if (method === 'focus.config.save') {
      if (failSave) return { ok: false, error: { code: 'focus/failed', message: '写入失败' } };
      savedState = { ...savedState, ...payload };
      return { ok: true, value: { config: { ...savedState }, protection: [{ provider: 'route-b', minutes: savedState.idleMinutes }] } };
    }
    throw new Error(`unexpected ${method}`);
  };

  // Initial render -> loading
  let tree = walk(h.render(rpc));
  assert.ok(JSON.stringify(tree).includes('正在读取聚焦管线配置'));
  h.mount();
  await tick();

  // Load failed -> error view with retry button, never showing default inputs
  tree = walk(h.render(rpc));
  assert.equal(tree.filter((n) => n.type === 'input').length, 0);
  const retryBtn = tree.find((n) => n.type === 'button' && n.children.includes('重试读取'));
  assert.ok(retryBtn, 'retry button must be shown on load error');

  // Retry succeeds
  failLoad = false;
  retryBtn.props.onClick();
  h.render(rpc);
  h.effects[1]();
  await tick();

  tree = walk(h.render(rpc));
  const inputs = tree.filter((n) => n.type === 'input');
  assert.deepEqual(inputs.map((node) => node.props.id), ['focus-idleMinutes', 'focus-comfortTokens', 'focus-nudgePercent', 'focus-pressurePercent', 'focus-targetPercent', 'focus-imageLimit']);
  assert.deepEqual(inputs.map(n => tree.find(item => item.props.id === `${n.props.id}-unit`).children[0]), ['分钟', 'token', '%', '%', '%', '张']);
  assert.deepEqual(tree.filter(n => n.type === 'dt').map(n => n.children[0]), ['route-a', 'route-b']);
  assert.deepEqual(tree.filter(n => n.type === 'dd').map(n => n.children[0]), ['2 小时', '1 小时']);
  assert.match(tree.find(n => n.props.id === 'focus-target-hint').children[0], /DSH 自动压缩线（100%）/);
  assert.match(tree.find(n => n.props.id === 'focus-comfortTokens-range').children[0], /0 关闭/);
  const hints = { idleMinutes: 'idle', comfortTokens: 'comfort', imageLimit: 'image', targetPercent: 'target' };
  for (const { props } of inputs) {
    assert.equal(props.inputMode, props.id === 'focus-targetPercent' ? 'decimal' : 'numeric');
    for (const id of props['aria-describedby'].split(' ')) assert.ok(tree.some(n => n.props.id === id), id);
    assert.ok(props['aria-describedby'].includes(`focus-${hints[props.id.slice(6)] ?? 'threshold'}-hint`));
    assert.ok(tree.some(n => n.type === 'label' && n.props.htmlFor === props.id));
  }
  assert.ok(tree.some((n) => n.type === 'h3' && n.children.includes('Lpipe Focus')), 'section header aligns with sibling Lpipe blocks');
  assert.ok(tree.some((n) => n.type === 'style' && String(n.children[0]).includes(':focus-within')), 'component style provides focus-within ring');
  const findBtn = (label) => tree.find((n) => n.type === 'button' && n.children.includes(label));
  assert.equal(findBtn('保存').props.disabled, true);
  assert.equal(findBtn('撤回').props.disabled, true);
  assert.equal(findBtn('恢复默认').props.disabled, true);

  // Equal or inverted thresholds disable saving until corrected.
  inputs[4].props.onChange({ target: { value: '70' } });
  tree = walk(h.render(rpc));
  assert.equal(findBtn('保存').props.disabled, true);
  assert.equal(tree.find(n => n.props.id === 'focus-targetPercent').props['aria-invalid'], true);
  assert.match(tree.find(n => n.props.id === 'focus-status-text').children[0], /回落目标必须低于/);
  inputs[4].props.onChange({ target: { value: '40' } });
  inputs[2].props.onChange({ target: { value: '85' } });
  tree = walk(h.render(rpc));
  assert.equal(findBtn('保存').props.disabled, true);
  assert.equal(tree.find(n => n.props.id === 'focus-nudgePercent').props['aria-invalid'], true);
  inputs[2].props.onChange({ target: { value: '65' } });
  tree = walk(h.render(rpc));
  assert.equal(findBtn('保存').props.disabled, false);
  assert.equal(findBtn('撤回').props.disabled, false);
  assert.equal(findBtn('恢复默认').props.disabled, false);

  // Revert restores baseline
  findBtn('撤回').props.onClick();
  tree = walk(h.render(rpc));
  assert.equal(findBtn('保存').props.disabled, true);

  // Edit again and Save
  const draft = { idleMinutes: 45, nudgePercent: 50, pressurePercent: 80, targetPercent: 35.5, comfortTokens: 0, imageLimit: 24 };
  for (const [key, value] of Object.entries(draft)) {
    tree.find(n => n.props.id === `focus-${key}`).props.onChange({ target: { value: String(value) } });
  }
  tree = walk(h.render(rpc));
  findBtn('保存').props.onClick();
  await tick();

  tree = walk(h.render(rpc));
  assert.equal(findBtn('保存').props.disabled, true);
  assert.equal(findBtn('恢复默认').props.disabled, false);
  assert.equal(calls.at(-1).method, 'focus.config.save');
  assert.deepEqual({ ...calls.at(-1).payload }, draft);
  assert.deepEqual(tree.filter(n => n.type === 'dd').map(n => n.children[0]), ['45 分钟']);

  // Reset to defaults updates draft only until saved
  findBtn('恢复默认').props.onClick();
  tree = walk(h.render(rpc));
  assert.equal(findBtn('保存').props.disabled, false);
  assert.equal(findBtn('恢复默认').props.disabled, true);

  // Each switch saves only itself and leaves the reset numeric draft untouched.
  const switches = () => tree.filter(n => n.props.role === 'switch');
  const states = () => switches().map(n => n.props['aria-checked']);
  const status = () => tree.find(n => n.props.id === 'focus-status-text').children[0];
  assert.deepEqual(switches().map(n => n.props['aria-label']), ['所有顶层对话生效', '包含子智能体']);
  assert.deepEqual(states(), [false, true]);
  for (const toggle of switches()) {
    assert.equal(toggle.children[0].props.style.background, 'var(--dsw-alias-label-on-color)',
      'both switch thumbs use the theme white in either position');
  }
  for (const [i, key] of ['allSessions', 'includeSubagents'].entries()) {
    const before = states();
    const after = before.map((value, index) => index === i ? !value : value);
    failSave = true;
    switches()[i].props.onClick();
    tree = walk(h.render(rpc));
    assert.deepEqual(states(), after, 'optimistic state');
    assert.ok(switches().every(n => n.props.disabled));
    assert.equal(findBtn('保存').props.disabled, true, 'numeric writes cannot race a switch');
    await tick();
    tree = walk(h.render(rpc));
    assert.deepEqual(states(), before, 'failure rolls back only the changed switch');
    assert.match(status(), /写入失败/);
    failSave = false;
    switches()[i].props.onClick();
    await tick();
    tree = walk(h.render(rpc));
    assert.deepEqual({ ...calls.at(-1).payload }, { [key]: after[i] });
    assert.deepEqual(states(), after);
    assert.equal(tree.find(n => n.props.id === 'focus-idleMinutes').props.value, '60');
    assert.equal(savedState.idleMinutes, 45, 'scope changes never save the draft');
  }
  assert.deepEqual(states(), [true, false]);
  failSave = true;
  findBtn('保存').props.onClick();
  await tick();
  tree = walk(h.render(rpc));
  assert.match(status(), /写入失败.*草稿已保留/);
  assert.equal(findBtn('保存').props.disabled, false);
  failSave = false;
  findBtn('保存').props.onClick();
  tree = walk(h.render(rpc));
  assert.ok(switches().every(n => n.props.disabled));
  await tick();
  tree = walk(h.render(rpc));
  assert.deepEqual({ ...calls.at(-1).payload }, { idleMinutes: 60, nudgePercent: 70, pressurePercent: 85, targetPercent: 40, comfortTokens: 256_000, imageLimit: 40 });
  assert.deepEqual(states(), [true, false]);
  assert.deepEqual(savedState, { ...DEFAULT_CONFIG, allSessions: true, includeSubagents: false });
  assert.equal(findBtn('保存').props.disabled, true);

  tree.find(n => n.props.id === 'focus-imageLimit').props.onChange({ target: { value: '0' } });
  tree = walk(h.render(rpc));
  assert.equal(findBtn('保存').props.disabled, true);
  failSave = true;
  switches()[1].props.onClick();
  await tick();
  tree = walk(h.render(rpc));
  assert.deepEqual(states(), [true, false]);
  assert.match(status(), /写入失败/);
  assert.match(status(), /图片整理提醒线需在/);
});
