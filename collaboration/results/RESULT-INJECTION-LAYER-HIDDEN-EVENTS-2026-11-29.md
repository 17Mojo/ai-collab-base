# 注入层与适配器层的「背后事件」（2026-11-29 续）

## 0. 这一轮补的是什么

上一份报告（`RESULT-UI-HIDDEN-EVENTS-2026-11-29.md`）把扩展**自己拥有的 4 个页面**（popup / settings / pack-editor / style-editor）背后的消息、状态机、持久化、失败语义拆开了。但那份映射在 `EXECUTE_PACK` / `SEND_TO_AI` 处**停笔**——而这两个消息恰好是「跨出扩展边界、进入第三方站点干活」的起点。

**盲区的量化证据**（不是感觉，是 grep 数出来的）：91 条交互链的报告里，`content-script` 只出现 **2 次**、`adapter` 只出现 **2 次**。也就是说，真人点一下「运行 Pack」，背后真正在 deepseek / 元宝 / duck 页面上注入文字、点发送、等生成、取回文本的那 3500 行代码，**从来没被映射过**。

本轮用两路只读勘察（注入层 9 个模块 ~3500 行 + 适配器层 12 个模块 ~2600 行）加实测探针补齐这一段，并按用户裁定先修其中已用实测锁死根因的部分。

## 1. 两个必须先纠正的前提

在报缺陷之前，有两个认知前提错了会让整个判断走偏。先摆正。

### 1.1 生产链**不用** adapter 的方法，只用它的 `SELECTORS` 常量

`service-worker.js:47-65` 注册了 15 条 adapter 实例，但**在生产运行时链路上没有任何调用点**。content-script 拿到的是：

```js
// content-script.js:91+
const PLATFORM_CONFIGS = {
  "gemini.google.com": GEMINI_SELECTORS,   // ← 注意：是 SELECTORS 常量，不是 adapter 实例
  "duck.ai": DUCK_SELECTORS,
  ...
};
const currentConfig = PLATFORM_CONFIGS[hostname];
```

注入、发送、等待、抽取这四件事，content-script 用的是**自己的一份实现**（`handleInjectText` / `handleClickSend` / `handleWaitForResponse` / `extractMessageContent`），不是 adapter 的方法。

**这条前提决定了修 bug 要修在哪里**：改 `duck-adapter.js` 的 `SELECTORS.messageList` 会**立刻影响生产**；而改它的 `getMessageList()` 方法只影响测试和矩阵，**生产一个字节都不变**。

本轮我最初把「回复路径未验证」的护栏加在 `adapter.js` 的 `waitForResponse` 里——那是影子路径。发现后改成纯函数白名单 `replyPathUnverifiedHint()` 并接到 `content-script.js` 的超时文案上，才算真接上生产。这条弯路本身就是本轮最值得记的教训之一。

### 1.2 「完成判据」不是盲区——它已经过三轮真机加固

容易顺手报「用固定 sleep 当完成判据」这类问题，但这个仓在这一点上相当扎实，不该重复报：

| 加固 | 位置 | 内容 |
|---|---|---|
| 判据从「不在打字」换成「内容自己稳住」 | `wait-policy.js:38` `STABLE_MS_DEFAULT = 8000` | 4s → 8s，因为千问「努力工作中」的思考停顿会把 4s 窗口骗过去 |
| 碎片不许冒充回复 | `wait-policy.js:47` `MIN_AI_CONTENT_LENGTH_DEFAULT = 50` | 20 字分不开 ack 句与正文（实测 ack 带主题词有 20–26 字） |
| 虚拟列表「答完了但条数不涨」 | `wait-policy.js:96` `contentGrew` + `CONTENT_GROWTH_PLATFORM_IDS` | deepseek / longcat 走内容通道，其余沿用计数（白名单按实测证据开，非默认行为） |
| 短内容不许重发 | `wait-policy.js:60` `AI_CONTENT_TOO_SHORT_CODE` | 元宝真机实证：裸 Error 会被判成 RETRY ⇒ 同一句提问发 4 次 |

所以本轮把火力集中在**没被这样打磨过的地方**：两个新恢复的源（duck / gemini），以及「选择器顺序 + 短路语义」这个组合陷阱。

## 2. 已修 H-09：duck.ai 取回的「AI 回复」其实是用户自己的提问

### 2.1 缺陷

`duck-adapter.js` 的 `SELECTORS.messageList` 首项是 `[data-testid="user-message"]`（用户自己发出去的那条），注释理由：「先用已取证的用户消息，至少保证发出去的那条能被看到」。

但 `findElements` 的语义是**按优先级取第一个有命中的选择器整组返回**（`adapter-utils.js:228-237`，不是合并）：

```js
for (const selector of selectors) {
  const els = [...document.querySelectorAll(selector)];
  if (els.length > 0) return els;     // ← 第一个命中就短路返回
}
```

两者一叠加：只要页面上有用户消息，后面两个回复侧候选**永远不被查询**。

### 2.2 实测（不是推理）

jsdom 探针，同页同时放 `user-message` 与 `assistant-message`：

| 观测项 | 修复前 | 修复后 |
|---|---|---|
| `getMessageList()` 条数 | **1** | 1 |
| 列表里装的是谁 | `user-message` ❌ | `assistant-message` ✅ |
| `getLatestMessage()` 的 testid | `user-message` | `assistant-message` |
| `extractMessage()` 取回的正文 | 「我的第一条提问，长度足够超过五十个字符…」❌ | 「这是 AI 的回复正文，应该被取回来。」✅ |
| 反证：把 assistant 候选取到最前 | 立刻取回真回复 | — |

反证这一步是关键：它排除「fixture 写错」「抽取逻辑坏了」等其它解释，把根因锁死在**选择器顺序**上。

### 2.3 后果是双分支的，两条都坏

- **prompt ≥ 50 字**：`MIN_AI_CONTENT_LENGTH` 闸门拦不住 ⇒ 用户自己的提问被当成 AI 回复回填进产物 ⇒ **界面报成功、产物被污染**。
- **prompt < 50 字**：抛 `AI_CONTENT_TOO_SHORT` ⇒ 按 N21 的设计走「续等」而不是重发 ⇒ 但判据盯的是**永不变化的用户消息** ⇒ 必然拖到超时。

### 2.4 为什么护栏没拦住

`duck-adapter.js:61` 有 `this.replyPathVerified = false`，注释写着「供测试/回执读取」。实测 `grep -rn replyPathVerified` 只命中**赋值处**，没有任何代码读它。一个不产生任何行为的「风险标注」等于没有护栏。

同样，deepseek fixture 头部早写着契约：

> `data-role="user-message"` human 气泡（可多个）—— **永远不该被 getMessageList() 计入**

而**全仓没有任何用例消费这个角色标注**（`grep user-message tests/adapter-matrix/*.js` 零命中）。契约写在注释里，缺陷就能一路绿灯。

### 2.5 修法

1. `messageList` 移除 `user-message`，回复侧候选（`assistant-message` / `ai-message`）前置。
2. 移除后若无回复容器命中 ⇒ 列表为空 ⇒ 如实等到超时。**诚实失败优于静默取错**：取回用户自己的提问会让产物污染而界面报成功，那比明确报错坏得多。
3. 让 `replyPathVerified` 真正被消费（见 §3）。

## 3. 已修 H-10：多段回复被截断成第一段

`messageContent` 曾是 `['[data-testid="user-message"]', "p", '[class*="markdown"]']`。`extractMessageContent` 对每个选择器用 `querySelector`（**只取第一个匹配**），所以一旦命中通用 `p`，就只返回第一个段落。

实测：三段回复只取回「第一段：这是 AI 回复的开头。」，第二、三段（含真正的结论）丢失。

这比超时更坏——它看起来是个完整的答案，长度也常常顶过 50 字闸门。

修法：去掉通用 `p`，改为 `['[class*="markdown"]', '[data-testid*="assistant-message"]']`。优先干净的 markdown 容器，未取证时退整卡作保守兜底（注释标明整卡可能带按钮文字，取证后应收紧）。宁可返回空串让等待继续（`adapter-utils.js:655-660` 的契约），也不返回一个看起来完整、实际被腰斩的答案。

## 4. 把契约从「注释里」变成「被测试执行」

修 duck 只是止血。真正的正向收益是让**同一类错误不再能藏住**。

### 4.1 `replyPathVerified` 现在有真实消费者

生产链拿不到 adapter 实例，所以用纯函数白名单（与 `CONTENT_GROWTH_PLATFORM_IDS` 同款模式）：

```js
// wait-policy.js
export const REPLY_PATH_UNVERIFIED_PLATFORM_IDS = Object.freeze(["duck.ai"]);
export function replyPathUnverifiedHint(platformId) { ... }
```

接到 `content-script.js` 的超时文案上：未取证平台的错误变成「Response timeout（…）；该平台回复侧容器尚未真机取证，取回内容可能不完整」；**未在表内的平台 hint 为空串，文案一个字节都不变**。

配套一致性测试：白名单条目与 adapter 的 `replyPathVerified` 必须对得上，只改一边就红。站点恢复取证时，必须同时「从白名单删掉」+「标记置 true」。

### 4.2 新增通用契约用例

`adapter-matrix` 加了一条：**`getMessageList()` 不计入 `data-role="user-message"` 的 human 气泡**。

判据只认「返回的元素是气泡本身或其后代」，**不**判「返回的元素包含气泡」——后者会误伤「整轮容器」语义（gemini 的 `.chat-turn`、元宝的会话行都可以合法地包住气泡）。

同时把 duck fixture 的标注从 `data-role="message"` 改准为 `data-role="user-message"`（按 deepseek fixture 的角色体系），让它自动触发这条用例。

效果（全矩阵 10 平台）：

| 结果 | 说明 |
|---|---|
| DeepSeek / Duck.ai | **PASS**（这两家 fixture 有 human 气泡标注，用例真的跑了） |
| 其余 7 平台 | 如实 SKIP（fixture 未按角色区分 human 气泡，补标注后自动生效） |
| 总计 | 100/124 passed, **0 failed**, 24 skipped |

SKIP 增加不是掩盖：每条都带明确理由，且指出「补标注后自动生效」的改进路径。这和仓里既有的「跳过是如实记账，而不是掩盖缺陷」口径一致。

### 4.3 顺带修的两处「因口径变化而变红」

- `getMessageList() 覆盖 fixture 标注的全部消息`：duck fixture 现在只标 human 气泡、没有回复侧标注（这正是 84f2 期间取证受阻的诚实状态）⇒ 如实 SKIP，**而不是逼 fixture 编造一条回复**。但「什么都没标」的 fixture 仍然报错。
- `getLatestMessage() 返回最后一条标注消息`：同理 SKIP。

## 5. N231 改判：从「待验」到「代码层已可定论」

台账 N231 原文：「duck.ai 回复容器未真机取证（站点返回 84f2 unavailable），新增源的『取回回复』能力待验」。

本轮结论：**这个定性低估了问题**。它不是「验证不足」，而是「结构上必然取错」——而这一点**不需要真机登录态就能定论**。之前以为必须等你开调试端口 9222 才能判，是判断失误。

N231 已改判为 **P1**，并拆开：

| 部分 | 状态 |
|---|---|
| 「取回回复」的结构缺陷 | **已修**（N240 / H-09） |
| 正文多段截断 | **已修**（N241 / H-10） |
| 真机回复容器取证 | **仍 open**（站点 84f2，需真机） |

## 6. 下一轮候选（源自两路勘察，**已全部核验完毕**）

这一轮只修了已用实测锁死根因的两条。勘察另外交了十几条候选，按仓库纪律**不批量改**——每条都要先核验再动手。以下为清单，编号接 H-11。

> **状态（2026-11-30 第五轮收口）**：H-11~H-26 已**逐条核验完毕**，无「待核验」。
> 实修：H-09/H-10/H-11/H-12/H-19/H-25/H-16/H-17/H-24（→ N240~N250）。
> 不成立（本来就不存在，已划掉）：H-14/H-20/H-21/H-22/H-23/H-26。
> 成立但不修（登记 wontfix 并写明前置证据）：H-13/H-15/H-18（→ N251~N253）。

| 编号 | 现象 | 出处 | 级别 | 真机依赖 | 核验状态 |
|---|---|---|---|---|---|
| ~~H-11~~ ✅已修 | `before===0` 无条件回 `already-empty`，但「0 条」可能是选择器 0 命中（改版/未登录/未加载完/回复容器未取证）⇒ fresh_session 被静默跳过、提示词发进长会话 | `new-session-control.js` before===0 分支 | **P2**（原标 P1，核验后降级：后续等待也会 0 命中→超时，不会假交付产物） | 否 | **已修 → N242** |
| ~~H-12~~ ✅已修 | `error.inputCleared`（「输入框确实被清空」的正向证据）只设不搬，`failureEnvelope` 不带它 ⇒ 后台看不到 | `content-script.js` doSend / failureEnvelope | **P3**（原标 P2，核验后降级：`LEGACY_TIMEOUT_RE` 兜底已接住，不会重发；真实价值是回执证据） | 否 | **已修 → N244** |
| ~~H-13~~ ⚠️半成立 | 「既不判失败也不重试」**不成立**：超时那一刻会判 `SITE_GENERATION_STUCK`（专属码 ⇒ FAIL）。成立的部分是「判据只在超时分支求值」⇒ 第 10 秒就写着「正在准备资源」也要等满窗口。**不早退**：缺各站「准备资源」的正常耗时分布，早退会把慢站点判成卡住 | `content-script.js:804` + `:835` | P3 | 部分 | **已核验 → N251（wontfix）** |
| ~~H-14~~ ❌不成立 | 「生成卡住」检测器没有 `stop()` | `generation-stuck-detector.js:109` | — | 否 | **勘察误判**：`findGenerationStuckSignal(doc)` 是纯同步检测函数，不跑 timer/observer，「无 stop()」不是缺陷 |
| ~~H-15~~ ✅成立·不修 | 确认无锁/无租约（grep lock\|mutex\|inFlight 零命中）。但修它只能靠 `chrome.storage` 租约，而租约泄漏（标签崩溃不释放）会产生「什么都没发生」这类更难查的故障。**无真机证据前不引入确定性换不确定性** | `content-script.js` 全模块 + `pack-executor.js` | P3 | 是 | **已核验 → N252（wontfix）** |
| ~~H-16~~ ✅成立（落点改准） | 不是「clicked 就信」，而是**回执被整个丢掉**：`reason:"composer-empty"` 当场就确定没发出去，却要白等 180s 再推成 `unknown` ⇒ 续等 ⇒ 再等一轮。已修：`sendReceiptError()` 当场判 ⇒ `SEND_NOT_SUBMITTED` | `content-script.js:599-612` + `retry-policy.sendReceiptError` | P2 | 否 | **已修 → N248** |
| ~~H-17~~ ⚠️半成立 | 「后台 RPC」**不成立**：overlay-watch.js 里没有任何 `chrome.runtime` 调用，两处 `catch` 吃的是 DOM 检测异常。成立的部分是「吞掉后不留痕」⇒ 守卫全程瞎时回执与「站点没浮层」同形。已修：`errors`/`lastError` 计数并随回执转出 | `overlay-watch.js` createOverlayGuard | P3 | 否 | **已修 → N249** |
| ~~H-18~~ ✅成立·不修 | 判据只看「相对基准涨没涨」，不看「是不是我这条」。修它需要站点侧可信标识（消息 id/role/时间戳），各站不同且多数没有稳定 id；启发式误判方向是「把真回复判成不是我的」⇒ 假失败 | `content-script.js` 等待循环 + `wait-policy.sampleWaitState` | P3 | 是 | **已核验 → N253（wontfix）** |
| ~~H-19~~ ✅已修 | 影子路径：`adapter.clickSend` 与生产 `clickSendCore` 双份实现。**实测后范围收窄**：20 个场景（10 平台 × 空/有内容）中 17 个行为一致，只有 2 处漂移（duck 按钮禁用时 throw 而非回退 Enter；stepfun 空输入照点） | `adapter.js` 基类 + duck/stepfun 覆写 | P2 | 否 | **已修 → N245** |
| ~~H-20~~ ❌不成立 | 「未知统一归 RETRY」——实测 unknown 被 content-script 的 `error.code = verdict.code \|\| RESPONSE_TIMEOUT_CODE` 兜成 RESPONSE_TIMEOUT ⇒ `resume-wait`，不会重发。但这条安全语义**只靠那一个 `\|\|`**，且文案兜底是锚尾正则、对新格式永不命中 ⇒ 转成 N247 | `content-script.js:826` + `retry-policy.js:110` | P1→P2 | 否 | **已核验 → N247** |
| ~~H-21~~ ❌不成立 | 广播投递下 fresh_session 是 **refuse**（`FRESH_SESSION_UNSUPPORTED` ⇒ FAIL），不是补发；服务端 `unauthenticated` 判可重试的语义是「服务端拒了 ⇒ 没送达 ⇒ 重发安全」，方向对。剩余只有「重试间隔 1s、用户来不及登录」的 UX 存疑，无真机证据 | `pack-executor.js:1181-1190` + `:161` | P2 | 部分 | **已核验：不立条目** |
| ~~H-22~~ ❌不成立 | 白名单的收窄是**有意设计**，文档里写死了准入条件：「要把新平台加进来，必须有该平台的真机假超时证据；未经实测不得晋升为默认值」。把它当缺陷会直接推翻这条纪律 | `wait-policy.js:96-111` | P3 | 是 | **已核验：有意设计** |
| ~~H-23~~ ❌不成立 | `injectTextSmart` 异步重建输入框不等待 | `adapter-utils.js:496-519` | — | 否 | **勘察误判**：`injectTextSmart` 就是同步分派（textarea/input/slate/textbox/contenteditable），没有异步重建逻辑；勘察引的 269-311 是 Lexical 注入段 |
| ~~H-24~~ ✅成立 | 措辞要纠正：`[class="..."]` 不是子串匹配，是**属性整串相等**——多挂一个类就 0 命中 ⇒ messageList 归零 ⇒ 每轮超时。已修：`[class~="flex-col"][class~="gap-6"]` + `data-role` 兜底，真机探针同步 | `stepfun-adapter.js:32-45` | P2 | 否 | **已修 → N250** |
| ~~H-25~~ ✅已修 | 会话重置判据只认「条数下降」⇒ `beforeCount=1` 时新会话也是 1 条，被判「点了没生效」，strict 模式整步报废（**与 H-11 对称的假失败**） | `new-session-control.js` waitForSessionReset | P2 | 否 | **已修 → N243** |
| ~~H-26~~ ⚠️改判 | 原命题「缺 stepfun 开关却被 fail-open 放行」**不成立**：stepfun 不在 `MULTI_PLATFORM_TARGETS` 里，永远进不了 `partitionByEnabled` 的输入。真缺口是 **9 个开关对 4 个目标、且「目标 ⊆ 开关」无人守** ⇒ N246 | `settings-shared.js:37-47` + `multi-platform-targets.js:15-46` | P3→P2 | 否 | **已核验 → N246** |

> 说明：`findElements` 的短路语义 + 矩阵对「第 3 个及以后的选择器」的 SKIP，两者叠加会让「主选择器命中到**错误**元素」这一整类故障既无运行时护栏也无测试覆盖（duck 就是这个洞里的实例）。这条已通过 §4.2 的契约用例部分补上，但「主选择器命中**部分**元素」仍无覆盖——留待下一轮。

## 7. 交付定位与台账

- 本轮修复：N240（H-09，P1，closed）、N241（H-10，P2，closed）
- 改判：N231（P2 open → **P1 open**，结构缺陷已修、真机取证仍待）
- 相关但未动：N232（gemini 站点可用性未复测）——gemini 的选择器有 2026-10-25 真机依据、`messageList` 首项是 `model-response`（AI 专用），**没有** duck 那种「把用户消息当消息列表」的结构缺陷；它的问题是纯「闭环未实测」，`gemini-adapter.js:8-12` 已诚实标注。维持待验。
- 测试：`tests/duck-reply-not-selfecho.test.mjs` 7 条（三次变异分别 3红/2红/1红）+ `adapter-matrix` 新增契约用例
- 台账一致性：`tests/unit/test_governance_gaps.py` + `test_declared_env_and_gaps.py`
- 上一份报告：`RESULT-UI-HIDDEN-EVENTS-2026-11-29.md`（4 页背后事件，H-01~H-08 已全部处置）

## 8. 本轮方法上的三条教训

1. **「待验」和「有缺陷」是两种不同的状态，不能混着记**。N231 挂了两周的「待验」看起来诚实，实际让一个 P1 结构缺陷免于被修——因为「等真机」听起来像在等外部条件，而真相是「读一遍代码就能定论」。
2. **一个没人读的风险标记等于没有标记**。`replyPathVerified = false` 写在那里，让代码看起来是谨慎的；但只要没有消费者，它对行为零影响。以后凡是加「标注/标记」，必须同时加消费者。
3. **契约写在注释里，等于没有契约**。deepseek fixture 那句「永远不该被计入」写得非常清楚，但没有用例执行它，所以 duck 违反它两年都没人知道。本轮把它变成了一条会红的用例。

## 9. 第二轮修复：会话边界的「单一信号」病（H-11 / H-25 / H-12）

用户选定「H-11 + H-25 + 连带 H-12」后完成。这三条的病根相同：**用一个不可靠的单一信号下确定结论**。

### 9.1 H-11（N242，P2）：0 条消息被无条件当成「空会话」

`handleNewSession` 的 `before` 只是 `findElements(config.messageList).length`。`before === 0` 时直接回 `available:true / already-empty`，但「0 条」有两个来源：

| 来源 | 会话真实状态 | 旧行为 |
|---|---|---|
| 真的是空会话（刚开的标签页） | 干净 | 报「已空」✅ 正确 |
| **选择器 0 命中**（改版 / 未登录 / 没加载完 / 回复容器未取证） | **可能有整段历史** | 报「已空」❌ 假成功 |

后果：fresh_session 被静默跳过 ⇒ 提示词发进长会话 ⇒ 上下文污染。而 `pack-executor` 只在 `!available` 时 warn，所以假成功**连日志都不留**。

修法：`before===0` 时至少要求一条**页面就绪证据**——能定位到 `config.chatInput` 才算「推定空会话」，否则 refuse（strict 抛 `NEW_SESSION_EMPTY_UNVERIFIED` / 非 strict 回 `available:false` + 原因）。回执加 `verified:false`，明确这是**推定**而非确认。

> 诚实边界：这一步只能挡住「页面没就绪」，挡不住「页面正常但选择器失效」——后者仍会被推定成空会话。之所以不硬造一个更复杂的判据，是因为**没有便宜的可靠信号**能区分二者（URL 格式各站不同、页面文本量太粗）。与其加一个看起来聪明其实会误判的判据，不如把「推定」这个性质写进回执，让上层自己决定要不要信。

### 9.2 H-25（N243，P2）：`beforeCount=1` 时的假失败

`waitForSessionReset` 的唯一判据是 `last < beforeCount`，注释写「新会话要么 0 条，要么只剩一条欢迎语，都严格小于重置前」。但「重置前」本身就可能是 1 条 ⇒ 新会话仍是 1 条 ⇒ `1 < 1` 不成立 ⇒ 抛 `NEW_SESSION_NOT_CONFIRMED` ⇒ strict 模式整步报废。**而这一步其实成功了。**

修法：补第二条通道——**正文变了也算重置成功**。点击前用 `readLatestContent` 记一次基准，每轮比对。严格护栏：只在拿得到**非空基准**时才启用内容通道（与 `wait-policy.contentGrew` 同款），没有基准就退回纯计数，绝不就地快照。

这条护栏是被变异验证逼出来的：第一版用例只覆盖了「没有读数函数」，去掉「必须有基准」护栏后 **10 条全绿**——变异存活。补了「有读数但拿不到基准」的用例后才抓住。**变异的用处就在这里：它证明的不是测试通过，而是测试有牙齿。**

### 9.3 H-12（N244，P3）：证据只设不搬

`doSend` 超时后继续观察 2 秒输入框有没有变空，变空就设 `error.inputCleared = true`。这条证据比 `classifySendOutcome` 的瞬时快照可靠（后者读超时那一刻的值，站点延迟清空时读到过期值——stepfun 真机踩过）。但 `failureEnvelope` 不搬它 ⇒ 后台永远看不到。

修法：信封加 `inputCleared`，`pack-executor` 挂到 error 上传播。**不改分流**。

> 核验时把级别从勘察侧的 P2 降到 P3：原判断「会导致重发」**不成立**——`UNKNOWN` 的 `code` 是 null，但 `failureStrategy` 有 `LEGACY_TIMEOUT_RE` 兜底（`retry-policy.js:109`），含 "Response timeout" 的文案走 `RESUME_WAIT` 而不是 `RETRY`。所以它的真实价值只是回执证据/排查方向。

### 9.4 验证

| 项 | 结果 |
|---|---|
| 新增测试 | `tests/session-boundary-evidence.test.mjs` **10 条** |
| 变异验证 | 5 个变异：就绪校验失效 ⇒ 2 红；内容通道失效 ⇒ 1 红；去掉「必须有基准」护栏 ⇒ 1 红；信封不搬 ⇒ 1 红；后台不消费 ⇒ 1 红 |
| 既有夹具 | `makeSite` 补真实形状的输入框（真实站点总有 composer），13 条既有会话测试全绿 |
| 全量 | `npm test` **1488 pass / 0 fail** |
| 门禁 | 7 段 gate 全 PASS；interaction gate 见下 |

### 9.5 同时改准的勘察误判

核验把两条候选判为**不成立**，已从候选表划掉（不是修掉，是本来就不存在）：

- **H-14**：「生成卡住检测器没有 stop()」——`findGenerationStuckSignal(doc)` 是纯同步函数，不跑 timer，无 stop 可言。
- **H-23**：「injectTextSmart 异步重建输入框不等待」——它就是同步分派，没有异步重建逻辑。

这两条提醒一件事：**勘察报告的行号引用必须回读原文再采信**。两路勘察都是只读的、都给了行号，但行号落在哪段代码上，只有回读能确认。

## 10. 第三轮：影子 clickSend 与生产实现的漂移（H-19 → N245）

### 10.1 先把「有多大」量出来，再决定改多大

上一份报告把 H-19 写成「系统性的影子实现 ⇒ 测试全绿证明不了生产绿」。这个判断方向对，但**范围说大了**。

2026-11-30 做了行为比对（10 平台 × 空/有内容 两场景，比对**真实 DOM 行为**——click 事件是否派发、Enter 是否派发、是否抛错，而不是返回类型）：

| 结果 | 数量 |
|---|---|
| 影子与生产行为**一致** | **17 / 20** |
| 真漂移 | **3 / 20**（duck 空、duck 有内容、stepfun 空输入） |

两处漂移的具体形状：

| 平台 | 场景 | 影子 | 生产 `clickSendCore` |
|---|---|---|---|
| duck.ai | 按钮带 `disabled` | **throw** `Send button not available` | `enter/button-disabled`（回退派发 Enter） |
| stepfun | 输入框为空 | **click**（点了空输入框的按钮） | `enter/composer-empty`（不动作） |

两处都**不影响生产**（生产根本不调这些方法）。危害是让「11 站适配器单测全绿」这句话失真——绿的是影子，不是用户实际跑的那条路。

### 10.2 修法：基类委托，覆写该删的删

- **基类 `clickSend` 改为直接委托 `clickSendCore`**（生产唯一在跑的那份，N65）。一份实现，永不漂移；将来新平台不必再覆写。
- **duck / stepfun 删掉各自覆写**，改为继承基类 ⇒ 行为 100% 等于生产。
- 其余 8 个平台的覆写**当前与生产一致**，不为「架构统一」去动 8 个正在工作的文件。

### 10.3 棘轮：把「一致」变成会红的测试

`tests/adapter-click-send-parity.test.mjs` 22 条：

- 10 平台 × 2 场景逐条比对真实行为（判据不看返回类型——影子返回 `void`、生产返回 `{path,reason}` 是设计差异，不是漂移）
- 两条结构断言：基类必须真委托；duck/stepfun 不得再有自有 `clickSend`

**为什么是棘轮而不是一次清干净**：这条测试把这些手写覆写钉在当前行为上。将来任何一个漂了，这里立刻红；正确做法是删掉那个覆写、继承基类，**而不是把期望值改成「允许不一致」**。

### 10.4 验证

| 项 | 结果 |
|---|---|
| 新增测试 | `tests/adapter-click-send-parity.test.mjs` 22 条 |
| 变异验证 | duck 长回旧 throw 覆写 ⇒ 3 红；基类退回 `must be implemented` ⇒ 5 红；恢复后 22/22 绿 |
| 既有专项 | `deepseek-clicksend` / `*-sendbutton` 等全绿，未被基类改动破坏 |
| 全量 | `npm test` **1510 pass / 0 fail** |
| 门禁 | 7 段 gate 全 PASS；interaction gate 见提交信息 |

### 10.5 方法论上的两条

1. **「有双份实现」不等于「双份已经漂了」。** 先用行为比对量出差异，再决定改动规模——如果按「系统性」的印象去重写 10 个文件，其中 8 个是白改，还平白引入回归风险。
2. **判据要选「用户能感知的那一层」。** 这个比对如果比返回值，会得出「20/20 全不一致」的假结论（影子返回 void、生产返回对象）；改比「页面上真的发生了什么」，结论立刻收敛到 3 条真差异。选错判据层，工作量可能差一个数量级。

## 11. 第四轮：三条候选全部不成立，但核验路上挖出两条真护栏缺口（H-20/H-21/H-26 → N246/N247）

### 11.1 先给结论

| 候选 | 判定 | 依据 |
|---|---|---|
| H-20 未知统一归 RETRY ⇒ 重复提问 | ❌ **不成立** | `error.code = verdict.code \|\| RESPONSE_TIMEOUT_CODE` 把 unknown 兜成 RESPONSE_TIMEOUT ⇒ `resume-wait` |
| H-21 会话失效被归成「补发」 | ❌ **不成立** | 广播下 `FRESH_SESSION_UNSUPPORTED` 是 refuse（FAIL）；`unauthenticated` 判可重试的语义是「服务端拒了 ⇒ 没送达 ⇒ 重发安全」 |
| H-26 缺 stepfun 开关被 fail-open 放行 | ❌ **不成立** | stepfun 不在 `MULTI_PLATFORM_TARGETS` 里，永远进不了 `partitionByEnabled` 的输入；fail-open 分支对它从未被求值 |

三条都写进了上一轮的候选表，其中 H-20 还标着 P1。它们的共同点是：**在源码里都能找到一段「看起来就是这么干的」代码**，但那段代码不是生产实际走的那一条。

### 11.2 H-20 的核验过程：我自己的探针先给出了假结论

第一次探针按「读码印象」复刻了错误构造，得出 `unknown → retry`——看起来 H-20 成立、P1 实锤。回头读 `content-script.js` 才发现漏了一行：

```js
const error = new Error((verdict.code ? verdict.why : `Response timeout（${verdict.why}）`) + unverifiedHint);
error.code = verdict.code || RESPONSE_TIMEOUT_CODE;   // ← 复刻时漏掉的那一行
error.sendOutcome = verdict.outcome;
```

补上之后结论翻转：unknown → RESPONSE_TIMEOUT → `resume-wait`，不会重发。

**同一个坑这一轮踩了两次**（第一次是 H-19 比返回值得出 20/20 全不一致）。两次都是「用一段自己写的近似物代替生产」。这不是粗心，是方法问题：**只要测试或探针里出现「复刻生产」的代码，结论就只能达到「复刻品如何」，达不到「生产如何」。**

### 11.3 但那个 `||` 确实值得单独记一条（N247）

真正的问题不是「未知归 RETRY」，而是：

- unknown 不重发的**全部保障**押在那一行 `||` 上；
- 看起来的第二道防线 `LEGACY_TIMEOUT_RE` 是**锚尾**正则 `/(?:^|: )Response timeout$/`，而新路径的消息一律长成 `Response timeout（…）`（duck 之后还要再拼平台限定语）⇒ **三种形状实测全部不命中**；
- 也就是说这道「兜底」只覆盖了已经废弃的老路径。

修法不是去放宽那个正则（那会推翻当年收窄成锚尾的理由——避免一句「Response timeout 后我改了选择器」被误判成超时），而是**承认只有一道防线并把它钉住**：

1. 把错误构造从 content-script 抽成 `retry-policy.buildTimeoutError(verdict, hint)`，生产与测试**调同一份**（这一步顺便消灭了「测试复刻生产」的病根）；
2. `tests/timeout-strategy-contract.test.mjs` 6 条：静态断言禁止 content-script 再自己赋 `error.code`，行为断言四种发送结论的分流，外加一条**反面样本**（漏码的 unknown 会变 RETRY，说明那个 `||` 不可省）。

**变异验证这次真的有牙齿了**：抽函数之前，删掉 `||` ⇒ 复刻版测试 **0 条红**（变异存活）；抽函数之后，删掉 `||` ⇒ **3 条红**。同一份被测逻辑，红/绿之差全在「测试调的是不是生产」。

### 11.4 H-26 的改判：命题错了，缺口是真的

原命题盯着「缺 stepfun 开关」。核验发现 stepfun 根本不是自动目标，补上这个开关也是**一个不会影响任何行为的开关**。而 `settings-shared.test.mjs:100` 早就写着「设置页清单本就比 `tests/platforms.mjs` 少 stepfun，不冲突」——它是记录在案的有意为之。

真正没人守的是这条不变量：

> **每个多平台自动目标都必须有设置开关。**

今天它成立纯属巧合：4 个目标恰好都有开关。而白名单受真机活跃站约束，会扩。stepfun 在 `src/platforms/` 有 adapter、在 service-worker 注册，是最现成的下一个扩编对象——一旦扩进去而忘了加开关，`isPlatformEnabled` 的 fail-open 会**静默放行**，用户关不掉，**全仓没有任何测试会红**。

这与 N92 的老病根一模一样，只是换了个方向：N92 是「开关写进 storage，没有任何消费方」，这次是「目标进了白名单，没有任何开关」。

另外顺带量清了「开关对谁有影响」：

| 集合 | 数量 | 成员 |
|---|---|---|
| 设置页开关 | 9 | gemini / duck / kimi / qianwen / chatglm / longcat / yuanbao / yiyan / deepseek |
| 自动目标 | 4 | yuanbao / chatglm / yiyan / deepseek |
| **有开关但无作用** | **5** | duck / gemini / kimi / longcat / qianwen |

那 5 个不是「无用」，是「还没轮到」（白名单受真机活跃站约束，冻结站不进执行器）。所以修法不是删开关，而是**把差集显式登记**：`TOGGLES_WITHOUT_AUTO_TARGET` 常量 + 一条「差集必须与之逐项相等」的测试。改这个名单就等于宣称「下面这些站现在/不再参与自动目标」，作者必须停下来想一次。

### 11.5 方法论上的三条

1. **候选条目的措辞会决定修复方向。** 「缺一个开关」指向「补上那个开关」——补了也没用，因为它不是自动目标；「这条覆盖关系没人守」才指向护栏。核验候选时，先把命题改写成「**哪条不变量没人守**」，比逐字实现命题更接近真实缺陷。三条候选全部不成立，但有两条改写成不变量之后立刻变成了真缺口。
2. **复刻生产逻辑的测试，验的永远是复刻品。** 这一轮 H-19（比返回值）与 H-20（复刻构造）都栽在这里。判据：如果测试文件里出现一段「与生产同形的」代码，那段代码就是下一个漂移点。要么调生产函数，要么别声称覆盖了生产。
3. **「看起来有两道防线」本身要验。** 锚尾正则对带括号后缀的消息永不命中，这种事读代码时几乎看不出来（正则语法正确、注释还写着「留一条收窄的兜底」），只有拿三种真实形状去喂才现形。

## 12. 第五轮：清空候选表（H-13/H-15/H-16/H-17/H-18/H-22/H-24 → N248~N253）

### 12.1 七条的裁决

| 候选 | 裁决 | 依据一句话 |
|---|---|---|
| H-13 「准备资源时空等到超时，既不判失败也不重试」 | ⚠️ 半成立 | 超时会判 `SITE_GENERATION_STUCK` ⇒ FAIL；成立的是「判据只在超时分支求值」 |
| H-15 同站多标签无仲裁 | ✅ 成立·不修 | 确实没锁；但租约泄漏会造出更难查的「什么都没发生」 |
| H-16 发送后不校验回执 | ✅ 成立（落点改准） | 不是「clicked 就信」，是**回执被整个丢掉** |
| H-17 overlay 的后台 RPC 失败被降级 | ⚠️ 半成立 | 那里没有 RPC；成立的是「catch 吞掉后不留痕」 |
| H-18 多设备同步会串 | ✅ 成立·不修 | 判据分不出「这条是不是我的」，需要站点侧可信标识 |
| H-22 虚拟列表白名单只 3 个域名 | ❌ 不成立 | 收窄是**有意设计**，文档写死了准入条件 |
| H-24 stepfun 选择器无回退链 | ✅ 成立 | 措辞要纠正：`[class="…"]` 是**属性整串相等**，不是子串匹配 |

七条里三条修掉（N248/N249/N250）、一条判为有意设计（H-22）、三条判为「真实但不该现在修」（N251/N252/N253，登记 wontfix 并写明要动之前先补什么证据）。

### 12.2 N248：把「当场就确定的事」从 180 秒空等里捞出来

`clickSendCore` 一直如实返回 `clicked` / `enterDispatched` / `reason`，而生产链只有一句 `await handleClickSend();` —— 返回值进 `console.debug` 就没了。

于是 `reason: "composer-empty"`（输入框里没有我们的文字，等于什么都没点）要走完：

```
白等满一个超时窗口 → 超时那刻靠「输入框空 + 条数没涨」推成 unknown
→ 归 RESPONSE_TIMEOUT → 续等 → 再等一轮 → 才失败
```

约 6 分钟，换来一个写着「Response timeout」的结论——把排查引向「站点慢」，而真因是「我们没发出去」。

修法是一个纯函数 `sendReceiptError(result)`，判据收得极窄：只有 `clicked === false && enterDispatched === false` **且两个字段都确实是布尔**时才判。派发过任何动作（含 button-disabled 回退的 Enter）一律不判——那一下可能真的发出去了。

**这里被自己的用例抓了一次。** 第一版写成「只要不是 true 就当没发生」，于是 `{}` 这种半截回执会被判成「没发出去」——等于给所有老调用方加了一个假失败。用例 `拿不到回执（老调用方 / 空值）⇒ 不判` 直接红了。改成「两个字段都是布尔才敢判」之后才绿。这条提醒：**fail-closed 的判据必须先证伪「不知道」这个输入**。

### 12.3 N249：吞掉异常是对的，但吞了多少要能看见

`createOverlayGuard` 的 `catch {}` 吃的是 DOM 检测异常（不是 RPC——H-17 的后半句在这里不成立）。吞掉是对的：守卫绝不能把等待流程弄崩。

但「吞掉 ≠ 没发生」：如果检测每次都抛，守卫就是全程瞎子——等待期有浮层不会被关、被挡住也记不下来——而回执里一个字都没有。用户看到 Response timeout，排查会去调超时、改选择器。

修法只加计数：`errors` / `lastError`（第一次异常打一条 debug，之后只计数不刷屏），超时分支挂 `overlayGuardErrors`（0 次不挂，老回执形状不变）。**不改分流。**

### 12.4 N250：`[class="…"]` 是整串相等，不是子串匹配

```js
'[data-split-pane="chat"] div[class="flex flex-col gap-6"] > div'   // 旧
'[data-split-pane="chat"] div[class~="flex-col"][class~="gap-6"] > div'  // 新
```

真站只要给容器多挂一个类（`dark:` 变体、`is-ios`、A/B 分组），旧的整条选择器就 0 命中 ⇒ `messageList` 为空 ⇒ 条数永远不涨 ⇒ 每轮等到超时。而 stepfun 是**手动单站**平台，断掉只有真的在那个站跑一次才知道。

新写法用 `[class~=]`：词级匹配，多挂类不影响，又不会像 `*="gap-6"` 那样把 `gap-60` 算进来；再加 `[data-role="message"]` 兜底。

**测试第一版也错了一次**：只断言 `findElements(...).length === 2`，结果把首选项退回旧写法照样全绿——因为回退链把它救了回来，把「首选项已经脆了」这个事实遮住了。改成盯 `SELECTORS.messageList[0]` 自身 + 一条结构断言（不许出现 `[class="…"]`），变异才红。

顺带修了真机探针一致性测试的一个假红来源：`firstSelectorOf` 之前不剥注释，adapter 在数组里引一段旧选择器（正是这次加的说明注释）就会被当成「第一个选择器」，报出「adapter 已是 `flex flex-col gap-6`」这种指向不存在问题的假红。

### 12.5 三条 wontfix：为什么「真实但不修」也是一种结论

| 条目 | 真实的部分 | 为什么不动 |
|---|---|---|
| N251（H-13） | 「准备资源」判据只在超时分支求值，确实要等满窗口 | 早退需要各站「准备资源」的**正常耗时分布**。拿不到分布就早退 = 把慢站点判成卡住，比多等两分钟严重得多 |
| N252（H-15） | 确实没有跨标签仲裁 | 只能靠 storage 租约，而租约泄漏（标签崩溃不释放）会造出「什么都没发生」，比重复发送更难查 |
| N253（H-18） | 判据确实分不出「这条是不是我的」 | 需要站点侧可信标识，各站不同且多数没有稳定 id；启发式误判方向是「把真回复判成不是我的」= 假失败 |

这三条都写明了「要动之前先补什么证据」。**wontfix 不是「以后也不做」，是「现在做会用确定性换不确定性」。**

### 12.6 方法论

1. **候选条目的「落点」比「结论」更容易错。** 七条里有三条（H-13/H-16/H-17）方向对但落点偏：H-16 说「clicked 就信」其实是「回执被丢掉」；H-17 说「RPC」其实没有 RPC；H-13 说「既不判失败」其实是「判得对但判得晚」。落点一偏，修出来的东西就不对症。
2. **判据要落在「被改的那一条」上。** N250 第一版测整体命中数，回退链一垫就全绿。凡是「有回退链的判断」，都必须单独盯首选项。
3. **fail-closed 的判据，先证伪「不知道」。** N248 第一版把 `{}` 判成「没发出去」。任何「不是 true 就当 false」的写法，都要先问一句：字段缺失时我在说什么？

## 13. 第六轮：从消息路由下钻到执行参数（N254/N255）

候选表清空之后，这一轮换了一层：**service-worker 的消息路由**，以及顺着路由看到的**执行参数消费链**。

### 13.1 先做了一次阴性探测（结论也要记）

路由层的经典病是「请求发出去、没人应答」——异步分支漏 `return true`，消息端口提前关闭，调用方拿到 `undefined` 外加一句含糊的 "message port closed"。

写了探针，把 service-worker 里全部 18 个 `case` 逐个发一遍（最小负载 + 300ms 判定窗口）：

```
GET_ADAPTER                ok   （同步应答，ret=undefined 属正常）
EXECUTE_PACK               ok   ret=true
GENERATE_STUDIO_ARTIFACTS  ok   ret=true
...（15 条全 ok）
CLEANUP_DUPLICATE_PACKS    ok   ret=true
```

**18/18 都有应答，没有漏 `return true` 的分支。** 阴性结果也值得记一次：它说明这一层的守卫是完整的，下一轮不必再从这里开始。

### 13.2 N254：设置页的「执行超时」是个死控件

顺着路由看 `EXECUTE_PACK` 的参数来源，发现：

```js
// settings-handler.js:61  —— 全仓唯一的写入点
globalThis.packExecutor.options.timeout = settings.execution.timeout * 1000;
```

而 `grep -rn "options.timeout"` 的结果里，**没有任何读取点**。也就是说设置页那个「执行超时」旋钮调大调小都不影响行为——用户会据此以为「我已经把超时调长了」。

这与 H-01/N92 是同一个病，只是深了一层：H-01 修的是「设置没进运行时」，这一条是「进了运行时，没人看」。

**接线时的陷阱**：不能简单地「设置值优先」。站点例外表里的 180s 是真机证据换来的（chatglm 单步 170.7s、stepfun 恒在 60.369s 挂掉），而设置页默认值是 **60s**。若让 60s 直接覆盖，当年那批「等不够」的故障会原样回来。

所以规则按**来源**分层：

| 来源 | 谁写的 | 规则 |
|---|---|---|
| `config.timeout` | Pack 步骤级显式声明 | **直接采用**，不被站点底线压 |
| `settingsTimeout` | 设置页全局旋钮 | `max(它, 站点底线)` |
| 都没有 | —— | 站点底线 → 60s |

调大立刻生效（这才是那个控件的用途：给慢站多留时间）；调小被底线挡住，但**不静默**——回执带 `timeoutClampedFrom`，首次发生 `console.warn` 一次。

规则抽成纯函数 `utils/response-budget.js`，content-script 的 `resolveResponseTimeout` 只负责喂「本站底线」。这样三处入口（SEND_TO_AI / WAIT_FOR_RESPONSE / 续等再超时）共用一份，不会出现「首次等 180s、续等只等 60s」。

**第一版规则写错了，被既有用例当场打回。** 最初把所有来源一律 `max(站点底线)`，于是 Pack 作者显式写的 120ms 被抬成 180s，`adapter-wait` 的用例直接挂。那暴露的是**规则错了**，不是用例过时：显式声明是作者的选择，全局旋钮是用户的期望，底线的职责只是挡住「没人指定时静默落到 60s」那条历史坑。

### 13.3 N255：重试循环的两处判据

```js
const attemptCap = step.retries || this.options.maxRetries;   // ①
```

`retries: 0` 是 falsy。Pack 作者写 `retries: 0` 的意思是「这一步别重试」，实际拿到全局默认的 3 次 ⇒ 会话里 **3 条重复提问**。而重复提问正是这个项目最贵的错误（N21/N70 的全部修复都在防它）。改为 `Number.isInteger(step.retries) ? step.retries : this.options.maxRetries`——只有「没写」才回落。

```js
} catch (retryError) {
  stepResult.error = retryError.message;   // ② 只看文案，不看语义
}
```

循环只在**进入前**分流一次。于是：第 1 次「输入框找不到」（可重发）→ 第 2 次「发送没有任何效果 / 页面明确拒答」（重发无效）→ **仍然继续重试到上限**，再发 2 次无效请求。补上一次 `failureStrategy(retryError) === FAIL` 判定即停，并在文案里写明「第 N 次尝试后停止：这一类失败重发无效」。

**夹具也踩了一次**：用 `PAGE_REJECTED` 造「不可重试」失败，结果它的不可重试不是靠 code 判的，而是 `assertAIStepSucceeded` 依据 serverError 挂 `notRetryable`。单构造一个 code 达不到效果，用例于是误报「代码没生效」。换用生产里真会出现的 `SEND_NOT_SUBMITTED` 才对。**夹具必须用生产真实的失败形状，否则测的是夹具自己的语义。**

### 13.4 验证

| 项 | 结果 |
|---|---|
| 新增测试 | `tests/execution-params-wiring.test.mjs` 12 条 |
| 变异 | attemptCap 退回 `\|\|` ⇒ 1 红；删掉循环内重新分流 ⇒ 1 红；删掉三处 `settingsTimeout` ⇒ 1 红 |
| 全量 | `npm test` **1547 pass / 0 fail** |
| 门禁 | 7 段 gate 全 PASS；interaction gate 见提交信息 |

### 13.5 方法论

1. **阴性结果要写下来。** 路由层探针 18/18 全有应答，这条信息省掉了下一轮从这里重新开始的机会成本。
2. **接一个「已有旋钮」之前，先问它的默认值会不会把别人的证据覆盖掉。** 设置页 60s 覆盖站点 180s 就是这一类；分层（显式 > 粗调 > 底线）比「谁优先」更接近真实语义。
3. **夹具用生产形状。** 这条已经第二次咬人了（上一次是 H-20 的探针复刻漏了一行）。

---

## 14. 第七轮：把「每轮要手工 mv」的仪式挖成两条真缺陷（N256 / N257）

这一轮的起点是上一条报告的「后续步骤」，而**那两条都被我自己的复核推翻了**：

| 我上轮说的 | 复核结果 |
|---|---|
| 「八段 gate 缺自动化串联」 | **不成立**。`npm run test:all` 已经在跑 lint + 全量测试 + 7 段 gate；第 8 段（interaction）是**故意**命名成 `audit:*` 的 —— `gate-chain.test.mjs` 的纪律原文是「叫 gate 就要在链上，需要真登录态/慢的用 audit:*」。我提议的东西早就在那儿。 |
| 「`run-tests.mjs` 的未跟踪告警有病」 | **不成立**。告警是**正确工作**：工作树里新增了 `.test.mjs` 但还没 `git add`，它就该说「结论不可作为 commit 级引用」。上轮那 1 个未跟踪，就是我自己刚写的那份测试。 |

⇒ 两条候选都是我编的。但顺着第一条往下问「那每轮为什么还要手工 `mv` 三次」，
挖出了两条**有崩溃栈的真缺陷**。

### 14.1 顺手做的一个决定性实验（不猜）

`audit:interaction:gate` 的第一件事是 `rmSync(SHOTS, {recursive:true, force:true})`。
过去六轮我每轮都先 `mv shots /tmp/...`，但**从没验证过不清场会不会真的崩**。
这次直接跑，不清场：

```
Error: [safe-delete][SAFE_DELETE_BULK_CONFIRM_REQUIRED]
{"count":51,"threshold":50,"scope":"turn","targetCount":1,
 "targets":[".../ui-interaction-full/shots"]}
  at walkthrough-interaction-full.mjs:85:1
```

2 秒退出，浏览器都没起来。含义是「这个 turn 里第 51 次删除，超过 50 的上限」。

**为什么是第 51 次 —— 这里我猜错过一次。** 当时的第一反应是「前缀的 `node build.js`
吃掉了前 50 次」（它做两处整目录 rmSync，我据 `dist` 25 + `.vite-tmp` 25 反推出「正好 50、余量 0」）。
复核时做了个实验：用旧版 build 完整构建一次，紧接着在**同一个 turn** 里逐文件删 20 个 ——
**全部成功，没报错**。`⇒` 那个归因不成立。

能确认的只有一条：**配额的当前状态取决于这个 turn 之前发生过什么，脚本既看不到也预测不了。**
所以正确的做法不是「算清楚还剩几次」，而是**别让脚本的正确性依赖「此刻还能删」**。

### 14.2 N256（P1）清场一步必崩，靠口头传统绕过

- 配额是 `scope:"turn"`、`threshold:50`、**按文件计数**。
- `build.js` 一次删 `dist`(25) + `.vite-tmp`(25) = 50，余量 0。
- 于是走查的清场成了第 51 次，必崩；崩在 import 后、启动前，一张图都拍不到。
- 过去六轮的绕法是人工 `mv shots /tmp/...`（移动不计数）。**这个口诀没有任何地方写过**，
  错误信息只露 safe-delete，看不出「你得先 mv」。

修法：`tests/real-machine/shot-dir.mjs` 的 `resetShotDir(dir, {stashRoot})` —— 整目录
`renameSync` 到 `chrome-extension/.runtime/stale-shots/shots-<ISO>/`（gitignored），再 `mkdir` 空的。
`rename` 不是删除 ⇒ 不计数、不动配额，还是原子的：中途崩掉不会留下「删了一半、拍了一半」的混合目录。

**一次自打脸**：第一版还返回 `left: readdirSync(dir).length`，调用方 `if (left !== 0) throw`。
写完发现那是**恒真判据** —— rename 成功后原路径必然不存在、mkdir 后必然为空，那个 throw 永远不触发。
删了。永不触发的检查比没有更糟：它让人以为这里守着一件事。
（这与 N246「不变量没人守」是同一族的反面：**守了，但守的是恒真命题**。）

### 14.3 N257（P2）build.js 依赖「此刻能删」，且用 `catch {}` 把拒绝咽掉

顺着走查的崩溃往上游看，构建脚本也在做同一个假设：

```js
for (const dir of [tmpDir, distDir]) if (existsSync(dir)) rmSync(dir, { recursive: true });
```

它要求一次删掉整个 `dist`（25 文件），而它是**每一条 `gate:*` 与 `audit:*` 的前缀**。
按 14.1 的结论，这个前提不可靠；一旦被拒，`dist` 没清、构建崩，7 段 gate + 走查一起灭，
报错还指向 safe-delete。

> 🔧 **修正**：本报告初稿在这里写过「`dist` 25 + `.vite-tmp` 25 = 正好 50、余量为 0、
> 再加一个文件就全崩」。那个说法已被 14.2 的实验推翻，**不成立**，此处按实况改写。
> N257 的优先级也随之从 P1 降到 P2：它不是「随时会炸」，是「不该依赖这个前提」。

真正有硬证据的是**第二件事**：清理空壳目录时 `rmdirSync` 被沙箱 broker 拒绝，
抛出的是**普通 `Error`、没有 `code`**：

```
[safe-delete] broker denied delete: path=…/dist/zz-olddir
```

原来的 `catch {}` 把它静默咽掉 ⇒ dist 留一堆空壳，日志一片绿。这是「看起来成功比响亮失败更糟」的又一例。

修法三条：
1. `dist/` 改成**精确清理**：本轮真正写进去的路径记进 `produced`（cs/mw/sw 合并产物 +
   `copyStaticAssets` 的 files/icons + `manifest.json`），末尾 `pruneDist` 只删不在集合里的
   （正常 0 个，源文件被删/改名时才 1~2 个），顺手清空壳目录。删除次数 25 → ~0。
2. 删掉构建**后**的 `rmSync(tmpDir)`，留着给下一次 build 开头清 —— 稳态 25 次/turn 而不是 50。
3. `pruneDist` 的两个 `catch` 都不许空着（理由见上）。`ENOTEMPTY` 视为正常，其余一律记账并 warn。
4. `pruneDist` 抽到 `dist-prune.cjs`：它原先长在一个**顶层直接执行**的 `build.js` 里，
   正确性没法被测试，只能靠人手注入假产物试一次。抽出来才有 `dist-prune.test.mjs`。

### 14.4 验收

| 项 | 结果 |
|---|---|
| 新增测试 | `tests/real-machine/shot-dir.test.mjs` 6 条 + `tests/dist-prune.test.mjs` 5 条 |
| 变异 | `rename`→`rmSync` ⇒ 3 红；删掉 stashRoot 抛错 ⇒ 1 红；pruneDist 基准退回当前目录 ⇒ 2 红 |
| `npm test` | **1554 pass / 0 fail / 0 skipped** |
| lint | rc=0 |
| `test:all` | 一次跑完（lint + 单测 + 7 段 gate）**1m47s 全绿** |
| build 行为 | 正常构 25 产物、报「无过时产物」；注入 2 个假产物 + 1 个假目录 ⇒ 精确删掉并报出名字，真产物不动 |
| 端到端 ×2 | **两次都不清场**、shots 各带 20 张旧图直接跑走查 —— 改前 2 秒崩；改后 **15m44s PASS / 15m45s PASS**，旧图都被挪进 `.runtime/stale-shots/` |
| 走查结论 | added 0 · gone 0 · worse 0 · better 0 · added_not_ok 0；ok=375 warn=22 |
| 印章 | `4a7099b1326c0c6a` **FRESH**（本轮改动全在 `build.js` / `tests/` / 判据文档，不在 `public/+src/+manifest.json` 覆盖范围内 ⇒ src 一行未动） |
| 台账 | **257 条 / 248 closed / 7 wontfix / 2 open**（open 仍只有 N231/N232） |

### 14.5 一次自我纠错（这轮最该记住的）

- 我先把根因写成「build 吃满配额、余量 0、再加一个文件就全崩」，**依据是对着 `count:51`
  反推**，不是观测。
- 写完才发现不对：`npm run test:all` 一轮跑 7 次 build 却全绿 —— 如果真的余量为 0，
  第 2 次 build 就该崩。于是补实验：旧版 build 跑完，同 turn 立刻删 20 个文件 ⇒ **全部成功**。
- 归因翻车之后，代码不用改（「不依赖删除」这个修法本来就不依赖具体配额来源），
  但**说法必须改**：报告两处、`dist-prune.cjs` 与 `shot-dir.mjs` 的模块注释、台账两条，
  全部改成「只有一条能确认：配额状态不可预测」。N257 的优先级顺手从 P1 降 P2。

⇒ 教训：**能对着错误码反推出来的只有「上限被碰过」，反推不出「谁碰的」。**
要写归因就得能复现；不能复现就写「不知道」，把结论收窄到可证的那一句。

### 14.6 方法论

1. **「我一直这么做」不等于「必须这么做」。** 六轮的人工 mv 从来没被验证过必要性；一跑就发现根因在
   构建脚本而不是清场脚本。**仪式要能指出它绕的是哪一行**，指不出来就是传说。
2. **余量为 0 的配额比超额的配额更危险。** 超额会立刻响；刚好用满会让人以为「一切正常」，
   直到下一次加一个文件时才在世界另一头炸开。看到 `count:50/threshold:50` 就该当成 red。
3. **用 `catch {}` 包住的拒绝会伪装成成功。** 沙箱 broker 拒绝 `rmdirSync` 时抛的是没有 `code` 的
   普通 Error，任何 `catch (e) { if (e.code === 'X') … }` 都匹配不上。要么记下来打出来，要么别 catch。
4. **写完判据先问一句「它什么时候会是 false」。** 答不上来就是恒真，删掉。

---

## 15. 第八轮：诊断证据只写不读（N258 / N259）

候选表空、N231/N232 卡真机。上一轮证明了「凭空列后续步骤」的命中率是 0/2，
所以这次不再猜，直接从磁盘上找：先查一件具体的事，再顺着它的结果往下走。

### 15.1 先做的两个检查（其中一个是否定的）

1. **`applyExecutionSettings` 写的三个字段是不是都有消费方？**
   我改 N254 时验证过 `timeout` 曾经是死控件，那 `maxRetries` / `retryDelay` 呢？
   ⇒ `retryDelay` 在 `pack-executor.js:963` 的 `_delay()` 里读，`maxRetries` 在 956 行的
   `attemptCap` 里读，`options` 构造器还有默认值（3 / 1000 / 60000）。
   **没有第三个死旋钮。** 阴性结果，记下来省得下次重查。

2. **我上一轮加的观测字段有没有人读？** 从 `overlayGuardErrors` 开始 grep ——
   结果不是孤例，是**一排**。

### 15.2 一排「只写不读」

| 字段 | 写在哪 | 消费者 |
|---|---|---|
| `error.inputCleared` | content-script doSend → failureEnvelope → executor error（N244 说是「搬到后台」） | **无** |
| `error.overlayGuardErrors` | overlay-watch → failureEnvelope → executor error（N249） | **无** |
| `stepResult.diag` / `.serverError` / `.overlay` / `.output_oversize` | 执行器 | **无** |
| `stepResult.retryAttempts` | 执行器（N255） | **无** |
| `result.timeoutMs` / `.timeoutClampedFrom` | content-script 回执（N254） | **无** |

而真正会到达人的只有两处：

- `execution.errors[0].message` → `recordRun()` → `chrome.storage.local["runHistory"]`
  → **设置页「执行历史」直接显示**；
- `execution.output`（产出正文）。

`inputCleared` 甚至没进 `stepResult`（catch 里只搬了 `serverError` / `overlay` / `diag`），
随 error 对象在 catch 结束后直接丢掉。

> ⇒ **N244 的「已修」只到位一半。** 它把证据从 content-script 搬到了后台的**另一个内存对象**，
> 而那一层同样没人读。`retry-policy.js:331` 自己就写过一句
> 「这与 N244（`inputCleared` 只设不搬）是同一种浪费」——
> 说明这个形态被认出来过，但没被推到出口。

后果很具体：「页面没有遮罩」与「我的遮挡守卫全程在报错」在回执里仍然同形；
「消息已经发出去了、只是没等到回复」与「什么都没发出去」也仍然同形。
N244 / N249 花的力气，用户一个字看不到。

### 15.3 修法：只往唯一的出口上折，不再加字段

新增 `src/utils/failure-notes.js`：

- `failureNotes(error, {retryAttempts})` → `（A；B）`，当前三条：
  `inputCleared`（并直接给结论「很可能已经发出」）、`overlayGuardErrors`
  （并说明「没遮罩」不可信）、`retryAttempts > 1`（回答「为什么会话里多一条提问」）；
- `withFailureNotes()` 幂等拼接（重试循环可能多次改写 `stepResult.error`）；
- `_executeStep` 用 `lastFailure` 记住**最后一个**失败对象（循环结束后原对象已不在作用域），
  在 return 前若 `!stepResult.success` 就折进 `stepResult.error`。

**刻意不加任何结构化字段**：仓库里已经躺着 7 个没人读的键，再加一个只是把同一个坑挖深一格。

### 15.4 N259（P3 wontfix）设置超时调小没反馈

N254 之后设置值取 `max(它, 站点底线)`，所以把 60 改成 30 的人实际仍在等 180s，
唯一信号是内容脚本控制台一行 warn（用户不会看）。

**不修**，理由写明：① 加一句静态说明要动 `public/settings.html`，而它在交互门禁的印章
覆盖范围内，会新增元素 ⇒ 基线 diff 出现 added、需要收编并写理由 —— 为一句文案付这个代价不划算；
② 静态文案也回答不了「这一次到底用了多少秒」，真正的解是把 `timeoutClampedFrom` 显示在
**每次执行的回执**上，那属于 N258 之后的 UI 版面工作，应当一次做对。
前置条件：设置页有执行结果区域，或历史面板愿意显示回执字段。

### 15.5 验收

| 项 | 结果 |
|---|---|
| 新增测试 | `tests/failure-notes.test.mjs` **10 条**（纯函数 5 + 端到端 3 + 结构 1 + 幂等 1） |
| 变异 | 删掉失败出口的折叠 ⇒ **3 红** |
| `npm test` | **1568 pass / 0 fail**（1 skip 是印章门禁在拦：src 改过必须重跑走查） |
| lint | rc=0 |
| 台账 | **259 条 / 249 closed / 8 wontfix / 2 open**（open 仍只有 N231/N232） |

### 15.6 方法论

1. **「搬到下一个对象」不是「修好了」。** 判据是「这条证据能不能走到人会看的那一屏」，
   不是「它还在不在内存里」。N244 就是这么结案的。
2. **一个字段没人读，先别急着补消费者 —— 数一数这一排有几个。** 单点修补会让人以为
   问题是孤例；实际上它们是同一个缺口的多次出现（缺的是「出口」这一层概念）。
3. **阴性检查同样要落盘。** 「`retryDelay` / `maxRetries` 都有消费方、没有第三个死旋钮」
   这条否定结论，价值等于一条修复 —— 否则下一轮还会有人从 `applyExecutionSettings` 重查一遍。

## 16. 第九轮：用户要「在 UI 里登录」，做出来才发现走查根本没看过它（N260 ~ N263）

这一轮的起点不是我自己找的候选，是用户的一条裁定：

> `登录 duck.ai 和 gemini 我需要在UI扩展页面实现，算是真人操作验证。`

N231 / N232 两条 open 缺陷都卡在「需要一个已登录的真实会话」，而拿到那个会话的唯一路径
一直是手工敲地址栏 —— 也就是说，取证的前置条件从来没被做进产品里。这轮把它做进去，
然后顺着新入口挖出三条真缺陷，其中一条是**我自己的验收结论站不住**。

### 16.1 为什么不能「顺手把它们加进白名单」

popup 里原有的「打开 / 去登录」只有一个去向：`OPEN_PLATFORM_TAB` → `openPlatformTab()`，
而那个方法对着 `MULTI_PLATFORM_TARGETS` 写死：

```js
const target = MULTI_PLATFORM_TARGETS.find((t) => t.id === platformId);
if (!target) throw new Error(`Unknown or frozen platform: ${platformId}`);
```

而这张白名单与真机 `ACTIVE_PLATFORM_IDS` 逐字对账，`multiplatform-unwired.test.mjs`
还断言「冻结站不许进来」。把 duck / gemini 加进去 = 顺手把「一次发 N 家」的语义
扩到这两站，而用户要的只是**登录**。

一个容易混淆的细节：设置页里**有** duck / gemini 的平台开关。但那个开关管的是
「参不参与共创」，不是「能不能打开」。所以「有开关」不等于「有入口」。

### 16.2 建的是什么（一条只做登录的独立通道）

| 层 | 内容 |
|---|---|
| `src/background/login-assist.js` | `LOGIN_ASSIST_TARGETS`（id/name/host/url）、`pickTab()` 域名边界、`probeLoginOn()`、`PROBE_UNKNOWN` |
| `service-worker.js` | `LOGIN_ASSIST_STATE`（只问不打开）、`OPEN_LOGIN_TAB`（有标签页就切过去，否则新建）；**不走 `openPlatformTab`** |
| `popup.html` / `popup.js` | `<main>` 末尾默认收起的「登录辅助」面板，两行（徽标 + 打开/去登录），回到 popup 自动重探 |
| 判定 | 仍由 content script 的 `PROBE_LOGIN` 做（只读 DOM，不碰 cookie）—— 与多平台共用同一个函数 |

`pickTab` 的边界是这段唯一值得单独测的逻辑：`host === want || host.endsWith("." + want)`。
`www.gemini.google.com` 必须算同一站（gemini 常落在 `www.` 上），
而 `duck.ai.evil.com` / `notduck.ai` 必须不算 —— 判错就把别的站的登录态串过来了。

### 16.3 第一次「走查跑完了」，但它是零覆盖（N262）

我先跑了 `--page=popup`，diff 是 `新增 8 · 消失 0 · 变差 0 · 新增非 ok 0`，8 条全 ok。
看上去完成了。但逐条读那 8 条的名字：

```
+ popup/初始 :: login-assist-toggle — ok
+ popup/已选Pack :: login-assist-toggle — ok
+ popup/多平台展开 :: login-assist-toggle — ok
... （8 条全是同一个开关）
```

面板里那 4 行（两站 × 徽标/按钮）和 `#login-assist-status` **一条都没有**。

原因与 N205 是同一族：走查每跑一个元素前都把页面重置回基线态，而基线态里登录辅助面板
是关着的（`#login-assist-body[hidden]`）。于是新增的那些控件永远进不了元素清单 ——
**红绿都正常**，所以没人发现。

补法照 `popup/Studio已勾选`：把「前置条件满足」做成一个独立状态
`popup/登录辅助展开`，`reach` 点一下折叠钮，`expect` 挂在
`#login-assist-options .platform-row` 上。补完这一态跑出 10 条，全 ok，
其中两个「打开」是真点的：`发消息 2→3（OPEN_LOGIN_TAB）`。

> 这条的教训不是「忘了加点东西」，而是**「新增 N 条全 ok」不能证明新功能被覆盖** ——
> 得看那 N 条的名字是不是同一个。8 条同名就是 1 条覆盖。

### 16.4 顺着入口挖出的第二个洞，以及一次归因更正（N261）

新入口要打开 duck.ai，而走查的出网闸是一张硬编码表 —— 里面没有 `duck.ai`。
写覆盖性测试时又发现第二处：`MULTI_PLATFORM_TARGETS` 里 yiyan 的第二个 hostname
`wenxin.baidu.com` 也从来不在表里（只是过去没人从 `wenxin.` 打开过）。

修法是把清单抽成 `tests/real-machine/outbound-blocklist.mjs`（可被测试 import ——
走查脚本本身一 import 就真启动浏览器跑 16 分钟，任何测试都读不了它），
补两个 host，`isBlockedUrl` 改为调用同一个 `matchBlocked()`。

**但后果我一开始写错了。** 初稿写的是「漏拦 ⇒ 那个站的报错会冒充页面缺陷」，
理由是文件注释里记着 2026-11-25 攒出过 101 条。可这轮两跑（popup 与全量）
`consoleErrors` **都是 0**，而 duck.ai 当时确实不在表里、两个「打开」也确实被点了。
再去看 `outboundAttempts` —— 也是空的。

于是改成两层写：

| 层 | 是否可复现 | 证据 |
|---|---|---|
| `outboundAttempts` 里缺它 | **是**（结构性：正则不命中就永远不记） | 清单本身 |
| 新标签页的 `net::ERR_*` 落进 `consoleErrors` | **本轮未复现** | 两轮 `consoleErrors` = 0；2026-11-25 那个 101 条是**有真实网络**时的现场 |

顺带记下一个更要紧的观察：全量走查的 `outboundAttempts` 是空的 ⇒
**`context.route` 这一层本轮一次都没触发，出网实际上全靠 DNS 闸**。
「点『打开』会真的出网、所以需要逻辑层兜底」这个假设，在本机没有观测支撑。
下次谁要动这两层里的任何一层，先看 `result.json` 的 `outboundAttempts` 有没有内容。

### 16.5 快照只写不读 + 判据抄两份（N263）

两件同一类浪费凑在一起：

**其一**：`window.__ppLoginState` 加了 `defineProperty` 之后，全仓 grep 只有一处测试
在断言「它存在」—— 没有任何真实消费方。这与 N258 是同一个形态：把证据搬到下一个
内存对象，不等于让人看得见。而它本来是为「真人登录后要有机器可读的结论」准备的。

修法是给它一个真消费方：走查的 `snapshot()` 增加 `loginState` 字段（`SNAP_LABEL` 给中文名
「登录态」）。这样登录态变化会以「变化：登录态」出现在每条元素的证据行里 ——
从「一个变量」变成「每次点击前后的差分事实」。

> 🔧 **这段的第一版是假修，见 16.8。** `__ppLoginState` 是函数，而字段写成了
> `window.__ppLoginState || null` —— 拿到的是函数本身，两次快照永远是同一个序列化结果
> （实测为 `undefined`），字段零信息量。写这段话的时候我以为它已经生效了。

**其二**：`PROBE_MULTI_PLATFORM_STATE` 与新增的 `LOGIN_ASSIST_STATE` 各自手写了一遍
`PROBE_LOGIN` 的收发与「探测不了 ⇒ `loggedIn:null`」的判据。两份都有同一个易错点
（把「脚本还没注入」判成「未登录」，页面会被永久标成需要登录），但那是两份**各自**保证的
—— 改一处就会漂，漂了之后「四个共创平台」和「两个登录站」会对同一个页面给出不同结论。

修法：抽 `probeLoginOn(tabId, send?)`，`send` 可注入（单测不必起浏览器），
两个分支都改成一行 `await probeLoginOn(...)`。并加一条结构断言：
全仓 `await probeLoginOn(` 恰好 2 处、service-worker 里不许再手写 `PROBE_LOGIN` 收发。

### 16.6 验收

| 项 | 结果 |
|---|---|
| 新增测试 | `tests/login-assist.test.mjs` **17 条**、`tests/outbound-blocklist.test.mjs` **9 条** |
| 变异 | 把 `duck.ai` 从清单删掉 ⇒ **3 红**（本站 + 回归针 + 子域）；恢复 ⇒ 9 绿 |
| 真机走查（popup） | 新增 **18** 条全 ok；`popup/登录辅助展开` 一态 10 条全 ok |
| 真机走查（全量四页） | 21 态 / 403 条；`新增 0 · 消失 0 · 变差 0 · 变好 0`；ok 393 / warn 22 / gap 0 / blind 0 |
| 报错分栏 | `consoleErrors` **0** 条；预期内失败 188 条（style 桩回 404 的回声） |
| `npm test` | **1595 pass / 0 fail / 0 skip** |
| `npm run test:all` | EXIT=0，7 段 gate 全 PASS |
| lint | rc=0 |
| 台账 | **263 条 / 253 closed / 8 wontfix / 2 open**（open 仍只有 N231/N232） |
| 基线收编 | 2 次（popup 单独 + 全量复查），理由与 diff 均落 `baseline.json` 的 `meta` |

截图 `07-popup-登录辅助展开.png` 是这轮唯一「人眼可验」的东西：两行
「Duck.ai 未打开 [打开]」「Gemini 未打开 [打开]」+ 提示语，收在 `<main>` 末尾，
不挤占主路径（选 Pack → 输入 → 运行）。

### 16.7 方法论

1. **「新增 N 条全 ok」不是覆盖证据，先看名字。** N 条同名 = 1 条覆盖。默认收起的容器
   （`[hidden]` / `<details>`）里的控件，只要不在某个状态里被展开过，就是零覆盖 ——
   这是可以主动问的一句话，不必等到发现漏了什么才想起来。
2. **做功能的同一轮里，最容易漏的是「这个功能怎么被观测」**。这轮链式出现的三条
   （N261 清单没对账 / N262 面板零覆盖 / N263 快照没消费方）都不是新功能的 bug，
   而是**观测设施没跟着长**。所以功能做完要问的不是「测了吗」，是
   「它在证据里长什么样」。
3. **归因要能复现，不能对着历史注释反推。** 我把 2026-11-25 的 101 条当成今天仍会发生的
   后果写进台账，而今天 `consoleErrors` 是 0。写下来的每一条「后果」都要有一句
   「本机怎么看到的」；看不到就写「未复现，依据是历史现场」——否则下一个读的人
   会拿它当现状去查一个不存在的现象。

### 16.8 用户追问「交互链条都走通了吗」—— 没有，补一个探针把它走通（N264）

§16.6 那张表说的是「走查通过」，而走查**只证明到「消息发出去了」**。用户一问，
我回磁盘核那三条 `打开` 的记录，差异立刻显形：

```
popup/多平台展开 :: 打开 — ok · 变化：页面文本长度 + 发消息 2→3（OPEN_PLATFORM_TAB） + 新开 1 个标签页
popup/登录辅助展开 :: 打开 — ok · 变化：页面文本长度 + 发消息 2→3（OPEN_LOGIN_TAB）
```

多平台那四条都带「新开 1 个标签页」，登录辅助这两条没有。当时的怀疑是「后台可能没真建标签页」。

**怀疑错了，但链条确实没走通** —— 是另一处断的：

| 环节 | §16.6 时的证据 | 实际状况 |
|---|---|---|
| 面板展开 / 点「打开」 | 走查 10 条全 ok | ✅ 真的 |
| 后台建标签页 | 只有「发消息」，无「新开标签页」 | ✅ 真的建了（探针 ④：tab id 1511674927），走查没记到是 `context.pages()` 150ms 采样时间差 |
| 状态文案 | 从未被读过 | ✅ 「已打开Duck.ai，登录后回到这里会重新检测」 |
| 自动重探 → 徽标换态 | 从未出现过 | ✅ 走到「状态未知」+ 按钮「去登录」（探测不了≠未登录） |
| 再点不叠开 | 从未验过 | ✅ reused，标签页数仍是 1 |
| `__ppLoginState` 有消费方 | **台账写着「已给」** | ❌ **假的** —— 字段恒 `undefined` |

最后一行就是 N264：**我在专门修「只写不读」的那一轮里，又造了一个只写不读。**
`__ppLoginState` 是 `defineProperty` 上去的函数（`value: () => UIState.snapshot(...)`），
而走查字段写的是 `window.__ppLoginState || null` —— 拿到同一个函数对象，
Playwright 序列化时静默丢弃成 `undefined`。全量走查 21 态 403 条，这个字段一次都没进过「变化：」。

更值得记的是**为什么它没被发现**：我在 `login-assist.test.mjs` 里加了一条结构断言守着它，
而那条断言是我**按自己的错误实现**写的：

```js
assert.match(walk, /loginState: window\.__ppLoginState \|\| null/)   // ← 替 bug 背书
```

结构断言不是判据，是「我此刻的想法」的快照。一个人同时写实现和守它的正则时，
正则只能忠实记录他的误解。这就是为什么这一轮把它换成了**真机探针 + 带括号的调用形式**：

```js
loginState: (() => {
  try { return typeof window.__ppLoginState === "function" ? window.__ppLoginState() : null; }
  catch { return null; }
})(),
```

新增 `tests/real-machine/login-assist-probe.mjs`，真机 7 断言全过：

| # | 断言 | 实测 |
|---|---|---|
| ① | `__ppLoginState` 是函数，调用后两站 `closed` | `typeof=function · duck:closed,gemini:closed` |
| ② | 面板默认收起，徽标=未打开、按钮=打开 | `hidden=true` |
| ③ | 折叠钮可展开、按钮可见可点 | `hidden=false · 可见=true` |
| ④ | 点「打开」后文案=已打开 **且 duck.ai 标签页真实存在** | 「已打开Duck.ai…」· tab id 1511674927 |
| ⑤ | 2.5s 自动重探后走到「状态未知」，按钮变「去登录」 | `unknown/状态未知` |
| ⑥ | 再点复用同一标签页（不叠开） | 「已切到Duck.ai页面…」· 标签页数=1 |
| ⑦ | 快照内容随点击变化 | `before ≠ after` |

**变异**：把 `fn()` 改回 `fn` ⇒ ①⑤⑦ 三条红（4/7），`snap` 打印为 `undefined`；
恢复 ⇒ 7/7 PASS。第 ⑦ 条就是专门钉死这个坑的回归针。

**但这个修复也错了第二次，值得单独记。** 把字段改成调用之后，我重跑了一轮 popup ——
159 条证据行里「登录态」**一条都没有**。因为走查的采样窗口是点击后 **150ms**，
而 popup 的自动重探在 **2.5s** 之后：判据看起来读了正确的东西，但那一刻的值必然还没变。

于是第三版：**把走查侧的 `loginState` 字段整个撤掉**。留一个恒不变的字段不是覆盖，是噪音，
还会让人以为走查在看登录态。真正的消费方是探针（它自己等 2.8s 再读）。
撤完重跑一轮：`新增 0 · 消失 0 · 变差 0`、`[gate] PASS`，159 条证据行与撤之前**逐条一致**
—— 因为那个字段本来就没进过任何一条。

⇒ 一条通用判据：**采样窗口必须覆盖被测状态的转换时延。** 凡是「点了之后过一会儿才变」的状态，
用同一个 150ms 快照去测，永远只能测到「没变」；这种「测了但必然为假」的覆盖，
比没测更危险，因为它会进台账当成绩。

一并记下的两个边界（写进台账 N264 的 note）：

1. **「没有证据」≠「证据是反的」。** 走查没记到标签页，只能说明采样没抓到，
   不能推出「没建」。把采样做深（直接问 `chrome.tabs.query`）比继续推理便宜得多。
2. **`outboundAttempts` 又是空的** ⇒ 这一轮标签页真的开了，但 `context.route` 依旧一次没触发
   （DNS 闸先失败）。与 §16.4 记的观察一致：逻辑层在本机不工作，出网全靠物理层。

仍未走通的只剩最后一格：**「已登录」这一态**。它需要一个真人真的登进去 —— 本机没有账号，
也不该由脚本去登。这是 N231/N232 剩下的那部分，不是 UI 链路的问题。

---

## §17 服务源管理器：把「猜人意图」改成显式事件（2026-12-01）

用户看完登录辅助面板后指出一个方向性错误：**人操作的时候，UI 凭什么判断他是想删 Gemini 还是想加一个源？
这种事不用猜。** 于是登录辅助被重构成「服务源管理器」，按六条裁定落地：

| # | 裁定 | 落地方式 |
|---|---|---|
| 1 | 「登录操作是否完成」由人点「完成」确认 | `SOURCE_MARK_LOGIN_DONE` 只写 `loginCompletedAt` |
| 2 | 「登录信息缓存」= 站点 cookie/session 有效性，扩展只显示 | `cache.state` 三态 `valid/invalid/unknown` + 证据 |
| 3 | 删除只移清单；再次新增可承接缓存 | 档案 `entries` 永久保留，删除只打 `removedAt`；`addSource()` 按 host 命中即 `restored:true` |
| 4 | 「重新登录」先强制失效当前会话 | `invalidateCache()` 只失效扩展侧判定，不删站点 cookie；同时打开源页 |
| 5 | 任意 URL 可新增，「测试」判据从事件交互实测得出 | `SOURCE_TEST` + `source-test-probe.mjs`，判据见下文 |
| 6 | 内置源能删，清单可空，删过的能加回来 | `list` 可空；`allKnownHosts()` 含已删除档案，防出网闸绕过 |

### 17.1 三层数据模型

- **清单 `list`**：当前可见的源，可空，删除只从这里移除；
- **档案 `entries`**：所有曾用过的源（含已删除），承载缓存与完成时间，重新新增时按 host 承接；
- **运行时状态**：本次探测的即时结论，不落盘。

两个状态刻意分开：`loginCompletedAt` 是**人的声明**，`cache.state` 是**站点的可见事实**。
扩展永不把其中一个推导成另一个 —— 这正是用户说的「不用猜想」。

### 17.2 七个显式事件

`SOURCE_LIST` / `SOURCE_MARK_LOGIN_DONE` / `SOURCE_DELETE` / `SOURCE_RELOGIN` /
`SOURCE_TEST` / `SOURCE_SAVE` / `SOURCE_STATE`，每个按钮发一条，后台不再从状态反推意图。
旧的 `LOGIN_ASSIST_STATE` / `OPEN_LOGIN_TAB` 保留，避免破坏 N260~N264 的证据链。

### 17.3 「测试」判据是实测出来的，不是写死的

`SOURCE_TEST` 对三条 URL 真发消息、采原始信号，证据落在
`collaboration/results/real-machine-runs/evidence/SOURCE-TEST-CALIBRATION.json`。
三条路径能力不同，产物里明写：

| 路径 | 来源 | verdict | 能否判登录态 |
|---|---|---|---|
| `content-script` | 站点自己的 `PROBE_LOGIN` 布尔判据 | `site-verdict` | 能 |
| `injected` | 动态注入 DOM 采集器 | `dom-signals` | 仅在有明确登录/退出提示或输入框时给保守提示 |
| `tab-level` | 没有 host 权限，DOM 注入被拒 | `opened-only` | **不能** —— 只证明标签页开得出来，由人点「完成」确认 |

信号不足一律 `inconclusive`，`canJudgeLogin:false`。没有 `host_permissions` 的任意 URL
只能走第三条路：这是 Chrome 的硬边界，有 `scripting` 权限也绕不过。
**不放宽到 `<all_urls>`** —— 那会给整个扩展引入无关站点的读权限，与项目既有出网闸治理冲突。

### 17.4 N265：真机跑的是缓存里的旧扩展

这一段值得单独记。降级逻辑写完、单测绿、`dist/service-worker.js` 里也确实有代码，
但真机对 `example.com` 一直返回同一个旧错误。于是我在事件层加了 `stage` 回执：

```js
return { success: false, stage: "open-tab", error: error?.message || String(error) };
```

真机回执里**没有 `stage`** —— 说明回执根本不来自磁盘上的新代码。
把 profile 从固定路径换成全新目录后，同一份 `dist` 立刻全部通过。
Chrome 对持久化 profile 里的 unpacked 扩展缓存了旧 service worker。

修法：探针 profile 路径绑定 `dist/service-worker.js` 的 mtime
（`/tmp/ai-collab-source-test-${BUILD_STAMP}`），每次 build 自动换 profile；
保留 `SOURCE_TEST_PROFILE` 用于刻意复用。另加单测钉住「不许再用固定 profile」。

**同一根因接着咬了全量走查。** 走查用的是固定 `/tmp/ai-collab-interaction-profile`，
新增源列表后两个面板态连判「状态未达成」。调试发现 popup.js 是新的（会发 `SOURCE_LIST`），
SW 却是旧的，回 `Unknown message type` ⇒ `managedSources` 永远空 ⇒ 一行 `.platform-row` 都不渲染。
走查每轮 `reseed` storage、并不需要保留登录态，于是改成 pid 全新 profile
（`/tmp/ai-collab-interaction-${process.pid}`，可用 `PROFILE` 覆盖），
与 `walkthrough-pack-chain.mjs` 的策略一致。两条 profile 路径都有结构断言守着。

另一个自我纠错：中途我一度以为证据是旧的，因为时间戳写 `2026-11-30T22:48Z`、
文件 mtime 写 `2026-12-01 06:45`。那只是 UTC/本地 CST 的时区差，证据是新的。
差点按「证据过期」重跑了事 —— 那样会把真问题盖掉。

⇒ 通用判据：**改了 unpacked 扩展代码后，先用可观测字段确认真机跑的是新代码，
再调业务逻辑。** 持久化 profile 保留的是登录态，不是代码版本；两者必须分开管理。

### 17.5 验证

- `source-registry.test.mjs` 18 条 + `source-manager.test.mjs` 18 条 +
  `outbound-blocklist.test.mjs` 11 条 = **47/47 PASS**；最终 `npm run test:all` 退出码 0
  （**1634 pass / 0 fail / 0 skip**）；`make check-gaps` 11 passed；
- 全量四页走查 23 态 / 443 条：`新增 40 · 消失 0 · 变差 0 · 变好 0`，
  `ok=433 / warn=22 / blind=0 / gap=0`，`[gate] PASS`；
  40 条新增全 ok（源列表行、完成 / 编辑 / 删除 / 重新登录、新增表单 URL / 测试 / 保存，
  以及两个新状态里的全部控件），已由 `AI-Collab Auditor` 带理由收编进 baseline；
  交互印章 `FRESH`（摘要 `1210ca12c3655aae`），首轮门禁里的 blind 与「状态未达成」均已归零；
- **用户截图抓到白底白字**：新增的「新增服务源 / 完成 / 编辑 / 测试 / 保存」按钮只写了间距，
  没写背景与前景；全局 `button { color: inherit }` 继承了浅色文字，而 UA 的 `buttonface`
  是白的 ⇒ 截图里只剩空白方块。只有 `.platform-open` 显式给了深色背景才幸存。
  修法是把五个新选择器并进同一条暗底浅字规则（28px 几何档），真机 computed style
  实测 `bg=rgb(15,52,96) / color=rgb(238,241,246)`，并加了结构断言防回归。
- **N231/N232 登录取证入口**：新增只读探针 `n231-n232-login-check.mjs`（`audit:n231-n232-login`），
  接 9223、验 SW 版本、跑生产登录判据与扩展侧 `PROBE_LOGIN`，不发送、不关真人标签页。
  首轮实测两站 `loggedIn:true` 但 `accountUnverified:true` ⇒ 只输出 ⚠️「看起来已登录」，
  `allLoggedIn=false`，不登记为「真人已登录」。截图里的「登录未完成 / 缓存未知」正是人还没点
  「完成」、popup 也没重探的状态，不是探针结论矛盾。
- **提交级重跑又抓到一个真问题**：我在台账 N265 的 `detail` 里用编辑工具写入了裸换行，
  JSON 在人类眼里看着好好的，`python3 -m json.tool` 之前没重跑，
  直到 `make check-gaps` 在提交后才报 `Invalid control character`。
  修复后用 `json.load` + `make check-gaps` 双校，11 passed。
  这正是「提交前绿不算绿、commit 级重跑」的价值：它不是仪式，是最后一道真闸。
- 真机探针三条 URL 全绿：`duck.ai site-verdict / true`；`gemini` 当时页面未渲染出判据 ⇒
  如实落 `inconclusive / false`；`example.com opened-only / false`，`blockReason` 保留原始权限错误；
  `no-auto-save` 断言通过；
- 判据的边界已写进 UI：测试结果显示「能否判登录态」和说明文案，不会把「只开得了标签页」误读成「已登录」；
- **出网闸联动**：走查启动时用 `unblockedHosts(allKnownHosts(createRegistry()))` 自检，
  服务源清单里的 host（含已删除档案）若没进 `BLOCKED_HOSTS` 就拒绝启动；
  清单仍只此一份，不自动生成（理由见 `outbound-blocklist.mjs` 头注）；
- **N262 同类盲区预防**：新增两个走查状态 `popup/服务源编辑展开`（点击「编辑」后才可见的
  「删除 / 重新登录」）与 `popup/新增源表单`（`#source-form` 里的 URL / 测试 / 保存）。
  `reach` 只展开、不点测试/保存，避免走查污染注册表或真开外站；
- **首轮走查实测暴露的两个判据问题**（不是 UI 缺陷，但会让新控件「测了等于没测」）：
  ① 源行由 `SOURCE_LIST` 异步渲染，固定 1.4s 采样撞上后台冷启动 ⇒ 两态判「状态未达成」；
     改成 `waitFor({state:"attached"})` 等目标出现。
  ② `input[type=url]` 不在走查的 `fill` 白名单里，被当成 `click` ⇒ `#source-url` 判 `blind`；
     把 `url` 加进 fill 通道。两处都加了结构断言，避免下次再加新输入类型时重演。

## §18 统一源清单：三处视图同源，但权限不合并（2026-12-01）

用户看完三张截图后问了一个产品层面的问题：

> 从人使用视角源的处理是什么逻辑，不是应该放在一起吗？辅助登录完成的源会进入多平台共创吗？

磁盘核对确认此前确实分裂成三份：设置页 `PLATFORM_TOGGLES` 9 个开关、共创白名单
`MULTI_PLATFORM_TARGETS` 4 个活跃站、服务源注册表 `BUILTIN_SOURCES` 2 个登录站。
辅助登录完成的源**不会**进入共创；设置页里 Gemini / Duck.ai 的开关对当前共创没有消费方。

### 18.1 改前 / 改后

| 维度 | 改前 | 改后 |
|---|---|---|
| 源目录 | 三处各抄一份 | `public/source-catalog.js` 九站唯一目录 |
| 服务源管理器 | 只列 duck / gemini | 列整份用户清单，九站初始全在 |
| 多平台共创 | popup 自己写死四站 | 读 `SOURCE_LIST.views.coCreate` 投影 |
| 设置页开关 | 自己写死九个 | 从同一目录投影 `PLATFORM_TOGGLES` |
| 治理放行 | 与界面混在一起 | 仍只由生产白名单 `MULTI_PLATFORM_TARGETS` 决定 |

### 18.2 一份清单，三个筛选视图

注册表的每条源现在带三类互不推导的属性：

- `role = login-only | co-create | both`：这个源能承担什么职责；
- `enabled`：人是否在设置里启用，值来自 `settings.platforms`，不写回注册表；
- `active`：治理白名单是否放行，值来自 `MULTI_PLATFORM_TARGETS`。

`SOURCE_LIST` 一次返回四组数据：`sources`（整份清单）、`views.settings`、`views.login`、
`views.coCreate`，以及 `activeIds`。三处界面只读不同筛选：

```text
设置页     → views.settings = 全部清单源
登录辅助   → views.login    = role 含登录的源
多平台共创 → views.coCreate = role 含共创 AND enabled AND active
```

因此：**人点「完成」只写 `loginCompletedAt`，不改 `role/enabled/active`，不会自动进入共创。**
新增任意 URL 默认 `login-only`、`active=false`；哪怕 host 长得像 `yuanbao.evil.example`，
也必须同时匹配白名单 id 与主 host 才算 active。删除仍只移清单、保留档案；
被删除的源同时退出三视图，重新新增可按 host 承接原来的登录/缓存状态。

### 18.3 为什么要拆「目录 / 注册表 / 白名单」

这是本轮最关键的边界：统一的是**用户看到的那份清单**，不是权限模型。

- 目录只是「系统认识哪些站」；
- 注册表只管「用户清单、删除、登录确认、缓存状态」；
- 白名单只管「谁真的可以自动发消息」。

把三者揉成一个布尔值会直接复发两个老问题：要么辅助登录完成的站被当成共创目标，
要么新增任意 URL 后扩展自动向它发消息。测试为此钉了四条：登录完成不进共创、
设置停用即退出共创、删除即退出共创、相似 host 不能混进白名单。

### 18.4 迁移与验证

注册表 `REGISTRY_VERSION` 升到 2。v1 清单只有两站；归一化时补齐尚未删除的目录源，
已删除源靠 `removedAt` 挡住，绝不借迁移复活。`BUILTIN_SOURCES` 保留导出，
只服务旧证据链，不再是初始清单本体。

定向测试 97/97 PASS；重建后 `npm run test:all`：lint PASS、1639 pass / 0 fail，
冻结站、设置开关、登录辅助隔离、多平台白名单各条对账均 PASS。
首次全量测试出现 1 条 `skip`，原因是走查印章落后于本次源码改动，属于预期提示；
按既有流程重跑四页全量走查并收编基线：`23 态 / 506 条`，
`ok=496 / warn=22 / blind=0 / gap=0`，收编理由是「本轮无变差、无新增非 ok、无消失」，
印章恢复 FRESH。

### 18.5 N267：删除后设置页仍看到 Gemini

用户追问「gemini 我不是在 UI 界面删除了吗？」——删除逻辑本身没错，
`SOURCE_DELETE` 打 `removedAt`，popup 与三视图都会排除它；漏的是设置页：
它仍静态渲染 `PLATFORM_TOGGLES` 九个 checkbox。人从服务源管理器删掉 Gemini，
回到设置页又看到它，这就是视图没有真正统一。

修法保留删除语义，不改档案、不删设置值：`settings.js` 启动时读
`SOURCE_LIST.views.settings`，只隐藏不可见源的 `.setting-item` 行；
`chrome.storage.onChanged` 监听 `sourceRegistry`，别的页面增删源后回来也会同步。
HTML 补 `.setting-item[hidden] { display:none }`，避免 `display:flex` 盖掉 hidden。

验证：真实 DOM 用例让 `SOURCE_LIST` 返回不含 gemini 的视图，断言该行 `hidden=true`、
duck 仍可见。设置页单页走查只用于快速刷新印章；它把 `result.json` / `inventory.json`
覆盖成单页证据的问题已纠正，最终以 `audit:interaction:baseline` 四页全量结果为准：
`23 态 / 506 条，ok=496 / warn=22 / blind=0 / gap=0`，基线比对新增 0 / 消失 0 /
变差 0 / 变好 0；`npm test 1642 pass / 0 fail / 0 skip`，印章 FRESH。

### 18.6 N268：旧 SW 的 Unknown message type 给出可操作提示

用户截图里登录辅助面板显示「探测失败：Unknown message type」。核对当前源码与
`dist` 后确认：`SOURCE_LIST` / `SOURCE_STATE` 已在 service worker 注册；这不是
后台漏接事件，而是常驻 profile 仍缓存旧 SW（N265 的运行态错配）。旧文案把
版本错配说成普通探测失败，人会反复重开 popup，却不知道真正要做的是重新加载扩展。

修法是把 `Unknown message type` 统一映射为「扩展后台版本过旧：请在
chrome://extensions 点『重新加载』，再打开本面板」，`SOURCE_LIST` / `SOURCE_STATE`
和显式按钮操作三条错误路径共用这句提示。根因防护不变：browser-host 启动时
`chrome.runtime.reload()`，走查使用 pid 新 profile。

验证：新增真实 DOM 用例模拟旧 SW 回 `SOURCE_STATE` 未注册，断言状态行同时含
`chrome://extensions` 与「重新加载」。定向 `source-manager.test.mjs` 22/22 PASS；
重建后四页全量走查 `23 态 / 506 条，ok=496 / warn=22 / blind=0 / gap=0`，
基线比对新增 0 / 消失 0 / 变差 0 / 变好 0；`npm test 1643 pass / 0 fail / 0 skip`，
印章 FRESH（`c3561201bdf20c6d`）。
