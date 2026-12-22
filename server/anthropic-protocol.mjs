// Anthropic Messages 协议翻译层 —— 本项目独立实现（净室重写）
//
// 依据：Anthropic Messages API 公开规范（version 2023-06-01）与本项目的内部消息结构。
// 不包含任何第三方项目的源码，结构与实现均为自有设计。
//
// 对外契约：
//   anthropicToMessages(body) → [{ role, content }]
//   buildMessage({ id, model, text, reasoning, usage }) → Anthropic message 对象
//   anthropicStream({ id, model, iterator, created }) → 异步生成器，产出 SSE 文本块
//   ANTHROPIC_VERSION → '2023-06-01'

export const ANTHROPIC_VERSION = '2023-06-01';

/** 把 Anthropic content（字符串或 block 数组）压平成纯文本，多段用换行连接 */
function flattenContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return content == null ? '' : String(content);

  const pieces = [];
  for (const block of content) {
    if (typeof block === 'string') {
      pieces.push(block);
      continue;
    }
    if (!block || typeof block !== 'object') continue;
    switch (block.type) {
      case 'text':
        pieces.push(block.text ?? '');
        break;
      case 'thinking':
        pieces.push(block.thinking ?? '');
        break;
      case 'image':
        pieces.push('[image]');
        break;
      case 'tool_result':
        pieces.push(typeof block.content === 'string' ? block.content : flattenContent(block.content));
        break;
      default:
        break;
    }
  }
  return pieces.filter(Boolean).join('\n');
}

/** Anthropic 请求体（messages + system）→ 本项目内部的 OpenAI 风格消息数组 */
export function anthropicToMessages(body) {
  const messages = [];
  const systemText = flattenContent(body?.system);
  if (systemText.trim()) messages.push({ role: 'system', content: systemText });

  const list = Array.isArray(body?.messages) ? body.messages : [];
  for (const item of list) {
    const role = item?.role === 'assistant' ? 'assistant' : 'user';
    messages.push({ role, content: flattenContent(item?.content) });
  }
  return messages;
}

function randomMessageId() {
  return 'msg_' + Math.random().toString(36).slice(2, 14);
}

function usageFrom(usage) {
  return {
    input_tokens: usage?.prompt_tokens ?? 0,
    output_tokens: usage?.completion_tokens ?? 0,
  };
}

/** 非流式响应体 */
export function buildMessage({ id = randomMessageId(), model, text, reasoning, usage } = {}) {
  const content = [];
  if (reasoning) content.push({ type: 'thinking', thinking: reasoning });
  content.push({ type: 'text', text });
  return {
    id,
    type: 'message',
    role: 'assistant',
    model,
    content,
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: usageFrom(usage),
  };
}

/** 把一条事件序列化成 Anthropic SSE 帧 */
function sseFrame(event, payload) {
  return `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
}

/**
 * 流式事件生成器：message_start → content_block_start → content_block_delta* →
 * content_block_stop → message_delta → message_stop
 */
export function anthropicStream({ id = randomMessageId(), model, iterator, created = () => Math.floor(Date.now() / 1000) } = {}) {
  return (async function* stream() {
    void created;
    yield sseFrame('message_start', {
      type: 'message_start',
      message: {
        id,
        type: 'message',
        role: 'assistant',
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0 },
      },
    });

    const blockIndex = 0;
    yield sseFrame('content_block_start', {
      type: 'content_block_start',
      index: blockIndex,
      content_block: { type: 'text', text: '' },
    });

    let finalUsage = null;
    let producedChars = 0;

    for await (const part of iterator) {
      if (!part) continue;
      // 思考内容以文本前缀形式发出：Anthropic thinking block 需签名，降级为普通文本更兼容
      if (part.reasoning) {
        yield sseFrame('content_block_delta', {
          type: 'content_block_delta',
          index: blockIndex,
          delta: { type: 'text_delta', text: part.reasoning },
        });
      }
      if (part.content) {
        producedChars += part.content.length;
        yield sseFrame('content_block_delta', {
          type: 'content_block_delta',
          index: blockIndex,
          delta: { type: 'text_delta', text: part.content },
        });
      }
      if (part.usage) finalUsage = part.usage;
    }

    yield sseFrame('content_block_stop', { type: 'content_block_stop', index: blockIndex });
    yield sseFrame('message_delta', {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: {
        input_tokens: finalUsage?.prompt_tokens ?? 0,
        output_tokens: finalUsage?.completion_tokens ?? Math.max(1, Math.ceil(producedChars / 4)),
      },
    });
    yield sseFrame('message_stop', { type: 'message_stop' });
  })();
}
