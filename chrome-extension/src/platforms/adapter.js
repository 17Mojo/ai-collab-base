/**
 * Platform Adapter Interface
 * 所有平台适配器必须实现此接口
 */
import { extractMessageContent, waitForResponseGeneric, findElement, isDisabled } from './adapter-utils.js';
import { STABLE_MS_DEFAULT } from '../utils/wait-policy.js';
// 发送动作的**生产实现**（N65 起，content-script 唯一使用的那一份）。
// adapter 的 clickSend 委托它，而不是各写一份——见 clickSend 的注释。
import { clickSendCore } from '../content/send-control.js';
import { getSessionCapability } from './session-capabilities.js';

class PlatformAdapter {
  /**
   * @param {string} platformId - 平台标识符
   */
  constructor(platformId) {
    this.platformId = platformId;
  }

  /**
   * 本站点的会话能力声明（单一事实源：`session-capabilities.js`）。
   *
   * 每个适配器按自己的 `platformId` 从同一张矩阵取值，不另写一份——
   * 这样执行器生成警告、内容脚本回报 `verified`、测试核对时看的都是同一份声明。
   *
   * @returns {Readonly<import('./session-capabilities.js').SessionCapability>}
   */
  getSessionCapability() {
    return getSessionCapability(this.platformId);
  }

  /**
   * 会话能力声明的实例属性访问器（便于测试/排查直接读 adapter.sessionCapability）。
   * @returns {Readonly<import('./session-capabilities.js').SessionCapability>}
   */
  get sessionCapability() {
    return this.getSessionCapability();
  }

  /**
   * 检测当前页面是否匹配此平台
   * @returns {boolean}
   */
  detect() {
    throw new Error('detect() must be implemented');
  }

  /**
   * 获取聊天输入框
   * @returns {HTMLElement|null}
   */
  getChatInput() {
    throw new Error('getChatInput() must be implemented');
  }

  /**
   * 获取发送按钮
   * @returns {HTMLElement|null}
   */
  getSendButton() {
    throw new Error('getSendButton() must be implemented');
  }

  /**
   * 获取消息列表
   * @returns {NodeList}
   */
  getMessageList() {
    throw new Error('getMessageList() must be implemented');
  }

  /**
   * 获取最新消息
   * @returns {HTMLElement|null}
   */
  getLatestMessage() {
    const messages = this.getMessageList();
    return messages.length > 0 ? messages[messages.length - 1] : null;
  }

  /**
   * 注入文本到输入框
   * @param {string} text
   * @returns {Promise<void>}
   */
  async injectText(text) {
    throw new Error('injectText() must be implemented');
  }

  /**
   * 点击发送按钮（**委托生产实现**，2026-11-30 / H-19）。
   *
   * ## 为什么是委托，不是各写一份
   *
   * 生产链（content-script）从来**不调用** adapter 的 clickSend，它自己调
   * `send-control.js` 的 `clickSendCore`（N65 起，那是唯一在跑的发送实现）。
   * 于是这里此前是 10 个平台各写一份的「影子实现」——而影子会漂：
   *
   * 2026-11-30 实测（同 fixture × 空/有内容 两场景，比对真实 DOM 行为）：
   * 20 个场景里 17 个影子与生产一致，但有 2 个平台 3 个场景**不一致**：
   *   - duck.ai：按钮禁用时影子**直接抛错**，而生产回退派发 Enter；
   *   - stepfun：空输入框时影子**照点**（点了也是假动作，回执还会记成
   *     button-clicked），生产有 composer-empty 守卫、不动作。
   *
   * 这两处都不影响生产（生产不调它们），但它们让「适配器测试全绿」这句话
   * 变得不可信——测试绿的是影子，不是用户实际跑的那条路。
   *
   * ⇒ 基类改为直接委托 `clickSendCore`：**一份实现，永不漂移**。
   *   新平台不需要再覆写 clickSend，默认就与生产一致。
   *   已有覆写中与生产一致的（deepseek 等 8 个）暂留，由
   *   `tests/adapter-click-send-parity.test.mjs` 这条棘轮测试逐个钉住；
   *   一旦哪个覆写漂了，那条测试立刻红。
   *
   * @returns {Promise<{path: 'button'|'enter', reason: string, clicked: boolean, enterDispatched: boolean}>}
   */
  async clickSend() {
    return clickSendCore({
      // jsdom / 后台上下文里 document 可能不在全局，按需取。
      document: typeof document !== 'undefined' ? document : globalThis.document,
      config: this.selectors || {},
      findElement,
      isDisabled,
      delay: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    });
  }

  /**
   * 取某条消息的正文。
   *
   * 子类可提供 `_extractContent(element)` 覆写（7 个平台有自己的抽取细节）；
   * 没有覆写时走 extractMessageContent 的「自身→后代→空串」契约
   * （不许全卡 textContent 回退，台账 N14 抽取污染）。
   *
   * @param {HTMLElement|null} element
   * @returns {string}
   */
  extractMessage(element) {
    if (typeof this._extractContent === 'function') return this._extractContent(element);
    return extractMessageContent(element, this.selectors?.messageContent || []);
  }

  /**
   * 等待失败的文案前缀。
   *
   * 默认就是 platformId。子类**只在需要限定语时**才覆写（例：duck.ai 的
   * 回复路径未真机取证，超时文案要写明这一点，避免用户把「路径不通」误读
   * 成「站点慢」——见 duck-adapter.js 的 waitLabel）。
   *
   * 做成 getter 而不是让子类覆写 waitForResponse：后者会让「全平台统一
   * 判据」这个 2026-11-04 的收口成果重新裂成多份副本（N14 的教训）。
   *
   * @returns {string}
   */
  get waitLabel() {
    return this.platformId;
  }

  /**
   * 等待 AI 响应完成（全平台统一实现，2026-11-04 收口）。
   *
   * 判定口径 = wait-policy.sampleWaitState（内容稳定才算完成），
   * 由 adapter-utils.waitForResponseGeneric 单点维护。此前 11 个平台
   * 各持一份逐字副本、各自跑旧判据（消息数增长且不在生成中）——
   * 那正是「太早成功」在 observer 路径上的残留面（台账 N14）。
   *
   * @param {number} timeout - 超时时间（毫秒）
   * @param {number} [stableMs] - 内容稳定窗口（默认生产口径 STABLE_MS_DEFAULT；测试可缩窗）
   * @returns {Promise<{messageCount: number, content: string, duration: number}>}
   */
  async waitForResponse(timeout = 60000, stableMs = STABLE_MS_DEFAULT) {
    return waitForResponseGeneric({
      getMessageList: () => this.getMessageList(),
      extractContent: (el) => this.extractMessage(el),
      isTyping: () => this.isTyping(),
      timeout,
      stableMs,
      label: this.waitLabel,
    });
  }

  /**
   * 检查 AI 是否正在输入
   * @returns {boolean}
   */
  isTyping() {
    throw new Error('isTyping() must be implemented');
  }

  /**
   * 获取平台配置
   * @returns {Object}
   */
  getConfig() {
    return {
      platformId: this.platformId,
      selectors: {},
      timeouts: {
        response: 60000,
        typing: 5000
      }
    };
  }
}

export default PlatformAdapter;
