/**
 * 轻量请求指标（内存态，重启清零）
 * ===========================================================================
 * 目标：给管理面板「总览」提供实时可观测数据 —— 总调用数 / 成功率 / 分渠道、
 * 分模型、分路由规则统计 / 延迟均值·P50·P95 / Token 累计 / 最近请求流水 / 进程资源占用。
 *
 * 设计约束：
 *   - 纯内存、零依赖、固定上限（最近 40 条流水 + 200 个延迟样本），资源占用恒定；
 *   - 只记录摘要字段，绝不保存请求正文 / 凭据；
 *   - 通过 res 的 finish 事件自动收尾，不侵入业务返回路径；
 *     处理器只需在合适时机写 res._metric = { model, channel, rule, ... } 即可。
 */

import { recordTrace } from './request-trace.mjs';

const MAX_RECENT = 40;
const MAX_LATENCIES = 200;

function fresh() {
  return {
    startedAt: Date.now(),
    total: 0,
    ok: 0,
    err: 0,
    byKind: {},
    byChannel: {},
    byModel: {},
    byRule: {},
    promptTokens: 0,
    completionTokens: 0,
    latencies: [],
    recent: [],
    lastError: null,
    // v4.0 可观测性扩展
    riskSignals: { technical: 0, soft_rate: 0, hard_rate: 0, ban_suspected: 0, ban_confirmed: 0, auth_expired: 0 },
    refresh: { ok: 0, fail: 0, skipped: 0 },
    strictModelRejections: 0,
  };
}

let state = fresh();
let sink = null;

/** 注册脱敏体验洞察接收器（仅传计数/耗时/状态/错误分类所需字段，不含 account/requestId/正文） */
export function setSink(fn) {
  sink = typeof fn === 'function' ? fn : null;
}

function bump(map, key, ok, ms = 0, tokens = 0) {
  if (!key) key = 'unknown';
  const cur = (map[key] ||= { total: 0, ok: 0, err: 0, msSum: 0, tokens: 0 });
  cur.total++;
  if (ok) cur.ok++;
  else cur.err++;
  cur.msSum += ms;
  cur.tokens += tokens;
}

/** 直接记录一条请求摘要（也供单测调用） */
export function record(entry = {}) {
  const ok = entry.ok !== false && !entry.error && !(Number(entry.status) >= 400);
  const ms = Math.max(0, Number(entry.ms) || 0);
  const channel = String(entry.channel || 'unknown');
  const model = String(entry.model || '');
  const rule = String(entry.rule || 'explicit');
  const kind = String(entry.kind || 'chat');

  state.total++;
  if (ok) state.ok++;
  else {
    state.err++;
    state.lastError = {
      ts: Date.now(),
      kind,
      channel,
      model,
      status: Number(entry.status) || 0,
      message: String(entry.error || '').slice(0, 180),
    };
  }
  const tokenSum = Math.max(0, Number(entry.promptTokens) || 0) + Math.max(0, Number(entry.completionTokens) || 0);
  bump(state.byKind, kind, ok, ms, tokenSum);
  bump(state.byChannel, channel, ok, ms, tokenSum);
  if (model) bump(state.byModel, model, ok, ms, tokenSum);
  bump(state.byRule, rule, ok, ms, tokenSum);

  state.promptTokens += Math.max(0, Number(entry.promptTokens) || 0);
  state.completionTokens += Math.max(0, Number(entry.completionTokens) || 0);

  state.latencies.push(ms);
  if (state.latencies.length > MAX_LATENCIES) state.latencies.shift();

  state.recent.unshift({
    ts: Date.now(),
    kind,
    channel,
    model,
    rule,
    engine: String(entry.engine || ''),
    requestId: entry.requestId ? String(entry.requestId) : '',
    account: entry.account ? String(entry.account) : '',
    stream: !!entry.stream,
    status: Number(entry.status) || 0,
    ok,
    ms,
    tokens: (Number(entry.promptTokens) || 0) + (Number(entry.completionTokens) || 0),
    error: ok ? '' : String(entry.error || '').slice(0, 120),
  });
  if (state.recent.length > MAX_RECENT) state.recent.pop();
  try {
    if (sink) sink({ kind, channel, model, rule, status: Number(entry.status) || 0, ok, ms, error: ok ? '' : String(entry.error || '') });
  } catch {}
  return ok;
}

/**
 * 在 HTTP 路由入口调用：登记一次请求的度量，res 结束时自动入账。
 * 处理器可随时通过 res._metric 补充 model / channel / rule / tokens / error 等字段。
 */
export function trace(req, res, kind = 'chat') {
  const t0 = Date.now();
  if (!res._metric) res._metric = {};
  if (!res._metric.kind) res._metric.kind = kind;
  res.once('finish', () => {
    try {
      const m = res._metric || {};
      const hdr = (name) => {
        try {
          const all = typeof res.getHeaders === 'function' ? res.getHeaders() : null;
          return (all && all[name]) || res.getHeader(name) || '';
        } catch { return ''; }
      };
      const entry = {
        kind: m.kind || kind,
        channel: m.channel || hdr('x-dsv4-routed-channel') || 'deepseek',
        model: m.model || hdr('x-dsv4-routed-model') || '',
        rule: m.rule || hdr('x-dsv4-route-rule') || 'explicit',
        engine: m.engine || hdr('x-dsv4-route-engine') || '',
        requestId: m.requestId || (req && req._requestId) || '',
        account: m.account || '',
        stream: m.stream !== undefined ? m.stream : false,
        promptTokens: m.promptTokens || 0,
        completionTokens: m.completionTokens || 0,
        status: res.statusCode || 0,
        error: m.error || '',
        ok: res._metric.ok !== undefined ? !!res._metric.ok : true,
        ms: Date.now() - t0,
      };
      record(entry);
      // v4.3：同一条请求写入链路追踪（stages 由处理层通过 res._traceStages 提供）
      try {
        if (entry.requestId) {
          recordTrace({
            id: entry.requestId,
            method: (req && req.method) || 'POST',
            path: (req && req.url) || '',
            kind: entry.kind,
            channel: entry.channel,
            model: entry.model,
            rule: entry.rule,
            engine: entry.engine,
            account: entry.account,
            transport: m.transport || '',
            status: entry.status,
            ok: entry.ok,
            ms: entry.ms,
            stream: entry.stream,
            tokens: entry.promptTokens + entry.completionTokens,
            error: entry.error,
            stages: (() => {
              const explicit = Array.isArray(res._traceStages) ? res._traceStages.slice() : [];
              if (explicit.length) return explicit;
              const out = [
                { name: 'route', detail: `${entry.engine || 'rules'} · ${entry.rule || 'explicit'} → ${entry.channel}/${entry.model || '?'}`, channel: entry.channel, model: entry.model, rule: entry.rule },
                { name: 'account', detail: entry.account ? String(entry.account) : '未记录账号', account: entry.account || '' },
              ];
              if (entry.transport) out.push({ name: 'transport', detail: String(entry.transport) });
              if (!entry.ok) out.push({ name: 'result', detail: `HTTP ${entry.status || 0}${entry.error ? ' · ' + String(entry.error).slice(0, 120) : ''}` });
              return out;
            })(),
          });
        }
      } catch {}
    } catch {}
  });
  return { startedAt: t0 };
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

/** 指标快照：面板「总览」用；同时附带进程资源占用 */
export function snapshot(now = Date.now()) {
  const lat = state.latencies.slice().sort((a, b) => a - b);
  const sum = lat.reduce((a, b) => a + b, 0);
  const mem = process.memoryUsage();
  const cpu = process.cpuUsage();
  const rate = state.total ? Math.round((state.ok / state.total) * 1000) / 10 : 0;
  return {
    startedAt: state.startedAt,
    uptimeSec: Math.round(process.uptime()),
    now,
    total: state.total,
    ok: state.ok,
    err: state.err,
    successRate: rate,
    byKind: { ...state.byKind },
    byChannel: { ...state.byChannel },
    byModel: { ...state.byModel },
    byRule: { ...state.byRule },
    tokens: {
      prompt: state.promptTokens,
      completion: state.completionTokens,
      total: state.promptTokens + state.completionTokens,
    },
    latency: {
      count: lat.length,
      avg: lat.length ? Math.round(sum / lat.length) : 0,
      p50: percentile(lat, 50),
      p95: percentile(lat, 95),
      max: lat.length ? lat[lat.length - 1] : 0,
    },
    recent: state.recent.slice(),
    lastError: state.lastError,
    riskSignals: { ...state.riskSignals },
    refresh: { ...state.refresh },
    strictModelRejections: state.strictModelRejections,
    process: {
      pid: process.pid,
      node: process.version,
      platform: process.platform + '/' + process.arch,
      rss: mem.rss,
      heapUsed: mem.heapUsed,
      heapTotal: mem.heapTotal,
      external: mem.external || 0,
      cpuUserMs: Math.round(cpu.user / 1000),
      cpuSystemMs: Math.round(cpu.system / 1000),
      loadavg: (typeof process.loadavg === 'function' ? process.loadavg() : []).map((x) => Math.round(x * 100) / 100),
    },
  };
}

/** v4.0：记录一次风控信号分类结果（六类） */
export function noteRisk(signal) {
  const k = String(signal || '');
  if (!k) return;
  state.riskSignals[k] = (state.riskSignals[k] || 0) + 1;
}

/** v4.0：记录一次 token 续期结果 */
export function noteRefresh(outcome) {
  const k = outcome === 'ok' ? 'ok' : outcome === 'skipped' ? 'skipped' : 'fail';
  state.refresh[k] = (state.refresh[k] || 0) + 1;
}

/** v4.0：严格模型模式下拒绝一次降级请求 */
export function noteStrictRejection() {
  state.strictModelRejections++;
}

/** 清空指标（测试 / 面板重置用） */
export function reset() {
  state = fresh();
}

/** 最近请求流水（可选过滤：渠道/模型/仅错误/条数） */
export function recent({ channel = '', model = '', errorsOnly = false, limit = 40 } = {}) {
  let list = state.recent;
  if (channel) list = list.filter((r) => r.channel === channel);
  if (model) list = list.filter((r) => r.model === model);
  if (errorsOnly) list = list.filter((r) => !r.ok);
  return list.slice(0, Math.max(1, Math.min(MAX_RECENT, Number(limit) || 40)));
}
