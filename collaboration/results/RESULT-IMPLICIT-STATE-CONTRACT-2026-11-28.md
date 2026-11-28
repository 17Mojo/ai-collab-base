# 隐式状态机枚举与状态契约层样板（2026-11-28）

## 用户要求

原话：**「出我应用里所有隐式的状态机。做一个最好的决定，同时提升三件事：用户体验（UX）、开发者体验（DX）、智能体体验（AX），而且不能弄坏任何东西。」**

四个约束必须同时满足：枚举要全、决策要唯一、三维都要提升、零回归。

---

## 一、枚举结果：21 个隐式状态机

判据：状态没有类型/枚举声明，靠 boolean 组合、`dataset.state`、DOM class、`disabled`/`hidden`、中文文案或模块变量维系，且**有第二个读者**（用户、别的模块、测试或智能体）。只读调研，不改动。

### A. 弹窗 `public/popup.js`（7 个）

| ID | 状态机 | 隐式载体 | 取值 | 转换事件 | 第二读者 |
|---|---|---|---|---|---|
| S1 | **平台就绪态** | `platformStates` Map + `dataset.state` + 徽标文案 + `checkbox.checked` + `button.hidden/textContent` + CSS | 原为 4 态，「检测中」只存在文案里 | PROBE 回执 / 点「打开」 | 用户 · popup 逻辑 · 测试 · 智能体 |
| S2 | 状态栏 | `#status.textContent` + class | 空闲/生成中/成功/失败 | 异步回执 | 用户 · 历史测试（曾靠它判 PASS） |
| S3 | Pack 选中 | `input.checked` + `.selected` class | 单选 1 of N | 点击 / 方向键 | 运行按钮 · `gate:pack-select` |
| S4 | 三按钮忙态 | `disabled` + `textContent` | 空闲 / 忙碌 | 点击 → 异步回执 | 用户（防重复提交） |
| S5 | Studio 产物态 | 折叠态 + 7 个 checkbox | 折叠/展开 × 多选 | toggle / 勾选 | 生成请求 |
| S6 | Notebook 上下文 | 上下文 ID + 显示文案 | 无 / 有 | 上下文探测 | 生成请求 |
| S7 | 面板折叠 | toggle 文案 + `hidden` + `aria-expanded` | 展开 / 收起 | 点击 | 用户 · `gate:tab-order` |

### B. 设置页 `public/settings.js` + `public/advanced-cards.js`（2 个）

| ID | 状态机 | 隐式载体 | 取值 | 转换事件 |
|---|---|---|---|---|
| S8 | 两段式危险确认 | `dataset.confirm` + 按钮文案 | 待确认 / 确认中 | 点一次 → 再点一次 |
| S9 | 高级状态卡探测 | 卡片 class + 文案 + 轮询 | 未知 / 检测中 / 可达 / 不可达 | `advRefreshBtn` / 定时 |

### C. Pack 编辑器 `public/pack-editor.js`（3 个）

| ID | 状态机 | 隐式载体 | 取值 |
|---|---|---|---|
| S10 | 导入态 | 进度文案 + 合并/覆盖选择 + 错误分类 | 待导入 / 导入中 / 成功 / 分类失败 |
| S11 | 编辑器态 | 列表/新建/编辑视图 + 字段 dirty | 列表 / 新建 / 编辑 |
| S12 | 版本兼容性检查态 | 目标版本输入 + 命令输出 + 结论文案 | 未检查 / 检查中 / 通过 / 不通过 |

### D. 风格编辑器 `public/style-editor.js`（2 个）

| ID | 状态机 | 隐式载体 | 取值 |
|---|---|---|---|
| S13 | 风格编辑态 | 列表/新建/编辑视图 + 表单 | 列表 / 新建 / 编辑 |
| S14 | Toast 态 | toast class + 文案前缀 | 成功 / 未启动 / 网络 / 校验失败 |

### E. 后台、内容脚本与适配器（7 个）

| ID | 状态机 | 文件 | 隐式载体 |
|---|---|---|---|
| S15 | 执行状态双写 | `src/background/pack-executor.js` | storage 记录 + runtime 回执 |
| S16 | 多平台执行态 | `src/background/multi-platform-executor.js` | 每平台并行状态 + 汇总 |
| S17 | 平台登录探测态 | `service-worker.js` · `content/login-probe.js` | `opened` × `loggedIn` boolean 组合 + `signal` |
| S18 | NotebookLM 产物态 | `notebooklm-packexecutor-bridge.js` | 选中上下文 + 产物 ID + 结果 |
| S19 | 生成等待态 | `content-script.js` | `isTyping` + 轮询 + 超时 |
| S20 | 错误采集态 | `content-script.js` · `server-error-watch.js` | DOM 错误元素 + 采集开关 |
| S21 | 站点发送按钮禁用态 | `adapter-utils.js` + 各 adapter | `sendButton.disabled` + 站点特定选择器 |

**结论**：21 个里，S1 最糟——唯一一个「状态不在枚举里」、且被 6 个载体同时持有、又跨 popup ↔ SW ↔ content script 三层的状态机。

---

## 二、决策：做「状态契约层」样板，不做全量重写

三个候选：

| 方案 | 做法 | 判定 |
|---|---|---|
| A 全量重写 | 21 个状态机全部改成显式 FSM | **否**。改动面覆盖所有真机门禁，直接违反「不能弄坏任何东西」 |
| B 只补文档 | 写一份状态字典 | **否**。DX/AX 没有可执行提升，文档会漂移 |
| **C 契约层样板** | 选 S1，定义唯一枚举 + 投影函数 + 只读快照；其余 20 个保持并加护栏 | **选定** |

**为什么是 S1**：它是唯一同时卡住三维的状态机——

- UX：初始渲染写 `dataset.state='unknown'` 配 `textContent='检测中…'`，CSS 没有 `detecting` 规则，用户看不出在探测，`closed`/`unknown` 语义不同却长得一样。
- DX：同一状态 6 处手工同步，改一处漏五处。
- AX：智能体读 `dataset` 得「未知」、读文案得「检测中」，两个答案；且没有稳定的机器可读快照，只能靠中文文案反推——本项目已有多次「靠 #status 文案判 PASS」的教训。

**边界（写死在代码注释与测试里）**：不改按钮门控规则、不改默认勾选规则、不改现有文案语义、不动其余 20 个状态机。这一版只证明契约本身不会弄坏东西。

---

## 三、落地内容

| 文件 | 改动 |
|---|---|
| `public/ui-state.js`（新增） | 唯一枚举 `PlatformState`（5 态）；`projectPlatformState()` / `platformReason()` / `renderPlatformBadge()` / `snapshot()`；DOM 只是投影 |
| `public/popup.js` | 删本地枚举副本与判定函数；初始渲染走 `renderPlatformBadge(badge, null)`；回执走 `renderPlatformBadge(badge, probeSt)`；暴露只读 `window.__ppState()` |
| `public/popup.html` | 先加载 `ui-state.js` 再加载 `popup.js`；补 `detecting`/`closed`/`unknown` 三态 CSS |
| `static-assets.cjs` | `STATIC_FILES` 加入 `ui-state.js`（否则装好的扩展里 404） |
| `tests/ui-state.test.mjs`（新增） | 15 条：投影兼容、五态互异、三处同源、只读快照、源码护栏 |

**三维收益**

- **UX**：`detecting` 成为真枚举并有独立 CSS；`closed` 与 `unknown` 不再长得一样；探测结束能回到确定态。
- **DX**：枚举、文案、投影规则集中到一个可单测模块；源码护栏钉住接线方式，旧逻辑写不回去。
- **AX**：`window.__ppState()` 提供 `{platformId, state, reason, signal, selected}` 稳定字段；`selected` 单列，不把「用户勾选」和「系统判定」混成一个字段。
  - ⚠️ **2026-11-28 回溯修正**：初版只写「只读、无 setter」，真机探针证伪了它——普通赋值就能覆盖入口。已改用 `Object.defineProperty(writable:false, configurable:false)` 钉死，护栏同步翻转。详见 `RESULT-UI-STATE-READONLY-PROBE-2026-11-28.md`。

---

## 四、过程中发现并修复的语义 bug（这条是本次真正的风险点）

全量单测第一次跑出 2 条红，其中一条不是「旧测试过期」，而是**实现把行为弄坏了**：

- 现象：`tests/popup-platform-state.test.mjs:184` —— 探测返回空数组时徽标显示「检测中…」，旧期待「未打开」。
- 根因：探测**已经成功返回**（只是空数组），Map 里没有记录，`platformStates.get(id)` 得 `undefined`；契约把这个 `undefined` 当成「尚未探测」投影成 `detecting`。用户会永远看到转圈。
- 判定：`detecting` 只适用于**初始渲染那一次**（显式传 `null`）。回执已到达后，Map 里没记录 = 后端报上来的平台里没有它 = `closed`。
- 修法：`applyPlatformStates()` 里显式构造 `{platformId: id, opened: false, loggedIn: null}` 再交给投影，不把 `undefined` 原样丢进去。契约注释写明边界，并加源码护栏测试。
- 变异验证：把 `renderPlatformBadge(badge, probeSt)` 改回 `(badge, st)` ⇒ **只红新护栏那一条**，其余 14 条仍绿；复原后全绿。证明护栏真能抓到这个回归，不是摆设。

第二条是构建清单遗漏：`ui-state.js` 没进 `STATIC_FILES`，装好的扩展里会 404。已补，并实测 `dist/ui-state.js` 存在、`dist/popup.html` 按顺序引用。

---

## 五、验证结论

| 项 | 结果 |
|---|---|
| `npx eslint .` | rc=0 |
| 全量单测 | 1443 tests / 1442 pass / 0 fail / 1 skipped |
| `npm run test:all`（lint + 单测 + 7 门禁） | **rc=0** |
| `gate:tab-order` 阳性对照 | 注入 4 条故障全被抓到；真实违例 0 |
| 构建产物 | `dist/ui-state.js` 存在；`dist/popup.html` 引用顺序正确 |
| 真人走查 `human-walkthrough.mjs` | **57/57**，skip 0，request_failures 0 |
| interaction gate `audit:interaction:gate` | **PASS**，新增 0 / 消失 0 / 变差 0 / 变好 0 |

> 口径：本表最初取自**工作树**，当时测试库存清单提示「结论含未提交用例，不可作为 commit 级结论引用」。代码已在 `df0723d` 提交，并在该 HEAD 上重跑全套取得 commit 级结论：**1443/1443、skip 0、未跟踪 0**，走查 57/57，interaction PASS 且基线零差异。详见 `RESULT-COMMIT-LEVEL-STATE-CONTRACT-df0723d-2026-11-28.md`。

---

## 六、其余 20 个状态机的处置

本轮**一个都没动**。理由：契约层样板必须先自证「不弄坏东西」，再谈迁移。

- 已完成显式化的：S1（平台就绪态）。
- 保持原样 + 已有门禁护栏的：S3/S7（`gate:pack-select`/`gate:tab-order`）、S8/S14（`gate:history`）、S9/N226 探针、S15–S21（各执行链门禁）。
- 后续若迁移，按同一顺序：先写纯函数契约 → 再改接线 → 再补源码护栏 → 再跑全套验证。不得反过来。

---

## 七、interaction gate 补记

`npm run audit:interaction:gate`，15 分 46 秒，rc=0：

- 状态 20 个 · 元素条目 388 个（唯一选择器 131）。
- `ok=378 warn=22 blind=0 gap=0`；warn 22 条全部在既有 baseline 的 `meta.accepted_non_ok` 里，非本轮新增。
- 预期内失败 192 条（N229 已声明的 `/api/orchestration|hooks/status` 404，测试装置回声，不计入报错）。
- **与基线 `2026-11-27T16:19:55.346Z` 对比：新增 0 · 消失 0 · 变差 0 · 变好 0**。

这条是最硬的回归证据：契约层替换了平台就绪态的接线方式，但交互探针观测到的**每一个**元素状态都与基线逐字一致——UX 的可见改善（detecting 有 CSS）来自新增视觉规则，没有以改变任何既有交互行为为代价。
