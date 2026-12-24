// v4.7 测试：半自动浏览器登录（渠道表 / 凭据提取 / 不支持的渠道与不可用环境）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dsv4-guided-'));
process.env.DSH_WEBAI_GATEWAY_STATE = TMP;

const guided = await import('../server/guided-login.mjs');

test('渠道表：四个可用渠道都有独立登录页与必需凭据', () => {
  for (const ch of ['doubao', 'qwen', 'kimi', 'spark']) {
    const d = guided.CHANNEL_LOGIN[ch];
    assert.ok(d, '缺少渠道 ' + ch);
    assert.match(d.url, /^https:\/\//);
    assert.ok(d.cookies.length >= 1);
    assert.ok(d.hint.length > 0);
  }
  assert.deepEqual(guided.CHANNEL_LOGIN.doubao.cookies, ['sessionid', 'sessionid_ss']);
  assert.deepEqual(guided.CHANNEL_LOGIN.kimi.cookies, ['kimi-auth']);
  assert.deepEqual(guided.CHANNEL_LOGIN.spark.cookies, ['ssoSessionId']);
});

test('extractCredential：从 cookie 取出必需凭据并拼出该渠道的 Cookie 头', () => {
  const cookies = [
    { name: 'sessionid', value: 'abcdef1234567890', domain: '.doubao.com', path: '/' },
    { name: 'other', value: 'x', domain: '.other.com', path: '/' },
    { name: 'sid_guard', value: 'y', domain: '.doubao.com', path: '/' },
  ];
  const out = guided.extractCredential('doubao', cookies, {});
  assert.equal(out.ok, true);
  assert.equal(out.token, 'abcdef1234567890');
  assert.equal(out.source, 'cookie:sessionid');
  assert.match(out.cookie, /sessionid=abcdef1234567890/);
  assert.ok(!out.cookie.includes('other.com'));
  assert.ok(out.cookie.includes('sid_guard=y'));
});

test('extractCredential：kimi / spark 用各自 cookie 名', () => {
  const kimi = guided.extractCredential('kimi', [{ name: 'kimi-auth', value: 'k'.repeat(20), domain: '.kimi.com' }]);
  assert.equal(kimi.ok, true);
  assert.equal(kimi.source, 'cookie:kimi-auth');

  const spark = guided.extractCredential('spark', [{ name: 'ssoSessionId', value: 's'.repeat(20), domain: '.xfyun.cn' }]);
  assert.equal(spark.ok, true);
  assert.equal(spark.source, 'cookie:ssoSessionId');
});

test('extractCredential：qwen 支持从 localStorage 的 access_token 回退', () => {
  const out = guided.extractCredential('qwen', [], { access_token: 'q'.repeat(24) });
  assert.equal(out.ok, true);
  assert.equal(out.token, 'q'.repeat(24));
  assert.equal(out.source, 'localStorage:access_token');
});

test('extractCredential：未登录时失败并给出缺什么的可读原因', () => {
  const out = guided.extractCredential('kimi', [{ name: 'theme', value: 'dark', domain: '.kimi.com' }], {});
  assert.equal(out.ok, false);
  assert.match(out.reason, /kimi-auth/);
  assert.match(out.reason, /theme/);
  const unknown = guided.extractCredential('nope', [], {});
  assert.equal(unknown.ok, false);
  assert.match(unknown.reason, /未知渠道/);
});

test('startGuidedLogin：未知渠道 / 已封禁渠道直接拒绝，不启动浏览器', async () => {
  const bad = await guided.startGuidedLogin({ channel: 'nope' });
  assert.equal(bad.ok, false);
  assert.match(bad.message, /未知渠道/);

  const banned = await guided.startGuidedLogin({ channel: 'yuanbao' });
  assert.equal(banned.ok, false);
  // 元宝不在半自动登录渠道表里（已封禁）：拒绝启动，给出可读原因
  assert.match(banned.message, /未知渠道|封禁/);
});

test('guidedSupported：返回结构与渠道清单（不要求本机真的有浏览器）', () => {
  const s = guided.guidedSupported();
  assert.equal(typeof s.supported, 'boolean');
  assert.equal(typeof s.gui, 'boolean');
  assert.ok(Array.isArray(s.channels));
  assert.equal(s.channels.length, 4);
  assert.ok(s.channels.every((c) => c.id && c.name && c.cookie));
  // 元宝不在半自动列表里
  assert.ok(!s.channels.some((c) => c.id === 'yuanbao'));
});

test('cancelGuided / guidedStatus：未知会话返回 null', () => {
  assert.equal(guided.guidedStatus('missing'), null);
  assert.equal(guided.cancelGuided('missing'), null);
});
