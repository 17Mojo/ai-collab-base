/**
 * 四页的**键盘 Tab 全序**真机探针
 *
 * ## 要回答的问题
 *
 * 「只拿键盘的人，能不能走到这个页面上的每一个控件？走的顺序和看到的顺序一致吗？」
 *
 * 覆盖范围（2026-11-27 补齐）：popup（默认 / 多平台展开 / Studio 展开）、
 * settings（默认）、pack-editor（列表 / 新建 / 编辑已有）、style-editor（列表 /
 * 新建 / 编辑自定义）。此前只进两个**编辑器**，popup 与 settings 从来没被量过 ——
 * 而它们恰恰是控件最多的两页。
 *
 * 这件事别的门禁兜不住：
 * - `gate:pack-select`（`popup-keyboard-probe.mjs`）只验 popup 里 radio 组「一组一个停靠点」，
 *   不验整页顺序；
 * - `gate:a11y`（axe）扫的是**静态**可访问性属性，它不模拟按键 ——
 *   「控件被 `tabindex="-1"` 关掉了」「焦点掉进一个出不来的循环」「两个控件顺序反了」
 *   这三件事 axe 一件都报不出来；
 * - jsdom 根本不实现焦点导航，`press('Tab')` 在 jsdom 里是空操作，单测层面永远测不到。
 *
 * ## 判据：四条，都要求「有明确的负面证据」才判违例
 *
 * | 判据 | 违例含义 |
 * |---|---|
 * | `positive-tabindex` | 有人在 DOM 里写了 `tabindex="1"` 之类 —— 它会**盖掉**整页的 DOM 顺序，且随数字大小乱序 |
 * | `unreachable` | 控件可见、可聚焦，但按遍一圈 Tab 都到不了 —— 键盘用户用不了它 |
 * | `nameless` | 焦点停上去了，但没有任何可读名字（无文本、无 aria-label、无关联 label、无 title）—— 屏幕阅读器会念「按钮」 |
 * | `order-drift` | 实际 Tab 顺序与 DOM 顺序不一致（排除焦点陷阱的那次回绕）—— 视觉顺序与键盘顺序分叉 |
 *
 * 「焦点陷阱」单独判：一圈走完后必须能回到第一个控件；回不去就是出不来。
 *
 * ## 为什么不用 `page.keyboard.press('Tab')` 就够了
 *
 * 因为**读结果**才是难点。`document.activeElement` 拿到的是元素，不是「用户看到的东西」：
 * 必须自己算可读名字（`aria-labelledby` → `aria-label` → 关联 `<label>` → `placeholder`
 * → 文本 → `title`），否则「无名控件」这条判据永远查不出来。算法写在页面里（`page.evaluate`），
 * 因为它要 `getComputedStyle` 与 `getBoundingClientRect` —— 这两样在 Node 侧不存在。
 *
 * ## 与 `order-drift` 为什么能当硬判据
 *
 * DOM 顺序 = 视觉顺序，是这个仓自己定的规矩（`pack-editor.html` 里给「删除/编辑」换序时
 * 明确写过「别用 CSS `order` 反转：那会让 Tab 顺序与视觉顺序相反」）。
 * 所以顺序漂移不是「风格偏好」，而是**已经写进代码注释的约定被破坏**。
 *
 * ## 安全边界
 *
 * 1. 只开 `chrome-extension://` 页面，**不打开任何 AI 站点**；
 * 2. 临时 profile（`/tmp`，跑完删）—— 金档是共享登录态资产，不碰；
 * 3. 不给 `dist/` 之外的任何东西写盘（证据写到 `collaboration/results/.../evidence/`）。
 *
 * 用法：
 *   node build.js && node tests/real-machine/editor-tab-order.mjs          # 取证
 *   node tests/real-machine/editor-tab-order.mjs --gate                  # 门禁（有违例则退出码 1）
 *
 * 退出码：0 = 无违例；1 = 有违例；2 = 探针自身跑不起来（dist 不存在等）。
 */

import { mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright";

import { launchGuardedContext } from "./profile-lock.mjs";
import { assertCandidatesAllowed } from "./platform-freeze.mjs";
import { stubStyleApiOn } from "./style-api-stub.mjs";

const EXT = new URL("../../dist/", import.meta.url).pathname;
const PROFILE = "/tmp/ai-collab-tab-order-profile";
const GATE_MODE = process.argv.includes("--gate");
/**
 * 证据落点：**门禁与取证必须分开**。
 *
 * 门禁模式写 `chrome-extension/.runtime/`（gitignored）—— 门禁是天天跑的东西，
 * 让它去改写版本库里被跟踪的证据 JSON，diff 噪音会大到没人愿意跑（`gate-chain.test.mjs`
 * 把这条做成了通用规则：凡 `gate:*` 必带 `--gate` 且脚本里要出现 `.runtime/`）。
 * 取证模式才写 `collaboration/results/.../evidence/`，那是要留档给人读的。
 */
const OUT = GATE_MODE
  ? new URL("../../.runtime/editor-tab-order-gate.json", import.meta.url)
  : new URL(
      "../../../collaboration/results/real-machine-runs/evidence/editor-tab-order-audit.json",
      import.meta.url,
    );

/**
 * 一次走查要覆盖的页面状态。
 *
 * 为什么按状态分：表单出现在「点新建 / 点编辑」之后，静态 HTML 里只有一个空壳
 * ——只测初始态等于测了个空页面。
 */
const STATES = [
  /*
   * ── popup / settings：本轮补上的两个页面（2026-11-27） ─────────────
   *
   * 这个探针原本只进两个**编辑器**，于是四页里有两页从来没被键盘顺序量过 ——
   * 而它们恰恰是控件最多的两页（settings 有保存栏 + Pack 管理 + 风格入口 +
   * 高级能力三张卡；popup 有平台多选 + 产物多选 + 风格下拉 + 执行按钮）。
   *
   * 为什么这件事 axe 兜不住：axe 扫的是**静态属性**，它不模拟按键。
   * 「控件被 tabindex=-1 关掉」「两个按钮顺序反了」这两类它都报不出来。
   * 而 `gate:pack-select`（popup-keyboard-probe）只验 radio 组「一组一个停靠点」，
   * 不验整页顺序 —— 覆盖面窄得多。
   */
  { page: "popup", name: "默认", reach: async () => {} },
  {
    // 展开态才是 popup 的主内容：默认态只有 6 个停靠点（3 个按钮 + 1 个 Pack 单选
    // + 2 个折叠开关），平台多选与产物多选全在折叠区里。只测默认态等于测了个目录。
    page: "popup",
    name: "多平台展开",
    reach: async (p) => {
      await p.locator("#multi-platform-toggle").click();
      await p.waitForTimeout(250);
    },
  },
  {
    page: "popup",
    name: "Studio 展开",
    reach: async (p) => {
      await p.locator("#studio-toggle").click();
      await p.waitForTimeout(250);
    },
  },
  { page: "settings", name: "默认", reach: async () => {} },
  { page: "pack-editor", name: "列表", reach: async () => {} },
  {
    page: "pack-editor",
    name: "新建",
    reach: async (p) => {
      await p.locator("#newPackBtn").click();
      await p.waitForTimeout(200);
    },
  },
  {
    page: "pack-editor",
    name: "编辑已有",
    reach: async (p) => {
      await p.locator(".pack-card .edit-btn").first().click();
      await p.waitForTimeout(300);
    },
  },
  { page: "style-editor", name: "列表", reach: async () => {} },
  {
    page: "style-editor",
    name: "新建",
    reach: async (p) => {
      await p.locator("#createBtn, .btn-new, button:has-text('创建新风格')").first().click();
      await p.waitForTimeout(300);
    },
  },
  {
    page: "style-editor",
    name: "编辑自定义",
    reach: async (p) => {
      await p.locator('.style-card[data-name="warm"] .style-card-open').click();
      await p.waitForTimeout(300);
    },
  },
  /*
   * ── 阳性对照 ──────────────────────────────────────────────────────
   *
   * 「0 违例」在探针自己坏掉的时候同样成立 —— 一个永远返回 `[]` 的判据
   * 和一份真的没有问题的页面，输出一模一样。所以每轮都要**注入三条已知故障**，
   * 确认它们被抓到；抓不到就是探针坏了，退出码 2（探针故障），不是「页面通过」。
   *
   * 四条分别打在四条不同判据上，因为它们各自依赖不同的机器：
   *   ① tabindex="3"          → 正数 tabindex（依赖读属性）
   *   ② 清空文本 + 去掉 title → 无名控件（依赖自己算可读名字）
   *   ③ 绝对定位挪到页首     → 视觉顺序漂移（依赖读位置）
   *   ④ 注入一个「聚焦前后一模一样」的按钮 → 焦点不可见（依赖比对样式指纹）
   *
   * 第 ③ 条尤其重要：它证明 `order-drift` 不是拿 DOM 顺序自证恒真。
   * 第 ④ 条同理：三层指纹只要在某一层「总会变一点」，这条判据就永远是绿的，
   * 看起来像「页面焦点样式很好」，实际是尺子坏了。所以必须有一个确实不变的样本。
   */
  {
    page: "pack-editor",
    name: "(阳性对照)注入四条已知故障",
    selfTest: true,
    expectRules: ["positive-tabindex", "nameless", "order-drift", "no-focus-indicator"],
    reach: async (p) => {
      await p.evaluate(() => {
        // ① 正数 tabindex：会盖掉整页 DOM 顺序
        document.getElementById("exportAllBtn")?.setAttribute("tabindex", "3");

        // ② 无名控件：清掉文本、title、aria-label
        const b = document.getElementById("exportSelectedBtn");
        if (b) {
          b.textContent = "";
          b.removeAttribute("title");
          b.removeAttribute("aria-label");
        }

        // ③ 视觉顺序漂移：把「导入 Pack」物理挪到页面最上方
        const c = document.getElementById("importBtn");
        if (c) {
          c.style.position = "absolute";
          c.style.top = "0px";
          c.style.left = "0px";
        }

        // ④ 焦点不可见：注入一个把「所有可能表示焦点的样式位」全钉死的按钮
        //
        // 钉死的六项正好覆盖 styleFingerprint 会看的那几类：outline / box-shadow /
        // 边框色 / 背景色 / 文字色 / 下划线。父级是 body（不会 :focus-within 变色），
        // 所以这三层在聚焦前后必须完全一致 —— 若判据有检测能力，它必须先抓到这里。
        const st = document.createElement("style");
        st.textContent = [
          ".selftest-nofocus,",
          ".selftest-nofocus:focus,",
          ".selftest-nofocus:focus-visible {",
          "  outline: none !important;",
          "  box-shadow: none !important;",
          "  border: 1px solid #999 !important;",
          "  background: #eee !important;",
          "  color: #333 !important;",
          "  text-decoration: none !important;",
          "  font: inherit !important;",
          "  padding: 4px 8px !important;",
          "  margin: 8px !important;",
          "}",
        ].join("\n");
        document.head.appendChild(st);
        const nf = document.createElement("button");
        nf.className = "selftest-nofocus";
        nf.textContent = "无焦点指示对照";
        document.body.appendChild(nf);
      });
      await p.waitForTimeout(150);
    },
  },
];

/**
 * 页面侧的公共工具源码 —— **必须以字符串形态注入**。
 *
 * ## 为什么不能写成普通函数（2026-11-25 首跑踩到）
 *
 * `page.evaluate(fn)` 只序列化**那个函数的源码**再丢进页面里执行。
 * 它在 Node 侧能看见的闭包变量、同文件里定义的其它常量，到页面里**一律不存在**。
 * 第一版把 `describe()` 抽成模块级常量共享，页面里立刻 `ReferenceError: DESCRIBE_SRC is not defined`。
 *
 * 所以：共享部分只能拼进同一段源码字符串。代价是它读起来像字符串模板，
 * 换来的是「Node 侧与页面侧只有一份实现」——抽不出来就复制两份的话，
 * 一处改了另一处不改，会出现「探针绿、页面坏」的静默分叉。
 */
const PAGE_HELPERS = `
  /** 可读名字：顺序照屏幕阅读器的取值习惯 */
  function accessibleName(el) {
    const norm = (s) => String(s || "").replace(/\\s+/g, " ").trim();

    const lb = el.getAttribute("aria-labelledby");
    if (lb) {
      const t = lb.split(/\\s+/)
        .map((id) => el.ownerDocument.getElementById(id)?.textContent || "")
        .join(" ");
      if (norm(t)) return norm(t);
    }
    const label = el.getAttribute("aria-label");
    if (norm(label)) return norm(label);

    if (el.id) {
      const forLabel = el.ownerDocument.querySelector('label[for="' + CSS.escape(el.id) + '"]');
      if (forLabel && norm(forLabel.textContent)) return norm(forLabel.textContent);
    }
    const wrapping = el.closest("label");
    if (wrapping && norm(wrapping.textContent)) return norm(wrapping.textContent);

    const ph = el.getAttribute("placeholder");
    if (norm(ph)) return norm(ph);

    const text = norm(el.textContent);
    if (text) return text;

    const title = el.getAttribute("title");
    if (norm(title)) return norm(title);

    if (el.tagName === "SELECT" && el.selectedOptions && el.selectedOptions[0]) {
      const t = norm(el.selectedOptions[0].textContent);
      if (t) return t;
    }
    return "";
  }

  /**
   * 元素键 = 身份 + 判别位 + 名字前缀。
   *
   * 只用 tag#id.class 的话，style-editor 的两张卡都是 button.style-card-open
   * —— 同一个键。第二张卡会被当成「同一个控件」而算漏，看起来像「不可达」。
   */
  function describe(el) {
    const cls = String(el.className || "").split(/\\s+/).filter(Boolean).slice(0, 2).join(".");
    const idPart = el.id ? "#" + el.id : "";
    const ds = el.dataset || {};
    const disc = ds.name || ds.field || ds.testid
      || (ds.step !== undefined ? "s" + ds.step + "b" + (ds.branch === undefined ? "" : ds.branch) : "")
      || "";
    const tag = el.tagName.toLowerCase();
    const name = accessibleName(el);
    // 位置量的是「用户看到的那个东西」的位置 —— 对视觉隐藏控件取它的代理元素
    const box = measure(el);
    return {
      key: tag + idPart + (cls ? "." + cls : "") + "|" + disc + "|" + name.slice(0, 24),
      name,
      tag,
      // 位置量的是「视觉顺序」：判据 ④ 要用它，不能只跟 DOM 顺序比（那等于没比）
      rect: { x: Math.round(box.left + window.scrollX), y: Math.round(box.top + window.scrollY) },
    };
  }

  /** 一个元素在屏幕上真的占地方、且不是靠 opacity 隐藏的 */
  function visibleBox(node) {
    if (!node || !node.getBoundingClientRect) return null;
    const r = node.getBoundingClientRect();
    const cs = getComputedStyle(node);
    if (cs.display === "none" || cs.visibility === "hidden") return null;
    if (Number(cs.opacity) === 0) return null;
    if (r.width <= 0 || r.height <= 0) return null;
    return r;
  }

  /**
   * 「视觉隐藏但可用」的控件，返回承担可见外观的那个元素（找不到就 null）。
   *
   * ## 为什么必须有这一步（2026-11-27 扩到 settings 页时踩到）
   *
   * settings 的 11 个开关是标准写法：「input 自身 opacity:0 + width/height:0，
   * input:focus-visible + .slider 画 outline」—— 原生控件被藏起来，可见外观
   * 与焦点环都画在**兄弟节点** .slider 上。键盘用户按 Tab 能停在上面，焦点也看得见。
   *
   * 旧判据只有一句「尺寸为 0 ⇒ 真人点不到」，于是把这 10 个开关从「应当可达」
   * 里剔掉；但它们照样出现在真实 Tab 序列里。两边集合一错位，就报出
   * 10 条假的 unreachable + 1 条假的 order-drift。
   *
   * 判据改成：**尺寸为 0 时，看它有没有一个可见的代理**（label / 包裹 label /
   * 紧邻兄弟）。有 ⇒ 它是可用的，位置按代理算；没有 ⇒ 才判「真人碰不到」。
   */
  function focusProxy(el) {
    const cands = [];
    if (el.labels) for (const l of el.labels) cands.push(l);
    const wrap = el.closest && el.closest("label");
    if (wrap) cands.push(wrap);
    cands.push(el.nextElementSibling, el.previousElementSibling);
    for (const node of cands) {
      if (node && node !== el && visibleBox(node)) return node;
    }
    return null;
  }

  /** 量「用户看到的那个东西」：控件自己有尺寸就量自己，否则量代理 */
  function measure(el) {
    const own = visibleBox(el);
    if (own) return own;
    const proxy = focusProxy(el);
    if (proxy) return proxy.getBoundingClientRect();
    return el.getBoundingClientRect();
  }

  /**
   * outline 的指纹 —— 只在「真的画出来了」时才算一位。
   *
   * 为什么不能把 outline-style / width / color / offset 四项平铺进指纹（第一版就是）：
   * 主题里写着 :focus-visible { outline: 2px solid; outline-offset: 2px }。
   * 某处再把 outline 设成 none 之后，offset 依然是 2px —— 一个像素都没画，
   * 指纹却「变了」。这种假变化会让「焦点不可见」这条判据永远抓不到东西，
   * 表现就是：页面明明没有焦点环，报告却 0 违例。
   * （阳性对照里注入的无焦点按钮第一时间就踩在这个坑上，所以才被发现。）
   *
   * 所以：画不出来的时候，整段 outline 一律折叠成字符串 none。
   */
  function outlinePrint(cs) {
    const drawn = cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0;
    if (!drawn) return "none";
    return [cs.outlineStyle, cs.outlineWidth, cs.outlineColor, cs.outlineOffset].join("~");
  }

  /**
   * 样式指纹：与「焦点可见」直接相关的那几项。
   *
   * 为什么不用“outlineWidth !== 0”这种单点判据：焦点指示可以来自 outline、
   * box-shadow、边框变色、背景变色、下划线 —— 页面只要**换一种**显示，用户就看得见。
   * 所以判的是「这一组值有没有变」，而不是「有没有 outline」。
   *
   * 为什么不用“el.matches(':focus-visible')”当唯一判据：那是浏览器的启发式
   * （鼠标聚焦时常为 false），而它 false 的时候页面仍可能通过 :focus 样式
   * 显示焦点 —— 判「有没有可见变化」比判「浏览器觉得该不该显示」更接近用户的事实。
   * :focus-visible 仍然会采下来放进报告，用于解释「为什么没变化」。
   */
  function styleFingerprint(el) {
    if (!el) return null;
    const cs = getComputedStyle(el);
    return [
      outlinePrint(cs),
      cs.boxShadow,
      cs.borderTopColor, cs.borderRightColor, cs.borderBottomColor, cs.borderLeftColor,
      cs.backgroundColor, cs.color, cs.textDecorationLine,
    ].join("|");
  }

  /**
   * 焦点指示可能出现在哪几层：自己、它的可见代理（视觉隐藏控件）、以及直接父级
   * （:focus-within 高亮整行的写法）。
   *
   * 三层是取舍：再往外扩就得沿祖先链逐层比，误报与开销一起涨；而「焦点环画在
   * 祖父节点上」在实际写法里几乎不存在。找不到变化时报告里会写明查过哪三层，
   * 让人能判断是不是漏了。
   */
  function focusLayers(el) {
    const layers = [el];
    // 只有「自身没有可见外观」才把代理算进来。否则代理会退化成
    // nextElementSibling / previousElementSibling —— 那是旁边**无关**的邻居，
    // 它随便换点样式就会把「焦点没指示」掩盖成「有变化」，是静默假绿。
    if (!visibleBox(el)) {
      const proxy = focusProxy(el);
      if (proxy) layers.push(proxy);
    }
    if (el.parentElement) layers.push(el.parentElement);
    return layers;
  }

  /** 三层各自的样式指纹（顺序固定：self / proxy / parent） */
  function layerPrints(el) {
    return focusLayers(el).map((node) => styleFingerprint(node));
  }
`;

/**
 * 枚举「应当能 Tab 到」的控件，按 DOM 顺序。
 *
 * 过滤理由：
 * - `disabled` 拿不到焦点；
 * - `tabindex="-1"` 是**故意**从 Tab 序列里摘出去的；
 * - `display:none` / `visibility:hidden` 的控件真人碰不到；
 * - **尺寸为 0 时不能直接判死**：视觉隐藏的原生控件（`opacity:0` + 兄弟 `.slider`
 *   承担外观与焦点环）是标准写法，键盘完全可用。这种要按「有可见代理」放行，
 *   否则会把「应当可达」的集合算小，与真实 Tab 序列错位（2026-11-27 实测：
 *   光这一条就造出 10 条假 unreachable + 1 条假 order-drift）；
 * - radio 组**只有一个**停靠点（N111 的契约），不这么算会把整组判成「不可达」。
 */
const ENUMERATE_EXPR = `(() => {
  ${PAGE_HELPERS}

  const raw = [...document.querySelectorAll("a[href], button, input, select, textarea, [tabindex]")];

  const radioGroups = new Map();
  const keep = [];
  for (const el of raw) {
    if (el.tagName === "INPUT" && el.type === "radio" && el.name) {
      if (!radioGroups.has(el.name)) radioGroups.set(el.name, []);
      radioGroups.get(el.name).push(el);
    } else {
      keep.push(el);
    }
  }
  for (const group of radioGroups.values()) {
    const focusable = group.filter((el) => !el.disabled);
    keep.push(focusable.find((el) => el.checked) || focusable[0]);
  }

  const focusable = keep.filter((el) => {
    if (!el || el.disabled) return false;
    if (el.tabIndex < 0) return false;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") return false;
    const r = el.getBoundingClientRect();
    // type=hidden 的 tabIndex 也是 0，但永远拿不到焦点。它可能紧挨着一个可见的
    // 兄弟节点（于是 focusProxy 会返回非空）——不单独排除就会造出假 unreachable。
    if (el.tagName === "INPUT" && el.type === "hidden") return false;
    if (r.width <= 0 && r.height <= 0 && !focusProxy(el)) return false;
    return true;
  });

  // radio 那条是把元素挑出来，顺序得按 DOM 重排
  const all = [...document.querySelectorAll("*")].filter((el) => focusable.includes(el));

  // 先把焦点交出去，再采基线。
  //
  // 不这么做的话，页面里那个「刚被 focus 过」的元素基线里已经带着焦点样式
  // （pack-editor 打开表单会 focus #packName），后面的「样式有没有变化」就恒为
  // 假 —— 全是假绿。
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();

  return all.map((el, i) => ({
    ...describe(el),
    index: i,
    // 未聚焦时的样式，走查时用来比「聚焦后到底变了什么」
    baseline: layerPrints(el),
  }));
})()`;

/**
 * 读当前焦点元素的描述。返回 null = 焦点不在页面里（被浏览器 UI 接走）。
 */
const ACTIVE_EXPR = `(() => {
  ${PAGE_HELPERS}

  const el = document.activeElement;
  if (!el || el === document.body || el === document.documentElement) return null;
  const d = describe(el);
  const ti = Number(el.getAttribute("tabindex") || 0);
  let focusVisible = null;
  try {
    focusVisible = el.matches(":focus-visible");
  } catch {
    focusVisible = null; // 老内核不支持该伪类时留空，不猜
  }
  return {
    ...d,
    positiveTabIndex: ti > 0 ? ti : null,
    focusVisible,
    // 聚焦态的三层指纹，与 enumerate 时的 baseline 逐位比
    focused: layerPrints(el),
  };
})()`;



/**
 * 走一遍 Tab 序列。
 *
 * ## 为什么不「从第一个控件开始」（2026-11-25 首跑全错在这）
 *
 * 直觉做法是先 `blur()` 再按 Tab，以为会从文档开头走。**不会**：Chrome 的
 * 「顺序焦点起点」是**最近一次被聚焦过的元素**，`blur()` 只是把焦点交出去，
 * 起点还停在那个元素上。于是：
 *
 * - `style-editor` 新建态：`openEditor()` 里 `styleName.focus()` ⇒ 起点是 `#styleName`
 *   ⇒ 第一个 Tab 到 `#displayName`，`#styleName` 自己反而「走不到」；
 * - `pack-editor` 新建态：起点停在刚点掉的 `#newPackBtn` ⇒ `#backBtn`（在它前面）永远到不了。
 *
 * 首跑因此报了 16 条违例，**全是探针自己的错**，不是页面的。
 *
 * ## 改法：不设起点，靠「转一圈」
 *
 * 不管从哪儿开始，只要按够次数（元素数 + 余量）就必然绕回文档开头并覆盖全部。
 * 所以判据变成「**走完一整圈后，枚举到的控件是否都被走到过**」——
 * 起点在哪就不重要了。这也正是「有没有出不来的陷阱」的自然表述：
 * 一圈回不到起点，覆盖数就凑不齐。
 *
 * @param {import("playwright").Page} page
 * @returns {Promise<{expected: any[], visited: any[], closed: boolean, escaped: number}>}
 */
async function walkTabOrder(page) {
  const expected = await page.evaluate(ENUMERATE_EXPR);
  const expectedCount = expected.length;
  // 余量：绕回开头要额外几步；松一点不至于把真问题当「没走完」
  const maxPresses = expectedCount + 6;

  const visited = [];
  let escaped = 0;

  for (let i = 0; i < maxPresses; i += 1) {
    await page.keyboard.press("Tab");
    // 焦点样式可能带 transition（settings 的 .toggle 是 `transition: 0.3s`），
    // 按完立刻读会读到过渡起点，等于永远「没变化」。80ms 足够让任何
    // 离散变化（outline-style / box-shadow 出现）落地，又不会把走查拖到几十秒。
    await page.waitForTimeout(80);
    const cur = await page.evaluate(ACTIVE_EXPR);

    if (!cur) {
      // 焦点交给浏览器 UI（地址栏等）。不是失败，下一次 Tab 会从文档开头继续。
      escaped += 1;
      continue;
    }

    visited.push(cur);

    const distinct = new Set(visited.map((v) => v.key));
    // 覆盖齐了就收工；覆盖不齐继续按，直到次数用完
    if (distinct.size >= expectedCount && visited.length >= expectedCount) break;
  }

  const distinct = new Set(visited.map((v) => v.key));
  return {
    expected,
    visited,
    // 「闭合」= 全部控件都走到过（= 转完了一整圈，没有出不来的陷阱）
    closed: expectedCount > 0 && distinct.size >= expectedCount,
    escaped,
  };
}

/**
 * 把一趟走查的结果判成违例列表。
 *
 * ## `order-drift` 为什么要按「循环旋转」比
 *
 * 走查可能从文档中段开始（焦点起点取决于先前点了什么），所以实际序列是 DOM 顺序的
 * **一个旋转**，不是从头对齐的。直接逐位比会在每一个状态上误报。
 * 正确的判据是：「存不存在某个旋转量，使实际序列 == DOM 顺序」——不存在才是真漂移。
 *
 * @param {{expected: any[], visited: any[], closed: boolean, escaped: number}} run
 * @returns {{rule: string, detail: string}[]}
 */
function judge(run) {
  const out = [];
  const { expected, visited } = run;

  // ① 正数 tabindex
  for (const v of visited) {
    if (v.positiveTabIndex) {
      out.push({
        rule: "positive-tabindex",
        detail: `${v.key} 上写着 tabindex="${v.positiveTabIndex}" —— 它会盖掉整页 DOM 顺序`,
      });
    }
  }

  // ② 不可达：枚举到但一圈走下来没遇到
  const visitedKeys = new Set(visited.map((v) => v.key));
  for (const e of expected) {
    if (!visitedKeys.has(e.key)) {
      out.push({
        rule: "unreachable",
        detail: `${e.key}（名字「${e.name || "无"}」）可见可聚焦，但按遍一圈 Tab 走不到`,
      });
    }
  }

  // ③ 无名：焦点停上去了，但读不出名字
  for (const v of visited) {
    if (!v.name) {
      out.push({ rule: "nameless", detail: `${v.key} 拿不到任何可读名字（屏幕阅读器只会念标签名）` });
    }
  }

  // ③b 焦点不可见：焦点停上去了，但样式一点没变
  //
  // 这一条与「nameless」是两件事：nameless 是屏幕阅读器不知道该念什么，
  // 这条是**眼睛**不知道焦点在哪 —— 全键盘用户的另一半命脉。
  //
  // 判据是「三层样式指纹有没有任何一位变化」，不是「有没有 outline」：
  // 页面可以用 box-shadow / 边框变色 / 背景变色 / 下划线来表示焦点，都算数。
  // 三层 = 自己 / 可见代理（视觉隐藏控件的 .slider 那种）/ 直接父级（:focus-within）。
  //
  // 为什么以「变化」而不是「:focus-visible」为准：后者是浏览器的启发式，
  // 它 false 的时候页面仍可能用 `:focus` 样式给出可见提示；反之它 true 也不保证
  // 页面真的画了什么（outline:none 会把它抹掉）。用户能看到的只有「变没变」。
  const baselineByKey = new Map(expected.map((e) => [e.key, e.baseline]));
  const reportedInvisible = new Set();
  for (const v of visited) {
    if (!Array.isArray(v.focused)) continue;
    const base = baselineByKey.get(v.key);
    if (!Array.isArray(base)) continue;
    const changed = v.focused.some((fp, i) => fp !== base[i]);
    if (changed || reportedInvisible.has(v.key)) continue;
    reportedInvisible.add(v.key);
    out.push({
      rule: "no-focus-indicator",
      detail:
        `${v.key}「${v.name || "无"}」焦点落上去了，但自身/代理/父级三层的样式都没变` +
        `（:focus-visible=${v.focusVisible}）—— 键盘用户看不到焦点在哪`,
    });
  }

  // ④ 顺序漂移：实际序列应当是**视觉**顺序的某个旋转
  //
  // 为什么不能拿 DOM 顺序当基准（第一版就是这么写的，它近乎恒真）：
  // Chrome 的顺序导航本来就按 DOM 顺序走 —— 只要没有人写正数 tabindex，
  // 「Tab 顺序 == DOM 顺序」必然成立，这条判据永远绿，等于没验。
  // 真正会分叉的是**视觉**顺序：CSS 定位、`order`、绝对定位把元素挪了位置之后，
  // DOM 顺序还在原处，用户在屏幕上看到的却是另一套顺序。键盘用户就是照视觉走。
  //
  // 行的切分用 12px 容差：同一行里按钮基线会差几像素，按 y 排序会把它们错排。
  const ROW_TOL = 12;
  const expectedOrder = [...expected]
    .sort((a, b) => {
      const ay = Math.round((a.rect?.y ?? 0) / ROW_TOL);
      const by = Math.round((b.rect?.y ?? 0) / ROW_TOL);
      if (ay !== by) return ay - by;
      return (a.rect?.x ?? 0) - (b.rect?.x ?? 0);
    })
    .map((e) => e.key);
  // 去重：走查会绕回，visited 里可能有重复；只保留首次出现顺序
  const seen = new Set();
  const visitedOrder = [];
  for (const v of visited) {
    if (!seen.has(v.key)) {
      seen.add(v.key);
      visitedOrder.push(v.key);
    }
  }

  if (visitedOrder.length === expectedOrder.length && expectedOrder.length > 0) {
    const n = expectedOrder.length;
    let bestOffset = -1;
    for (let off = 0; off < n; off += 1) {
      let match = true;
      for (let i = 0; i < n; i += 1) {
        if (visitedOrder[i] !== expectedOrder[(i + off) % n]) {
          match = false;
          break;
        }
      }
      if (match) {
        bestOffset = off;
        break;
      }
    }
    if (bestOffset === -1) {
      for (let i = 0; i < n; i += 1) {
        if (visitedOrder[i] !== expectedOrder[i]) {
          out.push({
            rule: "order-drift",
            detail:
              `视觉上第 ${i + 1} 个是 ${expectedOrder[i]}，Tab 却走到 ${visitedOrder[i]}` +
              "（且不是整体旋转能解释的偏移 ⇒ 键盘顺序与看到的顺序分叉了）",
          });
          break; // 一处漂移会把后面全部错位，只报第一处，别刷屏
        }
      }
    }
  }

  return out;
}

async function main() {
  // 本探针只开 `chrome-extension://` 页面，一个站点都不碰。
  // 显式声明空集：站点冻结期间，门禁每跑一次就可能开一次站点的风险不该靠「我记得」。
  assertCandidatesAllowed([]);

  if (!existsSync(EXT)) {
    console.error(`dist/ 不存在：${EXT}\n先跑 \`node build.js\`。`);
    process.exit(2);
  }

  // 临时 profile：金档不能碰（里面有真登录态）
  rmSync(PROFILE, { recursive: true, force: true });
  mkdirSync(PROFILE, { recursive: true });

  const context = await launchGuardedContext(
    chromium,
    PROFILE,
    {
      headless: false,
      viewport: { width: 460, height: 940 },
      ignoreDefaultArgs: ["--disable-extensions"],
      args: [
        "--enable-unsafe-extension-debugging",
        `--disable-extensions-except=${EXT}`,
        `--load-extension=${EXT}`,
        "--no-first-run",
        "--no-default-browser-check",
        // 物理层出网闸：本探针不该碰任何站点
        "--host-resolver-rules=MAP * ~NOTFOUND",
      ],
    },
    { purpose: "editor-tab-order" },
  );

  try {
    // style-editor 依赖外部后端，不装桩的话它渲染成「无法连接后端服务」，一张卡都没有
    await stubStyleApiOn(context);

    const sw = context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker"));
    const extId = new URL(sw.url()).host;
    const url = (p) => `chrome-extension://${extId}/${p}.html`;

    // 播种：pack-editor 从 storage 读 packs，没有卡片就点不开「编辑已有」
    const realPack = JSON.parse(
      readFileSync(new URL("../../../packs/templates/ai_collab_intro.json", import.meta.url), "utf-8"),
    );
    const seeder = await context.newPage();
    await seeder.goto(url("pack-editor"));
    await seeder.evaluate(async (pack) => {
      await chrome.storage.local.set({ packs: [pack] });
    }, realPack);
    await seeder.close();

    const results = [];
    for (const st of STATES) {
      const page = await context.newPage();
      const consoleErrors = [];
      page.on("pageerror", (e) => consoleErrors.push(String(e)));

      await page.goto(url(st.page));
      await page.waitForTimeout(300);
      try {
        await st.reach(page);
      } catch (err) {
        results.push({
          page: st.page,
          state: st.name,
          violations: [{ rule: "state-unreachable", detail: `连状态都进不去：${err.message}` }],
          stops: 0,
        });
        await page.close();
        continue;
      }

      const run = await walkTabOrder(page);
      const violations = judge(run);
      if (consoleErrors.length) {
        violations.push({ rule: "page-error", detail: `页面有 JS 错误：${consoleErrors.join(" | ")}` });
      }

      results.push({
        page: st.page,
        state: st.name,
        // selfTest / expectRules 必须原样带出来：汇总处靠它们把「我自己注入的故障」
        // 与「页面的真问题」分开（第一版漏了这两个字段，导致对照明明抓到了三条，
        // 汇总却报「没抓到」，同时把这 3 条也算进了门禁违例）
        selfTest: !!st.selfTest,
        expectedRules: st.expectRules || null,
        stops: run.visited.length,
        expected: run.expected.length,
        // 只留数量的话，「枚举 11 / 走到 11」这种数字对不上时没法复核：
        // 到底枚举到了哪 11 个、走到的又是哪 11 个 —— 没有列表就只能靠猜。
        // 2026-11-27 扩到 settings 页时正是靠它发现「枚举集合本身是错的」。
        expectedKeys: run.expected.map((e) => e.key),
        visitedKeys: [...new Set(run.visited.map((v) => v.key))],
        closed: run.closed,
        sequence: run.visited.map((v) => `${v.key}「${v.name}」`),
        violations,
      });
      await page.close();
    }

    // ── 阳性对照核对：注入了故障的状态必须真的报出那几条 ──
    const control = results.find((r) => r.selfTest);
    const controlRules = new Set((control?.violations || []).map((v) => v.rule));
    const missedRules = (control?.expectedRules || []).filter((r) => !controlRules.has(r));
    const selfTestPassed = !!control && missedRules.length === 0;

    // 对照状态自己的违例**不计入**门禁总数：它们是我自己注入的
    const judged = results.filter((r) => !r.selfTest);

    mkdirSync(resolve(OUT.pathname, ".."), { recursive: true });
    const payload = {
      mode: GATE_MODE ? "gate" : "audit",
      ranAt: new Date().toISOString(),
      viewport: "460x940",
      states: results,
      totalViolations: judged.reduce((n, r) => n + r.violations.length, 0),
      selfTest: { passed: selfTestPassed, missedRules },
    };
    writeFileSync(OUT.pathname, `${JSON.stringify(payload, null, 2)}\n`);

    // ── 人读的输出 ──
    for (const r of results) {
      const tag = r.violations.length === 0 ? "✅" : "❌";
      console.log(`${tag} ${r.page}/${r.state} —— ${r.stops} 个停靠点（枚举 ${r.expected}）`);
      if (r.sequence.length) console.log(`     ${r.sequence.join(" → ")}`);
      for (const v of r.violations) console.log(`     ✗ [${v.rule}] ${v.detail}`);
    }
    const expectedRuleCount = control?.expectedRules?.length ?? 0;
    console.log(
      selfTestPassed
        ? `\n[阳性对照] ✅ 注入的 ${expectedRuleCount} 条故障都被抓到 —— 探针有检测能力`
        : `\n[阳性对照] ❌ 注入的故障没被抓到：${missedRules.join(", ")}` +
          "\n  ⇒ 这不是「页面没问题」，是**探针坏了**。0 违例不可信。",
    );
    console.log(`\n违例合计（不含阳性对照）：${payload.totalViolations}`);
    console.log(`证据：${OUT.pathname}`);

    if (!selfTestPassed) process.exitCode = 2;
    else if (payload.totalViolations > 0) process.exitCode = 1;
  } finally {
    await context.close().catch(() => {});
    rmSync(PROFILE, { recursive: true, force: true });
  }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  main().catch((err) => {
    console.error(err);
    process.exit(2);
  });
}
