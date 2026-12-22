/**
 * 豆包 doubao.com 网页版适配器
 * ---------------------------------------------------------------------------
 * 豆包签名（a_bogus / msToken）由字节前端 JS hook window.fetch 注入，
 * 纯 HTTP 逆向极易失效。因此本适配器采用双模：
 *
 *   模式 A · bridge（推荐）：调用用户自部署的 doubao-free-api（标准 OpenAI 端点），
 *     如 SoccerClub/doubao2api 或 wangchuxiaoji-oss/doubao2api。稳定、协议变化由上游项目维护。
 *     通过 config.doubaoBridgeUrl 配置（如 http://127.0.0.1:9090/v1）。
 *   模式 B · direct（降级）：直连网页 /chat/ 的 SSE 端点，依赖 sessionid + msToken，
 *     上游签名失效时会返回 403（触发账号冷却），此时提示用户改用 bridge 模式。
 *
 * 两种模式对上层产出统一的 chunk 事件；生图/图生图优先走 bridge 的
 * /v1/images/generations 或 /v1/images/edits（Seedream 支持参考图与联网生图）。
 * 联网搜索：bridge 传 web_search_options（火山方舟 OpenAI 兼容）与 web_search（doubao2api 兼容）。
 */

import { BaseProvider, ProviderError, quotaSnapshot, CAP } from './base.mjs';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36';

const MODELS = [
  { id: 'doubao/chat', name: '对话' },
  { id: 'doubao/thinking', name: '思考' },
  { id: 'doubao/expert', name: '专家' },
  { id: 'doubao/search', name: '联网搜索' },
  { id: 'doubao/seedream', name: '文生图(Seedream)' },
  { id: 'doubao/seedream-edit', name: '图生图(Seedream)' },
];

/** 从 OpenAI Images 响应中抽取 URL / b64_json（可单测） */
export function extractDoubaoImages(data) {
  const list = Array.isArray(data?.data) ? data.data : Array.isArray(data?.images) ? data.images : [];
  return list.map((x) => (typeof x === 'string' ? x : (x?.url || (x?.b64_json ? 'data:image/png;base64,' + x.b64_json : '')))).filter(Boolean);
}

function upstreamModel(model) {
  if (model === 'doubao/thinking') return 'doubao-think';
  if (model === 'doubao/expert') return 'doubao-expert';
  return 'doubao';
}

/** 解析 OpenAI 形态 SSE chunk（bridge 与 direct 都复用，可单测） */
export function parseDoubaoChunk(obj) {
  const delta = obj?.choices?.[0]?.delta || {};
  const reasoning = delta.reasoning_content || '';
  return {
    text: String(delta.content || ''),
    reasoning: String(reasoning || ''),
    done: !!obj?.choices?.[0]?.finish_reason,
  };
}

export function parseDoubaoSSE(sseText) {
  const out = [];
  for (const line of String(sseText).split('\n')) {
    const t = line.trim();
    if (!t.startsWith('data:')) continue;
    const data = t.slice(5).trim();
    if (!data || data === '[DONE]') continue;
    try { out.push(parseDoubaoChunk(JSON.parse(data))); } catch { /* skip */ }
  }
  return out;
}

export class DoubaoProvider extends BaseProvider {
  constructor({ bridgeUrl = '', fetchImpl = fetch } = {}) {
    super({ id: 'doubao', name: '豆包', capabilities: [CAP.CHAT, CAP.REASONING, CAP.SEARCH, CAP.VISION, CAP.IMAGE_GEN, CAP.IMAGE_EDIT], models: MODELS });
    this.bridgeUrl = (bridgeUrl || '').replace(/\/$/, '');
    this.fetch = fetchImpl;
  }

  get mode() { return this.bridgeUrl ? 'bridge' : 'direct'; }

  async *chat({ model, messages, account, search = false, signal, onEvent }) {
    const token = account?.token || '';
    if (!token) throw new ProviderError('豆包缺少凭证（sessionid / bridge token）', { status: 401, channel: 'doubao' });
    if (this.bridgeUrl) { yield* this._chatViaBridge({ model, messages, token, search, signal, onEvent }); return; }
    yield* this._chatDirect({ model, messages, account, token, search, signal, onEvent });
  }

  async *_chatViaBridge({ model, messages, token, search = false, signal, onEvent }) {
    const resp = await this.fetch(`${this.bridgeUrl}/chat/completions`, {
      method: 'POST', signal,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
      },
      body: JSON.stringify({
        model: upstreamModel(model),
        messages,
        stream: true,
        ...(search ? { web_search_options: {}, web_search: true } : {}),
      }),
    });
    if (!resp.ok) throw new ProviderError(`豆包 bridge HTTP ${resp.status}`, { status: resp.status, channel: 'doubao' });
    yield* this._stream(await resp.text(), onEvent);
  }

  async *_chatDirect({ model, messages, account, token, search = false, signal, onEvent }) {
    // 直连网页端：sso 通过 sessionid cookie；此处给出骨架，签名失效时以 403 让账号池冷却。
    const cookie = account?.cookie || `sessionid=${token}`;
    const body = {
      messages: messages.map((m) => ({ role: m.role, content: m.content })),
      model: upstreamModel(model),
      ...(search ? { web_search: true } : {}),
    };
    const resp = await this.fetch('https://www.doubao.com/chat/', {
      method: 'POST', signal,
      headers: {
        'Content-Type': 'application/json',
        'Cookie': cookie,
        'User-Agent': account?.profile?.ua || UA,
        'Referer': 'https://www.doubao.com/chat/',
      },
      body: JSON.stringify(body),
    });
    if (!resp.ok) {
      const hint = resp.status === 403 ? '（豆包网页签名失效，请部署 doubao2api bridge 并配置 doubaoBridgeUrl）' : '';
      throw new ProviderError(`豆包直连 HTTP ${resp.status}${hint}`, { status: resp.status, channel: 'doubao' });
    }
    yield* this._stream(await resp.text(), onEvent);
  }

  async *_stream(text, onEvent) {
    for (const ev of parseDoubaoSSE(text)) {
      if (ev.text) { const e = { type: 'delta', text: ev.text }; onEvent?.(e); yield e; }
      if (ev.reasoning) { const e = { type: 'reason', text: ev.reasoning }; onEvent?.(e); yield e; }
    }
    const ev = { type: 'done', reason: 'stop' }; onEvent?.(ev); yield ev;
  }

  async *imageGen({ prompt, account, size, image, search = false, signal, onEvent }) {
    const token = account?.token || '';
    if (!token) throw new ProviderError('豆包缺少凭证', { status: 401, channel: 'doubao' });
    if (!this.bridgeUrl) {
      throw new ProviderError('豆包生图需要 bridge 模式（部署 doubao2api 并配置 doubaoBridgeUrl）', { status: 501, channel: 'doubao' });
    }
    // 带参考图时直接走图生图通道（Seedream 图生图 / 图编辑）
    if (image) { yield* this.imageEdit({ image, prompt, account, size, search, signal, onEvent }); return; }
    const resp = await this.fetch(`${this.bridgeUrl}/images/generations`, {
      method: 'POST', signal,
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
      body: JSON.stringify({
        prompt, n: 1,
        ...(size ? { size } : {}),
        // Seedream 5.0 lite 支持联网搜索辅助生图（tools.web_search），仅显式开启时透传
        ...(search ? { tools: [{ type: 'web_search' }], web_search: true } : {}),
      }),
    });
    if (!resp.ok) throw new ProviderError(`豆包生图 HTTP ${resp.status}`, { status: resp.status, channel: 'doubao' });
    let data;
    try { data = await resp.json(); } catch { throw new ProviderError('豆包生图返回非 JSON', { status: 502, channel: 'doubao' }); }
    const urls = extractDoubaoImages(data);
    if (!urls.length) throw new ProviderError('豆包未返回图片（可能额度不足）', { status: 502, channel: 'doubao' });
    for (const url of urls) { const ev = { type: 'image', url }; onEvent?.(ev); yield ev; }
    const ev = { type: 'done', reason: 'stop' }; onEvent?.(ev); yield ev;
  }

  /** 图生图 / 参考图编辑：优先 OpenAI 标准 /images/edits，404 时回退 doubao2api 的 /images/generations + image/ref_image_key */
  async *imageEdit({ image, prompt, account, size, search = false, signal, onEvent }) {
    const token = account?.token || '';
    if (!token) throw new ProviderError('豆包缺少凭证', { status: 401, channel: 'doubao' });
    if (!image) throw new ProviderError('豆包图生图缺少参考图 image', { status: 400, channel: 'doubao' });
    if (!this.bridgeUrl) {
      throw new ProviderError('豆包图生图需要 bridge 模式（部署 doubao2api 并配置 doubaoBridgeUrl）', { status: 501, channel: 'doubao' });
    }
    const headers = { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` };
    const body = { prompt, image, n: 1, ...(size ? { size } : {}), ...(search ? { tools: [{ type: 'web_search' }] } : {}) };
    let resp = await this.fetch(`${this.bridgeUrl}/images/edits`, { method: 'POST', signal, headers, body: JSON.stringify(body) });
    if (resp.status === 404 || resp.status === 405) {
      resp = await this.fetch(`${this.bridgeUrl}/images/generations`, {
        method: 'POST', signal, headers,
        body: JSON.stringify({ prompt, n: 1, image, ref_image_key: image, ...(size ? { size } : {}) }),
      });
    }
    if (!resp.ok) throw new ProviderError(`豆包图生图 HTTP ${resp.status}`, { status: resp.status, channel: 'doubao' });
    let data;
    try { data = await resp.json(); } catch { throw new ProviderError('豆包图生图返回非 JSON', { status: 502, channel: 'doubao' }); }
    const urls = extractDoubaoImages(data);
    if (!urls.length) throw new ProviderError('豆包未返回编辑后的图片', { status: 502, channel: 'doubao' });
    for (const url of urls) { const ev = { type: 'image', url }; onEvent?.(ev); yield ev; }
    const ev = { type: 'done', reason: 'stop' }; onEvent?.(ev); yield ev;
  }

  async quota({ account }) {
    return quotaSnapshot({
      channel: 'doubao', accountId: account?.id, supported: false,
      note: '豆包网页版每日免费额度；生图/视频单独计数。bridge 模式可查上游额度（视上游实现）',
    });
  }
}
