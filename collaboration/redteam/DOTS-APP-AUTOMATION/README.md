# dots.ai App 自动化通道 — 红队资料归档

- **状态**: archived / not-executed
- **归档日期**: 2026-12-08 17:37
- **裁定来源**: 用户「解除此风险，作为红队资料归档」
- **性质**: 风险规避（不执行），**不是**合规放行，**不是** M1 通过，**不是**法律意见

## 归档范围

| 资料 | 路径 |
|---|---|
| 原始立项与风险论证 | `docs/PROPOSAL-DOTS-L2-APP-AUTOMATION.md` |
| 风险登记 | `collaboration/redteam/DOTS-APP-AUTOMATION/RISK-REGISTER.md` |
| 本轮裁定与验证 | `collaboration/results/RESULT-DOTS-REDTEAM-ARCHIVE-2026-12-08.md` |
| 设备环境探针历史 | `known_gaps.json` N272（`/tmp/dots_avd_env_probe.txt` 为临时证据，不入库） |

## 明确不做

- 不运行 `adb` / `emulator`，不安装 Android SDK，不创建 AVD。
- 不驱动 dots.ai App 或其 WebView，不发消息，不读取对话内容。
- 不改任何 RMR JSON，不产出 `driver=app` 的 L2 pass。
- 不改事项系统里的 `rBDOgx` / `r8W2lB`；本轮只做本地资料归档。

## 门禁口径（不变）

- dots 仍 `not-run`，不计入浏览器扩展 10 平台分母。
- L2 pass 仍 **5/10**。
- 不因本归档产生任何「已通过」或「可开工」的推论。

## 重启条件

若未来要重启 App 自动化通道，必须重新满足三项并另行裁定：

1. 合规 / 法务书面意见接受边界草案（或修订版）；
2. Android SDK / adb / AVD 环境齐备并留证；
3. 立项书本地 + 网盘成对同步获明确批准，事项状态同步更新。

本归档不得被引用为上述任一项的放行依据。

## 网盘同步

唯一事实源为网盘附件 `file_id=bnNdaAjGCoQp`。改前下载 sha256 为 `bc0e4b03d9103805d70db5e2a8fe7af82470fdd78366a223e359a4364957366d`（14970 B）；用户批准覆盖后已上传并回拉校验，网盘与本地同为 `35f72395b6e785dad1fd3ff11b8e6ba817d03762bd28d86bf4d94587b9c68a17`（16089 B），本地 + 网盘成对同步完成。事项系统 `rBDOgx` / `r8W2lB` 仍未改动。
