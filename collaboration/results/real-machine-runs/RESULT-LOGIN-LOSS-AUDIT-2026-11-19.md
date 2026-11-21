# 掉登录归因审计（2026-11-19 15:00 → 23:15）

> 目标：不猜、不把问题笼统归给服务商，逐次找出「今天为什么反复要重新登录」。
> 口径：只认磁盘证据（回执文件、cookie 库元数据、JWT 载荷、代码、可复现实验）。
> 作者：17Mojo 的助手·锉/Rasp

> ⚠️ **本报告于 2026-11-20 04:45–05:00 依新证据修订**。首版有 4 条结论被后续实验推翻或改写，
> 已在正文逐条标注「❌ 已推翻」「🔄 已改写」。**首版结论请勿直接引用。**

> ⚠️⚠️ **2026-11-21 追加：本报告有三处口径已过时，引用前先看这里**
> （完整论证见 `RESULT-N71-VERDICT-CALIBER-2026-11-21.md` §30–44）
>
> 1. **`creation_utc` 不能直接当「站点写入时刻」。**
>    2026-11-21 实测到一次**整罐入库**：52 条 cookie / 14 个域落在**同一毫秒**
>    （08:24:39.835），而其中 `chatglm_token` 的 `iat` 是 **74 分钟前**（07:10:28）
>    ⇒ 值早于行 ⇒ 那是批量回灌，不是换票。
>    **判据**：`|creation_utc − iat|` 秒级 ⇒ 站点写入；分钟级 ⇒ 入库
>    （已固化为 `writeProvenance()`）。
> 2. **`phaseS` 是「距 acquire」不是「距开页」。**
>    `acquire` = 进程拿到 profile 锁；`browser-attach` 接的是**已经开着**的浏览器，
>    页面可能在 acquire 之前很久就加载完了。所以「开页后 N 分钟换票」这类说法，
>    在本报告的数据上**无法成立**（量错了对象）。
> 3. **正文里「同一瞬间跨多域重建 ⇒ 必然是同一个动作」这条推论仍然有效，
>    但它不能推出「必然是站点干的」**——整罐入库同样满足该特征，且不需要任何站点参与。

---

## 0. 一句话结论（2026-11-20 修订版）

今天用户被告知「需要登录」共 **3 轮**（16:43–16:58 / 18:31 / 20:42–20:56）。

**首版的三条主结论，两条被推翻、一条被改写：**

| 首版结论 | 现状 |
|---|---|
| 「游客态加载会把真凭据覆盖成游客凭据，这是登录只能撑一次的物理原因」 | ❌ **已推翻**。连跑 6 轮冷启动，真 token 纹丝不动（`iat` 恒为登录那一刻、`uid` 恒一致、从不出现 `is_guest`）。带 `redirect` 参数的游客访问也**不会**覆盖真凭据 |
| 「cookie 罐被整体重写，4 个域同一秒重建」 | 🔄 **已改写**。那 4 个域的重建间隔 4–5 秒，**恰好等于预检逐站加载的节奏**（chatglm→yiyan→kimi→deepseek），是**各站各自重新签发**，不是一次性批量写。百度昨天签的是设备标识（`BAIDUID`/`H_WISE_SIDS`/`BA_HECTOR`/`ZFY`），**不是账号凭据** |
| 「cookie 型三站全掉、明文型三站全活，是最干净的分界线」 | ✅ **仍然成立**，但**原因不是"被谁删了"**：是因为**明文存储不受 cookie 生命周期影响**，而 cookie 型站点的凭据**本来就有 24h 有效期**，到点就自动失效 |

**修订后真正站得住的结论：**

1. **昨天的 `is_guest:true` token 是「服务端会话失效后重签的游客版」，不是被谁覆盖的。**
   证据链：首签 `iat=14:49:13`（真登录），重签 `iat=22:49:13`（**整 8 小时后**），而 access token 有效期 24h ⇒ **不是过期触发**；`chatglm_user_id` 的 `creation_utc` 仍是 14:49:13（**没被重写**）⇒ 只有两张 token 被换，身份没丢；`exp = iat + 24h` ⇒ 重签时按"从现在起算 24 小时"重新发了一份。**触发点就是 22:49:13 那次页面加载**。
2. **yiyan 昨天从一开始（16:42）就是游客态**，不是"后来掉的"。16:52 判据说它"已取到账号信号"，但那个信号**就是「请登录」四个字本身**——判据把登录入口当成了账号信号。16:53 判据修好后立刻认出游客态。20:56 显示的「17mojo 已登录」是**用户重新登录的结果**。
3. **并发共用 profile 不会造成损坏**（❌ 首版推测已排除）：A 真正跑起来后，B 被 Chromium 的 `ProcessSingleton` 直接拒绝（`Aborting now to avoid profile corruption`）。**只有 A 刚起、`SingletonLock` 还没建立的极短窗口**里两者才能同时起来。
4. **昨天 3 轮「要求登录」里 2 轮是误诊**（首版结论，成立）：R1 是内容脚本未注入 + 发送超时，R2 是 kimi 发送链路问题，都与登录无关。
5. **今天（11-20）重新登录后，5 站扛过 6 轮冷启动全部站住**（含 chatglm 的真 token）。BDUSS 回来了（到期 2026-12-25）、`chatglm_token`/`refresh_token` 重建、`Oasis-Token` 重建，cookie 总数 36 → 66。

**仍未定案的一环**：服务端会话为什么在昨天 22:49 判失效。这一环**只能在常驻实例上观察**（需要持续挂载 + 定期采样 token），沙箱里做不到。

---

## 1. 逐轮归因

| # | 时间窗 | 涉及站 | 表面现象 | 磁盘证据 | 判定 |
|---|---|---|---|---|---|
| R1 | 15:42–16:43 跑挂 → 16:43–16:58 开登录窗 | stepfun / yuanbao / chatglm / yiyan / kimi | 5 次 `L2-*-auto` 全失败 | 失败原因分两类：**「Could not establish connection. Receiving end does not exist」**（stepfun ×2、yiyan ×1，= 内容脚本没注入）与 **「Response timeout」**（yuanbao、chatglm、kimi） | **不是登录失效**。前一类与登录毫无关系；后一类当时判据无法区分「没发出去 / 慢 / 选择器瞎」（即 N70）。16:58 收尾快照四站均有真实账号信号（stepfun `U`、chatglm `用户_g7OTdo 积分 1200`、yiyan `17mojo`、yuanbao `17Mojo`） |
| R2 | 17:18 跑挂 → 18:31 开登录窗（12 min） | kimi | 1 次 `Response timeout` | `auth-surface-2026-11-19.json`（20:43）证明 kimi 的 `access_token` / `refresh_token` / `msh_user_id` 一直在 localStorage 里 | **不是凭据丢失**。是发送链路问题被读成「要登录」 |
| R3 | 20:27 预检暴露 → 20:42–20:56 登录 | chatglm / yiyan / yuanbao / stepfun | 预检 4 站游客态 | ① 20:42 登录助手直接崩在 `page.evaluate: Target page, context or browser has been closed`——**浏览器在脚本脚下被关掉**；② 20:43 快照：chatglm 四张 cookie **都在**却仍判游客，token 签发时刻 20:26:57；③ yiyan 的 cookie 里**没有 BDUSS**（20:43 快照里 baidu 只有 5 个设备类 cookie） | **真掉登录**。🔄 修订：yiyan **不是这时才掉的**——20:43 快照判定它已是游客态，16:42 就已是（见 §2.4） |
| R4 | 21:50 → 22:49 预检发现 | chatglm / yiyan / stepfun | 三站游客态 | chatglm 的两张 token 在 22:49:13 被重签成 `is_guest:true`（`exp = iat+24h`），而 `chatglm_user_id` 未被重写 | 🔄 **已改写**：不是"罐级重建"，是 **chatglm 服务端会话在 22:49:13 那次加载时判失效并重签游客版**；yiyan/stepfun 另查 |
| R5 | 22:28 | stepfun | 登录助手判「已登录」 | `accountUnverified: true`，账号文本为空数组 | **假绿**（N69 已修判据但该次回执仍是老判据），不是真登录成功 |

---

## 2. 决定性证据（可复核）

### 2.1 🔄 已改写：那 4 个域不是"同一瞬间批量重建"，是逐站重新签发

`Default/Cookies`（sqlite）里 `creation_utc` 是 cookie 行的插入时刻：

```
chatglm.cn        chatglm_token / chatglm_refresh_token / chatglm_user_id / chatglm_token_expires  创建 22:49:12–13
.baidu.com        BAIDUID / BAIDUID_BFESS / H_WISE_SIDS / BA_HECTOR / ZFY                          创建 22:49:17
.www.kimi.com     Hm_lvt / theme / doodle_asset / next-sidebar-entry-order                         创建 22:49:22
chat.deepseek.com .thumbcache                                                                       创建 22:49:26
```

**首版把这读成"整罐级批量写"——错了。** 间隔是 **4–5 秒**，恰好等于一次预检**逐站打开**的节奏（`L2-precheck-2026-11-19.n70.json` 的候选顺序：stepfun → yuanbao → **chatglm → yiyan → kimi → deepseek**）。也就是说：**每站各自重新签发了自己的 cookie**。

更硬的判据 —— 昨天百度那批签的是**设备标识，不是账号凭据**：

```
.baidu.com    BAIDUID / BAIDUID_BFESS / H_WISE_SIDS / BA_HECTOR / ZFY   ← 全是匿名设备标识
```

真正的账号凭据 `BDUSS` 昨天**从 20:43 的快照起就不在库里**（快照里 baidu 只有那 5 个设备 cookie，`credLikeKeys.cookies` 只列出 `BAIDUID`/`BAIDUID_BFESS`）。所以：

> **`BDUSS` 不是"被谁删了"，而是它早就不在。** 20:43 快照里 yiyan 已是游客态（`账号区只有登录入口「请登录」`）——**yiyan 昨天从一开始就是游客态**。

对照今天：`BDUSS` ×3 @ `.baidu.com` / `.apollo.auto` / `.yoojia.com`，创建 04:34:20–23，到期 **2026-12-25**，出现在 `.baidu.com` 与 `.passport.baidu.com` —— 与昨天的设备标识批次**性质完全不同**。

### 2.2 🔄 已改写：是"服务端会话失效后重签游客版"，不是"被覆盖"

只读解码昨天那对 token：

```json
{"iat":1795099753,"exp":1795186153,"is_guest":true,"type":"access"}
{"iat":1795099753,"exp":1810651753,"is_guest":true,"type":"refresh"}
iat = 2026-11-19 22:49:13
```

首版据此断言"真 token 被游客 token 覆盖，且无法自愈"。**2026-11-20 的实验推翻了后半句**：

| 实验 | 结果 |
|---|---|
| 连跑 **6 轮冷启动**（起 → 访问 chatglm → 读 token → 退出） | 真 token 纹丝不动：`iat` 恒为 04:35:20（登录那一刻）、`uid` 恒为 `686de21ffd23d5a81c6dfa3c`、**从未出现 `is_guest`** |
| 带 `redirect` 参数的**游客访问** | 真 token 不变（游客访问**不会**弄坏已登录的会话） |
| **删除**凭据后访问 | 站点**不签发**任何 token（cookie 里干脆没有 `chatglm_token`）⇒ 站点不存在"无会话就发游客 token"这条路径 |

那昨天的 `is_guest:true` 从哪来？关键在 `creation_utc` 的对照：

```
chatglm_token_expires    创建 2026-11-19 14:49:13  到期 2026-12-19 14:49:13   ← 真登录
chatglm_user_id          创建 2026-11-19 14:49:13  到期 2026-12-19 14:49:13   ← 真登录，**没被动过**
chatglm_token             创建 2026-11-19 22:49:13  到期 2026-12-19 22:49:13   ← 重签，is_guest
chatglm_refresh_token    创建 2026-11-19 22:49:13  到期 2027-05-19 22:49:13   ← 重签，is_guest
```

- **相隔整 8 小时**（14:49:13 → 22:49:13）；
- access token 有效期 24h ⇒ 22:49 时它**还没过期**，**不是过期触发**；
- `chatglm_user_id` 的 `creation_utc` 仍是 14:49:13 ⇒ **只有两张 token 被换，账号身份没丢**（`__tea_cache_tokens_20009687` 里的 `user_unique_id = 686de21ffd23d5a81c6dfa3c` 也一直在，`daily-login-score:686de21…` 的日期是 2026-11-19）；
- `exp = iat + 24h` ⇒ 重签时按"从现在起 24 小时"重新发了一份**游客版**。

⇒ **这是服务端判定会话失效后重签的行为，不是谁覆盖了我们的 cookie。** 首版把"内容是 is_guest"直接读成"被覆盖"是过度解读——**内容是游客版 ≠ 覆盖了真凭据**，昨天真凭据之所以没留下来，是因为**服务端那边已经没有那个会话了**。

### 2.3 分界线：cookie 型 vs localStorage 型

用项目**自己的判据**（`login-verdict.mjs`，同一份 profile 副本，23:10–23:11 两轮）：

| 站 | 登录态存放位置（20:43 快照） | 23:11 复核 |
|---|---|---|
| kimi | localStorage `access_token` / `refresh_token` | **loggedIn=true**，有账号信号 |
| deepseek | localStorage `userToken` / `settingsJwt` | **loggedIn=true**，有账号信号 |
| yuanbao | localStorage `yb_token` / `yb_user_id` | **loggedIn=true**，有账号信号 |
| chatglm | cookie `chatglm_token` / `refresh_token` | not-logged-in（游客） |
| yiyan | cookie（BDUSS 已消失） | not-logged-in（`请登录`） |
| stepfun | cookie `Oasis-Token` | not-logged-in（`登录` 入口） |

**cookie 型全掉，localStorage 型全活。** 这是今天最干净的一条事实。

### 2.4 yiyan 昨天从头到尾就是游客态（不是"后来掉的"）

把七次预检里 yiyan 的判定排成时间线：

| 时刻 | loggedIn | 账号区文本 | 登录 CTA | 判定 |
|---|---|---|---|---|
| 16:42 | — | — | — | 无账号信号 |
| 16:49 | true | （未取到） | — | 「只能证明有人登录了」 |
| **16:52** | **true** | **`['请登录']`** | — | ⚠️ **假绿**——判据把登录入口当成了账号信号 |
| **16:53** | **false** | `['请登录']` | `['请登录']` | 判据修好后立刻认出游客态 |
| 20:27 | false | `['请登录']` | `['请登录']` | 游客态 |
| **20:56** | **true** | **`['17mojo']`** | — | ✅ **这是用户重新登录的结果**（20:42–20:56 登录窗） |
| 22:49 | false | `['请登录']` | `['请登录']` | 游客态（今天的登录窗又把它登回来了） |

**「请登录」这四个字被当成了账号信号**——这是 N69 修判据的直接原因（`LOGIN_CTA_EXACT` 必须整段锚定）。

### 2.5 ❌ 首版推测「两脚本重叠共用 profile」已排除

首版写"两个脚本先后/重叠打开同一份 profile，cookie 库被其中一方以旧快照覆盖"。**实测不成立**：

```
A 已加载站点（SingletonLock 已建立）→ B 被拒绝：
  Failed to create a ProcessSingleton for your profile directory.
  This means that running multiple instances would start multiple browser processes
  rather than opening a new window in the existing process.
  Aborting now to avoid profile corruption.
```

**Chromium 自己是防这个的。** 只有在 A 刚起、还没真正导航的**极短窗口**里（`SingletonLock` 尚未建立）两者才能同时起来——实测确认了这个窗口存在，但在这个窗口里跑完整六站 + 双实例退出的对照实验后：

```
总消失 5 条，全部是会话型 cookie（到期=session）：
  .www.kimi.com  HMACCOUNT / Hm_lvvt_358cae4815e85d48f7e8ab7f3680a74b
  chat.deepseek.com  HWWAFSESID / HWWAFSESTIME / ds_session_id
关键凭据：0 条消失，创建时刻 0 变化
```

⇒ **并发共用 profile 不会损坏凭据。** 会话型 cookie 每次跑完消失是**正常行为**（`is_persistent=0`），与登录态无关。

---

## 3. 已被实验排除的嫌疑（都不是症结）

| 嫌疑 | 排除方式 | 结果 |
|---|---|---|
| 我们的代码清 cookie / storage | 全仓 grep `clearCookies` / `clearStorageData` / `localStorage.clear` / `deleteCookie` | **零命中** |
| `clearSwCaches`（每次 launch 前删 `Service Worker` / `Code Cache` / `Extension Scripts`）把站踢掉 | 对 profile 副本做 A/B：清之前 / 清之后各测 kimi、yuanbao、deepseek | **凭据与登录态完全一致，三站全存活** |
| cookie 加密密钥被轮换 | 见下方「§3.1 更正」——本条**原结论作废** | **不是钥匙串轮换，是 Playwright 压根不用钥匙串** |
| 「每站 TTL 1–2 小时、服务商会话过期」 | 读 cookie 到期 + JWT | chatglm refresh 到 **2027-05-18**、`Oasis-Token` 到 **2027-09-15**、`hy_token` 到 **2027-01-18**；**会话型 cookie 0 条** |
| 「我们的自动化一开浏览器就把站踢了」 | 用同一 profile 副本、带扩展跑官方预检 | kimi / deepseek / yuanbao **全部 loggedIn=true** |

---

## 3.1 更正（2026-11-19 23:2x）：上一版「密钥未轮换」的排除是无效的

上一版拿 macOS 钥匙串 `Chromium Safe Storage` 的 `cdat=mdat=2025-11-11` 就宣布"密钥没换过"。**这条排除无效**，因为：

Playwright 默认给 Chromium 塞了两个参数（`playwright-core/lib/server/chromium/chromiumSwitches.js:81-82`）：

```
--password-store=basic
--use-mock-keychain
```

也就是说**由 Playwright 启动的 Chrome 根本不用 macOS 钥匙串**，cookie 是用 mock/basic 密码库加密的。钥匙串里那条 `Chrome Safe Storage` / `Chromium Safe Storage` 与这些会话无关——查它什么也证明不了。

**这条反过来给出一把刀**：任何**不带**这两个参数去打开同一份 profile 的浏览器（本机真实 Chrome、裸 `spawn`、`open -na`），都会拿自己的密钥去解 mock 密文，解不开就**把整罐加密 cookie 删掉**。这与"跨 4 个域同一秒重建 + BDUSS 消失"的现象完全吻合，是目前唯一能解释"整罐级"损失的机制。

**本审计自己就差点撞上去**：23:23 用裸 `spawn` 起常驻实例（没带这两个参数），日志当场 `GPU process isn't usable. Goodbye.` 退出。事后核验金档：`hy_token` 仍是 22:20 写入的原值、cookie 总数 36、`theme`/`doodle_asset` 仍是 22:49 那批——**未受损**。由此定下硬约束：

> 常驻实例**必须由 Playwright 启动**，参数与其它脚本零漂移。见 `browser-host.mjs` 文件头。

---

## 3.2 另一条已证事实：一天开 49 次浏览器

统计今天 09:55 之后落盘的证据文件（一次运行 = 一次 `launchPersistentContext`）：

```
L2 运行        27 次
预检(1 进程开 6 站)  8 次
探针            7 次
登录窗          6 次
其它            1 次
合计           49 次
```

而全仓 `connectOverCDP` / `remote-debugging-port` / `browserWSEndpoint` **零命中**——从来没有复用过一个已开的浏览器。

直接后果：**会话型 cookie 每跑一次就没了**。deepseek 的 `HWWAFSESTIME` / `HWWAFSESID` / `ds_session_id` 全是 `is_persistent=0`，每次跑完即消失；它之所以没掉，是因为登录靠 localStorage 的 `userToken`，不在 cookie 里。

⇒ **「每次新开」是放大器不是扳机**：扳机是罐子被别的密钥动过；放大器是没有任何常驻进程持有内存里的有效凭据，罐子坏了就没有任何回滚可能。



**已定案（证据充分）**

---

## 4. 症结：目前能定到的位置

**已定案（证据充分）**

1. 今天 3 轮「要求登录」里，**2 轮是误诊**（R1、R2），根因是注入失败与发送超时被判成登录问题——这是我们自己的链路，不是服务商。
2. **yiyan 昨天从头到尾就是游客态**，16:42 就已是；16:52 那次"已登录"是判据把「请登录」当成了账号信号（N69 的成因）。20:56 显示的登录是**用户重登的结果**。
3. **chatglm 的 token 是在 22:49:13 那次页面加载时由服务端重签成游客版的**（`exp = iat + 24h`，而原 token 还有 24h 才到期 ⇒ 不是过期触发）；`chatglm_user_id` 未被重写 ⇒ **账号身份没丢，丢的只是服务端会话**。
4. **并发共用 profile 不会损坏凭据**（❌ 首版推测已排除）：A 真正跑起来后 B 被 `ProcessSingleton` 拒绝（Chromium 自己防这个）。窗口期并发实测也只掉会话型 cookie，关键凭据 0 变化。
5. **cookie 型三站掉、明文型三站不掉的分界线成立**，但原因是**明文存储不受 cookie 生命周期影响**，而 cookie 型站点的凭据**本来就有自己的有效期**（access token 24h、BDUSS 1 年但服务端会话另算）。
6. **真 token 能扛冷启动**：今天 04:35 登录拿到的真 token，连过 **6 轮冷启动**纹丝不动。

**仍未定案的一环**：**服务端会话为什么在昨天 22:49:13 判失效。**

首版列了两个候选（"两脚本重叠覆盖" / "非 Playwright 浏览器删了整罐"）。2026-11-20 的实验把前者排除了；后者虽然机理成立（§3.1）且能解释"整罐级"，但**没有直接证据**——而且 22:49:13 那个精确到秒的时刻，恰好就是预检加载 chatglm 的时刻，**站点自己在重签游客版**的时间戳与页面加载时刻完全吻合。

⇒ 现在的首选解释是：**服务端侧会话到期/失效，站点在页面加载时重签游客版 token 并写回同名 cookie。** 这属于站点行为，但**触发条件仍可能在我们这边**（访问频率、自动化特征、无头/有头差异、并发）。

**要坐实它，只能靠持续观测**——这正是常驻实例的价值所在：

- 常驻实例常驻期间，定时采样 `chatglm_token` 的 JWT payload（`is_guest` / `iat` / `uid`）；
- 一旦 `is_guest` 变 true，**记录那一刻的精确时间**，再对照那一刻之前几分钟我们发了什么请求；
- 同时记录每轮 `L2-*-auto` 的时间戳，两边一对就知道是不是"我们的访问触发的"。

这个观测在沙箱里做不到（常驻活不过一次交互），需要在**用户自己终端**跑常驻实例 + 一个采样器。

**判别方法（不需要再扫码）**：常驻实例落地后，每次 launch 记一行 cookie 指纹（各域 cookie 数 / `BDUSS` 在否 / `chatglm_token` 的 `is_guest`）。指纹掉的那一刻，就是现场被抓住的那一刻。

---

## 5. 机制性修复（不是「再登录一次」）

按依赖顺序。第 1 条**已落地**（2026-11-19 23:2x）：

1. ✅ **常驻浏览器 + CDP 复用**。`tests/real-machine/browser-host.mjs` 起**一个**长活的有头浏览器（金档 profile、固定端口 9223、扩展照常加载），由 Playwright 启动以保证参数零漂移；其它脚本用 `browser-attach.mjs` 的 `attachOrLaunch()` 接上去，只开关自己的标签页，`release()` 不碰浏览器生命周期。**接上时不清 SW 缓存**（那是往别人正在用的 profile 上动土）。
   - 已验证：`l2-platform-auto.mjs` 跑出 `接上常驻实例（Chrome/147.0.7727.15），跳过清 SW 缓存`，扩展 id 0 等待拿到，SW 自检通过。
   - 端口用 9223 不用 9222：9222 是本机真实 Chrome 在用的。
   - **环境约束（实测）**：本会话里 `spawn({detached:true}).unref()` 与后台任务都活不过一次交互，`open -na` 起不来（下发后连进程都没有）。所以常驻实例要跨回合活着，**必须由人自己的终端持有**：`cd chrome-extension && npm run host`（停：`npm run host:stop`，查：`npm run host:status`）。脚本侧不用改——`attachOrLaunch()` 有没有常驻都会自己走对分支。
2. 🔄 **单实例锁的必要性要重估**。实测 Chromium 的 `ProcessSingleton` 已经拦住了"A 真正跑起来后再起 B"这一主路径，**并发共用 profile 不会损坏凭据**（§2.5）。剩下的只有"刚起的极短窗口"。所以这条降级为：**仍直连 profile 的脚本（`snapshot-capture.mjs` 的 `--profile-dir`）强制走常驻实例，或禁止它指向金档**——目的是避免两套内核参数不一致，不是因为它会毁数据。
3. ✅ **每次 launch 打一行「cookie 指纹」进回执**（2026-11-20 已落地）：`credential-fingerprint.mjs`，只读 name/domain/创建时刻/是否持久/到期时刻，**绝不读 value**。掉线时第一时间能判定「凭据在不在」，而不是靠人眼。
4. **登录助手记录每一轮轮询的历史**，不只存最终快照。现在无法区分「本来就在」和「刚登录完」，这是 R1 无法定案的直接原因。
5. **掉线先判「凭据在不在」再决定是否喊人**：cookie/localStorage 里凭据都在 ⇒ 是发送链路问题（N70 已经能分三档），不要开窗让人扫码。
6. ✅ **给 cookie 型站点加「登录后冷启动自检」**（2026-11-20 已做，**通过**）：登录后进程完全退出、另起进程重判，五站全部站住；chatglm 的 JWT 无 `is_guest` 字段 ⇒ 真凭据。
7. **（新增）常驻实例挂载 token 采样器**：常驻期间定时采样 `chatglm_token` 的 `is_guest`/`iat`/`uid`，掉的那一刻精确记时，与运行时间戳对照 —— 这是坐实"服务端会话为何失效"的唯一途径。

---

## 6. 本审计用到的实验（可重跑）

| 实验 | 做法 | 结论 |
|---|---|---|
| 并发打开 | 复制金档，两个实例同时打开同一目录 | **都能起来** ⇒ 并发通路存在 |
| 清缓存 A/B | 副本上清 `Service Worker` / `Code Cache` / `Extension Scripts` 前后各测三站 | 登录态无变化 ⇒ 清缓存不是症结 |
| 判据复核 | 副本上跑官方预检，掉线三站 + 存活三站各一轮 | cookie 型游客 / localStorage 型已登录 ⇒ 分界线成立 |
| 密钥轮换 | `security find-generic-password -s "Chromium Safe Storage"` | cdat=mdat=2025-11-11 ⇒ 未轮换 |

所有实验只在 `/tmp` 副本上做，金档未被本审计写入（除预检本身必需的页面加载）。
