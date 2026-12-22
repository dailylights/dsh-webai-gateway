/**
 * 传输层健康与降级审计（v4.3）
 * ===========================================================================
 * auto 模式会在 browser → native → node 之间逐级降级，但以前只在日志里留一行。
 * 这里把每次降级/失败记录下来（原因分类：browser_missing / browser_crash /
 * native_missing / tls_error / timeout / other），提供：
 *   - 按渠道/档位的健康快照与最近事件；
 *   - 按渠道自定义降级顺序（channelTransportPolicy），不必全局一刀切；
 *   - 决策函数 chooseTransportOrder，便于单测。
 * 环形事件最多 200 条，落盘 <STATE_DIR>/transport-health.json（0600）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { STATE_DIR } from './config.mjs';

const FILE = path.join(STATE_DIR, 'transport-health.json');
const MAX_EVENTS = 200;
let cache = null;
let lastFlush = 0;

function readDoc() {
  if (cache) return cache;
  try {
    const doc = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    cache = doc && typeof doc === 'object' && Array.isArray(doc.events) ? doc : { events: [] };
  } catch {
    cache = { events: [] };
  }
  return cache;
}

function flush(force = false) {
  const now = Date.now();
  if (!force && now - lastFlush < 1200) return;
  lastFlush = now;
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(readDoc(), null, 0), { mode: 0o600 });
    fs.renameSync(tmp, FILE);
  } catch {}
}

/** 把底层错误文本归类成稳定的原因码（便于 UI 聚合） */
export function classifyTransportReason(message = '') {
  const t = String(message || '').toLowerCase();
  if (/not found|未找到|missing|no browser|找不到|未安装|不可用/.test(t)) return 'missing';
  if (/crahs|crash|崩溃|closed|disconnected|websocket|target closed/.test(t)) return 'crash';
  if (/cert|tls|ssl|handshake|alpn/.test(t)) return 'tls';
  if (/timeout|timed out|超时|etimedout/.test(t)) return 'timeout';
  if (/econnrefused|econnreset|network|网络/.test(t)) return 'network';
  return 'other';
}

/**
 * 记录一次传输事件。
 * @param {object} e { channel, from, to, reason, ok, kind, detail, ms }
 */
export function noteTransportEvent(e = {}) {
  const doc = readDoc();
  const ev = {
    ts: Number(e.ts) || Date.now(),
    channel: String(e.channel || 'deepseek').slice(0, 24),
    from: String(e.from || 'browser').slice(0, 16),
    to: String(e.to || e.from || 'node').slice(0, 16),
    kind: e.ok === false ? String(e.kind || 'error') : String(e.kind || 'fallback'),
    reason: String(e.reason || '').slice(0, 24),
    detail: String(e.detail || '').slice(0, 180),
    ok: e.ok !== false,
  };
  doc.events.unshift(ev);
  if (doc.events.length > MAX_EVENTS) doc.events.length = MAX_EVENTS;
  cache = doc;
  flush(false);
  return ev;
}

/**
 * 按渠道解析允许的传输降级顺序。
 * config.channelTransportPolicy 形如：
 *   { doubao: { order: ['browser', 'native', 'node'], strict: false }, kimi: { order: ['native', 'node'] } }
 * 未配置的渠道使用全局 fallbackOrder（默认 browser → native → node）。
 */
export function transportOrderFor(config = {}, channel = 'deepseek') {
  const valid = ['device', 'browser', 'native', 'node'];
  const policy = config && config.channelTransportPolicy && typeof config.channelTransportPolicy === 'object'
    ? config.channelTransportPolicy[channel]
    : null;
  const raw = Array.isArray(policy?.order) && policy.order.length
    ? policy.order
    : Array.isArray(config?.transportFallbackOrder) && config.transportFallbackOrder.length
      ? config.transportFallbackOrder
      : ['browser', 'native', 'node'];
  const order = raw.map((x) => String(x)).filter((x, i, a) => valid.includes(x) && a.indexOf(x) === i);
  return order.length ? order : ['browser', 'native', 'node'];
}

/**
 * 根据可用性从顺序里挑第一个可用档位；返回 { picked, skipped }。
 * available: { browser: boolean, native: boolean, node: true, device: boolean }
 */
export function chooseTransport({ config = {}, channel = 'deepseek', available = {} } = {}) {
  const order = transportOrderFor(config, channel);
  const skipped = [];
  for (const mode of order) {
    if (mode === 'node' || available[mode]) return { picked: mode, skipped, order };
    skipped.push(mode);
  }
  return { picked: 'node', skipped, order };
}

/** 健康快照：每档位成功/降级/失败计数 + 每渠道降级次数 + 最近事件 */
export function healthSnapshot({ channel = '', limit = 20 } = {}) {
  const doc = readDoc();
  let events = doc.events;
  if (channel) events = events.filter((e) => e.channel === channel);
  const byMode = {};
  const byChannel = {};
  const byReason = {};
  for (const e of events) {
    const key = e.to || e.from || 'node';
    const m = (byMode[key] ||= { ok: 0, fail: 0, fallback: 0 });
    if (e.ok) m.ok += 1;
    else m.fail += 1;
    if (e.kind === 'fallback') m.fallback += 1;
    const c = (byChannel[e.channel || 'deepseek'] ||= { events: 0, fallback: 0, error: 0, lastAt: 0 });
    c.events += 1;
    if (e.kind === 'fallback') c.fallback += 1;
    if (!e.ok) c.error += 1;
    c.lastAt = Math.max(c.lastAt, e.ts || 0);
    if (e.reason) byReason[e.reason] = (byReason[e.reason] || 0) + 1;
  }
  return {
    total: events.length,
    byMode,
    byChannel,
    byReason,
    degraded: Object.values(byReason).reduce((a, b) => a + b, 0) > 0 && !events.every((e) => e.kind === 'ok'),
    recent: events.slice(0, Math.max(1, Math.min(100, Number(limit) || 20))),
  };
}

export function clearTransportHealth() {
  cache = { events: [] };
  flush(true);
  return true;
}
