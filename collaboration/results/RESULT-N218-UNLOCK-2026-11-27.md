# N218 解锁：自己把后端拉起来，补掉 5 条空证据

- 日期：2026-11-27 20:56–21:10
- 触发：`执行 后续` → 决策点「P2-5 与 Phase3 都卡环境，先做哪个」
- 决策：**先自己把 `127.0.0.1:8000` 起起来，而不是给 Phase3 状态卡做降级形态**
- 结果：**风格链闭环**，真机 49/49 PASS · 90 步 · 0 page error · **0 request failure**；N218 关闭。

---

## 1. 为什么是这个决策

摆在面前的是两个「阻塞」：

| 选项 | 卡在哪 | 我的判断 |
|---|---|---|
| A. 做 Phase3 三张状态卡 | N219：浏览器跑不了 CLI，取数路径不存在 | 需要新增 Python 只读 API 契约，牵动后端全量测试窗口 |
| B. 补 P2-5 / 风格正常路径 | N218：8000 不可达 | **解锁条件就是「起个后端」，而这是我自己的操作** |

选 B 的理由不是「B 更小」，而是：

> **标「环境阻断」之前，先确认这个环境是不是自己搭得起来。能自己搭的就不是阻断，是没做。**

先前把 N218 挂成 P1 open，代价很具体：**5 条证据同时空着**（预设只读 / 保存 / 删除 / STYLE-01 自定义项 / STYLE-05 回填）。而解锁它只需要一条命令。

这个教训已写进方案 §5.4 的台账登记段，避免下次再把「自己没起服务」记成「环境不允许」。

---

## 2. 起后端之前先验身份（关键一步）

历史记录里有前车之鉴：`RESULT-PACK-REALTEST-2026-11-05` 记过 **8000 曾被另一个项目占用**，那次「接口 200」并不等于「我们的后端在」（即 N9）。所以顺序是：

| 步骤 | 命令 | 实测 |
|---|---|---|
| 1. 端口占用 | `lsof -nP -iTCP:8000 -sTCP:LISTEN` | 无监听（没有别人占） |
| 2. 依赖齐全 | import fastapi / uvicorn / sqlalchemy / pydantic | 0.162.2 / 0.54.0 / 2.1.8 / 2.14.3 |
| 3. 起服务 | `cd local-backend && PYTHONPATH=.. python3 -m uvicorn app.main:app --host 127.0.0.1 --port 8000` | — |
| 4. **验身份** | `GET /health` | `{"status":"healthy","service":"prompt-pack-api"}` ✅ 是它 |
| 5. 验解锁条件 | `GET /api/soul/styles` | 200，`styles` 为数组，3 内置 + 1 自定义 |

只监听 `127.0.0.1`，不对外暴露；不提交任何生成请求，不消耗配额。

---

## 3. 补到的 5 条证据（全部真机）

同一次走查（`walkthrough.json`：49/49 PASS · 90 步 · 0 page error · 0 request failure）：

| # | 证据 | 之前 | 现在 |
|---|---|---|---|
| 1 | 预设只读 | 列表为空 → skip | **PASS** `saveBtn.disabled=true` + `presetNote.visible=true` |
| 2 | 保存自定义风格 | toast `Failed to fetch`（boundary） | **PASS** toast「风格已保存」 |
| 3 | 删除自定义风格 | 无数据未进入分支 | **PASS** confirm → 「已删除」 |
| 4 | STYLE-01 自定义项 | `hasCustom=false` → skip(warn) | **PASS** `options=[…,test_style_bridge_20261122]`、`hasCustom=true` ↔ `backendCustom=1` |
| 5 | **STYLE-05 回填** | 未实现（N218 阻塞） | **PASS** 见下 |

STYLE-05 按 N218 fix 里写死的三步执行，一步没省：

```text
① 新建 walkthrough-probe-style-171988 → toast「风格已保存」
② popup.reload()  →  options=["dongyuhui","luoyonghao","daojie",
                              "walkthrough-probe-style-171988",
                              "test_style_bridge_20261122"]
                    默认值仍为 dongyuhui（顺带印证 STYLE-02 的持久化）
③ 选中该风格 → 执行 → 消息 soulProfile === "walkthrough-probe-style-171988"
```

**为什么必须 `reload()` 而不是读当前 popup**：不重开就只是「同一页面里的内存值」，证明不了「存进去的能被重新读出来」—— 而后者才是「风格数据链变成 UI 链」的实际含义。

---

## 4. 顺手修掉两处「用被测物证明被测物」的写法

### 4.1 STYLE-01 只验了一半

原来只断言「内置三项齐 + 默认 dongyuhui」，后端可达时**恰好会放过**「自定义项没拉进来」这个 bug —— 因为不检查自定义项的存在性。改成双向：

| 环境 | 必须成立 |
|---|---|
| 后端可达 | `hasCustom === (backend.customCount > 0)` —— 后端有几个自定义，下拉就得体现 |
| 后端不可达 | 必须有一条 disabled 说明项（不许下拉空着，也不许静默少项） |

这要求脚本自己知道「后端在不在」，所以新增 `probeBackend()`：探 `/health` 拿 `service` 身份、探 `/api/soul/styles` 数自定义个数。**不靠页面表现反推环境**。

### 4.2 STYLE-03 的门控是循环论证

原来用 `页面上有没有 #backendDown` 当「该不该测」的门：

```js
const styleDown = (await style.locator("#backendDown").count()) > 0;
if (styleDown) { 断言 } else { skip }
```

这意味着：**后端挂了但页面没显示空态**（真正的 bug）会被判成「本轮没测到」而 skip。用被测物的表现来决定要不要测被测物，是循环论证。

改成按环境事实门控：

```js
if (!backend.reachable) {
  await style.locator("#backendDown").waitFor({ timeout: 8000 });
  // 此时 count=0 ⇒ kind=null ⇒ 断言 FAIL，而不是跳过
}
```

现在「后端不可达却没显示空态」会红。

---

## 5. 台账：N218 关闭

| 项 | 处置 |
|---|---|
| `status` | `closed`，`closed_at: 2026-11-27` |
| `where` | **全部换成当前真实行号**：`dist/style-editor.js:6`（API_BASE）、`:173`（renderBackendDown）、`dist/popup.js:462`（`soulProfile: currentSoulProfile()`，已不再是字面量）、`:210`（loadSoulProfiles） |
| `detail` | 追加关闭追记：环境事实、三步证据、两点口径保留 |
| `fix` | 追加「第 1~3 步完成，第 4 条反向约束未触发」 |
| `verify_hint` | 改为「重跑同一脚本 STYLE-05 仍应 PASS；后端未起时应 FAIL 而非 skip」 |

原 `where` 里有一条 `dist/popup.js:321 —— soulProfile 仍硬编码 'dongyuhui'`，P2-2 修完之后这句已经不成立。**台账引用过期行号＝台账自己在说谎**，所以整组重核了一遍（`test_declared_env_and_gaps.py` 只校验「文件存在 + 行号不越界」，语义得人核）。

关闭后 open 从 3 条降到 2 条（N219 Phase3 状态卡、N220 剪贴板回读）。

---

## 6. 仍然成立的两条口径（不许被 N218 关闭带跑）

1. **STYLE-03 / STYLE-04 本轮是 skip，不是 PASS。** 它们的前置是「后端不可达」，后端一可达就失去被测对象。它们的证据在早些时候那次 47/47 走查里（后端不可达时）。同一条断言在不同环境下一侧 PASS 一侧 skip，这是设计如此，不是回归。
2. **STYLE-05 验的是「存进去的能被重新读出来」**，不是「风格注入质量」—— `/api/soul/inject` 的实际效果仍未验，属另一条线（范例二的生成质量）。

---

## 7. 进度

| 项 | 数值 |
|---|---|
| 节点落地 | **16 / 19** |
| 编号断言 | 22 条物理断言 / 16 个 ID |
| 走查 | 49/49 PASS · 90 步 · 0 page error · 0 request failure |
| 台账 open | 3 → **2** |
| 门禁 | npm test 1355（1354 pass / 0 fail / 1 skip）· lint 干净 · a11y / geometry / tab-order / pack-select / pack-chain 14-14 全 PASS |

**剩余 3 个节点全部是 Phase3 状态卡（STATUS-01/02/03），共一个阻塞源 N219。**

---

## 8. 下一步为什么是「另开一轮」

Phase3 的只读 status API 要动 `local-backend/app/` 的路由契约（新增 `GET /api/orchestration/status`、`/api/notebooklm/status`、`/api/hooks/status`），这会牵动后端全量 pytest 窗口（3461 条）。本轮已经把「起后端」这条路径验证通、后端进程也在跑，但 **API 契约变更 + 全量回归 + 前端卡片 + 6 条断言**放在同一轮做，验证会不充分。

所以本轮收口在「风格链闭环」这个完整边界上，Phase3 单开一轮，且方案已定：**走只读 status API，不走「未检测 + 复制命令」降级** —— 因为前者才能做「卡片字段 = CLI 输出字段」的逐字段比对，后者只能证明「我把命令复制对了」，卡片会退化成装饰。
