/**
 * 跨页导航（P0-3）
 *
 * ## 为什么抽成共享脚本
 *
 * 三个入口此前各写一份 `chrome.tabs.create({url: getURL(...)})`：
 * popup 的「管理 Pack」、settings 的「打开 Pack 编辑器」「打开风格编辑器」。
 * 每次点击都 `create` ⇒ **点几次就有几个 tab**。实测（2026-11-27 走查）：
 * 连点两次「打开 Pack 编辑器」，浏览器里并排两个内容相同的编辑器 ——
 * 两个页面各自持有一份表单状态，在 A 里改完保存，B 里还是旧值，
 * 再在 B 里点保存就会把 A 的结果覆盖掉。不是「多一个标签」的观感问题，
 * 是**同一份数据被两处并发编辑**。
 *
 * 所以打开编辑器一律走 `openOrFocus`：已有同路径 tab 就聚焦，没有才新建。
 *
 * ## 返回目标必须与来源一致（P0-2）
 *
 * 编辑器是同一个页面，但从哪进来决定了「返回」该去哪：
 * 从设置页进来要回设置页，从弹窗进来则没有可回的页面（弹窗早已关闭），
 * 按钮应显示「完成」并关闭标签页。来源靠 URL 的 `?from=` 传，
 * `getFrom()` 是唯一的读取口，避免各页面自己解析、各自默认值不一致。
 *
 * 没有 `?from=` 时**按 settings 处理** —— 这是历史行为（旧链接都是
 * 「返回设置」），不能因为加了参数就改变老入口的语义。
 *
 * ## 可测性
 *
 * 本文件会被 jsdom 测试整段 eval 进窗口（见 tests/helpers/popup-harness.mjs
 * 按 popup.html 的 script 顺序加载）。jsdom 里的 `chrome` 桩通常只有
 * `tabs.query/create`，没有 `windows`、没有 `tabs.update` ——
 * 所以每个可选 API 都必须判空后再调，且失败要能降级，不能把
 * 「测试环境没有 windows API」这种理由变成页面抛错。
 *
 * @file
 */

(function initPageNav(global) {
  'use strict';

  /** 编辑器页的合法来源。未知值一律当 settings。 */
  const VALID_FROM = new Set(['popup', 'settings']);

  /**
   * 取 URL 里的 `?from=`。
   *
   * @returns {'popup'|'settings'} 来源页；缺失或非法时为 `'settings'`
   */
  function getFrom() {
    try {
      const raw = new URLSearchParams(global.location.search).get('from');
      return VALID_FROM.has(raw) ? raw : 'settings';
    } catch {
      return 'settings';
    }
  }

  /**
   * 把一个 URL 或相对路径归一成「页面文件名 + from」，用于判同。
   *
   * ## 必须接受相对路径
   *
   * 调用方传进来的常常是 `pack-editor.html?from=popup` 这种相对路径
   * （浏览器里 `chrome.runtime.getURL` 才会补成绝对地址，但判同发生在
   * 补之前）。`new URL('pack-editor.html')` 不带 base 会直接抛
   * `TypeError: Invalid URL` —— 于是每次点击都走进 catch、返回 null、
   * 整个入口失效（2026-11-27 单测实测：点一下 opened=0）。
   * 这里给一个假的扩展 origin 当 base，绝对地址不受影响。
   *
   * 只比文件名和 from，不比 origin 与其它查询参数：扩展 id 在不同 profile
   * 下不同，比 origin 会让「同一个页面」判不出来。
   *
   * @param {string} url 绝对地址或相对页面路径
   * @returns {{path: string, from: string}|null}
   */
  function normalize(url) {
    if (!url) return null;
    try {
      const u = new URL(url, 'chrome-extension://base/');
      // 产物里同时存在扁平与 `public/` 嵌套两种布局，两者是同一个页面。
      const path = u.pathname.replace(/^.*\//, '');
      const from = VALID_FROM.has(u.searchParams.get('from'))
        ? u.searchParams.get('from')
        : 'settings';
      return { path, from };
    } catch {
      return null;
    }
  }

  /**
   * 已打开页面的登记表（页面文件名 → tabId）。
   *
   * ## 为什么不用 `chrome.tabs.query` 反查 URL
   *
   * 2026-11-27 真机实测（dist 打进 Chromium，在设置页里 evaluate）：
   *
   * ```text
   * permissions: ["storage","activeTab","scripting"]
   * chrome.tabs.query({}) => [{id:1519806697, url:null, pendingUrl:null, title:null}]
   * ```
   *
   * **没有 `tabs` 权限时，连扩展自己的页面都拿不到 `url`** —— 反查永远
   * 匹配不上，于是每次点击都新建 tab（NAV-03 就是这样红的：点了两次，
   * 编辑器 tab 数 = 2）。
   *
   * 两条路：给扩展加 `tabs` 权限，或自己记一份。选后者 ——
   * `tabs` 权限会把**用户所有标签页的 URL** 暴露给扩展，为了一个「别开重复页」
   * 的体验去换这个权限不值得。这里用 `chrome.storage.session`
   * （内存态、不落盘、只在本浏览器会话内有效，`storage` 权限已具备）。
   *
   * 失效兜底：登记表里的 id 可能已经关掉了 —— `tabs.get` 会抛错，
   * 那时删掉这一项、照常新建。**不做定时清理**：多一个定时器就多一处
   * 「清理跑在开页之前还是之后」的竞态，按需校验更简单。
   */
  const REGISTRY_KEY = 'pp.openPages';
  /** 没有 storage.session 时（jsdom 桩）的降级容器，生命周期 = 本页 */
  const memoryRegistry = new Map();

  /**
   * @returns {Promise<Record<string, number>>}
   */
  async function readRegistry() {
    const area = global.chrome?.storage?.session;
    if (!area?.get) return Object.fromEntries(memoryRegistry);
    try {
      const got = await area.get(REGISTRY_KEY);
      return got?.[REGISTRY_KEY] || {};
    } catch {
      return Object.fromEntries(memoryRegistry);
    }
  }

  /**
   * @param {Record<string, number>} registry
   * @returns {Promise<void>}
   */
  async function writeRegistry(registry) {
    memoryRegistry.clear();
    for (const [key, id] of Object.entries(registry)) memoryRegistry.set(key, id);
    const area = global.chrome?.storage?.session;
    if (!area?.set) return;
    try {
      await area.set({ [REGISTRY_KEY]: registry });
    } catch {
      /* 写不进 session 就只在内存里记，本页内仍然有效 */
    }
  }

  /**
   * 目标 URL 里是否带了「意图参数」（除 `from` 以外的查询参数）。
   *
   * ## 为什么需要这个判断
   *
   * `?action=import` 这类参数表达的是「进去之后立刻做什么」，不是「打开哪个
   * 页面」。复用已有 tab 时如果只 `tabs.update({active:true})`、不换 URL，
   * 参数就被**静默吞掉**了 —— 用户点了「导入」，看到的是上次停在的列表页，
   * 没有任何导入区，也没报错。2026-11-27 加 P1-1 入口时实测到这一点。
   *
   * 反过来，只有 `from` 时不换 URL 是刻意的（见 `openOrFocus` 的注释）：
   * 换 URL 会重载页面、丢掉未保存的表单。
   *
   * @param {string} path 可带查询串的页面路径
   * @returns {boolean}
   */
  function hasIntent(path) {
    const [, queryPart] = String(path).split('?');
    if (!queryPart) return false;
    try {
      for (const key of new URLSearchParams(queryPart).keys()) {
        if (key !== 'from') return true;
      }
    } catch {
      return false;
    }
    return false;
  }

  /**
   * 打开目标页；已登记且 tab 还活着则聚焦，不新建。
   *
   * ## 为什么只按页面文件名判同、不要求 from 也相同
   *
   * 若按 from 也判同，用户从设置页开过编辑器、再从弹窗开一次，就会得到
   * 两个编辑器 tab —— 又回到「同一份数据两处并发编辑」。
   * 复用已有 tab 时**默认不改它的 URL**：改 URL 会重载页面、丢掉未保存的表单，
   * 那是比「返回按钮指向来源页」更贵的错。被复用的 tab 保留它自己的
   * `?from=`，因此它的返回按钮仍然只承诺它真的能去的地方（不撒谎）。
   *
   * 例外是带**意图参数**的跳转（如 `?action=import`），见 `hasIntent`：
   * 那种情况参数本身就是用户这一下的目的，必须真的导航过去，否则等于静默
   * 忽略点击。
   *
   * @param {string} path 相对扩展根目录的页面路径，可带查询串
   * @returns {Promise<{reused: boolean, navigated?: boolean, tabId: (number|undefined)}>}
   */
  async function openOrFocus(path) {
    const target = normalize(path);
    if (!target) throw new Error(`无法解析目标页面: ${path}`);

    // 查询串单独拼：`chrome.runtime.getURL` 拿到含 `?` 的字符串时，部分内核会
    // 把 `?` 当成路径字符编码进去，得到一个打不开的地址。
    // 所以先补成绝对地址，再接查询串。
    // （这里刻意不写出具体调用示例 —— tests/extension-wiring.test.mjs 会静态扫
    //   源码里的 getURL 字面量并要求对应页面存在于产物里，注释里的示例也会被算进去。）
    const [filePart, queryPart] = String(path).split('?');
    const absolute = global.chrome?.runtime?.getURL?.(filePart) ?? filePart;
    const url = queryPart ? `${absolute}?${queryPart}` : absolute;
    const tabs = global.chrome?.tabs;
    if (!tabs) throw new Error('扩展环境不可用：缺少 chrome.tabs');

    const registry = await readRegistry();
    const knownId = registry[target.path];
    const intent = hasIntent(path);

    if (knownId !== undefined && knownId !== null && typeof tabs.get === 'function') {
      try {
        const alive = await tabs.get(knownId);
        try {
          // 带意图参数 ⇒ 连 URL 一起换，让页面按新查询串重新初始化。
          await tabs.update(knownId, intent ? { url, active: true } : { active: true });
        } catch {
          /* 聚焦失败不影响「它还在」这个事实 */
        }
        const windowId = alive?.windowId;
        if (windowId !== undefined && windowId !== null) {
          try {
            await global.chrome?.windows?.update?.(windowId, { focused: true });
          } catch {
            /* 窗口聚焦是锦上添花 */
          }
        }
        return { reused: true, navigated: intent, tabId: knownId };
      } catch {
        // tabs.get 抛错 ⇒ 那个 tab 已经不在了（用户关掉了）。
        delete registry[target.path];
        await writeRegistry(registry);
      }
    }

    const created = await tabs.create({ url });
    if (created?.id !== undefined && created?.id !== null) {
      registry[target.path] = created.id;
      await writeRegistry(registry);
    }
    return { reused: false, tabId: created?.id };
  }

  /**
   * 页面启动时把「自己在哪个 tab」登记进去。
   *
   * ## 为什么需要它（而不只是 openOrFocus 里创建时记一次）
   *
   * 设置页不是我们 `tabs.create` 出来的 —— 它由
   * `chrome.runtime.openOptionsPage()` 打开（popup 的「⚙ 设置」走的就是这条），
   * 我们拿不到它新建的 tabId。于是编辑器点「返回设置」时想问
   * 「设置页在哪个 tab」，登记表里根本没有它。
   *
   * 让页面**自己报**是最省事也最不容易错的：页面知道自己是谁
   * （`location.href`），`tabs.getCurrent()` 知道自己在哪。
   * 三个页面各在启动时调一次即可，不需要谁去猜别人。
   *
   * @returns {Promise<(number|null)>} 登记到的 tabId；拿不到就是 null
   */
  async function registerSelf() {
    try {
      const tab = await global.chrome?.tabs?.getCurrent?.();
      if (tab?.id === undefined || tab?.id === null) return null;
      const path = normalize(global.location?.href)?.path;
      if (!path) return null;
      const registry = await readRegistry();
      if (registry[path] === tab.id) return tab.id;
      registry[path] = tab.id;
      await writeRegistry(registry);
      return tab.id;
    } catch {
      return null;
    }
  }

  /**
   * 从编辑器离开。
   *
   * `popup` 来源：没有可返回的页面（弹窗已关），关掉当前 tab —— 与按钮
   * 文案「完成」一致。拿不到 tab id 时降级 `window.close()`。
   *
   * 其它来源：回设置页。这里有两种落法，选**不产生重复标签**的那种：
   *
   * - 登记表里有一个还活着的设置页 tab ⇒ 聚焦它，再把当前编辑器 tab 关掉。
   *   结束状态：1 个设置页，0 个编辑器。
   * - 找不到 ⇒ 把当前 tab 直接导航过去（旧行为，N117）。
   *   结束状态：1 个设置页。
   *
   * 为什么不一律「把当前 tab 改成设置页」：那样设置页会变成第二个
   * （用户是从已有的设置页点进来的），点两次「打开编辑器→返回」就能攒出
   * 一排一模一样的设置页 —— 正是 P0-3 要收的那类重复。
   *
   * @param {'popup'|'settings'} [from] 缺省读 URL
   * @returns {Promise<'closed'|'settings-focused'|'settings-inplace'>} 实际动作
   */
  async function leaveEditor(from = getFrom()) {
    const tabs = global.chrome?.tabs;
    const selfPath = normalize(global.location?.href)?.path;

    if (from === 'popup') {
      try {
        const tab = await tabs?.getCurrent?.();
        if (tab?.id !== undefined && tab?.id !== null) {
          await tabs.remove(tab.id);
          if (selfPath) {
            const registry = await readRegistry();
            delete registry[selfPath];
            await writeRegistry(registry);
          }
          return 'closed';
        }
      } catch {
        /* 落到 window.close() */
      }
      global.close?.();
      return 'closed';
    }

    // 设置页来源：先看登记表里有没有一个还活着的设置页。
    let current = null;
    try {
      current = await tabs?.getCurrent?.();
      const registry = await readRegistry();
      const settingsId = registry['settings.html'];

      if (
        settingsId !== undefined &&
        settingsId !== null &&
        settingsId !== current?.id &&
        typeof tabs.get === 'function'
      ) {
        /**
         * 登记表里记着一个**已经关掉**的设置页，是常态，不是错误。
         *
         * 用户完全可能：设置页点「打开编辑器」→ 编辑器在新标签打开 →
         * 顺手关掉设置页 → 回来点「← 返回设置」。
         *
         * 这里必须单独 try：`tabs.get` 抛错如果冒到外层，会**跳过下面
         * 「原地导航」的兜底**，直接落到 `window.close()` ——
         * 用户点「返回设置」，页面消失，什么都没打开（走查 E4b / Y9）。
         */
        let targetTab = null;
        try {
          targetTab = await tabs.get(settingsId);
        } catch {
          targetTab = null;
        }

        // 只有**还活着**的设置页才走「聚焦 + 关掉编辑器」。
        // 拿到 null 就什么都不做，让控制流自然落到下面的原地导航 ——
        // 这里绝对不能用 throw 来跳：外层 catch 的兜底是 window.close()，
        // 那正是本 bug 的形态。
        if (targetTab) {
          await tabs.update(settingsId, { active: true });
          const windowId = targetTab?.windowId;
          if (windowId !== undefined && windowId !== null) {
            try {
              await global.chrome?.windows?.update?.(windowId, { focused: true });
            } catch {
              /* 聚焦失败不影响「已经回到设置页」这个事实 */
            }
          }
          if (current?.id !== undefined && current?.id !== null) {
            // 关掉编辑器 tab：用户点的是「返回」，不是「再开一个」。
            // 关不掉（例如窗口里就这一个 tab）就留着，比把页面搞没更安全。
            try {
              await tabs.remove(current.id);
            } catch {
              /* 保留页面 */
            }
          }
          if (selfPath) {
            delete registry[selfPath];
            await writeRegistry(registry);
          }
          return 'settings-focused';
        }
      }

      if (current?.id !== undefined && current?.id !== null) {
        await tabs.update(current.id, { url: global.chrome.runtime.getURL('settings.html') });
        return 'settings-inplace';
      }
    } catch {
      /* 落到 window.close() */
    }

    global.close?.();
    return 'closed';
  }

  /** 打开设置页（存在则聚焦）。 */
  function goSettings() {
    return openOrFocus('settings.html');
  }

  global.PageNav = {
    getFrom,
    openOrFocus,
    leaveEditor,
    goSettings,
    registerSelf,
    hasIntent,
    VALID_FROM,
  };
})(typeof window !== 'undefined' ? window : globalThis);
