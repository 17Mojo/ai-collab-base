/**
 * UI 状态契约 —— 把隐式状态显式化，但**不改变任何状态转换逻辑**。
 *
 * ## 为什么要这一层
 *
 * 应用里有 20 多处隐式状态机：状态散落在 boolean 组合、`dataset.state`、
 * class 名、按钮 `disabled` 和中文文案里。同一件事有多个真相源，靠手工同步。
 * 平台就绪态是其中最糟的一处 —— 同一状态被 6 个载体持有：
 *
 *   `platformStates` Map · `badge.dataset.state` · `checkbox.checked`
 *   `button.hidden/textContent` · CSS · 探测回执
 *
 * 而「检测中」这一态**根本不在枚举里**：初始渲染时写
 * `dataset.state='unknown'` + `textContent='检测中…'`，于是
 * ① 智能体读 dataset 得到「未知」，读文案得到「检测中」，两个答案；
 * ② CSS 没有这一态的样式，用户看不出正在探测；
 * ③ `closed`/`unknown` 也没有视觉差别，语义不同却长得一样。
 *
 * ## 这层做什么 / 不做什么
 *
 * **做**：定义唯一枚举；把「回执 → 状态」的投影集中到一个可单测的函数；
 * 让 DOM 成为投影而非真相源；给智能体一个只读的结构化快照。
 *
 * **不做**：不改按钮门控规则、不改默认勾选规则、不改现有文案语义、
 * 不动其他状态机。这一版只在平台就绪态上做成样板 —— 先证明契约本身
 * 不会弄坏东西，再谈迁移其余状态机。
 *
 * ⚠️ 项目里另有 `src/content/content-script.js` 的 `isTyping` 等 DOM 派生状态，
 * 那些是**站点**的状态，不由本模块负责。
 */
(function (global) {
  "use strict";

  /**
   * 平台就绪态的唯一枚举。
   *
   * 前四态与原 `platformStateKeyOf()` 的返回值**逐字相同**，
   * 第五态 `detecting` 是新增的真枚举（此前只存在于文案里）。
   */
  const PlatformState = Object.freeze({
    DETECTING: "detecting",
    CLOSED: "closed",
    LOGIN_NEEDED: "login-needed",
    LOGGED_IN: "logged-in",
    UNKNOWN: "unknown",
  });

  /** 文案表：DOM 只是投影，文案与 `dataset.state` 必须同源。 */
  const PLATFORM_STATE_TEXT = Object.freeze({
    detecting: "检测中…",
    closed: "未打开",
    "login-needed": "未登录",
    "logged-in": "已登录",
    unknown: "状态未知",
  });

  /**
   * 探测回执 → 状态。**与旧 `platformStateKeyOf()` 规则完全一致**，
   * 唯一差别：`st` 为空（还没收到回执）时返回 `detecting` 而不是 `closed`。
   *
   * 这个差别是刻意的：旧函数把「还没探测」和「探测到没开标签页」都压成
   * `closed`（见旧注释「if (!st || !st.opened) return 'closed'」），
   * 而渲染时又靠「写出'检测中…'」把两者分开 —— 于是状态和文案分叉。
   *
   * ⚠️ `detecting` **只适用于初始渲染**（调用方显式传 null）。一旦探测回执
   * 已到达，Map 里查不到某平台必须显式构造 `{ opened: false }` 再传进来，
   * 不能把 `undefined` 原样丢给它 —— 那会让徽标在探测结束后永远停在
   * 「检测中…」（N180 回归）。接线处见 `popup.js: applyPlatformStates`。
   *
   * @param {object|null|undefined} st 探测回执
   * @returns {string} {@link PlatformState} 之一
   */
  function projectPlatformState(st) {
    if (!st) return PlatformState.DETECTING;
    if (!st.opened) return PlatformState.CLOSED;
    if (st.loggedIn === true) return PlatformState.LOGGED_IN;
    if (st.loggedIn === false) return PlatformState.LOGIN_NEEDED;
    return PlatformState.UNKNOWN;
  }

  /**
   * 可读的判定理由。**不参与判定**，只给 `title` 和 AX 快照用。
   *
   * 关键：`loggedIn: null` 在三层里各被解释一次（未探测 / 探测失败 /
   * 不是聊天页）。这里把它压成两档，并保留 `signal` 作为机器可读的细原因。
   */
  function platformReason(st, state) {
    if (state === PlatformState.DETECTING) return "尚未收到探测回执";
    if (state === PlatformState.CLOSED) return "没有该平台的标签页";
    if (state === PlatformState.UNKNOWN) {
      return st?.signal ? `探测结果无法判定（${st.signal}）` : "探测结果无法判定";
    }
    return st?.signal ? `判定依据：${st.signal}` : "";
  }

  /**
   * 把状态投影到徽标 DOM。**DOM 不再是真相源，只是投影**。
   *
   * 文案、dataset、title 三处一次写完 —— 旧代码里它们是分开写的，
   * 于是「检测中」可以在 dataset 仍为 unknown 时出现。
   *
   * @param {Element} badge
   * @param {object|null|undefined} st 原始回执（null = 尚未探测）
   * @returns {string} 写入的状态
   */
  function renderPlatformBadge(badge, st) {
    const state = projectPlatformState(st);
    badge.dataset.state = state;
    badge.textContent = PLATFORM_STATE_TEXT[state];
    const reason = platformReason(st, state);
    const evidence = st?.evidence ? String(st.evidence) : "";
    const title = [reason, evidence].filter(Boolean).join(" · ");
    if (title) badge.title = title;
    else badge.removeAttribute("title");
    return state;
  }

  /**
   * AX（智能体体验）：**只读**结构化快照。
   *
   * 智能体不该去读中文文案再反推状态 —— 文案一改，判断就失效（本项目
   * 已有多次「靠 #status 文案判 PASS」的教训）。这里直接从 Map 这个真相源
   * 生成快照，`state` / `reason` / `signal` 都是稳定字段。
   *
   * `selected` 从 DOM 读，因为那是**用户的决定**，不是系统判定 —— 两者
   * 必须分开，混成一个字段会让智能体分不清「能用」和「用户勾了」。
   *
   * @param {Map<string, object>} states platformStates
   * @param {Document|Element} [root] 用于读勾选状态的根节点
   * @returns {{platforms: Array<object>}}
   */
  function snapshot(states, root) {
    const platforms = [];
    if (!states || typeof states.forEach !== "function") return { platforms };
    states.forEach((st, id) => {
      const state = projectPlatformState(st);
      let selected = null;
      if (root && typeof root.querySelector === "function") {
        const cb = root.querySelector(`.platform-row[data-platform="${id}"] input[data-platform]`);
        if (cb) selected = !!cb.checked;
      }
      platforms.push({
        platformId: id,
        state,
        reason: platformReason(st, state),
        signal: st?.signal || null,
        selected,
      });
    });
    return { platforms };
  }

  const api = Object.freeze({
    PlatformState,
    PLATFORM_STATE_TEXT,
    projectPlatformState,
    platformReason,
    renderPlatformBadge,
    snapshot,
  });

  global.UIState = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
