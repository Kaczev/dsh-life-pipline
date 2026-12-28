// dsh-im #621: only an actual READY/RESUMED restores the IDENTIFY budget.
const RETRY_MS = [60_000, 120_000, 300_000, 300_000];

/** Own one SDK client across refused sessions, not across credential changes. */
export class QqGateway {
  #bot;
  #options;
  #closed = false;
  #ready = false;
  #resuming = false;
  #sdkRetry = false;
  #failures = 0;
  #block;
  #handshake;
  #run;

  constructor(bot, options) {
    this.#bot = bot;
    this.#options = options;
    const on = (event, handler) => {
      try {
        bot.on(event, (...args) => {
          if (!this.#closed && !this.#block && this.#run) return handler(...args);
        });
      } catch {
        // Older clients reject subscriptions to unknown event names.
      }
    };
    on('connection', state => {
      if (state === 'resuming') this.#resuming = true;
    });
    on('disconnected', event => this.#disconnect(event));
    on('ready', () => this.#markReady());
    on('resumed', () => this.#markReady());
    on('error', error => {
      if (this.#handshake && !this.#sdkRetry) this.#fail(error);
      else options.warn(options.describe(error));
    });
    on('message', (ctx, message) => options.onMessage(message));
  }

  #markReady() {
    this.#resuming = this.#sdkRetry = false;
    this.#ready = true;
    this.#failures = 0;
    this.#finish();
    this.#options.onReady();
  }

  #disconnect({ code, reason, willReconnect }) {
    // SDK 1.1.0 synthesizes this event for opcode 9. A failed RESUME must
    // fall back to IDENTIFY inside the SDK, not count as a refused IDENTIFY.
    const invalid = code === 1000 && reason === 'Invalid gateway session'
      && !this.#resuming && !this.#ready;
    this.#ready = this.#resuming = false;
    if (code !== 4903 && !invalid) {
      if (!willReconnect) return this.#fail(new Error(`QQ 网关连接已断开（${code}），请重新连接。`));
      this.#sdkRetry = true;
      this.#options.onDown('QQ 网关连接中断，正在自动重连。');
      return;
    }
    const delay = RETRY_MS[this.#failures++];
    const detail = delay === undefined
      ? '已暂停自动重连。请检查是否有其他实例使用该机器人，稍后手动重连。'
      : `将在 ${delay / 60_000} 分钟后重试。`;
    const error = new Error(`QQ 拒绝创建会话（${invalid ? 'OP_9' : '4903'}），${detail}`);
    const block = this.#block = { error, until: delay === undefined ? Infinity : this.#options.now() + delay };
    this.#run = null;
    this.#sdkRetry = false;
    this.#options.onDown(error.message);
    this.#finish(error);
    // Cancel the SDK timer synchronously before it can invalidate a valid
    // token. Keep the same bot and listeners for the next probe.
    this.#bot.stop();
    if (delay === undefined) return;
    block.timer = setTimeout(() => {
      if (this.#closed || this.#block !== block || !this.#options.current()) return;
      // The elapsed timer is authoritative even if the wall clock moved back.
      this.#block = null;
      void this.connect().catch(err => this.#options.warn(err.message));
    }, delay);
    block.timer.unref?.();
  }

  #finish(error) {
    const pending = this.#handshake;
    if (!pending) return;
    this.#handshake = null;
    clearTimeout(pending.timer);
    if (error) pending.reject(error);
    else pending.resolve(true);
  }

  #fail(error) {
    const message = this.#options.describe(error);
    this.#finish(new Error(message));
    this.#options.onFailure(message);
  }

  async connect() {
    if (this.#closed) throw new Error('QQ 连接已停止。');
    if (this.#ready) return true;
    if (this.#handshake) return this.#handshake.promise;
    if (this.#block) {
      // Finite cooldowns also gate manual retries. A paused bot has no timer;
      // only an explicit call can wake it after five refusals.
      if (this.#block.until !== Infinity && this.#options.now() < this.#block.until) throw this.#block.error;
      clearTimeout(this.#block.timer);
      this.#block = null;
    }
    const pending = this.#handshake = Promise.withResolvers();
    const { readyTimeoutMs } = this.#options;
    pending.timer = setTimeout(() => {
      const error = new Error(`QQ 连接超时：${Math.round(readyTimeoutMs / 1000)} 秒内没有就绪，请重试或重新扫码。`);
      if (this.#sdkRetry) this.#finish(error);
      else this.#fail(error);
    }, readyTimeoutMs);
    if (!this.#sdkRetry) {
      this.#options.onDown('');
      const run = this.#run = Promise.resolve().then(() => {
        if (this.#run === run) return this.#bot.start();
      });
      run.catch(error => {
        if (this.#run === run) this.#fail(error);
      });
    }
    return pending.promise;
  }

  async close() {
    this.#closed = true;
    this.#run = null;
    clearTimeout(this.#block?.timer);
    this.#finish(new Error('QQ 连接已停止。'));
    try { await this.#bot.stop?.(); }
    catch (error) { this.#options.warn(this.#options.describe(error)); }
  }
}
