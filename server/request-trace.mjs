/**
 * 请求链路追踪（v4.3）
 * ===========================================================================
 * 每个 /v1 请求分配 X-DSW-Request-Id，并把决策链记录到环形缓冲：
 *   内容路由 → 账号选择 → 传输层 → 防封信号 → 最终响应
 * 面板可按请求 ID 搜索并展开，排查「为什么这个请求走了某个渠道」。
 *
 * 隐私：只存渠道/模型/账号标签/规则/状态码/耗时/错误摘要，不存提示词、token、cookie。
 * 落盘 <STATE_DIR>/traces.json（0600，最多 200 条，写入节流）。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { STATE_DIR } from './config.mjs';

const MAX_TRACES = 200;
const FILE = path.join(STATE_DIR, 'traces.json');
let cache = null;
let dirty = false;
let lastFlush = 0;

function readAll() {
  if (cache) return cache;
  try {
    const doc = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    cache = Array.isArray(doc) ? doc : Array.isArray(doc?.traces) ? doc.traces : [];
  } catch {
    cache = [];
  }
  return cache;
}

function flush(force = false) {
  const now = Date.now();
  if (!force && now - lastFlush < 1500) return;
  lastFlush = now;
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(readAll(), null, 0), { mode: 0o600 });
    fs.renameSync(tmp, FILE);
    dirty = false;
  } catch {}
}

/** 生成请求 ID（req_ + 12 位十六进制） */
export function newRequestId() {
  return 'req_' + crypto.randomBytes(6).toString('hex');
}

/**
 * 记录一条追踪。同 ID 再次记录时合并（stages 追加、字段覆盖），
 * 这样请求处理中可多次补写阶段信息，finish 时落最终状态。
 */
export function recordTrace(entry = {}) {
  const id = String(entry.id || entry.requestId || '').trim();
  if (!id) return null;
  const list = readAll();
  const now = Date.now();
  const idx = list.findIndex((x) => x.id === id);
  const prev = idx >= 0 ? list[idx] : null;
  const stages = [...(prev?.stages || [])];
  if (Array.isArray(entry.stages)) {
    for (const s of entry.stages) {
      if (!s || typeof s !== 'object') continue;
      stages.push({ ts: now, ...sanitizeStage(s) });
    }
  }
  const merged = {
    ...(prev || { id, ts: now }),
    ...pick(entry, ['ts', 'method', 'path', 'kind', 'channel', 'model', 'rule', 'engine', 'account', 'transport', 'status', 'ok', 'ms', 'error', 'stream', 'tokens']),
    ts: prev?.ts || entry.ts || now,
    stages: stages.slice(-24),
    updatedAt: now,
  };
  if (idx >= 0) list.splice(idx, 1);
  list.unshift(merged);
  if (list.length > MAX_TRACES) list.length = MAX_TRACES;
  dirty = true;
  flush(false);
  return merged;
}

function sanitizeStage(s) {
  const out = { name: String(s.name || s.stage || 'stage').slice(0, 40), detail: String(s.detail || '').slice(0, 160) };
  for (const k of ['channel', 'model', 'account', 'rule', 'transport', 'signal', 'decision']) {
    if (s[k] != null) out[k] = String(s[k]).slice(0, 80);
  }
  return out;
}

function pick(obj, keys) {
  const out = {};
  for (const k of keys) if (obj[k] !== undefined) out[k] = obj[k];
  return out;
}

/** 按 ID 取单条 */
export function getTrace(id) {
  const key = String(id || '').trim();
  if (!key) return null;
  return readAll().find((x) => x.id === key) || null;
}

/**
 * 列出追踪（最新在前）。
 * @param {object} opts { limit, q, channel, ok }
 */
export function listTraces({ limit = 30, q = '', channel = '', ok = null } = {}) {
  const needle = String(q || '').trim().toLowerCase();
  let list = readAll();
  if (channel) list = list.filter((x) => x.channel === channel);
  if (ok === true || ok === false) list = list.filter((x) => !!x.ok === ok);
  if (needle) {
    list = list.filter((x) => {
      if (String(x.id).toLowerCase().includes(needle)) return true;
      if (String(x.model || '').toLowerCase().includes(needle)) return true;
      if (String(x.account || '').toLowerCase().includes(needle)) return true;
      if (String(x.error || '').toLowerCase().includes(needle)) return true;
      return (x.stages || []).some((s) => JSON.stringify(s).toLowerCase().includes(needle));
    });
  }
  const out = list.slice(0, Math.max(1, Math.min(200, Number(limit) || 30)));
  return { total: list.length, traces: out };
}

export function clearTraces() {
  cache = [];
  dirty = true;
  flush(true);
  return true;
}

/** 测试用：从磁盘重载并返回条数 */
export function traceCount() {
  cache = null;
  return readAll().length;
}
