// 工具调用标记解析 —— 本项目独立实现（净室重写）
//
// 依据：模型输出中公开的工具调用标记格式（<|tool▁calls▁begin|>…<|tool▁calls▁end|>、
// <tool_calls>、<invoke>/<parameter>、DSML 变体）与既有行为契约。
// 不包含任何第三方项目的源码，内部结构与实现均为自有设计。
//
// 对外契约：
//   parseToolCalls(text, { starts, ends }) → { calls, remaining } | null
//   stripMarkers(text) → string | null
//   repairJson(text) → string | null
//   normTag(text) → string

const DEFAULT_STARTS = [
  '<|tool▁calls▁begin|>',
  '<|tool_calls_begin|>',
  '<|tool_call_begin|>',
  '<tool_calls>',
  '<tool_call>',
];

const DEFAULT_ENDS = [
  '<|tool▁calls▁end|>',
  '<|tool_calls_end|>',
  '<|tool_call_end|>',
  '</tool_calls>',
  '</tool_call>',
];

const CALL_KEYS = new Set(['name', 'tool', 'function', 'arguments', 'args']);

/** 统一全角竖线与下划线标记，便于后续匹配 */
export const normTag = (t) => String(t ?? '').replace(/\uFF5C/g, '|').replace(/\u2581/g, '_');

/** 把 DSML 装饰标签还原成普通标签：<|DSML|invoke …> → <invoke …>，</||DSML|| parameter> → </parameter> */
function stripDsmlDecoration(text) {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const lt = text.indexOf('<', i);
    if (lt < 0) {
      out += text.slice(i);
      break;
    }
    out += text.slice(i, lt);
    const gt = text.indexOf('>', lt + 1);
    if (gt < 0) {
      out += text.slice(lt);
      break;
    }
    const raw = text.slice(lt, gt + 1);
    const isDsmlTag = /^<\s*\/?\s*\|+\s*DSML\s*\|+/i.test(raw);
    if (!isDsmlTag) {
      out += raw;
    } else {
      const closing = /^<\s*\//.test(raw);
      const rest = raw.slice(1).replace(/^\s*\/?\s*\|+\s*DSML\s*\|+\s*/i, '');
      out += '<' + (closing ? '/' + rest : rest);
    }
    i = gt + 1;
  }
  return out;
}

/** 统计 pos 之前 ``` 围栏出现的次数（奇数表示处于代码块内） */
function fenceCountBefore(text, pos) {
  let count = 0;
  let at = text.indexOf('```');
  while (at >= 0 && at < pos) {
    count += 1;
    at = text.indexOf('```', at + 3);
  }
  return count;
}

function looksLikeJson(s) {
  try {
    JSON.parse(s);
    return true;
  } catch {
    return false;
  }
}

/** 修复字符串中非法的反斜杠转义（未列在 JSON 允许集合内的补一个反斜杠） */
export function repairInvalidBackslashes(text) {
  const src = String(text ?? '');
  const allowed = '"\\/bfnrtu';
  let out = '';
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch !== '\\') {
      out += ch;
      i += 1;
      continue;
    }
    if (i + 1 >= src.length) {
      out += '\\';
      i += 1;
      continue;
    }
    const next = src[i + 1];
    out += allowed.includes(next) ? '\\' + next : '\\\\' + next;
    i += 2;
  }
  return out;
}

/** 给对象里未加引号的 key 补引号 */
export function repairUnquotedKeys(text) {
  const src = String(text ?? '');
  let out = '';
  let i = 0;
  while (i < src.length) {
    const ch = src[i];

    // 跳过字符串字面量，避免改动其内部内容
    if (ch === '"') {
      let j = i + 1;
      while (j < src.length) {
        if (src[j] === '\\') {
          j += 2;
          continue;
        }
        if (src[j] === '"') {
          j += 1;
          break;
        }
        j += 1;
      }
      out += src.slice(i, j);
      i = j;
      continue;
    }

    if (ch === '{' || ch === ',') {
      out += ch;
      i += 1;
      const wsFrom = i;
      while (i < src.length && /\s/.test(src[i])) i += 1;
      out += src.slice(wsFrom, i);
      if (i < src.length && /[A-Za-z_]/.test(src[i])) {
        const wordFrom = i;
        while (i < src.length && /[A-Za-z0-9_]/.test(src[i])) i += 1;
        const word = src.slice(wordFrom, i);
        out += src[i] === ':' ? '"' + word + '"' : word;
      }
      continue;
    }

    out += ch;
    i += 1;
  }
  return out;
}

/** 两层容错：先修非法反斜杠，再补未加引号的 key；两次都失败返回 null */
export function repairJson(text) {
  const raw = String(text ?? '');
  const step1 = repairInvalidBackslashes(raw);
  if (looksLikeJson(step1)) return step1;
  const step2 = repairUnquotedKeys(step1);
  if (looksLikeJson(step2)) return step2;
  return null;
}

/** 把任意对象形状归一成 { name, arguments(JSON 字符串) }，无法识别返回 null */
function toCallShape(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  let name = null;
  if (typeof obj.name === 'string') name = obj.name;
  else if (typeof obj.tool === 'string') name = obj.tool;
  else if (obj.function && typeof obj.function.name === 'string') name = obj.function.name;
  if (!name) return null;

  let args = obj.arguments ?? obj.args;
  if (args === undefined && obj.function) args = obj.function.arguments;
  if (args === undefined || args === null) {
    const rest = {};
    for (const k of Object.keys(obj)) {
      if (!CALL_KEYS.has(k)) rest[k] = obj[k];
    }
    args = rest;
  }
  return { name, arguments: typeof args === 'string' ? args : JSON.stringify(args ?? {}) };
}

/** 读取标签属性值（双引号） */
function attrOf(tagText, attr) {
  const m = new RegExp(attr + '\\s*=\\s*"([^"]*)"').exec(tagText);
  return m ? m[1] : null;
}

/** 解析 XML invoke 风格：<invoke name="x"><parameter name="y">v</parameter></invoke> */
function parseInvokeCalls(scope) {
  const calls = [];
  const lower = scope.toLowerCase();
  let cursor = 0;

  for (;;) {
    const openAt = lower.indexOf('<invoke ', cursor);
    if (openAt < 0) break;

    const openTag = scope.slice(openAt);
    const name = attrOf(openTag, 'name');
    if (name === null) break;

    const closeAt = lower.indexOf('</invoke>', openAt);
    const segEnd = closeAt < 0 ? scope.length : closeAt + '</invoke>'.length;
    const seg = scope.slice(openAt, segEnd);
    const segLower = seg.toLowerCase();

    const params = {};
    let p = 0;
    for (;;) {
      const pAt = segLower.indexOf('<parameter ', p);
      if (pAt < 0) break;
      const pTag = seg.slice(pAt);
      const pname = attrOf(pTag, 'name');
      if (pname === null) break;
      const gtAt = pTag.indexOf('>');
      if (gtAt < 0) break;
      const pCloseAt = pTag.toLowerCase().indexOf('</parameter>', gtAt);
      const valueEnd = pCloseAt < 0 ? pTag.length : pCloseAt;
      const rawValue = pTag.slice(gtAt + 1, valueEnd).trim();
      let value;
      try {
        value = JSON.parse(rawValue);
      } catch {
        value = rawValue;
      }
      params[pname] = value;
      p = pAt + (pCloseAt < 0 ? pTag.length : pCloseAt + '</parameter>'.length);
    }

    calls.push({ name, arguments: JSON.stringify(params) });
    if (closeAt < 0) break;
    cursor = closeAt + '</invoke>'.length;
  }

  return calls.length ? calls : null;
}

function tryParseJsonLoose(fragment) {
  try {
    return JSON.parse(fragment);
  } catch {
    const fixed = repairJson(fragment);
    if (!fixed) return undefined;
    try {
      return JSON.parse(fixed);
    } catch {
      return undefined;
    }
  }
}

/**
 * 解析文本中的工具调用。
 * 查找顺序：起始标记内的 JSON 数组 → 单个对象 → XML invoke；没有起始标记时允许裸 invoke。
 */
export function parseToolCalls(text, options = {}) {
  if (!text || typeof text !== 'string') return null;
  const starts = Array.isArray(options.starts) ? options.starts : DEFAULT_STARTS;
  const ends = Array.isArray(options.ends) ? options.ends : DEFAULT_ENDS;

  const norm = stripDsmlDecoration(normTag(text));

  // 裸 invoke（没有标准包裹标记）
  if (!starts.some((s) => norm.includes(s)) && /<invoke\s/i.test(norm)) {
    const firstInvoke = norm.search(/<invoke\s/i);
    if (/```/.test(norm.slice(0, firstInvoke)) && (norm.match(/```/g) || []).length % 2 === 1) return null;
    const bare = parseInvokeCalls(norm);
    if (bare) return { calls: bare, remaining: '' };
  }

  // 起始标记取最早出现的一个
  let startAt = -1;
  let startTag = '';
  for (const s of starts) {
    const at = norm.indexOf(s);
    if (at >= 0 && (startAt < 0 || at < startAt)) {
      startAt = at;
      startTag = s;
    }
  }
  if (startAt < 0) return null;
  if (fenceCountBefore(norm, startAt) % 2 === 1) return null;

  const bodyFrom = startAt + startTag.length;

  // 结束标记取起始之后最早出现的一个；没有则吃到文本末尾
  let endAt = norm.length;
  let endTagLen = 0;
  for (const e of ends) {
    const at = norm.indexOf(e, bodyFrom);
    if (at >= 0 && at < endAt) {
      endAt = at;
      endTagLen = e.length;
    }
  }

  const body = norm.slice(bodyFrom, endAt);
  const rest = norm.slice(0, startAt) + norm.slice(endAt + endTagLen);

  // ① JSON 数组
  const arrFrom = body.indexOf('[');
  if (arrFrom >= 0) {
    const arrTo = body.lastIndexOf(']');
    const fragment = body.slice(arrFrom, arrTo >= 0 ? arrTo + 1 : body.length);
    if (fragment.trim() !== '[]') {
      const parsed = tryParseJsonLoose(fragment);
      if (Array.isArray(parsed)) {
        const calls = parsed.map(toCallShape).filter(Boolean);
        if (calls.length) return { calls, remaining: rest };
      }
    }
  }

  // ② 单个 JSON 对象
  const objFrom = body.indexOf('{');
  if (objFrom >= 0) {
    const objTo = body.lastIndexOf('}');
    const fragment = body.slice(objFrom, objTo >= 0 ? objTo + 1 : body.length);
    const parsed = tryParseJsonLoose(fragment);
    const call = toCallShape(parsed);
    if (call) return { calls: [call], remaining: rest };
  }

  // ③ XML invoke
  const invokes = parseInvokeCalls(body);
  if (invokes) return { calls: invokes, remaining: rest };

  return null;
}

/** 清理文本中残留的调用标记（解析失败时兜底） */
export function stripMarkers(text) {
  if (!text || typeof text !== 'string') return text;
  return normTag(text)
    .replace(/<[^<>]{0,40}(DSML|tool[_ ]?call|antml|function_call)[^<>]{0,40}>\s*(calls?>|invoke>|parameter>)?/gi, '')
    .replace(/<\|tool_calls?_?(?:begin|end)\|>/gi, '')
    .replace(/<\/?tool_calls?>/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
