/**
 * 登录等待期的**凭据判据**（N71 ④）
 *
 * ## 为什么需要它
 *
 * 2026-11-20 13:30 的实测：chatglm 的 L2 跑起来后，
 * **凭据明明在**（`chatglm_token` ×1、`chatglm_refresh_token` ×1，
 * 都是持久 cookie，到期日一个在 2026-12-20、一个在 2027-05-19），
 * 但页面判「游客态」⇒ 脚本**干等 15 分钟等人扫码**。
 *
 * ⇒ 而那 15 分钟是**白等的**：动态层读出来 `is_guest: true`
 * ⇒ token 已被**同名覆盖成游客版** ⇒ **人扫码也换不回被覆盖的那个 token**
 * （服务端只认 cookie 里那一份）。
 *
 * ⇒ 判据必须在**等待之前**就给出「等下去有没有用」。
 *
 * ## 三种处置
 *
 * | 凭据事实 | 含义 | 处置 |
 * |---|---|---|
 * | `absent` | 从来没登录过（凭据不在） | **等人扫码** —— 正常等 |
 * | `guest-covered` | 凭据在，但 `is_guest:true`（同名覆盖成游客版） | **等人没用** ⇒ 立即说清「得重新登录 / 得让 token 不被覆盖」 |
 * | `present` | 凭据在，且是真凭据 | **不该喊人** ⇒ 页面没认是别的事（走 N70 三分类或别的判据） |
 *
 * ## 为什么要区分「不在」与「在但是游客版」
 *
 * 这两件事在回执里长得几乎一样（都是「页面显示未登录」），
 * 但**处置完全相反**：
 * - 「不在」⇒ 人扫一下码就好 ⇒ **等**；
 * - 「在但是游客版」⇒ 人扫了码，cookie 里的 token **还是那个游客版**
 *   （除非站点自己刷新）⇒ **白等 15 分钟**。
 *
 * ⚠️ 判据**只读**，不点不写不重签 —— 一切写动作都不做
 *   （「重签游客版 token」是站点行为，不是我们能代劳的）。
 */

/** 凭据处置的枚举 */
export const CREDENTIAL_DISPOSITION = {
  /** 凭据不在 ⇒ 该等人扫码 */
  ABSENT: "absent",
  /** 凭据在但已是游客版 ⇒ 等人没用 */
  GUEST_COVERED: "guest-covered",
  /** 凭据在且是真凭据 ⇒ 不该喊人 */
  PRESENT: "present",
  /** 拿不到事实 ⇒ 不猜 */
  UNKNOWN: "unknown",
};

/** 各站的关键凭据 cookie（与 credential-fingerprint.mjs 的 KEY_COOKIES 对齐） */
export const PLATFORM_CREDENTIALS = {
  chatglm: ["chatglm_token", "chatglm_refresh_token"],
  // ⚠️ 2026-11-24 更正（N149）：原来还带着 `hy_token` —— 它是**元宝**的凭据
  //   （宿主 `.tencent.com`），浏览器根本不会发给 `yiyan.baidu.com`。
  //   ⇒ 后果是**假阳性**：只要元宝登录着，yiyan 的 `staticHas` 就为真
  //     ⇒ 判「凭据在」⇒ `waitUseful: false` ⇒ 不喊人扫码 ⇒ 实际掉线也干等到超时。
  //   ⇒ 凭据名必须**这一站看得见**（宿主作用域），守护见
  //     `login-credential-verdict.test.mjs` 的「每个凭据名都得能被对应平台看到」。
  yiyan: ["BDUSS"],
  stepfun: ["Oasis-Token", "Oasis-Webid"],
  // ⚠️ 2026-11-21 更正：yuanbao 的凭据 cookie 也**改名了** ——
  //   实测（登录后读 cookie 库）：`yuanbao.tencent.com` 上只有
  //   `561553b295037d16` / `_TDID_CK`（**访客/埋点**），
  //   真正的凭据在 **`.tencent.com`** 上：`hy_token` + `hy_user`。
  //
  // ⚠️ 2026-11-24 更正（N154）：上面那句「`yb_token` / `yb_user_id` 已经不存在」
  //   **说错了一半** —— 它们不是不存在，是**从来不是 cookie**：
  //   `2026-11-19` 的登录态审计原文就写着「yuanbao | **localStorage** `yb_token` / `yb_user_id`」，
  //   而 `7fd423c`（N71④）建这张表时把它们当 cookie 名抄了进来。
  //   ⇒ 后果是**静默失效**：`staticHas` 查的是 cookie 库，那里永远没有这两个名字，
  //     于是它们既不起作用、也不会报错，就这样躺了三天。
  //   实测（`credential-distinctiveness-yuanbao-2026-11-24T13-57-04.json`）：
  //     游客 localStorage：无 `yb_token` / 无 `yb_user_id`
  //     登录 localStorage：`yb_token` **600 字符**、`yb_user_id` **32 字符**
  //   ⇒ 它们是**有区分力的真凭据**，只是载体是 localStorage ⇒ 已移到
  //     `PLATFORM_STORAGE_CREDENTIALS.yuanbao`（见下方那张表）。
  yuanbao: ["hy_token", "hy_user"],
  // ⚠️ 2026-11-21 更正：kimi 站点**改了 cookie 名** ⇒ 原来的 `ds_session_id` 已经不在了。
  //   实证（`auth-surface-2026-11-19.json` 的 `credLikeKeys` / `raw.cookieNames`）：
  //     deepseek ⇒ `ds_session_id(S)`（(S) = 会话型）
  //     kimi     ⇒ `HMACCOUNT(S)`（(S) = 会话型）← **它才是 kimi 的凭据样 cookie**
  //   ⇒ 两者处在**同一位置**：该站**唯一**的「像凭据」的 cookie，且都是会话型。
  //   ⇒ 旧清单会让「凭据在不在」判错 ⇒ **等扫码白等**（今天实测：kimi 明明已登录，
  //     驱动却报「凭据判据[absent]：没有登录凭据 —— 需要人扫码」）。
  // ⚠️ 2026-11-24 更正（N149）：`ds_session_id` 从 kimi 的清单里**去掉** ——
  //   实测它只出现在 `chat.deepseek.com`（deepseek 的凭据）。留在 kimi 里意味着
  //   「只要 deepseek 登录着，kimi 就被判成有凭据」⇒ 假阳性 ⇒ 不喊人扫码 ⇒ 干等。
  //   kimi 真正凭据样 cookie 是 `HMACCOUNT(S)`（见上一段 2026-11-21 的实证）。
  //   ⚠️ 它现在是**未观测**状态（当前 profile 里没有）⇒ 有效性无法复核，
  //     下次去真机核一遍（`SITES=kimi node tests/real-machine/auth-surface-probe.mjs`）。
  kimi: ["HMACCOUNT"],
  deepseek: ["ds_session_id"],
};

/**
 * 凭据**不在 cookie 里**的站点：它把登录态放在 localStorage。
 *
 * ## 为什么必须单列（2026-11-24 实测，N148）
 *
 * `deepseek: ["ds_session_id"]` 是**会话型** cookie（`(S)`，浏览器一关就没）。
 * 于是「凭据在不在」这件事在 deepseek 上**取决于浏览器这轮才开**：
 *
 * ```
 * 冷启动那一轮（L2-deepseek-auto-2026-11-24.json，11:19）：
 *   credentialLive.present = []      ← 判据读到的
 *   而这次运行**成功了**（matchesExpected、22 字、9.9s）
 *
 * 单独采一次鉴权面（auth-surface-deepseek-20261124-203014.json，12:30）：
 *   loggedIn = true
 *   cookieNames = [HWWAFSESTIME(S), HWWAFSESID(S), ds_session_id(S), .thumbcache_…]
 *   lsKeys 里 = [settingsJwt, userToken, …]
 * ```
 *
 * ⇒ **「cookie 里没有」在 deepseek 上推不出「没登录」**：真凭据是 localStorage 的
 *   `userToken` / `settingsJwt`，而 cookie 那份是会话型、可随时不在。
 * ⇒ 不补这一层，判据会报 `[absent] 没有登录凭据 —— 需要人扫码`，而人明明登录着
 *   —— 与 kimi 同一个病（kimi 是**名字改了**，deepseek 是**凭据压根不在 cookie 里**）。
 *
 * ## 采什么
 *
 * 只采 localStorage 的**键名**（与 `auth-surface-probe.mjs` 同一红线：不读 value）。
 * 键名在 ⇒ 该站种过 token；**这不等于「已登录」**，登录与否仍以页面判据为准。
 */
export const PLATFORM_STORAGE_CREDENTIALS = {
  deepseek: ["userToken", "settingsJwt"],
  // ★ 2026-11-24（N154）：yuanbao 的 `yb_token` / `yb_user_id` **搬到这里** ——
  //   它们一直是 localStorage 键，不是 cookie（`7fd423c` 建清单时抄错了载体，
  //   于是 `staticHas` 查 cookie 库时永远查不到，静默失效三天）。
  //   实测（`credential-distinctiveness-yuanbao-2026-11-24T13-57-04.json`）：
  //     游客：两个键都**没有** ｜ 登录态：`yb_token` 600 字符、`yb_user_id` 32 字符
  //   ⇒ 与 deepseek 的 `userToken`（游客也有）**不同**：这里键在不在本身就是区分。
  yuanbao: ["yb_token", "yb_user_id"],
};

/** localStorage 侧凭据名并集（去重）。 */
export const ALL_STORAGE_CREDENTIALS = [
  ...new Set(Object.values(PLATFORM_STORAGE_CREDENTIALS).flat()),
];

/**
 * 这些凭据读数对**本平台**没有区分力 —— 因为**游客态也一模一样**（N152）。
 *
 * ## 这是同一个判据的另一个方向的错
 *
 * N148 修的是「凭据在、却被判 absent ⇒ 白喊人扫码」（**假阴性**）。
 * 修完之后判据在 deepseek 上给出 `PRESENT`；2026-11-24 真机把它验成了
 * **另一个方向**：游客态同样满足条件 ⇒ 判据**恒为 PRESENT**（**假阳性**）。
 *
 * ## 实测（2026-11-24，两件事都做了）
 *
 * `evidence/coldstart-once-deepseek-2026-11-24T13-39-14.json`（真机 profile）
 * 与一个**全新临时 profile 首访**（干净、无任何凭据）对照：
 *
 * | 观测 | 游客（全新 profile 首访） | 登录态（真机 profile） |
 * |---|---|---|
 * | URL | `chat.deepseek.com/sign_in` | `chat.deepseek.com/` |
 * | cookie 库 `ds_session_id` | **有**，`is_httponly=1`，加密值 **83 B** | 有，`is_httponly=1`，加密值 **83 B** |
 * | localStorage `userToken` | **有**，30 字符 | 有，92 字符 |
 * | localStorage `settingsJwt` | **有**，30 字符 | 有，419 字符 |
 *
 * ⇒ 判据只看「键在不在」，而键在不在**两边完全一样** ⇒ 它分不清登录与游客。
 *   值是能区分的（30 vs 92 / 419），但那是**长度阈值**，属于新的魔法数；
 *   而 `ds_session_id` 加密后长度相同（83 B），连阈值都拿不到。
 * ⇒ 诚实的做法是**不判**：返回 `UNKNOWN`，并明确说「以页面判据为准」。
 *
 * ## 代价（为什么 UNKNOWN 比 PRESENT 便宜）
 *
 * `waitUseful: false` 的唯一消费方是 `l2-platform-auto.mjs` 的「页面判未登录」分支：
 * 它据此**提前结束**并输出「继续等没用，请改走重新登录 / 服务端会话恢复」。
 * ⇒ 真掉线时，假阳性会把用户引向「查服务端会话」，而**不提示去扫码**。
 * 相比之下 `UNKNOWN` 只是「不下断言 + 继续等」——最坏是等满时限，不会指错路。
 *
 * ⚠️ 别把这张表当永久结论：站点一旦改了 token 形态（例如游客不再写 `userToken`），
 *   这里就该删掉并补一条会咬的测试。每条都必须带**当时的实测数字**，否则无从复核。
 */
export const PLATFORM_INDISTINCTIVE = {
  deepseek: {
    cookie: ["ds_session_id"],
    storage: ["userToken", "settingsJwt"],
    evidence:
      "2026-11-24：干净 profile 首访 /sign_in 时，cookie 库已有 ds_session_id（加密 83 B，" +
      "与登录态相同）、localStorage 已有 userToken(30)/settingsJwt(30)（登录态为 92/419）",
  },
};


/**
 * **全部**关键凭据 cookie 名（去重后的并集）。
 *
 * ## 为什么要集中在一处
 *
 * 2026-11-20 实测：`l2-platform-auto.mjs` 里自己抄了一份
 * `["chatglm_token","BDUSS","hy_token","Oasis-Token","yb_token"]`，
 * 与 {@link PLATFORM_CREDENTIALS} **对不上**（少 `chatglm_refresh_token` /
 * `Oasis-Webid` / `yb_user_id` / `ds_session_id`）。
 *
 * ⇒ 两处清单漂移 ⇒ 「某站的凭据在不在」判错 ⇒ **登录判据跟着错**。
 * ⇒ 名单**只此一份**，别处 import。
 */
export const ALL_CREDENTIALS = [
  ...new Set(Object.values(PLATFORM_CREDENTIALS).flat()),
];

/**
 * 把「凭据事实」翻译成「该怎么处置」。
 *
 * @param {object} facts - 凭据事实
 * @param {string} [facts.platform] - 平台 id
 * @param {string[]} [facts.present] - 页面 cookie 里**在的**关键凭据名
 * @param {string[]} [facts.storagePresent] - localStorage 里**在的**凭据键名（只键名，不 value）
 * @param {{present: boolean, isGuest: boolean|null, hasGuestField: boolean}} [facts.chatglmToken]
 * @param {object} [facts.staticFp] - 静态指纹（cookie 库里读到的）
 * @returns {{
 *   disposition: string,
 *   waitUseful: boolean,
 *   headline: string,
 *   why: string,
 *   detail: object,
 * }}
 */
export function credentialDisposition(facts = {}) {
  const { platform, present = [], chatglmToken = null, staticFp = null } = facts;
  const relevant = PLATFORM_CREDENTIALS[platform] || [];
  // 这两项只依赖 `facts`，提到最前面：①.0 的短路分支也要用它们，
  // 留在原位会踩 TDZ（`Cannot access 'storagePresent' before initialization`）。
  const storageRelevant = PLATFORM_STORAGE_CREDENTIALS[platform] || [];
  const storagePresent = Array.isArray(facts.storagePresent) ? facts.storagePresent : [];

  // ── ①.0 这站的读数**分不清登录与游客** ⇒ 什么都不判（N152）──
  //
  // ⚠️ 必须在**所有**分支之前：别的分支都建立在「读到的东西能当证据」这个前提上，
  //   而这个前提在本平台不成立。放在后面就会出现「守卫写了但绕得过」——
  //   比如 deepseek 若先命中 ③（cookie 库里有 `ds_session_id`），就永远走不到这里。
  const ind = PLATFORM_INDISTINCTIVE[platform];
  if (ind) {
    return {
      disposition: CREDENTIAL_DISPOSITION.UNKNOWN,
      waitUseful: true,
      headline: "这站的凭据读数分不清「登录」与「游客」—— 以页面判据为准",
      why:
        `游客态与登录态的读数**形状相同**：cookie 库里的 ` +
        `${ind.cookie.join(" / ")} 两边都有，localStorage 的 ` +
        `${ind.storage.join(" / ")} 两边也都有` +
        `（实测 ${ind.evidence}）` +
        ` ⇒ 「键在」推不出「凭据在」，也推不出「不在」` +
        ` ⇒ 本判据对这站**没有区分力**，不下任何断言`,
      nextActions: [
        "以**页面判据**（login-verdict：是否被重定向到 /sign_in、有无登录墙）为准",
        "**不要**因为这里说「凭据在」就停止等人扫码 —— 也可能是游客态",
        "若页面判未登录 ⇒ 那就是真掉线，按扫码流程走",
      ],
      detail: {
        presentNames: present,
        staticHas: false,
        storagePresent,
        indistinctive: ind,
      },
    };
  }

  // ── ① 游客版 token：等���没用 ──
  //
  // ⚠️ 这一条**优先于**「凭据在不在」——
  //   因为 `chatglm_token` 明明在（名字在 cookie 里），
  //   但它是游客版 ⇒ 服务端不认 ⇒ 等人扫码也换不回被覆盖的那一份。
  if (chatglmToken?.present && chatglmToken.isGuest === true) {
    return {
      disposition: CREDENTIAL_DISPOSITION.GUEST_COVERED,
      waitUseful: false,
      headline: "凭据被同名覆盖成游客版 —— 等人扫码没有用",
      why:
        `cookie 里的 ${relevant[0] || "token"} 存在，但解码后 is_guest=true` +
        `（游客版 token）⇒ 服务端不认它` +
        `⇒ 人在页面上扫码也不会换回 cookie 里这一份` +
        `⇒ **继续等下去是白等**`,
      // ★ 可执行的下一步 —— 光说「没用」不够，得说「那该干什么」
      nextActions: [
        "在浏览器窗口里**重新登录一次**（扫码 + 完成登录流程）",
        "⚠️ 若登录后**仍是游客态** ⇒ 是站点把真 token 覆盖成了游客版，" +
          "此时**清掉站点 cookie 再登录**（站点会重新签发真凭据）",
        "清 cookie 前先确认这份 profile 里**没有别的站点的登录态**要一起丢",
      ],
      detail: {
        presentNames: present,
        guestCovered: true,
        staticTotal: staticFp?.total ?? null,
        staticByHost: staticFp?.byHost ?? null,
      },
    };
  }

  // ── ② 凭据不在 ⇒ 该等人 ──
  //
  // 判据：**页面上**（能读到 cookie 的那些）与**库里**（静态指纹）都查。
  const liveHas = present.length > 0;
  // ⚠️ 同样要认**两种形状**（数组 / 聚合对象）——
  //   只认聚合形状的话，任何把 `readCookieFingerprint()` 的原始结果递进来的调用方
  //   都会得到 `staticHas = false` ⇒ 「库里有」被读成「不在」⇒ 白等人扫码。
  const staticCountOf = (n) => {
    const v = staticFp?.byName?.[n];
    if (Array.isArray(v)) return v.length;
    if (v && typeof v === "object") return v.count ?? 0;
    return 0;
  };
  const staticHas =
    relevant.length > 0 ? relevant.some((n) => staticCountOf(n) > 0) : false;

  // ── ①.5 凭据不在 cookie 里，但在 localStorage 里（N148）──
  //
  // deepseek 就是这一类：`ds_session_id` 是**会话型** cookie（关浏览器就没），
  // 真凭据在 localStorage 的 `userToken` / `settingsJwt`。
  // 只看 cookie ⇒ 冷启动那轮必报 `[absent] 需要人扫码`，而人明明登录着 ⇒ 白等。
  //
  // ⚠️ 这**不是**「已登录」的证明：键名只说明该站种过 token。
  //   所以处置与 `PRESENT` 同档（不该喊人扫码、别干等），但措辞必须区分开。
  const storageHas = storageRelevant.some((n) => storagePresent.includes(n));

  // ⚠️ 2026-11-24（N152）状态说明：这个分支**不是死代码，但命中面很窄**。
  //   · deepseek 被 ①.0 的 `PLATFORM_INDISTINCTIVE` 短路（它的键游客态也有 ⇒ 判「在」是假阳性）；
  //   · **yuanbao 会走到这里**（N154 把 `yb_token` / `yb_user_id` 从 cookie 清单搬到
  //     localStorage 清单）—— 而它们的键在不在**确实能区分**（游客没有，登录有 600/32 字符），
  //     所以这里判 PRESENT 是对的。
  //   ⇒ 别因为「某站走不到」就删分支；先看有没有别的站走得到。
  //     真要删，必须同时说清 `PLATFORM_STORAGE_CREDENTIALS` 这份契约由谁来兑现。

  // ★ 哪些关键凭据是 **HttpOnly** —— 页面 `document.cookie` **永远**读不到（N148 补）。
  //
  // 2026-11-24 实测（cookie 库直读 is_httponly）：
  //   BDUSS(baidu) / hy_token(.tencent) / Oasis-Token / ds_session_id ⇒ HttpOnly = true
  //   chatglm_token / chatglm_refresh_token / hy_user              ⇒ HttpOnly = false
  //
  // ⇒ `credentialLive.present: []` 在 yiyan / stepfun / deepseek 上是**结构性的**，
  //   不是「凭据不在」。回执里必须能把这两件事分开，否则读者只能猜。
  // ⚠️ `staticFp.byName[name]` 有**两种形状**，两种都要认：
  //   · `readCookieFingerprint()`  → 这一名字下的 cookie **数组**（每项带 `httpOnly`）
  //   · `credentialFingerprint()`  → **聚合对象** `{count, httpOnlyCount, …}`（L2 回执用的是这个）
  //   只认一种 ⇒ 另一个调用方那边恒为 false ⇒ 「看不到」被读成「不在」。
  const isBlind = (n) => {
    const v = staticFp?.byName?.[n];
    if (Array.isArray(v)) return v.some((c) => c.httpOnly === true);
    if (v && typeof v === "object") return (v.httpOnlyCount ?? 0) > 0;
    return false;
  };
  const liveBlindNames = relevant.filter(isBlind);

  if (!liveHas && !staticHas && storageHas) {
    return {
      disposition: CREDENTIAL_DISPOSITION.PRESENT,
      waitUseful: false,
      headline: "凭据在 localStorage 里（这站不靠 cookie）—— 不该喊人扫码",
      why:
        `cookie 里没有 ${relevant.join(" / ") || "关键凭据"}，但 localStorage 里有 ` +
        `${storageRelevant.filter((n) => storagePresent.includes(n)).join(" / ")}` +
        `⇒ 这站的登录态**不以 cookie 为准**（deepseek 的 \`ds_session_id\` 是会话型，关浏览器就没）` +
        `⇒ 「cookie 里没有」推不出「没登录」⇒ **别再喊人扫码、也别干等**`,
      nextActions: [
        "以**页面判据**为准（login-verdict 的账号信号），不以 cookie 有无为准",
        "若页面判未登录 ⇒ 那才是真掉线，此时 localStorage token 也已被清 ⇒ 走扫码流程",
      ],
      detail: {
        presentNames: present,
        staticHas: false,
        storagePresent,
        storageRelevant,
        liveBlindNames,
      },
    };
  }

  if (!liveHas && !staticHas) {
    // ── ①.9 读失败 ≠ 读到 0（N150）──
    //
    // ★ 这是同一把尺子的第三种错法，也是最笨的一种：
    //   两路读数（页面 cookie / cookie 库）有一路**报错**时，调用方把错误丢掉、
    //   把空数组递下来 ⇒ 这里看到的就是「什么都没有」⇒ 判 `[absent] 没有登录凭据
    //   —— 需要人扫码` ⇒ **把人叫去扫一个可能根本不需要扫的码**。
    //
    //   ABSENT 是一句**肯定**的断言（「不在」），它需要两路读数都健康才配说。
    //   任一路读失败 ⇒ 只能说 UNKNOWN：继续等（不提前结束），但不许下断言、不许喊人。
    const readErrors = [facts.liveError, facts.staticError].filter(Boolean);
    if (readErrors.length) {
      return {
        disposition: CREDENTIAL_DISPOSITION.UNKNOWN,
        waitUseful: true,
        headline: "读不到凭据事实 —— 不猜「没登录」，也不据此喊人扫码",
        why:
          `凭据读数失败：${readErrors.join("；")}` +
          ` ⇒ 没有**正面证据**证明凭据不在（「读到空」与「读不到」是两件事）` +
          ` ⇒ 不下「需要人扫码」的结论，本进程继续等到截止时间`,
        nextActions: [
          "先修读数：确认浏览器在跑、profile 路径对、cookie 库有读权限",
          "**不要**据此让人去扫码 —— 扫码解决不了「读不到」",
        ],
        detail: {
          presentNames: present,
          staticHas: false,
          storagePresent,
          readErrors,
        },
      };
    }
    return {
      disposition: CREDENTIAL_DISPOSITION.ABSENT,
      waitUseful: true,
      headline: "没有登录凭据 —— 需要人扫码",
      why:
        relevant.length
          ? `页面 cookie 与 cookie 库里都找不到 ${relevant.join(" / ")}` +
            (storageRelevant.length
              ? `，localStorage 里也没有 ${storageRelevant.join(" / ")}`
              : "") +
            ` ⇒ 从来没登录过（或已被登出清掉）⇒ **该等人扫码**`
          : `页面与 cookie 库里都没有关键凭据 ⇒ 需要人登录`,
      nextActions: [
        "在浏览器窗口里扫码登录（本进程会继续等）",
      ],
      detail: { presentNames: present, staticHas: false, storagePresent },
    };
  }

  // ── ③ 凭据在（且不是游客版）⇒ 不该喊人 ──
  //
  // ⚠️ 这里**不能**下「已登录」的结论 —— 页面判据（login-verdict）与凭据判据
  //   是**两把不同的尺子**，它们不一致时说明有别的事（会话失效 / 站点改了）。
  //   ⇒ 只说「凭据在」，让调用方决定下一步。
  const isRealToken =
    chatglmToken?.present && chatglmToken.isGuest === false;
  return {
    disposition: CREDENTIAL_DISPOSITION.PRESENT,
    waitUseful: false,
    headline: "凭据在（且不是游客版）—— 页面不认是别的问题，不该喊人扫码",
    why:
      `关键凭据在（${[...present, ...(staticHas ? relevant : [])].filter(Boolean).join(" / ") || "库里有"}）` +
      (isRealToken ? `，且 ${relevant[0] || "token"} 是**真凭据**（is_guest=false）` : "") +
      `⇒ 页面判未登录与凭据事实**不一致**` +
      `⇒ **继续等人扫码没有意义**（扫码不解决「凭据在但服务端不认」）` +
      `⇒ 该查服务端会话是否失效（见台账 N71）`,
    nextActions: [
      "**不要**再让人扫码（扫码解决不了「凭据在但服务端不认」）",
      "查服务端会话是否失效（台账 N71 的第 6 条：还需常驻观测坐实）",
      "若确认会话失效 ⇒ 清该站 cookie 后重新登录，让站点重签真凭据",
    ],
    detail: {
      presentNames: present,
      staticHas,
      // present 为空但这几个在库里（HttpOnly）⇒ 页面读不到，不是不在
      liveBlindNames,
      guestCovered: false,
      staticTotal: staticFp?.total ?? null,
      staticByHost: staticFp?.byHost ?? null,
    },
  };
}

/**
 * 从「凭据事实」对象里提取**处置结论**，并给出一句人话。
 *
 * @param {object} facts
 * @returns {{disposition: string, waitUseful: boolean, headline: string, why: string, detail: object}}
 */
export function verdictOfCredentialFacts(facts) {
  const d = credentialDisposition(facts);
  return {
    ...d,
    // 一行摘要，直接能进日志/回执
    summary: `凭据判据[${d.disposition}]：${d.headline}`,
  };
}
