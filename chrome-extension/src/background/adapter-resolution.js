/**
 * 生产 adapter 识别口径 —— **唯一实现**（2026-12-31，修 N284）。
 *
 * ## 为什么要有这个模块
 *
 * 「这个页面属于哪个平台」这件事，本仓曾经有两套**互不相干**的写法：
 *
 *   1. **生产口径**（`service-worker.js` 的 `getAdapter()`）：
 *      从标签页 URL 取 hostname，按注册表 key 逐个做 `host.includes(key)`
 *      子串匹配，取第一个命中项 ⇒ 返回该 key 对应 adapter 的 `platformId`。
 *   2. **页面侧口径**（各 adapter 的 `detect()`）：
 *      每个 adapter 自己写死域名片段，例如 kimi 写 `includes("kimi.com")`。
 *
 * 生产后台**只走第 1 套**（`service-worker.js` 里有一大段注释解释
 * 「为什么不能调 detect()」——SW 里没有 `window`，调它会 ReferenceError）。
 *
 * ⇒ 于是第 2 套只被**真机 L1 探针**用。2026-12-28 实测抓到后果：
 * 文心一言站点迁到 `chat.baidu.com` 后，探针报 `detect_failed`
 * （`detect()` 认不出），而生产其实**认得出**（注册表命中）⇒
 * 探针把「工具自己的判定路径失败」说成了「站点不可用」。
 * 这就是台账 **N284**。
 *
 * ## 本模块怎么解决
 *
 * 把生产口径**抽成一份纯函数**，让 `service-worker.js`（生产）
 * 与 `tests/real-machine/dom-contract-probe.mjs`（真机探针）**共用**：
 *
 *   - 共用 ⇒ 不存在「两套口径漂移」的可能（不是靠测试去盯两处一致，
 *     而是**只有一处实现**）。
 *   - 注册表 key 仍来自各自的事实源：生产用 `adapters` 对象的键，
 *     探针用 `tests/platforms.mjs`（测试侧唯一事实源）——
 *     两者的 key 集合由 `tests/platform-registry.test.mjs` 双向对账守住。
 *
 * ⚠️ **顺序说明**：本函数取「注册表顺序里第一个命中项」，与生产一致。
 * 注册表 key 之间的顺序只在「两个 key 都可能是某 host 的子串」时才有影响；
 * 当前 16 个域名互不为子串（`tests/platform-registry.test.mjs` 有对账用例），
 * 故两处即使顺序不同，结果也一致。
 *
 * ⚠️ **本模块不做任何 DOM/浏览器判断**，是纯函数 ⇒ 可直接被 Node 单测引用。
 */

/**
 * 按生产口径解析 hostname 命中的注册表 key。
 *
 * 判定规则（与 `service-worker.js` 的 `getAdapter()` **逐字一致**）：
 *   1. hostname 转小写；空值 ⇒ 认不出（返回 null）
 *   2. 逐个注册表 key 做 `host.includes(key)` 子串匹配
 *   3. 取**第一个**命中的 key
 *
 * 为什么是子串匹配而不是相等：生产注册表里写的是「URL 中匹配的域名片段」，
 * 真实站点常带 `www.` / 子域前缀（如 `www.kimi.com` 命中 `kimi.com`）。
 *
 * @param {string} host        - 页面 hostname（如 `chat.baidu.com`）
 * @param {readonly string[]} registryKeys - 注册表 key（域名片段）
 * @returns {string|null} 命中的注册表 key；认不出时返回 null
 */
export function resolveAdapterHostKey(host, registryKeys) {
  const h = String(host ?? "").trim().toLowerCase();
  if (!h) return null;
  for (const key of registryKeys || []) {
    if (h.includes(String(key).toLowerCase())) return key;
  }
  return null;
}

/**
 * 从 URL 取 hostname（生产 `hostOf()` 的同款口径）。
 *
 * ⚠️ **不剥 `www.`**：生产的 `hostOf()` 也不剥，
 * 「带 www 的站点怎么命中」是靠子串匹配（`www.kimi.com`.includes(`kimi.com`)）
 * 解决的，不是靠剥前缀。
 *
 * @param {string} url
 * @returns {string} 小写 hostname；URL 不合法时返回空串
 */
export function hostnameOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}
