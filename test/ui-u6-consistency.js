// v0.13.2 U6：设置/能力矩阵/术语收口的回归套件（报告1 §6.3 / §8.3）。
//
// 覆盖（零网络、不启动浏览器）：
//   ① Markdown 两套解析器行为合并：有序列表 <ol>（预览此前总输出 <ul>）、表格（此前只有预览支持）、
//      行内规则/链接/XSS 同一实现（markdown-core.js），两套解析器对同一文档输出一致；
//   ② 设置 11 组 → 6 组：6 个导航按钮 / 6 个 data-group / data-sections 覆盖全部 11 个既有面板（零丢失）；
//      真实 showCfgPanel 切片 + 假 DOM：旧面板名深链仍定位到所属组（capability → 外观与能力）；全部控件 id 仍在；
//   ③ 四态能力矩阵：CAPABILITY_VERIFY_ROWS 与 CAPABILITY_ROWS 一一对应；代码支持/本地测试/线上已验证/
//      真机已验证四态照实（线上只认 LIVE-ACCEPTANCE-0.13.2 实跑 4 项；真机全部未验证）；
//      verifyCell / verifyRowSearchText / 真实 renderCapabilityVerification 假 DOM 渲染。
//
// 运行：node test/ui-u6-consistency.js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderMarkdown } from '../src/web/util.js';
import { markdownMini, escHtml } from '../src/web/preview.js';
import * as MD from '../src/web/markdown-core.js';
import * as C from '../src/web/capability-matrix.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const appSrc = fs.readFileSync(path.join(root, 'src', 'web', 'app.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'src', 'web', 'index.html'), 'utf8');
const utilSrc = fs.readFileSync(path.join(root, 'src', 'web', 'util.js'), 'utf8');
const previewSrc = fs.readFileSync(path.join(root, 'src', 'web', 'preview.js'), 'utf8');
const apiRouteSrc = fs.readFileSync(path.join(root, 'src', 'web', 'routes', 'api.js'), 'utf8');

let passed = 0;
/** @param {string} name */
const ok = (name) => {
  passed += 1;
  console.log(`  ✓ ui-u6[${name}]`);
};
/** @param {string} src @param {string} from @param {string} to @param {string} label */
function between(src, from, to, label) {
  const a = src.indexOf(from);
  assert.ok(a >= 0, `（前置）应能定位源码起点：${label || from}`);
  const b = src.indexOf(to, a + from.length);
  assert.ok(b > a, `（前置）应能定位源码终点：${label || to}`);
  return src.slice(a, b);
}

// ===========================================================================
// ① Markdown：共享规则（markdown-core.js）+ 两套解析器行为合并
// ===========================================================================
{
  for (const fn of ['escapeHtml', 'safeHref', 'inlineMarkdown', 'tableCells', 'isTableSep', 'isTableStart', 'markdownTableHtml']) {
    assert.equal(typeof /** @type {any} */ (MD)[fn], 'function', `markdown-core 必须导出 ${fn}（共享唯一实现）`);
  }
  assert.ok(utilSrc.includes("from './markdown-core.js'"), 'util.js（聊天正文）必须 import 共享 Markdown 规则');
  assert.ok(previewSrc.includes("from './markdown-core.js'"), 'preview.js（预览）必须 import 共享 Markdown 规则');
  assert.ok(!/function safeHref\(/.test(previewSrc), 'preview.js 不得再保留自己的 safeHref（重复实现）');
  assert.ok(!/function tableCells\(/.test(previewSrc), 'preview.js 不得再保留自己的 tableCells（重复实现）');
  assert.equal(MD.safeHref('https://example.com/a?x=1'), true, 'safeHref：https 放行');
  assert.equal(MD.safeHref('http://example.com'), true, 'safeHref：http 放行');
  assert.equal(MD.safeHref('javascript:alert(1)'), false, 'safeHref：javascript: 不放行');
  assert.equal(MD.safeHref('data:text/html,x'), false, 'safeHref：data: 不放行');

  // 有序列表：两套解析器都必须是 <ol>（审计指出预览此前总输出 <ul>）
  const ol = '1. 第一步\n2. 第二步';
  assert.ok(renderMarkdown(ol).includes('<ol><li>第一步</li><li>第二步</li></ol>'), '聊天正文：有序列表渲染为 <ol>');
  assert.ok(markdownMini(ol).html.includes('<ol><li>第一步</li><li>第二步</li></ol>'), '预览：有序列表渲染为 <ol>（不再是 <ul>）');
  assert.equal(markdownMini(ol).html.includes('<ul>'), false, '预览：有序列表不得输出 <ul>');
  const ul = '- 甲\n- 乙';
  assert.ok(renderMarkdown(ul).includes('<ul><li>甲</li><li>乙</li></ul>'), '聊天正文：无序列表 <ul>');
  assert.ok(markdownMini(ul).html.includes('<ul><li>甲</li><li>乙</li></ul>'), '预览：无序列表 <ul>');
  ok('① 有序/无序列表：两套解析器都按 list.type 输出 <ol>/<ul>');
}
{
  // 混合列表：无序 → 有序（不空行）→ 两套都应拆成两个列表（此前预览把有序项塞进 <ul>）
  const mixed = '- 甲\n1. 一\n2. 二';
  assert.ok(renderMarkdown(mixed).includes('<ul><li>甲</li></ul><ol><li>一</li><li>二</li></ol>'), '聊天正文：混合列表拆成 ul + ol');
  const pm = markdownMini(mixed).html;
  assert.ok(pm.includes('<ul><li>甲</li></ul>') && pm.includes('<ol><li>一</li><li>二</li></ol>'), '预览：混合列表拆成 ul + ol');
  ok('② 混合列表：ul↔ol 切换时先 flushList（不把有序项塞进 <ul>）');
}
{
  // 表格：审计指出只有预览支持；现在聊天正文也支持，且走同一 markdownTableHtml。
  const table = '| 名字 | 值 |\n| --- | --- |\n| a | **2** |';
  const want = MD.markdownTableHtml(['名字', '值'], [['a', '<b>2</b>']]);
  const chat = renderMarkdown(table);
  const pv = markdownMini(table).html;
  assert.ok(chat.includes('<div class="md-table-wrap"><table class="md-table">'), '聊天正文：表格渲染为 .md-table（此前不支持）');
  assert.ok(chat.includes('<th>名字</th><th>值</th>'), '聊天正文：表头 <th>');
  assert.ok(chat.includes('<td>a</td>'), '聊天正文：单元格 <td>');
  assert.ok(chat.includes('<b>2</b>'), '聊天正文：单元格内 **粗体** 正常渲染');
  assert.equal(chat.includes(want), true, '聊天正文：表格 HTML 走共享 markdownTableHtml（单一实现）');
  assert.equal(pv.includes(want), true, '预览：表格 HTML 走同一 markdownTableHtml');
  assert.ok(MD.isTableStart(['| a | b |', '| --- | --- |', '| 1 | 2 |'], 0), 'isTableStart：表头+分隔行 → true');
  assert.equal(MD.isTableStart(['| a | b |', '不是分隔行'], 0), false, 'isTableStart：下一行不是分隔行 → false');
  assert.equal(MD.isTableStart(['普通文本'], 0), false, 'isTableStart：无 | → false');
  assert.deepEqual(MD.tableCells('| a | b |'), ['a', 'b'], 'tableCells：切分 + 去首尾 |');
  assert.equal(MD.isTableSep('| --- | :---: |'), true, 'isTableSep：--- / :---: 都算分隔行');
  assert.equal(MD.isTableSep('| a | b |'), false, 'isTableSep：普通单元格不是分隔行');
  ok('③ 表格：聊天正文与预览共用 isTableStart / tableCells / markdownTableHtml');
}
{
  // 两套解析器对同一份（无代码块）Markdown 的输出现已完全一致——规则真正合并，而不是各写一份。
  const doc = [
    '# 标题',
    '',
    '段落 **粗体** *斜体* `code` [链接](https://example.com/a?x=1&y=2)',
    '',
    '1. 一',
    '2. 二',
    '',
    '- 甲',
    '- 乙',
    '',
    '| A | B |',
    '| --- | --- |',
    '| 1 | 2 |',
    '',
    '> 引用',
    '',
    '___',
  ].join('\n');
  const a = renderMarkdown(doc);
  const b = markdownMini(doc).html;
  assert.equal(a, b, '同一 Markdown 在两套解析器输出逐字一致（行内/列表/表格/引用/分割线规则已共享）');
  assert.ok(a.includes('<ol><li>一</li><li>二</li></ol>') && a.includes('<ul><li>甲</li><li>乙</li></ul>'), '合并后的文档含正确 ol/ul');
  assert.ok(a.includes('<table class="md-table">'), '合并后的文档含表格');
  assert.ok(a.includes('<hr>'), '___ 也渲染为分割线（规则统一）');
  ok('④ 同一 Markdown → 两套解析器逐字一致（共享规则，不再漂移）');
}
{
  // XSS：表格单元格、链接、行内仍全部转义；危险协议不造锚点（两套一致）。
  const evil = '| <img src=x onerror=alert(1)> | [x](javascript:alert(1)) |\n| --- | --- |\n| </td><script>1</script> | ok |';
  for (const [name, out] of [['chat', renderMarkdown(evil)], ['preview', markdownMini(evil).html]]) {
    assert.ok(out.includes('&lt;img src=x onerror=alert(1)&gt;'), `${name}：表格内原始标签必须转义`);
    assert.equal(out.includes('<img'), false, `${name}：不得出现可执行 <img>`);
    assert.equal(/href="javascript:/i.test(out), false, `${name}：javascript: 不得成为 href`);
    assert.ok(out.includes('&lt;/td&gt;&lt;script&gt;1&lt;/script&gt;'), `${name}：</td><script> 必须转义`);
  }
  assert.equal(escHtml('<b>"x"</b>'), '&lt;b&gt;&quot;x&quot;&lt;/b&gt;', 'escHtml 仍是共享转义口径');
  ok('⑤ 表格/链接 XSS：两套解析器都转义，javascript: 不造锚点');
}
{
  // 源码锚点：util 不再内联旧 inline 正则；两套都使用共享函数（防回退成两份实现）。
  assert.ok(/const inline = \(l\) => inlineMarkdown\(esc\(l\)\);/.test(utilSrc), 'util.js 行内渲染必须委托 inlineMarkdown');
  assert.ok(/function inlineMd\(escaped\) \{\s*return inlineMarkdown\(escaped\);/.test(previewSrc), 'preview.js 行内渲染必须委托 inlineMarkdown');
  assert.equal(utilSrc.includes('<i>$1</i>'), false, 'util.js 不得再复制一套行内正则（斜体规则只在 markdown-core）');
  assert.equal(previewSrc.includes('<i>$1</i>'), false, 'preview.js 不得再复制一套行内正则（斜体规则只在 markdown-core）');
  assert.equal(MD.inlineMarkdown('*x*'), '<i>x</i>', 'markdown-core.js 是行内规则的唯一实现（斜体行为直测）');
  assert.ok(html.includes('.msg-ai .content table.md-table'), '聊天正文的表格样式已补上（与 md-table 同一 class）');
  // 新模块必须进同源静态白名单（漏了 → app.js import 404 → 整个前端不初始化；Electron 视觉门禁实测过）。
  assert.ok(apiRouteSrc.includes("'/markdown-core.js'"), 'isStaticAsset 白名单必须包含 /markdown-core.js（否则 app.js import 404）');
  assert.ok(apiRouteSrc.includes("'markdown-core.js'"), 'WEB_JS_FILES 必须包含 markdown-core.js（否则同源伺服 404）');
  ok('⑥ 接线：util/preview 都委托 markdown-core；聊天表格样式存在');
}

// ===========================================================================
// ② 设置 11 组 → 6 组（归组保留全部控件 id / 旧深链仍可用）
// ===========================================================================
{
  const nav = between(html, '<nav class="cfg-nav"', '</nav>', 'cfg nav');
  const btns = [...nav.matchAll(/<button[^>]*class="cfg-nav-btn[^"]*"[^>]*>/g)].map((m) => m[0]);
  assert.equal(btns.length, 6, '设置导航必须恰好 6 组（11 → 6）');
  /** @type {Array<{panel:string, group:string, sections:string[]}>} */
  const parsed = btns.map((tag) => {
    const panel = (tag.match(/data-panel="([^"]+)"/) || [])[1];
    const group = (tag.match(/data-group="([^"]+)"/) || [])[1];
    const sections = String((tag.match(/data-sections="([^"]+)"/) || [])[1] || '').split(',').filter(Boolean);
    assert.ok(panel && group && sections.length, '每个组按钮必须有 data-panel/data-group/data-sections');
    return { panel, group, sections };
  });
  assert.deepEqual(parsed.map((b) => b.group), ['model', 'runtime', 'appearance', 'workspace', 'data', 'ecosystem'],
    '6 组 data-group 固定顺序：模型/运行与权限/外观与能力/工作空间与自动化/同步与记忆/扩展生态');
  const allGroups = [...html.matchAll(/data-group="([a-z]+)"/g)].map((m) => m[1]);
  assert.equal(allGroups.length, 6, 'html 里 data-group 出现次数必须 = 6（smoke §149 同口径）');
  assert.equal(new Set(allGroups).size, 6, '6 个 data-group 互不重复');

  const sectionPanels = [...html.matchAll(/<section class="cfg-panel[^"]*" data-panel="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(sectionPanels.length, 11, '11 个既有面板必须全部保留（不删功能）');
  const covered = parsed.flatMap((b) => b.sections);
  assert.deepEqual([...covered].sort(), [...sectionPanels].sort(), 'data-sections 必须恰好覆盖全部 11 个面板（不漏、不重）');
  for (const b of parsed) assert.equal(b.panel, b.group, '组按钮 data-panel 与 data-group 同名（点击 showCfgPanel(b.dataset.panel) 可用）');
  ok('① 6 组导航：6 按钮 / 6 data-group / data-sections 覆盖全部 11 个既有面板');
}
{
  // 归组保留全部控件 id：每个旧面板抽一个关键控件（外加新增验证矩阵挂载点）。
  const ids = [
    'cfgSearch', 'cmName', 'cmUrl', 'cmKey', 'cmCtx', 'baseUrlOverride', // models
    'sbxSel', 'routeChk', 'budgetInput', 'toFirstToken', 'toStreamIdle', 'toTotal', 'autoStartChk', 'notifyChk', // runtime+permissions
    'themeSel', 'capHeadRow', 'capBody', 'capLimits', 'capVerifyHeadRow', 'capVerifyBody', 'capVerifyLegend', // appearance+capability
    'wsName', 'wsDir', 'wsDirPick', 'wsAdd', 'schQuestion', 'schWhen', 'schAdd', // workspace+schedule
    'syncUrl', 'syncUser', 'syncPass', 'syncLogin', 'shareCreate', 'memArea', 'memSave', // sync+memory
    'mcpPresetSel', 'mcpArg', 'mcpAdd', 'skillSearch', 'skillLibList', // ecosystem
  ];
  for (const id of ids) assert.ok(html.includes(`id="${id}"`), `归组后控件 id 必须保留：#${id}`);
  assert.ok(/id="cfgSearch"/.test(html) && /id="cfgSave"/.test(html), '搜索框/保存按钮仍在');
  ok('② 归组保留全部控件 id（模型/运行/权限/外观/能力/工作区/调度/同步/记忆/MCP/技能 + 新四态挂载点）');
}
{
  // 真实 showCfgPanel 切片 + 假 DOM：点击组按钮 / 旧面板名深链都要定位到正确组并显示其全部面板。
  const showSrc = between(appSrc, "let cfgPanel='model';", "document.querySelectorAll('.cfg-nav-btn').forEach", 'showCfgPanel block');
  const nav = between(html, '<nav class="cfg-nav"', '</nav>', 'cfg nav');
  /** @type {any[]} */
  const btns = [...nav.matchAll(/<button[^>]*class="cfg-nav-btn[^"]*"[^>]*>/g)].map((m) => {
    const tag = m[0];
    const ds = {
      panel: (tag.match(/data-panel="([^"]+)"/) || [])[1],
      group: (tag.match(/data-group="([^"]+)"/) || [])[1],
      sections: (tag.match(/data-sections="([^"]+)"/) || [])[1],
    };
    return { dataset: ds, active: false, classList: { toggle(/** @type {string} */ cls, /** @type {any} */ v) { if (cls === 'active') this._btn.active = Boolean(v); } } };
  });
  for (const b of btns) b.classList._btn = b;
  /** @type {any[]} */
  const panels = [...html.matchAll(/<section class="cfg-panel[^"]*" data-panel="([^"]+)"/g)].map((m) => {
    const p = { dataset: { panel: m[1] }, active: false, classList: { toggle(/** @type {string} */ cls, /** @type {any} */ v) { if (cls === 'active') p.active = Boolean(v); } } };
    return p;
  });
  const fakeDoc = {
    querySelectorAll(/** @type {string} */ sel) { return sel.includes('cfg-nav-btn') ? btns : sel.includes('cfg-panel') ? panels : []; },
  };
  const api = new Function('document', showSrc + '\nreturn {showCfgPanel, cfgNavButtonFor, cfgSectionsFor, getCfgPanel:()=>cfgPanel};')(fakeDoc);
  const activeBtns = () => btns.filter((b) => b.active).map((b) => b.dataset.panel);
  const activePanels = () => panels.filter((p) => p.active).map((p) => p.dataset.panel);
  api.showCfgPanel('capability'); // 旧面板名深链（命令面板/搜索/旧入口）
  assert.deepEqual(activeBtns(), ['appearance'], 'showCfgPanel(旧名 capability) → 高亮「外观与能力」组');
  assert.deepEqual(activePanels().sort(), ['appearance', 'capability'], 'capability 深链 → 同组 appearance + capability 两个面板都显示');
  assert.equal(api.getCfgPanel(), 'appearance', '记住的当前组 = appearance（重开设置落回同一组）');
  api.showCfgPanel('workspace');
  assert.deepEqual(activeBtns(), ['workspace'], 'showCfgPanel(旧名 workspace) → 工作空间与自动化组');
  assert.deepEqual(activePanels().sort(), ['schedule', 'workspace'], 'workspace 深链 → workspace + schedule 两个面板');
  api.showCfgPanel('models');
  assert.deepEqual(activePanels(), ['models'], 'showCfgPanel(旧名 models) → 只显示 models 面板');
  api.showCfgPanel('runtime');
  assert.deepEqual(activePanels().sort(), ['permissions', 'runtime'], 'runtime 组 → runtime + permissions');
  api.showCfgPanel('data');
  assert.deepEqual(activePanels().sort(), ['memory', 'sync'], 'data 组 → sync + memory');
  api.showCfgPanel('ecosystem');
  assert.deepEqual(activePanels().sort(), ['mcp', 'skills'], 'ecosystem 组 → mcp + skills');
  // 所有旧面板名都能映射到某个组（深链/搜索不会失联）
  for (const oldName of ['models', 'runtime', 'permissions', 'appearance', 'capability', 'workspace', 'schedule', 'sync', 'memory', 'mcp', 'skills']) {
    assert.ok(api.cfgNavButtonFor(oldName), `旧面板名 ${oldName} 必须仍能映射到所属组`);
  }
  ok('③ 真实 showCfgPanel 假 DOM：旧面板名深链 → 正确组 + 组内全部面板显示（capability→外观与能力 等）');
}
{
  // 搜索过滤：按 data-sections 判断组是否命中；旧按 data-panel 单面板比较已失效（会全组 no-hit）。
  const searchSrc = between(appSrc, 'function runSettingsSearch(q) {', "$('#cfgSearch').addEventListener('input'", 'runSettingsSearch');
  assert.ok(/cfgSectionsFor\(b\)/.test(searchSrc) && /sections\.has\(/.test(searchSrc), 'runSettingsSearch 必须按 data-sections 判断整组是否命中');
  assert.equal(/r\.el\.closest\('\.cfg-panel'\)\.dataset\.panel === panel/.test(searchSrc), false, '不得再按单个 data-panel 比较（6 组后会把含多个面板的组误判 no-hit）');
  assert.ok(/showCfgPanel\(first\.el\.closest\('\.cfg-panel'\)\.dataset\.panel \|\| cfgPanel\)/.test(appSrc), '搜索首个命中仍用旧面板名 → showCfgPanel 映射到组');
  ok('④ 设置搜索：按 data-sections 判断整组命中（不误标 no-hit）');
}

// ===========================================================================
// ③ 四态能力矩阵（代码支持 / 本地测试 / 线上已验证 / 真机已验证）
// ===========================================================================
{
  assert.deepEqual([...C.CAPABILITY_VERIFY_COLUMNS], ['能力', '代码支持', '本地测试', '线上已验证', '真机已验证'], '四态矩阵列序固定');
  assert.equal(C.CAPABILITY_VERIFY_ROWS.length, 9, '四态矩阵沿用 9 项能力（一行不少）');
  assert.deepEqual(C.CAPABILITY_VERIFY_ROWS.map((r) => r.name), C.CAPABILITY_ROWS.map((r) => r.name), '四态行必须与 9 行可用性矩阵同名同序（同一真源，不另起一份名单）');
  for (const r of C.CAPABILITY_VERIFY_ROWS) {
    assert.equal(r.code, true, `${r.name}：CLI/WebUI 至少一侧有源码证据 → 代码支持 ✓`);
    assert.equal(r.local, true, `${r.name}：有自动化断言 → 本地测试 ✓`);
    assert.ok(r.localTests.length > 0, `${r.name}：本地测试必须列出可复查的测试文件`);
    assert.equal(r.device, 'unverified', `${r.name}：真机未验收 → 必须照实「未验证」（不拿单测冒充）`);
    assert.ok(['verified', 'unverified'].includes(r.live), `${r.name}：线上状态只能是 verified/unverified`);
    if (r.live === 'verified') assert.equal(r.liveEvidence, 'docs/LIVE-ACCEPTANCE-0.13.2.md', `${r.name}：线上 ✓ 必须指向实跑记录`);
  }
  const live = C.CAPABILITY_VERIFY_ROWS.filter((r) => r.live === 'verified').map((r) => r.name);
  assert.deepEqual(live, ['联网搜索', '文件输入（Files）', '语音识别 ASR', '语音合成 TTS'], '线上已验证只认 LIVE-ACCEPTANCE-0.13.2 真实 PASS 的 4 项（search/files/tts/asr）');
  assert.equal(C.CAPABILITY_VERIFY_ROWS.filter((r) => r.live === 'unverified').length, 5, '其余 5 项线上状态必须「未验证」（thinking/readUrl/safety/title/reminder）');
  assert.ok(C.VERIFY_LEGEND.includes('未验证') && C.VERIFY_LEGEND.includes('代码支持') && C.VERIFY_LEGEND.includes('真机已验证'), '四态图例必须解释四态 + 「未验证」不等于不支持');
  ok('① 四态数据：9 行同源 / 代码支持·本地测试全 ✓ / 线上只 4 项 verified / 真机全部未验证');
}
{
  assert.equal(C.verifyCell(true), '✓', 'verifyCell(true) → ✓');
  assert.equal(C.verifyCell('verified'), '✓', "verifyCell('verified') → ✓");
  assert.equal(C.verifyCell(false), '—', 'verifyCell(false) → —（不支持，与未验证不同）');
  assert.equal(C.verifyCell('unverified'), '未验证', "verifyCell('unverified') → 未验证");
  assert.equal(C.verifyCell(undefined), '未验证', 'verifyCell(缺省) → 未验证（不冒充 ✓/—）');
  const r = C.CAPABILITY_VERIFY_ROWS[0];
  const kw = C.verifyRowSearchText(r);
  assert.ok(kw.includes('联网搜索') && kw.includes('线上已验证') && kw.includes('已验证') && kw.includes('真机已验证'), '搜索关键字覆盖能力名 + 四态词');
  const find = (q) => C.CAPABILITY_VERIFY_ROWS.filter((x) => C.verifyRowSearchText(x).toLowerCase().includes(q.toLowerCase())).map((x) => x.name);
  assert.deepEqual(find('线上已验证 已验证'), ['联网搜索', '文件输入（Files）', '语音识别 ASR', '语音合成 TTS'], '搜「线上已验证 已验证」命中 4 项（与数据一致）');
  assert.equal(find('真机已验证 未验证').length, 9, '搜「真机已验证 未验证」命中全部 9 行（都如实未验证）');
  assert.equal(find('本地测试 已测').length, 9, '搜「本地测试 已测」命中全部 9 行');
  ok('② verifyCell 四态符号 / verifyRowSearchText 可搜索（已验证/未验证/真机/本地测试）');
}
{
  // 诚实性证据：引用的测试文件与实跑/真机台账必须真实存在；线上 4 项在实跑文档里确有 PASS 记录。
  for (const r of C.CAPABILITY_VERIFY_ROWS) {
    for (const t of r.localTests) assert.ok(fs.existsSync(path.join(root, t)), `${r.name} 的本地测试证据 ${t} 必须存在`);
  }
  for (const r of C.CAPABILITY_VERIFY_ROWS.filter((x) => x.live === 'verified')) {
    assert.ok(fs.existsSync(path.join(root, r.liveEvidence)), `${r.name} 的线上证据文件必须存在`);
  }
  const liveDoc = fs.readFileSync(path.join(root, 'docs', 'LIVE-ACCEPTANCE-0.13.2.md'), 'utf8');
  for (const token of ['search · Messages + deepseek_web_search', 'files · Files 上传', 'tts · TTS 短句合成', 'asr · ASR 语音识别']) {
    assert.ok(liveDoc.includes(token), `LIVE-ACCEPTANCE-0.13.2.md 必须有 ${token} 的实跑记录`);
  }
  assert.ok(liveDoc.includes('PASS'), 'LIVE-ACCEPTANCE 文档应有 PASS 结果');
  const manual = fs.readFileSync(path.join(root, 'docs', 'MANUAL-ACCEPTANCE.md'), 'utf8');
  assert.ok(manual.includes('真机') && manual.includes('未验证'), 'MANUAL-ACCEPTANCE 必须有真机/未验证台账（真机列全部未验证的依据）');
  ok('③ 诚实性证据：localTests 文件存在 / 线上 4 项在 LIVE-ACCEPTANCE 有实跑记录 / 真机台账未验证');
}
{
  // 渲染：HTML 挂载点 + 真实 renderCapabilityVerification（假 DOM）。
  for (const id of ['capVerifyHeadRow', 'capVerifyBody', 'capVerifyLegend']) assert.ok(html.includes(`id="${id}"`), `能力面板必须有四态挂载点 #${id}`);
  assert.ok(/aria-label="能力验证状态矩阵"/.test(html), '四态表必须有可访问名');
  assert.ok(html.includes('四态：代码支持 / 本地测试 / 线上已验证 / 真机已验证'), '四态表标题写明四态');
  const rs = between(appSrc, 'function renderCapabilityVerification(){', '// —— 设置搜索：', 'renderCapabilityVerification');
  const mk = (/** @type {string} */ tag) => ({
    tag, textContent: '', className: '', title: '', children: /** @type {any[]} */ ([]), attrs: /** @type {Record<string,string>} */ ({}),
    appendChild(/** @type {any} */ c) { this.children.push(c); },
    setAttribute(/** @type {string} */ k, /** @type {any} */ v) { this.attrs[k] = String(v); },
  });
  const head = mk('tr'); const body = mk('tbody'); const legend = mk('div');
  const fakeDoc = {
    createElement: mk,
    querySelector(/** @type {string} */ sel) {
      return sel === '#capVerifyHeadRow' ? head : sel === '#capVerifyBody' ? body : sel === '#capVerifyLegend' ? legend : null;
    },
  };
  const render = new Function('$', 'document', 'CAPABILITY_VERIFY_COLUMNS', 'CAPABILITY_VERIFY_ROWS', 'VERIFY_LEGEND', 'verifyCell', 'verifyRowSearchText',
    rs + '\nreturn renderCapabilityVerification;')((/** @type {string} */ s) => fakeDoc.querySelector(s), fakeDoc, C.CAPABILITY_VERIFY_COLUMNS, C.CAPABILITY_VERIFY_ROWS, C.VERIFY_LEGEND, C.verifyCell, C.verifyRowSearchText);
  render();
  assert.equal(head.children.length, 5, '四态表头 5 列（能力 + 四态）');
  assert.deepEqual(head.children.map((c) => c.textContent), ['能力', '代码支持', '本地测试', '线上已验证', '真机已验证'], '表头文案 = CAPABILITY_VERIFY_COLUMNS');
  assert.equal(body.children.length, 9, '四态表体 9 行');
  for (const tr of body.children) {
    assert.equal(tr.children.length, 5, '每行 5 格（能力 + 四态）');
    assert.ok(String(tr.attrs['data-kw']).includes('线上已验证'), '每行带 data-kw（可被设置搜索过滤）');
    assert.ok(tr.className.includes('cfg-searchable'), '每行带 .cfg-searchable（复用 applySettingsFilter）');
  }
  const row0 = body.children[0].children.map((/** @type {any} */ c) => c.textContent);
  assert.deepEqual(row0, ['联网搜索', '✓', '✓', '✓', '未验证'], '联网搜索行：代码✓/本地✓/线上✓/真机未验证');
  const row1 = body.children[1].children.map((/** @type {any} */ c) => c.textContent);
  assert.deepEqual(row1, ['深度思考搜索', '✓', '✓', '未验证', '未验证'], '深度思考搜索行：线上未验证（没有实跑记录）');
  assert.equal(body.children[0].children[4].className.includes('cap-unknown'), true, '未验证格用 cap-unknown（不与不支持混淆）');
  assert.equal(body.children[0].children[3].className.includes('cap-yes'), true, '线上已验证格用 cap-yes');
  assert.ok(legend.textContent.includes('未验证'), '图例由 VERIFY_LEGEND 渲染');
  assert.ok(String(body.children[0].title).includes('docs/LIVE-ACCEPTANCE-0.13.2.md'), '线上已验证行 title 给出实跑证据路径');
  ok('④ 真实 renderCapabilityVerification 假 DOM：5 列表头 / 9 行 / 四态值 / data-kw / 图例 / 证据 title');
}
{
  // 接线绊线：单一真源 import + 渲染在 init（经 renderCapabilityMatrix）被调用；旧 CLI/WebUI 矩阵不动。
  assert.ok(/from '\.\/capability-matrix\.js'/.test(appSrc), 'app.js 必须 import 能力矩阵模块');
  assert.ok(appSrc.includes('CAPABILITY_VERIFY_ROWS') && appSrc.includes('verifyCell') && appSrc.includes('verifyRowSearchText') && appSrc.includes('VERIFY_LEGEND'), '四态渲染必须使用 capability-matrix.js 的导出（不另写死数据）');
  assert.ok(/function renderCapabilityMatrix\(\)\s*\{[\s\S]*renderCapabilityVerification\(\);/.test(appSrc), 'renderCapabilityMatrix 末尾必须调用 renderCapabilityVerification()（init 已调前者）');
  assert.deepEqual([...C.CAPABILITY_COLUMNS], ['能力', 'CLI', 'WebUI', '说明'], '旧 CLI/WebUI 可用性矩阵列不变（四态是新增，不替代原证据矩阵）');
  assert.equal(C.CAPABILITY_ROWS.length, 9, '旧 9 行能力矩阵不变（原测试仍绿）');
  ok('⑤ 接线：四态由 renderCapabilityMatrix → renderCapabilityVerification 渲染；旧 9 行矩阵不回归');
}

console.log(`\n✅ test/ui-u6-consistency.js：${passed} 组 / 全部通过`);
process.exit(0);
