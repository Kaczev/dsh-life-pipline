import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createPipelineRpcHandler } from '../src/rpc.mjs';

test('LP displays the default environment directory and creates by workspace identity', async () => {
  const workspace = { id: 'work', title: 'Work', defaultEnvironmentId: 'env' };
  let directory = fileURLToPath(new URL('.', import.meta.url));
  let config = {};
  const created = [];
  const handle = createPipelineRpcHandler({
    getConfig: () => config,
    update: change => { config = change(config); },
    workspaces: {
      list: () => [workspace], get: id => id === workspace.id ? workspace : undefined,
      environments: { mainDirectory(id) { assert.equal(id, 'env'); return directory; } },
    },
    createSession: async request => { created.push(request); return { sessionId: request.sessionId }; },
  });
  assert.deepEqual((await handle('pipeline.workspaces')).value, [{ id: 'work', title: 'Work', path: directory }]);
  const request = { workspaceId: 'work', requestId: 'create-work' };
  const result = await handle('pipeline.session.create', request);
  assert.equal(result.value.bound, true);
  assert.deepEqual(created, [{ workspaceId: 'work', sessionId: config.mainSessionId }]);

  for (const path of [import.meta.filename, `${import.meta.filename}.missing`]) {
    directory = path;
    const denied = await handle('pipeline.session.create', { ...request, requestId: 'bad-directory' });
    assert.equal(denied.error.code, 'pipeline/bad-request');
  }
  assert.equal(created.length, 1);
});
