/**
 * 遮挡诊断的契约（N73）
 *
 * ## 为什么这些用例要紧
 *
 * 2026-11-20 chatglm 的 L2 连挂时，三个信号同时在骗人：
 *   - `sendPath.path === "button"`、`clicked === true` ⇒ 看起来按钮路径跑通了
 *   - `serverError === null` ⇒ 服务端没收到请求（也就没有错误码）
 *   - 报错是「Response timeout」⇒ 看起来像"站点慢"
 *
 * 真相是页面正中盖着一个「隐私政策更新」模态框。
 *
 * `el.click()` 走的是 **JS 调用**，**无视遮挡** —— 事件确实派发了，
 * 但站点监听的是真实点击事件流 ⇒ 「点击已派发」≠「用户真的点了」。
 *
 * 本文件守住：能识别遮挡、**只**安全地关掉「关闭 / 推迟 / 拒绝偏好」类弹窗、
 * **绝不**去点「同意 / 接受 / 知道了 / OK / Continue」这类同意类按钮，
 * 也**绝不**去点不认识的按钮。
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { JSDOM } from "jsdom";

import { installGlobals } from "./adapter-matrix/adapter-test-utils.js";
import {
  findBlockingOverlay,
  dismissKnownOverlay,
  dismissOverlays,
  classifyOverlayAction,
  isSafeDismissAction,
  isBlockedAction,
  createOverlayGuard,
  isLoginWall,
} from "../src/content/overlay-watch.js";

/** 装一个「输入框 + 遮挡浮层」的页面 */
function mount({ overlayHtml = "", overlayStyle = "", buttons = ["同意", "不同意"] } = {}) {
  const dom = new JSDOM(
    `<!doctype html><html><body>
       <textarea id="composer"></textarea>
       ${overlayHtml}
     </body></html>`,
    { url: "https://chatglm.cn/", pretendToBeVisual: true },
  );
  installGlobals(dom.window);
  const doc = dom.window.document;
  if (overlayHtml) {
    const el = doc.querySelector(".overlay");
    if (el && overlayStyle) el.setAttribute("style", overlayStyle);
    // ⚠️ jsdom 不实现布局：`offsetWidth/offsetHeight` 与
    // `getBoundingClientRect()` 恒为 0 ⇒ 判据里的「尺寸非零」永远不成立。
    // 所以在 jsdom 里必须**显式给尺寸** —— 这不是测试造假，
    // 是把真机上的事实（浮层有 1000×700 的面积）告诉 jsdom。
    if (el) {
      Object.defineProperty(el, "offsetWidth", { value: 1000, configurable: true });
      Object.defineProperty(el, "offsetHeight", { value: 700, configurable: true });
    }
  }

  // ⚠️ ★ jsdom **不实现** `elementFromPoint` ⇒ 「浮层是不是真的挡住目标」这条
  //   判据在 jsdom 里**判不了** ⇒ 而「判不了」按新口径 = **不当遮挡**
  //   ⇒ 那些「必须检测到遮挡」的测试就会红。
  //
  // ⇒ 这里给 jsdom 装一个**桩**：按「谁的 z-index 更高谁在上面」的简化规则
  //   返回命中元素 —— 把真机上的事实（浮层盖住了输入框）告诉 jsdom。
  //   ⚠️ 这不是测试造假：判据本身在真机上跑（有真的 elementFromPoint）。
  if (!dom.window.elementFromPoint) {
    dom.window.elementFromPoint = (x, y) => {
      const composer = doc.querySelector("#composer");
      const overlay = doc.querySelector(".overlay");
      // jsdom 没有布局 ⇒ 用「矩形是否相交」代替坐标命中
      const composerRect = composer?.getBoundingClientRect?.() || {
        left: 0, top: 0, right: 100, bottom: 20,
      };
      const insideComposer = x >= composerRect.left && x <= composerRect.right &&
        y >= composerRect.top && y <= composerRect.bottom;
      if (overlay && insideComposer) return overlay;
      if (composer && insideComposer) return composer;
      return null;
    };
  }
  return dom;
}

const OVERLAY = `
  <div class="overlay el-overlay app-dialog-overlay" style="position:fixed; inset:0; z-index:2053; background:rgba(0,0,0,.3);">
    <div class="privacy-update">
      <div class="privacy-update__text">我们更新了《隐私政策》</div>
      <div class="privacy-update__actions">
        <button type="button" class="privacy-update__button privacy-update__button--plain">不同意</button>
        <button type="button" class="privacy-update__button privacy-update__button--solid">同意</button>
      </div>
    </div>
  </div>`;

// ─────────────────────────────────────────────────────────────────────
// 1 · 识别遮挡
// ─────────────────────────────────────────────────────────────────────

test("检测到盖住输入框的浮层", () => {
  const dom = mount({ overlayHtml: OVERLAY });
  const composer = dom.window.document.querySelector("#composer");
  const o = findBlockingOverlay(composer, dom.window.document);
  assert.ok(o, "必须检测到遮挡");
  assert.match(o.overlayClass, /el-overlay/);
  assert.equal(o.zIndex, "2053");
  assert.ok(o.buttons.includes("同意"));
  assert.match(o.text, /隐私政策/);
});

test("没有浮层时返回 null（不是「一切正常」的断言）", () => {
  const dom = mount({});
  const composer = dom.window.document.querySelector("#composer");
  assert.equal(findBlockingOverlay(composer, dom.window.document), null);
});

// ─────────────────────────────────────────────────────────────────────
// 2 · 安全地关掉浮层（2026-12-21 收紧：**只关关闭类，不点同意类**）
// ─────────────────────────────────────────────────────────────────────

test("★ 同意类按钮**不再**自动点（收紧：不能替用户同意）", () => {
  const dom = mount({ overlayHtml: OVERLAY });
  const doc = dom.window.document;
  const composer = doc.querySelector("#composer");

  let clicked = null;
  for (const b of doc.querySelectorAll("button")) {
    b.addEventListener("click", () => { clicked = (b.textContent || "").trim(); });
  }

  const res = dismissKnownOverlay(composer, doc);
  assert.equal(res.dismissed, false, "「同意」绝不能自动点");
  assert.equal(clicked, null, "一个都不能点");
  assert.match(res.reason, /需要人工处理/, "必须回报「需要人工处理」");
});

test("★ 关闭 / 推迟类按钮仍可点（「我知道了」不点，「以后再说」点）", () => {
  const dom = mount({
    overlayHtml: OVERLAY.replace(">同意<", ">我知道了<").replace(">不同意<", ">以后再说<"),
  });
  const doc = dom.window.document;
  const composer = doc.querySelector("#composer");

  let clicked = null;
  for (const b of doc.querySelectorAll("button")) {
    b.addEventListener("click", () => { clicked = (b.textContent || "").trim(); });
  }

  const res = dismissKnownOverlay(composer, doc);
  assert.equal(res.dismissed, true, "「以后再说」是安全的推迟按钮");
  assert.equal(res.button, "以后再说");
  assert.equal(clicked, "以后再说", "「我知道了」属于同意类，不许点");
});

test("新手引导浮层（跳过/下一个）⇒ 点「跳过」，不点「下一个」", () => {
  // chatglm 真机形态（2026-11-20）：div.onboarding-tour，z-index 1500
  const dom = mount({
    overlayHtml: `<div class="overlay onboarding-tour" style="position:fixed; inset:0; z-index:1500;">
      <div class="tour">智能体移入工具箱原有智能体统一收纳至工具箱，学习搭子、图片生成、视频生成等场景工具，点击即用。1/3</div>
      <button type="button" class="tour-btn">跳过</button>
      <button type="button" class="tour-btn">下一个</button>
    </div>`,
  });
  const doc = dom.window.document;
  const composer = doc.querySelector("#composer");

  let clicked = null;
  for (const b of doc.querySelectorAll("button")) {
    b.addEventListener("click", () => { clicked = (b.textContent || "").trim(); });
  }

  const res = dismissKnownOverlay(composer, doc);
  assert.equal(res.dismissed, true);
  assert.equal(res.button, "跳过", "「下一个」会推进引导，不能点");
  assert.equal(clicked, "跳过");
});

test("弹窗里只有危险按钮时，一个都不点", () => {
  const dom = mount({
    overlayHtml: `<div class="overlay" style="position:fixed; inset:0; z-index:2053;">
      <button class="x">删除全部数据</button>
      <button class="y">清空账号</button>
    </div>`,
  });
  const doc = dom.window.document;
  const composer = doc.querySelector("#composer");

  let clicks = 0;
  for (const b of doc.querySelectorAll("button")) b.addEventListener("click", () => { clicks += 1; });

  const res = dismissKnownOverlay(composer, doc);
  assert.equal(res.dismissed, false);
  assert.equal(clicks, 0, "绝不能点不认识的按钮（可能是不可逆操作）");
  assert.match(res.reason, /需要人工处理/);
});

test("没有遮挡时 dismiss 返回「没有检测到」而不是误报成功", () => {
  const dom = mount({});
  const res = dismissKnownOverlay(dom.window.document.querySelector("#composer"), dom.window.document);
  assert.equal(res.dismissed, false);
  assert.match(res.reason, /没有检测到遮挡浮层/);
});

// ─────────────────────────────────────────────────────────────────────
// 6 · 动作分类（2026-12-21 收紧：同意类一律不可点）
// ─────────────────────────────────────────────────────────────────────

test("★ 同意 / 接受 / 知道了类一律**不是**可安全点击的按钮", () => {
  for (const t of [
    "我知道了，请继续",
    "知道了，立即体验",
    "同意并继续使用",
    "Got it, let's go",
    "同意",
    "接受",
    "同意全部",
    "接受全部",
    "Accept",
    "Accept all",
    "Agree",
    "I agree",
    "OK",
    "Continue",
    "好的",
    "确定",
    "确认",
    "继续",
    "我已满18岁",
  ]) {
    assert.equal(isSafeDismissAction(t), false, `「${t}」绝不能被当成可自动点的按钮`);
    assert.equal(isBlockedAction(t), true, `「${t}」应当被识别成同意/授权类`);
  }
});

test("★ 关闭 / 推迟 / 拒绝偏好类可以自动点", () => {
  for (const t of [
    "×",
    "✕",
    "关闭",
    "Close",
    "Not now",
    "Later",
    "稍后再说",
    "以后再说",
    "不再显示",
    "不再提示",
    "拒绝全部",
    "仅必要",
    "请勿使用",
    "Don't Use",
    "Do not use",
    "跳过",
    "Skip",
  ]) {
    assert.equal(isSafeDismissAction(t), true, `「${t}」是明确无害的关闭类`);
    assert.equal(isBlockedAction(t), false, `「${t}」不该被当成同意类`);
  }
});

test("★ 危险 / 认证 / 消费类按钮**绝不自动点**（识别成 blocked，回报人工处理）", () => {
  for (const t of [
    "删除全部数据",
    "清空账号",
    "退出登录",
    "立即购买",
    "Upgrade",
    "Subscribe",
    "登录",
    "获取验证码",
    "发送反馈",
  ]) {
    assert.equal(isSafeDismissAction(t), false, `「${t}」绝不能被自动点`);
    assert.equal(isBlockedAction(t), true, `「${t}」属于「绝不自动点」类`);
  }
});

test("★ 看不懂的按钮 = unknown（不点，且不抛错）", () => {
  for (const t of ["取消", "随便一个看不懂的按钮", "", "这是很长很长的一段没有意义的说明文字没有按钮"]) {
    assert.equal(isSafeDismissAction(t), false, `「${t}」绝不能被自动点`);
    assert.equal(isBlockedAction(t), false, `「${t}」不属于 blocked 类，是「不确定」`);
  }
});

test("★ 「不同意」「拒绝」单独出现时**不点**（可能是降级入口，不确定）", () => {
  for (const t of ["不同意", "拒绝", "不接受", "暂不升级"]) {
    assert.equal(isSafeDismissAction(t), false, `「${t}」不确定 ⇒ 不点`);
  }
});

test("classifyOverlayAction 三分类：close / blocked / unknown", () => {
  assert.equal(classifyOverlayAction("×"), "close");
  assert.equal(classifyOverlayAction("Accept"), "blocked");
  assert.equal(classifyOverlayAction("随便一个看不懂的按钮"), "unknown");
  assert.equal(classifyOverlayAction(""), "unknown");
});

test("太长的是说明文字不是按钮", () => {
  assert.equal(
    classifyOverlayAction("这是一个非常长的说明文字，里面恰好有「同意」两个字但它不是按钮"),
    "unknown",
  );
});

test("★ 弹窗里有多个同意类动作时，一个都不点（分不清哪个是退出）", () => {
  // ⚠️ 两个按钮**都**是同意类 —— 否则只有一个候选，
  //   「唯一性检查」根本不触发。
  const dom = mount({
    overlayHtml: `<div class="overlay" style="position:fixed; inset:0; z-index:1500;">
      <button type="button">我知道了</button>
      <button type="button">继续使用并同意条款</button>
    </div>`,
  });
  const doc = dom.window.document;
  const composer = doc.querySelector("#composer");

  let clicks = 0;
  for (const b of doc.querySelectorAll("button")) b.addEventListener("click", () => { clicks += 1; });

  const res = dismissKnownOverlay(composer, doc);
  assert.equal(res.dismissed, false);
  assert.equal(clicks, 0, "多个同意类动作时不许猜");
  assert.match(res.reason, /需要人工处理/);
});

test("★ 唯一的同意类动作也不点（收紧后没有「唯一就能点」的例外）", () => {
  const dom = mount({
    overlayHtml: `<div class="overlay" style="position:fixed; inset:0; z-index:1500;">
      <button type="button">不同意</button>
      <button type="button">我知道了，请继续</button>
    </div>`,
  });
  const doc = dom.window.document;
  const composer = doc.querySelector("#composer");

  let clicked = null;
  for (const b of doc.querySelectorAll("button")) {
    b.addEventListener("click", () => { clicked = (b.textContent || "").trim(); });
  }

  const res = dismissKnownOverlay(composer, doc);
  assert.equal(res.dismissed, false);
  assert.equal(clicked, null, "同意类按钮绝不点");
  assert.match(res.reason, /需要人工处理/);
});

// ─────────────────────────────────────────────────────────────────────
// 7 · 等待期守卫（N73 剩余项①）
// ─────────────────────────────────────────────────────────────────────

test("守卫会周期性地关掉浮层", async () => {
  const dom = mount({
    overlayHtml: `<div class="overlay" style="position:fixed; inset:0; z-index:1500;">
      <button type="button">跳过</button>
    </div>`,
  });
  const doc = dom.window.document;
  const composer = doc.querySelector("#composer");

  let clicks = 0;
  for (const b of doc.querySelectorAll("button")) b.addEventListener("click", () => { clicks += 1; });

  const dismissed = [];
  const guard = createOverlayGuard({
    target: composer,
    doc,
    intervalMs: 20,
    onDismiss: ({ button }) => dismissed.push(button),
  });

  await new Promise((r) => setTimeout(r, 120));
  guard.stop();

  assert.ok(clicks >= 1, "守卫应当点掉浮层");
  assert.ok(dismissed.includes("跳过"));
});

test("★ 守卫关不掉浮层时要回调 onBlocked（超时时回执要能说出被什么挡住）", async () => {
  const dom = mount({
    overlayHtml: `<div class="overlay" style="position:fixed; inset:0; z-index:1500;">
      <button type="button">删除全部数据</button>
    </div>`,
  });
  const doc = dom.window.document;
  const composer = doc.querySelector("#composer");

  let clicks = 0;
  for (const b of doc.querySelectorAll("button")) b.addEventListener("click", () => { clicks += 1; });

  const blocked = [];
  const guard = createOverlayGuard({
    target: composer,
    doc,
    intervalMs: 20,
    onBlocked: ({ overlay, reason }) => blocked.push({ overlay, reason }),
  });

  await new Promise((r) => setTimeout(r, 100));
  guard.stop();

  assert.equal(clicks, 0, "危险按钮绝不能点");
  assert.ok(blocked.length >= 1, "应当报告「有浮层但关不掉」");
  assert.match(blocked[0].overlay.overlayClass, /overlay/);
});

test("守卫 stop() 之后不再动作", async () => {
  const dom = mount({
    overlayHtml: `<div class="overlay" style="position:fixed; inset:0; z-index:1500;">
      <button type="button">跳过</button>
    </div>`,
  });
  const doc = dom.window.document;
  const composer = doc.querySelector("#composer");

  let clicks = 0;
  for (const b of doc.querySelectorAll("button")) b.addEventListener("click", () => { clicks += 1; });

  const guard = createOverlayGuard({ target: composer, doc, intervalMs: 20 });
  guard.stop();
  await new Promise((r) => setTimeout(r, 100));

  assert.equal(clicks, 0, "stop 之后不该再点");
});

test("★ 只有**一个**同意类动作时也不点（收紧后「唯一就能点」没有例外）", () => {
  // ⚠️ 这一条是「多个同意类动作不点」那条的**对照**：
  //   「立即购买」不是同意类 ⇒ 候选里只有「我知道了」一个 ⇒
  //   若还按老口径点它，收紧就漏了。
  const dom = mount({
    overlayHtml: `<div class="overlay" style="position:fixed; inset:0; z-index:1500;">
      <button type="button">我知道了</button>
      <button type="button">立即购买</button>
    </div>`,
  });
  const doc = dom.window.document;
  const composer = doc.querySelector("#composer");

  let clicked = null;
  for (const b of doc.querySelectorAll("button")) {
    b.addEventListener("click", () => { clicked = (b.textContent || "").trim(); });
  }

  const res = dismissKnownOverlay(composer, doc);
  assert.equal(res.dismissed, false);
  assert.equal(clicked, null, "同意类按钮绝不能点");
  assert.match(res.reason, /需要人工处理/);
});

test("★ dismissOverlays 循环清理多步浮层（chatglm 的 onboarding-tour 是多步的）", async () => {
  // 第一次点「跳过」后，浮层**换了一个**（新引导步骤）⇒ 单次清理不够。
  const dom = mount({
    overlayHtml: `<div class="overlay step1" style="position:fixed; inset:0; z-index:1500;">
      <button type="button">跳过</button>
    </div>`,
  });
  const doc = dom.window.document;
  const composer = doc.querySelector("#composer");

  // ⚠️ 监听器要绑在 **document** 上（事件委托）——
  //   否则新插入的按钮没有监听器，第二次点击不会计数（2026-11-20 实测踩到）。
  let clicks = 0;
  doc.addEventListener("click", () => {
    clicks += 1;
    // 点完后换成第二个浮层（**只换一次** —— 否则永远清不干净，
    // 测的就不是「多步」而是「无穷步」了）
    const old = doc.querySelector(".overlay");
    if (old && clicks === 1) {
      old.remove();
      const next = doc.createElement("div");
      next.className = "overlay step2";
      next.setAttribute("style", "position:fixed; inset:0; z-index:1500;");
      next.innerHTML = "<button type='button'>跳过</button>";
      doc.body.appendChild(next);
      Object.defineProperty(next, "offsetWidth", { value: 1000, configurable: true });
      Object.defineProperty(next, "offsetHeight", { value: 700, configurable: true });
    }
  });

  const res = await dismissOverlays(composer, doc, 3, 10);
  assert.equal(res.dismissed, true, "至少关掉过一层");
  assert.equal(
    res.rounds,
    2,
    `两个浮层都要清（实际 rounds=${res.rounds} buttons=${JSON.stringify(res.buttons)} ` +
      `remaining=${JSON.stringify(res.remaining?.overlayClass)}）`,
  );
  // ⚠️ `dismissed` 是**布尔**，「关掉了哪些」在 `buttons` 里。
  //   （2026-11-20 实测踩到：写成 `res.dismissed.length` ⇒ undefined ≠ 2）
  assert.equal(res.buttons.length, 2);
});

test("★ 结构指纹**不含任何文本**（浮层里可能有用户昵称/输入内容）", () => {
  const dom = mount({
    overlayHtml: `<div class="overlay" style="position:fixed; inset:0; z-index:1500;">
      <div class="panel"><button type="button">跳过</button></div>
      <span class="user">张三的秘密对话内容</span>
    </div>`,
  });
  const doc = dom.window.document;
  const ov = findBlockingOverlay(doc.querySelector("#composer"), doc);
  assert.ok(ov);
  assert.ok(ov.structure, "必须有结构指纹");
  assert.ok(
    !ov.structure.includes("张三"),
    "结构指纹里绝不能出现浮层里的文字（那是潜在的用户数据）",
  );
  assert.ok(ov.structure.includes("div.overlay"), "结构指纹要能定位到浮层本身");
});

test("结构指纹要含按钮的形状（不含按钮文字）", () => {
  const dom = mount({
    overlayHtml: `<div class="overlay" style="position:fixed; inset:0; z-index:1500;">
      <button type="button" class="btn-skip">跳过</button>
    </div>`,
  });
  const doc = dom.window.document;
  const ov = findBlockingOverlay(doc.querySelector("#composer"), doc);
  assert.match(ov.structure, /buttons:/);
  assert.match(ov.structure, /btn-skip/);
  assert.ok(!ov.structure.includes("跳过"), "按钮文字不进指纹");
});

// ─────────────────────────────────────────────────────────────────────
// 8 · 登录墙 ≠ 遮挡浮层（2026-11-20 实测踩到）
// ─────────────────────────────────────────────────────────────────────

test("★ 登录容器不能被当成遮挡浮层（处置完全不同：关掉 vs 去登录）", () => {
  // chatglm 未登录时的真机形态（2026-11-20）：
  //   div.login-container，z-index 1002，按钮「获取验证码」「登录→」
  const dom = mount({
    overlayHtml: `<div class="overlay login-container" style="position:fixed; inset:0; z-index:1002;">
      <div class="root-container">
        <button type="button">获取验证码</button>
        <button type="button">登录→</button>
        <span>微信扫码登录　手机号登录　我已阅读并同意《用户协议》和《隐私政策》</span>
      </div>
    </div>`,
  });
  const doc = dom.window.document;
  const composer = doc.querySelector("#composer");

  const ov = findBlockingOverlay(composer, doc);
  assert.equal(ov, null, "登录墙不该被判成遮挡浮层");

  const res = dismissKnownOverlay(composer, doc);
  assert.equal(res.dismissed, false);
  assert.match(res.reason, /没有检测到遮挡浮层/);
});

test("isLoginWall 能认出登录语义", () => {
  assert.equal(isLoginWall({ buttons: ["获取验证码", "登录→"], text: "微信扫码登录手机号登录" }), true);
  assert.equal(isLoginWall({ buttons: ["同意", "不同意"], text: "访问验证请按住滑块" }), false);
  assert.equal(isLoginWall({ buttons: ["跳过"], text: "智能体移入工具箱 1/3" }), false);
});

test("★ 但含「同意」的登录墙仍算登录墙（登录语义优先）", () => {
  // 「我已阅读并同意《用户协议》」里也有「同意」——
  // 若只看弹窗语义，会把这个登录墙当成可关闭的协议弹窗。
  assert.equal(
    isLoginWall({ buttons: ["登录→"], text: "我已阅读并同意《用户协议》和《隐私政策》" }),
    true,
  );
});

// ─────────────────────────────────────────────────────────────────────
// ★ 浮层必须**真的挡在**目标前面（2026-11-21 实测踩到 ⇒ 原判据会**误判**）
//
// 实测（stepfun）：侧边栏 `fixed inset-y-0 z-10 h-svh w-(--sidebar-width)`
// —— `position:fixed` ✔ `z-index:10` ✔ 尺寸 248×813 ✔ 含按钮 ✔
// ⇒ **完全符合**原来所有条件 ⇒ 被判成「浮层挡住了」
// ⇒ 但它在**左边**，输入框在 `417,356`（中间偏右）
// ⇒ 实测 `elementFromPoint(输入框中心)` **就是 TEXTAREA 自己**
// ⇒ **根本没挡** ⇒ 错误消息在骗人 ⇒ 人会去关侧边栏，而真正原因在别处。
// ─────────────────────────────────────────────────────────────────────

test("★ 不在目标前面的浮层**不算**遮挡（stepfun 侧边栏形态）", async () => {
  const { actuallyBlocks } = await import("../src/content/overlay-watch.js");
  // 假浮层：在左边，含按钮，尺寸够大
  const overlay = {
    contains: () => true,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 248, height: 813 }),
  };
  // 目标：在中间偏右
  const target = {
    contains: () => false,
    getBoundingClientRect: () => ({ left: 417, top: 356, width: 854, height: 74 }),
  };
  // elementFromPoint 命中的是 target 自己 ⇒ 没被挡
  const win = { elementFromPoint: () => target };
  assert.equal(actuallyBlocks(overlay, target, win), false, "侧边栏不该被判成遮挡");
});

test("★ 真的盖住目标中心的浮层 ⇒ 算遮挡", async () => {
  const { actuallyBlocks } = await import("../src/content/overlay-watch.js");
  const overlay = {
    contains: (n) => n === overlay,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 900, height: 800 }),
  };
  const target = {
    contains: () => false,
    getBoundingClientRect: () => ({ left: 417, top: 356, width: 854, height: 74 }),
  };
  // elementFromPoint 命中的是 overlay ⇒ 真挡住
  const win = { elementFromPoint: () => overlay };
  assert.equal(actuallyBlocks(overlay, target, win), true);
});

test("★ 命中的是 overlay 的**后代**也算挡住（模态框内部结构常见）", async () => {
  const { actuallyBlocks } = await import("../src/content/overlay-watch.js");
  const child = { tagName: "BUTTON" };
  const overlay = {
    contains: (n) => n === child || n === overlay,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 900, height: 800 }),
  };
  const target = {
    contains: () => false,
    getBoundingClientRect: () => ({ left: 417, top: 356, width: 854, height: 74 }),
  };
  const win = { elementFromPoint: () => child };
  assert.equal(actuallyBlocks(overlay, target, win), true);
});

test("★ 判不了时**保守放行**（不许因为判不了就乱判遮挡）", async () => {
  const { actuallyBlocks } = await import("../src/content/overlay-watch.js");
  const overlay = { contains: () => true };
  const target = { contains: () => false, getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }) };
  // 没有 elementFromPoint ⇒ 判不了
  assert.equal(actuallyBlocks(overlay, target, {}), true, "判不了时保持原行为（保守）");
});

// ─────────────────────────────────────────────────────────────────────
// ★ `win` 必须是**真的**能调 `elementFromPoint` 的那个
//
// ⚠️ 2026-11-21 实测踩到：`findBlockingOverlay` 里 `win = doc.defaultView`
//   而在**内容脚本**（isolated world）里 `document.defaultView` **是 null**
//   ⇒ `win?.elementFromPoint` 不存在 ⇒ `actuallyBlocks` 永远走
//   「判不了 ⇒ 保守放行」⇒ **判据等于没生效**
//   ⇒ 实测：重建后仍误判成「浮层挡住了」。
//
// ⇒ 必须有兜底：`el.ownerDocument.defaultView` 或全局 `window`。
// ─────────────────────────────────────────────────────────────────────

test("★ win 为 null 时必须**兜底**到 ownerDocument / 全局 window", async () => {
  const { actuallyBlocks } = await import("../src/content/overlay-watch.js");
  // 复刻真实情形：doc.defaultView 是 null，但 ownerDocument.defaultView 有
  const ownerWin = {
    elementFromPoint: () => null, // 命中 null ⇒ 判不了
  };
  const overlay = {
    ownerDocument: { defaultView: ownerWin },
    contains: () => true,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 248, height: 813 }),
  };
  const target = {
    contains: () => false,
    getBoundingClientRect: () => ({ left: 417, top: 356, width: 854, height: 74 }),
  };
  // 传 null 当 win（= 复刻 doc.defaultView 为 null）
  const r = actuallyBlocks(overlay, target, null);
  // 兜底生效 ⇒ 用上了 ownerWin ⇒ elementFromPoint 返回 null ⇒ 判不了 ⇒ 保守 true
  assert.equal(r, true, "兜底路径要走到 ownerDocument.defaultView");
});

test("★ win 为 null 且 ownerDocument 也没有时 ⇒ 保守放行", async () => {
  const { actuallyBlocks } = await import("../src/content/overlay-watch.js");
  const overlay = {
    ownerDocument: { defaultView: null },
    contains: () => true,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 248, height: 813 }),
  };
  const target = {
    contains: () => false,
    getBoundingClientRect: () => ({ left: 417, top: 356, width: 854, height: 74 }),
  };
  assert.equal(actuallyBlocks(overlay, target, null), true);
});

// ─────────────────────────────────────────────────────────────────────
// ★ 2026-12-21 实测根因：`elementFromPoint` 是 **Document** 上的方法，
//   **window 上没有** ⇒ 真机上「浮层是不是真的挡住目标」这条判据
//   **从未生效** ⇒ 真机上扩展从不会自动点任何浮层按钮。
//
//   ⇒ 本节守住：命中测试必须能落到 `document.elementFromPoint`，
//   且点按钮时**只在浮层内部**找。
// ─────────────────────────────────────────────────────────────────────

test("★ 命中测试必须走 document.elementFromPoint（真机只有它存在）", () => {
  const dom = new JSDOM(
    `<!doctype html><html><body>
       <textarea id="composer"></textarea>
       <div class="overlay" style="position:fixed; inset:0; z-index:1500;">
         <button type="button">关闭</button>
       </div>
     </body></html>`,
    { url: "https://duck.ai/", pretendToBeVisual: true },
  );
  installGlobals(dom.window);
  const doc = dom.window.document;
  const composer = doc.querySelector("#composer");
  const overlay = doc.querySelector(".overlay");
  Object.defineProperty(overlay, "offsetWidth", { value: 1000, configurable: true });
  Object.defineProperty(overlay, "offsetHeight", { value: 700, configurable: true });

  // ⚠️ 真机形态：**window 上没有** elementFromPoint，**document 上有**。
  assert.equal(
    typeof dom.window.elementFromPoint,
    "undefined",
    "前提：window 上不该有这个方法（真机就是这样）",
  );
  doc.elementFromPoint = () => overlay;

  const ov = findBlockingOverlay(composer, doc);
  assert.ok(ov, "document.elementFromPoint 可用时必须能检出遮挡");
  assert.deepEqual(ov.buttons, ["关闭"]);

  let clicked = null;
  for (const b of doc.querySelectorAll("button")) {
    b.addEventListener("click", () => { clicked = (b.textContent || "").trim(); });
  }
  const res = dismissKnownOverlay(composer, doc);
  assert.equal(res.dismissed, true);
  assert.equal(clicked, "关闭");
});

test("★ 点按钮只在**浮层内部**找（页面上别处同文案按钮不许被点）", () => {
  const dom = mount({
    overlayHtml: `<div class="overlay" style="position:fixed; inset:0; z-index:1500;">
      <button type="button" id="inside">关闭</button>
    </div>
    <div class="elsewhere"><button type="button" id="outside">关闭</button></div>`,
  });
  const doc = dom.window.document;
  const composer = doc.querySelector("#composer");

  const clickedIds = [];
  doc.addEventListener("click", (ev) => {
    const id = ev.target?.closest?.("button")?.id || null;
    clickedIds.push(id);
  });

  const res = dismissKnownOverlay(composer, doc);
  assert.equal(res.dismissed, true);
  assert.deepEqual(clickedIds, ["inside"], "只点浮层里的那个「关闭」");
});
