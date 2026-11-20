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
 *
 * ## 最后一次发送也留在这里（N67）
 *
 * 光返回不够：`handleClickSend()` 拿到返回值后，`GET_PAGE_STATE` 与 L2 回执都取不到它
 * （信息止步于浏览器 console）。所以这里额外保存一份模块级记录，由 `getLastSend()` 取用、
 * 由 `getPageState()` 转出、由 L2 落进回执。
 *
 * **为什么存在这个模块而不是原样挂回 content-script**：content-script 直接摸全局
 * `document` 与 `chrome.*`，node:test 里加载不了。放在这里，`getLastSend()` 的行为
 * 就能在 jsdom 里断言（见 tests/send-control.test.mjs）。
 */

/**
 * 最近一次发送的记录。`null` 表示本页还没发过。
 *
 * 刻意**不**在页面加载时预置成 `{path:'enter'}` 之类的默认值：那会把「没采到」
 * 伪装成「走了兜底」，比缺字段更难查。空就是空。
 */
let lastSend = null;

/**
 * 本页累计走了多少条路（N67）。
 *
 * 为什么光有 `lastSend` 不够：一次 Pack 会连发 8 轮，只记最后一条回答不了
 * 「这 8 轮里有几轮是硬点按钮、几轮已经落到 Enter 兜底」。
 * 而**兜底比例**恰好是站点改版最早的可观测信号——从 0/8 变成 1/8 就该警觉了。
 *
 * `since` 是**第一次**发送的时刻（不是最后一次），用来判断这份计数是不是本轮积累的：
 * 页面不刷新时模块状态会一直留着，上一轮的计数会冒充本轮。
 */
let sendTally = { button: 0, enter: 0, since: null };

/**
 * @returns {{path: 'button'|'enter', reason: string, clicked: boolean, enterDispatched: boolean, at: number}|null}
 */
export function getLastSend() {
  return lastSend;
}

/**
 * @returns {{button: number, enter: number, total: number, since: number|null}}
 */
export function getSendTally() {
  return {
    button: sendTally.button,
    enter: sendTally.enter,
    total: sendTally.button + sendTally.enter,
    since: sendTally.since,
  };
}

/** 仅供测试使用：把记录清回「本页还没发过」。 */
export function resetLastSend() {
  lastSend = null;
  sendTally = { button: 0, enter: 0, since: null };
}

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
  const result = await decideAndSend({ document, config, findElement, isDisabled, delay });

  // 记录放在**唯一**的出口上，而不是两个 return 里各写一遍：
  // 两处各写迟早会漏掉一处（历史上「Enter 兜底没有测试」就是这么来的）。
  const at = Date.now();
  lastSend = { ...result, at };
  if (sendTally.since === null) sendTally.since = at;
  sendTally[result.path] += 1;
  return result;
}

/**
 * 真正做判断与动作的部分。**不写 lastSend** —— 记录由调用方在出口统一做，
 * 这样「记录」这件事只有一处，测试也能分开验。
 */
async function decideAndSend({ document, config, findElement, isDisabled, delay }) {
  const button = findElement(config?.sendButton || []);

  // ── 判定顺序：先看按钮自身状态，再看输入框有没有字 ──────────────
  //
  // 为什么是这个顺序（2026-11-20 修正）：
  //   「按钮找到了但禁用」（button-disabled）比「输入框是空的」（composer-empty）
  //   **信息量更大** —— 前者说明选择器是通的、站点认得这个控件；
  //   后者可能只是"我还没注入文字"。
  //   两者同时成立时（yuanbao / kimi 的空态就是这样：控件带 disabled 类名，
  //   而 fixture 里输入框也是空的），先报 button-disabled 才不会把
  //   「按钮路径通不通」这个信息盖掉。
  //
  // 空输入守卫的意义在**按钮没写禁用态**的站（yiyan）：它的发送键两态签名一致，
  // `isDisabled()` 恒返回 false ⇒ 没有这道守卫就会去点一个点不动的假按钮，
  // 而回执还会记成 `path:"button"`，看起来"按钮路径跑通了"。
  if (button && isDisabled(button)) {
    const input0 = findElement(config?.chatInput || []);
    const enterDispatched = dispatchEnter(document, input0);
    return {
      path: "enter",
      reason: "button-disabled",
      clicked: false,
      enterDispatched,
    };
  }

  const input = findElement(config?.chatInput || []);
  if (input && !composerHasText(input)) {
    return {
      path: "enter",
      reason: "composer-empty",
      clicked: false,
      enterDispatched: false,
    };
  }

  if (button) {
    button.click();
    await delay(100);
    return {
      path: "button",
      reason: "button-clicked",
      clicked: true,
      enterDispatched: false,
    };
  }

  const enterDispatched = dispatchEnter(document, input);

  return {
    path: "enter",
    reason: "no-button",
    clicked: false,
    enterDispatched,
  };
}

/**
 * 输入框当前有没有文字。
 *
 * 要同时认三种形态：`textarea`/`input` 的 `value`、contenteditable 的 `textContent`、
 * 以及部分站点的 `innerText`（jsdom 里 `innerText` 可能没有，退回 `textContent`）。
 */
function composerHasText(input) {
  if (!input) return false;
  if (typeof input.value === "string") return input.value.trim() !== "";
  const text = input.textContent ?? input.innerText ?? "";
  return String(text).trim() !== "";
}
