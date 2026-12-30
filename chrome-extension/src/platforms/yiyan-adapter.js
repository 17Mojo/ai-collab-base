/**
 * Yiyan Adapter (文心一言)
 * 百度文心一言 AI 平台适配器 — 完整实现 PlatformAdapter 接口
 */

import PlatformAdapter from "./adapter.js";
import {
  findElement,
  findElements,
  findVisibleElement,
  injectTextSmart,
  delay,
  isDisabled,
} from "./adapter-utils.js";

/** 文心一言选择器配置 */
const SELECTORS = {
  // 2026-11-11 只读 DOM 探测实证（/tmp/newchat-yiyan.json，yiyan.baidu.com）：
  //   div.new-dialog-container-plain > span.cos-line-clamp-1（文本「新对话」）
  // 外层容器带构建哈希类名，内层这个是稳定的语义类名，优先用内层。
  newChat: [".new-dialog-container-plain", ".new-dialog-container"],
  chatInput: [
    "textarea.ci-textarea",
    "textarea",
    'div[contenteditable="true"]',
    '[role="textbox"]',
    'input[type="text"]',
  ],
  sendButton: [
    // 🔧 2026-11-20 真机反推（sendbtn-discover + 定点探针，证据
    // collaboration/results/real-machine-runs/evidence/sendbtn-discover-2026-11-20.yiyan.json）：
    //   发送键是 **img#ci-submit-button-ai**，类名 `ci-submit-button-ai-active`，
    //   36×36，输入容器（818×138）右下角（rightGap=12 / bottomGap=12）。
    //   父元素 span.ci-submit-button，图标 src 是 `.../send-icon_1750678058000.svg`。
    //
    // 旧的四条模板选择器真机 **0 命中** —— 本站发送键是 <img>，既不是 button 也没有 send 类名。
    //
    // 注意与 yuanbao / kimi 不同：yiyan 的发送键**两态签名一致**（cursor 都是 pointer，
    // 没有 disabled 类名、没有 aria-disabled）。所以本站的禁用态无从判据，
    // 「空输入时不发」这条靠**发送前先看输入框里有没有字**来兜（见 clickSend）。
    "#ci-submit-button-ai",
    "img.ci-submit-button-ai-active",
    "span.ci-submit-button img",
  ],
  messageList: [
    // 🔧 2026-11-11 真机实测（已登录会话，wenxin.baidu.com/search/...）：
    // AI 回复容器是 `div.answer-container`，**每条 AI 回复恰好 1 个**
    // （实测 4 轮会话 = 4 个，文本 66/44/38/32 字）。
    // 旧三件套（[class*="message"] / [class*="response"] / .chat-item）在本站
    // 真实会话页 **0 命中** ⇒ `countGrew` 恒 false ⇒ 每次 Response timeout（243s）。
    //
    // 必须排在首位：findElements 是「按优先级取**第一个有命中**的选择器」。
    // 只收 AI 容器、**不收** human 气泡（`div.cs-question-bubble`）——否则
    // 发送后「最新一条」可能是用户自己刚发出去的 prompt，会被当成 AI 正文静默回填。
    "div.answer-container",
    "div.ai-entry",
    // 🔧 2026-11-11 18:0x：删掉 `[class*="message"]` / `[class*="response"]` /
    // `.chat-item` 三条兜底。它们在文心**新 UI** 上会恒命中 8 个「通知中心」
    // 元素（只读探测实证：message-center-container / message-panel-container-wrapper…），
    // 而 `div.answer-container` 在**发送前**为 0。
    //
    // 于是 findElements（按优先级取第一个有命中的选择器）在发送前返回 8（通知中心），
    // 回答落地后却改取 `div.answer-container` 返回 1 ⇒ countGrew = 1 > 8 恒 false
    // ⇒ 明明答完了还判 Response timeout，续等 4 个窗口共 243.6s 才失败。
    // 这不是「选择器没命中」，是**基准与回答取自两组不同的元素**。
    //
    // 宁可 0 命中（响亮地超时），也不要一个会跳变的假基准。
    // 真实气泡类名已在**已登录会话**里核过：/search/<id> 页上
    // div.answer-container = 1、div.ai-entry = 1，答案正文挂在
    // .cosd-markdown-content > .marklang > p.marklang-paragraph。
  ],
  // 正文链路：div.answer-container → div.ai-entry → div.cosd-markdown-content
  //            → div.marklang → p.marklang-paragraph
  // 去掉 '[class*="answer"]'：本站该选择器共 **45 个**命中（含 `_answer-history_`、
  // `cs-answer-hover-menu-container` 等嵌套/附属元素），取到的不一定是答案正文。
  messageContent: [".cosd-markdown-content", ".marklang", '[class*="content"]'],
  // typingIndicator 选择器来源：2026-11-04 零发送静态普查（站点 bundle 字面量级证据）。
  // main-130a629d.js（入口主包）：深度思考加载行是自定义元素 <thinking-loading>
  // （「正在思考」文本挂其上，标签名无哈希；仅流式生成期挂载，旧版中间停顿态已弃用）；
  // 纯文本答案的「生成中...」加载行是 text-loading（thinking-loading 同族兄弟）。
  // 生成中 = 状态盒出现「停止回答」按钮：answer-generate-state-button[data-module="stop"]
  // （类名与 data-module 均无哈希，module=stop 区分于发送按钮的 send/insert）。
  // aria 兜底：[class*="statusbox"] 容器内的 [role="button"][aria-label="停止回答"]。
  typingIndicator: [
    "thinking-loading",
    '[class*="thinking-loading"]',
    '[class*="text-loading"]',
    '.answer-generate-state-button[data-module="stop"]',
    '[class*="statusbox"] [role="button"][aria-label="停止回答"]',
  ],
};

/**
 * 文心一言平台适配器
 */
class YiyanAdapter extends PlatformAdapter {
  constructor() {
    super("yiyan.baidu.com");
    this.platformName = "文心一言";
    this.company = "Baidu (百度)";
    this.selectors = SELECTORS;
  }

  detect() {
    const hostname = window.location.hostname;
    // ★ 2026-12-28（N282）：站点已迁到 chat.baidu.com。
    //   detect() 是**页面侧**判定（内容脚本/探针用它认站点），
    //   不加新域名 ⇒ 迁移后 adapter 在新站上认不出来。
    return (
      hostname.includes("yiyan.baidu.com") ||
      hostname.includes("wenxin.baidu.com") ||
      hostname.includes("chat.baidu.com")
    );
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
   * 统一走 adapter-utils 的 findElements：messageList 里的**全部**选择器按优先级
   * 依次尝试（不只是前两个），一个都不命中时返回空集合。
   * @returns {Element[]}
   */
  getMessageList() {
    return findElements(this.selectors.messageList);
  }

  async injectText(text) {
    const input = this.getChatInput();
    if (!input) throw new Error("Yiyan: Chat input not found");

    await injectTextSmart(input, text);
    await delay(100);
  }

  async clickSend() {
    const button = this.getSendButton();
    if (button && !isDisabled(button)) {
      button.click();
      await delay(100);
      return;
    }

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
    // 打字指示器必须做可见性判定：真实站点空闲态会把这类元素留在 DOM 里
    // （display:none），按「存在即命中」判定会让 isTyping() 恒为 true。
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
      timeouts: { response: 60000, typing: 5000, input: 100 },
    };
  }
}

export { SELECTORS };
export default YiyanAdapter;
