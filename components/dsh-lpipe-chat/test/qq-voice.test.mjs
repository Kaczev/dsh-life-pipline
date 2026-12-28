import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { ApiError, QQBot } from '@tencent-connect/qqbot-nodejs';
import { pcmToWav } from '@tencent-connect/qqbot-nodejs/protocol';
import { QqChannel } from '../src/qq/channel.mjs';
import { prepareQqVoice } from '../src/qq/voice.mjs';

// Silent 20 ms SILK frame and offline decoder fixtures from dsh-im #661 (MIT).
const header = Buffer.from('\x02#!SILK_V3');
const packet = Buffer.from('0b00e9b7038144fe03742cfb7f', 'hex');
const silent = { fileName: 'silent.SILK', bytes: Buffer.concat([header, packet]) };
const offline = { getFfmpeg: () => null };
const target = { targetId: 'owner' };
const wav = (samples = 24_000) => ({ fileName: 'sample.wav', bytes: pcmToWav(Buffer.alloc(samples * 2), 24_000) });

async function fixture(t, methods = {}, kind = 'c2c') {
  const handlers = new Map();
  const bot = {
    on(event, fn) { handlers.set(event, fn); },
    async start() { handlers.get('ready')(); },
    ...methods,
  };
  const channel = new QqChannel({
    config: () => ({ ownerOnly: true, qq: { appId: 'app', appSecret: 'secret', ownerOpenId: 'owner' } }),
    createBot: () => bot, log: { warn() {} }, onInbound() {},
  });
  t.after(() => channel.stop());
  await channel.connect();
  await handlers.get('message')({}, {
    kind, senderId: 'owner', groupOpenid: 'group', messageId: 'original', timestamp: Date.now(), content: 'hello',
  });
  return channel;
}

test('QQ voice accepts exactly sixty seconds of SILK, rejects partial and overlong audio', async () => {
  const bytes = Buffer.concat([header, ...Array(3_000).fill(packet)]);
  assert.equal((await prepareQqVoice({ ...silent, bytes }, offline)).buffer, bytes);
  assert.equal((await prepareQqVoice({ ...silent, bytes: Buffer.concat([bytes, packet]) })).reason, 'duration');
  for (const invalid of [header, bytes.subarray(0, -1), Buffer.concat([header, Buffer.from([0, 0])])]) {
    assert.equal((await prepareQqVoice({ ...silent, bytes: invalid })).reason, 'invalid-silk');
  }
  assert.equal((await prepareQqVoice({ ...silent, fileName: 'a.ogg' }, offline)).reason, 'no-decoder');
  assert.equal((await prepareQqVoice({ ...silent, fileName: 'a.exe' }, offline)).reason, 'format');
});

test('QQ encodes WAV and MP3 to playable SILK offline without altering originals or truncating', async () => {
  const { decode } = await import('silk-wasm');
  const frame = Buffer.alloc(104);
  frame.set([0xff, 0xfb, 0x10, 0xc0]);
  const mp3 = { fileName: 'audio.MP3', bytes: Buffer.concat(Array(8).fill(frame)) };
  for (const [file, length] of [[wav(), 48_000], [mp3, 10_560]]) {
    const snapshot = Buffer.from(file.bytes);
    const { buffer } = await prepareQqVoice(file, offline);
    assert.ok(buffer.subarray(0, header.length).equals(header));
    assert.equal((await decode(buffer, 24_000)).data.length, length);
    assert.deepEqual(file.bytes, snapshot);
  }
  assert.equal((await prepareQqVoice(wav(60 * 24_000 + 1), offline)).reason, 'duration');
  const invalid = wav();
  invalid.bytes.writeUInt32LE(1, 24);
  assert.equal((await prepareQqVoice(invalid, offline)).reason, 'decode');
});

test('QQ SDK uploads native voice with both passive reply targets and returns nested message IDs', async (t) => {
  const requests = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    res.setHeader('content-type', 'application/json');
    if (req.url === '/app/getAppAccessToken') {
      res.end(JSON.stringify({ access_token: 'test-token', expires_in: 3600 }));
      return;
    }
    requests.push({ path: req.url, body: JSON.parse(body) });
    res.end(JSON.stringify(req.url.endsWith('/files')
      ? { file_uuid: 'local', file_info: 'audio-reference', ttl: 0 } : { id: 'voice-message' }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const baseUrl = 'http://127.0.0.1:' + server.address().port;
  const sdk = new QQBot({
    appId: 'voice-test', appSecret: 'test', baseUrl, tokenBaseUrl: baseUrl,
    logger: { error() {}, warn() {}, info() {}, debug() {} },
  });
  t.after(() => sdk.stop());
  for (const [scope, route, targetId] of [['c2c', 'users', 'owner'], ['group', 'groups', 'group']]) {
    const channel = await fixture(t, { sendVoice: sdk.sendVoice.bind(sdk) }, scope);
    const result = await channel.sendMedia(wav(), 'voice', { scope, targetId });
    assert.deepEqual(result, { kind: 'voice', messageId: 'voice-message', scope, targetId });
    assert.equal(requests.length, 2);
    const [upload, reply] = requests.splice(0);
    assert.equal(upload.path, `/v2/${route}/${targetId}/files`);
    assert.equal(upload.body.file_type, 3);
    assert.equal(upload.body.srv_send_msg, false);
    assert.ok(Buffer.from(upload.body.file_data, 'base64').subarray(0, header.length).equals(header));
    assert.equal(reply.path, `/v2/${route}/${targetId}/messages`);
    assert.equal(reply.body.msg_type, 7);
    assert.equal(reply.body.msg_id, 'original');
    assert.equal(reply.body.media.file_info, 'audio-reference');
  }
});

test('QQ voice fallback uses the unchanged file and one passive slot after failed preparation or definite rejection', async (t) => {
  const calls = [];
  const channel = await fixture(t, {
    async sendVoice(recipient) { calls.push(['voice', recipient]); throw new ApiError('unsupported', 415, '/files'); },
    async sendFile(recipient, source, options) { calls.push(['file', recipient, source.buffer, options.fileName]); return { message: { id: 'file' } }; },
  });
  for (const file of [silent, { ...silent, bytes: header }]) {
    const result = await channel.sendMedia(file, 'voice', target);
    assert.equal(result.kind, 'file');
    assert.equal(result.messageId, 'file');
    assert.equal(calls.at(-1)[2], file.bytes);
    assert.equal(calls.at(-1)[3], file.fileName);
  }
  await channel.sendMedia(silent, 'file', target);
  await channel.sendMedia(silent, 'file', target);
  assert.deepEqual(calls.map(([kind]) => kind), ['voice', 'file', 'file', 'file', 'file']);
  assert.ok(calls.every(([, recipient]) => recipient.msgId === 'original'));
});

test('QQ voice does not duplicate uncertain, unauthorized, rate limited, cancelled or dead-bot sends', async (t) => {
  const controller = new AbortController();
  let files = 0;
  let voices = 0;
  let failure;
  const channel = await fixture(t, {
    async sendVoice() {
      voices++;
      if (failure) throw failure;
      controller.abort();
      return new Promise(() => {});
    },
    async sendFile() { files++; },
  });
  for (const error of [new Error('timeout'), ...[401, 403, 408, 429, 500].map(status => new ApiError('error', status, '/messages'))]) {
    failure = error;
    await assert.rejects(channel.sendMedia(silent, 'voice', target));
  }
  failure = null;
  await assert.rejects(channel.sendMedia(silent, 'voice', { ...target, signal: controller.signal }));
  await assert.rejects(channel.sendMedia(silent, 'voice', { ...target, signal: controller.signal }));
  failure = new ApiError('机器人状态异常', 400, '/files');
  await assert.rejects(channel.sendMedia(silent, 'voice', target));
  assert.equal(voices, 8);
  assert.equal(files, 0);
});

test('QQ voice never crosses a gateway change during conversion, rejection or a late invalid-token error', async (t) => {
  let files = 0;
  let pending;
  const channel = await fixture(t, {
    async sendVoice() { return new Promise((_, reject) => { pending = reject; }); },
    async sendFile() { files++; },
  });
  const conversion = channel.sendMedia(silent, 'voice', target);
  const changed = assert.rejects(conversion, /连接已切换/);
  await channel.stop();
  await changed;
  await assert.rejects(channel.sendMedia(silent, 'voice', target), /not connected/);
  await channel.connect();
  for (const message of ['unsupported', '机器人状态异常']) {
    const result = channel.sendMedia(silent, 'voice', target);
    await new Promise(resolve => setImmediate(resolve));
    await channel.stop();
    await channel.connect();
    pending(new ApiError(message, 400, '/files'));
    await assert.rejects(result);
    assert.ok(channel.status.connected);
  }
  assert.equal(files, 0);
});
