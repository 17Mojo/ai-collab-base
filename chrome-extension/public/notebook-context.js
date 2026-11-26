/**
 * 从「当前标签页 URL」解析 NotebookLM 笔记本 id（台账 N205 的接通常路）
 *
 * ## 为什么单独一个文件
 *
 * 与 `pack-field-labels.js` 同因：`public/popup.js` 是**经典脚本**（不是 ESM），
 * 测试用 `dom.window.eval` 在 jsdom 里跑它。把纯函数放进来，才能既被 popup 用，
 * 又被单测**直接**喂一张 URL 表 —— 不必为了验「解析对不对」去搭整个 popup DOM，
 * 也不会因为 popup 里任何一处 DOM 改动而连带红掉。
 *
 * ## 为什么不加 `tabs` 权限
 *
 * manifest 现在只有 `activeTab`。用户点扩展图标打开 popup 这个动作**就是**
 * activeTab 的授权时机，此时 `chrome.tabs.query({active:true,currentWindow:true})`
 * 能拿到该标签页的 `url`。加 `tabs` 会拿到**所有**标签页地址（多一条「读取浏览记录」
 * 的授权面），为了一个只读当前页的功能不值。
 *
 * 代价是：**拿不到时必须明说**，不能静默。所以本模块的返回值里带 `reason`，
 * 每一种「没有 id」都有一个可读的原因，而不是一个 null 了事。
 *
 * ## 认两个主机名，都精确匹配
 *
 * 不做 `*.google.com` 通配，也不做「路径里有 notebook 就算」。理由：
 * 误判的代价是**把内容发到错的笔记本**，比「看不懂就说看不懂」贵得多。
 *
 * 为什么会是两个：2026-11-26 实测，`notebooklm.google.com/notebook/<id>` 现在
 * **301 跳到 `notebook.google.com/notebook/<id>`**（`nlm notebook get` 报的
 * `url` 字段也是新域名）。只认旧域名时，用户地址栏里已经是新域名，
 * 解析器会一口咬定「不是 NotebookLM 页面」——上一版就是这个错。
 * 两个都认，仍然精确匹配，不放通配。
 *
 * @file
 */

/**
 * NotebookLM 的固定主机名（精确匹配，只这两个）。
 *
 * - `notebooklm.google.com`：历史域名，仍会 301 到下面那个
 * - `notebook.google.com`：当前规范域名
 */
const NOTEBOOKLM_HOSTS = ['notebooklm.google.com', 'notebook.google.com'];

/** 提示文案里引用的主机名（取当前规范域名）。 */
const NOTEBOOKLM_HOST = NOTEBOOKLM_HOSTS[1];

/**
 * `/notebook/<id>` 里 id 的字符集。
 *
 * 真实 id 是 UUID（如 `d2b04caa-257a-4aad-82b0-f58c28e0dad5`），这里**不按 UUID 校验**：
 * Google 可能换形态（测试笔记本、分享链接的短 id），钉死 UUID 会在那天把功能弄哑。
 * 但必须挡住 `/ ? # 空白 %` 这些能改变语义或需要再解码的字符 ——
 * 这一层是「不要让 id 变成别的东西」，不是「猜 Google 的格式」。
 */
const ID_CHARS = /^[A-Za-z0-9_-]+$/;

/** id 最短长度。防的是把 `/notebook/new`、`/notebook/` 这类占位段当成笔记本。 */
const ID_MIN_LEN = 8;

/** 每种「没有 id」的原因。文案集中在这里，UI 与测试引同一份，不许各写一套。 */
const REASONS = {
  // 这条要给出**下一步怎么做**：activeTab 只在「点图标」那一刻授权，
  // 所以「读不到」是可自救的，不是死路。只写「读不到」等于让用户干瞪眼。
  'no-url':
    '读不到当前标签页的地址 —— 请先切到 NotebookLM 笔记本页，再重新点扩展图标（扩展只在点图标时拿到读取该页的权限）',
  'not-notebooklm': '当前标签页不是 NotebookLM 笔记本页',
  'no-notebook': '当前是 NotebookLM 页面，但不在某个具体笔记本里',
  'bad-id': '笔记本地址里的 id 看起来不合法',
};

/**
 * 解析结果里的「没有 id」分支。
 *
 * @param {keyof typeof REASONS} code
 * @returns {{id: null, code: string, reason: string}}
 */
function miss(code) {
  return { id: null, code, reason: REASONS[code] };
}

/**
 * 从 URL 解析 NotebookLM 笔记本 id。
 *
 * @param {string} [rawUrl] 标签页地址（`chrome.tabs.query` 的 `tab.url`）
 * @returns {{id: string|null, code: string, reason: string|null}}
 *   `id` 非空时 `code` 为 `'ok'`、`reason` 为 `null`；否则 `reason` 是给用户看的一句话。
 */
function parseNotebookUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.trim() === '') return miss('no-url');

  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    // 不是能解析的绝对地址。这条通常意味着调用方拿到的不是 url（比如 undefined 已被上面挡掉）。
    return miss('no-url');
  }

  // 只认 https。`http://notebooklm.google.com/...` 在真实世界不存在，
  // 而 `javascript:` / `data:` 这类伪协议的 `hostname` 是空串 —— 一并在这里挡掉。
  if (url.protocol !== 'https:') return miss('not-notebooklm');
  // 精确匹配，不用 endsWith：`notebooklm.google.com.evil.com` 的 endsWith 判定
  // 若写反方向（`.endsWith('google.com')` 之类）会被骗过去。
  if (!NOTEBOOKLM_HOSTS.includes(url.hostname)) return miss('not-notebooklm');

  // pathname 已由 URL 规范化（`..` 会被消解、query/hash 不在其中）。
  const segments = url.pathname.split('/').filter(Boolean);
  if (segments[0] !== 'notebook') return miss('no-notebook');

  const id = segments[1] || '';
  if (!id) return miss('bad-id');
  if (id.length < ID_MIN_LEN) return miss('bad-id');
  if (!ID_CHARS.test(id)) return miss('bad-id');

  return { id, code: 'ok', reason: null };
}

/**
 * 把 id 缩成适合放在一行提示里的样子。
 *
 * 完整 UUID 会把提示挤成两行，而用户只需要「是不是我以为的那个」。
 * 取前 8 位：UUID 前 8 位在实践中足够区分（后端默认 id 是 `d2b04caa-...`）。
 *
 * @param {string} id
 * @returns {string}
 */
function shortenNotebookId(id) {
  const s = String(id ?? '');
  return s.length > 8 ? `${s.slice(0, 8)}…` : s;
}

/**
 * 一句话描述当前连接状态（给 `#studio-notebook-hint` 用）。
 *
 * @param {{id: string|null, reason: string|null}} verdict
 * @returns {string}
 */
function describeNotebookContext(verdict) {
  if (verdict && verdict.id) {
    return `已连接笔记本 ${shortenNotebookId(verdict.id)}（取自当前标签页地址）`;
  }
  return `未连接笔记本：${(verdict && verdict.reason) || '未知原因'}`;
}

// 经典脚本：挂到 globalThis，popup.js 与测试都从 window 上取。
globalThis.NotebookContext = {
  NOTEBOOKLM_HOST,
  NOTEBOOKLM_HOSTS,
  REASONS,
  parseNotebookUrl,
  shortenNotebookId,
  describeNotebookContext,
};
