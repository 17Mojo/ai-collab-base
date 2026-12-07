# RESULT-CODEX-COVERAGE-2026-12-08：codex_integration 覆盖率补测与真实缺口修复

- **状态**: completed
- **任务**: 用户于 2026-12-08 发起「继续动 codex_integration 那 51%」
- **基线**: 51%（403 stmts / 197 miss，2026-12-06 现场采集）
- **原则**: 只补行为断言，不碰纯 IO 脚手架；不为凑数字补测试。

## 1. 结论

**51% → 98%**（197 miss → 8 miss），26 条新测试。过程中挖出并修复一个真 bug：`plan_roles` 在全新 workspace 首次调用会 `FileNotFoundError`。

## 2. 挖出的真实缺口（不是测试问题）

`ai_collab/codex_integration.py:205` `plan_roles()` 直接写 `runtime.json`，但只建目录的 `ensure_initialized()` 在 `write_progress()` 里。CLI 调用链（`tests/unit/test_cli_codex_exec.py:108`）顺序是 **`plan_roles` → `write_progress` → ...** —— 首次执行 `plan_roles` 时目录还不存在。

**修复**：`plan_roles` 写 runtime 前加 `self.state_dir.mkdir(parents=True, exist_ok=True)`（codex_integration.py:205 附近，带 🔧 注释说明缘由）。

## 3. 补测分组（26 条）

| 组 | 覆盖的行为 | 为什么值得测 |
|---|---|---|
| 进度解析（5 条） | `write_progress` 步骤/Scope 渲染；`parse_progress` 大小写 `[X]`、TBD/- 过滤、去重排序、缺文件返回空；`validate_progress` 无步骤/TBD 告警 | 产物生成与状态读取的核心契约 |
| 状态映射（2 条） | `_progress_to_status` 三态 + 无步骤不误判完成；`_read_runtime` 损坏 JSON 回退 | 错判状态会驱动错误任务迁移 |
| 进程终止（5 条） | already-dead 不发信号、SIGTERM 成功、SIGKILL 升级、双超时告警、异常告警 | **不可逆操作**，四条分支必须各有断言 |
| 超时与错误（3 条） | `run_codex` 缺 progress / 无有效步骤守卫；hard_timeout；stale_timeout；error(code=3) | 之前只测 happy path |
| hooks 状态机（2 条） | install → status → uninstall roundtrip；`doctor_hooks(repair=False)` 不写盘 | 状态机语义 |
| 状态同步（2 条） | `sync_to_state` 新建任务 + 状态迁移；状态不变时只追加 note | 驱动状态文件真值 |
| 辅助路径（7 条） | `plan_roles` 持久化、`_resolve_sandbox` 优先级、`_ensure_gitignore_entries` 幂等、settings 容错、`_normalize_settings` 修复 | 容错与幂等 |

## 4. 顺带修的工具污染

`make lint` 报 6 条 I001/W292，定位到 `.runtime/pytest-healthcheck/.../validate_locks.py` —— healthcheck 实跑留下的 1837 文件 / 28M pytest 临时 fixture。`.gitignore` 原先只忽略 `chrome-extension/.runtime/` 与 `chrome-extension/tests/real-machine/.runtime/`，漏了仓库根 `.runtime/`。

**修复**：`.gitignore` 补 `.runtime/` 一行（带注释说明来源）。`make lint` 恢复干净。未删除任何已有文件——`.runtime/` 是用户裁定「保持现状」的遗留产物，只让它不再污染门禁。

## 5. 验证结果

| 项 | 结果 |
|---|---|
| 模块覆盖率 | **98%**（404 stmts / 8 miss，26 条新测试） |
| `tests/unit/test_codex_integration.py` | 36 passed |
| CLI 调用链 `test_cli_codex_exec.py` | 2 passed（38 passed 合计） |
| `make lint` | ruff check 全过 + 364 文件已格式化 |
| `make test` | 3525 passed / 2 skipped / 0 failed（此前 3493，+32） |

## 6. 剩余 8 行（不补的理由）

`266`（executor 缺候选异常）、`335-336`（run_codex 里 terminate 失败分支）、`607/611/614`（真 HOME 路径 / settings 正常读取）、`748/751`（`_entry_is_our_hook` 两个容错）。前两组已有同语义单测覆盖（`test_resolve_executor_missing_*`、`test_terminate_process_*`），剩下是路径/容错细枝。补到 100% 是凑数字，停手。

## 7. 结论适用范围

**能证明**：codex_integration 的关键行为路径已有断言；`plan_roles` 首次调用崩溃已修；覆盖率 98%。

**推不出**：98% 行覆盖 = 无 bug。行覆盖不是分支覆盖，更不是断言质量。剩余 2% 与未测的交互组合仍可能有缺陷。

## 8. 执行命令

```bash
cd /Users/raymondna/Documents/AI-collab/ai-collab-base
PYTHONPATH= TMPDIR=$(mktemp -d) python3 -m pytest tests/unit/test_codex_integration.py -q
PYTHONPATH=. /Users/raymondna/miniforge3/bin/python -m pytest \
  tests/unit/test_codex_integration.py -q --cov=ai_collab.codex_integration \
  --cov-report=term-missing
make lint
```

## 9. 风险

- 进程终止测试用 fake proc（不碰真进程），验证了调用顺序与分支，但不验证真实信号语义。
- `run_codex` 超时测试用 fake 时钟推进，验证了 `exit_reason` 与 runtime 落盘，不验证真实轮询节奏。
- `.runtime/` 已忽略但未删除；28M 垃圾仍在磁盘上，清理需用户裁定。

## 10. 回滚

- 改动：`ai_collab/codex_integration.py`（1 行 mkdir + 注释）、`tests/unit/test_codex_integration.py`（26 条测试）、`.gitignore`（1 行 + 注释）、本报告。
- `git revert <commit>` 可整体回滚。只回滚 mkdir 而保留测试，`test_plan_roles_persists_intent_and_plan_to_runtime` 会红——这是它该有的报警。
