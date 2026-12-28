import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { WeixinChannel } from '../src/weixin/channel.mjs';
import { createWeixinApi } from '../src/weixin/vendor/weixin-api.mjs';

const target = { toUserId: 'owner' };
const video = { fileName: 'clip.mp4', bytes: Buffer.from('weixin-native-video') };
const longText = n => Array.from({ length: n }, (_, i) => String.fromCharCode(65 + i % 26).repeat(1800)).join('');

async function fixture(t, intercept) {
  const config = { weixin: { botToken: 'token', accountId: 'account', ownerUserId: 'owner' } };
  const calls = [], inbound = [], warnings = [];
  let poll;
  const send = kind => async args => {
    const call = { kind, ...args, id: String(calls.length + 1) };
    calls.push(call);
    await intercept?.(call);
    return kind === 'text' ? { providerMessageIds: [call.id] } : { messageId: call.id };
  };
  const api = {
    async notifyStart() {}, async notifyStop() {},
    async getUpdates({ signal }) {
      const next = Promise.withResolvers();
      poll = next.resolve;
      const stop = () => next.resolve({ msgs: [] });
      signal.addEventListener('abort', stop, { once: true });
      try { return await next.promise; }
      finally { signal.removeEventListener('abort', stop); }
    },
    sendText: send('text'), sendVideo: send('video'), sendFile: send('file'), sendImage: send('image'),
  };
  const channel = new WeixinChannel({
    config: () => config, log: { warn: text => warnings.push(text) }, api, onInbound: e => inbound.push(e),
  });
  t.after(() => channel.stop());
  await channel.connect();
  await setImmediate();
  async function receive(id, text, from = 'owner', extra = {}, token = `ctx-${id}`) {
    poll({ msgs: [{ message_type: 1, message_id: id, from_user_id: from, context_token: token,
      item_list: [{ type: 1, text_item: { text }, ...extra }] }] });
    await setImmediate();
    assert.equal(channel.status.connected, true);
  }
  await receive('start', 'hello');
  return { channel, calls, inbound, warnings, config, receive };
}

test('Weixin shares ten slots across media and text, archives only actual deliveries, and resumes once', async t => {
  const { channel, calls, inbound, receive } = await fixture(t);
  const archive = [];
  const result = await channel.sendReply(longText(8), ['image', 'video', 'file'].map(kind => ({ kind, file: video })), {
    ...target, onDelivered: part => archive.push(part),
  });
  assert.deepEqual(calls.slice(0, 3).map(c => c.kind), ['image', 'video', 'file']);
  assert.equal(calls.length, 10);
  assert.equal(calls.every(c => c.contextToken === 'ctx-start'), true);
  assert.match(calls[9].text, /继续/);
  assert.deepEqual(result, { ...target, sentCount: 9, deferredCount: 2, contextToken: true,
    messageIds: calls.slice(0, 9).map(c => c.id) });
  assert.equal(archive.length, 9);
  assert.equal(archive[1].text, '〔video：clip.mp4〕');
  await receive('start', 'hello');
  await receive('other', '继续', 'stranger');
  assert.equal(calls.length, 10);
  await receive('next', '继续');
  assert.deepEqual(calls.slice(10).map(c => [c.text[0], c.contextToken]), [['G', 'ctx-next'], ['H', 'ctx-next']]);
  assert.deepEqual(archive.slice(-2).map(e => e.messageIds), [['11'], ['12']]);
  assert.equal(result.messageIds.length, 9);
  assert.deepEqual(inbound.map(e => e.senderId), ['owner', 'stranger']);
  await receive('again', '继续');
  assert.equal(inbound.at(-1).messageId, 'again');
});

test('different inbound IDs refresh the quota despite token reuse; ID-less messages are not swallowed', async t => {
  const { channel, calls, inbound, receive } = await fixture(t);
  await channel.sendText(longText(11), target);
  await receive(undefined, 'first', 'owner', {}, 'ctx-start');
  await receive(undefined, 'second', 'owner', {}, 'ctx-start');
  assert.deepEqual(inbound.slice(-2).map(e => e.text), ['first', 'second']);
  assert.equal(calls.length, 10);
  await receive('new', '继续', 'owner', {}, 'ctx-start');
  assert.equal(calls.length, 12);
  assert.equal(inbound.length, 3);
});

test('concurrent batches stay FIFO and independent targets do not share quotas; ordinary replies survive', async t => {
  const { channel, calls, inbound, receive } = await fixture(t);
  const replies = await Promise.all(Array.from({ length: 12 }, (_, i) => channel.sendText(String(i), target)));
  assert.equal(replies.reduce((n, x) => n + x.sentCount, 0), 9);
  assert.equal(replies.reduce((n, x) => n + x.deferredCount, 0), 3);
  const other = await channel.sendMedia(video, 'video', { targetId: 'other' });
  assert.deepEqual(other.messageIds, ['11']);
  assert.equal(calls[10].toUserId, 'other');
  await receive('reply', '好的');
  assert.equal(inbound.at(-1).text, '好的');
  assert.deepEqual(calls.slice(11).map(c => c.text), ['9', '10', '11']);
  await channel.sendText(longText(9), target);
  await receive('quote', '继续', 'owner', { ref_msg: { title: 'quoted' } });
  assert.equal(inbound.at(-1).messageId, 'quote');
});

test('inbound continuation during the notice itself resets the live drain without duplicate output', async t => {
  const gate = Promise.withResolvers();
  const { channel, calls, inbound, receive } = await fixture(t, call => call.id === '10' ? gate.promise : undefined);
  const sending = channel.sendText(longText(11), target);
  await setImmediate();
  assert.equal(calls.length, 10);
  await receive('next', '继续发');
  assert.equal(inbound.length, 1);
  gate.resolve();
  const result = await sending;
  assert.equal(result.sentCount, 11);
  assert.equal(result.deferredCount, 0);
  assert.deepEqual(calls.slice(10).map(c => c.contextToken), ['ctx-next', 'ctx-next']);
  await receive('later', '继续');
  assert.equal(inbound.length, 2);
});

test('rebind discards deferred media even when the bot token did not change', async t => {
  const { channel, config, calls, receive } = await fixture(t);
  const sent = await channel.sendText(longText(10), target);
  assert.equal(sent.sentCount, 10);
  assert.equal((await channel.sendMedia(video, 'video', { targetId: 'owner' })).deferredCount, 1);
  config.weixin.accountId = 'replacement';
  await channel.connect();
  await setImmediate();
  await receive('changed', 'new account');
  assert.equal(calls.length, 10);
  await channel.sendText('new', target);
  assert.equal(calls.at(-1).contextToken, 'ctx-changed');
});

test('pending limit rejects the entire excess batch without disturbing the existing queue', async t => {
  const { channel, calls, receive } = await fixture(t);
  await channel.sendText(longText(10), target);
  await channel.sendText('kept', target);
  await assert.rejects(channel.sendText(longText(256), target), /缓存已满/);
  await assert.rejects(channel.sendMedia({ fileName: 'large', bytes: { byteLength: 64 * 1024 ** 2 } }, 'file', { targetId: 'owner' }), /缓存已满/);
  await receive('resume', 'ok');
  assert.deepEqual(calls.slice(10).map(c => c.text), ['kept']);
});

test('abort before admission rejects; abort after deferral removes only that batch and returns capacity', async t => {
  const { channel, calls, receive } = await fixture(t);
  await assert.rejects(channel.sendReply('cancelled', [], { ...target, signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.equal(calls.length, 0);
  await channel.sendText(longText(10), target);
  await channel.sendText('kept', target);
  const controller = new AbortController();
  const deferred = await channel.sendReply(longText(255), [], { ...target, signal: controller.signal });
  assert.equal(deferred.deferredCount, 255);
  controller.abort();
  await channel.sendText('later', target);
  await receive('after-cancel', 'next');
  assert.deepEqual(calls.slice(10).map(c => c.text), ['kept', 'later']);
});

test('abort in flight preserves confirmed IDs, marks uncertainty, and never replays the cancelled tail', async t => {
  const { channel, calls, receive } = await fixture(t, c => {
    if (c.id === '2') return new Promise((_, reject) => {
      c.signal.addEventListener('abort', () => reject(c.signal.reason), { once: true });
    });
  });
  const controller = new AbortController();
  const sending = channel.sendReply(longText(3), [], { ...target, signal: controller.signal });
  await setImmediate();
  assert.equal(calls.length, 2);
  const later = channel.sendText('later', target);
  controller.abort();
  assert.equal(calls[1].signal.aborted, true);
  const result = await sending;
  assert.match(result.error, /取消.*结果未知/);
  assert.deepEqual(result.messageIds, ['1']);
  assert.equal(result.deferredCount, 0);
  assert.deepEqual((await later).messageIds, ['3']);
  await receive('after-cancel', 'next');
  assert.equal(calls.length, 3);
});

test('a failed deferred batch gives feedback, does not retry, and lets later batches through', async t => {
  const { channel, calls, warnings, receive } = await fixture(t, c => {
    if (c.id === '11') throw new Error('uncertain');
  });
  await channel.sendText(longText(11), target);
  await channel.sendText('new', target);
  await receive('after', '继续');
  assert.match(warnings.at(-1), /续发失败/);
  assert.match(calls[11].text, /续发失败/);
  assert.equal(calls[12].text, 'new');
  await receive('another', 'hello');
  assert.equal(calls.length, 13);
});

test('partial failures keep confirmed IDs and do not confuse a send refusal with disconnection', async t => {
  const { channel, calls } = await fixture(t, c => { if (c.id === '2') throw new Error('refused'); });
  const result = await channel.sendReply(longText(3), [], { ...target, onDelivered() { throw new Error('archive'); } });
  assert.deepEqual(result, { ...target, messageIds: ['1'], sentCount: 1, deferredCount: 0,
    error: 'refused', contextToken: true, archiveFailed: true });
  assert.equal(calls.length, 2);
  assert.equal(channel.status.connected, true);
});

test('split Unicode text stays within the iLink limit without breaking a surrogate pair', async t => {
  const { channel, calls } = await fixture(t);
  const text = 'x'.repeat(1799) + '🌙'.repeat(1801);
  await channel.sendText(text, target);
  assert.ok(calls.every(c => c.text.isWellFormed() && c.text.length <= 1800));
  assert.equal(calls.map(c => c.text).join(''), text);
});

test('native video uses iLink media_type 2 and type 5 with the plaintext digest and encrypted size', async () => {
  let ticket, message, encryptedSize = 0;
  const api = createWeixinApi({ fetchImpl: async (url, init) => {
    if (url.pathname.endsWith('/getuploadurl')) {
      ticket = JSON.parse(init.body);
      return Response.json({ ret: 0, upload_full_url: 'https://novac2c.cdn.weixin.qq.com/c2c/upload?ticket=video' });
    }
    if (url.pathname === '/c2c/upload') {
      for await (const chunk of init.body) encryptedSize += chunk.byteLength;
      return new Response(null, { headers: { 'x-encrypted-param': 'video-download' } });
    }
    message = JSON.parse(init.body).msg;
    return Response.json({ ret: 0 });
  } });
  const result = await api.sendVideo({ ...target, file: video, baseUrl: 'https://ilinkai.weixin.qq.com/', token: 'test', contextToken: 'ctx' });
  assert.equal(ticket.media_type, 2);
  assert.equal(message.context_token, 'ctx');
  assert.equal(message.client_id, result.messageId);
  assert.equal(message.item_list[0].type, 5);
  const item = message.item_list[0].video_item;
  assert.equal(item.media.encrypt_query_param, 'video-download');
  assert.equal(item.video_size, encryptedSize);
  assert.equal(encryptedSize, 32);
  assert.equal(item.video_md5, '96860712a1430e2374ea3eacdb2ba257');
});
