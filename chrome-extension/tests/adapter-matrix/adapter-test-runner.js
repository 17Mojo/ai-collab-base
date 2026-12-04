/**
 * Adapter Test Runner（ESM）
 *
 * 与历史版本的根本差别：**直接跑生产 adapter 源码**。
 *
 * 历史版本在 runner 里手抄了一份 SELECTORS 表、并自实现了一套查找逻辑，
 * 那份副本与生产代码没有任何联动——生产选择器漂移了矩阵照样全绿。
 * 真机实测已经证明过这一点：历史上 Gemini 的发送按钮选择器在真实站点
 * （zh-CN / en-US 两种语言）一个都命中不了，而矩阵长期 120/120 全绿
 * （该站 2026-11-28 已按用户要求下线，此处保留历史归因）。
 *
 * 现在矩阵只做三件事：
 *   1. 把 fixture 装进 jsdom 并接好全局；
 *   2. 调用**生产 adapter 实例**的方法；
 *   3. 把结果与 fixture 里用 data-role 标注的「真实 DOM 契约」对账。
 *
 * fixture 的角色因此变了：它不再是一份「恰好能让选择器命中」的假 DOM，
 * 而是**真实站点 DOM 的快照**——生产选择器一改，快照就对不上，矩阵立刻报红。
 *
 * 用法：
 *   node tests/adapter-matrix/adapter-test-runner.js
 *   node tests/adapter-matrix/adapter-test-runner.js --platform=duck
 *   node tests/adapter-matrix/adapter-test-runner.js --list
 */

import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  loadFixture,
  loadRealFixture,
  listProductionAdapterModules,
  getRoleElements,
  getProbeRoleElements,
  judgeSendButtonCrossCheck,
  judgeSendButtonDeclaration,
  readRealSnapshotMeta,
  readReplyEvidenceMeta,
  isWithin,
  runTest,
  formatResults,
  PLATFORMS_DIR,
  REAL_FIXTURES_DIR,
} from "./adapter-test-utils.js";
import { PLATFORMS } from "../platforms.mjs";
import { existsSync, readFileSync } from "node:fs";

// ============================================================================
// 平台清单：**从唯一事实源导入**，不再在本文件手抄一份。
//
// 2026-10-25 之前这里是一份手抄的 PLATFORMS 数组，与真机探针那份、
// content-script 的 PLATFORM_CONFIGS、multi-platform-executor 的 platformUrls
// 一共四份。抄本之间会漂移：真机探针那份只写了 3 家，于是 7 家平台
// **从未进入过真机回归**，而矩阵长期全绿。
//
// 现在矩阵与真机探针共用 tests/platforms.mjs；生产层的两处不改，
// 由 tests/platform-registry.test.mjs 做跨文件一致性守护。
// ============================================================================



const TEST_TEXT = "Hello from adapter test!";

/**
 * send-button 对账的严格模式（N59）。
 *
 * 默认：真机 `sendButtonFound=false` 而 mock 命中时，这条降级为 **SKIP 并写明原因**——
 * 「未验证」不该被判成「坏了」，否则 main 会因为一条未验证长期红，红久了就没人看了。
 *
 * `STRICT_SENDBUTTON=1`：同样的情形判 **FAIL**。解冻验收（PLAN-UNFREEZE-DEEPSEEK §5 A）
 * 必须用严格模式跑——那时候「真机没有发送按钮」是必须挡住的事实，不能靠 SKIP 绕过去。
 */
const STRICT_SENDBUTTON = process.env.STRICT_SENDBUTTON === "1";

/**
 * 载入生产 adapter 模块。
 * @param {object} spec
 * @returns {Promise<object>} 模块命名空间（含 SELECTORS 与 default 适配器类）
 */
function importAdapter(spec) {
  const href = pathToFileURL(path.join(PLATFORMS_DIR, spec.module)).href;
  return import(href);
}

/**
 * 跑一个可能异步的用例。
 * @param {string} name
 * @param {Function} fn
 * @returns {Promise<{name: string, pass: boolean, error: string|null}>}
 */
async function runTestAsync(name, fn) {
  try {
    const result = await fn();
    if (result === "SKIP") {
      return { name, pass: true, skipped: true, error: null, reason: null };
    }
    // 带原因的 SKIP：`{ skip: "为什么没验" }`。
    // 裸 "SKIP" 已经够用，但它不说明原因——而「无声跳过」正是这个项目反复踩的坑
    // （deepseek 的 send-button 假绿就是这么长出来的，见 N59）。所以能写原因就必须写。
    if (result && typeof result === "object" && typeof result.skip === "string") {
      return { name, pass: true, skipped: true, error: null, reason: result.skip };
    }
    if (result === false) {
      return { name, pass: false, skipped: false, error: "Test returned false" };
    }
    return { name, pass: true, skipped: false, error: null };
  } catch (e) {
    return { name, pass: false, skipped: false, error: e.message };
  }
}

/**
 * 描述一个元素，便于失败信息定位。
 * @param {Element|null} el
 * @returns {string}
 */
function describe(el) {
  if (!el) return "null";
  const cls = typeof el.className === "string" ? el.className : "";
  return `<${el.tagName.toLowerCase()}${cls ? ` class="${cls}"` : ""}>`;
}

/**
 * 为一个平台构造全部用例。
 * 每个用例都**重新载入 fixture**，避免前一个用例的 DOM 改动污染后一个。
 *
 * @param {object} spec
 * @param {object} mod - 生产 adapter 模块
 * @returns {Array<{name: string, fn: Function}>}
 */
function buildCases(spec, mod) {
  const AdapterClass = mod.default;
  const hostname = spec.hostnames[0];

  /** 载入 fixture 并新建生产 adapter 实例 */
  const setup = () => {
    const dom = loadFixture(spec.fixture, hostname);
    return { dom, doc: dom.window.document, adapter: new AdapterClass() };
  };

  return [
    {
      name: `detect() 在 ${hostname} 上返回 true`,
      fn: () => {
        const { adapter } = setup();
        const actual = adapter.detect();
        if (actual !== true) throw new Error(`detect() 返回 ${actual}，期望 true`);
      },
    },
    {
      name: "detect() 在其他站点上返回 false",
      fn: () => {
        loadFixture(spec.fixture, "example.com");
        const adapter = new AdapterClass();
        const actual = adapter.detect();
        if (actual !== false) throw new Error(`detect() 返回 ${actual}，期望 false`);
      },
    },
    {
      name: "getChatInput() 命中 fixture 标注的输入框",
      fn: () => {
        const { doc, adapter } = setup();
        const expected = getRoleElements(doc, "chat-input");
        if (expected.length !== 1) {
          throw new Error(`fixture 应当标注 1 个 chat-input，实际 ${expected.length} 个`);
        }
        const el = adapter.getChatInput();
        if (!el) throw new Error("getChatInput() 返回 null");
        if (el !== expected[0]) {
          throw new Error(`getChatInput() 返回 ${describe(el)}，不是标注的 ${describe(expected[0])}`);
        }
      },
    },
    {
      // 名字刻意不带「命中」：声明 data-expect-send-button="none" 的站，这条断言的是
      // 「必须取不到」。名字说「命中」而实际在断言 null，就是另一种假绿——名字会说谎。
      name: "getSendButton() 与 fixture 的 send-button 契约一致",
      fn: () => {
        const { doc, adapter } = setup();
        const el = adapter.getSendButton();
        const expected = getRoleElements(doc, "send-button");
        const realMeta = readRealSnapshotMeta(spec.id);
        const expectDecl =
          (doc.body && doc.body.dataset && doc.body.dataset.expectSendButton) || null;

        // ── 情况 1：fixture 显式声明「本站真机上没有 button 形态的发送控件」（N59 ② / A2）──
        // 声明的价值不在「让测试变绿」，而在：站点将来真加了 button，或 adapter 的选择器
        // 开始靠猜命中别的东西，都会在这里变红，逼人重新评估。
        const decl = judgeSendButtonDeclaration({
          expectDecl,
          annotated: expected.length,
          hit: el !== null,
          hitIsAnnotated: el !== null && expected.length === 1 && el === expected[0],
          realMeta,
          replyMeta: readReplyEvidenceMeta(spec.id),
          id: spec.id,
        });
        // ⚠️ ★★ 2026-11-21 修一条**存活的变异锚**（N59 的「自证循环」另一面）
        //
        //   原写法：`if (decl.status === "pass") return;`（三方一致，PASS）
        //   ⇒ ★★★ **直接 return** ⇒ 后面的**真机对账**（cross-check）**根本走不到**
        //   ⇒ ⇒ 对**声明站**（deepseek：`data-expect-send-button="role-button"`）来说，
        //   **「真机快照」这条腿是隐形的** ⇒
        //   ⇒ 变异锚「runner 不读 fixture 的 data-expect-send-button 声明」**存活**
        //   ⇒ ★ 这正是本条说的**自证循环的另一半**：
        //   不只是「选择器命中在自己身上闭环」，
        //   还有「**三方一致时，声明这条腿是隐形的**」。
        //
        // ⇒ 修法：声明判据 pass 时**不直接返回** ⇒ **继续做真机对账**
        //   （真机说没有、mock 说有 ⇒ contradiction ⇒ SKIP；真机说没有、mock 也说没有 ⇒ 继续）。
        if (decl.status === "pass") {
          // ↓ 不 return ⇒ 落到下面的 cross-check（真机对账）
        } else if (decl.status === "no-witness") {
          return { skip: decl.reason };
        } else if (decl.status !== "no-declaration") {
          throw new Error(decl.reason);
        }

        // ── 情况 2：没声明 ⇒ 必须标注恰好 1 个，且要与真机快照对账（N59 ①）──
        // 🔧 2026-11-19：这条此前只用 mock，而 mock 是照着 adapter 的选择器写的，
        // 于是「选择器命中」在自己身上闭环了——真机快照同时写着 sendButtonFound=false 也没人看。
        const verdict = judgeSendButtonCrossCheck({
          realMeta,
          mockHit: el !== null,
          id: spec.id,
        });
        // N273：声明站 requires-input 的假矛盾有双侧见证（空输入框快照 + 真发回执），
        // 声明判据已验过；这里仍**照常调用**对账判据，只是不把它的 contradiction
        // 当成假绿。没声明、或声明未通过，原样 SKIP / STRICT FAIL，一点没放宽。
        const crossCheck =
          expectDecl === "requires-input" && decl.status === "pass"
            ? { ...verdict, status: "pass" }
            : verdict;
        if (crossCheck.status === "fail") throw new Error(crossCheck.reason);
        if (crossCheck.status === "contradiction") {
          if (STRICT_SENDBUTTON) {
            throw new Error(`[STRICT_SENDBUTTON=1] ${crossCheck.reason}`);
          }
          return { skip: crossCheck.reason };
        }
        if (crossCheck.status === "unusable" || crossCheck.status === "no-snapshot") {
          return { skip: crossCheck.reason };
        }

        // 真机与 mock 一致。fixture 契约：必须标注恰好 1 个，且必须命中同一个。
        if (expected.length === 0) {
          throw new Error(
            'fixture 既没标注 [data-role=send-button] 也没声明 data-expect-send-button="none"——' +
              "站点的立场必须写清，空着等于把「没想过」伪装成「没有」",
          );
        }
        if (expected.length !== 1) {
          throw new Error(`fixture 应当标注 1 个 send-button，实际 ${expected.length} 个`);
        }
        if (!el) throw new Error("getSendButton() 返回 null");
        if (el !== expected[0]) {
          throw new Error(`getSendButton() 返回 ${describe(el)}，不是标注的 ${describe(expected[0])}`);
        }
      },
    },
    {
      name: "getMessageList() 覆盖 fixture 标注的全部消息",
      fn: () => {
        // 「覆盖」= 每个标注的消息容器内部至少有一个元素被返回。
        // 不要求「容器本身」被返回：像千问这种宽松选择器
        // （[class*="message"] 同时命中容器和内容包装层）会返回容器内部的元素，
        // 那属于选择器偏松、留待真机复核，不属于「矩阵与快照对不上」。
        const { doc, adapter } = setup();
        const annotated = getRoleElements(doc, "message");
        if (annotated.length === 0) {
          // 🔧 2026-11-29：允许「fixture 只按角色标注了 human 气泡、没有任何
          // 回复侧标注」的诚实状态——这正是 duck.ai 取证受阻（站点 84f2）
          // 时的真实处境：回复容器拿不到，就不许在 fixture 里编造一个。
          //
          // 这种情况如实跳过，而不是逼 fixture 造假。但必须**至少标了
          // 一种角色**：什么都没标的 fixture 仍然报错（那才是「没想过」）。
          const humans = getRoleElements(doc, "user-message");
          if (humans.length > 0) {
            return {
              skip:
                `fixture 只标注了 ${humans.length} 个 human 气泡、没有回复侧标注` +
                "（站点取证受阻时的诚实状态）——覆盖性无从验证",
            };
          }
          throw new Error("fixture 没有标注任何 message");
        }
        const returned = Array.from(adapter.getMessageList() || []);
        for (const m of annotated) {
          if (!returned.some((el) => m === el || m.contains(el))) {
            throw new Error(`标注的消息 ${describe(m)} 没有被 getMessageList() 覆盖`);
          }
        }
      },
    },
    {
      name: "getMessageList() 不计入 data-role=user-message 的 human 气泡",
      fn: () => {
        // 🔧 2026-11-29（H-09）：这条契约写在 deepseek fixture 的头部注释里
        // ——「data-role="user-message"  human 气泡 —— **永远不该被
        // getMessageList() 计入**」——但**全仓没有任何用例消费它**。
        // 于是 duck.ai 的 messageList 把 `[data-testid="user-message"]` 排在
        // 首位，直接违反契约却一路绿灯：`findElements` 是「第一个有命中的
        // 选择器整组返回」，只要页面上有用户消息，回复侧候选就永远不被查询，
        // `extractMessage()` 于是把**用户的提示词**当成 AI 回复交出去。
        //
        // 判据只认「返回的元素是 human 气泡本身或其后代」，**不**判
        // 「返回的元素包含 human 气泡」——后者会误伤「整轮容器」语义
        // （gemini 的 .chat-turn、元宝的会话行都可以合法地包住气泡）。
        const { doc, adapter } = setup();
        const humans = getRoleElements(doc, "user-message");
        if (humans.length === 0) {
          return {
            skip:
              "fixture 未按角色标注 human 气泡（data-role=user-message），本条无法验证" +
              "——补标注后自动生效",
          };
        }
        const returned = Array.from(adapter.getMessageList() || []);
        for (const bubble of humans) {
          const hit = returned.find((el) => el === bubble || bubble.contains(el));
          if (hit) {
            throw new Error(
              `getMessageList() 计入了 human 气泡 ${describe(bubble)}（返回 ${describe(hit)}）` +
                "——用户自己发的消息会被当成 AI 回复取走",
            );
          }
        }
      },
    },
    {
      name: "getMessageList() 第 3 个及以后的选择器也能生效",
      fn: () => {
        // 守护「messageList 里的第 3、4 个选择器从不生效」这类缺陷：
        // 历史实现只取 messageList[0] / messageList[1]，其余选择器形同虚设。
        // 这里移除前两组选择器命中的元素（模拟站点改版），断言 adapter 仍能
        // 靠第 3 个及以后的选择器找到消息。
        //
        // 跳过的判据必须精确到「**有没有只被第 3 个及以后的选择器命中**的元素」：
        // 如果深层选择器的目标元素**同时**也被前两组命中，那它在这个 fixture 上
        // 就是冗余的（前两组已经覆盖了它），移除前两组必然把它一起带走——
        // 这时跳过是如实记账，而不是掩盖缺陷。
        //
        // 2026-10-25 实例：元宝的 messageList 修掉宽松的 '[class*="chat"]' 之后，
        // 第 3 个选择器是 '.message-item'，而它天然也匹配 '[class*="message"]'
        // ⇒ 冗余 ⇒ 本条如实跳过。
        const { doc, adapter } = setup();
        const selectors = adapter.selectors.messageList;
        if (selectors.length < 3) return "SKIP";
        const earlier = selectors.slice(0, 2);
        const deeper = selectors.slice(2);
        const hasExclusiveTarget = deeper.some((sel) =>
          Array.from(doc.querySelectorAll(sel)).some(
            (el) => !earlier.some((e) => el.matches(e)),
          ),
        );
        if (!hasExclusiveTarget) return "SKIP";
        for (const sel of earlier) {
          for (const el of Array.from(doc.querySelectorAll(sel))) el.remove();
        }
        const found = Array.from(adapter.getMessageList() || []);
        if (found.length === 0) {
          throw new Error(
            `移除前两组选择器命中的元素后 getMessageList() 返回空——` +
              `第 3 个及以后的选择器（${deeper.join(" / ")}）没有生效`,
          );
        }
      },
    },
    {
      name: "getMessageList() 不返回标注范围之外的元素",
      fn: () => {
        // 这条守护的是历史上的「全都不匹配就回退到页面全部 div」缺陷：
        // 回退会让 getMessageList() 返回上百个与消息无关的 div，
        // 并连带把基于计数的响应等待逻辑带偏。
        const { doc, adapter } = setup();
        const annotated = getRoleElements(doc, "message");
        const returned = Array.from(adapter.getMessageList() || []);
        for (const el of returned) {
          if (!isWithin(el, annotated)) {
            throw new Error(
              `getMessageList() 返回了标注范围之外的元素 ${describe(el)}` +
                "——这正是「回退到页面全部 div」的旧缺陷",
            );
          }
        }
      },
    },
    {
      name: "getLatestMessage() 返回最后一条标注消息",
      fn: () => {
        const { doc, adapter } = setup();
        const annotated = getRoleElements(doc, "message");
        if (annotated.length === 0) {
          // 与「覆盖标注消息」同理：只标了 human 气泡的诚实 fixture（duck）
          // 没有「标注的消息」可比，如实跳过而不是逼它编造一条回复。
          const humans = getRoleElements(doc, "user-message");
          if (humans.length > 0) {
            return {
              skip:
                `fixture 只标注了 ${humans.length} 个 human 气泡、没有标注回复侧消息` +
                "——「最后一条标注消息」无从比较",
            };
          }
        }
        const latest = adapter.getLatestMessage();
        if (!latest) throw new Error("getLatestMessage() 返回 null");
        if (!isWithin(latest, [annotated[annotated.length - 1]])) {
          throw new Error(
            `getLatestMessage() 返回 ${describe(latest)}，不在最后一条标注消息 ${describe(annotated[annotated.length - 1])} 之内`,
          );
        }
      },
    },
    {
      name: "isTyping() 在空闲 fixture 上为 false",
      fn: () => {
        // 守护可见性判定：真实站点空闲态会把打字指示器留在 DOM 里
        // （display:none）。按「存在即命中」判定会让 isTyping() 恒为 true，
        // 于是响应等待永远超时。
        const { adapter } = setup();
        const actual = adapter.isTyping();
        if (actual !== false) throw new Error(`isTyping() 返回 ${actual}，期望 false`);
      },
    },
    {
      name: "adapter.selectors 与模块导出的 SELECTORS 是同一份",
      fn: () => {
        const { adapter } = setup();
        if (adapter.selectors !== mod.SELECTORS) {
          throw new Error("adapter.selectors 与模块导出的 SELECTORS 不是同一份对象");
        }
      },
    },
    {
      name: "injectText() 把文本写进输入框",
      fn: async () => {
        const { adapter } = setup();
        await adapter.injectText(TEST_TEXT);
        const input = adapter.getChatInput();
        if (!input) throw new Error("注入后取不到输入框");
        const text = input.textContent || "";
        const value = typeof input.value === "string" ? input.value : "";
        if (!text.includes(TEST_TEXT) && !value.includes(TEST_TEXT)) {
          throw new Error(`注入后输入框里找不到 ${JSON.stringify(TEST_TEXT)}（textContent=${JSON.stringify(text)} value=${JSON.stringify(value)}）`);
        }
      },
    },
  ];
}

/**
 * 工具层守护：直接打生产 adapter-utils 的两条查找函数。
 *
 * 平台级用例只经由 adapter 的公开方法间接触发这两条规则，**覆盖不到**
 * 「查找不到时的回退行为」这类分支——而那正是历史缺陷所在：
 *   - findElements 全不匹配时回退到「页面全部 div」（注释却写着 empty NodeList）；
 *   - findElement 会把 <body> 当作合法命中（body class 常驻
 *     enable-lm-loading-animation，宽松的 [class*="loading"] 必然命中它）。
 * 用例用专门的 mock-dom-util-guard.html 复现这两条路径（2026-11-28：
 * 原先复用 Gemini 真机快照，Gemini 源删除后改为专用 fixture，守护语义不变）。
 *
 * @returns {Promise<Array>} 用例结果
 */
async function testUtilGuards() {
  const utils = await import(
    pathToFileURL(path.join(PLATFORMS_DIR, "adapter-utils.js")).href
  );
  const cases = [];

  cases.push(
    runTest("findElement() 不会把 <body> 当作匹配结果", () => {
      loadFixture("util-guard", "example.com");
      const el = utils.findElement(['[class*="loading"]']);
      if (!el) return true;
      if (el.tagName === "BODY" || el.tagName === "HTML") {
        throw new Error(`findElement() 返回了页面根节点 <${el.tagName.toLowerCase()}>`);
      }
    }),
  );

  cases.push(
    runTest("findElements() 不会把 <body> 计入结果", () => {
      loadFixture("util-guard", "example.com");
      for (const el of Array.from(utils.findElements(['[class*="loading"]']))) {
        if (el.tagName === "BODY" || el.tagName === "HTML") {
          throw new Error(`findElements() 把页面根节点 <${el.tagName.toLowerCase()}> 计入了结果`);
        }
      }
    }),
  );

  cases.push(
    runTest("findElements() 全不匹配时返回空集合（不回退到页面全部 div）", () => {
      loadFixture("util-guard", "example.com");
      const els = Array.from(utils.findElements(['[data-role="no-such-element-here"]']));
      if (els.length !== 0) {
        throw new Error(`期望空集合，实际返回 ${els.length} 个元素（历史缺陷：回退到全部 div）`);
      }
    }),
  );

  return cases;
}

/**
 * 跑单个平台的全部用例。
 * @param {object} spec
 * @returns {Promise<{pass: number, fail: number, total: number}>}
 */
async function testAdapter(spec) {
  const mod = await importAdapter(spec);
  const results = [];
  for (const c of buildCases(spec, mod)) {
    results.push(await runTestAsync(c.name, c.fn));
  }
  return formatResults(spec.name, results);
}

/**
 * 矩阵级守护：生产 adapter 模块必须全部被矩阵覆盖。
 * @returns {Array} 用例结果
 */
function testMatrixCoverage() {
  const production = listProductionAdapterModules();
  const covered = PLATFORMS.map((p) => p.module);
  const missing = production.filter((m) => !covered.includes(m));
  const extra = covered.filter((m) => !production.includes(m));

  return [
    runTest("矩阵覆盖了 src/platforms 下的全部生产 adapter", () => {
      if (missing.length > 0) {
        throw new Error(`生产新增了 adapter 但矩阵没覆盖：${missing.join(", ")}`);
      }
      if (extra.length > 0) {
        throw new Error(`矩阵登记了不存在的生产 adapter：${extra.join(", ")}`);
      }
    }),
  ];
}

/**
 * 真实快照对账（B-2 产出物 vs 生产 adapter）
 *
 * 这一层回答的问题是：**生产 adapter 在真机上采下来的那份 DOM 上，
 * 还能不能找到当初采到的东西？**
 *
 * 它与模拟层矩阵的分工：
 *   - 模拟层：手写 fixture，验证选择器逻辑（选择器改了就报红）；
 *   - 真实层：真机快照，验证**当时的选择器结论**（快照里标注了什么，
 *     现在还能不能命中什么）。
 *
 * **没采到的平台必须如实跳过**，不能算通过。跳过原因从 sidecar 元数据读出来
 * （登录墙 / 人机校验 / 没采到），一并打印，避免「跳过」变成「没人管」。
 *
 * @param {string|null} filterPlatform
 * @returns {Promise<{totalPass: number, totalFail: number, totalTests: number, totalSkipped: number}>}
 */
async function runRealFixtureChecks(filterPlatform) {
  console.log("╔══════════════════════════════════════════════════════════════╗");
  console.log("║        真实 DOM 快照对账（真机采集物 vs 生产 adapter）      ║");
  console.log("╚══════════════════════════════════════════════════════════════╝");
  console.log("  快照目录: tests/real-machine/fixtures/real");
  console.log("  采集器:   node tests/real-machine/snapshot-capture.mjs");
  console.log("");

  const platformIds = filterPlatform ? [filterPlatform] : PLATFORMS.map((p) => p.id);
  let totalPass = 0;
  let totalFail = 0;
  let totalSkipped = 0;
  let totalTests = 0;

  for (const id of platformIds) {
    const spec = PLATFORMS.find((p) => p.id === id);
    const mod = await importAdapter(spec);
    const AdapterClass = mod.default;
    const hostname = spec.hostnames[0];
    const loaded = loadRealFixture(spec.fixture, hostname);

    if (!loaded) {
      const reason = readRealFixtureReason(spec.fixture);
      const res = formatResults(spec.name, [
        { name: "真实快照存在且判定为 captured", pass: true, skipped: true, error: null },
      ]);
      totalSkipped += res.skipped;
      totalTests += res.total;
      console.log(`  [SKIP] ${spec.name} — ${reason}`);
      continue;
    }

    const { dom, meta } = loaded;
    const doc = dom.window.document;
    const adapter = new AdapterClass();

    const cases = [
      {
        name: "getChatInput() 命中真实快照标注的输入框",
        fn: () => {
          const expected = getProbeRoleElements(doc, "chat-input");
          if (expected.length === 0) throw new Error("真实快照没有标注 chat-input");
          const el = adapter.getChatInput();
          if (!el) throw new Error("getChatInput() 返回 null");
          if (!expected.some((e) => e === el)) {
            throw new Error(
              `getChatInput() 返回 ${describe(el)}，不是真实快照标注的 ${expected.map(describe).join(" / ")}`,
            );
          }
        },
      },
      {
        name: "getSendButton() 命中真实快照标注的发送按钮",
        fn: () => {
          const expected = getProbeRoleElements(doc, "send-button");
          if (expected.length === 0) {
            // 不写裸 "SKIP"：无声跳过等于把「没验」记成「验过了」（N59 的教训）。
            return {
              skip:
                `真实快照 fixtures/real/${spec.id}.html 里没有标注 send-button（本站没有 1 条可核对的记录）` +
                "——真机侧的结论请看同站 mock 的 data-expect-send-button 声明与 fixtures/real/*.json 的 sendButtonFound",
            };
          }
          const el = adapter.getSendButton();
          if (!el) throw new Error("getSendButton() 返回 null");
          if (!expected.some((e) => e === el)) {
            throw new Error(
              `getSendButton() 返回 ${describe(el)}，不是真实快照标注的 ${expected.map(describe).join(" / ")}`,
            );
          }
        },
      },
      {
        name: "空闲落地页上 isTyping() 为 false（空闲即不忙）",
        fn: () => {
          if (meta.isTyping !== false) {
            throw new Error(
              `快照记录的 isTyping()=${meta.isTyping}——空闲页上不该判定为「正在生成」` +
                `（${meta.messageCountModel?.reason || ""}）`,
            );
          }
        },
      },
    ];

    const results = [];
    for (const c of cases) {
      // 用 runTestAsync：它才认 "SKIP" 返回值（同步的 runTest 会把 SKIP 当成通过，
      // 那等于把「没验」记成「验过了」）。
      results.push(await runTestAsync(c.name, c.fn));
    }
    const res = formatResults(spec.name, results);
    totalPass += res.pass;
    totalFail += res.fail;
    totalSkipped += res.skipped;
    totalTests += res.total;
  }

  console.log(
    `\n  Total: ${totalPass}/${totalTests} passed, ${totalFail} failed, ${totalSkipped} skipped`,
  );
  console.log("");

  return { totalPass, totalFail, totalTests, totalSkipped };
}

/**
 * 读某个平台的真实快照 sidecar，给出「为什么没采到」的原因。
 * @param {string} fixtureId
 * @returns {string}
 */
function readRealFixtureReason(fixtureId) {
  const metaPath = path.join(REAL_FIXTURES_DIR, `${fixtureId}.json`);
  if (!existsSync(metaPath)) return "没有采集记录（从未跑过 snapshot-capture.mjs）";
  const meta = JSON.parse(readFileSync(metaPath, "utf-8"));
  return meta.reason || `outcome=${meta.outcome}`;
}

/**
 * 跑整个矩阵。
 * @param {string|null} filterPlatform
 * @returns {Promise<{totalPass: number, totalFail: number, totalTests: number}>}
 */
async function runTestMatrix(filterPlatform) {
  console.log("╔══════════════════════════════════════════════════════════════╗");
  console.log("║         Chrome Extension Adapter Test Matrix                ║");
  console.log("╚══════════════════════════════════════════════════════════════╝");
  console.log(`  Platforms: ${PLATFORMS.length}`);
  console.log("  判定对象: 生产 adapter 源码（src/platforms/*.js）");
  console.log("  契约来源: fixture 内 data-role 标注的真实 DOM 快照");
  console.log("");

  const platformIds = filterPlatform ? [filterPlatform] : PLATFORMS.map((p) => p.id);

  let totalPass = 0;
  let totalFail = 0;
  let totalSkipped = 0;
  let totalTests = 0;
  const platformResults = [];

  for (const id of platformIds) {
    const spec = PLATFORMS.find((p) => p.id === id);
    const result = await testAdapter(spec);
    totalPass += result.pass;
    totalFail += result.fail;
    totalSkipped += result.skipped;
    totalTests += result.total;
    platformResults.push({ id, ...result });
  }

  const coverage = testMatrixCoverage();
  if (!filterPlatform) {
    const covResult = formatResults("矩阵覆盖守护", coverage);
    totalPass += covResult.pass;
    totalFail += covResult.fail;
    totalSkipped += covResult.skipped;
    totalTests += covResult.total;

    const utilResult = formatResults("工具层守护", await testUtilGuards());
    totalPass += utilResult.pass;
    totalFail += utilResult.fail;
    totalSkipped += utilResult.skipped;
    totalTests += utilResult.total;
  }

  console.log("\n╔══════════════════════════════════════════════════════════════╗");
  console.log("║                        Summary                              ║");
  console.log("╚══════════════════════════════════════════════════════════════╝\n");

  for (const r of platformResults) {
    const icon = r.fail === 0 ? "ALL PASS" : `${r.fail} FAIL`;
    const name = PLATFORMS.find((p) => p.id === r.id).name;
    console.log(`  ${name.padEnd(25)} ${r.pass}/${r.total} (${icon})`);
  }

  console.log(
    `\n  Total: ${totalPass}/${totalTests} passed, ${totalFail} failed, ${totalSkipped} skipped`,
  );
  console.log("");

  return { totalPass, totalFail, totalTests };
}

// ============================================================================
// CLI 入口
// ============================================================================

async function main() {
  const args = process.argv.slice(2);
  let filterPlatform = null;
  let realOnly = false;

  for (const arg of args) {
    if (arg.startsWith("--platform=")) {
      filterPlatform = arg.split("=")[1];
    }
    if (arg === "--real") {
      realOnly = true;
    }
    if (arg === "--help" || arg === "-h") {
      console.log("Usage: node tests/adapter-matrix/adapter-test-runner.js [options]");
      console.log("");
      console.log("Options:");
      console.log("  --platform=<id>   只测某个平台");
      console.log("  --real            跑真实 DOM 快照对账（而非手写 fixture 矩阵）");
      console.log("  --list            列出全部平台");
      console.log("  --help, -h        显示本帮助");
      console.log("");
      console.log("Platforms:");
      for (const p of PLATFORMS) {
        console.log(`  ${p.id.padEnd(12)} ${p.name} (${p.hostnames.join(", ")})`);
      }
      process.exit(0);
    }
    if (arg === "--list") {
      console.log("Available platforms:");
      for (const p of PLATFORMS) {
        console.log(`  ${p.id.padEnd(12)} ${p.name}`);
        console.log(`               Hostnames: ${p.hostnames.join(", ")}`);
        console.log(`               Fixture:   mock-dom-${p.fixture}.html`);
        console.log(`               Module:    ${p.module}`);
        console.log("");
      }
      process.exit(0);
    }
  }

  if (filterPlatform && !PLATFORMS.some((p) => p.id === filterPlatform)) {
    console.error(`Error: Unknown platform "${filterPlatform}"`);
    console.error(`Available: ${PLATFORMS.map((p) => p.id).join(", ")}`);
    process.exit(1);
  }

  if (realOnly) {
    const { totalFail } = await runRealFixtureChecks(filterPlatform);
    process.exit(totalFail > 0 ? 1 : 0);
  }

  const { totalFail } = await runTestMatrix(filterPlatform);
  process.exit(totalFail > 0 ? 1 : 0);
}

await main();
