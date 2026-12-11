// 1min.AI 模型目录的后备快照，取于 2026-12-10。
//
// 运行时以两个实时来源为准：账号能用的模型来自兼容接口的 GET /openai/v1/models，
// 上下文窗口和最大输出来自公开目录 GET https://api.1min.ai/models?feature=UNIFY_CHAT_WITH_AI。
// 这里只在还没登录、或者两个来源都连不上时使用。
//
// 每一项：名称、上下文窗口、最大输出 token、是否包含在套餐内（不另扣积分）。

const S = (name, context, output, included = false) => ({ name, context, output, included })

export const SNAPSHOT_DATE = "2026-12-10"

export const SNAPSHOT = {
  // OpenAI
  "gpt-4.1": S("GPT-4.1", 1047576, 32768),
  "gpt-4.1-mini": S("GPT-4.1 mini", 1047576, 32768),
  "gpt-4o": S("GPT-4o", 128000, 16384),
  "gpt-4o-mini": S("GPT-4o Mini", 128000, 16384),
  "gpt-5": S("GPT-5", 400000, 16384),
  "gpt-5.1": S("GPT-5.1", 400000, 128000),
  "gpt-5.2": S("GPT-5.2", 400000, 128000),
  "gpt-5.4": S("GPT-5.4", 1050000, 128000),
  "gpt-5.4-mini": S("GPT-5.4 Mini", 400000, 128000),
  "gpt-5.4-nano": S("GPT-5.4 Nano", 400000, 128000),
  "gpt-5.5": S("GPT-5.5", 1050000, 128000),
  "gpt-5.6-luna": S("GPT-5.6 Luna", 1050000, 128000),
  "gpt-5.6-terra": S("GPT-5.6 Terra", 1050000, 128000),
  "gpt-5.6-sol": S("GPT-5.6 Sol", 1050000, 128000),
  "gpt-6-astra": S("GPT-6 Astra", 1050000, 128000),
  "gpt-6-sol": S("GPT-6 Sol", 1050000, 128000),
  "gpt-6-luna": S("GPT-6 Luna", 1050000, 128000),
  "gpt-6.1-sol": S("GPT-6.1 Sol", 1050000, 128000),
  "gpt-6.1-terra": S("GPT-6.1 Terra", 1050000, 128000),
  "gpt-6.2-astra": S("GPT-6.2 Astra", 1050000, 128000),
  "gpt-6.2-sol": S("GPT-6.2 Sol", 1050000, 128000),
  // DeepSeek
  "deepseek-flash": S("DeepSeek V4.1 Flash", 1000000, 384000),
  "deepseek-v4-pro": S("DeepSeek V4 Pro", 1000000, 128000),
  // Alibaba / Qwen
  "qwen-flash": S("Qwen Flash", 1000000, 32768),
  "qwen-plus": S("Qwen Plus", 128000, 8192),
  "qwen-max": S("Qwen Max", 32768, 8192),
  "qwen3.6-flash": S("Qwen 3.6 Flash", 1000000, 65536),
  "qwen3.6-plus": S("Qwen 3.6 Plus", 1000000, 65536),
  "qwen3.7-flash": S("Qwen 3.7 Flash", 1000000, 65536, true),
  "qwen3.7-max": S("Qwen 3.7 Max", 1000000, 65536),
  "qwen3.7-plus": S("Qwen 3.7 Plus", 1000000, 65536),
  "qwen3.8-flash": S("Qwen3.8 Flash", 1000000, 131072),
  "qwen3.8-max": S("Qwen3.8 Max", 1000000, 131072),
  "qwen4-max": S("Qwen4 Max", 1000000, 131072),
  // Z.AI / GLM
  "glm-5": S("GLM-5", 200000, 128000),
  "glm-5.1": S("GLM-5.1", 200000, 128000),
  "glm-5.2": S("GLM-5.2", 1000000, 128000),
  "glm-5.3": S("GLM-5.3", 1000000, 128000),
  "glm-5.3-flash": S("GLM-5.3 Flash", 1000000, 128000),
  // Mistral
  "magistral-medium-latest": S("Magistral Medium 1.2", 128000, 40000),
  "magistral-small-latest": S("Magistral Small 1.2", 128000, 40000),
  "ministral-14b-latest": S("Ministral 14B", 256000, 4096),
  "mistral-large-2512": S("Mistral Large 3", 256000, 65536),
  "mistral-large-4": S("Mistral Large 4", 1000000, 256000),
  "mistral-large-latest": S("Mistral Large 2", 128000, 4096),
  "mistral-medium-3-5": S("Mistral Medium 3.5", 256000, 65536),
  "mistral-medium-latest": S("Mistral Medium 3.1", 128000, 128000),
  "mistral-small-2603": S("Mistral Small 4", 256000, 65536),
  "mistral-small-latest": S("Mistral Small", 32000, 4096),
  "open-mistral-nemo": S("Mistral Open Nemo", 128000, 4096),
  // OpenRouter — Kimi
  "moonshotai/kimi-k2.6": S("Kimi K2.6", 262144, 32768),
  "moonshotai/kimi-k2.7-code": S("Kimi K2.7 Code", 262144, 32768),
  "moonshotai/kimi-k3.1-pro": S("Kimi K3.1 Pro", 1048576, 943718),
  // OpenRouter — Muse
  "meta/muse-spark-1.1": S("Muse Spark 1.1", 1048576, 131072),
  "meta/muse-spark-1.2": S("Muse Spark 1.2", 1048576, 131072),
  "meta/muse-spark-1.3": S("Muse Spark 1.3", 1048576, 131072),
  "meta/muse-wonder": S("Muse Wonder", 1048576, 131072),
  "meta/muse-ember": S("Muse Ember", 1048576, 943718),
}

export const SNAPSHOT_IDS = Object.keys(SNAPSHOT)
