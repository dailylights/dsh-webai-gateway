// v4.0 升级测试：六类风控信号 / 熔断器三态 / 账号 RPM / 调度预设 / 设备审计 / 续期 / Responses API / 心跳
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { EventEmitter } from 'node:events';

// 使用独立临时状态目录，避免污染用户真实账号/配置
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dsv4-v4-'));
process.env.DSH_WEBAI_GATEWAY_STATE = TMP;

const ab = await import('../server/anti-ban-engine.mjs');
const metrics = await import('../server/metrics.mjs');
const store = await import('../server/accounts.mjs');
const ar = await import('../server/account-router.mjs');
const dev = await import('../server/device.mjs');
const refresh = await import('../server/token-refresh.mjs');
const probe = await import('../server/daily-probe.mjs');
const respBridge = await import('../server/responses-bridge.mjs');
const hbMod = await import('../server/sse-heartbeat.mjs');
const { selectAccount } = ar;

const CFG = { ...ab.AB_DEFAULTS };

test('六类风控信号：technical / soft_rate / hard_rate / ban_suspected / ban_confirmed / auth_expired', () => {
  // technical：PoW / 5xx / 网络
  assert.equal(ab.classifySignal({ status: 500, message: 'internal error' }), 'technical');
  assert.equal(ab.classifySignal({ code: '40301', message: 'INVALID_POW' }), 'technical');
  assert.equal(ab.classifySignal({ message: 'fetch failed' }), 'technical');
  // soft_rate：空流 / 429 带 retry-after / 配额 / 403 无文案
  assert.equal(ab.classifySignal({ empty: true }), 'soft_rate');
  assert.equal(ab.classifySignal({ status: 429, message: '操作过于频繁', retryAfter: 30 }), 'soft_rate');
  assert.equal(ab.classifySignal({ message: '今日额度已用尽' }), 'soft_rate');
  assert.equal(ab.classifySignal({ status: 403, message: '' }), 'soft_rate');
  // hard_rate：429 无 retry-after / 403 带限流语义 / 40029
  assert.equal(ab.classifySignal({ status: 429, message: 'too many requests' }), 'hard_rate');
  assert.equal(ab.classifySignal({ status: 403, message: '操作频繁，请稍后再试' }), 'hard_rate');
  assert.equal(ab.classifySignal({ code: '40029', message: '' }), 'hard_rate');
  // ban_suspected：封禁/禁言/风险设备关键词
  assert.equal(ab.classifySignal({ status: 403, message: '账号已被封禁' }), 'ban_suspected');
  assert.equal(ab.classifySignal({ status: 200, message: '你已被禁言' }), 'ban_suspected');
  assert.equal(ab.classifySignal({ message: '检测到风险设备' }), 'ban_suspected');
  // ban_confirmed：biz_code=10 / 50006 / 40012 / USER_IS_BANNED / 永久封禁
  assert.equal(ab.classifySignal({ code: '10', message: 'USER_IS_BANNED' }), 'ban_confirmed');
  assert.equal(ab.classifySignal({ code: '50006', message: 'muted' }), 'ban_confirmed');
  assert.equal(ab.classifySignal({ code: '40012', message: '' }), 'ban_confirmed');
  assert.equal(ab.classifySignal({ message: '账号已被永久封禁' }), 'ban_confirmed');
  // auth_expired：401 / INVALID_TOKEN
  assert.equal(ab.classifySignal({ status: 401, message: 'unauthorized' }), 'auth_expired');
  assert.equal(ab.classifySignal({ code: 'INVALID_TOKEN' }), 'auth_expired');
  assert.equal(ab.classifySignal({ status: 400, message: 'bad request' }), null);
});

test('六类信号动作：软/硬限流冷却差异、确证封禁永久摘除、登录失效拒绝', () => {
  ab.resetAntiban();
  const now = 1_700_000_000_000;
  const soft = ab.noteFailure('s-soft', { empty: true }, CFG, now);
  assert.equal(soft.signal, 'soft_rate');
  assert.equal(soft.action, 'switch');
  assert.equal(soft.cooldownMs, CFG.cooldownRateMs);

  const hard = ab.noteFailure('s-hard', { status: 429, message: 'too many' }, CFG, now);
  assert.equal(hard.signal, 'hard_rate');
  assert.equal(hard.cooldownMs, CFG.hardRateCooldownMs);
  assert.equal(ab.antibanSnapshot('s-hard', now).circuit, 'OPEN');

  const ban = ab.noteFailure('s-ban', { code: '10', message: 'USER_IS_BANNED' }, CFG, now);
  assert.equal(ban.signal, 'ban_confirmed');
  assert.equal(ban.action, 'remove');
  assert.equal(ban.permanent, true);
  assert.equal(ab.antibanSnapshot('s-ban', now).permanentBan, true);
  const denied = ab.acquire('s-ban', CFG, now + 365 * 24 * 3600 * 1000);
  assert.equal(denied.ok, false);
  assert.equal(denied.permanent, true);

  ab.resetAntiban('s-auth');
  const auth = ab.noteFailure('s-auth', { status: 401, message: 'unauthorized' }, CFG, now);
  assert.equal(auth.signal, 'auth_expired');
  assert.equal(ab.acquire('s-auth', CFG, now + 1000).authExpired, true);

  // 技术问题：不冷却、不打开熔断
  const tech = ab.noteFailure('s-tech', { status: 500, message: 'internal' }, CFG, now);
  assert.equal(tech.signal, 'technical');
  assert.equal(ab.antibanSnapshot('s-tech', now).cooldownMs, 0);
  assert.equal(ab.antibanSnapshot('s-tech', now).circuit, 'CLOSED');
});

test('熔断器三态：OPEN → 冷却到期 HALF_OPEN 单次探测 → 成功 CLOSED / 失败延长 OPEN', () => {
  ab.resetAntiban();
  const now = 1_700_000_000_000;
  ab.noteFailure('c-ok', { status: 429, message: 'too many' }, CFG, now);
  assert.equal(ab.circuitState('c-ok', now), 'OPEN');
  assert.equal(ab.acquire('c-ok', CFG, now + 1000).ok, false);

  const after = now + CFG.hardRateCooldownMs + 10;
  const probeDec = ab.acquire('c-ok', CFG, after);
  assert.equal(probeDec.ok, true);
  assert.equal(probeDec.probe, true);
  assert.equal(probeDec.circuit, 'HALF_OPEN');
  // 探测进行中，第二个请求必须被拒（单次探测）
  const second = ab.acquire('c-ok', CFG, after + 5);
  assert.equal(second.ok, false);
  assert.equal(second.circuit, 'HALF_OPEN');
  // 探测成功 → CLOSED
  ab.noteSuccess('c-ok', CFG, after + 10);
  assert.equal(ab.circuitState('c-ok', after + 10), 'CLOSED');
  assert.equal(ab.acquire('c-ok', CFG, after + 20).ok, true);

  // 探测失败 → 回到 OPEN 并延长冷却（×1.5）
  ab.resetAntiban('c-fail');
  ab.noteFailure('c-fail', { status: 429, message: 'too many' }, CFG, now);
  const t2 = now + CFG.hardRateCooldownMs + 10;
  const pd2 = ab.acquire('c-fail', CFG, t2);
  assert.equal(pd2.probe, true);
  const fail = ab.noteFailure('c-fail', { status: 429, message: 'too many' }, CFG, t2 + 100);
  assert.equal(fail.circuit, 'OPEN');
  assert.ok(fail.cooldownMs > CFG.hardRateCooldownMs, `探测失败冷却应延长，实际 ${fail.cooldownMs}`);
  assert.equal(ab.circuitState('c-fail', t2 + 200), 'OPEN');
});

test('账号级 RPM 限流：perAccountRpm 独立于全局三级配额', () => {
  ab.resetAntiban('rpm-1');
  const now = 1_700_000_000_000;
  const cfg = { ...CFG, maxPerMinute: 100, maxPerHour: 100, perAccountRpm: 2 };
  ab.onSend('rpm-1', 'm', cfg, now - 2000, () => 0.5);
  ab.onSend('rpm-1', 'm', cfg, now - 1000, () => 0.5);
  const dec = ab.acquire('rpm-1', cfg, now);
  assert.equal(dec.ok, false);
  assert.equal(dec.rpmLimited, true);
  assert.ok(dec.reason.includes('RPM'));
  const snap = ab.antibanSnapshot('rpm-1', now);
  assert.equal(snap.rpmUsed, 2);
  assert.equal(snap.rpmLimit, CFG.perAccountRpm);
});

test('调度预设：balanced / anti_ban_first / strict_interval 排序差异', () => {
  const now = 1_700_000_000_000;
  const accounts = [
    { id: 'a', label: 'A', status: 'ok', lastUsedAt: now - 600000, rpmUsed: 19, rpmLimit: 20, failures: 0 }, // 很空闲但 RPM 余量 1
    { id: 'b', label: 'B', status: 'ok', lastUsedAt: now - 60000, rpmUsed: 0, rpmLimit: 20, failures: 0 },   // 刚用过但 RPM 余量 20
  ];
  const balanced = selectAccount({ accounts, strategy: 'idle-first', preset: 'balanced', now });
  assert.equal(balanced.account.id, 'a');
  assert.equal(balanced.preset, 'balanced');
  const antiBan = selectAccount({ accounts, strategy: 'idle-first', preset: 'anti_ban_first', now });
  assert.equal(antiBan.account.id, 'b');
  assert.equal(antiBan.reason, 'anti_ban_first');
  const strict = selectAccount({ accounts, strategy: 'idle-first', preset: 'strict_interval', now });
  assert.equal(strict.account.id, 'a'); // 最久未用
  assert.equal(strict.reason, 'strict_interval');
  // 未知预设回退 balanced
  const fallback = selectAccount({ accounts, strategy: 'idle-first', preset: 'nope', now });
  assert.equal(fallback.preset, 'balanced');
});

test('设备身份审计：独立 / 缺失 / 复用 与删除清理', () => {
  const a = '__v4_dev_a__', b = '__v4_dev_b__', c = '__v4_dev_c__';
  for (const id of [a, b, c]) dev.forgetDeviceIdFor(id);
  let audit = dev.auditAccountDevices([a, b]);
  assert.equal(audit.missing, 2);
  assert.equal(audit.coverage, 0);

  const ida = dev.deviceIdFor(a);
  audit = dev.auditAccountDevices([a, b]);
  assert.equal(audit.independent, 1);
  assert.equal(audit.missing, 1);
  assert.equal(audit.coverage, 50);
  assert.equal(audit.accounts.find((x) => x.id === a).state, 'independent');

  // 两个账号共用同一 device_id → 疑似复用
  const map = JSON.parse(fs.readFileSync(dev.devicesFile(), 'utf8'));
  map[b] = ida;
  fs.writeFileSync(dev.devicesFile(), JSON.stringify(map));
  audit = dev.auditAccountDevices([a, b]);
  assert.equal(audit.shared, 2);
  assert.equal(audit.independent, 0);
  assert.equal(audit.accounts.find((x) => x.id === b).state, 'shared');

  // 清理：forget 后变回缺失
  dev.forgetDeviceIdFor(a);
  assert.equal(dev.auditAccountDevices([a]).missing, 1);
  dev.forgetDeviceIdFor(b);
  dev.forgetDeviceIdFor(c);
});

test('token 续期：千问刷新成功/失败解析 + 夜间节律跳过 + 调度器关闭', async () => {
  const now = 1_700_000_000_000;
  let seen = null;
  const okFetch = async (url, opts) => {
    seen = { url, opts };
    return { ok: true, status: 200, json: async () => ({ data: { access_token: 'new-token', expires_in: 7200 } }) };
  };
  const okRes = await refresh.refreshAccount({ id: '__no_such__', channel: 'qwen', token: 'old', cookie: 'c=1' }, { cfg: {}, fetchImpl: okFetch, now });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.token, 'new-token');
  assert.equal(okRes.expiresAt, now + 7200 * 1000);
  assert.ok(seen.url.endsWith('/api/v2/auths/refresh'));
  assert.equal(seen.opts.headers.authorization, 'Bearer old');

  const failFetch = async () => ({ ok: false, status: 401, json: async () => ({ message: 'expired' }) });
  const failRes = await refresh.refreshAccount({ id: '__no_such__', channel: 'qwen', token: 'old' }, { cfg: {}, fetchImpl: failFetch, now });
  assert.equal(failRes.ok, false);
  assert.equal(failRes.status, 401);

  // 不支持的渠道（豆包无公开 refresh 接口）
  const unsup = await refresh.refreshAccount({ id: 'x', channel: 'doubao', token: 't' }, { now });
  assert.equal(unsup.unsupported, true);

  // Kimi：用 refresh_token 换 access_token + 新 refresh_token（v4.3）
  let kimiSeen = null;
  const kimiFetch = async (url, opts) => {
    kimiSeen = { url, opts };
    return { ok: true, status: 200, text: async () => JSON.stringify({ access_token: 'kimi-access', refresh_token: 'kimi-refresh-2', expires_in: 600 }) };
  };
  const kimiRes = await refresh.refreshAccount({ id: '__no_such__', channel: 'kimi', token: 'old', refreshToken: 'kimi-refresh-1' }, { cfg: {}, fetchImpl: kimiFetch, now });
  assert.equal(kimiRes.ok, true);
  assert.equal(kimiRes.token, 'kimi-access');
  assert.equal(kimiRes.refreshToken, 'kimi-refresh-2');
  assert.ok(kimiSeen.url.endsWith('/api/auth/token/refresh'));
  assert.equal(kimiSeen.opts.headers.authorization, 'Bearer kimi-refresh-1');

  // 夜间节律跳过（01:00-07:00）
  const n = Date.UTC(2026, 0, 1, 18, 0, 0); // +8 => 02:00 本地
  const tz = 480;
  assert.equal(refresh.isQuietHour(n, tz), true);
  metrics.reset();
  const nightTick = await refresh.runRefreshTick({ cfg: { refreshScheduler: true, refreshLeadMs: 600000 }, now: n, tzOffsetMin: tz });
  assert.equal(nightTick.skipped, 'night');
  assert.equal(metrics.snapshot().refresh.skipped, 1);

  // 调度器关闭
  const offTick = await refresh.runRefreshTick({ cfg: { refreshScheduler: false }, now });
  assert.equal(offTick.skipped, 'disabled');

  // 可续期筛选：只看支持渠道 + 有 tokenExpiresAt + 在 lead 窗口内
  const list = refresh.selectRefreshable([
    { id: '1', channel: 'qwen', token: 't', tokenExpiresAt: now + 60000 },
    { id: '2', channel: 'qwen', token: 't', tokenExpiresAt: now + 3600000 },
    { id: '3', channel: 'kimi', token: 't', tokenExpiresAt: now + 60000 },
    { id: '4', channel: 'qwen', token: '', tokenExpiresAt: now + 60000 },
  ], { cfg: { refreshLeadMs: 600000 }, now });
  assert.deepEqual(list.map((x) => x.id), ['1']);
});

test('每日首请求探活：按本地日期记录 / 判断', () => {
  probe.resetDailyProbe();
  const now = 1_700_000_000_000;
  assert.equal(probe.needsDailyProbe('acc-1', { now, tzOffsetMin: 480 }), true);
  probe.markDailyProbe('acc-1', { now, tzOffsetMin: 480, ok: true });
  assert.equal(probe.needsDailyProbe('acc-1', { now: now + 1000, tzOffsetMin: 480 }), false);
  assert.equal(probe.needsDailyProbe('acc-1', { now: now + 86400000, tzOffsetMin: 480 }), true);
  probe.resetDailyProbe('acc-1');
  assert.equal(probe.needsDailyProbe('acc-1', { now, tzOffsetMin: 480 }), true);
});

test('Responses API 桥：非流式翻译 + previous_response_id 续聊快照', async () => {
  const received = [];
  const chat = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = JSON.parse(raw);
      received.push(body);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        id: 'chatcmpl-1', object: 'chat.completion', model: body.model,
        choices: [{ index: 0, message: { role: 'assistant', content: '回复-' + (received.length) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
      }));
    });
  });
  const chatPort = await new Promise((r) => chat.listen(0, '127.0.0.1', () => r(chat.address().port)));
  const srv = http.createServer((req, res) => respBridge.handleResponses(req, res, { port: chatPort }));
  const port = await new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
  const post = async (url, body) => {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, data: await r.json() };
  };
  try {
    // 第一次：字符串 input
    const r1 = await post(`http://127.0.0.1:${port}/v1/responses`, { model: 'deepseek-v4-flash', input: '你好' });
    assert.equal(r1.status, 200);
    assert.equal(r1.data.object, 'response');
    assert.equal(r1.data.status, 'completed');
    assert.equal(r1.data.output_text, '回复-1');
    assert.equal(r1.data.output[0].content[0].type, 'output_text');
    assert.equal(r1.data.usage.input_tokens, 11);
    assert.equal(r1.data.usage.output_tokens, 7);
    assert.equal(received[0].messages.at(-1).content, '你好');

    // 第二次：previous_response_id 续聊，应把第一轮 user+assistant 一并带上
    const r2 = await post(`http://127.0.0.1:${port}/v1/responses`, {
      model: 'deepseek-v4-flash', input: [{ role: 'user', content: [{ type: 'input_text', text: '继续' }] }],
      previous_response_id: r1.data.id, instructions: '你是助手',
    });
    assert.equal(r2.status, 200);
    assert.equal(r2.data.output_text, '回复-2');
    const msgs = received[1].messages;
    assert.equal(msgs[0].role, 'system');
    assert.equal(msgs[0].content, '你是助手');
    assert.ok(msgs.some((m) => m.role === 'user' && m.content === '你好'));
    assert.ok(msgs.some((m) => m.role === 'assistant' && m.content === '回复-1'));
    assert.equal(msgs.at(-1).content, '继续');
    assert.equal(r2.data.previous_response_id, r1.data.id);
  } finally {
    await new Promise((r) => srv.close(r));
    await new Promise((r) => chat.close(r));
  }
});

test('Responses API 桥：流式事件（created / delta / done / completed）', async () => {
  const chat = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const t of ['你', '好']) res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: t } }] }) + '\n\n');
      res.write('data: ' + JSON.stringify({ choices: [], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } }) + '\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  const chatPort = await new Promise((r) => chat.listen(0, '127.0.0.1', () => r(chat.address().port)));
  const srv = http.createServer((req, res) => respBridge.handleResponses(req, res, { port: chatPort }));
  const port = await new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
  try {
    const r = await fetch(`http://127.0.0.1:${port}/v1/responses`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'auto', input: '打个招呼', stream: true }),
    });
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /text\/event-stream/);
    const text = await r.text();
    assert.match(text, /event: response\.created/);
    assert.match(text, /event: response\.output_text\.delta/);
    assert.match(text, /"delta":"你"/);
    assert.match(text, /event: response\.output_text\.done/);
    assert.match(text, /event: response\.completed/);
    assert.match(text, /"output_text":"你好"/);
    assert.match(text, /"total_tokens":5/);
  } finally {
    await new Promise((r) => srv.close(r));
    await new Promise((r) => chat.close(r));
  }
});

test('Responses API 桥：上游结构化错误在流式与非流式入口均保留 code/request_id', async () => {
  const chat = http.createServer((req, res) => {
    res.writeHead(503, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: '严格模型模式拒绝', type: 'model_unavailable', code: 'STRICT_MODEL', request_id: 'req_strict_test' } }));
  });
  const chatPort = await new Promise((r) => chat.listen(0, '127.0.0.1', () => r(chat.address().port)));
  const srv = http.createServer((req, res) => respBridge.handleResponses(req, res, { port: chatPort }));
  const port = await new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
  try {
    for (const stream of [false, true]) {
      const r = await fetch(`http://127.0.0.1:${port}/v1/responses`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'kimi/k2', input: 'hi', stream }),
      });
      assert.equal(r.status, 503);
      const data = await r.json();
      assert.equal(data.error.type, 'model_unavailable');
      assert.equal(data.error.code, 'STRICT_MODEL');
      assert.equal(data.error.request_id, 'req_strict_test');
    }
  } finally {
    await new Promise((r) => srv.close(r));
    await new Promise((r) => chat.close(r));
  }
});

test('流式心跳：间隔超过阈值写入 SSE 注释，touch 重置，stop 停止', async () => {
  const res = new EventEmitter();
  res.writableEnded = false;
  const writes = [];
  res.write = (s) => { writes.push(s); return true; };
  const hb = hbMod.createHeartbeat(res, 25);
  await new Promise((r) => setTimeout(r, 70));
  assert.ok(writes.includes(': ping\n\n'), '应以 SSE 注释形式写入心跳');
  const count = writes.length;
  hb.touch();
  assert.ok(count > 0);
  hb.stop();
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(writes.length, count, 'stop 后不再写心跳');
});

test('metrics：v4.0 计数（六类信号 / 续期 / 严格模式拒绝）进入快照', () => {
  metrics.reset();
  metrics.noteRisk('hard_rate');
  metrics.noteRisk('hard_rate');
  metrics.noteRisk('ban_confirmed');
  metrics.noteRefresh('ok');
  metrics.noteRefresh('fail');
  metrics.noteRefresh('skipped');
  metrics.noteStrictRejection();
  metrics.record({ channel: 'deepseek', model: 'm', rule: 'explicit', ok: true, requestId: 'req_abc', ms: 10 });
  const s = metrics.snapshot();
  assert.equal(s.riskSignals.hard_rate, 2);
  assert.equal(s.riskSignals.ban_confirmed, 1);
  assert.equal(s.refresh.ok, 1);
  assert.equal(s.refresh.fail, 1);
  assert.equal(s.refresh.skipped, 1);
  assert.equal(s.strictModelRejections, 1);
  assert.equal(s.recent[0].requestId, 'req_abc');
});

test('清理临时状态目录', () => {
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
  assert.ok(true);
});
