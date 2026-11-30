/**
 * 一次性写回脚本（2026-11-30 第九轮）：把 N260 / N261 / N262 / N263 追加进 known_gaps.json。
 *
 * 留在这里是为了「台账里的结论从哪来」可复核 —— 与本目录下历次 writeback 脚本同一个约定。
 * 已跑过；重跑会因 id 已存在而抛错（有幂等保护）。
 */
const fs = require("node:fs");
const path = require("node:path");

const FILE = path.resolve(__dirname, "../../../../known_gaps.json");
const db = JSON.parse(fs.readFileSync(FILE, "utf8"));

const entries = [
  {
    id: "N260",
    priority: "P2",
    status: "closed",
    created_at: "2026-11-30",
    closed_at: "2026-11-30",
    title: "duck.ai / gemini 有 content script、有 adapter、有平台开关，但 UI 零入口：想登录只能自己敲地址栏",
    reader:
      "任何要拿到 duck.ai / gemini 登录态的人（当前就是 N231 / N232 的取证）；以及任何想「让某个站能在 UI 里打开」的人 —— 先确认它是不是被多平台白名单挡住的，别以为加个按钮就行。",
    where: [
      "chrome-extension/src/background/login-assist.js —— 新增：LOGIN_ASSIST_TARGETS / pickTab 域名边界 / probeLoginOn / PROBE_UNKNOWN",
      "chrome-extension/src/background/service-worker.js:869 —— case \"LOGIN_ASSIST_STATE\"（只问不打开）",
      "chrome-extension/src/background/service-worker.js:903 —— case \"OPEN_LOGIN_TAB\"（打开或切过去）",
      "chrome-extension/public/popup.html:517 —— #login-assist-panel（默认收起，位于 <main> 末尾）",
      "chrome-extension/public/popup.js:404 —— LOGIN_ASSIST_UI_TARGETS + render/apply/probe/open 四个函数 + __ppLoginState",
      "chrome-extension/tests/login-assist.test.mjs —— 17 条",
    ],
    detail:
      "popup 里原有的「打开 / 去登录」只有一个去向：`OPEN_PLATFORM_TAB` → `MultiPlatformExecutor.openPlatformTab()`，而那个方法对着 `MULTI_PLATFORM_TARGETS` 写死：\n\n```js\nconst target = MULTI_PLATFORM_TARGETS.find((t) => t.id === platformId);\nif (!target) throw new Error(`Unknown or frozen platform: ${platformId}`);\n```\n\n探测侧同理，`findPlatformTabs()` 只遍历白名单 adapter。\n\n于是 duck.ai / gemini 处在一个别扭的位置：`manifest.json` 的 `content_scripts.matches` 与 `host_permissions` **都覆盖它们**（`https://duck.ai/*`、`https://gemini.google.com/*`），生产 adapter 也在，设置页还有它们的平台开关 —— 唯独 UI 上没有入口。用户想登录它们只能自己在地址栏敲。\n\n这不是「少一个按钮」，而是 N231 / N232 的取证被卡住：两条 open 缺陷都要求「一个已登录的真实会话」，而拿到那个会话的唯一路径是手工敲地址栏。2026-11-30 用户明确要求：`登录 duck.ai 和 gemini 我需要在UI扩展页面实现，算是真人操作验证。`",
    impact: "两个站的登录态永远拿不到机器可读的结论 ⇒ N231（duck 回复容器未真机取证）与 N232（gemini 可用性未重新实测）无法推进；「真人登录」这件事在证据链里没有留下任何痕迹。",
    fix:
      "新增一条**独立、只做登录**的通道，不复用多平台那套：\n\n1. `src/background/login-assist.js`：`LOGIN_ASSIST_TARGETS`（duck / gemini，含 host 与首页 url）、`pickTab()`（按点分隔的域名边界挑标签页，子域算、相邻域不算）、`probeLoginOn()`（唯一的登录探测判据）、`PROBE_UNKNOWN`。\n2. `service-worker.js` 两个新分支：`LOGIN_ASSIST_STATE`（`chrome.tabs.query({})` → pickTab → PROBE_LOGIN，探测不了留 `loggedIn:null`）、`OPEN_LOGIN_TAB`（有标签页就 `tabs.update({active:true})`，否则 `tabs.create`）—— **不走 `openPlatformTab`**，也不进 `MULTI_PLATFORM_TARGETS`。\n3. `popup.html` / `popup.js`：<main> 末尾一个默认收起的「登录辅助」面板，两行（徽标 + 打开/去登录），回到 popup 自动重探。\n4. 登录判定仍由 content script 的 `PROBE_LOGIN` 做（只读 DOM，不碰 cookie），与多平台共用同一个函数。",
    verification:
      "tests/login-assist.test.mjs 17 条：pickTab 域名边界（子域算、`duck.ai.evil.com` / `notduck.ai` 不算、多标签取第一个）+ findLoginTarget 白名单外返回 null + 四个目标字段自洽 + 两条消息接线（含异步分支必须 return true）+ 打开动作不许出现 `openPlatformTab` + 前后台两份目标清单逐字一致 + **登录站不许回流进 MULTI_PLATFORM_UI_TARGETS** + 面板五个锚点与折叠接线 + 默认收起 + probeLoginOn 三条三态语义 + 两条分支共用判据（全仓 `await probeLoginOn(` 恰好 2 处、不许再手写 PROBE_LOGIN 收发）。\n\n真机走查（`--page=popup`）：popup 九态各新增 1 条 `login-assist-toggle`（全 ok），新增 `popup/登录辅助展开` 一态，其 10 条全 ok，其中两个「打开」按钮真点后 `发消息 2→3（OPEN_LOGIN_TAB）`。截图 `07-popup-登录辅助展开.png` 可见两行「Duck.ai 未打开 [打开]」「Gemini 未打开 [打开]」。",
    note: "为什么不能干脆把这两个站加进共创白名单：`MULTI_PLATFORM_TARGETS` 与真机 `ACTIVE_PLATFORM_IDS` 逐字对账，`multiplatform-unwired.test.mjs` 还断言「冻结站不许进来」；加进去等于顺手把「一次发 N 家」的语义扩到这两站，而用户要的只是**登录**。设置页的平台开关管的是「参不参与共创」，不是「能不能打开」—— 这也是为什么本条修完之后，设置页那个 duck/gemini 开关仍然只影响共创。",
  },
  {
    id: "N261",
    priority: "P2",
    status: "closed",
    created_at: "2026-11-30",
    closed_at: "2026-11-30",
    title: "走查出网闸是一张靠人记着改的硬编码表：新增 duck.ai 入口时漏拦，那个站的报错会冒充「popup 有 N 个 bug」",
    reader:
      "任何给扩展新增一个「会打开外站」的入口的人；以及任何读走查报告里「页面 JS 报错 N 条」这个数字的人 —— 先确认 N 里没有混进被漏拦的外站。",
    where: [
      "chrome-extension/tests/real-machine/outbound-blocklist.mjs —— 新增：BLOCKED_HOSTS / buildBlockedRe / matchBlocked（唯一一份清单）",
      "chrome-extension/tests/real-machine/walkthrough-interaction-full.mjs:217 —— 原来硬编码的 BLOCKED_HOSTS 与自建正则（已删）",
      "chrome-extension/tests/real-machine/walkthrough-interaction-full.mjs:266 —— context.on(\"page\") 里用 isBlockedUrl 过滤报错",
      "chrome-extension/tests/outbound-blocklist.test.mjs —— 新增 9 条",
    ],
    detail:
      "走查靠两层挡住出网：`--host-resolver-rules=MAP * ~NOTFOUND`（物理层）与 `context.route(BLOCKED_RE)`（逻辑层）。但「哪些站算外站」只有一份**硬编码数组**，没有对账：\n\n- 加多平台目标（`MULTI_PLATFORM_TARGETS`）→ 没人提醒改这张表；\n- 加登录辅助站（`LOGIN_ASSIST_TARGETS`）→ 同样没人提醒。\n\n2026-11-30 就漏了一次：登录辅助面板加了 duck.ai，而表里没有它。后果不是「多跑了一次网络」（DNS 那一层照样挡住），而是**证据分栏失效**：`context.route` 不命中 ⇒ `outboundAttempts` 里没有它；而那个新标签页打出的 `net::ERR_NAME_NOT_RESOLVED` 也不满足 `isBlockedUrl()` ⇒ 全部落进 `consoleErrors`，最终报成「popup 有 N 条页面 JS 报错」。\n\n写覆盖性测试时又发现第二处洞：`MULTI_PLATFORM_TARGETS` 里 yiyan 的第二个 hostname `wenxin.baidu.com` 也从来不在表里 —— 只是过去没有人从 `wenxin.` 打开过，所以从未暴露。",
    impact: "走查报告里最刺眼的那个数字（页面 JS 报错条数）会被测试边界自己的回声污染；读报告的人会被带去查「扩展到底哪里报错」，而实际什么都没坏。这正是 `isBlockedUrl` 注释里写过的老坑（2026-11-25 曾攒出 101 条），只是换了个入口又来一次。",
    fix:
      "把清单抽成 `tests/real-machine/outbound-blocklist.mjs`（可被测试 import，因为走查脚本本身一 import 就真启动浏览器跑 16 分钟，任何测试都读不了它），补 `duck.ai` 与 `wenxin.baidu.com`；走查里的 `isBlockedUrl` 改为调用同一个 `matchBlocked()`，不再自建正则。",
    verification:
      "tests/outbound-blocklist.test.mjs 9 条：多平台四站每个 hostname 都被拦 / 每个首页 url 都被拦 / 登录辅助两站都被拦 / duck.ai 回归针（不依赖任何生产清单，防止哪天清单被整块删掉后这条事实失传）/ 子域算拦 / 相似域名与后缀仿冒不误拦（含「点必须转义」）/ 扩展页与 127.0.0.1 桩不误拦 / 走查脚本只剩一份清单（结构断言）/ 无重复项。\n\n变异：把 `duck.ai` 从清单里删掉 ⇒ 3 红（本站 + 回归针 + 子域）；恢复 ⇒ 9 绿。",
    note: "为什么不从生产清单自动生成：两边语义不同 —— `MULTI_PLATFORM_TARGETS` 是「当前活跃、会真打开」的四站，而这张表要包含**已冻结但代码里仍留入口**的站（claude / chatgpt / kimi / qianwen / longcat）以及只做登录的 duck / gemini。自动生成会在解冻/冻结时悄悄改变拦网边界；显式声明 + 覆盖性测试才是两头都守得住的写法（与 `multi-platform-targets.js` 镜像 `ACTIVE_PLATFORM_IDS` 同一个理由）。",
  },
  {
    id: "N262",
    priority: "P2",
    status: "closed",
    created_at: "2026-11-30",
    closed_at: "2026-11-30",
    title: "默认收起的面板里的控件永远进不了走查清单：登录辅助 4 行 0 覆盖，只枚举到一个折叠按钮",
    reader:
      "任何新增「默认折叠」面板的人 —— 加完面板以为走查会覆盖它，实际一条都没测；以及任何读 `popup/初始 → N 个元素` 就以为「这个页面都测过了」的人。",
    where: [
      "chrome-extension/tests/real-machine/walkthrough-interaction-full.mjs:1015 —— 新增 STATES.popup 的 `popup/登录辅助展开`",
      "chrome-extension/tests/real-machine/walkthrough-interaction-full.mjs:968 —— 同类先例 `popup/Studio已勾选`（N205）",
    ],
    detail:
      "走查每跑一个元素之前都把页面重置回**基线态**，而基线态里登录辅助面板是关着的（`#login-assist-body[hidden]`）。于是 `#login-assist-options` 里的两行（duck / gemini 的徽标 + 「打开」按钮）和 `#login-assist-status` 从未被枚举。\n\n实测 2026-11-30：首轮 `--page=popup` 的 8 条新增**全是** `login-assist-toggle`，面板里一个元素都没有 —— 4 行零覆盖，而它们正是「真人在这里点、在这里登录」的那 4 个控件。\n\n与 N205（`#generate-studio-btn` 每次都以 disabled ⇒ warn 结案、从来没被真点过）是同一族：**判据有结构性盲区，而红绿都正常**，所以没人发现。",
    impact: "新面板「看起来测过了」（折叠按钮有覆盖、基线里也有一条），实际上唯一被测的是折叠动画。面板渲染坏掉、按钮不可点、登录态徽标不更新 —— 这些走查都看不见。",
    fix: "照 `popup/Studio已勾选` 的补法：把「前置条件满足」做成一个独立状态。新增 `popup/登录辅助展开`，`reach` 点一下 `#login-assist-toggle`，`expect` 挂在 `#login-assist-options .platform-row` 上（哪天面板改成「没检测到登录态就整块不渲染」，这一态先红，而不是静默退化成「少了一堆元素」）。",
    verification:
      "该态跑出 10 条：openSettingsBtn / refreshBtn / openPackEditorBtn / Pack 卡片 / multi-platform-toggle / studio-toggle / login-assist-toggle / 打开 ×2 / Pack 卡片，全部 ok。「打开」两条的动作为 `发消息 2→3（OPEN_LOGIN_TAB）`，是真点了、真让后台建了标签页（随后被出网闸 abort）。基线 diff：新增 18 条全 ok，变差 0、消失 0、新增非 ok 0。",
    note: "这个覆盖洞本身不是「面板写错了」，而是**判据看不见它**。所以修法不是改面板，是加一个能看见它的状态。同类盲区的通用检查法：任何 `[hidden]` / 默认收起的容器，都要问一句「它的内容在哪个状态里被枚举过」——答不上来就是零覆盖。",
  },
  {
    id: "N263",
    priority: "P2",
    status: "closed",
    created_at: "2026-11-30",
    closed_at: "2026-11-30",
    title: "登录态快照只写不读（同 N258 的病）＋ PROBE_LOGIN 的收发与判据在 service-worker 里抄了两份",
    reader:
      "任何往 popup 里加「给机器读的快照」的人；以及任何要改 `PROBE_LOGIN` 语义的人 —— 改之前先确认只有一处实现。",
    where: [
      "chrome-extension/public/popup.js:529 —— Object.defineProperty(window, '__ppLoginState', ...)",
      "chrome-extension/tests/real-machine/walkthrough-interaction-full.mjs —— snapshot() 新增 loginState 字段 + SNAP_LABEL「登录态」",
      "chrome-extension/src/background/login-assist.js:132 —— probeLoginOn(tabId, send?)",
      "chrome-extension/src/background/service-worker.js:791 / :869 —— 两个分支现在都 `await probeLoginOn(...)`",
    ],
    detail:
      "两个独立的「同一类浪费」凑在一起：\n\n**其一**：`window.__ppLoginState` 加了 `defineProperty` 之后，全仓 grep 只命中一处测试在断言「它存在」—— 没有任何真实消费方。这正是 N258 记过的形态：把证据搬到下一个内存对象，不等于让人看得见。而它本来是为「真人登录后要有机器可读的结论」准备的，不给它消费方，那句话就还是口号。\n\n**其二**：`PROBE_MULTI_PLATFORM_STATE` 与新增的 `LOGIN_ASSIST_STATE` 各自手写了一遍 `sendMessage({type:'PROBE_LOGIN'})` 的收发与「探测不了 ⇒ `loggedIn:null`」的判据。两份都有同一个易错点（把「脚本还没注入」判成「未登录」，页面会被永久标成需要登录），但那是两份**各自**保证的 —— 改一处就会漂，而漂了之后「四个共创平台」和「两个登录站」会对同一个页面给出不同结论，这在真机上极难看出来。",
    impact: "快照那边：登录态永远只活在 popup 的内存里，证据里查不到，N231/N232 那种「我登录了」的口头结论无法被复核。探测那边：一个已知的易错判据存在两份拷贝，下一次修正只改一处就会产生两份互相矛盾的登录结论。",
    fix:
      "① 抽 `probeLoginOn(tabId, send?)` 到 `login-assist.js`：`send` 可注入（单测不必起浏览器），默认走 `chrome.tabs.sendMessage`；「探测不了」统一成 `PROBE_UNKNOWN`（`loggedIn:null`）并在文档里写明为什么不能是 `false`。两个 service-worker 分支都改成一行 `await probeLoginOn(...)`。\n② 走查的 `snapshot()` 增加 `loginState: window.__ppLoginState || null`，并在 `SNAP_LABEL` 里给它中文名「登录态」—— 这样登录态变化会以「变化：登录态」出现在每条元素的证据行里。",
    verification:
      "tests/login-assist.test.mjs 新增 5 条：探测成功原样透传（并断言发的就是 `{type:'PROBE_LOGIN'}`）/ 抛错（Receiving end does not exist）⇒ null 且带原因 / `{success:false,error}` ⇒ null 且带原因 / 返回 undefined ⇒ null 不抛 / 结构断言「`await probeLoginOn(` 恰好 2 处且 service-worker 里不许再手写 PROBE_LOGIN 收发」。另加 2 条结构断言钉住「走查必须读 `__ppLoginState`」与「新字段要有中文名」。全部 17 条绿。",
    note: "为什么快照的消费方选走查而不是 popup 自己：popup 里的徽标是给人看的，快照是给**证据**看的。走查是当前唯一在真机上批量读 popup 内部状态的装置，让它读一次，就让「登录态」从「一个变量」变成「每次点击前后的差分事实」。如果将来出现别的消费方（比如一个自动判 N231 的前置脚本），那是加分，不是替代。",
  },
];

for (const e of entries) {
  if (db.gaps.some((g) => g.id === e.id)) throw new Error(`已存在 ${e.id}`);
  db.gaps.push(e);
}
db.updated_at = "2026-11-30T17:40:00";
fs.writeFileSync(FILE, JSON.stringify(db, null, 2) + "\n", "utf8");

const closed = db.gaps.filter((g) => g.status === "closed").length;
const open = db.gaps.filter((g) => g.status === "open").length;
const wontfix = db.gaps.filter((g) => g.status === "wontfix").length;
console.log(`总计 ${db.gaps.length} 条 = closed ${closed} / open ${open} / wontfix ${wontfix}`);
