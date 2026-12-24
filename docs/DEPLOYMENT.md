# 部署手册（DEPLOYMENT）

覆盖四种场景：**DSH Desktop / dsh web / dsh-go（手机与局域网）/ 远程主机（经 SSH 隧道或 dsh-go）**。

## 0. 前置检查

```bash
bash scripts/check-dsh.sh     # 检查 Node>=22、dsh 版本、profiles 与本插件安装状态
node -v                       # 需要 >= 22
dsh --version                 # 需要 0.3.x（engines.dsh >=0.3.0-rc.2 <0.4.0）
```

插件只监听回环地址：

| 端口 | 用途 |
|---|---|
| 18081 | gate（OpenAI/Anthropic/Responses 入口、`/dsh-webai-gateway/*` 面板接口） |
| 18082 | 引擎（按需拉起，空闲 10 分钟自动休眠） |
| 18090 | 登录辅助代理（仅登录流程） |

## 1. DSH Desktop（桌面端）

Desktop 使用 **`desktop` profile**，不是 `web`。

```bash
dsh --version
dsh plugin --profile desktop add dsh-webai-gateway
# 完全退出 DSH Desktop 后重新打开
```

验证：

```bash
dsh --profile desktop --dump-config | grep -E 'webai-gateway|deepseek-auto'
```

打开方式：左栏「插件」组 → **AI 网关**；或 设置 →「网页版 AI 网关」。

> 常见错误：装到了 `web` profile → Desktop 不加载。卸载错误 profile：`dsh plugin --profile web remove dsh-webai-gateway`。

## 2. dsh web（浏览器）

```bash
dsh plugin --profile web add dsh-webai-gateway
dsh --profile web
```

浏览器打开 DSH Web 地址后，同上入口。重启 DSH 或按 Ctrl+R 重载渲染进程后侧边栏图标才会出现。

## 3. GitHub 直装 / tgz 安装

```bash
# GitHub（未发布 npm 或想跟 main）
dsh plugin --profile web add github:dailylights/dsh-webai-gateway
# Gitee 备用仓库
dsh plugin --profile web add https://gitee.com/dailylights/dsh-webai-gateway.git

# 本地目录 / tarball
dsh plugin --profile web add file:/绝对路径/dsh-webai-gateway
dsh plugin --profile web add /绝对路径/dsh-webai-gateway-4.2.0.tgz
```

校验 tarball：`sha256sum dsh-webai-gateway-4.2.0.tgz` 与 Release 附件 `.sha256` 比对。

### 从 v4.1 旧包名升级

v4.2 起包名由 `dsh-deepseek-web-v4` 改为 `dsh-webai-gateway`。旧 profile 里记录的是旧包名，**不是原地 npm 升级**，按下面步骤替换：

```bash
# 1) 先卸载旧包（账号/配置在 $DSH_HOME/storages 下，不受卸载影响）
dsh plugin --profile <profile> remove dsh-deepseek-web-v4
# 2) 安装新包
dsh plugin --profile <profile> add dsh-webai-gateway
# 3) 重启 DSH（Desktop 重开应用；web 重新执行启动命令）
dsh --profile <profile> --dump-config | grep -E 'webai-gateway|deepseek-auto'
```

- 首次启动新包时，状态目录会自动从 `$DSH_HOME/storages/dsh-deepseek-web` 复制到 `$DSH_HOME/storages/dsh-webai-gateway`（新目录已有数据则跳过，不覆盖）。
- 旧环境变量仍兼容：`DSH_DEEPSEEK_WEB_STATE`、`DEEPSEEK_BRIDGE_PORT`、`DEEPSEEK_ENGINE_PORT`、`DEEPSEEK_BRIDGE_LOG`、`DSH_DEEPSEEK_LOGIN_PORT`（新变量未设置时回退）。
- 手动写死旧 provider id `deepseek-web-v4` 的自定义 profile 片段需改成 `webai-gateway`（见 [DETAILS.md](DETAILS.md) 的 providers 共存说明）。

## 4. dsh-go（手机 / 局域网）

1. 本机按第 2 节安装本插件（`web` profile）。
2. 安装 dsh-go 插件（独立维护，负责把 `127.0.0.1` 的 dsh web 暴露到局域网）：
   `dsh plugin --profile web add github:xiazhi88/dshgo -w`
3. 启动 `dsh web`，打开「设置 → 局域网访问」，获取地址/二维码。
4. 手机 App 扫码或浏览器打开地址，进入 **AI 网关** 面板。

**安全边界**：本插件自身仍只监听回环，不因移动端改变监听地址。开启局域网暴露后，同网段设备可访问面板与网关：仅在可信局域网使用，不要开在公共 Wi-Fi，务必启用 dsh-go 的访问密码。详见 [MOBILE.md](MOBILE.md)。

## 5. 远程主机 / 服务器

方案 A：**SSH 端口转发（推荐，最小暴露面）**

```bash
# 在远程主机安装并启动 dsh web（只监听回环）
dsh plugin --profile web add dsh-webai-gateway
dsh --profile web

# 本地电脑建立隧道
ssh -N -L 18081:127.0.0.1:18081 -L 18082:127.0.0.1:18082 user@remote-host
```

之后本地客户端把 Base URL 指向 `http://127.0.0.1:18081/v1`；浏览器通过本地 DSH Web 地址使用面板。注意：远程主机若为机房 IP，网页版风控概率更高，建议仅小号/低频使用。

方案 B：dsh-go 局域网 + 可信网络。不要在公网直接反代 18081/18082（无内置公网鉴权）。

## 6. 常见错误表

| 错误/现象 | 原因 | 处理 |
|---|---|---|
| 安装成功但界面无入口 | profile 不匹配（desktop vs web），或未重启/未重载 | 用正确 profile 重装；完全重启 DSH / Ctrl+R |
| `engines.dsh` 不满足 / 安装被拒绝 | DSH 版本不在 `>=0.3.0-rc.2 <0.4.0` | 升级 DSH；或使用与当前 DSH 匹配的插件版本 |
| `dsh: command not found` | 未安装 DSH 或 PATH 不含 | 安装官方 DSH CLI，`which dsh` 确认 |
| `dump-config` 无 `webai-gateway` | profile 的 `dsh.profile.bundles` 缺本包，或包缺 `cordis.patch.yml` | 重装插件；确认 `npm pack` 产物含 `cordis.patch.yml`（`files` 已声明） |
| 面板接口 404 | 插件未激活或浏览器缓存旧 bundle | 重启 DSH；硬刷新；检查 `engine.log` |
| 端口被占用 | 18081/18082 被其它程序占用 | 设置环境变量 `DSH_WEBAI_GATEWAY_PORT`（gate）与 `DSH_WEBAI_GATEWAY_ENGINE_PORT`（引擎）后重启 |
| 浏览器内核下载失败 | 网络/镜像不可达 | 「运行」页切换大陆/国际镜像重试，或配置 `browserPath` 指向已有 Chrome/Edge |
| 引擎起不来 | 传输层强制 browser 但本机无浏览器 | 把 `transport` 改为 `auto` 或 `native`/`node`；或安装内核 |
| 登录后仍显示未登录 | token 未回填/会话未刷新 | 「登录」页点检查；重新内嵌登录；查看账号状态是否 `authExpired` |
| 请求 429/频繁 | 触发防封引擎配额或上游限流 | 看「防封」页熔断/配额；降低 `abMaxPerMinute`；等待冷却 |
| 生图失败 | 无生图账号或渠道签名失效 | 添加豆包/千问/星火账号；或配置豆包 bridge（元宝已封禁，不能作为生图渠道） |
| 手机访问 401 | 直接访问了 `127.0.0.1` 或 Host/Origin 栅栏 | 使用 dsh-go 提供的局域网地址；启用其访问密码 |
| 流式长时间无输出 | 上游慢/中间层断流 | 确认 `streamHeartbeatMs`（默认 15000）生效；查 `engine.log` 与「总览」最近流水错误 |
| Electron/WebView 页面卡顿 | 面板数据 4 秒轮询 + 大账号库 | 减少同屏账号数（分组折叠），关闭不需要的页面 |

## 7. 端口 / 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `DSH_WEBAI_GATEWAY_PORT` | 18081 | gate 端口（引擎默认 +1） |
| `DSH_WEBAI_GATEWAY_ENGINE_PORT` | 18082 | 引擎端口覆盖 |
| `DSH_WEBAI_GATEWAY_STATE` | `$DSH_HOME/storages/dsh-webai-gateway` | 状态目录覆盖（测试用） |
| `DSH_WEBAI_GATEWAY_LOGIN_PORT` | 18090 | 登录辅助端口（旧 `DSH_DEEPSEEK_LOGIN_PORT` 兼容） |
| `DSH_WEBAI_GATEWAY_LOG` | `/tmp/webai-gateway.log` | 引擎日志覆盖（旧 `DEEPSEEK_BRIDGE_LOG` 兼容） |
| `DSW_REFRESH_CHECK_MS` | 60000 | token 续期调度检查间隔 |
| 旧变量（v4.2 前） | — | `DSH_DEEPSEEK_WEB_STATE` / `DEEPSEEK_BRIDGE_PORT` / `DEEPSEEK_ENGINE_PORT` / `DSH_DEEPSEEK_LOGIN_PORT` 仍作为新变量未设置时的回退 |

## 8. 卸载与清理

```bash
dsh plugin --profile <profile> remove dsh-webai-gateway
# 彻底清除账号/配置/台账（不可恢复）：
rm -rf "$DSH_HOME/storages/dsh-webai-gateway"
```

## 8.5 常驻部署（systemd / launchd）

DSH 插件通常按需拉起引擎；如果希望把它当作常驻本地网关（例如供本机多个 CLI 长期调用），推荐用系统服务托管而不是 `nohup`。

仓库提供模板：

- Linux（systemd）：`scripts/deploy/dsh-webai-gateway.service`
- macOS（launchd）：`scripts/deploy/com.dailylights.dsh-webai-gateway.plist`

使用前把模板中的用户名与路径替换为实际值（`~/.dsh/profiles/web/node_modules/dsh-webai-gateway/server/server.mjs`），然后：

```bash
# Linux
mkdir -p ~/.config/systemd/user
cp scripts/deploy/dsh-webai-gateway.service ~/.config/systemd/user/
systemctl --user daemon-reload && systemctl --user enable --now dsh-webai-gateway
journalctl --user -u dsh-webai-gateway -f

# macOS
cp scripts/deploy/com.dailylights.dsh-webai-gateway.plist ~/Library/LaunchAgents/
launchctl load ~/Library/LaunchAgents/com.dailylights.dsh-webai-gateway.plist
```

实践建议：

- 日志交给 journald / launchd 重定向文件，并配置 `logrotate`（文件日志）或 `SystemMaxUse`（journald）；
- 崩溃由 `Restart=on-failure` / `KeepAlive` 自动重启，但连续失败会触发限流（`StartLimitBurst`），先看日志再重启；
- 环境变量（如回传令牌）放入 `EnvironmentFile`（权限 600），不要写进 unit 文件；
- 升级前执行 `npm run preflight`（`node scripts/preflight.mjs`）：只读检查 Node 版本、DSH、profile、端口占用、旧状态目录、敏感文件权限、浏览器可用性与配置可读性；`--json` 供 CI 使用。

## 9. 发布流程（维护者）

发版只通过 CI：推送 `v4.2.0` 这类 tag 触发 `.github/workflows/release.yml`：

1. 校验 tag 与 `package.json` version 一致、tag 指向当前提交、Release 尚不存在；
2. 跑 `node test/verify.mjs --full`；
3. `npm pack` + `sha256sum`；
4. `npm publish --provenance --access public`（`NPM_TOKEN`，`npm-release` environment 串行）；
5. 创建 GitHub Release 并附 `.tgz` 与 `.sha256`。

本地验证：`bash scripts/check-dsh.sh && node test/verify.mjs --full`。
