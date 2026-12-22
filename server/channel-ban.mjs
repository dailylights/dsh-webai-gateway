/**
 * 渠道封禁表（单一事实源）
 * ---------------------------------------------------------------------------
 * v4.6.0 起用于「临时封禁」渠道：被封禁的渠道在运行时被全链路隔绝——
 *   - 配置层：channelsEnabled 强制为 false（即使配置/面板写入 true 也会被归一化）
 *   - 目录层：/v1/models、DSH 模型注册（cordis.patch.yml）不再暴露该渠道模型
 *   - 路由层：auto 跨渠道路由、生图/图生图候选、账号路由均跳过
 *   - 请求层：显式请求该渠道模型返回 403 CHANNEL_BANNED（不静默降级）
 *   - 面板：渠道卡片显示「已封禁」+ 原因，开关/添加账号均禁用
 *   - 调度层：token 续期、自动签到跳过该渠道账号
 * 已有账号数据保留在账号库中（只冻结、不删除），解封后可直接恢复。
 *
 * 解封方式：从 BANNED_CHANNELS 移除对应条目，同步 cordis.patch.yml 与测试后重新发布。
 */

export const BANNED_CHANNELS = {
  yuanbao: {
    since: '4.6.0',
    bannedAt: '2026-12-23',
    reason: '内置 QIMEI 签名模块来自腾讯网页前端代码（许可与合规存疑）且随网页改版易失效；暂停渠道，等待独立重构评估',
  },
};

export const BANNED_CHANNEL_IDS = Object.keys(BANNED_CHANNELS);

/** 渠道是否被封禁 */
export function isChannelBanned(id) {
  return Object.prototype.hasOwnProperty.call(BANNED_CHANNELS, String(id || ''));
}

/** 取封禁信息（未封禁返回 null） */
export function channelBan(id) {
  return isChannelBanned(id) ? BANNED_CHANNELS[String(id)] : null;
}

/** 渠道有效启用状态：封禁一律视为关闭 */
export function channelEffectivelyEnabled(config, id) {
  if (isChannelBanned(id)) return false;
  return config?.channelsEnabled?.[id] !== false;
}

/** 面向客户端/面板的封禁错误文案 */
export function bannedChannelMessage(id) {
  const ban = channelBan(id);
  if (!ban) return '';
  return `渠道 ${id} 已被临时封禁（自 v${ban.since}）：${ban.reason}。请改用其它渠道模型或 auto 自动路由。`;
}
