/**
 * 读「活页面里的凭据事实」—— **唯一实现**
 *
 * ## 为什么必须只有一个实现（2026-11-24，N151）
 *
 * 这段逻辑原先有两份：`l2-platform-auto.mjs` 一份、`login-sample.mjs` 自己又抄一份。
 * 而 `login-sample.mjs` 的头注释自己就写着「必须一处实现 —— 两处各写一份，迟早会漂移」。
 * 它已经漂了：抄的那份不读 localStorage、不读 cookie 库、不交错误，
 * 于是 N148 / N150 的修法在采样器里全部**不生效** —— 采样工件照旧把「看不见」记成「不在」。
 *
 * ⇒ 抽成模块，两个调用方 import 同一份。
 *
 * ## 只读红线
 *
 * 只读 `document.cookie` 的**键名**与 localStorage 的**键名**；
 * `chatglm_token` 的**值**为解 `is_guest` 必须取出，但**只在 Node 侧解**、
 * **绝不回进回执**（回执只留 `is_guest` 这一个事实）。
 */

import { decodeJwtPayload } from "./credential-fingerprint.mjs";
import {
  ALL_CREDENTIALS,
  ALL_STORAGE_CREDENTIALS,
} from "./login-credential-verdict.mjs";

export async function readLiveCredentialFacts(page) {
  try {
    // ⚠️ 凭据名单**只用一处**（login-credential-verdict.mjs 的 ALL_CREDENTIALS）：
    //   此前本文件自己抄了一份 `["chatglm_token","BDUSS","hy_token","Oasis-Token","yb_token"]`，
    //   与 PLATFORM_CREDENTIALS **对不上**（少 chatglm_refresh_token / Oasis-Webid /
    //   yb_user_id / ds_session_id）⇒ 两处清单漂移，正是台账反复说的那种病。
    const names = ALL_CREDENTIALS;
    // ★ localStorage 侧同理只在判据模块里定义（N148）：deepseek 的凭据压根不在 cookie 里。
    const storageNames = ALL_STORAGE_CREDENTIALS;
    const facts = await page.evaluate(
      ({ names, storageNames }) => {
        const jar = {};
        for (const part of document.cookie.split(";")) {
          const eq = part.indexOf("=");
          if (eq < 0) continue;
          jar[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
        }
        // ★ localStorage 只读**键名**，不读任何 value（与 auth-surface-probe 同一红线）。
        //   采不到就返回 []，别抛错：有些站点在 about:blank / 受限上下文里没有 storage。
        let lsKeys = [];
        try {
          lsKeys = Object.keys(window.localStorage || {});
        } catch {
          lsKeys = [];
        }
        return {
          // 只把「在不在」带出去，**不把值带出去**（值是凭据本身）
          present: names.filter((n) => !!jar[n]),
          // 只报「命中清单的那几个键名」，不回传全部键名（少一点无关数据进回执）
          storagePresent: storageNames.filter((n) => lsKeys.includes(n)),
          // chatglm_token 的 JWT payload（只解码不验签）
          chatglmTokenPayload: null, // 下面在 Node 侧解（避免在页面里处理凭据）
          hasChatglmToken: !!jar["chatglm_token"],
          _chatglmToken: jar["chatglm_token"] || null,
        };
      },
      { names, storageNames },
    );

    // ⚠️ token 的**值**在 Node 侧解，且**不回进回执** ——
    //   回执只留解码后的 `is_guest` 这一个事实。
    const payload = facts._chatglmToken
      ? decodeJwtPayload(facts._chatglmToken)
      : null;
    delete facts._chatglmToken;

    return {
      present: facts.present,
      storagePresent: facts.storagePresent,
      chatglmToken: {
        present: facts.hasChatglmToken,
        isGuest: payload?.is_guest ?? null,
        hasGuestField: payload
          ? Object.prototype.hasOwnProperty.call(payload, "is_guest")
          : false,
        type: payload?.type ?? null,
        iat: payload?.iat ? new Date(payload.iat * 1000).toISOString() : null,
      },
      note:
        "is_guest=true ⇒ 同名覆盖成游客版 token；false/无字段 ⇒ 真凭据；" +
        "null ⇒ 拿不到（没登录/读不到/不是 JWT），不可分辨",
    };
  } catch (e) {
    return { error: `读活凭据失败：${e.message}` };
  }
}
