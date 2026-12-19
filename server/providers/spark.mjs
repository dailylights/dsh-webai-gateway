/**
 * 讯飞星火 xinghuo.xfyun.cn 网页版适配器
 * ---------------------------------------------------------------------------
 * 实测协议（来源 LLM-Red-Team/spark-free-api）：
 *   - 鉴权：Authorization: Bearer <ssoSessionId>（Cookie 里取，禁用 F12 需 Cookie-Editor）
 *   - 对话：POST https://xinghuo.xfyun.cn/api/v1/chat/completions （类 OpenAI）
 *     或走 /sparkApi 网关；网页版有 v1 会话 + ws 流式两条链路。
 *   - 生图：/api/v1/images/generations 或专门绘图意图
 *   - 图像解析：多模态消息 content 数组带 image
 *   - 智能体：model = botId
 *   - 多账号：Bearer token1,token2,... 逗号分隔由服务端挑选
 *
 * 星火对外没有稳定的公开协议文档，本适配器采用「类 OpenAI 路径 + 宽松解析」策略，
 * 并支持配置 base 覆盖（上游改版时无需改代码）。
 */

import { BaseProvider, ProviderError, quotaSnapshot, CAP } from './base.mjs';

const BASE = 'https://xinghuo.xfyun.cn';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36';

const MODELS = [
  { id: 'spark/chat', name: '对话' },
  { id: 'spark/x2', name: 'X2' },
  { id: 'spark/agent', name: '智能体' },
  { id: 'spark/draw', name: 'AI 绘图' },
  { id: 'spark/vision', name: '图像解析' },
];

function upstreamModel(model) {
  if (model === 'spark/x2') return 'spark-x2';
  if (model === 'spark/agent') return 'spark-agent';
  return 'spark4.0-ultra';
}

/** 宽松解析星火返回：兼容 OpenAI choices 与星火自有 data 信封（可单测） */
export function parseSparkChunk(obj) {
  const choices = obj?.choices;
  if (Array.isArray(choices) && choices.length) {
    const d = choices[0]?.delta || choices[0]?.message || {};
    return {
      text: String(d.content || ''),
      reasoning: String(d.reasoning_content || ''),
      done: !!choices[0]?.finish_reason,
    };
  }
  // 星火信封：{ data: { content:[{text}], status } }
  const d = obj?.data || obj;
  const text = Array.isArray(d?.content)
    ? d.content.map((c) => c?.text || '').join('')
    : String(d?.text || d?.answer || '');
  return { text, reasoning: String(d?.reasoning || ''), done: /done|finish|2|end/i.test(String(d?.status || '')) };
}

export function parseSparkSSE(sseText) {
  const out = [];
  for (const line of String(sseText).split('\n')) {
    const t = line.trim();
    if (!t.startsWith('data:')) continue;
    const data = t.slice(5).trim();
    if (!data || data === '[DONE]') continue;
    try { out.push(parseSparkChunk(JSON.parse(data))); } catch { /* skip */ }
  }
  return out;
}

export class SparkProvider extends BaseProvider {
  constructor(base = BASE, fetchImpl = fetch) {
    super({ id: 'spark', name: '讯飞星火', capabilities: [CAP.CHAT, CAP.REASONING, CAP.SEARCH, CAP.VISION, CAP.IMAGE_GEN], models: MODELS });
    this.base = base.replace(/\/$/, '');
    this.fetch = fetchImpl;
  }

  async *chat({ model, messages, account, search = false, signal, onEvent }) {
    const token = account?.token || '';
    if (!token) throw new ProviderError('星火缺少凭证（ssoSessionId）', { status: 401, channel: 'spark' });
    const body = {
      model: upstreamModel(model),
      messages: (messages || []).map((m) => ({ role: m.role, content: m.content })),
      stream: true,
      ...(search ? { web_search: true } : {}),
    };
    const resp = await this.fetch(`${this.base}/api/v1/chat/completions`, {
      method: 'POST', signal,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
        'Origin': 'https://xinghuo.xfyun.cn',
        'Referer': 'https://xinghuo.xfyun.cn/dialog',
        'User-Agent': account?.profile?.ua || UA,
      },
      body: JSON.stringify(body),
    });
    if (!resp.ok) throw new ProviderError(`星火 HTTP ${resp.status}`, { status: resp.status, channel: 'spark' });
    yield* this._stream(await resp.text(), onEvent);
    return;
  }

  async *_stream(text, onEvent) {
    for (const ev of parseSparkSSE(text)) {
      if (ev.text) { const e = { type: 'delta', text: ev.text }; onEvent?.(e); yield e; }
      if (ev.reasoning) { const e = { type: 'reason', text: ev.reasoning }; onEvent?.(e); yield e; }
    }
    const ev = { type: 'done', reason: 'stop' }; onEvent?.(ev); yield ev;
  }

  async *imageGen({ prompt, account, size, signal, onEvent }) {
    const token = account?.token || '';
    if (!token) throw new ProviderError('星火缺少凭证', { status: 401, channel: 'spark' });
    const resp = await this.fetch(`${this.base}/api/v1/images/generations`, {
      method: 'POST', signal,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
        'Referer': 'https://xinghuo.xfyun.cn/',
      },
      body: JSON.stringify({ prompt, n: 1, ...(size ? { size } : {}) }),
    });
    if (!resp.ok) throw new ProviderError(`星火生图 HTTP ${resp.status}`, { status: resp.status, channel: 'spark' });
    const raw = await resp.text();
    const urls = [...raw.matchAll(/https?:\/\/[^"'\s)]+\.(?:png|jpg|jpeg|webp)/gi)].map((m) => m[0]);
    if (!urls.length) throw new ProviderError('星火未返回图片', { status: 502, channel: 'spark' });
    for (const url of urls) { const ev = { type: 'image', url }; onEvent?.(ev); yield ev; }
    const ev = { type: 'done', reason: 'stop' }; onEvent?.(ev); yield ev;
  }

  async quota({ account }) {
    return quotaSnapshot({
      channel: 'spark', accountId: account?.id, supported: false,
      note: '星火网页版有免费字数/条数限制，上游无额度查询接口；本插件累计本地用量',
    });
  }
}
