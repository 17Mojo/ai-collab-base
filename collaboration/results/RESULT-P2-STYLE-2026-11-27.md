# 阶段 2 续：风格链失败态收口（P2-3 / P2-4）

- 日期：2026-11-27
- 对应方案：`PLAN-FOUR-PAGE-REFORM-2026-11-27.md` §3 Phase 2 的 P2-3 / P2-4、§5.0 对应两行
- 结论：**两个节点落地，STYLE-03 / STYLE-04 真机 PASS。** 真机 47/47 · 85 步 · 0 page error。
- 前置说明：这两条的前置是**反的** —— 必须 `127.0.0.1:8000` 不可达才成立。当天后端正好连不上，所以能测；后端恢复后这两条会转成 skip（脚本里就是这么写的，不当 PASS 记账）。

---

## 1. 改之前是什么样

| 场景 | 旧表现 | 用户实际能推断出什么 |
|---|---|---|
| 打开风格页，后端没起 | toast「加载风格失败」；列表区一行 `无法连接后端服务` | 页面坏了？我的扩展装错了？还是得先干点什么？—— 三个问号一个都没答 |
| 填完六个字段点保存 | toast 直接是 `error.message` = `Failed to fetch` | 完全不认识的英文异常。表单里有 6 个字段、没有一个被标错 |

两个问题同源：**把「内部异常」当成「用户提示」直接抛出来了**，而且没有区分「服务没起」和「服务拒了你」。

---

## 2. P2-3：空态要回答三个问题

新空态（`#backendDown`）在「网络层连不上」时显示：

| 要素 | 内容 | 为什么必须有 |
|---|---|---|
| 标题 | **后端没有启动** | 说清「不是扩展坏了」。旧文案「无法连接后端服务」让人怀疑扩展本身 |
| 说明 | 风格数据存在本机 `127.0.0.1:8000`，扩展里没有副本，所以这里一条都看不到 | 解释清「为什么这里必须有后端」，否则用户以为换个页面就能看到风格 |
| 命令 | `cd local-backend && PYTHONPATH=.. uvicorn app.main:app --port 8000` | 命令取自仓库里真实可用那条（`local-backend/` + 既有回执），不是编的 |
| 复制按钮 | `#copyBackendCmdBtn` | 命令 74 个字符，手抄必错 |
| 重试按钮 | `#retryBackendBtn` → 重新 `loadStyles()` | 用户起完服务不该刷新整页 |

真机实测值（`walkthrough.json`）：

```text
kind=unreachable
title="后端没有启动"
cmd="cd local-backend && PYTHONPATH=.. uvicorn app.main:app --port 8000"
copy=true retry=true
```

### 2.1 一条容易被忽略的边界：4xx/5xx 不给启动命令

服务**在跑**、只是拒了请求（422 字段不合法 / 500 内部错）时，如果还摆一句「后端没有启动」+ `uvicorn` 命令，用户会去重启一个本来正常运行的服务，而真正的问题是他填的内容。

所以分类按状态码分流：

| 情形 | 分类 | 标题 | 给启动命令吗 |
|---|---|---|---|
| fetch 网络层 reject（`TypeError`） | `unreachable` | 后端没有启动 | 给 |
| 4xx | `validation` | 后端暂时不可用 | **不给** |
| 5xx | `server` | 后端暂时不可用 | **不给** |
| `AbortError` / 超时 | `timeout` | 后端暂时不可用 | 不给 |

单测里有一条专门钉这个：`500 ⇒ #backendCmd 必须为 null`。

### 2.2 判据是异常类型，不是文案

`classifyFailure()` 第一判据是 `error.name === 'TypeError'`：

- Chrome：`TypeError: Failed to fetch`
- Safari：`TypeError: Load failed`
- jsdom / 老内核：可能只有一句中文

文案三套，但**按规范 fetch 网络层失败一律抛 `TypeError`**。所以按类型判才稳。

这条同时改了单测桩：`tests/helpers/style-editor-harness.mjs` 原先 `throw new Error("连接被拒绝")`，生产代码按 `TypeError` 判就判不出来 —— **测试会绿、上机是另一套行为**。桩已改成 `throw new TypeError("Failed to fetch")`，与真机一致。

---

## 3. P2-4：保存失败必须带分类前缀

旧：`showToast(error.message)` → `Failed to fetch`。
新：`保存失败（未启动）：连不上本机后端 —— 列表区有启动命令`。

前缀词表 `FAILURE_LABELS`：`未启动 / 网络 / 校验 / 服务端 / 其他`。

真机实测：

```text
toast="保存失败（未启动）：连不上本机后端 —— 列表区有启动命令"
classified=true naked=false
```

`uncssified` 之外还判了「裸文案」：`^Failed to fetch$ | ^连不上本机后端$ | ^Error:` 命中即 FAIL —— 防止有人把分类写了、却在某个分支仍直接透传 `error.message`。

### 3.1 分类信息必须在**抛错那一刻**带上

旧代码每条路径各自 `fetch` + 各自判 `response.ok` + `throw new Error(detail)`，到 catch 里只剩一句文案，**分类已经丢了**。所以新增 `requestStyle()` 统一封装，抛错时挂 `error.kind`。

顺带把 `loadStyles` 的 `!response.ok` 漏洞补上：旧代码不检查 `ok`，后端返 500 + `{detail:...}` 时会 `response.json()` 成功、`data.styles` 为 undefined、`renderStyleGrid([])` 显示「暂无风格」 —— **把服务器错误说成「你没有风格」**。现在 5xx 会走 `server` 分类并显示空态。

---

## 4. 断言与证据

| 断言 | 类型 | 判定 | 真机结果 |
|---|---|---|---|
| STYLE-03 | real | 空态标题含「后端没有启动」+ 命令含 `uvicorn app.main:app --port 8000` + 有复制/重试按钮 | **PASS** |
| STYLE-04 | real | toast 命中 `保存失败（未启动\|网络\|校验\|服务端\|其他）` 且不是裸异常 | **PASS** |
| 单测 ×5 | unit | 见下表 | 20/20 PASS |

单测（`tests/style-editor-behavior.test.mjs`，本轮新增 5 条）：

| 用例 | 守的是 |
|---|---|
| 空态说清「没启动」+ 命令 + 复制 + 重试 | 三个问题都得答，缺一个就算没做 |
| 点「↻ 重试」过后端恢复 ⇒ 空态消失、卡片出现 | 重试按钮真的重新取数，不是摆设 |
| 保存失败 → `保存失败（未启动）` | 裸 `Failed to fetch` 不再出现 |
| 4xx → `保存失败（校验）` + 透出后端 detail | 4xx 不许说成「未启动」，且要告诉用户改哪里 |
| 500 → 空态但**不给**启动命令 | 服务在跑时不许误导用户重启 |

---

## 5. 门禁

| 门禁 | 结果 |
|---|---|
| `npm test` | `# tests 1348 / # pass 1347 / # fail 0 / # skipped 1` |
| `npm run lint` | 干净 |
| `gate:a11y` | PASS（阻断级 0 条，non-blocking 0 条） |
| `gate:geometry` | PASS（0 条） |
| `gate:tab-order` | 违例合计（不含阳性对照）0 |
| `gate:pack-chain` | 14 / 14 |
| `gate:history` | PASS |
| `human-walkthrough.mjs` | `status PASS · steps 85 · checks 47/47 · page_errors 0` |

新增 CSS（`.backend-down` / `.backend-cmd` / `.backend-actions`）全部走 `--pp-*` token，间距在 4px 网格上（24 / 16 / 12 / 8），对齐方式是左对齐而非居中 —— 这是一段要照着做的操作说明，不是装饰文案。

### 5.1 截图揪出来的一处布局错：空态被塞进网格单列

第一版截图（`09b-style-editor-backend-down.png`）里，空态框只有 ~230px 宽，启动命令被截成 `cd local-backend && PYTHON` 后面全看不见，两个按钮也竖着叠在一起。

根因：`stylesGrid` 是 `grid-template-columns: repeat(auto-fill, minmax(200px, 1fr))`，空态作为它的子元素默认只占**一格**。而「命令常显」正是这个空态存在的理由之一 —— 框住它等于把最有用的那行藏了。

修法一行：`.backend-down { grid-column: 1 / -1 }`，让它横跨整个网格。**这条不是靠单测能抓到的**（jsdom 不做布局），是真机截图看出来的 —— 也正是每次改动都要留截图的价值所在。

---

## 6. 仍然没有证据的地方（不许读成「风格链做完了」）

本轮验的是**失败路径**。风格链的正常路径一条都还没验：

| 位置 | 现状 | 台账 |
|---|---|---|
| 预设只读（点预设 → 保存禁用 → presetNote 可见） | 列表为空，走 skip 分支 | N218 |
| 自定义风格保存 → 列表出现 | 后端拒连，只有失败回执 | N218 |
| 自定义风格删除 | 同上 | N218 |
| P2-5 保存后 popup 可选中（STYLE-05） | 依赖真实数据，硬阻塞 | N218 |
| P2-1 风格下拉 / P2-2 `soulProfile` 传参 | 未实现 | — |

解锁条件不变：**8000 可达且 `/api/soul/styles` 返 200 数组**。届时把这三项从 skip/boundary 升级为真机 PASS，并把 STYLE-05 一起做掉。

---

## 7. 一句话结论

P2-3 / P2-4 把「后端不可达」从一句英文异常，变成了**能照着做的三步**：知道是什么、拿到命令、点一下重试；同时守住了另一边 —— 服务在跑的时候，不许用「没启动」去误导用户。
