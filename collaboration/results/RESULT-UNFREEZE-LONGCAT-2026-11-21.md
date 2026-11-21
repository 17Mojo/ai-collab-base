# RESULT — LongCat 解冻执行（2026-11-21）

> **状态：P0–P4 全部完成（2026-11-21 19:50 定稿）。**
> P3 只读探针已跑（人工扫码登录后完成），P4 收口五项全部落地。
>
> 本文件是**执行记录**（不是提案）。提案见
> `openspec/changes/archive/2026-11-21-unfreeze-longcat/proposal.md`（已归档）；
> 准备材料见 `collaboration/results/PLAN-UNFREEZE-LONGCAT-2026-11-21.md`。

## 1 · 用户裁定原文（授权来源）

2026-11-21，用户在 WorkBuddy 交互中指示「**按 P0→P4 走**」，对应
`PLAN-UNFREEZE-LONGCAT-2026-11-21.md` §7 的三要素表：

| 要素 | 值 |
|---|---|
| 平台 | `longcat`（点名） |
| 允许范围 | **只跑只读探针** —— **不含** 8 步 Pack、**不含** A/B |
| 时间 | 2026-11-21 起 |

**没有授权的事项，逐项写清**（避免范围外扩）：

- ❌ 不跑 8 步 L2 Pack（已知 step_8 会失败 ⇒ 只会再烧一次额度、再等一次 723s）
- ❌ 不跑 A/B（D6：命题已有反证 ⇒ 退役）
- ❌ 不删 `longcat-adapter.js`（生产支持与真机白名单是两件事）
- ❌ 不改 N25 的 closed 状态（只补结论）
- ❌ 不覆盖两份历史计划工件 `session-wall-ab-plan-2026-11-11/11-18.json`
- ❌ 不绕验证码 / 风控，不替真人登录
- ❌ 不声称反自动化已验证（longcat 与其余 6 个活跃站同样没有基线）

## 2 · 本次解冻与 deepseek 那次的差别（为什么范围这么窄）

| | deepseek（2026-11-19） | **longcat（本次）** |
|---|---|---|
| 目标 | 证明「能作为活跃源跑」 | **只跑只读探针** |
| 真机发送 | 8 步 × 2 变体 | **零发送**（只点「新对话」控件） |
| 额度消耗 | 16 步 | **0** |
| A/B 命题 | 保留（要验） | **退役**（已有反证） |

⇒ **解冻的唯一实际用途**：让 `conv-id-probe.mjs` 能连上站、让人能登录一次
（longcat **没有 cookie** ⇒ 不登录探针给不出结论）。

## 3 · P0 · 立项

```
$ ls openspec/changes/unfreeze-longcat/
proposal.md  tasks.md  specs/
$ openspec validate unfreeze-longcat --strict
Change 'unfreeze-longcat' is valid
（exit 0）
$ openspec validate --all --strict
Totals: 7 passed, 0 failed (7 items)
```

⚠️ **校验器的一条要求**（deepseek 那次也撞到）：
`MODIFIED Requirements` 会**整个替换**该 Requirement
⇒ **必须把原有的 Scenario 一并复制进 MODIFIED 块**，否则报
「omits scenario(s) the current spec still has: …」（归档会拒）。

## 4 · P1 · 常量与门禁同步

### 4.1 三个常量（**顺序要紧**：先 AB → 再 FROZEN → 最后 ACTIVE）

| 常量 | 改前 | 改后 |
|---|---|---|
| `AB_PLATFORMS` | `["longcat"]` | `[]`（**A/B 退役**，N25 已有反证） |
| `FROZEN_AB_PLATFORMS` | `["longcat"]` | `[]` |
| `ACTIVE_PLATFORM_IDS` | 6 站 | **7 站**（加 longcat） |

### 4.2 7 条红（副本实测，**不是预估**）

副本 `/tmp/longcat-dryrun`（工作区一字节未动）：

```
基线（未改）      708 passed / 0 failed
只改 3 个常量后   701 passed / 7 failed     ← 净增 7 条红
```

| # | 失败测试 | 文件 |
|---|---|---|
| 1 | `白名单恰好是 6 个活跃站：deepseek 已解冻，longcat / qianwen 仍不碰` | `platform-freeze.test.mjs` |
| 2 | `只有 ALLOW_FROZEN=1 才放行仍冻结的平台，并在回执里留痕` | 同上 |
| 3 | `候选集里混进一个冻结站，整个预检都拒绝，不许跳过继续` | 同上 |
| 4 | `N35 回归：预检 + 真的解冻过，仍不许打` | 同上 |
| 5 | `真正解冻过 ⇒ 打，且靠 unfrozenBy 而非 active 判定` | 同上 |
| 6 | ★ `闸门对冻结站确实抛错（longcat / gemini）` | **`frozen-platform-guard.test.mjs`** |
| 7 | `每条 L2 命令的 PACK_PATH 指向真实绝对路径，且 A/B 各用各的文件` | `session-wall-ab.test.mjs` |

⇒ **副本预估（6 条）漏算了第 6 条**：它在 `frozen-platform-guard.test.mjs`，
不在 `platform-freeze.test.mjs` ⇒ **影响面清单必须实测，不能只靠预估**。

### 4.3 改法一律「换样例，不删断言」

样例统一换成 **`qianwen`**（仍在冻结/不碰名单）：

- 冻结站样例：`longcat` → `qianwen`
- 闸门样例：`longcat / gemini` → `qianwen / gemini`
- 另**补一条正向断言**钉住「longcat 真活跃且 `unfrozenBy=null`」

⇒ 删断言等于把守门拆了（deepseek 那次的教训）。

### 4.4 ★ 本 change 第三次撞上同一类病：「空集合 ⇒ 循环不执行 ⇒ 守护假绿」

| # | 症状 | 修法 |
|---|---|---|
| 1 | 「冻结站默认被硬闸门拒绝」**遍历冻结名单** ⇒ 名单变空 ⇒ 循环不执行 ⇒ 变异「冻结平台不再被硬闸门拒绝（默认放行）」**存活** | 补一条**点名 `gemini`** 的断言（不依赖名单）——**在解冻之前就修掉**（提交 `fe78558`） |
| 2 | 「A/B 两变体不许共用一个文件」⇒ 名单变空 ⇒ 断言静默失去意义 | 拆成「**不依赖名单**的 `variantPackPath` 断言」+「名单为空时**显式**断言零命令」 |
| 3 | 「计划命令里不许再出现 `<...>` 占位符」只扫 **L2 命令** ⇒ 名单清空后**扫不到** ⇒ 变异存活 | 改成**扫全部命令** + **独立验变体路径** |

⇒ **教训（值得固化到项目规范）**：凡「**遍历某个可变名单**来断言」的测试，
解冻/退役类改动会让它**静默失去意义** ⇒ 必须另配一条**不依赖名单**的断言。

### 4.5 变异锚的三处修正（每处都是「存活且不报错」）

| 锚 | 问题 | 修法 |
|---|---|---|
| 「A/B 实验对象越出冻结样本集」 | `find` 串 `["longcat"]` **已不存在** | 改成往**空名单**里塞 `qianwen` |
| 「计划命令退回 `PACK_PATH=<variant-pack.json>` 占位符」 | 原挂 **L2 命令模板**上 ⇒ 名单清空 ⇒ `runMatrix` 为空 ⇒ **注入后没有任何命令带占位符** | **改挂「永远存在」的预检命令** |
| 「把 longcat 悄悄加进活跃白名单」 | longcat 已获授权 ⇒ 锚失去原义 | 改用**仍未授权**的 `qianwen` |

## 5 · P2 · 离线门禁

```
扩展单测：  # tests 709 / pass 709 / fail 0
eslint：    0 错误
适配器矩阵：Total: 109/125 passed, 2 failed, 14 skipped
构建一致性：node build.js 后 git status chrome-extension/dist/ 零 diff
openspec：  validate --all --strict → 7 passed / 0 failed (7 items)
Python：    test_declared_env_and_gaps 6 passed
全量变异：  === 变异检查（192 条 / 全量）=== ⇒ **191 杀死 / 1 存活**
            （那 1 条 = N59 既有漏洞，已用 git stash 对比证实非本次引入）
```

⚠️ **矩阵那 2 条 failed 不是解冻引入的**：

```
$ git stash push -q -m "unfreeze-longcat-wip"   # 回到解冻前
$ node tests/adapter-matrix/adapter-test-runner.js
  Total: 109/125 passed, 2 failed, 14 skipped      ← 与解冻后**完全相同**
```

⇒ 那 2 条是 **kimi / yiyan 的 `getSendButton()` 契约** = **N59（open）** 的既有问题。

### 5.1 ★ 附带发现：一条变异存活指向 N59（自证循环的**另一面**）

```
✗ runner 不读 fixture 的 data-expect-send-button 声明
  期望「声明站（deepseek）：两种模式都 PASS…」变红
  实际失败：runner 真的调了两个判据，并且真的读了真机快照
```

**根因不是锚写错**（锚的注入方式也修了：原 `replace` 把整个表达式删成 `null;`
⇒ **语法错误** ⇒ 测试文件加载失败 ⇒ 期望的测试「没红」⇒ 被误判成存活）：

- deepseek 的 fixture 声明的是 **`data-expect-send-button="role-button"`**；
- 但 `judgeSendButtonCrossCheck` 在「真机命中且 mock 也命中」时**直接返回 `pass`**
  （`adapter-test-utils.js:458`）⇒ **根本走不到「声明」那套判据**
  ⇒ **声明读取失效对它没有任何影响** ⇒ 变异存活。

⇒ 也就是说：**「真机与 mock 一致」这条捷径，会让「声明有没有被读」完全不可观测** ——
   这正是 N59 说的**自证循环**的**另一面**：
   不只是「选择器命中在自己身上闭环」，还有「三方一致时，声明这条腿是隐形的」。

⚠️ **不在本 change 范围内**（与解冻无关，是 N59 的既有范畴），
   已登记进 N59 与 `tasks.md` §3.7。

★ **已用 `git stash` 对比证实它不是本次引入**：

```
$ git stash push -q -m "verify-n59"        # 回到解冻前
$ MUTATION_TESTFILE=sendbutton-crosscheck.test.mjs node …/mutation-check.mjs
✗ runner 不读 fixture 的 data-expect-send-button 声明
变异存活 1 条——守护有洞：
```

⇒ **解冻前也存活** ⇒ 与解冻无关。

### 5.2 ★ 加了一条守护：变异锚的字段完整性

⚠️ 2026-11-21 实测踩到：改锚时把多行 `why:` 合并，**连带删掉了下一条锚的
`target` 行** ⇒ 全量变异跑到那条时 `m.target` 为 undefined
⇒ `m.target.startsWith(...)` 抛 TypeError
⇒ **整个检查器崩** ⇒ 后面所有锚都没跑 ⇒ **门禁静默失效**。

⇒ 新增 `tests/real-machine/mutation-check.test.mjs`：
逐行扫 ⇒ 遇到 `name:` 就是一条锚的开始 ⇒ 往后收集**与 name 同缩进**的字段
⇒ 必填字段（name / why / target / find / replace / testFile / expectTest）
缺一个即红。

★ 已验证它真能抓到：故意删掉一条锚的 `target` ⇒ 立刻抓出来并点名。

## 6 · P3 · 只读探针（**已完成**）

闸门已放行：

```
$ node -e "import {evaluatePlatformPolicy} from './tests/real-machine/platform-freeze.mjs'; …"
isPlatformActive(longcat): true
policy: {"allowed":true, "active":true, "unfrozenBy":null, "reason":"active"}
```

探针已跑（**未登录 ⇒ 如实无结论**）：

```
点之前: {"url":"https://longcat.chat/","convId":null,"assistantCount":0,"hasNewChatControl":true}
点之后: {"url":"https://longcat.chat/","convId":null,"assistantCount":0,"hasNewChatControl":true}
★ 结论: no-conversation —— 页面上**没有会话** ⇒ 多半是**未登录**
已写: collaboration/results/real-machine-runs/evidence/conv-id-probe-2026-11-21.longcat.json
```

### 6.1 人工登录（2026-11-21 02:03）

用户扫码登录 longcat（走**美团 passport**）。脚本 `login-one-site.mjs`（本次新建）
检测到登录后**正常 `close()`**（不是 kill）⇒ cookie flush 到磁盘。

**磁盘证据**（`readCookieFingerprint`）：

```
longcat.chat :: passport_token_key    createdAt=2026-11-21T02:03:52.048Z  到期 2026-12-21（持久）
longcat.chat :: logan_session_token   createdAt=2026-11-21T02:03:52.361Z  （会话型）
.meituan.com :: token2                createdAt=2026-11-21T02:03:51.879Z  到期 2026-11-28（持久）
.meituan.com :: userId                createdAt=2026-11-21T02:03:51.999Z  到期 2027-05-20（持久）
```

⇒ **登录凭据已落盘**（此前 `longcat.chat` 域**完全不在** cookie 库里）。

⚠️ 顺带修了两个真 bug：
① **顶层常量叫 `URL` 会遮蔽全局 `URL` 构造函数** ⇒ 顶层 `new URL(...)` 抛
   `ReferenceError: Cannot access 'URL' before initialization`
   ⇒ **这个坑我踩了两次**（`conv-id-probe.mjs` / `login-one-site.mjs`）
   ⇒ 已加守护 `tests/real-machine/no-shadow-url-constant.test.mjs`（静态扫源码）。
② 采样必须在**页面已到目标域**时做 ⇒ 否则 `document.cookie` 抛 `SecurityError`
   ⇒ 会被误当成「没登录」。

### 6.2 ★★ 探针结论：`session-changed` —— **D4 坐实**

```
已进入历史会话：「它不是工具，而是能自主决策的“」
点之前: url=https://longcat.chat/c/6947800b-6429-4dec-960c-8135f456b4ce
        convId=6947800b-6429-4dec-960c-8135f456b4ce  assistant=6  message=12
点之后: url=https://longcat.chat/
        convId=null  assistant=0  message=0
★ 结论: session-changed —— URL 从 /c/<uuid> 变成 /
   ⇒ 站点**离开了原会话**，换到了一个**全新的空会话**
   ⇒ 「重置成功」是**真的**（服务端上下文确实换了）
```

⚠️ **探针必须先进入一个已有会话**（2026-11-21 实测）：登录后首页 URL 是 `/`、
无 `/c/<uuid>`、消息数 0 ⇒ **没有可比的对象** ⇒ 探针给不出结论
⇒ 改为「先点一个历史会话（只是切换视图，**不发任何消息**），拿到 `/c/<uuid>`」。

⚠️ **判据也改了**：初版把「点之后没 ID」一律判 `partial`（无结论），
**太保守**。实测表明 **`/c/<uuid>` → `/` 本身就是结论**：
- 「只清 DOM」应该是 **URL 不变**（还在 `/c/<uuid>`）只是消息清零；
- URL 变了 ⇒ 站点确实换了上下文。
⇒ 已补判据 + 补测试（9/9）。

### 6.3 ★★ 归因由此彻底锁定（N56 结清）

**会话边界（`fresh_session: prefer`）在 longcat 上是**真的生效**的** ——
服务端上下文确实换了（新会话、空的）**，
**可 step_8 照样被平台拒答**（723–724s）。

⇒ ⇒ **变量不是「会话上下文」** ⇒ 而**是 fusion 提示词本身**：
   11-11 的隔离实验已证：同一条 2437 字提示词，**新会话 21s 成功**（1481 字），
   而**长会话**里被拒答 ⇒ 现在知道那句「新会话 21s 成功」**不是因为新会话**，
   **而是因为那次是隔离实验**（没有前 7 步的累积负载）。

⇒ ⇒ **真正的解法**：**缩短 fusion 提示词**（或分多次问），
   **不是**加会话边界。

⚠️ 探针**零发送**（只点「新对话」控件 + 只切换历史会话）⇒ 不烧额度。

## 7 · P4 · 收口（**已完成** 2026-11-21 19:50）

- [x] **RESULT 定稿**（含 P3 探针结论 —— 见 §6.3）
- [x] **`known_gaps` 登记 N56 最终结论** —— ① 探针答案「**会变**」＋ 归因锁定
- [x] **N25 补结论**（「命题**已被反证**」），**状态不变**（仍 `closed`）
- [x] **归档 → `openspec validate unfreeze-longcat --archived --strict`**
- [x] **复核主 spec 白名单 Scenario** —— 实测 `ACTIVE_PLATFORM_IDS.length === 7`（已含 longcat）

### 7.1 收口五项的实际证据

| 项 | 证据 | 结论 |
|---|---|---|
| RESULT 定稿 | 本文件 §6.3 | P3 探针结论已进正文 |
| N56 登记 | `known_gaps.json` N56 detail 末节 | ① 服务端会话 ID **确实随重置而变**；② 归因锁定在 fusion 提示词 |
| N25 补结论 | `known_gaps.json` N25 detail 末节 | 从「未获有效检验」升级为「**已被反证**」，status 保持 `closed` |
| 归档校验 | `openspec validate unfreeze-longcat --archived --strict` | `✓ change/2026-11-21-unfreeze-longcat`，**13 passed / 0 failed** |
| 白名单 7 站 | `tests/real-machine/platform-freeze.mjs` → `ACTIVE_PLATFORM_IDS` | **count = 7**（`stepfun / yuanbao / chatglm / yiyan / kimi / deepseek / longcat`） |

### 7.2 ★ 一处刻意「不改」的判定

**N25 拿到反证后，仍然不升级 status。**

理由：N25 原本的关闭理由（「命题未获有效检验 + 目标源退出」）**本身成立**；
今天只是把理由补得更硬（不是「没验」而是「**有反证**」）。
⇒ 若因「有了反证」就改判 `wontfix`，等于**用今天的证据去重写当天的裁定理由**
⇒ 台账的历史应当**追加而不是覆盖**。真正的解法登记在 N56，落点不混。

### 7.3 解冻后的真实状态（一句话）

**longcat 从「冻结站」变为「活跃 7 站之一」，但它的 `step_8` 仍会失败** ——
不是权限问题、不是会话问题，是 **fusion 提示词太长被平台拒答**。
⇒ 见 N56；本次解冻**只授权只读探针范围**，未授权跑 8 步 Pack（见 §1 的「没有授权的事项」）。
