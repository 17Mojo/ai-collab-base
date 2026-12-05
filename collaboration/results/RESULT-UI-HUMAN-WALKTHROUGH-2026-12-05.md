# RESULT-UI-HUMAN-WALKTHROUGH-2026-12-05：扩展 UI 人交互走查

- **状态**: completed
- **任务 ID**: 用户于 2026-12-05 20:27 直接发起「扩展的 UI 界面按人交互方式进行走查」
- **角色**: AGENT_ACCEPT（模拟真人点击、输入、键盘切换与确认框处置）
- **执行时间**: 2026-12-05T20:28+08:00
- **基线 commit**: `dff1e9d`
- **浏览器 host**: Chrome/147 @ `http://127.0.0.1:9223`，pid 70610
- **脚本**: `chrome-extension/tests/real-machine/walkthrough-ui-acceptance.mjs`
- **证据**: `collaboration/results/real-machine-runs/evidence/ui-acceptance-walkthrough/`

## 结论

**31 项交互全部 ok，无 warn / gap。未发现阻断级 UI 缺陷。**

人工看截图后补一条 **P3 观察项**：设置页越界纠偏的状态文案在 DOM 里确实存在，但状态栏位于 `#save-btn` 之后；在 420×900 走查视口的首屏里看不到，用户需要往下滚动才能看到「执行超时已调整为 300 秒（允许 10–300）」。这不影响数据正确性，但属于「提示写了却没进入视野」的体验问题。

## 执行命令

```bash
cd chrome-extension
npm run host:status
npm run audit:ui-acceptance
```

## 验证结果

### 1. 脚本判定

| 页面 | 项目 | 结果 |
|---|---|---|
| popup | P1–P7、K1、M0、M1、M2（首屏、运行入口、Pack 选择、必填校验、刷新、键盘切换、面板收起、多平台/Studio 前置说明） | 10/10 ok |
| settings | S1–S6（首屏、开关即时反馈、越界夹取、保存说明、持久化、恢复开关） | 6/6 ok |
| pack-editor | E1–E4b（列表、键盘进入、必填标红、离开确认取消/确认） | 5/5 ok |
| style-editor | Y1–Y9（列表、预设只读、必填、保存、改名、取消、删除取消/确认、Toast 遮挡） | 9/9 ok |
| **合计** | 31 项 | **31 ok / 0 warn / 0 gap** |

`acceptance-findings.json` 的机器汇总也是 `ok=31`。

### 2. 人工截图复核

| 截图 | 人工观察 |
|---|---|
| `01-popup-initial.png` | 首屏标题、Pack 列表、三个展开入口、状态栏均清楚；无明显遮挡或重叠。底部留白较多，是 420×900 走查视口所致，不能替代 400×600 弹窗判定（后者由 `gate:geometry` 守） |
| `03b-popup-panels.png` | 选中 Pack 红框可见；展开后的 Pack 输入区与多平台面板内容清楚；页面有滚动条，未看到元素互相覆盖 |
| `04-settings-initial.png` / `05-settings-clamped.png` | 超时值从 60 夹到 300 可见；**状态文案未出现在首屏截图内**，与 `#status` 位于保存按钮下方的 DOM 结构一致 |
| `08-packeditor-empty-save.png` | 必填字段红框清楚，底部状态栏列出 Pack ID / Pack 名称两处缺项；未见裁切 |
| `10-styleeditor-preset-readonly.png` | 「查看风格」「预设」「只读说明」清楚，字段显示为禁用语义；未见删除入口 |
| `11-styleeditor-created.png` | 保存 Toast 在右上角可见，未遮住「返回设置」或标题；新风格卡片与预览文字清楚 |

### 3. 安全边界

- 只打开 `chrome-extension://` 页面，未打开任何 AI 站点。
- 「运行 Pack」只走到前端校验分支，未发真实请求。
- `confirm/alert/prompt` 由 harness 接管并记录；破坏性动作只取证。
- 走查结束后恢复了 settings 的开关状态，并清理了临时风格与临时 Pack 数据。

## 关键路径明细

### popup

- P1–P3：首屏加载正常；未选 Pack 时运行入口禁用且说明原因；点选 Pack 后出现输入面板。
- P4：必填留空直接运行被拦住，没有把残句提示词发出去。
- P5：无产出时导出入口不可用，没有假成功。
- P6/P7/K1：刷新后保留选中与输入；键盘 ↑↓ 切换 Pack 后内容与状态一致。
- M0/M1/M2：次要面板默认收起；多平台与 Studio 未满足前置条件时按钮禁用且写明原因。

### settings

- S2：平台开关即时反映，无需先保存。
- S3/S4：输入 999 后夹到 300；保存状态栏明确写出「已调整为 300（允许 10–300）」。
- S5/S6：刷新后持久化正确，验收结束恢复原开关状态。

### pack-editor

- E1/E2：列表与编辑入口可见；卡片内按钮可聚焦。
- E3：空字段保存被拦，应用自己的状态栏给出 2 处缺项，字段标红。
- E4a/E4b：离开确认取消时保留改动；确认后落到 `settings.html`，符合按钮文案。

### style-editor

- Y1/Y2：预设与自定义区分清楚；预设打开后标题为「查看风格」，字段禁用，删除入口不出现。
- Y3–Y5：必填、新建保存、改名保存都给出预期反馈，列表立即更新。
- Y6–Y8：取消丢弃改动；删除二次确认点名条目；确认删除后无残留。
- Y9：Toast 显示期间「返回设置」仍可点击，未被遮挡。

## 风险

- 走查视口是 420×900；它证明的是交互链与可读性，不等同于 400×600 真弹窗几何判定。
- 设置页状态栏在首屏之外。脚本用 DOM 文本判定「说明了纠偏」，但真人视角可能要滚动才看到；建议后续把它纳入 P3 UX 改进或直接把提示放在超时输入框附近。
- 本轮没有测试真实 AI 站点发送；多平台/Studio 只验收了前端前置说明与禁用逻辑。

## 回滚

- 本次走查未改代码、未改门禁，只新增/刷新证据截图与 JSON。
- 若要撤销证据改动，用 `git restore -- collaboration/results/real-machine-runs/evidence/ui-acceptance-walkthrough/` 即可。
- 如采纳 P3 改进，应另开工单并补一条「提示是否在视口内」的判据；不能把本报告的 ok 直接读成该问题不存在。
