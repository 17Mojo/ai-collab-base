# commit 级验收：HEAD `7a635ca`（2026-11-28 19:57–20:16）

- 触发：真机探针证伪了 `__ppState` 的「只读」承诺，产品代码（`popup.js`）从普通赋值改为 `Object.defineProperty(writable:false)`，并在 `7a635ca` 提交。`df0723d` 那份 commit 级回执对新代码失效，按纪律必须重跑。
- 结论：**10 段全绿**。走查 57/57 · `head_commit = 7a635ca` · skip 0；AX 快照真机探针 5/5。

---

## 1. 结果

| 段 | rc | commit 级结论 |
|---|---|---|
| lint | 0 | `eslint .` 无输出 |
| unit | 0 | 1443 tests / **1442 pass** / 0 fail / **1 skipped**（受跟踪 123 / 本次 123 / 未跟踪 0）—— 见 §2 |
| gate:ax | 0 | PASS · 5 页 X11 跳 0 · 阳性对照抓到 1 条 |
| gate:pack-select | 0 | PASS |
| gate:a11y | 0 | PASS · 阻断级 0 · non-blocking 0 |
| gate:geometry | 0 | PASS · 0 条 |
| gate:history | 0 | PASS |
| gate:pack-chain | 0 | 共 14 项：通过 14 · 不通过 0 · 需改进 0 |
| gate:tab-order | 0 | 违例 0 · 注入的 4 条故障全被抓到 |
| walkthrough | 0 | **PASS** · 57/57 · skip 0 · `head_commit = 7a635ca` |
| ui-state-snapshot-probe | 0 | **5/5 PASS** · 入口真只读 `overwriteFailed=true` |
| interaction gate | 0 | **PASS**（串行重跑 15m48s）· 状态 20 · 条目 388 · ok=378 · warn=22 · blind=0 · gap=0 · 与基线对比新增 0 / 消失 0 / 变差 0 / 变好 0 |

`npm run test:all` 的 9 段全部 `rc=0`。

## 2. 那条 skipped 不是假绿，是门禁在喊「重跑」

单测里唯一一条 `SKIP`：

> 交互门禁覆盖了当前源码（skip ⇒ 源码在走查之后改过，需要重跑）
> 源码在走查之后改过（走查时 `9346a039697340cb`，现在 `dc7d98ffe58b3665`；上次运行 2026-11-28T11:55:33.468Z）。发布前请重跑 `npm run audit:interaction:gate`。

这是 N 系列反复强调的诚实降级：**源码变了却没重跑 interaction，就不许假装绿**。所以本轮照办——见 §3。等重跑收编后这条 skip 才会消失。

## 3. interaction 门禁：串行重跑 PASS

`npm run audit:interaction:gate`，15 分 48 秒，rc=0：

- 状态 20 · 元素条目 388（唯一选择器 131）。
- `ok=378 warn=22 blind=0 gap=0`；warn 22 条全在既有 baseline 的 `meta.accepted_non_ok` 里。
- 预期内失败 192 条（N229 已声明的 404，测试装置回声）。
- **与基线 `2026-11-27T16:19:55.346Z` 对比：新增 0 · 消失 0 · 变差 0 · 变好 0**。

重跑后 `tests/interaction-gate-coverage.test.mjs` **14/14、0 skipped**——§2 那条诚实降级已消除，不是被抹掉，是真重跑了。

这条也是最硬的回归证据：把 `__ppState` 入口从可覆盖改成 `defineProperty(writable:false)`，交互探针观测到的每个元素状态与基线逐字一致。AX 契约收紧没有以改变任何既有交互行为为代价。

## 4. 过程中的操作失误（如实记录）

第一次重跑 interaction 时，我把它放后台、同时在前台跑了真人走查。两者都会调 `node build.js` 重建 `dist/`，Chrome 在某一瞬间读到半成品，报 `net::ERR_FILE_NOT_FOUND ... popup.html`，rc=1。

这是**我的调度错误**，不是产品回归：串行重跑即恢复。证据留在 `/tmp/pp-7a-interaction.txt`，不掩盖。教训：真机脚本共用 `dist/` 时不能并行跑，哪怕一个在后台。

## 5. 证据处置

- 走查与 interaction 的 PNG 按既有纪律还原（渲染噪声，非交付物）。
- `walkthrough.json` 更新到 `7a635ca` 的结论，提交。
- `UI-STATE-SNAPSHOT.json` 是本轮新证据，提交。
- `runs/` 归档、`token-watch-offline.jsonl` 不提交。
