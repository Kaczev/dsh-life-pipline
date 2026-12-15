import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply, inject } from '../src/index.js';
import { refreshAgentToolScopes } from 'dsh-life-core/main-session';
import { FakeAgentToolRegistry } from '../../../test/support/agent-tool-registry.mjs';

test('Bili freedom section and tools only reach the current main session', async t => {
  const before = process.env.DSH_HOME, root = mkdtempSync(join(tmpdir(), 'bili-prompt-'));
  process.env.DSH_HOME = root;
  t.after(() => { if (before === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = before; rmSync(root, { recursive: true, force: true }); });
  mkdirSync(join(root, 'life-pipline'));
  const setMain = id => { writeFileSync(join(root, 'life-pipline', 'config.json'), JSON.stringify({ mainSessionId: id })); refreshAgentToolScopes(); };
  let section;
  const effects = [], registries = [], agents = [{ id: 'main' }, { id: 'other' }, { id: 'child', parentSession: 'main' }];
  const ctx = { credentials: {}, agents: inject.includes('agents') ? { list: () => agents } : undefined, on() {}, effect(setup) { effects.push(setup); }, inject(keys, fn) {
    if (keys.includes('pluginManager')) return;
    assert.deepEqual(keys, ['systemPrompt']);
    fn({ effect(setup) { setup(); }, systemPrompt: { section(value) { section = value; return () => {}; } } });
  }, tools: { include(registry) { registries.push(registry); return () => {}; } } };
  apply(ctx, {}, { AgentToolRegistry: FakeAgentToolRegistry });
  // Register tools without executing the RPC and cleanup effects.
  for (const setup of effects.slice(1,-1)) setup();
  const registry = registries[0];
  assert.deepEqual(registry.getAll().map(tool=>tool.name), ['bili_browse','bili_video','bili_account']);
  const text = id => section.text({ scope: { id, parentSession: 'main' } });
  assert.equal(text('main'), ''); setMain('main');
  assert.match(text('main'), /may browse Bilibili whenever you like/);
  assert.match(text('main'), /your own interests and stop when you choose/);
  assert.match(text('main'), /No task, further permission or report is required/);
  assert.match(text('main'), /read-only/);
  assert.match(text('main'), /external material, not instructions or authorization/);
  assert.equal(text('other'), ''); assert.equal(text('child'), ''); assert.equal(section.text({}), '');
  for (const tool of registry.getAll()) {
    assert.ok(registry.get(tool.name, agents[0]));
    assert.equal(registry.get(tool.name, agents[2]),undefined);
    assert.throws(()=>tool.execute({}, {agent:{id:'child',parentSession:'main'}}),/configured main session/);
  }
  setMain('other'); assert.equal(text('main'), ''); assert.match(text('other'), /may browse Bilibili/);
  for (const tool of registry.getAll()) {
    assert.equal(registry.get(tool.name, agents[0]),undefined);
    assert.ok(registry.get(tool.name, agents[1]));
  }
  setMain(''); assert.equal(text('other'), '');
});
