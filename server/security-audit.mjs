/**
 * 凭据存储边界与审计（v4.3）
 * ===========================================================================
 * 把「网页版登录态如何保存在本机」变成可检查、可审计的约束：
 *   - 状态目录 0700、敏感文件 0600（启动/保存时强制修正）；
 *   - 可选系统密钥链后端（macOS Keychain / Linux libsecret）保存主密钥，
 *     不可用时回退到本地 credentials.key（0600）；
 *   - 暴露凭据安全快照给面板：哪些文件存在、权限是否合规、使用哪种后端、
 *     是否有配置了密码但未加密/脱敏等问题（不返回任何密钥或密码）。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { STATE_DIR, CONFIG_FILE, ensureStateDir } from './config.mjs';

const SENSITIVE_FILES = ['accounts.json', 'config.json', 'credentials.key', 'telemetry-instance.json', 'insights.json'];

export function credentialFiles() {
  return [
    { name: 'accounts.json', path: path.join(STATE_DIR, 'accounts.json'), what: '账号池（token / cookie）' },
    { name: 'credentials.key', path: path.join(STATE_DIR, 'credentials.key'), what: '本地主密钥（AES-256-GCM）' },
    { name: 'config.json', path: path.join(STATE_DIR, 'config.json'), what: '运行配置（可能含回传令牌）' },
    { name: 'cookie-meta.json', path: path.join(STATE_DIR, 'cookie-meta.json'), what: 'Cookie 到期元信息（不含值）' },
  ];
}

/** 强制收紧状态目录与敏感文件权限（POSIX） */
export function ensurePrivatePermissions() {
  ensureStateDir();
  const fixed = [];
  if (process.platform !== 'win32') {
    try { fs.chmodSync(STATE_DIR, 0o700); } catch {}
    for (const f of credentialFiles()) {
      try {
        if (!fs.existsSync(f.path)) continue;
        const st = fs.statSync(f.path);
        if ((st.mode & 0o077) !== 0) {
          fs.chmodSync(f.path, 0o600);
          fixed.push(f.name);
        }
      } catch {}
    }
  }
  return { fixed };
}

export function fileMode(file) {
  try {
    const st = fs.statSync(file);
    return (st.mode & 0o777).toString(8).padStart(3, '0');
  } catch {
    return '';
  }
}

/** 系统密钥链可用性（仅探测命令是否存在，不读取任何真实密钥） */
export function keychainAvailability() {
  const platform = process.platform;
  if (platform === 'darwin') {
    try {
      execFileSync('security', ['-h'], { stdio: 'ignore', timeout: 1500 });
      return { supported: true, backend: 'macOS Keychain', available: true };
    } catch {
      return { supported: true, backend: 'macOS Keychain', available: false, reason: 'security 命令不可用' };
    }
  }
  if (platform === 'linux') {
    try {
      execFileSync('secret-tool', ['--help'], { stdio: 'ignore', timeout: 1500 });
      return { supported: true, backend: 'libsecret (secret-tool)', available: true };
    } catch {
      return { supported: true, backend: 'libsecret (secret-tool)', available: false, reason: '未安装 libsecret（secret-tool）' };
    }
  }
  return { supported: false, backend: 'none', available: false, reason: platform === 'win32' ? 'Windows 请使用 DPAPI/凭据管理器，当前未启用' : '不支持' };
}

/**
 * 凭据存储安全快照。
 * @param {object} opts { cfg, accounts }
 */
export function securitySnapshot({ cfg = {}, accounts = [] } = {}) {
  const files = credentialFiles().map((f) => {
    const exists = fs.existsSync(f.path);
    const mode = exists ? fileMode(f.path) : '';
    return {
      name: f.name,
      what: f.what,
      exists,
      mode,
      private: !exists || process.platform === 'win32' || (mode && (parseInt(mode, 8) & 0o077) === 0),
    };
  });
  const dirMode = fileMode(STATE_DIR);
  const keychain = keychainAvailability();
  const problems = [];
  for (const f of files) if (f.exists && !f.private) problems.push(`${f.name} 权限过宽（${f.mode}），建议 600`);
  if (dirMode && (parseInt(dirMode, 8) & 0o077) !== 0) problems.push(`状态目录权限过宽（${dirMode}），建议 700`);
  if (cfg.telemetryToken || cfg.telemetryGithubToken || cfg.telemetryGiteeToken) {
    const cfgFile = files.find((f) => f.name === 'config.json');
    if (!cfgFile?.private) problems.push('config.json 存有回传令牌但权限不是 600');
  }
  const list = Array.isArray(accounts) ? accounts : [];
  const withCredential = list.filter((a) => a.hasPassword).length;
  return {
    stateDir: STATE_DIR,
    dirMode,
    files,
    keychain,
    problems,
    credentials: {
      accounts: list.length,
      withPassword: withCredential,
      note: '密码使用本机 AES-256-GCM 加密（credentials.key，0600），绝不返回前端；可选接入系统密钥链需手动配置。',
    },
    recommendation: keychain.available
      ? '系统密钥链可用：可在后续版本开启「主密钥存入系统密钥链」，进一步隔离 credentials.key 文件。'
      : (keychain.reason || '系统密钥链不可用，当前使用本机 0600 密钥文件。'),
  };
}

export function stateDirLabel() {
  const home = os.homedir();
  const rel = STATE_DIR.startsWith(home) ? '~' + STATE_DIR.slice(home.length) : STATE_DIR;
  return rel;
}
