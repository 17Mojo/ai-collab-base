/**
 * 统一服务源目录（2026-12-01）
 *
 * ## 它解决什么
 *
 * 此前同一个「源」被三处各写一份：
 *
 *   - `settings-shared.js` 的 `PLATFORM_TOGGLES`：9 个设置开关；
 *   - `multi-platform-targets.js` 的 `MULTI_PLATFORM_TARGETS`：4 个共创目标；
 *   - `source-registry.js` 的 `BUILTIN_SOURCES`：2 个登录辅助源。
 *
 * 从人的视角看这很荒谬：一个站既在设置里、又可能在共创里、还可能在登录辅助里，
 * 三份清单各自漂移，辅助登录完成的源也不会进入共创。这里把它们收敛成**一份目录**：
 *
 *   - 设置页视图   = 全部目录源，编辑 `enabled`
 *   - 登录辅助视图 = `role` 含登录的源
 *   - 多平台共创   = `role` 含共创 AND `enabled` AND `active`
 *
 * ## 目录 ≠ 注册表 ≠ 白名单
 *
 *   - **目录**（本文件）：静态列出「系统认识哪些站」，只放身份/展示名/角色/域名；
 *   - **注册表**（`source-registry.js`）：用户清单、删除档案、登录确认与缓存状态；
 *   - **治理白名单**（`multi-platform-targets.js`）：真正允许自动发消息的站。
 *
 * 所以「认识一个站」「用户启用它」「治理放行它」是三件事。新增源默认 `login-only`，
 * 不会因为没有 `active` 就自动进入共创；登录完成也不会改写 `role` 或 `active`。
 *
 * @file
 */

/** 源角色。一个源可以同时承担登录管理与自动共创。 */
export const SOURCE_ROLE = Object.freeze({
  LOGIN_ONLY: "login-only",
  CO_CREATE: "co-create",
  BOTH: "both",
});

/**
 * 九站目录。顺序即设置页顺序，与 `settings.html` 里的 checkbox 顺序一致。
 *
 * `label` 是设置页历史显示名（勿随意改，用户已熟悉）；`name` 是各视图默认显示名。
 * `hosts` 是归一化用的别名表，第一项必须与注册表 `host`、出网闸主域名一致。
 */
export const SOURCE_CATALOG = Object.freeze([
  Object.freeze({
    id: "gemini",
    name: "Gemini",
    label: "Gemini",
    host: "gemini.google.com",
    hosts: Object.freeze(["gemini.google.com"]),
    url: "https://gemini.google.com/",
    role: SOURCE_ROLE.LOGIN_ONLY,
    builtin: true,
  }),
  Object.freeze({
    id: "duck",
    name: "Duck.ai",
    label: "Duck.ai",
    host: "duck.ai",
    hosts: Object.freeze(["duck.ai"]),
    url: "https://duck.ai/",
    role: SOURCE_ROLE.LOGIN_ONLY,
    builtin: true,
  }),
  Object.freeze({
    id: "kimi",
    name: "Kimi (月之暗面)",
    label: "Kimi (月之暗面)",
    host: "kimi.moonshot.cn",
    hosts: Object.freeze(["kimi.moonshot.cn", "kimi.com", "www.kimi.com"]),
    url: "https://kimi.moonshot.cn/",
    role: SOURCE_ROLE.LOGIN_ONLY,
    builtin: false,
  }),
  Object.freeze({
    id: "qianwen",
    name: "千问 (阿里云)",
    label: "千问 (阿里云)",
    host: "qianwen.com",
    hosts: Object.freeze(["qianwen.com", "www.qianwen.com", "qianwen.aliyun.com", "tongyi.aliyun.com"]),
    url: "https://qianwen.com/",
    role: SOURCE_ROLE.LOGIN_ONLY,
    builtin: false,
  }),
  Object.freeze({
    id: "chatglm",
    name: "智谱清言",
    label: "ChatGLM (智谱AI)",
    host: "chatglm.cn",
    hosts: Object.freeze(["chatglm.cn"]),
    url: "https://chatglm.cn/",
    role: SOURCE_ROLE.BOTH,
    builtin: false,
  }),
  Object.freeze({
    id: "longcat",
    name: "LongCat AI",
    label: "LongCat AI",
    host: "longcat.chat",
    hosts: Object.freeze(["longcat.chat", "longcat.ai"]),
    url: "https://longcat.chat/",
    role: SOURCE_ROLE.LOGIN_ONLY,
    builtin: false,
  }),
  Object.freeze({
    id: "yuanbao",
    name: "腾讯元宝",
    label: "腾讯元宝",
    host: "yuanbao.tencent.com",
    hosts: Object.freeze(["yuanbao.tencent.com"]),
    url: "https://yuanbao.tencent.com/",
    role: SOURCE_ROLE.BOTH,
    builtin: false,
  }),
  Object.freeze({
    id: "yiyan",
    name: "文心一言",
    label: "文心一言",
    host: "yiyan.baidu.com",
    // ★ 2026-12-28（N282）：站点已迁到 chat.baidu.com ⇒ 源目录要跟着更新，
    //   否则走查/清凭据时新域名上的凭据认不出来（hosts 会被拦网覆盖检查读）。
    hosts: Object.freeze(["yiyan.baidu.com", "wenxin.baidu.com", "chat.baidu.com"]),
    url: "https://yiyan.baidu.com/",
    role: SOURCE_ROLE.BOTH,
    builtin: false,
  }),
  Object.freeze({
    id: "deepseek",
    name: "DeepSeek",
    label: "DeepSeek",
    host: "chat.deepseek.com",
    hosts: Object.freeze(["chat.deepseek.com"]),
    url: "https://chat.deepseek.com/",
    role: SOURCE_ROLE.BOTH,
    builtin: false,
  }),
]);

/** 按 id 取目录项；未知源返回 null（新增源在注册表里有档案，但没有目录项）。 */
export function findSourceSpec(id) {
  return SOURCE_CATALOG.find((s) => s.id === id) || null;
}

/** 角色是否可承担登录辅助。 */
export function canLoginRole(role) {
  return role === SOURCE_ROLE.LOGIN_ONLY || role === SOURCE_ROLE.BOTH;
}

/** 角色是否可承担自动共创（还要叠加 enabled 与 active 才是最终目标）。 */
export function canCoCreateRole(role) {
  return role === SOURCE_ROLE.CO_CREATE || role === SOURCE_ROLE.BOTH;
}
