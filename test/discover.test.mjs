import assert from "node:assert/strict"
import { test } from "node:test"
import { CATALOG_TTL, LIST_TTL, createDiscovery, deadline, fingerprint } from "../lib/discover.mjs"
import { BASE, CATALOG } from "../lib/models.mjs"

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const list = (...ids) => json({ object: "list", data: ids.map((id) => ({ id, object: "model", created: 1, owned_by: "x" })) })
const catalog = () => json({ models: [{ modelId: "gpt-4.1", name: "GPT-4.1 - OpenAI", creditMetadata: { CONTEXT: 1047576, MAX_OUTPUT_TOKEN: 32768 }, billingPolicy: {} }], total: 1 })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function harness(handler) {
  const calls = []
  let clock = 1_000_000
  const fetchImpl = async (url, init) => {
    calls.push({ url, init })
    return handler(url, init)
  }
  return { calls, d: createDiscovery({ fetchImpl, now: () => clock }), tick: (ms) => (clock += ms) }
}

test("list 带 Bearer 取模型列表", async () => {
  const { d, calls } = harness((url) => (url === `${BASE}/models` ? list("gpt-4.1", "qwen-plus") : json({}, 404)))
  assert.deepEqual(await d.list("sk-test"), ["gpt-4.1", "qwen-plus"])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, `${BASE}/models`)
  assert.equal(calls[0].init.headers.authorization, "Bearer sk-test")
  assert.ok(calls[0].init.signal instanceof AbortSignal)
})

test("list 缓存十分钟；refresh 和换 key 都会重新取", async () => {
  const { d, calls, tick } = harness(() => list("gpt-4.1"))
  await d.list("a")
  await d.list("a")
  assert.equal(calls.length, 1)
  tick(LIST_TTL - 1)
  await d.list("a")
  assert.equal(calls.length, 1)
  tick(2)
  await d.list("a")
  assert.equal(calls.length, 2)
  await d.list("a", { refresh: true })
  assert.equal(calls.length, 3)
  await d.list("b")
  assert.equal(calls.length, 4)
  assert.equal(calls[3].init.headers.authorization, "Bearer b")
})

test("list 失败不写缓存；401 带 signIn，别的错误不带", async () => {
  let status = 401
  const { d, calls } = harness(() => (status === 200 ? list("gpt-4.1") : json({ error: { code: "missing_api_key" } }, status)))
  await assert.rejects(d.list("a"), (e) => e.signIn === "expired" && /重新登录/.test(e.message))
  status = 500
  await assert.rejects(d.list("a"), (e) => !("signIn" in e) && /HTTP 500/.test(e.message))
  assert.equal(d.last("a"), null)
  status = 200
  assert.deepEqual(await d.list("a"), ["gpt-4.1"])
  assert.equal(calls.length, 3)
})

test("list 遇到坏回答或断网时抛出", async () => {
  const bad = harness(() => json({ object: "list" }))
  await assert.rejects(bad.d.list("a"), /data/)
  const down = harness(() => Promise.reject(new Error("ECONNRESET")))
  await assert.rejects(down.d.list("a"), /ECONNRESET/)
})

test("loadCatalog 取公开目录，缓存一小时", async () => {
  const { d, calls, tick } = harness((url) => (url === CATALOG ? catalog() : json({}, 404)))
  const map = await d.loadCatalog()
  assert.equal(map.get("gpt-4.1").context, 1047576)
  assert.equal(d.info("gpt-4.1").name, "GPT-4.1")
  assert.equal(d.info("gpt-5.5"), null)
  await d.loadCatalog()
  assert.equal(calls.length, 1)
  tick(CATALOG_TTL - 1)
  await d.loadCatalog()
  assert.equal(calls.length, 1)
  tick(2)
  await d.loadCatalog()
  assert.equal(calls.length, 2)
  await d.loadCatalog({ refresh: true })
  assert.equal(calls.length, 3)
  assert.equal(calls[0].init.headers.authorization, undefined)
  assert.equal(d.catalog().get("gpt-4.1").output, 32768)
})

test("loadCatalog 连不上不算失败：先用上一次的，没有就 null", async () => {
  let ok = false
  const { d, calls } = harness((url) => {
    if (url !== CATALOG) return json({}, 404)
    if (!ok) throw new Error("offline")
    return catalog()
  })
  assert.equal(await d.loadCatalog(), null)
  assert.equal(d.catalog(), null)
  ok = true
  await d.loadCatalog()
  ok = false
  const again = await d.loadCatalog({ refresh: true })
  assert.equal(again.get("gpt-4.1").context, 1047576)
  assert.equal(calls.length, 3)
})

test("last 是这把 key 上一次成功拿到的列表", async () => {
  let fail = false
  const { d } = harness(() => {
    if (fail) return json({}, 503)
    return list("gpt-4.1")
  })
  assert.equal(d.last("a"), null)
  await d.list("a")
  assert.deepEqual(d.last("a"), ["gpt-4.1"])
  assert.equal(d.last("b"), null)
  fail = true
  await assert.rejects(d.list("a", { refresh: true }))
  assert.deepEqual(d.last("a"), ["gpt-4.1"])
})

test("fingerprint 是 key 的指纹，不含 key 本身", () => {
  const f = fingerprint("sk-secret")
  assert.match(f, /^[0-9a-f]{16}$/)
  assert.equal(fingerprint("sk-secret"), f)
  assert.notEqual(fingerprint("sk-secreT"), f)
  assert.equal(f.includes("secret"), false)
})

test("deadline 到点放弃，并跟随调用方的 signal", async () => {
  const short = deadline(undefined, 10)
  await sleep(40)
  assert.equal(short.signal.aborted, true)
  assert.match(String(short.signal.reason?.message), /10 毫秒/)

  const cleared = deadline(undefined, 10)
  cleared.clear()
  await sleep(40)
  assert.equal(cleared.signal.aborted, false)

  const ctl = new AbortController()
  const followed = deadline(ctl.signal, 60_000)
  ctl.abort(new Error("调用方放弃"))
  assert.equal(followed.signal.aborted, true)
  assert.equal(followed.signal.reason.message, "调用方放弃")
  followed.clear()

  const already = deadline(AbortSignal.abort(new Error("已经放弃")), 60_000)
  assert.equal(already.signal.aborted, true)
  already.clear()
})
