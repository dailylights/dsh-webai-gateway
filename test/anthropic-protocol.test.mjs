// Anthropic Messages 协议层契约测试（独立实现，不含第三方源码）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { anthropicToMessages, buildMessage, anthropicStream, ANTHROPIC_VERSION } from '../server/anthropic-protocol.mjs';

test('Anthropic: system + messages 转内部消息', () => {
  const out = anthropicToMessages({
    system: '你是助手',
    messages: [
      { role: 'user', content: [{ type: 'text', text: '你好' }] },
      { role: 'assistant', content: '回应' },
    ],
  });
  assert.deepEqual(out, [
    { role: 'system', content: '你是助手' },
    { role: 'user', content: '你好' },
    { role: 'assistant', content: '回应' },
  ]);
});

test('Anthropic: system 多段拼接，空 system 丢弃', () => {
  const out = anthropicToMessages({
    system: [{ type: 'text', text: 'S1' }, { type: 'text', text: 'S2' }],
    messages: [{ role: 'user', content: 'hi' }],
  });
  assert.equal(out[0].content, 'S1\nS2');
  const empty = anthropicToMessages({ system: '   ', messages: [] });
  assert.deepEqual(empty, []);
});

test('Anthropic: image / thinking / tool_result / 未知 block 归一', () => {
  const out = anthropicToMessages({
    messages: [
      { role: 'user', content: [{ type: 'image', source: {} }, { type: 'text', text: '看图' }] },
      { role: 'assistant', content: [{ type: 'thinking', thinking: '想' }, { type: 'text', text: '答' }] },
      { role: 'user', content: [{ type: 'tool_result', content: [{ type: 'text', text: 'result' }] }] },
      { role: 'user', content: [{ type: 'tool_result', content: 'plain' }] },
      { role: 'weird', content: [null, 3, { type: 'unknown' }, { type: 'text', text: '' }] },
    ],
  });
  assert.deepEqual(out.map((m) => m.content), ['[image]\n看图', '想\n答', 'result', 'plain', '']);
  assert.equal(out[4].role, 'user');
});

test('Anthropic: buildMessage 含 thinking + text block 与 usage', () => {
  const m = buildMessage({ id: 'msg_x', model: 'deepseek-v4-pro', text: '答案', reasoning: '推理', usage: { prompt_tokens: 10, completion_tokens: 5 } });
  assert.equal(m.type, 'message');
  assert.equal(m.id, 'msg_x');
  assert.deepEqual(m.content.map((c) => c.type), ['thinking', 'text']);
  assert.deepEqual(m.usage, { input_tokens: 10, output_tokens: 5 });
  assert.equal(m.stop_reason, 'end_turn');
});

test('Anthropic: buildMessage 无 reasoning 时不带 thinking，缺省 usage 为 0', () => {
  const m = buildMessage({ id: 'm', model: 'x', text: 't' });
  assert.deepEqual(m.content, [{ type: 'text', text: 't' }]);
  assert.deepEqual(m.usage, { input_tokens: 0, output_tokens: 0 });
});

test('Anthropic: 流式事件序列完整且 usage 兜底估算', async () => {
  const iterator = (async function* () {
    yield { content: '你' };
    yield { reasoning: '嗯' };
    yield { content: '好', usage: { prompt_tokens: 7, completion_tokens: 3 } };
  })();
  const chunks = [];
  for await (const e of anthropicStream({ id: 'msg_s', model: 'deepseek-v4-flash', iterator })) chunks.push(e);
  const events = chunks.map((c) => c.split('\n')[0].replace('event: ', ''));
  assert.deepEqual(events, [
    'message_start',
    'content_block_start',
    'content_block_delta',
    'content_block_delta',
    'content_block_delta',
    'content_block_stop',
    'message_delta',
    'message_stop',
  ]);
  const joined = chunks.join('');
  assert.match(joined, /"type":"message_start"/);
  assert.match(joined, /你/);
  assert.match(joined, /嗯/);
  assert.match(joined, /"output_tokens":3/);
});

test('Anthropic: 无 usage 时按字数估算（至少 1）', async () => {
  const gen = anthropicStream({ id: 'msg_e', model: 'm', iterator: (async function* () { yield { content: '123456789' }; })() });
  let delta = '';
  for await (const e of gen) if (e.includes('message_delta')) delta = e;
  assert.match(delta, /"output_tokens":3/);
  const gen2 = anthropicStream({ id: 'msg_e2', model: 'm', iterator: (async function* () {})() });
  let delta2 = '';
  for await (const e of gen2) if (e.includes('message_delta')) delta2 = e;
  assert.match(delta2, /"output_tokens":1/);
});

test('Anthropic: 版本常量', () => {
  assert.equal(ANTHROPIC_VERSION, '2023-06-01');
});
