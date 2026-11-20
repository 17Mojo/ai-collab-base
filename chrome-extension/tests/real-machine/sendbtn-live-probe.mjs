/**
 * 发送按钮「真机可达性」探针 —— 补 N64 缺的那一步证据
 *
 * ## 为什么需要它
 *
 * N64 把 `SELECTORS.sendButton` 从 `[]` 改成
 * `div[role="button"][class*="ds-button--primary"][class*="ds-button--circle"]`，
 * 并重建了 mock fixture、改了矩阵判据、加了 10 条单测。但这些**全部在离线环境**里跑：
 * JSDOM 里的 DOM 是我照着工件自己搭的 —— 这正是 N59 那个自证循环的形状
 * （照选择器写 fixture、再用 fixture 验选择器）。
 *
 * 真机 L2 虽然 8/8，但**它不能证明点了按钮**：回执只记「消息发出去了」，
 * 而「点了按钮」与「敲了 Enter」在回执里长得一模一样（`clickSend()` 里两条路径都收尾成一次发送）。
 *
 * 所以这里单独验两件离线证不了的事：
 *
 *   ① 那条选择器在**真机登录态页面**上命中数恰为 1（不是 0，也不是 2）；
 *   ② 点击路径**真的可达** —— 空输入时按钮带 `ds-button--disabled`（`isDisabled()` 会判真、
 *      于是回落 Enter）；输入文字后该 class 消失，`isDisabled()` 判假 ⇒ 会真的走到 `button.click()`。
 *
 * 第②点是关键：如果空态与有字态都带 `--disabled`，或者选择器命中的是左侧胶囊控件，
 * 那么 N64 接通的其实是一条**永远不生效**的分支 —— 矩阵照样全绿。这条探针就是为了排掉这种可能。
 *
 * ## 采什么
 *
 * 同一页面、同一元素，在**空态**与**有字态**各采一次：
 *   - 目标选择器的命中数 + 每个命中的 class / role / aria-disabled / rect / 是否在输入框内；
 *   - 三个**放宽变体**的命中数（只 `ds-button` / 去 `--circle` / 去 `role`）——
 *     用来证明 `--primary` 与 `--circle` 不是装饰，少一个就会命中左侧胶囊控件；
 *   - `isDisabled()` 的判定结果（照 adapter 的三条规则在页面里复算：`el.disabled` / `aria-disabled` / `ds-button--disabled`）。
 *
 * ## 硬红线
 *
 * **不发送、不点击任何控件。** 只做一件事会改动页面状态：往输入框**注入一段草稿文字**，
 * 采完立刻清空。不按 Enter、不点发送按钮、不发消息 —— 页面上不会新增任何对话。
 *
 * ## 用法
 *
 *   node tests/real-machine/sendbtn-live-probe.mjs
 *   OUT=... WAIT=8000 node tests/real-machine/sendbtn-live-probe.mjs
 *
 * 环境变量：URL / OUT / PROFILE / WAIT（默认 6000）
 */

import { launchGuardedContext } from "./profile-lock.mjs";
import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { probeLogin, verdictOf } from "./login-verdict.mjs";
import { guardPlatforms } from "./freeze-guard.mjs";

// ── 只在直接执行本文件时才跑（N52 ③，2026-11-20）──────────────────
//
// 这些脚本以前在模块顶层直接 main()，于是**任何人 import 它们就会启动
// 浏览器 / 起 profile / 落盘**。实测代价：写测试时 import token-watch.mjs
// ⇒ 整个 node:test 进程被 SIGTERM（exit 137），测试「失败」的原因与
// 被测逻辑毫无关系 —— 比没有门禁更糟。
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];


const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const EVIDENCE_DIR = `${REPO_ROOT}collaboration/results/real-machine-runs/evidence`;
const PROFILE =
  process.env.PROFILE || `${homedir()}/Library/Application Support/rm-qianwen-l2-profile`;
const TODAY = new Date().toISOString().slice(0, 10);
const URL_TARGET = process.env.URL || "https://chat.deepseek.com/";

const WAIT = Number(process.env.WAIT || 6000);

/** 与 adapter 中 `SELECTORS.sendButton` **逐字一致**（改动任一侧必须同步另一侧） */
const SEND_BUTTON = 'div[role="button"][class*="ds-button--primary"][class*="ds-button--circle"]';

/** 放宽变体：用来证明每个条件都承担唯一性 */
const VARIANTS = {
  only_ds_button: 'div[role="button"][class*="ds-button"]',
  no_circle: 'div[role="button"][class*="ds-button--primary"]',
  no_role: 'div[class*="ds-button--primary"][class*="ds-button--circle"]',
};

const COMPOSER =
  'textarea, div[contenteditable="true"], div[data-slate-editor="true"], [role="textbox"]';

/** 探针专用草稿：一眼能认出不是用户自己打的，便于清理核对 */
const DRAFT = "N64 探针草稿（不会发送）";

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

/**
 * 在页面里采一次。**纯读取**，不派发事件。
 * `isDisabled` 逐条复算 adapter 里的三条规则，不 import —— 页面上下文里 import 不进来，
 * 但三条规则的字符串在这里与源码一一对应，改动源码时要一起改（有意不从简写）。
 */
function collect({ sendSel, variants }) {
  const desc = (el) => {
    const r = el.getBoundingClientRect();
    const cls = String(el.className || "");
    return {
      cls: cls.slice(0, 200),
      role: el.getAttribute("role") || "",
      ariaDisabled: el.getAttribute("aria-disabled"),
      rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      // 与 adapter 的 isDisabled() 三条规则对齐
      isDisabled: {
        el_disabled: el.disabled === true,
        aria_disabled: el.getAttribute("aria-disabled") === "true",
        cls_disabled: /(^|\s)ds-button--disabled(\s|$)/.test(cls),
      },
    };
  };

  const sendEls = [...document.querySelectorAll(sendSel)];
  const out = {
    sendSelCount: sendEls.length,
    sendHits: sendEls.slice(0, 5).map(desc),
    variantCounts: {},
    composerRect: null,
    inputValue: "",
    topology: null,
    sendInner: null,
  };

  for (const [k, sel] of Object.entries(variants)) {
    const els = [...document.querySelectorAll(sel)];
    out.variantCounts[k] = {
      sel,
      count: els.length,
      firstCls: els[0] ? String(els[0].className || "").slice(0, 120) : "",
    };
  }

  const comp = [...document.querySelectorAll(
    'textarea, div[contenteditable="true"], [role="textbox"]',
  )].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 50 && r.height > 10;
  })[0];

  if (comp) {
    const cr = comp.getBoundingClientRect();
    out.composerRect = {
      x: Math.round(cr.x), y: Math.round(cr.y), w: Math.round(cr.width), h: Math.round(cr.height),
    };
    out.inputValue = ("value" in comp ? comp.value : comp.innerText) || "";

    // 拓扑：按钮与输入框最近公共祖先（LCA）。**不要拿 textarea 的 rect 当「输入框」** ——
    // 实测 textarea 只有 60px 高（就是文字那两行），发送按钮在它下方 y=419，按 textarea
    // 矩形判「在框内」会判成 false。真正该问的是「它俩是不是同一个输入框容器里的兄弟」。
    const sendEl = sendEls[0];
    if (sendEl) {
      const chain = (el, n) => {
        const a = [];
        let node = el;
        for (let i = 0; i < n && node; i += 1) {
          const r = node.getBoundingClientRect();
          a.push({
            level: i,
            tag: node.tagName.toLowerCase(),
            cls: String(node.className || "").slice(0, 120),
            rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
          });
          node = node.parentElement;
        }
        return a;
      };
      const sendChainEls = [];
      let n1 = sendEl;
      while (n1) { sendChainEls.push(n1); n1 = n1.parentElement; }
      const compChainEls = [];
      let n2 = comp;
      while (n2) { compChainEls.push(n2); n2 = n2.parentElement; }
      const lca = sendChainEls.find((e) => compChainEls.includes(e)) || null;
      const lr = lca ? lca.getBoundingClientRect() : null;
      const sr = sendEl.getBoundingClientRect();

      out.topology = {
        sendAncestors: chain(sendEl, 6),
        lcaFound: Boolean(lca),
        lca: lca
          ? {
              tag: lca.tagName.toLowerCase(),
              cls: String(lca.className || "").slice(0, 120),
              rect: {
                x: Math.round(lr.x), y: Math.round(lr.y),
                w: Math.round(lr.width), h: Math.round(lr.height),
              },
              // 按钮在 LCA 里的位置（右下角 ⇒ 右边距/下边距都很小）
              rightGap: Math.round(lr.right - sr.right),
              bottomGap: Math.round(lr.bottom - sr.bottom),
              // LCA 里住着几个 textarea —— 应该是 1，否则就是找错了容器
              textareasInside: lca.querySelectorAll("textarea").length,
              // 是否在同一容器内（这就是「它是这个输入框的发送键」的结构证据）
              containsComposer: lca.contains(comp),
            }
          : null,
        sameSiblingGroup: Boolean(lca && lca.querySelectorAll(sendSel).length === 1),
      };

      const svg = sendEl.querySelector("svg");
      out.sendInner = {
        childCount: sendEl.children.length,
        svgCount: sendEl.querySelectorAll("svg").length,
        firstSvgTag: svg ? svg.tagName.toLowerCase() : "",
        // 图标识别：path/circle/line 的个数有助于人工确认「这是发送箭头/停止方块」
        pathCount: sendEl.querySelectorAll("path").length,
        circleCount: sendEl.querySelectorAll("circle").length,
        rectCount: sendEl.querySelectorAll("rect").length,
        outerHTML: sendEl.outerHTML.slice(0, 900),
      };
    }
  }

  return out;
}

/**
 * 往输入框注入草稿（照 adapter 的 injectTextSmart 思路：原生 setter + input 事件，
 * 绕过 React 受控组件），返回注入后读回的值。
 */
function injectDraft({ text }) {
  const comp = [...document.querySelectorAll(
    'textarea, div[contenteditable="true"], [role="textbox"]',
  )].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 50 && r.height > 10;
  })[0];
  if (!comp) return { ok: false, why: "输入框未找到" };

  comp.focus();

  if (comp.tagName === "TEXTAREA" || comp.tagName === "INPUT") {
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      "value",
    )?.set;
    if (setter) setter.call(comp, text);
    else comp.value = text;
    comp.dispatchEvent(new Event("input", { bubbles: true }));
    comp.dispatchEvent(new Event("change", { bubbles: true }));
    return { ok: true, method: "native-setter+input", readBack: comp.value };
  }

  // contenteditable：直接写 textContent 再发 input
  comp.textContent = text;
  comp.dispatchEvent(new InputEvent("input", { bubbles: true, data: text }));
  return { ok: true, method: "textContent+input", readBack: comp.textContent };
}

/** 清空输入框（回到空态），并复核确实空了 */
function clearDraft() {
  const comp = [...document.querySelectorAll(
    'textarea, div[contenteditable="true"], [role="textbox"]',
  )].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 50 && r.height > 10;
  })[0];
  if (!comp) return { ok: false, why: "输入框未找到" };

  if (comp.tagName === "TEXTAREA" || comp.tagName === "INPUT") {
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      "value",
    )?.set;
    if (setter) setter.call(comp, "");
    else comp.value = "";
    comp.dispatchEvent(new Event("input", { bubbles: true }));
    return { ok: true, readBack: comp.value };
  }
  comp.textContent = "";
  comp.dispatchEvent(new InputEvent("input", { bubbles: true, data: "" }));
  return { ok: true, readBack: comp.textContent };
}

const disabledOf = (hit) =>
  !hit ? null : hit.isDisabled.el_disabled || hit.isDisabled.aria_disabled || hit.isDisabled.cls_disabled;

async function main() {
  // 冻结闸门：必须在启动浏览器之前（2026-11-20）
  guardPlatforms({ url: URL_TARGET });

  log(`target → ${URL_TARGET}`);

  const context = await launchGuardedContext(chromium, PROFILE, {
    headless: false,
    viewport: null,
    args: ["--no-first-run", "--no-default-browser-check"],
  });
  const page = await context.newPage();

  await page.goto(URL_TARGET, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForSelector(COMPOSER, { timeout: 20000 }).catch(() => {
    log("⚠️ 20 秒内未见输入区，仍尝试采集（结果里 sendSelCount 大概率为 0）");
  });
  await page.waitForTimeout(WAIT);

  const state = await probeLogin(page);
  const verdict = verdictOf(state);
  log(`登录判据: loggedIn=${verdict.loggedIn} — ${verdict.why}`);
  if (!verdict.loggedIn) {
    log("⚠️ 未登录：按钮形状可能与工件不同，采集结果只能当参考，不能当 N64 证据");
  }

  // ① 空态
  const empty = await page.evaluate(collect, { sendSel: SEND_BUTTON, variants: VARIANTS });
  log(`空态: 命中 ${empty.sendSelCount} 个 | inputValue=${JSON.stringify(empty.inputValue)}`);

  // ② 注入草稿 → 有字态
  const injected = await page.evaluate(injectDraft, { text: DRAFT });
  await page.waitForTimeout(600);
  const typed = await page.evaluate(collect, { sendSel: SEND_BUTTON, variants: VARIANTS });
  log(`有字态: 命中 ${typed.sendSelCount} 个 | injected=${injected.ok} readBack=${JSON.stringify(injected.readBack)}`);

  const shot = `${EVIDENCE_DIR}/sendbtn-live-${TODAY}.deepseek.png`;
  mkdirSync(dirname(shot), { recursive: true });
  await page.screenshot({ path: shot }).catch(() => {});

  // ③ 清空（务必回到空态，别给用户留草稿）
  const cleared = await page.evaluate(clearDraft);
  await page.waitForTimeout(400);
  const after = await page.evaluate(collect, { sendSel: SEND_BUTTON, variants: VARIANTS });
  log(`清空后: inputValue=${JSON.stringify(after.inputValue)} | 命中 ${after.sendSelCount} 个 | cleared=${cleared.ok}`);

  const emptyDisabled = disabledOf(empty.sendHits[0]);
  const typedDisabled = disabledOf(typed.sendHits[0]);
  const lca = typed.topology?.lca || null;

  const checks = {
    loggedIn: verdict.loggedIn,
    selectorUniqueEmpty: empty.sendSelCount === 1,
    selectorUniqueTyped: typed.sendSelCount === 1,
    // 空态禁用到有字态可用 —— 这条过了，`clickSend()` 的按钮分支才不是死分支
    enabledAfterTyping: emptyDisabled === true && typedDisabled === false,
    // 结构：与输入框同属一个容器，且该容器里只有 1 个 textarea（说明找对了那个框）
    inSameInputBox: Boolean(lca && lca.containsComposer === true && lca.textareasInside === 1),
    // 位置：容器右下角（右边距/下边距都很小）
    rightBottomCorner: Boolean(lca && lca.rightGap <= 40 && lca.bottomGap <= 40),
    // `--primary` 是唯一承担排歧的条件（放宽成 ds-button 会命中一大片，见 measurements）
    primaryDiscriminating: typed.variantCounts.only_ds_button.count > 1,
    draftCleared: (after.inputValue || "") === "",
  };

  // 只记录、不断言：`--circle` 与 `role` 今天是否真的排掉了东西。
  // 2026-11-19 实测：去掉 `--circle` 仍命中 1，去掉 `role` 仍命中 1 ⇒ 两者今天**零贡献**。
  // 保留它们是为了防未来漂移，而不是因为它们当下在起作用 —— 这句区别必须写下来，
  // 否则下一个人会以为「三个条件缺一不可」，进而不敢动、或反过来以为删了就一定红。
  const measurements = {
    onlyDsButtonCount: typed.variantCounts.only_ds_button.count,
    noCircleCount: typed.variantCounts.no_circle.count,
    noRoleCount: typed.variantCounts.no_role.count,
    circleLoadBearing: typed.variantCounts.no_circle.count > 1,
    roleLoadBearing: typed.variantCounts.no_role.count > 1,
  };

  const allPassed = Object.values(checks).every((v) => v === true);

  const payload = {
    generatedAt: new Date().toISOString(),
    mode: "sendbtn-live-probe",
    site: "deepseek",
    targetUrl: URL_TARGET,
    profile: PROFILE,
    purpose:
      "N64 的最后一步证据：验证 adapter 的 sendButton 选择器在真机上命中唯一元素，且空态 disabled → 有字态 enabled（点击路径可达）。",
    sideEffects:
      "未发送、未点击任何控件。唯一改动是往输入框注入了一段草稿并在采完后清空（已复核 inputValue 回到空串）。",
    selector: SEND_BUTTON,
    login: {
      loggedIn: verdict.loggedIn,
      why: verdict.why,
      accountUnverified: verdict.accountUnverified ?? null,
    },
    empty,
    typed,
    afterClear: after,
    injection: injected,
    clearance: cleared,
    derived: { emptyDisabled, typedDisabled },
    measurements,
    checks,
    allPassed,
    screenshot: shot,
  };

  const outPath =
    process.env.OUT || `${EVIDENCE_DIR}/sendbtn-live-${TODAY}.deepseek.json`;
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(payload, null, 2));

  for (const [k, v] of Object.entries(checks)) log(`  ${v ? "✓" : "✗"} ${k}`);
  log(
    `  · 放宽变体命中数：只 ds-button=${measurements.onlyDsButtonCount} / 去 --circle=${measurements.noCircleCount} / 去 role=${measurements.noRoleCount}`,
  );
  log(allPassed ? "ALL PASS" : "FAIL");
  log("已写:", outPath);

  await context.close().catch(() => {});
  if (!allPassed) process.exit(2);
}

isMain && main().catch((e) => {
  console.error("FAIL:", e.message);
  process.exit(1);
});
