# commit 级验收：HEAD `fb1877f`（2026-11-28 15:36–15:39）

- 触发：所有 tracked 任务完成、台账 open = 0，但此前各门禁结论都是**提交前**取的 —— 按项目纪律（N198 的「印章盖在源码内容上」与 commit 级口径），最终 HEAD 上还差一次重跑。
- 结论：**9 段全绿**。走查 55/55 · 103 步 · `head_commit = fb1877f` · 0 page error · 0 request failure。

---

## 1. 结果

| 段 | rc | 结论 |
|---|---|---|
| unit | 0 | **1428 / 1428**（受跟踪 122 / 本次 122 / 未跟踪 0） |
| gate:ax | 0 | PASS · X11 跳 0（popup 选中态 27/36、其余页 42/55）· 阳性对照抓到 1 条 |
| gate:pack-select | 0 | PASS |
| gate:a11y | 0 | PASS · 阻断级 0（non-blocking 0） |
| gate:geometry | 0 | PASS · 0 条 |
| gate:history | 0 | PASS |
| gate:pack-chain | 0 | 共 14 项：通过 14 · 不通过 0 · 需改进 0 |
| gate:tab-order | 0 | 违例 0（不含阳性对照）· 注入的 4 条故障全被抓到 |
| walkthrough | 0 | **PASS** · 55 checks / 103 步 · `head_commit = fb1877f` |

`full-run3.sh` 的 9 段全部 `rc=0`，`ALLDONE`。

## 2. interaction 门禁的等价性说明（不假装跑过）

`audit:interaction:gate` 这一轮**没有重跑 16 分钟**，理由必须写清，不能让人误以为漏跑：

- 该门禁最后一次实跑是 2026-11-27 16:35，结论 `[gate] PASS：与基线相比没有变差`；
- 它依赖的两样东西在此之后都没有变：① 探针源码在 `78e4896` 定稿，后续三个提交（`ccfc71e` / `e476bef` / `fb1877f`）只动了证据 JSON、台账与文档；② 它读的 `baseline.json` 在 16:19 absorb 后即定稿，并在 `ccfc71e` 原样提交；
- 同轮全量的其他结论：ok 378 · warn 22 · blind 0 · gap 0 · `consoleErrors = 0` · `expectedConsoleErrors = 192` · `mutChannel.probeFailures = []`。

严格说这是**源码等价**，不是「在 `fb1877f` 上真跑过一遍」。如果要把 interaction 也写成 commit 级实测结论，需要另花 16 分钟重跑 —— 本轮没做，不冒充。

## 3. 证据处置

- 走查产生的 13 张 PNG 全部还原（`git diff --name-only -z -- '*.png' | xargs -0 git checkout --`）：尺寸相同、字节差 30~200B，渲染噪声，不是交付物。
- `walkthrough.json` 更新到 `fb1877f` 的结论，提交。
- `runs/` 下三份历史轮次归档留未跟踪（与此前口径一致：只提交结论 JSON，不提交每轮快照）。
- `token-watch-offline.jsonl` 由后台持续写入（最后一条 `2026-11-28T07:35:17Z`），不是本轮产物，不提交。
- 8000 端口复核：`/health` 返回 `{"status":"healthy","service":"prompt-pack-api"}`，身份正确（排除 N9 那类「端口被别人占」）。
