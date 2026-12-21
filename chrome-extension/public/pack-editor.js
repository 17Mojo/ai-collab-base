/**
 * Pack Editor Script
 * Pack CRUD 操作 + Import/Export + 可视化步骤配置
 */

// DOM 元素
const packList = document.getElementById('packList');
const packListSection = document.getElementById('packListSection');
const editorSection = document.getElementById('editorSection');
const packForm = document.getElementById('packForm');

/**
 * 把任意值转成「可以安全放进 HTML 文本或属性值」的字符串（N122）
 *
 * Pack 内容来自用户导入的 JSON（`IMPORT_PACKS` 只校验 `pack_id` 存在性，不做 schema
 * 校验），风格内容来自后端 —— 都不是本扩展能信任的输入。此前这些值被直接拼进
 * `innerHTML` 的模板字符串，于是 `"><img src=x onerror=...>` 会被当 HTML 解析，
 * **在扩展页面上下文里执行**（那里能读写 `chrome.storage` 与 `chrome.runtime`）。
 *
 * N2 修的是 popup 的输入面板、N98 修的是本页的 Pack 卡片，两次都是同类问题；
 * 步骤区/分支区当时不在排查范围里，所以留到了现在。
 *
 * 只转义五个字符就够。`&` 必须**先**处理，否则会把后面转出来的实体再转一遍
 * （`&lt;` 变成 `&amp;lt;`）。
 */
function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
const statusBar = document.getElementById('statusBar');

const backBtn = document.getElementById('backBtn');
const refreshBtn = document.getElementById('refreshBtn');
const newPackBtn = document.getElementById('newPackBtn');
const cancelBtn = document.getElementById('cancelBtn');
const deleteBtn = document.getElementById('deleteBtn');

/**
 * 编辑器里的「删除」按钮 —— **这条绑定此前根本不存在**。
 *
 * 修之前 `deleteBtn` 只出现在两处：取元素、`style.display = ...`。也就是说它被
 * 精心地显示/隐藏在正确的位置上，却从来没接过 click。用户在编辑 Pack 时点「删除」
 * 什么都不发生：不删、不确认、不提示、不报错。
 *
 * 为什么一直没人发现：列表卡片上那个删除按钮是**另一套实现**（`renderPack()` 里
 * 动态建的 `.delete-btn`，绑在 `deletePack`），它工作正常 —— 所以「Pack 删不掉」
 * 这个说法在绝大多数路径上都是错的，只有在编辑器里成立。
 *
 * 抓到它的是一次状态补全：2026-11-25 给全量交互测试加了 `packEditor/编辑已有`
 * 状态之后，它是唯一一条「DOM/快照/消息/弹窗/标签页全静默」的项。那一刻 blind
 * 说的不是「缺信号」，而是**它真的坏了**。
 */
deleteBtn.addEventListener('click', async () => {
  const id = currentEditingPack?.metadata?.pack_id;
  // 正常路径下按钮只会在编辑态显示（`pack ? inline-block : none`），
  // 但别让「显示逻辑」成为唯一的守卫：拿不到 id 就明说，而不是静默返回。
  if (!id) {
    updateStatus('没有正在编辑的 Pack，无法删除', 'error');
    return;
  }
  await deletePack(id);
});
const saveBtn = document.getElementById('saveBtn');

const exportAllBtn = document.getElementById('exportAllBtn');
const exportSelectedBtn = document.getElementById('exportSelectedBtn');
const importBtn = document.getElementById('importBtn');
const importFile = document.getElementById('importFile');
const importOptions = document.getElementById('importOptions');
const confirmImportBtn = document.getElementById('confirmImportBtn');

const packIdInput = document.getElementById('packId');
const packNameInput = document.getElementById('packName');
const packDescriptionInput = document.getElementById('packDescription');
const packCategorySelect = document.getElementById('packCategory');
const workflowJsonInput = document.getElementById('workflowJson');
const showJsonToggle = document.getElementById('showJsonToggle');
const stepsList = document.getElementById('stepsList');
const addStepBtn = document.getElementById('addStepBtn');

// P1-2（范例六）：版本只读展示 + 兼容性检查命令
const packVersionView = document.getElementById('packVersionView');
const compatTargetInput = document.getElementById('compatTarget');
const copyCompatCmdBtn = document.getElementById('copyCompatCmdBtn');
const compatCmdText = document.getElementById('compatCmdText');

// 状态
let currentEditingPack = null;
let cachedPacks = [];
let importFileData = null;
let currentSteps = [];  // 当前编辑的步骤列表
let selectedStepIndex = -1;  // 当前选中的步骤索引

// 条件类型配置
const CONDITION_TYPES = [
  { value: 'regex_match', label: '正则匹配', needsRegex: true },
  { value: 'contains', label: '包含文本', needsValue: true },
  { value: 'equals', label: '完全相等', needsValue: true },
  { value: 'exists', label: '字段存在', needsValue: false },
  { value: 'threshold', label: '数值阈值', needsValue: true }
];

// 步骤类型配置
const STEP_TYPES = [
  { value: 'local', label: '本地处理' },
  { value: 'analysis', label: 'AI 分析' },
  { value: 'generation', label: 'AI 生成' },
  { value: 'validation', label: '交叉验证' },
  { value: 'fusion', label: '智能融合' }
];

/**
 * 步骤级超时的安全下限（报告 §4.2 #7）。
 *
 * 「回复完成」的判据是正文连续稳定 8 秒（wait-policy.js STABLE_MS_DEFAULT = 8000），
 * 等待循环每 500ms 采样一次 ⇒ 8.5 秒才够完成一次「有新回复 → 稳定 8 秒 → 完成」。
 * 步骤 config.timeout 低于这个值会在稳定窗口结束前就超时，必然失败。
 */
const MIN_SAFE_STEP_TIMEOUT_MS = 8500;
const MIN_SAFE_STEP_TIMEOUT_HINT =
  '低于 8.5 秒将无法完成等待稳定（回复正文需连续 8 秒不变才判定完成）';

/**
 * 更新状态栏
 */
function updateStatus(text, type = 'normal') {
  statusBar.textContent = text;
  statusBar.className = 'status-bar';
  if (type === 'success') statusBar.classList.add('success');
  if (type === 'error') statusBar.classList.add('error');
}

// ========== P1-2 版本与兼容性检查（范例六） ==========

/** 新建 Pack 的默认版本。与 savePack 里的兜底值必须是同一个常量。 */
const DEFAULT_PACK_VERSION = '1.0.0';

/**
 * 把当前编辑对象的版本写进只读视图。
 *
 * 为什么单独一个函数而不是在 openEditor 里直接写：
 * 「新建 / 编辑已有 / 保存成功后」三条路径都会改变它，任何一条漏掉
 * 就会让界面显示上一个 Pack 的版本号 —— 那种错看起来完全正常。
 */
function syncVersionView() {
  if (!packVersionView) return;
  packVersionView.textContent = currentEditingPack?.metadata?.version || DEFAULT_PACK_VERSION;
}

/**
 * 拼出兼容性检查命令。
 *
 * 只拼字符串、不执行 —— 浏览器不能跑 shell（方案 §7 第 3 条）。
 * `--source` 用当前 Pack 的版本，`--target` 用界面上那个可改的输入框：
 * 目标版本是**用户要检查的对象**，不该由我们替他假设。
 *
 * @returns {string} 形如 `python3 -m ai_collab.cli pack check-compat --source 1.0.0 --target 2.0.0`
 */
function buildCompatCommand() {
  const source = (currentEditingPack?.metadata?.version || DEFAULT_PACK_VERSION).trim();
  const target = (compatTargetInput?.value || '').trim();
  return `python3 -m ai_collab.cli pack check-compat --source ${source} --target ${target}`;
}

/**
 * 复制兼容性检查命令（P1-2b / 台账 N220）。
 *
 * ## 为什么命令原文必须**常显**在页面上
 *
 * 扩展页读剪贴板要 `clipboardRead` 权限，manifest 里没有（也不该为了
 * 一条断言去加 —— 那是给测试放宽生产权限的反模式）。所以「复制成功」
 * 这件事本身在页面上是不可自证的：`writeText` resolve 了，也可能是空串。
 *
 * 因此把命令渲染进 `#compatCmdText`（等宽、可选中、`user-select: all`）：
 * 复制失败时用户仍能手动选中；而断言也能拿**同一份文本**核对，
 * 不必依赖剪贴板读回。
 *
 * ## 校验必须排在渲染**之前**（N220 负向要求逼出来的修正）
 *
 * 旧顺序是「先渲染命令区 → 再校验目标版本」。于是目标版本为空时，页面上会留下
 * 一条以 `--target ` 结尾的**坏命令**，同时状态栏在报错 —— 两处互相打脸，而
 * 用户手抄那行去粘，得到的是一句 CLI 报错。N220 的负向不只是「不复制空串」，
 * 还包括「别把无效命令摊在页面上让人抄」，所以顺序反过来：**没有有效命令，
 * 就不显示命令区**。
 *
 * 状态文案里刻意带上「没有目标版本就没有可执行的命令」：只说「请先填写目标版本」
 * 会让人以为是必填校验，而这里的事实是——目标版本是这条命令的**参数之一**，
 * 缺了它整条命令不成立。
 */
async function copyCompatCommand() {
  const target = (compatTargetInput?.value || '').trim();

  if (!target) {
    if (compatCmdText) {
      compatCmdText.hidden = true;
      compatCmdText.textContent = '';
    }
    updateStatus('请先填写目标版本，再复制命令（没有目标版本就没有可执行的命令）', 'error');
    compatTargetInput?.focus();
    return;
  }

  const cmd = buildCompatCommand();

  if (compatCmdText) {
    compatCmdText.textContent = cmd;
    compatCmdText.hidden = false;
  }

  try {
    await navigator.clipboard.writeText(cmd);
    // 提示里带**完整命令串**：剪贴板内容读不回来（无 clipboardRead），
    // 让 toast 与写入同源，才能用「页面 = toast = 剪贴板入参」三方比对来证明
    // 复制的是这条命令，而不是「点了没抛异常」（N220 方法论）。
    updateStatus(`已复制兼容性检查命令：${cmd}`, 'success');
  } catch (error) {
    // 没有 clipboard 权限 / 非安全上下文：如实说，并把命令留在页面上。
    console.warn('复制失败，命令已显示在页面上:', error);
    updateStatus(`复制失败（可手动选中下方命令）：${cmd}`, 'error');
  }
}

// ========== P1-1 直达导入 ==========

/**
 * 读 `?action=` 并执行对应动作（P1-1）。
 *
 * 目前只有 `import` 一个动作：`pack-editor.html?action=import` 打开即把
 * 导入区展开、并把焦点放在「导入 Pack」上 —— 用户下一步就是去选文件。
 *
 * 为什么不是「自动打开文件选择器」：`<input type=file>.click()` 必须由
 * 用户手势触发，页面加载时调用会被浏览器拦；即便能弹，直接弹系统对话框
 * 也是一种「替用户做决定」。展开 + 聚焦是可控且可测的落点。
 */
function applyActionFromQuery() {
  let action = '';
  try {
    action = new URLSearchParams(location.search).get('action') || '';
  } catch {
    action = '';
  }
  if (action !== 'import') return;

  importOptions?.classList.add('visible');
  setImportReady(false);
  updateStatus('请选择要导入的 JSON 文件（支持单个 Pack 或 { packs: [...] } 批量文件）');
  importBtn?.focus();
  importBtn?.scrollIntoView({ block: 'center' });
}

/**
 * 导入区的「可用状态」。
 *
 * 没选文件时确认按钮应当是**禁用**的：此前它是可点的，点了才在状态栏里
 * 说「请先选择文件」—— 一次点击换来一句本可以避免的报错，而且
 * `?action=import` 直达时页面会停在一个「看起来能点、点了就错」的按钮上。
 *
 * @param {boolean} ready
 */
function setImportReady(ready) {
  if (!confirmImportBtn) return;
  confirmImportBtn.disabled = !ready;
  confirmImportBtn.title = ready ? '' : '请先选择要导入的 JSON 文件';
}

/**
 * 加载 Pack 列表
 *
 * `prefix` 是给「这轮加载是某个动作的收尾」用的（N203）。
 *
 * ## 为什么要有这个参数，而不是在调用方 loadPacks 之后再写一句提示
 *
 * 原来的写法是 `updateStatus('保存成功!')` → `closeEditor()`（写「就绪」）
 * → `await loadPacks()`（写「加载中...」再写「已加载 N 个」）。三句都在同一轮里，
 * 浏览器只画最后一句 ⇒ **那句「保存成功!」一次都没到过屏幕**。
 *
 * 反过来「先 loadPacks 再写成功提示」也错：它会把「已加载 N 个」盖掉，
 * 而用户刚保存完，最想知道的恰恰是「它进列表了吗」。
 *
 * 所以两个事实必须合成**一句**、只写一次：`保存成功!，已加载 3 个 Pack`。
 * 判据也随之变得可测 —— 见 tests/pack-editor-guards.test.mjs：
 * 检查的是**最终**状态文本，而「最终文本是成功提示」等价于「它之后没人再覆盖」。
 *
 * @param {{prefix?: string}} [opts]
 */
async function loadPacks({ prefix = '' } = {}) {
  updateStatus('加载中...');

  try {
    const response = await chrome.runtime.sendMessage({ type: 'GET_ALL_PACKS' });

    if (response && response.packs) {
      cachedPacks = response.packs;
      renderPackList(cachedPacks);
      // H-06（2026-11-29）：GET_ALL_PACKS 回执带 duplicates（storage 里曾有几条
      // 同 id 被折叠）。此前 loadPacks 只取 packs，把这条信号整个丢掉——用户以为
      // 一直只有一份，而 storage 里其实躺着重复条目（popup 早就在讲这件事，
      // editor 漏了）。这里补一句，与 popup 的口径对齐。
      const dups = Array.isArray(response.duplicates) ? response.duplicates : [];
      const dedupNote = dups.length
        ? `（${dups.length} 条同 id 重复已折叠：${[...new Set(dups)].join('、')}）`
        : '';
      updateStatus(`${prefix}已加载 ${cachedPacks.length} 个 Pack${dedupNote}`, 'success');
    } else {
      renderEmptyState();
      updateStatus('暂无 Pack', 'error');
    }
  } catch (error) {
    console.error('Load packs error:', error);
    renderEmptyState();
    updateStatus('加载失败: ' + error.message, 'error');
  }
}

/**
 * 渲染 Pack 列表
 */
function renderPackList(packs) {
  packList.innerHTML = '';

  if (packs.length === 0) {
    renderEmptyState();
    return;
  }

  packs.forEach(pack => {
    const card = createPackCard(pack);
    packList.appendChild(card);
  });
}

/**
 * 渲染空状态
 */
function renderEmptyState() {
  packList.innerHTML = `
    <div class="empty-state">
      <p>暂无 Pack</p>
      <p>点击 "新建" 创建第一个 Pack</p>
    </div>
  `;
}

/**
 * 创建 Pack 卡片元素
 */
function createPackCard(pack) {
  const meta = pack.metadata || {};
  // 只认 metadata.pack_id 一条轨道（pack.pack_id 是后端形状的顶层轨道，
  // 导入侧已收口不认；这里若继续回退，会把不合法的包显示成可编辑）。
  const packId = meta.pack_id;
  const isDefault = pack.isDefault;

  // H-06（2026-11-29）：缺 metadata.pack_id 的是旧版 IMPORT 的顶层 pack_id 残留
  // （不可执行、DELETE_PACK 也匹配不到的僵尸数据）。后台已给它打了
  // unrecognized:true，此前编辑器照样把它渲染成普通可编辑卡片——用户点进去
  // 编辑/删除都匹配不到，困惑却无从得知原因。popup 早已标注，editor 对齐。
  const unrecognized = !packId;

  const card = document.createElement('div');
  card.className = unrecognized ? 'pack-card pack-unrecognized' : 'pack-card';
  card.dataset.packId = packId;
  if (unrecognized) card.dataset.unrecognized = 'true';

  // N93：自定义 Pack 带勾选框，「导出选中」才有真实的选中集合。
  // 默认 Pack 不允许导出（与既有 getSelectedPackIds 的口径一致），勾选框置灰说明原因。
  const select = document.createElement('input');
  select.type = 'checkbox';
  select.className = 'pack-select';
  select.dataset.testid = `pack-select-${packId}`;
  select.disabled = !!isDefault;
  select.title = isDefault ? '默认 Pack 不参与「导出选中」' : '勾选后可「导出选中」';
  // 点勾选框不该顺带触发编辑/删除
  select.addEventListener('click', (e) => e.stopPropagation());

  // N98：这里原来是 innerHTML 拼 pack_name/description —— 与 popup 的 N2 同类注入面
  // （Pack 作者可控文本被当 HTML 解析）。一律 DOM 构建，文本只走 textContent。
  const info = document.createElement('div');
  info.className = 'pack-info';

  const title = document.createElement('h2');
  title.textContent =
    meta.pack_name || meta.name || packId ||
    `旧格式 Pack（${pack.pack_id || '无 id'}）`;
  const desc = document.createElement('p');
  desc.textContent = meta.description || '无描述';
  const badge = document.createElement('span');
  badge.className = `pack-badge ${isDefault ? 'default' : 'user'}`;
  badge.textContent = isDefault ? '默认' : '自定义';
  info.append(title, desc, badge);
  if (unrecognized) {
    const warnEl = document.createElement('p');
    warnEl.className = 'pack-warn';
    warnEl.textContent =
      '⚠️ 无法识别（旧格式残留，缺 metadata.pack_id）：不可执行、不可删除，数据已保留';
    info.append(warnEl);
  }

  const actions = document.createElement('div');
  actions.className = 'pack-actions';

  // N163①：先放「删除」，再放「编辑」—— 让「编辑」永远贴着卡片右边界。
  //
  // 反过来的顺序（编辑在前）会造成：只有「编辑」的卡操作列宽 60，两按钮卡宽 128，
  // 而 `.pack-info { flex: 1 }` 把操作列一路推到右边 ⇒ 两种卡的「编辑」左右错开
  // **68px**（= 删除 60 + 间距 8）。同一个功能的按钮不在同一列，看着像两个层级。
  // 2026-11-25 用真页面渲染四版比过：换序是唯一「默认包外观不变、且不挤压文字区」的改法。
  //
  // ⚠️ 别用 CSS `order` 反转：那会让 Tab 顺序与视觉顺序相反（从右往左跳），
  //    比现在更糟。顺序在 DOM 里定，代价是键盘用户先停在「删除」上。
  const delBtnEl = isDefault ? null : document.createElement('button');
  if (delBtnEl) {
    delBtnEl.className = 'delete-btn';
    delBtnEl.textContent = '删除';
    actions.append(delBtnEl);
  }

  const editBtnEl = document.createElement('button');
  editBtnEl.className = 'edit-btn';
  editBtnEl.textContent = '编辑';
  actions.append(editBtnEl);

  card.append(select, info, actions);

  // 编辑按钮事件
  const editBtn = card.querySelector('.edit-btn');
  editBtn.addEventListener('click', () => openEditor(pack));

  // 删除按钮事件
  const deleteBtnEl = card.querySelector('.delete-btn');
  if (deleteBtnEl) {
    deleteBtnEl.addEventListener('click', () => deletePack(packId));
  }

  return card;
}

/**
 * 打开编辑器
 */
function openEditor(pack = null) {
  editorSection.classList.add('visible');
  packListSection.style.display = 'none';
  clearDirty(); // 刚打开时没有「未保存的改动」

  if (pack) {
    currentEditingPack = pack;
    populateForm(pack);
    packIdInput.disabled = true; // 已有 Pack 不能修改 ID
    deleteBtn.style.display = pack.isDefault ? 'none' : 'inline-block';
    updateStatus(`编辑: ${pack.metadata?.pack_name || pack.pack_id}`);
  } else {
    currentEditingPack = null;
    clearForm();
    packIdInput.disabled = false;
    deleteBtn.style.display = 'none';
    updateStatus('新建 Pack');
  }

  // P1-2：版本视图跟着当前编辑对象走。放在两个分支之后统一同步一次 ——
  // 任何一条路径漏掉，界面上就会显示上一个 Pack 的版本号（看起来完全正常）。
  syncVersionView();
}

/**
 * 关闭编辑器
 */
function closeEditor() {
  editorSection.classList.remove('visible');
  packListSection.style.display = 'block';
  clearForm();
  currentEditingPack = null;
  clearDirty();
  syncVersionView();
  updateStatus('就绪');
}

/**
 * 填充表单
 */
function populateForm(pack) {
  const meta = pack.metadata || {};

  packIdInput.value = meta.pack_id || '';
  // meta.name 是幽灵字段：PackMetadata（schema_v2.py:77）只有 pack_name，
  // 语料 23 个 JSON 里 metadata.name 出现 0 次，任何写入方都只写 pack_name。
  // 留着只会把一套不存在的协议继续描述下去。
  packNameInput.value = meta.pack_name || '';
  packDescriptionInput.value = meta.description || '';
  packCategorySelect.value = meta.type || 'custom';

  // Workflow - 使用可视化编辑器
  const workflow = pack.workflow || { steps: [] };
  currentSteps = workflow.steps || [];
  // ★ 2026-12-18：把完整 workflow 先写进 JSON textarea 作为基底。
  //   syncStepsToJson() 只更新 steps，其余 workflow 顶层字段（如
  //   max_parallel_steps / allow_parallel / 自定义 meta）必须从一开始就在
  //   基底里，否则可视化保存时会被 `{ steps }` 抹掉。
  //   同时避免新建 Pack 时沿用上一个 Pack 残留的 textarea 内容。
  workflowJsonInput.value = JSON.stringify({ ...workflow, steps: currentSteps }, null, 2);
  renderSteps();
  selectedStepIndex = -1;
}

/**
 * 清空表单
 */
function clearForm() {
  packIdInput.value = '';
  packNameInput.value = '';
  packDescriptionInput.value = '';
  packCategorySelect.value = 'custom';

  // 初始化默认步骤
  // ★ 2026-12-18：默认步骤必须带执行器认识的 prompt_template / output_field
  //   （与导入 Pack 的步骤结构一致），否则新建后直接保存会留下空提示词步骤。
  currentSteps = [
    {
      id: 'step1',
      name: 'AI 查询',
      type: 'analysis',
      output_field: 'step1_output',
      prompt_template: '{{prompt}}',
      branches: [],
      config: {}
    }
  ];
  workflowJsonInput.value = JSON.stringify({ steps: currentSteps }, null, 2);
  renderSteps();
  selectedStepIndex = -1;
}

/**
 * 保存 Pack
 */
async function savePack(event) {
  event.preventDefault();

  // 使用新的验证功能
  const validation = validatePack();
  if (!validation.valid) {
    showValidationErrors(validation.errors);
    return;
  }

  const packId = packIdInput.value.trim();
  const packName = packNameInput.value.trim();
  const packDescription = packDescriptionInput.value.trim();
  const packCategory = packCategorySelect.value;

  // 使用可视化编辑器的步骤数据（或 JSON textarea）
  // ★ 2026-12-18：保存必须基于原 Pack 做合并，不能从零重建：
  //   界面没展示的顶层字段（domain/quality_metrics/system_prompt…）、
  //   metadata 额外字段、workflow 顶层字段与步骤额外字段都要原样保留。
  let parsedWorkflow = null;
  try {
    const parsed = JSON.parse(workflowJsonInput.value);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      parsedWorkflow = parsed;
    }
  } catch {
    // 下面按模式分别处理：JSON 模式报格式错误；可视化模式回退原 workflow。
  }

  let workflow;
  if (showJsonToggle.checked) {
    if (!parsedWorkflow) {
      updateStatus('Workflow JSON 格式错误', 'error');
      return;
    }
    workflow = parsedWorkflow;
  } else {
    const baseWorkflow =
      currentEditingPack?.workflow &&
      typeof currentEditingPack.workflow === 'object' &&
      !Array.isArray(currentEditingPack.workflow)
        ? currentEditingPack.workflow
        : {};
    // textarea 在打开/新增时已同步为原 workflow（或最小结构），只更新 steps；
    // 若 textarea 被改坏则退回原 workflow，至少不丢未展示字段。
    workflow = { ...(parsedWorkflow || baseWorkflow), steps: currentSteps };
  }

  // 构建 Pack 数据
  const basePack =
    currentEditingPack && typeof currentEditingPack === 'object'
      ? currentEditingPack
      : {};
  const baseMetadata =
    basePack.metadata && typeof basePack.metadata === 'object'
      ? basePack.metadata
      : {};
  const effectivePackId = currentEditingPack?.metadata?.pack_id || packId;
  const packData = {
    ...basePack,
    metadata: {
      ...baseMetadata,
      pack_id: effectivePackId,
      pack_name: packName,
      version: baseMetadata.version || '1.0.0',
      type: packCategory,
      description: packDescription
    },
    workflow: workflow
  };

  updateStatus('保存中...');

  try {
    const messageType = currentEditingPack ? 'UPDATE_PACK' : 'CREATE_PACK';
    const response = await chrome.runtime.sendMessage({
      type: messageType,
      packId: currentEditingPack?.metadata?.pack_id || packId,
      packData: packData
    });

    if (response.success) {
      clearDirty();
      // N203：成功提示与「已加载 N 个」必须合成一句（见 loadPacks 的 prefix 注释）
      closeEditor();
      await loadPacks({ prefix: '保存成功!，' });
    } else {
      updateStatus('保存失败: ' + response.error, 'error');
    }
  } catch (error) {
    console.error('Save pack error:', error);
    updateStatus('保存失败: ' + error.message, 'error');
  }
}

/**
 * 删除 Pack
 */
async function deletePack(packId) {
  if (!confirm(`确定要删除 Pack "${packId}" 吗？`)) {
    return;
  }

  updateStatus('删除中...');

  try {
    const response = await chrome.runtime.sendMessage({
      type: 'DELETE_PACK',
      packId: packId
    });

    if (response.success) {
      // N203：同 savePack —— 单独一句会被 closeEditor/loadPacks 在同一轮里盖掉
      closeEditor();
      await loadPacks({ prefix: '删除成功!，' });
    } else {
      updateStatus('删除失败: ' + response.error, 'error');
    }
  } catch (error) {
    console.error('Delete pack error:', error);
    updateStatus('删除失败: ' + error.message, 'error');
  }
}

/**
 * 导出全部 Pack
 */
async function exportAllPacks() {
  updateStatus('导出中...');

  try {
    const response = await chrome.runtime.sendMessage({ type: 'EXPORT_PACKS' });

    if (response.success) {
      downloadJSON(response.data, `prompt-packs-${new Date().toISOString().split('T')[0]}.json`);
      updateStatus('导出成功!', 'success');
    } else {
      updateStatus('导出失败: ' + response.error, 'error');
    }
  } catch (error) {
    console.error('Export error:', error);
    updateStatus('导出失败: ' + error.message, 'error');
  }
}

/**
 * 导出选中 Pack
 */
async function exportSelectedPacks() {
  const selectedPacks = getSelectedPackIds();

  if (selectedPacks.length === 0) {
    updateStatus('请先选择 Pack', 'error');
    return;
  }

  updateStatus(`导出 ${selectedPacks.length} 个 Pack...`);

  try {
    const response = await chrome.runtime.sendMessage({
      type: 'EXPORT_PACKS',
      packIds: selectedPacks
    });

    if (response.success) {
      downloadJSON(response.data, `selected-packs-${new Date().toISOString().split('T')[0]}.json`);
      // P1-5：此前只有一句「导出成功!」—— 用户勾了三个包，导完不知道
      // 到底是哪三个进了文件；勾选状态倒是留着，但没有一句把「文件内容」
      // 和「你勾的那几个」对上。这里把 id 列出来。
      updateStatus(
        `导出成功：已导出 ${selectedPacks.length} 个（${selectedPacks.join('、')}）`,
        'success',
      );
    } else {
      updateStatus('导出失败: ' + response.error, 'error');
    }
  } catch (error) {
    console.error('Export error:', error);
    updateStatus('导出失败: ' + error.message, 'error');
  }
}

/**
 * 获取选中的 Pack IDs
 */
function getSelectedPackIds() {
  // N93：此前这里是占位实现——无视用户选择，直接返回**全部**自定义 Pack，
  // 而按钮文案承诺的是「选中」。现在读列表里的勾选框，只导出真正勾上的。
  const checked = packList.querySelectorAll('.pack-select:checked');
  const ids = [];
  for (const box of checked) {
    const card = box.closest('.pack-card');
    const id = card?.dataset.packId;
    if (id) ids.push(id);
  }
  return ids;
}

/**
 * 下载 JSON 文件
 */
function downloadJSON(data, filename) {
  const blob = new Blob([data], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';

  // 加固写法（不是修 bug —— 老写法在本机实测**能下载**，A/B 对照见
  // RESULT-P1-PACK-2026-11-27.md §5）：
  //   ① 锚点挂进文档再点：游离节点的下载行为在 Chromium 各版本间不保证；
  //   ② revoke 延后，不在 `click()` 同一帧里撤销，避免「下载还没开始就被取消」。
  // 这两点在 Chrome 147 上没造成故障，但都是官方文档里推荐的做法，成本为零。
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * 处理文件上传
 */
function handleFileUpload(event) {
  const file = event.target.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = (e) => {
    try {
      const content = e.target.result;
      // 只验语法：是不是 JSON。
      //
      // 「什么算 Pack」**只有后台一个判定方**（IMPORT_PACKS 处理器），
      // 它两种形状都收：`{packs:[...]}` 与单个 Pack（`{metadata:{...}}`）。
      //
      // 2026-10-26 排演实测：前端此前**比后台更严**——只认 `{packs:[...]}`，
      // 于是外部用户照着指南导入 packs/examples/external-user-smoke.json
      // （单个 Pack）时，前端直接报「文件格式错误: 无效的 Pack 导入格式」，
      // 连「合并 / 覆盖」都出不来 ⇒ 指南的第 4 步走不通。
      //
      // 前端多一道闸 = 两个判定方 = 迟早漂移。前端只做语法检查，
      // 语义（这文件里有没有 Pack）交给后台判定。
      const data = JSON.parse(content);
      if (!data || typeof data !== 'object') {
        throw new Error('无效的 Pack 导入格式');
      }
      importFileData = content;
      importOptions.classList.add('visible');
      setImportReady(true);
      updateStatus(`已选择文件: ${file.name}`);
    } catch (error) {
      // P1-4：前端只能判「这不是合法 JSON」，属于「文件畸形」这一类；
      // 词表与后台保持一致（见 classifyImportError），否则同一个文件
      // 在前端和后台会被叫成两种病。
      updateStatus(`导入失败（文件畸形）：文件格式错误 —— ${file.name} 不是合法的 JSON（${error.message}）`, 'error');
      importFileData = null;
      setImportReady(false);
    }
  };
  reader.readAsText(file);
}

/**
 * 给导入失败分类（P1-4）。
 *
 * ## 为什么要分类，而不是照抄第一条 error
 *
 * 此前失败分支只显示 `errors[0].error`：选错文件、缺字段、重复导入
 * 三类完全不同的处境，用户看到的都是一句「导入失败: xxx」。
 * 处置方式却完全不同 —— 畸形要换文件，缺字段要改文件，重复则是
 * **什么都不用做**（东西已经在里面了）。把三种混成一种，等于让用户
 * 自己猜该干嘛。
 *
 * 判据取自后台的**既有文案**（`IMPORT_PACKS` 的 sendResponse），
 * 不新增协议：协议一多就会出现「后台改了文案、前端分类失效」的静默漂移。
 * 认不出来的一律归 `unknown`，不硬塞进三分类 —— 猜错比不分类更坏。
 *
 * ## 诚实说明：`duplicate` 这一支按当前后台**走不到**
 *
 * 后台把「已存在」单独放进 `skipped`（那是正常结果，不是失败），
 * 只有 `errors` 才进本函数。所以现在的失败汇总实际只会出现
 * **文件畸形 / 缺字段 / 其他失败**三种标签，真机上造不出「重复失败」。
 *
 * 保留这一支是防御：将来若有后台版本把重复塞进 `errors`，用户至少能看到
 * 「重复」而不是「其他失败」。**但凡要做 PACK-04 的断言，不许拿它凑三类**——
 * 走查里只有 04a/04b 两条，就是这个原因。
 *
 * @param {string} message 后台回的 error 文案
 * @returns {'malformed'|'missing-field'|'duplicate'|'unknown'}
 */
function classifyImportError(message) {
  const text = String(message || '');
  if (/没有找到任何 Pack|不是合法的? ?JSON|Unexpected token|JSON/i.test(text)) return 'malformed';
  if (/缺少/.test(text)) return 'missing-field';
  if (/已存在|重复/.test(text)) return 'duplicate';
  return 'unknown';
}

/** 分类 → 给人看的标签。顺序即展示顺序（先文件本身，再内容，最后重复）。 */
const IMPORT_ERROR_LABELS = [
  ['malformed', '文件畸形'],
  ['missing-field', '缺字段'],
  ['duplicate', '重复'],
  ['unknown', '其他失败'],
];

/**
 * 把一组 errors 渲染成「分类 + 计数 + 举例」的一句话。
 *
 * @param {Array<{error: string}>} errors
 * @returns {string} 空数组时返回空串
 */
function summarizeImportErrors(errors) {
  if (!errors?.length) return '';
  const buckets = new Map();
  for (const item of errors) {
    const kind = classifyImportError(item?.error);
    if (!buckets.has(kind)) buckets.set(kind, []);
    buckets.get(kind).push(String(item?.error || '未说明原因'));
  }
  return IMPORT_ERROR_LABELS.filter(([kind]) => buckets.has(kind))
    .map(([kind, label]) => {
      const list = buckets.get(kind);
      const sample = list[0];
      const more = list.length > 1 ? ` 等 ${list.length} 项` : '';
      return `${label}${more}（${sample}）`;
    })
    .join('；');
}

/**
 * 确认导入
 *
 * ## 状态栏必须同时说清「进来几个 / 没进来几个 / 为什么」
 *
 * 修复前只有两条分支：`imported.length > 0` 报成功数，否则报 errors[0]。
 * 于是「2 个里 1 个成功、1 个已存在」只显示「导入成功: 2 个 Pack」——
 * 已存在那个**无声消失**（走查 T3 实测：状态栏报 2 个成功，storage 里其实是
 * 1 条新增 + 1 条同 id 重复，因为当时的「合并」是「再塞一份」）。
 *
 * 现在后台把三种结果分开返回：imported / skipped（已存在，不是失败）/
 * errors（真的进不来）。这里合并成一句话，并区分「没有新增」与「导入失败」——
 * 用户重复导入同一个文件是**常见且正常**的操作，不该被报成失败。
 */
async function confirmImport() {
  if (!importFileData) {
    updateStatus('请先选择文件', 'error');
    return;
  }

  const mergeStrategy = document.querySelector('input[name="mergeStrategy"]:checked').value;

  updateStatus('导入中...');

  try {
    const response = await chrome.runtime.sendMessage({
      type: 'IMPORT_PACKS',
      jsonData: importFileData,
      mergeStrategy: mergeStrategy
    });

    const imported = response?.imported || [];
    const skipped = response?.skipped || [];
    const errors = response?.errors || [];
    const folded = response?.foldedDuplicates || [];

    const parts = [];
    if (imported.length) parts.push(`导入成功: ${imported.length} 个 Pack`);
    if (skipped.length) {
      parts.push(`跳过 ${skipped.length} 个（${skipped[0].reason}${skipped.length > 1 ? ' 等' : ''}）`);
    }
    if (errors.length) {
      parts.push(`失败 ${errors.length} 个（${errors[0].error}${errors.length > 1 ? ' 等' : ''}）`);
    }
    if (folded.length) {
      parts.push(`另折叠了 ${folded.length} 条历史重复条目`);
    }

    const closePanel = () => {
      importOptions.classList.remove('visible');
      importFileData = null;
      importFile.value = '';
      setImportReady(false);
    };

    if (imported.length > 0) {
      closePanel();
      // 先刷新列表，**再**报导入结果。
      //
      // 2026-10-26 排演实测：此前是先报「导入成功: N 个 Pack」、
      // 然后 loadPacks() 把状态栏改写成「已加载 N 个 Pack」⇒
      // 指南承诺的成功标志「导入成功: 1 个 Pack」**一闪就没了**，
      // 外部用户停下来看状态栏时看到的是「已加载 1 个 Pack」——
      // 这句话既没说导入成功，也没说导入的是哪个。
      await loadPacks();
      updateStatus(parts.join('；'), skipped.length || errors.length ? 'normal' : 'success');
    } else if (skipped.length > 0) {
      // 全是已存在：不是失败，是「你导的东西已经在了」
      closePanel();
      await loadPacks();
      updateStatus(parts.join('；'), 'normal');
    } else {
      // 一个都没进来，且不是「已存在」⇒ 真的是失败。
      // P1-4：不再只抄第一条，按「文件畸形 / 缺字段 / 重复」分类说清。
      const summary = summarizeImportErrors(errors) || '未说明原因';
      updateStatus(`导入失败：${summary}`, 'error');
      setImportReady(false);
    }
  } catch (error) {
    console.error('Import error:', error);
    updateStatus('导入失败: ' + error.message, 'error');
  }
}

// ========== 事件监听 ==========

/**
 * 返回设置页（N117）
 *
 * 按钮文案是「← 返回」，用户预期是回到列表/设置页，此前实现却是 `window.close()` ——
 * 从设置页点进来的人，点完「返回」窗口直接没了，还得重新点开。文案承诺什么就做什么。
 *
 * 拿不到当前 tab（例如被别的窗口托管）时降级为关闭：有出口总比按钮没反应好。
 *
 * P0-2：从**弹窗**进来的不适用这条。弹窗点完「管理 Pack」就失焦关闭了，
 * 没有可返回的页面 —— 此时把人送到设置页是无中生有的跳转。
 * 来源由 `?from=` 决定，按钮文案随来源变（「完成」/「返回设置」），
 * 两个函数都放在 page-nav.js 里，避免和 style-editor 各写一份。
 */
async function goBackToSettings() {
  try {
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
 * 按来源配置「返回」按钮（P0-2）。
 *
 * 文案与行为必须一起改：只改文案（永远写「返回设置」）会让弹窗来源的用户
 * 被莫名送到设置页；只改行为（永远关闭）会让设置页来源的用户丢掉当前页面。
 *
 * 默认 `settings`：没有 `?from=` 的旧链接（书签、右键「选项」、历史记录）
 * 行为一律不变。
 */
function applyBackTarget() {
  if (!backBtn) return;
  const from = globalThis.PageNav?.getFrom?.() ?? 'settings';
  backBtn.textContent = from === 'popup' ? '完成' : '← 返回设置';
  backBtn.title = from === 'popup' ? '关闭本页（从弹窗打开，无来源页可返回）' : '返回设置页';
  return from;
}

/**
 * 未保存改动追踪（N115）
 *
 * 此前编辑器没有任何 dirty 概念：改了名字点「← 返回」，页面直接关闭，改动无声消失。
 * 这里用最朴素的办法 —— 任何输入/改动都置脏，保存成功或进出编辑器时清零。
 * 不做深比较：漏报（该问却没问）比误报（多问一句）贵得多。
 */
let formDirty = false;
function markDirty() {
  formDirty = true;
}
function clearDirty() {
  formDirty = false;
}

/** 离开编辑器前统一走这里：脏了先问一句。返回 true 表示可以走。 */
function confirmLeaveIfDirty() {
  if (!formDirty) return true;
  const ok = confirm('有未保存的修改，确定离开？离开后这些修改会丢失。');
  if (ok) clearDirty();
  return ok;
}

// P0-2：先按来源把按钮文案定下来，再等用户点。
const editorFrom = applyBackTarget();

// P0-3：登记自己在哪个 tab，让「返回设置」能找回设置页那个页面。
globalThis.PageNav?.registerSelf?.();

backBtn.addEventListener('click', async () => {
  if (!confirmLeaveIfDirty()) return;
  // 弹窗来源没有来源页，`leaveEditor` 走「关掉当前 tab」；其余回设置页。
  // 统一走 PageNav，避免这里和 style-editor 各自维护一份分支。
  if (globalThis.PageNav?.leaveEditor) {
    await globalThis.PageNav.leaveEditor(editorFrom);
    return;
  }
  await goBackToSettings();
});

refreshBtn.addEventListener('click', async () => {
  updateStatus('刷新中...');
  // 2026-11-25 走查：这里此前直接 `await sendMessage` 再看都不看就 loadPacks()。
  // 后台 REFRESH_PACKS 会回 `{ success:false, error }`，SW 抛错时则 reject ——
  // 两种失败都让状态条**永远停在「刷新中...」**，用户点第二次也不知道发生了什么。
  // 同一件事在设置页（settings.js 的检查重复入口）是看回执的，两处不一致。
  try {
    const response = await chrome.runtime.sendMessage({ type: 'REFRESH_PACKS' });
    if (response && response.success === false) {
      updateStatus('刷新失败: ' + (response.error || '后台未说明原因'), 'error');
      return;
    }
  } catch (error) {
    console.error('Refresh packs error:', error);
    updateStatus('刷新失败: ' + error.message, 'error');
    return;
  }
  await loadPacks();
});

newPackBtn.addEventListener('click', () => openEditor());
cancelBtn.addEventListener('click', closeEditor);
packForm.addEventListener('submit', savePack);

// N115：任何输入/改动都算「有未保存的修改」。用捕获阶段挂在表单上，
// 步骤区、分支区、正则区里的控件全是它的后代，一处监听覆盖全部。
// 程序化赋值（populateForm / clearForm）不触发 input 事件，所以不会误置脏。
for (const evt of ['input', 'change']) {
  packForm.addEventListener(evt, markDirty, true);
}

exportAllBtn.addEventListener('click', exportAllPacks);
exportSelectedBtn.addEventListener('click', exportSelectedPacks);
importBtn.addEventListener('click', () => importFile.click());
importFile.addEventListener('change', handleFileUpload);
confirmImportBtn.addEventListener('click', confirmImport);
copyCompatCmdBtn?.addEventListener('click', copyCompatCommand);

// 初始化
setImportReady(false); // 没选文件时「确认导入」不该是可点的
syncVersionView();     // 新建态先显示默认版本，别留一个「—」
loadPacks().then(() => {
  // P1-1：`?action=import` 要在列表加载完之后再执行 ——
  // loadPacks 会把状态栏改写成「已加载 N 个 Pack」，先执行的话
  // 「请选择要导入的 JSON 文件」这句引导会被它盖掉。
  applyActionFromQuery();
});

// ========== 可视化步骤编辑 ==========

/**
 * 渲染步骤列表
 */
function renderSteps() {
  stepsList.innerHTML = '';

  if (currentSteps.length === 0) {
    stepsList.innerHTML = `
      <div class="empty-state" style="padding: 20px; text-align: center; color: var(--pp-text-dim);">
        <p>暂无步骤</p>
        <p style="font-size: 12px;">点击 "+ 添加步骤" 开始配置</p>
      </div>
    `;
    return;
  }

  currentSteps.forEach((step, index) => {
    const stepCard = createStepCard(step, index);
    stepsList.appendChild(stepCard);
  });

  // 同步到 JSON textarea
  syncStepsToJson();
}

/**
 * 创建步骤卡片
 */
function createStepCard(step, index) {
  const card = document.createElement('div');
  card.className = `step-item ${selectedStepIndex === index ? 'selected' : ''}`;
  card.dataset.stepIndex = index;

  const stepTypeLabel = STEP_TYPES.find(t => t.value === step.type)?.label || step.type;
  const rawTimeout = Number(step?.config?.timeout);
  const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : null;
  const timeoutSec = timeoutMs !== null ? String(timeoutMs / 1000) : '';
  const timeoutTooShort = timeoutMs !== null && timeoutMs < MIN_SAFE_STEP_TIMEOUT_MS;

  card.innerHTML = `
    <div class="step-header">
      <span class="step-name">${esc(step.name || step.id)}</span>
      <span class="step-type-badge">${esc(stepTypeLabel)}</span>
    </div>
    <div class="step-fields">
      <input type="text" class="field-input step-id-input" placeholder="步骤 ID" value="${esc(step.id)}" data-step="${index}" data-field="id">
      <input type="text" class="field-input step-name-input" placeholder="步骤名称" value="${esc(step.name || '')}" data-step="${index}" data-field="name">
      <select class="field-input step-type-select" data-step="${index}" data-field="type">
        ${STEP_TYPES.map(t => `<option value="${t.value}" ${step.type === t.value ? 'selected' : ''}>${t.label}</option>`).join('')}
      </select>
      <input type="text" class="field-input step-output-input" placeholder="输出字段" value="${esc(step.output_field || '')}" data-step="${index}" data-field="output_field">
      <input type="text" class="field-input step-output-label-input" placeholder="产出显示名（可选，例如：回显结果）" aria-label="产出显示名" value="${esc(step.output_label || '')}" data-step="${index}" data-field="output_label">
      <textarea class="field-input step-prompt-input" rows="2" placeholder="提示词模板（支持 {{prompt}} 等变量）" aria-label="提示词模板" data-step="${index}" data-field="prompt_template">${esc(step.prompt_template || '')}</textarea>
      <div class="step-timeout-row">
        <input type="number" class="field-input step-timeout-input" min="0" step="0.5" inputmode="decimal"
          placeholder="等待回复超时（秒，可选）" aria-label="等待回复超时（秒）"
          value="${esc(timeoutSec)}" data-step="${index}" data-timeout-input>
        <span class="step-timeout-hint form-hint" data-timeout-hint="${index}" ${timeoutTooShort ? '' : 'hidden'}>${MIN_SAFE_STEP_TIMEOUT_HINT}；留空按站点底线/设置页</span>
      </div>
    </div>
    <div class="branch-config">
      <div class="branch-header">
        <span class="branch-title">🔀 分支条件 (${step.branches?.length || 0})</span>
        <button class="add-branch-btn" data-add-branch="${index}">+ 添加分支</button>
      </div>
      <div id="branches-${index}">
        ${(step.branches || []).map((b, bi) => createBranchItem(index, bi, b)).join('')}
      </div>
    </div>
    <div class="step-footer">
      <select class="field-input step-next-step-select" data-step="${index}" data-field="next_step">
        <option value="">顺序执行</option>
        <option value="end" ${step.next_step === 'end' ? 'selected' : ''}>结束流程</option>
        ${currentSteps.map(s => `<option value="${esc(s.id)}" ${step.next_step === s.id ? 'selected' : ''}>跳转: ${esc(s.name || s.id)}</option>`).join('')}
      </select>
      <select class="field-input step-on-error-select" data-step="${index}" data-field="on_error">
        <option value="">无错误处理</option>
        ${currentSteps.map(s => `<option value="${esc(s.id)}" ${step.on_error === s.id ? 'selected' : ''}>错误: ${esc(s.name || s.id)}</option>`).join('')}
      </select>
      <button class="branch-btn delete-step-btn" data-delete-step="${index}">删除步骤</button>
    </div>
  `;

  return card;
}

/**
 * 创建分支条件 UI
 */
function createBranchItem(stepIndex, branchIndex, branch) {
  const conditionTypeLabel = CONDITION_TYPES.find(c => c.value === branch.condition_type)?.label || branch.condition_type;
  const needsRegex = branch.condition_type === 'regex_match';
  const needsValue = ['contains', 'equals', 'threshold'].includes(branch.condition_type);

  return `
    <div class="branch-item" id="branch-${stepIndex}-${branchIndex}" data-step="${stepIndex}" data-branch="${branchIndex}">
      <div class="branch-row">
        <select class="branch-select condition-type-select" data-step="${stepIndex}" data-branch="${branchIndex}" data-field="condition_type">
          ${CONDITION_TYPES.map(c => `<option value="${c.value}" ${branch.condition_type === c.value ? 'selected' : ''}>${c.label}</option>`).join('')}
        </select>
        <select class="branch-select target-step-select" data-step="${stepIndex}" data-branch="${branchIndex}" data-field="target_step">
          ${currentSteps.map(s => `<option value="${esc(s.id)}" ${branch.target_step === s.id ? 'selected' : ''}>→ ${esc(s.name || s.id)}</option>`).join('')}
        </select>
        <button class="branch-btn delete-branch-btn" data-step="${stepIndex}" data-branch="${branchIndex}">删除</button>
      </div>
      ${needsValue ? `
        <div class="branch-row">
          <input type="text" class="branch-input condition-value-input" placeholder="匹配值" value="${esc(branch.condition_value || '')}" data-step="${stepIndex}" data-branch="${branchIndex}" data-field="condition_value">
          <label style="font-size: 12px; color: var(--pp-text-dim); display: flex; align-items: center; gap: 4px;">
            <input type="checkbox" class="negate-checkbox" ${branch.negate ? 'checked' : ''} data-step="${stepIndex}" data-branch="${branchIndex}" data-field="negate">
            否定
          </label>
        </div>
      ` : ''}
      ${needsRegex ? `
        <div class="regex-config">
          <div class="regex-row">
            <input type="text" class="branch-input regex-pattern" placeholder="正则模式 (如: ^SUCCESS:|完成)"
              value="${esc(branch.regex_config?.pattern || '')}"
              data-step="${stepIndex}" data-branch="${branchIndex}" data-regex="pattern">
            <input type="text" class="branch-input regex-flags" placeholder="标志" value="${esc(branch.regex_config?.flags || 'i')}"
              data-step="${stepIndex}" data-branch="${branchIndex}" data-regex="flags">
            <button class="regex-test-btn" data-step="${stepIndex}" data-branch="${branchIndex}">测试</button>
          </div>
          <div class="regex-test-result" id="regex-result-${stepIndex}-${branchIndex}">
            <input type="text" class="regex-test-input" placeholder="输入测试文本..." data-step="${stepIndex}" data-branch="${branchIndex}">
            <div class="regex-test-output"></div>
          </div>
          <label style="font-size: 12px; color: var(--pp-text-dim); display: flex; align-items: center; gap: 4px; margin-top: 4px;">
            <input type="checkbox" class="negate-checkbox" ${branch.negate ? 'checked' : ''} data-step="${stepIndex}" data-branch="${branchIndex}" data-field="negate">
            否定 (匹配相反情况)
          </label>
        </div>
      ` : ''}
    </div>
  `;
}

/**
 * 添加步骤
 */
function addStep() {
  const n = currentSteps.length + 1;
  // ★ 2026-12-18：与已有步骤/执行器结构对齐，带可编辑的提示词模板与输出字段。
  const newStep = {
    id: `step_${n}`,
    name: `步骤 ${n}`,
    type: 'analysis',
    output_field: `step_${n}_output`,
    prompt_template: '{{prompt}}',
    branches: [],
    config: {}
  };

  currentSteps.push(newStep);
  renderSteps();
  markDirty();
  updateStatus(`添加步骤: ${newStep.id}`, 'success');
}

/**
 * 删除步骤
 */
function deleteStep(index) {
  if (!confirm('确定删除此步骤？')) return;

  currentSteps.splice(index, 1);
  if (selectedStepIndex === index) selectedStepIndex = -1;
  markDirty();
  renderSteps();
  updateStatus('步骤已删除', 'success');
}

/**
 * 更新步骤字段
 */
function updateStepField(index, field, value) {
  if (currentSteps[index]) {
    currentSteps[index][field] = value;
    syncStepsToJson();
  }
}

/**
 * 更新步骤等待回复超时（输入单位：秒；Pack JSON 里 config.timeout 存毫秒）。
 *
 * 留空 = 删除步骤级声明（回落到设置页/站点底线）；非法输入不改动 JSON。
 * 低于 8.5 秒时显示提示（MIN_SAFE_STEP_TIMEOUT_HINT）。
 *
 * @param {number} index
 * @param {string|number} rawValue - 输入框里的秒数
 * @returns {number|null} 生效的毫秒数；空值或被清除时为 null
 */
function updateStepTimeout(index, rawValue) {
  const step = currentSteps[index];
  if (!step) return null;
  if (!step.config || typeof step.config !== 'object' || Array.isArray(step.config)) {
    step.config = {};
  }
  const text = String(rawValue ?? '').trim();
  let timeoutMs = null;
  if (text === '') {
    delete step.config.timeout;
  } else {
    const sec = Number(text);
    if (!Number.isFinite(sec)) return null;
    if (sec <= 0) {
      delete step.config.timeout;
    } else {
      timeoutMs = Math.round(sec * 1000);
      step.config.timeout = timeoutMs;
    }
  }
  syncStepsToJson();
  updateTimeoutHint(index, timeoutMs);
  return timeoutMs;
}

/**
 * 根据生效的超时值显示/隐藏步骤卡片上的「低于 8.5 秒」提示。
 * @param {number} index
 * @param {number|null} timeoutMs
 */
function updateTimeoutHint(index, timeoutMs) {
  const hint = stepsList.querySelector(`[data-timeout-hint="${index}"]`);
  if (!hint) return;
  hint.hidden = !(typeof timeoutMs === 'number' && timeoutMs > 0 && timeoutMs < MIN_SAFE_STEP_TIMEOUT_MS);
}

/**
 * 添加分支
 */
function addBranch(stepIndex) {
  if (!currentSteps[stepIndex].branches) {
    currentSteps[stepIndex].branches = [];
  }

  currentSteps[stepIndex].branches.push({
    condition_type: 'regex_match',
    target_step: currentSteps[0]?.id || '',
    regex_config: {
      pattern: '',
      flags: 'i'
    },
    negate: false
  });

  renderSteps();
}

/**
 * 删除分支
 */
function deleteBranch(stepIndex, branchIndex) {
  if (currentSteps[stepIndex]?.branches) {
    currentSteps[stepIndex].branches.splice(branchIndex, 1);
    renderSteps();
  }
}

/**
 * 更新分支字段
 */
function updateBranchField(stepIndex, branchIndex, field, value) {
  const branch = currentSteps[stepIndex]?.branches?.[branchIndex];
  if (branch) {
    branch[field] = value;
    // 如果切换到 regex_match，初始化 regex_config
    if (field === 'condition_type' && value === 'regex_match' && !branch.regex_config) {
      branch.regex_config = { pattern: '', flags: 'i' };
    }
    renderSteps();
  }
}

/**
 * 更新分支正则配置
 */
function updateBranchRegex(stepIndex, branchIndex, field, value) {
  const branch = currentSteps[stepIndex]?.branches?.[branchIndex];
  if (branch && branch.regex_config) {
    branch.regex_config[field] = value;
    syncStepsToJson();
  }
}

/**
 * 同步步骤数据到 JSON textarea
 */
function syncStepsToJson() {
  // H-03（2026-11-29）：此前无条件写成 `{steps}`，把用户在 JSON 里写的
  // version/meta 等**顶层扩展字段静默抹掉**——展开 JSON、改任一卡片后回写、
  // 解析后回写三条路径都会触发，且没有任何提示（见 parseStepsFromJson →
  // renderSteps → syncStepsToJson 的回写环）。现在以 textarea 里已有的对象
  // 为基底，只更新 steps；空/非法 JSON 时没有顶层字段可保留，回退最小结构。
  let workflow = { steps: currentSteps };
  try {
    const existing = JSON.parse(workflowJsonInput.value);
    if (existing && typeof existing === 'object' && !Array.isArray(existing)) {
      workflow = { ...existing, steps: currentSteps };
    }
  } catch {
    // textarea 为空或格式错误：保留默认的最小结构，不吞掉用户正在输入的内容
    // （真正提交时 savePack 自己会再校验格式，这里只负责不崩）。
  }
  workflowJsonInput.value = JSON.stringify(workflow, null, 2);
}

/**
 * 从 JSON 解析步骤数据
 */
function parseStepsFromJson() {
  try {
    const workflow = JSON.parse(workflowJsonInput.value);
    currentSteps = workflow.steps || [];
    renderSteps();
  } catch (e) {
    console.error('Parse JSON error:', e);
  }
}

// ========== 正则表达式测试功能 ==========

/**
 * 测试正则表达式
 * @param {number} stepIndex
 * @param {number} branchIndex
 * @param {string} testText
 */
function testRegex(stepIndex, branchIndex, testText) {
  const branch = currentSteps[stepIndex]?.branches?.[branchIndex];
  if (!branch?.regex_config?.pattern) {
    return { matched: false, error: '请先输入正则模式' };
  }

  try {
    const pattern = branch.regex_config.pattern;
    const flags = branch.regex_config.flags || 'i';
    const regex = new RegExp(pattern, flags);
    const match = testText.match(regex);

    return {
      matched: match !== null,
      matchText: match?.[0] || null,
      groups: match?.groups || {},
      index: match?.index
    };
  } catch (e) {
    return { matched: false, error: `正则错误: ${e.message}` };
  }
}

/**
 * 显示正则测试结果
 * @param {number} stepIndex
 * @param {number} branchIndex
 */
function showRegexTestResult(stepIndex, branchIndex) {
  const resultDiv = document.getElementById(`regex-result-${stepIndex}-${branchIndex}`);
  const testInput = resultDiv?.querySelector('.regex-test-input');
  const outputDiv = resultDiv?.querySelector('.regex-test-output');

  if (!testInput || !outputDiv) return;

  const testText = testInput.value || '';
  const result = testRegex(stepIndex, branchIndex, testText);

  resultDiv.classList.add('visible');

  if (result.error) {
    resultDiv.className = 'regex-test-result visible nomatch';
    outputDiv.textContent = result.error;
  } else if (result.matched) {
    resultDiv.className = 'regex-test-result visible match';
    outputDiv.innerHTML = `
      ✅ 匹配成功<br>
      匹配内容: "${esc(result.matchText)}"<br>
      ${Object.keys(result.groups).length > 0 ? `提取字段: ${esc(JSON.stringify(result.groups))}` : ''}
    `;
  } else {
    resultDiv.className = 'regex-test-result visible nomatch';
    outputDiv.textContent = '❌ 未匹配';
  }
}

// ========== 验证功能 ==========

/**
 * 验证 Pack 数据
 * @returns {Object} { valid: boolean, errors: string[] }
 */
function validatePack() {
  const errors = [];
  // P1-3：先清上一轮的红框，再重新判定。
  // 这一步必须在最前面 —— 放在「Pack ID / 名称」之后会把刚加上的红框清掉
  // （2026-11-27 实测：前置条件「先得真的标红一次」直接失败）。
  clearFieldErrors();

  // 验证 Pack ID
  const packId = packIdInput.value.trim();
  if (!packId) {
    errors.push('Pack ID 不能为空');
    markFieldError(packIdInput);
  } else if (!/^[a-z0-9-]+$/.test(packId)) {
    errors.push('Pack ID 只能包含小写字母、数字和连字符');
    markFieldError(packIdInput);
  } else {
    packIdInput.classList.remove('error');
  }

  // 验证 Pack 名称
  const packName = packNameInput.value.trim();
  if (!packName) {
    errors.push('Pack 名称不能为空');
    markFieldError(packNameInput);
  } else {
    packNameInput.classList.remove('error');
  }

  // 验证步骤
  //
  // P1-3：把「哪一步、哪个字段错了」标到元素上，而不是只写一句话。
  // 此前步骤/分支的错误只在状态栏里排队列出来，页面上没有任何红框 ——
  // 用户面对 20 个步骤的表单，得自己数「第 7 个 ID 是空的」。
  // 规则与上面两个字段一致：**状态栏说人话 + 字段标红 + 聚焦到第一个错处**。
  if (currentSteps.length === 0) {
    errors.push('至少需要添加一个步骤');
  }

  currentSteps.forEach((step, index) => {
    if (!step.id) {
      errors.push(`步骤 ${index + 1} ID 不能为空`);
      markFieldError(
        stepsList.querySelector(`.step-id-input[data-step="${index}"]`),
      );
    }

    // 验证分支
    (step.branches || []).forEach((branch, bi) => {
      if (!branch.target_step) {
        errors.push(`步骤 ${step.id || index + 1} 的分支 ${bi + 1} 需要指定目标步骤`);
        markFieldError(
          stepsList.querySelector(
            `.target-step-select[data-step="${index}"][data-branch="${bi}"]`,
          ),
        );
      }

      if (branch.condition_type === 'regex_match' && !branch.regex_config?.pattern) {
        errors.push(`步骤 ${step.id || index + 1} 的正则分支 ${bi + 1} 需要输入正则模式`);
        markFieldError(
          stepsList.querySelector(
            `.regex-pattern[data-step="${index}"][data-branch="${bi}"]`,
          ),
        );
      }
    });
  });

  return {
    valid: errors.length === 0,
    errors
  };
}

/**
 * 清掉上一轮留下的字段标红（P1-3）。
 *
 * 不清的话会出现「改好了但还红着」：用户看到红框以为还没修好，
 * 而保存其实已经能过 —— 界面在说反话。
 */
function clearFieldErrors() {
  for (const el of document.querySelectorAll('.form-input.error, .field-input.error, .branch-select.error')) {
    el.classList.remove('error');
    el.removeAttribute('aria-invalid');
  }
}

/**
 * 给一个字段标错（P1-3）。
 *
 * `aria-invalid` 一并设置：红框只是视觉信号，读屏用户拿不到 ——
 * 表单里「哪个字段错了」是必须由一个属性说出来的事。
 *
 * @param {Element|null|undefined} el
 */
function markFieldError(el) {
  if (!el) return;
  el.classList.add('error');
  el.setAttribute('aria-invalid', 'true');
}

/**
 * 显示验证错误
 * @param {string[]} errors
 */
function showValidationErrors(errors) {
  if (errors.length === 0) return;

  const errorMessages = errors.map(e => `• ${e}`).join('\n');
  updateStatus(`验证失败（共 ${errors.length} 处需要修改）：\n${errorMessages}`, 'error');

  // P1-3：把光标送到第一个错的字段上。
  // 没有这一步时，20 个步骤的表单里点保存，用户只能看到底部一句
  // 「步骤 7 ID 不能为空」，然后自己滚上去数到第 7 个。
  // 顺序即 DOM 顺序，与状态栏里列出的顺序一致。
  const firstBad = document.querySelector('.form-input.error, .field-input.error, .branch-select.error');
  if (firstBad) {
    firstBad.focus?.();
    firstBad.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  }
}

// ========== 事件委托（修复超时问题） ==========

/**
 * 设置事件委托
 */
function setupEventDelegation() {
  // 步骤字段事件委托
  stepsList.addEventListener('change', (e) => {
    const target = e.target;

    // 步骤级超时（秒 → config.timeout 毫秒）
    if (target.dataset.timeoutInput !== undefined) {
      const stepIndex = parseInt(target.dataset.step);
      updateStepTimeout(stepIndex, target.value);
      return;
    }

    // 步骤字段更新
    if (target.dataset.step && target.dataset.field) {
      const stepIndex = parseInt(target.dataset.step);
      const field = target.dataset.field;
      updateStepField(stepIndex, field, target.value);
    }

    // 正则字段更新
    if (target.dataset.step && target.dataset.branch && target.dataset.regex) {
      const stepIndex = parseInt(target.dataset.step);
      const branchIndex = parseInt(target.dataset.branch);
      const regexField = target.dataset.regex;
      updateBranchRegex(stepIndex, branchIndex, regexField, target.value);
    }

    // 分支字段更新
    if (target.dataset.step && target.dataset.branch && target.dataset.field && !target.dataset.regex) {
      const stepIndex = parseInt(target.dataset.step);
      const branchIndex = parseInt(target.dataset.branch);
      const field = target.dataset.field;

      if (field === 'negate') {
        updateBranchField(stepIndex, branchIndex, field, target.checked);
      } else {
        updateBranchField(stepIndex, branchIndex, field, target.value);
      }
    }
  });

  // 按钮点击事件委托
  stepsList.addEventListener('click', (e) => {
    const target = e.target;

    // 添加分支
    if (target.dataset.addBranch) {
      const stepIndex = parseInt(target.dataset.addBranch);
      addBranch(stepIndex);
    }

    // 删除步骤
    if (target.dataset.deleteStep) {
      const stepIndex = parseInt(target.dataset.deleteStep);
      deleteStep(stepIndex);
    }

    // 删除分支
    if (target.classList.contains('delete-branch-btn')) {
      const stepIndex = parseInt(target.dataset.step);
      const branchIndex = parseInt(target.dataset.branch);
      deleteBranch(stepIndex, branchIndex);
    }

    // 正则测试按钮
    if (target.classList.contains('regex-test-btn')) {
      const stepIndex = parseInt(target.dataset.step);
      const branchIndex = parseInt(target.dataset.branch);

      // 显示测试区域
      const resultDiv = document.getElementById(`regex-result-${stepIndex}-${branchIndex}`);
      if (resultDiv) {
        resultDiv.classList.add('visible');
      }
    }
  });

  // 正则测试输入事件
  stepsList.addEventListener('input', (e) => {
    const target = e.target;

    // 步骤级超时：边输入边更新提示与 JSON（点保存前不先失焦也不会丢）
    if (target.classList.contains('step-timeout-input')) {
      const stepIndex = parseInt(target.dataset.step);
      updateStepTimeout(stepIndex, target.value);
      return;
    }

    // 正则测试输入
    if (target.classList.contains('regex-test-input')) {
      const stepIndex = parseInt(target.dataset.step);
      const branchIndex = parseInt(target.dataset.branch);
      showRegexTestResult(stepIndex, branchIndex);
    }
  });
}

// JSON 显示切换
showJsonToggle.addEventListener('change', (e) => {
  workflowJsonInput.style.display = e.target.checked ? 'block' : 'none';
  if (e.target.checked) {
    syncStepsToJson();
  }
});

// JSON textarea 编辑同步
workflowJsonInput.addEventListener('change', () => {
  parseStepsFromJson();
});

// 添加步骤按钮
addStepBtn.addEventListener('click', addStep);

// 初始化事件委托
setupEventDelegation();

// 全局函数导出（保持兼容）
globalThis.updateStepField = updateStepField;
globalThis.updateStepTimeout = updateStepTimeout;
globalThis.updateBranchField = updateBranchField;
globalThis.updateBranchRegex = updateBranchRegex;
globalThis.addBranch = addBranch;
globalThis.deleteBranch = deleteBranch;
globalThis.deleteStep = deleteStep;