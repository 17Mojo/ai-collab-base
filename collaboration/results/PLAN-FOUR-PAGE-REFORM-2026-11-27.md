# 四页串联改造方案（2026-11-27 重梳理）

## 0. 先定边界：四页不是六个范例的统一壳

现状不是“缺几个按钮”，而是三件事混在一起：

1. **四页 UI 链**：popup / settings / pack-editor / style-editor 的导航与反馈
2. **Pack 内容生产链**：Pack 资产 → 执行 → 产出
3. **六个应用范例**：其中 3 个的主入口在 CLI/后端/Hook，不在四页

因此不能把所有能力硬塞进 settings。否则 settings 会变成“配置 + 历史 + 研究 + 协作 + Hook + 版本管理”的大杂烩，职责失控。

**推荐定位：**

- 四页 = **Pack 内容生产前台**
- 范例一/二 = 四页主链
- 范例六 = 四页部分 + CLI
- 范例三/四/五 = CLI/后端能力，四页只提供**状态入口/命令入口**，不假装成完整 UI
- 如果产品确实要“六范例全 UI”，再新增第五页 `workbench.html`，不要继续膨胀 settings

---

## 1. 目标架构

### 1.1 页面职责（保持四页）

| 页面 | 职责 | 不该承担 |
|---|---|---|
| popup | 快速选 Pack、填输入、运行、看产出 | 复杂编辑、深度配置、协作管理 |
| settings | 平台/执行参数、历史、维护、编辑器入口 | 研究/协作/Hook 的完整工作台 |
| pack-editor | Pack 资产 CRUD、导入导出、版本信息 | 研究任务、Hook 安装 |
| style-editor | 风格资产 CRUD | Pack 执行、平台配置 |

### 1.2 推荐导航模型

```text
popup ──[设置]──→ settings
  │                  ├─[打开]→ pack-editor ──[返回设置]→ settings
  │                  └─[打开]→ style-editor ─[返回设置]→ settings
  └─[导入/管理]→ pack-editor（带 from=popup）
```

补齐三条边：

1. `popup → settings`（当前缺失）
2. `pack-editor → 来源页`（当前总是 settings）
3. `settings → 已有编辑器 tab`（当前每次新开）

---

## 2. 改造原则

1. **先修闭环，再加功能。** 导航、返回、刷新没修好之前，不要加新页面。
2. **返回目标必须可预期。** 按钮写“返回”就必须回到用户来的地方；回不去就改文案，不要骗。
3. **一个编辑器只保留一个 tab。** 重复点击应聚焦已有 tab，不复制。
4. **保存后必须有反馈。** Pack 保存后 popup 列表要能自动刷新，或明确提示“重新打开扩展查看”。
5. **CLI 能力不要伪装成 UI。** 浏览器不能直接跑 shell；要做 UI 必须经本地后端 API，且要有健康检查。
6. **不伪造成功。** 后端不可达、Hook 未安装、研究未完成，都要显示真实状态。

---

## 3. 分阶段改造

### Phase 0：导航与反馈收口（P0）

> 目标：不改数据模型，只修“人走不通”的地方。

| 编号 | 改造 | 文件 | 验收 | 落地 |
|---|---|---|---|---|
| P0-1 | popup 头部增加设置按钮，调用 `chrome.runtime.openOptionsPage()` | `popup.html` / `popup.js` | 点一次即打开 settings | ✅ 2026-11-27 |
| P0-2 | pack-editor 打开时带 `?from=popup` 或 `?from=settings`；返回按钮按来源显示“返回设置”或“完成” | `pack-editor.html/js` | 从 popup 进不再莫名落到 settings | ✅ 2026-11-27 |
| P0-3 | 新增 `page-nav.js`：`openOrFocus(path)`、`getFrom()`、`goSettings()` | `public/page-nav.js` | 重复点“打开”只保留 1 个 tab | ✅ 2026-11-27 |
| P0-4 | popup 监听 `chrome.storage.onChanged` 或 `PACKS_UPDATED` | `popup.js` / `service-worker.js` | pack-editor 保存后 popup 列表自动更新 | ✅ 2026-11-27 |
| P0-5 | “导入 / 管理”文案拆义：至少改为“管理 Pack（导入/导出）” | `popup.html` | 用户不再以为只是弹一个导入框 | ✅ 2026-11-27 |

**落地记录（2026-11-27）：** 五个节点全部实现，断言 NAV-01 / NAV-02a / NAV-02b / NAV-02b2 / NAV-03 / NAV-04 / PACK-01 / PACK-01b 全部真机 PASS（`walkthrough.json` 36/36）。两处与原方案不同，均已写进代码注释：

1. **复用判据不是 URL。** 原计划用「查已有 tab 的 URL」。真机实测：manifest 没有 `tabs` 权限时 `chrome.tabs.query({})` 返回的 tab **`url` 恒为 null**（连扩展自己的页面都读不到），反查永远匹配不上 ⇒ 每次点击都新建。改为 `chrome.storage.session` 登记表 + `tabs.get` 校验存活，**不给扩展加 `tabs` 权限**（那会把用户所有标签页 URL 暴露出来）。
2. **P0-5 的可见文案是「📦 管理 Pack」**，括号里的「导入 / 导出 / 编辑」放进 `title` + `aria-label`：320px 弹窗放不下全串，而 aria-label 包含可见文字，不违反 label-in-name。

**Phase 0 完成标志：**

- popup → settings 可达
- pack-editor 返回目标正确
- 重复打开编辑器不新增 tab
- Pack 保存后 popup 不再显示旧列表

---

### Phase 1：Pack 主链闭环（P1）

> 目标：让范例一完整落在四页，让范例六有一部分 UI。

| 编号 | 改造 | 文件 | 验收 | 落地 |
|---|---|---|---|---|
| P1-1 | popup 的“导入 / 管理”支持直达导入：`pack-editor.html?action=import` 自动展开导入面板 | `popup.js` / `pack-editor.js` | 点“导入”后文件选择器/导入区已就绪 | ✅ 2026-11-27 |
| P1-2 | pack-editor 增加“版本”只读信息 + “复制兼容性检查命令” | `pack-editor.html/js` | 能看到 version，能复制 `pack check-compat` 命令 | ✅ 2026-11-27 |
| P1-3 | pack-editor 表单校验统一到状态栏，字段错误可见 | `pack-editor.js` | Pack ID/名称/步骤错误有明确提示 | ✅ 2026-11-27 |
| P1-4 | 导入失败按“文件畸形/缺字段/重复”分类提示 | `pack-editor.js` | 不再只有一句“导入失败” | ✅ 2026-11-27 |
| P1-5 | 导出选中后保留勾选状态说明 | `pack-editor.js` | 用户知道导出了哪几个 | ✅ 2026-11-27 |

**落地记录（2026-11-27）：** 五个节点全部实现，断言 PACK-02 / PACK-02b / PACK-03 / PACK-04a / PACK-04b / PACK-05 / EX6-01a（两处）/ EX6-01b 真机全 PASS（`walkthrough.json` 45/45 · 82 步 · 0 page error）。五处与原方案不同，均写进代码注释与回执：

1. **入口落在设置页，不是 popup。** 原方案写「popup 的『导入 / 管理』支持直达导入」，但 P0-5 已经把 popup 里那对歧义文案收成一个「📦 管理 Pack」，320px 弹窗再塞一个「导入」就是**重新制造两个「导入」**。改为在设置页「Pack 管理」里放并排的「打开 / 导入」两个动作。实现时先发现只做了页面侧（`?action=import` 认，但没有任何按钮指向它），补了入口并加断言 PACK-02b。
2. **复用 tab 时带意图参数必须真的导航。** `openOrFocus` 原本复用已有 tab 只 `tabs.update({active:true})`、不换 URL（这是为了保护未保存表单）。于是 `?action=import` 会被**静默吞掉**：用户点「导入」，看到上次停在的列表页，没报错。现在用 `hasIntent()` 区分「纯导航（只有 `from`）→ 只聚焦」与「带意图（如 `action`）→ 连 URL 一起换」。
3. **P1-4 只有两类可断言。** 后台把「已存在」放进 `skipped`（正常结果），永远不进 `errors`，所以「重复」标签在前端走不到；断言只有 04a（非法 JSON）/ 04b（缺 `metadata.pack_id`）。`duplicate` 分支保留为防御，注释里写明走不到。
4. **P1-2b 的剪贴板回读是加强项。** 按 §5.4 / N220，主证据是「按钮可点 + 命令常显原文 + toast 内容一致」，`navigator.clipboard.readText()` 读到就比对、读不到不算失败；**未给扩展加 `clipboardRead`**。N220 关闭时又补了一条更强的加强项：在页面里包装 `writeText` 记录**入参**（不需要任何权限，且比回读更接近真相），并补了「目标版本为空 ⇒ 0 次写入 + 不显示坏命令」的负向用例 —— 那一条同时揪出并修掉了一个真 bug（旧顺序先渲染后校验，空目标时页面上会留一条 `--target ` 结尾的坏命令）。
5. **`downloadJSON` 是加固，不是修 bug。** 老写法（游离节点 + 立即 revoke）在 Chrome 147 本机实测**能**下载，A/B 对照见 `RESULT-P1-PACK-2026-11-27.md §5`。注释里不许写成“修了一个下载 bug”。

**暂不做：** 在 pack-editor 里直接调用 CLI 做版本 bump/publish。浏览器不能跑 shell；先做只读 + 命令复制，避免造一个假按钮。

---

### Phase 2：风格链与范例二闭环（P1）

> 目标：把 style-editor 从“孤立后端页面”接进多平台共创。

| 编号 | 改造 | 文件 | 验收 | 落地 |
|---|---|---|---|---|
| P2-1 | popup 多平台面板增加“风格”下拉，数据来自 `/api/soul/styles` | `popup.html/js` | 可选内置/自定义风格 | ✅ 2026-11-27 |
| P2-2 | 执行时传 `soulProfile`，不再硬编码 `dongyuhui` | `popup.js` | 选什么传什么；默认 dongyuhui | ✅ 2026-11-27 |
| P2-3 | style-editor 打开时做健康检查；后端不可达显示空态与启动指引 | `style-editor.js` | 不再让用户白填六个字段 | ✅ 2026-11-27 |
| P2-4 | 保存失败按“未启动/网络/校验”分类 toast | `style-editor.js` | `Failed to fetch` 不再裸奔 | ✅ 2026-11-27 |
| P2-5 | 自定义风格保存后，popup 下次打开可选中 | 后端 + popup | 风格数据链变成 UI 链 | ✅ 2026-11-27 |

**落地记录（2026-11-27，P2-1 / P2-2）：** 一个布局决定 + 一处口径收窄：

1. **下拉与主题输入同一行，不另起一行。** `select` 与 `input` 都走 `--pp-field-h` = 36px，并排后行高不变；另起一行会多出 44px，把执行按钮顶出 400×600 视野 —— N180 就是按钮下半截被切掉的那次。
2. **内置清单在前端留了一份镜像**（`PRESET_SOUL_PROFILES`），因为后端没起时下拉不能是空的 —— `dongyuhui` 这类内置项不依赖任何用户数据。自定义项仍从 `/api/soul/styles` 拉，拉不到就追加一条 disabled 的「自定义需启动本机后端」，而不是让下拉空着或弹 toast 盖住平台列表。新增 `tests/soul-profile-source.test.mjs` 做双向对账：前端 id 集合 ⇄ `style_db.py` 的 `PRESET_STYLES`、展示名 ⇄ `display_name`、默认值 ⇄ executor 与 service-worker 两处兜底。

**落地记录（2026-11-27，P2-3 / P2-4）：** 三条设计取舍都写进了代码注释：

1. **空态必须回答三个问题**：这是什么（本机服务，不是扩展坏了）、怎么起（真实命令 `cd local-backend && PYTHONPATH=.. uvicorn app.main:app --port 8000`）、起了怎么办（`↻ 重试`）。旧文案只有「无法连接后端服务」，三个都没答。
2. **4xx/5xx 不给启动命令。** 服务在跑、只是拒了请求，这时让用户再 `uvicorn` 一遍是误导 —— 真正的问题是他填的字段。分类上 4xx → `校验`、5xx → `服务端`，只有网络层失败（`TypeError`）才判 `未启动`。
3. **按异常类型判，不按文案判。** Chrome 说 `Failed to fetch`、Safari 说 `Load failed`、jsdom 可能给中文；但 fetch 网络层失败**按规范一律抛 `TypeError`**，所以 `name === 'TypeError'` 才是稳定判据。单测桩同步改成抛 `TypeError`，否则测试绿、上机另一套行为。

**注意：** 范例二文档里的“董宇辉风格”是内置 profile；自定义风格要真正进入链路，必须让 popup 传 `soulProfile`，否则 style-editor 只是后台数据编辑器。

---

### Phase 3：六个范例的“入口层”（P2）

> 目标：不把 CLI 硬搬进四页，但让用户在 UI 里知道“这件事在哪做、现在什么状态”。

建议在 settings 增加一个 **“高级能力”** 区，只放三张状态卡：

| 范例 | UI 卡片 | 行为 | 落地 |
|---|---|---|---|
| 范例三：多 Agent 协作 | 协作状态：绑定 provider / 活跃任务 / 未 ACK 数 | `[复制 CLI 命令]`、`[查看文档]`；不直接执行 | ✅ 2026-11-27 |
| 范例四：NotebookLM 深度研究 | 登录态 / 最近 notebook / 源数量 | `[复制 deep research 命令]`、`[打开文档]` | ✅ 2026-11-27（路径 2 降级，见下） |
| 范例五：Hook 保护 | 四项 Hook ON/OFF | `[复制安装/复核命令]`；状态来自真实检查 | ✅ 2026-11-27 |

如果要做成“可点击执行”，必须新增本地后端 API：

```text
POST /api/orchestration/...   # 范例三
POST /api/notebooklm/...      # 范例四
POST /api/hooks/status|install # 范例五
```

并且要有：

- 仅监听 `127.0.0.1`
- 明确的本机操作确认
- 超时/取消/错误回执
- 不允许浏览器页面任意执行 shell

**Phase 3 的推荐形态：状态 + 命令复制，不做假执行。**

**落地记录（2026-11-27）：** 走 N219 的路径 1（只读 status API），三处与原方案不同，理由都已写进代码注释：

1. **只加了两个只读端点，不是三个。** `GET /api/orchestration/status`、`GET /api/hooks/status` 落地；`GET /api/notebooklm/status` **故意没做** —— `probe_login_state()` 本机实测 **7.65s** 才返回 `network-error`（要起 `nlm` 子进程 + 走网络），而状态卡上限 3s。硬做只会永远转圈或永远未知，不如按 N219 路径 2 明确降级：研究卡固定显示「未检测」+ 明文给出 `nlm login --check`，卡片上写明「这里不自动检测」。**这不是偷懒，区别在于卡片没假装自己知道。**
2. **命令必须明文可见，不只藏在剪贴板里。** 最初只放了一个「复制命令」按钮，但 N219 路径 2 的要求是「给出命令」；用户既看不到要粘什么，复制失败时也没法手抄。现在三条命令都以 `.adv-cmd` 明文显示，且**只从 `advanced-cards.js` 的一份常量渲染**（HTML 留空壳），避免「显示一句、复制另一句」这种粘贴失败前发现不了的错。
3. **失败态必须给原因。** 只把徽标改成「未知」等于把原因吞了 —— 用户分不清「没起后端」还是「读不到 settings.json」。两张可检测的卡在失败时都会在徽标下方用警告色写明「取不到状态：<原因>」，成功时清掉，不留上一次的残值。

**实测踩到的两件事，写在这里省下一次重踩：**

- `ai_collab.cli` **没有 `notebooklm` 子命令**（`invalid choice: 'notebooklm'`），原方案「notebooklm 登录态可查」这句话本身不成立；真实能力在 `ai_collab.integrations.notebooklm_cli` 模块里，`nlm` 在 PATH 上（`~/.local/bin/nlm`）。
- CLI 的 Hook 动作参数是 `--hook-action`，`--action` 是它注册的**显式别名**；卡片里用的是短的那个，单测用跨文件对账锁住这层别名关系（`ai_collab/cli/_cli_main.py` 改名就会红）。

---

## 4. 六范例覆盖矩阵（改造后目标）

| 范例 | 改造后入口 | 目标覆盖 |
|---|---|---|
| 范例一：小红书美妆测评 | settings → pack-editor → popup | **完整 UI 链** |
| 范例二：多平台共创 | settings → popup（含风格选择） | **完整 UI 链**（后端可用时） |
| 范例三：多 Agent ACK | settings 状态卡 + CLI | **UI 可见，CLI 执行** |
| 范例四：NotebookLM 研究 | settings 状态卡 + CLI | **UI 可见，CLI 执行** |
| 范例五：Hook | settings 状态卡 + CLI | **UI 可见，CLI 执行** |
| 范例六：Pack 版本/兼容 | pack-editor 版本卡 + CLI | **UI 部分，CLI 完整** |

不再宣称“六范例都在四页里”。准确口径是：

> **四页覆盖 2 条完整链（范例一、二）+ 1 条部分链（范例六）；另外 3 条通过 settings 状态卡和 CLI 入口可达。**

---

## 5. 验收与测试

### 5.0 逐节点验收矩阵

先给结论：**初版方案只有 9 条断言，覆盖不全 18 个改造节点。**
本表是逐节点补齐后的唯一验收口径，节点未拿到本表里的断言 ID 就不算交付。

类型说明：`unit` = 纯函数/单测；`dom` = 静态 DOM/字符串断言；`real` = Playwright 真机（真实 Chromium + unpacked 扩展 + 真点真填）；`cli` = 真实命令退出码与输出。

| 节点 | 改造要点 | 断言 ID | 类型 | 真机 | 前置条件 |
|---|---|---|---|---|---|
| P0-1 | popup 设置按钮 → `openOptionsPage()` | NAV-01 | real | 是 | 无 |
| P0-2 | pack-editor 按 `from` 决定返回文案与目标 | NAV-02 | real | 是 | 无 |
| P0-3 | `openOrFocus()` 复用单一 tab | NAV-03 | real | 是 | 无 |
| P0-4 | 保存后 popup 列表自动刷新 | PACK-01 | real | 是 | 无 |
| P0-5 | “导入/管理”文案拆义 | NAV-04 | dom + real | 是 | 无 |
| P1-1 | `?action=import` 直达导入面板 | PACK-02 | real | 是 | 无 |
| P1-2a | pack-editor 显示只读 version | EX6-01a | real | 是 | Pack 含 `metadata.version` |
| P1-2b | 复制 `pack check-compat` 命令 | EX6-01b | real | 是 | 无需 clipboard 权限（不依赖回读） |
| P1-3 | 表单校验统一到状态栏 | PACK-03 | real | 是 | 无 |
| P1-4 | 导入失败三类分类提示 | PACK-04 | real | 是 | 需 3 个畸形夹具 |
| P1-5 | 导出勾选状态说明 | PACK-05 | real | 是 | 需 ≥2 个 Pack |
| P2-1 | popup 风格下拉列出内置 + 自定义 | STYLE-01 | real | 是 | 无 |
| P2-2 | 执行消息携带所选 `soulProfile` | STYLE-02 | real | 是 | 无 |
| P2-3 | 后端不可达 → 空态 + 启动指引 | STYLE-03 | real | 是 | **8000 不可达**（反向前置） |
| P2-4 | 保存失败分类 toast | STYLE-04 | real | 是 | **8000 不可达** |
| P2-5 | 自定义风格保存后 popup 可选中 | STYLE-05 | real | 是 | **8000 可达**（硬前置） |
| Phase3-1 | 范例三协作状态卡 | STATUS-01 | real + cli | 是 | `orchestration status` 可跑 |
| Phase3-2 | 范例四研究状态卡 | STATUS-02 | real + cli | 是 | notebooklm 登录态可查 |
| Phase3-3 | 范例五 Hook 状态卡 | STATUS-03 | real + cli | 是 | `~/.claude/settings.json` 可读 |

**这张表的落地状态：19 个节点全部落地（2026-11-27）。**

- Phase 0 全覆盖：P0-1 ~ P0-5。
- Phase 1 全覆盖：P1-1、P1-2a、P1-2b、P1-3、P1-4、P1-5。
- Phase 2 全覆盖：P2-1 ~ P2-5（P2-5 在 21:00 起了本机后端后解锁，N218 已关闭）。
- Phase 3 全覆盖：Phase3-1 ~ 3（走 N219 路径 1 只读 status API，两张卡真值、研究卡路径 2 降级，N219 已关闭）。

数字口径要说清，避免自我注水：2026-11-27 最后一轮真机 `walkthrough.json` 里共 **52 条物理断言、98 步、52 PASS / 0 FAIL**，其中带编号的 **23 条**，对应 **21 个断言 ID**（19 个节点 + NAV-02b / EX6-01a / PACK-01b / PACK-02b / PACK-04a / PACK-04b 这类拆分与重复）。差异来自拆分：NAV-02 → 02a/02b/02b2、PACK-01 → 01/01b、PACK-02 → 02/02b、PACK-04 → 04a/04b，且 EX6-01a 在「新建」和「打开已有」两个场景各断言一次。**52 是物理断言条数，21 才是本轮实际执行到的 ID 数**，两者不能混着报。

⚠️ **两个 ID 本轮是 skip 不是 PASS：** STYLE-03（P2-3 后端不可达空态）与 STYLE-04（P2-4 保存失败分类）的前置是**后端不可达**，而这一轮 8000 是活的，脚本按环境事实记 `skip`（原文「反向前置不满足，本轮未测（不是 PASS）」）。它们的 PASS 证据来自后端下线时的那轮；因为证据目录 `walkthrough.json` 是单槽、已被后续轮次覆盖，现在只能从 `runs/walkthrough-<run_id>.json` 归档里找同环境轮次 —— 这也正是不再把「一次 PASS」当作长期结论的原因。

口径提醒：这 52 条里，**只有 23 条（21 个 ID）是改造后的新行为**，其余 29 条是改造前的现状基线。两件事不能互相替代：

| | 现状基线断言（29 条，2026-11-27 前就有） | 节点断言（23 条 / 21 个 ID，本轮新增） |
|---|---|---|
| 验的是什么 | 选 Pack、Studio 面板、settings 保存、Pack 新建/保存/删除、style 表单提交失败 | popup→settings 入口、来源感知返回、tab 复用、保存/删除后列表同步、入口文案拆义、导入直达、版本只读、命令复制、校验统一、导入分类、导出状态、后端空态、保存失败分类、风格下拉、soulProfile 传参、三张状态卡（字段比对 / 负向不许绿 / 明确降级） |
| 有编号吗 | 无 NAV/PACK 编号，只有自然语言 name | 有，且与 §5.0 节点一一对应 |
| 能替代吗 | 不能。它证明「改造前四页能点」 | 不能。它按节点覆盖 P0 + P1 + P2 + Phase3，但 P2-3/P2-4 需反向前置才触发 |

### 5.1 断言清单（19 条：已落地 19）

节点实现时随 commit 写入 `human-walkthrough.mjs`，断言 ID 与上表一一对应。
**导航组 4 条 + Pack 组 5 条 + 版本组 2 条 + 风格组 5 条 + 状态卡组 3 条已全部落地；2026-11-27 最后一轮真机 52/52 PASS（23 条物理断言 / 21 个 ID），其中 STATUS-01/02/03 三条为本轮新增且全 PASS。**

| 分组 | 断言 ID | 判定内容 | 反例（必须失败） |
|---|---|---|---|
| 导航 | NAV-01 | popup 点设置 → `chrome.tabs` 出现 settings 页 | 点了没反应 / 打开了 pack-editor |
| 导航 | NAV-02 | 从 popup 进 pack-editor，返回按钮文案为“完成”且关闭/回 popup | 文案仍是“返回设置” |
| 导航 | NAV-03 | 连续两次打开 pack-editor → tab 总数不增 | 出现 2 个 pack-editor tab |
| 导航 | NAV-04 | “导入/管理”字样拆义后可读 | 仍为歧义文案 |
| Pack | PACK-01 | pack-editor 保存后 popup 列表含新 Pack | 仍显示旧列表 |
| Pack | PACK-02 | `?action=import` 打开即见导入区 | 仍是默认列表页 |
| Pack | PACK-02b | 设置页点「导入」→ 复用同一编辑器 tab 并导航到 `action=import`，导入区展开、焦点在按钮上 | 只聚焦不换 URL（查询串被吞）/ 多开一个 tab |
| Pack | PACK-03 | 缺 Pack ID → 状态栏报错且字段高亮 | 静默失败 / 仅 console |
| Pack | PACK-04 | 畸形夹具命中分类文案（实测为「文件畸形 / 缺字段」两类，见 §5.4） | 全部落到“导入失败” |
| Pack | PACK-05 | 导出后保留勾选 + 显示导出条数 | 勾选被清空 |
| 版本 | EX6-01a | 显示 `metadata.version` | 显示 `undefined` |
| 版本 | EX6-01b | 四份证据：① 页面常显命令 = toast 里的完整命令串（同源）；② 回读严格相等（读到才成立）；③ `writeText` 入参 = 页面命令（不需权限）；④ 负向：目标版本为空 ⇒ 0 次写入 + 不显示 `--target ` 结尾的坏命令 | 复制空串 / 只验「点了没抛异常」/ 空目标仍把坏命令摊在页面上 |
| 风格 | STYLE-01 | popup 下拉含三个内置风格 + 默认选中 dongyuhui（「含自定义」需 8000 可达，见 §5.4） | 只有硬编码 dongyuhui / 下拉为空 |
| 风格 | STYLE-02 | 执行消息 `soulProfile` 等于所选值，且选择落 storage | 恒为 dongyuhui |
| 风格 | STYLE-03 | 8000 不可达 → 空态 + 启动指引 | 裸 `Failed to fetch` |
| 风格 | STYLE-04 | 保存失败命中“未启动/网络/校验”之一 | toast 文案不可区分 |
| 风格 | STYLE-05 | 新建风格后重开 popup 可选中该风格，且执行消息携带该值 | 下拉里查无此风格 / 消息仍是默认值 |
| 状态卡 | STATUS-01 | 协作卡与 Hook 卡字段 = `orchestration status` / `codex hooks --action status` 的**文本输出**（另一条渲染路径，不是同一份 JSON 转手）：绑定状态、启动模式、角色 id 序列、各 Hook ON/OFF、设置文件路径 | 字段不符 / 卡片硬编码绿灯 / CLI 跑不起来却记 PASS |
| 状态卡 | STATUS-02 | 研究卡明确降级：徽标「未检测」+ 命令 `nlm login --check` 明文可见 + 来源标注「不检测」 | 显示登录态（编的）/ 只给按钮不给命令 |
| 状态卡 | STATUS-03 | **负向**：打断到两个 status 端点的请求 ⇒ 三卡全 `unknown`、无一显示绿，且两张卡都给出「取不到状态：<原因>」 | 请求失败仍显示「已检测 / 已安装」/ 只剩一个「未知」不给原因 |

### 5.2 CLI 烟雾（范例三/四/五）

```bash
python3 -m ai_collab.cli orchestration status
python3 -m ai_collab.cli pack check-compat --source 1.4.0 --target 2.0.0
python3 -m ai_collab.cli codex hooks --action status
```

要求：真实退出码 + 真实输出，不用 mock 充数。

### 5.3 现有门禁

- `governance preflight`
- `governance check-writes`
- `make check-gaps`
- `npm test`
- `human-walkthrough.mjs` 45 条断言（其中 17 条带 NAV/PACK/EX6 编号）
- 结果文件契约

### 5.4 真机做不到 / 需要替代证据的节点

真机不是万能钥匙。下面四个位置有硬边界，必须写清替代证据，不许用“跑过一次就算过”糊过去。

| 位置 | 为什么不能只靠真机 | 替代证据 | 判过标准 |
|---|---|---|---|
| P1-2b 复制命令 | 剪贴板读需要权限，headless 上下文常被拒 | 真机断言按钮存在 + toast 文案；`navigator.clipboard.readText()` 作为加强项 | 按钮可点 + toast 出现 + 剪贴板内容（可读时）完全一致 |
| P2-5 自定义风格回填 | 依赖 8000 后端真实可用，扩展本身造不出数据 | 2026-11-27 21:00 起了本机后端（`/health` 自报 `prompt-pack-api`）后已真机验完 | 保存 → 重开 popup → 下拉出现该风格且选中后消息携带该值（**已 PASS**） |
| Phase3-1/2/3 状态卡 | 卡片状态真值来自本机 CLI/文件，前端不得编造 | `cli` 真实退出码 + 输出 JSON 与卡片渲染值逐字段比对 | 字段级一致；不一致时卡片必须显示“未知”，不许显示绿 |
| P1-4 导入错误分类 | 需要畸形夹具，手点不可复现 | 2 个夹具文件（非法 JSON / 缺 `metadata.pack_id`）纳入仓库 | 两类各自命中对应文案，不许归到“导入失败” |
| P2-1 的「自定义项」 | 自定义风格是后端/用户数据，扩展造不出来 | 内置三项**必须**真机断言；自定义项在后端可达时补验 | 内置三项齐 + 默认选中 dongyuhui；自定义项缺失时下拉里必须有 disabled 说明，不许空着 |
| P2-2 的消息参数 | 真跑共创会打开 4 个平台站点并消耗后端配额 | 真机点击 + 拦截 `chrome.runtime.sendMessage`，只取 `EXECUTE_MULTI_PLATFORM` 的入参 | `soulProfile` 等于所选值**且**等于 storage 里的值；不得据此宣称共创跑通 |
| 焦点可见性（N222） | 判据只能验「聚焦后样式变没变」，验不出「变了但人眼看不看得见」（比如背景 `#fff → #fefefe`） | 三层样式指纹（自己/可见代理/父级）任一变化 + **阳性对照注入一个焦点前后一模一样的按钮** | ① 注入样本必须被抓到；② 删掉 `theme.css` 的 `:focus-visible` 描边后必须刷出违例。两条都成立才算这条判据有效 |

**P2-1 / P2-2 的降级证据要说清：** STYLE-02 验的是「消息参数构造对不对」，不是「三阶段共创跑通没」。真机上拦截了 `EXECUTE_MULTI_PLATFORM`（返回一条明确的「走查拦截，未真实执行」回执），其余消息原样放行。拦截产生的失败回执在断言后立即清除，只留在 `walkthrough.json` 的 observation 里 —— 不许拿它当产品状态截图。

**P1-4 的一处事实修正（2026-11-27 实现时发现）：** 原方案写「文件畸形 / 缺字段 / 重复」三类，但后台把「已存在」放进 `skipped`（那是正常结果，不是失败），**永远不会进 `errors`**，所以「重复」这一支在前端走不到。真机上只能造出两类，断言就是 PACK-04a / PACK-04b；`duplicate` 标签作为防御保留在代码里，并在 `classifyImportError` 注释里写明它走不到——**不许拿它凑成三类通过**。

**同时明确一条反向约束：** Phase 0/1/2 的导航与反馈类节点（P0-1~P0-5、P1-1、P1-3、P2-1~P2-4）**全部必须真机**。这些是 `chrome.tabs` / `chrome.storage.onChanged` / 弹层失焦 的扩展上下文行为，jsdom 和单测证明不了。

**台账登记（按 §5.5 第 3 条）：**

| 台账 | 对应 | 性质 | 解锁条件 |
|---|---|---|---|
| N218 | P2-5 / STYLE-05 | **已关闭（2026-11-27 21:00）**：起本机后端后三步真机 PASS | — |
| N219 | Phase3-1/2/3 / STATUS-01~03 | **已关闭（2026-11-27）**：只读 status API + 研究卡路径 2 降级，STATUS-01/02/03 真机 PASS | — |
| N220 | P1-2b / EX6-01b | **已关闭（2026-11-27）**：toast/页面同源主证据 + `writeText` 入参加强项 + 空目标负向，未扩任何权限 | — |
| N221 | `gate:tab-order` 覆盖 | **已关闭（2026-11-27）**：四页 11 状态（10 真实 + 1 阳性对照），并修掉「0 尺寸直接判死」这个把 11 条假违例造出来的过滤条件 | — |
| N222 | `gate:tab-order` 判据 | **已关闭（2026-11-27）**：补「焦点不可见」第五条判据；首版是永远绿的，靠阳性对照抓到 `outline-offset` 假变化 | — |

**N221 / N222 的性质说明：** 这两条**不是环境阻断**，是门禁能力缺口（原来的绿是「少测了」和「没判这条」造成的）。登记进台账的原因只有一个：让后来读「gate:tab-order 绿」的人知道这句话在 2026-11-27 之前的真实含义比看起来窄。

P1-4（导入错误分类）**不登记为 gap**：它没有环境阻断，只是需要先造 3 个畸形夹具，属于可立即完成的实现任务，不该进台账当挡箭牌。

**N218 的关闭方式值得留档**：它的解锁条件是「起本机后端」，而这件事**自己就能做**（`cd local-backend && PYTHONPATH=.. python3 -m uvicorn app.main:app --host 127.0.0.1 --port 8000`），不是等外部条件。先前把它当硬阻塞挂着，代价是 5 条证据同时空着（预设只读 / 保存 / 删除 / STYLE-01 自定义项 / STYLE-05）。教训：**标「环境阻断」之前，先确认这个环境是不是自己搭得起来**；能自己搭的就不是阻断，是没做。

### 5.5 收口规则：节点与断言同 commit

为避免再出现“方案写了 18 个节点、断言只有 9 条”的漂移，加一条硬规则：

1. 每个 `P*-*` 节点落地时，**其断言 ID 必须在同一 commit 内出现在 `human-walkthrough.mjs` 或对应测试文件**，否则该节点视为未完成。
2. 断言从“待建”变“已有”时，必须在 `walkthrough.json` 里留下一次真实 PASS 记录，不许只改文档状态。
3. 节点因前置条件不满足而无法真机时，在 §5.4 登记边界 + 替代证据，并在 `known_gaps.json` 记一条 open（含解锁条件），不许静默跳过。
4. 改造方案里的节点编号一旦被实现引用，不得复用或改编号；废弃就标记 `dropped` 并写明原因。

---

## 6. 推荐执行顺序

每个节点后面括号里是它必须带的断言，缺一不算完成（见 §5.5）。

```text
阶段 1（先通后加）✅ 2026-11-27 已完成:
  P0-1 popup 设置入口                  (NAV-01)
  P0-2 pack-editor 来源感知返回        (NAV-02)
  P0-3 编辑器 tab 复用                 (NAV-03)
  P0-4 Pack 保存后刷新                 (PACK-01)
  P0-5 文案拆义                        (NAV-04)

阶段 2（Pack 主链）✅ 2026-11-27 已完成:
  P1-1 导入直达                        (PACK-02 / PACK-02b)
  P1-2 版本只读 + 命令复制             (EX6-01a / EX6-01b)
  P1-3 校验统一状态栏                  (PACK-03)
  P1-4 导入错误分类                    (PACK-04a / PACK-04b + 2 夹具)
  P1-5 导出勾选状态                    (PACK-05)
  P2-3 style 后端空态                  (STYLE-03)      ✅ 2026-11-27
  P2-4 保存失败分类 toast              (STYLE-04)      ✅ 2026-11-27

阶段 3（风格与六范例入口）✅ 2026-11-27 已完成:
  P2-1 风格下拉                            (STYLE-01)      ✅ 2026-11-27
  P2-2 soulProfile 传参                    (STYLE-02)      ✅ 2026-11-27
  P2-5 自定义风格回填                      (STYLE-05)      ✅ 2026-11-27（N218 已关闭）
  Phase3 状态卡（只读）                    (STATUS-01/02/03 + 3 条 CLI)  ✅ 2026-11-27（N219 已关闭）
  全量 Playwright + CLI 烟雾              ✅ 2026-11-27 52/52 · 98 步 · 0 非预期请求失败
```

**三个阶段全部完成（2026-11-27）。** 但三句话必须一起说，否则就是注水：

1. **P2-3/P2-4 的真机证据依赖反向环境。** 它们只在 8000 不可达时触发；最后一轮 8000 是活的，脚本按环境事实记 `skip` 而不是 PASS。它们的 PASS 来自后端下线的那轮（现只能从 `runs/walkthrough-<run_id>.json` 归档里取），行为本身另有 `style-editor-behavior.test.mjs` 的 5 条 jsdom 用例覆盖（空态三件套 / 重试恢复 / 失败分类 / 4xx 与 500 的区别）。
2. **风格链的正常路径已验。** N218 关闭那轮补了 5 条证据（预设只读、保存、删除、STYLE-01 自定义项、STYLE-05 回填），不再是「只验失败路径」。
3. **研究卡没有自动检测，这是设计而不是缺口。** 见 §3 Phase 3 落地记录第 1 条：`probe_login_state()` 实测 7.65s，硬做只会永远转圈。

---

## 7. 不做清单

1. **不把六个范例硬塞进 settings。** settings 是配置页，不是工作台。
2. **不在 popup 里放复杂编辑器。** 400×600 放不下，且弹层会失焦关闭。
3. **不做“假执行”按钮。** 浏览器不能跑 shell；没有后端 API 就不做可点击执行。
4. **不重复实现 Pack 校验。** 前端只做输入级校验，schema/兼容性以 CLI/后端为准。
5. **不用 `window.close()` 当万能返回。** 返回目标必须与来源一致。
6. **不为了“看起来串起来”而隐藏失败。** 后端/Hook/研究状态必须真实。

---

## 8. 一句话结论

**先把四页做成一条可信的 Pack 生产链：popup 能进 settings，编辑器能回到来源，保存后列表能刷新，风格能被 popup 选中。** 六个范例里，一/二做成完整 UI 链，六做成部分 UI + CLI，三/四/五用 settings 状态卡 + CLI 入口，不硬塞、不伪装。

**验收口径同样收一句：** 18 个节点对应 19 条目标断言，目前 0 条落地——现有 28 条真机断言只是改造前的现状基线，不能替代。导航与反馈类全部真机，数据依赖类（P1-2b / P2-5 / Phase3）写明替代证据与解锁条件；节点与断言同 commit 落地，不齐不算完成。
