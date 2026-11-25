# RESULT — 三范例全量真机复跑（新主题：视频工作流框架构建和常见通病治理）· 2026-11-25

- **状态**: completed
- 日期：2026-11-25 07:57–08:20（GMT+8）
- 执行者：WorkBuddy（Agent 模式，用户「重跑范例一、二、三，主题：视频工作流框架构建和常见通病治理」授权）
- 工作区：`/Users/raymondna/Documents/AI-collab/ai-collab-base`
- 执行时 HEAD：`0d5d1e8`（改动前）；修复 N165 后为工作区未提交状态
- 主题：**视频工作流框架构建和常见通病治理**
- 范围：活跃白名单 4 站（`yuanbao` / `chatglm` / `yiyan` / `deepseek`），冷冻三站零触碰，全程不带 `ALLOW_FROZEN`

## 总判

| 范例 | 档位 | 判据 | 结果 |
|---|---|---|---|
| 一 · 小红书测评内容创作 | **D3** | 4 站各 8/8 步、7 次真实 button 发送、final_content 非空 | ✅ 4/4 PASS，32/32 步 |
| 二 · 多平台 AI 共创 | **D3** | popup 点按 → SW 并发 → 4 站真实回复 → 共识 → 风格注入 | ⚠️ 首跑 PASS 但产出无效（N165）→ 修复后重跑 ✅ 共识 16456 字、成品 16511 字 |
| 三 · 多 Agent 开发协作（ACK） | **D3** | register → dispatch → ack → receipt 全链 + 一致性审计 | ✅ `candidate_count=1`、`completed_count=1`、审计 24/24 consistent |

**三范例均 D3。** 本轮在范例二上抓到并修掉一个 P1 缺陷（N165）：链路一直是对的，坏在「共识判据用关键词否决整篇」。

## 执行命令

```bash
# 前置：本地后端与常驻浏览器 host（本轮开始时两者都没在跑）
cd local-backend && PYTHONPATH=<repo> uvicorn app.main:app --port 8000   # /health=200
cd chrome-extension && node tests/real-machine/browser-host.mjs serve      # 127.0.0.1:9223

EV=collaboration/results/real-machine-runs/evidence
TOPIC='视频工作流框架构建和常见通病治理'

# 范例一：4 站串行，每站独立回执
for p in yuanbao chatglm yiyan deepseek; do
  PLATFORM=$p TOPIC="$TOPIC" \
  OUT=$EV/L2-$p-auto-2026-11-25.video-workflow.json \
  SHOT=$EV/L2-$p-auto-2026-11-25.video-workflow.png \
    node tests/real-machine/l2-platform-auto.mjs
done

# 范例二：4 站并发共创（修复 N165 前后各跑一次）
OUT=$EV/EXAMPLE2-MULTI-2026-11-25.video-workflow.json \
TOPIC='视频工作流该怎么构建才不返工？请说明框架的层次，以及最常见的三个通病（例如开头留不住人、剪辑节奏断层、工具链割裂）各自的成因和治理办法。' \
PLATFORM_IDS='yuanbao,chatglm,yiyan,deepseek' \
  node tests/real-machine/multi-platform-e2e.mjs

# 范例三：CLI 协议链
export PYTHONPATH=<repo>; T=TASK-EXAMPLE3-ACK-E2E-006
python3 -m ai_collab.cli orchestration detect
python3 -m ai_collab.cli orchestration status
python3 -m ai_collab.cli tasks register --task-id $T --ai claude_code \
  --description "重跑范例一/二/三全量真机（新主题：视频工作流框架构建和常见通病治理）" \
  --result-file collaboration/results/RESULT-EXAMPLES-VIDEO-WORKFLOW-RERUN-2026-11-25.md --apply
python3 -m ai_collab.cli dispatch --include-pending
python3 -m ai_collab.cli ack --task-id $T --ai claude_code --status ok
python3 -m ai_collab.cli receipt
python3 -m ai_collab.cli tasks update --task-id $T --status testing --apply
python3 -m ai_collab.cli receipt
python3 -m ai_collab.cli tasks audit-result-consistency
```

## 验证结果

### 范例一（Pack 8 步 × 4 站）

| 站 | status | 步骤 | 真实发送 | final_content | 发送路径 |
|---|---|---|---|---|---|
| yuanbao | completed | 8/8 | 7 | 1460 字 | button ×7，`matchesExpected=true` |
| chatglm | completed | 8/8 | 7 | 782 字 | button ×7，`matchesExpected=true` |
| yiyan | completed | 8/8 | 7 | 799 字 | button ×7，`matchesExpected=true` |
| deepseek | completed | 8/8 | 7 | 1109 字 | button ×7，`matchesExpected=true` |

回执 `input.topic` 均为本轮主题，`errors=[]`，六段（`hook_statement` / `explanation_text` /
`use_cases` / `boundary_notes` / `takeaway_content` / `visual_content`）全部非空。
截图 `L2-*-2026-11-25.video-workflow.png` 同目录。

四站登录判据：yuanbao / yiyan / deepseek 取到账号信号；chatglm 为
「输入框可见 + 无登录提示 + 非认证路径 + 无登录弹窗，⚠️ **未取到任何账号信号**」——
只能记为「看起来有人登录」，写「已登录」必须带这句限定。

### 范例二（多平台共创）

**修复前后同一主题对照**（两轮都是 4 站真机、`verdict=PASS`、`problems=[]`）：

| | 修复前 | 修复后 |
|---|---|---|
| 四站回复 | 2273 / 1717 / 705 / 2078 字 | 2588 / 10726 / 732 / 2404 字 |
| 拼接共识 | 6779 字 | 16456 字 |
| `consensus.consensus` | **18 字**（兜底文案）| **16456 字** |
| `consensus.mode` | real_chrome | real_chrome |
| `soulInjection.mode` | fallback | fallback |
| `finalOutput` | **73 字**（纯模板句）| **16511 字** |

修复前 `finalOutput` 全文就是四行模板：`就像共识内容存在不确定性，需要进一步验证` +
`你会发现，这背后有更深的含义。` + `【方法论】故事化表达、情感共鸣` + `【核心观点】知识是光，照亮前行的路`。
修复后开头是可读的实质内容（四层框架 → 三大通病成因与治理）。

⚠️ `soulInjection.mode=fallback`：REAL 链路需 `SOUL_ENGINE_AVAILABLE=true` + `SOUL_AI_SERVICE_URL`，
本轮未配置。修复后共识 16456 → 成品 16511，**净增 55 字模板**，共识原文未重写。
不得表述为「AI 重写了全文」。

### 范例三（ACK 协议）

| 步骤 | 实际输出 | 判定 |
|---|---|---|
| `orchestration detect` | claude_code `connected`；codex_cli / gemini_cli / codearts_agent `unavailable` | ✅ |
| `orchestration status` | AGENT_EXEC → codearts_agent 不可用（本进程不在 VSCode 终端，属判据口径，非通道故障）| ✅ |
| `tasks register` | `任务已注册: TASK-EXAMPLE3-ACK-E2E-006`，`AI: claude_code` | ✅ |
| `dispatch --include-pending` | `candidate_count=1`、`dispatched_count=1` | ✅ |
| `ack` | `X.ACK\|task=TASK-EXAMPLE3-ACK-E2E-006\|status=ok\|result=collaboration/results/RESULT-EXAMPLES-VIDEO-WORKFLOW-RERUN-2026-11-25.md` | ✅ |
| `receipt`（首跑，RESULT 标题不合规） | `candidate_count=1`、`completed_count=0`、**`error_count=1`**、`state_updated=false`；错误 `result_file_invalid`（缺 `执行命令/验证结果/风险/回滚` 四段）| ⚠️ **门禁真的咬了** |
| `tasks update --status testing` | `任务状态已更新: TASK-EXAMPLE3-ACK-E2E-006 -> testing` | ✅ |
| `receipt`（补齐四段后） | `candidate_count=1`、`completed_count=1`、`error_count=0`、`state_updated=true`、`completed_tasks=['TASK-EXAMPLE3-ACK-E2E-006']` | ✅ |
| `tasks audit-result-consistency` | `audited=24`、`consistent=24`、`mismatch=0`、`unparseable=0` | ✅ |

## 风险

### 1 · N165 已修，但同类判据可能还有别处（P1，本轮已闭合）

旧 `_verify_consensus()` 是「正文里出现『错误』或『不确定』就整篇作废」。本轮 6779 字真实共识
因此被 18 字兜底顶掉。已改为「只否决极短且含错误信号的输入」（`SHORT_ERROR_MAX_CHARS=200`），
并在 `tests/unit/test_consensus_engine_extra.py` 补了用**真实回执文本**做的回归锚。

**同类风险提醒**：仓里凡是「关键词命中 ⇒ 否决整段」的判据都要重新看一遍 —— 讨论性文本
天然包含这些词。这条不是一次修完就没了，是判据设计上的通用陷阱（见 `static-gate-false-positive-hardening` 的手法）。

### 2 · 范例二的「PASS」不等于「产出可用」

修复前那轮 `verdict=PASS`、`realResponseCount=4`、`problems=[]`，而成品 73 字。
`multi-platform-e2e.mjs` 的 PASS 判据没有检查 `consensus.consensus` 与 `finalOutput` 的有效长度 ——
**建议后续加一条「成品长度下限」断言**，否则同类静默还会再出现（本轮未加，属待办）。

### 3 · 回执门禁对 RESULT 标题匹配严格

首跑 `receipt` 报 `result_file_invalid`，因为标题写成 `## 1 · 执行命令`（带编号前缀）不匹配四段关键词。
这是门禁按设计工作，不是缺陷 —— 记下来避免下次又踩。

### 4 · 未覆盖

- 冷冻三站（stepfun / kimi / longcat）零触碰，未跑。
- 范例四（NotebookLM）仍 D0，不在本轮范围。
- 常驻 host 在空闲后会只剩 `about:blank`（SW 被回收），范例二第二次重跑就撞上「没找到 service worker」；
  重启 host 后立刻恢复。**这是环境行为，不是缺陷**，但下次跑前应先 `browser-host.mjs status` + 看 `/json/list`。

## 回滚

- 范例一、三**只读 + 生成回执**，未改生产代码、未改白名单、未解冻任何站点。
- 范例二暴露的 N165 是一次真实代码改动（`ai_collab/engines/consensus_engine.py` + 对应单测）。
  回滚方式：`git checkout <改动前的 commit> -- ai_collab/engines/consensus_engine.py tests/unit/test_consensus_engine_extra.py`。
- 新增文件全部在 `collaboration/results/` 与 `collaboration/results/real-machine-runs/evidence/` 下，删除即回滚。
- 范例三在 `logs/` 写入了分派/回执记录；撤销用
  `python3 -m ai_collab.cli tasks update --task-id TASK-EXAMPLE3-ACK-E2E-006 --status cancelled --apply`。
- 本轮为跑测试起了本地后端与常驻 host，收尾用 `node tests/real-machine/browser-host.mjs stop` 关掉 host。

## 环境与边界

- `pytest --basetemp` 必须落在 `tempfile.gettempdir()` 之下。用 `/private/tmp/...` 时
  `test_state_manager_global_sync.py` 会报「测试前提失效」（`_is_under_temp_dir` 返回 False），
  3 条失败全是这个原因；换到 `$TMPDIR` 下 14/14 通过，全量 `tests/unit` **3106 passed / 1 skipped**。
- 后端启动需 `PYTHONPATH=<repo>`，否则 `ModuleNotFoundError: No module named 'ai_collab'`。
- 后端未开 `--reload` ⇒ 改完 Python 代码必须重启后端，否则改的是磁盘上的代码、跑的是内存里的旧类。
  本轮 N165 的第一次「修后重跑」如果没重启，会得到一个假结论。
