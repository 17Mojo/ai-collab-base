/**
 * Prompt Pack - Popup Script
 */

// DOM 元素
const packList = document.getElementById('packList');
const packSearchInput = document.getElementById('packSearch');
const packSearchEmpty = document.getElementById('packSearchEmpty');
const refreshBtn = document.getElementById('refreshBtn');
const statusEl = document.getElementById('status');
const openEditorBtn = document.getElementById('openPackEditorBtn');
const openSettingsBtn = document.getElementById('openSettingsBtn');

// 2026-11-22 范例二接线：多平台勾选 UI。
// 这里镜像生产白名单，tests/multiplatform-unwired.test.mjs 会把它与
// tests/real-machine/platform-freeze.mjs 的 ACTIVE_PLATFORM_IDS 对账。
// 首屏静态锚点：源码对账测试与离线 jsdom 都靠它认四个活跃站。
// 真机运行时以 SOURCE_LIST 的 views.coCreate 为准，这份常量不再决定行为。
const MULTI_PLATFORM_UI_TARGETS = Object.freeze([
  { id: 'yuanbao', name: '腾讯元宝' },
  { id: 'chatglm', name: '智谱清言' },
  { id: 'yiyan', name: '文心一言' },
  { id: 'deepseek', name: 'DeepSeek' },
]);
/** 后台投影出来的共创视图；还没拿到回执时沿用静态首屏锚点。 */
let coCreateSources = [];

/**
 * 内置风格（P2-1）。
 *
 * 镜像后端 `local-backend/app/db/style_db.py` 的 `PRESET_STYLES`。
 * 为什么前端要写死一份、还要从 `/api/soul/styles` 拉一遍：
 *
 * - **内置的必须永远可选。** 后端没起时如果下拉是空的，用户会以为
 *   「风格功能坏了」，而实际上 `dongyuhui` 这些内置项本来就不依赖用户数据；
 * - **自定义的必须来自后端。** 那是用户自己建的数据，前端不可能猜到。
 *
 * 两份清单不许各自漂移：`tests/soul-profile-source.test.mjs` 会把这里的
 * `id` 与 `style_db.py` 的 PRESET_STYLES keys 对账（与 MULTI_PLATFORM_UI_TARGETS
 * 对账 platform-freeze 的做法一致）。
 */
const PRESET_SOUL_PROFILES = Object.freeze([
  { id: 'dongyuhui', name: '董宇辉风格' },
  { id: 'luoyonghao', name: '罗永浩风格' },
  { id: 'daojie', name: '刀姐风格' },
]);

/** 没有选择时的默认风格。与 executor / service-worker 的兜底值保持一致。 */
const DEFAULT_SOUL_PROFILE = 'dongyuhui';

/** 上次选择的风格落在 storage，重开弹窗仍是同一项（P2-5 的前半截）。 */
const SOUL_PROFILE_STORAGE_KEY = 'pp.soulProfile';

const SOUL_API_BASE = globalThis.AI_COLLAB_BACKEND_BASE;

const multiPlatformOptions = document.getElementById('multi-platform-options');
const multiPlatformTopic = document.getElementById('multi-platform-topic');
const soulProfileSelect = document.getElementById('soulProfileSelect');
const executeMultiPlatformBtn = document.getElementById('execute-multi-platform-btn');
/** N120：按钮下方那句「差什么」。title 之外必须还有一份可见/可读的。 */
const multiPlatformHint = document.getElementById('multi-platform-hint');
/** N180：队列上方的常驻说明（首次使用引导也写在这里）。 */
const multiPlatformSiteHint = document.getElementById('multi-platform-site-hint');
const studioHint = document.getElementById('studio-hint');
const multiPlatformStatusEl = document.getElementById('multi-platform-status');
const multiPlatformResultEl = document.getElementById('multi-platform-result');

/**
 * 平台运行时状态：有没有开着的标签页、页面上登没登录。
 * key = platformId，value = {platformId, opened, loggedIn, signal, evidence, tabId}
 */
const platformStates = new Map();

/*
 * 平台就绪态的枚举与文案已提到 `ui-state.js`（首个状态契约样板）。
 *
 * 原here有四态 + 一个「只活在文案里」的第五态：初始渲染写
 * `dataset.state='unknown'` + `textContent='检测中…'`，于是智能体读 dataset
 * 得到「未知」、读文案得到「检测中」，两个真相；用户也看不出正在探测。
 * 现在 `detecting` 是真枚举，dataset / 文案 / title 由同一函数一次投影。
 *
 * 判定规则逐字未改（除了空回执从 closed 改成 detecting），按钮门控与
 * 默认勾选规则也一点没动 —— 这是「加一层可观察性」，不是重写状态机。
 */
const PlatformState = UIState.PlatformState;

/**
 * 渲染活跃站勾选行（N180 改造）。
 *
 * ## 改了什么，为什么
 *
 * 2026-11-25 用户反馈三点，都指向同一个病根 ——「扩展不知道自己面对的是什么状态」：
 *   1. 默认 4 个平台全勾 = 替用户做了一个「一次发 4 家」的决定；
 *   2. 没告诉人「哪个平台现在能用」；
 *   3. 首次用户不知道怎么登录，而登录正是最挡路的一步。
 *
 * 所以每行从「一个 checkbox」变成「勾选 + 名称 + 状态 + 一个明确动作」：
 *
 *     [ ] 腾讯元宝  未打开   [打开]
 *     [x] 智谱清言  已登录
 *     [ ] 文心一言  未登录   [去登录]
 *
 * 默认勾选由探测结果决定：**只勾已登录的**。全都不勾时按钮会说明差什么。
 * DOM 构建，不把平台名当 HTML。
 */
function renderMultiPlatformOptions(targets = MULTI_PLATFORM_UI_TARGETS) {
  if (!multiPlatformOptions) return;
  multiPlatformOptions.textContent = '';
  for (const target of targets) {
    const row = document.createElement('div');
    row.className = 'platform-row';
    row.dataset.platform = target.id;

    const label = document.createElement('label');
    label.className = 'platform-check';

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.dataset.platform = target.id;
    // 先不勾：等探测结果回来再按「已登录」决定（以前这里是 checked = true）
    cb.checked = false;
    cb.addEventListener('change', updateMultiPlatformButtonState);

    const name = document.createElement('span');
    name.className = 'platform-name';
    name.textContent = target.name;

    label.append(cb, name);

    const badge = document.createElement('span');
    badge.className = 'platform-badge';
    // 初始态由契约一次投影（state + 文案 + title 同源），不再手写
    // `dataset.state='unknown'` 配 `textContent='检测中…'` 那种自我矛盾。
    UIState.renderPlatformBadge(badge, null);

    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'platform-open';
    openBtn.dataset.openPlatform = target.id;
    openBtn.textContent = '打开';
    openBtn.hidden = true;
    // 按钮在 label 之外，点它不会顺带切换整行的勾选
    openBtn.addEventListener('click', () => openPlatformPage(target.id));

    row.append(label, badge, openBtn);
    multiPlatformOptions.appendChild(row);
  }
}

/**
 * 渲染风格下拉（P2-1）。
 *
 * 两段式：**先内置，再自定义**。
 *
 * - 内置项立刻可渲染，不依赖后端 —— 后端没起时下拉不该是空的，
 *   否则用户会以为「风格功能坏了」，而 `dongyuhui` 这类内置项本来就不依赖
 *   任何用户数据；
 * - 自定义项来自 `/api/soul/styles`，拉不到就追加一条 disabled 的说明项，
 *   让用户知道「不是没有自定义风格，是读不到」。
 *
 * 不用 `innerHTML`：风格名来自后端，拼字符串就是 XSS 入口（同 style-editor 的 N122）。
 *
 * @param {Array<{name: string, display_name: string, is_preset?: boolean}>} custom 自定义风格
 * @param {{reason?: string}} [meta] 拉取失败时的说明
 */
function renderSoulProfiles(custom = [], meta = {}) {
  if (!soulProfileSelect) return;

  const previous = soulProfileSelect.value;
  soulProfileSelect.textContent = '';

  for (const preset of PRESET_SOUL_PROFILES) {
    const opt = document.createElement('option');
    opt.value = preset.id;
    opt.textContent = preset.name;
    soulProfileSelect.appendChild(opt);
  }

  for (const style of custom) {
    if (!style?.name) continue;
    // 后端把内置项也放在同一个列表里；这里已经按 PRESET_SOUL_PROFILES 列过，
    // 再列一遍会出现两个「董宇辉风格」，选中值还不同 —— 用户完全没法分辨。
    if (style.is_preset) continue;
    if (PRESET_SOUL_PROFILES.some((p) => p.id === style.name)) continue;
    const opt = document.createElement('option');
    opt.value = style.name;
    opt.textContent = style.display_name || style.name;
    soulProfileSelect.appendChild(opt);
  }

  if (meta.reason) {
    // disabled 项不可选，只作为说明。前缀「—」把它与真选项区分开。
    const note = document.createElement('option');
    note.value = '';
    note.disabled = true;
    note.textContent = `— ${meta.reason} —`;
    soulProfileSelect.appendChild(note);
  }

  // 保持用户上次的选择；没有就落回默认值。
  const wanted = previous || soulProfileSelect.dataset.saved || DEFAULT_SOUL_PROFILE;
  const exists = Array.from(soulProfileSelect.options).some((o) => o.value === wanted && !o.disabled);
  soulProfileSelect.value = exists ? wanted : DEFAULT_SOUL_PROFILE;
}

/**
 * 拉自定义风格并恢复上次选择（P2-1 / P2-5 前半截）。
 *
 * 失败**不弹 toast**：弹窗只有 400×600，一条红字会盖住下面的平台列表，
 * 而这里缺的只是「自定义那几项」。降级方式是在下拉里放一条说明项 ——
 * 信息就在用户正要操作的那个控件里，不打扰别处。
 */
async function loadSoulProfiles() {
  if (!soulProfileSelect) return;

  // 先恢复上次选择，再渲染：顺序反了会先用默认值覆盖掉存储值。
  try {
    const stored = await chrome.storage?.local?.get?.(SOUL_PROFILE_STORAGE_KEY);
    const saved = stored?.[SOUL_PROFILE_STORAGE_KEY];
    if (typeof saved === 'string' && saved) soulProfileSelect.dataset.saved = saved;
  } catch {
    /* 读不到就按默认走 */
  }

  renderSoulProfiles([]);

  try {
    const response = await fetch(`${SOUL_API_BASE}/api/soul/styles`);
    if (!response.ok) throw new Error(`后端返回 ${response.status}`);
    const data = await response.json();
    const styles = Array.isArray(data?.styles) ? data.styles : [];
    renderSoulProfiles(styles);
  } catch (error) {
    // 留痕但不打扰：控制台有记录，界面只降级。
    console.warn('自定义风格读取失败，仅提供内置项:', error?.message || error);
    renderSoulProfiles([], { reason: '自定义需启动本机后端' });
  }
}

/** 记住选择（P2-5：下次打开弹窗还是这一项）。 */
function persistSoulProfile() {
  const value = soulProfileSelect?.value;
  if (!value) return;
  try {
    chrome.storage?.local?.set?.({ [SOUL_PROFILE_STORAGE_KEY]: value });
  } catch {
    /* 存不下不影响本次执行 */
  }
}

/** 当前选中的风格；控件缺失或值为空时落回默认（与 executor 兜底一致）。 */
function currentSoulProfile() {
  const value = soulProfileSelect?.value;
  return value && value.trim() ? value.trim() : DEFAULT_SOUL_PROFILE;
}

/** 探测结果落地：更新徽标、动作按钮、以及**默认勾选**。 */
function applyPlatformStates(states) {
  platformStates.clear();
  for (const st of states || []) {
    if (st && st.platformId) platformStates.set(st.platformId, st);
  }

  for (const row of multiPlatformOptions?.querySelectorAll('.platform-row') || []) {
    const id = row.dataset.platform;
    const st = platformStates.get(id);
    const badge = row.querySelector('.platform-badge');
    const btn = row.querySelector('.platform-open');
    const cb = row.querySelector('input[data-platform]');

    // 走到这里说明**探测回执已经收到**了。契约里的 null/undefined 只表示
    // 「还没探测」（初始渲染那一次）；Map 里没有记录 = 后端报上来的平台里
    // 没有它 = 未打开。不能把 undefined 原样交给投影 —— 那会让徽标永远停在
    // 「检测中…」，探测结束也转不回来（N180 的回归测试钉的就是这条）。
    const probeSt = st === undefined ? { platformId: id, opened: false, loggedIn: null } : st;

    // DOM 只是投影：state / 文案 / title 一次写完，不再三处手工同步。
    const key = UIState.renderPlatformBadge(badge, probeSt);

    // 以下门控规则**逐字未改** —— 这次只动状态的表达方式，不动决策逻辑。
    // 已登录不需要动作；其余状态都给一个明确出口
    btn.hidden = key === PlatformState.LOGGED_IN;
    btn.textContent = key === PlatformState.CLOSED ? '打开' : '去登录';

    // 默认勾选 = 只勾「已登录」。探测失败（unknown）不勾 ——
    // 不知道能不能用的时候，先别让它参与发送。
    cb.checked = key === PlatformState.LOGGED_IN;
  }

  updateMultiPlatformButtonState();
  updateMultiPlatformGuidance();
}

/**
 * AX（智能体体验）：平台就绪态的**只读**结构化快照。
 *
 * 智能体过去只能读 `badge.textContent`（中文文案）再反推状态 —— 文案一改，
 * 判断就失效，而且「检测中」在 dataset 里是「未知」，两个答案互相打架。
 * 现在直接给真相源（Map）的投影：`state` / `reason` / `signal` 是稳定字段，
 * `selected` 单独表示用户勾选（不是系统判定）。
 *
 * 这是**真只读**的：`Object.defineProperty` 把入口本身钉成
 * `writable:false / configurable:false`。此前用普通赋值（`window.__ppState = ...`）
 * 看着像只读 —— 没有 setter —— 但真 Chrome 里任何脚本一句赋值就能把它换掉，
 * 智能体随后读到的就是假快照（2026-11-28 真机探针抓到）。
 * 快照对象本身也是投影：改它不会写回 Map 真相源。
 */
Object.defineProperty(window, '__ppState', {
  value: () => UIState.snapshot(platformStates, document),
  enumerable: true,
  writable: false,
  configurable: false,
});

/**
 * 首屏引导：没有可用平台时，把「你该干什么」写在面板里。
 *
 * 以前这里只有一句静态的「需要各自开着页面并已登录」—— 对新用户来说等于
 * 「我知道该登录，但你没告诉我从哪点」。现在三个状态各有一句话，
 * 最后一句只有在「一个平台都没打开」时才出现，也就是真正的首次使用。
 */
function updateMultiPlatformGuidance() {
  if (!multiPlatformSiteHint) return;
  const all = [...platformStates.values()];
  const ready = all.filter((s) => s.opened && s.loggedIn === true).length;
  const opened = all.filter((s) => s.opened).length;

  if (ready > 0) {
    setActionHint(
      multiPlatformSiteHint,
      '已勾选已登录的平台；没勾的可以点「打开 / 去登录」补上。',
    );
  } else if (opened > 0) {
    setActionHint(
      multiPlatformSiteHint,
      '已打开的平台上还没检测到登录。点「去登录」，登录完关掉那个页面再回到这里即可。',
    );
  } else {
    setActionHint(
      multiPlatformSiteHint,
      '第一次用：先点右边的「打开」把某个平台开起来并登录，回到这里就会自动识别。',
    );
  }
}

/** 问后台：4 个平台现在各自什么状态。 */
async function probeMultiPlatformStates() {
  if (!multiPlatformOptions) return;
  try {
    const res = await chrome.runtime.sendMessage({ type: 'PROBE_MULTI_PLATFORM_STATE' });
    if (res && res.success && Array.isArray(res.result?.states)) {
      applyPlatformStates(res.result.states);
      return;
    }
    const fallbackTargets = coCreateSources.length ? coCreateSources : MULTI_PLATFORM_UI_TARGETS;
    applyPlatformStates(
      fallbackTargets.map((t) => ({
        platformId: t.id,
        opened: false,
        loggedIn: null,
        evidence: res?.error || '探测失败',
      })),
    );
  } catch (error) {
    // 后台没起来 / 权限不足：按「都不知道」处理，界面仍然可用（用户可手动勾）
    const fallbackTargets = coCreateSources.length ? coCreateSources : MULTI_PLATFORM_UI_TARGETS;
    applyPlatformStates(
      fallbackTargets.map((t) => ({
        platformId: t.id,
        opened: false,
        loggedIn: null,
        evidence: error?.message || String(error),
      })),
    );
  }
}

/** 打开（或切到）某平台页面，让用户去登录。 */
async function openPlatformPage(platformId) {
  const name = platformDisplayName(platformId);
  try {
    const res = await chrome.runtime.sendMessage({ type: 'OPEN_PLATFORM_TAB', platformId });
    if (!res || !res.success) {
      setMultiPlatformStatus(`打开${name}失败：${res?.error || '未知原因'}`, 'error');
      return;
    }
    setMultiPlatformStatus(
      res.reused
        ? `已切到${name}页面，登录后关掉它再回来这里`
        : `已打开${name}，登录后关掉它再回来这里`,
    );
    // 新标签页要先加载页面、再注入 content script，2.5 秒后重探一次。
    // 探测不到也没关系：下次打开 popup 还会再问一次。
    window.setTimeout(() => {
      probeMultiPlatformStates();
    }, 2500);
  } catch (error) {
    setMultiPlatformStatus(`打开${name}失败：${error?.message || error}`, 'error');
  }
}


// ── 服务源管理器（2026-12-01）────────────────────────────────────────
//
// 原来这里只有「登录辅助」两行硬编码站，UI 靠探测状态去猜用户想干什么 ——
// 用户裁定：意图必须显式点出来，不猜。现在这是**源管理器**：
//
//   - 表头「新增」→ URL 填写栏 → 「测试」(只测不保存) → 「保存」
//   - 每行两个状态：登录操作是否完成（人点「完成」）、缓存是否有效（站点判据）
//   - 每行「编辑」→ 删除 / 重新登录
//
// 2026-12-01：统一视图后，服务源管理器显示**整份清单**，多平台共创只显示
// 其中 role 含共创、人启用、治理放行的子集。两边不再各写一份源；
// 但登录确认仍不等于进入共创，删除也仍只移清单、保留档案。
// 旧的 LOGIN_ASSIST_UI_TARGETS 名字保留（测试与旧证据链按它识别内置源），
// 清单与视图本体都由后台 SOURCE_LIST 投影 —— popup 不再持有第二份可变副本。

/** 内置源镜像（只用于旧测试/旧证据对账；真实清单以 SOURCE_LIST 为准）。 */
const LOGIN_ASSIST_UI_TARGETS = Object.freeze([
  { id: 'duck', name: 'Duck.ai' },
  { id: 'gemini', name: 'Gemini' },
]);

/** 当前清单（来自后台注册表）。 */
let managedSources = [];
/** 登录态快照（保留给 __ppLoginState —— 探针靠它做机器可读结论）。 */
const loginStates = new Map();

const loginAssistOptions = document.getElementById('login-assist-options');
const loginAssistStatus = document.getElementById('login-assist-status');
const sourceAddBtn = document.getElementById('source-add-btn');
const sourceForm = document.getElementById('source-form');
const sourceUrlInput = document.getElementById('source-url');
const sourceTestBtn = document.getElementById('source-test-btn');
const sourceSaveBtn = document.getElementById('source-save-btn');
const sourceTestResult = document.getElementById('source-test-result');
/** 最近一次测试报告（未保存前只留在内存，「保存」才写注册表）。 */
let pendingTest = null;

const CACHE_TEXT = {
  valid: '缓存有效',
  invalid: '缓存失效',
  unknown: '缓存未知',
};

function setLoginAssistStatus(text, kind) {
  if (!loginAssistStatus) return;
  loginAssistStatus.textContent = text;
  loginAssistStatus.className = kind ? `status-area ${kind}` : 'status-area';
}

/**
 * N265 的用户可见症状：popup.js 已是新代码，常驻 profile 里的 SW 还是旧的，
 * 于是 SOURCE_* 消息回 `Unknown message type`。别让用户对着「探测失败」猜，
 * 直接告诉他去 chrome://extensions 重新加载。
 */
function describeSourceError(error, fallback) {
  const raw = error?.message || String(error || '');
  if (/Unknown message type/i.test(raw)) {
    return '扩展后台版本过旧：请在 chrome://extensions 点「重新加载」，再打开本面板';
  }
  return `${fallback}：${raw || '未知错误'}`;
}

/** 是否人已确认登录完成（只由 SOURCE_MARK_LOGIN_DONE 写）。 */
function completionText(source) {
  if (!source?.loginCompletedAt) return '登录未完成';
  const d = new Date(source.loginCompletedAt);
  const stamp = Number.isNaN(d.getTime()) ? source.loginCompletedAt : d.toLocaleString('zh-CN', { hour12: false });
  return `登录已完成 · ${stamp}`;
}

function renderSourceList() {
  if (!loginAssistOptions) return;
  // 表头不能被清掉：它是「新增」按钮所在的位置
  loginAssistOptions.textContent = '';
  const head = document.createElement('div');
  head.className = 'source-list-head';
  head.dataset.testid = 'source-list-head';
  const title = document.createElement('span');
  title.textContent = '服务源';
  head.append(title);
  // 「新增」按钮本身放在 HTML 里（走查/测试靠 id 锚定），这里只搬回 DOM
  if (sourceAddBtn) head.append(sourceAddBtn);
  loginAssistOptions.append(head);

  for (const source of managedSources) {
    const row = document.createElement('div');
    row.className = 'platform-row';
    row.dataset.loginPlatform = source.id;
    row.dataset.sourceId = source.id;

    const name = document.createElement('span');
    name.className = 'platform-name';
    name.textContent = source.name || source.host;
    row.append(name);

    // 状态一：登录操作是否完成（人点「完成」才有）
    const done = document.createElement('span');
    done.className = 'source-state source-login';
    done.dataset.testid = `source-login-${source.id}`;
    done.textContent = completionText(source);
    row.append(done);

    // 状态二：缓存是否有效（站点判据，扩展只显示）。沿用 platform-badge
    // 类名与 data-state，让 UIState / 走查的既有判据继续有效。
    const badge = document.createElement('span');
    badge.className = 'platform-badge';
    badge.dataset.state = source.cache?.state || 'unknown';
    badge.textContent = CACHE_TEXT[source.cache?.state] || CACHE_TEXT.unknown;
    badge.title = source.cache?.evidence || '还没测试过';
    row.append(badge);

    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'platform-open';
    openBtn.dataset.action = 'open';
    openBtn.textContent = '打开';
    row.append(openBtn);

    const doneBtn = document.createElement('button');
    doneBtn.type = 'button';
    doneBtn.className = 'source-complete';
    doneBtn.dataset.action = 'done';
    doneBtn.textContent = '完成';
    doneBtn.title = '由你确认：这个站已经登录完成';
    row.append(doneBtn);

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'source-edit';
    editBtn.dataset.action = 'edit';
    editBtn.setAttribute('aria-expanded', 'false');
    editBtn.textContent = '编辑';
    row.append(editBtn);

    const editBody = document.createElement('div');
    editBody.className = 'source-edit-body';
    editBody.dataset.testid = `source-edit-${source.id}`;
    editBody.hidden = true;
    const reloginBtn = document.createElement('button');
    reloginBtn.type = 'button';
    reloginBtn.dataset.action = 'relogin';
    reloginBtn.textContent = '重新登录';
    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.dataset.action = 'delete';
    deleteBtn.textContent = '删除';
    editBody.append(reloginBtn, deleteBtn);
    row.append(editBody);

    loginAssistOptions.append(row);
  }

  if (!managedSources.length) {
    const empty = document.createElement('p');
    empty.className = 'action-hint';
    empty.dataset.testid = 'source-list-empty';
    empty.textContent = '清单是空的。点表头「新增」添加服务源。';
    loginAssistOptions.append(empty);
  }
}

async function refreshSources() {
  try {
    const res = await chrome.runtime.sendMessage({ type: 'SOURCE_LIST' });
    if (!res?.success) throw new Error(res?.error || '读取源清单失败');
    // 离线 jsdom 的桩回执常只有 { success: true }，没有视图数据就别把
    // 首屏静态锚点清空 —— 那些用例守的是多平台状态投影，不是源管理器。
    if (res.result?.sources) {
      managedSources = res.result.sources;
      const views = res.result.views || {};
      if (Array.isArray(views.coCreate)) {
        coCreateSources = views.coCreate;
        renderMultiPlatformOptions(coCreateSources);
        probeMultiPlatformStates();
      }
      renderSourceList();
      return managedSources;
    }
    return managedSources;
  } catch (error) {
    setLoginAssistStatus(describeSourceError(error, '读取源清单失败'), 'error');
    return [];
  }
}

/** 问后台每个源「开着吗、缓存还有效吗」，结果落到表格。 */
async function probeSources() {
  try {
    const res = await chrome.runtime.sendMessage({ type: 'SOURCE_STATE' });
    if (!res?.success) throw new Error(res?.error || '探测失败');
    for (const st of res.result?.states || []) {
      loginStates.set(st.id, st);
    }
    await refreshSources();
  } catch (error) {
    setLoginAssistStatus(describeSourceError(error, '探测失败'), 'error');
  }
}

async function sendSourceEvent(msg, successText) {
  try {
    const res = await chrome.runtime.sendMessage(msg);
    if (!res?.success) throw new Error(res?.error || '操作失败');
    if (successText) setLoginAssistStatus(successText);
    await refreshSources();
    return res;
  } catch (error) {
    setLoginAssistStatus(describeSourceError(error, '操作失败'), 'error');
    return null;
  }
}

/** 行内事件委托：一个入口管住所有按钮，新增源行不需要重新接线。 */
loginAssistOptions?.addEventListener('click', async (event) => {
  const btn = event.target.closest('button[data-action]');
  if (!btn) return;
  const row = btn.closest('.platform-row');
  const id = row?.dataset.sourceId;
  const action = btn.dataset.action;

  if (action === 'edit') {
    const body = row.querySelector('.source-edit-body');
    if (!body) return;
    body.hidden = !body.hidden;
    btn.setAttribute('aria-expanded', body.hidden ? 'false' : 'true');
    return;
  }
  if (action === 'open') {
    const src = managedSources.find((s) => s.id === id);
    // 旧消息仍可用；新源用 SOURCE_RELOGIN 里的 open 逻辑统一处理
    if (src && ['duck', 'gemini'].includes(id)) {
      const res = await chrome.runtime.sendMessage({ type: 'OPEN_LOGIN_TAB', platformId: id });
      if (res?.success) setLoginAssistStatus(`已打开${src.name}，登录后点这一行的「完成」`);
      else setLoginAssistStatus(`打开失败：${res?.error || '未知原因'}`, 'error');
    } else {
      await sendSourceEvent({ type: 'SOURCE_RELOGIN', id }, '已打开登录页');
    }
    return;
  }
  if (action === 'done') {
    await sendSourceEvent({ type: 'SOURCE_MARK_LOGIN_DONE', id }, '已记录：你确认这一站登录完成');
    return;
  }
  if (action === 'delete') {
    await sendSourceEvent({ type: 'SOURCE_DELETE', id }, '已从清单移除（档案保留，之后可再加回）');
    return;
  }
  if (action === 'relogin') {
    await sendSourceEvent({ type: 'SOURCE_RELOGIN', id }, '已失效当前缓存并打开登录页，请重新登录');
    return;
  }
});

/** 表头「新增」→ 出现 URL 填写栏（不提交任何东西）。 */
sourceAddBtn?.addEventListener('click', () => {
  if (!sourceForm) return;
  sourceForm.hidden = !sourceForm.hidden;
  sourceAddBtn.setAttribute('aria-expanded', sourceForm.hidden ? 'false' : 'true');
  if (!sourceForm.hidden) {
    sourceUrlInput?.focus();
    setLoginAssistStatus('填 URL 后可以点「测试」看通路；测试不会保存。');
  }
});

/** 「测试」只测通路、返回原始信号 —— 判据在真机实测后再定，不写死。 */
sourceTestBtn?.addEventListener('click', async () => {
  const url = sourceUrlInput?.value?.trim();
  if (!url) {
    setLoginAssistStatus('先填 URL 再测试', 'error');
    return;
  }
  sourceTestBtn.disabled = true;
  setLoginAssistStatus('测试中…（会打开标签页采样，2.5 秒后自动关闭）');
  try {
    const res = await chrome.runtime.sendMessage({ type: 'SOURCE_TEST', url });
    if (!res?.success) throw new Error(res?.error || '测试失败');
    pendingTest = res.result;
    const sig = res.result?.signals || {};
    const lines = [
      `测试完成（${res.result.via === 'content-script' ? '站点判据' : '动态注入'}）`,
      `URL：${sig.url || res.result.url}`,
      `标题：${sig.title || '（无）'}`,
      `正文长度：${sig.bodyLen ?? '—'}`,
      `登录提示：${(sig.loginHits || []).join('、') || '无'}`,
      `退出入口：${(sig.logoutHits || []).join('、') || '无'}`,
      `输入框：${sig.hasComposer ? '有' : '无'}`,
      `判据：${res.result.verdict}`,
      `能否判登录态：${res.result.canJudgeLogin ? '能' : '不能（需人工确认）'}`,
      `说明：${res.result.note || ''}`,
    ];
    if (sourceTestResult) sourceTestResult.textContent = lines.join('\n');
    setLoginAssistStatus('测试完成：只采集了证据，未保存。确认后再点「保存」。');
  } catch (error) {
    pendingTest = null;
    if (sourceTestResult) sourceTestResult.textContent = `测试失败：${error?.message || error}`;
    setLoginAssistStatus(`测试失败：${error?.message || error}`, 'error');
  } finally {
    sourceTestBtn.disabled = false;
  }
});

/** 「保存」才写注册表 → 源出现在列表。测试不是保存的前置硬门槛（用户裁定）。 */
sourceSaveBtn?.addEventListener('click', async () => {
  const url = sourceUrlInput?.value?.trim();
  if (!url) {
    setLoginAssistStatus('先填 URL 再保存', 'error');
    return;
  }
  const res = await sendSourceEvent(
    { type: 'SOURCE_SAVE', url, testReport: pendingTest },
    pendingTest ? '已保存（含刚才的测试报告），源已出现在列表' : '已保存，源已出现在列表（未测试）',
  );
  if (res) {
    sourceForm.hidden = true;
    sourceAddBtn?.setAttribute('aria-expanded', 'false');
    sourceUrlInput.value = '';
    sourceTestResult.textContent = '';
    pendingTest = null;
  }
});

/**
 * AX：源管理器的只读快照。
 *
 * 保留 `__ppLoginState` 这个名字：真机探针靠它做「真人在 UI 里登录」的
 * 机器可读结论（见 N260/N264）。现在它同时带出显式确认与缓存两维状态。
 */
Object.defineProperty(window, '__ppLoginState', {
  value: () => ({
    ...UIState.snapshot(loginStates, document),
    sources: managedSources.map((s) => ({
      id: s.id,
      name: s.name,
      host: s.host,
      loginCompletedAt: s.loginCompletedAt,
      cacheState: s.cache?.state || 'unknown',
      cacheEvidence: s.cache?.evidence || '',
      role: s.role,
      enabled: s.enabled,
      active: s.active,
      canLogin: s.canLogin,
      canCoCreate: s.canCoCreate,
    })),
  }),
  enumerable: true,
  writable: false,
  configurable: false,
});

/** 触发按钮只在「有勾选 + 有 prompt」时可点。 */
function updateMultiPlatformButtonState() {
  if (!executeMultiPlatformBtn || !multiPlatformTopic) return;
  const selected = multiPlatformOptions?.querySelectorAll('input[data-platform]:checked') || [];
  const noPlatform = selected.length === 0;
  const noTopic = !multiPlatformTopic.value.trim();
  const reason = noPlatform ? '请先勾选至少一个平台' : noTopic ? '请先填写主题' : '';

  executeMultiPlatformBtn.disabled = Boolean(reason);
  // N118：按钮灰着不说原因，用户只能靠试。鼠标用户 hover 得到这句。
  executeMultiPlatformBtn.title = reason;
  // N120：**但 title 不是给所有人的**。`disabled` 元素不可聚焦、Tab 直接跳过，
  // 键盘与屏幕阅读器用户永远看不到那句 title —— 等于「在最需要解释的人面前没有解释」。
  // 所以同一句话也写成可见文字，放在按钮下面。
  //
  // 不挂 aria-live：这段随每次输入变化，做成播报区会把读屏用户灌爆；
  // 它在正常浏览顺序里，需要的人念得到就够了。
  setActionHint(multiPlatformHint, reason);
}

/**
 * 把「差什么」写进按钮下方的可见提示（N120）。
 *
 * 空字符串时元素会因 `.action-hint:empty` 折叠，不留空白。
 * @param {HTMLElement|null} el
 * @param {string} text
 */
function setActionHint(el, text) {
  if (!el) return;
  el.textContent = text;
}

/** 往多平台状态区放一条纯文本状态行（清空后放）。 */
function setMultiPlatformStatus(text, cls) {
  if (!multiPlatformStatusEl) return;
  multiPlatformStatusEl.textContent = '';
  addMultiPlatformStatus(text, cls);
}

/**
 * 往多平台状态区**追加**一行（不清空）。
 *
 * 「共创成功」和「跳过哪些站」是两件事，都需要留下来：
 * 清空重写会让先写的那条一闪而过。
 * @param {string} text
 * @param {string} [cls]
 */
function addMultiPlatformStatus(text, cls) {
  if (!multiPlatformStatusEl) return;
  const item = document.createElement('div');
  item.className = cls ? `artifact-item ${cls}` : 'artifact-item';
  item.textContent = text;
  multiPlatformStatusEl.appendChild(item);
}

/**
 * 平台 id → 用户能认的名字；没登记的 id 原样返回（不猜）。
 * @param {string} id
 * @returns {string}
 */
function platformDisplayName(id) {
  return (coCreateSources.find((t) => t.id === id) || MULTI_PLATFORM_UI_TARGETS.find((t) => t.id === id))?.name || id;
}

/** 真实发起三阶段共创，回执写进 data-testid=multi-platform-result 供人工/自动核验。 */
async function executeMultiPlatform() {
  const platformIds = Array.from(
    multiPlatformOptions?.querySelectorAll('input[data-platform]:checked') || [],
  ).map((cb) => cb.dataset.platform);
  const topic = multiPlatformTopic?.value?.trim() || '';
  if (!platformIds.length || !topic) return;

  executeMultiPlatformBtn.disabled = true;
  executeMultiPlatformBtn.textContent = '并发执行中...';
  setMultiPlatformStatus(`正在并发注入 ${platformIds.length} 个平台...`);
  if (multiPlatformResultEl) {
    multiPlatformResultEl.hidden = true;
    multiPlatformResultEl.textContent = '';
  }

  try {
    const response = await chrome.runtime.sendMessage({
      type: "EXECUTE_MULTI_PLATFORM",
      platformIds,
      topic,
      // P2-2：不再硬编码。选什么传什么；控件缺失才落回默认值，
      // 而这个默认值与 executor / service-worker 的兜底值一致，
      // 三个地方任意一处单独改都会让「界面显示 A、实际用 B」。
      soulProfile: currentSoulProfile()
    });
    if (multiPlatformResultEl) {
      multiPlatformResultEl.textContent = JSON.stringify(response, null, 2);
      multiPlatformResultEl.hidden = false;
    }
    const count = response?.result?.realResponseCount ?? 0;
    // N100：设置页停用的平台会被执行器剔除——不说明的话，用户看到「只回来 3 段」
    // 会以为第 4 个站挂了。跳过名单已经在回执里（skippedDisabledPlatforms），
    // 这里只负责把它翻成人话。
    const skipped = response?.result?.platformExecution?.skippedDisabledPlatforms || [];
    if (response?.success) {
      setMultiPlatformStatus(`共创成功：${count} 站真实回复已用于共识与风格注入`, 'success');
      if (skipped.length > 0) {
        addMultiPlatformStatus(
          `已按设置跳过：${skipped.map(platformDisplayName).join('、')}（可在设置页重新启用）`,
          'warn',
        );
      }
      updateStatus(`多平台共创成功，${count} 站真实回复`);
    } else {
      setMultiPlatformStatus(`共创失败：${response?.error || '未知错误'}`, 'error');
      updateStatus(`多平台共创失败: ${response?.error || '未知错误'}`);
    }
  } catch (error) {
    setMultiPlatformStatus(`通信错误：${error.message}`, 'error');
    updateStatus('多平台共创通信失败');
  } finally {
    executeMultiPlatformBtn.textContent = '并发注入并共创';
    updateMultiPlatformButtonState();
  }
}

multiPlatformTopic?.addEventListener('input', updateMultiPlatformButtonState);
executeMultiPlatformBtn?.addEventListener('click', executeMultiPlatform);
/**
 * 绑定次要面板的折叠开关（N175）
 *
 * 400×600 实测：初始首屏 `#multi-platform-panel` 299–580（281px）、
 * `#studio-panel` 592 起（254px），两个合占 535px —— 而 Pack 列表只有 176px。
 * 新人第一眼看到的是四个默认勾选的平台加一个灰按钮，**主路径「运行 Pack」
 * 此时还没出现**（没选 Pack 时输入面板是 hidden）。
 *
 * 两个面板都默认收起，点标题展开。`hidden` 与 `aria-expanded` 同一次写入，
 * 「看起来收起 / AT 说是展开」这种分叉在 N111 已经吃过一次亏。
 *
 * @param {string} toggleId
 * @param {string} bodyId
 */
function wirePanelToggle(toggleId, bodyId) {
  const toggle = document.getElementById(toggleId);
  const body = document.getElementById(bodyId);
  if (!toggle || !body) return;
  const mark = toggle.querySelector('.section-toggle-mark');
  const sync = (expanded) => {
    toggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    body.hidden = !expanded;
    if (mark) mark.textContent = expanded ? '收起' : '展开';
  };
  sync(!body.hidden);
  toggle.addEventListener('click', () => {
    sync(body.hidden);
  });
}
wirePanelToggle('multi-platform-toggle', 'multi-platform-body');
wirePanelToggle('studio-toggle', 'studio-body');
wirePanelToggle('login-assist-toggle', 'login-assist-body');

renderMultiPlatformOptions();
// N118：初始态也要跑一次 —— 否则按钮在首次交互前是灰的但 title 为空，
// 也就是「在最需要解释的那一刻恰好没有解释」。
updateMultiPlatformButtonState();
// N180：立刻问一次「4 个平台各自开着没、登录没」。
// 结果回来之前每行显示「检测中」，不勾任何一项 —— 不知道能不能用就先别参与发送。
probeMultiPlatformStates();

// 服务源管理器：从后台注册表读清单（可增删），并问一次缓存状态。
// 不再在 popup 里持有第二份可变清单 —— 见 source-registry.js 的三层设计。
refreshSources();
probeSources();

/**
 * 取用户当前所在的标签页 id
 *
 * 用途：告诉后台「AI 步骤要发到哪个页面去」。
 * 不用它的话，后台只能广播 ⇒ 用户开几个 AI 页面就发几次。
 *
 * @returns {Promise<number|null>}
 */
async function getActiveTabId() {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    return tabs?.[0]?.id ?? null;
  } catch (error) {
    // 拿不到就退回去（后台会广播），不因为这个让整个执行失败
    console.warn('Get active tab failed:', error);
    return null;
  }
}

/**
 * 更新状态显示
 *
 * ## 为什么要带 type（2026-11-25 第一个使用者真机走查）
 *
 * `theme.css` 里 `.status.error / .status.success / .status.warn` 三套色一直存在，
 * `pack-editor.js` 的 `updateStatus(text, type)` 也一直在用 —— 但 popup 这份
 * 只写 `textContent`，**从不加类**。后果实测：填好主题点运行，3 秒后失败，
 * 状态条只是把「就绪」换成一段同色同字重的灰字。截图里它和「就绪」长得一模一样，
 * 第一次用的人会以为「还没跑完」或「没反应」。
 *
 * 这里不新造一套视觉，只把已经存在的那套接上：颜色与 pack-editor 同源，
 * 文字仍以「执行失败:」开头（颜色不是唯一信号，色盲/朗读器也拿得到结论）。
 *
 * @param {string} text
 * @param {'normal'|'success'|'error'|'warn'} [type]
 */
function updateStatus(text, type = 'normal') {
  statusEl.textContent = `状态: ${text}`;
  // 用 classList 而不是 className：`#status` 自带 `class="status"`，
  // 直接覆盖会把它抹掉，而 `.status.error` 是**组合**选择器 —— 抹了就不生效。
  statusEl.classList.remove('success', 'error', 'warn');
  if (type !== 'normal') statusEl.classList.add(type);
}

/**
 * 按 `metadata.pack_id` 去重，保留**第一次出现**的那份。
 *
 * 与 `src/background/service-worker.js` 的 `dedupePacks()` 同一判据、同一保留
 * 策略（保留第一份，因为执行器 `getPack()` 与 `selectPack()` 都取第一个命中 ⇒
 * 折叠前后「点运行跑的是哪一个」不变）。
 *
 * ## 为什么这里还要有一份
 *
 * 后台已经是判定方，但这个是经典脚本、没法 import；而 popup **直接读
 * `chrome.storage.local`**（走 storage 快照，比消息往返少一跳）。于是历史脏数据
 * （2026-11-24 之前「合并」策略会把同 id 重复 push）在列表里会原样显示成
 * 多行同名 Pack —— 走查 T6 实测 3 行同 id。展示层必须折叠，否则用户看到的是一个
 * 「同一张卡出现三次、点哪张都跑第一张」的荒诞列表。
 *
 * 折叠数量会写进状态栏（不静默）：用户有权知道自己的 storage 脏过。
 *
 * @param {object[]} packs
 * @returns {{packs: object[], duplicates: string[]}}
 */
function dedupePacks(packs) {
  const seen = new Set();
  const kept = [];
  const duplicates = [];
  for (const pack of packs || []) {
    const id = pack?.metadata?.pack_id;
    if (!id) {
      // 缺 id 的旧格式残留不参与去重：它们本来就要单独标出来（N11）
      kept.push(pack);
      continue;
    }
    if (seen.has(id)) {
      duplicates.push(id);
      continue;
    }
    seen.add(id);
    kept.push(pack);
  }
  return { packs: kept, duplicates };
}

/**
 * 加载 Pack 列表
 */
/** 读当前输入面板里的字段值（key = data-field）。 */
function readFieldValues() {
  const values = {};
  for (const el of packInputFields.querySelectorAll('[data-field]')) {
    values[el.getAttribute('data-field')] = el.value;
  }
  return values;
}

/**
 * 刷新前的快照：用户已经选中的 Pack、以及每个字段填了什么。
 *
 * N176/N178 的根因是 `loadPacks()` 用 `packList.textContent = ''` 把列表整个重建，
 * 却完全不碰输入面板与 `selectedPackId` —— 于是「界面」和「内存」被拆成两套真相。
 * 要重新接上，必须先把旧的记下来。
 *
 * 以 DOM 的勾选为准而不是 `selectedPackId`：用户眼睛看到的是 DOM。
 * （两者本来应该一致；不一致时，优先相信用户看到的那个。）
 */
function snapshotRefreshState() {
  const checked = packList.querySelector('input[name="pp-pack"]:checked');
  return { id: checked?.value || selectedPackId || null, values: readFieldValues() };
}

/**
 * 把快照里的字段值填回**重建之后**的输入框。
 * @returns {string[]} 新面板里已经不存在、因而无法回填的字段名
 */
function restoreRefreshValues(values) {
  const present = new Set();
  for (const el of packInputFields.querySelectorAll('[data-field]')) {
    const key = el.getAttribute('data-field');
    present.add(key);
    if (key in values) el.value = values[key];
  }
  return Object.keys(values).filter((k) => !present.has(k));
}

/**
 * 刷新完成的时刻，形如 `14:23:05`。
 *
 * ## 为什么要有它（不是为了测试好看的）
 *
 * 「↻ 刷新」是 popup 里唯一的**幂等**动作：数据没变时，重绘出来的 DOM 与刷新前
 * 逐字节相同、不发任何后台消息、不弹窗。于是用户点完之后面对的是**完全静止的
 * 界面**，唯一的疑问是「它到底有没有动」。实测 2026-11-25 的四页交互测试里，
 * 这个按钮连续三个状态都判成 `blind`：不是它坏了，是它真的没留下任何痕迹。
 *
 * 把完成时刻写进状态栏，一次解决两件事：
 * 1. 用户能看见「刚刚刷过」，不必怀疑按钮失灵；
 * 2. 它**只在 storage 读完并重绘之后**才写 —— 读取失败走 catch 写「加载失败」，
 *    按钮根本没被点到则一个字都不写。所以它同时是「这次刷新真的跑完了」的证据，
 *    而不是点击瞬间无条件打的一个戳。
 *
 * 为什么不用「给按钮加 data-refresh-at 属性」：属性变化只能进
 * 「只有 DOM 结构变更」这一档（warn），而状态栏文案是快照里的实义字段，
 * 才够到「有可观察副作用」（ok）。两者差别不是等级游戏 —— 状态栏是**给人看的**，
 * 属性只有测试看得见。
 */
function refreshStamp() {
  try {
    return new Date().toLocaleTimeString('zh-CN', { hour12: false });
  } catch {
    return '';
  }
}

/**
 * 按搜索框过滤 Pack 列表（2026-12-21）。
 *
 * 只切 `.pack-item` 的 hidden，**不重建列表**：重建会牵动选中态与输入草稿
 * （N176 / N178 刚修过的坑），过滤只是视觉筛选，不应改变「当前选的是哪个 Pack」。
 */
function applyPackFilter() {
  const q = (packSearchInput?.value || '').trim().toLowerCase();
  const items = packList ? [...packList.querySelectorAll('.pack-item')] : [];
  let visible = 0;
  let filterable = 0;
  for (const li of items) {
    if (!li.dataset.search) {
      // 「加载中…」「暂无 Pack」这类说明行不受搜索影响
      li.hidden = false;
      continue;
    }
    filterable += 1;
    const hit = !q || li.dataset.search.includes(q);
    li.hidden = !hit;
    if (hit) visible += 1;
  }
  if (packSearchEmpty) {
    packSearchEmpty.hidden = !(q && filterable > 0 && visible === 0);
  }
}

async function loadPacks() {
  updateStatus('加载中...');
  // N176/N178：刷新不是「无副作用」，先记住用户做到哪一步了。
  const before = snapshotRefreshState();
  // 只取一次：收尾文案里三个分支都要用同一个时刻，中途再取会让「同一秒内」
  // 出现两个不同时间，反倒像刷新了两次。
  const at = refreshStamp();
  // 「就绪」那句本身不提刷新，得补个主语；其余三句已经说了「已刷新」，只补时刻。
  const atSuffix = at ? ` · ${at}` : '';
  const idleSuffix = at ? ` · 刷新于 ${at}` : '';

  try {
    // 从 storage 获取 Pack 列表
    const result = await chrome.storage.local.get('packs');
    const deduped = dedupePacks(result.packs || []);
    const packs = deduped.packs;

    if (packs.length === 0) {
      packList.innerHTML = `
        <li class="pack-item">
          <div class="pack-name">暂无 Pack</div>
          <div class="pack-desc">请先导入 Pack</div>
        </li>
      `;
    } else {
      // Pack 的 id 只有一条轨道：metadata.pack_id（存储层、编辑器、执行器都用它）。
      // 此前这里写成 `pack.metadata?.pack_id || pack.pack_id || pack.id`，
      // 后两项是不存在的字段（pack.id 那次让 data-id="undefined"，点下去执行的是
      // id 为 "undefined" 的 Pack；pack.pack_id 是后端形状的顶层轨道，导入侧已收口不认）。
      //
      // N2：id/name/desc 全来自 Pack 作者（IMPORT_PACKS 只校验 pack_id 存在性），
      // innerHTML 拼接会把它们当 HTML 解析——伪造「版本过期，请输入凭据」这类
      // UI 的注入面（台账原只记输入面板，这里是同类第二处）。一律 DOM 构建：
      // 文本只走 textContent，属性只走 dataset。
      packList.textContent = '';
      for (const pack of packs) {
        const id = pack.metadata?.pack_id || '';
        // N11：缺 metadata.pack_id 的行是旧版 IMPORT_PACKS 的顶层 pack_id 残留
        // （不可执行、DELETE_PACK 也匹配不到的僵尸数据）——出可见警告标注出来，
        // 数据保留不删（静默删用户数据是另一种作恶）。
        const unrecognized = !id;
        // pack.name / pack.description 与上面的 pack.id 同类：从来没有任何写入方
        // 设过这两个顶层字段（写入方只有 CREATE/IMPORT，都只写 metadata.*）。
        // 留着只是把一套不存在的协议继续描述下去 ⇒ 直接去掉。
        const name = pack.metadata?.pack_name || (unrecognized ? `旧格式 Pack（${pack.pack_id || '无 id'}）` : id);
        const desc = pack.metadata?.description || '无描述';
        const li = document.createElement('li');
        li.className = unrecognized ? 'pack-item pack-unrecognized' : 'pack-item';
        li.dataset.id = id;
        li.dataset.search = `${id} ${name} ${desc}`.toLowerCase();
        if (unrecognized) li.dataset.unrecognized = 'true';

        // N111：从「div + role=option + tabIndex=0」改成**原生 radio**。
        // 旧写法宣告了 listbox/option，却只处理 Enter/Space —— 屏幕阅读器
        // 按列表惯例提示「用方向键选」，而 ↓ 毫无反应（实测焦点不动）。
        // 原生 radio 自带：一组只占 1 个 Tab 停靠点、↑↓←→ 由浏览器遍历、
        // 选中态由 AT 直接播报「已选中」。用 <label> 包住整张卡 ⇒ 鼠标行为不变。
        const label = document.createElement('label');
        label.className = 'pack-option';

        const radio = document.createElement('input');
        radio.type = 'radio';
        radio.className = 'pack-radio';
        radio.name = 'pp-pack';
        radio.value = id;

        const nameEl = document.createElement('span');
        nameEl.className = 'pack-name';
        nameEl.textContent = name;
        // 选中徽标：视觉可见，但用 aria-hidden 挡在无障碍名字之外。
        // 选中状态已经有原生 radio 的 checked 承担，不必再进名字说一遍
        // （否则屏幕阅读器念「… 已选 … 单选按钮 已选中」重复表达同一件事）。
        const badgeEl = document.createElement('span');
        badgeEl.className = 'pack-badge';
        badgeEl.setAttribute('aria-hidden', 'true');
        badgeEl.textContent = ' · 已选';
        nameEl.append(badgeEl);
        const descEl = document.createElement('span');
        descEl.className = 'pack-desc';
        descEl.textContent = desc;
        label.append(radio, nameEl, descEl);
        li.append(label);
        if (unrecognized) {
          const warnEl = document.createElement('div');
          warnEl.className = 'pack-warn';
          warnEl.textContent = '⚠️ 无法识别（旧格式残留，缺 metadata.pack_id）：不可执行、不可删除，数据已保留';
          label.append(warnEl);
        }
        packList.appendChild(li);
      }
    }

    // 折叠了历史重复条目就说出来：静默折叠 = 用户以为一直只有一份，
    // 而 storage 里其实躺着多余的（下次任何一次导入/保存会顺手清掉）。
    const dedupNote = deduped.duplicates.length
      ? `（${deduped.duplicates.length} 条同 id 重复已折叠：${[...new Set(deduped.duplicates)].join('、')}）`
      : '';

    // N176 / N178：把刷新前的工作状态接回去。
    //
    // 修复前这里直接 `updateStatus('就绪')` 收尾。但列表刚被 `textContent=''`
    // 整个重建 ⇒ radio 全不勾，而 `selectedPackId` 仍指着旧 Pack、输入面板
    // 与字段值原地不动。于是 400×600 实测出现两种自相矛盾的状态：
    //   · 「界面没有选中任何 Pack」+「运行按钮可用、点了真的发出去」（N176）
    //   · 「输入框里的字还在」+「再点回同一个 Pack 就变空」（N178）
    //
    // 现在的规则只有一条：**刷新不改变用户的工作状态**。
    // 除非原来那个 Pack 已经不在列表里 —— 那时必须真的回到「没选」，
    // 不能留下「面板开着 / 字还在 / 却能点运行」这种半截状态。
    const restoredRadio = before.id
      ? [...packList.querySelectorAll('input[name="pp-pack"]')].find((r) => r.value === before.id)
      : null;

    if (restoredRadio) {
      // 只需要 selectPack：它第一件事就是 markSelectedPack(packId)，
      // 而那里已经把 `.selected` 与 `radio.checked` 一起同步了。
      // 这里**不要**再写一次 `restoredRadio.checked = true` —— 变异测试实测：
      // 那一行被变异掉之后测试仍然全绿，说明它是第二份实现，不是守护点。
      // 同一行为有两份实现时，变异只打掉一份 ⇒ 报「存活」，其实是假存活。
      //
      // selectPack 会 replaceChildren() 重建输入框 ⇒ 回填必须排在它之后，
      // 否则填进的是即将被丢弃的那批节点。
      await selectPack(before.id);
      const lostFields = restoreRefreshValues(before.values);
      if (lostFields.length) {
        updateStatus(
          `已刷新，已选 ${before.id}：${lostFields.join('、')} 这些字段已变更，需要重填${dedupNote}${atSuffix}`,
          'warn',
        );
      } else if (Object.keys(before.values).length) {
        updateStatus(`已刷新，已选 ${before.id}，你填的内容已保留${dedupNote}${atSuffix}`);
      } else {
        // 没填过内容 ⇒ 没有要额外说明的，selectPack 已经写过「已选 X，…」。
        // 这时**必须**把刷新时刻补上：否则这句与点击前逐字相同，数据没变时
        // 「刷新」又变回一个没有任何痕迹的幂等动作（实测就是这类情形判成 blind）。
        //
        // 读回再追加，而不是在这里重写一遍 selectPack 的文案：同一句话有两份
        // 实现时，改了 source 不改这里就会悄悄漂移（N176 的 `checked = true`
        // 就是被变异测试抓到的第二份实现）。
        updateStatus(`${statusEl.textContent.replace(/^状态: /, '')}${atSuffix}`);
      }
    } else if (before.id) {
      selectedPackId = null;
      selectedPackMeta = null;
      selectedRequiredFields = [];
      packInputPanel.hidden = true;
      packInputFields.replaceChildren();
      updateStatus(
        `已刷新：原来选中的 ${before.id} 已不在列表里，请重新选择${dedupNote}${atSuffix}`,
        'warn',
      );
    } else {
      updateStatus(`就绪${dedupNote}${idleSuffix}`);
    }
    applyPackFilter();
  } catch (error) {
    // 失败态也带上时刻：连续两次读 storage 都失败时，文案若逐字相同，
    // 用户会以为「第二下没点进去」。时刻也是「这一次确实跑过」的证据。
    updateStatus(`加载失败${atSuffix}`, 'error');
    console.error('Load packs error:', error);
  }
}

/**
 * 把「刚发生的结果」滚进视野（N172）
 *
 * ## 为什么必须有这一步
 *
 * 真实扩展弹窗是 **400×600**（Chrome 弹窗上限），而这个 popup 的文档高度
 * 初始 896px、选中 Pack 后 1222px、出产出后 1615px。实测三方位置：
 *
 *   | 元素 | 初始 | 选中后 | 出产出后 |
 *   |---|---|---|---|
 *   | `#run-pack-btn` | — | 544–582（在视野内）| 544–582（在视野内）|
 *   | `#status` | 862 | 1170 | **1563** |
 *   | `#pack-output-panel` | — | — | **从 595 起**（视口底 600）|
 *
 * 也就是：用户点了运行 →「执行失败」的红字在下方 570px、「执行成功」在下方
 * 960px、产出面板几乎整块在视野外，而**页面不会自己动**。
 *
 * 上一轮只给它加了 `.status.error` 语义色并以为修好了 —— 看不见的颜色
 * 不传递任何信息。这一步是把「有信号」变成「能看见」。
 *
 * ## 为什么包一层 try + 特性检测
 *
 * jsdom 没有实现 `scrollIntoView`，直接调用会让整条 popup 测试链抛 TypeError。
 * 这类平台差异不该让功能代码背锅，也不该让测试环境假装有这个能力。
 *
 * @param {Element|null} target
 * @param {'start'|'end'|'nearest'} [block] 对齐方式
 */
function revealAfterRun(target, block = 'nearest') {
  if (!target || typeof target.scrollIntoView !== 'function') return;
  try {
    // behavior:'auto'（瞬时）而不是 'smooth'：弹窗只有 600px 高，动画反而让
    // 「结果在哪」慢半拍才落定；瞬时滚动也让门禁能量到一个确定的位置。
    target.scrollIntoView({ block, behavior: 'auto' });
  } catch {
    try {
      target.scrollIntoView();
    } catch {
      /* 滚不动就算了，不能因为它把执行结果丢了 */
    }
  }
}

/**
 * 把执行回执里「声明了但当前执行器不支持」的字段整理成用户可见提示。
 *
 * 执行器在 `step.unimplemented` 里记录 `ai_models` / `parallel` 等未被实现的
 * 声明；此前这些字段只留在回执对象里，弹窗只显示「执行成功」——用户会以为
 * 它们真的生效了。这里只追加提示，不改变成功/失败结论，也不阻断既有 Pack。
 *
 * @param {Array<object>|undefined} steps EXECUTE_PACK 回执的 result.steps
 * @returns {string} 空串表示没有未实现声明
 */
function unsupportedFieldsNote(steps) {
  const notes = [];
  for (const step of steps || []) {
    const items = Array.isArray(step?.unimplemented) ? step.unimplemented : [];
    const fields = items.map((item) => item?.field).filter(Boolean);
    if (!fields.length) continue;
    notes.push(`步骤 ${step.id || '(未命名)'} 声明的 ${fields.join('、')} 当前不支持、未生效`);
  }
  return notes.length ? `（提示：${notes.join('；')}）` : '';
}

/**
 * 把执行回执里的会话能力警告整理成用户可见提示（2026-12-19，第七条阻塞缺陷）。
 *
 * 警告由后台执行器根据单一能力矩阵（session-capabilities.js）生成，弹窗只负责
 * 展示，不自己判断哪个站点支持/不支持新建会话。文案里已经写明：
 *   - 站点无法新建会话时 strict / prefer 各自会发生什么；
 *   - already-empty 推定通过时「未验证真实重置（verified:false）」。
 * 只追加提示，不改变成功/失败结论。
 *
 * @param {object|undefined} result EXECUTE_PACK 回执的 result
 * @returns {string} 空串表示没有会话警告
 */
function sessionWarningsNote(result) {
  const warnings = Array.isArray(result?.sessionWarnings) ? result.sessionWarnings : [];
  const messages = warnings
    .map((warning) => (typeof warning === 'string' ? warning : warning?.message))
    .filter(Boolean);
  return messages.length ? `（提示：${messages.join('；')}）` : '';
}

/**
 * 把各步骤的等待超时预算来源与续等次数整理成回执提示（报告 §4.2 #7）。
 *
 * 来源由内容脚本按 response-budget 规则解析并透传进 stepResult：
 *   - step：步骤 config.timeout 显式声明（不被站点底线覆盖）
 *   - settings：设置页执行超时（调大生效；调小被站点底线挡住时带 clampedFrom）
 *   - platform：站点底线 / 默认 60 秒
 * 只追加提示，不改变成功/失败结论。没有预算信息的老回执原样不提示。
 *
 * @param {Array<object>|undefined} steps EXECUTE_PACK 回执的 result.steps
 * @returns {string} 空串表示没有可显示的预算信息
 */
function timeoutBudgetNote(steps) {
  const SOURCE_LABELS = {
    step: 'step（步骤声明）',
    settings: 'settings（设置页）',
    platform: 'platform（站点底线/默认）',
  };
  const notes = [];
  for (const step of steps || []) {
    const parts = [];
    if (typeof step?.timeoutMs === 'number' || step?.timeoutSource) {
      const sec =
        typeof step?.timeoutMs === 'number' ? `${Math.round(step.timeoutMs / 1000)} 秒` : '未知';
      const src = SOURCE_LABELS[step?.timeoutSource] || step?.timeoutSource || '未知';
      parts.push(`等待上限 ${sec}（来源：${src}）`);
      if (typeof step?.timeoutClampedFrom === 'number') {
        parts.push(
          `设置值 ${Math.round(step.timeoutClampedFrom / 1000)} 秒低于站点底线，已按底线执行`,
        );
      }
    }
    if (Number.isInteger(step?.resumeAttempts) && step.resumeAttempts > 0) {
      parts.push(`已续等 ${step.resumeAttempts} 次`);
    }
    if (parts.length) notes.push(`步骤 ${step.id || '(未命名)'} ${parts.join('，')}`);
  }
  return notes.length ? `（回执：${notes.join('；')}）` : '';
}

/**
 * 把执行器回执里的内部前缀 `Step <id> failed: …` 换成人话，其余内容保持不动。
 * 技术细节（错误码/原始文案）仍然完整保留 —— 这里只换标签，不删信息。
 * @param {string} message
 * @returns {string}
 */
function formatFailureMessage(message) {
  const text = String(message || '').trim();
  const m = text.match(/^Step\s+([^\s:]+)\s+failed:\s*([\s\S]+)$/);
  return m ? `步骤 ${m[1]} 失败：${m[2]}` : text;
}

/**
 * 执行 Pack
 * @param {string} packId
 */
async function executePack(packId, input) {
  updateStatus('执行中...');
  clearOutputs();
  // N173：运行期禁用「运行 Pack」。
  //
  // 实测这个 Pack 要跑 97 秒，而按钮全程可点 —— 期间每点一次就是一轮完整的
  // 提示词投递（7 次真实发送，消耗站点额度）。同一页的「并发注入并共创」
  // 是**会**禁用并把文案改成「并发执行中...」的，两处做法不一致。
  const idleLabel = runPackBtn ? runPackBtn.textContent : '';
  if (runPackBtn) {
    runPackBtn.disabled = true;
    runPackBtn.textContent = '执行中…';
  }

  // ★ 2026-12-18：每次执行生成唯一 runId 并显示「取消执行」。
  //   取消消息带着同一个 runId 发给后台，后台据此停止本次执行并通知内容脚本。
  const runId = `run_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  activeRunId = runId;
  cancelRequestedRunId = null;
  if (cancelPackBtn) {
    cancelPackBtn.hidden = false;
    cancelPackBtn.disabled = false;
    cancelPackBtn.textContent = '取消执行';
  }

  // 运行中状态：至少让用户看到「已耗时 N 秒」与取消入口，而不是一个静止的
  // 「执行中…」（报告 §4.2 #5）。取消请求发出后不再覆盖「正在取消执行…」。
  const startedAt = Date.now();
  const paintRunningStatus = () => {
    if (activeRunId !== runId) return;
    if (cancelRequestedRunId === runId) return;
    const elapsed = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
    if (runPackBtn) runPackBtn.textContent = `执行中… ${elapsed}s`;
    updateStatus(`执行中… 已耗时 ${elapsed} 秒（可点「取消执行」）`);
  };
  paintRunningStatus();
  const elapsedTimer = setInterval(paintRunningStatus, 1000);

  try {
    const tabId = await getActiveTabId();
    const response = await chrome.runtime.sendMessage({
      type: 'EXECUTE_PACK',
      packId,
      tabId,
      input: input || {},
      runId,
    });

    if (response.success) {
      // N13：此前这里只写「执行成功」，response.result.output（7 个产出字段）
      // 直接丢弃——外部用户点了运行、报了成功、什么都没拿到。
      const count = renderOutputs(response.result?.output);
      // 产出的「出生证」：导出时要写进文件，否则隔天打开
      // pack-output-1795xxxx.json 谁也认不出这是哪个 Pack 什么时候跑的
      // （走查 T8：导出文件顶层只有 ai_reply / extra_note，零元信息）。
      if (count) {
        lastOutputMeta = {
          pack_id: selectedPackMeta?.pack_id || packId,
          pack_name: selectedPackMeta?.pack_name || '',
          executed_at: new Date().toISOString(),
          step_count: Array.isArray(response.result?.steps) ? response.result.steps.length : null,
        };
      }
      // N8：没指定标签页时 AI 提示词是广播投递（每个内容脚本各收一次、各发一次）。
      // 不提示的话用户以为只发了一次——这里给「广播」一个真消费者。
      const broadcasted = (response.result?.steps || []).some(
        (s) => s?.delivery === 'broadcast',
      );
      const tail = broadcasted ? '（未指定标签页：提示词已广播到所有打开的 AI 页面）' : '';
      const unsupported = unsupportedFieldsNote(response.result?.steps);
      const sessionNote = sessionWarningsNote(response.result);
      const budgetNote = timeoutBudgetNote(response.result?.steps);
      updateStatus(
        (count ? `执行成功，${count} 个产出见下` : '执行成功（无产出字段）') +
          tail +
          unsupported +
          sessionNote +
          budgetNote,
        'success',
      );
      // N172：成功时把产出面板拉进视野（状态条在它下面，先看产出更符合目的）
      revealAfterRun(count ? packOutputPanel : statusEl, 'start');
    } else {
      const unsupported = unsupportedFieldsNote(response.result?.steps);
      const sessionNote = sessionWarningsNote(response.result);
      const budgetNote = timeoutBudgetNote(response.result?.steps);
      updateStatus(
        `执行失败: ${formatFailureMessage(response.error)}${unsupported}${sessionNote}${budgetNote}`,
        'error',
      );
      revealAfterRun(statusEl, 'end');
    }
  } catch (error) {
    updateStatus('执行失败', 'error');
    console.error('Execute pack error:', error);
    revealAfterRun(statusEl, 'end');
  } finally {
    clearInterval(elapsedTimer);
    // N173：无论成功/失败/抛错都要恢复，否则一次失败就让按钮永远灰着
    if (runPackBtn) {
      runPackBtn.disabled = false;
      runPackBtn.textContent = idleLabel;
    }
    if (activeRunId === runId) activeRunId = null;
    if (cancelRequestedRunId === runId) cancelRequestedRunId = null;
    if (cancelPackBtn) {
      cancelPackBtn.hidden = true;
      cancelPackBtn.disabled = false;
      cancelPackBtn.textContent = '取消执行';
    }
  }
}

/**
 * 请求取消当前执行（2026-12-18）。
 *
 * 只发 CANCEL_PACK 并等后台确认已标记取消；真正结束由 EXECUTE_PACK 的失败
 * 回执收口（状态栏显示「执行失败: …取消…」），这里不重复改状态栏为失败。
 */
async function requestCancelPack() {
  if (!activeRunId) return;
  const runId = activeRunId;
  cancelRequestedRunId = runId;
  if (cancelPackBtn) {
    cancelPackBtn.disabled = true;
    cancelPackBtn.textContent = '取消中…';
  }
  try {
    const response = await chrome.runtime.sendMessage({
      type: 'CANCEL_PACK',
      runId,
    });
    if (response && response.success === false) {
      if (activeRunId === runId) {
        cancelRequestedRunId = null;
        updateStatus(`取消失败: ${response.error || '当前没有正在执行的任务'}`, 'warn');
        if (cancelPackBtn) {
          cancelPackBtn.disabled = false;
          cancelPackBtn.textContent = '取消执行';
        }
      }
    } else if (activeRunId === runId) {
      // 执行可能已经先一步结束（取消回执晚到）：此时不得用「正在取消」
      // 覆盖已经显示的「执行失败: 已取消…」。
      updateStatus('正在取消执行…', 'warn');
    }
  } catch (error) {
    console.error('Cancel pack error:', error);
    if (activeRunId === runId) {
      cancelRequestedRunId = null;
      updateStatus('取消失败', 'error');
      if (cancelPackBtn) {
        cancelPackBtn.disabled = false;
        cancelPackBtn.textContent = '取消执行';
      }
    }
  }
}

const packInputPanel = document.getElementById('pack-input-panel');
const packInputFields = document.getElementById('pack-input-fields');
const runPackBtn = document.getElementById('run-pack-btn');
const cancelPackBtn = document.getElementById('cancel-pack-btn');
/** 当前正在进行中的执行 id（与 EXECUTE_PACK / CANCEL_PACK 对应） */
let activeRunId = null;
/** 已发出取消请求、等待后台收口的 runId（运行中计时据此让位给「正在取消」）。 */
let cancelRequestedRunId = null;
let selectedPackId = null;
let selectedRequiredFields = [];
// N174：产出面板的排序/分组依据，全部来自选中 Pack 的 workflow
// （`selectedDeliverableField` = 最后一个产出字段；`selectedIntermediateFields`
//  = 由 local 步骤产出的字段，即输入回显这类中间产物）。
let selectedDeliverableField = null;
let selectedIntermediateFields = new Set();
/** 选中/恢复的 Pack 在步骤上声明的产出显示名（`step.output_label`），优先于内置表。 */
let selectedOutputLabels = {};
/** @type {{pack_id: string, pack_name: string}|null} 当前选中的 Pack（导出时写进 _meta） */
let selectedPackMeta = null;
/**
 * 每个 Pack 的输入草稿（N179）。
 *
 * 切走时存、切回时填。不设上限：Popup 里的 Pack 数量是个位到十位数，
 * 一条 record 只有几个短字符串。宁可多留一会儿，也不要让人因为「按了下方向键」
 * 重写一遍。
 */
const packDrafts = new Map();

/**
 * 字段显示名表（`public/pack-field-labels.js` 提供）。
 *
 * 取不到也不能崩：popup 少了这个文件只是显示回退成 key，功能仍在——
 * 比整页白屏好。所以这里用空对象兜底，不用 `??` 抛错。
 */
const FIELD_LABELS = globalThis.PACK_FIELD_LABELS || {};

/**
 * 把 Pack 声明的字段 key 翻译成「显示名 + 示例提示」。
 *
 * 未登记的 key **不猜中文**：直接显示原 key 并标注未登记。静默音译
 * （比如把 `doc_brief` 猜成「文档简报」）会让 Pack 作者以为自己登记过了。
 * @param {string} key
 * @returns {{label: string, hint: string, registered: boolean}}
 */
function describeField(key) {
  const entry = FIELD_LABELS[key];
  if (entry && entry.label) {
    return { label: entry.label, hint: entry.hint || '', registered: true };
  }
  return { label: key, hint: '', registered: false };
}

/**
 * 从 Pack 的 workflow 推导产出面板需要的三样东西（N174 + 2026-12-21 自定义显示名）：
 *   - deliverable：最后一个 output_field（成品优先排第一）；
 *   - intermediate：local 步骤的产出（收进「中间产物」）；
 *   - customLabels：步骤上声明的 `output_label`（自建 Pack 不再一律显示「未登记字段」）。
 *
 * 抽成一个函数是为了 selectPack 与「恢复上次执行结果」两处用同一判据，
 * 不在两个地方各写一份会漂移的推导。
 *
 * @param {object|undefined} pack
 * @returns {{deliverable: string|null, intermediate: Set<string>, customLabels: object}}
 */
function computePackOutputProfile(pack) {
  const steps = Array.isArray(pack?.workflow?.steps) ? pack.workflow.steps : [];
  const outputSteps = steps.filter((s) => s && s.output_field);
  const deliverable = outputSteps.length
    ? outputSteps[outputSteps.length - 1].output_field
    : null;
  const intermediate = new Set(
    steps
      .filter((s) => s && s.type === 'local' && s.output_field)
      .map((s) => s.output_field)
      .filter((f) => f !== deliverable),
  );
  const customLabels = {};
  for (const s of outputSteps) {
    const label = typeof s.output_label === 'string' ? s.output_label.trim() : '';
    if (label) customLabels[s.output_field] = label;
  }
  return { deliverable, intermediate, customLabels };
}

async function selectPack(packId) {
  // N179：切走之前，先把当前这张卡的草稿收起来。
  //
  // N114 已经把「浏览列表」从「每按一次方向键就往外发一次提示词」里救出来了，
  // 但浏览仍然会 `replaceChildren()` 重建输入框 ⇒ 用户按 ↑↓ 看一眼有哪几个 Pack，
  // 回来发现自己填的字没了。浏览既不该执行，也不该丢草稿。
  if (selectedPackId && selectedPackId !== packId) {
    packDrafts.set(selectedPackId, readFieldValues());
  }
  selectedPackId = packId;
  markSelectedPack(packId);

  try {
    const result = await chrome.storage.local.get('packs');
    const packs = result.packs || [];
    const pack = packs.find(p => p.metadata?.pack_id === packId);
    // 产出导出要能自证「这是哪个 Pack 跑的」，所以选 Pack 时就把名字留下。
    // 不在导出时现查：那时列表可能已经刷新、Pack 可能已被改名或删掉。
    selectedPackMeta = {
      pack_id: packId,
      pack_name: pack?.metadata?.pack_name || '',
    };
    const firstInputStep = pack?.workflow?.steps?.find(s => Array.isArray(s.input_fields) && s.input_fields.length);
    const fields = firstInputStep?.input_fields || [];
    // N3：必填清单来自 pack 自己声明的 config.required_fields（12 个 pack 的既有惯例）
    selectedRequiredFields = Array.isArray(firstInputStep?.config?.required_fields)
      ? firstInputStep.config.required_fields
      : [];

    // N174：产出面板要「成品优先 + 中间产物靠边」，依据取自 Pack 自己的步骤表：
    //   - 成品 = 最后一个声明了 output_field 的步骤（fusion 通常就是它）
    //   - 中间产物 = `local` 步骤的产出（那是数据搬运，不是 AI 写的东西）
    // 不用「被下游引用」来判定——这个 Pack 里 hook/use_cases 等也被下游引用，
    // 但它们**是用户要的成品零件**，按那条规则会被误藏。
    const profile = computePackOutputProfile(pack);
    selectedDeliverableField = profile.deliverable;
    selectedIntermediateFields = profile.intermediate;
    selectedOutputLabels = profile.customLabels;

    // N2：字段名来自 Pack 作者（IMPORT_PACKS 不做 schema 校验），此前
    // innerHTML 拼接会把它当 HTML/属性解析——伪造输入框骗凭据的注入面。
    // 改走 DOM 构建：文本只走 textContent，属性只走 setAttribute/属性赋值，
    // 字段名永远是纯文本（含 `<` `"` 也只显示为字面量）。
    //
    // N96：label 用中文显示名（`pack-field-labels.js`），placeholder 只放示例值。
    // 修复前两处都写字段 key，等于把 schema 摊给用户。
    packInputFields.replaceChildren();
    fields.forEach((f, index) => {
      const required = selectedRequiredFields.includes(f);
      const { label: displayName, hint, registered } = describeField(f);

      const label = document.createElement('label');
      label.style.cssText = 'display:block;font-size:13px;margin-bottom:6px';

      const inputId = `pack-field-${index}`;
      const nameSpan = document.createElement('span');
      nameSpan.textContent = displayName;
      label.appendChild(nameSpan);

      if (required) {
        const star = document.createElement('span');
        // 必填星号：用 token 而不是裸色值。
        // 原来那个纯红在 --pp-bg 上只有 **2.90:1** —— 深底上的它既不合色板也不达标；
        // --pp-danger-text 是同一语义的既定色（7.52:1），而且它本来就在 theme.css 里。
        star.style.color = 'var(--pp-danger-text)';
        star.textContent = ' *';
        star.setAttribute('aria-hidden', 'true');
        label.appendChild(star);
      }

      if (!registered) {
        // 不假装认识它：标出来，作者才知道该往 pack-field-labels.js 补一条
        const flag = document.createElement('span');
        flag.className = 'field-unregistered';
        flag.textContent = ' · 未登记字段';
        label.appendChild(flag);
      }

      // N277（P3①）：Pack 输入字段用 textarea，长提示词的换行原样保留。
      // 此前是 <input type="text">：HTML 规范会把它 value 里的换行压成空格，
      // 真机实测 1908 字符 / 92 行的负载里 [思考过程]/[对话] 的代码框分行
      // 在送达 AI 之前就丢了。textarea 的 .value 原样保留 \n。
      // 读取侧（readFieldValues / runPackBtn）一律按 [data-field] 取值，
      // 不依赖标签名，所以这次升级不动其它代码路径。
      const input = document.createElement('textarea');
      input.className = 'form-textarea';
      input.rows = 3;
      input.id = inputId;
      input.setAttribute('data-field', f);
      if (required) {
        input.setAttribute('data-required', '1');
        input.setAttribute('aria-required', 'true');
      }
      if (hint) input.placeholder = hint;
      // label 与 input 关联：点文字能聚焦，读屏也能念出字段名
      label.setAttribute('for', inputId);
      label.appendChild(input);
      packInputFields.appendChild(label);
    });
    // N114：**选中永远只做选中**，绝不在这里执行。
    //
    // 此前这里写的是 `packInputPanel.hidden = fields.length === 0` +
    // `if (fields.length === 0) await executePack(packId, {})` —— 本意是
    // 「无输入字段的 Pack 点一下就跑到」，代价是「选中＝执行」。
    // 2026-11-03 起这条一直存在；N111 把 Pack 项改成原生 radio 之后，
    // 方向键遍历也走 change → selectPack，于是「按方向键浏览列表」变成
    // 「每按一次就往外发一次提示词」（实测按一次 ↑ 新增 1 次 EXECUTE_PACK，
    // 错误信息证明真的发到了标签页）。浏览不该有副作用。
    //
    // 现在：无字段也显示面板，用一行说明替代字段区，运行仍由用户显式点。
    packInputPanel.hidden = false;
    if (fields.length === 0) {
      // 字段区已被 replaceChildren() 清空，这里只补一行说明
      const hint = document.createElement('p');
      hint.className = 'pack-desc pack-no-input';
      hint.textContent = '该 Pack 无需输入，确认后点「运行 Pack」。';
      packInputFields.appendChild(hint);
    }
    // N179：把这张卡上次的草稿填回去（切走时存过才有）。
    // 复用刷新用的同一个回填函数 —— 两处语义完全一样：「按 key 填回，字段没了就跳过」。
    const draft = packDrafts.get(packId);
    if (draft && fields.length) restoreRefreshValues(draft);
    updateStatus(
      fields.length ? `已选 ${packId}，填写输入后运行` : `已选 ${packId}，可直接运行`,
    );
  } catch (error) {
    updateStatus('选择 Pack 失败');
    console.error('Select pack error:', error);
  }
}

// 事件监听
refreshBtn.addEventListener('click', loadPacks);
packSearchInput?.addEventListener('input', applyPackFilter);

// 打开 Pack 编辑器（管理 / 导入 / 导出 的入口）
//
// 此前 popup 里**没有任何**导入入口：列表为空时只显示「请先导入 Pack」，
// 但用户既没有输入框、也没有可点的按钮能去导入 ⇒ 卡在第一步。
// 导入界面在 Pack 编辑器页里，产物是扁平布局，路径是 pack-editor.html
//
// P0-2：带 `?from=popup` 告诉编辑器「你是从弹窗来的」。弹窗点完就关了，
// 没有可返回的页面，所以编辑器的按钮会显示「完成」并关闭标签页，
// 而不是莫名其妙把用户送到设置页。
// P0-3：走 openOrFocus —— 已有编辑器 tab 就聚焦，不再复制出第二个。
openEditorBtn?.addEventListener('click', async () => {
  const target = 'pack-editor.html?from=popup';
  try {
    if (globalThis.PageNav) {
      await globalThis.PageNav.openOrFocus(target);
      return;
    }
    await chrome.tabs.create({ url: chrome.runtime.getURL(target) });
  } catch (error) {
    updateStatus('打开编辑器失败');
    console.error('Open pack editor error:', error);
  }
});

// P0-1：设置页入口。
//
// 用 `openOptionsPage()` 而不是手写 `tabs.create(getURL('settings.html'))`：
// 前者是 manifest `options_ui.page` 的标准入口，浏览器自己知道该开在哪个
// 窗口/该聚焦哪个已有标签；后者是绕过系统行为的硬编码（一旦改 options_ui
// 的路径，这里就悄悄指向一个不存在的页面）。
openSettingsBtn?.addEventListener('click', async () => {
  try {
    if (typeof chrome.runtime.openOptionsPage === 'function') {
      await chrome.runtime.openOptionsPage();
      return;
    }
    // 极老的内核没有这个 API，退回显式打开（路径仍从 manifest 语义出发）。
    await globalThis.PageNav?.openOrFocus('settings.html');
  } catch (error) {
    updateStatus('打开设置失败');
    console.error('Open options page error:', error);
  }
});

// N111：键盘路径只监听 change —— 鼠标点 label、Space 勾选、↑↓ 换项，
// 最终都汇成 change，不必再各写一条键盘等价物（N94 那版补了 Enter/Space，漏了方向键）。
packList.addEventListener('change', (e) => {
  const radio = e.target.closest('.pack-radio');
  if (!radio) return;
  selectPack(radio.value);
});

// 兜底：点卡片上**不是 label 覆盖到**的地方（li 的 margin/边框内缘等），
// 浏览器不会替我们激活 radio。这里补一次，行为与旧版「整卡可点」一致。
//
// 只在 radio 还没勾上时才动手：浏览器原生激活时 radio 已 checked，
// 这里就跳过，避免同一次点击既走 change 又走这条，重复渲染输入面板。
packList.addEventListener('click', (e) => {
  const item = e.target.closest('.pack-item');
  if (!item || !item.dataset.id) return;
  const radio = item.querySelector('.pack-radio');
  if (!radio || radio.checked) return;
  radio.checked = true; // 程序化赋值不会触发 change，所以这里显式选一次
  selectPack(radio.value);
});

/** 把选中态同步到 DOM：一个 .selected，其余清掉。 */
function markSelectedPack(packId) {
  for (const item of packList.querySelectorAll('.pack-item')) {
    const on = item.dataset.id === packId;
    item.classList.toggle('selected', on);
    // 视觉的 .selected 与原生 radio 的 checked 必须一致：
    // 两者分叉就会出现「看起来选中了，但收音机在别处」——AT 与视觉各说各话。
    const radio = item.querySelector('.pack-radio');
    if (radio) radio.checked = on;
  }
}

cancelPackBtn?.addEventListener('click', requestCancelPack);

runPackBtn?.addEventListener('click', async () => {
  if (!selectedPackId) return;
  const input = {};
  // 按 [data-field] 而非 input[data-field]：字段控件已升级为 textarea
  // （N277/P3①），按标签名取会漏掉全部字段，必填校验把每个字段当空。
  packInputFields.querySelectorAll('[data-field]').forEach(el => {
    input[el.dataset.field] = el.value;
  });
  // N3：必填留空不放行——空串出城会拼出「主题：。」这类残句提示词，
  // pack 还报 completed（不报错的失败，最坏的一类）。
  const missing = selectedRequiredFields.filter(f => !String(input[f] ?? '').trim());
  if (missing.length) {
    updateStatus(`请填写必填输入：${missing.join('、')}`, 'warn');
    return;
  }
  await executePack(selectedPackId, input);
});

// --- 执行产出展示（N13） ---
const packOutputPanel = document.getElementById('pack-output-panel');
const packOutputFields = document.getElementById('pack-output-fields');
const exportOutputBtn = document.getElementById('export-output-btn');
const outputRestoreNote = document.getElementById('output-restore-note');
let lastOutputs = null;
/** @type {{pack_id: string, pack_name: string, executed_at: string, step_count: number|null}|null} */
let lastOutputMeta = null;

/**
 * 清空产出面板（新一次执行前必须清掉旧产出，否则上一轮的会冒充本轮）
 */
function clearOutputs() {
  lastOutputs = null;
  lastOutputMeta = null;
  if (packOutputPanel) packOutputPanel.hidden = true;
  if (packOutputFields) packOutputFields.textContent = '';
  if (outputRestoreNote) {
    outputRestoreNote.hidden = true;
    outputRestoreNote.textContent = '';
  }
  if (exportOutputBtn) exportOutputBtn.hidden = false;
}

/**
 * 产出字段的显示名（N174）。
 *
 * 没登记就照旧显示原 key 并标「未登记字段」——与输入侧同一做法：
 * 静默音译比露 key 更容易误导 Pack 作者。
 *
 * @param {string} key
 * @returns {{label: string, registered: boolean}}
 */
function describeOutputField(key) {
  // 自定义优先：Pack 作者在步骤上声明的 output_label 比内置表更贴近这个 Pack。
  const custom = selectedOutputLabels[key];
  if (custom) return { label: custom, registered: true };
  const table = globalThis.PACK_OUTPUT_LABELS || {};
  const hit = table[key];
  return hit ? { label: hit.label, registered: true } : { label: key, registered: false };
}

/**
 * 造一个产出块（summary + 全文 + 复制）。
 * @param {string} key
 * @param {string} text
 * @param {boolean} open 是否默认展开
 * @returns {HTMLDetailsElement}
 */
function buildOutputItem(key, text, open) {
  const details = document.createElement('details');
  details.className = 'output-item';
  // data-field 仍然是**原 key**：导出 JSON 与「复制这个字段」都靠它，
  // 显示名只影响 summary 里那行字。
  details.dataset.field = key;
  details.open = open;

  const { label, registered } = describeOutputField(key);
  const summary = document.createElement('summary');
  summary.textContent = registered
    ? `${label}（${text.length} 字）`
    : `${label}（${text.length} 字） · 未登记字段`;

  const body = document.createElement('div');
  body.className = 'output-text';
  body.dataset.testid = 'output-text';
  body.textContent = text;

  const copyBtn = document.createElement('button');
  copyBtn.className = 'btn-copy';
  copyBtn.dataset.copyField = key;
  copyBtn.textContent = '复制';

  details.append(summary, body, copyBtn);
  return details;
}

/**
 * 渲染执行产出。
 *
 * 每个 output 字段一个折叠块：字段名 + 长度 + 全文 + 复制按钮；
 * 对象值按 JSON 展开。模型文本**只走 textContent**——产出是不可信内容，
 * 走 innerHTML 就是给 popup 开注入面（台账 N2 同类）。
 *
 * ## N174：三条一起才成立
 *
 * 2026-11-25 真机走查（400×600）拍到的成功画面是八行英文 key、全部折叠、
 * 成品 `final_content（892 字）` 排最后、第一行还是用户自己刚敲的 `topic_info`。
 * 那一天用户最想要东西，屏幕给的是一张 schema 目录。所以：
 *
 * 1. **成品优先**：`selectedDeliverableField`（= Pack 最后一个产出字段）排第一；
 * 2. **默认展开成品**：打开产出面板就能读到正文，不用先点一次；
 * 3. **中间产物收进一处**：由 `local` 步骤产出的字段（`topic_info` 这类
 *    输入回显）不是 AI 产物，塞进一个默认收起的「中间产物」块里，不占主列表。
 *
 * 排序依据全部来自 Pack 自己的 `workflow.steps`，不猜。
 *
 * @param {object} outputs EXECUTE_PACK 回执的 result.output
 * @returns {number} 渲染出的字段数（0 = 没有产出可展示）
 */
function renderOutputs(outputs) {
  if (!packOutputPanel || !packOutputFields) return 0;
  const entries = Object.entries(outputs || {}).filter(([, v]) => v != null && v !== '');
  packOutputFields.textContent = '';

  const deliverable = selectedDeliverableField;
  const intermediate = selectedIntermediateFields;
  const toText = (v) => (typeof v === 'string' ? v : JSON.stringify(v, null, 2));

  const main = [];
  const mid = [];
  for (const [key, value] of entries) {
    (intermediate.has(key) ? mid : main).push([key, value]);
  }
  // 成品提到第一位；其余保持回执里的原顺序（stable sort）
  main.sort((a, b) => Number(b[0] === deliverable) - Number(a[0] === deliverable));

  for (const [key, value] of main) {
    packOutputFields.appendChild(buildOutputItem(key, toText(value), key === deliverable));
  }

  if (mid.length) {
    const box = document.createElement('details');
    box.className = 'output-item output-intermediate';
    box.dataset.testid = 'output-intermediate';
    const head = document.createElement('summary');
    head.textContent = `中间产物（${mid.length} 项，点开查看）`;
    box.appendChild(head);
    for (const [key, value] of mid) {
      box.appendChild(buildOutputItem(key, toText(value), false));
    }
    packOutputFields.appendChild(box);
  }

  lastOutputs = entries.length ? { ...outputs } : null;
  packOutputPanel.hidden = entries.length === 0;
  if (exportOutputBtn) exportOutputBtn.hidden = entries.length === 0;
  return entries.length;
}

/** 把 ISO 时间格成 `12-21 09:30`（弹窗提示行用，本地时区）。 */
function formatHistoryTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * 弹窗打开时恢复**最近一次**执行结果（报告 §4.2 #4）。
 *
 * 背景：popup 一关 `lastOutputs` 就没了，用户只能去「设置 → 执行历史」翻；
 * 而那次记录其实早在后台 `recordRun()` 写进 `chrome.storage.local["runHistory"]`
 * 了 —— 恢复缺的不是数据，是 popup 没去读它。
 *
 * 这里只恢复历史里**最新一条**（不是把整个历史搬进弹窗），并明确标出：
 *   - 这是恢复的上次结果 + 哪个 Pack + 时间；
 *   - 执行历史最多保留 20 条、完整历史入口在设置页；
 *   - 上次产出超过单条上限被截断时，不假装还有正文。
 *
 * 不写状态栏：打开 popup 的状态仍是「就绪」，只在产出面板里给来源提示，
 * 避免把「恢复」误当成一次新执行。
 *
 * @returns {Promise<number>} 恢复出的产出字段数（0 = 没有可恢复内容）
 */
async function restoreLastRun() {
  if (!packOutputPanel || !packOutputFields) return 0;
  let res;
  try {
    res = await chrome.storage.local.get('runHistory');
  } catch {
    updateExportLastResultButton(false);
    return 0;
  }
  const history = Array.isArray(res?.runHistory) ? res.runHistory : [];
  const record = history.find((r) => r && typeof r === 'object');
  // 有执行记录 ⇒ 头部「导出上次结果」可用（问题二：弹窗关掉后仍能导出，
  // 这里保证的是「重新打开弹窗」这条路上也是一键）。
  updateExportLastResultButton(!!record);
  if (!record) return 0;

  const outputs =
    record.outputs && typeof record.outputs === 'object' && !Array.isArray(record.outputs)
      ? record.outputs
      : null;
  const entryCount = outputs
    ? Object.entries(outputs).filter(([, v]) => v != null && v !== '').length
    : 0;

  let packName = record.pack_name || '';
  if (record.pack_id) {
    try {
      const packsRes = await chrome.storage.local.get('packs');
      const pack = (Array.isArray(packsRes?.packs) ? packsRes.packs : []).find(
        (p) => p?.metadata?.pack_id === record.pack_id,
      );
      if (pack) {
        const profile = computePackOutputProfile(pack);
        selectedDeliverableField = profile.deliverable;
        selectedIntermediateFields = profile.intermediate;
        selectedOutputLabels = profile.customLabels;
        if (!packName) packName = pack.metadata?.pack_name || '';
      } else {
        selectedDeliverableField = null;
        selectedIntermediateFields = new Set();
        selectedOutputLabels = {};
      }
    } catch {
      selectedDeliverableField = null;
      selectedIntermediateFields = new Set();
      selectedOutputLabels = {};
    }
  }
  if (!packName) packName = record.pack_id || '未知 Pack';

  const at = formatHistoryTime(record.finished_at || record.started_at || '');
  const statusPart = record.status === 'failed' ? ' · 失败' : '';
  const head = `已恢复上次执行结果（${packName}${at ? ` · ${at}` : ''}${statusPart}）`;
  const capTip = '执行历史最多保留 20 条；全部历史见「设置 → 执行历史」';

  if (entryCount > 0) {
    renderOutputs(outputs);
    lastOutputMeta = {
      pack_id: record.pack_id || '',
      pack_name: record.pack_name || packName,
      executed_at: record.finished_at || record.started_at || '',
      step_count: Number.isInteger(record.step_count) ? record.step_count : null,
    };
    const bits = [head];
    if (record.outputs_truncated) {
      bits.push(`上次产出超过单条上限，未保存完整正文（${record.outputs_bytes || 0} 字节）`);
    }
    bits.push(capTip);
    if (outputRestoreNote) {
      outputRestoreNote.textContent = bits.join('；');
      outputRestoreNote.hidden = false;
    }
    return entryCount;
  }

  if (record.outputs_truncated) {
    packOutputFields.textContent = '';
    lastOutputs = null;
    lastOutputMeta = null;
    packOutputPanel.hidden = false;
    if (exportOutputBtn) exportOutputBtn.hidden = true;
    if (outputRestoreNote) {
      outputRestoreNote.textContent =
        `${head}；上次产出超过单条上限，历史里没有保存正文（${record.outputs_bytes || 0} 字节）；${capTip}`;
      outputRestoreNote.hidden = false;
    }
  }
  return 0;
}

/**
 * 产出字段的完整文本（字符串原样；对象序列化）
 * @param {string} key
 * @returns {string}
 */
function outputFieldText(key) {
  const value = lastOutputs?.[key];
  if (value == null) return '';
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

/**
 * 复制单个产出字段全文
 * @param {string} key
 */
function copyOutputField(key) {
  const text = outputFieldText(key);
  if (!text) return;
  const done = () => updateStatus(`已复制 ${key}`);
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
  } else {
    fallbackCopy(text, done);
  }
}

/**
 * 剪贴板 API 不可用时的兜底（execCommand 已废弃，但老内核里仍管用）
 * @param {string} text
 * @param {() => void} done
 */
function fallbackCopy(text, done) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand('copy');
    done();
  } catch (error) {
    updateStatus('复制失败，请手动选择文本');
    console.warn('Copy fallback failed:', error);
  }
  ta.remove();
}

/** 把 ISO 时间变成 `20261124-1715`（文件名用，本地时区）。 */
function stampForFilename(iso) {
  const d = iso ? new Date(iso) : new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}` +
    `-${pad(d.getHours())}${pad(d.getMinutes())}`
  );
}

/**
 * 导出全部产出为 JSON 文件。
 *
 * ## 修复前：文件不可追溯
 *
 * 导出的是裸产出对象，文件名是 `pack-output-<毫秒时间戳>.json`：
 *
 *   { "ai_reply": "...", "extra_note": "..." }
 *
 * 走查 T8 实测的问题不是「少了元信息」这么抽象——是用户第二天打开这个文件，
 * 认不出它属于哪个 Pack、什么时候跑的、跑了几步。文件名里的毫秒数既不是时间
 * （人读不了），也不含 Pack 名。想追溯只能翻扩展 storage，而那时可能已经换过 Pack。
 *
 * ## 现在：产出字段留在顶层（老用法不破），追加 `_meta`
 *
 * 保持顶层形状是刻意的：仓库里的既有测试与用户脚本都把导出文件当
 * 「字段 → 文本」的平表读。改成 `{ _meta, outputs }` 会把这类读法全部打断，
 * 而收益只是好看一点。
 *
 * 万一某个 Pack 的产出字段恰好叫 `_meta`，就退让到 `__meta__` ——
 * 宁可元信息换个键名，也不能把一个真实产出字段盖掉。
 */
function exportOutputs() {
  if (!lastOutputs) return;

  const meta = {
    schema_version: 1,
    source: 'prompt-pack-extension',
    pack_id: lastOutputMeta?.pack_id || '',
    pack_name: lastOutputMeta?.pack_name || '',
    executed_at: lastOutputMeta?.executed_at || '',
    step_count: lastOutputMeta?.step_count ?? null,
    exported_at: new Date().toISOString(),
  };
  const metaKey = Object.prototype.hasOwnProperty.call(lastOutputs, '_meta') ? '__meta__' : '_meta';
  const payload = { ...lastOutputs, [metaKey]: meta };

  const json = JSON.stringify(payload, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  // 文件名也带出生证：pack id + 本地时间。下载目录里一眼能对上，
  // 不必打开文件才知道是哪个 Pack。
  const safeId = String(meta.pack_id || 'pack').replace(/[^\w.-]+/g, '-');
  a.download = `pack-output-${safeId}-${stampForFilename(meta.executed_at)}.json`;
  a.click();
  URL.revokeObjectURL(url);
  updateStatus('已导出 JSON');
}

packOutputFields?.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-copy-field]');
  if (!btn) return;
  copyOutputField(btn.dataset.copyField);
});

exportOutputBtn?.addEventListener('click', exportOutputs);

// ─────────────────────────────────────────────────────────────────────
// 首次使用体验（2026-12-22，外部试用者的两条反馈）
//
// ## 问题一：「请先打开一个受支持的 AI 站点」是**常驻**的
//
// 这一行此前是 popup.html 里的一段**静态**文案，没有任何 JS 改过它：
// 于是用户已经在 Duck.ai 上、Pack 也跑成功了，弹窗里那行仍然写着
// 「请先打开一个受支持的 AI 站点」。外部试用者的原话是「容易误以为报错」。
//
// 根因不是颜色（它是灰的 `--pp-text-dim`，不是红色的报错色），
// 而是三件事叠在一起：
//   1. 它是**祈使句**（「请先…」）—— 读起来像一条没满足的前置条件；
//   2. 它**永远不变** —— 站点对不对它都不改；
//   3. 它就**压在「运行 Pack」按钮上面** —— 成功之后它还在原地。
//
// ⇒ 改成**状态化**：判一次当前标签页，三种状态三种说法三种颜色。
//   ready   （当前标签页就是受支持站点）→ 绿色 ✓「已经就绪，提示词会发到这里」
//   missing （当前标签页不是）           → 琥珀色 💡「提示：……请先切到那个页面」
//   unknown （判断不出来）               → 保持原静态文案，灰色，中性
//
// 「判断不出来」必须单列：拿不到地址时若说成「当前页面不是受支持的站点」，
// 那是在**编造**一个用户能验证的结论 —— 而这正是本条修复要消灭的东西。
//
// ## 问题二：弹窗一关，导出入口就没了
//
// 外部试用者的原话：「导出入口要赶在关弹窗前点，弹窗一关就得去设置页的执行历史里找」。
// ⇒ 头部加一个**常驻**的「导出上次结果」按钮，点了走后台导出**最近一次**执行，
//    **不需要重跑 Pack**；另外扩展图标的右键菜单里也有一份（后台已实现）。
//
// ## 为什么静态文案一个字没改
//
// `scripts/check-delivery-consistency.mjs` 断言 `#pack-run-hint` 的文案在
// 源码 `public/`、构建产物 `dist/`、交付包三处**逐字一致**。本轮不重建交付包，
// ⇒ 静态文案保持原样（它同时是「判断不出来」时的兜底），
//    三种状态的话术全部在**运行时**换上去。
// ─────────────────────────────────────────────────────────────────────

/** Pack 输入面板里那行说明（问题一）。 */
const packRunHint = document.getElementById('pack-run-hint');
/** 头部常驻的「导出上次结果」（问题二）。 */
const exportLastResultBtn = document.getElementById('export-last-result-btn');

/**
 * 那行说明的三种状态。
 *
 * `dataset.state` 与文案由**同一个函数**投影，避免「dataset 说就绪、文案说请先打开」
 * 这种两个真相（与 `ui-state.js` 的首个状态契约同一条纪律）。
 */
const RunHintState = Object.freeze({
  READY: 'ready',
  MISSING: 'missing',
  UNKNOWN: 'unknown',
});

/**
 * 设置那行说明的样式状态（文案由调用方给）。
 * @param {string} state - RunHintState 之一
 */
function setRunHintState(state) {
  if (!packRunHint) return;
  packRunHint.dataset.state = state;
}

/**
 * 「判断不出来」：**不动**静态文案。
 *
 * 静态文案里那句「AI 步骤会把提示词发到当前标签页：请先打开一个受支持的 AI 站点…」
 * 是 N166 真机走查补上的有用信息（N205/N166 契约测试守的就是它）。
 * 判断不出来时它仍然是**正确**的说明，只是语气偏祈使 —— 那也比编一个
 * 「当前页面不是受支持的站点」强。
 */
function setRunHintUnknown() {
  setRunHintState(RunHintState.UNKNOWN);
}

/**
 * 「当前标签页就是受支持的 AI 站点」：换成一句**就绪**说明。
 *
 * 站点名来自后台的适配器注册表，是**外部内容** ⇒ 一律用 textContent 写，
 * 不拼 innerHTML（同设置页渲染历史的判据）。
 *
 * @param {string} siteName - 站点显示名（如 "Duck.ai"）
 */
function setRunHintReady(siteName) {
  if (!packRunHint) return;
  const frag = document.createDocumentFragment();
  frag.append(document.createTextNode('✅ 当前标签页：'));
  const b = document.createElement('b');
  b.textContent = siteName || '当前页面';
  frag.append(b, document.createTextNode(' · 运行 Pack 会把提示词发到这里。'));
  packRunHint.replaceChildren(frag);
  setRunHintState(RunHintState.READY);
}

/**
 * 「当前标签页不是受支持的 AI 站点」：明确写成**提示**，不是报错。
 *
 * 颜色用琥珀（warn）而不是红的报错色；文案以「💡 提示：」开头，
 * 保留 N166 那句「AI 步骤会把提示词发到当前标签页」（仍是有用信息）。
 */
function setRunHintMissing() {
  if (!packRunHint) return;
  const frag = document.createDocumentFragment();
  frag.append(document.createTextNode('💡 提示：AI 步骤会把提示词发到'));
  const b = document.createElement('b');
  b.textContent = '当前标签页';
  frag.append(
    b,
    document.createTextNode(
      '。当前标签页不是受支持的 AI 站点（如腾讯元宝 / 智谱清言 / 文心一言 / DeepSeek / Duck.ai 等），请先切到那个页面再运行。',
    ),
  );
  packRunHint.replaceChildren(frag);
  setRunHintState(RunHintState.MISSING);
}

/**
 * 判一次当前标签页，把那行说明换成对应状态的说法。
 *
 * ## 判据在后台
 *
 * 「哪些域名算受支持站点」的唯一事实源是 Service Worker 的适配器注册表。
 * 弹窗是经典脚本、import 不了 ⇒ 问后台（`RESOLVE_TAB_SITE`）。
 *
 * ## URL 从哪儿来
 *
 * 弹窗自己取（`chrome.tabs.query`）：用户点图标打开弹窗这个动作就是
 * `activeTab` 的授权时机，此时弹窗能读到**任何**站点的当前标签页地址。
 * 后台自己查则拿不到没有 host 权限的站点地址（`tab.url` 会是 undefined）。
 * ⇒ 弹窗取到就带上，取不到才让后台自己试。
 *
 * @returns {Promise<void>}
 */
async function refreshRunHintState() {
  if (!packRunHint) return;
  let url = '';
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    url = tabs?.[0]?.url || '';
  } catch {
    url = '';
  }

  let res;
  try {
    res = await chrome.runtime.sendMessage({ type: 'RESOLVE_TAB_SITE', url });
  } catch {
    setRunHintUnknown();
    return;
  }

  const site = res?.site;
  if (!site || !site.hostname) {
    // 判断不出来 ⇒ 保持静态文案，不编结论。
    setRunHintUnknown();
    return;
  }
  if (site.supported) {
    setRunHintReady(site.platformName || site.platformId);
  } else {
    setRunHintMissing();
  }
}

/**
 * 导出**最近一次**执行（不重跑 Pack）。
 *
 * 走后台的 `EXPORT_LAST_RESULT`：与扩展图标右键菜单是同一条路径、同一种文件格式。
 * 后台没有 DOM，下载由它自己做（Service Worker 里没有 `<a download>` 可点）。
 */
async function exportLastResult() {
  if (!exportLastResultBtn) return;
  const original = exportLastResultBtn.textContent;
  exportLastResultBtn.disabled = true;
  try {
    const res = await chrome.runtime.sendMessage({ type: 'EXPORT_LAST_RESULT' });
    if (res?.success) {
      updateStatus(`已导出 ${res.filename || 'JSON'}`);
    } else {
      updateStatus(res?.error || '导出失败', 'warn');
    }
  } catch (error) {
    updateStatus(`导出失败：${error?.message || error}`, 'error');
  } finally {
    exportLastResultBtn.disabled = false;
    exportLastResultBtn.textContent = original;
  }
}

/**
 * 头部「导出上次结果」按钮的可用态。
 *
 * 没有执行记录时禁用，并说清为什么（禁用按钮的 `title` 键盘用户看不到，
 * 所以文案也放在按钮下方那行说明里）。
 *
 * @param {boolean} hasRun - 是否存在可导出的执行记录
 */
function updateExportLastResultButton(hasRun) {
  if (!exportLastResultBtn) return;
  exportLastResultBtn.disabled = !hasRun;
  exportLastResultBtn.title = hasRun
    ? '导出最近一次执行的产出 JSON（不需要重新运行 Pack）'
    : '还没有执行记录，先运行一次 Pack 才有可导出的产出';
}

exportLastResultBtn?.addEventListener('click', exportLastResult);

// --- Studio 产物生成 ---
const studioAudioCb = document.getElementById('studio-audio');
const studioVideoCb = document.getElementById('studio-video');
const studioSlidesCb = document.getElementById('studio-slides');
// N212：7 种类型全给入口。此前只声明 3 个，后端虽支持 7 种，
// 另外 4 种从 UI 根本没有可达路径（getSelectedStudioTypes 读不到）。
const studioInfographicCb = document.getElementById('studio-infographic');
const studioMindmapCb = document.getElementById('studio-mindmap');
const studioFlashcardsCb = document.getElementById('studio-flashcards');
const studioBriefingCb = document.getElementById('studio-briefing');
const generateStudioBtn = document.getElementById('generate-studio-btn');
const studioStatusEl = document.getElementById('studio-status');

/**
 * 当前标签页里的 NotebookLM 笔记本 id（由 `resolveNotebookContext()` 赋值）。
 *
 * N205：这个变量此前是 `let currentNotebookId = null;` 加一句注释就结束了 ——
 * **全仓库没有任何地方给它赋值**，于是请求永远带 `notebookId: null`，后端必回 422。
 * 现在它的唯一写入口是 `resolveNotebookContext()`，取值来源是当前标签页地址。
 *
 * @type {string|null}
 */
let currentNotebookId = null;

/**
 * 把解析结论显示在面板上（`#studio-notebook-hint`）。
 *
 * 为什么要显示：只看生成按钮可不可点，用户无法判断「为什么点下去没产物」。
 * 这句话把「当前认的是哪个笔记本 / 认不出来是因为什么」摆在按按钮之前，
 * 而不是等失败之后再猜。
 *
 * @param {{id: string|null, reason: string|null}} verdict
 */
function renderNotebookHint(verdict) {
  const el = document.getElementById('studio-notebook-hint');
  if (!el) return;
  // 只写文本。id 来自 URL（外部输入），不拼 HTML。
  el.textContent = NotebookContext.describeNotebookContext(verdict);
}

/**
 * 读当前标签页并解析出笔记本 id。
 *
 * 为什么每次生成前都重新解析，而不是打开 popup 时算一次就存着：
 * popup 是「点图标才出现」的浮层，用户完全可能在打开它之前刚切过标签页；
 * 一次 `tabs.query` 很便宜，而**用错的笔记本生成产物**是不可撤销的。
 *
 * 读不到 URL 不算异常：`activeTab` 只在「用户点了图标」这个时机授权，
 * 拿不到时返回 `undefined`。此时 `NotebookContext` 会给出可读的原因。
 *
 * @returns {Promise<{id: string|null, code: string, reason: string|null}>}
 */
async function resolveNotebookContext() {
  let tab = null;
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    tab = tabs?.[0] ?? null;
  } catch (error) {
    // 拿不到标签页就当作「没有 URL」，原因由 parseNotebookUrl 统一给出。
    console.warn('Get active tab for notebook context failed:', error);
  }

  const verdict = NotebookContext.parseNotebookUrl(tab?.url);
  currentNotebookId = verdict.id;
  renderNotebookHint(verdict);
  return verdict;
}

/**
 * 获取选中的 Studio 产物类型
 * @returns {string[]}
 */
function getSelectedStudioTypes() {
  const types = [];
  if (studioAudioCb.checked) types.push('audio');
  if (studioVideoCb.checked) types.push('video');
  if (studioSlidesCb.checked) types.push('slides');
  // N212：这四种此前在 UI 上没有 checkbox，所以永远选不中。
  if (studioInfographicCb.checked) types.push('infographic');
  if (studioMindmapCb.checked) types.push('mindmap');
  if (studioFlashcardsCb.checked) types.push('flashcards');
  if (studioBriefingCb.checked) types.push('briefing');
  return types;
}

/**
 * 更新生成按钮状态
 */
function updateGenerateBtnState() {
  const none = getSelectedStudioTypes().length === 0;
  const reason = none ? '请先勾选至少一种产物类型' : '';
  generateStudioBtn.disabled = Boolean(reason);
  // N118：鼠标用户 hover 得到原因；N120：同一句话也要给键盘/读屏用户看见
  generateStudioBtn.title = reason;
  setActionHint(studioHint, reason);
}

/**
 * 往 Studio 状态区放一条纯文本状态行（N20：一律不走 innerHTML）。
 * @param {string} text
 * @param {string} [cls] - artifact-item 的附加样式类（success/error）
 */
function setStudioStatusMessage(text, cls) {
  studioStatusEl.textContent = '';
  const item = document.createElement('div');
  item.className = cls ? `artifact-item ${cls}` : 'artifact-item';
  item.textContent = text;
  studioStatusEl.appendChild(item);
}

/**
 * 渲染 Studio 产物回执。
 *
 * N20：artifacts 是 GENERATE_STUDIO_ARTIFACTS 的后端回执，字段
 * （content_type/mode/download_url/error）**不许当 HTML 解析**——DOM 构建 + 文本节点。
 * `download_url` 仅放行 ^https?:// 白名单，`javascript:` 等伪协议不进 href。
 *
 * ## 三态，不是两态（N205）
 *
 * 此前只有 `success ? '✓' : '✗'` 两种。问题是 mock 那条路返回了
 * `success: true` —— 于是「什么都没生成」被渲染成绿色对勾，还带一个
 * 永远点不动的下载链接（相对路径过不了 `^https?://` 白名单）。
 *
 * 现在按**产物是否真的可用**分三档：
 *   - `success` 且链接合法 → 绿 ✓「下载」可点
 *   - `simulated`（桥接层明说这次是模拟）→ **黄 !**，不是失败，但必须被看见
 *   - 其余 → 红 ✗，并**把 `error` 写出来**（此前只显示 content_type，失败原因整个丢掉，
 *     用户只知道「✗ audio」却不知道为什么）
 *
 * ## 为什么链接仍然只认 `^https?://`
 *
 * 这条不能放松。`download_url` 来自后端回执，若不限协议，`javascript:` 会直接进 href
 * （N20 就是这么来的）。mock 那种相对路径本来就不可用，正确的修法是
 * **不给这个字段**（见 bridge），而不是放宽白名单。
 *
 * @param {Array<object>} artifacts
 */
function displayStudioStatus(artifacts) {
  studioStatusEl.textContent = '';
  for (const a of Array.isArray(artifacts) ? artifacts : []) {
    /*
     * 链接的判据只看「是不是一个能点的绝对 http(s) 地址」，**不再要求 success**。
     *
     * 因为 mode:'pending' 这一档是真实存在的：产物已经在 NotebookLM 那边提交成功、
     * 正在生成，只是还没好。此时下载链接是有效的（后端在点开时才去拉文件，
     * 到那会儿通常已经完成）。把链接藏起来等于把「已经花掉的这次生成」藏起来。
     *
     * 相对路径仍然一律不给 —— 在扩展页面里它会被解析成 chrome-extension://，
     * 点了必然失败，不如不渲染（N205-B4 钉的就是这条）。
     */
    const hasDownload =
      a && typeof a.download_url === 'string' && /^https?:\/\//i.test(a.download_url);

    const isPending = Boolean(a) && a.mode === 'pending';
    // pending 不是失败：生成在进行中。用 warn 而不是 error， цвета与图标才不会说「坏了」。
    const kind = a && a.success === true ? 'success' : (isPending || (a && a.simulated)) ? 'warn' : 'error';
    const icon = kind === 'success' ? '✓' : kind === 'warn' ? '!' : '✗';
    const mode = a && a.mode ? ` [${a.mode}]` : '';

    const item = document.createElement('div');
    item.className = `artifact-item ${kind}`;
    item.appendChild(document.createTextNode(`${icon} ${a?.content_type ?? '?'}${mode}`));

    // 失败/模拟/进行中都要说清原因。只给一个叉号等于让用户自己猜。
    const detail = kind === 'success' ? '' : String(a?.error || '').trim();
    if (detail) {
      item.appendChild(document.createTextNode(` — ${detail}`));
    }

    if (hasDownload) {
      item.appendChild(document.createTextNode(' '));
      const link = document.createElement('a');
      link.href = a.download_url;
      link.target = '_blank';
      link.rel = 'noopener';
      // 下载链接：--pp-link 就是为这个场景定义的 token（6.4:1），
      // 此前写的是另一支浅蓝近色，等于在色板外又开了一个颜色源。
      link.style.color = 'var(--pp-link)';
      // 还没生成完时，链接文案要说清「点了可能会等」，
      // 否则用户点开看到一个 425 会以为坏了。
      link.textContent = a.success === true ? '下载' : '生成完成后可下载';
      item.appendChild(link);
    }
    studioStatusEl.appendChild(item);
  }
}

/**
 * 生成 Studio 产物
 */
async function generateStudioArtifacts() {
  const selectedTypes = getSelectedStudioTypes();
  if (selectedTypes.length === 0) return;

  /*
   * 没有 notebook id 就**不发请求**（N205）。
   *
   * 此前会照发：`notebookId: null` → 后端 422 → 桥接层 catch 吞掉 → 回落 mock
   * → UI 显示绿色 `✓ audio [mock]`。用户以为生成成功，实际零产物、零下载链接。
   *
   * 现在先解析一次当前标签页（见 resolveNotebookContext），拿不到就停住并说清原因。
   * 为什么不在 `updateGenerateBtnState` 里把按钮直接禁掉：那样用户只能看到一个
   * 灰按钮，**不知道是为什么**；而这一句提示把「认不出笔记本，因为……」摆在眼前。
   * 按钮保持可点，是保留「点了能问出为什么」。
   */
  const verdict = await resolveNotebookContext();
  if (!verdict.id) {
    setStudioStatusMessage(`无法生成：${verdict.reason}。本次没有产生产物`, 'warn');
    return;
  }

  const focusText = document.getElementById('studio-focus-text').value;
  generateStudioBtn.disabled = true;
  generateStudioBtn.textContent = '生成中...';
  /*
   * 真机实测（2026-11-26）：audio brief/short 从提交到完成约 2 分 35 秒，video 更长。
   * 不把这件事说出来，用户会以为卡死；说「请稍候」而不给量级，等于让他自己猜。
   * 生成期间**这个浮层不能关** —— 关掉后消息通道断开，本轮就看不到结果了。
   */
  setStudioStatusMessage('已提交到 NotebookLM Studio，正在生成…（音频约 2–4 分钟，期间请不要关闭此面板）');

  try {
    const response = await chrome.runtime.sendMessage({
      type: 'GENERATE_STUDIO_ARTIFACTS',
      notebookId: currentNotebookId,
      contentTypes: selectedTypes,
      focus: focusText
    });

    if (response && response.success) {
      displayStudioStatus(response.artifacts);
    } else {
      setStudioStatusMessage(`生成失败: ${response?.error || '未知错误'}`, 'error');
    }
  } catch (error) {
    setStudioStatusMessage(`通信错误: ${error.message}`, 'error');
  } finally {
    generateStudioBtn.disabled = false;
    generateStudioBtn.textContent = '生成 Studio 产物';
    updateGenerateBtnState();
  }
}

// Studio checkbox 事件（N212：7 个都要接，新增的漏接会导致「勾了按钮仍禁用」）
[studioAudioCb, studioVideoCb, studioSlidesCb,
 studioInfographicCb, studioMindmapCb, studioFlashcardsCb, studioBriefingCb].forEach(cb => {
  cb.addEventListener('change', updateGenerateBtnState);
});

generateStudioBtn.addEventListener('click', generateStudioArtifacts);
updateGenerateBtnState(); // N118：同上，初始禁用时就要有 title

// N205：打开 popup 就先认一次笔记本，别等用户点了才告诉他「认不出来」。
// 失败原因会写进 #studio-notebook-hint（那条初始文案是「正在确认…」，
// 不留一个可能说谎的默认值）。
resolveNotebookContext();

// P0-4：编辑 Pack 的那个标签页保存后，本弹窗的列表必须自己更新。
//
// 此前 popup 只在打开时读一次 storage，之后**永远不刷新**：用户在编辑器里
// 保存/删除完，切回弹窗看到的还是旧列表 —— 删掉的 Pack 还在、新加的看不到，
// 点「运行」跑的还是已经改过的旧输入。用户唯一的补救是点「↻ 刷新」，
// 但界面没有任何提示告诉他数据变了。
//
// 监听 `chrome.storage.local` 的 `packs` 变更即可：后台 SW 的
// CREATE/UPDATE/DELETE/IMPORT 全部落到同一个 key（service-worker.js 里
// 五处 `storage.local.set({ packs })`），不需要额外广播通道，也就不会出现
// 「广播发了但列表没动」这种两套信号不同步的问题。
//
// 去抖：一次导入会写好几次（去重、合并），120ms 内合并成一次重绘。
let packsSyncTimer = null;
chrome.storage?.onChanged?.addListener?.((changes, areaName) => {
  if (areaName !== 'local' || !changes?.packs) return;
  clearTimeout(packsSyncTimer);
  packsSyncTimer = setTimeout(async () => {
    await loadPacks();
    // loadPacks 已经把「已刷新，已选 X」写进状态栏；这里补一句来源，
    // 否则用户会以为自己刚才点过刷新。读 storage 失败时它会置 error，
    // 那种情况**不要**覆盖 —— 把失败说成「已同步」是最坏的一种假绿。
    if (!statusEl.classList.contains('error')) {
      const at = refreshStamp();
      updateStatus(`另一个窗口更新了 Pack，列表已同步${at ? ` · ${at}` : ''}`);
    }
  }, 120);
});

// P2-1 / P2-2：风格下拉在装载时填充并恢复上次选择；用户改了就记住。
soulProfileSelect?.addEventListener('change', persistSoulProfile);
loadSoulProfiles();

// 初始化：先渲染 Pack 列表，再恢复最近一次执行结果（若有）。
loadPacks()
  .then(() => restoreLastRun())
  .catch(() => {});

// 问题一（2026-12-22）：那行「请先打开一个受支持的 AI 站点」不是常驻文案，
// 是**当前标签页的状态**。判一次就换文案。
refreshRunHintState().catch(() => {});
