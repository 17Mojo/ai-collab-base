/**
 * 风格编辑器逻辑
 * 支持：风格列表展示、创建、编辑、删除、预览
 */

const API_BASE = globalThis.AI_COLLAB_BACKEND_BASE;

/**
 * 后端启动命令（P2-3）。
 *
 * 必须与仓库里**真实可用**的那条一致（见 RESULT-FIRST-USER-SESSION-2026-11-25
 * 的执行命令段与 `local-backend/` 目录结构）。写一条跑不起来、或者只写
 * 「请启动后端服务」而不给命令，等于把问题推回给用户 —— 而这页的用户
 * 未必知道这个项目还有个 Python 后端。
 */
const BACKEND_PORT = new URL(API_BASE).port;
// PORT 环境变量必须一起给：notebooklm.py 用它拼下载链接，漏了会生成指向旧端口的 href。
const BACKEND_START_CMD =
  `cd local-backend && PORT=${BACKEND_PORT} PYTHONPATH=.. uvicorn app.main:app --port ${BACKEND_PORT}`;

/**
 * 把一次 fetch 失败归类（P2-3 / P2-4 共用）。
 *
 * 分四类而不是一句「失败」，因为处置方式完全不同：
 *
 * | 类 | 现象 | 用户该做什么 |
 * |---|---|---|
 * | `unreachable` | `TypeError: Failed to fetch` / `net::ERR_CONNECTION_REFUSED` | 去启动后端 |
 * | `timeout` | `AbortError` | 等一下再试 |
 * | `validation` | 4xx + `detail` | 改表单内容 |
 * | `server` | 5xx | 不是用户的问题，看后端日志 |
 *
 * **不许把 4xx 说成「未启动」**：那会让用户去重启一个本来就在跑的服务，
 * 而真正的问题是他填的字段不合法。
 *
 * @param {unknown} error 抛出来的异常
 * @param {number} [status] HTTP 状态码（有响应时才有）
 * @returns {'unreachable'|'timeout'|'validation'|'server'|'unknown'}
 */
function classifyFailure(error, status) {
  if (typeof status === 'number' && status > 0) {
    return status >= 500 ? 'server' : 'validation';
  }
  const name = error?.name || '';
  const text = String(error?.message || error || '');
  if (name === 'AbortError' || /timeout|timed out/i.test(text)) return 'timeout';
  // fetch 只在**网络层失败**时 reject，且按规范抛 `TypeError`。
  // 所以「一个 TypeError 走到这里」基本等价于「连不上」—— 别指望各浏览器
  // 的文案一致：Chrome 是 `Failed to fetch`、Safari 是 `Load failed`、
  // jsdom / 老内核可能只给一句中文。按类型判比按文案判稳。
  if (name === 'TypeError' || /Failed to fetch|NetworkError|ERR_CONNECTION|ERR_NETWORK|Load failed/i.test(text)) {
    return 'unreachable';
  }
  return 'unknown';
}

/** 失败类 → 给人看的标签。写进 toast 的前缀，用户据此判断该干嘛。 */
const FAILURE_LABELS = {
  unreachable: '未启动',
  timeout: '网络',
  validation: '校验',
  server: '服务端',
  unknown: '其他',
};

/**
 * 带分类的请求封装（P4-2）。
 *
 * 此前每个调用点自己 `fetch` + 自己判 `response.ok` + 自己 `throw new Error(detail)`，
 * 于是到了 catch 里只剩一句文案，**分类信息已经丢了** —— 想让 toast 说清
 * 「是没启动还是你填错了」，就必须在抛错的那一刻把类别带上。
 *
 * @param {string} url
 * @param {RequestInit} [options]
 * @returns {Promise<Response>} 只在 2xx 时 resolve
 */
async function requestStyle(url, options) {
  let response;
  try {
    response = await fetch(url, options);
  } catch (error) {
    throw Object.assign(new Error('连不上本机后端'), { kind: classifyFailure(error) });
  }
  if (!response.ok) {
    let detail = `后端返回 ${response.status}`;
    try {
      const body = await response.json();
      if (body?.detail) detail = String(body.detail);
    } catch {
      /* 不是 JSON 就用状态码那句话 */
    }
    throw Object.assign(new Error(detail), { kind: classifyFailure(null, response.status) });
  }
  return response;
}

// DOM 元素
const stylesGrid = document.getElementById('stylesGrid');

/**
 * HTML 转义（N122）
 *
 * 风格名 / 基调 / 前缀后缀都来自后端或用户输入，此前直接拼进 `innerHTML`。
 * 与 pack-editor.js 里的 `esc()` 同一职责、同一实现（两个经典脚本各自加载，
 * 共用一份需要多引一个 <script>，收益不抵风险）。
 */
function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
const editorPanel = document.getElementById('editorPanel');
const previewPanel = document.getElementById('previewPanel');
const editorTitle = document.getElementById('editorTitle');
const styleBadge = document.getElementById('styleBadge');
const presetNote = document.getElementById('presetNote');
const styleForm = document.getElementById('styleForm');
const createBtn = document.getElementById('createBtn');
const backBtn = document.getElementById('backBtn');
const saveBtn = document.getElementById('saveBtn');
const cancelBtn = document.getElementById('cancelBtn');
const deleteBtn = document.getElementById('deleteBtn');
const toast = document.getElementById('toast');

// 表单字段
const styleName = document.getElementById('styleName');
const displayName = document.getElementById('displayName');
const stylePrefix = document.getElementById('stylePrefix');
const styleSuffix = document.getElementById('styleSuffix');
const styleTone = document.getElementById('styleTone');
const styleKeywords = document.getElementById('styleKeywords');

// 预览字段
const previewOriginal = document.getElementById('previewOriginal');
const previewStyled = document.getElementById('previewStyled');

// 状态
let currentEditingStyle = null;
let allStyles = [];

/**
 * 加载所有风格
 */
async function loadStyles() {
  try {
    const response = await requestStyle(`${API_BASE}/api/soul/styles`);
    const data = await response.json();

    allStyles = data.styles || [];
    renderStyleGrid(allStyles);
  } catch (error) {
    console.error('Failed to load styles:', error);
    const kind = error?.kind || classifyFailure(error);
    showToast(`加载风格失败（${FAILURE_LABELS[kind] || '其他'}）`, true);
    renderBackendDown(kind, error?.message);
  }
}

/**
 * 后端不可达 / 不可用时的空态（P2-3）。
 *
 * 为什么不是一句 `无法连接后端服务`：那句话说清了「连不上」，但没回答用户
 * 接下来最想问的三件事 —— **这是什么**（本机服务，不是扩展坏了）、
 * **怎么起**（命令）、**起了之后怎么办**（重试）。三个都缺，用户只能去猜，
 * 或者干脆在这一页白填六个字段然后点保存失败。
 *
 * 用 DOM 拼而不是 `innerHTML`：里面有按钮，需要挂事件；拼字符串再
 * `querySelector` 回捞既啰嗦，又容易被风格名之类的用户输入带进 XSS。
 *
 * @param {string} kind 分类结果，见 `classifyFailure`
 * @param {string} [detail] 原始错误文案，附加在说明里
 */
function renderBackendDown(kind, detail) {
  stylesGrid.innerHTML = '';

  const box = document.createElement('div');
  box.className = 'backend-down';
  box.id = 'backendDown';
  box.dataset.kind = kind;
  box.setAttribute('role', 'note');

  const title = document.createElement('h2');
  title.className = 'backend-down-title';
  title.id = 'backendDownTitle';
  title.textContent = kind === 'unreachable' ? '后端没有启动' : '后端暂时不可用';
  box.appendChild(title);

  const text = document.createElement('p');
  text.className = 'backend-down-text';
  text.id = 'backendDownText';
  text.textContent =
    kind === 'unreachable'
      ? `风格数据存在本机 ${API_BASE}，扩展里没有副本，所以这里一条风格都看不到。`
        + '在项目根目录执行下面这条命令启动服务，然后点「↻ 重试」。'
      : `请求没成功${detail ? `：${detail}` : ''}。服务可能正在重启，或这个接口返回了异常；`
        + `先确认 ${API_BASE}/health 是不是 200，再点「↻ 重试」。`;
  box.appendChild(text);

  // 只有「根本没起来」才需要给启动命令。4xx/5xx 时服务已经在跑，
  // 再让用户去 `uvicorn` 一遍只会让他以为是自己没启动。
  if (kind === 'unreachable') {
    const cmd = document.createElement('code');
    cmd.className = 'backend-cmd';
    cmd.id = 'backendCmd';
    cmd.textContent = BACKEND_START_CMD;
    box.appendChild(cmd);
  }

  const actions = document.createElement('div');
  actions.className = 'backend-actions';

  if (kind === 'unreachable') {
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn-inline';
    copyBtn.id = 'copyBackendCmdBtn';
    copyBtn.textContent = '📋 复制启动命令';
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(BACKEND_START_CMD);
        showToast('启动命令已复制');
      } catch {
        // 复制失败不吞掉：命令本来就常显在框里，用户可以直接选中。
        showToast('复制失败，可手动选中上方命令', true);
      }
    });
    actions.appendChild(copyBtn);
  }

  const retryBtn = document.createElement('button');
  retryBtn.type = 'button';
  retryBtn.className = 'btn-inline';
  retryBtn.id = 'retryBackendBtn';
  retryBtn.textContent = '↻ 重试';
  retryBtn.addEventListener('click', () => {
    showToast('正在重新连接…');
    loadStyles();
  });
  actions.appendChild(retryBtn);

  box.appendChild(actions);
  stylesGrid.appendChild(box);
}

/**
 * 渲染风格卡片网格
 */
function renderStyleGrid(styles) {
  stylesGrid.innerHTML = '';

  if (styles.length === 0) {
    stylesGrid.innerHTML = '<div class="empty-state">暂无风格</div>';
    return;
  }

  styles.forEach(style => {
    const card = document.createElement('div');
    card.className = `style-card ${style.is_preset ? 'preset' : ''}`;
    card.dataset.name = style.name;

    const badgeHtml = style.is_preset
      ? '<span class="style-badge">预设</span>'
      : '<span class="style-badge custom">自定义</span>';

    const previewText = style.prefix + '示例提问' + style.suffix;

    card.innerHTML = `
      ${badgeHtml}
      <div class="style-name">${esc(style.display_name)}</div>
      <div class="style-tone">${esc(style.tone || '无基调描述')}</div>
      <div class="style-preview">${esc(previewText.slice(0, 50))}${previewText.length > 50 ? '...' : ''}</div>
    `;

    // N112：整张卡此前是 `div + click`，键盘完全进不来（tabIndex=-1、无 role、
    // 卡内也没有任何可聚焦元素 ⇒ Tab 走完整页也落不到卡上）。
    //
    // 修法：卡里放一个**铺满整卡的真 <button>**（透明、inset:0）。为什么不是
    // 给 div 加 role="button"：
    //   - 原生按钮自带「Enter/Space 激活」「可聚焦」「被 AT 认作控件」，
    //     不用自己维护键盘等价物；
    //   - 也不改视觉：透明按钮盖住内容，鼠标点哪儿都命中它，
    //     焦点环由 theme.css 的 `:focus-visible` 统一给（就在卡片外沿）。
    // 没有用「可见的编辑按钮」是因为这页是瓦片网格，每块加一行按钮会变拥挤；
    // pack-editor 那种卡片本来就带操作区，所以它不需要这一手。
    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'style-card-open';
    // 卡片正文是三行拼起来的长句，直接当名字会念一长串；用 aria-label 收窄。
    openBtn.setAttribute('aria-label', `编辑风格：${style.display_name}`);
    openBtn.addEventListener('click', () => openEditor(style));
    card.appendChild(openBtn);

    stylesGrid.appendChild(card);
  });
}

/**
 * 打开编辑器
 */
function openEditor(style = null) {
  /**
   * 已在「空白新建表单」里又点了一次「+ 创建新风格」。
   *
   * 必须在改写 `currentEditingStyle` **之前**判断。这个状态下函数里的每一条写入
   * 都是「写回本来就已经是的值」：标题已经是「创建新风格」、徽标已空、表单已空、
   * 删除按钮已隐藏、面板已展开 —— 从用户视角界面一动不动。
   *
   * 这不是缺实现，是真的没有可改变的东西；缺的是一句「你已经在新建表单里了」。
   * 实测 2026-11-25：四页交互测试把它判成 `blind`（四条通道全静默），
   * 而它其实完全正常 —— 一个正常的按钮不该因为「这次确实没什么可做」而显得可疑。
   */
  const alreadyNew = editorPanel.classList.contains('active') && currentEditingStyle === null;

  /**
   * 点的是「当前正在看的那一张卡」。
   *
   * 这时**不能**往下走 `populateForm(style)`：那会把用户刚改、还没保存的内容
   * 冲回原值 —— 与 N199 完全同构（同一份数据，两个出口给两套后果）。
   * 正确做法是原地不动、只回一句「你已经在这张卡上」。
   *
   * 顺带这也是这条分支的**可观察信号**：不改表单就一个快照字段都不会变，
   * 交互测试只能判 `blind`（实测 2026-11-25：新增编辑态后立刻抓到 2 条）。
   */
  const alreadySame =
    editorPanel.classList.contains('active') &&
    !!style &&
    currentEditingStyle?.name === style.name;

  if (alreadySame) {
    // 预设是只读的，说「查看」比「编辑」准确
    showToast(style.is_preset ? `正在查看：${style.display_name}` : `正在编辑：${style.display_name}`);
    return;
  }

  /**
   * 已经在新建表单里、而且填过内容，再点「+ 创建新风格」= 把这些内容丢掉。
   *
   * `clearForm()` 会无条件清空，而 `backBtn` 对**同一份数据**是会 `confirm` 的
   * （见下方 `有未保存的修改，确定离开？`）。同一个「重来/离开」的决定，
   * 两个出口给两套后果，用户只会记住被骗的那一次 —— 所以这里也问一句。
   *
   * `discarded` 决定收尾提示说哪句话：确认丢弃了就说「已清空」，
   * 本来就没内容才可以说「已在新建表单中」—— 否则那句提示在「刚把你的字删掉」
   * 的场景下就是在说谎。
   */
  let discarded = false;
  if (alreadyNew && formDirty) {
    if (!confirm('当前表单有未保存的内容，重新开始会丢弃它。确定吗？')) return;
    discarded = true;
  }

  currentEditingStyle = style;
  formDirty = false; // 刚打开时没有「未保存的改动」

  // 设置编辑器标题
  if (style) {
    editorTitle.textContent = style.is_preset ? '查看风格' : '编辑风格';
    styleBadge.innerHTML = style.is_preset
      ? '<span class="style-badge">预设</span>'
      : '<span class="style-badge custom">自定义</span>';

    // 填充表单
    styleName.value = style.name;
    displayName.value = style.display_name;
    stylePrefix.value = style.prefix;
    styleSuffix.value = style.suffix;
    styleTone.value = style.tone;
    styleKeywords.value = style.keywords.join(', ');

    // 预设风格不可编辑
    if (style.is_preset) {
      styleName.disabled = true;
      displayName.disabled = true;
      stylePrefix.disabled = true;
      styleSuffix.disabled = true;
      styleTone.disabled = true;
      styleKeywords.disabled = true;
      saveBtn.disabled = true;
      deleteBtn.style.display = 'none';
      // N202：一排灰框必须有解释。此前页面上唯一的线索是右上角徽章「预设」
      // 和标题「查看风格」—— 对用户来说「灰 + 点了没反应」最常见的解读
      // 不是「这是预设」，而是「页面坏了 / 我权限不够」。
      showPresetNote(true);
    } else {
      enableForm();
      deleteBtn.style.display = 'inline-block';
      showPresetNote(false);
    }

    // 更新预览
    updatePreview();
  } else {
    // 新建风格
    editorTitle.textContent = '创建新风格';
    styleBadge.innerHTML = '';
    showPresetNote(false);

    clearForm();
    enableForm();
    deleteBtn.style.display = 'none';
  }

  editorPanel.classList.add('active');
  previewPanel.classList.add('active');

  if (!style) {
    // 焦点必须在第一个输入框：用户刚点了「创建新风格」，下一步就是打字，
    // 不该让他再 Tab 一次才落到名字上。
    styleName.focus();
    // 重复点时才提示。第一次从列表进来有明显变化（面板展开、表单复位），
    // 不需要再补一句话；而重复点时的三句话必须各自说对：
    // 确认丢弃了就说「已清空」，本来空着才可以说「已在新建表单中」。
    if (discarded) showToast('已清空未保存的内容，重新开始');
    else if (alreadyNew) showToast('已在新建表单中，可直接填写');
  }
}

/**
 * 显示/隐藏「预设只读」的解释条（N202）
 *
 * 为什么是**常驻**的一行字，而不是打开时弹一次 toast：
 * 用户在一排灰框前面会停留、会疑惑、会去点一下试试 —— 这个疑问出现在
 * 「看到灰框」的那一刻，不是「打开面板」的那一刻。toast 会在 3 秒后消失，
 * 而那个疑问不会。位置也必须在表单**上方**：放在底部等于让用户先疑惑再找到答案。
 *
 * @param {boolean} show
 */
function showPresetNote(show) {
  if (!presetNote) return; // 老 HTML 里没有这个节点时不许炸（静态页与缓存都可能对不上）
  presetNote.hidden = !show;
}

/**
 * 启用表单字段
 */
function enableForm() {
  styleName.disabled = false;
  displayName.disabled = false;
  stylePrefix.disabled = false;
  styleSuffix.disabled = false;
  styleTone.disabled = false;
  styleKeywords.disabled = false;
  saveBtn.disabled = false;
}

/**
 * 清空表单
 */
function clearForm() {
  styleName.value = '';
  displayName.value = '';
  stylePrefix.value = '';
  styleSuffix.value = '';
  styleTone.value = '';
  styleKeywords.value = '';
  previewStyled.textContent = '';
}

/**
 * 关闭编辑器
 */
function closeEditor() {
  editorPanel.classList.remove('active');
  previewPanel.classList.remove('active');
  currentEditingStyle = null;
  clearForm();
  formDirty = false;
}

/**
 * 更新预览
 */
function updatePreview() {
  const original = previewOriginal.textContent;
  const prefix = stylePrefix.value;
  const suffix = styleSuffix.value;

  previewStyled.textContent = prefix + original + suffix;
}

/**
 * 表单输入监听（实时预览）
 */
stylePrefix.addEventListener('input', updatePreview);
styleSuffix.addEventListener('input', updatePreview);

/**
 * 保存风格
 */
async function saveStyle(e) {
  e.preventDefault();

  const styleData = {
    name: styleName.value.trim(),
    display_name: displayName.value.trim() || styleName.value.trim(),
    prefix: stylePrefix.value,
    suffix: styleSuffix.value,
    tone: styleTone.value.trim(),
    keywords: styleKeywords.value.split(',').map(k => k.trim()).filter(k => k)
  };

  if (!styleData.name) {
    showToast('风格名称必填', true);
    return;
  }

  try {
    if (currentEditingStyle && !currentEditingStyle.is_preset) {
      // 更新已有风格
      await requestStyle(`${API_BASE}/api/soul/styles/${currentEditingStyle.name}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(styleData)
      });
    } else {
      // 创建新风格
      await requestStyle(`${API_BASE}/api/soul/styles`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(styleData)
      });
    }

    formDirty = false;
    showToast('风格已保存');
    closeEditor();
    // 保存成功后如果后端挂了（极小概率），列表会转成空态 —— 这正是我们想要的：
    // 用户至少看到「后端没有启动」，而不是一条刚保存成功、列表却空着的诡异画面。
    await loadStyles();
  } catch (error) {
    console.error('Save style error:', error);
    // P2-4：不再把 `Failed to fetch` 原样丢给用户。分类前缀决定他下一步做什么：
    // 未启动 → 去起服务；网络 → 等一下重试；校验 → 改表单。
    const kind = error?.kind || classifyFailure(error);
    const label = FAILURE_LABELS[kind] || '其他';
    const suffix = kind === 'unreachable' ? ' —— 列表区有启动命令' : '';
    showToast(`保存失败（${label}）：${error.message}${suffix}`, true);
  }
}

/**
 * 删除风格
 */
async function deleteStyle() {
  if (!currentEditingStyle || currentEditingStyle.is_preset) {
    return;
  }

  if (!confirm(`确定删除风格 "${currentEditingStyle.display_name}"？`)) {
    return;
  }

  try {
    await requestStyle(`${API_BASE}/api/soul/styles/${currentEditingStyle.name}`, {
      method: 'DELETE'
    });

    showToast('风格已删除');
    closeEditor();
    await loadStyles();
  } catch (error) {
    console.error('Delete style error:', error);
    const kind = error?.kind || classifyFailure(error);
    const label = FAILURE_LABELS[kind] || '其他';
    showToast(`删除失败（${label}）：${error.message}`, true);
  }
}

/**
 * 显示 Toast 提示
 *
 * `role` 随语义切换：错误用 `alert`（隐式 assertive，立刻打断朗读），
 * 普通提示用 `status`（polite，等当前句子念完）。
 * 只加 `aria-live="polite"` 的话，报错会排在一句话后面 —— 而报错恰恰是
 * 「必须马上知道」的那一类。
 */
function showToast(message, isError = false) {
  toast.setAttribute('role', isError ? 'alert' : 'status');
  toast.textContent = message;
  toast.className = `toast ${isError ? 'error' : ''} show`;

  setTimeout(() => {
    toast.classList.remove('show');
  }, 2000);
}

/**
 * 事件绑定
 */
createBtn.addEventListener('click', () => openEditor(null));
cancelBtn.addEventListener('click', closeEditor);
/**
 * 返回设置页（N117）—— 文案写「← 返回设置」，就真的回设置页。
 * 此前是 `window.close()`：从设置页点进来的人，点完「返回」窗口直接没了。
 * 拿不到 tab 时降级为关闭，保证按钮总有反应。
 */
async function goBackToSettings() {
  try {
    // P0-3：交给 PageNav 统一收口 —— 有设置页 tab 就聚焦并关掉本页，
    // 没有就把本页导航过去。不自己 `tabs.update` 是因为那样会攒出
    // 一排同内容的设置页（用户是从设置页点进来的）。
    if (globalThis.PageNav?.leaveEditor) {
      await globalThis.PageNav.leaveEditor('settings');
      return;
    }
    const tab = await chrome.tabs.getCurrent();
    if (tab?.id !== undefined && tab?.id !== null) {
      await chrome.tabs.update(tab.id, { url: chrome.runtime.getURL('settings.html') });
      return;
    }
  } catch (error) {
    console.warn('返回设置失败，降级为关闭窗口:', error);
  }
  window.close();
}

/**
 * 未保存改动的追踪（N115 同类问题，本页此前也没管）。
 *
 * 与「取消」的区别：取消是**显式放弃**，不该再问；「返回」看起来像导航，
 * 用户不一定意识到会丢改动，所以要问一句。
 */
let formDirty = false;

function markDirty() {
  formDirty = true;
}

backBtn.addEventListener('click', async () => {
  if (formDirty && !confirm('有未保存的修改，确定离开？离开后这些修改会丢失。')) return;
  formDirty = false;
  await goBackToSettings();
});
deleteBtn.addEventListener('click', deleteStyle);
styleForm.addEventListener('submit', saveStyle);

// N115：表单里任何输入都算未保存。程序化赋值（openEditor 填充 / clearForm）不触发 input。
for (const evt of ['input', 'change']) {
  styleForm.addEventListener(evt, markDirty, true);
}

/**
 * 初始化
 */
// P0-3：登记自己的 tabId（同 pack-editor，供「返回设置」找回设置页）。
globalThis.PageNav?.registerSelf?.();

loadStyles();