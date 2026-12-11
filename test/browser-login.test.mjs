import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import { test } from "node:test"
import { KEYS_PAGE, LOGIN_URL, createCdp, findChrome, parseDebugPort, startBrowserLogin, tokenFromState, unexpired } from "../lib/browser-login.mjs"

const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url")
const jwt = (exp) => `${b64url({ alg: "HS256" })}.${b64url({ sub: "u1", exp, tokenVersion: 1 })}.${b64url({ sig: "x" })}`
const DAY = 86_400_000
const TOKEN = jwt(Math.floor((Date.now() + 6 * DAY) / 1000))
const STATE = JSON.stringify({ authentication: JSON.stringify({ currentUser: { token: TOKEN, email: "a@b.c" } }) })

test("parseDebugPort 从浏览器的输出里读出端口", () => {
  assert.equal(parseDebugPort("[1:2:3] DevTools listening on ws://127.0.0.1:43311/devtools/browser/abc-123\nmore"), 43311)
  assert.equal(parseDebugPort("nothing here"), null)
  assert.equal(parseDebugPort(undefined), null)
})

test("tokenFromState 读 persist:root 里的令牌", () => {
  assert.equal(tokenFromState(STATE), TOKEN)
  // authentication 是一段 JSON 字符串，测试里也允许直接是对象。
  assert.equal(tokenFromState(JSON.stringify({ authentication: { currentUser: { token: TOKEN } } })), TOKEN)
  assert.equal(tokenFromState("{}"), null)
  assert.equal(tokenFromState("not json"), null)
  assert.equal(tokenFromState(JSON.stringify({ authentication: "{}" })), null)
  // 不像令牌的内容不收。
  assert.equal(tokenFromState(JSON.stringify({ authentication: JSON.stringify({ currentUser: { token: "abc" } }) })), null)
})

test("unexpired 只认还没到期的令牌", () => {
  const now = Date.parse("2026-12-11T08:00:00Z")
  assert.equal(unexpired(jwt(Math.floor(now / 1000) + 3600), now), true)
  // 只剩不到 30 秒的不要：登录流程走完它可能已经过期。
  assert.equal(unexpired(jwt(Math.floor(now / 1000) + 10), now), false)
  assert.equal(unexpired(jwt(1), now), false)
  assert.equal(unexpired("not a token", now), false)
})

test("findChrome 找本机的浏览器", () => {
  const hit = (p) => p === "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
  assert.equal(findChrome({ platform: "win32", env: {}, exists: hit }), "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe")
  assert.equal(findChrome({ platform: "win32", env: {}, exists: () => false }), null)
  assert.equal(findChrome({ platform: "linux", env: { PATH: "/usr/bin:/usr/local/bin" }, exists: (p) => p === "/usr/local/bin/chromium" }), "/usr/local/bin/chromium")
  assert.equal(findChrome({ platform: "linux", env: { PATH: "" }, exists: () => true }), null)
  // 指定了路径就用它；指定的文件不存在时不算找到。
  assert.equal(findChrome({ platform: "linux", env: { ONEMIN_CHROME_PATH: "/opt/brave" }, exists: () => true }), "/opt/brave")
  assert.equal(findChrome({ platform: "linux", env: { ONEMIN_CHROME_PATH: "/opt/brave" }, exists: () => false }), null)
})

test("createCdp 等待对应的回答", async () => {
  const make = () => {
    const l = {}
    const sent = []
    return {
      sent,
      addEventListener: (t, f) => (l[t] ??= []).push(f),
      send: (text) => {
        const msg = JSON.parse(text)
        sent.push(msg)
        queueMicrotask(() => l.message.forEach((f) => f({ data: JSON.stringify({ id: msg.id, ...msg.params.reply }) })))
      },
      emit: (t) => l[t]?.forEach((f) => f()),
    }
  }
  const ok = make()
  const call = createCdp(ok)
  assert.deepEqual(await call("Runtime.evaluate", { expression: "1", reply: { result: { value: 1 } } }), { value: 1 })
  assert.equal(ok.sent[0].method, "Runtime.evaluate")
  assert.equal(ok.sent[0].params.expression, "1")

  const bad = make()
  await assert.rejects(createCdp(bad)("X.y", { reply: { error: { message: "nope" } } }), /nope/)

  const slow = { addEventListener() {}, send() {} }
  await assert.rejects(createCdp(slow)("X.y", {}, 20), /超时/)

  const cut = make()
  const cutCall = createCdp(cut)
  const pending = cutCall("X.y", { reply: { result: {} } })
  cut.emit("close")
  await assert.rejects(pending, /已断开/)
})

// ---- 整个流程：假的浏览器、假的调试协议连接和可以拨动的时钟 ----

function fakeBrowser({ values = [], onNavigate } = {}) {
  const child = new EventEmitter()
  child.pid = 4242
  child.stderr = new EventEmitter()
  child.killed = false
  child.kill = () => {
    child.killed = true
  }
  const navigated = []
  class FakeSocket {
    constructor(url) {
      this.url = url
      this.readyState = 0
      this.l = {}
      this.sent = []
      queueMicrotask(() => {
        this.readyState = 1
        this.l.open?.forEach((f) => f())
      })
    }
    addEventListener(t, f) {
      ;(this.l[t] ??= []).push(f)
    }
    close() {
      this.readyState = 3
    }
    send(text) {
      const msg = JSON.parse(text)
      this.sent.push(msg.method)
      let result = {}
      if (msg.method === "Runtime.evaluate") {
        // expression 必须就是那一段读令牌的脚本。
        assert.match(msg.params.expression, /indexedDB\.open\("ai"\)/)
        assert.equal(msg.params.awaitPromise, true)
        result = { result: { type: "string", value: values.length > 1 ? values.shift() : values[0] ?? "" } }
      }
      if (msg.method === "Page.navigate") {
        navigated.push(msg.params.url)
        onNavigate?.(msg.params.url)
      }
      const id = msg.id
      queueMicrotask(() => this.readyState === 1 && this.l.message?.forEach((f) => f({ data: JSON.stringify({ id, result }) })))
    }
  }
  return { child, FakeSocket, navigated }
}

function harness({ values, onNavigate, spawnError, tick = 0 } = {}) {
  const b = fakeBrowser({ values, onNavigate })
  let clock = Date.now()
  const log = []
  const stopped = []
  const removed = []
  const deps = {
    spawn: (exe, args) => {
      if (spawnError) throw spawnError
      b.spawned = { exe, args }
      setImmediate(() => b.child.stderr.emit("data", "DevTools listening on ws://127.0.0.1:4333/devtools/browser/abc\n"))
      return b.child
    },
    stop: (child) => stopped.push(child),
    WebSocket: b.FakeSocket,
    fetch: async (url) => ({ json: async () => (String(url).endsWith("/json/list") ? [{ type: "page", url: "https://app.1min.ai/", webSocketDebuggerUrl: "ws://page" }] : []) }),
    mkdtemp: (prefix) => `${prefix}xyz`,
    rm: (dir) => removed.push(dir),
    tmpdir: () => "/tmp",
    now: () => clock,
    sleep: async (ms) => {
      clock += ms
      // tick 大于 0 时每一轮真的等一会儿，用来在登录过程中插入别的动作。
      if (tick) await new Promise((r) => setTimeout(r, tick))
    },
    exists: () => true,
  }
  const run = (opts = {}) => startBrowserLogin({ timeoutMs: 60_000, log: (m) => log.push(m), ...opts, deps })
  return { run, b, log, stopped, removed, advance: (ms) => (clock += ms) }
}

test("浏览器登录：登录后读出令牌和 API key", async () => {
  const h = harness({ values: ["", "", TOKEN] })
  const given = []
  const r = await h.run({ accept: async (token) => (given.push(token), "k1") })
  assert.deepEqual(r, { ok: true, token: TOKEN, key: "k1" })
  assert.deepEqual(given, [TOKEN])
  // 用临时 profile 打开登录页，不碰用户平时的浏览器配置。
  assert.match(h.b.spawned.args.join(" "), /--user-data-dir=\/tmp\/onemin-login-xyz/)
  assert.equal(h.b.spawned.args.at(-1), LOGIN_URL)
  assert.match(h.b.spawned.args.join(" "), /--remote-debugging-port=0/)
  assert.equal(h.log.length, 1)
  // 用完就关掉浏览器、删掉临时 profile。
  assert.deepEqual(h.stopped, [h.b.child])
  assert.deepEqual(h.removed, ["/tmp/onemin-login-xyz"])
})

test("浏览器登录：账号里没有 API key 时，把浏览器带到创建 key 的页面继续等", async () => {
  let navigatedTo = ""
  const h = harness({ values: [TOKEN], onNavigate: (url) => (navigatedTo = url) })
  let reads = 0
  const r = await h.run({
    accept: async () => (++reads <= 2 ? null : "created-later"),
  })
  assert.deepEqual(r, { ok: true, token: TOKEN, key: "created-later" })
  assert.equal(navigatedTo, KEYS_PAGE)
  assert.equal(h.log.length, 2)
  assert.match(h.log[1], /还没有 API key/)
})

test("浏览器登录：只取令牌时不需要 accept", async () => {
  const h = harness({ values: [TOKEN] })
  assert.deepEqual(await h.run(), { ok: true, token: TOKEN })
})

test("浏览器登录：一直没有登录就超时", async () => {
  const h = harness({ values: [""] })
  const r = await h.run({ accept: async () => "k1" })
  assert.equal(r.ok, false)
  assert.match(r.error, /超时.*1 分钟内没有完成登录/)
  assert.deepEqual(h.removed, ["/tmp/onemin-login-xyz"])
})

test("浏览器登录：已经过期的令牌不算登录成功", async () => {
  const h = harness({ values: [jwt(1)] })
  const r = await h.run()
  assert.equal(r.ok, false)
  assert.match(r.error, /超时/)
})

test("浏览器登录：用户取消、浏览器被关、找不到浏览器", async () => {
  const h1 = harness({ values: [""], tick: 5 })
  const ctl = new AbortController()
  const p = h1.run({ signal: ctl.signal })
  await new Promise((r) => setTimeout(r, 30))
  ctl.abort()
  const r1 = await p
  assert.equal(r1.ok, false)
  assert.match(r1.error, /已取消/)
  assert.deepEqual(h1.removed, ["/tmp/onemin-login-xyz"])

  const h2 = harness({ values: [""], tick: 5 })
  const p2 = h2.run()
  await new Promise((r) => setTimeout(r, 30))
  h2.b.child.emit("exit", 0)
  const r2 = await p2
  assert.equal(r2.ok, false)
  assert.match(r2.error, /被关闭/)

  const r3 = await startBrowserLogin({ deps: { exists: () => false, sleep: async () => {} } })
  assert.equal(r3.ok, false)
  assert.match(r3.error, /没有找到 Chrome 或 Edge/)

  const h4 = harness({ values: [TOKEN], spawnError: new Error("spawn ENOENT") })
  const r4 = await h4.run()
  assert.equal(r4.ok, false)
  assert.match(r4.error, /ENOENT/)
  assert.deepEqual(h4.removed, ["/tmp/onemin-login-xyz"])
})

test("浏览器登录：浏览器没有写出调试端口", async () => {
  const b = fakeBrowser({ values: [TOKEN] })
  const child = b.child
  const r = await startBrowserLogin({
    timeoutMs: 1000,
    deps: { spawn: () => child, stop: () => {}, WebSocket: b.FakeSocket, mkdtemp: () => "/tmp/p", rm: () => {}, exists: () => true, sleep: async () => {} },
  })
  assert.equal(r.ok, false)
  assert.match(r.error, /连不上浏览器/)
})
