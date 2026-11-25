# RESULT — 第二轮真人探索：走第一轮没走过的路（400×600）

- **状态**: completed
- 日期：2026-11-25 11:50–12:20（GMT+8）
- 前置：`RESULT-FIRST-USER-SESSION-2026-11-25.md`（第一轮只走了主线：选 Pack → 填输入 → 运行 → 看产出 → 复制）
- 执行者：WorkBuddy（Agent 模式），用户指令：「继续挖交互问题」
- 证据：`.runtime/evidence/second-pass-2026-11-25/`（修复前）、`.runtime/evidence/second-pass-final-2026-11-25/`（修复后）
- 脚本：`chrome-extension/tests/real-machine/second-pass-explore.mjs`

## 总判

一个新人不会只走主线。他会好奇点开「多平台共创」「Studio」，会想知道「↻ 刷新」是干什么的，会在长 prompt 里按回车，会按 Tab 找焦点。

**这些路一次都没走过，也就从没被检查过。** 本轮走完，收获 4 条新缺陷（1 条 P1、3 条 P2），其中 P1 那条足以让人丢内容。

同时我自己在走查工具上犯了 4 次同类错误——这部分写在最后，因为它比缺陷本身更值得记。

## 走了哪 8 条路

| 编号 | 路径 | 结论 |
|---|---|---|
| E1 | 展开「多平台共创」 | 按钮仍在一屏内（top 502→546）；**没说需要目标站点**（N177）|
| E2 | 展开「Studio」 | 同上（N177）|
| E3 | 多平台空态（0 勾选 → 实际 4 个全勾）| 提示「请先填写主题」准确；点禁用按钮无反应（**不算缺陷**）|
| E4 | Studio 勾一项后 | 按钮启用；同样没说发到哪（N177）|
| E5 | 「↻ 刷新」 | **选中被清掉、面板与内容还在、按钮仍可点、点了真跑**（N176/N178）|
| E6 | 键盘 Tab 14 次 | 焦点环正常，无丢失（**不成立**）|
| E7 | 长 prompt 换行 | 全部字段是单行 `input`；本 Pack 只有两个短字段（**属设计约束**）|
| E8 | 字段普查 | 2 个字段：主题（必填）/ 读者层次；均无 maxlength |

## N176（P1）：刷新把「界面」和「内存」拆成两套真相

选中 Pack、打字、点「↻ 刷新」——四件事同时发生且互相矛盾：

| 观察项 | 刷新前 | 刷新后 |
|---|---|---|
| 列表里选中的 radio | `xiaohongshu-knowledge-creator` | **null** |
| `#pack-input-panel` | 展开 | **仍展开** |
| 输入框里的字 | 「这是一段我不要丢失的内容」 | **还在** |
| `#status` | `已选 xxx，填写输入后运行` | **`就绪`** |

根因：`loadPacks()` 用 `packList.textContent = ''` 重建整张列表（radio 全是新建的、`checked=false`），但它**完全不碰** `#pack-input-panel` 与 `selectedPackId`。

后果不止「看起来怪」——按 300ms 采样的时序探针实测，刷新后直接点「运行 Pack」：

```
300ms   status        状态: 执行中...
600ms   status error  状态: 执行失败: Step step_2_hook failed: 无法把提示词发到标签页 1785716106：…
```

**界面上没有任何 Pack 被选中，但按钮能点、点了真的发出去。** 列表里有多个 Pack 时，用户无法判断这一跑跑的是哪一个。

→ 修复：`loadPacks()` 进来先快照、出去再接着（详见台账 N176）。真机复跑：`packChecked` 保持、状态栏变成「已刷新，已选 …，你填的内容已保留」。

## N178（P2）：同一根因的第二个出口

```
填好「刷新测试内容 A」→ 点刷新（字还在）→ 点回同一个 Pack → 输入框变空
```

`lostOnReselect: true` → 修复后 `false`。

最坑的是「看起来还在」：用户判断「没丢」，随手点一下 Pack 确认，内容蒸发，无确认无撤销。

## N179（P2）：方向键浏览把草稿清掉

这条是拆 N178 时顺带发现的，也是本轮唯一一条**不是从界面上看到、而是从门禁口径里逼出来**的：

```
选中 A，填一段话 → 按 ↓ 到 B（面板空）→ 按 ↑ 回 A（还是空）
```

N114 修过这个手势的另一半副作用（曾经每按一次方向键就往外发一次提示词），但「浏览不要丢草稿」那一半没修。

→ 修复：`packDrafts` 按 pack_id 存草稿，切走存、切回填（复用 N176 的回填函数）。

## N177（P2）：两处外发面板都不说前提

| 面板 | 默认勾选 | 已有「为什么点不动」 | 有没有说「需要目标站点」 |
|---|---|---|---|
| 多平台共创 | **4 个全勾** | 「请先填写主题」（准确）| **没有** |
| Studio | 0 个 | 「请先勾选至少一种产物类型」（准确）| **没有** |

危险点在多平台：默认全勾 ⇒ 填个主题点一下，**同时往 4 个平台注入**。真实前提是那 4 个页面都开着且已登录。

→ 各补一句常驻说明。**没改默认全勾**——那会改变行为，留给你决定。

## 查过但**不成立**的三条（诚实记录）

1. **Tab 焦点会「消失」**：Pack 的 radio 是 `1×1` 视觉隐藏，我第一版判据 `r.width>0 && r.height>0` 把它判成「可见」。查 CSS 才发现焦点环画在整张卡上（`.pack-item:has(.pack-radio:focus-visible)`）。**缺陷不成立，是我的尺子错。**
2. **点禁用按钮没反应**：`status` 仍是「就绪」、`#multi-platform-status` 空。但按钮上方本来就有可见的原因文案（`hintVisible: true`）——禁用按钮不该有反应。
3. **所有输入框都是单行**：`input.type='text'`，Shift+Enter 无效（「第一行第二行」拼成一行）。但本 Pack 只有「主题」「读者层次」两个短字段，单行合理。**属设计约束**；将来若有 Pack 需要长 prompt，这里会变成真问题（已记）。

## 走查工具自己犯的 4 次错（比缺陷更值得记）

| # | 错在哪 | 后果 |
|---|---|---|
| 1 | 改完 `public/` **没 `npm run build`** 就跑真机 | 验的是 `dist/` 里的旧代码，一度误判「修复无效」 |
| 2 | 判据 `/先打开\|需要打开/` 扫整块 `innerText` | 文案实际是「请先在那个页面上打开」「需要各自开着页面并已登录」⇒ **写了却判成没说** |
| 3 | `1×1` 元素被判成「可见」 | 焦点缺陷假阳性 |
| 4 | 用 `dispatchEvent('change')` 测「点回同一个 Pack」 | 伪造了一次**不会发生**的事件（真机点已选中的卡不派发 change）|

第 1 条最危险：它让「修好了」看起来像「没修」。**真机结论必须以 build 之后为准。**

第 4 条还有个副产品——正是为了查清它，才发现 N179。

## 修复后实测

| 指标 | 修复前 | 修复后 |
|---|---|---|
| 刷新后 `packChecked` | null | `xiaohongshu-knowledge-creator` |
| 刷新后 `#status` | `就绪` | `已刷新，已选 …，你填的内容已保留` |
| `lostOnReselect` | true | **false** |
| 多平台 site-hint | 无 | 「这些平台需要各自开着页面并已登录…」|
| Studio site-hint | 无 | 「会把主题发到当前标签页的 AI 站点…」|
| 多平台按钮 top | 502 | 546（仍 fullyInView）|

## 执行命令

```bash
cd chrome-extension

# 1) 探索（修复前，两轮：第一版判据有误，修好判据后重跑）
node tests/real-machine/browser-host.mjs serve            # CDP 宿主，端口 9223
node tests/real-machine/second-pass-explore.mjs           # 400×600，只走没走过的路

# 2) 状态时序探针（E5c 的两次采样有竞态，用它拿确定时序）
node .runtime/probes/probe-status.mjs

# 3) 改动后必须构建再验真机（这是本轮踩的第一个坑）
npm run build
node .runtime/probes/check-fresh.mjs                      # 确认 dist 里是新代码
EXPLORE_OUT=.runtime/evidence/second-pass-final-2026-11-25 \
  node tests/real-machine/second-pass-explore.mjs

# 4) 门禁
npm test
npm run lint
npm run gate:geometry
npm run gate:a11y
npm run gate:ax
node tests/real-machine/popup-keyboard-probe.mjs --gate
node tests/real-machine/walkthrough-run-history.mjs --gate
node tests/real-machine/walkthrough-pack-chain.mjs --gate
npm run audit:ui-acceptance

# 5) 定向变异（6 条新锚）
MUTATION_TESTFILE=popup-refresh-consistency.test.mjs \
  node tests/real-machine/mutation-check.mjs
```

⚠️ 六个 `gate:*` 脚本每个都先 `npm run build`，**不能并行跑**——它们会互相清写 `dist/` 和 `.vite-tmp/`，本轮并行跑出过 5 个假 FAIL。

## 验证结果

- 新门禁 `tests/popup-refresh-consistency.test.mjs` **11 条**。其中两条守的**不是文案**，而是两种不可能的组合：
  - 面板展开 ⇒ 必有 radio 被选中
  - 运行按钮可用 ⇒ 必有 radio 被选中
- 新变异锚 **6 条，定向 6/6 全杀**。
- 其中一条最初「存活」，查出来是**第三类假存活**：我给「刷新后恢复选中」写了 `restoredRadio.checked = true`，但 `selectPack` 内部的 `markSelectedPack()` 也在设 `radio.checked` ⇒ 同一行为两份实现，变异只打掉一份。删掉冗余那行后锚才杀得死。这条已写进 `mutation-check.mjs` 顶部说明。
- `npm test` **1179/1179**、lint 0、geometry PASS、a11y 违规 0、ax 拦截 0、pack-select / history / pack-chain 全 PASS、UI 走查 **31/31 ok**。
- 真机复跑（build 之后）：`packChecked` 保持、状态栏「已刷新，已选 …，你填的内容已保留」、`lostOnReselect: false`、两处 site-hint 读得到。

## 风险

1. **`loadPacks()` 的收尾分支变复杂了**（四条路：恢复成功 / 字段变更 / Pack 消失 / 从没选过）。风险在于某条路漏了 `updateStatus`，状态栏就会停在上一条的文案上。已用门禁覆盖后两条（Pack 消失走 warn、从没选过仍是「就绪」），前两条靠真机复跑确认。
2. **`packDrafts` 是只在内存里的 Map**，popup 关闭即丢。这是刻意的（草稿不是数据，不该进 storage），但用户若期待「关掉再开还在」会失望。台账里没记，因为它是设计选择而不是缺陷。
3. **两处 site-hint 让面板变高了 44px**（多平台按钮 top 502→546）。400×600 下仍 `fullyInView`，但再往里加文案就会把按钮顶出视野。
4. **`selectPack` 现在多了一次 `readFieldValues()` + Map 写**（切 Pack 时）。纯内存操作，无 IO，但它在 `selectPack` 的最前面——若将来 `readFieldValues` 变成异步，这里会静默失效（没有 await）。

## 回滚

```bash
# 整体回滚本条提交（不含台账与回执则只回滚代码）
git revert <本提交哈希>

# 只回滚代码，保留台账/回执（事故时更常用）
git checkout HEAD~1 -- chrome-extension/public/popup.js \
                        chrome-extension/public/popup.html
npm run build     # 必须重建，否则真机仍跑修好的 dist
```

回滚后需要重新打开 popup 页（`chrome://extensions` → 刷新扩展）才生效。

## 台账

**179 条 = 171 closed + 4 wontfix + 4 open**（N168 / N169 / N170 / N171，全 P3）。

**P1 与 P2 已清零。**

## 未做 / 建议下一步

1. 多平台「默认 4 个全勾」是否改成不全勾 —— 改变了行为，需要你拍。
2. 全量变异（现在 285 条）未跑，只有定向 6/6。上轮遗留的全量复跑仍未做。
3. N170（中间产物仍占产出主位）是剩余 4 条里唯一 P2→P3 边界项，N174 只做了缓解。
