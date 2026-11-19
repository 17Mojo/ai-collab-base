# 6 站全量回归 · 2026-11-19（HEAD = 7c27337）

回答的问题是：**「项目全量实测达成还有多少路要走」**。

前一版盘点里有一句话必须先兑现：6 站最新的 8/8 是 11-19 17:02–19:42 拿的，而 N65 的 dist 构建完成于 **19:14**
⇒ kimi / chatglm / yiyan / yuanbao / stepfun 那几轮的绿是**重构前**代码拿的。
本文件就是在 HEAD 上重跑一遍的结果。

---

## 1 · 前置条件

开跑前跑了预检（`L2-precheck-2026-11-19.active6.ready.json`）：

```
allConfirmed: true
loggedIn: [stepfun, yuanbao, chatglm, yiyan, kimi, deepseek]
notLoggedIn: []   loginUnconfirmed: []
```

6 站 `loggedIn && accountUnverified === false`。这是 12:56 真人在登录窗口里补齐 4 站之后的结果。
（不重复 N63 那个坑：上一轮深夜跑，凭据 4 站齐掉，8/8 根本没开始。）

---

## 2 · 结果：6 站全绿，但「全绿」只说了一半

| 站 | 步骤 | exec | 发送路径 | 按钮 | 回车 | 期望 | 一致 | 耗时 | errors |
|---|---|---|---|---|---|---|---|---|---|
| deepseek | 8/8 | true | **button** | 7 | 0 | 7 | ✓ | 79s | 0 |
| yuanbao  | 8/8 | true | **enter**  | 0 | 7 | 7 | ✓ | 102s | 0 |
| yiyan    | 8/8 | true | **enter**  | 0 | 7 | 7 | ✓ | 110s | 0 |
| kimi     | 8/8 | true | **enter**  | 0 | 7 | 7 | ✓ | 148s | 0 |
| stepfun  | 8/8 | true | **button** | 7 | 0 | 7 | ✓ | 253s | 0 |
| chatglm  | 8/8 | true | **enter**  | 0 | 7 | 7 | ✓ | 375s | 0 |

合计 **48/48 步、`errors: []`、净跑 1067s ≈ 17.8 分钟**。
每站的 `sendPath.status` 都是 `captured` 且 `belongsToThisRun: true`（不是上一轮的残留），
`expectedSends: 7` 与 `total: 7` 用 `matchesExpected: true` 对上了。

`expectedSends` 为什么是 7 而不是 8：`step_1_topic` 是 `type: "local"`，本地拼提示词不调 AI。
**步骤数 ≠ 发送数**，分母必须按 `steps.filter(s => s?.type !== "local").length` 算。

---

## 3 · 这张表真正说的事

端到端能跑通，6 站都是。**但发送分两条路，其中一条在 4 站上是死的。**

`path: "enter"` 不是「Enter 更能用」的选择，是 `reason: "no-button"` 的**降级**：
`findElement(config.sendButton)` 在真页面上返回了 `null`，`decideAndSend()` 才走兜底派发 keydown。

这 4 站的 `sendButton` 选择器，是同一套从模板抄下来的四行：

```js
sendButton: [
  'button[type="submit"]',
  'button[aria-label*="发送"]',
  'button[class*="send"]',
  "button[data-send]",
],
```

chatglm / kimi / yiyan / yuanbao 四个文件逐字相同（yiyan 与 yuanbao 多一行 `data-send`，
但顺序与其余三行完全一致）。**它们没有任何一条是按真机 DOM 反推出来的**——
这正是 N64 在 deepseek 上治好同一个病之前的样子：adapter 有一份选择器，没人验过它认不认得真页面。

### 3.1 这一步比矩阵能说的更远

矩阵对这 6 站的 `getSendButton()` 现在是 `SKIP`，理由是
「真机快照 `sendButtonFound=false`（采集器用的是同一个 `adapter.getSendButton()`），mock 却命中——那命中不构成真机证据（N59 假绿）」。

这是 N59 的对账判据在如实工作：矩阵不再假装验过了。但它只能说到「**未验证**」。
今天的真机回执把它推到「**已确认是 0 命中**」——差别在于，前者还留着「也许只是快照旧了」的余地，后者没有余地。

所以 N59 的状态要改一句：不再只是「矩阵自证」的方法论问题，而是有了
**当场运行时的反证**（11-19 13:00–13:17，HEAD 代码，真页面，4 站 28 次发送全部走兜底）。

---

## 4 · 距「全量实测达成」还差什么

按「能不能拿这台机器上跑出来的东西当证据」分档：

**A 档 — 已有真机见证，可直接引用**
- 6 站端到端 8/8（本文件 §2，HEAD 代码，同一天）
- 发送路径可观测（N67）：每站能答「点了按钮还是敲了 Enter」
- deepseek 按钮路径（N64+N65）：7/7 走按钮、0 兜底
- stepfun 按钮路径：7/7 走按钮、0 兜底（本轮新拿到，此前只有「8/8 无超时」的推理）

**B 档 — 已知要改，但还没动**
- **4 站按钮路径**（N68，本文件新建）：yuanbao / yiyan / kimi / chatglm 的生产发送全部靠 Enter 兜底。
  要修就得照 deepseek 的路子来一遍：真机只读探针 → 选择器反推 → fixture 按工件重建 →
  矩阵解除 SKIP → 变异锚。每站一套，不能复用。
- **N59**：矩阵假绿的方法已修（对账判据 + 6 条变异锚），但「真机快照三周前采的」这条没修——
  快照重采需要 6 站登录态同时在线，今天正好有，可以顺手做。
- **N53**：真实快照只采落地页 ⇒ `messageList` / `messageContent` 在 7 家 real fixture 上覆盖为 0。
  改法要同时动采集器（支持指定会话页 URL）与 `message-model.mjs` 的不变量 1（落地页假设）。

**C 档 — 连采集手段都没有**
- **N61**：反自动化维度零基线。5 个活跃站一条 bot_check 都没有，不能从 chatgpt/claude 的阳性外推。
- **N56**：longcat 冻结，最佳 7/8，723–724s 耗尽 4×180s，失败位在 step_8 / step_4 之间漂移，未归因。
- **N52**：chrome-extension 侧无 JS 静态检查（unused / 未定义变量），「删了定义留着调用」这类改动全绿。

**小结**：端到端「能跑」这件事，6 站今天都在 HEAD 上兑现了。
「能跑」之外还差三层——4 站的按钮路径（B，最实）、三周前快照的重采（B，今天有条件做）、
以及三个没有度量手段的维度（C）。

---

## 5 · 三条尺子提醒

1. **`8/8` 不区分发送路径**。今天之前，yuanbao 的 `8/8` 会被读成「按钮路径也好使」。
   N67 加了 `sendPath` 之后才看得出：它不是。
2. **矩阵 `SKIP` ≠ 矩阵 `PASS`，但也不是「故障」**。`SKIP` 说的是「这份证据不成立」，
   不是「功能坏了」。功能坏不坏，要问真机——今天的真机说：坏了 4 个。
3. **`expectedSends` 必须从 Pack 里数**。今天 6 站都是 7，因为有一个 `local` 步骤。
   写死 8 的话，`matchesExpected` 会永远 false，然后没人再看这个字段。

---

## 6 · 环境缺陷（与产品无关，但会污染门禁读数）

跑治理 pytest 时撞到一条可稳定复现的沙箱缺陷，记在这里是为了下次别把它当代码问题：

```python
from pathlib import Path
Path("/Users/.../ai-collab-base/data").mkdir(parents=False, exist_ok=True)
# FileExistsError: [Errno 17] EEXIST ... '/Users/.../ai-collab-base/data'
```

- 只在**工作区内**的已存在路径上触发；工作区外（`/tmp/...`）正常；
- 只在 `parents=False` 时触发；`parents=True` 走的是另一条原生路径，正常；
- 现场在 `sitecustomize.py:617` 的 `_brokered_path_mkdir`，broker 把带 `exist_ok=True` 的 mkdir 也转给 host 操作，而 host 侧不认 `exist_ok`。

后果：`python3 -m pytest tests` 会报 **73 failed / 3183 passed**，全部是这一条，不是产品缺陷。
`--basetemp` 放工作区内又会撞另一个坑（边界守卫扫到临时目录里的 `test_*.py`、cwd 探测上溯到仓库根），
所以本轮只跑了与本次改动相关的门禁：

| 门禁 | 结果 |
|---|---|
| `tests/unit/test_protocol_gate_ids.py` + `test_declared_env_and_gaps.py` + `test_project_boundary_guard.py` | **14 passed** |
| `chrome-extension npm test` | **437/437 pass**，受跟踪 34/34 |
| `openspec validate --all` | **6 passed, 0 failed** |
| `openspec validate --archived` | **12 passed, 0 failed** |
| adapter 矩阵 | **108/125 passed, 0 failed, 17 skipped** |
