/**
 * v4.0 OpenAI Responses API 兼容层
 * ===========================================================================
 * 对外提供 POST /v1/responses（及 /responses）：
 *   - 接收 Responses 格式（input / instructions / previous_response_id / tools / stream）；
 *   - 内部翻译成 /v1/chat/completions 回环调用（与 Anthropic bridge 共享「内部回环 + 协议翻译」框架）；
 *   - 响应翻译回 Responses 对象或 SSE 事件（response.created / output_text.delta / completed）；
 *   - previous_response_id 映射到本地 responses-map.json 的历史快照，实现「续聊不丢上下文」。
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { STATE_DIR } from './config.mjs';

const MAP_FILE = path.join(STATE_DIR, 'responses-map.json');
const MAX_MAP = 100;

function loadMap() {
  try {
    const doc = JSON.parse(fs.readFileSync(MAP_FILE, 'utf8'));
    return doc && typeof doc === 'object' && !Array.isArray(doc) ? doc : {};
  } catch { return {}; }
}
function saveMap(doc) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    const keys = Object.keys(doc);
    if (keys.length > MAX_MAP) {
      keys.sort((a, b) => (doc[a].createdAt || 0) - (doc[b].createdAt || 0));
      for (const k of keys.slice(0, keys.length - MAX_MAP)) delete doc[k];
    }
    const tmp = MAP_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(doc), { mode: 0o600 });
    fs.renameSync(tmp, MAP_FILE);
  } catch {}
}

const genId = (prefix) => prefix + crypto.randomBytes(8).toString('hex');
const nowSec = () => Math.floor(Date.now() / 1000);

async function readJson(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

/** Responses content parts → chat messages content */
function toChatContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return String(content ?? '');
  const parts = [];
  for (const p of content) {
    if (!p) continue;
    if (typeof p === 'string') { parts.push({ type: 'text', text: p }); continue; }
    if (p.type === 'input_text' || p.type === 'text' || p.type === 'output_text') parts.push({ type: 'text', text: String(p.text || '') });
    else if (p.type === 'input_image' || p.type === 'image_url') {
      const url = typeof p.image_url === 'string' ? p.image_url : (p.image_url?.url || p.url || '');
      if (url) parts.push({ type: 'image_url', image_url: { url } });
    }
  }
  if (parts.length === 1 && parts[0].type === 'text') return parts[0].text;
  return parts;
}

/** 把 Responses 请求体转成 chat messages（含 instructions 与 input） */
export function buildMessages(body = {}) {
  const msgs = [];
  if (body.instructions) msgs.push({ role: 'system', content: String(body.instructions) });
  const input = body.input;
  if (typeof input === 'string') {
    msgs.push({ role: 'user', content: input });
  } else if (Array.isArray(input)) {
    for (const it of input) {
      if (!it) continue;
      if (typeof it === 'string') { msgs.push({ role: 'user', content: it }); continue; }
      if (it.type === 'function_call_output') {
        msgs.push({ role: 'tool', tool_call_id: it.call_id || it.id || 'call', content: typeof it.output === 'string' ? it.output : JSON.stringify(it.output ?? '') });
        continue;
      }
      if (it.type === 'function_call') {
        msgs.push({
          role: 'assistant', content: null,
          tool_calls: [{ id: it.call_id || it.id || genId('call_'), type: 'function', function: { name: it.name || '', arguments: typeof it.arguments === 'string' ? it.arguments : JSON.stringify(it.arguments || {}) } }],
        });
        continue;
      }
      // message（带 role）或简写 { role, content }
      const role = it.role || (it.type === 'message' ? 'user' : '');
      if (role) msgs.push({ role, content: toChatContent(it.content) });
    }
  }
  return msgs;
}

/** Responses tools → chat tools */
export function toChatTools(tools) {
  if (!Array.isArray(tools)) return undefined;
  const out = [];
  for (const t of tools) {
    if (!t) continue;
    if (t.type === 'function' && t.function) { out.push(t); continue; }
    if (t.type === 'function' && t.name) {
      out.push({ type: 'function', function: { name: t.name, description: t.description || '', parameters: t.parameters || { type: 'object', properties: {} } } });
    }
  }
  return out.length ? out : undefined;
}

function usageOf(u = {}) {
  return {
    input_tokens: Number(u.prompt_tokens) || 0,
    output_tokens: Number(u.completion_tokens) || 0,
    total_tokens: Number(u.total_tokens) || 0,
  };
}

function responsesError(data, fallbackStatus) {
  const upstream = data?.error && typeof data.error === 'object' ? data.error : {};
  return {
    message: upstream.message || ('内部调用 HTTP ' + fallbackStatus),
    type: upstream.type || 'server_error',
    ...(upstream.code !== undefined ? { code: upstream.code } : {}),
    ...(upstream.param !== undefined ? { param: upstream.param } : {}),
    ...(upstream.request_id !== undefined ? { request_id: upstream.request_id } : {}),
    ...(upstream.retry_after !== undefined ? { retry_after: upstream.retry_after } : {}),
  };
}

function buildResponseObj({ id, model, text, usage, prevId, toolCalls }) {
  const output = [];
  if (text || !toolCalls || !toolCalls.length) {
    output.push({
      id: genId('msg_'), type: 'message', status: 'completed', role: 'assistant',
      content: [{ type: 'output_text', text: text || '', annotations: [] }],
    });
  }
  for (const tc of toolCalls || []) {
    output.push({ type: 'function_call', id: genId('fc_'), call_id: tc.id, name: tc.function?.name || '', arguments: tc.function?.arguments || '', status: 'completed' });
  }
  return {
    id,
    object: 'response',
    created_at: nowSec(),
    status: 'completed',
    model,
    output,
    output_text: text || '',
    usage,
    previous_response_id: prevId || null,
  };
}

/**
 * 处理 /v1/responses 请求。
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {{port:number, log?:Function, fetchImpl?:Function}} opts port = 内部 chat completions 端口
 */
export async function handleResponses(req, res, { port, log = () => {}, fetchImpl = fetch } = {}) {
  let body;
  try { body = await readJson(req); } catch { return json(res, 400, { error: { message: 'invalid JSON body', type: 'invalid_request_error' } }); }

  const map = loadMap();
  const prevId = typeof body.previous_response_id === 'string' ? body.previous_response_id : '';
  const prev = prevId ? map[prevId] : null;
  const inputMsgs = buildMessages(body);
  const history = prev && Array.isArray(prev.messages) ? prev.messages : [];
  // instructions 始终置顶（续聊时也作为新的 system 指令，不插到历史中间）
  const sysMsg = inputMsgs[0] && inputMsgs[0].role === 'system' ? inputMsgs.shift() : null;
  const messages = sysMsg ? [sysMsg, ...history, ...inputMsgs] : [...history, ...inputMsgs];
  if (!messages.length) return json(res, 400, { error: { message: 'input 为空', type: 'invalid_request_error' } });
  const model = String(body.model || (prev && prev.model) || 'auto');
  const stream = body.stream === true;
  const chatBody = { model, messages, stream };
  const tools = toChatTools(body.tools);
  if (tools) chatBody.tools = tools;
  if (body.temperature != null) chatBody.temperature = body.temperature;
  if (body.max_output_tokens != null) chatBody.max_tokens = body.max_output_tokens;

  const callChat = async () => {
    const headers = { 'content-type': 'application/json' };
    if (req && req._requestId) headers['x-dsw-request-id'] = req._requestId;
    return fetchImpl(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: 'POST', headers, body: JSON.stringify(chatBody), signal: AbortSignal.timeout(180000),
    });
  };

  const respId = genId('resp_');
  const remember = (assistantText, toolCalls) => {
    const full = [...messages];
    const assistant = { role: 'assistant', content: assistantText || (toolCalls && toolCalls.length ? null : '') };
    if (toolCalls && toolCalls.length) assistant.tool_calls = toolCalls;
    full.push(assistant);
    map[respId] = { id: respId, model, messages: full, createdAt: Date.now(), previous_response_id: prevId || null };
    saveMap(map);
  };

  if (!stream) {
    let resp;
    try { resp = await callChat(); } catch (e) { return json(res, 502, { error: { message: '内部调用失败：' + String(e?.message || e), type: 'server_error' } }); }
    const data = await resp.json().catch(() => null);
    if (!resp.ok || !data) {
      const st = resp.status || 502;
      return json(res, st, { error: responsesError(data, st) });
    }
    const msg = data.choices?.[0]?.message || {};
    const text = typeof msg.content === 'string' ? msg.content : '';
    if (data.error) return json(res, 502, { error: data.error });
    remember(text, msg.tool_calls);
    return json(res, 200, buildResponseObj({ id: respId, model, text, usage: usageOf(data.usage), prevId, toolCalls: msg.tool_calls }));
  }

  // ---- streaming ----
  let resp;
  try { resp = await callChat(); } catch (e) { return json(res, 502, { error: { message: '内部调用失败：' + String(e?.message || e), type: 'server_error' } }); }
  if (!resp.ok || !resp.body) {
    const data = await resp.json().catch(() => null);
    return json(res, resp.status || 502, { error: responsesError(data, resp.status || 502) });
  }
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  const sendEvent = (event, obj) => {
    if (res.writableEnded) return;
    res.write(`event: ${event}\n`);
    res.write(`data: ${JSON.stringify({ type: event, ...obj })}\n\n`);
  };
  const createdResp = { id: respId, object: 'response', created_at: nowSec(), status: 'in_progress', model, output: [], previous_response_id: prevId || null };
  sendEvent('response.created', { response: createdResp });

  let text = '';
  let usage = { input_tokens: 0, output_tokens: 0, total_tokens: 0 };
  let buffer = '';
  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let toolCalls = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        let chunk;
        try { chunk = JSON.parse(payload); } catch { continue; }
        if (chunk.error) throw new Error(chunk.error.message || 'upstream error');
        const choice = chunk.choices && chunk.choices[0];
        if (choice?.delta?.content) {
          text += choice.delta.content;
          sendEvent('response.output_text.delta', { item_id: 'msg_' + respId, output_index: 0, content_index: 0, delta: choice.delta.content });
        }
        if (choice?.delta?.tool_calls) {
          for (const tc of choice.delta.tool_calls) {
            const i = Number(tc.index) || 0;
            toolCalls[i] = toolCalls[i] || { id: tc.id || genId('call_'), type: 'function', function: { name: '', arguments: '' } };
            if (tc.id) toolCalls[i].id = tc.id;
            if (tc.function?.name) toolCalls[i].function.name += tc.function.name;
            if (tc.function?.arguments) toolCalls[i].function.arguments += tc.function.arguments;
          }
        }
        if (chunk.usage) usage = usageOf(chunk.usage);
      }
    }
  } catch (e) {
    sendEvent('response.failed', { response: { ...createdResp, status: 'failed', error: { message: String(e?.message || e) } } });
    res.write('data: [DONE]\n\n');
    return res.end();
  }
  toolCalls = toolCalls.filter(Boolean);
  const finalResp = buildResponseObj({ id: respId, model, text, usage, prevId, toolCalls });
  sendEvent('response.output_text.done', { item_id: 'msg_' + respId, output_index: 0, content_index: 0, text });
  sendEvent('response.completed', { response: finalResp });
  res.write('data: [DONE]\n\n');
  remember(text, toolCalls);
  return res.end();
}

function json(res, status, obj) {
  const buf = Buffer.from(JSON.stringify(obj));
  if (!res.headersSent) res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': buf.length });
  res.end(buf);
}
