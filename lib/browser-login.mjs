// 浏览器登录：拉起一个临时 profile 的浏览器，用户在里面登录 1min.AI，
// 插件从页面的 IndexedDB 里读出网页登录令牌，再用令牌读出账号的 API key。
//
// 1min 的登录要过验证码（或走第三方登录），插件不能替用户登录，所以由用户在弹出的窗口里完成。
// 网页版把登录状态存在 IndexedDB 里（2026-12-11 实测）：数据库 ai、表 keyvaluepairs、键 persist:root。
// 那个值是一段 JSON，其中的 authentication 是又一段 JSON 字符串，里面的 currentUser.token 是令牌。
//
// 做法参考了 magpie-teleagent-login（MIT, goodtome）的 lib/login.mjs：
// 用 --remote-debugging-port=0 启动浏览器（0 表示随机端口，浏览器把它写进标准错误输出），
// 通过调试协议在页面里执行脚本。临时 profile 用完即删，不碰用户平时的浏览器配置。
import { spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { tokenOf } from "./account.mjs"

export const APP = "https://app.1min.ai"
export const LOGIN_URL = `${APP}/`
// 账号里一把 API key 都没有时，把浏览器带到这里，让用户创建一把。
export const KEYS_PAGE = `${APP}/api`
export const LOGIN_TIMEOUT = 5 * 60 * 1000
const POLL_MS = 1500

// READ_TOKEN_SCRIPT 在 app.1min.ai 的页面里执行，返回登录令牌；没有登录时返回空字符串。
// 它只读 IndexedDB，不读页面的其他内容。
export const READ_TOKEN_SCRIPT = `(async () => {
  const open = () => new Promise((ok, no) => { const r = indexedDB.open("ai"); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error) })
  let db
  try { db = await open() } catch { return "" }
  try {
    if (![...db.objectStoreNames].includes("keyvaluepairs")) return ""
    const raw = await new Promise((ok, no) => {
      const g = db.transaction("keyvaluepairs", "readonly").objectStore("keyvaluepairs").get("persist:root")
      g.onsuccess = () => ok(g.result)
      g.onerror = () => no(g.error)
    })
    if (typeof raw !== "string") return ""
    const auth = JSON.parse(raw).authentication
    const a = typeof auth === "string" ? JSON.parse(auth) : auth
    return (a && a.currentUser && typeof a.currentUser.token === "string") ? a.currentUser.token : ""
  } catch { return "" } finally { db.close() }
})()`

// tokenFromState 和上面的脚本做同样的事：从 persist:root 的内容里取出令牌。测试和调试用。
export function tokenFromState(raw) {
  try {
    const auth = JSON.parse(raw).authentication
    const a = typeof auth === "string" ? JSON.parse(auth) : auth
    return tokenOf(a?.currentUser?.token)
  } catch {
    return null
  }
}

// unexpired 说明一个令牌现在还有没有效（只看到期时间，1min 是否撤销了它要问过才知道）。
export function unexpired(token, now = Date.now()) {
  try {
    const p = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"))
    return typeof p.exp === "number" && p.exp * 1000 > now + 30_000
  } catch {
    return false
  }
}

const WIN = [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
]
const MAC = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
]
const LINUX = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge"]

// findChrome 找本机的 Chrome、Edge、Brave 或 Chromium。可以用环境变量 ONEMIN_CHROME_PATH 指定。
export function findChrome({ env = process.env, platform = process.platform, exists = (p) => fs.existsSync(p) } = {}) {
  const fromEnv = String(env.ONEMIN_CHROME_PATH ?? "").trim()
  if (fromEnv) return exists(fromEnv) ? fromEnv : null
  let candidates = []
  if (platform === "win32") {
    const local = String(env.LOCALAPPDATA ?? "").trim()
    if (local) candidates.push(path.join(local, "Google", "Chrome", "Application", "chrome.exe"), path.join(local, "Microsoft", "Edge", "Application", "msedge.exe"))
    candidates.push(...WIN)
  } else if (platform === "darwin") {
    candidates.push(...MAC)
  } else {
    // Linux 和类 Unix：在 PATH 的每个目录里找。
    for (const dir of String(env.PATH ?? "").split(":").filter(Boolean)) for (const name of LINUX) candidates.push(path.join(dir, name))
  }
  return candidates.find((p) => exists(p)) ?? null
}

// parseDebugPort 从浏览器的标准错误输出里读出调试端口。
export function parseDebugPort(text) {
  const m = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(String(text))
  return m ? Number(m[1]) : null
}

// createCdp 把一条调试协议的连接变成可以调用命令的函数。每次调用等待对应的回答。
export function createCdp(ws) {
  let next = 0
  const pending = new Map()
  const settle = (msg) => {
    const p = pending.get(msg?.id)
    if (!p) return
    pending.delete(msg.id)
    if (msg.error) p.reject(new Error(msg.error.message || "调试协议返回了错误"))
    else p.resolve(msg.result)
  }
  const drop = () => {
    for (const p of pending.values()) p.reject(new Error("调试协议的连接已断开"))
    pending.clear()
  }
  if (typeof ws.addEventListener === "function") {
    ws.addEventListener("message", (ev) => {
      try {
        settle(JSON.parse(typeof ev.data === "string" ? ev.data : String(ev.data)))
      } catch {
        // 不是 JSON 的消息不理。
      }
    })
    ws.addEventListener("close", drop)
    ws.addEventListener("error", drop)
  }
  return (method, params = {}, timeoutMs = 15_000) =>
    new Promise((resolve, reject) => {
      const id = ++next
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`调试协议的 ${method} 超时`))
      }, timeoutMs)
      pending.set(id, {
        resolve: (v) => (clearTimeout(timer), resolve(v)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      })
      try {
        ws.send(JSON.stringify({ id, method, params }))
      } catch (e) {
        clearTimeout(timer)
        pending.delete(id)
        reject(e)
      }
    })
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function defaultSpawn(exe, args) {
  return spawn(exe, args, { stdio: ["ignore", "ignore", "pipe"], windowsHide: false })
}

// stop 关闭浏览器。Windows 上浏览器会留下几个子进程，连同它们一起结束。
function defaultStop(child) {
  try {
    child?.kill()
  } catch {
    // 已经退出了。
  }
  if (process.platform === "win32" && Number.isInteger(child?.pid)) {
    try {
      spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", timeout: 10_000 })
    } catch {
      // 结束不了也没关系：临时 profile 删不掉时留着，下次启动会用新的目录。
    }
  }
}

// readDebugPort 等浏览器把调试端口写出来。
function readDebugPort(child, timeoutMs) {
  return new Promise((resolve) => {
    let buf = ""
    let done = false
    const timer = setTimeout(() => finish(null), timeoutMs)
    const finish = (value) => {
      if (done) return
      done = true
      clearTimeout(timer)
      child.stderr?.removeListener?.("data", onData)
      resolve(value)
    }
    const onData = (chunk) => {
      buf += chunk.toString()
      const port = parseDebugPort(buf)
      if (port) finish(port)
    }
    child.stderr?.on?.("data", onData)
    child.once?.("exit", () => finish(null))
  })
}

// connect 找到 app.1min.ai 所在的标签页，接上它的调试连接。
async function connect(port, deps) {
  const res = await deps.fetch(`http://127.0.0.1:${port}/json/list`, { cache: "no-store" })
  const targets = await res.json()
  const pages = (Array.isArray(targets) ? targets : []).filter((t) => t?.type === "page" && typeof t.webSocketDebuggerUrl === "string")
  const page = pages.find((t) => String(t.url).startsWith(APP)) ?? pages[0]
  if (!page) throw new Error("浏览器里没有打开的页面")
  const ws = new deps.WebSocket(page.webSocketDebuggerUrl)
  await new Promise((ok, no) => {
    const timer = setTimeout(() => no(new Error("连接浏览器超时")), 10_000)
    ws.addEventListener("open", () => (clearTimeout(timer), ok()), { once: true })
    ws.addEventListener("error", () => (clearTimeout(timer), no(new Error("连接浏览器失败"))), { once: true })
  })
  return { ws, call: createCdp(ws) }
}

/**
 * startBrowserLogin 拉起浏览器，等用户登录，读出令牌和 API key。
 *
 * @param {object} [opts]
 * @param {string} [opts.chromePath] 浏览器的可执行文件；不填时自动查找
 * @param {number} [opts.timeoutMs] 一共等多久，默认 5 分钟
 * @param {(token: string) => Promise<string|null>} [opts.accept] 拿到令牌后用它读出 API key；
 *   返回 null 表示账号里还没有 key，这时把浏览器带到创建 key 的页面继续等
 * @param {AbortSignal} [opts.signal] 用户取消登录
 * @param {(message: string) => void} [opts.log] 进度
 * @param {object} [opts.deps] 测试时替换掉的部分：spawn、stop、WebSocket、fetch、mkdtemp、rm、tmpdir、now、sleep
 * @returns {Promise<{ok: boolean, token?: string, key?: string, error?: string}>}
 */
export async function startBrowserLogin(opts = {}) {
  const deps = {
    spawn: defaultSpawn,
    stop: defaultStop,
    WebSocket: globalThis.WebSocket,
    fetch: (url, init) => fetch(url, init),
    mkdtemp: (prefix) => fs.mkdtempSync(prefix),
    rm: (dir) => fs.rmSync(dir, { recursive: true, force: true }),
    tmpdir: () => os.tmpdir(),
    now: () => Date.now(),
    exists: (p) => fs.existsSync(p),
    sleep,
    ...opts.deps,
  }
  const timeoutMs = opts.timeoutMs ?? LOGIN_TIMEOUT
  const log = opts.log ?? (() => {})
  const signal = opts.signal
  let child = null
  let profile = null
  let ws = null
  let call = null

  // 等浏览器退出后再删临时 profile：文件还开着的时候删不掉。
  const cleanup = async () => {
    try {
      ws?.close?.()
    } catch {
      // 已经关了。
    }
    deps.stop(child)
    if (profile) {
      for (let i = 0; i < 8; i++) {
        try {
          deps.rm(profile)
          break
        } catch {
          await deps.sleep(300)
        }
      }
      profile = null
    }
  }

  try {
    const exe = opts.chromePath ?? findChrome({ exists: deps.exists })
    if (!exe) {
      return { ok: false, error: "没有找到 Chrome 或 Edge。换用「API key + 网页登录令牌」，或者用环境变量 ONEMIN_CHROME_PATH 指定浏览器的位置" }
    }
    if (typeof deps.WebSocket !== "function") {
      return { ok: false, error: "这个运行环境不支持浏览器登录。换用「API key + 网页登录令牌」" }
    }
    profile = deps.mkdtemp(path.join(deps.tmpdir(), "onemin-login-"))
    child = deps.spawn(exe, [
      `--user-data-dir=${profile}`,
      "--remote-debugging-port=0",
      "--no-first-run",
      "--no-default-browser-check",
      "--window-size=1100,820",
      LOGIN_URL,
    ])
    let exited = false
    child?.once?.("exit", () => {
      exited = true
    })

    const port = await readDebugPort(child, Math.min(timeoutMs, 30_000))
    if (!port) return { ok: false, error: "连不上浏览器。换用「API key + 网页登录令牌」" }
    log("浏览器已经打开：请在弹出的窗口里登录 1min.AI，登录完成后它会自动关闭")

    const until = deps.now() + timeoutMs
    let askedForKeys = false
    while (deps.now() < until) {
      if (signal?.aborted) return { ok: false, error: "登录已取消" }
      if (exited) return { ok: false, error: "浏览器在登录完成之前被关闭了" }

      // 登录过程中页面会跳转，连接可能断开：断开了就重新接上。
      if (!call || ws.readyState !== 1) {
        try {
          ;({ ws, call } = await connect(port, deps))
        } catch {
          call = null
          await deps.sleep(1000)
          continue
        }
      }
      let token = ""
      try {
        const r = await call("Runtime.evaluate", { expression: READ_TOKEN_SCRIPT, awaitPromise: true, returnByValue: true })
        token = typeof r?.result?.value === "string" ? r.result.value : ""
      } catch {
        call = null
        await deps.sleep(1000)
        continue
      }
      token = tokenOf(token)
      if (token && unexpired(token, deps.now())) {
        if (!opts.accept) return { ok: true, token }
        const key = await opts.accept(token).catch(() => null)
        if (key) return { ok: true, token, key }
        if (!askedForKeys) {
          askedForKeys = true
          log("已经登录。这个账号里还没有 API key：请在弹出的窗口里创建一把，插件会自动用上它")
          try {
            await call("Page.navigate", { url: KEYS_PAGE })
          } catch {
            // 带不过去时，用户也可以自己在那个窗口里打开 app.1min.ai/api。
          }
        }
      }
      await deps.sleep(POLL_MS)
    }
    return askedForKeys
      ? { ok: false, error: "没有等到 API key。创建一把之后再点一次登录，或者换用「API key + 网页登录令牌」" }
      : { ok: false, error: `浏览器登录超时：${Math.round(timeoutMs / 60_000)} 分钟内没有完成登录。可以再试一次，或者换用「API key + 网页登录令牌」` }
  } catch (e) {
    if (signal?.aborted) return { ok: false, error: "登录已取消" }
    return { ok: false, error: `浏览器登录没有成功：${e?.message ?? e}` }
  } finally {
    await cleanup()
  }
}
