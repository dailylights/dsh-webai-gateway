/**
 * 可插拔策略接口（v4.3）
 * ===========================================================================
 * 把「信号检测 / 熔断判定 / 路由评分」从执行逻辑里抽成稳定接口：
 *   - SignalDetector:        classify({status, code, message}) → 风险信号
 *   - CircuitBreakerPolicy:  onFailure(state, signal, cfg, now) → 动作（cooldown? open?）
 *   - RouteStrategy:         score(account, ctx) → 分数，选最高（或自定义 pick）
 * 默认实现分别委托给 anti-ban-engine / account-router，行为与旧版一致；
 * 通过 registerStrategy(kind, name, impl) / setStrategy(kind, name) 可替换，
 * 便于独立单测与按渠道/场景实验，而不改执行层。
 */

export const STRATEGY_KINDS = ['signalDetector', 'circuitBreaker', 'routeStrategy'];

const registry = {
  signalDetector: new Map(),
  circuitBreaker: new Map(),
  routeStrategy: new Map(),
};
const active = {
  signalDetector: 'default',
  circuitBreaker: 'default',
  routeStrategy: 'default',
};

/** 注册一个策略实现（kind: signalDetector | circuitBreaker | routeStrategy） */
export function registerStrategy(kind, name, impl) {
  if (!STRATEGY_KINDS.includes(kind)) throw new Error('未知策略类型：' + kind);
  if (!name || !impl) throw new Error('策略需要名称与实现');
  registry[kind].set(String(name), impl);
  return true;
}

/** 切换当前生效策略；传 'default' 恢复内置实现 */
export function setStrategy(kind, name = 'default') {
  if (!STRATEGY_KINDS.includes(kind)) throw new Error('未知策略类型：' + kind);
  if (name !== 'default' && !registry[kind].has(String(name))) throw new Error('策略未注册：' + name);
  active[kind] = String(name);
  return true;
}

export function activeStrategy(kind) {
  return active[kind] || 'default';
}

export function listStrategies(kind) {
  if (kind) return { active: active[kind], names: ['default', ...registry[kind].keys()] };
  return {
    active: { ...active },
    names: Object.fromEntries(STRATEGY_KINDS.map((k) => [k, ['default', ...registry[k].keys()]])),
  };
}

/** 测试隔离用：清掉自定义策略并回到默认 */
export function resetStrategies() {
  for (const k of STRATEGY_KINDS) {
    registry[k].clear();
    active[k] = 'default';
  }
  return true;
}

/**
 * 解析策略：字符串 → 已注册策略；函数 → 直接当实现；空 → 当前生效。
 * 返回 { name, impl }，未注册返回 null。
 */
export function resolveStrategy(kind, input) {
  if (typeof input === 'function') return { name: 'inline', impl: input };
  const name = input ? String(input) : active[kind];
  if (!name || name === 'default') return { name: 'default', impl: registry[kind].get('default') || null };
  const impl = registry[kind].get(name);
  return impl ? { name, impl } : null;
}

/** 默认信号检测器：直接使用 anti-ban-engine 的 classifySignal 语义（由调用方注入 detectors 保持零循环依赖） */
export function createSignalDetector(detectFn) {
  if (typeof detectFn !== 'function') throw new Error('createSignalDetector 需要检测函数');
  return {
    kind: 'signalDetector',
    classify(input = {}) {
      const out = detectFn(input);
      return typeof out === 'string' ? { signal: out } : out || { signal: 'unknown' };
    },
  };
}

/**
 * 默认路由评分策略：把账号的「健康分 + 空闲度 + RPM 余量」合成可比较分数。
 * 权重可调，便于对比不同调度取向。
 */
export function createRouteStrategy({ weights = {} } = {}) {
  const w = { health: 1, idle: 0.4, rpm: 0.6, ...weights };
  return {
    kind: 'routeStrategy',
    score(account = {}, ctx = {}) {
      const now = Number(ctx.now) || Date.now();
      const health = Number(account.health) || 100;
      const idleMin = account.lastUsedAt ? Math.max(0, (now - Number(account.lastUsedAt)) / 60000) : 60;
      const rpmLimit = Number(account.rpmLimit) || 20;
      const rpmUsed = Number(account.rpmUsed) || 0;
      const rpmHeadroom = Math.max(0, rpmLimit - rpmUsed);
      return Math.round(health * w.health + Math.min(60, idleMin) * w.idle + rpmHeadroom * w.rpm);
    },
    pick(accounts = [], ctx = {}) {
      let best = null;
      for (const a of accounts) {
        const s = this.score(a, ctx);
        if (!best || s > best.score) best = { account: a, score: s };
      }
      return best;
    },
  };
}

/** 熔断策略的默认判定（纯函数）：给执行层提供「该不该敞开/冷却多久」的决策骨架 */
export function defaultCircuitPolicy({ signal = 'technical', consecutive = 0, cfg = {}, now = Date.now() } = {}) {
  const base = Number(cfg.hardRateCooldownMs) || 30 * 60 * 1000;
  if (signal === 'technical') return { action: 'ignore', cooldownMs: 0, reason: '技术问题不计风控' };
  if (signal === 'auth_expired') return { action: 'authExpired', cooldownMs: 0, reason: '登录态失效，等待续期/重登' };
  if (signal === 'ban_confirmed') return { action: 'permanentBan', cooldownMs: 0, reason: '确证封禁，永久摘除' };
  if (signal === 'ban_suspected') return { action: 'open', cooldownMs: Math.max(base, 6 * 3600 * 1000), reason: '疑似封禁，长冷却' };
  if (signal === 'hard_rate') return { action: 'open', cooldownMs: Math.min(24 * 3600 * 1000, base * Math.max(1, consecutive + 1)), reason: '硬限流，冷却并放大' };
  if (signal === 'soft_rate') return { action: 'backoff', cooldownMs: Math.min(10 * 60 * 1000, 30 * 1000 * Math.max(1, consecutive + 1)), reason: '软限流，退避' };
  return { action: 'none', cooldownMs: 0, reason: '未识别信号', at: now };
}
