// v4.7 测试：Gemini generateContent 兼容层（请求翻译 / 响应翻译 / 流式 / 错误）
import test from 'node:test';
import assert from 'node:assert/strict';

const gem = await import('../server/gemini-bridge.mjs');

test('geminiToOpenAI：systemInstruction + 多轮 + 文本合并', () => {
  const out = gem.geminiToOpenAI({
    systemInstruction: { parts: [{ text: '你是助手' }] },
    contents: [
      { role: 'user', parts: [{ text: '第一句' }, { text: '第二句' }] },
      { role: 'model', parts: [{ text: '回答' }] },
      { role: 'user', parts: [{ text: '继续' }] },
    ],
  }, { model: 'deepseek-v4-flash' });
  assert.equal(out.model, 'deepseek-v4-flash');
  assert.deepEqual(out.messages[0], { role: 'system', content: '你是助手' });
  assert.deepEqual(out.messages[1], { role: 'user', content: '第一句\n第二句' });
  assert.deepEqual(out.messages[2], { role: 'assistant', content: '回答' });
  assert.deepEqual(out.messages[3], { role: 'user', content: '继续' });
});

test('geminiToOpenAI：inlineData → image_url，generationConfig → OpenAI 参数', () => {
  const out = gem.geminiToOpenAI({
    contents: [{ role: 'user', parts: [{ text: '看图' }, { inlineData: { mimeType: 'image/png', data: 'AAA' } }] }],
    generationConfig: { temperature: 0.2, topP: 0.9, maxOutputTokens: 128, stopSequences: ['END'] },
  }, { model: 'auto' });
  assert.equal(out.temperature, 0.2);
  assert.equal(out.top_p, 0.9);
  assert.equal(out.max_tokens, 128);
  assert.deepEqual(out.stop, ['END']);
  const parts = out.messages[0].content;
  assert.equal(parts.length, 2);
  assert.equal(parts[0].text, '看图');
  assert.equal(parts[1].type, 'image_url');
  assert.match(parts[1].image_url.url, /^data:image\/png;base64,AAA$/);
});

test('geminiToOpenAI：functionDeclarations → OpenAI tools；思维链 part 不回灌', () => {
  const out = gem.geminiToOpenAI({
    contents: [{ role: 'model', parts: [{ text: '思考中', thought: true }, { text: '结论' }] }],
    tools: [{ functionDeclarations: [{ name: 'get_weather', description: '查天气', parameters: { type: 'object', properties: { city: { type: 'string' } } } }] }],
  });
  assert.equal(out.tools.length, 1);
  assert.equal(out.tools[0].function.name, 'get_weather');
  assert.equal(out.messages[0].content, '结论');
});

test('openAIToGemini：文本 + 用量 + tool_calls + finishReason 映射', () => {
  const res = gem.openAIToGemini({
    model: 'deepseek-v4-flash',
    choices: [{ message: { content: '你好', tool_calls: [{ function: { name: 'f', arguments: '{"a":1}' } }] }, finish_reason: 'tool_calls' }],
    usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
  }, { model: 'deepseek-v4-flash' });
  assert.equal(res.candidates[0].content.parts[0].text, '你好');
  assert.deepEqual(res.candidates[0].content.parts[1].functionCall.args, { a: 1 });
  assert.equal(res.candidates[0].finishReason, 'STOP');
  assert.equal(res.usageMetadata.totalTokenCount, 7);

  const len = gem.openAIToGemini({ choices: [{ message: { content: 'x' }, finish_reason: 'length' }] });
  assert.equal(len.candidates[0].finishReason, 'MAX_TOKENS');
  const filt = gem.openAIToGemini({ choices: [{ message: { content: 'x' }, finish_reason: 'content_filter' }] });
  assert.equal(filt.candidates[0].finishReason, 'SAFETY');
});

test('parseGeminiPath：解析模型与动作', () => {
  assert.deepEqual(gem.parseGeminiPath('/v1beta/models/deepseek-v4-flash:generateContent'), { model: 'deepseek-v4-flash', action: 'generateContent' });
  assert.deepEqual(gem.parseGeminiPath('/v1beta/models/auto:streamGenerateContent'), { model: 'auto', action: 'streamGenerateContent' });
  assert.equal(gem.parseGeminiPath('/v1beta/models/x:other'), null);
});

class FakeRes {
  constructor() { this.statusCode = 200; this.headers = {}; this.headersSent = false; this.out = ''; }
  setHeader(k, v) { this.headers[String(k).toLowerCase()] = v; }
  writeHead(s, h) { this.statusCode = s; this.headersSent = true; if (h) for (const [k, v] of Object.entries(h)) this.headers[String(k).toLowerCase()] = v; }
  write(c) { this.out += c; return true; }
  end(c) { if (c !== undefined && c !== null) this.out += c; this.ended = true; }
}

test('handleGemini：非流式成功 → Gemini JSON', async () => {
  const res = new FakeRes();
  const dispatch = async (req, cap) => {
    cap.writeHead(200, { 'content-type': 'application/json' });
    cap.end(JSON.stringify({ choices: [{ message: { content: 'hi' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 } }));
  };
  await gem.handleGemini({ method: 'POST', headers: {} }, res, {
    model: 'deepseek-v4-flash', action: 'generateContent',
    body: { contents: [{ role: 'user', parts: [{ text: 'hello' }] }] },
    dispatch,
  });
  const out = JSON.parse(res.out);
  assert.equal(res.statusCode, 200);
  assert.equal(out.candidates[0].content.parts[0].text, 'hi');
  assert.equal(out.usageMetadata.promptTokenCount, 1);
});

test('handleGemini：流式把 OpenAI SSE 增量翻译成 Gemini SSE', async () => {
  const res = new FakeRes();
  const dispatch = async (req, cap) => {
    cap.writeHead(200, { 'content-type': 'text/event-stream' });
    cap.write('data: ' + JSON.stringify({ choices: [{ delta: { content: '你' } }] }) + '\n\n');
    cap.write('data: ' + JSON.stringify({ choices: [{ delta: { content: '好' } }] }) + '\n\n');
    cap.write('data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 } }) + '\n\n');
    cap.write('data: [DONE]\n\n');
    cap.end();
  };
  await gem.handleGemini({ method: 'POST', headers: {} }, res, {
    model: 'auto', action: 'streamGenerateContent',
    body: { contents: [{ role: 'user', parts: [{ text: 'hi' }] }] },
    dispatch,
  });
  const chunks = res.out.split('\n\n').filter((x) => x.startsWith('data: ')).map((x) => JSON.parse(x.slice(6)));
  const text = chunks.flatMap((c) => (c.candidates && c.candidates[0] && c.candidates[0].content && c.candidates[0].content.parts) || []).map((p) => p.text).join('');
  assert.equal(text, '你好');
  assert.ok(chunks.some((c) => c.candidates && c.candidates[0] && c.candidates[0].finishReason === 'STOP'));
  assert.ok(chunks.some((c) => c.usageMetadata && c.usageMetadata.totalTokenCount === 3));
});

test('handleGemini：上游错误状态原样映射为 Gemini 错误体', async () => {
  const res = new FakeRes();
  const dispatch = async (req, cap) => {
    cap.writeHead(401, { 'content-type': 'application/json' });
    cap.end(JSON.stringify({ error: { message: 'API key 无效' } }));
  };
  await gem.handleGemini({ method: 'POST', headers: {} }, res, {
    model: 'auto', action: 'generateContent',
    body: { contents: [{ role: 'user', parts: [{ text: 'hi' }] }] },
    dispatch,
  });
  assert.equal(res.statusCode, 401);
  const out = JSON.parse(res.out);
  assert.equal(out.error.status, 'UNAUTHENTICATED');
  assert.match(out.error.message, /key 无效/);
});

test('handleGemini：空 contents / candidateCount>1 明确拒绝', async () => {
  const res1 = new FakeRes();
  await gem.handleGemini({ method: 'POST', headers: {} }, res1, {
    model: 'auto', action: 'generateContent', body: { contents: [] }, dispatch: async () => {},
  });
  assert.equal(res1.statusCode, 400);
  assert.equal(JSON.parse(res1.out).error.details[0].reason, 'EMPTY_CONTENTS');

  const res2 = new FakeRes();
  await gem.handleGemini({ method: 'POST', headers: {} }, res2, {
    model: 'auto', action: 'generateContent',
    body: { contents: [{ role: 'user', parts: [{ text: 'hi' }] }], generationConfig: { candidateCount: 3 } },
    dispatch: async () => {},
  });
  assert.equal(res2.statusCode, 400);
  assert.equal(JSON.parse(res2.out).error.details[0].reason, 'CANDIDATE_COUNT');
});
