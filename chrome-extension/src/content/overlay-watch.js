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
  // ⚠️ ★★ 2026-11-21 实测踩到：`win` 传的是 `doc.defaultView`，
  //   而在**内容脚本**（isolated world）里 `document.defaultView` **是 null**
  //   ⇒ `win?.elementFromPoint` 不存在 ⇒ 永远走「判不了 ⇒ 保守放行」
  //   ⇒ **判据等于没生效**（实测：重建后仍误判成遮挡）。
  // ⇒ 兜底：从元素自己的 `ownerDocument.defaultView` 取，或用全局 `window`。
  // ⚠️ ★★ isolated world 里 `document.defaultView` 与 `el.ownerDocument.defaultView`
  //   **都可能是 null**（实测：内容脚本里 `document` 是隔离世界的文档）
  //   ⇒ 兜底必须一路落到**全局 `window`**（isolated world 里有自己的 window）
  const w =
    win?.elementFromPoint
      ? win
      : el?.ownerDocument?.defaultView?.elementFromPoint
        ? el.ownerDocument.defaultView
        : typeof window !== "undefined" && window.elementFromPoint
          ? window
          : null;
  if (!el || !target || !w?.elementFromPoint) {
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
  const top = w.elementFromPoint(cx, cy);
  if (!top) return true;
  // 命中的是 target 自己或它的后代 ⇒ 没被挡
  if (top === target || target.contains?.(top)) return false;
  // 命中的是 el 或 el 的后代 ⇒ **真的挡住**
  if (top === el || el.contains?.(top)) return true;
  // 命中的是别的东西（另一个浮层）⇒ 也不能算 el 挡的 ⇒ 不算
  return false;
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
      .map((b) => (b.textContent || "").replace(/\s+/g, " ").trim())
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

    return {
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
  }
  return null;
}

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
 * 判断一个按钮文案是否是「同意/知道了」类的**肯定动作**。
 *
 * ## 为什么用「语义」而不是「精确匹配」
 *
 * 精确白名单（`/^(同意|知道了|…)$/`）只认那几个短词。站点换个说法
 * （「我知道了，请继续」「知道了，立即体验」「同意并继续使用」）就点不到
 * ⇒ 白名单形同虚设。
 *
 * ⇒ 改成**语义判定**：文案里出现「同意 / 接受 / 知道了 / 好的 / 确定 / 跳过」
 * 这类**肯定或退出**词，就算命中。
 *
 * ## 为什么必须排除「否定」词
 *
 * 「**不**同意」「**不**再提示」「取**消**」「关**闭**」里也含这些字！
 * 点「不同意」= **拒绝**协议，可能让站点进入更糟的状态（无协议、限功能）。
 * ⇒ **先排否定，再排肯定。**
 *
 * @param {string} text - 按钮文案（已 trim）
 * @returns {boolean}
 */
export function isAffirmativeAction(text) {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  if (!t || t.length > 24) return false; // 太长的是说明文字，不是按钮

  // ① 先排否定/破坏性动作 —— **顺序不能反**
  const NEGATIVE = [
    /不(同意|接受|再|会|想|要|开启|订阅)/,
    /(拒绝|放弃|取消|删除|清空|注销|退出登录|停用|退订|举报)/,
    /(稍后再说|以后再说|下次再说|暂不)/,
  ];
  if (NEGATIVE.some((re) => re.test(t))) return false;

  // ② 再认肯定/退出动作
  const AFFIRMATIVE = [
    /(同意|接受|采纳)/,
    /(知道了|了解了|明白了)/,
    /^(好的?|好呀|行|可以|确定|确认)/,
    /(继续|开始|体验|进入)/,
    /(跳过|略过|不再显示|不再提示)/,
    // ⚠️ 英文那组**不要求整串匹配** —— 站点常写成
    // 「Got it, let's go」「OK, continue」「Accept and continue」。
    // 用 ^...$ 会把这类全部漏掉。（2026-11-20 实测踩到）
    /(got it|okay|ok\b|accept|skip|close|continue|yes|i agree)/i,
  ];
  return AFFIRMATIVE.some((re) => re.test(t));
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

  // 白名单：只认明确「同意/知道了/跳过」性质的按钮。
  //
  // ⚠️ 「跳过」为什么在名单里（2026-11-20 实测）：
  // chatglm 的**新手引导浮层** `div.onboarding-tour`（z-index 1500）
  // 按钮是「跳过」「下一个」，文本形如「智能体移入工具箱…1/3」。
  // 它同样挡住输入区，同样让「点击已派发」变成「没点」。
  // 「跳过」是**纯退出引导**的动作，没有副作用 ⇒ 可以安全点。
  //
  // ⚠️ 「下一个」为什么**不**点：它会推进引导，可能引入新的浮层，
  // 而且它**不是**退出动作 —— 万一这个「引导」其实是「引导你完成付款」呢。
  const buttons = overlay.buttons || [];

  // 候选按钮 = 「精确短词」∪「语义肯定」，两者都要过下面的**唯一性**检查。
  //
  // ⚠️ 2026-11-20 修正（实测踩到）：原先「精确名单」**优先短路**，
  //   于是弹窗里同时有「我知道了」（在精确名单里）和另一个肯定按钮时，
  //   它会**直接点「我知道了」**，跳过了唯一性检查。
  //   ⇒ 唯一性检查必须对**所有候选**生效，不能只保护语义分支。
  const EXACT = [
    "同意", "接受", "我知道了", "知道了", "好的", "确定", "确认关闭", "稍后再说",
    "同意并继续", "同意并使用", "跳过", "不再显示", "不再提示",
    "Got it", "OK", "Accept", "Accept all", "Skip", "Close",
  ];
  const candidates = buttons.filter(
    (b) => EXACT.includes(b) || isAffirmativeAction(b),
  );

  if (candidates.length === 0) {
    return {
      dismissed: false,
      button: null,
      reason: `检测到遮挡浮层（${overlay.overlayClass}），但没有可安全点击的按钮`,
    };
  }

  // ⚠️ 「位置」上的保险：只在弹窗里**唯一的肯定动作**时才点。
  //    若弹窗有多个肯定按钮（「我知道了」+「立即购买」），不点 ——
  //    分不清哪个才是退出浮层的那个。
  if (candidates.length > 1) {
    return {
      dismissed: false,
      button: null,
      reason:
        `检测到遮挡浮层（${overlay.overlayClass}），里面有 ${candidates.length} 个` +
        `肯定动作按钮（${candidates.join("」「")}）` +
        `——分不清哪个才是退出浮层的那个，不点`,
    };
  }

  const el = findButtonByText(doc, candidates[0]);
  if (!el) {
    return {
      dismissed: false,
      button: null,
      reason: `检测到遮挡浮层（${overlay.overlayClass}），但找不到对应按钮元素`,
    };
  }
  el.click();
  return { dismissed: true, button: candidates[0], reason: null };

  return {
    dismissed: false,
    button: null,
    reason: `检测到遮挡浮层（${overlay.overlayClass}），但没有可安全点击的按钮`,
  };
}

/** 按文案精确找按钮（忽略空白差异） */
function findButtonByText(doc, text) {
  return [...doc.querySelectorAll("button, [role='button']")].find(
    (x) => (x.textContent || "").replace(/\s+/g, " ").trim() === text,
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
