/**
 * 结构化输出抽取（2026-12-18 能力边界实测阻塞缺陷）。
 *
 * ## 缺陷长什么样
 *
 * Duck.ai 把 Markdown 渲染成 HTML：表格变成真正的 `<table>`，段落是 `<p>`。
 * 旧 `extractMessageContent` 直接 `contentEl.textContent.trim()`：
 *   - `<th>名称</th><th>数量</th>…<td>龙井</td>…` 被拼成
 *     `名称数量备注龙井2绿茶丝绸1织物`（无分隔，下游无法解析）；
 *   - 段落/列表/代码块之间没有换行；
 *   - JSON 段落丢失缩进。
 *
 * 修复后走 `serializeStructuredText`：表格 → Markdown 管道表格，
 * 代码块 → 围栏代码块，列表 → `-` / `1.`，块之间用换行分隔，
 * 整段 JSON 用 2 空格缩进重新序列化。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

import {
  extractMessageContent,
  serializeStructuredText,
} from "../src/platforms/adapter-utils.js";
import { SELECTORS as DUCK_SELECTORS } from "../src/platforms/duck-adapter.js";

function domOf(html) {
  const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, {
    url: "https://duck.ai/",
  });
  global.window = dom.window;
  global.document = dom.window.document;
  return dom;
}

test("Duck 结构化回复：表格保留管道符行列分隔，JSON 保留缩进与换行，块之间有换行", () => {
  const dom = domOf(`
    <div data-testid="user-message"><p>请原样输出</p></div>
    <div class="reply-card">
      <div>Duck.ai 说</div>
      <div class="space-y-4 whitespace-normal *:first:mt-0 *:last:mb-0">
        <p>{
"city": "杭州",
"items": ["龙井", "丝绸"],
"count": 2
}</p>


        <div role="region" aria-label="表格" tabindex="0">
          <table>
            <thead><tr><th>名称</th><th>数量</th><th>备注</th></tr></thead>
            <tbody>
              <tr><td>龙井</td><td>2</td><td>绿茶</td></tr>
              <tr><td>丝绸</td><td>1</td><td>织物</td></tr>
            </tbody>
          </table>
        </div>
        <p>END-STRUCTURED-7788</p>
      </div>
    </div>
  `);
  const reply = dom.window.document.querySelector('[data-testid="user-message"] + div');
  const content = extractMessageContent(reply, DUCK_SELECTORS.messageContent);

  assert.equal(
    content,
    [
      '{',
      '  "city": "杭州",',
      '  "items": [',
      '    "龙井",',
      '    "丝绸"',
      '  ],',
      '  "count": 2',
      '}',
      '',
      '| 名称 | 数量 | 备注 |',
      '| --- | --- | --- |',
      '| 龙井 | 2 | 绿茶 |',
      '| 丝绸 | 1 | 织物 |',
      '',
      'END-STRUCTURED-7788',
    ].join('\n'),
    `结构化回复被压平或格式错乱：\n${content}`,
  );
  assert.ok(
    !content.includes('名称数量备注龙井2绿茶丝绸1织物'),
    '表格单元格不能被无分隔拼成一串',
  );
});

test("表格单元格里的管道符会转义，换行折成空格；缺表头时首行当表头", () => {
  const dom = domOf(`
    <table>
      <tbody>
        <tr><td>a|b</td><td>多行
        内容</td></tr>
        <tr><td>c</td><td>d</td></tr>
      </tbody>
    </table>
  `);
  const content = serializeStructuredText(dom.window.document.querySelector('table'));
  assert.equal(
    content,
    ['| a\\|b | 多行 内容 |', '| --- | --- |', '| c | d |'].join('\n'),
    content,
  );
});

test("代码块：fenced 围栏保留原文缩进与换行；json 代码块规整为 2 空格缩进", () => {
  const dom = domOf(`
    <pre><code class="language-json">{"city":"杭州","items":["龙井"],"count":2}</code></pre>
  `);
  const jsonBlock = serializeStructuredText(dom.window.document.querySelector('pre'));
  assert.equal(
    jsonBlock,
    ['```json', '{', '  "city": "杭州",', '  "items": [', '    "龙井"', '  ],', '  "count": 2', '}', '```'].join('\n'),
    jsonBlock,
  );

  const dom2 = domOf(`
    <pre><code class="language-python">def add(a, b):
    result = a + b
    return result</code></pre>
  `);
  const pyBlock = serializeStructuredText(dom2.window.document.querySelector('pre'));
  assert.equal(
    pyBlock,
    ['```python', 'def add(a, b):', '    result = a + b', '    return result', '```'].join('\n'),
    pyBlock,
  );
});

test("列表：无序/有序都保留行分隔与编号（嵌套列表缩进）", () => {
  const dom = domOf(`
    <div class="markdown">
      <ul>
        <li>第一项</li>
        <li>第二项
          <ul><li>子项</li></ul>
        </li>
      </ul>
      <ol>
        <li>步骤一</li>
        <li>步骤二</li>
      </ol>
    </div>
  `);
  const content = serializeStructuredText(dom.window.document.querySelector('.markdown'));
  assert.match(content, /- 第一项\n- 第二项\n {2}- 子项/, content);
  assert.match(content, /\n\n1\. 步骤一\n2\. 步骤二/, content);
});

test("段落 / br / 标题 / 引用：块之间不再粘连", () => {
  const dom = domOf(`
    <div class="markdown">
      <h2>小标题</h2>
      <p>第一段<br>第二行</p>
      <p>第二段</p>
      <blockquote><p>引用一句</p></blockquote>
    </div>
  `);
  const content = serializeStructuredText(dom.window.document.querySelector('.markdown'));
  assert.equal(
    content,
    ['## 小标题', '', '第一段', '第二行', '', '第二段', '', '> 引用一句'].join('\n'),
    content,
  );
});

test("纯文本与嵌套行内标签保持原语义（不引入多余换行）", () => {
  const dom = domOf(`<div class="markdown"><p>天气<strong>晴朗</strong>，适合出门。</p></div>`);
  assert.equal(
    serializeStructuredText(dom.window.document.querySelector('.markdown')),
    '天气晴朗，适合出门。',
  );

  // 普通单行元素（无块级子节点）与旧契约一致
  const dom2 = domOf(`<div class="answer">最新回答</div>`);
  assert.equal(
    extractMessageContent(dom2.window.document.querySelector('.answer'), ['.answer']),
    '最新回答',
  );
});

test("契约不变：内容选择器一个都没命中时仍返回空串，不回退整卡 textContent", () => {
  const dom = domOf(`
    <div class="answer-common-card">
      <div class="status-row">努力工作中 用时4秒</div>
    </div>
  `);
  const card = dom.window.document.querySelector('.answer-common-card');
  assert.equal(extractMessageContent(card, ['.qk-markdown']), '');
});
