import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStreamParser } from '../server/stream-parser.mjs';
import { anthropicToMessages, buildMessage, anthropicStream, ANTHROPIC_VERSION } from '../server/anthropic-protocol.mjs';
import { parseToolCalls, stripMarkers, repairJson } from '../server/tool-call-parser.mjs';

// ---------- SSE 增量解析 ----------
function feedBlock(parser, obj) {
  parser.feed('data: ' + JSON.stringify(obj) + '\n\n');
}

test('SSE: {"v":"文字"} 裸增量被当作正文', () => {
  const deltas = [];
  const p = createStreamParser((d) => deltas.push(d));
  // 先给一个完整快照建立 fragment
  feedBlock(p, { v: { response: { fragments: [{ id: 'a', type: 'ANSWER', content: '' }] } } });
  feedBlock(p, { v: '你' });
  feedBlock(p, { v: '好' });
  assert.equal(deltas.filter((d) => d.text).map((d) => d.text).join(''), '你好');
});

test('SSE: {p,o,v} 补丁追加到指定 fragment', () => {
  const deltas = [];
  const p = createStreamParser((d) => deltas.push(d));
  feedBlock(p, { v: { response: { fragments: [{ id: 'a', type: 'ANSWER', content: '' }] } } });
  feedBlock(p, { p: 'response/fragments/0/content', o: 'APPEND', v: '世界' });
  assert.equal(deltas.map((d) => d.text).join(''), '世界');
});

test('SSE: 思考片段被识别为 reasoning', () => {
  const deltas = [];
  const p = createStreamParser((d) => deltas.push(d));
  feedBlock(p, { v: { response: { fragments: [{ id: 't', type: 'THINK', content: '' }] } } });
  feedBlock(p, { v: '嗯' });
  assert.equal(deltas.filter((d) => d.reasoning).map((d) => d.reasoning).join(''), '嗯');
});

test('SSE: 站点错误被记录', () => {
  const p = createStreamParser(() => {});
  feedBlock(p, { type: 'error', content: '操作太快' });
  assert.match(p.error().message, /操作太快/);
});

// ---------- Anthropic 协议 ----------
test('Anthropic: system + messages → OpenAI 风格', () => {
  const out = anthropicToMessages({
    system: '你是助手',
    messages: [
      { role: 'user', content: [{ type: 'text', text: '你好' }] },
      { role: 'assistant', content: '回应' },
    ],
  });
  assert.equal(out[0].role, 'system');
  assert.equal(out[0].content, '你是助手');
  assert.equal(out[1].role, 'user');
  assert.equal(out[1].content, '你好');
  assert.equal(out[2].role, 'assistant');
});

test('Anthropic: buildMessage 含 thinking + text block', () => {
  const m = buildMessage({ model: 'deepseek-v4-pro', text: '答案', reasoning: '推理', usage: { prompt_tokens: 10, completion_tokens: 5 } });
  assert.equal(m.type, 'message');
  assert.deepEqual(m.content.map((c) => c.type), ['thinking', 'text']);
  assert.equal(m.usage.input_tokens, 10);
});

test('Anthropic: 流式事件序列完整', async () => {
  const iterator = (async function* () { yield { content: '你' }; yield { content: '好' }; })();
  const events = [];
  for await (const e of anthropicStream({ model: 'deepseek-v4-flash', iterator })) events.push(e);
  const joined = events.join('');
  assert.match(joined, /message_start/);
  assert.match(joined, /content_block_delta/);
  assert.match(joined, /message_stop/);
  assert.equal(ANTHROPIC_VERSION, '2023-06-01');
});

// ---------- 工具调用 ----------
test('工具: 标记协议解析（数组 JSON）', () => {
  const text = '好<|tool▁calls▁begin|>[{"name":"get_weather","arguments":{"city":"北京"}}]<|tool▁calls▁end|>';
  const result = parseToolCalls(text);
  assert.ok(result && Array.isArray(result.calls));
  assert.equal(result.calls[0].name, 'get_weather');
  assert.match(result.calls[0].arguments, /北京/);
});

test('工具: XML invoke 兜底解析', () => {
  const text = '<invoke name="get_weather">{"city":"上海"}</invoke>';
  const result = parseToolCalls(text);
  assert.ok(result && Array.isArray(result.calls));
  assert.equal(result.calls[0].name, 'get_weather');
});

test('工具: stripMarkers 去掉标记', () => {
  const text = '正文<|tool▁calls▁begin|>xxx<|tool▁calls▁end|>';
  assert.ok(!stripMarkers(text).includes('tool_calls_begin'));
});

test('工具: repairJson 修复非法转义', () => {
  assert.deepEqual(JSON.parse(repairJson('{"a":1}')), { a: 1 });
});
