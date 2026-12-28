import { randomUUID } from 'node:crypto';
import { registerFile } from '../files.mjs';
import {
  WEIXIN_QR_BASE_URL,
  createWeixinApi,
  extractWeixinImages,
  extractWeixinText,
  weixinMessageId,
} from './vendor/weixin-api.mjs';
import { WeixinReplyOutbox } from './reply-outbox.mjs';
import { MAX_IMAGE_BYTES, toInboundImage } from '../images.mjs';

const defaultApi = createWeixinApi();
const TERMINAL = new Set(['connected', 'failed', 'expired', 'cancelled']);
const LOGIN_POLL_MS = 2_000;
const LOGIN_TTL_MS = 5 * 60_000;

function sameAccount(a, b) {
  return a?.botToken === b.botToken && a.baseUrl === b.baseUrl
    && a.accountId === b.accountId && a.ownerUserId === b.ownerUserId;
}

/** Direct iLink transport. No conversation state crosses account changes. */
export class WeixinChannel {
  #api;
  #fetchImpl;
  #config;
  #log;
  #onInbound;
  #running = null;
  #runningCredentials = null;
  #login = null;
  #status = { connected: false, accountId: '', ownerUserId: '', lastError: '' };
  #outbox;
  #outboxCredentials;

  constructor({ config, onInbound, log, api = defaultApi, fetchImpl = fetch }) {
    this.#api = api;
    this.#config = config;
    this.#log = log;
    this.#onInbound = onInbound;
    this.#fetchImpl = fetchImpl;
  }

  get status() {
    return { ...this.#status, channel: 'weixin' };
  }

  #credentials() {
    const weixin = this.#config().weixin ?? {};
    return {
      botToken: weixin.botToken ?? '',
      accountId: weixin.accountId ?? '',
      ownerUserId: weixin.ownerUserId ?? '',
      baseUrl: weixin.baseUrl || WEIXIN_QR_BASE_URL,
    };
  }

  /** True once a scan has produced usable credentials. */
  get configured() {
    const { botToken, ownerUserId } = this.#credentials();
    return Boolean(botToken && ownerUserId);
  }

  async connect() {
    if (!this.configured) return false;
    const credentials = this.#credentials();
    const { botToken, baseUrl } = credentials;
    if (this.#running) {
      const previous = this.#runningCredentials;
      if (this.#status.connected && sameAccount(previous, credentials)) return true;
      await this.stop();
    }
    this.#replies(credentials);
    const controller = new AbortController();
    this.#running = controller;
    this.#runningCredentials = credentials;
    this.#status = { ...this.#status, connected: false, lastError: '' };
    void this.#loop({ botToken, baseUrl, controller });
    return true;
  }

  async #loop({ botToken, baseUrl, controller }) {
    const signal = controller.signal;
    let cursor = '';
    try {
      // The announce call is the first place a revoked token shows up. Swallow
      // it and the loop below would keep polling happily, so a refused token is
      // reported as "not connected" instead of a green light.
      const startError = await this.#api
        .notifyStart({ baseUrl, token: botToken, signal })
        .then(() => '', (error) => String(error?.message ?? error));
      if (signal.aborted) return;
      if (startError) {
        this.#status = { ...this.#status, connected: false, lastError: startError };
        this.#log.warn?.(`[life-chat] weixin notifyStart failed: ${startError}`);
        return;
      }
      this.#status = { ...this.#status, connected: true, lastError: '' };
      while (!signal.aborted) {
        let update;
        try {
          update = await this.#api.getUpdates({ baseUrl, token: botToken, getUpdatesBuf: cursor, signal });
        } catch (error) {
          if (signal.aborted) break;
          this.#status = { ...this.#status, connected: false, lastError: String(error?.message ?? error) };
          this.#log.warn?.(`[life-chat] weixin getUpdates failed: ${error?.message ?? error}`);
          await sleep(2_000, signal);
          continue;
        }
        if (signal.aborted) break;
        if (!this.#status.connected) {
          this.#status = { ...this.#status, connected: true, lastError: '' };
        }
        if (typeof update?.get_updates_buf === 'string' && update.get_updates_buf) {
          cursor = update.get_updates_buf;
        }
        for (const message of update?.msgs ?? []) {
          // Sequential on purpose: two pictures from the same conversation must
          // reach the session in the order he sent them.
          await this.#accept(message, signal);
        }
      }
    } catch (error) {
      if (!signal.aborted) {
        this.#status = { ...this.#status, connected: false, lastError: String(error?.message ?? error) };
        this.#log.warn?.(`[life-chat] weixin loop stopped: ${error?.message ?? error}`);
      }
    } finally {
      // Only the current run may write the final state: a stop() followed by a
      // new connect() must not be clobbered by the loop that is on its way out.
      if (this.#running === controller) {
        this.#running = null;
        this.#status = { ...this.#status, connected: false };
      }
    }
  }

  async #accept(message, signal) {
    if (!message || message.message_type === 2) return;
    const text = (extractWeixinText(message) ?? '').trim();
    const senderId = String(message.from_user_id ?? '').trim();
    // A picture on its own is a message too; only a message with neither is
    // nothing we can act on.
    const images = await this.#imagesOf(message, signal);
    const fileItems = (message.item_list ?? []).filter((item) => item.file_item);
    if ((!text && images.length === 0 && fileItems.length === 0) || !senderId) return;
    const credentials = this.#credentials();
    if (signal.aborted || !sameAccount(this.#runningCredentials, credentials)) return;
    const { ownerUserId } = credentials;
    if (this.#config().ownerOnly) {
      // An unknown owner is not permission to accept everyone.
      if (!ownerUserId) {
        this.#log.warn?.('[life-chat] weixin: ownerOnly is on but no owner id is set; message dropped');
        return;
      }
      if (senderId !== ownerUserId) {
        this.#log.info?.(`[life-chat] weixin: dropped a message that is not from the owner`);
        return;
      }
    }
    const contextToken = String(message.context_token ?? '').trim();
    const messageId = weixinMessageId(message);
    const plainText = message.item_list?.length === 1 && message.item_list[0].text_item
      && !message.item_list[0].ref_msg ? text : '';
    if (!this.#replies(credentials).receive(senderId, contextToken, messageId, plainText)) return;
    this.#onInbound({
      channel: 'weixin',
      channelLabel: '微信',
      conversationKind: 'dm',
      conversationId: senderId,
      senderId,
      senderName: '',
      text,
      files: fileItems.map((item) => registerFile('weixin', item.file_item)),
      images,
      at: new Date(Number(message.create_time_ms) || Date.now()).toISOString(),
      messageId,
      contextToken: String(message.context_token ?? ''),
    });
  }

  /**
   * Decrypt and bound the pictures in one inbound message. A failure on one
   * image drops that image and is reported, never the message around it.
   */
  #imagesOf(message, signal) {
    return (message?.item_list ?? []).filter(item => item.image_item).map((item, index) => ({ name: index ? `image-${index + 1}` : 'image', remote: { channel: 'weixin', imageItem: item.image_item } }));
  }

  #replies(credentials) {
    if (this.#outbox && sameAccount(this.#outboxCredentials, credentials)) return this.#outbox;
    this.#outbox?.close();
    this.#outboxCredentials = credentials;
    const { botToken, baseUrl } = credentials;
    const outbox = new WeixinReplyOutbox({
      warn: reason => {
        if (this.#outbox !== outbox) return;
        this.#status = { ...this.#status, lastError: reason };
        this.#log.warn?.(`[life-chat] ${reason}`);
      },
      deliver: async ({ kind, text, file }, toUserId, contextToken, signal) => {
        signal.throwIfAborted();
        if (!sameAccount(credentials, this.#credentials())) throw new Error('微信账号已变更，发送已取消。');
        const method = { image: 'sendImage', video: 'sendVideo', file: 'sendFile', text: 'sendText' }[kind];
        try {
          const result = await this.#api[method]({
            baseUrl, token: botToken, toUserId, contextToken, signal,
            ...(kind === 'text' ? { text } : { file }),
          });
          return result?.providerMessageIds ?? (result?.messageId ? [result.messageId] : []);
        } catch (error) {
          if (signal.aborted || this.#outbox !== outbox) throw error;
          const raw = String(error?.message ?? error);
          const reason = contextToken ? raw : `${raw}（没有可用的 context_token，请让对方先在微信里发一条。）`;
          // A send-level quota refusal doesn't prove that polling is broken.
          const disconnected = error?.code === 'stale-token' || String(error?.providerCode) === '-14'
            || (!contextToken && kind === 'text' && !error?.code);
          this.#status = { ...this.#status, ...(disconnected ? { connected: false } : {}), lastError: reason };
          throw new Error(reason, { cause: error });
        }
      },
    });
    this.#outbox = outbox;
    return outbox;
  }

  async sendReply(text, media, options = {}) {
    const { toUserId } = options;
    if (typeof toUserId !== 'string' || !toUserId.trim() || toUserId !== toUserId.trim()) throw new Error('WeChat toUserId is required');
    const credentials = this.#credentials();
    if (!credentials.botToken) throw new Error('WeChat is not connected yet');
    return this.#replies(credentials).send(text, media, options);
  }

  async sendMedia(file, kind, { targetId, ...options } = {}) {
    if (typeof targetId !== 'string' || !targetId.trim() || targetId !== targetId.trim()) throw new Error('WeChat targetId is required');
    const result = await this.sendReply('', [{ file, kind }], { ...options, toUserId: targetId });
    if (result.error) throw new Error(result.error);
    return result;
  }

  async sendText(text, options) {
    const result = await this.sendReply(text, [], options);
    if (result.error) throw new Error(result.error);
    return result;
  }

  /** Begin a scan-to-connect attempt; resolves with the QR payload for the UI. */
  async startLogin() {
    if (this.#login && !TERMINAL.has(this.#login.state)) {
      throw new Error('a WeChat login attempt is already running');
    }
    this.cancelLogin();
    const { qrcode, qrcodeUrl } = await this.#api.beginLogin();
    const attempt = {
      id: randomUUID(),
      qrcode,
      qrUrl: qrcodeUrl,
      state: 'pending',
      error: '',
      expiresAt: Date.now() + LOGIN_TTL_MS,
      controller: new AbortController(),
      pendingVerifyCode: null,
    };
    this.#login = attempt;
    void this.#pollLogin(attempt);
    return { attemptId: attempt.id, qrUrl: attempt.qrUrl, expiresAt: attempt.expiresAt };
  }

  async #pollLogin(attempt) {
    const { controller } = attempt;
    try {
      while (!controller.signal.aborted && Date.now() < attempt.expiresAt) {
        if (attempt.state === 'needs_verification' && !attempt.pendingVerifyCode) {
          await new Promise((resolve) => {
            attempt.verifyResolve = resolve;
            controller.signal.addEventListener('abort', resolve, { once: true });
          });
          if (controller.signal.aborted) break;
        }
        let response;
        try {
          response = await this.#api.pollLogin({
            qrcode: attempt.qrcode,
            baseUrl: WEIXIN_QR_BASE_URL,
            verifyCode: attempt.pendingVerifyCode ?? undefined,
            signal: controller.signal,
          });
        } catch (error) {
          if (controller.signal.aborted) break;
          await sleep(LOGIN_POLL_MS, controller.signal);
          continue;
        }
        attempt.pendingVerifyCode = null;
        const status = response?.status;
        if (status === 'wait') attempt.state = 'pending';
        else if (status === 'scaned') attempt.state = 'scanned';
        else if (status === 'need_verifycode') attempt.state = 'needs_verification';
        else if (status === 'verify_code_blocked') {
          attempt.state = 'failed';
          attempt.error = '配对码多次错误，请重新生成二维码。';
          break;
        } else if (status === 'expired') {
          attempt.state = 'expired';
          attempt.error = '二维码已过期，请重新生成。';
          break;
        } else if (status === 'scaned_but_redirect') {
          attempt.state = 'scanned';
        } else if (status === 'binded_redirect') {
          attempt.state = 'failed';
          attempt.error = '该微信账号已绑定过，但本机没有保存凭据。';
          break;
        } else if (status === 'confirmed') {
          const token = String(response.bot_token ?? '').trim();
          const accountId = String(response.ilink_bot_id ?? '').trim();
          const ownerUserId = String(response.ilink_user_id ?? '').trim();
          if (!token || !accountId || !ownerUserId) {
            attempt.state = 'failed';
            attempt.error = '微信授权成功，但返回的账号凭据不完整。';
            break;
          }
          attempt.state = 'connected';
          attempt.credentials = {
            botToken: token,
            accountId,
            ownerUserId,
            baseUrl: normalizeBaseUrl(response.baseurl) ?? WEIXIN_QR_BASE_URL,
          };
          break;
        }
        await sleep(LOGIN_POLL_MS, controller.signal);
      }
      if (attempt.state !== 'connected' && !controller.signal.aborted) {
        attempt.state = 'expired';
        attempt.error = attempt.error || '二维码已过期，请重新生成。';
      }
    } finally {
      attempt.verifyResolve = null;
    }
  }

  submitVerifyCode(code) {
    const attempt = this.#login;
    if (!attempt || attempt.state !== 'needs_verification') return false;
    attempt.pendingVerifyCode = String(code ?? '').trim();
    attempt.verifyResolve?.();
    attempt.verifyResolve = null;
    return true;
  }

  cancelLogin() {
    const attempt = this.#login;
    if (!attempt) return false;
    attempt.controller.abort();
    if (attempt.state !== 'connected') attempt.state = 'cancelled';
    this.#login = null;
    return true;
  }

  /** Read the login state without consuming it; the page polls this often. */
  peekLoginState() {
    const attempt = this.#login;
    if (!attempt) return null;
    return {
      attemptId: attempt.id,
      state: attempt.state,
      qrUrl: attempt.qrUrl,
      error: attempt.error,
      expiresAt: attempt.expiresAt,
    };
  }

  /** Ask the login poller for its current state; clears it once finished. */
  loginState() {
    const attempt = this.#login;
    if (!attempt) return null;
    const snapshot = {
      attemptId: attempt.id,
      state: attempt.state,
      qrUrl: attempt.qrUrl,
      error: attempt.error,
      expiresAt: attempt.expiresAt,
    };
    if (attempt.state === 'connected') {
      this.#login = null;
      snapshot.credentials = attempt.credentials;
    } else if (['failed', 'expired', 'cancelled'].includes(attempt.state)) {
      this.#login = null;
    }
    return snapshot;
  }

  async stop() {
    this.cancelLogin();
    this.#outbox?.close();
    this.#outbox = null;
    this.#outboxCredentials = null;
    const running = this.#running;
    const credentials = this.#runningCredentials;
    this.#running = null;
    this.#runningCredentials = null;
    if (!running) return;
    running.abort();
    this.#status = { ...this.#status, connected: false };
    const { botToken, baseUrl } = credentials ?? {};
    if (botToken) {
      await this.#api.notifyStop({ baseUrl, token: botToken }).catch(() => {});
    }
  }
}

function normalizeBaseUrl(value) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  try {
    const url = new URL(text);
    if (url.protocol !== 'https:') return null;
    const href = url.href.endsWith('/') ? url.href : `${url.href}/`;
    return href;
  } catch {
    return null;
  }
}

function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}

/**
 * Download and decrypt the pictures of one inbound WeChat message.
 * @param {object} message - one iLink message.
 * @param {{ fetchImpl?: typeof fetch, log?: object, signal?: AbortSignal }} [options]
 * @returns {Promise<Array<{ name: string, mediaType: string, data: Uint8Array }>>} decoded images, in message order.
 */
export async function weixinInboundImages(message, { fetchImpl = fetch, log = null, signal } = {}) {
  const items = extractWeixinImages(message, { fetchImpl });
  const images = [];
  for (const item of items) {
    try {
      const bytes = await item.load({ signal, maxBytes: MAX_IMAGE_BYTES });
      const image = toInboundImage(bytes, { name: item.name });
      if (image) images.push(image);
      else log?.warn?.('[life-chat] weixin: dropped an inbound image in an unsupported format');
    } catch (error) {
      log?.warn?.(`[life-chat] weixin: inbound image failed: ${error?.message ?? error}`);
    }
  }
  return images;
}
