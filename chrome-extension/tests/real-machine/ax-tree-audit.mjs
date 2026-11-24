/**
 * 无障碍树实测（屏幕阅读器口径）—— 四页 + 交互态
 *
 * ## 为什么 axe 不够
 *
 * `axe-audit.mjs` 查的是**可判定的规则**：可访问名有没有、对比度多少、
 * ARIA 合法性。它能回答「有没有硬伤」，答不了「屏幕阅读器念出来是什么体验」。
 * 两个具体的盲区，本脚本就是为它们写的：
 *
 * 1. **状态变化没人播报**。popup 的 `#status` 是普通 `<footer>`，
 *    点「导入」后文字从「就绪」变成「已导入 3 个 Pack」—— 视觉用户看到了，
 *    屏幕阅读器**一句话都不说**，因为该元素不在任何一个 live region 里。
 *    axe 对这类问题零告警（它只查 `aria-live` 值是否合法，不查「该有的地方有没有」）。
 * 2. **朗读稿的冗余与顺序**。「按钮 打开」连着念三遍、标题从 h2 直接跳到 h4、
 *    两个同名地标 —— 这些都是体验问题，不是规则违规。
 *
 * ## 它读的是什么
 *
 * `Accessibility.getFullAXTree`（CDP）—— **这正是 VoiceOver / NVDA 消费的那棵树**
 * 的平台侧镜像。所以「朗读稿」不是我在模拟屏幕阅读器，而是把屏幕阅读器拿到的
 * 数据按线性顺序打印出来。
 *
 * ## 它不是什么（边界，别过度解读）
 *
 * - 不是扬声器输出。真实语速、重音、标点停顿、方言口音，这里都没有。
 * - 不覆盖 VoiceOver 特有的「转子 / 快速导航」交互体验。
 * - 只覆盖扩展自己的四个页面，不覆盖站点页面。
 *
 * 用法：
 *   node build.js && node tests/real-machine/ax-tree-audit.mjs [--json] [--script]
 *   `--script` 把每页的朗读稿打到控制台（比较长，默认只写 JSON）
 *   `--gate`   门禁模式：证据写进 `.runtime/`（gitignored），不碰版本库里的取证文件
 *
 * ## 为什么有 `--gate`：门禁要勤跑，取证要留档，两者对落盘的要求相反
 *
 * 每跑一次，证据 JSON 里的 `generatedAt` / `chromeVersion` 都会变。若门禁也写
 * `collaboration/results/.../evidence/AX-<date>.json`，那**每次 `make gate` 都会
 * 弄脏工作区** —— 门禁跑得越勤，diff 噪音越大，最后没人愿意跑。
 *
 * 所以分成两条路，判据完全相同（同一个 `audit()`，同一份 `PAGES`），只差落盘位置：
 *   - 默认（人工取证）：写 `collaboration/results/real-machine-runs/evidence/AX-<date>.json`，留档可复核；
 *   - `--gate`（纳入 test:all）：写 `chrome-extension/.runtime/ax-gate-<date>.json`，不污染版本库。
 *
 * 退出码：0 = 无拦截项；1 = 有拦截项；2 = 审计本身跑不起来（拿不到 AX 树 / 不存在的选择器）。
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright";

import { launchGuardedContext } from "./profile-lock.mjs";
import { assertCandidatesAllowed } from "./platform-freeze.mjs";

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const EXT_DIR = resolve(REPO_ROOT, "chrome-extension/dist");
const PROFILE = "/tmp/ai-collab-ax-profile";
const TODAY = new Date().toISOString().slice(0, 10);

/** 门禁模式（`--gate`）：证据落 `.runtime/`，不碰版本库。见文件头说明。 */
const GATE_MODE = process.argv.includes("--gate");

const OUT = GATE_MODE
  ? resolve(REPO_ROOT, `chrome-extension/.runtime/ax-gate-${TODAY}.json`)
  : resolve(REPO_ROOT, `collaboration/results/real-machine-runs/evidence/AX-${TODAY}.json`);

/** 会被朗读成「可操作」的角色 —— 这些名字为空就是硬伤。 */
const ACTIONABLE = new Set([
  "button",
  "link",
  "checkbox",
  "radio",
  "switch",
  "combobox",
  "textbox",
  "searchbox",
  "listbox",
  "option",
  "tab",
  "menuitem",
  "slider",
  "spinbutton",
]);

/** 有「选中/勾选」语义的角色 —— 状态没暴露等于屏幕阅读器不告诉你选没选。 */
const CHECKABLE = new Set(["checkbox", "radio", "switch", "menuitemcheckbox", "menuitemradio"]);

/** 角色中文名。没登记的直接用原 role，不猜。 */
const ROLE_ZH = {
  RootWebArea: "页面",
  heading: "标题",
  button: "按钮",
  link: "链接",
  checkbox: "复选框",
  radio: "单选按钮",
  switch: "开关",
  combobox: "下拉框",
  textbox: "文本框",
  searchbox: "搜索框",
  listbox: "列表",
  option: "选项",
  list: "列表",
  listitem: "列表项",
  tab: "标签页",
  tablist: "标签栏",
  menuitem: "菜单项",
  slider: "滑块",
  spinbutton: "数字框",
  group: "分组",
  region: "区域",
  main: "主内容",
  navigation: "导航",
  banner: "页眉",
  contentinfo: "页脚",
  form: "表单",
  status: "状态",
  alert: "警告",
  img: "图像",
  paragraph: "段落",
  generic: "容器",
  StaticText: "文本",
  InlineTextBox: "文本",
  separator: "分隔线",
  SvgRoot: "图形",
};

/** 朗读时不必单独占一行的结构性角色（其文本由子节点承担）。 */
const SKIP_ROLES = new Set(["generic", "none", "presentation", "InlineTextBox", "LineBreak"]);

/** 从 CDP 的扁平节点数组还原成树。 */
export function buildTree(nodes) {
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const root = nodes.find((n) => !n.parentId) || nodes[0];
  return { byId, root };
}

function prop(node, name) {
  const p = (node.properties || []).find((x) => x.name === name);
  return p ? p.value?.value : undefined;
}

function axRole(node) {
  return node.role?.value || "generic";
}

function axName(node) {
  return (node.name?.value || "").replace(/\s+/g, " ").trim();
}

/**
 * 生成「朗读稿」：按屏幕阅读器的线性顺序（深度优先）逐节点输出。
 *
 * 一个刻意的抑制：**名字来自内容的控件，不再念它的文本子节点**。
 * AX 树里按钮是 `button[name="↻ 刷新"] > StaticText["↻ 刷新"]`，
 * 若照单全收，朗读稿会变成「按钮 ↻ 刷新 / 文本 ↻ 刷新」—— 念两遍。
 * 真实屏幕阅读器不会这样：读到可操作控件时只播报它的可访问名，
 * 不会再把名字的来源念一遍。判断依据是 `name.sources` 里有没有 `contents`。
 *
 * @returns {{lines: string[], entries: object[]}}
 */
export function announce(nodes) {
  const { byId, root } = buildTree(nodes);
  const lines = [];
  const entries = [];

  const walk = (node, depth, suppressText) => {
    if (!node) return;
    const role = axRole(node);
    const name = axName(node);
    const ignored = node.ignored === true;
    const fromContents = (node.name?.sources || []).some((s) => s.type === "contents");

    // ignored 节点本身不朗读，但它的子节点要提上来（否则整段消失）。
    if (!ignored && !SKIP_ROLES.has(role)) {
      const isText = role === "StaticText";
      // 父节点已用「内容」作为名字时，文本子节点是被念过的同一句话，跳过。
      const skip = suppressText && isText;

      if (!skip) {
        const bits = [];
        if (role === "heading") bits.push(`标题${prop(node, "level") ?? ""}`);
        else bits.push(ROLE_ZH[role] || role);
        if (name) bits.push(`「${name}」`);
        const checked = prop(node, "checked");
        if (checked === true) bits.push("已选中");
        else if (checked === "mixed") bits.push("部分选中");
        else if (checked === false) bits.push("未选中");
        if (prop(node, "disabled") === true) bits.push("不可用");
        if (prop(node, "expanded") === true) bits.push("已展开");
        else if (prop(node, "expanded") === false) bits.push("已收起");
        if (prop(node, "required") === true) bits.push("必填");
        if (prop(node, "invalid") && prop(node, "invalid") !== "false") bits.push("有错误");
        const live = prop(node, "live");
        if (live && live !== "off") bits.push(`[${live} 播报区]`);
        const valuetext = prop(node, "valuetext");
        if (valuetext) bits.push(`值=${valuetext}`);

        const line = `${"  ".repeat(Math.min(depth, 8))}${bits.join(" ")}`;
        lines.push(line);
        entries.push({
          depth,
          role,
          name,
          nameFrom: (node.name?.sources || []).map((s) => s.type),
          checked,
          disabled: prop(node, "disabled"),
          expanded: prop(node, "expanded"),
          live,
          line,
        });
        depth += 1;
      }
    }

    // 名字来自内容的容器，其文本子节点不再重复朗读
    const nextSuppress = suppressText || (Boolean(name) && fromContents);
    for (const id of node.childIds || []) walk(byId.get(id), depth, nextSuppress);
  };

  walk(root, 0, false);
  return { lines, entries };
}

/**
 * 审计。纯函数，便于用固定 fixture 单测。
 *
 * @param {object[]} nodes   CDP 的 AX 节点数组
 * @param {object}   domFacts
 * @param {object[]} domFacts.statusContainers  状态容器 [{selector, liveRaw, text}]
 * @param {object[]} domFacts.tabbables         可 Tab 到的元素 [{label, top, left}]
 * @returns {{blocking: object[], warn: object[], stats: object}}
 */
export function audit(nodes, domFacts = {}) {
  const blocking = [];
  const warn = [];
  const { entries } = announce(nodes);

  // ── X1 可操作控件没有可访问名 ────────────────────────────────
  for (const e of entries) {
    if (ACTIONABLE.has(e.role) && !e.name) {
      blocking.push({
        id: "X1-unnamed-control",
        role: e.role,
        detail: `可操作控件「${ROLE_ZH[e.role] || e.role}」没有可访问名 —— 屏幕阅读器只会念出角色`,
      });
    }
  }

  // ── X2 标题结构 ─────────────────────────────────────────────
  const headings = entries.filter((e) => e.role === "heading");
  const h1 = headings.length;
  if (h1 === 0) {
    // 扩展页面是应用而非文档，没有 h1 不算硬伤；但一个都没有会让「按标题跳转」失效
    warn.push({
      id: "X2-no-heading",
      detail: "整页没有一个标题 —— 屏幕阅读器的「按标题跳转」完全失效",
    });
  }
  const levels = nodes
    .filter((n) => !n.ignored && axRole(n) === "heading")
    .map((n) => Number(prop(n, "level")) || 2);
  const nH1 = levels.filter((l) => l === 1).length;
  if (nH1 > 1) {
    blocking.push({
      id: "X2-multi-h1",
      detail: `页面有 ${nH1} 个一级标题 —— 屏幕阅读器按标题跳转时会分不清页面主旨`,
    });
  }
  for (let i = 1; i < levels.length; i += 1) {
    if (levels[i] - levels[i - 1] > 1) {
      blocking.push({
        id: "X2-heading-skip",
        detail: `标题层级从 h${levels[i - 1]} 直接跳到 h${levels[i]}（第 ${i + 1} 个标题）`,
      });
    }
  }

  // ── X3 状态容器没有 live region（本脚本存在的主要理由）─────────
  for (const c of domFacts.statusContainers || []) {
    if (!c.liveRaw) {
      blocking.push({
        id: "X3-status-not-live",
        selector: c.selector,
        detail:
          `状态容器 ${c.selector} 不在任何 live region 里（文本：${JSON.stringify(
            (c.text || "").slice(0, 40),
          )}）—— 文字更新时屏幕阅读器不会主动播报，视觉用户看到、盲用户听不到`,
      });
    }
  }

  // ── X4 同名可操作项 ─────────────────────────────────────────
  const nameCount = new Map();
  for (const e of entries) {
    if (!ACTIONABLE.has(e.role) || !e.name) continue;
    const k = `${e.role}|${e.name}`;
    nameCount.set(k, (nameCount.get(k) || 0) + 1);
  }
  for (const [k, n] of nameCount) {
    if (n >= 3) {
      const [role, name] = k.split("|");
      warn.push({
        id: "X4-duplicate-names",
        detail: `${ROLE_ZH[role] || role}「${name}」在同一视图出现 ${n} 次 —— 朗读稿里会连着念 ${n} 遍，无法区分`,
      });
    }
  }

  // ── X5 勾选状态没有暴露 ─────────────────────────────────────
  for (const e of entries) {
    if (CHECKABLE.has(e.role) && e.checked === undefined) {
      blocking.push({
        id: "X5-state-missing",
        role: e.role,
        detail: `${ROLE_ZH[e.role] || e.role}「${e.name}」没有暴露 checked 状态 —— 屏幕阅读器不会念「已选中/未选中」`,
      });
    }
  }

  // ── X6 Tab 顺序与视觉顺序 ────────────────────────────────────
  const tabs = domFacts.tabbables || [];
  for (let i = 1; i < tabs.length; i += 1) {
    if (tabs[i].top < tabs[i - 1].top - 24) {
      warn.push({
        id: "X6-focus-jump",
        detail: `Tab 顺序与视觉顺序相反：焦点从「${tabs[i - 1].label}」(top=${Math.round(
          tabs[i - 1].top,
        )}) 跳到「${tabs[i].label}」(top=${Math.round(tabs[i].top)})`,
      });
    }
  }

  // ── X7 同名地标 ─────────────────────────────────────────────
  const landmarks = entries.filter((e) =>
    ["navigation", "main", "region", "banner", "contentinfo", "form"].includes(e.role),
  );
  const byRole = new Map();
  for (const l of landmarks) byRole.set(l.role, [...(byRole.get(l.role) || []), l]);
  for (const [role, list] of byRole) {
    if (list.length > 1 && list.every((l) => !l.name)) {
      warn.push({
        id: "X7-unnamed-landmark",
        detail: `页面上有 ${list.length} 个「${ROLE_ZH[role] || role}」地标且都无名 —— 屏幕阅读器的地标列表里会出现 ${list.length} 个一样的条目`,
      });
    }
  }

  // ── X8 可访问名只来自 placeholder ─────────────────────────────
  // placeholder 当名字「能用但不稳」：它本来是视觉提示，把它当唯一的名，
  // 等于让「输入框叫什么」取决于设计稿上的一行灰字。补 aria-label 即可。
  for (const e of entries) {
    if (
      ACTIONABLE.has(e.role) &&
      e.name &&
      e.nameFrom.length === 1 &&
      e.nameFrom[0] === "placeholder"
    ) {
      warn.push({
        id: "X8-name-from-placeholder",
        detail: `${ROLE_ZH[e.role] || e.role}「${e.name}」的可访问名只来自 placeholder —— 建议补 aria-label 或用真实 <label>`,
      });
    }
  }

  return {
    blocking,
    warn,
    stats: {
      axNodes: nodes.length,
      scriptLines: entries.length,
      actionable: entries.filter((e) => ACTIONABLE.has(e.role)).length,
      named: entries.filter((e) => ACTIONABLE.has(e.role) && e.name).length,
      headings: headings.length,
      liveRegions: entries.filter((e) => e.live && e.live !== "off").length,
    },
  };
}

/**
 * 页面侧事实：哪些「状态容器」不在 live region 里、可 Tab 元素的位置。
 *
 * 状态容器按**页面声明**取，而不是猜 class：这三个地方是页面自己写状态文字用的，
 * 漏掉一个就等于放行一条「文字变了没人念」。
 */
async function collectDomFacts(page, statusSelectors) {
  return page.evaluate((sels) => {
    const isLive = (el) => {
      let n = el;
      while (n && n.nodeType === 1) {
        if (n.getAttribute && n.getAttribute("aria-live")) return n.getAttribute("aria-live");
        const role = n.getAttribute && n.getAttribute("role");
        if (role === "status" || role === "alert" || role === "log") return role;
        n = n.parentElement;
      }
      return null;
    };
    const statusContainers = [];
    for (const sel of sels) {
      for (const el of document.querySelectorAll(sel)) {
        const text = (el.textContent || "").replace(/\s+/g, " ").trim();
        statusContainers.push({ selector: sel, liveRaw: isLive(el), text });
      }
    }
    const tabbables = Array.from(
      document.querySelectorAll(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    )
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      })
      .map((el) => {
        const r = el.getBoundingClientRect();
        return {
          label: (el.getAttribute("aria-label") || el.textContent || el.tagName)
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 30),
          top: r.top,
          left: r.left,
        };
      });
    return { statusContainers, tabbables };
  }, statusSelectors);
}

/** 抓 AX 树。 */
async function axTree(page) {
  const client = await page.context().newCDPSession(page);
  try {
    await client.send("Accessibility.enable");
    const { nodes } = await client.send("Accessibility.getFullAXTree");
    return nodes;
  } finally {
    await client.detach().catch(() => {});
  }
}

/**
 * 每页声明：状态容器选择器 + 交互态准备。
 *
 * `statusSelectors` 里每一条都要能说清「这是谁写的状态文字」，不许为了凑数写通配。
 */
const PAGES = [
  {
    name: "popup.html",
    statusSelectors: [
      "#status", // 页脚状态栏：setStatus() 写这里
      "#multi-platform-status", // 多平台结果区
      "#studio-status", // Studio 产物区
    ],
  },
  {
    name: "settings.html",
    statusSelectors: [".status"],
  },
  {
    name: "pack-editor.html",
    statusSelectors: [".status-bar"],
    prep: async (p) => {
      const card = p.locator(".pack-card").first();
      if ((await card.count()) > 0) await card.click();
      await p.waitForTimeout(400);
    },
  },
  {
    name: "style-editor.html",
    // 本页没有状态栏，只有 2 秒后自动消失的 Toast —— 而 Toast 恰恰是最该
    // 进 live region 的东西：视觉用户看到它闪一下，盲用户什么都听不到。
    // （第一版这里写的是 `.status-bar`，本页根本没有这个元素 ⇒ 0 条检查 ⇒
    //   假绿。所以下面 auditPage 里加了「声明了就必须命中」的守卫。）
    statusSelectors: ["#toast"],
    prep: async (p) => {
      const card = p.locator(".style-card").first();
      if ((await card.count()) > 0) await card.click();
      await p.waitForTimeout(400);
    },
  },
];

async function auditPage(page, url, spec) {
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(800);
  if (spec.prep) await spec.prep(page);

  const nodes = await axTree(page);
  const domFacts = await collectDomFacts(page, spec.statusSelectors);

  // 「声明了就必须命中」—— 少了这一步，一个写错的选择器会静默变成 0 条检查，
  // 报告上写「拦截 0」而其实一条都没查（本项目反复踩过的假绿形态）。
  for (const sel of spec.statusSelectors) {
    const hit = domFacts.statusContainers.filter((c) => c.selector === sel).length;
    if (hit === 0) {
      throw new Error(
        `${spec.name} 声明的状态容器 "${sel}" 命中 0 个元素 —— ` +
          `状态播报检查会空转。要么选择器过期，要么本页确实没有状态区（那就删掉这条声明，别留着假装查过）。`,
      );
    }
  }

  const res = audit(nodes, domFacts);
  const { lines } = announce(nodes);

  // 抓不到节点就是假绿：一张只有 RootWebArea 的树不算审计过
  if (res.stats.axNodes < 10) {
    throw new Error(`${spec.name} 只拿到 ${res.stats.axNodes} 个 AX 节点 —— 审计会变成空转`);
  }

  return { page: spec.name, ...res, script: lines };
}

async function main() {
  const wantScript = process.argv.includes("--script");
  const wantJson = process.argv.includes("--json");

  assertCandidatesAllowed([]); // 一个站点都不开

  const context = await launchGuardedContext(
    chromium,
    PROFILE,
    {
      headless: false,
      viewport: { width: 420, height: 900 },
      ignoreDefaultArgs: ["--disable-extensions"],
      args: [
        "--enable-unsafe-extension-debugging",
        `--disable-extensions-except=${EXT_DIR}`,
        `--load-extension=${EXT_DIR}`,
        "--no-first-run",
        "--no-default-browser-check",
      ],
    },
    { purpose: "ax-tree-audit" },
  );

  try {
    const sw = context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker"));
    const extId = new URL(sw.url()).host;
    const chromeVersion = context.browser()?.version() ?? "unknown";
    const page = await context.newPage();

    const results = [];
    for (const spec of PAGES) {
      results.push(await auditPage(page, `chrome-extension://${extId}/${spec.name}`, spec));
    }

    // 交互态：选中一个 Pack 后的朗读稿与默认态不同（多了「已选中」与结果区）
    // 注意必须先 goto 回 popup 再定位 —— 上一轮结束时停在 style-editor，
    // 在那里找 `.pack-item` 必然是 0 个（第一次跑就是这么假红的）。
    await page.goto(`chrome-extension://${extId}/popup.html`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(800);
    const firstPack = page.locator(".pack-item").first();
    if ((await firstPack.count()) === 0) {
      throw new Error("popup 没有 .pack-item —— 交互态审计会变成空转，拒绝继续");
    }
    await firstPack.click();
    await page.waitForTimeout(400);
    const selected = await page.locator(".pack-item.selected").count();
    if (selected !== 1) {
      throw new Error(`期望恰好 1 个 .pack-item.selected，实际 ${selected} —— 交互态未生效`);
    }
    const nodes = await axTree(page);
    const domFacts = await collectDomFacts(page, PAGES[0].statusSelectors);
    const res = audit(nodes, domFacts);
    results.push({
      page: "popup.html（选中态）",
      ...res,
      script: announce(nodes).lines,
    });

    const totalBlocking = results.reduce((s, r) => s + r.blocking.length, 0);
    const totalWarn = results.reduce((s, r) => s + r.warn.length, 0);

    console.log(`ax-tree · Chrome ${chromeVersion}`);
    console.log("");
    for (const r of results) {
      console.log(
        `${r.page.padEnd(26)} AX ${String(r.stats.axNodes).padStart(4)} 条 · ` +
          `朗读稿 ${String(r.stats.scriptLines).padStart(3)} 行 · ` +
          `可操作 ${r.stats.named}/${r.stats.actionable} 有名 · ` +
          `播报区 ${r.stats.liveRegions} · ` +
          `拦截 ${r.blocking.length} · 提示 ${r.warn.length}`,
      );
    }
    console.log("");

    if (totalBlocking > 0) {
      console.log("拦截项：");
      for (const r of results) {
        for (const b of r.blocking) {
          console.log(`  [${r.page}] ${b.id} — ${b.detail}`);
        }
      }
      console.log("");
    }
    if (totalWarn > 0) {
      console.log("提示项：");
      for (const r of results) {
        for (const w of r.warn) {
          console.log(`  [${r.page}] ${w.id} — ${w.detail}`);
        }
      }
      console.log("");
    }

    if (wantScript) {
      for (const r of results) {
        console.log(`──── 朗读稿 · ${r.page} ────`);
        for (const line of r.script) console.log(line);
        console.log("");
      }
    }

    mkdirSync(resolve(OUT, ".."), { recursive: true });
    writeFileSync(
      OUT,
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          mode: GATE_MODE ? "ax-tree-gate" : "ax-tree-audit",
          gate: GATE_MODE,
          chromeVersion,
          note:
            "AX 树是屏幕阅读器消费的那棵树；朗读稿按线性顺序输出。" +
            "它不是扬声器输出 —— 语速、重音、停顿、转子交互都不在此覆盖范围。",
          totalBlocking,
          totalWarn,
          results,
        },
        null,
        2,
      ),
    );

    console.log(
      `结论：${totalBlocking === 0 ? "PASS" : "FAIL"}（拦截 ${totalBlocking} 条；另有提示 ${totalWarn} 条）`,
    );
    console.log("证据：", OUT);
    if (wantJson) console.log(JSON.stringify({ totalBlocking, totalWarn }, null, 2));

    if (totalBlocking > 0) process.exitCode = 1;
  } finally {
    await context.close().catch(() => {});
  }
}

if (isMain) {
  main().catch((e) => {
    console.error("AX 审计失败:", e);
    process.exitCode = 2;
  });
}
