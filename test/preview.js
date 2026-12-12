// 交付物预览 / 编辑重发的纯函数层回归套件（UI v2 §13.1 / §13.3）。
//
// 运行：node test/preview.js
//
// 本套件钉住 `src/web/preview.js` 的**行为边界**（零网络、零 DOM——该模块刻意不 import
// util.js，所以可以纯 node 直测）：
//   ① 类型判定：文本/图片/其它三分，`.svg` 必须归**文本**（当图片渲染 = 在本源执行交付物脚本）；
//   ② MIME：图片给真类型，文本（含 .svg）一律 `text/plain`，其它退二进制；
//   ③ CSV：基本表格 / 引号内的逗号与换行 / `""` 转义 / CRLF / BOM / 200 行截断；
//   ④ Markdown 最小渲染：标题/列表/粗体/行内代码/代码块/表格/链接，且 **XSS 全转义**
//      （`<script>`、`<img onerror>`、`javascript:` 链接都不得变成可执行节点）；
//   ⑤ 截断：200 行 / 512KB 口径的数据形状（服务端 512KB 在 test/artifact-api.js 验）；
//   ⑥ 编辑重发的 `keep` 计算：UI 第 k 条用户消息 → 会话 messages 下标（跳过 system/tool）；
//   ⑦ 列表行视图模型：图标 / 文件名 / 大小 · 时间。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const P = await import(pathToFileURL(path.join(root, 'src', 'web', 'preview.js')).href);

let passed = 0;
/** @param {string} name */
function ok(name) {
  passed += 1;
  console.log(`  ✓ ${name}`);
}

try {
  // ---------- ① 类型判定 ----------
  {
    assert.equal(P.artifactKindOf('a.md'), 'text');
    assert.equal(P.artifactKindOf('a.MD'), 'text', '扩展名判定必须大小写不敏感');
    assert.equal(P.artifactKindOf('/tmp/x.py'), 'text');
    assert.equal(P.artifactKindOf('C:\\work\\报告.csv'), 'text', 'Windows 路径分隔符也要能取扩展名');
    assert.equal(P.artifactKindOf('pic.png'), 'image', 'pic.png 必须是 image');
    assert.equal(P.artifactKindOf('PIC.JPEG'), 'image');
    assert.equal(P.artifactKindOf('x.webp'), 'image');
    assert.equal(P.artifactKindOf('x.gif'), 'image');
    assert.equal(P.artifactKindOf('logo.svg'), 'text', '.svg 必须归文本（防止按图片渲染执行脚本）');
    assert.equal(P.artifactKindOf('report.pdf'), 'other');
    assert.equal(P.artifactKindOf('noext'), 'other');
    assert.equal(P.artifactKindOf('dir.d/file'), 'other', '目录名里的点不算扩展名（按 basename 判定）');
    assert.equal(P.artifactKindOf('.bashrc'), 'other', '点开头的隐藏文件没有扩展名');
    assert.equal(P.extOf('a.tar.gz'), 'gz');
    ok('① 类型判定：text/image/other 三分 + 大小写/Windows 路径/.svg 归文本/无扩展名');
  }

  // ---------- ② MIME ----------
  {
    assert.equal(P.artifactMime('a.png'), 'image/png');
    assert.equal(P.artifactMime('a.jpg'), 'image/jpeg');
    assert.equal(P.artifactMime('a.jpeg'), 'image/jpeg');
    assert.equal(P.artifactMime('a.gif'), 'image/gif');
    assert.equal(P.artifactMime('a.webp'), 'image/webp');
    assert.equal(P.artifactMime('logo.svg'), 'text/plain; charset=utf-8', '.svg 只能按 text/plain');
    assert.equal(P.artifactMime('a.md'), 'text/plain; charset=utf-8');
    assert.equal(P.artifactMime('a.pdf'), 'application/octet-stream');
    ok('② MIME：图片真类型、文本（含 .svg）text/plain、其它 octet-stream');
  }

  // ---------- ③ CSV ----------
  {
    const r = P.csvPreview('name,age\n张三,30\n李四,25\n');
    assert.deepEqual(r.headers, ['name', 'age']);
    assert.deepEqual(r.rows, [['张三', '30'], ['李四', '25']]);
    assert.equal(r.totalRows, 2);
    assert.equal(r.truncated, false);
    assert.equal(r.columns, 2);
    ok('③ CSV：基本表头 + 两行数据');
  }
  {
    // 引号内的逗号 / `""` 转义 / 引号内的换行
    const r = P.csvPreview('a,b\n"x,y","他说""好"""\n"多\n行",z\n');
    assert.deepEqual(r.rows, [['x,y', '他说"好"'], ['多\n行', 'z']], 'CSV 引号内的逗号/转义引号/换行必须解析正确');
    assert.equal(r.totalRows, 2);
    ok('④ CSV：引号内逗号 / `""` 转义 / 字段内换行');
  }
  {
    // CRLF + BOM + 空字段
    const r = P.csvPreview('\ufeffa,b,c\r\n1,,\r\n2,3,4\r\n');
    assert.deepEqual(r.headers, ['a', 'b', 'c']);
    assert.deepEqual(r.rows, [['1', '', ''], ['2', '3', '4']]);
    assert.equal(P.csvPreview('').totalRows, 0);
    assert.deepEqual(P.csvPreview('').headers, []);
    assert.equal(P.csvPreview('a,b\n').totalRows, 0, '只有表头时数据行数为 0');
    ok('⑤ CSV：CRLF + BOM + 空字段；空文件/只有表头不产生幽灵行');
  }
  {
    const all = Array.from({ length: 250 }, (_, i) => `k${i},v${i}`).join('\n');
    const r = P.csvPreview('k,v\n' + all + '\n');
    assert.equal(r.totalRows, 250, 'totalRows 是完整数据行数（不受预览截断影响）');
    assert.equal(r.rows.length, P.PREVIEW_CSV_ROWS, '预览行数必须截到 200');
    assert.equal(r.truncated, true);
    assert.deepEqual(r.rows[0], ['k0', 'v0']);
    assert.deepEqual(r.rows[199], ['k199', 'v199']);
    ok('⑥ CSV 截断：200 行上限 + totalRows/truncated 准确');
  }

  // ---------- ④ Markdown 最小渲染 ----------
  {
    const r = P.markdownMini('# 标题\n\n- 一\n- 二\n\n**粗** 与 `code` 与 [链接](https://example.com/a?x=1)\n');
    assert.ok(r.html.includes('<h1>标题</h1>'), '标题应渲染为 h1');
    assert.ok(r.html.includes('<ul><li>一</li><li>二</li></ul>'), '无序列表应渲染为 ul/li');
    assert.ok(r.html.includes('<b>粗</b>'), '**粗** 应渲染为 b');
    assert.ok(r.html.includes('<code>code</code>'), '行内代码应渲染为 code');
    assert.ok(
      r.html.includes('<a href="https://example.com/a?x=1" target="_blank" rel="noopener">链接</a>'),
      'https 链接应渲染成锚点（带 rel=noopener）'
    );
    assert.equal(r.truncated, false);
    ok('⑦ Markdown：标题 / 列表 / 粗体 / 行内代码 / 链接');
  }
  {
    // 代码块先转义再包 <pre><code>，绝不把 ``` 里的标签当 HTML
    const r = P.markdownMini('```js\nconst a = "<script>alert(1)<\/script>";\n```\n');
    assert.ok(r.html.includes('<pre class="md-pre" data-lang="js">'), '代码块应带语言标记');
    assert.ok(r.html.includes('&lt;script&gt;'), '代码块内容必须转义');
    assert.ok(!r.html.includes('<script>'), '代码块里绝不允许出现可执行 <script>');
    ok('⑧ Markdown 代码块：语言标记 + 内容全转义（无 <script>）');
  }
  {
    // XSS：正文里的原始 HTML 一律转义；javascript: 链接不造锚点
    const r = P.markdownMini('段落 <img src=x onerror=alert(1)> 结束\n\n[x](javascript:alert(1))\n');
    assert.ok(!r.html.includes('<img'), '正文里的 <img> 必须被转义');
    assert.ok(r.html.includes('&lt;img src=x onerror=alert(1)&gt;'), '原始标签必须逐字转义');
    assert.ok(!/href="javascript:/i.test(r.html), 'javascript: 不得成为 href');
    ok('⑨ Markdown XSS：原始标签转义 + javascript: 链接不作锚点');
  }
  {
    const r = P.markdownMini('| 名字 | 值 |\n| --- | --- |\n| a | <b>粗</b> |\n');
    assert.ok(r.html.includes('<table class="md-table">'), '表格应渲染为 table');
    assert.ok(r.html.includes('<th>名字</th><th>值</th>'), '表头应是 th');
    assert.ok(r.html.includes('&lt;b&gt;粗&lt;/b&gt;'), '表格单元格里的原始标签必须转义');
    assert.ok(!r.html.includes('<b>粗</b><'), '表格里不得出现未转义的 b 标签节点');
    ok('⑩ Markdown 表格：th/td + 单元格转义');
  }
  {
    // 非 http(s) 链接与普通段落
    const r = P.markdownMini('> 引用\n\n---\n\n纯文本');
    assert.ok(r.html.includes('<blockquote>引用</blockquote>'), '引用应渲染为 blockquote');
    assert.ok(r.html.includes('<hr>'), '--- 应渲染为分割线');
    assert.ok(r.html.includes('<p>纯文本</p>'), '段落应渲染为 p');
    // 行数上限（表格/预览屏保）
    const big = P.markdownMini(Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n\n'), { maxLines: 10 });
    assert.equal(big.truncated, true);
    ok('⑪ Markdown：引用 / 分割线 / 段落 / maxLines 截断');
  }

  // ---------- ⑤ 文本截断 ----------
  {
    const lines = Array.from({ length: 250 }, (_, i) => `l${i}`).join('\n');
    const r = P.previewLines(lines);
    assert.equal(r.totalLines, 250);
    assert.equal(r.lines, 200, 'lines 必须是 200（预览行数上限）');
    assert.equal(r.truncated, true);
    assert.equal(r.text.split('\n').length, 200);
    assert.equal(r.text.split('\n')[199], 'l199', '截断必须保留前 200 行（含第 200 行）');
    assert.equal(P.previewLines('a\nb\n').truncated, false, '末尾换行不产生幽灵行');
    assert.equal(P.previewLines('a\nb\n').totalLines, 2);
    assert.equal(P.PREVIEW_MAX_LINES, 200);
    ok('⑫ previewLines：200 行上限 / totalLines / 末尾换行不误报截断');
  }
  {
    const code = P.codeLines('a\n  b\r\nc\n');
    assert.deepEqual(code, ['a', '  b', 'c'], '代码行保留缩进、归一 CRLF、去末尾空行');
    assert.deepEqual(P.codeLines(''), []);
    ok('⑬ codeLines：保留缩进 / 归一 CRLF / 空文本无幽灵行');
  }

  // ---------- ⑥ 编辑重发：keep 计算 ----------
  {
    const msgs = [
      { role: 'system', content: '（系统提示）' },
      { role: 'user', content: 'u1' },
      { role: 'assistant', content: 'a1' },
      { role: 'tool', content: 't1' },
      { role: 'user', content: 'u2' },
      { role: 'assistant', content: 'a2' },
      { role: 'user', content: 'u3' },
    ];
    assert.equal(P.truncateKeepFor(msgs, 1), 1, '第 1 条用户消息的下标是 1（keep=1 表示保留 system）');
    assert.equal(P.truncateKeepFor(msgs, 2), 4, '第 2 条用户消息的下标是 4（跳过 assistant/tool）');
    assert.equal(P.truncateKeepFor(msgs, 3), 6);
    assert.equal(P.truncateKeepFor(msgs, 4), -1, '越界序号返回 -1（调用方必须拒绝而不是猜）');
    assert.equal(P.truncateKeepFor(msgs, 0), -1);
    assert.equal(P.truncateKeepFor(msgs, 1.5), -1, '非整数序号必须拒绝');
    assert.equal(P.truncateKeepFor(msgs, 'x'), -1);
    assert.equal(P.truncateKeepFor(null, 1), -1);
    assert.equal(P.truncateKeepFor([{ role: 'assistant' }], 1), -1);
    assert.equal(P.UNDO_WINDOW_MS, 10000, '撤销窗口必须是 10 秒');
    ok('⑭ truncateKeepFor：UI 用户消息次序 → messages 下标（含越界/非整数/无用户消息）');
  }

  // ---------- ⑦ 列表行视图模型 ----------
  {
    const now = new Date(2026, 11, 12, 15, 30, 0); // 本地时间 2026-12-12 15:30
    const t = new Date(2026, 11, 12, 9, 5, 0).getTime();
    const row = P.artifactRowView({ path: '/w/报告.md', size: 2048, mtimeMs: t, kind: 'text' }, now);
    assert.equal(row.name, '报告.md');
    assert.equal(row.icon, '📝');
    assert.equal(row.meta, '2.0 KB · 09:05', '当天文件只显示 HH:mm');

    const old = P.artifactRowView({ path: '/w/a.csv', size: 300, mtimeMs: new Date(2026, 11, 1, 8, 0, 0).getTime() }, now);
    assert.equal(old.meta, '300 B · 12-01 08:00', '更早的文件显示 MM-DD HH:mm');
    assert.equal(old.icon, '📊');
    assert.equal(P.artifactRowView({ path: '/w/pic.png' }, now).icon, '🖼');
    assert.equal(P.artifactRowView({ path: '/w/list.pdf' }, now).icon, '📦');
    assert.equal(P.artifactRowView({ path: '/w/x', size: 0 }, now).meta, '0 B', '没有时间时不拼出孤零零的分隔符');
    ok('⑮ artifactRowView：图标 / 文件名 / 大小 · 时间（当天 vs 更早）');
  }
  {
    assert.equal(P.fmtBytes(0), '0 B');
    assert.equal(P.fmtBytes(1023), '1023 B');
    assert.equal(P.fmtBytes(1024), '1.0 KB');
    assert.equal(P.fmtBytes(1024 * 1024 * 1.5), '1.5 MB');
    assert.equal(P.fmtBytes(-1), '—');
    assert.equal(P.fmtBytes('x'), '—');
    assert.equal(P.fmtBytes(1024 * 1024 * 1024 * 120), '120 GB');
    ok('⑯ fmtBytes：B/KB/MB/GB 与非法输入');
  }
  // ---------- ⑧ 交付物路径归一化（工具给的是相对路径，端点只收绝对路径） ----------
  {
    assert.equal(P.absoluteArtifactPath('报告.md', '/w'), '/w/报告.md', '相对路径必须补工作空间根');
    assert.equal(P.absoluteArtifactPath('./sub/a.md', '/w/'), '/w/sub/a.md', '去掉 ./ 与重复分隔符');
    assert.equal(P.absoluteArtifactPath('../b.md', '/w/p'), '/w/b.md', '`..` 按词法回退');
    assert.equal(P.absoluteArtifactPath('/x/y.md', '/w'), '/x/y.md', '已是绝对路径不得再拼根');
    assert.equal(P.absoluteArtifactPath('C:\\ws\\a.md', 'C:\\z'), 'C:\\ws\\a.md', 'Windows 绝对路径原样保留');
    assert.equal(P.absoluteArtifactPath('a.md', 'C:\\ws\\proj'), 'C:\\ws\\proj\\a.md', 'Windows 相对路径用反斜杠拼接');
    assert.equal(P.absoluteArtifactPath('', '/w'), '');
    assert.equal(P.absoluteArtifactPath('a.md', ''), 'a.md', '没有工作空间根时退回原样（后续由端点如实 400）');
    ok('⑰ absoluteArtifactPath：相对→绝对 / `..` 词法归一 / Windows 盘符 / 无根回落');
  }
} finally {
  // 本套件只读内存，无临时目录需要清理。
}

console.log(`\n✅ test/preview.js：${passed} 项通过`);
