# RESULT — 范例四补跑至 D3（NotebookLM CLI）

- 任务：`EXAMPLE4-D3-RERUN-2026-11-25`
- 日期：2026-11-25
- 状态：`completed`
- 档位：**D2 → D3**
- 关联：N187（P2 open，新增）、N186（closed）、N184（closed）、N183（closed）
- 前序回执：`RESULT-EXAMPLE4-LOGIN-E2E-2026-11-25.md`（D2 判定）；本文件把 D2 补成 D3

---

## 结论先说

判据两项都实测达成了：

- `health_check()` → **True**
- `deep_research()` **单次调用** → **43 条真实源**，`recovered_from_timeout=false`

所以升 **D3**。

**但这不叫「干净通过」。** 43 条是从一次「导入步骤读超时」里救回来的：研究自报找到 44 条，落盘 43 条，`salvaged=true`。这个 caveat 我写进了验收矩阵、应用范例文档和台账 **N187**，不打算含糊过去。

---

## 执行命令

```bash
cd /Users/raymondna/Documents/AI-collab/ai-collab-base
export HTTP_PROXY=http://127.0.0.1:7890 HTTPS_PROXY=http://127.0.0.1:7890
export http_proxy=http://127.0.0.1:7890 https_proxy=http://127.0.0.1:7890
unset NO_PROXY no_proxy

nlm login --check          # 前置：✓ Authentication valid!

PYTHONPATH=$PWD python3 -c "
from ai_collab.integrations.notebooklm_cli import deep_research
r = deep_research('中国新能源汽车市场分析', mode='deep', timeout=1200)
print(r['source_count'], r['notebook_id'], r['recovered_from_timeout'], r['salvaged'])"
```

---

## 验证结果

### 判据 ①：`health_check()`

```
✓ Authentication valid!
  Profile: default
  Notebooks found: 21
  Account: redacted@example.com
```

### 判据 ②：`deep_research()` 单次调用

```json
{
  "status": "ok",
  "notebook_id": "aeb37bf2-003b-42bc-80ff-c769d9d43507",
  "source_count": 43,
  "recovered_from_timeout": false,
  "salvaged": true,
  "elapsed_s": 627.0
}
```

关键点：**`recovered_from_timeout=false`** —— 没有走「按标题找回 notebook」那条间接路径，是这次调用自己拿到的源。

源的真实性核验（域名分布，前 10）：

```
  5  cnevpost.com
  3  autonews.gasgoo.com
  1  www.mobilityglobal.com
  1  china.trw.co
  1  www.notebookcheck.net
  1  www.steelorbis.com
  1  www.mordorintelligence.com
  1  finance.biggo.com
  1  www.evinfrastructurenews.com
  1  www.digitaltoday.co.kr
```

证据：`evidence/notebooklm-cli/deep-research-rerun-2026-11-25.json`（43 条 URL 全量 + 时间戳 + 原始输出尾段）

### caveat 的具体形态

原始输出尾段：

```
✓ Research started
  Notebook ID: aeb37bf2-003b-42bc-80ff-c769d9d43507
Research Status:
  Status: completed
  Task ID: af44ed30-1056-4672-a675-02f0d932167e
  Sources found: 44          ← 研究成功，自报 44 条

Importing discovered sources...
Error: Failed to import sources: The read operation timed out
```

三次真实研究的导入步骤**全部读超时**（3/3），研究本身每次成功。落盘数与自报数的差额来自「边收边写」。

### 门禁

| 项 | 结果 |
|---|---|
| `ruff check ai_collab/` | All checks passed |
| `test_notebooklm_cli.py` | **51 / 51** |
| NotebookLM 相关合计 | **159 / 159** |
| 台账 | 187 条 = 177 closed + 4 wontfix + **6 open**（5 条 P3 + N187 P2） |

---

## 本轮修掉的三处「会让取证变假」的缺陷

补跑之前先把这三处堵了，否则跑出来的证据不可信。

### 1. 超时恢复会认领上一轮的旧 notebook（最危险）

`_find_notebook_by_title` 只按标题匹配。同名主题复跑时，如果这次超时，它会找到**上一次那个 notebook**，把旧的 50 条源当成本次结果返回 —— 那就是用旧成功伪造新取证。

修法：开跑前记下已有 notebook id 快照，恢复时排除它们，只认「跑完之后新出现的」。2 条单测覆盖。

### 2. `_uuid_in` 取「最后一个 UUID」实际拿到 Task ID

```python
found = _UUID.findall(text)
return found[-1]      # ← 错
```

真实输出里 `Notebook ID:` 在前、`Task ID:` 在后，而 Research Status 里的 `Task ID:` 也是 UUID 格式。取最后一个 = 拿 Task ID 去列源，必然失败。**这是测试抓出来的，不是我看出来的**（我原来在注释里还写反了方向）。

修法：优先认显式标签 `Notebook ID:`，拿不到才退化成第一个 UUID。

### 3. 最后一公里失败会丢掉全部成果

导入步骤读超时 → 旧行为直接 `raise`，返回 0 条。而源其实已经落盘。

修法：失败时先捞 notebook id，去 `source list --url` 把已落盘的源救回来，置 `salvaged=true`；救不回来才抛错。3 条单测覆盖（含「救不回来必须报错，不把空列表当成功」）。

---

## 风险

1. **N187 未根治。** 导入步骤 3/3 读超时是链路问题，`salvage` 只是兜住，不是修好。若哪天 salvage 也拿不到（源一条没落盘），`deep_research` 仍会失败。根治要么拆步骤单独重试 import，要么升 `nlm` 0.16.6。
2. **`salvage_reason` 里的失败分类偏粗。** 导入读超时被 `failure_state()` 归到 `network-error`，但它与代理无关（`login --check`、`notebook list` 全程正常）。在 salvage 兜住的前提下不影响结果，但报错文案会误导人去查代理。
3. **三份 notebook 留在账号里**（`e6f9d046` 75 条 / `661b5ca0` 50 条 / `aeb37bf2` 43 条），都是这三次研究建的。没擅自删。
4. **`nlm` 仍是 0.16.2**，有 0.16.6 可用。升级会改动 CLI 行为面，未做。

---

## 回滚

```bash
git revert <this-commit>
```

代码层默认 `NLM_TRANSPORT=mcp`，不设环境变量时行为与改造前一致。`deep_research` 的 salvage 与排除快照都是新增分支，不影响正常路径（正常路径有单测断言 `salvaged=False`）。

**外部副作用（需你手动清）**：Google 账号里 3 个「中国新能源汽车市场分析」notebook。要清就去 NotebookLM 删。

---

## 为什么这次敢给 D3

| 档位 | 定义 | 判定 |
|---|---|---|
| D1 组件级 | 只有单测，无真实调用链 | 早已超过 |
| D2 链路级 | 真实命令串起多组件跑通一次，留痕散落 | 上一轮（间接证据） |
| **D3 端到端回执** | 按文档步骤走到**判据终点**，产出带时间戳、可复核的回执 | **本轮**：判据两项均单次实测 + 43 条 URL 全量回执 |

判据终点是「`health_check()` 为 True 且 `deep_research` 返回真实源 URL」——两项都在一次调用里拿到了。

**D3 只说明判据达成，不说明实现无瑕疵。** 瑕疵就是 N187，写在明面上。

---

## 追加（2026-11-25 同日稍晚）：`salvaged` 字段已不存在

本文里的 `salvaged` / `salvage_reason` 描述的是**当时**的实现状态，作为实录保留不改。
但代码已经变了（提交 `ef2c130`）：

- `deep_research()` 的判据从「命令回执」换成**磁盘真值**：读 `source list --url`
  与 `research status --full` 的清单做差集，缺的用 `source add --url` 分批补，
  补完再读盘对账。
- 返回字段 `salvaged` 已**删除**，换成 `import_verified` / `topped_up` /
  `still_missing` / `command_error`。所以本文 §「怎么复核」里的
  `r['salvaged']` 现在会 KeyError。
- 实测复核同一 notebook `aeb37bf2`：清单 43 / 盘上 54 / **缺失 0** → `import_verified=True`。
- **N187 已 closed**；残留 caveat（补源兜底未实地触发）另记 **N188（P3 open）**。

详细过程见 `RESULT-N187-DISK-TRUTH-2026-11-25.md`。

另外更正本文一处判断：本文写过「落盘 43 / 自报 44，差一条」。**这是错的** ——
`Sources found: 44` 的第 44 条是报告本身（清单 `[0]` 位），逐条对账两边 43 条完全一致。

---

## 复核口径（N190 收口，2026-11-26）：比集合，不比数字

同一个 notebook `aeb37bf2` 的源数在几小时内读到过三个值：**43 → 54 → 86**。
这不是数据被改过 —— `research` 的导入在命令返回之后**仍在异步写入**，所以
`source_count` 是**时点值**。拿本文的 43 去复核，看到的必然是小时后的数字。

可复核的口径是**唯一 URL 集合**，不是行数：

```bash
# 从证据文件重建取证那一刻的集合（43 个唯一 URL），并算指纹
jq -r '.sources[].url' collaboration/results/real-machine-runs/evidence/notebooklm-cli/deep-research-rerun-2026-11-25.json \
  | sed 's:/*$::' | sort -u | tee /tmp/d3-urls.txt | wc -l    # 43
shasum -a 256 /tmp/d3-urls.txt | cut -c1-16                  # 8dcf2fa8e8a2d501
```

- **取证集合指纹**：`8dcf2fa8e8a2d501`（43 个唯一 URL，按去尾斜杠归一后排序）。
  复核时把当时的集合算一遍指纹，一致就是同一批源；数字不一致不影响这个结论。
- 行数 43 与唯一 URL 43 在取证那一刻相等（无重复）。后来的 86 里有 11 条重复源
  （54 条带 URL 只有 43 个唯一 URL）——**「43」既可能被读成少了，也可能被读成重了**，
  这正是不能比数字的原因。
- 代码侧已跟进（`deep_research()` 返回值）：`source_count`（行数，时点）与
  `unique_url_count`（唯一 URL）并列，并新增 `observed_at` 记录读数的时刻；
  `import_verified` 旁边新增 `content_verified`（见 N196）。
