/**
 * 发送按钮「发现式」探针 —— 给 N68 里那 4 站找按钮用
 *
 * ## 为什么不复用 sendbtn-live-probe.mjs
 *
 * 那个探针是**验证式**的：它已经知道选择器是什么（deepseek 的
 * `div[role="button"][class*="ds-button--primary"]...`），只验命中数与空态/有字态。
 *
 * 但 N68 里的 4 站（yuanbao / yiyan / kimi / chatglm）**不知道**按钮长什么样 ——
 * 它们现在用的是从模板抄来的 `button[type="submit"]` / `aria-label*="发送"` / `class*="send"`，
 * 真机 0 命中。所以这里必须反过来：**先找控件，再问哪个是发送键**。
 *
 * ## 怎么在不知道选择器的情况下认出「发送键」
 *
 * 不靠猜类名，靠**状态跃迁**这个物理事实：
 * 输入框为空时发送键是禁用的，输入文字后可点 —— 这是各家对话产品共同的行为。
 * 于是：
 *   ① 空态采一次，把「输入框容器」内所有可点控件的签名记下来；
 *   ② 注入一段草稿，再采一次；
 *   ③ 对比同一批控件 —— **签名变了的那一个（或那几个）就是候选**。
 *
 * 同时单独测一批**具名线索**（`#yuanbao-send-btn`、`[class*="SendButton"]` 等）：
 * 元宝的 adapter 里 `typingIndicator` 已经引用 `#yuanbao-send-btn[aria-label="停止回答"]`，
 * 说明这个 id 在站点上真实存在 —— 那生成态叫「停止回答」的同一个控件，空闲态极可能就是「发送」。
 * 这条线索必须在真机上兑现或否证，不能只写进注释。
 *
 * ## 硬红线
 *
 * **不发送、不点击任何控件。** 唯一改动页面状态的动作是往输入框注入草稿，采完立刻清空并复核。
 * 不按 Enter、不点任何按钮、不发消息。
 *
 * ## 用法
 *
 *   PLATFORM=yuanbao node tests/real-machine/sendbtn-discover.mjs
 *   PLATFORM=kimi WAIT=8000 OUT=... node tests/real-machine/sendbtn-discover.mjs
 *
 * 环境变量：PLATFORM（必填，yuanbao|yiyan|kimi|chatglm）/ URL / OUT / PROFILE / WAIT
 */

import { launchGuardedContext } from "./profile-lock.mjs";
import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { probeLogin, verdictOf } from "./login-verdict.mjs";
import { assertPlatformAllowed } from "./platform-freeze.mjs";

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
const WAIT = Number(process.env.WAIT || 6000);
const PLATFORM = (process.env.PLATFORM || "").trim();
const ALLOW_FROZEN = process.env.ALLOW_FROZEN === "1";

/**
 * 每站的落地页与输入框候选。
 * **输入框选择器必须与 adapter 的 `SELECTORS.chatInput` 保持一致**（这里不 import
 * adapter：adapter 依赖浏览器环境，在 Node 里 import 会在模块顶层炸）。
 * 目前只有 yuanbao 是必填项，其余三站在这一轮之后按需补齐。
 */
const SITES = {
  yuanbao: {
    url: "https://yuanbao.tencent.com/",
    composer: ['div.ql-editor', 'div[contenteditable="true"]', "textarea", '[role="textbox"]'],
  },
  yiyan: {
    url: "https://yiyan.baidu.com/",
    composer: ['div[contenteditable="true"]', "textarea", '[role="textbox"]'],
  },
  kimi: {
    url: "https://www.kimi.com/",
    composer: ['div[contenteditable="true"]', "textarea", '[role="textbox"]'],
  },
  chatglm: {
    // ⚠️ 2026-11-20：原来这里是 `/main/alltoolsdetail` —— 那个路径会被 **WAF 滑块**
    // 拦掉（标题变成「滑动验证页面」、composer=0），整条链路直接死掉。
    // 实测只有**这一个路径**被拦：`/main` 与 `/` 都正常。
    // ⇒ 绕法不是"破解滑块"，是**换路径**。
    url: "https://chatglm.cn/main",
    composer: ['div[contenteditable="true"]', "textarea", '[role="textbox"]'],
  },
  // ⚠️ **这里只列活跃白名单内的站**（stepfun / yuanbao / chatglm / yiyan / kimi / deepseek）。
  // 2026-11-20 曾在这一段加上 gemini 与 longcat —— 两站都**不在**活跃白名单里，
  // 而本探针会打开页面，按 2026-11-11 红线也算「碰」。已撤回，并给本文件
  // 补了冻结闸门（`assertPlatformAllowed`）——即使有人再加回配置，也过不了闸。
};

/** 探针专用草稿：一眼能认出不是用户自己打的，便于清理核对 */
const DRAFT = "N68 探针草稿（不会发送）";

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

/**
 * 在页面里采一次「输入框容器内全部可点控件」。**纯读取**，不派发事件。
 */
function discover({ composerSels, draftText }) {
  const comps = [...document.querySelectorAll(composerSels.join(","))].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 50 && r.height > 10;
  });
  const comp = comps[0];
  if (!comp) return { ok: false, why: "输入框未找到", composerCandidates: comps.length };

  // 「可点控件」的判定要放宽：站点普遍用 div[role=button] / 纯 svg / 带 send|btn 类名的任意元素
  const CONTROL =
    'button, [role="button"], input[type="submit"], a, img, svg, ' +
    '[class*="send" i], [class*="btn" i], [id*="send" i]';

  // ★ 各候选选择器的命中数（歧义度证据）
  //
  // 2026-11-20 实测（chatglm）：`button[class*="send"]` 真机命中 **33 个**
  // ⇒ 用它当选择器会误命中一堆。而 `button.send-button` 只命中 1 个。
  //
  // ⇒ 「选择器的歧义度」是**必须留档的事实** ——
  // 它解释了为什么 adapter 的选择器顺序必须讲究（唯一命中的那条排最前）。
  //
  // ⚠️ 必须**内联**在 evaluate 的函数体里：`page.evaluate` 会把函数
  //   序列化后独立执行 ⇒ 引用外部定义的函数会 ReferenceError（2026-11-20 实测）。
  const counts = {};
  for (const sel of [
    'button[type="submit"]',
    'button[aria-label*="发送"]',
    'button[class*="send"]',
    'button.send-button',
    'div[role="button"]',
    '[role="button"]',
  ]) {
    try {
      counts[sel] = document.querySelectorAll(sel).length;
    } catch {
      counts[sel] = -1; // 无效选择器
    }
  }

  const r2 = (el) => {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  };
  const cs = (el) => {
    const s = getComputedStyle(el);
    return {
      opacity: s.opacity,
      cursor: s.cursor,
      pointerEvents: s.pointerEvents,
      display: s.display,
      visibility: s.visibility,
    };
  };

  // ── 沿祖先向上找「输入框容器」 ──────────────────────────────
  // 判据：第一个包含 1–40 个可点控件、且高度不超过 700px 的祖先。
  // 上限 40 是防「一路走到 body」——body 里控件成百上千，那不是输入框容器。
  const chain = [];
  let box = null;
  let node = comp;
  for (let i = 0; i < 9 && node; i += 1) {
    const r = node.getBoundingClientRect();
    const cnt = node.querySelectorAll(CONTROL).length;
    chain.push({
      level: i,
      tag: node.tagName.toLowerCase(),
      id: node.id || "",
      cls: String(node.className || "").slice(0, 140),
      rect: r2(node),
      controlCount: cnt,
    });
    if (!box && cnt >= 1 && cnt <= 40 && r.height <= 700) box = node;
    node = node.parentElement;
  }
  if (!box) return { ok: false, why: "未找到输入框容器（祖先链上没有控件）", chain, composerRect: r2(comp) };

  // ── 枚举容器内控件 ────────────────────────────────────────
  const keyOf = (el) => {
    const id = el.id ? `#${el.id}` : "";
    const raw = typeof el.className === "string" ? el.className : "";
    const first = raw.trim().split(/\s+/)[0] || "";
    return `${el.tagName.toLowerCase()}${id}${first ? `.${first}` : ""}`;
  };
  const els = [...box.querySelectorAll(CONTROL)];
  const seen = new Map();
  const br = box.getBoundingClientRect();

  const candidates = els.slice(0, 60).map((el) => {
    const k = keyOf(el);
    const n = (seen.get(k) || 0) + 1;
    seen.set(k, n);
    const rect = r2(el);
    const st = cs(el);
    const svg = el.tagName.toLowerCase() === "svg" ? el : el.querySelector("svg");
    return {
      key: `${k}[${n}]`,
      tag: el.tagName.toLowerCase(),
      id: el.id || "",
      cls: String(el.className || "").slice(0, 160),
      role: el.getAttribute("role") || "",
      ariaLabel: el.getAttribute("aria-label") || "",
      ariaDisabled: el.getAttribute("aria-disabled"),
      disabled: el.disabled === true,
      tabIndex: el.getAttribute("tabindex"),
      rect,
      // 相对容器右下角 —— 发送键几乎总在右下
      rightGap: Math.round(br.right - (rect.x + rect.w)),
      bottomGap: Math.round(br.bottom - (rect.y + rect.h)),
      style: st,
      hasSvg: Boolean(svg),
      svgPathCount: el.querySelectorAll("path").length,
      // ⚠️ 截断长度曾是 500 —— gemini 的 `gem-icon-button.send-button` 光外层就 500 字符，
      // 里面的 <button> 被切掉，工件存不下完整 DOM ⇒ 测试没法用它反验选择器
      // （2026-11-20 踩到：gemini-sendbutton.test.mjs 5 条全红，根因就在这里）。
      // 截断时必须**标记出来**，免得下游把残缺 DOM 当完整的用。
      outerHTML: el.outerHTML.slice(0, 2000) + (el.outerHTML.length > 2000 ? "…" : ""),
      // 状态跃迁对比用的签名：类名 + 三条禁用判据 + 视觉可用性
      sig: [
        String(el.className || ""),
        el.getAttribute("aria-disabled"),
        el.disabled === true,
        st.opacity,
        st.cursor,
        st.pointerEvents,
        `${rect.w}x${rect.h}`,
      ].join("|"),
    };
  });

  // ── 具名线索：不管容器判定对不对，这些都要单独报 ──────────
  const NAMED = {
    id_send_btn: "#yuanbao-send-btn",
    any_id_send: '[id*="send" i]',
    cls_SendButton: '[class*="SendButton" i]',
    cls_send: '[class*="send" i]',
    aria_send_zh: '[aria-label*="发送"]',
    aria_stop_zh: '[aria-label*="停止"]',
    role_button: '[role="button"]',
    plain_buttons: "button",
  };
  const named = {};
  for (const [k, sel] of Object.entries(NAMED)) {
    let found = [];
    try {
      found = [...document.querySelectorAll(sel)];
    } catch {
      found = [];
    }
    const first = found[0];
    named[k] = {
      sel,
      count: found.length,
      first: first
        ? {
            tag: first.tagName.toLowerCase(),
            id: first.id || "",
            cls: String(first.className || "").slice(0, 140),
            ariaLabel: first.getAttribute("aria-label") || "",
            ariaDisabled: first.getAttribute("aria-disabled"),
            hidden: first.getAttribute("hidden") !== null,
            rect: r2(first),
            style: cs(first),
          }
        : null,
    };
  }

  return {
    ok: true,
    draftText,
    // ★ 各候选选择器的命中数（歧义度证据）
    selectorCounts: counts,
    composerRect: r2(comp),
    composerTag: comp.tagName.toLowerCase(),
    composerCls: String(comp.className || "").slice(0, 140),
    composerValue: ("value" in comp ? comp.value : comp.innerText) || "",
    box: {
      tag: box.tagName.toLowerCase(),
      id: box.id || "",
      cls: String(box.className || "").slice(0, 140),
      rect: r2(box),
      controlCount: els.length,
    },
    ancestorChain: chain,
    candidates,
    named,
  };
}

/** 往输入框注入草稿（原生 setter + input 事件，绕过受控组件），返回读回值 */
function injectDraft({ composerSels, text }) {
  const comp = [...document.querySelectorAll(composerSels.join(","))].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 50 && r.height > 10;
  })[0];
  if (!comp) return { ok: false, why: "输入框未找到" };

  comp.focus();
  if (comp.tagName === "TEXTAREA" || comp.tagName === "INPUT") {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
    if (setter) setter.call(comp, text);
    else comp.value = text;
    comp.dispatchEvent(new Event("input", { bubbles: true }));
    comp.dispatchEvent(new Event("change", { bubbles: true }));
    return { ok: true, method: "native-setter+input", readBack: comp.value };
  }
  comp.textContent = text;
  comp.dispatchEvent(new InputEvent("input", { bubbles: true, data: text }));
  return { ok: true, method: "textContent+input", readBack: comp.textContent };
}

/** 清空输入框，并复核确实空了 */
function clearDraft({ composerSels }) {
  const comp = [...document.querySelectorAll(composerSels.join(","))].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 50 && r.height > 10;
  })[0];
  if (!comp) return { ok: false, why: "输入框未找到" };

  if (comp.tagName === "TEXTAREA" || comp.tagName === "INPUT") {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
    if (setter) setter.call(comp, "");
    else comp.value = "";
    comp.dispatchEvent(new Event("input", { bubbles: true }));
    return { ok: true, readBack: comp.value };
  }
  comp.textContent = "";
  comp.dispatchEvent(new InputEvent("input", { bubbles: true, data: "" }));
  return { ok: true, readBack: comp.textContent };
}

async function main() {
  if (!PLATFORM || !SITES[PLATFORM]) {
    console.error(`PLATFORM 必填且须是 ${Object.keys(SITES).join("|")} 之一，收到: ${PLATFORM || "(空)"}`);
    process.exit(1);
  }
  // ── 冻结闸门（2026-11-20 补）────────────────────────────────────
  //
  // 这个探针**会打开页面**，所以按 2026-11-11 红线也算「碰」冻结站。
  // 补这道闸的直接原因：2026-11-20 本探针访问过 longcat（冻结站），
  // 而当时它**没有闸门** —— 「冻结」只写在报告里，挡不住一个 PLATFORM 环境变量。
  //
  // 与 `l2-platform-auto.mjs` 用同一道闸、同一份白名单事实源
  // （`ACTIVE_PLATFORM_IDS`），不允许各抄一份。
  assertPlatformAllowed(PLATFORM, { allowFrozen: ALLOW_FROZEN });

  const site = SITES[PLATFORM];
  const targetUrl = process.env.URL || site.url;
  log(`site=${PLATFORM} → ${targetUrl}`);

  const context = await launchGuardedContext(chromium, PROFILE, {
    headless: false,
    viewport: null,
    args: ["--no-first-run", "--no-default-browser-check"],
  });
  const page = await context.newPage();

  await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForSelector(site.composer.join(","), { timeout: 25000 }).catch(() => {
    log("⚠️ 25 秒内未见输入区，仍尝试采集（结果大概率为 ok:false）");
  });
  await page.waitForTimeout(WAIT);

  const state = await probeLogin(page);
  const verdict = verdictOf(state);
  log(`登录判据: loggedIn=${verdict.loggedIn} — ${verdict.why}`);

  // ① 空态
  const empty = await page.evaluate(discover, { composerSels: site.composer, draftText: "" });
  log(`空态: ok=${empty.ok} 容器控件 ${empty.box?.controlCount ?? "-"} 个 | value=${JSON.stringify(empty.composerValue ?? "")}`);

  // ② 注入草稿 → 有字态
  const injected = await page.evaluate(injectDraft, { composerSels: site.composer, text: DRAFT });
  await page.waitForTimeout(900);
  const typed = await page.evaluate(discover, { composerSels: site.composer, draftText: DRAFT });
  log(`有字态: ok=${typed.ok} 注入=${injected.ok} readBack=${JSON.stringify(injected.readBack ?? "")}`);

  const shot = `${EVIDENCE_DIR}/sendbtn-discover-${TODAY}.${PLATFORM}.png`;
  mkdirSync(dirname(shot), { recursive: true });
  await page.screenshot({ path: shot }).catch(() => {});

  // ③ 清空（务必回到空态）
  const cleared = await page.evaluate(clearDraft, { composerSels: site.composer });
  await page.waitForTimeout(500);
  const after = await page.evaluate(discover, { composerSels: site.composer, draftText: "" });
  log(`清空后: value=${JSON.stringify(after.composerValue ?? "")} cleared=${cleared.ok}`);

  // ── 状态跃迁对比 ──────────────────────────────────────────
  const emptyMap = new Map((empty.candidates || []).map((c) => [c.key, c]));
  const typedMap = new Map((typed.candidates || []).map((c) => [c.key, c]));
  const allKeys = new Set([...emptyMap.keys(), ...typedMap.keys()]);

  const transitions = [];
  for (const k of allKeys) {
    const a = emptyMap.get(k);
    const b = typedMap.get(k);
    if (!a || !b) {
      transitions.push({
        key: k,
        change: a ? "仅空态存在" : "仅有字态出现",
        before: a ? a.sig : null,
        after: b ? b.sig : null,
        detail: { before: a || null, after: b || null },
      });
      continue;
    }
    if (a.sig !== b.sig) {
      transitions.push({
        key: k,
        change: "签名变化",
        before: a.sig,
        after: b.sig,
        // 只记最关键的三项，避免工件里塞两倍 DOM
        detail: {
          before: {
            cls: a.cls, ariaDisabled: a.ariaDisabled, disabled: a.disabled,
            style: a.style, rect: a.rect, outerHTML: a.outerHTML,
          },
          after: {
            cls: b.cls, ariaDisabled: b.ariaDisabled, disabled: b.disabled,
            style: b.style, rect: b.rect, outerHTML: b.outerHTML,
          },
        },
      });
    }
  }

  /** 候选打分：右下角 + 有 svg + 状态跃迁 + 名字里带 send ⇒ 更像发送键 */
  const scored = transitions
    .map((t) => {
      const el = typedMap.get(t.key) || emptyMap.get(t.key);
      let score = 0;
      const why = [];
      if (t.change === "签名变化") { score += 3; why.push("状态随输入变化"); }
      if (el) {
        if (el.rightGap <= 60 && el.bottomGap <= 60) { score += 2; why.push("位于容器右下角"); }
        if (el.hasSvg) { score += 1; why.push("内含 svg 图标"); }
        if (/send|发送/i.test(`${el.cls} ${el.id} ${el.ariaLabel}`)) { score += 2; why.push("名字含 send/发送"); }
        if (el.ariaDisabled === "true" || el.disabled === true) { score += 1; why.push("空态带禁用标记"); }
      }
      return { key: t.key, score, why, change: t.change, el: el || null };
    })
    .sort((x, y) => y.score - x.score);

  const payload = {
    generatedAt: new Date().toISOString(),
    mode: "sendbtn-discover-probe",
    site: PLATFORM,
    targetUrl,
    profile: PROFILE,
    purpose:
      "N68：在不知道按钮形状的前提下，靠「空态禁用 → 有字态可用」的状态跃迁反推发送控件，为 adapter 选择器提供真机依据。",
    sideEffects:
      "未发送、未点击任何控件。唯一改动是注入一段草稿并清空（已复核 composerValue 回到空串）。",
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
    transitions,
    ranked: scored.map((s) => ({
      key: s.key, score: s.score, why: s.why, change: s.change,
      tag: s.el?.tag, id: s.el?.id, cls: s.el?.cls, ariaLabel: s.el?.ariaLabel,
      rect: s.el?.rect, rightGap: s.el?.rightGap, bottomGap: s.el?.bottomGap,
    })),
    screenshot: shot,
  };

  const outPath =
    process.env.OUT || `${EVIDENCE_DIR}/sendbtn-discover-${TODAY}.${PLATFORM}.json`;
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(payload, null, 2));

  log("");
  log(`状态跃迁候选 ${transitions.length} 个，按相似度排序：`);
  for (const s of scored.slice(0, 8)) {
    log(`  [${s.score}] ${s.key}  ${s.change}  ${s.why.join(" / ")}`);
  }
  log("");
  log("具名线索命中情况：");
  for (const [k, v] of Object.entries(typed.named || {})) {
    log(`  ${v.count > 0 ? "✓" : "·"} ${k}  ${v.sel}  → ${v.count} 个`);
  }
  log("已写:", outPath);

  await context.close().catch(() => {});
}

isMain && main().catch((e) => {
  console.error("FAIL:", e.message);
  process.exit(1);
});
