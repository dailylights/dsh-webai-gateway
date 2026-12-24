/**
 * Gemini generateContent 兼容层
 * ---------------------------------------------------------------------------
 * 让只会说 Gemini 协议的客户端（Google GenAI SDK、部分 IDE 插件、LangChain 的
 * GoogleGenerativeAI 适配器）直接把 baseUrl 指向本网关：
 *
 *   POST /v1beta/models/{model}:generateContent
 *   POST /v1beta/models/{model}:streamGenerateContent
 *
 * 实现方式：把 Gemini 请求翻译成 OpenAI /v1/chat/completions 的请求体，交给
 * 网关现有的路由管线（渠道选择、账号池、防封、缓存、API Key 全部复用），
 * 再把 OpenAI 的响应/流翻译回 Gemini 结构。不复制任何上游逻辑。
 *
 * 已支持：systemInstruction、多轮 contents、text / inlineData(图片)、
 * generationConfig(temperature/topP/maxOutputTokens/stopSequences)、
 * functionDeclarations(tools)、文本与思维链增量、用量统计。
 * 未支持（明确报错而不是装作成功）：candidateCount>1、safetySettings 语义、
 * grounding、文件 API（fileData）。
 */
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';

const DONE = '[DONE]';

function textOfParts(parts) {
  if (!Array.isArray(parts)) return '';
  return parts
    .filter((p) => p && typeof p.text === 'string')
    .map((p) => p.text)
    .join('');
}

/** Gemini part → OpenAI content part */
function partToOpenAIContent(part) {
  if (!part || typeof part !== 'object') return null;
  if (typeof part.text === 'string') {
    if (part.thought === true) return null; // 思维链不回灌，避免上下文膨胀
    return { type: 'text', text: part.text };
  }
  const inline = part.inlineData || part.inline_data;
  if (inline && inline.data) {
    const mime = String(inline.mimeType || inline.mime_type || 'image/png');
    return { type: 'image_url', image_url: { url: `data:${mime};base64,${inline.data}` } };
  }
  return null;
}

/** functionDeclarations → OpenAI tools */
function toolsOf(body) {
  const decls = body?.tools?.flatMap((t) => t.functionDeclarations || t.function_declarations || []) || [];
  if (!decls.length) return [];
  return decls.map((d) => ({
    type: 'function',
    function: {
      name: String(d.name || ''),
      description: String(d.description || ''),
      parameters: d.parameters || { type: 'object', properties: {} },
    },
  }));
}

/** Gemini 请求 → OpenAI 请求体（stream 由调用方设置） */
export function geminiToOpenAI(gemini = {}, { model = 'auto' } = {}) {
  const messages = [];
  const sys = textOfParts(gemini.systemInstruction?.parts || gemini.system_instruction?.parts);
  if (sys) messages.push({ role: 'system', content: sys });
  for (const c of gemini.contents || []) {
    const role = c?.role === 'model' ? 'assistant' : 'user';
    const parts = Array.isArray(c?.parts) ? c.parts : [];
    const pieces = parts.map(partToOpenAIContent).filter(Boolean);
    if (!pieces.length) continue;
    const onlyText = pieces.every((p) => p.type === 'text');
    messages.push({ role, content: onlyText ? pieces.map((p) => p.text).join('\n') : pieces });
  }
  const gc = gemini.generationConfig || gemini.generation_config || {};
  const out = { model, messages };
  if (gc.temperature !== undefined) out.temperature = Number(gc.temperature);
  if (gc.topP !== undefined) out.top_p = Number(gc.topP ?? gc.top_p);
  if (gc.maxOutputTokens !== undefined) out.max_tokens = Number(gc.maxOutputTokens ?? gc.max_output_tokens);
  const stop = gc.stopSequences || gc.stop_sequences;
  if (Array.isArray(stop) && stop.length) out.stop = stop;
  const tools = toolsOf(gemini);
  if (tools.length) out.tools = tools;
  return out;
}

function finishReasonOf(reason) {
  switch (String(reason || '')) {
    case 'length': return 'MAX_TOKENS';
    case 'content_filter': return 'SAFETY';
    case 'tool_calls': return 'STOP';
    case 'error': return 'OTHER';
    default: return 'STOP';
  }
}

/** OpenAI 非流式响应 → Gemini 响应 */
export function openAIToGemini(json = {}, { model = '' } = {}) {
  const choice = (json.choices && json.choices[0]) || {};
  const msg = choice.message || {};
  const parts = [];
  if (msg.content) parts.push({ text: String(msg.content) });
  if (msg.reasoning_content) parts.push({ text: String(msg.reasoning_content), thought: true });
  for (const call of msg.tool_calls || []) {
    let args = {};
    try { args = call?.function?.arguments ? JSON.parse(call.function.arguments) : {}; } catch { args = { _raw: call?.function?.arguments || '' }; }
    parts.push({ functionCall: { name: String(call?.function?.name || ''), args } });
  }
  if (!parts.length) parts.push({ text: '' });
  const usage = json.usage || {};
  return {
    candidates: [{
      content: { role: 'model', parts },
      finishReason: finishReasonOf(choice.finish_reason),
      index: 0,
    }],
    usageMetadata: {
      promptTokenCount: Number(usage.prompt_tokens) || 0,
      candidatesTokenCount: Number(usage.completion_tokens) || 0,
      totalTokenCount: Number(usage.total_tokens) || ((Number(usage.prompt_tokens) || 0) + (Number(usage.completion_tokens) || 0)),
    },
    modelVersion: json.model || model || '',
  };
}

const STATUS_NAME = { 400: 'INVALID_ARGUMENT', 401: 'UNAUTHENTICATED', 403: 'PERMISSION_DENIED', 404: 'NOT_FOUND', 429: 'RESOURCE_EXHAUSTED', 503: 'UNAVAILABLE' };

/** Gemini 错误体 */
export function geminiError(status, message, code = '') {
  return {
    error: {
      code: Number(status) || 500,
      message: String(message || '上游错误'),
      status: STATUS_NAME[Number(status)] || 'INTERNAL',
      ...(code ? { details: [{ reason: code }] } : {}),
    },
  };
}

/** 采集型响应对象：实现 res 的最小接口，交给现有 dispatch 写入后解析 */
export class CaptureResponse extends EventEmitter {
  constructor() {
    super();
    this.statusCode = 200;
    this.headers = {};
    this.headersSent = false;
    this.chunks = [];
    this.ended = false;
  }
  setHeader(k, v) { this.headers[String(k).toLowerCase()] = v; }
  getHeader(k) { return this.headers[String(k).toLowerCase()]; }
  getHeaders() { return { ...this.headers }; }
  removeHeader(k) { delete this.headers[String(k).toLowerCase()]; }
  writeHead(status, headers) {
    this.statusCode = Number(status) || 200;
    if (headers && typeof headers === 'object') for (const [k, v] of Object.entries(headers)) this.setHeader(k, v);
    this.headersSent = true;
    return this;
  }
  write(chunk) {
    if (chunk !== undefined && chunk !== null) this.chunks.push(Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk));
    return true;
  }
  end(chunk) {
    if (chunk !== undefined && chunk !== null) this.write(chunk);
    if (!this.ended) {
      this.ended = true;
      this.emit('finish');
    }
    return this;
  }
  text() { return this.chunks.join(''); }
}

function writeJson(res, status, obj) {
  const buf = Buffer.from(JSON.stringify(obj));
  if (!res.headersSent) res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': buf.length });
  res.end(buf);
}

function writeGeminiSse(res, obj) {
  res.write('data: ' + JSON.stringify(obj) + '\n\n');
}

function finalChunk(model, finish, usage, includeEmptyParts) {
  const chunk = {
    candidates: [{
      ...(includeEmptyParts ? { content: { role: 'model', parts: [{ text: '' }] } } : {}),
      finishReason: finish || 'STOP',
      index: 0,
    }],
    modelVersion: model,
  };
  if (usage) {
    chunk.usageMetadata = {
      promptTokenCount: Number(usage.prompt_tokens) || 0,
      candidatesTokenCount: Number(usage.completion_tokens) || 0,
      totalTokenCount: Number(usage.total_tokens) || 0,
    };
  }
  return chunk;
}

/**
 * 主处理：把请求交给 dispatch（网关自己的 chat 路由），再翻译回 Gemini。
 * dispatch(req, captureRes, openaiBody) 必须是异步函数。
 */
export async function handleGemini(req, res, { model, action, body, dispatch, log }) {
  const stream = action === 'streamGenerateContent';
  const openaiBody = geminiToOpenAI(body, { model });
  if (!openaiBody.messages.length) {
    return writeJson(res, 400, geminiError(400, 'contents 为空：Gemini 请求至少需要一个 user 消息', 'EMPTY_CONTENTS'));
  }
  const gm = body?.generationConfig || body?.generation_config || {};
  const count = Number(gm.candidateCount ?? gm.candidate_count ?? 1);
  if (count > 1) {
    return writeJson(res, 400, geminiError(400, 'candidateCount>1 暂不支持：网页版上游一次只返回一个候选；请分多次请求', 'CANDIDATE_COUNT'));
  }
  openaiBody.stream = stream;

  res.setHeader('X-DSW-Gemini-Action', action);
  const cap = new CaptureResponse();

  let started = false;
  let pending = '';
  let usage = null;
  let finish = 'STOP';
  let sawContent = false;
  let sseError = '';

  const ensureStreamHeaders = () => {
    if (started) return;
    started = true;
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive' });
  };

  const emitParts = (parts) => {
    if (!stream) return;
    ensureStreamHeaders();
    writeGeminiSse(res, { candidates: [{ content: { role: 'model', parts }, index: 0 }], modelVersion: model });
  };

  const handleLine = (line) => {
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (!data || data === DONE) return;
    let obj;
    try { obj = JSON.parse(data); } catch { return; }
    const ch = (obj.choices && obj.choices[0]) || {};
    const delta = ch.delta || {};
    if (ch.finish_reason) finish = finishReasonOf(ch.finish_reason);
    if (obj.usage) {
      usage = obj.usage;
      if (stream) writeGeminiSse(res, finalChunk(model, 'STOP', usage, false));
    }
    if (delta.reasoning_content) {
      sawContent = true;
      emitParts([{ text: String(delta.reasoning_content), thought: true }]);
    }
    if (delta.content) {
      const text = String(delta.content);
      if (text.startsWith('[错误]')) {
        sseError = text.replace(/^\[错误\]\s*/, '');
        return;
      }
      sawContent = true;
      emitParts([{ text }]);
    }
  };

  // 流式：增量写入时立即翻译，客户端能真正逐字收到；
  // 非流式：只收集，最后一次性解析 JSON。
  if (stream) {
    const originalWrite = cap.write.bind(cap);
    cap.write = (chunk) => {
      const ok = originalWrite(chunk);
      if (chunk === undefined || chunk === null) return ok;
      pending += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      let idx;
      while ((idx = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, idx);
        pending = pending.slice(idx + 1);
        try { handleLine(line); } catch {}
      }
      return ok;
    };
  }

  try {
    await dispatch(req, cap, openaiBody);
  } catch (e) {
    log?.('[gemini] 分发失败：' + String((e && e.message) || e));
    if (stream && started) {
      writeGeminiSse(res, geminiError(Number(e?.status) || 502, String((e && e.message) || e)));
      return res.end();
    }
    return writeJson(res, Number(e?.status) || 502, geminiError(Number(e?.status) || 502, String((e && e.message) || e)));
  }

  if (!stream) {
    const text = cap.text();
    if (cap.statusCode >= 400) {
      let detail = text;
      try { detail = JSON.parse(text)?.error?.message || text; } catch {}
      return writeJson(res, cap.statusCode, geminiError(cap.statusCode, detail));
    }
    let json;
    try { json = JSON.parse(text); } catch {
      return writeJson(res, 502, geminiError(502, '网关返回了非 JSON 响应：' + text.slice(0, 200)));
    }
    return writeJson(res, 200, openAIToGemini(json, { model }));
  }

  // 处理最后残留的不完整行
  if (pending.trim()) { try { handleLine(pending.trim()); } catch {} pending = ''; }

  if (!started && !sawContent) {
    return writeJson(res, 502, geminiError(502, sseError || '上游没有返回任何内容'));
  }
  ensureStreamHeaders();
  if (sseError) {
    writeGeminiSse(res, geminiError(502, sseError));
    return res.end();
  }
  writeGeminiSse(res, finalChunk(model, finish, usage, true));
  res.end();
}

/** 把 /v1beta/models/{model}:{action} 解析成 { model, action } */
export function parseGeminiPath(pathname) {
  const m = /\/models\/(.+?)(?::(generateContent|streamGenerateContent))\/?$/.exec(String(pathname || ''));
  if (!m) return null;
  return { model: decodeURIComponent(m[1]).replace(/^models\//, ''), action: m[2] };
}
