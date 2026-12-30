/**
 * **按域清掉登录凭据**（不动别的站）
 *
 * ## 它解决什么
 *
 * 2026-11-21 实测：chatglm 的 `chatglm_token` 在 cookie 库里**存在且持久**，
 * 但解码出来 `is_guest: true` ⇒ **服务端不认它** ⇒
 * 「人在页面上扫码也换不回 cookie 里这一份」（站点只认 cookie 里那一份）。
 *
 * ⇒ 唯一的出路：**先清掉站点的 cookie，再登录** ⇒ 站点会重新签发真凭据。
 *
 * ## 为什么要单独写这个脚本
 *
 * ⚠️ **不能直接 `context.clearCookies()`** —— 那是**整罐清空**
 *   ⇒ 会把 **kimi / longcat / deepseek / 百度 / 腾讯** 等**别的站**的登录态一起清掉
 *   ⇒ 那正是 N71 说的「整罐重写」的病。
 *
 * ⇒ 本脚本**只清指定域**（按 cookie 的 host 精确匹配 / 后缀匹配），
 *   **别的站的 cookie 一条不动** ⇒ 可以在一个常驻 profile 里安全使用。
 *
 * ## 它做什么
 *
 * 1. 起浏览器（接常驻实例，接不上自己起）⇒ 拿到 `context`
 * 2. 读 `context.cookies()` ⇒ 挑出**要清的域**下的 cookie
 * 3. `context.clearCookies({ name, domain, path })` 逐条删
 *    （**不用 `clearCookies()` 无参版** —— 那是整罐清空）
 * 4. **关掉浏览器**（正常 `close()`）⇒ 让删除落到磁盘
 * 5. 落盘证据：清了哪些、留了哪些
 *
 * ## 红线
 *
 * ⚠️ **会删除登录凭据** ⇒ 清掉之后就登不上了 ⇒ **必须重新登录**。
 *   本脚本**只清，不登** ⇒ 登录由 `login-one-site.mjs` 负责。
 *
 * ## 用法
 *
 * ```bash
 * node tests/real-machine/clear-site-cookies.mjs --domain=chatglm.cn
 * ```
 */

import { attachOrLaunch } from "./browser-attach.mjs";
import { credentialFingerprint } from "./credential-fingerprint.mjs";
import { guardPlatforms } from "./freeze-guard.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const EVIDENCE_DIR = `${REPO_ROOT}collaboration/results/real-machine-runs/evidence`;

const argv = process.argv.slice(2);
const argOf = (n, d) => {
  const h = argv.find((a) => a.startsWith(`--${n}=`));
  if (h) return h.split("=")[1];
  const i = argv.indexOf(`--${n}`);
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--")) return argv[i + 1];
  return d;
};

/** 要清的域（可多个，逗号分隔）。 */
const DOMAINS = String(argOf("domain", "chatglm.cn"))
  .split(",")
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);
const OUT =
  argOf("out", `${EVIDENCE_DIR}/clear-site-cookies-${new Date().toISOString().slice(0, 10)}.json`) ||
  `${EVIDENCE_DIR}/clear-site-cookies-${new Date().toISOString().slice(0, 10)}.json`;

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

/** 域名 → 平台 id 的映射（闸门只认平台 id）。 */
const PLATFORM_HOST_TO_ID = {
  "chatglm.cn": "chatglm",
  "kimi.com": "kimi",
  "longcat.chat": "longcat",
  "deepseek.com": "deepseek",
  "stepfun.com": "stepfun",
  "yiyan.baidu.com": "yiyan",
  // ★ 2026-12-28（N282）：文心一言已迁到 chat.baidu.com ⇒ 凭据落在新域名上
  "chat.baidu.com": "yiyan",
  "yuanbao.tencent.com": "yuanbao",
};

/**
 * 把域名映射回平台 id（取最长匹配，防 `chatglm.cn` 抢走别的）。
 *
 * @param {string} domain
 * @returns {string|null}
 */
export function domainToPlatformId(domain) {
  const d = String(domain || "").toLowerCase().replace(/^\./, "");
  let best = null;
  for (const host of Object.keys(PLATFORM_HOST_TO_ID)) {
    if (d === host || d.endsWith("." + host)) {
      if (!best || host.length > best.length) best = host;
    }
  }
  return best ? PLATFORM_HOST_TO_ID[best] : null;
}

/**
 * 判断一个 cookie 的 host 是否属于要清的域。
 *
 * ⚠️ 匹配规则必须**精确**：
 * - `chatglm.cn` ⇒ 匹配 `chatglm.cn` 与 `.chatglm.cn`
 * - **不**匹配 `notchatglm.cn`（后缀相同但不是同一个站）
 * - **不**匹配 `chatglm.cn.evil.com`（前缀相同但不是同一个站）
 *
 * @param {string} host
 * @param {string[]} domains
 */
export function hostMatchesDomains(host, domains) {
  const h = String(host || "").toLowerCase().replace(/^\./, "");
  return domains.some((d) => {
    const dd = d.replace(/^\./, "");
    return h === dd || h.endsWith("." + dd);
  });
}

async function main() {
  log("要清的域:", DOMAINS.join(", "));
  const before = credentialFingerprint();
  log(`清之前：cookie 库共 ${before.total} 条`);

  // ⚠️ 闸门认的是**平台 id**（`chatglm`），不是**域名**（`chatglm.cn`）——
  //   2026-11-21 实测踩到：传域名 ⇒ `isPlatformActive("chatglm.cn")` 为 false
  //   ⇒ 被当成**冻结平台**⇒ 报「候选集含冻结平台 [chatglm.cn]」。
  // ⇒ 这里把域名**映射回平台 id**再过闸。
  const platformIds = DOMAINS.map(domainToPlatformId).filter(Boolean);
  if (!platformIds.length) {
    throw new Error(
      `这些域名不对应任何已知平台 id：${DOMAINS.join(", ")}\n` +
        `已知平台 id：${Object.keys(PLATFORM_HOST_TO_ID).join(", ")}`,
    );
  }
  log("映射到平台 id:", platformIds.join(", "));
  guardPlatforms({ platform: platformIds[0], sites: platformIds });

  const session = await attachOrLaunch({
    log,
    platform: platformIds[0],
    sites: platformIds,
    // ★ 「清 cookie」也是**人工干预** ⇒ 事件日志要能认出来
    purpose: "clear-site-cookies",
  });
  const { context } = session;

  const all = await context.cookies();
  const targets = all.filter((c) => hostMatchesDomains(c.domain, DOMAINS));
  const keep = all.filter((c) => !hostMatchesDomains(c.domain, DOMAINS));

  log(`浏览器里共 ${all.length} 条 cookie；命中要清的 ${targets.length} 条，保留 ${keep.length} 条`);
  for (const c of targets) {
    log(`  要清: ${c.domain} :: ${c.name}`);
  }

  // ⚠️ 逐条删 —— **不用**无参 `clearCookies()`（那是整罐清空）
  let cleared = 0;
  for (const c of targets) {
    try {
      await context.clearCookies({ name: c.name, domain: c.domain, path: c.path || "/" });
      cleared++;
    } catch (e) {
      log(`  ⚠️ 清 ${c.domain} :: ${c.name} 失败：${String(e.message || e).slice(0, 90)}`);
    }
  }

  // 正常关闭 ⇒ 删除落到磁盘
  await session.release({ keepPages: false });

  const after = credentialFingerprint();
  log(`清之后：cookie 库共 ${after.total} 条（清了 ${cleared} 条）`);

  const payload = {
    generatedAt: new Date().toISOString(),
    mode: "clear-site-cookies",
    domains: DOMAINS,
    cleared: targets.map((c) => ({ domain: c.domain, name: c.name })),
    clearedCount: cleared,
    beforeTotal: before.total,
    afterTotal: after.total,
    keptDomains: [...new Set(keep.map((c) => c.domain))],
    note:
      "只清指定域；其它站的 cookie 一条没动。" +
      "⚠️ 清掉之后该站**登不上了** ⇒ 必须重新登录（用 login-one-site.mjs）。",
  };
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(payload, null, 2));
  log("已写:", OUT);
  log("⚠️ 现在必须重新登录一次该站");
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  main().catch((e) => {
    console.error("失败:", e.message);
    process.exit(1);
  });
}
