/**
 * 会话边界判据的**两条证据通道** —— 2026-11-29 H-11 / H-25 / H-12 的守护。
 *
 * ## 缺陷长什么样
 *
 * `handleNewSession` 的全部判据都只用一个数：`findElements(messageList).length`。
 * 同一把尺子在**两端都错**：
 *
 * **H-11（假成功）**：`before === 0` 时直接回 `available:true / already-empty`。
 *   但「0 条」有两个来源——**真的是空会话** 与 **选择器 0 命中**（站点改版 /
 *   未登录 / 页面没加载完 / 回复容器尚未取证）。二者不可分辨 ⇒ fresh_session
 *   被静默跳过 ⇒ 提示词发进长会话，而这一步要防的正是上下文污染。
 *
 * **H-25（假失败）**：`waitForSessionReset` 判据是 `last < beforeCount`。
 *   `beforeCount === 1`（只剩一条欢迎语）时，新会话**仍然是 1 条** ⇒ `1 < 1`
 *   不成立 ⇒ 抛 NEW_SESSION_NOT_CONFIRMED ⇒ strict 模式整步报废。
 *   而这一步其实成功了——用户什么也没做错。
 *
 * **H-12（证据丢失，非行为缺陷）**：`doSend` 超时后会继续观察 2 秒输入框有没有
 *   变空（站点清空是异步的），变空就设 `error.inputCleared = true`。这条证据比
 *   `classifySendOutcome` 的瞬时快照可靠，但 `failureEnvelope` 没把它搬出去 ⇒
 *   后台永远看不到 ⇒ 排查时无法区分「确实发出去了」和「选择器看不见」。
 *
 * ## 为什么这三条要一起测
 *
 * 它们是同一个病：**用一个不可靠的单一信号下确定结论**。修法也都是「补第二条
 * 证据通道，且只在有基准时启用」——和 wait-policy 的 contentGrew 是同一套护栏。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

import { handleNewSession } from "../src/content/new-session-control.js";
import {
  findVisibleElement,
  findElements,
  isElementRendered,
} from "../src/platforms/adapter-utils.js";

const MESSAGE_LIST = [".msg"];
const CHAT_INPUT = ["textarea.composer"];
/** 只在页面加载完时就存在的输入框，用来提供「页面已就绪」这条证据。 */
const COMPOSER = '<textarea class="composer"></textarea>';

/**
 * 摆一个站点。
 *
 * @param {object} opts
 * @param {number} [opts.messages] 初始消息条数
 * @param {boolean} [opts.composer] 页面上有没有输入框（= 页面是否就绪）
 * @param {string[]} [opts.texts] 每条消息的文本
 */
function site({ messages = 12, composer = true, texts = null } = {}) {
  const bodies = Array.from({ length: messages }, (_, i) => {
    const text = texts?.[i] ?? `消息 ${i}`;
    return `<div class="msg">${text}</div>`;
  }).join("");
  const dom = new JSDOM(
    `<!doctype html><html><body>
      <button aria-label="新对话"></button>
      ${composer ? COMPOSER : ""}
      <div id="thread">${bodies}</div>
    </body></html>`,
    { pretendToBeVisual: true },
  );
  global.window = dom.window;
  global.document = dom.window.document;

  const doc = dom.window.document;
  const deps = {
    document: doc,
    config: { messageList: MESSAGE_LIST, chatInput: CHAT_INPUT },
    findVisibleElement,
    isElementRendered,
    findElements,
    resetTimeout: 900,
    // 与生产同形：抽「最新一条」的正文（生产用的是 content-script 里同一个函数）
    readLatestContent: () => {
      const all = Array.from(doc.querySelectorAll(".msg"));
      const latest = all[all.length - 1];
      return latest ? latest.textContent : null;
    },
  };
  const entry = doc.querySelector('button[aria-label="新对话"]');

  /** 点入口后：把消息换成「一条欢迎语」（条数可能不变，文本一定变）。 */
  const replaceWith = (textsAfter) => {
    entry.addEventListener("click", () => {
      doc.querySelectorAll(".msg").forEach((n) => n.remove());
      const thread = doc.querySelector("#thread");
      thread.insertAdjacentHTML(
        "beforeend",
        textsAfter.map((t) => `<div class="msg">${t}</div>`).join(""),
      );
    });
  };

  /** 点入口后：什么都不做（模拟「点了没生效」）。 */
  const doNothing = () => {};

  return { deps, doc, replaceWith, doNothing };
}

// ─────────────────────────────────────────────────────────────────────
// 一、H-11：0 条消息不许被无条件当成「空会话」
// ─────────────────────────────────────────────────────────────────────

test("H-11：0 条消息 + 定位不到输入框 ⇒ 不判 already-empty（页面没就绪）", async () => {
  const { deps } = site({ messages: 0, composer: false });
  const r = await handleNewSession(deps);

  assert.equal(
    r.available,
    false,
    "连输入框都找不到，就不是「空会话」而是「页面没准备好」——不许报成功",
  );
  assert.equal(r.strategy, "unverified-empty");
  assert.match(r.reason, /定位不到输入框/);
  assert.match(
    r.reason,
    /选择器失效/,
    "原因里要点明「空会话」与「选择器失效」不可分辨，否则下一个人还得重新考古",
  );
});

test("H-11：strict 下 0 条 + 页面没就绪 ⇒ 抛 NEW_SESSION_EMPTY_UNVERIFIED", async () => {
  const { deps } = site({ messages: 0, composer: false });
  await assert.rejects(
    () => handleNewSession({ ...deps, strict: true }),
    (error) => {
      assert.equal(
        error.code,
        "NEW_SESSION_EMPTY_UNVERIFIED",
        "strict 的语义是「开不成 ⇒ 抛错」，这里必须抛而不是静默放行",
      );
      return true;
    },
  );
});

test("H-11：0 条消息 + 页面就绪 ⇒ already-empty，但必须标明这是「推定」", async () => {
  const { deps } = site({ messages: 0, composer: true });
  const r = await handleNewSession(deps);

  assert.equal(r.available, true);
  assert.equal(r.strategy, "already-empty");
  assert.equal(r.messageCountBefore, 0);
  // ★ 关键：即使判成功，也要让上层知道这**不是确认过的事实**——
  //   0 条在「选择器失效」时同样成立，只是页面就绪让它更像真空会话。
  assert.equal(
    r.verified,
    false,
    "already-empty 是推定而非确认，必须带 verified:false，否则上层会当成「已确认会话干净」",
  );
});

// ─────────────────────────────────────────────────────────────────────
// 二、H-25：条数没下降，但会话可能真的换了
// ─────────────────────────────────────────────────────────────────────

test("H-25：beforeCount=1 且条数仍是 1、但正文变了 ⇒ 判重置成功", async () => {
  const { deps, replaceWith } = site({
    messages: 1,
    texts: ["上一轮留下的欢迎语"],
  });
  // 新会话也只有一条欢迎语 —— 条数完全相同，只有文本变了
  replaceWith(["开始新的对话吧"]);

  const r = await handleNewSession(deps);

  assert.equal(
    r.available,
    true,
    "条数 1 → 1 是正常的新会话形状；只认条数会把它判成「点了没生效」",
  );
  assert.equal(r.messageCountBefore, 1);
  assert.equal(r.messageCountAfter, 1);
});

test("H-25：beforeCount=1 且条数、正文都没变 ⇒ 仍然如实失败（不放宽）", async () => {
  const { deps, doNothing } = site({
    messages: 1,
    texts: ["上一轮留下的欢迎语"],
  });
  doNothing(); // 点了但什么都没发生

  await assert.rejects(
    () => handleNewSession({ ...deps, strict: true }),
    (error) => {
      assert.equal(error.code, "NEW_SESSION_NOT_CONFIRMED");
      assert.match(error.message, /消息数没有下降/);
      return true;
    },
    "内容通道必须真的需要「变了」——否则等于把「点了没生效」也放行",
  );
});

test("H-25：没给 readLatestContent ⇒ 内容通道关闭，退回纯计数（不猜基准）", async () => {
  const { deps, replaceWith } = site({ messages: 1, texts: ["旧欢迎语"] });
  replaceWith(["新欢迎语"]);

  const { readLatestContent: _drop, ...withoutReader } = deps;
  await assert.rejects(
    () => handleNewSession({ ...withoutReader, strict: true }),
    (error) => {
      assert.equal(
        error.code,
        "NEW_SESSION_NOT_CONFIRMED",
        "没有读数函数就没有内容通道——宁可保守失败，也不许就地快照一个基准（会把旧会话当新会话）",
      );
      return true;
    },
  );
});

test("H-25：有读数函数但**拿不到基准** ⇒ 内容通道必须关闭，不许把「空 → 有」当成会话换了", async () => {
  // 发送前那条消息抽不出正文（返回空串），点击后能抽出来了。
  // 这不是「会话换了」，只是「抽取时灵时不灵」——没有基准就没有比较，
  // 此时绝不能启用内容通道（否则「抽取失败」会被读成「重置成功」）。
  let calls = 0;
  const { deps } = site({ messages: 1, texts: ["抽不出正文的那条"] });
  deps.readLatestContent = () => (calls++ === 0 ? "" : "这次抽出来了");

  await assert.rejects(
    () => handleNewSession({ ...deps, strict: true }),
    (error) => {
      assert.equal(
        error.code,
        "NEW_SESSION_NOT_CONFIRMED",
        "基准为 null 时必须退回纯计数判据（条数没降 ⇒ 失败），" +
          "不许因为「现在能读到文字了」就当成会话已重置",
      );
      return true;
    },
  );
});

test("H-25：多轮会话照旧走条数通道（内容通道不影响原有语义）", async () => {
  const { deps, replaceWith } = site({ messages: 12 });
  replaceWith(["开始新的对话吧"]);

  const r = await handleNewSession(deps);
  assert.equal(r.available, true);
  assert.equal(r.messageCountBefore, 12);
  assert.equal(r.messageCountAfter, 1);
});

// ─────────────────────────────────────────────────────────────────────
// 三、H-12：inputCleared 这条正向证据必须能出得去
// ─────────────────────────────────────────────────────────────────────

test("H-12：failureEnvelope 必须把 inputCleared 搬出去（否则后台永远看不到）", () => {
  const src = readFileSync(
    fileURLToPath(new URL("../src/content/content-script.js", import.meta.url)),
    "utf-8",
  );

  // 生产者：doSend 的 catch 里设置它
  assert.match(
    src,
    /error\.inputCleared\s*=\s*true/,
    "生产者要在——没有它这条证据根本不存在",
  );

  // 搬运者：failureEnvelope 的返回对象里必须有这个键
  const envelopeStart = src.indexOf("function failureEnvelope");
  assert.ok(envelopeStart > 0, "failureEnvelope 要在");
  const envelopeBody = src.slice(envelopeStart, envelopeStart + 2200);
  assert.match(
    envelopeBody,
    /inputCleared\s*:/,
    "failureEnvelope 必须带 inputCleared —— 只设不搬，等于这条证据永远到不了后台（H-12 的原症状）",
  );
});

test("H-12：pack-executor 必须消费 inputCleared（不许只搬运不读）", () => {
  const src = readFileSync(
    fileURLToPath(new URL("../src/background/pack-executor.js", import.meta.url)),
    "utf-8",
  );
  assert.match(
    src,
    /response\.inputCleared\s*===\s*true\)\s*error\.inputCleared\s*=\s*true/,
    "后台要把这条证据挂到 error 上随失败传播，否则又是一个「没人读的标记」",
  );
});
