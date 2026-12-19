import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyRisk, noteFailure, noteSuccess, acquire, onSend,
  antibanSnapshot, auditFingerprint, resetAntiban, AB_DEFAULTS,
} from '../server/anti-ban-engine.mjs';

const CFG = { ...AB_DEFAULTS };

test('风控分级：技术性问题不算风控', () => {
  assert.equal(classifyRisk({ status: 500, message: 'upstream error' }), 'technical');
  assert.equal(classifyRisk({ code: '40301', message: 'INVALID_POW' }), 'technical');
  assert.equal(classifyRisk({ message: 'token invalid' }), 'technical');
  assert.equal(classifyRisk({ code: '40003', message: 'authorization failed' }), 'technical');
});

test('风控分级：429 优先于封禁关键词', () => {
  // 限流响应体常带"频繁/风控"字样，必须先判 rate 而不是 ban
  assert.equal(classifyRisk({ status: 429, message: '操作过于频繁' }), 'rate');
  assert.equal(classifyRisk({ code: '40029', message: 'rate limit' }), 'rate');
});

test('风控分级：封禁/配额/空流/无文案403', () => {
  assert.equal(classifyRisk({ status: 403, message: '账号已被封禁' }), 'ban');
  assert.equal(classifyRisk({ message: '今日额度已用尽' }), 'quota');
  assert.equal(classifyRisk({ empty: true }), 'empty');
  assert.equal(classifyRisk({ status: 403, message: '' }), 'rate');
});

test('风控分级：正常失败返回 null', () => {
  assert.equal(classifyRisk({ status: 400, message: 'bad request' }), null);
});

test('熔断：软限流冷却 15min，且用绝对时钟', () => {
  resetAntiban('t-rate');
  const now = 1_700_000_000_000;
  // v4.0：429 带 retry-after = 软限流（无 retry-after 归硬限流 30min，见 v4 测试）
  const r = noteFailure('t-rate', { status: 429, message: 'too many', retryAfter: 30 }, CFG, now);
  assert.equal(r.kind, 'rate');
  assert.equal(r.signal, 'soft_rate');
  assert.equal(r.cooldownMs, CFG.cooldownRateMs);
  const snap = antibanSnapshot('t-rate', now);
  assert.ok(snap.cooldownMs > 0);
  assert.equal(snap.risk, 'rate');
  assert.equal(snap.signal, 'soft_rate');
  // 重启后（现在时间前进 5min）剩余应减少，而不是重新冷却 15min
  const snap2 = antibanSnapshot('t-rate', now + 5 * 60_000);
  assert.ok(snap2.cooldownMs < snap.cooldownMs);
  assert.ok(Math.abs(snap2.cooldownMs - (CFG.cooldownRateMs - 5 * 60_000)) < 1000);
});

test('熔断：疑似封号 6h（连续失败升级）', () => {
  resetAntiban('t-ban');
  const now = 1_700_000_000_000;
  noteFailure('t-ban', { status: 403, message: '账号被封禁' }, CFG, now);
  const snap = antibanSnapshot('t-ban', now);
  assert.equal(snap.cooldownMs, CFG.cooldownBanMs);
  assert.equal(snap.suspectedBan, true);
});

test('成功解除冷却并让退避折半', () => {
  resetAntiban('t-ok');
  const now = 1_700_000_000_000;
  noteFailure('t-ok', { status: 429, message: 'rate' }, CFG, now);
  assert.ok(antibanSnapshot('t-ok', now).cooldownMs > 0);
  noteSuccess('t-ok', CFG, now);
  assert.equal(antibanSnapshot('t-ok', now).cooldownMs, 0);
});

test('技术问题不计风控（不冷却）', () => {
  resetAntiban('t-tech');
  const now = 1_700_000_000_000;
  const r = noteFailure('t-tech', { status: 500, message: 'network timeout' }, CFG, now);
  assert.equal(r.kind, 'technical');
  assert.equal(antibanSnapshot('t-tech', now).cooldownMs, 0);
});

test('三级配额：分钟级打满后有界等待', () => {
  resetAntiban('t-quota');
  const now = 1_700_000_000_000;
  // 用接近 now 的时刻填满 1 分钟窗口（等待约 55s 会超过 25s 有界上限）
  for (let i = 0; i < CFG.maxPerMinute; i++) onSend('t-quota', 'deepseek-v4-flash', CFG, now - (CFG.maxPerMinute - i) * 15000, () => 0.5);
  const dec = acquire('t-quota', CFG, now);
  // 最老一次在 now-45s，需再等 15s 滑出窗口 → 在有界等待 25s 内，应 ok=true
  assert.equal(dec.ok, true);
  assert.ok(dec.waitMs > 0, '分钟配额打满应产生等待');
  assert.ok(dec.waitMs <= CFG.quotaWaitMaxMs);
});

test('三级配额：日级打满直接拒绝', () => {
  resetAntiban('t-day');
  const now = 1_700_000_000_000;
  const cfg = { ...CFG, maxPerMinute: 100, maxPerHour: 100, maxPerDay: 1 };
  onSend('t-day', 'm', cfg, now - 1000, () => 0.5);
  const dec = acquire('t-day', cfg, now);
  assert.equal(dec.ok, false);
  assert.equal(dec.dayLimited, true);
});

test('夜间节律：深夜配额降低到 1/4', () => {
  resetAntiban('t-night');
  const now = 1_700_000_000_000;
  // UTC 时刻对应东八区约凌晨 3 点需计算；直接构造 tz 使 localHour 落在 3
  const tz = 3 * 60; // 让 now(UTC 0 点附近) + 3h → 约 3 点，简化用 0 时刻
  const baseTz = tzOffsetForHour(now, 3);
  const day = acquire('t-night', CFG, now, 0);
  const night = acquire('t-night', CFG, now, baseTz);
  assert.equal(night.usage.caps.minute, Math.max(1, Math.round(CFG.maxPerMinute * CFG.quietRatio)));
  assert.ok(night.usage.caps.minute < day.usage.caps.minute);
  assert.equal(night.quiet, true);
});

test('退避间隔：连续失败后 onSend 返回更大间隔', () => {
  resetAntiban('t-scale');
  const now = 1_700_000_000_000;
  const normal = onSend('t-scale', 'm', CFG, now, () => 0.5);
  noteFailure('t-scale', { status: 429, message: 'rate' }, CFG, now);
  const backed = onSend('t-scale', 'm', CFG, now + 1000, () => 0.5);
  assert.ok(backed > normal, `退避后 ${backed} 应大于正常 ${normal}`);
});

test('指纹自洽审计：UA 与 Sec-CH-UA 版本矛盾被识别', () => {
  const r = auditFingerprint({
    ua: 'Mozilla/5.0 Chrome/124.0.0.0 Safari/537.36',
    secChUa: '"Chromium";v="120", "Google Chrome";v="120"',
    platform: 'Win32', secChUaPlatform: 'Windows', deviceMemory: 8,
  });
  assert.equal(r.ok, false);
  assert.ok(r.issues.some((i) => i.includes('Sec-CH-UA')));
});

test('指纹自洽审计：deviceMemory 越界被识别', () => {
  const r = auditFingerprint({ ua: 'Chrome/124', deviceMemory: 16 });
  assert.equal(r.ok, false);
  assert.ok(r.issues.some((i) => i.includes('deviceMemory')));
});

test('指纹自洽审计：完全自洽返回 ok', () => {
  const r = auditFingerprint({
    ua: 'Mozilla/5.0 (Windows NT 10.0) Chrome/124.0.0.0 Safari/537.36',
    secChUa: '"Chromium";v="124", "Google Chrome";v="124"',
    platform: 'Win32', secChUaPlatform: 'Windows', deviceMemory: 8,
    timezone: 'Asia/Shanghai', language: 'zh-CN',
  });
  assert.equal(r.ok, true);
});

// 辅助：求让 now 落在目标本地小时的 tz 偏移（分钟）
function tzOffsetForHour(now, hour) {
  const utcHour = new Date(now).getUTCHours();
  return ((hour - utcHour + 24) % 24) * 60;
}
