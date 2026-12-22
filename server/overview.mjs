/**
 * 总览聚合（管理面板「总览」页的数据源）
 * ===========================================================================
 * 把分散在注册表 / 账号池 / 指标 / 防封引擎 / 配置里的信息汇总成一份
 * 「一眼看清插件能力与运行状态」的快照，供 lib/index.js 与 server.mjs 共用。
 *
 * 特点：
 *   - 纯函数、零网络、零文件写入；不读任何凭据；
 *   - 引擎在线时由 server.mjs 提供带实时指标的版本；引擎休眠时由 gate
 *     用本地数据生成降级版本（metrics 为空、engineOnline=false）。
 */

import { CHANNELS, allModels, channelSummaries, AUTO_MODEL } from './providers/registry.mjs';
import { CAP } from './providers/base.mjs';
import { isAccountUsable } from './account-router.mjs';

/** 渠道能力矩阵（渠道 × 能力 + v4.0 协议覆盖） */
function capabilityMatrix() {
  const caps = [CAP.CHAT, CAP.REASONING, CAP.SEARCH, CAP.VISION, CAP.IMAGE_GEN, CAP.IMAGE_EDIT];
  return Object.values(CHANNELS).map((ch) => {
    const set = new Set(ch.models.flatMap((m) => m.caps || []));
    const flags = {};
    for (const c of caps) flags[c] = set.has(c);
    // v4.0 协议覆盖：OpenAI Chat / Anthropic Messages / Responses API 由网关统一提供；
    // Images 取决于渠道是否具备文生图能力；工具调用（Tools）当前仅 DeepSeek 引擎完整支持。
    const protocols = {
      openai: true,
      anthropic: true,
      responses: true,
      images: flags[CAP.IMAGE_GEN],
      tools: ch.id === 'deepseek',
    };
    return {
      id: ch.id,
      name: ch.name,
      display: ch.display,
      modelCount: ch.models.length,
      flags,
      caps: caps.filter((c) => set.has(c)),
      protocols,
    };
  });
}

/** 功能清单：面板展示「已具备的能力」（与 docs/COMPETITIVE-ANALYSIS.md 对应） */
export const FEATURES = [
  {
    group: '渠道与模型',
    items: [
      { name: '6 大网页版统一反代', desc: 'DeepSeek / 豆包 / 千问 / Kimi / 腾讯元宝 / 讯飞星火', badge: '35 模型' },
      { name: 'OpenAI + Anthropic 双协议', desc: '/v1/chat/completions 与 /v1/messages 同端口可用', badge: '双协议' },
      { name: 'Responses API + 续聊快照', desc: '/v1/responses，previous_response_id 映射历史会话', badge: 'v4.0' },
      { name: '严格模型模式', desc: 'strictModel：模型不可用返回 503 而非静默降级', badge: '可开关' },
      { name: '模型别名 / 重定向', desc: 'modelAliases 把客户端模型名映射到任意已接入模型', badge: '中转站核心' },
      { name: '文生图 / 图生图 / 识图', desc: '/v1/images/generations + 多模态视觉适配', badge: '多模态' },
      { name: '随 DSH 引擎启动', desc: 'gate + 按需拉起引擎 + 空闲休眠，只监听回环', badge: 'DSH 原生' },
    ],
  },
  {
    group: '智能路由',
    items: [
      { name: '跨渠道内容自动路由', desc: '按问题内容自动分配渠道 + 模型（生图/识图/联网/推理/简单）', badge: '独有' },
      { name: '路由判断模型可调', desc: 'rules 零成本规则 / llm 判断（任意模型），失败自动回退', badge: 'rules · llm' },
      { name: 'DeepSeek 内容选模型', desc: 'deepseek-auto 按复杂度选 flash / pro / 联网 / 视觉', badge: '可开关' },
      { name: '账号级自动路由', desc: 'idle-first / health-first / least-fail / round-robin，会话粘原号', badge: '可开关' },
      { name: '调度预设 + 账号 RPM', desc: '均衡 / 防风控优先 / 严格间隔；每账号独立 RPM 上限', badge: 'v4.0' },
      { name: '渠道权重与配额偏好', desc: 'channelWeights 调偏好，preferFreeQuota 避开无号/冷却渠道', badge: '可调' },
    ],
  },
  {
    group: '防封引擎',
    items: [
      { name: '三级配额（分 / 时 / 日）', desc: '滑动窗口；分钟级挡突发，夜间节律自动降档', badge: '全渠道' },
      { name: '熔断绝对时钟', desc: '冷却按墙上时钟持久化，重启不加刑；成功即解除', badge: '独有' },
      { name: '风控信号分级', desc: '技术性错误不计风控；429 优先于封禁；空流=软限流', badge: '精确' },
      { name: '失败退避 + 抖动', desc: '连续失败间隔 ×2 放大、成功折半，带随机抖动', badge: 'AIMD' },
      { name: '六类风控信号', desc: 'technical / soft_rate / hard_rate / ban_suspected / ban_confirmed / auth_expired，各自独立动作', badge: 'v4.0' },
      { name: '熔断器三态', desc: 'CLOSED / OPEN / HALF_OPEN 单次探测，成功恢复、失败延长', badge: 'v4.0' },
      { name: 'Token 续期调度 + 每日探活', desc: '过期前静默刷新（夜间跳过）；可选每日首请求探活', badge: 'v4.0' },
      { name: '指纹自洽审计', desc: 'UA ↔ ClientHints ↔ 平台 ↔ 时区 ↔ 设备参数一致性检查', badge: '只审计不伪造' },
      { name: '设备身份独立性审计', desc: '每账号独立 device_id：独立 / 缺失 / 疑似复用 一目了然', badge: 'v4.0' },
      { name: '自适应日预算 AIMD', desc: '命中真风控回撤预算，连续成功缓慢回补', badge: '可调' },
    ],
  },
  {
    group: '可观测与运维',
    items: [
      { name: '请求 ID + 流式心跳', desc: 'X-DSW-Request-Id 贯穿全链路；SSE 注释心跳防中间层断连', badge: 'v4.0' },
      { name: '请求指标与延迟分位', desc: '总数 / 成功率 / P50 / P95 / Token 累计 / 最近请求流水', badge: '实时' },
      { name: '风控信号 · 熔断 · 续期计数', desc: '六类信号计数、三态熔断统计、续期成败、严格模式拒绝', badge: 'v4.0 新增' },
      { name: '分渠道 · 分模型 · 分规则统计', desc: '看清流量去向与各规则命中情况', badge: '本版新增' },
      { name: '号池健康分与额度展示', desc: '每账号健康分、冷却、失败次数、额度上限标注', badge: '每号可见' },
      { name: '调用台账与用量', desc: '按小时统计各渠道用量与调用记录', badge: '本地' },
      { name: '指纹审计 / 防封快照', desc: '每号三级配额水位、退避倍数、风险类型', badge: '可视' },
    ],
  },
];

/** 与同类项目对标后的差异化亮点（展示用） */
export const HIGHLIGHTS = [
  { title: '跨渠道智能路由', desc: '同类 free-api / 单站中转均为单平台；本插件按内容在 6 家间调度' },
  { title: '双路由开关', desc: '内容选模型与账号选号可分别开关，策略可选' },
  { title: '防封六道防线', desc: '三级配额 / 绝对时钟熔断 / 风控分级 / 退避 / 指纹审计 / 夜间节律' },
  { title: 'DSH 原生集成', desc: 'cordis patch 注册模型、随引擎启动、原生设置面板' },
];

function pct(ok, total) {
  return total ? Math.round((ok / total) * 1000) / 10 : 0;
}

/**
 * @param {object} p
 * @param {object} p.cfg      当前配置（loadConfig()）
 * @param {Array}  p.accounts 账号列表（listAccounts()）
 * @param {object} p.metrics  指标快照（metrics.snapshot()）
 * @param {object} p.antiban  防封摘要（{ enabled, cooling, suspected, fingerprintOk, issues }）
 * @param {object} p.extra    其他元信息（version / gateway / engineOnline / port 等）
 */
export function buildOverview({ cfg = {}, accounts = [], metrics = null, antiban = null, extra = {} } = {}) {
  const now = Date.now();
  const m = metrics || {
    total: 0, ok: 0, err: 0, successRate: 0,
    byKind: {}, byChannel: {}, byModel: {}, byRule: {},
    tokens: { prompt: 0, completion: 0, total: 0 },
    latency: { count: 0, avg: 0, p50: 0, p95: 0, max: 0 },
    recent: [], lastError: null,
    riskSignals: { technical: 0, soft_rate: 0, hard_rate: 0, ban_suspected: 0, ban_confirmed: 0, auth_expired: 0 },
    refresh: { ok: 0, fail: 0, skipped: 0 },
    strictModelRejections: 0,
    process: null,
  };

  const sums = channelSummaries(cfg);
  const byChAccounts = {};
  for (const a of accounts) {
    const ch = a.channel || 'deepseek';
    (byChAccounts[ch] ||= []).push(a);
  }

  let accountsUsable = 0;
  let accountsCooling = 0;
  let accountsAbnormal = 0;
  for (const a of accounts) {
    const cooling = (a.cooldownUntil && a.cooldownUntil > now) || (a.mutedUntil && a.mutedUntil > now);
    if (a.status === 'authExpired' || a.disabled || a.banned) { accountsAbnormal++; continue; }
    if (cooling) { accountsCooling++; continue; }
    if (isAccountUsable({ ...a, mutedUntil: a.mutedUntil }, now)) accountsUsable++;
  }

  const channels = sums.map((c) => {
    const accs = byChAccounts[c.id] || [];
    const usable = accs.filter((a) => isAccountUsable({ ...a, mutedUntil: a.mutedUntil }, now) && !a.disabled && a.status !== 'authExpired').length;
    const cs = m.byChannel[c.id] || { total: 0, ok: 0, err: 0, msSum: 0, tokens: 0 };
    const ch = CHANNELS[c.id];
    return {
      id: c.id,
      name: c.name,
      display: c.display,
      enabled: c.enabled,
      banned: c.banned === true,
      banReason: c.banReason || '',
      ready: c.enabled && usable > 0,
      accountCount: accs.length,
      usableAccounts: usable,
      modelCount: c.banned ? 0 : c.modelCount,
      models: c.banned ? [] : (ch?.models || []).map((x) => ({ id: x.id, name: x.name, caps: x.caps, ctx: x.ctx })),
      capabilities: c.capabilities,
      quotaNote: c.quotaNote,
      requests: cs.total,
      ok: cs.ok,
      err: cs.err,
      successRate: pct(cs.ok, cs.total),
      avgMs: cs.total ? Math.round(cs.msSum / cs.total) : 0,
      tokens: cs.tokens || 0,
    };
  });

  const channelsEnabled = channels.filter((c) => c.enabled).length;
  const channelsReady = channels.filter((c) => c.ready).length;
  const catalog = [
    ...allModels().map((x) => ({
      id: x.id,
      name: x.name,
      channel: x.channel,
      channelName: x.channelName || x.channel,
      capabilities: x.capabilities || [],
      contextWindow: x.contextWindow || 0,
    })),
    {
      id: AUTO_MODEL.id,
      name: AUTO_MODEL.name,
      channel: 'auto',
      channelName: '全渠道自动路由',
      capabilities: AUTO_MODEL.caps,
      contextWindow: AUTO_MODEL.ctx,
    },
  ];

  const ruleStats = Object.entries(m.byRule || {}).map(([rule, s]) => ({
    rule,
    total: s.total,
    ok: s.ok,
    err: s.err,
    successRate: pct(s.ok, s.total),
  })).sort((a, b) => b.total - a.total);

  const cc = cfg.crossRouter !== false;
  const ar = cfg.accountRouter !== false;
  const mr = cfg.autoRouter !== false;

  return {
    meta: {
      now,
      generatedAt: new Date(now).toISOString(),
      version: extra.version || '',
      gateway: extra.gateway || 'gate',
      engineOnline: extra.engineOnline !== false,
      port: extra.port || null,
    },
    summary: {
      channelsTotal: channels.length,
      channelsEnabled,
      channelsReady,
      modelsTotal: catalog.length,
      accountsTotal: accounts.length,
      accountsUsable,
      accountsCooling,
      accountsAbnormal,
      requestsTotal: m.total,
      requestsOk: m.ok,
      requestsErr: m.err,
      successRate: m.total ? pct(m.ok, m.total) : 0,
      tokensTotal: m.tokens?.total || 0,
      latencyAvg: m.latency?.avg || 0,
      latencyP95: m.latency?.p95 || 0,
      latencyP50: m.latency?.p50 || 0,
      // v4.0 可观测性摘要
      deviceCoverage: antiban?.deviceAudit?.coverage ?? null,
      strictRejections: m.strictModelRejections || 0,
      refreshOk: m.refresh?.ok || 0,
      refreshFail: m.refresh?.fail || 0,
      openCircuits: (antiban?.circuitStates?.OPEN || 0) + (antiban?.circuitStates?.HALF_OPEN || 0),
    },
    resource: m.process || null,
    metrics: {
      total: m.total,
      ok: m.ok,
      err: m.err,
      successRate: m.successRate || 0,
      byKind: m.byKind || {},
      byChannel: m.byChannel || {},
      byModel: m.byModel || {},
      byRule: m.byRule || {},
      tokens: m.tokens || { prompt: 0, completion: 0, total: 0 },
      latency: m.latency || { count: 0, avg: 0, p50: 0, p95: 0, max: 0 },
      recent: m.recent || [],
      lastError: m.lastError || null,
      riskSignals: m.riskSignals || {},
      refresh: m.refresh || { ok: 0, fail: 0, skipped: 0 },
      strictModelRejections: m.strictModelRejections || 0,
      circuitStates: (antiban && antiban.circuitStates) || { CLOSED: accountsUsable, OPEN: 0, HALF_OPEN: 0 },
      deviceAudit: (antiban && antiban.deviceAudit) || null,
    },
    routing: {
      modelRouter: { enabled: mr, defaultModel: 'deepseek-auto' },
      accountRouter: { enabled: ar, strategy: cfg.accountRouterStrategy || 'idle-first' },
      crossRouter: {
        enabled: cc,
        judge: cfg.routeJudge || 'rules',
        judgeModel: cfg.routeJudgeModel || 'deepseek-v4-flash',
        weights: cfg.channelWeights || {},
        preferFreeQuota: cfg.preferFreeQuota !== false,
      },
      preset: cfg.routingPreset || 'balanced',
      strictModel: cfg.strictModel === true,
      ruleStats,
    },
    channels,
    capabilityMatrix: capabilityMatrix(),
    modelCatalog: catalog,
    antiban: antiban || {
      enabled: cfg.antibanEngine !== false,
      cooling: accountsCooling,
      suspected: 0,
      fingerprintOk: true,
      issues: [],
      circuitStates: { CLOSED: accounts.length, OPEN: 0, HALF_OPEN: 0 },
      deviceAudit: null,
    },
    features: FEATURES,
    highlights: HIGHLIGHTS,
  };
}
