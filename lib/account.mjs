// 1min 网页版的接口。签到和积分只有网页登录令牌（X-Auth-Token）能读，API key 不被接受。
//
// 这些接口不是 1min 公开文档的一部分，是按网页版自己的用法（app.1min.ai 的脚本）写的：
//   GET  /users                                       账号、所在团队、积分余额、套餐
//   GET  /teams/{teamId}/credits                      团队当前的积分
//   GET  /teams/{teamId}/referrals/statistics         每日登录、评价、推荐各累计领了多少积分
//   POST /auth/refresh                               令牌过期后换一个新的（正文 { expiredToken }）
// 每日登录的 15,000 积分没有单独的领取接口：1min 在网页版被访问时自己发放，
// 所以签到就是用令牌把网页版打开时会发的请求发一遍。
export const WEB_BASE = "https://api.1min.ai"
// 网页版每个请求都带的两个头。
const APP_VERSION = "1.10.1"

export class WebError extends Error {
  constructor(message, status = 0, code = "") {
    super(message)
    this.name = "WebError"
    this.status = status
    this.code = code
  }
}

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0)
const str = (v) => (typeof v === "string" ? v : "")

// tokenOf 读用户粘贴的令牌：带不带 "Bearer " 前缀都行。不像 JWT 的返回 null。
export function tokenOf(value) {
  const s = String(value ?? "").trim().replace(/^bearer\s+/i, "")
  return /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(s) ? s : null
}

// parseUser 读 GET /users 的回答。
export function parseUser(json) {
  const user = json?.user
  if (!user || typeof user !== "object") return null
  const teams = (Array.isArray(user.teams) ? user.teams : []).filter((t) => t?.team && typeof t.team === "object")
  const member = teams.find((t) => t.status !== "INACTIVE") ?? teams[0]
  const team = member?.team ?? {}
  const sub = team.subscription && typeof team.subscription === "object" ? team.subscription : {}
  return {
    id: str(user.uuid),
    email: str(user.email),
    teamId: str(team.uuid),
    teamName: str(team.name),
    credit: num(team.credit),
    processingCredit: num(team.processingCredit),
    plan: str(sub.plan),
    planStatus: str(sub.status),
    cycle: str(sub.cycle),
    endsAt: str(sub.endsAt) || null,
    usedCredit: num(member?.usedCredit),
    creditLimit: num(member?.creditLimit),
    role: str(member?.role),
    teams: teams.length,
  }
}

const statsOf = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : null)

// parseStatistics 读 GET /teams/{teamId}/referrals/statistics 的回答。
export function parseStatistics(json) {
  const s = statsOf(json?.referralStatistics) ?? statsOf(json?.data?.referralStatistics) ?? statsOf(json) ?? {}
  return { daily: num(s.totalDailyVisitCredit), review: num(s.totalReviewCredit), referral: num(s.totalReferralCredit) }
}

// parseCredit 读 GET /teams/{teamId}/credits 的回答：团队当前的积分。
export function parseCredit(json) {
  const c = json?.credit ?? json?.data?.credit
  if (typeof c === "number") return num(c)
  const o = statsOf(c)
  return o ? num(o.credit ?? o.total ?? o.balance) : 0
}

const ZONE = "America/Los_Angeles"
const clock = new Intl.DateTimeFormat("en-US", {
  timeZone: ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
  timeZoneName: "longOffset",
})

// pacific 读一个时刻在太平洋时区的日期时间和它相对 UTC 的偏移（毫秒）。
function pacific(ms) {
  const p = {}
  for (const part of clock.formatToParts(new Date(ms))) p[part.type] = part.value
  const m = /GMT([+-])(\d{2}):(\d{2})/.exec(p.timeZoneName ?? "")
  const offset = m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) * 60_000 : 0
  return { y: Number(p.year), mo: Number(p.month), d: Number(p.day), h: Number(p.hour), mi: Number(p.minute), s: Number(p.second), offset }
}

// nextPacificMidnight 是太平洋时区的下一个零点。1min 的新的一天从那里开始，
// 每日登录积分也在那时可以再领。
export function nextPacificMidnight(now = Date.now()) {
  const p = pacific(now)
  // 当天零点：那个日期的 00:00 UTC 减去偏移。
  let next = Date.UTC(p.y, p.mo - 1, p.d) - p.offset + 86_400_000
  // 零点那一刻的偏移可能已经变了（夏令时），按那一刻再算一次。
  const at = pacific(next)
  return Date.UTC(at.y, at.mo - 1, at.d) - at.offset
}

export const formatNumber = (n) => new Intl.NumberFormat("en-US").format(Math.max(0, Math.round(num(n))))

// planLabel 把套餐代码写成名字：FREE → Free。
function planLabel(plan) {
  const s = String(plan ?? "")
  return s ? s[0] + s.slice(1).toLowerCase() : ""
}

// usageOf 把账号和统计写成 magpie 的用量：积分余额、每日登录累计、已用累计。
export function usageOf(user, stats = null) {
  const credit = formatNumber(user.credit)
  return {
    plan: planLabel(user.plan),
    ...(user.email ? { user: user.email } : {}),
    ...(user.endsAt ? { until: user.endsAt } : {}),
    windows: [
      { name: "积分余额", balance: user.credit, unit: "credits", balanceText: credit, display: `剩余 ${credit} 积分` },
      // 没有比例可说的两项只给文字，不参与"用完了多少"的计算。
      ...(stats ? [{ name: "每日登录积分", display: `累计领取 ${formatNumber(stats.daily)} 积分`, aside: true }] : []),
      { name: "已用积分", amount: user.usedCredit, unit: "credits", display: `累计已用 ${formatNumber(user.usedCredit)} 积分`, aside: true },
    ],
  }
}

// parseApiKeys 读 GET /api/teams/{teamId}/keys 的回答：账号里的每一把 API key 和它的状态。
export function parseApiKeys(json) {
  const out = []
  for (const k of Array.isArray(json?.apiKeyList) ? json.apiKeyList : []) {
    if (typeof k?.key === "string" && k.key) out.push({ key: k.key, status: str(k.status) })
  }
  return out
}

// createAccount 用网页登录令牌访问上面的接口。失败时抛出 WebError：401 表示令牌失效。
export function createAccount({ fetchImpl = (url, init) => fetch(url, init) } = {}) {
  async function send(token, path, { method = "GET", body, signal } = {}) {
    const res = await fetchImpl(`${WEB_BASE}${path}`, {
      method,
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        "x-auth-token": `Bearer ${token}`,
        "x-app-version": APP_VERSION,
        "x-client-platform": "web",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(signal === undefined ? {} : { signal }),
    })
    const text = await res.text()
    let json = null
    try {
      json = JSON.parse(text)
    } catch {
      // 不是 JSON：按状态码报错。
    }
    const message = typeof json?.message === "string" ? json.message : ""
    if (res.status === 401 || res.status === 403) throw new WebError(message || `1min.AI 拒绝了网页登录令牌（HTTP ${res.status}）`, res.status, str(json?.errorCode))
    if (!res.ok) throw new WebError(message || `1min.AI 回答 HTTP ${res.status}`, res.status, str(json?.errorCode))
    return json
  }

  async function refresh(token) {
    const json = await send(token, "/auth/refresh", { method: "POST", body: { expiredToken: token } })
    const next = tokenOf(json?.user?.token ?? json?.data?.user?.token)
    if (!next) throw new WebError("1min.AI 没有换给新的网页登录令牌", 401, "TOKEN_EXPIRED")
    return next
  }

  const teamPath = (teamId, tail) => `/teams/${encodeURIComponent(teamId)}/${tail}`

  async function readUser(token, { signal } = {}) {
    const user = parseUser(await send(token, "/users", { signal }))
    if (!user) throw new WebError("1min.AI 的 /users 没有返回账号")
    return user
  }

  return {
    user: readUser,
    statistics(token, teamId, { signal } = {}) {
      return send(token, teamPath(teamId, "referrals/statistics"), { signal }).then(parseStatistics)
    },
    credit(token, teamId, { signal } = {}) {
      return send(token, teamPath(teamId, "credits"), { signal }).then(parseCredit)
    },
    // apiKeys 读账号里的 API key。网页版的令牌才读得到，API key 自己读不到。
    apiKeys(token, teamId, { signal } = {}) {
      return send(token, `/api/teams/${encodeURIComponent(teamId)}/keys`, { signal }).then(parseApiKeys)
    },
    // visit 把网页版打开时会发的几个请求发一遍（除 /users 以外的，各自成败都不影响别的）。
    async visit(token, teamId) {
      const paths = [teamPath(teamId, "credits"), "/notifications/unread", "/v1/announcements/active", "/users/notebook"]
      await Promise.allSettled(paths.map((path) => send(token, path)))
    },
    // refresh 用过期的令牌换一个新的。
    refresh,
    // live 给出能用的令牌和它读到的账号。令牌过期（1min 回 401）时换一个新的再读一次，
    // 和网页版自己的做法一样：不在到期前主动换。renewed 为真表示令牌换过了，调用方要保存新的。
    async live(token, { signal } = {}) {
      try {
        return { token, user: await readUser(token, { signal }), renewed: false }
      } catch (e) {
        if (!(e instanceof WebError) || e.status !== 401) throw e
        // 被撤销的令牌换不到新的：1min 每次登录都会让之前的令牌失效，只能重新登录。
        if (e.code === "TOKEN_REVOKED") throw e
        const next = await refresh(token)
        return { token: next, user: await readUser(next, { signal }), renewed: true }
      }
    },
  }
}
