# 交互链增补：真人看不见的「背后事件」层（2026-11-29）

## 0. 这份报告补的是什么

- 来源：`RESULT-UI-HUMAN-INTERACTION-CHAINS-2026-11-29.md`（91 条链）与 `RESULT-UI-INTERACTION-ISSUES-2026-11-29.md`（界面层问题清单）。
- 那份清单的**方法论盲区**：它按「真人意图 → UI 动作 → 执行链路 → 交付物」枚举，其中「执行链路」一格只写了函数名，是**黑盒**。它能量界面层的故障（控件有没有、文案对不对），量不到「界面全绿、背后事件坏了/没验证」这一类。
- 本增补版打开黑盒：对每条链补出**触发了哪些后台 handler、哪些隐藏状态机/判据、哪些异步等待与重试、哪些跨会话持久化、哪些失败被吞或假成功**。
- 用户 2026-11-29 的登录盘问是这次下钻的样板：登录事件表面是「点一下、看到已登录」，背后是探测→四级判据→时间线因果→持久化四层（见 §2 P12/P13）。
- 证据：全部来自当前工作树源码，带 `文件:行号`。
- **2026-11-29 收口**：H-01/H-02、H-03、H-04/H-07、H-06/H-08 均已按用户裁定修复并验证；H-05 为口径校准（取消不确认=有意设计，非缺陷）。**增补版 8 项全部处置完毕**（7 修 + 1 校准）。

## 1. 分层模型：交互的冰山

| 层 | 真人看到的 | 背后发生的事 | 清单是否覆盖 |
|---|---|---|---|
| ① 界面动作 | 点、勾、输入、展开 | DOM 事件、按钮启用态 | ✅ 原报告已枚举 |
| ② 消息/API | 状态栏转一下 | `runtime.sendMessage` / `fetch`，后台 handler | ⚠️ 只写了消息 type |
| ③ 状态机/判据 | 「已登录」「成功」几个字 | 多级判据、重试语义、异步轮询、三阶段 | ❌ 完全没写 |
| ④ 持久化/跨会话 | 「下次还在」 | storage 键、Cookie 罐、冷启动自检 | ❌ 完全没写 |
| ⑤ 失败语义 | 有时报错有时不报 | 失败被吞、降级、假成功、静默跳过 | ❌ 完全没写 |

**关键教训**：②③⑤ 的缺陷不会在界面层暴露——界面能同时是「全绿」和「假的」。N231/N232 正是这种：UI 能勾选、能点开，背后「发送→取回回复」从未验证。

## 2. 逐链背后事件映射（按风险分级）

标记：🔴 = 界面看不到但会坏（真缺陷）｜🟡 = 有隐藏语义，用户看回执才知情｜⚪ = 背后简单，无隐藏风险

### 2.1 popup（23 条）

| 链 | 背后事件 | 隐藏状态机/判据 | 持久化 | 失败语义 | 级别 |
|---|---|---|---|---|---|
| P01 打开弹窗 | 5 路并发初始化（Pack/平台/风格/Notebook） | dedupePacks 折叠重复 | 读 `packs`/`pp.soulProfile` | 风格加载失败回空列表+原因 | ⚪ |
| P02 进设置 | `openOptionsPage` 失败降级 PageNav | — | — | 双重降级 | ⚪ |
| P03 刷新 Pack | storage 读→去重→重建，保留草稿 | 120ms 去抖另见 P23 | 读 `packs` | 状态栏区分刷新/失败 | ⚪ |
| P04 开 Pack 编辑器 | PageNav.openOrFocus | tabId 登记表 | `pp.openPages`(session) | 缺 PageNav 降级 tabs.create | ⚪ |
| P05 选 Pack | 存上个 Pack 草稿→读字段 | 草稿 Map | 读 `packs` | — | ⚪ |
| P06 填输入 | 动态字段，切 Pack 前存草稿 | `packDrafts` | 内存 | 刷新不丢草稿 | ⚪ |
| **P07 运行 Pack** | `EXECUTE_PACK`→`packExecutor.execute()`（SW:359-409） | **多步状态机**：顺序/分支两套流程；`fresh_session` 重置会话；分支求值 `BranchEvaluator`；`on_error` 跳转；`maxIterations=steps×3` 防环 | `packs`/`runHistory` | 🔴 **分支路径失败不抛异常**（:695-735 vs 顺序 :638-640），可能把失败 Pack 回成 `completed`；`ai_models` 静默不生效；历史记账失败仅 `console.warn` | 🔴 |
| P08 看产出 | 按步骤识别成品/中间产物 | `<details>` 默认态 | — | 未登记字段有标记 | ⚪ |
| P09 复制 | clipboard + fallback | — | — | 失败有提示 | ⪝ |
| P10 导出 JSON | 产出+`_meta`→Blob | — | — | — | ⚪ |
| P11 展面板 | aria-expanded↔hidden 同步 | — | — | — | ⪝ |
| **P12 看平台就绪** | `PROBE_MULTI_PLATFORM_STATE`（SW:746-795）→ 逐 tab `PROBE_LOGIN`（CS:296） | **四级登录判据**：URL 认证路径→可见登录弹窗(≥200×150)→退出登录正向→登录提示/CTA 负向→输入框弱正向；`loggedIn:null`=「探测不了≠未登录」 | 无（纯运行时） | 🟡 探测失败按「都不知道」渲染，不猜 | 🟡 |
| **P13 打开/去登录** | `OPEN_PLATFORM_TAB`（SW:801-824）→ 复用或新建 tab | 2.5s 后重探；白名单校验（冻结站打不开） | `activeTabs`(内存) | 异常统一 success:false | 🟡 |
| P14 勾平台 | 按钮启用态 | — | — | 缺勾选有原因 | ⪝ |
| P15 填主题 | 按钮态 | — | — | — | ⪝ |
| P16 选 Soul 风格 | 无后台消息 | 执行时两层兜底 `dongyuhui` | `pp.soulProfile` | 🟡 storage 写失败被空 `catch{}` 吞（不影响本次执行） | 🟡 |
| **P17 多平台共创** | `EXECUTE_MULTI_PLATFORM`（SW:714-740）→ `executeFullWorkflow` | **三阶段**：并发注入(`Promise.allSettled`,180s,20字阈值)→`/api/consensus/generate`→`/api/soul/inject`；逐 tab `sending/response_collected/invalid_response/failed` | 读 `promptPackSettings` | 🟡 明确拒绝 mock 回落；但「未开/被停用平台」靠 `missingPlatforms`/`skippedDisabledPlatforms` 静默少算，只看回执才知情 | 🟡 |
| P18 展 Studio | aria 同步 | — | — | — | ⪝ |
| P19 勾产物类型 | 7 类勾选 | — | — | — | ⪝ |
| P20 填焦点 | 随请求传 focus | — | — | — | ⪝ |
| **P21 生成 Studio** | `GENERATE_STUDIO_ARTIFACTS`（SW:419-439）→ 每类型串行 `generateArtifact` | **四态+240s轮询**：`success`=真产物有链接；`pending`=已提交仍在生成、仍给链接；`simulated`=后端自述 mock（旧版兼容）；`error`=无笔记/非法类型/不可达等多 mode。真正 CLI 子进程在后端 `nlm_studio.py`，扩展内无法直调 | 无 | 🟡 曾「绿勾零产物」已修；但 `downloadArtifact` 的 mock 回落（:840-847）是残留假成功 | 🟡 |
| P22 下载产物 | 只给 `^https?://` 建链接 | pending 也建「生成完成后可下载」 | 无 | 相对路径/伪协议不进 href | ⪝ |
| P23 跨页同步 | `storage.onChanged`→120ms 去抖→loadPacks | 仅状态栏无 `.error` 才覆盖为「已同步」 | `packs` | 防「失败说成已同步」的假绿 | ⪝ |

### 2.2 settings（23 条）

| 链 | 背后事件 | 隐藏语义 | 持久化 | 失败语义 | 级别 |
|---|---|---|---|---|---|
| S01 加载设置 | 4 路初始化 | — | sync/local | — | ⪝ |
| **S02 切平台开关** | change 只置脏，保存才写盘 | 🔴 **写了 storage.sync 但后台运行时从未生效**：`SETTINGS_UPDATED` 在 SW 只 log（:706-709），`settings-handler.js` 全仓无引用 ⇒ `globalThis.settingsHandler` 恒 undefined ⇒ 执行器拿到 `platforms={}` ⇒ `isPlatformEnabled` 对空表 fail-open 全部放行 | `promptPackSettings`(sync) | 🔴 **假成功**：界面说「已保存」，关掉的平台在多平台共创里仍会被注入 | 🔴 |
| S03-S05 纠偏 | blur→clamp，攒说明 | 保存时说明跟随结果 | — | 超范围夹回并说明 | ⪝ |
| **S06 保存设置** | validate→`storage.sync.set`→`SETTINGS_UPDATED` | 执行参数（超时/重试/延迟）同样因 SW 空处理而从未应用到执行器，只是默认值恰好相等所以不可观测 | `promptPackSettings` | 🟡 后台通知的 reject 被空 `catch{}` 吞 | 🟡 |
| S07 查重复 | `REFRESH_PACKS`→dedupePacks | 「自动」=进页面查一次，无轮询 | 读 `packs` | 后台无响只写状态栏 | ⪝ |
| S08-S10 清理重复 | 两段确认→`CLEANUP_DUPLICATE_PACKS` | 直接读原始 packs（不预折叠）才能测出重复；保留第一条 | 写 `packs` | 无重复时回 0 并复查真实态 | ⪝ |
| S11 加载历史 | `GET_RUN_HISTORY` | **容量**：20 条/256KB 每条/2MB 总量；从最老瘦身，保 `history[0]` | 读 `runHistory` | 🟡 `RUN_HISTORY_LIMIT=20` 前端硬编码复制，与后端有漂移风险 | 🟡 |
| S12-S13 导出历史 | buildRunExport/Bundle | 产出被截的条数写进 summary | — | — | ⪝ |
| S14-S16 清空历史 | 两段确认→`CLEAR_RUN_HISTORY` | — | 写 `runHistory` | 记账失败仅 console.warn | ⪝ |
| S17-S19 复制命令 | clipboard | — | — | — | ⪝ |
| **S20 重检高级能力** | fetch 本机 3 个 API（3s超时） | 成功判据严格 `ok && state==='detected'`；失败清残值防「旧绿」；研究卡固定「未检测」（本机探针 7.65s>3s）；后端探针超时 3s < 子进程 5s | 无 | 🟡 超时/异常统一降级 unknown；CLI 探针只判 `which` 不验登录态 | 🟡 |

### 2.3 pack-editor（32 条）— 高价值缺陷密集区

| 链 | 背后事件 | 隐藏语义 | 持久化 | 失败语义 | 级别 |
|---|---|---|---|---|---|
| K01 打开 | `GET_ALL_PACKS`→render | 🔴 忽略回执里的 `duplicates`/`unrecognized`，后台折叠对编辑器用户零感知 | 读 `packs` | — | 🔴 |
| K02 返回 | 脏确认→`PageNav.leaveEditor` | backBtn 已有 `confirmLeaveIfDirty()`（:953），返回丢改动会问——这条已覆盖；唯一残留是**直接关标签页无 `beforeunload`**（见 H-05 校准） | — | — | ⚪（返回已覆盖）|
| K03 刷新 | `REFRESH_PACKS`→loadPacks | — | 读 `packs` | 失败停在「刷新失败」不假成功 | ⪝ |
| K04-K08 新建/编辑/删/勾选 | CREATE/UPDATE/DELETE_PACK | 删除按 id 连历史重复一起删；默认 Pack 勾选禁用 | `packs` | — | ⪝ |
| K09 元数据 | input/change→markDirty | — | — | — | ⪝ |
| K10-K11 兼容命令 | 本地拼命令→clipboard | 空目标版本拒绝执行并聚焦 | — | — | ⪝ |
| K12-K22 步骤/分支编辑 | updateStepField/Branch/Regex→syncStepsToJson | 🟡 改字段名后卡片头不即时更新（不重渲染）；校验只查 id/target_step/regex pattern，**不查 step.type/output_field** | — | — | 🟡 |
| K20-K21 正则测试 | `testRegex()` 本地跑 | — | — | 匹配/未匹配/错误 | ⪝ |
| K23 展开 JSON | 只 steps→JSON | 覆写 textarea 为 `{steps}` | — | — | ⪝ |
| **K24 手工编辑 JSON** | change→`parseStepsFromJson`→renderSteps→**又 syncStepsToJson 回写** | 🔴 回写环抹掉用户写进 workflow 的**任何顶层扩展字段**（version/meta），无提示；`workflow.steps` 非数组会抛；解析失败只 console.error | — | 🔴 静默数据丢失 | 🔴 |
| **K25 保存 Pack** | `validatePack`→CREATE/UPDATE_PACK | 🔴 CREATE/UPDATE 后台**无任何 schema 校验**（`packRunnabilityError` 只用于 IMPORT），validatePack 又只查 id 不查 type ⇒ 可存下跑不起来的 Pack | `packs` | 🔴 粘贴后立刻点保存的竞态：校验旧 steps 却提交未经校验的 textarea | 🔴 |
| K26 校验反馈 | markFieldError+聚焦 | — | — | — | ⪝ |
| K27 取消 | closeEditor 无条件清表单 | **有意设计非缺陷**：取消=显式放弃，不该再问（同 style-editor.js:618-622 注释口径）。用户主动点「取消」就是要丢弃 | — | 符合预期 | ⚪ |
| K28-K29 导出 | EXPORT_PACKS→download | — | — | — | ⪝ |
| K30 选导入文件 | FileReader→JSON.parse 只查语法 | 「什么算 Pack」判定权交后台 | — | 畸形归类 | ⪝ |
| K31-K32 确认导入 | IMPORT_PACKS | merge/缺省=保留现有；overwrite 才替换；`foldedDuplicates` 回报；`packRunnabilityError` 校验 steps[].id/type；`classifyImportError` 的 duplicate 分支按当前后台走不到（诚实注释） | `packs` | 幂等，跳过有说明 | ⪝ |

### 2.4 style-editor（13 条）— 无 runtime 通道，全走本机 HTTP

| 链 | 背后事件 | 隐藏语义 | 持久化 | 失败语义 | 级别 |
|---|---|---|---|---|---|
| T01 加载风格 | `GET /api/soul/styles` | 后端契约 `{styles,total}` | SQLite `custom_styles` | 后端不可达空态+启动命令 | ⪝ |
| T02-T03 复制命令/重试 | clipboard / reload | — | — | — | ⪝ |
| T04 预设只读 | 前端禁用+**后端强制**双保险 | 后端 `WHERE is_preset=0`，绕过前端也改不动 | — | — | ⪝ |
| T05-T08 编辑 | markDirty | 表单捕获阶段一律置脏 | — | — | ⪝ |
| T09 实时预览 | 纯前端 `prefix+original+suffix` | 🔴 不是后端引擎结果；`/api/soul/style_prompt` 存在但本页不用；tone/keywords 改动不刷新预览 | 无 | — | 🟡（预览与真实注入可能不一致） |
| **T10 保存风格** | POST/PUT `/api/soul/styles` | 🔴 后端重名只撞 PRIMARY KEY→500，前端归「服务端」误导；PUT 可选字段 None 语义会写坏数据（本页发全字段故不触发） | SQLite | 五类分类：unreachable/timeout/validation/server/unknown；本页无 AbortController，timeout 类实际不产生 | 🟡 |
| T11 删除风格 | DELETE | 预设静默 return | SQLite | — | ⪝ |
| T12 取消 | closeEditor 无条件清 | **有意设计非缺陷**：取消=显式放弃（:618-622 注释明确），不确认是对的。T13「返回设置」已有确认 | — | 符合预期 | ⚪ |
| T13 返回设置 | 脏确认→PageNav.leaveEditor | 三级降级 | — | 确认后才丢 | ⪝ |

## 3. 界面层看不到的真缺陷（本次下钻新发现）

这些**不是**原问题清单里的 I-01~I-06，也不是 N231/N232——是打开黑盒后才暴露的：

| # | 缺陷 | 界面表现 | 真相对据 | 用户后果 |
|---|---|---|---|---|
| ~~H-01~~ ✅已修 | 平台开关/执行参数保存是假生效 | 「✅ 设置已保存」 | `SETTINGS_UPDATED` SW 只 log（:706-709）；`settings-handler.js` 无引用 ⇒ 执行器拿空表 fail-open | 关掉的平台仍被注入；改的超时/重试从未应用 |
| ~~H-02~~ ✅已修 | Pack 分支路径失败可能回成成功 | 状态栏「成功」 | pack-executor.js:695-735 只记 `stepResult.success=false` 不抛，对比顺序路径 :638-640 有 throw | 失败的 Pack 被当成完成 |
| H-03 | JSON 顶层字段静默丢失 | 无提示 | parseStepsFromJson→renderSteps→syncStepsToJson 回写环（:1035/:1240-1243） | 用户写的 version/meta 消失 |
| ~~H-04~~ ✅已修 | 保存可写入跑不起来的 Pack | 「保存成功」 | CREATE/UPDATE 后台不校验（`packRunnabilityError` 只用于 IMPORT）；validatePack 不查 type | 运行时才炸 |
| ~~H-05~~ ⚠️口径校准 | 「取消/关页丢脏表单」——**取消部分不成立** | 无提示 | **校准（2026-11-29）**：`backBtn` 返回已有确认（pack-editor.js:953 / style-editor.js:629-633）；`cancelBtn` 不确认是**有意设计**（style-editor.js:618-622 明文「取消=显式放弃，不该再问」），非缺陷。唯一残留是**关标签页无 `beforeunload`**，本轮按用户裁定不引入（原生弹窗会在正常保存后误弹，代价大于收益） | 返回已覆盖；关标签页仍是无保护边界（已知、非本轮范围） |
| ~~H-06~~ ✅已修 | 编辑器忽略重复/旧格式标记 | 卡片正常显示 | loadPacks 忽略 `duplicates`/`unrecognized`（:279-298） | 后台折叠毫无感知 |
| ~~H-07~~ ✅已修 | 风格重名报「服务端错误」 | Toast「服务端」 | soul.py:168-169 只 catch ValueError，重名撞 IntegrityError→500 | 用户被误导去看后端日志 |
| ~~H-08~~ ✅已清 | Studio 下载残留 mock 回落 | 潜在绿勾假产物 | bridge downloadArtifact:840-847（P22 不调用但路径仍在） | 未来接线时可能复活假成功 |

## 4. 与既有产物的关系

- **原交互链枚举**（91 条）：本增补版的基表，每条链编号一致（P/S/K/T）。
- **原问题清单**（I-01~I-06）：只覆盖界面层；H-01~H-08 是打开黑盒后的新发现。台账登记：H-01/H-02/H-03 → N233/N234/N235，H-04/H-07 → N236/N237，H-06/H-08 → N238/N239，全部 closed；H-05 → 口径校准（非缺陷，不单列）。**增补版 8 项已全部处置完毕**。
- **隐式状态机枚举**（`RESULT-IMPLICIT-STATE-CONTRACT-2026-11-28.md`）：状态机的静态定义；本增补版给出它们在交互中的**触发点**。
- **N231/N232**：登录/回复闭环的「界面全绿、背后未验证」样板，本增补版 §2 P12/P13 展开其背后四层。

## 5. 修复进展

- ✅ **H-01（2026-11-29 已修，N233）**：`SETTINGS_UPDATED` 转给 `settingsHandler.update()`；SW side-effect import `settings-handler.js` 并挂载 `globalThis.packExecutor`；`initialize()` 从 storage.sync 读回。修复时发现报告原述「SW import+调用 handler」只够修平台开关那半，执行参数那半还需挂载 executor——两根断链都接上了。测试 `tests/settings-effective.test.mjs` 4 条 + 变异验证。
- ✅ **H-02（2026-11-29 已修，N234）**：分支路径失败且无 `on_error` 接管即 throw，对齐顺序路径。测试 `tests/pack-executor-branch-failure.test.mjs` 2 条 + 变异验证（合法错误分支未被误伤）。
- ✅ **H-03（2026-11-29 已修）**：`syncStepsToJson()` 以 textarea 现有 JSON 为基底只更新 steps，不再抹掉 version/meta 顶层字段。测试 `tests/pack-editor-json-topfields.test.mjs` 3 条 + 变异验证（恢复旧覆盖后恰好顶层字段 2 条红、边界 1 条绿）。
- ⚠️ **H-05（2026-11-29 口径校准，非修复）**：原描述「取消不确认=缺陷」**不成立**——取消=显式放弃是有意设计，返回键已有确认；真缺口只剩关标签页无 `beforeunload`，本轮按裁定不引入（避免正常保存后误弹）。K27/T12/H-05 表格已按源码事实改准。
- ✅ **H-04（2026-11-29 已修，N236）**：CREATE/UPDATE_PACK 写入前复用 `packRunnabilityError()`，坏 Pack 回 `success:false + 原因` 不落盘。测试 `tests/pack-create-update-runnability.test.mjs` 4 条 + 变异验证（移除两处校验后恰好 3 条拒绝用例红、合法保存仍绿）。
- ✅ **H-07（2026-11-29 已修，N237）**：soul.py 的 create_custom_style 增加 `sqlite3.IntegrityError` catch → 409 + 「名称已存在」。测试 `tests/unit/test_soul_style_duplicate_name.py` 3 条 + 变异验证（移除 catch 后 IntegrityError 真实冒泡）。
- ✅ **H-06（2026-11-29 已修，N238）**：pack-editor 的 loadPacks 接住回执 `duplicates` 并写进状态栏；createPackCard 给缺 `metadata.pack_id` 的旧格式残留加 `pack-unrecognized` 类 + `.pack-warn` 警告行（标题兜底「旧格式 Pack（…）」）。测试 `tests/pack-editor-dedup-unrecognized.test.mjs` 4 条 + 变异验证。
- ✅ **H-08（2026-11-29 已清，N239）**：downloadArtifact 失败不再回 `success:true/mode:'mock'` + 假 `/tmp` 路径，改如实 `success:false/mode:'unavailable'/error`。死方法（全仓无调用点），测试 `tests/bridge-download-no-fake-success.test.mjs` 2 条（行为 + 静态守卫，含「剥注释再扫」的防误判）+ 变异验证。
- **H-06/H-08**：低优先，仍 open（H-06 感知缺失；H-08 是 `downloadArtifact` 死代码，全仓无调用点）。
- N231/N232 的站点取证仍需要用户浏览器登录态 + 可用网络出口（见前文），不在本增补版的执行范围。

## 6. 交付定位

- 本报告：`collaboration/results/RESULT-UI-HIDDEN-EVENTS-2026-11-29.md`
- 基表：`RESULT-UI-HUMAN-INTERACTION-CHAINS-2026-11-29.md`（91 条）
- 界面层清单：`RESULT-UI-INTERACTION-ISSUES-2026-11-29.md`
- 台账：`known_gaps.json` N233（H-01）/ N234（H-02）/ N235（H-03）/ N236（H-04）/ N237（H-07）/ N238（H-06）/ N239（H-08），均 closed + 证据。
- 修复验证：lint 0、npm test、test:all rc=0；每项均做变异验证，关键判据分别被抓住。
- 状态：**H-01/H-02/H-03/H-04/H-06/H-07/H-08 已修，H-05 口径校准（非缺陷）——增补版 8 项全部处置完毕**；N231/N232 维持待验（外部取证阻塞，不在增补版范围）。
