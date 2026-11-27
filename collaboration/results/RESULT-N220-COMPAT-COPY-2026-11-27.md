# N220 收口：复制兼容性命令的三方证据与负向用例（EX6-01b）

- 日期：2026-11-27
- 对应：台账 N220（P2）、方案 §5.1「版本」组 EX6-01b 行、§5.4 台账表
- 结论：**N220 关闭，台账首次 0 open。** 真机 55/55 · 98 步 · 0 非预期请求失败；单测 1383（+9）；顺带修掉一个真 bug（空目标时把 `--target ` 结尾的坏命令摊在页面上）。
- 证据绑定：`head_commit=1119229`、`worktree_dirty=false`（`walkthrough.json`）

---

## 1. N220 拦的是什么

最省事、也最能骗人的断言写法：

```js
await btn.click();
assert.ok(!error);        // 空串、写错对象、根本没写 —— 一律通过
```

为什么大家会退到这种写法：扩展页**读不回**剪贴板（manifest 没有 `clipboardRead`），而为了断言去加这个权限，属于「改被测物迁就尺子」。于是「复制成功」这件事故意被降级成「点了没抛异常」—— 断言绿，用户手里可能是空串。

N220 给的三条出路：① toast 与剪贴板**同源**（主证据）；② 回读只作加强项，读不到记 skip-with-reason，**不得记 PASS**；③ 负向必做 —— 源数据置空时必须报错或禁用，不许复制空串。

---

## 2. 落成了四份证据（互不替代）

| # | 证据 | 依赖权限 | 能排除什么 |
|---|---|---|---|
| ① | 页面常显命令 = toast 里的完整命令串 | 无 | 「复制了别的东西」/「toast 只写成功两个字」 |
| ② | `readText()` 严格相等（读到才成立） | 需要（本轮恰好可读） | 剪贴板里真实内容 |
| ③ | 包装 `writeText` 记录**入参** = 页面常显命令 | **无** | 「代码压根没把这条串传出去」 |
| ④ | 负向：空目标 ⇒ 0 次写入 + 无坏命令 | 无 | 「复制空串还报成功」/「页面上摊一条不能用的命令」 |

第 ③ 条是本轮新增的，也比 ② 更好用：入参是代码真正传出去的东西，而且**不需要任何权限**。做法是在页面里替换宿主 API：

```js
await editor.evaluate(() => {
  const cb = navigator.clipboard;
  window.__wtCalls = [];
  window.__wtOrig = cb.writeText.bind(cb);
  cb.writeText = async (text) => { window.__wtCalls.push(String(text)); };
});
```

这与 STYLE-02 包装 `chrome.runtime.sendMessage` 是同一手法：**不 mock 生产代码，只拦截宿主 API，断言后立刻还原**（不留探针状态给后面的步骤看）。

真机实测（`walkthrough.json`）：

```text
EX6-01b 页面常显命令 = toast 里的完整命令串   PASS
  页面="python3 -m ai_collab.cli pack check-compat --source 1.0.0 --target 2.0.0"
EX6-01b 加强项：剪贴板回读严格等于页面命令     PASS  回读=一致
EX6-01b 加强项：writeText 入参 = 页面常显命令  PASS  calls=1
EX6-01b 负向：空目标                           PASS  写入=0 次 cmdHidden=true cmd=""
```

### 2.1 关于「回读居然读到了」

本轮真机上 `navigator.clipboard.readText()` **成功了**，所以加强项 ② 实际成立而不是 skip。但这条不能当成「用户环境也能读」：

- manifest 权限清单**一个字没动**（仍然只有 storage / activeTab / scripting）；
- Playwright 起的上下文可能自己授予了剪贴板权限，那只说明测试环境，不说明产品能力。

所以主证据仍然是第 ① 条 —— 它不依赖任何权限，在任何环境都成立。这个区别必须写清，否则下一个人会把 ② 当成主判据，然后在用户机器上收获一片红。

---

## 3. 负向用例揪出一个真 bug

写负向时先读了一遍旧实现，发现顺序错了：

```js
// 旧：先渲染，再校验
const cmd = buildCompatCommand();          // --target 为空时这里是 "... --target "
if (compatCmdText) { compatCmdText.textContent = cmd; compatCmdText.hidden = false; }
if (!target) { updateStatus('请先填写目标版本...', 'error'); return; }
```

空目标时：状态栏在报错，页面上却躺着一条 `... --target ` 结尾的**坏命令**（`user-select: all`，一选就全选，看起来完全可以粘）。两处互相打脸，而用户手抄它去终端，得到的是 CLI 的 `argument --target: expected one argument`。

改成校验在前：

```js
const target = (compatTargetInput?.value || '').trim();
if (!target) {
  if (compatCmdText) { compatCmdText.hidden = true; compatCmdText.textContent = ''; }
  updateStatus('请先填写目标版本，再复制命令（没有目标版本就没有可执行的命令）', 'error');
  compatTargetInput?.focus();
  return;
}
```

两个附带决定：

- **状态文案带上了「没有目标版本就没有可执行的命令」**：只说「请先填写目标版本」会让人以为是必填校验，而事实是目标版本是这条命令的参数之一，缺了它整条命令不成立。
- **焦点落到目标版本输入框**：与 PACK-03「错误要指得到地方」同一口径 —— 只报错不指路，用户还得自己找。

### 3.1 阳性对照（证明用例抓的是真差异）

把生产代码退回旧版跑新用例：**第 1、2 条红，其余 7 条绿**。

```text
not ok 1 - 目标版本为空 ⇒ 一次都不写剪贴板，也不在页面上留坏命令
not ok 2 - 空目标报错后焦点落到目标版本输入框
# pass 7 / fail 2
```

「只有该红的红」比「全红」更有说服力：说明用例是钉在具体行为上，不是碰巧。

---

## 4. 单测 9 条（`tests/pack-compat-copy.test.mjs`）

| 分组 | 条数 | 关键用例 |
|---|---|---|
| 负向 | 3 | 空目标 ⇒ 0 次写入 + 命令区收起 + 无坏命令；焦点落位；先报错再补全能翻成成功（错误态不粘住） |
| 正向 | 3 | 入参 = 页面 = toast 三方同源 + 形状匹配 N220 正则；`--source` 取自 `metadata.version` 而非默认值；目标版本前后空格不带进命令 |
| 失败路径 | 3 | 写入被拒 ⇒ 明说失败 + 命令仍可抄；`navigator.clipboard` 根本不存在 ⇒ 同路径不崩不假报；失败后恢复 ⇒ 再点能成功 |

harness 加了三档剪贴板环境（`ok` / `fail` / `missing`）：jsdom 默认没有 `navigator.clipboard`，不桩的话生产代码**永远走 catch 分支**，「复制成功」这条路径在单测里根本到不了 —— 那正是 N220 描述的病：测了一条不存在的路径，还把它当主路径。

---

## 5. 一条查过并排除的怀疑

`syncVersionView()` 在 `metadata.version` 缺失时回落 `1.0.0`。一开始怀疑这是「编造版本号」：拿一个不存在的版本去跑 `check-compat`，属于静默错误产出。

查证结果：`ai_collab/cli/pack_import.py:92` 导入端同样回落 `version or '1.0.0'`，后端与 UI 口径一致 —— 这是**系统级统一约定**，不是某处随手编的数。所以不改。

真需要区分「未知版本」，得先改 CLI 与数据契约（`version` 变成可空并逐层透传），那是另一件事，不在 N220 范围内。**写在这里是为了防止后来者看见 `|| '1.0.0'` 就当成 bug 修掉，把两处口径拆开。**

---

## 6. 门禁

| 项 | 结果 |
|---|---|
| `npm test` | **1383**（1382 pass / 0 fail / 1 skip），+9 |
| lint | 干净 |
| 真机 `human-walkthrough.mjs` | **55/55 · 98 步 · 0 page error · 0 非预期请求失败** |
| 证据绑定 | `head_commit=1119229` · `worktree_dirty=false` |
| 台账 | **open = 0**（历史上第二次归零） |

---

## 7. 口径

- EX6-01b 现在证的是「点击 → 页面/toast/`writeText` 入参 三者是同一串」+「空目标一次都不写」。它**不证**「用户机器的剪贴板真的写进去了」—— 那件事在没有 `clipboardRead` 的前提下无法从扩展内部证明，回读成功只是环境巧合。
- 未扩任何权限，未用 `execCommand('paste')` 之类弃用路径伪造回读。
- 回读加强项在别的环境可能变成 skip，那是**正确行为**，不是回归。
