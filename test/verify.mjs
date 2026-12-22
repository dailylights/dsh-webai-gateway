// 一键验证脚本：L1 静态 / L2 单元 / L3 网关 / L4 DSH 加载
// 用法：node test/verify.mjs        （单元与网关）
//      node test/verify.mjs --full  （额外检查 dsh dump-config，需安装 dsh）
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const full = process.argv.includes('--full');
let pass = 0, fail = 0;
const ok = (m) => { console.log('  ✓ ' + m); pass++; };
const no = (m) => { console.log('  ✗ ' + m); fail++; };

console.log('=== DSH WebAI Gateway · 验证报告 ===\n');

console.log('[L1] 静态检查');
// manifest
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
pkg.name === 'dsh-webai-gateway' ? ok('package.json 名称正确') : no('package.json 名称');
pkg.license === 'SEE LICENSE IN LICENSE' ? ok('许可证 MITNC-1.0（SEE LICENSE IN LICENSE）') : no('许可证');
pkg.dsh && pkg.dsh.bundle && pkg.dsh.bundle.patch === './cordis.patch.yml' ? ok('dsh.bundle.patch 声明正确') : no('dsh.bundle.patch 缺失或路径错误');
fs.existsSync(path.join(ROOT, 'cordis.patch.yml')) ? ok('cordis.patch.yml 存在') : no('cordis.patch.yml 不存在');
{
  const patchText = fs.readFileSync(path.join(ROOT, 'cordis.patch.yml'), 'utf8');
  const ids = [...patchText.matchAll(/^\s*-\s+id:\s*(\S+)\s*$/gm)].map((m) => m[1]);
  const modelIds = ids.filter((x) => x !== 'webai-gateway' && x !== 'llm-pi-ai' && x !== 'llm-pi-ai-webai-gateway' && x !== 'compaction-basic');
  const uniq = new Set(ids);
  ids.length === uniq.size ? ok('cordis.patch.yml 模型 id 全局唯一') : no('cordis.patch.yml 存在重复 id');
  modelIds.length === 29 ? ok('cordis.patch.yml 注册 29 个模型/别名（元宝 6 个已封禁移除）') : no('cordis.patch.yml 模型数=' + modelIds.length + '（期望 29）');
}
// cordis patch 含全部模型
const patch = fs.readFileSync(path.join(ROOT, 'cordis.patch.yml'), 'utf8');
for (const id of ['deepseek-auto', 'deepseek-v4-flash', 'deepseek-v4-pro', 'deepseek-v4-flash-search', 'deepseek-v4-pro-search', 'deepseek-v4-flash-vision-exp', 'deepseek-chat', 'deepseek-reasoner']) {
  patch.includes('id: ' + id) ? ok('cordis.patch.yml 含模型 ' + id) : no('缺少模型 ' + id);
}
// 多渠道模型进 DSH provider
for (const id of ['auto', 'doubao/chat', 'doubao/search', 'doubao/seedream', 'doubao/seedream-edit', 'qwen/plus', 'qwen/max', 'qwen/image', 'qwen/image-edit', 'kimi/k2', 'kimi/k3', 'spark/chat', 'spark/draw', 'spark/vision']) {
  patch.includes('id: ' + id) ? ok('cordis.patch.yml 含渠道模型 ' + id) : no('缺少渠道模型 ' + id);
}
// v4.6.0 元宝封禁：不再注册任何 yuanbao 模型
!patch.includes('yuanbao/') ? ok('cordis.patch.yml 不再注册已封禁的元宝模型') : no('cordis.patch.yml 仍含 yuanbao 模型');
// v4.6.2：provider 改用独立 row，不再按 id 覆盖 llm-pi-ai 的 providers 字典
patch.includes("name: '@deepseek-ai/dsh-llm-pi-ai/provider'") && patch.includes('provider: webai-gateway') && !/^- id: llm-pi-ai\s*$/m.test(patch)
  ? ok('cordis.patch.yml 使用独立 provider 行（不覆盖用户 llm-pi-ai 配置）')
  : no('cordis.patch.yml 仍在按 id 改写 llm-pi-ai.config.providers');
// 双路由开关与防封配置声明存在
const cfgSrc = fs.readFileSync(path.join(ROOT, 'server', 'config.mjs'), 'utf8');
for (const key of ['accountRouter:', 'accountRouterStrategy:', 'routingPreset:', 'strictModel:', 'abPerAccountRpm:', 'hardRateCooldownMs:', 'refreshScheduler:', 'refreshLeadMs:', 'streamHeartbeatMs:', 'dailyProbe:', 'autoRouter:', 'adaptiveBudget:', 'rateCooldownBaseMs:', 'crossRouter:', 'routeJudge:', 'routeJudgeModel:', 'channelsEnabled:', 'channelWeights:', 'doubaoBridgeUrl:', 'yuanbaoBridgeUrl:', 'antibanEngine:', 'abMaxPerMinute:', 'abMaxPerHour:', 'abQuotaWaitMaxMs:', 'telemetryEnabled:', 'telemetryIntervalMs:', 'telemetryTarget:', 'telemetryEndpoint:', 'telemetryEndpoints:', 'telemetryFallbackEnabled:', 'telemetryToken:', 'telemetryGithubToken:', 'telemetryGiteeToken:', 'telemetryInstanceId:', 'uxInsightsEnabled:', 'uxFeedbackEnabled:', 'updateCheckEnabled:', 'updateCheckIntervalMs:', 'updateIgnoredVersion:']) {
  cfgSrc.includes(key) ? ok('config 含 ' + key) : no('config 缺少 ' + key);
}
const panelSrc = fs.readFileSync(path.join(ROOT, 'lib', 'client.js'), 'utf8');
panelSrc.includes('账号自动路由') && panelSrc.includes('内容自动选模型') ? ok('面板含双路由开关') : no('面板双路由开关缺失');
panelSrc.includes('跨渠道自动路由') && panelSrc.includes('渠道与额度') && panelSrc.includes('判断引擎') ? ok('面板含跨渠道路由与额度') : no('面板跨渠道区缺失');
panelSrc.includes('高级防封引擎') && panelSrc.includes('指纹自洽审计') && panelSrc.includes('三级配额') ? ok('面板含高级防封引擎卡片') : no('面板防封卡片缺失');
// ---- v4.1 发布形态与侧边栏 / 移动端静态检查 ----
{
  const files = Array.isArray(pkg.files) ? pkg.files : [];
  const reqFiles = ['index.js', 'lib', 'server', 'vendor', 'cordis.patch.yml', 'README.md', 'README.en.md', 'SECURITY.md', 'docs', 'scripts', 'assets', 'locale', 'icon.svg', 'screenshots.json', 'AGENTS.md', 'CODE_OF_CONDUCT.md'];
  reqFiles.every((f) => files.includes(f))
    ? ok('package.json files 完整（含 index.js / cordis.patch.yml / docs / scripts / assets）')
    : no('package.json files 缺少：' + reqFiles.filter((f) => !files.includes(f)).join(','));
  pkg.main === 'index.js' && fs.existsSync(path.join(ROOT, 'index.js'))
    ? ok('根入口 index.js 存在且 main 指向它')
    : no('根入口 index.js 缺失或 main 未指向');
  const rootIdx = fs.readFileSync(path.join(ROOT, 'index.js'), 'utf8');
  rootIdx.includes("export { name, inject, apply } from './lib/index.js'")
    ? ok('根入口转发 name/inject/apply')
    : no('根入口导出契约缺失');
  const inj = (pkg.dsh && pkg.dsh.client && pkg.dsh.client.inject) || [];
  const reqInj = ['@deepseek-ai/dsh-client-locale', '@deepseek-ai/dsh-client-ui-slots', '@deepseek-ai/dsh-client-ui-sidebar', '@deepseek-ai/dsh-client-ui-settings'];
  reqInj.every((d) => inj.includes(d))
    ? ok('dsh.client.inject 已声明 locale / ui-slots / ui-sidebar / ui-settings')
    : no('dsh.client.inject 缺少：' + reqInj.filter((d) => !inj.includes(d)).join(','));
  pkg.dsh && pkg.dsh.client && pkg.dsh.client.platform === 'web' && pkg.dsh.plugin === true && pkg.dsh.kind === 'server'
    ? ok('dsh.client.platform=web / dsh.plugin / kind=server')
    : no('dsh 客户端/插件类型声明不完整');
  pkg.engines && /^>=\s*22/.test(pkg.engines.node || '') && />=\s*0\.3\.0/.test(pkg.engines.dsh || '')
    ? ok('engines 声明 Node>=22 与 dsh 0.3.x')
    : no('engines 声明缺失或范围不符');
  // 客户端模块 id 必须等于包名
  const clientSrc = fs.readFileSync(path.join(ROOT, 'lib', 'client.js'), 'utf8');
  clientSrc.includes("id: 'dsh-webai-gateway'") && !/id:\s*'@irerc\/dsh-deepseek-web'/.test(clientSrc)
    ? ok('客户端模块 id 等于包名 dsh-webai-gateway')
    : no('客户端模块 id 未对齐包名');
  // 侧边栏双注册：sidebar.panellist + main，共用 PANEL_ID
  clientSrc.includes("PANEL_ID = 'dsw-v4-panel'") && clientSrc.includes("inject('sidebar.panellist'") && clientSrc.includes("name: 'main'") &&
    /id:\s*PANEL_ID/.test(clientSrc) && /key:\s*PANEL_ID/.test(clientSrc) && clientSrc.includes('selectPanel(null)')
    ? ok('侧边栏双注册（sidebar.panellist id = main key = dsw-v4-panel，可关闭返回会话）')
    : no('侧边栏双注册不完整');
  clientSrc.includes("ctx.slots.inject('settings.section'") && clientSrc.includes("V4_NS = 'dswV4'")
    ? ok('保留设置页入口并使用自有 locale 命名空间')
    : no('设置页入口或 locale 命名空间异常');
  // 移动端响应式
  clientSrc.includes('@media (max-width:640px)') && clientSrc.includes('@media (pointer:coarse)') && clientSrc.includes('min-height:44px') &&
    clientSrc.includes('.dswx-tabs') && clientSrc.includes('.dswx-stats') && clientSrc.includes('.dswx-card') && !clientSrc.includes('crypto.randomUUID')
    ? ok('移动端响应式 CSS（页签横滚 / 卡片 / 2 列统计 / 44px 触控 / 无 randomUUID 依赖）')
    : no('移动端响应式检查失败');
  // ---- 开发者文档 / 贡献流程 ----
  const devDocs = ['CONTRIBUTING.md', 'docs/README.md', 'docs/ARCHITECTURE.md', 'docs/DEVELOPMENT.md', 'docs/ADDING-A-PROVIDER.md', 'docs/API.md', 'docs/CONFIGURATION.md'];
  const missingDev = devDocs.filter((f) => !fs.existsSync(path.join(ROOT, f)) || fs.statSync(path.join(ROOT, f)).size < 800);
  missingDev.length === 0 ? ok('开发者文档齐全（贡献/架构/开发/扩展渠道/API/配置/文档索引）') : no('开发者文档缺失或过短：' + missingDev.join(','));
  ['.editorconfig', '.nvmrc', '.github/PULL_REQUEST_TEMPLATE.md', '.github/ISSUE_TEMPLATE/bug_report.yml', '.github/ISSUE_TEMPLATE/feature_request.yml', '.github/ISSUE_TEMPLATE/config.yml']
    .every((f) => fs.existsSync(path.join(ROOT, f))) ? ok('编辑器配置 / Issue 模板 / PR 模板齐全') : no('缺少 .editorconfig / .nvmrc / Issue 或 PR 模板');
  const pkgScripts = pkg.scripts || {};
  const brokenScripts = Object.entries(pkgScripts).filter(([, cmd]) => {
    const m = String(cmd).match(/node\s+(test\/[\w.-]+\.mjs)/);
    return m && !fs.existsSync(path.join(ROOT, m[1]));
  });
  brokenScripts.length === 0 && pkgScripts.verify && pkgScripts['verify:full'] && pkgScripts.prepublishOnly
    ? ok('package.json scripts 有效（无失效 selftest 引用，含 verify / verify:full / prepublishOnly）')
    : no('package.json scripts 存在失效引用：' + brokenScripts.map(([k, v]) => k + '=' + v).join(';'));
  // ---- 社区规范（对齐高星 DSH 插件：AGENTS / locale / icon / screenshots / 行为准则 / 双仓库） ----
  {
    const community = ['AGENTS.md', 'CODE_OF_CONDUCT.md', 'README.en.md', 'icon.svg', 'screenshots.json', '.gitattributes'];
    community.every((f) => fs.existsSync(path.join(ROOT, f)))
      ? ok('社区规范文件齐全（AGENTS / 行为准则 / 英文 README / 图标 / 截图清单 / gitattributes）')
      : no('社区规范文件缺少：' + community.filter((f) => !fs.existsSync(path.join(ROOT, f))).join(','));
    let localeOk = true;
    for (const lang of ['zh', 'en']) {
      try {
        const j = JSON.parse(fs.readFileSync(path.join(ROOT, 'locale', lang + '.json'), 'utf8'));
        if (!j.meta || !j.meta.title || !j.meta.description || !j.meta.detail || !fs.existsSync(path.join(ROOT, j.meta.detail))) localeOk = false;
      } catch { localeOk = false; }
    }
    localeOk ? ok('locale/{zh,en}.json 市场元数据与 detail 文档有效') : no('locale 元数据无效或 detail 指向不存在文档');
    try {
      const shots = JSON.parse(fs.readFileSync(path.join(ROOT, 'screenshots.json'), 'utf8'));
      const allExist = Array.isArray(shots) && shots.length > 0 && shots.every((s) => fs.existsSync(path.join(ROOT, s)));
      allExist ? ok('screenshots.json 引用的截图全部存在') : no('screenshots.json 存在无效路径');
    } catch { no('screenshots.json 不是合法 JSON'); }
    const repoUrl = String((pkg.repository && pkg.repository.url) || '');
    repoUrl.includes('github.com/dailylights/dsh-webai-gateway') && String(pkg.homepage || '').includes('github.com/dailylights/dsh-webai-gateway') && pkg.bugs && String(pkg.bugs.url || '').includes('/issues')
      ? ok('package.json 仓库 / homepage / bugs 指向 GitHub 主仓库')
      : no('package.json 仓库元数据不完整');
    ['deepseek-harness', 'dsh-plugin', 'cordis', 'llm-gateway', 'openai-compatible'].every((k) => (pkg.keywords || []).includes(k))
      ? ok('package.json keywords 覆盖 DSH 生态关键词')
      : no('package.json keywords 缺少生态关键词');
    const gateSrc = fs.readFileSync(path.join(ROOT, 'lib', 'index.js'), 'utf8');
    const updateSrc = fs.readFileSync(path.join(ROOT, 'server', 'update-check.mjs'), 'utf8');
    gateSrc.includes('isLoopbackOrigin') && gateSrc.includes('forbidden origin') && updateSrc.includes('api.github.com/repos/') && updateSrc.includes('gitee.com/api/v5/repos/')
      ? ok('同源 Origin 守卫 + GitHub/Gitee 双源更新检查')
      : no('同源守卫或双源更新检查缺失');
    const corsScope = gateSrc.slice(gateSrc.indexOf('const corsFor'), gateSrc.indexOf('const route ='));
    corsScope.includes("sub === '/login/token'") && !corsScope.includes('allowed.includes(origin) && !')
      ? ok('CORS 白名单收窄至 /login/token 书签脚本回填')
      : no('CORS 白名单范围过大');
    ['/telemetry/status', '/telemetry/preview', '/telemetry/upload', '/telemetry/clear', '/support/bundle', '/update/status', '/update/check',
      '/insights', '/insights/report', '/insights/reset', '/feedback', '/feedback/clear', '/ai-install-prompt']
      .every((ep) => gateSrc.includes("'" + ep + "'"))
      ? ok('匿名错误回传 / 体验洞察 / 诊断包 / 检查更新端点齐全')
      : no('匿名错误回传、体验洞察或检查更新端点缺失');
    panelSrc.includes('错误日志定时回传') && panelSrc.includes('自动检查更新') && panelSrc.includes('预览回传内容') && panelSrc.includes('立即回传')
      ? ok('插件页展示回传与检查更新开关及操作')
      : no('插件页缺少回传/检查更新开关');
    panelSrc.includes('使用体验·洞察') && panelSrc.includes('体验健康度') && panelSrc.includes('体验打分') && panelSrc.includes('生成体验报告')
      ? ok('插件页展示体验洞察、满意度反馈与体验报告')
      : no('插件页缺少体验洞察或满意度反馈入口');
    const cfgSrc = fs.readFileSync(path.join(ROOT, 'server', 'config.mjs'), 'utf8');
    /telemetryEnabled:\s*true/.test(cfgSrc) && /uxInsightsEnabled:\s*true/.test(cfgSrc) && /uxFeedbackEnabled:\s*true/.test(cfgSrc)
      ? ok('匿名诊断与体验洞察默认开启（opt-out）')
      : no('匿名诊断与体验洞察未默认开启');
    fs.existsSync(path.join(ROOT, 'server', 'telemetry.mjs')) && fs.existsSync(path.join(ROOT, 'server', 'update-check.mjs')) && fs.existsSync(path.join(ROOT, 'server', 'insights.mjs'))
      ? ok('遥测、体验洞察与更新检查模块独立存在')
      : no('缺少 server/telemetry.mjs、insights.mjs 或 update-check.mjs');
    fs.existsSync(path.join(ROOT, 'scripts', 'sync-remotes.sh')) && (pkg.scripts || {}).sync === 'bash scripts/sync-remotes.sh'
      ? ok('GitHub 主仓库 + Gitee 备用仓库双渠道同步脚本就绪')
      : no('缺少双渠道同步脚本或 npm run sync');
    (pkg.files || []).includes('scripts') && (pkg.files || []).includes('server')
      ? ok('package.json files 包含 server 与 scripts')
      : no('package.json files 缺少 server 或 scripts');
    // v4.2.1：备用回传通道、AI 安装提示词、设计系统与图生图能力
    const telSrc = fs.readFileSync(path.join(ROOT, 'server', 'telemetry.mjs'), 'utf8');
    telSrc.includes('resolveTargets') && telSrc.includes('CHANNEL_LABELS') && telSrc.includes('uploadReport') && telSrc.includes('attempts')
      ? ok('遥测支持 GitHub → Gitee → 多 Webhook 备用通道故障转移')
      : no('遥测备用通道故障转移缺失');
    panelSrc.includes('回传通道链') && panelSrc.includes('备用 Webhook') && panelSrc.includes('启用备用通道自动故障转移') && panelSrc.includes('复制 AI 安装提示词')
      ? ok('插件页展示回传通道链、备用 Webhook 与 AI 安装提示词复制')
      : no('插件页缺少备用通道或 AI 安装提示词入口');
    const aiPrompt = fs.existsSync(path.join(ROOT, 'AI-INSTALL-PROMPT.md')) && fs.readFileSync(path.join(ROOT, 'AI-INSTALL-PROMPT.md'), 'utf8').includes('dsh plugin --profile');
    const readmeInstall = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
    aiPrompt && readmeInstall.includes('方式一') && readmeInstall.includes('方式二') && readmeInstall.includes('AI-INSTALL-PROMPT.md')
      ? ok('安装方式一（Git 拉取）+ 方式二（AI 自主安装提示词）就绪')
      : no('安装方式或 AI 提示词文件缺失');
    fs.existsSync(path.join(ROOT, 'docs', 'DESIGN-SYSTEM.md')) && panelSrc.includes('const TK =') && panelSrc.includes('dswx-hero') && panelSrc.includes('aria-selected')
      ? ok('面板设计系统文档与 v4.2.1 视觉组件（Hero / Token / 分段导航）就绪')
      : no('设计系统或视觉组件缺失');
    const srvCheck = fs.readFileSync(path.join(ROOT, 'server', 'server.mjs'), 'utf8');
    srvCheck.includes("'/v1/images/edits'") && srvCheck.includes('parseMultipartBody')
      ? ok('引擎提供 /v1/images/edits 与 multipart 图生图端点')
      : no('缺少 /v1/images/edits 图生图端点');
  }
  {
    const mdFiles = ['README.md', 'README.en.md', 'AGENTS.md', 'CONTRIBUTING.md', 'SECURITY.md', 'CODE_OF_CONDUCT.md', 'CHANGELOG.md', 'THIRD-PARTY-NOTICES.md', 'AI-INSTALL-PROMPT.md', ...fs.readdirSync(path.join(ROOT, 'docs')).filter((f) => f.endsWith('.md')).map((f) => 'docs/' + f)];
    const brokenLinks = [];
    for (const f of mdFiles) {
      const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
      for (const m of src.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
        const raw = m[1].trim().split(/\s+/)[0].replace(/^<|>$/g, '');
        if (!raw || /^(https?:|#|mailto:)/.test(raw)) continue;
        const target = raw.split('#')[0];
        if (!target) continue;
        const full = path.resolve(path.dirname(path.join(ROOT, f)), target);
        if (!fs.existsSync(full)) brokenLinks.push(f + ' -> ' + raw);
      }
    }
    brokenLinks.length === 0 ? ok('Markdown 本地链接全部有效（' + mdFiles.length + ' 个文档）') : no('失效文档链接：' + brokenLinks.slice(0, 5).join('; '));
  }
  const readmeDev = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  readmeDev.includes('CONTRIBUTING.md') && readmeDev.includes('docs/ARCHITECTURE.md') && readmeDev.includes('docs/DEVELOPMENT.md') && readmeDev.includes('docs/ADDING-A-PROVIDER.md') && readmeDev.includes('docs/README.md')
    ? ok('README 含开发者阅读顺序与文档索引入口')
    : no('README 缺少开发者文档入口');
  // 文档 / 脚本 / CI / 资源
  const docsReq = ['docs/DEPLOYMENT.md', 'docs/MOBILE.md', 'docs/SIDEBAR.md', 'docs/ANTI-BAN.md', 'docs/COMPETITIVE-ANALYSIS.md', 'SECURITY.md'];
  docsReq.every((f) => fs.existsSync(path.join(ROOT, f))) ? ok('部署/移动端/侧边栏/防封/对比/安全文档齐全') : no('缺少文档：' + docsReq.filter((f) => !fs.existsSync(path.join(ROOT, f))).join(','));
  const scriptsReq = ['scripts/setup.sh', 'scripts/setup.ps1', 'scripts/check-dsh.sh'];
  scriptsReq.every((f) => fs.existsSync(path.join(ROOT, f))) ? ok('安装/检查脚本齐全') : no('缺少脚本');
  const wfTest = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'test.yml'), 'utf8');
  const wfRel = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8');
  wfTest.includes('verify.mjs --full') && wfTest.includes('pull_request') ? ok('test.yml：push/PR 跑 verify.mjs --full') : no('test.yml 不完整');
  wfRel.includes('npm publish --provenance') && wfRel.includes('sha256sum') && wfRel.includes('gh release create') && wfRel.includes("tags: ['v*']")
    ? ok('release.yml：tag 触发校验 → 测试 → pack+SHA256 → npm publish --provenance → Release')
    : no('release.yml 不完整');
  const assetsReq = ['assets/overview.png', 'assets/mobile.png', 'assets/sidebar.png', 'assets/models.png', 'assets/diagnostics.png', 'assets/insights.png'];
  assetsReq.every((f) => fs.existsSync(path.join(ROOT, f)) && fs.statSync(path.join(ROOT, f)).size > 2000)
    ? ok('README 截图资源齐全（overview / sidebar / mobile / models / diagnostics / insights）')
    : no('assets 截图缺失');
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  readme.includes('--profile desktop') && readme.includes('--profile web') && readme.includes('dsh-go') && readme.includes('assets/overview.png') && readme.includes('出问题怎么办')
    ? ok('README 含 Desktop/web 区分、dsh-go、总览截图与常见错误表')
    : no('README 五问内容不完整');
}

// v3.2 总览页：实时指标 / 资源 / 渠道能力矩阵 / 模型目录 / 能力清单
panelSrc.includes('运行总览') && panelSrc.includes('渠道能力矩阵') && panelSrc.includes('最近请求流水') && panelSrc.includes('模型目录') && panelSrc.includes('已具备能力清单') && panelSrc.includes('差异化亮点')
  ? ok('面板含总览页（指标 / 能力矩阵 / 模型目录 / 功能清单）') : no('面板总览页缺失');
panelSrc.includes("api('/overview')") && panelSrc.includes("api('/metrics/reset'") ? ok('面板已接入 /overview 与指标重置') : no('面板总览接口未接入');
// v4.0 面板：严格模型 / 调度预设 / 设备审计 / 六类信号与熔断
panelSrc.includes('严格模型模式') && panelSrc.includes('调度预设') && panelSrc.includes('设备身份独立性') && panelSrc.includes('HALF_OPEN') && panelSrc.includes('风控信号')
  ? ok('面板含 v4.0 严格模式 / 调度预设 / 设备审计 / 熔断三态') : no('面板 v4.0 新增项缺失');
// v4.0 后端协议与机制静态检查
const srvSrc = fs.readFileSync(path.join(ROOT, 'server', 'server.mjs'), 'utf8');
srvSrc.includes("'/v1/responses'") && srvSrc.includes('handleResponses') && srvSrc.includes('STRICT_MODEL') && srvSrc.includes("'X-DSW-Strict-Model'") && srvSrc.includes("'X-DSW-Request-Id'") && srvSrc.includes('createHeartbeat')
  ? ok('引擎含 Responses API / strictModel / 请求 ID / 流式心跳') : no('引擎 v4.0 协议增强缺失');
const abSrc = fs.readFileSync(path.join(ROOT, 'server', 'anti-ban-engine.mjs'), 'utf8');
['classifySignal', 'ban_confirmed', 'auth_expired', 'HALF_OPEN', 'probePending', 'perAccountRpm'].every((k) => abSrc.includes(k))
  ? ok('防封引擎含六类信号 / 熔断三态 / 账号 RPM') : no('防封引擎 v4.0 机制缺失');
// 元宝 QIMEI 签名模块存在
fs.existsSync(path.join(ROOT, 'vendor', 'yuanbao', 'qimei-standalone.cjs')) && fs.existsSync(path.join(ROOT, 'vendor', 'yuanbao', 'qimei-modules.json.gz'))
  ? ok('元宝 QIMEI 签名模块齐全') : no('元宝 QIMEI 模块缺失');
// 所有 JS 语法
for (const f of ['index.js', 'lib/index.js', 'lib/client.js', 'server/server.mjs', 'server/engine-http.mjs', 'server/anthropic-bridge.mjs', 'server/responses-bridge.mjs', 'server/vision-adapter.mjs', 'server/auto-router.mjs', 'server/account-router.mjs', 'server/adaptive-budget.mjs', 'server/accounts.mjs', 'server/request-mode.mjs', 'server/config.mjs', 'server/cross-router.mjs', 'server/channel-ban.mjs', 'server/multi-gateway.mjs', 'server/anti-ban-engine.mjs', 'server/metrics.mjs', 'server/overview.mjs', 'server/telemetry.mjs', 'server/insights.mjs', 'server/update-check.mjs', 'server/token-refresh.mjs', 'server/daily-probe.mjs', 'server/sse-heartbeat.mjs', 'server/providers/base.mjs', 'server/providers/registry.mjs', 'server/providers/manager.mjs', 'server/providers/kimi.mjs', 'server/providers/qwen.mjs', 'server/providers/spark.mjs', 'server/providers/doubao.mjs', 'server/providers/yuanbao.mjs', 'server/anthropic-protocol.mjs', 'server/tool-call-parser.mjs']) {
  const r = spawnSync(process.execPath, ['--check', path.join(ROOT, f)], { encoding: 'utf8' });
  r.status === 0 ? ok('语法通过 ' + f) : no('语法失败 ' + f + ': ' + r.stderr.slice(0, 120));
}

console.log('\n[L2+L3] 单元测试 + 协议/网关集成');
const t = spawnSync(process.execPath, ['--test',
  path.join(ROOT, 'test', 'auto-router.test.mjs'),
  path.join(ROOT, 'test', 'protocol.test.mjs'),
  path.join(ROOT, 'test', 'gateway.test.mjs'),
  path.join(ROOT, 'test', 'account-router.test.mjs'),
  path.join(ROOT, 'test', 'adaptive-budget.test.mjs'),
  path.join(ROOT, 'test', 'multi-channel.test.mjs'),
  path.join(ROOT, 'test', 'multi-gateway.test.mjs'),
  path.join(ROOT, 'test', 'anti-ban-engine.test.mjs'),
  path.join(ROOT, 'test', 'overview.test.mjs'),
  path.join(ROOT, 'test', 'v4-upgrade.test.mjs'),
  path.join(ROOT, 'test', 'sidebar-registration.test.mjs'),
  path.join(ROOT, 'test', 'rename-migration.test.mjs'),
  path.join(ROOT, 'test', 'community-standards.test.mjs'),
  path.join(ROOT, 'test', 'telemetry.test.mjs'),
  path.join(ROOT, 'test', 'insights.test.mjs'),
  path.join(ROOT, 'test', 'capabilities.test.mjs'),
  path.join(ROOT, 'test', 'v430.test.mjs'),
  path.join(ROOT, 'test', 'checkin.test.mjs'),
  path.join(ROOT, 'test', 'tool-parser.test.mjs'),
  path.join(ROOT, 'test', 'anthropic-protocol.test.mjs'),
  path.join(ROOT, 'test', 'channel-ban.test.mjs'),

], { encoding: 'utf8', timeout: 120000 });
const m = t.stdout.match(/# pass (\d+)/);
const f2 = t.stdout.match(/# fail (\d+)/);
const passes = m ? Number(m[1]) : 0;
const fails = f2 ? Number(f2[1]) : 0;
pass += passes; fail += fails;
console.log(t.stdout.split('\n').filter((l) => l.startsWith('# tests') || l.startsWith('# pass') || l.startsWith('# fail')).map((l) => '  ' + l).join('\n'));

if (full) {
  console.log('\n[L4] DSH 加载检查');
  const dsh = spawnSync('dsh', ['--profile', 'web', '--dump-config'], { encoding: 'utf8', env: { ...process.env, DSH_HOME: process.env.DSH_VERIFY_HOME || '/tmp/dsh-verify-home-webai' }, timeout: 60000 });
  if (dsh.status !== 0) {
    no('dsh dump-config 执行失败：' + String(dsh.stderr || '').slice(0, 160));
  } else {
    dsh.stdout.includes('webai-gateway') ? ok('插件本体已注册') : no('插件本体未注册');
    dsh.stdout.includes('id: deepseek-auto') ? ok('自动路由模型已进入 provider') : no('自动路由模型缺失');
    dsh.stdout.includes('id: deepseek-v4-pro') ? ok('V4-Pro 已进入 provider') : no('V4-Pro 缺失');
  }
}

console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===');
process.exit(fail ? 1 : 0);
