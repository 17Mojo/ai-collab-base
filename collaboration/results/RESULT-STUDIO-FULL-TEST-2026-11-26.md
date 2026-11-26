# RESULT — Studio 功能全量实测（2026-11-26）

- **状态**: completed
- **任务**: 对 `/api/notebooklm` 与 Studio 产物生成全链路做一次全量实测，回答「7 种产物到底哪些能用」
- **结论**: **7 种里 1 种有真机端到端证据（audio），4 种 UI 不可达，2 种存在必失败参数组合；另有 1 条假接口仍在 OpenAPI 暴露。** 真机全量受阻于登录态过期。

---

## 0. 一句话结论

真正卡住的不是代码，是**凭据**：`nlm login` 状态 `expired`，7 种产物的真机生成全部依赖它。
在受阻的前提下，我把「不需要登录也能诚实判断」的层全部测了——
62 条命令构造探针、7 个 download 子命令名、availability 分档、台账错误路径、参数构造逻辑 16 条——
并修掉其中**唯一一条会误导用户**的缺陷（N214 错误分档）。

**audio 是真通过的**：今天 13:44 / 13:51 留下了两条真产物（60.4s / 51.4s 的 M4A），
台账 `file_path` 有值、`ignored_options` 为空。这不是我推的，是磁盘上的东西。

## 1. 实测范围与前提

| 项 | 事实 |
|---|---|
| `nlm` CLI | v0.16.6（自报已是最新） |
| 登录态 | **`expired`** — 「未登录（凭据已过期）」，action=`relogin` |
| 后端服务 | 未起（真机 UI 链路本次未走） |
| 产物目录 | `local-backend/data/nlm_artifacts/`，现有 2 条 audio |
| 类型全集 | `CONTENT_TYPE_SPECS` 共 7 种：audio / video / slides / infographic / mindmap / flashcards / briefing |

登录态过期的含义说清：**7 种产物的「提交→轮询→下载」真机链路本次全部跑不了**。
下面所有结论都标注了它是「无需登录可测」还是「需要登录」。

## 2. 尺子：怎么在没登录的情况下测命令合法性

关键发现：`nlm <type> create` 的**参数解析在校验登录之前**。用一个假 notebook_id 探测，
CLI 会给三种可区分的结果：

| CLI 输出 | 含义 | 判定 |
|---|---|---|
| `Could not retrieve notebook sources.` | 选项与取值都被接受，卡在取 notebook | ✅ 命令拼对了 |
| `No such option: --xxx` | 选项名不存在 | ❌ 真缺陷 |
| `Invalid <dim>: 'v'. Must be one of: …` | 取值非法（CLI 会回列真实枚举） | ❌ 真缺陷 |

这条尺子不需要登录、不消耗配额、不碰用户账号，且判定依据是 CLI 自己的话而不是我的猜测。
**先验证尺子能用再批量跑**：手工打了三个探针（合法选项 / 非法选项 / 带空格取值）确认三档信号都出得来，
才写脚本跑 62 条。

## 3. 探针矩阵结果（62 条）

| 组 | 条数 | 结果 |
|---|---|---|
| 7 种类型的 create 枚举取值 | 47 | 45 ✅ · 2 条见下 |
| 7 种类型的 download 子命令名 | 7 | **全部 ✅**（含三个特殊名 `slide-deck` / `mind-map` / `report`） |
| 能力缺口探针（CLI 有、spec 没声明） | 4 | 4 条全部「CLI 接受」→ 记为缺口 N213 |
| 对照组（spec 声明不支持的 --language） | 2 | `No such option` → **符合 spec 声明，不是缺陷** |
| 语言/焦点组合 | 2 | ✅ |

两条需要解释的「非 OK」：

1. `video --style=custom` → `--style custom requires --style-prompt`（**真缺陷 N209**）
2. `briefing --format="Create Your Own"` → `--prompt is required`（**真缺陷 N210**）

其余看起来像问题的都核对过：`mindmap`/`flashcards` 的 `--language` 报 `No such option` 恰好证明
spec 里那两条 `"language": False` 是**对的**——这类「探针报错但行为正确」必须单独确认，否则会误记成缺陷。

**另一个必须记下来的事实**：CLI 的 `--style` **不校验枚举**。
`nlm video create --style sketch_note`（video 并没有这个风格）照样返回 OK。
所以 `CONTENT_TYPE_SPECS` 的白名单是**唯一**的防护层，它漏掉前置条件时没有任何兜底。

## 4. 台账登记（6 条，5 开 1 闭）

| ID | 优先级 | 状态 | 内容 |
|---|---|---|---|
| **N209** | P1 | open | `video --style=custom` 缺 `--style-prompt`，命令必失败且 `ignored` 为空 |
| **N210** | P1 | open | `briefing format="Create Your Own"` 无 focus 时缺 `--prompt`，必失败 |
| **N211** | P1 | open | `/api/generate-studio` 假实现（硬编码 `size_mb` + `status: completed`，下载 501），OpenAPI 暴露、零测试、UAT 文档推荐 |
| **N212** | P2 | open | 4 种类型（infographic/mindmap/flashcards/briefing）UI 与全链路无入口 |
| **N213** | P2 | open | CLI 支持但 spec 未声明的 4 个选项（`--style-prompt` / `--template` / infographic `--style` `--detail`） |
| **N214** | P1 | **closed** | 凭据过期时 generate 报 `cli-failed` 而 availability 报 `expired` → 已修 |

### 4.1 N214 是本次唯一修掉的一条，也是最该修的一条

实测原文（凭据目录丢失时 CLI 的话）：

```
Error: Profile 'default' not found. Run 'nlm login' first.
```

而 `_run` 当时的关键词表是 `("expired", "not logged in", "unauthenticated", "auth")` —— **一条都不命中**，
于是落 `cli-failed`，用户看到的是「nlm 执行失败，详见 raw 输出」。
同一时刻 `describe_availability` 走 `probe_login_state` 正确判 `expired`，提示「请执行 nlm login」。

**根因不是漏了一个词，是同一件事有两份判据**：`notebooklm_cli` 里那份是完整的（含 `run 'nlm login'`），
`nlm_studio._run` 自己复制了一份且抄漏。与 N37（两个门禁对同一状态结论相反）同族。

修法：两张判定表升级为 `notebooklm_cli` 的公共常量，`_run` 直接导入，删掉自己那份；
补 `profile 'default' not found` 兜底（防有人只截前半句）。

## 5. 「7 种都能用吗」的诚实答案

| 类型 | 命令构造 | Download 子命令 | UI 可达 | 真机端到端 |
|---|---|---|---|---|
| audio | ✅ | ✅ | ✅ | **✅ 今天两条真产物** |
| video | ⚠️ custom 缺 prompt（N209） | ✅ | ✅ | ❌ 未测 |
| slides | ✅ | ✅ | ✅ | ❌ 未测 |
| infographic | ✅ | ✅ | **❌ 无入口** | ❌ 未测 |
| mindmap | ✅ | ✅ | **❌ 无入口** | ❌ 未测 |
| flashcards | ✅ | ✅ | **❌ 无入口** | ❌ 未测 |
| briefing | ⚠️ Create Your Own 缺 prompt（N210） | ✅ | **❌ 无入口** | ❌ 未测 |

所以对「全量实测 studio 功能」这个要求的答案是：**这一次没能全量测完，原因是凭据 + 4 种类型无入口；
但把能测的层测透了，并把测不了的部分以及为什么测不了写在这里，不给假通过。**

## 6. 已做的工具改造（让「全量」以后可复跑）

`tests/integration/test_studio_integration.py` 的 live 用例此前**硬编码 `content_type="audio"`**，
其余 6 种从没有过真机信号。现已参数化为 7 种：

```bash
# 默认仍只跑 audio（3 分钟，1 次配额）——不改默认是刻意的
STUDIO_TEST_NOTEBOOK_ID=<id> python3 -m pytest tests/integration/test_studio_integration.py -k live

# 全 7 种（约 15–25 分钟，7 次配额）
STUDIO_TEST_NOTEBOOK_ID=<id> STUDIO_TEST_TYPES=all python3 -m pytest tests/integration/test_studio_integration.py -k live

# 挑着跑
STUDIO_TEST_NOTEBOOK_ID=<id> STUDIO_TEST_TYPES=mindmap,flashcards python3 -m pytest tests/integration/test_studio_integration.py -k live
```

每种类型带自己的参数与最小字节数（json 产物比音视频小两个数量级，统一阈值会造成假判据），
并断言 `ignored_options` 字段必须存在——生成侧说不清的丢弃项要在回执里点名（N169 同族）。

## 7. 执行命令

```bash
# —— 前提探测
python3 -c "from app.core import nlm_studio; print(nlm_studio.describe_availability())"   # -> expired
which nlm && nlm --version                                                                # -> 0.16.6

# —— 参数构造逻辑（16 条，不需要 CLI）
python3 -c "from app.core.nlm_studio import _build_create_args; print(_build_create_args('NB','video',style='custom'))"

# —— 62 条命令构造探针（不需要登录；CLI 升级后重跑这一条即可）
python3 scripts/studio_cli_probe.py          # 结果落 logs/studio_cli_probe.json

# —— download 子命令名（7 条）
for t in audio video slide-deck infographic mind-map flashcards report; do nlm download $t --help >/dev/null && echo "$t OK"; done

# —— availability 两档分档
NLM_CLI_PATH=/nonexistent/nlm python3 -c "from app.core import nlm_studio; print(nlm_studio.describe_availability())"

# —— 台账与下载错误路径
python3 -c "from app.core import nlm_studio as S; S.get_or_refresh('does-not-exist')"   # -> not-found

# —— 产物真实性
file local-backend/data/nlm_artifacts/*.m4a
afinfo local-backend/data/nlm_artifacts/*.m4a | grep duration

# —— 本次改动验证
python3 -m pytest tests/unit/test_nlm_studio_error_mapping.py -q       # 6 passed
python3 -m pytest tests -q                                             # 3459 passed / 4 skipped
make check-gaps                                                        # 11 passed
```

## 8. 验证结果

| 验证项 | 实测 |
|---|---|
| 错误分档单测 | **6 passed** |
| 错误分档变异（去掉 `_run` 的认证分档） | **4 红 / 2 绿**（网络优先与普通失败本不依赖认证分档，符合预期） |
| 还原后 | **6 passed** |
| 全量 Python | **3459 passed / 4 skipped / 0 failed**（181s） |
| 台账格式 + 引用门禁 | **11 passed** |
| live 用例收集 | `STUDIO_TEST_TYPES=all` → **7 条**；默认 → 1 条 audio；未设 id → skip |
| 探针矩阵 | **62 条**，真缺陷 2 条，缺口 4 条，download 名 7/7 |
| audio 产物真实性 | `ISO Media, Apple iTunes ALAC/AAC-LC`，60.4s / 51.4s，736K / 628K |

## 9. 风险

1. **登录态过期是硬阻塞**，且它什么时候恢复我无法判断——今天 13:51 还能生成，19:20 已过期。
   在恢复之前，任何「Studio 能用」的结论都只对 audio 成立。
2. **N209/N210 是静默失败**：`ignored_options` 为空、命令看起来合法，要到 CLI 才拒。
   任何调用方（Pack 步骤、脚本）踩到这两条都会拿到一个没有线索的失败。
3. **N211 那条假路由**只要还在 OpenAPI 里，就有被接入的风险；UAT 文档目前还在推荐它。
4. `min_bytes` 阈值只验「不是空壳」，不验内容质量。真机跑通不等于内容可用，那需要人听/看一遍。
5. 本次没有起后端、没有跑真机 UI 链路（`gate:*` 那组），所以「点击按钮 → 看到产物」这一段本次没有现场证据。

## 10. 回滚

- 本次代码改动只有三处，都可单文件回退：
  - `ai_collab/integrations/notebooklm_cli.py`（两张判定表升级为公共常量 + 补一条兜底）
  - `local-backend/app/core/nlm_studio.py`（`_run` 改为复用公共表）
  - `tests/integration/test_studio_integration.py`（live 用例参数化）
- 新增文件 `tests/unit/test_nlm_studio_error_mapping.py`，删除不影响其他用例。
- 台账新增 6 条（N209–N214）：如需回退，删掉这 6 条并把 `updated_at` 改回，`make check-gaps` 会告知格式是否仍合法。
- 探针脚本已进仓：`scripts/studio_cli_probe.py`（结果落 `logs/studio_cli_probe.json`，该文件是产物不参与版本控制语义；删掉脚本不影响任何测试）。
- 产物与 `registry.json` 未被本次改动触碰（只读核对）。
