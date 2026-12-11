// 把发给 1min 兼容接口的聊天请求改成 1min 接受的样子。
//
// 1min 对不支持的字段直接回答 400，而不是忽略：
//   "Unrecognized key: \"seed\""、 "Omit temperature for this model."、
//   "This model does not support developer messages; use system messages instead."
// 所以这里在发出去之前按模型把它们去掉；发出去之后被拒的补救在 fixRefusal 里。
import { SAMPLING_PARAMS, rulesFor } from "./rules.mjs"

// 1min 的硬限制：最多 200 条消息，消息、工具定义和 response_format 合计最多 100,000 字符。
export const MAX_MESSAGES = 200
export const MAX_CHARS = 100000
// 主动裁剪：超过 MAX_CHARS 时，裁到这个数以内。
export const TRIM_TARGET = 95000
// 被 1min 以"超过 100,000 字符"拒绝后，裁到这个数以内再试一次。
export const RETRY_TARGET = 80000

// 1min 认识的请求字段，其余的一律去掉。
const KEEP = new Set([
  "model",
  "messages",
  "stream",
  "stream_options",
  "max_completion_tokens",
  "max_tokens",
  "temperature",
  "top_p",
  "stop",
  "frequency_penalty",
  "presence_penalty",
  "reasoning_effort",
  "n",
  "store",
  "tools",
  "tool_choice",
  "parallel_tool_calls",
  "response_format",
])

const EFFORTS = new Set(["none", "minimal", "low", "medium", "high", "xhigh"])

// 被 400 指明时可以去掉再试的字段。tools 不在其中：工具请求失败了就是失败了。
const RETRIABLE = new Set([
  "temperature",
  "top_p",
  "stop",
  "frequency_penalty",
  "presence_penalty",
  "reasoning_effort",
  "parallel_tool_calls",
  "max_tokens",
  "max_completion_tokens",
  "n",
  "store",
  "stream_options",
  "response_format",
  "tool_choice",
])

const num = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0)

function parse(text) {
  try {
    const v = JSON.parse(text)
    return v && typeof v === "object" && !Array.isArray(v) ? v : null
  } catch {
    return null
  }
}

// chars 数一个值写成 JSON 后有多少个字符（代理对算一个）。
function chars(v) {
  const s = JSON.stringify(v)
  if (s === undefined) return 0
  let n = 0
  for (let i = 0; i < s.length; i++) {
    n++
    const c = s.charCodeAt(i)
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) i++
  }
  return n
}

// fit 在 req 超过 1min 的限制时，从最早的对话开始丢，直到不超过 target。
// force 为真时只要还超过 target 就裁：1min 已经以"超过限制"拒绝了，说明它数出来的
// 比这里多，按它的说法再裁一次。
// 开头的 system / developer 消息和最后一条用户消息之后的内容不丢；工具调用和它的
// 工具结果要么都留要么都丢。返回 null 表示不用改。
function fit(req, target, force = false) {
  const messages = Array.isArray(req.messages) ? req.messages : null
  if (!messages) return null
  const sizes = messages.map(chars)
  let total = chars(req.tools) + chars(req.response_format)
  for (const n of sizes) total += n
  const before = { chars: total, messages: messages.length }
  if (messages.length <= MAX_MESSAGES && total <= MAX_CHARS && !(force && total > target)) return null

  const kept = (m) => m && (m.role === "system" || m.role === "developer")
  let lastUser = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === "user") {
      lastUser = i
      break
    }
  }

  let changed = false
  while (messages.length > MAX_MESSAGES || total > target) {
    let i = 0
    while (i < messages.length && kept(messages[i])) i++
    if (i >= messages.length || i >= lastUser) break
    let removed = 0
    messages.splice(i, 1)
    total -= sizes.splice(i, 1)[0]
    removed++
    // 工具结果不能单独留下：它的工具调用已经被丢掉了。
    while (i < messages.length && messages[i]?.role === "tool") {
      messages.splice(i, 1)
      total -= sizes.splice(i, 1)[0]
      removed++
    }
    lastUser -= removed
    changed = true
  }
  return changed ? { before, after: { chars: total, messages: messages.length } } : null
}

function withoutStrict(tool) {
  const fn = tool?.function
  if (!fn || typeof fn !== "object" || !("strict" in fn)) return tool
  const { strict: _strict, ...rest } = fn
  return { ...tool, function: rest }
}

function nonText(content) {
  return Array.isArray(content) && content.some((p) => !p || typeof p !== "object" || p.type !== "text")
}

// prepareRequest 返回 { ok: true, body, notes }，body 是要发出去的 JSON 字符串；
// 没有改动时 body 就是传进来的 text。
// 请求里有图片或文件时返回 { ok: false, status, error }：1min 的兼容接口只接受文本，
// 与其让模型在看不见图的情况下回答，不如把话说清楚，让 magpie 换一个模型。
export function prepareRequest(text, { safe = true, trim = true, maxOutput } = {}) {
  const notes = []
  const req = parse(text)
  if (!req || !safe) return { ok: true, body: text, notes }

  const id = typeof req.model === "string" ? req.model : ""
  const rules = rulesFor(id)
  const out = { ...req }
  const note = (what) => notes.push(what)
  const drop = (k, why) => {
    if (k in out) {
      delete out[k]
      note(`去掉 ${k}（${why}）`)
    }
  }

  for (const k of Object.keys(out)) if (!KEEP.has(k)) drop(k, "1min 不认识这个字段")

  if (!rules.sampling) {
    for (const k of SAMPLING_PARAMS) drop(k, `${rules.vendor} 模型不接受`)
  } else {
    if (!rules.stop) drop("stop", `${rules.vendor} 模型不接受`)
    if (!rules.penalties) {
      drop("frequency_penalty", `${rules.vendor} 模型不接受`)
      drop("presence_penalty", `${rules.vendor} 模型不接受`)
    }
  }

  const messages = Array.isArray(out.messages) ? out.messages : []
  const tools = Array.isArray(out.tools) ? out.tools : []
  const toolTurn =
    tools.length > 0 || messages.some((m) => m?.role === "tool" || (Array.isArray(m?.tool_calls) && m.tool_calls.length > 0))

  if (!rules.reasoningEffort) {
    drop("reasoning_effort", "只有 OpenAI reasoning 模型接受")
  } else if (toolTurn && rules.effortNoneForTools) {
    if (out.reasoning_effort !== "none") {
      out.reasoning_effort = "none"
      note("带工具的请求要写 reasoning_effort: none")
    }
  } else if ("reasoning_effort" in out) {
    const v = out.reasoning_effort
    if (v === "max") {
      out.reasoning_effort = "xhigh"
      note("reasoning_effort 从 max 改成 xhigh")
    } else if (typeof v !== "string" || !EFFORTS.has(v)) {
      drop("reasoning_effort", "取值不被 1min 接受")
    }
  }

  // 输出长度：两个字段只能留一个，必须是正整数，不能超过模型和接口的上限。
  const cap = Math.max(1, Math.min(num(maxOutput?.(id)) || rules.outputCap, rules.outputCap))
  if ("max_completion_tokens" in out && "max_tokens" in out) drop("max_tokens", "不能和 max_completion_tokens 同时出现")
  const limitKey = "max_completion_tokens" in out ? "max_completion_tokens" : "max_tokens" in out ? "max_tokens" : ""
  if (limitKey) {
    const v = out[limitKey]
    if (!Number.isInteger(v) || v <= 0) drop(limitKey, "必须是正整数")
    else if (v > cap) {
      out[limitKey] = cap
      note(`${limitKey} 降到 ${cap}`)
    }
  }

  if ("n" in out && out.n !== 1) drop("n", "只支持 1")
  if ("store" in out && out.store !== false) drop("store", "只支持 false")
  if (!out.stream) drop("stream_options", "只有流式请求能带")

  if (tools.length > 0) {
    if (!rules.strict && tools.some((t) => t !== withoutStrict(t))) {
      out.tools = tools.map(withoutStrict)
      note("去掉工具定义里的 strict")
    }
    if (rules.strict && rules.parallel === "yes" && out.parallel_tool_calls !== false && out.tools.some((t) => t?.function?.strict === true)) {
      out.parallel_tool_calls = false
      note("strict 工具要求 parallel_tool_calls: false")
    }
  }
  if (rules.parallel === "omit") drop("parallel_tool_calls", `${rules.vendor} 模型不接受`)
  if ("tool_choice" in out) {
    const tc = out.tool_choice
    const kind = tc === "auto" || tc === "none" || tc === "required" ? tc : tc && typeof tc === "object" && tc.type === "function" ? "named" : "其他"
    if (!rules.toolChoice.includes(kind)) {
      out.tool_choice = "auto"
      note(`tool_choice 改成 auto（${rules.vendor} 模型不支持 ${kind}）`)
    }
  }

  if ("response_format" in out) {
    const type = out.response_format && typeof out.response_format === "object" ? out.response_format.type : undefined
    if (type === "json_schema" && !rules.jsonSchema) {
      if (rules.jsonObject) {
        out.response_format = { type: "json_object" }
        note("response_format 从 json_schema 降到 json_object")
      } else {
        drop("response_format", `${rules.vendor} 模型不支持 JSON 输出`)
      }
    } else if (type === "json_object" && !rules.jsonObject) {
      drop("response_format", `${rules.vendor} 模型不支持 JSON 输出`)
    } else if (type !== "text" && type !== "json_object" && type !== "json_schema") {
      drop("response_format", "取值不被 1min 接受")
    }
  }

  if (Array.isArray(out.messages)) {
    const bad = out.messages.findIndex((m) => nonText(m?.content))
    if (bad >= 0) {
      return {
        ok: false,
        status: 400,
        error: {
          error: {
            message: `1min.AI 的兼容接口只接受文本输入，第 ${bad + 1} 条消息带了图片或文件。请换一个支持图片的模型。`,
            type: "invalid_request_error",
            param: `messages.${bad}.content`,
            code: "invalid_request_error",
          },
        },
      }
    }
    let touched = false
    const next = out.messages.map((m) => {
      if (!m || typeof m !== "object") return m
      let n = m
      if (n.role === "developer" && !rules.developerRole) n = { ...n, role: "system" }
      // Mistral 不接受带 refusal 的助手消息。
      if (rules.vendor === "mistral" && n.role === "assistant" && n.refusal) {
        n = { ...n }
        delete n.refusal
      }
      if (Array.isArray(n.content)) {
        // 文本片段只留 type 和 text，免得带上 1min 不认识的字段（比如 cache_control）。
        const parts = n.content.map((p) => ({ type: "text", text: typeof p.text === "string" ? p.text : String(p.text ?? "") }))
        if (parts.some((p, i) => p.text !== n.content[i].text || Object.keys(n.content[i]).length !== 2)) n = { ...n, content: parts }
      }
      if (n !== m) touched = true
      return n
    })
    if (touched) {
      out.messages = next
      note("调整了消息")
    }
  }

  if (trim) {
    const cut = fit(out, TRIM_TARGET)
    if (cut) note(`对话从 ${cut.before.messages} 条、${cut.before.chars} 字符裁到 ${cut.after.messages} 条、${cut.after.chars} 字符`)
  }

  return { ok: true, body: notes.length > 0 ? JSON.stringify(out) : text, notes }
}

// fixRefusal 在 1min 以 400 拒绝一个请求后，按它的理由改出可以再发一次的请求体。
// 返回新的 JSON 字符串；没有可改的、或者改了也没用时返回 null。
export function fixRefusal(body, refused, { trim = true } = {}) {
  const error = parse(refused)?.error
  const message = typeof error?.message === "string" ? error.message : ""
  const param = typeof error?.param === "string" && !error.param.includes(".") ? error.param : ""
  const req = parse(body)
  if (!req) return null

  if (trim && /100,?000 character|<=200 items/i.test(message)) {
    return fit(req, RETRY_TARGET, true) ? JSON.stringify(req) : null
  }
  if (!param || !(param in req)) return null

  if (param === "tools") {
    // "Strict tools are not supported for this model."；别的理由去掉 strict 也没用。
    if (!Array.isArray(req.tools) || !/strict/i.test(message)) return null
    const next = req.tools.map(withoutStrict)
    return next.some((t, i) => t !== req.tools[i]) ? JSON.stringify({ ...req, tools: next }) : null
  }
  if (param === "parallel_tool_calls" && /strict tools require parallel_tool_calls:\s*false/i.test(message)) {
    return JSON.stringify({ ...req, parallel_tool_calls: false })
  }
  if (param === "reasoning_effort" && /requires reasoning_effort:\s*none/i.test(message)) {
    return JSON.stringify({ ...req, reasoning_effort: "none" })
  }
  if (!RETRIABLE.has(param)) return null
  const next = { ...req }
  delete next[param]
  return JSON.stringify(next)
}
