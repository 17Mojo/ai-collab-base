/**
 * 变异检查（mutation check）
 *
 * ## 为什么要有这个
 *
 * 一套全绿的测试**什么都不能证明**——除非你能证明：
 * 「把被守护的那处代码改坏，对应的测试会变红」。
 *
 * 本仓的教训是具体的：110/114 全绿的模拟层矩阵，
 * 掩盖了 4 个真机上才暴露的生产缺陷（yiyan/yuanbao 的消息数被界面外壳撑大、
 * kimi/chatglm 的 isTyping 恒为 true）。绿不是因为对，是因为没测到。
 *
 * 所以这个脚本把「守护关系」本身变成可执行的：
 * 每条变异都对应一个**具体缺陷**，改坏它，必须有**具体那条测试**变红。
 *
 * ## 它怎么跑
 *
 * 对每个变异：
 *   1. 把 `tests/` 整棵树复制到一份**临时副本**里（不动工作区——
 *      就地改坏再就地还原的话，中途崩了就留下半个坏文件）；
 *   2. 在副本上把 `find` 替换成 `replace`（替换不到就直接失败——
 *      说明变异描述与代码脱节了，这本身就是一条要修的账）；
 *   3. 跑对应的测试文件；
 *   4. 要求**指定的那条测试**被报为失败（不是「随便哪条失败」）——
 *      否则测试可能在因为别的原因红，守护关系就没被真正验证；
 *   5. 还原副本。
 *
 * 临时副本放在 `chrome-extension/.mutation-tmp/` 下面而不是系统临时目录：
 * Node 靠**逐级向上**找 node_modules，放到 /tmp 就找不到 jsdom 了。
 *
 * 退出码：0 = 全部变异都被杀死；1 = 有变异存活（守护有洞）。
 *
 * ## WorkBuddy 沙箱里跑的坑（2026-11-10 实锤，2026-11-21 修完）
 *
 * 临时副本 `.mutation-tmp/` 一轮跑完会有 **300+ 个文件**。**整目录递归删**会撞上
 * WorkBuddy 的 safe-delete shim（阈值 50）⇒ 抛 `SAFE_DELETE_BULK_CONFIRM_REQUIRED`。
 *
 * ⇒ 分两处踩、两处都已修：
 *   ① **setup**（2026-11-21 上午）：286 个文件 ⇒ **整轮跑不起来**；
 *   ② **teardown**（2026-11-21 晚）：336 个文件 ⇒ 它抛在 `finally` 里，
 *      于是**结论已经算出来了，退出码却变成 1** ⇒ **门禁假红**
 *      （实测：214/214 跑完、只存活 1 条，退出码仍是 1）。
 *
 * ⇒ 现在两处都用 `removeTree()` **逐文件删**，且 teardown 的清理失败**只警告、不改结论**
 *   （`tests/real-machine/mutation-check.test.mjs` 有静态守卫钉住这两条）。
 *
 * ## ⚠️ 但「逐文件删」**并不等于清得干净**（2026-11-21 实测自我纠正）
 *
 * 守卫自己的错误日志：
 * ```
 * [safe-delete][SAFE_DELETE_BULK_CONFIRM_REQUIRED]
 * {"count":50,"threshold":50,"scope":"turn","targetCount":1}
 * ```
 * `scope:"turn"` ⇒ 阈值**按轮次累计**，不是「单次删除的批量」。
 * 第 51 个删除开始一律被拒，**哪怕一次只删一个文件**。
 *
 * ⇒ 所以「把大批量拆成小批量就不触发守卫」是**错的**（本文件此前就是这么写的）。
 *   真实的收益只有一条：**不会把进程带走**（整目录递归删会被拒到直接结束进程）。
 *   代价是：一轮跑完留下 200+ 残料是**预期行为**。
 *
 * ⇒ 因此本脚本的职责是「**结论可靠 + 如实报残留**」，不是「保证清空」。
 *   真清空需要换一轮（残料已在 `.gitignore`，且不影响 `npm test` / `eslint`）。
 *
 * ⚠️ **不要**用 `CODEBUDDY_SAFE_DELETE_ENABLED=0` 去「拿干净的 0」：
 *    那关掉的是**整个**守卫。
 *
 * 用法：node tests/real-machine/mutation-check.mjs
 */

import {
  readFileSync,
  writeFileSync,
  renameSync,
  existsSync,
  cpSync,
  mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { classifyBaseline, syntaxErrorOf } from "./mutation-baseline.mjs";

import { removeTree } from "./fs-remove-tree.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const TESTS_ROOT = resolve(HERE, "..");
const EXT_ROOT = resolve(TESTS_ROOT, "..");
const TMP_ROOT = join(EXT_ROOT, ".mutation-tmp");

/**
 * 删掉一棵树，**逐个文件删**而不是整目录删。
 *
 * ## 为什么不用 `rmSync(dir, {recursive:true})`
 *
 * WorkBuddy 沙箱的 safe-delete shim 对**单次删除操作的目标路径**做批量判定：
 * 目标是目录时，它数该目录下的文件数，超过阈值（50）就报
 * `SAFE_DELETE_BULK_CONFIRM_REQUIRED` 并**退出进程**
 * （2026-11-21 实测：`.mutation-tmp` 有 286 个文件 ⇒ 被拦 ⇒ 整轮变异检查挂掉）。
 *
 * ## 为什么不用「整体禁用守卫」
 *
 * `CODEBUDDY_SAFE_DELETE_ENABLED=0` 能一键绕过，但它**关掉的是整个守卫**；
 * 本仓的既定态度是「如实记录失败而不是禁用守卫」。
 *
 * ## 实现搬到 `fs-remove-tree.mjs` 了（2026-11-21）
 *
 * 原先是本文件里的一个内部函数，两个 `catch {}` 都是空的 ⇒ **删不掉就当没发生**。
 * 实测代价：全量跑 `EXIT=0`、`214/214` 全杀，可 `.mutation-tmp/` 里**还剩 238 个文件**。
 *
 * ⇒ 现在它返回 `{removed, failed, failures}`，**两处调用都必须看 `failed`**，
 *   并把「没清干净」打到控制台上。行为测试见
 *   `tests/real-machine/remove-tree-guard.test.mjs`。
 */

/**
 * 变异清单。
 *
 * 每条写清：改坏哪一处、对应哪个真实缺陷、哪条测试必须因此变红。
 * `expectTest` 必须是**具体测试名**——只要求「有测试失败」是不够的。
 */
const MUTATIONS = [
  // ── L2 判定逻辑 ──────────────────────────────────────────────
  {
    name: "把「计数增长」从 > 改成 >=（判定报告位）",
    why: "生产口径是严格大于；报告位改成 >= 会把「一条都没多」谎报成 countGrew",
    target: "real-machine/l2-model.mjs",
    find: "usable.some((s) => s.messageCount > initial)",
    replace: "usable.some((s) => s.messageCount >= initial)",
    testFile: "real-machine/l2-model.test.mjs",
    expectTest: "生成中解除但计数没涨",
  },
  {
    name: "把「计数增长」从 > 改成 >=（重放放行位）",
    why: "重放放行位改成 >= 会把「一条都没多」的稳定正文时间线误判为已回复——这就是「误判为已回复」的产生点",
    target: "real-machine/l2-model.mjs",
    find: "countGrew: s.messageCount > initial,",
    replace: "countGrew: s.messageCount >= initial,",
    testFile: "real-machine/l2-model.test.mjs",
    expectTest: "生成中解除但计数没涨",
  },
  {
    name: "把「不在生成中」这个条件去掉",
    why: "去掉后稳定窗一到就返回，不管还在不在生成中——思考停顿期就会提前取走半截正文，这正是 isTyping 选错时的真实故障模式",
    target: "real-machine/l2-model.mjs",
    find: "if (state.ready && s.isTyping === false) {",
    replace: "if (state.ready) {",
    testFile: "real-machine/l2-model.test.mjs",
    expectTest: "计数涨了但 isTyping 恒为 true",
  },
  {
    name: "基准不再取生产启动那一刻的计数",
    why: "退回用第一个采样做基准，中间落进一条消息就会被误判为「没增长」",
    target: "real-machine/l2-model.mjs",
    find: "typeof baselineCount === \"number\"",
    replace: "false",
    testFile: "real-machine/l2-model.test.mjs",
    expectTest: "基准取生产启动那一刻的计数",
  },
  {
    name: "生产取到的正文非空判定恒为真",
    why: "恒为真会让「等待成功但正文是空」这种缺陷被判为通过",
    target: "real-machine/l2-model.mjs",
    find: "productionContentNonEmpty: Boolean(prodResult && (prodResult.content || \"\").trim().length > 0),",
    replace: "productionContentNonEmpty: true,",
    testFile: "real-machine/l2-model.test.mjs",
    expectTest: "productionContentNonEmpty 揪出抽取断链",
  },
  {
    name: "证据文件不再脱敏",
    why: "真实会话正文会进 git 仓库，不脱敏等于把个人信息公开",
    target: "real-machine/l2-model.mjs",
    find: "lastContent: typeof s.lastContent === \"string\" ? sanitizeText(s.lastContent) : \"\",",
    replace: "lastContent: typeof s.lastContent === \"string\" ? s.lastContent : \"\",",
    testFile: "real-machine/l2-model.test.mjs",
    expectTest: "证据文件里正文被脱敏",
  },
  {
    name: "证据文件谎称脚本发过消息",
    why: "sendsMessages 是给审阅者看的机器可读声明，写错等于伪造证据",
    target: "real-machine/l2-model.mjs",
    find: "sendsMessages: false,",
    replace: "sendsMessages: true,",
    testFile: "real-machine/l2-model.test.mjs",
    expectTest: "证据文件里正文被脱敏",
  },
  {
    name: "一致位恒为真",
    why: "一致性是发现「生产结果与时间线对不上」的唯一信号",
    target: "real-machine/l2-model.mjs",
    find: "consistent: settled === (resolveAtIndex !== null),",
    replace: "consistent: true,",
    testFile: "real-machine/l2-model.test.mjs",
    expectTest: "生产结果与时间线重放不一致时",
  },
  {
    name: "--i-will-send 闸门失效",
    why: "没有这个闸门，误跑一次就会在真站上发出一条真实消息",
    target: "real-machine/l2-model.mjs",
    find: "} else if (raw === \"--i-will-send\") {\n      args.iWillSend = true;",
    replace: "} else if (raw === \"--i-will-send\") {\n      args.iWillSend = false;",
    testFile: "real-machine/l2-model.test.mjs",
    expectTest: "--i-will-send 会打开发送闸门",
  },

  // ── 消息计数模型（两条不变量）────────────────────────────────
  {
    name: "「命中元素必须无文本」这条硬伤判定阈值收紧到永不触发",
    why: "去掉后 Yiyan 的 _chat-container_ 这类界面外壳会被当成消息，计数被撑起来",
    target: "real-machine/message-model.mjs",
    find: ".filter((x) => (x.textLength ?? 0) > 0)",
    replace: ".filter((x) => (x.textLength ?? 0) > 9999)",
    testFile: "real-machine/message-model.test.mjs",
    expectTest: "命中界面外壳（Yiyan 的 _chat-container_）",
  },
  {
    name: "去掉「空闲即不忙」这条硬伤判定",
    why: "去掉后 isTyping 恒为 true 的平台会被判为合格，而每次发送都必然超时",
    target: "real-machine/message-model.mjs",
    find: "if (typing === true) {",
    replace: "if (false) {",
    testFile: "real-machine/message-model.test.mjs",
    expectTest: "空闲页上 isTyping 为 true",
  },

  // ── 脱敏器 ──────────────────────────────────────────────────
  {
    name: "class 属性重新开始做长随机串脱敏",
    why: "CSS Module 的哈希类名是结构不是令牌，误脱敏会毁掉选择器的命中依据",
    target: "real-machine/sanitize.mjs",
    find: "if (STRUCTURAL_ATTRS.has(String(name).toLowerCase())) {",
    replace: "if (false) {",
    testFile: "real-machine/sanitize.test.mjs",
    expectTest: "class 属性不做长随机串脱敏",
  },
  {
    name: "邮箱规则失效",
    why: "真实 DOM 快照要进 git 仓库，邮箱漏出去就是个人信息泄露",
    target: "real-machine/sanitize.mjs",
    find: "/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}/g",
    replace: "/(?!x)x/g",
    testFile: "real-machine/sanitize.test.mjs",
    expectTest: "邮箱被替换",
  },

  // ── 千问 adapter 的选择器（2026-10-25 真机实测 B-3）────────────
  //
  // 下面 6 条全部打在**生产源码**上（target 以 "src/" 开头）：
  // 原选择器在千问自己的 56 个资源 / 15.45 MB 里一次都没出现过（普查见
  // tests/real-machine/evidence/qianwen-asset-census.json），
  // 而千问的会话 DOM 采不到（需要已登录 profile），所以只能靠
  // 「从站点产物推导的契约 fixture」来守——那套 fixture 一旦没人守，
  // 生产选择器就会重新漂回那些命中 0 个的类名，而且**不会有人发现**。
  {
    name: "把千问的消息选择器退回宽松的 [class*=\"message\"]",
    why: "宽松选择器会命中 message-list-container 这类界面外壳，消息数被撑大（yiyan/yuanbao 的同款病）",
    target: "src/platforms/qianwen-adapter.js",
    find: "    'div.answer-text.md-text-card',",
    replace: "    '[class*=\"message\"]',",
    testFile: "real-machine/qianwen-contract.test.mjs",
    expectTest: "消息数只算答案卡",
  },
  {
    name: "把千问的正文选择器退回只取第一段",
    why: "只取 .qk-md-text 只能拿到 markdown 的第一段，多段落答案被截断",
    target: "src/platforms/qianwen-adapter.js",
    find: "    '.qk-markdown',",
    replace: "    '.qk-md-text',",
    testFile: "real-machine/qianwen-contract.test.mjs",
    expectTest: "答案正文取整个 markdown 容器",
  },
  {
    name: "把千问的发送按钮选择器退回依赖本地化文案",
    why: "aria-label 随界面语言变（站点词典 sendMessage = 发送消息 / 傳送訊息），英文界面下必然落空",
    target: "src/platforms/qianwen-adapter.js",
    find: "    'button[data-session-switch-target=\"send-query\"]',\n",
    replace: "",
    testFile: "real-machine/qianwen-contract.test.mjs",
    expectTest: "发送按钮靠稳定属性命中",
  },
  {
    name: "把千问的「停止回答」选择器改坏",
    why: "生成中的信号是输入区那个「停止回答」按钮；认不出来就会在回复没写完时提前返回",
    target: "src/platforms/qianwen-adapter.js",
    find: "    'button[aria-label*=\"停止回答\"]',",
    replace: "    'button[aria-label*=\"发送消息\"]',",
    testFile: "real-machine/qianwen-contract.test.mjs",
    expectTest: "识别停止回答按钮",
  },
  {
    name: "把千问的「接收中卡片」选择器改坏",
    why: "等待首个 token 期间是接收中点点点卡片，它必须能被认成生成中",
    target: "src/platforms/qianwen-adapter.js",
    find: "    'div.answer-receiving-card',",
    replace: "    'div.answer-receiving-card-typo',",
    testFile: "real-machine/qianwen-contract.test.mjs",
    expectTest: "只有接收中卡片",
  },
  {
    name: "把千问正文的「先看元素自身」这一步去掉",
    why: "markdown 容器与答案卡是同一个元素时，只查后代会漏掉它，退到 .qk-md-text 就只拿到第一段",
    target: "src/platforms/qianwen-adapter.js",
    find: "      const self = element.matches?.(sel) ? element : null;",
    replace: "      const self = null;",
    testFile: "real-machine/qianwen-contract.test.mjs",
    expectTest: "markdown 容器与答案卡是同一个元素时也能取到完整正文",
  },

  // ── 后台 ↔ 内容脚本 的消息协议 ──────────────────────────────
  //
  // 2026-10-25 查 Pack 执行链路时发现的那条断线：后台发 SEND_TO_AI，
  // 内容脚本没有分支处理 ⇒ 消息发出去没人接 ⇒ AI 步骤拿到空值却被
  // 当成成功 ⇒ Pack「执行成功」但产物是空的。
  //
  // 这条变异把分支删掉，用同一条测试证明「真删了就会红」——
  // 否则这条修复只是一次「看着对」的接线，没有证据。
  //
  // 🔧 2026-11-11：锚点从「整段 handler 文本」改成「只改 case 标签」。
  // 原锚点是一段 8 行的 find 字面量，只要 handler 内部改一行（本轮就改了超时取值），
  // 锚点就悄悄失配——变异器会把它记成「存活」，看起来像守护有洞，实际是锚点漂移。
  // 改 case 标签只需一行，语义同样是「这条消息没人认了」，但不会随实现细节漂。
  //
  // 🔧 2026-11-25：**「存活」有三种成因，不是两种**。
  //
  //   ① 守护有洞 —— 断言罩不住这段代码。该去补断言。
  //   ② 锚点漂移 —— find 在文件里根本找不到。该去改锚（已被归入 invalidAnchors）。
  //   ③ **同一行为有两份实现** —— 变异只打掉其中一份，另一份还在顶着，测试自然不红。
  //
  // 第 ③ 类是本轮实测踩到的：给「刷新后恢复选中」写了 `restoredRadio.checked = true`，
  // 但紧接着调用的 `selectPack()` 内部 `markSelectedPack()` 也在设 `radio.checked`。
  // 把那行变异掉，测试全绿 ⇒ 报「存活」。结论不是「断言有洞」，而是**那行本来就是冗余的**，
  // 删掉它让勾选只剩一处实现，锚改成变异整个恢复分支才杀得死。
  //
  // ⇒ 遇到「存活」先问三句：断言看的是不是这个行为？find 真的命中了吗？
  //   这段逻辑是不是别处也写了一遍？
  {
    name: "把内容脚本的 SEND_TO_AI 分支删掉",
    why: "后台的 AI 步骤靠它才能拿到 AI 的回复；删了 Pack 执行链路就断",
    target: "src/content/content-script.js",
    find: '      case "SEND_TO_AI":\n',
    replace: "",
    testFile: "extension-wiring.test.mjs",
    expectTest: "Pack 的 AI 步骤发的那条消息",
  },
  {
    name: "把内容脚本的 SEND_TO_AI 改成不注入文本",
    why: "不注入就等于什么都没发出去，AI 会答非所问",
    target: "src/content/content-script.js",
    find: "  await handleInjectText(prompt);\n",
    replace: "",
    testFile: "extension-wiring.test.mjs",
    expectTest: "提示词进了输入框",
  },
  {
    name: "执行器不再从 storage 同步 Pack",
    why: "Pack 的事实源是 storage 不同步就是 'Pack not found'——用户点执行只会看到这一句",
    target: "src/background/service-worker.js",
    find: "  return packExecutor.replacePacks(packs);",
    replace: "  return packExecutor.replacePacks([]);",
    testFile: "extension-wiring.test.mjs",
    expectTest: "storage 里的 Pack 要能被执行器找到并执行",
  },
  {
    name: "popup 又用回不存在的 pack.id",
    why: "Pack 的 id 在 metadata.pack_id 里；用 pack.id 会渲染出 data-id=\"undefined\"",
    target: "public/popup.js",
    find:
      "        const id = pack.metadata?.pack_id || '';",
    replace: "        const id = pack.id || '';",
    testFile: "extension-wiring.test.mjs",
    expectTest: "popup 渲染出来的 data-id",
  },
  {
    name: "导入 Pack 的 ID 判据退回双轨",
    why: "IMPORT_PACKS 一旦又放行顶层 pack_id，就会出现「导入报成功、UI 列得出、点运行必 Pack not found」——中间只有 console.warn 一条线索；而且报错文案写着「缺少 metadata.pack_id」，判据却认 pack.pack_id，文案与行为自相矛盾",
    target: "src/background/service-worker.js",
    find: "            const packId = pack?.metadata?.pack_id;",
    replace: "            const packId = pack?.metadata?.pack_id || pack.pack_id;",
    testFile: "pack-import-gate.test.mjs",
    expectTest: "只带顶层 pack_id 的 Pack 必须被拒，且报错指出缺 metadata.pack_id",
  },
  {
    name: "public 下的脚本里写坏一个语法",
    why: "vite 对 public/ 是原样复制，语法错不会被构建发现——会一路发到用户手里",
    intendsSyntaxError: true, // 这条锚验的就是「语法门」本身，别让语法自检拦住它
    target: "public/popup.js",
    find: "const packList = document.getElementById('packList');",
    replace: "const packList = document.getElementById('packList');)",
    testFile: "extension-wiring.test.mjs",
    expectTest: "public/ 下的脚本必须语法正确",
  },
  {
    name: "AI 步骤退回广播（不再定向到标签页）",
    why:
      "广播会让用户开着几个 AI 页面就收到几次提示词——" +
      "第一次用的人看到的是「这扩展在乱发消息」",
    target: "src/background/pack-executor.js",
    find: "    if (targetTabId !== null && targetTabId !== undefined) {",
    replace: "    if (false) {",
    testFile: "extension-wiring.test.mjs",
    expectTest: "AI 步骤要发到指定标签页",
  },
  {
    name: "后台不再把目标标签页传给执行器",
    why: "目标标签页一路传到执行器才有意义，中间断一截就退回广播",
    target: "src/background/service-worker.js",
    find: "              { tabId: message.tabId ?? null },",
    replace: "              {},",
    testFile: "extension-wiring.test.mjs",
    expectTest: "后台要把目标标签页一路传到 AI 步骤",
  },
  {
    name: "popup 不再把当前标签页告诉后台",
    why: "popup 拿不到 tabId，后台就只能广播",
    target: "public/popup.js",
    find: "      type: 'EXECUTE_PACK',\n      packId,\n      tabId,\n      input: input || {}",
    replace: "      type: 'EXECUTE_PACK',\n      packId,\n      tabId: null,\n      input: input || {}",
    testFile: "extension-wiring.test.mjs",
    expectTest: "popup 要把用户当前所在的标签页告诉后台",
  },
  {
    name: "popup 不再打开 Pack 编辑器",
    why: "popup 是外部用户看到的第一屏；没有导入入口就卡在第一步",
    target: "public/popup.js",
    find: "  const target = 'pack-editor.html?from=popup';",
    replace: "  const target = 'about:blank';",
    testFile: "extension-wiring.test.mjs",
    expectTest: "popup 必须有「导入 Pack」的入口",
  },
  {
    name: "getURL 退回嵌套布局",
    why:
      "产物是扁平布局，getURL('public/...') 在装好的扩展里 404；" +
      "「导入 Pack」「风格编辑器」直接断掉",
    target: "public/pack-editor.js",
    find: "chrome.runtime.getURL('settings.html')",
    replace: "chrome.runtime.getURL('public/settings.html')",
    testFile: "extension-wiring.test.mjs",
    expectTest: "代码里 getURL 指到的页面，在构建产物里必须真的存在",
  },
  {
    name: "把交付给外部用户的冒烟 Pack 的提示词改掉",
    why:
      "外部用户拿到的就是这份 Pack；提示词一旦对不上，AI 复述的" +
      "就不是指南里写的那句，「冒烟自检通过」的判据整个失效",
    target: "packs/examples/external-user-smoke.json",
    find: "请只回复这一句话，不要添加任何其他内容：你好，Prompt Pack 冒烟自检通过。",
    replace: "随便说点什么",
    testFile: "extension-wiring.test.mjs",
    expectTest: "交付给外部用户的那个冒烟 Pack",
  },
  {
    name: "D5 解包退回（定向标签页路径返回整个信封）",
    why:
      "D5 之前 _executeAIStep 把整条回话信封原样返回，" +
      "于是 final_content 里是 6 个 [object Object]——用户看到的成品正文是一串占位符。" +
      "修法是只取 response.result.content；退回去就等于把这个缺陷放回来",
    target: "src/background/pack-executor.js",
    find:
      "      assertUsableAIContent(content, step, targetTabId, {\n" +
      "        baselineCount: response?.result?.baselineCount,\n" +
      "        baselineContent: response?.result?.baselineContent,\n" +
      "      });\n" +
      "      return content;",
    replace: "      return response;",
    testFile: "pack-step-types.test.mjs",
    expectTest: "_executeAIStep 解包回复内容，output 全为文本且无 [object Object]",
  },
  {
    name: "D5 解包退回（广播路径返回整个信封）",
    why:
      "同上，但走的是「没有目标标签页」那条广播分支——" +
      "两条 return 都得守，只守一条等于 D5 只修了一半",
    target: "src/background/pack-executor.js",
    find:
      "    assertUsableAIContent(content, step, null, {\n" +
      "      baselineCount: response?.result?.baselineCount,\n" +
      "      baselineContent: response?.result?.baselineContent,\n" +
      "    });\n" +
      "    return content;",
    replace: "    return response;",
    testFile: "extension-wiring.test.mjs",
    expectTest: "没有目标标签页时才广播，并且要标明是广播",
  },

  // ── 内容稳定性等待 + 碎片判失败（2026-11-04 千问真机实锤）──────
  //
  // 真机首跑 8 步 Pack 全部「成功」而产物是 7 段 '收到，' 碎片 + 1 个空串：
  // 旧判据「消息数增加 且 不在生成中」在流式开口瞬间就放行。
  // 下面三条变异分别把三道新闸门拆掉，证明测试真的守着它们。
  {
    name: "碎片/空内容判定失效（恒可用）",
    why: "'收到，' 这种流式开头碎片冒充完成的回复；闸门失效就等于把缺陷放回来",
    target: "src/utils/wait-policy.js",
    find: "  return text.length >= minLen;",
    replace: "  return true;",
    testFile: "external-user-path.test.mjs",
    expectTest: "AI 步骤取回流式开头碎片时，整个 Pack 必须失败",
  },
  {
    name: "空内容也判完成",
    why: "空串是「还没开始流」（千问实跑里 step_6 的空产物就是这么来的），判完成就会把空串当回复取走",
    target: "src/utils/wait-policy.js",
    find: "text.length > 0 && nextLastChangeAt != null",
    replace: "true && nextLastChangeAt != null",
    testFile: "wait-policy.test.mjs",
    expectTest: "空内容永不判完成（防把流式开头当回复）",
  },
  {
    name: "稳定窗口失效（内容一出现就算完成）",
    why: "退回「内容非空即完成」就又变成太早成功——流式开头恰好是非空的",
    target: "src/utils/wait-policy.js",
    find: "now - nextLastChangeAt >= stableMs;",
    replace: "true;",
    testFile: "wait-policy.test.mjs",
    expectTest: "内容还在变化时不判完成",
  },

  // ── 第二轮：生成中状态行 + 抽取契约 + 阈值/稳定窗（2026-11-04）────
  //
  // 真机第二轮（清缓存干净复跑）实锤的三重绕过：ack 混入状态条文本
  // 25–41 字压线过 20 字闸、稳定窗在「努力工作中」思考停顿里放行、
  // 抽取 fallback 把状态条当正文。下面六条变异把六道新闸门逐个拆掉。
  {
    name: "千问生成中状态行选择器被删（努力工作中不被认出）",
    why:
      "「✨ 努力工作中 用时N秒」是 claw-desktop-main.js 状态行按钮的 " +
      "data-status=working——删掉它就是在思考停顿期盲放行，抓走的全是 ack",
    target: "src/platforms/qianwen-adapter.js",
    find: "    'button[data-status=\"working\"]',\n",
    replace: "",
    testFile: "real-machine/qianwen-contract.test.mjs",
    expectTest: "生成中状态行（data-status=working）也判定 isTyping()",
  },
  {
    name: "adapter-utils 抽取契约收紧失效（恢复全卡回退）",
    why: "回退整卡 textContent 就会把「正在思考中/努力工作中」状态条混进正文（真机第二轮 step_2/3 污染实锤）",
    target: "src/platforms/adapter-utils.js",
    find: "  if (contentSelectors.length > 0) return '';",
    replace: "  if (contentSelectors.length > 0) return messageElement.textContent?.trim() || '';",
    testFile: "real-machine/qianwen-contract.test.mjs",
    expectTest: "extractMessageContent 同样不许回退整卡文本",
  },
  {
    name: "adapter-utils 自身匹配被删（容器=正文同体丢段落）",
    why: "只查后代会漏掉「容器本身就是 markdown」的形态，退回全卡文本又把状态条带进来",
    target: "src/platforms/adapter-utils.js",
    find: "    const self = messageElement.matches?.(selector) ? messageElement : null;",
    replace: "    const self = null;",
    testFile: "real-machine/qianwen-contract.test.mjs",
    expectTest: "extractMessageContent 先看元素自身再查后代",
  },
  {
    name: "千问 _extractContent 契约收紧失效（恢复全卡回退）",
    why: "与 adapter-utils 同步的另一半——只堵一处等于没堵",
    target: "src/platforms/qianwen-adapter.js",
    find:
      "      if (el) return el.textContent.trim();\n" +
      "    }\n" +
      '    return "";',
    replace:
      "      if (el) return el.textContent.trim();\n" +
      "    }\n" +
      "    return element.textContent?.trim() || \"\";",
    testFile: "real-machine/qianwen-contract.test.mjs",
    expectTest: "选择器未命中时不许回退整卡文本（状态条不许混进正文）",
  },
  {
    name: "碎片阈值回退（50→20）",
    why: "20 分不开 ack 与正文——真机第二轮 ack 带主题词 20–26 字、混状态条 25–41 字全部压线过闸",
    target: "src/utils/wait-policy.js",
    find: "export const MIN_AI_CONTENT_LENGTH_DEFAULT = 50;",
    replace: "export const MIN_AI_CONTENT_LENGTH_DEFAULT = 20;",
    testFile: "external-user-path.test.mjs",
    expectTest: "污染 ack 混入状态条文本也不许冒充正文",
  },
  {
    name: "稳定窗回退（8s→4s）",
    why: "4 秒窗在「努力工作中」思考停顿里被误判成生成结束（真机第二轮复跑 6/7 产出是 ack 的直接原因）",
    target: "src/utils/wait-policy.js",
    find: "export const STABLE_MS_DEFAULT = 8000;",
    replace: "export const STABLE_MS_DEFAULT = 4000;",
    testFile: "wait-policy.test.mjs",
    expectTest: "默认稳定窗是 8 秒：5 秒定格不算完成，8 秒才算（防思考停顿误判）",
  },
  {
    name: "popup 产出渲染被删（N13 复发：只报状态丢产出）",
    why: "executePack 只写「执行成功」就丢掉 response.result.output——外部用户点了运行拿不到任何产物（台账 N13 原始缺陷）",
    target: "public/popup.js",
    find: "const count = renderOutputs(response.result?.output);",
    replace: "const count = 0;",
    testFile: "extension-wiring.test.mjs",
    expectTest: "popup 执行成功必须展示产出",
  },
  {
    name: "产出渲染回退 innerHTML（模型文本注入面）",
    why: "产出是不可信的模型文本，走 innerHTML 就是给 popup 开注入面（台账 N2 同类）",
    target: "public/popup.js",
    find: "body.textContent = text;",
    replace: "body.innerHTML = text;",
    testFile: "extension-wiring.test.mjs",
    expectTest: "产出文本必须走 textContent",
  },
  {
    name: "复制按钮丢字段（复制不到全文）",
    why: "复制按钮必须把该字段全文（不是片段/空串）写进剪贴板",
    target: "public/popup.js",
    find: "copyOutputField(btn.dataset.copyField);",
    replace: "copyOutputField('');",
    testFile: "extension-wiring.test.mjs",
    expectTest: "产出复制按钮把该字段全文放进剪贴板",
  },
  {
    name: "导出 JSON 丢产出（导出空对象）",
    why: "导出必须是全量产出 JSON——导出空对象等于换了个姿势丢产物",
    target: "public/popup.js",
    find: "const json = JSON.stringify(payload, null, 2);",
    replace: "const json = JSON.stringify({}, null, 2);",
    testFile: "extension-wiring.test.mjs",
    expectTest: "导出 JSON 按钮产出全量产出 JSON",
  },
  {
    name: "generic 等待回退旧判据（太早成功复辟）",
    why: "「计数增长且不在生成中」在流式第一帧就返回——台账 N14 太早成功的原始判据",
    target: "src/platforms/adapter-utils.js",
    find: "if (state.ready && !isTyping()) {",
    replace: "if (messages.length > initialCount && !isTyping()) {",
    testFile: "adapter-wait.test.mjs",
    expectTest: "内容没稳住不许返回",
  },
  {
    name: "基类委托被改空（钩子全文丢失）",
    why: "waitForResponse 必须把 _extractContent 钩子的全文带回来——带不回全文等于取回断链",
    target: "src/platforms/adapter.js",
    find: "extractContent: (el) => this.extractMessage(el),",
    replace: "extractContent: () => \"\",",
    testFile: "adapter-wait.test.mjs",
    expectTest: "基类 waitForResponse 必须走 _extractContent 钩子取全文",
  },
  {
    name: "抽取钩子优先级丢失（兜底吞掉子类抽取）",
    why: "子类 _extractContent 是抽取第一优先——被兜底吞掉就是各平台抽取细节全丢",
    target: "src/platforms/adapter.js",
    find: "if (typeof this._extractContent === 'function') return this._extractContent(element);",
    replace: "if (false) return this._extractContent(element);",
    testFile: "adapter-wait.test.mjs",
    expectTest: "基类 waitForResponse 必须走 _extractContent 钩子取全文",
  },
  {
    name: "l2-model 重放回退旧口径（重放与生产分叉）",
    why: "观测器重放必须走 sampleWaitState 同一判据——回退旧口径就又造出第二把尺子",
    target: "real-machine/l2-model.mjs",
    find: "if (state.ready && s.isTyping === false) {",
    replace: "if (s.messageCount > initial && s.isTyping === false) {",
    testFile: "real-machine/l2-model.test.mjs",
    expectTest: "内容持续在变的流式时间线不许判成功",
  },

  // ── typingIndicator 普查证据（2026-11-04 五平台零发送静态普查）──
  {
    name: "Kimi 生成中状态行选择器被删",
    why: "segment-generate-tip 是服务端状态机 tips 文案流的渲染载体——删掉它，思考停顿期 isTyping 盲放行（N14 同类缺陷）",
    target: "src/platforms/kimi-adapter.js",
    find: "    \".segment .segment-generate-tip\",\n",
    replace: "",
    testFile: "typing-indicator-contract.test.mjs",
    expectTest: "Kimi：segment-generate-tip 生成中状态行",
  },
  {
    name: "Kimi 通用加载组件被误收进 typingIndicator",
    why: "core-spiral-loading 在历史列表/文件卡多处复用——收进来空闲页恒 true ⇒ 每次等待必超时",
    target: "src/platforms/kimi-adapter.js",
    find: "    \".send-button-container.stop\",\n",
    replace: "    \".send-button-container.stop\",\n    \".core-spiral-loading\",\n",
    testFile: "typing-indicator-contract.test.mjs",
    expectTest: "core-spiral-loading（历史/文件卡复用，无 role=status）不许算生成中",
  },
  {
    name: "ChatGLM 停止按钮选择器丢掉 button 标签限定",
    why: "div.sensitive[ga-data=\"stop\"] 是内容安全敏感态同名属性——不加 button 限定就误命中，敏感页恒 true",
    target: "src/platforms/chatglm-adapter.js",
    find: "    'button[ga-data=\"stop\"]',\n",
    replace: "    '[ga-data=\"stop\"]',\n",
    testFile: "typing-indicator-contract.test.mjs",
    expectTest: "div.sensitive[ga-data=stop]（内容安全敏感态）不许算生成中",
  },
  {
    name: "ChatGLM 停止回答按钮选择器被删",
    why: "StopGenerator 的 button ga-data=stop 是「生成中⇔存在」的最强信号——删掉它，太早成功闸破防",
    target: "src/platforms/chatglm-adapter.js",
    find: "    'button[ga-data=\"stop\"]',\n",
    replace: "",
    testFile: "typing-indicator-contract.test.mjs",
    expectTest: "ChatGLM：button ga-data=stop 停止回答按钮",
  },
  {
    name: "文心 thinking-loading 自定义元素选择器被删",
    why: "「正在思考」加载行挂自定义元素 thinking-loading 上——删掉标签选择器，思考期盲放行",
    target: "src/platforms/yiyan-adapter.js",
    find: "    \"thinking-loading\",\n",
    replace: "",
    testFile: "typing-indicator-contract.test.mjs",
    expectTest: "文心：thinking-loading 自定义元素",
  },
  {
    name: "文心 停止回答按钮选择器被删",
    why: "answer-generate-state-button[data-module=stop] 是生成中⇔存在的判定——删掉就退回猜测类名时代",
    target: "src/platforms/yiyan-adapter.js",
    find: "    '.answer-generate-state-button[data-module=\"stop\"]',\n",
    replace: "",
    testFile: "typing-indicator-contract.test.mjs",
    expectTest: "文心：停止回答按钮（answer-generate-state-button",
  },
  {
    name: "LongCat 停止生成按钮选择器被删",
    why: "stop-generate 仅 LOADING||OUTPUT 挂载——覆盖思考全期，删掉后流式中途盲放行",
    target: "src/platforms/longcat-adapter.js",
    find: "    '[class*=\"stop-generate\"]',\n",
    replace: "",
    testFile: "typing-indicator-contract.test.mjs",
    expectTest: "LongCat：stop-generate 停止生成按钮",
  },
  {
    name: "LongCat reason-title 排除决策被撤销",
    why: "reason-title 思考完成后元素保留（文案变『已深度思考』）——收进来 isTyping 恒 true ⇒ 每次必超时",
    target: "src/platforms/longcat-adapter.js",
    find: "    '[class*=\"loading-dot-box\"]',\n",
    replace: "    '[class*=\"reason-title\"]',\n    '[class*=\"loading-dot-box\"]',\n",
    testFile: "typing-indicator-contract.test.mjs",
    expectTest: "思考完成后的 reason-title（文案变『已深度思考』）不许算生成中",
  },
  {
    name: "元宝 data-conv-outputting 状态属性选择器被删",
    why: "data-conv-speaker=ai + data-conv-outputting=true 是无哈希状态属性（最强信号）——删掉就退回宽泛类名",
    target: "src/platforms/yuanbao-adapter.js",
    find: "    '[data-conv-speaker=\"ai\"][data-conv-outputting=\"true\"]',\n",
    replace: "",
    testFile: "typing-indicator-contract.test.mjs",
    expectTest: "元宝：data-conv-outputting 状态属性",
  },
  // ── N3/N4：pack 执行器输入护栏与变量序列化（2026-11-05）──────
  {
    name: "N3：必填空串/纯空白检查被删",
    why: "空串被当齐备 ⇒ popup 留空提交照样放行，残句提示词（「主题：。」）出城——N3 缺陷的产生点",
    target: "src/background/pack-executor.js",
    find: '      if (typeof value === "string" && value.trim() === "") return true;\n',
    replace: "",
    testFile: "pack-step-types.test.mjs",
    expectTest: "_executeStep 拒绝 required_fields 缺失",
  },
  {
    name: "N4：模板变量值序列化被绕过",
    why: "对象值直接进 replace ⇒ 隐式 ToString ⇒ [object Object] 进提示词——N4 缺陷的产生点",
    target: "src/background/pack-executor.js",
    find: "          this._stringifyVarValue(key, value),\n",
    replace: "          value,\n",
    testFile: "pack-step-types.test.mjs",
    expectTest: "_buildPrompt 对对象值 JSON 序列化",
  },
  // ── N2/N8：popup 不可信数据渲染与广播标记（2026-11-05）──────────
  {
    name: "N2：输入字段名改回 innerHTML 拼接",
    why: "字段名是 Pack 作者控制的——innerHTML 会把 `<img>`/破属性当标记解析，伪造输入框骗凭据（N2 缺陷产生点）",
    target: "public/popup.js",
    find: "      nameSpan.textContent = displayName;",
    replace: "      nameSpan.innerHTML = displayName;",
    testFile: "extension-wiring.test.mjs",
    expectTest: "N2：输入字段名含 HTML 时不得被解析",
  },
  {
    name: "N2：pack 列表 name 改回 innerHTML 拼接",
    why: "pack_name/description 同为 Pack 作者控制（台账原漏记的第二注入面）——innerHTML 会解析伪造 UI",
    target: "public/popup.js",
    find: "        nameEl.textContent = name;\n",
    replace: "        nameEl.innerHTML = name;\n",
    testFile: "extension-wiring.test.mjs",
    expectTest: "N2：pack 列表",
  },
  {
    name: "N8：广播标记谎报为 precise",
    why: "标记与真实投递方式（runtime.sendMessage 广播）脱钩 ⇒ popup 不提示，用户以为只发了一次——N8 空保证的产生点",
    target: "src/background/pack-executor.js",
    find: '            ? "precise"\n            : "broadcast",\n',
    replace: '            ? "precise"\n            : "precise",\n',
    testFile: "extension-wiring.test.mjs",
    expectTest: "没有目标标签页时才广播",
  },
  {
    name: "N8：popup 广播提示被摘除",
    why: "标记有了消费者才算真保证——摘掉 tail 提示，「要标明是广播」又变回空保证",
    target: "public/popup.js",
    find: "      const tail = broadcasted ? '（未指定标签页：提示词已广播到所有打开的 AI 页面）' : '';\n",
    replace: "      const tail = '';\n",
    testFile: "extension-wiring.test.mjs",
    expectTest: "N8：广播投递时 popup 要提示",
  },
  // ── N10：首装播种（2026-11-09）────────────────────────────────
  {
    name: "N10：首装播种调用被摘除",
    why: "摘掉 seedDefaultPacksIfEmpty() 调用，新装用户又回到零 Pack 空列表（台账 N10 原始缺陷）",
    target: "src/background/service-worker.js",
    find: "        await seedDefaultPacksIfEmpty();\n",
    replace: "",
    testFile: "extension-wiring.test.mjs",
    expectTest: "首次安装且 storage 为空时播种默认 Pack",
  },
  {
    name: "N10：空仓判定被拆掉（已有 Pack 也被覆盖）",
    why: "空仓判定失效后播种会覆盖用户已有 Pack——备份还原/侧载场景静默丢数据",
    target: "src/background/service-worker.js",
    find: "  if (packs.length > 0) return [];",
    replace: "  if (false) return [];",
    testFile: "extension-wiring.test.mjs",
    expectTest: "已有 Pack 时不许被默认 Pack 覆盖",
  },
  {
    name: "N10：update 也播种（用户删光被静默塞回）",
    why: "reason 闸门失效后每次更新都播种——用户有意删光的默认 Pack 被静默塞回来",
    target: "src/background/service-worker.js",
    find: '      if (details.reason === "install") {',
    replace: "      if (true) {",
    testFile: "extension-wiring.test.mjs",
    expectTest: "update 不播种",
  },
  // ── N20：Studio 状态区注入面（2026-11-09）─────────────────────
  {
    name: "N20：回执字段渲染回退 innerHTML（标记注入复辟）",
    why: "content_type/mode 是后端回执字段——回 innerHTML 就是给 popup 开标记注入面（N2 同机械类）",
    target: "public/popup.js",
    find: "    item.appendChild(document.createTextNode(`${icon} ${a?.content_type ?? '?'}${mode}`));",
    replace: "    item.innerHTML = `${icon} ${a?.content_type ?? '?'}${mode}`;",
    testFile: "extension-wiring.test.mjs",
    expectTest: "Studio 回执字段含 HTML",
  },
  {
    name: "N20：download_url 协议白名单失效（javascript: 进 href）",
    why: "白名单失效后 javascript: 伪协议进 href——台账 N20 里最实的一条注入面",
    target: "public/popup.js",
    find: "/^https?:\\/\\//i.test(a.download_url)",
    replace: "true",
    testFile: "extension-wiring.test.mjs",
    expectTest: "非 http(s) 时不许进 href",
  },
  {
    name: "N20：状态行渲染回退 innerHTML（错误串注入复辟）",
    why: "response.error / error.message 是消息层可控串——回 innerHTML 就是错误面注入复辟",
    target: "public/popup.js",
    find: "  item.textContent = text;\n  studioStatusEl.appendChild(item);",
    replace: "  item.innerHTML = text;\n  studioStatusEl.appendChild(item);",
    testFile: "extension-wiring.test.mjs",
    expectTest: "错误串（response.error / error.message）含 HTML",
  },
  {
    name: "N20：多平台状态区渲染回退 innerHTML（2026-11-22 接线新注入面）",
    why:
      "范例二接线新增的 multi-platform-status 同样渲染后端 error 与通信 error.message；" +
      "回 innerHTML 等于新开一个注入面。find 带 appendChild 上下文，避免与 Studio 状态区的同名行撞车",
    target: "public/popup.js",
    find: "  item.textContent = text;\n  multiPlatformStatusEl.appendChild(item);",
    replace: "  item.innerHTML = text;\n  multiPlatformStatusEl.appendChild(item);",
    testFile: "extension-wiring.test.mjs",
    expectTest: "多平台状态区错误串含 HTML 时不得被解析",
  },
  // ── N11：孤儿 pack_id 残留可见化（2026-11-09）──────────────────
  {
    name: "N11：GET_ALL_PACKS 打标被摘（孤儿包伪装正常）",
    why: "不打 unrecognized:true，旧格式僵尸包就伪装成正常 Pack——台账 N11「既不可见又不可清理」的产生点",
    target: "src/background/service-worker.js",
    find: "            p.metadata?.pack_id ? p : { ...p, unrecognized: true },",
    replace: "            p,",
    testFile: "extension-wiring.test.mjs",
    expectTest: "GET_ALL_PACKS 给孤儿包打 unrecognized:true",
  },
  {
    name: "N11：popup 孤儿判定被拆（警告永不出现）",
    why: "判定恒 false 后僵尸行不再出警告，回到不可见僵尸状态",
    target: "public/popup.js",
    find: "        const unrecognized = !id;",
    replace: "        const unrecognized = false;",
    testFile: "extension-wiring.test.mjs",
    expectTest: "popup 对孤儿包出可见警告",
  },
  {
    name: "N11：popup 警告文案被摘（可见警告变哑巴）",
    why: "警告元素还在但文案为空——「可见警告」变回空保证",
    target: "public/popup.js",
    find: "          warnEl.textContent = '⚠️ 无法识别（旧格式残留，缺 metadata.pack_id）：不可执行、不可删除，数据已保留';",
    replace: "          warnEl.textContent = '';",
    testFile: "extension-wiring.test.mjs",
    expectTest: "popup 对孤儿包出可见警告",
  },

  // ── 2026-11-10 多平台 L2 消息选择器契约 ──────────────────────
  // RMR-2026-11-10-01：yuanbao / chatglm 的旧 messageList 在真实会话页
  // 全部 0 命中 ⇒ countGrew 恒 false ⇒ 明明回复已生成却判 Response timeout。
  // 这两条锚守的是「修好的选择器不许再漂回去」。
  {
    name: "把元宝的消息选择器退回 0 命中的旧三件套",
    why: "真机实锤：旧三个选择器在已登录会话页 0 命中，handleWaitForResponse 永远等不到 ready",
    target: "src/platforms/yuanbao-adapter.js",
    find: "    '[data-conv-speaker]',\n",
    replace: "",
    testFile: "real-machine/multi-platform-selector.test.mjs",
    expectTest: "元宝消息气泡能被数出来",
  },
  {
    name: "把智谱的消息选择器退回 0 命中的旧三件套",
    why: "发送期 DOM 采样：.chat-message / [class*=message] / [class*=response] 全程 0 命中，只有 .answer-content-wrap 随回复 0→1→2→3 增长",
    target: "src/platforms/chatglm-adapter.js",
    find: '    ".answer-content-wrap",\n',
    replace: "",
    testFile: "real-machine/multi-platform-selector.test.mjs",
    expectTest: "智谱消息气泡能被数出来",
  },
  {
    name: "把文心的消息选择器退回 0 命中的旧三件套",
    why: "2026-11-11 真机实测：已登录会话页旧三件套 0 命中；只有 div.answer-container 随回复增长（4 轮 = 4 个，文本 66/44/38/32）",
    target: "src/platforms/yiyan-adapter.js",
    find: '    "div.answer-container",\n',
    replace: "",
    testFile: "real-machine/multi-platform-selector.test.mjs",
    expectTest: "文心只数 AI 回复容器，不被 answer 附属元素撑大",
  },
  {
    name: "把 Kimi 的消息选择器退回恒定命中的旧选择器",
    why: "2026-11-11 真机实测：[class*=message] 在本站恒定 2 命中（不是气泡）；只有 .chat-content-item-assistant 每条回复 1 个",
    target: "src/platforms/kimi-adapter.js",
    find: '  messageList: [".chat-content-item-assistant", ".chat-content-item"],\n',
    replace: "  messageList: ['.chat-message', '[class*=\"message\"]'],\n",
    testFile: "real-machine/multi-platform-selector.test.mjs",
    expectTest: "Kimi 只数 assistant 条目，不把用户消息算进来",
  },
  {
    name: "把 LongCat 的消息选择器退回 0 命中的旧三件套",
    why: "2026-11-11 真机实测：.message / [class*=response] / [class*=chat-item] 在已登录会话页 0/0/0 命中，fix2 因此在 step_2 挂了 723.9s（4×180s）",
    target: "src/platforms/longcat-adapter.js",
    find: '  messageList: [".assistant-message", ".v-chat-assistant-message"],\n',
    replace: "  messageList: [\".message\", '[class*=\"response\"]', '[class*=\"chat-item\"]'],\n",
    testFile: "real-machine/multi-platform-selector.test.mjs",
    expectTest: "LongCat 只数 AI 条目，不把 human 气泡算进来",
  },
  {
    name: "把 LongCat 的正文选择器退回把状态行带进来的旧版",
    why: "整卡 textContent 含「已搜到 N 个网页」（比正文多 10 字，足以顶过 50 字闸门）；正文只认 .md-show-container",
    target: "src/platforms/longcat-adapter.js",
    find: '  messageContent: [".md-show-container", ".mt-markdown-body", ".markdown"],\n',
    replace: "  messageContent: ['.prose', '.response-content', '[class*=\"content\"]'],\n",
    testFile: "real-machine/multi-platform-selector.test.mjs",
    expectTest: "LongCat 取到正文而不是「已搜到 N 个网页」状态行",
  },

  // ── 超时语义分流（台账 N21）────────────────────────────────
  //
  // 「超时」和「没发出去」在形状上一模一样，都是一次 throw。旧代码不看语义
  // 就重试 ⇒ 重试把同一句提示词**再发一遍** ⇒ 会话里多一条重复提问。
  // 下面每条变异都还原成这个缺陷的某一个侧面。
  {
    name: "超时被判回可重试（N21 原样复活）",
    why: "判回 RETRY 就会重发同一句提示词——会话里多一条重复提问、AI 再答一遍。旧代码正是这样",
    target: "src/utils/retry-policy.js",
    find: "if (error.code === RESPONSE_TIMEOUT_CODE) return FAILURE_STRATEGY.RESUME_WAIT;",
    replace: "if (error.code === RESPONSE_TIMEOUT_CODE) return FAILURE_STRATEGY.RETRY;",
    testFile: "retry-semantics.test.mjs",
    expectTest: "错误码是 RESPONSE_TIMEOUT ⇒ 只能续等，不能重发",
  },
  {
    name: "执行器不认分流结果，一律重跑这一步",
    why: "这就是修复前的样子：resumeOnly 恒 false ⇒ 超时也走「再跑一遍」= 再发一遍",
    target: "src/background/pack-executor.js",
    find: "const resumeOnly = strategy === FAILURE_STRATEGY.RESUME_WAIT;",
    replace: "const resumeOnly = false;",
    testFile: "retry-semantics.test.mjs",
    expectTest: "超时后 SEND_TO_AI 只发一次，随后是带 baselineCount 的续等",
  },
  {
    name: "续等重新数基准条数",
    why: "回复若在「超时」与「续等开始」之间落地，重新数会把它算进基准 ⇒ countGrew 恒 false ⇒ 白等满一个超时窗口",
    target: "src/utils/retry-policy.js",
    find: "if (Number.isInteger(baselineCount) && baselineCount >= 0) return baselineCount;",
    replace: "if (false) return baselineCount;",
    testFile: "retry-semantics.test.mjs",
    expectTest: "续等要用发送前的基准条数，不许重新数",
  },
  {
    name: "三分类不再看输入框（N70 退化成永远判不出「没发出去」）",
    why:
      "去掉输入框这条就等于把「yiyan 那种 messageList 看不见」也说成「没登录」——" +
      "两种失败的修法完全相反（去登录 vs 改选择器），混成一种比不说更糟。" +
      "而且会把真正发出去的步骤判成未发送，误导人去重发重复提问",
    target: "src/utils/retry-policy.js",
    find: '  if (composerText.trim() !== "") {',
    replace: "  if (false) {",
    testFile: "retry-semantics.test.mjs",
    expectTest: "N70：没新消息 + 输入框原文还在 ⇒ 没发出去",
  },
  {
    name: "SEND_NOT_SUBMITTED 被当可重试（N70 回退成「重发 1 次」）",
    why:
      "它的成因是游客态 / 控件点了不生效，重发只会把同一句话再塞回输入框，" +
      "再烧满一个超时窗口——正是 N21 修过的那个灾难换个入口再来一遍",
    target: "src/utils/retry-policy.js",
    find: '  "SEND_NOT_SUBMITTED",',
    replace: '  "__REMOVED__",',
    testFile: "retry-semantics.test.mjs",
    expectTest: "SEND_NOT_SUBMITTED 不可重试",
  },
  {
    name: "续等的消息里丢掉 baselineCount",
    why: "页面收不到基准就只能就地数，等于上一条变异——但从消息协议这一端断了",
    target: "src/background/pack-executor.js",
    find: "      settingsTimeout: this.options.timeout,\n      baselineCount,\n",
    replace: "      settingsTimeout: this.options.timeout,\n",
    testFile: "retry-semantics.test.mjs",
    expectTest: "超时后 SEND_TO_AI 只发一次，随后是带 baselineCount 的续等",
  },
  {
    name: "文案兜底退化成子串包含",
    why: "includes(\"Response timeout\") 会把「Response timeout 之后我换了选择器」也判成超时 ⇒ 明明没发出去却不重试，白等一整个窗口",
    target: "src/utils/retry-policy.js",
    find: "if (LEGACY_TIMEOUT_RE.test(msg)) return FAILURE_STRATEGY.RESUME_WAIT;",
    replace: "if (msg.includes(\"Response timeout\")) return FAILURE_STRATEGY.RESUME_WAIT;",
    testFile: "retry-semantics.test.mjs",
    expectTest: "文案里只是**提到**超时，不算超时（不许用子串包含误判）",
  },
  {
    name: "为了修超时把重试整个关掉",
    why: "输入框没找到这类「没送出去」的失败重试是安全的；关掉重试是过度修正，会把可恢复的失败变成硬失败",
    target: "src/background/pack-executor.js",
    find: "        strategy !== FAILURE_STRATEGY.FAIL && step.retry !== false;",
    replace: "        strategy !== FAILURE_STRATEGY.FAIL && false;",
    testFile: "retry-semantics.test.mjs",
    expectTest: "非超时的失败照样重试（别为了修超时把重试一起废了）",
  },
  {
    name: "广播投递超时也放行重发",
    why: "广播时不知道该让哪个页面续等；放行重发就是「多发一遍」的确定副作用",
    target: "src/background/pack-executor.js",
    find: "if (resumeOnly && execution.targetTabId == null) {",
    replace: "if (false) {",
    testFile: "retry-semantics.test.mjs",
    expectTest: "广播投递遇到超时：宁可失败也不重发",
  },

  // ── 证据路径（台账 N22）────────────────────────────────────
  //
  // 2026-11-11 13:32：预检默认文件名只带日期，同日跑第二遍把 5 站记录
  // 静默覆盖成单站。下面每条变异都还原成「又埋一次 N22」的某个侧面。
  {
    name: "预检路径退回只带日期（N22 原样复活）",
    why: "只带日期 ⇒ 同日不同候选集写到同一路径 ⇒ 后跑的静默覆盖先跑的",
    target: "real-machine/evidence-paths.mjs",
    find: "  return `${evidenceDir}/L2-precheck-${date}.${candidatesSlug(candidates)}.json`;",
    replace: "  return `${evidenceDir}/L2-precheck-${date}.json`;",
    testFile: "real-machine/evidence-paths.test.mjs",
    expectTest: "同日两次不同候选集，不得写同一路径",
  },
  {
    name: "候选集不参与文件名",
    why: "slug 恒为空串 ⇒ 路径里少一段，同样撞成同一个文件名",
    target: "real-machine/evidence-paths.mjs",
    find: '  if (list.length <= MAX_SLUG_ITEMS) return list.join("-");',
    replace: '  if (list.length <= MAX_SLUG_ITEMS) return "";',
    testFile: "real-machine/evidence-paths.test.mjs",
    expectTest: "任意两个不同候选集，路径都必须不同（穷举三个真实组合）",
  },
  {
    name: "候选集不排序（同一组因顺序分成两份文件）",
    why: "不排序的话 chatglm,kimi 与 kimi,chatglm 会算出两个名字，证据目录里堆两份内容一样的文件",
    target: "real-machine/evidence-paths.mjs",
    find: "  ].sort();",
    replace: "  ];",
    testFile: "real-machine/evidence-paths.test.mjs",
    expectTest: "同一组候选集换个顺序，得到同一个路径",
  },
  {
    name: "覆盖已有回执时不吭声",
    why: "这就是 N22 的原始形态——覆盖发生了但没有任何提示，只有事后翻证据才发现少了东西",
    target: "real-machine/evidence-paths.mjs",
    find: "  if (!info) return null;\n  return `覆盖已有回执：${path}（原 ${info.size} B）`;",
    replace: "  if (!info) return null;\n  return null;",
    testFile: "real-machine/evidence-paths.test.mjs",
    expectTest: "文件存在时提示里带路径与原大小",
  },

  // ── Pack 的会话边界（step_8 尾部撞墙的结构修复）────────────
  //
  // deepseek / longcat 在第 8 轮撞墙；同一条 fusion 提示词在全新会话里
  // 21s 就通过 ⇒ 「单会话串行跑完 8 步」是变量。下面每条变异都还原成
  // 「会话边界没生效」的某个侧面。
  {
    name: "执行器忽略 fresh_session（会话边界形同虚设）",
    why: "不看这个声明就等于仍然串在一个会话里跑——长会话继续累积，step_8 继续撞墙，而且现象仍像「平台慢」",
    target: "src/background/pack-executor.js",
    find: "if (step.fresh_session) {",
    replace: "if (false) {",
    testFile: "session-boundary.test.mjs",
    expectTest: "声明 fresh_session ⇒ 先开新会话，再发提示词（同一标签页）",
  },
  {
    name: "strict 模式下开新会话失败照旧把提示词发出去",
    why: "这是最坏的退让：发进旧会话的后果是静默的——答案照样生成，只是又背上全部历史、又在同一位置撞墙",
    target: "src/background/pack-executor.js",
    find: "if (response && response.success === false) {",
    replace: "if (false) {",
    testFile: "session-boundary.test.mjs",
    expectTest: "strict：开新会话失败 ⇒ 一条提示词都不许发，Pack 必须失败",
  },
  {
    name: "广播投递也放行 fresh_session",
    why: "广播时不知道该操作哪个页面；放行就等于向不特定的页面碰运气开新会话",
    target: "src/background/pack-executor.js",
    find: "    const base = { stepId: step.id, mode };\n\n    if (targetTabId === null || targetTabId === undefined) {",
    replace: "    const base = { stepId: step.id, mode };\n\n    if (false) {",
    testFile: "session-boundary.test.mjs",
    expectTest: "广播投递声明 fresh_session ⇒ 明确失败，且不发提示词",
  },
  {
    name: "prefer 降级被记成「成功开过新会话」",
    why: "把 available 恒记为 true 之后，「开了新会话」与「没开成」在回执上长得一模一样——那就又变成一句无法核验的声明（千问 2026-11-11 实测就是 available:false 这条路）",
    // 2026-11-11 修正：最初写的是 `available: result.available !== false` →
    // `available: true`，但那条**是空变异**——同一对象字面量里紧跟 `...result`，
    // 展开在后面会把 available 又覆盖回去，行为一点没变，所以测试照常绿。
    // 要真把它改坏，得让强制值**排在展开之后**。
    find:
      "        available: result.available !== false,\n        ...result,",
    replace: "        ...result,\n        available: true,",
    target: "src/background/pack-executor.js",
    testFile: "session-boundary.test.mjs",
    expectTest: "prefer：开不成也照常发送，但回执里必须留下 available:false",
  },
  {
    name: "执行器丢掉 NEW_SESSION 上报的明细（durationMs 到不了回执）",
    why: "把 ...result 展开删掉，回执里就只剩后台自己编的字段——重置耗时、所用策略、前后消息数全部消失，归因又变回猜",
    target: "src/background/pack-executor.js",
    find: "        ...result,\n      };",
    replace: "      };",
    testFile: "session-boundary.test.mjs",
    expectTest: "NEW_SESSION 上报的 durationMs 原样进回执（重置开销可复核）",
  },
  {
    name: "交付的 Pack 悄悄去掉 fresh_session 声明",
    why: "删掉声明不会报错、不会报警，只是 step_8 又变回「背着前 7 轮上下文」——撞墙会以「平台慢」的样子回来",
    target: "packs/examples/xiaohongshu_knowledge_creator.json",
    find: '        "fresh_session": "prefer",\n',
    replace: "",
    testFile: "session-boundary.test.mjs",
    expectTest: "真实 Pack 的 step_8_output 声明了 fresh_session=prefer",
  },
  // ── 「新对话」入口（N23：5 站覆盖 + 重置耗时）────────────────────
  //
  // 这些变异打的是 src/content/new-session-control.js 与生产 adapter，
  // 对应 tests/new-session-control.test.mjs。-tests 直接引用生产 SELECTORS，
  // 所以「把适配器选择器改坏」也会立刻变红，不必等真机 L2。
  {
    name: "删掉「新建会话」文案（Kimi 的 a.logo 立刻够不着）",
    why: "Kimi 页面里没有「新对话」三个字，只有「新建会话」；删掉这个文案，没声明 newChat 的站点就全部降级",
    target: "src/content/new-session-control.js",
    find: '  "新建会话", //',
    replace: "  //",
    testFile: "new-session-control.test.mjs",
    expectTest: "没有 adapter 声明时，「新建会话」文案也要能兜住 Kimi 的 a.logo",
  },
  {
    name: "隐藏语义兜底被清空（千问永远开不成新会话）",
    why: "千问的入口整条祖先链是 opacity-0 的 hover-reveal 层，可见性判据永远拒绝它；清空这层兜底就退回 available:false",
    target: "src/content/new-session-control.js",
    find:
      'export const HIDDEN_SEMANTIC_SELECTORS = [\n  \'[data-session-switch-target="new-chat"]\',\n  \'[data-testid="sidebar-new-chat"]\',\n];',
    replace: "export const HIDDEN_SEMANTIC_SELECTORS = [];",
    testFile: "new-session-control.test.mjs",
    expectTest: "千问：入口藏在 opacity-0/pointer-events-none 的 hover-reveal 层里，靠语义属性兜底",
  },
  {
    name: "可见语义层被清空（千问 2026-11-18 的 newChatReveal 容器抢答回归）",
    why: "hover 面板改成默认可见后，宽泛 [class*=newChat] 会先命中外层容器；没有窄语义层就退回 click-no-effect 6→6",
    target: "src/content/new-session-control.js",
    find:
      '  for (const sel of HIDDEN_SEMANTIC_SELECTORS) {\n    for (const el of document.querySelectorAll(sel)) {\n      if (!isElementRendered(el)) continue;\n      if (semanticControlMatches(el, wanted)) return { el, how: "semantic" };',
    replace:
      '  for (const sel of []) {\n    for (const el of document.querySelectorAll(sel)) {\n      if (!isElementRendered(el)) continue;\n      if (semanticControlMatches(el, wanted)) return { el, how: "semantic" };',
    testFile: "new-session-control.test.mjs",
    expectTest: "千问 2026-11-18：hover-reveal 面板默认可见时，newChatReveal 容器不许抢在语义入口前面",
  },
  {
    name: "Kimi 的 <a> 不再拦默认跳转（整页导航把内容脚本带走）",
    why: "sendResponse 随文档销毁，后台只会看到一次莫名的「开新会话失败」，而真机上很难和「入口没找到」区分开",
    target: "src/content/new-session-control.js",
    find: '  if (isAnchor) document.addEventListener("click", blockNavigation, true);',
    replace: '  if (false) document.addEventListener("click", blockNavigation, true);',
    testFile: "new-session-control.test.mjs",
    expectTest: "Kimi：a.new-chat-btn 是 <a>，点击时默认跳转必须被拦掉",
  },
  {
    name: "输入区同名诱饵不再排除（点到发送区旁边那个）",
    why: "chatglm 输入框旁还有一处文本同为「新对话」的元素，点它的后果不可预料",
    target: "src/content/new-session-control.js",
    find: "    if (el.closest(COMPOSER_ZONE_SELECTOR)) continue; // 发送区旁边的同名元素不认",
    replace: "    // 输入区排除被删掉了",
    testFile: "new-session-control.test.mjs",
    expectTest: "输入区里的同名诱饵不认",
  },
  {
    name: "回执不再记 durationMs（重置开销又变成猜）",
    why: "整包变快/变慢无法归因给重置，正是因为它的固定开销混在 AI 回答耗时里，回执里看不见",
    target: "src/content/new-session-control.js",
    find: "  const finish = (result) => ({ ...result, durationMs: Date.now() - startedAt });",
    replace: "  const finish = (result) => ({ ...result });",
    testFile: "new-session-control.test.mjs",
    expectTest: "chatglm：div.new-session 不是 button，仍被 adapter-selector 命中并真的清空 12→0",
  },
  {
    name: "点了没生效也报成功（不假装重置这条被拆）",
    why: "最坏的一种谎：消息数没下降，回执却说 available:true，Pack 照样把提示词发进旧会话",
    target: "src/content/new-session-control.js",
    find: '  } catch (error) {\n    return refuse(error.message, "click-no-effect", error.code);',
    replace:
      '  } catch (error) {\n    return finish({ available: true, strategy: found.how, messageCountBefore: before, messageCountAfter: before });',
    testFile: "new-session-control.test.mjs",
    expectTest: "点了没生效：消息数没下降就不能算成功",
  },
  {
    name: "chatglm 的 newChat 选择器被改坏",
    why: "adapter 选择器是精度最高的一层，改坏了就只剩文案兜底，站点改文案时双重失效",
    target: "src/platforms/chatglm-adapter.js",
    find: '  newChat: [".new-session"],',
    replace: '  newChat: [".nonexistent-chatglm"],',
    testFile: "new-session-control.test.mjs",
    expectTest: "chatglm：div.new-session 不是 button，仍被 adapter-selector 命中并真的清空 12→0",
  },
  {
    name: "元宝的 newChat 选择器被改坏",
    why: "元宝用的是 .yb-new-chat-entry__item 且措辞为「新建对话」，第一版完全够不着",
    target: "src/platforms/yuanbao-adapter.js",
    find: '  newChat: [".yb-new-chat-entry__item", ".yb-new-chat-entry"],',
    replace: '  newChat: [".nonexistent-yuanbao"],',
    testFile: "new-session-control.test.mjs",
    expectTest: "元宝：div.yb-new-chat-entry__item 用「新建对话」措辞，仍走 adapter-selector",
  },
  {
    name: "Kimi 的 newChat 选择器被改坏",
    why: "Kimi 没有「新对话」文案，选择器一坏就没有其它层能救",
    target: "src/platforms/kimi-adapter.js",
    find: "    'a.new-chat-btn[data-testid=\"sidebar-new-chat\"]',",
    replace: "    'a.nonexistent-kimi',",
    testFile: "new-session-control.test.mjs",
    expectTest: "Kimi：a.new-chat-btn 是 <a>，点击时默认跳转必须被拦掉",
  },
  {
    name: "文心把恒命中的 [class*=message] 兜底塞回 messageList",
    why: "新 UI 落地页上这 8 个是通知中心，不是气泡：发送前基准取 8、回答落地后改取 div.answer-container 得 1，countGrew = 1 > 8 恒 false ⇒ 明明答完还判超时，续等 4 个窗口共 243.6s",
    target: "src/platforms/yiyan-adapter.js",
    find:
      "    // .cosd-markdown-content > .marklang > p.marklang-paragraph。\n  ],",
    replace:
      "    // .cosd-markdown-content > .marklang > p.marklang-paragraph。\n    '[class*=\"message\"]',\n  ],",
    testFile: "message-list-contract.test.mjs",
    expectTest: "文心落地页：通知中心恒在 8 个，但发送前的气泡基准必须是 0",
  },
  {
    name: "文心的 newChat 选择器被改坏",
    why: "这条此前只有静态 DOM 证据，没有任何一层能发现选择器漂移",
    target: "src/platforms/yiyan-adapter.js",
    find: '  newChat: [".new-dialog-container-plain", ".new-dialog-container"],',
    replace: '  newChat: [".nonexistent-yiyan"],',
    testFile: "new-session-control.test.mjs",
    expectTest: "文心：div.new-dialog-container-plain 走 adapter-selector",
  },
  {
    name: "自足性检查放过一个上游没产出的变量",
    why: "把 {{boundary_notes}} 改成一个没人产出的名字，等于提示词不再自足；开新会话后那个位置会是空的——但答案照样生成，现象只是「内容缺一块」",
    // 必须挑 step_8 提示词里**独有**的片段：replace 只替换首次出现，
    // 若命中 step_7（没声明 fresh_session），自足性检查根本不会看它。
    target: "packs/examples/xiaohongshu_knowledge_creator.json",
    find: "边界：{{boundary_notes}}",
    replace: "边界：{{boundary_notes_v2}}",
    testFile: "session-boundary.test.mjs",
    expectTest: "声明 fresh_session 的步骤，提示词引用的变量必须全部来自上游",
  },

  // ── 只读探针门禁（N23 收口：把「声明」变成有门的事实）────────
  {
    name: "往只读探针里插一次真实 click",
    why: "注释里的红线不会自己挡住新加的交互调用；若门禁是空跑，「探针全程只读」就退化成一句口头承诺",
    target: "real-machine/new-session-probe.mjs",
    find: "        await page.waitForTimeout(4000);",
    replace:
      "        await page.waitForTimeout(4000);\n        await page.locator(COMPOSER).first().click();",
    testFile: "probe-readonly.test.mjs",
    expectTest: "探测器里没有任何点击 / 输入 / 悬停 / 键盘调用",
  },
  {
    name: "只读探针的回执谎报 redlines.clicks 为真",
    why: "回执是审阅者判断「这次是不是只读」的唯一机器可读依据；把它改坏而门禁不红，等于降级不可见",
    target: "real-machine/new-session-probe.mjs",
    find: "      clicks: false, typing: false, sending: false, hover: false,",
    replace: "      clicks: true, typing: false, sending: false, hover: false,",
    testFile: "probe-readonly.test.mjs",
    expectTest: "回执明写 readonly mode 与 redlines 全 false",
  },

  // ── 平台冻结守卫（用户 2026-11-11 红线的代码级落地）──────────
  {
    name: "把 qianwen 悄悄加进活跃白名单（未授权放宽）",
    why: "白名单被放宽就等于替用户解冻；冻结平台会被真机驱动照跑，红线形同虚设。⚠️ 2026-11-22：11-21 后 longcat、11-22 后 stepfun/kimi 均已冷冻，锚的注入点必须跟随新白名单首项 yuanbao；qianwen 是唯一从未获授权的站，仍作放宽样例",
    target: "real-machine/platform-freeze.mjs",
    find: 'export const ACTIVE_PLATFORM_IDS = Object.freeze([\n  "yuanbao",',
    replace: 'export const ACTIVE_PLATFORM_IDS = Object.freeze([\n  "qianwen",\n  "yuanbao",',
    testFile: "platform-freeze.test.mjs",
    expectTest: "白名单恰好是 4 个活跃站",
  },
  {
    name: "冻结平台不再被硬闸门拒绝（默认放行）",
    why: "assertPlatformAllowed 一旦恒放行，PLATFORM=longcat 就会真实发消息；deepseek 已于 11-19 获授权，这条锚守的是仍冻结的站",
    target: "real-machine/platform-freeze.mjs",
    find: "  if (!policy.allowed) {\n    throw new Error(",
    replace: "  if (false) {\n    throw new Error(",
    testFile: "platform-freeze.test.mjs",
    expectTest: "冻结平台默认被硬闸门拒绝",
  },
  {
    name: "候选集里的冻结站被静默跳过而不是整体拒绝",
    why: "改成「跳过继续」后，预检回执看起来像只测了活跃站，掩盖了本轮其实想跑冻结站",
    target: "real-machine/platform-freeze.mjs",
    find: "  if (frozen.length > 0 && opts.allowFrozen !== true) {",
    replace: "  if (false) {",
    testFile: "platform-freeze.test.mjs",
    expectTest: "候选集里混进一个冻结站，整个预检都拒绝",
  },
  {
    name: "冻结闸门被挪到 launch() 之后",
    why: "闸门晚于 launch 就等于先启动了浏览器、可能已打开页面才拦——「不去碰」已经破了",
    target: "real-machine/l2-platform-auto.mjs",
    find: "  if (PRECHECK) {\n    assertCandidatesAllowed(CANDIDATES, { allowFrozen: ALLOW_FROZEN });\n  } else {\n    assertPlatformAllowed(PLATFORM, { allowFrozen: ALLOW_FROZEN });\n  }\n\n  const spec = getPlatform(PLATFORM);",
    replace: "  const spec = getPlatform(PLATFORM);",
    testFile: "platform-freeze.test.mjs",
    expectTest: "L2 真机驱动在 launch() 之前调用了冻结闸门",
  },
  {
    name: "L2 回执不再记录平台放行策略",
    why: "解冻过不留痕，「谁在什么时候解冻」就只能靠聊天记录，无法从磁盘复核",
    target: "real-machine/l2-platform-auto.mjs",
    find: "    platformPolicy: platformPolicy || null,",
    replace: "    platformPolicy: null,",
    testFile: "platform-freeze.test.mjs",
    expectTest: "L2 驱动把放行策略与 Pack 变体写进回执",
  },

  // ── 会话墙 A/B 方案（判据不许被稀释）────────────────────────
  {
    name: "A/B 方案谎称已经执行过",
    why: "status 改成已执行，就会有人把计划当成真机回执引用——这正是「没验证却写成验证过」的产生点",
    target: "real-machine/session-wall-ab.mjs",
    find: '    status: "plan-only / NOT-EXECUTED",',
    replace: '    status: "executed",',
    testFile: "session-wall-ab.test.mjs",
    expectTest: "方案默认标注「未执行」",
  },
  {
    name: "A 组不再删掉 fresh_session（A/B 变成同一组）",
    why: "对照组没去掉会话边界，A/B 就只差一个标签；「B 比 A 好」无从谈起",
    target: "real-machine/session-wall-ab.mjs",
    find: "  if (variant === \"no-boundary\") {\n    const strip = (o) => {",
    replace: "  if (false) {\n    const strip = (o) => {",
    testFile: "session-wall-ab.test.mjs",
    expectTest: "A 组真的删掉了出厂 Pack 的 fresh_session",
  },
  {
    name: "验收判据删掉「B 组必须真的重置成功」",
    why: "去掉 available/messageCountAfter 判据后，B 组即使根本没开成新会话也能被算作「边界有效」",
    target: "real-machine/session-wall-ab.mjs",
    find: '        "B 组回执 sessionResets[0].available === true && messageCountAfter < messageCountBefore —— 否则 B 不能算「开了新会话」，这轮对照作废",',
    replace: '        "B 组回执存在即可",',
    testFile: "session-wall-ab.test.mjs",
    expectTest: "验收判据含「B 组必须真的重置成功」",
  },
  {
    name: "归因边界删掉「不能说重置免费」",
    why: "这条边界一删，方案就会滑向「重置零成本」——而 durationMs 实测非零，§14 已明确不许这么写",
    target: "real-machine/session-wall-ab.mjs",
    find: '      "也不能说「重置免费」——durationMs 非零，4 站实测 304–319ms，代码上界 8s。",',
    replace: '      "重置开销可以忽略。",',
    testFile: "session-wall-ab.test.mjs",
    expectTest: "归因边界明写「不能归因给重置」",
  },

  // ── 「命令可原样执行」：防第一版 PACK_PATH 占位符缺陷回潮 ────────
  {
    name: "计划命令退回 PACK_PATH=<variant-pack.json> 占位符",
    // ⚠️ 2026-11-21 解冻 longcat ⇒ `AB_PLATFORMS` 清空 ⇒ `runMatrix` 为空
    //   ⇒ 原锚（在 L2 命令模板里）注入后**没有任何命令带占位符** ⇒ 变异**存活**
    //   ⇒ 守护有洞，**而且不报错**（本 change 第三次撞上同一类病）。
    //
    // ⇒ 锚改到**永远存在**的「预检命令」上（它不依赖实验对象名单）
    //   ⇒ 无论实验对象有几个，占位符都能被注入并被检出。
    why: "2026-11-11 实锤：第一版 4 条命令看着齐备，实际是占位符，两个变体文件从未生成，根本跑不了；这条锚守的就是这个具体缺口。⚠️ 2026-11-21 解冻 longcat 后原锚（挂在 L2 命令模板上）随实验对象清空而失效 ⇒ 改挂预检命令",
    target: "real-machine/session-wall-ab.mjs",
    find: '        `OUT=${EVIDENCE_DIR}/${precheckOutputPath({ evidenceDir: EVIDENCE_DIR, date: TODAY, candidates: platforms }).split("/").pop()} ` +',
    replace: '        `OUT=<variant-pack.json> ` +',
    testFile: "session-wall-ab.test.mjs",
    expectTest: "计划命令里不许再出现 <...> 占位符",
  },
  {
    name: "变体自检被整体放开（契约漂移也照写文件）",
    why: "自检一去掉，pack_id 被改坏或步数不对的 Pack 会被静默生成，A/B 两轮导入后 EXECUTE_PACK 直接找不到包。第一版锚把 expectTest 指向「生成两个文件」，那条测试在自检被删后照样绿（checks 仍会算出正确值），所以变异存活；必须指向「契约变化必须拒绝」",
    target: "real-machine/session-wall-ab.mjs",
    find: '    if (actual !== want) throw new Error(`变体自检失败：${k} = ${actual}，期望 ${want}`);',
    replace: "    // 自检被拿掉",
    testFile: "session-wall-ab.test.mjs",
    expectTest: "emitVariantPacks 遇到出厂 Pack 契约变化必须拒绝",
  },
  {
    name: "删掉「必须串行」的执行约束",
    why: "两轮都用 overwrite 导入同一 pack_id，并行会互相覆盖 storage 里的 Pack；约束一删，方案给出的命令就是错的",
    target: "real-machine/session-wall-ab.mjs",
    // 2026-11-19 B1：这段文案改成模板字面量（轮数由 runMatrix.length 推导），
    // find 串同步更新——否则会报「变异描述与代码脱节」而不是「测试没红」。
    find: '      `${runMatrix.length} 条命令必须**串行**，禁止并行：两轮都用 mergeStrategy=overwrite 导入同一个 pack_id，并行会互相覆盖 storage 里的 Pack。`,',
    replace: '      `随便跑。`,',
    testFile: "session-wall-ab.test.mjs",
    expectTest: "执行顺序写明每轮必须串行（共享同一个 pack_id），且 B 组降级要作废",
  },
  {
    name: "预检命令不再显式解冻冻结站",
    why: "预检会打开 deepseek/longcat 页面，漏掉 ALLOW_FROZEN 与显式 CANDIDATES 就会被守卫拦，或反过来变成无授权访问",
    target: "real-machine/session-wall-ab.mjs",
    // 同上：CANDIDATES 改成从 AB_PLATFORMS 推导，find 串跟随。
    find: '      `CANDIDATES=${platforms.join(",")} PRECHECK=1 ALLOW_FROZEN=1 ` +',
    replace: '      `CANDIDATES=${platforms.join(",")} PRECHECK=1 ` +',
    testFile: "session-wall-ab.test.mjs",
    expectTest: "预检命令也要显式解冻（打开冻结站页面本身受守卫拦截）",
  },
  // ── DeepSeek DOM 契约（2026-11-11 A/B 第 1 轮假超时的根修）────────
  {
    name: "DeepSeek messageList 退回 [class*=message] 混合兜底",
    why: "8 个混合元素（5 消息卡 + 3 正文容器）当基准，虚拟列表一滚动计数就不涨 ⇒ AI 答完仍判 timeout（723.7s = 4×180s）",
    target: "src/platforms/deepseek-adapter.js",
    find: '  messageList: [".ds-assistant-message-main-content"],',
    replace: '  messageList: [\'[class*="message"]\'],',
    testFile: "message-list-contract.test.mjs",
    expectTest: "DeepSeek：混合诱饵 8 个，但 messageList 只数 3 条 AI 回答",
  },
  {
    name: "DeepSeek messageList 改回收 human 气泡的消息卡",
    why: "div.ds-message 会连 human 气泡一起数，prompt 一出现计数就涨，是 longcat 注释里警告过的静默错数据",
    target: "src/platforms/deepseek-adapter.js",
    find: '  messageList: [".ds-assistant-message-main-content"],',
    replace: '  messageList: ["div.ds-message"],',
    testFile: "message-list-contract.test.mjs",
    expectTest: "DeepSeek：空会话基准必须是 0，不许回退到消息卡或通配选择器",
  },
  {
    name: "DeepSeek messageList 被清空",
    why: "空选择器让 findElements 恒返回 []，countGrew 永远 false，每一步都会白等满 180s",
    target: "src/platforms/deepseek-adapter.js",
    find: '  messageList: [".ds-assistant-message-main-content"],',
    replace: "  messageList: [],",
    testFile: "message-list-contract.test.mjs",
    expectTest: "DeepSeek：新回答落地 3 → 4，countGrew 成立且基准不跳组",
  },

  // ── 忙闲判定的宽通配（2026-11-18 真机 723.44s 假超时的真凶）─────────
  // step_5 触发联网搜索后会渲染 6 个 `site_logo_loading site_logo_fallback`
  // 来源图标（16×16、可见）。typingIndicator 里那条 `[class*="loading"]`
  // 把它们判成「正在生成」⇒ isTyping() 恒 true ⇒ 等待循环的
  // `state.ready && !isTyping()` 永不成立，而截图证明回答早已完整在页面上。
  {
    name: "DeepSeek typingIndicator 加回 [class*=loading] 宽通配",
    why: "宽通配命中联网搜索的来源站点图标（class 带 loading）⇒ 空闲页被判成生成中 ⇒ isTyping() 恒 true，每一步都白等满 4×180s",
    target: "src/platforms/deepseek-adapter.js",
    find: '  typingIndicator: [\n    \'[class*="generating"]\',',
    replace: '  typingIndicator: [\n    \'[class*="loading"]\',\n    \'[class*="generating"]\',',
    testFile: "typing-indicator.test.mjs",
    expectTest: "DeepSeek：空闲页上的搜索来源图标（class 带 loading）不得被判成「正在生成」",
  },
  // ⚠️ 下面两条的 `target` 写的是 `real-machine/...`，**没有** `tests/` 前缀。
  // 原因：非 src/ public/ packs/ 开头的目标会拼到 `COPY_ROOT = .mutation-tmp/tests` 上
  // （见本文件末尾的 targetAbs 计算）。写成 `tests/real-machine/xxx` 会报
  // 「目标文件不存在」，而工作区里的文件其实好好的——2026-11-18 踩过一次。
  {
    name: "text-length-probe 去掉「在输入区上沿之上」那条闸门",
    why: "少这一条就可能点到输入框或发送键——探针从「只读」变成「可能发消息」，而这正是 N57 取证时唯一被允许的例外点击",
    target: "real-machine/text-length-probe.mjs",
    find: "      if (r.bottom > composerTop) continue;",
    replace: "      // gate removed",
    testFile: "text-length-probe-contract.test.mjs",
    expectTest: "探针里 5 条几何闸门一条都不能少",
  },
  {
    name: "text-length-probe 的点击不再受 EXPAND_CLICK 控制",
    why: "去掉开关 = 每次跑探针都会点一次页面，且「只在我明确要求时才点」这条约定没人守了",
    target: "real-machine/text-length-probe.mjs",
    find: "    if (EXPAND_CLICK && cands.length > 0) {",
    replace: "    if (cands.length > 0) {",
    testFile: "text-length-probe-contract.test.mjs",
    expectTest: "非导航点击必须挂在 EXPAND_CLICK 开关后面，且坐标只来自 pickChevron",
  },

  // ── send-button 对账（N59，2026-11-19） ────────────────────────────
  // 假绿的形状：mock 是照着 adapter 的选择器写的，于是「选择器能命中」在自己身上闭环。
  // 下面三条各守一环：判据不放水、假绿不许回到 pass、严格模式不许形同虚设。
  {
    name: "send-button 对账放宽「快照可用」闸门（登录墙的 false 也能当证据）",
    why: "去掉 composerFound 这一条，chatgpt/claude 那种连输入框都没采到的快照就会被当成「真机确认没有发送按钮」——就是又一次「环境限制当事实」",
    // 指到「采集成功但没找着输入框」那条用例，而不是「登录墙」那条：
    // 真机 11 站里 outcome 与 composerFound 恰好同真同假，登录墙用例的 fixture
    // 两个条件同时为假 ⇒ 删掉任一条它都不变色，它不是这一行的守门人。
    // 首轮实测这条变异存活过一次，就是被这个巧合掩护的（2026-11-19）。
    target: "adapter-matrix/adapter-test-utils.js",
    find: '  const usable = realMeta.outcome === "captured" && realMeta.composerFound === true;',
    replace: '  const usable = realMeta.outcome === "captured";',
    testFile: "sendbutton-crosscheck.test.mjs",
    expectTest: "对账判据：采集成功但没找着输入框（composer 选择器漂移）⇒ 同样 unusable",
  },
  {
    name: "send-button 对账把「矛盾」改判成 pass（N59 假绿原样复活）",
    why: "真机 sendButtonFound=false 而 mock 命中，这是两份证据互相打架；判 pass 等于宣布「矩阵全绿 ⇒ 发送按钮可用」，而这正是本条要杀掉的结论",
    target: "adapter-matrix/adapter-test-utils.js",
    find: '    status: "contradiction",',
    replace: '    status: "pass",',
    testFile: "sendbutton-crosscheck.test.mjs",
    expectTest: "对账判据：真机 false + mock 命中 ⇒ contradiction（这就是假绿）",
  },
  {
    name: "STRICT_SENDBUTTON 不再让门禁变红（解冻验收再也拦不住）",
    why: "严格模式下「真机没有发送按钮」是必须挡住的事实；开关哑掉，P7 命题就会靠 SKIP 绕过去，看似验收通过实则没验",
    target: "adapter-matrix/adapter-test-runner.js",
    find: "          if (STRICT_SENDBUTTON) {",
    replace: "          if (false) {",
    testFile: "sendbutton-crosscheck.test.mjs",
    expectTest: "STRICT_SENDBUTTON=1：同一个站判 FAIL，退出码 1（解冻验收必须用它）",
  },

  {
    name: "声明判据不再检查「真机说 sendButtonFound=true」（声明与真机相反也放行）",
    why: "声明是待证主张不是证据；不拿真机快照对一次，fixture 作者说「没有」就等于「没有」——又一次自证",
    target: "adapter-matrix/adapter-test-utils.js",
    find: "  if (realMeta.sendButtonFound === true) {",
    replace: "  if (false) {",
    testFile: "sendbutton-crosscheck.test.mjs",
    expectTest: "声明判据：真机说 sendButtonFound=true ⇒ contradicts-real（声明与真机相反）",
  },
  {
    name: "声明判据不再检查「adapter 仍然命中」（声明了 none 却取到元素也放行）",
    why: "这一条是这个机制唯一的牙齿：站点真加了按钮、或选择器开始靠猜命中别的东西，都靠它变红",
    target: "adapter-matrix/adapter-test-utils.js",
    find: "  if (hit) {",
    replace: "  if (false) {",
    testFile: "sendbutton-crosscheck.test.mjs",
    expectTest: "声明判据：声明 none 但 adapter 仍然命中 ⇒ still-matches（硬红）",
  },
  {
    name: "requires-input 声明不再要求生产链真发回执（空态快照自己作证）",
    why: "空输入框快照只能证明「空态没按钮」，证明不了「输入后有按钮」；删掉第二见证人，N273 就变成 fixture 自己声明自己",
    target: "adapter-matrix/adapter-test-utils.js",
    find: "    if (replyMeta?.replyOk !== true) {",
    replace: "    if (false) {",
    testFile: "sendbutton-crosscheck.test.mjs",
    expectTest: "声明判据：requires-input 缺生产链回执 ⇒ no-reply-witness（不许自己声明自己）",
  },
  {
    name: "requires-input 声明不再检查空输入框快照是否真的没命中",
    why: "真机若在空态就渲染按钮，「输入后才有」就是假的；不比这一条，声明可以永远绿",
    target: "adapter-matrix/adapter-test-utils.js",
    find: "    if (realMeta.sendButtonFound !== false) {",
    replace: "    if (false) {",
    testFile: "sendbutton-crosscheck.test.mjs",
    expectTest: "声明判据：requires-input 空输入框快照若命中按钮 ⇒ contradicts-real",
  },
  {
    name: "runner 不再让 requires-input 的双侧见证豁免假矛盾",
    why: "声明判据过了却仍把空态 false 当假绿，gemini 永远 SKIP —— N273 等于没收口",
    target: "adapter-matrix/adapter-test-runner.js",
    find: '          expectDecl === "requires-input" && decl.status === "pass"',
    replace: "          false",
    testFile: "sendbutton-crosscheck.test.mjs",
    expectTest: "声明站（gemini / N273）：两种模式都 PASS，不再因空输入框快照报假绿",
  },
  {
    name: "runner 不读 fixture 的 data-expect-send-button 声明",
    why: "声明读了却不生效 = 等于没有；deepseek 会掉回「既没标注也没声明」的硬错，说明这条路真的在走。。⚠️ 2026-11-21 实测：原 replace 把整个表达式删成 null; ⇒ 语法错误 ⇒ 测试文件加载失败 ⇒ 期望的测试「没红」⇒ 变异被误判成存活。修法：replace 保持语法合法，这样声明读取真的失效 ⇒ 期望的测试必须红",
    target: "adapter-matrix/adapter-test-runner.js",
    // ⚠️ 2026-11-21：runner 里读声明的那一行**缩进变了**（为了让「声明 pass 也继续
    //   做真机对账」那段 if/else 结构清晰）⇒ find 字符串要跟着改，否则锚会「静默失效」。
    find: "        const expectDecl =\n          (doc.body && doc.body.dataset && doc.body.dataset.expectSendButton) || null;",
    replace: "        const expectDecl =\n          null;",
    testFile: "sendbutton-crosscheck.test.mjs",
    // ⚠️ 2026-11-21 全量跑（214 锚）实测：这条锚**一直"存活"，其实是 `expectTest` 指错了**。
    //
    //   原指「声明站（deepseek）：两种模式都 PASS，且打印的用例名不含「命中」二字」
    //   ⇒ 那条**断的是结果**（PASS / 用例名），而 deepseek 无论读不读声明**结果都是 PASS**
    //     （它恰好只标注了 1 个 send-button，走「没声明」那条路同样通过）
    //   ⇒ **结果相同 ⇒ 这条测试永远抓不到这类改坏**。
    //
    //   真正守住「读了声明」的是下面这条：它断的是**机制**（有没有调用、有没有读快照）。
    //   实测：把 `expectDecl` 置空后，红的是它。
    expectTest: "runner 真的调了两个判据，并且真的读了真机快照",
  },

  // ── deepseek 的 Enter 兜底（N54 / A3，2026-11-19） ─────────────────
  // 这是 deepseek 发送消息的**唯一活路径**。此前它一行测试都没有：
  // 把 dispatchEvent 删掉，整套测试照样全绿，而站点会静默发不出消息、卡到超时。
  {
    name: "deepseek 的 Enter 兜底被掐掉（dispatchEvent 不再执行）",
    why: "Enter 是 deepseek 的最后一道兜底（按钮取不到、禁用、或站点改形状时都靠它）；它不执行 = 一类消息发不出去，而且失败形态是「等回复超时」，看起来像站点慢",
    target: "src/platforms/deepseek-adapter.js",
    find: "      input.dispatchEvent(",
    replace: "      if (false) input.dispatchEvent(",
    testFile: "deepseek-clicksend.test.mjs",
    expectTest:
      "clickSend() 把 Enter keydown 派发到输入框（形状：type/key/code/bubbles 一个都不能少）",
  },
  {
    name: "deepseek 的 Enter 事件不再冒泡",
    why: "真机把 keydown 监听挂在祖先上；bubbles:false 时事件到不了，键按了等于没按",
    target: "src/platforms/deepseek-adapter.js",
    find: "          bubbles: true,",
    replace: "          bubbles: false,",
    testFile: "deepseek-clicksend.test.mjs",
    expectTest: "Enter 事件会冒泡到 document（不是只落在输入框自己身上）",
  },
  {
    name: "deepseek 把发送选择器放宽成只认 ds-button（N64）",
    why:
      "同一个输入行里左侧还有胶囊控件带 ds-button（附件等）。只按 ds-button 匹配会同时命中它，" +
      "getSendButton() 就可能点到别的控件上——而且矩阵仍可能绿（fixture 里两个都是 ds-button）。" +
      "必须由「工件反验：只命中 1 个」而不是「矩阵绿」来拦",
    target: "src/platforms/deepseek-adapter.js",
    find: '[class*="ds-button--primary"][class*="ds-button--circle"]',
    replace: '[class*="ds-button"]',
    testFile: "deepseek-clicksend.test.mjs",
    expectTest: "工件反验：选择器命中工件记录的发送控件，且不命中左侧胶囊",
  },
  {
    name: "deepseek 的禁用判定退回只读 el.disabled（N64 / N65 后判据已移到 adapter-utils）",
    why:
      "真机的发送控件是 div[role=button]，**没有 .disabled 属性**，读出来恒 undefined。" +
      "退回只读 el.disabled 就会去点一个 ds-button--disabled 的按钮，什么也不发生，" +
      "然后一路等到 Response timeout——又一次「没发出去」被记成「产品链路超时」",
    target: "src/platforms/adapter-utils.js",
    find: "  return hasDisabledClassToken(cls);",
    replace: "  return false;",
    testFile: "deepseek-clicksend.test.mjs",
    expectTest: "真机的 div 按钮没有 .disabled 属性，禁用态必须靠 ds-button--disabled 判出来",
  },
  {
    name: "deepseek 的按钮分支被当死代码删掉",
    why: "N64 之后按钮路径是活的；删了它，能取到按钮也只会敲 Enter——真机若改成「Enter 换行」就发不出去",
    target: "src/platforms/deepseek-adapter.js",
    find: "    if (button && !isDisabled(button)) {",
    replace: "    if (false) {",
    testFile: "deepseek-clicksend.test.mjs",
    expectTest: "若 getSendButton() 能返回按钮，clickSend() 优先点它而不是敲 Enter",
  },

  // ── 生产发送路径（N65，2026-11-19） ────────────────────────────────
  // 上一组锚的 target 全是 `src/platforms/*-adapter.js`。问题在于：
  // adapter 的 `clickSend()` 在 src/ 里**零生产调用点**，真正跑在浏览器里的是
  // `content-script.js` → `send-control.js`。于是「变异全杀」可能只证明了
  // 一个没人调用的函数是对的。这两条把枪口挪到真正的调用链上。
  {
    name: "生产发送路径的禁用判据退回 !button.disabled（N65 原缺陷复活）",
    why:
      "div[role=button] 没有 .disabled，`!button.disabled` 恒真 ⇒ 空态照样去点禁用控件，" +
      "点不动就 return，连 Enter 兜底都走不到。失败形态是「消息没发出去 + 等回复超时」，" +
      "而调用方看到的只是 Response timeout——又一次错误的归因方向。" +
      "⚠️ 2026-11-21 实测：N65 修复把判据从 `!isDisabled(button)` 改成了 `isDisabled(button)`" +
      "（空输入守卫）⇒ 原 find 串过时 ⇒ 变异**存活**且**不报错**",
    target: "src/content/send-control.js",
    find: "  if (button && isDisabled(button)) {",
    replace: "  if (button && !isDisabled(button)) {",
    testFile: "send-control.test.mjs",
    expectTest: "生产路径：空态（带 ds-button--disabled）回落 Enter，绝不点禁用控件",
  },
  {
    name: "content-script 改回内联实现，不再委托 send-control（N65）",
    why:
      "内联 = 摸全局 document = node:test 里跑不了 = 生产发送路径重新变成零测试。" +
      "这一步不需要把 bug 改回去，光是「脱离可测模块」就已经把守护清零了",
    target: "src/content/content-script.js",
    // ⚠️ find 必须圈住**整条语句**（含实参对象与收尾的 `});`）：只截首行会让
    // 实参对象变成裸语句 ⇒ 语法错误 ⇒ 断言没机会跑（N159 由语法自检抓出）。
    find:
      "  const result = await clickSendCore({\n" +
      "    document,\n" +
      "    config: currentConfig,\n" +
      "    findElement,\n" +
      "    isDisabled,\n" +
      "  });",
    replace: '  const result = { path: "enter", reason: "inlined" };',
    testFile: "send-control.test.mjs",
    expectTest: "结构性断言：content-script 的 handleClickSend 必须委托 send-control",
  },

  {
    name: "content-script 的 getPageState 不再转出 lastSend（N67 回退）",
    why:
      "少这一项，GET_PAGE_STATE 与 L2 回执都拿不到「走的哪条路」，N64 收口时那种" +
      "「8/8 全绿但说不出是点按钮还是敲 Enter」的窘境就会复发。" +
      "注意 getPageState 有两条 return（有/无 config），只补一处也算回退",
    target: "src/content/content-script.js",
    find: "    lastSend,\n",
    replace: "",
    testFile: "send-control.test.mjs",
    expectTest: "结构性断言（N67）：getPageState 必须转出 lastSend，L2 回执必须采它",
  },
  {
    name: "L2 回执省略 sendPath 字段（N67 回退）",
    why:
      "采了却不写进回执 = 等于没采。更隐蔽的写法是「取不到就省略字段」，" +
      "那样读的人会以为这版回执本来就没这项，而不是「问了没问到」",
    target: "real-machine/l2-platform-auto.mjs",
    find: "    sendPath,\n",
    replace: "",
    testFile: "send-control.test.mjs",
    expectTest: "结构性断言（N67）：getPageState 必须转出 lastSend，L2 回执必须采它",
  },

  // ── 4 站的模板选择器（N68，2026-11-19） ────────────────────────────
  // 这一组的靶心是 yuanbao：它是 4 站里第一个按真机工件重写的，
  // 另外三站的锚等各自重写时再补。能不能拦住，关键看「工件反验」那条用例——
  // 矩阵绿拦不住这些（fixture 也可能本身就是照选择器写的）。
  {
    name: "yuanbao 退回那四条模板选择器（N68 原缺陷复活）",
    why:
      "模板选择器在真机上 0 命中（全量回归 7/7 走 Enter）。退回去不会变红、" +
      "不会报错，只会静默地把按钮路径变成死分支 —— 而这正是 4 站绿了那么久没人发现的原因",
    target: "src/platforms/yuanbao-adapter.js",
    find: '    \'#yuanbao-send-btn[aria-label*="发送"]\',',
    replace: '    \'button[type="submit"]\',',
    testFile: "yuanbao-sendbutton.test.mjs",
    expectTest: "选择器命中工件里的发送控件",
  },
  {
    name: "yuanbao 的发送选择器去掉 aria-label 约束（会把「停止回答」当发送键）",
    why:
      "生成中同一个 #yuanbao-send-btn 的 aria-label 是「停止回答」。去掉标签约束后，" +
      "生成过程中点发送 = 点了「停止生成」，任务表现为「AI 回答突然中断」而非报错——" +
      "这类静默破坏比抛错难查得多",
    target: "src/platforms/yuanbao-adapter.js",
    find: '    \'#yuanbao-send-btn[aria-label*="发送"]\',\n    "#yuanbao-send-btn",',
    replace: '    "#yuanbao-send-btn",',
    testFile: "yuanbao-sendbutton.test.mjs",
    expectTest: "带标签的第一条选择器 0 命中，不带标签的兜底才命中",
  },
  {
    name: "isDisabled 的类名判据放宽成 includes（会误判 disabledButton 这类组件名）",
    why:
      "N68 把判据从写死 ds-button--disabled 改成按令牌结尾匹配，是为了兼容 CSS Modules 的" +
      "`SendButton_disabled__hash`。但放宽必须**有边界**：改成 includes 之后，" +
      "`disabledButton` / `disabled-hover` 都会被当成禁用 ⇒ 有字态被判成不可点 ⇒ 永远回落 Enter",
    target: "src/platforms/adapter-utils.js",
    find: "return cls.split(/\\s+/).some((token) => token !== '' && DISABLED_TOKEN.test(token));",
    replace: "return cls.includes('disabled');",
    testFile: "send-control.test.mjs",
    expectTest: "CSS Modules 的 `_disabled__<hash>` 同样算禁用",
  },

  // ── A/B 实验对象与冻结样本解耦（B1/B2，2026-11-19） ─────────────────
  // 解耦的价值全在「有人改错时会不会红」：不红，就只是把耦合换了个名字。
  {
    name: "A/B 实验对象越出冻结样本集（把活跃站 qianwen 塞进去）",
    why: "红线是「不许拿活跃站当 A/B 实验对象」——活跃站是交付源，实验会扰动它；越界必须当场红，不许静默通过。⚠️ 2026-11-21 解冻 longcat 后 AB_PLATFORMS 变成空数组（A/B 命题已有反证 ⇒ 退役）⇒ 原锚的 find 串已不存在 ⇒ 变异会存活且不报错（deepseek 那次同款坑）⇒ 锚改成往空名单里塞 qianwen",
    target: "real-machine/platform-freeze.mjs",
    find: "export const AB_PLATFORMS = Object.freeze([]);",
    replace: 'export const AB_PLATFORMS = Object.freeze(["qianwen"]);',
    testFile: "session-wall-ab.test.mjs",
    expectTest: "A/B 实验对象必须是冻结样本的子集（不许拿活跃站做实验）",
  },
  {
    name: "session-wall-ab 改回读冻结名单当实验对象",
    why: "B1 要拆掉的耦合。2026-11-19 解冻 deepseek 后两个常量都是 ['longcat']，这条变异在值层面成了等价变换——全量变异实测存活，所以必须靠结构性断言验来源，不能靠值级断言",
    target: "real-machine/session-wall-ab.mjs",
    find: "  const platforms = [...AB_PLATFORMS];",
    replace: "  const platforms = [...FROZEN_AB_PLATFORMS];",
    testFile: "session-wall-ab.test.mjs",
    expectTest: "实验对象的来源只能是 AB_PLATFORMS，不许改读冻结名单",
  },

  // ── 计划工件留档：默认拒绝覆盖（B3，2026-11-19）─────────────────────
  // 守卫的价值全在「覆盖历史证据这件事会不会被一次重跑顺带完成」。
  {
    name: "覆盖判据的默认结局从 refuse 改回 create（即回到无条件覆盖）",
    why: "plan 文件名只带日期，同一天重跑就会盖掉现场记录；2026-11-19 真发生过一次（靠 git checkout 才还原）。默认必须是拒绝",
    target: "real-machine/session-wall-ab.mjs",
    find: '    action: "refuse",',
    replace: '    action: "create",',
    testFile: "session-wall-ab.test.mjs",
    expectTest: "main：目标处已有内容不同的工件时，一个文件都不写（退出码 2）",
  },
  {
    name: "同内容也重写（identical 分支被废）",
    why: "identical 的意义是不刷 mtime——否则一份旧工件会被 mtime 伪装成「刚生成的新产物」，而内容审计看不出来",
    target: "real-machine/session-wall-ab.mjs",
    find: "  if (existing === next) {",
    replace: '  if (existing === "__never_equal__") {',
    testFile: "session-wall-ab.test.mjs",
    expectTest: "main：重跑一律拒绝覆盖，唯一的出口是显式放行；放行后仍跳过同内容的文件",
  },
  {
    name: "force 判据反向（不显式放行反而覆盖，放行了才拒绝）",
    why: "出口反了比没有出口更糟：正常用法被挡、误用被放行，而错误信息看起来还算「在保护你」",
    target: "real-machine/session-wall-ab.mjs",
    find: "  if (force) {",
    replace: "  if (!force) {",
    testFile: "session-wall-ab.test.mjs",
    expectTest: "main：重跑一律拒绝覆盖，唯一的出口是显式放行；放行后仍跳过同内容的文件",
  },
  {
    name: "拒绝理由不再给放行办法（只报错不给出口）",
    why: "只报错不给出口，下一个人遇到红只会把守卫删掉——拒绝必须自带一条能走的路",
    target: "real-machine/session-wall-ab.mjs",
    find: '      "确认要覆盖时加 FORCE_OVERWRITE=1，或改 OUT 写到别的路径。",',
    replace: '      "不许覆盖。",',
    testFile: "session-wall-ab.test.mjs",
    expectTest: "写盘判据：不存在 ⇒ create，相同 ⇒ identical，不同 ⇒ refuse，显式放行才覆盖",
  },

  // ── 虚拟列表假超时的根修（2026-11-12，见 RESULT §19.7） ───────────
  // 四轮 A/B 全部 723.x s 失败、截图却显示 AI 已答完：长会话卸载旧回答，
  // 计数不涨 ⇒ countGrew 恒 false。下面把「内容型增长信号」的每一环
  // 都做成可证伪的守护，任何一环被改回去都必须有具体测试变红。
  {
    name: "完成判据退回只认计数增长（虚拟列表假超时原样复活）",
    why: "ready 只看 countGrew 就是修复前的样子：deepseek / longcat 每一步都白等满 180s",
    target: "src/utils/wait-policy.js",
    find: "    ready: hasNewReply({ countGrew, content, baselineContent }) && stable,",
    replace: "    ready: Boolean(countGrew) && stable,",
    testFile: "wait-policy.test.mjs",
    expectTest: "虚拟列表：消息数不涨、正文换了，稳定满 8 秒仍判完成（deepseek/longcat 假超时根治）",
  },
  {
    name: "为了修虚拟列表把已绿的计数通道砸了",
    why: "只认内容通道会让 5 个活跃站（无基准）全部退化成永远等不到完成",
    target: "src/utils/wait-policy.js",
    find: "  if (countGrew) return true;",
    replace: "  if (false) return true;",
    testFile: "wait-policy.test.mjs",
    expectTest: "内容连续稳定满窗口才算完成",
  },
  {
    name: "没有内容基准时静默放宽全局判据",
    why: "老信封/白名单外平台没有基准，一旦也走内容通道，静止的旧消息会被当成新回复 ⇒ 太早成功",
    target: "src/utils/wait-policy.js",
    find: '  if (typeof baselineContent !== "string") return false;',
    replace: "  if (false) return false;",
    testFile: "wait-policy.test.mjs",
    expectTest: "没有内容基准时，计数不涨一律不算新回复（不许静默放宽全局判据）",
  },
  {
    name: "contentGrew 退化成「非空即算新回复」",
    why: "不看基准就等于把发送前那条一直没变的旧回答判成本轮回复",
    target: "src/utils/wait-policy.js",
    find: "  return text.length > 0 && text !== base;",
    replace: "  return text.length > 0;",
    testFile: "wait-policy.test.mjs",
    expectTest: "contentGrew：只认「非空且与基准不同」，空串和旧回答都不算新回复",
  },
  {
    name: "内容型增长信号被悄悄晋升为所有平台的默认行为",
    why: "白名单是实测证据驱动的实验开关；放开等于让未验证的 5 站也换判据",
    target: "src/utils/wait-policy.js",
    find: "  return CONTENT_GROWTH_PLATFORM_IDS.includes(platformId);",
    replace: "  return true;",
    testFile: "wait-policy.test.mjs",
    expectTest: "内容型增长信号只开给有真机假超时证据的站点，已绿的 5 站行为不变",
  },
  {
    name: "续等就地猜一个内容基准",
    why: "续等开始时回复可能已落地，就地取会把新回答当基准 ⇒ 内容通道恒 false",
    target: "src/utils/retry-policy.js",
    find: '  return typeof baselineContent === "string" ? baselineContent : null;',
    replace: '  return "就地猜一个基准";',
    testFile: "retry-semantics.test.mjs",
    expectTest: "续等的内容基准只认字符串，缺失/null 就关掉内容通道（不就地猜一个基准）",
  },
  {
    name: "发送前不再记录最新正文",
    why: "没有 baselineContent，虚拟列表站点的内容通道一开始就关着，四轮假超时原样复活",
    target: "src/content/content-script.js",
    find:
      "  const baselineContent = shouldTrackBaselineContent(currentPlatformId)\n" +
      "    ? latestContentOf(baselineMessages)\n" +
      "    : null;",
    replace: "  const baselineContent = null;",
    testFile: "adapter-wait.test.mjs",
    expectTest: "虚拟列表：消息数不涨但正文换了，SEND_TO_AI 仍把新回答带回来",
  },
  {
    name: "等待采样丢掉内容基准（只记不用的假修复）",
    why: "记录了却没传给 sampleWaitState，等于什么都没修",
    target: "src/content/content-script.js",
    find: "        baselineContent: initialContent,\n",
    replace: "",
    testFile: "adapter-wait.test.mjs",
    expectTest: "虚拟列表：消息数不涨但正文换了，SEND_TO_AI 仍把新回答带回来",
  },
  {
    name: "失败信封不再带回内容基准",
    why: "后台收不到基准，续等就只剩恒 false 的计数通道",
    target: "src/content/content-script.js",
    find: "    baselineContent: resolveBaselineContent(error?.baselineContent),",
    replace: "    baselineContent: null,",
    testFile: "adapter-wait.test.mjs",
    expectTest: "WAIT_FOR_RESPONSE 再超时：失败信封仍带回两个基准，续等链不许断",
  },
  {
    name: "续等再超时时把内容基准丢了（续等链第二环断）",
    why: "第一次续等再超时后信封不带基准，第三次续等会退化成假超时",
    target: "src/content/content-script.js",
    find: "        error.baselineContent = initialContent;",
    replace: "        error.baselineContent = null;",
    testFile: "adapter-wait.test.mjs",
    expectTest: "WAIT_FOR_RESPONSE 再超时：失败信封仍带回两个基准，续等链不许断",
  },
  {
    name: "后台不认信封里的内容基准",
    why: "信封带了也没用：error 上没挂，_resumeWaitForResponse 就收不到",
    target: "src/background/pack-executor.js",
    find: '  if (typeof response.baselineContent === "string") {',
    replace: "  if (false) {",
    testFile: "retry-semantics.test.mjs",
    expectTest: "虚拟列表站点超时：续等消息必须把发送前的内容基准一并带回页面",
  },
  {
    name: "续等调用丢掉内容基准",
    why: "从 error 到 _resumeWaitForResponse 这一环断了，页面收不到基准",
    target: "src/background/pack-executor.js",
    find: "                  error.baselineContent,\n",
    replace: "                  undefined,\n",
    testFile: "retry-semantics.test.mjs",
    expectTest: "虚拟列表站点超时：续等消息必须把发送前的内容基准一并带回页面",
  },
  {
    name: "续等消息里丢掉 baselineContent",
    why: "消息协议这一端断了，等于上一条变异",
    target: "src/background/pack-executor.js",
    find:
      "      // 内容基准必须跟着续等一路走：丢了就等于把内容通道关掉，\n" +
      "      // 虚拟列表站点第二次续等又会退化成「计数不涨 ⇒ 假超时」。\n" +
      "      baselineContent,\n",
    replace: "",
    testFile: "retry-semantics.test.mjs",
    expectTest: "虚拟列表站点超时：续等消息必须把发送前的内容基准一并带回页面",
  },

  // ── longcat 的会话边界入口（2026-11-12 A/B 第 4 轮 B 组作废的根因） ─
  {
    name: "longcat 的 newChat 被清空（B 组边界又变成降级照发）",
    why: "探针证明真入口是 span「开启新对话」/ div.new-content，没有 adapter 声明就谁也找不到 ⇒ available:false / 6→6，该轮作废",
    target: "src/platforms/longcat-adapter.js",
    find:
      '  newChat: [\n' +
      '    ".v-slider-header .new-content",\n' +
      '    ".slider-header .new-content",\n' +
      '    "div.new-content span",\n' +
      "  ],",
    replace: "  newChat: [],",
    testFile: "new-session-control.test.mjs",
    expectTest: "longcat：真入口是 div.new-content 里的「开启新对话」，不是历史项 div.conv-title",
  },
  {
    name: "longcat 的 newChat 指到历史会话诱饵 div.conv-title",
    why: "conv-title 的「新对话」是历史会话标题，点它只会切回旧会话；waitForSessionReset 判不出消息数下降 ⇒ 如实失败",
    target: "src/platforms/longcat-adapter.js",
    find:
      '  newChat: [\n' +
      '    ".v-slider-header .new-content",\n' +
      '    ".slider-header .new-content",\n' +
      '    "div.new-content span",\n' +
      "  ],",
    replace: '  newChat: ["div.conv-title"],',
    testFile: "new-session-control.test.mjs",
    expectTest: "longcat：真入口是 div.new-content 里的「开启新对话」，不是历史项 div.conv-title",
  },
  {
    name: "为了让 longcat 找到入口把公共标签兜底放宽到所有 div",
    why: "一旦扫所有 div，历史会话列表里的 div.conv-title「新对话」会被当成新对话入口误点，静默切到旧会话",
    target: "src/content/new-session-control.js",
    find:
      '  "button",\n' +
      '  \'[role="button"]\',\n' +
      '  "a",\n',
    replace:
      '  "button",\n' +
      '  \'[role="button"]\',\n' +
      '  "a",\n' +
      '  "div",\n',
    testFile: "new-session-control.test.mjs",
    expectTest: "longcat：没声明 newChat 时宁可降级，也不许误点历史会话项",
  },

  // ── deepseek 的 adapter 级精确文案逃生口（2026-11-12 ab3 B 组作废根因） ─
  //
  // 与上面 longcat 那组不同：deepseek 的真入口 `<span>开启新对话</span>`
  // 没有稳定 CSS hook，所以这一组锚守的是**逃生口本身**——
  // 「只在声明方启用 / 文案全等 / 可见 / 非输入区 / 点完真的清空」，
  // 少任何一层都会把 B 组的 available 变成凭空捏造的 true。
  // 全部指向独立文件 deepseek-new-session.test.mjs，可用 MUTATION_TESTFILE 秒级预检。
  {
    name: "deepseek 的 newChatText 逃生口被删掉（B 组边界又变成降级照发）",
    why: "ab3 真机回执 sessionResets[0] 就是 {available:false, strategy:none, 3→3}；删掉声明等于把那一轮作废状态原样复原",
    target: "src/platforms/deepseek-adapter.js",
    find:
      "  newChatText: {\n" +
      '    selector: "span",\n' +
      '    texts: ["开启新对话"],\n' +
      "  },",
    replace: "  newChatText: null,",
    testFile: "deepseek-new-session.test.mjs",
    expectTest: "deepseek：裸 span「开启新对话」+ 哈希祖先，仍能找到并真的清空 12→0",
  },
  {
    name: "deepseek 逃生口文案被换成历史会话诱饵的「新对话」",
    why: "按模糊文案找会命中 longcat 历史项同款「新对话」，静默切回旧会话；这里必须是探针实证的全等文案",
    target: "src/platforms/deepseek-adapter.js",
    find: '    texts: ["开启新对话"],',
    replace: '    texts: ["新对话"],',
    testFile: "deepseek-new-session.test.mjs",
    expectTest: "deepseek：裸 span「开启新对话」+ 哈希祖先，仍能找到并真的清空 12→0",
  },
  {
    name: "精确文案层把 wanted.has 放宽成 includes",
    why: "一旦模糊匹配，「开启新对话（Pro）」这类营销后缀会被当成入口点下去，而真正该点的侧栏入口反而可能被跳过",
    target: "src/content/new-session-control.js",
    find: '      if (wanted.has(text)) return { el, how: "adapter-text-match" };',
    replace:
      '      if (text.includes(textRule.texts[0])) return { el, how: "adapter-text-match" };',
    testFile: "deepseek-new-session.test.mjs",
    expectTest: "deepseek：文案必须全等，近似文案「开启新对话（Pro）」不许蒙混过关",
  },
  {
    name: "逃生口省掉 isElementRendered 渲染闸",
    why: "隐藏的 hover-reveal / 已下线模板里也有同名 span，不判可见就会点到一个不存在的入口并回报成功",
    target: "src/content/new-session-control.js",
    find:
      "      if (!isElementRendered(el)) continue;\n" +
      "      if (el.closest(COMPOSER_ZONE_SELECTOR)) continue;\n" +
      '      const text = (el.textContent || "").trim();',
    replace:
      "      if (el.closest(COMPOSER_ZONE_SELECTOR)) continue;\n" +
      '      const text = (el.textContent || "").trim();',
    testFile: "deepseek-new-session.test.mjs",
    expectTest: "deepseek：不可见的同名 span 不许认（渲染闸不能省）",
  },
  {
    name: "逃生口省掉 COMPOSER_ZONE 输入区闸",
    why: "输入/发送区旁边的同名 span 不是新对话入口；先出现的诱饵会被当成入口，真入口永远轮不到",
    target: "src/content/new-session-control.js",
    find:
      "      if (el.closest(COMPOSER_ZONE_SELECTOR)) continue;\n" +
      '      const text = (el.textContent || "").trim();\n' +
      '      if (wanted.has(text)) return { el, how: "adapter-text-match" };',
    replace:
      '      const text = (el.textContent || "").trim();\n' +
      '      if (wanted.has(text)) return { el, how: "adapter-text-match" };',
    testFile: "deepseek-new-session.test.mjs",
    expectTest: "deepseek：输入区里的同名 span 不许认（COMPOSER_ZONE 闸不能省）",
  },
  {
    name: "把逃生口从 adapter 级偷偷放宽成全局默认",
    why: "全局扫 span 会让 5 个活跃站也命中裸 span；尤其 longcat 历史会话 div 结构下的同名文案会静默切回旧会话",
    target: "src/content/new-session-control.js",
    find: "  const textRule = config?.newChatText;",
    replace:
      '  const textRule = config?.newChatText || { selector: "span", texts: NEW_SESSION_TEXTS };',
    testFile: "deepseek-new-session.test.mjs",
    expectTest: "没声明 newChatText 的平台：裸 span「开启新对话」必须找不到，宁可降级",
  },
  {
    name: "为了让 deepseek 找到入口把公共标签兜底放宽到所有 span",
    why: "这是最 tempting 的「简单修法」：span 一进公共兜底，longcat 历史会话诱饵与所有站点同名文案一起被误点",
    target: "src/content/new-session-control.js",
    find:
      '  "button",\n' +
      '  \'[role="button"]\',\n' +
      '  "a",\n',
    replace:
      '  "button",\n' +
      '  \'[role="button"]\',\n' +
      '  "a",\n' +
      '  "span",\n',
    testFile: "deepseek-new-session.test.mjs",
    expectTest: "公共层只加文案、不放宽标签：NEW_SESSION_TEXTS 有「开启新对话」，选择器表无裸 span/div",
  },
  {
    name: "waitForSessionReset 被改成「点过就算重置」",
    why: "< 改 <= 会让「点了没清空」也回报 available:true，B 组验收判据 messageCountAfter < Before 从此可以凭空成立",
    target: "src/content/new-session-control.js",
    find: "    if (last < beforeCount) return last;",
    replace: "    if (last <= beforeCount) return last;",
    testFile: "deepseek-new-session.test.mjs",
    expectTest: "deepseek：找到了入口但点了没清空，仍判 available:false（不假装重置）",
  },

  // ── 登录判据（N34：游客态也有输入框，只看 composer 会误判已登录）──────
  {
    name: "登录判据退回「只看输入框可见」",
    why:
      "这是 N34 本身：stepfun 等游客态首页同样渲染输入框，退回单一判据后未登录会被当成已登录，" +
      "脚本照常发消息并超时，把「没登录」误诊成「产品链路超时」——错误结论比无结论更坏",
    target: "real-machine/login-verdict.mjs",
    find: "  if (Array.isArray(s.hints) && s.hints.length) {",
    replace: "  if (false) {",
    testFile: "login-verdict.test.mjs",
    expectTest: "N34 回归：composer 可见但页面有登录提示 ⇒ 判未登录，不是已登录",
  },
  {
    name: "登录判据不再检查认证路径",
    why:
      "被重定向到 /sign_in 时页面通常仍有可渲染的输入框骨架，去掉路径判据会把登录墙当成已登录",
    target: "real-machine/login-verdict.mjs",
    find: '  if (AUTH_PATH.test(String(s.url || ""))) return { loggedIn: false, why: `仍在认证页 ${s.url}` };',
    replace: '  if (false) return { loggedIn: false, why: `仍在认证页 ${s.url}` };',
    testFile: "login-verdict.test.mjs",
    expectTest: "N34 回归：composer 可见但仍在认证页 ⇒ 判未登录",
  },
  {
    name: "登录判据不检查登录弹窗容器（N63 主因）",
    why:
      "yuanbao/chatglm 的登录墙是「先渲染输入框与侧栏，再把扫码弹窗盖上」，弹窗文案异步插入、" +
      "单次采样常采不到；去掉容器可见性判据后两站会被判成已登录，真机按「有人登录了」直接开跑，" +
      "产出 3 个 Response timeout（2026-11-19 实际发生）",
    target: "real-machine/login-verdict.mjs",
    find: "  if (s.loginModal?.visible) {",
    replace: "  if (false) {",
    testFile: "login-verdict.test.mjs",
    expectTest: "N63 回归：登录弹窗可见 ⇒ 判未登录，即使输入框在弹窗底下可见",
  },
  {
    name: "账号区的「登录」入口被当成账号信号（N63 二次误判）",
    why:
      "chatglm 账号区写「登录 登录送积分好礼」、yiyan 写「请登录」——这两句是未登录的铁证。" +
      "把负向判定去掉后，「账号区有文字 ⇒ 有账号信号」会把两站判成已登录并可登记为登录证据",
    target: "real-machine/login-verdict.mjs",
    find: "  if (Array.isArray(s.accountSignal?.loginCta) && s.accountSignal.loginCta.length) {",
    replace: "  if (false) {",
    testFile: "login-verdict.test.mjs",
    expectTest: "N63 回归：账号区只有「登录」入口 ⇒ 判未登录（不是「有账号信号」）",
  },
  {
    name: "预检改回只读 looksLikeLogin（不调统一判据）",
    why:
      "预检自备一把更宽松的尺子（只匹配 URL+标题）时，looksLikeLogin:false 会被读成「已登录」——" +
      "2026-11-19 我据此宣称「不需要手动登录」，白烧一轮 5 站回归。结构性断言守的是尺子来源，不是取值",
    target: "real-machine/l2-platform-auto.mjs",
    find: "      const loginState = await probeLogin(page);",
    replace: "      const loginState = { hints: [], account: {} };",
    testFile: "login-verdict.test.mjs",
    expectTest: "N63 回归：预检必须调 login-verdict 的判据，不许自备一把更宽松的尺子",
  },
  {
    name: "登录判据删掉页面级「登录」入口检查（N68 游客态假绿复活）",
    why:
      "stepfun 游客态的「登录」按钮祖先链是 li.menu-item → ul → div，类名里没有 " +
      "account/avatar ⇒ 账号容器扫描看不到它。删掉这条就只剩「composer 可见」，" +
      "游客态被判成已登录，L2 照常注入并点击，然后卡在 Response timeout —— " +
      "又一次把「没登录」误诊成「产品链路超时」（与 N34/N63 同一归因陷阱）",
    target: "real-machine/login-verdict.mjs",
    find: "  if (Array.isArray(s.pageCta) && s.pageCta.length) {",
    replace: "  if (false) {",
    testFile: "login-verdict.test.mjs",
    expectTest: "N68 回归：composer 可见、无提示语、无弹窗，但页面有「登录」控件 ⇒ 仍未登录",
  },
  {
    name: "解冻留痕省掉「预检不判」这条（N35 误报源之一）",
    why:
      "PRECHECK 只打开 CANDIDATES，从不碰 PLATFORM；去掉这条后会对已移出白名单的默认 " +
      "qianwen 断言解冻与否，打出「已按 ALLOW_FROZEN=1 放行」——而没人解冻过",
    target: "real-machine/platform-freeze.mjs",
    find: "  if (opts.precheck === true) return false;\n",
    replace: "",
    testFile: "platform-freeze.test.mjs",
    expectTest: "N35 回归：预检 + 真的解冻过，仍不许打（这条才守住 precheck 分支）",
  },
  {
    name: "解冻留痕判据退回 !policy.active 代理（N35 误报源之二）",
    why:
      "冻结未解冻时 active=false，用 !active 当「已解冻」会把「没解冻」报成「解冻了」；" +
      "这正是 2026-11-18 实测踩到的那条假日志",
    target: "real-machine/platform-freeze.mjs",
    find: '  return typeof policy?.unfrozenBy === "string" && policy.unfrozenBy.length > 0;',
    replace: "  return !policy?.active;",
    testFile: "platform-freeze.test.mjs",
    expectTest: "N35 回归：冻结但未解冻 ⇒ 不打（旧实现会在这里误报）",
  },
  // ── 已接线状态绊线（N36：2026-11-22 用户授权接线后判据翻转）──
  // 现在守护的是「四路入口同时存在」：service-worker / popup / 目标白名单 / 文档。
  // 拆掉任一路都必须红，否则就是半接线——比明确未接线更坏。
  {
    name: "拆掉 service-worker 的 EXECUTE_MULTI_PLATFORM 消息分支（N36 半接线）",
    why:
      "popup 还能点、执行器还在，但后台不接消息 ⇒ 用户点了没有任何反应。" +
      "这正是旧实现「代码在、没入口」的翻版，绊线必须当场变红",
    target: "src/background/service-worker.js",
    find: '    case "EXECUTE_MULTI_PLATFORM":',
    replace: '    case "EXECUTE_MULTI_PLATFORM_DISABLED":',
    testFile: "multiplatform-unwired.test.mjs",
    expectTest: "service-worker 必须接上 EXECUTE_MULTI_PLATFORM 并调用执行器",
  },
  {
    name: "popup 改发一个不存在的消息类型（N36 半接线）",
    why:
      "界面还在，但点下去发到后台的是另一个 type ⇒ 前端「看起来接好了」而链路已断。" +
      "静态判据要能看出这一面被拆掉",
    target: "public/popup.js",
    find: '      type: "EXECUTE_MULTI_PLATFORM",',
    replace: '      type: "EXECUTE_MULTI_PLATFORM_DISABLED",',
    testFile: "multiplatform-unwired.test.mjs",
    expectTest: "popup 必须有多平台勾选 UI 并发送 EXECUTE_MULTI_PLATFORM",
  },
  {
    name: "多平台生产目标白名单混入冻结站 stepfun（N81 红线）",
    why:
      "用户裁定冻结 stepfun / kimi / longcat；多平台入口一旦把冻结站加回生产目标，" +
      "就会在没人点名的情况下重新碰到站点侧故障，把项目带偏",
    target: "src/background/multi-platform-targets.js",
    find: '    id: "yuanbao",',
    replace: '    id: "stepfun",',
    testFile: "multiplatform-unwired.test.mjs",
    expectTest: "生产目标白名单必须与真机活跃站一致",
  },
  {
    name: "零真实回复时允许回落到 mock 共识（N36 诚实性）",
    why:
      "把「没有任何平台回复」写成成功，是最隐蔽的假跑通：后端 mock 会给出看似正常的共识与风格文本。" +
      "执行器必须在这一步直接失败",
    target: "src/background/multi-platform-executor.js",
    find: "    if (!platformExecution.aiResponses.length) {",
    replace: "    if (false) {",
    testFile: "multiplatform-executor.test.mjs",
    expectTest: "零真实回复时直接失败，禁止回落到 mock 共识",
  },
  {
    name: "N71 判定器把「事后事件」当成原因（因果方向倒置）",
    why:
      "`pickCausalEvent` 一旦接受「事件发生在写入之后」，就把**结果当原因**：" +
      "2026-11-21 实测 chatglm 的 token 在 07:10:28.668 被写，" +
      "最近的 probe-guest 事件是 07:11:08.033（**晚 39.4s**）⇒ 旧的双向判据 " +
      "`|gap| <= 120` 把它当「对齐」⇒ 判定器输出「坐实『打开页面即触发』」" +
      "⇒ ⇒ 一个**在变化之后才开始**的探针不可能造成那次变化。" +
      "锚守的就是这条单向性：事件在前才算因。",
    target: "real-machine/token-watch-verdict.mjs",
    find: "    if (gap < -ALIGN_PRE_TOLERANCE_S) {",
    replace: "    if (false) {",
    testFile: "token-watch-verdict.test.mjs",
    expectTest: "★★★ 事件发生在写入**之后** 39 秒 ⇒ **不算对齐**（不能把结果当原因）",
  },
  // ⚠️ 2026-11-21：原锚「同一秒的多条 cookie 数成多个样本」已**退役** ——
  //   它的 find 字符串（`new Set(passive.map(...))`）已被「事件簇」取代，
  //   锚会「静默失效」（找不到片段 = 不会变红，但也不再守护任何东西）。
  //   ⇒ 守护已由下面那条「事件簇退回按时刻去重」接手（覆盖面更宽：同秒与同会话都管）。
  {
    name: "N71 判定器把「坐实」的门槛降回 1 个事件",
    why:
      "1 次偶发事件分不清「站点换票 / 第三方请求 / 我们的探针」⇒ 它只能说" +
      "「方向明确」，不能说「坐实」。门槛降回 1 就是让一次巧合拿到结论的措辞。",
    target: "real-machine/token-watch-verdict.mjs",
    find: "  const enough = passiveEvents.length >= ENOUGH_PASSIVE_EVENTS;",
    replace: "  const enough = passiveEvents.length >= 1;",
    testFile: "token-watch-verdict.test.mjs",
    expectTest: "★★ 只有 1 个被动事件 ⇒ **只给「方向明确」，不给「坐实」**（2026-11-21 加）",
  },
  {
    name: "N71 关联器退回「点窗口」模型（看不见长会话中的写入）",
    why:
      "旧关联器只找 `acquire` 这一个**瞬间**（±120s）。实测：chatglm 的 token " +
      "写在一个 197 秒长会话的**第 192 秒**，acquire 距写入 192.5s > 120s " +
      "⇒ 关联器算出「没有候选」⇒ 判定器只看到一个「晚 39 秒」的事件 " +
      "⇒ 误判成「因果倒置」。真实情况不是「我们没到场」，而是「**我们一直在场**」。" +
      "锚守的就是「区间覆盖优先于近邻事件」这一条。",
    target: "real-machine/token-watch-verdict.mjs",
    find: "      const inside = c.coverage && c.coverage.fromAt ? c.coverage : null;",
    replace: "      const inside = null;",
    testFile: "token-watch-verdict.test.mjs",
    expectTest: "★★★ 写入落在**长会话中间** ⇒ 算对齐（旧的点窗口看不到它）",
  },
  {
    name: "N71 把「从未 release 的会话」也当成覆盖证据",
    why:
      "实测有 4 个会话从 acquire 之后再没有 release（日志里出现 `stolen` = 锁被抢）。" +
      "把它们也当覆盖 ⇒ 当天之后**每一笔**写入都能被它们「解释」掉 " +
      "⇒ 区间模型退化成「什么都对得上」，比没有模型更糟。",
    target: "real-machine/token-watch-offline.mjs",
    find: "    .filter((s) => s.closed && t >= s.from && t <= s.to)",
    replace: "    .filter((s) => t >= s.from && (s.to === null || t <= s.to))",
    testFile: "token-watch-verdict.test.mjs",
    expectTest: "★★ 未关闭会话**不算覆盖**（否则整天每一笔都能被「解释」掉）",
  },
  {
    name: "N71 去掉「登录相位」判据（会话开头的写入也算被动证据）",
    why:
      "13 条 `browser-attach` 变化的 phaseS 全部 ≤2 秒（会话第 1–2 秒 ⇒ 登录那一刻），" +
      "而唯一的被动事件 phaseS=192（会话共 198 秒）。" +
      "去掉相位判据 ⇒ 「登录动作」会被当成「打开页面即触发」的证据。",
    target: "real-machine/token-watch-verdict.mjs",
    find: "      const deepInSession = inside !== null && (inside.phaseS ?? 0) > LOGIN_PHASE_MAX_S;",
    replace: "      const deepInSession = true;",
    testFile: "token-watch-verdict.test.mjs",
    expectTest: "★★ 相位判据：会话**开头**的写入不算被动证据（可能是登录那一刻）",
  },
  {
    name: "N80 `stolen` 按「小偷的 pid」配对会话（受害者永不关闭）",
    why:
      "日志实测 11 条 stolen 全部形如 { pid: 30064, previousPid: 29549 }：" +
      "**pid = 抢到锁的人**，`previousPid` = **被抢的人**。" +
      "按 `e.pid` 配对 ⇒ ① 受害者会话永不关闭（看着像「泄漏」）" +
      "② 小偷的 stolen 事件配不到自己的 acquire ⇒ 被丢弃 " +
      "③ 小偷之后的 release 也没有 acquire 可配 ⇒ 也丢弃 " +
      "⇒ ⇒ 11 条 stolen **一条都没被用上**，stolen 之后的会话在模型里全部隐身。",
    target: "real-machine/token-watch-offline.mjs",
    find: '      const victimPid = e.event === "stolen" ? (e.previousPid ?? e.pid) : e.pid;',
    replace: "      const victimPid = e.pid;",
    testFile: "token-watch-verdict.test.mjs",
    expectTest: "★★★ `stolen` 关的是**被抢的人**（previousPid），同时给小偷开会话",
  },
  {
    name: "N71 事件簇退回「按写入时刻去重」（同一次换票被数成多个样本）",
    why:
      "实测 stepfun 的 3 条 cookie 写在**同一会话内**、跨度 **27 秒** —— 那是一次换票。" +
      "按时刻去重会把它们数成 **3 个独立样本** ⇒ 「坐实」门槛被悄悄绕过。",
    target: "real-machine/token-watch-verdict.mjs",
    find: "  const passiveEvents = clusterEvents(passive);",
    replace: "  const passiveEvents = [...new Set(passive.map((p) => p.writtenAt))];",
    testFile: "token-watch-verdict.test.mjs",
    // ⚠️ 指向**走 judgeObservation 的那条**，不是纯函数那条 ——
    //   只测 `clusterEvents` 挡不住「接线被换掉」（变异检查实测发现）。
    expectTest: "★★★ 走 `judgeObservation` 的聚类：同会话 27 秒 3 条 ⇒ 被动事件簇只有 1 个",
  },
  {
    name: "N71 把「都没有会话信息」的条目凑成一簇",
    why:
      "分组键一旦退化成「全都是 null 就算同组」，几次**互不相干**的变化会被凑成 1 个事件" +
      "⇒ 又一次凭「没有证据」制造证据。",
    target: "real-machine/token-watch-verdict.mjs",
    find: "    p.sessionPid != null ? `s:${p.sessionPid}` : `t:${p.writtenAt}`;",
    replace: "    `s:${p.sessionPid}`;",
    testFile: "token-watch-verdict.test.mjs",
    expectTest: "★ 没有会话信息的两条（相隔 30 秒、在窗口内）⇒ 仍是 **2 簇**",
  },
  {
    name: "N71 拿 `reissued` 的**有效期**去做时间对齐（算一个不存在的时刻）",
    why:
      "`reissued` 变化的 `to` 是**新的 expires**，不是「写入时刻」。" +
      "拿它对齐会得出「reissued 0/8 对齐（人主动登录造成）」——" +
      "这句解释是**错的**：不是「人登录所以对不上」，而是**这个字段不该被对齐**。",
    target: "real-machine/token-watch-verdict.mjs",
    find: "      if (kind === \"reissued\") {",
    replace: "      if (false) {",
    testFile: "token-watch-verdict.test.mjs",
    expectTest: "★★ `reissued` **不参与对齐**（它的 `to` 是有效期，不是写入时刻）",
  },
  {
    name: "N71 锚点分析只用 `phase`、丢掉「距会话结束」这条腿",
    why:
      "只报「距会话开始多久」会把人引向「打开页面 N 分钟后定时刷新」这一个解释；" +
      "实测 toEnd 中位 7s、4/5 条在 10 秒内 ⇒ 另一头的解释「关闭前收尾触发」同样成立。" +
      "砍掉 toEnd 这条腿 = 把一个未定的问题报成已定的问题。",
    target: "real-machine/token-watch-verdict.mjs",
    find: "    toEndSpread <= 10",
    replace: "    false",
    testFile: "token-watch-verdict.test.mjs",
    expectTest: "★★★ `toEnd` 紧（极差 ≤10s）⇒ 判「锚在会话结尾」",
  },
  {
    name: "N71 锚点分析把「会话开头的写入」也算进来（toEnd 恒≈会话长度）",
    why:
      "会话开头的写入 toEnd ≈ 整个会话长度 ⇒ 混进来会把「锚在结尾」稀释成「分不清」。",
    target: "real-machine/token-watch-verdict.mjs",
    find: "  const deep = list.filter((x) => x.phaseS != null && x.phaseS > LOGIN_PHASE_MAX_S);",
    replace: "  const deep = list.filter((x) => x.phaseS != null);",
    testFile: "token-watch-verdict.test.mjs",
    expectTest: "★ 会话**开头**的写入不参与锚点分析（否则 toEnd 恒≈会话长度）",
  },
  {
    name: "N71 锚点实验用「距打开」做分界（结论会随 --minutes 漂移）",
    why:
      "采样等间隔，但**关闭时刻是人为的**：`--minutes` 一变，「距打开」全变、「距关闭」不变。" +
      "用「距打开」做分界 ⇒ 换个参数就换个结论 ⇒ 那个结论是**实验参数**的产物，不是站点行为。",
    target: "real-machine/token-anchor-experiment.mjs",
    find: "    const toEndS = Math.round((closeMs - samples[i].atMs) / 1000);",
    replace: "    const toEndS = Math.round(samples[i].atMs / 1000);",
    testFile: "token-anchor-experiment.test.mjs",
    expectTest: "★★★ 只在尾段变 ⇒ 判 `anchor-tail`",
  },
  {
    name: "N71 锚点实验把「什么也没变」当成结论（阴性结果当证据）",
    why:
      "没变可能是未登录、站点这次不换、会话太短 —— 这些都不支持任何一种锚点。" +
      "把 `no-change` 报成 `anchor-tail` 就是**把阴性结果当证据**。",
    target: "real-machine/token-anchor-experiment.mjs",
    find: '      verdict: "no-change",',
    replace: '      verdict: "anchor-tail",',
    testFile: "token-anchor-experiment.test.mjs",
    expectTest: "★★★ 什么也没变 ⇒ `no-change`，且**明说零信息量**",
  },
  {
    name: "N71 锚点实验把次要 cookie 也记进证据（噪音淹掉信号）",
    why:
      "只该记**关键凭据**。混进 tracker cookie 会让「有变化」变成常态" +
      "⇒ 真正的换票被噪音盖掉。",
    target: "real-machine/token-anchor-experiment.mjs",
    find: "    .filter((c) => c && names.has(c.name))",
    replace: "    .filter(Boolean)",
    testFile: "token-anchor-experiment.test.mjs",
    expectTest: "★ `digestCredentials` 只留关键凭据，且**不落原始值**",
  },
  {
    name: "N71 把「值早于行」的整罐入库当成站点写入",
    why:
      "`creation_utc` **明显晚于** token 的 `iat` ⇒ 值早于行 ⇒ 那行是批次入库的产物，" +
      "不是站点写入。当成站点写入 ⇒ 会把一次**入库**读成「站点换了一次票」，" +
      "整条归因方向全错（这正是 2026-11-21 实测踩到的坑：差 74 分钟）。",
    target: "real-machine/cookie-rewrite-attribution.mjs",
    find: "  if (deltaS >= reimportFloorS) {",
    replace: "  if (deltaS >= 1e12) {",
    testFile: "real-machine/cookie-rewrite-attribution.test.mjs",
    expectTest: "★★★ 行比签发晚 74 分钟 ⇒ `re-import`（值早于行，不能当写入时刻）",
  },
  {
    name: "N71 缺少 iat/creation_utc 时硬判来源",
    why:
      "缺一侧就判不了「谁先谁后」。此时若返回 `site-write`/" +
      "`re-import` 之类结论，等于**用不存在的数据定案** ⇒ 必须 `unknown`。",
    target: "real-machine/cookie-rewrite-attribution.mjs",
    find: "  if (!Number.isFinite(a) || !Number.isFinite(b)) {",
    replace: "  if (false) {",
    testFile: "real-machine/cookie-rewrite-attribution.test.mjs",
    expectTest: "★★ 缺任一侧 ⇒ `unknown`（缺一侧就判不了先后，不猜）",
  },
  {
    name: "N71 把「没有 is_guest 字段」猜成「非游客」",
    why:
      "没这个字段 ≠ 不是游客。猜成 false ⇒ 任何解析不出 payload 的 token 都会被算成真登录，" +
      "于是「本场是登录态」这个结论会凭空产生 —— 而这正是本轮 zero-change 能不能用的前提。",
    target: "real-machine/token-anchor-experiment.mjs",
    find: '    if (!p || !("is_guest" in p)) continue;',
    replace: "    if (!p) continue;",
    testFile: "token-anchor-experiment.test.mjs",
    expectTest: "★★ `guestFlagsOf` 输出三态，且**绝不**落 token 值",
  },
  {
    name: "N71 用「有游客票」判整场游客态（把登录态说成游客态）",
    why:
      "真实会话里一个域是游客、另一个域是真登录很常见。" +
      "若先判 `true` 再判 `false`，一个登录会话会被判成游客态 ⇒ 结论方向直接反。",
    target: "real-machine/token-anchor-experiment.mjs",
    find:
      '  if (vals.some((v) => v === false)) return "logged-in";\n' +
      '  if (vals.some((v) => v === true)) return "guest";',
    replace:
      '  if (vals.some((v) => v === true)) return "guest";\n' +
      '  if (vals.some((v) => v === false)) return "logged-in";',
    testFile: "token-anchor-experiment.test.mjs",
    expectTest: "★★★ 有任一条明确「非游客」就判登录态（不许被别的游客票带偏）",
  },
  {
    name: "N71 把「首次签发」当成「换票」（空白 profile 会得出假的 anchor-open）",
    why:
      "空白 profile 第一次开页**必然**出现凭据——那是「开页」这件事造成的，" +
      "不是「打开后按时间换票」。不区分就会把一次零改写的会话读成锚在开头。",
    target: "real-machine/token-anchor-experiment.mjs",
    find: "          bootstrap: !initialKeys.has(k),",
    replace: "          bootstrap: false,",
    testFile: "token-anchor-experiment.test.mjs",
    expectTest: "★★★ 只有首次签发 ⇒ `bootstrap-only`，**不许**当成 `anchor-open`",
  },
  {
    name: "N71 API 探针放行外部 URL（会把已登录的 cookie 送到别的域）",
    why:
      "探针带 `credentials: include`。放行 `//evil.com/x` 这类协议相对 URL，" +
      "浏览器会解析成外部域名 ⇒ **凭据外泄**，且实验看起来一切正常。",
    target: "real-machine/token-anchor-experiment.mjs",
    find: "  if (s.startsWith(\"//\")) return false; // 协议相对 ⇒ 会被解析成外部域名",
    replace: "  // （变异：删掉这条门槛）",
    testFile: "token-anchor-experiment.test.mjs",
    expectTest: "★★★ 探针只放行同源绝对路径（挡外部域与协议相对）",
  },
  {
    name: "N71 证据里的 phaseS 不带口径（读者只能自己猜它距什么）",
    why:
      "`phaseS` 算的是「距 acquire」，而报告曾把它写成「距开页」⇒ 把页面开了多久" +
      "说成站点多久换一次票。口径必须写进数据，不能只写在注释里。",
    target: "real-machine/token-watch-offline.mjs",
    find: "      phaseFrom: PHASE_FROM,",
    replace: '      phaseFrom: "page-open",',
    testFile: "real-machine/token-watch-offline.test.mjs",
    expectTest: "★★★ coverage 必须自带口径：`phaseS` 距 acquire、`toEndS` 距 release",
  },
  {
    name: "N71 把 phaseS 的起算点写成「页面打开」",
    why:
      "`acquire` 是进程拿到 profile 锁的时刻，`browser-attach` 接的是已经开着的浏览器 ——" +
      "页面可能在 acquire 之前很久就加载完了。写成「页面打开」就是量错了对象。",
    target: "real-machine/token-watch-offline.mjs",
    find: 'export const PHASE_FROM = "acquire";',
    replace: 'export const PHASE_FROM = "page-open";',
    testFile: "real-machine/token-watch-offline.test.mjs",
    expectTest: "★★★ coverage 必须自带口径：`phaseS` 距 acquire、`toEndS` 距 release",
  },

  // ── 清理阶段：不许把「删不掉」说成「已清理」（2026-11-21 全量跑完才暴露） ─────
  {
    name: "清理时把「删不掉」静默吞掉（跑完 EXIT=0，却留下 238 个文件）",
    why:
      "旧实现每个文件一个空 `catch {}` ⇒ 失败既不抛也不说。" +
      "实测：214/214 全杀、退出码 0，而 `.mutation-tmp/` 里还剩 238 个文件 —— " +
      "下一轮 setup 就在残料上覆盖拷贝，人却以为「临时目录已清空」。" +
      "锚打在 `noteFailure` 里唯一的计数上：少记一次，`failed` 就小于 `failures.length`，" +
      "行为测试会立刻发现「自己记了 N 条失败，却只报 M 条」。",
    target: "real-machine/fs-remove-tree.mjs",
    find: "  out.failed += 1;",
    replace: "  void 0;",
    testFile: "real-machine/remove-tree-guard.test.mjs",
    expectTest: "★★★ 删不掉时必须报数（不许像旧实现那样静默吞掉）",
  },
  {
    name: "teardown 不看 failed（删没删干净都不说）",
    why:
      "`removeTree` 已经不抛了，所以「不看 failed」就等于回到静默：控制台一片绿，" +
      "残料却在磁盘上。静态守卫必须能抓到 `if (postClean.failed > 0)` 被删掉/绕过。",
    target: "real-machine/mutation-check.mjs",
    // ⚠️ 必须**拼字符串**，不能写成连续字面量 —— 这条锚的目标就是本文件自己，
    //   而 `MUTATIONS` 数组排在 `main()` 前面。写成连续字面量时，
    //   `replace` 命中的第一处是**这条锚自己的 `find:` 字段**，
    //   代码一个字没改 ⇒ 测试当然不红 ⇒ 锚「存活」（实测踩到过一次）。
    find: "    if (postClean.failed" + " > 0) {",
    replace: "    if (false) {",
    testFile: "real-machine/mutation-check.test.mjs",
    expectTest: "★★★ 清理临时目录必须逐文件删，且失败不许掩盖结论",
  },

  // ── 「谁写的这张票」：归因窗口与「指不了就说不知道」（2026-11-21 晚） ─────
  {
    name: "归因窗口丢掉下界（把上一帧窗口里的写入算到这一帧）",
    why:
      "凭据只可能在「上一帧之后、这一帧之前」被改写。丢掉下界就变成「只要在这次采样之前写的都算」" +
      "⇒ 一个紧邻但不属于本区间的响应会被指名 ⇒ 第八轮 `rel=-20s` 那类误判会以新形式回来。",
    target: "real-machine/token-anchor-experiment.mjs",
    find: " && w.atMs >= from && w.atMs <= c.atMs,",
    replace: " && w.atMs <= c.atMs,",
    testFile: "token-anchor-experiment.test.mjs",
    expectTest: "★★★ 归因用**采样边界**，不是「前后几秒」",
  },
  {
    name: "多个候选响应也硬指一个（本来该说「存疑」）",
    why:
      "同一区间里若**不同接口**都带这个 cookie，指谁都是猜。" +
      "硬指一个能让报告看起来更确定，但那正是「看起来确定」的假证据。" +
      "（注意：**同一个**接口被调多次不算存疑，那种情况要指名并记次数。）",
    target: "real-machine/token-anchor-experiment.mjs",
    find: "if (hits.length >= 1 && distinct.length === 1) {",
    replace: "if (hits.length >= 1 && distinct.length >= 1) {",
    testFile: "token-anchor-experiment.test.mjs",
    expectTest: "★★ 同一区间里多个响应都带这个 cookie ⇒ 存疑，不硬指",
  },
  {
    name: "网络记录连 query 一起存（把票据/账号写进证据文件）",
    why:
      "证据 JSON 会进 git。query 里经常带 token、uid、追踪参数 ⇒ " +
      "只留 pathname 是**凭据卫生**要求，不是「更整洁」。" +
      "改成整条 URL 后，pathOnly 的测试会立刻发现 SECRET 出现在输出里。",
    target: "real-machine/token-anchor-experiment.mjs",
    find: '    return url.pathname || "/";',
    replace: "    return String(u);",
    testFile: "token-anchor-experiment.test.mjs",
    expectTest: "★★★ 网络记录只留 pathname：query 与 hash 不进证据文件",
  },
  {
    name: "同一接口被调多次却把次数写成 1（把「两次」说成「一次」）",
    why:
      "次数是「这个接口调了几次」的证据。少报次数会让读者以为一次调用就够，" +
      "而实测 RefreshToken 在同一个窗口里被调了两次 —— 这两次可能是「签发 + 续期」两件事。",
    target: "real-machine/token-anchor-experiment.mjs",
    find: "        times: hits.length,",
    replace: "        times: 1,",
    testFile: "token-anchor-experiment.test.mjs",
    expectTest: "★★★ 同一接口在同一区间被调多次 ⇒ 仍算指名（次数记下来）",
  },
  {
    name: "CDP 头里只取第一条 Set-Cookie（换行分隔的多值只认一个）",
    why:
      "CDP 会把同一个头的多值用换行合并。只取第一条时，`INGRESSCOOKIE` 会把" +
      "紧跟着的 `Oasis-Token` 挡掉 ⇒ 归因永远指不到票 ⇐ 这是**静默**的：结果仍是一个合法名字。",
    target: "real-machine/token-anchor-experiment.mjs",
    find: '    for (const one of String(v ?? "").split("\\n")) {',
    replace: '    for (const one of [String(v ?? "")]) {',
    testFile: "token-anchor-experiment.test.mjs",
    expectTest: "★★★ CDP 头里一个 Set-Cookie 可能含多条（换行分隔），必须全部取出",
  },

  // ── 执行历史（2026-11-24，§9 第 2 条）──────────────────────────
  //
  // 这一节的守护关系是「记账」「上限」「截断」三件事各自的**具体缺陷**：
  // 上限那条尤其重要 —— 只看「存进去了」的话，一个永不淘汰的实现也能全绿。
  {
    name: "执行历史：上限淘汰被拆掉（无限追加）",
    why:
      "`next.splice(safeLimit)` 就是淘汰本身。拆掉它以后「记录被写进去了」仍然成立、" +
      "条数仍然在涨，只有「第 21 条把最老那条挤掉」会变。storage 有配额，" +
      "不淘汰等于让扩展在长期使用后静默撑爆 —— 而用户不会把「历史太长」和「扩展报错」联系起来。",
    target: "src/background/run-history.js",
    find: "  const dropped = next.splice(safeLimit);",
    replace: "  const dropped = [];",
    testFile: "run-history.test.mjs",
    expectTest: "★ 第 21 条把最老那条挤掉",
  },
  {
    name: "执行历史：淘汰了但不说（dropped 恒为空）",
    why:
      "条数对、最老的也确实没了，但调用方收不到「挤掉了什么」⇒ 无法提示用户。" +
      "这是「行为对、回执假」那一类：只断言长度的测试抓不到。",
    target: "src/background/run-history.js",
    find: "  const dropped = next.splice(safeLimit);",
    replace: "  next.splice(safeLimit);\n  const dropped = [];",
    testFile: "run-history.test.mjs",
    expectTest: "★ 第 21 条把最老那条挤掉",
  },
  {
    name: "执行历史：新记录追加到末尾（顺序反了）",
    why:
      "设置页从上往下读，用户要看的永远是刚才那次。追加到末尾 ⇒ 最新的一行在最下面，" +
      "列表一长就得滚到底 —— 而「有记录」这个断言仍然通过。",
    target: "src/background/run-history.js",
    find: "  const next = [record, ...list];",
    replace: "  const next = [...list, record];",
    testFile: "run-history.test.mjs",
    expectTest: "新记录放在最前面",
  },
  {
    name: "执行历史：截断扔了产出却不留证据",
    why:
      "`outputs_truncated` 是「这次执行本来就没产出」与「产出太大没存下」的唯一区分。" +
      "标记丢了以后记录还在、条数还对，用户只会以为 Pack 什么都没产出。",
    target: "src/background/run-history.js",
    find: "    outputs_truncated: true,",
    replace: "    outputs_truncated: false,",
    testFile: "run-history.test.mjs",
    expectTest: "★ 大记录：产出被扔掉",
  },
  {
    name: "执行历史：成功路径不记账（记账点被摘）",
    why:
      "这是整个功能的核心一行。去掉它，recordRun 的所有单测仍然全绿 ——" +
      "它们测的是「塞记录进去」，不是「执行时有没有塞」。只有走真 EXECUTE_PACK 的那条能抓。",
    target: "src/background/service-worker.js",
    find: '              await rememberRun(message.packId, startedAt, result, "success");',
    replace: "",
    testFile: "run-history.test.mjs",
    expectTest: "★ 执行成功一次",
  },
  {
    name: "执行历史：失败被记成成功",
    why:
      "只记好事的账本比没有账本更误导：历史里显示「成功」，而用户当时明明看到报错。" +
      "注意这条变异下 `success: false` 的回执仍然是对的 —— 错的只有账本。",
    target: "src/background/service-worker.js",
    find: '              await rememberRun(message.packId, startedAt, result, "failed");',
    replace: '              await rememberRun(message.packId, startedAt, result, "success");',
    testFile: "run-history.test.mjs",
    expectTest: "★ 执行失败一次",
  },
  {
    name: "执行历史：清空只回报不落盘",
    why:
      "回执说「已清空 1 条」，storage 里还在 ⇒ 刷新一下记录全回来了。" +
      "这是「假成功」：用户以为清掉了，下次打开还在。",
    target: "src/background/run-history.js",
    find: "  await chrome.storage.local.set({ [RUN_HISTORY_KEY]: [] });",
    replace: "  /* 变异：不落盘 */",
    testFile: "run-history.test.mjs",
    expectTest: "clearRunHistory 回报清了几条",
  },

  // ── 执行历史：总量预算（同日返工）────────────────────────────
  //
  // 这一组守的是「约束的对象选对了没有」：单条 32KB 硬截断时代，
  // 一次 60KB 的长回复会被整条扔掉产出，而另外 19 条各 1KB。
  {
    name: "执行历史：预算不生效（超了也不瘦身）",
    why:
      "`if (total <= lim) return` 是唯一的提前退出。把它改成恒真，所有「瘦身」逻辑就永远不执行 —— " +
      "而记录照写、条数照对、`outputs` 照在，只有 storage 会一路涨到配额上限。",
    target: "src/background/run-history.js",
    find: "  if (total <= lim) return { history: list, slimmed: [], bytes: total };",
    replace: "  if (true) return { history: list, slimmed: [], bytes: total };",
    testFile: "run-history.test.mjs",
    expectTest: "★ 超预算：总字节压回预算内",
  },
  {
    name: "执行历史：瘦身顺序反了（先砍最新那条）",
    why:
      "整个策略的目的是「刚跑完那次最有用，越老越可以只剩元信息」。顺序反过来以后，" +
      "总字节仍然压回预算内、条数仍然对 —— 只有「最新那条产出完整」会红。" +
      "这条变异是这一组里最值钱的：它证明那个断言不是装饰。",
    target: "src/background/run-history.js",
    find: "  for (let i = list.length - 1; i >= 1; i -= 1) order.push(i);",
    replace: "  for (let i = 1; i < list.length; i += 1) order.push(i);",
    testFile: "run-history.test.mjs",
    expectTest: "★ 瘦身顺序：从最老往前",
  },
  {
    name: "执行历史：记账时不调预算（单测绿、实际不生效）",
    why:
      "enforceBudget 自己的单测跑得再绿也没用 —— 它们证明函数对，不证明 `recordRun` 调了它。" +
      "这是「测了函数没测接线」的经典形态。",
    target: "src/background/run-history.js",
    find: "    const budgeted = enforceBudget(appended);",
    replace: "    const budgeted = { history: appended, slimmed: [], bytes: 0 };",
    testFile: "run-history.test.mjs",
    expectTest: "★ recordRun 真的会调预算",
  },
  {
    name: "执行历史：打包导出的 truncated_count 恒 0",
    why:
      "用户拿到 20 条的包、发现有几条产出是空的，而 summary 说「0 条未存」—— " +
      "他只会以为扩展记丢了。这个计数是那个包里唯一能解释「为什么空」的字段。",
    target: "public/settings.js",
    find: "      truncated_count: list.filter((r) => r?.outputs_truncated === true).length,",
    replace: "      truncated_count: 0,",
    testFile: "run-history.test.mjs",
    expectTest: "★ summary 要说清",
  },

  // ── 短回复失败**不许重发**（2026-11-24 元宝真机，红线）─────────────
  //
  // 现场：冒烟包 1 步 AI，AI 答得完全正确（22 字），但默认阈值 50 判它
  // 「流式开头碎片」⇒ 断言抛裸 Error（无 code）⇒ 兜底 RETRY ⇒ **同一句话发了 4 遍**
  // ⇒ 用户的会话里留下 4 条一模一样的提问（探针实测 4 问 4 答）。
  //
  // 这一节守的就是「重发」这个**确定的副作用**。它特别难在单测里看见：
  // 每条断言都可以是对的（「Pack 失败了」是对的），只有「发了几个 SEND_TO_AI」
  // 才看得出来。
  {
    name: "短回复：错误码映射被删（退回 RETRY ⇒ 同一句话再发 3 遍）",
    why:
      "这一行是「续等」与「重发」的唯一分界。删掉它，failureStrategy 落到兜底 RETRY，" +
      "而 RETRY 对 AI 步骤的含义就是**把同一句提示词再发一次** —— " +
      "真机上这会往用户的会话里灌重复提问、烧额度，而单测里「Pack 失败了」仍然成立。",
    target: "src/utils/retry-policy.js",
    find: 'if (error.code === "AI_CONTENT_TOO_SHORT") return FAILURE_STRATEGY.RESUME_WAIT;',
    replace: 'if (false) return FAILURE_STRATEGY.RESUME_WAIT;',
    testFile: "short-reply-no-resend.test.mjs",
    expectTest: "★★ 真 EXECUTE_PACK：短回复失败后不许重发（SEND_TO_AI 恰好 1 次）",
  },
  {
    name: "短回复：断言不挂错误码（映射再对也没有东西可映射）",
    why:
      "缺陷的原始形态：`assertUsableAIContent` 抛一个**裸 Error**。" +
      "此时上面的映射写得再对也不会生效 —— 没有 code 可匹配。" +
      "两处必须各有一条锚，否则「映射表对了」会掩盖「错误根本没带码」。",
    target: "src/background/pack-executor.js",
    find: "  error.code = AI_CONTENT_TOO_SHORT_CODE;",
    replace: "  // error.code 被删",
    testFile: "short-reply-no-resend.test.mjs",
    expectTest: "★★ 真 EXECUTE_PACK：短回复失败后不许重发（SEND_TO_AI 恰好 1 次）",
  },
  {
    name: "短回复：续等次数上限被拆（白等 3 个窗口）",
    why:
      "去掉上限后，一次「站点就答这么短」的失败会连着续等 3 次、每次一个完整超时窗口。" +
      "结论仍然是对的（确实失败了），但用户要盯着进度条空等十几分钟，" +
      "而这条路径本来只需要等一次就能分辨「是碎片」还是「就这长度」。",
    target: "src/background/pack-executor.js",
    find: "  error.maxResumeAttempts = 1;",
    replace: "  // error.maxResumeAttempts 被删",
    testFile: "short-reply-no-resend.test.mjs",
    expectTest: "★★ 真 EXECUTE_PACK：短回复失败后不许重发（SEND_TO_AI 恰好 1 次）",
  },
  {
    name: "短回复：成功信封不递基准条数（续等必然拿不到基准）",
    why:
      "内容脚本不往外递 baselineCount ⇒ 后台续等时只能抛 RESUME_WAIT_NO_BASELINE ⇒ " +
      "「太短」这种本来可救的失败变成不可救。" +
      "注意这条是**静态**锚：所有本地用例的 tabs 回话都是测试台伪造的，" +
      "伪造的回话里当然有 baselineCount ⇒ 生产代码有没有递，跑测试永远看不出来。",
    target: "src/content/content-script.js",
    find: "          baselineCount: initialCount,",
    replace: "          // baselineCount 被删",
    testFile: "short-reply-no-resend.test.mjs",
    expectTest: "★ 内容脚本的成功信封必须带回 baselineCount",
  },
  {
    name: "冒烟包：删掉 min_output_length（产品自带的第一次自检永远红）",
    why:
      "冒烟包让 AI「只回复一句话」，预期回复 22 字；默认阈值 50 ⇒ 必然失败。" +
      "而它是**外部用户第一次试用**走的那条路：第一步就红，" +
      "用户无法判断是扩展坏了还是自己的站点坏了。",
    target: "packs/examples/external-user-smoke.json",
    // ⚠️ 第一版把值改成 0，变异**存活**了 —— 因为 `isUsableAIContent(x, 0)`
    //    仍然为真（阈值 0 等于没有闸门）。所以变异必须删掉**字段**，
    //    而不是把它的数值调小：要验的是「这个字段在不在」，不是「值多大」。
    find: '        "config": {\n          "min_output_length": 10\n        },',
    replace: '        "config": {},',
    testFile: "short-reply-no-resend.test.mjs",
    expectTest: "★ 冒烟包必须声明 min_output_length",
  },

  // ── 多步 Pack 死在半路：已完成那几步的产出（2026-11-24 补）──────────
  //
  // 「失败也记一条」这个断言**抓不到**下面这两条：记录在、状态对、错误原文也有，
  // 产出却是空的。而用户真正关心的恰恰是「前面 4 步的内容还在不在」。
  {
    name: "中途失败：只在成功时才交产出（把已完成的步骤成果扔掉）",
    why:
      "`outputs: status === 'success' ? … : null` 看起来像「失败的记录不该有产出」，" +
      "实际是把用户已完成的工作扔了 —— 8 步 Pack 死在最后一步，前 7 步白跑。" +
      "记录仍然存在、状态仍然是 failed，所有既有断言全绿。",
    target: "src/background/service-worker.js",
    find: "    outputs: result?.output || null,",
    replace: "    outputs: status === 'success' ? result?.output || null : null,",
    testFile: "run-history.test.mjs",
    expectTest: "★★ 4 步 Pack 死在第 3 步：前 2 步的产出必须留在历史里",
  },
  {
    name: "中途失败：不记总步数（「3 步」变成一句没法解读的话）",
    why:
      "`step_count` 在成功时=总步数、失败时=跑了几步，一个字段两种含义。" +
      "不记总步数，用户看到「失败 · 3 步」就分不清是「Pack 只有 3 步」还是" +
      "「4 步停在第 3 步」—— 前者该改 Pack，后者该看站点。",
    target: "src/background/service-worker.js",
    find: "    stepsPlanned,",
    replace: "    stepsPlanned: null,",
    testFile: "run-history.test.mjs",
    expectTest: "★ 中途失败时 step_count 是「跑了几步」，steps_planned 是「一共几步」",
  },
  {
    name: "渲染：步数不一致时也只写一个数（3/4 退化成 3）",
    why:
      "记录里存了总步数，但渲染层不用它 —— 用户看到的还是「失败 · 3 步」。" +
      "这是「数据对了、界面没说」那一类：后台的修复被界面吃掉了。",
    target: "public/settings.js",
    find: "      Number.isInteger(planned) && planned !== ran ? `${ran}/${planned} 步` : `${ran} 步`,",
    replace: "      `${ran} 步`,",
    testFile: "run-history.test.mjs",
    expectTest: "★ describeRun：死在第 3 步的 4 步 Pack 写成 `3/4 步`",
  },
  // ── 探针的读数集合（N147）────────────────────────────────────
  // 这些锚打的不是生产代码，是**尺子本身**：探针从 .runtime/ 重写搬进仓库时
  // 静默丢了两个读数，而没有任何东西因此转红。四条分别守住「读数在不在」。
  {
    name: "探针不再交出每条命中所在 class（丢了就没法事后复核尺子）",
    why:
      "`cls` 是「事后复核这把尺子」唯一能用的原件特征 —— 2026-11-24 就是靠回看留存的 class" +
      "（全是对话区类名 hyc-content-text / ybc-p）才证明了旧结论成立。丢了它，N145 那种" +
      "「量错对象」的错法就再也追不回来。",
    target: "real-machine/probe-thread-bubbles.mjs",
    find: '          cls: el.className?.toString?.().slice(0, 60) || "",',
    replace: "          // cls removed",
    testFile: "real-machine/probe-thread-bubbles.test.mjs",
    expectTest: "每条 hit 必须带 cls",
  },
  {
    name: "探针的输入框读数变成空串（不再量「输入框里还留着那句话吗」）",
    why:
      "空串会被读成「输入框是空的 ⇒ 消息发出去了」，而这条读数的用途正好相反：" +
      "它分辨「没发出去」与「发了但没渲染」（N78 就是采样太早被读成没发出去）。" +
      "谎报成空串比没有这个字段更危险 —— 它给出一个确定的错答案。",
    target: "real-machine/probe-thread-bubbles.mjs",
    find: "        text: composerText,",
    replace: '        text: "",',
    testFile: "real-machine/probe-thread-bubbles.test.mjs",
    expectTest: "探针必须交出 composer 读数",
  },
  {
    name: '探针的外壳选择器改回 `[class*="nav"]`（假阴性：整段对话被判成外壳）',
    why:
      "对话列表自己的类名是 `agent-chat__list--qa-nav`，撞上 nav 子串 ⇒ hits=0" +
      "⇒ 会被读成「同一句话只发了一次」。假阴性比假阳性危险，它让红线缺陷看起来不存在。",
    target: "real-machine/probe-thread-bubbles.mjs",
    find: 'const CHROME_SELECTORS = [".yb-nav", ".yb-recent-conv-list"];',
    replace: 'const CHROME_SELECTORS = [".yb-nav", "[class*=nav]"];',
    testFile: "real-machine/probe-thread-bubbles.test.mjs",
    expectTest: "外壳选择器不许用",
  },
  {
    name: "探针把被排除的外壳命中静默丢弃（不记 chromeHits）",
    why:
      "排除项不记账 ⇒ 读数看起来「一条都没被排除」，读的人无法判断这把尺子当时排掉了什么。" +
      "尺子自己的行为也要可审计，否则同一个 2 条可能来自完全不同的量法。",
    target: "real-machine/probe-thread-bubbles.mjs",
    find: "      chromeHits: all.filter((h) => h.inChrome),",
    replace: "      chromeHits: [],",
    testFile: "real-machine/probe-thread-bubbles.test.mjs",
    expectTest: "外壳命中必须单独记账",
  },
  // ── 凭据判据：localStorage 侧（N148）────────────────────────────
  {
    name: "deepseek 的「读数无区分力」短路被删掉（游客态又被判成凭据在）",
    why:
      "N148 把 deepseek 从「误判 absent」修成了「判 PRESENT」，而 2026-11-24 真机对照发现" +
      "游客态也有同样的键（cookie 库 ds_session_id 加密 83 B 相同、userToken 30 vs 92 字符）" +
      "⇒ 判据恒 PRESENT。删掉短路 ⇒ 真掉线时会提前收工并说「别去扫码」⇒ 把人引向错方向。",
    target: "real-machine/login-credential-verdict.mjs",
    find: "  const ind = PLATFORM_INDISTINCTIVE[platform];",
    replace: "  const ind = null; // 短路被删（游客态与登录态又不可区分了）",
    testFile: "real-machine/login-credential-verdict.test.mjs",
    expectTest: "读数分不清登录与游客",
  },
  {
    name: "驱动不再把 storagePresent 递给判据（新分支变成死代码）",
    why:
      "判据写对了、接线忘了 —— 这是「函数对了、接线忘了」那一类。" +
      "单测全绿，真机却永远走不到新分支，因为调用方没递参数。",
    target: "real-machine/l2-platform-auto.mjs",
    find: "      storagePresent: live?.storagePresent || [],",
    replace: "      // storagePresent 没递",
    testFile: "real-machine/login-credential-verdict.test.mjs",
    expectTest: "l2 驱动必须把 storagePresent 递给判据",
  },
  {
    name: "静态指纹退回只认聚合形状（数组形状的调用方永远判「不在」）",
    why:
      "`byName[name]` 有两种形状：`readCookieFingerprint()` 给数组、" +
      "`credentialFingerprint()` 给 `{count,…}`。只认一种 ⇒ 另一个调用方恒判 absent ⇒ 白等扫码。",
    target: "real-machine/login-credential-verdict.mjs",
    find: "    if (Array.isArray(v)) return v.length;",
    replace: "    if (Array.isArray(v)) return 0;",
    testFile: "real-machine/login-credential-verdict.test.mjs",
    expectTest: "两种指纹形状都要认",
  },
  {
    name: "不再点名 HttpOnly 盲区（present 空只剩一个说不清原因的空数组）",
    why:
      "回执里只有 `present: []` 时，读者分不清「不在」还是「页面读不到」。实测 BDUSS / hy_token /" +
      "Oasis-Token / ds_session_id 都是 HttpOnly ⇒ yiyan / stepfun / deepseek 的空是结构性的。",
    target: "real-machine/login-credential-verdict.mjs",
    find: "  const liveBlindNames = relevant.filter(isBlind);",
    replace: "  const liveBlindNames = [];",
    testFile: "real-machine/login-credential-verdict.test.mjs",
    expectTest: "HttpOnly 的凭据：present 空也判",
  },
  {
    name: "判据不再看读失败（读不到被当成读到 0 ⇒ 喊人去扫不必扫的码）",
    why:
      "ABSENT 是一句肯定断言（「不在」），要两路读数都健康才配说。" +
      "把 `readErrors` 判断去掉 ⇒ 两路都报错时也照说「没有登录凭据 —— 需要人扫码」" +
      "⇒ 人白跑一趟，而真相是读数坏了。",
    target: "real-machine/login-credential-verdict.mjs",
    find: "    const readErrors = [facts.liveError, facts.staticError].filter(Boolean);",
    replace: "    const readErrors = [];",
    testFile: "real-machine/login-credential-verdict.test.mjs",
    expectTest: "两路读数都失败",
  },
  {
    name: "驱动把读错误丢掉（不递 liveError）",
    why:
      "判据写对了、接线没递 —— 与 storagePresent 那次同型。错误在驱动里被吞掉，" +
      "判据只能看到空数组，于是「读不到」被当「不在」。",
    target: "real-machine/l2-platform-auto.mjs",
    find: "      liveError: live?.error || null,",
    replace: "      // liveError 没递",
    testFile: "real-machine/login-credential-verdict.test.mjs",
    expectTest: "l2 驱动必须把 storagePresent 递给判据",
  },
  {
    name: "驱动绕开共享实现，自己又抄一份 localStorage 采集（N151 复发）",
    why:
      "判据与共享实现都对了，驱动却自己采一遍 ⇒ 又回到两份实现。历史上这一份修好、" +
      "另一份没修，采样工件与真跑链路的结论互相矛盾。",
    target: "real-machine/l2-platform-auto.mjs",
    find: 'import { readLiveCredentialFacts } from "./live-credential-facts.mjs";',
    replace:
      "const readLiveCredentialFacts = async (page) => ({\n" +
      "  present: [],\n" +
      "  storagePresent: Object.keys(window.localStorage),\n" +
      "});",
    testFile: "real-machine/login-credential-verdict.test.mjs",
    expectTest: "l2 驱动必须把 storagePresent 递给判据",
  },
  {
    name: "采样器又自己抄一份 cookie 读法（N148/N150 的修法在采样链路失效）",
    why:
      "同一件事两个实现 ⇒ 修一半。采样工件会把「看不见」记成「不在」，而真跑链路是对的 ——" +
      "两边的结论对不上，人只会怀疑数据。",
    target: "real-machine/login-sample.mjs",
    find: "  const live = await readLiveCredentialFacts(page);",
    replace:
      '  const live = await page.evaluate((names) => {\n' +
      '    const jar = {};\n' +
      '    for (const part of document.cookie.split(";")) {\n' +
      '      const eq = part.indexOf("=");\n' +
      '      if (eq < 0) continue;\n' +
      '      jar[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();\n' +
      '    }\n' +
      '    return { present: names.filter((n) => !!jar[n]) };\n' +
      '  }, []);',
    testFile: "real-machine/live-credential-facts.test.mjs",
    expectTest: "读凭据不许有第二份实现",
  },
  {
    name: "采样器不把 localStorage 侧递给判据（deepseek 又被记成 absent）",
    why:
      "deepseek 的凭据在 localStorage：不递 storagePresent ⇒ 判据只能看到「cookie 空」" +
      "⇒ 采样工件照旧写 absent，与真跑链路的结论互相矛盾。",
    target: "real-machine/login-sample.mjs",
    find: "    storagePresent: live.storagePresent || [],",
    replace: "    // storagePresent 没递",
    testFile: "real-machine/live-credential-facts.test.mjs",
    expectTest: "采样器必须把 localStorage 侧与读错误",
  },
  {
    name: "cookie 清单里又混进 localStorage 键（N154 复发：名字放错载体，永不生效也不报错）",
    why:
      "`yb_token` 是 localStorage 键，登记到 cookie 清单后 `staticHas` 查 cookie 库永远查不到" +
      " ⇒ 该条目从不生效、也从不报错，躺了三天才被对照探针照出来。",
    target: "real-machine/login-credential-verdict.mjs",
    find: '  yuanbao: ["hy_token", "hy_user"],',
    replace: '  yuanbao: ["hy_token", "hy_user", "yb_token"],',
    testFile: "real-machine/credential-carrier.test.mjs",
    expectTest: "cookie 清单里的名字必须真的在 cookie 证据里出现过",
  },
  {
    name: "localStorage 清单里混进 cookie 名（另一个方向的放错载体）",
    why:
      "把 cookie 名 `hy_user` 登记成 localStorage 键 ⇒ 采样器去 localStorage 找它，永远找不到" +
      " ⇒ 判据以为凭据不在。方向与上一条相反，错法相同。",
    target: "real-machine/login-credential-verdict.mjs",
    find: '  yuanbao: ["yb_token", "yb_user_id"],',
    replace: '  yuanbao: ["yb_token", "yb_user_id", "hy_user"],',
    testFile: "real-machine/credential-carrier.test.mjs",
    expectTest: "localStorage 清单里的名字必须真的在 localStorage 证据里出现过",
  },
  {
    name: "对照探针不过滤宿主（BDUSS 取到别站那条 ⇒ 可见性说反、条数失真）",
    why:
      "BDUSS 有 3 条（.apollo.auto 非 HttpOnly / .baidu.com HttpOnly / .yoojia.com HttpOnly），" +
      "浏览器只把 .baidu.com 那条发给 yiyan。不过滤就取到 .apollo.auto ⇒ 报「页面读得到」，" +
      "而实际上这站那条是 HttpOnly ⇒ 读者会以为 present 空是「凭据不在」。",
    target: "real-machine/probe-credential-distinctiveness.mjs",
    find: "    hostnames.length === 0 || hostnames.some((h) => reachable(r.host, h));",
    replace: "    true; // 不过滤宿主",
    testFile: "real-machine/probe-credential-distinctiveness.test.mjs",
    expectTest: "BDUSS 同名 3 条",
  },
  {
    name: "探针把「两边都没有」当成「不可区分」（没登录过的站会被误登记为尺子无效）",
    why:
      "distinctive=false 有两种成因：两边都有且一样（尺子不行）、两边都没有（没证据）。" +
      "混为一谈 ⇒ 一个从没登录过的站会被写进「判据对它无效」的名单。",
    target: "real-machine/probe-credential-distinctiveness.mjs",
    find: "  if (!anyPresent) {",
    replace: "  if (false) {",
    testFile: "real-machine/probe-credential-distinctiveness.test.mjs",
    expectTest: "两边**都没有**",
  },
  {
    name: "yiyan 的清单又混进元宝的 `hy_token`（别的站登录着就判 yiyan 有凭据）",
    why:
      "`hy_token` 的宿主是 `.tencent.com`，浏览器不会把它发给 `yiyan.baidu.com`。" +
      "混进来 ⇒ `staticHas` 因**元宝**登录而变真 ⇒ 判「凭据在」⇒ `waitUseful:false` ⇒" +
      " yiyan 实际掉线也不喊人扫码 ⇒ 干等到超时。这是假阳性方向。",
    target: "real-machine/login-credential-verdict.mjs",
    find: '  yiyan: ["BDUSS"],',
    replace: '  yiyan: ["BDUSS", "hy_token"],',
    testFile: "real-machine/login-credential-verdict.test.mjs",
    expectTest: "每个凭据名都得能被对应平台",
  },

  // ── 基线判据本身（N160）────────────────────────────────────────────
  //
  // 这几条守的是「门禁的判据」——它们红的时候，说明门禁又在把
  // 「证明不了任何事」说成「守护有洞」或「守护有效」。
  {
    name: "基线判据把「本来就红」当成「找到了」（N156 假杀死复发）",
    why:
      "删掉 already-red 这一判 ⇒ 一条从来就是红的测试会继续把任何变异都报成「杀死」，" +
      "而它什么也没证明。假杀死让人放心，比假存活贵。",
    target: "real-machine/mutation-baseline.mjs",
    find: "  if (failed.some((n) => n.includes(expectTest))) {",
    replace: "  if (false) {",
    testFile: "real-machine/mutation-baseline.test.mjs",
    expectTest: "already-red（这是假杀死制造机）",
  },
  {
    name: "加载失败判据只靠「一条都没有」（文件路径那条线索被丢掉）",
    why:
      "模块顶层 import 失败时 TAP 里**有**一条 not ok（跟的是文件路径），" +
      "只靠「一条都没有」会漏掉它，于是把加载失败判成「名字漂移」—— " +
      "人照着提示去改 expectTest，越改越偏。",
    target: "real-machine/mutation-baseline.mjs",
    find: "  if (file && failed.some((n) => n.includes(file))) return true;",
    replace: "  // 文件路径这条线索被丢掉",
    testFile: "real-machine/mutation-baseline.test.mjs",
    expectTest: "TAP 里跟的是文件路径",
  },
  {
    name: "加载失败判据退回按扩展名（名字里带 .js 的用例让整份锚变无效）",
    why:
      "`/\\.(mjs|cjs|js)$/` 会把名叫「public/popup.js」的用例判成加载失败 ⇒ " +
      "该文件的锚全部「无效」⇒ 假无效：真问题再也报不出来，因为门禁先把锚判死了。",
    target: "real-machine/mutation-baseline.mjs",
    find: "  if (file && failed.some((n) => n.includes(file))) return true;",
    replace: "  if (failed.some((n) => /\\.(mjs|cjs|js)\\s*$/.test(n))) return true;",
    testFile: "real-machine/mutation-baseline.test.mjs",
    expectTest: "按扩展名判加载失败是个陷阱",
  },
  {
    name: "语法自检被摘空（变异写出语法错误的文件也能「杀死」守护）",
    why:
      "`find` 只截半个语句块时，替换后文件根本解析不了 —— 那时红的是加载失败，" +
      "不是断言。摘掉这一层，门禁就会把「文件坏了」记成「守护有效」。",
    target: "real-machine/mutation-baseline.mjs",
    find: "  const isModule = /^\\s*(?:import|export)\\b/m.test(source);",
    replace: '  return ""; // 语法自检被摘',
    testFile: "real-machine/mutation-baseline.test.mjs",
    expectTest: "ESM 语法错误必须被抓到",
  },

  // ── style-editor 后端桩 + 刷新按钮反馈（N161 / N162）──────────────
  //
  // 这两处的共同点：**坏掉时症状在别处**。桩退化会让走查等 30s 超时；
  // 刷新不看回执会让状态条静默卡住。都得靠断言把症状钉在病根旁边。
  {
    name: "style-editor 桩退化成固定响应（POST 之后 GET 看不到新卡）",
    why:
      "走查 Y4 建一张卡再去列表找 ⇒ 找不到 ⇒ locator.click 等 30s 崩溃。" +
      "症状离病根隔了三层（超时 / 走查 / 桩），没人会顺着查回来。",
    target: "real-machine/style-api-stub.mjs",
    find: "  let db = styles.map((s) => ({ ...s }));",
    replace: "  const db = styles.map((s) => ({ ...s }));",
    testFile: "real-machine/style-api-stub.test.mjs",
    expectTest: "读写自洽",
  },
  {
    name: "桩放行删除预设风格（比真后端宽松）",
    why:
      "预设不可删是产品约束。桩放行 ⇒ 走查验到一个不存在的宽松，" +
      "真实用户点删除会拿到 400 而 UI 没准备。",
    target: "real-machine/style-api-stub.mjs",
    find: "      if (target?.is_preset) {",
    replace: "      if (false) {",
    testFile: "real-machine/style-api-stub.test.mjs",
    expectTest: "DELETE 预设风格必须 400",
  },
  {
    name: "刷新按钮又不看回执（失败时状态条永远停在「刷新中...」）",
    why:
      "后台 REFRESH_PACKS 有两条失败路（success:false / reject），都不看 ⇒ " +
      "用户点第二次也不知道发生了什么。同一件事在设置页是看回执的，两处不一致。",
    target: "public/pack-editor.js",
    // 只摘掉「success:false」这一支，保留 try/catch —— 变异后仍是合法代码。
    // ⚠️ 别把整块 try/catch 换成裸 await：reject 会变成 unhandled rejection，
    //    Node 22 直接终止进程 ⇒ TAP 里没有测试名 ⇒ 门禁记成「存活」，
    //    这条锚就什么也证明不了（第一版就是这么被语法自检挡下来的）。
    find:
      "    if (response && response.success === false) {\n" +
      "      updateStatus('刷新失败: ' + (response.error || '后台未说明原因'), 'error');\n" +
      "      return;\n" +
      "    }",
    replace: "    // success:false 这一支被摘掉（N162 复发）",
    testFile: "pack-editor-refresh-feedback.test.mjs",
    expectTest: "刷新失败（后台回 success:false）",
  },

  // ── N163① 操作列成列（2026-11-25）─────────────────────────────────
  //
  // 这两条守的不是「功能坏了」，而是**布局悄悄退化**：
  // 顺序换回去、或者给默认包补个删除按钮，界面上都看不出「坏了」，
  // 只会让「编辑」又错开 68px。没有任何报错会提醒你。
  {
    name: "操作按钮顺序换回去（「编辑」不再贴右）",
    why:
      "用 prepend 代替 append 就是老写法。默认包只有编辑 ⇒ 两种写法等价、测试全绿；" +
      "自定义包变成「编辑 + 删除」⇒ 两种卡的「编辑」错开 68px，而页面上没有任何报错。",
    target: "public/pack-editor.js",
    find: "  actions.append(editBtnEl);",
    replace: "  actions.prepend(editBtnEl);",
    testFile: "pack-actions-order.test.mjs",
    expectTest: "所有卡片的最后一个按钮都是「编辑」（对齐的结构前提）",
  },
  {
    name: "默认包也渲染「删除」（等于偷偷选了方案 D）",
    why:
      "为了对齐而给默认包补删除按钮是当时的候选方案 D，最后没选（多一批灰按钮、且同样挤压文字区）。" +
      "顺手改过来不会有任何功能问题，所以只有断言能拦住。",
    target: "public/pack-editor.js",
    find: "  const delBtnEl = isDefault ? null : document.createElement('button');",
    replace: "  const delBtnEl = document.createElement('button');",
    testFile: "pack-actions-order.test.mjs",
    expectTest: "默认包只有「编辑」，且它最后",
  },

  // ── N166 popup 失败态可见性（2026-11-25 第一个使用者真机走查）──────
  //
  // 这条守的不是「功能」，而是「失败看不看得出来」：摘掉加类，
  // 状态栏回到和「就绪」同色同字重，页面上没有任何报错，测试也全绿。
  {
    name: "执行失败又变成和「就绪」一样的灰字（状态无可感知差异）",
    why:
      "updateStatus 只写 textContent 时，失败与成功、就绪三者长得一模一样；" +
      "theme.css 里的 .status.error 早就在，只是没人用。第一次用的人会以为「还没跑完」。",
    target: "public/popup.js",
    find: "  if (type !== 'normal') statusEl.classList.add(type);",
    replace: "  // [变异] 状态栏又退回纯文本",
    testFile: "popup-status-signal.test.mjs",
    expectTest: "执行失败时状态栏必须带 error 语义色",
  },
  {
    name: "Pack 输入面板的「AI 步骤发到当前标签页」说明被删（前置条件又变成暗知识）",
    why:
      "Pack 的 AI 步骤投递到当前标签页；界面上此前从没说过，用户填完就点运行，" +
      "3 秒后收到带裸 tabId 的英文报错。删掉这行不会有任何测试失败 —— 除非有这条锚。",
    target: "public/popup.html",
    // 注意：不能只加 `hidden` —— 文本还在，断言照样绿，突变体就"存活"了。
    // 要删的必须是**那句话本身**。
    find: "AI 步骤会把提示词发到<b>当前标签页</b>",
    replace: "AI 步骤会按 Pack 的约定工作",
    testFile: "popup-status-signal.test.mjs",
    expectTest: "Pack 输入面板必须写明「AI 步骤发到当前标签页」",
  },

  // ── N172/N173 真实弹窗尺寸下的可用性（2026-11-25）──────────────────
  //
  // 这两条守的都是「界面上看不出坏了」的退化：不滚 = 结果在视野外，
  // 不禁用 = 97 秒里能连点。两者都不会报错，测试也全绿。
  {
    name: "执行结束后不再把结果滚进视野（红字在视口下方 570px）",
    why:
      "真实弹窗 400×600，文档 896–1615px：#status 在 1170–1563px、产出面板从 595 起。" +
      "不滚 = 用户点了运行，屏幕上什么都不变。",
    target: "public/popup.js",
    // ⚠️ 锚点只摘「调用」这一行，别抄整句：这条曾因为后来给 revealAfterRun
    // 加了第二个参数（block）而失配，被记成「存活」——看着像守护有洞，
    // 实际是锚点漂移（本文件顶部 2026-11-11 那条注释说的就是这件事）。
    find: "      revealAfterRun(count ? packOutputPanel : statusEl, 'start');",
    replace: "      // [变异] 不滚",
    testFile: "popup-status-signal.test.mjs",
    expectTest: "执行成功且有产出后必须把产出面板滚进视野",
  },
  {
    name: "运行期不再禁用「运行 Pack」（可以点几次就跑几次）",
    why:
      "实测这个 Pack 跑 97 秒；按钮全程可点时，每点一次就是一轮完整投递（7 次真实发送）。" +
      "同一页的多平台按钮是会禁用并换文案的，两处做法本来就不一致。",
    target: "public/popup.js",
    find: "    runPackBtn.disabled = true;",
    replace: "    // [变异] 不禁用",
    testFile: "popup-status-signal.test.mjs",
    expectTest: "运行期间「运行 Pack」必须禁用并换文案",
  },

  // ── N174 产出面板可读性（2026-11-25 400×600 走查）────────────────────
  //
  // 四条守的都是「界面上不算坏、但用户要多点几次」的退化。全绿的代码一样能
  // 渲染出八行英文 key + 全折叠，没有任何报错会提醒你。
  {
    name: "产出面板不再把成品排第一（回到回执原顺序）",
    why:
      "回执里字段按执行顺序给，local 步骤的 topic_info 天然在最前 ⇒ 用户打开产出面板，" +
      "第一行是自己刚敲的那句话，成品 final_content 排第八且折着。",
    target: "public/popup.js",
    find: "  main.sort((a, b) => Number(b[0] === deliverable) - Number(a[0] === deliverable));",
    replace: "  // [变异] 不排序",
    testFile: "popup-output-order.test.mjs",
    expectTest: "成品必须排第一",
  },
  {
    name: "成品块又变回折叠（打开面板先看到一排标题）",
    why: "拿到成品的那一刻，屏幕上没有一行内容 —— 这正是 2026-11-25 走查拍到的画面。",
    target: "public/popup.js",
    find: "  details.open = open;",
    replace: "  details.open = false;",
    testFile: "popup-output-order.test.mjs",
    expectTest: "成品块必须默认展开",
  },
  {
    name: "中间产物（local 步骤输出）又混进主列表",
    why: "topic_info 是输入回显，占着主列表第一格；它既不该被删掉，也不该跟成品并列。",
    target: "public/popup.js",
    find: "    (intermediate.has(key) ? mid : main).push([key, value]);",
    replace: "    main.push([key, value]);",
    testFile: "popup-output-order.test.mjs",
    expectTest: "中间产物（local 步骤的产出）不占主列表",
  },
  {
    name: "产出字段标题又退回英文 key",
    why:
      "输入侧早就是「主题」「读者层次」了（N96），产出侧却把 schema 原样摊出来 —— " +
      "同一页两套语言，而用户看的是成品目录，不是 schema。",
    target: "public/popup.js",
    find: "  const hit = table[key];",
    replace: "  const hit = null;",
    testFile: "popup-output-order.test.mjs",
    expectTest: "summary 显示中文名，不裸露英文 key",
  },

  // ── N175 次要面板折叠（2026-11-25）──────────────────────────────────
  {
    name: "多平台面板又默认展开（首屏被 281px 的次要功能占掉）",
    why:
      "400×600 首屏里多平台 281px + Studio 254px = 535px，而 Pack 列表只有 176px；" +
      "此时没选 Pack，「运行 Pack」还没出现。展开着也能用，只是新人不知道从哪开始。",
    target: "public/popup.html",
    find: '<div id="multi-platform-body" hidden>',
    replace: '<div id="multi-platform-body">',
    testFile: "popup-panels-collapse.test.mjs",
    expectTest: "两个次要面板默认收起",
  },
  {
    name: "折叠开关不再同步 aria-expanded（视觉收起 / 读屏说展开）",
    why:
      "hidden 与 aria-expanded 分叉过一次（N111 的 .selected 与 checked 是同一个坑）：" +
      "视觉收起、AT 认为展开，两个用户拿到相反的界面状态。",
    target: "public/popup.js",
    find: "    toggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');",
    replace: "    // [变异] 不同步 aria",
    testFile: "popup-panels-collapse.test.mjs",
    expectTest: "点标题展开，hidden 与 aria-expanded 同步翻转",
  },

  // ── N176 / N177 / N178 / N179（2026-11-25 第二轮真人探索）────────────
  {
    name: "刷新后整段跳过恢复（不勾回选中、不回填内容）",
    why:
      "loadPacks 用 textContent='' 重建列表，radio 全是新建的、checked 全 false；" +
      "不恢复就出现「界面没选中任何 Pack + 运行按钮可用 + 点了真的发出去」。",
    target: "public/popup.js",
    find: "    if (restoredRadio) {",
    replace: "    if (false) {",
    testFile: "popup-refresh-consistency.test.mjs",
    expectTest: "N176：刷新后原来选中的 Pack 必须仍然选中",
  },
  {
    name: "刷新后不回填已填内容（面板开着、字没了）",
    why: "刷新前用户填的内容必须回到重建后的输入框，否则「刷新一次白写一遍」。",
    target: "public/popup.js",
    find: "      const lostFields = restoreRefreshValues(before.values);",
    replace: "      const lostFields = [];",
    testFile: "popup-refresh-consistency.test.mjs",
    expectTest: "N176：刷新后已填内容必须保留",
  },
  {
    name: "原选中的 Pack 已不在列表里，却仍留着展开的输入面板",
    why:
      "这时必须真的回到「没选」：面板收起 + 状态栏点名哪个 Pack 不见了。" +
      "留着面板就又是「开着面板却没选中」那种半截状态。",
    target: "public/popup.js",
    find: "    } else if (before.id) {",
    replace: "    } else if (false) {",
    testFile: "popup-refresh-consistency.test.mjs",
    expectTest: "N176：原选中的 Pack 从列表消失",
  },
  {
    name: "切走 Pack 时不存草稿（按一下方向键浏览，草稿就没了）",
    why:
      "N114 修过「浏览列表不要执行」，但没修「浏览不要丢草稿」：" +
      "selectPack 会 replaceChildren() 重建输入框，不存草稿就＝白填。",
    target: "public/popup.js",
    find: "    packDrafts.set(selectedPackId, readFieldValues());",
    replace: "    void selectedPackId;",
    testFile: "popup-refresh-consistency.test.mjs",
    expectTest: "N179：用方向键在列表里浏览",
  },
  {
    name: "多平台共创又不提「要各自开着页面并已登录」",
    why: "默认 4 个平台全勾，填个主题就一次发 4 家；前提是那 4 个页面都开着且已登录。",
    target: "public/popup.html",
    find: "这些平台需要<b>各自开着页面并已登录</b>；没开的会失败，失败原因显示在下面。",
    replace: "",
    testFile: "popup-refresh-consistency.test.mjs",
    expectTest: "N177：多平台共创必须写明",
  },
  {
    name: "Studio 又不提「发到当前标签页，请先在那个页面打开」",
    why: "与多平台同一类缺陷：会往外发东西，却不说发到哪。",
    target: "public/popup.html",
    find: "会把主题发到<b>当前标签页</b>的 AI 站点，请先在那个页面上打开。",
    replace: "",
    testFile: "popup-refresh-consistency.test.mjs",
    expectTest: "N177：Studio 必须写明产物发到当前标签页",
  },

  // ── N180 平台登录态与面板状态（2026-11-25 用户反馈）──────────────────
  {
    name: "多平台又回到「默认全勾」（填个主题就一次发 4 家）",
    why:
      "用户 2026-11-25 明确要求改掉。默认全勾 = 替用户做了并发发送的决定，" +
      "而多数时候那 4 个平台里只有一两个是登着录的。",
    target: "public/popup.js",
    find: "    cb.checked = key === PlatformState.LOGGED_IN;",
    replace: "    cb.checked = true;",
    testFile: "popup-platform-state.test.mjs",
    expectTest: "N180：已登录的平台才默认勾选",
  },
  {
    name: "把「探测失败」当成已登录（勾上了却发不出去）",
    why: "loggedIn === null 是「判断不了」，既不能猜已登录（会白发），也不能猜未登录（会误伤）。",
    target: "public/ui-state.js",
    find: "    if (st.loggedIn === true) return PlatformState.LOGGED_IN;",
    replace: "    if (st.loggedIn !== false) return PlatformState.LOGGED_IN;",
    testFile: "popup-platform-state.test.mjs",
    expectTest: "N180：四种状态各有自己的徽标",
  },
  {
    name: "所有状态都不给动作按钮（用户知道要登录却无处可点）",
    why: "「首次用户登录没考虑」的另一半：不给出口等于只告诉他问题、不给他办法。",
    target: "public/popup.js",
    find: "    btn.hidden = key === PlatformState.LOGGED_IN;",
    replace: "    btn.hidden = true;",
    testFile: "popup-platform-state.test.mjs",
    expectTest: "N180：只有可用状态才藏掉按钮",
  },
  {
    name: "点「打开」不再请求后台（按钮变成摆设）",
    why: "openPlatformTab 2026-11-22 就写好了但零调用方；这条锚守的就是这条接线。",
    target: "public/popup.js",
    find: "    openBtn.addEventListener('click', () => openPlatformPage(target.id));",
    replace: "    // [变异] 不接线",
    testFile: "popup-platform-state.test.mjs",
    expectTest: "N180：点「打开」会真的去请求后台",
  },
  {
    name: "一个平台都没打开时不给「第一次用」引导",
    why: "首次用户最需要的一句话，删了就等于让他自己猜。",
    target: "public/popup.js",
    find: "  if (ready > 0) {",
    replace: "  if (true) {",
    testFile: "popup-platform-state.test.mjs",
    expectTest: "N180：一个都没打开时给「第一次用」的引导",
  },
  {
    name: "去掉登录墙判据（输入框可见就当已登录 ⇒ 白等 180 秒）",
    why:
      "这就是修复前的真实行为。chatglm / yuanbao 都是「输入框先渲染、登录弹窗后盖上」，" +
      "所以只看输入框会判成已登录，然后点击无效、等满 180 秒。",
    target: "src/content/login-probe.js",
    find: "  const wall = findLoginWall(d);",
    replace: "  const wall = null;",
    testFile: "login-probe.test.mjs",
    expectTest: "输入框可见但登录弹窗盖在上面",
  },
  {
    name: "登录墙不再看尺寸（60×28 的「登录」按钮被当成弹窗）",
    why: "已登录用户的侧栏也常有「登录」入口按钮；不看尺寸就会把正常页面判成未登录。",
    target: "src/content/login-probe.js",
    find: "    if (rect.width < POPUP_MIN_W || rect.height < POPUP_MIN_H) continue;",
    replace: "    // [变异] 不看尺寸",
    testFile: "login-probe.test.mjs",
    expectTest: "小尺寸的「登录按钮」不算登录墙",
  },
  {
    name: "登录入口判据退化成「包含『登录』」（营销 banner 误判）",
    why: "N68 的原现场：「登录送 100 积分」会把已登录判成未登录。必须整段锚定。",
    target: "src/content/login-probe.js",
    find: "export const LOGIN_CTA_EXACT =\n  /^\\s*(立即|去|请)?(微信|手机号|邮箱|账号)?(扫码)?登录\\s*$|^\\s*登录\\s*\\/\\s*注册\\s*$/;",
    replace: "export const LOGIN_CTA_EXACT = /登录/;",
    testFile: "login-probe.test.mjs",
    expectTest: "营销文案",
  },
];

/**
 * 跑一个测试文件，解析 TAP 输出里失败/通过的测试名。
 * @param {string} testFileAbs
 * @returns {{failed: string[], passed: string[]}}
 */
function runTests(testFileAbs, cwd) {
  const res = spawnSync(
    process.execPath,
    ["--test", "--test-reporter=tap", testFileAbs],
    { encoding: "utf-8", cwd: cwd || HERE },
  );
  const out = `${res.stdout || ""}\n${res.stderr || ""}`;

  const failed = [];
  const passed = [];
  for (const line of out.split("\n")) {
    // TAP: "not ok 3 - 测试名" / "ok 4 - 测试名"
    const m = line.match(/^(not ok|ok)\s+\d+\s+-\s+(.*)$/);
    if (!m) continue;
    const name = m[2].trim();
    if (m[1] === "not ok") failed.push(name);
    else passed.push(name);
  }
  return { failed, passed };
}

/**
 * 执行全部变异。
 * @returns {number} 退出码
 */
function main() {
  // 只跑某个测试文件对应的锚：改完一处守护后先做秒级预检，
  // 不必把 100+ 条全量变异（十几分钟）跑完才发现「锚是空的」。
  // 用法：MUTATION_TESTFILE=new-session-control.test.mjs node ...
  const onlyTestFile = process.env.MUTATION_TESTFILE || "";
  const mutations = onlyTestFile
    ? MUTATIONS.filter((m) => m.testFile === onlyTestFile)
    : MUTATIONS;
  if (onlyTestFile && mutations.length === 0) {
    console.error(`没有锚指向 ${onlyTestFile}`);
    return 1;
  }
  console.log(
    `=== 变异检查（${mutations.length} 条${onlyTestFile ? ` / 仅 ${onlyTestFile}` : " / 全量"}）===\n`,
  );

  // 1) 造一份临时副本：变异全部发生在副本上，工作区一个字节都不动
  //
  // ⚠️ ★ 2026-11-21：这里原先用 `rmSync(TMP_ROOT, {recursive:true})`
  //   ⇒ WorkBuddy 沙箱的 safe-delete shim 数出 **286 个文件**（> 50 阈值）
  //   ⇒ 报 `SAFE_DELETE_BULK_CONFIRM_REQUIRED` 并**退出进程**
  //   ⇒ **整轮变异检查跑不起来**（今天实测：192 条一条没跑就挂了）。
  //
  //   ⇒ 改用**逐个文件删**（与 `clear-sw-cache.mjs` 同一手法）：
  //   ⚠️ 它的收益是「**不会把进程带走**」，不是「能删干净」——
  //   守卫的阈值是 `scope:"turn"`（**按轮次累计**），第 51 个删除起照样被拒。
  //   参见文件头「逐文件删并不等于清得干净」。留下的残料由下面这段如实报出来。
  //
  // ⚠️ 2026-11-21 晚追加：`removeTree` 现在**会说**自己没删干净。
  //   上一轮如果留了残料，这里必须让人看见——否则 setup 在残料上覆盖拷贝，
  //   而人以为「临时目录已经清空」。
  const preClean = removeTree(TMP_ROOT);
  if (preClean.failed > 0) {
    console.warn(
      `⚠️ 上一轮残料没清干净：${preClean.failed} 个文件删不掉（样本：${preClean.failures.join("；")}）\n` +
        "   本轮 setup 会覆盖同名文件，所以**不影响本轮结论**；但残料一直在，值得看一眼是谁占着。",
    );
  }
  mkdirSync(TMP_ROOT, { recursive: true });
  cpSync(TESTS_ROOT, join(TMP_ROOT, "tests"), {
    recursive: true,
    filter: (src) => !src.includes(`${"node_modules"}`),
  });
  // 生产代码也要进来：2026-10-25 起，变异可以直接打**生产 adapter 源码**。
  //
  // 之前这个脚本只能改 tests/ 下的文件，于是「生产选择器漂移了」这类缺陷
  // 根本没地方验证——守护的只有工具层，不是被守护的那处代码本身。
  //
  // 测试文件通过相对路径 '../../src/platforms/xxx-adapter.js' 引生产代码，
  // 副本放在 chrome-extension/.mutation-tmp/ 下面（不是 /tmp），
  // 于是这个相对路径在副本里正好指向被改坏的副本，jsdom 也仍能向上找到。
  cpSync(join(EXT_ROOT, "src"), join(TMP_ROOT, "src"), {
    recursive: true,
    filter: (src) => !src.includes(`${"node_modules"}`),
  });
  // public/ 也要进来：popup 的接线测试要读 public/popup.html 与 popup.js，
  // 而且「public 下的脚本必须语法正确」那条门禁守的正是这个目录。
  cpSync(join(EXT_ROOT, "public"), join(TMP_ROOT, "public"), {
    recursive: true,
    filter: (src) => !src.includes(`${"node_modules"}`),
  });
  // static-assets.cjs 也要进来：接线测试用它把静态资源复制到临时目录，
  // 核对「代码里 getURL 指到的页面在产物里真的存在」。
  // 少了它，那条测试在副本里会整个加载失败 ⇒ 变异会被**假杀**
  // （「文件加载失败」也会被记成测试失败）——比没有门禁更糟。
  const STATIC_ASSETS = "static-assets.cjs";
  if (existsSync(join(EXT_ROOT, STATIC_ASSETS))) {
    cpSync(join(EXT_ROOT, STATIC_ASSETS), join(TMP_ROOT, STATIC_ASSETS));
  }
  // packs/ 也要进来：接线测试要跑**交付给外部用户的那个**冒烟 Pack。
  // 少了它，测试在副本里会读到工作区的原文件 ⇒ 对它的变异永远杀不死。
  const packsSrc = resolve(EXT_ROOT, "..", "packs");
  if (existsSync(packsSrc)) {
    cpSync(packsSrc, join(TMP_ROOT, "packs"), { recursive: true });
  }
  // 真机回执证据不拷贝（148M）：readReplyEvidenceMeta() 自己认仓库根与变异副本两种层级，
  // 否则 requires-input 声明在副本里永远「无见证」⇒ 行为测试基线就红 ⇒ 假杀死（N156）。

  const COPY_ROOT = join(TMP_ROOT, "tests");

  // 0) 基线：**未变异**时，这些测试文件本来是什么颜色。
  //
  // ⚠️ ★ 2026-11-24（N156 → N157）：没有基线时，三种完全不同的故障被挤进同一句
  //    「存活 / 杀死」，其中一种还会被反着说：
  //
  //      ① 守护**本来就红**            ⇒ 任何变异都「杀死」它      ⇒ **假杀死**（N156）
  //      ② 文件在沙箱里**加载不起来**  ⇒ 一条断言都没跑          ⇒ 报「存活」（N155）
  //      ③ `expectTest` **名字漂移**了  ⇒ 永不命中                ⇒ 报「存活」
  //
  //    三种里只有「④ 真的跑了、真的没红」才是「守护有洞」。先把基线跑出来，
  //    让 ①②③ 各说各话 —— 结论词不许比证据更肯定。
  //
  //    代价：每个测试文件多跑一次（去重后约 40 次），换掉的是「假杀死」这种
  //    让人**放心**的错。
  const baselineCache = new Map();
  const baselineOf = (testFile) => {
    if (!baselineCache.has(testFile)) {
      baselineCache.set(testFile, runTests(join(COPY_ROOT, testFile)));
    }
    return baselineCache.get(testFile);
  };
  /** 该锚在**变异之前**是否就已经失效；返回空串表示锚有效。 */
  const anchorInvalidReason = (m) => classifyBaseline(baselineOf(m.testFile), m).reason;

  const survivors = [];
  const invalidAnchors = [];
  try {
    for (const m of mutations) {
      // target 以 "src/" 或 "public/" 开头 ⇒ 打生产代码（相对扩展根）；
      // target 指向扩展根下的单个文件（如 static-assets.cjs）或 "packs/" ⇒ 也是生产代码；
      // 否则打 tests/ 下的文件（相对 tests/ 根）
      const targetAbs =
        m.target.startsWith("src/") ||
        m.target.startsWith("public/") ||
        m.target.startsWith("packs/") ||
        m.target === "static-assets.cjs"
          ? join(TMP_ROOT, m.target)
          : join(COPY_ROOT, m.target);
      if (!existsSync(targetAbs)) {
        // 同上：`target` 写错是配置问题，不是守护有洞，别让结论词指错方向。
        console.error(
          `✗ ${m.name}\n    目标文件不存在：${m.target}（锚点配置错误，与守护无关）`,
        );
        invalidAnchors.push(m);
        continue;
      }
      // 锚自己有没有效？—— 先问「未变异时这个测试本来是什么颜色」，再动手改。
      const invalid = anchorInvalidReason(m);
      if (invalid) {
        console.error(`✗ ${m.name}\n    ${invalid}`);
        invalidAnchors.push(m);
        continue;
      }
      const original = readFileSync(targetAbs, "utf-8");
      if (!original.includes(m.find)) {
        // ⚠️ 2026-11-25：这里原先 push 进 survivors，于是「锚点漂移」被报成
        //   「变异存活——守护有洞」。两者处置完全不同：
        //     守护有洞 ⇒ 去补测试断言；
        //     锚点漂移 ⇒ 去改这一行的 find。
        //   本轮就是这么误判的：N172 的 find 少了个 `, 'start'`，
        //   全量跑报「存活 1 条」，实际守护一直是好的。
        //   ⇒ 归入 invalidAnchors（同为「这条锚证明不了任何事」），
        //     并在信息里摘出片段形状，省得下次还要翻源码比对。
        const frag = m.find.trim().split("\n")[0].slice(0, 96);
        console.error(
          `✗ ${m.name}\n` +
            `    在 ${m.target} 里找不到待替换片段——锚点漂移（不是守护有洞）\n` +
            `    找的是：${frag}${m.find.trim().length > frag.length ? " …" : ""}`,
        );
        invalidAnchors.push(m);
        continue;
      }

      const backup = `${targetAbs}.mutation-backup`;
      renameSync(targetAbs, backup);
      try {
        const mutated = original.replace(m.find, m.replace);
        writeFileSync(targetAbs, mutated, "utf-8");
        // 改完先自检语法：半个语句块的替换会让整份测试加载失败，
        // 那种红与断言无关（见 syntaxErrorOf 的注释）。
        // 只查 JS 目标：`packs/*.json` 被当 JS 解析必然「语法错误」（N157 实测误报一条）。
        // `intendsSyntaxError`：有些锚**故意**写坏语法（验的就是语法门本身），
        // 对它们做语法自检等于把被验的对象当成错误。
        const syn =
          /\.(mjs|cjs|js)$/.test(targetAbs) && !m.intendsSyntaxError
            ? syntaxErrorOf(targetAbs, mutated)
            : "";
        if (syn) {
          console.error(
            `✗ ${m.name}\n    （该锚无效）变异后代码语法错误 —— 断言根本没机会跑：${syn}\n` +
              "    多半是 find 只截住了半个语句块，把整块（含收尾的 } 与 return）都圈进去。",
          );
          invalidAnchors.push(m);
          continue;
        }
        const { failed } = runTests(join(COPY_ROOT, m.testFile));
        const killed = failed.some((name) => name.includes(m.expectTest));
        if (killed) {
          console.log(`✓ ${m.name}\n    被 ${m.expectTest} 杀死`);
        } else {
          console.log(
            `✗ ${m.name}\n    期望「${m.expectTest}」变红，实际失败：${failed.join(" | ") || "（无）"}`,
          );
          survivors.push(m);
        }
      } finally {
        renameSync(backup, targetAbs);
      }
    }
  } finally {
    // ⚠️ 2026-11-21：这里原先也是 `rmSync(TMP_ROOT, {recursive:true})`，
    // 和 setup 那边同一个坑 —— 只是**更晚才踩到**：
    // 跑完一轮后 `.mutation-tmp` 里已经有 **336 个文件**，
    // 一次性删会撞沙箱的 `SAFE_DELETE_BULK_CONFIRM_REQUIRED`(>50) 并**抛出**。
    //
    // ⇒⇒ 危害比 setup 那次更隐蔽：它是**在 `finally` 里抛**，
    //    于是**结论已经算出来了，却因为清理失败而 exit 1** ⇒ **门禁假红**。
    //    实测：214/214 全跑完、只存活 1 条，但退出码仍是 1。
    //
    // ⇒ 两件事一起做：① 改用逐文件删；② 清理失败**只警告，不改结论**。
    //
    // ⚠️ 2026-11-21 晚再追加（这才是真正踩到的那个）：光「逐文件删 + catch」不够。
    //   旧实现在每个文件上都 `catch {}` **空吞**，于是失败既没抛、也没告警
    //   ⇒ 实测跑完 `EXIT=0`、`214/214` 全杀，可 `.mutation-tmp/` 里**还剩 238 个文件**。
    //   ⇒ 一次「看起来成功」的清理，比一次响亮的失败更危险。
    //   ⇒ 现在看 `failed` 计数并打出来：**不谎报干净**，但仍然不改退出码。
    const postClean = removeTree(TMP_ROOT);
    if (postClean.failed > 0) {
      console.warn(
        `⚠️ 清理 ${TMP_ROOT} 未完成：${postClean.failed} 个文件残留（不影响本次结论；路径已在 .gitignore）\n` +
          `   样本：${postClean.failures.join("；")}`,
      );
    }
  }

  console.log("");
  if (invalidAnchors.length) {
    console.error(
      `⚠️ ${invalidAnchors.length} 条锚**自己无效**（不是守护有洞，是这条锚证明不了任何事）：`,
    );
    for (const s of invalidAnchors) console.error(`  - ${s.name}`);
  }
  if (survivors.length) {
    console.error(`变异存活 ${survivors.length} 条——守护有洞：`);
    for (const s of survivors) console.error(`  - ${s.name}`);
    return 1;
  }
  if (invalidAnchors.length) {
    // 无效锚也算不通过：门禁的价值在于「跑过」这件事本身可信。
    // 若只报存活、把无效锚当绿色放过，下一轮就没人会去修它。
    console.error(
      `另有 ${invalidAnchors.length} 条锚无效 ⇒ 本门禁**未通过**：` +
        "先让这些锚真的能失败，再谈它们杀不杀得死变异。",
    );
    return 1;
  }
  console.log(`全部 ${mutations.length} 条变异都被杀死。`);
  return 0;
}

process.exit(main());
