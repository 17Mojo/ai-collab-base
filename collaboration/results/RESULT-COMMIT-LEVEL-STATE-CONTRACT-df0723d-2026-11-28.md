# commit 级验收：HEAD `df0723d`（2026-11-28 19:38–19:50）

- 触发：状态契约层代码与测试已提交（`df0723d`），但上一份回执 `RESULT-IMPLICIT-STATE-CONTRACT-2026-11-28.md` 的结论取自**工作树**——测试库存清单当时明确提示「含未提交用例，不可作为 commit 级结论引用」。按项目纪律必须在提交后的 HEAD 上重跑。
- 结论：**10 段全绿**。走查 57/57 · `head_commit = df0723d` · skip 0 · request_failures 0。

---

## 1. 结果

| 段 | rc | commit 级结论 |
|---|---|---|
| lint | 0 | `eslint .` 无输出 |
| unit | 0 | **1443 / 1443**，fail 0，**skipped 0**（受跟踪 123 / 本次 123 / **未跟踪 0**） |
| gate:ax | 0 | PASS · 5 页 X11 跳 0 · 阳性对照抓到 1 条 |
| gate:pack-select | 0 | PASS · 8 项全通过 |
| gate:a11y | 0 | PASS · 阻断级 0 · non-blocking 0 |
| gate:geometry | 0 | PASS · 0 条 |
| gate:history | 0 | PASS · H1–H13 全通过 |
| gate:pack-chain | 0 | 共 14 项：通过 14 · 不通过 0 · 需改进 0 |
| gate:tab-order | 0 | 违例 0（不含阳性对照）· 注入的 4 条故障全被抓到 |
| walkthrough | 0 | **PASS** · 57 checks / 106 步 · skip 0 · `head_commit = df0723d` |
| interaction gate | 0 | **PASS** · 状态 20 · 条目 388（唯一选择器 131）· ok=378 · warn=22 · blind=0 · **gap=0** · 与基线对比新增 0 / 消失 0 / 变差 0 / 变好 0 |

`npm run test:all` 的 9 段（`lint && unit && 七门禁`）全部 `rc=0`。

## 2. interaction 门禁：这一轮**真跑了**，不是源码等价

`npm run audit:interaction:gate`，15 分 47 秒，rc=0：

- 状态 20 个 · 元素条目 388 个（唯一选择器 131）。
- `ok=378 warn=22 blind=0 gap=0`；warn 22 条全部在既有 baseline 的 `meta.accepted_non_ok` 里，非本轮新增。
- 预期内失败 192 条（N229 已声明的 `/api/orchestration|hooks/status` 404，测试装置回声，不计入报错）。
- **与基线 `2026-11-27T16:19:55.346Z` 对比：新增 0 · 消失 0 · 变差 0 · 变好 0**。
- `result.json` 的 `sourceDigest = 9346a039697340cb`（55 个源文件），证明跑的是 `df0723d` 的源码，不是旧产物。

与上一份 commit 级回执 `fb1877f` 的区别必须写清：那份明确标注 interaction「**没有重跑 16 分钟**，只是源码等价」。本轮**实跑**，所以这里的 interaction 结论是真正的 commit 级实测，不是等价推断。

这条也是最硬的回归证据：契约层替换了平台就绪态的接线方式，但交互探针观测到的每一个元素状态都与基线逐字一致——UX 的可见改善（detecting 有 CSS）来自新增视觉规则，没有以改变任何既有交互行为为代价。

## 3. 与工作树级结论的差异

| 项 | 工作树级（提交前） | commit 级（本轮） |
|---|---|---|
| 单测 | 1443 tests / 1442 pass / **1 skipped** | 1443 / 1443 / **0 skipped** |
| 测试库存 | 受跟踪 122 / 本次 123 / **未跟踪 1** | 受跟踪 123 / 本次 123 / **未跟踪 0** |
| 结论可用性 | 不可作 commit 级引用 | 可作 commit 级引用 |

那条 skip 不是产品缺陷，是 `test-inventory` 对未跟踪用例的降级标记；`ui-state.test.mjs` 提交后自然消失。这也说明上一份回执没有为了「看起来全绿」而手工抹掉它。

## 4. 证据处置

- 走查与 interaction 产生的 **30 张 tracked PNG 全部还原**。逐张比对：26 张字节差 ≤ 2KB；另 4 张差 2–25KB，抽看确认是滚动位置与视口宽度不同（425px vs 457px），UI 内容一致，仍是渲染噪声，不是交付物。
- N230 新增的 1 张 untracked 负向截图 `11b-style-editor-save-fail.png` 按既有纪律未提交，也未还原。
- `walkthrough.json` 更新到 `df0723d` 的结论，提交。
- `runs/` 下的历史轮次归档留未跟踪（与既有口径一致：只提交结论 JSON，不提交每轮快照）。
- `token-watch-offline.jsonl` 由后台持续写入，不是本轮产物，不提交。
- `ui-interaction-full/result.json` 更新到本轮 commit 级结论（`sourceDigest 9346a039697340cb`），提交；`inventory.json` 是逐元素明细，随结论一起提交以便复核 388 条的来源。
