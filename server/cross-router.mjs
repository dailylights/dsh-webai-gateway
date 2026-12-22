/**
 * 跨渠道智能路由
 * ---------------------------------------------------------------------------
 * 需求：按请求内容把问题分配到「合适的渠道 + 模型」，且判断模型可调。
 *
 * 两种判断引擎（配置 routeJudge）：
 *   1) rules（默认，零成本）：关键词 + 特征规则打分，选能力最匹配的渠道/模型。
 *   2) llm（可调）：把请求交给一个指定模型做分类（如 deepseek-v4-flash），
 *      返回结构化 JSON { channel, model, reason }；失败自动回退 rules。
 *
 * 可调项（config）：
 *   - crossRouter: true/false        总开关
 *   - routeJudge: 'rules' | 'llm'    判断引擎
 *   - routeJudgeModel: string        llm 模式用的模型 id
 *   - routeJudgeTemperature: number
 *   - channelWeights: {id:number}    渠道优先级权重（健康/额度之外的人工偏好）
 *   - preferFreeQuota: bool          优先选「当前未冷却/未超额」的渠道
 *   - imageToImageGen: bool          明确生图意图 → 生图模型
 *
 * 产出决策：
 *   { channel, model, engine, rule, confidence, detail, candidates }
 */

import { CHANNELS, AUTO_MODEL_ID, findModel, channelOf } from './providers/registry.mjs';
import { CAP } from './providers/base.mjs';
import { isChannelBanned } from './channel-ban.mjs';

/** 生图意图（强信号） */
const IMAGE_GEN_HINTS = [
  /画(一|张|幅|个)?/i, /生成.{0,4}(图片|图像|图|海报|插画|壁纸|封面)/i,
  /文生图|图生图|参考图|改图|换背景|去水印|图片编辑|draw|generate.*image|text.?to.?image|image.?to.?image|paint/i,
  /画一只|画个|来张|来幅|给我画|帮我画/i,
];

/** 识别/识图意图 */
const VISION_HINTS = [/这是什么|识别|图中|图片里|这张图|看这张|ocr|读图|描述图片/i];

/** 时效/联网意图 */
const SEARCH_HINTS = [
  /今天|昨天|最新|新闻|实时|现在|目前|最近|股价|天气|比分|赛程|热搜|202[4-9]|2026/i,
  /查一下|搜索|联网|检索|官网|发布于|什么时候/i,
];

/** 复杂推理意图 */
const REASON_HINTS = [
  /推理|证明|推导|深入思考|详细分析|逐步|step.?by.?step|为什么|原理|本质/i,
  /数学|竞赛|算法题|证明题|复杂|长文|论文|代码审查|架构设计/i,
];

/** 长上下文意图 */
const LONG_HINTS = [/长文|全文|总结.{0,6}(文档|论文|报告|书)|整篇|超长|read.*doc/i];

/** 统计信号，返回特征向量（可单测） */
export function classify(messages = [], tools = []) {
  const text = messages
    .filter((m) => m?.role === 'user')
    .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '')))
    .join('\n');
  const hasImage = messages.some((m) => {
    const c = m?.content;
    if (Array.isArray(c)) return c.some((x) => x?.type === 'image_url' || x?.type === 'image');
    return false;
  });
  const hit = (arr) => arr.filter((re) => re.test(text)).length;
  const imgGen = hit(IMAGE_GEN_HINTS);
  const vision = hit(VISION_HINTS) + (hasImage ? 2 : 0);
  const search = hit(SEARCH_HINTS);
  const reason = hit(REASON_HINTS);
  const long = hit(LONG_HINTS);
  const toolCount = Array.isArray(tools) ? tools.length : 0;
  const charLen = text.length;
  const complex = reason > 0 || long > 0 || charLen > 6000 || toolCount >= 12;
  const imageEdit = hasImage && (imgGen > 0 || /图生图|参考图|改图|换背景|去水印|编辑这张|把.{0,8}图.{0,6}(改|换|变|编辑)|image.?to.?image|edit.*image/i.test(text));
  const signals = { imgGen, vision, search, reason, long, charLen, toolCount, hasImage, imageEdit, complex };
  return signals;
}

/** 按能力打分：为某渠道找一个最匹配其能力的模型（可单测） */
export function scoreModel(channelDef, signals, weights = {}) {
  const w = { imgGen: 3, vision: 3, search: 2, reason: 2, long: 1, ...weights };
  let best = null;
  for (const m of channelDef.models) {
    let score = (weights[channelDef.id] || 0);
    const caps = m.caps || [];
    if (signals.imgGen && caps.includes(CAP.IMAGE_GEN)) score += w.imgGen * signals.imgGen;
    if (signals.vision && caps.includes(CAP.VISION)) score += w.vision * Math.min(signals.vision, 2);
    if (signals.search && caps.includes(CAP.SEARCH)) score += w.search * Math.min(signals.search, 2);
    if (signals.reason && caps.includes(CAP.REASONING)) score += w.reason * Math.min(signals.reason, 2);
    if (signals.long) score += w.long * (m.ctx >= 200000 ? 1 : 0);
    // 生图意图命中文生图模型时给最高优先
    if (signals.imgGen && caps.includes(CAP.IMAGE_GEN) && !caps.includes(CAP.CHAT)) score += 5;
    // 带参考图的图生图意图命中图生图模型时给最高优先
    if (signals.imageEdit && caps.includes(CAP.IMAGE_EDIT)) score += 10;
    if (!best || score > best.score) best = { model: m.id, score, caps };
  }
  return best;
}

/**
 * 规则引擎决策：选「渠道 + 模型」。
 * 只考虑启用的渠道；preferQuota 时会跳过传入的不可用渠道。
 */
export function decideByRules({ messages, tools, config = {}, unusableChannels = new Set() } = {}) {
  const signals = classify(messages, tools);
  const enabled = config.channelsEnabled || {};
  const weights = config.channelWeights || {};
  const candidates = [];
  for (const ch of Object.values(CHANNELS)) {
    if (isChannelBanned(ch.id)) continue;
    if (enabled[ch.id] === false) continue;
    if (config.preferFreeQuota !== false && unusableChannels.has(ch.id)) continue;
    const s = scoreModel(ch, signals, weights);
    if (s) candidates.push({ channel: ch.id, ...s, channelName: ch.name });
  }
  candidates.sort((a, b) => b.score - a.score);
  const top = candidates[0] || { channel: 'deepseek', model: 'deepseek-v4-flash', score: 0 };

  let rule = 'default';
  if (signals.imageEdit) rule = 'image-edit';
  else if (signals.imgGen) rule = 'image-gen';
  else if (signals.vision >= 2) rule = 'vision';
  else if (signals.reason) rule = 'reasoning';
  else if (signals.search) rule = 'search';
  else if (signals.long) rule = 'long-context';

  return {
    channel: top.channel,
    model: top.model,
    engine: 'rules',
    rule,
    confidence: candidates.length > 1 ? Math.min(0.99, 0.5 + (top.score - candidates[1].score) * 0.1) : 0.8,
    detail: signals,
    candidates: candidates.slice(0, 5).map((c) => ({ channel: c.channel, model: c.model, score: c.score })),
  };
}

/**
 * LLM 判断（可调）：调用一个模型做分类。
 * 这里只构造 prompt 与解析输出；实际调用由调用方注入 judgeFn（避免循环依赖）。
 * judgeFn({ model, prompt }) => string（模型输出）
 */
export async function decideByLLM({ messages, config, judgeFn, unusableChannels = new Set() }) {
  const brief = messages.slice(-6).map((m) => `${m.role}: ${typeof m.content === 'string' ? m.content.slice(0, 500) : '[非文本]'}`).join('\n');
  const channelList = Object.values(CHANNELS)
    .filter((c) => !isChannelBanned(c.id) && config.channelsEnabled?.[c.id] !== false && !unusableChannels.has(c.id))
    .map((c) => `${c.id}(${c.models.map((m) => m.id).join(',')})`)
    .join('\n');
  const prompt = `你是路由分类器。只输出一个 JSON，不要解释。\n可选渠道与模型：\n${channelList}\n\n用户对话：\n${brief}\n\n根据内容选择最合适的 channel 与 model。生图选带 image/t2i/draw/seedream 的模型；图片识别选 vision/omni；时效问题选支持 search 的；复杂推理选 reasoning 强的。输出格式：{"channel":"...","model":"...","reason":"..."}`;
  const model = config.routeJudgeModel || 'deepseek-v4-flash';
  const raw = await judgeFn({ model, prompt });
  const m = String(raw || '').match(/\{[\s\S]*?\}/);
  if (!m) throw new Error('LLM 路由未返回 JSON');
  const parsed = JSON.parse(m[0]);
  if (!parsed.channel || !parsed.model) throw new Error('LLM 路由字段不全');
  if (isChannelBanned(parsed.channel)) throw new Error('LLM 路由选中了已封禁渠道：' + parsed.channel);
  return {
    channel: parsed.channel,
    model: parsed.model,
    engine: 'llm',
    rule: 'llm-judge',
    confidence: 0.9,
    detail: { reason: parsed.reason || '', judgeModel: model },
    candidates: [],
  };
}

/**
 * 主入口：根据配置选引擎，LLM 失败自动回退 rules。
 */
export async function route({ messages, tools, config = {}, unusableChannels = new Set(), judgeFn = null } = {}) {
  if (config.crossRouter === false) {
    // 关闭跨渠道：回到默认 deepseek 自动路由
    return { channel: 'deepseek', model: config.defaultModel || 'deepseek-auto', engine: 'off', rule: 'disabled', confidence: 1, detail: {}, candidates: [] };
  }
  let explicit = null;
  const last = [...messages].reverse().find((m) => m?.role === 'user');
  const rawModel = last && typeof last.content === 'string' ? '' : ''; // 模型由上游 body.model 传入，见 handleChat
  if (config.routeJudge === 'llm' && judgeFn) {
    try {
      return await decideByLLM({ messages, config, judgeFn, unusableChannels });
    } catch (e) {
      // 回退规则引擎，detail 里标注回退原因
      const d = decideByRules({ messages, tools, config, unusableChannels });
      d.detail = { ...d.detail, llmFallback: String(e.message || e) };
      return d;
    }
  }
  return decideByRules({ messages, tools, config, unusableChannels });
}
