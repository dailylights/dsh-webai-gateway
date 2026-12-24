import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsweb-login-report-'));
process.env.DSH_WEBAI_GATEWAY_STATE = stateDir;
const { startLoginProxy } = await import('../server/proxy.mjs');

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}
function close(server) {
  return new Promise((resolve) => server.close(resolve));
}
function post(port, body = { token: 'test-token' }, origin = '') {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1', port, path: '/__dsweb/report', method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(payload),
        ...(origin ? { origin } : {}),
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(payload);
  });
}

async function withProxy(upstreamHandler, getReportHeaders, run, options = {}) {
  const upstream = http.createServer(upstreamHandler);
  const upstreamPort = await listen(upstream);
  const proxy = startLoginProxy({
    port: 0,
    reportUrl: `http://127.0.0.1:${upstreamPort}/dsh-webai-gateway/login/token`,
    getReportHeaders,
    ...options,
  });
  await new Promise((resolve) => proxy.listening ? resolve() : proxy.once('listening', resolve));
  try {
    await run(proxy.address().port, upstreamPort);
  } finally {
    await close(proxy);
    await close(upstream);
  }
}

test('登录回传：上游 401 纯文本始终转换为可读 JSON', async () => {
  await withProxy((req, res) => {
    res.writeHead(401, { 'content-type': 'text/plain' });
    res.end('unauthorized');
  }, () => ({}), async (port) => {
    const response = await post(port);
    assert.equal(response.status, 401);
    assert.match(response.type, /application\/json/);
    const body = JSON.parse(response.text);
    assert.equal(body.ok, false);
    assert.match(body.message, /401/);
    assert.match(body.message, /unauthorized/);
  });
});

test('登录回传：仅转发白名单中的面板 Cookie 和 Authorization', async () => {
  let receivedHeaders;
  await withProxy((req, res) => {
    receivedHeaders = req.headers;
    const authed = req.headers.cookie === 'dsh_session=secret' && req.headers.authorization === 'Bearer panel-secret';
    res.writeHead(authed ? 200 : 401, { 'content-type': authed ? 'application/json' : 'text/plain' });
    res.end(authed ? '{"ok":true,"account":{"id":"a1"}}' : 'unauthorized');
  }, () => ({
    cookie: 'dsh_session=secret', authorization: 'Bearer panel-secret',
    'x-not-forwarded': 'must-not-leak',
  }), async (port) => {
    const response = await post(port);
    assert.equal(response.status, 200);
    assert.equal(JSON.parse(response.text).ok, true);
    assert.equal(receivedHeaders.cookie, 'dsh_session=secret');
    assert.equal(receivedHeaders.authorization, 'Bearer panel-secret');
    assert.equal(receivedHeaders['x-not-forwarded'], undefined);
  });
});

test('登录回传：外部 Origin 不能借本机代理调用面板接口', async () => {
  let upstreamCalls = 0;
  await withProxy((req, res) => {
    upstreamCalls += 1;
    res.end('{"ok":true}');
  }, () => ({}), async (port) => {
    const response = await post(port, { token: 'test-token' }, 'https://evil.example');
    assert.equal(response.status, 403);
    assert.equal(JSON.parse(response.text).ok, false);
    assert.equal(upstreamCalls, 0);
  });
});

test('登录回传：插件长时间不响应时返回 504 JSON，而不是挂住请求', async () => {
  await withProxy(() => {
    // 模拟 DSH 已接受连接但始终不返回响应。
  }, () => ({}), async (port) => {
    const started = Date.now();
    const response = await post(port);
    assert.ok(Date.now() - started < 2000, '回传必须有明确的超时上限');
    assert.equal(response.status, 504);
    assert.match(response.type, /application\/json/);
    assert.match(JSON.parse(response.text).message, /超时/);
  }, { reportTimeoutMs: 40 });
});

test('登录回传：网络错误使用 502 JSON，不再伪装 HTTP 200', async () => {
  const unused = http.createServer();
  const unusedPort = await listen(unused);
  await close(unused);
  const proxy = startLoginProxy({ port: 0, reportUrl: `http://127.0.0.1:${unusedPort}/login/token`, getReportHeaders: () => ({}) });
  await new Promise((resolve) => proxy.listening ? resolve() : proxy.once('listening', resolve));
  try {
    const response = await post(proxy.address().port);
    assert.equal(response.status, 502);
    assert.equal(JSON.parse(response.text).ok, false);
  } finally {
    await close(proxy);
  }
});

test('登录页：非 JSON 错误响应显示 HTTP 状态与原文，不再抛出 JSON.parse 异常', async () => {
  const inject = fs.readFileSync(new URL('../server/inject.html', import.meta.url), 'utf8');
  const start = inject.indexOf('  function parseReportResponse(r)');
  const end = inject.indexOf('\n  function report(token, source)', start);
  assert.ok(start >= 0 && end > start, '必须存在可测试的回传响应解析函数');
  const context = {};
  vm.runInNewContext(inject.slice(start, end) + '\nthis.parseReportResponse = parseReportResponse;', context);
  await assert.rejects(
    context.parseReportResponse({ status: 401, text: async () => 'unauthorized' }),
    /非 JSON（HTTP 401）：unauthorized/,
  );
  const parsed = await context.parseReportResponse({ status: 504, text: async () => '{"ok":false,"message":"回传超时"}' });
  assert.equal(parsed.message, '回传超时');
  assert.equal(parsed.__httpStatus, 504);
});

test.after(() => {
  fs.rmSync(stateDir, { recursive: true, force: true });
});
