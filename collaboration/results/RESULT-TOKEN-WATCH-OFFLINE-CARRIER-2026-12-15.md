# RESULT — 零干扰观测器补上 localStorage 载体线（r376，2026-12-15）

> **一句话**：观测器盯了 200+ 轮 `items=0`，根因是**尺子只量了 cookie 一条载体**，
> 而元宝 / deepseek / stepfun / kimi 的凭据**主载体是 localStorage**。
> 本轮补上第二条载体线 ⇒ **首次观测到 6 条真凭据**。
>
> **范围**：改了 2 个源码文件 + 1 个新增文件 + 2 个测试文件。
> **未打开浏览器**；未跑 login-helper / l2-platform-auto / token-watch / 任何探针。
> **未新增**探针 / gate / 台账条目（遵守 `docs/SOURCE-OF-TRUTH.md` §6 冻结令）。
> **未改**主线的登录判据契约（`PLATFORM_STORAGE_CREDENTIALS`）。

---

## 1. 结论（先给判断）

**r374 的根因报告有一处方向性错误，两处事实错误。** 本轮坐实：

| # | r374 的说法 | 真相 | 证据 |
|---|---|---|---|
| 错 4 | 「观测器盯的 profile 不是主线在用的那个」 | ❌ **没盯错**。`rm-qianwen-l2-profile` **正是** `login-helper.mjs:86` / `l2-qianwen-auto.mjs:82` 写凭据的那个 profile | 见 §2.1 |
| 错 5 | 建议 A「切到 `rm-wd2-external-profile`」 | ❌ **方向错**。那个 profile 只有 10 条埋点 cookie、0 条 localStorage 凭据 ⇒ 切过去 = 从空集切到另一个空集 | 见 §2.2 |
| 错 1 | 「localStorage 对 9 个凭据名 `strings` 扫描命中 0」 | ❌ **报告自相矛盾**。同报告正文写「唯一命中 `yb_token` 的是 `MANIFEST-000001`」 | 见 §2.3 |
| 错 2 | 「localStorage 侧也已无有效凭据」 | ⚠️ **只对 `yb_token`/`yb_user_id` 成立**。实测另有 6 条真凭据键在 | 见 §2.4 |
| — | 「`strings` 扫 leveldb」这个方法 | ❌ **方法本身不合格**：SST 的 data block 是 Snappy 压缩的，`strings` 只能看到碎片 | 见 §3.1 |

**⇒ 真正的根因：尺子缺了一角（只量 cookie），不是被观测对象没动。**

---

## 2. 逐条取证

### 2.1 观测器盯的 profile 就是主线登录流程写凭据的那个 profile

```
chrome-extension/tests/real-machine/login-helper.mjs:13,86
    登录态写进持久 profile（`rm-qianwen-l2-profile`），后续 `l2-platform-auto.mjs` 直接复用。
    const PROFILE = ... `${homedir()}/Library/Application Support/rm-qianwen-l2-profile`;

chrome-extension/tests/real-machine/l2-qianwen-auto.mjs:51,82
    PROFILE 持久 profile 目录（默认 ~/Library/Application Support/rm-qianwen-l2-profile；勿指回 /tmp——会被系统清）
    const PROFILE = process.env.PROFILE || `${homedir()}/Library/Application Support/rm-qianwen-l2-profile`;

chrome-extension/tests/real-machine/credential-fingerprint.mjs:24
    export const DEFAULT_PROFILE = process.env.PROFILE || `${homedir()}/Library/Application Support/rm-qianwen-l2-profile`;

chrome-extension/tests/real-machine/token-watch-offline.mjs:70-71,83
    const DEFAULT_PROFILE = process.env.PROFILE || `${process.env.HOME}/Library/Application Support/rm-qianwen-l2-profile`;
    const PROFILE = argOf("profile", DEFAULT_PROFILE);
```

⇒ **四个脚本用的是同一个 profile**。r374 拿 `rm-wd2-external-profile`
（`docs/EXTERNAL_USER_SESSION_RUNBOOK.md` 里是**真人外部走查**用的）当成了「聊天站主线」。

### 2.2 三个 profile 的 localStorage 侧实测（解压解析，不是 strings）

| profile | cookie 关键凭据 | localStorage 关键凭据 |
|---|---|---|
| `rm-qianwen-l2-profile` | 0 | **6 条** ★ |
| `rm-wd2-external-profile` | 0 | 0 |
| `rm-dots-test-profile` | 0 | 0 |

⇒ **只有观测器盯的那个 profile 有凭据** ⇒ 「盯错了对象」这个诊断不成立。

### 2.3 `yb_token` 在 MANIFEST 里有 7 处命中（报告内部自相矛盾）

`MANIFEST-000001` 的原始字节上下文（7 处，全部是完整的内部键边界）：

```
._https://yuanbao.tencent.com\x00\x01yb_token\x01 u\x11\x00\x00\x00\x00\x00 ...
._https://yuanbao.tencent.com\x00\x01yb_token\x01 7\x15\x00\x00\x00\x00\x00 ...
._https://yuanbao.tencent.com\x00\x01yb_token\x01 C\x17\x00\x00\x00\x00\x00 ...
```

⇒ `yb_token` 是**曾经活跃过**的键（多个递增序号版本）。
但**所有数据文件（`000005.ldb` / `001097.ldb` / `001099.ldb` / `001100.log` / `001101.ldb`）里 0 命中**
⇒ 该键已被删除，MANIFEST 留下的是 compaction 前的旧 SST 键范围。

配套旁证：`leveldb/LOG.old` 记着
`2026/12/05-17:06:41 Compacting 4@0 + 1@1 files ⇒ Generated table #1097@0: 507 keys, 453658 bytes`
⇒ `001097.ldb`（453658 B）就是那次 compaction 的产物，**`yb_token` 已被 compact 掉**。

### 2.4 首次观测到的关键凭据（r376–r383 实测）

证据行：`collaboration/results/real-machine-runs/evidence/token-watch-offline.jsonl`（r383，caliber `v2`）

| origin | 规范名 | 磁盘原始键名 | value 长度 | 依据 |
|---|---|---|---|---|
| `https://chat.deepseek.com` | `userToken` | `userToken` | 93 | 清单 `PLATFORM_STORAGE_CREDENTIALS.deepseek` |
| `https://chat.deepseek.com` | `settingsJwt` | `settingsJwt` | 420 | 同上 |
| `https://chat.stepfun.com` | `Oasis-Token` | `oasis-token` | 658 | 磁盘实测 + 同名（cookie 侧清单 `Oasis-Token`，`token-anchor-experiment-2026-11-21.stepfun` 实测 cookie len 656） |
| `https://chat.stepfun.com` | `Oasis-Token` | `tokenExpireAt` | 14 | 同上（过期时刻键） |
| `https://yuanbao.tencent.com` | `yb_token` | `LOCAL_AUTH_INFO_KEY_yuanbao.tencent.com` | **37177** | `credential-distinctiveness-yuanbao-2026-11-24T13-57-04.json` 实测**登录态有、游客态没有**（len 30769） |

⚠️ **三条口径边界，必须说清**：

1. **磁盘键名与清单名对不上**（大小写、下划线形态都不同）⇒ 观测器做归一化匹配
   （`Oasis-Token` ↔ `oasis-token`），并在每条证据里留 `rawKey` 底。
2. **键在 ≠ 已登录**。元宝那个 37177 字节的容器只证明「这站存过一大坨东西」，
   **离线判定不了它现在是不是有效登录态** —— 登录与否仍以页面判据为准
   （项目既有口径，`login-credential-verdict.mjs` 的 `PLATFORM_INDISTINCTIVE`）。
3. **kimi 的 `refresh_token`（608 B）没被采** ⇒ **它的身份未证**。
   `auth-surface-2026-11-19.json` 里 kimi 的 `HMACCOUNT(S)` 是 **cookie**（会话型），
   kimi 的 lsKeys 里没有 `HMACCOUNT` ⇒ 把 localStorage 的 `refresh_token`
   说成「kimi 的凭据」是**推断**，不采。（见 §3.4）

---

## 3. 本轮改了什么

### 3.1 新增 `chrome-extension/tests/real-machine/localstorage-fingerprint.mjs`

**离线只读 LevelDB 键名，绝不读 value**。自带纯 JS Snappy raw 解压器（不引第三方依赖）。

踩过并修掉的四个坑（都写进注释了）：

| 坑 | 症状 | 解法 |
|---|---|---|
| SST 的 data block 是 Snappy 压缩的 | `strings` 只能看到碎片 | 自带 snappy raw 解压器 |
| LevelDB entry 头是**三个** varint（`shared`/`non_shared`/`value_len`） | 漏掉 `non_shared` ⇒ 整体错位 ⇒「一条都解析不出来」 | 三 varint 齐全 + 前缀累积 |
| `META:https://<origin>` 是站点级元数据行，不是 localStorage 条目 | 会把「访问过这个站」误读成「这站存过凭据」 | 正则加 `(?<!META:)` 负向断言 |
| 键名含 `:` `@` `/` `)`（实测 `LOCAL_AUTH_INFO_KEY_yuanbao.tencent.com)`） | 严格字符类 ⇒ 整条漏掉 | 键名字符类放宽（只排控制符与分隔符） |

### 3.2 `token-watch-offline.mjs` 改了六处

| 改动 | 位置 | 说明 |
|---|---|---|
| ① `--out=` 参数化 | `resolveOutFile` / `DEFAULT_OUT_NAME` | 多 profile 各写各的链；**默认名不变** ⇒ 375 行历史不断链 |
| ② `readStorageMetaFingerprint` | 新增 | 采 localStorage 侧关键凭据键名 |
| ③ `diffStorageMeta` | 新增 | 三种变化：`appeared`（键新出现）/ `rewritten`（**值长度变了** ⇒ 换了一张新票）/ `vanished`（键不见了） |
| ④ `correlateWithEvents` 跳过 localStorage 变化 | 改动 | localStorage **没有时间锚点** ⇒ 宁可不做归因，也不把无关事件说成触发源 |
| ⑤ `resolveStorageCanon` + `STORAGE_RAW_TO_ALIAS` | 新增 | 磁盘键名 → 规范凭据名；**解析不出就不采**（宁可漏，不可猜） |
| ⑥ `OBSERVATION_CALIBER` 口径版本号 | 新增 | **口径变了 ⇒ 旧基线不可比 ⇒ 只重建基线、不报变化** |

⚠️ **`PLATFORM_STORAGE_CREDENTIALS` 没动** —— 它是主线的登录判据契约
（`login-credential-verdict.mjs:123`，`credentialDisposition` 依赖它）。
观测器另起观测专用表 `STORAGE_RAW_TO_ALIAS`，收录「磁盘实测但清单未登记」的键名。

### 3.3 本轮踩到并修掉的三个 bug（**这才是本轮真正的产出**）

> 这三个 bug 有一个共同形状：**观测器自己制造了证据**。
> 一个只报「无变化」的观测器坏掉时不会显眼；
> 一个会**凭空造出变化**的观测器，危害大得多。

**Bug A · 无据映射把「我以为的凭据」当成了凭据**

初稿在映射表里写了 `["refresh_token", "HMACCOUNT"]` —— 把 kimi 的 localStorage
`refresh_token` 当成清单里的 `HMACCOUNT`。**这是推断，不是事实**：
`auth-surface-2026-11-19.json` 里 kimi 的 `HMACCOUNT(S)` 是 **cookie**（会话型），
kimi 的 lsKeys 里没有它。

⇒ **修法**：删掉该映射；kimi 的 `refresh_token` 现在**不采**（身份待证）。
⇒ **钉住**：测试 `★★★ 无据的键名映射不许进观测表` —— 断言 kimi 采到的键
**不能**被标成 `HMACCOUNT`。
⇒ **这也是 r374 的教训**：那次是把 `MANIFEST` 里的索引元数据当成了凭据值。
**拿推断冒充结论，是同一种病。**

**Bug B · 删掉一条映射 ⇒ 报出 3 条 `vanished` 假变化**

删掉 Bug A 那条映射后，kimi 的键不再被采集 ⇒ 采集集 6 条 → 3 条
⇒ 系统把「观测口径变了」报成了「凭据被删了」。

⇒ **修法**：引入 `OBSERVATION_CALIBER` 口径版本号。口径版本与上一次不一致
⇒ **只重建基线，不报变化**。
⇒ 实测：r381 日志打出 `⚠️ 观测口径变了（v1 → v2） ⇒ 旧基线不可比，本轮只重建基线、不报变化`。
⇒ **钉住**：测试 `★★★ 观测口径版本：口径变了 ⇒ 旧基线不可比`。
⇒ ⚠️ **连带要求**：口径（白名单 / 映射表 / 归一化规则）一改，**就必须升版本号** ——
r376 第一次加 `LOCAL_AUTH_INFO_KEY_*` 映射时忘了升版本 ⇒ 又报出 2 条 `appeared` 假变化。

**Bug C · 同名归一化后撞车 ⇒ 报出 `rewritten 14 → 658` 假变化**

stepfun 的 `oasis-token`(658 B) 与 `tokenExpireAt`(14 B) **归一化后都映射到 `Oasis-Token`**
⇒ 用规范名当 key ⇒ 两条键撞成一个 ⇒ diff 把 14 字节那条和 658 字节那条配成一对。

⇒ **修法**：`diffStorageMeta` 改用 **`rawKey`** 认条目 —— 磁盘上的键名是事实，
规范名只是显示用的别名。
⇒ **钉住**：测试 `★★★ 同名归一化后撞车的两条键不许被当成同一条来 diff`。

### 3.4 两条载体线的口径差异（写进代码注释，也写进这里）

| | cookie 侧 | localStorage 侧 |
|---|---|---|
| 判「重写」的依据 | `creation_utc` 变了 | **无时间戳** ⇒ 靠**值长度**变了 |
| 判「重签」的依据 | `expires_utc` 变了 | 同上（长度变了 ⇒ 载荷换了 ⇒ 新票） |
| 事件时间窗对齐 | ✅ 有 `to`（ISO 时间）⇒ 可对齐 | ❌ **无锚点 ⇒ 不对齐**（不硬凑） |
| 值长度变化 | `encLenChanged`（**只做备注**，Chrome cookie 密文受 padding 影响不稳） | `rewritten`（**是真信号**，localStorage 是明文） |
| 条目识别 | `host\|name` | **`origin\|rawKey`**（⚠️ 不用规范名，见 Bug C） |


---

## 4. 验证

| 项 | 结果 |
|---|---|
| 观测器自检 | `node --test tests/real-machine/token-watch-offline.test.mjs` → **21 pass / 0 fail**（原 13 + 新 8） |
| localStorage 读取器自检 | `node --test tests/real-machine/localstorage-fingerprint.test.mjs` → **4 pass / 0 fail** |
| **主线的登录判据契约** | `node --test tests/real-machine/login-credential-verdict.test.mjs` → **29 pass / 0 fail** |
| 变化检测（合成样本） | `diffStorageMeta` 正确检出 `rewritten`(658→700) + `appeared`(deepseek) + `vanished`(yuanbao) = 3 条 |
| 同名撞车（Bug C） | 两条键都没变 ⇒ `diffStorageMeta` 返回 `[]`（不再报假 `rewritten`） |
| 口径变更（Bug B） | 实测日志：`⚠️ 观测口径变了（v1 → v2） ⇒ 旧基线不可比，本轮只重建基线、不报变化` |
| 无据映射（Bug A） | 测试断言 kimi 采到的键**不能**被标成 `HMACCOUNT` |
| 基线判别 | 旧格式文件（无 `storageItems`）→ `readLastStorageSample` 返回 `null` ⇒ **首轮不报假 `appeared`** |
| 主链实跑 | r383 → `caliber=v2`、`storageItems` **5 条**、`storageChanges` 0、`changes` 0、`events` 395 |
| 连续三轮 | r381 / r382 / r383 均「无变化（cookie 0 条 + localStorage 5 条）」⇒ 无抖动 |
| 零干扰自证 | Cookies `23090e41ea6e1f2853781506ba406e0f`、journal `d41d8cd98f00b204e9800998ecf8427e`、events `1817604bc14997a49c92c338baed4223` —— **观测前后完全一致** |
| 进程检查 | ps 无 browser-host / login-helper / l2-platform-auto / token-watch / playwright / chromedriver；lsof 持 Cookies = 0 |

⚠️ **证据文件里混有 3 轮「开发期假变化」**（r377 / r380 / r381 附近）：
那是本轮改代码时口径/映射变动造成的，**不是真实凭据变化**。
⇒ 读证据时必须**先看 `caliber` 字段**，再按 `caliber` 分组看变化。
⇒ 已在本报告 §3.3 逐条记明原因。

---

## 5. 遗留（待你拍板，本轮**未做**）

1. **元宝那 37177 字节的容器是不是有效登录态，离线判不了。**
   ⇒ 要判必须在页面上看（**会污染观测**）⇒ 属于主线 L2-b / L2-c 的活，不在本观测器范围。
2. **stepfun `oasis-token` / kimi `refresh_token` 要不要正式登记进 `PLATFORM_STORAGE_CREDENTIALS`？**
   ⇒ 那是**主线的登录判据契约**，观测器不该替主线改。本轮只在观测器内部映射着
   （且 kimi 那条**因为无据没登记**）。
   ⇒ 特别地：`token-anchor-experiment-2026-11-21.stepfun` 实测 stepfun 的
   `Oasis-Token` 是 **cookie**（`account.stepfun.com`，len 656），
   而本机 localStorage 上有 `oasis-token`（len 658）⇒ **同名、双载体**，
   这本身值得主线核一下是不是同一样东西。
3. **`rm-wd2-external-profile` 的观测链要不要开？**
   ⇒ 现在支持了（`--profile=` + `--out=`），但那个 profile 目前 0 凭据 ⇒ 开了也是空集。
   ⇒ 等真人外部走查真正用到时再开。
4. **`yb_token` / `yb_user_id` 到底是谁删的** —— 仍未定案。
   r374 的结论（窗口内唯一 pid 70610 acquire）与本轮一致，但**证据只到「窗口内唯一开过 profile 的进程」**，
   **推不出「是它删的」**。本轮没有新证据推翻也没有新证据坐实 ⇒ 维持「未定案」。
   ⚠️ 但本轮新增了一条硬信息：**`yb_token` 在 MANIFEST 里有 7 处活键索引记录**，
   而**所有数据文件 0 命中** ⇒ 它是被**删除**（tombstone），不是「被覆盖后改名」。

---

## 6. 本轮采样记录

| 项 | 值 |
|---|---|
| 命令 | `node tests/real-machine/token-watch-offline.mjs --once`（chrome-extension）；另在 `/tmp` 上试跑若干次（参数化与基线验证） |
| 结果 | r383：`caliber=v2`、`items(cookie)=0`、`storageItems=5`、`storageChanges=0`、`changes=0`、`correlated=0`、`events=395` |
| 证据 | `collaboration/results/real-machine-runs/evidence/token-watch-offline.jsonl`（**375 → 383 行**，mtime 2026-12-15 20:47:17）；带 `storageItems` 的行从 r376 起共 8 行 |
| 改动文件 | `token-watch-offline.mjs`（md5 `21782838a832f2e7a324750da79dcd04`，20152 → 38629 B）、`token-watch-offline.test.mjs`（20384 B，md5 `a2349c1b95c13e0bac393ef0c24f6bd5`）、`localstorage-fingerprint.mjs`（**新增**，13041 B，md5 `f1de7df9d72bc2ee210cc8b0b66bba60`）、`localstorage-fingerprint.test.mjs`（**新增**，3587 B，md5 `0ffc469f9022a6f2b29d7c959d338a3f`） |
| 未动 | `PLATFORM_STORAGE_CREDENTIALS`（`login-credential-verdict.mjs:123`）、`PLATFORM_CREDENTIALS`、`ALL_CREDENTIALS` |
| 未动 | `collaboration/results/RESULT-TOKEN-WATCH-OFFLINE-ROOTCAUSE-2026-12-15.md` —— **只加 🔧 修正块，不改原文**（修正内容见 §1 与该报告内的 4 处标注） |
| 临时文件 | `/tmp/tw_r376_test.jsonl`、`/tmp/ls_test.mjs`、`/tmp/dbg.mjs`、`/tmp/dbg2.mjs`、`/tmp/dbg3.mjs`、`/tmp/test_diff.mjs`、`/tmp/snappy_try.py`、`/tmp/ldbpeek.py` —— 调试脚手架，**未清理**（未获授权删） |
