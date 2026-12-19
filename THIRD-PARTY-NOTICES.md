# 第三方组件与许可证声明

本插件 `dsh-deepseek-web-v4` 整体以 **GPL-3.0-only** 发布，因为包含了下列 GPL-3.0 组件的衍生代码。

## 组件清单

| 组件 | 来源 | 许可证 | 在本项目中的用途 |
|---|---|---|---|
| dsh-deepseek-web | https://github.com/irerc/dsh-deepseek-web | MIT | 主干：引擎、PoW、传输层、防风控、账号池、设置面板骨架 |
| dsh-web-proxy | https://github.com/keb-ght/dsh-web-proxy | MIT（其 tool-parser.mjs 为 GPL-3.0） | `vendor/keb/anthropic.mjs`（Anthropic 协议层）、`vendor/keb/vision.mjs`（参考）、`vendor/keb/models.mjs`（参考）、`vendor/keb/tool-parser.mjs` |
| ds-free-api | https://github.com/NIyueeE/ds-free-api | GPL-3.0 | `vendor/keb/tool-parser.mjs` 的原始来源（工具调用解析，1:1 移植为 JS） |

### v3.0 新增的多渠道组件/参考

| 组件 | 来源 | 许可证 | 用途 |
|---|---|---|---|
| yuanbao-openai-api（QIMEI 签名模块） | https://github.com/Mao2973464622/yuanbao-openai-api | 见上游仓库 | `vendor/yuanbao/qimei-standalone.cjs` + `qimei-modules.json.gz`：元宝网页版 QIMEI 签名（jsvmp 模块搬迁），gzip 压缩存储、惰性解压加载 |
| webai2api | https://github.com/duruoxian/webai2api | MIT | 多渠道统一抽象、Connect/OpenWebUI 协议、跨渠道路由与防封设计的**参考实现**（思想借鉴，未复制代码） |
| doubao2api | https://github.com/SoccerClub/doubao2api | Apache-2.0 | 豆包协议、生图、多模态能力的**参考实现**（思想借鉴） |
| qwen2API / Kimi2API / spark-free-api | 见 docs/COMPETITIVE-ANALYSIS.md | 见各上游 | 千问/Kimi/星火协议端点与鉴权方式的**参考实现**（思想借鉴，适配器为独立编写） |

> 说明：多渠道协议适配器（`server/providers/*.mjs`、`server/cross-router.mjs`）均为本项目独立编写，
> 仅参考上述开源项目公开的协议文档与实测端点，未复制其源码。QIMEI 签名模块为原样搬迁的第三方组件，
> 其许可与版权归上游所有；使用时请遵守相应上游条款。

## GPL-3.0 义务履行

- 本项目完整源码（含上述衍生文件）随分发一并提供。
- 保留了原始版权与许可证声明（`vendor/keb/LICENSE`）。
- 衍生文件头部保留了来源与许可证说明。
- 修改处已在文件注释中标注。

## MIT 组件声明

MIT 许可的 `dsh-deepseek-web`（Copyright (c) 2026 irerc）与 `dsh-web-proxy`（Copyright (c) keb-ght）的原始许可文本随其代码保留。MIT 许可允许在保留版权声明的前提下并入 GPL 作品并以 GPL 发布，符合双方条款。
