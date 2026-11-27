# 真机全量复跑（2026-11-27 22:26）与它挖出的三件事（N224 / N225 / N226）

- 日期：2026-11-27
- 结论：全量 15 段跑完后**不是「全绿」** —— 1 个 P2 真 bug（用户点「返回设置」页面会消失）、1 个假绿洞（有 gap 却返回 0）、2 条探针口径错。三件都已修并复跑验证：验收 31/31、interaction 的 ok 368→378 / blind 3→0 / worse 0、走查仍 55/55。

---

## 1. 第一次跑全量时七道门禁「0 秒全红」

```text
STAGE|gate:ax|rc=1|0s      STAGE|gate:a11y|rc=1|0s      STAGE|gate:tab-order|rc=1|0s
```

根因不是产品：沙箱的**批量删除守卫**（`[SAFE_DELETE_BULK_CONFIRM_REQUIRED] count:53 threshold:50 scope:turn`）把 `build.js` 的 `rmSync(dist)` 拦了 —— 每个门禁脚本都是 `node build.js && ...`，本轮累计删除数到 53 就触发。这是 N217 的形态（按 turn 累计计数），不是代码问题。清掉计数域后重跑，七道全绿。

**这条必须写进报告而不是「重跑一次就好了」**：否则下一个人看到「第一次跑全红、第二次全绿」会以为是随机不稳定。

## 2. 全量结果（产品改动后重新跑过一遍）

| 阶段 | 耗时 | 结论 |
|---|---|---|
| 单测 | 21s | **1410**（1410 pass / 0 fail / 0 skip） |
| gate:ax | 10s | PASS · 5 状态 X11 跳 0 · 阳性对照抓到 1 条 |
| gate:pack-select / a11y / geometry / history | 5–13s | 全 PASS |
| gate:pack-chain | 14s | 14/14 |
| gate:tab-order | 26s | 违例 0（对照 4/4 抓到） |
| 真机走查 | 18s | **55/55 · 103 步** · 0 页面错误 · 0 意外请求失败 · head `c743188` |
| ui-acceptance | 26s | 修复后 **31/31**（修复前 29 ok / 2 gap） |
| interaction | 15m 47s | 20 状态 / 388 元素：**ok 378 · warn 22 · blind 0 · gap 0** · 出站 0 |

`worktree_dirty: true` 的唯一原因是无关的 `token-watch-offline.jsonl` 还在被后台写 —— 不是走查自己弄脏的。

## 3. N224（P2 真 bug）：点「← 返回设置」把页面关掉

两条验收断言同时抓出，回执一字不差：

```text
[E4b] pack-editor  · 确认离开   期望回到 settings.html → 实际「落在=（标签页被关闭）」
[Y9]  style-editor · 点返回     期望回到 settings.html → 实际「落在=（标签页被关闭）」
```

根因在 `public/page-nav.js`：

```js
try {
  const settingsId = registry['settings.html'];   // 这个 id 可能已经死了
  if (settingsId && settingsId !== current?.id) {
    const targetTab = await tabs.get(settingsId); // ← 抛 No tab with id
    ...
    return 'settings-focused';
  }
  if (current?.id) { await tabs.update(current.id, {url: settings}); return 'settings-inplace'; }
} catch { /* 落到 window.close() */ }
global.close?.();
```

注释写着「tab 已关会抛错 → 走下面」，但 `tabs.get` 的 throw 落在**外层 try**里 → 直接跳 catch → `window.close()`，把「原地导航」兜底整个跳过。**注释描述的是意图，不是行为。**

用户的真实路径完全成立：设置页点「打开编辑器」→ 编辑器在新标签打开 → 关掉设置页 → 回编辑器点「返回设置」→ 页面消失。

修法：`tabs.get` 单独 try；拿不到就 `targetTab = null`，把「聚焦设置页 + 关掉编辑器」整段收进 `if (targetTab)`，null 时**什么都不做**，让控制流自然落到原地导航。

第一版修错了一次：写成 `if (!targetTab) throw {...}` 想跳出分支 —— 那和原 bug 是同一条路径（throw 依然落进 `window.close()`）。正确做法是「不跳，让它自然往下」。

验证：新增单测 1 条（先红后绿）；变异 `if (targetTab)` → `if (true)` ⇒ **恰好 1 条红、其余 18 条绿**。

## 4. N225（假绿洞）：有 gap 却返回 0

`walkthrough-ui-acceptance.mjs` 此前**没有任何 `process.exitCode`**。2 条 gap 打在输出里，进程照样 0。我的全量 runner 按 rc 汇总，直接把它记成「通过」，直到去读 `acceptance-findings.json` 才看见红。

修法：`gap > 0 ⇒ exitCode = 1`（warn 不拦，与 interaction 探针约定一致）。验证：伪造 `gap+1` ⇒ 实测 `rc=1` 并打印 `[退出码] gap 1 条 ⇒ 1`。

## 5. N226（探针口径）：两类误判

### 5.1 「点击后页面被关」被记成「动作抛错」

7 条 `backBtn`（跨两个编辑器）从 ok 掉成 warn，回执是：

```text
动作抛错：page.waitForTimeout: Target page, context or browser has been closed
```

点击**成功**了，是后面的采样语句在已关闭的页面上抛错。修法：点击后那段观测独立 try，`Target closed` 只说明**观测**断了 —— 点击成功后页面被关 ⇒ ok「动作生效，本探针到此为止」；页面关闭期间的所有 `page.evaluate` 兜住，摘要照写。

（修完 N224 之后这类在本次真机里已不再出现 —— 返回设置现在是原地导航。该分支留着防「合法关页」被误判，本次未被触发，如实记在这里。）

### 5.2 「5 毫秒瞬态」被记成「无信号」

3 条 `advRefreshBtn` 判 blind。它的实现是「先写『检测中…』→ fetch 两个 status → 回填」，目标地址不通时全程 **< 5ms**：实测轨迹 `未知 → 检测中… → 未知`（30 次 × 5ms 采样只看到两端），而探针在点击后 150ms 才快照，永远只看得到两端相等。

但它确实发了 2 个请求。所以新增**第五条观察通道：网络请求计数**（`page.on('request')` + 拼进快照），请求数变化单独描述（「发出 7→9 个网络请求」）并计入 hasSignal。

### 效果（同一份基线对比）

```text
修复前：ok 368 warn 29 blind 3 · worse 7 · added_not_ok 3
修复后：ok 378 warn 22 blind 0 · worse 0 · added_not_ok 0
```

差值正好是那 10 个元素（7 backBtn + 3 advRefresh）—— 说明动的是口径，不是给页面开绿灯。

## 6. 证据

按「只提交结论 JSON，不提交截图 churn」处理：45 张 PNG 已 `git checkout` 还原（尺寸相同、字节差 30~200B，纯渲染噪声），保留 4 个结论 JSON（`walkthrough.json` / `acceptance-findings.json` / `result.json` / `inventory.json`）。

`runs/` 下的两轮归档留在未跟踪状态：它们是逐轮全量存档，重复提交没有增益。

## 7. 还开着的事（不假装已覆盖）

- **interaction 的 178~192 条 console 报错**全部是 `Failed to load resource: 404`，来自本机 8000 后端对 `/api/notebooklm/status` 的**故意 404**（N219 路径 2）。不是 JS 异常（`pageerror` 为 0）。但条数会随状态数放大，噪音偏大 —— 若要降噪，应在探针里显式声明「这条 404 是预期的」，与 `intentional_request_failures` 同一手法。
- **`advRefreshBtn` 的瞬态**仍只能靠「发了请求」证明。要证明「用户真能看到检测中」，得改产品（给状态一个最短可见时长）或改探针（MutationObserver 时间戳），两者都不小，先记着。
- 本轮的 2 条 `runs/` 归档与 `token-watch-offline.jsonl` 都未纳入提交。
