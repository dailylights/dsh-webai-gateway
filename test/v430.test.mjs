// v4.3 测试：分层错误 / 并发背压 / 链路追踪 / 传输健康 / 接入片段 / 条款护栏 / 登录态生命周期 / 策略接口 / 凭据权限
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dsv4-v430-'));
process.env.DSH_WEBAI_GATEWAY_STATE = TMP;

const errors = await import('../server/errors.mjs');
const bp = await import('../server/backpressure.mjs');
const trace = await import('../server/request-trace.mjs');
const th = await import('../server/transport-health.mjs');
const snippets = await import('../server/connect-snippets.mjs');
const compliance = await import('../server/compliance.mjs');
const auth = await import('../server/auth-lifecycle.mjs');
const strategies = await import('../server/strategies.mjs');
const security = await import('../server/security-audit.mjs');
const store = await import('../server/accounts.mjs');
const cfgMod = await import('../server/config.mjs');

test('错误分层：状态映射 / 人话翻译 / 恢复时间 / 双协议输出', () => {
  assert.equal(errors.typeForStatus(429), 'rate_limit_error');
  assert.equal(errors.typeForStatus(503), 'service_unavailable');
  assert.equal(errors.typeForStatus(418), 'invalid_request_error');
  assert.equal(errors.typeForStatus(599), 'server_error');

  const rate = errors.friendlyMessage({ status: 429, message: '操作过于频繁', channel: 'deepseek', retryAfterSec: 30 });
  assert.ok(rate.includes('频繁') && rate.includes('30 秒') && rate.includes('deepseek'));

  const cool = errors.friendlyMessage({ status: 503, message: '账号冷却中 cooldown', retryAfterSec: 12 });
  assert.ok(cool.includes('冷却中') && cool.includes('12 秒'));

  const authMsg = errors.friendlyMessage({ status: 401, message: 'token expired', channel: 'kimi' });
  assert.ok(authMsg.includes('登录态失效') && authMsg.includes('自动续期'));

  const now = 1_700_000_000_000;
  const rec = errors.estimateRecovery([
    { cooldownUntil: now + 5000 },
    { cooldownUntil: now + 20000 },
    { cooldownUntil: now - 1 },
  ], now);
  assert.equal(rec.cooling, 2);
  assert.equal(rec.retryAfterSec, 5);
  assert.equal(rec.recoveryAt, now + 5000);

  const openai = errors.buildError({
    status: 429, raw: 'rate limit', channel: 'qwen', retryAfterSec: 9, requestId: 'req_x',
    recoveryAt: now + 9000, hint: '稍后再试',
  });
  assert.equal(openai.error.type, 'rate_limit_error');
  assert.equal(openai.error.retry_after, 9);
  assert.equal(openai.error.request_id, 'req_x');
  assert.ok(openai.error.hint.includes('稍后'));
  assert.ok(openai.error.expected_recovery_at);

  const anth = errors.buildError({ status: 503, format: 'anthropic', requestId: 'req_a', raw: 'busy' });
  assert.equal(anth.type, 'error');
  assert.equal(anth.error.type, 'overloaded_error');
  assert.equal(anth.request_id, 'req_a');
});

test('并发背压：上限 / 排队 / 满载拒绝 / 释放后继续 / 动态缩容', async () => {
  const limiter = bp.createLimiter({ maxConcurrency: 2, maxQueue: 2, retryAfterSec: 3 });
  const r1 = limiter.acquire();
  const r2 = limiter.acquire();
  const release1 = await r1;
  const release2 = await r2;
  assert.equal(limiter.snapshot().active, 2);
  assert.equal(limiter.snapshot().saturated, true);

  // 队列可排 2 个，再排队直接拒绝
  const q1 = limiter.acquire();
  const q2 = limiter.acquire();
  assert.equal(limiter.snapshot().queued, 2);
  await assert.rejects(() => limiter.acquire(), (e) => e instanceof bp.BackpressureError && e.status === 503 && e.retryAfterSec === 3);
  assert.equal(limiter.snapshot().rejected, 1);

  // 释放一个 → 队首被唤醒
  release1();
  const q1Release = await q1;
  assert.equal(limiter.snapshot().active, 2);
  assert.equal(limiter.snapshot().queued, 1);

  // 缩容队列上限：超出的排队项被拒绝
  limiter.resize({ maxQueue: 0 });
  await assert.rejects(() => q2, bp.BackpressureError);
  q1Release();
  release2();
  assert.equal(limiter.snapshot().active, 0);

  // run 包装：异常也释放槽位
  const out = await limiter.run(async () => 'ok');
  assert.equal(out, 'ok');
  assert.equal(limiter.snapshot().active, 0);
  await assert.rejects(() => limiter.run(async () => { throw new Error('boom'); }), /boom/);
  assert.equal(limiter.snapshot().active, 0);
});

test('请求链路追踪：生成 ID / 合并阶段 / 搜索 / 清理', () => {
  const id = trace.newRequestId();
  assert.match(id, /^req_[0-9a-f]{12}$/);
  trace.recordTrace({ id, method: 'POST', path: '/v1/chat/completions', channel: 'kimi', model: 'kimi/k2.5', rule: 'default', ok: true, status: 200, ms: 120 });
  trace.recordTrace({ id, stages: [{ name: 'route', detail: 'rules → kimi/k2.5', channel: 'kimi' }, { name: 'account', detail: '主号' }] });
  trace.recordTrace({ id, account: '主号', transport: 'browser' });
  const one = trace.getTrace(id);
  assert.equal(one.channel, 'kimi');
  assert.equal(one.account, '主号');
  assert.equal(one.stages.length, 2);
  assert.ok(trace.listTraces({ q: 'kimi/k2.5' }).traces.some((x) => x.id === id));
  assert.ok(trace.listTraces({ q: '主号' }).traces.some((x) => x.id === id));
  assert.ok(trace.listTraces({ channel: 'kimi', ok: true }).traces.some((x) => x.id === id));
  assert.equal(trace.listTraces({ channel: 'doubao' }).traces.some((x) => x.id === id), false);
  trace.clearTraces();
  assert.equal(trace.getTrace(id), null);
  assert.equal(trace.traceCount(), 0);
});

test('传输健康：原因分类 / 降级事件聚合 / 按渠道顺序策略', () => {
  assert.equal(th.classifyTransportReason('chromium crashed'), 'crash');
  assert.equal(th.classifyTransportReason('ETIMEDOUT timeout'), 'timeout');
  assert.equal(th.classifyTransportReason('browser not found'), 'missing');
  assert.equal(th.classifyTransportReason('TLS handshake failed'), 'tls');

  th.clearTransportHealth();
  th.noteTransportEvent({ channel: 'deepseek', from: 'browser', to: 'native', kind: 'fallback', reason: 'crash', detail: 'page crashed' });
  th.noteTransportEvent({ channel: 'deepseek', from: 'native', to: 'node', kind: 'fallback', reason: 'timeout', ok: true });
  th.noteTransportEvent({ channel: 'kimi', from: 'browser', to: 'browser', kind: 'ok', reason: 'other' });
  const snap = th.healthSnapshot({ channel: 'deepseek' });
  assert.equal(snap.total, 2);
  assert.ok(snap.byChannel.deepseek.fallback >= 2);
  assert.equal(snap.byReason.crash, 1);
  assert.equal(snap.recent.length, 2);

  const cfg = { channelTransportPolicy: { kimi: { order: ['native', 'node'] } }, transportFallbackOrder: ['browser', 'native', 'node'] };
  assert.deepEqual(th.transportOrderFor(cfg, 'kimi'), ['native', 'node']);
  assert.deepEqual(th.transportOrderFor(cfg, 'deepseek'), ['browser', 'native', 'node']);
  const chosen = th.chooseTransport({ config: cfg, channel: 'kimi', available: { browser: true, native: false, node: true } });
  assert.equal(chosen.picked, 'node');
  assert.deepEqual(chosen.skipped, ['native']);
  assert.equal(th.chooseTransport({ config: {}, channel: 'x', available: { browser: false, native: true } }).picked, 'native');
});

test('接入片段：按端口与模型生成常用客户端配置', () => {
  const list = snippets.buildSnippets({ port: 19091, model: 'kimi/k2.5' });
  const ids = list.map((x) => x.id);
  for (const id of ['curl', 'openai-python', 'openai-node', 'langchain', 'cursor', 'claude-code', 'openai-env']) {
    assert.ok(ids.includes(id), '缺少片段 ' + id);
  }
  const curl = list.find((x) => x.id === 'curl');
  assert.ok(curl.code.includes('http://127.0.0.1:19091/v1/chat/completions'));
  assert.ok(curl.code.includes('"model":"kimi/k2.5"'));
  const claude = list.find((x) => x.id === 'claude-code');
  assert.ok(claude.code.includes('ANTHROPIC_BASE_URL="http://127.0.0.1:19091"'));
  const py = list.find((x) => x.id === 'openai-python');
  assert.ok(py.code.includes('base_url="http://127.0.0.1:19091/v1"'));
  // 未知模型回退 auto
  const fallback = snippets.buildSnippets({ port: 18081, model: 'not-a-model' }).find((x) => x.id === 'curl');
  assert.ok(fallback.code.includes('"model":"auto"'));
  assert.ok(snippets.modelChoices().includes('auto'));
});

test('服务条款护栏：渠道风险矩阵 / 使用强度分级 / 确认状态', () => {
  const matrix = compliance.complianceMatrix();
  assert.equal(matrix.length, 6);
  assert.equal(compliance.channelRisk('doubao').level, 'high');
  assert.equal(compliance.channelRisk('qwen').level, 'medium');
  assert.ok(compliance.channelRisk('unknown').officialAlt.includes('官方'));

  const now = Date.now();
  const ok = compliance.assessUsage({ cfg: { tosWarnDailyRequests: 300, abPerAccountRpm: 10 }, metrics: { total: 10 }, accounts: [{ status: 'ok' }], now });
  assert.equal(ok.level, 'ok');
  assert.equal(ok.confirmRequired, false);

  const notice = compliance.assessUsage({ cfg: { tosWarnDailyRequests: 300, abPerAccountRpm: 10 }, metrics: { total: 320 }, accounts: Array.from({ length: 10 }, () => ({ status: 'ok' })), now });
  assert.equal(notice.level, 'notice');
  assert.ok(notice.reasons.length >= 1);

  const warn = compliance.assessUsage({ cfg: { tosWarnDailyRequests: 300, abPerAccountRpm: 20 }, metrics: { total: 700 }, accounts: [{ status: 'ok' }], now });
  assert.equal(warn.level, 'warn');
  assert.equal(warn.confirmRequired, true);

  const acked = compliance.assessUsage({ cfg: { tosWarnDailyRequests: 300, tosAckAt: now - 1000 }, metrics: { total: 700 }, accounts: [{ status: 'ok' }], now });
  assert.equal(acked.confirmRequired, false);
  assert.equal(acked.ack.valid, true);
  assert.ok(compliance.officialOnlySuggestion().steps.length >= 2);
});

test('登录态生命周期：能力矩阵 / 到期状态 / 预警统计', () => {
  const caps = auth.capabilitiesMatrix();
  const by = Object.fromEntries(caps.map((c) => [c.channel, c]));
  assert.equal(by.qwen.silentRefresh, true);
  assert.equal(by.kimi.silentRefresh, true);
  assert.equal(by.deepseek.autoRelogin, true);
  assert.equal(by.doubao.silentRefresh, false);
  assert.equal(by.yuanbao.silentRefresh, false);
  assert.equal(by.spark.silentRefresh, false);
  assert.equal(auth.canSilentRefresh('qwen'), true);
  assert.equal(auth.canSilentRefresh('kimi', { refreshToken: 'r' }), true);
  assert.equal(auth.canSilentRefresh('doubao'), false);

  const now = 1_700_000_000_000;
  const stExpired = auth.accountAuthStatus({ channel: 'deepseek', status: 'authExpired', hasPassword: true }, { now });
  assert.equal(stExpired.state, 'expired');
  assert.equal(stExpired.action, 'relogin');

  const stExpiring = auth.accountAuthStatus({ channel: 'qwen', tokenExpiresAt: now + 86400000 * 2 }, { now });
  assert.equal(stExpiring.state, 'expiring');
  assert.equal(stExpiring.action, 'refresh');

  const stOk = auth.accountAuthStatus({ channel: 'doubao', tokenExpiresAt: now + 86400000 * 20 }, { now });
  assert.equal(stOk.state, 'ok');

  const stUnknown = auth.accountAuthStatus({ channel: 'spark' }, { now });
  assert.equal(stUnknown.state, 'unknown');

  const ov = auth.authOverview([
    { id: 'a', label: 'A', channel: 'qwen', tokenExpiresAt: now + 3600000 },
    { id: 'b', label: 'B', channel: 'doubao', tokenExpiresAt: now + 86400000 * 20 },
    { id: 'c', label: 'C', channel: 'deepseek', status: 'authExpired' },
  ], { now });
  assert.equal(ov.counts.ok, 1);
  assert.equal(ov.counts.expiring, 1);
  assert.equal(ov.counts.expired, 1);
  assert.equal(ov.needsAction.length, 2);
  assert.ok(ov.summary.includes('正常 1'));
});

test('策略接口：可注册/切换路由评分与熔断策略，默认策略可用', () => {
  strategies.resetStrategies();
  // 默认熔断策略
  assert.equal(strategies.defaultCircuitPolicy({ signal: 'technical' }).action, 'ignore');
  assert.equal(strategies.defaultCircuitPolicy({ signal: 'auth_expired' }).action, 'authExpired');
  assert.equal(strategies.defaultCircuitPolicy({ signal: 'ban_confirmed' }).action, 'permanentBan');
  assert.ok(strategies.defaultCircuitPolicy({ signal: 'hard_rate', cfg: { hardRateCooldownMs: 1000 } }).cooldownMs >= 1000);

  // 默认评分
  const rs = strategies.createRouteStrategy();
  const accounts = [
    { id: 'a', health: 90, lastUsedAt: 0, rpmUsed: 0, rpmLimit: 20 },
    { id: 'b', health: 60, lastUsedAt: Date.now(), rpmUsed: 19, rpmLimit: 20 },
  ];
  const best = rs.pick(accounts, { now: Date.now() });
  assert.equal(best.account.id, 'a');
  assert.ok(rs.score(accounts[0], { now: Date.now() }) > rs.score(accounts[1], { now: Date.now() }));

  // 自定义可插拔策略
  strategies.registerStrategy('routeStrategy', 'always-b', { kind: 'routeStrategy', pick: () => ({ account: accounts[1], score: 1 }) });
  strategies.setStrategy('routeStrategy', 'always-b');
  assert.equal(strategies.activeStrategy('routeStrategy'), 'always-b');
  const resolved = strategies.resolveStrategy('routeStrategy');
  assert.equal(resolved.name, 'always-b');
  assert.equal(resolved.impl.pick().account.id, 'b');
  assert.ok(strategies.listStrategies('routeStrategy').names.includes('always-b'));
  assert.throws(() => strategies.setStrategy('routeStrategy', 'missing'));
  strategies.resetStrategies();
  assert.equal(strategies.activeStrategy('routeStrategy'), 'default');
});

test('凭据安全：敏感文件权限收紧与安全快照', () => {
  const accountsFile = path.join(TMP, 'accounts.json');
  fs.writeFileSync(accountsFile, '{}', { mode: 0o644 });
  if (process.platform !== 'win32') {
    try { fs.chmodSync(accountsFile, 0o644); } catch {}
    const before = security.securitySnapshot({ cfg: {}, accounts: [] });
    assert.ok(before.files.some((f) => f.name === 'accounts.json'));
    assert.ok(before.problems.some((p) => p.includes('accounts.json')));
    security.ensurePrivatePermissions();
    const after = security.securitySnapshot({ cfg: {}, accounts: [] });
    assert.equal(after.problems.some((p) => p.includes('accounts.json')), false);
  }
  const kc = security.keychainAvailability();
  assert.equal(typeof kc.supported, 'boolean');
  const snap = security.securitySnapshot({ cfg: { telemetryToken: 'x' }, accounts: [{ hasPassword: true }] });
  assert.equal(snap.credentials.withPassword, 1);
  assert.ok(snap.files.every((f) => typeof f.private === 'boolean'));
});

test('路由缓存与新增配置项：TTL 命中/失效、配置默认值', () => {
  const cfg = cfgMod.loadConfig();
  assert.equal(cfg.maxQueue, 24);
  assert.equal(cfg.routingCacheTtlMs, 5000);
  assert.ok(Array.isArray(cfg.transportFallbackOrder));
  assert.equal(cfg.tosWarnDailyRequests, 300);
  assert.equal(cfg.refreshIntervalMs, 8 * 60 * 1000);
  cfgMod.saveConfig({ maxQueue: 8, routingCacheTtlMs: 6000 });
  const cfg2 = cfgMod.loadConfig();
  assert.equal(cfg2.maxQueue, 8);
  assert.equal(cfg2.routingCacheTtlMs, 6000);

  store.clearRouteCache();
  store.clearAccounts();
  const added = store.addAccount({ token: 't'.repeat(30), label: '缓存号', channel: 'deepseek' });
  const first = store.routeAccount({});
  assert.equal(first.account.id, added.id);
  const second = store.routeAccount({});
  assert.equal(second.cached, true);
  assert.equal(second.account.id, added.id);
  // 账号变更后缓存立即失效
  store.updateAccount(added.id, { lastUsedAt: Date.now() });
  const third = store.routeAccount({});
  assert.equal(third.cached, undefined);
  // 关闭缓存（TTL=0）时不命中
  cfgMod.saveConfig({ routingCacheTtlMs: 0 });
  store.routeAccount({});
  assert.equal(store.routeAccount({}).cached, undefined);
  store.clearAccounts();
});
