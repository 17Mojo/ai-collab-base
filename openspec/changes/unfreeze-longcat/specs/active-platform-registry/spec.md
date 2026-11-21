## ADDED Requirements

### Requirement: 解冻必须来自用户裁定原文，提案本身不构成授权

`openspec` change 提案 SHALL 只表达「拟做什么」，不得被当作解冻授权。在用户给出
点名平台与允许范围的裁定原文之前，longcat MUST NOT 进入 `ACTIVE_PLATFORM_IDS`，
真机驱动 MUST NOT 带 `ALLOW_FROZEN=1` 放行它，实施任务 MUST 保持未完成状态。

#### Scenario: 只有提案、没有裁定原文

- **WHEN** `unfreeze-longcat` 提案已立项并通过 `--strict` 校验，但用户裁定原文尚未落档
- **THEN** 唯一事实源 `ACTIVE_PLATFORM_IDS` MUST NOT 含 longcat
- **AND** `PLATFORM=longcat` MUST 被冻结闸门默认拒绝
- **AND** 本 change 的 P1–P4 任务 MUST 全部未勾选

#### Scenario: 裁定原文落档后

- **WHEN** 用户裁定原文（点名 longcat + 允许范围 + 时间）已落档为证据
- **THEN** 白名单常量才允许变更
- **AND** 真机命令 MUST NOT 带 `ALLOW_FROZEN=1`

### Requirement: 解冻范围窄时，白名单变更不得放大成真实发送

本次 longcat 解冻的授权范围是**只读探针**。白名单变更 SHALL 只让**只读探针**
能连上站，MUST NOT 被用来跑 8 步 Pack 或 A/B 对照（两者都已知会失败：
前者 step_8 撞墙已坐实，后者的命题已有反证）。

#### Scenario: 解冻后只跑只读探针

- **WHEN** longcat 已进入 `ACTIVE_PLATFORM_IDS`
- **THEN** 本次真机动作 SHALL 只包含 `conv-id-probe.mjs`（只点「新对话」控件）
- **AND** 本次真机**发送次数 MUST 为 0**
- **AND** 工件里 MUST NOT 出现任何 Pack 发送记录

#### Scenario: 只读探针的无结论也是有效产出

- **WHEN** 探针因未登录或没有会话而读不到会话 ID
- **THEN** 回执 MUST 写 `verdict: "no-conversation"` 并说明「给不出结论」
- **AND** MUST NOT 把「会话 ID 没变」当成「证实站点只清了 DOM」

### Requirement: 测试改判只能换样例，不能删断言；名单遍历型断言必须另有不依赖名单的锚

白名单变更会让绑定 longcat 的既有断言变红。这些断言 SHALL 改换成仍在冻结集里的站，
MUST NOT 通过删除断言、放宽为恒真、或把它们改成「按新常量推导后必然成立」来消红。

⚠️ **额外约束**：任何**遍历冻结名单**来断言「每个都该被拒」的测试，
在名单变空时**循环体一次都不执行 ⇒ 测试假绿**
⇒ SHALL 另有一条**不依赖名单**的断言（点名一个永不在活跃名单里的站），
否则「闸门恒放行」这类变异会**存活**且**不报错**。

#### Scenario: 冻结站样例断言改样例

- **WHEN** longcat 移出冻结集、`tests/platform-freeze.test.mjs` 出现红
- **THEN** 白名单计数断言更新为新站数，断言本身保留
- **AND** 冻结站样例换成仍在冻结集里的站（如 `gemini`）
- **AND** 「冻结站默认被硬闸门拒绝」SHALL 同时有一条**点名式**断言
  （不依赖名单遍历）
- **AND** 变异锚里绑定旧常量值的 `find` 串同步改写

#### Scenario: 解冻前先修掉名单遍历型假绿

- **WHEN** 解冻会让 `FROZEN_AB_PLATFORMS` 变空
- **THEN** SHALL 在解冻**之前**补上不依赖名单的断言
- **AND** 副本实测 SHALL 证明「冻结平台不再被硬闸门拒绝（默认放行）」这条变异**被杀死**

### Requirement: 已有反证的命题退役，但不篡改历史结论

A/B 命题在取得**反证**（而非「没验成」）之后 SHALL 退役：实验对象集合清空，
但历史回执、历史计划工件与 `known_gaps` 里 N25 的 closed 口径 MUST 保持原样，
只允许**补充**结论。

#### Scenario: A/B 命题有反证后退役

- **WHEN** `ab4-with-boundary` 已证明「会话重置成功却仍失败」（重置 6→0、307ms；仍 724.3s）
- **THEN** `AB_PLATFORMS` 与 `FROZEN_AB_PLATFORMS` 都清空，A/B 计划随之退役
- **AND** N25 的 closed 状态 MUST NOT 被改写，只补「命题已有反证」
- **AND** `session-wall-ab.test.mjs` 里「实验对象只能来自 `AB_PLATFORMS`」的结构性守护 MUST 保留
- **AND** 两份历史计划工件 `session-wall-ab-plan-2026-11-11/11-18.json` MUST NOT 被覆盖

## MODIFIED Requirements

### Requirement: 目标源退出是治理定性，不等于删除平台支持

平台被裁定退出目标源时，系统 SHALL 把该裁定记录在结果报告与缺口台账中，并保留其生产
adapter；MUST NOT 为了表达「退出」而删除 adapter 或削弱闸门。退出当时的白名单冻结状态
SHALL 被记成历史事实；若用户后续另行给出解冻裁定，白名单 SHALL 按新裁定同步更新，
且新裁定 MUST NOT 被写成对旧裁定事实的篡改——两次裁定及其时间都要能从磁盘复核。

#### Scenario: deepseek / longcat 退出目标源

- **WHEN** 用户裁定 deepseek / longcat 不适合作为目标网络源
- **THEN** **当时**的 `ACTIVE_PLATFORM_IDS` 是不含这两站的 5 站白名单，闸门默认拒绝它们
- **AND** 结果报告与 `known_gaps.json` 记录退出理由与裁定人
- **AND** 两站生产 adapter 仍保留，平台注册一致性测试不删站

#### Scenario: 2026-11-19 用户另行解冻 deepseek

- **WHEN** 用户在退出裁定之后另行授权 deepseek 做真机回归（点名平台 + 范围 + 时间）
- **THEN** `ACTIVE_PLATFORM_IDS` 加入 deepseek，`FROZEN_AB_PLATFORMS` 移除它
- **AND** 原退出裁定仍留在 N25 与 `RESULT-N25-AB-2026-11-18.md` 中，不被改写
- **AND** longcat 仍冻结，不因 deepseek 解冻而跟着放行
- **AND** 解冻后的回执 `active === true && unfrozenBy === null`

#### Scenario: 2026-11-21 用户另行解冻 longcat（只读探针范围）

- **WHEN** 用户在退出裁定之后另行授权 longcat 做**只读探针**（点名平台 + 范围 + 时间）
- **THEN** `ACTIVE_PLATFORM_IDS` 加入 longcat，`FROZEN_AB_PLATFORMS` 与 `AB_PLATFORMS` 移除它
- **AND** 原退出裁定仍留在 N25 与 `RESULT-N25-AB-2026-11-18.md` 中，不被改写
- **AND** deepseek 不因 longcat 解冻而改变任何状态
- **AND** 本次授权**不含** 8 步 Pack 与 A/B ⇒ 白名单变更 MUST NOT 被放大成真实发送
