// 工具编排的**两端**（v0.6.11，审计 P1-1 拆分第三刀：从 `agent.js` 的 `runTurn` 里抽出）。
//
// 这一刀切的是「工具编排」的头尾两处**纯判据**——它们此前埋在约 1500 行的 `runTurn` 里、
// 依赖闭包外的若干变量，只能靠端到端（造真实回合）间接验证：
//
//   ① `visibleToolsFor()` / `READONLY_TIER_SET` —— 本轮**发给模型哪些工具**
//      （只读档 × 预设白名单 × 本会话已用工具快照 × MCP 只读标注）；
//   ② `serializeToolResult()` / `toolResultMessage()` —— 工具结果**怎么回填给模型**
//      （字符串原样 / 对象紧凑 JSON × 复用前缀 × 领域约束拒绝 × 按窗口截断）。
//
// 两端都只是"判据"：打印、审计、账本、`messages.push` 等副作用仍留在 `agent.js`，
// 所以这里可以是纯函数，边界也因此能被逐条钉死（见 `test/smoke.js` §136）。
//
// **零行为变化**：本文件里每个分支都与抽取前的 `agent.js` **逐字同源**（同样的条件、同样的文案、
// 同样的顺序）。抽取时发现的可疑之处**只登记、不顺手改**（否则"重构"就混进了行为变更）。
//
// 回填之所以拆成"序列化 → 正文"两个函数，而不是合成一个大函数，正是为了**保持原来的求值顺序**：
// 原来 `JSON.stringify(result)` 发生在 `checkPostTool()` **之前**（约束检查抛错/慢的差异都被保留），
// agent.js 里 `const text = serializeToolResult(result);` 就是原来那一行，位置一字未动。
//
// v0.6.17（审计 P1-1 第四刀）：在同一个模块上继续切**前置门最前端的纯判据**——工具参数解析
// `parseToolArgs(raw)`。第三刀刻意否决了"整个前置门"（hooks → 白名单 → 权限 → 约束确认的顺序与
// 短路、账本内容依赖门的结果），本刀只取门**之前**、零副作用的那一步：JSON 解析 + 容错 + 归一化 +
// 错误文本。`io.renderToolDenied` / 审计 / `messages.push` 三条副作用仍留在 `agent.js`，
// 由 `ok:false` 分支按原顺序执行——顺序与短路一字未动，只是把"判据"从 1500 行的 `runTurn` 里拿了出来。
//
// `parseToolArgs()` 的**行为清单**（抽取前逐条抄下来；每个分支与抽取前逐字同源）：
//   1. `raw` 为**假值**（`undefined` / `null` / `''` / `0` / `false` / `NaN`）→ 按 `'{}'` 解析
//      → `{ ok:true, args:{} }`（模型没给参数 = 空参数对象；不会把假值当 JSON 去解析）；
//   2. `raw` 是**合法 JSON 对象**文本（`'{"path":"a.txt","limit":3}'`）→ 原样作为 `args`
//      （不增删键、不做类型转换、不 trim 字段值）；
//   3. `raw` 是合法 JSON 但**不是对象**——JSON 字面量 `'null'`、数组 `'[]'`、数字 `'42'`、
//      字符串 `'"s"'`、布尔 `'true'` → **归一化为 `{}`**（数组也算非对象：工具参数必须是对象）；
//   4. `raw` 是空白串（`'   '`）或**非法 JSON**（`'{bad'`）→ 解析失败终态：
//      `{ ok:false, deniedReason:'参数解析失败（输出超限被截断？建议分块）',
//         auditReason:'参数解析失败',
//         message:'工具参数 JSON 解析失败（大概率是输出超过模型单次上限被截断）。请把内容拆分成多个
//                  较小文件或多次调用逐步写入：单个 write 的参数总长控制在 6000 字符以内；先写核心
//                  骨架，再逐文件补充。' }`（三段文案与抽取前逐字一致）；
//   5. **不做**前后缀宽容：```` ```json\n{"a":1}\n``` ````、`'{"a":1} trailing'` 都是解析失败
//      （用的是严格 `JSON.parse`，不是"从文本里抠一段 JSON"）；
//   6. **不做**长度上限：一个 20000 字符的合法参数照样解析成功；"6000 字符以内"只是失败文案里的
//      分块建议，**不是**解析器的闸门；
//   7. 非字符串 `raw` 走 `JSON.parse` 的隐式 `ToString`：`42` → `42` → 非对象 → `{}`；
//      `{}` → `'[object Object]'` → 解析失败；解析器抛出的任何异常（含 `TypeError`）都归入第 4 条；
//   8. **纯函数**：不渲染、不审计、不写消息、不执行工具，也不读全局；同一输入永远同一输出。

import { clampText } from './context.js';
import { READONLY_TOOLS, NET_TOOLS } from './tools/index.js';

// 只读档工具集（省钱 B1 的「只读阶段」）——**从权限引擎的 READONLY_TOOLS 派生**，不再手写第二份。
// v0.4.6：此前 test/bench 各自维护一份副本，已经漂移（漏了 v0.4.4 加入的 task），
// 导致基准测的不是真实只读档。导出后基准与实现共用同一集合。
//
// v0.6.11（P1-1 第三刀）：定义从 `agent.js` 移到本模块——它与 `visibleToolsFor()` 是**同一条判据**
// （"只读阶段给哪些工具"），放在一起才能保证"改一处就够"。`agent.js` 仍原样再导出该常量，
// bench/smoke 既有的 `from './agent.js'` 导入面不变。
//
// v0.13.0（H-08）：只读档「可见集」与权限引擎「只读自动放行集」此前是两份字面量，已经漂移
// （可见集含 fetch，放行集不含）。现以 READONLY_TOOLS 为单一来源，差量只显式列「可见但需确认」的
// NET_TOOLS（fetch 出网要逐次确认）与主线程专用的 todo/task（只读子代理不用）。只读子代理的
// 自动放行集另取 READONLY_TOOLS（见 agent.js 的 READONLY_TOOLS_SET），**不得**直接拿本集合。
export const READONLY_TIER_SET = new Set([...READONLY_TOOLS, ...NET_TOOLS, 'todo', 'task']);

/**
 * 本轮**可见**的工具 schema。
 *
 * 抽取前是 `agent.js` 里的闭包 `toolsFor(readOnlyPhase, strippedSet)`，从 `buildToolSchemas()` 的
 * 产物出发做两道过滤。**行为清单**（输入 → 输出，逐条与抽取前一致）：
 *
 * 一、预设白名单（`presetToolSet` 非空时**先**做一次，`cfg.presetTools`）——预设只减不增：
 *   1. 条目取不到工具名（`t?.function?.name` 为假值：`t` 缺失 / `function` 缺失 / `name` 为空串）
 *      → **保留**（判断不了就不误删，自定义条目照旧）；
 *   2. 否则保留当且仅当 `presetToolSet.has(n)`，**或** `n` 以 `mcp__` 开头且
 *      `presetToolSet.has(n.slice(5))`（预设里写 `server__tool` 也能匹配 `mcp__server__tool`）；
 *   3. 白名单过滤在**两个阶段都生效**（全量档同样只能看见白名单内的工具）。
 *
 * 二、只读阶段（`readOnlyPhase === false`，即注入全量工具的回合）——到此为止，
 *   **写类工具（write/edit/bash/自定义/Pack 工具）照常可见**。
 *
 * 三、只读阶段（`readOnlyPhase === true`）——再过滤一次：
 *   4. 无名条目 → 保留（同 1）；
 *   5. `READONLY_TIER_SET.has(n)` → 保留（read/ls/glob/grep/skill/todo/git/fetch/task）；
 *   6. **或** `usedNames.has(n)`（本会话已调用过）→ 保留：这些工具的 schema 描述已被剥掉、
 *      模型在消息历史里见过用途；若只因"这一轮是提问"就把它藏起来，"上一轮用过 write、
 *      这一轮只读提问"会突然不可见；
 *   7. `n` 以 `mcp__` 开头 → 当且仅当给了 `isMcpReadonly` 且 `isMcpReadonly(n)` 为真才保留；
 *      **没有 MCP 客户端（`isMcpReadonly` 为 null）时一律丢掉**——不是"默认放行"
 *      （未授信服务器可谎称只读，判定在 `src/mcp.js` 里）；
 *   8. 其余一律丢掉。
 *
 * 四、纯函数：不读全局、不改入参（`filter` 返回新数组），输出保持输入相对顺序。
 *
 * @param {any[]} schemas `buildToolSchemas(...)` 的产物（本函数原样接收，便于单测直接喂桩）
 * @param {{ readOnlyPhase?: boolean, usedNames?: Set<string>, presetToolSet?: Set<string>|null,
 *   isMcpReadonly?: ((name: string) => boolean)|null }} [opts]
 *   `usedNames` 缺省视为空集合（= 本会话还没用过任何工具）；`presetToolSet` 缺省视为不过滤
 * @returns {any[]} 可见工具 schema（顺序与输入一致）
 */
export function visibleToolsFor(schemas, { readOnlyPhase = false, usedNames = new Set(), presetToolSet = null, isMcpReadonly = null } = {}) {
  let list = schemas;
  if (presetToolSet) {
    list = list.filter((/** @type {any} */ t) => {
      const n = t?.function?.name;
      if (!n) return true;
      return presetToolSet.has(n) || (n.startsWith('mcp__') && presetToolSet.has(n.slice(5)));
    });
  }
  if (!readOnlyPhase) return list;
  return list.filter((/** @type {any} */ t) => {
    const n = t?.function?.name;
    if (!n) return true;
    if (READONLY_TIER_SET.has(n) || usedNames.has(n)) return true;
    if (n.startsWith('mcp__')) return isMcpReadonly ? isMcpReadonly(n) : false;
    return false;
  });
}

/**
 * 从消息历史里取出「本会话已经调用过的工具名」——剥描述判据的**单一真源**。
 *
 * 为什么不是「进程内 Set 累加」（原实现 `agent.js` 的 `usedToolNames`）：WebUI 每个用户回合都会
 * `createAgent()`，进程内 Set 每回合清零 → 同一会话在**回合边界**上会把工具 schema 从「剥描述态」
 * 翻回「全量描述态」。而 DeepSeek 的 wire format 把 `## Tools` 拼在 system 之后、**所有消息之前**，
 * 工具字节一变，整段历史立刻按未命中价重计（约 10 倍差价）——省下的几百 schema token 远不够赔。
 * 消息历史是跨回合、跨 agent 实例都相同的真源：从 `assistant.tool_calls` 派生，同一份历史永远
 * 得到同一个集合（纯函数、不读全局、不改入参）。
 * @param {any[]} messages
 * @returns {Set<string>}
 */
export function usedToolNamesFromMessages(messages) {
  const used = new Set();
  if (!Array.isArray(messages)) return used;
  for (const m of messages) {
    const calls = m?.tool_calls;
    if (!Array.isArray(calls)) continue;
    for (const tc of calls) {
      const name = tc?.function?.name;
      if (typeof name === 'string' && name) used.add(name);
    }
  }
  return used;
}

/**
 * 工具结果 → 回填文本（**序列化那一步**，与下一步的"消息正文"分开是为了保持原来的求值顺序）。
 *
 * 抽取前是 `agent.js` 里的一行：
 * `let text = typeof result === 'string' ? result : JSON.stringify(result);`
 *
 * 行为清单：
 *   1. `result` 是字符串 → **原样**使用（工具已经返回了给模型看的文本，不再包一层 JSON 引号）；
 *   2. 否则 → `JSON.stringify(result)` 紧凑 JSON（评估 B3：嵌套结果省 10~20% 回填 token，
 *      且这些 token 下一轮按 prompt 重复计费）；
 *   3. 顶层 `null` / `undefined`（以及函数、符号——`JSON.stringify` 对它们也返回 `undefined`）
 *      → **空串**（v0.6.17 第四刀附带 B，§143 收口）。理由：顶层空值都表示"没有输出"；
 *      不归一化时 `undefined` 会经 `clampText` 的 `String()` 变成字面量 `'undefined'`、`null`
 *      变成 `'null'`，模型会把这两段噪声当成工具输出。**嵌套**的 null/undefined 不受影响
 *      （仍在 JSON 里按标准语义保留）；
 *   4. 不做其它兜底/异常处理：`JSON.stringify` 抛错（循环引用、BigInt）照旧上抛。
 *
 * @param {any} result `dispatch()` / `mcp.call()` 的返回（多数是 `{ok, output|error}` 对象或 JSON 字符串）
 * @returns {string} 待回填文本（顶层空值 → `''`；其余与抽取前一致）
 */
export function serializeToolResult(result) {
  if (typeof result === 'string') return result;
  const text = JSON.stringify(result);
  return text === undefined || text === 'null' ? '' : text;
}

/**
 * 工具结果回填给模型的**消息正文**（`messages.push({role:'tool', content})` 的那个 content）。
 *
 * 抽取前是 `finishTool()` 结尾的三行：复用前缀、领域约束拒绝文案、按窗口截断。
 * **行为清单**：
 *   1. 截断：`clampText(text, cap)`——`cap` 是 `toolResultCap`（按模型窗口 1/16，2000~20000 字）；
 *      超长时尾部附 `…[输出过长已截断，原文共 N 字符]`。传 `undefined` 时用 `clampText` 自己的默认值。
 *      边界：本函数的**契约**是 `text` 已经过 `serializeToolResult()`（顶层空值已是空串）；
 *      若调用方违约直接传 `undefined`，`clampText` 的 `String()` 仍会得到字面量 `'undefined'`——
 *      这是调用方违约的边界，不是回填路径（agent.js 唯一调用点走的是序列化后的文本）。
 *   2. 复用前缀：`cached` 为真（同回合相同参数的回调命中只读去重缓存）→ 正文前缀
 *      `（与同回合相同调用结果一致，已复用）\n`，**且该前缀不计入 `cap`**（先截断、后加前缀）；
 *   3. 领域约束（PostToolUse，v0.5.0 A3②）：`post.rejected` 为真 → 正文**整段替换**为
 *      `【领域约束】${post.reason}`（原始结果不再回填，模型必须继续采集，
 *      「缺项绝不编造」从提示词升级为内核强制）；替换后的文本同样过截断、同样带复用前缀；
 *   4. 纯函数：不打印、不写审计、不改入参——`auditConstraint` 等副作用仍由调用方负责（顺序不变）。
 *
 * @param {string} text `serializeToolResult()` 的产物
 * @param {{ cached?: boolean, cap?: number, post?: any }} [opts]
 *   `post` 是 `checkPostTool()` 的返回值（null/undefined = 无约束或未命中）
 * @returns {string} 回填正文
 */
export function toolResultMessage(text, { cached = false, cap = undefined, post = null } = {}) {
  const prefix = cached ? '（与同回合相同调用结果一致，已复用）\n' : '';
  const body = post?.rejected ? `【领域约束】${post.reason}` : text;
  return prefix + clampText(body, cap);
}

/** `parseToolArgs()` 失败时的三段文案（与抽取前 `agent.js` 里的三处字面量逐字一致）。 */
const TOOL_ARGS_PARSE_DENIED = '参数解析失败（输出超限被截断？建议分块）';
const TOOL_ARGS_PARSE_AUDIT = '参数解析失败';
const TOOL_ARGS_PARSE_MESSAGE =
  '工具参数 JSON 解析失败（大概率是输出超过模型单次上限被截断）。请把内容拆分成多个较小文件或多次调用逐步写入：单个 write 的参数总长控制在 6000 字符以内；先写核心骨架，再逐文件补充。';

/**
 * 工具调用参数的**解析 / 容错 / 归一化**（v0.6.17，审计 P1-1 第四刀——前置门最前端的纯判据）。
 *
 * 抽取前是 `agent.js` 的 `prepTool()` 里这一段（`JSON.parse` + `catch` + 非对象归一化）：
 * ```js
 * let args = null;
 * try {
 *   args = JSON.parse(tc.function?.arguments || '{}');
 * } catch {
 *   io.renderToolDenied(name, {}, '参数解析失败（输出超限被截断？建议分块）');
 *   if (auditOn) auditEntry({ denied: true, reason: '参数解析失败' });
 *   messages.push({ role: 'tool', tool_call_id: tc.id, content: '工具参数 JSON 解析失败（…）' });
 *   return null;
 * }
 * if (!args || typeof args !== 'object' || Array.isArray(args)) args = {};
 * ```
 * 本函数只接管**判据**；上面那三条副作用仍留在 `agent.js` 的 `ok:false` 分支里，顺序与短路不变。
 *
 * 行为清单（逐条与抽取前一致；§143 逐条钉死）：
 *   1. `raw` 为假值（`undefined` / `null` / `''` / `0` / `false` / `NaN`）→ 按 `'{}'` 解析
 *      → `{ ok:true, args:{} }`；
 *   2. `raw` 是合法 JSON 对象文本 → 原样作为 `args`（不增删键、不做类型转换）；
 *   3. `raw` 是合法 JSON 但非对象（`'null'` / `'[]'` / `'42'` / `'"s"'` / `'true'`）→ 归一化为 `{}`
 *      （数组也算非对象：工具参数必须是对象）；
 *   4. 空白串 / 非法 JSON → `{ ok:false, deniedReason, auditReason, message }`（三段文案见上）；
 *   5. 不做前后缀宽容（严格 `JSON.parse`）：```` ```json\n{"a":1}\n``` ```` 与 `'{"a":1} trailing'`
 *      都是解析失败；
 *   6. 不做长度上限：20000 字符的合法参数照常解析（6000 只是失败文案里的分块建议）；
 *   7. 非字符串 `raw` 走隐式 `ToString`：`42` → `42` → `{}`；`{}` → `'[object Object]'` → 解析失败；
 *      任何解析异常都归入第 4 条；
 *   8. 纯函数：不渲染、不审计、不写消息、不执行工具。
 *
 * @param {any} raw `tc.function?.arguments`（协议上是字符串；非字符串按 `JSON.parse` 的隐式转换处理）
 * @returns {{ ok: true, args: any } | { ok: false, deniedReason: string, auditReason: string, message: string }}
 */
export function parseToolArgs(raw) {
  let args;
  try {
    args = JSON.parse(raw || '{}');
  } catch {
    return { ok: false, deniedReason: TOOL_ARGS_PARSE_DENIED, auditReason: TOOL_ARGS_PARSE_AUDIT, message: TOOL_ARGS_PARSE_MESSAGE };
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) args = {};
  return { ok: true, args };
}
