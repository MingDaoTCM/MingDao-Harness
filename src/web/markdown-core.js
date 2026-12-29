// v0.13.2 U6：Markdown 共享规则（单一实现）。
//
// 背景（审计 U6）：仓库里有两套 Markdown 解析器——
//   · `util.js#renderMarkdown`（聊天正文，带语法高亮/复制按钮）——不支持表格；
//   · `preview.js#markdownMini`（交付物 md 预览）——支持表格，但 flushList 总输出 `<ul>`（有序列表错误）。
// 两套各写一份行内规则 / 表格识别，改一处漏一处。现在把它们**共享的规则**收在这里：
// 行内元素（code/bold/italic/安全链接）、表格识别与表格 HTML、三种分割线。
// 块级容器与输出形态（聊天要高亮代码块 + 复制按钮；预览要逐行 `<span>`）仍各自由调用方决定——
// 那是两种**外观**，不是两套规则。
//
// 本模块零 DOM、零全局依赖；只接受/返回字符串，输出 HTML 前所有用户文本都已被转义。

/**
 * HTML 转义（共享唯一实现）。`preview.js#escHtml` / `util.js#esc` 都从这里取同一语义。
 * @param {unknown} s
 * @returns {string}
 */
export function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * URL 是否可作 `href`：只放行 http(s)。`javascript:` / `data:` / `vbscript:` 一律不当链接。
 * @param {unknown} url
 * @returns {boolean}
 */
export function safeHref(url) {
  return /^https?:\/\//i.test(String(url ?? ''));
}

/**
 * 行内元素：**入参必须已经是转义后的文本**（顺序：先 esc 再转换，禁止把原文直插 HTML）。
 * 支持 `code` / **bold** / *italic* / [text](https?://url)。
 * 聊天正文与预览共用这一份规则（此前两套正则的斜体 / 链接判定不同）。
 *
 * v0.14.0（M-07）：先把 code span 提取成占位符，只对代码 span **之外**的文本执行
 * bold/italic/link，最后回填 `<code>`——代码里的 `**a**` / `a*b*c` / `[x](url)`
 * 不再被二次解析（v0.13.2 合并共享解析器时引入的回归）。
 * 占位符由输入里不存在的哨兵拼成（不含 `*[]()` 等规则字符）；回填用 split 而非
 * `replace` 的替换串，避免代码内容里的 `$&` / `$1` 被当成替换语法。
 * 未闭合（或空）的反引号按字面量处理，后面的文本仍正常解析（与旧正则口径一致）。
 * @param {string} escaped
 * @returns {string}
 */
export function inlineMarkdown(escaped) {
  const src = String(escaped ?? '');
  // 从输入里挑一个**不存在的单个字符**作哨兵（私用区优先）。单字符且不在输入里，
  // 所以与相邻输入字符拼接也不会意外组成哨兵（早期用「NUL 重复」会在输入含 NUL 时错位）。
  let nonce = '';
  for (let cp = 0xe000; cp <= 0xf8ff; cp += 1) {
    const ch = String.fromCodePoint(cp);
    if (!src.includes(ch)) {
      nonce = ch;
      break;
    }
  }
  if (!nonce) {
    // 极端输入（含全部私用区）：退回 ASCII 之外的控制字符（生成 HTML 用不到）。
    for (let cp = 0x0001; cp <= 0x001f; cp += 1) {
      const ch = String.fromCodePoint(cp);
      if (!src.includes(ch)) {
        nonce = ch;
        break;
      }
    }
  }
  if (!nonce) nonce = '\u0000';
  /** @type {string[]} */
  const codes = [];
  let masked = '';
  let i = 0;
  while (i < src.length) {
    if (src[i] !== '`') {
      masked += src[i];
      i += 1;
      continue;
    }
    const close = src.indexOf('`', i + 1);
    // 未闭合 / 空 span：反引号按字面量保留，继续扫描后续文本（旧版 `[^`]+` 同样不匹配）。
    if (close < 0 || close === i + 1) {
      masked += '`';
      i += 1;
      continue;
    }
    masked += nonce + String(codes.length) + nonce;
    codes.push(src.slice(i + 1, close));
    i = close + 1;
  }
  let out = masked
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, label, url) => {
      // url 已转义（`&` → `&amp;`）；只认 http(s)，其余原样返回文字（不造锚点）。
      const raw = String(url).replace(/&amp;/g, '&');
      if (!safeHref(raw)) return m;
      return '<a href="' + String(url) + '" target="_blank" rel="noopener">' + label + '</a>';
    });
  if (codes.length) {
    const parts = out.split(nonce);
    // 占位符成对出现：parts = [文本, 索引, 文本, 索引, ..., 文本]。
    out = parts.map((part, k) => (k % 2 === 1 ? '<code>' + (codes[Number(part)] ?? '') + '</code>' : part)).join('');
  }
  return out;
}

/**
 * 表格行切分：`| a | b |` → ['a','b']（保留转义前的原文；调用方再 esc 每格）。
 * @param {string} line
 * @returns {string[]}
 */
export function tableCells(line) {
  let s = String(line ?? '').trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  return s.split('|').map((c) => c.trim());
}

/**
 * 是否是表格分隔行：`| --- | :--: |` 之类。
 * @param {string} line
 * @returns {boolean}
 */
export function isTableSep(line) {
  const t = String(line ?? '').trim();
  if (!t.includes('|')) return false;
  return tableCells(t).every((c) => /^:?-{3,}:?$/.test(c) || c === '');
}

/**
 * 是否是一行表格（当前行含 `|`，且下一行是分隔行）。聊天正文与预览共用同一判定。
 * @param {string[]} lines
 * @param {number} i
 * @returns {boolean}
 */
export function isTableStart(lines, i) {
  const t = String(lines[i] ?? '').trim();
  return t.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1]);
}

/**
 * 表格 HTML（单一实现；聊天正文与预览共用）。入参 head/rows 的单元格必须**已经转义/行内渲染**。
 * @param {string[]} head
 * @param {string[][]} rows
 * @returns {string}
 */
export function markdownTableHtml(head, rows) {
  return (
    '<div class="md-table-wrap"><table class="md-table"><thead><tr>' +
    head.map((c) => '<th>' + c + '</th>').join('') +
    '</tr></thead><tbody>' +
    rows.map((r) => '<tr>' + r.map((c) => '<td>' + c + '</td>').join('') + '</tr>').join('') +
    '</tbody></table></div>'
  );
}
