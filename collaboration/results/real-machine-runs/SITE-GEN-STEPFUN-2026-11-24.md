# stepfun 生成能力恢复取证（N79）

> 探针：`chrome-extension/tests/real-machine/site-generation-probe.mjs`（本轮新建）
> 命令：`ALLOW_FROZEN=1 PLATFORM=stepfun TIMEOUT_S=90 node tests/real-machine/site-generation-probe.mjs`
> 回执：`collaboration/results/real-machine-runs/evidence/SITE-GEN-PROBE-2026-11-23.stepfun.json`
> 截图：`evidence/site-gen-2026-11-23.stepfun.{start,sent,end}.png`
> 授权：用户 2026-11-24 明确授权「单站只读探针」；`unfrozenBy=ALLOW_FROZEN=1` 已写入回执

## 0. 这条台账卡在哪

N79 的原话：「stepfun 服务端挂住：AI 永远停在『运行中…』（消息发出去了，但 32 秒内消息数恒定 2）」。

**我们侧早已修完**（2026-11-21）：新增 `generation-stuck-detector.js`，识别「正在准备资源」/「运行中…」，
措辞改成「站点侧生成卡住、消息已发出、重发无用」，归 `SITE_STUCK` **不重试**；
顺带删掉那句错误的兜底「请先登录」（它会诱发反复重登）。

剩下的一直是**站点侧**。而 stepfun 自 2026-11-22 起在**冷冻名单**里
（`ACTIVE_PLATFORM_IDS` 只保留 yuanbao / chatglm / yiyan / deepseek），
所以这条台账既不能结案也不能取证 —— 碰它本身就需要逐站授权。

## 1. 前置信号：站点回来了

```
GET https://chat.stepfun.com/   → 200  0.48s
GET https://api.stepfun.com/    → 404（正常，根路径无路由）
```

200 只能证明「网页能开」，不能证明「AI 能出字」—— 这正是需要探针的地方。

## 2. 探针设计：只发一条，只发一次

| 设计 | 理由 |
|---|---|
| **不装扩展** | 装了分不清「站点挂了」与「我们的注入把它弄挂了」 |
| **只发 1 条** | 连续发送会触发风控，把「站点故障」和「被风控」混成一团；脚本里没有循环发送的路径 |
| **最短 prompt**（「回答一个字：好」）| 越短越快，减少等待与超时假阴性 |
| **不碰登录态** | 未登录就如实记 `logged_out`、退出码 2，不让探针去登 |
| **单次运行即回冷冻** | 放行只对本次运行有效，白名单常量未改；唯一痕迹是回执里的 `unfrozenBy` |

判定是纯函数 `classify()`，六个分支，其中两条是刻意分开的：

- **「消息数没增加」≠「站点挂住」** —— 那是没提交，两回事；
- **「一直在出字但没收敛」仍算可用** —— 出字本身就是站点可用的证据，没收敛只是观测窗口短。

选择器镜像自 `src/platforms/stepfun-adapter.js`（adapter 依赖 `window`，node 里 import 会炸）。
镜像就会漂移，所以配了 9 条单测，其中一条直接比对 adapter 源码的首选项 —— 漂移即红。

## 3. 时间线（2026-11-24 06:29 本地）

```
22:29:00  登录判据: loggedIn=true（输入框可见 + 无登录提示 + 非认证路径 + 无登录弹窗）
22:29:01  已发送（方式: 按钮）
   t=3s   消息 2 条 · 末条 4 字 · tail「运行中…」      ← 就是 N79 里那个状态
   t=5s   消息 2 条 · 末条 4 字 · tail「运行中…」
   t=7s   消息 2 条 · 末条 8 字 · tail「已完成：5秒 好」  ← 5 秒就完成了
   t=9s…17s 恒定，收敛
```

回执字段：`messagesBefore=0 → messagesAfter=2`、`maxGrowth=8`、`settled=true`、`composerCleared=true`
⇒ `code=generation_ok`。

截图实证（`site-gen-...end.png`）：用户消息「回答一个字：好」，AI 回复「好」，
上方「已完成：5 秒」。**关键点：这次它同样经历了「运行中…」，只是这次 5 秒就出来了。**
—— 同一状态，两种结局，正是 N79 描述的现象在恢复后的样子。

## 4. 结论与边界

**结论：站点侧生成能力已恢复，N79 可以关。**

必须一起写下的边界，否则这个结论会被读得过宽：

- **一次采样**。只发了一条、只在一个时段、只有一次。不构成「稳定性证明」；
  若要更高置信度，需在多个时段各采若干次（本轮不做，成本与收益不匹配）。
- **不代表可以进白名单**。解冻是治理决定，要用户逐站重新裁定；
  本轮只证明「站点能用」，**白名单常量 `ACTIVE_PLATFORM_IDS` 一个字都没改**。
- **登录态只是「看起来有人登录了」**。`probeLogin` 的判据是「输入框可见 + 无登录提示 +
  非认证路径 + 无登录弹窗」，且回执里自己标了「未取到任何账号信号」。
  它不能证明账号没过期，只能证明**这一次发送成功了** —— 而这一次发送成功本身就够了。

## 5. 顺带产出的两样东西

1. **可复用的探针**。`SITE-GEN-PROBE-<date>.<platform>.json` 是回执契约，
   要再加站（比如将来 kimi 解冻）只需在 `PROBE_SELECTORS` 里补一条配置 + 过漂移测试。
2. **判据不许退化成「没红就是好」**。`classify()` 的六个分支有 9 条单测钉住，
   包括「未登录 → 退出码 2（无法判定）」，不许把「测不出来」记成「通过」。

---

## 验证结果

- 探针实跑：`generation_ok`，`messages 0→2`、`maxGrowth=8`、`settled=true`，退出码 0
- 截图三张（start / sent / end）与回执同目录，end 图肉眼可见「好 / 已完成：5 秒」
- 探针单测：**9/9 通过**（`tests/real-machine/site-generation-probe.test.mjs`）
- 漂移变异：把 adapter 的 `chatInput` 首选项改掉 ⇒ 立刻转红，还原后转绿
- `unfrozenBy=ALLOW_FROZEN=1` 已写入回执，仓库内白名单常量未改（`git diff` 可复核）

## 风险

- 单条消息的自动化发送本身可能被站点记为异常行为。本轮只发 1 条且为最简问题，
  未观察到验证码/滑块；**不要把这个探针做成批量或定时任务**。
- 探针打开的是真人持久 profile。若并发跑别的真机脚本会互相抹 cookie（N71）——
  已走 `launchGuardedContext` 的 profile 互斥，运行时也确实接管并清理了一次陈旧锁。
- 结论有时效性。站点再挂住时，N79 的现象会重现；届时重跑探针即可区分
  「站点又挂了」与「我们的发送路径坏了」。

## 回滚

探针是**新增文件**，不参与生产构建（`public/` 与 `src/` 都没动），回滚 = 删掉脚本与回执。
白名单常量自始至终未改，无需回滚。
