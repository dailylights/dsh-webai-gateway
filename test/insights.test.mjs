// 匿名使用体验洞察（默认开启、opt-out）单元测试（隔离临时目录）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  recordStart, recordRequest, recordFeature, recordFeedback, clearFeedback,
  summarize, markdownReport, reset, flush, FEATURE_ACTIONS,
} from '../server/insights.mjs';
import { setSink, record as recordMetric, reset as resetMetrics } from '../server/metrics.mjs';
import { buildReport, buildSupportBundle } from '../server/telemetry.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-insights-'));

test('默认开启：config 中遥测与体验洞察均为 true，且支持显式关闭', () => {
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  const cfg = fs.readFileSync(path.join(root, 'server', 'config.mjs'), 'utf8');
  assert.match(cfg, /telemetryEnabled:\s*true/);
  assert.match(cfg, /uxInsightsEnabled:\s*true/);
  assert.match(cfg, /uxFeedbackEnabled:\s*true/);
  assert.match(cfg, /clean\.telemetryEnabled\s*=\s*clean\.telemetryEnabled\s*!==\s*false/);
  assert.match(cfg, /clean\.uxInsightsEnabled\s*=\s*clean\.uxInsightsEnabled\s*!==\s*false/);
});

test('recordRequest 聚合成功率、延迟、渠道与错误分类，且绝不保存用户内容', () => {
  const dir = tmp();
  recordStart(dir);
  recordRequest({ channel: 'deepseek', model: 'deepseek-v4-pro', kind: 'chat', status: 200, ok: true, ms: 820 }, dir);
  recordRequest({ channel: 'deepseek', model: 'deepseek-v4-pro', kind: 'chat', status: 200, ok: true, ms: 1180 }, dir);
  recordRequest({ channel: 'doubao', model: 'doubao/chat', kind: 'chat', status: 429, ok: false, ms: 300, error: 'HTTP 429 rate limit token=sk-abcdefgh12345678 user@example.com' }, dir);
  flush(dir);
  const s = summarize(dir, { window: 'all', version: '4.2.0' });
  assert.equal(s.starts, 1);
  assert.equal(s.requests, 3);
  assert.equal(s.ok, 2);
  assert.equal(s.err, 1);
  assert.equal(s.successRate, 66.7);
  assert.equal(s.latency.p50, 820);
  assert.equal(s.latency.p95, 1180);
  assert.equal(s.channels[0].key, 'deepseek');
  assert.equal(s.channels[1].successRate, 0);
  assert.equal(s.errorCategories.rate_limit, 1);
  assert.ok(s.health.advice.length >= 1, '低成功率应给出建议');
  const raw = fs.readFileSync(path.join(dir, 'insights.json'), 'utf8');
  assert.ok(!raw.includes('sk-abcdefgh12345678'));
  assert.ok(!raw.includes('user@example.com'));
  assert.ok(!raw.includes('rate limit token'));
});

test('recordFeature 仅接受白名单动作，满意度反馈强脱敏', () => {
  const dir = tmp();
  recordFeature('config_change', dir);
  recordFeature('config_change', dir);
  recordFeature('__evil_action__;DROP', dir);
  assert.equal(recordFeedback({ rating: 9 }, dir), null, '超范围评分应拒绝');
  const item = recordFeedback({
    rating: 5, tag: '速度',
    comment: '很快，但 cookie=session123456 邮箱 a@b.com 192.168.1.8 /root/.dsh/storages/secret https://x.test?token=abcdefgh',
  }, dir);
  assert.equal(item.rating, 5);
  assert.ok(!item.comment.includes('session123456'));
  assert.ok(!item.comment.includes('a@b.com'));
  assert.ok(!item.comment.includes('192.168.1.8'));
  assert.ok(!item.comment.includes('/root/.dsh'));
  assert.ok(!item.comment.includes('https://x.test'));
  assert.equal(recordFeedback({ rating: 0 }, dir), null);
  const s = summarize(dir, { window: 'all' });
  assert.equal(s.features.config_change, 2);
  assert.equal(Object.keys(s.features).length, 1);
  assert.equal(s.feedback.count, 1);
  assert.equal(s.feedback.avgRating, 5);
  assert.ok(s.feedback.recent[0].comment.includes('[REDACTED]'));
  clearFeedback(dir);
  assert.equal(summarize(dir, { window: 'all' }).feedback.count, 0);
  assert.ok(FEATURE_ACTIONS.includes('update_check'));
});

test('markdownReport 输出脱敏体验报告与建议，不包含凭据', () => {
  const dir = tmp();
  recordRequest({ channel: 'kimi', status: 403, ok: false, ms: 120, error: 'auth token=ghp_secret_123456789' }, dir);
  recordFeedback({ rating: 2, tag: '稳定', comment: '经常登录失效 email=me@example.com' }, dir);
  const md = markdownReport(dir, { version: '4.2.0', window: 'all' });
  assert.match(md, /体验健康度/);
  assert.match(md, /渠道可用性/);
  assert.match(md, /错误分类/);
  assert.match(md, /自动建议/);
  assert.ok(!md.includes('ghp_secret_123456789'));
  assert.ok(!md.includes('me@example.com'));
  reset(dir);
  assert.equal(summarize(dir, { window: 'all' }).requests, 0);
});

test('metrics.setSink 将引擎请求摘要零侵入送入体验洞察', () => {
  const dir = tmp();
  resetMetrics();
  setSink((e) => recordRequest(e, dir));
  recordMetric({ channel: 'qwen', model: 'qwen/chat', status: 200, ok: true, ms: 450, account: 'user@example.com', requestId: 'secret-req-id' });
  setSink(null);
  flush(dir);
  const s = summarize(dir, { window: 'all' });
  assert.equal(s.requests, 1);
  assert.equal(s.channels[0].key, 'qwen');
  const raw = fs.readFileSync(path.join(dir, 'insights.json'), 'utf8');
  assert.ok(!raw.includes('user@example.com'));
  assert.ok(!raw.includes('secret-req-id'));
});

test('回传报告与诊断包包含匿名体验聚合，且不含凭据', () => {
  const dir = tmp();
  recordRequest({ channel: 'spark', status: 200, ok: true, ms: 500 }, dir);
  const cfg = { telemetryEnabled: true, telemetryToken: 'ghp_supersecret_token', uxInsightsEnabled: true };
  const report = buildReport({ events: [], cfg, version: '4.2.0', id: 'abc-123', stateDir: dir });
  const bundle = buildSupportBundle({ cfg, version: '4.2.0', stateDir: dir });
  assert.equal(report.ux.schema, 'dsh-webai-gateway.insights.v1');
  assert.equal(report.ux.requests, 1);
  assert.equal(bundle.insights.requests, 1);
  assert.equal(bundle.uxInsightsEnabled, true);
  for (const obj of [report, bundle]) assert.ok(!JSON.stringify(obj).includes('ghp_supersecret_token'));
});
