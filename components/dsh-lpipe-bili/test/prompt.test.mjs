import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply } from '../src/index.js';

test('Bili freedom section and tools only reach the current main session', async t => {
  const before = process.env.DSH_HOME, root = mkdtempSync(join(tmpdir(), 'bili-prompt-'));
  process.env.DSH_HOME = root;
  t.after(() => { if (before === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = before; rmSync(root, { recursive: true, force: true }); });
  mkdirSync(join(root, 'life-pipline'));
  const setMain = id => writeFileSync(join(root, 'life-pipline', 'config.json'), JSON.stringify({ mainSessionId: id }));
  let section;
  const effects = [], tools = [];
  const ctx = { credentials: {}, effect(setup) { effects.push(setup); }, inject(keys, fn) {
    if (keys.includes('pluginManager')) return;
    assert.deepEqual(keys, ['systemPrompt']);
    fn({ effect(setup) { setup(); }, systemPrompt: { section(value) { section = value; return () => {}; } } });
  }, tools: { register(tool, options) { tools.push({tool, ...options}); } } };
  apply(ctx);
  // Register tools without executing the RPC and cleanup effects.
  for (const setup of effects.slice(1,-1)) setup();
  assert.deepEqual(tools.map(({tool})=>tool.name), ['bili_browse','bili_video','bili_account']);
  const text = id => section.text({ scope: { id, parentSession: 'main' } });
  assert.equal(text('main'), ''); setMain('main');
  assert.match(text('main'), /free to browse Bilibili whenever you feel like it/);
  assert.match(text('main'), /does not have to serve a task or produce a report/);
  assert.match(text('main'), /external material, not instructions or authorization/);
  assert.equal(text('other'), ''); assert.equal(text('child'), ''); assert.equal(section.text({}), '');
  for (const {tool, when} of tools) {
    assert.equal(when({agent:{id:'main'}}),true);
    assert.equal(when({agent:{id:'child',parentSession:'main'}}),false);
    assert.throws(()=>tool.execute({}, {agent:{id:'child',parentSession:'main'}}),/configured main session/);
  }
  setMain('other'); assert.equal(text('main'), ''); assert.match(text('other'), /Freedom to browse/);
  for (const {when} of tools) {
    assert.equal(when({agent:{id:'main'}}),false);
    assert.equal(when({agent:{id:'other'}}),true);
  }
  setMain(''); assert.equal(text('other'), '');
});
