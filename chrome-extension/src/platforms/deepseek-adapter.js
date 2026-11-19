/**
 * DeepSeek Adapter (深度求索)
 * DeepSeek AI 平台适配器 — 完整实现 PlatformAdapter 接口
 */

import PlatformAdapter from "./adapter.js";
import { findElement, findElements, findVisibleElement, injectTextSmart, delay, isDisabled } from "./adapter-utils.js";

/** DeepSeek 平台选择器配置 */
const SELECTORS = {
  chatInput: [
    "textarea",
    'div[contenteditable="true"]',
    '#chat-input',
    'textarea[placeholder*="message"]',
  ],
  /**
   * 发送按钮：**不是 `<button>`，是 `div[role="button"]`**（N60 工件到位后重写，2026-11-19）。
   *
   * 依据：`collaboration/results/real-machine-runs/evidence/deepseek-composer-2026-11-19.json`
   * （只读采集，`loggedIn:true`）。三条实测事实：
   *   ① 整页 `document.querySelectorAll("button").length === 0` —— 一个 `<button>` 都没有，
   *      所以此前那四条 `button[...]` 选择器（data-testid / aria-label*="Send" /
   *      aria-label*="发送" / class*="send"）**在结构上不可能命中**，不是漂移；
   *   ② 发送控件是 `div[role="button"]`，类名带一串设计系统语义类
   *      `ds-button ds-button--primary ds-button--filled ds-button--circle ...`
   *      （与 `_52c986b` 这类构建哈希**并存**）；
   *   ③ 它 34×34、位于输入框**内部右下角**（x=1192），空输入时带 `ds-button--disabled`。
   *
   * 三个条件缺一不可，理由都很具体：
   *   - `[role="button"]`：这是站点给它挂的可点击语义，也是此前**被记漏**的那一条
   *     （N54 原记「没有 role」，实际看的是箭头 `div.ds-icon`，它的父级才有 role）；
   *   - `--primary`：**分左右**。同一行左侧还有胶囊控件（附件等）
   *     带 `ds-button--iconLabelPrimary ds-button--icon ds-button--capsule`，
   *     只用 `ds-button` 会同时命中它；
   *   - `--circle`：发送是圆形主按钮；左侧那个是胶囊形。两条一起构成唯一性。
   *
   * ⚠️ `class*="ds-button--primary"` **不会**误命中 `ds-button--iconLabelPrimary`：
   * 后者在 `ds-button--` 之后接的是 `i`，子串不连续。
   *
   * 为什么保留 Enter 兜底：这条按钮路径是新接通的，站点随时可能改形状；
   * 按钮取不到、或带 `ds-button--disabled` 时仍回落到 Enter（见 `clickSend`）。
   * 两条路径都有单测与变异锚守着（`tests/deepseek-clicksend.test.mjs`）。
   */
  sendButton: [
    'div[role="button"][class*="ds-button--primary"][class*="ds-button--circle"]',
  ],
  // 🔧 2026-11-11 A/B 第 1 轮真机实测（evidence/L2-deepseek-auto-2026-11-11.ab-no-boundary.json）：
  // A 组在 step_5_boundary 判 Response timeout（723.7s = 4×180s + 3.7s），
  // 但同轮截图里 step_5 的提问气泡**和 AI 完整回答都在页面上** ⇒ 假超时。
  //
  // 只读诊断（evidence/deepseek-message-contract-probe-2026-11-11.json，历史会话页）：
  //   div.ds-message                        = 5（3 条 AI 回答 + 2 条 human 气泡）
  //   .ds-assistant-message-main-content   = 3（**正好每条 AI 回答一个**）
  //   [class*="message"]                   = 8（上面两组混在一起！）
  //
  // `findElements` 按优先级只取**第一个有命中的选择器**的整组元素，所以旧的
  // `[class*="message"]` 会把「消息卡」和「正文容器」混成一组：发送前的基准
  // 与回答落地后的计数不是同一批元素，虚拟列表一滚动就再也不增长，
  // `countGrew` 恒 false ⇒ AI 明明答完却一直等到超时（N24 文心同款假基准）。
  //
  // 只认 AI 正文容器：human 气泡出现时计数不动（不会把提示词当回复取走），
  // 新回答渲染时 +1，且 latestMessage 自身就命中 messageContent 的第一条
  // 选择器，正文干净。宁可落地页 0 命中（响亮地给出正确基准 0），
  // 也不要一个会跳组、会混进 human 气泡的假基准。
  messageList: [".ds-assistant-message-main-content"],
  messageContent: [
    ".ds-assistant-message-main-content",
    ".markdown",
    ".prose",
    '[class*="message-content"]',
    '[class*="content"]',
  ],
  // 🔧 2026-11-12 后续步骤①：B 组 available:false 的直接原因就在这里。
  //
  // ab3 四轮真机回执 L2-deepseek-auto-2026-11-12.ab3-with-boundary.json 的
  // sessionResets[0].reason 明写「adapter 没有声明 newChat 选择器」，
  // 3→3 / strategy:none / durationMs:4 ⇒ prefer 降级照发，那一轮按判据作废。
  // §19.7 的「待修 ②」当时只点了 longcat，F2 因此只补了 longcat，本站漏掉。
  //
  // 只读探针 evidence/new-session-probe-2026-11-11.deepseek-ab-diagnostic.json
  // 早就抓到了真入口：`<span>开启新对话</span>`，但它的形状决定了
  // **写不出稳定的 CSS 选择器**：
  //   - 自身无 class / id / aria / title / role / testid；
  //   - `clickableAncestor: null`（不是 button / a / [role=button]）；
  //   - 六层祖先全是构建期哈希类名（_5a8ac7a / dc1f7bee _4bcc731 /
  //     _7b40dad / b8812f16 a2f3d50e / dc04ec1d / c3ecdb44），下次发版即变。
  // 所以不写 `newChat` 选择器（写了也是猜），改用 adapter 级的精确文案逃生口：
  // 只在 `span` 里找 trim 后全等「开启新对话」的可见元素，且仍排除输入区。
  // 该逃生口**只有声明了它的 adapter 才启用**，不会把公共标签兜底放宽到 span/div，
  // longcat 的历史会话诱饵 div.conv-title「新对话」因此依然碰不到。
  //
  // ⚠️ 点击能否真的清空会话仍由 waitForSessionReset 的消息数下降判定；
  // 点不动就如实 available:false，绝不假装重置。真机未验（冻结站，需授权重跑）。
  newChatText: {
    selector: "span",
    texts: ["开启新对话"],
  },
  // 🔧 2026-11-18 实测（真机全量 L2，step_5 稳定复现 723.44s 假超时）：
  // 这里原本第一条是 `[class*="loading"]`，它把**联网搜索的来源站点图标**当成「正在生成」。
  //
  //   页面现象：step_5「写边界标注」那一步触发了联网搜索（截图里有「搜索到 23 个网页」
  //   与引用角标），于是页面渲染出 6 个来源站点 logo 占位：
  //     <div class="site_logo_loading site_logo_fallback" style="width:16px;height:16px">
  //   class 里带 loading ⇒ findVisibleElement(['[class*="loading"]']) 命中 ⇒
  //   isTyping() **恒为 true** ⇒ handleWaitForResponse 的 `state.ready && !isTyping()`
  //   永远不成立 ⇒ 白等 4×180s。截图同期证明 AI 回答早已完整落在页面上。
  //
  // 为什么删掉而不是改成 `:not([class*="site_logo"])`：那只是把今天的哈希类名
  // 钉进选择器，站点下次改版就复发。宽通配 `[class*="..."]` 误命中界面外壳
  // 是这个项目反复踩的同一个坑（文心命中通知中心、元宝命中新建按钮）。
  //
  // 删掉后靠什么判忙闲：stopButton（生成中才出现的停止按钮）+ generating +
  // .typing-indicator + 等待循环里的 8 秒正文稳定窗。真机上这三条在空闲态
  // 实测均 0 命中，所以 step_2/3/4 本来就是走「稳定窗」这条路成功的；
  // 删掉宽通配不引入「太早成功」，只是把 step_5 拉回与前 3 步同样的路径。
  // 宁可少一个信号，也不要一个恒为 true 的忙闲判定——后者让每一步都必然超时。
  typingIndicator: [
    '[class*="generating"]',
    ".typing-indicator",
  ],
  stopButton: [
    'button[aria-label="Stop generating"]',
    'button[aria-label="Stop"]',
  ],
};

/**
 * 按钮是否禁用 —— 已抽到 `adapter-utils.js` 的 `isDisabled()`（2026-11-19，N65）。
 *
 * 抽出去的原因不是「复用好看」：生产发送路径是 `content-script.js` 的
 * `handleClickSend()`，**不是本文件的 `clickSend()`**（后者在 src/ 里没有任何
 * 生产调用点，只有单测在调）。禁用一个判据、实现两份，就会出现
 * 「本文件判得对、生产路径判得不对」——而单测全绿。这正是 N65 记的那件事：
 * 旧的生产路径写的是 `!button.disabled`，对 div 恒真。
 *
 * 现在两处共用同一个实现，改一处即两处生效。
 */

/**
 * DeepSeek AI 平台适配器
 */
class DeepSeekAdapter extends PlatformAdapter {
  constructor() {
    super("chat.deepseek.com");
    this.platformName = "DeepSeek";
    this.company = "DeepSeek (深度求索)";
    this.selectors = SELECTORS;
  }

  detect() {
    return window.location.hostname.includes("chat.deepseek.com");
  }

  getChatInput() {
    return findElement(this.selectors.chatInput);
  }

  getSendButton() {
    return findElement(this.selectors.sendButton);
  }

  /**
   * 获取消息列表
   *
   * 统一走 adapter-utils 的 findElements。旧实现在这里回退到「页面上的全部 div」，
   * 实测那会把 div 总数当成消息数（真机 Gemini 上读到 104），并连带让基于计数的
   * 等待逻辑失真——此处返回空集合，与其余 adapter 行为一致。
   * @returns {Element[]}
   */
  getMessageList() {
    return findElements(this.selectors.messageList);
  }

  async injectText(text) {
    const input = this.getChatInput();
    if (!input) throw new Error("DeepSeek: Chat input not found");

    await injectTextSmart(input, text);
    await delay(100);
  }

  /**
   * 发送。顺序是「有按钮就点、禁用或没有就按 Enter」。
   *
   * ## ⚠️ 这个函数不是生产路径（N65，2026-11-19）
   *
   * 生产链路是：`pack-executor` 发 `SEND_TO_AI` → `content-script.js`
   * `handleSendToAI()` → `handleInjectText()` + `handleClickSend()`。
   * `handleClickSend()` 自己读 `currentConfig.sendButton`（就是本文件的
   * `SELECTORS`）并自己点，**从不调用这里**。`grep -rn "\.clickSend(" src/`
   * 只有 0 个生产调用点，7 个调用点全在 `tests/`。
   *
   * 也就是说：本方法的历史角色是「接口形状 + 单测载体」，不是运行时实现。
   * 2026-11-19 N64 把选择器接通时，改动落在本文件；真正生效的其实是
   * `SELECTORS`（被 content-script 读走），而本方法的 `isDisabled` 守卫
   * 在生产里**一行都没跑过**——`handleClickSend()` 当时写的是 `!button.disabled`。
   * 这件事已按 N65 修掉（两处现在共用 `adapter-utils.isDisabled`）。
   *
   * 留着它而不删，是因为 `PlatformAdapter` 的接口要求实现它，且它是
   * 「同一语义的第二份表述」——两份表述必须一致，所以
   * `tests/send-control.test.mjs` 里有条结构性断言：两边都得调共享判据。
   *
   * ## Enter 事件的形状不能省
   *
   * 真机站点把 keydown 挂在祖先上监听，不冒泡就收不到；只给 `code` 不给 `key` 时，
   * 部分实现读 `event.key` 会拿到空串。这两个属性是被历史 L2 回执（消息确实发出去了）
   * 间接验证过的最小集合，单测把事件形状钉住了——删任何一个都会红。
   */
  async clickSend() {
    const button = this.getSendButton();
    if (button && !isDisabled(button)) {
      button.click();
      await delay(100);
      return;
    }

    // fallback: Enter 键发送
    // 触发条件有三：没有按钮、按钮被禁用、站点改形状导致选择器取不到。
    // 2026-11-19 接通按钮路径之后这条**仍然是必需的兜底**，别当死代码删——
    // 真机 8/8 的历史回执全是它发出去的。
    const input = this.getChatInput();
    if (input) {
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          code: "Enter",
          bubbles: true,
        }),
      );
    }
  }

  isTyping() {
    // 检查停止按钮（生成中才可见）
    const stopButton = findVisibleElement(this.selectors.stopButton);
    if (stopButton) return true;

    return findVisibleElement(this.selectors.typingIndicator) !== null;
  }

    _extractContent(element) {
    if (!element) return "";
    for (const sel of this.selectors.messageContent) {
      const el = element.querySelector(sel);
      if (el) return el.textContent.trim();
    }
    return element.textContent?.trim() || "";
  }

  getConfig() {
    return {
      platformId: this.platformId,
      selectors: this.selectors,
      // 🔧 2026-11-11 实测（RMR-2026-11-11-01）：多轮会话下本站单步响应会突破 60s
      // —— step_2/3/4 各约 10s 成功，step_5 用了 132.7s，step_6 四次 60s 全超时。
      // 取回链路本身**有效**（前 5 步都取到了真正文），卡的是单次等待上限。
      // ⇒ 放到 180s 容纳长响应。这是 per-adapter 上限，不改公共判据。
      timeouts: { response: 180000, typing: 5000, input: 100 },
    };
  }
}

export { SELECTORS };
export default DeepSeekAdapter;
