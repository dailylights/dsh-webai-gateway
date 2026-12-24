// v4.7 集成测试：真实启动引擎进程，验证 API Key 鉴权 / JSON 错误体 / Gemini 路由 / 管理端点
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dsv4-v47-'));
process.env.DSH_WEBAI_GATEWAY_STATE = TMP;

const KEY = 'sk-dsw-integration-0123456789abcdef';
fs.writeFileSync(path.join(TMP, 'config.json'), JSON.stringify({
  apiKeys: [{ id: 'itest', key: KEY, label: '集成测试', dailyQuota: 1000, rpm: 600 }],
  responseCache: { enabled: true, ttlSec: 60, maxEntries: 10 },
}, null, 2));

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

async function waitHealth(base, ms = 15000) {
  const deadline = Date.now() + ms;
  for (;;) {
    try {
      const r = await fetch(base + '/health');
      if (r.ok) return true;
    } catch {}
    if (Date.now() > deadline) return false;
    await new Promise((r) => setTimeout(r, 200));
  }
}

test('引擎进程：鉴权 / 错误体 / Gemini / 管理端点', { timeout: 40000 }, async (t) => {
  const port = await freePort();
  const base = 'http://127.0.0.1:' + port;
  const proc = spawn(process.execPath, [path.join(ROOT, 'server', 'server.mjs')], {
    env: {
      ...process.env,
      DSH_WEBAI_GATEWAY_STATE: TMP,
      DSH_WEBAI_GATEWAY_PORT: String(port),
      DSH_WEBAI_GATEWAY_LOG: path.join(TMP, 'engine.log'),
      DSH_HOME: path.join(TMP, 'home'),
    },
    stdio: 'ignore',
  });
  t.after(() => { try { proc.kill('SIGKILL'); } catch {} });

  assert.equal(await waitHealth(base), true, '引擎进程未能启动');

  // /health 不受鉴权影响（容器健康检查要用）
  const health = await (await fetch(base + '/health')).json();
  assert.equal(health.ok, true);
  assert.ok(Array.isArray(health.channels));
  assert.ok(!health.channels.includes('yuanbao'));

  // 未带 key：401 且必须是 JSON（不是 unauthorized 纯文本 / HTML）
  const r1 = await fetch(base + '/v1/models');
  assert.equal(r1.status, 401);
  assert.match(String(r1.headers.get('content-type')), /application\/json/);
  const j1 = await r1.json();
  assert.equal(j1.error.code, 'API_KEY_REQUIRED');
  assert.match(j1.error.message, /API Key/);

  // 错误 key
  const bad = await fetch(base + '/v1/models', { headers: { authorization: 'Bearer wrong-key-xxxxxxxx' } });
  assert.equal(bad.status, 401);
  assert.equal((await bad.json()).error.code, 'API_KEY_INVALID');

  // 正确 key：200 + 模型目录（不含被封禁的元宝）
  const ok = await fetch(base + '/v1/models', { headers: { authorization: 'Bearer ' + KEY } });
  assert.equal(ok.status, 200);
  const list = await ok.json();
  assert.ok(list.data.length > 10);
  assert.ok(!list.data.some((m) => m.channel === 'yuanbao'));

  // Gemini：未带 key → 401 且是 Gemini 错误结构
  const g1 = await fetch(base + '/v1beta/models/auto:generateContent', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'hi' }] }] }),
  });
  assert.equal(g1.status, 401);
  const gj1 = await g1.json();
  assert.equal(gj1.error.status, 'UNAUTHENTICATED');

  // Gemini：带 key + 空 contents → 400 INVALID_ARGUMENT（说明路由已进入 Gemini 适配层）
  const g2 = await fetch(base + '/v1beta/models/auto:generateContent', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + KEY },
    body: JSON.stringify({ contents: [] }),
  });
  assert.equal(g2.status, 400);
  const gj2 = await g2.json();
  assert.equal(gj2.error.status, 'INVALID_ARGUMENT');
  assert.equal(gj2.error.details[0].reason, 'EMPTY_CONTENTS');

  // 管理端点：密钥只回掩码；缓存状态可读
  const ks = await (await fetch(base + '/admin/apikeys')).json();
  assert.equal(ks.required, true);
  assert.equal(ks.keys.length, 1);
  assert.ok(!JSON.stringify(ks).includes(KEY));
  const cache = await (await fetch(base + '/admin/cache')).json();
  assert.equal(cache.ok, true);
  assert.equal(cache.config.enabled, true);
});

test('面板与文档接线：新端点/UI/配置说明都已落地', () => {
  const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
  const panel = read('lib/index.js');
  assert.match(panel, /'\/login\/guided\/start'/);
  assert.match(panel, /'\/login\/guided\/status'/);
  assert.match(panel, /'\/login\/guided\/supported'/);
  assert.match(panel, /sub === '\/apikeys'/);
  const ui = read('lib/client.js');
  assert.match(ui, /login\/guided\/start/);
  assert.match(ui, /responseCache/);
  assert.match(ui, /生成密钥/);
  const api = read('docs/API.md');
  assert.match(api, /generateContent/);
  assert.match(api, /API_KEY_REQUIRED/);
  const cfgDoc = read('docs/CONFIGURATION.md');
  assert.match(cfgDoc, /apiKeys/);
  assert.match(cfgDoc, /responseCache\.enabled/);
});
