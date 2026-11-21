# Implementation Tasks

> 凡勾选者必须附**实测证据（命令 + 关键输出）**，不写「已完成」了事。
> **本 change 的 P1–P3 前置条件是用户裁定原文（点名平台 + 允许范围 + 时间）。**
> 本 change 提案通过只表示「准备好待批」，不表示解冻生效。

## Phase 0 · 立项

- [x] 0.1 产出 proposal / spec delta / tasks，`openspec validate unfreeze-longcat --strict` 零错误
- [x] 0.2 把「授权范围 = 只读探针、零发送」落成 spec 要求
      （`### Requirement: 解冻范围窄时，白名单变更不得放大成真实发送`）
- [x] 0.3 记录未解冻基线：单测 **708** / 变异（`platform-freeze` 局部 **7**）/ 台账 **76 条**
- [x] 0.4 PLAN 落档：`collaboration/results/PLAN-UNFREEZE-LONGCAT-2026-11-21.md`
      （含影响面实测：基线 708/708 ⇒ 只改 3 个常量 ⇒ **净增 7 条红**）

## Phase 1 · 用户裁定原文

- [x] 1.1 用户裁定原文落档：点名 longcat + 允许范围（**只跑只读探针**）+ 时间（2026-11-21）
      → `collaboration/results/RESULT-UNFREEZE-LONGCAT-2026-11-21.md` §1
- [x] 1.2 明确**未授权**的事项逐项写清（不跑 8 步 Pack / 不跑 A/B / 不删 adapter /
      不改 N25 状态 / 不覆盖历史计划工件 / 不绕验证码、不替真人登录）
- [x] 1.3 解冻**前**修掉一个「名单空了测试假绿」的真缺陷
      （`platform-freeze.test.mjs` 遍历冻结名单 ⇒ 名单变空 ⇒ 循环体不执行 ⇒
      变异「冻结平台不再被硬闸门拒绝（默认放行）」**存活** ⇒ 守护有洞且**不报错**）。
      补一条**不依赖名单**的断言（点名 `gemini`）
      → 提交 `fe78558`；副本复验 **7/7 变异被杀**

## Phase 2 · 常量与门禁同步

- [x] 2.1 `AB_PLATFORMS` → `[]`（A/B 退役）→ `FROZEN_AB_PLATFORMS` → `[]`
      → `ACTIVE_PLATFORM_IDS` 加 longcat → **7 站**（**顺序反了会红**，这是要的效果）
- [x] 2.2 `tests/platform-freeze.test.mjs` 的 **6 条红**实测定位并改样例（**不删断言**）
      —— 样例统一换成 `qianwen`（仍在冻结/不碰名单）；
      另**补一条正向断言**钉住「longcat 真活跃且 `unfrozenBy=null`」。改后 16/16 绿
- [x] 2.3 `tests/session-wall-ab.test.mjs` 的 **1 条红**（A/B 变体没地方配）
      —— 拆成两条：① 「A/B 两变体不许共用一个文件」改成**不依赖名单**的断言
      （直接问 `variantPackPath`）；② 名单为空时**显式**断言「零命令」。
      另把「不许出现 <...> 占位符」改成**扫全部命令** + **独立验变体路径**
      （原写法只扫 L2 命令 ⇒ 名单清空后扫不到 ⇒ 变异存活）。改后 21/21 绿
- [x] 2.4 `mutation-check.mjs` 里绑定 `AB_PLATFORMS = ["longcat"]` 的锚**换锚**
      —— 改成往**空名单**里塞 `qianwen`（仍能验「不许拿活跃站当实验对象」）
- [x] 2.5 变异锚「把 longcat 悄悄加进活跃白名单」的描述同步
      （解冻后 longcat **已获授权**，原锚失去原义）
- [x] 2.6 ★ `tests/real-machine/frozen-platform-guard.test.mjs` 的
      「闸门对冻结站确实抛错（longcat / gemini）」→ 换成 **qianwen / gemini**
      （第 7 条红，副本预估时漏算 —— 它在 `frozen-platform-guard.test.mjs`，
      不在 `platform-freeze.test.mjs`）

## Phase 3 · 离线门禁

- [x] 3.1 前置断言全绿，基线数字不倒退（单测 **708/708**）
- [x] 3.2 `node build.js` 后 `git status chrome-extension/dist/` **零 diff** ⇒ 源码与产物一致
- [x] 3.3 `openspec validate --all --strict` → **7 passed / 0 failed**
- [x] 3.4 Python 门禁（`test_declared_env_and_gaps` 6/6）
- [x] 3.5 适配器矩阵 **109/125 passed, 2 failed, 14 skipped**
      ⇒ 那 2 条 failed 是 **kimi / yiyan 的 `getSendButton()` 契约** = **N59（open）** 的既有问题
      ⇒ **用 `git stash` 对比确认：解冻前也是 109/125、2 failed** ⇒ **不是解冻引入的**
- [x] 3.6 全量变异：**192 条 → 191 杀死 / 1 存活**
      （需 `CODEBUDDY_SAFE_DELETE_ENABLED=0` —— 沙箱 safe-delete shim 会拦删除
      214 文件的 `.mutation-tmp`，**这不是锚存活**，deepseek 那次也遇到过）
      ⇒ 那 1 条存活 = **N59 的既有漏洞**（§3.7），
      **已用 `git stash` 对比证实解冻前也存活** ⇒ **不是本次引入**
- [x] 3.7 ⚠️ **变异存活 1 条属 N59 既有范畴**（不是解冻引入）：
      ⚠️ 本条**不是「修好了」**，是「**归因 + 登记 + 移交**」——
      该变异（`runner 不读 fixture 的 data-expect-send-button 声明`）在本次 change 里
      **只做了归因与登记**，**没有修**（修它属于 N59 的范畴，不在解冻范围内）。
      ⇒ 已写进 `known_gaps.json` 的 N59（新增「自证循环的另一面」段）
      ⇒ 判据：`git stash` 对比证实**解冻前也存活** ⇒ 不是本次引入。
      ⇒ 「全量变异 0 存活」这条门禁**在本 change 内无法达成**，
        原因是**一个已登记的既有漏洞**，不是本次解冻的产物 —— 如实写明，不粉饰：
      「runner 不读 fixture 的 data-expect-send-button 声明」
      ⇒ 根因是 `judgeSendButtonCrossCheck` 在「真机与 mock 一致」时**直接返回 `pass`**
      ⇒ **根本走不到「声明」判据** ⇒ 声明读取失效对它没有影响
      ⇒ 这正是 N59 说的**自证循环的另一面**（「三方一致」让「声明有没有被读」不可观测）
      ⇒ **不在本 change 范围**（解冻无关），已登记进 N59

## Phase 4 · 只读探针（**已完成**）

- [x] 4.1 **人工登录 longcat 一次**（用户 2026-11-21 02:03 扫码，走**美团 passport**）
      ⇒ 新建 `tests/real-machine/login-one-site.mjs`（开页面 → 等登录 → **正常 close()**
      让 cookie flush 到磁盘；**不是 kill**，kill 会让扫码白扫）
      ⇒ 磁盘证据：`longcat.chat::passport_token_key`（持久）/
      `logan_session_token`（会话型）/ `.meituan.com::token2`（一周）/`userId`（一年）
- [x] 4.2 跑 `node tests/real-machine/conv-id-probe.mjs --platform=longcat`
      ⇒ 落盘 `conv-id-probe-2026-11-21.longcat.json`
- [x] 4.3 ★ 结论 = **`session-changed`**：
      ```
      点之前: url=/c/6947800b-6429-4dec-960c-8135f456b4ce  assistant=6  message=12
      点之后: url=/                                    assistant=0  message=0
      ⇒ 站点**离开了原会话**，换到了一个**全新的空会话**
      ⇒ 「重置成功」是**真的**（服务端上下文确实换了）
      ```
      ⇒ ★★ **D4 坐实** ⇒ **会话边界确实生效，但它不是解药**
- [x] 4.4 **发送次数 = 0** 的核验（探针只点「新对话」控件 + 只切换历史会话）

## Phase 5 · 收口

- [x] 5.1 RESULT 报告（含裁定原文、实测数字、探针结论）
      → `collaboration/results/RESULT-UNFREEZE-LONGCAT-2026-11-21.md`
- [x] 5.2 `known_gaps` 登记 N56 的最终结论 ⇒ **N56 已结清（closed）**
      （归因完成 + 缺陷已修 + A/B 退役 + 解冻完成）
- [x] 5.3 N25 补结论（「命题已有反证」），**状态不变**（仍 closed）
- [x] 5.4 归档 → `openspec validate unfreeze-longcat --archived --strict` 零错误
- [x] 5.5 复核主 spec 的白名单 Scenario 已是 7 站

## 实测证据

### P0 · 工件与校验

```
$ ls openspec/changes/unfreeze-longcat/
proposal.md  tasks.md  specs/
$ openspec validate unfreeze-longcat --strict
Change 'unfreeze-longcat' is valid
（exit 0）
```

### P0 · 未解冻基线（2026-11-21 实测，非推测）

```
扩展单测：  # tests 708 / pass 708 / fail 0
eslint：    0 错误
openspec：  validate --specs --strict → 6 passed, 0 failed (6 items)
台账：      76 gaps — 72 closed / 3 open / 1 wontfix
```

### P0 · 影响面（副本实测，`/tmp/longcat-dryrun`，工作区一字节未动）

```
基线（未改）      708 passed / 0 failed
只改 3 个常量后   701 passed / 7 failed     ← 净增 7 条红
```

7 条红逐条：

```
241 白名单恰好是 6 个活跃站：deepseek 已解冻，longcat / qianwen 仍不碰
245 只有 ALLOW_FROZEN=1 才放行仍冻结的平台，并在回执里留痕
247 候选集里混进一个冻结站，整个预检都拒绝，不许跳过继续
252 N35 回归：预检 + 真的解冻过，仍不许打（这条才守住 precheck 分支）
254 真正解冻过 ⇒ 打，且靠 unfrozenBy 而非 active 判定
337 闸门对冻结站确实抛错（longcat / gemini）
630 每条 L2 命令的 PACK_PATH 指向真实绝对路径，且 A/B 各用各的文件
```

### P1 · 「名单空了测试假绿」的实测（解冻前修）

```
副本（3 个常量已改，未修测试）：
  MUTATION_TESTFILE=platform-freeze.test.mjs node tests/real-machine/mutation-check.mjs
  变异存活 1 条——守护有洞：
    - 冻结平台不再被硬闸门拒绝（默认放行）

副本（3 个常量已改 + 补不依赖名单的断言）：
  全部 7 条变异都被杀死。
```

根因（`tests/platform-freeze.test.mjs`）：

```js
for (const id of FROZEN_AB_PLATFORMS) {   // ← 遍历冻结名单
  assert.throws(() => assertPlatformAllowed(id), /已冻结/);
}
```

⇒ 名单为空时**循环体一次都不执行 ⇒ 测试假绿**
⇒ 而它正是该变异的**唯一指望** ⇒ 变异存活 ⇒ **守护有洞且不报错**
⇒ **这正是 deepseek 解冻那次的同款坑**（当时漏了）。
