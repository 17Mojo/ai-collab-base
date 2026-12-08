# RESULT-PACK-SHARING-COVERAGE-2026-12-08：prompt_pack.sharing 覆盖率补测与死代码识别

- **状态**: completed
- **任务**: 用户于 2026-12-08 指令「执行 后续步骤」；按依赖顺序继续低覆盖模块质量债。
- **结论**: `prompt_pack/sharing.py` 行覆盖 59% → 99%，分支覆盖部分分支 7 → 0（分支弧 100%），新增 16 条测试，未改实现。过程中识别出两处死代码，不补测凑数。

## 1. 目标选择：先证伪「补测就能解决」

原计划按列表顺序先处理 `missing_ack_monitor 65%`。读实现后发现其低覆盖不是测试缺口：

- `EXPLICIT_ACK_REQUIRED_ASSIGNEES = set(SUPPORTED_ASSIGNEES)`，自初始提交 `e76d7ee` 起就是全量正式 assignee；
- unsupported assignee 在 `collect_missing_ack_candidates()` 更早的分支被跳过；
- 因此 `missing_ack_monitor.py:150-206` 的自动补桥路径（约 57 行）在当前协议下不可达。

给这段加测试只能靠 monkeypatch 协议开关，属于给死代码凑数字。故改选 `prompt_pack/sharing.py`：其未覆盖行是 owner 之外的真契约路径，能通过公开 API 触发。

## 2. 基线（定向测试）

```
ai_collab/prompt_pack/sharing.py  200 stmts  70 miss  60 branch  7 BrPart  59%
tests: 22 passed
```

未覆盖的真契约包括：`get_user_permissions` 的非 owner 分支、公开包只读、显式用户权限、团队权限、`check_permission` 团队分支、`share_with_team` / `unshare_with_team`、`list_accessible_packs`、`_is_admin` 团队管理员分支。

## 3. 补了什么

只改 `tests/unit/test_sharing.py`，新增 `TestPermissionManagerNonOwnerPaths`（16 条）：

| 覆盖对象 | 测试要点 |
|---|---|
| `Permission` 往返 | `expires_at` 经 `to_dict` / `from_dict` 完整保留 |
| owner / public / explicit | `get_user_permissions` 三种返回值精确断言；公开包只有 READ |
| 团队权限 | `get_user_permissions` 与 `check_permission` 均走团队分支，WRITE 不含 ADMIN |
| 无授权 | 非 owner、非公开、无用户/团队权限时四项权限全 False |
| share / unshare | 未知 team 抛 `ValueError`；非管理员抛 `PermissionError`；取消分享幂等 |
| `_is_admin` | 用户 READ 不给 admin；团队 READ 先跳过、团队 ADMIN 才放行 |
| stale team | 共享文件里残留的 ghost team / 非成员 team 不授权限，且不阻断后续有效 team |
| `list_accessible_packs` | 公开包可见、私有包需显式 READ |

断言均为精确比较或 `pytest.raises`，没有新增裸布尔弱断言。

## 4. 终验数据

```
ai_collab/prompt_pack/sharing.py  200 stmts  3 miss  60 branch  0 BrPart  99%
tests: 38 passed（定向）
```

- 行覆盖 59% → 99%；分支部分覆盖 7 → 0。
- 唯一剩余未覆盖行 `182-184` 是 `_save_teams()`：全仓 grep 只有定义、没有调用，属于死代码。
- 未改生产实现，未改协议，未引入新依赖。

## 5. 顺带发现（未修）

1. `sharing.py::_save_teams` 无调用者：团队文件目前只被 `_load_teams` 读取，写入靠测试夹具或直接文件操作。
2. `missing_ack_monitor.py:150-206` 自动补桥分支不可达，原因见 §1。

两项都未在本轮改动，避免「为覆盖率改行为」。是否删除死代码，留给用户裁定。

## 6. 验证结果

| 项 | 结果 |
|---|---|
| 定向模块测试 | 38 passed |
| 行覆盖 | 99%（197/200 语句，3 miss） |
| 分支覆盖 | 100% 分支弧（60 branch / 0 BrPart） |
| `make lint` | ruff check 全过；ruff format 364 文件已格式化 |
| 全量测试 | 3543 passed / 2 skipped / 0 failed（剔除注入的 `PYTHONPATH` 后） |
| 结果文件契约 | `check-result` 通过 |

`make test` 首次直跑报满屏 E，根因是当前会话 `PYTHONPATH` 被注入 `sandbox-center-runtime-kit/shim`，`sitecustomize` 代理 `Path.mkdir` 时丢 `exist_ok`，与本次改动无关；`env -u PYTHONPATH make test` 为真值。

## 7. 执行命令

```bash
cd /Users/raymondna/Documents/AI-collab/ai-collab-base
PYTHONPATH=. /Users/raymondna/miniforge3/bin/python -m pytest \
  tests/unit/test_sharing.py tests/test_pack_cli.py -q \
  --cov=ai_collab.prompt_pack.sharing --cov-branch --cov-report=term-missing
make lint
env -u PYTHONPATH make test
python3 -m ai_collab.cli tasks check-result \
  --file collaboration/results/RESULT-PACK-SHARING-COVERAGE-2026-12-08.md
```

## 8. 风险

- 本轮只加测试，不改生产代码；主要风险是测试夹具误设导致假绿。`test_share_with_team_rejects_non_admin` 首轮就因未先落 share 文件、默认 owner 跟随 `current_user` 而假失败，已修正为显式写入 owner。
- 死代码未删除，覆盖率分母仍含 3 条不可达语句；若后续删除 `_save_teams`，模块可达 100%。
- 未对 sharing 跑变异测试；分支覆盖 100% 只证明分支走过，不等于断言能抓住所有语义变异。

## 9. 回滚

- 本轮唯一代码改动：`tests/unit/test_sharing.py`（+16 条测试、`import json`）。
- 新增本报告。
- `git revert <commit>` 可完整回滚；无生产代码变更，回滚不影响运行时行为。
