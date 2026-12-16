// 智能自动路由：根据请求内容自动选择合适的 V4 模型
//
// 两条规则：
//  1) 图片优先（强制）：请求含图片时用视觉模型处理这一轮，回合结束后 DSH 侧自然回到原模型。
//     图片无法被非视觉模型理解，所以这条不受"尊重显式选择"影响。
//  2) 智能分级（可配置）：当启用 autoRouter 且用户未显式锁定能力时，按内容特征分类：
//     - 时效/联网线索 → search 变体
//     - 复杂推理信号  → pro（深度思考）
//     - 其它          → flash（极速）
//
// 设计原则：**尊重显式选择**。用户手动选了 deepseek-v4-pro-search 这类带明确
// 能力后缀的模型时，不做内容降级；只有通用模型（deepseek-auto / 裸 flash/pro 别名）
// 才参与智能路由。所有决策写入 decision，便于面板/日志展示与单测断言。

export const ROUTE_MODEL = 'deepseek-auto';

// 需要联网的强信号词（中英）
const SEARCH_HINTS = [
  '今天', '今日', '现在', '当前', '最新', '最近', '实时', '新闻', '股价', '天气', '汇率',
  '今天几号', '现在几点', '最新消息', '新闻', '股价', '体育', '比分', '热搜', '热搜榜',
  '今天天气', '今天是', '现在几点', '今天日期', '实时', '今日', '最新消息', '当前时间',
  'latest', 'news', 'today', 'now', 'current price', 'weather', 'stock price', 'search the web',
  '最近发生了', '查一下', '帮我查', '联网', '搜索一下', '上网查',
];

// 复杂推理/深度思考信号
const REASONING_HINTS = [
  '证明', '推导', '严谨', '一步一步', '逐步', '深入分析', '详细分析', '深度思考',
  '为什么', '推理', '权衡', '方案对比', '架构设计', '从头', '从零', '重构整个',
  '帮我写一个完整', '从零开发', '仔细分析', '深入思考', 'step by step', 'reason',
  'prove', 'derive', 'analyze deeply', 'think carefully', 'refactor the whole',
];

// 简单的正则：中文/英文关键词，按词边界粗略匹配
function containsAny(text, needles) {
  const lower = String(text || '').toLowerCase();
  return needles.some((n) => lower.includes(n.toLowerCase()));
}

/** 汇总消息正文（含多模态 text part），用于分类 */
export function collectText(messages = []) {
  const parts = [];
  for (const m of messages) {
    if (!m || m.role !== 'user') continue;
    const c = m.content;
    if (typeof c === 'string') parts.push(c);
    else if (Array.isArray(c)) {
      for (const p of c) {
        if (typeof p === 'string') parts.push(p);
        else if (p && typeof p === 'object' && typeof p.text === 'string') parts.push(p.text);
      }
    }
  }
  return parts.join('\n');
}

/** 是否携带图片（多模态 content part） */
export function hasImages(messages = []) {
  for (const m of messages) {
    if (!m || m.role !== 'user' || !Array.isArray(m.content)) continue;
    for (const p of m.content) {
      if (p && typeof p === 'object' && p.type === 'image_url') return true;
    }
  }
  return false;
}

/**
 * 分类请求
 * @returns {{needSearch:boolean, needReasoning:boolean, complexity:number, text:string}}
 */
export function classify(messages = [], tools = []) {
  const text = collectText(messages);
  const lower = String(text).toLowerCase();
  const ctxSize = String(JSON.stringify(messages)).length;

  const searchHits = [
    '今天', '最新', '现在', '目前', '新闻', '股价', '天气', '实时', '最新消息',
    '多久', '最近', '现在几点', 'today', 'latest', 'news', 'weather', 'price',
    '搜索一下', '查一下', '联网', 'search', '今天是', '今年', '昨日', '今日',
  ].filter((k) => lower.includes(k));

  const reasonHints = [
    '证明', '推导', '深入分析', '详细分析', '为什么', '请分析', '深度思考', '一步步',
    '逐步推理', '重构', '架构设计', '深入思考', 'step by step', 'reason step by step',
    'trade-off', '权衡', '根因', '优化方案', '重构整个', '重新设计',
  ].filter((k) => lower.includes(k));

  const toolCount = Array.isArray(tools) ? tools.length : 0;
  const complex = reasonHints.length > 0 || ctxSize > 6000 || toolCount >= 20;

  return {
    needSearch: searchHits.length > 0,
    needReasoning: reasonHints.length > 0,
    complex,
    charLen: ctxSize,
    toolCount,
    signals: { searchHints: searchHits.slice(0, 5), reasonHints: reasonHints.slice(0, 5) },
  };
}

/**
 * 决策：返回最终要用的模型 id。
 * @param {object} args
 * @param {string} args.requestedModel 客户端请求的模型 id（可能是 deepseek-auto / 具体模型）
 * @param {string} args.defaultModelId 默认模型
 * @param {Array} args.messages OpenAI messages
 * @param {Array} args.tools tools
 * @param {object} args.config 路由配置 { autoRouter, visionModel, searchModel, proModel, flashModel }
 * @returns {{model:string, rule:string, detail:object}}
 */
export function routeModel({ requestedModel, defaultModelId = 'deepseek-v4-flash', messages = [], tools = [], config = {} }) {
  const enabled = config.autoRouter !== false; // 默认开
  const visionModel = config.visionModel || 'deepseek-v4-flash-vision-exp';
  const searchModel = config.searchModel || 'deepseek-v4-flash-search';
  const proSearchModel = config.proSearchModel || 'deepseek-v4-pro-search';
  const proModel = config.proModel || 'deepseek-v4-pro';
  const flashModel = config.flashModel || 'deepseek-v4-flash';

  // 用户输入里是否显式指定了模型（不是 auto、不是默认占位）
  // 只有 deepseek-auto / 空模型 走自动路由；任何具体模型（含 flash）都视为显式选择
  const explicit = Boolean(requestedModel) && requestedModel !== 'deepseek-auto' && requestedModel !== 'auto';

  // 图片 → 视觉（强制，覆盖显式选择：非视觉模型无法理解图片）
  if (extractImageUrlsLocal(messages).length > 0) {
    return { model: visionModel, rule: 'image→vision', detail: { images: extractImageUrlsLocal(messages).length } };
  }

  if (!enabled) {
    return { model: explicit ? requestedModel : defaultModelId, rule: 'disabled', detail: {} };
  }

  const cls = classify(messages, tools);

  // 用户显式选了具体模型：默认尊重，但 smart 模式会从 flash 升级
  if (explicit) {
    // 只有显式选了 flash、且请求明显需要推理时，才升级到 pro（可在配置里关）
    if (config.smartUpgrade && /flash/.test(requestedModel) && cls.complex && !cls.needSearch) {
      return { model: proModel, rule: 'smart-upgrade→pro', detail: cls };
    }
    return { model: requestedModel, rule: 'explicit', detail: cls };
  }

  // deepseek-auto 或默认模型：按内容分类
  if (cls.needSearch) {
    return { model: cls.complex || cls.needReasoning ? proSearchModel : searchModel, rule: 'search', detail: cls };
  }
  if (cls.complex || cls.needReasoning) {
    return { model: proModel, rule: 'reasoning', detail: cls };
  }
  return { model: flashModel, rule: 'fast', detail: cls };
}

// 轻量内联：避免与 vision-adapter 形成循环依赖；逻辑与那边一致
function extractImageUrlsLocal(messages = []) {
  const out = [];
  for (const m of messages) {
    if (!m || m.role !== 'user' || !Array.isArray(m.content)) continue;
    for (const p of m.content) {
      if (!p || typeof p !== 'object' || p.type !== 'image_url') continue;
      const u = p.image_url?.url ?? p.image_url ?? p.url;
      if (typeof u === 'string' && (u.startsWith('data:') || /^https?:\/\//.test(u))) out.push(u);
    }
  }
  return out;
}
