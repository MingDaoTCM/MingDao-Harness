// 批百三十六（v0.14.0）：M-07 行内 code span 回归 + M-05 会话列表/事件/会话读取性能守卫。
//
// 目标：
//   · M-07：`inlineMarkdown` 把 code span 内容再次交给 bold/italic/link 解析（v0.13.2 共享解析器
//     回归），以及未闭合反引号/空 span/`$` 替换语法的边界；
//   · M-05：`GET /api/sessions` 退回同步 readdir/stat/readFile；`sessionPreview`/`Async` 又整文件
//     回退；`readAfter[Async]` 退回整份解析再 filter；尾读边界偏移错位；`/api/session?limit`
//     尾读热路径失效/滚动方向错/不真正截断；`totalMessages` 把 system/tool 也算进去；
//     `searchSessionsAsync` 退回同步列表。
// 每条把其中一处改回缺陷，`test/markdown-inline-code.js` / `test/session-read-perf.js` 必须当场红。
//
// 用法：node test/mutate/batch136-perf-markdown.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const MARK = () => M.suite('test/markdown-inline-code.js');
const PERF = () => M.suite('test/session-read-perf.js');

// ===========================================================================
// M-07：行内 code span
// ===========================================================================

// ① code span 先变 <code> 再继续 bold/italic/link 解析 → `<code><b>a</b></code>`
M.mutate({
  name: '① inlineMarkdown 把 code span 内容再次交给行内规则（M-07 原始回归）',
  file: 'src/web/markdown-core.js',
  from: '    masked += nonce + String(codes.length) + nonce;',
  to: "    masked += '<code>' + src.slice(i + 1, close) + '</code>'; // 变异：code span 先变 <code> 再继续行内解析",
  expect: ['code span 内的 **a** 不得变粗体'],
  run: MARK,
});

// ② 未闭合反引号吞到文件尾：不再按字面量保留（后面的文本被当代码）
M.mutate({
  name: '② 未闭合反引号吞到文件尾（不再按字面量保留）',
  file: 'src/web/markdown-core.js',
  from: "    const close = src.indexOf('`', i + 1);",
  to: "    const close = src.indexOf('`', i + 1) >= 0 ? src.indexOf('`', i + 1) : src.length - 1; // 变异：未闭合反引号吞到文件尾",
  expect: ['未闭合反引号保留为字面量'],
  run: MARK,
});

// ③ 空 span（``）被当成 code span：与旧 `[^`]+` 口径不一致
M.mutate({
  name: '③ 空 span 被当成 code span（`[^`]+` 口径被破坏）',
  file: 'src/web/markdown-core.js',
  from: '    if (close < 0 || close === i + 1) {',
  to: '    if (close < 0) { // 变异：空 span 也当 code span',
  expect: ['空 span（两个反引号）保持字面量'],
  run: MARK,
});

// ④ 回填时把 code 内容里的 `$` 重复转义（模拟误用 replace 替换串的 `$&`/`$1` 问题）
M.mutate({
  name: '④ 回填时 code 内容里的 $ 被重复转义（$&/$1 不再原样保留）',
  file: 'src/web/markdown-core.js',
  from: "    out = parts.map((part, k) => (k % 2 === 1 ? '<code>' + (codes[Number(part)] ?? '') + '</code>' : part)).join('');",
  // 注意：变异脚手架用 String.replace(from, to) 打补丁，`to` 里的 `$` 会被当替换语法，
  // 所以这里用「把 $ 换成 _」制造同样的字节失真（不回写含 `$$` 的替换串）。
  to: "    out = parts.map((part, k) => (k % 2 === 1 ? '<code>' + (codes[Number(part)] ?? '').replace(/\\$/g, '_') + '</code>' : part)).join(''); // 变异：$ 被改写",
  expect: ['代码内容里的 $& / $1 原样保留'],
  run: MARK,
});

// ===========================================================================
// M-05①：/api/sessions 列表异步化
// ===========================================================================

// ⑤ 异步列表退回同步 readdir
M.mutate({
  name: '⑤ listSessionsDetailedAsync 退回同步 readdir（/api/sessions 又阻塞事件循环）',
  file: 'src/session.js',
  from: '    entries = await fs.promises.readdir(dir);',
  to: '    entries = fs.readdirSync(dir); // 变异：异步列表退回同步 readdir',
  expect: ['异步列表在同步 readdir/stat 被禁时仍必须成功'],
  run: PERF,
});

// ⑥ 异步列表退回同步 stat
M.mutate({
  name: '⑥ listSessionsDetailedAsync 退回同步 stat（逐会话 statSync）',
  file: 'src/session.js',
  from: '      const st = await fs.promises.stat(file);',
  to: '      const st = fs.statSync(file); // 变异：异步列表退回同步 stat',
  expect: ['异步列表在同步 readdir/stat 被禁时仍必须成功'],
  run: PERF,
});

// ⑦ 消息计数异步版退回同步 readFile
M.mutate({
  name: '⑦ sessionMessageCountAsync 退回同步 readFile（列表冷读又阻塞事件循环）',
  file: 'src/web/routes/domains/sessions.js',
  from: "      const raw = await fs.promises.readFile(file, 'utf8');",
  to: "      const raw = fs.readFileSync(file, 'utf8'); // 变异：异步计数退回同步读",
  expect: ['small.jsonl messageCount=6', '大文件 totalMessages=400'],
  run: PERF,
});

// ⑧ 缓存 reconcile 异步版退回同步 readdir
M.mutate({
  name: '⑧ reconcileMessageCountCacheAsync 退回同步 readdir',
  file: 'src/web/routes/domains/sessions.js',
  from: '    names = await fs.promises.readdir(dir);',
  to: '    names = fs.readdirSync(dir); // 变异：异步 reconcile 退回同步 readdir',
  expect: ['异步 reconcile 必须真正删除外部删除的缓存键'],
  run: PERF,
});

// ⑨ searchSessionsAsync 空关键词退回同步列表
M.mutate({
  name: '⑨ searchSessionsAsync 空关键词退回同步 listSessions',
  file: 'src/session.js',
  from: '  const sessions = (await listSessionsDetailedAsync(home)).list;',
  to: '  const sessions = listSessions(home); // 变异：空关键词检索退回同步列表',
  expect: ['searchSessionsAsync 空关键词返回会话列表'],
  run: PERF,
});

// ===========================================================================
// M-05②：sessionPreview 只读头、不整文件回退
// ===========================================================================

// ⑩ sync sessionPreview 头部无 user 时整文件回退
M.mutate({
  name: '⑩ sessionPreview 头部没找到 user 就整文件 readFileSync 回退',
  file: 'src/session.js',
  from: "    return previewSummaryFromText(readPreviewHead(file)) || '(无内容)';",
  to: "    return previewFromText(fs.readFileSync(file, 'utf8')) || '(无内容)'; // 变异：头部没找到就整文件回退",
  expect: ['不回退全量'],
  run: PERF,
});

// ⑪ async sessionPreview 整文件 readFile 回退
M.mutate({
  name: '⑪ sessionPreviewAsync 整文件 readFile 回退',
  file: 'src/session.js',
  from: "    return previewFromText(head) || previewSummaryFromText(head) || '(无内容)';",
  to: "    return previewFromText(await fs.promises.readFile(file, 'utf8')) || '(无内容)'; // 变异：异步预览整文件回退",
  expect: ['预热后的 /api/sessions 不得整文件 readFile', 'sessionPreviewAsync 只读头 8KB', '同样按头部摘要返回'],
  run: PERF,
});

// ===========================================================================
// M-05③：readAfter / readAfterAsync 尾读
// ===========================================================================

// ⑫ async readAfter 退回整份 readEventsAsync + filter
M.mutate({
  name: '⑫ readAfterAsync 退回整份解析再 filter（近尾游标读放大的原始缺陷）',
  file: 'src/session-events.js',
  from: '  const read = after === 0 ? await readEventsAsync(file) : await readAfterSuffixAsync(file, after, tail.size);',
  to: '  const read = await readEventsAsync(file); // 变异：退回整份解析再 filter',
  expect: ['近尾游标不得整文件 readFile'],
  run: PERF,
});

// ⑬ sync readAfter 退回整份解析（同步/异步游标语义分叉 + 读放大）
M.mutate({
  name: '⑬ readAfter 同步版退回整份解析（与异步尾读的 skipped 语义分叉）',
  file: 'src/session-events.js',
  from: '  const read = after === 0 ? readEvents(file) : readAfterSuffixSync(file, after, tail.size);',
  to: '  const read = readEvents(file); // 变异：同步游标退回整份解析',
  expect: ['与 readAfter 必须逐项等价'],
  run: PERF,
});

// ⑭ 尾读边界切掉行首：边界行（本应被 seq>after 过滤掉）被截断成坏行，skipped 多计
M.mutate({
  name: '⑭ 尾读边界切掉边界行首字节（后缀首行变成坏行，skipped 多计）',
  file: 'src/session-events.js',
  from: [
    "    const seq = seqOfLine(buf.toString('utf8', nl + 1, lineEnd));",
    '    if (seq > 0 && seq <= after) return windowStart + nl + 1;',
  ].join('\n'),
  to: [
    "    const seq = seqOfLine(buf.toString('utf8', nl + 1, lineEnd));",
    '    if (seq > 0 && seq <= after) return windowStart + nl + 2; // 变异：边界行首字节被切掉（后缀首行损坏）',
  ].join('\n'),
  expect: ['干净日志 skipped=0'],
  run: PERF,
});

// ===========================================================================
// M-05④：/api/session?limit=N 尾读
// ===========================================================================

// ⑮ limit 尾读热路径失效：永远走 loadSessionAsync 全量读
M.mutate({
  name: '⑮ /api/session?limit 尾读热路径失效（永远全量 loadSessionAsync）',
  file: 'src/web/routes/domains/sessions.js',
  from: '        if (tail.ok) {',
  to: '        if (false && tail.ok) { // 变异：limit 尾读热路径失效（退回全量）',
  expect: ['热缓存 limit 不得 readFile 整份会话'],
  run: PERF,
});

// ⑯ limit 滚动窗口留下最早 N 条（不是最后 N 条）
M.mutate({
  name: '⑯ limit 尾读滚动窗口方向错（留下窗口最早 N 条而非最后 N 条）',
  file: 'src/web/routes/domains/sessions.js',
  from: '    if (last.length > limit) last.shift();',
  to: '    if (last.length > limit) last.pop(); // 变异：留下窗口最早的 N 条（不是最后 N 条）',
  expect: ['热缓存 limit 与冷缓存结果逐项一致'],
  run: PERF,
});

// ⑰ limit 响应不真正截断（只算 truncated 仍回全量数组）
M.mutate({
  name: '⑰ /api/session?limit 只算 truncated 不真正截断消息数组',
  file: 'src/web/routes/domains/sessions.js',
  from: '        messages: truncated ? allMessages.slice(-limit) : allMessages,',
  to: '        messages: allMessages, // 变异：limit 只算 truncated 不真正截断',
  expect: ['limit=2 返回最后 2 条 user/assistant'],
  run: PERF,
});

// ⑱ totalMessages/chatCount 把 system/tool 也算进去
M.mutate({
  name: '⑱ chatCount 把 system/tool 也计入（totalMessages 口径失真 → limit 热路径 total 偏大）',
  file: 'src/web/routes/domains/sessions.js',
  from: "        if (m.role === 'user' || m.role === 'assistant') chatCount += 1;",
  to: "        if (m.role === 'user' || m.role === 'assistant' || m.role === 'system' || m.role === 'tool') chatCount += 1; // 变异：chatCount 把 system/tool 也计入",
  expect: ['大文件 totalMessages=400'],
  run: PERF,
});

const okAll = M.report();
process.exit(okAll ? 0 : 1);
