# RESULT-UI-REAL-PROMPT-WALKTHROUGH-2026-12-05：真机实例扩展 UI 长提示词交互测试

- **状态**: completed
- **任务**: 用户于 2026-12-05 发起「进行真机实例扩展 UI 界面交互测试」；测试负载为「自媒体 | 账号分析提示词框架」（1908 字符，含 `执行<初始>功能`）
- **负载定性**: 该文本是**测试负载**，脚本只把它当普通字符串填入 UI；不解析、不执行其中「角色 / 思考过程 / 流程 / 指令」等面向 AI 的指令。
- **复核时间**: 2026-12-05T20:45+08:00
- **基线 commit**: `0bbd9a5`（`test(evidence): human UI walkthrough 31/31`）
- **工作区**: 非 clean；本轮只提交本测试相关脚本、fixture、报告与证据，不收编此前遗留的 token-watch / ui-interaction-full / `.runtime/` 等待决产物。

## 1. 结论

**真机 UI 交互链路 PASS（8/8 findings ok），长提示词经生产 `SEND_TO_AI` 送达 duck.ai 并得到有效回复。**

| 维度 | 结果 |
|---|---|
| UI 可操作性 | popup 中专用 Pack 可见、prompt 字段渲染、运行按钮可用 —— 全过 |
| 长文本进入输入框 | 语义等价（`semanticExact=true`）；换行被 `<input type="text">` 规范化为空格，记为观察项 |
| 生产链发送 | `status=执行成功，2 个产出`；目标 tab 接收端存活；`messageCount 1→2`、`lastSend.path=button` |
| AI 响应 | ask 产出 172 字，内容为提示词要求的「需求确认」步骤（问账号赛道 / 内容概述 / 目标受众），并提示 `/保存` |
| 账号信号 | 未取得真人登录信号，不登记为「真人已登录」；本轮只验 UI 交互与生产链行为 |

## 2. 两个卡点的定位与修复

### 卡点 A：`Could not establish connection. Receiving end does not exist.`

- **根因**: 测试脚本注入的 `chrome.tabs.query` 覆盖只转发 callback 形式；popup 的 `getActiveTabId()` 用 Promise 形式调用，覆盖后变成 `original({url}, undefined)`，Chrome 判 `No matching signature` → `getActiveTabId()` 抛错 → `tabId=null` → 后台走广播路径 → 广播链上报「Receiving end does not exist」。
- **修复**: 覆盖函数按原调用形式转发：`typeof cb === "function" ? original(q, cb) : original(q)`。
- **证据**: `TAB-TARGET` finding 显示 `targetDiag.probe.ok=true`、`platformId=duck.ai`、`messageCount=1`；修复后同一条生产链从失败变为 `执行成功`。
- **边界**: 修的是**测试 harness**，不是生产代码；生产 `pack-executor.js` 的精确投递逻辑未改。

### 卡点 B：`payloadChars=1908 inputChars=1908 exact=false`

- **根因**: popup 的 Pack 输入字段硬编码为 `<input type="text">`（`public/popup.js:1477-1478`）。HTML 规范对单行文本输入的 value 做换行规范化：92 个 `\n` → 92 个空格，长度不变但字节不等（首个差异 index 15：`\n` vs 空格）。
- **定性**: 这是**产品 UI 的真实能力边界**，不是脚本 bug，也不是数据丢失（字符全在、语义完整）。
- **修复**: 判据从「字节严格相等」改为「语义等价」——把负载的 `\n` 按同样规则压成空格后比较；`byteExact=false` 与 `semanticExact=true` 同时落盘，不谎报 byte-exact。
- **观察项 P3**: 多行长提示词在 popup 输入框里被压成单行，`[思考过程] / [对话]` 等要求分行/代码框的格式会丢失。是否把输入字段升级为 `textarea` 属产品决策，本轮不改生产代码、不改门禁。

## 3. 证据

| 产物 | 路径 |
|---|---|
| 主报告 | `collaboration/results/real-machine-runs/evidence/ui-real-prompt-walkthrough/real-prompt-walkthrough.json` |
| 完整产出 | 同目录 `output-full.txt`（collected 1942 字 + ask 172 字） |
| 截图 | `01-popup-filled.png` / `02-popup-after-run.png`（fullPage，产出块全展开）/ `03-site-after-run.png` |
| 测试脚本 | `chrome-extension/tests/real-machine/ui-real-prompt-walkthrough.mjs` |
| 测试负载 | `chrome-extension/tests/real-machine/fixtures/ui-real-prompt.txt`（1908 字符） |

## 4. 执行命令

```bash
cd /Users/raymondna/Documents/AI-collab/ai-collab-base/chrome-extension
node tests/real-machine/ui-real-prompt-walkthrough.mjs
```

前置：9223 常驻浏览器（已登录 profile）与 18080 本地后端均在线；`assertCandidatesAllowed([])` 保证不碰冻结站。

## 5. 验证结果

| finding | verdict | 关键 actual |
|---|---|---|
| SETUP | ok | packs=3（注入专用 Pack，未删既有 Pack） |
| SITE | ok | `https://duck.ai/`，composer=true，无登录提示 |
| UI-1 | ok | popup 里专用 Pack count=1 |
| UI-2 | ok | prompt 字段 field=1，panel 可见 |
| UI-3 | ok | payloadChars=1908 inputChars=1908 lineBreaks=92 byteExact=false semanticExact=true |
| TAB-TARGET | ok | tabId=1785719527，probe.ok=true，platformId=duck.ai，messageCount=1 |
| UI-4 | ok | status=执行成功，2 个产出；outputChars=1989 |
| SITE-AFTER | ok | messageCount 1→2 grew=true，lastSend.path=button，composer 清空 |

人工截图复核：`02-popup-after-run.png` 状态栏为绿色「执行成功，2 个产出见下」；collected / ask 两块均展开，ask 正文为「请先提供以下账号基本情况……」（即提示词 `[工作流程]` 第 1 步需求确认），无报错。

## 6. 风险

- **账号信号缺失**：duck.ai 页面未出现登录提示，但本轮未取得真人登录凭据信号；不能据此宣称「真人已登录」或「L2 真人验证通过」。
- **多点投递风险**：覆盖后 `tabs.query({url:"https://duck.ai/*"})` 返回 2 个 tab，`getActiveTabId()` 取 `tabs[0]`；本轮目标 tab 接收端存活，但若 profile 里有多个同站标签页，仍可能选中非预期 tab。生产链精确投递到 `tabs[0]` 的行为未改。
- **P3 观察项**：popup 单行输入压平换行；产出块 `ask` 默认折叠，首屏只看到标题与字数（本轮截图已手动全展开取证）。
- **未纳入门禁**：本测试是独立真机脚本，不进 `npm test:all` / `mutation full`；脚本改动不影响交互印章（未动 `src/`、`public/`、`manifest.json`）。

## 7. 回滚

- 本轮改动仅在 `chrome-extension/tests/real-machine/ui-real-prompt-walkthrough.mjs`（测试脚本）与新增 fixture / 报告 / 证据；未改生产代码。
- 回滚：删除 fixture、证据目录、本报告，并把测试脚本 `git checkout --` 到未修改状态即可；对生产链无任何影响。
- 若要保留测试但恢复旧判据，注意不要把「byteExact=false 即 gap」的旧断言带回来——那会把 DOM 必然行为误报为产品缺陷。
