// 纯前端工具（零状态，仅依赖 DOM/标准 API）：选择器、转义、Markdown 渲染、格式化。
// v0.12.6（MDH-M-002）：应用模式历史协议块投影的 HTML 渲染（投影纯函数在 app-projection.js；
// 那里不依赖本文件，避免把被 tsconfig exclude 的 util.js 拉进 Node 端类型检查）。
import { projectAppContent } from './app-projection.js';
// v0.13.2 U6：Markdown 行内/表格规则与交付物预览（preview.js）共享同一实现。
import { inlineMarkdown, isTableStart, markdownTableHtml, tableCells } from './markdown-core.js';
// 从 app.js 拆分（v0.2.8 C2）：这些函数被消息渲染/轨迹/设置等多处复用，独立成模块便于维护与测试。

export const $ = (s) => document.querySelector(s);

export function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function highlight(code, lang) {
  const kws = new Set(
    'const let var function return if else for while import from export class new await async try catch throw null undefined true false def elif raise with as lambda None True False self echo exit if then else fi done local function'.split(
      ' '
    )
  );
  // v0.10.1（v0.8.1 审计报告3 M-3）：**在原文上切 token，再对每一段单独转义**。
  //
  // 旧实现是 `esc(code).replace(re, …)`：转义已经把 `"` 变成 `&quot;`、`'` 变成 `&#39;`，
  // 而高亮正则还在找**原始引号**——字符串高亮分支永不命中（引号内容还会被当成普通标识符/
  // 注释处理）。现在正则跑在未转义的原文上（转义不改变 token 边界），输出前每一段都过 `esc`：
  // 用户内容（含 `<script>`、引号、中文、反斜杠转义）仍然全部转义，XSS 安全性不变。
  //
  // 字符串分支接受反斜杠转义（`"a\"b"`、`'a\'b'`、`` `a\`b` ``），但**不跨行**依赖；
  // 注释优先级最高，与旧正则一致。
  const re = /(\/\/[^\n]*|#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d[\d._]*\b|[A-Za-z_$][\w$]*)/g;
  const src = String(code ?? '');
  let out = '';
  let last = 0;
  for (const m of src.matchAll(re)) {
    const tok = m[0];
    const at = m.index ?? 0;
    // 两个 token 之间的普通文本：**必须先转义**（这是唯一的用户内容直出点）。
    out += esc(src.slice(last, at));
    const safe = esc(tok);
    if (tok.startsWith('//') || tok.startsWith('#')) out += '<span class="hl-c">' + safe + '</span>';
    else if (/^["'`]/.test(tok)) out += '<span class="hl-s">' + safe + '</span>';
    else if (/^\d/.test(tok)) out += '<span class="hl-n">' + safe + '</span>';
    else if (kws.has(tok)) out += '<span class="hl-kw">' + safe + '</span>';
    else out += safe;
    last = at + tok.length;
  }
  out += esc(src.slice(last));
  return out;
}

export function renderMarkdown(text) {
  // 块级解析（美化：加粗标题 / 段落 / 真列表 / 引用 / 分割线，参照 DeepSeek-Harness 会话排版）
  const lines = String(text).split('\n');
  let out = '';
  let code = null;
  let codeLang = '';
  const flushCode = () => {
    if (code !== null) {
      out +=
        '<div class="codeblock"><div class="cb-banner"><span class="cb-lang"><span class="cb-dot"></span>' +
        (esc(codeLang) || 'code') +
        '</span><button type="button" class="cb-copy" aria-label="复制代码">复制</button></div><pre><code class="lang-' +
        esc(codeLang) +
        '">' +
        highlight(code.join('\n'), codeLang) +
        '</code></pre></div>';
      code = null;
    }
  };
  let para = [];
  let list = null; // {type:'ul'|'ol', items:[]}
  const flushPara = () => {
    if (para.length) {
      out += '<p>' + para.join('<br>') + '</p>';
      para = [];
    }
  };
  const flushList = () => {
    if (list) {
      out += '<' + list.type + '>' + list.items.map((i) => '<li>' + i + '</li>').join('') + '</' + list.type + '>';
      list = null;
    }
  };
  // 行内元素（审计 P1-3：内容与 codeLang 均经 esc 转义防 XSS）——规则共享自 markdown-core.js。
  const inline = (l) => inlineMarkdown(esc(l));
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const t = line.trim();
    if (t.startsWith('```')) {
      if (code === null) {
        flushList();
        flushPara();
        code = [];
        codeLang = t.slice(3).trim().split(/\s+/)[0] || '';
      } else flushCode();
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
    // v0.13.2 U6：表格支持与 preview.js 共用同一识别/渲染（此前只有预览能渲染表格）。
    if (isTableStart(lines, i)) {
      flushList();
      flushPara();
      const head = tableCells(t).map((c) => inline(c));
      const rows = [];
      i += 2;
      while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim() !== '') {
        rows.push(tableCells(lines[i]).map((c) => inline(c)));
        i += 1;
      }
      i -= 1;
      out += markdownTableHtml(head, rows);
      continue;
    }
    const h = t.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      flushList();
      flushPara();
      const level = Math.min(h[1].length, 4);
      out += '<h' + level + '>' + inline(h[2]) + '</h' + level + '>';
      continue;
    }
    const ul = t.match(/^([-*+])\s+(.*)$/);
    if (ul) {
      flushPara();
      if (!list || list.type !== 'ul') {
        flushList();
        list = { type: 'ul', items: [] };
      }
      list.items.push(inline(ul[2]));
      continue;
    }
    const ol = t.match(/^(\d+)[.)]\s+(.*)$/);
    if (ol) {
      flushPara();
      if (!list || list.type !== 'ol') {
        flushList();
        list = { type: 'ol', items: [] };
      }
      list.items.push(inline(ol[2]));
      continue;
    }
    if (/^>\s?/.test(t)) {
      flushList();
      flushPara();
      out += '<blockquote>' + inline(t.replace(/^>\s?/, '')) + '</blockquote>';
      continue;
    }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) {
      flushList();
      flushPara();
      out += '<hr>';
      continue;
    }
    flushList();
    para.push(inline(t));
  }
  flushCode();
  flushList();
  flushPara();
  return out;
}

export function scrollBottom() {
  const sc = document.querySelector('main');
  if (sc) sc.scrollTop = sc.scrollHeight;
}

export function expandableBody(previewHtml, fullHtml) {
  const b = document.createElement('div');
  b.className = 'body';
  const prev = document.createElement('div');
  const full = document.createElement('div');
  prev.innerHTML = previewHtml;
  full.innerHTML = fullHtml;
  full.style.display = 'none';
  const btn = document.createElement('button');
  btn.textContent = '展开全文';
  btn.style.cssText = 'padding:1px 8px;font-size:11px;margin-top:4px';
  btn.onclick = () => {
    const open = full.style.display !== 'none';
    full.style.display = open ? 'none' : 'block';
    btn.textContent = open ? '展开全文' : '收起';
    scrollBottom();
  };
  b.appendChild(prev);
  b.appendChild(full);
  b.appendChild(btn);
  return b;
}

export function resultText(r) {
  if (r == null || r === undefined) return '';
  if (typeof r === 'string') return r;
  if (r.output) return String(r.output);
  if (r.stdout || r.stderr) return String(r.stdout || '') + String(r.stderr || '');
  return JSON.stringify(r);
}

/**
 * 文本结果渲染：短文本原样显示，长文本给「预览 + 展开全文」，而不是**静默截断**。
 *
 * v0.6.2（用户实测）：此前子代理汇报走 `truncText(x, 1500)` 硬截断——1500 字以外的内容
 * 用户**再也看不到**（虽然完整文本仍在模型上下文里），表现为「子代理字数超限时被截断」。
 * 同一页面里 bash/diff/ls/grep 的结果早已用 expandableBody 可展开，只有文本类结果不一致。
 */
export function textBody(text, preview = 1500) {
  const t = String(text == null ? '' : text);
  const box = document.createElement('div');
  if (t.length <= preview) {
    box.textContent = t;
    return box;
  }
  return expandableBody(
    esc(t.slice(0, preview)) + '<div style="color:var(--fg-2)">…（共 ' + t.length + ' 字，点下方「展开全文」查看完整内容）</div>',
    '<pre style="white-space:pre-wrap;word-break:break-word">' + esc(t) + '</pre>'
  );
}

export function truncText(t, n) {
  t = String(t || '');
  return t.length > n ? t.slice(0, n) + '\n…（截断，共 ' + t.length + ' 字）' : t;
}

export function fmtDur(ms) {
  if (!ms) return '0s';
  const sec = Math.round(ms / 1000);
  const m = Math.floor(sec / 60);
  return m > 0 ? m + 'm' + String(sec % 60).padStart(2, '0') + 's' : sec + 's';
}

export function fmtTok(n) {
  if (n >= 1e9) return (n / 1e9).toFixed(1) + 'B';
  if (n >= 1e6) return (n / 1e6).toFixed(0) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
  return String(n);
}

export function fmtT(n) {
  n = Number(n || 0);
  return n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(n);
}

/**
 * 应用模式历史 assistant 消息的安全 HTML（v0.12.6 MDH-M-002；v0.13.0 U3-1 组件化）。
 * 仅用于非字符串 content——字符串旧路径仍由 app.js 直接 `renderMarkdown`。
 *
 * 组件（沿用既有 .reasoning 样式 + 新 .app-card / .app-results / .app-cites 令牌）：
 *   · thinking → 默认折叠的「思考过程」，带字数（协议无耗时字段，诚实显示字数）；
 *   · 搜索 → 可展开卡片「搜索：关键词 → 命中 N 条」，结果含标题/站点/摘要/链接；错误态显式标红；
 *   · 阅读 → 「已阅读页面」卡（标题 / URL；signature 永不输出）；
 *   · 引用 → 编号参考列表，可点「↩ 定位来源」跳到对应结果卡；结果卡可回跳引用编号；
 *   · 未知块 → app-projection 给出「暂不支持的协议块」可读降级（不丢正文、不出 [object Object]）。
 *
 * 转义边界：正文经 `renderMarkdown`（内部逐行 `esc`），其余文字全部 `esc`——未知块类型、
 * 搜索标题、URL、引用等来自外部协议/上游的字段一律当不可信文本处理；外链只允许 http(s)。
 * @param {any} content
 * @returns {string}
 */
let appHistorySeq = 0;

/** 只允许 http(s) 的链接；javascript:/data: 等退化为纯文本（XSS 防线）。 */
function safeAppUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:' ? s : '';
  } catch {
    return '';
  }
}

/** @param {string} url @param {string} label @param {string} cls */
function appLink(url, label, cls) {
  const safe = safeAppUrl(url);
  const text = esc(label);
  if (!safe) return '<span class="' + cls + '">' + text + '</span>';
  return '<a class="' + cls + '" href="' + esc(safe) + '" target="_blank" rel="noopener noreferrer">' + text + '</a>';
}

export function appHistoryHtml(content) {
  const p = projectAppContent(content);
  const prefix = 'apph-' + (++appHistorySeq) + '-';
  /** @type {string[]} */
  const html = [];
  /** @type {Array<{url: string, anchor: string, title: string}>} */
  const sources = [];
  /** @type {Map<string, number>} */
  const citeByUrl = new Map();
  p.citations.forEach((c, i) => { if (c.url && !citeByUrl.has(c.url)) citeByUrl.set(c.url, i); });
  /** @param {string} url @param {string} anchor @param {string} title */
  const citeBack = (url, anchor, title) => {
    if (!url || !citeByUrl.has(url)) return '';
    const i = /** @type {number} */ (citeByUrl.get(url));
    const citeId = prefix + 'cite-' + (i + 1);
    return '<div class="app-result-acts"><a class="app-cite-back" href="#' + esc(citeId) + '" data-cite="' + esc(citeId) + '">↩ 引用 ' + (i + 1) + '</a></div>';
  };

  // ① 思考过程：默认折叠 + 字数（协议无耗时字段；不编造）
  const think = p.thinking.filter(Boolean);
  if (think.length) {
    const chars = think.join('').length;
    html.push(
      '<details class="reasoning"><summary><span class="r-chev" aria-hidden="true">▸</span><span>思考过程</span><span class="think-meta">' + chars + ' 字</span></summary>' +
        '<div class="body">' +
        esc(think.join('\n\n')) +
        '</div></details>'
    );
  }

  // ② 搜索卡：可展开；错误态显式可见（不是「0 条」静默）
  for (let si = 0; si < p.searches.length; si += 1) {
    const s = p.searches[si];
    const q = s.queries.length ? s.queries.join('、') : '（无关键词）';
    if (s.error) {
      html.push(
        '<div class="app-card app-card-err app-search" role="group" aria-label="搜索失败">' +
          '<div class="app-card-body app-card-warn">🔍 搜索失败：' + esc(q) + '（' + esc(s.error) + '）——本次没有可用搜索结果。</div>' +
          '</div>'
      );
      continue;
    }
    const n = s.results.length;
    /** @type {string[]} */
    const items = [];
    for (let ri = 0; ri < n; ri += 1) {
      const r = s.results[ri];
      const anchor = prefix + 's' + si + 'r' + ri;
      sources.push({ url: r.url, anchor, title: r.title });
      const title = r.title || r.url || '（无标题）';
      items.push(
        '<li class="app-result" id="' + esc(anchor) + '">' +
          '<div class="app-result-head">' + appLink(r.url, title, 'app-result-title') +
            (r.site_name ? '<span class="app-site">' + esc(r.site_name) + '</span>' : '') +
          '</div>' +
          (r.snippet ? '<p class="app-snippet">' + esc(r.snippet) + '</p>' : '') +
          (r.url ? '<div class="app-url">' + esc(r.url) + '</div>' : '') +
          citeBack(r.url, anchor, title) +
          '</li>'
      );
    }
    const list = n
      ? '<ol class="app-results">' + items.join('') + '</ol>'
      : '<div class="app-card-body app-empty">没有命中结果（上游返回 0 条）。</div>';
    html.push(
      '<details class="app-card app-search">' +
        '<summary class="app-card-head">' +
          '<span class="app-card-ico" aria-hidden="true">🔍</span>' +
          '<span class="app-card-title">搜索：<b>' + esc(q) + '</b></span>' +
          '<span class="app-card-meta">→ 命中 ' + n + ' 条</span>' +
          '<span class="app-chev" aria-hidden="true">▸</span>' +
        '</summary>' +
        list +
        '</details>'
    );
  }

  // ③ 阅读卡：已阅读页面（标题 / URL；signature 绝不输出）；错误态同样显式
  for (let fi = 0; fi < p.fetches.length; fi += 1) {
    const f = p.fetches[fi];
    const anchor = prefix + 'f' + fi;
    if (f.error) {
      html.push(
        '<div class="app-card app-card-err app-fetch" id="' + esc(anchor) + '" role="group" aria-label="阅读失败">' +
          '<div class="app-card-head"><span aria-hidden="true">📄</span><span class="app-card-title">阅读失败：' + esc(f.title || f.url || '（未提供地址）') + '</span>' +
            '<span class="app-card-meta">错误 ' + esc(f.error) + '</span></div>' +
          '<div class="app-card-body app-card-warn">⚠ 阅读失败：' + esc(f.title || f.url || '（未提供地址）') + '（' + esc(f.error) + '）</div>' +
          '</div>'
      );
      continue;
    }
    sources.push({ url: f.url, anchor, title: f.title });
    const label = f.title || f.url || '（未提供标题）';
    html.push(
      '<div class="app-card app-fetch" id="' + esc(anchor) + '">' +
        '<div class="app-card-head"><span aria-hidden="true">📄</span><span class="app-card-title">已阅读页面</span>' +
          (f.action ? '<span class="app-card-meta">' + esc(f.action) + '</span>' : '') +
        '</div>' +
        '<div class="app-card-body">' + appLink(f.url, label, 'app-fetch-title') +
          (f.url ? '<div class="app-url">' + esc(f.url) + '</div>' : '') +
          citeBack(f.url, anchor, label) +
        '</div>' +
        '</div>'
    );
  }

  // ④ 正文：合并 text 块 → 既有 renderMarkdown（旧纯文本/安全路径不变）
  if (p.text.trim()) html.push(renderMarkdown(p.text));

  // ⑤ 引用：编号参考列表；能按 URL 对上来源的给「↩ 定位来源」，结果卡回跳引用编号
  if (p.citations.length) {
    const items = p.citations.map((c, i) => {
      const num = i + 1;
      const citeId = prefix + 'cite-' + num;
      const label = c.title || c.url || '（未命名来源）';
      const src = c.url ? sources.find((x) => x.url && x.url === c.url) : null;
      const jump = src
        ? ' <a class="app-cite-jump" href="#' + esc(src.anchor) + '" data-jump="' + esc(src.anchor) + '" aria-label="定位到引用 ' + num + ' 的来源">↩ 定位来源</a>'
        : '';
      const urlText = (c.title && c.url) ? ' <span class="app-url">' + esc(c.url) + '</span>' : '';
      return '<li id="' + esc(citeId) + '">' + appLink(c.url, label, 'app-cite-link') + urlText + jump + '</li>';
    });
    html.push(
      '<section class="app-cites" aria-label="参考来源">' +
        '<div class="app-cites-head">参考：' + p.citations.length + ' 条</div>' +
        '<ol>' + items.join('') + '</ol>' +
        '</section>'
    );
  }

  // ⑥ 拒答：固定撤回卡（不展示被撤正文——历史里本来就只有固定文案）
  for (const r of p.refusals) html.push('<div class="app-card app-refusal"><div class="app-card-body">🛑 ' + esc(r) + '</div></div>');

  // ⑦ 未知块：可读降级（label 由 app-projection 统一给出「暂不支持的协议块」；esc 防 XSS）
  for (const u of p.unknown) html.push('<div class="msg-sys">⚠ ' + esc(u.label) + '</div>');
  return html.join('');
}
