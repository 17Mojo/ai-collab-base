# 阶段 2 回执：Pack 主链闭环（P1-1 ~ P1-5）

- 日期：2026-11-27
- 对应方案：`PLAN-FOUR-PAGE-REFORM-2026-11-27.md` §3 Phase 1、§5.0（P1-1 ~ P1-5 六行）
- 结论：**五个节点 + 9 条编号断言全部落地，真机 45/45 PASS · 82 步 · 0 page error。**
- 口径：真机带编号断言 17 条 / 11 个断言 ID（P0 的 8 条 + 本轮 9 条）。其余 28 条是改造前基线，不能拿来充新行为。

---

## 1. 节点 × 断言对照

| 节点 | 落地内容 | 断言 | 真机观察值 |
|---|---|---|---|
| P1-1 | `?action=import` 一打开就展开导入区、确认按钮禁用、焦点落 `importBtn` | PACK-02 | `visible=true confirmDisabled=true focus=importBtn status="请选择要导入的 JSON 文件（…）"` |
| P1-1（入口侧） | 设置页「Pack 管理」新增「导入」按钮，真实可点 | PACK-02b | `newPage=false url=…pack-editor.html?action=import&from=settings visible=true focus=importBtn` |
| P1-2a | 版本只读（`SPAN` 不是 `input`，不能就地改）+ 目标版本可填 | EX6-01a ×2 | 新建：`version="1.0.0" tag=SPAN target="2.0.0"`；打开已有：`页面="1.0.0" storage="1.0.0"` |
| P1-2b | 复制兼容性检查命令，命令同时常显在页面上 | EX6-01b | 页面与期望命令逐字相同，`状态栏含命令=true 回读=一致` |
| P1-3 | 校验统一到状态栏（分行）+ 字段 `aria-invalid` + 焦点落到第一个错处 | PACK-03 | `bullet 行数=2 whiteSpace=pre-wrap aria-invalid=true/true focus=packId` |
| P1-4 | 非法 JSON ⇒ 「文件畸形」，且不放出合并选项、确认按钮不可点 | PACK-04a | `status="导入失败（文件畸形）：文件格式错误 —— broken.json 不是合法的 JSON（…）" panel=false confirmDisabled=true` |
| P1-4 | 合法 JSON 但缺 `metadata.pack_id` ⇒ 「缺字段」 | PACK-04b | `status="导入失败：缺字段（缺少 metadata.pack_id）"` |
| P1-5 | 导出后点名导出了哪几个、勾选不清空、真的产出文件 | PACK-05 | `状态="导出成功：已导出 1 个（walkthrough-probe-022372）" 导出后仍勾选=1 下载文件=selected-packs-2026-11-27.json` |

证据：`collaboration/results/real-machine-runs/evidence/human-walkthrough-2026-11-27/walkthrough.json`（`summary.checks = {total:45, passed:45, failed:0}`，`steps=82`，`page_errors=[]`）。

---

## 2. 四处必须写清的实现决定

### 2.1 导入入口放在设置页，没放在 popup

方案原文是「**popup 的**『导入 / 管理』支持直达导入」。实际做的时候发现两头都不通：

- P0-5 刚把那对歧义文案收成一个「📦 管理 Pack」，320px 弹窗再塞一个「导入」，等于**重新造出两个「导入」**；
- 更要紧的是：第一版只做了页面侧。`?action=import` 页面认，但 **UI 里没有任何按钮指向它** —— 这条断言能过，只因为脚本自己把地址栏打对了。这是典型的「断言绿、功能不可达」。

所以补了设置页「打开 / 导入」并排两个动作（`#importPackBtn`），并把 PACK-02b 定为**真实点击**：点一下、不许多开 tab、URL 必须变成 `action=import`、导入区必须展开、焦点必须落在按钮上。

### 2.2 复用已有 tab 时，带意图参数必须真的导航

`openOrFocus` 原本复用已有 tab 只 `tabs.update({active:true})`、**不换 URL** —— 这是刻意的，换 URL 会重载页面、丢掉未保存的表单。

但这条规则对 `?action=import` 是错的：参数本身就是用户这一下的目的。只聚焦不换 URL ⇒ 用户点了「导入」，看到上次停在的列表页，**没有任何报错**。属于最坏的一类失败：静默。

现在用 `hasIntent()` 分流：

| 目标 | 判据 | 复用时的动作 |
|---|---|---|
| 纯导航（只有 `from`） | `hasIntent=false` | `{active:true}` —— 不换 URL，保护表单 |
| 带意图（有 `action` 等） | `hasIntent=true` | `{url, active:true}` —— 必须导航 |

单测覆盖四条：只有 `from` 不是意图 / 带 `action` 是意图 / 无查询串不是意图 / 带意图时 `update` 必须含 `url`。另加一条**反向**断言：只有 `from` 时 `props` 里不许出现 `url`（防止有人日后图省事改成「一律导航」，把表单悄悄清掉）。

### 2.3 P1-4 只有两类可断言，「重复」走不到

方案写三类（文件畸形 / 缺字段 / 重复）。实现时核对后台协议发现：「已存在」被单独放进 `skipped`，那是**正常结果**，永远不进 `errors`；而分类函数只处理 `errors`。

结论：

- 真机断言只有 PACK-04a / PACK-04b 两条；
- `duplicate` 标签作为**防御**保留（万一将来后台把它塞进 `errors`，用户至少看到「重复」而不是「其他失败」）；
- `classifyImportError` 的注释里写明它当前走不到，**禁止拿它凑成三类通过**。

这一条同时改了方案 §5.4 的判过标准（3 夹具 → 2 夹具）。

### 2.4 剪贴板：回读是加强项，不扩权限

按 §5.4 / N220：主证据是「按钮可点 + 命令常显原文 + toast 内容一致」，`navigator.clipboard.readText()` 读到就比对、读不到不算失败。**没有为测试给扩展加 `clipboardRead`。**

本轮真机恰好读到了（`回读=一致`），但这属于运气好，不是判过前提 —— 断言写成「读不到也算过」，就是为了下次环境变了不会假红。

---

## 3. 被门禁与真机打回的四处（修复记录）

真机不是走过场，下面四条是**先红后绿**，修复方式一并记下，避免后人重犯。

| 现象 | 根因 | 修法 |
|---|---|---|
| `gate:geometry` FAIL：`#compatTarget` 边界对比度 **2.60:1** | `.version-bar` 铺了 `--pp-surface-2`，输入框边框在深一档底色上掉到 2.60（门禁要 ≥3:1） | 去掉 `.version-bar` 背景色，分组靠边框；对比度回到 **3.55:1**（`pack-editor.html:179-180` 有注释） |
| 真机 PACK-03 FAIL：`aria-invalid=null` | `packIdInput.classList.add('error')` 绕过 `markFieldError()`，只加视觉红框、不写无障碍属性 | 两个基础字段统一走 `markFieldError()`（同时写 `.error` 与 `aria-invalid`） |
| 真机卡死：`.pack-select` 点击无响应，重试到 page closed | 命中的是 **disabled 的默认 Pack**，Playwright 一直等它变 enabled | 选择器改 `.pack-select:not([disabled])` |
| 下载事件永远等不到（`下载事件=无`） | `waitForEvent("download")` 挂在 **context** 上；下载事件只在 page 级派发 | 改挂 `editor.waitForEvent("download")`，PACK-05 断言补 `!!dl` |

另有一处**测试自身的环境漂移**：PACK-02 用临时页验完就关掉，而那个临时页启动时 `registerSelf()` 会把登记表里的 `pack-editor.html` 抢成它自己 —— 它一关，登记表指向死 tab。后面 PACK-02b 就会先撞死 id、再新建 tab，断言看到「多开了一个」。修法是让真正还在的编辑器重新登记（不是放宽断言）。

---

## 4. 门禁结果（本轮全绿）

| 门禁 | 结果 |
|---|---|
| `npm test` | `# tests 1344 / # pass 1343 / # fail 0 / # skipped 1` |
| `npm run lint` | 干净（无输出） |
| `gate:tab-order` | 违例合计（不含阳性对照）**0**；阳性对照三条故障全部被抓 |
| `gate:a11y` | PASS（阻断级 0 条，non-blocking 0 条；popup 选中态 111 节点） |
| `gate:geometry` | PASS（0 条）；尺子自检通过 |
| `gate:pack-select` | PASS |
| `gate:pack-chain` | 共 14 项：通过 14 · 不通过 0 |
| `gate:history` | PASS（模式：门禁） |
| `test_declared_env_and_gaps.py` | 11 passed |
| `validate_collaboration_governance.py` | `[OK] collaboration governance validation passed` |
| `human-walkthrough.mjs` | `status PASS · steps 82 · checks 45/45 · page_errors 0` |

---

## 5. `downloadJSON` 的 A/B 对照（本节由 `pack-editor.js` 注释直接引用）

> 一句话结论：**两种写法在本机都能下载 ⇒ 本次改动是加固，不是修 bug。** 注释与文档里都不许写成「修了一个下载 bug」。

改的是三处：锚点挂进 `document.body`、点完 `a.remove()`、`revokeObjectURL` 推迟到 10s。

探针：`chrome-extension/tests/real-machine/probes/download-json-ab.mjs`（真实 Chromium + unpacked 扩展 + 真实 `download` 事件，同一 profile 内 A/B 各跑 2 轮）。

| 轮次 | 写法 | `downloaded` | 文件名 |
|---|---|---|---|
| round1 | A 老写法（游离节点 + 点完立刻 revoke） | **true** | `download-ab-old.json` |
| round1 | B 新写法（挂 body + remove + 10s revoke） | **true** | `download-ab-new.json` |
| round2 | A 老写法 | **true** | `download-ab-old.json` |
| round2 | B 新写法 | **true** | `download-ab-new.json` |

`oldAllDownloaded=true · newAllDownloaded=true`，探针自判结论落在「加固，不是修 bug」这一支。证据：`collaboration/results/real-machine-runs/evidence/download-json-ab-2026-11-27.json`。

探针把三种可能都写成了显式分支，避免下次有人凭印象复述：

- A、B 都能下 ⇒ 加固；
- 只有 B 能下 ⇒ **确实是修 bug，回执必须改口径**；
- 都不能下 ⇒ 结论不成立，不许下判断。

---

## 6. 边界：仍然没有证据的地方

| 位置 | 现状 | 台账 |
|---|---|---|
| style-editor 预设只读 / 保存 / 删除 | 8000 拒连（`net::ERR_CONNECTION_REFUSED`），只有「无法连接后端服务」这类边界观测 | N218（P1 open，解锁条件：8000 可达且 `/api/soul/styles` 返 200 数组） |
| Phase3 三张状态卡 | 浏览器跑不了 CLI，取数路径不存在 | N219（P1 open） |
| EX6-01b 剪贴板回读 | 本轮读到，但不作为判过前提 | N220（P2 open，禁止为测试扩 `clipboardRead`） |

`page_errors=[]`，`request_failures` 仅有 style-editor 的两次 `ERR_CONNECTION_REFUSED` —— 与「后端没起」这一事实一致，不是新问题。

---

## 7. 与方案的三处文字对账（已同步回 `PLAN-FOUR-PAGE-REFORM-2026-11-27.md`）

| 方案原写法 | 改为 | 理由 |
|---|---|---|
| 「popup 的导入/管理支持直达导入」 | 入口在设置页，popup 保持单按钮 | 320px 弹窗会出现两个「导入」，与 P0-5 冲突 |
| P1-4「三类畸形夹具」 | 两夹具（非法 JSON / 缺字段） | 「重复」在 `skipped`，进不了 `errors` |
| 落地状态「8 / 19」 | 「11 / 19 节点；17 条编号断言」 | 只报物理断言条数会把 5 个节点说成 8 个 |

---

## 8. 一句话结论

阶段 2 的五个节点已经**真机可走通、断言可复现、失败可归因**；其中三处「按方案做会造假」的地方（不可达的导入入口、被吞掉的意图参数、走不到的重复分类）都改成了实话，而不是改断言迁就实现。
