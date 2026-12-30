/**
 * 多平台共创的生产目标白名单
 *
 * 2026-11-22 用户授权接线时同步收口：这里只列当前活跃站，绝不在生产侧
 * _resolve_ 出 stepfun / kimi / longcat / qianwen。真机白名单的唯一事实源
 * 仍是 `tests/real-machine/platform-freeze.mjs` 的 `ACTIVE_PLATFORM_IDS`；
 * 本文件是生产侧的镜像，由 `tests/multiplatform-unwired.test.mjs` 钉住两边一致。
 *
 * 为什么要镜像而不是直接 import tests/：
 *   service-worker 是生产构建入口，不能把测试目录打进 dist；反向依赖会让
 *   「测试夹具漂移」直接变成线上行为。镜像 + 一致性测试是唯一两头都守得住的做法。
 */

/** 活跃平台目标（id / 展示名 / 域名 / 首页）。 */
export const MULTI_PLATFORM_TARGETS = Object.freeze([
  Object.freeze({
    id: "yuanbao",
    name: "腾讯元宝",
    hostnames: Object.freeze(["yuanbao.tencent.com"]),
    url: "https://yuanbao.tencent.com/",
  }),
  Object.freeze({
    id: "chatglm",
    name: "智谱清言",
    hostnames: Object.freeze(["chatglm.cn"]),
    url: "https://chatglm.cn/",
  }),
  Object.freeze({
    id: "yiyan",
    name: "文心一言",
    // ★ 2026-12-28（N282）：站点已迁到 chat.baidu.com（yiyan.baidu.com 会 302 过去）。
    //   这张 hostnames 不只是「声明」，还被多平台执行器**用来反查 tab**
    //   （multi-platform-executor.js：host === h || host.endsWith("." + h)）
    //   ⇒ 不加新域名，迁移后执行器会**找不到自己开的那个 tab**（tab 在新域名上）。
    //   url 仍写旧入口：它会跳到新站，且新站裸域名是通用聊天入口（不带 enter_type）。
    hostnames: Object.freeze(["yiyan.baidu.com", "wenxin.baidu.com", "chat.baidu.com"]),
    url: "https://yiyan.baidu.com/",
  }),
  Object.freeze({
    id: "deepseek",
    name: "DeepSeek",
    hostnames: Object.freeze(["chat.deepseek.com"]),
    url: "https://chat.deepseek.com/",
  }),
]);

/**
 * 把 service-worker 的 hostname→adapter 注册表裁成多平台执行器要的 short-id→spec。
 *
 * 不在这里 new adapter：复用同一份生产实例，避免「多平台用一套、单平台用另一套」
 * 的选择器漂移。
 *
 * @param {Record<string, object>} adapters - service-worker 的适配器注册表
 * @returns {Record<string, {adapter: object, hostnames: string[], name: string, url: string}>}
 */
export function resolvePlatformAdapters(adapters) {
  const entries = Object.entries(adapters || {});
  const resolved = {};
  for (const target of MULTI_PLATFORM_TARGETS) {
    const found = target.hostnames
      .map((host) => entries.find(([key]) => key === host || key.includes(host)))
      .find(Boolean);
    if (!found) {
      throw new Error(`多平台目标 ${target.id} 缺少生产 adapter（hostnames: ${target.hostnames.join(", ")}）`);
    }
    resolved[target.id] = {
      adapter: found[1],
      hostnames: [...target.hostnames],
      name: target.name,
      url: target.url,
    };
  }
  return resolved;
}
