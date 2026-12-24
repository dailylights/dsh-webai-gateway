// v4.7 测试：响应缓存（开关 / 命中 / TTL / 淘汰 / 不缓存条件）
import test from 'node:test';
import assert from 'node:assert/strict';

const cache = await import('../server/response-cache.mjs');

const ON = { responseCache: { enabled: true, ttlSec: 60, maxEntries: 2 } };
const body = { model: 'deepseek-v4-flash', messages: [{ role: 'user', content: '你好' }] };

test('默认关闭：不可缓存，查询永远 miss', () => {
  cache.resetCache();
  assert.equal(cache.isCacheable({}, body), false);
  assert.equal(cache.isCacheable({ responseCache: { enabled: false } }, body), false);
  assert.equal(cache.lookup({}, body), null);
});

test('开启后：简单非流式请求可缓存，写入后能命中且内容一致', () => {
  cache.resetCache();
  assert.equal(cache.isCacheable(ON, body), true);
  assert.equal(cache.lookup(ON, body), null);
  const payload = { id: 'x', choices: [{ message: { content: 'hi' } }] };
  assert.equal(cache.storeResponse(ON, body, payload), true);
  const hit = cache.lookup(ON, body);
  assert.deepEqual(hit, payload);
  // 返回的是副本：调用方改它不应污染缓存
  hit.choices[0].message.content = 'changed';
  assert.equal(cache.lookup(ON, body).choices[0].message.content, 'hi');
  assert.equal(cache.cacheStats().hits, 2);
});

test('流式 / 工具 / 图片 / 非确定性采样参数不缓存', () => {
  cache.resetCache();
  assert.equal(cache.isCacheable(ON, { ...body, stream: true }), false);
  assert.equal(cache.isCacheable(ON, { ...body, tools: [{ type: 'function' }] }), false);
  assert.equal(cache.isCacheable(ON, { ...body, image: 'data:...' }), false);
  assert.equal(cache.isCacheable(ON, { ...body, temperature: 0.7 }), false);
  assert.equal(cache.isCacheable(ON, { ...body, seed: 1 }), false);
  const withImage = { ...body, messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:' } }] }] };
  assert.equal(cache.isCacheable(ON, withImage), false);
  // temperature=0 视为确定性的，允许缓存
  assert.equal(cache.isCacheable(ON, { ...body, temperature: 0 }), true);
});

test('TTL 过期后 miss，并清掉旧条目', () => {
  cache.resetCache();
  cache.storeResponse(ON, body, { choices: [] }, { now: 1000 });
  assert.deepEqual(cache.lookup(ON, body, { now: 1000 + 59000 }), { choices: [] });
  assert.equal(cache.lookup(ON, body, { now: 1000 + 61000 }), null);
  assert.equal(cache.cacheStats().size, 0);
});

test('超过 maxEntries 时淘汰最旧的（LRU：命中会刷新位置）', () => {
  cache.resetCache();
  const a = { model: 'm', messages: [{ role: 'user', content: 'a' }] };
  const b = { model: 'm', messages: [{ role: 'user', content: 'b' }] };
  const c = { model: 'm', messages: [{ role: 'user', content: 'c' }] };
  cache.storeResponse(ON, a, { v: 'a' });
  cache.storeResponse(ON, b, { v: 'b' });
  cache.lookup(ON, a); // a 变新
  cache.storeResponse(ON, c, { v: 'c' }); // 淘汰 b
  assert.deepEqual(cache.lookup(ON, a), { v: 'a' });
  assert.equal(cache.lookup(ON, b), null);
  assert.deepEqual(cache.lookup(ON, c), { v: 'c' });
  assert.ok(cache.cacheStats().evictions >= 1);
});

test('cacheKey 对键顺序不敏感，对内容敏感', () => {
  const k1 = cache.cacheKey({ model: 'm', messages: [{ role: 'user', content: 'x' }] });
  const k2 = cache.cacheKey({ messages: [{ content: 'x', role: 'user' }], model: 'm' });
  const k3 = cache.cacheKey({ model: 'm', messages: [{ role: 'user', content: 'y' }] });
  assert.equal(k1, k2);
  assert.notEqual(k1, k3);
});
