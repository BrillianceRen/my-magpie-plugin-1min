import assert from "node:assert/strict"
import { test } from "node:test"
import { MAX_CHARS, MAX_MESSAGES, RETRY_TARGET, fixRefusal, prepareRequest } from "../lib/request.mjs"

const tool = (strict) => ({
  type: "function",
  function: {
    name: "temperature",
    description: "Look up the temperature in a city.",
    ...(strict ? { strict: true } : {}),
    parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"], additionalProperties: false },
  },
})

const ask = (model, extra = {}) => ({ model, messages: [{ role: "user", content: "2+2?" }], ...extra })

function run(body, opts) {
  const r = prepareRequest(JSON.stringify(body), opts)
  return { ...r, json: r.ok ? JSON.parse(r.body) : null }
}

const err = (message, param = null) => JSON.stringify({ error: { message, type: "invalid_request_error", param, code: "invalid_request_error" } })

test("没有要改的，正文原样返回", () => {
  const text = JSON.stringify(ask("gpt-4.1-mini", { max_completion_tokens: 256, temperature: 0.5, stream: true, stream_options: { include_usage: true } }))
  const r = prepareRequest(text)
  assert.equal(r.ok, true)
  assert.equal(r.body, text)
  assert.deepEqual(r.notes, [])
})

test("1min 不认识的字段一律去掉", () => {
  const { json, notes } = run(ask("gpt-4.1-mini", { seed: 1, user: "someone", metadata: {}, logprobs: true }))
  assert.deepEqual(Object.keys(json), ["model", "messages"])
  assert.equal(notes.length, 4)
})

test("OpenAI reasoning 模型去掉全部采样参数", () => {
  const { json } = run(ask("gpt-5.5", { temperature: 0.5, top_p: 0.9, stop: ["x"], frequency_penalty: 1, presence_penalty: 1 }))
  assert.deepEqual(Object.keys(json), ["model", "messages"])
})

test("只去掉被拒绝的那几个采样参数", () => {
  for (const model of ["meta/muse-wonder", "meta/muse-ember"]) {
    const { json } = run(ask(model, { temperature: 0.5, top_p: 0.9, stop: ["x"], frequency_penalty: 1, presence_penalty: 1 }))
    assert.equal(json.temperature, 0.5, model)
    assert.equal(json.top_p, 0.9, model)
    assert.equal("stop" in json, false, model)
    assert.equal("frequency_penalty" in json, false, model)
    assert.equal("presence_penalty" in json, false, model)
  }
  // Mistral Large 4 只不接受 stop。
  const { json } = run(ask("mistral-large-4", { temperature: 0.5, top_p: 0.9, stop: ["x"], frequency_penalty: 1, presence_penalty: 1 }))
  assert.equal(json.temperature, 0.5)
  assert.equal(json.top_p, 0.9)
  assert.equal("stop" in json, false)
  assert.equal(json.frequency_penalty, 1)
  assert.equal(json.presence_penalty, 1)
  const other = run(ask("mistral-large-latest", { stop: ["x"], frequency_penalty: 1 })).json
  assert.deepEqual(other.stop, ["x"])
  assert.equal(other.frequency_penalty, 1)
})

test("developer 消息：模型不接受就改成 system", () => {
  const dev = { role: "developer", content: "be brief" }
  assert.equal(run(ask("gpt-4.1", { messages: [dev] })).json.messages[0].role, "developer")
  assert.equal(run(ask("gpt-5.5", { messages: [dev] })).json.messages[0].role, "developer")
  for (const model of ["gpt-3.5-turbo", "gpt-4-turbo", "qwen-plus", "deepseek-flash", "glm-5", "mistral-large-latest", "moonshotai/kimi-k2.6", "meta/muse-spark-1.3"]) {
    const { json } = run(ask(model, { messages: [dev] }))
    assert.equal(json.messages[0].role, "system", model)
    assert.equal(json.messages[0].content, "be brief", model)
  }
})

test("reasoning_effort：只有 OpenAI reasoning 模型能带", () => {
  assert.equal("reasoning_effort" in run(ask("deepseek-flash", { reasoning_effort: "low" })).json, false)
  assert.equal("reasoning_effort" in run(ask("qwen-plus", { reasoning_effort: "low" })).json, false)
  assert.equal("reasoning_effort" in run(ask("gpt-4.1", { reasoning_effort: "low" })).json, false)
  assert.equal(run(ask("gpt-5.5", { reasoning_effort: "high" })).json.reasoning_effort, "high")
  assert.equal(run(ask("gpt-5.5", { reasoning_effort: "none" })).json.reasoning_effort, "none")
  assert.equal(run(ask("gpt-5.5", { reasoning_effort: "max" })).json.reasoning_effort, "xhigh")
  assert.equal("reasoning_effort" in run(ask("gpt-5.5", { reasoning_effort: "ultra" })).json, false)
  assert.equal("reasoning_effort" in run(ask("gpt-5.5", { reasoning_effort: 2 })).json, false)
})

test("带工具的请求要写 reasoning_effort: none", () => {
  for (const extra of [{ tools: [tool(false)], reasoning_effort: "high" }, { tools: [tool(false)] }, { messages: [{ role: "user", content: "go" }, { role: "assistant", content: null, tool_calls: [{ id: "a", type: "function", function: { name: "read", arguments: "{}" } }] }, { role: "tool", tool_call_id: "a", content: "ok" }] }]) {
    assert.equal(run(ask("gpt-5.6-sol", extra)).json.reasoning_effort, "none")
  }
  assert.equal(run(ask("gpt-5.6-sol", { reasoning_effort: "high" })).json.reasoning_effort, "high")
  assert.equal(run(ask("gpt-5.5", { tools: [tool(false)], reasoning_effort: "high" })).json.reasoning_effort, "high")
})

test("输出长度：只留一个字段，限制在上限以内", () => {
  assert.equal("max_tokens" in run(ask("gpt-4.1", { max_tokens: 16, max_completion_tokens: 32 })).json, false)
  assert.equal(run(ask("gpt-4.1", { max_tokens: 16, max_completion_tokens: 32 })).json.max_completion_tokens, 32)
  assert.equal(run(ask("gpt-4.1", { max_completion_tokens: 40000 })).json.max_completion_tokens, 32768)
  assert.equal(run(ask("gpt-4o", { max_completion_tokens: 20000 })).json.max_completion_tokens, 16384)
  assert.equal(run(ask("gpt-4o", { max_tokens: 20000 })).json.max_tokens, 16384)
  assert.equal(run(ask("mistral-large-latest", { max_completion_tokens: 100000 }), { maxOutput: () => 4096 }).json.max_completion_tokens, 4096)
  assert.equal(run(ask("mistral-large-latest", { max_completion_tokens: 100000 })).json.max_completion_tokens, 32768)
  assert.equal(run(ask("gpt-4.1", { max_completion_tokens: 32768 })).json.max_completion_tokens, 32768)
  for (const v of [0, -5, 1.5, "16", null]) {
    assert.equal("max_completion_tokens" in run(ask("gpt-4.1", { max_completion_tokens: v })).json, false, String(v))
  }
})

test("n、store、stream_options", () => {
  assert.equal("n" in run(ask("gpt-4.1", { n: 2 })).json, false)
  assert.equal(run(ask("gpt-4.1", { n: 1 })).json.n, 1)
  assert.equal("store" in run(ask("gpt-4.1", { store: true })).json, false)
  assert.equal(run(ask("gpt-4.1", { store: false })).json.store, false)
  assert.equal("stream_options" in run(ask("gpt-4.1", { stream_options: { include_usage: true } })).json, false)
  assert.deepEqual(run(ask("gpt-4.1", { stream: true, stream_options: { include_usage: true } })).json.stream_options, { include_usage: true })
})

test("工具定义：strict 只留给支持的模型", () => {
  assert.equal(run(ask("gpt-4.1", { tools: [tool(true)] })).json.tools[0].function.strict, true)
  assert.equal(run(ask("o3", { tools: [tool(true)] })).json.tools[0].function.strict, true)
  for (const model of ["qwen-plus", "deepseek-flash", "glm-5", "mistral-large-latest", "moonshotai/kimi-k2.6", "meta/muse-spark-1.3"]) {
    assert.equal("strict" in run(ask(model, { tools: [tool(true)] })).json.tools[0].function, false, model)
  }
  // 没带 strict 的工具定义不动。
  const text = JSON.stringify(ask("qwen-plus", { tools: [tool(false)] }))
  assert.equal(prepareRequest(text).body, text)
})

test("strict 工具要求 parallel_tool_calls: false；o3 必须省略", () => {
  assert.equal(run(ask("gpt-4.1", { tools: [tool(true)], parallel_tool_calls: true })).json.parallel_tool_calls, false)
  assert.equal(run(ask("gpt-4.1", { tools: [tool(true)] })).json.parallel_tool_calls, false)
  assert.equal(run(ask("gpt-4.1", { tools: [tool(false)], parallel_tool_calls: true })).json.parallel_tool_calls, true)
  assert.equal("parallel_tool_calls" in run(ask("o3", { tools: [tool(true)], parallel_tool_calls: true })).json, false)
  for (const model of ["deepseek-flash", "glm-5", "moonshotai/kimi-k3.1-pro", "meta/muse-spark-1.3", "gpt-6-astra"]) {
    assert.equal("parallel_tool_calls" in run(ask(model, { tools: [tool(false)], parallel_tool_calls: true })).json, false, model)
  }
})

test("tool_choice：模型不支持的取值改成 auto", () => {
  const named = { type: "function", function: { name: "temperature" } }
  assert.equal(run(ask("qwen-plus", { tools: [tool(false)], tool_choice: "required" })).json.tool_choice, "auto")
  assert.deepEqual(run(ask("qwen-plus", { tools: [tool(false)], tool_choice: named })).json.tool_choice, named)
  assert.equal(run(ask("glm-5", { tools: [tool(false)], tool_choice: "none" })).json.tool_choice, "auto")
  assert.equal(run(ask("meta/muse-spark-1.3", { tools: [tool(false)], tool_choice: "required" })).json.tool_choice, "auto")
  assert.equal(run(ask("moonshotai/kimi-k3.1-pro", { tools: [tool(false)], tool_choice: named })).json.tool_choice, "auto")
  assert.equal(run(ask("moonshotai/kimi-k3.1-pro", { tools: [tool(false)], tool_choice: "required" })).json.tool_choice, "required")
  assert.equal(run(ask("mistral-small-latest", { tools: [tool(false)], tool_choice: "required" })).json.tool_choice, "auto")
  assert.equal(run(ask("mistral-large-4", { tools: [tool(false)], tool_choice: "required" })).json.tool_choice, "required")
  assert.equal(run(ask("gpt-4.1", { tools: [tool(false)], tool_choice: "required" })).json.tool_choice, "required")
  assert.deepEqual(run(ask("gpt-4.1", { tools: [tool(false)], tool_choice: named })).json.tool_choice, named)
})

test("response_format：不支持的降级或去掉", () => {
  const schema = { type: "json_schema", json_schema: { name: "r", strict: true, schema: { type: "object" } } }
  assert.deepEqual(run(ask("gpt-4.1", { response_format: schema })).json.response_format, schema)
  assert.deepEqual(run(ask("deepseek-flash", { response_format: schema })).json.response_format, { type: "json_object" })
  assert.deepEqual(run(ask("qwen-plus", { response_format: schema })).json.response_format, { type: "json_object" })
  assert.equal("response_format" in run(ask("moonshotai/kimi-k2.6", { response_format: schema })).json, false)
  assert.equal("response_format" in run(ask("moonshotai/kimi-k2.6", { response_format: { type: "json_object" } })).json, false)
  assert.equal("response_format" in run(ask("gpt-4.1", { response_format: { type: "xml" } })).json, false)
})

test("Mistral 的助手消息去掉 refusal", () => {
  const messages = [{ role: "assistant", content: "no", refusal: "I can't" }, { role: "assistant", content: "yes", refusal: null }]
  const { json } = run(ask("mistral-large-latest", { messages }))
  assert.equal("refusal" in json.messages[0], false)
  assert.equal(json.messages[0].content, "no")
  assert.equal(json.messages[1].refusal, null)
  assert.equal(run(ask("gpt-4.1", { messages })).json.messages[0].refusal, "I can't")
})

test("文本片段只留 type 和 text", () => {
  const { json } = run(ask("gpt-4.1", { messages: [{ role: "user", content: [{ type: "text", text: "hi", cache_control: { type: "ephemeral" } }] }] }))
  assert.deepEqual(json.messages[0].content, [{ type: "text", text: "hi" }])
  const text = JSON.stringify(ask("gpt-4.1", { messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }] }))
  assert.equal(prepareRequest(text).body, text)
})

test("带图片或文件的消息不发送，返回 400", () => {
  const r = run(ask("gpt-4.1", { messages: [{ role: "user", content: "look" }, { role: "user", content: [{ type: "text", text: "what is this?" }, { type: "image_url", image_url: { url: "data:image/png;base64,x" } }] }] }))
  assert.equal(r.ok, false)
  assert.equal(r.status, 400)
  assert.equal(r.error.error.param, "messages.1.content")
  assert.equal(r.error.error.type, "invalid_request_error")
  assert.match(r.error.error.message, /只接受文本输入/)
})

test("超过 200 条消息时丢掉最早的", () => {
  const messages = [{ role: "system", content: "be brief" }]
  for (let i = 0; i < 249; i++) messages.push({ role: i % 2 === 0 ? "user" : "assistant", content: `turn ${i}` })
  const { json } = run(ask("gpt-4.1", { messages }))
  assert.equal(json.messages.length, MAX_MESSAGES)
  assert.equal(json.messages[0].role, "system")
  assert.deepEqual(json.messages.slice(-2), messages.slice(-2))
  assert.equal(json.messages[1].role, "user")
})

test("超过 100,000 字符时丢掉最早的，保留开头的 system 和最后的用户消息", () => {
  const big = "x".repeat(50000)
  const { json, notes } = run(ask("gpt-4.1", { messages: [{ role: "system", content: "be brief" }, { role: "user", content: big }, { role: "assistant", content: big }, { role: "user", content: "last" }] }))
  assert.deepEqual(json.messages.map((m) => m.role), ["system", "assistant", "user"])
  assert.equal(json.messages[2].content, "last")
  assert.equal(notes.length, 1)
})

test("工具定义也算在 100,000 字符里", () => {
  const huge = tool(false)
  huge.function.description = "d".repeat(60000)
  const { json } = run(ask("gpt-4.1", { tools: [huge], messages: [{ role: "user", content: "a".repeat(30000) }, { role: "user", content: "b".repeat(20000) }] }))
  assert.deepEqual(json.messages.map((m) => m.content[0]), ["b"])
})

test("工具调用和它的工具结果要么都留要么都丢", () => {
  const call = (id) => ({ id, type: "function", function: { name: "read", arguments: "{}" } })
  const messages = [
    { role: "system", content: "be brief" },
    { role: "user", content: "first" },
    { role: "assistant", content: null, tool_calls: [call("a")] },
    { role: "tool", tool_call_id: "a", content: "x".repeat(50000) },
    { role: "user", content: "second" },
    { role: "assistant", content: null, tool_calls: [call("c")] },
    { role: "tool", tool_call_id: "c", content: "y".repeat(50000) },
    { role: "user", content: "third" },
  ]
  const { json } = run(ask("gpt-4.1", { messages }))
  assert.deepEqual(json.messages.map((m) => m.role), ["system", "user", "assistant", "tool", "user"])
  assert.equal(json.messages[2].tool_calls[0].id, "c")
  assert.equal(json.messages[3].tool_call_id, "c")
})

test("开头落单的工具结果被丢掉", () => {
  const { json } = run(ask("gpt-4.1", { messages: [{ role: "system", content: "be brief" }, { role: "tool", tool_call_id: "z", content: "x".repeat(100000) }, { role: "user", content: "hi" }] }))
  assert.deepEqual(json.messages.map((m) => m.role), ["system", "user"])
})

test("只剩最后一条用户消息就不再裁", () => {
  const text = JSON.stringify(ask("gpt-4.1", { messages: [{ role: "system", content: "be brief" }, { role: "user", content: "x".repeat(150000) }] }))
  assert.equal(prepareRequest(text).body, text)
})

test("没超过限制的不裁；关掉裁剪也不裁", () => {
  const atLimit = ask("gpt-4.1", { messages: Array.from({ length: MAX_MESSAGES }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: "x".repeat(400) })) })
  const text = JSON.stringify(atLimit)
  assert.equal(prepareRequest(text).body, text)
  const over = JSON.stringify(ask("gpt-4.1", { messages: [{ role: "user", content: "x".repeat(60000) }, { role: "user", content: "y".repeat(60000) }] }))
  assert.equal(prepareRequest(over, { trim: false }).body, over)
  assert.ok(JSON.parse(over).messages.length === 2)
})

test("正文不是 JSON 对象时原样返回", () => {
  for (const text of ["not json", "[1,2]", '"x"', "null"]) assert.equal(prepareRequest(text).body, text)
  const text = JSON.stringify(ask("gpt-5.5", { temperature: 1 }))
  assert.equal(prepareRequest(text, { safe: false }).body, text)
})

test("被拒后按 1min 指明的参数去掉再试", () => {
  const body = JSON.stringify(ask("gpt-4.1", { temperature: 0.5, max_completion_tokens: 100 }))
  assert.equal(JSON.parse(fixRefusal(body, err("Omit temperature for this model.", "temperature"))).temperature, undefined)
  assert.equal(fixRefusal(body, err("Invalid input: expected 1", "n")), null)
  assert.equal(fixRefusal(body, err('Unrecognized key: "seed"')), null)
  assert.equal(fixRefusal(body, err("Invalid input", "messages.0.content")), null)
  assert.equal(fixRefusal(body, err("Whatever", "seed")), null)
  assert.equal(fixRefusal(body, "not json"), null)
  assert.equal(fixRefusal("not json", err("Omit temperature for this model.", "temperature")), null)
})

test("被拒后的三种特殊改法", () => {
  const body = JSON.stringify(ask("gpt-4.1", { tools: [tool(true), tool(false)], parallel_tool_calls: true, reasoning_effort: "high" }))
  const noStrict = JSON.parse(fixRefusal(body, err("Strict tools are not supported for this model.", "tools")))
  assert.equal(noStrict.tools.length, 2)
  assert.equal("strict" in noStrict.tools[0].function, false)
  assert.equal(fixRefusal(body, err("Strict tools are not supported for this model.", "tools")) !== null, true)
  assert.equal(fixRefusal(body, err("Tool calling is not supported for this model.", "tools")), null)
  assert.equal(fixRefusal(body, err("Strict tools are not supported for this model.", "tool_choice")), null)
  assert.equal(JSON.parse(fixRefusal(body, err("Strict tools require parallel_tool_calls: false.", "parallel_tool_calls"))).parallel_tool_calls, false)
  assert.equal(JSON.parse(fixRefusal(body, err("Tool calling on this model requires reasoning_effort: none.", "reasoning_effort"))).reasoning_effort, "none")
  assert.equal(JSON.parse(fixRefusal(body, err("reasoning_effort is supported only for OpenAI reasoning models.", "reasoning_effort"))).reasoning_effort, undefined)
})

test("被拒后按字符或消息数上限再裁一次", () => {
  const body = JSON.stringify(ask("gpt-4.1", { messages: [{ role: "system", content: "be brief" }, { role: "user", content: "x".repeat(50000) }, { role: "user", content: "y".repeat(40000) }, { role: "user", content: "last" }] }))
  const refused = err("Messages, tools and response format exceed the 100,000 character limit.", "messages")
  // 这里数出来还不到 100,000，但 1min 说超了：按它的说法再裁一次。
  const next = JSON.parse(fixRefusal(body, refused))
  assert.deepEqual(next.messages.map((m) => m.role), ["system", "user", "user"])
  assert.equal(next.messages[2].content, "last")
  assert.ok(JSON.stringify(next).length < RETRY_TARGET)
  assert.equal(fixRefusal(body, refused, { trim: false }), null)
  const many = JSON.stringify(ask("gpt-4.1", { messages: Array.from({ length: 230 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: "x" })) }))
  assert.ok(JSON.parse(fixRefusal(many, err("Too big: expected array to have <=200 items", "messages"))).messages.length <= MAX_MESSAGES)
  assert.equal(fixRefusal(JSON.stringify(ask("gpt-4.1")), refused), null)
  assert.ok(MAX_CHARS > RETRY_TARGET)
})
