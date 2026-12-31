// v0.12.6（MDH-M-002 / 报告3 H-04 / 报告1 M-09）应用历史协议块投影套件。
//
// 旧行为：应用模式把 rawBlocks 数组写进 assistant.content；`app.js#loadSession` 直接
// `renderMarkdown(m.content)` → `[object Object]`；`session-index.js#extractSessionText` 只认
// 字符串 content → 数组回答完全搜不到。本套件钉住共享纯函数投影的展示模型、安全转义、
// 检索索引接线与「不改写原始协议块」。
//
// 运行：node test/app-projection.js（零网络；临时 MINGDAO_HOME）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-app-projection-'));
process.env.MINGDAO_HOME = home;
const P = await import(pathToFileURL(path.join(srcDir, 'web', 'app-projection.js')).href);
const { renderMarkdown, appHistoryHtml } = await import(pathToFileURL(path.join(srcDir, 'web', 'util.js')).href);
const { extractSessionText } = await import(pathToFileURL(path.join(srcDir, 'session-index.js')).href);

let passed = 0;
/** @param {string} name */
const ok = (name) => {
  passed += 1;
  console.log(`  ✓ 应用历史投影[${name}]`);
};

/** 典型 rawBlocks：thinking + 搜索（use+result）+ 阅读（use+result）+ text + citation + 未知块。 */
const RAW = [
  { type: 'thinking', thinking: '先想一想。', signature: 'THINK-SIG' },
  { type: 'server_tool_use', id: 's1', name: 'deepseek_web_search', input: { action: 'search', queries: ['深蓝', 'DeepSeek'] }, kind: 'search' },
  {
    type: 'web_search_tool_result',
    tool_use_id: 's1',
    kind: 'search',
    content: [{ type: 'web_search_result', title: '结果一', url: 'https://example.com/a', snippet: '片段一', site_name: 'example' }],
  },
  { type: 'server_tool_use', id: 'r1', name: 'deepseek_read_url', input: { action: 'read_link', url: 'https://example.com/b' }, kind: 'read_link' },
  {
    type: 'web_fetch_tool_result',
    tool_use_id: 'r1',
    kind: 'read_link',
    signature: 'PAGE-SIG',
    content: { type: 'web_fetch_result', url: 'https://example.com/b', content: { type: 'document', title: '页面 B' } },
  },
  { type: 'text', text: '这是应用模式回答。' },
  { type: 'citation', url: 'https://example.com/a', title: '结果一', cited_text: '片段一' },
  { type: 'future_block_9000', payload: { x: 1 } },
];

// ===========================================================================
// ① 字符串直通 / 空值 / 空数组
// ===========================================================================
{
  const s = P.projectAppContent('旧纯文本回答\n第二行');
  assert.equal(s.text, '旧纯文本回答\n第二行', '字符串 → 原样 text（旧纯文本会话兼容）');
  assert.deepEqual([s.thinking, s.searches, s.fetches, s.citations, s.unknown], [[], [], [], [], []], '字符串不产生协议投影');
  assert.equal(P.appContentToText('旧纯文本回答'), '旧纯文本回答', '索引文本：字符串直通（旧索引口径不变）');
  ok('① 字符串直通：text 原样 / 索引文本原样 / 其它字段为空');

  const empty = P.projectAppContent([]);
  assert.deepEqual(empty, { text: '', thinking: [], searches: [], fetches: [], citations: [], refusals: [], unknown: [] }, '空数组 → 全空投影，不抛错');
  assert.equal(appHistoryHtml([]), '', '空数组 → 空 HTML（不出现 [object Object]）');
  ok('② 空数组 → 全空投影 + 空 HTML');

  for (const bad of [null, undefined, 42, true]) {
    const r = P.projectAppContent(bad);
    assert.equal(r.text, '', `${String(bad)} 不得让 text 变成 String(x)`);
    assert.ok(!r.text.includes('[object Object]'), '空/原始值不得产生 [object Object]');
  }
  assert.equal(P.projectAppContent(null).unknown.length, 0, 'null 静默为空（不制造噪音）');
  assert.ok(P.projectAppContent(42).unknown.length === 1, '非字符串/数组/对象 → 可读降级提示（不崩）');
  ok('③ null/undefined/数字/布尔：不崩、不 String(array)、有可读降级');
}

// ===========================================================================
// ② thinking + text（核心回归：[object Object]）
// ===========================================================================
{
  const raw = [{ type: 'thinking', thinking: '先想一想。' }, { type: 'text', text: '正文一' }, { type: 'text', text: '正文二' }];
  const p = P.projectAppContent(raw);
  assert.equal(p.text, '正文一\n正文二', 'text 块按出现顺序拼接（块间补换行）');
  assert.deepEqual(p.thinking, ['先想一想。'], 'thinking 进独立数组（折叠展示）');
  assert.equal(p.unknown.length, 0, '已知块不进 unknown');
  const html = appHistoryHtml(raw);
  assert.ok(html.includes('class="reasoning"') && html.includes('<details'), '历史渲染含折叠思考（details.reasoning）');
  assert.ok(html.includes('先想一想。') && html.includes('正文一') && html.includes('正文二'), '思考与正文都可见');
  assert.ok(!html.includes('[object Object]'), '绝不出现 [object Object]');
  ok('④ thinking + text：折叠思考 + 正文拼接，HTML 无 [object Object]');

  const onlyThink = P.projectAppContent([{ type: 'thinking', thinking: '只有思考' }]);
  assert.equal(onlyThink.text, '', '只有 thinking 时 text 为空');
  assert.deepEqual(onlyThink.thinking, ['只有思考'], 'thinking 仍保留');
  assert.ok(!appHistoryHtml([{ type: 'thinking', thinking: '只有思考' }]).includes('<p>'), '无正文不渲染空段落');
  ok('⑤ 仅 thinking（无 text）→ 不渲染空正文，思考仍可折叠查看');
}

// ===========================================================================
// ③ 搜索 / 阅读 / 引用卡
// ===========================================================================
{
  const p = P.projectAppContent(RAW);
  assert.equal(p.searches.length, 1, 'server_tool_use + web_search_tool_result 按 tool_use_id 合并为 1 条搜索');
  assert.deepEqual(p.searches[0].queries, ['深蓝', 'DeepSeek'], '搜索 queries 保留');
  assert.deepEqual(p.searches[0].results[0], { title: '结果一', url: 'https://example.com/a', snippet: '片段一', site_name: 'example' }, '搜索结果四字段');
  assert.equal(p.searches[0].id, 's1', '搜索带 tool_use_id');
  ok('⑥ 搜索卡：tool_use + result 按 id 合并，queries + 结果四字段保留');

  assert.equal(p.fetches.length, 1, 'server_tool_use + web_fetch_tool_result 合并为 1 条阅读');
  assert.deepEqual([p.fetches[0].action, p.fetches[0].url, p.fetches[0].title], ['read_link', 'https://example.com/b', '页面 B'], '阅读卡带 action/url/title');
  ok('⑦ 阅读卡：tool_use + result 合并，url/title/action 保留');

  assert.equal(p.citations.length, 1, 'citation 进参考列表（同 url+title 去重）');
  assert.deepEqual(p.citations[0], { url: 'https://example.com/a', title: '结果一', cited: '片段一' }, '引用带 url/title/cited_text');
  ok('⑧ 引用卡：citation 块进 citations（url/title/cited）');

  // 缺失前置 server_tool_use 的孤立结果块：也要能展示（不静默丢）。
  const orphan = P.projectAppContent([
    { type: 'web_search_tool_result', tool_use_id: 'x9', content: [{ type: 'web_search_result', title: '孤立结果', url: 'https://e.invalid' }] },
    { type: 'web_fetch_tool_result', tool_use_id: 'y9', content: { type: 'web_fetch_result', url: 'https://e.invalid/p', content: { title: '孤立页' } } },
  ]);
  assert.deepEqual([orphan.searches.length, orphan.searches[0].results[0].title], [1, '孤立结果'], '孤立搜索结果仍投影');
  assert.deepEqual([orphan.fetches.length, orphan.fetches[0].title], [1, '孤立页'], '孤立阅读结果仍投影');
  ok('⑨ 孤立结果块（缺 server_tool_use）：仍生成来源卡，不静默丢失');

  // 搜索/阅读错误要有显式状态（审计：搜索失败/阅读失败显式）。
  const errored = P.projectAppContent([
    { type: 'web_search_tool_result', tool_use_id: 'e1', content: [{ type: 'web_search_tool_result_error', error_code: 'rate_limited' }] },
    { type: 'web_fetch_tool_result', tool_use_id: 'e2', content: { type: 'web_fetch_tool_result_error', error_code: 'not_found' } },
  ]);
  assert.equal(errored.searches[0].error, 'rate_limited', '搜索错误码保留');
  assert.equal(errored.fetches[0].error, 'not_found', '阅读错误码保留');
  const errHtml = appHistoryHtml([
    { type: 'web_search_tool_result', tool_use_id: 'e1', content: [{ type: 'web_search_tool_result_error', error_code: 'rate_limited' }] },
    { type: 'web_fetch_tool_result', tool_use_id: 'e2', content: { type: 'web_fetch_tool_result_error', error_code: 'not_found' } },
  ]);
  assert.ok(errHtml.includes('搜索失败') && errHtml.includes('rate_limited'), '搜索失败显式可读');
  assert.ok(errHtml.includes('阅读失败') && errHtml.includes('not_found'), '阅读失败显式可读');
  ok('⑩ 搜索/阅读错误：error 字段 + 显式「搜索失败/阅读失败」文案');

  const html = appHistoryHtml(RAW);
  assert.ok(html.includes('搜索：<b>深蓝、DeepSeek</b>') && html.includes('→ 命中 1 条'), '搜索卡展示 queries + 条数（U3-1 可展开卡）');
  assert.ok(html.includes('app-results') && html.includes('结果一') && html.includes('example'), '搜索卡展示来源标题/站点/摘要');
  assert.ok(html.includes('已阅读页面') && html.includes('页面 B') && html.includes('https://example.com/b'), '阅读卡展示标题与 URL');
  assert.ok(html.includes('app-cites') && html.includes('参考：1 条') && html.includes('结果一'), '引用进编号参考列表（app-cites）');
  assert.ok(html.includes('<p>这是应用模式回答。</p>'), '正文走既有 renderMarkdown');
  ok('⑪ 历史 HTML：搜索/阅读/引用/正文卡片齐全（沿用既有 msg-sys 样式）');
}

// ===========================================================================
// ④ 未知块 / 拒答 / 引用内嵌
// ===========================================================================
{
  const p = P.projectAppContent(RAW);
  assert.equal(p.unknown.length, 1, '未知块进 unknown（不丢、不崩）');
  assert.equal(p.unknown[0].type, 'future_block_9000', '未知块保留 type');
  assert.match(p.unknown[0].label, /暂不支持/, '未知块给可读降级提示（U3-1：暂不支持的协议块）');
  assert.match(p.unknown[0].label, /future_block_9000/, '降级提示点名未知类型');
  assert.match(p.unknown[0].label, /不影响正文/, '降级提示说明不影响正文');
  const html = appHistoryHtml(RAW);
  assert.ok(html.includes('暂不支持的协议块（future_block_9000）'), 'HTML 展示未知块降级提示');
  assert.ok(html.includes('这是应用模式回答。') && html.includes('先想一想。'), '未知块不吞掉正文与思考');
  ok('⑫ 未知块：结构化为 {type,label} + HTML 可读降级，不影响正文');

  const redacted = P.projectAppContent([{ type: 'redacted_thinking', data: 'xxxx' }]);
  assert.equal(redacted.unknown.length, 1, 'redacted_thinking 进 unknown');
  assert.match(redacted.unknown[0].label, /加密的思考块/, 'redacted_thinking 有专门可读说明');
  ok('⑬ redacted_thinking：加密思考块有可读降级（不暴露 data）');

  const citeInText = P.projectAppContent([
    { type: 'text', text: '带内嵌引用的正文', citations: [{ url: 'https://e.invalid/1', title: '内嵌引用', cited_text: 'cite' }] },
  ]);
  assert.equal(citeInText.citations.length, 1, 'text 块自带 citations 也要收集');
  assert.equal(citeInText.citations[0].url, 'https://e.invalid/1', '内嵌 citation url 保留');
  ok('⑭ text.citations 内嵌引用 → citations 参考列表');

  const refusal = P.projectAppContent([{ type: 'refusal', message: '安全策略拒答（历史回显）' }]);
  assert.deepEqual(refusal.refusals, ['安全策略拒答（历史回显）'], 'refusal 块进 refusals');
  assert.equal(refusal.text, '', '拒答块不混进正文');
  assert.ok(appHistoryHtml([{ type: 'refusal', message: '安全策略拒答（历史回显）' }]).includes('安全策略拒答（历史回显）'), '拒答历史可见');
  ok('⑮ refusal 块：进 refusals，单独展示不混正文');
}

// ===========================================================================
// ⑤ XSS：正文 / 标题 / URL / 未知块类型全部转义
// ===========================================================================
{
  const nasty = [
    { type: 'thinking', thinking: '思考<script>alert("think")</script>' },
    { type: 'web_search_tool_result', tool_use_id: 'x', content: [{ type: 'web_search_result', title: '<img src=x onerror=alert(1)>', url: 'javascript:alert(1)', snippet: '</div><script>alert(2)</script>' }] },
    { type: 'text', text: '正文 <script>alert(3)</script> **粗体**' },
    { type: 'citation', url: 'https://e.invalid/?q="><script>alert(4)</script>', title: '<b onclick=alert(5)>引用</b>' },
    { type: '<svg onload=alert(6)>', payload: 1 },
  ];
  const html = appHistoryHtml(nasty);
  assert.ok(!/<script/i.test(html), 'HTML 中不得出现可执行 <script>（正文/思考/标题/未知类型全转义）');
  assert.ok(!/<img\b/i.test(html), 'HTML 中不得出现注入的 <img> 标签');
  assert.ok(!/<svg\b/i.test(html), 'HTML 中不得出现注入的 <svg> 标签');
  assert.ok(html.includes('&lt;script&gt;alert(3)&lt;/script&gt;'), '正文 <script> 被转义为实体');
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), '搜索标题被转义');
  assert.ok(html.includes('&lt;b onclick=alert(5)&gt;引用&lt;/b&gt;'), '引用标题被转义');
  assert.ok(html.includes('&lt;svg onload=alert(6)&gt;'), '未知块类型被转义');
  assert.ok(html.includes('&lt;script&gt;alert(&quot;think&quot;)&lt;/script&gt;'), '思考内容被转义');
  assert.ok(html.includes('<b>粗体</b>'), '正常 Markdown 仍生效（转义不破坏渲染）');
  assert.ok(!html.includes('[object Object]'), 'XSS 样例也不出现 [object Object]');
  ok('⑯ XSS：正文/思考/标题/URL/引用/未知类型全部转义，无原始标签，正常 Markdown 仍生效');

  // 展示模型本身保留原文（转义在 HTML 边界做一次，避免双重转义）。
  const p = P.projectAppContent([{ type: 'text', text: '<script>x</script>' }]);
  assert.equal(p.text, '<script>x</script>', '展示模型 text 是原文（转义只在 HTML 边界做一次）');
  assert.equal(renderMarkdown(p.text).includes('&lt;script&gt;'), true, '调用方直接用 renderMarkdown 时仍安全');
  ok('⑰ 转义边界：投影保留原文，HTML 边界只转义一次（避免双重转义）');
}

// ===========================================================================
// ⑥ 不改写原始协议块（回放真源 rawBlocks/signature 原样）
// ===========================================================================
{
  const snapshot = JSON.stringify(RAW);
  P.projectAppContent(RAW);
  appHistoryHtml(RAW);
  P.appContentToText(RAW);
  assert.equal(JSON.stringify(RAW), snapshot, '投影/渲染/索引不得修改传入的 rawBlocks（signature 等原样保留）');
  assert.ok(snapshot.includes('PAGE-SIG') && snapshot.includes('THINK-SIG'), '（前置）原始块确含 signature');
  assert.ok(!snapshot.includes('[object Object]'), '（前置）原始数据本身健康');
  ok('⑱ 不改写原始协议块：rawBlocks/signature 保持原样（回放不受影响）');
}

// ===========================================================================
// ⑦ 检索索引：extractSessionText 对数组 content 取到文本（旧实现完全忽略）
// ===========================================================================
{
  const file = path.join(home, 'projection-session.jsonl');
  const lines = [
    JSON.stringify({ role: 'user', content: '用户的问题：深蓝是什么' }),
    JSON.stringify({ role: 'assistant', content: RAW }),
    JSON.stringify({ role: 'assistant', content: '旧的纯文本回答' }),
    JSON.stringify({ role: 'assistant', content: [{ type: 'server_tool_use', id: 'zz', name: 'unknown_tool', input: {}, kind: '' }] }),
  ].join('\n') + '\n';
  fs.writeFileSync(file, lines, 'utf8');
  const text = extractSessionText(file);
  assert.ok(text.includes('用户的问题：深蓝是什么'), 'user 字符串照旧索引');
  assert.ok(text.includes('这是应用模式回答。'), '数组 content 的正文必须索引到（旧实现漏掉）');
  assert.ok(text.includes('先想一想。'), 'thinking 也进索引（用户历史可搜）');
  assert.ok(text.includes('结果一') && text.includes('https://example.com/a'), '搜索来源标题/URL 进索引');
  assert.ok(text.includes('页面 B'), '阅读标题进索引');
  assert.ok(text.includes('旧的纯文本回答'), '旧纯文本 assistant 照旧索引');
  assert.ok(!text.includes('[object Object]'), '索引文本不得出现 [object Object]');
  ok('⑲ extractSessionText：数组 content 的正文/思考/来源都能搜到；纯文本旧消息不回归');

  const emptyFile = path.join(home, 'projection-unknown.jsonl');
  fs.writeFileSync(emptyFile, JSON.stringify({ role: 'assistant', content: [{ type: 'unknown_only' }] }) + '\n', 'utf8');
  const t2 = extractSessionText(emptyFile);
  assert.equal(t2, '', '只有未知块时索引文本为空（不写 [object Object]）');
  ok('⑳ extractSessionText：仅未知块 → 空文本（绝不 [object Object]）');
}

// ===========================================================================
// ⑧ 接线绊线：app.js loadSession 走投影；旧字符串仍走 renderMarkdown；session-index 复用投影
// ===========================================================================
{
  const appSrc = fs.readFileSync(path.join(srcDir, 'web', 'app.js'), 'utf8');
  const utilSrc = fs.readFileSync(path.join(srcDir, 'web', 'util.js'), 'utf8');
  const indexSrc = fs.readFileSync(path.join(srcDir, 'session-index.js'), 'utf8');
  const projectionSrc = fs.readFileSync(path.join(srcDir, 'web', 'app-projection.js'), 'utf8');
  assert.ok(/import \{[^}]*appHistoryHtml[^}]*\} from '\.\/util\.js'/.test(appSrc), 'app.js 必须从 util.js import appHistoryHtml');
  assert.ok(/import \{ projectAppContent \} from '\.\/app-projection\.js'/.test(utilSrc), 'util.js 必须复用 app-projection.js 的投影');
  assert.ok(!/from '\.\/util\.js'/.test(projectionSrc), 'app-projection.js 不得 import util.js（否则把被 tsconfig exclude 的 util 拉进类型检查）');
  assert.ok(
    /typeof m\.content==='string'\?renderMarkdown\(m\.content\):appHistoryHtml\(m\.content\)/.test(appSrc),
    'loadSession：字符串仍走原 renderMarkdown，非字符串走 appHistoryHtml（旧纯文本路径保留）'
  );
  assert.ok(!/aiContent\(el\)\.innerHTML=renderMarkdown\(m\.content\)/.test(appSrc), 'loadSession 不得再对所有 content 直接 renderMarkdown');
  // v0.16.0 A-2：session-index（内核）改为从 src/content-projection.js 取文本，不再 import web 层；
  // content-projection.js 是唯一实现，web/app-projection.js 仅 re-export（接口连续）。
  assert.ok(/import \{ appContentToText \} from '\.\/content-projection\.js'/.test(indexSrc), 'session-index 必须复用共享投影取文本（从内核 content-projection.js）');
  assert.ok(!/from '\.\/web\//.test(indexSrc), 'session-index 不得静态 import web 层（A-2 分层倒置）');
  assert.ok(/appContentToText\(m\.content\)/.test(indexSrc), 'extractSessionText 必须对数组 content 调用 appContentToText');
  // 新前端模块必须进静态白名单（否则浏览器 import 404，整页 app.js 加载失败）。
  const apiSrc = fs.readFileSync(path.join(srcDir, 'web', 'routes', 'api.js'), 'utf8');
  assert.ok(/app-projection\.js/.test(apiSrc), 'routes/api.js 必须把 app-projection.js 加入静态白名单（浏览器可加载）');
  ok('㉑ 接线绊线：loadSession 分支（字符串旧路径 / 数组投影）+ util 复用投影 + 静态白名单 + session-index 复用同一投影');
}

// 清理
try {
  fs.rmSync(home, { recursive: true, force: true });
} catch {}

console.log(`✅ test/app-projection.js：${passed} 项通过（协议块投影/卡片/XSS/不改写原始块/检索索引/接线）`);
process.exit(0);
