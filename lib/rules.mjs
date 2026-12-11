// 1min.AI 兼容接口（https://api.1min.ai/openai/v1）对每个模型的参数规则。
//
// 依据 https://docs.1min.ai/docs/api/openai-compatible：1min 对不支持的参数直接
// 返回 400，而不是悄悄忽略，所以发请求之前要按模型把它们去掉。
//
// 规则分两层：先按模型 id 的形态归到一个模型组，再套上个别模型的例外。

// 1min 的输出上限：普通模型 32,768 tokens，GPT-4o 16,384。超过会被拒绝。
export const API_OUTPUT_CAP = 32768

// 采样类参数：OpenAI reasoning 模型、DeepSeek、Z.AI/GLM 全部不接受。
export const SAMPLING_PARAMS = ["temperature", "top_p", "stop", "frequency_penalty", "presence_penalty"]

const ALL = ["auto", "none", "required", "named"]
const NO_NAMED = ["auto", "none", "required"]
const NO_REQUIRED = ["auto", "none", "named"]
const AUTO_ONLY = ["auto"]

const BASE = {
  // temperature 和 top_p
  sampling: true,
  stop: true,
  penalties: true,
  // 接受 reasoning_effort
  reasoningEffort: false,
  // 带工具的请求必须显式写 reasoning_effort: "none"
  effortNoneForTools: false,
  // 原生工具调用
  tools: true,
  // tool_choice 允许的取值：auto、none、required、named（指定函数）
  toolChoice: ALL,
  // parallel_tool_calls："yes" 可用，"omit" 必须省略
  parallel: "yes",
  // 工具定义里的 strict
  strict: false,
  jsonObject: true,
  jsonSchema: true,
  // 接受 developer 角色；不接受的要改成 system
  developerRole: false,
  outputCap: API_OUTPUT_CAP,
}

export const GROUPS = {
  openai: { ...BASE, vendor: "openai", strict: true, developerRole: true },
  openaiReasoning: {
    ...BASE,
    vendor: "openai",
    sampling: false,
    stop: false,
    penalties: false,
    reasoningEffort: true,
    strict: true,
    developerRole: true,
  },
  deepseek: { ...BASE, vendor: "deepseek", sampling: false, stop: false, penalties: false, parallel: "omit", jsonSchema: false },
  qwen: { ...BASE, vendor: "qwen", toolChoice: NO_REQUIRED, jsonSchema: false },
  glm: {
    ...BASE,
    vendor: "glm",
    sampling: false,
    stop: false,
    penalties: false,
    toolChoice: AUTO_ONLY,
    parallel: "omit",
    jsonSchema: false,
  },
  mistral: { ...BASE, vendor: "mistral", toolChoice: NO_REQUIRED },
  kimi: { ...BASE, vendor: "kimi", jsonObject: false, jsonSchema: false },
  muse: { ...BASE, vendor: "muse", toolChoice: AUTO_ONLY, parallel: "omit" },
  // 文档没有提到的厂商：什么都不预设，被拒了由自动重试兜底。
  other: { ...BASE, vendor: "other" },
}

// 个别模型的例外，写在模型组之上。
const NO_TOOLS = { tools: false, toolChoice: [], parallel: "omit", strict: false }
const EFFORT_NONE = { effortNoneForTools: true }
const MISTRAL_REQUIRED = { toolChoice: ALL }

export const OVERRIDES = {
  "gpt-3.5-turbo": { developerRole: false, jsonSchema: false },
  "gpt-4-turbo": { developerRole: false, jsonSchema: false },
  "gpt-4o": { outputCap: 16384 },
  "gpt-4o-mini": { outputCap: 16384 },
  // o3 / o3-mini 即使带 strict 工具也必须省略 parallel_tool_calls
  o3: { parallel: "omit" },
  "o3-mini": { parallel: "omit" },
  // 这些模型的工具请求必须显式写 reasoning_effort: "none"
  "gpt-5.6-luna": EFFORT_NONE,
  "gpt-5.6-terra": EFFORT_NONE,
  "gpt-5.6-sol": EFFORT_NONE,
  "gpt-6-sol": EFFORT_NONE,
  "gpt-6-luna": EFFORT_NONE,
  "gpt-6.1-terra": EFFORT_NONE,
  // 不支持工具的模型
  "gpt-6-astra": NO_TOOLS,
  "gpt-6.1-sol": NO_TOOLS,
  "gpt-6.2-astra": NO_TOOLS,
  "gpt-6.2-sol": NO_TOOLS,
  "qwen-vl-plus": NO_TOOLS,
  "qwen-vl-max": NO_TOOLS,
  // Mistral 里只有这几个支持 tool_choice: "required"；Mistral Large 4 另外不接受 stop
  "mistral-large-4": { ...MISTRAL_REQUIRED, stop: false },
  "ministral-14b-latest": MISTRAL_REQUIRED,
  "mistral-large-2512": MISTRAL_REQUIRED,
  "mistral-large-latest": MISTRAL_REQUIRED,
  "open-mistral-nemo": MISTRAL_REQUIRED,
  "moonshotai/kimi-k3.1-pro": { toolChoice: NO_NAMED, parallel: "omit" },
  "meta/muse-wonder": { stop: false, penalties: false },
  "meta/muse-ember": { stop: false, penalties: false },
}

export function groupOf(id) {
  const s = String(id ?? "").toLowerCase()
  if (/^gpt-5/.test(s) || /^gpt-6/.test(s) || /^o[1-9](-|$)/.test(s)) return "openaiReasoning"
  if (/^gpt-/.test(s) || /^chatgpt/.test(s)) return "openai"
  if (s.includes("deepseek")) return "deepseek"
  if (s.includes("qwen")) return "qwen"
  if (s.includes("glm")) return "glm"
  if (/mistral|magistral|ministral/.test(s)) return "mistral"
  if (s.includes("kimi") || s.startsWith("moonshot")) return "kimi"
  if (s.includes("muse")) return "muse"
  return "other"
}

export function rulesFor(id) {
  const key = String(id ?? "").trim()
  return { ...GROUPS[groupOf(key)], ...(OVERRIDES[key] ?? {}), id: key }
}
