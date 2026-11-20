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

    const buttons = [...el.querySelectorAll("button, [role='button']")]
      .map((b) => (b.textContent || "").replace(/\s+/g, " ").trim())
      .filter((t) => t && t.length <= 20)
      .slice(0, 4);

    // 模态框的特征：**有可点按钮**。没有按钮的浮层多半是提示条，
    // 它不会挡住点击（也不会让"点击已派发"变成"没点"）。
    if (buttons.length === 0) continue;

    const text = (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 120);

    return {
      overlayClass: typeof el.className === "string" ? el.className.slice(0, 120) : "(svg)",
      zIndex: String(z),
      position: pos,
      buttons,
      text,
      selectorHint: buildHint(el),
    };
  }
  return null;
}

/** 给一个元素造一个可读的定位提示（类名 + 路径） */
function buildHint(el) {
  const cls = typeof el.className === "string" ? el.className.trim().split(/\s+/).slice(0, 3).join(".") : "";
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
  let rounds = 0;
  let remaining = null;

  for (let i = 0; i < maxRounds; i++) {
    const ov = findBlockingOverlay(target, doc);
    if (!ov) break;
    remaining = ov;
    const res = dismissKnownOverlay(target, doc);
    if (!res.dismissed) break;
    buttons.push(res.button);
    rounds += 1;
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    // 关掉之后再确认一次
    remaining = findBlockingOverlay(target, doc);
    if (!remaining) break;
  }

  return { dismissed: buttons.length > 0, buttons, rounds, remaining };
}

/**
 * 尝试关掉一个已知的遮挡弹窗。
 *
 * ⚠️ **只点明确认识的按钮**，绝不"随便点个按钮试试"——
 * 点错按钮可能触发别的副作用（比如确认某个不可逆操作）。
 *
 * @param {HTMLElement} target
 * @param {Document} [doc]
 * @returns {{dismissed: boolean, button: string|null, reason: string|null}}
 */
export function dismissKnownOverlay(target, doc = document) {
  const overlay = findBlockingOverlay(target, doc);
  if (!overlay) return { dismissed: false, button: null, reason: "没有检测到遮挡浮层" };

  // 白名单：只认这些明确"同意/知道了/跳过"性质的按钮。
  //
  // ⚠️ 「跳过」为什么在名单里（2026-11-20 实测）：
  // chatglm 的**新手引导浮层** `div.onboarding-tour`（z-index 1500）
  // 按钮是「跳过」「下一个」，文本形如「智能体移入工具箱…1/3」。
  // 它同样挡住输入区，同样让「点击已派发」变成「没点」。
  // 「跳过」是**纯退出引导**的动作，没有副作用 ⇒ 可以安全点。
  // 「下一个」不行 —— 它会推进引导，可能引入新的浮层。
  const ALLOW = [
    /^(同意|接受|我知道了|知道了|好的|确定|确认关闭|稍后再说)$/,
    /^(同意并继续|同意并使用)$/,
    /^(跳过|不再显示|不再提示)$/,
    /^(Got it|OK|Accept|Accept all|Skip|Close)$/i,
  ];

  for (const b of overlay.buttons) {
    if (ALLOW.some((re) => re.test(b))) {
      const el = [...doc.querySelectorAll("button, [role='button']")].find(
        (x) => (x.textContent || "").replace(/\s+/g, " ").trim() === b,
      );
      if (!el) continue;
      el.click();
      return { dismissed: true, button: b, reason: null };
    }
  }
  return {
    dismissed: false,
    button: null,
    reason: `检测到遮挡浮层（${overlay.overlayClass}），但没有可安全点击的按钮`,
  };
}
