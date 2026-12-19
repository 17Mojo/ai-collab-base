/**
 * Duck.ai Adapter (duck.ai)
 *
 * 2026-11-28 只读 DOM 探测 + 一次短消息提交的结构（证据见
 * RESULT-DUCK-AI-ADD-GEMINI-REMOVE-2026-11-28.md）。真机取证事实：
 *   - hostname = duck.ai，无需登录；
 *   - 输入框是 textarea[name="user-prompt"][aria-label="Ask anything privately"]，
 *     另有稳定 testid `duckai-chat-input`；
 *   - 发送按钮是 button[type="submit"][aria-label="Ask"]，空输入 disabled、
 *     填入后 enabled（实测）；
 *   - 停止按钮是 button[aria-label="Stop generating"]；
 *   - 用户消息容器是 [data-testid="user-message"]。
 *
 * 2026-12-01 真机（zh-CN，真实短消息已落地）：
 *   - 发送键 aria-label 本地化为「发送」，稳定锚是 `button[type="submit"]`；
 *   - 停止键为「停止生成」；
 *   - AI 回复卡没有 data-testid，卡内有 `[data-testid="feedback-prompt"]`
 *     与「复制到剪贴板」按钮；正文容器带 `whitespace-normal` 工具类。
 *   本 adapter 的回复侧选择器按这份真机结构取证，见 `getMessageList()`。
 *
 * class 全是构建期哈希（Pjdc_gGEjnjd_NraQ4DV 等），下次发版即变，
 * 一律不作为主选择器。
 */

import PlatformAdapter from "./adapter.js";
import {
  findElement,
  findElements,
  findVisibleElement,
  injectTextSmart,
  delay,
} from "./adapter-utils.js";

const SELECTORS = {
  chatInput: [
    'textarea[name="user-prompt"]',
    '[data-testid="duckai-chat-input"]',
    'textarea[aria-label="Ask anything privately"]',
  ],
  sendButton: [
    'button[type="submit"][aria-label="Ask"]',
    'button[aria-label="Ask"]',
    // 2026-12-01 真机：duck.ai 在 zh-CN 界面把 aria-label 本地化成「发送」。
    // 只认英文 Ask 会找不到发送键，回车也提交不了。优先按 type=submit 兜底，
    // 它不随界面语言变化；aria 中文只作为更明确的同义项。
    'button[type="submit"][aria-label="发送"]',
    'button[aria-label="发送"]',
    'button[type="submit"]',
  ],
  // 消息列表 = **只装 AI 回复**。
  //
  // 🔧 2026-11-29（H-09）：此前这里的第一项是 `[data-testid="user-message"]`
  // （用户自己发的那条），注释理由是「至少保证发出去的那条能被看到」。那个
  // 取舍的代价是致命的：`findElements` 的语义是**按优先级取第一个有命中的
  // 选择器整组返回**（adapter-utils.js:228-237）⇒ 只要页面上有用户消息，
  // 这一个选择器就命中 ⇒ 后面两个回复侧候选**永远不被查询** ⇒
  // `getLatestMessage()` 恒等于用户自己那条 ⇒ `extractMessage()` 把
  // **用户的提示词**当成 AI 回复返回。
  //
  // 实测（jsdom 探针，同页放 user-message + assistant-message）：
  //   getMessageList() 返回 1 条（只有 user-message）、AI 回复未进入列表、
  //   extractMessage() 返回「我的第一条提问…」。把 assistant 候选取到最前
  //   之后同一条探针立刻取回「这是 AI 的回复正文」⇒ 根因就是顺序。
  //
  // 契约依据：deepseek fixture 里早已写明 `data-role="user-message"`
  // **永远不该被 getMessageList() 计入**；本条此前违反了这条契约。
  //
  // 移除后若无 assistant 容器命中 ⇒ 列表为空 ⇒ `countGrew` 恒 false ⇒
  // 如实等到超时（文案见 waitLabel）。**诚实失败优于静默取错**：取回用户
  // 自己的提问会让产物被污染、界面却报成功，那比明确报错坏得多。
  messageList: [
    '[data-testid*="assistant-message"]',
    '[data-testid*="ai-message"]',
    // 2026-12-01 真机：AI 回复卡本身没有 testid；它稳定地是
    // `[data-testid="user-message"]` 的下一个兄弟 div。生产链只吃
    // SELECTORS（不持有 adapter 实例），所以这条必须写进选择器本身。
    '[data-testid="user-message"] + div',
  ],
  // 正文：优先 markdown 容器（干净）。
  //
  // 🔧 2026-11-29（H-10）：此前第二项是通用 `p`，而 `extractMessageContent`
  // 用 `querySelector`（只取第一个匹配）⇒ 多段回复被**截断成第一段**。
  // 实测：三段回复只取回「第一段：这是 AI 回复的开头。」，第二、三段丢失。
  // 删掉 `p`：宁可返回空串让等待继续（adapter-utils.js:655-660 的契约），
  // 也不返回一个「看起来完整、实际被腰斩」的答案。
  //
  // 末项 assistant 整卡是**未取证状态下的保守兜底**：有内容总比超时好，
  // 但整卡 textContent 可能带复制/赞踩等按钮文字（N14 抽取污染的同型风险）。
  // 真机取证到回复侧容器后，应把这一项收紧或删掉。
  // 用户自己发的消息容器（只用于「同一提示词是否重复发送」的检测，
  // **不参与** messageList 的回复计数/抽取；messageList 的顺序约束见上方注释）。
  // 2026-12-18 刷新重复发送缺陷：同一提示词出现 2 条 user-message 即重复。
  userMessageList: ['[data-testid="user-message"]'],
  messageContent: [
    '[class*="markdown"]',
    // 2026-12-01 真机：duck.ai 的回复正文容器没有 markdown class，实际是
    // `space-y-4 whitespace-normal ...`。用工具类而不是构建哈希 class。
    '[class*="whitespace-normal"]',
    '[data-testid*="assistant-message"]',
  ],
  stopButton: [
    'button[aria-label="Stop generating"]',
    'button[aria-label="停止生成"]',
  ],
  typingIndicator: [
    'button[aria-label="Stop generating"]',
    'button[aria-label="停止生成"]',
  ],
};

class DuckAdapter extends PlatformAdapter {
  constructor() {
    super("duck.ai");
    this.platformName = "Duck.ai";
    this.company = "DuckDuckGo";
    this.selectors = SELECTORS;
    /**
     * 回复路径是否经过真机取证。
     *
     * 🔧 2026-11-29（H-09）：这个标记此前是**装饰性的**——注释写着「供测试/
     * 回执读取」，但全仓没有任何代码读它（grep 只命中赋值处）。一个不产生
     * 任何行为的「风险标注」等于没有护栏。现在它由 `waitLabel` 消费：
     * 未取证时超时文案会写明「回复路径未验证」，用户不会再把原因误读成
     * 「站点慢」。
     *
     * ✅ 2026-12-01：真机短消息「请只回复：测试通过」已由生产 SEND_TO_AI
     * 取回「测试通过」，回复侧容器与正文抽取完成取证，标记置 true，
     * 同步从 wait-policy 的未验证白名单移除。
     */
    this.replyPathVerified = true;
  }

  /**
   * 等待失败的文案前缀（覆写基类）。
   *
   * 让 `replyPathVerified` 真正影响用户可见的输出，而不是只躺在字段里。
   */
  get waitLabel() {
    return this.replyPathVerified
      ? this.platformId
      : `${this.platformId}（回复路径未验证）`;
  }

  detect() {
    return window.location.hostname === "duck.ai" || window.location.hostname.endsWith(".duck.ai");
  }

  getChatInput() {
    return findElement(this.selectors.chatInput);
  }

  getSendButton() {
    return findElement(this.selectors.sendButton);
  }

  getMessageList() {
    // 与生产链同一份语义：只读 SELECTORS，不在这里另写结构遍历。
    return findElements(this.selectors.messageList);
  }

  isTyping() {
    // 停止按钮生成中才可见；空闲态留在 DOM 但 display:none，必须做可见性判定。
    return findVisibleElement(this.selectors.stopButton) !== null;
  }

  async injectText(text) {
    const input = this.getChatInput();
    if (!input) throw new Error("Duck.ai: Chat input not found");
    await injectTextSmart(input, text);
    await delay(100);
  }

  // clickSend 不再覆写：继承基类（委托 clickSendCore，与生产同一份实现）。
  //
  // 🔧 2026-11-30（H-19）：此前这里是「按钮可用就点、否则 throw」——
  // 与生产不一致：生产的 clickSendCore 在按钮禁用/不存在时**回退派发 Enter**，
  // 而不是抛错。抛错会把「按钮暂时禁用」变成「直接失败」，而那其实还能发出去。
  // 实测（duck fixture，按钮带 disabled）：影子 throw，生产 enter/button-disabled。

  getConfig() {
    return {
      platformId: this.platformId,
      selectors: this.selectors,
      timeouts: { response: 180000, typing: 5000, input: 100 },
    };
  }
}

export { SELECTORS };
export default DuckAdapter;
