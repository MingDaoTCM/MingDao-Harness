// 纯前端工具（零状态，仅依赖 DOM/标准 API）：选择器、转义、Markdown 渲染、格式化。
// v0.12.6（MDH-M-002）：应用模式历史协议块投影的 HTML 渲染（投影纯函数在 app-projection.js；
// 那里不依赖本文件，避免把被 tsconfig exclude 的 util.js 拉进 Node 端类型检查）。
import { projectAppContent } from './app-projection.js';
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
  // 行内元素（审计 P1-3：内容与 codeLang 均经 esc 转义防 XSS）
  const inline = (l) => {
    let s = esc(l);
    s = s
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
      .replace(/\*([^*\s][^*]*)\*/g, '<i>$1</i>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s'"<>)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
    return s;
  };
  for (const line of lines) {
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
    if (/^(-{3,}|\*{3,})$/.test(t)) {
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
 * 应用模式历史 assistant 消息的安全 HTML（v0.12.6 MDH-M-002；仅用于非字符串 content——
 * 字符串旧路径仍由 app.js 直接 `renderMarkdown`）。卡片沿用既有 `.reasoning` / `.msg-sys`
 * 样式，不新增 UI 块。
 *
 * 转义边界：正文经 `renderMarkdown`（内部逐行 `esc`），其余文字全部 `esc`——未知块类型、
 * 搜索标题、URL、引用等来自外部协议/上游的字段一律当不可信文本处理。
 * @param {any} content
 * @returns {string}
 */
export function appHistoryHtml(content) {
  const p = projectAppContent(content);
  /** @type {string[]} */
  const html = [];
  const think = p.thinking.filter(Boolean);
  if (think.length) {
    html.push(
      '<details class="reasoning"><summary><span class="r-chev" aria-hidden="true">▸</span><span>思考过程</span></summary>' +
        '<div class="body">' +
        esc(think.join('\n\n')) +
        '</div></details>'
    );
  }
  for (const s of p.searches) {
    const q = s.queries.length ? s.queries.join('、') : '（无关键词）';
    if (s.error) {
      html.push('<div class="msg-sys">⚠ 搜索失败：' + esc(q) + '（' + esc(s.error) + '）</div>');
      continue;
    }
    const n = s.results.length;
    let line = '🔍 搜索：' + q + (n ? ' · ' + n + ' 条' : '');
    const titles = s.results.map((r) => r.title || r.url).filter(Boolean).slice(0, 5);
    if (titles.length) line += '（来源：' + titles.join('；') + '）';
    html.push('<div class="msg-sys">' + esc(line) + '</div>');
  }
  for (const f of p.fetches) {
    if (f.error) {
      html.push('<div class="msg-sys">⚠ 阅读失败：' + esc(f.title || f.url || '（未提供地址）') + '（' + esc(f.error) + '）</div>');
      continue;
    }
    const label = f.title ? (f.url ? f.title + ' — ' + f.url : f.title) : (f.url || '（未提供地址）');
    html.push('<div class="msg-sys">📄 阅读：' + esc(label) + '</div>');
  }
  if (p.text.trim()) html.push(renderMarkdown(p.text));
  if (p.citations.length) {
    html.push(
      '<div class="msg-sys">参考：' +
        esc(p.citations.map((c) => [c.title, c.url].filter(Boolean).join(' — ')).join('；')) +
        '</div>'
    );
  }
  for (const r of p.refusals) html.push('<div class="msg-sys">' + esc(r) + '</div>');
  for (const u of p.unknown) html.push('<div class="msg-sys">⚠ ' + esc(u.label) + '</div>');
  return html.join('');
}
