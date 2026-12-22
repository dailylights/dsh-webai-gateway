/**
 * Kimi（www.kimi.com）网页版适配器
 * ---------------------------------------------------------------------------
 * 实测协议（2026-10，来源 webai2api / chopper1026-kimi2api）：
 *   - POST https://www.kimi.com/apiv2/kimi.gateway.chat.v1.ChatService/Chat
 *   - Content-Type/Accept = application/connect+json, Connect-Protocol-Version: 1
 *   - 请求体 = 5 字节帧头（1B flags=0 + 4B 大端长度）+ JSON
 *   - 响应 = Connect 流，逐帧 [1B flags | 4B len | payload]，flags&1 表 gzip
 *   - 事件 op=set/append，mask 以 .content 结尾为正文增量
 *   - 鉴权：Authorization: Bearer <kimi-auth>（cookie kimi-auth 的值）
 * 模型选择器 = (内部 model id, scenario)；k3/k2.8 是 agent 类用 OK_COMPUTER。
 */

import zlib from 'node:zlib';
import { BaseProvider, ProviderError, quotaSnapshot, CAP } from './base.mjs';

const API_PATH = '/apiv2/kimi.gateway.chat.v1.ChatService/Chat';
const BASE = 'https://www.kimi.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36';
const SCENARIO_CHAT = 'SCENARIO_CHAT';
const SCENARIO_AGENT = 'SCENARIO_OK_COMPUTER';

const MODELS = [
  { id: 'kimi/k2', name: 'K2' },
  { id: 'kimi/k2.5', name: 'K2.5' },
  { id: 'kimi/k3', name: 'K3(Agent)' },
  { id: 'kimi/vision', name: '识图' },
];

/** 对外模型 → 候选（前者 invalid_argument 自动降级） */
function candidatesFor(model) {
  if (model === 'kimi/k3') return [['k3-agent', SCENARIO_AGENT], ['k2d6-chat', SCENARIO_CHAT]];
  if (model === 'kimi/k2.5') return [['k2d5-chat', SCENARIO_CHAT], ['k2d6-chat', SCENARIO_CHAT]];
  return [['k2d6-chat', SCENARIO_CHAT]];
}

/** 组装单帧 Connect 请求（可单测） */
export function connectFrame(payload) {
  const head = Buffer.alloc(5);
  head.writeUInt8(0, 0);
  head.writeUInt32BE(payload.length, 1);
  return Buffer.concat([head, Buffer.from(payload)]);
}

/**
 * 解析 Connect 流为事件数组（可单测）。
 * 帧格式：[1B flags | 4B 大端长度 | payload]；flags & 0x01 表示 gzip 压缩。
 */
export function parseConnectFrames(buf) {
  const out = [];
  let off = 0;
  while (off + 5 <= buf.length) {
    const flag = buf[off];
    const len = buf.readUInt32BE(off + 1);
    off += 5;
    if (off + len > buf.length) break;
    let payload = buf.subarray(off, off + len);
    off += len;
    if (flag & 0x01) {
      try { payload = zlib.gunzipSync(payload); } catch { continue; }
    }
    out.push({ flags: flag & 0xfe, payload });
  }
  return out;
}

/** 从 Connect 事件的 JSON 提取增量（可单测） */
export function extractKimiDelta(obj) {
  const op = obj?.op;
  const mask = String(obj?.mask || '');
  const value = obj?.value;
  const append = op === 'append' || op === 'set';
  const val = typeof value === 'string' ? value : String(value?.text || value?.content || '');
  const text = append && (mask.endsWith('.content') || mask === 'content') ? val : '';
  const reasoning = append && /reason|think|\.analysis/i.test(mask) ? val : '';
  const isDone = /done|finish|reply_end/i.test(mask) || obj?.end === true || obj?.finish === true;
  return { text, reasoning, isDone };
}

function msgContent(m) {
  const c = m?.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) {
    // 纯文本保持字符串；含图片时保留多模态数组，避免视觉请求丢图
    if (c.some((x) => x?.type === 'image_url' || x?.type === 'image')) return c;
    return c.filter((x) => x?.type === 'text').map((x) => x.text || '').join('');
  }
  return '';
}

function buildBody(messages, model, scenario, search) {
  return {
    model,
    scenario,
    messages: (messages || []).map((m) => ({ role: m.role, content: msgContent(m) })),
    stream: true,
    ...(search ? { search: true } : {}),
  };
}

export class KimiProvider extends BaseProvider {
  constructor(base = BASE, fetchImpl = fetch) {
    super({ id: 'kimi', name: 'Kimi', capabilities: [CAP.CHAT, CAP.REASONING, CAP.SEARCH, CAP.VISION], models: MODELS });
    this.base = base.replace(/\/$/, '');
    this.fetch = fetchImpl;
  }

  /** 异步生成器：统一 chunk 事件 */
  async *chat({ model, messages, account, search = false, signal, onEvent }) {
    const token = account?.token || '';
    if (!token) throw new ProviderError('Kimi 缺少凭证（kimi-auth / Bearer token）', { status: 401, channel: 'kimi' });
    let lastErr;
    for (const [internalModel, scenario] of candidatesFor(model)) {
      try {
        const body = Buffer.from(JSON.stringify(buildBody(messages, internalModel, scenario, search)), 'utf8');
        const resp = await this.fetch(`${this.base}${API_PATH}`, {
          method: 'POST',
          signal,
          headers: {
            'Content-Type': 'application/connect+json',
            'Accept': 'application/connect+json',
            'Connect-Protocol-Version': '1',
            'Accept-Encoding': 'identity',
            'Authorization': `Bearer ${token}`,
            'Origin': 'https://www.kimi.com',
            'Referer': 'https://www.kimi.com/',
            'User-Agent': account?.profile?.ua || UA,
            'X-Device-Model': account?.profile?.deviceModel || 'Windows',
          },
          body: connectFrame(body),
        });
        if (!resp.ok) {
          const e = new ProviderError(`Kimi HTTP ${resp.status}`, { status: resp.status, channel: 'kimi' });
          if (resp.status === 401 || resp.status === 403) throw e;
          lastErr = e;
          continue;
        }
        yield* this._stream(await resp.arrayBuffer(), onEvent);
        return;
      } catch (e) {
        if (e?.status === 401 || e?.status === 403) throw e;
        lastErr = e;
      }
    }
    throw lastErr || new ProviderError('Kimi 请求失败', { status: 502, channel: 'kimi' });
  }

  async *_stream(buf, onEvent) {
    for (const frame of parseConnectFrames(Buffer.from(buf))) {
      let obj;
      try { obj = JSON.parse(frame.payload.toString('utf8')); } catch { continue; }
      const d = extractKimiDelta(obj);
      if (d.text) { const ev = { type: 'delta', text: d.text }; onEvent?.(ev); yield ev; }
      if (d.reasoning) { const ev = { type: 'reason', text: d.reasoning }; onEvent?.(ev); yield ev; }
      if (d.isDone) break;
    }
    const ev = { type: 'done', reason: 'stop' }; onEvent?.(ev); yield ev;
  }

  async quota({ account }) {
    return quotaSnapshot({
      channel: 'kimi', accountId: account?.id, supported: true, limited: false,
      note: 'Kimi 会员/探索额度由服务端控制；本插件用本地用量展示，精确余量上游不提供',
    });
  }
}
