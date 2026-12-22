/**
 * 多渠道网关：把 provider 的统一事件流转成 OpenAI 兼容 HTTP 响应。
 * ---------------------------------------------------------------------------
 * 由 server.mjs 在判定请求属于新渠道（或全渠道自动路由）时调用。
 * DeepSeek 原路径（handleChat）完全不动，零回归。
 */

import crypto from 'node:crypto';
import { routeChat, routeImageGen, routeImageEdit } from './providers/manager.mjs';
import { loadConfig } from './config.mjs';
import { createHeartbeat } from './sse-heartbeat.mjs';

const id = () => 'chatcmpl-' + crypto.randomBytes(6).toString('hex');
const created = () => Math.floor(Date.now() / 1000);

function json(res, status, obj) {
  const buf = Buffer.from(JSON.stringify(obj));
  if (!res.headersSent) res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': buf.length });
  res.end(buf);
}

function errMsg(e) {
  return { message: String(e?.message || e), type: e?.status === 401 ? 'invalid_request_error' : 'server_error', code: e?.code || '' };
}

/** 统一 chat → OpenAI SSE / JSON */
export async function handleMultiChat(req, res, { body, channel, model, decision, log }) {
  const messages = body.messages || [];
  const stream = body.stream !== false;
  const rid = id();
  const ts = created();
  let headersSent = false;
  let completed = '';
  let reasoning = '';
  const images = [];
  let usage = null;
  let accountMeta = null;
  let hb = null;
  try {
    res._metric = Object.assign(res._metric || {}, {
      channel,
      model,
      rule: decision?.rule || 'explicit',
      engine: decision?.engine || 'explicit',
      stream,
    });
  } catch {}

  // 非流式也回传路由可观测头（在 json() 写头之前设置）
  try {
    res.setHeader('X-DSV4-Routed-Channel', channel);
    res.setHeader('X-DSV4-Routed-Model', model);
    res.setHeader('X-DSV4-Route-Engine', decision?.engine || 'explicit');
    res.setHeader('X-DSV4-Route-Rule', decision?.rule || 'explicit');
  } catch {}

  const ensureHeaders = () => {
    if (headersSent) return;
    headersSent = true;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'X-DSV4-Routed-Channel': channel,
      'X-DSV4-Routed-Model': model,
      'X-DSV4-Route-Engine': decision?.engine || 'explicit',
      'X-DSV4-Route-Rule': decision?.rule || 'explicit',
      'X-DSV4-Account': accountMeta?.accountId || '',
    });
    // v4.0：流式心跳保活（首个增量发出后开始计时）
    if (!hb) { try { hb = createHeartbeat(res, loadConfig().streamHeartbeatMs); } catch {} }
  };
  const chunk = (delta, finish = null) => {
    if (!stream) return;
    ensureHeaders();
    if (hb) hb.touch();
    res.write(`data: ${JSON.stringify({ id: rid, object: 'chat.completion.chunk', created: ts, model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
  };

  try {
    for await (const ev of routeChat({
      channel, model, messages,
      search: body.search_enabled === true,
      convKey: undefined,
      signal: req.signal,
      log,
    })) {
      switch (ev.type) {
        case 'meta':
          accountMeta = ev;
          try { if (res._metric) res._metric.account = ev.accountLabel || ev.accountId || ''; } catch {}
          break;
        case 'delta':
          completed += ev.text || '';
          chunk({ content: ev.text });
          break;
        case 'reason':
          reasoning += ev.text || '';
          chunk({ reasoning_content: ev.text });
          break;
        case 'image':
          images.push(ev.url);
          // 以 markdown 图片形式并入正文，兼容绝大多数 OpenAI 客户端
          const md = `\n\n![image](${ev.url})\n`;
          completed += md;
          chunk({ content: md });
          break;
        case 'usage':
          usage = { prompt: ev.prompt, completion: ev.completion };
          try { if (res._metric) { res._metric.promptTokens = ev.prompt || 0; res._metric.completionTokens = ev.completion || 0; } } catch {}
          break;
        case 'done':
          break;
        case 'error':
          throw new Error(ev.message || '渠道返回错误');
        default:
          break;
      }
    }
  } catch (e) {
    try { if (res._metric) { res._metric.error = String(e.message || e).slice(0, 160); res._metric.ok = false; } } catch {}
    log?.('[multi] ' + channel + ' 错误：' + String(e.message || e));
    if (!stream) return json(res, e?.status || 502, { error: errMsg(e) });
    if (!headersSent) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' });
      headersSent = true;
    }
    res.write(`data: ${JSON.stringify({ id: rid, object: 'chat.completion.chunk', created: ts, model, choices: [{ index: 0, delta: { content: '[错误] ' + String(e.message || e) }, finish_reason: 'error' }] })}\n\n`);
    res.write('data: [DONE]\n\n');
    if (hb) hb.stop();
    return res.end();
  }

  if (!stream) {
    const msg = { role: 'assistant', content: completed };
    if (reasoning) msg.reasoning_content = reasoning;
    return json(res, 200, {
      id: rid, object: 'chat.completion', created: ts, model,
      choices: [{ index: 0, message: msg, finish_reason: 'stop' }],
      usage: usage ? { prompt_tokens: usage.prompt, completion_tokens: usage.completion, total_tokens: usage.prompt + usage.completion }
        : { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    });
  }
  ensureHeaders();
  chunk({}, 'stop');
  if (usage) {
    res.write(`data: ${JSON.stringify({ id: rid, object: 'chat.completion.chunk', created: ts, model, choices: [], usage: { prompt_tokens: usage.prompt, completion_tokens: usage.completion, total_tokens: usage.prompt + usage.completion } })}\n\n`);
  }
  res.write('data: [DONE]\n\n');
  if (hb) hb.stop();
  res.end();
}

/** 文生图 → OpenAI images 响应（或 SSE 若 stream） */
export async function handleImageGeneration(req, res, { body, channel, model, log }) {
  const prompt = typeof body.prompt === 'string' ? body.prompt : (body.messages?.[0]?.content || '');
  if (!prompt) return json(res, 400, { error: { message: '缺少 prompt', type: 'invalid_request_error' } });
  try { res._metric = Object.assign(res._metric || {}, { channel, model, rule: body.image ? 'image-edit' : 'image', engine: 'explicit' }); } catch {}
  try {
    const urls = [];
    const route = body.image ? routeImageEdit : routeImageGen;
    for await (const ev of route({
      channel, model, prompt, image: body.image, size: body.size, search: body.search === true || body.search_enabled === true,
      signal: req.signal, log,
    })) {
      if (ev.type === 'image') urls.push({ url: ev.url, revised_prompt: prompt });
      if (ev.type === 'error') throw new Error(ev.message);
    }
    if (!urls.length) throw new Error('未生成图片');
    return json(res, 200, { created: created(), data: urls });
  } catch (e) {
    try { if (res._metric) { res._metric.error = String(e.message || e).slice(0, 160); res._metric.ok = false; } } catch {}
    log?.('[image] ' + channel + ' 生图错误：' + String(e.message || e));
    return json(res, e?.status || 502, { error: errMsg(e) });
  }
}

/** OpenAI 兼容 /v1/images/edits：图生图 / 图片编辑 */
export async function handleImageEdit(req, res, { body, channel, model, log }) {
  const prompt = typeof body.prompt === 'string' ? body.prompt : '';
  const image = typeof body.image === 'string' ? body.image : (Array.isArray(body.image) ? body.image.find((x) => typeof x === 'string') : '');
  if (!prompt) return json(res, 400, { error: { message: '缺少 prompt', type: 'invalid_request_error' } });
  if (!image) return json(res, 400, { error: { message: '缺少参考图 image（URL 或 base64 data URI）', type: 'invalid_request_error' } });
  try { res._metric = Object.assign(res._metric || {}, { channel, model, rule: 'image-edit', engine: 'explicit' }); } catch {}
  try {
    const urls = [];
    for await (const ev of routeImageEdit({
      channel, model, prompt, image, size: body.size,
      search: body.search === true || body.search_enabled === true,
      signal: req.signal, log,
    })) {
      if (ev.type === 'image') urls.push({ url: ev.url, revised_prompt: prompt });
      if (ev.type === 'error') throw new Error(ev.message);
    }
    if (!urls.length) throw new Error('未生成编辑后的图片');
    return json(res, 200, { created: created(), data: urls });
  } catch (e) {
    try { if (res._metric) { res._metric.error = String(e.message || e).slice(0, 160); res._metric.ok = false; } } catch {}
    log?.('[image-edit] ' + channel + ' 图生图错误：' + String(e.message || e));
    return json(res, e?.status || 502, { error: errMsg(e) });
  }
}
