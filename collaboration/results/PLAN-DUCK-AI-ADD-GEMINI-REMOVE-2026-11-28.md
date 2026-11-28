# 计划：新增 duck.ai 源 / 删除 Gemini 源（2026-11-28）

## 用户裁定与范围

- 用户真需求：「加入模型服务网页源 https://duck.ai，删除源 Gemini」，要求模拟人在 UI 操作。
- 调研结论：**UI 无增删源入口**，这是工程变更，不是 UI 点击。已向用户说明并获授权。
- 用户裁定：① 完整工程变更；② 授权冻结放行（但见下方回溯修正）；③ 站点 84f2 不可用时先接骨架、回复容器标注待验，不伪造证据。

## 回溯修正（基于调研新证据）

- **不把 duck 加入 `ACTIVE_PLATFORM_IDS`**：该白名单只管真机自动化，`platform-freeze.test.mjs:34-40` 要求恰好 4 站，加入反而红。duck 作为「设置里可选的平台」不需要进真机白名单。用户当初的「授权放行」在此范围内无需执行——如需真机跑 duck，届时再单独走显式授权。
- **回复容器未取证**：duck.ai 两次发消息均返回 `temporarily unavailable`（错误码 84f2），AI 回复容器无法真机取证。`messageList`/`messageContent` 只能写保守候选，回执与台账明确标注「站点 84f2，回复路径待验」，不声称能用。

## 真机已取证事实（duck.ai）

| 项 | 值 | 证据 |
|---|---|---|
| hostname | `duck.ai` | 真机 goto，finalUrl=https://duck.ai/ |
| 输入框 | `textarea[name="user-prompt"][aria-label="Ask anything privately"]`，testid `duckai-chat-input` | 只读 DOM 探针 |
| 发送按钮 | `button[type=submit][aria-label="Ask"]`，空输入 disabled、填入后 enabled | 只读 DOM 探针（填文本未提交） |
| 停止按钮 | `button[aria-label="Stop generating"]` | 只读 DOM 探针 |
| 用户消息 | `[data-testid="user-message"]` | 发 ping 后 DOM |
| 回复容器 | **未取证**（站点 84f2） | 两次发消息均 unavailable |

## 改动清单

### 新增 duck（9 处）

1. `src/platforms/duck-adapter.js`（新）：继承 PlatformAdapter，super("duck.ai")，实现 detect/getChatInput/getSendButton/getMessageList/injectText/isTyping/getConfig；SELECTORS 只用上表已取证项，回复容器保守候选 + 注释标注待验；`export { SELECTORS }` + default。
2. `tests/platforms.mjs:35-124`：加 `{id:"duck", hostnames:["duck.ai"], url:"https://duck.ai/", module:"duck-adapter.js", fixture:"duck"}`（总数仍 11）。
3. `src/content/content-script.js`：加 DUCK_SELECTORS import + `PLATFORM_CONFIGS["duck.ai"]` + `PLATFORM_RESPONSE_TIMEOUT["duck.ai"]=180000`。
4. `manifest.json`：`host_permissions` + 两处 `content_scripts.matches` 加 `https://duck.ai/*`。
5. `src/background/service-worker.js`：import + `adapters["duck.ai"]=new DuckAdapter()`。
6. `tests/adapter-matrix/fixtures/mock-dom-duck.html`（新）：按真机形状写 chat-input/send-button/user-message 标记；不标注 message 命中（回复未取证），body 写 `data-expect-send-button` 声明走已取证路径。
7. `tests/real-machine/fixtures/real/duck.json`（新）：`outcome:"capture_failed"` + reason 写明 84f2 + capturedAt/url/sanitized:true；**不提供** duck.html。
8. `public/settings-shared.js`：`PLATFORM_TOGGLES` 加 `{id:"duck",label:"Duck.ai"}`；`HOSTNAME_ALIASES` 加 `"duck.ai":"duck"`（总数仍 10）。
9. `public/settings.html`：加 `#platform-duck` checkbox 块。

### 删除 Gemini（A 类必删 + B 类必调）

**A 类**：manifest 三处、gemini-adapter.js 整文件、service-worker import+注册、content-script import+PLATFORM_CONFIGS+TIMEOUT、platforms.mjs 条目、settings-shared 两处、settings.html 块、mock-dom-gemini.html、real/gemini.html+.json。

**A 类隐藏硬引用**：`adapter-test-runner.js:397/408/419` 的 `loadFixture("gemini",...)` 三处——改用内联 JSDOM（其 body 的 `enable-lm-loading-animation` 类是缺陷复现关键），不能简单换别的 fixture。

**B1 不改会红**：
- `sendbutton-crosscheck.test.mjs:233` contradiction 列表去掉 gemini（5→4）。
- 同文件 `:335-349` 两处 `runMatrix("gemini")` → 换成 `chatglm`（保留 SKIP/严格 FAIL 语义）。

**B2 语义修正**：
- `platform-freeze.test.mjs:68-79` 冻结样例 `"gemini"` → 换成仍存在且冻结的站（如 stepfun）。
- `frozen-platform-guard.test.mjs:232-242` `["qianwen","gemini"]` → `["qianwen","stepfun"]`。
- `platform-registry.test.mjs:176` `getPlatform("gemini")` → `getPlatform("duck")`。
- 数量断言 `PLATFORMS.length===11`、`ids.length===10` 不用改（删一加一）。

**C 类不动**：历史注释、纯字符串样例参数、归档文件。

## 验证

1. 对账单测：platform-registry / external-user-path / settings-shared / sendbutton-crosscheck / snapshot-fixtures / platform-response-timeout / platform-freeze。
2. `npm run lint` + `npm test` 全量。
3. `npm run build`；检查 dist manifest 含 duck 不含 gemini。
4. UI 真人走查：settings 页出现 Duck.ai、无 Gemini；用人类走查脚本真点勾选。
5. 受影响门禁：`gate:ax` / `gate:a11y` / `gate:geometry` / `gate:tab-order` / `gate:history`（settings 页变化）。interaction gate 若 sourceDigest 变化需重跑。
6. 提交 + HEAD 重跑 commit 级。

## 诚实口径

- duck.ai 回复路径**未验证**（站点 84f2），回执与台账标注待验；不声称「加的源完全可用」。
- 站点的输入框/发送/停止按钮是已取证的真实选择器；messageList 是保守候选，站点恢复后需补真机取证。
