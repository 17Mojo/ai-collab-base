# 交付：对外文档平台清单同步 + 流程约束（2026-11-29）

## 缘起

连续两轮增删源（11-28 加 Duck.ai/删 Gemini、11-29 删 Claude.ai + Gemini 替换 ChatGPT）后，disk-truth 核查发现任务全完成、台账 open 只有两条裁定待验（N231/N232），无本地可推进项。进一步扫描发现**唯一真实缺口**：三份对外用户文档仍列着已删除的 ChatGPT/Claude 源。

用户裁定：修，并把同步纳入流程（不是只改文档）。

## 改动（4 份文档，零代码改动）

| 文件 | 改动 |
|---|---|
| `README.md:37` | 中文特性表：ChatGPT、Claude → Gemini、Duck.ai、DeepSeek；10+ → 10 个平台；指向唯一事实源 `tests/platforms.mjs` |
| `README.md:307` | 英文 Key Features 对称修正 |
| `collaboration/guides/USAGE_SCENARIOS_GUIDE.md:17` | 多平台支持行对称修正 |
| `docs/EXTERNAL_USER_ONBOARDING.md:36-39` | 「适配网站」域名清单：删 `chatgpt.com`/`chat.openai.com`/`claude.ai`，加 `duck.ai`/`studio.stepfun.com`（补齐到 adapter 层 10 个） |
| `docs/EXTERNAL_USER_ONBOARDING.md:181,192` | 历史验证叙述里 ChatGPT/Claude 处加时间锚「2026-11-29 已移除，保留此句只为解释旧版本」——不重写历史事实，只消除"清单已删、叙述仍列"的自相矛盾 |
| `CLAUDE.md:64+` | 新增「平台清单变更同步规则」：今后增删源必须同步上述 3 份对外文档，数量以 `tests/platforms.mjs` 为准，设置页可少 stepfun 一个 |

## 为什么这是真实缺口而非制造工作

- 文档是**对外门面**（README 中英、外部用户入门手册），明确列出域名；用户照着找 `chatgpt.com`/`claude.ai` 开关会找不到——事实错误。
- 但历史上这三份文档**从未随平台增删同步**（最后提交都是几个月前的功能改动）。所以本轮修它等于开先例，故先向用户澄清并由用户裁定，而非擅自扩大战果。
- 改动只碰 Markdown，不碰代码/门禁。

## 验证与印章

- 源码印章 `aeddc30db036ee28`（54 文件）**未变**——本次只改 Markdown，`sourceDigest` 只盖 `public/ + src/ + manifest.json`。`audit:interaction:status` 实测 FRESH。据此 interaction gate 无需重跑（与上一轮"只改非印章文件不需重跑"同型判断，有硬依据非偷懒）。
- 文档清单与 `tests/platforms.mjs` 10 个平台一致；无「ChatGPT/Claude 作为当前支持」残留（唯一残留是明确标注的历史时间锚）。

## 提交

本次 4 份文档改动单独提交。commit 级结论：文档改动不影响源码印章与代码门禁，提交后核对印章仍 FRESH 即可。

## 诚实口径

- N231（duck.ai 回复侧 84f2）、N232（Gemini 站点可用性）仍 open，均是用户裁定"先接骨架、标注待验"，站点侧待验，本交付不触及。
- 项目边界：植物图鉴 V6 / LLM Wiki 与本项目无关。
