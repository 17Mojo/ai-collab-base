# RESULT — 第一个使用者视角：扩展真人操作走查（主题：开源项目 REA 是什么？代码分析并评估上下限）

- **状态**: completed
- 日期：2026-11-25 08:34–09:05（GMT+8）
- 执行者：WorkBuddy（Agent 模式，用户授权：「你是第一个扩展使用者，使用 Playwright（或 CDP）模拟点按和输入，在扩展页面模拟真人操作」）
- 工作区：`/Users/raymondna/Documents/AI-collab/ai-collab-base`
- 执行时 HEAD：`8f4d792`（改动前）
- 本轮提交：`23aea88`（N166/N167）→ `bb24536`（N172/N173）→ `8f740fd`（N174/N175 + 变异门禁加固）
- 主题：**开源项目 REA 是什么？代码分析并评估上下限**
- 范围：`popup.html` 真人操作 + 活跃白名单单站（`yuanbao`）；冷冻三站零触碰，全程不带 `ALLOW_FROZEN`

## 总判

| 走法 | 前提 | 结果 |
|---|---|---|
| **A · 无 AI 标签页** | 活动标签页不是受支持的 AI 站点 | ❌ 点运行后 **3 秒失败**；真实现象，但**本轮那个 tabId 本身是观测方式造成的自指**（见下方「一处失真」） |
| **B · 接元宝** | 活动标签页 = `yuanbao.tencent.com` | ✅ **97 秒跑完 8 步**，8 个产出字段非空，复制按钮可用（剪贴板 39 字） |

**A 不是 B 的备用路径，A 是新人第一次点的默认路径。** 本轮把它当作要记录的现象，而不是要绕开的错误。

### 本轮结论（六条）

| # | 判定 | 级别 | 处理 |
|---|---|---|---|
| F1 | popup 状态栏**失败态无视觉区分**：`.status.error` 早就在 theme.css 里，popup 版 `updateStatus` 只写 textContent | P2 | ✅ **已修**（N166）：加语义类 + 4 条门禁 + 2 条变异锚 |
| F2 | 「Pack 的 AI 步骤投递到**当前标签页**」这一前提，**界面上从没说过** | P2 | ✅ **已修**（N167）：Pack 输入面板加一行说明 |
| F3 | 失败文案把**裸 tabId** 抛给用户，且「请确认**该页面**…」无指代 | P3 | ⬜ 登记为 N168（open），本轮未改 |
| F4 | AI 步骤产出**没有成品化收口**：提示词写了「只输出这一句开头」，模型仍追加「要不要我接着…」，被原样收进字段 | P3 | ⬜ 登记为 N169（open） |
| F5 | 中间产物（`topic_info`，34 字输入回显）被当成品展示，8 个产出块里 1 个是噪音 | P3 | ⬜ 登记为 N170（open） |
| F6 | Pack 里 `ai_models: ["qianwen"]` 是**死字段**：`src/` `public/` 零引用，实际投递看用户当前标签页 | P3 | ⬜ 登记为 N171（open） |
| — | `.pack-badge`「两个 Pack 都显示已选」**已排除**：CSS 按 `.pack-item.selected` 控 display，视觉正确 | — | 撤回上一轮的疑点 |

## 执行命令

```bash
# 前置：常驻浏览器 host（127.0.0.1:9223）与本地后端（8000）
cd chrome-extension
node tests/real-machine/browser-host.mjs serve          # host=200
cd ../local-backend && PYTHONPATH=.. uvicorn app.main:app --port 8000   # root=200，/api/execute-pack 在册

# A · 无 AI 标签页（新人默认路径）
cd chrome-extension
MODE=no-tab WAIT_SEC=30 \
  FIRST_USER_OUT=.runtime/evidence/first-user-2026-11-25/run-no-tab \
  node tests/real-machine/first-user-session.mjs

# B · 接元宝（正确前提）
MODE=with-tab PLATFORM=yuanbao WAIT_SEC=900 \
  FIRST_USER_OUT=.runtime/evidence/first-user-2026-11-25/run-with-tab \
  node tests/real-machine/first-user-session.mjs

# 修复后复跑 A，确认状态栏语义色在真页面生效
npm run build      # 门禁与 host 都读 dist/，改 public/ 不 build 等于没改
MODE=no-tab WAIT_SEC=30 \
  FIRST_USER_OUT=.runtime/evidence/first-user-2026-11-25/run-no-tab-after-fix \
  node tests/real-machine/first-user-session.mjs

# 门禁
node --test tests/popup-status-signal.test.mjs     # 4/4
node tests/real-machine/mutation-check.mjs         # 271 条锚（含本轮 2 条）
npm run lint
```

## 验证结果

### A · 无 AI 标签页（`run-no-tab/session.json`）

| 步骤 | 实际 | 判定 |
|---|---|---|
| 打开 popup | 2 张 Pack 卡（`小红书知识型博主` / `冒烟自检`），`anyChecked=false`，输入面板 `hidden` | 「就绪」，**没有任何一处提到要先开 AI 站点** |
| 鼠标点第一张卡（坐标 160,153） | radio `checked=true`、`li.selected`、badge `display:inline`；第二张 badge `display:none`；面板展开，「主题 *」「读者层次」 | ✅ 选中态视觉与 `checked` 一致 |
| 留空点运行 | `状态: 请填写必填输入：topic` | ✅ 拦住了（N3 生效） |
| 逐字输入主题（45ms/字） | 值 `开源项目REA 是什么？代码分析并评估上下限`，光标在尾部 | ✅ |
| 点运行 | `[0s] 执行中...` → `[3s] 执行失败: Step step_2_hook failed: 无法把提示词发到标签页 1785715469：Could not establish connection. Receiving end does not exist.` | ❌ 失败 |

### B · 接元宝（`run-with-tab/session.json`）

| 步骤 | 实际 | 判定 |
|---|---|---|
| 打开元宝 | `https://yuanbao.tencent.com/chat/naQivTmsDa`，title「元宝-腾讯旗下全能AI助手」 | ✅ |
| 同上四步（点卡 → 空跑 → 输入 → 运行） | 与 A 完全一致 | ✅ |
| 运行 | `[0s] 执行中...` → `[97s] 状态: 执行成功，8 个产出见下` | ✅ 8 步全过 |
| 展开 8 个产出块（鼠标点 summary） | `topic_info 34` / `hook_statement 90` / `explanation_text 580` / `use_cases 129` / `boundary_notes 247` / `takeaway_content 206` / `visual_content 638` / `final_content 1173`（字） | ✅ 全非空 |
| 点「复制」 | 状态 `已复制 topic_info`，剪贴板读出 39 字 | ✅ |

历史记录侧（`runHistory[0]`）：`run_id=run-20261125T004249Z-6584`、`status=success`、`duration_ms=97729`、`step_count=8`、`outputs_truncated=false`。

### 修复后复跑 A（`run-no-tab-after-fix/session.json`）

| 项 | 值 |
|---|---|
| `#status` className | `status error`（修复前恒为 `status`） |
| `#status` 计算色 | `rgb(255, 138, 138)`（= `--pp-danger-text`），修复前为 `--pp-text-dim` |
| Pack 输入面板新增说明 | 「AI 步骤会把提示词发到**当前标签页**：请先打开一个受支持的 AI 站点（腾讯元宝 / 智谱清言 / 文心一言 / DeepSeek），再从那个页面上运行。」 |

门禁：`node --test tests/popup-status-signal.test.mjs` **4/4 通过**；摘掉修复后 **2/4 失败**（第 1、2 条红，尺子自检与 HTML 那条保持绿）——门禁真咬。

### 门禁全量（改动后重跑，直取进程退出码）

| 门禁 | 结果 |
|---|---|
| `npm test` | **1157/1157**，exit 0 |
| `npm run lint` | 0 问题，exit 0 |
| `npm run gate:geometry` | PASS（0 条）；`pack-editor 编辑列 2个/偏移0px` |
| `npm run gate:a11y` | PASS，5 个页面违规 **0**（popup 73 节点 / 选中态 74） |
| `npm run gate:ax` | PASS，拦截 0；popup AX 102 条 · 可操作 **15/15 有名**；选中态 120 条 · 16/16 |
| `npm run gate:pack-select` | PASS |
| `npm run gate:history` | PASS |
| `npm run gate:pack-chain` | **14/14**（T9 清空逻辑、T10a–d 清理确认态全过） |
| `node tests/real-machine/mutation-check.mjs` | 271 条锚，**270 杀 / 1 存活** |

### ⚠️ 那条存活的变异，是本轮自己写的假绿灯

全量变异跑出唯一存活项，正是我为本轮新加的「界面说明」锚。原因不是实现错了，是**断言写错了**：

```js
// 第一版（错）
const panel = HTML.slice(HTML.indexOf('id="pack-input-panel"'), HTML.indexOf('id="pack-output-panel"'));
assert.match(panel, /当前标签页/);
```

那段面板里我为了讲清 N166 的来由，写了一段 **HTML 注释**，注释里也含「当前标签页」。
于是把**给用户看的那句话**删掉之后，断言依然命中注释 → 变异体存活 → 门禁给了个假绿灯。

改成读元素可见文本（注释不是文本节点）：

```js
const hint = new JSDOM(HTML).window.document.getElementById("pack-run-hint");
assert.match(hint.textContent, /当前标签页/);
```

定向复跑 `MUTATION_TESTFILE=popup-status-signal.test.mjs node tests/real-machine/mutation-check.mjs` → **2/2 全杀**。
全量未再跑第二遍（约 40 分钟）；结论按「270 全量杀 + 这 1 条定向杀」记，不写成「271/271 全量复跑通过」。

这条教训比缺陷本身值钱：**用 HTML 源码做 substring 断言，等于允许注释冒充「已经告诉过用户」。**


### ⚠️ 一处失真（必须连着结论一起读）

真实弹窗**不是标签页**：用户点扩展图标时，活动标签页是他身后的 AI 站点页面。
而 CDP 只能 `page.goto(popup.html)` 把它当**标签页**打开 —— 此时它自己就是「当前窗口的活动标签页」，
`chrome.tabs.query({active:true,currentWindow:true})` 返回 popup 自己。

- **A 的 tabId 因此是自指的**：`1785715469` 就是 popup 那个标签页，它当然没有内容脚本。所以 A 里那条报错的具体 id **不能**当成「用户会看到的 id」。
- **但 A 的失败模式是真的**：用户把 popup 从一个非 AI 站点页面（新闻页、新标签页、文档）打开时，`getActiveTabId()` 返回的就是那个页面，错误类型完全一致。
- **B 为此打了一处补丁**：在 popup 页里把 `chrome.tabs.query` 的返回值改指真实元宝标签页，事后还原（`S8 还原接线`）。除此之外鼠标、键盘、消息、service worker、内容脚本、AI 站点全是真的。

### 产出内容质量（据实记录，不美化）

主题要求「**代码分析**并评估上下限」，实际产出**没有代码分析**：

- 通篇是比喻（「奶茶店」「数字包工头」「施工图纸」），没有一处具体模块、依赖、入口、性能或架构描述；
- 没有交代 REA 是哪个仓库、什么语言、由谁维护；
- 上限/下限是泛化判断（"仓库越乱越容易原地打转"），不构成可复核的技术评估。

**因此该产出不能作为事实引用**，只能作为「文案体裁是否成立」的样例。原因有两层：
① 这个 Pack 是「小红书知识型博主」，本来就面向科普改写，不做代码审计；
② 只有 2 个 Pack 可选，另一个是「冒烟自检」——第一个使用者**没有做代码分析的选项**。

## 风险

### 1 · N166 已修，但「状态栏语义色」只覆盖 popup 主状态条（P2，已闭合）

多平台共创 / Studio 两个面板各有自己的 `#multi-platform-status` / `#studio-status`，本轮**没有**给它们加语义类。
它们现在仍是纯文本。要一致化得先确认这两处的失败路径是否也走同一个 `updateStatus`（不是）。

### 2 · N167 的说明是**前端文案**，拦不住「用户就是没开 AI 页面」（P2，部分闭合）

说明只解决「没人告诉过他」，不解决「他看到了但没照做」。真正拦得住的做法是运行前检测
活动标签页是否匹配 `content_scripts.matches` —— 但 popup 侧 `chrome.tabs.query` 拿到的
`tab.url` 全是空串（缺 `tabs` 权限），**目前没有任何办法判断**。要做需先加权限，属产品决策，本轮未动。

### 3 · 两处「契约漂移」未修（N169 / N170 / N171，P3）

- **N169**：提示词写了「只输出这一句开头」，模型仍追加「要不要我接着按小红书知识图的…继续拆 REA？」。
  单靠提示词约束挡不住，需要**产出后处理**（剥离对话式尾巴）或 `max_output_length` 闸门；改哪一头都是设计决策。
- **N170**：`topic_info` 是 step_1（`local`）的中间产物，作为下游输入是必要的，但它同时被 `renderOutputs` 当成品展示。
  「哪些字段算成品」需要 Pack 显式声明，属 schema 变更。
- **N171**：`ai_models: ["qianwen"]` 在 `src/` `public/` 零引用。要么执行器按它选站（会让「开哪个站」变成硬约束），
  要么从 Pack 格式里删掉（会让现有 Pack 少一个字段）。两种都不是顺手能改的。

### 4 · B 轮只用了一个站、一次运行

97 秒 8 步是**单次观测**，不能推断「这个 Pack 稳定在 97 秒」或「元宝一定不返工」。
另外 B 的产出一部分取决于模型发挥：同一主题换站可能给出完全不同质量（范例一 4 站同 Pack 的
`final_content` 长度是 782–1460 字，差近一倍）。

## 回滚

```bash
cd /Users/raymondna/Documents/AI-collab/ai-collab-base
git checkout -- chrome-extension/public/popup.html chrome-extension/public/popup.js \
                chrome-extension/tests/real-machine/mutation-check.mjs
rm -f chrome-extension/tests/popup-status-signal.test.mjs \
      chrome-extension/tests/real-machine/first-user-session.mjs
cd chrome-extension && npm run build     # 把 dist/ 退回修复前
```

台账回滚：删 `known_gaps.json` 里 `N166`–`N171` 六条即可，其余条目无依赖。

## 补测（09:20–10:05）：上一轮漏掉的「看不看得见」

用户追问「点的时候就没发现 UI 交互不人性的地方？」——有，而且我上一轮漏了最该看的一层。
上一轮全程用 **1282×923 视口 + fullPage 截图**，那个画幅下页面「一屏能看全」，所有东西都显得在手边。
**真实 Chrome 扩展弹窗是 400×600**（上限），换成这个画幅，问题立刻现形。

### 实测位置（400×600）

| 元素 | 初始 | 选中 Pack 后 | 出产出后 |
|---|---|---|---|
| `#run-pack-btn` | — | 544–582（视野内） | 544–582（视野内） |
| `#status` | **862** | **1170** | **1563** |
| `#pack-output-panel` | — | — | **从 595 起**（视口底 600） |
| 文档高度 | 896 | 1222 | 1615 |

结论：点「运行 Pack」后，失败的红字在下方 **570px**、成功文案在下方 **963px**、产出面板几乎整块在视野外，**页面不会自己动**。

**这一条把上一轮的 N166 打成半成品**：我上轮把状态栏改成 `.status.error` 红色就收工了——看不见的颜色不传递任何信息。

### 本轮补修两条

- **N172（P1，closed）**：执行结束后 `revealAfterRun()` 把该看的东西滚进视野——失败滚 `#status`（`block:'end'`，长错误串整条可见），成功滚产出面板（`block:'start'`）。
  400×600 复跑：失败 `scrollY 0→677`、`#status` `top=493/bottom=600`（整条可见）；成功 `scrollY 0→607`、产出面板 `top=0/bottom=381`。
- **N173（P2，closed）**：运行期禁用「运行 Pack」并改文案「执行中…」，`finally` 恢复。实测本 Pack 跑 **88–97 秒**，此前全程可点，每点一次 = 7 次真实投递。

门禁加到 7 条（含尺子自检 + `scrollIntoView` 桩记录「滚了谁」），变异锚加到 4 条，定向复跑 **4/4 全杀**。
残留：成功时 `#status` 仍在视野外（top=956）——滚的是产出面板，两者兼得需状态条常驻（见 N175）。

### 仍然不人性的四处（已登记，未修）

| # | 现象 | 证据 |
|---|---|---|
| **N174（P2）** | 成功后整屏是 **8 行英文 key、全部折叠**，成品 `final_content（892 字）` 排**最后**，第一行 `topic_info（39 字）` 是用户自己刚敲的输入回显 | `05b-after-run-viewport.png` |
| **N175（P3）** | 首屏被次要功能占满：多平台 281px + Studio 254px，而 Pack 列表只有 176px；主路径「运行 Pack」此时还没出现 | 上表 |
| **N168（P3）** | 失败后没有「重试」、没有「怎么办」的可点入口，只有一段技术文案 | `05-failed.png` |
| **N173 残留** | 88 秒里只有「执行中...」，没有第几步/共几步，用户无法判断在跑还是卡死 | `statusTrail` |

其中 **N174 比 N166 严重得多**：N166 只在失败时出现，N174 **每次成功都出现**，而且出现在用户最想要东西的那一刻。

## 续修（10:10–11:05）：用户选定后改掉 N174 / N175

用户对上一节的两处取舍都选了推荐档：**产出面板「成品优先 + 中文名 + 默认展开」**、**次面板折叠成一行**。

### N174 · 产出面板（改前 → 改后）

| | 改前 | 改后 |
|---|---|---|
| 第一块 | `topic_info (39 字)`（输入回显） | **`成品正文（976–1113 字）`，默认展开** |
| 字段名 | 8 行英文 snake_case | 成品正文 / 开头钩子 / 正文解释 / 使用场景 / 适用边界 / 可带走的话 / 配图文案 |
| 中间产物 | 混在主列表第一格 | 收进默认收起的「中间产物（1 项，点开查看）」 |
| 折叠态屏幕 | 只有字段名，没有一行内容 | 打开就能读正文 |

实现要点：
- `selectedDeliverableField` = Pack `workflow.steps` 最后一个 `output_field`；`selectedIntermediateFields` = `type === 'local'` 步骤的产出。**纯元数据判定，不猜。**
- 没用「被下游引用」来判中间产物——这个 Pack 里 `hook_statement` / `use_cases` 也被下游引用，按那条规则会把 8 个字段里的 7 个藏起来（实测过）。
- `data-field` 与 `btn-copy[data-copy-field]` 仍是原 key，导出与复制不受显示名影响。
- 新增 `PACK_OUTPUT_LABELS`（18 条）；未登记的字段照旧显示原 key + 「未登记字段」。

### N175 · 首屏信息架构（改前 → 改后，400×600）

| | 折叠前 | 折叠后 |
|---|---|---|
| 文档高度 | 896px（要滚） | **600px（正好一屏）** |
| 多平台共创 | 281px | **62px** |
| Studio | 254px | **62px** |
| `#status` | top=862（视野外） | **top=451（视野内）** |

**连带修了走查里的一个假绿灯**：`walkthrough-ui-acceptance` 的 M1/M2 旧判定是
`mp.visible ? "gap" : "ok"` —— **不可见等于没问题**。面板默认收起后，它会在「压根没展开」的状态下记 ok。
改成先量 M0（默认收起 + 属性同步）、点开后再判；`!visible ⇒ gap`。走查从 30 项变 **31 项，ok 31 / warn 0 / gap 0**。

**两处被门禁顶回来（都没有放宽门禁）**：
- 类名 `.panel-toggle` 命中 `theme-tokens` 的卡片内边距判据（`/\.(panel|…)\b/`）⇒ 改名 `.section-toggle`；
- `padding: 4px 0` 实测高 **29px**，几何门禁只认 28/32/38 ⇒ 改 `min-height: 28px; padding: 0`。

### 顺带修掉的两个「证据造假」风险

1. **S6 读取**：N174 之后产出面板多了一层嵌套 `details`，`locator('summary')` 会同时命中父块与子块，Playwright strict mode 直接抛错。改成在页面里一次读结构、用真实坐标点直属 summary。
2. **S7 复制**：折叠状态下 `.btn-copy` 不可见，按坐标点会落到「导出 JSON」上——第一版就点错了，状态显示「已导出 JSON」而剪贴板还是上一轮的旧内容。改成先展开、点完用状态条自证「已复制 <字段>」。最终：`已复制 final_content`，剪贴板 1113 字。

### 变异门禁最后一条存活项：是锚点漂移，不是守护有洞

全量跑（279 条）剩的最后一条存活，报的是 **N172「执行结束后不再把结果滚进视野」**。看起来是守护有洞，实际不是：

```
find: "      revealAfterRun(count ? packOutputPanel : statusEl);"
                                ↑ 源码早已是 `… : statusEl, 'start');`
```

是我给 `revealAfterRun` 加第二个参数（`'start'` / `'end'`）之后，**没回头改这条锚**。锚在文件里根本匹配不到 → 变异没打上 → 测试自然不红 → 脚本把它记成「存活」。

两种「存活」的危害方向完全不同：

| 报出来的结论 | 真实含义 | 该去改什么 |
|---|---|---|
| 变异存活 | 测试断言罩不住这段代码 | 补断言 |
| **锚点漂移** | 锚自己失效，这条实验证明不了任何事 | 改锚 |

旧脚本把两者都塞进 `survivors`，于是**一个改锚就能解决的事，被报成了守护漏洞**。本轮就差点照这个错结论去补一条没必要的断言。

已在 `mutation-check.mjs` 里把这类问题从 `survivors` 挪出去：

- `!original.includes(m.find)` ⇒ 归入 `invalidAnchors`，并在信息里摘出「找的是：…」那一行（省得下次翻源码比对）；
- `target` 文件不存在（配置写错）同样归入 `invalidAnchors`；
- 结论词分开打：「N 条锚自己无效（不是守护有洞）」/「变异存活 N 条——守护有洞」；
- **两者都 `return 1`**——无效锚不放行，否则下一轮没人会去修。

实测（故意把这条锚还原成漂移形态再跑）：

```
✗ 执行结束后不再把结果滚进视野（红字在视口下方 570px）
    在 public/popup.js 里找不到待替换片段——锚点漂移（不是守护有洞）
    找的是：revealAfterRun(count ? packOutputPanel : statusEl);

⚠️ 1 条锚自己无效（不是守护有洞，是这条锚证明不了任何事）
另有 1 条锚无效 ⇒ 本门禁未通过：先让这些锚真的能失败，再谈它们杀不杀得死变异。
```

改回正确锚后定向复跑 `popup-status-signal` **4/4 全杀、exit 0**。

> **没做的事**：这条加固之后没有再跑一遍 40 分钟的全量 279 条。所以本轮的变异结论只能记成 **「270 条在旧脚本下确认被杀 + N172 定向 4/4 全杀 + 存活项已定位为锚点漂移」**，不写成「279/279 全量通过」——全量复跑是下一轮的第一个动作。



| 文件 | 内容 |
|---|---|
| `.runtime/evidence/first-user-2026-11-25/run-no-tab/` | 01 初次打开 / 02 选中 / 03 空跑 / 04 输入 / 05-running / 05-failed + `session.json` |
| `.runtime/evidence/first-user-2026-11-25/run-with-tab/` | 同上 + `06-output-expanded.png` / `07-after-copy.png` + `session.json` |
| `.runtime/evidence/first-user-2026-11-25/run-no-tab-after-fix/` | 修复后复跑，含 `finalStatusClass` / `finalStatusColor` |
| `.runtime/evidence/first-user-2026-11-25/run-400x600-after-fix/` | **真实弹窗画幅**下失败路径：`05b-after-run-viewport.png` 是人眼那一屏 |
| `.runtime/evidence/first-user-2026-11-25/run-400x600-with-tab/` | **真实弹窗画幅**下成功路径：8 行英文 key 那一屏 |
| `chrome-extension/tests/real-machine/first-user-session.mjs` | 真人操作脚本（鼠标坐标点按 + 逐字键盘输入，`MODE` / `VIEW` 两个开关） |
| `chrome-extension/tests/popup-status-signal.test.mjs` | 门禁 7 条（N166 语义色 / N167 前置说明 / N172 滚动 / N173 禁用 + 尺子自检） |

