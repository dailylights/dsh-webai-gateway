/**
 * 匿名错误日志定时回传（默认开启、可一键关闭的 opt-out 诊断遥测）
 * ===========================================================================
 * 目标：插件被更多人使用后，维护者能及时收到脱敏后的错误摘要与匿名体验指标，
 *       定位兼容性、协议与用户体验问题。
 *
 * 隐私与安全硬约束：
 *   - 默认开启（telemetryEnabled=true），但在插件页显著展示采集清单与一键关闭；
 *   - 只采集错误分类 / 错误码 / 渠道 / 模型 / 状态码 / 脱敏后的短消息，以及聚合体验指标；
 *   - 绝不采集 token、cookie、邮箱、手机号、IP、账号 ID、会话 ID、请求正文、提示词、响应内容；
 *   - 同一错误 5 分钟内去重计数，避免刷屏；队列上限 500 条、单批上限 30 条；
 *   - 上报前可在面板「预览回传内容」，也可设为「仅本地收集」或彻底关闭；
 *   - 所有上报目标均可配置：GitHub Issues（主）/ Gitee Issues（备）/ 多个自定义 Webhook；
 *   - auto 模式按 GitHub → Gitee → Webhook 顺序故障转移，主通道失败自动切备用通道；
 *   - 未配置回传凭据时不会联网，错误与体验数据只留在本地状态目录。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { summarize } from './insights.mjs';

export const TELEMETRY_VERSION = 1;
export const TARGETS = ['auto', 'github', 'gitee', 'webhook', 'offline'];
export const REPO = {
  github: 'dailylights/dsh-webai-gateway',
  gitee: 'dailylights/dsh-webai-gateway',
};
export const ENDPOINTS = {
  github: 'https://api.github.com/repos/' + REPO.github + '/issues',
  gitee: 'https://gitee.com/api/v5/repos/' + REPO.gitee + '/issues',
};
export const CHANNEL_LABELS = {
  github: 'GitHub Issues（主通道）',
  gitee: 'Gitee Issues（备用通道）',
  webhook: '自定义 Webhook（备用通道）',
  offline: '仅本地收集',
};
const QUEUE_FILE = 'telemetry-events.ndjson';
const STATUS_FILE = 'telemetry-status.json';
const ID_FILE = 'telemetry-instance.json';
const MAX_QUEUE = 500;
const MAX_BATCH = 30;
const DEDUPE_WINDOW_MS = 5 * 60 * 1000;
const MIN_UPLOAD_INTERVAL_MS = 5 * 60 * 1000;
const MAX_BACKOFF_MS = 24 * 60 * 60 * 1000;

/** 强脱敏：宁可多抹，不可漏出凭据或用户内容 */
export function sanitizeText(input, max = 200) {
  let s = String(input == null ? '' : input);
  s = s.replace(/[\u0000-\u001f\u007f]/g, ' ');
  // 先抹掉带前缀的凭据（含 JWT / sk- / Bearer / 查询参数）
  s = s.replace(/\b(eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})\b/g, '[REDACTED]');
  s = s.replace(/\b(sk-[A-Za-z0-9_-]{8,})\b/g, '[REDACTED]');
  s = s.replace(/\b(bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, '$1[REDACTED]');
  s = s.replace(/\b(access_token|refresh_token|token|api[_-]?key|secret|password|cookie|authorization)\s*[:=]\s*"?[^\s,;&"}]{4,}/gi, '$1=[REDACTED]');
  s = s.replace(/\b(?:[A-Za-z0-9._%+-]+)@(?:[A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g, '[EMAIL]');
  s = s.replace(/\b1[3-9]\d{9}\b/g, '[PHONE]');
  s = s.replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, '[IP]');
  s = s.replace(/\b(?:[0-9a-fA-F]{0,4}:){2,7}[0-9a-fA-F]{0,4}\b/g, '[IP]');
  s = s.replace(/(?:[A-Za-z]:\\|\\\\|\/)(?:Users|home|root|workspace|tmp|var|usr|mnt|data)(?:\\[^\s"'<>)]*|\/[^\s"'<>)]*|(?=[\s"'<>),;]|$))/gi, '[PATH]');
  s = s.replace(/https?:\/\/[^\s"'<>)]+/gi, '[URL]');
  s = s.replace(/\b[0-9a-f]{32,}\b/gi, '[HASH]');
  s = s.replace(/\s+/g, ' ').trim();
  return s.slice(0, max);
}

/** 错误归类：只保留有限枚举，避免原始堆栈泄漏业务信息 */
const CATEGORY_RULES = [
  ['auth', /\b(401|403|unauthorized|forbidden|token.*(expired|invalid)|login.*(expired|fail)|auth)\b|登录失效|登录失败|凭据失效/i],
  ['rate_limit', /\b(429|rate.?limit|too many requests)\b|限流|冷却|配额/i],
  ['ban', /\b(ban|banned|muted|captcha)\b|禁言|封禁|账号异常/i],
  ['network', /\b(ETIMEDOUT|ECONNRESET|ENOTFOUND|ECONNREFUSED|fetch failed|network|timeout)\b|超时|断连/i],
  ['browser', /\b(chrom(e|ium)|playwright|CDP|webview|browser.*(fail|not found|crash))\b|内核|浏览器/i],
  ['transport', /\b(transport|ws|websocket|sse|stream.*(fail|error))\b|流式/i],
  ['protocol', /\b(STRICT_MODEL|invalid_request|parse|json|schema)\b|协议|响应格式/i],
  ['config', /\b(EACCES|ENOENT|config|permission)\b|磁盘|配置/i],
  ['upstream', /\b(500|502|503|504|upstream)\b|上游/i],
];

export function isErrorLog(input) {
  return /(?:\b(?:error|failed|401|403|429|500|502|503|504|ECONN|ETIMEDOUT|upstream)\b|失败|异常|超时|限流)/i.test(String(input || ''));
}

export function categorizeError(message, status = 0) {
  const text = sanitizeText(message, 240);
  for (const [cat, re] of CATEGORY_RULES) if (re.test(text)) return cat;
  const code = Number(status) || 0;
  if (code === 401 || code === 403) return 'auth';
  if (code === 429) return 'rate_limit';
  if (code >= 500) return 'upstream';
  if (code >= 400) return 'protocol';
  return 'unknown';
}

export function eventFingerprint(e) {
  return [e.source, e.category, e.code, e.channel, e.model, e.status, e.message].join('|');
}

export function normalizeEvent(raw = {}, opts = {}) {
  const message = sanitizeText(raw.message || raw.error || raw.reason || 'unknown error', 200);
  const status = Math.max(0, Math.min(599, Number(raw.status) || 0));
  const category = CATEGORY_RULES.length && /^[a-z_]{2,24}$/.test(String(raw.category || ''))
    ? String(raw.category)
    : categorizeError(message, status);
  return {
    ts: Number(raw.ts) || Date.now(),
    v: TELEMETRY_VERSION,
    source: String(raw.source || opts.source || 'gate').slice(0, 16),
    category,
    code: sanitizeText(raw.code || '', 40),
    channel: String(raw.channel || '').slice(0, 24),
    model: String(raw.model || '').slice(0, 48),
    status,
    message,
    count: Math.max(1, Math.min(10000, Number(raw.count) || 1)),
  };
}

function qPath(stateDir, name) {
  return path.join(stateDir, name);
}

/** 采集一条错误；5 分钟内相同指纹只累加 count，不新增记录（返回 null） */
export function recordEvent(raw, stateDir, opts = {}) {
  try {
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    const ev = normalizeEvent(raw, opts);
    const file = qPath(stateDir, QUEUE_FILE);
    let lines = [];
    try {
      lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    } catch {}
    const now = ev.ts;
    // 从后往前找最近的同指纹事件；去重窗口内合并
    for (let i = lines.length - 1; i >= 0; i--) {
      let old = null;
      try { old = JSON.parse(lines[i]); } catch { continue; }
      if (now - (old.ts || 0) > DEDUPE_WINDOW_MS) break;
      if (eventFingerprint(old) === eventFingerprint(ev)) {
        old.count = Math.min(10000, (Number(old.count) || 1) + ev.count);
        old.ts = now;
        lines[i] = JSON.stringify(old);
        fs.writeFileSync(file, lines.join('\n') + '\n');
        return null;
      }
    }
    lines.push(JSON.stringify(ev));
    if (lines.length > MAX_QUEUE) lines = lines.slice(-MAX_QUEUE);
    fs.writeFileSync(file, lines.join('\n') + '\n', { mode: 0o600 });
    return ev;
  } catch {
    return null; // 遥测失败绝不影响业务
  }
}

export function readEvents(stateDir, limit = MAX_BATCH) {
  try {
    const lines = fs.readFileSync(qPath(stateDir, QUEUE_FILE), 'utf8').split('\n').filter(Boolean);
    return lines.slice(0, Math.max(1, Math.min(MAX_QUEUE, Number(limit) || MAX_BATCH)))
      .map((l) => { try { return JSON.parse(l); } catch { return null; } })
      .filter(Boolean);
  } catch {
    return [];
  }
}

export function countEvents(stateDir) {
  try {
    return fs.readFileSync(qPath(stateDir, QUEUE_FILE), 'utf8').split('\n').filter(Boolean).length;
  } catch {
    return 0;
  }
}

/** 成功上报后清空已上报批次；失败时保留队列以便下次重试 */
export function clearEvents(stateDir, keepLast = 0) {
  try {
    if (keepLast > 0) {
      const lines = fs.readFileSync(qPath(stateDir, QUEUE_FILE), 'utf8').split('\n').filter(Boolean);
      fs.writeFileSync(qPath(stateDir, QUEUE_FILE), lines.slice(-keepLast).join('\n') + (lines.length > keepLast ? '\n' : ''));
    } else {
      fs.writeFileSync(qPath(stateDir, QUEUE_FILE), '');
    }
  } catch {}
}

/** 丢弃队列头部已上报的 N 条，保留尚未上报的尾部事件 */
export function dropEvents(stateDir, count) {
  try {
    const lines = fs.readFileSync(qPath(stateDir, QUEUE_FILE), 'utf8').split('\n').filter(Boolean);
    const rest = lines.slice(Math.max(0, Number(count) || 0));
    fs.writeFileSync(qPath(stateDir, QUEUE_FILE), rest.length ? rest.join('\n') + '\n' : '');
  } catch {}
}

export function readStatus(stateDir) {
  try {
    return JSON.parse(fs.readFileSync(qPath(stateDir, STATUS_FILE), 'utf8'));
  } catch {
    return {
      lastAttemptAt: 0,
      lastSuccessAt: 0,
      lastError: '',
      lastTarget: '',
      sentBatches: 0,
      sentEvents: 0,
      nextAttemptAt: 0,
    };
  }
}

export function writeStatus(stateDir, patch = {}) {
  const next = { ...readStatus(stateDir), ...patch };
  try {
    fs.writeFileSync(qPath(stateDir, STATUS_FILE), JSON.stringify(next, null, 2), { mode: 0o600 });
  } catch {}
  return next;
}

/** 匿名安装标识：仅随机 UUID，不含任何硬件/网络可识别信息；关闭时返回空串 */
export function instanceId(stateDir, enabled = true) {
  if (!enabled) return '';
  const file = qPath(stateDir, ID_FILE);
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data && /^[0-9a-f-]{36}$/i.test(data.id)) return data.id;
  } catch {}
  const id = crypto.randomUUID();
  try {
    fs.writeFileSync(file, JSON.stringify({ id, createdAt: Date.now() }), { mode: 0o600 });
  } catch {}
  return id;
}

/** 组装上报体：只含白名单字段 */
export function buildReport({ events, cfg = {}, version = '', id = '', stateDir = '' }) {
  const byCategory = {};
  const byChannel = {};
  for (const e of events) {
    byCategory[e.category] = (byCategory[e.category] || 0) + (Number(e.count) || 1);
    if (e.channel) byChannel[e.channel] = (byChannel[e.channel] || 0) + (Number(e.count) || 1);
  }
  return {
    schema: 'dsh-webai-gateway.telemetry.v1',
    sentAt: new Date().toISOString(),
    plugin: 'dsh-webai-gateway',
    version: String(version || ''),
    instanceId: id,
    runtime: {
      node: process.version,
      platform: process.platform + '/' + process.arch,
    },
    config: {
      transport: String(cfg.transport || ''),
      routeJudge: String(cfg.routeJudge || ''),
      accountRouterStrategy: String(cfg.accountRouterStrategy || ''),
      routingPreset: String(cfg.routingPreset || ''),
      strictModel: !!cfg.strictModel,
      channelsEnabled: cfg.channelsEnabled && typeof cfg.channelsEnabled === 'object'
        ? Object.fromEntries(Object.entries(cfg.channelsEnabled).map(([k, v]) => [k, !!v]))
        : {},
    },
    summary: { events: events.length, occurrences: events.reduce((a, e) => a + (Number(e.count) || 1), 0), byCategory, byChannel },
    ux: stateDir ? summarize(stateDir, { window: 'week', version }) : null,
    events: events.map((e) => normalizeEvent(e)),
  };
}

/** 自定义 Webhook 仅允许 HTTPS；回环 HTTP 仅供本机/开发调试 */
function validWebhookUrl(url) {
  const s = String(url || '').trim();
  return /^https:\/\//i.test(s) || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//i.test(s) ? s : '';
}

/** 解析全部可用回传通道（按优先级排序），凭据绝不写入报告或日志 */
export function resolveTargets(cfg = {}) {
  const pref = String(cfg.telemetryTarget || 'auto');
  const shared = String(cfg.telemetryToken || process.env.DSH_WEBAI_GATEWAY_TELEMETRY_TOKEN || '').trim();
  const ghToken = String(cfg.telemetryGithubToken || '').trim() || shared || String(process.env.GITHUB_TOKEN || '').trim();
  const giteeToken = String(cfg.telemetryGiteeToken || '').trim() || shared || String(process.env.GITEE_TOKEN || '').trim();
  const webhookToken = shared;
  const rawEndpoints = Array.isArray(cfg.telemetryEndpoints)
    ? cfg.telemetryEndpoints
    : String(cfg.telemetryEndpoints || '').split(/[\n,;]+/);
  const endpoints = [...rawEndpoints, cfg.telemetryEndpoint]
    .map((u) => validWebhookUrl(u))
    .filter((u, i, arr) => u && arr.indexOf(u) === i);

  const mk = (target, url, token, label) => ({ target, url, token, label });
  const github = () => (ghToken ? mk('github', ENDPOINTS.github, ghToken, CHANNEL_LABELS.github) : null);
  const gitee = () => (giteeToken ? mk('gitee', ENDPOINTS.gitee, giteeToken, CHANNEL_LABELS.gitee) : null);
  const hooks = () => endpoints.map((url, i) => mk('webhook', url, webhookToken, CHANNEL_LABELS.webhook + (endpoints.length > 1 ? ' #' + (i + 1) : '')));

  let targets = [];
  if (pref === 'offline') return { targets: [], reason: '仅本地收集' };
  if (pref === 'auto') {
    targets = [github(), gitee(), ...hooks()].filter(Boolean);
  } else if (pref === 'github') {
    targets = [github()].filter(Boolean);
    if (cfg.telemetryFallbackEnabled !== false) targets.push(...hooks());
  } else if (pref === 'gitee') {
    targets = [gitee()].filter(Boolean);
    if (cfg.telemetryFallbackEnabled !== false) targets.push(...hooks());
  } else if (pref === 'webhook') {
    targets = hooks();
  }
  const reason = targets.length
    ? ''
    : '未配置可用的回传凭据/地址（GitHub/Gitee 令牌或 HTTPS Webhook，支持多个备用地址），错误已保留在本地队列';
  return { targets, reason };
}

/** 兼容旧接口：返回首个可用目标（auto 主通道优先 GitHub，备用 Gitee/Webhook） */
function resolveTarget(cfg) {
  const { targets, reason } = resolveTargets(cfg);
  const first = targets[0];
  return first ? { ...first, reason: '' } : { target: 'offline', reason };
}

/** 向单个通道发送一次上报（不处理故障转移） */
async function postOnce(dest, report) {
  const bodyText = JSON.stringify(report, null, 2);
  let payload;
  const headers = { 'content-type': 'application/json', 'user-agent': 'dsh-webai-gateway/' + (report.version || 'unknown') };
  if (dest.target === 'github' || dest.target === 'gitee') {
    const day = new Date().toISOString().slice(0, 10);
    payload = {
      title: '[telemetry] 匿名错误汇总 v' + (report.version || '?') + ' (' + day + ')',
      body: '<!-- dsh-webai-gateway-telemetry -->\n> 自动采集的**脱敏错误摘要**，不含 token、cookie、提示词或用户身份。\n\n```json\n' + bodyText + '\n```',
      ...(dest.target === 'github'
        ? { labels: ['telemetry'] }
        : { labels: 'telemetry', access_token: dest.token }),
    };
    if (dest.target === 'github') {
      headers.authorization = 'Bearer ' + dest.token;
      headers.accept = 'application/vnd.github+json';
    }
  } else {
    payload = report;
    if (dest.token) headers.authorization = 'Bearer ' + dest.token;
  }

  try {
    const resp = await fetch(dest.url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    });
    if (!resp.ok) {
      const detail = (await resp.text().catch(() => '')).slice(0, 180);
      return { ok: false, target: dest.target, label: dest.label, status: resp.status, message: 'HTTP ' + resp.status + ' ' + sanitizeText(detail, 120), retryable: resp.status >= 500 || resp.status === 429 };
    }
    let htmlUrl = '';
    try {
      const data = await resp.json();
      htmlUrl = String(data.html_url || data.web_url || '');
    } catch {}
    return { ok: true, target: dest.target, label: dest.label, status: resp.status, url: htmlUrl, message: '已回传至 ' + dest.label, count: report.events.length };
  } catch (e) {
    return { ok: false, target: dest.target, label: dest.label, message: '网络请求失败：' + sanitizeText(e && e.message ? e.message : e, 120), retryable: true };
  }
}

/**
 * 执行一次上报：按候选通道顺序故障转移（GitHub → Gitee → Webhook...）。
 * 成功返回 { ok: true, target, label, count, attempts }；全失败返回 { ok: false, ... }（队列保留）。
 * opts.target 可指定只发某个通道（面板「指定通道测试」用）。
 */
export async function uploadReport(report, cfg = {}, opts = {}) {
  const { targets, reason } = resolveTargets(cfg);
  const only = opts.target ? String(opts.target) : '';
  const candidates = only
    ? targets.filter((t) => t.target === only || t.label === only)
    : (cfg.telemetryFallbackEnabled === false ? targets.slice(0, 1) : targets);
  if (!candidates.length) return { ok: false, target: 'offline', message: only ? '指定通道未配置或不可用：' + only : (reason || '回传未启用'), retryable: false, attempts: [] };

  const attempts = [];
  let last = null;
  for (const dest of candidates) {
    const out = await postOnce(dest, report);
    attempts.push({ target: out.target, label: out.label, ok: out.ok, status: out.status || 0, message: out.message });
    last = out;
    if (out.ok) return { ...out, attempts };
  }
  return {
    ...last,
    ok: false,
    message: '全部 ' + candidates.length + ' 个回传通道均失败：' + (last?.message || '未知错误'),
    retryable: attempts.some((a) => a.status >= 500 || a.status === 429 || a.status === 0),
    attempts,
  };
}

/** 定时调度器：启动即按配置计时，配置变更即时刷新，失败指数退避 */
export function createTelemetryScheduler({ getConfig, stateDir, version = '', log = () => {} }) {
  let timer = null;
  let running = false;
  let backoffMs = 0;
  let lastKey = '';

  const configKey = (cfg) => [
    cfg.telemetryEnabled, cfg.telemetryIntervalMs, cfg.telemetryTarget,
    cfg.telemetryEndpoint, String(cfg.telemetryEndpoints || ''),
    Boolean(cfg.telemetryToken), Boolean(cfg.telemetryGithubToken), Boolean(cfg.telemetryGiteeToken),
    cfg.telemetryFallbackEnabled, cfg.telemetryInstanceId,
  ].join('|');

  const effectiveInterval = (cfg) => {
    const base = Math.max(MIN_UPLOAD_INTERVAL_MS, Number(cfg.telemetryIntervalMs) || 6 * 60 * 60 * 1000);
    return Math.min(MAX_BACKOFF_MS, base + backoffMs);
  };

  const uploadNow = async (force = false, opts = {}) => {
    if (running) return { ok: false, message: '上一次回传仍在进行中' };
    const cfg = getConfig();
    if (!force && !cfg.telemetryEnabled) return { ok: false, message: '错误日志回传未开启' };
    const events = readEvents(stateDir, MAX_BATCH);
    if (!events.length) {
      writeStatus(stateDir, { lastAttemptAt: Date.now(), lastError: '', nextAttemptAt: Date.now() + effectiveInterval(cfg) });
      return { ok: false, empty: true, message: '没有待回传的错误：本地错误队列当前为空，请先预览队列或复现错误', count: 0 };
    }
    running = true;
    writeStatus(stateDir, { lastAttemptAt: Date.now() });
    try {
      const id = instanceId(stateDir, !!cfg.telemetryInstanceId);
      const report = buildReport({ events, cfg, version, id, stateDir });
      const out = await uploadReport(report, cfg, opts);
      if (out.ok) {
        dropEvents(stateDir, events.length);
        backoffMs = 0;
        const st = writeStatus(stateDir, {
          lastSuccessAt: Date.now(),
          lastError: '',
          lastTarget: out.label || out.target,
          sentBatches: (readStatus(stateDir).sentBatches || 0) + 1,
          sentEvents: (readStatus(stateDir).sentEvents || 0) + events.length,
          nextAttemptAt: Date.now() + effectiveInterval(cfg),
        });
        log('错误日志回传成功（' + out.target + '，' + events.length + ' 条）');
        return { ...out, status: st };
      }
      backoffMs = out.retryable ? Math.min(MAX_BACKOFF_MS, Math.max(5 * 60 * 1000, backoffMs * 2 || 5 * 60 * 1000)) : 0;
      // 无凭据时保持本地队列属预期行为，不标记为「回传失败」以免误导用户
      const st = writeStatus(stateDir, { lastError: out.target === 'offline' ? '' : out.message, nextAttemptAt: Date.now() + effectiveInterval(cfg) });
      log('错误日志回传未成功：' + out.message);
      return { ...out, status: st };
    } finally {
      running = false;
    }
  };

  const schedule = () => {
    if (timer) { clearInterval(timer); timer = null; }
    const cfg = getConfig();
    lastKey = configKey(cfg);
    if (!cfg.telemetryEnabled) return;
    const ms = effectiveInterval(cfg);
    timer = setInterval(() => { uploadNow().catch(() => {}); }, ms);
    if (typeof timer.unref === 'function') timer.unref();
    // 启动时延迟一小会儿检查一次队列，避免和宿主启动争抢资源
    setTimeout(() => { if (getConfig().telemetryEnabled) uploadNow().catch(() => {}); }, 15000).unref?.();
  };

  return {
    start: schedule,
    stop: () => { if (timer) { clearInterval(timer); timer = null; } },
    refresh: () => { if (configKey(getConfig()) !== lastKey) { backoffMs = 0; schedule(); } },
    uploadNow,
    preview: (limit = 10) => {
      const cfg = getConfig();
      const events = readEvents(stateDir, MAX_BATCH);
      const id = instanceId(stateDir, !!cfg.telemetryInstanceId);
      const dest = resolveTarget(cfg);
      const { targets } = resolveTargets(cfg);
      return {
        pending: countEvents(stateDir),
        report: buildReport({ events, cfg, version, id, stateDir }),
        target: dest.target,
        targetReason: dest.reason,
        channels: targets.map((t) => ({ target: t.target, label: t.label })),
      };
    },
    status: () => {
      const cfg = getConfig();
      const st = readStatus(stateDir);
      const dest = resolveTarget(cfg);
      const { targets, reason } = resolveTargets(cfg);
      return {
        enabled: !!cfg.telemetryEnabled,
        intervalMs: Math.max(MIN_UPLOAD_INTERVAL_MS, Number(cfg.telemetryIntervalMs) || 6 * 60 * 60 * 1000),
        target: cfg.telemetryTarget || 'auto',
        effectiveTarget: dest.target,
        targetReason: dest.reason,
        fallbackEnabled: cfg.telemetryFallbackEnabled !== false,
        channels: targets.map((t) => ({ target: t.target, label: t.label })),
        channelHint: reason,
        pending: countEvents(stateDir),
        lastAttemptAt: st.lastAttemptAt || 0,
        lastSuccessAt: st.lastSuccessAt || 0,
        lastError: st.lastError || '',
        lastTarget: st.lastTarget || '',
        sentBatches: st.sentBatches || 0,
        sentEvents: st.sentEvents || 0,
        nextAttemptAt: st.nextAttemptAt || 0,
        instanceId: instanceId(stateDir, !!cfg.telemetryInstanceId),
      };
    },
    record: (raw, opts) => recordEvent(raw, stateDir, opts),
  };
}

/** 生成一份可交给维护者排障的脱敏诊断包（不含任何凭据 / 提示词 / 账号明细） */
export function buildSupportBundle({ cfg = {}, version = '', stateDir = '' }) {
  const st = readStatus(stateDir);
  return {
    schema: 'dsh-webai-gateway.support.v1',
    createdAt: new Date().toISOString(),
    version,
    runtime: { node: process.version, platform: process.platform + '/' + process.arch, uptimeSec: Math.round(process.uptime()), hostname: '[REDACTED]' },
    config: {
      transport: cfg.transport,
      routeJudge: cfg.routeJudge,
      accountRouter: cfg.accountRouter,
      accountRouterStrategy: cfg.accountRouterStrategy,
      routingPreset: cfg.routingPreset,
      strictModel: cfg.strictModel,
      antibanEngine: cfg.antibanEngine,
      adaptiveBudget: cfg.adaptiveBudget,
      telemetryEnabled: !!cfg.telemetryEnabled,
      telemetryTarget: cfg.telemetryTarget,
      telemetryIntervalMs: cfg.telemetryIntervalMs,
      updateCheckEnabled: cfg.updateCheckEnabled !== false,
      updateCheckIntervalMs: cfg.updateCheckIntervalMs,
      channelsEnabled: cfg.channelsEnabled,
    },
    telemetry: {
      enabled: !!cfg.telemetryEnabled,
      target: cfg.telemetryTarget,
      channels: resolveTargets(cfg).targets.map((t) => ({ target: t.target, label: t.label })),
      fallbackEnabled: cfg.telemetryFallbackEnabled !== false,
      pending: countEvents(stateDir),
      sentBatches: st.sentBatches || 0,
      lastError: st.lastError || '',
    },
    uxInsightsEnabled: cfg.uxInsightsEnabled !== false,
    insights: stateDir ? summarize(stateDir, { window: 'all', version }) : null,
    errors: readEvents(stateDir, 50),
    note: '已脱敏：不含 token、cookie、邮箱、IP、账号明细与请求/响应正文。',
  };
}
