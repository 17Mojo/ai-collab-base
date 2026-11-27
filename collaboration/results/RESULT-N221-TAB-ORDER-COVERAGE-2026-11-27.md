# 四页收尾：tab-order 门禁补上 popup / settings（N221）

- 日期：2026-11-27
- 对应：台账 N221（P3，同轮关闭）、`gate:tab-order`
- 结论：**四页的键盘 Tab 全序现在都有门禁覆盖**；补覆盖时第一轮报出的 11 条违例**全部是尺子问题**（不是页面问题），已修尺子并加护栏防止退回。

---

## 1. 缺口是什么

`editor-tab-order.mjs` 的标题写的是「**两个编辑器**的键盘 Tab 全序真机探针」—— 它只进 pack-editor 与 style-editor。四页里 popup 和 settings 从来没被量过键盘顺序，而它们恰恰是控件最多的两页。

为什么别的门禁兜不住：

| 门禁 | 覆盖什么 | 漏什么 |
|---|---|---|
| `gate:a11y`（axe） | **静态**可访问性属性 | 不模拟按键。`tabindex` 关掉控件、顺序反了、焦点陷阱，一件都报不出来 |
| `gate:pack-select` | popup 里 radio 组「一组一个停靠点」（N111） | 不验整页顺序，其余控件一律没量 |
| jsdom 单测 | DOM 结构与文案 | 不实现焦点导航，`press('Tab')` 是空操作 |

所以「tab-order 绿」这句话当时的真实含义是「**两个编辑器**没问题」，而读的人会理解成「四页都没问题」。这个落差不会自己暴露 —— 输出里不会写「本轮少测两页」。

补上之后：

```text
✅ popup/默认 —— 6 个停靠点（枚举 6）
✅ popup/多平台展开 —— 21 个停靠点（枚举 16）
✅ popup/Studio 展开 —— 14 个停靠点（枚举 14）
✅ settings/默认 —— 21 个停靠点（枚举 21）
✅ pack-editor/列表 —— 9 / ✅ 新建 —— 22 / ✅ 编辑已有 —— 51
✅ style-editor/列表 —— 4 / ✅ 新建 —— 12 / ✅ 编辑自定义 —— 13
✅ pack-editor/(阳性对照) —— 注入的三条故障全部抓到
违例合计（不含阳性对照）：0
```

## 2. 第一轮报出 11 条违例，全是假的

补上 settings 后立刻红了：

```text
❌ settings/默认 —— 11 个停靠点（枚举 11）
   ✗ [unreachable] input#retries … input#retry-delay … button#openStyleEditorBtn …（共 10 条）
   ✗ [order-drift] 视觉上第 1 个是 input#timeout，Tab 却走到 input#platform-claude
```

看起来像「settings 页有 10 个控件键盘走不到」，很容易顺手去改页面。**先别改** —— 查了三件事：

1. `el.focus()` 能不能让它们变成 `activeElement`？**能。**
2. Chrome 真实的 Tab 序列会不会停在它们上面？**会**（手动按 20 次，序列是 platform-claude → … → timeout → retries → retry-delay → openStyleEditorBtn → …）。
3. 它们的 `getBoundingClientRect()` 是多少？**0×0** —— 因为 settings 的开关是标准视觉隐藏写法：

```css
.toggle input { opacity: 0; width: 0; height: 0; }
.toggle input:focus-visible + .slider { outline: 2px solid var(--pp-accent); }
```

原生控件被藏起来，**可见外观与焦点环都画在兄弟节点 `.slider` 上**。键盘用户按 Tab 能停上去、焦点也看得见，完全可用。

于是根因清楚了：探针的过滤条件「尺寸为 0 ⇒ 真人碰不到」把这个合法模式判死了。它在「应当可达」的集合里剔掉这 10 个，但真实 Tab 序列里它们照样在 —— 两边集合一错位，`unreachable` 报 10 条；而 `order-drift` 恰好在「visited 长度 == expected 长度」时才会判（11 == 11），于是把一份被截断的 expected 和一个完整的 visited 拿来逐位比，报出 1 条假漂移。

**11 条违例，0 条是页面问题。**

## 3. 尺子怎么修的

判据从「有没有尺寸」改成「**有没有一个可见的代理**」：

```js
function focusProxy(el) {
  const cands = [];
  if (el.labels) for (const l of el.labels) cands.push(l);
  const wrap = el.closest && el.closest("label");
  if (wrap) cands.push(wrap);
  cands.push(el.nextElementSibling, el.previousElementSibling);
  for (const node of cands) {
    if (node && node !== el && visibleBox(node)) return node;
  }
  return null;
}

// 过滤：0 尺寸时，没有可见代理才判死
if (r.width <= 0 && r.height <= 0 && !focusProxy(el)) return false;
```

`describe()` 的 `rect` 也改成「量用户看到的那个东西」：控件自己有尺寸就量自己，否则量代理。否则 `order-drift` 会拿 0×0 输入框的坐标去排序，位置信息是废的。

另外单独排除 `input[type=hidden]`：它的 `tabIndex` 也是 0，但永远拿不到焦点，而它经常紧挨着一个可见兄弟 —— 不排除就会造出**假 unreachable**（方向相反的同一种错）。

### 3.1 修完之后怎么确认「没有把尺子改松」

四条独立的核对：

| 核对 | 结果 |
|---|---|
| 其余三页的枚举数量有没有变 | **一个没变**（pack-editor 9/22/46、style-editor 4/12/13）—— 说明改动只影响「0 尺寸但有代理」这一类 |
| 阳性对照还抓得到吗 | 三条注入故障（正数 tabindex / 无名控件 / 视觉漂移）全被抓到 |
| 新增的 settings 状态是「真通过」还是「没量」 | 枚举 21 = 走到的 21，闭合（说明转完了一圈，没有出不来的陷阱） |
| 加了 popup 两个展开态后有没有新违例 | 没有；默认态 6 → 展开态 21 / 14，覆盖从「目录」变成「内容」 |

## 4. 新增护栏：`tests/tab-order-coverage.test.mjs`（8 条）

这轮暴露的更深问题是：**「门禁覆盖了哪几页」只存在于脚本里的一个数组**。删掉一页、或新加页忘了加状态，门禁照样绿。所以把清单钉成测试：

1. 四页各自必须有状态（`popup` / `settings` / `pack-editor` / `style-editor`）；
2. 每个状态 `name` 非空（否则报告里出现 `popup/` 这种没法引用的行）；
3. 阳性对照还在，且 `expectRules` 覆盖三条判据；
4. **「0 尺寸直接判死」不许被写回来** —— 把本轮的尺子修复钉住；
5. 证据里带 `expectedKeys` / `visitedKeys`（数字对不上时可复核）。

阳性对照已跑：删掉 `STATES` 里的 settings 一项 ⇒ 第 2 条立刻红、其余 7 条绿。

## 5. 顺带补的证据可复核性

原来证据里只有 `expected: 11` / `stops: 11` 两个数字。11 对 11 看起来完美，实际集合完全不同 —— **没有列表就没法复核**。现在每页都存 `expectedKeys` / `visitedKeys`，本轮正是靠它一眼看出「枚举集合本身是错的」。

## 6. 门禁

| 项 | 结果 |
|---|---|
| `gate:tab-order` | 10 个状态全绿（9 真实 + 1 阳性对照），违例合计 **0** |
| `npm test` | **1391**（1390 pass / 0 fail / 1 skip），+8 |
| `gate:a11y` / `gate:geometry` | PASS · PASS |
| `gate:pack-select` / `gate:pack-chain` / `gate:history` | PASS · 14/14 · PASS |
| governance / check-gaps | OK · 11 passed |
| 台账 | N221 登记并关闭，**open = 0**（217 closed / 221） |

## 7. 口径

- 这轮**没有改任何生产代码**。settings 的 11 个开关是正确实现（焦点环画在 `.slider` 上），改的是探针。
- 「tab-order 绿」现在的含义是**四页 10 个页面状态**的键盘顺序与可达性都验过 —— 这句话以前不成立。
- 仍未覆盖：hover/focus 的视觉样式（`gate:geometry` 管尺寸与对比度，不测 `:focus-visible` 是否可见）、触摸目标间距（geometry 有做）、屏幕阅读器的朗读顺序（需要 ax 树真机工具，另一条线）。
