# 真人 UI 交互链枚举：发现的问题清单（2026-11-29）

## 0. 结论

- 来源：本轮 91 条真人交互链枚举（`RESULT-UI-HUMAN-INTERACTION-CHAINS-2026-11-29.md`）+ 磁盘事实对账。
- 本轮**没有发现新的可复现功能故障**；发现的是 **1 个产品能力缺口、3 个口径/UX 风险、2 个测试性/反馈弱点**。
- 另有 2 条沿用既有 open gap：N231（duck.ai 回复侧）、N232（Gemini 站点可用性），用户此前已裁定「保持待验，不再动」。
- 梳理轮（本文件初版）未改产品代码、未新增 known_gaps 条目、未跑门禁、未提交。
- **后续「按建议顺序修」轮（2026-11-29 18:00+）已按建议修完 I-02 / I-03 / I-04**：I-02/I-03 为纯文档口径修复（印章不变、不重跑 interaction gate）；I-04 加了设置页未保存提示（改 public，已重跑全套门禁与 interaction gate）。本文件状态列已同步更新。

## 1. 问题总表

| 编号 | 问题 | 性质 | 建议级别 | 状态 | 一句话证据 |
|---|---|---|---|---|---|
| I-01 | 扩展 UI 不能新增/删除模型服务网页源 | 产品能力缺口 | 高 | 已知，已用工程变更满足过当前需求 | 四页只有平台启用/停用开关，没有源管理入口 |
| I-02 | 平台数量存在三套口径 | 口径分裂 / 认知风险 | 中 | 已修（文档三层命名） | 测试 10、设置开关 9、popup 共创 4 已在 4 份文档写清 |
| I-03 | 对外文档说 6 种步骤类型，UI 只有 5 种 | 文档与 UI 不一致 | 中 | 已修（文档口径） | README / USAGE / ONBOARDING / CLAUDE.md 改为「UI 5 种 + 历史 tracking 第 6 种」 |
| I-04 | 设置页改动必须点保存，但没有未保存提示 | UX 风险 | 低 | 已修（public 改动 + 门禁重跑） | `#dirty-hint` + 8 条 DOM 行为测试 |
| I-05 | style-editor 无稳定 testid、无 runtime 消息通道 | 测试性 / DX 弱点 | 低 | 架构事实，非功能故障 | HTML 内 0 个 `data-testid`，风格只走本机 HTTP |
| I-06 | workflow JSON 手工编辑解析失败只写 console | 反馈弱 | 低 | 观察项 | `parseStepsFromJson()` catch 仅 `console.error` |
| N231 | duck.ai 回复容器未真机取证 | 已登记 gap | 中 | open，用户裁定保持待验 | 站点 84f2 unavailable，`replyPathVerified=false` |
| N232 | Gemini 恢复后站点可用性未重测 | 已登记 gap | 中 | open，用户裁定保持待验 | fixture 是未登录落地页，sendbutton 归 contradiction |

## 2. 逐条说明

### I-01 扩展 UI 不能新增/删除模型服务网页源

- **真人意图**：在 UI 里加入一个源、删除一个源。
- **当前事实**：四页 UI 没有「新增源 / 删除源」入口；settings 页只能对已存在的平台开关做勾选/取消，且必须保存。
- **证据**：
  - `settings.html:386-443` 是 9 个固定平台 checkbox；
  - `settings.js:102-113` 保存的是 `platforms[id] = checkbox.checked`，即启用/停用；
  - `settings-shared.js:37-47` 的 `PLATFORM_TOGGLES` 是固定清单；
  - popup 多平台目标也是固定 `MULTI_PLATFORM_UI_TARGETS`（`popup.js:15-20`）。
- **影响**：用户以为「开关 = 新增/删除源」时会误判。真正增删源要同步 manifest、adapter、content-script、service-worker、fixtures、测试清单、冻结白名单和对外文档。
- **处置建议**：保留当前边界；若要做 UI 级源管理，应作为独立产品功能重新裁定，不把它伪装成设置项。
- **状态**：已知能力缺口。用户前两轮的「加 duck.ai / 删 Gemini」「删 Claude.ai / ChatGPT→Gemini」都按工程变更完成，不视为本轮新缺陷。

### I-02 平台数量存在三套口径

- **当前事实**：
  - `tests/platforms.mjs`：10 个平台；
  - `settings-shared.js` / `settings.html`：9 个开关（少 `stepfun`）；
  - `popup.js:15-20`：多平台共创只有 4 个目标（`yuanbao`、`chatglm`、`yiyan`、`deepseek`）。
- **性质**：不一定是代码错误，更像三个业务语义没有命名清楚：
  - 测试/适配层「支持清单」；
  - 设置页「用户可配置清单」；
  - popup「多平台共创白名单」。
- **影响**：真人看到文档说 10、设置页数到 9、共创页只给 4，会不知道哪个是「真正可用」。
- **处置建议**：给三套清单明确命名，并在 UI 或文档写一句人话；不要为了数字一致强行合并。
- **状态（2026-11-29 18:00+）**：已修 —— README 中英、USAGE_SCENARIOS_GUIDE、EXTERNAL_USER_ONBOARDING、CLAUDE.md 全部改成三层命名，明确「各有用途，不是一个清单」。纯 Markdown ⇒ sourceDigest 不变。

### I-03 对外文档说 6 种步骤类型，UI 只有 5 种

- **证据**：
  - `README.md:38`：`支持 6 种步骤类型`；
  - `collaboration/guides/USAGE_SCENARIOS_GUIDE.md:18`：`6 种步骤类型`；
  - `pack-editor.js:108-114`：`STEP_TYPES` 为 `local`、`analysis`、`generation`、`validation`、`fusion`，共 5 种。
- **背景**：仓库历史里有 Python schema 6 种（含 `tracking`）与 Chrome UI 5 种的分层；这不是本轮新发现的分裂，但对外文档没有解释。
- **影响**：外部用户按文档找第 6 种步骤类型，UI 里找不到。
- **处置建议**：最小修复是文档改成「UI 当前支持 5 种；校验层历史协议含 6 种」；若产品要第 6 种，则需另做 UI + runtime 契约变更。
- **状态（2026-11-29 18:00+）**：已修 —— 4 份文档改为「扩展 UI 当前 5 种；历史 Python schema 第 6 种 `tracking` UI 不开放」。未登记新 gap。

### I-04 设置页改动必须点保存，但没有未保存提示

- **当前事实**：
  - platform checkbox 没有 `change` handler 立即生效；
  - 三个执行参数只在 `blur` 时纠偏；
  - 真正落盘只发生在 `#save-btn` → `saveSettings()`；
  - settings 页未发现 dirty / unsaved 指示（`settings.html` / `settings.js` 中无对应状态）。
- **影响**：真人切换开关后直接关页，可能以为已经生效。
- **缓解事实**：底部有明确「保存设置」按钮；这不是数据丢失，属于状态可见性弱。
- **已实施修复（2026-11-29 18:00+）**：
  - `settings.html`：footer 在保存按钮下方加 `#dirty-hint`（默认 `hidden`，`role=status` + `aria-live=polite`，文案「有未保存改动，点『保存设置』后生效」）；
  - `settings.js`：新增 `settingsDirty` 与 `setSettingsDirty()`；9 个平台 checkbox 绑 `change`、3 个执行参数绑 `input`（边打字边提示）标脏；加载完成 / 保存成功清零；校验失败 / 写盘失败 / blur 纠偏保持；
  - 新增真实 DOM 行为测试 `tests/settings-dirty.test.mjs`（8 条）+ `tests/helpers/settings-harness.mjs`（Node 注入全局 + 动态 import ESM，不改生产源码）。
- **状态**：已修；因触及 public 已重跑 lint / npm test / test:all / interaction gate（见回执）。

### I-05 style-editor 无稳定 testid、无 runtime 消息通道

- **当前事实**：
  - `style-editor.html` 内 0 个 `data-testid`；
  - `style-editor.js` 没有 `chrome.runtime.sendMessage`；
  - 风格数据只通过 `fetch http://127.0.0.1:8000/api/soul/styles`；
  - 唯一本地 storage 用法是 `page-nav.js` 的 `chrome.storage.session['pp.openPages']`。
- **影响**：
  - 自动化测试/AX 探针只能依赖 id、文本或角色，稳定性弱于其他页面；
  - 后端不可达时页面不能本地兜底保存，但已有明确空态、启动命令、复制和重试。
- **性质**：架构事实 + 测试性弱点，不是用户可见故障。
- **处置建议**：只有确实要加自动化锚点时才补 `data-testid`；补了会改 `sourceDigest`，必须串行重跑门禁。
- **状态**：未改。

### I-06 workflow JSON 手工编辑解析失败只写 console

- **证据**：`pack-editor.js:1248-1256`，`parseStepsFromJson()` 捕获 JSON 解析异常后只 `console.error()`。
- **影响**：用户在 JSON 视图里输入非法 JSON 并移开焦点时，可视化步骤不会更新，但状态栏不说明原因。
- **缓解事实**：点保存时 `savePack()` 再次 `JSON.parse()`，会给「Workflow JSON 格式错误」；所以不会静默保存坏数据。
- **处置建议**：在 `parseStepsFromJson()` catch 里同步状态栏即可；属于低优先级反馈改善。
- **状态**：观察项，本轮不修。

### N231 duck.ai 回复容器未真机取证

- 站点两次真实提交均返回 `84f2 unavailable`；只取证了输入框、发送、停止、用户消息，回复侧选择器仍是保守候选。
- `replyPathVerified=false`。
- 用户 2026-11-28 裁定「先接骨架、标注待验」；本轮枚举确认它仍是 open，不重开工作。

### N232 Gemini 恢复后站点可用性未重测

- Gemini 选择器有 2026-10-25 历史真机依据；2026-11-29 恢复时 fixture 是未登录落地页，`sendButtonFound=false`、`messageCount=0`。
- 真人 UI 只证明设置开关增删正确，不证明站点能发能收。
- 用户 2026-11-29 裁定「保持待验，不再动」。

## 3. 明确不是缺陷的校正项

| 项 | 事实 | 判断 |
|---|---|---|
| `pack-field-labels.js` 只在 popup 加载 | pack-editor 自带步骤/分支字段标签 | 架构分层，不是漏加载 |
| settings 页没有 NotebookLM 集成开关 | `notebook-context.js` 只在 popup 加载 | 当前 UI 事实；不是本轮新故障 |
| style-editor 不写 chrome.storage 风格数据 | 风格在后端 `/api/soul/styles` | 架构事实；已有后端不可达处理 |
| pack-editor 只有 5 种步骤类型 | `STEP_TYPES` 明列 5 种 | 代码事实；问题在文档口径（I-03） |
| 平台数 10/9/4 | 三层清单语义不同 | 问题在命名/解释（I-02），不是简单数量 bug |

## 4. 建议的下一步排序（用户裁定「按建议顺序修」，已执行完）

1. ✅ **先做口径修复（低风险、高收益）**：I-02 三套平台清单命名、I-03 文档步骤类型口径 —— 已修，4 份 Markdown。
2. ✅ **再评估 UX**：I-04 设置页未保存提示 —— 用户接受 public 改动与重跑 interaction gate，已修。
3. ⛔ **不要主动动**：N231 / N232，用户已裁定保持待验 —— 保持 open。
4. ⛔ **不要误修**：第 3 节「明确不是缺陷」项 —— 未动。

## 5. 交付定位

- 问题清单：`collaboration/results/RESULT-UI-INTERACTION-ISSUES-2026-11-29.md`
- 来源报告：`collaboration/results/RESULT-UI-HUMAN-INTERACTION-CHAINS-2026-11-29.md`
- 状态：梳理轮只梳理；随后「按建议顺序修」轮已修 I-02/I-03/I-04，门禁与回执见同目录的修复回执。
