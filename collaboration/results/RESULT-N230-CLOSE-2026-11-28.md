# N230 关闭：两条失败路径不再靠「环境恰好坏掉」来验

- 日期：2026-11-28 16:15–16:30
- 结论：**STYLE-03 / STYLE-04 从连续 10 轮 skip 变成真机 PASS**。走查 57/57（原 55，+2 正是这两条）· 106 步 · `skips.total = 0` · `request_failures = 0`。台账回到 open 0。

---

## 1. 改了什么

| 位置 | 改动 |
|---|---|
| `human-walkthrough.mjs` · 新增 `runStyleNegativeChecks()` | 不再用 `backend.reachable` 门控；用 `page.route` 在**独立页面**造真反向前置 |
| 同上 · STYLE-03 调用点 | 原来的 `if (!backend.reachable) { … } else { skip }` 整段替换成无条件调用 |
| 同上 · STYLE-04 | 删掉「后端可达 ⇒ 没有失败可分类」的 skip 记录 |
| 同上 · `buildReport()` | `summary` 新增 `skips.total` / `skips.targets`；SUMMARY 后单独打印 `[skip] N 条` |
| `PLAN-FOUR-PAGE-REFORM` §240 / §8 | 同步为「已修复关闭」，保留历史对账段 |
| `known_gaps.json` N230 | open → closed，写明修法与实测 |

### 为什么是独立页面

主 `style` 页后面还要保存自定义风格并回填 STYLE-05（重开 popup 验证数据链）。负向测试如果把那个页面弄成「后端不可达」的空态，后面的正向断言就全废了。所以另开两个页面：

- **STYLE-03 页**：拦 GET `/api/soul/styles` ⇒ abort ⇒ 生产代码的 `renderBackendDown('unreachable')` 真跑；
- **STYLE-04 页**：正常加载，只拦 POST ⇒ 保存失败 ⇒ toast 走生产代码的分类分支。

手法与既有 STATUS-03 完全一致：**真的打断网络请求，走 catch 分支，不往页面里塞 mock、不停用户的后端**。

## 2. 两条现在拿到什么证据

```text
STYLE-03  PASS  count=1 kind=unreachable title="后端没有启动"
              cmd="cd local-backend && PYTHONPATH=.. uvicorn app.main:app --port 8000"
              copy=true retry=true

STYLE-04  PASS  toast="保存失败（未启动）：连不上本机后端 —— 列表区有启动命令"
              classified=true naked=false
```

`intentional_request_failures = 4`（故意 abort 的请求被正确分栏），`request_failures = 0`（没有把测试装置造成的失败算到页面头上）。

## 3. 变异验证：判据真的在测

把 STYLE-03 的 `route.abort()` 临时换成 `route.continue()`（即不造失败），重跑一轮：

```text
rc=1
[style-editor] assert STYLE-03 … => FAIL count=0 kind=null title="" cmd="" copy=false retry=false
WALKTHROUGH FAILED: style-editor / STYLE-03 …
```

**该红的红了**，失败原因也指向真因（页面没进空态分支），不是含糊的「断言失败」。随后复原并重跑正常版，证据回到 57/57 · skip 0。

这一步不能省：否则「把 skip 改成 PASS」可能只是换个写法继续空转 —— 与本仓 N222/N223/N227 那一族「报告说通过、实际没在检查」同型。

## 4. skip 显式化的意义

旧报告只有 `checks: 55 passed`，而 STYLE-03/04 的 skip 记在 `log` 里、不进 `checks`。于是「55/55 全绿」与「两条失败路径从未验过」同时为真，签字的人看不到后者。

现在 `summary` 里多了：

```json
"skips": { "total": 0, "targets": [] }
```

并在 SUMMARY 后单独打一行 `[skip] 0 条 —— checks 的 PASS 数不含 skip，两者必须分开看。`

**哪怕是 0 也要写出来**：只在不为 0 时才打印，等于把「看不见」设成默认状态，下次一样会漏。

## 5. 边界

- 本轮只改测试脚本，没有改 `public/` 下的产品代码，也没有放宽任何判据 —— 是**把从来没验的补验了**，不是把红的改成绿。
- 两条负向都依赖本机 8000 可达时才能用 route 造失败；若后端本来就不可达，route 依然是 abort，行为不变（两条路都走到同一个分支）。
- 单槽 `walkthrough.json` 仍会被下一轮覆盖，但本轮的 57/57 与 skip 0 已由 `runs/` 归档留名。
