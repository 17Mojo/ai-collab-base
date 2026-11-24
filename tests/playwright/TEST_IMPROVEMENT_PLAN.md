# Prompt Pack 项目测试改进计划

**创建时间**: 2026-03-14
**创建者**: codearts_agent
**状态**: 规划中

---

## 一、现有测试覆盖情况

### 1.1 测试文件统计

| 测试文件 | 测试数量 | 覆盖范围 |
|---------|---------|---------|
| popup.runtime.spec.js | 4 | 核心功能测试 |
| prompt_pack_gui_demo.spec.js | 5 | GUI 直播演示 |
| gui_live_demo.spec.js | 10 | 通用 GUI 演示 |
| simple_demo.spec.js | 1 | 简单演示 |
| **总计** | **20** | - |

### 1.2 已覆盖的测试场景

✅ **核心功能** (popup.runtime.spec.js):
- Popup 加载和初始化
- Pack 列表渲染和选择
- Pack 执行流程
- 设置页面打开

✅ **GUI 演示** (prompt_pack_gui_demo.spec.js):
- Popup 加载和显示
- Pack 列表渲染和选择
- Pack 执行流程
- 设置页面打开
- 完整用户流程

---

## 二、缺失的测试场景

### 2.1 错误处理和边界情况 ⚠️

**优先级**: P0 (高)

**缺失场景**:
- ❌ 空状态测试 (无 Pack 数据)
- ❌ 错误状态测试 (Chrome API 失败)
- ❌ 网络错误测试 (请求超时)
- ❌ 无效 Pack 数据测试
- ❌ 权限错误测试
- ❌ 存储配额超限测试

**建议测试用例**:
```javascript
test('错误处理: 空 Pack 列表', async ({ page }) => {
  // 测试无 Pack 数据时的 UI 显示
});

test('错误处理: Chrome API 失败', async ({ page }) => {
  // 测试 Chrome API 调用失败时的错误处理
});

test('错误处理: 网络超时', async ({ page }) => {
  // 测试网络请求超时时的重试机制
});
```

---

### 2.2 性能和负载测试 ⚠️

**优先级**: P1 (中)

**缺失场景**:
- ❌ 大量 Pack 数据性能测试 (100+ Packs)
- ❌ 快速连续操作测试
- ❌ 内存泄漏测试
- ❌ 首次加载性能测试
- ❌ Pack 执行性能测试

**建议测试用例**:
```javascript
test('性能: 大量 Pack 数据', async ({ page }) => {
  // 创建 100+ Pack,测试列表渲染性能
});

test('性能: 快速连续操作', async ({ page }) => {
  // 快速连续点击执行按钮,测试防抖和节流
});

test('性能: 内存泄漏', async ({ page }) => {
  // 多次执行 Pack,检查内存使用情况
});
```

---

### 2.3 可访问性 (a11y) 测试 ✅（2026-11-24 重写：五项里 3 项已闭环、2 项部分）

**优先级**: P1 (中) → 已闭环项降为「维护」，只剩 2 项待做

> **为什么重写**：本节原先是一张 5 个 ❌ 的清单。到 2026-11-24，其中 4 项已经有了真门禁，
> 文档却还写着「缺失」。同一份失真的清单还写死在
> `tests/e2e/test_ui_accessibility.py` 的 `recommendations` 里，**每次跑测试都会打印
> 「建议新增 axe-core 测试」「建议对三个子页跑 axe」** —— 而这两件事早在 2026-11-23/24 就做完了。
> 报告在教人重复劳动，读的人没有理由怀疑它。
>
> 现在改成三档，并逐项绑定判据文件：**A = 在默认链 / B = 有门禁但需单独跑 / C = 仍缺**。
> **维护约定**：改了表里的判据文件，必须同步改这张表。Python 那份清单已改为**从磁盘推导**
> （脚本在不在、接线在不在），删了脚本状态会自己翻回 OPEN —— 它不会再腐烂，但本表仍会。

| 原列项 | 档位 | 判据（文件 · 用例） | 在默认链？ |
|---|---|---|---|
| 屏幕阅读器兼容性 | **A** | `chrome-extension/tests/real-machine/ax-tree-audit.mjs`：AX 树 + 朗读稿（X1–X10） | ✅ `gate:ax` ⊂ `test:all` |
| ARIA 属性 | **A** | 同上：X1 无名 / X3 状态未播报 / X4 同名 / X5 状态未暴露 / X7 无名地标 / X8 名字只来自 placeholder / X10 状态写进名字 | ✅ |
| 焦点管理 | **A** | 同上：X6 焦点顺序（Tab 序 vs 视觉序）、X9 鼠标能点键盘到不了 | ✅ |
| 键盘导航 | **A**（静态判定）<br/>**C**（真实遍历） | X9 = CDP `DOMDebugger.getEventListeners` + 「非原生可交互 + 无 role/tabindex + 无可聚焦后代 + `cursor:pointer`」 | ✅（仅 X9 那部分） |
| 颜色对比度（文字） | **A** + **B** | `chrome-extension/tests/theme-tokens.test.mjs` 6 条（含 0.85 透明度的合成色）；axe-core 运行时（`axe-audit.mjs`，规则 `color-contrast`） | 静态 ✅ / axe ❌ 需单独跑 |
| 颜色对比度（非文本） | **B** | `ui-geometry.mjs` 的 `boundaryContrast()`（WCAG 1.4.11，控件边界 ≥3:1）+ `theme-tokens` 开关两态 | ❌ 需单独跑 |

**C 档（仍然缺，写清为什么不是「忘了做」）**：

1. **真实键盘遍历没有自动化。** X9 只判「键盘路径在不在 DOM 里」，不按 Tab 走一遍。
   N111（↑↓ 换项 + change 触发）与 N112（Tab 到 4/4 张卡、Enter 打开编辑器）都是
   **真机一次性探针**验的（`.runtime/radio-probe.mjs`、`.runtime/kbd-cards-probe.mjs`，gitignored）。
   要自动化需引 Playwright `keyboard.press` 逐页断言焦点序列——成本不低，未做。
2. **真扬声器输出 / VoiceOver 转子交互做不成门禁。** AX 树是屏幕阅读器消费的**平台侧镜像**，
   语速、重音、停顿、转子这些不在树里。边界写在
   `collaboration/results/real-machine-runs/AX-SCREENREADER-2026-11-24.md` §6。

**怎么跑**：

```bash
cd chrome-extension
npm run test:all        # 默认链：lint + 单测 + gate:ax（含 X1–X10）
npm run audit:ax        # 同上，另把证据 JSON 写到 collaboration/results/.../evidence/
npm run audit:a11y      # axe-core 运行时（文字对比度在这里）
npm run audit:geometry  # 尺寸 + 非文本对比（1.4.11）+ 尺子自检
```

**历史建议（已落地，保留供对照）**：本节原先贴了三段伪代码
（`a11y: 键盘导航` / `a11y: ARIA 属性` / `a11y: 颜色对比度`），现分别由
X9、X1–X8、axe-core + `theme-tokens` 实现。**实现方式与当初设想不同**：不是 Playwright
`test()`，而是 CDP `Accessibility.getFullAXTree` + 静态 token 规则。原因见
`ax-tree-audit.mjs` 顶部注释——**AX 树才是屏幕阅读器真正消费的东西**，
在 DOM 上断言 `getAttribute('aria-label')` 不等于「念得出来」；反例是
`tests/e2e/test_ui_accessibility.py` 里那 10 个平台 checkbox：静态检查一直绿，
运行时才发现可访问名是空的（N104）。

---

### 2.4 跨浏览器兼容性测试 ⚠️

**优先级**: P2 (低)

**缺失场景**:
- ❌ Chrome 浏览器测试
- ❌ Firefox 浏览器测试
- ❌ Safari 浏览器测试
- ❌ Edge 浏览器测试

**建议配置**:
```javascript
// playwright.config.js
projects: [
  { name: 'chromium', use: { browserName: 'chromium' } },
  { name: 'firefox', use: { browserName: 'firefox' } },
  { name: 'webkit', use: { browserName: 'webkit' } },
]
```

---

### 2.5 视觉回归测试 ⚠️

**优先级**: P1 (中)

**缺失场景**:
- ❌ UI 组件快照测试
- ❌ 响应式布局测试
- ❌ 主题切换测试
- ❌ 动画效果测试

**建议测试用例**:
```javascript
test('视觉回归: Popup 快照', async ({ page }) => {
  await expect(page).toHaveScreenshot('popup-snapshot.png');
});

test('视觉回归: 响应式布局', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 }); // iPhone
  await expect(page).toHaveScreenshot('mobile-layout.png');
});
```

---

### 2.6 端到端 (E2E) 完整流程测试 ⚠️

**优先级**: P0 (高)

**缺失场景**:
- ❌ 完整的 Pack 创建流程
- ❌ 完整的 Pack 编辑流程
- ❌ 完整的 Pack 删除流程
- ❌ 完整的 Pack 导入/导出流程
- ❌ 完整的设置配置流程

**建议测试用例**:
```javascript
test('E2E: 完整 Pack 生命周期', async ({ page }) => {
  // 创建 -> 编辑 -> 执行 -> 删除
});

test('E2E: Pack 导入导出', async ({ page }) => {
  // 导出 Pack -> 导入 Pack -> 验证数据
});
```

---

### 2.7 安全性测试 ⚠️

**优先级**: P0 (高)

**缺失场景**:
- ❌ XSS 攻击防护测试
- ❌ CSRF 防护测试
- ❌ 敏感数据处理测试
- ❌ 权限验证测试

**建议测试用例**:
```javascript
test('安全: XSS 防护', async ({ page }) => {
  // 测试恶意脚本注入防护
});

test('安全: 敏感数据', async ({ page }) => {
  // 验证敏感数据不被泄露到控制台或日志
});
```

---

### 2.8 国际化 (i18n) 测试 ⚠️

**优先级**: P2 (低)

**缺失场景**:
- ❌ 多语言切换测试
- ❌ 文本溢出测试
- ❌ RTL (从右到左) 布局测试

**建议测试用例**:
```javascript
test('i18n: 语言切换', async ({ page }) => {
  // 切换到不同语言,验证 UI 文本
});

test('i18n: RTL 布局', async ({ page }) => {
  // 测试阿拉伯语等 RTL 语言布局
});
```

---

## 三、测试改进优先级

### P0 - 高优先级 (立即实施)

- **错误处理和边界情况测试** - 确保系统稳定性
- **端到端完整流程测试** - 验证用户真实使用场景
- **安全性测试** - 保护用户数据和系统安全

### P1 - 中优先级 (近期实施)

- **性能和负载测试** - 确保系统性能
- ~~**可访问性测试** - 提升用户体验~~ → **已落地（2026-11-24）**：5 项里 3 项闭环、
  2 项部分，明细与判据文件见 §2.3；只剩「真实 Tab 遍历自动化」与「真扬声器输出」两件
- **视觉回归测试** - 保持 UI 一致性（注意：PNG 字节不是布局尺子，布局用 `ui-geometry` 量）

### P2 - 低优先级 (长期规划)

- **跨浏览器兼容性测试** - 扩大用户覆盖
- **国际化测试** - 支持全球用户

---

## 四、测试工具和框架建议

### 4.1 可访问性测试

**现状（2026-11-24）**：不需要额外装 `@axe-core/playwright` / `axe-playwright-js`。
仓里只有 `axe-core@^4.14.1`，由 `chrome-extension/tests/real-machine/axe-audit.mjs`
把 `axe.min.js` **注入真 Chrome 的真扩展页面**（CDP）后跑，四页五状态一起扫。
Playwright 那一套在这里是多余的——真机脚本已经能拿到注入扩展后的页面。
下面的装法是**原始建议**，保留供理解思路。

```bash
npm install -D @axe-core/playwright
```

```javascript
import { injectAxe, checkA11y } from 'axe-playwright-js';

test('a11y 检查', async ({ page }) => {
  await injectAxe(page);
  await checkA11y(page, null, { detailedReport: true });
});
```

### 4.2 视觉回归测试

Playwright 内置支持:
```javascript
await expect(page).toHaveScreenshot('snapshot.png');
```

### 4.3 性能测试

```javascript
test('性能指标', async ({ page }) => {
  const metrics = await page.metrics();
  console.log('JS Heap Size:', metrics.JSHeapUsedSize);
});
```

### 4.4 跨浏览器测试

```javascript
// playwright.config.js
projects: [
  { name: 'chromium', use: { browserName: 'chromium' } },
  { name: 'firefox', use: { browserName: 'firefox' } },
  { name: 'webkit', use: { browserName: 'webkit' } },
]
```

---

## 五、测试覆盖率目标

### 5.1 当前覆盖率

- **功能覆盖**: ~60% (核心功能已覆盖)
- **场景覆盖**: ~40% (缺少错误、性能等场景)
- **浏览器覆盖**: ~33% (仅 Chromium)

### 5.2 目标覆盖率

- **功能覆盖**: 90%+
- **场景覆盖**: 80%+
- **浏览器覆盖**: 100% (Chrome, Firefox, Safari, Edge)

---

## 六、实施计划

### 阶段 1: P0 测试 (立即)

- 添加错误处理测试
- 添加端到端流程测试
- 添加安全性测试

### 阶段 2: P1 测试 (近期)

- 添加性能测试
- 添加可访问性测试
- 添加视觉回归测试

### 阶段 3: P2 测试 (长期)

- 添加跨浏览器测试
- 添加国际化测试

---

## 七、总结

### 当前状态

✅ **已覆盖**: 核心功能、基本 GUI 演示
⚠️ **缺失**: 错误处理、性能、安全、可访问性等

### 改进方向

- **完善错误处理测试** - 提高系统稳定性
- **添加性能测试** - 确保系统性能
- **增强可访问性** - 提升用户体验
- **扩展浏览器覆盖** - 扩大用户群体
- **实施视觉回归** - 保持 UI 一致性

### 下一步行动

立即开始实施 P0 优先级测试:
- 创建错误处理测试文件
- 创建端到端流程测试文件
- 创建安全性测试文件

🎯
