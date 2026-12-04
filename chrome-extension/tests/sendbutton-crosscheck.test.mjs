/**
 * send-button 对账的守护（N59）—— 假绿是怎么被消掉的，就怎么防止它长回来。
 *
 * ## 缺陷形状
 *
 * 矩阵的「getSendButton() 命中 fixture 标注的发送按钮」这条，此前只用 mock。
 * 而 mock 是**照着 adapter 的选择器写的**（`mock-dom-deepseek.html` 里那个
 * `<button data-testid="send-button" aria-label="发送" class="send-button">`
 * 在真机落地页上根本不存在）——于是「选择器能命中」在自己身上闭环了。
 *
 * 与此同时，真机快照 `fixtures/real/deepseek.json` 自己写着 `sendButtonFound: false`：
 * 采集器在真实 DOM 上调的也是**同一个** `adapter.getSendButton()`。
 * 同一函数、两种 DOM、结论相反，两份证据从来没对过账。
 *
 * ## 这份测试守什么
 *
 *   1. 对账判据：5 种状态（no-snapshot / unusable / contradiction / pass / fail）各自返回什么（纯函数，不碰 DOM）；
 *   2. 声明判据：`data-expect-send-button="none"` 的 7 种结局（A2 新增）；
 *   3. 事实地图：当前 10 站里谁「一致」、谁「假绿降级」、谁「快照不可用」、谁「已显式声明」——
 *      这条一变就必须有人来解释；
 *   4. 接线：runner 真的调了两个判据、真读了真机快照、真有 STRICT 开关、声明真从 body 读；
 *   5. 行为：仍有假 button 的站（chatglm）默认 SKIP / 严格 FAIL；声明站
 *      （deepseek 的 role-button、gemini 的 requires-input）两种模式都 PASS。
 *
 * N273（2026-12-05 用户裁定）：Gemini 不放宽「采集器不注入文本」红线，改用
 * `data-expect-send-button="requires-input"` 显式声明。它是**待证主张**，必须有
 * 两个独立见证人：空输入框快照 captured+composerFound+sendButtonFound=false，
 * 以及 N232 生产链真发回执 replyOk=true。缺任一个仍是 SKIP，不伪造 pass。
 *
 * 变异锚共 6 条，见 tests/real-machine/mutation-check.mjs 的「send-button 对账…」与「声明判据…」两组。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { JSDOM } from "jsdom";

import {
  judgeSendButtonCrossCheck,
  judgeSendButtonDeclaration,
  readRealSnapshotMeta,
  readReplyEvidenceMeta,
} from "./adapter-matrix/adapter-test-utils.js";
import { PLATFORMS } from "./platforms.mjs";

const RUNNER = fileURLToPath(new URL("./adapter-matrix/adapter-test-runner.js", import.meta.url));
const MOCK_DIR = fileURLToPath(new URL("./adapter-matrix/fixtures", import.meta.url));

/** 真机快照可用（outcome=captured 且采到了输入框）——只有这种快照能当证据。 */
const usable = (over = {}) => ({ outcome: "captured", composerFound: true, sendButtonFound: false, ...over });

// ─────────────────────────────────────────────────────────────────────
// 1 · 判据分支
// ─────────────────────────────────────────────────────────────────────

test("对账判据：没快照 ⇒ no-snapshot，不冒充已验证", () => {
  const v = judgeSendButtonCrossCheck({ realMeta: null, mockHit: true, id: "x" });
  assert.equal(v.status, "no-snapshot");
  assert.match(v.reason, /未与真机对账/);
});

test("对账判据：快照不可用（登录墙）⇒ unusable，不说「没有发送按钮」", () => {
  const v = judgeSendButtonCrossCheck({
    realMeta: { outcome: "unverified", composerFound: false, sendButtonFound: false },
    mockHit: true,
    id: "login-wall-sample",
  });
  assert.equal(v.status, "unusable");
  assert.match(v.reason, /不能作为「没有发送按钮」的证据/);
});

test("对账判据：采集成功但没找着输入框（composer 选择器漂移）⇒ 同样 unusable", () => {
  // 为什么需要这一条：真机 11 站里 `outcome` 与 `composerFound` **恰好同真同假**
  // （只有 captured+true 与 unverified+false 两种组合）⇒ 上一条用例无法证明
  // `composerFound === true` 这半句是载重的，把它删掉照样全绿（变异锚实测存活过一次）。
  // 而「页面打开了、但 composer 选择器漂移」是最可能的下一种故障：采到了页面却采错地方，
  // 这时 sendButtonFound=false 同样不能当「没有按钮」的证据。
  const v = judgeSendButtonCrossCheck({
    realMeta: { outcome: "captured", composerFound: false, sendButtonFound: false },
    mockHit: true,
    id: "future-drift",
  });
  assert.equal(v.status, "unusable");
  assert.match(v.reason, /composerFound=false/);
});

test("对账判据：真机 false + mock 命中 ⇒ contradiction（这就是假绿）", () => {
  const v = judgeSendButtonCrossCheck({ realMeta: usable(), mockHit: true, id: "deepseek" });
  assert.equal(v.status, "contradiction");
  assert.match(v.reason, /不构成真机证据/);
  assert.match(v.reason, /N59/);
});

test("对账判据：真机 true + mock 命中 ⇒ pass（一致）", () => {
  const v = judgeSendButtonCrossCheck({
    realMeta: usable({ sendButtonFound: true }),
    mockHit: true,
    id: "stepfun",
  });
  assert.equal(v.status, "pass");
});

test("对账判据：真机 true 但 mock 取不到 ⇒ fail（fixture 与真机脱节）", () => {
  const v = judgeSendButtonCrossCheck({
    realMeta: usable({ sendButtonFound: true }),
    mockHit: false,
    id: "qianwen",
  });
  assert.equal(v.status, "fail");
  assert.match(v.reason, /fixture 与真机脱节/);
});

test("对账判据：两边都没有 ⇒ pass（都空的也算一致）", () => {
  const v = judgeSendButtonCrossCheck({ realMeta: usable(), mockHit: false, id: "x" });
  assert.equal(v.status, "pass");
});

// ─────────────────────────────────────────────────────────────────────
// 2 · 声明判据（A2：`data-expect-send-button="none"`）
// ─────────────────────────────────────────────────────────────────────

const witness = (over = {}) => ({ outcome: "captured", composerFound: true, sendButtonFound: false, ...over });

test("声明判据：没声明 ⇒ no-declaration（调用方走原对账路径）", () => {
  const v = judgeSendButtonDeclaration({ expectDecl: null, annotated: 1, hit: true, realMeta: witness() });
  assert.equal(v.status, "no-declaration");
});

test("声明判据：不认识的取值 ⇒ unknown（不许静默放过）", () => {
  const v = judgeSendButtonDeclaration({ expectDecl: "maybe", annotated: 0, hit: false, realMeta: witness() });
  assert.equal(v.status, "unknown");
  assert.match(v.reason, /只认 "none"、"role-button" 与 "requires-input"/);
});

test("声明判据：声明 none 却还标注了 send-button ⇒ self-contradictory", () => {
  const v = judgeSendButtonDeclaration({ expectDecl: "none", annotated: 1, hit: true, realMeta: witness() });
  assert.equal(v.status, "self-contradictory");
});

test("声明判据：没有真机快照 ⇒ no-witness（声明无人作证，降级不算 PASS）", () => {
  const v = judgeSendButtonDeclaration({ expectDecl: "none", annotated: 0, hit: false, realMeta: null, id: "x" });
  assert.equal(v.status, "no-witness");
});

test("声明判据：真机快照不可用（登录墙）⇒ 也算 no-witness", () => {
  const v = judgeSendButtonDeclaration({
    expectDecl: "none",
    annotated: 0,
    hit: false,
    realMeta: witness({ outcome: "unverified", composerFound: false }),
    id: "login-wall-sample",
  });
  assert.equal(v.status, "no-witness");
});

test("声明判据：真机说 sendButtonFound=true ⇒ contradicts-real（声明与真机相反）", () => {
  const v = judgeSendButtonDeclaration({
    expectDecl: "none",
    annotated: 0,
    hit: false,
    realMeta: witness({ sendButtonFound: true }),
  });
  assert.equal(v.status, "contradicts-real");
});

test("声明判据：声明 none 但 adapter 仍然命中 ⇒ still-matches（硬红）", () => {
  const v = judgeSendButtonDeclaration({ expectDecl: "none", annotated: 0, hit: true, realMeta: witness() });
  assert.equal(v.status, "still-matches");
});

test("声明判据：三方一致 ⇒ pass", () => {
  const v = judgeSendButtonDeclaration({ expectDecl: "none", annotated: 0, hit: false, realMeta: witness() });
  assert.equal(v.status, "pass");
});

// ── requires-input（N273）：声明必须双侧见证，不能靠嘴 ──────────────────

const inputState = (over = {}) => ({
  expectDecl: "requires-input",
  annotated: 1,
  hit: true,
  hitIsAnnotated: true,
  realMeta: witness(),
  replyMeta: { replyOk: true },
  ...over,
});

test("声明判据：requires-input 双侧见证齐全 ⇒ pass", () => {
  const v = judgeSendButtonDeclaration(inputState());
  assert.equal(v.status, "pass");
  assert.match(v.reason, /replyOk=true/);
});

test("声明判据：requires-input 缺生产链回执 ⇒ no-reply-witness（不许自己声明自己）", () => {
  for (const replyMeta of [null, {}, { replyOk: false }]) {
    const v = judgeSendButtonDeclaration(inputState({ replyMeta }));
    assert.equal(v.status, "no-reply-witness");
    assert.match(v.reason, /replyOk=true/);
  }
});

test("声明判据：requires-input 空输入框快照若命中按钮 ⇒ contradicts-real", () => {
  const v = judgeSendButtonDeclaration(inputState({ realMeta: witness({ sendButtonFound: true }) }));
  assert.equal(v.status, "contradicts-real");
});

test("声明判据：requires-input 无快照或快照不可用 ⇒ no-witness", () => {
  assert.equal(judgeSendButtonDeclaration(inputState({ realMeta: null })).status, "no-witness");
  assert.equal(
    judgeSendButtonDeclaration(
      inputState({ realMeta: witness({ outcome: "unverified", composerFound: false }) }),
    ).status,
    "no-witness",
  );
});

test("声明判据：requires-input 的 mock 标注与命中必须一致（否则不许放行）", () => {
  assert.equal(judgeSendButtonDeclaration(inputState({ annotated: 0 })).status, "self-contradictory");
  assert.equal(judgeSendButtonDeclaration(inputState({ hit: false, hitIsAnnotated: false })).status, "missed");
  assert.equal(judgeSendButtonDeclaration(inputState({ hitIsAnnotated: false })).status, "wrong-element");
});

test("N273 的第二见证人取自真实回执工件，不是测试里现造的", () => {
  assert.equal(readReplyEvidenceMeta("gemini")?.replyOk, true);
  assert.equal(readReplyEvidenceMeta("chatglm"), null, "没有生产链回执的站不许借用别人的见证");
});

// ─────────────────────────────────────────────────────────────────────
// 3 · 事实地图（改了就要来解释）
// ─────────────────────────────────────────────────────────────────────

/**
 * 把 mock 装进 jsdom 取 document。
 *
 * **不用正则数 `data-role="send-button"`**：2026-11-19 踩过——fixture 的注释里
 * 引用了被删掉的那段标记原文（为了说清「删了什么、为什么删」），正则把它当成了 DOM，
 * 于是「deepseek 已经没有发送按钮」这条断言被自己的注释弄红了。
 * 注释不是 DOM，只有解析器分得清。
 */
const mockDocument = (id) =>
  new JSDOM(readFileSync(`${MOCK_DIR}/mock-dom-${id}.html`, "utf-8")).window.document;

test("当前 10 站的事实地图：deepseek / gemini 显式声明、yuanbao 已对账通过，仍有 4 站是假绿", () => {
  const judged = {};
  const declared = {};
  for (const p of PLATFORMS) {
    const doc = mockDocument(p.id);
    const annotated = doc.querySelectorAll('[data-role="send-button"]').length;
    declared[p.id] = doc.body.dataset.expectSendButton || null;
    judged[p.id] = judgeSendButtonCrossCheck({
      realMeta: readRealSnapshotMeta(p.id),
      mockHit: annotated > 0,
      id: p.id,
    }).status;
  }

  const byStatus = (s) => Object.entries(judged).filter(([, v]) => v === s).map(([k]) => k).sort();

  // N64（2026-11-19）之后：**声明判据优先**。fixture 一旦声明了
  // `data-expect-send-button`，就不该再拿「对账判据」的结论描述它的状态——
  // 对账判据比的是 mock 与**真机快照**，而 deepseek 那份快照里的
  // `sendButtonFound=false` 是当年用**空选择器**采的，对新选择器不作证。
  // 把已声明的站单独记一档，避免它被误算进「contradiction」那 6 家里。
  for (const p of PLATFORMS) if (declared[p.id] !== null) judged[p.id] = "declared";

  assert.deepEqual(
    byStatus("declared"),
    ["deepseek", "gemini"],
    "deepseek 声明 role-button；gemini 声明 requires-input（N273，双侧见证）；别的站要声明必须先有工件",
  );
  // 2026-11-19 N68：yuanbao 从 contradiction 挪到 pass。
  // 依据是两件事同时到位，缺一不可：
  //   ① adapter 的 sendButton 按真机工件重写（div#yuanbao-send-btn，不再是那四条模板）；
  //   ② 真机快照**重采**了（fixtures/real/yuanbao.json 现在 outcome=captured 且
  //      sendButtonFound=true）。旧快照的 false 是用模板选择器采的，对新选择器不作证。
  // 只有 ① 的话，矩阵仍会 SKIP（真机说 false、mock 说命中 ⇒ 矛盾），那才是诚实状态。
  // 2026-12-04 N269：duck 快照在用户放行冻结平台后重采（会话页，messageList 命中 3 个
  // 有内容气泡），sendButtonFound 从 false 变 true ⇒ 与 mock 一致，挪到 pass。
  assert.deepEqual(
    byStatus("pass"),
    ["duck", "qianwen", "stepfun", "yuanbao"],
    "两边一致的这四家：真机快照 sendButtonFound=true，mock 也命中",
  );
  assert.deepEqual(
    byStatus("unusable"),
    [],
    "原唯一 unusable 是 duck（84f2 站点不可用 / 回复容器未取证）；2026-12-04 重采后 " +
      "outcome=captured、sendButtonFound=true，已挪到 pass。" +
      "（chatgpt/claude 原也是登录墙，2026-11-29 按用户要求删除/替换，已不在清单里。）",
  );
  assert.deepEqual(
    byStatus("contradiction"),
    ["chatglm", "kimi", "longcat", "yiyan"],
    "这 4 家的 send-button 从未被真机验证过（N59），假 button 还在 fixture 里。" +
      "如果这里变了：要么真机补采了快照、要么 fixture 被按真机重写了——" +
      "两种情况都要同步更新本断言并在台账里写清依据，别直接删。" +
      "（yuanbao 见 N68；duck 见 N269；gemini 2026-12-05 按 N273 用户裁定走 requires-input " +
      "显式声明 + 双侧见证，从 contradiction 移出，不是硬挪进 pass。）",
  );
  assert.deepEqual(byStatus("fail"), [], "不该有「真机有、mock 没有」的站");

  // 声明这一列：deepseek（role-button）与 gemini（requires-input）。
  // 2026-11-19 N64：取值从 "none" 改为 "role-button"——真机确实没有 <button>，
  // 但有一个 div[role="button"] 在发消息。"none" 这个字面被读成「没有发送控件」过，
  // 改名就是为了让措辞不再能骗人。
  // 2026-12-05 N273：新增 "requires-input" 表达「按钮输入后才渲染」，
  // 它必须有空态快照 + 生产链真发回执两个见证人，不许拿声明本身当证据。
  assert.deepEqual(
    Object.entries(declared).filter(([, v]) => v !== null),
    [["gemini", "requires-input"], ["deepseek", "role-button"]],
    "声明必须逐站显式表态，不许靠默认值悄悄成立",
  );
});

test("deepseek 的发送区：没有 <button>，但有 div[role=button]，且选择器只命中它一个", () => {
  const doc = mockDocument("deepseek");

  // ① 发送控件不许写成 <button>：真机上 `querySelectorAll("button").length === 0`（N60 工件）。
  //    注意 fixture **仍有一个隐藏的 stop 按钮**（`aria-label="Stop generating"`），
  //    那是给 isTyping() / typingIndicator 测试用的合成件，真机落地页上没有它。
  //    所以这里不能笼统断言「整页 0 个 button」——那会把 fixture 的既有简化当成回归。
  //    要守的是「发送控件不是 button」这一条。
  assert.equal(
    doc.querySelectorAll('button[data-role="send-button"]').length,
    0,
    "发送控件不许写成 <button>（真机上它是 div[role=button]）",
  );

  // ② 但必须有 role=button 的发送控件，且恰好标注 1 个。
  const annotated = doc.querySelectorAll('[data-role="send-button"]');
  assert.equal(annotated.length, 1, "按工件重建后应标注恰好 1 个发送控件");
  assert.equal(annotated[0].tagName.toLowerCase(), "div", "它是 div，不是 button");
  assert.equal(annotated[0].getAttribute("role"), "button", "可点击语义靠 role=button");

  // ③ 声明必须与 DOM 一致：说「有 role=button 的发送控件」。
  assert.equal(
    doc.body.dataset.expectSendButton,
    "role-button",
    '声明取值必须是 "role-button"（"none" 会被读成「没有发送控件」，已作废）',
  );

  // ④ 拿**生产 adapter 自己的选择器**去问这个 DOM：命中的必须就是标注的那一个。
  //    问「会不会命中 / 命中几个」而不是「文件里有没有这几个字」——正则会被注释骗。
  return import("../src/platforms/deepseek-adapter.js").then(({ SELECTORS }) => {
    const hits = SELECTORS.sendButton.flatMap((sel) => [...doc.querySelectorAll(sel)]);
    assert.equal(hits.length, 1, `send 选择器应恰好命中 1 个元素，实际 ${hits.length} 个`);
    assert.equal(hits[0], annotated[0], "命中的必须是被标注的发送控件，不是同行的胶囊控件");
  });
});

// ─────────────────────────────────────────────────────────────────────
// 4 · 接线（判据存在但不被调用 = 等于没有）
// ─────────────────────────────────────────────────────────────────────

test("runner 真的调了两个判据，并且真的读了真机快照", () => {
  const src = readFileSync(RUNNER, "utf-8");
  assert.match(src, /judgeSendButtonCrossCheck\(\{/, "send-button 断言必须走对账判据");
  assert.match(src, /judgeSendButtonDeclaration\(\{/, "声明必须走声明判据，不许内联在 runner 里");
  assert.match(src, /readRealSnapshotMeta\(spec\.id\)/, "对账必须基于本平台的真机快照");
  assert.match(src, /STRICT_SENDBUTTON/, "严格模式开关必须存在（解冻验收要用）");
  assert.match(
    src,
    /doc\.body\.dataset\.expectSendButton/,
    "声明从 body 的 data-expect-send-button 读，不能靠 fixture 里的注释",
  );
});

test("SKIP 必须带原因：runTestAsync 认 {skip} 形状，formatResults 会打印", () => {
  const runnerSrc = readFileSync(RUNNER, "utf-8");
  assert.match(runnerSrc, /typeof result\.skip === "string"/, "runTestAsync 要认 { skip: reason }");
  const utilsSrc = readFileSync(
    fileURLToPath(new URL("./adapter-matrix/adapter-test-utils.js", import.meta.url)),
    "utf-8",
  );
  assert.match(utilsSrc, /r\.reason/, "formatResults 要把 SKIP 原因打印出来");
});

// ─────────────────────────────────────────────────────────────────────
// 5 · 行为：假绿站默认 SKIP / 严格 FAIL；声明站两种模式都 PASS
// ─────────────────────────────────────────────────────────────────────

const runMatrix = (platform, env = {}) => {
  let exitCode = 0;
  let out = "";
  try {
    out = execFileSync("node", [RUNNER, `--platform=${platform}`], {
      encoding: "utf-8",
      env: { ...process.env, ...env },
    });
  } catch (e) {
    exitCode = e.status ?? 1;
    out = String(e.stdout || "");
  }
  return { exitCode, out };
};

test("默认模式：仍有假 button 的站（chatglm）判 SKIP 且带原因，退出码 0", () => {
  // 换成 chatglm 而不是 deepseek：A2 之后 deepseek 已经没有假 button 了，
  // 它不再是这条行为的载体——拿它当载体等于测了个空。
  const { exitCode, out } = runMatrix("chatglm");
  assert.equal(exitCode, 0, "默认模式不该把「未验证」判成「坏了」");
  assert.match(out, /N59/, "SKIP 原因里要指回台账编号");
  assert.match(out, /\[SKIP\] getSendButton\(\)/, "这条应当降级为 SKIP 而不是继续 PASS");
  assert.ok(!/\[FAIL\] getSendButton\(\)/.test(out), "默认模式不该判 FAIL");
});

test("STRICT_SENDBUTTON=1：同一个站判 FAIL，退出码 1（解冻验收必须用它）", () => {
  const { exitCode, out } = runMatrix("chatglm", { STRICT_SENDBUTTON: "1" });
  assert.equal(exitCode, 1, "严格模式必须让门禁变红，否则解冻验收拦不住");
  assert.match(out, /STRICT_SENDBUTTON=1/, "失败信息要说明是严格模式触发的");
});

test("声明站（deepseek）：两种模式都 PASS，且打印的用例名不含「命中」二字", () => {
  for (const env of [{}, { STRICT_SENDBUTTON: "1" }]) {
    const { exitCode, out } = runMatrix("deepseek", env);
    assert.equal(exitCode, 0, `deepseek 不该在 ${JSON.stringify(env)} 下报红`);
    assert.ok(
      !/\[(SKIP|FAIL)\] getSendButton\(\)/.test(out),
      "声明站的三方一致是**验过的 PASS**，不该显示成 SKIP 或 FAIL",
    );
    assert.match(out, /\[PASS\] getSendButton\(\) 与 fixture 的 send-button 契约一致/);
  }
});

test("声明站（gemini / N273）：两种模式都 PASS，不再因空输入框快照报假绿", () => {
  for (const env of [{}, { STRICT_SENDBUTTON: "1" }]) {
    const { exitCode, out } = runMatrix("gemini", env);
    assert.equal(exitCode, 0, `gemini 不该在 ${JSON.stringify(env)} 下报红`);
    assert.ok(
      !/\[(SKIP|FAIL)\] getSendButton\(\)/.test(out),
      "requires-input 是双侧见证后的 PASS，不该显示成 SKIP 或 FAIL",
    );
    assert.match(out, /\[PASS\] getSendButton\(\) 与 fixture 的 send-button 契约一致/);
  }
});
