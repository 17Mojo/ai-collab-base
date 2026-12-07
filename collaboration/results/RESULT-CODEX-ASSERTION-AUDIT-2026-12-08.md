# RESULT-CODEX-ASSERTION-AUDIT-2026-12-08：codex_integration 分支覆盖与断言质量审计

- **状态**: completed
- **任务**: 用户于 2026-12-08 追问「分支覆盖和断言质量现状是什么？」
- **触发**: 上一轮报告自述「98% 行覆盖推不出无 bug——不是分支覆盖，更不是断言质量」。本轮用数据兑现这句话。
- **结论**: 分支覆盖 **98%**、断言 **134 条 / 0 弱**、变异 **14/14 全杀死**。审计过程中挖出并封死 1 个真实断言盲区。

## 1. 三个数字，三种含义

| 维度 | 数值 | 能证明什么 | 推不出什么 |
|---|---|---|---|
| 行覆盖 | 98%（404 stmts / 6 miss） | 代码被执行过 | 分支都走对 |
| 分支覆盖 | 98%（116 branch / 7 BrPart） | 条件分支的两翼基本都走过 | 断言能抓错 |
| 变异杀死率 | 14/14 | 关键逻辑被改坏时测试会红 | 所有可能变异都被覆盖 |
| 断言强度 | 134 条 / 0 弱 + 2 `pytest.raises` | 断言带比较或精确身份判断 | 断言覆盖所有输入组合 |

四者互相独立。工具兑现了自己的承诺 ≠ 目标达成——所以分开列。

## 2. 分支覆盖实测

```
ai_collab/codex_integration.py  404 stmts  6 miss  116 branch  7 BrPart  98%
Missing: 266, 335-336, 337->316, 518->520, 607, 611, 614, 759->758
```

- 行覆盖 98% vs 分支覆盖 98%：差距只有 2 个 BrPart，说明补测走的是真分支，不是把整段函数跑一遍。
- 7 个未完整覆盖的分支弧：executor 异常、`run_codex` terminate 失败路径、状态迁移的次要分支、真 HOME 路径、`_entry_is_our_hook` 内循环继续条件。
- **没有 coverage gate**：项目 pyproject 无 `fail_under`，98% 不是「过门」，是实测值。

## 3. 断言质量：变异测试是唯一硬证据

数量不等于质量。134 条断言看着多，得把逻辑改坏看测试红不红才算数。

### 3.1 方法

- 临时副本（`/tmp/codex-mut-*`）复制完整 `ai_collab/` + 测试文件，**不动真源码**；
- 基线先确认 36/36 绿；
- 14 个语义变异逐个应用 → 跑测试 → 恢复原文件；
- 有效锚三条：基线绿、变异文本真实命中、变异后测试变红。

### 3.2 变异锚清单（14 条，全杀死）

| 变异 | 杀死 |
|---|---|
| `parse_progress` 完成判定翻转 `== x` → `!= x` | ✅ |
| `parse_progress` 去掉 scope 去重排序 | ✅ |
| `_progress_to_status` `>=` → `>`（差一错误） | ✅ |
| `_terminate_process_safely` 跳过 SIGTERM 直接 kill | ✅ |
| `resolve_executor` 命中判定翻转 | ✅ |
| `_build_executor_cmd` plan/acceptEdits 权限互换 | ✅ |
| `run_codex` 吞掉非零退出码 | ✅ |
| `run_codex` hard_timeout 原因改写为 done | ✅ |
| `_resolve_sandbox` readonly 不生效 | ✅ |
| `_read_runtime` 损坏 JSON 回退污染 | ✅ |
| `_ensure_gitignore_entries` 破坏幂等 | ✅ |
| `_normalize_settings` 静默吞掉非法 hooks | ✅ |
| `_detect_our_hooks` 检测失效 | ✅ |
| `_entry_is_our_hook` 非 dict 也放行 | ✅（补测后） |

### 3.3 挖出的真断言盲区

第 14 条变异（`_entry_is_our_hook` 里 `if not isinstance(entry, dict): return False` → `return True`）**首轮存活**：36 条测试全绿，没人测畸形 hook 配置的防御分支。

- 根因：上一轮补测把 `748/751` 两行（非 dict / hooks 非 list 的 `return False`）当作「细枝末节」没补。
- 修复：加 `test_entry_is_our_hook_rejects_malformed_shapes`，精确断言 5 种畸形输入都返回 `False`（`is False` 身份判断，不是 `not x`）。
- 复跑变异：14/14 全杀死。
- **这证明行覆盖 98% 时仍可能有断言盲区**——盲区不在未覆盖的行数比例里，在「覆盖了但没断言语义」的地方。

### 3.4 断言强度静态分析

```
tests=37  asserts=134  weak=0  raises=2
```

- 弱断言定义：`assert x` 里 `x` 是裸名字/常量，没有比较、调用、布尔运算。
- 首轮发现 1 条弱断言：`assert runtime["last_plan_at"]`（只验非空）。已收紧为 `.startswith("20")` 验 ISO 时间戳形态。
- `test_run_codex_guards_missing_progress_and_no_steps` 零 `ast.Assert` 是**统计口径问题**：它用两个 `pytest.raises` 上下文做断言，不是缺口。`pytest.raises` 计 2。
- `warnings.catch_warnings` 的静态计数为 0 也是脚本漏计（测试里确实有），不影响结论。

## 4. 结论适用范围

**能证明**：
- codex_integration 分支覆盖 98%，关键行为路径（进程终止四分支、超时、状态迁移、容错）有断言。
- 14 个语义变异全被杀死，断言能抓到关键逻辑被改坏。
- 断言强度高：134 条几乎全是精确比较，0 条弱断言。

**推不出**：
- 14/14 ≠ 全部变异。未覆盖的变异算子（例如参数交换、返回值常量替换的全组合）仍可能存活。
- 分支覆盖 98% ≠ 无 bug。7 个 BrPart 与 6 行未覆盖仍是盲区。
- 断言质量 ≠ 测试设计质量。测试是否覆盖真实用户场景、测试夹具是否过度 mock，变异测试不回答。

## 5. 落地建议（未执行）

- 把这轮变异探针固化成仓库内的守护脚本（当前是 `/tmp` 临时脚本），作为 codex_integration 的回归门。需用户裁定是否纳入门禁。
- 剩余 6 行 / 7 BrPart 不补——补到 100% 是凑数字。若后续真出相关 bug，再针对性补。
- 方法可推广到其他低覆盖模块（codex_integration 已是 98%，下一目标是 `missing_ack_monitor 65%` / `prompt_pack/sharing 65%`）。

## 6. 验证结果

| 项 | 结果 |
|---|---|
| 分支覆盖 | 98%（404 stmts / 6 miss / 116 branch / 7 BrPart） |
| 断言强度 | tests=37 / asserts=134 / weak=0 / `pytest.raises`=2 |
| 变异杀死率 | 14/14（首轮 13/14，封死盲区后 14/14） |
| 模块测试 | 37 passed |
| `make lint` | ruff check + format 全过（364 文件） |
| `make test` | 3527 passed / 2 skipped / 0 failed |

## 7. 执行命令

```bash
cd /Users/raymondna/Documents/AI-collab/ai-collab-base
# 分支覆盖
PYTHONPATH=. /Users/raymondna/miniforge3/bin/python -m pytest \
  tests/unit/test_codex_integration.py -q --cov=ai_collab.codex_integration \
  --cov-branch --cov-report=term-missing
# 变异探针为临时脚本 /tmp/codex-mutation-run.py，未入库
```

## 8. 风险

- 变异探针用文本替换，锚文本漂移会报 `NO-ANCHOR`（首轮 1 条），已修正；若源码重构，需同步更新锚。
- 变异测试在临时副本跑，不碰真源码；但副本依赖 `ai_collab` 全包复制，包外依赖变更可能导致基线失败，需重验。
- 断言质量静态分析只识别 `ast.Assert` 与 `pytest.raises`，不识别自定义断言 helper（本测试文件没有）。

## 9. 回滚

- 本轮改动：`tests/unit/test_codex_integration.py`（+1 测试、1 条断言收紧）、`scripts/project_healthcheck.py`（仅 ruff format，修 `ffb7065` 引入的格式红）、本报告。
- `git revert <commit>` 可回滚；回滚后 `_entry_is_our_hook` 防御变异会重新存活。
