/**
 * Adapter Utilities
 * 平台适配器的共享工具函数，消除重复代码
 */

import {
  isSlateEditor,
  injectIntoSlateEditor,
  slateModelIsEmpty,
} from './slate-editor.js';
import { sampleWaitState, STABLE_MS_DEFAULT } from '../utils/wait-policy.js';

/**
 * 判断「编辑器自己的模型」有没有收到注入的文本。
 *
 * ## 为什么不能只看 DOM
 *
 * 现代富文本编辑器（Slate / ProseMirror / Quill …）把内容存在**框架的模型**里，
 * DOM 只是模型的投影。用 execCommand 直接改 DOM 时：
 *
 *   - DOM 里有文字 ✔
 *   - 框架的模型**仍是空的** ✘
 *
 * 于是站点读到「用户没输入」⇒ **发送按钮保持 disabled** ⇒ 点它等于没点。
 * 2026-10-26 真机实测（千问）：execCommand 注入后发送按钮 `disabled` 依旧是
 * `true`；换成 `beforeinput` 事件后立刻变成 `false`。
 *
 * ## 判据
 *
 * Slate 用一片 `data-slate-zero-width` 的零宽叶子表示「这个段落是空的」。
 * 模型里真的有文本时，那片叶子就不存在了。
 * **这是结构证据**，不依赖事件返回值（框架处理了会 preventDefault，
 * 但没处理的编辑器也会照样冒泡 ⇒ 用返回值判断必然出错）。
 *
 * 对**不是** Slate 的编辑器（普通 contenteditable），没有「模型」这层，
 * 就看 DOM 里有没有文字。
 *
 * 注意：派发**合成**的 `beforeinput` 事件本身**不会**触发浏览器的默认插入
 * （默认插入是真实键入/粘贴才有的），所以普通 contenteditable 靠这条事件
 * 是插不进字的——它会走下面的 execCommand 兜底（那条路径对普通
 * contenteditable 是有效的）。
 *
 * @param {HTMLElement} input - contenteditable 输入框
 * @param {string} text - 期望注入的文本
 * @returns {boolean} true = 文本已经被编辑器接受
 */
export function editorModelAcceptedText(input, text) {
  if (!input) return true;

  // 是不是 Slate：编辑区根节点带 data-slate-editor，
  // 或者里面挂着 data-slate-node。
  if (isSlateEditor(input)) {
    // Slate：用零宽叶子做结构证据。
    // 模型里真的有文本 ⇒ 那片零宽叶子消失；
    // 零宽叶子还在 ⇒ 文字只在 DOM 里，模型没收。
    return !slateModelIsEmpty(input);
  }

  // 不是 Slate：没有「模型」这层，看 DOM。
  return text ? input.textContent.includes(text) : false;
}

/**
 * 判断元素是否是页面根节点（html/body）。
 *
 * 2026-10-24 真机实测（Gemini 真实 Chrome）：`<body>` 的 class 里常驻
 * `enable-lm-loading-animation` 这类**功能开关类**名字，于是
 * `[class*="loading"]` 这类宽松选择器会稳定命中 `<body>` 本身。
 * 命中 body 意味着「打字指示器永远存在」→ isTyping() 恒为 true →
 * waitForResponse 永远等不到「不再打字」→ 每次执行都超时。
 *
 * 页面根节点不可能是任何平台的输入框/发送按钮/消息/打字指示器，
 * 因此统一排除。
 *
 * @param {Element|null} el
 * @returns {boolean}
 */
function isPageRoot(el) {
  return !!el && (el.tagName === 'HTML' || el.tagName === 'BODY');
}

/**
 * 判断元素是否处于「渲染可见」状态。
 *
 * 只看计算样式（display / visibility / opacity），并沿祖先链向上检查——
 * 祖先 display:none 时，元素自身的 computed display 仍是 block，
 * 只查自身会漏判。真实 Gemini 空闲态实测：spinner 元素**常驻 DOM**，
 * 自身 `display:none`（0x0），祖先链正常，所以自身样式就足以判定。
 *
 * 刻意不使用 getBoundingClientRect：jsdom 不实现布局，rect 恒为 0，
 * 用了会让所有元素都被判为不可见，测试环境将无法验证这条逻辑。
 *
 * @param {Element|null} el
 * @returns {boolean}
 */
export function isElementRendered(el) {
  if (!el || isPageRoot(el)) return false;

  let node = el;
  while (node && node.nodeType === 1) {
    const style = window.getComputedStyle ? window.getComputedStyle(node) : null;
    if (style) {
      if (style.display === 'none') return false;
      if (style.visibility === 'hidden' || style.visibility === 'collapse') return false;
      if (style.opacity === '0') return false;
    }
    node = node.parentElement;
  }
  return true;
}

/**
 * 判定「这个发送控件当前不可点」。
 *
 * ## 为什么不能写 `!el.disabled`
 *
 * deepseek 的发送控件是 `div[role="button"]`（N60 工件实证），而 `div` 上
 * **没有** `.disabled` 属性 —— `el.disabled` 取到 `undefined`，
 * `!undefined === true`，于是「禁用判定」永远判成「可点」。
 *
 * 这不是假想：`content-script.js` 的 `handleClickSend()` 历史上就写着
 * `if (button && !button.disabled)`，对 div 恒真 ⇒ 空输入时照样去点一个
 * 带 `ds-button--disabled` 的控件，点不动就 `return`，连 Enter 兜底都不走。
 * 见台账 N65。
 *
 * 四条规则覆盖四种站点写法：
 *   - 原生 `<button disabled>`：`el.disabled === true`；
 *   - 无障碍语义：`aria-disabled="true"`（多数 div 仿按钮走这条）；
 *   - BEM 修饰类：`ds-button--disabled`（deepseek 实测，空态带、有字态消失）；
 *   - CSS Modules 类：`SendButton_disabled__v1PnQ`（yuanbao 实测，同上）。
 *
 * 类名匹配用的是**标记边界**而不是 `classList.contains`：
 * 站点会在同一元素上堆十几个类，`ds-button--disabled` 只是其中之一；
 * 但也不能用 `includes`，那会误命中将来可能出现的 `--disabled-hover` 之类。
 *
 * @param {HTMLElement|null} el
 * @returns {boolean} true 表示不可点（null 也算不可点，调用方据此回落 Enter）
 */
export function isDisabled(el) {
  if (!el) return true;
  if (el.disabled === true) return true;
  if (el.getAttribute?.('aria-disabled') === 'true') return true;
  const cls = typeof el.className === 'string' ? el.className : '';
  return hasDisabledClassToken(cls);
}

/**
 * 类名里是否有「禁用」标记。
 *
 * 判据是 `disabled` 出现在某个 token 的**结尾**，后面只允许跟 CSS Modules 的
 * 哈希后缀（`__v1PnQ`）。这条规则同时满足四件事：
 *
 *   `ds-button--disabled`            → true  （BEM 修饰，deepseek）
 *   `SendButton_disabled__v1PnQ`     → true  （CSS Modules，yuanbao）
 *   `ds-button--disabled-hover`      → false （后面还有词 ⇒ 那是另一种状态类）
 *   `disabledButton`                 → false （disabled 在词首 ⇒ 那是组件名，不是状态）
 *
 * 2026-11-19 之前这里写死的是 `ds-button--disabled` 一条字面量。yuanbao 的探测
 * （`evidence/sendbtn-discover-2026-11-19.yuanbao.json`）暴露出这条判据只覆盖了一个站：
 * 元宝的发送控件是 `div#yuanbao-send-btn`，空态带 `SendButton_disabled__v1PnQ`
 * 与 `cursor:not-allowed`，**没有** `disabled` 属性、**没有** `aria-disabled`
 * ⇒ 旧判据对它恒返回 false，即「空输入时也认为可点」。
 * 换成按标记判定后，两站的写法都被同一条规则覆盖。
 *
 * @param {string} cls - `el.className`
 * @returns {boolean}
 */
const DISABLED_TOKEN = /(?:^|[-_])disabled(?:__[A-Za-z0-9]+)?$/;

function hasDisabledClassToken(cls) {
  if (!cls) return false;
  return cls.split(/\s+/).some((token) => token !== '' && DISABLED_TOKEN.test(token));
}

/**
 * 查找元素（支持多个选择器回退）
 *
 * 与历史行为的唯一差别：**排除 html/body**。此前 `document.querySelector`
 * 会把 `<body>` 当作合法命中（见 isPageRoot 的实测说明）。
 *
 * @param {string[]} selectors - 选择器数组，按优先级排列
 * @returns {HTMLElement|null}
 */
export function findElement(selectors) {
  for (const selector of selectors) {
    for (const el of document.querySelectorAll(selector)) {
      if (!isPageRoot(el)) return el;
    }
  }
  return null;
}

/**
 * 查找**可见**元素（支持多个选择器回退）。
 *
 * 只用于「正在生成中」这类状态信号：元素常驻 DOM 但 display:none 时，
 * 不应被判定为「正在打字」。真实 Gemini 空闲态实测：spinner 常驻 DOM 且
 * display:none，若按「存在即命中」判定，isTyping() 会恒为 true。
 *
 * 可见性判定见 isElementRendered。
 *
 * @param {string[]} selectors - 选择器数组，按优先级排列
 * @returns {HTMLElement|null}
 */
export function findVisibleElement(selectors) {
  for (const selector of selectors) {
    for (const el of document.querySelectorAll(selector)) {
      if (isElementRendered(el)) return el;
    }
  }
  return null;
}

/**
 * 查找所有匹配元素（支持多个选择器回退）
 *
 * 两处修正：
 * 1. 排除 html/body（见 isPageRoot）；
 * 2. **全都不匹配时返回空集合**。历史实现返回 `document.querySelectorAll('div')`
 *    ——页面上的**全部 div**，而同一行的注释却写着「fallback: empty NodeList」，
 *    代码与注释互相矛盾。实测该回退正是「页面无对话时 messageCount 报 104」
 *    的来源：104 是 div 总数，不是消息数。基于这个数字的
 *    waitForResponse 计数比较也一并失真。
 *
 * @param {string[]} selectors - 选择器数组，按优先级排列
 * @returns {Element[]} 匹配的元素数组（不匹配时为空数组）
 */
export function findElements(selectors) {
  for (const selector of selectors) {
    const els = [];
    for (const el of document.querySelectorAll(selector)) {
      if (!isPageRoot(el)) els.push(el);
    }
    if (els.length > 0) return els;
  }
  return [];
}

/**
 * 注入文本到 textarea 元素（绕过 React 受控组件）
 * @param {HTMLElement} input - textarea 输入框
 * @param {string} text - 要注入的文本
 */
export function injectIntoTextarea(input, text) {
  const nativeSetter = Object.getOwnPropertyDescriptor(
    window.HTMLTextAreaElement.prototype,
    'value'
  )?.set;

  if (nativeSetter) {
    nativeSetter.call(input, text);
  } else {
    input.value = text;
  }

  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

/**
 * 注入文本到 Lexical 编辑器（通过 __lexicalEditor API）
 * Lexical 是 Meta 的富文本编辑器框架，React 状态管理会覆盖 DOM 修改，
 * 必须通过 Lexical 的 parseEditorState + setEditorState API 注入。
 * @param {HTMLElement} input - Lexical 编辑器根元素
 * @param {string} text - 要注入的文本
 * @returns {boolean} 是否成功注入
 */
export function injectIntoLexical(input, text) {
  const editor = input.__lexicalEditor;
  if (!editor || !editor.parseEditorState || !editor.setEditorState) {
    return false;
  }

  try {
    const newStateJSON = {
      root: {
        children: [{
          children: [{
            detail: 0,
            format: 0,
            mode: 'normal',
            style: '',
            text: text,
            type: 'text',
            version: 1,
          }],
          direction: 'ltr',
          format: '',
          indent: 0,
          type: 'paragraph',
          version: 1,
          textFormat: 0,
        }],
        direction: 'ltr',
        format: '',
        indent: 0,
        type: 'root',
        version: 1,
      },
    };

    const newState = editor.parseEditorState(JSON.stringify(newStateJSON));
    editor.setEditorState(newState);
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * 注入文本到 contenteditable div
 * @param {HTMLElement} input - contenteditable 输入框
 * @param {string} text - 要注入的文本
 */
/**
 * 精确清空一个 contenteditable / textbox 的内容，然后插入新文本。
 *
 * ## 为什么不能用 `execCommand('selectAll')`
 *
 * 2026-11-20 真机实测（kimi.com）：输入框里常驻着一条 **236 字的旧草稿**
 * （上一次 L2 运行残留的提示词）。用 `execCommand('selectAll')` + `delete` + `insertText`：
 *
 *   注入前 236 字 → 注入后 248 字，**新文本被插到开头，旧草稿一字未删**
 *
 * ⇒ `selectAll` 在该站**根本没选中输入框里的内容**（它选中的是别的东西，
 * 或者是整篇文档），于是 `delete` 没删掉任何东西，`insertText` 变成**追加**。
 *
 * 后果不是"多几个字"：发出去的是"新提示词 + 上次的旧草稿"的拼接，
 * 站点对这种超长拼接请求可能直接不响应 ⇒ L2 每次都 `Response timeout`，
 * 而回执里 `path:"button"`、`clicked:true` 看起来**一切正常**。
 *
 * ## 做法
 *
 * 用 **Range** 精确选中输入框内的文本节点，再删、再插：
 *   `range.selectNodeContents(el)` 只选该元素**内部**的内容，不碰文档其余部分。
 *
 * @param {HTMLElement} input
 * @param {string} text
 */
export function clearAndInsert(input, text) {
  input.focus();
  const doc = input.ownerDocument;

  // ── 1. 精确清空 ────────────────────────────────────────────────
  const sel = doc.getSelection?.();
  if (sel) {
    const range = doc.createRange();
    range.selectNodeContents(input);
    sel.removeAllRanges();
    sel.addRange(range);
    sel.deleteFromDocument();
  } else {
    // 没有 Selection API 的环境：直接清 DOM
    input.textContent = "";
  }

  // ── 2. 插入 ────────────────────────────────────────────────────
  doc.execCommand?.("insertText", false, text);

  // ── 3. 复核：没插进去就兜底 ────────────────────────────────────
  if (!input.textContent.includes(text)) {
    input.textContent = text;
  }
  input.dispatchEvent(new Event("input", { bubbles: true }));
  return input.textContent;
}

export function injectIntoContentEditable(input, text) {
  input.focus();

  // 优先检测 Lexical 编辑器
  if (input.__lexicalEditor) {
    if (injectIntoLexical(input, text)) return;
  }

  // ── 现代富文本编辑器（Slate / ProseMirror / Quill …）─────────────────
  //
  // 这些编辑器的**内容存在框架自己的模型里**，不在 DOM 里。
  // 用 execCommand 塞 DOM ⇒ 框架**收不到** ⇒ 模型仍是空的 ⇒
  // 站点据此判定「用户没输入」⇒ **发送按钮保持 disabled**
  // ⇒ 点它等于没点 ⇒ 永远等不到回复。
  //
  // 2026-10-26 真机实测（千问，Slate）：
  //   - execCommand 之后：文字在 DOM 里，但 `data-slate-zero-width` 那片
  //     零宽叶子还在、发送按钮 `disabled === true`（注入前后一样）；
  //   - 换成 `beforeinput`（inputType=insertText，带 data）之后：
  //     零宽叶子消失、发送按钮 `disabled === false`。
  //
  // `beforeinput` 是这些编辑器**真正监听**的事件：
  // 它们在编辑器元素上原生监听它，拿到 `event.data` 自己写进模型。
  // 用 `InputEvent`（而不是普通 `Event`）是因为框架要读
  // `inputType` 和 `data` 两个属性。
  //
  // 注意：**不能**用 `preventDefault` 去「确认成功」——
  // 框架处理了就会 preventDefault（探针里实测 dispatched===false、
  // defaultPrevented===true），但没处理的编辑器也会照样冒泡。
  // 判据用「零宽叶子还在不在」这种**结构证据**，不靠事件返回值。
  try {
    const beforeInput = new InputEvent('beforeinput', {
      inputType: 'insertText',
      data: text,
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(beforeInput);
  } catch {
    // 老浏览器没有 InputEvent 构造器：走下面的兜底。
  }

  // ── 兜底一：execCommand（普通 contenteditable / 老编辑器）────────────
  //
  // **判断标准是「编辑器模型有没有收到」**，不是「DOM 里有没有字」——
  // 后者会把上面那种假成功也判成成功。
  // 对 Slate 来说，模型收到之后 `data-slate-zero-width` 那片零宽叶子会消失。
  if (!editorModelAcceptedText(input, text)) {
    // ⚠️ 不用 selectAll —— 2026-11-20 真机实测（kimi）：它选不中输入框里的内容，
    // 导致新文本被**追加**到旧草稿前面（旧草稿一字未删）。
    // 改用 Range 精确选中该元素内部的内容，见 clearAndInsert 的说明。
    clearAndInsert(input, text);
  }

  // ── 兜底二：innerHTML（React 等框架可能拦截）────────────────────────
  if (!input.textContent.includes(text)) {
    const paragraph = input.querySelector('p');
    if (paragraph) {
      paragraph.textContent = text;
    } else {
      input.innerHTML = '<p>' + text + '</p>';
    }
  }

  input.dispatchEvent(new Event('input', { bubbles: true }));
}

/**
 * 注入文本到 role="textbox" 元素
 * @param {HTMLElement} input - textbox 输入框
 * @param {string} text - 要注入的文本
 */
export function injectIntoTextbox(input, text) {
  input.focus();

  // 优先检测 Lexical 编辑器
  if (input.__lexicalEditor) {
    if (injectIntoLexical(input, text)) return;
  }

  // ⚠️ 同样不用 selectAll（见 clearAndInsert 的说明）：它选不中输入框内容时，
  // 新文本会变成追加而不是替换。
  // clearAndInsert 内部已经处理了"插不进去"的兜底（直接设 textContent），
  // 所以这里只需再兜一层"站点要求 <p> 包裹"的形态。
  clearAndInsert(input, text);
  if (!input.textContent.includes(text)) {
    const paragraph = input.querySelector('p');
    if (paragraph) {
      paragraph.textContent = text;
    } else {
      input.innerHTML = '<p>' + text + '</p>';
    }
  }

  input.dispatchEvent(new Event('input', { bubbles: true }));
}

/**
 * 注入文本到 input[type="text"] 元素
 * @param {HTMLElement} input - input 输入框
 * @param {string} text - 要注入的文本
 */
export function injectIntoInput(input, text) {
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

/**
 * 智能注入文本到输入框（自动识别元素类型）
 *
 * ## 顺序很重要
 *
 * Slate 的判定**必须排在 `role="textbox"` 前面**。
 * 2026-10-26 真机实测（千问）：它的编辑区是
 * `div[data-slate-editor="true"][role="textbox"][contenteditable="true"]`
 * —— `role="textbox"` 的判断排在前面时，Slate 会走进 `injectIntoTextbox`
 * （纯 execCommand 路径）⇒ **模型收不到文本** ⇒ 发送按钮永远 disabled。
 * 也就是说：把修复写在 `injectIntoContentEditable` 里，对千问是**死代码**。
 *
 * ## 为什么要 async
 *
 * Slate 的「清空旧内容」需要等框架把 DOM 选区同步进自己的模型，
 * 那一步是**异步**的（见 slate-editor.js 的说明）。
 *
 * @param {HTMLElement} input - 输入框元素
 * @param {string} text - 要注入的文本
 * @returns {Promise<void>}
 */
export async function injectTextSmart(input, text) {
  input.focus();

  if (input.tagName === 'TEXTAREA') {
    injectIntoTextarea(input, text);
  } else if (input.tagName === 'INPUT') {
    injectIntoInput(input, text);
  } else if (isSlateEditor(input)) {
    // Slate：内容在框架自己的模型里，必须走模型感知的注入路径。
    // 失败时**抛错**——不能留一个「看起来注入了、站点其实没收到」的假成功。
    await injectIntoSlateEditor(input, text);
  } else if (input.getAttribute('role') === 'textbox') {
    injectIntoTextbox(input, text);
  } else if (input.isContentEditable) {
    injectIntoContentEditable(input, text);
  } else {
    // fallback: 尝试 insertText
    document.execCommand('insertText', false, text);
  }

  // 触发 React 状态更新（blur + focus）
  input.dispatchEvent(new Event('blur', { bubbles: true }));
  input.focus();
}

/**
 * 查找可见的输入框元素
 * @param {string[]} selectors - 选择器数组
 * @returns {HTMLElement|null}
 */
export function findVisibleInput(selectors) {
  for (const selector of selectors) {
    const elements = document.querySelectorAll(selector);
    for (const el of elements) {
      if (el.offsetWidth > 100 && el.offsetHeight > 20) {
        return el;
      }
    }
  }
  // fallback: 返回第一个匹配元素
  for (const selector of selectors) {
    const el = document.querySelector(selector);
    if (el) return el;
  }
  return null;
}

/**
 * 等待 AI 响应完成（通用实现——全平台唯一一份等待口径）。
 *
 * ## 判定口径（2026-11-04 收口）
 *
 * 「完成」= **内容稳定**：正文连续 `stableMs`（wait-policy.STABLE_MS_DEFAULT）
 * 毫秒不再变化才算生成结束——与 content-script.handleWaitForResponse 同一个
 * 判据函数（wait-policy.sampleWaitState）。旧判据「消息数增长 且 不在生成中」
 * 在千问真机上提前返回，取回的全是流式开头碎片（「太早成功」，台账 N14）。
 * `isTyping()` 保留为**继续等**的信号：指示器认得准的平台在思考暂停期
 * 不会被稳定性判据误放行。
 *
 * 各平台 adapter 的 `waitForResponse` 已收敛为对本函数的委托（基类
 * PlatformAdapter.waitForResponse）——此前 11 份逐字副本各自维护旧判据。
 *
 * @param {Object} opts
 * @param {() => Array<Element>} opts.getMessageList - 获取消息列表
 * @param {(el: Element) => string} opts.extractContent - 取某条消息的正文
 * @param {() => boolean} [opts.isTyping] - 是否仍在生成中（true 时继续等）
 * @param {number} [opts.timeout] - 超时（毫秒）
 * @param {number} [opts.stableMs] - 内容稳定窗口（毫秒，默认生产口径）
 * @param {string} [opts.label] - 超时错误文案前缀（一般是 platformId）
 * @returns {Promise<{messageCount: number, content: string, duration: number}>}
 */
export async function waitForResponseGeneric({
  getMessageList,
  extractContent,
  isTyping = () => false,
  timeout = 60000,
  stableMs = STABLE_MS_DEFAULT,
  label = "",
}) {
  const startTime = Date.now();
  const initialCount = getMessageList().length;
  let lastContent = null;
  let lastChangeAt = null;

  return new Promise((resolve, reject) => {
    const interval = setInterval(() => {
      if (Date.now() - startTime > timeout) {
        clearInterval(interval);
        reject(new Error(label ? `${label}: Response timeout` : "Response timeout"));
        return;
      }

      const messages = getMessageList();
      const currentCount = messages.length;
      const latest = messages[messages.length - 1];
      const content = latest ? extractContent(latest) : "";

      const state = sampleWaitState({
        countGrew: currentCount > initialCount,
        content,
        now: Date.now(),
        lastContent,
        lastChangeAt,
      }, stableMs);
      lastContent = state.lastContent;
      lastChangeAt = state.lastChangeAt;

      if (state.ready && !isTyping()) {
        clearInterval(interval);
        resolve({
          messageCount: currentCount,
          content,
          duration: Date.now() - startTime,
        });
      }
    }, 500);
  });
}

/**
 * 点击发送按钮（通用实现）
 * @param {HTMLElement|null} sendButton - 发送按钮元素
 * @param {Function} findInputElementFn - 查找输入框的函数
 */
export async function clickSendGeneric(sendButton, findInputElementFn) {
  if (sendButton && !sendButton.disabled) {
    sendButton.click();
    await new Promise((resolve) => setTimeout(resolve, 100));
    return;
  }

  // fallback: Enter 键发送
  const input = findInputElementFn();
  if (input) {
    input.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter',
      code: 'Enter',
      bubbles: true,
    }));
  }
}

/**
 * 结构化正文抽取（2026-12-18）：按 DOM 块级语义把回复还原成可解析的文本，
 * 而不是 `textContent` 的无分隔拼接。
 *
 * ## 为什么需要它（2026-12-18 能力边界实测阻塞缺陷：结构化输出丢结构）
 *
 * 旧实现在 `extractMessageContent` 里直接 `contentEl.textContent.trim()`。
 * Duck.ai 的 Markdown 渲染会把表格转成真正的 HTML `<table>`：
 *   `<div><table><thead><tr><th>名称</th><th>数量</th>…`
 * `textContent` 不产生任何块/单元格分隔 ⇒ 取回的是一串
 * `名称数量备注龙井2绿茶丝绸1织物`，段落/列表之间也没有换行；
 * JSON 段落的缩进同样被 HTML 渲染折叠。下游无法直接解析，必须人工还原。
 *
 * 这里把常见的 Markdown DOM 结构重新序列化：
 *   - `<table>` → Markdown 表格（`| a | b |` + `| --- | --- |` 分隔行）；
 *   - `<pre><code>` → 带围栏的代码块（保留缩进与换行，json 会规整缩进）；
 *   - `<ul>/<ol>` → `- ` / `1. ` 列表；
 *   - `<h1>`..`<h6>` → `#` 标题；`<blockquote>` → `> ` 引用；
 *   - 段落/块级元素之间用换行分隔，不再粘连；
 *   - 整个段落就是 JSON 时用 2 空格缩进重新序列化（保留缩进与换行）。
 */

/** 按块级语义处理的标签集合。 */
const STRUCTURED_BLOCK_TAGS = new Set([
  'p', 'div', 'section', 'article', 'main', 'header', 'footer', 'aside', 'nav',
  'figure', 'figcaption', 'details', 'summary', 'ul', 'ol', 'li', 'dl', 'dt', 'dd',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'pre', 'blockquote', 'hr',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'form', 'fieldset', 'legend',
]);

/**
 * 整段文本是不是合法 JSON：是 ⇒ 用 2 空格缩进重新序列化，保住缩进与换行。
 * 不是（或只是以 { / [ 开头的普通文本）⇒ 原样返回。
 *
 * @param {string} text
 * @returns {string}
 */
function formatJsonIfWhole(text) {
  const trimmed = text.trim();
  if (trimmed.length < 2) return text;
  const looksObject = trimmed.startsWith('{') && trimmed.endsWith('}');
  const looksArray = trimmed.startsWith('[') && trimmed.endsWith(']');
  if (!looksObject && !looksArray) return text;
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2);
  } catch {
    return text;
  }
}

/**
 * 判断节点是不是站点注入的「来源角标 / 引用徽标」。
 *
 * 2026-12-21 真机（Duck.ai 匿名）实测：
 *   - 行内引用按钮：`<button aria-label="显示引用">…<span data-citation-lead="5">
 *     weather.com.cn</span>…<span>2</span></button>`，按钮文字是 `weather.com.cn2`；
 *   - 早期版本是 `<a class=…><img><span data-citation-lead="1">Nobel Prize</span></a>`。
 * 这些都是站点 UI 角标，不是回复正文；按 `textContent` 抽会把域名+序号拼进产物
 * （报告里的 `qq.com1` 同一形状）。
 *
 * 只跳过「引用徽标自身」：带 `data-citation-lead` 的元素、包着它的 `<a>` / `<button>`、
 * 以及明确标成引用来源的按钮。普通 Markdown 链接（没有 `data-citation-lead`）保留。
 *
 * @param {Node} node
 * @returns {boolean}
 */
function isCitationArtifact(node) {
  if (!node || node.nodeType !== 1) return false;
  if (node.hasAttribute?.('data-citation-lead')) return true;
  const tag = node.tagName.toLowerCase();
  if (tag === 'a' || tag === 'button') {
    if (node.querySelector?.('[data-citation-lead]')) return true;
  }
  if (tag === 'button') {
    const label = (node.getAttribute?.('aria-label') || '').trim();
    if (/显示引用|Show sources|引用来源/i.test(label)) return true;
  }
  return false;
}

/**
 * 行内渲染：保留文本节点（含内部换行），`<br>` 转成换行。
 * @param {Node} node
 * @returns {string}
 */
function renderStructuredInline(node) {
  if (!node) return '';
  if (node.nodeType === 3) return node.textContent || '';
  if (node.nodeType !== 1) return '';
  const tag = node.tagName.toLowerCase();
  if (tag === 'br') return '\n';
  if (tag === 'script' || tag === 'style') return '';
  if (isCitationArtifact(node)) return '';
  let out = '';
  for (const child of node.childNodes || []) out += renderStructuredInline(child);
  return out;
}

function hasStructuredBlockChild(el) {
  if (!el || !el.children) return false;
  for (const child of el.children) {
    if (STRUCTURED_BLOCK_TAGS.has(child.tagName.toLowerCase())) return true;
  }
  return false;
}

function renderStructuredTable(table) {
  const rows = Array.from(table.querySelectorAll('tr')).filter(
    (row) => row.closest('table') === table,
  );
  const grid = [];
  for (const row of rows) {
    const cells = Array.from(row.children).filter((c) =>
      /^(td|th)$/i.test(c.tagName),
    );
    if (cells.length === 0) continue;
    grid.push(
      cells.map((cell) =>
        renderStructuredInline(cell)
          .replace(/\r\n?/g, '\n')
          .replace(/\s+/g, ' ')
          .trim()
          .replace(/\|/g, '\\|'),
      ),
    );
  }
  if (grid.length === 0) return '';
  const width = Math.max(...grid.map((r) => r.length), 1);
  const pad = (row) => {
    const next = row.slice();
    while (next.length < width) next.push('');
    return next;
  };
  const header = pad(grid[0]);
  const lines = [
    `| ${header.join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`,
  ];
  for (const row of grid.slice(1)) lines.push(`| ${pad(row).join(' | ')} |`);
  return lines.join('\n');
}

function renderStructuredCodeBlock(pre) {
  const codeEl = pre.querySelector?.('code') || pre;
  const cls = `${codeEl.getAttribute?.('class') || ''} ${pre.getAttribute?.('class') || ''}`;
  const langMatch = cls.match(/(?:language|lang)-([\w+#.-]+)/);
  const lang = langMatch ? langMatch[1] : (pre.getAttribute?.('data-language') || '');
  let text = (codeEl.textContent || '').replace(/\r\n?/g, '\n');
  text = text.replace(/^\n+/, '').replace(/\n+$/, '');
  if (lang.toLowerCase() === 'json') {
    try {
      text = JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      // 不是合法 JSON 就保持原文
    }
  }
  const fence = text.includes('```') ? '~~~' : '```';
  return `${fence}${lang}\n${text}\n${fence}`;
}

function renderStructuredList(list, ordered) {
  const lines = [];
  let index = 1;
  for (const child of list.children || []) {
    if (child.tagName.toLowerCase() !== 'li') continue;
    const marker = ordered ? `${index++}. ` : '- ';
    const inner = collectStructuredBlocks(child).join('\n');
    if (!inner.trim()) continue;
    const innerLines = inner.split('\n');
    lines.push(marker + (innerLines.shift() || ''));
    for (const line of innerLines) lines.push(line ? `  ${line}` : '');
  }
  return lines.join('\n');
}

function renderStructuredBlock(el) {
  const tag = el.tagName.toLowerCase();
  if (tag === 'table') return renderStructuredTable(el);
  if (tag === 'pre') return renderStructuredCodeBlock(el);
  if (tag === 'ul' || tag === 'ol') return renderStructuredList(el, tag === 'ol');
  if (tag === 'hr') return '---';
  if (/^h[1-6]$/.test(tag)) {
    const title = renderStructuredInline(el).replace(/\s+/g, ' ').trim();
    return title ? `${'#'.repeat(Number(tag[1]))} ${title}` : '';
  }
  if (tag === 'blockquote') {
    const inner = collectStructuredBlocks(el).join('\n\n');
    if (!inner) return '';
    return inner
      .split('\n')
      .map((line) => (line ? `> ${line}` : '>'))
      .join('\n');
  }
  if (tag === 'p') {
    const raw = renderStructuredInline(el)
      .replace(/\r\n?/g, '\n')
      .replace(/^\n+|\n+$/g, '')
      .trim();
    return raw ? formatJsonIfWhole(raw) : '';
  }
  if (hasStructuredBlockChild(el)) {
    return collectStructuredBlocks(el).join('\n\n');
  }
  const raw = renderStructuredInline(el).replace(/\r\n?/g, '\n').trim();
  return raw ? formatJsonIfWhole(raw) : '';
}

function collectStructuredBlocks(node) {
  const blocks = [];
  let inline = '';
  const hasBlocks = node.nodeType === 1 && hasStructuredBlockChild(node);
  const flushInline = () => {
    const text = inline.replace(/\r\n?/g, '\n').replace(/^[ \t\n]+|[ \t\n]+$/g, '');
    if (text) blocks.push(formatJsonIfWhole(text));
    inline = '';
  };
  for (const child of node.childNodes || []) {
    if (child.nodeType === 3) {
      const text = child.textContent || '';
      // 块级元素之间的排版空白（换行/缩进）不是正文，丢掉
      if (hasBlocks && !/\S/.test(text)) continue;
      inline += text;
      continue;
    }
    if (child.nodeType !== 1) continue;
    if (isCitationArtifact(child)) continue;
    const tag = child.tagName.toLowerCase();
    if (tag === 'br') {
      inline += '\n';
      continue;
    }
    if (STRUCTURED_BLOCK_TAGS.has(tag)) {
      flushInline();
      const rendered = renderStructuredBlock(child);
      if (rendered) blocks.push(rendered);
    } else {
      inline += renderStructuredInline(child);
    }
  }
  flushInline();
  return blocks;
}

/**
 * 把回复内容元素按 DOM 结构序列化成保留块级结构的文本。
 *
 * @param {Element|{textContent?: string}|null} root
 * @returns {string}
 */
export function serializeStructuredText(root) {
  if (!root) return '';
  if (root.nodeType !== 1) {
    return typeof root.textContent === 'string' ? root.textContent.trim() : '';
  }
  const tag = (root.tagName || '').toLowerCase();
  const rendered = STRUCTURED_BLOCK_TAGS.has(tag)
    ? renderStructuredBlock(root)
    : collectStructuredBlocks(root).join('\n\n');
  return rendered.replace(/\r\n?/g, '\n').trim();
}

/**
 * 提取消息内容（通用实现）
 * @param {HTMLElement} messageElement - 消息元素
 * @param {string[]} contentSelectors - 内容选择器数组
 * @returns {string}
 */
export function extractMessageContent(messageElement, contentSelectors = []) {
  if (!messageElement) return '';

  for (const selector of contentSelectors) {
    // 先看**元素自身**再找后代：markdown 容器可能与消息卡是同一个元素，
    // 只查后代会漏掉它（qianwen-contract 的「同元素」用例钉着这一点）。
    const self = messageElement.matches?.(selector) ? messageElement : null;
    const contentEl = self || messageElement.querySelector(selector);
    if (contentEl) return serializeStructuredText(contentEl);
  }

  // 契约收紧（2026-11-04）：给了 contentSelectors 却一个都没命中时，
  // **禁止**回退整卡 textContent——那会把「正在思考中」「阅读技能并构思」
  // 这类状态条文本混进正文（千问真机第二轮 step_2/step_3 的污染实锤），
  // 短短几行状态条就够把碎片顶过长度闸门。返回空串让等待继续，
  // 等真正的正文容器渲染出来再取。
  if (contentSelectors.length > 0) return '';

  return serializeStructuredText(messageElement);
}

/**
 * 延迟工具函数
 */
export function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}