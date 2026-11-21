# active-platform-registry Specification

## Purpose
把真机自动化的平台范围绑定到用户裁定，而不是脚本碰巧能访问到哪些站：活跃白名单只有一个代码事实源，平台退出目标源不等于删除生产支持；未经有效检验的命题不得写成已解决，现场判断与磁盘证据必须分层陈述，避免把一次「没跑到生效点」误记成「边界无效」。

## Requirements

### Requirement: 活跃真机白名单由用户裁定并落在代码里

活跃白名单 SHALL 是唯一事实源 `ACTIVE_PLATFORM_IDS`，并在用户改判时同步更新。
被移出的站点 SHALL NOT 被真机驱动默认打开、预检或发包；其生产 adapter
MUST NOT 因此被删除（生产支持与真机白名单是两件事）。

#### Scenario: 用 stepfun 替换 qianwen

- **WHEN** 白名单中的 qianwen 被 stepfun 替换
- **THEN** `PLATFORM=qianwen` 默认被冻结闸门拒绝
- **AND** `PLATFORM=stepfun` 默认放行且回执 `unfrozenBy=null`
- **AND** qianwen adapter 仍能通过平台注册一致性测试

### Requirement: 新平台先有登录事实再登记

新平台 SHALL 先由真人完成登录并留下可复核的账号信号，再登记进生产与测试注册表。
仅凭「页面有输入框」MUST NOT 判定为已登录；游客态首页误判 SHALL 被记录并更正，
不得静默删掉假阳性证据。

#### Scenario: stepfun 游客态假阳性

- **WHEN** 未登录的 stepfun 首页出现输入框
- **THEN** 只靠 composer 的登录判定 MUST NOT 作为登记依据
- **AND** 真人确认标记与账号信号出现后，才写入登录证据

#### Scenario: 登录由真人完成

- **WHEN** 脚本打开 stepfun 等待真人登录
- **THEN** 脚本 SHALL NOT 点击发送、导入 Pack 或绕过验证码
- **AND** 登录态证据 SHALL 记录 profile 路径与采样时间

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

### Requirement: 未获有效检验的命题不得写成已解决

当 A/B 对照因实验对象在自变量生效之前就失败而无法检验命题时，
结果报告 SHALL 把它记为「未获有效检验」，MUST NOT 记为「边界无效」的实测结论，
更 MUST NOT 记为「命题成立/问题已解」。关闭缺口时 SHALL 同时写明关闭理由与目标源状态变化。

#### Scenario: step_5 撞墙早于 step_8 边界生效点

- **WHEN** A/B 两轮都在 `step_5_boundary` Response timeout 且 `sessionResets=[]`
- **AND** `fresh_session` 只声明在 `step_8_output`
- **THEN** 报告 SHALL 记 `packCompleted=FAIL` / `resetActuallyHappened=FAIL（无机会）`
- **AND** verdict 记为「命题未获支持 / 未获有效检验」，不得写「边界试过无效」
- **AND** 缺口关闭理由 SHALL 含「目标源退出」或「命题失去观察对象」

### Requirement: 现场判断与磁盘证据分层陈述

结果报告 SHALL 区分「回执里有信号的实测结论」与「用户现场判断的产品裁定」；
现场判断可作为目标源取舍依据，但 MUST NOT 写成实测证实的平台行为。

#### Scenario: 反自动化判断无回执信号

- **WHEN** 用户判断某站防范自动化严格，而 A/B 回执只有 Response timeout、
  没有验证码 / WAF / 风控拦截信号
- **THEN** 报告 SHALL 把反自动化标为「用户现场判断 / 产品裁定依据」
- **AND** 磁盘可证部分只写 Response timeout 与撞墙位漂移现象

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

### Requirement: 解冻的测试改判只能换样例，不能删断言

白名单变更会让绑定 deepseek 的既有断言变红。这些断言 SHALL 改换成仍在冻结集里的站，
MUST NOT 通过删除断言、放宽为恒真、或把它们改成「按新常量推导后必然成立」来消红。
`AB_PLATFORMS` 推导式只适用于**轮数与命令数**这类随实验设计变化的量。

#### Scenario: 4 条冻结站样例断言

- **WHEN** deepseek 移出冻结集、`tests/platform-freeze.test.mjs` 出现 4 条红
- **THEN** `:30` 的白名单计数断言更新为新站数，断言本身保留
- **AND** `:40` / `:139` / `:155` 的「冻结站样例」换成仍在冻结集里的站
- **AND** 变异锚里绑定旧常量值的 `find` 串同步改写
- **AND** 改后若这 4 条断言被整体删除，变异检查 MUST NOT 被当作验收通过

### Requirement: 反自动化空白必须按跨站口径陈述

解冻报告 MUST NOT 声称反自动化维度已验证，或暗示它是某个站特有的问题。
已知阳性样本（L1 的 6 条 `bot_check`）全部来自 chatgpt / claude 两个非活跃站；
**当轮的活跃站**与被解冻站一样没有基线。`captchaBypass: false` 是行为声明而非阴性观测，
MUST NOT 被写成「没有遇到验证码」。

#### Scenario: 交付说明里的反自动化段落

- **WHEN** 解冻 RESULT 或交付摘要描述验证范围
- **THEN** 该段落 MUST 写清反自动化不在本次范围，且**当轮的活跃站**同样没有基线
- **AND** MUST NOT 出现「反自动化已验过」「无验证码即无风控」或等价措辞
- **AND** MUST 引用 `known_gaps.json` 的 N61

#### Scenario: 活跃站数量不得写死在这条要求里

- **WHEN** 某站被解冻 ⇒ 活跃站数量变化
- **THEN** 本要求 MUST NOT 写死具体数字（如「5 个活跃站」）
- **AND** MUST 用「当轮的活跃站」这类**自动推导**的措辞
- **AND** 理由：写死数字 ⇒ 每解冻一站就要改 spec ⇒ 迟早漏改 ⇒ 文档与代码打架
  （2026-11-21 解冻 longcat 时实测发现：deepseek 那次写的是「5 个活跃站」，
  longcat 解冻后已变成 7 个）

### Requirement: 历史计划工件只读留档

由 `session-wall-ab.mjs` 产出的计划与变体 Pack 文件名只带日期。同一天重跑
MUST NOT 覆盖已有且内容不同的工件；任一目标要被覆盖时，全部目标 MUST 不被写入，
并以非零退出码退出。显式放行 `FORCE_OVERWRITE=1` 才能覆盖。

#### Scenario: 重跑撞上已有工件

- **WHEN** 计划或任一变体包路径已存在内容不同的文件，且未给 `FORCE_OVERWRITE=1`
- **THEN** 脚本 MUST 退出码 2 并点名被挡下的目标
- **AND** 所有目标文件 MUST 保持原样（含 mtime）
- **AND** 两份历史计划 `session-wall-ab-plan-2026-11-11/11-18.json` MUST NOT 被当作待执行计划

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
