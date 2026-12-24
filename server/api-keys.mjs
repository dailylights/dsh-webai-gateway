/**
 * OpenAI 兼容接入密钥（API Key）+ 按 key 限额
 * ---------------------------------------------------------------------------
 * 背景：网关默认只监听 127.0.0.1，但很多人会把它暴露到局域网/容器/远程设备。
 * 此时「谁都能用你的网页版账号」是真实风险。本模块提供最小组件：
 *   - 配置 apiKeys 为空 ⇒ 完全保持旧行为（无鉴权，向后兼容，不破坏本机使用）；
 *   - 配置后 ⇒ /v1/* 必须带 Authorization: Bearer <key> 或 x-api-key: <key>；
 *   - 每个 key 可单独设 dailyQuota（每日请求数）与 rpm（每分钟请求数），超限返回 429 + Retry-After。
 *
 * 只做「本机网关的访问控制」，与上游账号凭据无关；key 本身不写日志。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { STATE_DIR } from './config.mjs';

const USAGE_FILE = path.join(STATE_DIR, 'api-key-usage.json');

function localDay(now = Date.now()) {
  const d = new Date(now);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 规整配置里的 apiKeys：去空、去重、补 id、数值归一化 */
export function normalizeKeys(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (!item) continue;
    const key = String(item.key || '').trim();
    if (key.length < 8 || seen.has(key)) continue;
    seen.add(key);
    const id = String(item.id || crypto.createHash('sha1').update(key).digest('hex').slice(0, 8));
    out.push({
      id,
      key,
      label: String(item.label || '').slice(0, 40) || `key-${id}`,
      dailyQuota: Math.max(0, Number(item.dailyQuota) || 0),
      rpm: Math.max(0, Number(item.rpm) || 0),
      createdAt: Number(item.createdAt) || 0,
    });
  }
  return out;
}

/** 展示用：key 只露头尾，绝不返回完整值 */
export function maskKey(key) {
  const s = String(key || '');
  if (s.length <= 10) return s.slice(0, 2) + '***';
  return s.slice(0, 4) + '…' + s.slice(-4);
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

/** 从请求里取出客户端带来的 key（Bearer 优先，其次 x-api-key） */
export function extractKey(req) {
  const auth = String((req && req.headers && req.headers.authorization) || '');
  const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
  if (m) return m[1].trim();
  const alt = String((req && req.headers && req.headers['x-api-key']) || '').trim();
  if (alt) return alt;
  // 部分客户端只发 api-key 头
  return String((req && req.headers && req.headers['api-key']) || '').trim();
}

let usageDoc = null;
function loadUsage() {
  if (usageDoc) return usageDoc;
  try {
    usageDoc = JSON.parse(fs.readFileSync(USAGE_FILE, 'utf8'));
  } catch {
    usageDoc = { day: localDay(), keys: {} };
  }
  if (!usageDoc || typeof usageDoc !== 'object') usageDoc = { day: localDay(), keys: {} };
  if (!usageDoc.keys || typeof usageDoc.keys !== 'object') usageDoc.keys = {};
  if (usageDoc.day !== localDay()) {
    usageDoc.day = localDay();
    usageDoc.keys = {};
  }
  return usageDoc;
}

function persistUsage() {
  try {
    fs.mkdirSync(path.dirname(USAGE_FILE), { recursive: true, mode: 0o700 });
    fs.writeFileSync(USAGE_FILE, JSON.stringify(usageDoc, null, 2), { mode: 0o600 });
  } catch {}
}

const rpmWindows = new Map(); // keyId -> number[]（仅内存，重启清零）

function rpmCount(id, now, windowMs = 60000) {
  const arr = (rpmWindows.get(id) || []).filter((t) => now - t < windowMs);
  rpmWindows.set(id, arr);
  return arr.length;
}

function rpmPush(id, now) {
  const arr = rpmWindows.get(id) || [];
  arr.push(now);
  rpmWindows.set(id, arr);
}

/**
 * 鉴权 + 限额检查。
 * 返回 { required, ok, key?, status?, code?, message?, retryAfterSec? }
 * 说明：required=false 表示没配置任何 key，调用方应直接放行（旧行为）。
 */
export function authorize(req, cfg = {}, { now = Date.now() } = {}) {
  const keys = normalizeKeys(cfg.apiKeys);
  if (!keys.length) return { required: false, ok: true, key: null };
  const presented = extractKey(req);
  if (!presented) {
    return {
      required: true, ok: false, status: 401, code: 'API_KEY_REQUIRED',
      message: '此网关已启用 API Key 鉴权：请在请求头带 Authorization: Bearer <key> 或 x-api-key: <key>',
    };
  }
  const hit = keys.find((k) => safeEqual(k.key, presented));
  if (!hit) {
    return {
      required: true, ok: false, status: 401, code: 'API_KEY_INVALID',
      message: 'API Key 无效：请到面板「接入密钥」核对，或让管理员重新生成',
    };
  }
  const doc = loadUsage();
  if (doc.day !== localDay(now)) {
    doc.day = localDay(now);
    doc.keys = {};
  }
  const entry = (doc.keys[hit.id] ||= { used: 0, label: hit.label });
  entry.label = hit.label;
  if (hit.dailyQuota > 0 && entry.used >= hit.dailyQuota) {
    return {
      required: true, ok: false, status: 429, code: 'API_KEY_QUOTA',
      message: `该 API Key 今日额度已用完（${entry.used}/${hit.dailyQuota}）`,
      retryAfterSec: secondsUntilTomorrow(now),
    };
  }
  if (hit.rpm > 0 && rpmCount(hit.id, now) >= hit.rpm) {
    return {
      required: true, ok: false, status: 429, code: 'API_KEY_RPM',
      message: `该 API Key 触发每分钟上限（${hit.rpm} 次/分）`,
      retryAfterSec: 60 - Math.floor((now % 60000) / 1000),
    };
  }
  // 通过：计数一次
  entry.used += 1;
  rpmPush(hit.id, now);
  persistUsage();
  return {
    required: true, ok: true, key: hit,
    remaining: hit.dailyQuota > 0 ? Math.max(0, hit.dailyQuota - entry.used) : null,
  };
}

function secondsUntilTomorrow(now) {
  const d = new Date(now);
  const next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0).getTime();
  return Math.max(1, Math.ceil((next - now) / 1000));
}

/** 面板展示：key 掩码 + 今日用量 + 限额 */
export function keySnapshot(cfg = {}) {
  const keys = normalizeKeys(cfg.apiKeys);
  const doc = loadUsage();
  return {
    required: keys.length > 0,
    day: doc.day,
    keys: keys.map((k) => ({
      id: k.id,
      label: k.label,
      masked: maskKey(k.key),
      dailyQuota: k.dailyQuota,
      rpm: k.rpm,
      usedToday: (doc.keys[k.id] && doc.keys[k.id].used) || 0,
      createdAt: k.createdAt || 0,
    })),
  };
}

/** 生成一个新的随机 key（面板按钮用） */
export function generateKey() {
  return 'sk-dsw-' + crypto.randomBytes(18).toString('base64url');
}

/** 单测/工厂重置用：清空内存与磁盘计数 */
export function resetKeyUsage() {
  usageDoc = { day: localDay(), keys: {} };
  rpmWindows.clear();
  persistUsage();
}
