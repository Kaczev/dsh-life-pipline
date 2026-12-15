import { outputLimit } from './content.mjs';
import { openArchivedImage, imageHistoryHints } from './image-archive.mjs';
import { openForwardImageById, withForwardFiles } from './forward.mjs';
import { sendMediaParts } from './media.mjs';
import { join } from 'node:path';
import QRCode from './qrcode.mjs';
import { downloadFile } from './files.mjs';
import { historyPage } from './history.mjs';
import { homeDir, ensureHome } from './paths.mjs';
import { dshImAccounts, ownershipWarning } from './env-info.mjs';

/** Paint the login QR into the component directory so the agent can show it. */
async function renderQr(channel, url) {
  try {
    ensureHome();
    const path = join(homeDir(), `qr-${channel}.png`);
    await QRCode.toFile(path, url, { width: 360, margin: 2 });
    return path;
  } catch {
    return '';
  }
}

const textOutput = (description) => ({
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: typeof value?.summary === 'string' ? value.summary : description }],
});

/**
 * Tools the agent uses to talk back into WeChat / QQ and to look at what came
 * through. Registration happens from the component, not from here.
 */
export function createChatTools({ getConfig, update, channels, store, getAttachments = () => null }) {
  return [
    {
      name: 'chat_send',
      description: 'Send text, media or both. Select each target from its notice or chat_history. No default recipient. WeChat is private only. Supply either path or attachmentId per item. Do not blindly retry partial or uncertain sends.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          channel: { type: 'string', enum: ['weixin', 'qq'], description: 'Delivery channel.' },
          text: { type: 'string', description: 'Plain text, including emoji and kaomoji.' },
          media: { type: 'array', maxItems: 8, items: { type: 'object', additionalProperties: false,
            properties: {
              kind: { type: 'string', enum: ['image', 'file'], description: 'Delivery format. GIF bytes are unchanged; playback is unverified.' },
              path: { type: 'string', description: 'Local file path.' },
              attachmentId: { type: 'string', description: 'Received attachment ID to download before sending.' },
            }, required: ['kind'] } },
          scope: { type: 'string', enum: ['c2c', 'group'], description: 'QQ destination. Default: private chat.' },
          targetId: { type: 'string', minLength: 1, description: 'Full WeChat iLink user ID or QQ user/group OpenID, not a public handle or number.' },
          msgId: { type: 'string', description: 'QQ reply ID. Defaults to the latest eligible message for this target. QQ may fall back to proactive delivery.' },
          completed: { type: 'boolean', description: 'Ends the turn on success. Only for the final chat-notice reply with no running or promised work left.' },
        },
        required: ['channel', 'targetId'],
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            sent: { type: 'boolean' },
            channel: { type: 'string' },
            messageIds: { type: 'array', items: { type: 'string' } },
            summary: { type: 'string' },
            recallDelivery: { type: 'object', properties: { channel: { type: 'string' }, targetId: { type: 'string' }, scope: { type: 'string' }, sent: { type: 'boolean' } } },
          },
          required: ['sent', 'channel', 'summary'],
        },
        render: (_args, value) => [{ type: 'text', text: value.summary }],
        presentationMeta: (_args, value) => value.recallDelivery ? { recallDelivery: value.recallDelivery } : {},
      },
      execute: async function send(args, exec) {
        if (typeof args?.targetId !== 'string' || !args.targetId.trim()) throw new Error('targetId is required: explicitly choose the recipient ID');
        if (args.targetId !== args.targetId.trim()) throw new Error('targetId must not contain surrounding whitespace');
        if (args.channel === 'weixin' && args.scope === 'group') throw new Error('WeChat group delivery is not supported');
        if (args.media?.length) return sendMediaParts(args, {
          getConfig, channels, store,
          sendText: send,
        }, exec);
        const text = String(args?.text ?? '');
        if (!text.trim()) throw new Error('text or media is required');
        const channel = args.channel === 'qq' ? 'qq' : 'weixin';
        const config = getConfig();
        const archive = (row) => {
          try { store.appendMessage(row); return ''; }
          catch { return ' 本地归档失败；消息已发送，不要重发。'; }
        };
        if (channel === 'weixin') {
          // The channel reuses the token it last heard on this conversation;
          // passing a stored one here would resurrect a token from an older
          // bot, which the provider accepts and then silently drops.
          const sent = await channels.weixin.sendText(text, { toUserId: args.targetId });
          const archiveWarning = archive({
            channel: 'weixin',
            direction: 'out',
            conversationKind: 'dm',
            conversationId: sent.toUserId,
            senderId: 'self',
            senderName: '鲸鲸',
            text,
            messageIds: sent.messageIds,
          });
          const warning = sent.contextToken
            ? ''
            : '还没有这个会话的上下文凭据，若没收到，先在微信里发一条。';
          if (args?.completed === true) exec?.concludeTurn?.();
          return {
            sent: true,
            channel,
            messageIds: sent.messageIds,
            recallDelivery: { channel, targetId: sent.toUserId || '', scope: 'c2c', sent: true },
            summary: `已通过微信发出 ${text.length} 字${warning ? `（${warning}）` : ''}。${archiveWarning}`,
          };
        }
        const sent = await channels.qq.sendText(text, {
          scope: args?.scope === 'group' ? 'group' : 'c2c',
          targetId: args?.targetId,
          msgId: args?.msgId,
        });
        const archiveWarning = archive({
          channel: 'qq',
          direction: 'out',
          conversationKind: sent.scope === 'group' ? 'group' : 'dm',
          conversationId: sent.targetId,
          senderId: 'self',
          senderName: '鲸鲸',
          text,
          messageIds: sent.messageId ? [sent.messageId] : [],
        });
        if (args?.completed === true) exec?.concludeTurn?.();
        return {
          sent: true,
          channel,
          messageIds: sent.messageId ? [sent.messageId] : [],
          recallDelivery: { channel, targetId: sent.targetId || '', scope: sent.scope, sent: true },
            summary: `已通过 QQ 发出 ${text.length} 字。${archiveWarning}`,
        };
      },
    },
    {
      name: 'chat_download',
      description: 'Inspect archived file metadata or download within the size limit. Neither opens, unpacks nor executes the file.',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: {
          id: { type: 'string', description: 'Attachment ID from a notice or chat_history.' },
          action: { type: 'string', enum: ['inspect', 'download'], description: 'File operation. Default: inspect.' },
          directory: { type: 'string', description: 'Download directory. Default: ~/.dsh/life-chat/downloads.' },
        }, required: ['id'],
      },
      output: textOutput('附件信息。'),
      execute: (args) => downloadFile(args, getConfig()),
    },
    {
      name: 'chat_history',
      description: 'Read archived chats and locate image IDs. Use messageId to expand a message or forward. An image ID overrides other filters.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          channel: { type: 'string', enum: ['weixin', 'qq'], description: 'Channel filter.' },
          keyword: { type: 'string', description: 'Case-insensitive substring.' },
          messageId: { type: 'string', description: 'Archived message or forward ID.' },
          image: { type: 'string', description: 'Image ID, including a forwarded QQ image attachment ID. Not a message ID.' },
          cursor: { type: 'string', description: 'Continuation with the original filters.' },
          limit: { type: 'number', description: 'Rows per page (1–200, default 20), subject to the byte limit.' },
        },
      },
      output: {
        ...textOutput('查无记录。'),
        render: (_args, value) => [{ type: 'text', text: value.summary }, ...(value.attachment ? [{ type: 'image', attachment: value.attachment }] : [])],
      },
      async execute(args, exec) {
        const imageId = typeof args.image === 'string' ? args.image.trim() : args.image;
        if (imageId) {
          const archived = await openArchivedImage(imageId, store.readMessages(), getAttachments(), { signal: exec?.signal, maxBytes: outputLimit(getConfig()) - 512 });
          return archived ?? openForwardImageById(imageId, getAttachments(), { signal: exec?.signal, maxBytes: outputLimit(getConfig()) - 512 });
        }
        const rows = store.readMessages();
        const selected = rows.map(row => {
          const expanded = args.messageId && (row.id === args.messageId || row.messageId === args.messageId) ? withForwardFiles(row) : row;
          const hints = imageHistoryHints(row);
          return hints ? { ...expanded, text: [expanded.text, hints].filter(Boolean).join('\n') } : expanded;
        });
        return historyPage(args, getConfig(), selected);
      },
    },
    {
      name: 'chat_login',
      description: 'Use begin for QR login. Show the link when available. Check status until connected or failed. Use code when WeChat asks, or cancel to stop.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          channel: { type: 'string', enum: ['weixin', 'qq'] },
          action: { type: 'string', enum: ['begin', 'status', 'code', 'cancel'], description: 'Defaults to status.' },
          code: { type: 'string', description: 'WeChat pairing code.' },
        },
        required: ['channel'],
      },
      output: textOutput('等待扫码。'),
      async execute(args) {
        const channel = args.channel === 'qq' ? 'qq' : 'weixin';
        const adapter = channels[channel];
        const action = args.action === '' ? 'status' : args.action ?? 'status';
        if (action === 'begin') {
          const started = await adapter.startLogin();
          const state = adapter.loginState?.() ?? null;
          const qrUrl = started.qrUrl || state?.qrUrl || '';
          const qrImagePath = qrUrl ? await renderQr(channel, qrUrl) : '';
          return {
            state: 'pending',
            qrUrl,
            qrImagePath,
            summary: qrUrl
              ? `请扫码：${qrUrl}${qrImagePath ? `
二维码图片：${qrImagePath}` : ''}`
              : '二维码已开始生成，稍后用 action=status 取链接。',
          };
        }
        if (action === 'code') {
          if (typeof args.code !== 'string' || !args.code.trim()) {
            return { accepted: false, summary: '请输入微信配对码。' };
          }
          const accepted = adapter.submitVerifyCode(args.code);
          return { accepted, summary: accepted ? '配对码已提交。' : '当前没有等待配对码的登录。' };
        }
        if (action === 'cancel') {
          adapter.cancelLogin();
          return { state: 'cancelled', summary: '已取消扫码登录。' };
        }
        const state = adapter.loginState();
        if (!state) return { state: 'idle', summary: '没有进行中的登录。' };
        if (state.state === 'connected' && state.credentials) {
          update((config) => {
            const next = { ...config };
            if (channel === 'weixin') next.weixin = { ...config.weixin, ...state.credentials };
            else next.qq = { ...config.qq, ...state.credentials, ownerOpenId: state.credentials.ownerOpenId ?? config.qq.ownerOpenId };
            return next;
          });
          await adapter.connect();
          return { state: 'connected', summary: `${channel === 'qq' ? 'QQ' : '微信'}已连接。` };
        }
        return {
          state: state.state,
          qrUrl: state.qrUrl ?? '',
          error: state.error ?? '',
          summary: state.qrUrl ? `当前状态 ${state.state}，二维码：${state.qrUrl}` : `当前状态 ${state.state}。`,
        };
      },
    },
    {
      name: 'chat_status',
      description: 'Check connections, receiving session, batching and account conflicts.',
      parameters: { type: 'object', additionalProperties: false, properties: {} },
      output: textOutput(''),
      async execute() {
        const config = getConfig();
        const weixin = channels.weixin.status;
        const qq = channels.qq.status;
        const lines = [
          `微信：${weixin.connected ? '已连接' : (config.weixin.botToken ? '已保存凭据但未连上' : '未接入')}`,
          `QQ：${qq.connected ? '已连接' : (config.qq.appId ? '已保存凭据但未连上' : '未接入')}`,
          `主会话：${config.mainSessionId || '未设置'}`,
          `合并间隔：${config.quietSeconds} 秒，收集窗口：${config.windowSeconds} 秒`,
        ];
        const conflict = ownershipWarning(dshImAccounts(), config);
        if (conflict) lines.push(`冲突：${conflict}`);
        return {
          weixin,
          qq,
          mainSessionId: config.mainSessionId,
          quietSeconds: config.quietSeconds,
          windowSeconds: config.windowSeconds,
          dshImConflict: conflict,
          summary: lines.join('\n'),
        };
      },
    },
  ];
}
