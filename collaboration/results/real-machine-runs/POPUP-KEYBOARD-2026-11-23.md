# Popup 键盘选中态真机取证（N94 未覆盖项收口）

> 脚本：`chrome-extension/tests/real-machine/popup-keyboard-probe.mjs`
> 证据：`collaboration/results/real-machine-runs/evidence/POPUP-KEYBOARD-2026-11-23.json`
> 复现：`cd chrome-extension && node build.js && node tests/real-machine/popup-keyboard-probe.mjs`
> 环境：Chrome 147.0.7727.15 · 临时 profile（金档全程未碰）

## 1. 为什么还要补这一枪

N94 修复（`li.tabIndex = 0` + `role="option"` + `aria-selected` + Enter/Space）当时
**只有 jsdom 用例**，而且真实 profile 里只有 **一个** Pack —— 于是
「在**第二个** Pack 上按空格，选中态从第一个转移过去」这条从没在真浏览器里跑过。

更关键的是 jsdom 缺的那一环：**真实 Chrome 里在可聚焦元素上按空格会滚动页面**。
`popup.js` 里的 `e.preventDefault()` 因此不是装饰 —— 少了它，键盘用户按空格会
一边选中 Pack、一边把面板滚走。jsdom 不实现滚动，这条**永远测不出来**。

## 2. 方法

- **临时 profile**：`chrome-extension/.tmp-kb-profile`，只装 `dist/`，跑完即删。
  金档（`DEFAULT_PROFILE`）是共享登录态资产，往里 `chrome.storage.local.set`
  属于改用户数据，本脚本一行都不写。
- **种 2 个 Pack**（`probe.pack.alpha` / `probe.pack.beta`），带
  `workflow.steps[0].input_fields`，让输入面板真的渲染出来（页面才会高过视口）。
- **窄视口 380×220**：让页面**可滚动**。否则「空格没滚动」是恒真的假绿。
- **阳性对照**：失焦后按空格，**必须**看到滚动，否则本用例没有检测能力，直接判失败。
- **走治理入口**：`launchGuardedContext()`（profile-lock 的加锁包装）而不是直接
  `chromium.launchPersistentContext`，`purpose=popup-keyboard-probe` 写进 profile 事件日志。
  本脚本**一个站点都不打开**，所以在启动前显式 `assertCandidatesAllowed([])` ——
  把「候选集为空」变成机器可检的声明，而不是让静态门禁去猜它会不会开站点。

## 3. 结果

| # | 用例 | 判据 | 实测 |
|---|---|---|---|
| ① | 两个 Pack 都渲染且可聚焦 | `count=2`、`tabIndex` 全 0、`role` 全 `option` | `{"count":2,"tabIndex":[0,0],"role":["option","option"]}` |
| ② | **阳性对照**：页面确实能滚 | 失焦按空格 ⇒ 有 scroll 事件且 `scrollY>0` | 17 个事件，`scrollY` 0→200 |
| ③ | 空格选中甲，且 `preventDefault` 生效 | 选中甲 + **本次按键新增 scroll = 0** | `selected=alpha`、`aria=["true","false"]`、新增 scroll **0**（对照 17） |
| ④ | ★ **第二个 Pack 上按空格 ⇒ 选中态转移** | 选中乙、`.selected` 只有 1 个、甲 `aria=false` | `selected=beta`、标记数 1、`aria=["false","true"]` |
| ⑤ | Enter 与空格等价 | 选中态换回甲 | `selected=alpha`、标记数 1 |
| ⑥ | Tab 在 Pack 之间移动焦点 | 落点含 `probe.pack.beta` | `["probe.pack.beta","其他(INPUT)"]` |

结论 **PASS**（6/6）。④ 是本节要证的那一条：**选中态确实会从第一个 Pack 转移到第二个**，
且始终只有一个 `.selected`、`aria-selected` 同步翻转。

## 4. 变异反证（证明这 6 条不是空断言）

删掉 `popup.js` 里的 `e.preventDefault()` → 重新 build → 复跑：

```
❌ ③ 空格选中甲 + preventDefault 生效（按键期间零滚动）
结论：FAIL（1 项失败）
```

`git checkout -- public/popup.js` 还原 + rebuild 后连跑两次，均 **PASS**。
⇒ 「零滚动」这个判据确实咬得住 `preventDefault` 的存废。

## 5. 踩到的坑（一次假红，值得记）

第一版用「`scrollY` 前后差值」判有没有滚动，报了一次**假红**：
步骤②的对照把页面滚到 184px，`scrollTo(0,0)` 之后残留状态未完全复位，
步骤③读到 `0 → 15.5`。

单独复跑同一操作时 `scrollY` 恒 0、**零 scroll 事件** ⇒ 那 15.5px 是
**前序步骤的残留，不是空格键造成的**。

改法：用「本次按键期间新增了几个 scroll 事件」判定，并先等滚动静止
（连续 4 帧 `scrollY` 不变）再装计数器。这样对照与用例走**同一套测量**，
且不依赖前一步把页面留在什么位置。

**教训**：真机脚本里任何「前后状态做差」的断言，都要先问一句
「这个差值的来源唯一吗」—— 页面是有历史的，jsdom 没有历史。

## 6. 边界

1. **不进 `npm test`**：会起真浏览器，属真机取证，不是回归门禁。
2. **临时 profile 无登录态**，不碰任何站点，只验证扩展自身的键盘行为；
   Pack 是**种进去的探针数据**，不是真实 Pack。
3. **只覆盖 popup 一页**。settings / pack-editor / style-editor 的键盘可达性
   未同样取证（那三页没有等价的「按空格会滚」风险，优先级低）。
4. **N100 仍留缺口**：多平台结果区「已按设置跳过」那行仍只有 jsdom 三条用例，
   四站真机端到端需要站点未冷冻，受冷冻限制未做。
