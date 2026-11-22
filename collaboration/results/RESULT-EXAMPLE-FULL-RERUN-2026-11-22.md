# RESULT — 范例一全量重跑（当前 HEAD `a9430c4`）· 2026-11-22

- **状态**: completed（4/6 PASS；两站失败均为站点侧，不是本项目代码缺陷）
- 日期：2026-11-22 09:44:48–09:58:08 GMT+8（净 13m19s）
- 执行者：WorkBuddy（Agent 模式，用户「执行后续步骤」授权）
- 工作区：`/Users/raymondna/Documents/AI-collab/ai-collab-base`，HEAD `a9430c4`
- 范围：当前活跃 6 站端到端 8/8 重跑（stepfun / yuanbao / chatglm / yiyan / kimi / deepseek）；
  longcat 不在本次范围（11-21 解冻授权仅限只读探针）
- 被测 Pack：`xiaohongshu-knowledge-creator`（8 步），TOPIC = `AI 智能体（Agent）到底是什么`
- 判据：`PASS` = `exec.success===true` 且 8 步全有产出且落 PNG；否则 `FAIL`，归因到站

> **为什么跑**：`docs/APPLICATION-EXAMPLES.md` 此前的 6 站 48/48 证据是 11-19 在 HEAD
> `7c27337` 上拿的，当前 HEAD 只有离线门禁。本轮补上当前 HEAD 的真机证据。

## 0 · 总判

| 站 | 结果 | 步骤 | 发送路径 | 失败归因 |
|---|---|---|---|---|
| stepfun | **FAIL** | 1/2 | button ×1 | 站点 HTTP 404 `/api/step.recsys.abtest.ABTestService/AssignAllVariant`（N79 复现） |
| yuanbao | **PASS** | 8/8 | button ×7 | — |
| chatglm | **PASS** | 8/8 | button ×7 | — |
| yiyan | **PASS** | 8/8 | button ×7 | — |
| kimi | **FAIL** | 1/2 | button ×1 | 站点 `resource_exhausted` / `REASON_QUOTA_EXCEEDED`（HTTP 200，额度耗尽） |
| deepseek | **PASS** | 8/8 | button ×7 | — |

**4/6 PASS，28/48 步成功。** 六站都有 `button/button-clicked` 的当场发送证据；
四个 PASS 站 `matchesExpected:true`（7 次发送 = 8 步减去 1 个 `local` 步骤）。

## 1 · 执行命令

串行六条，彼此独立，均不带 `ALLOW_FROZEN`（六站都是活跃站）：

```
cd chrome-extension
EV=.../collaboration/results/real-machine-runs/evidence
for p in stepfun yuanbao chatglm yiyan kimi deepseek; do
  PLATFORM=$p \
  OUT=$EV/L2-$p-auto-2026-11-22.current-head.json \
  SHOT=$EV/L2-$p-auto-2026-11-22.current-head.png \
    node tests/real-machine/l2-platform-auto.mjs
done
```

跑前只读预检：`CANDIDATES=stepfun,yuanbao,chatglm,yiyan,kimi,deepseek PRECHECK=1`
（`l2-precheck-2026-11-22.current-head.json` 写在 `/tmp`，不作为留档证据）。
预检结果：六站 `loggedIn:true`，但 chatglm 当时 `accountUnverified:true`
（无账号信号），`allConfirmed:false`。脚本规则是「已登录但无账号信号：可以跑，
但不构成真人已登录的证据」⇒ 按规则继续。

## 2 · 验证结果

### 2.1 两站失败的性质

**stepfun — N79 复现，站点侧。** 消息已发出（`button-clicked`），随后站点返回
HTTP 404 `ABTestService/AssignAllVariant`，生成卡住，`step_2` 后超时。
这与 11-21 `RESULT-MATRIX-REALSEND` §4.1 记录的 matrix7/matrix15 形态一致
（abtest 404 + 「正在准备资源」不结束）。**不是**本轮新缺陷，N79 维持 open。

**kimi — 服务端额度耗尽，站点侧。** 对话接口返回
`code=resource_exhausted` / `REASON_QUOTA_EXCEEDED`（HTTP 200）。
N72 此前修过「kimi 服务端拒答被误报成 Response timeout」——本轮回执能直接给出
准确 code，说明那套识别机制在正常工作。当时的 code 是
`REASON_SERVER_OVERLOADED_FOR_FREE_USER`，本次是 `REASON_QUOTA_EXCEEDED`，
同为服务端拒答、不同子原因；不新开 gap。

### 2.2 与 11-19 全量回归对比

| | 11-19 @ `7c27337` | 11-22 @ `a9430c4` |
|---|---|---|
| 结果 | 6/6 PASS，48/48 | 4/6 PASS，28/48 |
| 发送路径 | 2 站 button / 4 站 Enter 兜底 | **6 站全 button**（4 站 ×7，2 站 ×1） |
| 失败站 | 无 | stepfun（站点 404）、kimi（站点额度） |

发送路径的改善由 N64/N65/N68 的适配器修复带来，已由 11-21 矩阵与本轮真机双重见证；
**端到端成功率没有同步改善**——两站失败都发生在站点侧，本项目无法单方修复。

### 2.3 登录信号漂移（记录，不升级为缺陷）

预检 chatglm 无账号信号、真机跑时取到；预检 stepfun / deepseek 有信号、真机跑时部分未取到。
页面账号信号在两次开页之间会漂移，但六站都成功打开 composer 并真实发包。
⇒ 本轮把「账号信号」只当证据强度标注，不当通过判据；N71（掉登录归因）的
「何时/谁」结论不因此改变，仍为 P3 open。

### 2.4 离线门禁（本轮改动后复跑）

| 门禁 | 结果 |
|---|---|
| `npm test`（扩展全套） | **857/857**，受跟踪 74/74 |
| 适配器矩阵 | **109/125 passed / 0 failed / 16 skipped** |
| 治理 pytest（3 份门禁，独立 `--basetemp`） | 14 passed |
| `openspec validate --all` | 6 passed / 0 failed |
| 全量变异 | **221/221 全部被杀死、0 存活** |

变异检查收尾报一条环境警告：`.mutation-tmp/` 残留 289 个文件（在 `.gitignore` 内），
原因是 safe-delete 的 turn 批量阈值 50 触发 `SAFE_DELETE_BULK_CONFIRM_REQUIRED`。
检查器自己把「删不掉」报出来了（不再是静默吞掉），**不影响变异结论**；
残留目录未清理，需单独裁定，别把它当成产品缺陷。

矩阵那 2 条 FAIL（Kimi / Yiyan 的 `getSendButton()` 契约）已修：
按 `sendbtn-discover-2026-11-20.{kimi,yiyan}.json` 真机工件重建 mock fixture 的
发送键形状（`div.send-button-container` / `img#ci-submit-button-ai`），
旧模板按钮保留为负例。**修完是 0 failed / 16 skipped，不是全绿**——
真机快照 `fixtures/real/{kimi,yiyan}.json` 采于 2026-10-25 的空态、写着
`sendButtonFound=false`，判据据此把 mock 命中降级为 SKIP（N59 的诚实口径）。
要把这两条升到 PASS，须重采真机快照，属另一次动作。

## 2.5 · 同日裁定：掉队站点暂时冷冻（N81）

> 用户 2026-11-22 裁定原文（摘要）：「暂行影响项目进展的站点可以采取暂时冷冻的处理方式，
> 3 个以上的活跃站点就足够应付测试了，不要把推进项目全量范例测试和开发的事情跑偏了，
> 要先完成全流程，至于过程中掉队的站点可以在全流程跑通后再慢慢根据条件解冻。」

- **保留 4 站**：yuanbao / chatglm / yiyan / deepseek —— 就是本报告 §0 中 8/8 全过的四站。
- **暂时冷冻 3 站**：stepfun（N79 站点 404）、kimi（额度耗尽）、longcat（无全量 8/8 能力，
  11-21 解冻授权仅限只读探针）。冷冻的是**真机白名单**，7 个生产 adapter 一个不删。
- **「全量」口径随之收为 4 站，4/4 PASS** —— 使用本报告同一轮回执，**无需重跑**。
  历史 6 站 48/48（11-19 @ `7c27337`）与本轮 6 站 4/6 都保留作追溯，不混算。
- **解冻条件逐站写在 `known_gaps.json` N81**：全流程跑通 + 站点侧恢复有真机证据 +
  用户点名裁定原文（平台/范围/时间）+ 常量/断言/锚/文档同步 + 真机实证，缺一不可。
  不许用 `ALLOW_FROZEN=1` 变相放宽——那会在回执里留下 `unfrozenBy`，与真活跃可区分。

冷冻落地后复跑门禁：白名单测试 **16/16**、扩展 **857/857**、矩阵 **0 failed / 16 skipped**、
openspec **6 passed / 0 failed**、全量变异 **221/221 全杀**（锚的注入点已随白名单首项改为
`yuanbao`，`expectTest` 改为 4 站，没有静默失效）。变异收尾仍报 `.mutation-tmp/` 残留
289 个文件（gitignore 内，不影响结论，未清理）。

## 3 · 风险

- **不能说「当前 HEAD 6 站全绿」**：4/6 PASS，两站失败是站点侧但确实失败。
  11-19 的 6/6 仍是历史 HEAD 的证据，不与本轮混写。
- **机器判定 ≠ 人工验收**：`success:true` 只证明链路跑通且产出非空，不证明内容质量合格。
- **截图与 JSON 为可机检证据**，本报告不替代用户目检。
- **stepfun 的 404 与 kimi 的额度都是外部条件**：额度恢复/站点修复后需重跑确认，
  不能用本轮失败推断「项目发送链路坏了」——两站都留下了 button-clicked 的当场证据。
- **登录信号漂移不代表登录态失效**：预检与真跑取到的信号不一致，只影响证据强度。

## 4 · 回滚

- 本轮未改生产代码；只改了两份 mock fixture（`mock-dom-kimi.html` / `mock-dom-yiyan.html`）
  与两份范例文档。回滚用 `git revert` 对应提交，或直接还原 fixture 的 Send Button 段。
- 真机回执与截图是只读证据，不随回滚删除；如需清理须单独裁定。

## 5 · 留档文件

```
collaboration/results/real-machine-runs/evidence/
  L2-stepfun-auto-2026-11-22.current-head.{json,png}
  L2-yuanbao-auto-2026-11-22.current-head.{json,png}
  L2-chatglm-auto-2026-11-22.current-head.{json,png}
  L2-yiyan-auto-2026-11-22.current-head.{json,png}
  L2-kimi-auto-2026-11-22.current-head.{json,png}
  L2-deepseek-auto-2026-11-22.current-head.{json,png}
```
