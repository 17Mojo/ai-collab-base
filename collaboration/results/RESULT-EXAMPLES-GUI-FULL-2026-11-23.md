# RESULT — 范例一/二/三 全量真机（点按）+ 扩展 GUI 审查 · 2026-11-23

- **状态**: completed

- 日期：2026-11-23 18:16–18:45 GMT+8
- 执行者：WorkBuddy（Agent 模式，用户「使用 playwright/CDP 点按，全量测试范例一二三，核查插件管理页缺陷」授权）
- 执行时 HEAD：`4fcc27f`（N90 一键初始化）
- 范围：活跃白名单 4 站（`yuanbao` / `chatglm` / `yiyan` / `deepseek`）；冷冻三站零触碰，全程无 `ALLOW_FROZEN`
- 主题（本轮新选）：**为什么冬天窗玻璃上会结出冰花？**　受众：城市白领

## 执行命令

```bash
# 环境：后端 127.0.0.1:8000 /health=200；常驻浏览器 host 127.0.0.1:9223（Chrome 147，扩展 npganfoebdcmdjkagnignnkcncaepjfc）
cd chrome-extension && npm run host          # 常驻实例
PRECHECK=1 CANDIDATES=yuanbao,chatglm,yiyan,deepseek node tests/real-machine/l2-platform-auto.mjs

EV=../collaboration/results/real-machine-runs/evidence
# 范例一：4 站串行（每站 8 步，真实点按发送按钮）
for p in yuanbao chatglm yiyan deepseek; do
  PLATFORM=$p TOPIC='为什么冬天窗玻璃上会结出冰花？' LEVEL='城市白领' \
  OUT=$EV/L2-$p-auto-2026-11-23.frost.json SHOT=$EV/L2-$p-auto-2026-11-23.frost.png \
    node tests/real-machine/l2-platform-auto.mjs
done

# 范例二：4 站并发（脚本在 popup 上点「并发注入并共创」）
OUT=$EV/EXAMPLE2-MULTI-2026-11-23.frost.json \
TOPIC='为什么冬天窗玻璃上会结出冰花？请用一段话解释成因，并说明它和普通"空气变干净"的区别。' \
PLATFORM_IDS='yuanbao,chatglm,yiyan,deepseek' node tests/real-machine/multi-platform-e2e.mjs

# 范例三：ACK 链（见 RESULT-EXAMPLE3-ACK-E2E-005.md）

# GUI 审查：四个界面页，只读加载 + 控制台收集 + 截图 + DOM 事实
node .runtime/ui-audit.mjs          # popup / settings / pack-editor / style-editor
node .runtime/click-settings.mjs    # 点开关→保存→重载→复原；越界值
node .runtime/click-popup.mjs       # 点 Pack→输入面板→按钮门控（不点会真发送的按钮）
```

## 验证结果

### 1 · 预检（4/4）

| 站 | composerVisible | 登录判定 | 账号信号 |
|---|---|---|---|
| yuanbao | ✅ | logged-in | 17Mojo |
| chatglm | ✅ | logged-in | ⚠️ 无账号信号（`accountUnverified`，与历轮一致） |
| yiyan | ✅ | logged-in | 17mojo |
| deepseek | ✅ | logged-in | 有头像 |

证据：`evidence/L2-precheck-2026-11-23.chatglm-deepseek-yiyan-yuanbao.json`

### 2 · 范例一 = PASS（4/4，D3 保持）

| 站 | status | 步 | button 发送 | matchesExpected | 八段非空 | final_content |
|---|---|---|---|---|---|---|
| yuanbao | completed | 8/8 | 7/7 | true | ✅ | 640 字 |
| chatglm | completed | 8/8 | 7/7 | true | ✅ | 741 字 |
| yiyan | completed | 8/8 | 7/7 | true | ✅ | 650 字 |
| deepseek | completed | 8/8 | 7/7 | true | ✅ | 554 字 |

`sendPath.path=button`、`clicked=true`、`belongsToThisRun=true` 四站皆然 —— 是**真实点按**而非回车兜底。
八段（topic_info / hook_statement / explanation_text / use_cases / boundary_notes / takeaway_content / visual_content / final_content）四站全非空。
四份回执 `input.topic` 均为本轮新主题，无旧主题残留。

### 3 · 范例二 = PASS（D3 保持）

| 指标 | 实测 |
|---|---|
| `ui_click` | **true**（脚本真的点了 popup 的「并发注入并共创」） |
| `realResponseCount` / `failedPlatformCount` | **4 / 0** |
| `duration` | 30 276 ms |
| `consensus.mode` / `sources` / 长度 | **real_chrome** / 4 / 8 308 字 |
| `soulInjection.mode` / 增量 | `fallback`（设计默认）/ **+55 字** |
| `finalOutput == personalized_content` | **true** |
| `problems` | `[]` |

证据：`evidence/EXAMPLE2-MULTI-2026-11-23.frost.json`

### 4 · 范例三 = PASS

`register → dispatch → ack → testing → receipt(completed_count=1) → 终态审计`：
**audited=23 / consistent=23 / mismatch=0 / unparseable=0**。
详见 `RESULT-EXAMPLE3-ACK-E2E-005.md`（含我这次走错顺序的一次校正记录）。

### 5 · GUI 审查：4 页，0 控制台错误

四个界面页（popup / settings / pack-editor / style-editor）加载均无 console error、无 pageerror、
无重复 id、无死链、无横向溢出。点按链路（选 Pack → 输入面板出现 → 按钮门控、
开关 → 保存 → 重载 → 保持）全部按预期工作。

**但查出 6 个缺陷，1 个已修：**

| 编号 | 严重度 | 缺陷 | 证据 |
|---|---|---|---|
| **N91** | **P1 已修** | 设置页 `.toggle slider` 选择器少一个点（元素选择器匹配不到 `<span class="slider">`）⇒ 11 个开关宽 **0px** 全不可见 | 修复前实测 `sliderW=0 / position=static / deadRule=1`；修复后 **40×20、绿色/灰色可见**，点按→保存→重载→状态保持 |
| N92 | P2 | 9 个平台开关 + 2 个日志开关**无任何消费方**：`settingsHandler.isPlatformEnabled` 只有定义与导出、零调用；`logging.enabled/verbose` 全仓零引用 ⇒ 纯装饰 | `grep -rn "isPlatformEnabled"` 仅 `settings-handler.js:72,94` |
| N93 | P2 | Pack 编辑器「导出选中」名不副实：`getSelectedPackIds()` 注释自认「目前实现：返回所有自定义 Pack」，且列表**没有任何选择控件** ⇒ 实际是「导出全部自定义」 | `pack-editor.js:392-395`；页面无 checkbox |
| N94 | P2 | popup 的 Pack 项**不可键盘聚焦**（`tabIndex=-1`、无 `role`），`.pack-item:focus-visible` 是永不适用的死样式；且**无持久选中态**（点后 `selectedClassApplied=0`），只有底部状态行一句话提示 | `click-popup` 实测；`selectPack()` 只设变量不加 class |
| N95 | P2 | 设置页数值**无校验**：`执行超时` 声明 `max=300`，实际填 999 直接保存并持久化（executor 会按 999×1000ms 等） | 实测 `timeoutAfter="999"` |
| N96 | P3 | popup 直接显示 Pack 的**原始字段 key**（`topic`、`target_audience_level`），label 与 placeholder 重复，无显示名映射层 | `popup-380.png` |
| N97 | P3 | 「刷新 Pack 列表」（`.btn`，`#e94560`，padding 12）与「运行/并发/生成」（`.btn-primary`，同色，padding 10）视觉几乎一致；只有「导入」是深色 `.btn-secondary` ⇒ 低频操作与主操作同权重，且「运行 Pack」被刷新/导入挤到列表之外 | `popup-380.png` + `popup.html:83/157/108` |

### 6 · 三条「看着像缺陷、其实不是」（避免下一个人重复考古）

1. **popup 右侧大片空白**：我把 popup 当 tab 打开（1440px 宽），真实弹窗约 360–380px。
2. **设置页 checkbox `visible=false`**：iOS 风格开关的 `input{opacity:0;width:0}` 是刻意隐藏，本体由 `.slider` 呈现 —— 但正是这条「本体」规则当时是死的（N91）。
3. **范例二 `soulInjection.mode=fallback`**：`DEFAULT_INTEGRATION_MODES["soul_injection"]=FALLBACK` 是设计默认；REAL 需 `SOUL_ENGINE_AVAILABLE=true` + `SOUL_AI_SERVICE_URL`。

### 7 · 环境侧一条待查观察（未定性）

常驻 host（pid 15200）在扩展测试跑完后自行退出（exit 0），时间点在我重载扩展之后。
**受控复现否定了因果**：重载 host 后执行 `chrome.runtime.reload()`，2.5s 后 `/json/version` 仍 **200**。
因此「重载扩展会杀 host」不成立；退出原因未定，未登记为缺陷。已采集证据均在退出前完成。

## 风险

- 本轮只跑活跃 4 站；`kimi` / `stepfun` / `longcat` 仍冷冻，其适配器与 DOM 契约**本轮零验证**，不能据本报告断言三站可用。
- 范例二的共识长度受单站输出波动影响很大（同主题历史 9255 → 2219），本轮 8308 属正常区间，**不可用长度做跨轮次回归判据**，判据应看 `realResponseCount` / `mode` / `problems`。
- N91 改动仅一行 CSS + dist 重建，扩展测试 862/862 通过；但**GUI 层面无自动化回归**——这类选择器写错只能靠人工/本类审查发现，建议后续把「关键控件可见性」纳入 e2e（见 N94 同类）。
- N92 修复涉及产品决策（开关是否该真的阻断发送），本轮**未动**。当前状态是「看得见、点得动、不生效」，比修复前更危险（修复前是看不见也点不到）。
- chatglm 仍无账号信号，登录判定降级为 `accountUnverified`；本轮 composer 可见、8 步跑通，但这不等于凭证长期有效。

## 回滚

- N91：`git revert <commit>` 即可；或手工把 `chrome-extension/public/settings.html` 中 `.toggle .slider` 改回 `.toggle slider`，再 `node build.js`。
- 运行时证据（回执/截图）不受影响，存于 `collaboration/results/real-machine-runs/evidence/*.frost.*`。
- 设置页若被点按改过：本轮回环已复原（`restored=true`）；如需强制复位，清 `chrome.storage.sync` 的 `promptPackSettings` 键即回默认。
- 范例三任务如需撤销：`python3 -m ai_collab.cli tasks update --task-id TASK-EXAMPLE3-ACK-E2E-005 --status cancelled --apply`。
