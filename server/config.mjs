// 运行配置：settings 界面改的就是这一个文件（唯一事实源）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BANNED_CHANNEL_IDS, isChannelBanned } from './channel-ban.mjs';

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 状态目录放在 DSH 用户目录下，而不是插件包内：升级/重装插件包时数据不会跟着被替换掉。
const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
// v4.2 项目更名：状态目录改为 storages/dsh-webai-gateway。
// 兼容旧环境变量 DSH_DEEPSEEK_WEB_STATE 与旧目录 storages/dsh-deepseek-web（首次启动自动迁移，不丢账号/配置）。
export const STATE_DIR =
  process.env.DSH_WEBAI_GATEWAY_STATE ||
  process.env.DSH_DEEPSEEK_WEB_STATE ||
  path.join(DSH_HOME, 'storages', 'dsh-webai-gateway');
const PREVIOUS_STATE_DIR = path.join(DSH_HOME, 'storages', 'dsh-deepseek-web');
// 老版本把状态放在插件包内（<pkg>/state），首次启动时迁移过来，避免升级后「数据全没了」
const LEGACY_STATE_DIR = path.join(PKG_ROOT, 'state');
export const CONFIG_FILE = path.join(STATE_DIR, 'config.json');

// 配置版本：用于一次性迁移（v1 = 1.0.56 及以前，transport 默认 browser；v2 = 1.0.57 起默认 auto）
export const CONFIG_VERSION = 2;

export const DEFAULTS = {
  configVersion: CONFIG_VERSION,
  autoStart: true, // 首次调用时自动拉起引擎
  // ===== 响应缓存（默认关闭）：只缓存非流式、无工具、无图片的对话结果 =====
  // 命中时响应头 X-DSW-Cache: HIT；ttlSec 过期后重新请求上游。
  responseCache: { enabled: false, ttlSec: 300, maxEntries: 200 },
  // ===== OpenAI 兼容接入密钥（为空 = 不鉴权，保持本机旧行为）=====
  // [{ id, key, label, dailyQuota, rpm }]，dailyQuota/rpm 为 0 表示不限。
  apiKeys: [],
  // 智能自动路由：按请求内容自动选 flash / pro / 联网 / 视觉模型。
  // deepseek-auto 为自动路由入口；图片请求强制走视觉模型。
  autoRouter: true,
  smartUpgrade: false, // 显式选 flash 时是否按复杂度升级到 pro（默认尊重显式选择）

  // ===== 多渠道扩展（豆包/千问/Kimi/元宝/星火） =====
  // 跨渠道自动路由：按请求内容分配到合适渠道+模型；auto 模型为入口。
  crossRouter: true,
  // 判断引擎：rules（规则，零成本，默认）| llm（用 routeJudgeModel 做分类，失败回退 rules）
  routeJudge: 'rules',
  routeJudgeModel: 'deepseek-v4-flash', // llm 模式使用的判断模型（可调）
  routeJudgeTemperature: 0,
  // 渠道开关（false = 该渠道不参与路由、账号不调度）。v4.6.0 起元宝被 channel-ban.mjs 临时封禁，恒为 false
  channelsEnabled: { deepseek: true, doubao: true, qwen: true, kimi: true, yuanbao: false, spark: true },
  // 渠道人工偏好权重（数字越大越优先），路由打分时叠加
  channelWeights: {},
  preferFreeQuota: true, // 路由时避开无账号/冷却中的渠道
  // 生图渠道优先级（auto 生图时按顺序挑第一个可用）
  imageChannelOrder: ['doubao', 'yuanbao', 'qwen', 'spark'],
  // 外部 bridge（豆包/元宝签名失效时，指向自部署 free-api 的 /v1）
  doubaoBridgeUrl: '',
  yuanbaoBridgeUrl: '',
  // 可选上游 base 覆盖（协议改版时无需改代码）
  kimiBase: '', qwenBase: '', sparkBase: '',
  // 账号级自动路由：每次请求按健康度 / 空闲度 / 冷却状态自动选可用账号。
  // idle-first（默认，对标实测：空闲最久优先让号池自然摊薄）/
  // health-first（健康分最高优先）/ least-fail（失败最少优先）/ round-robin（旧轮询行为）。
  // 会话归属账号始终优先，保证同一 web 会话不被跨号打散。
  accountRouter: true,
  accountRouterStrategy: 'idle-first',
  // v4.0 调度预设：balanced（默认）/ anti_ban_first（RPM 余量优先）/ strict_interval（最久未用优先）
  routingPreset: 'balanced',
  // v4.0 严格模型模式：显式模型不可用时返回 503 而非静默降级（避免客户端误以为在用目标模型）
  strictModel: false,
  // v4.0 账号级 RPM 上限（每分钟每账号，独立于全局三级配额）
  abPerAccountRpm: 20,
  // v4.0 硬限流冷却基数（429 无 retry-after / 403 限流语义；连续命中放大）
  hardRateCooldownMs: 30 * 60 * 1000,
  // v4.0 流式心跳：delta 间隔超过该值发送 SSE 注释心跳（0 = 关闭）
  streamHeartbeatMs: 15000,
  // v4.0 token 续期调度器（支持静默续期的渠道在过期前主动刷新）
  refreshScheduler: true,
  refreshLeadMs: 10 * 60 * 1000,
  refreshCheckMs: 60 * 1000,
  // v4.0 每日首请求探活（每天首次使用某账号前先检查 token 有效性；默认关）
  dailyProbe: false,
  // 账号级路由状态回显：在响应头 X-DSW-Account 返回本次实际账号（便于观测，默认开）
  accountRouterHeader: true,
  // 风控自适应日预算（AIMD）：命中限流/禁言等真风控信号时按系数回撤，连续成功后缓慢回补。
  // 上限只是天花板，AIMD 让账号自己收敛到安全水位，降低「日总量高 = 自动化」的判定风险。
  adaptiveBudget: true,
  adaptiveBudgetFloor: 60, // 回撤下限（条/24h），不低于此值
  // 高级防封引擎（v3.0）：三级配额(分/时/日)+熔断绝对时钟+失败退避+指纹自洽审计。
  // 分钟级最强约束(默认3/min)；日级用 dailyMsgs。关闭则退回 v2 的节奏层。
  antibanEngine: true,
  abMaxPerMinute: 3,
  abMaxPerHour: 45,
  abQuotaWaitMaxMs: 25000,
  // 指纹自洽审计的可选参数（留空 = 跳过该项检查；只审计与提示，不伪造、不改动实际请求头）
  fingerprintUA: '',
  fingerprintPlatform: '',
  fingerprintSecChPlatform: '',
  fingerprintSecChUa: '',
  fingerprintDeviceMemory: 0,
  fingerprintTimezone: '',
  fingerprintLanguage: '',
  // 模型别名/重定向（中转站核心功能）：把客户端的模型名映射到本插件模型。
  // 例：{"gpt-4o":"deepseek-v4-pro","claude-sonnet-4":"kimi/k2.5"}，便于已有客户端无缝迁移。
  modelAliases: {},
  // 下载浏览器内核时的并发分片数：0 = 自动（先测单流，慢才并发）；1 = 单流；2~16 = 强制
  engineThreads: 0,
  idleStopMs: 10 * 60 * 1000, // 空闲多久关停引擎
  // 同一账号两次请求的间隔：**随机区间**（min~max）。固定间隔方差≈0，统计上就是「定时器特征」，
  // 真人打字不是等距的 —— 参考实现用 2000~4000ms 随机区间（cuckoo-code 从未被风控）。
  sendGapMs: 2500,
  sendGapMaxMs: 4500,
  // 请求模式：raw 原始（提示词原样、不加额外说明）| safe 保险（提示词里插使用规范 + 更慢更保守）
  requestMode: 'raw',
  // 提示词形态：human = 把对话写成「我：/你：」的人话（默认）；api = 旧的整段 OpenAI 请求体 JSON。
  // 站点看到的是用户消息，一条以 {"model":"deepseek-web","messages":[ 开头的消息，形状本身就是「我是代理」。
  promptStyle: 'human',
  // 传输层：browser 走真实 Chromium 页面发请求（TLS/JA4 指纹 = 浏览器，PoW 也在页面里解）
  //         node 直连（旧实现，Node 的 TLS 指纹能被判成非浏览器；B 站/风控侧更易识别）
  // 参考实现 0.7.0 起把浏览器列为**破坏性变更的默认**：auto = 优先真实浏览器，起不来才退回 Node（并在设置页亮红字）。
  // 想强制「没浏览器就报错、不许回退」选 browser；想彻底用旧实现选 node。
  transport: 'auto',
  // 自定义浏览器可执行文件路径（自动探测找不到、或想指定某个版本时填）。空 = 自动探测。
  browserPath: '',
  // native 传输用的 Python 解释器路径（空 = 自动找 python3；依赖装在 <STATE>/native-libs，不动系统 Python）
  nativePython: '',
  maxConcurrency: 4, // 全局并发上限
  // v4.3 并发背压：等待队列上限；队列满立即 503 + Retry-After，避免无限堆积
  maxQueue: 24,
  // v4.3 路由决策缓存 TTL（毫秒，0 = 关闭）；账号状态变化会立即失效
  routingCacheTtlMs: 5000,
  // v4.3 传输层降级顺序（auto 模式）与按渠道覆盖
  transportFallbackOrder: ['browser', 'native', 'node'],
  channelTransportPolicy: {},
  // v4.3 服务条款/使用强度护栏：累计请求超过阈值在面板提示并要求确认
  tosWarnDailyRequests: 300,
  tosAckAt: 0,
  // v4.3 登录态周期续期（Kimi 等短寿命令牌），0 = 用默认 8 分钟
  refreshIntervalMs: 8 * 60 * 1000,
  // v4.4 每日签到/余额领取（可选，默认关闭）：开启后每天到 checkinHour 自动处理支持渠道的账号
  autoCheckinEnabled: false,
  checkinHour: 9,
  checkinCheckMs: 10 * 60 * 1000,
  checkinGapMs: 1500,
  sparkCheckinBase: '',
  doubaoCheckinBase: '',
  // 同一账号并发：强制 1。参考实现实测「双窗口并发 6 分钟内被限流 1 天」——
  // 这是所有封号原因里最硬的一条，不给用户调大的口子。
  perAccountConcurrency: 1,
  showToolNarration: false, // 调工具的轮次是否显示模型前面的说明文字（大号白字那种「我先看看 XX」）
  // token 失效时，用保存的邮箱+密码自动重新登录（密码在本地加密保存，见 server/credentials.mjs）
  autoRelogin: true,
  // 登录线路：auto 跟随浏览器；cn 国内（中文登录页，手机号/微信/邮箱都可）；global 英文登录页（邮箱/Google 账号用，大陆网络同样可用）
  loginRegion: 'auto',
  loginHost: '', // 可选：登录页上游域名（默认 chat.deepseek.com，海外可填镜像域名）
  // 设置页里内嵌登录窗口（实验性）：关掉就回到「新标签页打开登录页」的旧行为。
  // 这是内嵌方案的回滚开关，改完立即生效，不需要降级插件版本。
  embedLogin: process.env.DS_EMBED_LOGIN !== '0',
  // 登录页登录成功时，把表单里的邮箱+密码加密保存到本机（下次自动填表 / token 失效自动重登用）
  saveLoginCredential: process.env.DS_SAVE_LOGIN_CREDENTIAL !== '0',
  // 登录态主动探活间隔（毫秒），0 = 关闭。参考 dsh-deepseek-web-login 的 probeIntervalMs
  probeIntervalMs: 30 * 60 * 1000,
  // 当前账号：下一轮请求优先用它（账号库里的「设为当前账号」）
  activeAccountId: '',
  // 滚动窗口限速：这段时间内最多发这么多次，超了就长休（小间隙洗不掉这个计数）。
  // 参考实现默认「30 分钟最多 20 次」—— 实测被吊销那晚是 22:31→22:53 共 49 次、间隔 8~12 秒。
  rateWindowMs: 30 * 60 * 1000,
  rateMaxInWindow: 20,
  // 429 限流后的冷却基数（毫秒）：默认 5 分钟（对标实测：40s 太短，冷却完立刻再撞会加长风控）。
  // 每次连续命中翻倍，封顶 30 分钟。设 40000 可复原旧的 40s 起步行为。
  rateCooldownBaseMs: 5 * 60 * 1000,
  // 人类节律（默认开）：间隔按「这次要打多少字」加打字时间、按本地作息放大深夜间隔、
  // 小概率插入走神停顿，并对每个账号做 24 小时滑动的每日上限。
  // 风控的主判据本来就是频率/体量/作息这些统计特征 —— 比 TLS 指纹更难洗。
  humanRhythm: process.env.DS_HUMAN_RHYTHM !== '0',
  dailyMsgs: Math.max(0, Number(process.env.DS_DAILY_MSGS || 240)), // 每账号 24h 上限，0 = 关闭
  nightQuiet: process.env.DS_NIGHT_QUIET !== '0',
  // 登录后先闲聊：新账号第一次发消息前，像人一样随便聊 warmupMsgs 句（默认 2）。
  // 改变不了自动化访问的性质，只让「账号的前几条消息」看起来像人。
  warmup: process.env.DS_WARMUP !== '0',
  warmupMsgs: Math.max(0, Math.min(4, Number(process.env.DS_WARMUP_MSGS || 2))),
  // 失效 / 被限流时自动换号。**默认关**（参考实现：几分钟内换号继续发是极强的机器行为特征，
  // 多号交替活跃反而更容易被判定成「多开小号」）。想恢复旧行为去「高级选项（高危）」里打开。
  autoSwitch: false,
  // 定时换号间隔（分钟，0 = 关闭）
  switchIntervalMin: 0,
  defaultAccount: null, // 不指定时按账号池轮询
  port: Number(process.env.DSH_WEBAI_GATEWAY_PORT || process.env.DEEPSEEK_BRIDGE_PORT || 18081),
  // ===== 匿名错误日志定时回传（默认开启，opt-out，详见 server/telemetry.mjs）=====
  // 默认开启：采集脱敏错误摘要与匿名体验指标，可在插件页「运行 → 诊断·回传与检查更新」一键关闭或改为「仅本地收集」。
  // 绝不含凭据、提示词、账号信息或请求/响应正文；无回传凭据时保持本地队列，不联网。
  telemetryEnabled: true,
  telemetryIntervalMs: 6 * 60 * 60 * 1000, // 回传周期（毫秒），下限 5 分钟
  telemetryTarget: 'auto', // auto | github | gitee | webhook | offline
  telemetryEndpoint: '', // 自定义 HTTPS Webhook 地址（主）
  telemetryEndpoints: [], // 多个备用 HTTPS Webhook 地址，用于 GitHub/Gitee 失败后的故障转移
  telemetryFallbackEnabled: true, // auto 模式按 GitHub → Gitee → Webhook 顺序自动切换备用通道
  telemetryToken: '', // 可选；留空则读取环境变量 DSH_WEBAI_GATEWAY_TELEMETRY_TOKEN / GITHUB_TOKEN / GITEE_TOKEN
  telemetryGithubToken: '', // 可选；单独指定 GitHub Issues 回传令牌
  telemetryGiteeToken: '', // 可选；单独指定 Gitee Issues 回传令牌
  telemetryInstanceId: true, // 匿名随机 UUID，便于合并同一安装的重复反馈；可关闭
  // ===== 使用体验洞察（默认开启，opt-out，详见 server/insights.mjs）=====
  uxInsightsEnabled: true, // 本地聚合脱敏成功率/延迟/渠道可用性/功能使用/健康度建议
  uxFeedbackEnabled: true, // 允许面板提交 1-5 星满意度与脱敏一句话反馈
  // ===== 自动检查更新 =====
  updateCheckEnabled: true, // 启动时与定时自动检查最新 release
  updateCheckIntervalMs: 6 * 60 * 60 * 1000,
  updateIgnoredVersion: '', // 忽略指定版本（留空则不忽略）
  // 设置页卡片显示顺序（由设置页最下方的「页面设置」修改）
  sectionOrder: ['usage', 'ledger', 'models', 'antiban', 'engine', 'accounts', 'addAccount', 'sessions', 'diagnostics'],
};

// 可排序的卡片 key（顺序即默认顺序）
export const SECTION_KEYS = ['usage', 'ledger', 'models', 'antiban', 'engine', 'accounts', 'addAccount', 'sessions', 'diagnostics'];

export function ensureStateDir() {
  fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
  migrateLegacyState();
}

let migrated = false;
/** 把旧状态目录（v4.2 更名前的 storages/dsh-deepseek-web，或更早的包内 state/）迁移到新目录；只做一次，不覆盖已有数据 */
function migrateLegacyState() {
  if (migrated) return;
  migrated = true;
  try {
    const already = fs.existsSync(STATE_DIR)
      ? fs.readdirSync(STATE_DIR).filter((f) => f !== 'assets')
      : [];
    if (already.length > 0) return;
    // 新旧目录相同时（显式使用旧环境变量）无需迁移
    for (const legacy of [PREVIOUS_STATE_DIR, LEGACY_STATE_DIR]) {
      if (!legacy || path.resolve(legacy) === path.resolve(STATE_DIR)) continue;
      if (!fs.existsSync(legacy)) continue;
      for (const name of fs.readdirSync(legacy)) {
        if (name === 'assets') continue;
        const from = path.join(legacy, name);
        const to = path.join(STATE_DIR, name);
        if (fs.existsSync(to)) continue;
        try {
          if (fs.statSync(from).isDirectory()) fs.cpSync(from, to, { recursive: true });
          else fs.copyFileSync(from, to);
        } catch {}
      }
      return; // 只从最近一份旧目录迁移
    }
  } catch {}
}

export function normalizeSectionOrder(input) {
  const out = [];
  if (Array.isArray(input)) {
    for (const k of input) {
      if (typeof k === 'string' && SECTION_KEYS.includes(k) && !out.includes(k)) out.push(k);
    }
  }
  for (const k of SECTION_KEYS) if (!out.includes(k)) out.push(k);
  return out;
}

export function loadConfig() {
  ensureStateDir();
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  } catch {}
  const cfg = { ...DEFAULTS, ...saved };
  // 迁移：1.0.56 及以前 transport 的默认值就是 'browser'，没法区分「用户主动选的」还是「默认值」。
  // 统一迁到 auto（优先浏览器、起不来才回退 Node 并亮红字）——用户仍可在设置页一键改回强制 browser。
  if (saved.configVersion === undefined) {
    if (cfg.transport === 'browser') cfg.transport = 'auto';
    cfg.configVersion = CONFIG_VERSION;
    try {
      const merged = { ...DEFAULTS, ...saved, transport: cfg.transport, configVersion: CONFIG_VERSION };
      fs.writeFileSync(CONFIG_FILE, JSON.stringify(merged, null, 2), { mode: 0o600 });
    } catch {}
  }
  cfg.sectionOrder = normalizeSectionOrder(cfg.sectionOrder);
  if (process.env.DS_SEND_GAP_MS) cfg.sendGapMs = Number(process.env.DS_SEND_GAP_MS);
  if (process.env.DS_SEND_GAP_MAX_MS) cfg.sendGapMaxMs = Number(process.env.DS_SEND_GAP_MAX_MS);
  if (process.env.DS_RATE_WINDOW_MIN) cfg.rateWindowMs = Number(process.env.DS_RATE_WINDOW_MIN) * 60000;
  if (process.env.DS_RATE_MAX_IN_WINDOW) cfg.rateMaxInWindow = Number(process.env.DS_RATE_MAX_IN_WINDOW);
  if (process.env.DS_MAX_CONCURRENCY) cfg.maxConcurrency = Number(process.env.DS_MAX_CONCURRENCY);
  if (process.env.DS_REQUEST_MODE) cfg.requestMode = String(process.env.DS_REQUEST_MODE);
  if (process.env.DS_NETWORK_TRANSPORT) cfg.transport = String(process.env.DS_NETWORK_TRANSPORT);
  if (process.env.DS_BROWSER_PATH) cfg.browserPath = String(process.env.DS_BROWSER_PATH);
  if (process.env.DS_AUTO_SWITCH === '1') cfg.autoSwitch = true;
  if (process.env.DS_AUTO_SWITCH === '0') cfg.autoSwitch = false;
    if (process.env.DS_ACCOUNT_ROUTE_STRATEGY) cfg.accountRouterStrategy = String(process.env.DS_ACCOUNT_ROUTE_STRATEGY);
  // v4.6.0：被封禁渠道强制关闭（不信任磁盘/面板/环境变量写入的 true）
  if (!cfg.channelsEnabled || typeof cfg.channelsEnabled !== 'object') cfg.channelsEnabled = {};
  for (const ch of BANNED_CHANNEL_IDS) cfg.channelsEnabled[ch] = false;
  return cfg;
}

// 恢复出厂设置：写回 DEFAULTS（不触碰账号/token）
export function resetConfig() {
  ensureStateDir();
  const clean = { ...DEFAULTS };
  clean.sectionOrder = normalizeSectionOrder(DEFAULTS.sectionOrder);
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(clean, null, 2), { mode: 0o600 });
  return clean;
}

export function saveConfig(patch) {
  ensureStateDir();
  const next = { ...loadConfig(), ...patch };
  // 只接受已知字段，避免被写入奇怪内容
  const clean = {};
  for (const key of Object.keys(DEFAULTS)) {
    if (next[key] !== undefined) clean[key] = next[key];
  }
  clean.sendGapMs = Math.max(0, Math.min(60000, Number(clean.sendGapMs) || 0));
  clean.sendGapMaxMs = Math.max(0, Math.min(120000, Number(clean.sendGapMaxMs) || 0));
  if (clean.sendGapMaxMs < clean.sendGapMs) clean.sendGapMaxMs = clean.sendGapMs;
  clean.rateWindowMs = Math.max(60000, Math.min(12 * 3600 * 1000, Number(clean.rateWindowMs) || DEFAULTS.rateWindowMs));
  clean.rateMaxInWindow = Math.max(0, Math.min(600, Number(clean.rateMaxInWindow) || 0));
  clean.rateCooldownBaseMs = Math.max(1000, Math.min(30 * 60 * 1000, Number(clean.rateCooldownBaseMs) || 5 * 60 * 1000));
  clean.humanRhythm = clean.humanRhythm !== false;
  clean.dailyMsgs = Math.max(0, Math.min(5000, Number(clean.dailyMsgs) || 0));
  clean.nightQuiet = clean.nightQuiet !== false;
  clean.warmup = clean.warmup !== false;
  clean.warmupMsgs = Math.max(0, Math.min(4, Number(clean.warmupMsgs) || 0));
  clean.requestMode = ['raw', 'safe'].includes(clean.requestMode) ? clean.requestMode : 'raw';
  clean.promptStyle = ['human', 'api'].includes(clean.promptStyle) ? clean.promptStyle : 'human';
  clean.transport = ['auto', 'device', 'browser', 'native', 'node'].includes(clean.transport) ? clean.transport : 'auto';
  clean.browserPath = String(clean.browserPath || '').trim().slice(0, 300);
  clean.nativePython = String(clean.nativePython || '').trim().slice(0, 300);
  clean.idleStopMs = Math.max(60000, Math.min(24 * 3600 * 1000, Number(clean.idleStopMs) || DEFAULTS.idleStopMs));
  clean.maxConcurrency = Math.max(1, Math.min(16, Number(clean.maxConcurrency) || DEFAULTS.maxConcurrency));
  clean.maxQueue = Math.max(0, Math.min(512, Number(clean.maxQueue ?? DEFAULTS.maxQueue) || 0));
  clean.routingCacheTtlMs = Math.max(0, Math.min(60000, Number(clean.routingCacheTtlMs ?? DEFAULTS.routingCacheTtlMs) || 0));
  clean.transportFallbackOrder = (Array.isArray(clean.transportFallbackOrder) ? clean.transportFallbackOrder : DEFAULTS.transportFallbackOrder)
    .map((x) => String(x)).filter((x) => ['device', 'browser', 'native', 'node'].includes(x)).slice(0, 4);
  if (!clean.transportFallbackOrder.length) clean.transportFallbackOrder = ['browser', 'native', 'node'];
  clean.channelTransportPolicy = clean.channelTransportPolicy && typeof clean.channelTransportPolicy === 'object' && !Array.isArray(clean.channelTransportPolicy)
    ? Object.fromEntries(Object.entries(clean.channelTransportPolicy).slice(0, 12).map(([k, v]) => {
        const order = Array.isArray(v?.order) ? v.order.map((x) => String(x)).filter((x) => ['device', 'browser', 'native', 'node'].includes(x)).slice(0, 4) : [];
        return [String(k).slice(0, 24), { order, strict: v?.strict === true }];
      }))
    : {};
  clean.tosWarnDailyRequests = Math.max(20, Math.min(100000, Number(clean.tosWarnDailyRequests) || DEFAULTS.tosWarnDailyRequests));
  clean.tosAckAt = Math.max(0, Number(clean.tosAckAt) || 0);
  clean.refreshIntervalMs = Math.max(60000, Math.min(3600000, Number(clean.refreshIntervalMs) || DEFAULTS.refreshIntervalMs));
  clean.autoCheckinEnabled = clean.autoCheckinEnabled === true;
  clean.checkinHour = Math.max(0, Math.min(23, Math.floor(Number(clean.checkinHour ?? DEFAULTS.checkinHour)) || 0));
  clean.checkinCheckMs = Math.max(60000, Math.min(24 * 3600 * 1000, Number(clean.checkinCheckMs) || DEFAULTS.checkinCheckMs));
  clean.checkinGapMs = Math.max(0, Math.min(60000, Number(clean.checkinGapMs ?? DEFAULTS.checkinGapMs) || 0));
  clean.sparkCheckinBase = String(clean.sparkCheckinBase || '').trim().slice(0, 300);
  clean.doubaoCheckinBase = String(clean.doubaoCheckinBase || '').trim().slice(0, 300);
  clean.perAccountConcurrency = 1;
  clean.autoStart = clean.autoStart !== false;
  clean.autoRouter = clean.autoRouter !== false;
  clean.smartUpgrade = clean.smartUpgrade === true;
  clean.accountRouter = clean.accountRouter !== false;
  clean.accountRouterStrategy = ['idle-first', 'health-first', 'least-fail', 'round-robin'].includes(clean.accountRouterStrategy)
    ? clean.accountRouterStrategy
    : 'idle-first';
  clean.accountRouterHeader = clean.accountRouterHeader !== false;
  // 多渠道规整
  clean.crossRouter = clean.crossRouter !== false;
  clean.routeJudge = ['rules', 'llm'].includes(clean.routeJudge) ? clean.routeJudge : 'rules';
  clean.routeJudgeModel = String(clean.routeJudgeModel || 'deepseek-v4-flash').slice(0, 80);
  clean.routeJudgeTemperature = Math.max(0, Math.min(2, Number(clean.routeJudgeTemperature) || 0));
  clean.channelsEnabled = clean.channelsEnabled && typeof clean.channelsEnabled === 'object' ? clean.channelsEnabled : {};
  for (const ch of ['deepseek', 'doubao', 'qwen', 'kimi', 'yuanbao', 'spark']) {
    clean.channelsEnabled[ch] = isChannelBanned(ch) ? false : clean.channelsEnabled[ch] !== false;
  }
  clean.channelWeights = clean.channelWeights && typeof clean.channelWeights === 'object'
    ? Object.fromEntries(Object.entries(clean.channelWeights).map(([k, v]) => [k, Math.max(-10, Math.min(10, Number(v) || 0))]))
    : {};
  clean.preferFreeQuota = clean.preferFreeQuota !== false;
  clean.imageChannelOrder = Array.isArray(clean.imageChannelOrder) && clean.imageChannelOrder.length
    ? clean.imageChannelOrder.filter((x) => typeof x === 'string').slice(0, 8)
    : ['doubao', 'yuanbao', 'qwen', 'spark'];
  // v4.7：响应缓存与接入密钥规整（key 只存本地，长度与条数都设上限）
  const rcRaw = clean.responseCache && typeof clean.responseCache === 'object' ? clean.responseCache : {};
  clean.responseCache = {
    enabled: rcRaw.enabled === true,
    ttlSec: Math.max(1, Math.min(86400, Number(rcRaw.ttlSec) || 300)),
    maxEntries: Math.max(1, Math.min(5000, Number(rcRaw.maxEntries) || 200)),
  };
  clean.apiKeys = (Array.isArray(clean.apiKeys) ? clean.apiKeys : [])
    .filter((k) => k && typeof k.key === 'string' && k.key.trim().length >= 8)
    .slice(0, 20)
    .map((k, i) => ({
      id: String(k.id || '').slice(0, 24) || 'key' + (i + 1),
      key: String(k.key).trim().slice(0, 200),
      label: String(k.label || '').slice(0, 40),
      dailyQuota: Math.max(0, Math.min(1000000, Number(k.dailyQuota) || 0)),
      rpm: Math.max(0, Math.min(100000, Number(k.rpm) || 0)),
      createdAt: Number(k.createdAt) || 0,
    }));
  clean.doubaoBridgeUrl = String(clean.doubaoBridgeUrl || '').trim().slice(0, 300);
  clean.yuanbaoBridgeUrl = String(clean.yuanbaoBridgeUrl || '').trim().slice(0, 300);
  clean.kimiBase = String(clean.kimiBase || '').trim().slice(0, 300);
  clean.qwenBase = String(clean.qwenBase || '').trim().slice(0, 300);
  clean.sparkBase = String(clean.sparkBase || '').trim().slice(0, 300);
  clean.adaptiveBudget = clean.adaptiveBudget !== false;
  clean.adaptiveBudgetFloor = Math.max(0, Math.min(500, Number(clean.adaptiveBudgetFloor) || 60));
  clean.antibanEngine = clean.antibanEngine !== false;
  clean.abMaxPerMinute = Math.max(0, Math.min(60, Number(clean.abMaxPerMinute) || 3));
  clean.abMaxPerHour = Math.max(0, Math.min(2000, Number(clean.abMaxPerHour) || 45));
  clean.abQuotaWaitMaxMs = Math.max(0, Math.min(120000, Number(clean.abQuotaWaitMaxMs) || 25000));
  for (const k of ['fingerprintUA', 'fingerprintPlatform', 'fingerprintSecChPlatform', 'fingerprintSecChUa', 'fingerprintTimezone', 'fingerprintLanguage']) {
    clean[k] = String(clean[k] || '').trim().slice(0, 300);
  }
  clean.fingerprintDeviceMemory = Math.max(0, Math.min(64, Number(clean.fingerprintDeviceMemory) || 0));
  clean.modelAliases = clean.modelAliases && typeof clean.modelAliases === 'object' && !Array.isArray(clean.modelAliases)
    ? Object.fromEntries(Object.entries(clean.modelAliases).filter(([k, v]) => typeof k === 'string' && typeof v === 'string' && k.length <= 80 && v.length <= 80).slice(0, 100))
    : {};
  clean.showToolNarration = clean.showToolNarration === true;
  clean.autoRelogin = clean.autoRelogin !== false;
  clean.autoSwitch = clean.autoSwitch === true;
  clean.probeIntervalMs = Math.max(0, Math.min(24 * 3600 * 1000, Number(clean.probeIntervalMs) || 0));
  clean.switchIntervalMin = Math.max(0, Math.min(1440, Number(clean.switchIntervalMin) || 0));
  clean.activeAccountId = typeof clean.activeAccountId === 'string' ? clean.activeAccountId.trim().slice(0, 40) : '';
  clean.loginRegion = ['auto', 'cn', 'global'].includes(clean.loginRegion) ? clean.loginRegion : 'auto';
  clean.loginHost = String(clean.loginHost || '').trim().slice(0, 120);
  clean.embedLogin = clean.embedLogin !== false;
  clean.saveLoginCredential = clean.saveLoginCredential !== false;
  clean.sectionOrder = normalizeSectionOrder(clean.sectionOrder);
  // 诊断回传与更新检查参数规整
  clean.telemetryEnabled = clean.telemetryEnabled !== false;
  clean.telemetryIntervalMs = Math.max(5 * 60 * 1000, Math.min(24 * 3600 * 1000, Number(clean.telemetryIntervalMs) || DEFAULTS.telemetryIntervalMs));
  clean.telemetryTarget = ['auto', 'github', 'gitee', 'webhook', 'offline'].includes(clean.telemetryTarget) ? clean.telemetryTarget : 'auto';
  clean.telemetryEndpoint = String(clean.telemetryEndpoint || '').trim().slice(0, 300);
  clean.telemetryEndpoints = (Array.isArray(clean.telemetryEndpoints)
    ? clean.telemetryEndpoints
    : String(clean.telemetryEndpoints || '').split(/[\n,;]+/))
    .map((u) => String(u || '').trim().slice(0, 300))
    .filter(Boolean).slice(0, 8);
  clean.telemetryFallbackEnabled = clean.telemetryFallbackEnabled !== false;
  clean.telemetryToken = String(clean.telemetryToken || '').trim().slice(0, 300);
  clean.telemetryGithubToken = String(clean.telemetryGithubToken || '').trim().slice(0, 300);
  clean.telemetryGiteeToken = String(clean.telemetryGiteeToken || '').trim().slice(0, 300);
  clean.telemetryInstanceId = clean.telemetryInstanceId !== false;
  clean.uxInsightsEnabled = clean.uxInsightsEnabled !== false;
  clean.uxFeedbackEnabled = clean.uxFeedbackEnabled !== false;
  clean.updateCheckEnabled = clean.updateCheckEnabled !== false;
  clean.updateCheckIntervalMs = Math.max(30 * 60 * 1000, Math.min(7 * 24 * 3600 * 1000, Number(clean.updateCheckIntervalMs) || DEFAULTS.updateCheckIntervalMs));
  clean.updateIgnoredVersion = String(clean.updateIgnoredVersion || '').trim().replace(/^v/, '').slice(0, 24);
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(clean, null, 2), { mode: 0o600 });
  return clean;
}
