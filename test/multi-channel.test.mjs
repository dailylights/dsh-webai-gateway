import test from 'node:test';
import assert from 'node:assert/strict';

import { classify, scoreModel, decideByRules, decideByLLM } from '../server/cross-router.mjs';
import { CHANNELS, allModels, channelOf, findModel, AUTO_MODEL_ID, channelSummaries } from '../server/providers/registry.mjs';
import { parseConnectFrames, connectFrame, extractKimiDelta } from '../server/providers/kimi.mjs';
import { parseQwenChunk, parseQwenSSE } from '../server/providers/qwen.mjs';
import { parseSparkChunk } from '../server/providers/spark.mjs';
import { parseDoubaoChunk } from '../server/providers/doubao.mjs';
import { parseYuanbaoEvent } from '../server/providers/yuanbao.mjs';
import { failureKind, quotaSnapshot, CAP } from '../server/providers/base.mjs';

const user = (t) => [{ role: 'user', content: t }];
const imageMsg = [{ role: 'user', content: [
  { type: 'text', text: '这是什么' },
  { type: 'image_url', image_url: { url: 'https://x/a.png' } },
] }];

// ---------------- 渠道注册表 ----------------
test('注册表：6 渠道 + auto，模型 id 带渠道前缀', () => {
  assert.equal(Object.keys(CHANNELS).length, 6);
  const ids = allModels().map((m) => m.id);
  for (const id of ['auto', 'deepseek-v4-flash', 'doubao/chat', 'qwen/plus', 'kimi/k3', 'spark/vision']) {
    assert.ok(ids.includes(id), '缺少模型 ' + id);
  }
  assert.ok(!ids.includes('yuanbao/t2i'), '元宝已封禁，allModels 不应含元宝模型');
});

test('channelOf 正确推断渠道', () => {
  assert.equal(channelOf('doubao/chat'), 'doubao');
  assert.equal(channelOf('kimi/k3'), 'kimi');
  assert.equal(channelOf('deepseek-v4-flash'), 'deepseek');
  assert.equal(channelOf('auto'), 'auto');
  assert.equal(channelOf(''), 'auto');
});

test('findModel 旧别名兼容', () => {
  assert.equal(findModel('deepseek-chat').channel, 'deepseek');
  assert.equal(findModel('deepseek-reasoner').id, 'deepseek-v4-pro');
  assert.equal(findModel('yuanbao/t2i').caps.includes(CAP.IMAGE_GEN), true);
});

test('channelSummaries 含额度提示与能力', () => {
  const s = channelSummaries({});
  assert.equal(s.length, 6);
  assert.ok(s.every((c) => typeof c.quotaNote === 'string' && c.quotaNote.length > 0));
  assert.ok(s.find((c) => c.id === 'doubao').enabled);
});

// ---------------- 跨渠道路由分类 ----------------
test('classify：生图意图', () => {
  const s = classify(user('帮我画一只小猫'));
  assert.ok(s.imgGen >= 1);
});

test('classify：识图意图（图片消息）', () => {
  const s = classify(imageMsg);
  assert.ok(s.vision >= 2);
  assert.equal(s.hasImage, true);
});

test('classify：时效/联网意图', () => {
  const s = classify(user('今天最新新闻是什么'));
  assert.ok(s.search >= 1);
});

test('classify：复杂推理意图', () => {
  const s = classify(user('请一步步证明这个数学定理并深入分析原理'));
  assert.ok(s.reason >= 1);
  assert.equal(s.complex, true);
});

test('scoreModel：生图信号命中 imageGen 模型', () => {
  const doubao = CHANNELS.doubao;
  const best = scoreModel(doubao, { imgGen: 2, vision: 0, search: 0, reason: 0, long: 0 });
  assert.equal(best.model, 'doubao/seedream');
});

test('decideByRules：生图请求选到支持生图的渠道', () => {
  const d = decideByRules({ messages: user('画一只小狗'), config: {} });
  assert.ok(['doubao', 'yuanbao', 'qwen', 'spark'].includes(d.channel), '渠道=' + d.channel);
  assert.equal(d.engine, 'rules');
  assert.equal(d.rule, 'image-gen');
});

test('decideByRules：识图请求选到 vision 模型', () => {
  const d = decideByRules({ messages: imageMsg, config: {} });
  assert.equal(d.rule, 'vision');
  const m = findModel(d.model);
  assert.ok(m.caps.includes(CAP.VISION), '模型应支持视觉：' + d.model);
});

test('decideByRules：关闭的渠道不参与', () => {
  const cfg = { channelsEnabled: { doubao: false, qwen: false, kimi: false, yuanbao: false, spark: false } };
  const d = decideByRules({ messages: user('画一只狗'), config: cfg });
  assert.equal(d.channel, 'deepseek');
});

test('decideByRules：不可用渠道被避让', () => {
  const d = decideByRules({ messages: user('画一只狗'), config: {}, unusableChannels: new Set(['doubao', 'yuanbao', 'qwen', 'spark']) });
  assert.equal(d.channel, 'deepseek');
});

test('decideByRules：渠道权重生效', () => {
  const d = decideByRules({ messages: user('你好'), config: { channelWeights: { kimi: 10 } } });
  assert.equal(d.channel, 'kimi');
});

test('crossRouter 关闭时回退 deepseek', async () => {
  const { route } = await import('../server/cross-router.mjs');
  const d = await route({ messages: user('画只猫'), config: { crossRouter: false } });
  assert.equal(d.channel, 'deepseek');
  assert.equal(d.engine, 'off');
});

test('LLM 判断解析 JSON 且可选模型', async () => {
  const d = await decideByLLM({
    messages: user('帮我写首诗'),
    config: { routeJudgeModel: 'kimi/k2' },
    judgeFn: async ({ model }) => {
      assert.equal(model, 'kimi/k2');
      return '思考如下：{"channel":"kimi","model":"kimi/k2","reason":"中文创作"}';
    },
  });
  assert.equal(d.channel, 'kimi');
  assert.equal(d.model, 'kimi/k2');
  assert.equal(d.engine, 'llm');
});

test('LLM 判断失败抛出（由上层回退规则）', async () => {
  await assert.rejects(() => decideByLLM({
    messages: user('hi'), config: {}, judgeFn: async () => '非 JSON 输出',
  }));
});

// ---------------- provider 协议解析 ----------------
test('Kimi Connect 帧：封包/解包往返', () => {
  const payload = Buffer.from('{"op":"append"}', 'utf8');
  const frame = connectFrame(payload);
  assert.equal(frame.length, payload.length + 5);
  const frames = parseConnectFrames(frame);
  assert.equal(frames.length, 1);
  assert.equal(frames[0].payload.toString('utf8'), '{"op":"append"}');
});

test('Kimi 增量提取', () => {
  assert.equal(extractKimiDelta({ op: 'append', mask: 'messages[0].content', value: '你好' }).text, '你好');
  assert.equal(extractKimiDelta({ op: 'append', mask: 'x.reasoning_content', value: '思考' }).reasoning, '思考');
  assert.equal(extractKimiDelta({ op: 'set', mask: 'done', end: true }).isDone, true);
});

test('Qwen SSE 解析（含 reasoning 与 usage）', () => {
  const sse = 'data: {"choices":[{"delta":{"content":"你好","reasoning_content":"想一下"},"finish_reason":null}]}\n\n'
    + 'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":2}}\n\n';
  const evs = parseQwenSSE(sse);
  assert.equal(evs[0].text, '你好');
  assert.equal(evs[0].reasoning, '想一下');
  assert.equal(evs[1].done, true);
  assert.equal(evs[1].usage.prompt_tokens, 5);
});

test('Qwen 信封 data 解包', () => {
  const r = parseQwenChunk({ success: true, data: { choices: [{ delta: { content: 'OK' } }] } });
  assert.equal(r.text, 'OK');
});

test('星火宽松解析（OpenAI + 自有信封）', () => {
  assert.equal(parseSparkChunk({ choices: [{ delta: { content: 'A' } }] }).text, 'A');
  assert.equal(parseSparkChunk({ data: { content: [{ text: 'B' }] } }).text, 'B');
});

test('豆包 SSE chunk 解析', () => {
  const r = parseDoubaoChunk({ choices: [{ delta: { content: 'D', reasoning_content: 'R' } }] });
  assert.equal(r.text, 'D');
  assert.equal(r.reasoning, 'R');
});

test('元宝事件解析（文本/思维链/图片）', () => {
  const p = parseYuanbaoEvent({ event: 'stream', data: { delta: { content: '你好', reasoning_content: '想' }, multimedias: [{ mediaType: 'image', url: 'https://x/i.png' }] } });
  assert.equal(p.text, '你好');
  assert.equal(p.reasoning, '想');
  assert.ok(p.images.includes('https://x/i.png'));
});

// ---------------- base 工具 ----------------
test('failureKind 区分失效/限流/技术问题', () => {
  assert.equal(failureKind({ status: 401 }), 'auth');
  assert.equal(failureKind({ status: 429 }), 'ratelimit');
  assert.equal(failureKind({ status: 500 }), 'technical');
  assert.equal(failureKind({ status: 400 }), 'request');
});

test('quotaSnapshot 结构完整', () => {
  const q = quotaSnapshot({ channel: 'kimi', accountId: 'a1', supported: true, note: '测试' });
  assert.equal(q.channel, 'kimi');
  assert.equal(q.supported, true);
  assert.ok(q.updatedAt > 0);
});
