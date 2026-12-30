/**
 * 会话能力矩阵 —— **单一事实源**（2026-12-19，第七条阻塞缺陷）。
 *
 * ## 为什么要有这张表
 *
 * `fresh_session` 只回答「这一步要不要开新会话」，却没人回答「这个站点到底
 * 开不开得了新会话、能不能读到会话标识、能不能验证真的重置了」。于是：
 *   - Duck.ai 等站点没有可用的「新对话」入口，strict 在非空会话直接失败、
 *     prefer 在旧会话继续跑 —— 但在回执和界面上它只是 `available:false`，
 *     用户看不出这是「站点能力缺失」而不是偶发失败；
 *   - 空会话以 `already-empty` 推定通过时，回执里虽然有 `verified:false`，
 *     弹窗却只写「执行成功」，很容易被当成「已确认全新会话」。
 *
 * 所以把每个平台的能力集中在这里声明一次，**弹窗 / 回执 / 运行时校验都从它取值**：
 *   - 内容脚本把 `getSessionCapability(currentPlatformId)` 随 NEW_SESSION 回执带回；
 *   - 执行器用同一份声明生成 `sessionWarnings`（不支持站点、未验证重置）；
 *   - 弹窗只展示执行器回执里的警告，不再自己维护一份站点名单。
 *
 * ## 字段口径（都是保守值，不把「待验」写成「已支持」）
 *   - `supportsNewSession`：是否有**可用的**新建会话路径（adapter 声明了
 *     newChat / newChatText，或已有行为验证的隐藏语义入口）。Duck.ai 与
 *     Gemini 目前没有，按现状标 false —— 本轮**不**自动点击页面上未验证的
 *     「新建会话」控件，也不做未经验证的跳转/带参数导航。
 *   - `canReadSessionId`：能否从地址或 DOM 稳定读到会话 ID（有取证才为 true）。
 *   - `canReadSessionUrl`：页面 URL 是否会随会话切换而变化、可当会话标识用。
 *   - `canVerifyReset`：消息列表是否可用、能否通过消息数/内容变化确认重置。
 *   - `evidence`：依据（哪个探测/真机回执），方便核对「凭什么这么标」。
 *     回执是**机器判定**（脚本读页面状态判断成没成），**不等于人工验收**；
 *     且它早于当前会话判据（2026-11-29 H-11/H-25 修订），
 *     **当前 HEAD 下未再复验** —— 所以这里的「真机回执」只说明
 *     「当时那版判据下测得通过」，不代表现状已验证。
 *
 * 新增/删除平台时，`tests/platform-registry.test.mjs` 与
 * `tests/session-capability.test.mjs` 会检查每个生产 adapter 都有显式条目。
 */

/**
 * @typedef {object} SessionCapability
 * @property {string} platformId
 * @property {string} label 界面显示名
 * @property {boolean} supportsNewSession
 * @property {boolean} canReadSessionId
 * @property {boolean} canReadSessionUrl
 * @property {boolean} canVerifyReset
 * @property {string} evidence
 */

/** @type {Readonly<Record<string, Readonly<SessionCapability>>>} */
export const SESSION_CAPABILITIES = Object.freeze({
  "gemini.google.com": Object.freeze({
    platformId: "gemini.google.com",
    label: "Gemini",
    supportsNewSession: false,
    canReadSessionId: false,
    canReadSessionUrl: false,
    canVerifyReset: true,
    evidence:
      "adapter 未声明 newChat/newChatText，也没有新会话入口的取证；" +
      "既有证据地址仅为 /app；消息列表 model-response 已在 N232 真机回执取证。",
  }),
  "duck.ai": Object.freeze({
    platformId: "duck.ai",
    label: "Duck.ai",
    supportsNewSession: false,
    canReadSessionId: true,
    canReadSessionUrl: true,
    canVerifyReset: true,
    evidence:
      "页面上的按钮文案是「新聊天记录」，不在已知「新对话」入口清单里；" +
      "adapter 刻意不声明 newChat，本轮也不自动点击未验证控件或做跳转。" +
      "会话地址形如 https://duck.ai/?chatID=<uuid>（多次真机回执 URL 可见）；" +
      "消息列表选择器已于 2026-12-01 真机短消息取证。",
  }),
  "chat.deepseek.com": Object.freeze({
    platformId: "chat.deepseek.com",
    label: "DeepSeek",
    supportsNewSession: true,
    canReadSessionId: true,
    canReadSessionUrl: true,
    canVerifyReset: true,
    evidence:
      "adapter 声明 newChatText 精确文案「开启新对话」（2026-11-11 只读探针）；" +
      "会话地址形如 /a/chat/s/<uuid>；2026-11-25 真机回执测得点击后消息数 3→0" +
      "（机器判定，非人工验收）；该回执早于当前会话判据（2026-11-29 H-11/H-25 修订），" +
      "当前 HEAD 下未再复验。",
  }),
  "chatglm.cn": Object.freeze({
    platformId: "chatglm.cn",
    label: "智谱清言",
    supportsNewSession: true,
    canReadSessionId: true,
    canReadSessionUrl: true,
    canVerifyReset: true,
    evidence:
      "adapter 声明 newChat (.new-session)；2026-11-25 真机回执测得点击后消息数 6→0" +
      "（机器判定，非人工验收）；会话地址带 ?cid=<hex>；" +
      "该回执早于当前会话判据（2026-11-29 H-11/H-25 修订），当前 HEAD 下未再复验。",
  }),
  "kimi.com": Object.freeze({
    platformId: "kimi.com",
    label: "Kimi",
    supportsNewSession: true,
    canReadSessionId: true,
    canReadSessionUrl: true,
    canVerifyReset: true,
    evidence:
      "adapter 声明 newChat（a.new-chat-btn[data-testid=sidebar-new-chat] 等）；" +
      "2026-11-21 真机回执测得点击后消息数 6→0（机器判定，非人工验收）；" +
      "会话地址形如 /chat/<uuid>；" +
      "该回执早于当前会话判据（2026-11-29 H-11/H-25 修订），当前 HEAD 下未再复验。",
  }),
  "longcat.chat": Object.freeze({
    platformId: "longcat.chat",
    label: "LongCat",
    supportsNewSession: true,
    canReadSessionId: true,
    canReadSessionUrl: true,
    canVerifyReset: true,
    evidence:
      "adapter 声明 newChat（.new-content 等）；2026-11-21 真机回执测得点击后消息数 6→0" +
      "（机器判定，非人工验收）；会话地址形如 /c/<uuid>；" +
      "该回执早于当前会话判据（2026-11-29 H-11/H-25 修订），当前 HEAD 下未再复验。",
  }),
  "qianwen.com": Object.freeze({
    platformId: "qianwen.com",
    label: "千问",
    supportsNewSession: true,
    canReadSessionId: false,
    canReadSessionUrl: false,
    canVerifyReset: true,
    evidence:
      "入口为 div[data-session-switch-target=new-chat]（隐藏语义兜底，2026-11-18 N29 可见态修正）；" +
      "2026-11-18 真机回执测得点击后消息数 6→0（机器判定，非人工验收）；" +
      "会话 ID/URL 尚未取得取证，按未知标 false；" +
      "该回执早于当前会话判据（2026-11-29 H-11/H-25 修订），当前 HEAD 下未再复验。",
  }),
  "yiyan.baidu.com": Object.freeze({
    platformId: "yiyan.baidu.com",
    label: "文心一言",
    supportsNewSession: true,
    canReadSessionId: true,
    canReadSessionUrl: true,
    canVerifyReset: true,
    evidence:
      "adapter 声明 newChat (.new-dialog-container-plain 等)；2026-11-25 真机回执测得点击后消息数 6→0" +
      "（机器判定，非人工验收）；会话地址形如 /search/<digits>；" +
      "该回执早于当前会话判据（2026-11-29 H-11/H-25 修订），当前 HEAD 下未再复验。",
  }),
  "yuanbao.tencent.com": Object.freeze({
    platformId: "yuanbao.tencent.com",
    label: "腾讯元宝",
    supportsNewSession: true,
    canReadSessionId: true,
    canReadSessionUrl: true,
    canVerifyReset: true,
    evidence:
      "adapter 声明 newChat (.yb-new-chat-entry__item 等)；2026-11-25 真机回执测得点击后消息数 12→0" +
      "（机器判定，非人工验收）；会话地址形如 /chat/<id>；" +
      "该回执早于当前会话判据（2026-11-29 H-11/H-25 修订），当前 HEAD 下未再复验。",
  }),
  "studio.stepfun.com": Object.freeze({
    platformId: "studio.stepfun.com",
    label: "阶跃星辰",
    supportsNewSession: true,
    canReadSessionId: false,
    canReadSessionUrl: false,
    canVerifyReset: true,
    evidence:
      "adapter 声明 newChat（侧栏 button[data-slot=sidebar-menu-button][data-active=true]）；" +
      "2026-11-18 真机回执测得点击后消息数 12→0（机器判定，非人工验收）；" +
      "会话 ID/URL 尚未取得取证，按未知标 false；" +
      "该回执早于当前会话判据（2026-11-29 H-11/H-25 修订），当前 HEAD 下未再复验。",
  }),
});

/** 未登记站点的保守默认：不假定它支持任何会话能力。 */
export const UNKNOWN_SESSION_CAPABILITY = Object.freeze({
  platformId: null,
  label: "未知站点",
  supportsNewSession: false,
  canReadSessionId: false,
  canReadSessionUrl: false,
  canVerifyReset: false,
  evidence: "未登记的站点：不假定支持新建会话或会话读取。",
});

/**
 * 域名别名 → 适配器 platformId（与 content-script 的 PLATFORM_CONFIGS 别名对齐）。
 * 取值本身仍来自上面的矩阵，别处不再另抄一份能力表。
 *
 * ⚠️ **导出**是为了让 `tests/platform-registry.test.mjs` 能拿它跟平台登记表对账。
 *   这张表之前是私有的 ⇒ 别名表与登记表**没有任何检查** ⇒ 站点换域名时
 *   别名表漏一行，getSessionCapability() 会静默返回「未知站点」
 *   ⇒ 用户被告知「该站点无法新建会话」（假话）。N282 就是这么漏的。
 */
export const HOSTNAME_ALIASES = Object.freeze({
  "kimi.moonshot.cn": "kimi.com",
  "qianwen.aliyun.com": "qianwen.com",
  "tongyi.aliyun.com": "qianwen.com",
  "longcat.ai": "longcat.chat",
  "wenxin.baidu.com": "yiyan.baidu.com",
  // ★ 2026-12-28（N282）：文心一言站点已迁到 chat.baidu.com ⇒ 别名要跟着走。
  //   漏了这条 ⇒ getSessionCapability("https://chat.baidu.com/") 返回
  //   UNKNOWN_SESSION_CAPABILITY ⇒ 用户被告知「该站点无法新建会话」（假话）。
  "chat.baidu.com": "yiyan.baidu.com",
});

/**
 * 按 platformId / hostname / URL 取会话能力。
 *
 * @param {string|null|undefined} platformOrUrl
 * @returns {Readonly<SessionCapability>}
 */
export function getSessionCapability(platformOrUrl) {
  if (!platformOrUrl) return UNKNOWN_SESSION_CAPABILITY;
  let key = String(platformOrUrl).trim().toLowerCase();
  if (key.includes("://")) {
    try {
      key = new URL(key).hostname.toLowerCase();
    } catch {
      return UNKNOWN_SESSION_CAPABILITY;
    }
  }
  key = key.replace(/^www\./, "");
  key = HOSTNAME_ALIASES[key] || key;
  return SESSION_CAPABILITIES[key] || UNKNOWN_SESSION_CAPABILITY;
}

/**
 * 生成「站点无法新建会话」的用户可见说明。
 *
 * 文案必须同时说明两种模式的结果（strict 非空会话失败 / prefer 沿用旧会话），
 * 因为用户下次可能换一种写法重试，或者需要知道当前为什么还能继续跑。
 *
 * @param {Readonly<SessionCapability>|null|undefined} capability
 * @returns {string}
 */
export function describeFreshSessionLimitation(capability) {
  const label = capability?.label || capability?.platformId || "该站点";
  return (
    `站点 ${label} 无法新建会话：` +
    `fresh_session="strict" 会在非空会话失败，` +
    `fresh_session="prefer" 会沿用旧会话上下文`
  );
}
