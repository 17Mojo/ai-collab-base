/**
 * 高级能力状态卡（Phase3：范例三 / 范例四 / 范例五）
 *
 * ## 这一页为什么需要它
 *
 * 六个范例里有三个（多 Agent 协作、NotebookLM 深度研究、Hook 保护）本质是
 * 命令行能力。浏览器跑不了 shell，所以此前的状态是：**用户完全不知道
 * 「这件事在哪做、现在什么状态」**。
 *
 * ## 三条硬约束（来自台账 N219，写进代码而不是只写在文档里）
 *
 * 1. **只读。** 本文件不做任何 mutating 动作：不装 Hook、不改 settings.json、
 *    不提交研究任务。要执行的一律走「复制命令」，用户自己在终端里按下去。
 * 2. **不确定就说不知道。** 后端取数失败 / 超时 / 字段缺失 → 徽标必须是
 *    `unknown`（警告色），**绝不允许显示成绿**。绿在这里会被读成「已就绪」，
 *    而实际含义是「不知道」—— 这是 N219 反复强调的那类假绿。
 * 3. **数据来源可见。** 每张卡下方标注取数路径，用户能自己复核。
 *
 * ## 为什么研究卡固定是「未检测」
 *
 * `probe_login_state()` 本机实测 7.65s 且返回 `network-error`（依赖 nlm 子进程
 * + 代理），而状态卡超时上限 3s。做成「自动检测」只会永远转圈或永远未知，
 * 不如明确降级：显示「未检测」+ 给出命令。**这是 N219 允许的路径 2，
 * 不是偷懒** —— 区别在于卡片上没有假装自己知道。
 */

const ADV_API_BASE = globalThis.AI_COLLAB_BACKEND_BASE;

/** 三条复制命令。与文档 / CLI 实际可执行的写法一致，写错等于让用户白粘。 */
const ADV_COMMANDS = {
  orchestration: 'python3 -m ai_collab.cli orchestration status',
  research: 'nlm login --check',
  hooks: 'python3 -m ai_collab.cli codex hooks --action status',
};

const advEl = {
  refresh: document.getElementById('advRefreshBtn'),
  orchState: document.getElementById('orchState'),
  orchFields: document.getElementById('orchFields'),
  orchBinding: document.getElementById('orchBinding'),
  orchMode: document.getElementById('orchMode'),
  orchRoles: document.getElementById('orchRoles'),
  orchNote: document.getElementById('orchNote'),
  hooksState: document.getElementById('hooksState'),
  hooksPath: document.getElementById('hooksPath'),
  hooksList: document.getElementById('hooksList'),
  hooksNote: document.getElementById('hooksNote'),
  researchState: document.getElementById('researchState'),
};

/** 徽标状态 → 文案。`unknown` 的文案刻意不用「正常」这类词。 */
function setAdvState(el, state, text) {
  if (!el) return;
  el.dataset.state = state;
  el.textContent = text;
}

/**
 * 清空一个列表容器。
 *
 * @param {HTMLElement|null} el
 */
function clearList(el) {
  if (!el) return;
  el.textContent = '';
  el.hidden = true;
}

/**
 * 复制文案，失败时如实说。
 *
 * ## 成功提示里为什么要带命令串本身
 *
 * 扩展页没有 `clipboardRead` 权限（manifest 里也只有 storage/activeTab/scripting），
 * 所以「复制到底写进去了什么」在自动化里**读不回来**。N220 已经把这条教训写成
 * 方法论：能过的最省事写法是「点了没抛异常」—— 空串、写错对象一律通过。
 *
 * 折中办法是让 toast 与剪贴板**同源**：`text` 既是 `writeText` 的入参，也拼进
 * 提示文案。于是「断言 toast 含完整命令」就能排除「复制了别的东西」，
 * 而不必为一个断言去扩生产权限。
 *
 * @param {string} text
 * @param {string} label 用于成功提示
 */
async function copyAdvText(text, label) {
  const status = document.getElementById('status');
  try {
    await navigator.clipboard.writeText(text);
    if (status) status.textContent = `已复制${label}：${text}`;
  } catch {
    if (status) status.textContent = `复制失败，可手动选中「${text}」`;
  }
}

/**
 * 渲染协作卡。
 *
 * @param {object|null} data `/api/orchestration/status` 的响应
 * @param {string} [error] 取数失败原因
 */
function renderOrchestration(data, error) {
  const ok = !!data?.ok && data?.state === 'detected';

  if (!ok) {
    // 失败态：不展示任何上一次的残值，避免「刷新失败但还挂着旧绿」。
    setAdvState(advEl.orchState, 'unknown', '未知');
    if (advEl.orchFields) advEl.orchFields.hidden = true;
    clearList(advEl.orchRoles);
    if (advEl.orchNote) {
      advEl.orchNote.hidden = false;
      advEl.orchNote.dataset.tone = 'warn';
      advEl.orchNote.textContent = `取不到状态：${error || data?.error || '后端不可达'}`;
    }
    return;
  }

  setAdvState(advEl.orchState, 'detected', '已检测');
  if (advEl.orchBinding) advEl.orchBinding.textContent = data.binding_status || '—';
  if (advEl.orchMode) advEl.orchMode.textContent = data.startup_mode || '—';
  if (advEl.orchFields) advEl.orchFields.hidden = false;

  clearList(advEl.orchRoles);
  if (advEl.orchRoles) {
    const roles = Array.isArray(data.roles) ? data.roles : [];
    for (const role of roles) {
      const li = document.createElement('li');
      li.dataset.role = role.role_id || '';
      li.dataset.availability = role.availability || '';

      const name = document.createElement('span');
      name.className = 'adv-role-name';
      name.textContent = `${role.display_name || role.role_id} · ${role.provider || '未绑定'}`;

      const flag = document.createElement('span');
      flag.className = 'adv-flag';
      // 未探测到 provider 时显示「—」而不是「不可用」：
      // 「没探测」和「探测到不可用」是两件事，混起来会让人去修一个没坏的东西。
      flag.dataset.value = role.probed ? role.availability || 'unknown' : 'not-probed';
      flag.textContent = role.probed ? role.availability || '未知' : '—';
      if (!role.active) flag.textContent += '（未激活）';

      li.append(name, flag);
      advEl.orchRoles.appendChild(li);
    }
    advEl.orchRoles.hidden = roles.length === 0;

    const mismatched = roles.filter((r) => r.active && r.probed && !['connected', 'detected'].includes(r.availability));
    if (advEl.orchNote) {
      const showNote = mismatched.length > 0;
      advEl.orchNote.hidden = !showNote;
      // 成功态的说明是「解释为什么这条是 unavailable」，不是告警 ⇒ 去掉警告色。
      if (showNote) delete advEl.orchNote.dataset.tone;
      else advEl.orchNote.textContent = '';
      if (showNote) {
        advEl.orchNote.textContent =
          `${mismatched.map((r) => r.role_id).join('、')} 的绑定已激活但探针报不可用。`
          + '这不等于通道故障：codearts_agent 的判据是「本进程是否在 VSCode 终端里」，普通终端里恒为 unavailable。';
      }
    }
  }
}

/**
 * 渲染 Hook 卡。
 *
 * @param {object|null} data `/api/hooks/status` 的响应
 * @param {string} [error]
 */
function renderHooks(data, error) {
  const ok = !!data?.ok && data?.state === 'detected';

  if (!ok) {
    setAdvState(advEl.hooksState, 'unknown', '未知');
    if (advEl.hooksPath) advEl.hooksPath.hidden = true;
    clearList(advEl.hooksList);
    // N219 要求失败态「可点开看失败原因」：只有一个「未知」徽标等于把原因吞了，
    // 用户没法判断是自己没起后端，还是后端起了但读不到 settings.json。
    if (advEl.hooksNote) {
      advEl.hooksNote.hidden = false;
      advEl.hooksNote.dataset.tone = 'warn';
      advEl.hooksNote.textContent = `取不到状态：${error || data?.error || '后端不可达'}`;
    }
    return;
  }

  // 成功态必须把上一次的失败原因擦掉，否则「已安装 · 4/4 开」旁边还挂着
  // 「后端不可达」—— 两句互相打脸，用户只会信坏的那句。
  if (advEl.hooksNote) {
    advEl.hooksNote.hidden = true;
    advEl.hooksNote.textContent = '';
    delete advEl.hooksNote.dataset.tone;
  }

  // 「已安装」与「四项全开」是两件事：installed=true 但某项 OFF 也要照实说。
  const hooks = Array.isArray(data.hooks) ? data.hooks : [];
  const onCount = hooks.filter((h) => h.enabled).length;
  setAdvState(
    advEl.hooksState,
    'detected',
    data.installed ? `已安装 · ${onCount}/${hooks.length} 开` : '未安装',
  );

  if (advEl.hooksPath) {
    advEl.hooksPath.hidden = !data.settings_file;
    advEl.hooksPath.textContent = data.settings_file ? `设置文件：${data.settings_file}` : '';
  }

  clearList(advEl.hooksList);
  if (advEl.hooksList && hooks.length > 0) {
    for (const hook of hooks) {
      const li = document.createElement('li');
      li.dataset.hook = hook.name;

      const name = document.createElement('span');
      name.className = 'adv-role-name';
      name.textContent = hook.name;

      const flag = document.createElement('span');
      flag.className = 'adv-flag';
      flag.dataset.value = hook.enabled ? 'connected' : 'unavailable';
      flag.textContent = hook.enabled ? 'ON' : 'OFF';

      li.append(name, flag);
      advEl.hooksList.appendChild(li);
    }
    advEl.hooksList.hidden = false;
  }
}

/**
 * 拉一个状态端点。
 *
 * 超时用 `AbortSignal.timeout(3000)`：N219 要求 ≤3s，超时就走 unknown，
 * 不允许页面无限转圈。
 *
 * @param {string} path
 * @returns {Promise<{data: object|null, error: string}>}
 */
async function fetchAdv(path) {
  try {
    const res = await fetch(`${ADV_API_BASE}${path}`, {
      signal: AbortSignal.timeout ? AbortSignal.timeout(3000) : undefined,
    });
    if (!res.ok) return { data: null, error: `HTTP ${res.status}` };
    return { data: await res.json(), error: '' };
  } catch (error) {
    const msg = String(error?.message || error);
    return { data: null, error: /abort|timeout/i.test(msg) ? '取数超时（>3s）' : '后端不可达' };
  }
}

/** 重新检测两张可检测的卡（研究卡固定未检测，不参与）。 */
async function refreshAdvancedCards() {
  if (advEl.refresh) advEl.refresh.disabled = true;
  setAdvState(advEl.orchState, 'loading', '检测中…');
  setAdvState(advEl.hooksState, 'loading', '检测中…');

  const [orch, hooks] = await Promise.all([
    fetchAdv('/api/orchestration/status'),
    fetchAdv('/api/hooks/status'),
  ]);

  renderOrchestration(orch.data, orch.error);
  renderHooks(hooks.data, hooks.error);

  if (advEl.refresh) advEl.refresh.disabled = false;
}

// 研究卡固定未检测：这里只负责确保它**不会**被任何流程改成绿。
if (advEl.researchState) setAdvState(advEl.researchState, 'unknown', '未检测');

/**
 * 把命令明文写进卡片。
 *
 * 单一来源：HTML 里留空壳，内容一律来自 `ADV_COMMANDS` —— 复制走的也是这份
 * 常量。若命令写在 HTML 一处、复制走 JS 另一处，改命令时只改一边就会变成
 * 「显示的是一句、复制的是另一句」，而这种错在用户粘贴失败前发现不了。
 */
const CMD_SLOTS = [
  ['orchCmd', ADV_COMMANDS.orchestration],
  ['researchCmd', ADV_COMMANDS.research],
  ['hooksCmd', ADV_COMMANDS.hooks],
];
for (const [id, cmd] of CMD_SLOTS) {
  const el = document.getElementById(id);
  if (el) el.textContent = cmd;
}

document.getElementById('copyOrchCmdBtn')?.addEventListener('click', () => {
  copyAdvText(ADV_COMMANDS.orchestration, '协作状态命令');
});
document.getElementById('copyResearchCmdBtn')?.addEventListener('click', () => {
  copyAdvText(ADV_COMMANDS.research, '研究检测命令');
});
document.getElementById('copyHooksCmdBtn')?.addEventListener('click', () => {
  copyAdvText(ADV_COMMANDS.hooks, 'Hook 复核命令');
});
advEl.refresh?.addEventListener('click', refreshAdvancedCards);

refreshAdvancedCards();
