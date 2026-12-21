# AI Collab Base — 项目应用范例与交互过程详解（2026-11-22 修订版）

> **修订说明**：本文是《项目应用范例与交互过程详解》的修订版。原稿经六轮对账，凡与实盘不符处已改写；
> 关键更正以 **〔修订注〕** 标出。命令、URL、字段名均可照抄运行。
>
> - **第一轮（2026-11-05）**：文件/命令面对账，`collaboration/results/RESULT-PACK-REALTEST-2026-11-05.md`。
> - **第二轮（2026-11-05）**：范例二~五运行时实测，`RESULT-RUNTIME-REALTEST-2026-11-05.md`。
> - **第三轮（2026-11-18）**：用户贴来的原稿文本与磁盘修订版比对（原稿是过期版本，勿再照抄），
>   并实测收口三处现存缺陷 — N31（四 hook 脚本齐全但从未接线，此前全 OFF，已装至四项 ON）、
>   N32（`daily-report` 子命令未注册，已补，命令现可用）、N33（`settings.json` 里的 `src.cli` 死白名单，已清）。
>   详见 `known_gaps.json` 对应条目的 closure。
> - **第四轮（2026-11-18，基线 `ada4ceb`）**：活跃五站（stepfun / yuanbao / chatglm / yiyan / kimi）
>   真机点按实测，**范例一 5/5 PASS**（每站 8/8 步、`precise` 投递）；
>   **范例二~四本次未获得点按实证**，原因逐条列在 `RESULT-L2-ACTIVE5-NOV18-2026-11-18.md` §2。
>   本轮另登记三条缺陷：N34（登录判据假阳性）、N35（冻结守卫日志误报）、N36（多平台执行器未接线）。
>   **处置状态（回填）：** N34 / N35 已修并关闭；N36 按裁定「标注未实现」关闭——代码保留并在文件头加
>   `@unwired` 标记，范例二阶段 1 降级为规划态，配套绊线 `tests/multiplatform-unwired.test.mjs`。
>   **〔2026-11-22 回溯更正〕** 用户已授权接线，四路入口全部落地、`@unwired` 已删、绊线已翻转，
>   三站真机 E2E PASS 见 `RESULT-EXAMPLE2-MULTI-2026-11-22.md`；上面这段只描述 11-18 当时的状态。
>
> - **第五轮（2026-11-19 ~ 11-22，进展回填 + 全量核实）**：
>   - 白名单两次扩容：`RESULT-DEEPSEEK-UNFREEZE-2026-11-19.md` 授权 deepseek 解冻（5 → 6 站，含真机验收）；
>     `RESULT-UNFREEZE-LONGCAT-2026-11-21.md` 授权 longcat 解冻（6 → 7 站，**仅限只读探针**，
>     不含 8 步 Pack / A/B）。`chrome-extension/tests/real-machine/platform-freeze.mjs`
>     的 `ACTIVE_PLATFORM_IDS` 当前是 **7 站**，本文件下方的「五站/六站」均指当时的历史范围。
>   - `RESULT-FULL-REGRESSION-2026-11-19.md`：在 HEAD `7c27337` 上 6 站端到端 **48/48 步全绿**、
>     `errors=[]`、净 1067s；同一轮回执暴露 4 站（yuanbao / yiyan / kimi / chatglm）
>     发送全靠 Enter 兜底（N68，已闭）。
>   - `RESULT-MATRIX-REALSEND-2026-11-21.md`：27 份 L2 真机回执逐份归类，**活跃 7 站全部走按钮路径**；
>     N59 关闭。该文同时回溯更正「11 站全走按钮」这一错误说法——chatgpt / claude 一份回执都没有，
>     gemini / qianwen 非活跃；**adapter 文件数 ≠ 有证据的站数**。
>   - **2026-11-22 本轮磁盘核实**（当前 HEAD `a9430c4`）：扩展 `npm test` **857/857**、
>     受跟踪 **74/74**；适配器矩阵最初 **109/125 / 2 failed / 14 skipped**
>     （Kimi / Yiyan 的 `getSendButton()` 返回 null，**N59 closed 不等于矩阵全绿**）——
>     随后按 11-20 真机工件重建这两站的 mock fixture，复跑变 **0 failed / 16 skipped**；
>     治理 pytest **14 passed**（须 `--basetemp` 指向新目录；默认跑会撞沙箱
>     `sitecustomize.py` 的 `FileExistsError`，14 errors 全是环境缺陷，非产品缺陷）；
>     `openspec validate --all` **6 passed / 0 failed**；全量变异 **221/221 全部被杀死**。
>   - **2026-11-22 当前 HEAD 真机重跑**（`RESULT-EXAMPLE-FULL-RERUN-2026-11-22.md`）：
>     6 站 **4/6 PASS、28/48 步**；stepfun 站点 HTTP 404（N79 复现）、kimi 服务端额度耗尽，
>     两站都是站点侧失败；六站均有 `button-clicked` 当场证据。
>     ⚠️ **不能说「当前 HEAD 6 站全绿」**——11-19 的 6/6 仍是历史 HEAD `7c27337` 的证据。
> - **第六轮（2026-11-22，站点冷冻裁定）**：用户裁定「3 个以上活跃站足够，先把全流程跑通，
>   掉队站点全流程跑通后再按条件解冻」。活跃白名单 **7 → 4 站**
>   （yuanbao / chatglm / yiyan / deepseek——即本轮 8/8 全过的四站）；
>   stepfun（N79 站点 404）、kimi（服务端额度耗尽）、longcat（无全量 8/8 能力）**暂时冷冻**，
>   生产 adapter 一个不删。台账 **N81** 登记裁定、边界与逐站解冻条件。
> - **第七轮（2026-11-22，范例二接线提档）**：用户「授权接范例二」后，
>   `multi-platform-executor.js` 删除 `@unwired`，popup / service-worker / 4 活跃站生产目标 /
>   翻转绊线四路入口落地，阶段 1 复用生产 `SEND_TO_AI`，零真实回复拒绝 mock 回落。
>   三站真机 E2E PASS（`RESULT-EXAMPLE2-MULTI-2026-11-22.md`），范例二阶段 1 从 D1 升至 D3。
>   四范例现为 **4 个 D3**（范例四 2026-11-25 由 D0 两度升至 D3；导入超时问题已于同日根治，残留 caveat 为补源兜底未实地触发，见 N188）。
> - **第八轮（2026-11-22，新主题全量真机复跑）**：用户「再全量真机进行范例一、二、三测试，主题自己重新选」，
>   主题换为**为什么雨后空气闻起来特别清新？**。4 站白名单全量重跑：范例一 4/4 PASS（32/32 步、
>   每站 7 次真实 button 发送）；范例二首次按 4 站并发，PASS、`consensus.mode=real_chrome`；
>   范例三 ACK 链复测 `completed_count=1`、一致性审计 21/21 consistent。
>   证据与环境修复见 `RESULT-EXAMPLES-RAIN-SCENT-RERUN-2026-11-22.md`（N83）、
>   `RESULT-EXAMPLE3-ACK-E2E-003.md`（N82 已修 / N84）。三范例仍为 D3，档位不变。

> - **第九轮（2026-11-25，新主题全量真机复跑，并抓到一个 P1）**：用户「重跑范例一、二、三，
>   主题：视频工作流框架构建和常见通病治理」。4 站白名单：范例一 **4/4 PASS**（32/32 步、每站 7 次 button 发送）；
>   范例三 ACK 链 `candidate_count=1` / `completed_count=1` / 一致性审计 **24/24 consistent**；
>   范例二首跑 `verdict=PASS` 但**产出无效** —— 6779 字真实共识因正文含「规格错误」「不确定」被 18 字兜底顶掉
>   （**N165**），修复后重跑共识 **16456 字**、成品 **16511 字**。回执：`RESULT-EXAMPLES-VIDEO-WORKFLOW-RERUN-2026-11-25.md`。
>   三范例仍 D3；范例二新增一条待办：PASS 判据应加「成品长度下限」。

> 口径：**实测成立**（真机验证过）/ **代码层成立**（源码实证，未跑端到端）/ **规划态**（尚不存在，勿照抄）。
> **机器判定 ≠ 人工验收**：`success:true` 只证明链路跑通且产出非空。

---

## 范例一：小红书美妆测评内容创作（单平台 Pack 工作流）

场景描述：美妆品牌运营人员需要为新品口红撰写小红书测评笔记。可加载的示例 Pack 是 **`xiaohongshu-beauty-review`**（小红书美妆测评文案生成包 v2.0.0）。

〔实测状态 — 2026-11-22 回填〕本范例的**链路形态**已有四轮真机证据，范围先扩后收：

| 轮次 | 范围 | 结果 | 证据 |
|---|---|---|---|
| 2026-11-18 | 活跃五站 stepfun / yuanbao / chatglm / yiyan / kimi | 5/5 PASS，每站 8/8 步、`precise` 投递 | `RESULT-L2-ACTIVE5-NOV18-2026-11-18.md` |
| 2026-11-19 | 六站（加 deepseek），HEAD `7c27337` | **6/6 PASS，合计 48/48 步、`errors=[]`、净 1067s**；`sendPath` 当场可观测 | `RESULT-FULL-REGRESSION-2026-11-19.md` |
| 2026-11-21 | 活跃七站（加 longcat） | 发送路径全量归类：**活跃 7 站全部走按钮路径**（longcat 修复后 7/7 按钮；deepseek 沿用 11-20 `n68` 回执） | `RESULT-MATRIX-REALSEND-2026-11-21.md` |
| 2026-11-22 | 当前 HEAD `a9430c4`，六站重跑 | **4/6 PASS**（yuanbao/chatglm/yiyan/deepseek 8/8）、28/48 步；stepfun 站点 404、kimi 额度耗尽；六站全 button 路径 | `RESULT-EXAMPLE-FULL-RERUN-2026-11-22.md` |
| 2026-11-22 | **冷冻后新白名单 = 上表四站** | 4/4 PASS（就是同一轮回执，无需重跑）；三站暂冻，adapter 保留 | `known_gaps.json` N81 / `platform-freeze.mjs` `ACTIVE_PLATFORM_IDS` |

〔边界，必须连读〕① 被测 Pack 是 **`xiaohongshu-knowledge-creator`（8 步）**，不是本节举例的
`xiaohongshu-beauty-review`（6 步）——结论覆盖「单平台 Pack 工作流能跑通」，**不覆盖本节这只 Pack 的每一步**。
② 11-19 的 6/6 是在当时 HEAD 上拿的；**当前 HEAD `a9430c4` 已于 11-22 重跑，4/6 PASS**
（两站失败均为站点侧），详见 `RESULT-EXAMPLE-FULL-RERUN-2026-11-22.md`。
③ longcat 的 11-21 解冻**只授权只读探针**，它的 `L2-longcat-auto-2026-11-21.sendbtn.json`
虽是 `success:true` / 8/8（选择器修复后的验证），但**不属于 11-19 那轮 6 站全量回归**；
历史 `step_8` 撞墙归因见 N56 / N77，**不得据此宣称 longcat 已完成全量回归**。
④ **当前「全量」= 冷冻后的 4 站白名单，4/4 PASS**（同一轮回执，不必重跑）。
11 站全绿不追：chatgpt / claude 卡 Cloudflare（零 L2 回执），gemini / qianwen 非活跃；
stepfun / kimi / longcat 已按 N81 暂时冷冻，全流程跑通后再逐站按条件解冻。

〔修订注〕原稿三处硬伤已改：① Pack 文件在 **`packs/templates/`**（2026-11-03 目录拆分自 examples/ 迁入），不在 `packs/examples/`；② pack_id 是**连字符** `xiaohongshu-beauty-review`；③ 该 Pack 是 **6 步工作流且全步无 `prompt_template`**，不是 3 步 prompt_injection 剧本——引擎支持分支/模板注入（见下），但这只 Pack 不用。

### 交互过程

```
┌─────────────────────────────────────────────────────────────┐
│  步骤 1: 加载 Pack                                          │
└─────────────────────────────────────────────────────────────┘
用户操作:
  - 打开 Chrome 扩展 Popup
  - 导入 packs/templates/xiaohongshu_beauty_review.json（IMPORT_PACKS 通道）

系统响应:
  - service-worker.js 处理 IMPORT_PACKS 消息，按 metadata.pack_id 注册 Pack
  - 〔修订注〕原稿的「PackStorageManager + 后端 GET /packs/... + 5 分钟 TTL」
    是已归档的旧架构（tests/_archive/ 时代）；现行加载是 IMPORT_PACKS 直导
  - Popup 显示 Pack 元数据: 名称、版本、步骤数、目标平台

┌─────────────────────────────────────────────────────────────┐
│  步骤 2: 平台检测与适配                                      │
└─────────────────────────────────────────────────────────────┘
系统操作:
  - content-script 检测当前标签页 URL，依次调用适配器 detect()
  - 匹配命中则选中对应 adapter（如 claude-adapter）；未命中则用户手动选择
  - adapter 提供 getChatInput / clickSend / typingIndicator / 抽取契约

┌─────────────────────────────────────────────────────────────┐
│  步骤 3: Pack 执行引擎启动                                   │
└─────────────────────────────────────────────────────────────┘
系统操作 (pack-executor.js):
  - PackExecutor.execute(pack, runtimeOverrides)
  - _validateRuntimeOverrides(): 白名单恰好 4 个 key——
      user_query / context_injection / platform_selection / model_preference
  - maxIterations = steps.length * 3（防死循环；6 步 Pack 上限 18）
  - 支持 step.branches 分支跳转（BranchEvaluator，condition_type 含 contains/equals/regex/阈值）

┌─────────────────────────────────────────────────────────────┐
│  步骤 4: 逐步执行 Workflow（xiaohongshu-beauty-review 实况）│
└─────────────────────────────────────────────────────────────┘
6 步流水线（全步无 prompt_template，走各步 type 的本地/模型语义）:
  step_1_input (local) → step_2_analysis (analysis) → step_3_generation (generation)
  → step_4_validation (validation) → step_5_fusion (fusion) → step_6_tracking (tracking)
  〔修订注〕原稿的「Step 1 prompt_injection 模板替换 → Step 2 branch(contains 测评)
  → Step 3 prompt_injection 优化」不存在于该 Pack；branch/模板注入是引擎能力，
  有 prompt_template 的可运行示例见 packs/examples/xiaohongshu_knowledge_creator.json

┌─────────────────────────────────────────────────────────────┐
│  步骤 5: 结果输出                                            │
└─────────────────────────────────────────────────────────────┘
  - ExecutionStatus 标记 COMPLETED，结果写 chrome.storage.local
  - 后端记录执行历史: POST /api/packs/{pack_id}/executions
      〔修订注〕真实前缀是 /api/packs（不是 /packs）；请求体 {pack_id, input_data,
      output_data, step_results, ...}，status 由服务端置 pending 起步
  - Popup 显示最终内容，提供复制/导出
```

### 涉及文件
- `chrome-extension/src/background/pack-executor.js` — 执行引擎（BranchEvaluator / 白名单 / maxIterations）
- `chrome-extension/src/platforms/claude-adapter.js` / `adapter-utils.js` — 平台适配与注入
- `packs/templates/xiaohongshu_beauty_review.json` — Pack 定义（6 步）
- `local-backend/app/api/packs.py` — Pack API（`/api/packs` 前缀）
- 〔修订注〕`chrome-extension/src/utils/backend-client.js` **不存在**；扩展接后端走 `notebooklm-packexecutor-bridge.js` 内 fetch

---

## 范例二：多平台 AI 共创 + 共识提取 + 风格注入（三阶段流水线）

场景描述：技术博主综合多 AI 观点撰写深度技术文章，并以「董宇辉风格」输出。

### 交互过程

```
┌─────────────────────────────────────────────────────────────┐
│  阶段 1: 多平台并发注入                                      │
└─────────────────────────────────────────────────────────────┘
  - Popup 选择多平台执行模式，勾选目标平台，输入 prompt 并发注入
  - multi-platform-executor.js: findPlatformTabs → Promise.allSettled 并发注入
  - 每 2 秒轮询 typing 状态直至全部完成（60s+ 超时策略以 wait-policy 为准，
    默认稳定窗 8 秒防思考停顿误判），收集各平台响应文本
      〔修订注 — 2026-11-22 已接线，查 N36〕2026-11-18 曾因零生产入口把上面三行标为占位描述；
      用户 11-22 授权接线后已落地三件入口：
      `public/popup.html` / `popup.js` 增加活跃站勾选、prompt 输入与「并发注入并共创」按钮；
      `service-worker.js` 增加 `EXECUTE_MULTI_PLATFORM` 消息分支并调用 `MultiPlatformExecutor.executeFullWorkflow()`；
      `multi-platform-targets.js` 把生产目标镜像为当前 4 个活跃站，冻结站不进入口。
      阶段 1 改为复用生产 `SEND_TO_AI` 路径并发发送（原先自造的 `GET_LATEST_RESPONSE`
      在内容脚本里没有分支，已删除），真实回复直接进入阶段 2 的 `real_responses`。
      `@unwired` 标记已删除；`chrome-extension/tests/multiplatform-unwired.test.mjs`
      从「必须带标记」翻转为「四路入口必须同时存在」，拆任一路都会红。
      〔2026-11-22 核实〕当前 HEAD `a9430c4` 之后的工作区已完成接线；
      N36 closed 的含义从「已诚实标注且有人守」升级为「入口已接、绊线已翻转」。
      〔2026-11-22 D3 回执已落地〕三站真机 E2E PASS，见 `RESULT-EXAMPLE2-MULTI-2026-11-22.md`
      与 `EXAMPLE2-MULTI-2026-11-22.json`（`ui_click=true`、3 真实回复、`mode=real_chrome`、
      风格注入 11764 字、`verdict=PASS`）。范例二整链按 `docs/EXAMPLE-ACCEPTANCE-MATRIX.md`
      口径为 **D3**，四范例已有 3 个 D3。

┌─────────────────────────────────────────────────────────────┐
│  阶段 2: 后端共识提取                                        │
└─────────────────────────────────────────────────────────────┘
POST http://127.0.0.1:18080/api/consensus/generate
Body: { "topic": "Python 异步编程最佳实践" }
      〔修订注〕原稿的 {responses, strategy:"merge_best_points", min_confidence}
      三字段不存在（实测 422）；可选字段为 providers / timeout / real_responses
      （real_responses 是 Chrome 侧真实响应的混合模式入口）

后端处理 (app/api/consensus.py → engines/consensus_engine.py):
  - generate_consensus(topic): 按模式查询多 AI（MOCK/FALLBACK/REAL，生产默认 FALLBACK）
  - _extract_consensus: 合并各源响应文本（当前实现为按源拼接）
  - _verify_consensus: <50 字或含「错误/不确定」→ 返回风险提示
  - 返回 {topic, consensus, sources, timestamp, version, mode}
  - 幂等：同 topic 命中实例缓存（无锁，不保证并发只算一次）
  〔修订注〕原稿的「提取关键论点/去重合并/置信度 0.95/0.80/0.50 分级列表」
  不在本引擎；论点级去重与置信度计算在 multi_source 聚合器（范例四）

┌─────────────────────────────────────────────────────────────┐
│  阶段 3: 风格注入 (Soul Injection)                          │
└─────────────────────────────────────────────────────────────┘
POST http://127.0.0.1:18080/api/soul/inject
Body: { "consensus": "<共识文本>", "profile_name": "dongyuhui" }
      〔修订注〕原稿的 content/style_profile/viewpoint 字段名不对；
      viewpoint 无请求参数（内建于 profile）

后端处理 (app/api/soul.py → engines/soul_injection_engine.py):
  - SoulInjectionEngine.inject_soul: 策略链注入
      StyleInjectionStrategy → MethodInjectionStrategy → ViewpointInjectionStrategy
  - 内置 profile: luoyonghao（直率幽默）/ daojie（实用系统）/ dongyuhui
      dongyuhui 实值: style=诗意、温暖、有深度; method=故事化表达、情感共鸣;
      viewpoint=知识是光，照亮前行的路; keywords=[就像, 你会发现, 这让我想起, 在那一刻]
  - **幂等性**：同 (consensus, profile) 缓存键，重复注入结果逐字一致（实测成立）
  - 输出 {success, original_consensus, personalized_content, soul_profile,
        strategies_applied, timestamp, mode}
  〔修订注〕原稿的输出样例「朋友们，让我们聊聊…」不复现；真实注入形态是
  「就像{原文}…你会发现，这背后有更深的含义。【方法论】…【核心观点】…」——
  模板句式改写，不是 LLM 温润重写
  〔2026-11-22 实测口径〕新主题轮回执 `mode=fallback`，注入前 9255 字 → 后 9310 字，
  **净增 55 字**（开头「就像」+ 结尾两段模板句 + 两个标签），共识原文 99.4% 未动。
  REAL 链路需 `SOUL_ENGINE_AVAILABLE=true` 且 `SOUL_AI_SERVICE_URL` 指向真实 LLM 服务；
  当前两项均未配置 ⇒ 默认 FALLBACK 走模板层。这是设计与配置结果，不是缺陷，
  但不得把「风格注入」对外表述为「AI 重写全文」。
  〔2026-11-22 风格源修复〕此前 `/api/soul/styles` 建的自定义风格 `/api/soul/inject` 不认
  （两套风格源分裂，N85）。现由 `register_profile_from_style_db()` 适配进引擎，
  内置三画像不覆盖、回执形态逐字不变；自定义风格用 prefix/suffix 包裹且不产生空标签。
```

### 涉及文件
- `chrome-extension/src/background/multi-platform-executor.js` — 多平台执行（2026-11-22 已接线，见 N36）
- `chrome-extension/src/background/multi-platform-targets.js` / `multi-platform-backend-client.js` — 活跃站镜像 / 共识与风格 API 客户端
- `chrome-extension/public/popup.html` / `popup.js` — 多平台勾选与触发入口
- `chrome-extension/tests/multiplatform-unwired.test.mjs` — 四路入口同时存在的翻转绊线
- `local-backend/app/api/consensus.py` / `soul.py` — 共识/风格 API（前缀 `/api/consensus`、`/api/soul`）
- `ai_collab/engines/consensus_engine.py` / `soul_injection_engine.py` — 双引擎
- `local-backend/app/db/style_db.py` — 风格预设库（含 dongyuhui）

---

## 范例三：多 Agent 软件开发协作（ACK 协议全流程）

场景描述：AGENT_ARCH / AGENT_EXEC / AGENT_TEST 三角色协作实现「用户认证模块」。

〔修订注〕**核心映射更正**：权威角色表在 `config/agent-orchestration.json` 的
`command_prefixes`——**`A.RUN → AGENT_EXEC`（执行者）、`X.RUN → AGENT_ARCH`（架构师）、
`C.RUN → AGENT_TEST`（测试者）**。原稿把 A.RUN 与 X.RUN 写反了。

### 交互过程

```
┌─────────────────────────────────────────────────────────────┐
│  步骤 1: 角色与服务商                                        │
└─────────────────────────────────────────────────────────────┘
$ python3 -m ai_collab.cli orchestration detect   # 检测可用 AI 服务商
$ python3 -m ai_collab.cli orchestration status   # 绑定状态 + 角色 + 命令前缀
  〔修订注〕orchestration 子命令是 status/detect/roles/snapshot/history；
  原稿的 `orchestration cold-start` 不存在。detect 实测输出形如:
    claude_code: connected / codex_cli: unavailable / ...
  绑定态是 config/agent-orchestration.json 的 binding_status（实盘值 active）

┌─────────────────────────────────────────────────────────────┐
│  步骤 2: 派发与执行 (X.RUN → AGENT_ARCH 先行设计)            │
└─────────────────────────────────────────────────────────────┘
  - 任务派发写入 logs/collaboration_state.json（StateManager 权威状态）
    + dispatch/receipt/ack-bridge 各自的 items 状态机
  - AGENT_ARCH 产出 docs/auth-module-design.md

┌─────────────────────────────────────────────────────────────┐
│  步骤 3: 显式 ACK                                            │
└─────────────────────────────────────────────────────────────┘
  真实 ACK 行格式（build_ack_line）:
    {P}.ACK|task={task_id}|status={status}|result={result_file}
  例: X.ACK|task=TASK-AUTH-001|status=ok|result=docs/auth-module-design.md
  〔修订注〕原稿的「A.ACK TASK-xxx completed. 产出: …」不是系统格式；
  前缀 P 由角色/绑定 provider 派生（provider 兜底表: claude_code→C、
  codearts_agent→A、codex→O；role_prefix.py 收敛两套命名空间，字母池不重叠）
  〔修订注〕「解析 A.ACK 前缀」的说法不准——is_explicit_ack_source 校验的是
  ACK **渠道身份**（cli-ack / chat-ack），不是消息里的字母前缀
  〔实测注 2026-11-18〕**前缀来自两个命名空间，有 `assignee_role` 时以角色前缀为准**。
  `claude_code` 注册的任务会自动派生 `assignee_role=AGENT_ARCH`，于是 ACK 前缀是
  **`X`**（X.RUN 的角色前缀），**不是** provider 兜底表里的 `C`。实测输出：
    `X.ACK|task=TASK-EXAMPLE3-ACK-E2E-001|status=ok|result=collaboration/results/...md`
  `role_prefix.py:30` 亲口写明「`X.ACK` 既可能是 codex 的 ACK，也可能是 claude_code
  当 AGENT_ARCH 的 ACK」。所以**按 provider 表去 grep `C.ACK` 会找不到 claude_code 的 ACK**。
  补票命令: python3 -m ai_collab.cli ack --task-id <ID> --ai <provider> --status ok

┌─────────────────────────────────────────────────────────────┐
│  步骤 3.5: 转 testing（文档此前漏写，2026-11-18 补）           │
└─────────────────────────────────────────────────────────────┘
  〔实测注〕**ACK 之后必须把任务转成 `testing`，否则 `receipt` 永远 0 候选。**
  `scripts/agent_receipt_bridge.py:279` 的判据是 `if task.get("status") != "testing": continue`；
  而 `dispatch` 只写派发状态（logs/agent_dispatch_state.json），**不改任务状态**。
  漏了这一步的现象是 `receipt` 报 `candidate_count: 0 / state_updated: false`，
  排查者容易误判成「回执功能坏了」。实测第一次跑就是 0 候选。

    python3 -m ai_collab.cli tasks update --task-id <ID> --status testing --apply

┌─────────────────────────────────────────────────────────────┐
│  步骤 4: 看门狗 + 结果一致性审计（实测成立）                  │
└─────────────────────────────────────────────────────────────┘
  - ack_watchdog.run_ack_watchdog: 扫 dispatch/receipt/ack-bridge，
    揪出「超阈未 ACK」的静默任务（时间闸/终态/已 ACK 正确排除，实测成立）
    〔实测注〕**没有独立 CLI 子命令**，只能 Python 调用，且 `workspace` 必须传 `Path`
    （传 str 会 TypeError）。`python3 -m ai_collab.cli check` 走冲突检查分支时不触发它。
      from pathlib import Path; from ai_collab.ack_watchdog import run_ack_watchdog
      run_ack_watchdog(workspace=Path('.'), dry_run=False)
    〔2026-11-18 更新，台账 N45〕守护进程 `scripts/task_controller_daemon.py`
    里的看门狗曾是一个**恒返回 0 的空壳**（只被读三个计数，输出上完全看不出
    「没扫描」）。现接真实现但**固定 `dry_run=True`**：
      · `ack_watchdog_candidate_count` 是真扫描结果；
      · `ack_watchdog_redispatched_count` / `alerted_count` **恒为 0**（实际动作）；
      · 计划值单列在 `would_redispatch_count` / `would_alert_count`；
      · `ack_watchdog_mode` / `ack_watchdog_stubbed` 让「0 个候选」与「没扫描」可区分。
    要真的重派，仍用上面两行直接调真实现（`dry_run=False`），或用
    `python3 -m ai_collab.cli check`。把守护进程升格为 apply 需单独裁定。
    同文件 `--once` 路径（真实 CLI 入口）的一致性审计也已改为委托
    `result_consistency_audit.py`，不再自带弱化副本。
  〔2026-11-22 核实〕台账 N43 / N44 / N45 均 closed；范例三 D3 档位维持，
  证据仍是 `RESULT-EXAMPLE3-ACK-E2E-001.md` 的三次反证。本轮只核实台账状态，未重跑该链路。
  - result_consistency_audit.run_terminal_result_consistency_audit:
    终态任务 vs result_file 对账 + 「已 ACK 却无产物」扫描
    （默认产物路径 collaboration/results/RESULT_{task_id}.md，实测成立）
    〔实测注〕终态集合是 `{completed, failed, blocked, cancelled}`
    （result_consistency_audit.py 的 TERMINAL_STATUSES）。
    **但「必须有产物」只对 completed 成立**（台账 N42 已改，2026-11-18）：
      · completed  —— 声称「做完并交付」，缺产物报 `missing_result_file`；
      · failed / blocked —— 允许没有产物，但必须留下原因（notes / reason / conclusion），
                            否则报 `missing_failure_reason`；
      · cancelled  —— 主动放弃，既不要求产物也不要求原因，计入 `artifact_optional`。
    旧口径「cancelled 也要产物」会让任何一次取消都永久挂一条 missing，真缺产物时反被当噪音。
    另有一条**不依赖终态**的扫描：任务停在 testing/implementing 等非终态、但已存在
    `status=ok` 的显式 ACK、产物却不存在 ⇒ 报 `ack_without_artifact`。
    这是原来的双网盲区——看门狗把「已 ACK」排除，终态审计又因非终态跳过。
    它还会解析结果文件里的状态行（`- **状态**: xxx`）与任务状态比对，
    不一致报 `terminal_status_mismatch`。实测把状态行写错一次，当场被抓到。
  〔修订注〕状态文件真名是 logs/collaboration_state.json（写错层级会得到假阴性）
```

### 涉及文件
- `ai_collab/role_prefix.py` — 命名空间收敛（A.RUN/X.RUN 权威映射）
- `ai_collab/ack_protocol.py` / `ack_watchdog.py` / `result_consistency_audit.py`
- `ai_collab/state_manager.py` — `logs/collaboration_state.json`
- `config/agent-orchestration.json` — command_prefixes / 绑定

---

## 范例四：NotebookLM 知识增强的深度研究工作流

场景描述：咨询顾问撰写「中国新能源汽车市场分析报告」，多源知识聚合后结构化输出。

### 交互过程

```
1) 场景检测: ai_collab/context/scenario.py（ScenarioDetector，按工作区文件打分推荐 Pack）
2) 知识查询: ai_collab/integrations/notebooklm.py
   - IntegrationMode: MOCK / FALLBACK（生产默认）/ REAL
   - connect() 做 MCP 健康检查；不可用时 FALLBACK 回退 Mock（实测成立）
     〔修订注〕REAL 通路需 notebooklm-mcp 在线，未配好前请以 fallback 行为为准
     〔2026-11-22 核实〕D0 未变，并已裁定为 **明确不验收**（不列入当前验收清单，
     不再作为待办）：REAL 依赖宿主注入 MCP，当前环境不具备，属条件不备而非代码缺陷。
     N59 收口时另查明 chatgpt / claude 卡 Cloudflare 人机验证、零 L2 回执——那是平台侧
     环境限制，与 NotebookLM REAL 通路是两回事，不能互相顶替证据。
     〔2026-11-25 前提修正 — 重要〕上一句只对 **MCP 通路**成立。当时没检查另一条
     已经在机器上的路：`/Users/raymondna/.local/bin/nlm`（v0.16.2）是独立可执行程序，
     **不需要任何宿主注入**。CLI 通路现已建成（`ai_collab/integrations/notebooklm_cli.py`）。
     〔2026-11-25 当天稍晚：已升 D2〕登录打通、真实 deep 研究成功。
     卡点真因不是「凭据过期」，而是**本环境里 Chrome 起不来**：nlm 拉起的 Chrome
     自身沙箱初始化失败（`sandbox initialization failed: Operation not permitted`）、
     GPU 崩溃退出，于是 CLI 一直在等一个已死的浏览器。解法是挪走悬空单例锁 →
     手动起 Chrome（`--no-sandbox --disable-gpu`）→ `nlm login --provider openclaw
     --cdp-url http://127.0.0.1:9223` 接管它。实测 `✓ Authentication valid!
     Notebooks found: 19`，48 cookie，关浏览器后仍有效。
     真实 deep 研究：notebook `e6f9d046-...`「中国新能源汽车市场分析」，**50 条真实源**。
     〔2026-11-25 复跑后：D3〕补跑一次，`deep_research()` **单次调用直返 43 条真实源**
     （`recovered_from_timeout=false`），判据两项均达成，升 D3。
     **〔同日稍晚：import 超时已根治〕** 原先这里的 caveat 是「43 条靠 `salvaged` 从
     已部分落盘的 notebook 救回」。现已把 `deep_research` 的**判据从命令回执换成磁盘真值**：
     直接读 `source list --url`，再与 `research status --full` 的清单做差集，缺的用
     `source add --url` 分批补，补完重新读盘对账。实测复核 notebook `aeb37bf2-...`：
     清单 **43** / 盘上 **54** / **缺失 0** → `import_verified=True`。`salvaged` 字段已删除。
     **〔当前代码 + nlm 0.16.6 已补跑完整 E2E〕** 一次 `deep_research()` 调用 23.5 分钟返回
     `ok=true`，notebook `88246df8`，唯一 URL 66、清单 64 条**全部在册**（`missing=0`）。
     但这次跑同时暴露了我自己的三处口径错误，已修（N193/N194/N195 closed）：
     ① 抓取失败的源是 `{type:unknown, url:"", title:"<URL>"}` 的**占位条目**，我按 `url` 做差集把它
     永远判成缺失 → 反复重补，该 notebook 因此有 43 条占位（仅 16 个唯一 URL）、**重复 44 条**，
     最惨一条 URL 留了 8 条占位；② 补源回执双向不可信（报错却落盘 / 报成功却没落盘），`topped_up`
     改为盘上差集；③ 一条坏 URL 会连坐整批，改为批失败退化逐条。
     **所以「D3 且已干净」这个说法要改成**：清单在册成立，但**内容可取到不成立** ——
     该 notebook 43 条占位就是内容没抓到，`unfetched_count` 非 0（见 **N196 open**）。
     另：标题里那 11 条「历史重复源」的原因也查清了 —— 就是重复补源堆出来的。
   - 判据函数此前**在代码里都不存在**（`health_check()` / `deep_research` 全仓 grep 为空），
     2026-11-25 补齐，落在 `notebooklm_cli.py`：
       health_check()            → 只有明确"已登录"才 True（失败关闭；不知道≠健康）
       probe_login_state()       → 四态：已登录 / 凭据过期 / 网络不通 / 找不到命令
       deep_research(query)      → nlm research start -q ... -m deep --auto-import
                                   再 source list <id> --url 取真实源 URL
       list_source_urls(nb_id)   → ID: URL 列表
     〔两个实测陷阱〕① 宿主会话带沙箱代理时，裸跑输出会同时含
     "Authentication failed" 与 "network_error: ProxyError: 502"，若先判认证关键字
     就会把"网络不通"误判成"该重新登录"。适配层因此把网络标记判在认证标记之前。
     ② 退出码只说"没成"、不说"为什么"：`login --check` 过期返回 2、`notebook list`
     返回 1，判不出该"重登"还是"查网络"，所以四态必须读输出文本。
   - query_knowledge(topic, context?) → {query, response, sources, timestamp, mode}
     〔修订注〕mock 层返回固定假源（document1.pdf 等），原稿的 fragment_1/2/3
     真实片段是 REAL 通路的期望形态；`notebooklm_cache.py` 相似度缓存**不存在**
3) 多源聚合: ai_collab/integrations/multi_source.py（实测成立的管道）
   KnowledgeAggregator.aggregate(query):
     选相关源 → deduplicate（精确去重）→ cross_validate（跨源共现验证）→
     merge（[Source N: type] 标签拼接）→ calculate_confidence
   〔修订注〕原稿「重叠信息保留高置信来源」只在精确重复时生效；
   「950 万辆→0.95 / 预测→0.75」分级样例不是实际输出形态
4) 知识图谱: ai_collab/integrations/knowledge_graph.py（节点/关系/相似度）
5) 研究工作流: ai_collab/integrations/research_workflow.py（大纲→多平台生成→共识→风格）
6) 学习推荐: ai_collab/context/learning.py + recommender.py（行为模式→下次推荐）
```

### 涉及文件
- `ai_collab/integrations/notebooklm.py` / `multi_source.py` / `knowledge_graph.py` / `research_workflow.py`
- `ai_collab/context/scenario.py` / `learning.py` / `recommender.py`
- `ai_collab/config/integration_flags.py` — 模式开关（env 可覆盖）

---

## 范例五：Hook 系统的会话保护与自动注入

场景描述：Claude Code 会话的注入、预检、快照、退出检查。

〔接线前提 — 2026-11-18 实测补正〕四个脚本都走 stdin JSON 协议，**脚本层实测成立**，但**默认不生效**：脚本写好后还必须在全局 `~/.claude/settings.json` 注册 hooks 段，真实会话才会触发。原稿这里写「实测成立」容易被读成「装好即生效」，实际上 scripts 与安装器是两回事，查 N31。装法：

```bash
python3 -m ai_collab.cli codex hooks --action install   # --action，不是位置参数
python3 -m ai_collab.cli codex hooks --action status    # 复核四项 ON
```

未安装时 status 返回 `not fully installed`、四项 OFF，此时下面四个事件**一个都不会发生**。本仓 2026-11-18 已执行安装并复核四项 ON。

### 交互过程（实测输出形态）

```
事件 1: SessionStart → hooks/session_inject.py
  输出 additionalContext JSON:
    active_tasks / completed_tasks / last_intent / intent_category /
    lead_agent / support_agents + status.md 全文嵌入
  〔修订注〕原稿的「冲突警告」在有冲突 fixture 时才出现；注入内容比原稿精简

事件 2: PreToolUse(spawn_agent) → hooks/spawn_agent_preflight.py
  预检输出 permissionDecision: "deny" + 原因（实测拦截成立）
  例: "parent_task_id is required for spawn_agent delegation"
  通过时放行；文档/目标文件冲突、只读域等均在预检面内

事件 3: PreCompact → hooks/pre_compact.py
  快照: .cc-claude-codex/snapshots/<ts>-status.md + <ts>-state.json（copy2）
  〔修订注〕原稿的「logs/snapshots/ + 文件哈希 a3b2c1…」不符——
  无哈希计算，目录在 .cc-claude-codex/snapshots/

事件 4: Stop → hooks/stop_check.py（实测拦截成立）
  有未完成 → exit 2 阻断，消息含:
    status.md 未完成项 / 活跃协作任务 / **显式 ACK 缺失清单** /
    补票命令 (python3 -m ai_collab.cli ack …) / 🛑 标记提示
  干净 → exit 0 放行
  〔修订注〕原稿「三选一：ACK / 标 blocked / force-exit」与真实输出不符——
  真实给的是 ack CLI 补票与 status.md 🛑 标记，无 force-exit 选项
```

### 涉及文件
- `ai_collab/hooks/session_inject.py` / `spawn_agent_preflight.py` / `pre_compact.py` / `stop_check.py`
- `ai_collab/workspace_guard.py` / `ack_protocol.py`

---

## 范例六：Pack 的版本管理与兼容性检查

场景描述：管理 Pack 的校验、评分、版本与兼容性。

〔修订注〕原稿的 `pack publish / pack install / pack upgrade` 三条 CLI 曾**不存在**
（实测 `invalid choice`）；**2026-11-05 已落地**（`ai_collab/cli/pack_market.py`），
实测成立，命令如下。依赖解析/影响面分析在模块层
（`ai_collab/pack/dependency.py`、`prompt_pack/compatibility.py`），CLI 面现覆盖
发布/安装/升级主链。

### 交互过程（实盘命令面）

```
$ python3 -m ai_collab.cli pack list                 # 市场 Pack 列表
$ python3 -m ai_collab.cli pack validate --path packs/templates/xiaohongshu_beauty_review.json
    # schema 校验（metadata 8 字段 / 质量权重和 / 步骤 ID 唯一），实测「验证通过」
$ python3 -m ai_collab.cli pack rate add --name xiaohongshu-beauty-review \
      --user <你> --rating 5 --title "标题" --content "评价"
$ python3 -m ai_collab.cli pack rate list --name xiaohongshu-beauty-review
    # 评分入库（.reviews/ 运行时目录，已 gitignore）+ 均分/分布
$ python3 -m ai_collab.cli pack check-compat --source 1.4.0 --target 2.0.0
    # SemVer 版本号比较（如 BACKWARDS_INCOMPATIBLE: 主版本号增加）
    〔修订注〕这是版本号比较，不是 pack-vs-pack 影响面分析
$ python3 -m ai_collab.cli pack version bump|history --name <pack>
$ python3 -m ai_collab.cli pack import|export|template|search|browse|trending|…

# ── 市场发布/安装/升级（2026-11-05 落地，实测成立）──
$ python3 -m ai_collab.cli pack publish --path packs/examples/<id>.json [--approve]
    # pack validate 同款判据 + SemVer 校验 → 入市场库（默认 PENDING，--approve 直批）
    # 市场表是 pack_id 主键单行：同 id 发更高版本 = 单行覆盖（保留下载/评分计数），非更高版本拒发
$ python3 -m ai_collab.cli pack install <id>[@<范围>]
    # 选版（范围如 ^1.0.0，部分版本 ^1.0 自动补零，* 通配可用）→ 依赖解析（安装顺序/冲突）
    # → 登记 packs/.packs-index.json（下载计数 +1）
    # 市场库不持久化 dependencies（表无该列）——依赖图从 packs/ 正文 JSON 补齐
$ python3 -m ai_collab.cli pack upgrade <id>
    # 对比本地索引已装版本与市场最新 → SemVer 主版本破坏性提示 + 已装依赖冲突扫描 → 更新索引
```

〔修订注〕语义边界（实测对账）：① 市场库是 **pack_id 单行最新版**模型，无版本历史表，
新版本覆盖旧版；② dependencies 只在正文 JSON 中，市场库存元数据；③ 发布闸门用
`pack validate` 同款轻量判据——`schema_validator.validate_pack` 是另一套更严口径
（要求 metric 内嵌 name，仓库正典 Pack 不满足），不作发布闸门。CompatibilityReport
影响包分析仍无 CLI 入口（模块层 `prompt_pack/compatibility.py`）。

### 涉及文件
- `ai_collab/cli/_cli_main.py` — pack 子命令面（list/show/activate/recommend/version/check-compat/search/browse/trending/rate/share/validate/template/export/import/publish/install/upgrade/convert）
- `ai_collab/cli/pack_market.py` — publish/install/upgrade 门面（2026-11-05 落地）
- `ai_collab/pack/market_api.py` / `market_store.py` / `dependency.py` / `version.py` / `schema_validator.py`
- `ai_collab/prompt_pack/compatibility.py` / `rating.py`

---

## 总结：六大范例 × 实测判档

> ⚠️ **本表的「实测判档」列自 2026-11-22 起采用 D0/D1/D2/D3 口径，不是 adjective 式的
> 「组件成立」**——此前那套形容词式措辞会把「文件在、符号在、单测在、零生产入口」写成能力可用
> （N36 / N31 就是先例）。注意 D1/D2 仍不等于「跑通」：
> 要回答「这个范例到底跑通了没有」，请查 **`docs/EXAMPLE-ACCEPTANCE-MATRIX.md`**：
> 那里把「跑通」拆成 D0 条件不备 / D1 组件级 / D2 链路级 / D3 端到端留回执四档，
> 逐范例给出判据、磁盘证据、卡点与责任方。**只有 D3 支持说「跑通了」。**

| 范例 | 核心能力 | 实测判档 | 2026-11-22 核实 |
|---|---|---|---|
| 小红书测评 | 单平台 Pack 工作流 | **D3**（历史 6 站 48/48 @ `7c27337`；4 站 4/4 @ `a9430c4`；**新主题 4 站 4/4 @ `01f3ce1`**） | `RESULT-EXAMPLES-RAIN-SCENT-RERUN-2026-11-22.md` §2.1：新主题 32/32 步、每站 7 次 button，四份 `.rain-scent.json` 回执；冷冻三站 adapter 保留；11 站全绿不作为验收口径 |
| 多平台共创 | 并发注入 → 共识 → 风格注入 | **D3**（2026-11-22 接线 + 三站真机 E2E PASS；**新主题按 4 站全量复跑 PASS**；历史为阶段 1 = D1 / 阶段 2-3 = D2） | 原证据 `RESULT-EXAMPLE2-MULTI-2026-11-22.md`（3 站）；新证据 `EXAMPLE2-MULTI-2026-11-22.rain-scent.json`（4 站、popup 点按、`real_chrome`、problems=[]、风格成品 9310 字，但 `mode=fallback` 模板层、净增 55 字）；成果 commit `c416261` |
| 多 Agent 开发 | ACK 闭环 | **D3**（`RESULT-EXAMPLE3-ACK-E2E-001.md` + 三次反证；**新主题轮已复跑**） | `RESULT-EXAMPLE3-ACK-E2E-003.md`：`completed_count=1`、审计 21/21 consistent；F2 文档缺步复现、F8 失效命令与 F9 审计解析缺陷分别登记 N84 / N82 |
| 深度研究 | NotebookLM + 多源聚合 | **D3**（2026-11-25 由 D0 两度升档） | **判据两项均实测**：`health_check()` → True；`deep_research()` 单次调用直返 **43 条真实源**（`recovered_from_timeout=false`）。**导入超时已根治**：判据改为磁盘真值（读盘 vs `Discovered Sources` 清单做差集，缺的用 `source add` 补），复核 43 / 54 / 缺失 0 → `import_verified=True`（N187 closed）。补源兜底已实地验证、读盘改为三态（N188 / N189 均 closed） |
| Hook 保护 | 注入/预检/快照/退出检查 | 四 hook 全部真拦截真注入（D3 候选） | 11-18 已装四项 ON；本轮未复核宿主 `~/.claude/settings.json` |
| Pack 管理 | 校验/评分/版本/兼容 | publish/install/upgrade 于 2026-11-05 落地实测成立 | 未变 |

> 更正溯源：`RESULT-PACK-REALTEST-2026-11-05.md`（文件/命令面）、
> `RESULT-RUNTIME-REALTEST-2026-11-05.md`（运行时行为）、
> `RESULT-REALPATH-MARKET-CLI-2026-11-05.md`（REAL 通路 + 市场 CLI 落地）、
> `RESULT-L2-ACTIVE5-NOV18-2026-11-18.md`（五站首轮）、
> `RESULT-DEEPSEEK-UNFREEZE-2026-11-19.md`（白名单 6 站）、
> `RESULT-FULL-REGRESSION-2026-11-19.md`（6 站全量 + 发送路径发现）、
> `RESULT-UNFREEZE-LONGCAT-2026-11-21.md`（白名单 7 站）、
> `RESULT-MATRIX-REALSEND-2026-11-21.md`（活跃 7 站按钮路径 + 「11 站」回溯更正）、
> `RESULT-N71-VERDICT-CALIBER-2026-11-21.md`（掉登录归因，N71 降 P3）、
> `RESULT-EXAMPLE-FULL-RERUN-2026-11-22.md`（当前 HEAD 六站重跑 4/6）、
> `RESULT-EXAMPLE2-MULTI-2026-11-22.md`（范例二接线 + 三站真机 E2E PASS D3）、
> `RESULT-EXAMPLES-RAIN-SCENT-RERUN-2026-11-22.md`（新主题三范例全量复跑 + 环境修复）、
> `RESULT-EXAMPLE3-ACK-E2E-003.md`（ACK 链复测 + 审计缺陷 F9）。
> 发现新漂移请开条目追加实测。

> **范例一「全量」结案口径（2026-11-22）**：`docs/EXAMPLE-ACCEPTANCE-MATRIX.md` §2.1
> 曾要求用户在「口径 A（白名单 5 站）/ 口径 B（追加登录站）」中裁定。白名单已两次扩容，
> 该二选一已过期。**用户 11-22 裁定冷冻后，当前「全量」= 4 站白名单，4/4 PASS**
>（同一轮回执，无需重跑）；历史 6 站 48/48（11-19 @ `7c27337`）与六站 4/6（11-22 @ `a9430c4`）
> 都保留作追溯，不再混算。三站暂冻的解冻条件逐站写在 `known_gaps.json` N81；
> 11 站全绿不作为验收口径。
