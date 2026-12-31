// 应用模式历史协议块的**纯文本投影**（v0.16.0 A-2 分层倒置：从 src/web/app-projection.js 迁出）。
//
// 为什么独立成内核模块：`src/session-index.js`（内核会话检索）要用 `appContentToText` 给数组
// content 建索引，此前从 `src/web/app-projection.js` import（内核 import Web 层，审计 A-2）。
// 这里连同它依赖的 `projectAppContent` 一起搬来（纯函数、零 IO、零依赖），web/app-projection.js
// 保留 re-export（接口连续）；浏览器侧 `app-projection.js` 的 re-export 会加载同源伺服的同名模块。
//
// 迁移是逐字搬运、逻辑零变化；两条硬规则不变：
//   ① 绝不 `String(array)`；未知块只给可读降级提示，不影响正文；
//   ② **不修改**传入的 content（rawBlocks/signature 原样留着给回放）。

/** @typedef {{title: string, url: string, snippet: string, site_name: string}} AppSearchResult */
/** @typedef {{id: string, kind: string, queries: string[], results: AppSearchResult[], error: string}} AppSearchEntry */
/** @typedef {{id: string, action: string, url: string, title: string, error: string}} AppFetchEntry */
/** @typedef {{url: string, title: string, cited: string}} AppCitation */
/** @typedef {{type: string, label: string}} AppUnknownBlock */
/**
 * @typedef {{
 *   text: string,
 *   thinking: string[],
 *   searches: AppSearchEntry[],
 *   fetches: AppFetchEntry[],
 *   citations: AppCitation[],
 *   refusals: string[],
 *   unknown: AppUnknownBlock[],
 * }} AppProjection
 */

/** 只接受字符串/数字标量；对象一律视为空（绝不 String(object) → `[object Object]`）。 */
function scalar(/** @type {any} */ value) {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

/** @returns {AppProjection} */
function emptyProjection() {
  return { text: '', thinking: [], searches: [], fetches: [], citations: [], refusals: [], unknown: [] };
}

/**
 * 把一条 assistant content 投影成安全展示模型。
 *
 * - 字符串：原样作为 `text`（旧纯文本会话兼容；不解释、不转义——渲染端再转义）；
 * - 数组：逐块投影（`text` 拼正文、`thinking` 折叠、`server_tool_use` 与
 *   `web_search_tool_result` / `web_fetch_tool_result` 按 `tool_use_id` 合并成来源卡、
 *   `citation(s)` / text.citations 进参考列表、`refusal` 进拒答列表、未知块进 `unknown`）；
 * - 其它：尽力而为（单个对象当一块），不抛错。
 *
 * 返回值里的字符串都是**未转义原文**：`appHistoryHtml` 负责 `esc` / `renderMarkdown`。
 * @param {any} content
 * @returns {AppProjection}
 */
export function projectAppContent(content) {
  /** @type {AppProjection} */
  const out = emptyProjection();
  if (typeof content === 'string') {
    out.text = content;
    return out;
  }
  if (content === null || content === undefined) return out;
  let blocks;
  if (Array.isArray(content)) blocks = content;
  else if (typeof content === 'object') blocks = [content];
  else {
    out.unknown.push({ type: typeof content, label: `无法显示的历史内容（类型 ${typeof content}）——已略过；不影响正文与其他内容。` });
    return out;
  }

  /** @type {string[]} */
  const textParts = [];
  /** @type {Map<string, AppSearchEntry>} */
  const searchById = new Map();
  /** @type {Map<string, AppFetchEntry>} */
  const fetchById = new Map();
  /** @type {Set<string>} */
  const citeSeen = new Set();

  /** @param {string} id @param {{kind?: string, action?: string}} seed */
  const ensureSearch = (id, seed = {}) => {
    const key = id || `__search_${out.searches.length}`;
    let entry = searchById.get(key);
    if (!entry) {
      entry = { id: key, kind: scalar(seed.kind), queries: [], results: [], error: '' };
      searchById.set(key, entry);
      out.searches.push(entry);
    }
    return entry;
  };
  /** @param {string} id @param {{action?: string}} seed */
  const ensureFetch = (id, seed = {}) => {
    const key = id || `__fetch_${out.fetches.length}`;
    let entry = fetchById.get(key);
    if (!entry) {
      entry = { id: key, action: scalar(seed.action), url: '', title: '', error: '' };
      fetchById.set(key, entry);
      out.fetches.push(entry);
    }
    return entry;
  };
  /** @param {any} c */
  const addCitation = (c) => {
    if (!c || typeof c !== 'object') return;
    const url = scalar(c.url);
    const title = scalar(c.title);
    if (!url && !title) return;
    const key = `${url}|${title}`;
    if (citeSeen.has(key)) return;
    citeSeen.add(key);
    out.citations.push({ url, title, cited: scalar(c.cited_text ?? c.cited) });
  };

  for (const block of blocks) {
    if (typeof block === 'string') {
      // 协议上 content 数组里只应是块对象；字符串按文本宽容处理（不丢内容）。
      if (block) textParts.push(block);
      continue;
    }
    if (!block || typeof block !== 'object' || Array.isArray(block)) {
      out.unknown.push({ type: 'malformed', label: '暂不支持的协议块（无法识别的内容）——已略过；不影响正文与其他内容。' });
      continue;
    }
    const type = scalar(block.type);
    // 兼容：text 块可能自带 citations 数组（Anthropic citations 协议）。
    if (Array.isArray(block.citations)) for (const c of block.citations) addCitation(c);

    if (type === 'text') {
      const t = scalar(block.text);
      if (t) textParts.push(t);
      continue;
    }
    if (type === 'thinking') {
      const t = scalar(block.thinking ?? block.text);
      if (t) out.thinking.push(t);
      continue;
    }
    if (type === 'redacted_thinking') {
      out.unknown.push({ type, label: '加密的思考块（redacted_thinking）无法显示——已略过；不影响正文与其他内容。' });
      continue;
    }
    if (type === 'server_tool_use') {
      const action = scalar(block.input?.action);
      const name = scalar(block.name);
      const id = scalar(block.id);
      if (action === 'search' || name === 'deepseek_web_search') {
        const entry = ensureSearch(id, { kind: scalar(block.kind) });
        if (Array.isArray(block.input?.queries)) {
          entry.queries = block.input.queries.map(scalar).filter(Boolean);
        }
        continue;
      }
      if (action === 'open_page' || action === 'read_link' || action === 'find_in_page' || name === 'deepseek_read_url') {
        const entry = ensureFetch(id, { action: action || name });
        entry.url = entry.url || scalar(block.input?.url);
        continue;
      }
      out.unknown.push({
        type,
        label: `暂不支持的协议块：未识别的服务端工具调用「${name || action || '未知'}」——已略过；不影响正文与其他内容。`,
      });
      continue;
    }
    if (type === 'web_search_tool_result') {
      const id = scalar(block.tool_use_id);
      const entry = id ? ensureSearch(id, { kind: scalar(block.kind) }) : ensureSearch('');
      if (!entry.kind) entry.kind = scalar(block.kind);
      const items = Array.isArray(block.content) ? block.content : [];
      let parsed = 0;
      for (const r of items) {
        if (!r || typeof r !== 'object') continue;
        if (r.type === 'web_search_tool_result_error' || r.error_code) {
          entry.error = scalar(r.error_code) || entry.error || 'unknown';
          continue;
        }
        const url = scalar(r.url);
        const title = scalar(r.title);
        if (!url && !title) continue;
        // 同一 URL 在同一搜索里只留一条（服务端重复回传时不去重会显示“N 条”虚高）。
        if (entry.results.some((x) => x.url === url && x.title === title)) continue;
        entry.results.push({ title, url, snippet: scalar(r.snippet), site_name: scalar(r.site_name) });
        parsed += 1;
      }
      if (!parsed && items.length && !entry.error) {
        // 结果块有内容但没有任何可显示字段：给可读降级，不静默当“0 条”。
        out.unknown.push({ type, label: '暂不支持的协议块：搜索返回了无法识别的结果格式——已略过；不影响正文与其他内容。' });
      }
      continue;
    }
    if (type === 'web_fetch_tool_result') {
      const id = scalar(block.tool_use_id);
      const entry = id ? ensureFetch(id) : ensureFetch('');
      const c = block.content && typeof block.content === 'object' ? block.content : {};
      if (c.type === 'web_fetch_tool_result_error') {
        entry.error = scalar(c.error_code) || entry.error || 'unknown';
      }
      entry.url = entry.url || scalar(c.url) || scalar(c.content?.url) || scalar(block.url);
      entry.title = entry.title || scalar(c.content?.title) || scalar(c.title) || scalar(block.title);
      continue;
    }
    if (type === 'citation' || type === 'citations') {
      if (Array.isArray(block.citations)) for (const c of block.citations) addCitation(c);
      else addCitation(block);
      continue;
    }
    if (type === 'refusal') {
      out.refusals.push(scalar(block.message ?? block.text) || '本次回答因安全策略被拒答并撤回。');
      continue;
    }
    out.unknown.push({
      type: type || 'unknown',
      label: `暂不支持的协议块（${(type || '未知类型').slice(0, 60)}）——已略过；不影响正文与其他内容。`,
    });
  }

  // 多个 text 块按出现顺序拼接（块间补换行，避免前后两段粘成一句）；单块原样不变。
  out.text = textParts.filter((t) => t !== '').join('\n');
  return out;
}

/**
 * 历史 content 的纯文本（检索索引 / 搜索片段用；与渲染共用同一投影）。
 * 包含正文、思考、来源标题/URL/摘要、阅读标题、引用、拒答；未知块不索引（没有可读信息）。
 * 字符串直通（旧会话索引行为不变）。
 * @param {any} content
 * @returns {string}
 */
export function appContentToText(content) {
  if (typeof content === 'string') return content;
  const p = projectAppContent(content);
  /** @type {string[]} */
  const parts = [];
  if (p.text) parts.push(p.text);
  for (const t of p.thinking) if (t) parts.push(t);
  for (const s of p.searches) {
    for (const q of s.queries) if (q) parts.push(q);
    for (const r of s.results) for (const v of [r.title, r.url, r.snippet]) if (v) parts.push(v);
  }
  for (const f of p.fetches) for (const v of [f.title, f.url]) if (v) parts.push(v);
  for (const c of p.citations) for (const v of [c.title, c.url]) if (v) parts.push(v);
  for (const r of p.refusals) if (r) parts.push(r);
  return parts.join('\n');
}
