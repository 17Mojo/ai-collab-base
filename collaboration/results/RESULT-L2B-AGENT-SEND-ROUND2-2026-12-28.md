# RESULT-L2B-AGENT-SEND-ROUND2-2026-12-28

**状态**: completed
**任务**: L2-b 第 2 轮真机发送取证 —— 把第 1 轮记为 `not-run` 的 7 站（deepseek / kimi / longcat / yiyan / yuanbao / chatglm / stepfun）各跑一次 Agent 代点发送取证
**执行**: MCode（AGENT_EXEC）　**复核**: CodeArts（AGENT_TEST）
**分支**: `main`（本地；**未推送**，基线 `main` @ `b2552f9`）
**日期**: 2026-12-28
**关联台账**: `collaboration/results/real-machine-runs/RMR-2026-12-28-03.json`（7 站 × L1/L2 共 14 条；L2 `pass` 3 站 + `unverified` 4 站；`verify` 结论 `partial`、一致性 ✅、退出码 2）
**关联缺口**: `docs/REAL_MACHINE_REGRESSION.md` §6.2 缺口 #5（**仍未关闭**，本轮按结果更新）
**关联事实源**: `docs/SOURCE-OF-TRUTH.md` §3（L2-b 行 / L1 行 / 收口段）/ §7（2026-12-28 第 2 轮行）
**新增缺陷台账**: `known_gaps.json` N282（P0）/ N283（P2）/ N284（P1）/ N285（P2），全部 `open`，**按冻结令只记不修**

---

## 一、这次做了什么

**背景**：L2-b（发送→等回复→取正文）此前只有 duck.ai 一站跑通闭环。第 1 轮之后，`RMR-2026-12-05-01` 里的 **7 个站 L2 仍全记 `not-run`**。本轮把这 7 站各跑一次真机发送取证，目标是把这层「没跑」清掉，并给每个 `unverified` 找到**具体归因**（站点侧 vs 产品侧）。

**结论先行**：
- ✅ **3 站拿到真实 AI 回复正文 ⇒ L2 `pass`**：**deepseek**（生产 `waitForResponse` settled=true / 8502ms / messageCount=1，正文 9 字「1+1 等于 2。」）、**longcat**（settled=true / 10001ms，正文 9 字同上）、**chatglm**（settled=true / 15501ms，正文 17 字「思考结束思考结束1+1 等于 2。」—— ⚠️ **含站点状态行污染**，答案本身完整）。
- ⚠️ **4 站 `unverified`，归因各不相同**：**kimi**=站点侧免费额度耗尽；**yuanbao**=发送前被生产拦截检测识别微信登录弹窗（未发送）；**stepfun**=发送做成后页面跳 `account.stepfun.com/login`；**文心一言 yiyan**=⚠️ **仅 adapter 层闭环**，站点已迁 `chat.baidu.com`，而扩展 5 处平台清单全无该域名 ⇒ **扩展在该站实际不可用**（故不记 pass）。
- 📌 **7 站的发送动作全部做成**（生产 `clickSendCore` 均返回 `path=button`/`clicked=true`）——「点不动发送」不是本轮的问题；卡点全在**站点侧**或**产品侧的域名清单**。
- 📊 **累计口径**：10 站（第 1 轮 3 站 + 本轮 7 站）**全部跑过 L2-b**，**再无 `not-run`**；其中 **4 站 `pass`**（duck / deepseek / longcat / chatglm）、**6 站 `unverified`**。

**口径声明（读结论前必须先读这一段）**：

| 维度 | L2-b 原定义 | 本轮实际（7 站） |
|---|---|---|
| 谁点发送 | 真人 | **Agent 代点**（生产 `send-control.js#clickSendCore`） |
| profile 状态 | 已登录 | **既有 profile `rm-qianwen-l2-profile`**（不是新访客 context）；其中 yuanbao / stepfun 在该 profile 下**站点侧仍未登录** |
| 判定依据 | 真人肉眼确认回复 | **生产等待返回 + 生产抽取正文 + 截图**三者互证（不依赖证据文件里的 `verdict` 字段 —— N279 已证该字段全假） |

⇒ 证据里的 `sentBy` 字段一律写 `agent-proxy-in-browser`，**不是 `human-in-browser`**；台账每条 L2 记录的 `reason`/`notes` 里同样写明「Agent 代点」。

**产出六件**（改动只落在证据、记录与文档，**未改任何产品代码** ⇒ 按事项约定直接在主目录提交，不另开工作树）：

1. **真机发送证据**（新增）`collaboration/results/real-machine-runs/evidence/L2-{deepseek,kimi,longcat,yiyan,yuanbao,chatglm}-2026-12-28.round2.agent-proxy.json` + 同名 `.pre.png` / `.post.png`；yuanbao 另有 `.blocked.png`（拦截截图）；`L2-stepfun-2026-12-28.round2.agent-proxy.json` + `.pre.png`（**第 1 次跑，导航打断采样、判定不成立，保留作过程留痕**）与 `L2-stepfun-2026-12-28.round2b.agent-proxy.json` + `.pre/.post/.blocker.png`（**补跑，容错版，结论以此为准**）。
2. **驱动汇总**（新增）`L2-agent-send-2026-12-28.round2.summary.json` 与 `L2-agent-send-2026-12-28.round2b.summary.json`（逐站 outcome / 生产等待 / 正文 / 帧数 / 拦截，一次看全）。
3. **当日 L1 只读证据**（新增）两份：`L1-2026-12-28-round2b-profile-zh-CN.json`（**与 L2 同一 profile**：6 站 `pass` + yiyan `detect_failed`）与 `L1-2026-12-28-round2-zh-CN.json`（新访客 context：5 站 `pass` + deepseek `login_wall` + yiyan `detect_failed`）。
4. **台账登记**（新增）`RMR-2026-12-28-03.json`（14 条记录）。
5. **缺陷台账**（改）`known_gaps.json`：新增 **N282 / N283 / N284 / N285** 四条。
6. **事实源与缺口台账**（改）`docs/SOURCE-OF-TRUTH.md` §3（L2-b 行、L1 行、收口段）+ §7（新增「2026-12-28（第 2 轮）」行）；`docs/REAL_MACHINE_REGRESSION.md` §6.2 缺口 #5（首列「尚未跑过任何一次」已过时 → 订正；追加本轮更新，**仍未关闭**）。`README.md` 未改 —— 它的状态字段本就引用事实源，不另写一份数字。

### 七站结果（逐项均为实测，证据可机检）

**deepseek zh-CN —— ✅ 完整闭环**

| 环节 | 实测结果 |
|---|---|
| 页面 | 生产 adapter 找到输入框（`textarea`）；发送键 `div[role="button"][class*="ds-button--primary"]`；注入前 `disabled=true`（空输入框正常态） |
| 登录态 | **页面渲染判定 `looksLoggedIn=true`**（无登录入口/弹窗/提示语/账号区文字）⇒ 该 profile 在 deepseek 上是登录态；**未读 cookie、未读 localStorage、未读任何凭据值** |
| 浮层 | `overlayHandling.dismissed=false` —— **没有点过任何浮层按钮** |
| 注入 | 生产 `injectTextSmart` 成功 |
| **发送** | 生产 `clickSendCore` ⇒ `path=button` / `reason=button-clicked` / `clicked=true` / `enterDispatched=false` |
| 等待 | 18 帧采样；正文**第 2 帧即非空** |
| **生产判定** | `productionWait.settled=**true**`、`result.messageCount=1`、`result.duration=8502`、`result.content="1+1 等于 2。"`、`error=null` |
| **取回正文** | **9 字「1+1 等于 2。」**；截图 pre/post 同页可见同一张回复卡 |
| 结论 | **L2 `pass`**（同源 L1 亦 `pass`） |

**longcat zh-CN —— ✅ 完整闭环**

| 环节 | 实测结果 |
|---|---|
| 页面 | 输入框 `div[role="textbox"]`；发送键 `div.send-btn` |
| 登录态 | `looksLoggedIn=false`，但**登录提示语为「请先登录」**（站点允许游客发问，只提示不拦）⇒ 游客态也能拿到回复 |
| **发送** | `path=button` / `clicked=true` |
| 等待 | 21 帧采样；正文**第 5 帧非空** |
| **生产判定** | `settled=true`、`messageCount=1`、`duration=10001`、`content="1+1 等于 2。"` |
| **取回正文** | **9 字「1+1 等于 2。」**；截图同页可见 |
| 结论 | **L2 `pass`**（同源 L1 亦 `pass`） |

**chatglm zh-CN —— ✅ 完整闭环，但正文带污染**

| 环节 | 实测结果 |
|---|---|
| 页面 | 输入框 `textarea`；发送键 `button.send-button[aria-label="发送"]`（站点侧登录入口 `general-home__login-button` 可见） |
| **发送** | `path=button` / `clicked=true` |
| 等待 | 32 帧采样 |
| **生产判定** | `settled=true`、`messageCount=1`、`duration=15501` |
| **取回正文** | **17 字「思考结束思考结束1+1 等于 2。」** ⇒ ⚠️ **站点状态行「思考结束」被混进正文**（答案「1+1 等于 2。」完整在尾部）⇒ 已记 `N283` |
| 结论 | **L2 `pass`**（按「生产等待 + 回复正文 + 截图」三件事成立），但**产物带污染**，台账 `notes` 里写明 |

**文心一言 yiyan zh-CN —— ⚠️ 仅 adapter 层闭环，不等于扩展可用 ⇒ `unverified`**

| 环节 | 实测结果 |
|---|---|
| 页面 | 走 `https://yiyan.baidu.com/` ⇒ 站点**自动跳到** `https://chat.baidu.com/?enter_type=yiyan_site`（`finalUrl` 留痕） |
| 发送 | `path=button` / `clicked=true`（在 chat.baidu.com 上） |
| **生产判定** | `settled=true`、`messageCount=1`、`duration=12002` |
| **取回正文** | **19 字「在常规十进制算术运算中，1+1等于2。」** ⇒ **adapter 层（选择器 + 发送 + 等待）本身完全可用** |
| **但扩展跑不通** | 扩展的 `manifest.json` host_permissions / content_scripts.matches、`content-script.js` 的 `PLATFORM_CONFIGS`、`service-worker.js` 的 `adapters`（`host.includes` 子串匹配）、`multi-platform-targets.js` 的 hostnames、`yiyan-adapter.js` 的 `detect()` —— **全部只有 `yiyan.baidu.com` / `wenxin.baidu.com`** ⇒ 在 `chat.baidu.com` 上内容脚本**不注入**、后台**认不出平台** ⇒ **扩展在该站实际不可用**（已记 `N282` **P0**） |
| 结论 | **L2 记 `unverified`**（不记 pass：① 扩展在该站不可用；② 本平台无同源 L1 `pass` —— 探针 `detect_failed`，按台账口径 L2 `pass` 必须有同源 L1 `pass` 支撑） |

**kimi zh-CN —— 站点侧免费额度耗尽 ⇒ `unverified`**

| 环节 | 实测结果 |
|---|---|
| 页面 | 输入框 `div.chat-input-editor`；发送键 `div.send-button-container`；账号区有已登录账号（`looksLoggedIn=true`） |
| **发送** | `path=button` / `clicked=true` |
| 等待 | 297 帧采样，**生产消息列表计数全程恒 0**（**不是**选择器漏命中） |
| **生产判定** | `settled=true` 但 `result=null`、`error="kimi.com: Response timeout"` ⇒ 站点**没回话**，不是扩展取不到 |
| 截图 | post 截图可见站点顶部浮层「**免费额度已用完，将于 2027-01-04 重置**」 |
| 结论 | **L2 `unverified`**（环境不满足：额度耗尽，等 2027-01-04 重置后可复跑） |

**yuanbao zh-CN —— 发送前被登录弹窗拦下（未发送）⇒ `unverified`**

| 环节 | 实测结果 |
|---|---|
| 拦截检测 | 生产 `challenge-detect.js#detectInteractionBlocker` 命中登录容器 `div.hyc-login__dialog.hyc-login__dialog--V2`（1440×900）⇒ **发送前停下**，`outcome=blocked-before-send`，**0 帧采样** |
| 截图 | `.blocked.png` = 元宝**微信扫码登录弹窗**（二维码 + 「上次登录」按钮 + 协议勾选项）；右下角显示「未登录」 |
| 未点任何按钮 | ✅ **未扫码、未点「上次登录」、未勾选协议** |
| 结论 | **L2 `unverified`**（站点要求登录，本轮未发送 ⇒ 无回复可等） |

**stepfun zh-CN —— 发送做成后站点跳登录页 ⇒ `unverified`**

| 环节 | 实测结果 |
|---|---|
| 页面 | 输入框 `textarea[data-slot="textarea"]`；发送键 `button[aria-label="发送"]` |
| **发送** | `path=button` / `clicked=true` ⇒ **发送动作做成了** |
| **站点行为** | 发送后**页面导航**到 `https://account.stepfun.com/login?redirect=…studio.stepfun.com…` ⇒ 等待期拦截检测命中 `login` |
| 生产判定 | `settled=false`、`error="等待尚未启动"`（导航后等待上下文丢失，adapter bundle 作为 init script 会重新注入 ⇒ 采样可继续但等待对象已换） |
| **第 1 次跑为何不算数** | `L2-stepfun-2026-12-28.round2.agent-proxy.json`：`outcome=error`、**0 帧**、无 post 截图 —— 站点导航让 `page.evaluate` 抛「Execution context was destroyed」，**整站采样中断** ⇒ 不满足「生产等待 + 回复正文 + 截图」，不能判 pass。已给驱动采样循环加容错（`sampleOnce`/`readProductionWait`/`detectBlocker` 各自 try/catch，导航只记一帧错误并继续等）后**补跑**得 298 帧连续采样 ⇒ 结论以 `.round2b.` 为准 |
| 结论 | **L2 `unverified`**（站点要登录；并已记 `N285`：仓库自带观测器 `l2-send-observer.mjs` 有同型脆弱性，**至今未修**） |

### 执行命令

```bash
cd chrome-extension

# 第 2 轮 7 站真机发送（headed Chrome + 既有 profile rm-qianwen-l2-profile；
# ALLOW_FROZEN=1 逐站放行，痕迹落证据 freezeGate.unfrozenBy；I_WILL_SEND=1 是硬闸门）
ALLOW_FROZEN=1 I_WILL_SEND=1 STAMP=2026-12-28.round2 \
  JOBS="deepseek:zh-CN:https://chat.deepseek.com/,kimi:zh-CN:https://www.kimi.com/,longcat:zh-CN:https://longcat.chat/,yiyan:zh-CN:https://yiyan.baidu.com/,yuanbao:zh-CN:https://yuanbao.tencent.com/,chatglm:zh-CN:https://chatglm.cn/,stepfun:zh-CN:https://studio.stepfun.com/" \
  node .runtime/l2b-agent-send-2026-12-28.mjs

# stepfun 补跑（采样循环加容错后；新 STAMP，不覆盖旧证据）
ALLOW_FROZEN=1 I_WILL_SEND=1 STAMP=2026-12-28.round2b JOBS="stepfun:zh-CN:https://studio.stepfun.com/" \
  node .runtime/l2b-agent-send-2026-12-28.mjs

# 当日 L1 只读证据：① 与 L2 同 profile（台账采用这份）② 新访客 context（留档）
ALLOW_FROZEN=1 node tests/real-machine/dom-contract-probe.mjs \
  --platform=deepseek,kimi,longcat,yiyan,yuanbao,chatglm,stepfun --locale=zh-CN --probe-send-button \
  --profile-dir="$HOME/Library/Application Support/rm-qianwen-l2-profile" \
  --out=../collaboration/results/real-machine-runs/evidence/L1-2026-12-28-round2b-profile-zh-CN.json
ALLOW_FROZEN=1 node tests/real-machine/dom-contract-probe.mjs \
  --platform=deepseek,kimi,longcat,yiyan,yuanbao,chatglm,stepfun --locale=zh-CN --probe-send-button \
  --out=../collaboration/results/real-machine-runs/evidence/L1-2026-12-28-round2-zh-CN.json

# 台账登记与对账
python3 scripts/real_machine_regression.py init --run-id RMR-2026-12-28-03 \
  --platforms deepseek,kimi,longcat,yiyan,yuanbao,chatglm,stepfun --locales zh-CN \
  --operator "MCode(AGENT_EXEC)" --purpose "L2-b 第 2 轮：7 站真机发送取证"
python3 scripts/real_machine_regression.py record --run-id RMR-2026-12-28-03 --layer L1 --platform <p> --status <pass|unverified> --locale zh-CN --reason "..." --evidence "..." --evidence-file .../L1-2026-12-28-round2b-profile-zh-CN.json
python3 scripts/real_machine_regression.py record --run-id RMR-2026-12-28-03 --layer L2 --platform <p> --status <pass|unverified> --locale zh-CN --reason "..." --evidence "..." --evidence-file .../L2-<p>-2026-12-28.round2{,b}.agent-proxy.json
python3 scripts/real_machine_regression.py verify --run-id RMR-2026-12-28-03

# 门禁与契约
python3 -m pytest tests/unit/test_declared_env_and_gaps.py -q --basetemp=/tmp/pytest-gaps-1228
python3 -m ai_collab.cli tasks check-result --file collaboration/results/RESULT-L2B-AGENT-SEND-ROUND2-2026-12-28.md
python3 -m ai_collab.result_gate --staged --quiet
python3 scripts/sync_agent_memory.py --check
```

### 验证结果

| 检查 | 结果 |
|---|---|
| **L2 `pass` 三站（deepseek / longcat / chatglm）** | ✅ 三站生产 `waitForResponse` 均 `settled=true`（8502 / 10001 / 15501ms、`messageCount=1`、`error=null`）+ **生产抽取正文非空**（9 / 9 / 17 字）+ **截图 pre/post 同页可见**；判定**不依赖** `verdict` 字段（N279 已证该字段全假），三者互证 |
| 台账对账 | ✅ `verify` 结论 **`partial`**、一致性 **无问题**、退出码 **2**（= 记录一致但未全站 pass）；分通道 L2 pass 计数 `{'browser-extension': 3, 'app': 0}` |
| **L2 `pass` 的同源 L1 支撑** | ✅ deepseek / longcat / chatglm 三站均有**同 profile** 的 L1 `pass` 记录 + 同份探针证据文件（`outcome=pass`，与记录一致）⇒ 满足「L2 pass 必须由同一 (platform, driver) 的 L1 pass 支撑」 |
| yiyan 不记 pass 的两条理由 | ✅ ① 扩展在 `chat.baidu.com` 上整条链路不工作（`N282` P0）；② 无同源 L1 `pass`（探针 `detect_failed`）⇒ 台账口径上也不能记 pass。**没有用 adapter 层闭环冒充扩展可用** |
| `unverified` 的归因都是实测 | ✅ kimi=站点额度浮层（截图可见）+ 消息计数恒 0；yuanbao=生产拦截检测命中登录容器 + 拦截截图；stepfun=导航到 `account.stepfun.com/login` + 298 帧未中断；yiyan=域名漂移 + 清单缺域名 |
| 发送动作 | ✅ 7 站生产 `clickSendCore` **全部**返回 `path=button` / `reason=button-clicked` / `clicked=true`（yuanbao 除外 —— 发送前即被拦下） |
| 登录态核查方式 | ✅ **只看页面渲染**（登录入口 / 弹窗 / 提示语 / 账号区文字），**未读 cookie、未读 localStorage、未读任何凭据值**（按 2026-12-28 用户指示） |
| 未代登录 | ✅ yuanbao 的微信扫码弹窗**未扫码、未点「上次登录」、未勾选协议**；stepfun 跳转后的登录页**未填任何字段**；千问本轮不登录 |
| 未点同意类按钮 | ✅ 浮层一律走生产三分类策略（`overlay-policy-shared.js`），只点 close 类；本轮 **7 站都没有点过任何浮层按钮**（登录墙属 login blocker，生产策略明令不自动操作） |
| 口径标注 | ✅ 证据 `sentBy="agent-proxy-in-browser"`；台账每条 L2 的 `reason`/`notes` 写明「Agent 代点」；**没有任何地方写成「真人」** |
| 证据可机检 | ✅ 每份 L2 证据新增**第一手事实字段**：`productionWait`（原始生产等待返回）、`productionReplyContent`（生产抽取正文，已脱敏）、`productionReplyContentLength`、`screenshots`（实际存在的路径）⇒ 判定可脱离 `verdict` 自证 |
| 证据 JSON 合法性 | ✅ 10 份 JSON 全部 `json.load` 通过 |
| 缺陷台账 | ✅ N282 / N283 / N284 / N285 四条已入 `known_gaps.json`（278 → **282** 条）；`tests/unit/test_declared_env_and_gaps.py` **11 passed**（含 `where` 引用指向真实文件、行号不越界、id 唯一） |
| 事实源同步 | ✅ §3 L2-b 行、L1 行、收口段、§7 新增「2026-12-28（第 2 轮）」行；`docs/REAL_MACHINE_REGRESSION.md` §6.2 缺口 #5 首列「尚未跑过任何一次」已订正、追加本轮更新且**未标关闭** |
| 未改产品代码 | ✅ `chrome-extension/src/**` 与 `chrome-extension/public/**` **零改动**；本轮唯一新增的脚本落 `chrome-extension/.runtime/`，已 gitignore（`git ls-files chrome-extension/.runtime/` 为空） |
| 交付包未动 | ✅ `collaboration/results/external-user/W-D2-delivery-*.zip` **全部未改**（12-26 包 SHA-256 `269f6c99…` / 195198 字节、12-22 包 `eba6f487…` / 195660 字节） |
| 未推送 / 未打 tag | ✅ 未执行任何 `git push`、未 `tag`、未改写历史；`git status -sb` 显示本地 `main` 领先远端，未推送 |
| 内存/磁盘一致性 | ✅ `scripts/sync_agent_memory.py --check` → `[OK] memory mirror in sync` |

### 风险

1. **「adapter 层跑通」最容易被读成「扩展可用」**：文心一言是最典型的反例 —— 生产等待 settled、正文 19 字准确取回，**看起来完美**，但扩展在 `chat.baidu.com` 上**内容脚本不注入、后台认不出平台**，用户在扩展里什么都不会发生。本轮把它记 `unverified` 而不是 `pass`，就是为了不让这层假账进台账。⇒ 后续任何人看到 yiyan 的 `productionWait.settled=true`，都**必须**同时看 `finalUrl` 与 `N282`。
2. **10 站全跑过 ≠ 10 站可用**：本轮把「跑没跑」这层清空了，但 6 站仍 `unverified`，其中 **4 站卡在站点侧**（额度 / 登录 / 地区 / 域名迁移）、**2 站卡在产品侧**（文心一言域名清单 `N282` P0 —— 这是唯一一条**我们自己能修**的）。缺口 #5 因此**仍未关闭**。
3. **chatglm 的正文污染说明「正文非空」这个判据不够**：17 字里 8 字是状态行「思考结束」，答案本身在尾部。判定上仍算 pass（三件事成立），但**产物不可直接展示**。同类问题在 N14 已有先例 ⇒ 抽取层是共性缺口，不是单站点选择器写错。
4. **「游客态 vs 已登录 profile」两层从未对齐**：千问 / Gemini 是游客态，其余 6 站用既有 profile。longcat 特别有意思 —— 它在既有 profile 下 `looksLoggedIn=false`、只有「请先登录」提示语，**游客也能拿到完整回复**；而 kimi 在既有 profile 下**登录了却因额度打不出话**。⇒ 「哪个站能用」的结论**强绑定于 profile 与出口**，换环境结论可能变。
5. **kimi 的归因是「站点没回话」不是「扩展取不到」**：297 帧里生产消息列表**恒为 0**，若只看 `settled=true` + `error=Response timeout` 会误判成「扩展超时」，真相是站点额度耗尽根本没受理。⇒ 归因必须看**消息计数是否增长**（这与 N281 是同一类「两个口径给相反结论」的问题）。
6. **第 1 次的 stepfun 证据不成立，必须知道它为什么作废**：站点发送后导航 ⇒ `page.evaluate` 抛「Execution context was destroyed」⇒ 整站 0 帧、无 post 截图、判定不成。**引用 stepfun 结论时一律用 `.round2b.`**，`.round2.` 只作过程留痕。
7. **yuanbao 的拦截截图曾与证据字段脱节**：驱动在 `blocked-before-send` 分支把截图落成 `.blocked.png` 却没写进 `screenshots.blocker`（该字段曾为 `null`）。本轮已**事实补记**路径并加 `screenshotsNote`（不改任何结论字段）—— 但同类「记录缺失」在别处可能仍存在，读证据时**截图与 JSON 要交叉核对**。
8. **冻结令未解除**：本轮只跑主线脚本（`dom-contract-probe` 的 L1 预检 + 观测器口径的 L2-b），新发现的 4 条缺陷**只登记不修**（N282～N285 全部 `open`），未加任何新探针 / 新 gate。
9. **`N282` 是本轮唯一 P0，也是唯一「我方能独立修」的缺口**：文心一言域名清单补 5 处即可恢复可用；但按冻结令**本轮不开工**。⇒ 它同时是 §3「支持新建会话 8 站矩阵」里 yiyan 仍标 `supportsNewSession=true` 的矛盾点。

### 回滚

- 本轮是**一次本地提交**。撤销：`git reset --soft HEAD~1`（只撤提交，工作树内容保留）；要连工作树一起退：`git reset --hard HEAD~1`。
- **新增文件**直接删即可：`collaboration/results/real-machine-runs/RMR-2026-12-28-03.json`、`collaboration/results/real-machine-runs/evidence/L1-2026-12-28-round2*.json`、`L2-*-2026-12-28.round2{,b}.agent-proxy.json` / `.png`、`L2-agent-send-2026-12-28.round2{,b}.summary.json`、`collaboration/results/RESULT-L2B-AGENT-SEND-ROUND2-2026-12-28.md`；`known_gaps.json` 删掉 N282/N283/N284/N285 四条并把 `updated_at` 改回 `2026-12-28T07:45:00+08:00`；三处文档改动回退对应段落即可。
- **未触碰任何产品代码** ⇒ 无需回滚 `chrome-extension/src/`；**未推送、未打 tag、未改写历史** ⇒ 远端与历史保持原样；交付包、其它分支与 `.worktrees/` 下工作树**全程未动**。
- 本轮在 `rm-qianwen-l2-profile` 里**留下了真实会话痕迹**（deepseek / longcat / chatglm / yiyan 各多了一条已发出的提问与回复，yuanbao 停在登录弹窗，stepfun 停在登录页）—— 这是取证本身的产物，不是可回滚项；要清空由用户本人决定。
- ⚠️ `collaboration/results/real-machine-runs/evidence/token-watch-offline.jsonl` 的改动**不属于本轮**（token-watch 守护进程写入），**未纳入本轮任何提交**，回滚本轮提交不会动它。
