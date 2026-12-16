import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { handleAnthropic } from '../server/anthropic-bridge.mjs';

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}
function close(server) { return new Promise((r) => server.close(r)); }
function post(port, path, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(
      { host: '127.0.0.1', port, path, method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    req.on('error', reject);
    req.end(data);
  });
}

test('网关层：Anthropic 非流式请求翻译成 OpenAI 调用并还原', async () => {
  let received;
  const upstream = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      received = JSON.parse(raw);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        id: 'chatcmpl-x', object: 'chat.completion', model: received.model,
        choices: [{ index: 0, message: { role: 'assistant', content: '你好，我是 V4' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 12, completion_tokens: 8 },
      }));
    });
  });
  const upPort = await listen(upstream);
  const bridge = http.createServer((req, res) => handleAnthropic(req, res, { port: upPort }));
  const port = await listen(bridge);

  try {
    const resp = await post(port, '/v1/messages', {
      model: 'deepseek-v4-pro',
      system: '你是助手',
      messages: [{ role: 'user', content: '自我介绍' }],
      stream: false,
      max_tokens: 100,
    });
    assert.equal(resp.status, 200);
    assert.equal(received.model, 'deepseek-v4-pro');
    assert.equal(received.messages[0].role, 'system');
    assert.equal(received.messages[0].content, '你是助手');
    const msg = JSON.parse(resp.body);
    assert.equal(msg.type, 'message');
    assert.equal(msg.content.find((c) => c.type === 'text').text, '你好，我是 V4');
    assert.equal(msg.usage.input_tokens, 12);
  } finally {
    await close(bridge); await close(upstream);
  }
});

test('Anthropic 桥：Claude 模型名映射到 V4-Pro，流式事件完整', async () => {
  let received;
  const upstream = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      received = JSON.parse(raw);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const chunks = [
        { choices: [{ delta: { content: '你' } }] },
        { choices: [{ delta: { content: '好' } }] },
        { choices: [], usage: { prompt_tokens: 3, completion_tokens: 2 } },
      ];
      for (const c of chunks) res.write('data: ' + JSON.stringify(c) + '\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  const upPort = await listen(upstream);
  const bridge = http.createServer((req, res) => handleAnthropic(req, res, { port: upPort }));
  const port = await listen(bridge);

  try {
    const resp = await post(port, '/v1/messages', {
      model: 'claude-3-5-sonnet-20241022',
      messages: [{ role: 'user', content: 'hi' }],
      stream: true,
    });
    assert.equal(resp.status, 200);
    assert.equal(received.model, 'deepseek-v4-pro');
    assert.match(resp.headers['content-type'], /text\/event-stream/);
    assert.match(resp.body, /message_start/);
    assert.match(resp.body, /content_block_delta/);
    assert.match(resp.body, /message_stop/);
    assert.match(resp.body, /text_delta/);
    assert.match(resp.body, /text":"你/);
    assert.match(resp.body, /text":"好/);
  } finally {
    await close(bridge); await close(upstream);
  }
});
