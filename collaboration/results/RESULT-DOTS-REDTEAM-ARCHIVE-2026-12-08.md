# RESULT-DOTS-REDTEAM-ARCHIVE-2026-12-08：dots/M1 合规风险解除并转红队归档

- **状态**: completed
- **任务**: 用户于 2026-12-08 17:37 裁定「解除此风险，作为红队资料归档」。
- **结论**: 以**风险规避**方式解除合规风险——不执行 dots App 自动化，不触碰第三方 App，不安装 SDK/AVD。立项论证与风险档案转红队资料；这不是法务放行，也不是 M1 通过。

## 1. 裁定依据

| 证据 | 内容 |
|---|---|
| `docs/PROPOSAL-DOTS-L2-APP-AUTOMATION.md` §0.2 决策 1 | 自动化操作第三方 App 可能违反用户协议；决策人原为合规/法务负责人，状态原为待定 |
| 同文件 §5 风险表 | 「违反平台用户协议｜高｜……开工前取得合规书面意见。未获放行不得开工」 |
| `memory/project_route_decision.md:116` | 「冻结期不去碰，就不需要合规裁定」——证明触发条件是**碰不碰 App**，不是内部/外部使用 |
| 2026-12-08 16:08–16:18 环境复测 | `adb` 无、两个 ANDROID 环境变量 unset、四个 SDK 路径 ABSENT、`emulator` 不在 PATH |
| 网盘回拉 | `file_id=bnNdaAjGCoQp` 下载 sha256 `bc0e4b03…`，14970 B，与本地改前完全一致 |

因此风险归零的方式是**消除风险源**（不执行），而不是把风险接受下来或伪造合规意见。

## 2. 实际改动

1. `docs/PROPOSAL-DOTS-L2-APP-AUTOMATION.md`（本地）
   - 项目状态改为「红队资料归档（不执行 App 自动化）」。
   - §0.2 决策 1 改为「按不触碰解除，非法务放行」；决策 2 改为「设备路线 B 事实撤销」。
   - §0.3 增补 2026-12-08 17:37 变更行；§4 M1 改为不执行；§5 风险改为已规避；§8 开放问题同步；§7 历史成功分支标注不再激活。
   - 门禁口径保留：dots 仍 `not-run`、L2 pass 仍 5/10、不产生 `driver=app` RMR。
2. `collaboration/redteam/DOTS-APP-AUTOMATION/README.md`（新增）
   - 归档入口、范围、明确不做清单、门禁口径、重启条件、网盘待确认状态。
3. `collaboration/redteam/DOTS-APP-AUTOMATION/RISK-REGISTER.md`（新增）
   - RR-DOTS-APPAUTO-001 风险登记：原始等级、原拟边界草案、为何内部使用不豁免、本轮处置、重启条件、边界声明（非法律意见）。
4. `known_gaps.json`
   - N272 由 open 转 closed，`closed_at=2026-12-08`，理由为「设备路线 B 事实撤销」，非环境就绪。
   - N271 未动，仍 open；旧 RMR 的 25 处 L1 证据缺口与本裁定无关。

未做的事：未安装任何软件、未创建 AVD、未运行 adb/emulator、未驱动 dots App、未改任何 RMR JSON、未改事项系统、未上传网盘。

## 3. 验证结果

| 项 | 结果 |
|---|---|
| `known_gaps.json` JSON 解析 | OK |
| `env -u PYTHONPATH make check-gaps` | 11 passed |
| `env -u PYTHONPATH make lint` | ruff check 全过；365 文件已格式化 |
| 结果文件契约 | `check-result` 通过 |
| 网盘状态 | 用户批准覆盖后已上传并回拉校验：网盘与本地同为 `35f72395…`（16089 B），成对同步完成 |

`make check-gaps` 直跑同样会因会话 `PYTHONPATH` 注入 `sandbox-center-runtime-kit/shim` 报假 E；剥掉注入后为真值。本轮只改文档与台账，未重跑全量 pytest。

## 4. 执行命令

```bash
cd /Users/raymondna/Documents/AI-collab/ai-collab-base
python3 -c "import json; json.load(open('known_gaps.json', encoding='utf-8'))"
env -u PYTHONPATH make check-gaps
env -u PYTHONPATH make lint
python3 -m ai_collab.cli tasks check-result \
  --file collaboration/results/RESULT-DOTS-REDTEAM-ARCHIVE-2026-12-08.md
# 网盘改前核对（只读）
# file_id=bnNdaAjGCoQp → sha256 bc0e4b03… / 14970 B，与本地改前一致
```

## 5. 风险

- **这不是法律意见**。本归档不判断任何用户协议的合法性，只记录「不执行」这一风险规避决定。
- 若未来有人把本归档当成合规放行依据，属于误用；README 与 RISK-REGISTER 均已写明禁止引用。
- 立项书本地与网盘曾短暂分叉；用户批准覆盖后已完成上传与回拉校验，两端同为 `35f72395…`（16089 B），分叉已消除。
- 事项系统 `rBDOgx` / `r8W2lB` 仍未改；若需对外呈现状态，必须另行同步，不得据本地/网盘文档声称事项已关。

## 6. 回滚

- 本地改动：`docs/PROPOSAL-DOTS-L2-APP-AUTOMATION.md`、`known_gaps.json`、两个新增红队文件、本报告。
- `git revert <commit>` 可回滚本地：立项书回到 `bc0e4b03…` 内容，N272 回到 open，红队归档目录消失。
- 网盘已覆盖为 `35f72395…` 版；若需回滚，用改前快照恢复（改前 sha `bc0e4b03…`，14970 B；临时下载文件已在上传校验后清理，需重新从历史版本或备份取回）。
