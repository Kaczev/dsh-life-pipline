import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply } from '../src/index.js';
import { saveConfig } from '../../../src/config.mjs';
import { FakeAgentToolRegistry } from '../../../test/support/agent-tool-registry.mjs';

test('wake guidance has a level-two heading and follows only the current main session', t => {
  const before = process.env.DSH_HOME;
  const root = mkdtempSync(join(tmpdir(), 'wake-prompt-'));
  process.env.DSH_HOME = root;
  t.after(() => {
    if (before === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = before;
    rmSync(root, { recursive: true, force: true });
  });
  let section;
  apply({ on() {}, logger: { warn() {}, info() {} }, effect() {}, inject(keys, fn) {
    if (keys.includes('tools')) assert.ok(keys.includes('agents'));
    if (keys.includes('systemPrompt')) fn({ systemPrompt: { section(value) { section = value; } } });
  } }, {}, { AgentToolRegistry: FakeAgentToolRegistry });
  const text = id => section.text({ scope: { id, parentSession: 'main' } });
  assert.equal(text('main'), '');
  saveConfig({ mainSessionId: 'main' });
  assert.ok(text('main').startsWith('## Waking on your own\n\n'));
  assert.match(text('main'), /A wake starts a turn\. It never sends a message for you/);
  assert.match(text('main'), /send the message yourself when you wake/);
  assert.match(text('main'), /（自己醒来）follows inactivity\. Activity can postpone it\. Nothing is required/);
  assert.match(text('main'), /（主动醒来）marks a planned wake and includes your note\. You may change your mind/);
  assert.match(text('main'), /You may use wake in any turn to return at a chosen time or after a delay, even without a task or user request/);
  assert.match(text('main'), /only when enabled and idle\. A saved plan may be disabled/);
  assert.doesNotMatch(text('main'), /Bilibili|home folder|Owner/);
  assert.match(text('main'), /do not use ask_user_question/);
  assert.equal(text('ordinary'), '');
  assert.equal(text('child'), '');
  assert.equal(section.text({}), '');
  saveConfig({ mainSessionId: 'next' });
  assert.equal(text('main'), '');
  assert.match(text('next'), /^## Waking on your own/);
  saveConfig({ mainSessionId: '' });
  assert.equal(text('next'), '');
});
