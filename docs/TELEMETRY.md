# 匿名错误日志定时回传与检查更新

> 面向「更多人使用」的可观测性设计：默认不联网、全部开关在插件页可见、回传内容可先预览。
> 面板入口：**「运行」→「诊断·回传与检查更新」**。

## 1. 设计原则

1. **Opt-in**：`telemetryEnabled` 默认 `false`。不开启时错误只写入本机状态目录队列，不发出任何网络请求。
2. **强脱敏**：只采集错误分类、错误码、状态码、渠道、模型、`source` 与脱敏后的短消息（`≤200` 字符）。
3. **绝不采集**：token、cookie、邮箱、手机号、IP、账号 ID / 会话 ID、硬件或网络标识、提示词、请求正文、响应正文、堆栈中的本地路径与 URL。
4. **可审计**：面板可「预览回传内容」「导出诊断包」，并在状态行展示待回传条数、有效目标、上次成功时间与失败原因。
5. **不破坏业务**：采集与回传失败一律静默降级，绝不影响网关请求。

## 2. 采集与去重

- 采集源：gate 路由异常与错误日志、引擎 `server.mjs` 的错误日志（两者共用 `<STATE_DIR>/telemetry-events.ndjson`）。
- 脱敏规则：抹除 JWT、`sk-` 密钥、`Bearer` 凭据、`token/cookie/authorization` 键值、邮箱、手机号、IPv4/IPv6、本机路径、URL、长哈希；错误归类限定为 `auth / rate_limit / ban / network / browser / transport / protocol / config / upstream / unknown`。
- 去重：相同指纹（source + category + code + channel + model + status + message）在 **5 分钟**内只累加 `count`，不新增记录。
- 上限：本地队列最多 **500** 条，单批最多 **30** 条；成功上报只删除已上报的头部事件，失败保留队列下次重试。

## 3. 回传目标与频率

| 目标 | 说明 |
|---|---|
| `auto`（默认） | 依次尝试 GitHub Issues（主仓库）→ Gitee Issues（备用仓库）→ 自定义 Webhook；无可用凭据时保持离线 |
| `github` | POST `https://api.github.com/repos/dailylights/dsh-webai-gateway/issues`，带 `telemetry` 标签，**公开可见** |
| `gitee` | POST `https://gitee.com/api/v5/repos/daylights/dsh-webai-gateway/issues`，带 `telemetry` 标签 |
| `webhook` | POST 自定义 HTTPS Webhook（JSON 报告体；回环 `http://127.0.0.1` / `localhost` 仅供本机调试） |
| `offline` | 仅本地收集，不联网；适合私有/合规敏感环境 |

- 周期默认 **6 小时**（下限 5 分钟），可在面板选择 30 分钟 / 1 小时 / 6 小时 / 12 小时 / 24 小时。
- 失败指数退避：每次可重试失败把间隔翻倍，上限 24 小时；配置变更时立即重置定时器。
- 凭据来源：`config.telemetryToken` 或环境变量 `DSH_WEBAI_GATEWAY_TELEMETRY_TOKEN`、`GITHUB_TOKEN`、`GITEE_TOKEN`；仅保存在本机 `config.json`（0600），不出现在任何报告字段里。
- 匿名安装 ID：默认生成随机 UUID 存于 `<STATE_DIR>/telemetry-instance.json`，可在面板关闭；不含设备/网络可识别信息。

> 若在意公开 Issue 暴露运行环境信息，请选「仅本地收集」或私有 Webhook；导出诊断包后通过 [SECURITY.md](../SECURITY.md) 的私有渠道反馈。

## 4. 检查更新

- 主仓库 GitHub `https://github.com/dailylights/dsh-webai-gateway`，备用仓库 Gitee `https://gitee.com/daylights/dsh-webai-gateway`，**两项更改双渠道同步**。
- `/update/check`：GitHub Releases 优先、Gitee Releases 回退；只读比较版本，不自动安装；结果缓存 5 分钟避免频繁请求。
- 自动检查：`updateCheckEnabled`（默认 `true`）+ `updateCheckIntervalMs`（默认 6 小时），启动 20 秒后检查一次；连续失败自动退避。
- `updateIgnoredVersion`：忽略指定版本；面板「检查更新」仍可手动查看。
- 一键安装（`/update/install`）保留原行为：下载 tgz → 备份旧目录 → 替换 → 提示重启 DSH，不会自动触发。

## 5. 状态文件（均位于 `<STATE_DIR>`）

| 文件 | 权限 | 内容 |
|---|---|---|
| `telemetry-events.ndjson` | 0600 | 待回传的脱敏错误事件（每行一条 JSON） |
| `telemetry-status.json` | 0600 | 上次尝试/成功时间、失败原因、累计批次数、下次计划时间 |
| `telemetry-instance.json` | 0600 | 匿名随机 UUID |

## 6. 相关端点

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/dsh-webai-gateway/telemetry/status` | 回传与更新检查状态 |
| GET | `/dsh-webai-gateway/telemetry/preview` | 预览待回传报告（不发送） |
| POST | `/dsh-webai-gateway/telemetry/upload` | 立即回传一次（忽略开关与周期） |
| POST | `/dsh-webai-gateway/telemetry/clear` | 清空本地待回传队列 |
| GET | `/dsh-webai-gateway/support/bundle` | 下载脱敏诊断包 JSON |
| GET | `/dsh-webai-gateway/update/status` | 自动检查更新配置与上次结果 |
| GET | `/dsh-webai-gateway/update/check` | 手动检查最新 release |

## 7. 双渠道同步约定

本项目 GitHub 为主仓库、Gitee 为备用仓库。任何提交、标签、发版都必须**同时推送两个渠道**：

```bash
export GITHUB_TOKEN='...'
export GITEE_TOKEN='...'
npm run sync   # 等价 bash scripts/sync-remotes.sh
```

脚本会推送 `origin main` 与 `gitee main`/`gitee master` + 全部标签，并逐一校验双端提交 SHA 一致。Gitee 历史默认分支为 `master`，始终与 `main` 保持同一提交。
