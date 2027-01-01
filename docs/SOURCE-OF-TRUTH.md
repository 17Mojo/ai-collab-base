# 产品现状事实源（SOURCE OF TRUTH）

> **这份文件回答「项目现在到哪、还缺什么」。** 只有这 6 节是事实源。
> 其它文档（README / CLAUDE.md / runbook / 回执）里的**状态字段**一律引用本文件，
> 不许各写一份。发现不一致时：**以本文件为准**，改对方，并在 §7 留一行。
>
> **为什么需要它**：2026-12-10 考古发现文档漂移是系统性的——`README.md` 还写
> Chrome Extension「待开始」（早已实现）、`docs/FACTS.generated.md` 只是 git 状态快照
> 不是产品事实、登录辅助探针停在 `bdbf54a` 没跟上 UI 的 `4790753`。
> 根因是没有产品现状的单一事实源，靠人记忆对齐 ⇒ 必然漂移。
>
> **手工维护**，不是自动生成。改之前先读 §7 的变更记录。

**最后核对**: 2026-12-17（磁盘真值：HEAD 工作树，非 archive）

---

## 1. 产品是什么

**一个产品**：Chrome 扩展 **Prompt Pack** ——「把一段话存成按钮，点一下就发出去」，
并在 AI 网站上取回回复。当前只承诺**冒烟自检**级链路：一次跑通即成功。

**一套工厂**（不对外）：`ai_collab/` Python 编排 + CLI + 治理/门禁/证据链。
工厂是给产品服务的，**不是产品**。

| 资产 | 规模 | 可跑？ |
|---|---|---|
| `packs/examples/external-user-smoke.json` | 1 step / 1 prompt_template | ✅ |
| `packs/examples/xiaohongshu_knowledge_creator.json` | 8 steps / 7 prompt_template | ✅ |
| `packs/templates/*.json`（15 个） | `prompt_template=0` | ❌ **有意的结构参考语料**，不是缺陷（`packs/templates/README.md` + `test_templates_has_structural_corpus` 守着） |

**非产品**：`chrome-extension/` 里的 125 个真机脚本、`tests/` 的 3560 个用例、
`ai_collab/` 的治理层 —— 都是验证与治理基建。规模 190k 行 vs 产品 Pack 资产 1.1k 行。

---

## 2. 路线状态

| 路线 | 内容 | 状态 |
|---|---|---|
| **A** | Prompt Pack 面向创作者 | **未拍板** |
| **B** | Agent 协作控制面产品化 | **未拍板** |

**决策门禁**（`memory/project_route_decision.md`）：缺「真机 3 平台回归」；**「第一个真人外部用户」已具备**（2 份真人外部走查记录，见 §3 L2-c；2026-12-26 起 W-D2-2 已关闭）。
**不得用工程健康度替代路线证据**（台账清零、gate 全绿都不是路线证据）。

---

## 3. 三层验证进度（⚠️ 三种「L2」口径必须分开）

历史回执里三个不同的东西都叫过「L2」，混用会误判「一直在退步」。本节固定口径：

| 口径 | 定义 | 现状 | 证据 |
|---|---|---|---|
| **L2-a 扩展自动化执行** | 扩展自己注入→发→取，8 步 `exec.success` | **5 站同日同构建 PASS** | `RMR-2026-11-11-03.json`（qianwen/yuanbao/chatglm/yiyan/kimi，8 步全 success） |
| **L2-b 真人发送 + 观测器** | 真人点发送，`l2-send-observer` 并行跑 `waitForResponse` | **第 1+2 轮已跑（2026-12-28）+ N282 修复后复测（2026-12-31）—— 10 站全部跑过：5 站 `pass`、5 站 `unverified`、0 站仍 `not-run`**：① **`pass` 5 站** —— **duck.ai en-US**（第 1 轮补充轮、匿名）：生产 `waitForResponse` settled=true（123.0s）、取回正文 9 字「1+1 等于 2。」（模型 GPT-6 Luna）；**deepseek zh-CN**（第 2 轮：settled=true / 8502ms / messageCount=1，正文 9 字「1+1 等于 2。」）；**longcat zh-CN**（settled=true / 10001ms，正文 9 字同上）；**chatglm zh-CN**（settled=true / 15501ms，正文 17 字「思考结束思考结束1+1 等于 2。」⚠️ **含站点状态行污染**，答案本身完整）；**文心一言 yiyan zh-CN**（2026-12-31 修复 `N282` 后复测，**扩展级**：加载 dist 真扩展、finalUrl=`https://chat.baidu.com/?enter_type=yiyan_site`、生产 `GET_PAGE_STATE` 回 `platformId="yiyan.baidu.com"`+`hasInput=true` ⇒ 内容脚本确已注入，生产 `SEND_TO_AI` ok=true / 10782ms / 正文 19 字「在常规十进制算术运算中，1+1等于2。」/ `timeoutSource=platform`）。② **`unverified` 5 站** —— **千问 zh-CN**（游客态发送后弹登录墙）、**Gemini en-US**（站点按地区拒答 1060）、**kimi zh-CN**（站点侧「免费额度已用完」，生产消息列表恒 0）、**yuanbao zh-CN**（发送前被生产拦截检测识别登录容器 `div.hyc-login__dialog--V2`，未发送）、**stepfun zh-CN**（发送做成后页面导航到 `account.stepfun.com/login`，站点要登录）。**文心一言 yiyan zh-CN 已于 2026-12-31 修复 `N282` 后由 `unverified` 转 `pass`**（第 2 轮记的是「仅 adapter 层闭环」：正文已取到，但扩展的 manifest 权限与平台识别清单全无 `chat.baidu.com` ⇒ 扩展在现役域名上整条链路不工作）。⚠️ **口径**：10 站发送全部由 **Agent 代点**（非真人），多用**既有 profile `rm-qianwen-l2-profile`**；「真人发送」这一层**至今无人验证** | 台账 `RMR-2026-12-28-01`（千问/Gemini：L1 `pass`、L2 `unverified` + 原因）、`-02`（duck：L1 `pass`、**L2 `pass`**，`verify` 结论 `passed`）、**`-03`（第 2 轮 7 站：L2 `pass` 3 站 + `unverified` 4 站，`verify` 结论 `partial`、一致性 ✅、退出码 2 = 记录一致但未全站 pass）**、**`RMR-2026-12-31-04`（N282 修复后复测 yiyan：L1 `pass` + L2 `pass`，`verify` 结论 `passed`、一致性 ✅、退出码 0）**；证据 `collaboration/results/real-machine-runs/evidence/L2-{qianwen,gemini}-2026-12-28.r2.agent-proxy.json`、`L2-duck-2026-12-28.duck.agent-proxy.json`、`L2-{deepseek,kimi,longcat,yiyan,yuanbao,chatglm}-2026-12-28.round2.agent-proxy.json`、**`L2-stepfun-2026-12-28.round2b.agent-proxy.json`**（均 `sentBy=agent-proxy-in-browser`）+ 同名 `.pre/.post/.blocker.png`；**N282 修复后复测证据 `collaboration/results/real-machine-runs/evidence/L2-yiyan-2026-12-31.n282-extension.json`（+ `.pre/.post.png`）与 `L1-2026-12-31-n282-profile-zh-CN.json`**；此前 `RMR-2026-12-05-01` 中 10 站全 `L2 not-run` 是当时的诚实登记（**这 10 站现已全部跑过**；10 站之外的 chatgpt / claude / dots 从未做过 L2-b，不在本口径分母内） |
| **L2-c 真人外部走查（W-D2）** | 非团队成员照说明书从头走 | **2 份记录**（同一外部试用者的两轮测试：2026-12-21 测 2026-12-20 版交付包、2026-12-25 测 2026-12-22 版交付包、README 五步一次成功；两轮完成判定均**成立**，按目录 README §2 口径均记「待核实的异常」——待核实的是**推广范围 / 覆盖面**，不是这次结果） | `collaboration/results/external-user/EXTERNAL-USER-2026-12-21.md`（入档 `0b8321c`、更正 `3c60114`）；`collaboration/results/external-user/EXTERNAL-USER-2026-12-25.md`（入档见 §7 2026-12-26 行）；覆盖边界：两轮都只走匿名 Duck.ai 无浮层顺畅路径（2026-12-25 轮补记：上一轮两条弹窗体验缺陷经试用者确认已修复）⇒ `docs/REAL_MACHINE_REGRESSION.md` §6.2 缺口 #5 **仍未关闭**；**2026-12-26 版交付包（F-1 浮层文案）尚无真人验证** |

**L1（只读 DOM 契约）**：`RMR-2026-12-05-01` = 10 站 `L1 pass`，`errors 0`；`RMR-2026-12-28-01` / `-02` 另取**当日**证据：qianwen zh-CN / gemini en-US / duck en-US 三站 `L1 pass`（`dom-contract-probe --probe-send-button`，只敲一个字母后清空、不点发送）。**`RMR-2026-12-28-03`（第 2 轮）取了两份 L1**：① **与 L2 同一 profile**（`rm-qianwen-l2-profile`）—— deepseek / kimi / longcat / yuanbao / chatglm / stepfun 六站 `L1 pass`，**yiyan `detect_failed`**（adapter 的 `detect()` 只认旧域名，而站点已迁 `chat.baidu.com`；⚠️ 生产后台**不调** `detect()`，故这是探针口径与生产口径不一致，见 `N284`，真阻断是域名清单缺失 `N282`）；② **新访客 context**（另一份证据，留档备查）—— deepseek `login_wall`（游客态弹登录墙）、yiyan `detect_failed`、其余 5 站 `pass`。⇒ 台账 `-03` 的 L1 记录**采用同 profile 那份**（与 L2 同源，才能支撑 L2 `pass`）。**2026-12-31 修复 `N282` 后重跑 yiyan 的 L1**（同 profile、只读）⇒ **yiyan 由 `detect_failed` 转为 `pass`**（生产 adapter 在真机 DOM 上找到输入框 `textarea.ci-textarea`、发送按钮 `#ci-submit-button-ai`）—— 证明 `N284` 在 yiyan 上的症状已随域名清单修复消失。**同日修复 `N284` 后跑了一次 10 站 L1 对账**（台账 `RMR-2026-12-31-05`）：探针主判定改为**生产口径**（与 service-worker 共用 `src/background/adapter-resolution.js` 的唯一实现），`detect()` 降级为辅助信号，新增 `platform_unrecognized`（生产也认不出 ⇒ 真阻断）与 `detect_failed`（探针口径不一致 ⇒ 归未验证、不算失败）两种 outcome，并补齐 kimi.moonshot.cn / longcat.ai / qianwen.aliyun.com 三处 `detect()` 缺口。⇒ **同 profile 那份 10 站全 `pass`**（failed=0、unverified=0；逐站都有 `productionKey` / `productionRecognized` / `detectMatched` 三列，yiyan 的 `productionKey=chat.baidu.com`）；**新访客 context 那份 9 `pass` + deepseek `login_wall`**（游客态弹登录墙，与第 2 轮同结果；该站 `productionRecognized=true` ⇒ 「站点被认出」与「撞登录墙」已彻底分列）。`N284` 至此 **closed**（`closed_at=2026-12-31`）。台账 `RMR-2026-12-31-04` / `RMR-2026-12-31-05`。
**历史 RMR**：`RMR-2026-10-26-01` 等含已冻结平台与 `L1 unverified`，**不作为本轮登记目标**。

**会话能力矩阵「支持新建会话」的 8 站标注（保守口径）**：deepseek / chatglm / kimi / longcat / qianwen / yiyan / yuanbao / stepfun 这 8 站在 `chrome-extension/src/platforms/session-capabilities.js` 里标 `supportsNewSession=true`，依据是**已入库的真机回执**（git 已跟踪 81 份 `sessionResets.available:true` 工件，日期 2026-11-11 ~ 2026-11-25，正好覆盖这 8 站；全仓口径 84 工件 / 81 时间戳，另 3 份是 duck.ai 的 2026-12-19 回填件、无 `generatedAt`，不属这 8 站）。读这批回执要带三条限定：① **机器判定**（脚本读页面状态判断成没成），**不等于人工验收**；② 全部**早于** 2026-11-29 的会话判据修订（`1623f4a` H-11/H-25），只说明「当时那版判据下测得通过」；③ **当前 HEAD 下这 8 站没有任何新的会话回执**，**不代表现状已验证**。矩阵里 evidence 文案的保守表述改动**已随 `92a9163` 合入 main**（分支 `fix/conservative-session-capability-20261222`，`git merge --no-ff` 合并提交 `01bd6cf`）；四个能力布尔本身未动。

⇒ **当前真正的缺口是 L2-b 的「覆盖面」**（我方真机发送链路）：2026-12-28 两轮 + 2026-12-31 的 `N282` 修复复测把**发送→等回复→取正文**这条链路在 **10 站全部跑过一遍**（第 1 轮 3 站 + 第 2 轮 7 站；**再无 L2 `not-run` 的站**）⇒ **5 站拿到过真实 AI 回复正文**（duck.ai / deepseek / longcat / chatglm / **yiyan**）且 L2 记 **`pass`**；其余 5 站记 `unverified`，各自原因都已定位到具体一点：千问=游客态弹登录墙、Gemini=站点按地区拒答（1060）、kimi=站点免费额度耗尽（生产消息列表恒 0）、yuanbao=发送前被生产拦截检测识别登录容器（未发送）、stepfun=发送做成后页面跳 `account.stepfun.com/login`。⚠️ **三层口径仍要分清**：① **「Agent 代点发送」**（非真人）——10 站全部如此，「真人发送」这一层**至今无人验证**；② **游客态 vs 既有 profile** —— 千问/Gemini 是游客态，deepseek/kimi/longcat/chatglm/yuanbao/stepfun/yiyan 用既有 profile `rm-qianwen-l2-profile` ⇒「游客能不能用」与「登录后能不能用」**没有对齐过**；③ **adapter 层闭环 ≠ 扩展可用** —— 文心一言曾是这一层的反例（adapter 跑通、扩展在现役域名上跑不通），2026-12-31 修复 `N282` 并做扩展级复测后已消除；**这条口径本身仍然有效**：第 2 轮那次的「闭环」是注入 adapter 源码跑的，**不是扩展可用**的证据，判 `unverified` 是对的。第二层缺口仍是**覆盖面**（浮层 / 登录墙 / 同意类等非顺畅路径至今无人验证；本轮撞到的登录墙是**站点要登录**，不是扩展自己的浮层拦截）。L2-c 侧的真人记录与结论**已具备**（2 份，见上表），但一次成功仍只记「待核实的异常」。L2-a 的 pass 是真的，别当没做过。

---

## 4. 平台白名单

**唯一事实源**：`chrome-extension/tests/real-machine/platform-freeze.mjs` 的 `ACTIVE_PLATFORM_IDS`。

```
活跃白名单 = [yuanbao, chatglm, yiyan, deepseek]
```

| 平台 | 状态 | 备注 |
|---|---|---|
| yuanbao / chatglm / yiyan / deepseek | **活跃** | 2026-11-22 用户裁定收窄至此 4 站 |
| **duck** | 🔓 一次性放行 | W-D2 本轮用；`RESULT-DUCK-UNFREEZE-WD2-2026-12-10.md`，逐命令 `ALLOW_FROZEN=1`，**不改常量** |
| qianwen | 冻结 | 2026-11-18 因反自动化换出；runbook 原写「优先千问」已作废 |
| stepfun / kimi / longcat | 冻结 | 2026-11-22 暂冻；解冻须逐站显式授权 |
| chatgpt / claude / gemini | 不在活跃清单 | gemini 曾占位，2026-11-28 由 duck 替换 |

---

## 5. 开放阻塞（只列真 open）

| 编号 | 内容 | 卡在哪 |
|---|---|---|
| **N271** | 存量 RMR 的 L1 证据链缺口（25 处不一致） | 用户裁定**保持 open**，不回填、不伪造 |

已关闭：**W-D2-1**（2026-12-17 用户裁定判定改为「**duck.ai 匿名可用即可**」：Free 档匿名即可对话，无需登录态；站点无普通账号登录入口，「设置与更多功能 → 升级 → 我有一个订阅」只对应 DuckDuckGo Pro 订阅）、**W-D2-2**（2026-12-26：外部试用者已指定，且试用结论已在 **2026-12-22 版交付包**上获真人推广核实——试用者 2026-12-25 回信确认在 Duck.ai 匿名按 README 五步一次成功、上一轮提的两条弹窗体验缺陷已修复 ⇒ **关闭**；剩余的「覆盖面」问题不再挂 W-D2-2，改记 §3 L2-c 覆盖边界与 `docs/REAL_MACHINE_REGRESSION.md` §6.2 缺口 #5）。

已就绪：**当前交付包 `W-D2-delivery-2026-12-26.zip`**（195198 字节，SHA-256 `269f6c99…2ca9b0`；此前 2026-12-08 / 2026-12-22 两版已被取代）、runbook、duck 解冻回执、新 profile 目录。**下一个待真人验证的包即本行这份 12-26 包**（含 F-1 浮层文案，目前只有我方实跑与单测这一层）。

---

## 6. 验证面冻结令（2026-12-10 起，主线走完即解除）

**主线只有一条**：L2-b + L2-c 取证 → 路线 A/B 裁定。冻结令服务于它。

1. **不加新探针、不加新 gate、不加新台账条目**（阻塞主线的除外）。
2. 发现的新问题一律进 backlog，**不开工**。
3. 已有 125 个真机脚本：只跑**服务主线**的（`dom-contract-probe` 的 L1 预检、`l2-send-observer`）。
   其余 gate 类脚本在主线走完前**不跑、不改**。
4. 过期探针（如 `login-assist-probe.mjs` 断言停在 2 站、UI 已改 9 源）**记 backlog，不在本轮修**。

### 收口 DoD（四条同时成立即停，之后只维护）

1. 本文件与全部文档**零漂移**（校验通过）
2. L2-c 有真人记录且结论够用（真跑通，或暴露可修的具体缺陷）
3. 路线 A/B 裁定落档
4. 台账只剩真 open（含 N271）

---

## 7. 变更记录

| 日期 | 改了什么 | 依据 |
|---|---|---|
| 2026-12-10 | 首建。同步修 `README.md` Phase 2-5 的 ⏳ 漂移（三样早已实现）；固定三种 L2 口径；下达验证面冻结令 | 考古：792 提交 74% 是 fix/docs/chore/test，190k 治理/验证 vs 1.1k 产品 Pack，外部用户 0 人 |
| 2026-12-17 | 用户裁定 **W-D2-1 判定改为「duck.ai 匿名可用即可」**并关闭；W-D2-2 去掉「有 duck.ai 账号」前置；runbook 去掉 duck 登录步骤与 `--wait-for-login`，onboarding 去掉「登录」 | 实测 duck.ai Free 档匿名可打开并有输入框（无普通账号登录入口；登录指向 DuckDuckGo Pro 订阅登录页），`duck-adapter.js` 也写明「无需登录」 |
| 2026-12-21 | 文档与 12-17 裁定完全对齐：onboarding、runbook 与 REAL_MACHINE_REGRESSION 的通用登录/账号前提改为「其它站点需要登录；本轮 Duck.ai Free 档匿名可用，不需要注册账号、也不需要登录」 | 2026-12-17 用户裁定（§5 W-D2-1 已关闭） |
| 2026-12-22 | §3 补记「8 站新建会话能力标注」的保守口径：机器判定 ≠ 人工验收；回执全部早于 2026-11-29 会话判据修订；当前 HEAD 下这 8 站无新回执，故不代表现状已验证（文案改动在未合并分支 `fix/conservative-session-capability-20261222`，main 未含） | 取证：git 视角全仓 `sessionResets.available:true` 回执 84 工件 / 81 时间戳，其中已跟踪的 81 份覆盖这 8 站、日期 2026-11-11 ~ 2026-11-25（与提交 `92a9163` 的取证口径一致）；判据修订提交 `1623f4a`；机器判定口径沿用 `docs/EXTERNAL_USER_ONBOARDING.md:173` |
| 2026-12-22 | §3「矩阵里 evidence 文案的保守表述改动」一句由「在未合并分支、main 尚未包含」改为**已合入 main**（保留提交号 `92a9163`，补记合并提交 `01bd6cf`）；同批把 lint 修复 `55b45ef`（合并提交 `fab88af`）也合入 main。两条都只在本地 main，**未推送远端、未打 tag、未重出也未改动交付包** | 依据：`git merge --no-ff` 实跑，两分支各相对合并前 main 1 ahead / 1 behind 且改动文件互不重叠（`session-capabilities.js` / `token-watch-offline.mjs`），零冲突；提交前门禁 `result_gate --staged` 与 `sync_agent_memory.py --check` 均通过；交付包 `W-D2-delivery-2026-12-22.zip` 保持 195660 字节 / SHA-256 `eba6f487…f2f64` 未变 |
| 2026-12-22 | §3 L2-c 一行由「**0 份记录**」改为「**1 份记录**」：登记 2026-12-21 外部试用者的试用记录——完成判定**成立且已核实**，但按 `external-user/README.md` §2 口径仍记「**待核实的异常**」（待核实的是**推广范围**，不是这次结果）；同格证据列补记覆盖边界（只测了 **12-20 包**、匿名 Duck.ai 无浮层顺畅路径）⇒ `docs/REAL_MACHINE_REGRESSION.md` §6.2 缺口 #5 维持 open 不动 | 取证：`collaboration/results/external-user/EXTERNAL-USER-2026-12-21.md` 已在 main 树内（blob `f9a0715`，由 `0b8321c` 入档、`3c60114` 更正导出 JSON 讹误，两提交均为 main 祖先）；判据原文见 §3 表 L2-c 行「非团队成员照说明书从头走」与 `collaboration/results/external-user/README.md` §1（外部用户＝「没用过这个产品的人」，记录不能由我们自己代写）、§2 判定口径、§3 归档三条；结论够不够用按 §2 口径记「待核实的异常」，故 §6 收口 DoD 与缺口 #5 均不改判 |
| 2026-12-22 | §5 **W-D2-2 维持 open**（不关闭），但该行内容由「外部试用者未指定 / 等用户给一个人」改述为「外部试用者已指定，试用结论待推广核实」并补记依据：试用者已指定、2026-12-21 已有 **1 份**外部试用记录，只测了 **12-20 包**、只走匿名 Duck.ai 顺畅路径，结论仍待用 **12-22 包**推广核实。同批同步 `README.md:249` 措辞：「缺的是第一个真人外部用户与真人发送取证」→「已有 1 份真人外部试用记录，缺的是推广验证与真人发送取证」（与 §3 L2-c 一行口径一致） | 依据：§3 L2-c 行已在上一提交 `3c95735` 订正为「1 份记录」；覆盖边界取 `collaboration/results/external-user/EXTERNAL-USER-2026-12-21.md` §7.2（跑的是 12-20 包、匿名 Duck.ai 顺畅路径、12-21/12-21b 未经真人验证）与 `docs/REAL_MACHINE_REGRESSION.md` §6.2 缺口 #5；按 `external-user/README.md` §2 口径 F 类仍记「待核实的异常」⇒ 推广未闭合前不得关闭 W-D2-2。12-22 包已交付试用者但**尚无回信记录**（全盘无 `EXTERNAL-USER-*2026-12-22*`），故推广核实未完成 |
| 2026-12-23 | 脱敏重写后的引用订正：§3 L2-c 行与 §7 两条记录里指向试用记录的**旧**提交哈希与旧 blob 哈希已因历史重写失效，本次统一改为重写后的新哈希（提交 `0b8321c`/`3c60114`/`3c95735`、blob `f9a0715`）；试用记录文件同时改名（原名含外部试用者代号，已清除，现为 `EXTERNAL-USER-2026-12-21.md`） | 历史重写：外部试用者的姓名与代号已从**全历史**（855 提交 / 31 引用）清除，只做内容替换与文件改名，提交数与双亲结构不变；12 个远端旧分支与 3 个 `archive/*` tag 哈希未变，唯一强推的是 `refs/heads/main`（`9162c8c` → `045014d`） |
| 2026-12-25 | **远端仓库重建**：旧库改名为 `ai-collab-base-old-20261225` 并转为私有（保留作保险，最终由用户本人删除），同名新公开库 `ai-collab-base` 以空库重建，推入 `main` + 12 个旧分支 + 3 个 `archive/*` tag，哈希与重建前逐条一致。同批补齐三件标准件：`LICENSE`（MIT）、`CONTRIBUTING.md`（按 base 现行结构与命令改写）、`openspec/specs/pack-market/spec.md`（反馈类型与评分取值域的存储层约束，代码早已在 `ai_collab/pack/market_store.py` 落地但规格未入库）。另记沿革：本仓库前身是 `ai-collab-system`，2026-05-11 拆仓，两个仓库零共有提交 | 依据：重建前完成只读留底与核查（80 个 PR 的正文/评论/评审全量导出、13 个引用逐条标识符与密钥扫描、链接断链检查、`push --dry-run` 演练）；旧库改名转私有与同名重建由 2026-12-25 用户裁定并授权执行 |
| 2026-12-26 | ① F-1（浮层只有看不懂的按钮时，回报补「需要人工处理」）合入**本地 main**（合并提交 `71c295f`，父提交 `0bdb32e` + `0465d72`），并据此出**当前交付包 `W-D2-delivery-2026-12-26.zip`**（195198 字节，SHA-256 `269f6c99bf8557ca6495788e3f7247443e9c86b599e9f0da29ed6cda172ca9b0`；34 个文件）；② 外部试用者 2026-12-25 回信**记入试用记录**（`collaboration/results/external-user/EXTERNAL-USER-2026-12-25.md`；正文依据为已核对过的回信正文要点，回信带的 6 个附件本轮**未入库、不解析、不引用**，是否入库留待用户裁定），缺口台账 `docs/REAL_MACHINE_REGRESSION.md` §6.2 缺口 #5 同步追加记录路径并**仍未关闭**；③ §5 **W-D2-2 由 open 改为已关闭**（依据：试用者已指定 + 试用结论已在 2026-12-22 版交付包上获真人推广核实——12-25 回信确认 Duck.ai 匿名按 README 五步一次成功、上一轮两条弹窗体验缺陷已修复），§5 的待核实包引用由「12-22 包」改为「12-26 包」（2026-12-26 版含 F-1 文案，**尚无真人验证**，登记为 §3 L2-c 覆盖边界）；④ §3 L2-c 由「1 份记录」改为「**2 份记录**」（两轮测试、两个包、两份文件，**不是同一份文件的更新**），§2 决策门禁与 §3 收口表述同步，`README.md` 的状态字段改为引用本文件 | 依据：合并与出包取证（`git merge --no-ff` 实跑 → 合并提交 `71c295f`；交付包 SHA-256 复核 `269f6c99…`、195198 字节、34 个文件、`FOR-TESTER/` 与 2026-12-22 版逐字节一致；提交前门禁 `result_gate --staged` 与 `sync_agent_memory.py --check` 均通过）；回信取证（只读复查产物 `RESULT-外部试用者回信查询-2026-12-26.md`：INBOX uid `1631234246`、2026-12-25 18:28:14，回复链与 2026-12-22 出包原信一致，该发件人 12-22 之后仅此一封）；记录与台账按 `external-user/README.md` §2 判定口径落笔（完成判定成立，仍记「待核实的异常」——待核实的是覆盖面），**仓库内不写试用者姓名 / 代号 / 邮箱**；本轮未推送、未打 tag、未改写历史，2026-12-26 与 2026-12-22 两个交付包哈希均未变 |
| 2026-12-28 | ① **L2-b 第 1 轮真机发送取证已落地**：指定两站（千问 zh-CN + Gemini en-US）Agent 用真实 Chrome 代点发送（生产 `clickSendCore`，两站均 `path=button`/`clicked=true`），**发送动作两站都做成了**，但**回复闭环都没拿到**——千问发送后弹**登录墙**（游客态不能对话，答案卡 0 张）、Gemini 站点按**地区拒答**（`Gemini isn't available in your region yet. (1060)`）⇒ 两站 L2 记 `unverified`（**不记 pass**），台账 `RMR-2026-12-28-01`；② **补充跑了一站匿名 duck.ai**（`replyPathVerified=true`、匿名即常态、不需用户动手）⇒ **完整闭环成立**：发送 → 计数 0→1 → 生成中 → 内容稳定 → **生产 `waitForResponse` settled=true（123.0 秒）、取回正文 9 字「1+1 等于 2。」**（模型 GPT-6 Luna）、`consistent=true` ⇒ **L2 `pass`** —— 这是**本仓第一次拿到真实 AI 回复正文**，也是 browser-extension 通道**首次**出现 L2 pass（台账 `RMR-2026-12-28-02`，`verify` 结论 `passed`、退出码 0）；③ §3 L2-b 行由「**从未跑过**」改为「**第 1 轮已跑：3 站、1 站闭环 2 站 unverified**」，并写明**口径偏差**：三站发送均由 **Agent 代点**（非真人），千问/Gemini 另有一层「游客态 vs 已登录 profile」（duck 匿名即常态，无此层）；④ §3 L1 行补记当日三站 `L1 pass` 证据；⑤ §3 收口表述由「10 个平台 L2 全 not-run」改为「**只有 1 站拿到过 AI 回复正文**，且带「Agent 代点」口径偏差，「真人发送」这一层至今无人验证」；⑥ 新缺陷台账 `known_gaps.json` 增 **N279/N280/N281** 三条（P1，全部 open，按冻结令**只记不修**）：观测器在页面上下文引用 Node 侧常量 `MAX_CONTENT_CHARS` ⇒ 消息一出现每帧 ReferenceError、证据 verdict 全假；`AUTH_PATH` 连查询串一起判 ⇒ 千问上把「弹登录墙」归因成「URL 仍在认证路径」（真命中的是查询参数 `?chatLoginReplay=pending` 里的 "Login"）；站点错误卡既不在正文抽取选择器内也不在拒答白名单内 ⇒ 站点拒答被记成 `Response timeout` | 依据：真机实跑（headed Chrome + 既有 profile `rm-qianwen-l2-profile`，三站均以 `ALLOW_FROZEN=1` 逐站放行，放行痕迹 `unfrozenBy=ALLOW_FROZEN=1` 落在证据 `freezeGate` 字段）；证据 `collaboration/results/real-machine-runs/evidence/L2-{qianwen,gemini}-2026-12-28.r2.agent-proxy.json`、`L2-duck-2026-12-28.duck.agent-proxy.json`（均 `sentBy=agent-proxy-in-browser`）与同名 `.pre/.post/.blocker.png`；当日 L1 `L1-2026-12-28-{qianwen-zh-CN,gemini-en-US,duck-en-US}.json`；台账 `verify` 两个 run 均一致性 ✅（`-01` 结论 `l1-only` 退出码 2 = 记录一致但 L2 未达 pass；`-02` 结论 `passed` 退出码 0）；台账格式校验 `tests/unit/test_declared_env_and_gaps.py` 11 passed。**本轮未代登录、未点任何同意类按钮、未改产品代码、未动交付包、未推送、未打 tag** |
| 2026-12-28（第 2 轮） | ① **L2-b 第 2 轮真机发送取证已落地**：第 1 轮记为 `not-run` 的 **7 站**（deepseek / kimi / longcat / yiyan / yuanbao / chatglm / stepfun）各跑一次 Agent 代点发送（游客/匿名态、既有 profile `rm-qianwen-l2-profile`、生产 `clickSendCore`；7 站的**发送动作全部做成**，`path=button`/`clicked=true`），**3 站拿到真实 AI 回复正文 ⇒ L2 `pass`**（deepseek：生产 `waitForResponse` settled=true / 8502ms / messageCount=1，正文 9 字「1+1 等于 2。」；longcat：settled=true / 10001ms，正文 9 字同上；chatglm：settled=true / 15501ms，正文 17 字「思考结束思考结束1+1 等于 2。」⚠️ **含站点状态行污染**，答案本身完整）；**4 站记 `unverified`**（kimi=站点侧免费额度耗尽、生产消息列表恒 0；yuanbao=发送前被生产拦截检测识别登录容器 `div.hyc-login__dialog--V2`、未发送；stepfun=发送做成后页面导航到 `account.stepfun.com/login`；文心一言=**仅 adapter 层闭环**（settled=true / 12002ms、正文 19 字「在常规十进制算术运算中，1+1等于2。」），但**站点已迁到 `chat.baidu.com`**、扩展 5 处平台清单全无该域名 ⇒ **扩展在该站实际不可用**，故不记 pass）；② 台账 `RMR-2026-12-28-03`（14 条记录，`verify` 结论 `partial`、一致性 ✅、退出码 2 = 记录一致但未全站 pass），L1 采用**与 L2 同 profile** 的那份（6 `pass` + yiyan `detect_failed`）以支撑 L2 `pass`，新访客 context 那份另留档（deepseek `login_wall`、yiyan `detect_failed`、其余 5 站 `pass`）；③ §3 L2-b 行更新为「**10 站全部跑过：4 站 pass、6 站 unverified、0 站仍 not-run**」，并写明三层口径（**Agent 代点**非真人 / 游客态 vs 既有 profile 未对齐 / **adapter 层闭环 ≠ 扩展可用**）；④ §3 L1 行补记第 2 轮两份 L1 证据；⑤ §3 收口段改写（缺口从「发送链路没跑通」转为「覆盖面 + 真人层」）；⑥ 新缺陷台账 `known_gaps.json` 增 **N282（P0，文心一言域名漂移）/ N283（P2，ChatGLM 正文污染）/ N284（P1，L1 探针 detect 口径与生产不一致）/ N285（P2，观测器采样循环无导航容错）**，全部 open，按冻结令**只记不修**；⑦ 缺口台账 `docs/REAL_MACHINE_REGRESSION.md` §6.2 缺口 #5 按结果更新、**仍未关闭** | 依据：真机实跑（headed Chrome + 既有 profile，逐站 `ALLOW_FROZEN=1` 放行，放行痕迹 `unfrozenBy` 落在证据 `freezeGate` 字段）；证据 `collaboration/results/real-machine-runs/evidence/L2-{deepseek,kimi,longcat,yiyan,yuanbao,chatglm}-2026-12-28.round2.agent-proxy.json` 与 `L2-stepfun-2026-12-28.round2b.agent-proxy.json`（stepfun 第 1 轮因站点发送后导航打断采样，容错后补跑；均 `sentBy=agent-proxy-in-browser`）+ 同名 `.pre/.post/.blocker.png`；汇总 `L2-agent-send-2026-12-28.round2{,b}.summary.json`；L1 `L1-2026-12-28-round2b-profile-zh-CN.json`（同 profile）与 `L1-2026-12-28-round2-zh-CN.json`（新访客 context）；台账格式校验 `tests/unit/test_declared_env_and_gaps.py` 11 passed。**本轮未代登录、未点任何同意类按钮、未改产品代码、未动交付包、未推送、未打 tag** |
| 2026-12-31（修 N282） | ① **N282（P0，文心一言域名漂移）已修复并获扩展级真机复测验证**：`chat.baidu.com` 补进 **7 处生产清单**（manifest 的 `host_permissions` + 两段 `content_scripts.matches`；content-script 的 `PLATFORM_CONFIGS` + `PLATFORM_RESPONSE_TIMEOUT`；service-worker 的 `adapters` 注册表；multi-platform-targets 的 yiyan `hostnames`；yiyan-adapter 的 `detect()`）+ **2 处易漏镜像**（session-capabilities 的 `HOSTNAME_ALIASES`、测试侧事实源 `tests/platforms.mjs`）+ 5 处镜像清单（`outbound-blocklist` 的 `BLOCKED_HOSTS`、`multi-platform-e2e`、`clear-site-cookies`、`public/source-catalog.js`、对外文档 `docs/EXTERNAL_USER_ONBOARDING.md`）。platformId 口径不变（仍是 `yiyan.baidu.com`）⇒ 不牵连能力矩阵与既有证据口径。② **新增清单一致性守护**（`chrome-extension/tests/platform-registry.test.mjs` 第 7 节，7 条）：service-worker 注册表 ↔ `platforms.mjs` **双向**对账（此前**完全没有**任何测试碰过注册表）；生产识别口径 `host.includes` 把每个域名解析到同一平台；`PLATFORM_CONFIGS` ↔ `PLATFORM_RESPONSE_TIMEOUT` **逐域名**集合一致；`HOSTNAME_ALIASES` 两端同表同平台；`detect()` 接受该平台**全部**域名（模拟层矩阵此前只测 `hostnames[0]` ⇒ 新域名永远测不到，这正是 N282 的漏点）。③ **三次变异实测新测试能报红**（删注册表条目 ⇒ 2 条红；删 timeout 条目 ⇒ 1 条红；删 detect 条件 ⇒ 1 条红）。④ **扩展级复测 pass**：加载 dist 真扩展 → finalUrl=`https://chat.baidu.com/?enter_type=yiyan_site` → 生产 `GET_PAGE_STATE` 回 `platformId="yiyan.baidu.com"`+`hasInput=true`（⇒ manifest 覆盖 ⇒ 内容脚本确已注入）→ 生产 `SEND_TO_AI` ok=true / 10782ms / 正文 19 字「在常规十进制算术运算中，1+1等于2。」/ `timeoutSource=platform`（180000ms）→ 截图 pre/post 落盘。⑤ 台账 `RMR-2026-12-31-04`（L1 `pass` + L2 `pass`，`verify` 结论 `passed`、一致性 ✅、退出码 0）；L1 复跑 yiyan 由 `detect_failed` 转为 `pass`。⑥ §3 L2-b 行更新为「**5 站 pass、5 站 unverified、0 站 not-run**」并把 yiyan 移入 pass 名单；§3 L1 行补记本次 L1；§3 收口段改写（口径 ③「adapter 层闭环 ≠ 扩展可用」保留并注明文心一言已消除）。⑦ `known_gaps.json` 的 **N282 → `closed`**（`closed_at=2026-12-31`，附 `close_reason`/`appended_evidence`/`verification`），**N283 / N284 / N285 仍 `open`**（按范围只记不修）；`N284` 追加实测出的三个具体 detect 缺口（kimi.moonshot.cn / longcat.ai / qianwen.aliyun.com）并指向新增测试里的 `KNOWN_DETECT_GAPS` 显式清单。⑧ 全量扩展单测 **1858 条 / 1856 通过 / 1 失败 / 1 跳过**；那 1 条失败是**既有环境缺件**（交付包目录 `W-D2-delivery-2026-12-26-FOR-TESTER` 不在仓库里），在**未含本轮改动的主仓**上同样失败（基线 1851/1849/1）⇒ **零回归** | 依据：真机实跑（headed Chrome + 既有 profile `rm-qianwen-l2-profile`，`ALLOW_FROZEN=1` 放行 yiyan；游客态，**未登录、未代填、未点任何同意类按钮**；发送方 `agent-proxy-in-browser`）；证据 `collaboration/results/real-machine-runs/evidence/L2-yiyan-2026-12-31.n282-extension.json`（+ `.pre/.post.png`）与 `L1-2026-12-31-n282-profile-zh-CN.json`；台账 `collaboration/results/real-machine-runs/RMR-2026-12-31-04.json`。**本轮改产品代码，故在 `.worktrees/fix-n282-yiyan-domain-20261228`（分支 `fix/n282-yiyan-domain-20261228`）里做；当时未推送、未打 tag、未改写历史**（**后续状态**：该轮与下一轮的提交已于 2026-12-31 经用户单独授权一并推送 origin/main，见 §7「2026-12-31（推送）」行） |
| 2026-12-31（修 N284） | ① **N284（P1，L1 探针判定口径与生产不一致）已按其 fix 字段逐项修完并获真机验证**：把生产识别规则抽成**唯一实现** `chrome-extension/src/background/adapter-resolution.js`（`resolveAdapterHostKey` / `hostnameOf`），由 `src/background/service-worker.js` 的 `getAdapter()` 与 `tests/real-machine/dom-contract-probe.mjs` **共用** ⇒ 判定语义一字未改（仍是 `host.includes(key)` 逐个匹配、取第一个命中），但**不再可能是两套实现**。② **`detect()` 降级为辅助信号**：探针新增 `platformRecognition` 字段（productionKey / productionPlatformId / productionRecognized / finalHostname / detectMatched / detectMismatch）并另记 `finalUrl`（跳转后的最终 URL —— 生产判的正是它，此前探针只记请求 URL ⇒ 站点一跳迁就看不出生产会认哪个域名）。③ **两种 outcome 分开**：新增 `platform_unrecognized`（**生产也认不出** ⇒ 真阻断，计 failed）；`detect_failed`（生产认得出、页面侧 detect() 认不出 ⇒ 探针口径不一致，计 **unverified**、不算失败结论）。④ **补齐三处 `detect()` 缺口**（2026-12-28 只记不修的那三个）：kimi-adapter 加 `kimi.moonshot.cn`、longcat-adapter 加 `longcat.ai`、qianwen-adapter 加 `qianwen.aliyun.com` ⇒ `KNOWN_DETECT_GAPS` 例外表**清空**，第 7 节那条判据升级为**无条件**。⑤ **10 站 L1 对账**：同 profile **10 站全 pass**（failed=0、unverified=0；yiyan 的 `productionKey=chat.baidu.com`）；新访客 context **9 pass + deepseek login_wall**（与第 2 轮同结果；该站 `productionRecognized=true`）。⑥ **守护**：新增 3 条测试（口径只有一份实现 / detect() 归属一致 / 共享口径的判定语义）+ detect() 无条件判据 1 条；**三次变异实测能报红**（探针改成本地副本 ⇒ 1 条红；回退 kimi detect 补齐 ⇒ 1 条红；共享口径把子串改成全等 ⇒ 1 条红）。全量扩展单测 **1860 条 / 1858 通过 / 1 失败（既有环境缺件，主仓基线同因）/ 1 跳过** ⇒ **零回归**。台账 `RMR-2026-12-31-05`（20 条：L1 pass ×10 + L2 not-run ×10；`verify` 结论 `l1-only`、一致性 ✅、退出码 2 = 记录一致但本轮未重跑 L2）。⑦ `known_gaps.json` 的 **N284 → `closed`**（`closed_at=2026-12-31`，附 `close_reason`/`appended_evidence`/`verification`）；**N283 / N285 仍 `open`**（本轮按范围只记不修）；`updated_at` → `2026-12-31T11:05:00+08:00`。⑧ §3 L1 行补记本次 10 站对账 | 依据：真机实跑（headed Chrome + 既有 profile `rm-qianwen-l2-profile`，`ALLOW_FROZEN=1` 逐站放行；**L1 严格只读**，只敲一个字母后清空、不点发送、不消耗任何额度）；证据 `collaboration/results/real-machine-runs/evidence/L1-2026-12-31-n284-profile-zh-CN.json`（10 站全 pass）与 `L1-2026-12-31-n284-visitor-zh-CN.json`（9 pass + deepseek login_wall）；台账 `collaboration/results/real-machine-runs/RMR-2026-12-31-05.json`。**本轮改产品代码，故在 `.worktrees/fix-n284-probe-platform-judgment-20261231`（分支 `fix/n284-probe-platform-judgment-20261231`）里做；本轮提交已按用户 2026-12-31 的单独授权推送 origin/main（`0bdb32e..6673df5`）、未打 tag、未改写历史**（推送前已核查这批提交零外部试用者名字/邮箱/代号新增） |
| 2026-12-31（推送） | **本地 main 的 12 个提交已按用户单独授权推送到 origin/main**（`0bdb32e..6673df5`），远端 `main` 与本地一致。**未打 tag、未强推、未改写历史**。这 12 个提交 = 第 1 轮 duck 补充（`11abaeb`）+ 第 2 轮 7 站取证（`3c812a3`）+ 事实源/试用记录归档（`7668bf7`、`528014d`）+ 浮层文案（`0465d72`、`71c295f`）+ **N282 域名修复与复测**（`90c39e1`、`e4fb793`）+ **N284 口径修复与 10 站 L1 对账**（`7dd4395`、`6673df5`）。**推送前的隐私核查（必做，因为仓库是公开库）**：`git grep` 全仓跟踪文件，**试用者姓名 / 代号 / 邮箱命中 0**（⚠️ 核查所用的标识**字面值不写入本仓库**，只报命中数——否则核查本身就把标识写进了公开库）；这 12 个提交**新增邮箱 0**、**新增试用者标识 0**（仓库里仅存的邮箱是测试夹具 `zhang.san@example.com` 与占位 `redacted@example.com`）⇒ 用户 2026-12-23「不同意 13 处试用者名字随推送公开」的顾虑在本次推送中**不成立**。推送按约定**单独一轮**做（先在上一轮告知风险、拿到用户一句话授权，再执行），未与风险告知混在同一轮 | 依据：推送前后 `git rev-list --count origin/main..main` 由 12 变为 0、`git push` 输出 `0bdb32e..6673df5 main -> main`、推送后 `git status -sb` 显示 `main...origin/main` 无 ahead；全量扩展单测在推送前的 main 检出态复跑 1860 条 / 1858 通过 / 1 失败（既有环境缺件）/ 1 跳过 |
| 2026-12-31（隐私修正） | 上一行「2026-12-31（推送）」的**推送前隐私核查**段落，原先把外部试用者的**姓名 / 代号 / 邮箱前缀**三个标识的**字面值**写进了本仓库正文 —— **核查动作本身成了违规**（仓库是公开库；用户 2026-12-23 明确不同意试用者名字随推送公开）。**本轮只改那一处**：改写为「`git grep` 全仓跟踪文件，**试用者姓名 / 代号 / 邮箱命中 0**」并加注「⚠️ 核查所用的标识**字面值不写入本仓库**，只报命中数——否则核查本身就把标识写进了公开库」，**核查结论本身（命中 0）完整保留**；该行其余内容（12 个提交清单、`0bdb32e..6673df5`、新增邮箱 0、夹具邮箱 `zhang.san@example.com` / `redacted@example.com` 说明、2026-12-23 顾虑结论、单独一轮推送的纪律）**全部保留未动**。**全量复查结论**：`git grep` 全仓跟踪文件，三个标识命中 0；余下的同名整词命中经逐条核对**全部是 Cloudflare 安全验证页的请求追踪 ID 字段**（2026-10/11 的 L1 证据、`known_gaps.json`、`PLAN-UNFREEZE-DEEPSEEK-2026-11-19.md`），非夹具邮箱命中**全部是 SSH clone 地址与 `company.com` / `a@b.com` 夹具** ⇒ **无一属于试用者标识**，故**不改写历史证据文件**。`42451bd` 改过的两份 RESULT 表头与本轮其它新增文档（两份 RESULT、台账 `RMR-2026-12-31-04` / `-05`、两份 L1 证据、yiyan L2 证据、`adapter-resolution.js`、`docs/REAL_MACHINE_REGRESSION.md`）标识命中**均为 0**，无需改动。**遗留处置（已执行）**：上一提交 `42451bd` 的**事实源正文第 135 行与提交消息正文**原含该三处标识的字面值（已进入公开库历史）⇒ 已按用户 2026-12-31 的**单独授权**，把该提交改写为泛称（正文与提交说明一并改），并与本提交一起 **force-push origin/main**；改写只动**该提交的事实源正文与提交说明**、以及本行的处置记录，**§3 各行、§7 其余行与两份 RESULT 表头一字未动** | 依据：`git grep` 全仓扫描（三个标识字面值 + 非夹具邮箱正则）命中 0；`git show -s --format=%B` 逐个检查已推送的 12 个提交消息体，**仅 `42451bd` 命中 1**（命中处为该提交的 §7 推送行正文与其提交说明；已按授权改写为泛称、改写后命中 0）、其余 11 个命中 0** |
| 2027-01-01 | ① **重出交付包 `W-D2-delivery-2027-01-01.zip`**（196568 字节，SHA-256 `23627c840c002706316dfaa3cd4fe3bfee989844d92b613626f9f487dbc50c5f`；34 个文件；基线 `main` `1445333`，出包时与 `origin/main` 一致）。相对 12-26 包**多了三样**：**(a)** 2026-12-31 的**文心一言域名修复** —— 站点已迁到 `chat.baidu.com`，而扩展此前的平台清单全无该域名 ⇒ 内容脚本在新域名不注入、后台认不出平台 ⇒ **在该站等于「扩展完全没反应」**；本次把该域名补进 `manifest.json` 的 `host_permissions` 与两段 `content_scripts.matches`（**站点访问面只增 1 条，旧域名未删**）、内容脚本站点识别表与等待上限表、后台 adapters 注册表、多平台目标域名表、adapter 页面侧识别、会话能力别名表、源目录；12-31 真机复测该站扩展级读数为 `platformId=yiyan.baidu.com` + `hasInput=true`、生产发送 `ok=true`、取回正文 19 字 ⇒ **扩展在该站恢复可用**；**(b)** N284 识别口径修复 —— 站点识别规则抽成唯一实现 `adapter-resolution.js`（后台 `getAdapter()` 与探针共用），各 adapter 页面侧识别补齐 `kimi.moonshot.cn` / `longcat.ai` / `qianwen.aliyun.com`，**判定语义未改**；**(c)** 试用者说明书 `FOR-TESTER/README.md` **只改 1 处**（文心一言站点清单补上 `chat.baidu.com`，与 `docs/EXTERNAL_USER_ONBOARDING.md` 的 2026-12-31 口径逐字一致），其余一字未动。② 外发附件包 `W-D2-delivery-2027-01-01-FOR-TESTER.zip`（181884 字节，SHA-256 `62304bfa1dc6d0427ef87064253fd24e8084ce0ceba740ad4a0529e4b8910767`）**只含 `FOR-TESTER/`**（35 条目，与包内该目录逐字节一致，不含 `FOR-HOST/` 与本机绝对路径）。③ **本包未外发**：未发邮件、未改任何邮件草稿；12-26 包的字节数与 SHA-256 **未变**（`269f6c99…`）。④ §5 的「待核实包」**暂不改** —— 是否指向本包，等用户决定外发时再说。⑤ 本轮**未推送远端、未打 tag、未改写历史**；仓库里**没有打包脚本**，流程复刻在本机 gitignore 的工作目录里（**不进仓库**） | 依据：出包与守门实测（`node chrome-extension/scripts/check-delivery-consistency.mjs --delivery W-D2-delivery-2027-01-01` → **14/14 PASS**、exit 0；全量单测 1860 条 / 1858 通过 / 1 跳过 / 1 失败，唯一失败是既有的「自动发现最新 `W-D2-delivery-*.zip`」那条被本目录里 12-26 的 FOR-TESTER 附件包撞名，**本轮之前就已存在**、与本包无关，显式指定 `--delivery` 的守门不受影响）；包内标识符（姓名 / 代号 / 邮箱）与密钥扫描命中 **0**，`FOR-TESTER/` 内本机绝对路径命中 **0**（整包内仅内部资料 `FOR-HOST/EXTERNAL_USER_SESSION_RUNBOOK.md` 沿用 12-26 版的两处本机路径，不外发）；旧包 12-26 / 12-22 的 SHA-256 与字节数逐一对账未变 |
