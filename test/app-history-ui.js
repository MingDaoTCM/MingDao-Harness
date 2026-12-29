// v0.13.0 U3 应用模式可视化与费用套件（报告1 §8.2 / 报告2 §7.2–7.5 / 报告3 §7.2–7.5）。
//
// 覆盖：
//   ① 历史协议块组件（app-projection → util#appHistoryHtml）：正文合并、thinking 默认折叠+字数、
//      搜索可展开卡（关键词→命中 N→标题/站点/摘要/链接、错误态显式）、阅读卡（标题/URL、不泄露
//      signature）、引用编号+定位互跳、拒答卡、未知块「暂不支持的协议块」、XSS、旧纯文本路径；
//      用零依赖的轻量 HTML 解析器对**真实生成的 HTML** 做 DOM 结构断言（无 jsdom 的仓库环境）；
//   ② 数据去向条（U3-2）：appDestView 四态 + app.js 接线 + HTML 锚点；
//   ③ 模型回落 banner（U3-3）：既有 banner 文案接上「恢复原模型」动作（不新增 SSE 字段）；
//   ④ 用量/费用（U3-4/U3-5）：usageUnknown→「未知」而非 ¥0；运行条文案；costBreakdown 六行
//      （缺价/未知→「未完整计价」，不显示 0）；日上限「只覆盖已记录费用」与未完整计价次数；
//   ⑤ 附件限制提示（U3-6 最小）：应用模式下附件按钮/选择文件时明确不会上传。
//
// 运行：node test/app-history-ui.js（零网络；不启动浏览器）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appHistoryHtml, renderMarkdown } from '../src/web/util.js';
import { projectAppContent } from '../src/web/app-projection.js';
import { appDestView, costBreakdownView, runCostLabel, fmtRunCost, runStripView } from '../src/web/viewmodel.js';
import { buildAppCostBreakdown } from '../src/pricing.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const webDir = path.join(root, 'src', 'web');
const html = fs.readFileSync(path.join(webDir, 'index.html'), 'utf8');
const appSrc = fs.readFileSync(path.join(webDir, 'app.js'), 'utf8');
const utilSrc = fs.readFileSync(path.join(webDir, 'util.js'), 'utf8');

let passed = 0;
/** @param {string} name */
const ok = (name) => {
  passed += 1;
  console.log(`  ✓ app-history-ui[${name}]`);
};

// —— 零依赖轻量 HTML 解析器：只为本套件做 DOM 结构断言（属性 / 子节点 / 文本） ——
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
function decodeEntities(s) {
  return String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
}
/** @param {string} raw @returns {Record<string,string|boolean>} */
function parseAttrs(raw) {
  /** @type {Record<string,string|boolean>} */
  const out = {};
  const re = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let m;
  while ((m = re.exec(raw || ''))) {
    if (!m[1]) continue;
    out[m[1]] = m[2] !== undefined ? decodeEntities(m[2]) : m[3] !== undefined ? decodeEntities(m[3]) : m[4] !== undefined ? decodeEntities(m[4]) : true;
  }
  return out;
}
function parseHtml(src) {
  const root = { tag: '#root', attrs: {}, children: [], text: '' };
  /** @type {any[]} */
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<!DOCTYPE[^>]*>|<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>|[^<]+/g;
  let m;
  while ((m = re.exec(src))) {
    if (m[0].startsWith('<!--') || m[0].startsWith('<!DOCTYPE')) continue;
    if (m[1]) {
      const tag = m[1].toLowerCase();
      for (let i = stack.length - 1; i > 0; i -= 1) {
        if (stack[i].tag === tag) { stack.length = i; break; }
      }
      continue;
    }
    if (m[2]) {
      const tag = m[2].toLowerCase();
      const node = { tag, attrs: parseAttrs(m[3] || ''), children: [], text: '' };
      stack[stack.length - 1].children.push(node);
      if (!(m[4] === '/' || VOID.has(tag))) stack.push(node);
      continue;
    }
    stack[stack.length - 1].text += m[0];
  }
  return root;
}
/** 深度遍历收集节点。 */
function findAll(node, pred, out = []) {
  for (const c of node.children || []) {
    if (pred(c)) out.push(c);
    findAll(c, pred, out);
  }
  return out;
}
function textOf(node) {
  return decodeEntities(String(node.text || '') + (node.children || []).map(textOf).join(''));
}
function byClass(rootNode, cls) {
  return findAll(rootNode, (n) => String(n.attrs.class || '').split(/\s+/).includes(cls));
}

// 典型 rawBlocks（与真实落盘一致：thinking + 搜索 use/result + 阅读 use/result + text + citation + refusal + 未知块）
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
  { type: 'refusal', message: '安全策略拒答（历史回显）' },
  { type: 'future_block_9000', payload: { x: 1 } },
];

// ===========================================================================
// ① 历史协议块组件：DOM 结构（真实 appHistoryHtml 输出）
// ===========================================================================
{
  const out = appHistoryHtml(RAW);
  assert.ok(!out.includes('[object Object]'), '历史协议块绝不出现 [object Object]');
  assert.ok(!out.includes('THINK-SIG') && !out.includes('PAGE-SIG'), 'signature 不得出现在历史 HTML 里（不暴露给用户）');
  const tree = parseHtml(out);
  // —— 思考过程：默认折叠（无 open），显示字数
  assert.equal(byClass(tree, 'reasoning').length, 1, '必须渲染一个思考过程 <details class="reasoning">');
  const think = byClass(tree, 'reasoning')[0];
  assert.ok(!('open' in think.attrs), '思考过程必须默认折叠（无 open 属性）');
  const thinkText = textOf(think);
  assert.ok(thinkText.includes('思考过程') && thinkText.includes('先想一想。'), '思考块含标题与内容');
  assert.ok(new RegExp('先想一想。'.length + ' 字').test(thinkText), '思考块必须显示字数（协议无耗时字段，诚实显示字数）');
  assert.ok(byClass(think, 'body').length === 1, '思考内容在 .body 内');
  // —— 搜索卡：可展开 details，summary 为「搜索：关键词 → 命中 N 条」
  const search = byClass(tree, 'app-search');
  assert.equal(search.length, 1, '必须渲染一个搜索卡');
  assert.equal(search[0].tag, 'details', '搜索卡必须是可展开的 <details>');
  assert.ok(!('open' in search[0].attrs), '搜索卡默认折叠（summary 已给关键词与命中数）');
  const sText = textOf(search[0]);
  assert.ok(sText.includes('搜索：深蓝、DeepSeek'), '搜索卡 summary 展示关键词');
  assert.ok(sText.includes('→ 命中 1 条'), '搜索卡 summary 展示「→ 命中 N 条」');
  const results = byClass(search[0], 'app-result');
  assert.equal(results.length, 1, '搜索结果列表 1 条');
  assert.equal(results[0].tag, 'li', '搜索结果是 <li>');
  assert.ok(String(results[0].attrs.id || '').includes('s0r0'), '结果卡有可定位 id');
  assert.ok(byClass(search[0], 'app-results').length === 1 && byClass(search[0], 'app-results')[0].tag === 'ol', '结果放在 <ol class="app-results">（有序）');
  const a = findAll(results[0], (n) => n.tag === 'a' && /结果一/.test(textOf(n)))[0];
  assert.ok(a, '搜索结果标题必须是可点链接');
  assert.equal(a.attrs.href, 'https://example.com/a', '结果链接指向 URL');
  assert.equal(a.attrs.target, '_blank', '外链新窗口打开');
  assert.ok(String(a.attrs.rel || '').includes('noopener'), '外链必须 rel=noopener');
  assert.ok(textOf(search[0]).includes('example'), '结果含站点名');
  assert.ok(textOf(search[0]).includes('片段一'), '结果含摘要');
  assert.ok(textOf(search[0]).includes('https://example.com/a'), '结果含 URL 文本');
  // —— 阅读卡：已阅读页面，含标题/URL，不含 signature
  const fetchCard = byClass(tree, 'app-fetch')[0];
  assert.ok(fetchCard, '必须渲染已阅读页面卡');
  assert.ok(textOf(fetchCard).includes('已阅读页面'), '阅读卡标题「已阅读页面」');
  assert.ok(textOf(fetchCard).includes('页面 B') && textOf(fetchCard).includes('https://example.com/b'), '阅读卡展示标题与 URL');
  assert.ok(!textOf(fetchCard).includes('PAGE-SIG'), '阅读卡不暴露 signature');
  // —— 引用：编号参考列表 + 定位互跳
  const cites = byClass(tree, 'app-cites')[0];
  assert.ok(cites && cites.tag === 'section', '必须有参考来源 <section class="app-cites">');
  assert.ok(textOf(cites).includes('参考：1 条'), '参考列表标题显示条数');
  const citeItems = findAll(cites, (n) => n.tag === 'li');
  assert.equal(citeItems.length, 1, '参考列表为编号 <ol><li>（1 条）');
  assert.ok(String(citeItems[0].attrs.id || '').includes('cite-1'), '引用项有编号 id（cite-1）');
  const jump = byClass(cites, 'app-cite-jump')[0];
  assert.ok(jump, '引用项必须有「↩ 定位来源」');
  assert.equal(jump.attrs['data-jump'], results[0].attrs.id, '定位目标 = 对应搜索结果的 id');
  assert.equal(jump.attrs.href, '#' + results[0].attrs.id, '无 JS 时 href 也能定位（渐进增强）');
  const back = byClass(results[0], 'app-cite-back')[0];
  assert.ok(back, '结果卡必须有回跳引用编号');
  assert.equal(back.attrs['data-cite'], citeItems[0].attrs.id, '回跳目标 = 引用项 id');
  // —— 正文：合并 text 走 renderMarkdown
  assert.ok(byClass(tree, 'content').length === 0 && /<p>这是应用模式回答。<\/p>/.test(out), '正文 text 块走既有 renderMarkdown');
  assert.ok(out.indexOf('思考过程') < out.indexOf('app-search') && out.indexOf('app-search') < out.indexOf('app-fetch') && out.indexOf('这是应用模式回答') < out.indexOf('app-cites'), '历史顺序：思考 → 搜索 → 阅读 → 正文 → 参考（先证据后回答）');
  // —— 拒答 / 未知块
  assert.ok(byClass(tree, 'app-refusal').length === 1 && textOf(byClass(tree, 'app-refusal')[0]).includes('安全策略拒答'), '拒答块用固定撤回卡展示');
  assert.ok(out.includes('暂不支持的协议块（future_block_9000）'), '未知块降级为「暂不支持的协议块」并点名类型');
  assert.ok(!out.includes('future_block_9000') === false, '（前置）未知类型出现在降级文案里');
  ok('① 历史组件 DOM：thinking 折叠+字数、搜索 details+命中数+四字段、阅读卡（无 signature）、引用编号+互跳、正文/拒答/未知块');
}

// ===========================================================================
// ② 搜索/阅读错误态 + 0 结果 + 旧纯文本 + ID 唯一 + XSS
// ===========================================================================
{
  // 搜索错误：显式失败（不是「0 条」静默）
  const errHtml = appHistoryHtml([
    { type: 'server_tool_use', id: 'e1', name: 'deepseek_web_search', input: { action: 'search', queries: ['限流测试'] } },
    { type: 'web_search_tool_result', tool_use_id: 'e1', content: [{ type: 'web_search_tool_result_error', error_code: 'rate_limited' }] },
    { type: 'web_fetch_tool_result', tool_use_id: 'e2', content: { type: 'web_fetch_tool_result_error', error_code: 'not_found' } },
  ]);
  const errTree = parseHtml(errHtml);
  assert.ok(byClass(errTree, 'app-card-err').length === 2, '搜索/阅读失败都用错误卡（app-card-err）');
  assert.ok(errHtml.includes('搜索失败') && errHtml.includes('rate_limited') && errHtml.includes('限流测试'), '搜索失败显式展示关键词与错误码');
  assert.ok(errHtml.includes('阅读失败') && errHtml.includes('not_found'), '阅读失败显式展示错误码');
  assert.ok(!/命中 0 条/.test(errHtml.replace(/阅读失败/g, '')), '搜索错误态不得显示成「命中 0 条」静默');

  // 真正 0 条：如实显示
  const zero = appHistoryHtml([{ type: 'web_search_tool_result', tool_use_id: 'z1', content: [] }]);
  assert.ok(zero.includes('→ 命中 0 条') && zero.includes('没有命中结果'), '0 条结果如实显示「命中 0 条」+ 空态说明');

  // 旧纯文本：保持 renderMarkdown 路径，不产生协议卡
  const plain = appHistoryHtml('旧纯文本 **粗体**\n\n第二段');
  assert.ok(plain.includes('<b>粗体</b>') && plain.includes('<p>旧纯文本'), '旧纯文本仍走 renderMarkdown');
  assert.ok(!plain.includes('app-card'), '纯文本不产生协议卡');
  assert.equal(renderMarkdown('旧纯文本 **粗体**\n\n第二段'), plain, '字符串 content 等价于旧 renderMarkdown 路径');
  assert.equal(appHistoryHtml([]), '', '空数组 → 空 HTML（不出现 [object Object]）');

  // ID 唯一（同一历史里多条消息重复渲染不能撞 id）
  const a1 = appHistoryHtml(RAW);
  const a2 = appHistoryHtml(RAW);
  const id1 = (a1.match(/id="(apph-\d+-s0r0)"/) || [])[1] || '';
  const id2 = (a2.match(/id="(apph-\d+-s0r0)"/) || [])[1] || '';
  assert.ok(id1 && id2 && id1 !== id2, '两次渲染的定位 id 必须唯一（不跨消息撞 id）');

  // XSS：正文 / 思考 / 标题 / URL / 引用 / 未知块全部转义；危险协议不变成 href
  const nasty = [
    { type: 'thinking', thinking: '思考<script>alert("think")</script>' },
    { type: 'web_search_tool_result', tool_use_id: 'x', content: [{ type: 'web_search_result', title: '<img src=x onerror=alert(1)>', url: 'javascript:alert(1)', snippet: '</div><script>alert(2)</script>', site_name: '<b>site</b>' }] },
    { type: 'text', text: '正文 <script>alert(3)</script> **粗体**' },
    { type: 'citation', url: 'https://e.invalid/?q="><script>alert(4)</script>', title: '<b onclick=alert(5)>引用</b>' },
    { type: '<svg onload=alert(6)>', payload: 1 },
  ];
  const x = appHistoryHtml(nasty);
  assert.ok(!/<script/i.test(x), 'HTML 中不得出现可执行 <script>（全字段转义）');
  assert.ok(!/<img\b/i.test(x), '不得出现注入的 <img>');
  assert.ok(!/<svg\b/i.test(x), '不得出现注入的 <svg>');
  assert.ok(!/href="javascript:/i.test(x), 'javascript: 链接必须退化为纯文本（不生成 href）');
  assert.ok(x.includes('&lt;script&gt;alert(3)&lt;/script&gt;') && x.includes('&lt;img src=x onerror=alert(1)&gt;'), '正文/搜索标题必须转义为实体');
  assert.ok(x.includes('&lt;b onclick=alert(5)&gt;引用&lt;/b&gt;'), '引用标题转义');
  assert.ok(x.includes('&lt;svg onload=alert(6)&gt;'), '未知块类型转义');
  assert.ok(x.includes('&lt;script&gt;alert(&quot;think&quot;)&lt;/script&gt;'), '思考内容转义');
  assert.ok(x.includes('<b>粗体</b>'), '正常 Markdown 仍生效（转义不破坏渲染）');
  assert.ok(!x.includes('[object Object]'), 'XSS 样例也不出现 [object Object]');
  ok('② 错误态显式（不是 0 条静默）/ 真实 0 条 / 旧纯文本等价 renderMarkdown / ID 唯一 / XSS 全字段转义 + 危险链接退化');
}

// ===========================================================================
// ③ 投影标签与 app.js 接线：loadSession / 定位点击 / 恢复原模型 / 费用渲染
// ===========================================================================
{
  const pUnknown = projectAppContent([{ type: 'future_block_9000' }]);
  assert.match(pUnknown.unknown[0].label, /暂不支持的协议块/, 'app-projection 的未知块 label 统一为「暂不支持的协议块」');
  assert.match(pUnknown.unknown[0].label, /future_block_9000/, '未知块 label 点名类型');
  assert.match(projectAppContent([{ type: 'redacted_thinking', data: 'x' }]).unknown[0].label, /加密的思考块/, 'redacted_thinking 保留专门可读说明');
  // loadSession：字符串旧路径 / 数组走 appHistoryHtml（既有接线绊线）
  assert.ok(/typeof m\.content==='string'\?renderMarkdown\(m\.content\):appHistoryHtml\(m\.content\)/.test(appSrc), 'loadSession 必须保留旧纯文本路径 + 数组走 appHistoryHtml');
  // 引用定位：点击委托（展开 details + 滚到目标 + 高亮），支持前进与回跳
  assert.ok(/chatEl\.addEventListener\('click',\(e\)=>\{[\s\S]{0,400}closest\('\.app-cite-jump, \.app-cite-back'\)/.test(appSrc), 'app.js 必须委托 .app-cite-jump / .app-cite-back 点击（引用↔来源互跳）');
  assert.ok(/while\(d&&d\.tagName!=='DETAILS'\) d=d\.parentElement;[\s\S]{0,200}if\(d\) d\.open=true;/.test(appSrc), '定位时自动展开目标所在 <details>（折叠的搜索卡也能跳到）');
  assert.ok(/tgt\.classList\.add\('app-flash'\)/.test(appSrc), '定位目标必须短暂高亮（app-flash）');
  // 模型回落 banner：既有文案 → 恢复原模型动作（不新造 banner / 不改 SSE 协议）
  assert.ok(/已从\\s\+\(\[\^\\s；;\]\+\)\\s\+切换/.test(appSrc), 'app.js 必须从既有回落 banner 文案取原模型（不新增协议字段）');
  assert.ok(/act\.textContent='恢复原模型 '\+restoreModel/.test(appSrc), '回落 banner 必须有「恢复原模型」按钮');
  assert.ok(/setModelEverywhere\(restoreModel\)/.test(appSrc), '恢复动作必须走既有 setModelEverywhere（写回模型设置）');
  assert.ok(/\.banner-act\{/.test(html), 'banner 动作按钮必须有令牌样式 .banner-act');
  // 应用模式：数据去向条接线（四态纯视图在 ui-narrow 套件已测；这里钉 DOM/源码接线）
  const barTag = html.match(/<div id="appDestBar"[^>]*>/);
  assert.ok(barTag && /role="note"/.test(barTag[0]) && /aria-label="应用模式数据去向"/.test(barTag[0]), '输入区必须有 #appDestBar（role=note，可访问名）');
  assert.ok(/function renderAppDestBar\(\)\{[\s\S]{0,900}appDestView\(\{/.test(appSrc), 'renderAppDestBar 必须复用 appDestView 纯函数（四态唯一真源）');
  assert.ok(/b\.setAttribute\('aria-describedby','appDestBar'\)/.test(appSrc), '#appSearchBtn 必须 aria-describedby 指向数据去向条（读屏能听原因）');
  assert.ok(/const g=appModeGateCache\|\|\{\};[\s\S]{0,400}enabled:g\.enabled===true/.test(appSrc), '数据去向条必须读 /api/state 缓存的 appModeGate.enabled');
  assert.ok(/applyAppModeUI\(j\.appMode, j\.appModeGate\)/.test(appSrc), '/api/state 的 appMode + appModeGate 必须传入 applyAppModeUI');
  assert.ok((appSrc.match(/renderAppDestBar\(\);/g) || []).length >= 2, 'applyAppModeUI 的开/关两个分支都必须刷新数据去向条（点击也走 applyAppModeUI）');
  assert.ok(/b\.disabled=!cfgOn;/.test(appSrc), '配置硬关时本轮开关必须 disabled（b.disabled=!cfgOn）');
  assert.ok(/if\(!cfgOn\)\{[\s\S]{0,900}applyAttachModeHint\(false\);\n    renderAppDestBar\(\);\n    return;/.test(appSrc), '硬关分支必须先刷新数据去向条（含禁用原因）再返回');
  // 附件提示（v0.13.2 M-08 / v0.14.0 M-11）：文本附件随本轮消息发送；图片经 Files API 上传
  //（默认保留 1 小时、对话结束后自动删除），不再声称「图片不支持」。
  assert.ok(/function applyAttachModeHint\(on\)\{[\s\S]{0,700}应用模式：图片经 Files API 上传，默认 1 小时过期，对话结束后自动删除/.test(appSrc), '应用模式开时附件按钮 title/aria-label 必须写明图片经 Files 上传/1 小时过期/自动删除');
  assert.ok(/应用模式：图片经 Files API 上传（默认保留 1 小时，对话结束后自动删除）/.test(appSrc), '选择文件时必须给出图片经 Files 上传的生命周期提示');
  assert.ok(/\$\('#fileInput'\)\.addEventListener\('change',\(\)=>\{[\s\S]{0,200}appSearchBtn/.test(appSrc), '附件限制提示必须挂在 #fileInput change 上');

  // 行为化：用最小假 DOM 跑真实 renderBanner 切片——回落 banner 带「恢复原模型」按钮，
  // 点击走既有 setModelEverywhere；普通 banner 不多出按钮（不新造 banner 通道）。
  {
    const rbStart = appSrc.indexOf('function renderBanner(ev){');
    const rbEnd = appSrc.indexOf('// 工具卡/横幅/代码块统一插到', rbStart);
    assert.ok(rbStart >= 0 && rbEnd > rbStart, '（前置）应能切出 renderBanner 源码');
    const rbSrc = appSrc.slice(rbStart, rbEnd);
    const mkEl = (tag) => ({ tagName: String(tag).toUpperCase(), className: '', textContent: '', children: [], attrs: {}, appendChild(c) { this.children.push(c); return c; }, setAttribute(k, v) { this.attrs[k] = v; }, classList: { add() {}, remove() {}, toggle() {} } });
    const created = [];
    const doc = { createElement: (tag) => { const e = mkEl(tag); created.push(e); return e; } };
    const slot = { children: [], innerHTML: '', appendChild(n) { this.children.push(n); return n; } };
    let restored = null;
    let chatTouches = 0;
    const api = new Function('$', 'isFoldableError', 'renderErrCard', 'insertBeforeActiveMsg', 'scrollBottom', 'document', 'setModelEverywhere', rbSrc + '\nreturn { renderBanner, clearBanners };')(
      (sel) => (sel === '#bannerSlot' ? slot : null),
      () => false,
      () => {},
      () => { chatTouches += 1; },
      () => {},
      doc,
      async (m) => { restored = m; }
    );
    api.renderBanner({ text: '普通横幅' });
    assert.equal(slot.children.length, 1, '普通 banner 仍走既有 #bannerSlot');
    assert.ok(!created.some((e) => e.tagName === 'BUTTON'), '普通 banner 不得多出按钮（不乱加动作）');
    slot.children.length = 0; created.length = 0;
    api.renderBanner({ text: '应用模式仅支持 deepseek-flash（服务端工具要求），本轮已从 deepseek-v4-pro 切换；如需该模型请关闭应用模式。' });
    const banner = slot.children[0];
    assert.ok(banner && banner.className === 'banner', '回落 banner 仍是既有 .banner（不新造通道）');
    const act = created.find((e) => e.tagName === 'BUTTON');
    assert.ok(act, '回落 banner 必须带「恢复原模型」按钮');
    assert.equal(act.textContent, '恢复原模型 deepseek-v4-pro', '按钮点名被替换的原模型');
    await act.onclick();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(restored, 'deepseek-v4-pro', '点「恢复原模型」必须走既有 setModelEverywhere(原模型)');
    assert.equal(chatTouches, 0, 'banner 一律走 #bannerSlot，不往 #chat 插节点');
  }
  ok('③ 投影标签 / loadSession 旧路径 / 引用定位委托 / 回落 banner 恢复动作 / 数据去向条接线 / 附件限制提示');
}

// ===========================================================================
// ④ 用量未知 → 「未知」而非 ¥0；运行条文案；costBreakdown 六行
// ===========================================================================
{
  // fmtRunCost / runCostLabel（U3-4）
  assert.equal(fmtRunCost('未知'), '未知', 'fmtRunCost(未知) 保留「未知」');
  assert.equal(fmtRunCost('部分费用未知'), '部分费用未知', 'fmtRunCost(部分费用未知) 保留');
  assert.equal(fmtRunCost('≈¥0.0132（高峰）'), '≈¥0.0132', '已知金额照旧只取 ≈¥ 部分');
  assert.equal(fmtRunCost(''), '', '空 → 空串（runStripView 回落 —）');
  assert.equal(runStripView({ cost: '未知' }, true).cost, '未知', '运行条 usageUnknown → 显示「未知」而不是 —/¥0');
  assert.equal(runStripView({ cost: '部分费用未知' }, true).cost, '部分费用未知', '部分未知 → 运行条显示「部分费用未知」');
  assert.equal(runCostLabel('≈¥0.0132'), '本轮已确认费用', '已确认金额 → 标签「本轮已确认费用」');
  assert.equal(runCostLabel('未知'), '本轮费用', '未知时标签保持「本轮费用」（值显示 未知）');
  assert.equal(runCostLabel(''), '本轮费用', '无数据显示「本轮费用」');

  // 六行明细：完整 breakdown
  const complete = buildAppCostBreakdown({
    model: 'deepseek-flash',
    date: new Date('2026-01-01T12:00:00+08:00'),
    usage: { input_tokens: 1000, output_tokens: 500, server_tool_use: { web_search_requests: 0, web_fetch_requests: 0 } },
    filePages: 0,
    asrSeconds: 0,
    ttsBilledChars: 0,
  });
  assert.equal(complete.complete, true, '（前置）完整 breakdown');
  const cv = costBreakdownView(complete);
  assert.ok(cv, 'costBreakdownView 必须返回视图');
  assert.deepEqual(cv.rows.map((r) => r.label), ['Token', '搜索', '抓取', '文件', 'ASR', 'TTS'], '费用明细必须固定六行：Token / 搜索 / 抓取 / 文件 / ASR / TTS');
  assert.equal(cv.rows.length, 6, '恰好六行');
  assert.ok(cv.rows.every((r) => !r.unknown), '完整计价时六行都不是未知');
  assert.ok(cv.rows.every((r) => /^¥\d+\.\d{4}$/.test(r.value)), '完整时每行都是 ¥x.xxxx（已知 0 才显示 ¥0.0000）');
  assert.equal(cv.total, '¥' + Number(complete.total).toFixed(4), '合计 = breakdown.total');
  assert.equal(cv.complete, true, 'complete=true');
  assert.ok(/已按价目表完整计价/.test(cv.note), '完整时说明已按价目表计价');

  // 缺价 → 未完整计价（不显示 0）
  const unpriced = buildAppCostBreakdown({
    model: 'deepseek-flash',
    usage: { input_tokens: 1000, output_tokens: 500, server_tool_use: { web_search_requests: 2 } },
    prices: { webSearchPer1k: null },
  });
  assert.equal(unpriced.complete, false, '（前置）缺价 breakdown.complete=false');
  const uv = costBreakdownView(unpriced);
  assert.equal(uv.rows.find((r) => r.key === 'webSearch').value, '未完整计价', '缺价行必须显示「未完整计价」而不是 ¥0');
  assert.equal(uv.rows.find((r) => r.key === 'webSearch').unknown, true, '缺价行 unknown=true');
  assert.equal(uv.total, '未完整计价', '不完整时合计显示「未完整计价」');
  assert.equal(uv.complete, false, 'complete=false');
  assert.match(uv.note, /未完整计价/); assert.match(uv.note, /搜索/);
  assert.ok(uv.rows.filter((r) => !r.unknown).length === 5, '其余已知行仍显示金额（不连坐）');

  // 缺 usage → 未知：token/搜索/抓取 未完整计价；已知 0 的 file/asr/tts 仍 ¥0.0000
  const unknown = buildAppCostBreakdown({ model: 'deepseek-flash' });
  assert.equal(unknown.usageUnknown, true, '（前置）缺 usage → usageUnknown=true');
  const xv = costBreakdownView(unknown);
  assert.equal(xv.unknown, true, 'costBreakdownView.unknown=true');
  assert.equal(xv.partial, true, '部分行已知 → partial=true');
  for (const key of ['tokens', 'webSearch', 'webFetch']) {
    assert.equal(xv.rows.find((r) => r.key === key).value, '未完整计价', `缺 usage 时 ${key} 行必须「未完整计价」`);
  }
  assert.equal(xv.rows.find((r) => r.key === 'filePages').value, '¥0.0000', '已知未使用的文件行才是 ¥0.0000');
  assert.match(xv.note, /上游未返回 usage/);
  assert.equal(costBreakdownView(null), null, '无 breakdown → null（UI 显示暂无明细，不编造 0）');

  // app.js 接线：done.costBreakdown → 状态；缺 usage → 未知；运行条/右栏标签动态；明细渲染
  assert.ok(/if\(ev\.costBreakdown&&typeof ev\.costBreakdown==='object'\)\{[\s\S]{0,900}runState\.costBreakdown=cb;[\s\S]{0,300}runState\.usageUnknown=!complete;[\s\S]{0,400}部分费用未知/.test(appSrc), 'done 帧必须把 costBreakdown 写进 runState，并区分「部分费用未知 / 未知」');
  assert.ok(/runState\.cost=usageKnown\?String\(ev\.cost\|\|''\):'未知';/.test(appSrc), 'usage 事件：缺 usage → 费用「未知」（不是 ≈¥0）');
  assert.ok(/runState\.cost='未知';/.test(appSrc), 'done 的兜底也必须能置「未知」');
  assert.ok(/用量未知（上游未返回 usage）/.test(appSrc), 'usage 行必须显式写「用量未知（上游未返回 usage）」而不是 0 tokens');
  assert.ok(/function renderCostDetail\(\)\{[\s\S]{0,500}costBreakdownView\(runState\.costBreakdown\|\|null\)/.test(appSrc), 'renderCostDetail 必须消费 costBreakdownView');
  assert.ok(/renderRunPanel\(\);[\s\S]{0,120}renderCostDetail\(\)|renderCostDetail\(\);/.test(appSrc), 'renderRunPanel 必须刷新费用明细');
  assert.ok(/set\('#rsCostLabel', runCostLabel\(runState\.cost\)\)/.test(appSrc), '运行条费用标签必须由 runCostLabel 动态给出（本轮已确认费用）');
  assert.ok(/set\('#rpCostLabel', runCostLabel\(runState\.cost\)\)/.test(appSrc), '右栏费用标签必须由 runCostLabel 动态给出');
  for (const id of ['costDetail', 'costLines', 'costNote', 'costDetailTotal', 'rsCostLabel', 'rpCostLabel', 'dashCostNote']) {
    assert.ok(new RegExp('id="' + id + '"').test(html), `index.html 必须有 #${id}`);
  }
  // 日上限说明：只覆盖已记录费用 + 今日未完整计价次数
  assert.ok(/日上限只覆盖已记录费用：未完整计价或用量未知的调用不计入/.test(appSrc), '仪表盘必须写明日上限只覆盖已记录费用');
  assert.ok(/todayIncompleteCostCount/.test(appSrc), '仪表盘必须展示今日未完整计价次数（未知次数）');
  assert.ok(/未完整计价 '\+bd\.todayIncompleteCostCount\+' 次/.test(appSrc), '费用徽标有未完整计价时也要显式提示次数');
  ok('④ 用量未知→「未知」/部分费用未知；六行明细（缺价/未知→未完整计价，不显示 0）；日上限只覆盖已记录费用 + 未知次数');
}

console.log(`✅ test/app-history-ui.js：${passed} 组通过（历史协议组件 text/thinking/search/fetch/citation/refusal/未知/XSS、数据去向条、回落恢复、费用未知+六行明细、附件限制）`);
process.exit(0);
