// magpie / OpenCode 供应商插件：1min.AI，走它的 OpenAI 兼容接口。
//
// 入口模块导出的每个函数都会被 magpie 当成插件调用，所以这里只导出默认的插件函数；
// 给测试用的纯函数放在 _internal 上。
import { WebError, createAccount, formatNumber, nextPacificMidnight, tokenOf, usageOf } from "./lib/account.mjs"
import { startBrowserLogin } from "./lib/browser-login.mjs"
import { createDiscovery, deadline, fingerprint } from "./lib/discover.mjs"
import { BASE, NAME, NPM, PROVIDER, SITE, buildModels, infoOf, outputLimit, staticModels } from "./lib/models.mjs"
import { fixRefusal, prepareRequest } from "./lib/request.mjs"
import { rulesFor } from "./lib/rules.mjs"

const APP = "https://app.1min.ai"
const KEYS_URL = `${APP}/api`
const KEY_HINT = `在 ${KEYS_URL} 创建`
// 网页登录令牌只用于签到和显示积分。1min 的登录要过验证码，插件不能替用户登录，
// 所以由用户从已登录的网页版里复制一次；之后过期时插件自己换新。
const TOKEN_HINT = "以 eyJ 开头，中间有两个点"

// 插件的开关。key 只能是小写字母、数字、_ 和 -。
const OPTION_DEFAULTS = { "safe-params": true, "auto-retry": true, trim: true, "hide-no-tools": false, "insecure-tls": false }

const OPTIONS = [
  {
    key: "safe-params",
    default: true,
    label: "Rewrite requests to 1min's rules",
    labels: { zh: "按 1min 的规则改写请求" },
    description: "Remove the parameters 1min rejects for the model, turn developer messages into system messages, and cap the output length.",
    descriptions: { zh: "去掉 1min 对该模型拒绝的参数，把 developer 消息改成 system，并限制输出长度。" },
  },
  {
    key: "auto-retry",
    default: true,
    label: "Retry once without a refused parameter",
    labels: { zh: "被拒参数自动重试一次" },
    description: "When 1min answers 400 naming a parameter, send the request once more without it.",
    descriptions: { zh: "1min 以 400 指明某个参数不被接受时，去掉它再发一次。" },
  },
  {
    key: "trim",
    default: true,
    label: "Trim long conversations",
    labels: { zh: "自动裁剪过长的对话" },
    description: "1min takes at most 200 messages and 100,000 characters including tools. Drop the oldest turns to fit.",
    descriptions: { zh: "1min 最多接受 200 条消息、100,000 字符（含工具定义）。超出时丢掉最早的对话。" },
  },
  {
    key: "hide-no-tools",
    default: false,
    filtersModels: true,
    label: "Hide models without tool calling",
    labels: { zh: "隐藏不支持工具调用的模型" },
    description: "Leave out the models 1min serves without native tool calling.",
    descriptions: { zh: "不列出 1min 不支持原生工具调用的模型。" },
  },
  {
    key: "insecure-tls",
    default: false,
    label: "Skip TLS certificate verification",
    labels: { zh: "跳过 TLS 证书验证（不安全）" },
    description: "Only for a security product that re-signs 1min's certificate on this computer. Anything on the network path could then read your API key and conversations.",
    descriptions: { zh: "只在本机的安全软件改写了 1min 的证书时使用。打开后，网络路径上的程序都可能读到你的 API key 和对话内容。" },
  },
]

// retrying 在连接层面失败（连接被重置、超时、代理不通）时再试，最多 tries 次。
// 只用于 GET：聊天请求重发可能被重复计费，所以不自动重发。
async function retrying(run, signal, tries = 3) {
  let last
  for (let i = 1; ; i++) {
    try {
      return await run()
    } catch (e) {
      last = e
      if (i >= tries || signal?.aborted || e?.signIn) throw e
    }
  }
}

export const _internal = { rulesFor, prepareRequest, fixRefusal, buildModels, staticModels, usageOf, tokenOf, startBrowserLogin }

// 登录时 magpie 依次问的问题。每个提问都有本语言和其他语言的说法（messages）。
const KEY_PROMPT = {
  type: "password",
  key: "apiKey",
  message: `1min.AI API key (create it at ${KEYS_URL})`,
  messages: { zh: `1min.AI API key（在 ${KEYS_URL} 创建）` },
  placeholder: KEY_HINT,
  validate: (v) => (String(v ?? "").trim() ? undefined : "API key 不能为空"),
}
const TOKEN_PROMPT = {
  type: "password",
  key: "webToken",
  message: "Web sign-in token: in app.1min.ai press F12 → Network, open any request to api.1min.ai and copy the x-auth-token header (without \"Bearer \")",
  messages: { zh: "网页登录令牌：在 app.1min.ai 按 F12 → 网络，点任意一个发往 api.1min.ai 的请求，复制请求标头 x-auth-token 里 Bearer 后面的那一串" },
  placeholder: TOKEN_HINT,
  validate: (v) => {
    const s = String(v ?? "").trim()
    if (!s) return "网页登录令牌不能为空；只想用模型请选「只用 API key」"
    return tokenOf(s) ? undefined : "令牌的格式不对：它以 eyJ 开头，中间有两个点"
  },
}

export default async function OneMinPlugin(input) {
  const magpie = input?.magpie
  const option = (key) => {
    try {
      const v = magpie?.option?.(PROVIDER, key)
      return typeof v === "boolean" ? v : OPTION_DEFAULTS[key]
    } catch {
      return OPTION_DEFAULTS[key]
    }
  }
  const log = (level, message) => {
    try {
      // 不等它，写日志失败也不影响请求。
      Promise.resolve(input?.client?.app?.log?.({ body: { service: PROVIDER, level, message } })).catch(() => {})
    } catch {
      // 同上。
    }
  }
  // 每次调用都取全局 fetch，这样 magpie 给这个账号设的代理也用得上。
  const fetchImpl = (url, init) => {
    // Bun 的 fetch 用 tls.rejectUnauthorized 关掉证书验证；别的运行时不认识这个字段，会忽略。
    const out = option("insecure-tls") ? { ...init, tls: { rejectUnauthorized: false } } : init
    return fetch(url, out)
  }
  // 查模型列表和公开目录都是 GET，连不上时可以重试。
  const discovery = createDiscovery({
    fetchImpl: (url, init) => retrying(() => fetchImpl(url, init), init?.signal),
  })
  // 签到和积分走网页版的接口。GET 连不上时重试；换令牌的 POST 不重发（旧令牌可能只能换一次）。
  const account = createAccount({
    fetchImpl: (url, init) => ((init?.method ?? "GET") === "GET" ? retrying(() => fetchImpl(url, init), init?.signal) : fetchImpl(url, init)),
  })

  // 网页登录令牌保存在登录信息的 metadata.webToken 里。换新之后先记在这里，
  // 再写回 magpie；写不回去时，这一次运行里用的还是新的。
  const renewed = new Map()

  // 见过的、带着网页登录令牌的账号，按见到的顺序记下它们各自的 getAuth。
  // 只读工具 credits 不知道 agent 问的是哪个账号，就按这个顺序逐个去读。
  const seen = new Map()

  async function webAuth(getAuth) {
    const auth = await getAuth()
    if (auth?.type !== "api" || typeof auth.key !== "string" || !auth.key) return { auth, token: null }
    const slot = fingerprint(auth.key)
    if (tokenOf(auth.metadata?.webToken) && !seen.has(slot)) seen.set(slot, getAuth)
    const token = renewed.get(slot) ?? tokenOf(auth.metadata?.webToken)
    return { auth, token }
  }

  async function keepToken(auth, token) {
    const slot = fingerprint(auth.key)
    renewed.set(slot, token)
    const id = magpie?.account?.(PROVIDER)
    if (typeof id !== "string" || !id || typeof input?.client?.auth?.set !== "function") return
    // 保存时以 magpie 里现在的登录信息为准，只换令牌这一项，别把别的进程刚写的内容盖掉。
    const save = (stored) =>
      input.client.auth.set({ path: { id }, body: { ...(stored ?? auth), metadata: { ...(stored ?? auth).metadata, webToken: token } } })
    // magpie 可能同时跑着两个插件进程。拿着这个账号的锁再写，两个进程不会同时换新；
    // 进到锁里时别的进程已经换过了，就用它换来的那个。
    const lock = input?.client?.auth?.lock
    if (typeof lock === "function") {
      let ran = false
      try {
        await lock({ path: { id } }, async (stored) => {
          ran = true
          const theirs = tokenOf(stored?.metadata?.webToken)
          if (theirs && theirs !== tokenOf(auth.metadata?.webToken)) {
            renewed.set(slot, theirs)
            return
          }
          await save(stored)
        })
      } catch {
        // 锁不可用时按下面的办法直接保存。
      }
      if (ran) return
    }
    try {
      await save()
    } catch {
      // 下次用到时再试。
    }
  }

  // 账号卡片上的按钮。只有 magpie 说自己会显示按钮（input.magpie.cardActions）时才列出来，
  // 旧版 magpie 和 OpenCode 没有这一项。
  const CONSOLE_ACTION = {
    id: "open-1min",
    label: "打开 1min.AI 的免费积分页",
    labels: { "zh-TW": "開啟 1min.AI 的免費積分頁", ja: "1min.AI の無料クレジットページを開く", de: "Seite mit freien Credits bei 1min.AI öffnen" },
    url: `${APP}/free-credits`,
  }
  const withActions = (result) => (magpie?.cardActions ? { ...result, actions: [CONSOLE_ACTION] } : result)

  // readCredits 读一个账号的积分余额、套餐和累计领到的每日登录积分。读不到时返回 error。
  // 只读：不花积分，也不触发签到。
  async function readCredits(getAuth, { signal } = {}) {
    const { auth, token } = await webAuth(getAuth)
    if (!token) return { error: "这个账号只用了 API key，读不到积分。在 magpie 里用「浏览器登录」或「API key + 网页登录令牌」重新登录之后才能读" }
    try {
      const live = await account.live(token, { signal })
      if (live.renewed) await keepToken(auth, live.token)
      const stats = await account.statistics(live.token, live.user.teamId, { signal }).catch(() => null)
      return { plan: live.user.plan, credit: live.user.credit, dailyLoginCredit: stats?.daily ?? null, email: live.user.email }
    } catch (e) {
      if (signal?.aborted) throw e
      return { error: failure(e, "读不到积分") }
    }
  }

  function failure(e, what) {
    if (e instanceof WebError && e.status === 401) {
      // 两种 401 的原因不同：被撤销是在别处又登录过，失效是令牌过期后换不到新的。
      const why = e.code === "TOKEN_REVOKED" ? "1min 每次登录都会让之前的登录失效，你可能在浏览器里又登录过一次" : "令牌过期后没有换到新的"
      return `${what}：网页登录令牌已失效（${why}）。在 magpie 的「插件」页点 1min 的「登录」重新登录；API key 不受影响，模型照常可用`
    }
    return `${what}：${e?.message ?? e}`
  }

  // marked 告诉 magpie：这份列表不是刚从 1min 拿到的。
  const marked = (list, why) => {
    const out = { ...list }
    out[Symbol.for("magpie.fellBack")] = true
    out[Symbol.for("magpie.fellBackWhy")] = why
    return out
  }

  // send 发一次；1min 以 400 指明哪里不对时，按它的理由改了再发一次。
  async function send(url, init, body, opts) {
    const headers = new Headers(init.headers ?? {})
    // 正文改过之后，原来算好的长度就不对了。
    if (body !== init.body) headers.delete("content-length")
    const res = await fetchImpl(url, { ...init, headers, body })
    if (res.status !== 400 || !opts.retry) return res
    let refused
    try {
      refused = await res.clone().text()
    } catch {
      return res
    }
    const next = fixRefusal(body, refused, { trim: opts.trim })
    if (!next) return res
    log("info", "1min：按它的拒绝改了请求再发一次")
    // 正文又变了，长度同样要重算。
    const retryHeaders = new Headers(headers)
    retryHeaders.delete("content-length")
    return fetchImpl(url, { ...init, headers: retryHeaders, body: next })
  }

  // unverified 是证书验证失败的原因：本机的安全软件改写了 1min 的证书时会出现。
  // 它和连接被重置不同，重试没有用，要告诉用户怎么办。
  const unverified = (e) =>
    /self[- ]signed|unable to verify|CERT_HAS_EXPIRED|certificate/i.test(`${e?.code ?? ""} ${e?.message ?? e}`)
      ? "1min 的证书验证没有通过（多半是本机的安全软件改写了它的证书）。在这个供应商的插件选项里打开「跳过 TLS 证书验证」后再登录，或者把 api.1min.ai 加进安全软件的受信任网站"
      : ""

  async function authorize(inputs, { signal } = {}) {
    const key = String(inputs?.apiKey ?? inputs?.key ?? "").trim()
    if (!key) return { type: "failed", error: "需要 1min.AI 的 API key" }
    let res
    try {
      const wait = deadline(signal, 15_000)
      try {
        res = await retrying(
          () => fetchImpl(`${BASE}/models`, { headers: { authorization: `Bearer ${key}`, accept: "application/json" }, signal: wait.signal }),
          wait.signal,
        )
      } finally {
        wait.clear()
      }
    } catch (e) {
      if (signal?.aborted) throw e
      return { type: "failed", error: unverified(e) || `连不上 1min.AI（试了 3 次）：${e?.message ?? e}` }
    }
    if (res.status === 401 || res.status === 403) return { type: "failed", error: `1min.AI 拒绝了这把 API key（HTTP ${res.status}）` }
    if (!res.ok) return { type: "failed", error: `1min.AI 回答 HTTP ${res.status}` }

    // 网页登录令牌是可选的：有它才能签到和显示积分。
    const token = tokenOf(inputs?.webToken)
    const metadata = {}
    if (inputs?.webToken && String(inputs.webToken).trim() && !token) return { type: "failed", error: "网页登录令牌的格式不对：它以 eyJ 开头，中间有两个点" }
    if (token) {
      try {
        const live = await account.live(token, { signal })
        metadata.webToken = live.token
        if (live.user.email) metadata.email = live.user.email
      } catch (e) {
        if (signal?.aborted) throw e
        return { type: "failed", error: failure(e, "网页登录令牌不可用") }
      }
    }
    return { type: "success", key, ...(Object.keys(metadata).length > 0 ? { metadata } : {}) }
  }

  return {
    // 声明供应商和还没登录时的默认列表。这里不联网。
    async config(cfg) {
      cfg.provider ??= {}
      cfg.provider[PROVIDER] ??= { name: NAME, npm: NPM, api: BASE, website: SITE, models: staticModels() }
    },

    auth: {
      provider: PROVIDER,
      options: OPTIONS,

      // 三种登录方式，在 magpie 里是三个按钮。
      methods: [
        {
          type: "api",
          keyless: true,
          label: "浏览器登录（推荐：在弹出的浏览器里登录一次）",
          // 这个方式不需要用户填写任何内容：令牌和 API key 都由插件从浏览器里取回。
          prompts: [],
          async authorize(_inputs, { signal } = {}) {
            const r = await _internal.startBrowserLogin({
              signal,
              log: (message) => log("info", message),
              // 拿到令牌后读出账号里能用的 API key。返回 null 表示还没有 key：
              // 浏览器会被带到创建 key 的页面，等用户创建之后再读一次。
              accept: async (token) => {
                const live = await account.live(token)
                const keys = await account.apiKeys(live.token, live.user.teamId).catch(() => [])
                return keys.find((k) => k.status === "ACTIVE")?.key ?? null
              },
            })
            if (!r.ok) return { type: "failed", error: r.error }
            // 取回的 key 和令牌照常核对一遍。
            return authorize({ apiKey: r.key, webToken: r.token }, { signal })
          },
        },
        {
          type: "api",
          label: "API key + 网页登录令牌（签到、显示积分）",
          prompts: [KEY_PROMPT, TOKEN_PROMPT],
          authorize,
        },
        {
          type: "api",
          label: "只用 API key（只用模型）",
          prompts: [KEY_PROMPT],
          authorize,
        },
      ],

      // magpie 的钩子：账号还剩多少积分。只有网页登录令牌读得到。
      async usage(getAuth, provider, { signal } = {}) {
        const { auth, token } = await webAuth(getAuth)
        if (!token) {
          return withActions({
            error: "这个账号只用了 API key：重新登录并选「API key + 网页登录令牌」或「浏览器登录」，才能显示积分和签到",
            signIn: "kept",
            windows: [],
          })
        }
        try {
          const live = await account.live(token, { signal })
          if (live.renewed) await keepToken(auth, live.token)
          const stats = await account.statistics(live.token, live.user.teamId, { signal }).catch(() => null)
          return withActions(usageOf(live.user, stats))
        } catch (e) {
          if (signal?.aborted) throw e
          // 读不到积分的原因都在网页登录令牌这一边，API key 不受影响，模型照常可用：
          // 所以一律是 kept，magpie 不会因为这段报错把账号停掉。
          return { error: failure(e, "读不到积分"), signIn: "kept", windows: [] }
        }
      },

      // magpie 的钩子：每日签到。1min 没有领取接口，它在自己网页版被访问时发放，
      // 所以这里把网页版打开时发的请求发一遍，再看每日登录积分的累计数有没有增加。
      async checkin(getAuth) {
        const { auth, token } = await webAuth(getAuth)
        const until = new Date(nextPacificMidnight()).toISOString()
        if (!token) return { outcome: "inactive", until, message: "这个账号只用了 API key：重新登录并选「API key + 网页登录令牌」，才能签到" }
        try {
          const live = await account.live(token)
          const { teamId } = live.user
          const before = await account.statistics(live.token, teamId).catch(() => null)
          await account.visit(live.token, teamId)
          const after = await account.statistics(live.token, teamId).catch(() => null)
          const credit = await account.credit(live.token, teamId).catch(() => 0)
          if (live.renewed) await keepToken(auth, live.token)
          const left = `当前余额 ${formatNumber(credit)} 积分`
          const gained = before && after ? after.daily - before.daily : 0
          if (gained > 0) {
            log("info", `1min：每日登录积分 +${formatNumber(gained)}`)
            return { outcome: "claimed", credit: gained, until, message: `每日登录积分 +${formatNumber(gained)}，${left}` }
          }
          if (!before || !after) return { outcome: "done", until, message: `已访问 1min 的网页接口，${left}；读不到累计数，无法确认今天的登录积分是否已发放` }
          return { outcome: "done", until, message: `今天的登录积分已经领过，${left}；每天太平洋时间零点可以再领` }
        } catch (e) {
          return { outcome: "failed", until, message: failure(e, "签到失败") }
        }
      },

      // magpie 的钩子：用户点击账号卡片上的按钮。这里只有一个按钮，打开 1min.AI 的免费积分页。
      async action(getAuth, provider, { id } = {}) {
        if (id === CONSOLE_ACTION.id) return { url: CONSOLE_ACTION.url }
        throw new Error(`1min 插件没有「${id}」这个操作`)
      },

      async loader(getAuth) {
        const auth = await getAuth()
        if (auth?.type !== "api" || typeof auth.key !== "string" || !auth.key) return {}
        return {
          baseURL: BASE,
          apiKey: auth.key,
          async fetch(url, init = {}) {
            const text = init.body
            if (typeof text !== "string" || !/\/chat\/completions(?:\?|$)/.test(String(url))) return fetchImpl(url, init)
            const opts = { safe: option("safe-params"), trim: option("trim"), retry: option("auto-retry") }
            const prep = prepareRequest(text, {
              safe: opts.safe,
              trim: opts.trim,
              // 先看实时的公开目录，拿不到时退到内置快照，和列出来的模型保持同一个上限。
              maxOutput: (id) => outputLimit(id, infoOf(id, discovery.catalog())),
            })
            if (!prep.ok) {
              log("warn", prep.error.error.message)
              return new Response(JSON.stringify(prep.error), { status: prep.status, headers: { "content-type": "application/json" } })
            }
            if (prep.notes.length > 0) log("debug", `1min：${prep.notes.join("；")}`)
            return send(String(url), init, prep.body, opts)
          },
        }
      },
    },

    // 登录之后，向 1min 查询这个账号能用的模型。
    provider: {
      id: PROVIDER,
      async models(provider, { auth, signal, refresh } = {}) {
        if (auth?.type !== "api" || typeof auth.key !== "string" || !auth.key) return provider.models
        const [list, catalog] = await Promise.allSettled([
          discovery.list(auth.key, { signal, refresh }),
          discovery.loadCatalog({ signal, refresh }),
        ])
        if (list.status === "rejected") {
          const e = list.reason
          // 调用方已经放弃，或者 key 被拒：让 magpie 知道这不是"暂时拿不到列表"。
          if (signal?.aborted || e?.signIn) throw e
          const why = String(e?.message ?? e)
          log("error", `1min：${why}`)
          const last = discovery.last(auth.key)
          return marked(last ? buildModels(last, discovery.catalog()) : provider.models, why)
        }
        const known = catalog.status === "fulfilled" ? catalog.value : discovery.catalog()
        return buildModels(list.value, known, { hideNoTools: option("hide-no-tools") })
      },
    },

    // 给 agent 的工具。magpie 把它提供给每个 agent，名字是 <插件短名>_credits。
    tool: {
      credits: {
        description:
          "查询已登录的 1min.AI 账号还剩多少积分、是什么套餐、累计领到了多少每日登录积分。只读：不消耗积分、不触发签到、不发模型请求。",
        args: { type: "object", properties: {}, required: [], additionalProperties: false },
        async execute(_args, ctx = {}) {
          const accounts = [...seen.values()]
          if (accounts.length === 0) {
            return {
              ok: false,
              error: "还没有读到带着网页登录令牌的 1min.AI 账号。在 magpie 里用「浏览器登录」或「API key + 网页登录令牌」登录，等账号的用量刷新一次之后再问",
            }
          }
          const out = []
          for (const getAuth of accounts) {
            const name = (await getAuth())?.metadata?.email ?? ""
            const r = await readCredits(getAuth, { signal: ctx.abort })
            out.push(r.error ? { ok: false, account: name, error: r.error } : { ok: true, account: name, plan: r.plan, credit: r.credit, dailyLoginCredit: r.dailyLoginCredit })
          }
          // 只有一个账号时直接给它的结果，多个账号时按账号列出。
          return out.length === 1 ? out[0] : { accounts: out }
        },
      },
    },
  }
}
