import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routeModel, classify, hasImages, collectText } from '../server/auto-router.mjs';

const user = (text) => [{ role: 'user', content: text }];

test('collectText 只汇总用户消息', () => {
  const msgs = [
    { role: 'system', content: '你是助手' },
    { role: 'user', content: '你好' },
    { role: 'assistant', content: '回应' },
    { role: 'user', content: '再问' },
  ];
  assert.equal(collectText(msgs), '你好\n再问');
});

test('hasImages 识别 image_url content part', () => {
  assert.equal(hasImages(user('纯文本')), false);
  assert.equal(hasImages([{ role: 'user', content: [
    { type: 'text', text: '看图' },
    { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
  ] }]), true);
});

test('image → vision 强制路由，即使显式选了 pro', () => {
  const d = routeModel({
    requestedModel: 'deepseek-v4-pro',
    messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,x' } }] }],
  });
  assert.equal(d.model, 'deepseek-v4-flash-vision-exp');
  assert.equal(d.rule, 'image→vision');
});

test('deepseek-auto 时效问题 → search', () => {
  const d = routeModel({ requestedModel: 'deepseek-auto', messages: user('今天最新股价是多少') });
  assert.equal(d.model, 'deepseek-v4-flash-search');
  assert.equal(d.rule, 'search');
  assert.equal(d.detail.needSearch, true);
});

test('deepseek-auto 复杂推理 → pro', () => {
  const d = routeModel({ requestedModel: 'deepseek-auto', messages: user('请一步步证明这个定理并深入分析') });
  assert.equal(d.model, 'deepseek-v4-pro');
  assert.equal(d.rule, 'reasoning');
});

test('deepseek-auto 简单问题 → flash', () => {
  const d = routeModel({ requestedModel: 'deepseek-auto', messages: user('1+1等于几') });
  assert.equal(d.model, 'deepseek-v4-flash');
  assert.equal(d.rule, 'fast');
});

test('显式模型被尊重（默认不 smart upgrade）', () => {
  const d = routeModel({ requestedModel: 'deepseek-v4-flash', messages: user('请深入分析并一步步证明') });
  assert.equal(d.model, 'deepseek-v4-flash');
  assert.equal(d.rule, 'explicit');
});

test('smartUpgrade 开启时，显式 flash + 复杂 → pro', () => {
  const d = routeModel({
    requestedModel: 'deepseek-v4-flash',
    messages: user('请深入分析并一步步证明'),
    config: { smartUpgrade: true },
  });
  assert.equal(d.model, 'deepseek-v4-pro');
  assert.equal(d.rule, 'smart-upgrade→pro');
});

test('autoRouter 关闭 → 直接用请求模型', () => {
  const d = routeModel({
    requestedModel: 'deepseek-auto',
    messages: user('今天股价'),
    config: { autoRouter: false },
  });
  assert.equal(d.rule, 'disabled');
  assert.ok(d.model);
});

test('复杂 + 联网 → pro-search', () => {
  const d = routeModel({ requestedModel: 'deepseek-auto', messages: user('请深入分析今天最新新闻并权衡影响') });
  assert.equal(d.model, 'deepseek-v4-pro-search');
});
