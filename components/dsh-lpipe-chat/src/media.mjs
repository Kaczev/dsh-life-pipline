import { readFileSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { downloadFile } from './files.mjs';
import { parseBytes, DEFAULT_DOWNLOAD_BYTES } from './content.mjs';

function archiveWeixin(store) {
  // The outbox can outlive the tool call. Retain only the store, never the turn or its media.
  return ({ toUserId, text, messageIds }) => store.appendMessage({
    channel: 'weixin', direction: 'out', conversationKind: 'dm', conversationId: toUserId,
    senderId: 'self', senderName: '鲸鲸', text, messageIds,
  });
}

async function sendWeixin(args, prepared, transport, store, exec) {
  const channel = 'weixin';
  // Only this connection knows the current conversation token. Never replay one from history.
  const result = await transport.sendReply(String(args.text ?? ''), prepared, {
    toUserId: args.targetId, onDelivered: archiveWeixin(store), signal: exec?.signal,
  });
  const { sentCount, deferredCount, error, messageIds, toUserId } = result;
  const sent = sentCount > 0 && !deferredCount && !error;
  const summary = [`微信已发出 ${sentCount} 段。`];
  if (deferredCount) summary.push(`${deferredCount} 段暂存在内存，等对方下次发消息自动续发，请勿重发。`);
  if (error) summary.push(`发送中断：${error}。不要重复发送已发或结果不明的内容。`);
  if (!result.contextToken) summary.push('还没有这个会话的上下文凭据，若没收到，先在微信里发一条。');
  if (result.archiveFailed) summary.push('本地归档失败；不要重发。');
  if (sent && args.completed === true) exec?.concludeTurn?.();
  return {
    sent, channel, messageIds, deferredCount, summary: summary.join(''),
    ...(sentCount ? { recallDelivery: { channel, targetId: toUserId, scope: 'c2c', sent: true } } : {}),
  };
}

export async function sendMediaParts(args, { getConfig, channels, store, sendText }, exec) {
  const prepared = [];
  const media = args.media ?? [];
  if (!Array.isArray(media) || media.length > 8) throw new Error('每次最多发送 8 个媒体。');
  for (const item of media) {
    if (item.kind === 'sticker') throw new Error('原生表情发送不受上游支持，不会静默改为图片。');
    if (!['image', 'file', 'video', 'voice'].includes(item.kind)) throw new Error('不支持的媒体格式。');
    if (item.kind === 'video' && args.channel !== 'weixin') throw new Error('原生视频仅限微信，QQ 请用 file。');
    if (item.kind === 'voice' && args.channel !== 'qq') throw new Error('原生语音仅限 QQ，微信请用 file。');
    if (!!item.path === !!item.attachmentId) throw new Error('每个媒体须且仅须提供 path 或 attachmentId。');
  }
  for (const item of media) {
    exec?.signal?.throwIfAborted();
    const path = item.path || (await downloadFile({ id: item.attachmentId, action: 'download' }, getConfig())).path;
    const size = statSync(path).size;
    if (size > parseBytes(getConfig().downloadBytes ?? DEFAULT_DOWNLOAD_BYTES)) throw new Error('发送文件超过大小上限');
    prepared.push({ kind: item.kind, file: { bytes: readFileSync(path), fileName: basename(path) } });
  }
  exec?.signal?.throwIfAborted();
  if (args.channel === 'weixin') return sendWeixin(args, prepared, channels.weixin, store, exec);
  const results = []; const ids = []; const channel = args.channel; let recallDelivery;
  const options = { scope: args.scope || 'c2c', targetId: args.targetId, msgId: args.msgId, signal: exec?.signal };
  const parts = [
    ...prepared.map((part, index) => ({ type: 'media', ...part, index })),
    ...(String(args.text ?? '').trim() ? [{ type: 'text' }] : []),
  ];
  for (const part of parts) {
    if (part.type === 'text') {
      try {
        const sent = await sendText({ ...args, media: undefined, completed: false }, exec);
        recallDelivery = sent.recallDelivery;
        results.push('文字：已发送'); ids.push(...(sent.messageIds || []));
      } catch (error) {
        results.push(`文字失败或结果未知：${error.message}；不自动重试`);
        return { sent: false, channel, messageIds: ids, ...(recallDelivery ? { recallDelivery } : {}), summary: results.join('\n') };
      }
      continue;
    }
    const { kind, file } = part;
    try {
      const sent = await channels[channel].sendMedia(file, kind, options);
      const targetId = sent.toUserId || sent.targetId || args.targetId;
      const scope = sent.scope || options.scope;
      recallDelivery = { channel, targetId, scope, sent: true };
      const partIds = sent.messageIds || (sent.messageId ? [sent.messageId] : []);
      ids.push(...partIds);
      const actual = sent.kind ?? kind;
      const note = kind === 'voice' ? (actual === 'voice' ? '（语音）' : '（已改发原文件）') : kind === 'image' ? '（动画呈现未验证）' : '';
      results.push(`${file.fileName}：已发送${note}`);
      try { store.appendMessage({ channel, direction: 'out', conversationKind: scope === 'group' ? 'group' : 'dm', conversationId: targetId, senderId: 'self', text: `〔${actual}：${file.fileName}〕`, messageIds: partIds }); }
      catch { results.push('本地归档失败；媒体已发送，不要重发。'); }
    } catch (error) {
      results.push(`${file.fileName}：失败或结果未知：${error.message}；后续未发送，不自动重试`);
      return { sent: false, channel, messageIds: ids, ...(recallDelivery ? { recallDelivery } : {}), summary: results.join('\n') };
    }
  }
  if (args.completed === true) exec?.concludeTurn?.();
  return { sent: true, channel, messageIds: ids, ...(recallDelivery ? { recallDelivery } : {}), summary: results.join('\n') };
}
