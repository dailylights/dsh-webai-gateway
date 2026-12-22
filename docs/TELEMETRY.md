# 匿名诊断回传、使用体验洞察与检查更新

> 面向「更多人使用」的可观测性设计：**默认开启、可一键关闭、采集清单公开、内容可先预览**。
> 面板入口：**「运行」→「使用体验·洞察」** 与 **「运行」→「诊断·回传与检查更新」**。

## 1. 设计原则

1. **默认开启（opt-out）**：`telemetryEnabled`、`uxInsightsEnabled`、`uxFeedbackEnabled` 均默认 `true`。老用户若曾显式关闭则保持关闭；任何人都可在插件页一键关闭或改为「仅本地收集」。
2. **采集清单透明**：只采集下方白名单字段，面板「预览回传内容」可查看完整报告，菜单「?」逐项说明含义。
3. **强脱敏**：抹除 JWT、`sk-` 密钥、`Bearer` 凭据、`token/cookie/authorization` 键值、邮箱、手机号、IPv4/IPv6、本机路径、URL 与长哈希；错误归类限定为有限枚举。
4. **绝不采集**：token、cookie、邮箱、手机号、账号 ID / 会话 ID、硬件或网络标识、提示词、请求正文、响应正文、堆栈中的本地路径与 URL。
5. **无凭据不联网**：默认 `telemetryTarget=auto`，只有配置了 GitHub/Gitee 令牌或 HTTPS Webhook 才会真正发起回传；否则数据只留在本地队列，绝不静默发往第三方。
6. **可审计、不破坏业务**：面板可预览回传内容、导出诊断包与体验报告、清空数据；采集与回传异常一律静默降级，绝不影响网关请求。

### 采集清单（全部字段）

| 类别 | 字段 | 用途 |
|---|---|---|
| 错误事件 | `category`（有限枚举）、`code`、`status`、`channel`、`model`、`source`、≤200 字脱敏短消息、`count` | 定位兼容性、协议与渠道故障 |
| 请求体验 | 请求数/成功数/失败数、成功率、P50/P95/均值耗时、渠道与模型可用性排行、状态码分布 | 了解真实成功率与延迟瓶颈 |
| 功能使用 | 白名单动作枚举（配置变更、登录、导入/导出、批量、检查更新、回传、反馈等）的计数 | 了解哪些功能被使用、哪些无人问津 |
| 满意度 | 1–5 星评分、固定标签、≤160 字强脱敏一句话反馈 | 直接了解用户主观体验 |
| 运行环境 | Node 版本、平台/架构（如 `linux/x64`）、插件版本、匿名随机 UUID（可关闭） | 区分版本与平台兼容性 |

## 2. 错误采集与去重

- 采集源：gate 路由异常与错误日志、引擎 `server.mjs` 的错误日志（共用 `<STATE_DIR>/telemetry-events.ndjson`）。
- 去重：相同指纹（source + category + code + channel + model + status + message）在 **5 分钟**内只累加 `count`，不新增记录。
- 上限：本地队列最多 **500** 条，单批最多 **30** 条；成功上报只删除已上报的头部事件，失败保留队列下次重试。
- 体验指标通过 `server/metrics.mjs` 的脱敏 sink 自动汇入 `server/insights.mjs`，仅传计数/耗时/状态/错误分类所需字段，不含 `account` 或 `requestId`。

## 3. 使用体验洞察（本地可视化 + 健康度建议）

`server/insights.mjs` 将脱敏数据落盘在 `<STATE_DIR>/insights.json`（0600），保留最近 14 天按天桶、400 个延迟样本、30 条脱敏反馈，并支持按 `day / week / all` 三个窗口聚合：

- **体验健康度评分（0–100）**：综合成功率、P95 延迟、渠道可用性、错误分类与满意度评分，给出等级（良好 / 一般 / 需关注）。
- **自动建议**：基于聚合数据输出可执行建议，例如「某渠道成功率偏低，可降低权重」「凭据失效较多，建议重登或开启续期」「限流较多，建议扩充账号池或降低 RPM」「P95 偏高，建议切换传输层」。
- **满意度微反馈**：面板可选 1–5 星 + 固定标签（`稳定/速度/功能/文档/兼容/其他`）+ 一句话，文本强脱敏至 ≤160 字后入库，可随回传上报或仅留本地。
- **一键体验报告**：面板「生成体验报告」/「下载报告」/「复制报告」输出 Markdown，含健康度、核心指标、渠道可用性表、错误分类、功能使用、最近脱敏反馈与自动建议，可直接粘贴到 GitHub/Gitee Issue。

## 4. 回传目标与频率

| 目标 | 说明 |
|---|---|
| `auto`（默认） | **按序故障转移**：GitHub Issues（主）→ Gitee Issues（备）→ 多个自定义 Webhook（备）；主通道失败自动切换下一通道，全部失败保留本地队列。无任何可用凭据时保持离线 |
| `github` | POST `https://api.github.com/repos/dailylights/dsh-webai-gateway/issues`，带 `telemetry` 标签，**公开可见**；可继续回退到 Webhook 备用地址 |
| `gitee` | POST `https://gitee.com/api/v5/repos/dailylights/dsh-webai-gateway/issues`，带 `telemetry` 标签；可继续回退到 Webhook 备用地址 |
| `webhook` | POST 自定义 HTTPS Webhook（JSON 报告体；回环 `http://127.0.0.1` / `localhost` 仅供本机调试）；支持在 `telemetryEndpoints` 配置多个备用地址，上一个失败自动切下一个 |
| `offline` | 仅本地收集，不联网；适合私有/合规敏感环境 |

- **备用通道与故障转移**：`telemetryFallbackEnabled`（默认 `true`）控制 `auto` 模式是否跨 GitHub / Gitee / Webhook 自动切换；`uploadReport` 返回 `attempts` 列表便于面板查看每个通道的尝试结果。手动回传可通过下拉框指定「自动通道链 / 仅 GitHub / 仅 Gitee / 仅 Webhook」。
- 周期默认 **6 小时**（下限 5 分钟），面板可选 30 分钟 / 1 小时 / 6 小时 / 12 小时 / 24 小时。
- 失败指数退避：每次可重试失败把间隔翻倍，上限 24 小时；配置变更时立即重置定时器。
- 凭据来源：`config.telemetryToken` / `telemetryGithubToken` / `telemetryGiteeToken` 或环境变量 `DSH_WEBAI_GATEWAY_TELEMETRY_TOKEN`、`GITHUB_TOKEN`、`GITEE_TOKEN`；仅保存在本机 `config.json`（0600），不出现在任何报告字段里。独立令牌可分别指定 GitHub 与 Gitee，避免串用。
- 报告体 `ux` 字段随每次回传附带近 7 天匿名体验聚合摘要；诊断包也包含 `insights` 字段。
- 匿名安装 ID：默认生成随机 UUID 存于 `<STATE_DIR>/telemetry-instance.json`，可在面板关闭；不含设备/网络可识别信息。

> **公开可见性提示**：GitHub/Gitee Issues 上的回传内容对所有人可见。如不希望公开任何运行环境信息，请选「仅本地收集」或私有 Webhook，并随时可在面板「预览回传内容」核对。

## 5. 检查更新

- 主仓库 GitHub `https://github.com/dailylights/dsh-webai-gateway`，备用仓库 Gitee `https://gitee.com/dailylights/dsh-webai-gateway`，**任何更改双渠道同步**。
- `/update/check`：GitHub Releases 优先、Gitee Releases 回退；只读比较版本，不自动安装；结果缓存 5 分钟避免频繁请求。
- 自动检查：`updateCheckEnabled`（默认 `true`）+ `updateCheckIntervalMs`（默认 6 小时），启动 20 秒后检查一次；连续失败自动退避。
- `updateIgnoredVersion`：忽略指定版本；面板「检查更新」仍可手动查看。
- 一键安装（`/update/install`）保留原行为：下载 tgz → 备份旧目录 → 替换 → 提示重启 DSH，不会自动触发。

## 6. 状态文件（均位于 `<STATE_DIR>`，权限 0600）

| 文件 | 内容 |
|---|---|
| `telemetry-events.ndjson` | 待回传的脱敏错误事件（每行一条 JSON） |
| `telemetry-status.json` | 上次尝试/成功时间、失败原因、累计批次数、下次计划时间 |
| `telemetry-instance.json` | 匿名随机 UUID |
| `insights.json` | 脱敏体验聚合、功能使用频次、满意度反馈（可通过面板一键清空） |

## 7. 相关端点

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/dsh-webai-gateway/telemetry/status` | 回传与更新检查状态 |
| GET | `/dsh-webai-gateway/telemetry/preview` | 预览待回传报告（含 `ux` 聚合，不发送） |
| POST | `/dsh-webai-gateway/telemetry/upload` | 立即回传一次（忽略开关与周期）；请求体可传 `{"target":"github\|gitee\|webhook"}` 指定单通道测试，缺省走自动故障转移链 |
| GET | `/dsh-webai-gateway/ai-install-prompt` | 获取「复制给 AI 自主安装配置」的完整提示词 |
| POST | `/dsh-webai-gateway/telemetry/clear` | 清空本地待回传队列 |
| GET | `/dsh-webai-gateway/insights?window=day\|week\|all` | 体验聚合摘要 + Markdown 报告 |
| GET | `/dsh-webai-gateway/insights/report` | 下载脱敏体验报告（Markdown） |
| POST | `/dsh-webai-gateway/insights/reset` | 清空本地体验洞察与反馈 |
| POST | `/dsh-webai-gateway/feedback` | 提交 1–5 星满意度与脱敏一句话反馈 |
| POST | `/dsh-webai-gateway/feedback/clear` | 清空满意度反馈 |
| GET | `/dsh-webai-gateway/support/bundle` | 下载脱敏诊断包 JSON |
| GET | `/dsh-webai-gateway/update/status` | 自动检查更新配置与上次结果 |
| GET | `/dsh-webai-gateway/update/check` | 手动检查最新 release |

## 8. 双渠道同步约定

本项目 GitHub 为主仓库、Gitee 为备用仓库。任何提交、标签、发版都必须**同时推送两个渠道**：

```bash
export GITHUB_TOKEN='...'
export GITEE_TOKEN='...'
npm run sync   # 等价 bash scripts/sync-remotes.sh
```

脚本会推送 `origin main` 与 `gitee main`/`gitee master` + 全部标签，并逐一校验双端提交 SHA 一致。Gitee 历史默认分支为 `master`，始终与 `main` 保持同一提交。
