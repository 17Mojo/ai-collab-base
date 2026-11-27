# 阶段 3 前半：风格选择接进执行链（P2-1 / P2-2）

- 日期：2026-11-27
- 对应方案：`PLAN-FOUR-PAGE-REFORM-2026-11-27.md` §3 Phase 2 的 P2-1 / P2-2、§5.0 对应两行
- 结论：**两个节点落地，STYLE-01 / STYLE-02 真机 PASS。** 真机 49/49 · 91 步 · 0 page error。
- 一句话：风格从「后端里的一堆数据」变成了「执行时真的会用到的一个选项」。

---

## 1. 改之前：风格是死的

`popup.js` 里这一行是范例二的断点：

```js
soulProfile: 'dongyuhui'   // 硬编码
```

后果不是「默认值不够好」，而是**风格编辑器造的东西根本进不了链路**：用户在 style-editor 里新建「我的风格」，保存成功、列表里能看到、`/api/soul/styles` 也返回了，但 popup 永远只传 `dongyuhui` —— 建了等于没建。文档里说的「风格数据链变成 UI 链」就卡在这里。

---

## 2. P2-1：下拉怎么来的

### 2.1 两段式，不是一次性拉取

| 段 | 来源 | 后端不可用时 |
|---|---|---|
| 内置三项（董宇辉 / 罗永浩 / 刀姐） | 前端镜像 `PRESET_SOUL_PROFILES` | **照常可选** |
| 自定义项 | `GET /api/soul/styles`，过滤掉 `is_preset` | 追加一条 disabled 的「— 自定义需启动本机后端 —」 |

为什么内置要在前端留一份：后端没起时下拉如果是空的，用户会以为「风格功能坏了」；而 `dongyuhui` 这类内置项**不依赖任何用户数据**，没理由跟着后端一起不可用。

为什么自定义必须来自后端：那是用户自己建的数据，前端猜不出来。**拉不到时不许静默少几项** —— 要给一条说明，否则用户分不清「我没有自定义风格」和「读不到自定义风格」。

真机实测（8000 不可达）：

```text
value=dongyuhui
options=["dongyuhui","luoyonghao","daojie"]
note="— 自定义需启动本机后端 —"
hasCustom=false
```

### 2.2 布局：下拉和主题输入同一行

`select` 与 `input` 都走 `--pp-field-h` = 36px，并排后**行高不变**。另起一行会多出 44px —— 400×600 的弹窗里正好把「并发注入并共创」按钮顶出视野，N180 就是按钮下半截被切掉的那次。

同时要显式处理两件小事，否则视觉会露馅：

- `select` 在 theme.css 里是 `width:100%`（给独占一行用的），并排必须 `width:auto` + `flex:0 0 auto`，`max-width` 112px 够放「董宇辉风格」四个字 + 箭头；
- `.studio-focus input { margin-top: 8px }` 会让输入框比下拉低 8px，并排时由行容器统一给间距，输入框的 `margin-top` 要归零。

截图复核：两个控件同高对齐，按钮完整可见（`02-popup-multi-platform.png`）。

### 2.3 跨文件对账：新建 `tests/soul-profile-source.test.mjs`（7 条）

同一个事实存了两份就一定会漂。这个测试文件把三处对起来，全部按源码解析（`popup.js` 是经典脚本、`style_db.py` 是 Python，都没法 import）：

| 用例 | 守的是 |
|---|---|
| 前端内置 id 集合 ⇄ 后端 `PRESET_STYLES` | 后端加/删一项，前端跟着错 |
| 前端展示名 ⇄ 后端 `display_name` | 改名只改一边 ⇒ 用户看到的和用的是两个东西 |
| 前端 id 不重复 | 重名会让下拉出现两个同名项、选中值却不同 |
| 默认风格 ∈ 内置项 | 首屏选中一个后端可能不存在的 profile |
| 默认值 ⇄ `multi-platform-executor.js` 兜底 | 不一致 ⇒ 下拉显示 A、实际用 B |
| 默认值 ⇄ `service-worker.js` 兜底 | 消息没带 `soulProfile` 时用它 |
| **★ popup 里不许再出现 `soulProfile: 'dongyuhui'` 字面量** | P2-2 就是在修这个，防回退 |

解析失败一律 fail，不静默返回空集 —— 空集对比空集是「通过」，那是假绿。

---

## 3. P2-2：消息里真的是所选值

改法很小：

```js
soulProfile: currentSoulProfile()   // 控件缺失或为空 ⇒ DEFAULT_SOUL_PROFILE
```

`currentSoulProfile()` 的兜底值与 executor / service-worker 两处保持一致（由上面的对账测试守着）。三处任意一处单独改，都会造成「界面显示 A、执行用 B」。

### 3.1 真机怎么看见消息参数

真跑一次共创会打开 4 个平台站点、消耗后端配额，走查脚本一贯不做这件事。所以：**在 popup 里包装 `chrome.runtime.sendMessage`，只拦 `EXECUTE_MULTI_PLATFORM`，返回一条明确的「走查拦截，未真实执行」回执**，其余消息原样放行（否则后面的 Pack 执行会被一起挡掉）。

真机实测：

```text
sent=true soulProfile=daojie select=daojie stored=daojie topic=走查：风格传参
```

三个值同时相等才算过：消息里的、下拉里显示的、storage 里存的。只比值不够 —— 若选择没落 storage，用户重开弹窗又会变回默认值（P2-5 的前半截就在这）。

断言后立刻做两件复位：还原 `sendMessage` 真通道、清掉拦截产生的失败回执。**失败回执是探针的产物，不是产品状态，不许留在截图里。**

---

## 4. 两处口径必须写清，否则会被读成更大的成果

| 容易误读成 | 实际 |
|---|---|
| STYLE-01 全部通过 | 只验到**内置三项 + 默认选中**。自定义项需要 8000 可达，本轮 `hasCustom=false`，已按 skip 记录（`warn`），不当 PASS 记账 |
| STYLE-02 通过 ⇒ 共创跑通 | 只验到**消息参数构造**。共创三阶段没跑，回执是拦截桩 |

另外：P2-5（保存后 popup 能选中该自定义风格）仍未做，硬前置是 8000 可达 + `/api/soul/styles` 返 200 数组（N218）。本轮只把「选择落 storage、重开能恢复」这半截做完了。

---

## 5. 门禁

| 门禁 | 结果 |
|---|---|
| `npm test` | `# tests 1355 / # pass 1354 / # fail 0 / # skipped 1` |
| `npm run lint` | 干净 |
| `gate:a11y` | PASS（阻断级 0 条，non-blocking 0 条） |
| `gate:geometry` | PASS（0 条） |
| `gate:tab-order` | 违例合计（不含阳性对照）0 |
| `gate:pack-select` | PASS |
| `gate:pack-chain` | 14 / 14 |
| `gate:history` | PASS |
| `human-walkthrough.mjs` | `status PASS · steps 91 · checks 49/49 · page_errors 0` |

新增控件在 popup 的 Tab 序里落在「主题输入之前」，a11y 门禁与 tab-order 门禁均无违规 —— `aria-label="共创使用的风格"` 是显式给的，不靠 `<label>` 的位置关系猜。

---

## 6. 剩余

| 节点 | 状态 | 阻塞 |
|---|---|---|
| P2-5 自定义风格回填（STYLE-05） | 未做 | N218：8000 可达 + `/api/soul/styles` 返 200 数组 |
| Phase3 协作 / 研究 / Hook 状态卡（STATUS-01~03） | 未做 | N219：浏览器跑不了 CLI，取数路径不存在 |

19 个节点已落地 **15**（21 条编号断言 / 15 个 ID）。

---

## 7. 一句话结论

风格从「后端里的一堆数据」变成了「执行时真的会用到的一个选项」—— 而这条链能不能闭，取决于一个很小但很关键的决定：**内置项不跟后端一起死，自定义项不静默消失。**
