// 账号级智能路由 + AIMD 自适应预算 单元测试
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isAccountUsable,
  healthScore,
  selectAccount,
  classifyFailure,
  shouldReduceBudget,
  ROUTE_STRATEGIES,
  DEFAULT_STRATEGY,
} from '../server/account-router.mjs';

const NOW = 1_700_000_000_000;
const acc = (over = {}) => ({
  id: Math.random().toString(36).slice(2, 8),
  label: 'acc',
  status: 'ok',
  failures: 0,
  reloginFailures: 0,
  ...over,
});

// ---------- isAccountUsable ----------
test('可用: 正常账号可用', () => {
  assert.equal(isAccountUsable(acc(), NOW), true);
});

test('可用: 冷却/禁用/封禁/禁言/失效都退出候选', () => {
  assert.equal(isAccountUsable(acc({ cooldownUntil: NOW + 1000 }), NOW), false);
  assert.equal(isAccountUsable(acc({ disabled: true }), NOW), false);
  assert.equal(isAccountUsable(acc({ banned: true }), NOW), false);
  assert.equal(isAccountUsable(acc({ muted: true }), NOW), false);
  assert.equal(isAccountUsable(acc({ mutedUntil: NOW + 1000 }), NOW), false);
  assert.equal(isAccountUsable(acc({ status: 'authExpired' }), NOW), false);
});

test('可用: 已过期的冷却/禁言视为可用', () => {
  assert.equal(isAccountUsable(acc({ cooldownUntil: NOW - 1000 }), NOW), true);
  assert.equal(isAccountUsable(acc({ mutedUntil: NOW - 1000 }), NOW), true);
});

// ---------- healthScore ----------
test('健康分: 失败越多分越低', () => {
  const a = acc({ failures: 0 });
  const b = acc({ failures: 3 });
  assert.ok(healthScore(a, NOW) > healthScore(b, NOW));
});

test('健康分: 空闲越久分越高（封顶 +30）', () => {
  const fresh = acc({ lastUsedAt: NOW });
  const idle = acc({ lastUsedAt: NOW - 10 * 60_000 });
  assert.ok(healthScore(idle, NOW) > healthScore(fresh, NOW));
  assert.ok(healthScore(acc({ lastUsedAt: 0 }), NOW) <= 130);
});

test('健康分: 有密码/指纹的号加分', () => {
  const bare = acc();
  const rich = acc({ hasPassword: true, hasFingerprint: true });
  assert.equal(healthScore(rich, NOW) - healthScore(bare, NOW), 10);
});

// ---------- selectAccount ----------
test('选号: 显式 prefer 最高优先', () => {
  const a = acc({ id: 'a' });
  const b = acc({ id: 'b', lastUsedAt: 0 });
  const r = selectAccount({ accounts: [a, b], prefer: 'a', now: NOW });
  assert.equal(r.account.id, 'a');
  assert.equal(r.reason, 'prefer');
});

test('选号: prefer 的号不可用时回退到策略', () => {
  const dead = acc({ id: 'dead', cooldownUntil: NOW + 1000 });
  const ok = acc({ id: 'ok' });
  const r = selectAccount({ accounts: [dead, ok], prefer: 'dead', now: NOW });
  assert.equal(r.account.id, 'ok');
});

test('选号: 会话亲和 prefer 未命中时绑定会话归属账号', () => {
  const a = acc({ id: 'a' });
  const b = acc({ id: 'b' });
  const r = selectAccount({ accounts: [a, b], sessionAccountId: 'b', now: NOW });
  assert.equal(r.account.id, 'b');
  assert.equal(r.reason, 'session-affinity');
});

test('选号: idle-first 选最久没用的号', () => {
  const a = acc({ id: 'a', lastUsedAt: NOW - 1000 });
  const b = acc({ id: 'b', lastUsedAt: NOW - 60_000 });
  const r = selectAccount({ accounts: [a, b], strategy: 'idle-first', now: NOW });
  assert.equal(r.account.id, 'b');
  assert.equal(r.reason, 'idle-first');
});

test('选号: least-fail 选失败最少的号', () => {
  const a = acc({ id: 'a', failures: 5, lastUsedAt: 0 });
  const b = acc({ id: 'b', failures: 0, lastUsedAt: NOW });
  const r = selectAccount({ accounts: [a, b], strategy: 'least-fail', now: NOW });
  assert.equal(r.account.id, 'b');
});

test('选号: exclude 的号不会入选', () => {
  const a = acc({ id: 'a', lastUsedAt: 0 });
  const b = acc({ id: 'b', lastUsedAt: NOW - 60_000 });
  const r = selectAccount({ accounts: [a, b], exclude: new Set(['b']), now: NOW });
  assert.equal(r.account.id, 'a');
});

test('选号: 全部不可用时返回 null', () => {
  const dead = acc({ cooldownUntil: NOW + 1000 });
  const r = selectAccount({ accounts: [dead], now: NOW });
  assert.equal(r.account, null);
  assert.equal(r.reason, 'no-usable-account');
});

test('选号: round-robin 按游标轮转', () => {
  const list = [acc({ id: 'a', order: 1 }), acc({ id: 'b', order: 2 })];
  assert.equal(selectAccount({ accounts: list, strategy: 'round-robin', rrIndex: 0, now: NOW }).account.id, 'a');
  assert.equal(selectAccount({ accounts: list, strategy: 'round-robin', rrIndex: 1, now: NOW }).account.id, 'b');
  assert.equal(selectAccount({ accounts: list, strategy: 'round-robin', rrIndex: 2, now: NOW }).account.id, 'a');
});

test('选号: 默认策略为 idle-first，且策略常量完整', () => {
  assert.equal(DEFAULT_STRATEGY, 'idle-first');
  assert.deepEqual(ROUTE_STRATEGIES.sort(), ['health-first', 'idle-first', 'least-fail', 'round-robin']);
});

// ---------- classifyFailure ----------
test('风控分类: 40301 / INVALID_POW 是技术问题，不算风控', () => {
  assert.equal(classifyFailure({ code: '40301' }), 'technical');
  assert.equal(classifyFailure({ code: 'INVALID_POW' }), 'technical');
  assert.equal(classifyFailure({ kind: 'pow' }), 'technical');
  assert.equal(classifyFailure({ kind: 'transport' }), 'technical');
});

test('风控分类: 429 / 禁言 / 封号是真风控', () => {
  assert.equal(classifyFailure({ kind: 'rate' }), 'rate-limited');
  assert.equal(classifyFailure({ kind: 'mute' }), 'muted');
  assert.equal(classifyFailure({ kind: 'banned' }), 'banned');
});

test('风控分类: auth / challenge / unknown 独立', () => {
  assert.equal(classifyFailure({ kind: 'auth' }), 'auth');
  assert.equal(classifyFailure({ code: '40303' }), 'challenge');
  assert.equal(classifyFailure({ kind: 'upstream' }), 'unknown');
});

test('预算回撤: 只有真风控信号才回撤', () => {
  assert.equal(shouldReduceBudget('rate-limited'), true);
  assert.equal(shouldReduceBudget('banned'), true);
  assert.equal(shouldReduceBudget('muted'), true);
  assert.equal(shouldReduceBudget('technical'), false);
  assert.equal(shouldReduceBudget('auth'), false);
  assert.equal(shouldReduceBudget('challenge'), false);
  assert.equal(shouldReduceBudget('unknown'), false);
});
