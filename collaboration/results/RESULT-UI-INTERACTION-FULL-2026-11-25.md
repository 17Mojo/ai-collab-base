# 扩展四页「模拟真人点按与输入」全量交互测试回执

- **状态**: completed
- 日期：2026-11-25（证据时间戳为 UTC；最后一次收编跨过 UTC 零点，落在 `2026-11-26T00:13Z`，属同一轮工作线）
- 工单：`UI-INTERACTION-FULL-2026-11-25`（自派：按用户指令「在扩展 UI 模拟真人点按和输入进行交互全量测试，枚举所有元素」）
- 脚本：`chrome-extension/tests/real-machine/walkthrough-interaction-full.mjs`
- 判据：`chrome-extension/tests/real-machine/interaction-baseline.mjs`（跨轮 diff/gate + 收编审批，20 条单测）
- 入口：`npm run audit:interaction`（只枚举 `:inventory`、发布前门禁 `:gate`、收编基线 `:baseline`）
- 证据：`collaboration/results/real-machine-runs/evidence/ui-interaction-full/{inventory,result,baseline}.json` + `shots/`
- 台账：N197 **closed**（P1，表单误提交）、N199 **closed**（P2，新建静默清空）、N200 **closed**（P2，门禁假故障）、N201 **closed**（P2，删除按钮从未绑定）；N202 **open**（P3，预设只读态无解释）、N198 **open**（P2，缺常驻门禁）

## 1. 一句话结论

四个页面、**17 个状态**、**294 个元素条目 / 106 个唯一选择器**，逐个真按/真输入：
**ok 289 · warn 16 · blind 0 · gap 0**，页面 JS 报错 **0**，出网请求 **0**，全量耗时 **11m16s**。
抓到 **3 个真缺陷**：「+ 添加步骤」会提交整个表单把 Pack 悄悄存了（N197）、「+ 创建新风格」会静默清空未保存内容（N199）、
编辑器里的「删除」按钮**从未绑定任何事件**（N201）——三个全部已修；另修掉一个会把排障引向危险操作的门禁假故障（N200）。
**`blind` 从 4 条清零**：给两个幂等按钮补的是**真实信号**（刷新完成时刻 / 「已在新建表单中」），不是为测试打的戳——见 §5。
第三轮把「编辑已有」这条从未遍历过的分支补上（14 状态 → 17 状态，224 → 294 元素），**N201 就是它抓出来的**。
并补上了**跨轮基线**：`--gate` 判的是「比上一轮有没有变差」，收编后 PASS。
收编放宽带 `--reason` 硬校验——把更差的现状拍成新基线，必须留下「谁、何时、为什么」，否则门禁只是把现状拍了张照。

## 2. 为什么不能一次性 `querySelectorAll`

四个页面都是**状态机**，静态 HTML 里能看到的控件只占一部分：

| 页面 | 状态数 | 不进入状态就永远测不到的控件 |
|---|---|---|
| popup | 5 | 不选 Pack 就没有 `pack-field-*` / `run-pack-btn`；两个折叠面板不展开就没有平台勾选与 Studio 选项 |
| settings | 3 | 不清空过一次就没有 `cancel-clear-history-btn`；storage 里没有重复 Pack 就**永远没有** `cleanup-duplicates-btn` |
| pack-editor | 4 | 不点「新建」没有表单；不加步骤没有步骤行/类型/跳转/错误处理 4 个下拉；不开 JSON 视图没有 `workflowJson` |
| style-editor | 2 | 不点「新建」没有 6 个表单项 |

枚举出的元素数按状态：`6 / 11 / 16 / 11 / 26`（popup）、`19 / 20 / 21`（settings）、`9 / 20 / 28 / 21`（packEditor）、`4 / 12`（styleEditor）。

**状态也包含数据**：`settings/去重已武装` 需要 storage 里真的有一份同 `pack_id` 的重复 Pack 才会出现「确认清理」按钮。所以种子数据分两种变体（`clean` / `dup`），一次只变一个变量 —— 否则「初始态」会莫名其妙多出一组按钮，截图和断言都对不上。

## 3. 抓到的缺陷（N197 P1 / N199 P2 / N201 P2）

**现象**：pack-editor 的「+ 添加步骤」在 `<form id="packForm">` 内，但没写 `type`，浏览器按 **submit** 处理。

**实测复现**（`_diag-addstep`，DOM 与 storage 双向取证）：

```
填好 ID/名称后：   status=新建 Pack  steps=1
点「+ 添加步骤」后：status=已加载 2 个 Pack  steps=1（没加上）  · 编辑器已关闭
storage：1 个 Pack → 2 个（多出 diag-addstep-pack）
```

只填名称不填步骤时，点它会把状态栏刷成「验证失败: Pack ID 不能为空…」，用户以为步骤加不上。

**为什么所有静态门禁都没抓到**：尺寸、对比度、AX 树、DOM 契约、selector 白名单**没有一个会因为这个属性变红** —— 它只在真的点一下时发作。

**已做**：补 `type="button"`；新增 `tests/form-button-type.test.mjs` 扫描四页 HTML（form 内 button 必须显式 type），并带扫描器自检与「不吃注释里的示例标签」两条反例。

### 3.1 N199（P2）：「+ 创建新风格」会静默清空未保存内容

**它不是被"找"出来的，是做 §5 时顺出来的。** 本来只想给这个 `blind` 按钮补一句「已在新建表单中」的提示，写完才意识到：如果用户已经填了内容，这句话就是**在说谎**——因为 `openEditor(null)` 第一件事是 `clearForm()`，内容已经没了。

| 场景 | 修复前 | 修复后 |
|---|---|---|
| 在新表单里填了几个字段，再点「+ 创建新风格」 | 内容**直接消失**，无确认、无撤销、无提示 | 先 `confirm('当前表单有未保存的内容，重新开始会丢弃它。确定吗？')`；取消则整个函数 return（连 `formDirty` 都不清） |
| 确认丢弃 | 无提示 | 「已清空未保存的内容，重新开始」 |
| 表单本来空着，重复点 | 无任何反馈 | 「已在新建表单中，可直接填写」+ 焦点进第一个输入框 |
| 首次从列表进入新建 | 面板展开（有变化） | 不额外提示（已有明显变化） |

**为什么这是真缺陷而不是「设计如此」**：同一个「丢掉未保存改动」的后果，`backBtn` 是**会问**的（`有未保存的修改，确定离开？`）。两个出口给两套后果，用户只会记住被骗的那一次。而「+ 创建新风格」看起来像「再来一个」，是很容易误点的形状。

判据用的是 `formDirty`：它只由 `styleForm` 的 `input`/`change` 事件（capture）置真，程序化赋值不触发 ⇒ 精确表示「用户动过手」，不会在只读查看时白问一句。

### 3.2 N201（P2）：编辑器里的「删除」按钮从未绑定任何事件

**发现方式**：补 `packEditor/编辑已有` 状态（§5.3）后，它是唯一一条四通道全静默的项 —— `deleteBtn — blind`。

**真因**：`deleteBtn` 在整个 `pack-editor.js` 里只出现三次：

```js
const deleteBtn = document.getElementById('deleteBtn');            // 取元素
deleteBtn.style.display = pack.isDefault ? 'none' : 'inline-block'; // 显示
deleteBtn.style.display = 'none';                                   // 隐藏
```

**一次 `addEventListener` 都没有。** 于是进编辑器点「删除」：不弹确认、不删、不报错、状态栏也不动。

**为什么前两轮都没抓到**：列表卡片上那个删除按钮是**另一套实现**（`renderPack()` 里动态建的 `.delete-btn`，绑在 `deletePack`），它工作正常。所以「Pack 删不掉」这个说法在绝大多数路径上都是错的，只在编辑器里成立。而「编辑器里也能删」从来没人怀疑过 —— 它在正确的位置上显示，看起来就像能用。

**已做**：补绑定，取 `currentEditingPack?.metadata?.pack_id`，拿不到就 `updateStatus('没有正在编辑的 Pack，无法删除', 'error')` 明说（不让「显示逻辑」成为唯一守卫），拿到就复用已有的 `deletePack(id)`。

**验证**：`deleteBtn — 变化：弹窗记录/最后弹窗` → `ok`。注意 `window.confirm` 被接管且默认返回 `false`，所以这轮验到的是「点击 → 弹确认」这一段，不是「确认后真的删掉」（§8 已列为边界）。

## 4. 16 个 warn：14 条可解释，2 类需要说明

| 项 | 次数 | 判读 |
|---|---|---|
| Pack 卡片/radio「点击前就已是目标态」 | 4 | `popup/已选Pack` 系状态下点那张已选中的卡片 —— 它唯一能做的就是「保持选中」，**幂等** |
| `execute-multi-platform-btn` disabled | 2 | 页面自己写明了理由：「请先勾选至少一个平台」；本测试每个元素独立 reseed，只勾了 1 个平台 |
| `generate-studio-btn` disabled | 2 | 同上：「请先勾选至少一种产物类型」 |
| `packEditor/编辑已有 :: packId` disabled | 1 | 编辑态锁定 ID 正确（改 ID 等于换一个 Pack），理由不言自明 |
| `styleEditor/查看预设` 的 6 字段 + 保存 disabled | **7** | 只读设计正确，但页面**没有一句解释**——只有 badge「预设」和标题「查看风格」→ **N202** |

前四行是「禁用了且有交代」。最后一行是新覆盖带来的、**唯一一条需要产品侧动作**的：用户看到一排灰框，最常见的解读不是「这是预设」，而是「页面坏了 / 我权限不够」。

脚本会把页面给出的 `.action-hint` 抓进报告 —— N120 当初特意做了可见解释，测试就该把它读出来，否则报告里只剩「disabled」三个字，看的人分不清是设计还是 bug。**这 7 条恰好证明这条机制有必要：没有 hint 的地方，报告也只能说「disabled」。**

## 5. `blind` 已清零：4 条本来是**两种**不同的病，不能用同一种药

上一版这份回执把 4 条 `blind` 归成一句「幂等动作，没有可变化的东西」。这一版给它们加信号后才发现**这个归并是错的**——它们病根不同，解法也不同：

| 项 | 次数 | 真实成因 | 解法 |
|---|---|---|---|
| `popup` 的 `refreshBtn` | 3 | **真的缺信号**：它直接 `chrome.storage.local.get('packs')` 再重绘，不发消息；数据没变时重绘结果与点击前逐字节相同。收尾文案是恒定的「就绪」，所以连状态栏都不变 | 收尾文案带上**完成时刻**（`就绪 · 刷新于 14:23:05`），三个分支 + 失败分支都带 |
| `styleEditor` 的 `createBtn` | 1 | **不是缺信号，是这次确实没有可做的事**：新建表单已打开，标题、徽标、表单、删除按钮的每一次写入都是「写回本来就是的值」 | 重复点时给一句实话「已在新建表单中，可直接填写」；顺带把焦点送进第一个输入框 |

改完的效果（同一份代码，两次独立全量跑数字一致）：

```
[diff] 对比基线 2026-11-25T14:07:10.274Z：新增 0 · 消失 0 · 变差 0 · 变好 4
   ↑ popup/初始 :: refreshBtn — blind → ok
   ↑ popup/多平台展开 :: refreshBtn — blind → ok
   ↑ popup/Studio展开 :: refreshBtn — blind → ok
   ↑ styleEditor/新建表单 :: createBtn — blind → ok
[summary] ok=226 warn=8 blind=0 gap=0
```

`createBtn` 这一条**顺出来一个真缺陷**（N199）：既然要认真处理「重复点新建」这个动作，就得看 `clearForm()` 会不会丢东西——会。用户在新表单里填了几个字段再点一次「+ 创建新风格」（它看起来像「再来一个」，很容易误点），内容直接消失，无确认、无撤销、无提示。而 `backBtn` 对**同一份数据**是会 `confirm` 的。已补确认，并把提示按三种情况分别说对：确认丢弃 → 「已清空未保存的内容，重新开始」；本来空着 → 「已在新建表单中」；首次进入 → 不提示（面板展开本身就是明显变化）。

### 5.1 为什么不用「给按钮加 `data-refresh-at` 属性」

这是最省事的做法，也是我最先想到的，但它到不了 `ok`——**不是判据太严，是它本身信息量不够**：

| 信号载体 | 落到哪一档 | 为什么 |
|---|---|---|
| 改 `data-refresh-at` 属性 | **warn**（「只有 DOM 结构变更」） | 属性只有测试看得见，快照里没有一个字段因它而变。判据判的是「有**可观察**副作用」，而 DOM 属性变化只证明「动了」，不证明「做成了什么」 |
| 改 `#status` 文案 | **ok** | 状态栏是快照里的实义字段，也是**用户真的会看的地方** |

两者的差别不是等级游戏。加属性的版本会让报告写「只有 DOM 结构变更」——这句话对本次改动是准确的，但用户点完刷新仍然面对一个静止的界面，问题一点没解决。加文案的版本顺手把那句「观察项」也消掉了。

### 5.2 但「加信号」很容易滑成自欺，所以定了一条硬线

**信号必须由真实工作产生，不能是点击瞬间无条件打的一个戳。** 这条线怎么守：

- `refreshStamp()` 在 `loadPacks()` 里**先取值、后使用**，但只在三个成功收尾分支与 `catch` 里写。storage 读失败 → 写「加载失败 + 时刻」；按钮没被点到 → 一个字都不写。所以「文案变了」等价于「这次刷新真的跑完了」。
- `createBtn` 的提示只在 `alreadyNew`（面板已 active **且** 当前不在编辑任何风格）时弹。它不是说「我响应了」，而是说「你已经在你要去的地方了」。
- 反过来，如果只是为了让测试变绿而加一个无意义的计数器，那就是把 `blind` 换成**假的 `ok`**——比 `blind` 更糟：`blind` 至少诚实地告诉你「我不知道」，假 `ok` 会让你以为已经验证过了。这也是为什么下面这条没做：给 `createBtn` 加「第 N 次新建」计数能让它每轮都变，但那只是给测试造了一个只对测试有意义的状态。

顺带一条仍在的观察项（不进 warn）：`refreshBtn` 现在会显示「刷新于 HH:MM:SS」，但没有 spinner —— 数据量大时用户仍有一小段「不知道在不在转」的时间。真正的修法是 loading 态，属另一件事。

### 5.3 补上「编辑已有」：14 状态 → 17 状态，立刻抓到第 3 个真缺陷

清点覆盖率时发现一个不对称：`styleEditor` 只有 2 个状态 / 16 个元素，而 `packEditor` 的 4 个状态**全是「新建」**。「编辑已有」这条分支一次都没被遍历过——它的逻辑恰恰最密：ID 锁定、删除按钮冒出来、表单被真实数据填充、预设风格整段 `disabled`。

补了 3 个状态：

| 新状态 | reach | expect（互斥标记） |
|---|---|---|
| `packEditor/编辑已有` | 点卡片上的 `.edit-btn` | `#packId[disabled]` |
| `styleEditor/编辑自定义` | 点 `warm` 卡 | `#deleteBtn:visible` |
| `styleEditor/查看预设` | 点 `concise` 卡（`is_preset: true`） | `#styleName[disabled]` |

**`expect` 必须写互斥标记，否则「覆盖」是假的。** `packEditor/新建表单` 与 `编辑已有` 都能让 `#packId` 可见；若两边 `expect` 都只写 `#packId`，reach 点错（点了「编辑」）也会被当成「新建态达成」，两个状态就测成了同一个东西。ID 框可改 = 新建、锁定 = 编辑，这是它们唯一稳定互斥的机械标记（`packIdInput.disabled = true` 那一行）。

结果直接抓出**第 3 个真缺陷（N201）**：`packEditor/编辑已有 :: deleteBtn — blind`。

```
· DOM/快照/消息/弹窗/标签页全无变化 —— 无信号，判不了
```

这次的 `blind` 说的不是「缺信号」，而是**它真的坏了**。查下去：`deleteBtn` 在整个 `pack-editor.js` 里只出现三次——取元素、`style.display = ...` 两次，**一次 `addEventListener` 都没有**。用户进编辑器点「删除」，不弹确认、不删、不报错、状态栏也不动。

为什么两轮都没发现：列表卡片上那个删除按钮是**另一套实现**（`renderPack()` 动态建的 `.delete-btn`），它工作正常。所以「Pack 删不掉」在绝大多数路径上都是错的，只在编辑器里成立。补上绑定后 `deleteBtn — 变化：弹窗记录/最后弹窗 → ok`。

新增的 8 条 `warn` 逐条判读：

| 项 | 条数 | 判读 |
|---|---|---|
| `packEditor/编辑已有 :: packId` | 1 | 编辑态锁定 ID 是**正确设计**（改 ID 等于换一个 Pack）。属「禁用且有理由」 |
| `styleEditor/查看预设` 的 6 字段 + 保存 | 7 | 预设只读是**正确设计**，但页面上没有一句解释——只有 badge「预设」和标题「查看风格」。已有 4 条 disabled 有页面自带解释（「请先勾选至少一个平台」），这 7 条什么都没有 ⇒ 记 **N202（P3, open）** |

`blind` 保持 0、`gap` 保持 0。总数：**17 状态 / 294 元素 / 106 唯一选择器**，`ok=289 warn=16 blind=0 gap=0`。

代价是耗时从 8m45s 涨到 **11m16s**（+45%），元素数 +31%。这个交换是划算的：多花 2.5 分钟，换回一个「点击完全无效」的按钮。

## 6. 测量方法本身修了什么（这一节比上面的结论更重要）

第一次跑出来的结果是 `ok=42 warn=1 gap=1`（settings 单页），其中 **1 个 gap 和 1 个未达成状态都是量具的错**，不是页面的错。逐条记下，免得下次重犯：

### 6.1 1×1 的隐藏 radio 被当成点击目标

popup 的 Pack 卡片是 N111 改造过的原生 radio：`1px×1px + opacity:0 + pointer-events:none`。它**满足**「宽高 > 0」的可见判据，于是被当作点击目标，Playwright 每次等满 3s 超时 —— 看上去像「卡片点不动」，真人点的是包住它的 `<label.pack-option>`。
⇒ 判据换成 `clickable()`：`pointer-events` / `opacity` / 最小 4px 三条机械判据，不合格就回落到 label 或 `.slider` 兄弟节点。

### 6.2 选择器不唯一，等于在测别的元素

`cssPath` 原来有 `parts.length < 5` 截断，平台勾选框的选择器被截成 `div:nth-child(2) > div:nth-child(1) > …` —— 四个平台**全同**，`.first()` 永远命中第一个。「点腾讯元宝」实际点在别的行上。
⇒ 优先 `id` / `data-testid` / `data-platform` 锚点，否则一路补到 `body` 保证唯一；去重键改成**点击目标**的选择器。

### 6.3 没有消息层观测，「刷新」被冤枉

有些按钮的全部作用就是「让后台重算一遍」，DOM 与 storage 都不变。
⇒ `addInitScript` 包住 `chrome.runtime.sendMessage` 记 type。证据立刻出现：`打开` → `发消息 1→2（OPEN_PLATFORM_TAB）`、`保存设置` → `（SETTINGS_UPDATED）`、`清理重复` → `（CLEANUP_DUPLICATE_PACKS）`。

### 6.4 没有 DOM 变更观测，校验失败看不出来

pack-editor 点「保存」校验失败时只调 `updateStatus()` + 给 input 加 `.error` 类。如果状态栏文案恰好与点击前相同（上一轮已报过同样的错），快照完全看不出动过。
⇒ `MutationObserver` 记变更条数与目标（`attr:input#packId.class` / `dom:footer#statusBar`）。

### 6.5 状态只在 probe 页判一次，逐元素时其实没到

`cancel-clear-history-btn` 报 3s 超时，看着像按钮有病。真因是**上一个元素**（`clear-history-btn` 的第二次点击）**真的把种子历史清空了** —— 这一轮 `armClearHistory()` 因为 `total=0` 直接 early-return，取消按钮根本没出现。
⇒ 每个元素跑之前 `reseed`（基线快照 + 种子变体），且**逐元素**校验 `expect`；状态没到就记「本轮状态未达成」并跳过，不把「没到状态」混成「点了没反应」。

**同时更正了一句原来写错的承诺**：脚本头注释说「confirm 被接管 ⇒ 破坏性操作只取证不执行」。这只对**走 confirm** 的动作成立；清空历史 / 清理重复都是**两段式确认**（第一下进确认态、第二下真删，全程不碰 confirm），照样会真的删。所以现在的护栏不是「不执行」，而是「允许真的发生，但跑完立刻复位」。

### 6.6 「点了没变化」被压成 gap

引入**第四态 `blind`**：DOM 变更 / 快照字段 / 后台消息 / 弹窗与标签页四条通道全静默时，只说明**没有可观察信号**，既证明不了它在工作，也证明不了它坏了。
`gap` 只保留给**明确的负面证据**（动作抛错、该出现的没出现）。这与「读不到 ≠ 盘上为空」（N187）是同一条纪律：不许把「不知道」写成「坏了」。

### 6.7 出网闸不能只靠 `context.route`

点「打开」是 `chrome.tabs.create` 出新标签页，而 Playwright 对新 target 的接管有**时间差** —— 首个文档请求常在 route 挂上之前就发出去。上一轮（未加参数）的证据：拦截日志里有 34 条 `chatglm.cn/assets/*` 子资源，却**没有一条**文档级请求（子资源存在 ⇒ 文档当时是加载了的）。
⇒ 加 `--host-resolver-rules=MAP * ~NOTFOUND`，在 **DNS 阶段**就让所有域名失败，与何时接管无关。本轮**出网记录 0 条**。扩展页走 `chrome-extension://`（无 DNS）、style 桩走 `127.0.0.1`（IP 字面量不被 `*` 重映射），两边都不受影响。

### 6.8 桩要挂在 context 上，不只挂在单个 page 上

点「打开风格编辑器」会新开标签页，那个页不受 `page.route` 管辖，桩没覆盖到就去真连 `127.0.0.1:8000`，`ERR_CONNECTION_REFUSED` 被记进「页面 JS 报错」—— 把**测试环境噪音**混成了**被测页面缺陷**（上一轮 settings 单页攒了 4 条）。`stubStyleApi` 拆出 `stubStyleApiOn(target)` 后可吃 `BrowserContext`，四条既有调用方签名不变。

### 6.9 分段计时：31s 不是 `page.close()`，我第一枪打偏了

`backBtn` 每条报 31s（4 个 `backBtn` = 全量的 1/5）。隔离环境下同一个动作只要 280ms（click 92 / snapshot 4 / close 31），所以先怀疑 `page.close()`，并给它加了 4s 上限——**没用，收尾仍是 30 040ms**。

加分段计时才看清：

```
✓ backBtn — ... [31918ms]
   ⏱ 开页=1132ms 动作=590ms 快照=156ms 收尾=30040ms
```

真因在 `selfChanged`：

```js
// 错：locator 会**等元素出现**，默认 30s
await page.locator(el.sel).first().evaluate(...)
```

`backBtn` 走 `chrome.tabs.update(tab.id, {url: settings.html})` 把整个文档换掉，新页面上没有原名元素 ⇒ 每次都白等满 30s 默认超时。改成 `page.evaluate` + `querySelector`（查到就查，查不到立刻返回 `gone`）后：

```
✓ backBtn — ... + 原元素随跳转消失 [1907ms]     # 31 918ms → 1 907ms
```

那条 `closeQuietly` 上限保留了，但注释改成了实话：它只防「清理路径无限等」，**不是**这 2 分钟的解药。第一次修错对象这件事本身也写进了注释——否则下一个人会以为 `close()` 真的会卡 30s。

## 7. 跨轮基线：门禁判的是「有没有变差」，不是「这轮绿不绿」

绝对结论里**必然**有 `blind`（幂等按钮就长这样）。把它当红灯，门禁就是永久红的，然后所有人学会忽略它——比没有门禁更糟。所以判据换成「相对上一轮」：

| 模式 | 行为 |
|---|---|
| （默认） | 跑完与 `baseline.json` 比对并打印 diff |
| `--gate` | 变差 / 元素从基线消失 / 新增元素非 ok / 没有基线 ⇒ 退出码 1 |
| `--update-baseline` | 收编为本轮结果（**只覆盖本次跑过的状态**，单页跑不会把基线清成 1/4）；若本次会放宽现状，必须带 `--reason=` |

等级序 `ok < warn < blind < gap`：`blind` 排在 `warn` 之后是刻意的——「有反应但可疑」比「完全没有信号」信息量大。

真实数据上验过四条分支（不靠真跑一轮 9 分钟）：

```
① 未篡改：      added 0 gone 0 worse 0  → gate: []
② 一条 ok→gap： worse 1                  → gate: ["1 项变差"]
③ 删掉一条：    gone 1                   → gate: ["1 项从基线里消失（选择器或文案改了？）"]
④ 无基线：                               → gate: ["没有基线可比（先跑一轮 --update-baseline）"]
```

**元素键的已知代价**：键是 `状态｜元素名`（id / data-testid / label / 文本 / 选择器 依次取第一个）。改选择器路径、改文案、改 id 都会显示成「消失 + 新增」。这不是 bug——结构变了就该有人确认，静默对齐两份 224 行 JSON 才是更坏的选择。

**事件型记录不进基线**：`(download)` 这类条目的条数取决于这轮点了几个导出，放进去只会制造「新增 10 · 消失 0」的噪音。写基线和读基线两头都过滤 `state === "-"`（只过滤一头会让两边口径不一致，反而判成「消失 10 项」）。

### 7.1 收编必须留审批痕迹（否则门禁只是「把现状拍张照」）

前一条门禁有个自带的洞：**变差也可以被收编**。跑一次 `--update-baseline`，更差的现状就成了「新的正常」，门禁下一轮照样绿。没有痕迹的话，下一个人打开 `baseline.json` 只能看到 12 条非 ok，既不知道是谁接受的，也不知道为什么可以接受。

规则写成硬约束（不是建议）：

| 本次收编的情况 | 是否强制 `--reason`（≥ 8 字） |
|---|---|
| 有元素**等级下降**（`worse`） | 必须——把回退当新常态，最需要解释 |
| **新增元素**一上来就非 ok | 必须——可能新功能的已知缺陷被「顺手」接受 |
| 有元素**从基线消失**（`gone`） | 必须——可能只是改了选择器，也可能控件被删/漏渲染 |
| 纯同步（全 ok、无增删） | 不强制——没放宽任何东西，逼人写「无变化」只会训练出敷衍的两字占位 |

三条配套细节：

- **拒绝时一个字节都不写**。判定与落盘分离（`planBaselineUpdate` 只组装对象，不碰磁盘），拒绝路径直接 `exit 1`，`baseline.json` 保持原样——半写状态的基线比没有基线更危险。
- **`meta` 里三层都留时间**：顶层 `at`（给 diff 对比用）、`meta.at`（给打印用）、`history[0].at`（逐次追溯）。少了 `meta.at` 就会打印出「收编于 ?」——一条说不出时间的审批记录等于没有记录。
- **门禁每次都把它念一遍**。写进 JSON 但没人看等于没写，所以 `--gate` 与收编后都会打印 `describeBaselineMeta`：谁、何时、什么 commit、为什么、接受了多少条 non-ok。旧格式（没有 `meta`）会明说「这份基线没有审批记录」，不静默放过。

真实基线打印出来的样子（**第一次**收编时，那时还有 12 条非 ok；现在是 8 条，见 §10）：

```
[baseline] 收编于 2026-11-25T14:07:10.274Z by AI-Collab Auditor（f805445）
[baseline] 理由：首次收编（N197 修复后）：12 条非 ok 已逐条判读——4 条「点击前已选中」属幂等、
           4 条 disabled 有页面自带解释、3 条 refreshBtn 直读 storage 重绘无可观察信号、
           1 条 createBtn 重复打开表单；均非缺陷，明细见 §4/§5
[baseline] 本轮接受的非 ok：12 条（warn 8 · blind 4）
   · popup/Studio展开 :: generate-studio-btn — warn
   · popup/Studio展开 :: refreshBtn — blind
   · …
   · …另有 7 条，见 baseline.json 的 meta.accepted_non_ok
```

为什么抽成纯函数 + 20 条单测：这段逻辑决定「要不要拦一次发布」，而它失效的症状恰恰是**门禁变绿**——埋在 1100 行浏览器脚本里只能靠真跑 9 分钟验一次，看不出绿得对不对。

单测之外，接线本身端到端验过一次（单测覆盖不到「脚本真的没落盘」）：往基线注入一条幽灵元素 → 跑 `--page=settings --update-baseline`（无理由）→ 打印 `[diff] 消失 1` 后拒绝，真实退出码 **1**，输出里没有「已收编」，写入前后 baseline.json 的 sha 完全一致。反向也验了：基线改差而实际跑好时 diff 报 `变好 1`，不拦——**拦的是放宽，不是变化本身**。验完三份证据从备份还原，并离线复算 `gate=[]`（新增 0 · 消失 0 · 变差 0 · 变好 0，14 状态 / 224 元素）确认还原后基线仍自洽。


## 8. 边界：**没有**覆盖什么（写出来，免得「没找到问题」被读成「没有问题」）

| 区域 | 为什么不覆盖 |
|---|---|
| popup 的执行产出面板 | `#pack-output-fields` 只由 `renderOutputs()` 写，唯一调用点在「真的执行完一次」之后（popup.js:740）。跑一次需要真实登录的 AI 站点。手工改 DOM 造出「有产出」会让面板显示、但模块内 `lastOutputs` 仍是 null，点「导出 JSON」测到的是另一条分支 —— 那种绿比不测更糟 |
| 破坏性动作的**后果** | 清空历史 / 清理重复允许真的执行（那才是它的真实行为），跑完立刻 reseed 复位。因此验的是「点了会不会真的删」，不验「删完 storage 是否长期一致」（那属 SW 单测与 e2e） |
| 输入框的字段级校验 | 只填一段固定样本，不针对每个字段设计非法值。字段级校验属单测；这里只回答「这个框能不能输入、输完页面有没有反应」 |
| **走 `confirm` 的删除/清空「确认后」的结果** | `window.confirm` 被接管且**默认返回 false**（只取证不执行）。所以 `deleteBtn` 这轮验的是「点击 → 弹确认」，不是「确认后真的删掉」。要验后者得把 `__confirmAnswer` 改成 true 并为该元素单独 reseed —— 那会把「删除成功后 storage 是否长期一致」变成一条新验证项 |
| 「一直 blind」之外的静默 | 本轮补完状态后 `blind=0`，但判据仍只能回答「有没有可观察信号」。一个**有信号但结果错**的控件（比如点了刷新、时间戳更新了、但列表其实没重读）会被判 ok —— 信号的正确性靠人读 `actual` 里的具体变化，不靠等级 |

已知开销：全量 11m16s（294 元素），其中交互动作本身占绝大多数。原先 `backBtn` 每条 31s 的假等待已消掉（真因见 §6.9，**不是** `page.close()`）。若要再压，下一步该看的是「每元素都全页快照 + 全 DOM 序列化」这一步的重复成本，而不是点按本身 —— 按当前 294 元素算，光快照就占约 1/4。

## 9. 执行命令

本轮回执对应的命令，按实际执行顺序：

```bash
# ① 单页迭代（每次都重新 build，因为改的是 public/*.html）
cd chrome-extension && npm run build

node tests/real-machine/walkthrough-interaction-full.mjs --page=settings
node tests/real-machine/walkthrough-interaction-full.mjs --page=popup
node tests/real-machine/walkthrough-interaction-full.mjs --page=packEditor
node tests/real-machine/walkthrough-interaction-full.mjs --page=styleEditor

# ② 修产品代码后重建 dist（每改 public/*.js 都要，dist-freshness 会拦）
cd chrome-extension && npm run build

# ③ 单页先验证改动生效（省 10 分钟）
node tests/real-machine/walkthrough-interaction-full.mjs --page=popup        # 期望 refreshBtn ×3 blind→ok
node tests/real-machine/walkthrough-interaction-full.mjs --page=styleEditor   # 期望 createBtn blind→ok

# ④ 最终证据（四页全量，不带 --page）
node tests/real-machine/walkthrough-interaction-full.mjs

# ⑤ 收编跨轮基线（会放宽现状时必须带理由），然后跑门禁验证
node tests/real-machine/walkthrough-interaction-full.mjs --update-baseline \
  --reason="把 4 条 blind 判成 ok：refreshBtn 的收尾文案带上完成时刻（popup 三态），createBtn 重复点击时提示「已在新建表单中」。两者都是真实信号，不是为测试打的戳" \
  --by="AI-Collab Auditor"
node tests/real-machine/walkthrough-interaction-full.mjs --gate

# ⑥ 改动碰到 DOM 文案/焦点 ⇒ 三道门禁必须过
npm run gate:ax && npm run gate:a11y && npm run gate:geometry

# ⑦ 单测与 lint
node --test tests/form-button-type.test.mjs
node --test tests/real-machine/style-api-stub.test.mjs
node --test tests/real-machine/interaction-baseline.test.mjs
node --test tests/real-machine/profile-lock.test.mjs
npm test
npm run lint
```

对外的稳定入口（等价于 ①③ 里的 build + 全量）：

```bash
npm run audit:interaction                      # 四页全量（约 11 分钟）
npm run audit:interaction:inventory            # 只枚举，不交互（约 1 分钟，不写 result.json）
npm run audit:interaction:gate                 # 相对基线门禁（发布前跑这个，会先念一遍审批痕迹）
npm run audit:interaction:baseline             # 纯同步收编（全 ok 时可用；会放宽时这条会被拒绝）
# 会放宽时必须带理由 —— 经 npm 转参要加 `--`，否则 npm 会把参数吃掉：
npm run audit:interaction:baseline -- --reason="这轮把执行按钮改成异步，失败态暂时没有可观察信号，已开 N201 跟踪"
node tests/real-machine/walkthrough-interaction-full.mjs --page=settings   # 单页
```

单页跑**会覆盖** `result.json`（`pageArg` 字段记录跑的是哪一页），四页全量的证据以不带 `--page` 的那次为准。

## 10. 验证结果

### 测试结论

| 验收项 | 真实输出 | 结论 |
|---|---|---|
| 四页全量交互 | `[summary] 状态 17 个 · 元素条目 294 个（唯一选择器 106）` / `[summary] ok=289 warn=16 blind=0 gap=0` | 通过（两次独立全量数字一致） |
| 页面 JS 报错 | `result.json` 的 `consoleErrors` 长度 = **0** | 通过（上一轮 settings 单页 4 条，真因是桩没挂 context，已修） |
| 出网请求 | `result.json` 的 `outboundAttempts` 长度 = **0** | 通过（上一轮 101 条，见 §6.7） |
| **编辑态纳入** | `[diff]` 相对上一基线 `新增 70 · 消失 0 · 变差 0 · 变好 0`，新增的三态 `packEditor/编辑已有` / `styleEditor/编辑自定义` / `styleEditor/查看预设` 全部产出元素 | 通过（§5.3） |
| N197 修复前 | 「点『+ 添加步骤』后 storage 从 1 个 Pack 变 2 个、编辑器关闭、步骤没加上」 | 复现成立 |
| N197 修复后 | `addStepBtn — 变化：页面文本长度/步骤行数/状态文案/表单值`（4 个状态全部 ok，不再提交表单） | 通过 |
| **N201 修复前** | `packEditor/编辑已有 :: deleteBtn — blind`（四通道全静默；源码里 `deleteBtn` 只有「取元素 + 两次 style.display」，零 `addEventListener`） | 复现成立 |
| **N201 修复后** | `deleteBtn — 变化：弹窗记录/最后弹窗` → `ok` | 通过（确认框已弹，`__confirmAnswer=false` 所以不真删） |
| 守卫测试 | `node --test tests/form-button-type.test.mjs` → `# pass 3 / # fail 0` | 通过 |
| 桩重构 | `node --test tests/real-machine/style-api-stub.test.mjs` → `# pass 9 / # fail 0` | 通过（四条既有调用方签名未变） |
| 全量单测 | `npm test` → `# tests 1221 / # pass 1221 / # fail 0`（105 个用例文件） | 通过 |
| 跨轮门禁 | `--gate` → `[diff] 对比基线 2026-11-26T00:13:15.648Z：新增 0 · 消失 0 · 变差 0 · 变好 0` / `[gate] PASS：与基线相比没有变差` | 通过（收编后第四次独立全量） |
| **blind 清零** | `[diff]：变好 4` → `↑ refreshBtn ×3 / createBtn ×1 — blind → ok`，`blind=0` | 通过（§5） |
| **信号是真信号** | `refreshBtn` 判 ok 的依据是 `变化：状态文案`（`就绪 · 刷新于 14:23:05`），不是「只发生 DOM 结构变更」那档 warn —— 后者正是「加 data 属性」方案会落到的档位（§5.1） | 通过 |
| N199 修复 | `openEditor(null)` 在 `alreadyNew && formDirty` 时 `confirm`；三种收尾提示按是否丢内容分别说对 | 通过 |
| N200 修复 | 删掉 `/tmp/ai-collab-axe-profile` 后直接跑 `gate:a11y` → 自建目录、`exit=0`；单测 `profile-lock.test.mjs` → `# pass 20 / # fail 0`（含「profile 不存在 ≠ 并发冲突」1 条新增） | 通过 |
| 门禁 FAIL 分支 | 真实数据篡改验证：`ok→gap` → `["1 项变差"]`；删一条 → `["1 项从基线里消失…"]`；无基线 → `["没有基线可比…"]` | 三条都按预期拦下 |
| 基线判据单测 | `node --test tests/real-machine/interaction-baseline.test.mjs` → `# pass 20 / # fail 0`（10 条 diff/gate + 10 条收编审批） | 通过 |
| 收编审批：拒绝分支 | 往基线注入一条幽灵元素（`settings/初始 :: ghostBtnForGateTest`）再跑 `--page=settings --update-baseline`（无理由）→ `[diff] 消失 1` → `[baseline] 拒绝收编：本次收编会放宽现状（1 项从基线消失），必须带 --reason="<至少 8 字>"`，`REAL_EXIT_CODE=1`，输出里无「已收编」，前后 sha 一致 `3900e5d3…` | 通过（**零写入**成立） |
| 收编审批：变好不拦 | 反向篡改（基线 `ok→gap`，实际跑出 ok）→ `[diff] 变好 1` → 不需要理由，按纯同步收编 | 通过（拦的是放宽，不是变化本身） |
| 收编审批：通过分支 | 第二次收编（4 条 blind→ok，属纯改善、按规则不需理由，但仍写了 130 字记录因果）→ `[baseline] 已收编：…（224 条元素记录）` + `收编于 2026-11-25T23:28:20.334Z by AI-Collab Auditor（68812b1）` + `本轮接受的非 ok：8 条（warn 8）` | 通过（接受的非 ok 由 12 降到 8） |
| 收编审批：旧格式基线 | `describeBaselineMeta(undefined)` → `[baseline] ⚠️ 这份基线没有审批记录（旧格式）…建议收编一次补齐` | 通过（不静默放过） |
| 全量耗时 | 10m45s → 8m45s（`backBtn` 的 30s×4 假等待已消除）→ **11m16s**（补 3 个编辑态，元素 +31%） | 先改善后排回，属**有意的交换**：多花 2.5 分钟换回 N201 |
| AX 树门禁 | `npm run gate:ax` → 四页 `拦截 0 · 提示 0`，可操作元素 6/6、16/16、10/10、12/12 有名 | 通过（状态栏文案变长、新建后焦点转移都没破坏朗读稿） |
| a11y 门禁 | `npm run gate:a11y` → 四页 `违规 0（阻断级 0）`，`exit=0` | 通过 |
| 几何门禁 | `npm run gate:geometry` → 全页 `OK`，`结论：PASS（0 条）` | 通过（`就绪 · 刷新于 HH:MM:SS` 没有撑坏 400px 弹窗布局） |
| lint | `npm run lint` → 无输出 | 通过 |

元素覆盖分布（`inventory.json`）：

```
popup        6 / 11 / 16 / 11 / 26                                = 70
settings     19 / 20 / 21                                         = 60
pack-editor  9 / 20 / 45 / 28 / 21                                = 123
style-editor 4 / 13 / 12 / 12                                     = 41
```

`pack-editor` 从 78 涨到 123、`style-editor` 从 16 涨到 41，增量全部来自新增的三个编辑态（§5.3）。

### 逐条判读（非 ok 的 **16** 条，全是 warn）

| 类别 | 条数 | 判读 |
|---|---|---|
| 「点击前就已是目标态」（幂等） | 4 | `popup/已选Pack` 系状态点那张已选中的卡片 —— 它唯一能做的就是「保持选中」 |
| `disabled` **且页面自带解释** | 4 | 「请先勾选至少一个平台 / 至少一种产物类型」，脚本把 `.action-hint` 抓进报告 |
| `disabled` **且页面没有解释** | 7 | `styleEditor/查看预设` 的 6 字段 + 保存。只读设计正确，但没告诉用户为什么 → **N202** |
| `disabled` **且理由不言自明** | 1 | `packEditor/编辑已有 :: packId`：编辑态锁定 ID（改 ID 等于换一个 Pack） |

`blind` 与 `gap` 都是 0 —— 前者本轮补上真实信号后清零（§5），后者从未出现过「有明确负面证据」的项。

注意 warn 从 8 涨到 16 **不是退步**：新增的 8 条全部来自新覆盖的编辑态，且没有一条是缺陷。这正是「扩大覆盖」该有的样子 —— 数字变难看，是因为看得更清楚了。

## 11. 风险

1. **`blind` 清零 ≠ 以后不会有**：本轮是给两条幂等动作补了真实信号，不是把判据放宽。将来新增控件若四条通道全静默，仍会被诚实地标成 `blind` —— 那时该做的是同样的事：问「它是真的没可做的事（补一句实话），还是真的缺信号（补一个由工作产生的痕迹）」。**不要把它改成 warn 或 ok**。
2. **「加信号」这条路的自欺风险**：它离「为了让测试变绿而加一个无意义的计数器」只有一步。判据是「这个信号是不是只在工作真的完成后才出现」——`refreshBtn` 的时刻写在 storage 读完并重绘之后，`createBtn` / 风格卡的提示只在判定「你已经在那儿了」时弹。若要新增类似信号，先回答这个问题（§5.2）。
3. **`warn` 会随覆盖扩大而变多，这是正常的**：本轮 8 → 16 条，全部来自新增的编辑态，没有一条是缺陷。**不要为了让报告好看去改判据**——`warn` 的语义就是「要人读一眼」，把它压成 `ok` 等于把「没人解释的禁用」变成「已验证通过」。
4. **单页跑会覆盖 `result.json`**：四页全量的证据只保留最后一次不带 `--page` 的运行。要长期留档需另存。
5. **基线收编的约束在脚本里，不在权限系统里**：`--reason` 是硬校验（少于 8 字直接拒绝、拒绝时零写入），但能跑这个脚本的人仍然可以自己写一句敷衍的理由。真正的把关仍是「审 diff」——机制只保证「想放宽必须留下可追责的话」，保证不了那句话是实话。
6. **出网闸依赖 Chromium 启动参数**：`--host-resolver-rules=MAP * ~NOTFOUND` 是本轮新增的**硬**边界；若某天换浏览器内核或 Playwright 改行为，这条要重验（`outboundAttempts=0` 是它的观测指标，不是 0 就说明闸没生效）。
7. **破坏性动作真的会执行**：清空历史 / 清理重复是两段式确认，绕过 `confirm` 拦截。reseed 能兜住数据，但**不能**兜住「真的删过一次」这件事本身 —— 若将来接入真实用户 profile，这条路必须换成只读模式。
8. **未覆盖的部分**（§8）：popup 执行产出面板、`confirm` 之后的结果、字段级校验、「一直 blind」之外的静默。任何「测试全绿」的说法都必须带上这几条边界。

## 12. 回滚

- 产品代码改动四处：
  1. `public/pack-editor.html` 的 `addStepBtn` 补 `type="button"`（7 个字符，回滚后 N197 复现）；
  2. `public/popup.js` 的 `loadPacks()` 收尾文案带完成时刻 + 新增 `refreshStamp()`（回滚即回到「点刷新看不出有没有生效」，四条 blind 会回来，不涉及数据）；
  3. `public/style-editor.js` 的 `openEditor(null)` 加 `alreadyNew` 判断 + `confirm` + `focus` + 三句提示；同文件加 `alreadySame`（重复点同一张卡时只提示、不重填，避免冲掉未保存改动）（**回滚会让 N199 复现**，不建议单独回滚）；
  4. `public/pack-editor.js` 给 `deleteBtn` 补 `addEventListener`（**回滚后编辑器里的「删除」又变回完全无反应的死按钮**，N201 复现）。
  改完都要 `npm run build`，`dist-freshness.test.mjs` 会拦「源码改了没重建」。
- 测试与工具改动：`tests/form-button-type.test.mjs`（新增，删掉即回到无守卫状态）、`tests/real-machine/walkthrough-interaction-full.mjs`（新增，删掉不影响任何既有门禁）、`tests/real-machine/style-api-stub.mjs`（重构，`stubStyleApi` 签名不变，回滚只需把 `stubStyleApiOn` 内部的 `target.route` 改回 `page.route`）。
- `tests/real-machine/profile-lock.mjs` 预建父目录（回滚不会造成数据损失，只会让 `/tmp` 被清后所有 real-machine 门禁重现「拒绝并发开」的假故障 —— N200）。
- `interaction-baseline.mjs` + `interaction-baseline.test.mjs`（新增，纯函数 + 单测，删掉不影响既有门禁）。
- `package.json` 加了四条 `audit:interaction*` 脚本，不进 `test:all`，回滚无风险。
- `evidence/ui-interaction-full/baseline.json` 是跨轮门禁的输入：**删掉它会让 `--gate` 判 FAIL（没有基线可比）**，属预期行为，不是故障。它的 `meta` 是审批记录（`at` / `by` / `git_head` / `reason` / `accepted_non_ok` / `history`），回滚到旧格式只会让门禁打印「这份基线没有审批记录」，不会崩。
- 台账 `known_gaps.json`：N197 / N198 / N199 / N200 / N201 / N202 六条。回滚时删这六条并把 `updated_at` 改回上一提交的值。
- 证据与回执（`collaboration/results/...`）纯新增，可直接删除。

## 13. 台账变更

- **N197 closed**（P1）：`addStepBtn` 缺 `type="button"` 导致「加步骤」变成「提交表单」；已修 + `form-button-type.test.mjs` 守卫。
- **N199 closed**（P2）：风格编辑器里「+ 创建新风格」在已打开的新建表单上重复点，会无条件 `clearForm()` 静默丢弃用户填的内容；`backBtn` 对同一份数据会 `confirm`，这里不会。已补确认 + 三句分别说对的提示 + 新建后聚焦第一个输入框。**这条是做「加可观察信号」时顺出来的**：写了「已在新建表单中」才发现，在有内容的场景下那句话是在说谎。
- **N200 closed**（P2）：`profile-lock` 把「profile 父目录不存在（ENOENT）」报成「拒绝并发开 … 持有者：null」，而它给出的下一步 `PROFILE_LOCK_FORCE=1` 在真并发时会让两份 profile 互抹 cookie。根因是 `mkdirSync(lockDir)` 不带 `recursive`；已在抢锁前单独预建父目录 + 单测钉住「profile 不存在 ≠ 并发冲突」。
- **N201 closed**（P2）：pack-editor 编辑器里的「删除」按钮**从未绑定事件**——只被用来显示/隐藏。已补 `addEventListener` 复用 `deletePack()`（内含 confirm）。抓到它的是本轮新补的 `packEditor/编辑已有` 状态：它成了唯一一条四通道全静默的项。
- **N202 open**（P3）：`styleEditor` 预设只读态把 7 个控件禁用了，但页面上没有一句解释。判据给出 7 条 `warn`（`disabled（未点击）`）——可疑之处不在按钮，在「没人告诉用户为什么」。可选修法：常驻提示（纯增量，需过三道门）或把「保存」换成「另存为自定义风格」（改交互设计）。
- **N198 open**（P2）：四页交互行为没有常驻门禁。本轮补上了三档入口（`:interaction` / `:gate` / `:baseline`）与跨轮基线 diff（判据已单测 20 条）；收编放宽现状必须带 `--reason`（≥ 8 字）并把 `by` / `git_head` / `reason` / `accepted_non_ok` / `history` 写进 `baseline.json` 的 `meta`，拒绝时零写入；`blind` 项已清零（补的是真实信号，不是放宽判据）；状态数由 14 补到 17，「编辑已有」分支已纳入。仍未进 `test:all`（约 11 分钟 + 需真实显示器，挂 pre-commit 会被 `--no-verify` 绕过）。台账 202 条 = 189 closed + 4 wontfix + 9 open。

## 14. 未做 / 下一轮

1. `popup/有产出` 状态仍未覆盖 —— 需要一个可用的 AI 站点，或给 popup 加一个可测试的产出注入点（改产品代码，需单独决策）。
2. 基线 `history` 上限 20 条，超出丢最旧；若某段时间收编很频繁，更早的审批理由会消失（当前仓库历史里仍查得到，`git log -p baseline.json` 是兜底）。
3. `refreshBtn` 现在会显示「刷新于 HH:MM:SS」，但**没有 loading 态**：数据量大时仍有一小段「不知道在不在转」的时间。真正的修法是首帧先给 spinner/禁用态，属另一件事（改交互流程，需单独决策）。这也是它现在还留着的最后一点「观察项」。
4. 未测：键盘全路径（Tab 序、方向键切 Pack 已由 `gate:pack-select` 覆盖，但四页的完整键盘序没有）。
5. `style-editor` 的 `openEditor` 新增了 `confirm`（丢内容前问一句）与 `alreadySame`（重复点同一张卡只提示不重填），但**都没有 jsdom 单测**——该文件目前没有 harness（`popup` / `pack-editor` / `settings` 都有）。补 `tests/helpers/style-editor-harness.mjs` + 三条测试（有内容点新建会问 / 重复点同一张卡不重填 / 预设态字段锁定）是下一轮性价比最高的一步：秒级、不用浏览器。
6. **N202**（P3）：预设只读态的 7 个禁用控件没有一句解释。这是本轮 7 条 `warn` 的来源，也是最容易修的一条（加一行常驻 hint，但需过 `gate:ax` / `a11y` / `geometry`）。
