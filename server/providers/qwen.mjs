/**
 * 通义千问 chat.qwen.ai 网页版适配器
 * ---------------------------------------------------------------------------
 * 实测协议（2026-10，来源 webai2api/adapters/qwen）：
 *   - POST https://chat.qwen.ai/api/v2/chat/completions?chat_id=<会话id>
 *   - Authorization: Bearer <access_token>；Cookie 辅助
 *   - 请求体：{ model, messages, stream:true, chat_id, incremental_output:true, web_search? }
 *   - 响应：SSE，data: { choices:[{ delta:{ content, reasoning_content } }] }（OpenAI chunk 形态）
 *   - 外层信封：{ success:true/false, data:{...} }（部分端点）
 *   - 会话：chat_id 复用（OpenWebUI 服务端存历史）
 *   - 刷新 token：GET /api/v2/auths/refresh（cookie 鉴权）
 *   - 生图：qwen image 模型走 /api/v2/chat/completions，返回图片 URL
 */

import { BaseProvider, ProviderError, quotaSnapshot, CAP } from './base.mjs';

const BASE = 'https://chat.qwen.ai';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36';

const MODELS = [
  { id: 'qwen/plus', name: 'Plus' },
  { id: 'qwen/max', name: 'Max' },
  { id: 'qwen/omni', name: 'Omni(视觉)' },
  { id: 'qwen/image', name: '文生图' },
  { id: 'qwen/image-edit', name: '图生图' },
];

/** 对外模型 → 上游 model 名 */
function upstreamModel(model) {
  const map = {
    'qwen/plus': 'qwen3-plus',
    'qwen/max': 'qwen3-max',
    'qwen/omni': 'qwen3-omni-flash',
    'qwen/image': 'qwen-image',
    'qwen/image-edit': 'qwen-image-edit-plus',
  };
  return map[model] || 'qwen3-max';
}

/** 从千问生图/编辑响应中提取图片 URL（兼容 OpenAI data 与正文 markdown/纯 URL） */
export function extractQwenImages(raw, fallbackText = '') {
  const urls = new Set();
  try {
    const obj = JSON.parse(raw);
    for (const x of (obj?.data || obj?.images || obj?.output?.choices?.[0]?.message?.content || [])) {
      const u = typeof x === 'string' ? x : (x?.url || x?.image || (x?.b64_json ? 'data:image/png;base64,' + x.b64_json : ''));
      if (u) urls.add(u);
    }
    const text = obj?.choices?.[0]?.message?.content || '';
    if (typeof text === 'string') for (const m of text.matchAll(/https?:\/\/[^\s"'<>)]+\.(?:png|jpg|jpeg|webp)/gi)) urls.add(m[0]);
  } catch {}
  for (const m of String(fallbackText || raw).matchAll(/https?:\/\/[^\s"'<>)]+\.(?:png|jpg|jpeg|webp)/gi)) urls.add(m[0]);
  return [...urls];
}

/** 解析 OpenWebUI SSE 的一个 data 事件为增量（可单测） */
export function parseQwenChunk(obj) {
  const choices = obj?.choices;
  if (!Array.isArray(choices) || !choices.length) {
    // 信封形态：{success, data:{...}}
    if (obj?.data?.choices) return parseQwenChunk(obj.data);
    return { text: '', reasoning: '', done: false, usage: null };
  }
  const delta = choices[0]?.delta || {};
  const content = delta.content;
  const text = typeof content === 'string' ? content : Array.isArray(content)
    ? content.map((c) => c?.text || '').join('') : '';
  const reasoning = delta.reasoning_content || delta.reasoning || '';
  const finish = choices[0]?.finish_reason;
  const usage = obj.usage || null;
  return { text: String(text || ''), reasoning: String(reasoning || ''), done: !!finish, usage };
}

/** 从完整 SSE 文本提取所有增量（可单测） */
export function parseQwenSSE(sseText) {
  const events = [];
  for (const line of String(sseText).split('\n')) {
    const t = line.trim();
    if (!t.startsWith('data:')) continue;
    const data = t.slice(5).trim();
    if (!data || data === '[DONE]') continue;
    try { events.push(parseQwenChunk(JSON.parse(data))); } catch { /* 跳过坏帧 */ }
  }
  return events;
}

function msgContent(m) {
  const c = m?.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((x) => x?.type === 'text' ? x.text : (x?.type === 'image_url' ? `[图片:${x.image_url?.url || ''}]` : '')).join('');
  return '';
}

export class QwenProvider extends BaseProvider {
  constructor(base = BASE, fetchImpl = fetch) {
    super({ id: 'qwen', name: '千问', capabilities: [CAP.CHAT, CAP.REASONING, CAP.SEARCH, CAP.VISION, CAP.IMAGE_GEN, CAP.IMAGE_EDIT], models: MODELS });
    this.base = base.replace(/\/$/, '');
    this.fetch = fetchImpl;
    this._chatIds = new Map(); // convKey -> chat_id（会话复用）
  }

  async *chat({ model, messages, account, search = false, convKey, signal, onEvent }) {
    const token = account?.token || '';
    if (!token) throw new ProviderError('千问缺少凭证（access_token）', { status: 401, channel: 'qwen' });
    const chatId = this._chatIds.get(convKey) || '';
    const body = {
      model: upstreamModel(model),
      messages: (messages || []).map((m) => ({ role: m.role, content: msgContent(m) })),
      stream: true,
      chat_id: chatId,
      incremental_output: true,
      ...(search ? { web_search: 'auto' } : {}),
    };
    const resp = await this.fetch(`${this.base}/api/v2/chat/completions?chat_id=${encodeURIComponent(chatId)}`, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
        'Origin': 'https://chat.qwen.ai',
        'Referer': 'https://chat.qwen.ai/',
        'User-Agent': account?.profile?.ua || UA,
        ...(account?.cookie ? { Cookie: account.cookie } : {}),
      },
      body: JSON.stringify(body),
    });
    if (!resp.ok) throw new ProviderError(`千问 HTTP ${resp.status}`, { status: resp.status, channel: 'qwen' });
    // 尝试从响应头/体里捕获 chat_id 供后续复用（OpenWebUI 常在首帧里给）
    yield* this._stream(resp, convKey, onEvent);
    return;
  }

  async *_stream(resp, convKey, onEvent) {
    const text = await resp.text();
    const newChatId = resp.headers?.get?.('x-chat-id') || '';
    if (newChatId && convKey) this._chatIds.set(convKey, newChatId);
    for (const ev of parseQwenSSE(text)) {
      if (ev.text) { const e = { type: 'delta', text: ev.text }; onEvent?.(e); yield e; }
      if (ev.reasoning) { const e = { type: 'reason', text: ev.reasoning }; onEvent?.(e); yield e; }
      if (ev.usage) { const e = { type: 'usage', prompt: ev.usage.prompt_tokens || 0, completion: ev.usage.completion_tokens || 0 }; onEvent?.(e); yield e; }
    }
    const ev = { type: 'done', reason: 'stop' }; onEvent?.(ev); yield ev;
  }

  /** 生图：千问走 chat 端点传 image 模型，解析返回的图片 URL；带参考图时自动走图生图 */
  async *imageGen({ prompt, account, size, image, signal, onEvent }) {
    if (image) { yield* this.imageEdit({ image, prompt, account, size, signal, onEvent }); return; }
    const token = account?.token || '';
    if (!token) throw new ProviderError('千问缺少凭证', { status: 401, channel: 'qwen' });
    const body = {
      model: 'qwen-image',
      messages: [{ role: 'user', content: prompt }],
      stream: false,
      ...(size ? { size } : {}),
    };
    const resp = await this.fetch(`${this.base}/api/v2/chat/completions`, {
      method: 'POST', signal,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
        'Origin': 'https://chat.qwen.ai', 'Referer': 'https://chat.qwen.ai/',
      },
      body: JSON.stringify(body),
    });
    if (!resp.ok) throw new ProviderError(`千问生图 HTTP ${resp.status}`, { status: resp.status, channel: 'qwen' });
    const raw = await resp.text();
    const urls = extractQwenImages(raw);
    if (!urls.length) throw new ProviderError('千问未返回图片 URL（可能额度不足或意图未命中生图）', { status: 502, channel: 'qwen' });
    for (const url of urls) { const ev = { type: 'image', url }; onEvent?.(ev); yield ev; }
    const ev = { type: 'done', reason: 'stop' }; onEvent?.(ev); yield ev;
  }

  /** 图生图 / 图像编辑：qwen-image-edit-plus 多模态 messages（文本 + 参考图） */
  async *imageEdit({ image, prompt, account, size, signal, onEvent }) {
    const token = account?.token || '';
    if (!token) throw new ProviderError('千问缺少凭证', { status: 401, channel: 'qwen' });
    if (!image) throw new ProviderError('千问图生图缺少参考图 image', { status: 400, channel: 'qwen' });
    const headers = {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${token}`,
      'Origin': 'https://chat.qwen.ai', 'Referer': 'https://chat.qwen.ai/',
    };
    let resp = await this.fetch(`${this.base}/api/v2/chat/completions`, {
      method: 'POST', signal, headers,
      body: JSON.stringify({
        model: 'qwen-image-edit-plus',
        messages: [{ role: 'user', content: [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: image } }] }],
        stream: false,
        ...(size ? { size } : {}),
      }),
    });
    if (resp.status === 404 || resp.status === 405) {
      resp = await this.fetch(`${this.base}/api/v2/images/generations`, {
        method: 'POST', signal, headers,
        body: JSON.stringify({ model: 'qwen-image-edit-plus', prompt, image, ...(size ? { size } : {}) }),
      });
    }
    if (!resp.ok) throw new ProviderError(`千问图生图 HTTP ${resp.status}`, { status: resp.status, channel: 'qwen' });
    const raw = await resp.text();
    const urls = extractQwenImages(raw);
    if (!urls.length) throw new ProviderError('千问未返回编辑后的图片', { status: 502, channel: 'qwen' });
    for (const url of urls) { const ev = { type: 'image', url }; onEvent?.(ev); yield ev; }
    const ev = { type: 'done', reason: 'stop' }; onEvent?.(ev); yield ev;
  }

  async quota({ account }) {
    // 千问 chat_odps.total_usage 在响应里可解析，这里做占位快照；精确余量由 server 层累计填充。
    return quotaSnapshot({
      channel: 'qwen', accountId: account?.id, supported: true, limited: false,
      note: '千问登录态响应含 usage；本插件累计本地用量，上游无精确「剩余条数」接口',
    });
  }
}
