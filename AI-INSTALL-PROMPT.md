# AI 自主安装提示词（复制给任意 AI 即可）

> 把下面代码块中的**全部内容**复制给 Claude / ChatGPT / DeepSeek / Gemini / Cursor / CodeBuddy 等任意 AI 助手，
> 它会按步骤检查环境、选择仓库、安装并验证 `dsh-webai-gateway`。

```text
请帮我自主安装并配置 DSH 插件 dsh-webai-gateway，完整按下面步骤执行，每一步都先检查再操作，遇到错误先诊断再继续，最后给我一份结果清单。

【项目信息】
- 名称：dsh-webai-gateway（网页版 AI 网关：DeepSeek / 豆包 / 千问 / Kimi / 讯飞星火五渠道统一反代；腾讯元宝自 v4.6.0 起临时封禁）
- 主仓库（GitHub）：https://github.com/dailylights/dsh-webai-gateway
- 备用仓库（Gitee）：https://gitee.com/dailylights/dsh-webai-gateway
- 要求：Node.js >= 22；DSH 0.3.x（>=0.3.0-rc.2 <0.4.0）；仅监听 127.0.0.1
- 发布包：优先使用 Release 中的 dsh-webai-gateway-4.2.2.tgz 或 dsh-webai-gateway.tgz

【步骤 1：环境探测】
1. 运行 node -v 与 dsh --version，确认 Node >= 22、DSH 0.3.x。
2. 询问或判断我要安装的目标 profile：DSH Desktop 用 desktop；dsh web / dsh-go / 手机访问用 web。不确定时先运行 bash scripts/check-dsh.sh（若已有项目副本）并列出两个 profile 的差异让我选。
3. 若 dsh 命令不存在，说明需要先安装 DSH 0.3.x，并停止后续安装（不要擅自安装未知来源的 dsh 二进制）。

【步骤 2：获取源码（优先 GitHub，失败自动切 Gitee）】
1. 选择一个临时/工作目录，执行：
   git clone --depth 1 https://github.com/dailylights/dsh-webai-gateway.git
2. 若 GitHub 不可达，改用：
   git clone --depth 1 https://gitee.com/dailylights/dsh-webai-gateway.git
3. 进入目录后确认 package.json 的 name=dsh-webai-gateway、cordis.patch.yml 存在、version >= 4.2.2。

【步骤 3：安装插件】
1. 优先使用官方插件命令（把 <profile> 换成 desktop 或 web）：
   dsh plugin --profile <profile> add ./dsh-webai-gateway
2. 若命令格式与当前 DSH 版本不同，先执行 dsh plugin --help 查看真实语法，再按实际语法安装；也可使用本地包路径 file:<绝对路径>/dsh-webai-gateway 或 Release 的 .tgz。
3. 若安装被版本约束拒绝，报告当前 DSH 版本并提示升级到 0.3.x，不要绕过 engines 校验。

【步骤 4：验证】
1. 执行 dsh --profile <profile> --dump-config，确认输出包含 dsh-webai-gateway 以及 deepseek-auto、auto、doubao/seedream-edit、qwen/image-edit 等模型。
2. 检查 ~/.dsh/profiles/<profile>/package.json 的 dsh.profile.bundles 是否包含 dsh-webai-gateway。
3. 若项目内有 test/verify.mjs，运行 node test/verify.mjs 并报告结果。
4. 提示我重启 DSH（完全退出再打开），在左栏「插件」组点击「AI 网关」打开面板。

【步骤 5：安全与隐私约束（必须遵守）】
- 绝不把任何 token、cookie、账号密码写入日志、Issue、聊天回复或公开文件；需要令牌时只让我自己在面板里填写。
- 不要把网关监听地址改为 0.0.0.0，不要配置代理池或 IP 轮换；手机/局域网访问请单独安装 dsh-go。
- 不要执行 curl | sh 之类的未审阅管道脚本；如需一键脚本，先阅读 scripts/setup.sh 内容再决定。
- 提醒我：本项目以网页版登录态运行，处于平台条款边缘，请只用小号、不要绑定主账号、仅供个人学习使用。

【步骤 6：汇报】
最后用一张清单汇报：Node/DSH 版本、使用的 profile、使用的仓库（GitHub/Gitee）、安装路径、验证命令与结果、重启与首次登录指引、以及仍未完成的步骤。
```
