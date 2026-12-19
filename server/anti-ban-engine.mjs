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
    cooldownReason: '',
  });
}

/** 读取某账号的防封快照（面板用，不含敏感信息） */
export function antibanSnapshot(accountId, now = Date.now()) {
  const doc = readState();
  const s = doc[accountId];
  if (!s) return { active: false, perMinute: 0, perHour: 0, perDay: 0, intervalScale: 1, cooldownMs: 0, risk: '' };
  const starts = Array.isArray(s.starts) ? s.starts : [];
  return {
    active: true,
    perMinute: starts.filter((x) => now - (x.t || x) < 60000).length,
    perHour: starts.filter((x) => now - (x.t || x) < 3600000).length,
    perDay: starts.filter((x) => now - (x.t || x) < 86400000).length,
    intervalScale: s.intervalScale || 1,
    cooldownMs: Math.max(0, (s.cooldownUntilWall || 0) - now),
    risk: s.lastRiskKind || '',
    suspectedBan: !!s.suspectedBan,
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

/** 记录一次失败：按信号分级更新冷却/退避。返回供调用方展示的说明。 */
export function noteFailure(accountId, signal, cfg = AB_DEFAULTS, now = Date.now()) {
  const doc = readState();
  const s = accountState(doc, accountId);
  const kind = classifyRisk(signal);
  s.lastRiskKind = kind || signal?.message || 'unknown';
  if (!kind || kind === 'technical') {
    // 技术问题：不计风控，但轻微退避一次（避免密集重试）
    s.intervalScale = Math.min(cfg.maxIntervalScale, Math.max(1, s.intervalScale * 1.25));
    writeState(doc);
    return { kind: 'technical', cooldownMs: 0, note: '技术问题，未计入风控' };
  }
  s.successStreak = 0;
  s.consecutiveFailures = (s.consecutiveFailures || 0) + 1;
  s.intervalScale = Math.min(cfg.maxIntervalScale, s.intervalScale * 2);
  let cooldownMs = 0;
  if (kind === 'rate' || kind === 'empty') {
    cooldownMs = cfg.cooldownRateMs;
    s.cooldownReason = '软限流';
  } else if (kind === 'ban' || s.consecutiveFailures >= cfg.banAfterFails) {
    cooldownMs = cfg.cooldownBanMs;
    s.suspectedBan = true;
    s.cooldownReason = '疑似封号';
  } else if (kind === 'quota') {
    cooldownMs = Math.min(cfg.cooldownRateMs, 5 * 60 * 1000);
    s.cooldownReason = '额度耗尽';
  }
  // 关键：用绝对时钟；重启后按 now 计算剩余，不重算整段（避免"重启加刑"）
  s.cooldownUntilWall = Math.max(s.cooldownUntilWall || 0, now + cooldownMs);
  writeState(doc);
  return { kind, cooldownMs, note: `${s.cooldownReason}，静默 ${Math.round(cooldownMs / 60000)} 分钟` };
}

/** 记录一次成功：清冷却、退避折半、成功连击 +1 */
export function noteSuccess(accountId, cfg = AB_DEFAULTS, now = Date.now()) {
  const doc = readState();
  const s = accountState(doc, accountId);
  s.cooldownUntilWall = 0; // 成功一次即解除冷却
  s.suspectedBan = false;
  s.cooldownReason = '';
  s.consecutiveFailures = 0;
  s.intervalScale = Math.max(1, s.intervalScale / 2);
  s.successStreak = (s.successStreak || 0) + 1;
  writeState(doc);
  return { intervalScale: s.intervalScale, successStreak: s.successStreak };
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
  // 熔断：绝对时钟剩余
  const cooldownMs = Math.max(0, (s.cooldownUntilWall || 0) - now);
  if (cooldownMs > 0) {
    return { ok: false, waitMs: cooldownMs, reason: s.cooldownReason || '风控冷却', cooldownMs, scale: s.intervalScale };
  }
  const caps = effectiveCaps(cfg, now, tzOffsetMin);
  const starts = Array.isArray(s.starts) ? s.starts : [];
  const winCount = (ms) => starts.filter((x) => now - (x.t || x) < ms).length;
  const m = winCount(60000), h = winCount(3600000), d = winCount(86400000);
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
    return { ok: false, waitMs: 0, reason: '日配额已用尽', cooldownMs: 0, scale: s.intervalScale, dayLimited: true };
  }
  // 有界等待：超过上限则本次直接失败而不是干等
  if (waitMs > cfg.quotaWaitMaxMs) {
    return { ok: false, waitMs: 0, reason: `${reason}需等 ${Math.round(waitMs / 1000)}s（超过有界等待 ${Math.round(cfg.quotaWaitMaxMs / 1000)}s）`, cooldownMs: 0, scale: s.intervalScale };
  }
  return { ok: true, waitMs, scale: s.intervalScale || 1, quiet: caps.quiet, reason, usage: { minute: m, hour: h, day: d, caps } };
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
