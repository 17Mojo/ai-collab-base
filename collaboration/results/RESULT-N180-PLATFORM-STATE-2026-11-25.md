# RESULT — 全量变异收口 + 多平台面板状态化（N180/N181）

- **状态**: completed
- 日期：2026-11-25 12:27–13:05（GMT+8）
- 触发：用户两条指令 —— ① 全量变异（285 条）未跑；② 多平台默认全勾要改、补活跃状态、平台无法增删、**首次用户登录完全没考虑**
- 交付：`chrome-extension` 侧登录态探测 + 平台行状态化 + 首次引导；台账 2 条

## 总判

两件事都做完了。全量变异 **285 条全部杀死、0 存活**，两轮叠起来的「结论不完整」正式收口。

多平台面板从「4 个一律勾上的 checkbox」变成「每行带状态 + 出口，只勾已登录的」。关键不是界面变好看了，而是**扩展第一次知道自己面对的是什么状态**——在此之前它对「用户登没登录」一无所知，未登录的代价是**白等 180 秒**。

## 一 · 全量变异：285 条全杀

```
全部 285 条变异都被杀死。
EXIT=0
```

包括上一轮遗留的 N172 锚（曾因锚点漂移被误报成「守护有洞」），以及本轮新增的 N176–N179 四条。

一处必须说明的口径：清理阶段残留 347 个文件（沙箱的批量删除阈值 50），脚本按 2026-11-21 的设计**只警告、不改退出码**。所以「EXIT=0 + 285 全杀」是可信的，但 `.mutation-tmp/` 需要人工清（已在 `.gitignore`）。

## 二 · 多平台面板（N180，P1）

用户四条反馈与改前事实：

| 用户说的 | 改前实际 |
|---|---|
| 默认全勾要改 | `cb.checked = true` 写死 |
| 补活跃状态 | 每行只有平台名 |
| 增删无法操作 | 只有一个 checkbox；`openPlatformTab()` 写好了但**零调用方** |
| 首次登录没考虑 | 生产代码**没有任何登录态探测** |

### 未登录的真实代价（为什么这是 P1）

| 情形 | 改前表现 |
|---|---|
| 整页是登录页 | 立刻 `Chat input not found` + 一句通用「如要求先登录请先登录」|
| **登录弹窗盖住输入框** | **注入成功、点击无效、等满 180 秒** 才报 `SEND_NOT_SUBMITTED` |

第二种是 chatglm / yuanbao 的真实形态：**页面先把输入框渲染出来，再把登录弹窗盖上去**。而 `findElement()` 不判可见性，所以「找到输入框」被当成了「可以用」。

### 四件事一起做

1. **登录判据搬进生产**（`src/content/login-probe.js`）：移植自 `tests/real-machine/login-verdict.mjs`（N68/N71/N148 三轮真机误判的产物）。优先级：URL 认证路径 → 可见登录弹窗 → 退出登录/登录提示语 → 输入框（弱正向）→ unknown。**只读 DOM，不加任何权限，不碰 cookie。**
2. **消息通道**：content 加 `PROBE_LOGIN`；service worker 加 `PROBE_MULTI_PLATFORM_STATE` / `OPEN_PLATFORM_TAB`（后者接上那个零调用方，并支持「已有标签页就切过去」）。
3. **面板四态**：`已登录 / 未登录 / 未打开 / 状态未知`，每行带徽标 + 动作按钮。默认**只勾已登录**；`loggedIn === null` 单独一档，不勾也不猜。
4. **首次引导**：按状态三句话 —— 一个都没开是「第一次用：先点『打开』…」，开了没登录是「点『去登录』…」，有可用平台是「已勾选已登录的平台」。

### 真机实测（400×600）

第一版把「并发注入并共创」按钮顶到 `top 580 + 38 > 600`，**下半截被切掉**。把引导文案移到按钮**下方**后：按钮 `top 536 / bottom 574`，`fullyInView: true`。

四个未打开的平台正确显示「未打开 + 打开」，首次引导生效。

## 三 · N181：未打开的平台不进失败清单

```
勾选 4 个、只开 2 个 → totalPlatforms=2, failed=0, failedPlatforms=[]
```

用户看到「2 成功、0 失败」会以为一切正常，实际有两个他勾的平台**根本没发出去**。而 N177 刚补的文案承诺「没开的会失败，失败原因显示在下面」。

修法上加了一个限定：**只在调用方显式点名 `platformIds` 时才把缺失算失败**。缺省（内部「全发一遍」）不算——这是语义本来就该如此，不是为了让测试通过。

## 四 · 两个实现层的坑（都差点让门禁给假绿灯）

1. **`isVisible()` 不能用全局 `getComputedStyle`**。本模块也会在 jsdom 里跑，那里没有全局那个；用 `typeof getComputedStyle === "function"` 做特性检测会让整段样式检查被**静默跳过**，测试会全绿地证明「隐藏的登录弹窗也算登录墙」。改成从 `el.ownerDocument.defaultView` 取。
2. **`Number(style.opacity) === 0` 是坑**：jsdom 返回空字符串，`Number("")` 是 0，于是「没设 opacity」被判成全透明 —— 把「有输入框的已登录页」判成了不可见。

另有一条变异当初存活，暴露的是**测试自己的洞**：「所有状态都不给动作按钮」存活，因为断言只读 `textContent`，而 `hidden` 的元素照样读得到文字。补 `btnHidden === false` 后杀死。

## 五 · 三个决策（用户已选）

| 问题 | 选择 |
|---|---|
| 平台登录态怎么探测 | **页面元素探测**（不加权限） |
| 平台增删做到哪 | **勾选 + 一键打开**（4 站内，不碰白名单红线） |
| 范例四 | **走 CLI 通路重开**（`dispatch_notebooklm.py` + `nlm login --check`） |

## 执行命令

```bash
cd chrome-extension

# 全量变异（约 45 分钟，285 条）
node tests/real-machine/mutation-check.mjs

# 定向变异（本轮新增门禁）
MUTATION_TESTFILE=popup-platform-state.test.mjs node tests/real-machine/mutation-check.mjs
MUTATION_TESTFILE=login-probe.test.mjs node tests/real-machine/mutation-check.mjs

# 门禁
npm run build
npm test
npm run lint
node tests/real-machine/ui-geometry.mjs --gate
node tests/real-machine/axe-audit.mjs --gate
node tests/real-machine/ax-tree-audit.mjs --gate
node tests/real-machine/popup-keyboard-probe.mjs --gate
node tests/real-machine/walkthrough-run-history.mjs --gate
node tests/real-machine/walkthrough-pack-chain.mjs --gate
npm run audit:ui-acceptance

# 真机（改完 public/ 必须 build，否则验的是 dist 里的旧代码）
node tests/real-machine/browser-host.mjs serve      # 独立后台任务，别用 & 收尾
EXPLORE_OUT=.runtime/evidence/n180-platform-state \
  node tests/real-machine/second-pass-explore.mjs
```

⚠️ 六个 `gate:*` 脚本各自先 `npm run build`，**不能并行跑**（会互相清写 `dist/` 与 `.vite-tmp/`）。

## 验证结果

- `npm test` **1197/1197**（新增 18 条：`login-probe.test.mjs` 10 + `popup-platform-state.test.mjs` 8）
- 变异：全量 **285/285 全杀**；新增锚 **5/5 + 3/3 全杀**
- lint 0；geometry PASS（`.platform-open` 按 28px 档）；a11y 违规 0；ax 拦截 0
- pack-select / history / pack-chain PASS；UI 走查 **31/31 ok**
- 真机 400×600：按钮 `fullyInView: true`，四态徽标与首次引导均正确

## 风险

1. **登录判据是启发式的**，一定会误判一部分页面。已用「四态 + 状态未知」兜住（判断不了就不猜），但用户可能看到「状态未知」不知何意 —— 徽标 `title` 里有判据原文（如「容器 login-container 可见（360×480）」）。
2. **判据依赖尺寸阈值**（弹窗 ≥ 200×150）。平台改版把弹窗做小、或做成非居中嵌入块，会漏判。漏判的后果是回到「等 180 秒」，不是更坏。
3. **`probeMultiPlatformStates()` 在 popup 打开时同步跑**，每个已开平台一次 `sendMessage`。4 个平台最多 4 次往返，实测无明显延迟，但若将来平台数增加需要批量/缓存。
4. **`OPEN_PLATFORM_TAB` 会真的打开标签页**。用户点「打开」是有意的，但如果他连点 4 次会开 4 个页面（已有标签页时只切过去，所以不会重复开同一个）。
5. **N181 的 `failed` 计数语义变了**：显式点名时，未打开的算失败。若有下游只依赖 `failed === 0` 判成功，行为会变严 —— 这是有意的。

## 回滚

```bash
# 整体
git revert <本提交哈希>

# 只回滚扩展侧，保留台账/回执
git checkout HEAD~1 -- chrome-extension/public/popup.js \
                        chrome-extension/public/popup.html \
                        chrome-extension/src/background/service-worker.js \
                        chrome-extension/src/background/multi-platform-executor.js \
                        chrome-extension/src/content/content-script.js
rm -f chrome-extension/src/content/login-probe.js
npm run build          # 必须重建，否则真机仍跑新代码
```

回滚后需在 `chrome://extensions` 刷新扩展。

## 台账

**181 条 = 173 closed + 4 wontfix + 4 open**（N168 / N169 / N170 / N171，全 P3）。本轮新增并关闭 N180（P1）、N181（P2）。**P1 / P2 仍为 0。**

## 未做

**范例四（NotebookLM，走 CLI 通路）本轮未动** —— 用户已选定方向，但它是一个独立子项目（CLI 通路接线 + `nlm login` 登录态 + 验收判据修正 + 文档 D0 改判），与本轮扩展改造没有代码依赖，需要单独开一轮。本回执不声称它有任何进展。
