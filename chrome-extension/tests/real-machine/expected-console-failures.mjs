/**
 * 「预期内的资源加载失败」——声明表 + 判定函数。
 *
 * ## 为什么要有这个东西
 *
 * 全量交互跑一轮，console 里会攒出 178~192 条
 * `Failed to load resource: the server responded with a status of 404 (Not Found)`。
 * 它们**全部**来自 `style-api-stub.mjs` 的既定策略：桩只实现 `/api/soul/styles`
 * 这一族，其余路径一律 404（理由写在那个文件里 —— 静默成功会让
 * 「请求打错地址」变成一个看不见的绿）。`style-editor.js` 的增强卡片刷新
 * 每次都会去问 `/api/notebooklm/status`，于是每次刷新 = 一条 404，
 * 条数随状态数线性放大。
 *
 * 这些 404 既不证明页面有病，也不证明页面健康 —— 它们是**测试装置的回声**。
 * 不区分的话有两个后果，都很实际：
 * - 真正的一条页面 JS 报错会被 190 条噪音埋掉（实测那份证据里 `pageerror` 是 0）；
 * - 人会学会「反正一堆红字，别看了」—— 那比没有这门检查更糟。
 *
 * ## 规矩（照 N219 的 `intentional_request_failures`）
 *
 * 1. **分栏存放，不合并**：`consoleErrors` 与 `consoleErrorsExpected` 各自计数。
 *    合并会让「预期 190 / 真 0」和「预期 0 / 真 190」变成同一个数字。
 * 2. **每条都要写 `why`**：说清是谁、为什么故意造出来的。写不出理由的，
 *    就不是「预期」，是「已知缺陷」—— 那该进台账，不该进这张表。
 * 3. **双条件匹配**（URL + 文本）：单看 URL 会误吞同一个地址上的**真**报错
 *    （比如回调里抛异常时 `location().url` 也是脚本地址）。
 *
 * ## ⚠️ 一条踩过的坑：URL 不在 `m.text()` 里
 *
 * Playwright 的 `ConsoleMessage.text()` 对网络失败只给
 * `"Failed to load resource: the server responded with a status of 404 (Not Found)"`
 * —— **没有 URL**。URL 在 `m.location().url`。实测 2026-11-27 确认：
 *
 * ```json
 * {"text":"Failed to load resource: the server responded with a status of 404 (Not Found)",
 *  "loc":{"url":"http://127.0.0.1:55291/api/notebooklm/status","lineNumber":0,"columnNumber":0}}
 * ```
 *
 * 拿 `text()` 去 `test(路径)` 是永远匹配不上的 —— 那会得到一个「声明了白名单
 * 却一条也没滤掉」的静默失效，与本仓反复出现的「判据永远绿」同型。
 */

/**
 * 声明表。
 *
 * ## 路径是怎么定下来的（别凭印象）
 *
 * 实测 2026-11-27：把 `result.json` 里那 192 条报错拿出来看，`text` 全是同一句
 * `Failed to load resource: … status of 404` —— **文本里没有 URL**，所以光看报错
 * 根本分不清是哪条路径。查磁盘上真正发请求的地方（`public/advanced-cards.js:259`）：
 *
 * ```js
 * fetchAdv('/api/orchestration/status')
 * fetchAdv('/api/hooks/status')
 * ```
 *
 * 这两个就是「↻ 重新检测」每次点都会打的两枪；桩只实现 `/api/soul/styles`，
 * 于是每次刷新 = 2 条 404，20 个状态累计到 192 条。
 *
 * ⚠️ 第一版把路径写成了 `/api/notebooklm/status` —— 那是 `src/background/` 里
 * 桥接器用的地址，**页面根本不请求它**。写错的表现是「声明表里有一条、
 * 却一条也没滤掉」，而且不报错。所以每次改这张表，都得先看 `result.json`
 * 里 `consoleErrors[].resource` 到底是什么（那个字段就是为这件事加的）。
 *
 * @type {Array<{re: RegExp, text: RegExp, why: string}>}
 */
export const EXPECTED_RESOURCE_FAILURES = [
  {
    re: /\/api\/(orchestration|hooks)\/status/,
    // 必须连状态码一起钉：同一个地址哪天从 404 变成 500，那是**新情况**，
    // 该浮到 `consoleErrors` 里被人看见，不该被这条声明顺手放走。
    text: /Failed to load resource.*status of 404/i,
    why: "advanced-cards.js 每轮重检测都打 /api/orchestration|hooks/status，而 style-api-stub 只实现 /api/soul/styles、其余路径按设计回 404（测试装置的回声，不是页面缺陷）",
  },
];

/** `why` 的最短长度。短到「测试」这种两字占位的理由等于没写。 */
export const MIN_WHY_LENGTH = 12;

/**
 * 这条 console 报错是否属于「我们自己造的预期失败」。
 *
 * @param {string} locUrl `m.location().url`（**不是** `m.text()` —— 见文件头）
 * @param {string} text `m.text()`
 * @returns {{why: string} | null} 命中则返回那条声明，否则 null
 */
export function expectedFailure(locUrl, text) {
  if (typeof locUrl !== "string" || typeof text !== "string") return null;
  for (const e of EXPECTED_RESOURCE_FAILURES) {
    if (e.re.test(locUrl) && e.text.test(text)) return { why: e.why };
  }
  return null;
}

/**
 * 声明表自身的体检 —— 供单测与「有人手滑加了一条空理由」的情形使用。
 *
 * 一条写不出理由的声明，本质上是「把某个已知缺陷静音」，那是放宽而不是声明。
 *
 * @returns {string[]} 问题清单；空数组 = 表是健康的
 */
export function auditDeclarations(list = EXPECTED_RESOURCE_FAILURES) {
  const out = [];
  list.forEach((e, i) => {
    const at = `第 ${i + 1} 条`;
    if (!(e.re instanceof RegExp)) out.push(`${at}：re 不是正则`);
    if (!(e.text instanceof RegExp)) out.push(`${at}：text 不是正则`);
    if (typeof e.why !== "string" || e.why.trim().length < MIN_WHY_LENGTH) {
      out.push(`${at}：why 缺失或过短（< ${MIN_WHY_LENGTH} 字）—— 写不出理由就不算「预期」`);
    }
  });
  return out;
}
