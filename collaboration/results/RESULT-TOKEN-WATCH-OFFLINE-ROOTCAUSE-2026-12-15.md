# RESULT — 零干扰凭据观测器 items=0 根因取证（2026-12-15）

> **范围**：只读取证。**未修改任何代码或配置**；**未打开浏览器**；未跑 login-helper / l2-platform-auto /
> token-watch / 任何探针（只跑了 `token-watch-offline.mjs --once` 与 `token-watch-verdict.mjs`，
> 两者均为只读分析）。
>
> **触发**：定时观测器「聊天站凭据零干扰观测」第 374 轮仍报 `items=0`。连查 201 轮空读数，
> 本报告给出根因与可执行结论。
>
> **冻结令遵守**：`docs/SOURCE-OF-TRUTH.md` §6「不加新探针、不加新 gate、不加新台账条目」——
> 本报告**只取证 + 提建议**，未新增任何探针/gate/台账条目。

---

## 1. 结论（先给判断）

**观测器没坏，是观测目标错了。** 三个独立事实叠在一起：

| # | 事实 | 证据 |
|---|---|---|
| 1 | 观测器盯的 profile 里**一条关键凭据都没有** | `rm-qianwen-l2-profile/Default/Cookies` 共 6 行，**全是 Google 系**（gemini/google），与白名单 9 条交集为空 |
| 2 | 白名单 9 条凭据在 **2026-12-05 20:01 CST 被整批清掉**，此后**从未回来** | r173 → r174 之间 13 条 `vanished`；r174 至今 items 恒为 0 |
| 3 | 那 13 条**不是到期消失**，是被批量删除 | 13 条**全部 `persistent=true`**，名义有效期到 2026-12 ～ 2027-12，**没有一条**在消失时刻已过期 |

**★ 附加根因（比前三条更硬）：观测器盯的 profile 根本不是主线在用的那个。**

- 观测器默认 profile：`rm-qianwen-l2-profile`
- 主线（W-D2 / L2-c）外部走查 profile：`rm-wd2-external-profile`
  （`docs/EXTERNAL_USER_SESSION_RUNBOOK.md:103,114,191`、`collaboration/results/RESULT-DUCK-UNFREEZE-WD2-2026-12-10.md:33,40,46`）

⇒ **即便那 13 条凭据还在，观测器盯的也是一个主线上没人再碰的旧 profile。**

> 🔧 **[r376 修正 · 方向性错误]** 上面这段「★ 附加根因」**结论错了**，而且它把整份报告的
> 建议带偏了。**建议 A（切到 `rm-wd2-external-profile`）方向也是错的** —— 详见下面。
>
> **错 4 · 「观测器盯的 profile 不是主线在用的那个」不成立。**
> 观测器默认的 `rm-qianwen-l2-profile` **正是聊天站登录态该在的 profile**：
>
> | 事实 | 磁盘证据 |
> |---|---|
> | `login-helper.mjs`（人扫码登录）写进的就是它 | `chrome-extension/tests/real-machine/login-helper.mjs:13,86` |
> | `l2-qianwen-auto.mjs`（千问自动流程）用的就是它 | `chrome-extension/tests/real-machine/l2-qianwen-auto.mjs:51,82` |
> | `credential-fingerprint.mjs` 的默认 profile 也是它 | `chrome-extension/tests/real-machine/credential-fingerprint.mjs:24` |
> | 观测器默认 profile 与它一致 | `chrome-extension/tests/real-machine/token-watch-offline.mjs:70-71,83` |
>
> ⇒ **观测器没盯错 profile，它盯的正是登录流程写凭据的那个 profile。**
> ⇒ r374 把 `rm-wd2-external-profile`（**W-D2 外部走查**专用）当成了「聊天站主线」，
> 这是一次**张冠李戴**：`rm-wd2-external-profile` 是给真人外部走查用的临时 profile，
> 里面本来就只有访客埋点（实测 10 条，全 `.tencent.com` 埋点 + `yuanbao` 访客 cookie）。
>
> **错 5 · 建议 A「切到 `rm-wd2-external-profile`」会让观测更瞎，不是更好。**
> 实测该 profile：cookie 10 条（全埋点）、localStorage 0 条凭据键
> ⇒ **切过去 = 从「空集」切到「另一个空集」**，一条变化也测不到。
>
> **错 6 · 真正的根因是「尺子缺了一角」，不是「盯错了对象」。**
> 观测器**只读 cookie 库**，而元宝 / deepseek / stepfun / kimi 的凭据**主载体是 localStorage**
> （磁盘实测：`chat.stepfun.com` 上只有 localStorage 键 `oasis-token`，
> `www.kimi.com` 上只有 `refresh_token`，cookie 侧一条都没有）。
> ⇒ **200+ 轮 `items=0` 的真相是：尺子只量了一条载体，而凭据在另一条载体上。**
> ⇒ 这才是本轮（r376）修掉的东西。

---

## 2. 逐条取证

### 2.1 当前 cookie 库实况（只读副本，原库未碰）

`rm-qianwen-l2-profile/Default/Cookies`（md5 `23090e41ea6e1f2853781506ba406e0f`，69632 B，mtime 2026-12-06 12:36:34）：

| host_key | name | creation (CST) | expires (CST) | persistent |
|---|---|---|---|---|
| gemini.google.com | COMPASS | 2026-12-05 20:34:19 | 2026-12-15 20:34:19 | 1 |
| .gemini.google.com | _gcl_au | 2026-12-05 20:34:22 | 2027-03-05 20:34:22 | 1 |
| .google.com | NID | 2026-12-05 20:34:24 | 2027-06-06 20:34:19 | 1 |
| .gemini.google.com | _ga | 2026-12-05 20:34:25 | 2028-01-09 20:34:44 | 1 |
| .gemini.google.com | _ga_WC57KJ50ZZ | 2026-12-05 20:34:28 | 2028-01-09 20:34:28 | 1 |
| .gemini.google.com | _ga_BF8Q35BMLM | 2026-12-05 20:34:44 | 2028-01-09 20:34:44 | 1 |

白名单 `ALL_CREDENTIALS`（`chrome-extension/tests/real-machine/login-credential-verdict.mjs:199`）：
`chatglm_token` / `chatglm_refresh_token` / `BDUSS` / `Oasis-Token` / `Oasis-Webid` /
`hy_token` / `hy_user` / `HMACCOUNT` / `ds_session_id`
⇒ **与库内 6 行交集 = ∅** ⇒ items 必为 0。**不是探测器失效**：自检
`node --test tests/real-machine/token-watch-offline.test.mjs` → 13 pass / 0 fail。

### 2.2 r173 → r174：13 条凭据一次性全灭

证据文件：`collaboration/results/real-machine-runs/evidence/token-watch-offline.jsonl`
（r173 = 2026-12-05T15:01:17Z，r174 = 2026-12-05T20:01:27Z）

| host | name | persistent | expires (CST) | 消失时是否名义已过期 |
|---|---|---|---|---|
| .apollo.auto | BDUSS | true | 2026-12-21 15:21 | 否 |
| .baidu.com | BDUSS | true | 2027-12-26 15:21 | 否 |
| .tencent.com | hy_token | true | 2027-01-23 18:43 | 否 |
| .tencent.com | hy_user | true | 2027-01-23 18:43 | 否 |
| .yoojia.com | BDUSS | true | 2027-11-21 15:21 | 否 |
| account.stepfun.com | Oasis-Token | true | 2027-09-17 16:37 | 否 |
| account.stepfun.com | Oasis-Webid | true | 2027-09-17 16:37 | 否 |
| chat.stepfun.com | Oasis-Token | true | 2027-09-17 23:55 | 否 |
| chat.stepfun.com | Oasis-Webid | true | 2027-09-17 23:55 | 否 |
| chatglm.cn | chatglm_refresh_token | true | 2027-05-23 18:43 | 否 |
| chatglm.cn | chatglm_token | true | 2026-12-24 18:43 | 否 |
| studio.stepfun.com | Oasis-Token | true | 2027-08-25 11:50 | 否 |
| studio.stepfun.com | Oasis-Webid | true | 2027-08-25 11:50 | 否 |

⇒ **13/13 persistent、0/13 名义过期** ⇒ 排除「逐条到期」，坐实「**整批被清**」。
⇒ 且此后 **201 轮 items 恒为 0**（r174 → r374）⇒ 这些凭据**再也没回来过**。

### 2.3 时间窗对齐：谁开过 profile

事件日志 `rm-qianwen-l2-profile/.ai-collab-profile-events.jsonl`（395 行，末条 2026-12-05T09:07:08.642Z）：

| 时刻 (CST) | pid | 事件 | 用途 |
|---|---|---|---|
| 12-05 17:06:28 | 70083 | stolen | guarded-launch（抢自已死的 pid 25439） |
| 12-05 17:06:44 | 70083 | release | guarded-launch |
| 12-05 17:07:08 | 70610 | acquire | **browser-host（常驻实例）** |

⇒ 凭据消失窗口（r173 15:01 → r174 20:01）内**只有一次 profile 打开**：
**pid 70610 acquire @ 12-05 17:07:08**，此后**再无任何事件**（12-06 至今新增事件 = 0）。

⇒ **该 acquire 是窗口内唯一的候选触发点**。与之时间吻合的产物：
`RMR-2026-12-05-01.json`（`created_at 2026-12-05T17:07:38+08:00`，purpose「L1 只读 DOM 契约复核」）+
`evidence/L1-2026-12-05.json`（10 站只读 DOM 契约跑）。

⚠️ **不能据此定案「L1 探针清了 cookie」**：L1 探针本身不含任何 cookie 删除调用
（`dom-contract-probe.mjs` 无 `clearCookies`；扩展 manifest 权限仅 `storage` / `activeTab` / `scripting`，
**无 `cookies` 权限**）。⇒ 现有证据只能说「**窗口内唯一开过 profile 的进程**」，
不能推出「**是它删的**」。

### 2.4 现存 Google 系 cookie 的来源（这条是坐实的）

6 条 Google cookie 的 `creation_utc` 全部落在 **2026-12-05 20:34:19–20:34:44 CST** 一秒级窗口内。
磁盘证据：`evidence/N231-N232-LOGIN-CHECK.json`，`at = 2026-12-05T12:34:23.465Z`，
其中 `results[]` 有 `id: "gemini"`, `url: "https://gemini.google.com/app"`, `at: 2026-12-05T12:34:23.457Z`。

⇒ **Gemini 页面那次加载 = 这 6 条 cookie 的写入源**（时间差 ≤ 4 秒，域全部匹配）。
⚠️ 结论边界：这只解释了 Google 系 6 条，**不解释** 13 条关键凭据的消失（时间早 33 分钟，且域完全不同）。

### 2.5 「correlated 恒空」的机制解释

`token-watch-verdict.mjs` 对全量 373 轮输出：

```
★ 判定：INSUFFICIENT_DATA
  rewritten 25/26 对齐 ｜ 被动事件簇 7 个（需 ≥3）｜ 相位：会话开头 18 / 会话中途 5 / 未知 3
  阴性窗口 46 个（最长 30.8 小时）
  ⚠️ 12-05 之后的「未变」窗口全部是因为**凭据已经是空的** ⇒ 不构成阴性对照
```

⇒ **「46 个阴性窗口」不能拿来排除「服务端自行失效」** —— 它们观测的是空集合。
这是比 items=0 更隐蔽的一个坑：**尺子在空集上量到了「没变化」**。

---

## 3. 三个 profile 全景（只读盘点）

| profile | Cookies md5 | rows | 内容 | 事件日志 | 锁 |
|---|---|---|---|---|---|
| `rm-qianwen-l2-profile` | `23090e41…` | 6 | **全 Google 系**，无关键凭据 | 395 行，末条 12-05 17:07:08 | `owner.json` pid 70610（**已死**） |
| `rm-wd2-external-profile` | `aa853747…` | 10 | `.tencent.com` 8 条（`_ga`/`_qimei_*`）+ `yuanbao.tencent.com` 2 条（`561553b295037d16`/`_TDID_CK`，**访客/埋点**） | 2 行 | 无锁目录 |
| `rm-dots-test-profile` | `17df3b58…` | 1 | `dots.ai` / `acw_tc` | 无 | 无 |

**⇒ 三个 profile 里都 0 条关键凭据。**

> 🔧 **[r376 修正]** 上面这句「三个 profile 里都 0 条关键凭据」**只对 cookie 侧成立**。
> r376 用解压解析（`strings` 扫 leveldb 不合格，见上）实测 localStorage 侧：
>
> | profile | localStorage 关键凭据键（实测） |
> |---|---|
> | `rm-qianwen-l2-profile` | **5 条**：`chat.deepseek.com` 的 `userToken`(93) / `settingsJwt`(420)、`chat.stepfun.com` 的 `oasis-token`(658) / `tokenExpireAt`(14)、`yuanbao.tencent.com` 的 `LOCAL_AUTH_INFO_KEY_yuanbao.tencent.com`(**37177**) |
> | `rm-wd2-external-profile` | 0 条（leveldb 仅 4 个小文件，无凭据键） |
> | `rm-dots-test-profile` | 0 条 |
>
> ⇒ **`rm-qianwen-l2-profile` 才是唯一有真凭据的 profile**，坐实了「观测器没盯错对象」。
>
> ⚠️ 另注：元宝的键名磁盘上叫 **`LOCAL_AUTH_INFO_KEY_yuanbao.tencent.com`（37177 字节）**，
> 不是清单里的 `yb_token`。N154 记的 `yb_token` / `yb_user_id`（600 / 32 字符）
> 是 2026-11-24 那次的**登录态观测值**，而现在是**登录态容器的键名**变了或被换掉了。
> ⇒ **元宝那 37177 字节的容器里装的到底是不是有效登录态，离线判定不了** ——
> 它只证明「这站存过一大坨东西」，**不等于「现在登录着」**。
> （按项目既有口径：键在 ≠ 已登录，登录与否以页面判据为准。）
>
> ⚠️ kimi 的 localStorage `refresh_token`（608 B）**没被采** ⇒ **身份未证**：
> `auth-surface-2026-11-19.json` 里 kimi 的 `HMACCOUNT(S)` 是 **cookie**（会话型），
> kimi 的 lsKeys 里没有它 ⇒ 「`refresh_token` 就是 `HMACCOUNT`」是**推断**，不采。

补充核查：**localStorage 侧**（yuanbao 的真凭据在 localStorage，不在 cookie 库 ——
N154 已确认载体）——
`rm-qianwen-l2-profile/Default/Local Storage/leveldb` 全部数据文件
（`000005.ldb` / `001097.ldb` / `001099.ldb` / `001100.log` / `001101.ldb`）
对 9 个凭据名 `strings` 扫描 **命中 0**；唯一命中 `yb_token` 的是 `MANIFEST-000001`（leveldb 清单元数据，
**不是凭据值**，且文件 mtime 2026-12-05 17:06:44，早于凭据消失）。
⇒ **localStorage 侧也已无有效凭据。**

> 🔧 **[r376 修正]** 上面的「localStorage 侧也已无有效凭据」**结论成立，但推导过程有两处错**：
>
> **错 1 · 「对 9 个凭据名 `strings` 扫描命中 0」这个说法不准。**
> `yb_token` 在 `MANIFEST-000001` 里有 **7 处命中**，本报告正文自己也写了这一条，
> 却在下一句写成「命中 0」⇒ **报告内部自相矛盾**。
> 真相是：**凭据名 `yb_token` 在 leveldb 索引层确实存在**（MANIFEST 是活键索引），
> 但**所有数据文件里 0 命中** ⇒ 该键已被删除（tombstone），
> MANIFEST 里留下的是 compaction 前的旧 SST 键范围。
> ⚠️ **`strings` 扫 leveldb 是不合格的方法**：SST 的 data block 是 Snappy 压缩的，
> 值和键都被压在里面，`strings` 只能看到压缩流碎片。**必须解压后再读。**
>
> **错 2 · 「localStorage 侧也已无有效凭据」需要加限定词。**
> 精确结论是：**`yb_token` / `yb_user_id` 这两个键名不在了**，
> 但 **localStorage 侧另有 6 条真凭据键在**（r376 用解压解析实测，见
> `RESULT-TOKEN-WATCH-OFFLINE-CARRIER-2026-12-15.md` §2）。
> ⇒ 原句读起来像「localStorage 这条载体线上一个凭据都没有」⇒ **不成立**。
>
> **错 3 · 本报告 §3 表里 `rm-qianwen-l2-profile` 的「内容」栏只看了 cookie。**
> 该栏写「全 Google 系，无关键凭据」⇒ 对 cookie 侧成立，
> 对 localStorage 侧**不成立**（见上）。
> ⇒ 下面 r376 的修正表把这一栏补全了。

---

## 4. 「下一轮前置条件」原卡点核查结论

自动化记忆里挂了三条待办，本轮逐条核实：

| 原卡点 | 本轮结论 |
|---|---|
| 需重启 browser-host 才能拿到带 acquire 的 profile 打开 | ✅ **锁回收机制健全**：`profile-lock.mjs:285` 判定 `stale && !pidAlive` ⇒ **自动接管**并写 `stolen.json` 留痕；`pid 70610` 已死、`70611` 已死 ⇒ 接管不会被挡 |
| 需确认 owner 回收能处理 stale `owner.json` / `SingletonLock` | ✅ **能**。`owner.json` pid 70610 已死 ⇒ 判 stale；`SingletonLock` → `192.168.10.37-70611`，hostname 匹配本机且 pid 已死 ⇒ Chrome 侧按 stale 处理，**不会卡死启动** |
| 需决策是否把 Google 系 6 条纳入白名单 | ⚠️ **不必**。当前真实需求不是「多看几条 cookie」，而是「**看对 profile**」。把 Google 系纳入白名单只会让观测器盯一个**主线上已无人在用的旧 profile**，产出无意义的「变化」 |

---

## 5. 建议（按依赖顺序；本轮**未执行**，等你拍板）

> 🔧 **[r376 修正]** **建议 A 已于 r376 执行完毕，但方向改了** ——
> 不是「切到 `rm-wd2-external-profile`」，而是「**给观测器补上 localStorage 这条载体线**」。
> 理由见 §1 的「错 4 / 错 5 / 错 6」。下面保留原文，标注执行结果。
>
> **r376 实际执行的两项**（都是**参数化 + 补齐**，不是新增探针/gate/台账条目）：
>
> | 项 | 文件 | 内容 |
> |---|---|---|
> | ① `--out=` 参数化 | `token-watch-offline.mjs`（`resolveOutFile` / `DEFAULT_OUT_NAME`） | 让多 profile 各写各的链；**默认名不变**，375 行历史不断链 |
> | ② 补 localStorage 载体线 | 新增 `localstorage-fingerprint.mjs` + `token-watch-offline.mjs` 的 `readStorageMetaFingerprint` / `diffStorageMeta` / `resolveStorageCanon` | 离线只读 LevelDB 键名（自带 Snappy 解压器），**首次观测到 5 条关键凭据** |
>
> ⚠️ **② 里有一条口径要摆在这里**：`PLATFORM_STORAGE_CREDENTIALS`
> （`login-credential-verdict.mjs:123`）是**主线的登录判据契约**，
> r374 之前没人动过它，**r376 也没动它** ——
> 观测器另起了一张**观测专用**映射表（`STORAGE_RAW_TO_ALIAS`），
> 里面收录了「磁盘实测但清单未登记」的键名（stepfun `oasis-token`）。
> **要不要把这些正式登记进主线清单，是主线的决定，不是观测器的。**
>
> ⚠️ **r376 自己也踩了三个坑**（观测器自己制造假变化），
> 详见 `RESULT-TOKEN-WATCH-OFFLINE-CARRIER-2026-12-15.md` §3.3：
> 无据映射 / 口径变更未升版本 / 同名归一化撞车 —— 三个都已修 + 钉测试。

### 建议 A（推荐）：把观测目标切到主线 profile

- **做什么**：观测器已支持 `--profile=<path>`（`token-watch-offline.mjs:83`），**不需要改代码**。
- **阻碍**：输出文件名**硬编码**为 `token-watch-offline.jsonl`（`:448`）⇒ 两个 profile 会写进同一个文件、
  首轮跨 profile 会把「另一 profile 的凭据」全判成 `appeared`/`vanished`。
- **最小改法**：给输出路径加一个 `--out=` 参数（**参数化，不是新增探针**），
  主线 profile 用独立文件（如 `token-watch-offline-wd2.jsonl`）。
  ⚠️ 注意：`token-watch-offline.test.mjs:199` 钉着「观测文件是**固定名**（跨天不能换文件）」——
  那条守的是「**按日期拼文件名会在跨 UTC 午夜时断链**」（`:188-197` 的原委），
  **不是**「不能有多 profile」⇒ 改法要保证：**同一 profile 恒定写同一文件**，
  只是不同 profile 各有各的文件。该测试的正则 `/token-watch-offline\.jsonl/` 与
  「不许按日期拼文件名」两条断言在多 profile 场景下**都能继续成立**。

### 建议 B：先清掉 stale 锁残留

`rm-qianwen-l2-profile/.ai-collab-profile-lock/owner.json`（pid 70610，已死）留着不影响正确性
（会自动被接管），但会在事件日志里留下 `stolen` 噪音。**建议在重启 browser-host 时一并处理**，
不必单独动手。

### 建议 C：认清「阴性对照」已经失效

12-05 之后所有「未变窗口」都是**空集上的未变** ⇒ **不能再用它们排除「服务端自行失效」**。
⇒ 这条要记进判定器的口径说明，否则以后有人拿「46 个阴性窗口」当证据，会得出错的结论。
⚠️ 这是**口径修正**，不是新增 gate。

---

## 6. 本轮采样记录（自动化任务本体）

| 项 | 值 |
|---|---|
| 命令 | `node tests/real-machine/token-watch-offline.mjs --once`（跑两次：19:00:34 / 19:44:42 CST） |
| 结果 | r373 & r374：`items=0 / changes=0 / correlated=0 / events=395` |
| 证据 | `collaboration/results/real-machine-runs/evidence/token-watch-offline.jsonl`（374 行，mtime 2026-12-15 19:44:42） |
| 零干扰自证 | Cookies md5 `23090e41ea6e1f2853781506ba406e0f`、journal `d41d8cd98f00b204e9800998ecf8427e`（0 B）、events `1817604bc14997a49c92c338baed4223`（395 行 / 74677 B）—— **观测前后完全一致** |
| 进程检查 | ps 无 browser-host / login-helper / l2-platform-auto / token-watch / playwright / chromedriver 命中；lsof 持 Cookies = 0 |
| 代码改动 | **无**。脚本 md5 `e2b38420c1b334b364fd7f5bf2bf7b67`（20152 B，mtime 2026-11-21 22:28:18）未变；`git status --porcelain -- chrome-extension/` 为空 |
| 临时文件 | 自建 `/tmp/tw_*` 副本用后即删，残留 0 |
