# RESULT — 范例四登录打通与真实深度研究（NotebookLM CLI）

- 任务：`EXAMPLE4-LOGIN-E2E-2026-11-25`
- 日期：2026-11-25
- 状态：`completed`
- 关联：N184（closed）、N186（closed）、N183（closed，上一轮）
- 档位：**D0 → D2**
- 前序回执：`RESULT-EXAMPLE4-CLI-PATH-2026-11-25.md`（该回执的「卡在登录」结论已被本文件取代）

---

## 结论先说

login 通过了，真实深度研究也跑出来了：**50 条真实源**。

但档位只给到 **D2**，不是 D3。原因很具体：判据要的是 `deep_research()` **单次调用**直接返回真实 URL，而我实际拿到的是「研究已经在服务端跑完 → 本地 540 秒等待超时 → 事后按标题把 notebook 找回来再取源」。这是**间接**证据，不是那一次调用的返回。

把这件事说清楚比升一档值钱。

---

## 卡点的真实成因（和之前判断的不一样）

之前记的是「凭据过期，需要人工登录」。**这个判断只对了表层。** 真正的拦路虎是：

```
sandbox initialization failed: Operation not permitted
aperitif: Failed to initialize sandbox
[FATAL:gpu_data_manager_impl_private.cc:385] GPU process isn't usable. Goodbye.
```

`nlm login` 会拉起一个带 CDP 端口的 Chrome。**Chrome 自己的沙箱在这个环境里初始化失败，GPU 进程立刻崩溃退出。** 于是 CLI 一直在打印 `Waiting for sign-in in browser window (timeout: 300s)...` —— 它等的那个浏览器，早就死了。

这也解释了首轮的 `Cannot connect to browser on port 9223`：同一件事的另一种表现。

> 所以「跑一次 nlm login」在我这个执行环境里**不可能成功**，不是我操作错了。窗口不是没弹出来，是根本没活下来。

---

## 执行命令

```bash
# 0) 诊断：确认锁是残留的（指向已死 PID、机器名不符）
kill -0 29605            # → 已死
hostname                 # → 192.168.10.9（锁里写的是 RayNadeMacBook-Pro.local）

# 1) 挪走悬空单例锁（先备份；注意 -e 对悬空链接返回假，要用 -L）
P="$HOME/Library/Application Support/notebooklm-mcp/chrome_profile"
B="$HOME/Library/Application Support/notebooklm-mcp/_singleton_backup_20261125"
mkdir -p "$B"
for f in SingletonCookie SingletonLock SingletonSocket; do
  if [ -L "$P/$f" ] || [ -e "$P/$f" ]; then mv "$P/$f" "$B/$f"; fi
done

# 2) 手动起 Chrome（绕开崩溃）
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --user-data-dir="$P" --remote-debugging-port=9223 \
  --no-sandbox --disable-gpu --disable-gpu-sandbox \
  --no-first-run --no-default-browser-check "https://notebooklm.google.com/"

# 3) 让 nlm 接管这个已存在的浏览器
export HTTP_PROXY=http://127.0.0.1:7890 HTTPS_PROXY=http://127.0.0.1:7890
export http_proxy=http://127.0.0.1:7890 https_proxy=http://127.0.0.1:7890
nlm login --provider openclaw --cdp-url http://127.0.0.1:9223 --storage file

# 4) 复核
nlm login --check

# 5) 真实深度研究
NLM_TRANSPORT=cli python3 -c "
from ai_collab.integrations.notebooklm_cli import deep_research
r = deep_research('中国新能源汽车市场分析', mode='deep', timeout=900)
print(r['source_count'], r['notebook_id'], r['recovered_from_timeout'])"
```

---

## 验证结果

### 登录

```
$ nlm login --check
✓ Authentication valid!
  Profile: default
  Notebooks found: 19
  Account: redacted@example.com
```

```
✓ Successfully authenticated!
  Provider: openclaw
  Cookies: 48 extracted
  CSRF Token: Yes
  Credentials saved to: /Users/raymondna/.notebooklm-mcp-cli/profiles/default
```

**关掉 Chrome 之后再次 `--check` 仍然 valid** —— 凭据在磁盘上，不依赖那个浏览器进程。这点很重要：否则每次用都得重开窗口。

### 适配层

| 项 | 结果 |
|---|---|
| `probe_login_state()` | `state=authenticated`、`logged_in=True`、`action=none` |
| `health_check()` | **True** |
| `list_source_urls('d2b04caa-...')` | 1 条真实源（只读验证 URL 提取路径） |
| `_find_notebook_by_title('中国新能源汽车市场分析')` | → `e6f9d046-27f6-44c5-b399-8f7afabf3053` |

### 真实深度研究

```
notebook: e6f9d046-27f6-44c5-b399-8f7afabf3053
标题:     中国新能源汽车市场分析
源数:     50
```

抽样 12 条（全部真实站点）：

```
https://cj.sina.cn/articles/view/7962326780/1da9776fc001015i7i
https://pdf.dfcfw.com/pdf/H3_AP202609281829947341_1.pdf
https://pdf.dfcfw.com/pdf/H3_AP202605281822944695_1.pdf
https://www.cada.cn/Trends/info_91_10455.html
https://www.cada.cn/Trends/info_91_10473.html
https://www.cada.cn/Trends/info_91_10496.html
https://libattery.ofweek.com/2025-06/ART-36001-8500-30664068.html
http://gxt.fujian.gov.cn/zwgk/xw/hydt/xydt/202504/t20250414_6899847.htm
https://deepview.caixin.com/event/EVENT.000000676.html
https://dfri.sufe.edu.cn/0b/15/c18113a264981/page.htm
```

证据文件（50 条 URL 全量）：`evidence/notebooklm-cli/deep-research-2026-11-25.json`

### 一处必须承认的偏差

那次 `deep_research()` 调用**返回的是失败**：

```json
{"status": "error", "state": "network-error", "source_count": 0, "elapsed_s": 544.7}
```

而服务端实际是成功的（notebook 已建、50 条源已导入）。两个错：

1. **归类错**：超时报成了 `network-error`。它根本不是网络问题，会把人引去查代理；
2. **丢结果**：直接把异常抛了，等于把一次成功记成失败。

已修（N186）：新增独立状态 `timeout`、超时后按标题精确找回 notebook 继续取源、显式传 `notebook_id` 时不猜、deep 默认超时 480s → 900s。新增 4 条单测，并用真实数据验证恢复路径能找回同一个 notebook 的 50 条源。

### 门禁

| 项 | 结果 |
|---|---|
| `ruff check` | All checks passed |
| `test_notebooklm_cli.py` | **43 / 43** |
| 台账 | 186 条 = 177 closed + 4 wontfix + 5 open（剩 N168/N169/N170/N171/N182，**全 P3**） |

---

## 风险

1. **Chrome 必须带 `--no-sandbox --disable-gpu` 才能在此环境运行。** 这只在我这个执行环境成立。**你自己在 Terminal 里跑 `nlm login` 不需要这些参数**，直接跑就行 —— 那里的 Chrome 能正常启动。
2. **profile 里残留了 2026-04-16 的悬空单例锁。** 已挪到 `_singleton_backup_20261125/` 备份。如果哪天 Chrome 又提示「profile 正在使用」，先查这三个文件有没有被重新留下悬空链接。
3. **`--provider openclaw --cdp-url` 是绕过 nlm 自己启动浏览器的口子。** 它依赖一个已经存在的 CDP 端点；端点不在就会失败。生产脚本里不要硬编码这条路径，正常登录后靠 `--check` 即可。
4. **`deep_research` 的 900s 仍是猜的。** 实测 deep + auto-import 超过了 540s，但没测出上界。若再超时，恢复逻辑会兜住（按标题找回），但会退化成间接证据 —— 这也是本轮只能给 D2 的原因。
5. **`nlm` 有 0.16.2 → 0.16.6 更新未升。** 升级会改动 CLI 行为面，不该和取证混在一起做。

---

## 回滚

```bash
# 登录态的撤销（如需）
nlm auth profile list
# 或直接删除落盘的凭据目录
rm -rf ~/.notebooklm-mcp-cli/profiles/default

# 若要把单例锁放回去
mv "~/Library/Application Support/notebooklm-mcp/_singleton_backup_20261125/"* \
   "~/Library/Application Support/notebooklm-mcp/chrome_profile/"
```

**在 Google 账号里留下的东西**（需要你手动删）：

- notebook `e6f9d046-27f6-44c5-b399-8f7afabf3053`「中国新能源汽车市场分析」（50 条源）

这是本轮唯一的外部副作用。要清掉就去 NotebookLM 里删这个 notebook。

代码层回滚：`git revert <this-commit>`。`NLM_TRANSPORT` 默认仍是 `mcp`，不设环境变量时行为与改造前一致。

---

## 为什么不是 D3

按本表口径：

| 档位 | 定义 | 本轮是否满足 |
|---|---|---|
| D0 条件不备 | 判据前提在磁盘/环境上不存在 | 否 —— 登录已通、通路已建 |
| D1 组件级 | 只有单测，无真实调用链 | 已超过 |
| **D2 链路级** | 真实命令串起多组件跑通一次，留痕散落 | **是** |
| D3 端到端回执 | 按文档完整步骤走到判据终点，可复核复现 | **否** —— `deep_research()` 单次调用直返 URL 的证据还缺 |

补齐方式很简单：修好的 `deep_research`（900s + 恢复）再跑一次，若一次调用就返回 50 条源，即可评 D3。代价是再消耗一次 deep 研究配额、在账号里再留一个 notebook。

**这次没擅自跑第二遍** —— 那是你的配额和你的账号，等你点头。
