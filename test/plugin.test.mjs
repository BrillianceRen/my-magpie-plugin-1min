import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import OneMinPlugin, { _internal } from "../index.mjs"
import { BASE, CATALOG, NAME, NPM, PROVIDER, SITE, SNAPSHOT_DATE, staticModels } from "../lib/models.mjs"
import { SNAPSHOT } from "../lib/snapshot.mjs"

const CHAT = `${BASE}/chat/completions`
const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const list = (...ids) => json({ object: "list", data: ids.map((id) => ({ id, object: "model", created: 1, owned_by: "x" })) })
const catalog = () =>
  json({
    models: [
      { modelId: "gpt-4.1", name: "GPT-4.1 - OpenAI", creditMetadata: { CONTEXT: 1047576, MAX_OUTPUT_TOKEN: 32768 }, billingPolicy: { chargeMode: "PER_CREDIT" } },
      { modelId: "qwen3.7-flash", name: "Qwen 3.7 Flash - Alibaba", creditMetadata: { CONTEXT: 1000000, MAX_OUTPUT_TOKEN: 65536 }, billingPolicy: { chargeMode: "INCLUDED_UNLIMITED" } },
    ],
    total: 2,
  })
const refused = (message, param = null) => json({ error: { message, type: "invalid_request_error", param, code: "invalid_request_error" } }, 400)
const auth = { type: "api", key: "sk-1" }

// 假的网页登录令牌和账号：签到与积分用。
const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url")
const TOKEN = `${b64url({ alg: "HS256" })}.${b64url({ sub: "u1", exp: 1_900_000_000 })}.${b64url({ sig: "x" })}`
const WEB = "https://api.1min.ai"
const userJson = {
  user: {
    uuid: "u1",
    email: "someone@example.com",
    teams: [{ team: { uuid: "t1", name: "Team", credit: 259144, subscription: { plan: "PRO", endsAt: "2027-01-01T00:00:00.000Z" } }, status: "ACTIVE", role: "ADMIN", creditLimit: 100, usedCredit: 5856 }],
  },
}
const withToken = (key = "sk-1") => ({ type: "api", key, metadata: { webToken: TOKEN, email: "someone@example.com" } })
// webApi 模拟网页版的接口。daily 是每日登录积分的累计数，visit 之后加上 DAILY。
// OLD 是一个已经过期的令牌：stale 时带它的请求被拒，换新后得到 TOKEN。
const OLD = `${b64url({ alg: "HS256" })}.${b64url({ sub: "u1", exp: 1 })}.${b64url({ sig: "y" })}`
function webApi({ daily = 30000, gain = 15000, stats = true, rejectToken = false, stale = false, keys = true, revoked = false } = {}) {
  let visited = false
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    const u = String(url)
    calls.push({ url: u, init })
    if (u === `${BASE}/models` || u === CATALOG) return u === CATALOG ? catalog() : list("gpt-4.1")
    if (rejectToken) return json({ errorCode: "TOKEN_EXPIRED", message: "Token expired" }, 401)
    if (revoked) return json({ errorCode: "TOKEN_REVOKED", message: "Token revoked" }, 401)
    if (u.endsWith("/auth/refresh")) return json({ user: { token: TOKEN } })
    if (stale && init.headers["x-auth-token"] === `Bearer ${OLD}`) return json({ errorCode: "TOKEN_EXPIRED", message: "Token expired" }, 401)
    if (u.endsWith("/users")) return json(userJson)
    if (u.endsWith("/keys")) return json({ apiKeyList: keys ? [{ key: "k-from-browser", status: "ACTIVE" }, { key: "k-old", status: "INACTIVE" }] : [] })
    if (u.endsWith("/referrals/statistics")) return stats ? json({ referralStatistics: { totalDailyVisitCredit: daily + (visited ? gain : 0) } }) : json({}, 500)
    if (u.endsWith("/credits")) return json({ credit: 259144 + (visited ? gain : 0) })
    visited = true
    return json({})
  }
  return { fetchImpl, calls, visited: () => visited }
}

// stub 换掉全局 fetch，记下每次调用。
function stub(handler) {
  const calls = []
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url)
    if (init.signal?.aborted) throw init.signal.reason ?? new DOMException("aborted", "AbortError")
    calls.push({ url: u, init })
    return handler(u, init, calls.length)
  }
  return calls
}

async function make(options = {}, input = {}) {
  const logs = []
  const hooks = await OneMinPlugin({
    client: { app: { log: async ({ body }) => logs.push(body) } },
    magpie: { option: (provider, key) => (provider === PROVIDER ? options[key] : undefined) },
    ...input,
  })
  return { hooks, logs }
}

const loader = (hooks, key = "sk-1") => hooks.auth.loader(async () => ({ type: "api", key }))
const post = (body, headers = {}) => ({ method: "POST", headers: new Headers({ "content-type": "application/json", authorization: "Bearer sk-1", ...headers }), body: typeof body === "string" ? body : JSON.stringify(body) })
const ask = (model, extra = {}) => ({ model, messages: [{ role: "user", content: "hi" }], ...extra })

test("入口模块只导出一个函数", async () => {
  const mod = await import("../index.mjs")
  assert.deepEqual(
    Object.entries(mod)
      .filter(([, v]) => typeof v === "function")
      .map(([k]) => k),
    ["default"],
  )
  assert.equal(mod.default, OneMinPlugin)
  assert.deepEqual(Object.keys(_internal).sort(), ["buildModels", "fixRefusal", "prepareRequest", "rulesFor", "startBrowserLogin", "staticModels", "tokenOf", "usageOf"])
})

test("config：声明供应商和默认模型，不联网，不覆盖已有的", async () => {
  const calls = stub(() => {
    throw new Error("config 不该联网")
  })
  const { hooks } = await make()
  const cfg = {}
  await hooks.config(cfg)
  const p = cfg.provider[PROVIDER]
  assert.equal(p.name, NAME)
  assert.equal(p.npm, NPM)
  assert.equal(p.api, BASE)
  assert.equal(p.website, SITE)
  assert.equal(Object.keys(p.models).length, 58)
  assert.equal(p.models["gpt-5.5"].modalities.input[0], "text")

  const mine = { name: "我自己的" }
  const cfg2 = { provider: { [PROVIDER]: mine } }
  await hooks.config(cfg2)
  assert.equal(cfg2.provider[PROVIDER], mine)
  assert.equal(calls.length, 0)
})

test("auth 的形状符合 magpie 的约定", async () => {
  const { hooks } = await make()
  const a = hooks.auth
  assert.deepEqual(Object.keys(a).sort(), ["action", "checkin", "loader", "methods", "options", "provider", "usage"])
  assert.equal(a.provider, PROVIDER)
  assert.equal(a.methods.length, 3)
  const [browser, full, keyOnly] = a.methods
  for (const m of a.methods) {
    assert.equal(m.type, "api")
    assert.equal(typeof m.label, "string")
    assert.equal(typeof m.authorize, "function")
  }
  // 浏览器登录不需要用户填写任何内容：magpie 不另外问 API key。
  assert.equal(browser.keyless, true)
  assert.deepEqual(browser.prompts, [])
  // 第二种方式问 API key 和网页登录令牌，第三种只问 API key。
  assert.deepEqual(
    full.prompts.map((p) => p.key),
    ["apiKey", "webToken"],
  )
  assert.deepEqual(
    keyOnly.prompts.map((p) => p.key),
    ["apiKey"],
  )
  const key = full.prompts[0]
  assert.equal(key.type, "password")
  assert.equal(key.validate(""), "API key 不能为空")
  assert.equal(key.validate("   "), "API key 不能为空")
  assert.equal(key.validate("k"), undefined)
  const token = full.prompts[1]
  assert.equal(token.type, "password")
  assert.match(token.validate(""), /不能为空/)
  assert.equal(token.validate(`Bearer ${TOKEN}`), undefined)
  assert.match(token.validate("abc"), /格式不对/)
  for (const p of full.prompts) assert.ok(p.messages?.zh && p.placeholder, p.key)
  assert.equal(typeof a.usage, "function")
  assert.equal(typeof a.checkin, "function")
  assert.equal(typeof a.loader, "function")

  assert.deepEqual(
    a.options.map((o) => o.key),
    ["safe-params", "auto-retry", "trim", "hide-no-tools", "insecure-tls"],
  )
  for (const o of a.options) {
    assert.match(o.key, /^[a-z0-9_-]{1,40}$/)
    assert.ok(o.label.length > 0 && o.label.length <= 60, o.key)
    assert.ok(o.description.length > 0 && o.description.length <= 300, o.key)
    assert.ok(o.labels?.zh && o.descriptions?.zh, o.key)
    assert.equal(typeof o.default, "boolean", o.key)
  }
  assert.equal(a.options.find((o) => o.key === "hide-no-tools").filtersModels, true)
  assert.equal(hooks.usage, undefined)
  assert.equal(hooks.checkin, undefined)
  assert.equal(a.refresh, undefined)
  // 给 agent 的只读工具：不收参数。
  assert.equal(typeof a2tool(hooks).execute, "function")
  assert.deepEqual(a2tool(hooks).args, { type: "object", properties: {}, required: [], additionalProperties: false })
})

const a2tool = (hooks) => hooks.tool.credits

test("authorize：用 key 试一次 /models", async () => {
  const calls = stub(() => list("gpt-4.1"))
  const { hooks } = await make()
  const authorize = hooks.auth.methods[1].authorize
  assert.deepEqual(await authorize({ apiKey: "  sk-test  " }), { type: "success", key: "sk-test" })
  assert.equal(calls[0].url, `${BASE}/models`)
  assert.equal(calls[0].init.headers.authorization, "Bearer sk-test")
  assert.deepEqual(await authorize({ key: "sk-2" }), { type: "success", key: "sk-2" })
  assert.equal(calls[1].init.headers.authorization, "Bearer sk-2")
})

test("authorize：key 不对或连不上时说明原因", async () => {
  let status = 401
  const calls = stub(() => json({}, status))
  const { hooks } = await make()
  const authorize = hooks.auth.methods[1].authorize
  assert.equal((await authorize({})).type, "failed")
  assert.equal((await authorize({ apiKey: "   " })).type, "failed")
  assert.equal(calls.length, 0)
  for (const s of [401, 403]) {
    status = s
    const r = await authorize({ apiKey: "bad" })
    assert.equal(r.type, "failed")
    assert.match(r.error, new RegExp(`HTTP ${s}`))
    assert.ok(r.error.length <= 500)
  }
  status = 500
  assert.match((await authorize({ apiKey: "k" })).error, /HTTP 500/)

  globalThis.fetch = async (url, init = {}) => {
    if (init.signal?.aborted) throw init.signal.reason
    throw new Error("ECONNRESET")
  }
  // 每次登录试 3 次。
  assert.match((await authorize({ apiKey: "k" })).error, /连不上.*ECONNRESET/)
  assert.equal((await authorize({ apiKey: "k" })).error.match(/试了 3 次/g).length, 1)
  await assert.rejects(authorize({ apiKey: "k" }, { signal: AbortSignal.abort(new Error("stop")) }), /stop/)

  // 证书验证失败：重试没有用，告诉用户怎么办。
  for (const e of [Object.assign(new Error("self signed certificate in certificate chain"), { code: "SELF_SIGNED_CERT_IN_CHAIN" }), Object.assign(new Error("unable to verify the first certificate"), { code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" })]) {
    globalThis.fetch = async () => {
      throw e
    }
    const r = await authorize({ apiKey: "k" })
    assert.match(r.error, /证书验证没有通过/)
    assert.match(r.error, /跳过 TLS 证书验证/)
    assert.doesNotMatch(r.error, /试了 3 次/)
  }
})

test("连不上时 GET 会重试，最多 3 次；聊天请求不自动重发", async () => {
  // 前两次连接被重置，第三次成功。
  let n = 0
  const calls = stub((url) => {
    if (url === CATALOG) return catalog()
    if (++n <= 2) throw new Error("ECONNRESET")
    return list("gpt-4.1")
  })
  const { hooks } = await make()
  assert.deepEqual(Object.keys(await hooks.provider.models({ models: {} }, { auth })), ["gpt-4.1"])
  assert.equal(calls.filter((c) => c.url === `${BASE}/models`).length, 3)

  // 三次都连不上：登录失败，不多试。
  let m = 0
  stub(() => {
    m++
    throw new Error("ECONNRESET")
  })
  const { hooks: down } = await make()
  assert.equal((await down.auth.methods[1].authorize({ apiKey: "k" })).type, "failed")
  assert.equal(m, 3)

  // 聊天请求重发可能被重复计费，所以只发一次。
  let k = 0
  stub(() => {
    k++
    throw new Error("ECONNRESET")
  })
  const { hooks: chat } = await make()
  await assert.rejects((await loader(chat)).fetch(CHAT, post(ask("gpt-4.1"))), /ECONNRESET/)
  assert.equal(k, 1)
})

test("insecure-tls：打开后每个请求都不验证证书，默认不打开", async () => {
  const calls = stub((url) => (url === `${BASE}/models` ? list("gpt-4.1") : json({ ok: true })))
  const { hooks } = await make({ "insecure-tls": true })
  await hooks.auth.methods[1].authorize({ apiKey: "k" })
  assert.deepEqual(calls[0].init.tls, { rejectUnauthorized: false })
  assert.equal(calls[0].init.headers.authorization, "Bearer k")
  await (await loader(hooks)).fetch(CHAT, post(ask("gpt-4.1")))
  assert.deepEqual(calls.at(-1).init.tls, { rejectUnauthorized: false })
  assert.equal(calls.at(-1).init.method, "POST")

  const plain = stub(() => json({ ok: true }))
  const { hooks: off } = await make()
  await (await loader(off)).fetch(CHAT, post(ask("gpt-4.1")))
  assert.equal("tls" in plain[0].init, false)
})

test("loader：没有 API 登录就什么都不给", async () => {
  const { hooks } = await make()
  assert.deepEqual(await hooks.auth.loader(async () => null), {})
  assert.deepEqual(await hooks.auth.loader(async () => ({ type: "oauth", key: "x" })), {})
  assert.deepEqual(await hooks.auth.loader(async () => ({ type: "api", key: "" })), {})
  const l = await loader(hooks)
  assert.equal(l.baseURL, BASE)
  assert.equal(l.apiKey, "sk-1")
  assert.equal(typeof l.fetch, "function")
  assert.equal(l.headers, undefined)
})

test("loader.fetch：不是聊天请求就原样转发", async () => {
  const calls = stub(() => json({ ok: true }))
  const { hooks } = await make()
  const l = await loader(hooks)
  const init = post(ask("gpt-5.5", { temperature: 1 }))
  await l.fetch(`${BASE}/embeddings`, init)
  assert.equal(calls[0].init, init)
  const bytes = new Uint8Array([1, 2, 3])
  await l.fetch(CHAT, { method: "POST", body: bytes })
  assert.equal(calls[1].init.body, bytes)
  await l.fetch(`${CHAT}?x=1`)
  assert.equal(calls[2].init.body, undefined)
  await l.fetch(CHAT, post("not json"))
  assert.equal(calls[3].init.body, "not json")
  assert.equal(calls.length, 4)
})

test("loader.fetch：按模型改写正文，并去掉过期的 content-length", async () => {
  const calls = stub(() => json({ ok: true }))
  const { hooks, logs } = await make()
  const l = await loader(hooks)
  const res = await l.fetch(CHAT, post(ask("gpt-5.5", { temperature: 0.7, max_completion_tokens: 99999, seed: 1 }), { "content-length": "123" }))
  assert.equal(res.status, 200)
  assert.deepEqual(JSON.parse(calls[0].init.body), { model: "gpt-5.5", messages: [{ role: "user", content: "hi" }], max_completion_tokens: 32768 })
  const h = calls[0].init.headers
  assert.ok(h instanceof Headers)
  assert.equal(h.has("content-length"), false)
  assert.equal(h.get("authorization"), "Bearer sk-1")
  assert.equal(h.get("content-type"), "application/json")
  assert.equal(calls[0].init.method, "POST")
  assert.ok(logs.some((x) => x.level === "debug" && x.service === PROVIDER))

  const text = JSON.stringify(ask("gpt-4.1-mini", { temperature: 0.5 }))
  await l.fetch(CHAT, post(text, { "content-length": String(text.length) }))
  assert.equal(calls[1].init.body, text)
  assert.equal(calls[1].init.headers.get("content-length"), String(text.length))
})

test("loader.fetch：关掉改写就原样发送", async () => {
  const calls = stub(() => json({ ok: true }))
  const { hooks, logs } = await make({ "safe-params": false })
  const l = await loader(hooks)
  const text = JSON.stringify(ask("gpt-5.5", { temperature: 0.7 }))
  await l.fetch(CHAT, post(text, { "content-length": "1" }))
  assert.equal(calls[0].init.body, text)
  assert.equal(calls[0].init.headers.get("content-length"), "1")
  assert.equal(logs.length, 0)
})

test("loader.fetch：对话太长时先裁剪", async () => {
  const calls = stub(() => json({ ok: true }))
  const { hooks } = await make()
  const l = await loader(hooks)
  const messages = Array.from({ length: 250 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `turn ${i}` }))
  await l.fetch(CHAT, post({ model: "gpt-4.1", messages }))
  assert.equal(JSON.parse(calls[0].init.body).messages.length, 200)

  const { hooks: off } = await make({ trim: false })
  await (await loader(off)).fetch(CHAT, post({ model: "gpt-4.1", messages }))
  assert.equal(JSON.parse(calls[1].init.body).messages.length, 250)
})

test("loader.fetch：被 400 指明参数时改了再发一次", async () => {
  const calls = stub((url, init, n) => (n === 1 ? refused("Omit temperature for this model.", "temperature") : json({ ok: true })))
  const { hooks, logs } = await make()
  const l = await loader(hooks)
  const res = await l.fetch(CHAT, post(ask("gpt-4.1", { temperature: 0.5 }), { "content-length": "9" }))
  assert.equal(res.status, 200)
  assert.equal(calls.length, 2)
  assert.equal(JSON.parse(calls[1].init.body).temperature, undefined)
  assert.equal(calls[1].init.headers.has("content-length"), false)
  assert.ok(logs.some((x) => x.level === "info"))
})

test("loader.fetch：关掉重试、或者没法改时只发一次", async () => {
  const calls = stub((url, init, n) => (n === 1 ? refused("Omit temperature for this model.", "temperature") : json({ ok: true })))
  const { hooks: off } = await make({ "auto-retry": false })
  const res = await (await loader(off)).fetch(CHAT, post(ask("gpt-4.1", { temperature: 0.5 })))
  assert.equal(res.status, 400)
  assert.equal(calls.length, 1)

  const noFix = stub(() => refused("Invalid input", "messages.0.content"))
  const { hooks } = await make()
  const r2 = await (await loader(hooks)).fetch(CHAT, post(ask("gpt-4.1")))
  assert.equal(r2.status, 400)
  assert.equal((await r2.json()).error.param, "messages.0.content")
  assert.equal(noFix.length, 1)

  const server = stub(() => json({ error: { message: "boom" } }, 500))
  const r3 = await (await loader(hooks)).fetch(CHAT, post(ask("gpt-4.1")))
  assert.equal(r3.status, 500)
  assert.equal(server.length, 1)

  const tooBig = stub(() => refused("Messages, tools and response format exceed the 100,000 character limit.", "messages"))
  const { hooks: noTrim } = await make({ trim: false })
  const r4 = await (await loader(noTrim)).fetch(CHAT, post(ask("gpt-4.1")))
  assert.equal(r4.status, 400)
  assert.equal(tooBig.length, 1)
})

test("loader.fetch：带图片的请求不发送，直接说明原因", async () => {
  const calls = stub(() => json({ ok: true }))
  const { hooks, logs } = await make()
  const l = await loader(hooks)
  const res = await l.fetch(CHAT, post({ model: "gpt-4.1", messages: [{ role: "user", content: [{ type: "text", text: "what is this?" }, { type: "image_url", image_url: { url: "data:image/png;base64,x" } }] }] }))
  assert.equal(calls.length, 0)
  assert.equal(res.status, 400)
  assert.equal(res.headers.get("content-type"), "application/json")
  const body = await res.json()
  assert.equal(body.error.param, "messages.0.content")
  assert.match(body.error.message, /只接受文本输入/)
  assert.ok(logs.some((x) => x.level === "warn"))
})

test("loader.fetch：输出上限取目录里的模型上限", async () => {
  const calls = stub((url) => {
    if (url === `${BASE}/models`) return list("small-model")
    if (url === CATALOG) return json({ models: [{ modelId: "small-model", name: "Small - X", creditMetadata: { CONTEXT: 8000, MAX_OUTPUT_TOKEN: 4096 }, billingPolicy: {} }], total: 1 })
    return json({ ok: true })
  })
  const { hooks } = await make()
  await hooks.provider.models({ models: {} }, { auth })
  const l = await loader(hooks)
  await l.fetch(CHAT, post(ask("small-model", { max_tokens: 100000 })))
  assert.equal(JSON.parse(calls.at(-1).init.body).max_tokens, 4096)
})

test("provider.models：登录后向 1min 要列表", async () => {
  const calls = stub((url) => (url === `${BASE}/models` ? list("qwen-plus", "gpt-6-astra", "gpt-4.1", "gpt-5.5", "qwen3.7-flash") : catalog()))
  const { hooks } = await make()
  const models = await hooks.provider.models({ models: staticModels() }, { auth })
  assert.deepEqual(Object.keys(models), ["gpt-5.5", "gpt-4.1", "qwen3.7-flash", "qwen-plus", "gpt-6-astra"])
  assert.equal(calls.length, 2)
  assert.equal(calls[0].init.headers.authorization, "Bearer sk-1")
  assert.equal(models["gpt-4.1"].limit.context, 1047576)
  assert.equal(models["gpt-4.1"].name, "GPT-4.1")
  assert.deepEqual(models["gpt-4.1"].api, { id: "gpt-4.1", npm: NPM, url: BASE })
  assert.equal(models["gpt-5.5"].capabilities.reasoning, true)
  assert.equal(models["gpt-5.5"].temperature, false)
  assert.equal(models["qwen3.7-flash"].free, true)
  assert.equal(models["gpt-6-astra"].tag, "无工具")
  assert.equal(models[Symbol.for("magpie.fellBack")], undefined)

  // 十分钟内再问不联网；refresh 会重新取。
  await hooks.provider.models({ models: staticModels() }, { auth })
  assert.equal(calls.length, 2)
  await hooks.provider.models({ models: staticModels() }, { auth, refresh: true })
  assert.equal(calls.length, 4)
})

test("provider.models：可以隐藏不支持工具的模型", async () => {
  stub((url) => (url === `${BASE}/models` ? list("qwen-plus", "gpt-6-astra", "gpt-4.1") : catalog()))
  const { hooks } = await make({ "hide-no-tools": true })
  const models = await hooks.provider.models({ models: {} }, { auth })
  assert.deepEqual(Object.keys(models), ["gpt-4.1", "qwen-plus"])
})

test("provider.models：拿不到列表时退回上一次的，并说明原因", async () => {
  let status = 503
  const calls = stub((url) => (url === `${BASE}/models` ? (status === 200 ? list("gpt-4.1", "qwen-plus") : json({ error: { message: "nope" } }, status)) : catalog()))
  const { hooks, logs } = await make()
  const given = staticModels()

  // 第一次就失败：退回 config 里的默认列表。
  const first = await hooks.provider.models({ models: given }, { auth })
  assert.equal(first[Symbol.for("magpie.fellBack")], true)
  assert.match(first[Symbol.for("magpie.fellBackWhy")], /HTTP 503/)
  assert.deepEqual(Object.keys(first), Object.keys(given))
  assert.equal(first["gpt-4.1"].name, SNAPSHOT["gpt-4.1"].name)

  status = 200
  const live = await hooks.provider.models({ models: given }, { auth, refresh: true })
  assert.deepEqual(Object.keys(live), ["gpt-4.1", "qwen-plus"])
  assert.equal(live[Symbol.for("magpie.fellBack")], undefined)

  status = 500
  const stale = await hooks.provider.models({ models: given }, { auth, refresh: true })
  assert.equal(stale[Symbol.for("magpie.fellBack")], true)
  assert.match(stale[Symbol.for("magpie.fellBackWhy")], /HTTP 500/)
  assert.deepEqual(Object.keys(stale), ["gpt-4.1", "qwen-plus"])
  assert.equal(stale["gpt-4.1"].limit.context, 1047576)
  assert.ok(logs.some((x) => x.level === "error" && /HTTP 500/.test(x.message)))
  assert.ok(calls.length >= 6)
})

test("provider.models：key 被拒或调用方放弃时抛出", async () => {
  stub((url) => (url === `${BASE}/models` ? json({ error: { code: "missing_api_key" } }, 401) : catalog()))
  const { hooks } = await make()
  await assert.rejects(hooks.provider.models({ models: {} }, { auth: { type: "api", key: "bad" } }), (e) => e.signIn === "expired")
  await assert.rejects(hooks.provider.models({ models: {} }, { auth, signal: AbortSignal.abort(new Error("stop")) }), /stop/)
})

test("provider.models：没登录就返回原来的列表", async () => {
  const calls = stub(() => {
    throw new Error("没登录不该联网")
  })
  const { hooks } = await make()
  const given = staticModels()
  assert.equal(await hooks.provider.models({ models: given }, {}), given)
  assert.equal(await hooks.provider.models({ models: given }, { auth: { type: "oauth", key: "x" } }), given)
  assert.equal(await hooks.provider.models({ models: given }, { auth: { type: "api", key: "" } }), given)
  assert.equal(calls.length, 0)
})

test("provider.models：公开目录连不上就用快照", async () => {
  stub((url) => (url === `${BASE}/models` ? list("gpt-4.1", "brand-new-model") : json({}, 500)))
  const { hooks } = await make()
  const models = await hooks.provider.models({ models: {} }, { auth })
  assert.deepEqual(Object.keys(models), ["gpt-4.1", "brand-new-model"])
  assert.equal(models["gpt-4.1"].limit.context, SNAPSHOT["gpt-4.1"].context)
  assert.equal(models["brand-new-model"].name, "brand-new-model")
})

test("没有 magpie、或者日志写不进去时照常工作", async () => {
  const calls = stub(() => json({ ok: true }))
  const text = JSON.stringify(ask("gpt-5.5", { temperature: 1 }))
  for (const input of [{}, { client: { app: { log: () => Promise.reject(new Error("no log")) } } }, { magpie: { option: () => { throw new Error("no option") } } }]) {
    const hooks = await OneMinPlugin(input)
    await hooks.config({})
    const l = await loader(hooks)
    const res = await l.fetch(CHAT, post(text))
    assert.equal(res.status, 200)
    assert.equal("temperature" in JSON.parse(calls.at(-1).init.body), false)
  }
  assert.equal(SNAPSHOT_DATE, "2026-12-10")
})

// nextPrompt 和 validate 按 magpie 插件宿主的做法（internal/plugin/host.js）回答：
// 依次给出还没回答、且条件成立的提问；回答后由提问自己的 validate 检查。
function nextPrompt(method, inputs) {
  for (const p of method.prompts) {
    if (p.key in inputs) continue
    if (p.when) {
      const v = inputs[p.when.key]
      const eq = v === p.when.value
      if (v === undefined || (p.when.op === "eq" ? !eq : eq)) continue
    }
    if (typeof p.condition === "function" && !p.condition(inputs)) continue
    return p
  }
  return null
}

test("登录：magpie 依次提问，每种方式问到的都必填", async () => {
  const api = webApi()
  stub((url, init) => api.fetchImpl(url, init))
  const { hooks } = await make()
  const [, full, keyOnly] = hooks.auth.methods

  // 只用 API key：问一次 API key，不问令牌。
  const keyInputs = {}
  let p = nextPrompt(keyOnly, keyInputs)
  assert.equal(p.key, "apiKey")
  assert.equal(keyOnly.authorize === full.authorize, true)
  keyInputs[p.key] = "sk-1"
  assert.equal(nextPrompt(keyOnly, keyInputs), null)
  assert.deepEqual(await keyOnly.authorize(keyInputs), { type: "success", key: "sk-1" })

  // 令牌留空过不了检查，要填一个格式正确的。
  const fullInputs = { apiKey: "sk-1" }
  p = nextPrompt(full, fullInputs)
  assert.equal(p.key, "webToken")
  assert.match(p.validate(""), /不能为空/)
  fullInputs[p.key] = `Bearer ${TOKEN}`
  assert.equal(nextPrompt(full, fullInputs), null)
  assert.deepEqual(await full.authorize(fullInputs), { type: "success", key: "sk-1", metadata: { webToken: TOKEN, email: "someone@example.com" } })
})

test("登录：网页登录令牌可选，填了就验证并保存", async () => {
  const api = webApi()
  stub((url, init) => api.fetchImpl(url, init))
  const { hooks } = await make()
  const authorize = hooks.auth.methods[1].authorize
  assert.deepEqual(await authorize({ apiKey: "sk-1" }), { type: "success", key: "sk-1" })
  assert.deepEqual(await authorize({ apiKey: "sk-1", webToken: `  Bearer ${TOKEN} ` }), { type: "success", key: "sk-1", metadata: { webToken: TOKEN, email: "someone@example.com" } })

  const bad = webApi({ rejectToken: true })
  stub((url, init) => bad.fetchImpl(url, init))
  const r = await authorize({ apiKey: "sk-1", webToken: TOKEN })
  assert.equal(r.type, "failed")
  assert.match(r.error, /网页登录令牌不可用/)
  assert.ok(r.error.length <= 500)
  assert.match((await authorize({ apiKey: "sk-1", webToken: "abc" })).error, /格式不对/)
})

test("usage：显示积分余额、每日登录累计和已用积分", async () => {
  const api = webApi()
  const calls = stub((url, init) => api.fetchImpl(url, init))
  const { hooks } = await make()
  const usage = await hooks.auth.usage(async () => withToken())
  assert.deepEqual(usage, {
    plan: "Pro",
    user: "someone@example.com",
    until: "2027-01-01T00:00:00.000Z",
    windows: [
      { name: "积分余额", balance: 259144, unit: "credits", balanceText: "259,144", display: "剩余 259,144 积分" },
      { name: "每日登录积分", display: "累计领取 30,000 积分", aside: true },
      { name: "已用积分", amount: 5856, unit: "credits", display: "累计已用 5,856 积分", aside: true },
    ],
  })
  assert.equal(calls.some((c) => c.init.headers.authorization === "Bearer sk-1"), false)
  assert.equal(api.visited(), false)

  // 统计读不到时只少一行。
  const noStats = webApi({ stats: false })
  stub((url, init) => noStats.fetchImpl(url, init))
  const u2 = await hooks.auth.usage(async () => withToken())
  assert.deepEqual(u2.windows.map((w) => w.name), ["积分余额", "已用积分"])
  assert.equal(u2.plan, "Pro")
})

test("usage：没有令牌、令牌失效、连不上", async () => {
  const { hooks } = await make()
  const none = await hooks.auth.usage(async () => auth)
  assert.match(none.error, /只用了 API key.*重新登录/)
  // API key 没有问题，模型照常可用，所以不让 magpie 把这个账号停掉。
  assert.equal(none.signIn, "kept")

  const dead = webApi({ rejectToken: true })
  stub((url, init) => dead.fetchImpl(url, init))
  const expired = await hooks.auth.usage(async () => withToken())
  assert.match(expired.error, /网页登录令牌已失效/)
  // API key 还能用，所以不是 expired。
  assert.equal(expired.signIn, "kept")

  stub(() => {
    throw new Error("ECONNRESET")
  })
  const down = await hooks.auth.usage(async () => withToken())
  assert.match(down.error, /读不到积分.*ECONNRESET/)
  assert.equal(down.signIn, "kept")
  await assert.rejects(hooks.auth.usage(async () => withToken(), PROVIDER, { signal: AbortSignal.abort(new Error("stop")) }), /stop/)

  // 令牌被撤销（在别处又登录过）：不去换新，直接说明原因和办法。
  const gone = webApi({ revoked: true })
  const goneCalls = stub((url, init) => gone.fetchImpl(url, init))
  const revoked = await hooks.auth.usage(async () => withToken())
  assert.match(revoked.error, /网页登录令牌已失效.*又登录过.*「登录」重新登录/)
  assert.equal(revoked.signIn, "kept")
  assert.equal(goneCalls.some((c) => c.url.endsWith("/auth/refresh")), false)
  const goneCheckin = await hooks.auth.checkin(async () => withToken())
  assert.equal(goneCheckin.outcome, "failed")
  assert.match(goneCheckin.message, /签到失败.*又登录过/)
})

test("登录：浏览器登录取回令牌和 API key，再核对一遍", async () => {
  const api = webApi()
  const calls = stub((url, init) => api.fetchImpl(url, init))
  const { hooks } = await make()
  const real = _internal.startBrowserLogin
  const given = []
  _internal.startBrowserLogin = async (opts) => {
    // 拿到令牌后，插件用它读出账号里能用的那把 key。
    given.push(await opts.accept(TOKEN))
    return { ok: true, token: TOKEN, key: "k-from-browser" }
  }
  try {
    const r = await hooks.auth.methods[0].authorize(undefined, {})
    assert.equal(r.type, "success")
    assert.equal(r.key, "k-from-browser")
    assert.deepEqual(r.metadata, { webToken: TOKEN, email: "someone@example.com" })
    assert.deepEqual(given, ["k-from-browser"])
    // 取回的 key 照常用 /models 核对过。
    assert.ok(calls.some((c) => c.init.headers.authorization === "Bearer k-from-browser"))

    // 账号里没有 key 时浏览器登录不成功，原因原样交给用户。
    _internal.startBrowserLogin = async () => ({ ok: false, error: "没有等到 API key" })
    const r2 = await hooks.auth.methods[0].authorize(undefined, {})
    assert.deepEqual(r2, { type: "failed", error: "没有等到 API key" })
  } finally {
    _internal.startBrowserLogin = real
  }

  // 真的去读 key 时：只取状态是 ACTIVE 的；没有就是 null。
  const none = webApi({ keys: false })
  stub((url, init) => none.fetchImpl(url, init))
  const { hooks: h2 } = await make()
  const acct = (await import("../lib/account.mjs")).createAccount({ fetchImpl: (url, init) => none.fetchImpl(url, init) })
  const live = await acct.live(TOKEN)
  assert.deepEqual(await acct.apiKeys(live.token, live.user.teamId), [])
})

test("checkin：访问网页接口后累计数增加，就是领到了", async () => {
  const api = webApi()
  const calls = stub((url, init) => api.fetchImpl(url, init))
  const { hooks, logs } = await make()
  const r = await hooks.auth.checkin(async () => withToken())
  assert.equal(r.outcome, "claimed")
  assert.equal(r.credit, 15000)
  assert.match(r.message, /每日登录积分 \+15,000.*余额 274,144/)
  assert.ok(Number.isFinite(Date.parse(r.until)))
  assert.ok(logs.some((x) => /每日登录积分/.test(x.message)))
  const paths = calls.map((c) => c.url.replace(WEB, ""))
  assert.equal(paths[0], "/users")
  assert.equal(paths.filter((p) => p === "/referrals/statistics".replace("/referrals", "/teams/t1/referrals")).length, 2)
  assert.equal(paths.at(-1), "/teams/t1/credits")
})

test("checkin：今天已经领过、没有令牌、读不到累计数", async () => {
  const done = webApi({ gain: 0 })
  stub((url, init) => done.fetchImpl(url, init))
  const { hooks } = await make()
  const r = await hooks.auth.checkin(async () => withToken())
  assert.equal(r.outcome, "done")
  assert.match(r.message, /已经领过/)

  const unknown = webApi({ stats: false })
  stub((url, init) => unknown.fetchImpl(url, init))
  const r2 = await hooks.auth.checkin(async () => withToken())
  assert.equal(r2.outcome, "done")
  assert.match(r2.message, /无法确认/)

  const none = await hooks.auth.checkin(async () => auth)
  assert.equal(none.outcome, "inactive")
  assert.match(none.message, /只用了 API key.*重新登录/)

  const dead = webApi({ rejectToken: true })
  stub((url, init) => dead.fetchImpl(url, init))
  const r3 = await hooks.auth.checkin(async () => withToken())
  assert.equal(r3.outcome, "failed")
  assert.match(r3.message, /签到失败.*已失效/)
})

test("令牌过期后换新，并把新令牌写回 magpie 的登录信息", async () => {
  const api = webApi({ stale: true })
  const saved = []
  const calls = stub((url, init) => api.fetchImpl(url, init))
  const hooks = await OneMinPlugin({
    client: { app: { log: async () => {} }, auth: { set: async (opts) => saved.push(opts) } },
    magpie: { option: () => undefined, account: (id) => (id === PROVIDER ? "1min#abc123" : id) },
  })
  const getAuth = async () => ({ type: "api", key: "sk-1", metadata: { webToken: OLD, email: "someone@example.com" } })
  const u = await hooks.auth.usage(getAuth)
  assert.equal(u.windows[0].balance, 259144)
  assert.equal(saved.length, 1)
  assert.equal(saved[0].path.id, "1min#abc123")
  assert.deepEqual(saved[0].body, { type: "api", key: "sk-1", metadata: { webToken: TOKEN, email: "someone@example.com" } })
  // 同一次运行里再用到时，直接用换来的令牌，不再换新。
  await hooks.auth.checkin(getAuth)
  assert.equal(saved.length, 1)
  assert.equal(calls.filter((c) => c.url.endsWith("/auth/refresh")).length, 1)

  // 没有 magpie 的保存接口时，换来的令牌只在这一次运行里有效。
  const bare = await OneMinPlugin({})
  const bareApi = webApi({ stale: true })
  stub((url, init) => bareApi.fetchImpl(url, init))
  const r = await bare.auth.checkin(async () => ({ type: "api", key: "sk-2", metadata: { webToken: OLD } }))
  assert.equal(r.outcome, "claimed")
})

test("令牌换新：拿着账号的锁再写；别的进程已经换过时用它换来的", async () => {
  const OTHER = `${b64url({ alg: "HS256" })}.${b64url({ sub: "u1", exp: 1_900_100_000 })}.${b64url({ sig: "z" })}`
  const getAuth = async () => ({ type: "api", key: "sk-1", metadata: { webToken: OLD, email: "someone@example.com" } })

  // 另一个进程已经把令牌换好了：不再保存，直接用它换来的那个。
  const api1 = webApi({ stale: true })
  const seen1 = []
  const saved1 = []
  stub((url, init) => {
    if (init.headers["x-auth-token"]) seen1.push(init.headers["x-auth-token"])
    return api1.fetchImpl(url, init)
  })
  const h1 = await OneMinPlugin({
    client: {
      app: { log: async () => {} },
      auth: { set: async (opts) => saved1.push(opts), lock: async (_opts, fn) => fn({ type: "api", key: "sk-1", metadata: { webToken: OTHER, email: "someone@example.com" } }) },
    },
    magpie: { option: () => undefined, account: (id) => (id === PROVIDER ? "1min" : id) },
  })
  await h1.auth.usage(getAuth)
  await h1.auth.checkin(getAuth)
  assert.equal(saved1.length, 0)
  assert.ok(seen1.includes(`Bearer ${OTHER}`))

  // 锁里看到的还是旧令牌：以它为底，只把令牌换成新的。
  const api2 = webApi({ stale: true })
  const saved2 = []
  stub((url, init) => api2.fetchImpl(url, init))
  const h2 = await OneMinPlugin({
    client: {
      app: { log: async () => {} },
      auth: {
        set: async (opts) => saved2.push(opts),
        // magpie 里保存的内容比 getAuth 给的多了两项，保存时要留下它们。
        lock: async (_opts, fn) => fn({ type: "api", key: "sk-1", metadata: { webToken: OLD, email: "someone@example.com", note: "别丢" }, extra: 1 }),
      },
    },
    magpie: { option: () => undefined, account: () => "1min" },
  })
  await h2.auth.usage(getAuth)
  assert.equal(saved2.length, 1)
  assert.equal(saved2[0].path.id, "1min")
  assert.deepEqual(saved2[0].body, { type: "api", key: "sk-1", metadata: { webToken: TOKEN, email: "someone@example.com", note: "别丢" }, extra: 1 })

  // 旧版 magpie 的锁不运行传进去的函数：照旧直接保存。
  const api3 = webApi({ stale: true })
  const saved3 = []
  stub((url, init) => api3.fetchImpl(url, init))
  const h3 = await OneMinPlugin({
    client: { app: { log: async () => {} }, auth: { set: async (opts) => saved3.push(opts), lock: async () => ({ data: undefined }) } },
    magpie: { option: () => undefined, account: () => "1min" },
  })
  await h3.auth.usage(getAuth)
  assert.equal(saved3.length, 1)
  assert.equal(saved3[0].body.metadata.webToken, TOKEN)
})

test("loader.fetch：公开目录拿不到时，输出上限用快照里的", async () => {
  const calls = stub((url) => {
    if (url === `${BASE}/models`) return list("gpt-4o-mini")
    if (url === CATALOG) return json({ message: "down" }, 500)
    return json({ ok: true })
  })
  const { hooks } = await make()
  const models = await hooks.provider.models({ models: {} }, { auth })
  // 列出来的模型和发出去的请求用的是同一个上限。
  assert.equal(models["gpt-4o-mini"].limit.output, 16384)
  const l = await loader(hooks)
  await l.fetch(CHAT, post(ask("gpt-4o-mini", { max_tokens: 100000 })))
  assert.equal(JSON.parse(calls.at(-1).init.body).max_tokens, 16384)
})

test("卡片按钮：magpie 显示按钮时才列出来，点了就打开 1min.AI", async () => {
  const api = webApi()
  stub((url, init) => api.fetchImpl(url, init))
  // 旧版 magpie 和 OpenCode 没有 cardActions：不列按钮，其余照常。
  const old = await make()
  const u1 = await old.hooks.auth.usage(async () => withToken())
  assert.equal("actions" in u1, false)
  const none1 = await old.hooks.auth.usage(async () => auth)
  assert.equal("actions" in none1, false)

  const { hooks } = await make({}, { magpie: { cardActions: true } })
  const button = { id: "open-1min", label: "打开 1min.AI 的免费积分页", labels: expectLabels(), url: "https://app.1min.ai/free-credits" }
  function expectLabels() {
    return { "zh-TW": "開啟 1min.AI 的免費積分頁", ja: "1min.AI の無料クレジットページを開く", de: "Seite mit freien Credits bei 1min.AI öffnen" }
  }
  const u2 = await hooks.auth.usage(async () => withToken())
  assert.deepEqual(u2.actions, [button])
  assert.equal(u2.windows[0].balance, 259144)
  const none2 = await hooks.auth.usage(async () => auth)
  assert.deepEqual(none2.actions, [button])
  assert.equal(none2.signIn, "kept")
  assert.deepEqual(await hooks.auth.action(async () => withToken(), PROVIDER, { id: "open-1min" }), { url: "https://app.1min.ai/free-credits" })
  await assert.rejects(hooks.auth.action(async () => withToken(), PROVIDER, { id: "nope" }), /没有「nope」这个操作/)
})

test("工具 credits：读积分余额、套餐和累计领到的每日登录积分", async () => {
  const api = webApi()
  const calls = stub((url, init) => api.fetchImpl(url, init))
  const { hooks } = await make()
  const tool = hooks.tool.credits
  // 还没有见过带网页登录令牌的账号。
  const early = await tool.execute({}, {})
  assert.equal(early.ok, false)
  assert.match(early.error, /还没有读到/)

  await hooks.auth.usage(async () => withToken())
  const r = await tool.execute({}, {})
  assert.deepEqual(r, { ok: true, account: "someone@example.com", plan: "PRO", credit: 259144, dailyLoginCredit: 30000 })
  // 只读：没有访问签到用的那些接口，也没有换新令牌。
  assert.equal(api.visited(), false)
  assert.equal(calls.some((c) => c.url.endsWith("/auth/refresh")), false)
})

test("工具 credits：读不到时说明原因；多个账号时按账号列出", async () => {
  const dead = webApi({ revoked: true })
  stub((url, init) => dead.fetchImpl(url, init))
  const { hooks } = await make()
  await hooks.auth.usage(async () => withToken())
  const r = await hooks.tool.credits.execute({}, {})
  assert.equal(r.ok, false)
  assert.equal(r.account, "someone@example.com")
  assert.match(r.error, /又登录过/)

  const ok = webApi()
  stub((url, init) => ok.fetchImpl(url, init))
  const { hooks: h2 } = await make()
  const other = `${b64url({ alg: "HS256" })}.${b64url({ sub: "u2", exp: 1_900_000_200 })}.${b64url({ sig: "w" })}`
  await h2.auth.usage(async () => withToken("sk-1"))
  await h2.auth.usage(async () => ({ type: "api", key: "sk-2", metadata: { webToken: other, email: "two@example.com" } }))
  const both = await h2.tool.credits.execute({}, {})
  assert.deepEqual(
    both.accounts.map((a) => [a.ok, a.account, a.credit]),
    [
      [true, "someone@example.com", 259144],
      [true, "two@example.com", 259144],
    ],
  )
})
