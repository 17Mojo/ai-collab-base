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
 * 3. **朗读顺序与视觉顺序分叉**（X11，2026-11-27 补）。视觉读者从上往下看，
 *    听读的用户按 AX 树的线性序听。两者一旦不一致，「下面这段」在耳朵里会变成
 *    「上面那段的附注」。axe 不管这件事，X6 只覆盖可聚焦元素 —— 整页正文的
 *    错位没有任何一条既有门禁能看见。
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
import { stubStyleApi } from "./style-api-stub.mjs";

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

/** X9 用的两张表：原生可交互标签 / 交互型 role。别处不许再抄一份。 */
const X9_NATIVE = new Set([
  "a",
  "button",
  "input",
  "select",
  "textarea",
  "summary",
  "label",
  "details",
]);

const X9_INTERACTIVE_ROLES = new Set([
  "button",
  "link",
  "checkbox",
  "radio",
  "switch",
  "textbox",
  "combobox",
  "listbox",
  "option",
  "tab",
  "menuitem",
  "slider",
]);

/**
 * X9 的判定：**鼠标能点、键盘到不了**。
 *
 * 背景（N112）：`style-card` 曾经是 `div + click`，tabIndex=-1、无 role、
 * 卡内也没有可聚焦元素 ⇒ Tab 走完整页都落不到卡上。axe 没有这类规则
 * （那是 eslint-plugin-jsx-a11y 的 `click-events-have-key-events`，
 * 本项目是原生 JS，没接），AX 树里它也只是一层 generic 容器，同样不违反任何一条。
 *
 * 七条同时成立才算缺陷：
 *   1. 确实绑了 click 监听（`hasClickListener`，由 CDP 的
 *      `DOMDebugger.getEventListeners` 给出 —— DOM 里读不到监听器）
 *   2. 不是 aria-hidden 的装饰层
 *   3. 不是 html/body（事件委托根）
 *   4. 不是原生可交互标签（`a` 必须带 href 才算）
 *   5. 没有交互型 role
 *   6. 自己不可聚焦（tabIndex < 0）
 *   7. 内部没有可聚焦后代（作者没给键盘留别的入口）
 *   8. **光标是手型** —— 只有「视觉上宣称可点」才算缺陷
 *
 * 第 8 条是防误报的关键：`#pack-output-fields`、`#stepsList` 这类容器也绑了
 * click（事件委托），但它们不改 cursor、也不承诺「这是一个可点的东西」。
 * 少了这条，X9 一上线就报 2 条假阳性（实测过）。
 *
 * @param {object} f
 * @param {boolean} f.hasClickListener
 * @param {string}  f.tag
 * @param {string?} f.role
 * @param {number}  f.tabIndex
 * @param {boolean} f.hasFocusableDescendant
 * @param {string}  f.cursor
 * @param {boolean} f.hasHref
 * @param {string?} f.ariaHidden
 * @returns {boolean}
 */
export function missingKeyboardPath(f) {
  if (!f.hasClickListener) return false;
  if (f.ariaHidden === "true") return false;
  const tag = String(f.tag || "").toLowerCase();
  if (tag === "html" || tag === "body") return false;
  const native = X9_NATIVE.has(tag) && (tag !== "a" || Boolean(f.hasHref));
  if (native) return false;
  if (f.role && X9_INTERACTIVE_ROLES.has(f.role)) return false;
  if (Number(f.tabIndex) >= 0) return false;
  if (f.hasFocusableDescendant) return false;
  if (f.cursor !== "pointer") return false;
  return true;
}

/**
 * 页面侧采集「可能缺键盘路径」的候选 —— **判据的最后一个条件除外**。
 *
 * 这里只做「predicate 去掉 hasClickListener 那一条」的预筛，所以**不会过度过滤**：
 * 预筛留下的每一个都可能成立，剩下的由 Node 侧 `missingKeyboardPath()` 定夺。
 * 为什么不全量交上去：每个候选都要一次 CDP 调用去读监听器，全量要上千次。
 */
const X9_COLLECT = `(() => {
  const NATIVE = ${JSON.stringify([...X9_NATIVE])};
  const ROLES = ${JSON.stringify([...X9_INTERACTIVE_ROLES])};
  return Array.from(document.querySelectorAll("*")).filter((el) => {
    const tag = el.tagName.toLowerCase();
    if (tag === "html" || tag === "body") return false;
    if (el.getAttribute("aria-hidden") === "true") return false;
    if (NATIVE.includes(tag) && (tag !== "a" || el.hasAttribute("href"))) return false;
    const role = el.getAttribute("role");
    if (role && ROLES.includes(role)) return false;
    if (el.tabIndex >= 0) return false;
    if (el.querySelector('a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])')) return false;
    if (getComputedStyle(el).cursor !== "pointer") return false;
    return true;
  });
})()`;

/**
 * 用 CDP 找出「有点击处理但键盘不可达」的元素。
 *
 * 为什么必须走 CDP：**DOM 里读不到监听器**。给元素挂一个 click 和什么都不挂，
 * 在 `outerHTML` 里长得一模一样。
 */
async function findClickableWithoutKeyboard(page) {
  const client = await page.context().newCDPSession(page);
  try {
    await client.send("Runtime.enable");
    const arr = await client.send("Runtime.evaluate", {
      expression: X9_COLLECT,
      objectGroup: "x9",
    });
    const arrId = arr.result.objectId;
    if (!arrId) return [];

    // 同一数组对象上取描述 ⇒ 顺序天然对齐（踩过一次坑：两次 evaluate 用 index
    // 对齐，期间 DOM 重排导致报出来的是「空 div」）。
    const desc = await client.send("Runtime.callFunctionOn", {
      objectId: arrId,
      functionDeclaration: `function () {
        return this.map((el) => ({
          tag: el.tagName.toLowerCase(),
          role: el.getAttribute("role"),
          tabIndex: el.tabIndex,
          cursor: getComputedStyle(el).cursor,
          hasHref: el.hasAttribute("href"),
          ariaHidden: el.getAttribute("aria-hidden"),
          class: String(el.className || "").slice(0, 34),
          text: (el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 24),
        }));
      }`,
      returnByValue: true,
    });
    const facts = desc.result.value;

    const props = await client.send("Runtime.getProperties", {
      objectId: arrId,
      ownProperties: true,
    });
    const handles = new Map();
    for (const p of props.result) {
      const i = Number(p.name);
      if (Number.isInteger(i) && p.value?.objectId) handles.set(i, p.value.objectId);
    }

    const out = [];
    for (const [i, objectId] of handles) {
      const { listeners } = await client.send("DOMDebugger.getEventListeners", {
        objectId,
        depth: 0,
        pierce: false,
      });
      const hasClickListener = listeners.some((l) => l.type === "click");
      const f = facts[i];
      // 预筛已经保证了除 hasClickListener 以外的所有条件，这里补上最后一条
      if (f && missingKeyboardPath({ ...f, hasClickListener, hasFocusableDescendant: false })) {
        out.push({
          id: "X9-click-no-keyboard",
          detail:
            `<${f.tag}> class="${f.class}" 绑了 click 且光标是手型，但不可聚焦、` +
            `无交互 role、内部也没有可聚焦元素 —— 鼠标能点、键盘到不了（文本「${f.text}」）`,
        });
      }
    }
    return out;
  } finally {
    await client.send("Runtime.releaseObjectGroup", { objectGroup: "x9" }).catch(() => {});
    await client.detach().catch(() => {});
  }
}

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

/**
 * 三态属性归一：CDP 的 `checked` 是 **tristate**，值是**字符串**
 * `"true"` / `"false"` / `"mixed"` —— 不是布尔。
 *
 * 这条是实测出来的：radio-probe 打印的真实节点是 `"checked": "true"`。
 * 不归一的话 `checked === true` 对字符串永远为假，朗读稿里那句「已选中」
 * **在真实页面上一次都没念出来过**；而手写夹具用布尔值，单测全绿 ——
 * 「尺子在自己的世界里是对的」。2026-11-24 修。
 */
export function triState(value) {
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  if (value === "mixed") return "mixed";
  return undefined;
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
        const checked = triState(prop(node, "checked"));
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
          // 屏幕坐标要另外问 CDP（AX 树本身不带几何信息）。
          // 先把这个 id 带出来，auditPage 里再统一补 rect。
          backendId: node.backendDOMNodeId,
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

  // ── X10 选中态在名字里说两遍 ─────────────────────────────────
  // 典型来源是 CSS 生成内容：`.pack-name::after { content: " · 已选" }`。
  // 生成内容**会参与无障碍名字计算**（实测：改名前后 radio 名字从
  // "知识问答 · 已选 多平台…" 变成 "知识问答 多平台…"，截图 SHA-256 不变）。
  // 在此之前没有 radio，名字是唯一的选中信号，那段 `::after` 是必要补偿；
  // 有了原生 checked 之后它变成冗余 —— AT 会念「… 已选 … 单选按钮 已选中」。
  //
  // 只查「自身已暴露 checked 状态」的元素：没有原生状态可担的元素
  // （比如普通 div 卡片）在名字里写「已选」是唯一表达，不算重复。
  const STATE_WORD =
    /(?:^|[\s·•|,，、])(?:已选中|已选|已勾选|已开启|已关闭|未选)(?:$|[\s·•|,，、])/;
  for (const e of entries) {
    if (e.checked !== true && e.checked !== false) continue;
    if (!e.name || !STATE_WORD.test(e.name)) continue;
    warn.push({
      id: "X10-state-in-name",
      detail: `${ROLE_ZH[e.role] || e.role}「${e.name}」把选中状态写进了可访问名，而它同时暴露 checked=${e.checked} —— 屏幕阅读器会把同一件事念两遍（视觉徽标改成 aria-hidden 的 span 即可）`,
    });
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
 * 哪些条目参与「内容顺序」的比较。
 *
 * 排除项的两条理由都来自实测，见 orderFindings 里的说明：
 * 控件（位置由布局决定，按惯例读在内容之后）、播报区（念的时机由变化决定）。
 *
 * 单独抽出来是为了让**计数**和**判定**用同一个口径 —— 否则报告上写
 * 「序查 27 条」，实际参与比较的是其中 20 条，数字与结论对不上。
 */
export function orderComparable(e) {
  if (!e || !e.rect) return false;
  if (ACTIONABLE.has(e.role) || CHECKABLE.has(e.role)) return false;
  if (e.live && e.live !== "off") return false;
  return true;
}

/**
 * X11：朗读顺序与视觉顺序是否一致。
 *
 * ## 为什么这条必须单独存在（X6 兜不住）
 *
 * X6 比的是「**可 Tab 元素**的 DOM 顺序 vs top」。两个盲区：
 *
 * 1. 只覆盖可聚焦元素。页面上大量内容是不可聚焦的 —— 标题、说明文字、
 *    字段旁边的提示、结果区的输出。屏幕阅读器**照样逐个念**，它们同样会
 *    出现「视觉在上面、念在最后」的错位，X6 一条都看不见。
 * 2. 基准是 DOM 顺序，不是朗读顺序。朗读顺序是 AX 树的深度优先序，
 *    `aria-hidden` / `display:none` / 被折叠（`aria-owns`）都会改变它。
 *    拿 DOM 顺序当基准，等于假设「AX 树就是 DOM 树」——这个假设在
 *    有 ARIA 的页面上不成立。
 *
 * ## 判据
 *
 * 按朗读顺序逐条走，维护「已经念到过的最大 top」当基线（记作 floor）。
 * 若某条目的 top 比 floor 小了超过 TOL，说明朗读在视觉上**往回跳**了：
 * 用户眼睛看到的是往下走，耳朵听到的是又回到上面去念。
 *
 * 基线用「已念到过的最大 top」，而不是「上一条的 top」。差别在回跳之后：
 * 按「上一条」比，跳回上面之后基线也降到了上面，往下的每一条都被当正常 ——
 * 一处错位会让它后面那一整段内容全部失去比较基准；按「历史最大」比，
 * 那一整段都会被标红（实测：阳性对照注入一处错位，报了 18 条）。
 *
 * 所以两种极端都不要：**报完一条就把基线降到落点**。一处错位一条报告，
 * 之后的内容按新的落点继续往下比 —— 除非它又往上跳。
 *
 * ## 已知的、被容忍的形态（不报）
 *
 * - **同一行左右并排**：只比 top 不比 left，右栏元素 top 不小于左栏 ⇒ 不报。
 *   单列 / 行式布局里这是对的。真正多列（两栏正文）的「先左列后右列」是
 *   屏幕阅读器的常规读法，本判据不会把它判成缺陷 —— 因为右列 top 更大。
 * - **固定/绝对定位的浮层**：只要它 DOM 顺序与视觉位置同向就不报。
 *
 * @param {{rect?: {top:number}, role: string, name: string, line: string}[]} entries
 *   按朗读顺序排列的条目（来自 announce），rect 由 attachRects 补上
 * @param {{tol?: number}} [opts]
 * @returns {{id: string, detail: string}[]}
 */
export function orderFindings(entries, opts = {}) {
  const TOL = opts.tol ?? 24;
  const out = [];
  let floor = Number.NEGATIVE_INFINITY;
  let floorEntry = null;

  for (const e of entries) {
    if (!e.rect) continue; // 没有盒子的节点（纯结构容器）不参与
    // 控件与播报区不参与「内容顺序」的比较 —— 这两个排除都是实测逼出来的：
    //
    // ① 控件：卡片布局是 [勾选][标题][描述][徽标][删除][编辑]（DOM 序），
    //    而「删除/编辑」在视觉上贴卡片右侧、top 比下面的徽标高 40px 左右。
    //    朗读「标题→描述→徽标→删除→编辑」是**内容先于操作**的常规读法，
    //    屏幕上它却在上方 ⇒ 用 top 单调性判控件，必然误报。控件的顺序由
    //    X6（Tab 顺序）负责，那是它该管的事。
    // ② 播报区（role=status / aria-live）：内容什么时候被念取决于**变化时机**，
    //    不取决于文档顺序。style-editor 的 toast 固定定位在页首、DOM 序最后，
    //    判它「往回跳」是把两套机制混为一谈。
    if (!orderComparable(e)) continue;
    const top = e.rect.top;
    if (top < floor - TOL) {
      out.push({
        id: "X11-reading-order-jump",
        detail:
          `朗读顺序在视觉上往回跳：读到这里是「${labelOf(e)}」(top=${Math.round(top)})，` +
          `而前面已经念到过「${labelOf(floorEntry)}」(top=${Math.round(floor)}) —— ` +
          `眼睛往下走、耳朵往回去，屏幕阅读器用户会把下面的内容当成上面的附加说明`,
      });
    }
    if (top < floor - TOL) {
      // 报过之后把基线降到落点：否则一处错位会把后面整段都连坐（见上方说明）
      floor = top;
      floorEntry = e;
    } else if (top > floor) {
      floor = top;
      floorEntry = e;
    }
  }
  return out;
}

/**
 * 跑一次 X11：补坐标 → 核覆盖率 → 判序。
 *
 * 覆盖率守卫是这条判据的命门：`DOM.getBoxModel` 拿不到盒子时条目会被跳过，
 * 若一条都没拿到，`orderFindings` 会「检查了 0 条 ⇒ 0 违例」，报告上写 PASS
 * 而其实一条都没看。所以低于 50% 直接抛错 —— 拒绝出报告比出假报告强。
 *
 * （第一版只在 auditPage 里接了这条，popup 的「选中态」那一轮**没接**，
 *   于是它的 `序查` 是 0、X11 静默不跑。同一个漏洞在报告里显形为
 *   `序查 0 / 跳 0` 却仍算 PASS —— 所以抽成函数，两处都必须过它。）
 */
async function orderCheck(page, nodes, label) {
  const { entries } = announce(nodes);
  await attachRects(page, entries);
  const withRect = entries.filter((e) => e.rect).length;
  const coverage = entries.length === 0 ? 0 : withRect / entries.length;
  if (coverage < 0.5) {
    throw new Error(
      `${label} 的朗读条目只有 ${withRect}/${entries.length} 拿到屏幕坐标（${(
        coverage * 100
      ).toFixed(0)}%）—— X11 会空转，拒绝出报告`,
    );
  }
  return {
    findings: orderFindings(entries),
    withRect,
    compared: entries.filter(orderComparable).length,
    entries,
  };
}

function labelOf(e) {
  const name = (e.name || "").slice(0, 24) || "（无名）";
  return `${ROLE_ZH[e.role] || e.role}「${name}」`;
}

/**
 * 给条目补屏幕坐标。
 *
 * AX 树只描述结构与名字，**不带几何信息**；要判「念的顺序和看的顺序是否一致」
 * 必须再问一次 DOM。`DOM.getBoxModel` 需要 `backendNodeId`（announce 已带出）。
 *
 * 拿不到盒子的节点（未渲染、纯结构容器、跨进程 iframe）会被跳过 —— 所以
 * 调用方必须核对覆盖率，否则整条判据会因为「一条 rect 都没有」而恒绿。
 */
async function attachRects(page, entries) {
  const client = await page.context().newCDPSession(page);
  try {
    await client.send("DOM.enable");
    for (const e of entries) {
      if (!e.backendId) continue;
      try {
        const { model } = await client.send("DOM.getBoxModel", { backendNodeId: e.backendId });
        const q = model.border; // [x1,y1, x2,y2, x3,y3, x4,y4]
        const xs = [q[0], q[2], q[4], q[6]];
        const ys = [q[1], q[3], q[5], q[7]];
        e.rect = {
          top: Math.min(...ys),
          left: Math.min(...xs),
          width: Math.max(...xs) - Math.min(...xs),
          height: Math.max(...ys) - Math.min(...ys),
        };
      } catch {
        // 没有布局盒子：跳过，由调用方的覆盖率守卫兜底
      }
    }
  } finally {
    await client.detach().catch(() => {});
  }
  return entries;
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
  // X9：AX 树查不出「div 绑了 click 但键盘到不了」，得直接问 DOM/CDP
  res.blocking.push(...(await findClickableWithoutKeyboard(page)));
  const { lines } = announce(nodes);

  // X11：朗读顺序 vs 视觉顺序。AX 树不带几何信息，得再问一次 DOM。
  const order = await orderCheck(page, nodes, spec.name);
  res.blocking.push(...order.findings);
  res.stats.orderChecked = order.withRect;
  res.stats.orderCompared = order.compared;
  res.stats.orderJumps = order.findings.length;

  // 抓不到节点就是假绿：一张只有 RootWebArea 的树不算审计过
  if (res.stats.axNodes < 10) {
    throw new Error(`${spec.name} 只拿到 ${res.stats.axNodes} 个 AX 节点 —— 审计会变成空转`);
  }

  return { page: spec.name, ...res, script: lines };
}

/**
 * X11 的阳性对照：注入一条「DOM 靠前、视觉靠后」的错位，看判据抓不抓得到。
 *
 * ## 为什么必须有这一步（与 tab-order 的 N222 同一个教训）
 *
 * 「朗读顺序 0 违例」在判据坏掉时同样成立。一个永远返回 `[]` 的判据和一份
 * 真的没有问题的页面，输出一模一样。所以要**主动造一个必须被抓到的错位**：
 * 把页头的「⚙ 设置」按钮绝对定位到 top=600 —— 它在 DOM/AX 序里仍是第一个，
 * 朗读会先念它、再念 top≈40 的「↻ 刷新」，于是「600 → 40」是一次明显的往回跳。
 *
 * 抓不到 ⇒ 退出码 2（审计坏了），不是「页面通过」。
 */
async function orderSelfTest(page, url) {
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(800);
  await page.evaluate(() => {
    // 注入的是**内容**（段落），不是控件：判据本身排除了控件（理由见
    // orderFindings），拿按钮做阳性对照会测不到东西 —— 第一版就是这么写的，
    // 结果「注入的错位没被抓到」，差点被我误判成判据坏了。
    const p = document.createElement("p");
    p.textContent = "（阳性对照）这段文字 DOM 在最前、视觉在最下";
    p.style.cssText = "position:absolute;top:600px;left:10px;margin:0;";
    document.body.insertBefore(p, document.body.firstChild);
  });
  await page.waitForTimeout(200);
  const nodes = await axTree(page);
  const { entries } = announce(nodes);
  await attachRects(page, entries);
  return orderFindings(entries);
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

    // style-editor 要外部后端（详见 style-api-stub.mjs）。不装桩时页面只有
    // 「无法连接后端服务」空态 ⇒ 这一页的无障碍审计**只覆盖了空态**，
    // 而报告上写着「style-editor 通过」——最坏的一种假绿（2026-11-25 实测）。
    await stubStyleApi(page);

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
    res.blocking.push(...(await findClickableWithoutKeyboard(page)));
    const selectedOrder = await orderCheck(page, nodes, "popup.html（选中态）");
    res.blocking.push(...selectedOrder.findings);
    res.stats.orderChecked = selectedOrder.withRect;
    res.stats.orderCompared = selectedOrder.compared;
    res.stats.orderJumps = selectedOrder.findings.length;
    results.push({
      page: "popup.html（选中态）",
      ...res,
      script: announce(nodes).lines,
    });

    // ── X11 阳性对照：证明「朗读顺序」这条判据有检测能力 ──
    const controlFindings = await orderSelfTest(
      page,
      `chrome-extension://${extId}/popup.html`,
    );
    const orderSelfTestPassed = controlFindings.length > 0;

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
          `序查 ${String(r.stats.orderCompared ?? 0).padStart(3)}/${String(
            r.stats.orderChecked ?? 0,
          ).padStart(3)} / 跳 ${r.stats.orderJumps ?? 0} · ` +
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
          orderSelfTest: {
            passed: orderSelfTestPassed,
            injected: "popup 注入一个绝对定位到 top=600 的段落（DOM/AX 序在最前、视觉在最下）",
            findings: controlFindings.map((f) => f.detail),
          },
          results,
        },
        null,
        2,
      ),
    );

    console.log(
      orderSelfTestPassed
        ? `[阳性对照] ✅ 注入的「DOM 靠前 / 视觉靠后」错位被抓到 ${controlFindings.length} 条 —— X11 有检测能力`
        : "[阳性对照] ❌ 注入的错位没被抓到 —— 这不是「页面没问题」，是**判据坏了**，0 违例不可信",
    );
    console.log("");
    console.log(
      `结论：${totalBlocking === 0 ? "PASS" : "FAIL"}（拦截 ${totalBlocking} 条；另有提示 ${totalWarn} 条）`,
    );
    console.log("证据：", OUT);
    if (wantJson) console.log(JSON.stringify({ totalBlocking, totalWarn }, null, 2));

    // 2 = 审计本身坏了（与 tab-order 探针同一约定）；1 = 页面有拦截项
    if (!orderSelfTestPassed) process.exitCode = 2;
    else if (totalBlocking > 0) process.exitCode = 1;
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
