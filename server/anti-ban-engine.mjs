/**
 * 高级防封引擎（Anti-Ban Engine v2）
 * ===========================================================================
 * 目标：把「像不像一个人在正常用」这件事系统化、可观测、可配置、可回滚。
 *
 * 设计依据（2026-10/12 实测资料）：
 *   - DeepEtherProxy ANTIBAN：风险排序 行为层 > 网络层 > 指纹层 > 协议层；
 *     三级配额(分/时/日)、失败退避、夜间节律、绝对时钟冷却、风控分级。
 *   - ProxyOps 2026 浏览器指纹指南：跨层自洽（TLS↔UA↔ClientHints↔时区）比随机化更重要。
 *   - New API / One API 中转站：主备分层、加权随机、连续失败自动禁用、端到端探针。
 *   - Thunderbit/Fingerprint.com 2026：请求时序熵、避免固定间隔、避免地理跳跃。
 *
 * 本模块是**纯逻辑 + 轻量状态持久化**（不读配置、不发网络），便于单测与策略替换。
 * 调用方：engine-http.mjs 的 pace() / 失败分流；server.mjs 的 /admin/antiban 端点。
 *
 * 六道防线：
 *   1. 三级配额控制器（分/时/日滑动窗口；分钟级最强，挡突发）
 *   2. 自适应间隔退避（连续失败 interval_scale 倍增，成功折半；带 jitter）
 *   3. 熔断状态机（绝对时钟持久化，重启不加刑；软限流 15min / 疑似封号 6h）
 *   4. 风控信号分级（技术性问题不算风控；429 优先于 ban；空流=软限流）
 *   5. 指纹自洽审计（UA ↔ sec-ch-ua ↔ platform ↔ timezone ↔ 设备参数一致性）
 *   6. 夜间节律 + 有界等待（深夜配额 ×0.25；配额打满最多等 N 秒而非硬失败）
 */

import fs from 'node:fs';
import path from 'node:path';
import { STATE_DIR } from './config.mjs';
import { noteRisk } from './metrics.mjs';

const STATE_FILE = path.join(STATE_DIR, 'antiban-engine.json');

/** 默认参数（保守起步值，来自实测画像） */
export const AB_DEFAULTS = Object.freeze({
  enabled: true,
  // 三级配额：分钟级最强约束，不建议动；小时级覆盖真人持续对话；日级只是天花板
  maxPerMinute: 3,
  maxPerHour: 45,
  maxPerDay: 400,
  // 夜间节律：01:00-07:00 配额 ×0.25（真人睡觉时段，深夜匀速=强机器特征）
  quietStartHour: 1,
  quietEndHour: 7,
  quietRatio: 0.25,
  // 最小间隔与抖动（人类连续追问的最快节奏）
  minIntervalMs: 8000,
  maxIntervalMs: 20000,
  jitterRatio: 0.25,
  // 失败退避：连续失败把间隔按 2^(n-1) 放大，封顶 8 倍；成功一次折半
  maxIntervalScale: 8,
  // 熔断冷却（绝对时钟）：软限流 15min，疑似封号 6h
  cooldownRateMs: 15 * 60 * 1000,
  cooldownBanMs: 6 * 60 * 60 * 1000,
  // v4.0：硬限流冷却（429 无 retry-after / 403 限流语义）更长；账号级 RPM 上限
  hardRateCooldownMs: 30 * 60 * 1000,
  perAccountRpm: 20,
  // v4.0：HALF_OPEN 探测超时（探测请求长期无结果时允许重新探测）
  halfOpenProbeTimeoutMs: 2 * 60 * 1000,
  // 连续失败几次升级为疑似封号长冷却
  banAfterFails: 3,
  // 有界等待：分/时配额打满时最多等 N 秒等窗口滑出
  quotaWaitMaxMs: 25000,
  // 会话复用次数（一个话题连续追问更接近真人，减少建会话往返）
  sessionReuseCalls: 20,
});

// ---------------------------------------------------------------------------
// 状态持久化（原子替换；绝对时钟；重启不加刑）
// ---------------------------------------------------------------------------
function readState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { return {}; }
}
function writeState(doc) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    const tmp = STATE_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(doc), { mode: 0o600 });
    fs.renameSync(tmp, STATE_FILE);
  } catch {}
}
function accountState(doc, id) {
  return (doc[id] ||= {
    starts: [],           // 最近请求时刻（滑动窗口，含模型名）
    intervalScale: 1,     // 间隔退避倍数
    successStreak: 0,
    consecutiveFailures: 0,
    suspectedBan: false,
    cooldownUntilWall: 0, // 绝对时钟（ms）；恢复用 now 计算剩余，不重算整段
    lastRiskKind: '',
    lastSignal: '',       // v4.0 六类信号
    cooldownReason: '',
    // v4.0 熔断器三态：CLOSED / OPEN / HALF_OPEN
    circuit: 'CLOSED',
    probePending: false,
    probeAt: 0,
    bannedPermanent: false, // ban_confirmed：永久摘除，不自动恢复
    authExpired: false,
  });
}

/** v4.0：读取账号熔断器状态（CLOSED / OPEN / HALF_OPEN） */
export function circuitState(accountId, now = Date.now()) {
  const doc = readState();
  const s = doc[accountId];
  if (!s) return 'CLOSED';
  if (s.bannedPermanent || s.authExpired) return 'OPEN';
  if (s.circuit === 'HALF_OPEN') return 'HALF_OPEN';
  if (s.circuit === 'OPEN') {
    return (s.cooldownUntilWall || 0) > now ? 'OPEN' : 'HALF_OPEN';
  }
  return s.cooldownUntilWall > now ? 'OPEN' : 'CLOSED';
}

/** 读取某账号的防封快照（面板用，不含敏感信息） */
export function antibanSnapshot(accountId, now = Date.now()) {
  const doc = readState();
  const s = doc[accountId];
  if (!s) return { active: false, perMinute: 0, perHour: 0, perDay: 0, intervalScale: 1, cooldownMs: 0, risk: '', signal: '', circuit: 'CLOSED', rpmUsed: 0, rpmLimit: AB_DEFAULTS.perAccountRpm, permanentBan: false, authExpired: false };
  const starts = Array.isArray(s.starts) ? s.starts : [];
  const perMinute = starts.filter((x) => now - (x.t || x) < 60000).length;
  return {
    active: true,
    perMinute,
    perHour: starts.filter((x) => now - (x.t || x) < 3600000).length,
    perDay: starts.filter((x) => now - (x.t || x) < 86400000).length,
    intervalScale: s.intervalScale || 1,
    cooldownMs: Math.max(0, (s.cooldownUntilWall || 0) - now),
    risk: s.lastRiskKind || '',
    signal: s.lastSignal || '',
    circuit: s.bannedPermanent || s.authExpired ? 'OPEN' : (s.circuit || (s.cooldownUntilWall > now ? 'OPEN' : 'CLOSED')),
    probePending: !!s.probePending,
    rpmUsed: perMinute,
    rpmLimit: AB_DEFAULTS.perAccountRpm,
    suspectedBan: !!s.suspectedBan,
    permanentBan: !!s.bannedPermanent,
    authExpired: !!s.authExpired,
    consecutiveFailures: s.consecutiveFailures || 0,
  };
}

// ---------------------------------------------------------------------------
// 风控信号分级（判定顺序本身就是设计）
// ---------------------------------------------------------------------------
const BAN_MARKERS = /封号|封禁|账号异常|违规|违反.*规范|banned|suspended|account.*disabled/i;
const QUOTA_MARKERS = /额度|配额|quota|exhausted|用量已尽/i;
const RATE_MARKERS = /过于频繁|太频繁|操作频繁|too\s+many|rate\s*limit|稍后重试|请稍候|429/i;
// 技术性问题：PoW 过期/算法升级、token 失效、网络/5xx —— 绝不算风控，否则一次升级锁死所有号
const TECHNICAL = /40301|40003|invalid_pow|pow_failed|credential|token.*invalid|unauthor|PROTOCOL_ERROR|NOT_SUPPORTED|INTERNAL|ENOTFOUND|ECONN|timeout|fetch failed/i;

/**
 * 分类失败信号 → 'technical' | 'rate' | 'ban' | 'quota' | 'empty' | null
 * 顺序：技术性问题优先排除 → 429/限流优先于封禁 → 封禁 → 配额 → 空流。
 */
export function classifyRisk({ status = 0, code = '', message = '', empty = false } = {}) {
  const text = `${code} ${message}`;
  if (TECHNICAL.test(text) || status >= 500) return 'technical';
  if (status === 429 || RATE_MARKERS.test(text)) return 'rate';
  if (BAN_MARKERS.test(text)) return 'ban';
  if (QUOTA_MARKERS.test(text)) return 'quota';
  if (status === 403) return 'rate'; // 无文案的 403 保守按限流，不直接判封号
  if (empty) return 'empty';         // 正文空只有 thinking = 软拦截
  return null;
}

/**
 * v4.0 六类风控信号分类（动作层依据）：
 *   technical        PoW/签名/网络/5xx/40301 → 不退避、不冷却、不换号（记 infra error）
 *   soft_rate        空流 / 429 带 retry-after / 配额 / 403 无文案 → 软限流，短冷却、换号
 *   hard_rate        429 无 retry-after / 403 带限流语义 / 40029 → 硬限流，长冷却、AIMD 回撤
 *   ban_suspected     封禁/禁言关键词（无确证错误码）→ 6h 冷却、标记待验证
 *   ban_confirmed     biz_code=10 / 50006 / 40012 / USER_IS_BANNED → 永久摘除
 *   auth_expired      401 / INVALID_TOKEN → 停止轮询，进入重登流程
 */
const AUTH_STRONG = /invalid_token|unauthorized|登录.*(?:失效|过期)|未登录|token.*(?:expired|invalid)/i;
const BAN_CONFIRMED_TEXT = /USER_IS_BANNED|永久封禁|账号(?:已)?被永久封禁|account.*permanently.*(?:banned|disabled)/i;
const BAN_CONFIRMED_CODES = new Set(['10', '50006', '40012']);
const RISK_DEVICE = /风险设备|device.*risk|异常设备/i;

export function classifySignal({ status = 0, code = '', message = '', empty = false, retryAfter = 0 } = {}) {
  const text = `${code} ${message}`;
  const codeStr = String(code ?? '').trim();
  // 1) 认证/登录态失效
  if (status === 401 || AUTH_STRONG.test(text)) return 'auth_expired';
  // 2) 确证封禁（错误码或明确文案）；优先级高于限流
  if (BAN_CONFIRMED_CODES.has(codeStr) || BAN_CONFIRMED_TEXT.test(text)) return 'ban_confirmed';
  // 3) 设备风险 / 封禁 / 禁言（未确证）
  if (RISK_DEVICE.test(text) || BAN_MARKERS.test(text) || /禁言|muted/i.test(text)) return 'ban_suspected';
  // 4) 硬限流：429 无 retry-after、403 带限流语义、40029
  if (status === 403 && RATE_MARKERS.test(text)) return 'hard_rate';
  if (status === 429 && !retryAfter) return 'hard_rate';
  if (codeStr === '40029') return 'hard_rate';
  // 5) 软限流：空流、429 带 retry-after、配额、普通 403
  if (empty) return 'soft_rate';
  if (status === 429 || RATE_MARKERS.test(text)) return 'soft_rate';
  if (QUOTA_MARKERS.test(text)) return 'soft_rate';
  if (status === 403) return 'soft_rate';
  // 6) 技术性问题（PoW/网络/5xx/40301）：最后兜底，绝不算风控
  if (TECHNICAL.test(text) || status >= 500) return 'technical';
  return null;
}

/** 六类信号 → 旧版 kind 字段（向后兼容面板/旧调用方） */
function legacyKind(signal) {
  return ({
    technical: 'technical',
    soft_rate: 'rate',
    hard_rate: 'rate',
    ban_suspected: 'ban',
    ban_confirmed: 'banned',
    auth_expired: 'auth',
  })[signal] || signal || '';
}

/** 记录一次失败：按六类信号更新熔断/退避/冷却。返回供调用方展示的说明。 */
export function noteFailure(accountId, signal, cfg = AB_DEFAULTS, now = Date.now()) {
  const doc = readState();
  const s = accountState(doc, accountId);
  const wasHalfOpen = s.circuit === 'HALF_OPEN';
  s.probePending = false;
  s.probeAt = 0;
  const sig = classifySignal(signal);
  if (sig) noteRisk(sig);
  s.lastSignal = sig || '';
  s.lastRiskKind = legacyKind(sig) || signal?.message || 'unknown';
  if (!sig || sig === 'technical') {
    // 技术问题：不计风控，但轻微退避一次（避免密集重试）；不冷却、不改变熔断态
    s.intervalScale = Math.min(cfg.maxIntervalScale, Math.max(1, s.intervalScale * 1.25));
    if (wasHalfOpen) s.circuit = 'HALF_OPEN';
    writeState(doc);
    return { kind: 'technical', signal: 'technical', circuit: s.circuit || 'CLOSED', cooldownMs: 0, note: '技术问题，未计入风控' };
  }
  s.successStreak = 0;
  s.consecutiveFailures = (s.consecutiveFailures || 0) + 1;
  s.intervalScale = Math.min(cfg.maxIntervalScale, Math.max(1, (s.intervalScale || 1) * 2));

  const softMs = Number(cfg.cooldownRateMs) || AB_DEFAULTS.cooldownRateMs;
  const hardMs = Number(cfg.hardRateCooldownMs) || AB_DEFAULTS.hardRateCooldownMs;
  const banMs = Number(cfg.cooldownBanMs) || AB_DEFAULTS.cooldownBanMs;

  let cooldownMs = 0;
  let action = 'cooldown';
  if (sig === 'auth_expired') {
    s.authExpired = true;
    s.circuit = 'OPEN';
    s.cooldownReason = '登录态失效';
    action = 'relogin';
  } else if (sig === 'ban_confirmed') {
    s.bannedPermanent = true;
    s.circuit = 'OPEN';
    s.suspectedBan = false;
    s.cooldownReason = '确证封禁（永久摘除）';
    cooldownMs = 365 * 24 * 60 * 60 * 1000;
    action = 'remove';
  } else if (sig === 'soft_rate') {
    // 软限流：base × 连续命中倍数（封顶 4 倍）
    cooldownMs = softMs * Math.min(4, Math.max(1, s.consecutiveFailures));
    s.cooldownReason = '软限流';
    s.circuit = 'OPEN';
    action = 'switch';
  } else if (sig === 'hard_rate') {
    // 硬限流：更长冷却，连续命中放大；AIMD 由调用方回撤
    cooldownMs = hardMs * Math.min(3, Math.max(1, s.consecutiveFailures));
    s.cooldownReason = '硬限流';
    s.circuit = 'OPEN';
    action = 'switch';
  } else if (sig === 'ban_suspected' || s.consecutiveFailures >= (cfg.banAfterFails || 3)) {
    cooldownMs = banMs;
    s.suspectedBan = true;
    s.cooldownReason = sig === 'ban_suspected' ? '疑似封号' : '连续失败升级';
    s.circuit = 'OPEN';
    action = 'cooldown';
  }
  // HALF_OPEN 探测失败：OPEN + 冷却延长（×1.5），避免"到期一次失败又等整段"变成死锁
  if (wasHalfOpen && cooldownMs > 0) cooldownMs = Math.round(cooldownMs * 1.5);
  // 绝对时钟：重启后按 now 计算剩余，不重算整段（避免"重启加刑"）
  if (cooldownMs > 0) s.cooldownUntilWall = Math.max(s.cooldownUntilWall || 0, now + cooldownMs);
  writeState(doc);
  return {
    kind: legacyKind(sig),
    signal: sig,
    circuit: s.circuit,
    cooldownMs,
    action,
    permanent: sig === 'ban_confirmed',
    note: `${s.cooldownReason}，静默 ${Math.round(cooldownMs / 60000)} 分钟`,
  };
}

/** 记录一次成功：清冷却、退避折半、成功连击 +1、熔断器回到 CLOSED */
export function noteSuccess(accountId, cfg = AB_DEFAULTS, now = Date.now()) {
  const doc = readState();
  const s = accountState(doc, accountId);
  s.cooldownUntilWall = 0; // 成功一次即解除冷却
  s.suspectedBan = false;
  s.cooldownReason = '';
  s.consecutiveFailures = 0;
  s.circuit = 'CLOSED';
  s.probePending = false;
  s.probeAt = 0;
  s.authExpired = false;
  s.lastSignal = '';
  s.intervalScale = Math.max(1, (s.intervalScale || 1) / 2);
  s.successStreak = (s.successStreak || 0) + 1;
  writeState(doc);
  return { intervalScale: s.intervalScale, successStreak: s.successStreak, circuit: 'CLOSED' };
}

// ---------------------------------------------------------------------------
// 三级配额控制器 + 夜间节律 + 有界等待 + 熔断检查
// ---------------------------------------------------------------------------
function localHour(now, tzOffsetMin) {
  const offset = Number(tzOffsetMin ?? 0);
  const t = (now + offset * 60000) / 3600000;
  return ((t % 24) + 24) % 24;
}
function isQuiet(now, cfg, tzOffsetMin) {
  const h = localHour(now, tzOffsetMin);
  const { quietStartHour: a, quietEndHour: b } = cfg;
  return a < b ? (h >= a && h < b) : (h >= a || h < b); // 支持跨午夜
}
function effectiveCaps(cfg, now, tzOffsetMin) {
  const q = isQuiet(now, cfg, tzOffsetMin) ? cfg.quietRatio : 1;
  return {
    minute: Math.max(1, Math.round(cfg.maxPerMinute * q)),
    hour: Math.max(1, Math.round(cfg.maxPerHour * q)),
    day: Math.max(1, Math.round(cfg.maxPerDay * q)),
    quiet: q < 1,
  };
}

/**
 * 请求前检查并占位。返回：
 *   { ok:true, waitMs, scale, quiet }  —— 可以发（可能需等 waitMs）
 *   { ok:false, waitMs, reason, cooldownMs } —— 熔断中，本次应直接失败
 * 说明：本函数只计算，不真正 sleep；调用方自行 await。
 */
export function acquire(accountId, cfg = AB_DEFAULTS, now = Date.now(), tzOffsetMin = 0) {
  if (cfg.enabled === false) return { ok: true, waitMs: 0, scale: 1, quiet: false, disabled: true };
  const doc = readState();
  const s = accountState(doc, accountId);
  // 永久状态：确证封禁 / 登录失效直接拒绝（不参与自动恢复）
  if (s.bannedPermanent) {
    return { ok: false, waitMs: 0, reason: '账号确证封禁（永久摘除）', cooldownMs: 0, scale: s.intervalScale || 1, permanent: true, circuit: 'OPEN' };
  }
  if (s.authExpired) {
    return { ok: false, waitMs: 0, reason: '登录态失效（等待重新登录）', cooldownMs: 0, scale: s.intervalScale || 1, authExpired: true, circuit: 'OPEN' };
  }
  // 熔断器：OPEN 且冷却未到期 → 拒绝；到期 → 进入 HALF_OPEN 放行单次探测
  const cooldownMs = Math.max(0, (s.cooldownUntilWall || 0) - now);
  if (cooldownMs > 0) {
    return { ok: false, waitMs: cooldownMs, reason: s.cooldownReason || '风控冷却', cooldownMs, scale: s.intervalScale, circuit: 'OPEN' };
  }
  let probe = false;
  if (s.circuit === 'OPEN' || s.circuit === 'HALF_OPEN') {
    // 探测超时保护：上次探测长期无结果，允许重新探测
    if (s.probePending && s.probeAt && now - s.probeAt > (cfg.halfOpenProbeTimeoutMs || AB_DEFAULTS.halfOpenProbeTimeoutMs)) {
      s.probePending = false;
    }
    if (s.probePending) {
      return { ok: false, waitMs: 0, reason: '半开探测进行中（单次探测未结束）', cooldownMs: 0, scale: s.intervalScale, circuit: 'HALF_OPEN' };
    }
    s.circuit = 'HALF_OPEN';
    s.probePending = true;
    s.probeAt = now;
    writeState(doc);
    probe = true;
  }
  const caps = effectiveCaps(cfg, now, tzOffsetMin);
  const starts = Array.isArray(s.starts) ? s.starts : [];
  const winCount = (ms) => starts.filter((x) => now - (x.t || x) < ms).length;
  const m = winCount(60000), h = winCount(3600000), d = winCount(86400000);
  // 账号级 RPM（v4.0）：独立于全局三级配额，默认 20/min，可由 cfg.perAccountRpm 或账号 rpmLimit 覆盖
  const rpmLimit = Math.max(1, Number(cfg.perAccountRpm || AB_DEFAULTS.perAccountRpm));
  const rpmResetAt = starts.length
    ? Math.min(...starts.filter((x) => now - (x.t || x) < 60000).map((x) => (x.t || x) + 60000))
    : now;
  if (m >= rpmLimit) {
    const oldest = starts.filter((x) => now - (x.t || x) < 60000).sort((a, b) => (a.t || a) - (b.t || b))[0];
    const wait = Math.max(0, (oldest?.t || oldest || now) + 60000 - now);
    return {
      ok: false, waitMs: wait, reason: `账号级 RPM 限流（${m}/${rpmLimit}）`, cooldownMs: 0, scale: s.intervalScale || 1, rpmLimited: true,
      circuit: probe ? 'HALF_OPEN' : (s.circuit || 'CLOSED'), usage: { minute: m, hour: h, day: d, caps, rpm: { used: m, limit: rpmLimit, resetAt: rpmResetAt } },
    };
  }
  let waitMs = 0;
  let reason = '';
  // 分钟级最强：等最老那次滑出（有界）
  if (m >= caps.minute && starts.length) {
    const oldest = starts.filter((x) => now - (x.t || x) < 60000).sort((a, b) => (a.t || a) - (b.t || b))[0];
    waitMs = Math.max(waitMs, (oldest?.t || oldest) + 60000 - now);
    reason = '分钟配额';
  }
  if (h >= caps.hour && starts.length) {
    const oldest = starts.filter((x) => now - (x.t || x) < 3600000).sort((a, b) => (a.t || a) - (b.t || b))[0];
    waitMs = Math.max(waitMs, (oldest?.t || oldest) + 3600000 - now);
    reason = '小时配额';
  }
  if (d >= caps.day) {
    // 日级不等待（等一天不现实），直接拒绝
    return { ok: false, waitMs: 0, reason: '日配额已用尽', cooldownMs: 0, scale: s.intervalScale, dayLimited: true, circuit: probe ? 'HALF_OPEN' : (s.circuit || 'CLOSED') };
  }
  // 有界等待：超过上限则本次直接失败而不是干等
  if (waitMs > cfg.quotaWaitMaxMs) {
    return { ok: false, waitMs: 0, reason: `${reason}需等 ${Math.round(waitMs / 1000)}s（超过有界等待 ${Math.round(cfg.quotaWaitMaxMs / 1000)}s）`, cooldownMs: 0, scale: s.intervalScale, circuit: probe ? 'HALF_OPEN' : (s.circuit || 'CLOSED') };
  }
  return {
    ok: true, waitMs, scale: s.intervalScale || 1, quiet: caps.quiet, reason, probe,
    circuit: probe ? 'HALF_OPEN' : (s.circuit || 'CLOSED'),
    usage: { minute: m, hour: h, day: d, caps, rpm: { used: m, limit: rpmLimit, resetAt: rpmResetAt } },
  };
}

/** 真正发出请求时调用：清掉过期记录、登记本次时刻与模型、返回本账号当前间隔（含退避与抖动） */
export function onSend(accountId, modelId = '', cfg = AB_DEFAULTS, now = Date.now(), rng = Math.random) {
  const doc = readState();
  const s = accountState(doc, accountId);
  s.starts = (Array.isArray(s.starts) ? s.starts : []).filter((x) => now - (x.t || x) < 86400000);
  s.starts.push({ t: now, m: String(modelId || '').slice(0, 60) });
  writeState(doc);
  // 基础间隔在 [min,max] 内随 rng，再乘退避倍数，最后加 ±jitterRatio 抖动
  const base = cfg.minIntervalMs + rng() * Math.max(0, cfg.maxIntervalMs - cfg.minIntervalMs);
  const scaled = base * (s.intervalScale || 1);
  const jitter = 1 + (rng() * 2 - 1) * cfg.jitterRatio;
  return Math.round(Math.max(0, scaled * jitter));
}

/** 会话复用：为账号维护一个会话计数，达到上限才换（减少建会话往返，更像真人连续追问） */
export function sessionUse(accountId, cfg = AB_DEFAULTS) {
  const doc = readState();
  const s = accountState(doc, accountId);
  s.sessionUses = (s.sessionUses || 0) + 1;
  const reuse = s.sessionUses % Math.max(1, cfg.sessionReuseCalls);
  writeState(doc);
  return { reuse, fresh: reuse === 1, count: s.sessionUses };
}

/** 清空某账号状态（面板「重置防封状态」） */
export function resetAntiban(accountId) {
  const doc = readState();
  if (accountId) delete doc[accountId];
  else for (const k of Object.keys(doc)) delete doc[k];
  writeState(doc);
}

/**
 * 审计内置请求头自洽性（node/native 档用的固定 UA + Sec-CH-UA）。
 * 用于面板即使没填自定义 fingerprint 字段，也能看到内置基线是否自洽。
 */
export function auditBuiltin() {
  return auditFingerprint({
    ua: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
    secChUa: '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
    secChUaPlatform: 'Android',
    platform: 'Linux armv8l',
    deviceMemory: 8,
    timezone: '',
    language: 'zh-CN',
  });
}

/** 全量快照（面板总览） */
export function allSnapshots(now = Date.now()) {
  const doc = readState();
  const out = {};
  for (const id of Object.keys(doc)) out[id] = antibanSnapshot(id, now);
  return out;
}

// ---------------------------------------------------------------------------
// 指纹自洽审计（跨层一致性；只审计与提示，不伪造）
// ---------------------------------------------------------------------------
/**
 * 校验一组浏览器指纹参数是否自洽。返回 { ok, issues:[] }。
 * 依据：UA 版本要与 Sec-CH-UA 一致；platform 要与 UA 的 OS 一致；
 * 时区/语言要与 IP 归属地一致（这里只检查明显的 OS/UA 矛盾与 deviceMemory 越界）。
 */
export function auditFingerprint(fp = {}) {
  const issues = [];
  const ua = String(fp.ua || '');
  const platform = String(fp.platform || '');
  const chPlatform = String(fp.secChUaPlatform || '');
  const chUa = String(fp.secChUa || '');
  const deviceMemory = Number(fp.deviceMemory || 0);
  const tz = String(fp.timezone || '');
  const lang = String(fp.language || '');

  const m = ua.match(/Chrome\/(\d+)/);
  if (m && chUa && !chUa.includes(`v="${m[1]}"`) && !chUa.includes(`;v=${m[1]}`) && !chUa.includes(`"${m[1]}"`)) {
    issues.push(`UA 版本 Chrome/${m[1]} 与 Sec-CH-UA(${chUa}) 不一致`);
  }
  const uaOS = /Windows/i.test(ua) ? 'Windows' : /Mac OS X/i.test(ua) ? 'macOS' : /Android/i.test(ua) ? 'Android' : /Linux/i.test(ua) ? 'Linux' : '';
  // navigator.platform 的合法值：Windows→Win32，macOS→MacIntel，Linux→Linux x86_64，Android→Linux armv8l
  const PLATFORM_OK = { Windows: ['win32', 'windows'], macOS: ['macintel', 'mac'], Linux: ['linux'], Android: ['linux', 'android'] };
  if (uaOS && platform && !(PLATFORM_OK[uaOS] || []).some((p) => platform.toLowerCase().includes(p))) {
    issues.push(`UA 系统(${uaOS}) 与 navigator.platform(${platform}) 矛盾`);
  }
  if (chPlatform && uaOS && chPlatform.toLowerCase() !== uaOS.toLowerCase() &&
      !(chPlatform === 'macOS' && uaOS === 'macOS')) {
    issues.push(`UA 系统(${uaOS}) 与 Sec-CH-UA-Platform(${chPlatform}) 矛盾`);
  }
  // deviceMemory 规范上限就是 8，报 16/32 必改过
  if (deviceMemory > 8) issues.push(`deviceMemory=${deviceMemory} 超过规范上限 8，是伪装特征`);
  // 常见低级矛盾：东八区时区 + 英文地区；美区时区 + 简体中文（仅提示，不算错）
  if (/Asia\/Shanghai/i.test(tz) && /^en/i.test(lang)) issues.push('东八区时区配英文语言，地理画像不自洽');
  if (/America\//i.test(tz) && /^zh/i.test(lang)) issues.push('美区时区配中文语言，地理画像不自洽');
  return { ok: issues.length === 0, issues };
}
