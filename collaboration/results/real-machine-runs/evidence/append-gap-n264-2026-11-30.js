/**
 * 一次性写回脚本（2026-11-30 第九轮补证）：登记 N264 —— 修「只写不读」时又造了一个只写不读。
 */
const fs = require("node:fs");
const path = require("node:path");

const FILE = path.resolve(__dirname, "../../../../known_gaps.json");
const db = JSON.parse(fs.readFileSync(FILE, "utf8"));
if (db.gaps.some((g) => g.id === "N264")) throw new Error("N264 已存在");

db.gaps.push({
  id: "N264",
  priority: "P2",
  status: "closed",
  created_at: "2026-11-30",
  closed_at: "2026-11-30",
  title:
    "修「只写不读」时又造了一个只写不读：__ppLoginState 是函数，被当成快照对象引用；结构断言还把错误实现钉成了「正确」",
  reader:
    "任何给 popup / 任何页面加「机器可读快照」的人；以及任何用手写正则结构断言去守自己刚写的代码的人 —— 这是同一个人写判据时最容易自证的地方。",
  where: [
    "chrome-extension/public/popup.js:529 —— defineProperty(window, \"__ppLoginState\", { value: () => UIState.snapshot(...) })（值是函数，不是快照）",
    "chrome-extension/tests/real-machine/walkthrough-interaction-full.mjs:866 附近 —— snapshot() 的 loginState 字段（第一版写成 window.__ppLoginState || null）",
    "chrome-extension/tests/login-assist.test.mjs —— 第一版断言 /loginState: window\\.__ppLoginState \\|\\| null/",
    "chrome-extension/tests/real-machine/login-assist-probe.mjs —— 新增：真机探针 7 断言（含 ⑦ 快照随点击变化）",
  ],
  detail: [
    "N263 的修法是「给 `__ppLoginState` 一个真消费方：走查的 `snapshot()` 增加 `loginState` 字段」。写完我还在台账里记了「已给它真消费方」，并在 `login-assist.test.mjs` 加了一条结构断言守它。",
    "",
    "但 `__ppLoginState` 是 `defineProperty` 上去的**函数**（`value: () => UIState.snapshot(...)`），而字段写的是 `window.__ppLoginState || null` —— 拿到的是**同一个函数对象**。Playwright 序列化函数时静默丢弃，于是两个快照里这个字段都是 `undefined`，永远相同，永远不进「变化：」。全量走查 21 态 403 条，这个字段一次都没出现过。",
    "",
    "更糟的是那条结构断言：它**是我按自己的错误实现写出来的**，所以它替 bug 背了书，绿着。这是「用手写正则守自己刚写的代码」的经典自证。",
    "",
    "实测依据（变异）：把探针里的 `fn()` 改成 `fn` 后重跑 ⇒ ①⑤⑦ 三条红，且 `snap` 打印为 `undefined` —— 与走查里那个字段的状态完全一致。",
  ].join("\n"),
  impact:
    "N263 声称「登录态有了可复核的结论」，实际上没有：走查报告里永远不会有「变化：登录态」。如果这轮不再跑一次真机探针，下一轮读台账的人会以为这条链已经闭上，从而不再查它 —— 这比原来的「零消费方」更坏，因为它带着一个「已修」的标签。",
  fix: [
    "① 走查 `snapshot()` 改成**调用**函数：`typeof window.__ppLoginState === \"function\" ? window.__ppLoginState() : null`（包 try/catch，页面早期未定义时返回 null）。",
    "② 结构断言改成钉**调用形式**（带括号），并在注释里写明「第一版钉的是 `|| null`，等于替 bug 背书」。",
    "③ 新增 `tests/real-machine/login-assist-probe.mjs`：真机 7 断言，其中 ⑦ 直接比较点击前后两次快照的 JSON —— 只要有人把「调用」改回「引用」，第 ⑦ 条立刻红。",
  ].join("\n"),
  verification: [
    "`tests/real-machine/login-assist-probe.mjs` 真机 7/7 PASS（证据 `collaboration/results/real-machine-runs/evidence/LOGIN-ASSIST-CHAIN.json`）：",
    "",
    "| # | 断言 | 实测 |",
    "|---|---|---|",
    "| ① | `__ppLoginState` 是函数，调用后两站 closed | `typeof=function · duck:closed,gemini:closed` |",
    "| ② | 面板默认收起，徽标=未打开、按钮=打开 | `hidden=true` |",
    "| ③ | 折叠钮可展开、按钮可见可点 | `hidden=false · 可见=true` |",
    "| ④ | 点「打开」后状态文案=已打开，且 duck.ai 标签页真实存在 | 「已打开Duck.ai，登录后回到这里会重新检测」· tab id 1511674927 |",
    "| ⑤ | 自动重探后 duck 走到「状态未知」（探测不了≠未登录） | `unknown/状态未知 · 按钮=去登录` |",
    "| ⑥ | 再点复用同一标签页（不叠开） | 「已切到Duck.ai页面…」· 标签页数=1 |",
    "| ⑦ | 快照内容随点击变化 | `before ≠ after` |",
    "",
    "变异：把 `fn()` 改回 `fn` ⇒ ①⑤⑦ 红（4/7），`snap` 为 undefined；恢复 ⇒ 7/7。结构断言同步改为钉 `__ppLoginState()`。",
  ].join("\n"),
  note:
    "上一轮我对「打开」这一环有过一个错误怀疑：走查记录里多平台的四条「打开」都带「新开 1 个标签页」，而登录辅助的两条没有，我当时倾向「后台可能没真建标签页」。探针 ④ 推翻了它 —— 标签页是真的（status 文案也证明 `res.success=true`），走查没记到只是 `context.pages()` 在 150ms 采样窗口内的时间差。**「没有证据」和「证据是反的」是两件事**：前者只能靠把采样做深（本探针直接问 `chrome.tabs.query`），不能靠推理补。",
});

db.updated_at = "2026-11-30T18:30:00";
fs.writeFileSync(FILE, JSON.stringify(db, null, 2) + "\n", "utf8");

const arr = db.gaps;
const c = (s) => arr.filter((g) => g.status === s).length;
console.log(`总计 ${arr.length} = closed ${c("closed")} / open ${c("open")} / wontfix ${c("wontfix")}`);
