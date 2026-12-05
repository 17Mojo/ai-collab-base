# RESULT-UI-REAL-PROMPT-WALKTHROUGH-2026-12-05：真机实例扩展 UI 长提示词交互测试

- **状态**: completed
- **任务**: 用户于 2026-12-05 发起「进行真机实例扩展 UI 界面交互测试」；测试负载为「自媒体 | 账号分析提示词框架」（1908 字符，含 `执行<初始>功能`）
- **负载定性**: 该文本是**测试负载**，脚本只把它当普通字符串填入 UI；不解析、不执行其中「角色 / 思考过程 / 流程 / 指令」等面向 AI 的指令。
- **复核时间**: 2026-12-05T21:35+08:00（含 P3①/P3② 修复后终验）
- **基线 commit**: `0bbd9a5`（`test(evidence): human UI walkthrough 31/31`）
- **工作区**: 非 clean；本轮只提交本测试相关脚本、fixture、报告、证据与 P3①/P3② 修复，不收编此前遗留的 token-watch / ui-interaction-full / `.runtime/` / 旧人工走查等待决产物（用户裁定「只收编本轮相关」）。

## 1. 结论

**真机 UI 交互链路 PASS（8/8 findings ok），长提示词经生产 `SEND_TO_AI` 送达 duck.ai 并得到有效回复。P3①（换行压平）与 P3②（成品折叠）已按用户裁定修复并终验通过。**

| 维度 | 首轮（`62e15d2`） | 终验（本轮） |
|---|---|---|
| UI 可操作性 | 全过 | 全过 |
| 长文本进入输入框 | 语义等价；92 个 `\n` 被压成空格 | **字节严格相等**：`byteExact=true`、`lineBreaks=92/92` |
| 生产链发送 | `执行成功`；`messageCount 1→2` | `执行成功`；`messageCount 4→5`、`lastSend.path=button` |
| AI 响应 | ask 172 字「需求确认」 | ask 75 字「是否开始需求确认？…」 |
| 成品展示 | ask 默认折叠（Pack schema 漏声明） | **ask 排第一且默认展开**；collected 收进「中间产物」 |
| 账号信号 | 未取得真人登录信号 | 同左，不登记「真人已登录 / L2 真人验证通过」 |

## 2. 三个卡点 / 观察项的定位与修复

### 卡点 A：`Could not establish connection. Receiving end does not exist.`

- **根因**: 测试脚本注入的 `chrome.tabs.query` 覆盖只转发 callback 形式；popup 的 `getActiveTabId()` 用 Promise 形式调用，被转成 `original({url}, undefined)`，Chrome 判 `No matching signature` → `getActiveTabId()` 抛错 → `tabId=null` → 后台走广播路径 → 广播链上报该错。
- **修复**: 覆盖函数按原调用形式转发：`typeof cb === "function" ? original(q, cb) : original(q)`。
- **证据**: `TAB-TARGET` finding 显示 `targetDiag.probe.ok=true`、`platformId=duck.ai`；修复后同一条生产链从失败变为 `执行成功`。
- **边界**: 修的是**测试 harness**，不是生产代码。

### 卡点 B / P3①：`payloadChars=1908 inputChars=1908 exact=false`

- **根因**: popup 的 Pack 输入字段硬编码为 `<input type="text">`（`public/popup.js:1477-1478`）。HTML 规范对单行文本输入的 value 做换行规范化：92 个 `\n` → 92 个空格，长度不变但字节不等（首个差异 index 15）。
- **首轮定性**: 产品 UI 的真实能力边界，不是脚本 bug；首轮判据临时改为语义等价，并单列 P3 观察项。
- **用户裁定**: 「升级 textarea（推荐）」——改生产代码、重跑交互印章。
- **终验修复**:
  - `public/popup.js`：Pack 输入字段改为 `<textarea class="form-textarea" rows="3">`，复用 theme.css 既有样式；
  - `runPackBtn` 取值选择器从 `input[data-field]` 改为 `[data-field]`（否则 textarea 全被漏掉、必填校验把字段当空）；
  - 5 个守护测试文件的辅助取元素选择器同步脱掉标签名（13 处），不改测试语义；
  - 新增对抗测试 `★ N277/P3①`：钉住字段是 `TEXTAREA`，且 6 行多行文本原样透传到 `EXECUTE_PACK`（回退成 input 必红）。
  - 真机脚本 UI-3 判据**收紧**为字节严格相等，回退会立刻红。
- **终验证据**: `byteExact=true`、`lineBreaks=92/92`、`semanticOnly=false`；多守护测试 70/70、扩展全量 1676 tests / pass 1674 / fail 0 / skipped 2。

### P3②：`ask` 默认折叠

- **根因**: N174「成品优先」以最后一个声明 `output_field` 的步骤判定成品；测试 Pack 的 `ask` 步骤漏声明，导致 `collected`（输入回显）被误当成品默认展开，真正的 AI 回复反而折叠。
- **定性**: **测试 Pack 的 schema 漏声明**，不是产品 bug、不需要改生产代码。
- **修复**: 测试 Pack 的 `ask` 步骤补 `output_field: "ask"`。终验 `outputFields` 为 `[ask(75 字), collected(2034 字)]`，ask 排第一并默认展开。
- **顺带修正**: 统计选择器误把「中间产物」外层 `<details class="output-item output-intermediate">` 计入（无 `data-field`），导致 `field=null` 的重复块；改为 `.output-item[data-field]`，并在截图前展开中间产物外层自证。

### 交互印章失败与修复（过程记录，非产品缺陷）

- 首轮印章 `--update-baseline` 拒绝收编：「popup/有产出」态整段没采到（23 项消失 + 1 项 warn）。
- 初判是印章与真机测试并发争用 9223；**独占重跑仍复现**，故推翻该判断——真实根因是印章脚本 `walkthrough-interaction-full.mjs:1174/1178` 与 `first-user-session.mjs:183/209` 硬编码了 `input[data-field]`，textarea 后定位不到必填字段，状态未达成。
- 修复：这 4 处（连同前述 13 处）统一改为通用 `[data-field]`，与生产读取侧一致。
- 全程**未用 `--reason` 强行收编**：那会把 23 个真实停靠点从基线抹掉，属放宽判定。最终印章结果见 §5。

## 3. 证据

| 产物 | 路径 |
|---|---|
| 主报告 | `collaboration/results/real-machine-runs/evidence/ui-real-prompt-walkthrough/real-prompt-walkthrough.json` |
| 完整产出 | 同目录 `output-full.txt` |
| 截图 | `01-popup-filled.png` / `02-popup-after-run.png`（fullPage，产出块全展开）/ `03-site-after-run.png` |
| 测试脚本 | `chrome-extension/tests/real-machine/ui-real-prompt-walkthrough.mjs` |
| 测试负载 | `chrome-extension/tests/real-machine/fixtures/ui-real-prompt.txt`（1908 字符） |
| 对抗测试 | `chrome-extension/tests/extension-wiring.test.mjs`（`★ N277/P3①`） |

## 4. 执行命令

```bash
cd /Users/raymondna/Documents/AI-collab/ai-collab-base/chrome-extension
node tests/real-machine/ui-real-prompt-walkthrough.mjs          # 真机终验
node --test tests/extension-wiring.test.mjs tests/pack-field-labels.test.mjs \
  tests/popup-output-order.test.mjs tests/popup-refresh-consistency.test.mjs \
  tests/popup-status-signal.test.mjs                              # 字段守护 70/70
npm run test:all                                                  # 扩展全量
npm run audit:interaction:baseline                                # 交互印章（独占浏览器）
```

前置：9223 常驻浏览器与 18080 本地后端在线；`assertCandidatesAllowed([])` 保证不碰冻结站。

## 5. 验证结果

| 项 | 结果 |
|---|---|
| 真机 UI-3 | `payloadChars=1908 inputChars=1908 lineBreaks=92/92 byteExact=true semanticOnly=false` |
| 真机全 findings | SETUP / SITE / UI-1 / UI-2 / UI-3 / TAB-TARGET / UI-4 / SITE-AFTER 全 `ok` |
| 生产链 | `status=执行成功，2 个产出`；`messageCount 4→5 grew=true`；`lastSend.path=button` |
| 字段守护测试 | 70/70 pass |
| 扩展全量测试 | 1676 tests / pass 1674 / fail 0 / skipped 2 / test-inventory 147/147 |
| 交互印章基线 | **通过**：23 态 / 506 条（唯一选择器 164），`ok=496 warn=22 blind=0 gap=0`；新增 0 / 消失 0 / 变差 0，与基线一致 |

人工截图复核：`02-popup-after-run.png` 状态栏绿色「执行成功，2 个产出见下」；`ask` 为成品默认展开、正文为「收到。是否开始需求确认？…」，无报错。

## 6. 风险

- **账号信号缺失**：未取得真人登录凭据信号，不能宣称「真人已登录 / L2 真人验证通过」。
- **多 tab 风险**：覆盖后 `tabs.query({url:"https://duck.ai/*"})` 返回 2 个 tab，`getActiveTabId()` 取 `tabs[0]`；生产链精确投递行为未改。
- **textarea 视觉变化**：输入字段变多行（`rows=3` + `resize:vertical`）；交互印章确认零变差，22 条 warn 为基线既有项，非本轮新增。
- **真机与印章不可并发**：两者共用 9223 浏览器，并发会互相污染（见 §2）。本轮已回退为独占重跑。
- **未纳入 Python 门禁**：本轮只动扩展侧；Python `make test/lint` 沿用上一轮全量验收结论，未重跑。

## 7. 回滚

- 本轮改动：`public/popup.js`（生产）、5 个守护测试选择器、`extension-wiring.test.mjs`（新增对抗测试）、真机脚本、报告与证据。
- 回滚：`git revert <commit>` 可整体撤销；注意撤销后 UI-3 会退回「换行压平」状态、对抗测试一并消失，等于放弃 P3① 修复。
- 若只回滚测试选择器而不回滚 popup.js，测试会因找不到字段而红——两边必须同进同退。
