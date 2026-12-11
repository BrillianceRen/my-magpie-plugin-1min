import assert from "node:assert/strict"
import { test } from "node:test"
import { API_OUTPUT_CAP, GROUPS, OVERRIDES, groupOf, rulesFor } from "../lib/rules.mjs"

test("OpenAI 聊天模型：采样参数、strict 工具、developer 角色都接受", () => {
  const r = rulesFor("gpt-4.1")
  assert.equal(r.vendor, "openai")
  assert.equal(r.sampling, true)
  assert.equal(r.reasoningEffort, false)
  assert.equal(r.strict, true)
  assert.equal(r.developerRole, true)
  assert.equal(r.parallel, "yes")
  assert.deepEqual(r.toolChoice, ["auto", "none", "required", "named"])
})

test("OpenAI reasoning 模型：不接受采样参数，接受 reasoning_effort", () => {
  const r = rulesFor("gpt-5.5")
  assert.equal(r.sampling, false)
  assert.equal(r.stop, false)
  assert.equal(r.penalties, false)
  assert.equal(r.reasoningEffort, true)
  assert.equal(r.effortNoneForTools, false)
})

test("o3 / o3-mini 必须省略 parallel_tool_calls", () => {
  for (const id of ["o3", "o3-mini"]) {
    assert.equal(rulesFor(id).parallel, "omit")
    assert.equal(rulesFor(id).reasoningEffort, true)
  }
})

test("带工具的请求要写 reasoning_effort: none 的模型", () => {
  for (const id of ["gpt-5.6-luna", "gpt-5.6-terra", "gpt-5.6-sol", "gpt-6-sol", "gpt-6-luna", "gpt-6.1-terra"]) {
    assert.equal(rulesFor(id).effortNoneForTools, true, id)
  }
  assert.equal(rulesFor("gpt-5.5").effortNoneForTools, false)
  assert.equal(rulesFor("gpt-6-astra").effortNoneForTools, false)
})

test("不支持工具的模型", () => {
  for (const id of ["gpt-6-astra", "gpt-6.1-sol", "gpt-6.2-astra", "gpt-6.2-sol", "qwen-vl-plus", "qwen-vl-max"]) {
    const r = rulesFor(id)
    assert.equal(r.tools, false, id)
    assert.deepEqual(r.toolChoice, [], id)
    assert.equal(r.parallel, "omit", id)
  }
  assert.equal(rulesFor("gpt-6-sol").tools, true)
  assert.equal(rulesFor("qwen3-vl-plus").tools, true)
})

test("GPT-3.5 / GPT-4 Turbo 不接受 developer 角色和 JSON Schema", () => {
  for (const id of ["gpt-3.5-turbo", "gpt-4-turbo"]) {
    assert.equal(rulesFor(id).developerRole, false, id)
    assert.equal(rulesFor(id).jsonSchema, false, id)
    assert.equal(rulesFor(id).sampling, true, id)
  }
})

test("GPT-4o 的输出上限是 16,384，其余是 32,768", () => {
  assert.equal(rulesFor("gpt-4o").outputCap, 16384)
  assert.equal(rulesFor("gpt-4o-mini").outputCap, 16384)
  assert.equal(rulesFor("gpt-4.1").outputCap, API_OUTPUT_CAP)
})

test("DeepSeek：不接受采样参数和 parallel_tool_calls，没有 strict 和 JSON Schema", () => {
  const r = rulesFor("deepseek-flash")
  assert.equal(r.vendor, "deepseek")
  assert.equal(r.sampling, false)
  assert.equal(r.reasoningEffort, false)
  assert.equal(r.parallel, "omit")
  assert.equal(r.strict, false)
  assert.equal(r.jsonObject, true)
  assert.equal(r.jsonSchema, false)
  assert.deepEqual(r.toolChoice, ["auto", "none", "required", "named"])
})

test("Qwen：tool_choice 没有 required，没有 strict 和 JSON Schema", () => {
  const r = rulesFor("qwen-plus")
  assert.equal(r.vendor, "qwen")
  assert.equal(r.sampling, true)
  assert.deepEqual(r.toolChoice, ["auto", "none", "named"])
  assert.equal(r.parallel, "yes")
  assert.equal(r.strict, false)
  assert.equal(r.jsonSchema, false)
})

test("GLM：只有 auto，不接受采样参数和 parallel_tool_calls", () => {
  const r = rulesFor("glm-5")
  assert.equal(r.vendor, "glm")
  assert.equal(r.sampling, false)
  assert.deepEqual(r.toolChoice, ["auto"])
  assert.equal(r.parallel, "omit")
})

test("Mistral：只有五个模型支持 required，Mistral Large 4 不接受 stop", () => {
  assert.deepEqual(rulesFor("mistral-small-latest").toolChoice, ["auto", "none", "named"])
  for (const id of ["ministral-14b-latest", "mistral-large-2512", "mistral-large-4", "mistral-large-latest", "open-mistral-nemo"]) {
    assert.deepEqual(rulesFor(id).toolChoice, ["auto", "none", "required", "named"], id)
  }
  assert.equal(rulesFor("mistral-large-4").stop, false)
  assert.equal(rulesFor("mistral-large-4").sampling, true)
  assert.equal(rulesFor("mistral-large-latest").stop, true)
  assert.equal(rulesFor("mistral-medium-latest").jsonSchema, true)
})

test("Kimi：K3.1 Pro 不能指定函数，也不能带 parallel_tool_calls；不支持 JSON 输出", () => {
  const pro = rulesFor("moonshotai/kimi-k3.1-pro")
  assert.deepEqual(pro.toolChoice, ["auto", "none", "required"])
  assert.equal(pro.parallel, "omit")
  assert.equal(pro.jsonObject, false)
  const k26 = rulesFor("moonshotai/kimi-k2.6")
  assert.deepEqual(k26.toolChoice, ["auto", "none", "required", "named"])
  assert.equal(k26.parallel, "yes")
  assert.equal(k26.sampling, true)
})

test("Muse：只有 auto；Wonder 和 Ember 不接受 stop 和惩罚项", () => {
  assert.deepEqual(rulesFor("meta/muse-spark-1.3").toolChoice, ["auto"])
  assert.equal(rulesFor("meta/muse-spark-1.3").parallel, "omit")
  assert.equal(rulesFor("meta/muse-spark-1.3").stop, true)
  for (const id of ["meta/muse-wonder", "meta/muse-ember"]) {
    const r = rulesFor(id)
    assert.equal(r.stop, false, id)
    assert.equal(r.penalties, false, id)
    assert.equal(r.sampling, true, id)
  }
})

test("没见过的模型按 id 归组，都不认识就归到 other", () => {
  assert.equal(groupOf("gpt-5.9-codex"), "openaiReasoning")
  assert.equal(groupOf("gpt-6.3"), "openaiReasoning")
  assert.equal(groupOf("o4-mini"), "openaiReasoning")
  assert.equal(groupOf("gpt-4.2"), "openai")
  assert.equal(groupOf("deepseek-r2"), "deepseek")
  assert.equal(groupOf("qwen5-max"), "qwen")
  assert.equal(groupOf("glm-6"), "glm")
  assert.equal(groupOf("mistral-large-5"), "mistral")
  assert.equal(groupOf("moonshotai/kimi-k4"), "kimi")
  assert.equal(groupOf("meta/muse-spark-2"), "muse")
  assert.equal(groupOf("some-new-vendor/model"), "other")
  assert.deepEqual(rulesFor("some-new-vendor/model"), { ...GROUPS.other, id: "some-new-vendor/model" })
})

test("规则表里的模型组和例外都在已知的组里", () => {
  for (const id of Object.keys(OVERRIDES)) assert.ok(GROUPS[groupOf(id)], id)
  for (const g of Object.values(GROUPS)) assert.equal(g.outputCap, API_OUTPUT_CAP)
})
