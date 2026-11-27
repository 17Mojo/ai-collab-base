# 四页操作链枚举与串联工作链（2026-11-27）

## 0. 口径

- 对象：`popup` / `settings` / `pack-editor` / `style-editor`
- 依据：当前 `chrome-extension/dist` 的实际 DOM 与事件绑定
- 记号：
  - `[按钮]`
  - `(输入框)`
  - `{选择/勾选}`
  - `→` 同页顺序
  - `⇒` 跨页/新 tab
  - `○` 观察状态或回执
- 本文只做操作链梳理，不改代码、不改数据。

---

## 1. 节点清单（先把“可操作节点”枚举全）

### 1.1 popup

**Pack 区**

- `[↻ 刷新]`
- `[📥 导入 / 管理]`
- `{Pack 单选卡}`（每张卡一个原生 radio，点整张卡选中）
- `(Pack 输入字段)`（字段由 Pack 的 `input_fields` 决定，常见为“主题/问题”等）
- `[运行 Pack]`

**产出区**

- `{产出折叠块}`（每个 output 字段一个 details）
- `[复制]`（每个产出字段一个）
- `[导出 JSON]`

**多平台共创区**

- `[多平台共创 展开/收起]`
- `{平台勾选}`（按平台注册表动态生成）
- `[打开]`（每个平台行一个，打开对应站点）
- `(多平台主题)`
- `[并发注入并共创]`

**Studio 区**

- `[Studio 产物生成 展开/收起]`
- `{Audio / Video / Slides / Infographic / Mindmap / Flashcards / Briefing}` 七个勾选
- `(生成主题焦点)`
- `[生成 Studio 产物]`

**状态**

- `○` 底部状态栏 / Studio 状态 / 多平台状态

### 1.2 settings

**平台启用**

- `{Claude.ai}`
- `{ChatGPT}`
- `{Gemini}`
- `{Kimi (月之暗面)}`
- `{千问 (阿里云)}`
- `{ChatGLM (智谱AI)}`
- `{LongCat AI}`
- `{腾讯元宝}`
- `{文心一言}`
- `{DeepSeek}`

**执行设置**

- `(执行超时 / timeout)`
- `(重试次数 / retries)`
- `(重试延迟 / retry-delay)`
- `[保存设置]`

**管理入口**

- `[打开]`（打开风格编辑器）
- `[打开]`（打开 Pack 编辑器）

**执行历史**

- `[导出]`（每行一个）
- `[全部导出]`
- `[清空执行历史]`（两段式：第一次进入确认态，第二次真清）
- `[取消]`（确认态出现）

**数据维护**

- `[清理重复条目]`（两段式）
- `[取消]`（确认态出现）

### 1.3 pack-editor

**页头**

- `[← 返回]`（实际去 settings；有未保存修改时先 confirm）

**列表**

- `[🔄 刷新]`
- `[+ 新建]`
- `{Pack 勾选}`（仅自定义 Pack；默认 Pack 禁用）
- `[编辑]`
- `[删除]`（仅自定义 Pack）

**编辑表单**

- `(Pack ID)`（必填，小写字母/数字/连字符）
- `(Pack 名称)`（必填）
- `(描述)`
- `{类别}`：生产力 / 创意 / 分析 / 商业 / 教育 / 自定义
- `[+ 添加步骤]`
- 每个步骤：
  - `(步骤 ID)`
  - `(步骤名称)`
  - `{步骤类型}`：本地处理 / AI 分析 / AI 生成 / 交叉验证 / 智能融合
  - `(输出字段)`
  - `[+ 添加分支]`
  - `{条件类型}`：正则匹配 / 包含文本 / 完全相等 / 字段存在 / 数值阈值
  - `{目标步骤}`
  - `(匹配值)`（按条件类型出现）
  - `{取反}`
  - `(正则模式)` / `(标志)` / `(测试文本)` / `[测试]`（正则分支）
  - `{下一跳}`
  - `{错误跳转}`
  - `[删除步骤]`
- `{显示原始 JSON}`
- `(Workflow JSON)`（勾选后出现）
- `[保存]`
- `[取消]`
- `[删除]`（编辑已有自定义 Pack 时出现）

**导入/导出**

- `[📤 导出全部]`
- `[📤 导出选中]`
- `[📥 导入 Pack]`
- `{文件选择}`（隐藏 file input）
- `{合并 / 覆盖}`（导入后出现）
- `[确认导入]`

### 1.4 style-editor

**列表**

- `{风格卡}`（整卡按钮，点开编辑）
- `[+ 创建新风格]`

**表单**

- `(风格名称)`
- `(显示名称)`
- `(前缀 / 开场白)`
- `(后缀 / 结束语)`
- `(风格基调)`
- `(关键词，逗号分隔)`
- `[保存风格]`
- `[取消]`
- `[删除风格]`（仅自定义风格）
- `[← 返回设置]`

**只读态**

- 预设风格打开后：六个字段 disabled、`[保存风格]` disabled、`[删除风格]` 隐藏、显示只读说明条。

---

## 2. 业务场景操作链（节点顺序）

### S0 首次安装 / 默认 Pack 可用

1. 浏览器加载扩展
2. Service Worker `onInstalled` 播种默认 Pack
3. 点击扩展图标 ⇒ popup
4. popup 拉取 Pack 列表
5. `{Pack 单选卡}` 选中“知识问答”
6. `(Pack 输入字段)` 填写主题
7. `[运行 Pack]`
8. `○` 状态栏 / 产出区
9. `[复制]` 或 `[导出 JSON]`

### S1 日常执行（最短主链）

1. 打开目标 AI 站点（业务前置）
2. 点击扩展图标 ⇒ popup
3. `{Pack 单选卡}` 选中目标 Pack
4. `(Pack 输入字段)` 按模板填写
5. `[运行 Pack]`
6. `○` 底部状态
7. `○` 产出区出现
8. `[复制]` 单个字段
9. 或 `[导出 JSON]`

### S2 从 popup 新建 Pack（跨三页）

1. 点击扩展图标 ⇒ popup
2. `[📥 导入 / 管理]` ⇒ pack-editor（popup 失焦关闭）
3. `[+ 新建]`
4. `(Pack ID)`
5. `(Pack 名称)`
6. `(描述)`（可选）
7. `{类别}`
8. `(步骤 ID)` / `(步骤名称)` / `{步骤类型}` / `(输出字段)`
9. `[+ 添加步骤]`（可选）
10. 新步骤重复第 8 步
11. `[+ 添加分支]`（可选）
12. `{条件类型}` → `{目标步骤}` → `(匹配值/正则)` → `[测试]`
13. `{显示原始 JSON}`（可选）
14. `(Workflow JSON)`（可选）
15. `[保存]`
16. `○` 状态栏“保存成功!，已加载 N 个 Pack”
17. `[← 返回]`（若有未保存修改先 confirm）⇒ settings（注意：不是回 popup）
18. 关闭 settings，重新点击扩展图标 ⇒ popup
19. `{Pack 单选卡}` 选中新 Pack
20. `(Pack 输入字段)` 填写
21. `[运行 Pack]`

### S3 编辑已有 Pack

1. 从 popup 或 settings 进入 pack-editor
2. 在 Pack 卡上 `[编辑]`
3. `○` 表单展开，Pack ID 变为 disabled
4. 修改 `(Pack 名称)` / `(描述)` / `{类别}`
5. 修改步骤字段，或 `[+ 添加步骤]`
6. `[保存]` 或 `[取消]`；若直接点 `[← 返回]` 且有未保存修改，会先 confirm
7. 若要删除：`[删除]` → 浏览器 confirm → `○` 删除回执

### S4 导入 Pack

1. 进入 pack-editor
2. `[📥 导入 Pack]`
3. `{文件选择}` 选择 `.json`
4. `○` 导入选项出现
5. `{合并 / 覆盖}`
6. `[确认导入]`
7. `○` 状态栏回执
8. 列表出现新 Pack
9. 可 `[编辑]` 或回 popup 运行

### S5 导出 Pack

1. 进入 pack-editor
2. `{Pack 勾选}` 勾选自定义 Pack（默认 Pack 不可选）
3. `[📤 导出选中]`
4. 或 `[📤 导出全部]`
5. `○` 浏览器下载 JSON

### S6 配置平台与执行参数

1. 浏览器扩展选项 ⇒ settings
2. `{平台开关}` 按需开关 10 个平台
3. `(执行超时)`
4. `(重试次数)`
5. `(重试延迟)`
6. `[保存设置]`
7. `○` 状态栏“✅ 设置已保存”

### S7 创建 / 编辑 / 删除风格

1. settings → `[打开]` 风格编辑器 ⇒ style-editor
2. `{风格卡}` 点预设（可选）→ `○` 只读态
3. `[+ 创建新风格]`
4. `(风格名称)`
5. `(显示名称)`
6. `(前缀)`
7. `(后缀)`
8. `(风格基调)`
9. `(关键词)`
10. `○` 实时预览“前缀 + 原问题 + 后缀”
11. `[保存风格]`
12. `○` toast：成功 / `Failed to fetch`
13. 编辑自定义：`{风格卡}` → 改字段 → `[保存风格]`
14. 删除自定义：`{风格卡}` → `[删除风格]` → confirm
15. `[← 返回设置]`（若有未保存修改先 confirm）⇒ settings

### S8 执行历史与数据维护

1. 打开 settings
2. `○` 执行历史列表加载
3. `[导出]` 单条，或 `[全部导出]`
4. 清空：`[清空执行历史]` → `○` 进入确认态 → `[确认清空 N 条]` 或 `[取消]`
5. 数据维护：`[清理重复条目]` → `○` 进入确认态 → 再点确认 或 `[取消]`

### S9 多平台共创

1. 打开 popup
2. `[多平台共创 展开]`
3. `{平台勾选}` 至少一个
4. `(多平台主题)`
5. `[并发注入并共创]`
6. `○` 状态 / `#multi-platform-result`

### S10 Studio 七种产物

1. 打开 popup
2. `[Studio 产物生成 展开]`
3. `{Audio / Video / Slides / Infographic / Mindmap / Flashcards / Briefing}` 至少一个
4. `(生成主题焦点)`（可选）
5. `[生成 Studio 产物]`
6. `○` Studio 状态

### 2.11 关键失败分支（同样属于实际操作链）

| 链 | 触发条件 | 实际反馈 |
|---|---|---|
| S1 | 必填输入为空时点 `[运行 Pack]` | 状态栏“请填写必填输入：…”；不执行 |
| S2 | Pack ID 为空 / 含大写或非法字符 | 表单校验拦截，字段标红，状态栏说明 |
| S2 | Pack 名称为空 | 表单校验拦截 |
| S3 | 有未保存修改时点 `[← 返回]` | 浏览器 confirm；取消则留在编辑器 |
| S4 | 导入文件畸形 / 缺字段 | 状态栏“导入失败: …” |
| S6 | 执行超时/重试参数超范围 | 状态栏“未保存：…”并聚焦首个错误字段 |
| S7 | 后端 `127.0.0.1:8000` 不可达 | toast `Failed to fetch`；列表为空时显示“无法连接后端服务” |
| S8 | 清空历史/清理重复第一次点击 | 只进入确认态，不立即删除；可 `[取消]` |

---

## 3. 从操作链归纳出的“工作链”

### W1 最短工作链（日常）

**popup 单页闭环**

`点击图标 → 选 Pack → 填输入 → 运行 → 看产出 → 复制/导出`

- 页面数：1
- 适合：已有 Pack、已有配置、只想快速出结果
- 当前体验：最短，前提是用户知道要先开目标 AI 站点

### W2 自定义内容生产链（主工作链）

**settings → pack-editor → popup → settings（历史）**

1. settings：配置平台/执行参数
2. pack-editor：新建或导入 Pack
3. popup：选 Pack、填业务输入、运行
4. popup：复制/导出产出
5. settings：查看执行历史、导出、清理

这是四页里最完整的一条业务闭环。

### W3 风格个性化链

**settings → style-editor → 后端 → settings**

- style-editor 的产物是后端风格数据，不是 popup 的 Pack 列表。
- 当前 popup 没有“选择风格”的控件；Pack 运行链路不会自动把新建风格带进去。
- 所以这条链目前是**数据链**，还不是**UI 闭环链**。

### W4 团队协作链

**pack-editor 导出 → 另一个环境 pack-editor 导入 → popup 运行**

- 导出：勾选自定义 Pack → 导出选中/全部
- 导入：选 JSON → 合并/覆盖 → 确认
- 运行：popup 选中 Pack → 填输入 → 运行

### W5 运维治理链

**settings → 执行历史 / 数据维护**

- 导出历史
- 清空历史（两段确认）
- 清理重复 Pack（两段确认）

---

## 4. 四页串联的实际结构

### 4.1 实际页面跳转

```text
浏览器扩展图标
  └─ popup
       └─ [导入 / 管理] → pack-editor
                              └─ [← 返回] → settings

浏览器扩展选项
  └─ settings
       ├─ [打开] → pack-editor
       └─ [打开] → style-editor
                      └─ [← 返回设置] → settings
```

### 4.2 实际链上的四个断点

| 断点 | 现象 | 用户感受 |
|---|---|---|
| **B1 settings 入口断裂** | popup 没有设置按钮，settings 只从浏览器扩展选项进入 | “设置在哪？” |
| **B2 popup 上下文断裂** | 点“导入 / 管理”后 popup 关闭，pack-editor 是新 tab | “我刚才的弹窗呢？” |
| **B3 返回目标不一致** | pack-editor 的“← 返回”总是去 settings，即使从 popup 进来 | “为什么回到设置页？” |
| **B4 编辑器不复用 tab** | 每次“打开”都 `chrome.tabs.create` | “怎么开了两个编辑器？” |

### 4.3 实际链 vs 理想链

| 场景 | 实际链 | 理想链 |
|---|---|---|
| 改配置 | 浏览器菜单 → settings | popup 齿轮 → settings |
| 从 popup 管理 Pack | popup → pack-editor → settings | popup → pack-editor → 回 popup/关闭 |
| 从 settings 管理 Pack | settings → pack-editor → settings | 保持，但复用已有 editor tab |
| 用新 Pack | 关 settings → 重开 popup | pack-editor 保存后直接提示“去运行” |
| 用新风格 | style-editor 保存 → 后端 | popup 选择风格 → 运行 Pack |

---

## 4.4 六个应用范例 × 四页：谁在链上，谁不在

> 先回答：**上一轮的四页操作链没有把六个范例逐条串进去。**
> 四页只覆盖“Pack 型内容生产”的 UI 面；六个范例里有一半以上主入口在 CLI/后端/Hook，不在四页里。

| 范例 | 业务主链 | 四页覆盖 | 结论 |
|---|---|---|---|
| **范例一：小红书美妆测评** | settings 开平台 → pack-editor 导入/新建 Pack → popup 选 Pack、填字段、运行 → 产出复制/导出 | **基本完整**（settings + pack-editor + popup） | 四页能串；但文档写“Popup 导入”，当前 UI 实际要经 pack-editor 的 `[📥 导入 Pack]` |
| **范例二：多平台共创 + 共识 + 风格注入** | settings 开平台 → popup 展开多平台 → 勾平台、填主题 → 并发执行 → 后端共识/风格 | **部分覆盖**（settings + popup） | 内置 `dongyuhui` 风格不经过 style-editor；style-editor 只在自定义风格时相关 |
| **范例三：多 Agent ACK 协作** | `orchestration detect/status` → 派发 → `tasks update --status testing` → `ack` → watchdog/一致性审计 | **不在四页内** | 纯 CLI + 状态机，四页没有入口 |
| **范例四：NotebookLM 深度研究** | `notebooklm_cli.deep_research()` / `nlm` CLI → 源清单 → 多源聚合 → 知识图谱 | **不在四页内** | 与 popup Studio 是近邻但不同链；Studio 是产物生成，不是 deep research |
| **范例五：Hook 会话保护** | `codex hooks --action install/status` → 四个 Hook 事件 | **不在四页内** | 全局 `~/.claude/settings.json` + CLI，settings 页不管理 Hook |
| **范例六：Pack 版本/兼容性** | `pack validate/rate/check-compat/version/publish`；pack-editor 只做导入/导出 | **部分覆盖**（pack-editor 的导入/导出） | 版本、评分、兼容性、发布仍是 CLI；UI 没有对应节点 |

### 覆盖结论

- **完整落在四页：1 个**（范例一）
- **部分落在四页：2 个**（范例二、范例六）
- **不在四页：3 个**（范例三、范例四、范例五）

所以“六个范例”不能直接当成“六条四页 UI 链”。它们是同一项目的六种应用形态，四页只是其中“Pack 内容生产”的前台。

### 如果目标是把六个范例都串进四页，缺的入口

| 范例 | 需要补的 UI 节点 | 放置位置 |
|---|---|---|
| 范例三 | 协作任务列表、状态、ACK 补票、看门狗结果 | 新增页面，或 settings 增加“协作”区 |
| 范例四 | deep research 发起、notebook 选择、源清单、导入状态 | 新增页面，或 popup 增加“研究”入口 |
| 范例五 | Hook 安装状态、四项 ON/OFF、安装/复核按钮 | settings 增加“Hook”区 |
| 范例六 | 版本号、兼容性检查、评分、发布 | pack-editor 增加“版本/兼容性”面板 |

---

## 5. 结论：四页应该怎么串

### 5.1 业务上应按“生命周期”串，而不是按“页面”串

推荐的主工作链：

```text
配置 → 资产 → 执行 → 反馈 → 治理
settings → pack-editor/style-editor → popup → popup → settings
```

- **settings**：配置平台、执行参数、查看历史
- **pack-editor**：生产/维护 Pack 资产
- **style-editor**：生产风格资产
- **popup**：消费资产、执行任务、拿结果

### 5.2 交互上应补三条边

1. **popup → settings**：加设置入口（`chrome.runtime.openOptionsPage()`）
2. **pack-editor → 来源页**：带 `from=popup|settings`，返回目标与文案一致
3. **pack-editor/style-editor → 复用 tab**：先 `chrome.tabs.query`，有则聚焦，无则新建

### 5.3 最小可行改造顺序

| 优先级 | 改造 | 收益 |
|---|---|---|
| P0 | popup 增加设置入口 | settings 从“隐藏页”变成可达 |
| P0 | pack-editor 返回按来源分流 | 消除“返回错页” |
| P1 | 编辑器 tab 复用 | 避免多份编辑器 |
| P1 | Pack 保存后广播/刷新 popup | 闭环反馈 |
| P1 | style-editor 后端失败前置空态 | 避免白填一遍 |
| P2 | popup 增加风格选择 | 把风格从数据链接进 UI 链 |

---

## 6. 证据锚点

- 页面入口声明：`chrome-extension/dist/manifest.json:106-117`
- popup 打开 pack-editor：`chrome-extension/dist/popup.js:1008-1012`
- settings 打开 pack-editor / style-editor：`chrome-extension/dist/settings.js:720-731`
- settings 保存设置：`chrome-extension/dist/settings.js:108-113`
- pack-editor 返回 settings：`chrome-extension/dist/pack-editor.js:653-657`
- pack-editor 新建/保存/删除：`chrome-extension/dist/pack-editor.js:271-288`、`350-440`、`713-715`
- style-editor 返回设置：`chrome-extension/dist/style-editor.js:427-431`
- style-editor 保存/删除/API：`chrome-extension/dist/style-editor.js:6`、`317-395`
- 执行历史两段确认：`chrome-extension/dist/settings.js:641-645`、`679-690`
- 重复清理两段确认：`chrome-extension/dist/settings.js:211-275`、`703-707`
