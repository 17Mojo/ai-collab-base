/**
 * 一次性更正脚本（2026-11-30 第九轮补证 2）：把 N264 的修法定稿 —— 走查侧字段撤掉，
 * 消费方改成真机探针。第二版「改成调用」虽然不再 undefined，但采样窗口结构上看不到变化。
 */
const fs = require("node:fs");
const path = require("node:path");

const FILE = path.resolve(__dirname, "../../../../known_gaps.json");
const db = JSON.parse(fs.readFileSync(FILE, "utf8"));
const g = db.gaps.find((x) => x.id === "N264");
if (!g) throw new Error("找不到 N264");

g.detail = [
  "N263 的修法是「给 `__ppLoginState` 一个真消费方：走查的 `snapshot()` 增加 `loginState` 字段」。写完我还在台账里记了「已给它真消费方」，并在 `login-assist.test.mjs` 加了一条结构断言守它。**这三步都是错的，而且错了两次。**",
  "",
  "**第一版：只引用不调用。** `__ppLoginState` 是 `defineProperty` 上去的**函数**（`value: () => UIState.snapshot(...)`），而字段写的是 `window.__ppLoginState || null` —— 拿到同一个函数对象，Playwright 序列化时静默丢成 `undefined`。全量走查 21 态 403 条，这个字段一次都没进过「变化：」。",
  "",
  "**第二版：改成调用。** 字段有内容了、探针 ⑦ 也证明调用结果会变。但重跑一轮 popup（159 条证据行）**仍然一条「登录态」都没有** —— 因为走查的采样窗口是点击后 150ms，而 popup 的自动重探在 2.5s 之后。**结构上不可能在同一次采样里看到变化**。字段从「零信息量」变成「恒定值」，仍然零信息量。",
  "",
  "**第三版（定稿）：撤掉走查侧字段。** 留一个恒不变的字段不是覆盖，是噪音，还会让人以为走查在看登录态。消费方改成真机探针 `login-assist-probe.mjs`（它自己等 2.8s 再读）。",
  "",
  "最值得记的是**为什么前两版都没被发现**：`login-assist.test.mjs` 里那条结构断言是我**按自己的错误实现**写的（`/loginState: window\\.__ppLoginState \\|\\| null/`），它忠实记录了误解，于是绿着替 bug 背书。结构断言不是判据，是「我此刻想法」的快照。",
].join("\n");

g.fix = [
  "① 撤掉走查 `snapshot()` 里的 `loginState` 字段与 `SNAP_LABEL` 条目，并在原位置写明为什么撤（两版错法都留在注释里，别让下一个人再试一次）。",
  "② 结构断言改成钉**探针**：`login-assist-probe.mjs` 必须出现 `typeof fn === \"function\" ? fn() : null`（调用形式）与「快照内容随点击变化」那条断言；同时断言走查里**不许再出现** `loginState: window.__ppLoginState`。",
  "③ 新增 `tests/real-machine/login-assist-probe.mjs`（真机 7 断言，含 ⑦ 点击前后快照比较），并在 `package.json` 加 `audit:login-assist` 入口，别让它变成又一个「写在 tests 里没人知道怎么跑」的脚本。",
].join("\n");

g.verification = [
  "`tests/real-machine/login-assist-probe.mjs` 真机 7/7 PASS（证据 `collaboration/results/real-machine-runs/evidence/LOGIN-ASSIST-CHAIN.json`）：",
  "",
  "| # | 断言 | 实测 |",
  "|---|---|---|",
  "| ① | `__ppLoginState` 是函数，调用后两站 closed | `typeof=function · duck:closed,gemini:closed` |",
  "| ② | 面板默认收起，徽标=未打开、按钮=打开 | `hidden=true` |",
  "| ③ | 折叠钮可展开、按钮可见可点 | `hidden=false · 可见=true` |",
  "| ④ | 点「打开」后文案=已打开 **且 duck.ai 标签页真实存在** | 「已打开Duck.ai，登录后回到这里会重新检测」· tab id 1511674927 |",
  "| ⑤ | 2.8s 后自动重探 ⇒ duck 走到「状态未知」（探测不了≠未登录） | `unknown/状态未知 · 按钮=去登录` |",
  "| ⑥ | 再点复用同一标签页（不叠开） | 「已切到Duck.ai页面…」· 标签页数=1 |",
  "| ⑦ | 快照内容随点击变化 | `before ≠ after` |",
  "",
  "变异：把 `fn()` 改回 `fn` ⇒ ①⑤⑦ 三条红（4/7 PASS），`snap` 打印为 `undefined`；恢复 ⇒ 7/7。第 ⑦ 条就是钉死「调用 vs 引用」的回归针。",
  "",
  "撤字段后重跑 `--page=popup`：`新增 0 · 消失 0 · 变差 0 · 变好 0`，`[gate] PASS`（159 条证据行，与撤之前逐条一致 —— 因为那个字段本来就没进过任何一条）。",
].join("\n");

g.note = [
  "上一轮我对「打开」这一环有过一个错误怀疑：走查记录里多平台的四条「打开」都带「新开 1 个标签页」，而登录辅助的两条没有，我当时倾向「后台可能没真建标签页」。探针 ④ 推翻了它 —— 标签页是真的（status 文案也证明 `res.success=true`），走查没记到只是 `context.pages()` 在 150ms 采样窗口内的时间差。**「没有证据」和「证据是反的」是两件事**：前者只能靠把采样做深（本探针直接问 `chrome.tabs.query`），不能靠推理补。",
  "",
  "**「采样窗口必须覆盖被测状态的转换时延」**：这条缺陷的第二版就是栽在这里 —— 判据看起来「读了正确的东西」，但那一刻的值必然还没变。凡是「点了之后过一会儿才变」的状态，用同一个 150ms 快照去测，永远只能测到「没变」。",
].join("\n");

g.updated_at = "2026-11-30";
db.updated_at = "2026-11-30T18:45:00";
fs.writeFileSync(FILE, JSON.stringify(db, null, 2) + "\n", "utf8");
console.log("N264 已定稿");
