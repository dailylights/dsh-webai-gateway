// Anthropic Messages API 兼容层
// 设计：把 Anthropic /v1/messages 请求翻译成 OpenAI /v1/chat/completions，
// 通过回环地址调用本进程内的网关，再把 OpenAI 响应翻译回 Anthropic 事件。
// 这样不用改动 handleChat 的任何一行，稳定性与 OpenAI 通道完全一致。
import { anthropicToMessages, buildMessage, anthropicStream, ANTHROPIC_VERSION } from '../vendor/keb/anthropic.mjs';

/**
 * 读取请求 body（JSON）
 */
async function readJson(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

function sse(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

/**
 * Anthropic 错误响应
 */
function anthropicError(res, status, type, message) {
  const body = { type: 'error', error: { type, message } };
  if (!res.headersSent) {
    res.writeHead(status, { 'content-type': 'application/json' });
  }
  res.end(JSON.stringify(body));
}

/**
 * 处理 Anthropic Messages 请求
 * @param {object} opts { port:number, log:fn }
 */
export async function handleAnthropic(req, res, { port, log = () => {} } = {}) {
  let body;
  try {
    body = await readJson(req);
  } catch (e) {
    return anthropicError(res, 400, 'invalid_request_error', 'JSON 解析失败：' + String(e.message || e));
  }

  const messages = anthropicToMessages(body);
  // 映射 thinking：anthropic 没有原生字段，用最高优先级思考模型表达
  let model = String(body.model || '');
  if (!model || model === 'claude-3-5-sonnet' || model.startsWith('claude-')) {
    // 客户端常填 Claude 模型名；映射到本插件的 V4-Pro
    model = /haiku|mini|flash/i.test(model) ? 'deepseek-v4-flash' : 'deepseek-v4-pro';
  }

  const openaiBody = {
    model,
    messages,
    stream: body.stream !== false,
    max_tokens: body.max_tokens,
    temperature: body.temperature,
    // tool 定义直接透传（OpenAI 与 Anthropic 的 tool schema 结构兼容度很高）
    ...(Array.isArray(body.tools) && body.tools.length ? { tools: body.tools } : {}),
  };

  const url = `http://127.0.0.1:${port}/v1/chat/completions`;
  let upstream;
  try {
    upstream = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer dsh-deepseek-web-v4' },
      body: JSON.stringify(openaiBody),
      signal: AbortSignal.timeout(330000),
    });
  } catch (e) {
    log('[anthropic] 内部网关调用失败：' + String(e.message || e));
    return anthropicError(res, 502, 'api_error', '内部网关调用失败：' + String(e.message || e));
  }

  if (!upstream.ok) {
    let detail = '';
    try {
      const j = await upstream.json();
      detail = j?.error?.message || JSON.stringify(j);
    } catch { detail = await upstream.text().catch(() => ''); }
    return anthropicError(res, upstream.status, 'api_error', detail.slice(0, 300));
  }

  if (openaiBody.stream) {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });

    // 把 OpenAI SSE chunk 流转成 Anthropic 事件流
    const parts = (async function* () {
      const dec = new TextDecoder();
      let buf = '';
      let usage = null;
      for await (const chunk of upstream.body) {
        buf += dec.decode(chunk, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          const line = block.split('\n').find((l) => l.startsWith('data:'));
          if (!line) continue;
          const data = line.slice(5).trim();
          if (data === '[DONE]') continue;
          let obj;
          try { obj = JSON.parse(data); } catch { continue; }
          if (obj.usage) usage = obj.usage;
          const delta = obj.choices?.[0]?.delta || {};
          if (delta.content) yield { content: delta.content };
          if (delta.reasoning_content) yield { reasoning: delta.reasoning_content };
        }
      }
      if (usage) yield { usage };
    })();

    try {
      for await (const evt of anthropicStream({ model, iterator: parts })) {
        res.write(evt);
      }
    } catch (e) {
      log('[anthropic] 流转换失败：' + String(e.message || e));
    }
    return res.end();
  }

  // 非流式
  let openai;
  try {
    openai = await upstream.json();
  } catch (e) {
    return anthropicError(res, 502, 'api_error', '解析内部响应失败');
  }
  const choice = openai.choices?.[0] || {};
  const msg = choice.message || {};
  const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
  const out = buildMessage({
    model,
    text: msg.content || '',
    reasoning: msg.reasoning_content || '',
    usage: openai.usage,
  });
  if (toolCalls.length) {
    out.content.push(...toolCalls.map((tc) => ({
      type: 'tool_use',
      id: tc.id,
      name: tc.function?.name,
      input: (() => { try { return JSON.parse(tc.function?.arguments || '{}'); } catch { return {}; } })(),
    })));
  }
  out.stop_reason = choice.finish_reason === 'tool_calls' ? 'tool_use' : 'end_turn';
  if (!res.headersSent) res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(out));
}

export { ANTHROPIC_VERSION };
