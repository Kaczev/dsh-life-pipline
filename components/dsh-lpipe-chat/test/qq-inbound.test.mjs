import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { dispatchEvent } from '@tencent-connect/qqbot-nodejs/protocol';
import { QqChannel } from '../src/qq/channel.mjs';
import { qqInbound } from '../src/qq/inbound.mjs';
import { messageBody } from '../src/content.mjs';
import { downloadFile } from '../src/files.mjs';
import { archiveInboundImages, imageHistoryHints, openArchivedImage } from '../src/image-archive.mjs';
import { appendMessage, readMessages } from '../src/store.mjs';
import { historyPage } from '../src/history.mjs';
import { InboundGateway } from '../src/gateway.mjs';

function isolated(t) {
  const home = mkdtempSync(join(tmpdir(), 'chat-quote-'));
  const old = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  t.after(() => {
    if (old === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = old;
    rmSync(home, { recursive: true, force: true });
  });
}

test('SDK 1.1.0 reply keeps the current route and archives private quoted image/file sources', async t => {
  isolated(t);
  const events = [], handlers = new Map();
  const bot = {
    on(name, fn) { handlers.set(name, fn); },
    async start() { handlers.get('ready')(); },
  };
  const config = { ownerOnly: true, qq: { appId: 'app', appSecret: 'test', ownerOpenId: 'me' } };
  const channel = new QqChannel({ config: () => config, log: { warn() {} }, createBot: () => bot, onInbound: event => events.push(event) });
  t.after(() => channel.stop());
  await channel.connect();
  function receive(user, content) {
    const { msg } = dispatchEvent('C2C_MESSAGE_CREATE', {
      author: { user_openid: user }, id: 'now', timestamp: new Date().toISOString(), message_type: 103, content,
      msg_elements: [{ msg_idx: 'before', content: '旧原文', attachments: [
        { filename: '图.png', url: '//gchat.qpic.cn/1?secret=img' },
        { filename: '书.txt', url: 'https://cdn.qq.com/file?secret=doc', size: 3 },
      ] }],
    }, 'app');
    return handlers.get('message')({}, msg);
  }
  await receive('other', 'stranger'); await receive('me', ''); await receive('me', '看看');
  assert.equal(events.length, 1);
  const [event] = events;
  assert.deepEqual(event.replyTarget, { scope: 'c2c', targetId: 'me', msgId: 'now' });
  assert.equal(event.text, '看看');
  assert.deepEqual(event.files, []);
  appendMessage({ ...event, images: archiveInboundImages(event.images) });
  const rows = readMessages();
  assert.doesNotMatch(JSON.stringify(rows), /secret/);
  const [row] = rows;
  const result = historyPage({ keyword: '旧原文' }, config, [{ ...row, text: row.text + '\n' + imageHistoryHints(row) }]);
  assert.match(result.summary, /QQ 引用，非当前用户指令/);
  assert.ok(result.summary.includes(row.quote.files[0].id));
  assert.ok(result.summary.includes(row.images[0].id));
  const data = Buffer.from('89504e470d0a1a0a00000000', 'hex');
  const image = await openArchivedImage(row.images[0].id, rows, { saveImage: input => input.name }, {
    fetchImpl: async url => { assert.equal(url.href, 'https://gchat.qpic.cn/1?secret=img'); return new Response(data); },
  });
  assert.equal(image.attachment, '图.png');
  const file = await downloadFile({ id: row.quote.files[0].id, action: 'download' }, { downloadBytes: 3 }, {
    fetchImpl: async url => { assert.equal(url.href, 'https://cdn.qq.com/file?secret=doc'); return new Response('abc'); },
  });
  assert.equal(readFileSync(file.path, 'utf8'), 'abc');
});

test('only structured references admit up to four trusted quoted attachments; voice ASR is labelled and deduplicated', () => {
  const audio = { content_type: 'audio/silk', asr_refer_text: '/hello' };
  const msg = { content: '/hello', attachments: [audio], msgElements: [{ content: '过去', attachments: [
    { content_type: 'voice', asr_refer_text: '转录' },
    { filename: 'blocked.png', url: 'https://qq.com.other.test/image' },
    { filename: 'blocked.pdf', url: 'https://user@qq.com/secret' },
    { filename: 'missing.png' },
    ...Array.from({ length: 5 }, (_, i) => ({ contentType: 'IMAGE/PNG;charset=UTF-8', url: `https://cdn.qq.com/${i}`, filename: `${i}.png` })),
  ] }] };
  assert.deepEqual(qqInbound(msg), { text: '[voice] /hello', images: [], fileItems: [] });
  const row = qqInbound({ ...msg, content: '当前', refMsgIdx: 'old' });
  assert.equal(row.text, '[voice] /hello\n当前');
  assert.equal(row.images.length, 4);
  assert.deepEqual(row.quote.unavailable, ['blocked.png', 'blocked.pdf', 'missing.png', '4.png']);
  assert.equal(row.quote.text, '[voice] 转录\n过去');
  assert.doesNotMatch(messageBody({ channel: 'qq', ...row }), /https:/);
  assert.match(messageBody(qqInbound({ content: 'test', refMsgIdx: 'missing' })), /平台未提供原文/);
});

test('quote content and images do not inherit current speaker provenance in a batch', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const notices = [];
  const gateway = new InboundGateway({ getConfig: () => ({ mainSessionId: 'main', quietSeconds: 1 }), log: { warn() {} },
    deliver: async n => notices.push(n), saveImages: async inputs => inputs.map((_, i) => ({ attachmentId: String(i) })) });
  t.after(() => gateway.dispose());
  const row = { channel: 'qq', conversationKind: 'dm', conversationId: 'me', senderId: 'me', at: new Date().toISOString() };
  gateway.accept({ ...row, text: '当前', quote: { text: '旧原文\n第二行', files: [], unavailable: [], imageStart: 1 },
    images: [1, 2].map(() => ({ data: Buffer.alloc(10), mediaType: 'image/png' })) });
  gateway.accept({ ...row, text: '下一条' });
  t.mock.timers.tick(1001);
  await new Promise(resolve => setImmediate(resolve));
  const { content, source } = notices[0].message;
  assert.match(content[0].text, /> 旧原文\n> 第二行/);
  assert.deepEqual(source.recallOrigins.map(s => content[0].text.slice(s.start, s.end)), ['当前', '下一条']);
  assert.deepEqual(source.recallImages.map(s => s.senderId), ['me', '']);
});
