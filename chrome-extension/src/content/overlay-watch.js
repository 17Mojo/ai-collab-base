/**
 * 遮挡诊断：发送前页面被模态框挡住时，要能**说出来**（N73）
 *
 * ## 为什么需要它
 *
 * 2026-11-20 chatglm 的 L2 连挂：按钮**点了**（`path:"button"`、`clicked:true`），
 * 但消息**没发出去** —— 页面正中盖着一个「隐私政策更新」模态框
 * （`div.el-overlay.app-dialog-overlay`，z-index 2053）。
 *
 * 为什么点了等于没点：`el.click()` 是 **JS 调用**，不走坐标命中测试 ——
 * 它**无视遮挡**，事件确实派发了。但站点监听的是真实点击事件流，
 * 于是「点击已派发」与「用户真的点了」是两回事。
 *
 * ## 为什么这个失败模式特别坏
 *
 * 三个信号同时在骗人：
 *   - `sendPath.path === "button"`、`clicked === true` ⇒ 看起来按钮路径跑通了
 *   - `serverError === null` ⇒ 服务端没收到请求（也就没有错误码）
 *   - 报错是「Response timeout」⇒ 看起来像"站点慢"
 *
 * ⇒ 排查会去调超时阈值、改选择器 —— 全错。**真相是页面被遮住了。**
 *
 * ## 判据
 *
 * 找一个**盖住输入区**的高 z-index 遮罩：
 *   - `position: fixed`（或 absolute 且面积接近视口）
 *   - `z-index` 高于常规内容
 *   - 面积足够大（遮住输入框）
 *
 * 命中就报出它的类名与里面的按钮文案 —— 让人一眼看出「这是哪个弹窗」。
 *
 * ## 2026-12-21 收紧：只关「关闭类」，不点「同意类」
 *
 * 原实现会把「同意 / 接受 / 知道了 / OK / Continue / Accept」也当成
 * 可自动点的按钮 ⇒ 遇到 Cookie 同意框、条款更新弹窗、年龄确认时，
 * 扩展会**替用户同意**。
 *
 * ⇒ 现在只有**明确无害**的关闭 / 推迟 / 拒绝偏好类（× / Close / Not now /
 *   拒绝全部 / 仅必要 / 跳过引导）才自动点；同意类与看不懂的一律不点，
 *   停下来回报「需要人工处理」。
 */

/**
 * 登录墙的**形状特征**（不是选择器）。
 *
 * ## 为什么需要它
 *
 * 2026-11-20 实测踩到：chatglm 未登录时，页面上有一个
 * `div.login-container`（z-index **1002**，含「获取验证码」「登录→」按钮）。
 *
 * 它**符合**遮挡浮层的一切形状判据（fixed / z-index 高 / 有按钮）⇒
 * 被判成「遮挡浮层」⇒ 回执说「页面被浮层挡住」。
 *
 * ⇒ 而真相是「**你没登录**」。这两件事的处置完全不同：
 * 登录墙要人去登录，遮挡浮层要关掉它。
 * ⇒ 判遮挡之前必须先排除登录墙。
 *
 * ## 判据
 *
 * 登录容器的文案里有**登录语义**（登录/扫码/验证码/注册/手机号），
 * 而不是「同意/知道了」这类**弹窗语义**。
 */
import { detectInteractionBlocker } from "./challenge-detect.js";

const LOGIN_WALL_TEXT = [
  /登录/,
  /扫码/,
  /验证码/,
  /注册/,
  /手机号/,
  /(^|\W)(log ?in|sign ?in|sign ?up|register|verification code|phone number)(\W|$)/i,
];

/**
 * 这个浮层是不是**登录墙**（而不是可关闭的弹窗）。
 *
 * @param {{buttons: string[], text: string}} overlay
 * @returns {boolean}
 */
export function isLoginWall(overlay) {
  if (!overlay) return false;
  const blob = `${(overlay.text || "")} ${(overlay.buttons || []).join(" ")}`;
  // ⚠️ 登录墙的判据要**强**：只要有登录语义就算。
  //    可关闭的弹窗里一般不会出现「登录/扫码/验证码」这些词。
  return LOGIN_WALL_TEXT.some((re) => re.test(blob));
}

/**
 * 找出遮住指定元素的模态/浮层。
 *
 * ## 为什么不用 getBoundingClientRect 判"盖住"
 *
 * jsdom **不实现布局**，`getBoundingClientRect()` 恒返回 0。
 * 凡是依赖 rect 相交/面积比较的判据，在 jsdom 里**一律判不出** ——
 * 而这个模块必须能在 jsdom 里被测试（这是本仓的一贯要求，
 * 见 `adapter-utils.isElementRendered` 里同一段说明）。
 *
 * ⇒ 改用**不依赖布局**的判据：
 *   - 浮层本身：`position` 是 fixed/absolute/sticky + `z-index` 够高 + **尺寸非零**
 *     （jsdom 里用 `offsetWidth/offsetHeight`，真机与 jsdom 都可靠）；
 *   - 「盖住输入框」：**DOM 包含关系** —— 浮层与输入框在同一个
 *     `document.body` 下、且浮层是**后出现**的兄弟层（`position` 已保证它盖在上面），
 *     再加上它**含有可点按钮**（模态框的特征）。
 *
 * @param {HTMLElement} target - 被遮挡的目标（通常是输入框）
 * @param {Document} [doc]
 * @returns {{selectorHint: string, overlayClass: string, zIndex: string, buttons: string[], text: string}|null}
 */
/**
 * 这个元素**是不是真的挡在** target **前面**。
 *
 * ## 判据
 *
 * 取 target 的**中心点** ⇒ `document.elementFromPoint(cx, cy)`
 * ⇒ 命中的元素在 el **内部**（或就是 el）⇒ 说明 el 盖住了那个点 ⇒ **真的挡住**。
 *
 * ⚠️ 中心点可能落在 target 的**子元素**上（如 textarea 里的文字节点）⇒
 *   所以判据是「命中元素**被 el 包含**」，不是「命中元素 === el」。
 *
 * @param {Element} el - 候选浮层
 * @param {Element} target - 目标（输入框）
 * @param {Window} win
 * @returns {boolean}
 */
export function actuallyBlocks(el, target, win) {
  // ⚠️ ★★ 2026-12-21 实测踩到（**根因**）：`elementFromPoint` 是 **Document** 上的方法，
  //   **window 上根本没有**（`typeof window.elementFromPoint === "undefined"`）。
  //   ⇒ 原实现无论怎么兜底（`doc.defaultView` / `ownerDocument.defaultView` / 全局 window）
  //     都拿不到它 ⇒ 真机上「浮层是不是真的挡住目标」这条判据**从未生效** ⇒
  //     浮层检测永远返回「没挡住」⇒ **真机上扩展从不会自动点任何浮层按钮**。
  //
  //   ⇒ 现在改成按优先级找**能用的命中测试**：
  //     ① `document.elementFromPoint`（真机唯一真实存在的那个）
  //     ② `window.elementFromPoint`（jsdom 测试桩装在这里）
  //     ③ `ownerDocument.defaultView.elementFromPoint`
  const hitTest = resolveHitTest(el, target, win);
  if (!el || !target || !hitTest) {
    // ⚠️ 判不了 ⇒ **不拦**（保守方向要反过来了）：
    //   「判不出它挡没挡」⇒ **不能**说它挡住了
    //   ⇒ 否则又回到原来的误判（2026-11-21 实测：侧边栏被误判成遮挡）。
    // ⇒ 只有**确证挡住**才算遮挡。
    console.debug("[overlay-debug] elementFromPoint 不可用 ⇒ 判不出挡没挡 ⇒ 不当遮挡");
    return false;
  }
  const rect = target.getBoundingClientRect?.();
  if (!rect || !rect.width || !rect.height) return true;
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const top = hitTest(cx, cy);
  if (!top) return true;
  // 命中的是 target 自己或它的后代 ⇒ 没被挡
  if (top === target || target.contains?.(top)) return false;
  // 命中的是 el 或 el 的后代 ⇒ **真的挡住**
  if (top === el || el.contains?.(top)) return true;
  // 命中的是别的东西（另一个浮层）⇒ 也不能算 el 挡的 ⇒ 不算
  return false;
}

/**
 * 找一个**能用的**命中测试（`elementFromPoint`）。
 *
 * @param {Element} el - 候选浮层
 * @param {Element} target - 目标
 * @param {Window} [win]
 * @returns {((x: number, y: number) => Element|null)|null}
 */
function resolveHitTest(el, target, win) {
  const doc = el?.ownerDocument || target?.ownerDocument || null;
  const tries = [];
  // ① Document 上的那个 —— **真机唯一真实存在的**
  if (doc && typeof doc.elementFromPoint === "function") {
    tries.push((x, y) => doc.elementFromPoint(x, y));
  }
  // ② window 上的那个 —— jsdom 测试桩装在这里（真机没有）
  if (win && typeof win.elementFromPoint === "function") {
    tries.push((x, y) => win.elementFromPoint(x, y));
  }
  // ③ 元素自己的 window
  const ownerWin = el?.ownerDocument?.defaultView;
  if (ownerWin && typeof ownerWin.elementFromPoint === "function") {
    tries.push((x, y) => ownerWin.elementFromPoint(x, y));
  }
  // ④ 全局 window
  if (typeof window !== "undefined" && typeof window.elementFromPoint === "function") {
    tries.push((x, y) => window.elementFromPoint(x, y));
  }
  if (tries.length === 0) return null;
  return (x, y) => {
    for (const t of tries) {
      try {
        const hit = t(x, y);
        if (hit) return hit;
      } catch {
        // 某些实现会在未布局时抛错 ⇒ 试下一个
      }
    }
    return null;
  };
}

export function findBlockingOverlay(target, doc = document) {
  if (!target) return null;

  const win = doc.defaultView;
  const candidates = doc.querySelectorAll(
    "div, section, dialog, aside, [class*='overlay'], [class*='modal'], [class*='dialog'], [class*='mask'], [class*='popup']",
  );

  for (const el of candidates) {
    const st = win?.getComputedStyle ? win.getComputedStyle(el) : null;
    if (!st) continue;
    if (st.display === "none" || st.visibility === "hidden") continue;
    // ⚠️ `Number("")` 是 0 —— jsdom 对没有显式 opacity 的元素返回**空串**，
    // 直接 `Number(st.opacity) === 0` 会把它当成"全透明"而跳过所有浮层
    // （2026-11-20 实测踩到：判据把整个浮层集合清空了）。
    // ⇒ 只在**明确写了 0** 时才判透明。
    const op = st.opacity;
    if (op !== "" && op !== undefined && Number(op) === 0) continue;

    // 必须是浮层（fixed/absolute），且 z-index 高
    const pos = st.position;
    if (pos !== "fixed" && pos !== "absolute" && pos !== "sticky") continue;
    const z = Number(st.zIndex);
    if (!Number.isFinite(z) || z < 10) continue;

    // 尺寸非零（jsdom 用 offsetWidth/offsetHeight；真机两者都有）
    const w = el.offsetWidth || el.getBoundingClientRect().width || 0;
    const h = el.offsetHeight || el.getBoundingClientRect().height || 0;
    if (w < 100 || h < 100) continue;

    // 排除「自己就是目标」或目标的祖先 / 后代
    if (el === target || el.contains(target) || target.contains(el)) continue;

    // ★★★ 必须**真的挡在目标前面**（2026-11-21 实测踩到 ⇒ 这是**误判**）
    //
    //   实测（stepfun）：侧边栏 `fixed inset-y-0 z-10 h-svh w-(--sidebar-width)`
    //   —— `position:fixed` ✔ `z-index:10` ✔ 尺寸 248×813 ✔ 含按钮 ✔
    //   ⇒ **完全符合**上面所有条件 ⇒ 被判成「浮层挡住了」
    //   ⇒ 但它在**左边**，而输入框在 `417,356`（中间偏右）
    //   ⇒ 实测 `elementFromPoint(输入框中心)` **就是 TEXTAREA 自己**
    //   ⇒ **根本没挡** ⇒ 错误消息在骗人 ⇒ 人会去关侧边栏，
    //     而真正的原因在别处。
    //
    // ⇒ 补判据：取目标中心点 ⇒ `elementFromPoint` 命中的是不是这个浮层
    //   ⇒ 是 ⇒ 才算真的挡住。
    // 🔍 临时诊断（2026-11-21）：把判据的中间量打出来
    try {
      const _r = target?.getBoundingClientRect?.();
      const _w = win?.elementFromPoint
        ? win
        : el?.ownerDocument?.defaultView?.elementFromPoint
          ? el.ownerDocument.defaultView
          : null;
      const _top = _w && _r ? _w.elementFromPoint(_r.left + _r.width / 2, _r.top + _r.height / 2) : null;
      console.debug(
        `[overlay-debug] 候选=${String(el.className).slice(0, 40)} ` +
          `target=${target?.tagName} rect=${_r ? `${Math.round(_r.left)},${Math.round(_r.top)} ${Math.round(_r.width)}x${Math.round(_r.height)}` : "无"} ` +
          `win?=${!!_w} top=${_top ? `${_top.tagName}.${String(_top.className).slice(0, 30)}` : "null"} ` +
          `isTarget=${!!(_top && (_top === target || target?.contains?.(_top)))} ` +
          `inEl=${!!(_top && (el === _top || el.contains?.(_top)))}`,
      );
    } catch {}

    if (!actuallyBlocks(el, target, win)) continue;

    const buttons = [...el.querySelectorAll("button, [role='button']")]
      .map((b) => buttonLabel(b))
      .filter((t) => t && t.length <= 20)
      .slice(0, 4);

    // 模态框的特征：**有可点按钮**。没有按钮的浮层多半是提示条，
    // 它不会挡住点击（也不会让"点击已派发"变成"没点"）。
    if (buttons.length === 0) continue;

    const text = (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 120);

    // ★ 排除**登录墙**（2026-11-20 实测踩到）：
    //   chatglm 未登录时的 `div.login-container`（z-index 1002，
    //   含「获取验证码」「登录→」）**完全符合**遮挡浮层的形状判据
    //   ⇒ 被判成「浮层挡住」，而真相是「你没登录」。
    //   ⇒ 这两件事的处置完全不同（关掉它 vs 去登录），不能混。
    if (isLoginWall({ buttons, text })) continue;

    const overlayInfo = {
      overlayClass: typeof el.className === "string" ? el.className.slice(0, 120) : "(svg)",
      zIndex: String(z),
      position: pos,
      buttons,
      text,
      selectorHint: buildHint(el),
      // ★ 结构指纹（N73 剩余项③的替代方案）：**不含任何文本**，
      //   但足够定位「这是哪个浮层」。
      //
      //   为什么不要 outerHTML：浮层里可能显示着**用户的输入/昵称/历史标题**
      //   ⇒ 把它塞进回执就是数据泄露。src/ 里也没有脱敏基础设施
      //   （`tests/real-machine/sanitize.mjs` 是测试层的，src 不能 import tests）。
      //
      //   ⇒ 落「标签 + 类名 + id」的树形骨架 + 按钮的标签/类名（不含文字）。
      //   拿到它就能在 DevTools 里 `querySelector` 定位到同一个元素。
      structure: buildStructure(el),
    };
    // ⚠️ 浮层的 **DOM 元素**不放进这个对象 ——
    //   它会被原样塞进失败回执（`overlay: lastOverlay`）⇒
    //   DOM 节点过不了 `structuredClone` ⇒ 回执会抛。
    // ⇒ 用 WeakMap 旁路保存「回执对象 → DOM 元素」，供点按钮时**限定作用域**。
    OVERLAY_ELEMENT.set(overlayInfo, el);
    return overlayInfo;
  }
  return null;
}

/**
 * 回执对象 → 浮层的 DOM 元素。
 *
 * ## 为什么用 WeakMap 而不是把元素放进对象里
 *
 * 浮层对象会被原样塞进失败回执（`content-script.js` 的
 * `overlay: error?.overlay ?? lastOverlay ?? null`）⇒
 * 里面带 DOM 节点的话，`chrome.runtime.sendMessage` 的结构化克隆会抛。
 * ⇒ DOM 元素一律走这条旁路。
 */
const OVERLAY_ELEMENT = new WeakMap();

/**
 * 造一个**不含文本**的结构指纹。
 *
 * 只记「标签 + 类名 + id」的三层骨架，以及每个按钮的「标签 + 类名」。
 * 目的是让人能在 DevTools 里一眼定位到同一个元素，**不需要**原文。
 *
 * @param {HTMLElement} el
 * @returns {string}
 */
function buildStructure(el) {
  const parts = [];
  let node = el;
  for (let d = 0; d < 4 && node && node !== document.body; d++) {
    const tag = node.tagName.toLowerCase();
    const cls =
      typeof node.className === "string" && node.className.trim()
        ? "." + node.className.trim().split(/\s+/).slice(0, 2).join(".")
        : "";
    const id = node.id ? `#${node.id}` : "";
    parts.push(`${tag}${id}${cls}`);
    node = node.parentElement;
  }
  // 按钮的「形状」（不含文字）
  const btnShapes = [...el.querySelectorAll("button, [role='button']")]
    .slice(0, 6)
    .map((b) => {
      const t = b.tagName.toLowerCase();
      const c =
        typeof b.className === "string" && b.className.trim()
          ? "." + b.className.trim().split(/\s+/).slice(0, 2).join(".")
          : "";
      return `${t}${c}`;
    });
  return parts.join(" < ") + (btnShapes.length ? ` | buttons: ${btnShapes.join(", ")}` : "");
}

/** 给一个元素造一个可读的定位提示（类名 + 路径） */
function buildHint(el) {
  const parts = [];
  let p = el;
  for (let d = 0; d < 3 && p && p !== document.body; d++) {
    const c = typeof p.className === "string" ? p.className.trim().split(/\s+/)[0] : "";
    parts.push(`${p.tagName.toLowerCase()}${c ? "." + c : ""}`);
    p = p.parentElement;
  }
  return parts.join(" > ");
}

/**
 * 反复尝试关掉遮挡浮层，直到没有或达到上限。
 *
 * ## 为什么必须循环
 *
 * chatglm 的新手引导是**多步**的（浮层文本里写着「1/3」）：
 * 点掉第 1 步的「跳过」会关掉整个引导，但**有些引导是逐步推进的**
 * （点「跳过」只跳当前这一步，下一步又冒出来）。
 *
 * ⇒ 单次清理不够。最多清 `maxRounds` 轮，每轮之间让页面喘口气。
 *
 * @param {HTMLElement} target
 * @param {Document} [doc]
 * @param {number} [maxRounds=3]
 * @param {number} [waitMs=300]
 * @returns {Promise<{dismissed: boolean, buttons: string[], rounds: number, remaining: object|null}>}
 */
export async function dismissOverlays(target, doc = document, maxRounds = 3, waitMs = 300) {
  const buttons = [];
  // ★ 已点过的**浮层实例**，**不重复点**。
  //
  // ⚠️ 去重键必须是「浮层实例」而不是「按钮文案」（2026-11-20 实测踩到）：
  //   多步引导里**每一步的按钮文案都叫「跳过」** ⇒ 按文案去重会把
  //   第二步误判成「重复」而跳过 ⇒ 浮层永远清不干净。
  //   而「同一个浮层点「跳过」后元素还在」才是真正要防的重复。
  const clickedOverlays = new Set();
  let rounds = 0;
  let remaining = null;

  for (let i = 0; i < maxRounds; i++) {
    const ov = findBlockingOverlay(target, doc);
    if (!ov) break;
    remaining = ov;
    // 同一个浮层已经点过了 ⇒ 点了也没用（浮层元素还在）⇒ 停。
    //
    // ⚠️ 指纹 = 「类名 + 按钮集合」。**不要**用裸类名做键：
    //   Set 里存的是带按钮集合的指纹，拿裸类名去查**永远查不到**，
    //   于是这个检查被整体跳过 ⇒ 同一个浮层被连点 maxRounds 次
    //   （2026-11-20 实测踩到：rounds=3 而不是 2）。
    const fingerprint = `${ov.overlayClass}|${(ov.buttons || []).join(",")}`;
    if (clickedOverlays.has(fingerprint)) break;
    const res = dismissKnownOverlay(target, doc);
    if (!res.dismissed) break;
    clickedOverlays.add(fingerprint);
    buttons.push(res.button);
    rounds += 1;
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    // 关掉之后再确认一次
    remaining = findBlockingOverlay(target, doc);
    if (!remaining) break;
  }

  // `dismissed` 是布尔（有没有关掉过），`buttons` 是关掉了哪些。
  // ⚠️ **不要**把 `dismissed` 改成数组 —— 已有 3 处在用它的布尔语义。
  // 想要「关掉了哪些」就读 `buttons`。
  return { dismissed: buttons.length > 0, buttons, rounds, remaining };
}

/**
 * 浮层按钮的**动作分类**（2026-12-21 收紧）。
 *
 * ## 为什么必须收紧
 *
 * 原实现把「同意 / 接受 / 知道了 / OK / Continue / Accept」也算成
 * 「可以自动点的肯定动作」。于是：
 *   - 站点的 Cookie 同意框 ⇒ 可能替用户点「接受全部」；
 *   - 条款 / 隐私政策更新弹窗 ⇒ 替用户点「同意」；
 *   - 年龄确认 ⇒ 替用户声明已满 18 岁。
 *
 * ⇒ 这三类都是**替用户做决定**，绝不能自动点。
 *
 * ## 新口径（三分类）
 *
 *   - `close`   —— 明确无害的**关闭 / 推迟 / 拒绝偏好**：
 *                  × / Close / Not now / 拒绝全部 / 仅必要 / 请勿使用 / 跳过引导。
 *   - `consent` —— 同意 / 接受 / 知道了 / 授权 / 订阅 / 升级 / 登录 ……
 *                  **绝不点**。
 *   - `unknown` —— 看不懂 ⇒ **不点**，停下来回报「需要人工处理」。
 *
 * ## 为什么「跳过引导」还留着
 *
 * chatglm 的新手引导浮层（`div.onboarding-tour`，z-index 1500）按钮是
 * 「跳过」「下一个」。「跳过」是**纯退出引导**、没有副作用 ⇒ 仍可自动点；
 * 「下一个」会推进引导（万一是「引导你付款」呢）⇒ 仍然不点。
 *
 * ## 为什么「不同意」「拒绝」单独出现时也不点
 *
 * 站点的「不同意隐私政策」/「拒绝」可能是**降级入口**（拒绝后功能受限），
 * 不是「关掉弹窗」。不确定 ⇒ 不点（用户口径：不确定一律不点，停下来回报）。
 */
export const OVERLAY_ACTIONS = Object.freeze({
  CLOSE: "close",
  BLOCKED: "blocked",
  UNKNOWN: "unknown",
});

/**
 * 明确无害的关闭 / 推迟 / 拒绝偏好类按钮（**精确匹配**，不做子串匹配）。
 *
 * ⚠️ 精确匹配是刻意的：
 *   - 「关闭」若按子串匹配会命中「关闭账户」（不可逆）；
 *   - 「拒绝全部」若按子串匹配会命中「拒绝全部并继续」（含「继续」）。
 * ⇒ 子串匹配在这里只会带来误伤，一律用**整串**精确匹配。
 */
const SAFE_CLOSE_LABELS = new Set([
  // 关闭
  "×", "✕", "✖", "x", "关闭", "close", "close dialog", "关闭弹窗", "关闭对话框",
  // 推迟
  "not now", "later", "maybe later", "稍后再说", "以后再说", "下次再说", "稍后再看", "暂不",
  // 不再打扰（不是同意，只是别再弹）
  "不再显示", "不再提示",
  // 拒绝偏好（隐私 / 定位 / Cookie）
  "拒绝全部", "全部拒绝", "reject all", "仅必要", "仅必要 cookie", "仅使用必要的 cookie",
  "necessary only", "essential only", "请勿使用", "don't use", "do not use",
  // 退出引导（无副作用）
  "跳过", "skip", "跳过引导", "skip tour",
]);

/**
 * **绝不自动点**的语义类：同意 / 授权 / 消费 / 危险 / 认证。
 *
 * ⚠️ 这张表是「**宁可漏点、不可误点**」：宁可让执行停下来回报
 *   「需要人工处理」，也不能替用户同意条款、授权位置、订阅付费，
 *   更不能替用户删数据、退登录、点验证码。
 */
const BLOCKED_PATTERNS = [
  // 同意 / 授权 / 承诺
  /同意|接受|采纳|准许|允许|授权|确认|确定|好的|好呀|知道了|已满\s*1?8\s*岁|18\s*岁|继续|开始|体验|进入|开通|开启|启用/,
  // 消费 / 账号 / 危险 / 认证
  /订阅|购买|支付|付款|升级|付费|登录|注册|验证码|分享|发送|反馈|删除|清空|举报|退出/,
  /\b(accept|accepted|agree|i agree|got it|okay|ok|yes|continue|allow|allowed|enable|upgrade|subscribe|buy|purchase|pay|login|log in|sign in|sign up|register|share|send|feedback|delete|remove|clear|confirm)\b/,
];

/**
 * 归一化按钮文案：统一引号/空白、大小写。
 *
 * @param {string} text
 * @returns {string}
 */
export function normalizeActionLabel(text) {
  return String(text || "")
    .replace(/[\u2018\u2019\u201C\u201D]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * 判定一个按钮文案属于哪一类动作。
 *
 * @param {string} text - 按钮文案（可见文字或 aria-label）
 * @returns {"close"|"blocked"|"unknown"}
 */
export function classifyOverlayAction(text) {
  const label = normalizeActionLabel(text);
  if (!label) return OVERLAY_ACTIONS.UNKNOWN;
  if (label.length > 24) return OVERLAY_ACTIONS.UNKNOWN; // 太长的是说明文字，不是按钮
  if (SAFE_CLOSE_LABELS.has(label)) return OVERLAY_ACTIONS.CLOSE;
  if (BLOCKED_PATTERNS.some((re) => re.test(label))) return OVERLAY_ACTIONS.BLOCKED;
  return OVERLAY_ACTIONS.UNKNOWN;
}

/** 这个按钮是不是**明确无害**的关闭/拒绝类（可以自动点）。 */
export function isSafeDismissAction(text) {
  return classifyOverlayAction(text) === OVERLAY_ACTIONS.CLOSE;
}

/**
 * 这个按钮是不是**绝不自动点**的语义类（同意 / 授权 / 消费 / 危险 / 认证）。
 *
 * 命中即：停下来回报「需要人工处理」，绝不代点。
 */
export function isBlockedAction(text) {
  return classifyOverlayAction(text) === OVERLAY_ACTIONS.BLOCKED;
}

/**
 * 尝试关掉一个已知的遮挡弹窗。
 *
 * ⚠️ **只点明确认识的按钮**，绝不「随便点个按钮试试」——
 * 点错按钮可能触发别的副作用（比如确认某个不可逆操作）。
 *
 * @param {HTMLElement} target
 * @param {Document} [doc]
 * @returns {{dismissed: boolean, button: string|null, reason: string|null}}
 */
export function dismissKnownOverlay(target, doc = document) {
  const overlay = findBlockingOverlay(target, doc);
  if (!overlay) return { dismissed: false, button: null, reason: "没有检测到遮挡浮层" };

  // ★ 2026-12-18：人机验证 / 登录要求**绝不能自动点**。
  //   挑战浮层里也可能有「继续」「确定」这种肯定动作按钮，若被这里点掉，
  //   既是在自动绕过验证，也会掩盖真实失败原因。
  //   只报告、不点击，由等待循环把本次执行判为失败。
  const blocker = detectInteractionBlocker(
    doc,
    doc?.defaultView?.location || (typeof location !== "undefined" ? location : null),
  );
  if (blocker) {
    return {
      dismissed: false,
      button: null,
      reason:
        blocker.kind === "login"
          ? "检测到登录要求，不自动操作任何按钮"
          : "检测到人机验证/验证码挑战，不自动点击任何按钮",
    };
  }

  // 白名单：**只认明确无害的关闭 / 推迟 / 拒绝偏好类**按钮。
  //
  // ⚠️ 「跳过」为什么还在名单里（2026-11-20 实测）：
  // chatglm 的**新手引导浮层** `div.onboarding-tour`（z-index 1500）
  // 按钮是「跳过」「下一个」，文本形如「智能体移入工具箱…1/3」。
  // 它同样挡住输入区，同样让「点击已派发」变成「没点」。
  // 「跳过」是**纯退出引导**的动作，没有副作用 ⇒ 可以安全点。
  //
  // ⚠️ 「下一个」为什么**不**点：它会推进引导，可能引入新的浮层，
  // 而且它**不是**退出动作 —— 万一这个「引导」其实是「引导你完成付款」呢。
  //
  // ⚠️ 2026-12-21 收紧：「同意 / 接受 / 知道了 / 同意全部 / Accept / Agree /
  //   OK / Continue」这类**同意类**按钮**不再**自动点 ——
  //   替用户同意条款 / 接受 Cookie / 声明已满 18 岁都不是扩展该做的事。
  const buttons = overlay.buttons || [];

  // 候选 = **明确无害的关闭 / 推迟 / 拒绝偏好**类（精确匹配，见上方口径）。
  const candidates = buttons.filter((b) => isSafeDismissAction(b));
  // 同意 / 授权 / 消费 / 危险类 —— 只用于**回报**，永远不点。
  const blockedLabels = buttons.filter((b) => isBlockedAction(b));

  if (candidates.length === 0) {
    // 同意 / 危险类按钮 ⇒ **停下来回报「需要人工处理」**，而不是猜一个点。
    if (blockedLabels.length > 0) {
      return {
        dismissed: false,
        button: null,
        reason:
          `检测到遮挡浮层（${overlay.overlayClass}），里面有不能自动点击的按钮` +
          `（同意/授权/危险类：${blockedLabels.join("」「")}）—— 需要人工处理`,
      };
    }
    return {
      dismissed: false,
      button: null,
      reason: `检测到遮挡浮层（${overlay.overlayClass}），但没有可安全点击的按钮`,
    };
  }

  // ⚠️ 「位置」上的保险：只在弹窗里**唯一的可安全点击按钮**时才点。
  //    若浮层有多个可安全点击的按钮（「×」+「稍后再说」），不点 ——
  //    分不清哪个才是退出浮层的那个。
  if (candidates.length > 1) {
    return {
      dismissed: false,
      button: null,
      reason:
        `检测到遮挡浮层（${overlay.overlayClass}），里面有 ${candidates.length} 个` +
        `可安全点击的按钮（${candidates.join("」「")}）` +
        `——分不清哪个才是退出浮层的那个，不点`,
    };
  }

  // ★ 点按钮时**只在浮层内部找** ——
  //   否则页面上任何同文案按钮（比如别的浮层里也有「关闭」）都可能被误点。
  //   （浮层元素走 WeakMap 旁路取，避免 DOM 节点进回执。）
  const overlayEl = OVERLAY_ELEMENT.get(overlay) || null;
  const el = findButtonByLabel(overlayEl || doc, candidates[0]);
  if (!el) {
    return {
      dismissed: false,
      button: null,
      reason: `检测到遮挡浮层（${overlay.overlayClass}），但找不到对应按钮元素`,
    };
  }
  el.click();
  return { dismissed: true, button: candidates[0], reason: null };
}

/**
 * 按钮的**可读标签**：优先可见文字，其次 `aria-label`。
 *
 * ## 为什么需要 aria-label 兜底
 *
 * 「×」这类纯图标按钮**没有可见文字**（textContent 为空）⇒ 只看文字的话
 * 它根本不会出现在候选里 ⇒ 允许点的「×」实际上永远点不到。
 * ⇒ 文字为空时退回 `aria-label`（无障碍名，真机上确实是「×」或「Close」）。
 *
 * @param {Element} el
 * @returns {string}
 */
function buttonLabel(el) {
  const text = (el?.textContent || "").replace(/\s+/g, " ").trim();
  if (text) return text;
  const aria = (el?.getAttribute?.("aria-label") || "").replace(/\s+/g, " ").trim();
  return aria;
}

/** 按标签精确找按钮（可见文字或 aria-label，忽略空白差异） */
function findButtonByLabel(root, label) {
  if (!root) return null;
  return [...root.querySelectorAll("button, [role='button']")].find(
    (x) => buttonLabel(x) === label,
  );
}


/**
 * 等待期的遮挡守卫（N73 剩余项①）。
 *
 * ## 为什么需要它
 *
 * 发送前的清理只解决「**发送时**页面已被挡住」。
 * 但有些站的浮层是**发完消息才弹的**（发完给个推荐、弹个引导、提示升级）。
 * 那时消息**已经发出去了**，但浮层盖住了**后续的回复区域**或输入区 ⇒
 * 采集器看不见回复 ⇒ 又是「Response timeout」。
 *
 * ⇒ 等待回复期间要**周期性地**看一眼有没有浮层，有就关掉。
 *
 * ## 为什么是「低频」而不是每次轮询都查
 *
 * 等待期的轮询间隔是 **500ms**。而 `findBlockingOverlay` 要
 * `querySelectorAll` 遍历全页 + 逐个 `getComputedStyle` —— 在真机上不便宜。
 * 每 500ms 跑一次纯属浪费。
 *
 * ⇒ 默认 **2 秒**一次（`intervalMs`），且**只在发现浮层时**才动作。
 *
 * @param {object} opts
 * @param {HTMLElement} opts.target - 被遮挡的目标（通常是输入框）
 * @param {Document} [opts.doc]
 * @param {number} [opts.intervalMs=2000] - 检查间隔
 * @param {(info: object) => void} [opts.onDismiss] - 关掉时的回调
 * @param {(info: object) => void} [opts.onBlocked] - 有浮层但关不掉时的回调
 * @returns {{stop: () => void, checks: number, dismissed: string[]}}
 */
export function createOverlayGuard({
  target,
  doc = document,
  intervalMs = 2000,
  onDismiss = null,
  onBlocked = null,
} = {}) {
  const state = { checks: 0, dismissed: [], timer: null, stopped: false, errors: 0, lastError: null };

  const tick = async () => {
    if (state.stopped) return;
    state.checks += 1;
    try {
      const overlay = findBlockingOverlay(target, doc);
      if (!overlay) return;
      const res = dismissKnownOverlay(target, doc);
      if (res.dismissed) {
        state.dismissed.push(res.button);
        onDismiss?.({ button: res.button, overlay });
      } else {
        onBlocked?.({ overlay, reason: res.reason });
      }
    } catch (error) {
      // 守卫**绝不能**把等待流程弄崩 —— 抛错就吞掉，继续等。
      //
      // 但「吞掉」要留下**计数**（N249）：这个 catch 吃掉的是
      // findBlockingOverlay / dismissKnownOverlay 的异常。如果它每次都抛，
      // 守卫就是全程瞎子：等待期有浮层也不会被关、被挡住也记不下来。
      // 而回执里此前一个字都没有 ⇒ 用户只看到 Response timeout ⇒ 排查
      // 会跑去调超时、改选择器，方向全错。
      // ⇒ 计数由回调 / `errors` 暴露出去，随失败信封进回执。
      state.errors += 1;
      state.lastError = error && error.message ? String(error.message) : String(error);
      // 只在第一次和控制台可见，避免 2 秒一次刷屏
      if (state.errors === 1) {
        console.debug(`[prompt-pack] 等待期遮挡守卫异常（后续同类只计数）：${state.lastError}`);
      }
    }
  };

  state.timer = setInterval(tick, intervalMs);
  // Node 环境下（jsdom）setInterval 会让进程不退出 ⇒ 允许 unref
  if (state.timer?.unref) state.timer.unref();

  return {
    stop() {
      state.stopped = true;
      if (state.timer) clearInterval(state.timer);
    },
    get checks() {
      return state.checks;
    },
    get dismissed() {
      return [...state.dismissed];
    },
    /** 检测/关闭过程中的异常次数（N249）。>0 说明这次的浮层判断**不可信**。 */
    get errors() {
      return state.errors;
    },
    /** 第一条异常的信息（只留第一条，避免把长栈塞进回执）。 */
    get lastError() {
      return state.lastError;
    },
  };
}
