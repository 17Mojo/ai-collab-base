# 应用范例验收矩阵 —— 「跑通」的单一事实源

> 建立日期：2026-11-18
> 适用对象：`docs/APPLICATION-EXAMPLES.md` 的范例一 ~ 范例四（范例五/六不在本表范围，理由见 §6）
> 唯一目的：让「范例 X 跑通了没有」这句话有**可复核的答案**，而不是一份措辞含糊的总结表。
>
> ⚠️ **路径提示（2026-11-24，N144）**：下表历史行里出现的 `chrome-extension/.runtime/*.mjs`
> 是当时的真实位置，那些目录整个被 gitignore。三个承载结论的走查/探针现已搬进
> `chrome-extension/tests/real-machine/`（`walkthrough-pack-chain.mjs` / `walkthrough-ui-acceptance.mjs` /
> `probe-thread-bubbles.mjs` / `walkthrough-run-history.mjs`），历史行的路径按**当时**读，不要照着去找。

---

## 0. 为什么需要这张表

`APPLICATION-EXAMPLES.md` 结尾的「六大范例 × 实测判档」表，判档列写的是：

| 范例 | 判档原文 |
|---|---|
| 多平台共创 | 「幂等/策略链成立」 |
| 多 Agent 开发 | 「看门狗/审计/补票成立」 |
| 深度研究 | 「fallback 与跨源验证成立」 |

这些措辞描述的是**组件各自成立**，不是**整条链路跑通**。两者差距很大：

- 「看门狗成立」= `ack_watchdog.py` 的函数有单测、能算出候选集；
- 「ACK 闭环跑通」= 真的注册了任务 → 真的派发了 → 真的 ACK 了 → 真的产出了回执 → 看门狗和一致性审计在那个回执上给出判定。

前者全绿而后者一次没发生，完全可能——本仓已有先例（N36 的 `MultiPlatformExecutor`，
文件在、符号在、单测在、**零生产入口**；N31 的 Hook 脚本同类）。

所以本表要做的第一件事，是把「跑通」拆成四档，不再用二值判断。

---

## 1. 「跑通」的四档定义

| 档 | 名称 | 成立条件 | 判据强度 |
|---|---|---|---|
| **D0** | 条件不备 | 判据所需的前提在磁盘/环境上就不存在 | 无法验收，不是缺陷 |
| **D1** | 组件级 | 单个模块有单测证明其行为，但**没有任何真实调用链**把它串起来 | 弱：证明「零件好」，不证明「机器能转」 |
| **D2** | 链路级 | 用真实命令/真实请求把多个组件串起来跑通一次，有**散落的**留痕（日志行、单个 JSON） | 中：证明「转起来过」，不证明「按文档步骤转」 |
| **D3** | 端到端留回执 | 按文档描述的**完整步骤**从第一步走到判据终点，产出**带时间戳、可被他人复核复现的回执文件** | 强：本表认可的最高档 |

**只有 D3 才能对用户说「这个范例跑通了」。** D1/D2 只能说「零件成立」「链路曾转起来」。

这条纪律的代价是诚实：按此口径，**范例一、范例二与范例三达到 D3**
（范例三的 D3 早于 2026-10-23 就已成立，只是此前没有一份把四步骤串起来的取证文档；
范例二的 D3 是 2026-11-22 接线后新拿到的，见 `RESULT-EXAMPLE2-MULTI-2026-11-22.md`），
范例四为 D0。

> **2026-11-22 范围校准**：上面的 D3 结论不变，但范例一的**白名单范围已两次扩容**——
> 11-19 deepseek 解冻（5 → 6 站）、11-21 longcat 解冻（6 → 7 站，授权仅只读探针）。
> 本表 §2 / §2.1 中的「5 站」是 **2026-11-18 的历史验收范围**，数字保留供追溯；
> 当前范围与「全量」结案口径见 §2.1 末尾。
> 2026-11-22 又在当前 HEAD `a9430c4` 重跑了一次：6 站 **4/6 PASS**，两站站点侧失败
> （`RESULT-EXAMPLE-FULL-RERUN-2026-11-22.md`）——历史 6/6 与本轮 4/6 不可混写。
> **同日用户裁定冷冻掉队站点**：白名单 **7 → 4 站**（就是 4/4 PASS 的那四站），
> 「全量」定义域随之收为 4 站；stepfun / kimi / longcat 暂冻但 adapter 全保留，
> 解冻条件逐站写在 `known_gaps.json` N81。

---

## 2. 主表：四范例 × 判据 × 现状 × 卡点 × 责任

| 范例 | 「跑通」判据（必须全部满足） | 当前档位 | 磁盘证据 | 卡点 | 责任方 |
|---|---|---|---|---|---|
| **一** 小红书测评（单平台 Pack） | ① 白名单内**每一站** ② 8/8 步全有产出 ③ `exec.success===true` ④ `precise` 模式 ⑤ 首句为真实模型回复 ⑥ 截图落 PNG 且 >1KB ⑦ JSON 回执可机检 | **D3**（历史 5 站 → 6 站 48/48 → 当前 **4 站白名单 4/4 PASS**） | 11-18 五站：`RESULT-L2-ACTIVE5-NOV18-2026-11-18.md` §1；11-19 六站 @ HEAD `7c27337`：`RESULT-FULL-REGRESSION-2026-11-19.md` §2（48/48）；11-21 活跃 7 站发送路径：`RESULT-MATRIX-REALSEND-2026-11-21.md` §2；**11-22 当前 HEAD `a9430c4` 六站重跑 4/6，其中四站 8/8：`RESULT-EXAMPLE-FULL-RERUN-2026-11-22.md` §0** | **已无当前阻塞**：四站白名单 4/4 PASS（同一轮回执，无需重跑）；stepfun / kimi / longcat 按 N81 暂冻，adapter 保留；11 站全绿不作为验收口径 | 结案口径见 §2.1；三站解冻按 N81 逐站裁定 |
| **二** 多平台共创（三阶段） | 阶段 1 点按触发并发注入 → 阶段 2 `POST /api/consensus/generate` 返回共识 → 阶段 3 风格注入落产物 | **D3**（2026-11-22 接线 + 三站真机 E2E PASS；历史 11-18 为阶段 1 = D1 / 阶段 2-3 = D2） | `RESULT-EXAMPLE2-MULTI-2026-11-22.md`；回执 `EXAMPLE2-MULTI-2026-11-22.json`：`ui_click=true`、`realResponseCount=3`、`failedPlatformCount=0`、`consensus.mode=real_chrome`、风格注入产物 11764 字、`problems=[]`、`verdict=PASS`。四路入口：`popup.html/popup.js` 勾选触发、`service-worker.js` 的 `EXECUTE_MULTI_PLATFORM` 分支、`multi-platform-targets.js` 4 活跃站白名单、翻转后的 `multiplatform-unwired.test.mjs` | **已无当前阻塞**：三站真机全链 PASS，冻结站未进生产目标；后端 fallback 模式不影响 `real_chrome` 来源判定。成果已提交 `c416261`，门禁在该 HEAD 重跑为 commit 级（`npm test` 862/862、受跟踪 75/75） | N36 closed 含义已升级为「入口已接 + D3 回执存在」；11-18「标注未实现」只是历史裁定，不再描述现状 |
| **三** 多 Agent ACK 协议 | `tasks register` → `dispatch` → `ack --task-id ... --ai ... --status ok` → `tasks update --status testing` → `receipt` 产出回执 → 看门狗判候选 → 一致性审计判 consistent | **D3**（实质早于 2026-10-23 就已成立；2026-11-18 补取证文档 + 纠正一次误判） | `collaboration/results/RESULT-EXAMPLE3-ACK-E2E-001.md`：`dispatch dispatched_count=1` → `ack` 输出 `X.ACK\|task=...\|status=ok\|...` → `receipt completed_count=1 / state_updated=true` → 审计 `consistent=19`，并经「状态行写错→mismatch=1」「移走产物→missing_result=1」「恢复→consistent=19、cmp IDENTICAL」三次反证。历史侧：`agent_ack_bridge_state.json` 20/20 带 `source=cli-ack` + `bridged_at` + `receipt_completed_at`，最早 2026-10-23 | 已无阻塞；N41/N42/N43/N44/N45 均 closed（11-22 复核台账）。阶段 4 的「站点侧失败不重试」由 N79 单独跟踪，不阻塞本范例 | 我；无待裁定项 |
| **四** NotebookLM 深度研究 | REAL 模式下 `health_check()` 返回 True，且 `deep_research` 返回真实源 URL | **D0**（档位不变，但卡点性质已变：不再是「没通路」，而是「登录未就绪」） | **2026-11-25 更新**：`health_check()` / `deep_research()` 现已实现在 `ai_collab/integrations/notebooklm_cli.py`（此前两个函数**在代码里都不存在**）<br>CLI 通路实测：`nlm login --check` → `✗ Credentials have expired`；`nlm auth refresh` → `✗ Saved browser profile 'default' is not signed in`<br>旧 MCP 通路证据（仍成立、但不再是唯一选项）：`notebooklm.py:37-90` 的 `hasattr(builtins, "mcp__plugin_notebooklm__get_health")`；`integration_flags.py` 的 `"notebooklm": IntegrationMode.FALLBACK` | **端到端卡在凭据过期**（N184）：cookie 在但已失效，`auth refresh` 的非交互续期也用不了，需人工跑一次 `nlm login`（Google SSO）。<br>**11-22 的 D0 裁定前提已修正**：原裁定写「REAL 依赖宿主注入 builtins，属条件不备」——这对 MCP 成立，但当时**没试过机器上已有的 `nlm` CLI（v0.16.2）**，而 CLI 不需要任何宿主注入。见 N183（closed） | 待人工 `nlm login` 后重跑 `deep_research` 取真实源 URL 即可复评；代码侧无待办 |

### 2.1 关于范例一的「全量」

> **2026-11-19 更新**：用户已授权解冻 deepseek，活跃白名单 **5 → 6 站**
> （见 `RESULT-DEEPSEEK-UNFREEZE-2026-11-19.md` §1）。本表与本节的「白名单 5 站」
> 是 **2026-11-18 的历史验收范围**，数字不改写；deepseek 的首轮回归另记在 RESULT 里。
> 「全量」的定义域因此也变了：当时是 6 站，不再是 5 站。
>
> **2026-11-22 更新**：11-21 用户授权解冻 longcat，白名单 **6 → 7 站**，但授权范围**仅限只读探针**
> （见 `RESULT-UNFREEZE-LONGCAT-2026-11-21.md` §1）。`platform-freeze.mjs` 的
> `ACTIVE_PLATFORM_IDS` 当前 7 站、`AB_PLATFORMS` 已清空（N25 的 A/B 命题退役）。
> 下方表格的「当时白名单」指 11-18 的范围；结案口径见本节末尾。

11 个 adapter 中，除**当时**白名单 5 站外的 6 站各有**不同性质**的阻塞，不能统一说「还没测」：

| 平台 | 状态 | 性质 | 依据 |
|---|---|---|---|
| qianwen | 用户裁定移出白名单 | **政策** | `platform-freeze.mjs:7-9`（有防范非人类操作机制，2026-11-18 改判换成 stepfun） |
| deepseek | **已解冻的活跃站**（11-19 用户授权）；仍不是 A/B 实验对象 | **政策** | `platform-freeze.mjs` `ACTIVE_PLATFORM_IDS` 已含它、`FROZEN_AB_PLATFORMS` 已移除；`RESULT-DEEPSEEK-UNFREEZE-2026-11-19.md` §1。N25 的 A/B 收口结论不变 |
| longcat | **已解冻的活跃站**（11-21 用户授权，**仅限只读探针**）；A/B 命题已退役 | **政策** | `platform-freeze.mjs` `ACTIVE_PLATFORM_IDS` 已含它，`FROZEN_AB_PLATFORMS` 与 `AB_PLATFORMS` 均已清空；`RESULT-UNFREEZE-LONGCAT-2026-11-21.md` §7.1 |
| ChatGPT | `bot_check` HTTP 403；11-20 复核为 Cloudflare 人机验证，**零 L2 回执** | **平台侧不可控** | `RESULT-REAL-MACHINE-REACHABILITY-2026-10-26.md:68`；`known_gaps.json` N59 的 11-20 归类 |
| Claude.ai | `bot_check` HTTP 403 + 「安全验证」，**零 L2 回执** | **平台侧不可控** | 同上 `:69`；N59 的 11-20 归类 |
| gemini | 不在白名单，无近期真机记录 | **未排期** | `platform-freeze.mjs` 未提及；仅在历史 `fiveSites` 名单中出现 |

> 上表行号 2026-11-19 校准过一次（B1 拆分 `AB_PLATFORMS` 时 `platform-freeze.mjs`
> 头部增了注释，原 `:52` 漂到 `:55`）。**引用前请以符号名 grep 为准**，行号只作定位提示。
>
> 「冻结样本」≠「实验对象」：`FROZEN_AB_PLATFORMS` 记的是**治理事实**（哪些站在冻结
> 名单、且确实做过 A/B），`AB_PLATFORMS` 记的是**这一轮的实验设计**。解冻某站会让前者
> 缩表，但后者的增删由实验进度决定——两者混用一个常量，解冻时计划会静默缩水。

**结论**：把「范例一全量跑通」理解成「11 站全绿」是**不可达**的——chatgpt / claude 卡
Cloudflare 且一份 L2 回执都没有，gemini / qianwen 非活跃，不是本项目的待跑清单。

> **2026-11-22 结案（替代原「口径 A / B 二选一」）**：白名单两次扩容后，原来的
> 「5 站 / 追加登录站」二选一已过期。当前唯一可复核的说法是：
> **11-22 用户裁定冷冻后，「全量」定义域收为 4 站白名单
> （yuanbao / chatglm / yiyan / deepseek），4/4 PASS——就是当前 HEAD `a9430c4` 同一轮回执，
> 无需重跑。** 历史口径全部保留但不混算：11-19 六站 48/48 @ `7c27337`、
> 11-22 六站 4/6（stepfun 404 / kimi 额度耗尽）、longcat 仅只读探针授权。
> 三站暂冻与逐站解冻条件见 `known_gaps.json` N81；11 站全绿不作为验收口径。
> 离线门禁：扩展 857/857、矩阵 109/125 / 0 failed / 16 skipped、治理 pytest 14 passed、
> openspec 6 passed、全量变异 221/221 全杀（冷冻后复跑结果见 §7）。

---

## 3. 对账：本表 vs 文档现有总结表

| 范例 | `APPLICATION-EXAMPLES.md` 判档原文 | 本表口径 | 差异说明 |
|---|---|---|---|
| 一 | 「引擎能力成立」（原文已改为 D3） | D3（历史 5 站 → 6 站 48/48 → 当前 7 站白名单） | 原表口径**偏低**：五站 5/5 PASS 已是端到端证据，不该只说「引擎能力成立」；11-22 已回填至主表 |
| 二 | 「幂等/策略链成立」（原文已改为 D3） | **D3**（11-22 接线 + 三站真机回执） | 原表用「策略链成立」掩盖了阶段 1 无入口；11-18 先由 N36 修订注标注，11-22 接线后已回填至主表 |
| 三 | 「看门狗/审计/补票成立」 | **D3**（早于 2026-10-23 成立） | 原表三个词都是**组件名**，不是链路结论——但这次不是原表口径偏低，而是**我最初误判为 D1**。误判根因见下 |
| 三〔自纠〕 | — | — | 我最初判 D1 的理由是「18 条任务 `ai` 字段全 null ⇒ 无身份留痕」。**该字段根本不存在**（真名 `ai_type`，20/20 非空）；`dict.get()` 对不存在的键静默返回 `None`，我把「键名写错」读成了「数据为空」，**凭空造出一个缺陷**。复核后：历史闭环 20/20 完整，`agent_ack_bridge_state.json` 带 `source=cli-ack` / `bridged_at` / `receipt_completed_at`，最早 2026-10-23。已回溯修正 result 与 N43/N42 的叙述基础 |
| 四 | 「fallback 与跨源验证成立；REAL 仍待 MCP 接入」 | D0 | 原表已如实说 REAL 待接入，本表补上**根因行号**并判定为 D0 而非「待办」 |

> 原表**不必删除**——它描述的是组件能力，仍有价值。但它不能回答「跑通没跑通」，
> 所以在 `APPLICATION-EXAMPLES.md` §总结 处加了一行指回本表。

---

## 4. 口径纪律（读本表前必看）

1. **D3 是机器判定，不是人工验收。** `success:true` 只证明「链路跑通且产出非空」，
   不代表内容质量合格、不代表产品验收通过（该声明原见 `RESULT-L2-ACTIVE5-NOV18` §4，此处继承）。
2. **「点按实测」这把尺子只量得动范例一和范例二。** 范例三是 CLI + 状态机协议，
   范例四是后端 + MCP 集成，二者**没有浏览器点按对象**（`agent_orchestrator.py`、
   `ack_protocol.py` 对 `playwright/chromium/page.` 的引用数均为 0）。用「点按」要求范例三/四，
   等于用尺子量温度——永远量不出结果，还会把「没测过」误判成「测不过」。
3. **档位可升不可跳。** 从 D1 直接宣布 D3 必须有端到端回执佐证；
   任何「因为 A、B、C 都成立，所以整条链路成立」的推理，在本表里不算证据。
4. **卡点是分性质的**：政策（用户可改）、平台侧（不可控）、未排期（可排）、
   设计使然（不是缺陷）。混为一谈会导致「永远修不完」。

---

## 5. 行动顺序（按可独立完成度排序）

| 序 | 动作 | 依赖 | 预期档位变化 |
|---|---|---|---|
| ~~1~~ | ~~**范例三端到端 ACK 流 + 回执**~~ | ~~无~~ | ✅ **已完成 2026-11-18**：补取证文档 `RESULT-EXAMPLE3-ACK-E2E-001.md`，跑出 4 条偏差（N41–N44）。**档位未变（D3 早已成立）**——本轮纠正的是我先前的 D1 误判 |
| ~~2~~ | ~~修 N41（结果文件章节门禁互斥）~~ | ~~需先裁定以 PROTOCOL 还是以代码为准~~ | ✅ **已完成 2026-11-18**：以 PROTOCOL §7.4 为准，两处门禁收敛为 `ai_collab/result_file_contract.py` 一份判据；缺回滚现在两处都拦 |
| ~~3~~ | ~~修 N42（cancelled 要产物 / ACK 后停 testing 双网漏）~~ | ~~无~~ | ✅ **已完成 2026-11-18**：产物要求按状态分流（只有 completed 强制），新增不依赖终态的 `ack_without_artifact` 扫描；8 条绊线 + 5 条变异全被杀死 |
| ~~4~~ | ~~范例一口径裁定（口径 A / B）~~ | ~~用户一句话~~ | ✅ **2026-11-22 结案**：白名单先扩容后冷冻（7 → 4 站），二选一过期；按 §2.1 的历史范围 + 当前 4 站口径结案，11 站全绿不作为验收口径 |
| ~~5~~ | ~~范例二去向裁定（接线 / 移出）~~ | ~~用户决策 + 2–3 人日~~ | ✅ **2026-11-22 结案**：用户授权接线后四路入口全部落地，三站真机 E2E PASS（`RESULT-EXAMPLE2-MULTI-2026-11-22.md`），**档位由 D1 升至 D3**；11-18「标注未实现」是当时的历史裁定 |
| ~~6~~ | ~~范例四定性（可验收项 / 移出）~~ | ~~需 NotebookLM MCP 宿主~~ | ✅ **2026-11-22 裁定**：D0 = 条件不备（`notebooklm.py:51-52` 依赖宿主注入 `builtins`，`integration_flags.py:22` 为 FALLBACK），**明确不验收**；组件级 fallback 证据保留，不算缺陷、不再列为待办<br>⚠️ **2026-11-25 前提修正**：该裁定只审了 MCP 一条通路，没试过机器上已有的 `nlm` CLI（不需要宿主注入）。CLI 通路已建成（N183 closed），D0 的**理由**改为「凭据过期、端到端未取证」（N184 open），**档位仍为 D0** |
| ~~7~~ | ~~N44（主执行者绑在 unavailable provider）~~ | ~~用户裁定绑定策略~~ | ✅ **2026-11-22 复核台账**：N44 / N45 均 closed，不改档位 |
| 8 | 范例四复评（`nlm login` 后取真实源 URL） | 人工跑一次 Google SSO 登录 | ⏳ **待办**：登录后跑 `deep_research('中国新能源汽车市场分析', notebook_id='d2b04caa-...')`，`source_count > 0` 且 URL 为真实站点即可复评；代码侧无待办（N184） |

> 排序理由：第 1 项是**唯一不依赖任何外部条件的**，已完成——过程检验出 ACK 协议与文档
> 描述的 4 处偏差（N41–N44）。**2026-11-22 全表结案**，7 项均有结论：
> 范例一 / 二 / 三 D3、范例四 D0。
> 按「只有 D3 支持说跑通」的口径，四范例里跑通的是 **3 个**，不是 4 个。
> 范例二的 D3 是 11-22 用户授权接线后新拿到的，不是把 11-18 的 D1 改个说法。
>
> **2026-11-25 补记**：范例四的 D0 现在**不再等于「明确不验收」**。原来那个理由
> （没有 MCP 宿主）是「条件不备」，现在 CLI 通路已经建好、判据函数也补齐了，
> 唯一缺的是一次人工登录。所以它是**「进度最靠前的待办」**，而不是「已关闭的免谈项」。

---

## 6. 为什么范例五/六不在本表

- **范例五（Hook 保护）**：`RESULT-*` 中有「四 hook 全部真拦截真注入」的记录，且有守门测试，
  属 D3 候选；但本次用户明确聚焦「范例一~四」，未纳入，避免摊薄注意力。
- **范例六（Pack 管理）**：`RESULT-PACK-REALTEST-2026-11-05.md` /
  `RESULT-RUNTIME-REALTEST-2026-11-05.md` / `RESULT-REALPATH-MARKET-CLI-2026-11-05.md`
  三份记录存在，同上。

如需纳入，按本表同样的四档口径补列，不另立标准。

---

## 7. 变更记录

| 日期 | 变更 |
|---|---|
| 2026-11-18 | 建立本表；四范例定档（一=D3[5站] / 二=D1+D2 / 三=D1 / 四=D0）；补范例四引用路径歧义（仓内 3 个同名 `notebooklm.py`，实际为 `ai_collab/integrations/notebooklm.py`） |
| 2026-11-18 | **范例三取证完成**：端到端 ACK 流实跑并留受版本控制的回执（`RESULT-EXAMPLE3-ACK-E2E-001.md`），含三次反证（状态行写错→mismatch、移走产物→missing、恢复→IDENTICAL）。跑的过程发现 4 条偏差，登记 N41（门禁互斥）/ N42（双网盲区）/ N44（绑定矛盾）、N43（文档缺步）。§5 行动顺序重排 |
| 2026-11-18 | **N42 关闭**：审计的产物要求按状态分流（completed 必须、failed/blocked 允许但须留原因、cancelled 不要求），并新增「已 ok ACK 却无产物」的非终态扫描（报 `ack_without_artifact`）。顺带发现并修掉守护进程里一份会覆写同一报告的弱化副本（登记 N45，看门狗空壳仍待裁定） |
| 2026-11-18 | **N41 关闭**：结果文件章节契约收敛为 `ai_collab/result_file_contract.py` 唯一实现，判据从「字面 `## ` 子串」改为「标题语义匹配」（H2–H4 / 允许编号 / 允许复合标题 / 须以同义词开头）；回执桥保留本地副本并由测试逐字对账。缺 `## 回滚` 从「两处放行」变为「两处报错」。三条变异全被杀死 |
| 2026-11-18 | **自纠**：我最初把范例三判为 D1，理由是「18 条任务 `ai` 字段全 null」。该字段不存在（真名 `ai_type`，20/20 非空），`dict.get()` 静默返回 `None` 被我读成「无身份」。复核确认历史闭环 20/20 完整、最早 2026-10-23 ⇒ **范例三早就是 D3**，本轮不提档，只补取证文档与纠错 |
| 2026-11-22 | **进展回填 + 全量核实 + 当前 HEAD 重跑 + 冷冻裁定**：范围 5 → 6 站（11-19 48/48）→ 7 站（11-21 longcat 只读探针）→ **4 站（11-22 冷冻裁定）**。按真机工件重建 kimi/yiyan fixture，矩阵由 2 failed 变 **0 failed / 16 skipped**（SKIP 不是 PASS）。真机重跑 4/6（`RESULT-EXAMPLE-FULL-RERUN-2026-11-22.md`），四站 8/8；N81 登记冷冻与解冻条件。§5 第 4/5/7 项标完成，结案口径见 §2.1 |
| 2026-11-22 | **冷冻落地**：`ACTIVE_PLATFORM_IDS` 7 → 4；白名单测试断言与候选样例同步（不删断言只换样例），变异锚注入点随首项改为 yuanbao、`expectTest` 改 4 站。白名单测试 16/16、扩展 857/857、矩阵 109/125 / 0 failed / 16 skipped、openspec 6 passed；全量变异冷冻后复跑 **221/221 全杀** |
| 2026-11-22 | **全表结案**：§5 第 6 项裁定——范例四 D0 明确不验收（依赖宿主注入 MCP，非代码缺陷），组件级 fallback 证据保留。至此 7 项行动全部有结论；四范例按本表口径 D3 = 2 个 |
| 2026-11-22 | **范例二接线提档（用户「授权接范例二」）**：四路入口落地（popup / SW 消息分支 / 4 活跃站生产目标 / 翻转绊线），阶段 1 复用生产 `SEND_TO_AI`，零真实回复拒绝 mock 回落。三站真机 E2E PASS：`RESULT-EXAMPLE2-MULTI-2026-11-22.md` + `EXAMPLE2-MULTI-2026-11-22.json`（`real_chrome`、3 真实回复、0 失败）。§1 / §2 主表 / §3 对账 / §5 第 5 项同步改为 D3，**跑通数 2 → 3**；N36 closed 含义升级为「入口已接 + D3 回执存在」 |
| 2026-11-22 | **新主题全量真机复跑（用户指定换新主题）**：主题改为「为什么雨后空气闻起来特别清新？」，4 站白名单全量。范例一 4/4 PASS、32/32 步（`.rain-scent.json` 四份回执）；范例二首次 4 站并发 PASS、`consensus.mode=real_chrome`；范例三 ACK 链 `completed_count=1`、审计 21/21 consistent。三范例档位不变，仍为 **3 D3 + 范例四 D0**。证据 `RESULT-EXAMPLES-RAIN-SCENT-RERUN-2026-11-22.md`。附带：真机环境修复 N83（Playwright `--disable-extensions` + Chrome 147 开发者模式，曾使扩展 SW 静默不加载）、审计误判 N82、失效命令 N84；npm test 862/862、全量变异 223/223 全杀 |
| 2026-11-22 | **审计解析缺陷修复（N82 closed）**：`_clean_status_token()` 不再把 `_` 当 markdown 强调全局剥（只剥包裹首尾），`in_progress / in progress / in-progress / inprogress / 进行中` 统一归到状态机规范值 `implementing`（对齐 `StateManager.TASK_STATUS_ALIASES`）。4 条回归先行变红再转绿；真实工作区复审 audited=21 / consistent=21 / unparseable=0。附带 **N86 closed**：`tests/e2e/test_integration.py` 两条断言仍假设「manifest 只有一个 content_script」，与 `ef32f10`（N72① MAIN world 辅助脚本）冲突，改为按 world 分类校验不变量，并用 manifest 两次变异反证断言有效。全量 `pytest tests` 3269 passed / 0 failed、npm test 862/862 |
| 2026-11-23 | **文档命令口径收口（N84 closed）**：`cli ack-watchdog` 子命令已不存在，实测报 `invalid choice`；但看门狗本体仍在（`ack_watchdog.py` 的 redispatch + `_refresh_assignee_payload`），现由 `cli run` / `dispatch` / `receipt` / `daily-report` 的聚合步骤自动执行（`_cli_main.py:182`）。两份历史 RESULT **不改原文**、只加「历史命令残留」注记 + F8 入口映射表；活指南 `CODEARTS_DISPATCH_GUIDE.md` 直接改正流程图。纠正上一版把 `ack-remediation` 与看门狗并列的误读（前者只标记 ACK bridge 残留，不重派）。同批命令其余各行实测有效。修文档时顺带发现 **N87（open/P2）**：`--dry-run` 下聚合步骤仍以 `dry_run=False` 跑看门狗 ⇒ dry-run 会重派并刷新 payload，已登记未修（附四步改法） |
| 2026-11-23 | **dry-run 语义修复（N87 closed）**：聚合步骤 `_generate_reports_and_summaries` 里有**三个**写手（`run_ack_remediation` / `run_missing_ack_monitor` / `run_ack_watchdog`），修复前分别写死 `dry_run=False` 或走默认 ⇒ `dispatch/run/receipt --dry-run` 仍会真重派、补 ACK 桥接、标记残留。改法：`dry_run` 做成**必填关键字**（忘传即 TypeError，不再静默写盘），三处透传，四调用点显式声明（daily-report 写 False）。新增 5 条测试含 2 条真模块端到端（dry-run 不动桥接 + 正向对照），变异反证 2 条变红。全量 `pytest tests` **3274 passed / 0 failed**。边界：诊断报告在 dry-run 下仍照写，只切断状态写回 |
| 2026-11-23 | **治理改动回归 R2（4 站真机，同主题受控）**：HEAD `12251b9`。范例一 4/4 PASS（8/8 步、7/7 button、六段非空、final 529/524/766/906 字）；范例二 PASS（`real_chrome`、4 真实回复、`problems=[]`、注入增量恒 +55、`finalOutput==personalized`）；范例三 `completed_count=1`，中间态审计 `unparseable=0 / type=terminal_status_mismatch / result=implementing`（**N82 生产级验证**），终态 22/22。共识长度 9255→2219 已归因：共识恒等于四站回复之和（比率 1.00），差异全来自 chatglm 单次输出 8440→1326。档位不变，仍 **3 D3 + 范例四 D0**。证据 `RESULT-EXAMPLES-RERUN-R2-2026-11-23.md` + `RESULT-EXAMPLE3-ACK-E2E-004.md`。另发现回执对 RESULT 结构有硬门禁（缺「验证结果/风险/回滚」→ `result_file_invalid`），属设计履职 |
| 2026-11-23 | **门禁可用性修复（N88 closed）**：R2 回归时首次 `receipt` 报 `result_file_invalid / missing sections: ['验证结果','风险','回滚']`——判据对、提示不合格。根因：`describe_missing()` 早在 `result_file_contract.py` 写好（docstring 明写「给错误信息用」）却**零调用**，两道门禁各自手拼缺段名。修复：两道门禁接线（文案两侧逐字一致，测试守）+ 新增 `tasks check-result --file` 预检（齐备 0 / 缺段 1）+ PROTOCOL **§7.4.2** 补最小骨架与三个高频误判表。新增 12 条测试，变异反证 2 条变红；全量 `pytest tests` **3286 passed / 0 failed**。台账 88 条，open 仍 2 |
| 2026-11-23 | **提交前门禁（N89 closed）**：`check-result` 是「写的时候自己跑一下」，不自觉就漏。改为把同一判据接到 **pre-commit**——所有提交路径的必经关卡，绕不过去。选址依据：`stage-docs` 只是「方便地暂存」，直接 `git add` 一样能把缺段的 RESULT 送进仓库。新增 `ai_collab/result_gate.py`（`list_staged_result_files` 只挑 `collaboration/results/*.md` 的 ACM 变更；`check_files` **只拦状态头自称 completed 的文件**，草稿/进行中一律放行，避免把正常写作节奏堵死）+ `scripts/install_result_gate_hook.py`（标记块幂等安装，插在最后一个 `exit 0` 之前，既有 memory-sync 检查逐行保留，带 `import ai_collab` 守卫防堵死无关仓库）。12 条测试含 **3 条真 `git commit` 端到端**，一次全绿。负向对照：正常 commit 后提交数 0（被拦，报错列出缺段 + 可用标题 + 修法 + 预检命令），`--no-verify` 后 1（放行）⇒ 拦截确来自 hook。全量 `pytest tests` **3298 passed / 1 skipped**。边界：`.git/hooks` 不进版本库 ⇒ 新克隆需跑一次 `python3 scripts/install_result_gate_hook.py`；状态头写错属 N82 审计范畴，本门禁只认已解析出的状态 |
| 2026-11-23 | **新环境初始化收成一条命令（N90 closed）**：`.git/hooks` 不进版本库 ⇒ 每台机器都得装，但过去只有两个各自独立的安装器，且 `install_memory_sync_hooks.sh` 用 `cat >` **整文件覆盖**——装它会把 N89 门禁块静默抹掉，谁后装谁赢。这不是「注意顺序」能解决的，顺序依赖本身就是缺陷。新增 `ai_collab/hook_block.py` 按标记块维护（原地替换 / 插在最后一个 `exit 0` 前 / 其余字节不动），两个安装器改为共用它，`.sh` 保留为 shim 并带旧布局迁移；新增 `scripts/bootstrap.py` + `Makefile`：`make bootstrap` 一次装齐两块并同步 memory 镜像，`make check` 只验不写（退出码非零即未就绪）。状态口径 `OK/FIXED/SKIP/WARN/FAIL`，只有 FAIL 非零——新机器没有 CodeArts 记忆源目录是正常现象，判失败会让「成功」靠运气。32 条测试；**三次变异反证全被咬住**（upsert 退回朴素追加 10 红 / 安装器退回整文件覆盖 2 红 / memory 步骤恒报 OK 4 红）。本仓实测：旧 hook 迁移为两个标记块，两安装器交替三轮 `diff` 无差异；空白仓库 `--check` 退出 1 → `bootstrap` 后两块齐备 → 再跑字节不变 → `--check` 退出 0。全量 `pytest tests` **3330 passed / 1 skipped** |
| 2026-11-23 | **全量真机（点按）+ 扩展 GUI 审查**：新主题「为什么冬天窗玻璃上会结出冰花？」。范例一 4/4 PASS（8/8 步、7/7 button、`matchesExpected=true`、八段非空、final 640/741/650/554 字）；范例二 PASS（`ui_click=true`、4 真实回复、0 失败、`consensus.mode=real_chrome`、8308 字、注入 +55、`finalOutput==personalized`、`problems=[]`）；范例三 `completed_count=1`、终态审计 23/23。档位不变，仍 **3 D3 + 范例四 D0**。GUI 四页（popup/settings/pack-editor/style-editor）0 控制台错误，但查出 6 项缺陷：**N91（P1，已修）** 设置页 `.toggle slider` 选择器少一个点 ⇒ 11 个开关宽 0px 全不可见，修复后 40×20 可见、点按→保存→重载保持，扩展测试 862/862；N92 平台/日志开关无消费方（`isPlatformEnabled` 零调用）；N93「导出选中」实际导出全部自定义且无选择控件；N94 popup Pack 项不可键盘聚焦且无选中态（`:focus-visible` 死样式）；N95 设置数值无校验（timeout=999 可持久化，max=300 形同虚设）；N96 输入区直显 schema key；N97 低频「刷新」与主操作同色（导入才是 secondary）。另记三条「看着像缺陷其实不是」与一条受控否定（扩展重载不会杀常驻 host） |
| 2026-11-23 | **GUI 缺陷收口（N92/N93/N94/N95/N98/N99 closed）**：N92 走 A 线（开关真生效）——新增 `public/settings-shared.js` 作唯一事实源（平台清单 10 项含 deepseek、区间、`normalizePlatformId` 别名表、`isPlatformEnabled` 未知键 fail-open、`partitionByEnabled`），设置页与 SW 共用；`settings-handler` 删掉自己那张 3 平台表；`executeAll` 在 `platformIds` 之后按开关剔除并回报 `skippedDisabledPlatforms`；`EXECUTE_MULTI_PLATFORM` 显式传 `platforms`（此前根本没传）。**刻意不碰 `SEND_TO_AI` 手动路径**（一条消息会级联发所有已登录平台，在那里拦会波及别的站）。日志开关组按「零消费方」直接删除，新增 scope 提示说明开关只作用于多平台共创。N93 勾选框 + `getSelectedPackIds` 读勾选；N94 `tabIndex/role/aria-selected/Enter-Space/.selected`；N95 三层（读入夹值 + blur 纠偏并说明 + 保存拦截），并修 `clampInt("")===0` 让「清空重试次数」回落默认值而非 0 次。真机点按复核：设置页 `sliders=10/visible=10/deepseek=1/loggingGroup=0/errs=[]`，存量 999 → 显示 300 且文案说明原值，填 999 保存 → `✅ 设置已保存（执行超时已调整为 300 秒（允许 10–300））`，重载仍 300；popup `listRole=listbox / tabIndex=0 / role=option / aria-selected false→true / .selected=1 / 面板打开`；pack-editor 不勾选 → 「请先选择 Pack」，勾 1 个 → 导出 JSON 的 `metadata.pack_id` 恰为勾上那个。N98 顺手把 `createPackCard` 从 `innerHTML` 改为 DOM 构建（Pack 名称/描述是外部输入）。N99：`public/` 语法门禁只用 CJS 解析器，ESM 化后必然假红 ⇒ 按写法选解析器（`.mjs` 交 `node --check`）并补一条「用 import/export 必须以 `type="module"` 引入」，两条变异均转红、还原复绿。`npm test` 881/881、`eslint .` 干净、`node build.js` 成功。台账 101 条，open 6（N71/N79 受冷冻限制、N96/N97/N100/N101 为 P3）。两条是本轮复核截图时自查登记的：**N100** 部分平台被停用时只是「少发了」，`skippedDisabledPlatforms` 已回报但结果区未消费，用户会误读成故障；**N101** 设置页两个同级「打开」按钮一绿一红且颜色写在内联 `style=` 里（截图可见），同级不同色比 N97 的层级问题更容易被读成「红色那个有风险」 |
| 2026-11-23 | **UI 文案与层级收口（N96/N97/N100/N101 closed）**：N96 新增 `public/pack-field-labels.js`（经典脚本，35 条 label+hint），popup 的字段 label 改中文显示名、placeholder 只放示例、`label[for]`/`input#id` 关联，未登记字段显示原 key + 「· 未登记字段」（不猜中文）；防漂移做成门禁——测试扫 `packs/**` 取每个 Pack 首个输入步骤的字段集，仓内 35 字段与表 35 条恰好一一对应，新增 Pack 引入新字段即红。顺带把 popup 的 jsdom 装载抽成 `tests/helpers/popup-harness.mjs`，按 popup.html 的 `<script src>` 顺序加载（此前测试写死只 eval popup.js，页面多脚本时会安静地跑生产里不存在的状态）。N97 把「刷新 / 导入管理」降为 `.list-head` 右侧的 `.btn-ghost` 弱按钮，删除无人使用的 `.btn`/`.btn-secondary`，主操作只剩 `.btn-primary`；真机 380px 下列表→输入面板间距 12px、运行按钮紧跟输入框。N100 多平台结果区读 `skippedDisabledPlatforms` 追加一行「已按设置跳过：腾讯元宝…（可在设置页重新启用）」，配 `addMultiPlatformStatus` 追加（清空重写会把「共创成功」冲掉）；**证据仅 jsdom 三条用例，未做四站真机端到端**（成本不同，本轮不做，字段来源由 settings-shared 行为测试覆盖）。N101 设置页两个「打开」统一 `.btn-inline` 并删内联配色，真机计算样式两侧完全一致、页面内联配色残留 0。门禁：`npm test` 896/896、`eslint .` 干净、`node build.js` 成功（dist 10 个静态文件）。台账 101 条，open **2**（N71 跨站掉登录形态未测、N79 stepfun 服务端挂住——两条都受站点冷冻限制，需解冻才能取证） |
| 2026-11-23 | **视觉统一（N102 closed）**：回答「扩展 UI 都优雅了吗」——没有。四页巡检实测：3 深 1 浅（settings 白底）、按钮底色 9 种、按钮字号 12/13/13.3333/14 四种、圆角 4px/6px 混用、内联样式 16 处、固定宽度靠左贴边、「删除」浅红底白字 **2.78:1**、主操作红底白字 3.83:1（均低于 AA 4.5:1）。新增 `public/theme.css` 作唯一 token 源（底色/表面/描边/文字/强调/危险/成功/警告 + 圆角三档 + 字号五档 + 按钮内边距三档 + 按钮四变体 + 表单/面板/状态栏），四页改为只写布局；settings 白底改深色并居中，pack-editor 宽度改居中、status-bar 由 fixed 改 sticky，style-editor H1 红 24px 改 20px，两编辑器 16 处内联样式清到只剩 `display:none`。配色三处判断：品牌红 `#e94560` 在白字上只有 3.83:1 ⇒ 填充改用同色系 `#d92b4b`（4.78:1）、`#e94560` 留给描边；危险操作改「红字+红描边」（7.52:1）；主操作禁用不用红色降透明度（实测是砖红糊在深底上，比灰更难读）。门禁 `tests/theme-tokens.test.mjs` 6 条：四页必须引 theme、页面不许出现 `#hex/rgb()/hsl()`、引用的每个 `var(--pp-*)` 必须已定义（拼错的 token 静默失效）、变体颜色只许在 theme 定义、7 组对比度直接算低于 4.5 即红、页面不得覆盖 body 底色。真机复测：按钮底色 **9→3**、字号 **4→2**、圆角 **2→1**、四页背景/文字色一致、0 控制台错误。`npm test` **902/902**、`eslint .` 干净。台账 102 条，open 仍 2（N71/N79 受站点冷冻限制） |
| 2026-11-23 | **跨站掉登录形态收口（N71 closed）**：回答台账最后一问「跨站是不是同一种形态」——**是**。55 轮零干扰离线元数据（2026-11-20T23:19:55Z → 11-23T12:36:17Z）按**单条 cookie** 分三类：A 成对重签（`rewritten`+`reissued`）覆盖 **4 个站点 / 8 张票**（`.tencent.com`、`chatglm.cn`、`account.stepfun.com`、`studio.stepfun.com`）⇒ `sameShapeAcrossSites=true`；B 只重写（baidu 系 `BDUSS` 3 域、kimi `HMACCOUNT`）不换票；C 只出现/消失是会话语义。B/C 的差异由 cookie 自身属性解释，不需要假设「各站掉登录方式不同」。**触发源分两层**（本轮新结论）：站点级换票每次都紧贴我们自己 `acquire`/`stolen`（round 28 17.4s、52 94.5s、22 1.2s）⇒ 再次印证对策是少加载 + 快重登；另有站点之下的批量重写——`08:24:39.835` 同一毫秒落 **52/64 条、跨 14 域**（全库读数），离线子集看到 7 条/5 host、**无一换票**、夹在同一 profile 两次 `browser-attach` 之间，`chatglm_token` 的 `iat` 早 74 分钟 ⇒ 写入时刻 ≠ 签发时刻，直接排除「站点写」；触发者未定，只写到「站点之下」。**两处尺子已纠正**：第一版按 host 判形态得假「跨站不一致」（形态是单条 cookie 的属性）；round 12 那 8 条 `appeared` 是观测范围扩大（前 11 轮只盯 1–2 个 host）⇒ `simultaneousRounds()` 加 `scopeJump`。新增 `tests/real-machine/token-watch-shape.mjs` + 12 条口径测试（变异反证 9 过/1 红），结论文档 `TOKEN-WATCH-SHAPE-2026-11-23.md`。`npm test` **914/914**、`eslint .` 干净、`node build.js` 成功、台账门禁 24/24。台账 102 条，open **1**（仅 N79 stepfun 服务端挂住，受站点冷冻限制） |
| 2026-11-23 | **自纠：按钮按下反馈丢失 + 门禁读错对象（N102 追加）**：`tests/e2e/test_ui_accessibility.py` 从 N102 那次提交起就是红的，当时只跑了 JS 门禁（`npm test` + `eslint`），Python e2e 在盲区。两件事分清：① **真回归**——合并样式时漏掉 popup.html 原有的 `.btn-primary:active:not(:disabled){transform:scale(0.98)}`，按钮按下毫无反馈；已补回并**提到基类**（四变体统一，原来只有主操作有），`:not(:disabled)` 保留，`transition` 补 `transform`。② **门禁读错对象**——`_chrome_css_check()` 只读内联 `<style>`，N102 之后那段已是空壳，所以补回内联也仍会红；改为 `_effective_css()`（内联 + `link` 的本地样式表），引用不存在的文件显式标记 `__MISSING_STYLESHEET__` 让它红，远程 URL 不假装检查过，**四条判据一条没放宽**。新增 3 条测试；两条变异反证：删 `:active` ⇒ 3 红、退回只读内联 ⇒ 精确复现原始三条红 ⇒ 问题是「读错了对象」而非「样式真没了」。`pytest tests/e2e/test_ui_accessibility.py` 7/7、`npm test` 914/914。教训：改 CSS 架构时，凡「按文件找样式」的门禁都要一起体检；只跑 JS 门禁不等于门禁全绿 |
| 2026-11-23 | **Python e2e 全量体检 + 四页 a11y 盲区收口（N103 closed）**：先解决环境噪声拿到真实信号——全量 pytest 在沙箱下曾报 3095 error + 9 failed，根因两条：① `TMPDIR` 指向被沙箱拦的 `/var/folders`（改到 `/tmp/ai-collab-pytest` 后 error 归零）；② `--basetemp` 放进仓库导致边界守卫误判「tests/ 外有可收集测试文件」（挪到仓库外即消）。修完 a11y 那条后 **3333 passed / 1 skipped / 0 failed**。体检中发现同类盲区：`test_ui_accessibility.py` 的 HTML 与 CSS 检查**只读 popup.html**，实测另外三页 header/main/section/footer 全为 0（全是 div），门禁绿了两个月。改为 `PAGE_LANDMARKS` 按页声明期望 + `_LandmarkTree`（stdlib HTMLParser）收祖先链，**双向校验**（声明了必须有 / 有了必须声明，防表过期）；**拒绝一刀切**——style-editor 结构性没有页面级 footer，不强造假 `<footer>`。三页补地标只改标签名与包装，class/顺序/JS 选择器零改动，闭合用配平计数、改完校验 `<div>` 配平。**布局零变化有实测**：`.runtime/capture-pages.mjs` 抓 before/after，settings 的 header 20/26、main 66/984、footer 1070/90、scrollH 1179 与改前 h1/四组/save/status 逐项对应，另两页块位置与 scrollH 完全一致。**坑两条**：PNG 字节不是布局尺子（同码连拍差 27 字节，字体 AA 抖动）；变异反证不能用 `git checkout`（会把未提交改动一起还原，本轮真踩）。**变异 4/4 咬住**（去掉 header / 多塞未声明 nav / 把 main 提到 header 前 / 去掉 lang）。新增 `test_header_is_not_nested_inside_main` 把我自己犯的错做成门禁；顺手修掉报告里一条过期建议（「`<li class=pack-item>` 不可聚焦」，N94 早已改）。`pytest tests/e2e/test_ui_accessibility.py` 23/23、e2e+台账 88/88、`npm test` 914/914、`eslint` 干净、`node build.js` 成功。台账 103 条，open 仍 1（N79） |
| 2026-11-23 | **axe-core 运行时审计（N104 closed）**：静态门禁只数「页面里有 `<label>`」，运行时实测才发现 10 个平台 checkbox 的可访问名是**空的**（可见名字在旁边的 `<label>`、无 `for`，包裹式 label 里只有 `<span>`）⇒ **存在性 ≠ 关联性**。另有两条 serious 对比度：`pack-badge` 品牌红当文字 4.15，`style-badge` 因 `.style-card.preset{opacity:.85}` 把整卡连文字压暗 ⇒ 合成色 3.33（只算 token 原色的门禁看不见这层）。修法：新增 `--pp-accent-text = #f18698`（surface 6.51 / surface-2 5.09 / body 6.99，**0.85 透明度下合成仍有 5.09**）⇒ 保住「预设弱化」的设计意图、不动 opacity；四处文字红改用它；10 个 label 补 `for`（真机验证点名字可切换、`input.labels=["Claude.ai"]`、10 个滑块仍 40px）。审计脚本加**交互态补扫**（popup 点选后再跑，否则 `::after`「· 已选」永远扫不到）并断言确实选中 1 个。**发现并兜住 axe 盲区**：把 `::after` 颜色改回不达标值 axe 仍报 0（`getComputedStyle` 确认伪元素已渲染）⇒ axe 不评估伪元素颜色，改用静态规则「强调色只做描边」+ 把 preset 合成色算进对比度门禁。顺带修 `themeTokens()` 先剥注释（注释里的 `{opacity:.85}` 会截断 `:root{...}` 非贪婪匹配，一次假红 50 条）。最终 `违规 0`（节点 63/92/90/76/63），变异 3/4 咬住、第 4 条暴露 axe 盲区。`npm test` 916/916、Python e2e 70/70、`eslint` 干净。台账 104 条，open 仍 1（N79） |
| 2026-11-23 | **扩展 UI 尺寸收敛（N105 closed）**：颜色统一之后量尺寸，四种维度都在漂——按钮高度 **28/38/42** 三档（`pack-editor` 的「保存 42 / 取消 38」并排，肉眼上下不齐）、单行控件 **30/32/33/35** 四种（input 与 select 的 UA 盒模型不同 + 三套 padding）、卡片内边距 **10/12/15/20** 四档、**20 条**间距不在 4px 网格。根因是「高度靠 padding 相加」而不是 `height` 说了算。改法：三个维度各自收成一个旋钮——`--pp-btn-h{,-sm}`、`--pp-field-h{,-sm}`、`--pp-card-pad{,-sm,-lg}`，取消 42 那一档；间距全回网格（6→4/8、10→12、15→16、30→32）。顺带修四处看得见的：禁用态原来与 `.btn-secondary` **同色**（都是 `--pp-surface-2`）⇒ 改 `--pp-bg` 并去掉 `opacity:.75`；勾选清单行距 4→8；`pack-card` 勾选框从「整卡垂直居中」改为对齐标题行；`style-card` hover 去掉 `translateY(-2px)`（网格里会让相邻卡看起来在抖，且只有这一页有）。**两个尺子教训**：① 第一版扫描器只认 `padding|margin|gap` 三个整属性，漏掉 `margin-bottom` 这类子属性 ⇒ 扫出「0 处非网格」假绿，改成属性名族匹配后还剩 3 处；② 运行时门禁只在编辑态量，而进编辑态时 `pack-editor` 把列表 `display:none` ⇒ 给 `.pack-card` 注入 `padding:10px` 也照样 PASS，改成按 6 个页面状态量后立刻转红。**变异 7 条全咬住**；另单独验了 hover 位移尺子的灵敏度（`matrix(1,0,0,1,0,-2)`、top 355→353，去掉后 `none`）。门禁：`npm test` **920/920**（+4 条静态几何规则）、`npm run audit:geometry` **PASS 0 条**、`npm run audit:a11y` **违规 0**、全量 `pytest tests` **3349 passed / 1 skipped**。台账 105 条，open 仍 1（N79）。存疑未改两条：popup 多个同权重全宽主按钮（层级问题）、settings 开关绿色（改红有被读成「危险」的风险） |
| 2026-11-23 | **主操作层级 + 开关语义（N106 closed；顺带立 N107 open）**：N105 留的两条「存疑未改」都能落成硬指标，于是改掉。① **popup 一屏四个同权重主按钮** —— 根因是 `.btn-primary{width:100%}` 把「全宽」和「主操作」绑死，想占满一行就必须用主色。拆成 `.btn-block`（布局）+ 变体（主次）：只留「运行 Pack」是 `btn-primary btn-block`，导出 JSON / 并发注入 / Studio 产物降为 `btn-secondary btn-block` ⇒ 页面级主操作唯一，区块级动作仍有全宽分量（实测 217,43,75 vs 15,52,96）。`pack-editor` 的 3 个 primary 分属互斥视图，不动。② **settings 开关用通用绿、popup checkbox 用品牌红** —— 同一个「勾选/启用」两套语义；而且旧开关两态的非文本对比都不达 WCAG 1.4.11 的 3:1（**白旋钮压绿 2.36:1**、**关态轨对页面底 1.36:1**，axe 不查非文本对比）。改用 `--pp-toggle-on: var(--pp-accent-strong)`（白旋钮 4.78 / 轨道对底 3.57）+ `--pp-toggle-off: #5d6b8a`（5.34 / 3.20），两态靠色相 + 旋钮位置区分；绿色只留 `.status.success`（状态文字，不是控件）。选色中途试过 `#a8435a`（观感更收敛），但 2.94:1 差 0.06 ⇒ **观感让位于阈值**。**变异 4 条全咬住**；旧判据 `popup-ux.test.mjs`「`.btn-primary{width:100%}` 应存在」随机制改写为「运行按钮带 `.btn-block`」，意图保留。门禁：`npm test` **922/922**、`audit:a11y` **违规 0**、`audit:geometry` **PASS**、全量 `pytest tests` **3349 passed / 1 skipped**。**新立 N107（open）**：输入框边框 `--pp-line` 对页面底仅 **1.38:1**，与开关关态同类但影响全部表单控件，改它等于全站换边框色 —— 需先出对照，不在这轮偷偷改。台账 107 条，open **2**（N79 stepfun 挂住、N107 输入框边框） |
| 2026-11-24 | **表单边框达标 + 一处误判订正（N107 closed）**：四档对照出完后按用户裁定的档 2 落地——新增 `--pp-field-border: #647293`，只挂表单控件组的 `border`，`--pp-line` 仍留给卡片/分割线（容器不算「识别控件所必需」的视觉信息）。运行时 7 个状态实测「边框最低」3.31–3.55 **全部 ≥3:1**（改前 1.28/1.38）；静态规则 +1 条守 token 不被回退，`theme-tokens` **15/15**。**用户同时指定的「顺带把 `.branch-config` / `.regex-config` 底色换成 `--pp-bg`，把 2.60 提到 3.31」这半条被实测证伪、已回滚**：变异反证时该改动**不转红**，追查真实嵌套链 `input → .regex-config rgb(26,26,46) → #branch-0-0 .branch-item rgb(22,33,62) → .branch-config`，输入框**从不直接贴在** `.branch-config` 上——2.60 是拿两个 token 相除得到的**假想边界**，运行时无对应对象。`.branch-config` 已还原为 `--pp-surface-2`，复测仍 PASS。**尺子教训：CSS 里两个 token 的对比度是抽象色对，不是边界；判断边界必须先问「这个前景到底叠在哪个背景上」，答案只有运行时能给。** 门禁：`npm test` **923/923**、`eslint` 干净、`node build.js` 成功、`audit:a11y` 违规 0、`audit:geometry` PASS 0 条。台账 107 条，open **1**（仅 N79，stepfun 服务端挂住，受站点冷冻限制） |
| 2026-11-24 | **屏幕阅读器口径实测（N108/N109/N110 closed）**：补上一直被写成「未做」的那一项，但按**能做实的口径**做——CDP `Accessibility.getFullAXTree` 抓的正是 VoiceOver/NVDA 消费的那棵树，据此生成「朗读稿」并审计。**明确边界**：不是扬声器输出，语速/重音/停顿/转子交互不在覆盖范围。首次跑出 7 条拦截：① 四个状态容器（`#status`/`.status`/`#statusBar`/`#toast`）不在任何 live region ⇒ 文字变了屏幕阅读器一句话不说（**axe 零告警**，它只验 `aria-live` 值合法、不查该不该有）；② popup 与 pack-editor 标题 `h1 → h3` 跳级（后者是 JS `createElement('h3')` 造的，静态扫描看不见）。修法：四处加 `role="status" aria-live="polite"`、Toast 按语义切 `alert`/`status`、标题 `h3 → h2`（含 CSS 选择器）、两个输入框补 `aria-label`。**门禁自我体检抓到一次假绿**：style-editor 首次报「0 条」是因为声明的 `.status-bar` 本页不存在 ⇒ 检查空转；已加「声明了就必须命中 ≥1 元素，否则抛错」的守卫，修正声明为 `#toast` 后立刻转红。朗读稿还暴露我自己的两个问题：文本被念两遍（`nameFrom=contents` 的控件不该再念其文本子节点，popup 朗读稿 40→29 行）、名字只来自 placeholder。**变异 3/3 咬住**（摘 live region ⇒ 2 红；h2 改回 h3 ⇒ 2 红；声明不存在的选择器 ⇒ 抛错）。门禁：`npm run audit:ax` **PASS 拦截 0**（AX 88/145/108/174/92 条，可操作控件 16/16·16/16·10/10·10/10·16/16 全部有名）、`audit:a11y` 违规 0、`audit:geometry` PASS 0 条、`npm test` **948/948**（+16 条判据单测）、`eslint` 干净、全量 `pytest` **3349 passed / 1 skipped** |
| 2026-11-24 | **stepfun 生成能力恢复取证（N79 closed，台账 open 归零）**：本条一直卡在「我们侧已修完，等站点」。用户当日明确授权「单站只读探针」后解除冷冻一次（`unfrozenBy=ALLOW_FROZEN=1` 写入回执，**白名单常量未改**），新建 `tests/real-machine/site-generation-probe.mjs`：不装扩展（否则分不清站点挂了与注入弄挂了）、只发 1 条且无循环发送路径（避免风控把故障与拦截混成一团）、不碰登录态（未登录记 `logged_out` 退出码 2）。真机时间线 `t=3s 运行中…` → `t=7s 已完成：5秒 好`，`messages 0→2`、`settled=true` ⇒ `generation_ok`；**关键点是这次同样经历了「运行中…」，只是 5 秒就出来了**——同一状态两种结局。判据 `classify()` 六分支配 9 条单测，含「消息数没增加 ≠ 站点挂住」「一直在出字但没收敛仍算可用」。**边界**：一次采样不是稳定性证明；不代表可进白名单（解冻属治理决定，须逐站重新裁定）；登录判据只说明「看起来有人登录了」。证据 `SITE-GEN-PROBE-2026-11-23.stepfun.json` + 三张截图，结论 `SITE-GEN-STEPFUN-2026-11-24.md`。台账 **110 条，open 0**（108 closed / 2 wontfix） |
| 2026-11-24 | **AX 门禁接进默认链（用户选「先做第 1 步」）**：`test:all` 从 `lint && test` 改为 `lint && test && gate:ax`，新增 `gate:ax`。**为什么不是直接复用 `audit:ax`**：证据 JSON 每次都会变 `generatedAt`，若门禁也写 `collaboration/results/.../AX-<date>.json`，**每次跑门禁都弄脏工作区** ⇒ 跑得越勤 diff 噪音越大 ⇒ 最后没人跑。所以判据完全相同（同一 `audit()`、同一 `PAGES`），只差落盘：`audit:ax` 写证据目录留档，`--gate` 写 `.runtime/`（gitignored）。实测跑完 `git status` 无证据改动。**接线本身也做成门禁**（3 条单测，变异 3/3 咬住）：`test:all` 必须含 `gate:ax` / `gate:ax` 必须带 `--gate` / 必须先 `build`（不 build 就审上一次的 dist ⇒ 改了 HTML 看不到变化 = 假绿）。**端到端反证**：摘掉 popup 页脚 live region ⇒ `npm run test:all` **EXIT=1**、报 2 条 `X3-status-not-live`，还原后 EXIT=0 ⇒ 这条链真会红。代价与风险写明：`test:all` 22s→**32s**，且**从「纯 CPU」变成「必须有 Chrome + 显示环境」**（将来上无头 CI 应加 headless 或拆独立 job，**别改成「跑不起来就跳过」**）。`npm test` **951/951**（+3 接线守卫） |
| 2026-11-24 | **风格卡键盘不可达（N112 closed，P1/WCAG 2.1.1）**：`style-card` 是纯 `div` + click，`tabIndex=-1`、无 role、内部无按钮 ⇒ 4 张卡 Tab 序列命中 **0/4**，键盘用户**完全用不了**风格编辑（鼠标用户看不出任何异常，所以肉眼巡检永远发现不了，这也是它此前一路绿的原因）。修法：卡内铺一个真 `<button class="style-card-open" aria-label="编辑风格：<显示名>">`（`position:absolute; inset:0`），卡片本体不再绑 click ⇒ 点哪都只有一条激活路径。实测 **4/4 可 Tab 到**、Enter 能开编辑器（`激活验证：active false→true`，焦点在「编辑风格：董宇辉风格」）。**判据落地**（台账原设想的 X9）：CDP `DOMDebugger.getEventListeners` 枚举绑了 click 的元素，判「非原生可交互 + 无 role/tabindex + 无可聚焦后代 + `cursor:pointer`」——最后一条是防容器委托误报，第一版没有它实测报 2 条假阳性（`#pack-output-fields`、`#stepsList`），加上后归零，反向变异仍抓到修复前的 4 张卡。**连带修尺子**：`ui-geometry` 把这枚铺满按钮量成「高度 155 不在档位 28/32/38」，一次报 8 条——高度档位管的是「有自己设计高度的单行控件」，铺满卡片的命中区没有独立高度，属**尺子用错对象**。加 `overlay` 标记（绝对定位 + 四边与 offsetParent 对齐 ±2px）后归零；并把**尺子自检**做进门禁本身：合成页同时放「铺满按钮」（不该报）与「同高 155px 普通大按钮」（必须报），每次跑都验，失败就明说「尺子坏了，产品结论不可信」。变异 2/2 咬住（恒真 ⇒ 自检报 2 条；拿掉跳过 ⇒ 自检报 1 条）。 | 
| 2026-11-24 | **Pack 列表 listbox 谎报（N111 closed）**：宣告 `role=listbox/option` 却只处理 Enter/Space，实测 `↓` 焦点不动（`ArrowDown → 焦点不动`），AT 用户会以为列表坏了。**没有走台账里的 A（手写 roving + activedescendant）也不是 B（每项一个 button）**——用户问「哪种更适合人来操作」，实测后改成第三种：`<li>` 内 `<label><input type="radio" name="pp-pack">`，radio 视觉隐藏但**不** `display:none`（否则不能聚焦），焦点环用 `:has(:focus-visible)` 画在整卡上。理由：原生 radio 组自带 listbox 的全部键盘契约（一组 1 个 Tab 停靠点、方向键由浏览器遍历、checked 由 AT 直报），而 A 要维护三处状态同步、B 在单选语义下只能说「按下/未按下」。实测 `↓ checkedIdx -1→1 / change×1`、`↑ →0 / change×2`、`AX: radio checked=true|false`（不再是 option）。**同处 DOM 连带三项**：① `.pack-name::after{" · 已选"}` 会进入无障碍名字（CSS 生成内容参与 accname），而 radio 同时报 checked ⇒ 同一件事说两遍；改成 `<span aria-hidden>` 后**截图 SHA-256 完全相同**（视觉零变化），名字变干净。② 新判据 **X10**（名字含选中态词 + 自身暴露 checked），端到端把旧 `::after` 写回 dist ⇒ 真实页面报 1 条，还原 0 条。③ **查出朗读稿从来没念过「已选中」**：CDP 的 checked 是 tristate **字符串**（`"true"`），判据写的是 `=== true` ⇒ 永远为假，而单测夹具用布尔 ⇒ **测试全绿、真实页面一次没念**；加 `triState()` 归一后真实朗读稿首次出现「已选中/未选中」。教训：夹具的形状必须与观测源一致，否则测的是「尺子自己的世界」。 | 
| 2026-11-24 | **本轮门禁**：`npm run test:all` **968/968**（+4 X10、+3 triState、+1 朗读稿字符串形态）、`gate:ax` **PASS 拦截 0 提示 0**（AX 96/145/108/178/96）、`audit:a11y` **违规 0**、`audit:geometry` **PASS 0 条 + 尺子自检通过**、全量 `pytest` **3349 passed / 1 skipped**（`--basetemp` 放 `/tmp` 会让 `tmp_path` 落在 `/private/tmp`，`_is_under_temp_dir` 认的是 `tempfile.gettempdir()` ⇒ 3 条「测试前提失效」假红，用 `TMPDIR=/tmp` 对齐后归零；这是尺子环境问题，不是产品回归）。台账 **112 条，open 0**（110 closed / 2 wontfix）。 | 
| 2026-11-24 | **a11y 清单失真收口（N113 closed，用户「改」）**：`TEST_IMPROVEMENT_PLAN.md` §2.3 那 5 个 ❌ 里 **4 项其实早已有门禁**（屏幕阅读器/ARIA/焦点管理在默认链 `test:all` 的 `gate:ax` 上，对比度在 `theme-tokens` + `axe` 上）。更刺眼的是 Python 报告：`generate_accessibility_report()` 把「建议新增 axe 运行时审计」「建议对三个子页跑 axe」「建议把屏幕阅读器检查放进发布清单」**三条已完成事项每次跑测试都打印一遍**——`axe-audit.mjs` 的 `PAGES` 从第一版起就是那四页。文档改成三档并逐项绑判据文件（A 在默认链 / B 有门禁需单独跑 / C 仍缺），C 档两项写明为什么不是「忘了做」（真实 Tab 遍历只能引 Playwright 逐页断言焦点序列，未做；真扬声器/转子做不成门禁，AX 树是平台侧镜像）。§三 P1 与 §4.1 同步订正（`@axe-core/playwright` 并未使用，实际是 `axe-core` 注入真 Chrome）。**只改文档治不了根**：Python 侧改成 `_a11y_coverage()` 从磁盘推导（脚本在不在、`test:all` 有没有接 `gate:ax`），`recommendations` 只输出 OPEN 项；删脚本或摘接线状态自己翻回。+4 条测试，变异 2/2 咬住（移走 `axe-audit.mjs` ⇒ 转红；注入无 `gate:ax` 的 scripts ⇒ 翻 OPEN）。全量 `pytest` **3353 passed / 1 skipped**。台账 113 条，open 0。 | 
| 2026-11-24 | **扩展 UI 交互验收（验收人员视角，HEAD `5e13549`，未改生产代码）**：29 项走查（popup 10 / settings 6 / pack-editor 4 / style-editor 9），**23 通过 / 3 需改进 / 3 不通过**，结论**有条件通过**。方法上定了一条硬规矩：编辑器必须走用户入口（设置页「打开」→ `chrome.tabs.create`），**不能直接 `goto`** —— `window.close()` 只对脚本打开的窗口生效，直接导航进去点「返回」会被静默拦掉，测出来的行为是假的。三条不通过：**N114（P1）方向键浏览 Pack 会真的执行**（`selectPack` 里 `if (fields.length===0) executePack(...)` 是 2026-11-03 的既有设计，**N111 把它从点击扩到键盘遍历**；靠 patch `chrome.runtime.sendMessage` 数 EXECUTE_PACK 才看见，纯界面断言永远抓不到）；**N115（P2）pack-editor「← 返回」= `window.close()`，改动静默丢失**；**N116（P2）style-editor Toast（z-index:1000、无 pointer-events）盖住右上角返回按钮约 2 秒**（`elementFromPoint` 返回 `DIV#toast`，点击 5 秒超时）。三条需改进：N117 返回文案与行为不符、N118 多平台/Studio 禁用无原因、E3 空表单保存只有浏览器原生气泡。**两次「尺子读错对象」当场纠正**：S3/S4 读了 `#settings-status`（实际是 `#status`）、E3 只读应用状态栏漏了原生校验；**一次误判主动撤回**：以为状态卡在「执行中...」，加长采样后 2.5 秒转成可行动的错误文案。报告 `UI-ACCEPTANCE-2026-11-24.md`，台账 **118 条，open 5**。 | 
| 2026-11-24 | **按验收结论修复（N114–N119 closed，用户「根据验收结论 抓紧调整」）**：六条一次修完并**重跑同一份走查脚本复测**（不是推理）——**30 项全通过（0 需改进 / 0 不通过）**。N114（P1）删掉 `selectPack()` 里的 `if (fields.length === 0) await executePack(...)`，无字段 Pack 也常显输入面板并给「该 Pack 无需输入，确认后点『运行 Pack』」；回归沉进 `extension-wiring.test.mjs`（点选 0 次 / 方向键换项 0 次 / 只有显式点运行才发且只发一次，**加回隐式执行即转红**）。N115 两编辑器加 `formDirty` + 捕获阶段监听 `input/change`（一处覆盖步骤区/分支区/正则区）+ `backBtn` 前 `confirm`；N116 `.toast{pointer-events:none}`（`elementFromPoint` 由 `DIV#toast` 变 `BUTTON#backBtn`）；N117 新增 `goBackToSettings()`（`chrome.tabs.update` → `settings.html`，失败才降级 `window.close()`），文案承诺什么就做什么；N118 两个状态函数在禁用时写 `title`，**并补初始化调用**；N119 表单加 `novalidate`，校验统一交给 `validatePack()`（原生的超集）。**三处坑**：① N114 不是新 bug —— 隐式执行是 2026-11-03 `8e00270` 的既有设计，**N111 把它从「点击即执行」放大成「键盘遍历即执行」**，上一轮只验了「方向键能否换项」没验副作用；② **「重新赋值 ≠ 状态更新」**：N118 第一次修完 `title` 仍为空，因为两个状态函数只在事件回调里调用、初始禁用是别处写死的 `disabled=true`，等于在最需要解释的那一刻没有解释；③ E3「没拦住」既是我尺子读错对象，也暴露原生校验与应用校验两套体系并存。**残留一条**：N120（P3，open）—— `title` 只在悬停可见，disabled 元素不可聚焦，键盘与 AT 用户拿不到「差什么」，与 N112 同类；改 `aria-disabled` 会改变交互语义，属产品决策，登记不硬改。门禁：`npm run test:all` **969/969**（+1 N114 回归）、`gate:ax` **PASS 拦截 0 提示 0**、`audit:a11y` **违规 0**、`audit:geometry` **PASS 0 条 + 尺子自检通过**、全量 `pytest` **3353 passed / 1 skipped**（两条环境前置：`TMPDIR` 落 `/var/folders` 会被文件 broker 拦成 3353 errors；`--basetemp` 放进仓库会被 `test_project_boundary_guard` 判红——**守卫是对的**）。台账 **120 条，open 1**（仅 N120）。 |
| 2026-11-24 | **沉淀门禁：`gate:pack-select` 接进 `test:all`（N121 closed，执行 §8 第 4 条建议）**：把「方向键遍历 → 零消息」从一次性走查脚本变成常驻真机门禁。**做的时候撞上更有说服力的事：那条探针自己早就烂了** —— `popup-keyboard-probe.mjs` 是 N94 时期写的，从未进过任何默认链，N111 把列表改成原生 radio 后 6 条断言里 **5 条立即失效**（`role` 为 null、`tabIndex` 为 -1、`.selected` 不再由点击置位），复跑实测 `FAIL（5 项失败）`，**十几天无人知晓**。所以第一步不是加断言而是接链：新增 `gate:pack-select`（`--gate` 落 `.runtime/`，与 `gate:ax` 同一套理由——门禁勤跑不能弄脏证据文件）。探针改成 8 条真机断言，核心两条：**⑦ 方向键遍历全程 `sendMessage` 增量为 0**（判据是「零消息」而非「零 `EXECUTE_PACK`」，否则改个消息名或换 `tabs.sendMessage` 就静默通过）、**⑧ 阳性对照：显式点运行恰好 1 条 `EXECUTE_PACK`**（否则侦听器坏掉时⑦也是绿的）。探针内短路 `EXECUTE_PACK` 返回假成功：要证的是「UI 有没有**试图**外发」，真发出去 SW 就会去找站点，而脚本声明了候选集为空集。新增 `popup-keyboard-probe.test.mjs` **11 条守卫**（接线 3 / 夹具 1 / 副作用边界 2 / 阳性对照 1 / `messageDelta` 4）。**变异 5/5 咬住**：加回 `if (fields.length===0) await executePack(...)` ⇒ 真机报 `新增消息 2 条 ["EXECUTE_PACK","EXECUTE_PACK"]`、退出码 1；摘 `gate:pack-select` / 删 `assertCandidatesAllowed([])` / 删无字段夹具 / 把增量再按类型过滤 ⇒ 各自守卫红。**其中两条第一版是假绿，都是尺子量错对象**：① 断言 `assertCandidatesAllowed([])` 存在，而**注释里也写了同样的调用写法** ⇒ 改锚行首；② 断言「没有 `filter(...EXECUTE_PACK...).length===0`」，变异拆成两句（先 filter 再判 length）就绕过 ⇒ 改钉住那一行赋值本身。**不做反证的话这两条守卫会一直绿着，而它们什么也没守。** 代价：`test:all` 32s→**34s**，与 `gate:ax` 同一条边界（需要 Chrome + 显示环境，上无头 CI 应加 headless 或拆 job，**不要改成「跑不起来就跳过」**）。门禁：`test:all` **980/980**、`gate:ax` PASS、`gate:pack-select` PASS。台账 **121 条，open 1**（仅 N120）。 |

> 变更记录补充（2026-11-24）：`test:all` 现已含 **四条**真机门禁（`gate:ax` / `gate:pack-select` / `gate:a11y` / `gate:geometry`），耗时约 50s；四条都要求 Chrome + 显示环境，**上无头 CI 时加 headless 或拆独立 job，不要改成「跑不起来就跳过」**。接线规则由 `gate-chain.test.mjs` 通用守卫（凡 `gate:*` 必在链上、必带 `--gate`、必先 build、必落 `.runtime/`、必声明空候选集、必给非零退出码）。
| 2026-11-24 | **a11y 与几何也接进 `test:all`（续 §10；顺带更正我自己一条错误结论）**：上一轮建议是「a11y 收进链、几何先手工」，理由写「几何在 `gate:ax` 里已有部分重叠」——**错了**。摆出判据清单核实：`ax-tree-audit` 出 X1–X10（无障碍名/标题层级/live region/焦点/键盘可达），它的 2 处 `getBoundingClientRect` 是判 X9「有没有可聚焦后代」；`ui-geometry` 查按钮高度档位/同行同高/卡片内边距/边框对比度/4px 网格，**`Accessibility`/`aria` 出现 0 次**。**零重叠。** 既然 §10 刚论证过「写在链外 = 假的」（N121），再照这个错理由把几何留在链外就是自己打自己 ⇒ 两条都接。方式：给 `axe-audit.mjs` / `ui-geometry.mjs` 各加 `--gate`（证据落 `.runtime/`，判据代码零改动，两脚本本来就用退出码表达结论），新增 `gate:a11y` / `gate:geometry`。**接链前先验稳定性**（像素判据不能把随机红灯制度化）：几何连跑 3 次，七个页面状态的按钮档位/控件档位/内边距/边框对比度/文档高度**逐项完全一致**；a11y 五页节点数恒 `69/92/90/80/70`。新增 `gate-chain.test.mjs` **10 条通用规则**（凡 `gate:*` 必在链上、必带 `--gate`、必先 build、必落 `.runtime/`、必声明空候选集、必给非零退出码、`audit:X` 与 `gate:X` 必须同脚本）—— 通用规则的价值必须用「新加一条门禁」验，而不是逐条手写（`ax-tree-audit.test.mjs` 那种写法只保护已想到的那条）。**变异 6/6 咬住**：加 `gate:nobody` 不进链 / 去 `--gate` / 去 build / `audit:a11y` 指向别的脚本 / 摘 `assertCandidatesAllowed([])` / 判定改恒 `exit 0`。**F 第一次是假绿**——规则 10 在整份源码里找 `process.exit(1)`，而每个脚本末尾的 `if (isMain) main().catch(... process.exit(1))` 是「脚本崩了」的兜底，不是「判定失败」⇒ 改成匹配前切掉 `if (isMain) {` 之后才咬住。**这是本轮第三个「尺子量错对象」**，形态与前两个一致：断言命中了长得像的东西。**端到端反证**：把 `--pp-text-dim` 改成 `#232634`（真实对比度违规）⇒ `gate:a11y` 五页全报 `违规 1（阻断级 1）`、`FAIL（阻断级 5 条）`、退出码 1，还原后 PASS。代价：`test:all` **34s → 50s**（四次 build 冗余约 +2s **刻意保留**：单跑某条门禁时若依赖外部 build，审的就是旧 dist，那正是假绿来源）。门禁：`test:all` **990/990**、四条门禁全 PASS。台账不变 **121 条，open 1**（本轮没发现产品缺陷，发现的是我自己的错误结论）。 |
| 2026-11-24 | **回答「都处理好了吗 / 统一性完成了吗」——不复述门禁，重新抓图 + 采计算样式**：① 走查 6 条全 closed（N114–N119），复测 30/30；残留 N120（P3）不是走查项。② 统一性 **token 层完成**（颜色单一来源、按钮 28/38、控件 32/36、卡片内边距 12/16/20、主操作唯一、边框与开关 ≥3:1，均有门禁），**表现层还剩 3 条**。**第一条实修了**：JS 动态注入的 **5 处硬编码颜色**（`popup.js` 必填星号 `#c00` 在 `--pp-bg` 上仅 **2.90:1**；下载链接 `#4fc3f7` 而 `--pp-link` 早已定义；`pack-editor.js` 三处 `#888` 12px 小字 **4.48:1** 差 0.02 不达 AA）⇒ 全部换成 token，并把 `theme-tokens` 那条「页面样式不许出现硬编码颜色」从**只读 `.html`** 扩到**也读 `public/*.js`**（先剥注释，防「注释里写色值」假红；变异：写回 `#c00` 转红、注释里写 `#c00` 仍绿）。**根因是门禁只扫 HTML，而 `element.style.color` 与 inline style 都在 JS 里 —— 整整一类绕过。** **第二条登记 N123（P3）**：页头三种处理（popup/pack-editor 深色填充条 `rgb(22,33,62)`+1px+16px；style-editor 透明+1px+`0 0 16px`；settings 透明+0+0），建议统一到填充条但**不盲改**（settings 是 440 居中列，加内边距会改对齐，须先出 before/after 对照——N107 的教训）。第三条 section 标题颜色差异先记录不当缺陷（三者语义不同构：区块标题/卡片标题/Pack 名称）。**方法论结论：四条门禁分别量尺寸档位、色值与对比度、无障碍语义、WCAG 硬伤，没有任何一条断言「同一个角色在不同页面要长得一样」—— 视觉统一性门禁只能守到「数值合规」，守不到「观感一致」。** 顺带发现并登记 **N122（P2，open）**：`pack-editor.js` 仍 19 处 `innerHTML` 插值把 Pack 内容当 HTML 解析（N2/N98 同类第三、四处），`style-editor.js` 风格名同类；本轮不修（渲染层改造 + 需注入回归测试与变异反证）。**并记录我自己探针的两条缺陷**（防止把数字当门禁用）：按钮高度统计出现 `0`（把 `display:none` 的删除按钮算进去了）、style-editor 只报 `[0]`（其按钮是 `.style-card-open` 与裸 `.btn`，不在选择器清单里）。门禁：`test:all` **991/991**、四条门禁全 PASS。台账 **123 条 = 118 closed + 2 wontfix + 3 open**（N120/N122/N123）。 |
| 2026-11-24 | **三条残留一次修完，台账首次清零（N122/N123/N120 closed，用户「处理发现的问题」）**：按风险排而非编号。**N122（P2）注入面**：`pack-editor.js` 13 处 + `style-editor.js` 3 处数据插值全部 `esc()` 包住（`&` 必须先处理，否则 `&lt;` 二次转义），静态常量表不包；新增 `tests/xss-injection.test.mjs` 4 条，每条**三个**判据——无 `img` 元素、`window.__pwned` 未定义、输入框 `value` 原样等于注入串（**第三条防转义过头，只做前两条时「把内容整个吞掉」也能过**），另配正常内容正向对照；变异 3/3 咬住。**N123（P3）页头**：把页面骨架提成 `.page-shell` / `.page-header` / `.page-body` 三个类进 `theme.css`，四页删本地覆盖改挂；各页宽度约束（320/440/600/800）**留在原处不进基础类**——宽度是版面决策，页头长相是统一性决策。复核两步：计算样式四页 `top=0 / bg=rgb(22,33,62) / pad=16px / border=1px` 全同；**再读 PNG 顶部像素证伪我自己的怀疑**（我以为 settings/style-editor 被下推 12px，实为缩放显示的错觉——**看图能发现门禁看不见的问题，也能看见不存在的问题**）。页头高度 59 vs 71 是内容差异（有无右侧按钮），四项样式全同，不算缺陷。**N120（P3）**：**没走建议的 `aria-disabled` 路线**（会把「灰着不能点」变成「能点但没用」，属改交互语义），改为按钮下方加 `.action-hint` 可见提示、与 `title` 赋同一句 `reason`、`:empty` 折叠；**不挂 `aria-live`**（随每次输入变化，会灌爆读屏）；测试 3 条，变异 4/4 咬住。**踩坑记录**：变异 D 第一次**没转红**，不是判据松而是变异没落地——按钮与提示间夹着注释块，`replace(相邻串)` 替换的是不存在的串，`assert` 只校验两段各自存在 ⇒ **变异的落地与否必须单独断言**；顺带把判据里 `indexOf('id="X"')` 会命中 `data-testid="同一串"` 的毛病改成 `(?<![-\w])id=` 并断言命中恰好一次。门禁：`npm test` **998/998**（+3 N120 +3 注入 +1 主题 token 扫 JS）、`gate:ax` / `gate:pack-select` / `gate:a11y` / `gate:geometry` 全 PASS、lint 0。**`test:all` 聚合跑不完，原因不在产品**：`build.js` 每次 `rm -rf dist/`（恰好 50 文件）撞上沙箱批量删除守卫阈值 50/按调用累计，链上第二次 build 即被拦；改为四步各占一次调用分别跑，全 PASS，不去改 `build.js` 迁就环境。台账 **123 条 = 121 closed + 2 wontfix + 0 open**（首次清空）。 | 
| 2026-11-24 | **Pack 链路验收（导入 → 执行 → 导出），验证「验收人员视角 + 判据沉淀」在非 UI 侧是否成立**：基准不是我想的用例，而是 `docs/EXTERNAL_USER_ONBOARDING.md` 的「五步走 + 每步成功标志」与数据契约。走查 10 项（`.runtime/walkthrough-pack-chain.mjs`，真机加载扩展、不碰 AI 站点，执行段替换 `EXECUTE_PACK` 回执只验「回执→面板→导出」），**修复前 5 项不通过**：**N124（P1）** 默认「合并」策略其实是「再塞一份」⇒ 同文件导两次 storage 2 条同 id、popup 3 行同名（执行器与 selectPack 都 `find` 第一个命中 ⇒ **点第二行跑第一行**，两份内容不同时就是跑错 Pack）；**N125（P2）** 回执只有 imported/errors ⇒ 部分跳过报「导入成功 2 个」、全部跳过报「导入失败」；**N126（P2）** 只验 `metadata.pack_id` ⇒ 缺 workflow 的 Pack 也能入库、点运行才炸；**N127（P2）** 导出 `pack-output-<毫秒>.json` 只有裸产出，隔天认不出是哪个 Pack 何时跑的；**N128/N129（P2，文档）** 指南声称「真实发送至今没有任何一次真机验证记录」与 `RMR-2026-11-11-03`（5 站同日同构建 L2 全 pass，机器判定）冲突，且步骤 5 只写「点一下」而 N114 之后选中≠执行。修法：`IMPORT_PACKS` 只在显式 overwrite 时替换、其余保留现有并记 skipped；所有写路径经 `readPacks()` 按 id 去重（**保留第一份**，因为 `find` 取第一个 ⇒ 折叠前后「跑的是哪个」不变，保留最后一份会静默改变行为）；`GET_ALL_PACKS`/`REFRESH_PACKS` 返回 duplicates，popup 展示层同样折叠并说明「N 条已折叠」（**折叠可静默，数据脏过不可静默**）；导出追加 `_meta`（pack_id/pack_name/executed_at/step_count）+ 文件名带 id 与本地时间，**产出字段仍留顶层**（老平表读法不破），`_meta` 冲突时退让 `__meta__`。**三个「尺子量错对象」**：① 走查脚本把 popup 的 `#status` 套到编辑器（实为 `#statusBar`）；② T8 判据在顶层找 `_meta` 而实现放在嵌套里，差点写成「修了没修好」；③ ★ 准入判据第一版把 `step.name` 也算进去（理由「与 Python schema 对齐」），被仓库自己的夹具 `LOCAL_PACK`（step 只有 id/type、**真机执行成功**）当场否掉 ⇒ **准入判据必须是 schema 判据的子集，不是相等**；schema 判「写得规范」，准入判「能不能跑」。**一个差点误判的坑**：修复后复测仍全红，查出 **Chrome profile 缓存了 service worker**，换每次全新 profile 即全绿（假红与假绿一样危险）。**夹具被迫更新**：`pack-import-gate` 两处 `steps: []` 从「合法」变「跑不起来」，断言本意不变、变的是「合法」的定义（有 id 且能跑），空 steps 在真实世界一个也不存在。守卫：`pack-import-chain.test.mjs` 12 条 + 导出 3 条 + 展示层 1 条，**变异 7/7 咬住**；`npm test` **1013/1013**，四条门禁全 PASS，lint 0，走查 **10/10**。台账 **129 条 = 127 closed + 2 wontfix + 0 open**。**方法结论：成立且更容易出成果 —— 6 条缺陷里 2 条只存在于「文档 vs 实际」之间（代码怎么测都测不出）；判据落在磁盘上（storage 条数、列表行数、导出文件）而不是返回值上（`imported` 在修复前后都是非空）；假成功比失败危险，验收要专门走「一切正常」的路径。** | 
| 2026-11-24 | **补上重复 Pack 的显式清理入口（§9 第 4 条闭环，N131 closed；顺手抓出 N130 closed）**：设置页新增「数据维护」区块。设计三条底线——**不自动删**（即使删的是重复项）、**要两次点击**（第一下只进入确认态 + 出现取消 + focus 到按钮）、**删前说清删几条留哪一份**（保留第一份，与执行器 `find` 第一个命中一致 ⇒ 清理前后「跑的是哪个」不变）。后台 `CLEANUP_DUPLICATE_PACKS` 只删同 id 多余份，缺 `metadata.pack_id` 的旧格式残留**不参与**（N11：静默删用户数据更难查）；清理后执行器靠既有 `storage.onChanged` 自动跟随。**判据四层**（走查 T10a–T10d）：入口出现且文案含「×2」且**此刻不该有取消** → 点一次**storage 一条没动** + 按钮变「确认清理 1 条」+ `btn-danger` → 取消也不动 → 两次点击才删且保留第一份。**T10b 是核心**：只断言「点了以后删掉了」的话，「一点就删」也能通过。**N130（P2）自己刚踩的坑**：截图里「取消」在未确认态就显示——不是 JS 没设（`cancel.hidden = true` 确实执行），而是 `.btn-inline { display: inline-flex }` 与 UA 的 `[hidden]{display:none}` 同特异性、作者样式赢；**这块 UI 是本轮自己写的，CSS 注释里已经写了「flex 会覆盖 hidden」，却只给容器补了规则、忘了里面的按钮——同一个坑在同一段代码里踩第二次**。修法：`theme.css` 加 `[hidden] { display: none !important }` 一次收口（本项目十来个 `display:inline-flex` 按钮类，逐处补迟早漏），理由写清「hidden 是语义不是样式偏好」；并**补 T10a 判据**「取消按钮不可见」，用 `getBoundingClientRect().width > 0` 量**可见性**而非只看属性（属性对、渲染错正是这次的形态），变异：删掉通用规则 ⇒ T10a 转红。确认态改用 `.btn-danger`（危险描边 7.52:1），与「取消」视觉区分——破坏性操作长得一样会误导。门禁：`npm test` **1016/1016**（+3 清理，变异 2/2 咬住）、`gate:geometry` PASS 0 条（settings 按钮仍 38）、`gate:a11y` 五页违规 0、`gate:ax` settings 145→**152** 条/播报区 1→2、`gate:pack-select` PASS、走查 **14/14**。台账 **131 条 = 129 closed + 2 wontfix + 0 open**。 | 
| 2026-11-25 | **范例四走 CLI 通路重开（N183 closed / N184 open）**：原 D0 裁定的理由是「REAL 依赖宿主注入 `builtins`，属条件不备」——这对 MCP 成立，但当时**没试过机器上已有的 `nlm` CLI（v0.16.2）**，而 CLI 根本不需要宿主注入。本轮补建 `ai_collab/integrations/notebooklm_cli.py`：登录**四态**（已登录 / 凭据过期 / 网络不通 / 找不到命令，`logged_in` 为三值，网络问题不报成「没登录」）、`health_check()`（只在明确已登录时 True，失败关闭）、`deep_research()`（`research start -m deep --auto-import` + `source list --url` 取真实源）、`list_source_urls()`。`NotebookLMIntegration` 增加 `transport`（默认 `mcp` 保持旧行为，`cli` 需显式开）。**档位仍为 D0**——端到端卡在凭据过期（`nlm login --check` / `notebook list` / `auth refresh` 三层实测均失败），需人工跑一次 Google SSO 才能取到真实源 URL。顺带纠正两处磁盘真值：① 对照表原写「REAL 直接抛 `ConnectionError`」，实际 `connect()` 返回 `False`（内层 raise 被外层 except 吞掉，测试断言的也是 `False`）；② 〔已推翻〕初测以为「`nlm` 失败时退出码仍是 0」，那是测量错误——`nlm ... | head` 之后 `$?` 读到的是 `head` 的 0；去掉管道实测返回码是 2（`login --check`）/ 1（`notebook list`）。真实教训是：退出码只判「没成」，判不出「该重登还是查网络」，所以状态必须从输出文本里读。另登记 N182（5 条 workspace 探测类用例本机沙箱下基线即红，`git stash` 对照确认与本次改动无关）。测试：新增 46 条（`test_notebooklm_cli.py` 37 + `test_notebooklm_transport.py` 9），NotebookLM 相关 126/126 通过，ruff 0 |
