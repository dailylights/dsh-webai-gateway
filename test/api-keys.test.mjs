// v4.7 测试：接入密钥（鉴权 / 每日额度 / 每分钟限额 / 掩码）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dsv4-apikey-'));
process.env.DSH_WEBAI_GATEWAY_STATE = TMP;

const keys = await import('../server/api-keys.mjs');

const req = (headers = {}) => ({ headers });
const cfgWith = (list) => ({ apiKeys: list });
const K1 = 'sk-dsw-test-key-aaaaaaaaaaaa';
const K2 = 'sk-dsw-test-key-bbbbbbbbbbbb';

test('normalizeKeys：丢掉过短/重复 key，补齐 id 与数值字段', () => {
  const list = keys.normalizeKeys([
    { key: 'short' },
    { key: K1, label: '主 key', dailyQuota: '10', rpm: '5' },
    { key: K1, label: '重复' },
    { key: K2 },
    null,
  ]);
  assert.equal(list.length, 2);
  assert.equal(list[0].key, K1);
  assert.equal(list[0].dailyQuota, 10);
  assert.equal(list[0].rpm, 5);
  assert.ok(list[0].id.length > 0);
  assert.notEqual(list[0].id, list[1].id);
});

test('未配置 key：required=false 直接放行（保持旧的本机行为）', () => {
  keys.resetKeyUsage();
  const r = keys.authorize(req(), cfgWith([]));
  assert.equal(r.required, false);
  assert.equal(r.ok, true);
});

test('缺少 / 错误 / 正确 key 的行为', () => {
  keys.resetKeyUsage();
  const cfg = cfgWith([{ id: 'k1', key: K1 }]);
  const missing = keys.authorize(req(), cfg);
  assert.equal(missing.required, true);
  assert.equal(missing.ok, false);
  assert.equal(missing.status, 401);
  assert.equal(missing.code, 'API_KEY_REQUIRED');

  const wrong = keys.authorize(req({ authorization: 'Bearer sk-nope-000000000' }), cfg);
  assert.equal(wrong.status, 401);
  assert.equal(wrong.code, 'API_KEY_INVALID');

  const ok = keys.authorize(req({ authorization: 'Bearer ' + K1 }), cfg);
  assert.equal(ok.ok, true);
  assert.equal(ok.key.id, 'k1');

  const okAlt = keys.authorize(req({ 'x-api-key': K1 }), cfg);
  assert.equal(okAlt.ok, true);
});

test('每日额度用完后返回 429 + Retry-After 语义', () => {
  keys.resetKeyUsage();
  const cfg = cfgWith([{ id: 'q1', key: K1, dailyQuota: 2 }]);
  assert.equal(keys.authorize(req({ authorization: 'Bearer ' + K1 }), cfg).ok, true);
  assert.equal(keys.authorize(req({ authorization: 'Bearer ' + K1 }), cfg).ok, true);
  const third = keys.authorize(req({ authorization: 'Bearer ' + K1 }), cfg);
  assert.equal(third.ok, false);
  assert.equal(third.status, 429);
  assert.equal(third.code, 'API_KEY_QUOTA');
  assert.ok(third.retryAfterSec >= 1);
});

test('每分钟限额：第 N+1 次被拒，且按 key 独立计数', () => {
  keys.resetKeyUsage();
  const cfg = cfgWith([
    { id: 'r1', key: K1, rpm: 2 },
    { id: 'r2', key: K2, rpm: 2 },
  ]);
  const now = Date.now();
  assert.equal(keys.authorize(req({ authorization: 'Bearer ' + K1 }), cfg, { now }).ok, true);
  assert.equal(keys.authorize(req({ authorization: 'Bearer ' + K1 }), cfg, { now }).ok, true);
  const blocked = keys.authorize(req({ authorization: 'Bearer ' + K1 }), cfg, { now });
  assert.equal(blocked.code, 'API_KEY_RPM');
  // 另一个 key 不受影响
  assert.equal(keys.authorize(req({ authorization: 'Bearer ' + K2 }), cfg, { now }).ok, true);
  // 窗口滑过后恢复
  assert.equal(keys.authorize(req({ authorization: 'Bearer ' + K1 }), cfg, { now: now + 61000 }).ok, true);
});

test('快照只回掩码与今日用量，绝不回完整 key', () => {
  keys.resetKeyUsage();
  const cfg = cfgWith([{ id: 's1', key: K1, label: '测试', dailyQuota: 5 }]);
  keys.authorize(req({ authorization: 'Bearer ' + K1 }), cfg);
  const snap = keys.keySnapshot(cfg);
  assert.equal(snap.required, true);
  assert.equal(snap.keys.length, 1);
  assert.equal(snap.keys[0].usedToday, 1);
  assert.equal(snap.keys[0].dailyQuota, 5);
  assert.ok(!snap.keys[0].masked.includes(K1));
  assert.match(snap.keys[0].masked, /…/);
  assert.ok(!JSON.stringify(snap).includes(K1));
});

test('generateKey 每次不同且长度足够', () => {
  const a = keys.generateKey();
  const b = keys.generateKey();
  assert.notEqual(a, b);
  assert.ok(a.startsWith('sk-dsw-'));
  assert.ok(a.length >= 24);
});
