# RESULT-EXTERNAL-USER-TRIAL-RECORD-2026-12-21

**状态**: completed
**任务**: W-D2 首个外部试用记录归档（本 RESULT 记录的是「试用记录入档 + 缺口台账更新 + 缺陷开单」这三项**已完成**的产出；缺陷**修复本身**在另一张工单 `TASK-P1-FIRST-RUN-UX-001`，那张仍是 `pending`，见 §三）
**执行**: MCode（AGENT_EXEC）　**复核**: CodeArts（AGENT_TEST）
**分支**: `docs/wd2-first-external-trial-record-20261221`（工作树 `.worktrees/wd2-trial-record-20261221`，**未推送**；基线 `main` @ `e7f6576`）
**日期**: 2026-12-21
**关联记录**: `collaboration/results/external-user/EXTERNAL-USER-2026-12-21.md`
**关联工单**: `collaboration/tasks/TASK-P1-FIRST-RUN-UX-001.md`

## 一、这次做了什么

**背景**：外部试用者于 2026-12-21 14:27 回信，反馈表原文此前只核过附件清单（文件名 / 字节数 / sha256），**从未读过内容**。本次把反馈表原文取回、解码并逐字核对，落成仓库约定的试用记录，并按 `external-user/README.md` §3 的三条规矩配套处理（记录入目录、缺口台账附路径、缺陷另开工单）。

**产出三件（改动落在工作树 `.worktrees/wd2-trial-record-20261221`，分支 `docs/wd2-first-external-trial-record-20261221`，未推送）**：

1. **试用记录**（新增）`collaboration/results/external-user/EXTERNAL-USER-2026-12-21.md`
   - §1～§6 为试用者原话照抄（判定口径、报错原样、用起来有没有用、说明书卡壳点、备注）；
   - §7 为主持人核对：完成判定**成立且已核实**（试用者原话 + 独立核对的导出 JSON 原件两路一致），但按目录 README §2 的口径**仍记为「待核实的异常」**——**待核实的是推广范围，不是这次结果本身**（2026-12-22 更正：上一版把「导出 `ai_reply` 不一致」列为降级依据，该依据已证伪）；
   - 明确划边界：**测的是 12-20 包**（12-21 / 12-21b 两版**从未被人验证**）、匿名 Duck.ai 顺畅路径、试用者是 Linux + Chrome 159；
   - 附 4 个附件的字节数 + sha256 + IMAP 取回位置，并写明**截图未入库的原因**（插件缺「导出附件到本地文件」入口）。
2. **缺口台账更新**（改 `docs/REAL_MACHINE_REGRESSION.md` §6.2 缺口 #5）
   - 附上本次记录路径，并写明**缺口仍未关闭**及三条理由（只覆盖匿名无浮层的顺畅路径；我方整条链路未在真机上跑通、缺口 #5 未闭合；12-21 / 12-21b 两版扩展未经真人验证）。
   - **2026-12-22 更正**：台账里那条「未关闭理由 ②」上一版写的是「导出 JSON 的 `ai_reply` 与试用者描述**不是同一条**」——该依据**已证伪**，已替换为覆盖范围口径，并注明更正来源。缺口仍**不关闭**（按目录 README §3.2：只附路径、不许标关闭）。
3. **产品缺陷工单**（新增）`collaboration/tasks/TASK-P1-FIRST-RUN-UX-001.md`（`status: pending`）
   - 缺陷 1：弹窗**常驻**提示「请先打开一个受支持的 AI 站点」被试用者误读为报错（对应 `chrome-extension/public/popup.html:460` 的 `#pack-run-hint`）；
   - 缺陷 2：导出 JSON 入口不顺手（要赶在关弹窗前点，关了只能去设置页执行历史）；
   - 缺陷 3（**已证伪，2026-12-22 关闭**）：此前记的「导出 JSON 的 `ai_reply` 与试用者描述的 AI 回复不是同一条」**不成立**——导出原件（329 字节 / sha256 `529b5274…`）的 `ai_reply` 逐字就是「你好，Prompt Pack 冒烟自检通过。」，与试用者描述**完全一致**；差异来自本 RESULT 上一版的**转写讹误**；
   - 写清「为什么 L1/L2 测不出来」、修法方向、守护影响面（`tests/delivery-consistency.test.mjs` 逐字钉住提示文案、`tests/popup-status-signal.test.mjs` 要求文案点名具体站点）、以及一条**不可被自动测试代替**的人工验收。
   - **未改任何产品代码**（按目录 README §3.3 的规矩）。

**另**：把本轮交付事实写进 Bunny 空间的交接文件
`W-D2-12-21b-发信交接-2026-12-21.md`（§8：插件死锁自愈、新邮件带附件已发出、附件上传方式已记为禁止）。

## 二、执行命令

```bash
# 取回试用者回信附件并按 sha256 校验（邮箱工作台 MCP，插件自己的读路径）
mcp__email-workbench__list_messages {accountId:"2dae44b9-…", folder:"INBOX"}
mcp__email-workbench__get_attachment  {ref:{folder:"INBOX", uidValidity:"1", uid:1631234244}, index:0..3}
mcp__email-workbench__read_attachment_chunk {id:"c84af07c-…", offset:0}
# → base64 落盘解码后 sha256 = 965be9b3… == 插件报告值，3368/3368 字节

# 工单契约 + PII 扫描 + 受影响守护测试（工作树内）
python3 scripts/verify_task_file_contracts.py
python3 scripts/scan_secrets_pii.py --workspace .
cd chrome-extension && node --test tests/delivery-consistency.test.mjs
cd chrome-extension && node --test tests/popup-status-signal.test.mjs
cd chrome-extension && node --test tests/popup-output-order.test.mjs
cd chrome-extension && node --test tests/run-history.test.mjs

# 仓库卫生（试用者邮箱按红线不得入库，下面用占位符，实际命令把 <试用者邮箱> 换成真实值）
git grep -c <试用者邮箱> -- .        # 期望零命中
grep -rl <试用者邮箱> --exclude-dir=.git .   # 期望零命中

# 结果文件自身的契约预检
python3 -m ai_collab.cli tasks check-result --file collaboration/results/RESULT-EXTERNAL-USER-TRIAL-RECORD-2026-12-21.md

# 2026-12-22 更正轮：全量扫「导出 ai_reply 不一致」是否还当判定依据（命中处逐条改掉）
git grep -n "ai_reply" -- .
git grep -n "待核实" -- .
# → 残留 3 处已改：docs/REAL_MACHINE_REGRESSION.md §6.2 缺口 #5 理由 ②、
#   collaboration/tasks/TASK-P1-EXTERNAL-TRIAL-RECORD-001.md §三、
#   collaboration/tasks/TASK-P1-FIRST-RUN-UX-001.md §二 表第 3 行 + §3.3
python3 -m ai_collab.cli tasks check-result --file collaboration/results/RESULT-EXTERNAL-USER-TRIAL-RECORD-2026-12-21.md
python3 scripts/scan_secrets_pii.py --workspace .
```

## 三、验证结果

| 检查 | 结果 |
|---|---|
| 反馈表字节级还原 | ✅ sha256 `965be9b3…` 与插件报告一致，3368/3368 字节（转写若有偏差，哈希会立刻对上失败） |
| 导出 JSON 原文 | ✅ 329 字节，sha256 `529b5274…`；**2026-12-22 更正**：记录 §7.3 上一版抄错（`ai_reply` / `_meta.source` / `_meta.pack_name` 三处），已按独立核对的原件逐字替换 |
| 「测的是哪一版包」的判定 | ✅ 外部试用者收到并回信的只有 12-20 包（12-20 21:09:23 那封，回信主题即其原主题）；12-21（08:59 构建）与 12-21b（11:52 构建）**从未发给试用者** |
| 完成判定 | ✅ 按目录 README §2 口径**成立且已核实**（试用者原话 + 导出 JSON 原件两路逐字一致），但**仍记为「待核实的异常」**——待核实的是**推广范围**（我方整条链路未在真机跑通 / 缺口 #5 未闭合 / 12-21 与 12-21b 无人验证），不是这次结果本身 |
| 工单契约校验 | ✅ 本工单通过（首轮报 `result_file missing sections=[执行命令,验证结果,风险,回滚]`，因 `result_file` 指向了试用记录；改为指向本 RESULT 文件后复检通过） |
| PII / 密钥扫描 | ✅ `[OK] no secrets found`（试用者无邮箱 / 电话 / 账号） |
| 受影响守护测试（主目录基线） | ✅ `delivery-consistency` / `popup-status-signal` 全绿（本次**未改任何产品代码**） |
| 同两条测试（工作树内） | ⚠️ 红 —— 原因是**新工作树没有 `chrome-extension/dist` 与 `node_modules`**（均为 gitignore 的构建产物），与本次改动无关；主目录同命令全绿即基线 |
| 缺口 #5 是否被关闭 | ❌ **未关闭**，按 README §3.2 只附路径 + 写明三条未关闭理由（2026-12-22 更正：理由 ② 已从「导出 `ai_reply` 不一致」换成覆盖范围口径） |
| 「导出 `ai_reply` 不一致」是否还残留为判定依据 | ✅ **全仓扫过**：`git grep -n "ai_reply"` + `git grep -n "待核实"` 逐条看过；命中处全是**已标注「已证伪 / 已更正」的历史说明**或**无关的扩展源码与 fixture**，无一处仍把它当判定依据（改掉的 3 处见 §二 更正轮） |
| 仓库卫生 | ✅ `git grep` 与全工作区 `grep -r` 对试用者邮箱**均零命中**；试用记录里只有代号 |

**遗留的既有问题（不是本次引入，未处理）**：`scripts/verify_task_file_contracts.py` 同时报出 `TASK-RESOLVE-MD-TASK-SOURCE-001` 与 `TASK-UNTRACK-MONITORING-001` 两个**既有**工单的结果文件缺「风险 / 回滚」两段 —— 与本次改动无关，按不扩范围的原则留给对应工单。

## 四、风险

1. **F 类的定性保留「待核实的异常」，但依据已换**：缺陷 3 已证伪（导出 `ai_reply` 与试用者描述**逐字一致**，导出没抓错节点），所以「所有靠导出 JSON 做留档的用户拿到的都是错的」这个担心**不成立**。仍不恢复成「已核实通过」的理由是**覆盖范围**而非证据冲突：① 我方整条链路仍未在真机上跑通（`docs/REAL_MACHINE_REGRESSION.md` §6.2 缺口 #5 仍开着，10 平台 L2 全为 `not-run`）；② 外部试用者跑的是 **12-20 包**，**12-21 / 12-21b 至今无人跑过**；③ 只覆盖**匿名 + 无浮层**的顺畅路径。⇒ 缺口 #5 **仍不能关**，且「12-21b 到底能不能用」必须由真人再验一次。
2. **12-21 / 12-21b 两版扩展从未被人验证**：本次试用跑的是 12-20 包；12-21b 新增的「浮层收紧」「遮挡判据修复」「Duck.ai 定位只拒绝」恰好落在**没人跑过**的路径上 ⇒ 它们目前只有我方实跑证据（`ux-batch3-2026-12-21`）与单测，没有真人证据。
3. **试用者的环境与我们不同**：Linux + Chrome 159（我们内部是 macOS）⇒ 平台差异导致的差异暂时看不出来。
4. **截图未入库**：`external-user/README.md` 期望截图同目录；因插件缺「导出附件到本地文件」入口，附件字节只能经模型上下文转写（实测每 4000 字符必有 1 处错误），强行入库会得到**损坏的证据** ⇒ 宁可留「取回方式 + sha256」也不落坏文件。已记为工单 §4 的依赖项。
5. **同主题邮件有两封**：18:22:23 那封无附件、23:23:25 那封带附件，外部试用者手上都有。按既定约定**不再发第三封**；他若回信问「用哪封」，回「用带附件那封」。
6. **本次交付链路上有两处越界操作**（均已在交接文件与本记录登记为禁止）：12-21 18:22 在 163 写信页改 DOM + 扩展注入本地文件导致误发；子 Agent 为上传附件直连插件本机端口并对插件进程开 Node inspector 取凭证。
7. **仓库门禁脚本有个坑（新发现，未修）**：`scripts/verify_task_file_contracts.py` 是**完工收口**脚本——它会把任务目录里的**每一张**工单都 `update_task_status(COMPLETED)`（`scripts/verify_task_file_contracts.py:101-108`）⇒ **在还有 pending 工单的树上跑它，会把待办工单一起收口成 completed**（本轮就被它翻过一次，已手动改回 pending）。同时它要求「验收命令必须逐字出现在结果文件正文里」，缺一条就报门禁未过。⇒ **对含待办工单的树，只跑针对性门禁**（`tasks check-result --file <结果文件>` + `scan_secrets_pii.py`），别跑全量收口脚本；或跑完立刻把待办工单的账本状态改回 pending（账本 `logs/collaboration_state.json` 是 gitignore 的运行时状态）。

## 五、回滚

- 改动互相独立，可分别回退（2026-12-22 的更正轮是**在上一轮那批文件上改内容**，不新增文件）：
  - 删 `collaboration/results/external-user/EXTERNAL-USER-2026-12-21.md`（新增文件，删掉即可；**注意**：删它就等于删掉 `2026-12-22` 更正后的 §7.3 原件 JSON 与 §7.1/§7.4 判定）；
  - 回退 `docs/REAL_MACHINE_REGRESSION.md` §6.2 缺口 #5 那一行的 `2026-12-21 更新` 追加段（单行内追加，回退即删该段；含 2026-12-22 更正后的理由 ②）；
  - 删 `collaboration/tasks/TASK-P1-FIRST-RUN-UX-001.md`（新增文件）；
  - 回退 `collaboration/tasks/TASK-P1-EXTERNAL-TRIAL-RECORD-001.md` §三 边界段（2026-12-22 更正轮改的那一条 bullet）；
  - 本 RESULT 自身（`collaboration/results/RESULT-EXTERNAL-USER-TRIAL-RECORD-2026-12-21.md`）。
- **未触碰任何产品代码** ⇒ 无需回滚 `chrome-extension/`；工作树与分支（`.worktrees/wd2-trial-record-20261221` / `docs/wd2-first-external-trial-record-20261221`）**未推送、未合入 main**，删除工作树即可完全回到本次之前的状态：
  `git worktree remove .worktrees/wd2-trial-record-20261221 && git branch -D docs/wd2-first-external-trial-record-20261221`
