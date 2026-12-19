// 账号级智能自动路由（account-level auto routing）
//
// 目标：在「一次请求用哪个账号发出」这件事上，从最早的简单轮询升级为按账号健康度 /
// 空闲度 / 冷却状态综合决策，并把「会话归属」作为强约束（同一网页会话始终回原账号）。
//
// 为什么这样设计（对标实测资料 2026-12）：
//  - 行为层是封号的第一判据，其次才是网络/指纹层。账号选择直接决定行为画像：
//     • 多号高频交替 == 典型「多开小号」特征 → 默认策略偏向「空闲最久优先」，让号池自然摊薄，
//       而不是同时把每个号都打到高频。
//     • 冷却/失效/禁言/封禁的号必须立刻退出候选，健康号不受拖累（browser-bridge v3 实测）。
//     • 同一 web 会话属于某个账号，跨账号续聊会 invalid chat session，也是机器特征 → 会话亲和优先。
//  - device_id 一号一指纹，共用会关联禁言；本模块不改指纹，只保证「选号」这层不制造新特征。
//
// 本文件是**纯函数模块**（不读文件、不发网络），便于单元测试与策略替换。
// 调用方：server/accounts.mjs 的 routeAccount() 包装层 → engine-http.mjs 的 chat() 选号处。

/** 账号路由策略 */
export const ROUTE_STRATEGIES = ['idle-first', 'health-first', 'least-fail', 'round-robin'];
export const DEFAULT_STRATEGY = 'idle-first';

/**
 * v4.0 调度预设（面板可选，独立于策略）：
 *   balanced          空闲优先 + 健康分 + RPM 余量综合（默认）
 *   anti_ban_first    RPM 余量权重最高；空闲但 RPM 余量低的账号不优先
 *   strict_interval   强制按账号最小间隔排队：永远优先最久未使用的账号
 */
export const ROUTING_PRESETS = ['balanced', 'anti_ban_first', 'strict_interval'];
export const DEFAULT_PRESET = 'balanced';

function rpmHeadroom(a) {
  const limit = Number(a && a.rpmLimit) || 20;
  const used = Number(a && a.rpmUsed) || 0;
  return Math.max(0, limit - used);
}

/**
 * 账号是否可用于承接一次新请求。
 * 与 accounts.mjs 的 pickAccount 过滤条件保持一致，避免两处口径漂移。
 */
export function isAccountUsable(a, now = Date.now()) {
  if (!a) return false;
  if (a.disabled === true || a.banned === true || a.muted === true) return false;
  if (a.status === 'authExpired' || a.status === 'disabled') return false;
  if (a.cooldownUntil && Number(a.cooldownUntil) > now) return false;
  if (a.mutedUntil && Number(a.mutedUntil) > now) return false;
  return true;
}

/**
 * 健康评分（越大越健康，用于排序时降序）。
 *
 * 组成：
 *  - 基础分 100
 *  - 空闲奖励：距上次使用越久分越高（对标「空闲最久优先」），每分钟 +1，封顶 +30。
 *    这让号池轮转起来，而不是总压在一个号上。
 *  - 失败扣分：连续失败/重登失败越多分越低。
 *  - 可恢复性奖励：保存了密码（可自动重登）、有真实页面指纹的号更稳。
 */
export function healthScore(a, now = Date.now()) {
  let score = 100;
  const failures = Number(a.failures) || 0;
  const reloginFailures = Number(a.reloginFailures) || 0;
  score -= failures * 15;
  score -= reloginFailures * 10;
  if (a.lastUsedAt) {
    const idleMin = Math.max(0, (now - Number(a.lastUsedAt)) / 60000);
    score += Math.min(30, idleMin);
  }
  if (a.hasPassword || a.loginPassword) score += 5;
  if (a.hasFingerprint || (a.fingerprint && Object.keys(a.fingerprint).length)) score += 5;
  if (a.loginSource === '导入备份') score -= 2; // 导入号指纹可能缺失，轻微降权
  return Math.round(Math.max(0, score));
}

/** 空闲毫秒数（从未使用视为极大，排最前） */
function idleMs(a, now) {
  return a.lastUsedAt ? Math.max(0, now - Number(a.lastUsedAt)) : Number.MAX_SAFE_INTEGER;
}

/**
 * 核心：从账号列表里选一个承接本次请求。
 *
 * @param {object} args
 * @param {Array}  args.accounts       账号数组（publicAccount 形状即可）
 * @param {string} args.strategy       路由策略：idle-first / health-first / least-fail / round-robin
 * @param {Set|Array} args.exclude     本轮已尝试过、要跳过的账号 id
 * @param {string} args.prefer         显式指定的账号（模型名 @标签 / prev.accountId），最高优先级
 * @param {string} args.sessionAccountId 会话归属账号（同一 web 会话固定回它），次高优先级
 * @param {number} args.rrIndex        轮询游标（仅 round-robin 用），由调用方维护
 * @param {number} args.now            当前时间戳（可注入，便于测试）
 * @returns {{account:object|null, strategy:string, reason:string, health:number, considered:number}}
 */
export function selectAccount({
  accounts = [],
  strategy = DEFAULT_STRATEGY,
  preset = DEFAULT_PRESET,
  exclude = new Set(),
  prefer = null,
  sessionAccountId = null,
  rrIndex = 0,
  now = Date.now(),
} = {}) {
  const excluded = exclude instanceof Set ? exclude : new Set(exclude || []);
  const usable = (Array.isArray(accounts) ? accounts : []).filter(
    (a) => isAccountUsable(a, now) && !excluded.has(a.id),
  );
  if (!usable.length) {
    return { account: null, strategy, reason: 'no-usable-account', health: 0, considered: 0 };
  }

  // 1) 显式指定（模型名 @标签 / 会话归属里的 prev.accountId）：只要它还可用就用它。
  //    注意：会话归属是否作为 prefer 传入由调用方决定；这里统一当作 prefer 处理。
  if (prefer) {
    const hit = usable.find((a) => a.id === prefer || a.label === prefer);
    if (hit) {
      return { account: hit, strategy, reason: 'prefer', health: healthScore(hit, now), considered: usable.length };
    }
  }

  // 2) 会话亲和：显式 prefer 没命中时，尝试会话归属账号。
  //    这保证「网页会话 → 账号」绑定不被策略打散（跨号续聊 = invalid session + 机器特征）。
  if (sessionAccountId) {
    const sticky = usable.find((a) => a.id === sessionAccountId);
    if (sticky) {
      return { account: sticky, strategy, reason: 'session-affinity', health: healthScore(sticky, now), considered: usable.length };
    }
  }

  // 3) 按预设 / 策略排序。所有策略都先按「可用」过滤过，健康号不会被冷却号拖累。
  let ranked;
  const strat = ROUTE_STRATEGIES.includes(strategy) ? strategy : DEFAULT_STRATEGY;
  const pre = ROUTING_PRESETS.includes(preset) ? preset : DEFAULT_PRESET;
  if (pre === 'anti_ban_first') {
    // RPM 余量优先：低余量（接近账号级 RPM 上限）的号即使再空闲也排在后面
    ranked = usable.slice().sort(
      (a, b) => rpmHeadroom(b) - rpmHeadroom(a) || healthScore(b, now) - healthScore(a, now) || idleMs(b, now) - idleMs(a, now),
    );
  } else if (pre === 'strict_interval') {
    // 严格间隔：按上次使用时间升序（最久未用的先上），把「同号连续请求」压到最低
    ranked = usable.slice().sort(
      (a, b) => (Number(a.lastUsedAt) || 0) - (Number(b.lastUsedAt) || 0) || healthScore(b, now) - healthScore(a, now),
    );
  } else if (strat === 'health-first') {
    ranked = usable.slice().sort((a, b) => healthScore(b, now) - healthScore(a, now));
  } else if (strat === 'least-fail') {
    ranked = usable.slice().sort(
      (a, b) =>
        (Number(a.failures) || 0) - (Number(b.failures) || 0) ||
        healthScore(b, now) - healthScore(a, now),
    );
  } else if (strat === 'round-robin') {
    // 保持账号库顺序的轮询，兼容旧行为；游标由调用方维护。
    ranked = usable.slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.addedAt || 0) - (b.addedAt || 0));
  } else {
    // idle-first（默认，对标 browser-bridge）：空闲最久优先；同空闲度用健康分 / RPM 余量兜底。
    ranked = usable.slice().sort(
      (a, b) =>
        idleMs(b, now) - idleMs(a, now) ||
        healthScore(b, now) - healthScore(a, now) ||
        rpmHeadroom(b) - rpmHeadroom(a),
    );
  }

  let account;
  let reason;
  if (pre === 'anti_ban_first') {
    account = ranked[0];
    reason = 'anti_ban_first';
  } else if (pre === 'strict_interval') {
    account = ranked[0];
    reason = 'strict_interval';
  } else if (strat === 'round-robin') {
    account = ranked[((rrIndex % ranked.length) + ranked.length) % ranked.length];
    reason = 'round-robin';
  } else {
    account = ranked[0];
    reason = strat;
  }
  return { account, strategy: strat, preset: pre, reason, health: healthScore(account, now), considered: usable.length };
}

/**
 * 判定一次失败应该如何处理 —— 把「技术问题」和「风控信号」分开。
 * 这是 DeepEtherProxy 的核心经验：40301/INVALID_POW 是 PoW 算法/挑战问题，
 * 绝不能算风控（否则一次算法升级会让所有号被自己冷却 6 小时）。
 *
 * @param {object} error UpstreamError（含 kind / code）
 * @returns {'technical'|'rate-limited'|'banned'|'muted'|'auth'|'challenge'|'unknown'}
 */
export function classifyFailure(error = {}) {
  const kind = String(error.kind || '');
  const code = String(error.code || '');
  // 技术性问题：不算风控，不回撤预算、不冷却账号
  if (code === '40301' || /invalid_pow|pow_failed/i.test(code) || kind === 'pow' || kind === 'transport') {
    return 'technical';
  }
  if (kind === 'challenge' || code === '40303') return 'challenge';
  if (kind === 'auth') return 'auth';
  if (kind === 'banned') return 'banned';
  if (kind === 'mute' || kind === 'muted') return 'muted';
  if (kind === 'rate') return 'rate-limited';
  // 无明确种类的上游错误：保守当作 unknown，不回撤预算
  return 'unknown';
}

/** 失败是否应该触发自适应预算回撤（只有真正的风控信号才回撤） */
export function shouldReduceBudget(kind) {
  return kind === 'rate-limited' || kind === 'banned' || kind === 'muted';
}
