# AX 快照探针的治理收口：从孤儿脚本到可重复入口（2026-11-28）

## 缺口

`ui-state-snapshot-probe.mjs` 是真机证伪「无 setter 即只读」的探针，但它此前：

- 没有 npm script 入口；
- 未并入任何门禁；
- 上一轮 commit 级验证 5/5 靠的是我手动跑——下次有人改坏 `__ppState`，全量门禁不会红。

这与本项目反复吃的亏同型（N222/N223/N227/N230「报告说通过、实际没在检查」）。属于原始 mandate「不弄坏任何东西」的范围：只读契约必须可重复验证，不能退化成一次性取证。

## 处置

| 项 | 改动 |
|---|---|
| `package.json` | 加 `audit:ui-state` 入口：`node build.js && node tests/real-machine/ui-state-snapshot-probe.mjs --gate` |
| 探针 | 补 `--gate` 分流：门禁证据落 gitignored 的 `.runtime/ui-state-snapshot-gate-*.json`，取证模式才写 `evidence/`（与 popup-keyboard-probe / ax-tree-audit 同构） |
| `tests/ui-state.test.mjs` | 加 2 条护栏：入口存在且走 `--gate`；探针真有 `--gate` 分流 |

**为什么叫 `audit:*` 不叫 `gate:*`**：`gate-chain.test.mjs` 有硬契约「每条 `gate:*` 必须进 `test:all`，否则改名 `audit:*`——名字要说明它跑不跑」（N121 的教训：popup-keyboard-probe 就是这么烂掉的）。本探针要起真浏览器、职责与 interaction 门禁重叠，不该拖慢每次本地快链。所以诚实命名为 `audit:*`，可显式调用、不兜底。

## 验证

| 项 | 结果 |
|---|---|
| `npm run audit:ui-state` | **5/5 PASS**，证据落 `.runtime/`，`evidence/UI-STATE-SNAPSHOT.json` 未被弄脏 |
| 变异：删入口 | 只红「可重复入口」护栏 1 条，其余 16 条绿；已复原 |
| `npm run test:all` | **rc=0**，1445/1445，0 fail，0 skipped |
| sourceDigest | `dc7d98ffe58b3665`（55 files）**未变** —— 只改 package.json 与 tests，不触发 16 分钟 interaction 重跑 |

sourceDigest 只盖 `public/src/manifest.json`（见 `interaction-stamp.mjs: STAMP_ROOTS`），这是不用重跑 interaction 的硬依据，不是偷懒。
