# 真人真机全量走查回执（2026-11-27）

> **本轮之后已扩写（2026-11-27 晚）**：同一脚本加了 Phase 0 的 8 条断言，
> 现在跑出来是 **36/36 PASS · 62 步 · 10 张截图**，数字见本文 §1 的表格下方备注。
> 本文正文描述的是**扩写前**那次 28 断言运行，保留原样不改 —— 它记录的
> 「改造前四页能点」这件事仍然是事实，只是不再是脚本的当前形态。
> Phase 0 的结论与证据看 `RESULT-P0-NAV-2026-11-27.md`。

## 0. 一句话结论

**PASS：28/28 断言通过，4/4 页面均有真实点击与输入记录，11 张截图与结构化日志已落证。**

这不是 `464b6f9` 那种「枚举元素 → 比基线」的走查，而是 Playwright 驱动真实浏览器、真实扩展页面上的点按、填写、勾选、确认、保存与删除。

---

## 1. 运行条件

| 项 | 值 |
|---|---|
| 脚本 | `chrome-extension/tests/real-machine/human-walkthrough.mjs` |
| 运行 ID | `2026-11-27T10-34-50-624Z` |
| 扩展 ID | `npganfoebdcmdjkagnignnkcncaepjfc` |
| 浏览器 | Chromium persistent context（有头，1280×900） |
| 扩展加载 | `--load-extension=<repo>/chrome-extension/dist` + `--disable-extensions-except` |
| Profile | `chrome-extension/tests/real-machine/.runtime/human-walk-profile`（独立，不碰 18800 日常登录态） |
| 证据目录 | `collaboration/results/real-machine-runs/evidence/human-walkthrough-2026-11-27/` |
| 结构化日志 | `walkthrough.json` |
| 最终状态 | `PASS` / `failure=null` |
| 断言 | 28 total / 28 passed / 0 failed |
| 日志步骤 | 48 |
| 截图 | 11 |
| page error | 0 |
| request failed | 2（均为风格编辑器访问 `127.0.0.1:8000`，`net::ERR_CONNECTION_REFUSED`） |
| 确认弹窗 | 1（Pack 删除确认，已真实接受） |

---

## 2. 四页真实操作矩阵

| 页面 | 真点 | 真填 | 观察到的真实反应 |
|---|---|---|---|
| popup | Pack 卡 label；多平台展开按钮；平台 checkbox；Studio 展开按钮；7 个 Studio checkbox | Pack 输入；多平台主题；Studio 焦点 | radio 变 checked；输入面板出现；按钮从 disabled 变 enabled；取消全选后按钮 disabled 且 hint 显示「请先勾选至少一种产物类型」 |
| settings | DeepSeek 可见滑块；保存设置；打开 Pack 编辑器；打开风格编辑器 | 执行超时 60 → 90 | 开关 `true → false`；状态栏 `✅ 设置已保存`；两个编辑器页面经真点导航打开 |
| pack-editor | 新建；添加步骤；显示原始 JSON；保存；删除确认 | Pack ID / 名称 / 描述；第 2 步名称 | 表单从隐藏到展开；步骤 1 → 2；JSON 同步出现步骤名；`保存成功!，已加载 3 个 Pack`；确认删除后 `删除成功!，已加载 2 个 Pack` |
| style-editor | 创建新风格；保存；取消 | 六个字段（名称/显示名/前缀/后缀/基调/关键词） | 表单展开；实时预览 `走查前缀：什么是AI发展趋势。走查后缀`；保存因本地后端不可达，toast `Failed to fetch`，**如实记录，不伪装成功** |

---

## 3. 关键回执摘录

### 3.1 popup

```text
[popup] assert 点击 Pack 卡后单选生效 => PASS checked=true
[popup] assert 多平台面板可展开 => PASS hidden=null
[popup] assert 勾选平台并填主题后按钮可用 => PASS checked=true topic=全量走查：同一主题 disabled=false
[popup] assert Studio 勾选 briefing => PASS checked=true generateBtn.disabled=false
[popup] assert 取消全选后按钮禁用且给出原因 => PASS disabled=true hint="请先勾选至少一种产物类型"
```

### 3.2 settings

```text
[settings] click #platform-deepseek + .slider => 可见滑块被真点
[settings] assert 平台开关可点击切换 => PASS #platform-deepseek false -> true
[settings] assert 设置保存有可见回执 => PASS status="✅ 设置已保存" timeout=90
[settings] click-navigate #openPackEditorBtn => pack-editor
[settings] click-navigate #openStyleEditorBtn => style-editor
```

### 3.3 pack-editor

```text
[pack-editor] assert 编辑表单初始隐藏 => PASS editorSection.visible=false
[pack-editor] assert 点击新建后表单展开 => PASS editorSection.visible=true
[pack-editor] fill #packId/#packName/#packDescription => packId=walkthrough-probe-693341 name=真人走查 Pack
[pack-editor] assert 添加步骤生效 => PASS 1 -> 2
[pack-editor] assert 原始 JSON 可展开且同步步骤 => PASS visible=true hasStep=true
[pack-editor] assert 保存 Pack 有可见回执 => PASS status="保存成功!，已加载 3 个 Pack"
[pack-editor] dialog confirm => 确定要删除 Pack "walkthrough-probe-693341" 吗？
[pack-editor] assert 确认删除后 Pack 从列表消失 => PASS status="删除成功!，已加载 2 个 Pack"
```

新建的测试 Pack 已通过 UI 确认删除，独立 profile 里未留下残留。

### 3.4 style-editor

```text
[style-editor] skip .style-card-open => 后端风格列表为空，跳过预设只读检查
[style-editor] assert 六个风格字段可填写且前后缀实时预览 => PASS preview="走查前缀：什么是AI发展趋势。走查后缀"
[style-editor] click #saveBtn => 提交风格保存
[style-editor] observe #toast after save => text="Failed to fetch" isError=true
[style-editor] boundary 本地后端 127.0.0.1:8000 => 保存未成功；按真实回执记录，不伪装成功，无残留风格需要清理
```

---

## 4. 截图索引与人工视觉巡检

全部截图在 `collaboration/results/real-machine-runs/evidence/human-walkthrough-2026-11-27/`：

| 文件 | 内容 |
|---|---|
| `01-popup-initial.png` | popup 初始态 |
| `02-popup-multi-platform.png` | 多平台展开、填写、检查后 |
| `03-popup-all-checked.png` | Studio 7 种全勾选 + 焦点输入 |
| `04-settings-initial.png` | 设置页初始 |
| `05-settings-after-save.png` | 保存后：`✅ 设置已保存`、timeout=90、DeepSeek 关闭 |
| `06-pack-editor-initial.png` | Pack 列表、表单隐藏 |
| `07-pack-editor-filled.png` | 新建表单填写、2 个步骤、JSON 展开 |
| `08-pack-editor-after-delete.png` | 删除确认后剩 2 个默认 Pack |
| `09-style-editor-initial.png` | 风格编辑器初始 |
| `11-style-editor-filled.png` | 六字段填写 + 实时预览 + 后端不可达 toast |
| `12-style-editor-after.png` | 取消后状态 |

已人工查看 `03` / `05` / `07` / `08` / `11`：

- `03`：7 个 Studio checkbox 全勾选，焦点值可见，生成按钮可用；
- `05`：DeepSeek 开关为关闭，执行超时为 90，保存回执在底部可见；
- `07`：ID/名称/描述真填，步骤 2 名称为「真人走查步骤」，JSON 内容同步；
- `08`：测试 Pack 不在列表，状态栏 `删除成功!，已加载 2 个 Pack` 与两张默认卡一致；
- `11`：六个字段和实时预览可见，右上角 toast 明示后端不可达。

未发现遮挡、错位或「状态栏说成功但 DOM 不支持」的伪回执。

---

## 5. 失败尝试与修复记录

| 尝试 | 失败点 | 处置 |
|---|---|---|
| 压缩前第一版 | `pack-editor` 的 `#packName` 存在但不可见，`fill` 超时 | 读 `pack-editor.html/js` 确认 `.editor-section` 默认 `display:none`；改为先真点 `#newPackBtn` 再填写 |
| `walkthrough.attempt-pack-radio.json` | 直接点 `.pack-radio` 被 `<span class="pack-name">` 拦截 | 改为真人路径：点击整张 `.pack-option` label，再断言 radio checked |
| `walkthrough.attempt-final-check.json` | 覆盖断言只认 `click/fill/click-navigate`，style-editor 缺显式动作记录；且旧 toast 被误读成保存回执 | 为四页补显式 `click/fill` 记录；保存前等旧 toast 消失，再读保存后的 toast |

三份 JSON 都在同一证据目录，最终 `walkthrough.json` 是 PASS 版本；失败回执未被覆盖删除。

---

## 6. 边界与未做项（诚实口径）

1. **未提交 Studio 生成请求**：本轮只走 UI 交互，不消耗配额；7/7 真机产物由 `studio_live_full.py` 与 registry 另行证明（`slides:1` 已补齐）。
2. **风格预设只读态未测**：本轮后端 `127.0.0.1:8000` 连接被拒绝，风格列表为空，`.style-card-open` 跳过。恢复后端后应补测「点预设 → saveBtn disabled → presetNote 可见 → 取消」。
3. **风格保存/删除闭环未走完**：保存真实失败于 `Failed to fetch`；日志按 `boundary` 记录，不写成成功，也没有需要清理的残留风格。
4. **无产品代码变更**：本轮只改走查脚本与落证文件，未改 popup/settings/pack-editor/style-editor 的生产代码，也未放宽任何门禁。
5. **独立 profile**：设置改动与 Pack 新建/删除只作用于走查 profile，不影响日常扩展数据。

---

## 7. 后续步骤

1. 恢复本地后端 `127.0.0.1:8000` 后重跑本脚本，把风格预设只读、保存、删除三项从 `skip/boundary` 升级为真机 PASS。
2. 若需要纳入版本库，提交：
   - `chrome-extension/tests/real-machine/human-walkthrough.mjs`
   - 本回执
   - `collaboration/results/real-machine-runs/evidence/human-walkthrough-2026-11-27/`
3. 在 `RESULT-STUDIO-FULL-TEST-2026-11-26.md` 的 §12 保留指向本回执的索引，明确「枚举式门禁」与「真人点按输入走查」是两种证据，互不替代。
