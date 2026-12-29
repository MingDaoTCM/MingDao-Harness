// v0.14.0 M-07（共享 Markdown 行内规则）：code span 内的文本不得再被强调/链接解析。
//
// 审计缺陷：`src/web/markdown-core.js` 的 `inlineMarkdown` 先把 `` `...` `` 换成 `<code>`，
// 随后继续对整串执行 `**` / `*` / `[]()` 替换 → `` `**a**` `` 变 `<code><b>a</b></code>`、
// `` `[x](https://e.com)` `` 变链接、`` `a*b*c` `` 变斜体（v0.13.2 合并共享解析器引入的回归）。
// 修复：先提取 code span 为占位符，只对 span 外文本做行内规则，最后回填 `<code>`。
//
// 覆盖（零网络）：三种审计输入 / span 外仍正常 / 未闭合反引号 / 多重 span / 空 span /
//                代码内 `$&`/`$1` 不被当成替换语法 / 占位符哨兵与输入 NUL 冲突 / XSS 转义 /
//                聊天正文与交付物预览两套解析器行为一致。
//
// 运行：node test/markdown-inline-code.js
import assert from 'node:assert/strict';
import { inlineMarkdown, escapeHtml } from '../src/web/markdown-core.js';
import { renderMarkdown } from '../src/web/util.js';
import { markdownMini } from '../src/web/preview.js';

let passed = 0;
/** @param {string} name */
const ok = (name) => {
  passed += 1;
  console.log(`  ✓ ${name}`);
};
/** @param {string} actual @param {string} expected @param {string} msg */
function eq(actual, expected, msg) {
  assert.equal(actual, expected, `${msg}（实际 ${JSON.stringify(actual)}）`);
}

// ① 三种审计输入：code span 内不解析强调/链接
{
  eq(inlineMarkdown('`**a**`'), '<code>**a**</code>', 'code span 内的 **a** 不得变粗体');
  eq(inlineMarkdown('`**a**`').includes('<b>'), false, 'code span 内不得出现 <b>');
  ok('① 审计输入 1：`**a**` → <code>**a**</code>（不嵌套 <b>）');

  eq(inlineMarkdown('`[x](https://e.com)`'), '<code>[x](https://e.com)</code>', 'code span 内的 [x](url) 不得变链接');
  eq(inlineMarkdown('`[x](https://e.com)`').includes('<a '), false, 'code span 内不得出现 <a>');
  ok('② 审计输入 2：`[x](https://e.com)` → <code>[x](https://e.com)</code>（不成锚点）');

  eq(inlineMarkdown('`a*b*c`'), '<code>a*b*c</code>', 'code span 内的 a*b*c 不得变斜体');
  eq(inlineMarkdown('`a*b*c`').includes('<i>'), false, 'code span 内不得出现 <i>');
  ok('③ 审计输入 3：`a*b*c` → <code>a*b*c</code>（不嵌套 <i>）');
}

// ② code span 之外：行内规则仍正常
{
  eq(inlineMarkdown('**bold**'), '<b>bold</b>', 'span 外 **bold** 仍渲染粗体');
  eq(inlineMarkdown('*italic*'), '<i>italic</i>', 'span 外 *italic* 仍渲染斜体');
  eq(inlineMarkdown('a*b*c'), 'a<i>b</i>c', 'span 外 a*b*c 仍按旧规则渲染斜体（行为不回退）');
  ok('④ span 外：**bold** / *italic* / a*b*c 仍按旧规则渲染');

  eq(
    inlineMarkdown('[link](https://example.com/a?x=1&amp;y=2)'),
    '<a href="https://example.com/a?x=1&amp;y=2" target="_blank" rel="noopener">link</a>',
    'span 外 http(s) 链接仍渲染锚点'
  );
  eq(inlineMarkdown('[x](javascript:alert(1))'), '[x](javascript:alert(1))', 'span 外危险协议仍不造锚点');
  ok('⑤ span 外：http(s) 链接仍渲染锚点；javascript: 仍不造锚点');
}

// ③ 未闭合反引号：按字面量保留，后续文本仍正常解析
{
  eq(inlineMarkdown('`**a**'), '`<b>a</b>', '未闭合反引号保留为字面量，后面的 **a** 仍正常加粗');
  eq(inlineMarkdown('a`b'), 'a`b', '未闭合反引号原样保留');
  ok('⑥ 未闭合反引号：不吞后续文本（字面量保留 + 后续加粗仍正常）');

  eq(inlineMarkdown('`a*b*c'), '`a<i>b</i>c', '未闭合反引号后的 *b* 仍按旧规则解析');
  ok('⑦ 未闭合反引号后的斜体仍按旧正则口径解析');
}

// ④ 多重 span / 相邻 span / 空 span / 跨 span 的强调
{
  eq(
    inlineMarkdown('`a` and **`b*c*d`** and `e[1](https://x)`'),
    '<code>a</code> and <b><code>b*c*d</code></b> and <code>e[1](https://x)</code>',
    '多重 span：各自内部不解析，span 之间的粗体仍生效'
  );
  ok('⑧ 多重 span：各自内部不解析，span 之间的粗体仍生效');

  eq(inlineMarkdown('`a``b`'), '<code>a</code><code>b</code>', '相邻两个 code span 都正确回填');
  eq(inlineMarkdown('``'), '``', '空 span（两个反引号）保持字面量（旧版 `[^`]+` 不匹配）');
  ok('⑨ 相邻 span 都回填；空 span 保持字面量（与旧版一致）');

  eq(inlineMarkdown('**a `x*y` b**'), '<b>a <code>x*y</code> b</b>', '强调可以跨 code span 包裹（占位符不破坏 <b> 规则）');
  eq(inlineMarkdown('`a`b`c`'), '<code>a</code>b<code>c</code>', '反引号成对配对：中间孤立的 b 留在 span 外');
  ok('⑩ 跨 span 强调可包裹；成对反引号配对符合旧口径');
}

// ⑤ 回填安全：代码内容里的 `$&` / `$1` 不得被 replace 当替换语法；占位符不与输入冲突
{
  eq(inlineMarkdown('`$& $1 $$`'), '<code>$& $1 $$</code>', '代码内容里的 $& / $1 原样保留（不是替换语法）');
  ok('⑪ 回填安全：代码内容里的 $& / $1 / $$ 不被 replace 当替换语法');

  eq(inlineMarkdown('\u0000`a*b*c`\u0000'), '\u0000<code>a*b*c</code>\u0000', '输入含 NUL 时占位符哨兵自动避让');
  eq(inlineMarkdown('`a`\u0000`b`'), '<code>a</code>\u0000<code>b</code>', 'NUL 与多个 span 混排仍正确回填');
  ok('⑫ 占位符哨兵避让输入里的 NUL（不与相邻字符组成哨兵）');
}

// ⑥ 转义/XSS：code span 内容先转义再进 <code>，不产生可执行标签
{
  const raw = escapeHtml('<img src=x onerror=alert(1)> `**x**`');
  eq(
    inlineMarkdown(raw),
    '&lt;img src=x onerror=alert(1)&gt; <code>**x**</code>',
    '已转义文本里的 code span 内容保持转义（不二次解析）'
  );
  ok('⑬ XSS：已转义文本里的 code span 内容保持转义、不二次解析');

  const codeOnly = inlineMarkdown(escapeHtml('`<script>alert(1)</script>`'));
  eq(codeOnly, '<code>&lt;script&gt;alert(1)&lt;/script&gt;</code>', 'code span 内的原始标签必须被转义');
  assert.equal(codeOnly.includes('<script>'), false, 'code span 不得出现可执行 <script>');
  ok('⑭ XSS：code span 内的原始标签必须转义，不产生可执行 <script>');
}

// ⑦ 两套解析器（聊天正文 / 交付物预览）经由共享 inlineMarkdown 行为一致
{
  const doc = '示例：`**a**`、`[x](https://e.com)`、`a*b*c`，以及 **粗体** 和 [链接](https://e.com)。';
  const chat = renderMarkdown(doc);
  const preview = markdownMini(doc).html;
  for (const [name, out] of [['chat', chat], ['preview', preview]]) {
    assert.ok(out.includes('<code>**a**</code>'), `${name}：code span 内 **a** 保持字面量`);
    assert.ok(out.includes('<code>[x](https://e.com)</code>'), `${name}：code span 内链接语法保持字面量`);
    assert.ok(out.includes('<code>a*b*c</code>'), `${name}：code span 内 a*b*c 保持字面量`);
    assert.ok(out.includes('<b>粗体</b>'), `${name}：span 外粗体仍渲染`);
    assert.ok(out.includes('<a href="https://e.com"'), `${name}：span 外链接仍渲染`);
    assert.equal(out.includes('<code><b>a</b></code>'), false, `${name}：不得再出现 code 内嵌套 <b>`);
    assert.equal(out.includes('<code><i>b</i></code>'), false, `${name}：不得再出现 code 内嵌套 <i>`);
  }
  ok('⑮ 聊天正文：code span 内字面量、span 外粗体/链接仍渲染，无嵌套强调');

  assert.equal(chat, preview, '同一文档在聊天正文与交付物预览中的输出逐字一致');
  ok('⑯ 交付物预览与聊天正文：同一文档输出逐字一致（共享解析器不漂移）');
}

console.log(`\nmarkdown-inline-code：${passed} 项全部通过`);
