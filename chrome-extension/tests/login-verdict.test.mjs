/**
 * 登录判据测试（台账 N34）
 *
 * 守的是一条具体的错误结论，不是一段代码：
 * 2026-11-18 stepfun 实测，游客态首页同样渲染输入框，而脚本当时只判「输入框可见」，
 * 于是「未登录」被判成「已登录」，照常导入 Pack 发消息、超时，产出
 * `step_2_hook failed: Response timeout` —— 把「没登录」误诊成「产品链路超时」。
 *
 * 所以第一个用例就是回归钉子：**composer 可见 + 有登录提示 ⇒ 未登录**。
 * 若有人把判据简化回 `composerVisible`，这条会立刻变红。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  AUTH_PATH,
  LOGIN_CTA_EXACT,
  LOGIN_HINTS,
  verdictOf,
} from "./real-machine/login-verdict.mjs";

const OK_STATE = {
  url: "https://studio.stepfun.com/",
  composerVisible: true,
  hints: [],
  account: { userId: "123", asideText: "17Mojo" },
};

test("N34 回归：composer 可见但页面有登录提示 ⇒ 判未登录，不是已登录", () => {
  const v = verdictOf({ ...OK_STATE, hints: ["登录 / 注册"] });
  assert.equal(v.loggedIn, false);
  assert.match(v.why, /登录 \/ 注册/);
});

test("N34 回归：composer 可见但仍在认证页 ⇒ 判未登录", () => {
  const v = verdictOf({ ...OK_STATE, url: "https://chat.deepseek.com/sign_in" });
  assert.equal(v.loggedIn, false);
  assert.match(v.why, /认证页/);
});

test("composer 不可见 ⇒ 判未登录", () => {
  const v = verdictOf({ ...OK_STATE, composerVisible: false });
  assert.equal(v.loggedIn, false);
  assert.match(v.why, /输入框不可见/);
});

test("三条件全过 ⇒ 判已登录", () => {
  const v = verdictOf(OK_STATE);
  assert.equal(v.loggedIn, true);
  assert.equal(v.accountUnverified, false);
});

test("取不到 userId 只标注 accountUnverified，不回头否掉「已登录」", () => {
  // 已知边界：游客态是否也带匿名 auth_user_id 未采样验证，
  // 故该字段只用于身份比对，不参与 pass/fail —— 否则是拿未验证的假设当判据。
  const v = verdictOf({ ...OK_STATE, account: { userId: null, asideText: "" } });
  assert.equal(v.loggedIn, true, "第一层通过后不得被第二层推翻");
  assert.equal(v.accountUnverified, true);
  assert.match(v.why, /未取到任何账号信号/);
});

test("探测本身失败 ⇒ 判未登录，并把错误带进 why", () => {
  const v = verdictOf({ error: "Execution context was destroyed" });
  assert.equal(v.loggedIn, false);
  assert.match(v.why, /context was destroyed/);
  assert.equal(verdictOf(null).loggedIn, false);
});

test("hints 缺失或非数组时不得抛错（页面取值可能降级）", () => {
  assert.equal(verdictOf({ ...OK_STATE, hints: undefined }).loggedIn, true);
  assert.equal(verdictOf({ ...OK_STATE, hints: ["请先登录"] }).loggedIn, false);
});

test("N63 回归：账号区只有「登录」入口 ⇒ 判未登录（不是「有账号信号」）", () => {
  // 2026-11-19 二次误判：chatglm 账号区写「登录 登录送积分好礼」、yiyan 写「请登录」，
  // 我按「账号区有文字」判成已登录。讽刺的是这两句正是未登录的铁证。
  for (const cta of ["登录 登录送积分好礼", "请登录", "登录 / 注册", "立即登录"]) {
    const v = verdictOf({
      ...OK_STATE,
      account: { userId: null, asideText: "" },
      accountSignal: { texts: [cta], loginCta: [cta], nicks: [], avatarCount: 0, confirmed: false },
    });
    assert.equal(v.loggedIn, false, `账号区「${cta}」应判未登录`);
    assert.match(v.why, /账号区只有登录入口/);
  }
});

test("N63：昵称文字才算账号信号，登录入口不算", () => {
  const v = verdictOf({
    ...OK_STATE,
    accountSignal: { texts: ["17Mojo"], loginCta: [], nicks: ["17Mojo"], avatarCount: 1, confirmed: true },
  });
  assert.equal(v.loggedIn, true);
  assert.equal(v.accountUnverified, false);
});

test("N63 回归：登录弹窗可见 ⇒ 判未登录，即使输入框在弹窗底下可见", () => {
  // 2026-11-19 磁盘截图：yuanbao 左下角写着「未登录」、正中弹微信扫码框，
  // 而 composer 就在弹窗底下，所以 composerVisible 一直是 true。
  const v = verdictOf({
    ...OK_STATE,
    hints: [],
    loginModal: { visible: true, cls: "hyc-login__dialog", text: "微信登录 请使用微信扫描二维码登录" },
  });
  assert.equal(v.loggedIn, false);
  assert.match(v.why, /登录弹窗可见/);
});

test("N63 回归：chatglm / yuanbao 的弹窗文案必须被判未登录", () => {
  for (const t of ["微信扫码登录", "微信登录", "请使用微信扫描二维码登录", "未登录"]) {
    const v = verdictOf({ ...OK_STATE, hints: [t] });
    assert.equal(v.loggedIn, false, `提示语「${t}」应判未登录`);
  }
});

test("N63：拿到账号信号 ⇒ accountUnverified 为假（可登记为登录证据）", () => {
  const v = verdictOf({ ...OK_STATE, accountSignal: { confirmed: true, texts: ["17Mojo"] } });
  assert.equal(v.loggedIn, true);
  assert.equal(v.accountUnverified, false, "kimi 左下角有头像与昵称，这是可登记的账号信号");
});

test("N63：登录了但无任何账号信号 ⇒ 仍判已登录，但 accountUnverified 为真", () => {
  const v = verdictOf({
    ...OK_STATE,
    account: { userId: null, asideText: "" },
    accountSignal: { confirmed: false },
  });
  assert.equal(v.loggedIn, true, "第一层通过后不得被第二层推翻");
  assert.equal(v.accountUnverified, true);
  assert.match(v.why, /未取到任何账号信号/);
});

test("AUTH_PATH 覆盖各站分隔符写法", () => {
  for (const u of [
    "https://x/sign_in",
    "https://x/sign-in",
    "https://x/signin",
    "https://x/log_in",
    "https://x/login",
    "https://x/passport/1",
    "https://x/auth/cb",
    "https://x/oauth",
  ]) {
    assert.equal(AUTH_PATH.test(u), true, `应判认证路径: ${u}`);
    assert.equal(verdictOf({ ...OK_STATE, url: u }).loggedIn, false, `应判未登录: ${u}`);
  }
  assert.equal(AUTH_PATH.test("https://studio.stepfun.com/"), false);
  assert.equal(AUTH_PATH.test("https://chat.deepseek.com/a/chat"), false);
});

test("提示语清单是「非空数组」且含 stepfun 游客态那条 CTA", () => {
  assert.ok(Array.isArray(LOGIN_HINTS) && LOGIN_HINTS.length > 0);
  assert.ok(LOGIN_HINTS.includes("登录 / 注册"), "stepfun 游客态侧栏 CTA，缺了会漏判");
});

test("N63 回归：预检必须调 login-verdict 的判据，不许自备一把更宽松的尺子", () => {
  // 2026-11-19 事故：预检自带 /login|auth|登录/ 匹配 URL+标题，把
  // `looksLikeLogin:false` 当成「已登录」的依据，而同一份 DOM 转储里 yuanbao
  // 正开着 `hyc-login__dialog`。预检与真跑门禁必须是同一把尺子。
  const src = readFileSync(
    new URL("./real-machine/l2-platform-auto.mjs", import.meta.url),
    "utf-8",
  );
  const body = src.slice(src.indexOf("async function precheck"));
  const fn = body.slice(0, body.indexOf("\nasync function "));
  assert.match(fn, /\bprobeLogin\(page\)/, "预检必须实调 probeLogin");
  assert.match(fn, /\bverdictOf\(/, "预检必须用 verdictOf 出结论");
  assert.match(fn, /row\.loggedIn\s*=/, "预检必须把登录结论落成字段 loggedIn");
  assert.match(
    fn,
    /allConfirmed/,
    "预检必须给出 allConfirmed 汇总，让「没登录」与「登录了但没拿到账号信号」在回执里都是显式的",
  );
});

test("N63 回归：looksLikeLogin 不得再被当作登录结论（字段名即语义边界）", () => {
  const src = readFileSync(
    new URL("./real-machine/l2-platform-auto.mjs", import.meta.url),
    "utf-8",
  );
  assert.match(src, /looksLikeLogin === false`? 只说明/, "必须保留「它只说明 URL 与标题不像登录页」的说明");
});

// ─────────────────────────────────────────────────────────────────────
// N68（2026-11-19）：页面级登录入口 —— 游客态的第二种形状
// ─────────────────────────────────────────────────────────────────────

test("N68 回归：composer 可见、无提示语、无弹窗，但页面有「登录」控件 ⇒ 仍未登录", () => {
  // 现场：evidence/stepfun-guest-cta-2026-11-19.json
  // stepfun 游客态的「登录」按钮祖先链是 li.menu-item → ul → div，
  // 类名里一个 account/avatar/nickname 都没有 ⇒ 账号容器扫描看不到它。
  // 没有这条判据时，三层全部通过、accountUnverified 为真但不参与 pass/fail，
  // 于是游客态被判成已登录，L2 跑出 `Response timeout`（点得动但发不出去）。
  const v = verdictOf({
    ...OK_STATE,
    hints: [],
    loginModal: { visible: false },
    accountSignal: { confirmed: false, loginCta: [], nicks: [] },
    pageCta: [{ text: "登录", tag: "button", cls: "peer/menu-button flex w-full" }],
  });

  assert.equal(v.loggedIn, false, "页面级「登录」入口是否定证据，不能只看账号容器");
  assert.match(v.why, /游客态/);
  assert.match(v.why, /页面上仍有登录入口/);
});

test("N68：pageCta 为空或缺席时不改变结论（别把「没这条证据」当证据）", () => {
  for (const pageCta of [undefined, [], null]) {
    const v = verdictOf({
      ...OK_STATE,
      hints: [],
      loginModal: { visible: false },
      accountSignal: { confirmed: true, loginCta: [], nicks: ["17Mojo"] },
      pageCta,
    });
    assert.equal(v.loggedIn, true, `pageCta=${JSON.stringify(pageCta)} 时不该被影响`);
  }
});

test("N68：页面级判据必须整段锚定 —— 营销文案「登录后查看更多」不算登录入口", () => {
  assert.match("登录", LOGIN_CTA_EXACT);
  assert.match("立即登录", LOGIN_CTA_EXACT);
  assert.match("登录 / 注册", LOGIN_CTA_EXACT);
  assert.doesNotMatch("登录后查看更多", LOGIN_CTA_EXACT);
  assert.doesNotMatch("登录送 100 积分", LOGIN_CTA_EXACT, "登录送是促销语，不是入口");
  assert.doesNotMatch("未登录", LOGIN_CTA_EXACT);
});

test("N68 接线：probeLogin 真的做了页面级扫描并把它返回出来", () => {
  const src = readFileSync(
    new URL("./real-machine/login-verdict.mjs", import.meta.url),
    "utf-8",
  );
  assert.match(src, /const pageCta = /, "必须有页面级扫描");
  assert.match(src, /ctaExactRe: LOGIN_CTA_EXACT\.source/, "精确 CTA 必须传进页面上下文");
  assert.match(src, /^\s+pageCta,$/m, "必须作为字段返回，否则 verdictOf 取不到");
});
