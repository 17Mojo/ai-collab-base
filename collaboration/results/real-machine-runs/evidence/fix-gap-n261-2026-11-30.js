/**
 * 一次性更正脚本（2026-11-30 第九轮）：修正 N261 的归因 —— 原先写的后果「报错会冒充页面缺陷」
 * 在本轮实测里**没有复现**（consoleErrors = 0、outboundAttempts = 0），按磁盘证据改写。
 */
const fs = require("node:fs");
const path = require("node:path");

const FILE = path.resolve(__dirname, "../../../../known_gaps.json");
const db = JSON.parse(fs.readFileSync(FILE, "utf8"));
const g = db.gaps.find((x) => x.id === "N261");
if (!g) throw new Error("找不到 N261");

g.title =
  "走查出网闸是一张靠人记着改的硬编码表：它与生产侧两份清单没有对账（duck.ai / wenxin.baidu.com 都漏在里面之外）";

g.detail = [
  "走查靠两层挡出网：`--host-resolver-rules=MAP * ~NOTFOUND`（物理层，DNS 阶段失败）与 `context.route(BLOCKED_RE)`（逻辑层，只记录不真连）。但「哪些站算外站」只有一份**硬编码数组**，与生产侧两份清单没有任何对账：",
  "",
  "- 加多平台目标（`MULTI_PLATFORM_TARGETS.hostnames`）→ 没人提醒改这张表；",
  "- 加登录辅助站（`LOGIN_ASSIST_TARGETS`）→ 同样没人提醒。",
  "",
  "2026-11-30 实测这一漏：登录辅助面板加了 duck.ai，而表里没有它。写覆盖性测试时又发现第二处 —— yiyan 的第二个 hostname `wenxin.baidu.com` 也从来不在表里，只是过去没有人从 `wenxin.` 打开过，所以从未暴露。",
  "",
  "**后果必须诚实分层**（第一次写这条时我把它写成了「报错会冒充页面缺陷」，实测并不成立）：",
  "",
  "| 层 | 是否可复现 | 证据 |",
  "|---|---|---|",
  "| 逻辑层 `outboundAttempts` 里缺它 | **是**（结构性：`route` 正则不命中就永远不记） | 本轮 `outboundAttempts` 长度 0 —— 但它对 gemini 也是 0，见下 |",
  "| 新标签页的 `net::ERR_*` 落进 `consoleErrors` | **本轮未复现** | 本轮 `--page=popup` 与全量两轮，`consoleErrors` 都是 0，而 duck.ai 当时确实不在表里、两个「打开」也确实被点了 |",
  "",
  "文件注释里记的「2026-11-25 popup 一轮攒出 101 条报错」是**有真实网络时**的现场；本机 DNS 闸先让导航失败，Chrome 的错误页没有产出 `console` 级消息，于是那条链走不到。所以本条的确定价值是「清单靠人记」这个结构性缺口，而不是「今天已经污染了报告」。",
].join("\n");

g.impact =
  "下一台**有真实网络**的机器上，新增一个外站入口却忘了往表里加一行，就会重新制造 2026-11-25 那个现场（101 条报错冒充页面缺陷）。本机能观察到的实际损失只是「证据少一行」。";

g.fix =
  "把清单抽成 `tests/real-machine/outbound-blocklist.mjs`（可被测试 import —— 走查脚本本身一 import 就真启动浏览器跑 16 分钟，任何测试都读不了它），补 `duck.ai` 与 `wenxin.baidu.com`；走查里的 `isBlockedUrl` 改为调用同一个 `matchBlocked()`，不再自建正则。";

g.verification = [
  "tests/outbound-blocklist.test.mjs 9 条：多平台四站每个 hostname 都被拦 / 每个首页 url 都被拦 / 登录辅助两站都被拦 / duck.ai 回归针（不依赖任何生产清单，防清单被整块删掉后事实失传）/ 子域算拦 / 相似域名与后缀仿冒不误拦（含「点必须转义」）/ 扩展页与 127.0.0.1 桩不误拦 / 走查脚本只剩一份清单（结构断言）/ 无重复项。",
  "",
  "变异：把 `duck.ai` 从清单里删掉 ⇒ 3 红（本站 + 回归针 + 子域）；恢复 ⇒ 9 绿。",
  "",
  "**本条不声称后果已在本机复现** —— 见 detail 的两层表。",
].join("\n");

g.note = [
  "为什么不从生产清单自动生成：两边语义不同 —— `MULTI_PLATFORM_TARGETS` 是「当前活跃、会真打开」的四站，而这张表要包含**已冻结但代码里仍留入口**的站（claude / chatgpt / kimi / qianwen / longcat）以及只做登录的 duck / gemini。自动生成会在解冻/冻结时悄悄改变拦网边界；显式声明 + 覆盖性测试才是两头都守得住的写法（与 `multi-platform-targets.js` 镜像 `ACTIVE_PLATFORM_IDS` 同一个理由）。",
  "",
  "**顺带记一个本轮观察**：全量走查的 `outboundAttempts` 是空的 ⇒ `context.route` 这一层本轮一次都没触发，出网实际上全靠 DNS 闸。「点『打开』会真的出网、所以需要逻辑层兜底」这个假设，在本机没有观测支撑。下次谁要改这两层中的任何一层，先看 `result.json` 的 `outboundAttempts` 有没有内容，别假设它一直在工作。",
].join("\n");

g.updated_at = "2026-11-30";
db.updated_at = "2026-11-30T17:55:00";
fs.writeFileSync(FILE, JSON.stringify(db, null, 2) + "\n", "utf8");
console.log("N261 已更正");
