# 第三方组件与许可证声明

本插件 `dsh-webai-gateway` 以 **MIT + NO CLAUDE License（MITNC-1.0）** 发布（见 [LICENSE](LICENSE)）：对所有人保留 MIT 式宽松授权，唯独排除 Anthropic, PBC 及其关联方与 Claude 系列产品/爬虫/研究模型。

> **v4.5.0 许可清理**：此前 `vendor/keb/` 下的 4 个文件（`tool-parser.mjs`、`anthropic.mjs`、`models.mjs`、`vision.mjs`）来自 GPL-3.0 项目，与 MITNC-1.0 不兼容，已全部删除；其中被使用的两项能力已由本项目**净室重写**为 `server/tool-call-parser.mjs` 与 `server/anthropic-protocol.mjs`。当前仓库不再包含 GPL 衍生代码。

## 组件清单

| 组件 | 来源 | 许可证 | 在本项目中的用途 |
|---|---|---|---|
| dsh-deepseek-web | https://github.com/irerc/dsh-deepseek-web | MIT | 主干：引擎、PoW、传输层、防风控、账号池、设置面板骨架 |

> 注：`dsh-deepseek-web` 为 MIT 许可，允许在保留版权与许可声明的前提下再分发与演绎。

### 多渠道组件 / 参考实现

| 组件 | 来源 | 许可证 | 用途 |
|---|---|---|---|
| yuanbao-openai-api（QIMEI 签名模块） | https://github.com/Mao2973464622/yuanbao-openai-api | 见上游仓库 | `vendor/yuanbao/qimei-standalone.cjs` + `qimei-modules.json.gz`：元宝网页版 QIMEI 签名（jsvmp 模块搬迁），gzip 压缩存储、惰性解压加载。**v4.6.0 起元宝渠道临时封禁，模块仅随包保留、不加载也不参与任何路由**，等待后续许可与实现评估 |
| webai2api | https://github.com/duruoxian/webai2api | MIT | 多渠道统一抽象、Connect/OpenWebUI 协议、跨渠道路由与防封设计的**参考实现**（思想借鉴，未复制代码） |
| doubao2api | https://github.com/SoccerClub/doubao2api | Apache-2.0 | 豆包协议、生图、多模态能力的**参考实现**（思想借鉴） |
| qwen2API / Kimi2API / spark-free-api | 见 docs/COMPETITIVE-ANALYSIS.md | 见各上游 | 千问/Kimi/星火协议端点与鉴权方式的**参考实现**（思想借鉴，适配器为独立编写） |

> 说明：多渠道协议适配器（`server/providers/*.mjs`、`server/cross-router.mjs`）均为本项目独立编写，
> 仅参考上述开源项目公开的协议文档与实测端点，未复制其源码。QIMEI 签名模块为原样搬迁的第三方组件，
> 其许可与版权归上游所有（上游仓库未声明标准许可证）；使用时请遵守相应上游条款，后续版本会评估替换为独立实现。

## 净室重写记录（v4.5.0）

| 已移除文件 | 原来源 / 许可 | 替代实现 | 依据 |
|---|---|---|---|
| `vendor/keb/tool-parser.mjs` | ds-free-api（GPL-3.0）`tool_parser.rs` → dsh-web-proxy（GPL-3.0） | `server/tool-call-parser.mjs` | 模型公开的工具调用标记格式与既有行为契约 |
| `vendor/keb/anthropic.mjs` | dsh-web-proxy（GPL-3.0）`dsp/anthropic.mjs` | `server/anthropic-protocol.mjs` | Anthropic Messages API 公开规范（2023-06-01） |
| `vendor/keb/models.mjs`、`vision.mjs` | dsh-web-proxy（GPL-3.0），未被引用 | 无（直接删除） | — |
| `vendor/keb/LICENSE` | GPL-3.0 文本 | 无（直接删除） | — |

重写原则：只依据公开协议与行为契约（输入/输出样例），不复制上游源码、注释与内部结构；新模块头部均已标注独立实现来源。行为差异仅有一处有意修正：旧实现在单个 `<invoke>` 含多个 `<parameter>` 时会漏掉间隔参数，新实现完整保留全部参数（重复参数名以最后一个为准）。

> 许可结论：自 v4.5.0 起，本仓库全部源代码与文档均以 MITNC-1.0 单一许可发布，不再包含 GPL-3.0 或其他 copyleft 代码；旧标签（≤ v4.4.1）中的 `vendor/keb/` 仍属其原始 GPL-3.0 条款，仅作历史存档，不随新版本分发。

## MIT 组件声明

MIT 许可的 `dsh-deepseek-web`（Copyright (c) 2026 irerc）的原始许可文本随其代码保留，MIT 条款允许在保留版权声明的前提下再分发。

## 附：上游 MIT 许可原文（dsh-deepseek-web）

```text
MIT License

Copyright (c) 2026 irerc

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
