# magpie-plugin-1min 开发方案与计划

写于 2026-12-11。依据三份资料和本仓库的现状：magpie 插件文档（https://usemagpie.ai/docs/zh/plugins ）、npm 包 `opencode-1min@0.3.0` 的源码、GitHub 仓库 `goodtome/magpie-teleagent-login@0.2.1` 的源码。

## 一、结论

本仓库已经有一个可用的 0.2.0：走 1min 官方的 OpenAI 兼容接口，带登录、签到、积分、模型发现、按模型改写请求和被拒后重试，103 个离线测试全部通过。写下本节时它还没有装进这台电脑的 magpie，README 里也写明有几项没有实测（之后的进度见下文）。

所以这份方案不是从零开始，而是在现有基础上继续。建议的方向是：**聊天继续只走 OpenAI 兼容接口**，从另外两个实现里吸收的是登录体验和限流保护，而不是它们的聊天通道。理由见第三节。

分发方式只有一种：插件放在 GitHub 仓库 `BrillianceRen/my-magpie-plugin-1min`，用 `magpie plugin add github:BrillianceRen/my-magpie-plugin-1min` 安装，不发布到 npm。

**进度（2026-12-11）。** 0.2.0 已经推送到 GitHub，并按仓库地址装进了这台电脑的 magpie。之后按本方案做了一轮修改，版本号改为 0.3.0，已经推送到 GitHub。之后又改了一次浏览器登录（提交 `9415e70`，版本号改为 0.3.1），这些提交还在本地，没有推送；推送到 `main` 之后，magpie 会显示有更新。

| 里程碑 | 状态 |
| --- | --- |
| M1 实机验收 | 部分完成。按 GitHub 地址安装和登录已经做过；读积分和签到失败过一次，原因见下面「令牌被撤销」；用真实 agent 测占用字符、限流、长时间运行都还没有做 |
| M2 浏览器登录 | 代码和离线测试完成（`lib/browser-login.mjs`）。带调试连接的第一版在真实的浏览器上过不了谷歌登录和人类验证，已经改成不带调试连接的普通窗口：登录之后，插件从浏览器写出的临时配置文件里找令牌，再交给 1min 核对。这一种做法还没有在真实的浏览器上试过，需要推送后在 magpie 里点一次；读不到时登录会提示没有完成，可以换用「API key + 网页登录令牌」 |
| M3 限流与续期 | 令牌换新已经加了锁。每分钟限流计数和 429 的处理没有做 |
| M4 工具与按钮 | 代码和离线测试完成。只读工具 `credits` 和卡片上的按钮，都还没有在 magpie 里看过 |
| M5 兼容接口没有提供的模型 | 没有开始，是否做仍待决定 |

**令牌被撤销。** 2026-12-11 实测，magpie 里保存的网页登录令牌被 1min 拒绝，错误码是 `TOKEN_REVOKED`。那把令牌的版本是 0，是账号第一次登录时签发的；浏览器里现在的令牌版本是 1，是当天稍后重新登录时签发的。也就是说，**1min 每次登录都会让这个账号之前的登录令牌失效**。所以从网页版复制来的令牌，只在你没有在别处重新登录过 1min 时有效；失效之后只能重新登录，插件没有办法自己恢复。0.3.0 做了三处相应的处理：读积分时的报错写明这个原因和重新登录的位置；被撤销的令牌不再去换新；新增浏览器登录，重新登录只需要点一次。还没有验证的是：插件自己换新令牌时，会不会反过来让浏览器里的登录失效。

第 2.5 节列出的五个问题里，第 2、3、4、5 条已经改掉；第 1 条（超过大小上限时怎么裁剪）仍然等你用真实的 agent 试过之后再定。

按优先级排下来要做的事：

| 里程碑 | 版本 | 内容 | 预估 |
| --- | --- | --- | --- |
| M1 | 0.2.1 | 实机验收：推送仓库，装进 magpie，用真实的 key 和令牌把登录、积分、签到、对话走通 | 0.5–1 天 |
| M2 | 0.3.0 | 浏览器登录：免去从开发者工具里复制令牌这一步 | 1–2 天 |
| M3 | 0.3.x | 限流与令牌续期的健壮性 | 1 天 |
| M4 | 0.4.0 | 只读工具 `credits`、卡片上的按钮 | 1 天 |
| M5 | 0.5.0（可选） | 实验性地接入兼容接口没有提供的模型（例如 Claude、Gemini 系列） | 2 天，先做可行性验证 |

M1 是其余各项的前提：读积分的接口已经在网页上实测过，但插件本身还没有在 magpie 里运行过，签到能不能领到积分也还没有实测。如果这一步发现问题，后面的计划要相应调整。

## 二、调研结论

### 2.1 magpie 怎么运行插件

magpie 运行的是 OpenCode v1 形式的供应商插件。插件是一个 npm 包、git 仓库或文件夹，模块导出一个 async 函数，返回一组钩子，全部加载在同一个 Bun 进程里。与本插件有关的要点如下。

**宿主会调用的钩子**只有 `config`、`auth`（它的 `methods`、`loader`、`usage`、`refresh`、`checkin`、`action`）、`provider.models` 和 `chat.headers`。入口模块导出的每个函数都会被当成插件调用，所以辅助函数只能挂在 `_internal` 上，本仓库现在就是这样做的。

**登录。** `auth.methods` 里每一项是一种登录方式，`type` 为 `api` 或 `oauth`。`prompts` 在登录前依次提问，`password` 类型不回显，这是 magpie 自己加的类型。没有 `authorize` 时 key 原样保存；有 `authorize(inputs, { signal })` 时由插件自己校验，返回 `{ type: "success", key | refresh, metadata?, accountId? }` 或 `{ type: "failed", error }`。账号的名字依次取 `accountId`、`metadata.email`、`email`。

**请求。** `loader(getAuth)` 每个账号运行一次，返回 `baseURL`、`apiKey`、`headers`、`fetch`。网关已经把 agent 的请求转换成模型所用 API 的格式，`fetch` 收到的 `init.body` 是 JSON 字符串。改写了正文就要去掉 `content-length`。账号用不了某个模型时用 403 或 404 回答，不要用 401，因为 401 会让 magpie 把账号标记为需要重新登录。

**登录状态。** 响应头 `X-Magpie-Sign-In` 取值 `expired`、`kept`、`renewed`；抛出带 `signIn: "expired"` 的错误效果相同。本插件在积分读取里用 `signIn: "kept"`，让网页登录令牌失效不影响 API key，这和文档的用法一致。

**续期。** `auth.refresh` 只对带 `expires` 的 OAuth 账号自动运行。本插件的令牌存在 `metadata.webToken` 里，属于 API key 类型的账号，所以仍然要在用到时自己换新，再用 `client.auth.set` 写回。文档提醒：如果旧令牌只能换一次，续期要放进 `client.auth.lock`，因为 magpie 可能同时跑着两个插件进程。本插件目前没有用这把锁，这是 M3 要补的。

**用量、签到、按钮。** `auth.usage` 返回 `plan`、`user`、`until`、`windows`；窗口带 `balance` 的是预付钱包，`aside: true` 的不参与路由判断。`auth.checkin` 返回 `outcome`（`claimed`、`done`、`ineligible`、`inactive`、`captcha`、`failed`）。`auth.usage` 在 `actions` 里列出按钮，`auth.action` 在点击时运行，列出前要先确认 `input.magpie.cardActions` 为 true。本插件已经用了前两个，还没有用按钮。

**模型。** `provider.models` 为每个账号列出模型；连不上时原样返回 `provider.models`、抛出异常，或返回带 `Symbol.for("magpie.fellBack")` 的列表。模型上 magpie 额外读取的字段有 `free`、`rate`、`tag`、`serviceTiers`。用户没有挑选模型时 agent 只能看到前 24 个，所以排序有意义。

**插件选项。** 文档只写了 `input.magpie.option` 和 `magpie.options`。本插件用的 `auth.options`（`key`、`default`、`label`、`labels`、`description`、`filtersModels`）在文档里没有记载，但本机安装的社区插件 `opencode-workbuddy-auth` 用的是同一套字段，可以继续用。

**工具。** `tool` 钩子不会被宿主当作请求钩子调用，但 magpie 会把各插件提供的工具组成一个 MCP 服务器（`/mcp/magpie/tools`），工具名是 `<插件短名>_<工具名>`。本机的 `plugin-loaded.json` 里能看到 magpie-teleagent-login 的 `points` 工具被这样登记了。工具可以写成普通对象（`description`、`args`、`execute`），不需要依赖 `@opencode-ai/plugin`。

**测试。** 文档建议在沙箱里试：给 magpie 一个单独的 `HOME`、`XDG_CONFIG_HOME`、`MAGPIE_DATA_HOME` 和 `MAGPIE_ADDR`，然后依次运行 `magpie plugin add <文件夹>`、`magpie plugin --json`、`magpie plugin login 1min`、`magpie quota`、`magpie provider test 1min`。排查顺序是从只读到会花积分：先看插件在不在，再看凭据能不能读，最后才发真实请求。

**从 GitHub 安装。** git 仓库由 Bun 拉取，写法是 `github:owner/repo`、`git+https://…` 或 `owner/repo`。仓库没有版本号可比，分支指向的提交和已安装的不同时，magpie 才显示有更新。仓库打上 `magpie-plugin` 标签会出现在「发现 → 非官方插件 · GitHub」，前提是仓库根目录有 `package.json`，并且插件加载的文件都提交在仓库里。插件页的搜索和推荐列表只针对 npm 包，这个插件不发布到 npm，所以不在这两项里。

本机记录的 magpie 版本是 0.1.5883，上面用到的钩子所要求的版本都比它早。

### 2.2 opencode-1min 0.3.0

这个包是为 OpenCode 2+ 写的，依赖 `@opencode/plugin` 2.0.30，用 `Plugin.define`、`ctx.provider.transform` 和 `http.request` / `http.response` 两个钩子实现。magpie 调用的是 v1 形式的钩子，这套 API 不在其中，所以它不能直接装进 magpie。

它的做法和本插件有根本区别。它不走 OpenAI 兼容接口，而是把 OpenAI 格式的请求整个改写成 1min 网页端的两个接口：

| 路由 | 上游接口 | 适用条件 | 工具调用 |
| --- | --- | --- | --- |
| `chat` | `POST /api/chat-with-ai`（SSE） | 模型的 `features` 含 `UNIFY_CHAT_WITH_AI` | 在提示词里描述工具，让模型输出固定格式的文本块，再把文本解析回 `tool_calls` |
| `code` | `POST /api/features`（纯文本） | 模型只支持 `CODE_GENERATOR` | 不传工具，纯生成 |

请求头是 `API-KEY: <key>`，整段对话被压平成一个提示词，`temperature`、`top_p`、`max_tokens` 不发送，所有 URL（包括用户自己写的）在发出前被删掉，token 数按字符数除以 4 估算。

它的长处是模型多：把两个公开目录（`GET /models?feature=UNIFY_CHAT_WITH_AI` 和 `GET /models?feature=CODE_GENERATOR`）合并后约有 106 个模型（2026-12-11 实测是 105 个，见第 2.6 节），并且没有任何写死的列表，1min 增减模型时插件自动跟随。它还处理了上游回「not supported for feature」时换到另一条路由重试一次。

它的短处对编码 agent 来说是要害：工具调用是靠提示词模拟的，每次最多调用一个工具，小模型容易格式出错；请求体超过约 512 KB 时直接报 `context_too_large`，不做裁剪；图片被丢弃；删除 URL 会破坏 agent 读到的文档和代码里的链接。

值得吸收的有三点：第二个公开目录（`CODE_GENERATOR`）可以用来补全模型的元数据；「不支持时换路由重试一次」的思路可以用于 M5；它对 SSE 里重复的最终结果事件的处理，在 M5 里会用到。

不建议吸收的：把聊天改走网页端接口、模拟工具调用、删除 URL、压平对话。本插件的 README 记录了 1min 的兼容接口按模型接受哪些参数，实测过 58 个模型，这条通道有原生的工具调用，是编码场景下更可靠的一条。

### 2.3 magpie-teleagent-login 0.2.1

这是一个成熟的 magpie 供应商插件，和本插件是同一种形式，它的结构可以直接对照。它的入口 `index.mjs` 只导出默认的插件函数，其余都在 `lib/` 里，测试用 `bun test`，红线是不发真实网络请求、不启动真实浏览器、不读真实凭据、不打印令牌。

它有几处做法值得搬到本插件里。

**浏览器登录**（`lib/login.mjs`）。它用临时 profile 启动本机的 Chrome、Edge 或 Brave（`--remote-debugging-port=0`），打开登录页，用户在弹出的窗口里自己完成登录，插件通过 CDP 每秒读一次 cookie 和 localStorage，读到令牌后关闭浏览器并删除临时 profile。找不到浏览器或者超时的时候，用户还可以选「手动粘贴令牌」。本插件的登录要过验证码，插件不能代替用户登录，但这种做法可以让用户在浏览器里登录，由插件自己取回 `x-auth-token`，省掉「按 F12、找请求、复制请求头」这一步。

**调用保护**（`lib/guard.mjs`）。每个账号一个 guard：并发上限、每分钟上限、连续认证失败后的熔断，熔断时返回带 `Retry-After` 的 503。它的数值是按上游的风控调的，不能照搬；但 1min 有每分钟 60 次的限制，本插件目前只靠 `maxConcurrency: 4` 让 magpie 排队，没有自己的每分钟计数。

**把上游的错误解释清楚**（`explainFailure`）。上游的 401 并不都表示登录失效，它检查响应正文，给不是登录失效的 401 加上 `x-magpie-sign-in: kept`，并把原因和解决办法写进错误消息。

**其余。** 只读工具 `points` 让 agent 能问「我还剩多少积分」；签到先查状态，已领就短路返回；`usage` 始终带 `signIn: "kept"`，读积分失败不影响模型；README 里有一张「现象、原因、动作」的排查表。

有一点和本插件不同：它把凭据写进自己的数据目录。本插件的令牌存在 magpie 的 `plugin-auth.json` 里，由 magpie 保存，插件自己不写文件，这一点保持不变。

### 2.4 本仓库的现状

| 文件 | 内容 | 状态 |
| --- | --- | --- |
| `index.mjs` | `config`、`auth`（两种登录方式、五个开关、`usage`、`checkin`、`loader`）、`provider.models` | 完整 |
| `lib/rules.mjs`、`lib/request.mjs` | 每个模型的参数规则，请求改写，被拒后重试，裁剪长对话 | 实测过 |
| `lib/models.mjs`、`lib/discover.mjs`、`lib/snapshot.mjs` | 模型发现、排序、快照兜底 | 实测过 |
| `lib/account.mjs` | 网页版的账号、积分、令牌换新、模拟访问 | 接口在 2026-12-11 用真实的令牌实测过，结构和代码一致；签到能否领到积分还没有实测（见第 2.6 节） |
| `test/*.test.mjs` | 103 个离线测试 | 全部通过（本次运行确认） |

README 里写明没有实测的部分：在 magpie 应用的窗口里实际点过登录；带着真实令牌的签到和积分读取；长时间运行；接近上下文窗口的对话；每分钟 60 次限流；2 分钟的生成时限。

另外两点现状：本机的 magpie 没有安装这个插件（`plugins.json` 里没有它）；GitHub 仓库的 `main` 分支停在第一次提交，本地的那次 0.2.0 提交（`fb41286`）比远端多一个提交。

### 2.5 对现有代码的核对结果

核对的依据有两份：magpie 的插件文档，以及本机 `magpie.exe` 里内嵌的插件宿主代码（文档没有写到的行为以它为准）。总体结论是：0.2.0 的结构和 magpie 的约定是对得上的，没有发现会让它加载失败或者登录失败的问题。下面先列核对为正确的地方，再列发现的问题，问题按影响从大到小排。

**核对为正确的地方。**

| 插件里的做法 | 依据 |
| --- | --- |
| 入口只导出插件函数和 `_internal` | 文档：入口模块导出的每个函数都会被当成插件调用 |
| 五个开关用 `auth.options` 声明，用 `input.magpie.option(供应商, key)` 读取 | 文档没有写；宿主代码里有 `optionsOf`，字段为 `key`、`label`、`description`、`default`、`labels`、`descriptions`、`filtersModels`，和插件用的一致 |
| 登录方式用 `password` 类型的提问加 `authorize` 返回 key | 宿主代码里的 `keyAsked`：有这样的提问时 magpie 不再另外问一次 key |
| 签到结果里的 `until`（1min 的一天在太平洋时间零点刷新） | 文档的返回值表里没有这个字段；宿主代码里有，magpie 会在 `until` 之后再签一次 |
| `provider.models` 的第二个参数用了 `signal` 和 `refresh` | 宿主代码调用时传入的是 `{ auth, signal, refresh }` |
| 拿不到模型列表时返回带 `magpie.fellBack` 标记的列表 | 文档和宿主代码都有 |
| 改写正文后去掉 `content-length` | 文档的要求 |
| 只对 GET 请求做连接层面的重试，聊天请求不重发 | 避免重复计费，和两个参考插件的做法一致 |
| `magpie.cardActions` 为 true 时才能列卡片按钮 | 宿主代码里 magpie 交给插件的 `cardActions` 是 true，所以 M4 可以做 |

**发现的问题。**

1. **请求的总大小上限和自动裁剪（影响最大，需要你决定）。** 按 README 的实测，1min 的兼容接口一次最多接受 200 条消息，消息、工具定义和 `response_format` 合计最多 100,000 个字符。而插件列出的模型，上下文窗口是 128,000 到 1,047,576 个 token。100,000 个字符大致只相当于两三万个 token，所以模型标称的窗口远大于接口实际能接受的量，agent 会以为自己还有很多空间。

   现在的做法是超过 95,000 个字符时从最早的对话开始丢，只保留开头的 system 消息和最后一条用户消息之后的内容。这带来两个后果。第一，编码 agent 的系统提示词和工具定义本身就很大，可能还没开始对话就超过了上限，这时裁剪帮不上忙，请求会被 400 拒绝。第二，能裁剪的时候，丢掉的往往是最早的那条用户消息，也就是这次任务本身，而 agent 并不知道上下文已经被改过。

   这两个上限已经在 2026-12-11 用真实的请求确认（见第 2.6 节）。还没有实测的是编码 agent 实际会占用多少字符，M1 要用一个真实的 agent（OpenCode 或 Claude Code）验证。如果属实，有三种处理方式可选：保留第一条用户消息再裁剪别的；超限时不清扫，直接返回一条明确的错误，让 agent 自己压缩上下文；或者把裁剪做成默认关闭的开关。现在的默认值是开启。

2. **不支持工具调用的模型，登录之后可能仍被 magpie 当成支持工具。** 在 `config` 钩子的默认列表里，这些模型写的是 `tool_call: false`。在 `provider.models` 钩子的返回值里（登录之后用的是这一份），没有写任何表示工具能力的字段，只带了一个「无工具」的 `tag`。宿主代码里，模型没有说明工具能力时默认按支持处理。2026-12-11 实测，给这些模型发工具定义时 1min 回 400（见第 2.6 节）。这些模型已经排在最后，所以影响有限。M1 用 `magpie models` 或网关的 `/v1/models` 核对一次即可确认。

3. **令牌换新没有加锁。** `index.mjs` 的 `keepToken` 用 `client.auth.set` 写回新令牌，没有放进 `client.auth.lock`。文档提醒 magpie 可能同时运行两个插件进程，两边同时换新时，如果 1min 的旧令牌只能换一次，账号就需要重新登录。另外，写回失败时新令牌只留在内存里，插件宿主重启后就丢了。这一条是 M3 的内容，改动不大。

4. **只用 API key 的账号，读积分时的报错可能让 magpie 给账号打上标记。** 这类账号没有网页登录令牌，`usage` 返回一段提示重新登录的 `error`，没有带 `signIn`。文档的说法是，没有 `signIn` 而带有 `error` 时，magpie 会标记这个账号。标记之后 magpie 是否还把请求发给它，我没能从文档和宿主代码里确认。两个参考插件的做法是在 `usage` 的所有返回里都写 `signIn: "kept"`。M1 用一个只有 API key 的账号，运行 `magpie quota` 之后再发一条对话请求，就能确认。

5. **输出上限在目录没拿到时没有退回快照（影响小）。** `loader` 里取某个模型的输出上限时只查实时的公开目录，查不到就按接口的上限 32,768 处理。而列出的模型信息里，GPT-4o 和 GPT-4o Mini 的上限是快照里的 16,384。两者不一致。1min 拒绝之后，现有的自动重试会去掉这个字段，所以请求能成功，只是多一次往返。

6. **还没有的功能。** 没有自己的每分钟限流计数，429 的回答原样交给 agent（M3）；没有只读工具和卡片按钮（M4）；模型目录只取了 `UNIFY_CHAT_WITH_AI` 这一个，这把 key 的兼容接口列出 57 个模型（M5）；带图片的请求一律不发送，模型也都按只接受文本声明，这和 README 的实测一致。

**和方案对照，现有版本已经覆盖的部分。** M1 里「在应用里登录、读积分、签到、对话」的代码都已经有了，缺的是实测。M2、M3、M4 要加的功能现在都没有。M5 的两个公开目录，现有代码用了一个。

**值得保留的设计。** 登录时先用 key 试一次 `/models`，不对就不保存；连不上时退回内置快照，并告诉 magpie 这不是刚拿到的列表；缓存按 key 的指纹分槽，不保存 key 本身；插件不写任何文件，没有运行时依赖；令牌失效不影响模型，用的是 `signIn: "kept"`。

### 2.6 在 app.1min.ai 上的实测（2026-12-11）

用 Chrome DevTools 连到已登录的 app.1min.ai，读了网页版自己的脚本，并按插件 `lib/account.mjs` 的写法，用网页版的登录令牌把相关接口发了一遍。令牌和 API key 只在浏览器页面里使用，下面的数字之外没有带出它们的内容。这次实测发了两条成功的小对话请求（GPT-4o Mini，合计约一千个输入 token），其余的请求要么是只读的，要么是被 1min 拒绝的。

**登录。**

- 网页版把登录状态存在浏览器的 IndexedDB 里：数据库 `ai`，表 `keyvaluepairs`，键 `persist:root`。这个值是一段 JSON，其中的 `authentication` 字段又是一段 JSON 字符串，里面的 `currentUser.token` 就是令牌。它不在 cookie 里，也不在 localStorage 里。
- 令牌是一个 JWT，有效期为 7 天。这次看到的签发时间是当天 07:01 UTC，到期时间是 7 天后的同一时刻。令牌里只有账号 id、令牌版本、签发和到期时间。
- 网页版的每个请求都带 `X-Auth-Token: Bearer <令牌>`、`X-App-Version` 和 `X-Client-Platform`。插件写的版本号是 1.10.1，网页版当时是 1.10.4，两者都被接受。不带令牌访问 `/users` 会得到 401，错误码是 `MISSING_AUTH_TOKEN`。
- 登录接口有两个：`POST /auth/login` 要邮箱、密码和验证码；`POST /auth/oauth` 用第三方登录的凭据。所以插件不能替用户用邮箱和密码登录，只能让用户在浏览器里登录。
- 网页登录令牌能读到账号的 API key：`GET /api/teams/{teamId}/keys` 返回 `apiKeyList`，每一项都带着 key 本身（64 个字符）。所以浏览器登录可以同时取回令牌和 API key。

**积分和签到。**

| 接口 | 实测结果 | 和插件的写法 |
| --- | --- | --- |
| `GET /users` | 200。账号、所在团队、团队的积分和套餐、成员的已用积分都在，结构和 `parseUser` 读的字段一致 | 一致。读到的余额是 1,196,977，和网页上显示的 1,196K 相同 |
| `GET /teams/{teamId}/credits` | 200，正文是 `{ credit }` | 一致 |
| `GET /teams/{teamId}/referrals/statistics` | 200。`referralStatistics` 里有 `totalDailyVisitCredit`、`totalReviewCredit`、`totalReferralCredit` | 一致 |
| `GET /notifications/unread` | 200 | 一致 |
| `GET /v1/announcements/active` | 204，没有正文 | 一致，插件按成功处理 |
| `GET /users/notebook` | 200 | 一致 |

网页版打开时，除了上面这些，还会请求 `/models?feature=UNIFY_CHAT_WITH_AI&teamId=…`、`/teams/{teamId}/features/conversations`、`/teams/{teamId}/members`、`/teams/{teamId}/studios`、`/teams/{teamId}/studio-templates`、`/teams/{teamId}/tags` 和 `/teams/{teamId}/features/settings/UNIFY_CHAT_WITH_AI`。插件签到时只重放了 `/users` 和上表后三项。

还没有实测到的是：哪个请求会让 1min 发放当天的登录积分。这个账号累计领到的每日登录积分正好是 15,000，也就是一天的量。测试时按太平洋时间还没有进入新的一天，所以看不到第二次发放。要确认这一点，需要在太平洋时间的下一个零点之后再签到一次，也就是北京时间 16:00 之后（夏令时期间是 15:00 之后）。

令牌换新的接口 `POST /auth/refresh` 没有实际调用，因为它可能让正在使用的令牌失效。从网页版的脚本里看到的是：收到 401 且错误码为 `TOKEN_EXPIRED` 时，发送 `{ expiredToken }`，从回答的 `data.user.token` 里取新令牌；同时有多个请求遇到过期时，只发一次换新请求。这和插件的写法一致。

**聊天接口的限制。**

| 发出的请求 | 1min 的回答 |
| --- | --- |
| 201 条消息 | 400：`Too big: expected array to have <=200 items` |
| 200 条消息 | 200，正常回答 |
| 一条 100,100 个字符的消息 | 400：`expected string to have <=100000 characters` |
| 三条消息，各 40,000 个字符 | 400：`Messages, tools and response format exceed the 100,000 character limit.` |
| 六个工具定义，各 95,000 个字符 | 400，同上 |
| 给 `gpt-6-astra` 发工具定义 | 400：`Tool calling is not supported for this model.` |
| `gpt-4o-mini` 的 `max_tokens` 设为 16,385 | 400：`Output limit exceeds the model maximum of 16384.` |
| 带一个 1min 不认识的字段 `seed` | 400：`Unrecognized key: "seed"` |
| 消息里带图片 | 400：`Invalid input` |

README 里关于限制的说法都成立。字符上限有两种：单个字符串不超过 100,000 个字符，消息、工具定义和 `response_format` 合计也不超过 100,000 个字符。插件在被拒后重试时，匹配的正是这两种说法。

**模型。**

- 公开目录里，`UNIFY_CHAT_WITH_AI` 有 103 个模型，`CODE_GENERATOR` 有 78 个，合并后是 105 个。其中只支持代码生成的只有 2 个（`qwen3-coder-plus` 和 `qwen3-coder-flash`）。
- 这把 key 在兼容接口的 `/openai/v1/models` 上列出 57 个模型，全部在 `UNIFY_CHAT_WITH_AI` 的目录里。目录里另外 46 个模型不在这把 key 的兼容接口列表里，例如 `us.anthropic.claude-*`、`gemini-4-*`、`command-*`。
- 目录里有 1 个模型标记为包含在套餐内，其余 180 个按积分计。
- 目录里多数模型的输入包含图片，但兼容接口实测只接受文本。

**对之前判断的更正。**

1. 之前按 opencode-1min 的说法，认为两个目录合并后约有 106 个模型，兼容接口只有 58 个，差出来的都是只支持代码生成的模型。实测不是这样：只支持代码生成的只有 2 个，差出来的主要是兼容接口没有提供的模型。M5 的内容因此做了调整。
2. 之前认为网页登录令牌读不到 API key。实测能读到。
3. 第 2.5 节第 1 条里的两个上限已经确认。编码 agent 实际会占用多少字符，仍然没有实测。

## 三、技术路线

**聊天通道不变。** 只用 `https://api.1min.ai/openai/v1/chat/completions`。它有原生的工具调用，请求和响应不用做格式翻译，出了问题时 1min 的原话能直接回到 agent 面前。网页端的接口只用于签到和积分，并且只在拿到网页登录令牌的账号上使用。

**凭据只交给 magpie 保存。** API key 和网页登录令牌存在 `plugin-auth.json`，插件不写任何文件。浏览器登录产生的临时 profile 用完即删。

**出站只有一个域名。** 所有请求只发往 `api.1min.ai`。

**测试全部离线。** 网络调用通过 `fetchImpl` 注入，令牌在运行时合成。

**对没有文档的接口保持保守。** 签到和积分依赖的网页版接口不在 1min 的公开文档里，1min 改动网页版时可能失效，所以它们出错时不能影响模型。

## 四、里程碑

### M1 · 0.2.1 · 实机验收

目标：确认 0.2.0 在真实的 magpie 里能用，把 README 里「没有实测」的几项逐条变成实测过或者修好。

这一步以验证为主。除了下面写明要修的地方，发现问题后先记下来，等你确认再改。

| 任务 | 做法 | 完成标准 |
| --- | --- | --- |
| 推送仓库 | 把本地的 `main` 推送到 GitHub | `git ls-remote` 显示远端的 `main` 和本地一致 |
| 按 GitHub 地址安装 | `magpie plugin add github:BrillianceRen/my-magpie-plugin-1min` | 插件出现在已安装列表里，加载的文件都来自仓库 |
| 在沙箱里加载 | 用单独的 `HOME`、`XDG_CONFIG_HOME`、`MAGPIE_DATA_HOME`、`MAGPIE_ADDR` 运行 `magpie.exe plugin add <本文件夹>`，再运行 `magpie.exe plugin --json` | 插件列出两种登录方式和 58 个左右的模型，没有加载错误 |
| 在应用里登录 | 在 magpie 应用的插件页里添加本文件夹，点登录，两种方式各走一遍 | 登录对话框里的提问和按钮显示正常，账号以邮箱命名 |
| 读积分和签到 | `magpie quota`，再点卡片上的签到 | 余额和套餐显示正确；签到能区分「刚领到」和「已领过」 |
| 对话 | `magpie provider test 1min`，再用一个 agent 做带工具调用的多轮对话 | 流式、工具调用、推理内容正常 |
| 限流 | 连续发送超过 60 次小请求 | 观察 1min 回 429 时的状态码和响应头，记进 README |
| 边界 | 一段接近上下文窗口的对话，一份很大的工具定义 | 裁剪生效，agent 看到的错误提示清楚 |
| 真实的 agent | 用 OpenCode 和 Claude Code 各做一次多轮的编码任务 | 记下工具定义占多少字符、从第几轮开始裁剪、裁掉了什么、有没有被 400 拒绝；结果是第 2.5 节第 1 条的决定依据 |
| 只用 API key 的账号 | 用它运行 `magpie quota`，再发一条对话请求 | 确认账号有没有被标记、请求还能不能发出去（第 2.5 节第 4 条） |
| 不支持工具的模型 | `magpie models` 或网关的 `/v1/models` | 确认这些模型在 magpie 里的工具能力标记（第 2.5 节第 2 条） |
文档里的沙箱命令是按 macOS 和 Linux 写的。在 Windows 上，这几个环境变量是否都能让 `magpie.exe` 改用另一个配置目录，要在这一步先确认；确认不了时，先备份 `C:\Users\Brilliance\.config\magpie` 里的 `plugins.json`、`plugin-auth.json` 和 `providers.json`，再直接在应用里添加本文件夹。

实测中如果发现 1min 的网页版接口和 `lib/account.mjs` 里写的不一致，在这里修，并补上对应的测试。

### M2 · 0.3.0 · 浏览器登录

目标：新增第三种登录方式「浏览器登录」，用户在插件拉起的浏览器里登录 1min，插件自动取回网页登录令牌和 API key。原有的两种方式保留。

令牌存放的位置已经实测过（见第 2.6 节）：它在浏览器 IndexedDB 的 `ai` 数据库里，不在 cookie 和 localStorage 里。所以不能照搬 `lib/login.mjs` 读 cookie 和 localStorage 的做法，要通过 CDP 在页面里执行一段脚本，从 IndexedDB 读出来。

| 任务 | 内容 |
| --- | --- |
| `lib/browser-login.mjs` | 探测本机的 Chrome、Edge、Brave（可用环境变量指定路径）；用临时 profile 和随机的调试端口启动；通过 CDP 从 IndexedDB 读取令牌，再用令牌读出 API key；读到或超时后关闭浏览器并删除临时 profile；用完即删，不碰用户日常的浏览器配置 |
| 登录方式 | `type: "api"`，不需要用户再填任何内容；账号里没有 API key 时，提示用户到 https://app.1min.ai/api 创建一把之后重新登录 |
| 桌面环境检查 | 没有图形界面（WSL、SSH、容器）时直接告诉用户改用手动粘贴 |
| 测试 | 浏览器进程和 CDP 调用都注入，测试不启动真实浏览器 |

完成标准：在一台装有 Chrome 或 Edge 的 Windows 电脑上，从点登录到账号卡片显示积分，不需要打开开发者工具。

### M3 · 0.3.x · 限流与续期

| 任务 | 内容 | 完成标准 |
| --- | --- | --- |
| 令牌换新加锁 | `keepToken` 里的换新放进 `client.auth.lock`；锁不可用时退回现在的做法 | 两个 magpie 进程同时发现令牌过期时，只换新一次 |
| 每分钟计数 | 每个账号一个计数器，上限 60 次；超过时排队到下一分钟，而不是把请求发出去等 429 | 单元测试覆盖计数和排队 |
| 429 的处理 | 1min 回 429 时，把 `Retry-After` 或建议的等待时间写进错误消息 | agent 看到的是可以理解的等待提示 |
| 长时间运行 | 让一个会话连续运行数小时 | 没有内存增长，模型列表和目录的缓存按预期刷新 |

计数器的上限要留余量，默认值取 50 左右，并且做成插件选项；登录、模型列表这些不花积分的请求不计入。

### M4 · 0.4.0 · 工具与按钮

| 任务 | 内容 |
| --- | --- |
| 只读工具 `credits` | 无参数、不花积分、不触发签到，返回积分余额、套餐、今天的登录积分是否已领。agent 问「我还剩多少积分」时不用发模型请求 |
| 卡片按钮 | 列出前确认 `input.magpie.cardActions`；「打开 1min 控制台」用 `url` 打开 `https://app.1min.ai`；「立即签到」调用现有的签到逻辑，带回确认提示 |
| 用量的文字 | 检查三种语言下余额和已用积分的显示，令牌失效时的提示写明怎么办 |
| README | 加一张「现象、原因、动作」的排查表，顺序从只读到会花积分 |

### M5 · 0.5.0（可选）· 兼容接口没有提供的模型

实测（见第 2.6 节）：公开目录里有 105 个模型，而这把 key 的兼容接口只列出 57 个。另外 46 个模型不通过兼容接口提供，其中多数是 Claude、Gemini 和 Command 系列。opencode-1min 是通过网页端的聊天接口（`POST /api/chat-with-ai`）使用这些模型的，工具调用靠提示词模拟。

这是一个实验性的功能，默认关闭。动手之前先验证三件事：网页端的聊天接口是否接受 API key；这把 key 能不能用那 46 个模型；回答的质量如何，模拟出来的工具调用是否可靠。验证下来不值得，就取消这个里程碑。

如果做，范围限定为：一个默认关闭的插件选项；这些模型带「无工具」标记排在最后；请求改写和响应解析放在单独的 `lib/web-chat.mjs` 里，不改动现有的请求路径；上游回「不支持」时不做自动换路由，直接把原话交给 agent。

### 分发

只通过 GitHub 仓库分发，不发布到 npm。每次改完代码后的步骤是：运行 `node --test`，改 `package.json` 里的版本号，提交并推送到 `main`。magpie 发现 `main` 的提交变了，就会显示有更新。

要注意三点：`package.json` 必须在仓库根目录；插件加载的文件（`index.mjs` 和 `lib/`）必须都提交在仓库里；从 git 仓库安装的插件没有版本号可比，magpie 比较的是提交。

如果希望仓库出现在 magpie 插件页的「发现 → 非官方插件 · GitHub」里，给仓库打上 `magpie-plugin` 标签即可。2026-12-11 核对时，GitHub 的接口因为访问次数限制没有返回这个仓库的标签信息，所以目前是否已打标签没有确认。

## 五、每个里程碑的共同要求

改完代码运行 `node --test`，全部通过后再改 `package.json` 里的版本号并提交。每次提交前检查：日志里没有 key 和令牌；出站请求只指向 `api.1min.ai`；入口模块只导出插件函数和 `_internal`。

在应用里改了代码后，把插件关掉再打开，修改才会加载。

## 六、风险

| 风险 | 影响 | 对策 |
| --- | --- | --- |
| 网页版的接口没有文档，1min 可能改动 | 签到和积分失效 | 模型和凭据不受影响；出错时卡片上写明原因；相关代码集中在 `lib/account.mjs`，便于适配 |
| 1min 的登录有验证码 | 浏览器登录只能由用户完成验证码 | 验证码由用户在拉起的浏览器里完成，插件只负责读令牌；手动粘贴作为兜底 |
| 1min 调整各模型的参数规则 | 请求被 400 拒绝 | 现有的「被拒后去掉参数重试一次」兜底；在 README 里记录实测日期 |
| 1min 调整限制（消息数、字符数、输出上限、限流） | 长对话被拒 | 现有的裁剪和重试；限制值集中定义在 `lib/request.mjs` |
| 两个 magpie 进程同时换新令牌 | 令牌失效，需要重新登录 | M3 加锁 |
| `auth.options` 不在文档里 | 以后的 magpie 版本可能变化 | 同时兼容 `input.magpie.option`；本机的社区插件也在用，变化时一起暴露 |

## 七、需要你决定的事

1. 现在是否开始 M1。M1 以验证为主，会推送仓库、在你用的 magpie 里安装插件，并用真实的 key 和令牌发请求。
2. 超过 1min 的大小上限时怎么处理（第 2.5 节第 1 条）。可以等 M1 用真实 agent 试过之后再定。
3. M5 做不做。它能让可用的模型从 57 个增加到一百个以上，包括 Claude 和 Gemini 系列，但走的是一条没有文档的网页端接口，工具调用只能模拟。建议先完成 M1 到 M4，再根据验证的结果决定。
4. 浏览器登录时怎么处理 API key。实测网页登录令牌能读到账号已有的 API key，所以可以做到只登录一次。需要你决定的是：账号里一把 key 都没有时，是提示用户去网页上创建，还是由插件替用户创建一把（创建接口是 `POST /api/teams/{teamId}/keys`，会在账号里新增一把 key）。
