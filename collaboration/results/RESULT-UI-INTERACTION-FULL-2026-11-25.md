# 扩展四页「模拟真人点按与输入」全量交互测试回执

- **状态**: completed
- 日期：2026-11-25
- 工单：`UI-INTERACTION-FULL-2026-11-25`（自派：按用户指令「在扩展 UI 模拟真人点按和输入进行交互全量测试，枚举所有元素」）
- 脚本：`chrome-extension/tests/real-machine/walkthrough-interaction-full.mjs`
- 判据：`chrome-extension/tests/real-machine/interaction-baseline.mjs`（跨轮 diff/gate，10 条单测）
- 入口：`npm run audit:interaction`（只枚举 `:inventory`、发布前门禁 `:gate`、收编基线 `:baseline`）
- 证据：`collaboration/results/real-machine-runs/evidence/ui-interaction-full/{inventory,result,baseline}.json` + `shots/`
- 台账：N197 **closed**（P1，本轮发现并修复）、N198 **open**（P2，缺常驻门禁）

## 1. 一句话结论

四个页面、**14 个状态**、**224 个元素条目 / 89 个唯一选择器**，逐个真按/真输入：
**ok 222 · warn 8 · blind 4 · gap 0**，页面 JS 报错 **0**，出网请求 **0**，全量耗时 **8m49s**。
抓到 **1 个 P1 级缺陷**（「+ 添加步骤」会提交整个表单，把 Pack 悄悄存了并关掉编辑器），已修 + 加了源码级守卫。
并补上了**跨轮基线**：`--gate` 判的是「比上一轮有没有变差」，本轮 `新增 0 · 消失 0 · 变差 0 · 变好 0` → PASS。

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

## 3. 抓到的缺陷（N197，P1）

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

## 4. 8 个 warn：全部可解释，不是缺陷

| 项 | 次数 | 判读 |
|---|---|---|
| Pack 卡片/radio「点击前就已是目标态」 | 4 | `popup/已选Pack` 系状态下点那张已选中的卡片 —— 它唯一能做的就是「保持选中」，**幂等** |
| `execute-multi-platform-btn` disabled | 2 | 页面自己写明了理由：「请先勾选至少一个平台」；本测试每个元素独立 reseed，只勾了 1 个平台 |
| `generate-studio-btn` disabled | 2 | 同上：「请先勾选至少一种产物类型」 |

禁用项不是「点了没反应」，是**本来就不让点**。脚本会把页面自己给出的 `.action-hint` 抓下来写进报告 —— N120 当初特意做了可见解释，测试就该把它读出来，否则报告里只剩「disabled」三个字，看的人分不清是设计还是 bug。

## 5. 4 个 blind：判不了，但知道为什么

| 项 | 次数 | 为什么判不了 |
|---|---|---|
| `popup` 的 `refreshBtn` | 3 | 它直接 `chrome.storage.local.get('packs')` 再重绘（不发消息）。数据没变时重绘结果与没点**完全相同**。已选中 Pack 的两个状态下它 ok（状态文案被重置），说明按钮本身是好的 |
| `styleEditor` 的 `createBtn` | 1 | 新建表单已经打开，再点一次「新建」是重复打开同一个表单 |

这两个都属于「**幂等动作，没有可变化的东西**」，不是缺陷。脚本没有把它们记成 `gap` —— 见 §6.6。

顺带一条**观察项**（不进 warn）：`refreshBtn` 在没有数据变化时**没有任何反馈**（无 spinner、无「已是最新」提示）。按钮是好的，但用户点完看不出有没有生效。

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
| `--update-baseline` | 收编为本轮结果（**只覆盖本次跑过的状态**，单页跑不会把基线清成 1/4） |

等级序 `ok < warn < blind < gap`：`blind` 排在 `warn` 之后是刻意的——「有反应但可疑」比「完全没有信号」信息量大。

真实数据上验过四条分支（不靠真跑 11 分钟）：

```
① 未篡改：      added 0 gone 0 worse 0  → gate: []
② 一条 ok→gap： worse 1                  → gate: ["1 项变差"]
③ 删掉一条：    gone 1                   → gate: ["1 项从基线里消失（选择器或文案改了？）"]
④ 无基线：                               → gate: ["没有基线可比（先跑一轮 --update-baseline）"]
```

**元素键的已知代价**：键是 `状态｜元素名`（id / data-testid / label / 文本 / 选择器 依次取第一个）。改选择器路径、改文案、改 id 都会显示成「消失 + 新增」。这不是 bug——结构变了就该有人确认，静默对齐两份 224 行 JSON 才是更坏的选择。

**事件型记录不进基线**：`(download)` 这类条目的条数取决于这轮点了几个导出，放进去只会制造「新增 10 · 消失 0」的噪音。写基线和读基线两头都过滤 `state === "-"`（只过滤一头会让两边口径不一致，反而判成「消失 10 项」）。

## 8. 边界：**没有**覆盖什么（写出来，免得「没找到问题」被读成「没有问题」）

| 区域 | 为什么不覆盖 |
|---|---|
| popup 的执行产出面板 | `#pack-output-fields` 只由 `renderOutputs()` 写，唯一调用点在「真的执行完一次」之后（popup.js:740）。跑一次需要真实登录的 AI 站点。手工改 DOM 造出「有产出」会让面板显示、但模块内 `lastOutputs` 仍是 null，点「导出 JSON」测到的是另一条分支 —— 那种绿比不测更糟 |
| 破坏性动作的**后果** | 清空历史 / 清理重复允许真的执行（那才是它的真实行为），跑完立刻 reseed 复位。因此验的是「点了会不会真的删」，不验「删完 storage 是否长期一致」（那属 SW 单测与 e2e） |
| 输入框的字段级校验 | 只填一段固定样本，不针对每个字段设计非法值。字段级校验属单测；这里只回答「这个框能不能输入、输完页面有没有反应」 |

已知开销：`backBtn` 每条约 31s（`page.close()` 等卸载），4 条 ≈ 2 分钟，占全量 11 分钟的 1/5。不影响结论，但下一轮若要把全量压进 5 分钟内，这是第一个该看的地方。

## 9. 执行命令

本轮回执对应的命令，按实际执行顺序：

```bash
# ① 单页迭代（每次都重新 build，因为改的是 public/*.html）
cd chrome-extension && npm run build

node tests/real-machine/walkthrough-interaction-full.mjs --page=settings
node tests/real-machine/walkthrough-interaction-full.mjs --page=popup
node tests/real-machine/walkthrough-interaction-full.mjs --page=packEditor
node tests/real-machine/walkthrough-interaction-full.mjs --page=styleEditor

# ② 修复 N197 后重建 dist
cd chrome-extension && npm run build

# ③ 最终证据（四页全量，不带 --page）
node tests/real-machine/walkthrough-interaction-full.mjs

# ④ 收编跨轮基线，然后跑门禁验证
node tests/real-machine/walkthrough-interaction-full.mjs --update-baseline
node tests/real-machine/walkthrough-interaction-full.mjs --gate

# ⑤ 单测与 lint
node --test tests/form-button-type.test.mjs
node --test tests/real-machine/style-api-stub.test.mjs
node --test tests/real-machine/interaction-baseline.test.mjs
npm test
npm run lint
```

对外的稳定入口（等价于 ①③ 里的 build + 全量）：

```bash
npm run audit:interaction                      # 四页全量（约 9 分钟）
npm run audit:interaction:inventory            # 只枚举，不交互（约 1 分钟，不写 result.json）
npm run audit:interaction:gate                 # 相对基线门禁（发布前跑这个）
npm run audit:interaction:baseline             # 人判读完 diff 后收编基线
node tests/real-machine/walkthrough-interaction-full.mjs --page=settings   # 单页
```

单页跑**会覆盖** `result.json`（`pageArg` 字段记录跑的是哪一页），四页全量的证据以不带 `--page` 的那次为准。

## 10. 验证结果

### 测试结论

| 验收项 | 真实输出 | 结论 |
|---|---|---|
| 四页全量交互 | `[summary] 状态 14 个 · 元素条目 224 个（唯一选择器 89）` / `[summary] ok=222 warn=8 blind=4 gap=0` | 通过 |
| 页面 JS 报错 | `result.json` 的 `consoleErrors` 长度 = **0** | 通过（上一轮 settings 单页 4 条，真因是桩没挂 context，已修） |
| 出网请求 | `result.json` 的 `outboundAttempts` 长度 = **0** | 通过（上一轮 101 条，见 §6.7） |
| N197 修复前 | 「点『+ 添加步骤』后 storage 从 1 个 Pack 变 2 个、编辑器关闭、步骤没加上」 | 复现成立 |
| N197 修复后 | `addStepBtn — 变化：页面文本长度/步骤行数/状态文案/表单值`（4 个状态全部 ok，不再提交表单） | 通过 |
| 守卫测试 | `node --test tests/form-button-type.test.mjs` → `# pass 3 / # fail 0` | 通过 |
| 桩重构 | `node --test tests/real-machine/style-api-stub.test.mjs` → `# pass 9 / # fail 0` | 通过（四条既有调用方签名未变） |
| 全量单测 | `npm test` → `# tests 1210 / # pass 1210 / # fail 0`（105 个用例文件，其中 1 个未跟踪=本轮新增） | 通过 |
| 跨轮门禁 | `--gate` → `[diff] 对比基线 …：新增 0 · 消失 0 · 变差 0 · 变好 0` / `[gate] PASS` | 通过 |
| 门禁 FAIL 分支 | 真实数据篡改验证：`ok→gap` → `["1 项变差"]`；删一条 → `["1 项从基线里消失…"]`；无基线 → `["没有基线可比…"]` | 三条都按预期拦下 |
| 基线判据单测 | `node --test tests/real-machine/interaction-baseline.test.mjs` → `# pass 10 / # fail 0` | 通过 |
| 全量耗时 | 10m45s → **8m49s**（`backBtn` 的 30s×4 假等待已消除） | 改善 |
| lint | `npm run lint` → 无输出 | 通过 |

元素覆盖分布（`inventory.json`）：

```
popup        6 / 11 / 16 / 11 / 26
settings     19 / 20 / 21
pack-editor  9 / 20 / 28 / 21
style-editor 4 / 12
```

### 逐条判读（非 ok 的 12 条）

8 条 `warn`：4 条「点击前就已是目标态（幂等）」+ 4 条「按钮 disabled 且页面自带解释文案」。
4 条 `blind`：3 条 `refreshBtn`（直接读 storage 再重绘，数据没变时重绘结果相同）+ 1 条 `createBtn`（表单已打开，重复打开同一个表单）。
`gap` 为 0 —— 本轮**没有**任何「有明确负面证据」的项。

## 11. 风险

1. **`blind` 无基线**：`refreshBtn` / `createBtn` 是本轮判过的幂等项。下一轮若它们变成真空转，判据看不出来（仍记 blind）。→ 已记 N198。
2. **单页跑会覆盖 `result.json`**：四页全量的证据只保留最后一次不带 `--page` 的运行。要长期留档需另存。
3. **基线要人工收编**：`--update-baseline` 谁都能跑，没有「谁批准了这次放宽」的记录。当前靠回执 + commit message 承担，属流程约束不是机制约束。
4. **出网闸依赖 Chromium 启动参数**：`--host-resolver-rules=MAP * ~NOTFOUND` 是本轮新增的**硬**边界；若某天换浏览器内核或 Playwright 改行为，这条要重验（`outboundAttempts=0` 是它的观测指标，不是 0 就说明闸没生效）。
5. **破坏性动作真的会执行**：清空历史 / 清理重复是两段式确认，绕过 `confirm` 拦截。reseed 能兜住数据，但**不能**兜住「真的删过一次」这件事本身 —— 若将来接入真实用户 profile，这条路必须换成只读模式。
6. **未覆盖三块**（§7）：popup 执行产出面板、破坏性动作的长期后果、字段级校验。任何「测试全绿」的说法都必须带上这三条边界。

## 12. 回滚

- 产品代码改动只有 1 行属性：`chrome-extension/public/pack-editor.html` 的 `addStepBtn` 补 `type="button"`。回滚 = 删掉这 7 个字符，然后 `npm run build`。回滚后 N197 复现（点「加步骤」会保存并关闭编辑器），因此**不建议**单独回滚这一行。
- 测试与工具改动：`tests/form-button-type.test.mjs`（新增，删掉即回到无守卫状态）、`tests/real-machine/walkthrough-interaction-full.mjs`（新增，删掉不影响任何既有门禁）、`tests/real-machine/style-api-stub.mjs`（重构，`stubStyleApi` 签名不变，回滚只需把 `stubStyleApiOn` 内部的 `target.route` 改回 `page.route`）。
- `interaction-baseline.mjs` + `interaction-baseline.test.mjs`（新增，纯函数 + 单测，删掉不影响既有门禁）。
- `package.json` 加了四条 `audit:interaction*` 脚本，不进 `test:all`，回滚无风险。
- `evidence/ui-interaction-full/baseline.json` 是跨轮门禁的输入：**删掉它会让 `--gate` 判 FAIL（没有基线可比）**，属预期行为，不是故障。
- 台账 `known_gaps.json`：N197（closed）/ N198（open）两条追加。回滚时删这两条并把 `updated_at` 改回上一提交的值。
- 证据与回执（`collaboration/results/...`）纯新增，可直接删除。

## 13. 台账变更

- **N197 closed**（P1）：`addStepBtn` 缺 `type="button"` 导致「加步骤」变成「提交表单」；已修 + `form-button-type.test.mjs` 守卫。
- **N198 open**（P2）：四页交互行为没有常驻门禁。本轮补上了三档入口（`:interaction` / `:gate` / `:baseline`）与跨轮基线 diff（判据已单测），`blind` 项从此有基线可比；仍未进 `test:all`（9 分钟 + 需真实显示器，挂 pre-commit 会被 `--no-verify` 绕过），且基线收编没有「谁批准」的记录。台账 198 条 = 186 closed + 4 wontfix + 8 open。

## 14. 未做 / 下一轮

1. `popup/有产出` 状态仍未覆盖 —— 需要一个可用的 AI 站点，或给 popup 加一个可测试的产出注入点（改产品代码，需单独决策）。
2. 基线收编没有审批记录：`--update-baseline` 谁都能跑，目前靠回执 + commit message 承担。
3. `blind` 项的具体原因仍靠人读（本轮是 `refreshBtn` 幂等 / `createBtn` 重复打开表单）；如果哪天它们真的变成空转，判据只会说「still blind」。
4. 未测：键盘全路径（Tab 序、方向键切 Pack 已由 `gate:pack-select` 覆盖，但四页的完整键盘序没有）。
