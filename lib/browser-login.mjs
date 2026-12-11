// 浏览器登录：拉起一个用临时配置的浏览器窗口，用户在里面登录 1min.AI，
// 插件再从这个临时配置里读出网页登录令牌，并用令牌读出账号的 API key。
//
// 浏览器不带任何调试或自动化参数，就是一个普通的窗口：谷歌登录和人类验证码
// 都会在它里面正常进行（带着调试连接的浏览器会被它们拒绝）。
//
// 网页版把登录状态存在网页自己的存储（IndexedDB）里，2026-12-11 实测：
// 数据库 ai、表 keyvaluepairs、键 persist:root 是一段 JSON，其中的 authentication
// 是又一段 JSON 字符串，里面的 currentUser.token 是令牌。
// 这个存储在磁盘上是浏览器配置目录里 app.1min.ai 名下的一组文件。
// 令牌是一个 JWT，三个部分都以 eyJ 开头，所以这里在这些文件里按这个形状找，
// 找到的再交给 1min 核对（用令牌读一次账号）：读得到账号的才是有效的令牌。
//
// 临时配置用完即删，不碰用户平时的浏览器配置。
import { spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { tokenOf } from "./account.mjs"

export const APP = "https://app.1min.ai"
export const LOGIN_URL = `${APP}/`
// 账号里一把 API key 都没有时，在同一个浏览器里再打开这个页面，让用户创建一把。
export const KEYS_PAGE = `${APP}/api`
export const LOGIN_TIMEOUT = 5 * 60 * 1000
const POLL_MS = 1500
// 同一把令牌隔多久再问一次「有没有 API key」。
const KEY_ASK_MS = 3000

// unexpired 说明一个令牌现在还有没有效（只看到期时间，1min 是否撤销了它要问过才知道）。
export function unexpired(token, now = Date.now()) {
  try {
    const p = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"))
    return typeof p.exp === "number" && p.exp * 1000 > now + 30_000
  } catch {
    return false
  }
}

// 浏览器把每个网站的网页存储放在 <配置>/<profile>/IndexedDB/<网站>_0.indexeddb.leveldb 里。
const ORIGIN_PREFIX = "https_app.1min.ai_"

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
  const candidates = []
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

// utf16 是一份文件内容按两个字节的字符读出来的样子（每个字符的第二个字节是 0 时才这样读）。
function utf16(buf) {
  const half = Math.floor(buf.length / 2)
  let zeros = 0
  const n = Math.min(half, 4096)
  for (let i = 0; i < n; i++) if (buf[i * 2 + 1] === 0) zeros++
  // 大部分字符的第二个字节都是 0，才按两个字节的字符读。
  if (zeros < n * 0.9) return ""
  let out = ""
  for (let i = 0; i < half; i++) out += String.fromCharCode(buf[i * 2])
  return out
}

// JWT 是令牌的样子：三段 base64url，前两段的内容是 JSON，所以都以 eyJ 开头。
const JWT = /eyJ[A-Za-z0-9_-]{10,512}\.eyJ[A-Za-z0-9_-]{10,2048}\.[A-Za-z0-9_-]{10,512}/g

// tokensIn 在一份文件内容里找出所有像令牌的字符串。
// 文字可能一个字符占一个字节，也可能占两个字节，两种都找。
export function tokensIn(buf) {
  const found = new Set()
  const one = buf.toString("latin1")
  for (const text of [one, utf16(buf)]) {
    for (const m of text.matchAll(JWT)) found.add(m[0])
  }
  return [...found].filter((t) => tokenOf(t))
}

// indexedDbDirs 给出配置目录里 app.1min.ai 的网页存储所在的目录。还没有时是空数组。
export async function indexedDbDirs(profile, { readdir = (p) => fs.promises.readdir(p, { withFileTypes: true }), join = path.join } = {}) {
  const out = []
  let profiles
  try {
    profiles = await readdir(profile)
  } catch {
    return out
  }
  for (const p of profiles) {
    if (!p.isDirectory()) continue
    const base = join(profile, p.name, "IndexedDB")
    let origins
    try {
      origins = await readdir(base)
    } catch {
      continue
    }
    for (const o of origins) if (o.isDirectory() && o.name.startsWith(ORIGIN_PREFIX)) out.push(join(base, o.name))
  }
  return out
}

// readTokens 读出这些目录里的文件，找出里面所有像令牌的字符串。
// 浏览器正开着时，有的文件可能读不了（被占用），跳过它，下一轮再读。
async function readTokens(dirs, deps) {
  const found = new Set()
  for (const dir of dirs) {
    let entries = []
    try {
      entries = await deps.readdir(dir)
    } catch {
      continue
    }
    for (const e of entries) {
      let file = null
      // 普通文件直接读；blob 子目录里的文件也读。
      if (e.isFile()) file = path.join(dir, e.name)
      else if (e.isDirectory() && e.name === "blob") {
        for (const b of await deps.readdirSync(path.join(dir, e.name)).catch(() => [])) if (b.isFile()) collect(await deps.readFile(path.join(dir, e.name, b.name)).catch(() => null))
        continue
      }
      if (file) collect(await deps.readFile(file).catch(() => null))
    }
  }
  return [...found]
  function collect(buf) {
    if (buf && buf.length > 0) for (const t of tokensIn(buf)) found.add(t)
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function defaultSpawn(exe, args) {
  return spawn(exe, args, { stdio: "ignore", windowsHide: false })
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
      // 结束不了也没关系：临时配置删不掉时留着，下次启动会用新的目录。
    }
  }
}

/**
 * startBrowserLogin 拉起浏览器，等用户登录，读出令牌和 API key。
 *
 * @param {object} [opts]
 * @param {string} [opts.chromePath] 浏览器的可执行文件；不填时自动查找
 * @param {number} [opts.timeoutMs] 一共等多久，默认 5 分钟
 * @param {(token: string) => Promise<string|null>} [opts.accept] 拿到令牌后用它读出 API key；
 *   返回 null 表示账号里还没有 key；令牌不能用时抛出错误
 * @param {AbortSignal} [opts.signal] 用户取消登录
 * @param {(message: string) => void} [opts.log] 进度
 * @param {object} [opts.deps] 测试时替换掉的部分
 * @returns {Promise<{ok: boolean, token?: string, key?: string, error?: string}>}
 */
export async function startBrowserLogin(opts = {}) {
  const deps = {
    spawn: defaultSpawn,
    stop: defaultStop,
    mkdtemp: (prefix) => fs.mkdtempSync(prefix),
    rm: (dir) => fs.rmSync(dir, { recursive: true, force: true }),
    tmpdir: () => os.tmpdir(),
    now: () => Date.now(),
    exists: (p) => fs.existsSync(p),
    readdir: (p) => fs.promises.readdir(p, { withFileTypes: true }),
    readFile: (p) => fs.promises.readFile(p),
    sleep,
    ...opts.deps,
  }
  const timeoutMs = opts.timeoutMs ?? LOGIN_TIMEOUT
  const log = opts.log ?? (() => {})
  const signal = opts.signal
  let child = null
  let profile = null

  // 关掉浏览器之后再删临时配置：文件还开着的时候删不掉。
  const cleanup = async () => {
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
    profile = deps.mkdtemp(path.join(deps.tmpdir(), "onemin-login-"))
    // 不带调试或自动化参数：这就是一个普通的浏览器窗口。
    child = deps.spawn(exe, [`--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--window-size=1100,820", LOGIN_URL])
    let exited = false
    child?.once?.("exit", () => {
      exited = true
    })
    log("浏览器窗口已经打开：请在里面登录 1min.AI。登录之后窗口会自动关闭；一直没有自动关闭时，登录完成后把它关掉也可以")

    const until = deps.now() + timeoutMs
    // 试过的令牌：问过 1min 的不再重复问；1min 不认的记下，不再试。
    const asked = new Map()
    const dead = new Set()
    let askedForKeys = false

    // 不认的登录凭据（例如已经被撤销的）记下原因，不再试。不记凭据本身。
    const refused = (e) => log(`有一份从浏览器里读到的登录凭据不被 1min 接受：${e?.message ?? e}`)

    // look 找一遍令牌。找到有效的令牌和 key 时返回结果，否则返回 null。
    const look = async () => {
      for (const token of await readTokens(await indexedDbDirs(profile, deps), deps)) {
        if (dead.has(token) || !unexpired(token, deps.now())) continue
        if (!opts.accept) return { ok: true, token }
        const last = asked.get(token) ?? -Infinity
        if (deps.now() - last < KEY_ASK_MS) continue
        asked.set(token, deps.now())
        // accept 返回 null 表示账号里还没有 key。它抛出的错误分两种：
        // 1min 不认这份令牌（401、403）时不再试它；别的原因（网络不通等）下一轮再问。
        let key = null
        let retry = false
        try {
          key = await opts.accept(token)
        } catch (e) {
          if (e?.status === 401 || e?.status === 403) dead.add(token)
          else retry = true
          refused(e)
        }
        if (key) return { ok: true, token, key }
        if (retry) continue
        if (!askedForKeys) {
          askedForKeys = true
          log("已经登录。这个账号里还没有 API key：请在弹出的窗口里创建一把，插件会自动用上它")
          // 在同一个浏览器里再打开创建 key 的页面。
          try {
            deps.spawn(exe, [`--user-data-dir=${profile}`, KEYS_PAGE])
          } catch {
            // 打不开时，用户也可以自己在那个窗口里打开 app.1min.ai/api。
          }
        }
      }
      return null
    }

    while (deps.now() < until) {
      if (signal?.aborted) return { ok: false, error: "登录已取消" }
      const found = await look()
      if (found) return found
      if (exited) {
        // 浏览器关掉之后，刚才被占用的文件也读得了，再找一遍。
        const late = await look()
        if (late) return late
        return { ok: false, error: "浏览器在登录完成之前被关闭了。可以再试一次，或者换用「API key + 网页登录令牌」" }
      }
      await deps.sleep(POLL_MS)
    }
    // 超时：浏览器关掉之后文件都能读到了，最后再找一遍。
    cleanup()
    const last = await look()
    if (last) return last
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
