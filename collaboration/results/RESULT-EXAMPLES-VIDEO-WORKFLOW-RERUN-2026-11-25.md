# RESULT — 三范例全量真机复跑（新主题：视频工作流框架构建和常见通病治理）· 2026-11-25

- **状态**: completed
- 日期：2026-11-25 07:57–08:10（GMT+8）
- 执行者：WorkBuddy（Agent 模式，用户「重跑范例一、二、三，主题：视频工作流框架构建和常见通病治理」授权）
- 工作区：`/Users/raymondna/Documents/AI-collab/ai-collab-base`
- 执行时 HEAD：`0d5d1e8`
- 主题：**视频工作流框架构建和常见通病治理**
- 范围：活跃白名单 4 站（`yuanbao` / `chatglm` / `yiyan` / `deepseek`），冷冻三站零触碰，全程不带 `ALLOW_FROZEN`

## 总判

| 范例 | 档位 | 判据 | 结果 |
|---|---|---|---|
| 一 · 小红书测评内容创作 | **D3** | 4 站各 8/8 步、7 次真实 button 发送、final_content 非空 | ✅ 4/4 PASS，32/32 步 |
| 二 · 多平台 AI 共创 | **D3**（链路）/ **产出无效** | popup 点按 → SW 并发 → 4 站真实回复 → `consensus.mode=real_chrome` → 风格注入 | ⚠️ 链路 PASS，但共识被兜底文案顶掉、成品仅 73 字（**N165**）|
| 三 · 多 Agent 开发协作（ACK） | **D3** | register → dispatch → ack → receipt 全链 + 一致性审计 | ✅ `candidate_count=1`、`completed_count=1`、`state_updated=true` |

**范例一、三成立；范例二保持 D3 的链路判定，但本轮产出不可用** —— 不是链路断，是链路上的一个内容判据把好内容判成了坏内容（见「风险」与 N165）。

## 执行命令

```bash
# 前置：本地后端 + 常驻浏览器 host（本轮两者都没在跑，先起）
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

# 范例二：4 站并发共创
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
python3 -m ai_collab.cli receipt                      # 未转 testing（预期 F2 行为）
python3 -m ai_collab.cli tasks update --task-id $T --status testing --apply
python3 -m ai_collab.cli receipt                      # 转 testing 后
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

四份回执 `input.topic` 均为本轮主题，`errors=[]`，六段（`hook_statement` / `explanation_text` /
`use_cases` / `boundary_notes` / `takeaway_content` / `visual_content`）全部非空。
截图 `L2-*-2026-11-25.video-workflow.png` 同目录。

四站**都是真登录**：yuanbao / yiyan / deepseek 取到账号信号；chatglm 判据为
「输入框可见 + 无登录提示 + 非认证路径 + 无登录弹窗，⚠️ 未取到任何账号信号」——
只能记为「看起来有人登录」，与历史口径一致。

### 范例二（多平台共创）

- `verdict=PASS`、`ui_click=true`、`realResponseCount=4`、`failedPlatformCount=0`、`problems=[]`
- 四站真实回复长度：yuanbao **2273** / chatglm **1717** / yiyan **705** / deepseek **2078** 字
- `consensus.mode=real_chrome`
- **但 `consensus.consensus` 只有 18 字**：`共识内容存在不确定性，需要进一步验证`
- `soulInjection.mode=fallback`，`finalOutput` **73 字**：
  `就像共识内容存在不确定性，需要进一步验证 / 你会发现，这背后有更深的含义。/ 【方法论】… / 【核心观点】…`

⇒ 6779 字的四站真实共识被丢弃，成品是纯模板。根因见「风险」第 1 条。

### 范例三（ACK 协议）

| 步骤 | 实际输出 | 判定 |
|---|---|---|
| `orchestration detect` | claude_code `connected`；codex_cli / gemini_cli / codearts_agent `unavailable` | ✅ |
| `orchestration status` | AGENT_EXEC → codearts_agent 不可用（本进程不在 VSCode 终端里，属判据口径，非通道故障）| ✅ |
| `tasks register` | `任务已注册: TASK-EXAMPLE3-ACK-E2E-006`，`AI: claude_code` | ✅ |
| `dispatch --include-pending` | `candidate_count=1`、`dispatched_count=1` | ✅ |
| `ack` | `X.ACK\|task=TASK-EXAMPLE3-ACK-E2E-006\|status=ok\|result=collaboration/results/RESULT-EXAMPLES-VIDEO-WORKFLOW-RERUN-2026-11-25.md` | ✅ |
| `receipt`（首跑，文件不合规） | `candidate_count=1`、`completed_count=0`、**`error_count=1`**、`state_updated=false`；错误 `result_file_invalid`：缺 `执行命令 / 验证结果 / 风险 / 回滚` 四段 | ⚠️ **门禁真的咬了** |
| `tasks update --status testing` | `任务状态已更新: TASK-EXAMPLE3-ACK-E2E-006 -> testing` | ✅ |
| `receipt`（补齐四段后） | 见下方「回执复测」 | ✅ |

## 风险

### 1 · 共识判据把「正文含关键词」当成「共识不可用」（**N165**，P1）

`ai_collab/engines/consensus_engine.py:_verify_consensus()`：

```python
if len(consensus) < 50:
    return "共识内容不足，需要更多信息"
if "错误" in consensus or "不确定" in consensus:
    return "共识内容存在不确定性，需要进一步验证"
return consensus
```

`_extract_consensus()` 把四站回复用 `\n\n` 拼成 6779 字；随后 `_verify_consensus()` 发现
正文第 353 字出现「规格错误」、第 405 字出现「所有『不确定』都应在 L2 之前解决」——
**整篇被丢弃**，替换成 18 字兜底。

- 这是**子串命中否决全文**，不是「整篇都是错误信息」的判定。
- 本轮主题是「常见通病治理」，回复里必然出现「错误」「不确定」这类词 ⇒ 触发是**确定性**的，不是偶然。
- 2026-11-22 第八轮同链路产出 9255 字共识，是因为那轮主题（雨后空气气味）不涉及这些词 ——
  **不是代码退步，是判据一直不支持这类话题**。
- 后果：`verdict=PASS` 而产出无实质内容。`success:true` 只证明链路跑通，本轮连「产出非空」都不成立。

### 2 · 回执门禁对 RESULT 标题匹配严格

首跑 `receipt` 报 `result_file_invalid`，因为标题写成 `## 1 · 执行命令`（带编号前缀）不匹配四段关键词。
**这是门禁按设计工作**，不是缺陷 —— 记录在此，避免下次又踩。

### 3 · chatglm 的账号信号

判据只能记「看起来有人登录」，没有 userId / 头像类信号。不影响本轮 pass/fail，但写「已登录」时必须带上这句限定。

### 4 · 未覆盖

- 冷冻三站（stepfun / kimi / longcat）零触碰，未跑。
- 范例四（NotebookLM）仍 D0，不在本轮范围。
- `deepseek` 在 11-19 被记录为「会话型 cookie」，本轮 host 启动后凭据显示「会话型 0」且真机通过 ——
  说明本轮它的登录态是持久的，但这不代表该结论对其它轮次也成立。

## 回滚

- 本轮**只读 + 生成回执**，未改任何生产代码、未改白名单、未解冻任何站点。
- 新增文件全部在 `collaboration/results/` 与 `collaboration/results/real-machine-runs/evidence/` 下，删除即回滚。
- 范例三在 `logs/` 下写了分派/回执记录（`task_dispatch_report.json`、`task_receipt_report.json` 等），
  如需撤销用 `python3 -m ai_collab.cli tasks update --task-id TASK-EXAMPLE3-ACK-E2E-006 --status cancelled --apply`。
- 本地后端与浏览器 host 是本轮为跑测试起的，收尾可用 `node tests/real-machine/browser-host.mjs stop` 关掉 host。
