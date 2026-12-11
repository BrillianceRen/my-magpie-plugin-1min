import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import path from "node:path"
import { test } from "node:test"
import { KEYS_PAGE, LOGIN_URL, findChrome, indexedDbDirs, startBrowserLogin, tokensIn, unexpired } from "../lib/browser-login.mjs"

const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url")
const jwt = (sub = "u1", exp = Math.floor(Date.now() / 1000) + 6 * 86_400) => `${b64url({ alg: "HS256" })}.${b64url({ sub, exp, tokenVersion: 1 })}.${b64url({ sig: "x" })}`
const TOKEN = jwt()

test("unexpired 只认还没到期的令牌", () => {
  const now = Date.parse("2026-12-11T08:00:00Z")
  assert.equal(unexpired(jwt("u1", Math.floor(now / 1000) + 3600), now), true)
  // 只剩不到 30 秒的不要：登录流程走完它可能已经过期。
  assert.equal(unexpired(jwt("u1", Math.floor(now / 1000) + 10), now), false)
  assert.equal(unexpired(jwt("u1", 1), now), false)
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

test("tokensIn 找出文件里所有像令牌的字符串", () => {
  const other = jwt("u2")
  const text = `before ${TOKEN} middle ${other} after ${TOKEN} tail eyJabc.eyJdef.ghijk`
  // 一个字符占一个字节。
  assert.deepEqual(tokensIn(Buffer.from(text, "latin1")).sort(), [TOKEN, other].sort())
  // 一个字符占两个字节（浏览器存放文字的另一种方式）。
  // 令牌在文件里是夹在引号中间的（它是一段 JSON 里的一个值）。
  assert.deepEqual(tokensIn(Buffer.from(`x"${other}"y`, "utf16le")), [other])
  assert.deepEqual(tokensIn(Buffer.from(`{"a":"${TOKEN}"}`, "utf16le")), [TOKEN])
  // 不像令牌的内容不收。
  assert.deepEqual(tokensIn(Buffer.from("only one part: eyJ" + "x".repeat(60))), [])
  assert.deepEqual(tokensIn(Buffer.alloc(0)), [])
  assert.deepEqual(tokensIn(Buffer.from("plain text without anything")), [])
  // 中间被别的字节打断的不算。
  const broken = Buffer.concat([Buffer.from(TOKEN.slice(0, 50), "latin1"), Buffer.from([0xff, 0xfe]), Buffer.from(TOKEN.slice(50), "latin1")])
  assert.deepEqual(tokensIn(broken), [])
})

test("indexedDbDirs 只找 app.1min.ai 的网页存储", async () => {
  const origin = "https_app.1min.ai_0.indexeddb.leveldb"
  const dirs = new Set(["/p/Default/IndexedDB", `/p/Default/IndexedDB/${origin}`, "/p/Default/IndexedDB/https_accounts.google.com_0.indexeddb.leveldb", "/p/Default", "/p/Cache", "/p/Profile 1", "/p/Profile 1/IndexedDB", `/p/Profile 1/IndexedDB/${origin}`])
  const join = path.join
  const list = (p) => {
    const out = []
    for (const d of dirs) if (path.dirname(d) === p) out.push({ name: path.basename(d), isDirectory: () => true })
    for (const f of ["/p/Local State"]) if (path.dirname(f) === p) out.push({ name: path.basename(f), isDirectory: () => false })
    return out
  }
  assert.deepEqual(await indexedDbDirs("/p", { readdir: async (p) => list(p), join }), [`/p/Default/IndexedDB/${origin}`, `/p/Profile 1/IndexedDB/${origin}`])
  // 还没有这个网站的存储，或者配置目录还不存在。
  assert.deepEqual(await indexedDbDirs("/p", { readdir: async () => [{ name: "Default", isDirectory: () => true }], join }), [])
  assert.deepEqual(await indexedDbDirs("/missing", { readdir: async () => { throw new Error("ENOENT") } }), [])
})

// ---- 整个流程：假的浏览器、假的文件和可以拨动的时钟 ----

const PROFILE = "/tmp/onemin-login-xyz"
const STORE = `${PROFILE}/Default/IndexedDB/https_app.1min.ai_0.indexeddb.leveldb`

function fakeDisk() {
  const files = new Map()
  const dirs = new Set()
  const locked = new Set()
  const track = (p) => {
    let d = path.dirname(p)
    while (d !== "/" && !dirs.has(d)) {
      dirs.add(d)
      d = path.dirname(d)
    }
  }
  track(`${PROFILE}/Default/IndexedDB`)
  return {
    files,
    locked,
    put: (name, data) => {
      const p = path.join(STORE, name)
      files.set(p, Buffer.isBuffer(data) ? data : Buffer.from(data, "latin1"))
      track(p)
    },
    take: (name) => files.delete(path.join(STORE, name)),
    readdir: async (p) => {
      const out = []
      for (const d of dirs) if (path.dirname(d) === p) out.push({ name: path.basename(d), isDirectory: () => true, isFile: () => false })
      for (const f of files.keys()) if (path.dirname(f) === p) out.push({ name: path.basename(f), isDirectory: () => false, isFile: () => true })
      if (!dirs.has(p) && out.length === 0) throw new Error("ENOENT")
      return out
    },
    readFile: async (p) => {
      if (locked.has(p)) throw new Error("EBUSY")
      if (!files.has(p)) throw new Error("ENOENT")
      return files.get(p)
    },
  }
}

function harness({ spawnError, tick = 0 } = {}) {
  const disk = fakeDisk()
  const child = new EventEmitter()
  child.pid = 4242
  child.killed = false
  child.kill = () => {
    child.killed = true
  }
  const spawns = []
  const log = []
  const removed = []
  let clock = Date.now()
  let sleeps = 0
  const deps = {
    spawn: (exe, args) => {
      if (spawnError) throw spawnError
      spawns.push(args)
      return child
    },
    stop: (c) => {
      if (c) c.killed = true
    },
    mkdtemp: (prefix) => `${prefix}xyz`,
    rm: (dir) => removed.push(dir),
    tmpdir: () => "/tmp",
    now: () => clock,
    exists: () => true,
    readdir: disk.readdir,
    readFile: disk.readFile,
    sleep: async (ms) => {
      clock += ms
      sleeps++
      // 每一轮都真的让出一次执行权，测试可以在这中间写入文件或在浏览器上做别的动作；
      // tick 大于 0 时再多等一会儿。
      await new Promise((r) => setTimeout(r, tick))
    },
  }
  const run = (opts = {}) => startBrowserLogin({ timeoutMs: 60_000, log: (m) => log.push(m), ...opts, deps })
  return { run, disk, child, spawns, log, removed, sleeps: () => sleeps }
}

test("浏览器登录：登录后从临时配置里读出令牌和 API key", async () => {
  const h = harness()
  const given = []
  const accept = async (token) => (given.push(token), "k1")
  const done = h.run({ accept })
  await new Promise((r) => setImmediate(r))
  await new Promise((r) => setImmediate(r))
  h.disk.put("000003.log", `junk ${TOKEN} junk`)
  const r = await done
  assert.deepEqual(r, { ok: true, token: TOKEN, key: "k1" })
  assert.ok(given.every((t) => t === TOKEN))
  // 启动的是一个普通的浏览器窗口：只带临时配置目录和登录页，没有任何调试或自动化参数。
  const args = h.spawns[0].join(" ")
  assert.match(args, /--user-data-dir=\/tmp\/onemin-login-xyz/)
  assert.equal(h.spawns[0].at(-1), LOGIN_URL)
  assert.doesNotMatch(args, /remote-debugging|enable-automation|headless|disable-blink-features/)
  assert.equal(h.log.length, 1)
  assert.equal(h.spawns.length, 1)
  // 用完就关掉浏览器、删掉临时配置。
  assert.equal(h.child.killed, true)
  assert.deepEqual(h.removed, [PROFILE])
})

test("浏览器登录：文字占两个字节的文件里也读得到；账号里没有 API key 时打开创建 key 的页面", async () => {
  const h = harness()
  let reads = 0
  const done = h.run({ accept: async () => (++reads <= 2 ? null : "created-later") })
  await new Promise((r) => setImmediate(r))
  h.disk.put("000005.ldb", Buffer.from(`x"${TOKEN}"y`, "utf16le"))
  const r = await done
  assert.deepEqual(r, { ok: true, token: TOKEN, key: "created-later" })
  assert.equal(h.spawns.length, 2)
  // 第二次启动用的是同一个配置目录：浏览器会在原来的窗口里再开一个标签页。
  assert.match(h.spawns[1].join(" "), /--user-data-dir=\/tmp\/onemin-login-xyz/)
  assert.equal(h.spawns[1].at(-1), KEYS_PAGE)
  assert.equal(h.log.length, 2)
  assert.match(h.log[1], /还没有 API key/)
})

test("浏览器登录：只取令牌时不需要 accept；已经过期或不被接受的令牌都不算", async () => {
  const h1 = harness()
  const done1 = h1.run()
  await new Promise((r) => setImmediate(r))
  h1.disk.put("000003.log", `a ${jwt("u9", 1)} b ${TOKEN} c`)
  assert.deepEqual(await done1, { ok: true, token: TOKEN })

  // 第一份令牌已经失效（accept 抛出错误），之后出现的第二份才有效。
  const h2 = harness()
  const stale = jwt("u3")
  const good = jwt("u4")
  const seen = []
  const done2 = h2.run({
    accept: async (token) => {
      seen.push(token)
      if (token === stale) throw Object.assign(new Error("令牌已失效"), { status: 401 })
      return "k2"
    },
  })
  await new Promise((r) => setImmediate(r))
  h2.disk.put("000003.log", stale)
  await new Promise((r) => setImmediate(r))
  await new Promise((r) => setImmediate(r))
  h2.disk.put("000004.log", good)
  const r2 = await done2
  assert.deepEqual(r2, { ok: true, token: good, key: "k2" })
  // 不被接受的那份只问了一次，原因写进了日志，日志里没有令牌本身。
  assert.deepEqual(seen, [stale, good])
  assert.ok(h2.log.some((m) => /不被 1min 接受.*令牌已失效/.test(m)))
  assert.equal(h2.log.some((m) => m.includes(stale) || m.includes(good)), false)
})

test("浏览器登录：浏览器开着时文件被占用，关掉之后读得到", async () => {
  const h = harness({ tick: 2 })
  const done = h.run({ accept: async () => "k1" })
  await new Promise((r) => setTimeout(r, 10))
  h.disk.put("000003.log", TOKEN)
  h.disk.locked.add(path.join(STORE, "000003.log"))
  await new Promise((r) => setTimeout(r, 20))
  h.disk.locked.clear()
  h.child.emit("exit", 0)
  const r = await done
  assert.deepEqual(r, { ok: true, token: TOKEN, key: "k1" })
})

test("浏览器登录：超时、用户取消、浏览器被关、找不到浏览器", async () => {
  const h1 = harness()
  const r1 = await h1.run({ accept: async () => "k1" })
  assert.equal(r1.ok, false)
  assert.match(r1.error, /超时.*1 分钟内没有完成登录/)
  assert.deepEqual(h1.removed, [PROFILE])

  const h2 = harness({ tick: 5 })
  const ctl = new AbortController()
  const p2 = h2.run({ signal: ctl.signal })
  await new Promise((r) => setTimeout(r, 30))
  ctl.abort()
  const r2 = await p2
  assert.equal(r2.ok, false)
  assert.match(r2.error, /已取消/)

  const h3 = harness({ tick: 5 })
  const p3 = h3.run()
  await new Promise((r) => setTimeout(r, 30))
  h3.child.emit("exit", 0)
  const r3 = await p3
  assert.equal(r3.ok, false)
  assert.match(r3.error, /被关闭/)
  assert.deepEqual(h3.removed, [PROFILE])

  const r4 = await startBrowserLogin({ deps: { exists: () => false, sleep: async () => {} } })
  assert.equal(r4.ok, false)
  assert.match(r4.error, /没有找到 Chrome 或 Edge/)

  const h5 = harness({ spawnError: new Error("spawn ENOENT") })
  const r5 = await h5.run()
  assert.equal(r5.ok, false)
  assert.match(r5.error, /ENOENT/)
  assert.deepEqual(h5.removed, [PROFILE])
})
