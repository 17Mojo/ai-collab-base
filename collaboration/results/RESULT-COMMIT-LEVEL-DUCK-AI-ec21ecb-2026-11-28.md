# commit 级回执：新增 Duck.ai / 删除 Gemini（HEAD `ec21ecb`，2026-11-28）

## 为什么需要这份回执

上一份 `RESULT-DUCK-AI-ADD-GEMINI-REMOVE-2026-11-28.md` 的结论大都在**提交前**取得。按项目纪律，提交后必须在最终 HEAD 上重跑，证明「交付的那份源码」而不是「工作区某一刻的源码」全绿。本份即 `ec21ecb` 上的 commit 级结论。

## 印章 = HEAD 的硬依据

interaction gate 是本套里最重的一段（约 15 分钟真机），不重复空跑，而是用「源码内容印章」证明它跑的就是 HEAD 的字节：

- `sourceDigest` 只盖 `public/ + src/ + manifest.json` 的内容（`tests/real-machine/interaction-stamp.mjs`），与 dist、与 commit 时机无关。
- 提交后核对：`git diff HEAD -- chrome-extension/public chrome-extension/src chrome-extension/manifest.json` 为空 ⇒ 工作树源码字节 == HEAD `ec21ecb`。
- 重算印章 `7185b297f5863954`（55 文件）== interaction `result.json` 里写盘的印章。
- `audit:interaction:status` 实测：`[status] FRESH`，`current == stamped == 7185b297f5863954`。

结论：那轮 15 分钟真机门禁覆盖的就是 `ec21ecb` 源码，无需重跑即可作 commit 级引用。

## HEAD `ec21ecb` 上的重跑结论

| 阶段 | 结果 |
|---|---|
| `npm run lint` | rc=0 |
| `npm test`（unit） | rc=0 · **1445/1445**（0 fail / 0 skip）· 受跟踪 123 / 未跟踪 0 |
| `gate:ax` | rc=0 |
| `gate:pack-select` | rc=0 |
| `gate:a11y` | rc=0 |
| `gate:geometry` | rc=0 |
| `gate:history` | rc=0 |
| `gate:pack-chain` | rc=0 |
| `gate:tab-order` | rc=0 |
| 真人走查 `human-walkthrough` | rc=0 · **57/57 PASS** · 106 步 · skip 0 · `head_commit=ec21ecb` |
| `audit:ui-state`（AX 快照真只读） | rc=0 · **5/5 PASS** |
| `audit:platform-source-swap`（真人 UI 增删源） | rc=0 · **5/5 PASS** |
| `audit:interaction:status`（印章） | **FRESH** · `7185b297f5863954` |

（以上由 `.runtime/full-run3.sh` 9 段 + 3 个 audit 串行执行，各段独立 rc，全部为 0。）

## interaction gate（印章覆盖，提交前真跑）

- 最终轮 `rc=0`、`[gate] PASS`：diff 新增 0/消失 0/变差 0；`ok=378 warn=22 blind=0 gap=0`；预期内 404 192 条。
- 首跑的 3 消失/3 新增（`platform-gemini`→`platform-duck`，settings 三态均 ok）已逐条判读为预期结构变更，按纪律带理由收编 388 条新基线后再跑得上述 PASS。判读全过程见交付回执的「interaction 基线收编判读」段。

## 提交构成

`ec21ecb`：29 文件，+747/-629。产品代码/测试/新增 duck 样板/删除 Gemini 全痕迹 + 计划与交付回执 + 证据 JSON（walkthrough/inventory/result/baseline）+ 1 张真人 UI 验收截图。

本份 commit 级回执与刷新后的 `walkthrough.json`（`head_commit=ec21ecb`）随后单独补提交。

## 诚实口径

- **Duck.ai 发送侧已取证可用，回复侧未验证**（站点 84f2 unavailable）：不声称「新增的源完全可用」，N231（P2 open）显式登记待验。
- PNG：commit 级重跑刷新的截图是滚动/视口噪声，按 `70bb225` 口径全部还原、不提交；`token-watch-offline.jsonl` 是独立观测日志，不属本交付，保持未提交。
- 项目边界：植物图鉴 V6 / LLM Wiki 与本交付无关，是上下文污染，不在任何工作范围内。
