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
 * ⚠️ 回复容器**未取证**：两次真实提交都返回站点错误
 *   "Duck.ai is temporarily unavailable"（匿名码 84f2），AI 回复没有落地，
 *   因此 messageList / messageContent 里的回复侧选择器是**保守候选**，
 *   不是真机验证过的事实。站点恢复后必须补一次真机回复取证再收紧。
 *   在此之前本 adapter 的「取回回复」能力标记为待验，不声称可用。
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
  isDisabled,
} from "./adapter-utils.js";

const SELECTORS = {
  chatInput: [
    'textarea[name="user-prompt"]',
    '[data-testid="duckai-chat-input"]',
    'textarea[aria-label="Ask anything privately"]',
  ],
  sendButton: ['button[type="submit"][aria-label="Ask"]', 'button[aria-label="Ask"]'],
  // 用户消息是已取证的稳定 testid；回复侧是保守候选（见文件头 ⚠️）。
  // findElements 按优先级取第一个有命中的选择器整组——先用已取证的用户消息，
  // 至少保证「发出去的那条」能被看到；回复容器待真机确认后再补到最前。
  messageList: [
    '[data-testid="user-message"]',
    '[data-testid*="assistant-message"]',
    '[data-testid*="ai-message"]',
  ],
  messageContent: ['[data-testid="user-message"]', "p", '[class*="markdown"]'],
  stopButton: ['button[aria-label="Stop generating"]'],
  typingIndicator: ['button[aria-label="Stop generating"]'],
};

class DuckAdapter extends PlatformAdapter {
  constructor() {
    super("duck.ai");
    this.platformName = "Duck.ai";
    this.company = "DuckDuckGo";
    this.selectors = SELECTORS;
    /** 回复容器未真机取证（站点 84f2），供测试/回执读取，不参与判定。 */
    this.replyPathVerified = false;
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

  async clickSend() {
    const button = this.getSendButton();
    if (button && !isDisabled(button)) {
      button.click();
      await delay(100);
      return;
    }
    throw new Error("Duck.ai: Send button not available");
  }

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
