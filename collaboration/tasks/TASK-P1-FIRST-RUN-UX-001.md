---
task_id: TASK-P1-FIRST-RUN-UX-001
change_id: bugfix/no-spec
status: pending
priority: P1
assignee: claude_code
assignee_role: AGENT_EXEC
reviewer: codearts_agent
primary_skill: api-test-pro
support_skills:
  - testing
  - documentation
created_at: 2026-12-21T23:45:00+08:00
session_id: mvs_9c819e7c79fe4ba19ca6f1ebe70f80f8
model_id: MiniMax-M3.1-Flash
acceptance_commands:
  - "cd chrome-extension && node --test tests/delivery-consistency.test.mjs"
  - "cd chrome-extension && node --test tests/popup-status-signal.test.mjs"
  - "cd chrome-extension && node --test tests/popup-output-order.test.mjs"
  - "cd chrome-extension && node --test tests/run-history.test.mjs"
  - "python3 scripts/verify_task_file_contracts.py"
  - "python3 scripts/scan_secrets_pii.py --workspace ."
# 修复尚未实施 ⇒ 本工单没有结果文件（结果文件只在终态任务上产出）。
# 归档侧的产出见 collaboration/results/RESULT-EXTERNAL-USER-TRIAL-RECORD-2026-12-21.md（属 TASK-P1-EXTERNAL-TRIAL-RECORD-001）。
---

# TASK-P1-FIRST-RUN-UX-001：第一个外部试用者反馈的 3 条产品问题

> 来源：**2026-12-21 首个外部试用者的回信反馈表**。
> 完整记录：[`collaboration/results/external-user/EXTERNAL-USER-2026-12-21.md`](../results/external-user/EXTERNAL-USER-2026-12-21.md)
>
> 按 [`collaboration/results/external-user/README.md`](../results/external-user/README.md) §3.3 的规矩：**记录里暴露的产品缺陷另开工单，不在记录里直接改代码。** 本工单只写清问题、证据、修法方向与验收口径，**未实施任何代码改动**。

## 一、要解决什么

### 1. 常驻提示被误读为报错（试用者原话，已确认）

> 「弹窗里固定显示的『请先打开一个受支持的 AI 站点』容易误以为报错」

对应实现：`chrome-extension/public/popup.html:460` 的**常驻**说明段（`#pack-run-hint`，class `action-hint`）：

```html
<p class="action-hint" id="pack-run-hint" data-testid="pack-run-hint">AI 步骤会把提示词发到<b>当前标签页</b>：请先打开一个受支持的 AI 站点（如腾讯元宝 / 智谱清言 / 文心一言 / DeepSeek / Duck.ai 等），再从那个页面上运行。</p>
```

它**无条件常驻在「运行 Pack」按钮上方**，与错误提示同屏 ⇒ 试用者第一眼读成「报错了/不支持」。
试用者在反馈表 §5 里自己也点明了这一点：「弹窗里『请先打开一个受支持的 AI 站点』是固定提示不是报错」——**说明书解释得了，但产品本身没让他一眼看懂**。

### 2. 导出 JSON 的入口不顺手（试用者原话，已确认）

> 「导出要赶在关弹窗前点，关了要去设置页执行历史里找，稍不顺手」

即：产出区的「导出 JSON」按钮**只在 popup 活着时存在**；popup 一关，实时产出就看不到，只剩设置页「执行历史」里的入口。

### 3. 导出的 `ai_reply` 与试用者描述的 AI 回复不是同一条（**待核实**）

| 来源 | 内容 |
|---|---|
| 试用者反馈表 §2 步骤 4 原文 | AI 回复「**你好，Prompt Pack 冒烟自检通过。**」（他写明产出为「AI 回复（22 字）」） |
| 他回传的 `pack-output-external-user-smoke-20261221-1107.json` | `"ai_reply": "《冒烟自检》Prompt Pack，外部试用者的冒烟自检。"` |

导出里的 `ai_reply` 是**另一句话**，而且长得很像**Pack 的名字 + 描述**（`pack_name` = 「冒烟自检（外部试用）」、`pack_id` = `external-user-smoke`）⇒ 两种可能：

- **H1（导出取错节点）**：导出抓到的不是「本步骤最后一次 AI 回复」，而是某个 Pack 元信息/首条回复 ⇒ **导出内容不可信**；
- **H2（试用者记的是预期句）**：他写的是提示词里要求的那句，而不是实际收到的。

**在 H1/H2 分清之前，「F 类一次成功」只能按 `external-user/README.md` §2 的口径记为「待核实的异常」**，不能升级为「链路已验证」。

## 二、为什么 L1 / L2 测不出来

| 现象 | 为什么自动测试全绿 |
|---|---|
| 常驻提示被当报错 | 自动断言查的是「文案在不在、点了会不会报错」，**从不查「人会不会把它读成报错」**——这属于产品面，不是代码与站点 DOM 的契约 |
| 导出入口不顺手 | 导出按钮**一直都在**，自动测试只需断言「按钮存在」就绿；**可达性**（关掉弹窗后还在不在）是流程问题，不是元素存在性问题 |
| `ai_reply` 取值 | 导出测试跑的是**固定 fixture**（回复内容写死），**只有真人真站的一次性交互**才会暴露「抓到的不是回复」 |

这正是 `external-user/README.md` §1 那张表的含义：真机回归证明「**我们的代码**在真实站点上还成立吗」，外部试用证明「**产品**对**没参与开发的人**成立吗」。本次是后者给出了信号。

## 三、修法方向（待实施，不在本工单提交）

### 3.1 提示分层：把「常驻说明」变成「按需错误态」

- 当前标签页**不是**受支持 AI 站点 ⇒ 才显示提示文案（并说明怎么改）；当前标签页**是** ⇒ 不显示，或收进一个小入口。
- 文案必须保留至少一个具体站点名（`tests/popup-status-signal.test.mjs:228` 要求）。
- ⚠️ **改文案会连带两处已钉死的测试**：`tests/delivery-consistency.test.mjs:44-47` 用 `GOOD_HINT` / `OLD_HINT` 逐字比对该段 HTML；`tests/popup-status-signal.test.mjs` 校验提示文本。**改代码时必须同步改这两处**，否则守护会以「文案漂移」红掉（这是守护该有的行为，不是要绕过的障碍）。

### 3.2 导出入口常驻

- 产出区在**执行结束后**即给出稳定的「导出 JSON」入口，且在 popup 关闭时明确提示「产出已存到执行历史，可随时导出」；执行历史页给同款入口（当前已有，需确认文案与位置可发现）。

### 3.3 `ai_reply` 取值核实

- 在匿名 Duck.ai 上复跑一次冒烟自检，比对**页面上肉眼看到的回复**与**导出 JSON 里的 `ai_reply`**；
- 若确为 H1：改为抓「本步骤最后一次 AI 回复」，并加一条测试——fixture 里放两条不同回复，断言导出取的是**后一条**（这类「取最后一条」的断言必须用**两条不同内容**的 fixture，否则照样绿）。

## 四、待办 A（依赖项，不在本仓）

**邮箱工作台插件缺「把附件导出到本地文件」的入口** ⇒ 外部试用者回传的截图 / 导出 JSON 只能以 base64 形式经模型上下文搬运，逐字转写必然出错（实测每 4000 字符必有 1 处错误）⇒ 截图无法按仓库惯例入库。详见
[`EXTERNAL-USER-2026-12-21.md`](../results/external-user/EXTERNAL-USER-2026-12-21.md) §7.3。

## 五、验收

见 frontmatter 的 `acceptance_commands`。必须**逐字**可跑并通过；其中前四条是本次改动会碰到的守护测试。

**额外人工验收（不可由自动测试代替）**：由**没参与开发的人**在**匿名 Duck.ai** 上跑一次冒烟自检，然后回答两个问题：

1. 弹窗打开时，你会不会以为「请先打开一个受支持的 AI 站点」是报错？
2. 跑完关掉弹窗后，你还找得到导出 JSON 吗？

两条都答「不会 / 找得到」才算修好。

## 六、回滚

回退 `chrome-extension/public/popup.html` 与 `chrome-extension/public/popup.js`（若改动产出区与提示层）即可；
`tests/delivery-consistency.test.mjs` 的 `GOOD_HINT` 需与回退后的文案一起回退，两者必须成对。
