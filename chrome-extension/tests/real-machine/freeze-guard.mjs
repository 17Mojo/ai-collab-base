/**
 * 冻结闸门接入助手 —— 让每个真机脚本**一行**就能过闸。
 *
 * ## 为什么需要它
 *
 * 用户 2026-11-11 的红线是「仅保留活跃白名单，其他站冻结不去碰」。
 * 这条红线已落成 `platform-freeze.mjs` 的 `assertPlatformAllowed()`，
 * 但 2026-11-20 盘点发现：**20 个会打开页面的真机脚本里只有 2 个过了闸**。
 * 后果当场发生：`sendbtn-discover.mjs` 访问了冻结站 longcat 与非活跃站 gemini，
 * 还基于那份工件改了 longcat 的 adapter。
 *
 * 根因与 N65 同型：**红线只写在报告里，挡不住一个环境变量**。
 *
 * ## 形态
 *
 * 各脚本的平台参数有三种：
 *   - `SITES="a,b,c"`（候选集）
 *   - `SITE="a"`（单站）
 *   - `PLATFORM="a"`（单站）
 *
 * 本模块把它们统一成一行：
 *
 *     import { guardPlatforms } from "./freeze-guard.mjs";
 *     guardPlatforms({ sites: IDS });        // 候选集
 *     guardPlatforms({ platform: SITE });     // 单站
 *
 * 必须在**启动浏览器之前**调用 —— 否则冻结站的页面已经打开了，闸门再抛错也晚了。
 *
 * ## 一个刻意的选择：默认**只读探针也受闸**
 *
 * 预检（PRECHECK）不发包但会打开页面，按红线也算「碰」。所以本助手**不区分**
 * 「只读」与「会发消息」——两种都过闸。唯一事实源是 `ACTIVE_PLATFORM_IDS`。
 */

import { assertCandidatesAllowed, assertPlatformAllowed } from "./platform-freeze.mjs";
import { PLATFORMS } from "../platforms.mjs";

const ALLOW_FROZEN = process.env.ALLOW_FROZEN === "1";

/**
 * 从 URL 反推平台 id。
 *
 * 为什么需要：有些探针的参数是 `URL` 而不是平台 id
 * （`dom-shape-probe` / `text-length-probe` / `sendbtn-live-probe` 都是）。
 * 没有这一步的话，这些脚本就绕过了闸门 —— 而「用 URL 代替平台 id」正是
 * 最容易让人以为「我没指定冻结站」的写法。
 *
 * 反推依据是 `tests/platforms.mjs` 的 hostnames 清单（唯一事实源）。
 * 认不出来就**抛错**，绝不"猜一个放行"。
 */
export function platformOfUrl(url) {
  if (!url) return null;
  let host;
  try {
    host = new URL(url).hostname;
  } catch {
    return null;
  }
  // 唯一事实源是 `tests/platforms.mjs` 的 hostnames 清单 —— **不许在这里手抄一份**。
  // 手抄的后果：平台清单变了而这张表没变 ⇒ 某个站永远认不出 ⇒ 闸门对它永远放行。
  for (const p of PLATFORMS) {
    for (const h of p.hostnames || []) {
      if (host === h || host.endsWith("." + h)) return p.id;
    }
  }
  return null;
}

/**
 * 过闸。抛错即终止（调用方应让异常冒到顶层）。
 *
 * @param {object} opts
 * @param {string[]} [opts.sites]    候选集（多个站，任一冻结则整体拒绝）
 * @param {string}   [opts.platform] 单站
 * @param {string}   [opts.url]      只给了 URL 时，从 URL 反推平台
 * @returns {{checked: string[], policy?: object}}
 */
export function guardPlatforms({ sites, platform, url } = {}) {
  if (Array.isArray(sites) && sites.length) {
    assertCandidatesAllowed(sites, { allowFrozen: ALLOW_FROZEN });
    return { checked: sites };
  }
  if (platform) {
    const policy = assertPlatformAllowed(platform, { allowFrozen: ALLOW_FROZEN });
    return { checked: [platform], policy };
  }
  if (url) {
    const id = platformOfUrl(url);
    if (!id) {
      throw new Error(
        `guardPlatforms: 认不出 URL ${url} 对应哪个平台 —— ` +
          `认不出就拒绝，不许猜一个放行（否则等于没有闸门）。`,
      );
    }
    const policy = assertPlatformAllowed(id, { allowFrozen: ALLOW_FROZEN });
    return { checked: [id], policy, fromUrl: url };
  }
  throw new Error("guardPlatforms: 必须给 sites / platform / url 之一");
}

export { ALLOW_FROZEN };
