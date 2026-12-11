# magpie-plugin-1min

让 [magpie](https://usemagpie.ai)（以及 OpenCode）用上 [1min.AI](https://1min.ai) 的模型：走 1min 官方的 OpenAI 兼容接口 `https://api.1min.ai/openai/v1`，一个 key 就能把 OpenAI、DeepSeek、Qwen、GLM、Mistral、Kimi、Muse 等模型接到 agent 里。

1min 对不支持的参数是**直接回 400**，不是悄悄忽略，所以这个插件的主要工作是：按模型把请求改成 1min 接受的样子，并在被拒时按它的理由补救。

## 它做什么

- **登录**：在 magpie 应用里点 1min 的「登录」。推荐「浏览器登录」：插件弹出一个浏览器窗口，你在里面登录 1min.AI 一次，插件自己取回网页登录令牌和账号里的 API key，不用复制任何东西。另外两种方式是「API key + 网页登录令牌」和「只用 API key」。每次登录都会用 key 试一次 `/models`，不对就不保存。
- **签到**：每天替你「访问」一次 1min 网页版，领每日登录的 15,000 积分；magpie 的账号卡片上有「签到」按钮和「每日自动签到」开关。
- **积分**：在 magpie 的账号卡片上显示积分余额、套餐、每日登录累计和已用累计；卡片上还有一个按钮，打开 1min.AI 的免费积分页。
- **只读工具 `credits`**：agent 问「我还剩多少积分」时，可以直接查余额、套餐和累计领到的每日登录积分，不花积分，也不触发签到。工具的全名是 `<插件短名>_credits`。
- **模型列表**：登录后向 1min 查这个账号能用的模型（`GET /openai/v1/models`）；上下文窗口、最大输出、是否包含在套餐内来自公开目录 `GET https://api.1min.ai/models?feature=UNIFY_CHAT_WITH_AI`。两者都连不上时退回内置快照（取于 2026年12月10日，58 个模型），并告诉 magpie 这不是刚拿到的列表。
- **改写请求**：去掉 1min 不认识的字段；按模型去掉被拒绝的采样参数、`reasoning_effort`、`parallel_tool_calls`、`strict`、`response_format`；把 `developer` 消息改成 `system`；输出长度限制在模型和接口的上限以内。
- **被拒后重试一次**：1min 以 400 指明某个参数时，去掉它（或按它的要求改成 `false` / `none`）再发一次。
- **裁剪过长的对话**：1min 最多接受 200 条消息、100,000 字符（含工具定义）。超出时从最早的对话开始丢，工具调用和它的工具结果一起丢，开头的 system 消息和最后的用户消息保留。
- **只接受文本**：兼容接口不接受图片。请求里带图片时不发送，直接给出一条说明，让 agent 换一个支持图片的模型。
- **排序**：常用的排前面（用户没挑模型时 agent 只看得到前 24 个）；不支持工具调用的模型排最后，带「无工具」标记，可以隐藏。
- 没有依赖，没有磁盘缓存，没有遥测。

## 安装

在 magpie 应用里打开「插件」，点「添加插件」，填入仓库地址：

```text
github:BrillianceRen/my-magpie-plugin-1min
```

命令行的写法相同：

```sh
magpie plugin add github:BrillianceRen/my-magpie-plugin-1min
```

从 git 仓库安装的插件没有版本号可比：仓库 `main` 分支的提交变了，magpie 就显示有更新，点一下或运行 `magpie plugin update` 即可。`magpie plugin` 列出已装的插件；卸载：`magpie plugin rm magpie-plugin-1min`。

## 登录、换 key、查看积分

这些都直接在 magpie 应用里操作，不用命令行。

| 要做的事 | 在应用里的位置 |
| --- | --- |
| 登录 | 「插件」里 1min 那一行的「登录」，或供应商 `1min` 的编辑页。先选一种登录方式，再按提示填写 |
| 积分读不到、签到提示令牌失效 | 回到同一个地方重新登录一次（命令行是 `magpie plugin login 1min`）。这期间模型照常可用 |
| 换一把 API key、补充或更新网页登录令牌 | 再登录一次，填新的 API key（和令牌）。API key 相同的账号会被新的登录替换，不会多出一个账号 |
| 再加一个账号 | 再登录一次，填另一个账号的 API key |
| 查看积分 | 用量页里 1min 账号的卡片：积分余额、套餐、每日登录累计、已用累计 |
| 签到 | 同一张卡片上的「签到」按钮 |
| 每天自动签到 | 同一张卡片上的「每日自动签到」开关；签到时间在 magpie 的设置里（默认 09:00） |
| 插件的开关 | 供应商 `1min` 的编辑页里的「插件选项」，见下面「开关」 |
| 退出登录 | 「插件」里 1min 那一行的退出登录，或 `magpie plugin logout 1min` |

登录时有三种方式：

- **浏览器登录（推荐）**：什么都不用填。插件用它自己建的一个临时浏览器配置打开 https://app.1min.ai ，你在弹出的窗口里登录。这个窗口就是一个普通的浏览器窗口，不带调试或自动化参数，所以谷歌登录和人类验证码都可以在它里面正常完成。登录之后，插件从那个临时配置里找到网页登录令牌，再用令牌读出账号里能用的 API key，然后关掉窗口并删除临时配置，不碰你平时用的浏览器配置。账号里一把 API key 都没有时，插件会在同一个窗口里打开创建 key 的页面，等你创建一把。找不到 Chrome 或 Edge 时，可以用环境变量 `ONEMIN_CHROME_PATH` 指定浏览器的位置，或者换下面两种方式。
- **API key + 网页登录令牌（签到、显示积分）**：填 API key 和网页登录令牌。登录时插件会核对 API key，并用令牌读一次账号，得到的邮箱作为账号的名字。
- **只用 API key（只用模型）**：只填 API key。这样的账号可以用模型，卡片上会提示重新登录才能签到和显示积分。

后两种方式问到的内容都必须填写。API key 在 https://app.1min.ai/api 创建。登录时插件用它试一次 `/models`，1min 不接受就不保存，并把原因显示出来。

**网页登录令牌**用于签到和显示积分。1min 的登录要过验证码，插件不能替你登录，所以用后两种方式时要从已经登录的网页版里复制一次：

1. 在浏览器里登录 https://app.1min.ai ，按 F12 打开开发者工具，切到「网络 / Network」。
2. 刷新页面，点任意一个发往 `api.1min.ai` 的请求（比如 `users`），在「请求标头 / Request Headers」里找 `x-auth-token`。
3. 复制 `Bearer ` 后面的那一整串（以 `eyJ` 开头，中间有两个点），登录时粘贴。带不带 `Bearer ` 都可以。

令牌不是每个请求都换：1min 给的同一个令牌会一直用到它过期（实测一个令牌的有效期是 7 天），所以只需填写一次。过期后插件会用它换一个新的，并写回 magpie 保存的登录信息；换的时候拿着这个账号在 magpie 里的锁，magpie 同时运行的两个插件进程不会各换一次。换不到时（例如你在网页版退出了登录、改了密码或开了两步验证），卡片上会提示重新登录，这期间模型照常可用。

**1min 每次登录都会让之前的登录失效。** 2026年12月11日实测：账号里有两把网页登录令牌时，较早的那把会被 1min 拒绝，错误码是 `TOKEN_REVOKED`。所以你在浏览器里重新登录 1min.AI 之后，插件里保存的令牌就不能再用了，卡片上会显示「网页登录令牌已失效」，签到也读不到积分。这不是故障：在 magpie 里重新登录一次就好。用浏览器登录时，你平时用的浏览器里的 1min.AI 可能需要重新登录。

## 模型

内置快照按厂商分（2026年12月10日）：

| 厂商 | 数量 | 例子 |
| --- | --- | --- |
| OpenAI | 21 | gpt-5.5、gpt-5.6-sol / terra / luna、gpt-4.1、gpt-4o |
| DeepSeek | 2 | deepseek-v4-pro、deepseek-flash |
| Qwen | 11 | qwen3.8-max、qwen3.7-plus、qwen3.7-flash |
| GLM | 5 | glm-5.3、glm-5.3-flash |
| Mistral | 11 | mistral-large-4、magistral-medium-latest |
| Kimi（OpenRouter） | 3 | moonshotai/kimi-k3.1-pro、moonshotai/kimi-k2.7-code |
| Muse（OpenRouter） | 5 | meta/muse-spark-1.3、meta/muse-wonder |

- 文档里写了 72 个模型，测试账号的 key 在 `/openai/v1/models` 上看到 58 个。少的 14 个（gpt-3.5-turbo、gpt-4-turbo、gpt-4.1-nano、gpt-5-mini、gpt-5-nano、o3、o3-mini、qwen-vl-plus、qwen-vl-max、qwen3-max、qwen3-8b、qwen3-vl-flash、qwen3-vl-plus、qwen3.6-max-preview）插件也备好了规则，账号能用时会自动列出来。以你的 key 实际返回的列表为准。
- `qwen3.7-flash` 包含在套餐内（不另扣积分），在 magpie 里标为免费。
- 所有模型都按只接受文本输入声明（名字里带 `vl` 的也一样）。

## 1min 的限制，以及插件怎么处理

| 限制 | 插件的处理 |
| --- | --- |
| 每分钟 60 次请求 | 并发上限设为 4（`package.json` 里的 `magpie.maxConcurrency`），其余交给 magpie 排队 |
| 单次生成最多 2 分钟 | 不做处理；长输出建议开流式 |
| 最多 200 条消息 | 丢掉最早的对话 |
| 消息 + 工具 + response_format 合计最多 100,000 字符 | 裁到 95,000 以内；被拒后裁到 80,000 再试一次 |
| 只接受文本输入 | 带图片的请求不发送，直接说明原因 |
| 输出最多 32,768 tokens（GPT-4o / 4o-mini 16,384） | 取模型上限和接口上限里小的，超出的 `max_tokens` / `max_completion_tokens` 降下来 |
| 只有 `/chat/completions`，没有 `/responses` | 用 `@ai-sdk/openai-compatible` |
| 不认识的字段直接 400 | 只发 1min 文档里的字段：`model`、`messages`、`stream`、`stream_options`、`max_completion_tokens`、`max_tokens`、`temperature`、`top_p`、`stop`、`frequency_penalty`、`presence_penalty`、`reasoning_effort`、`n`、`store`、`tools`、`tool_choice`、`parallel_tool_calls`、`response_format` |
| `n` 只能 1，`store` 只能 false，`stream_options` 只在流式，两个长度字段只能留一个 | 按此处理 |

### 每个模型的参数规则（简表）

规则在 `lib/rules.mjs`，按模型 id 归组再套个别例外：

- **OpenAI reasoning**（gpt-5*、gpt-6*、o*）：不接受 temperature / top_p / stop / frequency_penalty / presence_penalty；接受 `reasoning_effort`（none / minimal / low / medium / high / xhigh）。gpt-5.6-luna / terra / sol、gpt-6-sol、gpt-6-luna、gpt-6.1-terra 带工具的请求必须写 `reasoning_effort: "none"`；gpt-6-astra、gpt-6.1-sol、gpt-6.2-astra、gpt-6.2-sol 不支持工具。o3 / o3-mini 必须省略 `parallel_tool_calls`。
- **OpenAI 其它**（gpt-4*、chatgpt*）：strict 工具要求 `parallel_tool_calls: false`；gpt-3.5-turbo、gpt-4-turbo 不接受 `developer` 消息和 json_schema。
- **DeepSeek**：不接受采样参数、`reasoning_effort`、`parallel_tool_calls`；没有 strict、json_schema。
- **Qwen**：`tool_choice` 只有 auto / none / 指定函数；没有 strict、json_schema；`developer` → `system`。qwen-vl-plus / max 不支持工具。
- **GLM**：`tool_choice` 只有 auto；不接受采样参数、`parallel_tool_calls`；没有 json_schema。
- **Mistral**：`tool_choice` auto / none / 指定函数，另外五个模型（ministral-14b-latest、mistral-large-2512、mistral-large-4、mistral-large-latest、open-mistral-nemo）支持 required；mistral-large-4 不接受 `stop`；助手消息不带 `refusal`。
- **Kimi**：K2.6、K2.7 Code 的 `tool_choice` 全都行、可以 parallel，但没有 JSON 输出；K3.1 Pro 只有 auto / none / required，不能 parallel。
- **Muse**：`tool_choice` 只有 auto，不能 parallel；muse-wonder、muse-ember 不接受 `stop` 和两个 penalty，但接受 temperature / top_p。
- **其它厂商**：什么都不预设，被拒了由自动重试兜底。

## 开关

在 magpie 应用里供应商 `1min` 的编辑页中切换（「插件选项」），或用 `magpie plugin options magpie-plugin-1min` 查看：

| key | 默认 | 作用 |
| --- | --- | --- |
| `safe-params` | 开 | 按 1min 的规则改写请求 |
| `auto-retry` | 开 | 被 400 指明参数时改了再发一次 |
| `trim` | 开 | 自动裁剪过长的对话 |
| `hide-no-tools` | 关 | 不列出 1min 不支持原生工具调用的模型 |
| `insecure-tls` | 关 | 跳过 TLS 证书验证，见下面「证书」一节 |

## 证书

有些电脑上的安全软件会改写 1min 的证书。2026年12月10日在一台装着 Kaspersky 的电脑上实测，拿到的证书链是 `1min.ai ← Kaspersky Anti-Virus Personal Root Certificate`，即 Kaspersky 以自己的根证书重新签发了 1min 的证书。浏览器信任这个根，所以网页正常；magpie 的插件宿主（Bun）不信任它，登录就失败，提示「1min 的证书验证没有通过」。2026年12月11日在同一台电脑上再试，证书已经能通过验证，不需要下面的任何处理。

遇到这个提示时，二选一：

- **推荐**：在安全软件里把 `api.1min.ai`、`app.1min.ai`、`docs.1min.ai` 加入受信任的网站，或关掉它的 HTTPS 检查。这样不用打开任何不安全的开关。
- **临时**：在供应商 `1min` 的编辑页里打开 `insecure-tls` 开关，再登录。打开后网络路径上的程序都可能读到你的 API key 和对话内容。

证书验证失败和连接被重置是两回事：后者插件会重试 3 次（只限登录、模型列表这类不花积分的请求），聊天请求不自动重发，怕重复计费。

## 签到和积分

1min 每天给访问网页版的账号发 15,000 积分（见 https://app.1min.ai/free-credits ），新的一天从太平洋时间零点开始。API key 读不到这些：账号和积分的接口（`GET /users` 等）只认网页登录令牌。

- **签到**：1min 没有单独的「领取」接口，积分是它发现网页版被访问时自己发的。所以插件的签到就是用网页登录令牌把网页版打开时会发的请求发一遍（`/users`、`/teams/{id}/credits`、`/notifications/unread`、`/v1/announcements/active`、`/users/notebook`），再比较访问前后「每日登录积分」的累计数：增加了就是刚领到（显示 `+15,000`），没增加就是今天已经领过。
- **自动签到**：这是 magpie 自己的功能。插件提供了签到钩子，1min 的账号卡片上就有「签到」按钮和「每日自动签到」开关；签到的时间在 magpie 的设置里（默认 09:00）。插件告诉 magpie 1min 的一天在太平洋时间零点刷新，magpie 会在那之后再签。
- **积分显示**：账号卡片上是积分余额、套餐、每日登录累计和已用累计，来自 `GET /users` 和 `GET /teams/{id}/referrals/statistics`。
- 只用 API key 登录的账号没有令牌：积分一栏提示重新登录并选「API key + 网页登录令牌」，签到显示「当前没有签到活动」。
- 包含在套餐内的模型（如 qwen3.7-flash）在 magpie 里标为免费。

这些网页版的接口不在 1min 的公开文档里，是按网页版自己的用法写的，1min 改动网页版时可能失效。网页登录令牌能以你的身份使用整个 1min 网页账号，它只发给 `api.1min.ai`，由 magpie 保存。

## 隐私

- API key 和网页登录令牌只发给 `api.1min.ai`，由 magpie 保存（`plugin-auth.json`）。插件自己不写任何文件。
- 浏览器登录时，浏览器会把一个临时的配置目录建在系统的临时文件夹里。插件会读取这个目录里 app.1min.ai 名下的文件，从里面找到登录令牌；登录结束（成功、失败或超时）后插件把这个目录删掉。它只用来打开 https://app.1min.ai ，不用你平时用的浏览器配置。
- 模型列表和公开目录只在内存里缓存（列表 10 分钟、目录 1 小时），按 key 的 SHA-256 指纹分槽，不保存 key 本身。
- 日志通过 magpie 的 `client.app.log` 写，只记改了什么、为什么重试，不记 key 和消息内容。

## 测试

```sh
node --test     # 或 bun test
```

120 个测试，全部离线（模拟网络请求、浏览器和它写出的文件），不会用到你的 key 或令牌，不会花积分，也不会打开真实的浏览器。

实测过的（2026年12月10日，用测试 key 在浏览器里对 `api.1min.ai` 发的小请求）：58 个模型的列表、上面每个模型的参数规则、200 条消息和 100,000 字符的限制、输出上限、只接受文本、SSE 流式。没实测的：长时间运行、接近上下文窗口的对话、60 rpm 限流、2 分钟生成截止。

登录、积分和限制（2026年12月11日，在已登录的 1min.AI 网页上用真实的令牌和 key）：读账号、读积分、读每日登录统计的接口，它们的请求头和回答的结构；令牌存放在网页的 IndexedDB 里；`TOKEN_REVOKED`；200 条消息、100,000 字符（单个字符串和合计各有一种）、输出上限 16,384、不支持工具的模型、不认识的字段和图片这几种 400。公开目录里 `UNIFY_CHAT_WITH_AI` 有 103 个模型、`CODE_GENERATOR` 有 78 个，合并后 105 个；同一把 key 在兼容接口上列出 57 个模型。

没实测的：浏览器登录的整个过程，也就是由插件拉起真实的浏览器，并从它的临时配置里找到令牌。在真实的浏览器上，这个配置里的文件能否在浏览器开着时读到、令牌在文件里是什么样子，都还没有验证过；验证不了时，登录会提示没有完成，可以换用「API key + 网页登录令牌」。在 magpie 应用的窗口里点登录对话框的样子以应用里看到的为准。令牌换新的接口也没有实测（调用它可能让正在使用的令牌失效）。哪个请求会让 1min 发放当天的登录积分，目前是按网页版的做法推断的。

## 更新

1. 改代码，运行 `node --test`。
2. 在 `package.json` 里把 `version` 加一位（`0.2.0` → `0.3.0`）。
3. 提交并推送到 GitHub 的 `main` 分支。magpie 发现提交变了，就会显示有更新。

## 文件

| 文件 | 内容 |
| --- | --- |
| `index.mjs` | 插件入口：`config` / `auth` / `provider` / `tool` 钩子，包括登录、签到、积分、只读工具和卡片按钮 |
| `lib/browser-login.mjs` | 浏览器登录：拉起浏览器，从页面里读出令牌 |
| `lib/rules.mjs` | 每个模型的参数规则 |
| `lib/request.mjs` | 请求改写与被拒后的补救 |
| `lib/models.mjs` | 模型发现、排序、给 magpie 的形状 |
| `lib/discover.mjs` | 列表与目录的查询和缓存 |
| `lib/account.mjs` | 网页版接口：账号、积分、API key、令牌换新 |
| `lib/snapshot.mjs` | 后备快照 |
| `test/*.test.mjs` | 离线测试 |

## 参考

- magpie 插件文档：https://usemagpie.ai/docs/zh/plugins
- 1min OpenAI 兼容接口：https://docs.1min.ai/docs/api/openai-compatible
- API key：https://app.1min.ai/api ；免费积分：https://app.1min.ai/free-credits
- 参考过 npm 上的 `pi-agent-1min`（它走的是 1min 网页端的协议）；这个插件的聊天只用官方兼容接口，不做逆向。
- 浏览器登录的做法参考了 [magpie-teleagent-login](https://github.com/goodtome/magpie-teleagent-login)（MIT, goodtome）。

## 许可

MIT，见 [LICENSE](LICENSE)。
