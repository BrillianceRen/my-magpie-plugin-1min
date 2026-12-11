import assert from "node:assert/strict"
import { test } from "node:test"
import { BASE, CATALOG, DEFAULT_CONTEXT, NAME, NO_TOOLS_TAG, NPM, PROVIDER, SITE, SNAPSHOT_DATE, buildModels, infoFromCatalog, infoOf, orderModels, outputLimit, parseCatalog, parseList, staticModels, toModel } from "../lib/models.mjs"
import { SNAPSHOT, SNAPSHOT_IDS } from "../lib/snapshot.mjs"

test("parseList 读 /models 的回答，去重", () => {
  assert.deepEqual(parseList({ object: "list", data: [{ id: "gpt-4.1" }, { id: "gpt-4.1" }, { id: "qwen-plus" }] }), ["gpt-4.1", "qwen-plus"])
  assert.deepEqual(parseList({ data: ["a", "b", "", 3, null] }), ["a", "b"])
  assert.throws(() => parseList({ object: "list" }), /data/)
  assert.throws(() => parseList({ data: [] }), /空列表/)
  assert.throws(() => parseList(null), /data/)
})

test("infoFromCatalog 读公开目录里的窗口、名称和是否含在套餐里", () => {
  const info = infoFromCatalog({ name: "GPT-4.1 mini - OpenAI", creditMetadata: { CONTEXT: 1047576, MAX_OUTPUT_TOKEN: 32768 }, billingPolicy: { chargeMode: "PER_CREDIT" } })
  assert.deepEqual(info, { name: "GPT-4.1 mini", context: 1047576, output: 32768, included: false })
  assert.equal(infoFromCatalog({ name: "Qwen 3.7 Flash - Alibaba", billingPolicy: { chargeMode: "INCLUDED_UNLIMITED" } }).included, true)
  assert.equal(infoFromCatalog({ name: "X", billingPolicy: { isIncluded: true } }).included, true)
  assert.deepEqual(infoFromCatalog({}), { name: "", context: 0, output: 0, included: false })
  assert.deepEqual(infoFromCatalog({ name: "No vendor", creditMetadata: { CONTEXT: "many", MAX_OUTPUT_TOKEN: -1 } }), { name: "No vendor", context: 0, output: 0, included: false })
  assert.equal(infoFromCatalog({ name: "Kimi K2.6 - Moonshot AI" }).name, "Kimi K2.6")
})

test("parseCatalog 按 modelId 建表", () => {
  const map = parseCatalog({ models: [{ modelId: "a", name: "A - X" }, { modelId: "b" }, { name: "no id" }, null, "x"], total: 5 })
  assert.deepEqual([...map.keys()], ["a", "b"])
  assert.equal(map.get("a").name, "A")
  assert.equal(parseCatalog({}).size, 0)
  assert.equal(parseCatalog(null).size, 0)
})

test("infoOf 先看实时目录，再退到快照", () => {
  const catalog = new Map([["gpt-4.1", { name: "实时", context: 1, output: 2, included: false }]])
  assert.equal(infoOf("gpt-4.1", catalog).name, "实时")
  assert.equal(infoOf("gpt-4.1", null).name, SNAPSHOT["gpt-4.1"].name)
  assert.deepEqual(infoOf("不存在的模型", catalog), {})
})

test("outputLimit 取模型上限和接口上限里小的", () => {
  assert.equal(outputLimit("gpt-4.1", { output: 65536 }), 32768)
  assert.equal(outputLimit("gpt-4.1", { output: 4096 }), 4096)
  assert.equal(outputLimit("gpt-4o", { output: 65536 }), 16384)
  assert.equal(outputLimit("gpt-4o", {}), 16384)
  assert.equal(outputLimit("不知道", {}), 32768)
  assert.equal(outputLimit("gpt-4.1", { output: 0 }), 32768)
})

test("toModel 给 provider.models 钩子的形状", () => {
  const m = toModel("gpt-5.5", { name: "GPT-5.5", context: 400000, output: 128000, included: true })
  assert.deepEqual(m, {
    id: "gpt-5.5",
    name: "GPT-5.5",
    api: { id: "gpt-5.5", npm: NPM, url: BASE },
    limit: { context: 400000, output: 32768 },
    capabilities: { reasoning: true, toolcall: true, attachment: false, input: { text: true, image: false }, output: { text: true } },
    temperature: false,
    free: true,
  })
  const plain = toModel("qwen-plus", {})
  assert.equal(plain.name, "qwen-plus")
  assert.equal(plain.limit.context, DEFAULT_CONTEXT)
  assert.equal(plain.temperature, true)
  assert.equal(plain.capabilities.reasoning, false)
  assert.equal("free" in plain, false)
  assert.equal("tag" in plain, false)
})

test("toModel 给 config 钩子的形状", () => {
  const m = toModel("gpt-4o", { name: "GPT-4o", context: 128000, output: 16384 }, "config")
  assert.deepEqual(m, {
    name: "GPT-4o",
    limit: { context: 128000, output: 16384 },
    reasoning: false,
    tool_call: true,
    temperature: true,
    modalities: { input: ["text"], output: ["text"] },
  })
  assert.equal("id" in m, false)
  assert.equal("api" in m, false)
})

test("不支持工具的模型带标记", () => {
  for (const shape of ["hook", "config"]) {
    const m = toModel("gpt-6-astra", { name: "GPT-6 Astra" }, shape)
    assert.equal(m.tag, NO_TOOLS_TAG)
    if (shape === "hook") {
      assert.equal(m.api.id, "gpt-6-astra")
      // 登录之后 magpie 用的是这一份，要明确写出它不支持工具和附件。
      assert.equal(m.capabilities.toolcall, false)
      assert.equal(m.capabilities.attachment, false)
    } else assert.equal(m.tool_call, false)
  }
})

test("orderModels：常用的在前，不支持工具的在后，其余按名字", () => {
  const ordered = orderModels(["qwen-plus", "gpt-6-astra", "gpt-4.1", "gpt-5.5", "deepseek-flash", "zeta", "alpha"])
  assert.deepEqual(ordered, ["gpt-5.5", "gpt-4.1", "deepseek-flash", "alpha", "qwen-plus", "zeta", "gpt-6-astra"])
  assert.deepEqual(orderModels([]), [])
  assert.deepEqual(orderModels(["gpt-4.1"]), ["gpt-4.1"])
})

test("buildModels 按 id 建表", () => {
  const catalog = new Map([["gpt-4.1", { name: "GPT-4.1", context: 1047576, output: 32768, included: false }]])
  const models = buildModels(["qwen-plus", "gpt-6-astra", "gpt-4.1"], catalog)
  assert.deepEqual(Object.keys(models), ["gpt-4.1", "qwen-plus", "gpt-6-astra"])
  assert.equal(models["gpt-4.1"].limit.context, 1047576)
  assert.equal(models["qwen-plus"].name, SNAPSHOT["qwen-plus"].name)
  assert.equal(models["gpt-6-astra"].tag, NO_TOOLS_TAG)
  const hidden = buildModels(["qwen-plus", "gpt-6-astra", "gpt-4.1"], catalog, { hideNoTools: true })
  assert.deepEqual(Object.keys(hidden), ["gpt-4.1", "qwen-plus"])
  assert.deepEqual(buildModels([], catalog), {})
})

test("staticModels 是快照里的全部模型", () => {
  const models = staticModels()
  assert.deepEqual(Object.keys(models), orderModels(SNAPSHOT_IDS))
  for (const id of SNAPSHOT_IDS) {
    const m = models[id]
    assert.equal(typeof m.name, "string", id)
    assert.ok(m.name.length > 0, id)
    assert.ok(Number.isInteger(m.limit.context) && m.limit.context > 0, id)
    assert.ok(Number.isInteger(m.limit.output) && m.limit.output > 0 && m.limit.output <= 32768, id)
    assert.deepEqual(m.modalities, { input: ["text"], output: ["text"] }, id)
    assert.equal(typeof m.tool_call, "boolean", id)
  }
})

test("快照自洽", () => {
  assert.equal(SNAPSHOT_IDS.length, 58)
  assert.equal(new Set(SNAPSHOT_IDS).size, 58)
  assert.deepEqual(SNAPSHOT_IDS, Object.keys(SNAPSHOT))
  assert.match(SNAPSHOT_DATE, /^\d{4}-\d{2}-\d{2}$/)
  assert.equal(SNAPSHOT["qwen3.7-flash"].included, true)
  assert.equal(SNAPSHOT["gpt-4.1"].output, 32768)
  assert.equal(SNAPSHOT["gpt-4o"].output, 16384)
  for (const id of SNAPSHOT_IDS) assert.equal(SNAPSHOT[id].name.includes(" - "), false, id)
})

test("常量", () => {
  assert.equal(PROVIDER, "1min")
  assert.equal(NAME, "1min.AI")
  assert.equal(NPM, "@ai-sdk/openai-compatible")
  assert.equal(BASE, "https://api.1min.ai/openai/v1")
  assert.equal(SITE, "https://1min.ai")
  assert.match(CATALOG, /^https:\/\/api\.1min\.ai\/models\?/)
})
