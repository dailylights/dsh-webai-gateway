/**
 * 半自动浏览器登录（扫码 / 短信验证码由用户本人完成）
 * ---------------------------------------------------------------------------
 * 为什么是「半自动」：豆包/千问/Kimi/星火 的登录都有人机验证、扫码、短信验证码，
 * 这些步骤必须由真人在浏览器里完成 —— 任何声称「全自动 OAuth」的实现要么在伪造
 * 指纹绕过验证，要么拿不到真实登录态。本模块只做「打开真实浏览器 → 用户自己登录
 * → 插件把登录后的 cookie 抓下来保存成账号」，不代填密码、不破解验证码。
 *
 * 流程：
 *   1. POST /login/guided/start {channel} → 启动一个**可见**的 Chrome 窗口，
 *      使用该渠道独立的 profile 目录（不污染 DeepSeek 的浏览器 profile）；
 *   2. 用户在新窗口里扫码或用验证码登录；
 *   3. 插件每 1.2s 通过 CDP 读一次 cookie / localStorage，出现必需凭据就保存账号；
 *   4. 抓到后自动关闭这个临时窗口，面板显示「已保存」。
 *
 * 只读凭据：不输入、不改写、不上报；profile 目录权限 0700，凭据保存在本机状态目录。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { STATE_DIR } from './config.mjs';
import { findBrowser, Cdp } from './browser-transport.mjs';
import { isChannelBanned, bannedChannelMessage } from './channel-ban.mjs';
import * as accountStore from './accounts.mjs';

/** 各渠道登录页与「登录成功」的判定依据 */
export const CHANNEL_LOGIN = {
  doubao: {
    name: '豆包',
    url: 'https://www.doubao.com/chat/',
    originHint: 'doubao.com',
    cookies: ['sessionid', 'sessionid_ss'],
    localStorage: [],
    hint: '在打开的窗口里用抖音扫码或手机号登录；登录成功后插件自动读取 sessionid',
  },
  qwen: {
    name: '千问',
    url: 'https://chat.qwen.ai/',
    originHint: 'qwen.ai',
    cookies: ['access_token', 'token'],
    localStorage: ['access_token', 'token'],
    hint: '在打开的窗口里登录 chat.qwen.ai；插件会读取 access_token（cookie 或 localStorage）',
  },
  kimi: {
    name: 'Kimi',
    url: 'https://www.kimi.com/',
    originHint: 'kimi.com',
    cookies: ['kimi-auth'],
    localStorage: [],
    hint: '在打开的窗口里登录 Kimi；插件会读取 kimi-auth',
  },
  spark: {
    name: '星火',
    url: 'https://xinghuo.xfyun.cn/desk',
    originHint: 'xfyun.cn',
    cookies: ['ssoSessionId'],
    localStorage: [],
    hint: '在打开的窗口里登录讯飞星火；插件会读取 ssoSessionId',
  },
};

const TIMEOUT_MS = Math.max(60000, Number(process.env.DSW_GUIDED_LOGIN_MS || 300000));
const POLL_MS = 1200;

/**
 * 纯函数：从 cookie 列表 / localStorage 里提取该渠道的凭据。
 * cookies: [{name, value, domain, path, secure}]
 * ls: {key: value}
 * 返回 { ok, token, cookie, source } 或 { ok:false, reason }
 */
export function extractCredential(channel, cookies = [], ls = {}) {
  const def = CHANNEL_LOGIN[channel];
  if (!def) return { ok: false, reason: '未知渠道：' + channel };
  const list = Array.isArray(cookies) ? cookies.filter((c) => c && c.name && typeof c.value === 'string') : [];
  let token = '';
  let source = '';
  for (const name of def.cookies) {
    const hit = list.find((c) => c.name === name && c.value.length >= 8);
    if (hit) { token = hit.value; source = 'cookie:' + name; break; }
  }
  if (!token) {
    for (const name of def.localStorage || []) {
      const v = ls && typeof ls[name] === 'string' ? ls[name] : '';
      if (v && v.length >= 8) { token = v; source = 'localStorage:' + name; break; }
    }
  }
  if (!token) {
    const seen = list.filter((c) => c.domain && String(c.domain).includes(def.originHint)).map((c) => c.name).slice(0, 6);
    return { ok: false, reason: '还没检测到登录凭据（需要 ' + def.cookies.join(' / ') + '）' + (seen.length ? '；当前相关 cookie：' + seen.join(', ') : '') };
  }
  // cookie 头只带该渠道域下的，避免把无关站点的 cookie 一起保存
  const cookie = list
    .filter((c) => c.domain && String(c.domain).includes(def.originHint))
    .map((c) => c.name + '=' + c.value)
    .join('; ');
  return { ok: true, token, cookie, source };
}

const sessions = new Map(); // id -> session
const children = new Map(); // id -> ChildProcess

function killChild(id) {
  const proc = children.get(id);
  if (!proc) return;
  children.delete(id);
  try { proc.kill('SIGTERM'); } catch {}
  const t = setTimeout(() => { try { proc.kill('SIGKILL'); } catch {} }, 2500);
  t.unref?.();
}

function guiAvailable() {
  if (process.platform !== 'linux') return true;
  return Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function sanitize(s) {
  return {
    id: s.id, channel: s.channel, channelName: s.channelName, status: s.status,
    message: s.message || '', url: s.url, accountId: s.accountId || '',
    startedAt: s.startedAt, updatedAt: s.updatedAt, profile: s.profile,
  };
}

export function guidedStatus(id) {
  const s = sessions.get(String(id || ''));
  return s ? sanitize(s) : null;
}

export function listGuided() {
  return [...sessions.values()].map(sanitize);
}

export function cancelGuided(id) {
  const s = sessions.get(String(id || ''));
  if (!s) return null;
  killChild(s.id);
  if (s.status !== 'success') {
    s.status = 'cancelled';
    s.message = '已取消';
    s.updatedAt = Date.now();
  }
  return sanitize(s);
}

/** Linux 无图形界面时提前说明，不假装能开窗口 */
export function guidedSupported() {
  const bin = findBrowser();
  return {
    supported: Boolean(bin) && guiAvailable(),
    browser: bin || '',
    gui: guiAvailable(),
    reason: !bin ? '没有找到 Chrome / Edge / Chromium' : !guiAvailable() ? '当前是纯命令行环境（无 DISPLAY），无法弹出登录窗口；请改用「手动凭据导入」' : '',
    channels: Object.entries(CHANNEL_LOGIN).map(([id, d]) => ({ id, name: d.name, url: d.url, hint: d.hint, cookie: d.cookies[0], banned: isChannelBanned(id) })),
  };
}

/**
 * 启动一次半自动登录。返回 { ok, session } 或 { ok:false, message }。
 * 注意：这里只负责打开窗口和抓取，不代替用户做任何验证。
 */
export async function startGuidedLogin({ channel, label = '', log = () => {} } = {}) {
  const ch = String(channel || '').trim();
  const def = CHANNEL_LOGIN[ch];
  if (!def) return { ok: false, message: '未知渠道：' + ch };
  if (isChannelBanned(ch)) return { ok: false, message: bannedChannelMessage(ch) };
  if (!guiAvailable()) {
    return { ok: false, message: '当前运行环境没有图形界面（linux 且无 DISPLAY），无法弹出登录窗口。请在有桌面的机器上操作，或用「手动凭据导入」。' };
  }
  const bin = findBrowser();
  if (!bin) {
    return { ok: false, message: '没有找到 Chrome / Edge / Chromium，无法打开登录窗口。请先安装浏览器，或在「运行设置 → 传输层」指定浏览器路径。' };
  }

  // 同一渠道只保留一个进行中的会话
  for (const s of sessions.values()) {
    if (s.channel === ch && (s.status === 'starting' || s.status === 'waiting')) cancelGuided(s.id);
  }

  const id = 'gl_' + crypto.randomBytes(5).toString('hex');
  const profile = path.join(STATE_DIR, 'guided-profiles', ch);
  fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
  const port = 9400 + Math.floor(Math.random() * 26000);
  const args = [
    '--remote-debugging-port=' + port,
    '--user-data-dir=' + profile,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-sync',
    '--disable-default-apps',
    '--window-size=1000,820',
    '--lang=zh-CN',
    def.url,
  ];
  if (typeof process.getuid === 'function' && process.getuid() === 0) args.unshift('--no-sandbox');

  const session = {
    id, channel: ch, channelName: def.name, status: 'starting', message: '正在打开 ' + def.name + ' 登录窗口…',
    url: def.url, profile, startedAt: Date.now(), updatedAt: Date.now(), accountId: '',
  };
  sessions.set(id, session);

  let out = 'ignore';
  try {
    out = fs.openSync(path.join(STATE_DIR, 'guided-login.log'), 'a');
  } catch {}
  let proc;
  try {
    proc = spawn(bin, args, { stdio: ['ignore', out, out], detached: false });
  } catch (e) {
    session.status = 'failed';
    session.message = '浏览器启动失败：' + String(e.message || e);
    return { ok: false, message: session.message, session: sanitize(session) };
  }
  children.set(id, proc);
  proc.on('error', (e) => {
    session.status = 'failed';
    session.message = '浏览器启动失败：' + String(e.message || e);
    session.updatedAt = Date.now();
  });
  proc.on('exit', () => {
    children.delete(id);
    if (session.status === 'starting' || session.status === 'waiting') {
      session.status = 'failed';
      session.message = '登录窗口已关闭，未检测到登录凭据（可重试，或手动粘贴凭据）';
      session.updatedAt = Date.now();
    }
  });

  // 后台轮询（不阻塞 HTTP 请求）
  (async () => {
    const deadline = Date.now() + TIMEOUT_MS;
    let cdp = null;
    let pageUrl = '';
    try {
      while (Date.now() < deadline) {
        if (session.status === 'cancelled' || session.status === 'success' || session.status === 'failed') break;
        if (!cdp || cdp.closed) {
          cdp = await connectPage(port);
          if (cdp) {
            pageUrl = 'connected';
            session.status = 'waiting';
            session.message = '窗口已打开：请在浏览器里完成扫码/验证码登录（插件只读取登录后的凭据）';
            session.updatedAt = Date.now();
          }
        }
        if (cdp) {
          try {
            const cookies = await getAllCookies(cdp);
            const ls = await readLocalStorage(cdp);
            const got = extractCredential(ch, cookies, ls);
            if (got.ok) {
              const acct = accountStore.addAccount({
                token: got.token,
                label: String(label || '').trim() || `${def.name} 网页登录`,
                channel: ch,
                cookie: got.cookie,
                profile: { loginSource: 'guided', loginAt: Date.now(), credentialFrom: got.source },
              });
              session.status = 'success';
              session.accountId = acct.id;
              session.message = `已保存 ${def.name} 账号（${acct.label}）`;
              session.updatedAt = Date.now();
              log('[guided-login] ' + ch + ' 成功：' + acct.id + '（' + got.source + '）');
              break;
            } else if (Date.now() - session.startedAt > 8000) {
              session.message = '等待登录完成…' + (got.reason ? '（' + got.reason + '）' : '');
              session.updatedAt = Date.now();
            }
          } catch (e) {
            log('[guided-login] 读取失败：' + String(e.message || e));
          }
        }
        await sleep(POLL_MS);
      }
      if (session.status === 'starting' || session.status === 'waiting') {
        session.status = 'failed';
        session.message = '等待超时（' + Math.round(TIMEOUT_MS / 1000) + ' 秒）：未检测到登录凭据，请重试或改用手动凭据导入';
        session.updatedAt = Date.now();
      }
    } finally {
      try { cdp?.close(); } catch {}
      killChild(id);
    }
  })().catch((e) => {
    session.status = 'failed';
    session.message = '登录监听异常：' + String((e && e.message) || e);
    session.updatedAt = Date.now();
    killChild(id);
  });

  return { ok: true, session: sanitize(session) };
}

async function connectPage(port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const list = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
      const page = (list || []).find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) {
        const cdp = await Cdp.connect(page.webSocketDebuggerUrl, 8000);
        await cdp.send('Network.enable').catch(() => {});
        await cdp.send('Runtime.enable').catch(() => {});
        return cdp;
      }
    } catch {}
    await sleep(400);
  }
  return null;
}

async function getAllCookies(cdp) {
  try {
    const r = await cdp.send('Network.getAllCookies', {}, 8000);
    return Array.isArray(r?.cookies) ? r.cookies : [];
  } catch {
    return [];
  }
}

async function readLocalStorage(cdp) {
  try {
    const r = await cdp.send('Runtime.evaluate', {
      expression: 'JSON.stringify(Object.fromEntries(Object.entries(localStorage)))',
      returnByValue: true,
    }, 8000);
    const raw = r?.result?.value;
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}
