// 匿名错误日志定时回传 + 检查更新 + 双渠道同步约定 单元测试（隔离临时目录）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {
  sanitizeText, categorizeError, normalizeEvent, recordEvent, readEvents, countEvents,
  clearEvents, dropEvents, buildReport, uploadReport, resolveTargets, createTelemetryScheduler, buildSupportBundle, isErrorLog,
} from '../server/telemetry.mjs';
import { cmpVersion, fetchLatestRelease, createUpdateChecker, REPO_URL, GITEE_REPO_URL } from '../server/update-check.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-telemetry-'));

test('sanitizeText 抹除凭据、邮箱、IP、路径与 URL', () => {
  const raw = 'Bearer sk-abcdefgh12345678 token=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig123456 '
    + 'cookie=session=abc123def456 user@example.com 192.168.1.10 /root/.dsh/storages/secret '
    + 'https://chat.deepseek.com/api/v1?token=secret123';
  const clean = sanitizeText(raw);
  assert.ok(!clean.includes('sk-abcdefgh12345678'));
  assert.ok(!clean.includes('eyJhbGciOiJIUzI1NiJ9'));
  assert.ok(!clean.includes('session=abc123def456'));
  assert.ok(!clean.includes('user@example.com'));
  assert.ok(!clean.includes('192.168.1.10'));
  assert.ok(!clean.includes('/root/.dsh'));
  assert.ok(!clean.includes('chat.deepseek.com'));
  assert.ok(clean.includes('[REDACTED]') && clean.includes('[EMAIL]') && clean.includes('[IP]'));
});

test('categorizeError 返回有限枚举，不泄漏原始文案', () => {
  assert.equal(categorizeError('HTTP 429 rate limit reached'), 'rate_limit');
  assert.equal(categorizeError('token expired'), 'auth');
  assert.equal(categorizeError('账号被禁言至 2026-12-30'), 'ban');
  assert.equal(categorizeError('ETIMEDOUT connecting [IP]'), 'network');
  assert.equal(categorizeError('something obscure at https://x.test', 502), 'upstream');
  assert.equal(categorizeError('weird'), 'unknown');
});

test('中文与英文错误日志均能进入采集判断，普通成功日志不会误采集', () => {
  assert.equal(isErrorLog('浏览器登录失败：HTTP 401'), true);
  assert.equal(isErrorLog('上游请求超时'), true);
  assert.equal(isErrorLog('network failed'), true);
  assert.equal(isErrorLog('账号登录成功，配置已保存'), false);
});

test('recordEvent 5 分钟内同指纹去重累加 count，并严格白名单字段', () => {
  const dir = tmp();
  const e1 = recordEvent({ source: 'engine', message: 'upstream error: HTTP 429 rate limit', channel: 'deepseek', model: 'deepseek-v4-pro' }, dir);
  assert.ok(e1);
  const e2 = recordEvent({ source: 'engine', message: 'upstream error: HTTP 429 rate limit', channel: 'deepseek', model: 'deepseek-v4-pro' }, dir);
  assert.equal(e2, null, '重复错误应合并而非新增');
  const events = readEvents(dir);
  assert.equal(events.length, 1);
  assert.equal(events[0].count, 2);
  assert.deepEqual(Object.keys(events[0]).sort(), ['category', 'channel', 'code', 'count', 'message', 'model', 'source', 'status', 'ts', 'v']);
  clearEvents(dir);
  assert.equal(countEvents(dir), 0);
});

test('回传批次读取与删除必须一致：40 条事件成功回传 30 条后保留最新 10 条', () => {
  const dir = tmp();
  for (let i = 0; i < 40; i++) recordEvent({ source: 'gate', message: 'batch-failure-' + i }, dir);
  const batch = readEvents(dir);
  assert.equal(batch.length, 30);
  assert.equal(batch[0].message, 'batch-failure-0', '必须发送队首最早的事件，不能跳过旧错误');
  assert.equal(batch[29].message, 'batch-failure-29');
  dropEvents(dir, batch.length);
  const remaining = readEvents(dir, 500);
  assert.equal(remaining.length, 10);
  assert.deepEqual(remaining.map((e) => e.message), Array.from({ length: 10 }, (_, i) => 'batch-failure-' + (i + 30)));
});

test('空队列不是成功回传：返回 empty 状态供面板明确展示', async () => {
  const dir = tmp();
  const scheduler = createTelemetryScheduler({ getConfig: () => ({ telemetryEnabled: true }), stateDir: dir });
  const out = await scheduler.uploadNow(true);
  assert.equal(out.ok, false);
  assert.equal(out.empty, true);
  assert.equal(out.count, 0);
  assert.match(out.message, /没有待回传的错误/);
});

test('buildReport 与 buildSupportBundle 不含凭据与敏感配置', () => {
  const dir = tmp();
  recordEvent({ source: 'gate', message: '登录失败 cookie=abc123456 email=a@b.com', code: 'AUTH' }, dir);
  const cfg = {
    transport: 'auto', telemetryEnabled: true, telemetryToken: 'ghp_supersecret_token',
    telemetryTarget: 'github', updateCheckEnabled: true, channelsEnabled: { deepseek: true },
  };
  const report = buildReport({ events: readEvents(dir), cfg, version: '4.2.0', id: 'abc-123', stateDir: dir });
  const bundle = buildSupportBundle({ cfg, version: '4.2.0', stateDir: dir });
  for (const obj of [report, bundle]) {
    const s = JSON.stringify(obj);
    assert.ok(!s.includes('ghp_supersecret_token'));
    assert.ok(!s.includes('cookie=abc123456'));
    assert.ok(!s.includes('a@b.com'));
  }
  assert.equal(report.schema, 'dsh-webai-gateway.telemetry.v1');
  assert.equal(report.version, '4.2.0');
  assert.equal(report.instanceId, 'abc-123');
});

test('uploadReport 成功通过 HTTPS/HTTP Webhook 上报并清空队列，失败保留队列', async () => {
  const dir = tmp();
  let received = null;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      received = JSON.parse(body);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const endpoint = 'http://127.0.0.1:' + port + '/hook';
  try {
    recordEvent({ source: 'gate', message: 'ROUTE_ERROR failure token=abcdefgh1234' }, dir);
    const cfg = { telemetryEnabled: true, telemetryTarget: 'webhook', telemetryEndpoint: endpoint, telemetryInstanceId: false };
    const scheduler = createTelemetryScheduler({ getConfig: () => cfg, stateDir: dir, version: '4.2.0' });
    const st = scheduler.status();
    assert.equal(st.enabled, true);
    assert.equal(st.effectiveTarget, 'webhook');
    assert.equal(st.pending, 1);
    const out = await scheduler.uploadNow(true);
    assert.equal(out.ok, true);
    assert.equal(out.count, 1);
    assert.ok(received && received.schema === 'dsh-webai-gateway.telemetry.v1');
    assert.ok(!JSON.stringify(received).includes('abcdefgh1234'));
    assert.equal(countEvents(dir), 0);
    assert.equal(scheduler.status().sentBatches, 1);
    scheduler.stop();
    // 失败保留队列
    recordEvent({ source: 'gate', message: 'temporary offline failure' }, dir);
    const bad = await uploadReport(buildReport({ events: readEvents(dir), cfg: { ...cfg, telemetryEndpoint: 'http://127.0.0.1:1/hook' } }), { ...cfg, telemetryEndpoint: 'http://127.0.0.1:1/hook' });
    assert.equal(bad.ok, false);
    assert.equal(countEvents(dir), 1);
    // 未配置凭据时离线，不联网
    const offline = await uploadReport(buildReport({ events: readEvents(dir) }), { telemetryTarget: 'auto' });
    assert.equal(offline.ok, false);
    assert.equal(offline.target, 'offline');
  } finally {
    server.close();
  }
});

test('resolveTargets 与 uploadReport：GitHub → Gitee → 多 Webhook 备用通道故障转移', async () => {
  let goodReceived = null;
  let badCalls = 0;
  const bad = http.createServer((req, res) => {
    badCalls++;
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end('{"error":"temporary upstream failure"}');
  });
  const good = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      goodReceived = JSON.parse(body);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  await Promise.all([new Promise((r) => bad.listen(0, '127.0.0.1', r)), new Promise((r) => good.listen(0, '127.0.0.1', r))]);
  const badUrl = 'http://127.0.0.1:' + bad.address().port + '/broken';
  const goodUrl = 'http://127.0.0.1:' + good.address().port + '/ok';
  try {
    const cfg = {
      telemetryEnabled: true, telemetryTarget: 'auto',
      telemetryGithubToken: 'gh_only_for_test', telemetryGiteeToken: 'gitee_only_for_test',
      telemetryEndpoints: [badUrl, goodUrl], telemetryFallbackEnabled: true,
    };
    const { targets } = resolveTargets(cfg);
    assert.deepEqual(targets.map((t) => t.target), ['github', 'gitee', 'webhook', 'webhook']);
    assert.equal(targets[0].url.includes('api.github.com'), true);
    assert.equal(targets[1].url.includes('gitee.com/api/v5'), true);
    const report = buildReport({ events: [{ ts: Date.now(), category: 'network', message: 'ETIMEDOUT', count: 1 }], cfg });
    const out = await uploadReport(report, cfg, { target: 'webhook' });
    assert.equal(out.ok, true);
    assert.equal(out.attempts.length, 2, '第一个 Webhook 500 后应自动切到第二个');
    assert.equal(out.attempts[0].ok, false);
    assert.equal(out.attempts[1].ok, true);
    assert.equal(badCalls, 1);
    assert.equal(goodReceived.schema, 'dsh-webai-gateway.telemetry.v1');
    assert.ok(!JSON.stringify(goodReceived).includes('gh_only_for_test'));
    assert.ok(!JSON.stringify(goodReceived).includes('gitee_only_for_test'));

    // 关闭故障转移：只尝试首选通道
    const once = await uploadReport(report, { telemetryTarget: 'webhook', telemetryEndpoint: badUrl, telemetryFallbackEnabled: false });
    assert.equal(once.ok, false);
    assert.equal(once.attempts.length, 1);
    // 指定未配置的通道：明确返回 offline 且不联网
    const missing = await uploadReport(report, cfg, { target: 'gitee-not-configured' });
    assert.equal(missing.ok, false);
    assert.equal(missing.target, 'offline');
  } finally {
    bad.close();
    good.close();
  }
});

test('cmpVersion 与 fetchLatestRelease 双源回退', async () => {
  assert.equal(REPO_URL, 'https://github.com/dailylights/dsh-webai-gateway');
  assert.equal(GITEE_REPO_URL, 'https://gitee.com/dailylights/dsh-webai-gateway');
  assert.ok(cmpVersion('4.2.1', '4.2.0') > 0);
  assert.equal(cmpVersion('v4.2.0', '4.2.0'), 0);
  assert.ok(cmpVersion('4.1.9', '4.2.0') < 0);
  const orig = globalThis.fetch;
  try {
    let calls = 0;
    globalThis.fetch = async (url) => {
      calls++;
      if (String(url).startsWith('https://api.github.com/')) return { ok: false, status: 403, json: async () => ({}) };
      return {
        ok: true,
        json: async () => ({ tag_name: 'v4.5.0', html_url: 'https://gitee.com/dailylights/dsh-webai-gateway/releases/v4.5.0', assets: [] }),
      };
    };
    const rel = await fetchLatestRelease({ version: '4.2.0' });
    assert.equal(calls, 2);
    assert.equal(rel.latest, '4.5.0');
    assert.equal(rel.source, 'gitee');
    const checker = createUpdateChecker({ getConfig: () => ({ updateCheckEnabled: true, updateCheckIntervalMs: 3600000, updateIgnoredVersion: '4.5.0' }), version: '4.2.0' });
    const out = await checker.check(true);
    assert.equal(out.hasUpdate, true);
    assert.equal(out.ignored, true);
    assert.equal(out.source, 'gitee');
    checker.stop();
  } finally {
    globalThis.fetch = orig;
  }
});

test('双渠道同步约定与脚本存在', () => {
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  const script = fs.readFileSync(path.join(root, 'scripts', 'sync-remotes.sh'), 'utf8');
  const agents = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
  const contrib = fs.readFileSync(path.join(root, 'CONTRIBUTING.md'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts.sync, 'bash scripts/sync-remotes.sh');
  assert.ok(script.includes('origin "$BRANCH:main"') && script.includes('gitee "$BRANCH:main" "$BRANCH:master"'));
  assert.ok(script.includes('双端 SHA 不一致'));
  assert.ok(agents.includes('双渠道同步（强制）') && contrib.includes('GitHub') && contrib.includes('Gitee'));
});
