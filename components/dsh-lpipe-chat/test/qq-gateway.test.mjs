import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { QQBot } from '@tencent-connect/qqbot-nodejs';
import { WebSocketServer } from 'ws';
import { QqChannel } from '../src/qq/channel.mjs';

const log = { info() {}, error() {}, warn() {}, debug() {} };
function setup(t, createBot, options = {}) {
  const qq = { appId: 'local-app', appSecret: 'local-secret' };
  const channel = new QqChannel({ config: () => ({ qq }), createBot, log,
    onInbound() {}, readyTimeoutMs: 5000, ...options });
  t.after(() => channel.stop());
  return { channel, qq };
}

// Real SDK with the three provider responses from dsh-im #621, on loopback.
test('QQ 4903 and invalid IDENTIFY cancel SDK retries without evicting the token', { timeout: 10_000 }, async t => {
  const identity = Promise.withResolvers();
  let tokens = 0, identifies = 0, clients = 0;
  const server = createServer((req, res) => {
    req.resume();
    res.setHeader('content-type', 'application/json');
    if (req.url === '/app/getAppAccessToken') {
      ++tokens;
      res.end(JSON.stringify({ access_token: 'local-token', expires_in: 3600 }));
    } else if (req.url === '/gateway') {
      res.end(JSON.stringify({ url: `ws://127.0.0.1:${server.address().port}` }));
    } else if (req.url === '/users/@me') res.end(JSON.stringify({ username: 'loopback' }));
    else res.writeHead(404).end();
  });
  const gateway = new WebSocketServer({ server });
  gateway.on('connection', ws => {
    ws.on('message', payload => {
      if (JSON.parse(payload).op !== 2) return;
      ++identifies;
      if (identifies === 1) ws.close(4903, 'private-detail');
      else if (identifies === 2) {
        ws.send(JSON.stringify({ op: 9, d: false }));
        ws.close(4903, 'trailing close');
      } else ws.send(JSON.stringify({ op: 0, t: 'READY', s: 1, d: { session_id: 'session' } }));
    });
    ws.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 60_000 } }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  let bot, now = Date.now();
  const { channel } = setup(t, options => {
    ++clients;
    return bot = new QQBot({ ...options, logger: log, baseUrl, tokenBaseUrl: baseUrl });
  }, { now: () => now, saveBotName: (_, name) => identity.resolve(name) });
  t.after(() => {
    for (const client of gateway.clients) client.terminate();
    gateway.close();
    server.close();
    server.closeAllConnections();
  });
  await assert.rejects(channel.connect(), /4903.*1 分钟/);
  assert.doesNotMatch(JSON.stringify(channel.status), /private-detail|local-secret|local-token/);
  assert.equal(bot.connectionState, 'idle');
  now += 59_999;
  await assert.rejects(channel.connect(), /4903/);
  assert.equal(identifies, 1);
  now += 1;
  await assert.rejects(channel.connect(), /OP_9.*2 分钟/);
  assert.equal(bot.connectionState, 'idle');
  now += 120_000;
  assert.deepEqual(await Promise.all([channel.connect(), channel.connect()]), [true, true]);
  assert.equal(channel.status.connected, true);
  assert.equal(channel.status.lastError, '');
  assert.equal(await identity.promise, 'loopback');
  assert.deepEqual({ clients, tokens, identifies }, { clients: 1, tokens: 1, identifies: 3 });
});

class Bot extends EventEmitter {
  starts = 0;
  accepts = false;
  start() {
    this.starts++;
    if (this.accepts) this.emit('ready');
    else this.refuse();
  }
  refuse() { this.emit('disconnected', { code: 4903, willReconnect: true }); }
  stop() {}
}

test('QQ cooldown probes pause on refusal five, reset on manual success, and stop on disposal', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  const bot = new Bot();
  const { channel } = setup(t, () => bot);
  await assert.rejects(channel.connect(), /4903/);
  for (const [i, delay] of [60_000, 120_000, 300_000, 300_000].entries()) {
    bot.emit('ready');
    assert.equal(channel.status.connected, false);
    t.mock.timers.tick(delay - 1);
    await assert.rejects(channel.connect(), /4903/);
    assert.equal(bot.starts, i + 1);
    t.mock.timers.tick(1);
    await new Promise(setImmediate);
    assert.equal(bot.starts, i + 2);
  }
  assert.match(channel.status.lastError, /暂停/);
  t.mock.timers.tick(86_400_000);
  await new Promise(setImmediate);
  assert.equal(bot.starts, 5);
  bot.accepts = true;
  await channel.connect();
  assert.equal(bot.listenerCount('message'), 1);
  bot.refuse();
  assert.match(channel.status.lastError, /1 分钟/);
  await channel.stop();
  t.mock.timers.tick(60_000);
  await new Promise(setImmediate);
  assert.equal(bot.starts, 6);
});

test('QQ transient disconnects and invalid RESUME remain under SDK control', async t => {
  const bot = new Bot();
  bot.accepts = true;
  const { channel } = setup(t, () => bot);
  await channel.connect();
  for (const code of [4004, 4902, 4009]) {
    bot.emit('disconnected', { code, willReconnect: true });
    assert.equal(channel.status.connected, false);
    const pending = channel.connect();
    bot.emit('connection', 'resuming');
    bot.emit('connection', 'connecting');
    bot.emit('disconnected', { code: 1000, reason: 'Invalid gateway session', willReconnect: true });
    bot.emit('resumed');
    assert.equal(await pending, true);
    assert.equal(channel.status.connected, true);
  }
  assert.equal(bot.starts, 1);
});

test('QQ credential changes cancel retries and stale credential probes cannot kill the new connection', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  const old = new Bot(), next = new Bot();
  old.accepts = next.accepts = true;
  const probe = Promise.withResolvers();
  const { channel, qq } = setup(t, opts => opts.appId === 'local-app' ? old : next,
    { fetchToken: () => probe.promise });
  await channel.connect();
  const check = channel.verify();
  old.refuse();
  qq.appId = 'replacement';
  await channel.connect();
  probe.resolve({ code: 100007 });
  await check;
  old.emit('ready');
  t.mock.timers.tick(60_000);
  await new Promise(setImmediate);
  assert.equal(channel.status.appId, 'replacement');
  assert.equal(channel.status.connected, true);
  assert.equal(old.starts, 1);
  assert.equal(next.starts, 1);
});

test('QQ stop cancels an unfinished handshake and ignores late callbacks', async t => {
  const old = new Bot(), next = new Bot();
  const run = Promise.withResolvers();
  old.start = () => run.promise;
  next.accepts = true;
  const { channel, qq } = setup(t, opts => opts.appSecret === 'local-secret' ? old : next);
  const cancelled = assert.rejects(channel.connect(), /已停止/);
  await new Promise(setImmediate);
  await channel.stop();
  await cancelled;
  qq.appSecret = 'updated';
  await channel.connect();
  run.reject(new Error('late error'));
  old.refuse();
  old.emit('ready');
  await new Promise(setImmediate);
  assert.equal(channel.status.connected, true);
  assert.equal(channel.status.lastError, '');
});
