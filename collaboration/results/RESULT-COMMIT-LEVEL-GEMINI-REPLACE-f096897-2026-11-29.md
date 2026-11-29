# commit 级回执：删除 Claude.ai / 以 Gemini 替换 ChatGPT（HEAD `f096897`，2026-11-29）

## 为什么需要这份回执

`RESULT-GEMINI-REPLACE-CHATGPT-REMOVE-CLAUDE-2026-11-29.md` 的结论大都在提交前取得。按项目纪律，提交后必须在最终 HEAD 上重跑，证明「交付的那份源码」全绿。本份即 `f096897` 上的 commit 级结论。

## 印章 = HEAD 的硬依据

- `sourceDigest` 只盖 `public/ + src/ + manifest.json` 内容（`interaction-stamp.mjs`），与 dist/commit 时机无关。
- 提交后核对：`git diff HEAD -- chrome-extension/public chrome-extension/src chrome-extension/manifest.json` 为空 ⇒ 工作树源码字节 == HEAD `f096897`。
- 重算印章 `aeddc30db036ee28`（54 文件）== interaction `result.json` 写盘印章；`audit:interaction:status` 实测 `[status] FRESH`、`current == stamped == aeddc30db036ee28`。
- 结论：那轮 15 分钟真机门禁覆盖的就是 `f096897` 源码，无需重跑即可作 commit 级引用。

## HEAD `f096897` 上的重跑结论

| 阶段 | 结果 |
|---|---|
| `npm run lint` | rc=0 |
| `npm test`（unit） | rc=0 · **1445/1445**（0 fail / 0 skip）· 受跟踪 123 / 未跟踪 0 |
| `gate:ax` / `gate:pack-select` / `gate:a11y` / `gate:geometry` / `gate:history` / `gate:pack-chain` / `gate:tab-order` | 全 rc=0 |
| 真人走查 `human-walkthrough` | rc=0 · **57/57 PASS** · 106 步 · skip 0 · `head_commit=f096897` |
| `audit:ui-state`（AX 快照真只读） | rc=0 · **5/5 PASS** |
| `audit:platform-source-swap`（真人增删源） | rc=0 · **6/6 PASS**（Gemini 在、Claude.ai/ChatGPT 不在、点开关持久化） |
| `audit:interaction:status`（印章） | **FRESH** · `aeddc30db036ee28` |

（由 `.runtime/full-run3.sh` 9 段 + 3 个 audit 串行执行，各段独立 rc，全部为 0。）

## interaction gate（印章覆盖，提交前真跑）

- 最终轮 `rc=0`、`[gate] PASS`：diff 0/0/0/0；`ok=375 warn=22 blind=0 gap=0`；预期内 404 186 条。
- 首跑的 6 消失/3 新增（settings 三态 `platform-claude`×3 + `platform-chatgpt`×3 消失、`platform-gemini`×3 新增，均 ok）已逐条判读为预期结构变更，按纪律带理由收编 385 条新基线后再跑得上述 PASS。判读全过程见交付回执的「interaction 基线收编判读」段。

## 提交构成

`f096897`：29 文件，+888/-995。产品代码/测试/新增 Gemini 样板/删除 Claude.ai+ChatGPT 全痕迹 + 计划与交付回执 + 证据 JSON（walkthrough/inventory/result/baseline）+ 1 张真人 UI 验收截图。

本份 commit 级回执与刷新后的 `walkthrough.json`（`head_commit=f096897`）随后单独补提交。

## 诚实口径

- **Gemini 源「先接骨架、标注待验」**：真人 UI 验收只证明设置开关增删正确，不证明站点能发能收；站点可用性未重新实测（上一轮以「不能用」删除），登记 N232（P2 open）。N231（duck.ai 84f2）仍 open。均不声称源完全可用。
- PNG：commit 级重跑刷新的截图是滚动/视口噪声，按 `70bb225` 口径全部还原、不提交；`token-watch-offline.jsonl` 是独立观测日志，不属本交付，保持未提交。
- 项目边界：植物图鉴 V6 / LLM Wiki 与本交付无关，是上下文污染，不在任何工作范围内。
