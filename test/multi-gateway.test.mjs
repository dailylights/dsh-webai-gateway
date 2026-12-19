import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { KimiProvider, connectFrame } from '../server/providers/kimi.mjs';
import { QwenProvider } from '../server/providers/qwen.mjs';

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}
function close(server) { return new Promise((r) => server.close(r)); }

/** 构造一个 Connect 帧（flags=0 + 4B len + JSON） */
function frame(obj) {
  const payload = Buffer.from(JSON.stringify(obj), 'utf8');
  const head = Buffer.alloc(5);
  head.writeUInt8(0, 0);
  head.writeUInt32BE(payload.length, 1);
  return Buffer.concat([head, payload]);
}

test('KimiProvider 端到端：mock Connect 上游 → 统一 delta/reason/done 事件', async () => {
  let receivedBody = '';
  const upstream = http.createServer((req, res) => {
    let raw = Buffer.alloc(0);
    req.on('data', (c) => (raw = Buffer.concat([raw, c])));
    req.on('end', () => {
      receivedBody = raw.subarray(5).toString('utf8');
      const stream = Buffer.concat([
        frame({ op: 'append', mask: 'messages[1].reasoning_content', value: '让我想想' }),
        frame({ op: 'append', mask: 'messages[1].content', value: '你好' }),
        frame({ op: 'append', mask: 'messages[1].content', value: '世界' }),
        frame({ op: 'set', mask: 'done', end: true }),
      ]);
      res.writeHead(200, { 'content-type': 'application/connect+json' });
      res.end(stream);
    });
  });
  const port = await listen(upstream);
  const provider = new KimiProvider(`http://127.0.0.1:${port}`);

  try {
    const events = [];
    for await (const ev of provider.chat({
      model: 'kimi/k2',
      messages: [{ role: 'user', content: '打个招呼' }],
      account: { id: 'a1', token: 'fake-kimi-token' },
    })) events.push(ev);

    const text = events.filter((e) => e.type === 'delta').map((e) => e.text).join('');
    const reason = events.filter((e) => e.type === 'reason').map((e) => e.text).join('');
    assert.equal(text, '你好世界');
    assert.equal(reason, '让我想想');
    assert.equal(events.at(-1).type, 'done');
    // 验证请求体被正确构造为 Connect + scenario
    const body = JSON.parse(receivedBody);
    assert.equal(body.scenario, 'SCENARIO_CHAT');
    assert.equal(body.messages[0].content, '打个招呼');
  } finally {
    await close(upstream);
  }
});

test('KimiProvider：401 凭证失效抛出（供账号池摘号）', async () => {
  const upstream = http.createServer((req, res) => {
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end('{}');
  });
  const port = await listen(upstream);
  const provider = new KimiProvider(`http://127.0.0.1:${port}`);
  try {
    await assert.rejects(
      async () => { for await (const _ of provider.chat({ model: 'kimi/k2', messages: [{ role: 'user', content: 'x' }], account: { token: 'bad' } })) {} },
      (e) => e.status === 401,
    );
  } finally {
    await close(upstream);
  }
});

test('QwenProvider 端到端：mock OpenWebUI SSE → 统一事件', async () => {
  const upstream = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'x-chat-id': 'chat-123' });
    res.end('data: {"choices":[{"delta":{"content":"千","reasoning_content":"思考中"},"finish_reason":null}]}\n\n'
      + 'data: {"choices":[{"delta":{"content":"问"},"finish_reason":null}]}\n\n'
      + 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n');
  });
  const port = await listen(upstream);
  const provider = new QwenProvider(`http://127.0.0.1:${port}`);
  try {
    const events = [];
    for await (const ev of provider.chat({
      model: 'qwen/max', messages: [{ role: 'user', content: 'hi' }],
      account: { id: 'q1', token: 'fake-qwen-token' }, convKey: 'conv-1',
    })) events.push(ev);
    assert.equal(events.filter((e) => e.type === 'delta').map((e) => e.text).join(''), '千问');
    assert.equal(events.filter((e) => e.type === 'reason').map((e) => e.text).join(''), '思考中');
    assert.equal(events.at(-1).type, 'done');
    // 会话 id 被缓存，供下一轮复用
    assert.equal(provider._chatIds.get('conv-1'), 'chat-123');
  } finally {
    await close(upstream);
  }
});

test('QwenProvider 生图：从返回里抽图片 URL', async () => {
  const upstream = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: '![img](https://cdn.qwen.ai/gen/a.png)' } }] }));
  });
  const port = await listen(upstream);
  const provider = new QwenProvider(`http://127.0.0.1:${port}`);
  try {
    const events = [];
    for await (const ev of provider.imageGen({ prompt: '画只猫', account: { token: 'fake' } })) events.push(ev);
    const imgs = events.filter((e) => e.type === 'image');
    assert.equal(imgs.length, 1);
    assert.match(imgs[0].url, /a\.png$/);
  } finally {
    await close(upstream);
  }
});
