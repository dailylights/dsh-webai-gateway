/**
 * 客户端一键接入片段（v4.3）
 * ===========================================================================
 * 根据当前端口与模型目录，动态生成可直接复制的配置片段：
 *   curl / OpenAI Python / OpenAI Node / LangChain / Cursor / Claude Code / DSH
 * 只使用回环地址与模型 id，不包含任何凭据。
 */
import { allModels, AUTO_MODEL } from './providers/registry.mjs';

const DEFAULT_MODELS = ['auto', 'deepseek-auto', 'kimi/k2.5', 'doubao/chat'];

function modelIds() {
  try {
    const ids = [AUTO_MODEL.id, ...allModels().map((m) => m.id)];
    return Array.from(new Set(ids));
  } catch {
    return DEFAULT_MODELS;
  }
}

function baseUrl(port) {
  return `http://127.0.0.1:${Number(port) || 18081}`;
}

/**
 * 生成接入片段列表。
 * @param {object} opts { port, model, stream }
 * @returns {Array<{id, label, lang, description, code}>}
 */
export function buildSnippets({ port = 18081, model = 'auto' } = {}) {
  const base = baseUrl(port);
  const m = String(model || 'auto');
  const models = modelIds();
  const pick = models.includes(m) ? m : 'auto';

  return [
    {
      id: 'curl',
      label: 'curl',
      lang: 'bash',
      description: '命令行快速验证（流式/非流式均可）',
      code: `curl ${base}/v1/chat/completions \\
  -H 'Content-Type: application/json' \\
  -d '{"model":"${pick}","messages":[{"role":"user","content":"你好"}]}'`,
    },
    {
      id: 'openai-python',
      label: 'OpenAI Python SDK',
      lang: 'python',
      description: 'pip install openai 后直接替换 base_url',
      code: `from openai import OpenAI

client = OpenAI(base_url="${base}/v1", api_key="local")
resp = client.chat.completions.create(
    model="${pick}",
    messages=[{"role": "user", "content": "你好"}],
)
print(resp.choices[0].message.content)`,
    },
    {
      id: 'openai-node',
      label: 'OpenAI Node SDK',
      lang: 'javascript',
      description: 'npm i openai 后直接替换 baseURL',
      code: `import OpenAI from 'openai';

const client = new OpenAI({ baseURL: '${base}/v1', apiKey: 'local' });
const resp = await client.chat.completions.create({
  model: '${pick}',
  messages: [{ role: 'user', content: '你好' }],
});
console.log(resp.choices[0].message.content);`,
    },
    {
      id: 'langchain',
      label: 'LangChain (ChatOpenAI)',
      lang: 'python',
      description: '在 LangChain 中当作 OpenAI 兼容模型使用',
      code: `from langchain_openai import ChatOpenAI

llm = ChatOpenAI(
    model="${pick}",
    base_url="${base}/v1",
    api_key="local",
    temperature=0.7,
)
print(llm.invoke("你好").content)`,
    },
    {
      id: 'cursor',
      label: 'Cursor / 兼容 IDE',
      lang: 'json',
      description: '在「Models → OpenAI API Key」里覆盖 Base URL',
      code: `{
  "OpenAI Base URL": "${base}/v1",
  "OpenAI API Key": "local",
  "model": "${pick}"
}`,
    },
    {
      id: 'claude-code',
      label: 'Claude Code（Anthropic 协议）',
      lang: 'bash',
      description: '本网关同时提供 /v1/messages，可直接作为 ANTHROPIC_BASE_URL',
      code: `export ANTHROPIC_BASE_URL="${base}"
export ANTHROPIC_API_KEY="local"
export ANTHROPIC_MODEL="${pick}"
claude`,
    },
    {
      id: 'openai-env',
      label: '环境变量（通用 OpenAI 客户端）',
      lang: 'bash',
      description: '很多 CLI 工具只认环境变量',
      code: `export OPENAI_BASE_URL="${base}/v1"
export OPENAI_API_KEY="local"
export OPENAI_MODEL="${pick}"`,
    },
  ];
}

export function modelChoices() {
  return modelIds();
}
