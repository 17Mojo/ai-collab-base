# RESULT — LongCat 解冻执行（2026-11-21）

> **状态：P0–P2 完成，P3（只读探针）待人扫码登录，P4 收口待做。**
>
> 本文件是**执行记录**（不是提案）。提案见
> `openspec/changes/unfreeze-longcat/proposal.md`；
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

## 6 · P3 · 只读探针（**待人扫码登录**）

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

⇒ **待人登录一次**后再跑，结论三选一：

| 结论 | 含义 |
|---|---|
| `session-changed` | 站点**换了服务端会话** ⇒ 「重置成功」是真的，失败另有原因 |
| `dom-only` | 站点**只清了 DOM** ⇒ 「重置成功」是**假阳性** ⇒ 会话边界对 longcat 无效 ⇒ 真正的解法是缩短 fusion 提示词 |
| `no-conversation` | 还是没会话 ⇒ 如实记，**不猜** |

⚠️ 探针**零发送**（只点「新对话」控件）⇒ 不烧额度。

## 7 · P4 · 收口（**待做**）

- [ ] RESULT 定稿（含 P3 探针结论）
- [ ] `known_gaps` 登记 N56 的最终结论
- [ ] N25 补结论（「命题已有反证」），**状态不变**
- [ ] 归档 → `openspec validate unfreeze-longcat --archived --strict`
- [ ] 复核主 spec 的白名单 Scenario 已是 7 站
