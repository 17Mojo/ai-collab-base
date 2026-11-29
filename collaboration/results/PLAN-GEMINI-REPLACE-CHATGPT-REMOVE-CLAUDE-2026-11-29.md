# 计划：删除 Claude.ai / 以 Gemini 替换 ChatGPT（2026-11-29）

## 用户要求与可行性裁定

用户原话（承接上一轮 UI 验收格式）：「模拟人在 UI 操作——删除 claude.ai，替换 ChatGPT 为 Gemini」。

**结论**：纯 UI 无增删源入口（设置页 9 个平台是硬编码 checkbox，popup 目标 `Object.freeze`），须走完整工程变更。AskUserQuestion 已确认两点：

1. 方向：删 Claude.ai + ChatGPT 换成 Gemini（有意决定，非空前轮笔误）；
2. 口径：Gemini「先接骨架并标注待验」（上一轮它以「不能用」被删，本轮未重新实测站点）。

## 回溯事实（disk-truth）

- 当前 HEAD `f8400eb`：11 平台，**无 Gemini**（上一轮 ec21ecb 按用户要求删掉，理由「不能用」）。
- Gemini 的 adapter / fixture / 真机快照均能从 git `e0f9b0b` 无损恢复。
- Gemini 选择器是 2026-10-25 真实 Chrome、zh-CN/en-US 取证（含一次发送按钮漂移修复），但 `fixtures/real/gemini.json` 是**未登录落地页**：`outcome=captured`、`sendButtonFound=false`、`messageCount=0`。
- 「源」的真实形态：settings 开关 + manifest host_permissions/content_scripts.matches + adapter + content-script 选择器/超时 + SW 注册表 + fixture + 冻结白名单/测试登记表。勾选/取消勾选 ≠ 增删源。

## 改动面（对称反向于上一轮）

| 层 | 操作 |
|---|---|
| `tests/platforms.mjs` | 删 claude 条目；chatgpt 条目 → gemini（hostname/module/fixture 恢复） |
| `manifest.json` | host_permissions + 2×content_scripts.matches：删 claude/chat.openai/chatgpt 三行，加 gemini 一行（3 处） |
| `service-worker.js` | 删 ClaudeAdapter/ChatGPTAdapter import + 3 hostname 注册；加 GeminiAdapter + gemini.google.com |
| `content-script.js` | import、PLATFORM_CONFIGS、PLATFORM_RESPONSE_TIMEOUT 三处对称替换 |
| `settings-shared.js` | PLATFORM_TOGGLES 删 claude/chatgpt 加 gemini（10→9）；HOSTNAME_ALIASES 对称；历史注释更新 |
| `settings.html` | claude + chatgpt 两个 checkbox 块 → 一个 gemini 块 |
| adapter/fixture 文件 | 恢复 4 个 gemini 文件；删 claude/chatgpt 的 adapter + mock fixture + 真机快照 |
| 测试语义 | platform-registry（存在性/数量 11→10）、sendbutton-crosscheck（事实地图分组）、settings-shared（数量 10→9）、popup-ux（样本） |
| 真人 UI 探针 | 改为验 Gemini 在、Claude.ai/ChatGPT 不在、点开关持久化；新截图 `17-settings-gemini-replace-chatgpt.png` |
| 台账 | N232（Gemini 可用性待验）open |

## 冻结白名单边界（不碰）

`ACTIVE_PLATFORM_IDS`（真机自动化白名单，4 冻结站 stepfun/kimi/longcat/qianwen）不含 claude/chatgpt/gemini；`frozen-platform-guard` 的防御正则、`walkthrough-interaction-full` 的 BLOCKED_HOSTS 保留这三个站名作为历史/防御锚点——上一轮删 Gemini 时同样保留，删除站名只会削弱拦截。

## 数量口径

- `tests/platforms.mjs`（测试侧唯一事实源）：11 → **10**（删 2 加 1）。
- `settings-shared.js` 设置页开关：10 → **9**（本就比 platforms 层少 stepfun）。
- adapter 目录：10 个（删 2 加 1）。

## 诚实口径

- 真人 UI 验收只证明设置开关增删正确，不证明 Gemini 站点能发能收。
- Gemini 发送/回复闭环、登录态未实测，N232 显式 open，**不声称源完全可用**。
- 历史注释/归档（tests/_archive/、dom-contract-probe 注释等）保留原样，与上一轮处理 Gemini 删除一致。
