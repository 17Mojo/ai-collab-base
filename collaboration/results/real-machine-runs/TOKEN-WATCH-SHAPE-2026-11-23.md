# 跨站掉登录形态分析（N71 收口）

> 数据：`collaboration/results/real-machine-runs/evidence/token-watch-offline.jsonl`
> 范围：55 轮，2026-11-20T23:19:55Z → 2026-11-23T12:36:17Z（每小时一轮，零干扰）
> 复现：`cd chrome-extension && node tests/real-machine/token-watch-shape.mjs`
> 口径测试：`node --test chrome-extension/tests/token-watch-shape.test.mjs`（12 条）

## 1. 结论（三句话）

1. **认证票券的掉登录形态跨站一致**：4 个站点的 8 张票，呈现的是同一对信号 ——
   `creation_utc` 变（被重写）+ `expires_utc` 变（换了一张新票）。
2. **站点级换票不是定时器的产物**：观测期里每一次换票都紧贴我们自己的一次
   `acquire`/`stolen`（接管 profile），换个说法 —— 是我们加载页面把它触发的。
3. **写入者有两层，不是一个**：除各站自己 Set-Cookie 之外，还存在一次
   **站点之下那一层**的批量重写（同一毫秒落 52 条 / 14 个域，且没有一条换票，
   夹在同一 profile 的两次 `browser-attach` 之间）。这一层本扩展碰不到。

## 2. 形态分三类（不是「站与站不一样」，是 cookie 自身属性不一样）

| 类别 | 判据 | 是谁 | 为什么不算「另一种掉登录」 |
|---|---|---|---|
| **A 成对重签** | `rewritten` + `reissued` | tencent `hy_token`/`hy_user`、chatglm `chatglm_token`/`chatglm_refresh_token`、stepfun `Oasis-Token`/`Oasis-Webid`（account + studio 两域） | 这就是掉登录/续期的形态本身，4 个站点共 8 张票 |
| **B 只重写** | 只有 `rewritten` | baidu 系 `BDUSS`（`.baidu.com` / `.apollo.auto` / `.yoojia.com`）、kimi `HMACCOUNT` | 长期票被重写时过期时间没动 —— 没换票，谈不上掉登录 |
| **C 只出现/消失** | 没有 `rewritten` | `chat.deepseek.com/ds_session_id`（`persistent:false`）、`chat.stepfun.com/Oasis-*`（首次登录） | 会话 cookie 关掉浏览器就没了，与掉登录无关 |

A 类覆盖 4 个 host ⇒ `sameShapeAcrossSites = true`。B/C 的差异能被 cookie 自身属性
（有没有 `expires`、是不是会话 cookie）完整解释，不需要假设「这些站掉登录方式不同」。

## 3. 触发源分两层（这一节是本轮的新结论）

### 3.1 站点级：换票，且紧贴我们自己的 profile 接管

55 轮里出现多 host 同轮变动 5 次，剔掉观测口径问题（见 §4.1）之后，
**真正「两个站点各自换票」的只有 round 28 与 round 52**：

| 轮次 | 两个站点写入间隔 | 同轮的进程事件（来自 `correlated[].candidates`） |
|---|---|---|
| 28（2026-11-22） | chatglm 08:06:26.411 → tencent 08:06:43.828（**17.4s**） | tencent 侧 `stolen` @ 08:06:37.145，pid 43134，browser-host |
| 52（2026-11-23） | tencent 09:05:32.581 → chatglm 09:07:07.085（**94.5s**） | tencent 侧 `stolen` @ 09:04:59.242，pid 65856 |

round 22 只有 stepfun 一家换票（`acquire` @ 01:43:35.808，pid 15322，Δ≈1.2s）。

所以「跨站同时」在站点层并不频繁，且**每次都能对上一次我们自己接管 profile 的动作**。
这与 N71 已结案的「不是站点定时事件」互为印证，也解释了为什么 §6 的对策是
「减少非必要页面加载」——每次加载都可能触发一次换票。

### 3.2 站点之下那一层：同一毫秒批量重写，且不换票

round 13 里有一批**不可能是各站分别 Set-Cookie** 的写入。它有两个互补的观测：

**全库读数**（`RESULT-N71-VERDICT-CALIBER-2026-11-21.md:508`，一次性直读 `Default/Cookies`）：

- **52 / 64 条** cookie 的 `creation_utc` 落在 `08:24:39.83x` —— 同一毫秒内、跨 **14 个域**；
- 其中 `chatglm_token` 的 `iat` 是 74 分钟前（07:10:28）⇒ **写入时刻 ≠ 签发时刻**，
  这条不可能是站点刚刚 Set-Cookie 写下的。

**离线巡检读数**（本轮新增，只盯 8–9 个 host，因此是全库的子集）：

- 落点时间戳**完全相同**：`2026-11-21T08:24:39.835Z`；
- 7 条 cookie、跨 **5 个 host**（`.apollo.auto`、`.baidu.com`、`.tencent.com`、
  `.yoojia.com`、`chatglm.cn`）；
- **无一换票**：`reissuedSameRound = []`，7 条谁都没拿到新 `expires_utc`；
- 夹在同一 profile 的两次 `browser-attach` 之间：
  `acquire` @ 08:24:39.202（pid 42249，Δ633ms）与 @ 08:24:40.344（pid 42334，Δ509ms）。

两路观测的分工：全库读数给**规模**（52 条 / 14 域，大到不可能逐站解释），
离线巡检给**过程事件**（两次 attach 之间，把「谁在写」定位到 profile 层）。
`iat ≠ creation_utc` 才是这一节最硬的一刀 —— 它把「站点写」这个解释直接排除。

同一轮里 stepfun 的换票发生在 **~12 分钟之后**（08:36:43 / 08:37:09 / 08:37:10，
对应 `acquire` @ 08:37:38.999 pid 50003 与 `probe-sf-long` @ 08:39:03.600 pid 50986）。
也就是说 **round 13 里有两个互不相关的触发源**，不是一个。

能判定到什么程度：

- **能判定**：写入者在**站点之下**（同一毫秒跨 14 域 + `iat` 早 74 分钟），
  且这一批**不是换票**（没有一条动 `expires_utc`）。
- **不能判定**：具体是谁把整罐重插进去的（工具复制/恢复、换进程重建 store、
  attach 时重插）。元数据只给到时间戳与进程事件两个维度，区分不了这几者。
  本文档早先版本写成「cookie 库被整体重建」，那是**把假设写成了结论**，此处更正为
  「站点之下的批量重写，触发者未定」。
- 值得注意的旁证：`studio.stepfun.com/Oasis-Webid` 落在 `08:24:41.398Z`，
  比那批晚 1.563s —— 同一批操作的时间戳并非严格原子，更像一个秒级窗口内的连续重插。

## 4. 两处「尺子」问题（都真实发生过，都改了口径）

### 4.1 round 12 不是「8 个站点一起登录」，是观测范围刚扩大

`token-watch-offline.jsonl` 前 11 轮只盯 **1–2 个 host**（`chatglm.cn`，
第 11 轮加上 `.www.kimi.com`），第 12 轮起才扩到 8 个。于是第 12 轮那 8 条
`appeared` 里，有 6 条是**刚被纳入观测**，不是登录。

所以 `simultaneousRounds()` 现在为每一轮带上 `watchedHosts`、`rewrittenHosts`、
`reissuedHosts`、`appearedHosts` 与 `scopeJump`（本轮被观测 host 数比上轮多 3 个以上）。
round 12 会被标 `⚠ 观测范围扩大，appeared 不可信`，实际可信的变动只有
kimi + chatglm 两条重写与 chatglm 的换票。

### 4.2 第一版按「host 形态必须完全相同」判，得到「跨站不一致」

**尺子用错了**：形态是**单条 cookie** 的属性，不是站点的属性。一条没有 `expires`
的长期 cookie 被重写时，本来就不会有 `expires_utc` 变化 —— 按 host 聚合再要求
「所有 host 完全相同」，必然把 B 类误判成「另一种掉登录」。现在的判据是
「A 类能否覆盖 ≥2 个站点」，B/C 的差异则要求能被 cookie 自身属性解释。

## 5. 口径说明（为什么不是「再登一次看看」）

打开页面这个动作本身就会让站点重签 token：2026-11-20 的决定性证据是
`chatglm_token` 的 `iat`（站点签发时刻）与 cookie 库的 `creation_utc`（写入时刻）
**相差 973 毫秒**。所以「为了观测而登一次」= 制造一次掉登录，观测会污染被观测对象。

`token-watch-offline.mjs` 因此只读 cookie 库的**元数据**（复制出库再读，不碰浏览器、
不解密 value），每小时的采集对被测对象零影响。§3.1 里「换票贴着 stolen 事件」
这件事，也说明了反向同样成立：**我们的测试动作本身就在制造样本**。

## 6. 边界（这份分析不能回答的）

1. **看不到 Set-Cookie 应答头**：元数据只能证明「cookie 被重写了」，不能直接证明
   「是哪个响应头写的」。§3.1 的机制结论靠的是时间对齐（`iat` 与 `creation_utc`，
   Δ973ms），不是应答头本身。
2. **§3.2 的机制未定**：只知道写入者在站点之下、这一批不换票；「库被重建」与
   「attach 时重插」两种解释在元数据层面**不可区分**。
3. **只覆盖有登录态的 4 个活跃站 + 4 个历史站**（baidu 系、kimi）。冷冻站没有新数据。
4. **`reissued` 与 `rewritten` 不是 1:1**（`.tencent.com/hy_token` 3 次重写 / 2 次重签）：
   有一轮只改了 `creation_utc` 没改 `expires_utc` ⇒ 「重写」不等于「换新票」。
   本分析据此把「有没有换票」当分类依据，而不是把两者绑死。
5. **55 轮不足以证明「每次都一定跨站同步」**：只能说观测期里出现的多站同轮，
   剔掉口径问题后都能对上我们自己的动作，没有一次是站点自发同步。
6. **`correlated` 的匹配窗口偏松**：stepfun 那次最大 `deltaMs` 是 29538（29.5s）。
   §3.1 引用的都是 Δ<2s 的紧匹配，松匹配只用来定位，不当作因果。

## 7. 对后续的意义

- **掉登录不是本扩展能单方面修的**：写入方是站点自己的响应，且形态在 4 个站点一致；
  §3.2 那一层更是在我们触不到的位置。
- 能在我们这边做的还是 N71 早期结论里那两件事：**减少非必要页面加载**
  （每次加载都可能触发换票，§3.1 已证）与**掉登录后快速重登**
  （`login-credential-verdict.mjs` 的判据）。
- 若要进一步坐实「Set-Cookie 应答头」与 §3.2 的机制，需要抓包级证据
  （CDP `Network.responseReceivedExtraInfo`），那是另一条取证线，不在本轮范围。
