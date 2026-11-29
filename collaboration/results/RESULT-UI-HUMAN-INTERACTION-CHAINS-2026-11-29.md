# 扩展 UI 真人交互链全量枚举（2026-11-29）

## 0. 结论先行

- 本项目里**真人唯一可交互的扩展 UI** 只有四个页面：`popup.html`、`settings.html`、`pack-editor.html`、`style-editor.html`。外部模型站点页面不是扩展 UI；真人可以在那里登录模型服务，但那是站点行为，不是本扩展页面控件。
- 四页共整理出 **91 条交互链**：popup 23 条、settings 23 条、pack-editor 32 条、style-editor 13 条。计数口径：同一控件族的一次完整“意图 → 动作 → 链路 → 结果”算一条；重复的同构字段归类到同一条链，但在动作列列明具体控件。
- 每条链都按用户指定四元组整理：**真人意图 → UI 点按/输入动作 → 执行链路 → 交付物/动作结果**。
- 关键边界：**设置页的平台开关只能启用/停用已存在的源**；它没有“新增源 / 删除源”的 UI。新增或删除模型服务网页源仍需工程变更（manifest、adapter、content-script、测试、文档）。
- 本轮只做磁盘事实枚举与结构化整理，**未改代码、未跑门禁**。报告基于当前工作树源码，不冒充 commit 级结论。

## 1. 方法与边界

### 1.1 纳入口径

- 只枚举真人能在扩展 UI 里点、勾、选、输入、展开、确认、取消、下载的动作。
- 页面打开后的自动初始化只要产生真人可见结果，也计入交互链，因为“打开页面”本身就是真人动作。
- 键盘路径与鼠标路径汇到同一 `change` / `click` / `input` 时合并为一条链；若行为不同则单列。
- 状态栏、徽标、Toast、下载文件、打开/聚焦的标签页、剪贴板内容，都算“交付物/动作结果”。

### 1.2 不纳入

- 外部网站页面上的登录、发消息、等待回复：这是站点交互，不属于扩展 UI 控件。
- CLI、后端 API、测试脚本直接调用：真人不是通过扩展 UI 操作。
- `chrome.storage.onChanged` 等后台通知：只在它改变某个扩展 UI 的可见状态时，作为该 UI 的同步链列出。

### 1.3 四页事实锚点

| 页面 | HTML | JS | 主要通道 |
|---|---|---|---|
| popup | `chrome-extension/public/popup.html` | `popup.js` | chrome.storage.local、runtime message、fetch 本机风格 API、剪贴板、下载 |
| settings | `chrome-extension/public/settings.html` | `settings.js`、`settings-shared.js`、`advanced-cards.js`、`page-nav.js` | chrome.storage.sync、runtime message、fetch 本机状态 API、剪贴板、下载 |
| pack-editor | `chrome-extension/public/pack-editor.html` | `pack-editor.js`、`page-nav.js` | runtime message、DOM 表单/JSON、文件读取、剪贴板、下载 |
| style-editor | `chrome-extension/public/style-editor.html` | `style-editor.js`、`page-nav.js` | fetch `127.0.0.1:8000`、DOM 表单、剪贴板；无 runtime sendMessage |

## 2. popup：23 条交互链

### P01 打开弹窗，看到当前工作态

- **真人意图**：点扩展图标，马上知道有哪些 Pack、哪些平台可用、当前笔记本是什么。
- **UI 动作**：点击浏览器工具栏扩展图标，popup 打开。
- **执行链路**：`loadPacks()`（`popup.js:713`）→ `chrome.storage.local.get('packs')` → `dedupePacks()` → 渲染 Pack 列表；`renderMultiPlatformOptions()`（`popup.js:100`）；`probeMultiPlatformStates()`（`popup.js:556`）；`loadSoulProfiles()`（`popup.js:207`）；`resolveNotebookContext()`（`popup.js:1761`）。
- **交付物/结果**：Pack 单选项、平台行、风格下拉、Notebook 识别提示、状态栏初始状态。

### P02 进入设置页

- **真人意图**：调整平台开关、执行参数、历史或高级能力。
- **UI 动作**：点 `#openSettingsBtn`。
- **执行链路**：`chrome.runtime.openOptionsPage()`；失败时降级 `PageNav.openOrFocus('settings.html')`（`popup.js:1195-1207`）。
- **交付物/结果**：打开或聚焦设置页。

### P03 刷新 Pack 列表

- **真人意图**：刚在别的页面改过 Pack，想让弹窗列表跟上。
- **UI 动作**：点 `#refreshBtn`。
- **执行链路**：`loadPacks()` → storage 读取 → 去重 → 重建列表 → 尽量保留已选 Pack、输入草稿和时间戳（`popup.js:713-820`、`1163`）。
- **交付物/结果**：列表刷新，状态栏显示已刷新/已选状态；旧草稿不无故丢失。

### P04 打开 Pack 编辑器

- **真人意图**：新建、编辑、删除、导入或导出 Pack。
- **UI 动作**：点 `#openPackEditorBtn`。
- **执行链路**：`PageNav.openOrFocus('pack-editor.html?from=popup')`；缺失 PageNav 时 `chrome.tabs.create()`（`popup.js:1175-1187`）。
- **交付物/结果**：打开或聚焦 Pack 编辑器；编辑器“返回”按钮显示为“完成”。

### P05 选择一个 Pack

- **真人意图**：决定接下来运行哪个 Pack。
- **UI 动作**：点 Pack 卡片的 radio/label，或键盘方向键切换；点卡片非 label 区域也有兜底。
- **执行链路**：`packList change/click` → `selectPack()`（`popup.js:1211-1229`、`1030`）→ storage 读取该 Pack → 保存上一个 Pack 草稿 → 标记选中 → 读取 `input_fields`、`required_fields`、成品字段与中间产物字段。
- **交付物/结果**：卡片高亮、radio 选中、输入面板出现，或提示“可直接运行”。

### P06 填写 Pack 输入

- **真人意图**：给 Pack 提供主题、素材或其他必需输入。
- **UI 动作**：在 `#pack-input-fields input[data-field]` 中输入。
- **执行链路**：字段 DOM 由 Pack 定义动态构建（`popup.js:1077-1119`）；输入值在运行时由 `input[data-field]` 读取；切换 Pack 前由 `readFieldValues()` 存入 `packDrafts`。
- **交付物/结果**：输入值可用于执行；刷新或短暂切走再回来时不丢草稿。

### P07 运行 Pack

- **真人意图**：把当前 Pack 的提示词发到当前 AI 标签页并取回产出。
- **UI 动作**：点 `#run-pack-btn`。
- **执行链路**：读取输入 → 必填校验 → `executePack()` → `chrome.tabs.query` 拿 active tabId → `sendMessage({type:'EXECUTE_PACK', packId, tabId, input})`（`popup.js:921-942`、`1243-1257`）→ 后台执行多步流程并投递到当前标签页 → 回执渲染。
- **交付物/结果**：成功时产出面板出现、状态栏显示成功/广播提示、产出带 `_meta`；失败时状态栏显示失败原因。

### P08 查看/展开执行产出

- **真人意图**：读模型返回的成品或中间产物。
- **UI 动作**：点产出项的 `<summary>`，展开或收起正文；成品默认展开，中间产物默认收起。
- **执行链路**：`renderOutputs()` 按 Pack 步骤识别成品与中间产物，构建 `<details>`（`popup.js:1299-1387`）。
- **交付物/结果**：纯文本正文可见；未登记字段会被标记“未登记字段”。

### P09 复制单个产出字段

- **真人意图**：把某个产出粘到别处。
- **UI 动作**：点产出项里的“复制”按钮。
- **执行链路**：`packOutputFields click` → `copyOutputField()` → `navigator.clipboard.writeText()`；失败走 `fallbackCopy()`（`popup.js:1404-1435`、`1498-1502`）。
- **交付物/结果**：剪贴板得到该字段全文；状态栏显示已复制或复制失败。

### P10 导出本次产出 JSON

- **真人意图**：把这次执行结果留档。
- **UI 动作**：点 `#export-output-btn`。
- **执行链路**：`exportOutputs()` → 产出平表追加 `_meta` → Blob + `<a download>` → `pack-output-<packId>-<时间>.json`（`popup.js:1469-1495`）。
- **交付物/结果**：下载一个带 Pack id、名称、执行时间、步数的 JSON 文件。

### P11 展开/收起多平台共创面板

- **真人意图**：在需要时才看平台列表，避免首屏被占满。
- **UI 动作**：点 `#multi-platform-toggle`。
- **执行链路**：`wirePanelToggle()` 同步 `aria-expanded` 与 `body.hidden`（`popup.js:532-548`）。
- **交付物/结果**：面板展开/收起；视觉状态与辅助技术状态一致。

### P12 查看平台就绪状态

- **真人意图**：知道哪些平台已打开、已登录，再决定勾选谁。
- **UI 动作**：打开 popup，或点平台“打开”后等待约 2.5 秒。
- **执行链路**：`probeMultiPlatformStates()` → `sendMessage({type:'PROBE_MULTI_PLATFORM_STATE'})` → `applyPlatformStates()` 更新徽标、动作按钮、默认勾选和提示（`popup.js:251-338`、`340-368`）。
- **交付物/结果**：平台行显示“已登录/未登录/未打开/检测中”；只默认勾已登录平台。

### P13 打开或切到平台页面

- **真人意图**：去登录某个平台，或把已开页面切到前台。
- **UI 动作**：点平台行的“打开/去登录”按钮。
- **执行链路**：`openPlatformPage()` → `sendMessage({type:'OPEN_PLATFORM_TAB', platformId})` → 后台新建/复用标签页 → 2.5 秒后重探状态（`popup.js:370-392`）。
- **交付物/结果**：对应平台标签页被打开或聚焦；状态栏提示登录后回来。

### P14 勾选参与共创的平台

- **真人意图**：选择本次并发注入发到哪些平台。
- **UI 动作**：勾选/取消平台行的 checkbox。
- **执行链路**：`change` → `updateMultiPlatformButtonState()`（`popup.js:116`、`396-413`）。
- **交付物/结果**：执行按钮启用/禁用；按钮下方显示“请先勾选至少一个平台”等可读原因。

### P15 填写共创主题

- **真人意图**：给所有被选平台同一个 prompt 主题。
- **UI 动作**：在 `#multi-platform-topic` 输入。
- **执行链路**：`input` → `updateMultiPlatformButtonState()`（`popup.js:516`）。
- **交付物/结果**：按钮在“有平台 + 有主题”时可点；缺主题时提示原因。

### P16 选择 Soul 风格

- **真人意图**：让共创按某种人设/风格共识输出。
- **UI 动作**：在 `#soulProfileSelect` 选择内置或自定义风格。
- **执行链路**：`change` → `persistSoulProfile()` → `chrome.storage.local.set({'pp.soulProfile': value})`（`popup.js:235-243`、`1793`）；执行时 `currentSoulProfile()` 传入消息。
- **交付物/结果**：风格选择被记住，下次打开仍是该项；执行时使用该风格。

### P17 并发执行多平台共创

- **真人意图**：一次把主题发到多个已选平台，并拿回共识结果。
- **UI 动作**：点 `#execute-multi-platform-btn`。
- **执行链路**：收集 `platformIds/topic/soulProfile` → `sendMessage({type:'EXECUTE_MULTI_PLATFORM', ...})`（`popup.js:460-514`、`476-484`）→ 后台三阶段共创 → 结果写入 `#multi-platform-result`。
- **交付物/结果**：成功时显示真实回复站点数与共识产出；失败显示原因；被设置页停用的平台会显示“已按设置跳过”。

### P18 展开/收起 Studio 面板

- **真人意图**：只在要生成音频、视频、幻灯片等产物时展开面板。
- **UI 动作**：点 `#studio-toggle`。
- **执行链路**：同 `wirePanelToggle()`（`popup.js:548`）。
- **交付物/结果**：Studio 面板展开/收起。

### P19 勾选 Studio 产物类型

- **真人意图**：选择要生成的 7 类产物（Audio、Video、Slides、Infographic、Mindmap、Flashcards、Briefing）。
- **UI 动作**：勾选/取消 7 个 `#studio-*` checkbox。
- **执行链路**：`change` → `getSelectedStudioTypes()` → `updateGenerateBtnState()`（`popup.js:1578-1601`、`1750-1753`）。
- **交付物/结果**：生成按钮启用/禁用；至少勾选一种才可生成。

### P20 填写 Studio 焦点

- **真人意图**：告诉 Studio 产物聚焦哪个主题。
- **UI 动作**：在 `#studio-focus-text` 输入。
- **执行链路**：生成时读取 `.value`（`popup.js:1717`），作为 `focus` 传入消息。
- **交付物/结果**：焦点文本随生成请求提交。

### P21 生成 Studio 产物

- **真人意图**：从当前 NotebookLM 笔记本生成所勾选的产物。
- **UI 动作**：点 `#generate-studio-btn`。
- **执行链路**：`resolveNotebookContext()` → `chrome.tabs.query` + `NotebookContext.parseNotebookUrl()` → `sendMessage({type:'GENERATE_STUDIO_ARTIFACTS', notebookId, contentTypes, focus})`（`popup.js:1696-1747`、`1728-1733`）。
- **交付物/结果**：状态区按 success/pending/simulated/error 三态显示；失败和模拟都会给出原因。

### P22 下载 Studio 产物

- **真人意图**：把已生成的产物保存到本地。
- **UI 动作**：点 Studio 状态项里的“下载 / 生成完成后可下载”链接。
- **执行链路**：`displayStudioStatus()` 只为 `^https?://` 的 `download_url` 建链接，设置 `target=_blank`、`rel=noopener`（`popup.js:1643-1691`）。
- **交付物/结果**：打开或下载后端给出的产物链接；相对路径与伪协议不会进入 href。

### P23 跨标签页同步 Pack 列表

- **真人意图**：在编辑器保存/删除/导入 Pack 后，回到弹窗能看到最新列表。
- **UI 动作**：在 pack-editor 完成保存/删除/导入，然后回到弹窗；弹窗无需再手点刷新。
- **执行链路**：后台写入 `storage.local.packs` → popup 的 `chrome.storage.onChanged` → 120ms 去抖 → `loadPacks()`（`popup.js:1777-1790`）。
- **交付物/结果**：弹窗列表自动更新，并显示“另一个窗口更新了 Pack，列表已同步”。

## 3. settings：23 条交互链

### S01 打开设置页，加载全部设置态

- **真人意图**：进入设置页，看到当前平台开关、执行参数、历史、重复 Pack 和高级状态。
- **UI 动作**：从 popup 点“设置”，或浏览器打开扩展选项页。
- **执行链路**：`init()` → `loadSettings()` → `chrome.storage.sync.get('promptPackSettings')`；`refreshDuplicateState()` → `REFRESH_PACKS`；`initRunHistory()` → `GET_RUN_HISTORY`；`advanced-cards.js` 自动 `refreshAdvancedCards()`；`PageNav.registerSelf()`（`settings.js:697-795`、`advanced-cards.js:300`）。
- **交付物/结果**：9 个平台开关、3 个执行参数、执行历史列表、重复 Pack 状态、高级能力卡片状态。

### S02 切换平台开关

- **真人意图**：启用或停用某个已存在的模型服务网页源。
- **UI 动作**：勾选/取消 `platform-gemini`、`platform-duck`、`platform-kimi`、`platform-qianwen`、`platform-chatglm`、`platform-longcat`、`platform-yuanbao`、`platform-yiyan`、`platform-deepseek`。
- **执行链路**：checkbox 本身无即时 handler；保存时 `saveSettings()` 遍历 `PLATFORM_TOGGLES` 读取 `.checked`（`settings.js:102-106`）。
- **交付物/结果**：界面勾选态改变；**必须点保存才生效**。

### S03 输入并纠偏 timeout

- **真人意图**：设置执行超时。
- **UI 动作**：在 `#timeout` 输入数字，移开焦点。
- **执行链路**：`blur → clampOnBlur()`，允许区间外的值被夹回并记录说明（`settings.js:161-182`、`774-777`）。
- **交付物/结果**：输入框显示合法值；状态栏说“已调整为 …”；保存时说明跟随保存结果出现。

### S04 输入并纠偏 retries

- **真人意图**：设置失败重试次数。
- **UI 动作**：在 `#retries` 输入数字，移开焦点。
- **执行链路**：同 `clampOnBlur()`，映射表指向 `EXECUTION_LIMITS.retries`（`settings.js:163-167`）。
- **交付物/结果**：合法重试次数与纠偏说明。

### S05 输入并纠偏 retry-delay

- **真人意图**：设置重试间隔。
- **UI 动作**：在 `#retry-delay` 输入数字，移开焦点。
- **执行链路**：同 `clampOnBlur()`，映射表指向 `EXECUTION_LIMITS.retryDelay`（`settings.js:163-167`）。
- **交付物/结果**：合法间隔与纠偏说明。

### S06 保存设置

- **真人意图**：让平台开关和执行参数立即生效。
- **UI 动作**：点 `#save-btn`。
- **执行链路**：`validateExecutionInput()` → `chrome.storage.sync.set({promptPackSettings})` → `sendMessage({type:'SETTINGS_UPDATED', settings})`（`settings.js:82-118`）。
- **交付物/结果**：设置写入 sync storage；Service Worker 立即收到更新，不必等下次唤醒；状态栏显示已保存或校验失败。

### S07 自动检查重复 Pack

- **真人意图**：打开设置页就看到 storage 里是否有重复 Pack。
- **UI 动作**：进入设置页，或取消清理后自动重查。
- **执行链路**：`refreshDuplicateState()` → `sendMessage({type:'REFRESH_PACKS'})` → `renderDuplicateState()`（`settings.js:255-263`）。
- **交付物/结果**：重复条目数量、具体 id、清理动作区显示状态。

### S08 第一次点“清理重复条目”

- **真人意图**：进入确认态，避免误删。
- **UI 动作**：点 `#cleanup-duplicates-btn` 第一次。
- **执行链路**：`armCleanup()` 设置 `pendingCleanup`，改写按钮为确认态，取消按钮出现（`settings.js:266-275`、`703-708`）。
- **交付物/结果**：按钮变成“确认清理 N 条”，提示“不可撤销”。

### S09 取消清理重复

- **真人意图**：反悔，不删重复 Pack。
- **UI 动作**：点 `#cancel-cleanup-btn`。
- **执行链路**：`setCleanupArmed(false)` → 重查重复状态（`settings.js:709-715`）。
- **交付物/结果**：退出确认态，重复 Pack 未被删除。

### S10 第二次点“确认清理重复”

- **真人意图**：真正删除重复条目。
- **UI 动作**：点确认态下的 `#cleanup-duplicates-btn`。
- **执行链路**：`runCleanup()` → `sendMessage({type:'CLEANUP_DUPLICATE_PACKS'})` → 根据回执刷新或报错（`settings.js:277-307`）。
- **交付物/结果**：状态栏显示已清理条数与剩余 Pack 数；失败时保留错误说明。

### S11 自动加载执行历史

- **真人意图**：查看每次 Pack 执行的结果留档。
- **UI 动作**：进入设置页。
- **执行链路**：`refreshRunHistory()` → `sendMessage({type:'GET_RUN_HISTORY'})` → `renderRunHistory()`（`settings.js:625-637`、`694`）。
- **交付物/结果**：历史列表显示 Pack 名、时间、状态、步数、耗时；空态提示去 popup 运行。

### S12 导出单条执行历史

- **真人意图**：把某一次执行的产出留档。
- **UI 动作**：点历史条目里的“导出”。
- **执行链路**：事件委托 `data-export-run` → `exportRun()` → `buildRunExport()` → Blob 下载（`settings.js:515-530`、`674-677`）。
- **交付物/结果**：下载 `pack-output-<packId>-<时间>.json`，含产出平表与 `_meta`。

### S13 导出全部执行历史

- **真人意图**：一次性备份所有执行记录。
- **UI 动作**：点 `#export-all-history-btn`。
- **执行链路**：`exportAllRuns()` → `buildHistoryBundle()` → Blob 下载（`settings.js:539-556`、`681`）。
- **交付物/结果**：下载 `pack-history-<N>runs-<时间>.json`，含 summary 与 runs 数组。

### S14 第一次点“清空执行历史”

- **真人意图**：进入确认态。
- **UI 动作**：点 `#clear-history-btn` 第一次。
- **执行链路**：`armClearHistory()` 设置 `pendingClearHistory`，改写按钮，取消按钮出现（`settings.js:639-646`、`683-686`）。
- **交付物/结果**：按钮变成“确认清空 N 条”，提示不可撤销。

### S15 取消清空执行历史

- **真人意图**：反悔，保留历史。
- **UI 动作**：点 `#cancel-clear-history-btn`。
- **执行链路**：`setClearHistoryArmed(false)` → `refreshRunHistory()`（`settings.js:687-691`）。
- **交付物/结果**：退出确认态，历史未被删除。

### S16 第二次点“确认清空执行历史”

- **真人意图**：真正清空历史。
- **UI 动作**：点确认态下的 `#clear-history-btn`。
- **执行链路**：`runClearHistory()` → `sendMessage({type:'CLEAR_RUN_HISTORY'})` → 再读历史（`settings.js:648-667`）。
- **交付物/结果**：状态栏显示已清空条数；历史列表变为空态。

### S17 复制协作状态命令

- **真人意图**：拿到可在终端执行的协作状态检查命令。
- **UI 动作**：点 `#copyOrchCmdBtn`。
- **执行链路**：`advanced-cards.js` → `copyAdvText(ADV_COMMANDS.orchestration, '协作状态命令')`（`advanced-cards.js:289-291`）。
- **交付物/结果**：命令进入剪贴板，页面给出复制反馈。

### S18 复制研究检测命令

- **真人意图**：拿到研究能力检测命令。
- **UI 动作**：点 `#copyResearchCmdBtn`。
- **执行链路**：`copyAdvText(ADV_COMMANDS.research, '研究检测命令')`（`advanced-cards.js:292-294`）。
- **交付物/结果**：命令进入剪贴板。

### S19 复制 Hook 复核命令

- **真人意图**：拿到 Hook 状态复核命令。
- **UI 动作**：点 `#copyHooksCmdBtn`。
- **执行链路**：`copyAdvText(ADV_COMMANDS.hooks, 'Hook 复核命令')`（`advanced-cards.js:295-297`）。
- **交付物/结果**：命令进入剪贴板。

### S20 重新检测高级能力状态

- **真人意图**：确认本机协作与 Hook 服务是否可用。
- **UI 动作**：点 `#advRefreshBtn`。
- **执行链路**：`refreshAdvancedCards()` → `Promise.all([fetch('/api/orchestration/status'), fetch('/api/hooks/status')])` → 渲染两张可检测卡片；研究卡固定“未检测”（`advanced-cards.js:239-270`、`298`）。
- **交付物/结果**：高级卡片显示已安装/未安装、未知、超时或后端不可达等状态。

### S21 打开 Pack 编辑器

- **真人意图**：管理 Pack。
- **UI 动作**：点 `#openPackEditorBtn`。
- **执行链路**：`openEditor('pack-editor.html')` 拼接 `?from=settings` → `PageNav.openOrFocus()`，缺 PageNav 时 `tabs.create()`（`settings.js:725-730`、`762-772`）。
- **交付物/结果**：打开或聚焦 Pack 编辑器；编辑器“返回”按钮为“← 返回设置”。

### S22 导入 Pack 直达

- **真人意图**：跳过列表页，直接进导入区。
- **UI 动作**：点 `#importPackBtn`。
- **执行链路**：`openEditor('pack-editor.html?action=import')` → 拼成 `?action=import&from=settings` → 编辑器 `applyActionFromQuery()` 展开导入区并聚焦 `#importBtn`（`settings.js:739-744`、`762-772`；`pack-editor.js:228-242`）。
- **交付物/结果**：编辑器打开即处于导入准备态，状态栏提示选择 JSON。

### S23 打开风格编辑器

- **真人意图**：查看、新建、编辑或删除自定义风格。
- **UI 动作**：点 `#openStyleEditorBtn`。
- **执行链路**：`openEditor('style-editor.html')` → `?from=settings` → `PageNav.openOrFocus()`（`settings.js:746-751`、`762-772`）。
- **交付物/结果**：打开或聚焦风格编辑器。

## 4. pack-editor：32 条交互链

### K01 打开 Pack 编辑器

- **真人意图**：进入 Pack 管理界面。
- **UI 动作**：从 popup 点“管理 Pack”，或从设置页点“打开/导入”。
- **执行链路**：`applyBackTarget()` 根据 `?from` 决定按钮文案 → `PageNav.registerSelf()` → `loadPacks()` → `GET_ALL_PACKS` → `renderPackList()`；若 `?action=import` 则 `applyActionFromQuery()`（`pack-editor.js:279-298`、`906-1009`）。
- **交付物/结果**：Pack 卡片列表；空态提示“新建”；导入直达时导入区已展开。

### K02 返回/完成

- **真人意图**：离开编辑器，回到来源页或关闭本页。
- **UI 动作**：点 `#backBtn`；若表单脏则先确认。
- **执行链路**：`confirmLeaveIfDirty()` → `PageNav.leaveEditor(editorFrom)`；popup 来源关闭本 tab，设置来源聚焦/返回设置页（`pack-editor.js:938-961`）。
- **交付物/结果**：离开编辑器；未保存修改会在确认后才被丢弃。

### K03 刷新 Pack 列表

- **真人意图**：重新读一次后台 Pack 状态。
- **UI 动作**：点 `#refreshBtn`。
- **执行链路**：`sendMessage({type:'REFRESH_PACKS'})` → 检查回执 → `loadPacks()` → `GET_ALL_PACKS`（`pack-editor.js:963-981`）。
- **交付物/结果**：列表更新；失败时状态栏停在“刷新失败”，不再假成功。

### K04 新建 Pack

- **真人意图**：从空白表单创建一个新的 Pack。
- **UI 动作**：点 `#newPackBtn`。
- **执行链路**：`openEditor()` → 编辑器区显示、列表隐藏 → `clearForm()` → 默认一个 `analysis` 步骤 → `renderSteps()`（`pack-editor.js:410-416`、`471-489`、`983`）。
- **交付物/结果**：空白表单，Pack 类别默认 `custom`，步骤区有默认步骤。

### K05 编辑已有 Pack

- **真人意图**：修改某个 Pack 的元数据、步骤或分支。
- **UI 动作**：点 Pack 卡片上的“编辑”。
- **执行链路**：`openEditor(pack)` → `populateForm(pack)` → 回填 `#packId/#packName/#packDescription/#packCategory/#workflowJson` 与 `currentSteps`（`pack-editor.js:394-397`、`410-416`、`450-466`）。
- **交付物/结果**：编辑器显示该 Pack 的现有内容。

### K06 从卡片删除 Pack

- **真人意图**：删除列表里的某个 Pack。
- **UI 动作**：点 Pack 卡片上的“删除”，在浏览器确认框中点确定。
- **执行链路**：`deletePack(packId)` → `confirm()` → `sendMessage({type:'DELETE_PACK', packId})` → 关闭编辑器 → `loadPacks()`（`pack-editor.js:398-402`、`561-585`）。
- **交付物/结果**：Pack 被删除，列表刷新并显示“删除成功”。

### K07 从编辑器删除 Pack

- **真人意图**：在编辑当前 Pack 时直接删除它。
- **UI 动作**：点编辑器里的 `#deleteBtn`，确认。
- **执行链路**：`deleteBtn click` → 取 `currentEditingPack.metadata.pack_id` → 同一个 `deletePack()` 链路（`pack-editor.js:57-66`）。
- **交付物/结果**：与卡片删除一致；这条路径曾有“按钮显示但没绑事件”的历史缺陷，现已接线。

### K08 勾选 Pack 以供导出选中

- **真人意图**：只导出自己勾中的自定义 Pack。
- **UI 动作**：勾选/取消卡片上的 `.pack-select`。
- **执行链路**：事件 `stopPropagation()` 防止误触编辑/删除；`getSelectedPackIds()` 从 `.pack-select:checked` 读取 id，默认 Pack 的勾选框禁用（`pack-editor.js:343-352`、`645-659`）。
- **交付物/结果**：形成“导出选中”的 id 集合。

### K09 输入 Pack 元数据

- **真人意图**：定义 Pack 的 id、显示名、描述和类别。
- **UI 动作**：输入 `#packId`、`#packName`、`#packDescription`，选择 `#packCategory`。
- **执行链路**：表单 `input/change` 捕获阶段 → `markDirty()`；保存时统一读入 `metadata`（`pack-editor.js:987-992`、`504-532`）。
- **交付物/结果**：表单进入脏态；保存时写入 Pack 元数据。

### K10 填写兼容目标版本

- **真人意图**：生成针对特定目标版本的兼容性检查命令。
- **UI 动作**：在 `#compatTarget` 输入目标版本。
- **执行链路**：`buildCompatCommand()` 读取该值；为空时复制链会拒绝执行并聚焦输入框（`pack-editor.js:183-194`）。
- **交付物/结果**：命令参数就绪；空值时状态栏明确说“没有目标版本就没有可执行命令”。

### K11 复制兼容性检查命令

- **真人意图**：拿到可执行的兼容性检查命令。
- **UI 动作**：点 `#copyCompatCmdBtn`。
- **执行链路**：`copyCompatCommand()` → 校验目标版本 → `buildCompatCommand()` → 页面显示命令 → `navigator.clipboard.writeText()`（`pack-editor.js:183-214`、`999`）。
- **交付物/结果**：剪贴板得到命令；状态栏回显完整命令串，便于三方比对。

### K12 添加步骤

- **真人意图**：给 Pack 工作流增加一个步骤。
- **UI 动作**：点 `#addStepBtn`。
- **执行链路**：`addStep()` → `currentSteps.push()` 默认 `analysis` 步骤 → `renderSteps()` → `markDirty()`（`pack-editor.js:1142-1155`、`1552`）。
- **交付物/结果**：步骤列表出现新卡片；状态栏显示新步骤 id。

### K13 修改步骤字段

- **真人意图**：设置步骤类型、id、名称、输出字段、next_step、on_error 等。
- **UI 动作**：在步骤卡片内改带 `data-step` / `data-field` 的输入框或下拉框。
- **执行链路**：`stepsList change` → `updateStepField()` → 更新 `currentSteps[index][field]` → `syncStepsToJson()`（`pack-editor.js:1457-1465`、`1173-1178`、`1240-1243`）。
- **交付物/结果**：可视化编辑结果与 JSON 文本保持一致；表单变脏。

### K14 删除步骤

- **真人意图**：移除一个步骤。
- **UI 动作**：点步骤卡片的“删除步骤”，确认。
- **执行链路**：`stepsList click` → `deleteStep(index)` → `confirm()` → `currentSteps.splice()` → `renderSteps()`（`pack-editor.js:1499-1503`、`1160-1168`）。
- **交付物/结果**：步骤从列表消失；表单变脏。

### K15 添加分支

- **真人意图**：给某一步增加条件跳转。
- **UI 动作**：点步骤卡片的“添加分支”。
- **执行链路**：`addBranch(stepIndex)` → 默认 `regex_match`、目标为第一步、`pattern:''`、`flags:'i'` → `renderSteps()`（`pack-editor.js:1493-1497`、`1183-1199`）。
- **交付物/结果**：该步骤下出现分支条件区。

### K16 修改分支条件类型

- **真人意图**：决定用正则、包含、等于还是阈值等条件。
- **UI 动作**：改 `.condition-type-select`。
- **执行链路**：`stepsList change` → `updateBranchField()`；切到 `regex_match` 时初始化 `regex_config`（`pack-editor.js:1475-1486`、`1214-1224`）。
- **交付物/结果**：分支区按条件类型显示匹配值或正则配置。

### K17 修改分支目标步骤

- **真人意图**：决定条件成立后跳到哪一步。
- **UI 动作**：改 `.target-step-select`。
- **执行链路**：同 `updateBranchField()`，写入 `branch.target_step`（`pack-editor.js:1475-1486`、`1214-1224`）。
- **交付物/结果**：分支目标更新；保存校验会要求它非空。

### K18 修改匹配值与否定开关

- **真人意图**：定义 contains/equals/threshold 的匹配值，或取反。
- **UI 动作**：输入 `.condition-value-input`，勾选 `.negate-checkbox`。
- **执行链路**：`stepsList change` → `updateBranchField()`；`negate` 写布尔值，其他写字符串（`pack-editor.js:1475-1486`、`1481-1485`）。
- **交付物/结果**：分支条件更新；表单变脏。

### K19 修改正则模式和标志

- **真人意图**：配置正则匹配分支。
- **UI 动作**：输入 `.regex-pattern` 和 `.regex-flags`。
- **执行链路**：`stepsList change` → `updateBranchRegex()` → 写入 `branch.regex_config.pattern / flags`（`pack-editor.js:1467-1473`、`1229-1238`）。
- **交付物/结果**：正则配置更新；保存校验会要求 pattern 非空。

### K20 展开正则测试区

- **真人意图**：在保存前先验证正则是否能匹配样例。
- **UI 动作**：点分支里的“测试”。
- **执行链路**：`stepsList click` → 给 `#regex-result-<step>-<branch>` 加 `visible`（`pack-editor.js:1512-1522`）。
- **交付物/结果**：测试输入与结果区出现。

### K21 输入正则测试文本

- **真人意图**：用具体文本验证当前正则。
- **UI 动作**：在 `.regex-test-input` 输入。
- **执行链路**：`stepsList input` → `showRegexTestResult()` → `testRegex()` → 显示匹配/未匹配/错误（`pack-editor.js:1526-1535`、`1266-1320`）。
- **交付物/结果**：即时显示匹配内容、捕获组或正则错误。

### K22 删除分支

- **真人意图**：移除一个条件分支。
- **UI 动作**：点分支里的“删除”。
- **执行链路**：`stepsList click` → `deleteBranch()` → `branches.splice()` → `renderSteps()`（`pack-editor.js:1505-1510`、`1204-1209`）。
- **交付物/结果**：分支从步骤中消失；表单变脏。

### K23 展开 JSON 视图

- **真人意图**：直接看或改工作流 JSON。
- **UI 动作**：勾选 `#showJsonToggle`。
- **执行链路**：`change` → 显示 `#workflowJson` → `syncStepsToJson()` 把 `currentSteps` 序列化进去（`pack-editor.js:1539-1544`）。
- **交付物/结果**：JSON 文本框出现，内容与可视化步骤同步。

### K24 手工编辑 JSON

- **真人意图**：用 JSON 方式精确修改步骤结构。
- **UI 动作**：在 `#workflowJson` 输入/改完移开焦点。
- **执行链路**：`change` → `parseStepsFromJson()` → `currentSteps = workflow.steps` → `renderSteps()`（`pack-editor.js:1547-1549`、`1248-1256`）。
- **交付物/结果**：可视化步骤按 JSON 重建；非法 JSON 只记控制台错误，不会静默保存成坏数据。

### K25 保存 Pack

- **真人意图**：把当前表单落成一个新 Pack 或更新已有 Pack。
- **UI 动作**：点 `#saveBtn` 或提交表单。
- **执行链路**：`savePack()` → `validatePack()` → 读取元数据与 workflow（JSON 视图优先）→ `CREATE_PACK` 或 `UPDATE_PACK` → 关闭编辑器 → `loadPacks({prefix:'保存成功!，'})`（`pack-editor.js:494-556`、`985`）。
- **交付物/结果**：Pack 持久化；列表刷新；最终状态栏一句说清“保存成功 + 已加载 N 个”。

### K26 保存失败校验反馈

- **真人意图**：知道为什么保存没成功，并快速定位错处。
- **UI 动作**：在有错误的表单上点保存。
- **执行链路**：`validatePack()` → `markFieldError()` 给字段加 `.error` 和 `aria-invalid` → `showValidationErrors()` 聚焦/滚动到第一个错处（`pack-editor.js:1328-1400`、`1408-1448`）。
- **交付物/结果**：状态栏列出所有错误，第一个错误字段标红并获得焦点。

### K27 取消编辑

- **真人意图**：显式放弃当前编辑，回到列表。
- **UI 动作**：点 `#cancelBtn`。
- **执行链路**：`closeEditor()` 隐藏编辑器、清空 `currentEditingStyle` 类表单状态并清脏（`pack-editor.js:984`、`437-466`）。
- **交付物/结果**：编辑器关闭，回到 Pack 列表。

### K28 导出全部 Pack

- **真人意图**：备份所有 Pack。
- **UI 动作**：点 `#exportAllBtn`。
- **执行链路**：`exportAllPacks()` → `sendMessage({type:'EXPORT_PACKS'})` → `downloadJSON()`（`pack-editor.js:590-606`、`664-681`、`994`）。
- **交付物/结果**：下载 `prompt-packs-<日期>.json`。

### K29 导出选中 Pack

- **真人意图**：只备份自己勾选的自定义 Pack。
- **UI 动作**：点 `#exportSelectedBtn`。
- **执行链路**：`getSelectedPackIds()` → `sendMessage({type:'EXPORT_PACKS', packIds})` → `downloadJSON()` → 状态栏列出导出 id（`pack-editor.js:611-643`、`994-995`）。
- **交付物/结果**：下载 `selected-packs-<日期>.json`；未勾选时状态栏提示“请先选择 Pack”。

### K30 选择导入文件

- **真人意图**：从本地 JSON 文件导入 Pack。
- **UI 动作**：点 `#importBtn` 选择文件，或由 `?action=import` 聚焦后选择。
- **执行链路**：`importFile.click()` → `change → handleFileUpload()` → `FileReader` → `JSON.parse()` 只做语法检查 → 显示导入选项并启用确认按钮（`pack-editor.js:686-724`、`996-997`）。
- **交付物/结果**：文件名显示在状态栏；导入策略区和确认导入按钮可用。

### K31 选择合并策略

- **真人意图**：决定导入时合并还是覆盖。
- **UI 动作**：点 `input[name="mergeStrategy"]` 中的“合并/覆盖”。
- **执行链路**：`confirmImport()` 读取 `querySelector('input[name="mergeStrategy"]:checked').value`（`pack-editor.js:814`）。
- **交付物/结果**：策略随 `IMPORT_PACKS` 消息提交。

### K32 确认导入

- **真人意图**：把文件中的 Pack 导入后台。
- **UI 动作**：点 `#confirmImportBtn`。
- **执行链路**：`sendMessage({type:'IMPORT_PACKS', jsonData, mergeStrategy})` → 汇总 imported/skipped/errors/foldedDuplicates → 先 `loadPacks()` 再报结果（`pack-editor.js:808-860`、`998`）。
- **交付物/结果**：Pack 进入 storage；列表刷新；状态栏同时说明进来几个、跳过几个、失败几个、折叠几条历史重复。

## 5. style-editor：13 条交互链

### T01 打开风格编辑器并加载风格

- **真人意图**：查看内置风格和自定义风格。
- **UI 动作**：从设置页点“打开风格编辑器”。
- **执行链路**：`loadStyles()` → `requestStyle(GET /api/soul/styles)` → `renderStyleGrid()`；失败则 `renderBackendDown()`（`style-editor.js:144-157`、`245-295`、`648`）。
- **交付物/结果**：风格卡片网格；后端不可达时显示“后端没有启动”、启动命令、复制与重试按钮。

### T02 后端不可达时复制启动命令

- **真人意图**：按页面指引启动本机后端。
- **UI 动作**：在后端不可达空态点“复制启动命令”。
- **执行链路**：动态按钮 `#copyBackendCmdBtn` → `navigator.clipboard.writeText(BACKEND_START_CMD)` → Toast（`style-editor.js:212-228`）。
- **交付物/结果**：启动命令进入剪贴板；Toast 显示已复制或失败提示。

### T03 后端不可达时重试

- **真人意图**：后端刚启动后重新拉风格列表。
- **UI 动作**：点“重试”。
- **执行链路**：动态按钮 `#retryBackendBtn` → Toast“正在重新连接…” → `loadStyles()`（`style-editor.js:230-239`）。
- **交付物/结果**：重新尝试 GET `/api/soul/styles`；成功则回到风格网格。

### T04 打开预设风格

- **真人意图**：查看某个内置风格的内容和效果。
- **UI 动作**：点铺满风格卡片的透明按钮（aria-label 为“编辑风格：…”）。
- **执行链路**：`openEditor(style)` → 回填六个字段 → 预设时禁用所有输入、禁用保存、隐藏删除，显示常驻“预设只读”说明（`style-editor.js:285-291`、`297-404`）。
- **交付物/结果**：只读编辑态，标题“查看风格”，字段灰掉且有解释。

### T05 打开自定义风格

- **真人意图**：修改某个自定义风格。
- **UI 动作**：点自定义风格卡片。
- **执行链路**：`openEditor(style)` → `enableForm()` → 显示删除按钮 → 更新预览（`style-editor.js:384-392`）。
- **交付物/结果**：可编辑表单，标题“编辑风格”，删除按钮可见。

### T06 重复点同一张风格卡

- **真人意图**：确认自己当前看的就是这张卡，不希望数据被重置。
- **UI 动作**：再次点当前已打开的同名风格卡。
- **执行链路**：`alreadySame` 分支 → 只显示 Toast，不调用 `populateForm()`（`style-editor.js:324-333`）。
- **交付物/结果**：表单内容保持不变；Toast 说明“正在查看/编辑：…”。

### T07 创建新风格

- **真人意图**：从空白表单创建自定义风格。
- **UI 动作**：点 `#createBtn`。
- **执行链路**：`openEditor(null)` → 若已在空白新建态且脏则确认丢弃 → `clearForm()` → `enableForm()` → 聚焦 `#styleName`（`style-editor.js:300-416`、`590`）。
- **交付物/结果**：空白表单；重复点击会给出“已在新建表单中”或“已清空未保存内容”的准确反馈。

### T08 编辑风格字段

- **真人意图**：设置风格名、显示名、前缀、后缀、基调、关键词。
- **UI 动作**：输入 `#styleName`、`#displayName`、`#stylePrefix`、`#styleSuffix`、`#styleTone`、`#styleKeywords`。
- **执行链路**：表单 `input/change` 捕获阶段 → `markDirty()`（`style-editor.js:637-640`）。
- **交付物/结果**：表单进入脏态，返回时会触发确认。

### T09 实时预览前后缀

- **真人意图**：立即看到风格前缀/后缀套在示例问题上的效果。
- **UI 动作**：输入 `#stylePrefix` 或 `#styleSuffix`。
- **执行链路**：`input → updatePreview()` → `#previewStyled.textContent = prefix + original + suffix`（`style-editor.js:473-485`）。
- **交付物/结果**：预览区实时更新。

### T10 保存风格

- **真人意图**：创建自定义风格，或更新已有自定义风格。
- **UI 动作**：点 `#saveBtn` 或提交表单。
- **执行链路**：`saveStyle()` → 组装 `styleData` → 新建走 `POST /api/soul/styles`，编辑自定义走 `PUT /api/soul/styles/{oldName}` → Toast → 关闭编辑器 → `loadStyles()`（`style-editor.js:490-539`、`635`）。
- **交付物/结果**：风格写入本机后端；列表刷新；失败时 Toast 分类说明未启动/网络/校验/服务端/其他。

### T11 删除自定义风格

- **真人意图**：删除一个自定义风格。
- **UI 动作**：点 `#deleteBtn`，在确认框中点确定。
- **执行链路**：`deleteStyle()` → `confirm()` → `DELETE /api/soul/styles/{name}` → Toast → 关闭编辑器 → `loadStyles()`（`style-editor.js:544-567`、`634`）。
- **交付物/结果**：风格从后端删除；列表刷新；预设风格的删除按钮隐藏，无法触发此链。

### T12 取消编辑

- **真人意图**：显式放弃当前表单，不保存。
- **UI 动作**：点 `#cancelBtn`。
- **执行链路**：`closeEditor()` 移除编辑/预览面板的 active 态、清空 `currentEditingStyle`、清空六个字段与预览、`formDirty = false`（`style-editor.js:462-468`、`591`）。
- **交付物/结果**：编辑面板关闭，表单清空；因为这是显式放弃，不再弹脏表单确认。

### T13 返回设置页

- **真人意图**：从风格编辑器回到来源设置页。
- **UI 动作**：点 `#backBtn`；若表单脏则先在确认框中点确定。
- **执行链路**：`formDirty && !confirm(...)` 时中止 → `goBackToSettings()` → `PageNav.leaveEditor('settings')`；缺 PageNav 时 `chrome.tabs.update()` 到 `settings.html`，再失败则 `window.close()`（`style-editor.js:597-614`、`629-633`）。
- **交付物/结果**：聚焦/返回设置页 tab，或降级为关闭本页；未保存修改只在确认后丢弃。

## 6. 跨页与旁路链（不重复计数）

- **编辑器 → popup 自动同步**：pack-editor 的保存/删除/导入写 `storage.local.packs`；popup 通过 `storage.onChanged` 自动重载。对应 P23，不另计。
- **设置页 → 编辑器聚焦复用**：settings 与 popup 打开编辑器都走 `PageNav.openOrFocus`，已有 tab 就聚焦，避免重复 tab。对应 S21/S22/P04。
- **编辑器 → 设置页返回**：pack-editor 与 style-editor 都用 `PageNav.leaveEditor('settings')`，找回设置页 tab 而不是新建。对应 K02/T12。
- **风格编辑器 → popup 风格下拉**：popup 的自定义风格来自 `GET /api/soul/styles`；style-editor 保存后，下次打开 popup 会看到新风格。对应 T10 + P01/P16。
- **设置平台开关 → 多平台执行**：设置页停用某源后，popup 的 `EXECUTE_MULTI_PLATFORM` 回执会出现 `skippedDisabledPlatforms`。对应 S02/S06 + P17。

## 7. 事实校正与容易误判处

1. **pack-editor 实际是 5 种步骤类型**：`local`、`analysis`、`generation`、`validation`、`fusion`。不是口头常说的 6 种。
2. **`pack-field-labels.js` 不在 pack-editor.html 加载**：它只服务 popup 的 Pack 输入/输出显示名。Pack 编辑器里的步骤字段是自己的表单模型。
3. **settings 页没有 NotebookLM 集成开关**：`notebook-context.js` 只在 popup 加载；设置页高级区只有 orchestration/research/hooks 三张卡，其中研究卡只有复制命令。
4. **style-editor.html 内 0 个 `data-testid`**：自动化若依赖 testid，会误判该页“没有控件”。本页也没有 `chrome.runtime.sendMessage`，风格数据只走本机 HTTP API；唯一本地 storage 使用是 `page-nav.js` 的 `chrome.storage.session['pp.openPages']`。
5. **平台数量有三套口径，不要混用**：`tests/platforms.mjs` 10 个测试平台；settings 页 9 个开关（少 `stepfun`）；popup 多平台共创 UI 只有 4 个目标（`yuanbao`、`chatglm`、`yiyan`、`deepseek`）。
6. **勾选/取消不是新增/删除源**：设置页只控制启用/停用。真正新增或删除模型服务网页源需要 manifest host permissions/matches、adapter、content-script selector、service-worker registry、fixture、测试清单、冻结白名单和对外文档同步。
7. **style-editor 无 testid、pack-editor 无 pack-field-labels.js、settings 无 NotebookLM 开关**：这些是代码事实校正，不是本轮发现的新缺陷。

## 8. 交付定位

- 报告：`collaboration/results/RESULT-UI-HUMAN-INTERACTION-CHAINS-2026-11-29.md`
- 依据源码：`chrome-extension/public/{popup,settings,pack-editor,style-editor}.{html,js}`、`settings-shared.js`、`advanced-cards.js`、`page-nav.js`
- 状态：完成；未改产品代码；未跑门禁；未提交。
