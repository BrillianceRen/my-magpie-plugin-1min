import assert from "node:assert/strict"
import { test } from "node:test"
import { WebError, createAccount, nextPacificMidnight, parseApiKeys, parseCredit, parseStatistics, parseUser, tokenOf } from "../lib/account.mjs"

// 一段假的 JWT：只有中间那段是要读的。
const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url")
const jwt = (payload = {}) => `${b64({ alg: "HS256" })}.${b64(payload)}.${b64({ sig: "x" })}`

const T = jwt({ sub: "u1", exp: 1_900_000_000 })
const userJson = {
  user: {
    uuid: "u1",
    email: "someone@example.com",
    status: "ACTIVE",
    teams: [
      {
        team: { uuid: "t1", name: "Team", credit: 259144, processingCredit: 0, subscription: { plan: "FREE", cycle: "MONTHLY", endsAt: null, status: "active" } },
        status: "ACTIVE",
        role: "ADMIN",
        creditLimit: 100000000,
        usedCredit: 5856,
      },
    ],
  },
}
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

function harness(handler) {
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    return handler(String(url), init, calls.length)
  }
  return { calls, a: createAccount({ fetchImpl, now: () => 1_800_000_000_000 }) }
}

test("tokenOf：带不带 Bearer 都行，不像令牌的返回 null", () => {
  assert.equal(tokenOf(`  Bearer ${T} `), T)
  assert.equal(tokenOf(T), T)
  assert.equal(tokenOf("bearer abc"), null)
  assert.equal(tokenOf(""), null)
  assert.equal(tokenOf(undefined), null)
  assert.equal(tokenOf("abc.def"), null)
})

test("parseUser 读账号、团队、积分和套餐", () => {
  const u = parseUser(userJson)
  assert.equal(u.email, "someone@example.com")
  assert.equal(u.teamId, "t1")
  assert.equal(u.credit, 259144)
  assert.equal(u.plan, "FREE")
  assert.equal(u.endsAt, null)
  assert.equal(u.usedCredit, 5856)
  assert.equal(u.creditLimit, 100000000)
  assert.equal(u.teams, 1)
  assert.equal(parseUser({}), null)
  assert.equal(parseUser(null), null)
  const empty = parseUser({ user: { uuid: "u" } })
  assert.equal(empty.credit, 0)
  assert.equal(empty.teamId, "")
  assert.equal(empty.teams, 0)
})

test("parseStatistics 和 parseCredit", () => {
  assert.deepEqual(parseStatistics({ referralStatistics: { totalDailyVisitCredit: 15000, totalReviewCredit: 0, totalReferralCredit: 5000 } }), { daily: 15000, review: 0, referral: 5000 })
  assert.deepEqual(parseStatistics({ data: { referralStatistics: { totalDailyVisitCredit: "7" } } }), { daily: 0, review: 0, referral: 0 })
  assert.deepEqual(parseStatistics({ totalDailyVisitCredit: 30000 }), { daily: 30000, review: 0, referral: 0 })
  assert.deepEqual(parseStatistics(null), { daily: 0, review: 0, referral: 0 })
  assert.equal(parseCredit({ credit: 274144 }), 274144)
  assert.equal(parseCredit({ data: { credit: 5 } }), 5)
  assert.equal(parseCredit({ credit: { total: 9 } }), 9)
  assert.equal(parseCredit({}), 0)
})

test("nextPacificMidnight 是太平洋时区的下一个零点", () => {
  // 2026年12月11日 02:48 UTC = 太平洋时间 12月10日 18:48 → 下一个零点是 12月11日 08:00 UTC。
  assert.equal(nextPacificMidnight(Date.parse("2026-12-11T02:48:00Z")), Date.parse("2026-12-11T08:00:00Z"))
  // 刚过零点。
  assert.equal(nextPacificMidnight(Date.parse("2026-12-11T08:00:01Z")), Date.parse("2026-12-12T08:00:00Z"))
  // 夏令时：2026年7月1日 00:30 UTC = 太平洋时间 6月30日 17:30 → 下一个零点是 7月1日 07:00 UTC。
  assert.equal(nextPacificMidnight(Date.parse("2026-07-01T00:30:00Z")), Date.parse("2026-07-01T07:00:00Z"))
  // 夏令时切换那天：2026年3月8日 10:00 UTC = 太平洋时间 2:00，当天零点在 8:00 UTC 之后还有 3月9日 零点 7:00 UTC。
  assert.equal(nextPacificMidnight(Date.parse("2026-03-08T10:00:00Z")), Date.parse("2026-03-09T07:00:00Z"))
})

test("user：带上网页版的请求头读 /users", async () => {
  const { a, calls } = harness((url) => (url.endsWith("/users") ? json(userJson) : json({}, 500)))
  const u = await a.user(T)
  assert.equal(u.credit, 259144)
  assert.equal(calls[0].url, "https://api.1min.ai/users")
  const h = calls[0].init.headers
  assert.equal(h["x-auth-token"], `Bearer ${T}`)
  assert.equal(h["x-client-platform"], "web")
  assert.ok(h["x-app-version"])
  assert.equal(h.authorization, undefined)
})

test("被拒时抛出带状态码的 WebError", async () => {
  const { a } = harness(() => json({ errorCode: "TOKEN_EXPIRED", message: "Token expired" }, 401))
  await assert.rejects(a.user(T), (e) => e instanceof WebError && e.status === 401 && e.code === "TOKEN_EXPIRED" && /Token expired/.test(e.message))
  const down = harness(() => new Response("<html>bad gateway</html>", { status: 502 }))
  await assert.rejects(down.a.user(T), (e) => e.status === 502 && /HTTP 502/.test(e.message))
})

test("statistics、credit 和 visit 访问对应的接口", async () => {
  const { a, calls } = harness((url) => {
    if (url.endsWith("/referrals/statistics")) return json({ referralStatistics: { totalDailyVisitCredit: 15000 } })
    if (url.endsWith("/credits")) return json({ credit: 274144 })
    return json({})
  })
  assert.deepEqual(await a.statistics(T, "t 1"), { daily: 15000, review: 0, referral: 0 })
  assert.equal(calls[0].url, "https://api.1min.ai/teams/t%201/referrals/statistics")
  assert.equal(await a.credit(T, "t1"), 274144)
  await a.visit(T, "t1")
  const paths = calls.slice(2).map((c) => c.url.replace("https://api.1min.ai", ""))
  assert.deepEqual(paths.sort(), ["/notifications/unread", "/teams/t1/credits", "/users/notebook", "/v1/announcements/active"])
  // 其中一个失败不影响别的。
  assert.ok(calls.every((c) => c.init.method === "GET"))
})

test("live：令牌还有效就直接读", async () => {
  const { a, calls } = harness((url) => (url.endsWith("/users") ? json(userJson) : json({}, 500)))
  const r = await a.live(T)
  assert.equal(r.renewed, false)
  assert.equal(r.token, T)
  assert.equal(r.user.credit, 259144)
  assert.equal(calls.length, 1)
})

test("live：令牌过期时换新再读一次；换不到就抛出", async () => {
  const fresh = jwt({ sub: "u1", exp: 1_950_000_000 })
  const { a, calls } = harness((url, init) => {
    if (url.endsWith("/auth/refresh")) return json({ user: { token: fresh } })
    return init.headers["x-auth-token"] === `Bearer ${fresh}` ? json(userJson) : json({ errorCode: "TOKEN_EXPIRED" }, 401)
  })
  const r = await a.live(T)
  assert.equal(r.renewed, true)
  assert.equal(r.user.credit, 259144)
  assert.equal(calls.map((c) => c.url.split("/").pop()).join(","), "users,refresh,users")

  const dead = harness((url) => (url.endsWith("/auth/refresh") ? json({ errorCode: "TOKEN_EXPIRED" }, 401) : json({ errorCode: "TOKEN_EXPIRED" }, 401)))
  await assert.rejects(dead.a.live(T), (e) => e.status === 401)
  const silent = harness((url) => (url.endsWith("/auth/refresh") ? json({ user: {} }) : json({}, 401)))
  await assert.rejects(silent.a.live(T), /没有换给新的/)
})

test("live：令牌被撤销时不去换新", async () => {
  const { a, calls } = harness(() => json({ errorCode: "TOKEN_REVOKED", message: "Token revoked" }, 401))
  await assert.rejects(a.live(T), (e) => e instanceof WebError && e.status === 401 && e.code === "TOKEN_REVOKED")
  assert.equal(calls.length, 1)
})

test("parseApiKeys 和 apiKeys", async () => {
  assert.deepEqual(parseApiKeys({ apiKeyList: [{ key: "k1", status: "ACTIVE" }, { key: "", status: "ACTIVE" }, "x", null] }), [{ key: "k1", status: "ACTIVE" }])
  assert.deepEqual(parseApiKeys({}), [])
  assert.deepEqual(parseApiKeys(null), [])
  const { a, calls } = harness((url) => (url.endsWith("/api/teams/t1/keys") ? json({ apiKeyList: [{ key: "k1", status: "ACTIVE" }] }) : json({}, 500)))
  assert.deepEqual(await a.apiKeys(T, "t1"), [{ key: "k1", status: "ACTIVE" }])
  assert.equal(calls[0].url, "https://api.1min.ai/api/teams/t1/keys")
  assert.equal(calls[0].init.headers["x-auth-token"], `Bearer ${T}`)
})
