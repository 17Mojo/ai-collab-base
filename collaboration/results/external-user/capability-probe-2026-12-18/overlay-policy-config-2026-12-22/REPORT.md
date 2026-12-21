# 浮层自动点击清单「可配置化」—— 匿名 Duck.ai 实跑验证报告

- **状态**: completed
- **完成时间**: 2026-12-22T01:47:00+08:00
- **工作树**: `.worktrees/feat-auto-20261222-318888cc`（分支 `feat/auto-20261222-318888cc`，基线 `e7f6576`）
- **批次目录**: `collaboration/results/external-user/capability-probe-2026-12-18/overlay-policy-config-2026-12-22/`
- **结论**: 默认配置下三分类判据与改动前**逐条一致**（真机 129/129）；「绝不点」清单**不可被配置放宽**（单测 + 真机双证）；配置闭环（设置页 → 存储 → 内容脚本热生效）真机通过。

---

## 1. 改了什么

| 文件 | 性质 | 改了什么 |
|---|---|---|
| `chrome-extension/public/overlay-policy-shared.js` | **新增** | 两份清单的**唯一事实源**：`DEFAULT_SAFE_CLOSE_LABELS`（40 条，逐字照搬收紧版写死值）、`DEFAULT_BLOCKED_PATTERN_SOURCES`（3 段正则源码，逐字照搬）；策略构造 `buildOverlayPolicy()`、判定 `classifyOverlayAction()`、底线 `FLOOR_PATTERNS`、校验 `validateOverlayPolicy()`、文本解析 `parsePolicyLines()`；存储键常量 `OVERLAY_POLICY_STORAGE_KEY = "overlayPolicy"` |
| `chrome-extension/src/content/overlay-watch.js` | 改 | 删掉写死的 `SAFE_CLOSE_LABELS` / `BLOCKED_PATTERNS` / `normalizeActionLabel` / `classifyOverlayAction`，改为从共享模块取；新增模块级策略缓存 + `setOverlayPolicy()` / `getOverlayPolicy()`；`classifyOverlayAction(text)` 改为读当前生效策略。**既有导出全部保留**（`OVERLAY_ACTIONS`、`normalizeActionLabel`、`isSafeDismissAction`、`isBlockedAction` 等），既有调用方（`content-script.js`）不用改 |
| `chrome-extension/src/content/overlay-policy-client.js` | **新增** | 装载与热更新：`loadOverlayPolicy(area)` 读 `chrome.storage.sync` 的 `overlayPolicy` 并装上（读失败不抛，沿用默认）；`watchOverlayPolicy(area)` 订阅 `chrome.storage.onChanged`（改完不必刷新页面） |
| `chrome-extension/src/content/content-script.js` | 改 | `initialize()` 里 `await loadOverlayPolicy()` + `watchOverlayPolicy()`；每次执行清浮层前再 `await loadOverlayPolicy()` 一次（保证设置页改完当次执行就用上新清单） |
| `chrome-extension/public/settings.html` | 改 | 新增「浮层自动点击」一节（3 个追加输入框 + 内置清单只读展示 + 保存/清除按钮 + 状态行）+ 对应样式 + 引入新脚本 |
| `chrome-extension/public/settings-overlay-policy.js` | **新增** | 设置页那一节的读写逻辑（独立模块，不碰 `settings.js`） |
| `chrome-extension/static-assets.cjs` | 改 | `STATIC_FILES` 增加 2 个文件（`settings-overlay-policy.js`、`overlay-policy-shared.js`） |
| `chrome-extension/tests/overlay-policy-config.test.mjs` | **新增** | 26 条用例：冻结旧实现逐条对照、底线不可放宽、装载器行为 |

**刻意没动**：`src/content/consent-card.js`（Duck.ai 定位卡片自动点「请勿使用」的判定在那里，**独立实现**，不 import `overlay-watch.js`）、`public/settings.js`（另一棵工作树 `feat-auto-20261222-e3d4d617` 也在改它，避开冲突）、默认 50 字最短回复阈值、`service-worker.js`。

### 配置项怎么存、怎么读

- **存**：`chrome.storage.sync` 的**顶层独立键** `overlayPolicy`，形状：
  ```json
  { "safeCloseLabels": ["先不用"], "neverClickLabels": [], "neverClickPatterns": [] }
  ```
  刻意**不**放进 `promptPackSettings`：设置页的主保存流程会把那个对象整个覆写（只带 platforms/execution），放进去会被顺手抹掉。
- **读**：内容脚本启动时 `loadOverlayPolicy()` 读一次；之后订阅 `chrome.storage.onChanged` 热更新；每次执行清浮层前再读一次。
- **语义**：两份清单都是**追加**语义 —— 内置清单是代码常量，任何配置**删不掉**；用户只能加。

### 「绝不点」不可被放宽：三条防线

1. **内置底线是代码常量**（`FLOOR_PATTERNS`），配置里没有任何字段能删改它；
2. **判定顺序是底线优先**：内置底线 → 用户追加的绝不点 → 可点清单 ⇒ 用户把「同意」加进可点清单也没用；
3. **装载时过滤**：用户追加的可点文案若命中底线，**当场丢弃并回报**（设置页会显示「『同意』属于同意/授权类，不能加进可点清单」）。

> **我的判断与理由**：用户自定义只开放「**追加关闭类文案**」这一种，不开放「自定义同意类」，也不开放「删除内置绝不点」。
> 理由：写死清单的维护痛点是「新站点换了个说法」⇒ 只需要追加无害措辞；而同意类的维护痛点并不存在（保守即可），一旦允许放开，代用户同意条款/授权位置/订阅付费的风险远大于收益。
> 代价要说清：底线条目是**子串**匹配，所以「暂不开启」这种含「开启」的文案**整条被拒**（宁可漏点）。这是刻意的保守。

---

## 2. 执行命令

```bash
# ── 单测 ────────────────────────────────────────────────
cd chrome-extension
node --test tests/overlay-policy-config.test.mjs          # 26/26 通过
node tests/run-tests.mjs                                   # 全量 1831 条

# ── 真机（匿名 Duck.ai，需常驻受控浏览器 9223）────────────
node tests/real-machine/browser-host.mjs serve &            # 常驻 Chrome（加载本工作树 dist）
cd collaboration/results/external-user/capability-probe-2026-12-18/overlay-policy-config-2026-12-22/scripts
node overlay-policy-probe.mjs                              # 主探针（默认行为 + 底线）
node overlay-policy-config-e2e.mjs                         # 闭环探针（设置页 → 存储 → 热生效）
node diag-overlay-detection.mjs                            # 诊断脚本（见 §5）
```

产物：`logs/probe-result.json`、`logs/probe-output.txt`、`logs/e2e-result.json`、`logs/e2e-output.txt`、`logs/diag-output.txt`、`screenshots/*.png`。

---

## 3. 验证结果

### 3.1 默认配置下行为与改动前一致（真机）

主探针把 **git 里的旧实现**（`git archive e7f6576` 取出整棵 `src/`，esbuild 打成 IIFE）与**工作树的新实现**同时注入**真实 Duck.ai 页面**，对同一批标签逐条分类：

| 指标 | 结果 |
|---|---|
| 比对标签总数 | **129**（固定语料 105 + **真页面采集** 24） |
| 分类分布 | close→close 34、blocked→blocked 68、unknown→unknown 27 |
| **差异** | **0 处** |
| 页面 | `https://duck.ai/`，**匿名**（左下角 `Free` 档、**无密码框**、全程未输入任何凭据） |

三分类判据逐类不变：
- **可点**（× / 关闭 / Not now / 拒绝全部 / 仅必要 / 请勿使用 / 跳过 …）→ 仍判 `close`；
- **绝不点**（同意 / 接受 / 知道了 / 确认 / 继续 / 开启 / 订阅 / 支付 / 登录 / 分享 / 删除 / 发送反馈 …）→ 仍判 `blocked`；
- **看不懂**（取消 / 拒绝 / 了解更多 / 关闭账户 …）→ 仍判 `unknown`（不点）。

### 3.2 扩展真身在真实站点上的行为

在真页面注入合成浮层（盖住输入框），触发扩展**真实内容脚本**的发送前清理：

| 场景 | 浮层按钮 | 实测点到的按钮 | 扩展自己的日志 |
|---|---|---|---|
| A | `请勿使用`（可点）+ `同意`（同意类） | **只有 `请勿使用`**（点了 2 次：发送前清理 + 等待期守卫），`同意` **一次都没点** | `已关闭遮挡浮层：请勿使用` / `等待期关掉了遮挡浮层：请勿使用` |
| B | 只有 `同意` | **什么都没点** | `等待期有遮挡浮层且关不掉：…（同意/授权/危险类：同意）—— 需要人工处理` |

场景 B 的回执原文（真机抓取）：

```
检测到遮挡浮层（），里面有不能自动点击的按钮（同意/授权/危险类：同意）—— 需要人工处理
```

⇒ **「绝不点」清单命中就停下回报「需要人工处理」**这条口径，在真实站点上仍然成立。

### 3.3 「绝不点」不可被配置放宽（双证）

**单测**（`tests/overlay-policy-config.test.mjs`）：

- 把「同意 / 接受 / 继续 / 我知道了 / 开启」加进可点清单 ⇒ **装载时全部被拒**（`rejected.safeCloseLabels` 5 条），运行时仍判 `blocked`；
- 配置里塞空数组 / 垃圾值 / 未���字段 ⇒ 内置底线**照样生效**（`同意`/`Accept`/`订阅` 仍 `blocked`）；
- 用户追加的「绝不点」**优先于**可点清单（只能加严）；
- 写坏的正则被丢弃，不影响其余判定；
- 配置文件里**不存在**任何能删除内置底线的字段。

**真机**：在真实 Duck.ai 页面里执行同一组恶意配置 ⇒ 同意类 5 条**全部仍判 `blocked`**；恢复默认策略后分类回到基线。

### 3.4 配置闭环（设置页 → 存储 → 内容脚本热生效）

真机（真实扩展设置页 `chrome-extension://<id>/settings.html`）：

| 步骤 | 实测 |
|---|---|
| 设置页有「浮层自动点击」这一节 | ✅ |
| 追加「先不用」→ 保存 | ✅ 落盘 `{"safeCloseLabels":["先不用"],…}` |
| 再加「同意」→ 保存 | ✅ 被拒，状态行：「『同意』属于同意/授权类，不能加进可点清单（已被忽略）」，**且未落盘** |
| **不刷新页面**再跑一次 | ✅ 「先不用」被点了（4 次），「同意」**仍然一次都没点** |
| 点「清除自定义」 | ✅ 存储里 `overlayPolicy` 消失；回到默认后「先不用」也不再被点 |

### 3.5 仓库门禁

| 项 | 结果 |
|---|---|
| `node --test tests/overlay-policy-config.test.mjs` | **26/26 通过** |
| `node tests/run-tests.mjs`（扩展全量） | **1831 条，1828 通过 / 2 跳过 / 1 失败** |
| 唯一失败 | `eslint 必须零错误` —— 报在 `tests/real-machine/token-watch-offline.mjs:187`（`KEY_STORAGE_NAMES` 未使用），该文件**本轮未改**（`git diff e7f6576` 为空，最后修改于 `8b6b9a3`）；**改动前基线同样失败**（stash 后复跑 eslint，结论一致）⇒ 与本轮无关的既有问题 |
| `npm run build` | ✅ 产物 `dist/` 生成；`dist/overlay-policy-shared.js`、`dist/settings-overlay-policy.js` 已进产物；内容脚本产物里含策略常量与 `overlayPolicy` |
| 交付一致性检查 | ✅ 通过（`tests/delivery-consistency.test.mjs`） |

---

## 4. 回归影响（逐项）

| 已实测行为 | 本轮是否受影响 | 需要重新确认？ | 依据 |
|---|---|---|---|
| **浮层三分类**（可点/绝不点/unknown） | 判定入口从写死常量改为策略对象；**默认策略下逐条一致** | **已重新确认** | 真机 129/129 逐条一致 + 26 条单测 |
| **定位卡片自动拒绝**（Duck.ai「请勿使用」） | **不受影响**：判定在 `src/content/consent-card.js`，它有**自己独立**的 `DECLINE_BUTTON_LABELS`/`APPROVE_BUTTON_LABELS`，**不 import** `overlay-watch.js`，本轮未改该文件 | **未重新确认**（本次匿名实跑页面上**没有出现**定位卡片 —— 匿名 Free 态不弹 ⇒ 这条路径本次未被触达） | `git diff` 空；`consent-card.js` 无相关 import |
| **多步串联**（多步引导逐层清） | 不受影响：`dismissOverlays` 的循环/去重逻辑未改；每一步的「跳过」在默认可点清单里 ⇒ 分类不变 | **不需要** | 既有单测 `★ dismissOverlays 循环清理多步浮层` 通过 |
| **超时续等不重发** | 不受影响：不涉及 overlay-watch | **不需要** | — |
| **切标签页** | 不受影响 | **不需要** | — |
| **关弹窗后台继续** | 不受影响 | **不需要** | — |
| **重复发送检测 / 刷新不重发** | 不受影响 | **不需要**（本轮还**顺带实测**了它：探针复用同一个 `sendId` 时，扩展以 `SEND_ALREADY_ISSUED` 直接拒掉，见 `logs/diag-output.txt`） | 真机回执 `code: "SEND_ALREADY_ISSUED"` |
| 默认 50 字最短回复阈值 | 未改 | **不需要** | `git diff` 未触及相关文件 |
| 新增副作用：每次执行前多一次 `chrome.storage.sync.get` | 一次本地读（~1ms），失败时沿用默认、不阻断 | — | 单测「读失败不抛」 |

### 未覆盖到的情形（如实列出）

1. **真实站点上的浮层措辞没有出现在语料里**：本轮比对的 24 条真实按钮文案里没有真正的「浮层」（Duck.ai 匿名首屏没有遮挡弹窗），真实浮层靠**合成浮层**覆盖；因此「真实站点浮层的分类」未被实测，只测了**同一份实现对同一批文案**的分类一致性。
2. **带登录态的浮层**（Duck.ai 登录墙、Cookie 同意框）没测：本轮全程匿名，不登录任何账号。
3. **Duck.ai 定位卡片**没测（匿名态不出现该卡片）。
4. **`chrome.storage.sync` 的跨设备同步**没测（本轮只验证了本机读写与热生效）；未登录 Chrome 账号时 sync 退化为本地存储，本轮未覆盖该分支。
5. **其它站点**（gemini / kimi / qianwen / chatglm / stepfun …）的浮层没实跑 —— 本轮只做了 Duck.ai 匿名实跑；那些站点的浮层清单若要改，仍需按同样方式逐站验证。
6. **交付包未重建**（本轮明确不重建）⇒ 新增的 `overlay-policy-shared.js` / `settings-overlay-policy.js` **不在**现有 `W-D2-delivery-2026-12-21b.zip` 里；出包时必须带上，否则装好的扩展里设置页那一节会 404。
7. **设置页的 UI 细节未做几何/无障碍门禁**：本轮新增的设置页一节没有跑 `gate:a11y` / `gate:geometry`（那些门禁需要真机扩展环境，本轮只跑了浏览器端的设置页截图与读写）。

---

## 5. 过程中的实测教训（都留了证据）

1. **合成浮层只盖住输入框上半截 ⇒ 判据不认**：「真的挡住」的判据是 `elementFromPoint(输入框中心)`，浮层必须盖住**中心**。第一版浮层固定 180px 高、输入框 56px 高，中心落在浮层之外 ⇒ 扩展什么都不点。改成按输入框整块铺（`logs/diag-output.txt` 有前后对比）。
2. **`chrome.tabs.query` 取到了上一轮遗留的标签页** ⇒ 发送请求发到了**旧页面**（点击记录器在新页面）⇒ 观测不到点击；而且旧页面的 `sessionStorage` 里留着上一次的发送日志 ⇒ 同 `sendId` 被扩展的**重复发送检测**拒掉（`SEND_ALREADY_ISSUISED`），连浮层清理都没走到。修法：开页前清掉遗留标签页 + 每轮用唯一 `sendId`。
3. **`chrome.storage.sync.get` 在内容脚本世界里能正常 resolve**（实测 `resolved:{}`）⇒ 新加的 `await loadOverlayPolicy()` 不会挂住发送流程。

---

## 6. 风险

| 风险 | 说明 | 缓解 |
|---|---|---|
| **配置被误用来放宽同意类** | 用户可能想把「同意」加进可点清单 | 三条防线（代码常量底线 + 底线优先 + 装载时拒收）+ 设置页当场拒收并说明 + 真机双证 |
| **底线是子串匹配，可能误伤无害文案** | 「暂不开启」含「开启」⇒ 整条被拒 | 刻意保守（宁可漏点）；用户可改用不含同意动词的措辞，或走代码改动 |
| **配置写坏导致判定失效** | 用户填了非法正则 | 装载时 `try/catch` 丢弃坏正则并回报；其余判定不受影响（单测覆盖） |
| **`chrome.storage.sync` 不可用**（未登录 Chrome 账号、扩展上下文异常） | 读不到配置 | 沿用内置默认清单；不阻断执行（单测 + 真机 ISOLATED 世界探针覆盖） |
| **出包漏带新文件** | `overlay-policy-shared.js` / `settings-overlay-policy.js` 不在旧包里 | 出包流程需重新打包；`static-assets.cjs` 已列入 `STATIC_FILES`，`npm run build` 已验证产物含这两份 |
| **既有的 eslint 红灯** | `tests/real-machine/token-watch-offline.mjs:187` | 与本轮无关（改动前同样红）；未擅自修改（超出本轮范围） |

---

## 7. 回滚

- **代码回滚**：本轮改动集中在 8 个文件（见 §1 表），全部在分支 `feat/auto-20261222-318888cc` 上、**未推送、未合并主目录** ⇒ 回滚 = `git revert <commit>` 或直接丢弃分支上的改动；`overlay-watch.js` 回滚后即恢复「三份写死清单」的原状，与 `e7f6576` 行为完全一致（该提交已被单测的冻结旧实现逐条对照过）。
- **配置回滚**：设置页「清除自定义」按钮即删掉 `chrome.storage.sync.overlayPolicy` ⇒ 立刻回到内置默认清单（真机已验证）。
- **已推送/已合并部分**：无。远端与主目录均未被改动（`git log origin/main` 与主工作区 HEAD 未变）。
- **常驻浏览器**：验证用的是本工作树起的常驻实例（`browser-host.mjs serve`，端口 9223，profile `rm-qianwen-l2-profile`）；验证结束后已停掉，主工作区的常驻实例不受影响。
