/**
 * 匿名使用体验洞察（默认开启，opt-out）
 * ===========================================================================
 * 目标：让维护者真正「了解用户使用体验」，而不仅仅收到零散报错。
 *   聚合脱敏后的成功率、延迟、渠道/模型可用性、功能使用频次、满意度反馈，
 *   生成本地体验健康度评分与优化建议，并可随错误回传一起上报。
 *
 * 隐私硬约束（与 server/telemetry.mjs 一致）：
 *   - 只存白名单枚举与聚合计数/耗时，绝不保存请求正文、提示词、响应内容、
 *     token、cookie、账号 ID、会话 ID、邮箱、手机号、IP、本机路径或 URL；
 *   - 反馈一句话必须经 sanitizeText 强脱敏并截断（≤160 字）；
 *   - 全部数据落盘在 <STATE_DIR>/insights.json（0600），可随时在面板查看或清空；
 *   - 任何异常均静默降级，绝不影响网关请求。
 */
import fs from 'node:fs';
import path from 'node:path';
import { sanitizeText, categorizeError } from './telemetry.mjs';

export const INSIGHTS_VERSION = 1;
const FILE = 'insights.json';
const MAX_LATENCY_SAMPLES = 400;
const MAX_DAYS = 14;
const MAX_FEEDBACK = 30;
const MAX_FEATURES = 60;
const FLUSH_THRESHOLD = 20;
const FLUSH_DELAY_MS = 3000;

export const FEATURE_ACTIONS = [
  'page_view', 'config_change', 'login', 'accounts_import', 'accounts_export',
  'accounts_bulk', 'update_check', 'update_install', 'support_bundle',
  'telemetry_preview', 'telemetry_upload', 'feedback', 'probe',
  'token_refresh', 'route_change', 'diagnostics_export',
];
export const FEEDBACK_TAGS = ['稳定', '速度', '功能', '文档', '兼容', '其他'];
const FEATURE_SET = new Set(FEATURE_ACTIONS);
const TAG_SET = new Set(FEEDBACK_TAGS);

const caches = new Map();
const flushTimers = new Map();

const dayKey = (ts = Date.now()) => new Date(ts).toISOString().slice(0, 10);

function fresh() {
  return {
    v: INSIGHTS_VERSION,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    starts: 0,
    requests: 0,
    ok: 0,
    err: 0,
    latencySamples: [],
    channels: {},
    models: {},
    kinds: {},
    statuses: {},
    categories: {},
    features: {},
    feedback: [],
    days: {},
  };
}

function filePath(stateDir) {
  return path.join(stateDir, FILE);
}

export function load(stateDir) {
  try {
    const hit = caches.get(stateDir);
    if (hit) return hit;
  } catch {}
  let data = fresh();
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath(stateDir), 'utf8'));
    if (parsed && parsed.v === INSIGHTS_VERSION) {
      data = { ...fresh(), ...parsed };
      data.latencySamples = Array.isArray(data.latencySamples) ? data.latencySamples.slice(-MAX_LATENCY_SAMPLES) : [];
      data.feedback = Array.isArray(data.feedback) ? data.feedback.slice(-MAX_FEEDBACK) : [];
      data.days = data.days && typeof data.days === 'object' ? data.days : {};
    }
  } catch {}
  try { caches.set(stateDir, data); } catch {}
  return data;
}

/** 落盘（0600）；同时供测试与进程退出前调用 */
export function flush(stateDir) {
  clearTimeout(flushTimers.get(stateDir));
  flushTimers.delete(stateDir);
  const data = caches.get(stateDir);
  if (!data) return;
  try {
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    data.updatedAt = Date.now();
    data._pending = 0;
    fs.writeFileSync(filePath(stateDir), JSON.stringify(data), { mode: 0o600 });
  } catch {}
}

function markDirty(stateDir, immediate = false) {
  const d = caches.get(stateDir);
  if (!d) return;
  d._pending = (d._pending || 0) + 1;
  if (immediate || d._pending >= FLUSH_THRESHOLD) return flush(stateDir);
  if (flushTimers.has(stateDir)) return;
  const t = setTimeout(() => flush(stateDir), FLUSH_DELAY_MS);
  if (typeof t.unref === 'function') t.unref();
  flushTimers.set(stateDir, t);
}

function bumpBucket(bucket, key, ok, ms = 0) {
  const k = String(key || '').replace(/[^a-zA-Z0-9._/-]/g, '').slice(0, 48);
  if (!k) return;
  const cur = (bucket[k] ||= { total: 0, ok: 0, err: 0, msSum: 0 });
  cur.total++;
  if (ok) cur.ok++;
  else cur.err++;
  cur.msSum += ms;
}

function dayBucket(data, key) {
  return (data.days[key] ||= {
    requests: 0, ok: 0, err: 0, latencySamples: [],
    channels: {}, categories: {}, features: {}, feedback: 0,
  });
}

function pruneDays(data) {
  const keys = Object.keys(data.days).sort();
  while (keys.length > MAX_DAYS) delete data.days[keys.shift()];
}

/** 记录一次网关启动（用于统计活跃安装与升级后重启频率） */
export function recordStart(stateDir) {
  try {
    const d = load(stateDir);
    d.starts++;
    markDirty(stateDir);
  } catch {}
}

/** 记录一次请求摘要；字段全部来自引擎内部白名单，不含任何用户内容 */
export function recordRequest(raw = {}, stateDir) {
  try {
    const d = load(stateDir);
    const ok = raw.ok !== false && !raw.error && !(Number(raw.status) >= 400);
    const ms = Math.max(0, Math.min(600000, Math.round(Number(raw.ms) || 0)));
    const status = Math.max(0, Math.min(599, Number(raw.status) || 0));
    const channel = String(raw.channel || 'unknown');
    const model = String(raw.model || '');
    const kind = String(raw.kind || 'chat');
    const category = /^[a-z_]{2,24}$/.test(String(raw.category || ''))
      ? String(raw.category)
      : categorizeError(String(raw.error || ''), status);

    d.requests++;
    if (ok) d.ok++;
    else d.err++;
    if (ms > 0) {
      d.latencySamples.push(ms);
      if (d.latencySamples.length > MAX_LATENCY_SAMPLES) d.latencySamples.shift();
    }
    bumpBucket(d.channels, channel, ok, ms);
    if (model) bumpBucket(d.models, model, ok, ms);
    bumpBucket(d.kinds, kind, ok, ms);
    if (status) d.statuses[String(status)] = (d.statuses[String(status)] || 0) + 1;
    if (!ok) d.categories[category] = (d.categories[category] || 0) + 1;

    const day = dayBucket(d, dayKey(raw.ts));
    day.requests++;
    if (ok) day.ok++;
    else day.err++;
    if (ms > 0) {
      day.latencySamples.push(ms);
      if (day.latencySamples.length > MAX_LATENCY_SAMPLES) day.latencySamples.shift();
    }
    bumpBucket(day.channels, channel, ok, ms);
    if (!ok) day.categories[category] = (day.categories[category] || 0) + 1;
    pruneDays(d);
    markDirty(stateDir);
  } catch {}
}

/** 记录一次面板功能使用（仅枚举动作，不含具体参数） */
export function recordFeature(action, stateDir, label = '') {
  try {
    const a = FEATURE_SET.has(String(action)) ? String(action) : '';
    if (!a) return;
    const d = load(stateDir);
    d.features[a] = (d.features[a] || 0) + 1;
    const day = dayBucket(d, dayKey());
    const l = String(label || '').replace(/[^a-zA-Z0-9\u4e00-\u9fa5 _·/-]/g, '').slice(0, 24);
    const key = l ? a + ':' + l : a;
    day.features[key] = (day.features[key] || 0) + 1;
    if (Object.keys(d.features).length > MAX_FEATURES) {
      const sorted = Object.keys(d.features).sort((x, y) => d.features[x] - d.features[y]);
      while (sorted.length > MAX_FEATURES) delete d.features[sorted.shift()];
    }
    pruneDays(d);
    markDirty(stateDir);
  } catch {}
}

/** 记录一条满意度微反馈：1-5 星 + 固定标签 + 强脱敏的一句话 */
export function recordFeedback(raw = {}, stateDir) {
  try {
    const d = load(stateDir);
    const value = Number(raw.rating);
    if (!Number.isFinite(value) || value < 1 || value > 5) return null;
    const rating = Math.round(value);
    const tag = TAG_SET.has(String(raw.tag || '')) ? String(raw.tag) : '其他';
    const comment = sanitizeText(String(raw.comment || ''), 160);
    const item = { ts: Date.now(), rating, tag, comment };
    d.feedback.push(item);
    if (d.feedback.length > MAX_FEEDBACK) d.feedback = d.feedback.slice(-MAX_FEEDBACK);
    dayBucket(d, dayKey()).feedback++;
    markDirty(stateDir);
    return item;
  } catch {
    return null;
  }
}

export function clearFeedback(stateDir) {
  try {
    const d = load(stateDir);
    d.feedback = [];
    markDirty(stateDir);
    flush(stateDir);
  } catch {}
}

export function reset(stateDir) {
  try {
    caches.set(stateDir, fresh());
    flush(stateDir);
  } catch {}
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function rank(map, limit = 8) {
  return Object.entries(map || {})
    .map(([key, v]) => ({
      key,
      total: Number(v.total) || 0,
      ok: Number(v.ok) || 0,
      err: Number(v.err) || 0,
      avgMs: (Number(v.total) || 0) ? Math.round((Number(v.msSum) || 0) / v.total) : 0,
      successRate: (Number(v.total) || 0) ? Math.round((Number(v.ok) || 0) / v.total * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.total - a.total)
    .slice(0, limit);
}

/** 体验健康度评分（0-100）与基于聚合数据的可执行建议 */
function buildHealth(summary) {
  let score = 100;
  const advice = [];
  const rate = summary.successRate;
  if (summary.requests >= 3) {
    if (rate < 99) score -= Math.min(40, Math.round((99 - rate) * 2));
    if (rate < 95) advice.push({ level: 'warn', code: 'low_success_rate', text: '请求成功率偏低，可在「总览」查看失败流水，并检查渠道权重与登录态。' });
    const p95 = summary.latency.p95;
    if (p95 > 3000) {
      score -= Math.min(25, Math.round((p95 - 3000) / 1000 * 3));
      advice.push({ level: 'warn', code: 'high_latency', text: 'P95 响应耗时较高，可尝试切换传输层（auto / browser / native / node）或调整渠道权重。' });
    }
    const bad = summary.channels.find((c) => c.total >= 5 && c.successRate < 70);
    if (bad) {
      score -= 8;
      advice.push({ level: 'warn', code: 'channel_unhealthy', text: '渠道 ' + bad.key + ' 可用性偏低（' + bad.successRate + '%），可在「模型·路由」降低其权重或临时停用。' });
    }
    const cats = summary.errorCategories;
    if ((cats.auth || 0) >= 3) advice.push({ level: 'warn', code: 'auth_expired', text: '出现多次凭据失效，建议在「账号」中重新登录或开启 token 续期调度。' });
    if ((cats.rate_limit || 0) >= 3) advice.push({ level: 'info', code: 'rate_limit', text: '出现多次限流/冷却，可扩充账号池或降低账号级 RPM 上限。' });
    if ((cats.ban || 0) >= 2) advice.push({ level: 'warn', code: 'ban_signal', text: '出现封禁风险信号，建议启用「防封」预设或夜间节律。' });
    if ((cats.browser || 0) >= 3) advice.push({ level: 'info', code: 'browser_engine', text: '浏览器内核相关报错较多，可在「运行」检查内核安装状态。' });
  }
  if (summary.feedback.count >= 1) {
    const low = summary.feedback.avgRating < 3.5;
    if (low) score -= Math.min(20, Math.round((4 - summary.feedback.avgRating) * 8));
    if (low) advice.push({ level: 'warn', code: 'low_rating', text: '用户满意度评分偏低，请查看下方脱敏反馈并到仓库 Issue 反馈细节。' });
  }
  score = Math.max(0, Math.min(100, score));
  return { score, level: score >= 85 ? '良好' : score >= 60 ? '一般' : '需关注', advice };
}

/**
 * 聚合摘要：window = 'day' | 'week' | 'all'（默认 week）
 * 只输出脱敏聚合字段，可直接放进回传报告与诊断包。
 */
export function summarize(stateDir, { window = 'week', version = '' } = {}) {
  const d = load(stateDir);
  const samples = [];
  const channels = {};
  const categories = {};
  const features = {};
  let requests = 0;
  let ok = 0;
  let err = 0;
  let feedbackCount = 0;

  const mergeBucket = (map, target) => {
    for (const [k, v] of Object.entries(map || {})) {
      const cur = (target[k] ||= { total: 0, ok: 0, err: 0, msSum: 0 });
      cur.total += Number(v.total) || 0;
      cur.ok += Number(v.ok) || 0;
      cur.err += Number(v.err) || 0;
      cur.msSum += Number(v.msSum) || 0;
    }
  };

  if (window === 'day' || window === 'week') {
    const keys = Object.keys(d.days).sort();
    const today = dayKey();
    const cutoff = new Date(Date.now() - (window === 'day' ? 1 : 7) * 86400000).toISOString().slice(0, 10);
    for (const k of keys) {
      if (window === 'day' ? k !== today : k < cutoff) continue;
      const b = d.days[k];
      requests += b.requests || 0;
      ok += b.ok || 0;
      err += b.err || 0;
      samples.push(...(b.latencySamples || []));
      mergeBucket(b.channels, channels);
      for (const [c, n] of Object.entries(b.categories || {})) categories[c] = (categories[c] || 0) + n;
      for (const [f, n] of Object.entries(b.features || {})) features[f] = (features[f] || 0) + n;
      feedbackCount += b.feedback || 0;
    }
  } else {
    requests = d.requests || 0;
    ok = d.ok || 0;
    err = d.err || 0;
    samples.push(...(d.latencySamples || []));
    mergeBucket(d.channels, channels);
    Object.assign(categories, d.categories || {});
    Object.assign(features, d.features || {});
    feedbackCount = (d.feedback || []).length;
  }

  const sorted = samples.slice(-MAX_LATENCY_SAMPLES).sort((a, b) => a - b);
  const sum = sorted.reduce((a, b) => a + b, 0);
  const feedbackList = d.feedback || [];
  const avgRating = feedbackList.length
    ? Math.round(feedbackList.reduce((a, f) => a + Number(f.rating || 0), 0) / feedbackList.length * 10) / 10
    : 0;
  const summary = {
    schema: 'dsh-webai-gateway.insights.v1',
    window,
    version: String(version || ''),
    starts: d.starts || 0,
    requests,
    ok,
    err,
    successRate: requests ? Math.round(ok / requests * 1000) / 10 : 0,
    latency: {
      count: sorted.length,
      avg: sorted.length ? Math.round(sum / sorted.length) : 0,
      p50: percentile(sorted, 50),
      p95: percentile(sorted, 95),
    },
    channels: rank(channels, 8),
    models: rank(window === 'all' ? d.models : {}, 6),
    errorCategories: Object.fromEntries(Object.entries(categories).sort((a, b) => b[1] - a[1]).slice(0, 8)),
    features: Object.fromEntries(Object.entries(features).sort((a, b) => b[1] - a[1]).slice(0, 20)),
    feedback: {
      count: feedbackCount,
      avgRating,
      ratings: [1, 2, 3, 4, 5].map((n) => feedbackList.filter((f) => f.rating === n).length),
      recent: feedbackList.slice(-5).map((f) => ({ ts: f.ts, rating: f.rating, tag: f.tag, comment: f.comment })),
    },
  };
  summary.health = buildHealth(summary);
  return summary;
}

/** 生成可贴到 Issue / 直接发给维护者的脱敏体验报告（Markdown） */
export function markdownReport(stateDir, { version = '', window = 'week' } = {}) {
  const s = summarize(stateDir, { window, version });
  const lines = [
    '## dsh-webai-gateway 使用体验报告（匿名脱敏）',
    '',
    '- 版本：v' + (s.version || '?') + ' · 统计窗口：' + (window === 'all' ? '累计' : window === 'day' ? '近 24 小时' : '近 7 天'),
    '- 体验健康度：**' + s.health.score + '/100（' + s.health.level + '）**',
    '- 启动次数：' + s.starts + ' · 请求总数：' + s.requests + ' · 成功率：' + s.successRate + '%',
    '- 延迟：P50 ' + s.latency.p50 + 'ms / P95 ' + s.latency.p95 + 'ms / 均值 ' + s.latency.avg + 'ms（样本 ' + s.latency.count + '）',
    '- 满意度：' + (s.feedback.count ? s.feedback.avgRating + '/5（' + s.feedback.count + ' 条）' : '暂无'),
    '',
    '### 渠道可用性',
    '',
  ];
  if (s.channels.length) {
    lines.push('| 渠道 | 请求 | 成功率 | 平均耗时 |', '|---|---:|---:|---:|');
    for (const c of s.channels) lines.push('| ' + c.key + ' | ' + c.total + ' | ' + c.successRate + '% | ' + c.avgMs + 'ms |');
  } else lines.push('- 暂无请求数据');
  const errs = Object.entries(s.errorCategories);
  lines.push('', '### 错误分类（脱敏枚举）', '');
  lines.push(errs.length ? errs.map(([k, v]) => k + ': ' + v).join(' · ') : '- 无');
  const feats = Object.entries(s.features);
  lines.push('', '### 功能使用频次', '');
  lines.push(feats.length ? feats.map(([k, v]) => k + ': ' + v).join(' · ') : '- 无');
  if (s.feedback.recent.length) {
    lines.push('', '### 最近满意度反馈（已脱敏）', '');
    for (const f of s.feedback.recent) lines.push('- ' + f.rating + '★ [' + f.tag + '] ' + (f.comment || '（无文字）'));
  }
  if (s.health.advice.length) {
    lines.push('', '### 自动建议', '');
    for (const a of s.health.advice) lines.push('- ' + a.text);
  }
  lines.push('', '> 本报告仅含聚合计数与脱敏短反馈，不含 token、cookie、账号、提示词、请求/响应正文、IP 或本地路径。');
  return lines.join('\n');
}

/** 注册进程退出前落盘，避免丢最后几秒的数据 */
let exitHookRegistered = false;
export function registerExitFlush(stateDir) {
  if (exitHookRegistered) return;
  exitHookRegistered = true;
  try { process.once('exit', () => flush(stateDir)); } catch {}
}
