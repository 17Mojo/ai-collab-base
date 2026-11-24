# 屏幕阅读器口径实测：AX 树 + 朗读稿

> 探针：`chrome-extension/tests/real-machine/ax-tree-audit.mjs`
> 命令：`cd chrome-extension && npm run audit:ax`（`--script` 打印朗读稿）
> 证据：`collaboration/results/real-machine-runs/evidence/AX-2026-11-23.json`
> 环境：Chrome 147.0.7727.15 · 临时 profile · 四个页面 + popup 选中态
> 单测：`tests/real-machine/ax-tree-audit.test.mjs` 16 条

## 0. 先把边界写清楚

这不是「扬声器输出」。本报告能证明的是：**屏幕阅读器拿到的那棵树里有什么**。
它不能证明的三件事，一条都不假装：

| 不能证明 | 为什么 |
|---|---|
| 语速、重音、停顿、断句 | 那是语音合成决定的，不在树里 |
| VoiceOver 的「转子 / 快速导航」体验 | 是 AT 自己的交互层，CDP 看不到 |
| 盲用户「听懂了没有」 | 需要真人测试，任何自动化都给不出这个答案 |

能证明的是最要紧的那一层：**该念的东西在不在树里、念出来是不是一句人话**。
这一层恰恰是静态门禁和 axe 都覆盖不到的地方。

## 1. 为什么 axe 不够

`axe-audit.mjs` 已经做到违规 0（N104）。但它查的是**可判定的规则**，
有两个盲区，本轮各抓到一例：

**盲区一：状态变化没人播报。**
`#status` 是页脚一个普通 `<footer>`。点「导入」后文字从「状态: 就绪」变成
「状态: 执行中...」，视觉用户看到了，屏幕阅读器**一句话都不说** ——
因为它不在任何 live region 里。axe 对这类问题零告警：它只查「`aria-live`
的值合不合法」，不查「该有 live region 的地方有没有」。

**盲区二：标题层级跳级。**
popup 是 `h1` 之后直接 `h3`（四个面板标题）。视觉上完全正常（字号样式自己定），
但对靠「按标题跳转」导航的用户来说，从 h1 跳下去就没有下一级可达。

这两类都不是「规则违规」，是**体验坏了但规则没写**。

## 2. 首次实测：7 条拦截

```
popup.html               AX  88 条 · 朗读稿 40 行 · 可操作 16/16 有名 · 播报区 2 · 拦截 2
settings.html            AX 145 条 · 朗读稿 64 行 · 可操作 16/16 有名 · 播报区 0 · 拦截 1
pack-editor.html         AX 108 条 · 朗读稿 37 行 · 可操作 10/10 有名 · 播报区 0 · 拦截 2
style-editor.html        AX 174 条 · 朗读稿 65 行 · 可操作 10/10 有名 · 播报区 0 · 拦截 0
popup.html（选中态）      AX  92 条 · 朗读稿 41 行 · 可操作 16/16 有名 · 播报区 2 · 拦截 2
```

| # | 页面 | 问题 |
|---|---|---|
| 1 | popup（默认/选中） | `#status` 不在 live region |
| 2 | popup（默认/选中） | 标题 `h1 → h3` 跳级 |
| 3 | settings | `.status` 不在 live region |
| 4 | pack-editor | `#statusBar` 不在 live region |
| 5 | pack-editor | 标题 `h1 → h3` 跳级（卡片标题由 JS `createElement('h3')` 生成） |

值得记一笔的是**style-editor 报 0 条**——但那不是因为它没问题，而是因为
**我的门禁在那里空转了**（详见 §5）。它用的是一个 2 秒后自动消失的 Toast，
`#toast` 同样不在 live region 里，而 Toast 恰恰是最该被播报的东西。

## 3. 朗读稿：它长什么样

popup 修复后的朗读稿（节选，`--script` 输出）：

```
页面 「Prompt Pack」
  页眉
    标题1 「🧩 Prompt Pack」
  主内容
    文本 「Pack」
    按钮 「↻ 刷新」
    按钮 「📥 导入 / 管理」
    列表 「Pack 列表」
      选项 「知识问答 多平台并发查询 → 共识提取 → 灵魂注入」
      选项 「文章写作 收集观点 → 共识整合 → 个性化输出」
    区域 「多平台共创」
      标题2 「多平台共创」
      复选框 「腾讯元宝」
      复选框 「智谱清言」
      复选框 「文心一言」
      复选框 「DeepSeek」
      文本框 「多平台共创的主题（同一 prompt 并发注入所选平台）」
      按钮 「并发注入并共创」 不可用
      状态 [polite 播报区]
    区域 「Studio 产物生成」
      ...
  状态 [polite 播报区]
    文本 「状态: 就绪」
```

这份稿子立刻暴露了**我自己**的两个问题：

**(a) 我把每句话念了两遍。** 第一版输出是「按钮 「↻ 刷新」」下一行再来
「文本 「↻ 刷新」」。原因是 AX 树里按钮是 `button[name="↻ 刷新"] > StaticText["↻ 刷新"]`，
我照单全收。真实屏幕阅读器不会这样 —— 读到控件只播报它的可访问名。
改成「名字来源是 `contents` 的节点，其文本子节点不再重复念」后，
popup 朗读稿从 40 行降到 29 行。**念两遍不是缺陷，是我的尺子在骗人。**

**(b) 两个输入框的名字只来自 placeholder**（X8）。placeholder 是视觉提示，
把它当唯一的名，等于让「输入框叫什么」取决于设计稿上的一行灰字。
已补 `aria-label`。

## 4. 改了什么

| 改动 | 文件 | 原因 |
|---|---|---|
| 四个状态容器加 `role="status" aria-live="polite"` | popup / settings / pack-editor / style-editor | 文字变了没人播报 |
| Toast 的 `role` 随语义切换：错误 `alert`、普通 `status` | `style-editor.js` | 报错必须打断，不能排在一句话后面 |
| 四个面板标题 `h3 → h2` | `popup.html` | 消除 h1→h3 跳级 |
| 卡片标题 `createElement('h3') → 'h2'` | `pack-editor.js` | 同上（这一处是 JS 生成的，静态扫描看不见） |
| 两个输入框补 `aria-label` | `popup.html` | 名字不该只依赖 placeholder |

CSS 选择器同步改（`.panel h3 → .panel h2`、`.pack-info h3 → .pack-info h2`），
字号与间距沿用原规则，几何门禁复测无变化（`audit:geometry` PASS 0 条）。

修完：**5 个视图全部拦截 0，播报区 3/1/1/1/3**。

## 5. 门禁的自我体检：那次「报 0 条」其实是空转

style-editor 第一次报「拦截 0」，我差点当成「这页最干净」。真相是
`PAGES` 里给它声明的状态容器是 `.status-bar` —— **这一页根本没有这个元素**，
于是 `statusSelectors` 循环一次都没进，检查变成空转。

这正是本项目反复踩的**假绿**形态：不是判据写错，是**判据没有对象**。
所以加了一条守卫：**声明了就必须命中至少一个元素，否则直接抛错**。
报错文案里写清了两种正确处理方式（选择器过期 → 修；本页确实没有 → 删掉声明），
不留「留着假装查过」这条路。

改完立刻暴露：style-editor 的状态区是 `#toast`，加进声明后它报拦截，
补 `role` 后转绿。

### 变异反证（3 条，全部咬住）

| 变异 | 结果 |
|---|---|
| 摘掉 popup 页脚 `role="status" aria-live="polite"` | FAIL 2 条（默认态 + 选中态都报 `#status`）|
| 把一个 `h2` 改回 `h3` | FAIL 2 条（`X2-heading-skip` h1→h3）|
| 把 style-editor 的状态容器声明成不存在的 `.status-bar` | 抛错「命中 0 个元素 —— 状态播报检查会空转」|

判据本身另由 16 条单测覆盖，每条规则都钉了**正反两面**（该报的报、不该报的别报）。
其中「X5 反例：`checked=false` 也是已暴露」和「X8 反例：名字来自 aria-label 不报」
是刻意写的 —— 误报会让人去改好代码，比漏报更难查。

## 6. 还没覆盖的

- **真扬声器**：语速/重音/停顿，以及「听完一遍能不能操作对」这件事，只有真人能给答案。
- **VoiceOver / NVDA 的转子与快速导航**：属于 AT 交互层，CDP 不可见。
- **站点页面**：本探针只覆盖扩展自己的四页。
- **交互行为**：本探针查的是**树**，不是**交互**。`role` 承诺了方向键却没实现，
  在树里看不出来 —— 已实测到一例（N111：Pack 列表 listbox 不响应 ↑↓）。
  要覆盖这一类，得另建按键级门禁，不能指望本脚本。
- 上面四条本轮**没有做**，别把 `audit:ax` 的 PASS 读成「屏幕阅读器体验合格」。

## 7. 接线：不接进默认链，等于没有（2026-11-24 补）

第一版只加了 `npm run audit:ax` 这个命令。问题是**没人跑就等于没有** ——
axe 审计就是前车之鉴：N104 跑过一次，此后一直没进回归，三个月后状态栏才又长出
「不播报」的毛病。所以这一轮把接线本身也做成了门禁：

```
"test:all": "npm run lint && npm test && npm run gate:ax"
"gate:ax":  "node build.js && node tests/real-machine/ax-tree-audit.mjs --gate"
```

### 为什么要一个 `--gate`，而不是直接复用 `audit:ax`

每跑一次，证据 JSON 的 `generatedAt` / `chromeVersion` 都会变。若门禁也写
`collaboration/results/.../evidence/AX-<date>.json`，**每次跑门禁都会弄脏工作区** ——
跑得越勤 diff 噪音越大，最后没人愿意跑。所以判据完全相同（同一个 `audit()`、
同一份 `PAGES`），只差落盘位置：

| 入口 | 证据落点 | 用途 |
|---|---|---|
| `npm run audit:ax` | `collaboration/results/.../evidence/AX-<date>.json` | 人工取证，留档可复核 |
| `npm run gate:ax`（`--gate`） | `chrome-extension/.runtime/ax-gate-<date>.json`（gitignored） | 纳入 `test:all`，不污染版本库 |

实测：跑完 `test:all` 后 `git status` 里**没有**证据文件的改动。

### 三条接线守卫（变异 3/3 咬住）

接线本身写成三条单测，因为「改了脚本但门禁没跟上」和「没写门禁」后果一样：

| 守卫 | 变异 | 结果 |
|---|---|---|
| `test:all` 必须含 `gate:ax` | 删掉 `&& npm run gate:ax` | 转红 |
| `gate:ax` 必须带 `--gate` | 去掉 `--gate` | 转红 |
| `gate:ax` 必须先 `build` | 去掉 `node build.js &&` | 转红 |

第三条最容易被忽略：不先 build，审的就是**上一次的 dist**，改了 HTML 却看不到变化 —— 假绿。

### 端到端反证

不是只验单测，而是把整条链跑一遍：摘掉 popup 页脚的 `role="status" aria-live="polite"`，
然后 `npm run test:all` ⇒ **EXIT=1**，报两条 `X3-status-not-live`（默认态 + 选中态）。
还原后 EXIT=0。**这条链真的会红，不是摆设。**

### 代价与风险

- `test:all` 从约 22 秒变成约 **32 秒**（多一次 build + 起一次真浏览器）。
- **需要真浏览器 + 显示环境**。`test:all` 从「纯 CPU、可在无头机器跑」变成「必须有 Chrome 与窗口」。
  若将来上无头 CI，应给 `ax-tree-audit.mjs` 加 headless 支持，或把 `gate:ax` 拆成单独的 CI job ——
  **别改成「跑不起来就跳过」**，那等于把门禁重新变回装饰。
- 与其它真机脚本共用 `/tmp/ai-collab-ax-profile`；若同时有别的脚本在跑，会因 profile 锁直接失败。
  这是期望行为（宁红不假绿），但要知道失败原因可能只是「另一件事正在跑」。

---

## 验证结果

- `npm run audit:ax`：**PASS，拦截 0 条**（5 个视图：AX 88/145/108/174/92 条，朗读稿 29/57/26/60/29 行，可操作控件 16/16、16/16、10/10、10/10、16/16 全部有名，播报区 3/1/1/1/3）
- `npm run audit:a11y`（axe）：**违规 0**（节点 63/92/90/76/63）
- `npm run audit:geometry`：**PASS 0 条**（标题层级改动未影响任何几何）
- `npm run test:all`：**EXIT=0**，约 32 秒（lint + 951 条单测 + AX 树门禁）
- `npm test`：**951/951**（新增 `ax-tree-audit.test.mjs` 19 条；测试清单 82 个文件全部受跟踪）
- `npx eslint .`：干净
- 全量 `pytest tests`：**3349 passed / 1 skipped**
- 变异反证：3 条全部咬住（见 §5）

## 风险

- `role="status"` + `aria-live="polite"` 会让状态栏**每次更新都被播报**。若某条路径高频刷状态（如逐条进度），
  可能变成噪音。本轮四页均为低频状态（就绪 / 已保存 / 已加载 N 个），未观察到抖动；
  将来若加进度条式更新，应改成 `aria-live="off"` + 结束时一次性播报。
- 标题 `h3 → h2` 只改了标签与选择器，样式规则继承原值。已用几何门禁验证无位移，
  但**视觉回归靠的是数值，不是眼睛** —— 若要更稳，需补一次截图对比。
- `X8`（placeholder 当名字）判为**提示**而非拦截：它不违规，只是不稳。

## 回滚

单文件可逆，三段独立：

1. `git revert` 本次提交即可整体回退；
2. 只回退播报：删掉四个容器上的 `role="status" aria-live="polite"`，并把 `showToast` 里的 `setAttribute('role', ...)` 删掉；
3. 只回退标题：`h2 ↔ h3` 反向替换，选择器 `.panel h2 → .panel h3`、`.pack-info h2 → .pack-info h3`、`createElement('h2') → 'h3'`。

回滚后 `audit:ax` 会立刻转红 —— 这正是它该做的事。
