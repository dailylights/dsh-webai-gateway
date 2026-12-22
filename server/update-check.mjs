/**
 * 检查更新（GitHub 主仓库优先，Gitee 备用仓库回退）
 * ===========================================================================
 * - 支持手动检查、启动自动检查、定时自动检查（由插件页开关控制）；
 * - 缓存最近一次结果，避免面板频繁轮询打到 GitHub/Gitee API；
 * - 支持忽略指定版本；不自动安装（安装仍需用户点击「安装」）。
 */
export const GITHUB_OWNER = 'dailylights';
export const GITEE_OWNER = 'dailylights';
export const REPO_NAME = 'dsh-webai-gateway';
export const REPO_URL = 'https://github.com/' + GITHUB_OWNER + '/' + REPO_NAME;
export const GITEE_REPO_URL = 'https://gitee.com/' + GITEE_OWNER + '/' + REPO_NAME;
export const SOURCES = [
  { id: 'github', api: 'https://api.github.com/repos/' + GITHUB_OWNER + '/' + REPO_NAME + '/releases/latest', page: REPO_URL + '/releases' },
  { id: 'gitee', api: 'https://gitee.com/api/v5/repos/' + GITEE_OWNER + '/' + REPO_NAME + '/releases/latest', page: GITEE_REPO_URL + '/releases' },
];

export function cmpVersion(a, b) {
  const pa = String(a || '').replace(/^v/, '').split('.').map(Number);
  const pb = String(b || '').replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

export async function fetchLatestRelease({ version = '' } = {}) {
  const errors = [];
  for (const src of SOURCES) {
    try {
      const resp = await fetch(src.api, {
        headers: { accept: 'application/json', 'user-agent': 'dsh-webai-gateway/' + version },
        signal: AbortSignal.timeout(10000),
      });
      if (!resp.ok) { errors.push(src.id + ': HTTP ' + resp.status); continue; }
      const data = await resp.json().catch(() => ({}));
      const latest = String(data.tag_name || '').replace(/^v/, '');
      if (!latest) { errors.push(src.id + ': 无 tag_name'); continue; }
      const assets = data.assets || [];
      const asset = assets.find((a) => /^dsh-webai-gateway-[0-9].*\.tgz$/.test(a.name || ''))
        || assets.find((a) => /^dsh-webai-gateway\.tgz$/.test(a.name || ''));
      return {
        latest,
        assetUrl: asset ? asset.browser_download_url : '',
        pageUrl: data.html_url || src.page,
        publishedAt: data.created_at || data.published_at || '',
        source: src.id,
        errors,
      };
    } catch (e) {
      errors.push(src.id + ': ' + (e && e.message ? e.message : String(e)));
    }
  }
  return { latest: '', assetUrl: '', pageUrl: REPO_URL + '/releases', publishedAt: '', source: '', errors };
}

const CACHE_TTL_MS = 5 * 60 * 1000;

export function createUpdateChecker({ getConfig, version = '', log = () => {} }) {
  let timer = null;
  let cached = null;
  let lastKey = '';
  let consecutiveFails = 0;

  const configKey = (cfg) => [cfg.updateCheckEnabled, cfg.updateCheckIntervalMs, cfg.updateIgnoredVersion].join('|');

  const check = async (force = false) => {
    const cfg = getConfig();
    if (!force && cached && Date.now() - cached.checkedAt < CACHE_TTL_MS) {
      return { ...cached, ignored: !!cfg.updateIgnoredVersion && cached.latest === cfg.updateIgnoredVersion };
    }
    const rel = await fetchLatestRelease({ version });
    const hasUpdate = rel.latest ? cmpVersion(rel.latest, version) > 0 : false;
    const ignored = hasUpdate && !!cfg.updateIgnoredVersion && rel.latest === cfg.updateIgnoredVersion;
    const out = {
      ok: !!rel.latest,
      current: version,
      latest: rel.latest || version,
      hasUpdate,
      ignored,
      url: rel.pageUrl,
      assetUrl: rel.assetUrl,
      mirror: rel.assetUrl ? 'https://gh-proxy.com/' + rel.assetUrl : '',
      publishedAt: rel.publishedAt,
      source: rel.source,
      checkedAt: Date.now(),
      message: rel.latest ? '' : '检查更新失败：' + (rel.errors.join('；') || '网络不可达'),
    };
    cached = out;
    if (out.ok) consecutiveFails = 0;
    else consecutiveFails++;
    if (!force && out.ok && hasUpdate && !ignored) log('发现新版本 v' + out.latest + '（' + out.source + '），可在插件页「运行 → 维护」升级');
    return out;
  };

  const schedule = () => {
    if (timer) { clearInterval(timer); timer = null; }
    const cfg = getConfig();
    lastKey = configKey(cfg);
    if (!cfg.updateCheckEnabled) return;
    const base = Math.max(30 * 60 * 1000, Number(cfg.updateCheckIntervalMs) || 6 * 60 * 60 * 1000);
    // 连续失败时退避，避免离线用户反复打 API
    const ms = Math.min(24 * 60 * 60 * 1000, base * (consecutiveFails ? Math.pow(2, Math.min(consecutiveFails, 4)) : 1));
    timer = setInterval(() => { check().catch(() => {}); }, ms);
    if (typeof timer.unref === 'function') timer.unref();
    // 启动 20 秒后自动检查一次（错开宿主启动高峰）
    setTimeout(() => { if (getConfig().updateCheckEnabled) check().catch(() => {}); }, 20000).unref?.();
  };

  return {
    check,
    start: schedule,
    stop: () => { if (timer) { clearInterval(timer); timer = null; } },
    refresh: () => { if (configKey(getConfig()) !== lastKey) { consecutiveFails = 0; schedule(); } },
    status: () => {
      const cfg = getConfig();
      return {
        enabled: !!cfg.updateCheckEnabled,
        intervalMs: Math.max(30 * 60 * 1000, Number(cfg.updateCheckIntervalMs) || 6 * 60 * 60 * 1000),
        ignoredVersion: cfg.updateIgnoredVersion || '',
        current: version,
        lastCheck: cached,
        primaryRepo: REPO_URL,
        backupRepo: GITEE_REPO_URL,
      };
    },
    invalidate: () => { cached = null; },
  };
}
