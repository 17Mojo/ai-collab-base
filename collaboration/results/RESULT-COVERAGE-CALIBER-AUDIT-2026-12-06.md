# RESULT-COVERAGE-CALIBER-AUDIT-2026-12-06：coverage 口径审计与采集链修复

- **状态**: completed
- **任务**: 用户于 2026-12-06 发起「coverage」——承接上一轮质量债清单的最后一项
- **审计框架**: metric-caliber-audit（五步：设计对象 / 坐标框架 / 兜底性质 / 逐维影响 / 阈值溯源）
- **关键裁定**: 先审尺子再补测试。**67% 是假数，真实覆盖率 89%**。本轮修采集口径，不补测试、不改判定语义。

## 1. 结论：三个数字，三个来源，一个错的

| 数字 | 来源 | 坐标框架（分母） | 数据时间 | 判定 |
|---|---|---|---|---|
| **67%** (miss 5391) | `coverage report` 走 envs/default coverage 7.15.2 | 16244 行 | **2026-11-09** | ❌ 陈旧快照，被 health 报告当当前值 |
| **88.23%** (miss 1796) | `coverage.xml` | 15264 行 | **2026-10-24** | ❌ 更旧，分母还少 980 行 |
| **89%** (miss 1871) | miniforge base coverage 7.16.1 现场采集 | 17183 行 | **2026-12-06** | ✅ 真实值 |

差 22 个百分点。健康报告的「覆盖率 67% (miss 5391)」和「0 passed」是同一个坏采集链的两个症状。

## 2. 五步审计

### 2.1 设计对象 vs 被测对象

`check_tests()` 自称「跑测试 + 拿覆盖率」，设计对象是**本次 `tests/unit` 运行**。实际喂进去的却是：pytest 用无 pytest_cov 的解释器（命令直接失败），coverage report 读一个月前 `.coverage` 数据文件。**采集对象与被测对象脱钩。**

### 2.2 坐标框架比对（量化）

三个分母在同一份代码库上差 980~1940 行：
- `coverage.xml` 15264 行（10-24）
- 旧 `.coverage` 16244 行（11-09）
- 现场采集 17183 行（12-06）

代码库在长（生产代码 108 文件 / 46083 行），旧快照的分母自然偏小。用旧分母算出的百分比不能外推到当前代码。

### 2.3 兜底性质：静默降级（最坏一档）

```
$ python -m pytest tests/unit --cov=ai_collab ...
python -m pytest: error: unrecognized arguments: --cov=ai_collab --cov-report= --no-cov-on-fail
```

- `run()` 返回 rc=2 但**调用方不检查** → 解析末行拿不到 `\d+ passed` → `passed/failed/skipped` 全留默认 0 → 报告写「0 passed, 0 failed, 0 skipped」；
- 采集失败不写新 `.coverage` → 随后的 `coverage report` 安静读到 11-09 旧数据 → 报 67%；
- 全程**不崩溃、不告警**，报告渲染出一个格式完全正常的数字。

**三重根因**：
1. 解释器错位：PATH 的 `python` = workbuddy versions/3.13.12（无 pytest_cov）；pytest-cov 在 miniforge base。
2. 版本错位：`coverage` CLI = envs/default 7.15.2，写数据的是 miniforge 7.16.1 → 同一 `.coverage` 读出 88% vs 89%（分母差 140 行）。
3. 数据陈旧：采集失败后 `.coverage` mtime 停在 11-09，无人校验新鲜度。

### 2.4 逐维影响面

| 维度 | 采样路径 | 受影响 |
|---|---|---|
| 测试结果 passed/failed/skipped | pytest 末行正则 | ❌ 采集失败 → 全 0 |
| 覆盖率 percentage | `coverage report | tail -3` TOTAL 行 | ❌ 读旧数据 + 版本错位 |
| 低覆盖模块分解 | 第三处裸 `coverage report` | ❌ 同版本错位，且口径与 percentage 不一致 |
| 评分（failed 30 分 / coverage 25 分） | 读上两项 | ❌ failed=0 白拿 30；67% 只拿 15（真实 89% 应拿 25）→ 总分 40(D) 被压低 |
| ruff / mypy / git 状态 | 独立 CLI，非 pytest | ✅ 不受影响 |

### 2.5 阈值溯源

- `>=80 → +25`、`>=70 → +15`：healthcheck 自造的**评分档位**，非项目 coverage gate（pyproject 里没有 `fail_under`）。不得对外表述为「覆盖率门已过」。
- `<80%` 低覆盖模块阈值：healthcheck 渲染用的**参考线**，非门。

## 3. 修复（接通信号 + fail-loud，不碰判定语义）

1. `resolve_coverage_python()`：探测「同时能 import pytest_cov + coverage」的解释器（命中 miniforge base），找不到返回 None。
2. `check_tests()`：采集与报告读取统一走 `<py> -m coverage`；rc 非零或解析不到 passed → 返回 `collection_error=True` + 全 N/A，不回退旧数据，**不发 coverage report 命令**。
3. `check_coverage_breakdown()`：同一解释器。
4. 渲染层：采集失败显式标红「本次未拿到真实数据，不得用于判定」+ 显示采集口径。
5. 评分层：`collection_error` 时 failed/coverage 分都不给。
6. 台账 N278 登记（P1/closed，含 reader）。

## 4. 验证结果

| 项 | 结果 |
|---|---|
| healthcheck 实跑 | `passed=3240 coverage=89% miss=1871 collection_error=False coverage_python=/Users/raymondna/miniforge3/bin/python` |
| 现场采集 | 3237~3240 passed / 1 skipped / coverage 89% (17183 行 miss 1871) |
| 低覆盖模块 | codex_integration 51%、missing_ack_monitor 65%、prompt_pack/sharing 65%、activation_handler 69% 等 |
| healthcheck 单测 | 8/8（含 4 条 N278 对抗） |
| 台账格式校验 | `test_declared_env_and_gaps` 11 passed；`-k gap` 36 passed / 1 skipped |

## 5. 结论适用范围

**能证明**：healthcheck 的覆盖率采集口径已修正；当前真实行覆盖率约 89%；「67%」是旧快照；采集失败现在会 fail-loud。

**推不出**：
- 高覆盖率 ≠ 测试有效。这是**行覆盖**，不是分支覆盖，更不是断言质量。
- 不能据此说「质量门已过」——项目没有 coverage gate，80/70 只是体检评分档位。
- `coverage.xml` 仍是 10-24 旧快照，本轮未重生成（它不是 healthcheck 的输入）；若有下游读它，需另行处理。

## 6. 执行命令

```bash
cd /Users/raymondna/Documents/AI-collab/ai-collab-base
python3 -m pytest tests/unit/test_project_healthcheck.py -q
PYTHONPATH= TMPDIR=$(mktemp -d) python3 scripts/project_healthcheck.py --json
/Users/raymondna/miniforge3/bin/python -m pytest tests/unit -q \
  --cov=ai_collab --cov-report=term-missing
```

## 7. 风险

- 解释器探测写死了候选路径清单（含 `$HOME/miniforge3`、`miniconda3`、`anaconda3`），换机器需重探；已 fail-loud，不会静默出错。
- 现场采集与 healthcheck 实跑的 passed 数差 3（3237 vs 3240），是两次运行间新增/改动测试所致，非口径问题。
- JSON 模式先打印进度行「🔍 Running project health check...」导致纯 JSON 解析失败——脚本原有小瑕疵，本轮未修。

## 8. 回滚

- 本轮改动：`scripts/project_healthcheck.py`、`tests/unit/test_project_healthcheck.py`、`known_gaps.json`、本报告。`git revert <commit>` 可整体回滚。
- 回滚后健康报告会重新显示 67% 的陈旧数字；不要据此恢复「质量债未清」的判断——那 67% 本身是假的。
