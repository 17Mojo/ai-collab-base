/**
 * 定向实验：cookie/token 的改写**锚点**在哪一头？
 *
 * ## 它要解决的问题（N71 第四轮留下的未知量）
 *
 * 观测数据里，5 条「深入会话」的凭据写入：
 *
 * ```
 * 写入                          phase(距打开)   toEnd(距关闭)
 * chatglm ×2                    192s            5s
 * studio.stepfun:Oasis-Token    247s            7s
 * account.stepfun:Oasis-Token   245s            9s
 * account.stepfun:Oasis-Webid   219s            35s   ← 离群
 * ```
 *
 * `phase` 相差 55 秒，`toEnd` 中位只有 7 秒、4/5 条 ≤10 秒
 * ⇒ **不变量更像在「结尾」**，但一条离群值让判定器只能给 `inconclusive`。
 *
 * 两种解释的**处置完全相反**：
 *
 * | 锚点 | 机制 | 该做什么 |
 * |---|---|---|
 * | 会话**开头** | 打开页面 N 分钟后定时刷新 | 改采样频率 / 会话时长 |
 * | 会话**结尾** | 关闭前的收尾动作（flush / unload 钩子） | 查**关闭流程** |
 *
 * ⇒ 本脚本**主动制造**一个受控会话，把两头都测出来。
 *
 * ## ⚠️ 它**会开浏览器** —— 这不是违规，是刻意的
 *
 * `token-watch-offline.mjs` 有一条守护：「观测器**不许**开浏览器」
 * （观测不得改变被观测的状态）。本脚本属于**实验**，不是观测：
 * 它**必须**开一个会话，才能知道「打开之后第几秒写、关闭之前第几秒写」。
 *
 * ⇒ 两者**不能同时在跑**（本脚本会持有 profile 锁 10+ 分钟）。
 * ⇒ 跑完本脚本后，那一轮的 token 观测数据**必须作废**（会话是实验制造的）。
 *
 * ## 为什么在**浏览器内存**里采样，而不是读 sqlite
 *
 * ★★★ 这是本脚本最关键的取舍。
 *
 * `Cookies` sqlite 是**落盘**结果，Chromium 并不每次写 cookie 都立刻落盘
 * （有批量/延迟 flush）。若读 sqlite：
 * - 会话中期的写入可能**看不到**（还没落盘）
 * - 关闭时集中出现（flush）
 * ⇒ ⇒ **会凭空造出「锚在结尾」的结论** —— 那是**测量方式**的产物，不是站点的行为。
 *
 * ⇒ 改用 `context.cookies()`：它读的是**浏览器内存里的 cookie store**，
 *   零 flush 延迟。值是敏感的，所以只记 **sha256 前 8 位 + 长度**，不落原始值。
 *
 * ## 判据
 *
 * 采样序列里每条凭据的**值指纹**何时变：
 * - 变化发生在会话**早/中期**（距关闭 > `TAIL_WINDOW_S`）⇒ 锚在**开头**
 * - 变化只发生在**最后 `TAIL_WINDOW_S` 秒内**或关闭之后 ⇒ 锚在**结尾**
 * - 两种都有 ⇒ `mixed`（如实报，不硬选）
 *
 * @example
 * # 冒烟（2 分钟，15 秒一采）
 * node tests/real-machine/token-anchor-experiment.mjs --platform=chatglm --minutes=2 --interval=15
 *
 * # 正式（12 分钟，30 秒一采）
 * node tests/real-machine/token-anchor-experiment.mjs --platform=chatglm --minutes=12 --interval=30
 */

import { chromium } from "playwright";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { launchGuardedContext } from "./profile-lock.mjs";
import { guardPlatforms } from "./freeze-guard.mjs";
import { ALL_CREDENTIALS } from "./login-credential-verdict.mjs";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const EVIDENCE_DIR = `${REPO_ROOT}collaboration/results/real-machine-runs/evidence`;
const PROFILE =
  process.env.PROFILE || `${process.env.HOME}/Library/Application Support/rm-qianwen-l2-profile`;

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const argv = process.argv.slice(2);
const argOf = (name, dflt) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  if (hit) return hit.split("=")[1];
  const i = argv.indexOf(`--${name}`);
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--")) return argv[i + 1];
  return dflt;
};

/**
 * 站点 URL（只列**需要**做本实验的站；新增站点在这里加）。
 *
 * ⚠️ 只放**已确认会换票**的站：chatglm（有 192s 那组）与 stepfun（有 245s 那组）。
 * 别的站没观测到换票 ⇒ 测它只会得到「没变」，对本题零信息量。
 */
const SITE_URLS = {
  chatglm: "https://chatglm.cn/",
  stepfun: "https://chat.stepfun.com/",
};

const PLATFORM = argOf("platform", "chatglm");
const MINUTES = Number(argOf("minutes", 12));
const INTERVAL_S = Number(argOf("interval", 30));
/** 距关闭多久之内算「尾段」。与观测侧的 `toEnd` 中位（7s）留了余量。 */
const TAIL_WINDOW_S = Number(argOf("tail-window", 15));
/**
 * 会话中途要不要做**一个**动作。第五轮的结论是「时间/关闭都不触发」，
 * 所以剩下的假设是「某个动作触发」——这里只加**一个**动作，测它是否必要。
 * `none` = 纯空闲对照组（第五轮的基线）。
 */
const ACTION = argOf("action", "none");
/** 动作发生在会话的第几秒（默认 1/3 处：离两头都远，免得与「尾段」混淆）。 */
const ACTION_AT_S = Number(argOf("action-at", 0)) || Math.round((MINUTES * 60) / 3);
/** `--action=api` 时打哪个接口（**只允许同源路径**，见 `isSafeProbeUrl`）。 */
const API_URL = argOf("api", "");
const API_METHOD = String(argOf("method", "GET")).toUpperCase();
/**
 * 给证据文件名加一段标签。**必须用它区分 profile 状态**：
 * 登录态与游客态是**两个不同的实验**，同名会把前一场静默覆盖。
 */
const TAG = argOf("tag", "");
/**
 * 要不要记录页面自己的网络活动（**应答头里的 `Set-Cookie` 名字**）。
 *
 * 为什么需要：第八轮只说清了「换票**不是**我们那次 API 调用触发的」，
 * 「**哪一类**调用触发」还是空的。而凭据被改写只可能来自两处：
 *   ① 某个响应的 `Set-Cookie`（⇒ 能指出**具体哪个请求**）；
 *   ② 页面里 `document.cookie = ...`（**没有响应头**，只能记成「未知」）。
 * ⇒ 记 ②的应答头名字（**不记值**）就能把 ①和②分开，并给 ① 指名。
 *
 * ⚠️ 已知盲区（必须写在证据里，别当成「没有这个请求」）：
 *   - Service Worker 自己发的请求可能不出现在 page 事件上；
 *   - 只记 pathname，**丢 query**（里面可能有账号/票据信息）。
 */
const NETLOG = argv.includes("--netlog");
const OUT = argOf(
  "out",
  // ⚠️ 文件名必须带 `minutes` + `action`：锚点结论**依赖会话长度**（这是自变量），
  // 而「空闲」与「有动作」是**两个不同的实验**。
  // 不带它们，一次冒烟会把一次正式实验**静默覆盖** ⇒ 事后只剩一个数字，
  // 却分不清它是哪个参数、哪种条件下得出的。
  `${EVIDENCE_DIR}/token-anchor-experiment-${new Date().toISOString().slice(0, 10)}.${PLATFORM}.${MINUTES}min.${ACTION}${
    ACTION === "api" ? `.${API_METHOD.toLowerCase()}` : ""
  }${TAG ? `.${TAG}` : ""}.json`,
);

/**
 * 允许用 `--url` 覆盖站点地址。
 *
 * ⚠️ 存在的理由：同一平台的**凭据域**与**站点域**可能不同（stepfun 的
 * `Oasis-Token` 在 `studio.stepfun.com`，而默认站点是 `chat.stepfun.com`）。
 * 探针是同源 fetch，若打错 host，cookie 根本不会被带上 ⇒ **假阴性**，
 * 看起来像「API 调用不触发换票」，其实那一枪打空了。
 */
const URL_OF = argOf("url", SITE_URLS[PLATFORM]);
if (!URL_OF) {
  console.error(`未知平台 ${PLATFORM}；可选：${Object.keys(SITE_URLS).join(" / ")}`);
  process.exit(2);
}
if (!["none", "reload", "api"].includes(ACTION)) {
  console.error(`未知动作 ${ACTION}；可选：none / reload / api`);
  process.exit(2);
}
if (ACTION === "api") {
  if (!API_URL) {
    console.error("--action=api 需要 --api=/some/path");
    process.exit(2);
  }
  if (!isSafeProbeUrl(API_URL)) {
    console.error(`❌ 探针只允许同源绝对路径（/...），收到 ${API_URL}`);
    console.error("   原因：探针带 credentials:include，跨域就是凭据外泄。");
    process.exit(2);
  }
  if (!["GET", "POST"].includes(API_METHOD)) {
    console.error(`未知方法 ${API_METHOD}；只允许 GET / POST（不提供写操作）`);
    process.exit(2);
  }
}

/**
 * 给一条 cookie 的值做**指纹**（不落原始值）。
 *
 * @param {string} v
 * @returns {{h: string, n: number}} 前 8 位 sha256 与明文长度
 */
export function fpOf(v) {
  const s = String(v ?? "");
  return { h: createHash("sha256").update(s).digest("hex").slice(0, 8), n: s.length };
}

/**
 * 从一条 cookie 值里只取出 **JWT payload**（不返回签名、不返回原始值）。
 *
 * @param {string} v
 * @returns {object|null} 解析失败就 `null`（**不抛**：非 JWT 的 cookie 很多）
 */
export function jwtPayloadOf(v) {
  const part = String(v ?? "").split(".")[1];
  if (!part) return null;
  try {
    return JSON.parse(Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
  } catch {
    return null;
  }
}

/**
 * 每个关键凭据「是不是游客票」。
 *
 * ## 为什么必须记这个（第六轮的教训）
 *
 * 第五、六轮都是 `no-change`，但两场都跑在**真登录态**下。
 * 而 N71 讲的机制是「站点重签**游客版** token 并同名覆盖」——
 * 若不记状态，`no-change` 会被误读成「换票不需要触发」，而真实解释可能是
 * 「**游客票才会被周期续期，登录票不会**」。状态不进证据 ⇒ 结论无法自查。
 *
 * ⚠️ 只输出 `true` / `false` / `null` 三态，**绝不**输出 token 值：
 * - `true`  = payload 明确 `is_guest: true`
 * - `false` = payload 明确 `is_guest: false`
 * - `null`  = 没有这个字段（或不是 JWT）⇒ **不猜**
 *
 * @param {Array<{name: string, domain: string, value: string}>} cookies
 * @returns {Record<string, boolean|null>} 键为 `${domain}|${name}`
 */
export function guestFlagsOf(cookies = []) {
  const out = {};
  for (const c of cookies || []) {
    if (!c || !c.name) continue;
    const p = jwtPayloadOf(c.value);
    if (!p || !("is_guest" in p)) continue;
    out[`${c.domain}|${c.name}`] = p.is_guest === true ? true : p.is_guest === false ? false : null;
  }
  return out;
}

/**
 * 整场会话是「登录态 / 游客态 / 未知」。
 *
 * 判据顺序很重要：**只要有一条明确是 `false`（非游客）就判登录态**——
 * 一个真登录会话里可能同时存在游客 cookie（其他域），
 * 反过来判会把登录态说成游客态。
 *
 * @param {Record<string, boolean|null>} guests
 * @returns {"logged-in"|"guest"|"unknown"}
 */
export function profileKindOf(guests = {}) {
  const vals = Object.values(guests || {});
  if (vals.some((v) => v === false)) return "logged-in";
  if (vals.some((v) => v === true)) return "guest";
  return "unknown";
}

/**
 * 探针 URL 只允许**同源绝对路径**。
 *
 * ## 为什么这条必须是硬门槛
 *
 * 探针会带着 `credentials: "include"` 发出去。若允许填任意 URL，
 * 一次手误（或复制粘贴错）就能把**已登录的 cookie 送到别的域**——
 * 那不是实验失误，是凭据外泄。所以这里只放行 `/...`，
 * 并且**挡掉 `//host`**（协议相对 URL 在浏览器里会被解析成外部域名）。
 *
 * @param {string} u
 * @returns {boolean}
 */
export function isSafeProbeUrl(u) {
  const s = String(u ?? "");
  if (!s.startsWith("/")) return false; // 绝对 URL / 相对路径一律拒
  if (s.startsWith("//")) return false; // 协议相对 ⇒ 会被解析成外部域名
  return true;
}

/** 网络记录上限：证据文件是给人读的，不是抓包存档。 */
export const NET_CAP = 500;

/**
 * 只留 pathname，**丢掉 origin、search 与 hash**。
 *
 * 两个理由：
 * ① 归因只需要「哪个接口」，origin 在同一场实验里恒定，是噪音；
 * ② query 里经常带账号、票据、追踪参数 —— 证据文件会进 git，**别把它们写进去**。
 *
 * @param {string} u
 * @returns {string} pathname；解析不了就返回 `"(invalid)"`（不抛）。
 */
export function pathOnly(u) {
  try {
    const url = new URL(String(u));
    return url.pathname || "/";
  } catch {
    return "(invalid)";
  }
}

/**
 * 从一条 `Set-Cookie` 应答头里取出 **cookie 名**（不要值）。
 *
 * 形如 `Oasis-Token=abc; Path=/; HttpOnly` ⇒ `Oasis-Token`。
 *
 * @param {string} headerValue
 * @returns {string|null} 取不到名字就返回 null（让调用方过滤掉）。
 */
export function cookieNameOf(headerValue) {
  const m = /^\s*([^=;,\s]+)\s*=/.exec(String(headerValue ?? ""));
  return m ? m[1] : null;
}

/**
 * 从 CDP 的原始应答头里取出全部 cookie 名。
 *
 * 为什么需要它：`page.on("response")` + `headersArray()` 在**重定向响应**上不可靠
 * （2026-11-21 实测：三条通道都是 0 条 `Set-Cookie`，票却在 +3s 变了值）。
 * CDP 的 `Network.responseReceivedExtraInfo` 给的是**原始头**，包括 3xx 的那些，
 * 而且同一个头可能被合并成一行（多值用换行分隔）。
 *
 * @param {Record<string, string>|undefined} headers CDP 传来的 headers 对象
 * @returns {string[]} cookie 名（去重、按出现顺序）
 */
export function cookieNamesFromCdpHeaders(headers) {
  const out = [];
  for (const [k, v] of Object.entries(headers || {})) {
    if (k.toLowerCase() !== "set-cookie") continue;
    for (const one of String(v ?? "").split("\n")) {
      const n = cookieNameOf(one);
      if (n && !out.includes(n)) out.push(n);
    }
  }
  return out;
}

/**
 * 把 `context.cookies()` 的结果压成「关键凭据的指纹表」。
 *
 * @param {Array<{name: string, domain: string, expires: number, value: string}>} cookies
 * @returns {Array<{host: string, name: string, expiresAt: string|null, fp: string, len: number}>}
 */
export function digestCredentials(cookies = []) {
  const names = new Set(ALL_CREDENTIALS);
  return cookies
    .filter((c) => c && names.has(c.name))
    .map((c) => {
      const { h, n } = fpOf(c.value);
      return {
        host: c.domain,
        name: c.name,
        // `expires <= 0` = session cookie（浏览器会话结束即失效）
        expiresAt: c.expires > 0 ? new Date(c.expires * 1000).toISOString() : null,
        fp: h,
        len: n,
      };
    })
    .sort((a, b) => `${a.host}|${a.name}`.localeCompare(`${b.host}|${b.name}`));
}

/**
 * 判定「锚点在哪一头」。
 *
 * ## 为什么用「距关闭」而不是「距打开」做分界
 *
 * 采样是等间隔的，但**关闭时刻是人为的**：`minutes` 一变，「距打开」全变、
 * 「距关闭」不变。若用「距打开」做分界，换一个 `minutes` 就会换一个结论
 * ⇒ 那个结论是**实验参数**的产物。
 *
 * @param {Array<{atMs:number, items:Array}>} samples - 时间升序，含关闭后的样本
 * @param {number} closeMs - 关闭时刻（epoch ms）
 * @param {number} tailWindowS
 * @returns {{verdict:string, changes:Array, why:string}}
 */
export function judgeAnchor(samples = [], closeMs = 0, tailWindowS = 15) {
  // 开页那一刻**已经存在**的凭据。开页时还不存在的凭据，后来「出现」只能是
  // **首次签发**（游客 cookie、登录后下发的 cookie）——那不叫换票。
  const initialKeys = new Set((samples[0]?.items || []).map((x) => `${x.host}|${x.name}`));

  const changes = [];
  for (let i = 1; i < samples.length; i += 1) {
    const prev = new Map(samples[i - 1].items.map((x) => [`${x.host}|${x.name}`, x]));
    // 「距关闭」是**采样级**的量，与具体哪个 cookie 无关 ⇒ 只算一次，
    // 两处（appeared / value-changed）共用。这也是分界的唯一来源。
    const toEndS = Math.round((closeMs - samples[i].atMs) / 1000);
    // ★ 归因窗口的**起点**：上一帧的采样时刻。
    //   凭据只可能在「上一帧之后、这一帧之前」被改写 —— 用 ±3s 那种拍脑袋的窗口，
    //   会把上一个窗口里的写入算到这一次变化头上（或反过来漏掉）。
    const sinceMs = samples[i - 1].atMs;
    for (const cur of samples[i].items) {
      const k = `${cur.host}|${cur.name}`;
      const p = prev.get(k);
      // 只认「指纹变了」或「新出现」—— 单看 expires 变化不算（那是换票的**副产品**）
      if (!p) {
        changes.push({
          host: cur.host,
          name: cur.name,
          kind: "appeared",
          atMs: samples[i].atMs,
          sinceMs,
          // 带上采样标签：有它才能回答「变化出现在**哪个区间**」（动作前后）
          tag: samples[i].tag,
          toEndS,
          // ★ 开页时还没有 ⇒ 这是**首次签发**，不是「换掉一个已有的票」
          bootstrap: !initialKeys.has(k),
        });
      } else if (p.fp !== cur.fp) {
        changes.push({
          host: cur.host,
          name: cur.name,
          kind: "value-changed",
          atMs: samples[i].atMs,
          sinceMs,
          tag: samples[i].tag,
          toEndS,
          lenFrom: p.len,
          lenTo: cur.len,
        });
      }
    }
  }

  if (changes.length === 0) {
    return {
      verdict: "no-change",
      changes,
      why:
        "整场会话里**没有任何关键凭据变化**" +
        "⇒ 本场**没有复现**换票（可能是未登录、站点这次不换、或会话太短）" +
        "⇒ **对锚点问题零信息量**（不能把「没变」当成「锚在别处」）",
    };
  }

  // ★ 只有「首次签发」的场次不能拿来判锚点：
  //   空 profile 第一次开页必然「出现」凭据，那是**开页本身**造成的，
  //   与「换票发生在什么时候」是两件事。混进去就会得出假的 `anchor-open`。
  const boots = changes.filter((c) => c.bootstrap);
  const real = changes.filter((c) => !c.bootstrap);
  if (real.length === 0) {
    return {
      verdict: "bootstrap-only",
      changes,
      bootstraps: boots,
      why:
        `全场只有 ${boots.length} 次**首次签发**（开页时还不存在这些凭据）` +
        "⇒ 之后**没有任何改写** ⇒ 对锚点问题**零信息量**" +
        "（不能算 `anchor-open`：那是「开页」这件事本身造成的，不是定时换票）",
    };
  }

  const tail = real.filter((c) => c.toEndS <= tailWindowS);
  const mid = real.filter((c) => c.toEndS > tailWindowS);
  if (mid.length && tail.length) {
    return {
      verdict: "mixed",
      changes,
      why:
        `会话中期有 ${mid.length} 次变化、尾段有 ${tail.length} 次` +
        `⇒ **两种锚点都存在** ⇒ 不能说「只在关闭时写」，也不能说「只在打开后 N 分钟写」`,
    };
  }
  if (mid.length) {
    return {
      verdict: "anchor-open",
      changes,
      why:
        `${mid.length} 次变化都发生在距关闭 > ${tailWindowS}s 的位置` +
        `⇒ 锚在**会话开头一侧**（打开之后按时间推进），不是关闭触发`,
    };
  }
  return {
    verdict: "anchor-tail",
    changes,
    why:
      `${tail.length} 次变化**全部**落在距关闭 ≤${tailWindowS}s 内（或关闭之后）` +
      `⇒ 锚在**会话结尾**（关闭前的收尾动作 / 关闭时 flush）`,
  };
}

const log2 = (...a) => console.log(...a);

/**
 * 把「这张票变了」归因到「哪个响应的 `Set-Cookie` 写的」。
 *
 * ## 为什么要做这一步
 *
 * `judgeAnchor` 只说得出「什么时候变」，说得出「什么时候」不等于说得出「谁干的」。
 * 而凭据被改写只有三条路：
 *   ① 某个响应的 `Set-Cookie`（⇒ 能**指名到具体请求**）；
 *   ② 页面脚本 `document.cookie = ...`（**没有响应头** ⇒ 只能记成未知）；
 *   ③ 某些浏览器内部维护（同理，未知）。
 * ⇒ 本函数只解决 ①。**解不出来的就如实写 `unknown`**，不猜。
 *
 * ## 归因窗口用采样边界，不用「±N 秒」
 *
 * 每个 change 自带 `sinceMs`（上一帧采样时刻）：凭据只可能在这个区间内被改写。
 * 用固定 ±3s 会把别的窗口里的写入算进来（第八轮 `rel=-20s` 的教训：
 * 「时间上挨着」不等于「有因果关系」，得先证明它**落在同一个观测区间**）。
 *
 * @param {Array<{name: string, atMs: number, sinceMs?: number}>} changes
 *   `judgeAnchor` 产出的变化列表（每项自带 `sinceMs`）。
 * @param {Array<{atMs: number, path: string, status?: number, names: string[]}>} writes
 *   页面收到的、**带 Set-Cookie 的响应**（`names` 只放 cookie 名，不放值）。
 * @returns {{changes: Array<object>, summary: {known: number, ambiguous: number, unknown: number, byPath: Array<{path: string, count: number}>}}}
 */
export function attributeWriter(changes = [], writes = []) {
  const out = [];
  const byPath = new Map();
  let known = 0;
  let ambiguous = 0;
  let unknown = 0;

  for (const c of changes) {
    const from = typeof c.sinceMs === "number" ? c.sinceMs : c.atMs;
    const hits = (writes || []).filter(
      (w) => Array.isArray(w.names) && w.names.includes(c.name) && w.atMs >= from && w.atMs <= c.atMs,
    );

    let writer = null;
    // ★ 同一区间里**同一个接口**被调了多次，不是「存疑」：
    //   它指向的是同一个答案（这个接口写的），只是次数 > 1。
    //   2026-11-21 实测：`RefreshToken` 在 0s 内调了 2 次，两次都带 Oasis-Token；
    //   若按「多个候选 = ambiguous」处理，就永远指不了名 —— 而那正是答案。
    const distinct = [...new Set(hits.map((w) => `${w.path}|${w.status ?? ""}`))];
    if (hits.length >= 1 && distinct.length === 1) {
      known += 1;
      const w = hits[0];
      writer = {
        path: w.path,
        status: w.status ?? null,
        atMs: w.atMs,
        atS: Math.round((w.atMs - from) / 1000),
        times: hits.length,
      };
      byPath.set(w.path, (byPath.get(w.path) || 0) + 1);
    } else if (hits.length > 1) {
      ambiguous += 1;
      writer = { ambiguous: hits.map((w) => ({ path: w.path, status: w.status ?? null, atMs: w.atMs })) };
    } else {
      unknown += 1;
      writer = null;
    }

    out.push({ ...c, writer });
  }

  const byPathArr = [...byPath.entries()]
    .map(([path, count]) => ({ path, count }))
    .sort((a, b) => b.count - a.count);

  return { changes: out, summary: { known, ambiguous, unknown, byPath: byPathArr } };
}


async function main() {
  guardPlatforms({ platform: PLATFORM });
  mkdirSync(dirname(OUT), { recursive: true });

  const startedAt = new Date();
  log(`实验开始：${PLATFORM}  ${URL_OF}`);
  log(`计划：${MINUTES} 分钟会话，每 ${INTERVAL_S}s 采一次（读**内存** cookie store）`);

  const context = await launchGuardedContext(
    chromium,
    PROFILE,
    { headless: false, viewport: null },
    { purpose: `anchor-experiment(${PLATFORM})` },
  );

  const samples = [];
  const actions = [];
  /**
   * 页面自己的网络活动（**只在 `--netlog` 时填充**）。
   * `requests` 记「什么时候打了哪个路径」，`writes` 只记「哪个响应的应答头里
   * 带了哪个 cookie 名」——**不记值、不记 body**，因为它只用来归因，不用来复现。
   */
  const net = { requests: [], writes: [], swRequests: [], swWrites: [], jsWrites: [], cdpWrites: [] };
  /** Service Worker 清单：它是「page 看不见写入」的头号嫌疑，得单独记。 */
  const sw = { atOpen: [], atClose: [] };
  let closeMs = null;
  try {
    // ★ 第三通道：`document.cookie` / `cookieStore.set` 的**写入动作**。
    //
    //   为什么必须单独挂钩：`document.cookie = ...` **没有应答头**，
    //   网络通道永远看不见它。2026-11-21 实测（stepfun，60s）：
    //   page 与 context 两条通道都 129 请求、**0 条带 Set-Cookie**、**0 个 Service Worker**，
    //   而 `Oasis-Token` 确实在 +3s 变了值 ⇒ 写入不在网络层。
    //
    //   只记**名字与时刻**，不记值：这是归因用的，不是抓凭据。
    if (NETLOG) {
      await context.addInitScript(() => {
        try {
          window.__cookieWrites = [];
          const desc = Object.getOwnPropertyDescriptor(Document.prototype, "cookie");
          if (desc && desc.set) {
            Object.defineProperty(Document.prototype, "cookie", {
              configurable: true,
              get: desc.get,
              set(v) {
                try {
                  const name = String(v).split("=")[0].trim();
                  if (name) window.__cookieWrites.push({ t: Date.now(), name });
                } catch {
                  /* 采样不能影响页面行为 */
                }
                return desc.set.call(this, v);
              },
            });
          }
          const store = window.cookieStore;
          if (store && typeof store.set === "function") {
            const orig = store.set.bind(store);
            store.set = (name, value, opts) => {
              try {
                window.__cookieWrites.push({ t: Date.now(), name: String(name) });
              } catch {
                /* 同上 */
              }
              return orig(name, value, opts);
            };
          }
        } catch {
          /* 站点覆盖了这些 API 也不该让实验挂掉 */
        }
      });
    }
    const page = await context.newPage();
    if (NETLOG) {
      page.on("request", (req) => {
        if (net.requests.length >= NET_CAP) return;
        net.requests.push({ atMs: Date.now(), method: req.method(), path: pathOnly(req.url()) });
      });
      page.on("response", (res) => {
        if (net.writes.length >= NET_CAP) return;
        let names = [];
        try {
          names = res
            .headersArray()
            .filter((h) => h.name.toLowerCase() === "set-cookie")
            .map((h) => cookieNameOf(h.value))
            .filter(Boolean);
        } catch {
          names = [];
        }
        // 没有 Set-Cookie 的响应对归因没有信息量 ⇒ 一条都不存（省得证据文件膨胀）
        if (!names.length) return;
        net.writes.push({ atMs: Date.now(), path: pathOnly(res.url()), status: res.status(), names });
      });

      // ★ 第二通道：**context 级**（page 级看不见 Service Worker 发的请求）。
      //   2026-11-21 第一场实测：page 级 137 请求、**0 条带 Set-Cookie**，
      //   而票确实在 +5s「出现」了 ⇒ 写入发生在页面看不见的那一层。
      //   这里把两个通道分开记，就是为了让「看不见」这件事本身成为证据。
      context.on("request", (req) => {
        if (net.swRequests.length >= NET_CAP) return;
        net.swRequests.push({
          atMs: Date.now(),
          method: req.method(),
          path: pathOnly(req.url()),
          // 能从 frame 归到页面 ⇒ 就是 page 那条通道已经数过的那条，标记出来免得重复统计
          fromPage: Boolean(req.frame()),
        });
      });
      context.on("response", (res) => {
        if (net.swWrites.length >= NET_CAP) return;
        let names = [];
        try {
          names = res
            .headersArray()
            .filter((h) => h.name.toLowerCase() === "set-cookie")
            .map((h) => cookieNameOf(h.value))
            .filter(Boolean);
        } catch {
          names = [];
        }
        if (!names.length) return;
        net.swWrites.push({ atMs: Date.now(), path: pathOnly(res.url()), status: res.status(), names });
      });

      // ★ 第四通道：CDP 的**原始应答头**。
      //   `page.on("response")` 在重定向响应上不可靠（3xx 的 Set-Cookie 常常拿不到），
      //   而「登录/续期」这类动作恰恰最爱走 302。
      try {
        const cdp = await context.newCDPSession(page);
        await cdp.send("Network.enable");
        const urlById = new Map();
        cdp.on("Network.requestWillBeSent", (e) => {
          urlById.set(e.requestId, e.request?.url || "");
        });
        cdp.on("Network.responseReceivedExtraInfo", (e) => {
          if (net.cdpWrites.length >= NET_CAP) return;
          const names = cookieNamesFromCdpHeaders(e.headers);
          if (!names.length) return;
          net.cdpWrites.push({
            atMs: Date.now(),
            path: pathOnly(urlById.get(e.requestId) || ""),
            status: e.statusCode ?? null,
            names,
          });
        });
      } catch (err) {
        log(`  ⚠️ CDP 通道没挂上（${err && err.message ? err.message : err}）⇒ 重定向的 Set-Cookie 会看不见`);
      }
    }
    await page.goto(URL_OF, { waitUntil: "domcontentloaded", timeout: 60_000 });
    const openMs = Date.now();
    sw.atOpen = context.serviceWorkers().map((w) => w.url());
    if (NETLOG) {
      log(
        `  Service Worker：${sw.atOpen.length} 个` +
          (sw.atOpen.length ? `\n    ${sw.atOpen.join("\n    ")}` : "（没有 ⇒ 写入者更可能是 document.cookie）"),
      );
    }
    log(
      `页面已打开，开始采样（${
        ACTION === "none" ? "不点任何控件、不发任何消息" : `只做一次动作「${ACTION}」，其余一概不交互`
      }）`,
    );
    if (ACTION !== "none") log(`  计划：第 ${ACTION_AT_S}s 做一次动作「${ACTION}」`);

    const sample = async (tag) => {
      // 先把脚本写入捞回来（它带自己的时刻），再读 cookie store —— 顺序不重要，
      // 因为两边都是**绝对时刻**，归因按区间做，不按「第几帧」。
      if (NETLOG) {
        try {
          const arr = await page.evaluate(() => (Array.isArray(window.__cookieWrites) ? window.__cookieWrites : []));
          for (const w of arr) {
            if (!w || !w.name) continue;
            if (!net.jsWrites.some((x) => x.atMs === w.t && x.name === w.name)) {
              net.jsWrites.push({ atMs: w.t, name: w.name });
            }
          }
        } catch {
          // 页面正在导航时 evaluate 会失败 ⇒ 下一帧再捞（不记假数据）
        }
      }
      const cookies = await context.cookies();
      const items = digestCredentials(cookies);
      // ★ 状态进证据：没有它，`no-change` 无法区分「不需要换票」与「已经是登录票」
      const guests = guestFlagsOf(cookies);
      samples.push({ tag, atMs: Date.now(), items, guests });
      log(
        `  [${tag}] +${Math.round((Date.now() - openMs) / 1000)}s  凭据 ${items.length} 条  ` +
          `状态 ${profileKindOf(guests)}`,
      );
    };

    await sample("open+0");
    const totalMs = MINUTES * 60_000;
    let actionDone = ACTION === "none";
    while (Date.now() - openMs < totalMs) {
      await new Promise((r) => setTimeout(r, INTERVAL_S * 1000));
      if (Date.now() - openMs >= totalMs) break;

      // ── 唯一的动作 ──
      // ⚠️ 动作**先做、后采样**：这样「动作导致的写入」会落在**下一个**采样标签上，
      //    不会因为顺序反了而被算到动作**之前**的区间里。
      if (!actionDone && Date.now() - openMs >= ACTION_AT_S * 1000) {
        const atS = Math.round((Date.now() - openMs) / 1000);
        if (ACTION === "reload") {
          await page.reload({ waitUntil: "domcontentloaded", timeout: 60_000 });
        }
        if (ACTION === "api") {
          // ★ 探针：同源 + include credentials ⇒ 与站点自己的 XHR 走同一套 cookie。
          //   只记 status / 耗时 / 响应长度，**不记响应体**（里面可能有账号数据）。
          const r = await page.evaluate(
            async ({ url, method }) => {
              const t0 = performance.now();
              try {
                const res = await fetch(url, {
                  method,
                  credentials: "include",
                  headers: method === "POST" ? { "content-type": "application/json" } : undefined,
                  body: method === "POST" ? "{}" : undefined,
                });
                const text = await res.text();
                return { status: res.status, ms: Math.round(performance.now() - t0), len: text.length };
              } catch (e) {
                return { error: String(e && e.message ? e.message : e) };
              }
            },
            { url: API_URL, method: API_METHOD },
          );
          actions.push({
            type: "api",
            url: API_URL,
            method: API_METHOD,
            atMs: Date.now(),
            atS,
            ...r,
          });
          log(`  >>> 探针 ${API_METHOD} ${API_URL} ⇒ status=${r.status ?? r.error} len=${r.len ?? "-"} ${r.ms ?? ""}ms`);
        } else {
          actions.push({ type: ACTION, atMs: Date.now(), atS });
        }
        log(`  >>> 动作「${ACTION}」@ +${atS}s`);
        actionDone = true;
      }

      await sample(`open+${Math.round((Date.now() - openMs) / 1000)}s`);
    }

    // 关闭前最后一次采样（尽量贴近关闭，缩小尾段分辨率）
    await sample("pre-close");
    sw.atClose = context.serviceWorkers().map((w) => w.url());
    closeMs = Date.now();
    log(`关闭浏览器…`);
  } finally {
    await context.close();
  }
  // 关闭后立刻再采一次：cookie 已在内存里没了，但 sqlite 可能刚 flush
  // ⇒ 这里我们**不读 sqlite**（那是另一件事），只记关闭时刻，交给判定器算 toEnd。
  const closeAfterMs = Date.now();

  const judged = judgeAnchor(samples, closeMs, TAIL_WINDOW_S);
  // ★ 「谁写的这张票」：只在开了网络记录时才算。算不出来的写 `unknown`，不猜。
  //
  //   ⚠️ 两个通道的记录要先**并起来再去重**：page 与 context 会把同一个响应
  //   各报一次（context 级包含 page 级的那些）。不去重会让 `hits.length > 1`
  //   ⇒ 每条都变 ambiguous ⇒ 明明能指名的也指不了。
  const dedupeWrites = (pageWrites, contextWrites) =>
    contextWrites.filter(
      (w) =>
        !pageWrites.some(
          (p) => p.path === w.path && p.status === w.status && Math.abs(p.atMs - w.atMs) < 2_000,
        ),
    );
  const writePool = NETLOG
    ? [
        ...net.writes,
        ...dedupeWrites(net.writes, net.swWrites),
        // CDP 通道会跟 page 通道重叠（同一个响应各报一次）⇒ 同样去重
        ...dedupeWrites(net.writes, net.cdpWrites),
        // ★ `document.cookie` 的写入没有路径（它不是响应），用固定标记指出来源，
        //   免得读者把它当成某个接口。
        ...net.jsWrites.map((w) => ({ atMs: w.atMs, path: "(document.cookie)", status: null, names: [w.name] })),
      ]
    : [];
  const attribution = NETLOG ? attributeWriter(judged.changes, writePool) : null;
  const openBase = samples[0]?.atMs ?? 0;
  const tOf = (ms) => Math.round((ms - openBase) / 1000);

  const row = {
    generatedAt: new Date().toISOString(),
    kind: "token-anchor-experiment",
    platform: PLATFORM,
    url: URL_OF,
    profile: PROFILE,
    plannedMinutes: MINUTES,
    intervalS: INTERVAL_S,
    tailWindowS: TAIL_WINDOW_S,
    startedAt: startedAt.toISOString(),
    openToCloseS: Math.round((closeMs - samples[0].atMs) / 1000),
    closeAfterMs,
    sampleCount: samples.length,
    samples,
    // ★ 本场做了哪个动作（`none` = 第五轮的纯空闲基线）
    action: ACTION,
    actionAtS: ACTION === "none" ? null : ACTION_AT_S,
    actions,
    api: ACTION === "api" ? { url: API_URL, method: API_METHOD } : null,
    // ★ 本场是登录态还是游客态（第五/六轮都是 logged-in ⇒ no-change 不能外推）
    profileKindAtOpen: profileKindOf(samples[0]?.guests || {}),
    profileKindAtClose: profileKindOf(samples[samples.length - 1]?.guests || {}),
    verdict: judged.verdict,
    why: judged.why,
    changes: attribution ? attribution.changes : judged.changes,
    // ★ 网络归因（`--netlog` 才有）。这里只放**名字**，不放 cookie 值。
    netlog: NETLOG
      ? {
          requestCount: net.requests.length,
          writeCount: net.writes.length,
          // ★ 第二通道：context 级（含 Service Worker 发的请求）
          contextRequestCount: net.swRequests.length,
          contextWriteCount: net.swWrites.length,
          serviceWorkersAtOpen: sw.atOpen,
          serviceWorkersAtClose: sw.atClose,
          writes: net.writes.map((w) => ({ tS: tOf(w.atMs), path: w.path, status: w.status, names: w.names })),
          contextWrites: net.swWrites.map((w) => ({ tS: tOf(w.atMs), path: w.path, status: w.status, names: w.names })),
          // ★ 第四通道：CDP 原始头（含重定向）
          cdpWriteCount: net.cdpWrites.length,
          cdpWrites: net.cdpWrites.map((w) => ({ tS: tOf(w.atMs), path: w.path, status: w.status, names: w.names })),
          // 请求全量太长，只留「与变化发生过的那几个区间重合」的子集
          requestsInChangeWindows: net.requests
            .filter((r) => (attribution?.changes || []).some((c) => r.atMs >= (c.sinceMs ?? c.atMs) && r.atMs <= c.atMs))
            .map((r) => ({ tS: tOf(r.atMs), method: r.method, path: r.path })),
          writerSummary: attribution ? attribution.summary : null,
          writerPoolSize: writePool.length,
          // ★ 第三通道：脚本写入（document.cookie / cookieStore.set），只记名字
          jsWriteCount: net.jsWrites.length,
          jsWrites: net.jsWrites.map((w) => ({ tS: tOf(w.atMs), name: w.name })),
          blindSpots: [
            "Service Worker 自己发的请求可能不出现在 page 事件上 ⇒ 归因 unknown 不等于「没有这个请求」",
            "页面脚本 document.cookie 赋值没有应答头 ⇒ 只会落到 unknown，无法指名",
            "只记 pathname：丢 query、不记 body（避免把账号与票据写进证据文件）",
          ],
        }
      : null,
    // ★ 诚实口径：本场只测**一个**平台、**一次**会话。
    caveat:
      "单场单站 ⇒ 只能证伪不能证实；" +
      "且本脚本主动开浏览器 ⇒ 跑完后同一时段的 token-watch 观测数据必须作废。",
  };
  writeFileSync(OUT, JSON.stringify(row, null, 2), "utf8");

  log2(`\n★ 判定：${judged.verdict}`);
  log2(`  ${judged.why}`);
  if (judged.changes.length) {
    log2(`\n  变化明细（toEnd = 距关闭还有几秒；rel = 距动作几秒，负数表示在动作之前）`);
    const act = actions[0] || null;
    for (const c of judged.changes) {
      const rel = act ? `${c.atMs - act.atMs >= 0 ? "+" : ""}${Math.round((c.atMs - act.atMs) / 1000)}s` : "—";
      log2(
        `    ${String(c.toEndS).padStart(4)}s  ${c.kind.padEnd(14)} ` +
          `${c.host}:${c.name}  [${c.tag}]  rel=${rel}`,
      );
    }
  }

  // ★ 归因结果要**打印**出来：写在 JSON 里没人看，而这一栏正是「哪一类调用」的答案。
  if (attribution) {
    const s = attribution.summary;
    log2(`\n  ★ 谁写的这张票（只在 --netlog 时有）`);
    if (s.known === 0 && s.ambiguous === 0) {
      log2(
        `    全部 ${s.unknown} 次变化都**归不到**任何带 Set-Cookie 的响应` +
          `\n    ⇒ 只可能是 document.cookie 或浏览器内部维护 ⇒ 本场仍答不了「哪一类调用」` +
          `\n    ⇒ 别把 unknown 读成「站点没发请求」：它是「我没看见」`,
      );
    } else {
      log2(`    指名 ${s.known} 次 / 存疑 ${s.ambiguous} 次 / 未知 ${s.unknown} 次`);
      for (const p of s.byPath) log2(`      ${String(p.count).padStart(3)}×  ${p.path}`);
      if (s.ambiguous > 0) {
        log2(`    ⚠️ 有 ${s.ambiguous} 次落在同一区间里多个带 Set-Cookie 的响应之间 ⇒ 不能指名，别硬指。`);
      }
    }
    log2(
      `    网络（page 通道）：请求 ${net.requests.length} 条，带 Set-Cookie 的响应 ${net.writes.length} 条\n` +
        `    网络（context 通道，含 SW）：请求 ${net.swRequests.length} 条，带 Set-Cookie 的响应 ${net.swWrites.length} 条\n` +
        `    网络（CDP 原始头，含重定向）：带 Set-Cookie 的响应 ${net.cdpWrites.length} 条\n` +
        `    脚本写入（document.cookie / cookieStore.set）：${net.jsWrites.length} 次\n` +
        `    Service Worker：打开时 ${sw.atOpen.length} 个 / 关闭时 ${sw.atClose.length} 个`,
    );
  }
  log2(`\n  证据：${OUT}`);
}

const isMain = process.argv[1] && process.argv[1].endsWith("token-anchor-experiment.mjs");
if (isMain) {
  main().catch((err) => {
    console.error(`实验失败：${err?.stack || err}`);
    process.exit(1);
  });
}
