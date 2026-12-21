---
task_id: TASK-P1-EXTERNAL-TRIAL-RECORD-001
change_id: bugfix/no-spec
status: completed
priority: P1
assignee: claude_code
assignee_role: AGENT_EXEC
reviewer: codearts_agent
primary_skill: api-test-pro
support_skills:
  - testing
  - documentation
created_at: 2026-12-21T23:35:00+08:00
session_id: mvs_9c819e7c79fe4ba19ca6f1ebe70f80f8
model_id: MiniMax-M3.1-Flash
acceptance_commands:
  - "python3 scripts/verify_task_file_contracts.py"
  - "python3 scripts/scan_secrets_pii.py --workspace ."
  - "python3 -m ai_collab.cli tasks check-result --file collaboration/results/RESULT-EXTERNAL-USER-TRIAL-RECORD-2026-12-21.md"
result_file: collaboration/results/RESULT-EXTERNAL-USER-TRIAL-RECORD-2026-12-21.md
---

# TASK-P1-EXTERNAL-TRIAL-RECORD-001：把首个外部试用者的回信落成仓库记录

> 事项：W-D2 外部试用者交付（扩展线）
> 依据：`collaboration/results/external-user/README.md` §3「写完之后」三条
> 结果：[`collaboration/results/RESULT-EXTERNAL-USER-TRIAL-RECORD-2026-12-21.md`](../results/RESULT-EXTERNAL-USER-TRIAL-RECORD-2026-12-21.md)

## 一、要解决什么

外部试用者于 2026-12-21 14:27 回信，反馈表原文此前**只核过附件清单**（文件名 / 字节数 / sha256），**从未读过内容** ⇒ 「第一次外部用户试用」这件事在仓库里**没有记录**，而这正是 `external-user/README.md` 存在的理由。

## 二、做了什么

1. 取回并逐字还原反馈表（3368 字节，sha256 `965be9b3…` 与插件报告一致）；
2. 落成试用记录 `collaboration/results/external-user/EXTERNAL-USER-2026-12-21.md`（§1～§6 试用者原话，§7 主持人核对）；
3. 在 `docs/REAL_MACHINE_REGRESSION.md` §6.2 缺口 #5 附上记录路径，并**写明缺口仍未关闭**及三条理由；
4. 把记录里暴露的产品缺陷**另开工单** `TASK-P1-FIRST-RUN-UX-001`（`status: pending`），**未改任何产品代码**。

## 三、边界（写进记录，避免被当成「链路已验证」）

- 测的是 **12-20 包**；**12-21 / 12-21b 两版扩展从未被人验证**；
- 覆盖的是**匿名 Duck.ai 的顺畅路径**，未触达登录墙、隐私提示、同意类浮层；
- 完成判定按目录 README §2 口径**成立且已核实**（试用者原话 + 他回传的导出 JSON 原件逐字一致），但**仍记为「待核实的异常」**——待核实的是**推广范围**，不是这次结果本身。
  - **2026-12-22 更正**：上一版此处写的是「导出 JSON 的 `ai_reply` 与试用者描述的 AI 回复不一致，见 `TASK-P1-FIRST-RUN-UX-001` 第 3 条」，该依据**已证伪**（第 3 条已关闭：导出原件 329 字节 / sha256 `529b5274…`，`ai_reply` 逐字就是「你好，Prompt Pack 冒烟自检通过。」，与试用者描述一致；此前记录的是转写讹误）。未关闭的理由改为**覆盖范围**：我方整条链路未在真机上跑通、缺口 #5 未闭合、12-21 与 12-21b 无人验证。

## 四、验收

见 frontmatter 的 `acceptance_commands`（契约校验 / PII 扫描 / RESULT 四段契约预检）。
