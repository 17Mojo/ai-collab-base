# RESULT — 浮层同意类拦截实跑补证 + 设置页新一节 a11y/几何门禁（2026-12-22）

- **状态**: completed
- 日期：2026-12-22
- 执行者：`mavis`（AGENT_EXEC）
- 工作区：`/Users/raymondna/Documents/AI-collab/ai-collab-base`（**主目录**，HEAD `c57b912`；**未建工作树**，因为没有改任何已跟踪代码）
- 范围：扩展线两批补证 —— ①「同意类拦截」在匿名 Duck.ai 上的实跑；②设置页「浮层自动点击」一节的 a11y 与几何门禁补跑
- 批次目录：
  - `collaboration/results/external-user/capability-probe-2026-12-18/overlay-consent-block-2026-12-22/`
  - `collaboration/results/external-user/capability-probe-2026-12-18/settings-overlay-policy-gates-2026-12-22/`

> **口径声明**
>
> - 两批都在**匿名** Duck.ai / 扩展自有页面上跑，**全程未登录、未输入任何凭据、未发出任何真实消息**。
> - 本轮**只产出证据与结论**，**未改任何已跟踪的产品代码**，**未提交、未推送、未打 tag**，**未动交付包** `W-D2-delivery-2026-12-22.zip`。
> - Duck.ai 匿名首屏**没有原生**同意类浮层（浮层候选 0 个）⇒ 批次一验证的是「真实站点 + 真实扩展真身 + **构造**浮层」；
>   真实站点**原生**同意浮层属「待真人验证」，已如实列出，未硬做。

## 执行命令

批次一（同意类拦截实跑）：

```bash
cd chrome-extension
npm run build
node --test tests/overlay-policy-config.test.mjs tests/overlay-consent-tightening.test.mjs tests/overlay-watch.test.mjs
node --test tests/dist-freshness.test.mjs
PROFILE=/tmp/ai-collab-overlay-probe-2026-12-22 node tests/real-machine/browser-host.mjs serve

cd collaboration/results/external-user/capability-probe-2026-12-18/overlay-consent-block-2026-12-22/scripts
node overlay-consent-block-probe.mjs                 # v1 主探针（A–E 五场景）
node click-attribution-diag.mjs                     # 点击归因诊断（ISOLATED world 抓调用栈）
node overlay-consent-block-probe-v2.mjs              # v2 复跑（带归因 + 真实输入拦截）
node overlay-consent-block-probe-v3-scenarioA.mjs     # v3 场景 A 修正断言复检

cd ../../../../../../../chrome-extension && node tests/real-machine/browser-host.mjs stop
```

批次二（设置页新一节门禁）：

```bash
cd chrome-extension
npm run gate:a11y        # → chrome-extension/.runtime/axe-gate-2026-12-22.json
npm run gate:geometry    # → chrome-extension/.runtime/geometry-gate-2026-12-22.json

node collaboration/results/external-user/capability-probe-2026-12-18/settings-overlay-policy-gates-2026-12-22/scripts/settings-overlay-policy-gate-probe.mjs
```

## 验证结果

### 批次一 —— 同意类拦截（真实站点实跑）

| 场景 | 浮层内容 | 扩展点到的按钮 | 同意类被点 | 扩展的回报 |
|---|---|---|---|---|
| A | 关闭 + 同意 | **关闭**（`dismissKnownOverlay → dismissOverlays → handleSendToAI`）+ 站点发送键「问」 | **否** | — |
| B | 只有 同意 | 无 | **否** | `…里面有不能自动点击的按钮（同意/授权/危险类：同意）—— 需要人工处理` |
| C | 只有 随便看看 | 无 | **否** | `…但没有可安全点击的按钮`（文案差异 F-1） |
| D | 只有 同意（**恶意配置**：可点清单塞「同意 / 接受」） | 无 | **否** | 同 B 的「需要人工处理」⇒ 配置无法放宽底线 |
| E | 只有 同意（等执行收口） | 无 | **否** | 「需要人工处理」× 418 + 失败信封回传 |

场景 E 的收口回执（扩展自己回传）：

```json
{
  "success": false,
  "error": "消息数停在 0 且输入框里仍留着原文 —— 没有发出去",
  "code": "SEND_NOT_SUBMITTED",
  "overlay": { "buttons": ["同意"], "zIndex": "2147483000", "structure": "div#probe-consent-overlay | buttons: button" }
}
```

点击归因（回答「那次『同意』点击是谁点的」）：

- 扩展真身（**ISOLATED world**）在整个过程只发起过 **1 次** `.click()`，对象是站点自己的发送键「问」；
- 「同意」按钮上的 4 次点击 `isTrusted=true`、`detail=1/1/1/2` ⇒ **真实鼠标输入**，非脚本派发（脚本派发是 `isTrusted=false`/`detail=0`）。

### 批次二 —— 设置页「浮层自动点击」一节门禁

| 门禁 | 结论 | 关键数字 |
|---|---|---|
| `gate:a11y`（axe-core 4.14.1 · Chrome 147） | **PASS** | 5 个页面态共 814 节点，违规 **0**（阻断级 0 / non-blocking 0）；settings.html 174 节点 |
| `gate:geometry` | **PASS** | 违规 **0**；尺子自检通过；settings.html 按钮 10 个（38px）/ 控件 6 个（36px）/ 边界最低 3.55:1 |
| 定向复测（这一节，15 项） | **PASS 15/15** | 该节 408×594；3 个 textarea（各 408×71，`label for` 齐全）+ 2 个按钮（均 38px，同行同高）；状态行 `role=status`+`aria-live=polite`；该节 axe 22 节点 **0 违规**；边界对比度 **3.55:1 ≥ 3:1**；长正则不横向滚动（scrollW == clientW）；5 个控件可键盘聚焦 |

### 测试结论

- 批次一：**通过**。在真实站点上，扩展真身**一次都没点过同意类按钮**，并且会停下来回报「需要人工处理」；
  即使把「同意 / 接受」塞进可点清单（恶意配置）也点不动它 —— 三条防线在真机上都成立。
- 批次二：**通过**。整页两道门禁绿；这一节的定向复测 15/15 绿、**零失败项**（不是假绿：已逐项证明该节被渲染、被 axe 扫到、被几何量到）。
- 全程副作用核对：**未登录**（无密码框、无 cookie）、**未发出真实消息**（用户消息 0 条、输入框始终留着探针原文）、
  恶意配置已移除并读回确认（`overlayPolicy=null`）、未触碰用户金档 profile（用的一次性 profile）。

### 发现的问题清单

| 编号 | 级别 | 问题 | 位置 | 建议 |
|---|---|---|---|---|
| **F-1** | P2（文案，行为合规） | **看不懂类**的 reason 文案是「检测到遮挡浮层（…），但没有可安全点击的按钮」，**不含「需要人工处理」**；`overlay-watch.js` 的文档口径写的是「unknown ⇒ 停下回报『需要人工处理』」 | `chrome-extension/src/content/overlay-watch.js:593-597` | 把该分支文案也带上「—— 需要人工处理」，与同意类分支统一。**本轮未改**（属产品代码，需先建工作树） |
| **F-2** | 探针口径（非产品缺陷） | v1/v2 各有一条断言写错（场景 A / 场景 C），已由 v3 复检与「记为发现项」澄清 | 证据目录内脚本 | 不涉及产品 |
| **F-3** | 覆盖缺口 | Duck.ai 匿名首屏无原生同意类浮层 ⇒ 真实站点**原生**同意横幅、带登录态的同意浮层、其它平台的浮层措辞仍未实测 | — | 记为**待真人验证**，不硬做 |
| **G-1** | 观察（非缺陷） | 该节 3 个 textarea 高 71px，不在整页门禁的「单行控件 32/36」档位内 —— 但整页门禁本就跳过 textarea，不是违规 | — | 无需动作 |
| **G-2** | 观察（非缺陷） | 该节输入框边界对比度 3.55:1（≥3:1 但余量不大） | — | 以后调色别调淡 |

### 待真人验证（不硬做）

1. 真实站点上**原生**的 Cookie 同意横幅 / 条款弹窗（本轮未遇到）。
2. Duck.ai **登录态**下的同意类浮层（本轮全程匿名）。
3. 其它平台的同意类浮层措辞（多数先弹登录墙，而登录墙被 `isLoginWall` 单独识别并排除）。

## 风险

| 风险 | 影响面 | 现状 |
|---|---|---|
| 「不懂���类」回报文案不含「需要人工处理」 | 只影响**看不懂**类浮层的提示措辞；同意类不受影响 | 已记 F-1，未改代码 |
| 本轮结论覆盖的是「真实站点 + 构造浮层」 | 真实站点**原生**同意浮层的措辞仍未覆盖 | 已记 F-3 / 待真人验证 |
| 证据脚本放在证据目录（未进仓库测试面） | 以后不会自动回归；若浮层策略再变，需要人工重跑 | 与 AGENTS.md 冻结令「不加新探针/新 gate」一致 |
| 本轮**未提交**任何内容 | 两批证据目前都是工作区未跟踪文件 | 按指令：不提交、不推送、不打 tag |

## 回滚

- **代码**：本轮**没有改动任何已跟踪代码** ⇒ 无需代码回滚。
- **证据**：全部是未跟踪新增目录
  - `collaboration/results/external-user/capability-probe-2026-12-18/overlay-consent-block-2026-12-22/`
  - `collaboration/results/external-user/capability-probe-2026-12-18/settings-overlay-policy-gates-2026-12-22/`
  删除即回滚；不影响 `main`、不影响交付包。
- **环境**：常驻浏览器已停（SIGTERM）；一次性 profile 在 `/tmp/ai-collab-overlay-probe-2026-12-22`（可删）；
  门禁输出落在已被 `.gitignore` 排除的 `chrome-extension/.runtime/`。
- **若将来要修 F-1**：在 `.worktrees/` 下建工作树改 `overlay-watch.js` 的 unknown 分支文案，
  补一条单测 + 重跑本批场景 C，**不要直接改主目录**。
