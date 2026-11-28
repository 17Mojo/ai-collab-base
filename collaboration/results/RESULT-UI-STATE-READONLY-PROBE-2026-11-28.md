# AX 快照「只读」承诺的真机证伪与修复（2026-11-28）

## 起因

状态契约层交付的 `window.__ppState()` 被声明为「只读结构化快照」，但此前只有两类验证：

1. `tests/ui-state.test.mjs` 的纯函数与源码护栏；
2. `tests/popup-platform-state.test.mjs` 的 JSDOM 装载。

两者都是 `window.eval` 出来的环境。**没有任何一处真的打开 Chrome 调用过 `__ppState()`**。这与本项目反复吃过的亏同型（N222 / N223 / N227 / N230）：测试说通过，但测的不是真页面。

## 真机探针抓到的缺口

新增 `tests/real-machine/ui-state-snapshot-probe.mjs`：装扩展 → 开真 popup → 注入四种探测回执 → 真调一次快照。首次实跑结果：

```text
✅ ① __ppState 是真 Chrome 里可调用的函数
✅ ② 快照字段稳定（五字段齐全）
✅ ③ 快照与 DOM 逐平台一致
✅ ★ 阳性对照：四种回执真的走到了页面
❌ ④ 只读：无 setter，覆盖不会改坏快照 — hasSetter=false overwriteFailed=false
```

**`window.__ppState = () => ({ platforms: [] })` 一句赋值就把它覆盖了。**「没有 setter」只说明没定义 accessor，普通数据属性天然可写。智能体随后读到的就是假快照——「只读」这个 AX 承诺在真浏览器里不成立。

单测为什么没抓到：源码护栏写的是 `assert.doesNotMatch(POPUP, /Object\.defineProperty\(\s*window\s*,\s*['"]__ppState['"]/)`，理由是「不许给智能体留写入口」。这条护栏基于一个错误假设——以为「不用 defineProperty、没 setter」就等于只读。实际恰好相反：**defineProperty 才是把入口钉成真只读的手段**。

## 修复

- `public/popup.js`：改用 `Object.defineProperty(window, '__ppState', { value: ..., enumerable: true, writable: false, configurable: false })`。注释写明旧写法在真 Chrome 里可覆盖。
- `tests/ui-state.test.mjs`：第 11 条护栏**回溯修正**——从「禁止 defineProperty」翻转为「必须 defineProperty 且 writable:false / configurable:false，禁止退回普通赋值」。注释里引用旧写法的那行被行首正则自匹配（与之前反引号那次同型），改成 `/^\s*window\.__ppState\s*=/m` 只匹配真赋值语句。
- 探针 ④ 的 `overwriteFailed` 判定改为显式比对覆盖前后平台数，语义更清楚。

## 验证

| 项 | 结果 |
|---|---|
| 真机探针（修复后） | **5/5 PASS**，`hasSetter=false overwriteFailed=true` |
| 变异验证：入口改回普通赋值 | **只红第 11 条真只读护栏**，其余 14 条仍绿；已复原 |
| 单测 `ui-state.test.mjs` | 15/15 |
| lint + `test:all` | rc=0（受跟踪 123 / 本次 123 / 未跟踪 0） |
| `isMain` 守卫 | 新探针被既有护栏拦下后补守卫；全量重跑通过 |

证据：`evidence/UI-STATE-SNAPSHOT.json`（含四种状态的实际投影与四项断言）。

## 教训

「没有 setter」不等于只读。AX 契约里的「只读」必须同时满足两层：① 快照对象改了不写回真相源（单测已守）；② 入口本身不能被覆盖（**只有真机探针能守**）。缺任何一层，智能体都可能读到假状态。

源码护栏本身也需要被证伪——它可能基于错误假设而把正确修法拦在外面。本项目对这类护栏的处置是：有新证据就回溯修正，并写明翻转理由，不悄悄改。
