# RESULT-N282-YIYAN-DOMAIN-FIX-2026-12-31

**状态**: completed
**任务**: 解冻修 N282 —— 文心一言站点域名漂移到 `chat.baidu.com`：补齐扩展的平台识别清单 + 加一条清单一致性守护 + 扩展级复测
**执行**: MCode（AGENT_EXEC）　**复核**: CodeArts（AGENT_TEST）
**分支**: `fix/n282-yiyan-domain-20261228`（工作树 `/Users/raymondna/Documents/AI-collab/ai-collab-base/.worktrees/fix-n282-yiyan-domain-20261228`；**未推送、未打 tag、未改写历史**；**后续状态**：本轮提交已于 2026-12-31 经用户单独授权推送 origin/main）
**基线**: `main` @ `3c812a3`
**日期**: 2026-12-31
**关联台账**: `collaboration/results/real-machine-runs/RMR-2026-12-31-04.json`（yiyan × L1/L2 共 2 条；L1 `pass` + L2 `pass`；`verify` 结论 `passed`、一致性 ✅、退出码 0）
**关联缺口**: `known_gaps.json` **N282 → `closed`**（`closed_at=2026-12-31`）；**N283 / N284 / N285 仍 `open`**（本轮按范围只记不修）
**关联缺口台账**: `docs/REAL_MACHINE_REGRESSION.md` §6.2 缺口 #5（**仍未关闭**，但「卡在产品侧」这一条已消除）
**关联事实源**: `docs/SOURCE-OF-TRUTH.md` §3（L2-b 行 / L1 行 / 收口段）/ §7（新增「2026-12-31（修 N282）」行）

---

## 一、这次做了什么

**背景**：第 2 轮真机取证发现文心一言站点已迁到 `chat.baidu.com`，而扩展的 7 处平台识别清单**一处都没跟** ⇒ 内容脚本在新域名上不注入、后台认不出平台 ⇒ **扩展在该站整条链路不工作**（记 `N282` P0）。当时 yiyan 的 L2 只能记 `unverified`：正文取到了，但那是**注入 adapter 源码**跑的，不等于扩展可用。

**本轮范围（用户明确）**：只修 N282（补域名 + 加清单一致性测试 + 复测），**N283 / N284 / N285 继续只记不修**。

**结论先行**：

- ✅ **N282 已修复**：`chat.baidu.com` 补进 **7 处生产清单** + **2 处易漏镜像** + **5 处镜像清单**；platformId 口径不变（仍是 `yiyan.baidu.com`）⇒ 不牵连能力矩阵与既有证据口径。
- ✅ **新增清单一致性守护**（`tests/platform-registry.test.mjs` 第 7 节，**7 条**）：把此前**完全没有测试**的三处（service-worker 注册表 / 别名表 / detect 覆盖）纳入对账；**三次变异实测新测试能报红**。
- ✅ **扩展级复测 pass**：加载 `dist` 真扩展 → 站点落到 `chat.baidu.com` → 生产 `GET_PAGE_STATE` 回 `platformId="yiyan.baidu.com"` + `hasInput=true`（⇒ manifest 覆盖 ⇒ **内容脚本确已注入**）→ 生产 `SEND_TO_AI` ok=true / 10782ms / **正文 19 字**「在常规十进制算术运算中，1+1等于2。」/ `timeoutSource=platform`（180000ms）→ 截图 pre/post 落盘。
- 📊 **L2-b 口径更新为「10 站全部跑过：5 站 `pass`、5 站 `unverified`、0 站 `not-run`」**；L1 复跑 yiyan 由 `detect_failed` 转为 `pass`。
- 🧯 **零回归**：全量扩展单测 **1858 条 / 1856 通过 / 1 失败 / 1 跳过**；那 1 条失败是**既有环境缺件**，在**未含本轮改动的主仓**上同样失败（基线 1851/1849/1）。

### 改了什么（7 处生产清单 + 2 处易漏镜像 + 5 处镜像清单）

| # | 位置 | 改法 | 为什么必须改 |
|---|---|---|---|
| 1 | `chrome-extension/manifest.json` → `host_permissions` | 加 `https://chat.baidu.com/*` | 缺 ⇒ 后台对该域**无权限**，`chrome.tabs.sendMessage` 送不进去 |
| 2 | 同上 → `content_scripts[0].matches` | 加同一行 | 缺 ⇒ **内容脚本根本不注入**（扩展装了像没装） |
| 3 | 同上 → `content_scripts[1].matches` | 加同一行 | MAIN world 的错误码采集同理 |
| 4 | `src/content/content-script.js` → `PLATFORM_CONFIGS` | 加 `"chat.baidu.com": YIYAN_SELECTORS` | key 是 **hostname**；缺 ⇒ 内容脚本拿不到选择器 |
| 5 | 同上 → `PLATFORM_RESPONSE_TIMEOUT` | 加 `"chat.baidu.com": 180000` | 缺 ⇒ 查表得 `undefined` ⇒ **静默落进 60 秒默认**（不报错、不告警） |
| 6 | `src/background/service-worker.js` → `adapters` | 加 `"chat.baidu.com": new YiyanAdapter()` | `getAdapter()` 走 `host.includes(platform)`；缺 ⇒ 后台**认不出平台** |
| 7 | `src/background/multi-platform-targets.js` → yiyan | `hostnames` 加 `"chat.baidu.com"` | 该表还被执行器**用来反查自己开的 tab**；缺 ⇒ 迁移后**找不到 tab** |
| 8 | `src/platforms/yiyan-adapter.js` → `detect()` | 加 `hostname.includes("chat.baidu.com")` | 页面侧口径（L1 探针 / 页面判定用）；缺 ⇒ 认不出站点 |
| 9 | `src/platforms/session-capabilities.js` → `HOSTNAME_ALIASES` | 加 `"chat.baidu.com": "yiyan.baidu.com"` | **易漏**：缺 ⇒ 会话能力查不到 ⇒ 误报「该站点无法新建会话」（假话） |
| 10 | `chrome-extension/tests/platforms.mjs` | yiyan `hostnames` 加同一项 | **测试侧唯一事实源**；所有对账都从它派生 |
| 11 | `tests/real-machine/outbound-blocklist.mjs` | `BLOCKED_HOSTS` 加 `"chat.baidu.com"` | 有守护测试强制（多平台目标每个 hostname 都必须被拦） |
| 12 | `tests/real-machine/multi-platform-e2e.mjs` | yiyan 域名数组加同一项 | 用来核对**自己开的 tab** 是否活着 |
| 13 | `tests/real-machine/clear-site-cookies.mjs` | `PLATFORM_HOST_TO_ID` 加 `"chat.baidu.com": "yiyan"` | 凭据落在新域名上 ⇒ 域名要能折回平台 id |
| 14 | `chrome-extension/public/source-catalog.js` | yiyan `hosts` 加同一项 | 服务源目录；不跟 ⇒ 新域名上的凭据/出网拦网对不上 |
| 15 | `docs/EXTERNAL_USER_ONBOARDING.md` | 域名清单加 `chat.baidu.com` | **对外用户文档**（CLAUDE.md 平台清单变更同步规则强制） |

**刻意没改的**：`README.md`（只列平台名、不含域名 ⇒ 无需改）；`multi-platform-targets` 的 `url` 仍写 `https://yiyan.baidu.com/`（旧入口会跳到新站，且新站裸域名是通用聊天入口、不带 `enter_type`）；`PLATFORM_CONFIGS` / `SESSION_CAPABILITIES` 的 **platformId 口径不变**（仍是 `yiyan.baidu.com`）—— 改 platformId 会牵连能力矩阵与既有证据口径。

### 新增的清单一致性守护（`tests/platform-registry.test.mjs` 第 7 节，7 条）

| 用例 | 守什么 | 为什么此前漏 |
|---|---|---|
| ★ service-worker 注册表 ↔ `platforms.mjs` **双向**对账 | 两边域名集合完全相同 | **全仓此前没有任何测试碰过注册表** ⇒ 后台加域而登记表没加（或反过来）一直静默漂移 |
| ★ 生产识别口径 `host.includes` 把每个域名解析到**同一平台** | 注册表顺序不会让域名被别的 key 抢走 | `getAdapter()` 是子串匹配 + 插入顺序；新增 baidu 三兄弟后必须钉住 |
| ★ `PLATFORM_CONFIGS` ↔ `PLATFORM_RESPONSE_TIMEOUT` **逐域名**集合一致 | 两表 key 集合相同 | 现有守护只要求「每平台至少一个域名有条目」⇒ **加了域名忘了加 timeout 照样全绿**，而那个域名会静默变 60 秒 |
| ★ `HOSTNAME_ALIASES` 覆盖全部「非主域名」 | 没有能力矩阵条目的域名都必须有别名 | 别名表此前是私有的 ⇒ 站点换域名时漏一行就误报「未知站点」 |
| ★ 别名两端同表同平台 | 别名 key 与目标都在登记表且属同一平台 | 折错平台 ⇒ 能力张冠李戴 |
| ★ `detect()` 接受该平台**全部**域名（已知例外见 N284） | 逐平台逐域名实测 `detect()` | 模拟层矩阵**只测 `hostnames[0]`** ⇒ 新加的域名永远测不到 ⇒ **这正是 N282 的漏点** |
| ★ 已知例外表每一项仍真的 detect 不了 | 例外表不是免死金牌 | 防止例外表烂掉 / 修好后不清理 |

**反向验证（三次变异实测，确认判据能区分）**：

| 变异 | 预期 | 实测 |
|---|---|---|
| 从 service-worker 注册表删 `chat.baidu.com` | 注册表对账 + 识别口径两条红 | ✅ **2 条红** |
| 从 `PLATFORM_RESPONSE_TIMEOUT` 删 `chat.baidu.com` | timeout 表对账红（报「静默落进 60 秒默认」） | ✅ **1 条红**，报错信息正是那句 |
| 从 yiyan `detect()` 删 `chat.baidu.com` | detect 全域名覆盖红 | ✅ **1 条红** |

### 复测（扩展级，加载 `dist` 真扩展）

**为什么必须走扩展级**：第 2 轮那次是**注入 adapter 源码**跑的（adapter 层闭环），**证明不了扩展可用** —— N282 的本质正是「扩展在现役域名上不注入、不认平台」。本轮加载真扩展、走 SW 真链路（`GET_ADAPTER` → `GET_PAGE_STATE` → `SEND_TO_AI`），且**故意不传 `config.timeout`**，让等待上限落到站点例外表 ⇒ `timeoutSource="platform"` 就是新域名条目生效的直接证据。

| 环节 | 实测结果 |
|---|---|
| 扩展本体 | `dist`（`node build.js` 产物）；extId `kdnpaielbmmhodjnpmkmefjmgfgecill`；SW 自检 `hasGate=true / hasStatusSelector=true / hasMin50=true` + **`hasChatBaiduInSw=true`**（新域名确在打包产物里） |
| 打开站点 | 走 `https://yiyan.baidu.com/` ⇒ **finalUrl = `https://chat.baidu.com/?enter_type=yiyan_site`**（title「百度文心助手 - 办公学习一站解决」） |
| **扩展级可达性** | 生产 `GET_PAGE_STATE` ⇒ **`platformId="yiyan.baidu.com"`、`hasInput=true`、`messageCount=0`** ⇒ ① manifest 覆盖 ⇒ 内容脚本**确已注入**；② SW 认出该站；③ `PLATFORM_CONFIGS` 命中 ⇒ 选择器可用 |
| **发送** | 生产 `SEND_TO_AI`（生产 `injectTextSmart` + `clickSendCore` + 生产 `waitForResponse` + 生产正文抽取）⇒ `ok=true`、`elapsedMs=10782`、`duration=10510`、`messageCount=1` |
| **取回正文** | **19 字「在常规十进制算术运算中，1+1等于2。」**（与第 2 轮 adapter 层那次的正文**逐字相同**） |
| **等待上限** | `timeoutMs=180000`、**`timeoutSource="platform"`**、`timeoutClampedFrom=null` ⇒ 新域名在 `PLATFORM_RESPONSE_TIMEOUT` 里的条目**真的生效**（不是静默 60 秒） |
| 截图 | `.pre.png` / `.post.png` 同页可见：用户气泡「请用一句话回答：1+1 等于几?」+ AI 回答「在常规十进制算术运算中，1+1等于2。」；右上角仍是「登录」⇒ **游客态** |
| 登录态 | 账号区只有「请登录」入口 ⇒ **游客态**；**未登录、未代填、未点任何同意类/登录类按钮**；登录态**只看页面渲染**，未读 cookie / localStorage / 任何凭据值 |
| 发送方 | `sentBy = "agent-proxy-in-browser"`（**不是「真人」**） |

**与第 2 轮的口径对照**（同一站、同一 profile、同一提示词）：

| | 第 2 轮（adapter 层） | 本轮（扩展级） |
|---|---|---|
| finalUrl | `chat.baidu.com/?enter_type=yiyan_site` | 同 |
| 正文 | 19 字「在常规十进制算术运算中，1+1等于2。」 | **逐字相同** |
| 生产等待 | settled=true / 12002ms | ok=true / 10782ms |
| **扩展可达性** | ✗ **未验证**（manifest 无该域名 ⇒ 内容脚本不注入） | ✅ **`platformId="yiyan.baidu.com"` + `hasInput=true`** |
| 判定 | `unverified` | **`pass`** |

⇒ 第 2 轮判 `unverified` 是对的（adapter 跑通 ≠ 扩展可用）；本轮补上的正是那一层证据。

### 执行命令

```bash
# ── 工作树（改产品代码 ⇒ 按事项约定在 .worktrees/ 下做）──────────────────
cd /Users/raymondna/Documents/AI-collab/ai-collab-base
git worktree add .worktrees/fix-n282-yiyan-domain-20261228 -b fix/n282-yiyan-domain-20261228 main
cd .worktrees/fix-n282-yiyan-domain-20261228/chrome-extension
ln -s /Users/raymondna/Documents/AI-collab/ai-collab-base/chrome-extension/node_modules node_modules

# ── 构建（真机跑的是 dist ⇒ 必须重建）──────────────────────────────────
node build.js                       # dist/manifest.json 与 dist/*.js 均含 chat.baidu.com

# ── 离线门禁：新增的清单一致性守护 + 反向验证 ────────────────────────────
node --test tests/platform-registry.test.mjs          # 22 passed（本轮新增 7 条）
# 三次变异实测（每次改完立刻还原）：
#   删 service-worker 注册表条目 ⇒ 2 条红
#   删 PLATFORM_RESPONSE_TIMEOUT 条目 ⇒ 1 条红
#   删 yiyan detect() 条件 ⇒ 1 条红
node tests/run-tests.mjs             # 全量：1858 tests / 1856 pass / 1 fail(既有环境缺件) / 1 skipped

# ── 扩展级复测（加载 dist 真扩展 + 走 SW 真链路）────────────────────────
ALLOW_FROZEN=1 PRECHECK=1 PLATFORM=yiyan CANDIDATES=yiyan \
  OUT=../collaboration/results/real-machine-runs/evidence/N282-precheck-yiyan-2026-12-28.json \
  node tests/real-machine/l2-platform-auto.mjs
ALLOW_FROZEN=1 PLATFORM=yiyan \
  node .runtime/n282-yiyan-extension-retest-2026-12-28.mjs   # 一次性驱动，落 .runtime/（gitignore）
ALLOW_FROZEN=1 node tests/real-machine/dom-contract-probe.mjs \
  --platform=yiyan --locale=zh-CN --probe-send-button \
  --profile-dir="$HOME/Library/Application Support/rm-qianwen-l2-profile" \
  --out=../collaboration/results/real-machine-runs/evidence/L1-2026-12-31-n282-profile-zh-CN.json

# ── 台账登记与对账 ──────────────────────────────────────────────────────
python3 scripts/real_machine_regression.py init --run-id RMR-2026-12-31-04 \
  --platforms yiyan --locales zh-CN --operator "MCode(AGENT_EXEC)" --driver browser-extension \
  --purpose "N282 修复后复测文心一言（扩展级）"
python3 scripts/real_machine_regression.py record --run-id RMR-2026-12-31-04 --layer L1 --platform yiyan \
  --status pass --locale zh-CN --reason "..." --evidence-file .../L1-2026-12-31-n282-profile-zh-CN.json
python3 scripts/real_machine_regression.py record --run-id RMR-2026-12-31-04 --layer L2 --platform yiyan \
  --status pass --locale zh-CN --reason "..." --evidence-file .../L2-yiyan-2026-12-31.n282-extension.json
python3 scripts/real_machine_regression.py verify --run-id RMR-2026-12-31-04

# ── 仓库门禁 ────────────────────────────────────────────────────────────
python3 -m pytest tests/unit/test_declared_env_and_gaps.py -q --basetemp=/tmp/pytest-gaps-1231
python3 -m pytest tests/unit/test_real_machine_regression.py -q --basetemp=/tmp/pytest-rmr-1231
python3 -m ai_collab.cli tasks check-result --file collaboration/results/RESULT-N282-YIYAN-DOMAIN-FIX-2026-12-31.md
python3 -m ai_collab.result_gate --staged --quiet
python3 scripts/sync_agent_memory.py --check
```

### 验证结果

| 检查 | 结果 |
|---|---|
| **N282 修复范围** | ✅ 7 处生产清单 + 2 处易漏镜像 + 5 处镜像清单全部带 `chat.baidu.com`（逐处 grep 核对，见「改了什么」表） |
| **构建产物含新域名** | ✅ `dist/manifest.json` 的 `host_permissions` 与**两段** `content_scripts.matches` 都含 `https://chat.baidu.com/*`；`dist/content-script.js` 7 处、`dist/service-worker.js` 11 处命中；`dist/manifest.json` JSON 合法 |
| **新增守护（7 条）** | ✅ `tests/platform-registry.test.mjs` **22 passed**（原 15 + 新 7） |
| **反向验证（3 次变异）** | ✅ 删注册表条目 ⇒ **2 条红**；删 timeout 条目 ⇒ **1 条红**（报错正是「静默落进 60 秒默认」）；删 detect 条件 ⇒ **1 条红** ⇒ 判据能区分，不是恒绿 |
| **全量扩展单测** | ✅ **1858 条 / 1856 通过 / 1 失败 / 1 跳过**；**基线对照**：未含本轮改动的主仓同跑 **1851 / 1849 / 1 / 1** ⇒ 新增 7 条全过、**零回归** |
| **那 1 条失败归属** | ✅ `delivery-consistency.test.mjs`（交付包目录 `W-D2-delivery-2026-12-26-FOR-TESTER` 不在仓库里）—— **主仓基线同样失败、同因** ⇒ 既有环境缺件，**与本轮无关** |
| **扩展级复测** | ✅ `GET_PAGE_STATE.platformId="yiyan.baidu.com"` + `hasInput=true`（内容脚本确已注入）+ `SEND_TO_AI ok=true` / 10782ms / **正文 19 字** / `messageCount=1` / `timeoutSource=platform`（180000ms）+ 截图 pre/post |
| **判定口径** | ✅ 按「**生产等待逻辑 + 取回回复正文 + 截图**」三者成立判 `pass`；**不依赖**证据文件里的 `verdict` 字段（N279 已证该字段全假） |
| **台账对账** | ✅ `verify` 结论 **`passed`**、一致性 **无问题**、退出码 **0**；L2 pass 分通道 `{'browser-extension': 1, 'app': 0}` |
| **同源 L1 支撑** | ✅ `RMR-2026-12-31-04` 的 L1 `pass` + 同份探针证据（yiyan 由 `detect_failed` 转为 `pass`：输入框 `textarea.ci-textarea`、发送按钮 `#ci-submit-button-ai` 命中）⇒ 满足「L2 pass 必须由同一 (platform, driver) 的 L1 pass 支撑」 |
| **缺陷台账** | ✅ `known_gaps.json` **N282 → `closed`**（`closed_at=2026-12-31` + `close_reason` + `appended_evidence` + `verification`）；**N283 / N284 / N285 仍 `open`**；`N284` 追加实测出的三个具体 detect 缺口；`updated_at` → `2026-12-31T06:30:00+08:00`；条目数仍 **282** |
| **台账格式门禁** | ✅ `tests/unit/test_declared_env_and_gaps.py` **11 passed**（含 closed 必须有 `closed_at`、id 唯一、`where` 指向真实文件且行号不越界） |
| **事实源同步** | ✅ §3 L2-b 行（**5 pass / 5 unverified / 0 not-run**，yiyan 移入 pass 名单并附扩展级读数）、§3 L1 行（补记本次 L1）、§3 收口段（口径 ③保留并注明已消除）、§7 新增「2026-12-31（修 N282）」行 |
| **缺口台账同步** | ✅ `docs/REAL_MACHINE_REGRESSION.md` §6.2 缺口 #5：首列「只有 **5** 站闭环」、第二列「**5** 站 `unverified`」、追加 2026-12-31 更新段（**仍未关闭**） |
| **对外文档同步** | ✅ `docs/EXTERNAL_USER_ONBOARDING.md` 的文心一言域名清单含 `chat.baidu.com`；`README.md` 只列平台名不含域名 ⇒ 无需改 |
| **未代登录 / 未点同意类** | ✅ 游客态；**未扫码、未填任何字段、未点任何同意类/关闭类按钮**；登录态**只看页面渲染**（账号区文字），未读 cookie / localStorage / 任何凭据值 |
| **口径标注** | ✅ 证据 `sentBy="agent-proxy-in-browser"`；台账 `reason`/`notes` 写明「Agent 代点、游客态」；**没有任何地方写成「真人」** |
| **证据可机检** | ✅ 证据含第一手字段：`extension.swProbe`（含 `hasChatBaiduInSw`）、`page.finalUrl`、`adapter.getPageState`（`platformId`/`hasInput`）、`send`（`ok`/`elapsedMs`/`content`/`contentLength`/`messageCount`/`timeoutMs`/`timeoutSource`）；截图路径实际存在 |
| **扩展级预检留痕** | ✅ `N282-precheck-yiyan-2026-12-31.json`（发送前的勘察，不导 Pack、不发消息）：扩展加载成功（extId + SW 自检 `hasGate/hasStatusSelector/hasMin50` 全 true）、`finalUrl=https://chat.baidu.com/?enter_type=yiyan_site`、`composerVisible=true`、`composerCount=2`、`looksLikeLogin=false`、账号区只有「请登录」⇒ **游客态** |
| **产品代码改动范围** | ✅ 只动与域名清单相关的位置：`manifest.json`、`content-script.js`（两张表）、`service-worker.js`（注册表 + 注释里的域名个数）、`multi-platform-targets.js`、`yiyan-adapter.js`（`detect()`）、`session-capabilities.js`（别名表 + 导出）、`tests/platforms.mjs`、`public/source-catalog.js`；**未碰任何选择器逻辑** |
| **未推送 / 未打 tag / 未改写历史** | ✅ 未执行任何 `git push`、未 `tag`、未改写历史 |

### 风险

1. **本轮只消掉了「产品侧」这一类缺口，缺口 #5 仍未关闭**：L2-b 现在是「10 站全部跑过、5 站 `pass`、5 站 `unverified`、0 站 `not-run`」。剩下的 5 站全部卡在**站点侧或环境侧**（千问=游客态登录墙、Gemini=地区拒答 1060、kimi=免费额度耗尽、yuanbao=微信扫码登录墙、stepfun=发送后跳 `account.stepfun.com/login`）⇒ **我方已无「产品侧」未修项**，但覆盖面缺口（真人发送层 / 游客态 vs 登录态对齐 / 浮层与同意横幅路径）仍在。
2. **「真人亲手点发送」这一层至今无人验证**：10 站发送全部由 **Agent 代点**。本轮 yiyan 的 `pass` 是「扩展在游客态下能用」，**不等于**「真人登录后能用」。
3. **`N284` 仍 open，且本轮实测出三个具体 detect 缺口**：`kimi.moonshot.cn`、`longcat.ai`、`qianwen.aliyun.com` 三个域名的 `detect()` 认不出（登记表认得、生产 `host.includes` 也认得 ⇒ 只影响 L1 探针口径）。本轮按范围**只记不修**，但已把它们写成**显式清单** `KNOWN_DETECT_GAPS` 并用两条测试双向盯着 ⇒ 修好后必须从表里删。
4. **新守护的判据比旧守护严，会在「故意只加部分域名」时报红**：例如将来有人只想给 `chat.baidu.com` 配一个不同超时值、或让某个次要域名不被 `detect()` 认，都会撞上第 7 节的断言。这是有意的 —— 旧守护（每平台任一域名有条目）正是 N282 这类漂移能静默发生的成因。
5. **`timeoutSource="platform"` 依赖 `PLATFORM_RESPONSE_TIMEOUT` 的逐域名完整性**：本轮已加 `chat.baidu.com` 条目并用「两表 key 集合完全一致」钉住；但**这张表是技术债**（content-script.js 自己的注释写明「收口时删掉本表」）⇒ 收口前它就是「加域名必须同时加两处」的隐性耦合点。
6. **`detect()` 与生产 `getAdapter()` 仍是两套口径**（N284 的根因）：本轮只把**两边都对齐到登记表**，没有统一实现。站点再改域名时，两边仍要各改一次 ⇒ 新守护能**立刻报红**，但不能替人改。
7. **本轮真机用的是既有 profile `rm-qianwen-l2-profile` 的游客态**：结论强绑定于「游客态 + 既有出口」。换出口/换登录态后 yiyan 的结论可能变（kimi 就是「登录了却因额度打不出话」的反例）。
8. **本轮在 profile 里留下了真实会话痕迹**（yiyan 会话历史多了一条「请用一句话回答：1+1 等于几?」及其回复）—— 这是取证本身的产物，不是可回滚项。
9. **`N283` / `N285` 仍是开放缺陷**，与本轮无关但会影响后续取证读数：ChatGLM 正文仍可能带状态行污染（判定仍算 pass、产物不可直接展示）；仓库自带观测器 `l2-send-observer.mjs` 的采样循环仍无导航容错（凡「发送后跳页」的站仍会中断）。

### 回滚

- 本轮是**两次本地提交**（分支 `fix/n282-yiyan-domain-20261228`）。撤销提交（保留工作树内容）：`git reset --soft HEAD~2`；连工作树一起退：`git reset --hard HEAD~2`。分支尚未合入 `main`，`main` 不受影响。
- **产品代码回滚**：两次提交都在分支上，`git revert` 或 `git reset` 均可；不需要单独回滚 `chrome-extension/src/**`。
- **新增文件**直接删即可：`collaboration/results/real-machine-runs/evidence/L2-yiyan-2026-12-31.n282-extension.json`（+ `.pre.png` / `.post.png`）、`L1-2026-12-31-n282-profile-zh-CN.json`、`collaboration/results/real-machine-runs/RMR-2026-12-31-04.json`、本报告。
- **台账回滚**：`known_gaps.json` 把 N282 改回 `"status": "open"` 并删掉 `closed_at` / `close_reason` / `appended_evidence` / `verification`，同时删掉 N284 的 `appended_evidence`；`updated_at` 改回 `2026-12-28T16:14:13+08:00`。
- **文档回滚**：`docs/SOURCE-OF-TRUTH.md` 的 §3 三处与 §7 新增行、`docs/REAL_MACHINE_REGRESSION.md` §6.2 缺口 #5 的三处、`docs/EXTERNAL_USER_ONBOARDING.md` 的域名行，分别回退对应段落即可。
- **未推送、未打 tag、未改写历史** ⇒ 远端与历史保持原样；交付包、其它分支与 `.worktrees/` 下其余工作树**全程未动**。
- ⚠️ `collaboration/results/real-machine-runs/evidence/token-watch-offline.jsonl` 的改动**不属于本轮**（token-watch 守护进程写入），**未纳入本轮任何提交**，回滚本轮提交不会动它。
