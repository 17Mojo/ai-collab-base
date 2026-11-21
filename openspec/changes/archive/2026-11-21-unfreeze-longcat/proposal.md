# Change Proposal: Unfreeze longcat（只读探针范围 — 用户已授权）

> **状态：用户已授权（2026-11-21），本 change 执行中。**
>
> 用户裁定三要素（授权来源见 `tasks.md` §1.1 与
> `collaboration/results/RESULT-UNFREEZE-LONGCAT-2026-11-21.md` §1）：
>
> | 要素 | 值 |
> |---|---|
> | 平台 | `longcat`（点名） |
> | 允许范围 | **只跑只读探针** —— **不含** 8 步 Pack、**不含** A/B |
> | 时间 | 2026-11-21 起 |
>
> ⚠️ **「解冻」在本 change 里的含义比 deepseek 那次窄得多**：
> longcat 进入 `ACTIVE_PLATFORM_IDS` 的**唯一实际用途**是让
> `conv-id-probe.mjs`（只点「新对话」控件、**零发送**）能连上站、让人能登录一次。
> ⇒ **本 change 不产生任何真实发送**，**不消耗额度**。

## Why

N56 的归因**已完成**（2026-11-21，只读证据链，**未跑 16 步 A/B**）：

**longcat 的 step_8 撞墙 = 平台在长上下文请求上明确拒答（「服务出错啦，请稍后再试。」），
而我们的错误处理把这种拒答当成「超时」⇒ 判成 Response timeout ⇒ 重试 3 次
⇒ 每次等满 4×180s ⇒ 单步 723–724s。**

「会话边界」**不是**解药 —— `ab4-with-boundary` 重置**成功**（`adapter-selector`，6→0，307ms）
却**照样失败**（724.3s）⇒ N25 的命题**已有反证**。

⇒ N56 只剩**一件事**没坐实：**点「新对话」后，服务端会话 ID 是否变了**
   （`https://longcat.chat/c/<uuid>` 里的那个 uuid）。
   - 若**变了** ⇒ 站点真的换了服务端会话 ⇒ 失败另有原因
   - 若**没变** ⇒ 站点只清了 DOM ⇒ 「重置成功」是**假阳性**
     ⇒ 会话边界方案对 longcat 无效 ⇒ 真正的解法是缩短 fusion 提示词
     （11-11 隔离实验已证：同一条 2437 字提示词，新会话 **21s** 成功）

⇒ 该问题**用只读探针就能答**（`conv-id-probe.mjs`，2026-11-21 已就绪），
   但探针需要登录态 ⇒ 而 **longcat 没有 cookie**（`longcat.chat` 域完全不在 cookie 库里）
   ⇒ ⇒ **解冻的唯一实际用途，是让探针能连上站、让人能登录一次。**

另有一处**独立缺陷已修**（2026-11-21，提交 `467bbb6`）：
`server-error-watch.js` 只采集响应体里的错误码，而「服务出错啦」是**纯页面文案**
⇒ 采集不到 ⇒ 没设 `notRetryable` ⇒ **重发 3 次**。
现已由 `page-reject-detector.js` 补上（端到端已证；真机 active 站零误判）。

准备材料见 `collaboration/results/PLAN-UNFREEZE-LONGCAT-2026-11-21.md`（全部实测）。

## What Changes

**P0（本提案）**

- 产出 `proposal.md` / `tasks.md` / `specs/active-platform-registry/spec.md`，
  `openspec validate unfreeze-longcat --strict` 零错误。

**P1（常量与门禁同步）**

- `AB_PLATFORMS` → `[]`（**A/B 退役**，N25 已有反证，见 §5 裁定 C）；
  `FROZEN_AB_PLATFORMS` → `[]`；`ACTIVE_PLATFORM_IDS` 加 longcat → **7 站**。
  ⚠️ **顺序要紧**：先 `AB_PLATFORMS` → 再 `FROZEN_AB_PLATFORMS` → 最后 `ACTIVE_PLATFORM_IDS`。
  反了会红 —— 这正是要的效果（让「实验对象变了」成为一次**显式决定**）。
- `tests/platform-freeze.test.mjs` 的 **6 条红**（实测定位）：改**样例**、**不删断言**。
- `tests/session-wall-ab.test.mjs` 的 **1 条红**（A/B 变体没地方配）。
- `tests/real-machine/mutation-check.mjs` 里绑定 `AB_PLATFORMS = ["longcat"]` 的锚
  **必须换锚**（否则锚点消失 ⇒ 变异存活 ⇒ 守护有洞**且不报错**）。
- ⚠️ **本次已在解冻前修掉一个真缺陷**（提交 `fe78558`）：
  `platform-freeze.test.mjs` 的「冻结站默认被硬闸门拒绝」**遍历冻结名单**
  ⇒ 名单为空时**循环体一次都不执行 ⇒ 测试假绿**
  ⇒ 变异「冻结平台不再被硬闸门拒绝（默认放行）」**存活**
  ⇒ **这正是 deepseek 解冻那次的同款坑**（当时漏了）。
  已补一条**不依赖名单**的断言（点名 `gemini`）⇒ 副本复验 7/7 被杀。

**P2（离线门禁）**

- 单测 / 适配器矩阵 / 全量变异（**变异 0 存活**）/ build 一致性 /
  `openspec validate --all --strict`。

**P3（只读探针 —— 需要人扫码登录）**

- **人工登录 longcat 一次**（本 change 唯一需要人的环节）。
- 跑 `node tests/real-machine/conv-id-probe.mjs --platform=longcat`
  ⇒ 落盘 `conv-id-probe-<日期>.longcat.json`，结论三选一：
  `session-changed` / `dom-only` / `no-conversation`。
  ⚠️ **诚实口径**：没有会话 ⇒ 说「**无结论**」，不许把「没变」当「证实」。

**P4（收口）**

- RESULT 报告 + `known_gaps` 登记裁定时间 / 依据 / 实测数字
  ⇒ 归档 ⇒ `openspec validate unfreeze-longcat --archived --strict`。

## 明确不在本 change 范围

- ❌ **不跑 8 步 L2 Pack**（已知 step_8 会失败 ⇒ 只会再烧一次额度、再等一次 723s）
- ❌ **不跑 A/B**（D6：命题已有反证 ⇒ 退役）
- ❌ **不改 N25 的 closed 状态**（只补结论：「命题已有反证」）
- ❌ **不删 `longcat-adapter.js`**（生产支持与真机白名单是两件事）
- ❌ **不绕验证码 / 风控**，不替真人登录
- ❌ **不覆盖**两份历史计划工件 `session-wall-ab-plan-2026-11-11/11-18.json`
- ❌ **不改动** `page-reject-detector.js` 的匹配口径（已端到端验证 + 真机零误判）
- ❌ **不声称**反自动化已验证（longcat 与其余 6 个活跃站同样没有基线）

## 验收标准（可机器判定）

1. 本提案三工件存在；`openspec validate unfreeze-longcat --strict` 零错误。
2. P1 后：`ACTIVE_PLATFORM_IDS` 含 longcat（7 站）；`AB_PLATFORMS = FROZEN_AB_PLATFORMS = []`；
   **7 条红全部转绿，且是「改样例」转绿，不是「删断言」转绿**。
3. P2：全量变异 **0 存活**（含「冻结平台不再被硬闸门拒绝（默认放行）」那条
   —— 它在解冻前是**存活**的，修完才活）。
4. P3：`conv-id-probe-<日期>.longcat.json` 落盘，且 `verdict` ∈
   `{session-changed, dom-only, no-conversation}` 之一；
   ⚠️ `no-conversation` **也算通过**（诚实无结论优于编造结论）。
5. **真机发送次数 = 0**（探针只点「新对话」控件；回执/工件里 MUST NOT 出现发送记录）。
6. 归档后 `openspec validate unfreeze-longcat --archived --strict` 零错误；
   主 spec 的白名单 Scenario 已是 7 站。

## 实测证据

见 `tasks.md` 的 P0–P4 段与
`collaboration/results/PLAN-UNFREEZE-LONGCAT-2026-11-21.md`。
