// Adapted from dsh-im's Weixin reply outbox (MIT). A route owns exactly one
// drain, even if a fresh inbound token arrives during an upload or a notice.
import { DEFAULT_WEIXIN_MAX_MESSAGE_CHARS as LIMIT, splitWeixinText } from './vendor/weixin-api.mjs';

const QUOTA = 10;
const MAX_ROUTES = 1024;
const MAX_PENDING = 256;
const MAX_BYTES = 64 * 1024 ** 2;
const CONTINUE = /^(?:继续|继续发|接着发)[\s。！!~～]*$/u;

function plan(text, media) {
  const parts = media.map(({ kind, file }) => {
    if (!['image', 'file', 'video'].includes(kind)) throw new Error('微信仅支持 image、file 或 video。');
    return { kind, file, text: `〔${kind}：${file.fileName}〕` };
  });
  // The protocol slices UTF-16 strings. Join a split surrogate pair before
  // sending so the two halves don't arrive as replacement characters.
  let carry = '';
  for (const piece of splitWeixinText(String(text ?? '').trim())) {
    const joined = carry + piece;
    let end = Math.min(LIMIT, joined.length);
    if (/[\uD800-\uDBFF]/.test(joined[end - 1])) end--;
    const chunk = joined.slice(0, end);
    carry = joined.slice(end);
    if (chunk.trim()) parts.push({ kind: 'text', text: chunk.trim() });
  }
  if (carry.trim()) parts.push({ kind: 'text', text: carry.trim() });
  if (!parts.length) throw new Error('text or media is required');
  return parts;
}

// Settle each caller only once. Later flushes report successful delivery to
// history, but cannot mutate the tool result that was already shown.
function settle(batch, error) {
  if (error || batch.sent === batch.count) batch.signal.removeEventListener('abort', batch.cancel);
  if (!batch.resolve) return;
  batch.resolve({
    toUserId: batch.toUserId, contextToken: Boolean(batch.route.token || batch.contextToken),
    messageIds: batch.ids.slice(), sentCount: batch.sent,
    deferredCount: error ? 0 : batch.count - batch.sent,
    ...(batch.archiveFailed ? { archiveFailed: true } : {}),
    ...(error ? { error } : {}),
  });
  batch.resolve = null;
}

export class WeixinReplyOutbox {
  #routes = new Map();
  #pending = 0;
  #bytes = 0;
  #deliver;
  #warn;
  #controller = new AbortController();

  constructor({ deliver, warn }) {
    this.#deliver = deliver;
    this.#warn = warn;
  }

  #route(toUserId) {
    let route = this.#routes.get(toUserId);
    if (!route) {
      if (this.#routes.size >= MAX_ROUTES) {
        const idle = Array.from(this.#routes.values()).find(r => !r.busy && !r.queue.length);
        if (!idle) throw new Error('微信待发送会话已满。');
        this.#routes.delete(idle.toUserId);
      }
      route = { toUserId, token: '', recent: new Set(), left: QUOTA, queue: [], asked: false, busy: false };
    }
    this.#routes.delete(toUserId);
    this.#routes.set(toUserId, route);
    return route;
  }

  receive(toUserId, token, messageId, plainText) {
    const route = this.#route(toUserId);
    // A replayed poll page must not mint another quota or flush twice.
    if (messageId && route.recent.has(messageId)) return false;
    if (messageId) route.recent.add(messageId);
    if (route.recent.size > 32) route.recent.delete(route.recent.values().next().value);
    // The quota belongs to the inbound message, not to the token string.
    // Without an ID, don't suppress a normal reply or grant repeated slots
    // just because the provider sent the same token again.
    if (!messageId && (!token || token === route.token)) return true;
    if (token) route.token = token;
    if (!route.token) return true;
    route.left = QUOTA;
    const control = route.asked && route.queue.length && CONTINUE.test(plainText);
    route.asked = false;
    void this.#drain(route);
    return !control;
  }

  send(text, media, { toUserId, contextToken, onDelivered, signal }) {
    const lifetime = AbortSignal.any(signal ? [signal, this.#controller.signal] : [this.#controller.signal]);
    lifetime.throwIfAborted();
    const route = this.#route(toUserId);
    const parts = plan(text, media);
    const available = route.busy || route.queue.length ? 0 : route.left;
    const immediate = parts.length <= available ? parts.length : Math.max(0, available - 1);
    // Bound retained data across all chats. Large direct uploads don't have
    // to fit this buffer, but never enqueue half a batch on overflow.
    const reserve = parts.slice(immediate);
    // A concurrent call can turn the previous batch's final direct slot into
    // a notice, moving that item into the retained set as well.
    const displaced = route.queue[route.left - 1];
    if (displaced && displaced.cost === undefined) reserve.push(displaced);
    const size = part => (part.file?.bytes?.byteLength ?? 0) + Buffer.byteLength(part.text);
    const bytes = reserve.reduce((sum, part) => sum + size(part), 0);
    if (this.#pending + reserve.length > MAX_PENDING || this.#bytes + bytes > MAX_BYTES) {
      throw new Error('微信续发缓存已满（最多 256 段、64 MiB），本次内容未发送。');
    }
    for (const part of reserve) part.cost = size(part);
    this.#pending += reserve.length;
    this.#bytes += bytes;
    return new Promise(resolve => {
      const batch = { toUserId, contextToken, route, onDelivered, resolve, ids: [], sent: 0, count: parts.length, signal: lifetime };
      this.#watch(batch);
      for (const part of parts) route.queue.push({ ...part, batch });
      void this.#drain(route);
    });
  }

  #watch(batch) {
    // Keep this listener through deferral, even after the tool has returned.
    // Never retain the original media array in the cancellation closure.
    batch.cancel = () => {
      const { route } = batch;
      route.queue = route.queue.filter(part => {
        if (part.batch !== batch) return true;
        this.#release(part);
        return false;
      });
      if (!route.queue.length) route.asked = false;
      if (!batch.active) settle(batch, '微信发送已取消，未发内容已移除');
    };
    batch.signal.addEventListener('abort', batch.cancel, { once: true });
  }

  #release(part) {
    if (part.cost !== undefined) {
      this.#pending--;
      this.#bytes -= part.cost;
    }
  }

  async #notice(route, text, signal) {
    route.left--;
    const token = route.token || route.queue[0]?.batch.contextToken || '';
    try {
      await this.#deliver({ kind: 'text', text }, route.toUserId, token, signal);
    } catch (error) {
      route.asked = false;
      if (!signal.aborted) this.#warn(`微信续发提示失败：${error.message}`);
    }
  }

  async #drain(route) {
    if (route.busy) return;
    route.busy = true;
    const { signal } = this.#controller;
    try {
      while (route.queue.length && !signal.aborted) {
        if (!route.left) {
          for (const { batch } of route.queue) settle(batch);
          break;
        }
        if (route.left === 1 && route.queue.length > 1) {
          route.asked = true;
          await this.#notice(route, '还有内容未发完，回复「继续」即可接收。', route.queue[0].batch.signal);
          continue;
        }
        const part = route.queue.shift();
        this.#release(part);
        const { batch, kind, text } = part;
        batch.active = true;
        route.left--;
        let messageIds;
        try {
          messageIds = await this.#deliver(part, route.toUserId, route.token || batch.contextToken || '', batch.signal);
        } catch (error) {
          // Never retry an uncertain send or let one failed batch discard
          // other callers' work. Later batches retain their original order.
          while (route.queue[0]?.batch === batch) this.#release(route.queue.shift());
          const cancelled = batch.signal.aborted;
          const deferred = !batch.resolve;
          settle(batch, cancelled ? '微信发送已取消，当前段结果未知，不自动重试' : error.message || String(error));
          if (deferred && !cancelled) {
            this.#warn(`微信续发失败：${error.message}`);
            if (route.left > 0) await this.#notice(route, '上一条回复的续发失败或结果未知，已停止重发该批内容。', batch.signal);
          }
          continue;
        }
        batch.ids.push(...messageIds);
        batch.sent++;
        try {
          await batch.onDelivered?.({ toUserId: route.toUserId, kind, text, messageIds });
        } catch {
          batch.archiveFailed = true;
          this.#warn('微信消息已发送，但本地归档失败。');
        }
        batch.active = false;
        if (batch.sent === batch.count) settle(batch);
        else if (batch.signal.aborted) settle(batch, '微信发送已取消，未发内容已移除');
      }
    } finally {
      route.busy = false;
    }
  }

  close() {
    this.#controller.abort();
    this.#routes.clear();
  }
}
