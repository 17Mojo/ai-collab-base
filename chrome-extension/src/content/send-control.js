/**
 * 发送动作的核心：**有按钮就点，按钮禁用或没有就按 Enter**。
 *
 * ## 为什么单独成模块（N65，2026-11-19）
 *
 * 这段逻辑原先内联在 `content-script.js` 的 `handleClickSend()` 里，直接摸全局
 * `document`，node:test 里跑不了。于是它**从没有过一条测试**——而它才是
 * 生产发送路径：`pack-executor` → `SEND_TO_AI` → `handleSendToAI()` →
 * `handleInjectText()` + `handleClickSend()`。
 *
 * 与此同时，各平台 adapter 里那 10 个 `clickSend()` 实现有 7 条单测、5 条变异锚
 * 守着，却**没有任何生产调用点**（`grep -rn "\.clickSend(" src/` 为 0）。
 *
 * 两边一对照就看出来了：守卫最密的那个函数不在调用链上，真正在链上的那个函数
 * 一行测试都没有。N59 是「照选择器写 fixture」，这一层是「照着死函数写测试」。
 * 抽出来的目的就是让**生产那段**终于能被 jsdom 摆进真实 DOM 里验。
 *
 * ## 它修掉的具体缺陷
 *
 * 旧实现：`if (button && !button.disabled) { button.click(); return; }`
 *
 * deepseek 的发送控件是 `div[role="button"]`，`div` 没有 `.disabled` 属性
 * ⇒ `button.disabled` 是 `undefined` ⇒ `!undefined === true` ⇒ **禁用判定恒为「可点」**。
 * 后果是空输入时照样去点一个带 `ds-button--disabled` 的控件，点不动就 `return`，
 * 连后面的 Enter 兜底都走不到。
 *
 * 现在统一走 `adapter-utils.isDisabled()`（原生 disabled / aria-disabled /
 * `ds-button--disabled` 三条都认）。
 *
 * ## 返回值
 *
 * 返回 `{ path, reason }`：`path` 是 `"button"` 或 `"enter"`。
 *
 * 这不是调试残留——历史上「点了按钮」与「敲了 Enter」在回执里长得一模一样，
 * 导致「按钮路径是否真的被执行」无法从回执判断（N64 收口时就卡在这里）。
 * 把路径显式返回出去，让调用方可以把它记进日志/回执。
 */

/**
 * 派发 Enter 键发送。
 *
 * 事件形状不能省：真机站点把 keydown 挂在祖先上监听，**不冒泡就收不到**；
 * 只给 `code` 不给 `key` 时，部分实现读 `event.key` 会拿到空串。
 *
 * @param {Document} document
 * @param {HTMLElement|null} input
 * @returns {boolean} 是否真的派发了
 */
function dispatchEnter(document, input) {
  if (!input) return false;
  const View = document.defaultView;
  if (!View || typeof View.KeyboardEvent !== "function") return false;
  input.dispatchEvent(
    new View.KeyboardEvent("keydown", {
      key: "Enter",
      code: "Enter",
      bubbles: true,
    }),
  );
  return true;
}

/**
 * 执行一次发送。
 *
 * 依赖全部注入，于是 jsdom 里可以把真机工件（含 `div[role="button"]` 形状）
 * 直接摆进去验，不必上真机、也不必用替身绕开真实结构。
 *
 * @param {object} deps
 * @param {Document} deps.document - 页面 document（JSDOM 里传 dom.window.document）
 * @param {{sendButton?: string[], chatInput?: string[]}} deps.config - 平台选择器配置
 * @param {(sels: string[]) => HTMLElement|null} deps.findElement - 通常是 adapter-utils.findElement
 * @param {(el: HTMLElement|null) => boolean} deps.isDisabled - 通常是 adapter-utils.isDisabled
 * @param {(ms: number) => Promise<void>} [deps.delay] - 可注入的等待（测试里可传 0）
 * @returns {Promise<{path: 'button'|'enter', reason: string, clicked: boolean, enterDispatched: boolean}>}
 */
export async function clickSendCore({
  document,
  config,
  findElement,
  isDisabled,
  delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  const button = findElement(config?.sendButton || []);

  if (button && !isDisabled(button)) {
    button.click();
    await delay(100);
    return {
      path: "button",
      reason: "button-clicked",
      clicked: true,
      enterDispatched: false,
    };
  }

  const input = findElement(config?.chatInput || []);
  const enterDispatched = dispatchEnter(document, input);

  return {
    path: "enter",
    reason: button ? "button-disabled" : "no-button",
    clicked: false,
    enterDispatched,
  };
}
