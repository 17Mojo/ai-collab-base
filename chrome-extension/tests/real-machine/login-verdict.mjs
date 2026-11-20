/**
 * 登录判据（唯一事实源）
 *
 * ## 为什么单独抽出来
 *
 * 2026-11-18 实测暴露：`l2-platform-auto.mjs` 与 `l2-qianwen-auto.mjs` 各自写了一份
 * 「输入框可见 ⇒ 已登录」，而 stepfun 游客态首页**同样渲染输入框**，于是未登录被判成
 * 已登录，直接导入 Pack 发消息，白烧一轮真机并产出 `Response timeout`（台账 N34）。
 *
 * `login-helper.mjs` 里本来就有正确判据（三层），但它是脚本文件，import 会跑主流程，
 * 所以另外两份只能复制粘贴——复制出来的就是两把不同的尺子。这里把它抽成纯模块：
 * 判据只有一份，三个调用点都从这里取。
 *
 * ## 判据（第一层决定 pass/fail）
 *
 * 五件事同时成立才算已登录：
 *   1. 页面没有**可见的登录弹窗容器**（class/id 含 login/passport/sign_in/auth…）；
 *   2. composer（textarea / contenteditable / role=textbox）在视口内可见且尺寸合理；
 *   3. 页面正文里**没有**登录提示语（「请先登录」「微信扫码登录」「未登录」…）；
 *   4. URL 不在认证路径上（`sign_in` / `login` / `auth` / `passport` / `oauth`）。
 *
 * ⚠️ 不要退化成「只要 composer 可见就继续」——那正是 N34 本身。
 *
 * ## 2026-11-19 补强（N63）：弹窗容器检测
 *
 * 原有判据只做正文提示语**子串**匹配。yuanbao / chatglm 的登录墙是「先渲染输入框
 * 与侧栏骨架，再把扫码弹窗盖上」，而弹窗文案异步插入，单次采样常常采不到 ⇒
 * 两站被判成已登录，真机按「有人登录了」直接开跑，产出 3 个 `Response timeout`。
 * 磁盘截图（`evidence/L2-{yuanbao,chatglm}-*-regression.png`）里登录框明明白白。
 *
 * 所以判据的第 1 条改看**容器是否可见**，不看它写了什么字——措辞会变，可见性不会。
 *
 * ## 第二层：登录的是**谁**（只标注，不参与 pass/fail）
 *
 * `accountUnverified` 在「既没有账号信号（头像/昵称/退出登录），也没有 userId」
 * 时为真：此时证据只能说「看起来有人登录了」。**不反过来否掉第一层**——
 * 游客态是否也带匿名 `auth_user_id` 未采样验证，拿未验证的假设当判据比缺字段更坏。
 *
 * 但**写登录证据**（例如把某站登记为「已由真人登录」）必须要求第一层为真且
 * `accountUnverified === false`——这是 spec「新平台先有登录事实再登记」的要求。
 *
 * ## 已知残留风险（**故意的**，不是疏忽）
 *
 * 提示语是对 `document.body.innerText` 前 20000 字做**子串**匹配。若某个已登录页面的
 * 正文里恰好出现这些词（历史会话标题叫「如何实现登录后跳转」、或页面脚本文案提到
 * 「微信登录」），就会被判成未登录，本轮白等一个 LOGIN_WAIT。
 *
 * 之所以接受：这两种错的代价不对称——
 *   - **假阳性**（未登录判成已登录）产生**归因错误**的证据：脚本照常发消息、超时，
 *     结论写成 `Response timeout`，把「没登录」误诊成「产品链路超时」（N34 / N63 都是）；
 *   - **假阴性**（已登录判成未登录）不产生任何结论，且失败信息里带着命中的提示语原文，
 *     一眼能看出是文案误命中还是真没登录。
 *
 * 宁可无结论，也不要错结论。
 */

/** 页面正文出现即判「未登录」的提示语。 */
export const LOGIN_HINTS = [
  "请先登录",
  "登录后",
  "扫码登录",
  "微信扫码登录", // 2026-11-19 chatglm 登录弹窗标题，原清单只有「扫码登录」，漏判
  "微信登录", // 2026-11-19 yuanbao 登录弹窗标题
  "请使用微信扫描", // 2026-11-19 yuanbao 弹窗副标题「请使用微信扫描二维码登录」
  "立即登录",
  "登录 / 注册", // 2026-11-18 stepfun：游客态首页也有输入框，但侧栏带这个 CTA
  "手机号登录",
  "邮箱登录",
  "未登录", // 2026-11-19 yuanbao 左下角账号区原文
  "Sign in",
  "Log in",
];

/** URL 命中即判「仍在认证页」。各站分隔符不一（sign_in / sign-in / signin / log_in）。 */
export const AUTH_PATH = /sign[_-]?in|log[_-]?in|passport|\/auth|oauth/i;

/**
 * 登录弹窗容器：class/id 命中这些词，且**真的可见**。
 *
 * 2026-11-19 事故的直接原因：yuanbao 与 chatglm 都是「页面先渲染输入框与侧栏骨架，
 * 再把登录弹窗盖在上面」。所以 `composerVisible === true` 与「已登录」根本没有关系——
 * 输入框就在弹窗底下。原有判据只看正文提示语，而弹窗文案是异步插入的，
 * 单次采样常常采不到，于是两站都被判成已登录。
 *
 * 判据改为看**容器本身**是否可见：这比文字匹配稳，因为它不依赖文案措辞。
 */
export const LOGIN_CONTAINER = /login|passport|sign[_-]?in|auth|qrcode|qr-code/i;

/** 账号区（头像/昵称）容器，用于拿「正向」账号信号。 */
export const ACCOUNT_CONTAINER = /avatar|user-?info|userinfo|profile|account|user-?name|nickname/i;

/** 只有已登录会话才出现的操作。 */
export const LOGOUT_HINTS = ["退出登录", "退出账号", "切换账号", "注销登录"];

/**
 * 账号区里的「登录入口」文案。
 *
 * 2026-11-19 二次误判：chatglm 账号区写「登录 登录送积分好礼」、yiyan 写「请登录」，
 * 我按「账号区有文字 ⇒ 有账号信号」把它们判成了已登录 —— 但它们恰恰是**未登录**的铁证：
 * 登录后的账号区应该显示昵称/头像，不会显示「登录」按钮。
 *
 * 所以账号区的文字要先分流：命中这里的算**登录入口（负向）**，剩下的才算昵称（正向）。
 */
export const LOGIN_CTA = /^\s*(请)?(微信|手机号|邮箱|账号)?(扫码)?登录\s*$|登录\s*\/\s*注册|登录送|立即登录|去登录/;

/**
 * **页面级**登录入口：整段文本恰好是登录/注册入口，一字不多。
 *
 * 与 {@link LOGIN_CTA} 的区别只在**是否锚定整段**，而这个区别是有意的：
 * LOGIN_CTA 用在账号容器内部，容器的语义已经把范围收窄了，所以 `登录送` 这种
 * 宽松分支是安全的；页面级扫描没有那层语义约束，必须整段锚定，
 * 否则「登录送 100 积分」这类营销 banner 会把已登录判成未登录。
 *
 * ## 为什么需要页面级（2026-11-19 N68）
 *
 * stepfun 游客态的左下角「登录」是一个 `<button>`，祖先链是
 * `li.group/menu-item → ul → div → div`，**类名里一个 account/avatar/nickname 都没有**
 * ⇒ `ACCOUNT_CONTAINER` 匹配不上 ⇒ 那个「登录」既没进 `loginCta`（负向证据），
 * 也没进昵称候选。于是三层判据全部通过，只有 `accountUnverified` 为真，
 * 而它按设计**不参与** pass/fail —— 游客态被判成已登录。
 *
 * 现场证据：`evidence/stepfun-guest-cta-2026-11-19.json`。
 * 当时的症状是 L2 跑出 `Response timeout`（点得动但游客发不出去），
 * 归因方向被引到「产品链路超时」上，而真因是没登录。
 */
export const LOGIN_CTA_EXACT =
  /^\s*(立即|去|请)?(微信|手机号|邮箱|账号)?(扫码)?登录\s*$|^\s*登录\s*\/\s*注册\s*$/;

/**
 * 在页面里采一次登录相关状态。只读：不点、不发、不改任何站点数据。
 *
 * @param {{evaluate: Function}} page - Playwright Page
 * @returns {Promise<{url?: string, composerVisible?: boolean, hints?: string[],
 *   title?: string, account?: {userIds: Object, userId: string|null, asideText: string},
 *   error?: string}>}
 */
export async function probeLogin(page) {
  return page
    .evaluate(
      ({ hints, logoutHints, loginRe, accountRe, ctaRe, ctaExactRe }) => {
        const loginContainer = new RegExp(loginRe, "i");
        const accountContainer = new RegExp(accountRe, "i");
        const loginCta = new RegExp(ctaRe);
        const loginCtaExact = new RegExp(ctaExactRe);

        const visible = (el, minW, minH) => {
          const r = el.getBoundingClientRect();
          const st = window.getComputedStyle(el);
          return (
            r.width >= minW &&
            r.height >= minH &&
            st.display !== "none" &&
            st.visibility !== "hidden" &&
            Number(st.opacity) > 0.05
          );
        };

        const comp = [...document.querySelectorAll(
          'textarea, div[contenteditable="true"], div[data-slate-editor="true"], [role="textbox"]',
        )].filter((el) => {
          const r = el.getBoundingClientRect();
          const st = window.getComputedStyle(el);
          return r.width > 50 && r.height > 10 && st.display !== "none" && st.visibility !== "hidden";
        });
        const body = (document.body?.innerText || "").slice(0, 20000);

        // —— 登录弹窗：看容器是否可见，不依赖弹窗文案 ——
        // 只认「容器自身的 class/id 命中登录词」且尺寸够大（≥200×150）的元素：
        // 小尺寸的往往是小图标/隐藏模板，不算登录墙。
        const modalEls = [...document.querySelectorAll("div,section,[role=dialog],dialog")]
          .filter((el) => {
            const tag = `${el.className || ""} ${el.id || ""}`;
            return loginContainer.test(tag) && visible(el, 200, 150);
          })
          .sort((a, b) => {
            const ra = a.getBoundingClientRect();
            const rb = b.getBoundingClientRect();
            return rb.width * rb.height - ra.width * ra.height;
          });
        const topModal = modalEls[0];
        const loginModal = topModal
          ? {
              visible: true,
              cls: String(topModal.className || "").slice(0, 80),
              text: (topModal.innerText || "").replace(/\s+/g, " ").trim().slice(0, 120),
            }
          : { visible: false, cls: "", text: "" };

        // —— 正向账号信号：头像 / 昵称 / 只有登录后才有的操作 ——
        const acctEls = [...document.querySelectorAll("div,span,a,button,header,aside")]
          .filter((el) => {
            const tag = `${el.className || ""} ${el.id || ""}`;
            if (!accountContainer.test(tag)) return false;
            if (!visible(el, 20, 12)) return false;
            const t = (el.innerText || "").trim();
            return t.length > 0 && t.length <= 60;
          })
          .slice(0, 5);
        const avatarImgs = [...document.querySelectorAll("img,canvas")].filter((el) => {
          const src = String(el.getAttribute("src") || el.className || "");
          return /avatar|head|portrait|user/i.test(src) && visible(el, 16, 16);
        });
        const logoutAffordance = logoutHints.some((t) => body.includes(t));
        const texts = acctEls.map((e) => (e.innerText || "").replace(/\s+/g, " ").trim());
        // 账号区文字分流：登录入口是**负向**证据，剩下才算昵称。
        const ctaTexts = texts.filter((t) => loginCta.test(t));
        const nickTexts = texts.filter((t) => !loginCta.test(t) && !t.includes("未登录"));
        const accountSignal = {
          texts,
          loginCta: ctaTexts,
          nicks: nickTexts,
          avatarCount: avatarImgs.length,
          logoutAffordance,
          // 「有账号信号」只认这三样：退出登录 / 头像 / 像昵称的文字。
          // 登录入口绝不算——那正是未登录的证据。
          confirmed: logoutAffordance || avatarImgs.length > 0 || nickTexts.length > 0,
        };

        // —— 第二层：身份信号（只用于「是谁」，不参与 pass/fail）——
        const userIds = {};
        try {
          for (let i = 0; i < localStorage.length; i += 1) {
            const k = localStorage.key(i);
            if (/^(auth_user_id|user_?id|uid)$/i.test(k || "")) userIds[k] = localStorage.getItem(k);
          }
        } catch {
          /* 某些上下文禁用 localStorage，忽略 */
        }
        const asides = [...document.querySelectorAll("aside, nav")]
          .map((e) => (e.innerText || "").replace(/\s+/g, " ").trim())
          .filter(Boolean)
          .sort((a, b) => b.length - a.length);
        const asideText = (asides[0] || "").slice(0, 200);

        // —— 页面级登录入口：不限于账号容器 ——
        //
        // 2026-11-19 N68：stepfun 游客态的「登录」按钮祖先链是 li.menu-item → ul → div，
        // 类名里没有 account/avatar ⟹ 上面的账号容器扫描看不到它 ⟹ 游客态被判成已登录。
        // 这里按「可交互控件 + 整段文本恰好是登录入口」补一条页面级扫描。
        // 只看 button/a/[role=button]，且必须整段匹配 —— 营销文案「登录后查看更多」不命中。
        const pageCta = [...document.querySelectorAll('button, a, [role="button"]')]
          .filter((el) => {
            if (!visible(el, 20, 12)) return false;
            const t = (el.innerText || "").replace(/\s+/g, " ").trim();
            return t.length > 0 && t.length <= 12 && loginCtaExact.test(t);
          })
          .slice(0, 5)
          .map((el) => ({
            text: (el.innerText || "").replace(/\s+/g, " ").trim(),
            tag: el.tagName.toLowerCase(),
            cls: String(el.className || "").slice(0, 80),
          }));

        return {
          url: location.href,
          composerVisible: comp.length > 0,
          hints: hints.filter((t) => body.includes(t)),
          loginModal,
          accountSignal,
          pageCta,
          title: document.title,
          account: {
            userIds,
            userId: Object.values(userIds).find(Boolean) || null,
            asideText,
          },
        };
      },
      {
        hints: LOGIN_HINTS,
        logoutHints: LOGOUT_HINTS,
        loginRe: LOGIN_CONTAINER.source,
        accountRe: ACCOUNT_CONTAINER.source,
        ctaRe: LOGIN_CTA.source,
        ctaExactRe: LOGIN_CTA_EXACT.source,
      },
    )
    .catch((e) => ({ error: String(e.message).slice(0, 120) }));
}

/**
 * 由 {@link probeLogin} 的状态给出结论。纯函数，可单测。
 *
 * @param {Object} s - probeLogin 的返回
 * @returns {{loggedIn: boolean, why: string, accountUnverified?: boolean}}
 */
export function verdictOf(s) {
  if (!s || s.error) return { loggedIn: false, why: s?.error || "探测失败" };
  if (AUTH_PATH.test(String(s.url || ""))) return { loggedIn: false, why: `仍在认证页 ${s.url}` };
  // 登录弹窗优先于一切：输入框就压在弹窗底下，此时 composerVisible 毫无意义。
  if (s.loginModal?.visible) {
    const t = s.loginModal.text ? `「${s.loginModal.text.slice(0, 40)}」` : "";
    return {
      loggedIn: false,
      why: `登录弹窗可见 ${t}(.${s.loginModal.cls || "?"})`,
    };
  }
  if (!s.composerVisible) return { loggedIn: false, why: "输入框不可见" };
  if (Array.isArray(s.hints) && s.hints.length) {
    return { loggedIn: false, why: `页面仍提示「${s.hints[0]}」` };
  }
  // 账号区只有「登录」入口 ⇒ 未登录。登录后的账号区会显示昵称/头像。
  // （chatglm「登录 登录送积分好礼」、yiyan「请登录」——2026-11-19 二次误判点）
  if (Array.isArray(s.accountSignal?.loginCta) && s.accountSignal.loginCta.length) {
    return {
      loggedIn: false,
      why: `账号区只有登录入口「${s.accountSignal.loginCta[0].slice(0, 24)}」`,
    };
  }
  // 页面任何位置有「登录」入口，同样是否定证据（2026-11-19 N68）。
  // 必须放在账号容器那条之后：容器内的判据更精确，原因描述也更有指向性。
  if (Array.isArray(s.pageCta) && s.pageCta.length) {
    const c = s.pageCta[0];
    return {
      loggedIn: false,
      why: `页面上仍有登录入口「${c.text}」(${c.tag}${c.cls ? `.${c.cls.slice(0, 40)}` : ""})，游客态`,
    };
  }
  // 第一层通过。第二层只是**标注**，绝不回头否定第一层。
  const accountUnverified = !(s.accountSignal?.confirmed || s.account?.userId);
  return {
    loggedIn: true,
    why: accountUnverified
      ? "输入框可见 + 无登录提示 + 非认证路径 + 无登录弹窗（⚠️ 未取到任何账号信号，只能说「看起来有人登录了」）"
      : "输入框可见 + 无登录提示 + 非认证路径 + 无登录弹窗 + 已取到账号信号",
    accountUnverified,
  };
}
