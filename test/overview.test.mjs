// 指标采集 + 总览聚合测试（v3.2）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import * as metrics from '../server/metrics.mjs';
import { buildOverview, FEATURES, HIGHLIGHTS } from '../server/overview.mjs';

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}
function close(server) { return new Promise((r) => server.close(r)); }

test('metrics：记录、聚合、延迟分位、最近流水与重置', () => {
  metrics.reset();
  metrics.record({ kind: 'chat', channel: 'kimi', model: 'kimi/k2', rule: 'complex', promptTokens: 10, completionTokens: 5, ms: 100, ok: true, status: 200, account: '大号' });
  metrics.record({ kind: 'chat', channel: 'kimi', model: 'kimi/k2', rule: 'complex', ms: 300, ok: false, status: 429, error: '限流' });
  metrics.record({ kind: 'image', channel: 'doubao', model: 'doubao/seedream', rule: 'image', ms: 2000, ok: true, status: 200 });

  const s = metrics.snapshot();
  assert.equal(s.total, 3);
  assert.equal(s.ok, 2);
  assert.equal(s.err, 1);
  assert.equal(s.byChannel.kimi.total, 2);
  assert.equal(s.byChannel.kimi.err, 1);
  assert.equal(s.byChannel.doubao.total, 1);
  assert.equal(s.byModel['kimi/k2'].total, 2);
  assert.equal(s.byRule.image.total, 1);
  assert.equal(s.byKind.image.total, 1);
  assert.equal(s.tokens.total, 15);
  assert.equal(s.latency.count, 3);
  assert.equal(s.latency.avg, 800);
  assert.ok(s.latency.p50 > 0 && s.latency.p50 <= s.latency.p95);
  assert.equal(s.recent.length, 3);
  assert.equal(s.recent[0].channel, 'doubao'); // 最新在前
  assert.equal(s.lastError.message, '限流');
  assert.equal(typeof s.process.rss, 'number');
  assert.ok(s.process.rss > 0);

  assert.equal(metrics.recent({ errorsOnly: true }).length, 1);
  assert.equal(metrics.recent({ channel: 'kimi' }).length, 2);

  metrics.reset();
  const empty = metrics.snapshot();
  assert.equal(empty.total, 0);
  assert.equal(empty.latency.avg, 0);
  assert.equal(empty.recent.length, 0);
});

test('metrics.trace：通过 res._metric 与响应头自动记账', async () => {
  metrics.reset();
  const srv = http.createServer((req, res) => {
    metrics.trace(req, res, 'chat');
    res._metric = { channel: 'doubao', model: 'doubao/chat', rule: 'vision', engine: 'rules', stream: true, promptTokens: 7, completionTokens: 8, account: '豆包号' };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
  });
  const port = await listen(srv);
  try {
    await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, { method: 'POST', body: '{}' });
    await new Promise((r) => setTimeout(r, 30));
    const s = metrics.snapshot();
    assert.equal(s.total, 1);
    assert.equal(s.byChannel.doubao.total, 1);
    assert.equal(s.byChannel.doubao.ok, 1);
    assert.equal(s.byModel['doubao/chat'].total, 1);
    assert.equal(s.byRule.vision.total, 1);
    assert.equal(s.tokens.total, 15);
    assert.equal(s.recent[0].account, '豆包号');
    assert.equal(s.recent[0].stream, true);
  } finally {
    await close(srv);
  }
});

test('metrics.trace：响应头兜底（未写 res._metric 时按路由头归类）', async () => {
  metrics.reset();
  const srv = http.createServer((req, res) => {
    metrics.trace(req, res, 'chat');
    res.setHeader('x-dsv4-routed-channel', 'spark');
    res.setHeader('x-dsv4-routed-model', 'spark/x2');
    res.setHeader('x-dsv4-route-rule', 'explicit');
    res.setHeader('x-dsv4-route-engine', 'explicit');
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
  });
  const port = await listen(srv);
  try {
    await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, { method: 'POST', body: '{}' });
    await new Promise((r) => setTimeout(r, 30));
    const s = metrics.snapshot();
    assert.equal(s.byChannel.spark.total, 1);
    assert.equal(s.byModel['spark/x2'].total, 1);
  } finally {
    await close(srv);
  }
});

test('buildOverview：6 渠道就绪度、能力矩阵、模型目录、功能清单与降级', () => {
  metrics.reset();
  metrics.record({ channel: 'kimi', model: 'kimi/k2', rule: 'complex', ok: true, ms: 100, promptTokens: 5, completionTokens: 5 });
  const now = Date.now();
  const cfg = {
    channelsEnabled: { deepseek: true, doubao: true, qwen: true, kimi: true, yuanbao: true, spark: true },
    accountRouterStrategy: 'health-first',
    routeJudge: 'llm',
    routeJudgeModel: 'deepseek-v4-pro',
  };
  const accounts = [
    { id: 'd1', label: '主号', status: 'ok', channel: 'deepseek', lastUsedAt: 0 },
    { id: 'k1', label: 'Kimi', status: 'ok', channel: 'kimi', lastUsedAt: 0 },
    { id: 'k2', label: 'Kimi冷', status: 'ok', channel: 'kimi', cooldownUntil: now + 60000 },
    { id: 'q1', label: 'Qwen失效', status: 'authExpired', channel: 'qwen' },
  ];
  const ov = buildOverview({
    cfg,
    accounts,
    metrics: metrics.snapshot(),
    extra: { version: '3.2.0', gateway: 'engine', engineOnline: true },
  });

  assert.equal(ov.meta.version, '3.2.0');
  assert.equal(ov.meta.engineOnline, true);
  assert.equal(ov.summary.channelsTotal, 6);
  // v4.6.0 起元宝被临时封禁：channelSummaries 中 enabled 恒为 false
  assert.equal(ov.summary.channelsEnabled, 5);
  assert.equal(ov.channels.find((c) => c.id === 'yuanbao').banned, true);
  assert.equal(ov.channels.find((c) => c.id === 'yuanbao').enabled, false);
  assert.equal(ov.channels.find((c) => c.id === 'yuanbao').models.length, 0);
  assert.ok(!ov.modelCatalog.some((m) => m.channel === 'yuanbao'));
  assert.equal(ov.summary.channelsReady, 2); // deepseek + kimi
  assert.equal(ov.summary.accountsTotal, 4);
  assert.equal(ov.summary.accountsUsable, 2); // d1 + k1
  assert.equal(ov.summary.accountsCooling, 1);
  assert.equal(ov.summary.accountsAbnormal, 1);
  assert.equal(ov.summary.requestsTotal, 1);
  assert.equal(ov.summary.tokensTotal, 10);

  // 能力矩阵
  const matrix = Object.fromEntries(ov.capabilityMatrix.map((c) => [c.id, c]));
  assert.equal(matrix.doubao.flags.imageGen, true);
  assert.equal(matrix.yuanbao.banned, true);
  assert.equal(matrix.yuanbao.modelCount, 0);
  assert.equal(matrix.yuanbao.flags.imageEdit, false);
  assert.deepEqual(matrix.yuanbao.caps, []);
  assert.ok(Object.values(matrix.yuanbao.protocols).every((enabled) => enabled === false));
  assert.equal(matrix.deepseek.flags.vision, true);
  assert.equal(matrix.spark.flags.search, true);
  assert.equal(matrix.kimi.flags.imageGen, false);
  assert.equal(matrix.kimi.flags.reasoning, true);

  // 渠道流量
  const kimi = ov.channels.find((c) => c.id === 'kimi');
  assert.equal(kimi.requests, 1);
  assert.equal(kimi.successRate, 100);
  assert.equal(kimi.avgMs, 100);
  assert.equal(kimi.usableAccounts, 1);
  assert.equal(kimi.ready, true);
  assert.equal(ov.channels.find((c) => c.id === 'qwen').ready, false);

  // 路由与模型目录
  assert.equal(ov.routing.crossRouter.judge, 'llm');
  assert.equal(ov.routing.crossRouter.judgeModel, 'deepseek-v4-pro');
  assert.equal(ov.routing.accountRouter.strategy, 'health-first');
  assert.ok(ov.routing.ruleStats.some((r) => r.rule === 'complex' && r.total === 1));
  assert.ok(ov.modelCatalog.some((m) => m.id === 'auto'));
  assert.ok(ov.modelCatalog.some((m) => m.id === 'doubao/seedream' && m.channel === 'doubao'));
  assert.equal(ov.modelCatalog.length, 29, '总览必须与 /v1/models 一致，不得重复追加 auto');
  assert.equal(new Set(ov.modelCatalog.map((m) => m.id)).size, 29, '模型目录 id 必须唯一');

  // 功能清单与亮点
  assert.ok(FEATURES.length >= 4);
  assert.ok(FEATURES.every((g) => g.items.length > 0));
  assert.ok(HIGHLIGHTS.length >= 4);
  assert.equal(ov.features.length, FEATURES.length);
  assert.equal(FEATURES[0].items[0].badge, '29 模型');
  assert.match(FEATURES[0].items[0].name, /5 个可用/);
  assert.match(HIGHLIGHTS[0].desc, /5 家可用渠道/);

  // 降级（引擎休眠、无指标）
  const off = buildOverview({ cfg, accounts: [], metrics: null, extra: { version: '3.2.0', engineOnline: false } });
  assert.equal(off.meta.engineOnline, false);
  assert.equal(off.summary.requestsTotal, 0);
  assert.equal(off.summary.channelsReady, 0);
  assert.equal(off.channels.length, 6);
  assert.equal(off.capabilityMatrix.length, 6);
});

test('buildOverview：防封摘要透传', () => {
  const ov = buildOverview({
    cfg: {},
    accounts: [],
    antiban: { enabled: true, cooling: 2, suspected: 1, fingerprintOk: false, issues: ['时区不一致'] },
  });
  assert.equal(ov.antiban.enabled, true);
  assert.equal(ov.antiban.cooling, 2);
  assert.equal(ov.antiban.fingerprintOk, false);
  assert.deepEqual(ov.antiban.issues, ['时区不一致']);
  assert.equal(ov.meta.engineOnline, true); // 默认在线
});
