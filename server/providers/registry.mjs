/**
 * 渠道注册表：单一事实源（Single Source of Truth）
 * ---------------------------------------------------------------------------
 * 声明每个渠道的模型、能力、上下文窗口、额度提示。以下消费者共用这份表：
 *   - server.mjs        : /v1/models、/admin/channels
 *   - cross-router.mjs  : 跨渠道选模型
 *   - lib/index.js      : 面板 API
 *   - cordis.patch.yml  : DSH provider 模型清单（人工同步，注释标注）
 *
 * 模型 id 命名规范：<channel>/<model>，例如 doubao/seedream、kimi/k2。
 * 同时保留无前缀的旧 DeepSeek 模型 id（deepseek-*），向后兼容。
 */

import { CAP } from './base.mjs';
import { isChannelBanned, channelBan } from '../channel-ban.mjs';

/**
 * 各渠道静态定义。
 * quotaNote：额度展示文案（网页版大多无精确 API，展示的是「限制形态」）。
 */
export const CHANNELS = {
  deepseek: {
    id: 'deepseek',
    name: 'DeepSeek',
    display: 'DeepSeek 网页版',
    enabledByDefault: true,
    quotaNote: '网页版有每日额度与输入字数限制（2026-11 起）；精确余量上游不提供',
    models: [
      { id: 'deepseek-auto', name: '自动路由', caps: [CAP.CHAT, CAP.REASONING, CAP.SEARCH], ctx: 131072 },
      { id: 'deepseek-v4-flash', name: 'V4-Flash 极速', caps: [CAP.CHAT], ctx: 131072 },
      { id: 'deepseek-v4-pro', name: 'V4-Pro 专家', caps: [CAP.CHAT, CAP.REASONING], ctx: 131072 },
      { id: 'deepseek-v4-flash-search', name: 'V4-Flash 联网', caps: [CAP.CHAT, CAP.SEARCH], ctx: 131072 },
      { id: 'deepseek-v4-pro-search', name: 'V4-Pro 联网+专家', caps: [CAP.CHAT, CAP.REASONING, CAP.SEARCH], ctx: 131072 },
      { id: 'deepseek-v4-flash-vision-exp', name: 'V4-Flash 视觉', caps: [CAP.CHAT, CAP.VISION], ctx: 131072 },
    ],
  },
  doubao: {
    id: 'doubao',
    name: '豆包',
    display: '豆包（字节跳动）',
    enabledByDefault: true,
    quotaNote: '豆包网页版每日免费额度；生图/生视频单独计数，额度耗尽由号池切换',
    models: [
      { id: 'doubao/chat', name: '豆包 对话', caps: [CAP.CHAT, CAP.VISION, CAP.SEARCH], ctx: 131072 },
      { id: 'doubao/thinking', name: '豆包 思考', caps: [CAP.CHAT, CAP.REASONING, CAP.VISION, CAP.SEARCH], ctx: 131072 },
      { id: 'doubao/expert', name: '豆包 专家', caps: [CAP.CHAT, CAP.REASONING, CAP.SEARCH], ctx: 131072 },
      { id: 'doubao/search', name: '豆包 联网搜索', caps: [CAP.CHAT, CAP.SEARCH], ctx: 131072 },
      { id: 'doubao/seedream', name: '豆包 文生图(Seedream)', caps: [CAP.IMAGE_GEN, CAP.SEARCH], ctx: 4096 },
      { id: 'doubao/seedream-edit', name: '豆包 图生图(Seedream)', caps: [CAP.IMAGE_GEN, CAP.IMAGE_EDIT], ctx: 4096 },
    ],
  },
  qwen: {
    id: 'qwen',
    name: '千问',
    display: '通义千问（阿里）',
    enabledByDefault: true,
    quotaNote: 'chat.qwen.ai 网页版免费额度；登录态可查 usage；每日请求数软上限',
    models: [
      { id: 'qwen/plus', name: '千问 Plus', caps: [CAP.CHAT, CAP.SEARCH], ctx: 131072 },
      { id: 'qwen/max', name: '千问 Max', caps: [CAP.CHAT, CAP.REASONING, CAP.SEARCH], ctx: 131072 },
      { id: 'qwen/omni', name: '千问 Omni(视觉)', caps: [CAP.CHAT, CAP.VISION], ctx: 131072 },
      { id: 'qwen/image', name: '千问 文生图', caps: [CAP.IMAGE_GEN], ctx: 4096 },
      { id: 'qwen/image-edit', name: '千问 图生图', caps: [CAP.IMAGE_GEN, CAP.IMAGE_EDIT], ctx: 4096 },
    ],
  },
  kimi: {
    id: 'kimi',
    name: 'Kimi',
    display: 'Kimi（月之暗面）',
    enabledByDefault: true,
    quotaNote: 'Kimi 会员有更高额度/并发；免费账号有探索额度与消息条数限制，登录态可查订阅',
    models: [
      { id: 'kimi/k2', name: 'Kimi K2', caps: [CAP.CHAT, CAP.SEARCH], ctx: 262144 },
      { id: 'kimi/k2.5', name: 'Kimi K2.5', caps: [CAP.CHAT, CAP.REASONING, CAP.SEARCH], ctx: 262144 },
      { id: 'kimi/k3', name: 'Kimi K3 (Agent)', caps: [CAP.CHAT, CAP.REASONING], ctx: 262144 },
      { id: 'kimi/vision', name: 'Kimi 识图', caps: [CAP.CHAT, CAP.VISION], ctx: 262144 },
    ],
  },
  yuanbao: {
    id: 'yuanbao',
    name: '腾讯元宝',
    display: '腾讯元宝（混元/DeepSeek）',
    enabledByDefault: true,
    quotaNote: '元宝网页版免费额度；生图一次约 4 张单独计数；官方智能体各自会话',
    models: [
      { id: 'yuanbao/hy4', name: '元宝 Hunyuan-4', caps: [CAP.CHAT, CAP.REASONING], ctx: 131072 },
      { id: 'yuanbao/deepseek', name: '元宝 DeepSeek', caps: [CAP.CHAT, CAP.REASONING, CAP.SEARCH], ctx: 131072 },
      { id: 'yuanbao/search', name: '元宝 联网', caps: [CAP.CHAT, CAP.SEARCH], ctx: 131072 },
      { id: 'yuanbao/vision', name: '元宝 识图', caps: [CAP.CHAT, CAP.VISION], ctx: 131072 },
      { id: 'yuanbao/t2i', name: '元宝 文生图', caps: [CAP.IMAGE_GEN], ctx: 4096 },
      { id: 'yuanbao/i2i', name: '元宝 图生图', caps: [CAP.IMAGE_GEN, CAP.IMAGE_EDIT], ctx: 4096 },
    ],
  },
  spark: {
    id: 'spark',
    name: '讯飞星火',
    display: '讯飞星火（iFlytek）',
    enabledByDefault: true,
    quotaNote: '星火网页版有免费额度与单次/每日字数限制；ssoSessionId 失效需重登',
    models: [
      { id: 'spark/chat', name: '星火 对话', caps: [CAP.CHAT, CAP.SEARCH], ctx: 131072 },
      { id: 'spark/x2', name: '星火 X2', caps: [CAP.CHAT, CAP.REASONING], ctx: 131072 },
      { id: 'spark/agent', name: '星火 智能体', caps: [CAP.CHAT], ctx: 131072 },
      { id: 'spark/draw', name: '星火 AI 绘图', caps: [CAP.IMAGE_GEN], ctx: 4096 },
      { id: 'spark/vision', name: '星火 图像解析', caps: [CAP.CHAT, CAP.VISION], ctx: 131072 },
    ],
  },
};

/** 跨渠道统一自动路由入口模型 */
export const AUTO_MODEL_ID = 'auto';
export const AUTO_MODEL = {
  id: AUTO_MODEL_ID,
  name: '全渠道自动路由(推荐)',
  caps: [CAP.CHAT, CAP.REASONING, CAP.SEARCH, CAP.VISION, CAP.IMAGE_GEN],
  ctx: 262144,
};

/** 展开为 /v1/models 的扁平列表 */
export function allModels() {
  const out = [];
  for (const ch of Object.values(CHANNELS)) {
    if (isChannelBanned(ch.id)) continue;
    for (const m of ch.models) {
      out.push({
        id: m.id,
        name: `${ch.name} · ${m.name}`,
        object: 'model',
        created: 1700000000,
        owned_by: `${ch.id}-web`,
        channel: ch.id,
        channelName: ch.name,
        capabilities: m.caps,
        contextWindow: m.ctx,
      });
    }
  }
  out.push({
    id: AUTO_MODEL.id,
    name: AUTO_MODEL.name,
    object: 'model',
    created: 1700000000,
    owned_by: 'multi-web',
    channel: 'auto',
    channelName: '自动路由',
    capabilities: AUTO_MODEL.caps,
    contextWindow: AUTO_MODEL.ctx,
  });
  // 旧别名兼容
  out.push(
    { id: 'deepseek-chat', name: 'DeepSeek V4-Flash(别名)', object: 'model', created: 1700000000, owned_by: 'deepseek-web', channel: 'deepseek', capabilities: [CAP.CHAT], contextWindow: 131072 },
    { id: 'deepseek-reasoner', name: 'DeepSeek V4-Pro(别名)', object: 'model', created: 1700000000, owned_by: 'deepseek-web', channel: 'deepseek', capabilities: [CAP.CHAT, CAP.REASONING], contextWindow: 131072 },
  );
  return out;
}

/** 由模型 id 推断渠道 */
export function channelOf(modelId) {
  const m = String(modelId || '');
  if (!m || m === AUTO_MODEL_ID || m === 'auto') return 'auto';
  if (m.includes('/')) return m.split('/')[0];
  if (m.startsWith('deepseek')) return 'deepseek';
  return 'deepseek';
}

/** 找模型定义（支持跨全部渠道 + 别名） */
export function findModel(modelId) {
  const id = String(modelId || '');
  if (id === AUTO_MODEL_ID) return { ...AUTO_MODEL, channel: 'auto' };
  if (id === 'deepseek-chat') return { ...CHANNELS.deepseek.models.find((m) => m.id === 'deepseek-v4-flash'), channel: 'deepseek' };
  if (id === 'deepseek-reasoner') return { ...CHANNELS.deepseek.models.find((m) => m.id === 'deepseek-v4-pro'), channel: 'deepseek' };
  for (const ch of Object.values(CHANNELS)) {
    const hit = ch.models.find((m) => m.id === id);
    if (hit) return { ...hit, channel: ch.id, channelName: ch.name };
  }
  return null;
}

/** 面板/API 用的渠道摘要（不含凭据） */
export function channelSummaries(config = {}) {
  const enabled = config.channelsEnabled || {};
  return Object.values(CHANNELS).map((ch) => {
    const ban = channelBan(ch.id);
    return {
      id: ch.id,
      name: ch.name,
      display: ch.display,
      enabled: ban ? false : enabled[ch.id] !== false,
      banned: !!ban,
      banReason: ban ? ban.reason : '',
      banSince: ban ? ban.since : '',
      modelCount: ch.models.length,
      capabilities: [...new Set(ch.models.flatMap((m) => m.caps))],
      quotaNote: ch.quotaNote,
    };
  });
}
