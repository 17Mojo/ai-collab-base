# 项目体检报告 - 2026-12-05T20:12:50

> 自动生成于 `2026-12-05T20:12:52.527144` by `scripts/project_healthcheck.py`


## 测试

- ✅ **测试结果**: 0 passed, 0 failed, 0 skipped
- **覆盖率**: 67% (miss 5391 行)
```
  rootdir: /Users/raymondna/Documents/AI-collab/ai-collab-base
```

## Git 状态

- **最近 commit** (10):
  - `a241b6b evidence(l1): add read-only DOM contract run for all ten platforms`
  - `3e77fbb docs(gaps): correct N271 verdict count and recheck evidence`
  - `7311582 fix(extension): close N273 with declared requires-input send button`
  - `d05b03b docs(dots): commit locally synced proposal revisions`
  - `108631d fix(backend): finish 18080 migration in compose and client docs`
- **未跟踪文件**: 18 个
- **已修改未提交**: 36 个
  - `?? .runtime/`
  - `?? chrome-extension/tests/real-machine/fixtures/profile-with-cookies.mjs`
  - `?? collaboration/results/RESULT-FULL-ACCEPTANCE-2026-12-05.md`
  - `?? collaboration/results/real-machine-runs/evidence/human-walkthrough-2026-11-27/11b-style-editor-save-fail.png`
  - `?? collaboration/results/real-machine-runs/evidence/human-walkthrough-2026-11-27/runs/walkthrough-2026-11-27T14-26-19-839Z.json`
- ⚠️ **领先 origin/main 284 个 commit** (未推送)

## 代码规模

- **生产代码**: 108 文件 / 46083 行
- **测试代码**: 173 文件 / 61865 行
- **测试/代码比**: 1.34 (✅ 健康)

## 覆盖率分解（<80% 模块）

| 模块 | 覆盖率 |
|------|--------|
| `ai_collab/prompt_pack/sharing.py` | 38% |
| `ai_collab/integrations/notebooklm.py` | 43% |
| `ai_collab/activation_handler.py` | 44% |
| `ai_collab/prompt_pack/manager.py` | 44% |
| `ai_collab/integrations/vscode.py` | 45% |
| `ai_collab/orchestration.py` | 46% |
| `ai_collab/context/scenario.py` | 48% |
| `ai_collab/result_consistency_audit.py` | 48% |
| `ai_collab/codex_integration.py` | 49% |
| `ai_collab/prompt_pack/rating.py` | 51% |

## 静态检查

- **ruff** (`ruff check .`): 0 个问题 (✅)
- **mypy** (`mypy ai_collab`): 1 个错误 (🔴)

## 依赖安全

- **pip-audit**: skipped

## 项目健康规则

- **CLAUDE.md 含 3 条长期经验**: ✅
- **.gitignore 存在**: ✅

## 总评

### 🏥 总分: 40/100 (D)

**健康状态**: 需关注 — 存在多个待改进项

---

*报告路径: `collaboration/results/HEALTH_CHECK_2026-12-05.md`*
*查看历史: `ls collaboration/results/HEALTH_CHECK_*.md`*