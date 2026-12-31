# RESULT-N284-PROBE-PLATFORM-JUDGMENT-2026-12-31

**状态**: completed
**任务**: 解冻修 N284 —— L1 探针的「主机名是否被识别」改按**生产口径**判定（并补齐三处 `detect()` 缺口），改完跑一次 10 站 L1 对账
**执行**: MCode（AGENT_EXEC）　**复核**: CodeArts（AGENT_TEST）
**分支**: `fix/n284-probe-platform-judgment-20261231`（工作树 `/Users/raymondna/Documents/AI-collab/ai-collab-base/.worktrees/fix-n284-probe-platform-judgment-20261231`；**未推送、未打 tag、未改写历史**；**后续状态**：本轮提交已于 2026-12-31 经用户单独授权推送 origin/main）
**基线**: `main` @ `e4fb793`（含上一轮 N282 修复）
**日期**: 2026-12-31
**关联台账**: `collaboration/results/real-machine-runs/RMR-2026-12-31-05.json`（10 站 × L1/L2 共 20 条：L1 `pass` ×10 + L2 `not-run` ×10；`verify` 结论 `l1-only`、一致性 ✅、退出码 2）
**关联缺口**: `known_gaps.json` **N284 → `closed`**（`closed_at=2026-12-31`）；**N283 / N285 仍 `open`**（本轮按范围只记不修）
**关联事实源**: `docs/SOURCE-OF-TRUTH.md` §3（L1 行）/ §7（新增「2026-12-31（修 N284）」行）

---

## 一、这次做了什么

**背景**：N284 记的是「L1 探针用 `adapter.detect()` 判主机名漂移，而生产后台根本不调 `detect()`（它从标签页 URL 用 `host.includes` 认平台）⇒ 两套口径」。2026-12-28 修 N282 时它已经**实际发作过**：文心一言站点迁到 `chat.baidu.com` 后，探针报 `detect_failed`，而生产其实认得出 ⇒ 同一份证据里，L1 的结论与 L2 的结论指向两个不同根因。

**本轮范围**：按 N284 的 `fix` 字段**逐条**修（① 口径对齐 ② detect() 降级为辅助信号并单列生产判定 ③ 拆 `detect_failed` / `platform_unrecognized` 两种 outcome），**N283 / N285 继续只记不修**。

**结论先行**：

- ✅ **口径只有一份实现**：生产识别规则抽成唯一实现 `chrome-extension/src/background/adapter-resolution.js`，由 `service-worker.js` 的 `getAdapter()` 与真机 L1 探针**共用**。判定语义**一字未改**（仍是 `host.includes(key)` 逐个匹配、取第一个命中）——改的是「规则只有一份」，不是「规则是什么」。
- ✅ **两种 outcome 分开**：`platform_unrecognized`（**生产也认不出** ⇒ 真阻断，计 failed）与 `detect_failed`（生产认得出、页面侧 `detect()` 认不出 ⇒ 探针口径不一致，计 **unverified**、**不算失败**）；生产判定结果单列在新的 `platformRecognition` 字段里，另记 `finalUrl`（跳转后的最终 URL —— 生产判的正是它）。
- ✅ **顺带补齐三处 `detect()` 缺口**（2026-12-28 只记不修的那三个：`kimi.moonshot.cn` / `longcat.ai` / `qianwen.aliyun.com`）⇒ 例外表 `KNOWN_DETECT_GAPS` **清空**，判据升级为**无条件**。
- ✅ **10 站 L1 对账**：同 profile 那份 **10 站全 `pass`**（failed=0、unverified=0；yiyan 的 `productionKey=chat.baidu.com`）；新访客 context 那份 **9 `pass` + deepseek `login_wall`**（游客态弹登录墙，与第 2 轮同结果；该站 `productionRecognized=true` ⇒「站点被认出」与「撞登录墙」已彻底分列）。
- 📊 **L1 这一层从此与生产口径一致**：「探针报 `detect_failed`」不再是「站点不可用」的代名词。
- 🧯 **零回归**：全量扩展单测 **1860 条 / 1858 通过 / 1 失败 / 1 跳过**；那 1 条失败是**既有环境缺件**，在未含本轮改动的主仓上同样失败（基线 1858/1856/1/1）。

### 改了什么

| # | 位置 | 改法 | 为什么必须改 |
|---|---|---|---|
| 1 | **新** `chrome-extension/src/background/adapter-resolution.js` | 纯函数 `resolveAdapterHostKey(host, keys)` / `hostnameOf(url)` | 把生产规则抽成**唯一实现**——不是「加测试盯两处一致」（那仍是两份实现） |
| 2 | `src/background/service-worker.js` → `getAdapter()` | 改为调用 `resolveAdapterHostKey(host, Object.keys(adapters))` | 生产侧指向共享实现；判定语义不变 |
| 3 | `src/platforms/kimi-adapter.js` → `detect()` | 加 `kimi.moonshot.cn` | 登记表认它、`detect()` 认不出 ⇒ 两套口径（N284 实测缺口 1/3） |
| 4 | `src/platforms/longcat-adapter.js` → `detect()` | 加 `longcat.ai` | 同上（缺口 2/3） |
| 5 | `src/platforms/qianwen-adapter.js` → `detect()` | 加 `qianwen.aliyun.com` | 同上（缺口 3/3；注意 `"qianwen.aliyun.com"` **不含** `"qianwen.com"`，子串匹配救不了） |
| 6 | `tests/real-machine/dom-contract-probe.mjs` | ① import 共享实现；② 记 `finalUrl`；③ 记 `platformRecognition`；④ 改 outcome 判定与分桶 | N284 的 fix ①②③ |
| 7 | `tests/platform-registry.test.mjs` 第 7/8 节 | 拆掉 `KNOWN_DETECT_GAPS` 脚手架；新增 4 条守护 | 缺口补齐 ⇒ 判据可升级为无条件 |

**刻意没改的**：`PLATFORM_CONFIGS` / `SESSION_CAPABILITIES` / adapter 的 `platformId` 口径、任何**选择器**、发送与等待逻辑、本轮**未动任何 L2 发送链路**（L1 仍是严格只读：只敲一个字母后清空、不点发送、不消耗任何额度）。

### 探针判定逻辑（改后）

```
if (probe.error)                      → adapter_probe_error
else if (botCheck.hit)                → bot_check                    （环境限制）
else if (!productionRecognized)       → platform_unrecognized         （★ 真阻断：生产也认不出）
else if (!probe.detected)             → detect_failed                 （探针口径不一致，不是失败结论）
else if (probe.loginWall)             → login_wall                    （环境限制）
else if (probe.hasInput)              → pass
else                                  → no_composer
```

分桶：`detect_failed` 归 **unverified**（与登录墙/拦截同级），`platform_unrecognized` 落 **failed**（真阻断）。

### 新增的守护（4 条）

| 用例 | 守什么 |
|---|---|
| ★ 生产识别口径只有一份实现 | service-worker 与真机探针**都 import** `src/background/adapter-resolution.js`（不许再抄一份判定规则） |
| ★ `detect()` 必须接受该平台**全部**域名（**无条件**） | 例外表清空后的升级版判据：登记表承诺的域名，`detect()` 必须全部兑现 |
| ★ `detect()` 认出的平台必须与登记表归属一致 | 不许张冠李戴（否则探针会把一个站探成另一个站） |
| ★ 共享识别口径的判定语义 | 子串匹配（带 `www.` 也命中）、大小写不敏感、空值认不出、每个登记域名命中自己、`hostnameOf` 不剥 `www.` |

**反向验证（三次变异实测，确认判据能区分）**：

| 变异 | 实测 |
|---|---|
| 探针改成本地副本（不再共用共享模块） | ✅ **1 条红**（「只有一份实现」判红） |
| 回退 kimi 的 `detect()` 补齐 | ✅ **1 条红**（「detect() 接受全部域名」判红） |
| 共享口径把子串匹配改成全等 | ✅ **1 条红**（「判定语义」判红） |

### 10 站 L1 对账（逐站实测）

**同 profile（`rm-qianwen-l2-profile`，台账采用这份）—— 10 站全 `pass`**（failed=0、unverified=0）：

| 平台 | outcome | finalUrl（跳转后） | productionKey | detectMatched |
|---|---|---|---|---|
| gemini | `pass` | `https://gemini.google.com/app` | gemini.google.com | true |
| duck | `pass` | `https://duck.ai/` | duck.ai | true |
| deepseek | `pass` | `https://chat.deepseek.com/` | chat.deepseek.com | true |
| kimi | `pass` | `https://www.kimi.com/` | kimi.com | true |
| longcat | `pass` | `https://longcat.chat/` | longcat.chat | true |
| qianwen | `pass` | `https://www.qianwen.com/` | qianwen.com | true |
| **yiyan** | `pass` | **`https://chat.baidu.com/?enter_type=yiyan_site`** | **chat.baidu.com** | true |
| yuanbao | `pass` | `https://yuanbao.tencent.com/chat/…` | yuanbao.tencent.com | true |
| chatglm | `pass` | `https://chatglm.cn/` | chatglm.cn | true |
| stepfun | `pass` | `https://studio.stepfun.com/` | studio.stepfun.com | true |

**新访客 context（留档对照）—— 9 `pass` + deepseek `login_wall`**（游客态弹登录墙，与第 2 轮同结果；`productionRecognized=true` ⇒ 站点被正确认出，只是撞了登录墙）。

⇒ **对比第 2 轮**：同 profile 那份当时是「6 `pass` + yiyan `detect_failed`」，yiyan 现在是 `pass`，且证据里**逐站都有生产判定三列**。

### 执行命令

```bash
# ── 工作树（改产品代码 ⇒ 按事项约定在 .worktrees/ 下做）──────────────────
cd /Users/raymondna/Documents/AI-collab/ai-collab-base
git worktree add .worktrees/fix-n284-probe-platform-judgment-20261231 \
  -b fix/n284-probe-platform-judgment-20261231 main
cd .worktrees/fix-n284-probe-platform-judgment-20261231/chrome-extension
ln -s /Users/raymondna/Documents/AI-collab/ai-collab-base/chrome-extension/node_modules node_modules
node build.js                       # dist 必须重建（dist-freshness 守护会查）

# ── 离线门禁 + 反向验证 ────────────────────────────────────────────────
node --test tests/platform-registry.test.mjs          # 24 passed（本轮新增 4 条）
# 三次变异实测（每次改完立刻还原）：
#   探针改本地副本 ⇒ 1 条红；回退 kimi detect 补齐 ⇒ 1 条红；共享口径改全等 ⇒ 1 条红
node tests/run-tests.mjs             # 全量：1860 / 1858 pass / 1 fail(既有环境缺件) / 1 skipped

# ── 10 站 L1 对账（只读；ALLOW_FROZEN=1 逐站放行）────────────────────────
ALLOW_FROZEN=1 node tests/real-machine/dom-contract-probe.mjs \
  --platform=gemini,duck,deepseek,kimi,longcat,qianwen,yiyan,yuanbao,chatglm,stepfun \
  --locale=zh-CN --probe-send-button \
  --profile-dir="$HOME/Library/Application Support/rm-qianwen-l2-profile" \
  --out=../collaboration/results/real-machine-runs/evidence/L1-2026-12-31-n284-profile-zh-CN.json
ALLOW_FROZEN=1 node tests/real-machine/dom-contract-probe.mjs \
  --platform=gemini,duck,deepseek,kimi,longcat,qianwen,yiyan,yuanbao,chatglm,stepfun \
  --locale=zh-CN --probe-send-button \
  --out=../collaboration/results/real-machine-runs/evidence/L1-2026-12-31-n284-visitor-zh-CN.json

# ── 台账登记与对账 ──────────────────────────────────────────────────────
python3 scripts/real_machine_regression.py init --run-id RMR-2026-12-31-05 \
  --platforms gemini,duck,deepseek,kimi,longcat,qianwen,yiyan,yuanbao,chatglm,stepfun \
  --locales zh-CN --operator "MCode(AGENT_EXEC)" --driver browser-extension --purpose "N284 修复后 10 站 L1 对账"
python3 scripts/real_machine_regression.py record --run-id RMR-2026-12-31-05 --layer L1 --platform <p> \
  --status pass --locale zh-CN --reason "..." --evidence-file .../L1-2026-12-31-n284-profile-zh-CN.json
python3 scripts/real_machine_regression.py record --run-id RMR-2026-12-31-05 --layer L2 --platform <p> \
  --status not-run --locale zh-CN --reason "本轮只做 L1 判定口径对账，未重跑 L2；L2 证据见 RMR-2026-12-28-01/-02/-03 与 RMR-2026-12-31-04"
python3 scripts/real_machine_regression.py verify --run-id RMR-2026-12-31-05

# ── 仓库门禁 ────────────────────────────────────────────────────────────
python3 -m pytest tests/unit/test_declared_env_and_gaps.py -q --basetemp=/tmp/pytest-gaps-n284
python3 -m pytest tests/unit/test_real_machine_regression.py -q --basetemp=/tmp/pytest-rmr-n284
python3 -m ai_collab.cli tasks check-result --file collaboration/results/RESULT-N284-PROBE-PLATFORM-JUDGMENT-2026-12-31.md
python3 -m ai_collab.result_gate --staged --quiet
python3 scripts/sync_agent_memory.py --check
```

### 验证结果

| 检查 | 结果 |
|---|---|
| **口径唯一实现** | ✅ `src/background/adapter-resolution.js` 新建；`service-worker.js` 与 `dom-contract-probe.mjs` 都 import 它（守护测试逐字断言 import 语句） |
| **判定语义未变** | ✅ `getAdapter()` 仍是「`host.includes(key)` 逐个匹配、取第一个命中」；共享模块的语义由 4 条断言钉住（子串、大小写、空值、命中自己） |
| **三处 detect() 缺口补齐** | ✅ kimi / longcat / qianwen 三个 adapter 已加对应域名；`KNOWN_DETECT_GAPS` 例外表清空，判据升级为**无条件** |
| **两种 outcome 分开** | ✅ 新增 `platform_unrecognized`（failed 桶）；`detect_failed` 归 unverified 桶；探针文件头与控制台标签同步 |
| **生产判定单列一栏** | ✅ 证据里新增 `platformRecognition`（productionKey / productionPlatformId / productionRecognized / finalHostname / detectMatched / detectMismatch）+ `finalUrl` |
| **新增守护（4 条）** | ✅ `tests/platform-registry.test.mjs` **24 passed**（原 20 + 新 4；含 N282 那轮的 7 条） |
| **反向验证（3 次变异）** | ✅ 探针改本地副本 ⇒ **1 条红**；回退 kimi detect 补齐 ⇒ **1 条红**；共享口径改全等 ⇒ **1 条红** |
| **10 站 L1 对账（同 profile）** | ✅ **10 站全 `pass`**、failed=0、unverified=0、verdict=`pass`；逐站 `productionKey` 与 `detectMatched` 全部对上；yiyan 的 `productionKey=chat.baidu.com` |
| **10 站 L1 对账（新访客）** | ✅ 9 `pass` + deepseek `login_wall`、`productionRecognized=true`；verdict=`partially-unverified`（与第 2 轮同结果） |
| **台账对账** | ✅ `RMR-2026-12-31-05`（20 条）；`verify` 结论 **`l1-only`**、一致性 **无问题**、退出码 **2**（= 记录一致但本轮未重跑 L2） |
| **全量扩展单测** | ✅ **1860 条 / 1858 通过 / 1 失败 / 1 跳过**；**基线对照**：未含本轮改动的主仓同跑 **1858 / 1856 / 1 / 1** ⇒ 新增 4 条全过、**零回归** |
| **那 1 条失败归属** | ✅ `delivery-consistency.test.mjs`（交付包目录 `W-D2-delivery-2026-12-26-FOR-TESTER` 不在仓库里）—— **主仓基线同样失败、同因** ⇒ 既有环境缺件，**与本轮无关** |
| **只读纪律** | ✅ L1 探针**严格只读**：只敲一个字母后清空、不点发送、**未消耗任何站点额度**、未代登录、未点任何同意类按钮；`ALLOW_FROZEN=1` 逐站放行 |
| **缺陷台账** | ✅ `known_gaps.json` **N284 → `closed`**（`closed_at=2026-12-31` + `close_reason` + `appended_evidence` + `verification`）；**N283 / N285 仍 `open`**；条目数仍 **282**；`updated_at` → `2026-12-31T11:05:00+08:00` |
| **台账格式门禁** | ✅ `tests/unit/test_declared_env_and_gaps.py` **11 passed**（含 closed 必须有 `closed_at`） |
| **事实源同步** | ✅ §3 L1 行补记本次 10 站对账与口径变更；§7 新增「2026-12-31（修 N284）」行 |
| **缺口台账同步** | ✅ `docs/REAL_MACHINE_REGRESSION.md` §6.2 缺口 #5 追加 2026-12-31 补充段（**仍未关闭**） |
| **产品代码改动范围** | ✅ 只动「平台识别口径」相关位置：新建 1 个共享模块 + service-worker 的 `getAdapter()` + 3 个 adapter 的 `detect()` + 探针 + 守护测试；**未碰任何选择器、发送或等待逻辑** |
| **未推送 / 未打 tag / 未改写历史** | ✅ 未执行任何 `git push`、未 `tag`、未改写历史 |

### 风险

1. **`detect_failed` 现在是「防御性分支」**：三处缺口补齐 + 判据无条件化之后，生产认得出 ⇒ `detect()` 必然也认得出（注册表 key ⊆ 各 adapter 的域名片段）⇒ `detect_failed` 实际上打不出来。它的价值是**兜底**：万一有人改了某个 `detect()` 却没改登记表，测试会先红，探针也会在这一栏留痕。
2. **生产口径与探针口径仍靠「注册表 key 集合一致」连接**：探针用的是 `tests/platforms.mjs` 的 hostnames，生产用的是 `service-worker.js` 的 `adapters` 对象的键 —— 两者由第 7 节的**双向对账**测试守住（key 集合必须完全相同），判定规则本身才是真正共享的一份。⇒ 仍是「镜像 + 一致性测试」的组合，不是「只有一份事实源」的彻底合一（生产构建不能把 tests 目录打进 dist，这是仓库既有约束）。
3. **`platform_unrecognized` 这个 outcome 是新的**：任何按 outcome 字符串做判断的下游（台账脚本的证据交叉核对、复核方的人工读数）都需要知道它**归 failed**。本轮已把台账分桶与探针控制台标签同步，但**历史证据里的 `detect_failed` 仍是旧语义** —— 读旧证据时要看它当时对应的口径。
4. **10 站 L1 全 `pass` 不等于 10 站可用**：L1 只验「生产 adapter 在真机 DOM 上找到输入框」，**不验发送**。L2-b 那一层仍是 5 站 `pass` / 5 站 `unverified`，本轮**没有重跑 L2**（台账里记为 `not-run` + 指向既有 run 的证据）。
5. **游客态 vs 已登录 profile 两层仍未对齐**：新访客 context 里 deepseek 撞登录墙、同 profile 里它 `pass` ⇒ 「哪个站能用」的结论**强绑定于 profile 与出口**。本轮两份证据都留档了，正是为了别把两者混读。
6. **N283 / N285 仍是开放缺陷**，与本轮无关但会影响后续取证读数：ChatGLM 正文仍可能带状态行污染（判定仍算 pass、产物不可直接展示）；仓库自带观测器 `l2-send-observer.mjs` 的采样循环仍无导航容错。
7. **`finalUrl` 是新增字段**：旧 L1 证据里没有它 ⇒ 读旧证据时「站点实际落在哪个域名」只能从 `platformRecognition` 或正文里推断。本轮之后每份证据都有。
8. **本轮改产品代码 ⇒ 在工作树里做**：`.worktrees/fix-n284-probe-platform-judgment-20261231`（分支 `fix/n284-probe-platform-judgment-20261231`）。本地 main 领先远端 12 个提交，**推送须单独一轮**（对外动作不与本轮的风险告知混做）。

### 回滚

- 本轮是**两次本地提交**（分支 `fix/n284-probe-platform-judgment-20261231`）。撤销提交（保留工作树内容）：`git reset --soft HEAD~2`；连工作树一起退：`git reset --hard HEAD~2`。分支尚未合入 `main` 时 `main` 不受影响；合入后用 `git reset --hard e4fb793` 退回。
- **新增文件**直接删即可：`chrome-extension/src/background/adapter-resolution.js`、`collaboration/results/real-machine-runs/evidence/L1-2026-12-31-n284-{profile,visitor}-zh-CN.json`、`collaboration/results/real-machine-runs/RMR-2026-12-31-05.json`、本报告。
- **台账回滚**：`known_gaps.json` 把 N284 改回 `"status": "open"` 并删掉 `closed_at` / `close_reason` / `appended_evidence` / `verification`，`updated_at` 改回 `2026-12-31T06:30:00+08:00`。
- **文档回滚**：`docs/SOURCE-OF-TRUTH.md` 的 §3 L1 行与 §7 新增行、`docs/REAL_MACHINE_REGRESSION.md` §6.2 缺口 #5 的补充段，分别回退对应段落即可。
- **产品代码回滚**：`service-worker.js` 的 `getAdapter()` 改回原循环、3 个 adapter 的 `detect()` 删掉新增子句、探针改回原判定与分桶、守护测试恢复 `KNOWN_DETECT_GAPS` 脚手架；或在分支上 `git revert` 两次提交。
- **未推送、未打 tag、未改写历史** ⇒ 远端与历史保持原样；交付包、其它分支与 `.worktrees/` 下其余工作树**全程未动**。
- ⚠️ `collaboration/results/real-machine-runs/evidence/token-watch-offline.jsonl` 的改动**不属于本轮**（token-watch 守护进程写入），**未纳入本轮任何提交**，回滚本轮提交不会动它。
