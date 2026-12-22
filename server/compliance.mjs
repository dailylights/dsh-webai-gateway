/**
 * 渠道服务条款与使用强度护栏（v4.3）
 * ===========================================================================
 * 目的：把 README 里的「网页版反代有风控/合规风险」变成面板可见、可确认的运行时护栏。
 *   - 每个渠道的条款风险等级与摘要；
 *   - 使用强度评估：按当日请求量 / 活跃账号数 / 单号 RPM 给出 info/warn/critical；
 *   - 高使用强度时返回二次确认标记（面板弹确认），并支持记录「已知晓」(tosAckAt)。
 * 纯函数，不涉及真实法律意见；仅风险提示与产品护栏。
 */

export const CHANNEL_RISK = {
  deepseek: {
    level: 'medium',
    label: '中等',
    auth: 'userToken（登录态）',
    summary: '网页版仅面向个人交互使用，自动化高频调用可能触发限流或封禁；请控制频率、避免多开并发。',
    officialAlt: 'DeepSeek 官方 API（platform.deepseek.com，按量计费，稳定且有 SLA）',
  },
  doubao: {
    level: 'high',
    label: '较高',
    auth: 'sessionid Cookie（约 30 天）',
    summary: '豆包网页端带 a_bogus / msToken 签名与设备风控，第三方自动化适配容易失效；高频使用可能触发验证码或账号限制。',
    officialAlt: '火山方舟（volcengine.com）官方 API',
  },
  qwen: {
    level: 'medium',
    label: '中等',
    auth: 'access_token + refresh cookie',
    summary: '通义千问网页版支持 token 续期，但网页端接口无稳定性承诺；批量请求可能被限流。',
    officialAlt: '阿里云百炼 DashScope 官方 API',
  },
  kimi: {
    level: 'high',
    label: '较高',
    auth: 'kimi-auth / refresh_token',
    summary: 'Kimi 网页版有额度限制与 Agent 场景风控；refresh_token 泄露等同于账号泄露，请仅在本地保存。',
    officialAlt: 'Moonshot 开放平台官方 API（platform.moonshot.cn）',
  },
  yuanbao: {
    level: 'high',
    label: '较高',
    auth: '登录 Cookie / token',
    summary: '腾讯元宝网页端接口未公开，协议变更频繁；自动化调用可能受限，建议优先使用官方 API 或低频率使用。',
    officialAlt: '腾讯云混元官方 API',
  },
  spark: {
    level: 'high',
    label: '较高',
    auth: '登录 Cookie',
    summary: '讯飞星火网页端有会话与频率校验；非官方接口调用存在服务条款风险。',
    officialAlt: '讯飞星火开放平台官方 API',
  },
};

export function channelRisk(channel) {
  return CHANNEL_RISK[String(channel || '').toLowerCase()] || {
    level: 'medium', label: '中等', auth: '登录态', summary: '非官方网页端接口，请注意使用频率与账号安全。', officialAlt: '对应平台官方 API',
  };
}

/** 返回所有渠道风险矩阵（面板展示） */
export function complianceMatrix() {
  return Object.entries(CHANNEL_RISK).map(([channel, info]) => ({ channel, ...info }));
}

/**
 * 评估当前使用强度。
 * @param {object} opts { cfg, metrics, accounts, now }
 * @returns { level: 'ok'|'notice'|'warn', score, reasons[], confirmRequired, ack }
 */
export function assessUsage({ cfg = {}, metrics = {}, accounts = [], now = Date.now() } = {}) {
  const total = Number(metrics?.total) || 0;
  const activeAccounts = (Array.isArray(accounts) ? accounts : []).filter((a) => !a.disabled && a.status !== 'authExpired').length;
  const rpmLimit = Number(cfg.abPerAccountRpm) || 20;
  const reasons = [];
  let level = 'ok';
  let score = 0;

  const dailyCap = Number(cfg.tosWarnDailyRequests) || 300;
  if (total >= dailyCap * 2) { score += 40; reasons.push(`累计请求 ${total} 已超过 ${dailyCap * 2} 次，触发风控与限流的概率显著升高`); level = 'warn'; }
  else if (total >= dailyCap) { score += 20; reasons.push(`累计请求 ${total} 已超过建议阈值 ${dailyCap} 次`); if (level === 'ok') level = 'notice'; }

  if (activeAccounts > 0 && total > 0 && total / Math.max(1, activeAccounts) > 150) {
    score += 25;
    reasons.push(`单账号平均请求 ${Math.round(total / activeAccounts)} 次，建议增加低频备用号或降低调用量`);
    level = 'warn';
  }
  if (rpmLimit > 15) {
    score += 10;
    reasons.push(`每账号 RPM 上限设为 ${rpmLimit}（默认 20），高频设置更容易触发限流`);
    if (level === 'ok') level = 'notice';
  }
  if ((cfg.humanRhythm === false) || (cfg.nightQuiet === false)) {
    score += 10;
    reasons.push('已关闭拟人节律或夜间静默，机器特征更明显');
    if (level === 'ok') level = 'notice';
  }
  const highRiskEnabled = ['doubao', 'kimi', 'yuanbao', 'spark'].filter((c) => cfg.channelsEnabled?.[c] !== false);
  if (highRiskEnabled.length && level !== 'ok') {
    reasons.push('当前启用了高风险网页渠道：' + highRiskEnabled.join(' / ') + '，可考虑切换「仅官方 API」或降低频率');
  }

  const ackAt = Number(cfg.tosAckAt) || 0;
  // 确认在 30 天内有效；强度变化到 warn 时会再次要求确认？改为确认一次后长期有效，但 warn 仍展示提示
  const ackValid = ackAt > 0 && now - ackAt < 30 * 24 * 3600 * 1000;
  const confirmRequired = level === 'warn' && !ackValid;
  return {
    level,
    score: Math.min(100, score),
    reasons,
    confirmRequired,
    ack: { at: ackAt || 0, valid: ackValid },
    thresholds: { dailyWarn: dailyCap, dailyStrong: dailyCap * 2, rpmLimit },
  };
}

/** 给「仅官方 API」模式提供建议：关闭全部网页渠道，保留官方 API 直连（需用户自行配置 base url） */
export function officialOnlySuggestion() {
  return {
    title: '仅使用官方 API',
    steps: [
      '在「模型·路由」中关闭 deepseek / doubao / qwen / kimi / yuanbao / spark 网页渠道',
      '把客户端 Base URL 改为对应平台官方 API（如 https://api.deepseek.com / https://api.moonshot.cn）',
      '若仍希望保留本地网关协议转换，可将官方 API 地址填入对应渠道的 base 覆盖项（如 kimiBase）并仅启用该渠道',
    ],
  };
}
