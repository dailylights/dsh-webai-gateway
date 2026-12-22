/**
 * 腾讯元宝 yuanbao.tencent.com 网页版适配器
 * ---------------------------------------------------------------------------
 * 实测协议（来源 Mao2973464622/yuanbao-openai-api）：
 *   - 身份：cookie hy_user + hy_token；设备指纹 X-HY92/X-HY93 = QIMEI（与身份解耦）
 *   - 签名：/chat/ 与 /conversation/create 强制 QIMEI 签名头
 *       X-Uskey / X-Bus-Params-Md5 / X-Timestamp
 *       签名由 jsvmp 保护的 getUSKeySync 产出 → 整体搬迁 webpack 模块（vendor/yuanbao）
 *   - 建会话：POST /api/user/agent/conversation/create
 *   - 对话：POST /api/chat/<cid>（SSE，事件里 multimedia[].url 为图片）
 *   - 生图：对话意图路由到生图，返回 multimedia 图片 URL；图生图走 COS 上传
 *   - 视觉：POST /v1/vision（bridge）或在 chat 消息带图
 *   - 官方智能体：请求体带 agent_id
 *
 * 双模：
 *   模式 A · bridge（推荐/签名失效降级）：配置 yuanbaoBridgeUrl 指向自部署的
 *     yuanbao-openai-api（标准 OpenAI 端点，含 /v1/vision、/v1/images/*）。
 *   模式 B · direct：内置 QIMEI 签名器直连网页（需 vendor 模块）。
 */

import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BaseProvider, ProviderError, quotaSnapshot, CAP } from './base.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const BASE = 'https://yuanbao.tencent.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36';

const MODELS = [
  { id: 'yuanbao/hy4', name: 'Hunyuan-4' },
  { id: 'yuanbao/deepseek', name: 'DeepSeek' },
  { id: 'yuanbao/search', name: '联网' },
  { id: 'yuanbao/vision', name: '识图' },
  { id: 'yuanbao/t2i', name: '文生图' },
  { id: 'yuanbao/i2i', name: '图生图' },
];

function upstreamModel(model) {
  if (model === 'yuanbao/deepseek') return 'deep_seek_v3';
  if (model === 'yuanbao/search' || model.endsWith('-search')) return 'hunyuan_omnipotent_hy4';
  return 'hunyuan_omnipotent_hy4';
}

/** 惰性加载 QIMEI 签名器（11MB 模块，只在 direct 模式用到）。加载时静默其调试输出。 */
let _signer;
function loadSigner(log) {
  if (_signer !== undefined) return _signer;
  try {
    const modPath = path.resolve(__dirname, '../../vendor/yuanbao/qimei-standalone.cjs');
    const { createSigner } = require(modPath);
    // vendor 模块在 webpack shim 初始化时会 console.log/table 大量调试信息，临时静默
    const origLog = console.log, origTable = console.table, origDir = console.dir;
    let s;
    try {
      console.log = () => {}; console.table = () => {}; console.dir = () => {};
      s = createSigner();
    } finally {
      console.log = origLog; console.table = origTable; console.dir = origDir;
    }
    _signer = s;
    log?.('[yuanbao] QIMEI 签名器加载成功 h38=' + (s.getH38() || '').slice(0, 8));
  } catch (e) {
    log?.('[yuanbao] QIMEI 签名器加载失败：' + String(e.message || e));
    _signer = null;
  }
  return _signer;
}

/** 解析元宝 SSE：从 readSse 的事件里抽文本/思维链/图片（宽松，可单测） */
export function parseYuanbaoEvent(obj) {
  const ev = obj?.event || obj;
  const data = ev?.data || obj?.data || {};
  const delta = data?.delta || {};
  const text = String(delta.content || data.content || '');
  const reasoning = String(delta.reasoning_content || data.reasoning || '');
  const images = [];
  const scan = (o) => {
    if (!o || typeof o !== 'object') return;
    if (o.mediaType === 'image' && o.url) images.push(o.url);
    for (const v of Object.values(o)) if (v && typeof v === 'object') scan(v);
  };
  scan(data);
  return { text, reasoning, images, done: /reply_end|done|finish/i.test(String(ev?.event || data?.status || '')) };
}

export class YuanbaoProvider extends BaseProvider {
  constructor({ bridgeUrl = '', fetchImpl = fetch, log = null } = {}) {
    super({ id: 'yuanbao', name: '腾讯元宝', capabilities: [CAP.CHAT, CAP.REASONING, CAP.SEARCH, CAP.VISION, CAP.IMAGE_GEN, CAP.IMAGE_EDIT], models: MODELS });
    this.bridgeUrl = (bridgeUrl || '').replace(/\/$/, '');
    this.fetch = fetchImpl;
    this.log = log;
  }

  get mode() { return this.bridgeUrl ? 'bridge' : 'direct'; }

  async *chat({ model, messages, account, search = false, signal, onEvent }) {
    if (!account?.token) throw new ProviderError('元宝缺少凭证（hy_token）', { status: 401, channel: 'yuanbao' });
    if (this.bridgeUrl) { yield* this._chatViaBridge({ model, messages, account, search, signal, onEvent }); return; }
    yield* this._chatDirect({ model, messages, account, search, signal, onEvent });
  }

  async *_chatViaBridge({ model, messages, account, search, signal, onEvent }) {
    const resp = await this.fetch(`${this.bridgeUrl}/chat/completions`, {
      method: 'POST', signal,
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${account.token}` },
      body: JSON.stringify({
        model: upstreamModel(model) + (search ? '-search' : ''),
        messages, stream: true,
        ...(account?.agentId ? { agent_id: account.agentId } : {}),
      }),
    });
    if (!resp.ok) throw new ProviderError(`元宝 bridge HTTP ${resp.status}`, { status: resp.status, channel: 'yuanbao' });
    yield* this._parseOpenAISSE(await resp.text(), onEvent);
  }

  async *_chatDirect({ model, messages, account, search, signal, onEvent }) {
    const signer = loadSigner(this.log);
    const hyUser = account?.profile?.hyUser || '';
    const cookie = account?.cookie || `hy_source=web; hy_user=${hyUser}; hy_token=${account.token}`;
    const signHeaders = signer ? signer.sign() : {};
    // 1) 建会话
    const createResp = await this.fetch(`${BASE}/api/user/agent/conversation/create`, {
      method: 'POST', signal,
      headers: {
        'Content-Type': 'application/json',
        'Cookie': cookie,
        'User-Agent': account?.profile?.ua || UA,
        'Referer': `${BASE}/chat/`,
        ...signHeaders,
      },
      body: JSON.stringify({ agent_id: account?.agentId || '' }),
    });
    if (!createResp.ok) throw new ProviderError(`元宝建会话 HTTP ${createResp.status}${createResp.status === 403 ? '（QIMEI 签名失效，建议配置 bridge）' : ''}`, { status: createResp.status, channel: 'yuanbao' });
    let createData;
    try { createData = await createResp.json(); } catch { createData = {}; }
    const cid = createData?.data?.id || createData?.id || createData?.conversation_id;
    if (!cid) throw new ProviderError('元宝未返回会话 id', { status: 502, channel: 'yuanbao' });
    // 2) 对话
    const prompt = (messages || []).filter((m) => m.role === 'user').map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n');
    const signHeaders2 = signer ? signer.sign() : {};
    const chatResp = await this.fetch(`${BASE}/api/chat/${cid}`, {
      method: 'POST', signal,
      headers: {
        'Content-Type': 'application/json',
        'Cookie': cookie,
        'User-Agent': account?.profile?.ua || UA,
        'Referer': `${BASE}/chat/`,
        ...signHeaders2,
      },
      body: JSON.stringify({ content: prompt, model: upstreamModel(model), search: !!search }),
    });
    if (!chatResp.ok) throw new ProviderError(`元宝对话 HTTP ${chatResp.status}`, { status: chatResp.status, channel: 'yuanbao' });
    yield* this._parseYuanbaoSSE(await chatResp.text(), onEvent);
  }

  async *_parseOpenAISSE(text, onEvent) {
    for (const line of String(text).split('\n')) {
      const t = line.trim();
      if (!t.startsWith('data:')) continue;
      const d = t.slice(5).trim();
      if (!d || d === '[DONE]') continue;
      try {
        const obj = JSON.parse(d);
        const delta = obj?.choices?.[0]?.delta || {};
        if (delta.content) { const e = { type: 'delta', text: delta.content }; onEvent?.(e); yield e; }
        if (delta.reasoning_content) { const e = { type: 'reason', text: delta.reasoning_content }; onEvent?.(e); yield e; }
      } catch { /* skip */ }
    }
    const ev = { type: 'done', reason: 'stop' }; onEvent?.(ev); yield ev;
  }

  async *_parseYuanbaoSSE(text, onEvent) {
    for (const line of String(text).split('\n')) {
      const t = line.trim();
      const json = t.startsWith('data:') ? t.slice(5).trim() : t;
      if (!json) continue;
      let obj; try { obj = JSON.parse(json); } catch { continue; }
      const p = parseYuanbaoEvent(obj);
      if (p.text) { const e = { type: 'delta', text: p.text }; onEvent?.(e); yield e; }
      if (p.reasoning) { const e = { type: 'reason', text: p.reasoning }; onEvent?.(e); yield e; }
      for (const url of p.images) { const e = { type: 'image', url }; onEvent?.(e); yield e; }
    }
    const ev = { type: 'done', reason: 'stop' }; onEvent?.(ev); yield ev;
  }

  async *imageGen({ prompt, account, size, image, signal, onEvent }) {
    if (image) { yield* this.imageEdit({ image, prompt, account, size, signal, onEvent }); return; }
    if (!this.bridgeUrl) throw new ProviderError('元宝生图推荐 bridge 模式（配置 yuanbaoBridgeUrl）', { status: 501, channel: 'yuanbao' });
    const resp = await this.fetch(`${this.bridgeUrl}/images/generations`, {
      method: 'POST', signal,
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${account.token}` },
      body: JSON.stringify({ prompt, n: 1, ...(size ? { size } : {}) }),
    });
    if (!resp.ok) throw new ProviderError(`元宝生图 HTTP ${resp.status}`, { status: resp.status, channel: 'yuanbao' });
    let data; try { data = await resp.json(); } catch { throw new ProviderError('元宝生图返回非 JSON', { status: 502, channel: 'yuanbao' }); }
    const urls = (data?.data || []).map((x) => x.url || (x?.b64_json ? 'data:image/png;base64,' + x.b64_json : '')).filter(Boolean);
    if (!urls.length) throw new ProviderError('元宝未返回图片', { status: 502, channel: 'yuanbao' });
    for (const url of urls) { const e = { type: 'image', url }; onEvent?.(e); yield e; }
    const ev = { type: 'done', reason: 'stop' }; onEvent?.(ev); yield ev;
  }

  /** 图生图：bridge 走 /images/edits；direct 模式把参考图带进 chat 内容 */
  async *imageEdit({ image, prompt, account, size, signal, onEvent }) {
    if (!account?.token) throw new ProviderError('元宝缺少凭证', { status: 401, channel: 'yuanbao' });
    if (!image) throw new ProviderError('元宝图生图缺少参考图 image', { status: 400, channel: 'yuanbao' });
    const headers = { 'Content-Type': 'application/json', 'Authorization': `Bearer ${account.token}` };
    if (this.bridgeUrl) {
      const resp = await this.fetch(`${this.bridgeUrl}/images/edits`, {
        method: 'POST', signal, headers,
        body: JSON.stringify({ prompt, image, n: 1, ...(size ? { size } : {}) }),
      });
      if (!resp.ok) throw new ProviderError(`元宝图生图 HTTP ${resp.status}`, { status: resp.status, channel: 'yuanbao' });
      let data; try { data = await resp.json(); } catch { throw new ProviderError('元宝图生图返回非 JSON', { status: 502, channel: 'yuanbao' }); }
      const urls = (data?.data || []).map((x) => x.url || (x?.b64_json ? 'data:image/png;base64,' + x.b64_json : '')).filter(Boolean);
      if (!urls.length) throw new ProviderError('元宝未返回编辑后的图片', { status: 502, channel: 'yuanbao' });
      for (const url of urls) { const e = { type: 'image', url }; onEvent?.(e); yield e; }
      const ev = { type: 'done', reason: 'stop' }; onEvent?.(ev); yield ev;
      return;
    }
    const signer = loadSigner(this.log);
    const cookie = account?.cookie || `hy_source=web; hy_user=${account?.profile?.hyUser || ''}; hy_token=${account.token}`;
    const createResp = await this.fetch(`${BASE}/api/user/agent/conversation/create`, {
      method: 'POST', signal,
      headers: { 'Content-Type': 'application/json', 'Cookie': cookie, 'User-Agent': account?.profile?.ua || UA, 'Referer': `${BASE}/chat/`, ...(signer ? signer.sign() : {}) },
      body: JSON.stringify({ agent_id: account?.agentId || '' }),
    });
    if (!createResp.ok) throw new ProviderError(`元宝建会话 HTTP ${createResp.status}`, { status: createResp.status, channel: 'yuanbao' });
    let cd; try { cd = await createResp.json(); } catch { cd = {}; }
    const cid = cd?.data?.id || cd?.id || cd?.conversation_id;
    if (!cid) throw new ProviderError('元宝未返回会话 id', { status: 502, channel: 'yuanbao' });
    const chatResp = await this.fetch(`${BASE}/api/chat/${cid}`, {
      method: 'POST', signal,
      headers: { 'Content-Type': 'application/json', 'Cookie': cookie, 'User-Agent': account?.profile?.ua || UA, 'Referer': `${BASE}/chat/`, ...(signer ? signer.sign() : {}) },
      body: JSON.stringify({ content: prompt, model: 'hunyuan_omnipotent_hy4', image, intent: 'image_edit' }),
    });
    if (!chatResp.ok) throw new ProviderError(`元宝图生图 HTTP ${chatResp.status}`, { status: chatResp.status, channel: 'yuanbao' });
    yield* this._parseYuanbaoSSE(await chatResp.text(), onEvent);
  }

  async quota({ account }) {
    return quotaSnapshot({
      channel: 'yuanbao', accountId: account?.id, supported: false,
      note: '元宝网页版免费额度；生图一次约 4 张单独计数；上游无额度查询接口',
    });
  }
}
