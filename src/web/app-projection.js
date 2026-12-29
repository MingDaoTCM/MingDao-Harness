// v0.12.6（MDH-M-002 / 报告3 H-04 / 报告1 M-09）：应用模式历史协议块的**展示投影**（纯函数，零 IO）。
//
// 背景：应用模式成功回合把 Anthropic 协议原始块数组写入 assistant.content（那是多轮回放的
// 真源——server_tool_use / web_*_tool_result / thinking 的 id / tool_use_id / signature 必须
// 原样保留）。旧的 `app.js#loadSession` 对所有 assistant 直接 `renderMarkdown(m.content)`，
// `String(array)` 得到 `[object Object]...`；`session-index.js#extractSessionText` 又只收字符串
// content，数组消息完全搜不到。
//
// 本模块把「存储协议」与「展示模型」分开：
//   · `projectAppContent(content)` → 安全展示模型（text / thinking / searches / fetches /
//     citations / refusals / unknown）；
//   · 历史 HTML 渲染在 `util.js#appHistoryHtml`（它 import 本模块并复用 renderMarkdown；本模块
//     不 import util.js → 不把被 tsconfig exclude 的前端 util 拉进类型检查，也能被 Node 端检索索引引用）；
//   · `appContentToText(content)`   → 检索索引 / 片段用的纯文本。
//
// 三条硬规则：
//   ① 绝不 `String(array)`；未知块只给可读降级提示，不影响正文；
//   ② **不修改**传入的 content（rawBlocks/signature 原样留着给回放）；
//   ③ 纯文本会话（content 为字符串）走原样直通——`app.js` 对字符串仍走旧的 renderMarkdown 路径。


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

// ── v0.14.0（审计 H-02）：跨模式协议投影（应用模式 → Agent 模式）───────────────────────
//
// 应用模式成功回合把 Anthropic 协议块数组写进 `assistant.content`（真源：thinking /
// server_tool_use / web_*_tool_result 的 id 与 signature 必须原样回放给应用接口）。
// 但同一会话切回 Agent 模式后，`messages` 走的是 OpenAI 兼容协议（`providers/openai-compatible.js`
// 原样 JSON 序列化），数组块不在该协议内 → 上游 400 / 行为异常，会话在 Agent 模式不可续聊。
//
// 这里的投影是**单向**的、只用于 Agent 路径的请求副本：
//   · `contentForAgent(content)`：assistant 的块数组 → 纯文本（复用 `appContentToText`，含正文、
//     思考、搜索/阅读来源标题/URL/摘要、引用、拒答）；字符串/其它值原样直通；
//   · `projectHistoryForAgent(messages)`：返回**新数组**，仅替换 assistant 的数组 content；
//     绝不修改传入对象（磁盘真源与应用模式下一轮的 signature 回放不受影响）；
//   · `projectHistoryForAgentWithRestore()`：同上，并给出 `restore()`——自动压缩重写会话文件前
//     把被投影的 assistant 消息还原成原始协议块落盘，避免压缩顺手把真源字符串化。

/**
 * 把一条历史 content 投影成 Agent（OpenAI 兼容）请求可用的形态。
 * 数组（Anthropic 协议块）→ 纯文本（含检索/阅读正文；空数组 → `''`）；其它值原样返回。
 * 纯函数：不修改传入的 content。
 * @param {any} content
 * @returns {any}
 */
export function contentForAgent(content) {
  if (!Array.isArray(content)) return content;
  const text = appContentToText(content);
  return text || '';
}

/**
 * 投影一份供 Agent 路径请求的 messages 副本（纯函数）。
 * 只改 `role === 'assistant'` 且 `content` 为数组的消息（应用模式历史）；user 的图文数组
 * （OpenAI 多模态）与字符串消息原样保留。返回新数组；原数组与原消息对象不被修改。
 * @param {any[]} messages
 * @returns {any[]}
 */
export function projectHistoryForAgent(messages) {
  if (!Array.isArray(messages)) return messages;
  return messages.map((m) => (m && m.role === 'assistant' && Array.isArray(m.content) ? { ...m, content: contentForAgent(m.content) } : m));
}

/**
 * 同 `projectHistoryForAgent`，并返回 `restore()`：把投影副本（以及它们被自动压缩后保留下来的
 * 同对象引用）还原为原始协议块，供 `onCompact` 重写会话文件时使用——磁盘真源不因 Agent 路径
 * 的请求投影而丢失 rawBlocks/signature。
 * @param {any[]} messages
 * @returns {{ messages: any[], restore: (msgs: any[]) => any[] }}
 */
export function projectHistoryForAgentWithRestore(messages) {
  /** @type {WeakMap<object, any>} */
  const rawContent = new WeakMap();
  const projected = Array.isArray(messages)
    ? messages.map((m) => {
        if (m && m.role === 'assistant' && Array.isArray(m.content)) {
          const copy = { ...m, content: contentForAgent(m.content) };
          rawContent.set(copy, m.content);
          return copy;
        }
        return m;
      })
    : messages;
  return {
    messages: projected,
    restore: (msgs) => {
      if (!Array.isArray(msgs)) return msgs;
      return msgs.map((m) => {
        const raw = m && typeof m === 'object' ? rawContent.get(m) : undefined;
        return raw === undefined ? m : { ...m, content: raw };
      });
    },
  };
}
