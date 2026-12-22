/**
 * 全局并发背压（v4.3）
 * ===========================================================================
 * 本地网关被多个客户端同时调用时，浏览器传输层 / 网页版限流都很容易被打满。
 * 这里实现一个有界信号量：
 *   - active 达到 maxConcurrency 后进入 FIFO 等待队列；
 *   - 等待队列超过 maxQueue 立即抛 BackpressureError（503 + Retry-After），
 *     而不是无限堆积让所有客户端一起超时；
 *   - 暴露水位快照，供总览页展示当前并发 / 排队。
 * 纯内存、零依赖、支持注入时钟以便单测。
 */

export class BackpressureError extends Error {
  constructor(message, { retryAfterSec = 5, active = 0, queued = 0, maxConcurrency = 0 } = {}) {
    super(message);
    this.name = 'BackpressureError';
    this.status = 503;
    this.code = 'BACKPRESSURE';
    this.retryAfterSec = retryAfterSec;
    this.active = active;
    this.queued = queued;
    this.maxConcurrency = maxConcurrency;
  }
}

/**
 * 创建一个有界并发限流器。
 * @param {object} opts
 * @param {number} opts.maxConcurrency 同时执行上限（>=1）
 * @param {number} opts.maxQueue       最大排队数（0 = 不排队，满了立即拒绝）
 * @param {number} opts.retryAfterSec  拒绝时建议等待秒数
 */
export function createLimiter({ maxConcurrency = 4, maxQueue = 24, retryAfterSec = 5, now = Date.now } = {}) {
  let max = Math.max(1, Number(maxConcurrency) || 4);
  let queueCap = Math.max(0, Number(maxQueue) || 0);
  let active = 0;
  let peak = 0;
  let rejected = 0;
  let acquired = 0;
  let saturatedSince = 0;
  const queue = []; // { resolve, reject, enqueuedAt, timer }

  const pump = () => {
    while (active < max && queue.length) {
      const item = queue.shift();
      if (item.timer) clearTimeout(item.timer);
      active += 1;
      acquired += 1;
      peak = Math.max(peak, active);
      if (active >= max && !saturatedSince) saturatedSince = now();
      item.resolve(releaseToken());
    }
    if (active < max) saturatedSince = 0;
  };

  const releaseToken = () => {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      active = Math.max(0, active - 1);
      if (active < max) saturatedSince = 0;
      pump();
    };
  };

  const rejectItem = (item, err) => {
    if (item.timer) clearTimeout(item.timer);
    item.reject(err);
  };

  return {
    config() {
      return { maxConcurrency: max, maxQueue: queueCap };
    },
    /** 运行中调整上限（改设置后立即生效；缩容不会打断在途请求） */
    resize({ maxConcurrency, maxQueue } = {}) {
      if (maxConcurrency != null) max = Math.max(1, Number(maxConcurrency) || 1);
      if (maxQueue != null) queueCap = Math.max(0, Number(maxQueue) || 0);
      while (queue.length > queueCap) {
        rejectItem(queue.pop(), new BackpressureError('并发排队已满，请求被拒绝', {
          retryAfterSec, active, queued: queue.length, maxConcurrency: max,
        }));
      }
      pump();
    },
    /** 获取一个执行槽位；队列满时立即拒绝 */
    acquire() {
      if (active < max) {
        active += 1;
        acquired += 1;
        peak = Math.max(peak, active);
        if (active >= max && !saturatedSince) saturatedSince = now();
        return Promise.resolve(releaseToken());
      }
      if (queue.length >= queueCap) {
        rejected += 1;
        return Promise.reject(new BackpressureError('并发排队已满，请求被拒绝', {
          retryAfterSec, active, queued: queue.length, maxConcurrency: max,
        }));
      }
      return new Promise((resolve, reject) => {
        queue.push({ resolve, reject, enqueuedAt: now() });
      });
    },
    /** 包装一段异步逻辑：自动获取/释放槽位 */
    async run(fn) {
      const release = await this.acquire();
      try {
        return await fn();
      } finally {
        release();
      }
    },
    snapshot() {
      return {
        active,
        queued: queue.length,
        maxConcurrency: max,
        maxQueue: queueCap,
        utilization: max ? Math.round((active / max) * 100) : 0,
        peak,
        acquired,
        rejected,
        saturated: active >= max,
        oldestWaitMs: queue.length ? Math.max(0, now() - (queue[0].enqueuedAt || now())) : 0,
      };
    },
    reset() {
      for (const item of queue.splice(0)) rejectItem(item, new Error('limiter reset'));
      active = 0; peak = 0; rejected = 0; acquired = 0; saturatedSince = 0;
    },
  };
}

// 进程内单例：引擎侧使用；配置变化时通过 configure 调整
let shared = null;

export function configureLimiter(cfg = {}) {
  const maxConcurrency = Math.max(1, Number(cfg.maxConcurrency) || 4);
  const maxQueue = Math.max(0, Number(cfg.maxQueue ?? 24));
  if (!shared) shared = createLimiter({ maxConcurrency, maxQueue });
  else shared.resize({ maxConcurrency, maxQueue });
  return shared;
}

export function getLimiter(cfg = null) {
  if (shared) {
    if (cfg) shared.resize({ maxConcurrency: cfg.maxConcurrency, maxQueue: cfg.maxQueue });
    return shared;
  }
  return configureLimiter(cfg || {});
}

export function limiterSnapshot() {
  return shared ? shared.snapshot() : createLimiter().snapshot();
}
