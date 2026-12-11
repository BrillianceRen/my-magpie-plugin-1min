// 向 1min 查询模型列表和公开目录，带内存缓存。
import { createHash } from "node:crypto"
import { BASE, CATALOG, parseCatalog, parseList } from "./models.mjs"

export const LIST_TTL = 10 * 60 * 1000
export const CATALOG_TTL = 60 * 60 * 1000
const LIST_TIMEOUT = 12_000
const CATALOG_TIMEOUT = 8_000

// 缓存按 key 的指纹分槽，插件里不保存 key 本身。
export const fingerprint = (key) => createHash("sha256").update(String(key)).digest("hex").slice(0, 16)

// deadline 给一次请求一个时限，并跟随调用方给的 signal。
export function deadline(signal, ms) {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(new Error(`超过 ${ms} 毫秒没有回答`)), ms)
  const clear = () => clearTimeout(timer)
  if (signal) {
    if (signal.aborted) ctl.abort(signal.reason)
    else signal.addEventListener("abort", () => ctl.abort(signal.reason), { once: true })
  }
  ctl.signal.addEventListener("abort", clear, { once: true })
  return { signal: ctl.signal, clear }
}

export function createDiscovery({ fetchImpl = (url, init) => fetch(url, init), now = () => Date.now() } = {}) {
  // 指纹 → { ids, at }
  const lists = new Map()
  // { map, at }
  let catalog = null

  async function askList(key, signal) {
    const wait = deadline(signal, LIST_TIMEOUT)
    try {
      const res = await fetchImpl(`${BASE}/models`, {
        headers: { authorization: `Bearer ${key}`, accept: "application/json" },
        signal: wait.signal,
      })
      if (res.status === 401) throw Object.assign(new Error("1min.AI 拒绝了这把 API key，请重新登录"), { signIn: "expired" })
      if (!res.ok) throw new Error(`1min.AI 的 /models 回答 HTTP ${res.status}`)
      return parseList(await res.json())
    } finally {
      wait.clear()
    }
  }

  async function askCatalog(signal) {
    const wait = deadline(signal, CATALOG_TIMEOUT)
    try {
      const res = await fetchImpl(CATALOG, { headers: { accept: "application/json" }, signal: wait.signal })
      if (!res.ok) throw new Error(`1min.AI 的公开模型目录回答 HTTP ${res.status}`)
      return parseCatalog(await res.json())
    } finally {
      wait.clear()
    }
  }

  return {
    // info 是请求路径上同步查一个模型的窗口信息：只有实时目录，没有就用快照。
    info(id) {
      return catalog?.map.get(id) ?? null
    },
    catalog() {
      return catalog?.map ?? null
    },
    // last 是这把 key 上一次成功拿到的列表。
    last(key) {
      return lists.get(fingerprint(key))?.ids ?? null
    },
    // list 是这把 key 现在能用的模型 id。失败时抛出：401 带 signIn: "expired"。
    async list(key, { signal, refresh = false } = {}) {
      const slot = fingerprint(key)
      const hit = lists.get(slot)
      if (!refresh && hit && now() - hit.at < LIST_TTL) return hit.ids
      const ids = await askList(key, signal)
      lists.set(slot, { ids, at: now() })
      return ids
    },
    // loadCatalog 是公开目录（上下文窗口、最大输出、是否包含在套餐内）。
    // 它连不上不算失败：返回上一次拿到的，或者 null，由调用方退到快照。
    async loadCatalog({ signal, refresh = false } = {}) {
      if (!refresh && catalog && now() - catalog.at < CATALOG_TTL) return catalog.map
      try {
        const map = await askCatalog(signal)
        catalog = { map, at: now() }
        return map
      } catch {
        return catalog?.map ?? null
      }
    },
  }
}
