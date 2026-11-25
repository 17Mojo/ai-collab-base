# RESULT — 范例四走 CLI 通路重开（NotebookLM）

- 任务：`EXAMPLE4-CLI-PATH-2026-11-25`
- 日期：2026-11-25
- 状态：`completed`（通路已建 + 判据已补齐；**端到端卡在人工登录**，另记 N184）
- 关联：N183（closed）、N184（open）、N182（open）、N185（closed）

---

## 结论先说

范例四原本被判 **D0「明确不验收」**，理由是「REAL 通路设计上就依赖宿主注入 `builtins`，属条件不备」。

**这句话对 MCP 通路成立，但它不是全部事实。** 当时没检查另一条一直躺在机器上的路：`/Users/raymondna/.local/bin/nlm`（v0.16.2）是独立可执行程序，**不需要任何宿主注入**。也就是说，之前不是「没有通路」，而是「没试」。

本轮把 CLI 通路建成了，判据函数也补齐了（`health_check()` / `deep_research()` 此前**在代码里都不存在**，全仓 grep 为空）。但端到端仍然取不到真实源 URL —— 卡在凭据过期。

**档位不升，仍是 D0。** 但没有端到端证据就不升档，这是纪律，不是保守。

---

## 执行命令

```bash
# 1) 探登录态（三层，逐层排除）
nlm login --check
nlm notebook list
nlm auth refresh

# 2) 真实退出码（注意：不要用 | head 包住再读 $?）
nlm login --check  >/dev/null 2>&1; echo $?     # 2
nlm notebook list  >/dev/null 2>&1; echo $?     # 1

# 3) 适配层自检
python3 -c "from ai_collab.integrations import notebooklm_cli as nc; \
print(nc.probe_login_state()); print(nc.health_check())"

# 4) REAL + CLI 组合（应返回 False 且带出确切原因）
AI_INTEGRATION_MODE_NOTEBOOKLM=real NLM_TRANSPORT=cli python3 -c "
from ai_collab.integrations.notebooklm import NotebookLMIntegration
i = NotebookLMIntegration(notebook_id='d2b04caa-257a-4aad-82b0-f58c28e0dad5', transport='cli')
print(i.connect(), i.login_state['text'], i.login_state['action'])"

# 5) 门禁
ruff check ai_collab/ tests/unit/test_notebooklm_cli.py tests/unit/test_notebooklm_transport.py
python3 -m pytest tests/unit/test_notebooklm_cli.py tests/unit/test_notebooklm_transport.py \
  tests/unit/test_notebooklm_integration.py tests/unit/test_notebooklm_mcp_strict.py \
  tests/unit/test_dispatch_notebooklm_unit.py tests/unit/test_integration_flags.py -q \
  --basetemp="$HOME/.pytest-basetemp"
```

> `--basetemp` **必须放仓库外**。放仓库里会额外制造 4 条假失败，因为这批用例靠 cwd 向上找工程标记文件，basetemp 落到仓库里就会被认成仓库根（见 N182）。

---

## 做了什么

### 1. 新增 `ai_collab/integrations/notebooklm_cli.py`

| 函数 | 作用 |
|---|---|
| `probe_login_state()` | 登录**四态**：`authenticated` / `expired` / `network-error` / `no-cli`（+ `unknown`）。`logged_in` 是**三值**：网络不通 / 命令缺失时是 `None`，不是 `False` |
| `health_check()` | 只在明确「已登录」时 `True`。**失败关闭**——不知道不等于健康 |
| `deep_research()` | `nlm research start <q> -s web -m deep --auto-import`，再 `source list <id> --url` 取真实源 URL |
| `list_source_urls()` | 列某 notebook 的真实源 URL |
| `classify_output()` / `failure_state()` | 纯函数，判定抽出来做表驱动测试 |

`NotebookLMIntegration` 增加 `transport`（`mcp` / `cli` / `auto`），`connect()` 在 cli 通路下先探 CLI；`login_state` 留下四态原因。

### 2. 为什么默认 `transport=mcp` 而不是 `auto`

`auto` 每次 `connect()` 都会真的启一个 `nlm` 子进程。默认开 `auto` 会把一批原本 6 秒跑完的单测变成依赖网络的慢测试。默认保持 `mcp`（旧行为零变化），要走 CLI 必须显式 `NLM_TRANSPORT=cli`。

### 3. 三处「文档 vs 磁盘」修正

| 原写法 | 磁盘真值 |
|---|---|
| 「REAL 直接抛 `ConnectionError`」 | `connect()` 返回 **`False`**。内层 `raise` 被外层 `except Exception` 吞掉，`test_notebooklm_integration.py:90` 断言的也是 `is False` |
| 「`nlm` 失败时退出码仍是 0」 | **已推翻**。退出码是 2 / 1。「0」是 `\| head` 之后读 `$?` 读到的 `head` 状态（N185） |
| 范例四 D0 = 「没有通路」 | 是「**没试**已有通路」。CLI 一直都在，且不需要宿主注入 |

---

## 验证结果

| 项 | 结果 |
|---|---|
| `ruff check ai_collab/` + 新增测试 | **All checks passed** |
| NotebookLM + 开关相关测试 | **146 / 146 通过**（新增 47：`test_notebooklm_cli.py` 38 + `test_notebooklm_transport.py` 9） |
| 旧测试回归 | `test_notebooklm_integration` / `mcp_strict` / `dispatch_unit` **80/80**，耗时 6.31s（与改动前 6.55s 持平 ⇒ 默认通路下**没有**意外启动子进程） |
| 真实探登录态 | `state=expired`、`logged_in=false`、`text=未登录（凭据已过期）`、`action=relogin` |
| `health_check()` | `False`（正确：未登录） |
| REAL + CLI 组合 | `connect()=False`，但带出 `凭据已过期 / action=relogin`，不再是一个无信息的 `False` |
| `deep_research()` 前置拦截 | 拒绝启动，`state=expired`，**只跑了 1 次 `login --check`**（有测试断言 `len(calls)==1`，防止"假装跑了研究"） |
| 全量 `pytest tests/unit` | 3143 passed / **5 失败（N182 基线即红，`git stash` 对照确认）** / 1 skipped |

### 证据文件

`collaboration/results/real-machine-runs/evidence/notebooklm-cli/probe-2026-11-25.json`

内含三条真实命令的 `returncode` / `stdout` / `stderr` / 归类结果，以及适配层自己的判定。三层证据同向：

```
nlm login --check    rc=2  → expired
nlm notebook list    rc=1  → expired
nlm auth refresh     rc=1  → expired（Saved browser profile 'default' is not signed in）
```

---

## 一个判据上的设计决定

`classify_output()` 要求**正面信号**才算「已登录」。早期版本用「没有失败标记 ⇒ 已登录」，结果输出一句无意义的话（`"???"`）也被判成健康。

叛据：**没有反证不等于正证。** 健康检查应该失败关闭 —— 不知道的时候报 `False`，让人去查；而不是报 `True`，让下游拿着假健康继续跑。

代价是：若未来 `nlm` 改了成功输出的文案，会暂时被判成 `unknown`（→ `False`）。这个方向是安全的（宁可误报不健康，不可误报健康），且 `unknown` 会原样显示出来，不会静默。

---

## 风险

1. **凭据过期是外部状态，代码侧无法绕过。** 现在 `health_check()` 返回 `False` 是它该做的事；谁看到 `False` 就去改代码，会改坏。
2. **代理是硬依赖。** 宿主会话默认带 `HTTP_PROXY=127.0.0.1:58796`（沙箱代理），对 Google 出口返回 502。适配层每次调用都显式覆盖为 `127.0.0.1:7890` 并清掉 `NO_PROXY`。若 7890 上的代理停了，CLI 通路会整体不可用 —— 这时状态会如实显示「网络/代理不通」，**不会**伪装成「未登录」。
3. **`deep_research` 没有端到端证据。** 本轮所有 `deep_research` 相关验证都是**用注入的假 runner** 跑的（8 条）。真实网络下的源数量、URL 形态、`--auto-import` 的实际等待时长，都还没实测。这是本轮最大的未验证面，已写进 N184。
4. **`NLM_TRANSPORT` 非法值会抛 `ValueError`。** 这是刻意的（静默降级会让「为什么还是走 MCP」查不出原因），但如果有人把它写进全局环境变量，会影响所有启动。

---

## 回滚

```bash
# 代码层：新增文件均为独立文件，删除即回滚（无其他模块 import 它们，除 notebooklm.py）
git revert <this-commit>

# 或最小回滚：只把 transport 强制回 mcp（行为与改动前等价）
export NLM_TRANSPORT=mcp
```

改动面：
- 新增 `ai_collab/integrations/notebooklm_cli.py`、`tests/unit/test_notebooklm_cli.py`、`tests/unit/test_notebooklm_transport.py`
- 修改 `ai_collab/integrations/notebooklm.py`（`__init__` 加 transport / 新增 `_check_cli_health` / `connect` 加 CLI 分支）
- 修改 `ai_collab/config/integration_flags.py`（追加 `get_notebooklm_transport`）
- 文档 `docs/EXAMPLE-ACCEPTANCE-MATRIX.md`、`docs/APPLICATION-EXAMPLES.md`

默认 `transport=mcp`，所以**不设环境变量时行为与改动前完全一致**。

---

## 台账

185 条 = 175 closed + 4 wontfix + 6 open。

新增/变更：

| ID | 级别 | 状态 | 摘要 |
|---|---|---|---|
| N182 | P3 | open | 5 条 workspace 探测类用例本机沙箱下基线即红（`git stash` 对照确认与本次改动无关） |
| N183 | P2 | **closed** | 范例四判 D0 时只审 MCP 一条路，没试过 `nlm` CLI；文档「抛 ConnectionError」与磁盘（返回 False）不符 |
| N184 | P2 | open | 凭据过期 + 浏览器会话未登录，深度研究端到端不可取证，需人工 `nlm login` |
| N185 | P3 | **closed** | `cmd \| head` 之后读 `$?` 会凭空造出成功退出码，曾把「命令失败」误证成「命令成功但输出奇怪」 |

---

## 下一步（等人工动作）

```bash
nlm login     # Google SSO，桌面会话里跑一次
```

登录成功后：

```bash
nlm login --check          # 应为 ✓
NLM_TRANSPORT=cli python3 -c "
from ai_collab.integrations.notebooklm_cli import deep_research
r = deep_research('中国新能源汽车市场分析', notebook_id='d2b04caa-257a-4aad-82b0-f58c28e0dad5')
print(r['source_count'], [s['url'] for s in r['sources'][:5]])"
```

拿到 `source_count > 0` 且 URL 为真实站点，范例四才具备复评条件（届时按矩阵 §5 第 8 项走）。代码侧无待办。
