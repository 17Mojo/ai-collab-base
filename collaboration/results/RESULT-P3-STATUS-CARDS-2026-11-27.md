# 阶段 3：三张高级能力状态卡（EXAMPLE-3 / 4 / 5）

- 日期：2026-11-27
- 对应方案：`PLAN-FOUR-PAGE-REFORM-2026-11-27.md` §3 Phase 3、§5.0 的 Phase3-1 ~ 3、§5.1 的 STATUS-01 ~ 03
- 结论：**三个阶段里最后一个空白的 Phase3 落地，19/19 节点全部完成；N219 关闭。** 真机 52/52 · 98 步 · 0 非预期请求失败 · 0 page error；单测 1374（+19 新增状态卡用例）。
- 台账：N219 → `closed`（2026-11-27）；N220 仍 open（P2）。

---

## 1. 为什么这三张卡之前是空白

六个范例里有三个（多 Agent 协作、NotebookLM 深度研究、Hook 保护）本质是命令行能力。浏览器跑不了 shell，所以此前状态是：**用户完全不知道「这件事在哪做、现在什么状态」**。

但「补三张卡」这个想法本身有陷阱：真值分别来自本机 CLI / `nlm` 子进程 / `~/.claude/settings.json`，前端拿不到就只能编。N219 把这条写成了硬约束：

> 绿灯若来自前端常量而不是本机真值，**比没有卡片更坏** —— 没有卡片你会去查，有绿灯你不会查。

所以这一轮的验收不是「卡片能打开」，而是三条：

| # | 验收 | 反例（必须失败） |
|---|---|---|
| ① | 卡片字段 = 本机 CLI 输出字段 | 字段不符 / 卡片硬编码绿灯 |
| ② | 取数失败时三张卡**一张都不许是绿** | 请求失败仍显示「已检测 / 已安装」 |
| ③ | 研究卡明确降级，不假装知道 | 显示编造的登录态 |

---

## 2. 落成了什么（三个端点 → 两个）

方案原本规划三个只读端点。实测后只做了两个，**第三个是故意不做的**：

| 端点 | 状态 | 理由 |
|---|---|---|
| `GET /api/orchestration/status` | ✅ 落地 | `OrchestrationConfig.load()` 0.0s + `detect_providers()` 0.01s，远在 3s 内 |
| `GET /api/hooks/status` | ✅ 落地 | `CodexIntegration(workspace).hooks_status()` 毫秒级 |
| `GET /api/notebooklm/status` | ❌ 不做（返回 404） | `probe_login_state()` 实测 **7.65s** 返回 `network-error` / `logged_in: null` |

最后一条是这一轮最重要的判断。`probe_login_state()` 要起 `nlm` 子进程并走网络，7.65s 远超状态卡的 3s 上限。硬做只会得到两种结果：永远转圈，或永远「未知」—— 两种都比明确降级更坏，因为它们**看起来像在工作**。

所以研究卡走 N219 的路径 2：徽标写死「未检测」，明文给出 `nlm login --check`，来源行写「不检测（明确降级，见台账 N219）」。区别在于：**卡片没有假装自己知道。**

（顺带纠正方案里一句不成立的话：「notebooklm 登录态可查」—— `ai_collab.cli` **没有** `notebooklm` 子命令，实测 `invalid choice: 'notebooklm'`。能力在 `ai_collab.integrations.notebooklm_cli` 模块里，`nlm` 在 PATH 上。）

---

## 3. 反向证据比正向证据难做，但少了它整个功能没意义

正向：起后端 → 卡片显示「已检测」+ 字段。这条容易写，也容易假绿。

负向：**后端取数失败 → 三张卡全 `unknown`**。这条才是这三张卡存在的理由。

### 3.1 为什么不把后端停掉

停后端会影响同一轮走查里的其它断言（P2-5、STYLE-01 都要求 8000 可达）。改用 Playwright 打断这个页面到两个 status 端点的请求：

```js
intentionalFailures.push("/api/orchestration/status", "/api/hooks/status");
await settings.route("**/api/orchestration/status", (route) => route.abort());
await settings.route("**/api/hooks/status", (route) => route.abort());
await settings.locator('[data-testid="adv-refresh"]').click();
```

页面收到的是**真实的网络失败**，走的是生产代码的 `catch` 分支 —— 不是往页面里塞 mock。真机实测：

```text
orch=unknown/未知  hooks=unknown/未知  research=unknown/未检测
notes="取不到状态：后端不可达" / "取不到状态：后端不可达"
列表已清空，无一处显示绿
```

### 3.2 证据文件必须能自解释

这两条 `net::ERR_FAILED` 是探针故意拉的电闸。如果它们和真实故障混在 `request_failures` 里，下一个人会先花十分钟排查一个不存在的回归。所以报告里拆成两栏：

```json
"request_failures": [],
"intentional_request_failures": [
  {"page": "settings", "url": ".../api/orchestration/status", "failure": "net::ERR_FAILED"},
  {"page": "settings", "url": ".../api/hooks/status", "failure": "net::ERR_FAILED"}
]
```

---

## 4. 正向：拿 CLI 的**人读文本**当基线，不拿同一份 JSON

方案原话是「卡片字段与 `cli orchestration status` 输出逐字段一致」。这里有个容易走偏的地方：后端端点已经是「库 → JSON」的转换，若再拿同一份 JSON 当基线，比的就只是**自己的序列化有没有丢字段**。

所以基线换成 CLI 的**文本**输出（`argparse → cmd_* → 人读表格`），和卡片（`库 → JSON → DOM`）是两条独立渲染路径：

| 字段 | 卡片 | CLI 文本 | 一致 |
|---|---|---|---|
| 绑定状态 | `active` | `active` | ✅ |
| 启动模式 | `multi_agent` | `multi_agent` | ✅ |
| 角色序列 | `AGENT_EXEC/AGENT_ARCH/AGENT_TEST` | 同 | ✅ |
| Hook 徽标 | `已安装 · 4/4 开` | `安装状态: installed` + 4×`ON` | ✅ |
| 设置文件 | `设置文件：/Users/…/.claude/settings.json` | 同 | ✅ |

CLI 跑不起来时脚本记 `skip`（原文「没有独立基线，不算 PASS」），**不记 PASS** —— 同 N220 处理 `readText` 失败的思路。

---

## 5. 三处与方案不同，都已写进代码注释

### 5.1 命令必须明文可见，不只藏在剪贴板里

第一版只放了「📋 复制命令」按钮。但 N219 路径 2 的原话是「**给出命令**」：用户既看不到要粘什么，复制失败时也没法手抄 —— 而这恰恰是「复制失败也别编」的最后一道人工兜底。

现在三条命令以 `.adv-cmd` 明文显示，且**只从 `advanced-cards.js` 的一份常量渲染**（HTML 留空壳）。两份各写一处的话，改命令时只改一边就会「显示的是一句、复制的是另一句」，而这种错在用户粘贴失败前发现不了。

### 5.2 toast 带命令串 —— 不扩权限也要能证明「复制对了」

扩展没有 `clipboardRead`（manifest 只有 `storage/activeTab/scripting`），自动化读不回剪贴板。N220 已把这条写成方法论：最省事的写法是「点了没抛异常」，它对空串一律通过。

折中：`text` 既是 `writeText` 的入参，也拼进 toast。于是「断言 toast 含完整命令」就能排除「复制了别的东西」，**不必为断言扩生产权限**。单测断言三处同源：卡片明文 = 剪贴板入参 = toast 里的串。

### 5.3 失败态必须给原因

只把徽标改成「未知」等于把原因吞了 —— 用户分不清「没起后端」还是「读不到 settings.json」。两张可检测的卡失败时都在徽标下方用警告色写「取不到状态：<原因>」，成功时清掉（不留上一次的残值，否则「已安装 · 4/4 开」旁边挂着「后端不可达」，两句互相打脸）。

另外刻意的不对称：`detected` 用 accent 色，`unknown` / `loading` 用**警告**色 —— **不用绿色**。绿色会被读成「已就绪」，而它的真实含义是「不知道」。

---

## 6. 门禁与证据

| 项 | 结果 |
|---|---|
| `npm test` | **1374 / 1373 pass / 0 fail / 1 skip**（新增 `advanced-cards.test.mjs` 19 条） |
| `npm run lint` | 干净 |
| `gate:a11y` | PASS（settings.html 153 节点 0 违规，新元素已被扫到） |
| `gate:geometry` | PASS（0 条，尺子自检通过） |
| `gate:tab-order` | 0 违例（阳性对照 3 条全被抓到） |
| `gate:pack-select` / `gate:pack-chain` / `gate:history` | PASS（pack-chain 14/14） |
| `validate_collaboration_governance.py` | OK |
| `test_declared_env_and_gaps.py` | 11 passed |
| 真机 `human-walkthrough.mjs` | **52/52 PASS · 98 步 · 0 page error · 0 非预期请求失败**；`head_commit=1c8550b`、`worktree_dirty=false` |

真机新增三条断言（全 PASS）：

```text
STATUS-01 卡片字段 = 本机 CLI 文本输出（绑定/模式/角色/各 Hook 开关/设置文件）
STATUS-02 研究卡明确降级：徽标「未检测」+ 命令明文可见 + 标注「不检测」的来源
STATUS-03 取数失败 ⇒ 三卡全 unknown、无一显示绿，且给出失败原因
```

截图核对（人眼，不只看断言）：`15-advanced-cards-detected.png` / `14-advanced-cards-backend-down.png`。两张都确认了命令换行正常、按钮未压字、失败态列表已清空、无任何绿。

### 6.1 证据必须钉到提交上（本轮补的字段）

「52/52 PASS」若不知道对应哪一次提交，就只是一句没有主语的话。走查报告现在带两栏：

| 字段 | 值 | 含义 |
|---|---|---|
| `head_commit` | `1c8550b` | 结论对这次提交成立 |
| `worktree_dirty` | `false` | 被测代码处于提交状态，不是「工作区属性」 |

两个坑在实现时就踩到了，记在这里：

1. **`dirty` 一开始恒为 true。** 截图是走查过程中一张张写盘的，收尾算报告时证据目录必然脏。这个字段要回答的是「**被测代码**是否处于提交状态」，不是「我有没有刚覆盖自己的截图」，所以用 pathspec `:(exclude)` 把证据目录排掉。
2. **`runs/` 归档让「上一轮的证据」本身变脏。** 第一次加归档后跑，上一轮的 `runs/*.json` 还是未跟踪状态 ⇒ 又恒为 true。收敛办法是把证据先提交、再跑一轮 —— 现在这一份就是这么产生的。

---

## 7. 单测在防什么（19 条，都不是渲染快照）

| 分组 | 条数 | 关键用例 |
|---|---|---|
| 负向（不许假绿） | 5 | 后端不可达 ⇒ 三卡全 unknown；HTTP 500 也是 unknown；超时识别为「取数超时（>3s）」；**先成功后失败必须变 unknown 且清空列表**（防残值）；失败必给原因 |
| 正向（字段对齐） | 4 | 绑定/模式/角色逐字段；「没探测」显示「—」而不是「不可用」；全部健康时说明区隐藏；Hook 未安装写「未安装」 |
| 只读 + 命令 | 3 | 研究卡永远不绿（刷新后仍 unknown）；取数期间按钮禁用；复制三处同源 |
| 源码级硬约束 | 4 | 全文只有一处 `fetch(` 且只打两个端点；无 POST/PUT/DELETE；`AbortSignal.timeout(3000)` 存在；命令只在 JS 里定义一份 |
| 跨文件对账 | 1 | 命令里的子命令/`--action` 别名回到 `ai_collab/cli/_cli_main.py` 逐个找 |
| 页面结构 | 1 | 三卡都在，脚本顺序在 `settings.js` 之前 |

其中两条值得单独说：

- **「先成功后失败」**：只测「一开始就失败」会漏掉最坏的形态 —— 刷新失败但旧绿还挂在页面上。这条改成可变 `routes`，同一页面内两次请求取不同结果。
- **跨文件对账**：卡片里写的是 `--action status`，CLI 注册的是 `--hook-action` + `--action` 别名。单测直接解析 `_cli_main.py`，别名一消失就红 —— 否则用户会粘一条 `unrecognized arguments` 的命令，还以为是自己环境问题。

---

## 8. 这轮暴露的两个流程问题

1. **证据目录是单槽，会互相覆盖。** 今天一天跑了四轮走查，`walkthrough.json` 被后一轮直接覆盖 —— 而 P2-3/P2-4 只在「后端不可达」时触发，它们唯一一次 PASS 的证据就这么没了。已加归档：稳定路径继续给引用用，另写一份 `runs/walkthrough-<run_id>.json`。**由此得一条口径：不要拿「一次 PASS」当长期结论，要连环境一起记。**
2. **`static-assets.cjs` 是容易漏的一环。** 新文件写好了、`settings.html` 引用了，但没登记进 `STATIC_FILES` ⇒ `dist/` 里没有该文件，页面 404 且**单测全绿**（jsdom 不走 dist）。这类漏必须由「build 后检查 dist 文件存在」兜，不能靠记性。

---

## 9. 现在的口径（不要说过头）

- 四页覆盖：**2 条完整链**（范例一、二）+ **1 条部分链**（范例六）+ **3 条状态可见、CLI 执行**（范例三、四、五）。研究卡是「未检测 + 命令」，不是「已接入」。
- 19/19 节点均已实现并有对应断言；最后一轮真机实际执行到 21 个断言 ID，**STYLE-03 / STYLE-04 因环境为「后端可达」而记 skip（不是 PASS）**。
- N219 关闭；N220（剪贴板回读断言）仍 open，本轮回执里 §5.2 的做法就是它的临时解法，不是关闭条件。
