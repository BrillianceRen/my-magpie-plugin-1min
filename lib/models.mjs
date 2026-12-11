// 模型的发现、排序和给 magpie 的形状。
import { API_OUTPUT_CAP, rulesFor } from "./rules.mjs"
import { SNAPSHOT, SNAPSHOT_DATE, SNAPSHOT_IDS } from "./snapshot.mjs"

export const PROVIDER = "1min"
export const NAME = "1min.AI"
export const BASE = "https://api.1min.ai/openai/v1"
export const CATALOG = "https://api.1min.ai/models?feature=UNIFY_CHAT_WITH_AI"
export const SITE = "https://1min.ai"
export const NPM = "@ai-sdk/openai-compatible"

// 目录里查不到上下文窗口时的保守取值。
export const DEFAULT_CONTEXT = 128000
export const NO_TOOLS_TAG = "无工具"

export { SNAPSHOT_DATE }

// 用户没有挑选模型时，agent 只看得到供应商列表的前 24 个，所以常用的排在前面。
const FEATURED = [
  "gpt-5.5",
  "gpt-5.6-sol",
  "gpt-5.6-terra",
  "gpt-5.6-luna",
  "gpt-5.4",
  "gpt-5.4-mini",
  "gpt-5.2",
  "gpt-5.1",
  "gpt-5",
  "gpt-4.1",
  "gpt-4.1-mini",
  "gpt-4o",
  "gpt-4o-mini",
  "deepseek-v4-pro",
  "deepseek-flash",
  "qwen3.8-max",
  "qwen3.7-plus",
  "qwen3.7-flash",
  "glm-5.3",
  "glm-5.3-flash",
  "moonshotai/kimi-k3.1-pro",
  "moonshotai/kimi-k2.7-code",
  "meta/muse-spark-1.3",
  "mistral-large-4",
]

const num = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0)

// parseList 读兼容接口 GET /models 的回答：{ object, data: [{ id, object, created, owned_by }] }。
export function parseList(json) {
  const data = json?.data
  if (!Array.isArray(data)) throw new Error("1min.AI 的 /models 没有返回 data 数组")
  const ids = []
  for (const m of data) {
    const id = typeof m === "string" ? m : m?.id
    if (typeof id === "string" && id && !ids.includes(id)) ids.push(id)
  }
  if (ids.length === 0) throw new Error("1min.AI 的 /models 返回了空列表")
  return ids
}

// infoFromCatalog 读公开目录里一个模型的窗口和计费信息。
export function infoFromCatalog(entry) {
  const credit = entry?.creditMetadata ?? {}
  const policy = entry?.billingPolicy ?? {}
  return {
    // 目录里的名称带着厂商后缀（"GPT-4.1 mini - OpenAI"），显示时去掉。
    name: typeof entry?.name === "string" ? entry.name.replace(/\s+-\s+.*$/, "").trim() : "",
    context: num(credit.CONTEXT),
    output: num(credit.MAX_OUTPUT_TOKEN),
    included: policy.isIncluded === true || policy.chargeMode === "INCLUDED_UNLIMITED",
  }
}

// parseCatalog 读公开目录 GET /models?feature=UNIFY_CHAT_WITH_AI 的回答：{ models: [...], total }。
export function parseCatalog(json) {
  const map = new Map()
  for (const m of Array.isArray(json?.models) ? json.models : []) {
    if (typeof m?.modelId === "string" && m.modelId) map.set(m.modelId, infoFromCatalog(m))
  }
  return map
}

export function infoFromSnapshot(id) {
  const s = SNAPSHOT[id]
  return s ? { ...s } : null
}

// infoOf 先看实时目录，再退到快照。
export function infoOf(id, catalog) {
  return catalog?.get(id) ?? infoFromSnapshot(id) ?? {}
}

// outputLimit 是一个模型一次最多能要多少输出 token：模型自己的上限和 1min 的接口上限里取小的。
export function outputLimit(id, info = {}) {
  return Math.max(1, Math.min(num(info.output) || API_OUTPUT_CAP, rulesFor(id).outputCap))
}

// toModel 把一个模型写成 magpie 要的形状。
// shape 为 "config" 时给 config 钩子（还没登录时的默认列表），为 "hook" 时给 provider.models 钩子。
export function toModel(id, info = {}, shape = "hook") {
  const rules = rulesFor(id)
  const limit = { context: num(info.context) || DEFAULT_CONTEXT, output: outputLimit(id, info) }
  const name = info.name || id
  const tag = rules.tools ? undefined : NO_TOOLS_TAG
  if (shape === "config") {
    return {
      name,
      limit,
      reasoning: rules.reasoningEffort,
      tool_call: rules.tools,
      temperature: rules.sampling,
      // 兼容接口只接受文本输入，名字里带 vl 的模型也一样。
      modalities: { input: ["text"], output: ["text"] },
      ...(tag ? { tag } : {}),
    }
  }
  return {
    id,
    name,
    api: { id, npm: NPM, url: BASE },
    limit,
    capabilities: {
      reasoning: rules.reasoningEffort,
      // 不支持工具的模型要明确写出来：宿主对没写的工具能力没有默认值，实测给这些模型发工具会被 1min 拒绝。
      toolcall: rules.tools,
      attachment: false,
      input: { text: true, image: false },
      output: { text: true },
    },
    // false 表示不接受 temperature 和 top_p，magpie 就不会发。
    temperature: rules.sampling,
    ...(info.included ? { free: true } : {}),
    ...(tag ? { tag } : {}),
  }
}

// orderModels 把常用的排前面，不支持工具的排最后，其余按名字。
export function orderModels(ids) {
  const rank = new Map(FEATURED.map((id, i) => [id, i]))
  return [...ids].sort((a, b) => {
    const tools = Number(!rulesFor(a).tools) - Number(!rulesFor(b).tools)
    if (tools !== 0) return tools
    const byRank = (rank.get(a) ?? FEATURED.length) - (rank.get(b) ?? FEATURED.length)
    if (byRank !== 0) return byRank
    return a.localeCompare(b)
  })
}

// buildModels 把兼容接口列出的 id 变成 provider.models 钩子的返回值。
export function buildModels(ids, catalog, { hideNoTools = false } = {}) {
  const out = {}
  for (const id of orderModels(ids)) {
    if (hideNoTools && !rulesFor(id).tools) continue
    out[id] = toModel(id, infoOf(id, catalog), "hook")
  }
  return out
}

// staticModels 是 config 钩子里的默认列表，不联网。
export function staticModels() {
  const out = {}
  for (const id of orderModels(SNAPSHOT_IDS)) out[id] = toModel(id, infoFromSnapshot(id) ?? {}, "config")
  return out
}
