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
 * 更新状态栏
 */
function updateStatus(text, type = 'normal') {
  statusBar.textContent = text;
  statusBar.className = 'status-bar';
  if (type === 'success') statusBar.classList.add('success');
  if (type === 'error') statusBar.classList.add('error');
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
      updateStatus(`${prefix}已加载 ${cachedPacks.length} 个 Pack`, 'success');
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

  const card = document.createElement('div');
  card.className = 'pack-card';
  card.dataset.packId = packId;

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
  title.textContent = meta.pack_name || meta.name || packId;
  const desc = document.createElement('p');
  desc.textContent = meta.description || '无描述';
  const badge = document.createElement('span');
  badge.className = `pack-badge ${isDefault ? 'default' : 'user'}`;
  badge.textContent = isDefault ? '默认' : '自定义';
  info.append(title, desc, badge);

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
  currentSteps = [
    {
      id: 'step1',
      name: 'AI 查询',
      type: 'analysis',
      branches: [],
      config: {}
    }
  ];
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
  let workflow;
  if (showJsonToggle.checked) {
    try {
      workflow = JSON.parse(workflowJsonInput.value);
    } catch (e) {
      updateStatus('Workflow JSON 格式错误', 'error');
      return;
    }
  } else {
    workflow = { steps: currentSteps };
  }

  // 构建 Pack 数据
  const packData = {
    metadata: {
      pack_id: packId,
      pack_name: packName,
      version: currentEditingPack?.metadata?.version || '1.0.0',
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
  a.click();
  URL.revokeObjectURL(url);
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
      updateStatus(`已选择文件: ${file.name}`);
    } catch (error) {
      updateStatus('文件格式错误: ' + error.message, 'error');
      importFileData = null;
    }
  };
  reader.readAsText(file);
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
      // 一个都没进来，且不是「已存在」⇒ 真的是失败（畸形 / 缺字段 / 无 Pack）
      updateStatus('导入失败: ' + (errors[0]?.error || '无 Pack 导入'), 'error');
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

backBtn.addEventListener('click', async () => {
  if (!confirmLeaveIfDirty()) return;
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

// 初始化
loadPacks();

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
  const newStep = {
    id: `step_${currentSteps.length + 1}`,
    name: `步骤 ${currentSteps.length + 1}`,
    type: 'analysis',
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
  const workflow = { steps: currentSteps };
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

  // 验证 Pack ID
  const packId = packIdInput.value.trim();
  if (!packId) {
    errors.push('Pack ID 不能为空');
    packIdInput.classList.add('error');
  } else if (!/^[a-z0-9-]+$/.test(packId)) {
    errors.push('Pack ID 只能包含小写字母、数字和连字符');
    packIdInput.classList.add('error');
  } else {
    packIdInput.classList.remove('error');
  }

  // 验证 Pack 名称
  const packName = packNameInput.value.trim();
  if (!packName) {
    errors.push('Pack 名称不能为空');
    packNameInput.classList.add('error');
  } else {
    packNameInput.classList.remove('error');
  }

  // 验证步骤
  if (currentSteps.length === 0) {
    errors.push('至少需要添加一个步骤');
  }

  currentSteps.forEach((step, index) => {
    if (!step.id) {
      errors.push(`步骤 ${index + 1} ID 不能为空`);
    }

    // 验证分支
    (step.branches || []).forEach((branch, bi) => {
      if (!branch.target_step) {
        errors.push(`步骤 ${step.id} 的分支 ${bi + 1} 需要指定目标步骤`);
      }

      if (branch.condition_type === 'regex_match' && !branch.regex_config?.pattern) {
        errors.push(`步骤 ${step.id} 的正则分支 ${bi + 1} 需要输入正则模式`);
      }
    });
  });

  return {
    valid: errors.length === 0,
    errors
  };
}

/**
 * 显示验证错误
 * @param {string[]} errors
 */
function showValidationErrors(errors) {
  if (errors.length === 0) return;

  const errorMessages = errors.map(e => `• ${e}`).join('\n');
  updateStatus(`验证失败:\n${errorMessages}`, 'error');
}

// ========== 事件委托（修复超时问题） ==========

/**
 * 设置事件委托
 */
function setupEventDelegation() {
  // 步骤字段事件委托
  stepsList.addEventListener('change', (e) => {
    const target = e.target;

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
globalThis.updateBranchField = updateBranchField;
globalThis.updateBranchRegex = updateBranchRegex;
globalThis.addBranch = addBranch;
globalThis.deleteBranch = deleteBranch;
globalThis.deleteStep = deleteStep;