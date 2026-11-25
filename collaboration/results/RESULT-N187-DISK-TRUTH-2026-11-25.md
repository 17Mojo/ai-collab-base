# N187 根治回执：判成败从「命令回执」换成「磁盘真值」

- 日期：2026-11-25
- 提交：`ef2c130`
- 台账：N187 **closed**、N188 **P3 open**（188 条 = 178 closed + 4 wontfix + 6 open）
- 关联：`RESULT-EXAMPLE4-D3-RERUN-2026-11-25.md`（D3 判定不变，caveat 已换）

## 1. 要解决的问题

`nlm research start -m deep --auto-import` 的**导入步骤**在本网络下 3/3 次读超时：

```
run 1（e6f9d046）：本地 540s 等待超时被打断，事后查 notebook 有 50 条
run 2（661b5ca0）：Error: Failed to import sources: The read operation timed out，落盘 50 条
run 3（aeb37bf2）：同上，落盘 43 条
```

研究本身每次都成功（`Status: completed`）。失败的是最后一公里：把已发现的源写进 notebook。

旧实现看命令回执判成败 → 一次**已经成功**的研究被记成失败（`source_count: 0`）。

## 2. 走错的一条路（先说，免得下次再走）

「拆步骤，让 `research import` 单独重试」是当时的首选方案。实测否决：

```
research import <nb> <task> 单独重试，540s 上限 → 3/3 仍读超时
```

批量导入是一个大请求，缩短调用链不改变请求本身的大小。所以拆步骤不是解法。

## 3. 新判据：不看命令说什么，看盘上有什么

`deep_research()` 现在：

1. 拿到 notebook id 后**直接读盘** `source list --url`；
2. `research status --full` 取 `Discovered Sources` 清单；
3. 两边按 URL 去尾斜杠做差集；
4. 差集非空 → `source add <nb> --url ...` 分批（5 条/批、重试 2 次）补，
   **绕开会读超时的批量 import**；
5. 补完**再读一次盘**重新对账（`source add` 报成功也可能没落盘）；
6. 盘上一条都没有才抛错。

返回字段：`import_verified` / `topped_up` / `still_missing` / `command_error`。
`salvaged` 已删除 —— 它表达的是「从失败里救回来」，而新判据里根本没有「失败」这个前提。

`command_error` 保留命令自己报的错（例如 `The read operation timed out`），
**只作参考，不参与判成败**。

## 4. 实测复核

真实 notebook `aeb37bf2-003b-42bc-80ff-c769d9d43507`：

```
sources_found   = 44      # 研究自报，含报告本身
discovered      = 43      # 清单条目
on_disk         = 54      # 盘上实际（历史补加留下的超集）
missing         = 0
import_verified = True
```

盘上比清单多 11 条不影响判定 —— 要防的是**缺**，不是多。

## 5. 顺带修掉的三个「让取证变假」的缺陷

| 缺陷 | 形态 | 后果 |
|---|---|---|
| `_uuid_in` 取最后一个 UUID | 真实输出里 `Notebook ID:` 在前、`Task ID:` 在后，两个都是 UUID | 拿到 Task ID 当 notebook id，读盘读错对象 |
| 折行 URL 按空白替换后切 | `re.sub(r"\s+", " ", body)` 后再正则切 URL，URL 在换行处被截断 | 两边集合各差 **27** 条，看起来像数据丢了 |
| `import_verified` 用补加前的 `missing` | 补完 `missing` 是旧值 | 补了也报 False |

折行 URL 改**按行拼接不含空白片段**后：**43 vs 43，两向零差异**。

## 6. 推翻自己一条旧结论

D3 回执里写过「落盘 43 / 自报 44，差一条，说明导入是边收边写、丢了一条」。**这条是错的。**

`Sources found: 44` 里的第 44 条是**报告本身**（清单 `[0]` 位），不是缺失的源。
逐条对账后两边 43 条完全一致。

这条更正有实际后果：如果按「丢了一条」下判断，修法方向会变成「拆分重试把它补回来」，
而那条路已经实测行不通（§2）。**错误的对账结论会把人推向错误的修法。**

## 7. 测试

- 新建 `tests/unit/test_notebooklm_sources.py` **10 条**
  - `TestDiskTruthOverCommandOutput`（5）：导入报错仍返回源 / `source add` 补源 / `--url` 标志 /
    全空必报错 / 正常成功 `import_verified=True`
  - `TestDiscoveredSourcesParser`（5）：折行 URL 拼接 / 忽略尾部说明 / 折行标题 /
    无清单 / `Sources found` 含报告
- `tests/unit/test_notebooklm_cli.py`
  - 删除 `TestPostFailureSalvage`（74 行，`salvaged` 语义被取代）
  - `test_falls_back_to_urls_in_research_output` **反转为负向断言**
    `test_does_not_fabricate_sources_from_output`：盘上 0 条时，即使 stdout 里出现过
    URL，也不许把它当源报出去，必须报错。
    旧行为等于用命令行文案伪造取证 —— 这正是本轮在修的那一类错。
- 两者合计 **58/58**；全量 `tests/unit` **3168 passed**（5 条红为 N182 基线问题）；ruff 0

## 8. 没验完的一段（N188）—— 现已闭环，且结论要更正

`source add` 补源这段兜底**没有在真实 notebook 上触发过**：单测覆盖 + 命令形态确认
（`nlm source add --help` 明确 `--url` 可重复用于批量）。

想实地验证得先有一个可随便污染的 notebook，而当时记录的是：

```
nlm notebook create "scratch-verify-add-sources-20261125" → 502 Bad Gateway（6/6）
```

**这条归因是错的。** 那些调用是**在 shell 里裸跑 `nlm`**，继承了宿主沙箱代理
`127.0.0.1:64473`，而它当时已经死了：

```
curl https://www.google.com                     → 000
curl -x http://127.0.0.1:7890 https://...       → 200
```

`notebook list`、`research status` 之所以通，是因为它们走的是模块，`_build_env()`
会把大小写代理都覆盖成 `127.0.0.1:7890` 并摘掉 `NO_PROXY`。

**换走模块后 `notebook create` 一次就成功了。** 于是：

1. 建一次性 notebook `25379e51-...`
2. `read_sources` 确认空（`ok=True, n=0`）—— 顺带证明「确认空」这一态
3. `add_sources_by_url` 加 2 条真实 URL（`docs.python.org/json`、`iana.org/domains/reserved`）
4. `added` 2 条 / `failed` 空
5. 复查 `read_sources`：2 条全部落盘 / `missing` 空
6. `notebook delete --confirm` 删掉，notebook 总数回到 22 —— **净零改动**

证据：`real-machine-runs/evidence/notebooklm-cli/n188-add-sources-verify-2026-11-25.json`。
**N188 closed。**（顺带：删除选项是 `--confirm`，没有 `--yes`。）

教训与 N185 同源：**观测方式本身造出了结论**。管道读 `$?` 造出假成功；裸跑继承死代理
造出假 502，还把责任记到了服务端头上。

## 8b. 顺带发现并修掉一个真缺陷（N189）

第一版读盘走 `source list --url` 的**文本输出**，失败时被 `_sources_or_empty` 压成 `[]`。
结果是：代理抖动（实测 `ProxyError: 502 Bad Gateway`）与「notebook 里一条源都没有」
在代码里**完全同形**。

后果不是报错，而是更坏 —— `actual=[]` → 差集等于整份 `Discovered Sources` 清单 →
`add_sources_by_url` 把 43 条**已经存在的**源全部重补一遍。盘上本来就有 11 条历史重复源，
再补一轮就是几十条垃圾，而回执会显示「已补 43 条」。

改法：`read_sources() -> {ok, sources, error}` 三态，走 `--json`：

| 状态 | 含义 |
|---|---|
| `ok=True` + 有源 | 读到了 |
| `ok=True` + `[]` | **确认**盘上是空的（空 notebook 的 JSON 就是合法 `[]`） |
| `ok=False` | 读不到，**状态不明** |

`deep_research` 在 `ok=False` 时直接报错并**拒绝补源**，文案写明「这不等于盘上为空」；
读盘带 3 次退避重试；补源后复查读不到则 `import_verified=False` 并保守记为仍缺失。

**口径修正**：`aeb37bf2` 上 `read_sources` 读到 **86** 条 = web_page 53 + pdf 1 + unknown 32（无 URL）；
带 URL 的 **54** 条里只有 **43 个唯一 URL** —— 盘上早就有 11 条重复源。
所以「清单是否都落盘」必须按**唯一 URL 集合**比，`source_count` 会虚高（返回已加 `unique_url_count`）。

## 9. 一句话结论

判据达成 ≠ 实现无瑕疵。本轮修的是**判据本身**：从「命令说了什么」换成「盘上有什么」。
主路径已实地验过，兜底路径记 N188 待验 —— 不把 closed 读成「全都验过了」。
