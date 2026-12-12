// 交付物预览 / 编辑重发的**纯计算层**（UI v2 §13.1 / §13.3）。
//
// 设计约束（与 viewmodel.js 同口径）：
//   · 不读 DOM、不读全局、不读文件系统；同样的入参永远得到同样的输出；
//   · **刻意不 import util.js**：util.js 依赖 document，而 tsconfig.full.json 排除了
//     util.js 却会沿 import 追进去做严格类型检查（viewmodel.js 的注释里记过这个坑）。
//     转义/语法高亮因此不由本模块负责：本模块只产出**已转义**的 HTML 或纯文本/行数组，
//     语法高亮由 app.js 在 DOM 层用 util.js 的 highlight() 做；
//   · 服务端 `web/routes/domains/workspace.js#/api/artifact` 也 import 本模块的类型判定，
//     重画一份扩展名表就会出现「服务端说 image、前端按 text 渲染」的漂移。

/** 交付物单文件体积上限（8MB）：超过不读、不预览。 */
export const ARTIFACT_MAX_BYTES = 8 * 1024 * 1024;

/** 文本预览上限（512KB）：超出只返回前 512KB 并标 truncated。 */
export const ARTIFACT_TEXT_LIMIT = 512 * 1024;

/** 「其它文本」预览的最多行数（§13.3：其它文本前 200 行）。 */
export const PREVIEW_MAX_LINES = 200;

/** CSV 预览的最多数据行（§13.3：前 200 行，冻结表头）。 */
export const PREVIEW_CSV_ROWS = 200;

/**
 * 按文本预览的扩展名。`.svg` 故意在这里（**不**在图片表）：SVG 内部可嵌脚本，
 * 当图片渲染等于让交付物在自己的 origin 上执行脚本；按 text/plain 展示才安全。
 */
export const ARTIFACT_TEXT_EXTS = new Set([
  'md', 'txt', 'js', 'ts', 'mjs', 'cjs', 'json', 'jsonl', 'csv', 'log', 'html', 'htm',
  'css', 'py', 'sh', 'bash', 'yml', 'yaml', 'toml', 'ini', 'svg', 'xml', 'sql', 'rs', 'go', 'java', 'c', 'h',
]);

/** 可直接按二进制返回的图片扩展名（浏览器原生能渲染的四种 + gif）。 */
export const ARTIFACT_IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp']);

/** 图片扩展名 → Content-Type（不含 svg，理由见 ARTIFACT_TEXT_EXTS）。 */
const IMAGE_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };

/**
 * 取小写扩展名（无扩展名返回空串）。路径分隔符接受 `/` 与 `\`（Windows 交付物路径也会传来）。
 * @param {unknown} name 文件名或绝对路径
 * @returns {string}
 */
export function extOf(name) {
  const s = String(name ?? '');
  const base = s.split(/[\\/]/).pop() || '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return '';
  return base.slice(dot + 1).toLowerCase();
}

/**
 * 交付物类型判定（服务端与前端共用唯一来源）。
 *   · 'text'  —— 按文本预览（含 .svg）；
 *   · 'image' —— 可按原始二进制返回的图片；
 *   · 'other' —— 不支持预览（前端提示用默认应用打开）。
 * @param {unknown} name 文件名或绝对路径
 * @returns {'text'|'image'|'other'}
 */
export function artifactKindOf(name) {
  const ext = extOf(name);
  if (ARTIFACT_TEXT_EXTS.has(ext)) return 'text';
  if (ARTIFACT_IMAGE_EXTS.has(ext)) return 'image';
  return 'other';
}

/**
 * 预览用的 MIME：
 *   · 图片 → 真实图片类型；
 *   · 所有文本（含 .svg）→ `text/plain; charset=utf-8`（**绝不给 .svg 发 image/svg+xml**）；
 *   · 其它 → 二进制流（浏览器会按下载处理）。
 * @param {unknown} name 文件名或绝对路径
 * @returns {string}
 */
export function artifactMime(name) {
  const ext = extOf(name);
  if (ARTIFACT_IMAGE_EXTS.has(ext) && IMAGE_MIME[/** @type {'png'|'jpg'|'jpeg'|'gif'|'webp'} */ (ext)]) {
    return IMAGE_MIME[/** @type {'png'|'jpg'|'jpeg'|'gif'|'webp'} */ (ext)];
  }
  if (ARTIFACT_TEXT_EXTS.has(ext)) return 'text/plain; charset=utf-8';
  return 'application/octet-stream';
}

/**
 * 文件名（不含目录）。兼容 `/` 与 `\`（Windows 路径）。取不到返回空串。
 * @param {unknown} p 路径
 * @returns {string}
 */
export function baseName(p) {
  const s = String(p ?? '');
  return s.split(/[\\/]/).pop() || '';
}

/**
 * 字节数的人类可读形式（与状态条口径一致：1 位小数 + B/KB/MB/GB）。
 * @param {unknown} n 字节数
 * @returns {string}
 */
export function fmtBytes(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v < 0) return '—';
  if (v < 1024) return v + ' B';
  const units = ['KB', 'MB', 'GB', 'TB'];
  let x = v / 1024;
  let i = 0;
  while (x >= 1024 && i < units.length - 1) {
    x /= 1024;
    i += 1;
  }
  return (x >= 100 ? x.toFixed(0) : x.toFixed(1)) + ' ' + units[i];
}

/**
 * 交付物行里的时间：当天显示 `HH:mm`，更早显示 `MM-DD HH:mm`。
 * 只用本地时区 getter（不调 toLocaleString：那会引入运行环境差异，测试无法固定）。
 * @param {unknown} ms epoch 毫秒
 * @param {Date} [now] 参照「现在」（测试注入固定值，默认 new Date()）
 * @returns {string}
 */
export function fmtArtifactTime(ms, now) {
  const t = Number(ms);
  if (!Number.isFinite(t) || t <= 0) return '';
  const d = new Date(t);
  if (Number.isNaN(d.getTime())) return '';
  const cur = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
  const p2 = (/** @type {number} */ v) => String(v).padStart(2, '0');
  const hm = p2(d.getHours()) + ':' + p2(d.getMinutes());
  const sameDay =
    d.getFullYear() === cur.getFullYear() && d.getMonth() === cur.getMonth() && d.getDate() === cur.getDate();
  if (sameDay) return hm;
  return p2(d.getMonth() + 1) + '-' + p2(d.getDate()) + ' ' + hm;
}

/**
 * 交付物列表行的视图模型（图标 / 文件名 / 副标题）。DOM 层只做拼装。
 * @param {{path?: string, name?: string, size?: number, mtimeMs?: number, kind?: string}} item
 * @param {Date} [now]
 * @returns {{icon: string, name: string, meta: string}}
 */
export function artifactRowView(item, now) {
  const name = String(item?.name || baseName(item?.path) || '');
  const kind = item?.kind === 'text' || item?.kind === 'image' ? item.kind : artifactKindOf(name);
  const ext = extOf(name);
  const icon =
    kind === 'image' ? '🖼' : ext === 'csv' ? '📊' : ext === 'md' ? '📝' : kind === 'text' ? '📄' : '📦';
  const parts = [];
  if (Number.isFinite(Number(item?.size))) parts.push(fmtBytes(item?.size));
  const time = fmtArtifactTime(item?.mtimeMs, now);
  if (time) parts.push(time);
  return { icon, name, meta: parts.join(' · ') };
}

/**
 * 文本预览切片：最多 maxLines 行；返回的是**纯文本**（DOM 层自行转义），
 * truncated 为 true 表示后面还有被丢掉的行。
 * @param {unknown} text
 * @param {number} [maxLines]
 * @returns {{text: string, lines: number, totalLines: number, truncated: boolean}}
 */
export function previewLines(text, maxLines = PREVIEW_MAX_LINES) {
  const raw = String(text ?? '').replace(/\r\n?/g, '\n');
  const all = raw.split('\n');
  // 末尾换行产生的空串不算一行（否则 200 行的文件会被当成 201 行、truncated 误报）
  if (all.length && all[all.length - 1] === '') all.pop();
  const lim = Math.max(1, Math.floor(Number(maxLines) || PREVIEW_MAX_LINES));
  const shown = all.slice(0, lim);
  return { text: shown.join('\n'), lines: shown.length, totalLines: all.length, truncated: all.length > shown.length };
}

/**
 * 代码预览的行数组（DOM 层用 util.js 的 highlight() 逐行上色 + 行号）。
 * 去掉末尾换行产生的空行；保留行内空白（缩进是有意义的）。
 * @param {unknown} text
 * @returns {string[]}
 */
export function codeLines(text) {
  const raw = String(text ?? '').replace(/\r\n?/g, '\n');
  const lines = raw.split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/**
 * URL 是否可作 `href`：只放行 http(s)。`javascript:` / `data:` / `vbscript:` 一律不当链接。
 * @param {unknown} url
 * @returns {boolean}
 */
function safeHref(url) {
  return /^https?:\/\//i.test(String(url ?? ''));
}

/**
 * HTML 转义（本模块**唯一**的转义实现；任何用户内容进 innerHTML 之前都必须过它）。
 * @param {unknown} s
 * @returns {string}
 */
export function escHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * 行内元素：**入参必须已经是转义后的文本**（顺序：先 esc 再转换，禁止把原文直插 HTML）。
 * 支持 `code` / **bold** / *italic* / [text](https?://url)。
 * @param {string} escaped
 * @returns {string}
 */
function inlineMd(escaped) {
  return escaped
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, label, url) => {
      // url 已转义（`&` → `&amp;`）；只认 http(s)，其余原样返回文字（不造锚点）。
      const raw = String(url).replace(/&amp;/g, '&');
      if (!safeHref(raw)) return m;
      return '<a href="' + String(url) + '" target="_blank" rel="noopener">' + label + '</a>';
    });
}

/**
 * 表格行切分：`| a | b |` → ['a','b']（保留转义前的原文；调用方再 esc 每格）。
 * @param {string} line
 * @returns {string[]}
 */
function tableCells(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  return s.split('|').map((c) => c.trim());
}

/**
 * 是否是表格分隔行：`| --- | :--: |` 之类。
 * @param {string} line
 * @returns {boolean}
 */
function isTableSep(line) {
  const t = line.trim();
  if (!t.includes('|')) return false;
  return tableCells(t).every((c) => /^:?-{3,}:?$/.test(c) || c === '');
}

/**
 * Markdown 最小渲染（§13.3 md 预览）：标题 / 段落 / 列表 / 引用 / 分割线 /
 * 粗体 / 斜体 / 行内代码 / 代码块 / 链接 / 表格。
 *
 * **XSS 纪律**：所有原始文本先 `escHtml`；代码块内容只经 `escHtml` 后包进 `<pre><code>`
 * （不在这里做语法高亮——高亮由 DOM 层用 util.js 的 highlight() 处理，那条路径自己转义）。
 * 因此本函数的输出可以安全地 `innerHTML`。
 *
 * @param {unknown} text
 * @param {{maxLines?: number}} [opts]
 * @returns {{html: string, truncated: boolean}}
 */
export function markdownMini(text, opts) {
  const maxLines = Math.max(1, Math.floor(Number(opts?.maxLines) || 4000));
  const raw = String(text ?? '').replace(/\r\n?/g, '\n');
  const all = raw.split('\n');
  const lines = all.slice(0, maxLines);
  const truncated = all.length > lines.length;
  /** @type {string[]} */
  const out = [];
  /** @type {string[]} */
  let para = [];
  /** @type {string[]|null} */
  let code = null;
  let codeLang = '';
  /** @type {{type: 'ul'|'ol', items: string[]}|null} */
  let list = null;

  const flushCode = () => {
    if (code === null) return;
    // 代码块：先整体转义，再逐行包 <span>（保持行结构，空行也占位）
    const body = code.map((l) => '<span class="md-line">' + (escHtml(l) || '&nbsp;') + '</span>').join('');
    out.push(
      '<pre class="md-pre" data-lang="' + escHtml(codeLang) + '"><code>' + body + '</code></pre>'
    );
    code = null;
    codeLang = '';
  };
  const flushPara = () => {
    if (!para.length) return;
    out.push('<p>' + para.join('<br>') + '</p>');
    para = [];
  };
  const flushList = () => {
    if (!list) return;
    out.push('<ul>' + list.items.map((i) => '<li>' + i + '</li>').join('') + '</ul>');
    list = null;
  };
  const flushAll = () => {
    flushCode();
    flushList();
    flushPara();
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const t = line.trim();
    if (t.startsWith('```')) {
      if (code === null) {
        flushList();
        flushPara();
        code = [];
        codeLang = t.slice(3).trim().split(/\s+/)[0] || '';
      } else {
        flushCode();
      }
      continue;
    }
    if (code !== null) {
      code.push(line);
      continue;
    }
    if (t === '') {
      flushList();
      flushPara();
      continue;
    }
    // 表格：表头行 + 下一行是分隔行
    if (t.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      flushList();
      flushPara();
      const head = tableCells(t).map((c) => inlineMd(escHtml(c)));
      const rows = [];
      i += 2;
      while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim() !== '') {
        rows.push(tableCells(lines[i]).map((c) => inlineMd(escHtml(c))));
        i += 1;
      }
      i -= 1;
      out.push(
        '<div class="md-table-wrap"><table class="md-table"><thead><tr>' +
          head.map((c) => '<th>' + c + '</th>').join('') +
          '</tr></thead><tbody>' +
          rows.map((r) => '<tr>' + r.map((c) => '<td>' + c + '</td>').join('') + '</tr>').join('') +
          '</tbody></table></div>'
      );
      continue;
    }
    // 分割线
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) {
      flushList();
      flushPara();
      out.push('<hr>');
      continue;
    }
    // 标题
    const h = t.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      flushList();
      flushPara();
      const level = Math.min(h[1].length, 4);
      out.push('<h' + level + '>' + inlineMd(escHtml(h[2])) + '</h' + level + '>');
      continue;
    }
    // 引用
    const q = t.match(/^>\s?(.*)$/);
    if (q) {
      flushList();
      flushPara();
      out.push('<blockquote>' + inlineMd(escHtml(q[1])) + '</blockquote>');
      continue;
    }
    // 无序列表
    const ul = t.match(/^[-*+]\s+(.*)$/);
    if (ul) {
      flushPara();
      if (!list) list = { type: 'ul', items: [] };
      list.items.push(inlineMd(escHtml(ul[1])));
      continue;
    }
    // 有序列表
    const ol = t.match(/^\d+[.)]\s+(.*)$/);
    if (ol) {
      flushPara();
      if (list && list.type !== 'ol') flushList();
      if (!list) list = { type: 'ol', items: [] };
      list.items.push(inlineMd(escHtml(ol[1])));
      continue;
    }
    flushList();
    para.push(inlineMd(escHtml(line)));
  }
  flushAll();
  return { html: out.join(''), truncated };
}

/**
 * CSV 解析（预览用，不追求 RFC 4180 全量）：支持双引号包裹、字段内逗号/换行、
 * `""` 转义引号、CRLF、UTF-8 BOM；首行为表头。
 * @param {unknown} text
 * @param {number} [maxRows] 数据行上限（默认 200）
 * @returns {{headers: string[], rows: string[][], totalRows: number, truncated: boolean, columns: number}}
 */
export function csvPreview(text, maxRows = PREVIEW_CSV_ROWS) {
  let src = String(text ?? '');
  if (src.charCodeAt(0) === 0xfeff) src = src.slice(1); // BOM
  src = src.replace(/\r\n?/g, '\n');
  /** @type {string[][]} */
  const records = [];
  /** @type {string[]} */
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      records.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    records.push(row);
  }
  // 全空文件：返回空结构而不是「一行一个空表头」
  const nonEmpty = records.filter((r) => !(r.length === 1 && r[0] === ''));
  const headers = nonEmpty.length ? nonEmpty[0] : [];
  const data = nonEmpty.slice(1);
  const lim = Math.max(0, Math.floor(Number(maxRows) || 0)) || PREVIEW_CSV_ROWS;
  return {
    headers,
    rows: data.slice(0, lim),
    totalRows: data.length,
    truncated: data.length > lim,
    columns: headers.length,
  };
}

/**
 * 交付物路径归一化：`ev.stats.deliverables` 里是**工具收到的 path 参数**，可能是相对工作空间的
 * 相对路径（如 `报告.md`）；而 `/api/artifact` 只接受绝对路径（并 realpath 复核围栏）。
 * 这里按会话工作空间补齐并做**词法**归一（`.` / `..` / 重复分隔符）；不碰文件系统。
 *
 * @param {unknown} p 路径（绝对或相对）
 * @param {unknown} root 工作空间根（绝对路径；空则原样返回相对路径，调用方会得到 400 并如实报错）
 * @returns {string}
 */
export function absoluteArtifactPath(p, root) {
  const raw = String(p ?? '').trim();
  if (!raw) return '';
  const base = String(root ?? '').trim();
  const rawAbs = raw.startsWith('/') || /^[A-Za-z]:[\\/]/.test(raw) || raw.startsWith('\\\\');
  if (!rawAbs && !base) return raw;
  const joined = rawAbs ? raw : base.replace(/[\\/]+$/, '') + '/' + raw;
  const joinedPosixAbs = joined.startsWith('/');
  const joinedWinAbs = /^[A-Za-z]:[\\/]/.test(joined);
  const joinedUnc = joined.startsWith('\\\\');
  /** @type {string[]} */
  const out = [];
  for (const part of joined.split(/[\\/]+/)) {
    if (part === '' || part === '.') continue;
    if (part === '..') { if (out.length > (joinedWinAbs ? 1 : 0)) out.pop(); continue; }
    out.push(part);
  }
  if (joinedUnc) return '\\\\' + out.join('\\');
  if (joinedWinAbs) return String(out[0] || '') + '\\' + out.slice(1).join('\\');
  if (joinedPosixAbs) return '/' + out.join('/');
  return out.join('/');
}

/**
 * 「编辑用户消息后重发」的截断点计算（§13.1）：
 * 返回该用户消息在**会话 messages 数组**里的下标——即 truncate 的 `keep`
 * （保留该条之前的全部消息，`messages.slice(0, keep)`）。
 *
 * 映射依据：UI 渲染时只跳过 system 提示，用户消息的**出现次序**与文件里
 * `role === 'user'` 的次序一一对应；因此不需要自己猜路径/条数。
 *
 * @param {unknown[]} messages 会话文件里的全部消息（含 system/tool）
 * @param {number} ordinal 该条是界面上的第几条用户消息（1 起）
 * @returns {number} 下标；找不到返回 -1
 */
export function truncateKeepFor(messages, ordinal) {
  if (!Array.isArray(messages)) return -1;
  const n = Number(ordinal);
  if (!Number.isInteger(n) || n < 1) return -1;
  let seen = 0;
  for (let i = 0; i < messages.length; i += 1) {
    const m = messages[i];
    if (m && typeof m === 'object' && /** @type {any} */ (m).role === 'user') {
      seen += 1;
      if (seen === n) return i;
      if (seen > n) break;
    }
  }
  return -1;
}

/**
 * 撤销 toast 的窗口（毫秒，§13.1：10 秒内可恢复）。集中一处，避免 UI 与文案漂移。
 */
export const UNDO_WINDOW_MS = 10000;
