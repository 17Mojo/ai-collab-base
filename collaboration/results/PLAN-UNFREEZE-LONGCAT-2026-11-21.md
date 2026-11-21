# PLAN — LongCat 解冻：只读探针方案、影响面与解冻前论证（2026-11-21）

- **状态**：`plan-only`（本轮**不改**白名单、**不建** openspec change、**不跑**真机 A/B）
- 日期：2026-11-21
- 工作区：`/Users/raymondna/Documents/AI-collab/ai-collab-base`（`main @ 467bbb6`）
- 模板：`PLAN-UNFREEZE-DEEPSEEK-2026-11-19.md`（五阶段 + 影响面清单 + 可证伪命题）
- 前置：N56 归因**已完成**（平台明确拒答 + 我们把拒答当超时 ⇒ 重发 3 次 × 4×180s）
  且**缺陷已修**（`page-reject-detector.js`，2026-11-21，提交 `467bbb6`）

> **口径声明**
>
> 1. 本文件是**提案**，不是已执行记录。开工前需要用户对 §5 的三项裁定点头。
> 2. §2 的影响面、§3 的 7 条红**全部是实测出来的**（在 `/tmp/longcat-dryrun` 副本上跑，
>    工作区一个字节没动），不是读代码猜的。
> 3. **本次解冻的范围比 deepseek 小得多**：**只跑只读探针，不跑 16 步 A/B**。
>    理由见 §3 的 D6 —— A/B 命题**已有反证**（ab4-with-boundary 重置成功却仍失败），
>    再跑一遍是浪费额度去验证一个已知为假的命题。

---

## 1 · 本次解冻要做成什么样（与 deepseek 那次的根本差别）

| | deepseek（2026-11-19） | **longcat（本次）** |
|---|---|---|
| 解冻后要证明「它能作为活跃源跑」 | 是（跑完整 8 步 Pack） | **否** —— 目标是**只读探针**能跑 |
| 真机发送 | 8 步 × 2 变体 | **零发送**（只点「新对话」控件） |
| 额度消耗 | 16 步 | **0** |
| A/B 命题 | 保留（要验） | **退役**（已有反证） |
| 用户要做的事 | 登录 + 授权 | **登录 + 授权**（同） |

⇒ **核心问题**：N56 只剩「服务端会话 ID 是否随重置而变」没坐实
⇒ 该问题**用只读探针就能答**（`conv-id-probe.mjs`，2026-11-21 已就绪）
⇒ 但探针需要**登录态** ⇒ 而 longcat **没有 cookie**（`longcat.chat` 域完全不在 cookie 库里）
⇒ ⇒ **解冻的唯一实际用途，是让探针能连上站、让人能登录一次。**

---

## 2 · 影响面清单（实测：在副本上改常量跑出来的）

### 2.1 必须改的代码/常量

| 文件 | 现值 | 改成 |
|---|---|---|
| `chrome-extension/tests/real-machine/platform-freeze.mjs` `ACTIVE_PLATFORM_IDS` | `[stepfun, yuanbao, chatglm, yiyan, kimi, deepseek]` | 加 `longcat` |
| 同上 `FROZEN_AB_PLATFORMS` | `["longcat"]` | `[]` |
| 同上 `AB_PLATFORMS` | `["longcat"]` | `[]`（**A/B 退役**，见 §5 裁定 C） |

⚠️ **顺序要紧**：先改 `AB_PLATFORMS` → 再 `FROZEN_AB_PLATFORMS` → 最后 `ACTIVE_PLATFORM_IDS`。
反了会红 —— 这正是要的效果（让「实验对象变了」成为一次**显式决定**）。

### 2.2 必须改的测试（**7 条红，逐条实测**）

副本上只改那 3 个常量 ⇒ 全量 `701 passed / 7 failed`（基线 708/708 全绿）：

| # | 失败测试 | 位置 | 原因 |
|---|---|---|---|
| 1 | `白名单恰好是 6 个活跃站：deepseek 已解冻，longcat / qianwen 仍不碰` | `tests/platform-freeze.test.mjs` | 白名单期望值写死 |
| 2 | `只有 ALLOW_FROZEN=1 才放行仍冻结的平台，并在回执里留痕` | 同上 | 它拿 longcat 当**冻结样例** |
| 3 | `候选集里混进一个冻结站，整个预检都拒绝，不许跳过继续` | 同上 | 同上 |
| 4 | `N35 回归：预检 + 真的解冻过，仍不许打` | 同上 | 同上 |
| 5 | `真正解冻过 ⇒ 打，且靠 unfrozenBy 而非 active 判定` | 同上 | 同上 |
| 6 | ★ `闸门对冻结站确实抛错（longcat / gemini）` | 同上 | **冻结闸门自己的守护**（用 longcat 当冻结样例） |
| 7 | `每条 L2 命令的 PACK_PATH 指向真实绝对路径，且 A/B 各用各的文件` | `tests/session-wall-ab.test.mjs` | `AB_PLATFORMS=[]` ⇒ A/B 变体没地方配 |

⇒ ②–⑥ 的共同点：**它们拿 longcat 当「冻结站的样例」**。
   解冻后必须**换样例**（`gemini` / `qianwen` 是冻结站里可用的），
   **不许**把断言删掉 —— 删掉就丢了「闸门确实拦得住」这条守护。

### 2.3 跟着语义漂移、但不报错的地方

- `tests/real-machine/l2-platform-auto.mjs` 的 `CANDIDATES` 默认由白名单派生
  ⇒ 解冻后**预检默认会打开 7 个站**。这不是 bug，但成本与「不去碰」的边界都变了 ⇒ 写进 change。
- `docs/EXAMPLE-ACCEPTANCE-MATRIX.md` 里把 longcat 记作「冻结 A/B 样本」——引用的行号已漂 ⇒ 核对后更新。
- `openspec/specs/active-platform-registry/spec.md` 里「deepseek / longcat 退出目标源」的 Scenario
  明确写着「`ACTIVE_PLATFORM_IDS` 仍是不含这两站的 5 站白名单」
  —— **这条 Scenario 必须被新 change 的场景取代**，否则规范与代码直接打架。

### 2.4 变异锚（deepseek 那次踩过的坑，这次**已实测定位到 3 个**）

deepseek 的教训：改完常量后，变异锚「把 deepseek 悄悄加进活跃白名单」的 `find` 片段
**找不到待替换文本** ⇒ 变异**存活** ⇒ 守护有洞，**而且不报错**。

⇒ 本次已**逐条查过** `tests/real-machine/mutation-check.mjs`，
   **3 个锚会以 longcat 为锚**，解冻后**全部失效或语义漂移**：

| 行 | 锚 | 解冻后的问题 | 修法 |
|---|---|---|---|
| 1231–1232 | 「把 longcat 悄悄加进活跃白名单（未授权放宽）」 | `find` 串是 `["\n  "stepfun",` ⇒ **锚点仍在**（longcat 在末尾）⇒ 变异仍能注入 ⇒ ✅ 不用改，但**描述要更新**（longcat 将不再是「未授权放宽」的对象） |
| 1635–1636 | `AB_PLATFORMS = Object.freeze(["longcat"])` → 加 `qianwen` | **锚点消失**（改成 `[]`）⇒ 变异**存活** ⇒ 守护有洞 | **换成另一个站**（如 `qianwen`），或改锚到 `FROZEN_AB_PLATFORMS` |
| 1644–1645 | `platforms = [...AB_PLATFORMS]` → `[...FROZEN_AB_PLATFORMS]` | 锚点还在，但**两值都空 ⇒ 等价变换** ⇒ **不会红** | 已在 `session-wall-ab.test.mjs` 有配套守护（验**来源**而非值）⇒ 需确认那条仍绿 |

⚠️ 这三条**必须在 P2 之前修完**，否则「变异 0 存活」这条门禁是**假的**。
⚠️ deepseek 那次正是在这一步漏了 ⇒ 变异存活 1 条 ⇒ 守护有洞（且**不报错**）。

---

## 3 · 解冻前必须证明的命题（每条可证伪，结论只有已证/未证/不可证）

| # | 命题 | 证伪判据 | 当前证据 | 结论 |
|---|---|---|---|---|
| D1 | 选择器契约在真机仍然成立 | `typing-indicator-contract` LongCat 段全绿 | **2026-11-21 实测 33/33 全绿**（含「思考完成后仍保留的 reason-title 不许算生成中」反例） | ✅ **已证** |
| D2 | 消息容器选择器仍有效 | 真机上 `.assistant-message` 命中数 > 0 | `L2-longcat-selector-count-2026-11-11.json`：`.assistant-message: {count:7, visible:7}`（11-11） | ⚠️ **已证但已过时 10 天**（要重采） |
| D3 | 「新对话」入口仍存在 | 探针找到控件 | `new-session-probe-2026-11-12.longcat.json`（11-12 只读探针） | ⚠️ **已证但已过时 9 天**（要重采） |
| D4 | **点「新对话」后服务端会话 ID 是否变** | URL 里的 `/c/<uuid>` 变 or 不变 | **无** —— 探针 `conv-id-probe.mjs` 已就绪，但**没登录 ⇒ 给不出结论** | ❌ **未证（本次解冻的目标）** |
| D5 | 拒答能被识别（不再重发） | 页面拒答文案 ⇒ `notRetryable=true` | **2026-11-21 端到端已证**（`page-reject-detector`）；真机侧：**active 站上无误判**（chatglm 88 文本节点 / kimi 118 ⇒ 零命中） | ✅ **已证** |
| D6 | A/B 命题是否还需要跑 | —— | **ab4-with-boundary：重置成功（6→0，307ms）却仍失败（724s）** ⇒ **命题已有反证** | ✅ **已有反证 ⇒ 退役**（见 §5 裁定 C） |
| D7 | 其余 6 站无回归 | 6 站各自通过 + 常量改动不影响生产逻辑 | 改动**只动测试与常量**，理论上不影响生产逻辑；仍应复验 | ❌ 未证（收口阶段做） |

⇒ **与 deepseek 那次的关键差别**：deepseek 当时是「P6 未证 ⇒ 必须解冻后才能跑」。
   本次是「**D4 未证，且 D4 恰好是只读探针能答的**」⇒ 解冻的收益明确且很小。

---

## 4 · 已经在别处做过的演练（不用重做）

- **副本对跑**（本次刚做，§2.2）：基线 708/708 全绿 ⇒ 只改 3 个常量 ⇒ **净增 7 条红**（列表已穷举）。
- **只读探针已就绪**：`tests/real-machine/conv-id-probe.mjs`（2026-11-21）
  - 只点「新对话」控件：**不输入、不发送、不点业务按钮**
  - ⚠️ **不是零干扰**（必须开页面读 URL）⇒ **不能与 token 观测混用**
  - ⚠️ **诚实口径**：没有会话 ⇒ 说「**无结论**」，不许把「没变」当「证实」
  - ⚠️ **已接冻结闸门 + 单实例锁**（守护抓到我一开始漏接，已补）
- **无登录态时跑过一次**：输出 `verdict: no-conversation` ⇒ **如实无结论**（longcat 没 cookie）

---

## 5 · 三件裁定的解法（我的建议）

### A · D4（会话 ID 是否变）：解冻后跑只读探针，**不跑 A/B**

流程：
1. 解冻（改 3 个常量 + 修 7 条测试）
2. **人工登录 longcat 一次**（扫码）—— 这一步**必须有人**，
   且是**唯一**消耗人力的环节
3. 跑 `node tests/real-machine/conv-id-probe.mjs --platform=longcat`
4. 读结论：
   - `session-changed` ⇒ 站点**换了服务端会话** ⇒ 「重置成功」是真的
     ⇒ 失败另有原因（下一步查「为什么重置后仍被拒答」）
   - `dom-only` ⇒ 站点**只清了 DOM** ⇒ 「重置成功」是**假阳性**
     ⇒ **会话边界方案对 longcat 无效** ⇒ 真正的解法是「缩短 fusion 提示词」
     （11-11 隔离实验已证：同一条 2437 字提示词，新会话 21s 成功）
   - `no-conversation` ⇒ 还是没会话（登录没成功 / 探针时机不对）⇒ 如实记，**不猜**

### B · 「解冻」的边界：只跑只读探针，**不跑 8 步 Pack**

- 不跑 A/B（D6 已有反证）
- 不跑完整 L2（那要 8 步真实发送，而我们**已经知道 step_8 会失败**，
  跑它只会再烧一次额度、再等一次 723s）
- ⇒ **解冻的收益是「让探针能连上站」，不是「让 Pack 能跑通」**

### C · A/B 命题退役（N25 的收口）

`AB_PLATFORMS` 与 `FROZEN_AB_PLATFORMS` 都改成 `[]`，
`session-wall-ab` 的 A/B 计划随之**没有实验对象** ⇒ 计划退役。

⚠️ **退役 ≠ 删掉**：`session-wall-ab.test.mjs` 里那些「实验设计只能来自 AB_PLATFORMS」
的守护**要保留**（它们守的是「解冻一个站 = 悄悄改掉实验设计」这个结构约束，
deepseek 那次补它们就是为了防 longcat 解冻时静默改设计）。

⇒ N25 已经是 closed（口径「命题未获有效检验 + 目标源退出」）——
   现在可以把结论补成「**命题已有反证**」（§3 的 D6），但**状态不变**。

### D · 规范卫生（deepseek 那次的占位符问题**已被修好**，本次只需注意一点）

⚠️ **2026-11-21 实测更正**：deepseek 那次记录的
「`openspec validate --specs --strict` 4 红（Purpose 占位符）」**现在已经全绿**：

```
✓ spec/active-platform-registry   ✓ spec/concurrent-workspace-safety
✓ spec/governance-coverage         ✓ spec/new-session-boundary
✓ spec/task-contract               ✓ spec/tracked-artifact-hygiene
Totals: 6 passed, 0 failed (6 items)
```

⇒ 占位符问题**已被后续提交修好**（PLAN 里这一条**已过时**，特此更正，
   免得执行时去找一个不存在的问题）。

⇒ **本次唯一要注意的**：`active-platform-registry` 的 Scenario 里写着
   「deepseek / longcat 退出目标源」+「白名单仍是不含这两站的 5 站」，
   **解冻 longcat 后这条与代码直接打架** ⇒ 必须被新 change 的场景取代。

---

## 6 · 执行流程（五阶段，照 deepseek 那次，但每阶段更轻）

| 阶段 | 做什么 | 判据 / 产物 |
|---|---|---|
| **P0 立项** | 用户裁定原文（§7）→ 建 `openspec/changes/unfreeze-longcat/` | `openspec validate unfreeze-longcat --strict` 零错误 |
| **P1 改常量与门禁同步** | 按 §2.1 顺序改 3 个常量；按 §2.2 修 7 条测试（**换样例，不删断言**）；按 §2.4 查变异锚 | 副本上先验过 |
| **P2 离线门禁** | 单测 / 适配器矩阵 / 变异检查 / build / Python 门禁 | 4 类全绿，**变异 0 存活** |
| **P3 只读探针** | 人工登录 longcat → 跑 `conv-id-probe.mjs` | 落盘 `conv-id-probe-<日期>.longcat.json`，结论三选一 |
| **P4 收口** | RESULT 报告 + `known_gaps` 登记结论 + 归档 change | 磁盘可复核「谁在什么时候解冻的」 |

⚠️ **P3 需要人**（登录），**其余全是自动的**。

---

## 7 · 需要用户裁定的事（三要素，缺一不可）

| 要素 | 内容 |
|---|---|
| **平台** | `longcat`（点名） |
| **允许范围** | 「只跑只读探针」——**不含** 8 步 Pack、**不含** A/B（理由见 §5 B） |
| **时间** | 2026-11-21 起 |

**没有授权的事项，逐项写清**（避免范围外扩）：

- ❌ 不跑 8 步 L2 / 不跑 A/B（D6 已有反证）
- ❌ 不删 `longcat-adapter.js`（生产支持与真机白名单是两件事）
- ❌ 不改 N25 的 closed 状态（只补结论）
- ❌ 不覆盖两份历史计划工件 `session-wall-ab-plan-2026-11-11/11-18.json`
- ❌ 不绕验证码 / 风控，不替真人登录

---

## 8 · 门禁现状（本次开工前实测）

```
npm test              → 708 passed / 0 failed
npm run lint          → 0 错误
openspec validate --specs --strict → 6 passed / 0 failed（deepseek 那次的 4 红已修）
副本实测（只改 3 个常量）→ 701 passed / 7 failed（净增 7 条，见 §2.2）
```
