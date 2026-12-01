/**
 * duck.ai 的「把用户自己的提问当成 AI 回复」—— 2026-11-29 H-09 / H-10 的守护。
 *
 * ## 缺陷长什么样
 *
 * `duck-adapter.js` 的 `messageList` 首项曾是 `[data-testid="user-message"]`
 * （用户自己发出去的那条），理由写在注释里：「至少保证发出去的那条能被看到」。
 *
 * 但 `findElements` 的语义是**按优先级取第一个有命中的选择器整组返回**
 * （adapter-utils.js:228-237）——不是合并。于是只要有用户消息，这一个选择器
 * 就命中，后面两个回复侧候选**永远不被查询**：
 *
 *   - `getMessageList()` 只装用户消息 ⇒ `getLatestMessage()` 恒为用户消息
 *   - `extractMessage()` 把**用户的提示词**当成 AI 回复交出去
 *   - prompt ≥ 50 字 ⇒ 直接顶过 MIN_AI_CONTENT_LENGTH 闸门 ⇒
 *     产物被污染、界面却报成功（假成功）
 *   - prompt < 50 字 ⇒ 抛 AI_CONTENT_TOO_SHORT ⇒ 走「续等」⇒
 *     判据盯的是永不变化的用户消息 ⇒ 必然拖到超时
 *
 * 契约依据：deepseek fixture 头部写明 `data-role="user-message"` 的 human 气泡
 * **永远不该被 getMessageList() 计入**；文心 adapter 也把同一条写成了硬约束
 * （「否则最新一条可能是用户自己刚发出去的 prompt，会被当成 AI 正文静默回填」）。
 * duck 此前违反这条契约，却因为「没有用例消费这个角色标注」而一路绿灯。
 *
 * ## H-10：正文被腰斩
 *
 * `messageContent` 第二项曾是通用 `p`，而 `extractMessageContent` 用
 * `querySelector`（只取第一个匹配）⇒ 多段回复只取回第一段。实测三段回复
 * 只拿到「第一段：这是 AI 回复的开头。」，第二、三段消失。这比超时更坏：
 * 它看起来是个完整的答案。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

import DuckAdapter, { SELECTORS as DUCK_SELECTORS } from "../src/platforms/duck-adapter.js";
import {
  REPLY_PATH_UNVERIFIED_PLATFORM_IDS,
  isReplyPathUnverified,
  replyPathUnverifiedHint,
} from "../src/utils/wait-policy.js";

/**
 * 造一个「已经有一轮真实对话」的 duck.ai 页面：
 * 一条用户消息 + 一条多段 AI 回复。
 *
 * 这是站点恢复正常后必定出现的形状；也正是 N231「待验」那条路径。
 */
function site() {
  const dom = new JSDOM(`<!doctype html><html><body>
    <main data-testid="duckai-main">
      <section data-testid="ChatsList">
        <div data-testid="user-message"><p>请写一段关于秋天的开头，要求有画面感、有声音、有气味，不少于五十个字。</p></div>
        <div data-testid="assistant-message">
          <div class="markdown">
            <p>第一段：梧桐叶在风里翻出干燥的响声。</p>
            <p>第二段：空气里有被太阳晒透的尘土味。</p>
            <p>第三段：远处有人在收晒了一整天的被子。</p>
          </div>
        </div>
      </section>
    </main>
  </body></html>`, { url: "https://duck.ai/", pretendToBeVisual: true });
  global.window = dom.window;
  global.document = dom.window.document;
  return { doc: dom.window.document, dom };
}

test("H-09：同页有用户消息时，消息列表仍然只装 AI 回复", () => {
  const { doc } = site();
  const adapter = new DuckAdapter();

  // 先确认诱饵真的在——否则下面的断言可能因为「页面本来就是空的」而假绿。
  assert.equal(
    doc.querySelectorAll('[data-testid="user-message"]').length,
    1,
    "先确认用户消息真的渲染在页面上",
  );
  assert.equal(
    doc.querySelectorAll('[data-testid="assistant-message"]').length,
    1,
    "先确认 AI 回复真的渲染在页面上",
  );

  const list = adapter.getMessageList();
  assert.equal(
    list.length,
    1,
    "消息列表必须只有 1 条（AI 回复）；装进 2 条说明 user-message 选择器又回到了链首",
  );
  assert.equal(
    list[0].getAttribute("data-testid"),
    "assistant-message",
    "消息列表里装的必须是 AI 回复，不是用户自己发的那条",
  );
});

test("H-09：最新一条消息与取回的正文都不是用户自己的提问", () => {
  const adapter = new DuckAdapter();
  site();

  const latest = adapter.getLatestMessage();
  assert.ok(latest, "getLatestMessage() 不应返回 null");
  assert.equal(latest.getAttribute("data-testid"), "assistant-message");

  const got = adapter.extractMessage(latest);
  assert.ok(
    !got.includes("请写一段关于秋天的开头"),
    `取回的正文不能是用户的提示词，实际取到：${JSON.stringify(got)}`,
  );
  assert.ok(got.includes("梧桐叶在风里翻出干燥的响声"), "取回的应当是真回复正文");
});

test("H-09：找不到回复容器时列表为空 —— 诚实失败优于静默取错", () => {
  // 只有用户消息、AI 回复还没落地（正是 duck 在 84f2 期间的真机形状）。
  const dom = new JSDOM(
    `<!doctype html><html><body>
      <div data-testid="user-message"><p>我的提问</p></div>
    </body></html>`,
    { url: "https://duck.ai/" },
  );
  global.window = dom.window;
  global.document = dom.window.document;

  const adapter = new DuckAdapter();
  assert.equal(
    adapter.getMessageList().length,
    0,
    "宁可返回空（后台会如实等到超时），也不能把用户消息当成回复交出去",
  );
});

test("H-10：多段回复不被截断到第一段", () => {
  const { doc } = site();
  const adapter = new DuckAdapter();
  const reply = doc.querySelector('[data-testid="assistant-message"]');

  const got = adapter.extractMessage(reply);
  assert.ok(got.includes("第一段"), "第一段应当取到");
  assert.ok(
    got.includes("第二段"),
    `第二段必须也取到——通用 'p' 选择器 + querySelector 只取第一个匹配会把回复腰斩，实际取到：${JSON.stringify(got)}`,
  );
  assert.ok(got.includes("第三段"), "第三段必须也取到");
});

test("H-10：messageContent 里不得再有通用 'p' 选择器", () => {
  // 静态守卫：`p` 在任何消息容器里都会命中第一个段落，配 querySelector
  // 语义就等于「只取第一段」。这条防止它被重新加回来。
  assert.ok(
    !DUCK_SELECTORS.messageContent.includes("p"),
    "messageContent 不应包含通用 'p'——它会命中第一个段落并截断多段回复",
  );
});

test("N231 真机：回复卡没有 assistant testid 时，按 feedback-prompt + 复制按钮识别", () => {
  const dom = new JSDOM(
    `<!doctype html><html><body>
      <section>
        <div data-testid="user-message">
          <div><p>请只回复：测试通过</p></div>
          <button aria-label="复制到剪贴板"></button>
        </div>
        <div class="assistant-card">
          <div>Duck.ai 说</div>
          <div class="space-y-4 whitespace-normal *:first:mt-0 *:last:mb-0">
            <p>测试通过</p>
          </div>
          <div>
            <button aria-label="复制到剪贴板"></button>
            <span data-testid="feedback-prompt"></span>
          </div>
        </div>
      </section>
    </body></html>`,
    { url: "https://duck.ai/", pretendToBeVisual: true },
  );
  global.window = dom.window;
  global.document = dom.window.document;

  assert.ok(
    DUCK_SELECTORS.messageList.includes('[data-testid="user-message"] + div'),
    "生产链只读 SELECTORS，回复卡的兄弟关系必须写进选择器，不能只写在实例方法里",
  );
  const adapter = new DuckAdapter();
  const list = adapter.getMessageList();
  assert.equal(list.length, 1, `回复卡应当只识别 1 张，实际 ${list.length}`);
  assert.ok(
    !list[0].querySelector('[data-testid="user-message"]'),
    "不能把用户气泡当成回复卡",
  );
  assert.equal(adapter.extractMessage(list[0]).trim(), "测试通过");
});

test("N231 真机：duck.ai 中文界面的发送键仍能命中", () => {
  const dom = new JSDOM(
    `<!doctype html><html><body>
      <form>
        <textarea name="user-prompt" data-testid="duckai-chat-input"></textarea>
        <button type="submit" aria-label="发送"></button>
      </form>
    </body></html>`,
    { url: "https://duck.ai/", pretendToBeVisual: true },
  );
  global.window = dom.window;
  global.document = dom.window.document;

  const btn = new DuckAdapter().getSendButton();
  assert.ok(btn, "中文界面的发送键必须命中；只认英文 Ask 会让真机发送直接落空");
  assert.equal(btn.getAttribute("aria-label"), "发送");
});

test("N231 真机：发送键没有任何 aria-label 时，type=submit 仍能兜底", () => {
  const dom = new JSDOM(
    `<!doctype html><html><body>
      <form>
        <textarea name="user-prompt"></textarea>
        <button type="submit"></button>
      </form>
    </body></html>`,
    { url: "https://duck.ai/", pretendToBeVisual: true },
  );
  global.window = dom.window;
  global.document = dom.window.document;

  assert.ok(
    new DuckAdapter().getSendButton(),
    "发送键的稳定锚是 type=submit，不能只押在会随语言变化的 aria-label 上",
  );
});

test("N231 真机：中文停止键也在 typing 判据里", () => {
  assert.ok(
    DUCK_SELECTORS.typingIndicator.includes('button[aria-label="停止生成"]'),
    "duck.ai 中文界面的停止键叫「停止生成」，缺了会把生成中误判成空闲",
  );
});

test("N231 已取证：duck 不再带「回复路径未验证」提示", () => {
  const adapter = new DuckAdapter();
  assert.equal(adapter.replyPathVerified, true, "真机已取回回复，标记必须置 true");

  // ① adapter 侧：已验证后 waitLabel 不能再挂「未验证」限定语
  assert.equal(adapter.waitLabel, "duck.ai");

  // ② 生产侧（content-script 用的是纯函数白名单，不持有 adapter 实例）
  assert.equal(isReplyPathUnverified("duck.ai"), false);
  assert.equal(replyPathUnverifiedHint("duck.ai"), "");

  // ③ 未在表内的平台文案一个字都不许多：这是「不改变已跑绿平台行为」的护栏
  assert.equal(replyPathUnverifiedHint("chat.deepseek.com"), "");
  assert.equal(replyPathUnverifiedHint("yuanbao.tencent.com"), "");
});

test("H-09 一致性：白名单与 adapter 的 replyPathVerified 不得只改一边", () => {
  // 站点恢复取证后要「从白名单删掉 + 把标记置 true」两件事同时做。
  // 只改一边会让「文案说未验证但实际已验证」或反之——两者都会误导排查。
  const inList = REPLY_PATH_UNVERIFIED_PLATFORM_IDS.includes("duck.ai");
  const flagged = new DuckAdapter().replyPathVerified === false;
  assert.equal(
    inList,
    flagged,
    `白名单(${inList}) 与 adapter 标记(未取证=${flagged}) 必须一致：` +
      "补了真机取证就同时删白名单 + 置 replyPathVerified=true",
  );
});
