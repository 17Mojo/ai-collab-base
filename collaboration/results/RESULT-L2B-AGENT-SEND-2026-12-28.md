# RESULT-L2B-AGENT-SEND-2026-12-28

**状态**: completed
**任务**: L2-b 第 1 轮真机发送取证（千问 zh-CN + Gemini en-US）+ 补充轮（duck.ai 匿名）——Agent 用已存在的浏览器 profile 代点「发送」，观测器并行记录全过程
**执行**: MCode（AGENT_EXEC）　**复核**: CodeArts（AGENT_TEST）
**分支**: `main`（本地；**未推送**，基线 `main` @ `7668bf7`）
**日期**: 2026-12-28
**关联台账**: `collaboration/results/real-machine-runs/RMR-2026-12-28-01.json`（千问/Gemini：L1 `pass`、L2 `unverified`）、`RMR-2026-12-28-02.json`（duck：L1 `pass`、**L2 `pass`**，verify 结论 `passed`）
**关联缺口**: `docs/REAL_MACHINE_REGRESSION.md` §6.2 缺口 #5（**仍未关闭**）
**关联事实源**: `docs/SOURCE-OF-TRUTH.md` §3（L2-b 行）/ §7（2026-12-28 行）
**新增缺陷台账**: `known_gaps.json` N279 / N280 / N281（P1，open，**按冻结令只记不修**）

---

## 一、这次做了什么

**背景**：L2-b（真人发送 + 观测器并行记录）此前**从未跑过任何一次** —— `RMR-2026-12-05-01` 里 10 个平台全记 `L2 not-run`，这是诚实的登记。本轮跑**第 1 轮**（千问 zh-CN + Gemini en-US），并在两站都因环境原因拿不到回复正文后，补跑了**一个匿名可用站**（duck.ai）以验证「回复等待链路」本身是否通。

**结论先行**：
- ✅ **duck.ai 拿到了完整闭环** —— 发送 → 计数增长 → 生成中 → 内容稳定 → **生产 `waitForResponse` settled=true（123.0 秒）**，经生产抽取路径取回正文 **9 字「1+1 等于 2。」**，模型 GPT-6 Luna。这是本仓**第一次**拿到真实的 AI 回复正文，L2 台账 verify 结论 `passed`（browser-extension 通道首次出现 L2 pass）。
- ⚠️ **千问 zh-CN / Gemini en-US 两站发送动作都做成了，但都没拿到回复正文** —— 千问游客态发送后弹**登录墙**；Gemini 站点按**地区拒答**（1060）。两站 L2 记 `unverified`（**不是 pass**）。
- 📌 **口径**：L2-b 原定义是「**真人**在**已登录** profile 里亲手点发送」。本轮三层偏差逐条写进证据与台账：千问/Gemini 是「Agent 代点 + 游客态」两层偏差；duck 因匿名即常态，**只有「Agent 代点」一层偏差**。

**口径声明（读结论前必须先读这一段）**：

| 维度 | L2-b 原定义 | 本轮实际（千问 / Gemini） | 本轮实际（duck） |
|---|---|---|---|
| 谁点发送 | 真人 | **Agent 代点**（生产 `send-control.js#clickSendCore`） | **Agent 代点**（同一实现） |
| profile 状态 | 已登录 | **游客态**（无千问/Google 登录凭据） | **匿名即常态**（duck 无普通账号登录入口；用户 2026-12-17 已裁定「duck.ai 匿名可用即可」） |

⇒ 证据里的 `sentBy` 字段一律写 `agent-proxy-in-browser`，**不是 `human-in-browser`**；`l2bDefinition.deviations` 数组逐条列出偏差（duck 只有 1 条、千问/Gemini 有 2 条）。

**产出六件**（改动只落在证据、记录与文档，**未改任何产品代码** ⇒ 按事项约定直接在主目录提交，不另开工作树）：

1. **真机发送证据**（新增）`collaboration/results/real-machine-runs/evidence/L2-{qianwen,gemini}-2026-12-28.r2.agent-proxy.json` + 同名 `.pre.png` / `.post.png` / `.blocker.png`（第 2 轮为准），以及第 1 轮的 `L2-{qianwen,gemini}-2026-12-28.agent-proxy.*`（第 1 轮采样器有缺陷，见「风险」第 1 条，**保留不删**作为过程留痕）；**补充轮** `L2-duck-2026-12-28.duck.agent-proxy.json` + `.pre/.post.png`。
2. **当日 L1 只读证据**（新增）`L1-2026-12-28-{qianwen-zh-CN,gemini-en-US,duck-en-US}.json`（仓库自带 `dom-contract-probe`，冻结令允许的主线脚本；三站均 `pass`）。
3. **台账登记**（新增）`RMR-2026-12-28-01.json`（千问/Gemini：L1 `pass`、L2 `unverified`）与 `RMR-2026-12-28-02.json`（duck：L1 `pass`、**L2 `pass`**）。
4. **缺陷台账**（改）`known_gaps.json`：新增 **N279 / N280 / N281** 三条 P1。
5. **事实源与缺口台账**（改）`docs/SOURCE-OF-TRUTH.md` §3（L2-b 行由「从未跑过」改为「第 1 轮已跑」+ 口径差别 + 当日 L1 证据 + 收口表述）、§7（新增 2026-12-28 行）；`docs/REAL_MACHINE_REGRESSION.md` §6.2 缺口 #5（追加 2026-12-28 更新，**仍未关闭**）。`README.md` 未改 —— 它的状态字段本就引用事实源，不另写一份数字。
6. **一次性驱动**（新增，**不入库**）`chrome-extension/.runtime/l2b-agent-send-2026-12-28.mjs` + `l2b-bundle-entry.mjs` + `l2b-smoke-2026-12-28.mjs`：把**生产** adapter / 发送路径 / 浮层策略 / 拦截检测打进页面，由 Agent 代替真人点击发送；判定口径与证据格式沿用 `l2-model.mjs`。落 `.runtime/`（已 gitignore），**产品代码零改动**。

### 三站结果（逐项均为实测，证据可机检）

**duck.ai en-US（补充轮）—— ✅ 完整闭环，本仓首次拿到 AI 回复正文**

| 环节 | 实测结果 |
|---|---|
| 页面 | `composer` 可见（`textarea[name="user-prompt"]` 等 3 条命中）；发送键 `button[type="submit"][aria-label="Ask"]`，注入前 `disabled=true`（空输入框正常态）；`observed.documentLang=en-US`、`sendButtonAria=Send` ⇒ 英文界面，`localeMismatch=false` |
| 登录态 | **页面渲染判定 `looksLoggedIn=true`**（无登录入口/弹窗/提示语）⇒ 匿名即常态，与「duck.ai 匿名可用」的口径一致；**未读 cookie、未读 localStorage、未读任何凭据值** |
| 浮层 | `overlayHandling.dismissed=false` —— **没有点过任何浮层按钮** |
| 注入 | 生产 `injectTextSmart` 成功，16 字符 |
| **发送** | 生产 `clickSendCore` 返回 `path=button` / `reason=button-clicked` / `clicked=true` |
| 等待 | 245 帧采样：第 109 帧 `messageCount=1`、`isTyping=true`、正文「Duck.ai said Generating response」→ 末帧 `isTyping=false`、正文「Duck.ai said GPT-6 Luna / 1+1 等于 2。」（34 字） |
| **生产判定** | `productionWaitSettled=**true**`、`productionWaitDurationMs=123001`、`productionWaitMessageCount=1`、`productionContentNonEmpty=**true**`、`countGrew=true`、`wouldResolve=true`（第 244 帧）、`consistent=**true**` ⇒ **生产等待链路与时间线重放一致** |
| **取回正文** | 经生产抽取路径取回 **9 字：「1+1 等于 2。」**（截图同页可见同一张回复卡） |
| 结论 | **L2-b 完整闭环成立**（发送→等回复→拿到正文），L2 记 `pass`；仅「Agent 代点」这一层口径偏差 |

**千问 zh-CN —— 发送动作做成，回复闭环未达成（登录墙）**

| 环节 | 实测结果 |
|---|---|
| 页面 | `composer` 可见（`div[data-slate-editor="true"]`）；发送键**注入前** `disabled=true`（空输入框的正常态）；`observed.documentLang=zh-CN`、`sendButtonAria=发送任务` ⇒ 确为中文界面，`localeMismatch=false` |
| 注入 | 生产 `injectTextSmart` 走 Slate 模型感知路径，成功，16 字符 |
| **发送** | **生产 `clickSendCore` 返回 `path=button` / `reason=button-clicked` / `clicked=true`** ⇒ 点击已派发（`el.click()` 不走坐标命中测试，站点是否受理无法据此断言） |
| 等待 | 298 帧全采样：AI 答案卡**恒 0 张**（`messageCount=0`）、`isTyping=false`、正文长度恒 0；生产 `waitForResponse(150000)` **未 settle** |
| 拦截 | 每约 2 秒检出 `kind=login`，理由写的是「URL 仍在认证路径」，**实际命中的是查询参数** `?chatLoginReplay=pending` 里的 "Login"（`authPathMatch="Login"`，`pathname` 仍是 `/chat/workbench`，页面根本没跳转） |
| 页面真相 | 站点弹出**登录墙**模态框「登录解锁完整功能」（手机号+验证码 / 千问 APP 扫码）⇒ **游客态不能对话** |
| 结论 | **无法确认提示词是否被站点受理**，回复等待链路未获验证 ⇒ L2 记 `unverified` |

**Gemini en-US —— 发送动作做成且提示词被受理，回复闭环未达成（站点按地区拒答）**

| 环节 | 实测结果 |
|---|---|
| 页面 | `composer` 可见（`div[contenteditable="true"][aria-label*=prompt]` 等 4 条命中）；发送键在**注入前不存在**（Gemini 空态不渲染发送键，注入后出现）⇒ 此前「找不到发送按钮」是**空输入框造成的测量假象**，不是站点形状问题；`observed.documentLang=en-US`、`sendButtonAria=Send message` ⇒ 确为英文界面，`localeMismatch=false` |
| 注入 | 生产 `injectTextSmart` 成功，16 字符 |
| **发送** | **生产 `clickSendCore` 返回 `path=button` / `clicked=true`**；截图里**用户气泡「请用一句话回答：1+1 等于几？」确实出现在页面上** ⇒ 提示词**被站点受理** |
| 站点回话 | 站点回的是**错误卡**：`Gemini isn't available in your region yet. (1060)` + Retry ⇒ **地区限制**，不是登录墙、不是人机验证、不是 AI 回复 |
| 正文抽取 | 生产 `extractMessage` 取不到这张卡（`messageContent` 选择器 `.model-response-text` / `message-content` / `.markdown` 都不命中）⇒ `content` 为空 ⇒ 生产 `waitForResponse(150000)` **未 settle**（实测） |
| 时间线重放 | 按生产判据重放，`wouldResolve=true`（第 19 帧即满足完成条件）、`productionContentNonEmpty=false` ⇒ `consistent=false` ⇒ **观测器口径能取到、生产等待口径取不到**，同一次真机给出两个相反结论 |
| 结论 | **没有任何 AI 回复正文** ⇒ 回复等待链路未获验证 ⇒ L2 记 `unverified` |

---

### 执行命令

```bash
# ── 一次性驱动（落 chrome-extension/.runtime/，已 gitignore，不入库）──
#   作用：把生产 adapter + 生产发送路径 + 生产浮层策略 + 生产拦截检测打进页面，
#         由 Agent 代替真人点击「发送」；判定口径与证据格式沿用 l2-model.mjs。
cd /Users/raymondna/Documents/AI-collab/ai-collab-base/chrome-extension

# 冒烟：只验证「生产模块能打进普通页面、API 齐全」，不碰目标站、不发消息
node .runtime/l2b-smoke-2026-12-28.mjs

# 第 1 轮真机发送（ALLOW_FROZEN=1 逐站放行；I_WILL_SEND=1 是硬闸门，对齐观测器的 --i-will-send）
ALLOW_FROZEN=1 I_WILL_SEND=1 node .runtime/l2b-agent-send-2026-12-28.mjs

# 第 2 轮（修掉第 1 轮暴露的采样器缺陷后重跑，产物独立命名、不覆盖第 1 轮）
ALLOW_FROZEN=1 I_WILL_SEND=1 STAMP=2026-12-28.r2 node .runtime/l2b-agent-send-2026-12-28.mjs

# 补充轮：duck.ai 匿名站（JOBS 覆盖站点清单）
ALLOW_FROZEN=1 I_WILL_SEND=1 STAMP=2026-12-28.duck JOBS="duck:en-US:https://duck.ai/" \
  node .runtime/l2b-agent-send-2026-12-28.mjs

# ── 当日 L1 只读证据（仓库自带脚本，冻结令允许的主线脚本；只敲一个字母后清空，不点发送）──
ALLOW_FROZEN=1 node tests/real-machine/dom-contract-probe.mjs --platform=qianwen --locale=zh-CN --probe-send-button \
  --out=../collaboration/results/real-machine-runs/evidence/L1-2026-12-28-qianwen-zh-CN.json
ALLOW_FROZEN=1 node tests/real-machine/dom-contract-probe.mjs --platform=gemini --locale=en-US --probe-send-button \
  --out=../collaboration/results/real-machine-runs/evidence/L1-2026-12-28-gemini-en-US.json
ALLOW_FROZEN=1 node tests/real-machine/dom-contract-probe.mjs --platform=duck --locale=en-US --probe-send-button \
  --out=../collaboration/results/real-machine-runs/evidence/L1-2026-12-28-duck-en-US.json

# ── 台账登记与对账 ──
python3 scripts/real_machine_regression.py init --run-id RMR-2026-12-28-01 \
  --platforms qianwen,gemini --locales zh-CN,en-US --operator "MCode(AGENT_EXEC)" \
  --purpose "L2-b 第 1 轮：Agent 代点真实发送（千问 zh-CN + Gemini en-US）；发送由 Agent 走生产 clickSendCore 代点，非真人"
python3 scripts/real_machine_regression.py record --run-id RMR-2026-12-28-01 --layer L1 --platform qianwen --status pass --locale zh-CN \
  --evidence "生产 adapter 在真机 DOM 上找到输入框（div[data-slate-editor=\"true\"]）；发送键 button[data-session-switch-target=\"send-query\"] aria=发送消息" \
  --evidence-file collaboration/results/real-machine-runs/evidence/L1-2026-12-28-qianwen-zh-CN.json
python3 scripts/real_machine_regression.py record --run-id RMR-2026-12-28-01 --layer L1 --platform gemini --status pass --locale en-US \
  --evidence "生产 adapter 在真机 DOM 上找到输入框（4 条命中）；发送键 gem-icon-button.send-button button aria=Send message" \
  --evidence-file collaboration/results/real-machine-runs/evidence/L1-2026-12-28-gemini-en-US.json
python3 scripts/real_machine_regression.py record --run-id RMR-2026-12-28-01 --layer L2 --platform qianwen --status unverified --locale zh-CN \
  --reason "Agent 代点发送已执行（path=button、clicked=true），但 profile 为游客态：发送后站点弹登录墙（?chatLoginReplay=pending），AI 答案卡 0 张、waitForResponse 150s 未 settle ⇒ 提示词是否被受理无法确认、回复等待链路未获验证" \
  --evidence-file collaboration/results/real-machine-runs/evidence/L2-qianwen-2026-12-28.r2.agent-proxy.json
python3 scripts/real_machine_regression.py record --run-id RMR-2026-12-28-01 --layer L2 --platform gemini --status unverified --locale en-US \
  --reason "Agent 代点发送已执行且提示词被站点受理（页面出现用户气泡），但站点按地区拒答（Gemini isn't available in your region yet. (1060)），非 AI 回复；生产正文抽取取不到该卡 ⇒ waitForResponse 150s 未 settle ⇒ 回复等待链路未获验证" \
  --evidence-file collaboration/results/real-machine-runs/evidence/L2-gemini-2026-12-28.r2.agent-proxy.json
python3 scripts/real_machine_regression.py verify --run-id RMR-2026-12-28-01

python3 scripts/real_machine_regression.py init --run-id RMR-2026-12-28-02 --platforms duck --locales en-US \
  --operator "MCode(AGENT_EXEC)" --purpose "L2-b 补充轮：duck.ai 匿名站（replyPathVerified=true、匿名可用），Agent 代点发送 —— 争取完整回复闭环"
python3 scripts/real_machine_regression.py record --run-id RMR-2026-12-28-02 --layer L1 --platform duck --status pass --locale en-US \
  --evidence "生产 adapter 在真机 DOM 上找到输入框（textarea[name=\"user-prompt\"] 等 3 条命中）；发送键 button[type=\"submit\"][aria-label=\"Ask\"]" \
  --evidence-file collaboration/results/real-machine-runs/evidence/L1-2026-12-28-duck-en-US.json
python3 scripts/real_machine_regression.py record --run-id RMR-2026-12-28-02 --layer L2 --platform duck --status pass --locale en-US \
  --evidence "生产 clickSendCore 返回 path=button/clicked=true；生产 waitForResponse settled=true（123001ms）、取回正文 9 字「1+1 等于 2。」；时间线重放 wouldResolve=true（第 244 帧）、consistent=true" \
  --evidence-file collaboration/results/real-machine-runs/evidence/L2-duck-2026-12-28.duck.agent-proxy.json
python3 scripts/real_machine_regression.py verify --run-id RMR-2026-12-28-02

# ── 门禁与契约 ──
python3 -m pytest tests/unit/test_declared_env_and_gaps.py -q --basetemp=/tmp/pytest-gaps-1228   # 台账格式与引用
python3 -m ai_collab.cli tasks check-result --file collaboration/results/RESULT-L2B-AGENT-SEND-2026-12-28.md
python3 -m ai_collab.result_gate --staged --quiet
python3 scripts/sync_agent_memory.py --check
```

### 验证结果

| 检查 | 结果 |
|---|---|
| **完整闭环（duck）** | ✅ 发送（`path=button`/`clicked=true`）→ 计数 0→1 → 生成中（`isTyping=true`）→ 内容稳定 → **生产 `waitForResponse` settled=true（123001ms）** → **取回正文 9 字「1+1 等于 2。」**；`consistent=true`；截图同页可见同一张回复卡（GPT-6 Luna） |
| 台账对账（duck） | ✅ `verify` 结论 **`passed`**、退出码 **0**、一致性无问题；**browser-extension 通道首次出现 L2 pass**（分通道计数 `{'browser-extension': 1, 'app': 0}`） |
| 发送动作（千问 / Gemini） | ✅ 两站生产 `clickSendCore` 均返回 `path=button` / `clicked=true`；`sendAction` 落在证据 JSON 顶层，可机检；Gemini 另有截图佐证提示词**被站点受理**（用户气泡可见） |
| 登录态核查方式 | ✅ **只看页面渲染**（登录入口 / 登录弹窗 / 登录提示语 / 账号区文字），**未读 cookie、未读 localStorage、未读任何凭据值**（按 2026-12-28 用户指示） |
| 未代登录 | ✅ 千问登录墙弹出后**未填手机号、未填验证码、未扫码、未点「登录」、未勾选「我已阅读并同意 用户协议、隐私政策」** |
| 未点同意类按钮 | ✅ 浮层一律走生产三分类策略（`overlay-policy-shared.js`），只点 close 类；本轮**三站都没有点过任何浮层按钮**（`overlayHandling.dismissed=false`；登录墙属 login blocker，生产策略明令不自动操作） |
| 口径标注 | ✅ 证据 `sentBy="agent-proxy-in-browser"`、`sendsMessages=true`、`promptSentByAgent=true`；`l2bDefinition.deviations` 逐条写出（duck 1 条、千问/Gemini 2 条）；台账 L2 记录的 reason/notes 里同样写明「Agent 代点（+ 游客态）」，**没有任何地方写成「真人」** |
| 台账对账（千问/Gemini） | ✅ `verify` 一致性无问题；结论 `l1-only`、退出码 2（= 记录一致但 L2 未达 pass），**符合实情**，没有把 `unverified` 粉饰成 `pass` |
| 当日 L1 | ✅ 三站 `pass`（生产 adapter 在真机 DOM 找到输入框；发送键 DOM 形状也取到：千问 `button[data-session-switch-target="send-query"]` aria=发送消息 / Gemini `gem-icon-button.send-button button` aria=Send message / duck `button[type="submit"][aria-label="Ask"]`） |
| 界面语言口径 | ✅ 三站 `localeMismatch=false`（千问 `zh-CN` / aria=「发送任务」；Gemini `en-US` / aria=「Send message」；duck `en-US` / aria=「Send」）⇒ 「×2 语言」不是同一 DOM 跑两遍 |
| 缺陷台账 | ✅ N279 / N280 / N281 三条已入 `known_gaps.json`；`tests/unit/test_declared_env_and_gaps.py` **11 passed**（含 `where` 引用指向真实文件、行号不越界、id 唯一） |
| 事实源同步 | ✅ §3 L2-b 行、L1 行、收口表述、§7 新增 2026-12-28 行；`docs/REAL_MACHINE_REGRESSION.md` §6.2 缺口 #5 追加本轮更新且**未标关闭** |
| 未改产品代码 | ✅ `chrome-extension/src/**` 与 `chrome-extension/public/**` **零改动**（`git diff --name-only HEAD~1 HEAD -- chrome-extension/src chrome-extension/public` 为空）；本轮唯一新增的脚本落 `chrome-extension/.runtime/`，已 gitignore（`git ls-files chrome-extension/.runtime/` 为空） |
| 交付包未动 | ✅ `collaboration/results/external-user/W-D2-delivery-*.zip` **全部未改**（12-26 包 SHA-256 `269f6c99…` / 195198 字节、12-22 包 `eba6f487…` / 195660 字节，与事实源记录一致） |
| 未推送 / 未打 tag | ✅ 未执行任何 `git push`、未 `tag`、未改写历史；`git status -sb` 显示本地 `main` 领先远端，未推送 |
| 内存/磁盘一致性 | ✅ `scripts/sync_agent_memory.py --check` → `[OK] memory mirror in sync (53 file(s))` |

### 风险

1. **第 1 轮证据不可用，第 2 轮才是准的**：第 1 轮采样器把 Node 侧常量 `MAX_CONTENT_CHARS` 用在了页面上下文里（照抄观测器现成写法），消息一出现每帧就抛 `ReferenceError` ⇒ `messageCount` 恒 null、verdict 全是假值。已定位为**既有观测器自身的缺陷**（N279），第 2 轮改为传参后 297/298 帧全部正常。⇒ 第 1 轮文件**保留不删**（过程留痕），引用时一律以 `.r2.` / `.duck.` 为准。
2. **一个站的闭环不等于十个站的闭环**：duck.ai 的完整闭环只证明「**发送→等回复→取正文**这条链路在一个站上通」，**不覆盖**千问/Gemini 的登录墙与地区限制，也不覆盖浮层/同意类等非顺畅路径（duck 这条路径是**匿名无浮层的顺畅路径**）。缺口 #5 因此**仍未关闭**。
3. **「真人点发送」这一层始终没被验证**：本轮三站全部是 Agent 代点。只要没人亲手点，本仓就**永远拿不到「真人发送」口径**的证据。duck 的 L2 pass 同样带这层偏差（台账 notes 里写明了）。
4. **千问的登录墙判据归因是错的**（N280）：站点确实弹了登录墙（结论对），但生产判据的理由写的是「URL 仍在认证路径」——实际命中的是查询参数 `?chatLoginReplay=pending` 里的 "Login"，**pathname 根本没变**。若有人照这条理由去查重定向/路径，会被带偏。
5. **Gemini 的 1060 是地区限制，会随出口变化**：同一台机器换个出口可能就能跑通，本轮结论只对「当前网络出口」成立。
6. **冻结令未解除**：本轮只跑主线脚本（`dom-contract-probe` 的 L1 预检 + 观测器口径的 L2-b），新发现的三个缺陷**只登记不修**（N279/N280/N281 全部 `open`），未加任何新探针 / 新 gate。
7. **`known_gaps.json` 里 N279 是 N52 收口带出来的回归**：N52 把「魔法数字 2000」提为共享常量并「导出给采样方用」，但采样在浏览器上下文里 ⇒ eslint 的 `no-undef` 管不到（它在 Node 侧看得到 import）⇒ 静态检查也没拦住。这说明「抽常量」这类收口得同时确认**消费点在哪个执行上下文**。
8. **补充轮是一次范围外扩展**：第 1 轮指定的两站是千问 + Gemini；duck 是本轮为验证「回复等待链路本身通不通」而加的（匿名可用、不需用户动手、不改已定口径）。它**不替代**两站各自的结论，只补上链路本身的证据。

### 回滚

- 本轮是**两次本地提交**（第 1 次：证据+台账+文档+RESULT；第 2 次：duck 补充轮）。撤销：`git reset --soft HEAD~1`（只撤提交，工作树内容保留）；要连工作树一起退：`git reset --hard HEAD~1`。
- **新增文件**直接删即可：`collaboration/results/real-machine-runs/RMR-2026-12-28-0{1,2}.json`、`collaboration/results/real-machine-runs/evidence/L1-2026-12-28-*.json`、`L2-*-2026-12-28*.json` / `.png`、`collaboration/results/RESULT-L2B-AGENT-SEND-2026-12-28.md`；`known_gaps.json` 删掉 N279/N280/N281 三条并把 `updated_at` 改回 `2026-12-06T19:10:00+08:00`；两处文档改动回退对应段落即可。
- **未触碰任何产品代码** ⇒ 无需回滚 `chrome-extension/src/`；**未推送、未打 tag、未改写历史** ⇒ 远端与历史保持原样；交付包、其它分支与 `.worktrees/` 下工作树**全程未动**。
- 本轮在 `rm-qianwen-l2-profile` 里**留下了真实会话痕迹**（千问侧栏多了一条已发出的提问、Gemini 与 duck 侧各多了一条对话）—— 这是取证本身的产物，不是可回滚项；要清空由用户本人决定。
