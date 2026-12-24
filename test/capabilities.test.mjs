// 渠道能力补齐验证：豆包联网/图生图、千问图生图、元宝图生图、跨渠道路由与 OpenAI 图生图端点
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHANNELS, findModel, allModels } from '../server/providers/registry.mjs';
import { decideByRules, classify } from '../server/cross-router.mjs';
import { DoubaoProvider, extractDoubaoImages } from '../server/providers/doubao.mjs';
import { QwenProvider, extractQwenImages } from '../server/providers/qwen.mjs';
import { YuanbaoProvider } from '../server/providers/yuanbao.mjs';
import { BaseProvider, CAP } from '../server/providers/base.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const collect = async (gen) => { const out = []; for await (const ev of gen) out.push(ev); return out; };

test('渠道注册表与 cordis.patch.yml 覆盖图生图与联网能力', async () => {
  const byId = Object.fromEntries(allModels().map((m) => [m.id, m]));
  assert.ok(byId['doubao/search'].capabilities.includes(CAP.SEARCH), '豆包联网模型应声明 SEARCH');
  assert.ok(byId['doubao/seedream-edit'].capabilities.includes(CAP.IMAGE_EDIT), '豆包图生图模型应声明 IMAGE_EDIT');
  assert.ok(byId['qwen/image-edit'].capabilities.includes(CAP.IMAGE_EDIT), '千问图生图模型应声明 IMAGE_EDIT');
  assert.ok(!byId['yuanbao/i2i'], '元宝渠道已封禁，allModels 不应再暴露元宝模型');
  assert.equal(findModel('yuanbao/i2i').caps.includes(CAP.IMAGE_EDIT), true, '元宝模型定义仍在注册表（仅封禁不暴露）');
  assert.equal(findModel('doubao/seedream-edit').channel, 'doubao');
  assert.equal(CHANNELS.doubao.models.length, 6);

  const patch = fs.readFileSync(path.join(ROOT, 'cordis.patch.yml'), 'utf8');
  for (const id of ['doubao/search', 'doubao/seedream-edit', 'qwen/image-edit']) {
    assert.ok(patch.includes('id: ' + id), 'cordis.patch.yml 缺少 ' + id);
  }
  assert.ok(!patch.includes('id: yuanbao/'), 'cordis.patch.yml 不应再注册已封禁的元宝模型');
  const ids = [...patch.matchAll(/^\s*-\s+id:\s*(\S+)\s*$/gm)].map((m) => m[1]);
  const modelIds = ids.filter((x) => !['webai-gateway', 'llm-pi-ai', 'llm-pi-ai-webai-gateway', 'compaction-basic'].includes(x));
  assert.equal(modelIds.length, 29, '注册模型/别名应为 29 个（元宝 6 个已封禁移除）');
  assert.equal(new Set(ids).size, ids.length, 'id 不应重复');

  const unsupportedProbe = await new BaseProvider().validate();
  assert.equal(unsupportedProbe.ok, false, '未实现探活不得伪装成验证成功');
  assert.equal(unsupportedProbe.supported, false);
  assert.match(unsupportedProbe.note, /首次真实调用/);
});

test('跨渠道路由识别图生图与联网意图', () => {
  const imageEditMsg = [{ role: 'user', content: [
    { type: 'text', text: '把这张图改成水彩风格' },
    { type: 'image_url', image_url: { url: 'https://example.com/a.png' } },
  ] }];
  const sig = classify(imageEditMsg);
  assert.equal(sig.imageEdit, true);
  const d = decideByRules({ messages: imageEditMsg, config: {} });
  assert.equal(d.rule, 'image-edit');
  assert.ok(['doubao', 'yuanbao', 'qwen'].includes(d.channel), '图生图应命中支持图生图的渠道：' + d.channel);

  const search = decideByRules({ messages: [{ role: 'user', content: '今天北京天气怎么样？' }], config: {} });
  assert.equal(search.rule, 'search');
  assert.ok(findModel(search.model).caps.includes(CAP.SEARCH), '联网路由应落在支持联网的模型');
});

test('豆包联网与图生图参数透传（含 404 回退）', async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, body: JSON.parse(opts.body) });
    if (url.endsWith('/images/edits')) {
      return { ok: false, status: 404, text: async () => 'not found' };
    }
    if (url.endsWith('/images/generations')) {
      return { ok: true, json: async () => ({ data: [{ url: 'https://example.com/edited.png' }] }) };
    }
    return { ok: true, text: async () => 'data: {"choices":[{"delta":{"content":"已联网回答"},"finish_reason":"stop"}]}\n\n' };
  };
  const p = new DoubaoProvider({ bridgeUrl: 'http://127.0.0.1:9090/v1', fetchImpl });
  assert.ok(p.has(CAP.SEARCH) && p.has(CAP.IMAGE_EDIT));

  const chat = await collect(p.chat({ model: 'doubao/search', messages: [{ role: 'user', content: '今天新闻' }], account: { token: 'tk' }, search: true }));
  assert.ok(chat.some((e) => e.type === 'delta' && e.text === '已联网回答'));
  assert.equal(calls[0].body.web_search_options && typeof calls[0].body.web_search_options, 'object');
  assert.equal(calls[0].body.web_search, true);

  const gen = await collect(p.imageGen({ prompt: '画一张上海天气预报图', account: { token: 'tk' }, search: true }));
  assert.ok(gen.some((e) => e.type === 'image'));
  assert.deepEqual(calls[1].body.tools, [{ type: 'web_search' }]);

  const edit = await collect(p.imageEdit({ image: 'https://example.com/src.png', prompt: '换成水彩风', account: { token: 'tk' } }));
  assert.ok(edit.some((e) => e.type === 'image' && e.url === 'https://example.com/edited.png'));
  assert.equal(calls[2].url.endsWith('/images/edits'), true);
  assert.equal(calls[3].url.endsWith('/images/generations'), true);
  assert.equal(calls[3].body.image, 'https://example.com/src.png');
  assert.equal(calls[3].body.ref_image_key, 'https://example.com/src.png');
  assert.equal(extractDoubaoImages({ data: [{ b64_json: 'AAAA' }] })[0], 'data:image/png;base64,AAAA');
});

test('千问与元宝图生图请求体与图片解析', async () => {
  const qCalls = [];
  const q = new QwenProvider('https://chat.qwen.ai', async (url, opts) => {
    qCalls.push({ url, body: JSON.parse(opts.body) });
    return { ok: true, text: async () => JSON.stringify({ data: [{ url: 'https://example.com/qwen-edit.png' }] }) };
  });
  const qRes = await collect(q.imageEdit({ image: 'https://example.com/in.png', prompt: '去掉背景', account: { token: 'qt' } }));
  assert.ok(qRes.some((e) => e.type === 'image' && e.url === 'https://example.com/qwen-edit.png'));
  assert.equal(qCalls[0].body.model, 'qwen-image-edit-plus');
  assert.equal(qCalls[0].body.messages[0].content[1].type, 'image_url');
  assert.equal(extractQwenImages('{"data":[{"url":"https://x.test/a.png"}]}')[0], 'https://x.test/a.png');

  const yCalls = [];
  const y = new YuanbaoProvider({ bridgeUrl: 'http://127.0.0.1:9091/v1', fetchImpl: async (url, opts) => {
    yCalls.push({ url, body: JSON.parse(opts.body) });
    return { ok: true, json: async () => ({ data: [{ url: 'https://example.com/yuanbao-edit.png' }] }) };
  } });
  const yRes = await collect(y.imageEdit({ image: 'https://example.com/in.png', prompt: '加一只猫', account: { token: 'yt' } }));
  assert.ok(yRes.some((e) => e.type === 'image' && e.url === 'https://example.com/yuanbao-edit.png'));
  assert.equal(yCalls[0].url.endsWith('/images/edits'), true);
  assert.equal(yCalls[0].body.image, 'https://example.com/in.png');
});

test('引擎提供 OpenAI 兼容 /v1/images/edits 端点与 multipart 解析', () => {
  const srv = fs.readFileSync(path.join(ROOT, 'server', 'server.mjs'), 'utf8');
  assert.ok(srv.includes("url.pathname === '/v1/images/edits'"));
  assert.ok(srv.includes('parseMultipartBody'));
  assert.ok(srv.includes("'/v1/images/edits'"));
  const mg = fs.readFileSync(path.join(ROOT, 'server', 'multi-gateway.mjs'), 'utf8');
  assert.ok(mg.includes('handleImageEdit') && mg.includes('routeImageEdit'));
});
