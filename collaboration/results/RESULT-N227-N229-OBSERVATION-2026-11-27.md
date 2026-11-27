# interaction 探针的三处「尺子坏了」（N227 / N228 / N229）

- 日期：2026-11-27
- 结论：上一轮遗留的三件收尾都做完了，但这轮**不是「顺手补两句文案」**——过程中挖出探针自己的三个缺陷，其中两个是「报告说通过、实际没在检查」那一族（N227 / N228），第三个是归因靠猜（N229）。修完后全量复跑：**ok 378 · warn 22 · blind 0 · gap 0**，`consoleErrors = 0`，`mutChannel.probeFailures = []`（20/20 状态阳性对照通过）。
- 台账：226 → **229** 条，open 仍为 0。单测 1410 → **1428**（+18）。

---

## 1. 这一轮最该记住的一件事

**「某个判据从来没工作过」比「某个判据偶尔判错」难发现得多。**

N227 的表现是：`__mut = -1`。而差分拿 `-1` 与 `-1` 相比等于「没变化」——一个**坏掉的探针**和一个**真的没动的页面**，在报告里长得一模一样。它从这条通道发明那天起就是死的，中间跑过好几轮全量，没有任何一次报告变红。

这类缺陷的通用解法只有一个：**阳性对照 + 坏掉要硬失败**。这轮加的三处都是这个形状：

| 位置 | 阳性对照 | 坏掉的表现 |
|---|---|---|
| DOM 变更通道 | 每个状态开页后改一下 `<html>` 属性，`__mut` 必 +2 | `probeFailures` 非空 ⇒ `exit 2` |
| 预期 404 声明 | 单测喂实测那一对（URL + 文本） | 8 条护栏，含「用 text 当 URL 必须不命中」 |
| 熔断 | 同一异常刷屏 20 条 | `exit 2`，别把 363 条 gap 当产品结论 |

## 2. N227（P1）：DOM 变更通道从诞生起就是死的

实测回执（严格照 `preparePage` 的写法复现）：

```json
{"init":{"hasDocEl":false,"ready":"loading"},"mut":-1,
 "err":"TypeError: Failed to execute 'observe' on 'MutationObserver': parameter 1 is not of type 'Node'."}
```

`page.addInitScript` 在「新文档刚创建、`readyState === 'loading'`」时执行，那一刻 `document.documentElement` **还是 null**，`observe(null, …)` 抛 TypeError，被 catch 吞成 `__mut = -1`。

修：观察目标换成 `document`（任何时刻都是 Node，`subtree: true` 覆盖范围不变）；失败原因写进 `__mutErr` 进快照；每个状态跑阳性对照；`__mutWhat` 改成读一次就清空（原来的「只增不满、满 8 条 break」在通道活着时立刻露馅——页面解析本身就产生 7~8 条变更，窗口在 `goto` 阶段就被占满）。

独立复现脚本的实测：装载即记 7 条、阳性对照正好 +2、真实动作（改文字 + 加节点）+2。

**诚实记录**：本轮全量里 **0 条判定依赖 mut 通道**（`只有 DOM 结构变更` 计数 = 0），因为 blind 本来就是 0。修它的价值是「以后不会再静默失明」，不是「这轮数字变好」。报告里不许写成提升。

## 3. N228（P1）：我自己把 363 个元素判成了 gap

在 `hasSignal` 分支里写 `OPAQUE_EFFECT_NOTE[label]`，而 `const label` 在同一函数**后面**才声明 ⇒ TDZ：

```
动作抛错：ReferenceError: Cannot access 'label' before initialization   × 363
```

`ok=12 warn=25 blind=0 gap=363`。**363 条 gap 的 `actual` 一字不差**，这本身就是最强的信号——363 个不同控件不可能以同一种方式一起坏。而发现它的时机是跑完 16 分钟看 tail 的那一刻。

这一轮因此加了两样东西：

1. **修 TDZ**：就地拼元素名，不跨作用域借变量，注释里写明为什么宁可重复一行。
2. **熔断**：连续 20 条 gap 且 `actual` 完全相同 ⇒ 打印「这不是 20 个按钮一起坏，是探针自己在抛同一个错」+ `process.exit(2)`。阈值也上护栏（≤50），防止有人把它调到等于没有。

## 4. N229（P3）：192 条 404 与「归因只能靠猜」

两件事，第二件比第一件严重。

**① 这些 404 是测试装置的回声。** `public/advanced-cards.js:259-260` 每次「↻ 重新检测」都打 `/api/orchestration/status` 与 `/api/hooks/status`，而 `style-api-stub.mjs` 只实现 `/api/soul/styles`，其余路径按设计回 404。20 个状态累计 192 条。

**② 我第一版把路径写错了。** 写成 `/api/notebooklm/status`——那是 `src/background/` 里桥接器用的地址，**页面根本不请求它**。表现是「表里有一条、实际一条也没滤掉」，而且不报错。

为什么当时会写错：404 的 `m.text()` 是一句通用话术，**不含 URL**（URL 只在 `m.location().url`）。光看报错根本分不清是哪条路径，只能凭印象。所以这轮除了改对路径，还加了 **`resource` 字段**——未命中的报错一律记下 `locUrl`，下一次哪条路径没被声明，直接现形。

现在的分栏：

```
[summary] 预期内失败 192 条（不计入上面的报错）
   · 192 条 ← advanced-cards.js 每轮重检测都打 /api/orchestration|hooks/status …
```

`consoleErrors = 0`（真实报错 0 条，与上一轮 `pageerror = 0` 一致）。

## 5. `advRefreshBtn` 的文案

原来只写「发出 7→9 个网络请求」，读的人没法判断这是「探针漏了界面反馈」还是「界面上本来没什么可看」。现在结论里直接写明：

> 注：这是**幂等重检测**，唯一的用户可见反馈是状态栏在「未知 → 检测中… → 未知」之间闪一下；目标地址不通时实测全程 <5ms（30 次 ×5ms 采样只看到两端），探针点击后 150ms 才采样，抓不到中间态。所以以出站请求为准 —— 它证明「按钮确实让后端重算了一遍」，但**不证明**「用户真能看见检测中」；后者要给状态加最短可见时长（改产品），不是改探针。

## 6. 基线漂移：absorb 掉了，理由写在 baseline.json 里

门禁若只看 `worse` 会漏掉一类东西：**基线里没有的元素永远不可能变差**。本轮吸收前的 diff 是「新增 57 · 消失 24 · 变差 0」。

- 消失的 24 条全是 packEditor 的位序选择器：`div:nth-child(5)` → `div:nth-child(7)`，因为新增了「兼容目标 + 复制命令」控件把位序挤了两位。逐条核对结构尾部一字不差，**不是控件被删**。
- 新增的 57 条全部 `ok`（含 `compatTarget` / `copyCompatCmdBtn` 及 4 个状态下的兼容输入框）。

已 `--update-baseline` 收编（388 条元素记录），理由连同执行人、`git_head` 一起写进 `baseline.json` 的 `meta`。

## 7. 验证清单

| 项 | 证据 |
|---|---|
| 单测 | **1428 / 1428**（+18，新增文件 `tests/interaction-observation-channels.test.mjs`） |
| lint | 三个改动文件 0 问题 |
| 护栏变异 | observe 改回 `documentElement` ⇒ 1 红；文本正则去掉 404 ⇒ 1 红；不调阳性对照 ⇒ 1 红；通道坏不设 exit 2 ⇒ 1 红；阈值 2000 ⇒ 1 红；只设 exitCode 不中断 ⇒ 1 红；不记 `resource` ⇒ 1 红；路径改回 notebooklm ⇒ 2 红。**每次只红该红的那条**，复原全绿 |
| 单页冒烟 | `--page=settings`：ok 81 / warn 0 / blind 0 / gap 0，预期内失败 162 |
| 全量 | ok 378 · warn 22 · blind 0 · gap 0 · `consoleErrors=0` · `expected=192` · `probeFailures=[]` |
| 门禁 | `--gate` 相对新基线（388 条）：**PASS —— 与基线相比没有变差** |

## 8. 一处需要有意识纠正的旧结论

上一轮我在报告和 memory 里把那些 404 归因为「本机 8000 对 `/api/notebooklm/status` 的故意 404」。**这个归因是错的**：页面根本不请求那个地址（它只出现在 `src/background/notebooklm-packexecutor-bridge.js`）。真正被打的是 `advanced-cards.js` 的两个 `/api/…/status`。

错在**拿一句通用话术当证据**——404 的 `text()` 不含 URL，看着像「知道是哪条路径」，其实什么都不知道。现在 `consoleErrors[].resource` 会带上真实 URL，同类归因不必再靠印象。
