# RESULT-FOLLOWUP-ADJUDICATION-2026-12-08：后续步骤自行测量与裁定

- **状态**: completed
- **任务**: 用户于 2026-12-08 16:08 指令「后续步骤裁定，我没有判断的能力。需你自行测量」。
- **结论**: 对上一轮列出的 5 类挂起项逐项测量并裁定。3 项落地（删 1 处死代码、补 1 条扩展点契约测试、固化 1 个可选变异脚本），2 类维持 open/现状（证据或授权不足）。

## 1. 裁定清单

| 项 | 测量证据 | 裁定 | 已执行 |
|---|---|---|---|
| `sharing.py::_save_teams` | 全仓 grep 只有定义；无调用、无文档/协议引用 | 死代码，删除 | ✅ |
| `missing_ack_monitor.py:150-206` | PROTOCOL §12.1：新增执行主体需改 `SUPPORTED_ASSIGNEES`；当前正式 assignee 全要求显式 ACK | 不是死代码，是未激活的扩展点；保留并补契约测试 | ✅ |
| `/tmp/codex-mutation-run.py` | 14 个锚、单次约数秒、曾抓到 1 个真盲区；文本锚会漂移 | 固化为可选脚本，不进强制门禁 | ✅ |
| N271 | 旧 RMR 25 处缺口未回填；12-05 新 run 只证明当前 DOM 契约，不能回填旧 run | 保持 open | ✅（无改动） |
| N272 | 16:08 复测：`adb` 无、`ANDROID_HOME`/`ANDROID_SDK_ROOT` unset、四个 SDK 路径全 ABSENT、`emulator` 不在 PATH | 保持 open；不安装 | ✅（无改动） |
| dots/M1 合规意见 | 需合规/法务签核，不属于可测量技术项 | 不代批，维持阻塞 | ✅（无改动） |
| 工作区遗留产物 | 均为证据/状态文件，无「可安全删除」证据；用户此前裁定保持现状 | 保持现状 | ✅（无改动） |

## 2. 关键判断依据

### 2.1 为什么 `_save_teams` 删、`missing_ack_monitor` 留

两者表面都是「未覆盖代码」，但协议地位不同：

- `_save_teams` 是私有方法，无任何调用点，团队文件目前只被 `_load_teams` 读取；删除它是纯减负。
- `missing_ack_monitor` 的自动补桥路径在默认配置下不可达，但 PROTOCOL §12.1 明确写明「新增执行主体需要改这个常量」。也就是说，未来往 `SUPPORTED_ASSIGNEES` 加一个不要求显式 ACK 的执行主体时，这段路径就会激活。删掉它等于提前封死协议预留的扩展位。

因此处理相反：一个删除，一个用测试锁住。这是对上一轮「自动补桥是死代码」判断的回溯修正——新证据（PROTOCOL §12.1）改变了结论。

### 2.2 为什么变异探针不进门禁

- 优点：便宜（14 变异约数秒），且确实抓到过 `entry_is_our_hook` 的断言盲区。
- 缺点：靠文本锚，源码重构就会 `NO-ANCHOR`；它验证的是断言强度而非功能，重复跑价值递减。
- 裁定：固化为 `scripts/codex_mutation_guard.py`，由人在改 `codex_integration.py` 或其断言时手动跑；不接 `make test` / `make lint`。

## 3. 实际改动

1. `ai_collab/prompt_pack/sharing.py`
   - 删除 `_save_teams()`（3 行）。
   - 行/分支覆盖均达 **100%**（196 stmts / 60 branch / 0 miss / 0 BrPart）。
2. `tests/unit/test_missing_ack_monitor.py`
   - 新增 `test_auto_bridge_path_is_an_extension_point_for_non_explicit_assignees`：用模拟的新 assignee + 镜像结果文件，锁住自动补桥、镜像回灌、摘要渲染链路。
   - `missing_ack_monitor` 覆盖 57% → **80%**（187 stmts / 29 miss）；剩余为畸形输入与次要异常分支，不继续凑数。
3. `scripts/codex_mutation_guard.py`（新增）
   - 自包含：自动建临时目录、复制 `ai_collab/` 与测试文件、跑基线、逐变异杀、失败非零退出、每个变异后 `finally` 恢复原文件。
   - 有 `__main__` 守卫；`PYTHONPATH` 显式设为 `.`，避开会话 shim 注入。
   - 实测 **14/14 KILLED**。

## 4. 验证结果

| 项 | 结果 |
|---|---|
| `sharing` 定向测试 | 38 passed，行/分支覆盖 100% |
| `missing_ack_monitor` 定向测试 | 12 passed，覆盖 80% |
| 变异探针 | 14/14 KILLED，退出码 0 |
| `make lint` | ruff check 全过；365 文件已格式化 |
| `env -u PYTHONPATH make test` | 3559 passed / 2 skipped / 0 failed |
| 结果文件契约 | `check-result` 通过 |

## 5. 执行命令

```bash
cd /Users/raymondna/Documents/AI-collab/ai-collab-base
PYTHONPATH=. /Users/raymondna/miniforge3/bin/python -m pytest \
  tests/unit/test_sharing.py tests/test_pack_cli.py -q \
  --cov=ai_collab.prompt_pack.sharing --cov-branch --cov-report=term-missing
PYTHONPATH=. /Users/raymondna/miniforge3/bin/python -m pytest \
  tests/unit/test_missing_ack_monitor.py tests/unit/test_ack_remediation.py \
  tests/unit/test_cli_ack.py -q \
  --cov=ai_collab.missing_ack_monitor --cov-branch --cov-report=term-missing
python3 scripts/codex_mutation_guard.py
make lint
env -u PYTHONPATH make test
python3 -m ai_collab.cli tasks check-result \
  --file collaboration/results/RESULT-FOLLOWUP-ADJUDICATION-2026-12-08.md
```

## 6. 风险

- 删除 `_save_teams` 是生产代码改动；若未来有人要实现团队写入，需重新添加该方法。当前无调用点，风险可控。
- 新增的扩展点测试用 monkeypatch 模拟「未来 assignee」，验证的是协议预留路径的可用性，不代表该路径已在生产中启用。
- 变异脚本的文本锚与源码强耦合；源码重构后若报 `NO-ANCHOR`，需更新锚而不是放宽判定。
- N271/N272/合规三项未解决；本轮裁定不构成关单或放行。

## 7. 回滚

- 本轮改动：`sharing.py`（删 3 行）、`test_missing_ack_monitor.py`（+1 测试）、新增 `scripts/codex_mutation_guard.py`、本报告。
- `git revert <commit>` 可完整回滚；回滚后 `sharing` 回到 99%、`missing_ack_monitor` 回到 57%、变异脚本消失。
- 未改 `known_gaps.json`：N271/N272 的证据状态未变，无需刷新台账。
