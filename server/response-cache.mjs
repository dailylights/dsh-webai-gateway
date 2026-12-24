/**
 * 响应缓存（只缓存「非流式、无工具、无图片」的对话结果）
 * ---------------------------------------------------------------------------
 * 定位：本机网关前面的轻量缓存，减少对网页版的重复请求（相同问题反复问、
 * 客户端重试、自动化脚本回放）。默认关闭；打开后：
 *   - 只对 stream=false 的 /v1/chat/completions 生效；
 *   - 带 tools / 图片 / 生图参数 / 温度等采样参数的请求不缓存（结果不确定）；
 *   - key = sha256(model + messages + 影响输出的参数)，TTL 与容量都可配；
 *   - 命中时回 X-DSW-Cache: HIT，未命中 MISS，关闭时 BYPASS。
 *
 * 注意：缓存的是「本网关的输出」，不是上游网页版的会话；不改变对话历史。
 */
import crypto from 'node:crypto';

const DEFAULTS = { enabled: false, ttlSec: 300, maxEntries: 200 };
const store = new Map(); // key -> { at, body }
const stats = { hits: 0, misses: 0, stores: 0, evictions: 0, bypass: 0, lastHitAt: 0 };

function cfgOf(cfg = {}) {
  const c = cfg.responseCache && typeof cfg.responseCache === 'object' ? cfg.responseCache : {};
  return {
    enabled: c.enabled === true,
    ttlSec: Math.max(1, Number(c.ttlSec) || DEFAULTS.ttlSec),
    maxEntries: Math.max(1, Math.min(5000, Number(c.maxEntries) || DEFAULTS.maxEntries)),
  };
}

function hasImage(messages) {
  if (!Array.isArray(messages)) return false;
  for (const m of messages) {
    if (!m || !Array.isArray(m.content)) continue;
    for (const part of m.content) {
      if (!part || typeof part !== 'object') continue;
      if (part.type === 'image_url' || part.type === 'input_image' || part.inlineData) return true;
    }
  }
  return false;
}

/** 该请求是否可缓存（只看形状，不看模型是否存在） */
export function isCacheable(cfg = {}, body = {}) {
  const c = cfgOf(cfg);
  if (!c.enabled) return false;
  if (body.stream === true) return false;
  if (Array.isArray(body.tools) && body.tools.length) return false;
  if (body.tool_choice) return false;
  if (body.image || body.images) return false;
  if (hasImage(body.messages)) return false;
  // 非确定性参数：只要显式给了非默认采样参数就不缓存，避免给出「看似命中、实则不同」的结果
  if (body.temperature !== undefined && Number(body.temperature) > 0) return false;
  if (body.top_p !== undefined && Number(body.top_p) < 1) return false;
  if (body.seed !== undefined) return false;
  return Array.isArray(body.messages) && body.messages.length > 0;
}

/** 稳定序列化：对象键排序，避免同义请求产生不同 key */
function stable(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stable(value[k])).join(',') + '}';
}

export function cacheKey(body = {}) {
  const material = {
    model: String(body.model || ''),
    messages: body.messages || [],
    max_tokens: body.max_tokens ?? null,
    stop: body.stop ?? null,
    search_enabled: body.search_enabled === true,
    response_format: body.response_format ?? null,
  };
  return crypto.createHash('sha256').update(stable(material)).digest('hex');
}

/** 查缓存；命中返回响应体（调用方负责 clone），未命中返回 null */
export function lookup(cfg = {}, body = {}, { now = Date.now() } = {}) {
  const c = cfgOf(cfg);
  if (!c.enabled) { stats.bypass += 1; return null; }
  const key = cacheKey(body);
  const hit = store.get(key);
  if (!hit) { stats.misses += 1; return null; }
  if (now - hit.at > c.ttlSec * 1000) {
    store.delete(key);
    stats.misses += 1;
    return null;
  }
  // LRU：命中后移到末尾
  store.delete(key);
  store.set(key, hit);
  stats.hits += 1;
  stats.lastHitAt = now;
  return JSON.parse(JSON.stringify(hit.body));
}

/** 写缓存；返回是否真的写入 */
export function storeResponse(cfg = {}, body = {}, responseBody = null, { now = Date.now() } = {}) {
  const c = cfgOf(cfg);
  if (!c.enabled || !responseBody) return false;
  if (!isCacheable(cfg, body)) return false;
  const key = cacheKey(body);
  store.set(key, { at: now, body: JSON.parse(JSON.stringify(responseBody)) });
  stats.stores += 1;
  while (store.size > c.maxEntries) {
    const oldest = store.keys().next().value;
    store.delete(oldest);
    stats.evictions += 1;
  }
  return true;
}

export function cacheStats() {
  return { ...stats, size: store.size };
}

export function resetCache() {
  store.clear();
  for (const k of Object.keys(stats)) stats[k] = 0;
}

export { DEFAULTS as CACHE_DEFAULTS };
