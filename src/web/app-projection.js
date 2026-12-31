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


// v0.16.0（A-2 分层倒置）：`projectAppContent` / `appContentToText` 的**实现**已迁至
// `src/content-projection.js`（内核零依赖模块：session-index 等内核路径不再 import web）。
// 本文件保留**原路径 re-export**（接口连续：util.js / server.js / 测试的既有 import 一行不改）；
// 浏览器侧本文件被同源伺服加载，其 re-export 的相对路径会解析到 `/content-projection.js`，
// 该 URL 由 routes/api.js 同源伺服 `src/content-projection.js`（否则前端模块链 404）。
import { appContentToText } from '../content-projection.js';

export { appContentToText, projectAppContent } from '../content-projection.js';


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
