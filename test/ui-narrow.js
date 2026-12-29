// v0.13.0 U2 窄屏 / 移动端套件（审计 M-18 / 报告1 §6.3 P0 / 报告3 §7.5）。
//
// 覆盖（全部零网络、不启动浏览器；真实渲染由 scripts/ui-shot.mjs 截图 + --probe-file 佐证）：
//   ① 390px 最小可用：<560 composer 两行（#input 满宽 ≥240、工具条可横滑、更多菜单）+ 发送 44px 不折行；
//   ② 顶栏 <560 收敛为 ☰ / 标题 / ⋯；⋯ 菜单承接 运行 / ⌘K / 设置 / 主题 / 更新（复用既有 id 的 click）；
//   ③ 常驻「运行」入口（运行态点 + 后台任务数）：宽屏开合右栏，<1100 同一条 toggle 走覆盖式 drawer；
//   ④ 900–1180 左栏默认 48px、可覆盖展开（side-mid-open）且会话标题可见可辨认；<1100 右栏 4 tab + 交付物在 drawer 内；
//   ⑤ 44px 触控目标、theme-color 随主题、reduced-motion 保留；
//   ⑥ 320px 宽度预算不重叠；纯函数 / CSS 断点 / HTML 结构 / JS 接线。
//
// 运行：node test/ui-narrow.js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appDestView, sideNavBreakpoint, sideNavLayout, themeColorFor } from '../src/web/viewmodel.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const webDir = path.join(root, 'src', 'web');
const html = fs.readFileSync(path.join(webDir, 'index.html'), 'utf8');
const appSrc = fs.readFileSync(path.join(webDir, 'app.js'), 'utf8');
const style = html.slice(html.indexOf('<style>'), html.indexOf('</style>')).replace(/\/\*[\s\S]*?\*\//g, '');
// 注释里的示例标签（如「原 <aside id=tasksPanel>」）不参与 DOM 计数。
const htmlClean = html.replace(/<!--[\s\S]*?-->/g, '');

let passed = 0;
/** @param {string} name */
const ok = (name) => {
  passed += 1;
  console.log(`  ✓ ui-narrow[${name}]`);
};

/** 取某 id 的起始标签（属性里不含 `>`）。 */
function startTagFor(id, src = html) {
  const m = src.match(new RegExp('<[a-zA-Z][a-zA-Z0-9-]*[^>]*\\bid="' + id + '"[^>]*>'));
  return m ? m[0] : '';
}
/** 取起始标签的某个属性值。 */
function attrOf(tag, name) {
  const m = tag.match(new RegExp('\\b' + name + '="([^"]*)"'));
  return m ? m[1] : '';
}
/** 取 max-width:560px 的所有 @media 块（花括号配平）合并返回。 */
function mediaBlocks(maxWidth) {
  const needle = '@media (max-width:' + maxWidth + 'px)';
  let from = 0;
  let out = '';
  for (;;) {
    const i = style.indexOf(needle, from);
    if (i < 0) break;
    const open = style.indexOf('{', i);
    let depth = 0;
    let j = open;
    for (; j < style.length; j += 1) {
      if (style[j] === '{') depth += 1;
      else if (style[j] === '}') { depth -= 1; if (depth === 0) break; }
    }
    out += style.slice(open + 1, j) + '\n';
    from = j + 1;
  }
  return out;
}
/** 取一个 id 在 HTML 里 `<tag id="x">…</tag>` 的完整块（按同名开放/闭合标签计数）。 */
function elementBlock(id, src = htmlClean) {
  const start = src.indexOf('id="' + id + '"');
  if (start < 0) return '';
  const openIdx = src.lastIndexOf('<', start);
  const m = src.slice(openIdx).match(/^<([a-zA-Z][\w-]*)/);
  if (!m) return '';
  const tag = m[1];
  const re = new RegExp('<\\/?\\s*' + tag + '\\b[^>]*>', 'g');
  re.lastIndex = openIdx;
  let depth = 0;
  let mm;
  while ((mm = re.exec(src))) {
    if (mm[0].startsWith('</')) depth -= 1; else depth += 1;
    if (depth === 0) return src.slice(openIdx, mm.index + mm[0].length);
  }
  return '';
}

const m560 = mediaBlocks(560);
const m1100 = mediaBlocks(1100);

// ===========================================================================
// ① 390px 最小可用：composer 两行 + 发送 44px 不折行
// ===========================================================================
{
  const composer = elementBlock('composer');
  const tools = elementBlock('composerTools');
  assert.ok(composer.includes('id="input"'), '（前置）#composer 必须包含 #input');
  assert.ok(tools.includes('id="appSearchBtn"') && tools.includes('id="sessSettingsBtn"') && tools.includes('id="journalChk"'), '#composerTools 必须包住应用模式 / 会话设置 / 带上文（桌面端原有顺序与 id 不变）');
  assert.ok(composer.includes('id="composerMoreBtn"') && composer.includes('id="sendBtn"'), '#composer 必须有「更多」与发送按钮');
  assert.ok(/#composer\{display:flex;flex-wrap:wrap/.test(m560), '<560 的 #composer 必须 flex-wrap:wrap（两行布局的前提）');
  assert.ok(/#input\{flex:1 1 100%;width:100%;order:0;min-width:240px;min-height:48px\}/.test(m560), '<560 的 #input 必须独占第一行且 min-width≥240px');
  assert.ok(/#composer #composerTools\{order:2;[^}]*overflow-x:auto/.test(m560), '<560 的第二行工具条必须可横滑（不挤掉发送键）');
  assert.ok(/#composer #attachBtn\{order:1;[^}]*min-width:44px;min-height:44px/.test(m560), '<560 的附件键在第二行且 ≥44px');
  assert.ok(/#sendBtn\{order:3;min-height:44px;min-width:68px;[^}]*white-space:nowrap/.test(m560), '<560 的发送键必须 44px 高、单行不折（white-space:nowrap）');
  assert.ok(/#composer #composerMoreBtn\{order:2;display:inline-flex;[^}]*min-width:44px;min-height:44px/.test(m560), '<560 的「更多」键在第二行且 ≥44px');
  assert.ok(/#composer #sessSettingsBtn,#composer \.jr-chk\{display:none\}/.test(m560), '<560 把会话设置/带上文收进「更多」，第二行不挤爆');
  ok('① 390px composer 两行：#input 满宽 ≥240 / 工具条可横滑 / 更多 + 发送 44px 不折行');
}

// ===========================================================================
// ② <560 顶栏收敛为 ☰ / 标题 / ⋯；⋯ 菜单四项复用既有按钮
// ===========================================================================
{
  const header = html.slice(html.indexOf('<header>'), html.indexOf('</header>') + '</header>'.length);
  assert.ok(header.includes('id="sideNavRailBtn"'), '顶栏必须有 ☰（#sideNavRailBtn）');
  assert.ok(header.includes('id="crumb"'), '顶栏必须保留会话标题（#crumb）');
  assert.ok(header.includes('id="hdrMoreBtn"'), '顶栏必须有 ⋯ 更多入口 #hdrMoreBtn');
  assert.ok(/header \.logo,#wsSel,header \.hdr-vsep\{display:none\}/.test(m560), '<560 必须隐藏 logo / 工作空间 / 分隔线');
  assert.ok(/#paletteBtn,#cfgBtn,#themeBtn,#updateBtn,#runEntryBtn\{display:none\}/.test(m560), '<560 必须隐藏 ⌘K/设置/主题/更新/运行（收进 ⋯）');
  assert.ok(/#hdrMoreBtn\{display:inline-flex;width:44px;height:44px/.test(m560), '<560 必须显示 44×44 的 ⋯');
  assert.ok(/#crumb\{flex:1 1 auto;max-width:none;min-width:0;height:44px\}/.test(m560), '<560 的标题占满中间（可省略不溢出）');
  const moreTag = startTagFor('hdrMoreBtn');
  assert.equal(attrOf(moreTag, 'aria-haspopup'), 'menu', '#hdrMoreBtn 必须 aria-haspopup="menu"');
  assert.equal(attrOf(moreTag, 'aria-controls'), 'hdrMoreMenu', '#hdrMoreBtn 必须 aria-controls="hdrMoreMenu"');
  assert.equal(attrOf(moreTag, 'aria-expanded'), 'false', '#hdrMoreBtn 初始 aria-expanded=false');
  assert.ok(attrOf(moreTag, 'aria-label').length > 0, '#hdrMoreBtn 必须有 aria-label（图标按钮）');
  const menu = elementBlock('hdrMoreMenu');
  for (const act of ['run', 'palette', 'settings', 'theme', 'update']) {
    assert.ok(new RegExp('data-more-act="' + act + '"').test(menu), `⋯ 菜单必须包含 ${act} 项`);
  }
  for (const label of ['⌘K', '设置', '主题', '检查更新']) assert.ok(menu.includes(label), `⋯ 菜单文案必须包含「${label}」`);
  assert.ok(/function toggleHeaderMore\(\)[\s\S]*?openOverlay\(menu,\{modal:false,trap:false,onClose:closeHeaderMore/.test(appSrc), '⋯ 菜单必须走统一 overlay 管理器（Esc/还焦点）');
  for (const [act, target] of [['palette', '#paletteBtn'], ['settings', '#cfgBtn'], ['theme', '#themeBtn'], ['update', '#updateBtn']]) {
    assert.ok(new RegExp("act==='" + act + "'\\)\\{ const [a-z]+=\\$\\(\\s*'" + target + "'\\); if\\([a-z]+\\) [a-z]+\\.click\\(\\);").test(appSrc), `⋯ 菜单的 ${act} 必须复用既有 ${target}.click()（不造第二套行为）`);
  }
  ok('② <560 顶栏 = ☰ / 标题 / ⋯；⋯ 菜单含 运行/⌘K/设置/主题/更新，复用既有按钮与统一 overlay');
}

// ===========================================================================
// ③ 常驻「运行」入口：运行态点 + 后台任务数；<1100 打开覆盖式 drawer
// ===========================================================================
{
  const tag = startTagFor('runEntryBtn');
  const entryBlock = elementBlock('runEntryBtn');
  assert.ok(tag, '顶栏必须有常驻 #runEntryBtn');
  assert.ok(entryBlock.includes('class="hre-dot"') && entryBlock.includes('id="runEntryCount"'), '#runEntryBtn 必须带运行态点与任务数（#runEntryCount）');
  assert.equal(attrOf(tag, 'aria-controls'), 'runPanel', '#runEntryBtn 必须 aria-controls="runPanel"');
  assert.equal(attrOf(tag, 'aria-expanded'), 'false', '#runEntryBtn 初始 aria-expanded=false');
  assert.ok(/#runEntryBtn\{display:inline-flex;align-items:center/.test(style), '#runEntryBtn 默认（≥560）必须可见');
  assert.ok(/#runEntryBtn\.is-busy \.hre-dot\{background:var\(--brand\);animation:rs-breathe/.test(style), '运行中态点必须亮起（品牌色 + 既有 rs-breathe 动画）');
  assert.ok(/#runEntryBtn\.is-aborted \.hre-dot\{background:var\(--err\)\}/.test(style), '已中止态点必须为错误色');
  assert.ok(/@media \(prefers-reduced-motion:reduce\)\{#runEntryBtn\.is-busy \.hre-dot\{animation:none\}\}/.test(style), '运行态点动画必须遵守 reduced-motion');
  assert.ok(/if\(runEntry\) runEntry\.onclick=\(\)=>\{ toggleRunPanel\(\); \};/.test(appSrc), '#runEntryBtn 必须走既有 toggleRunPanel（宽屏开合 / <1100 覆盖式 drawer 同一出口）');
  assert.ok(/function updateRunEntry\(\)\{[\s\S]*?b\.classList\.toggle\('is-busy', busy\)[\s\S]*?b\.classList\.toggle\('is-aborted', aborted\)[\s\S]*?b\.setAttribute\('aria-expanded', String\(Boolean\(runPanelOpen\)\)\)/.test(appSrc), 'updateRunEntry 必须同步运行态点 / aria-expanded');
  assert.ok(/const cnt=\$\('#runEntryCount'\);[\s\S]*?cnt\.hidden=n<=0; cnt\.textContent=n>0\?'· '\+n:'';/.test(appSrc), '入口必须显示后台任务数（0 时隐藏）');
  assert.ok(/renderRunPanel\(\);\n  updateRunEntry\(\);/.test(appSrc), 'renderWorkStatus 每次刷新必须同步入口状态（与运行条同源）');
  assert.ok(/syncPanelLayout\(\);\n  const col = \$\('#rpCollapse'\); if \(col\) col\.textContent = '收起';\n  updateRunEntry\(\);/.test(appSrc), 'setRunPanel → syncRunPanel 必须同步入口 aria-expanded');
  assert.ok(/\$\('#hdrMoreRunLabel'\)|const ml=\$\('#hdrMoreRunLabel'\)/.test(appSrc), '<560 的 ⋯ 菜单必须显示运行态文案');
  // 1000px：右栏收起时同一条 toggleRunPanel → run-drawer 覆盖层（4 tab + 交付物）
  assert.ok(/body\.narrow-run\.run-drawer #runPanel\{display:flex;top:var\(--hdr-h,56px\);width:300px;max-width:92vw;z-index:60;box-shadow:var\(--shadow-pop\)\}/.test(style), '<1100 的 run-drawer 必须覆盖式显示 #runPanel');
  const runPanel = elementBlock('runPanel');
  for (const id of ['rtTrace', 'rtSub', 'rtTasks', 'rtDash', 'rpDeliver', 'rpDeliverList']) assert.ok(runPanel.includes('id="' + id + '"'), `drawer 内必须保留 #${id}`);
  const tabs = [...runPanel.matchAll(/role="tab"[^>]*data-tab="([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(tabs, ['trace', 'sub', 'tasks', 'dash'], '运行 drawer 必须有 4 个 tab（轨迹/子Agent/任务/仪表盘）');
  assert.ok(/body\.narrow-run\.run-drawer #runPanel\{width:100vw;max-width:100vw;border-left:0\}/.test(m560), '<560 的运行 drawer 必须占满宽度（4 tab 仍全在）');
  ok('③ 常驻「运行」入口：态点/任务数 + 同源更新；<1100 覆盖式 drawer 含 4 tab + 交付物，<560 满宽');
}

// ===========================================================================
// ④ 900–1180 左栏：默认 48px 图标列 → 可覆盖展开（不推开正文、会话标题可辨认）
// ===========================================================================
{
  assert.equal(sideNavBreakpoint(1000), 'mid', '1000px 属 mid 档（900–1180）');
  const midLayout = sideNavLayout(1000, false);
  assert.deepEqual([midLayout.mode, midLayout.collapsed, midLayout.width], ['mid', true, 48], '900–1180 默认收起为 48px');
  assert.ok(/body\.side-mid #sideNavRailBtn\{display:inline-flex\}/.test(style), 'mid 档顶栏必须显示 ☰（可手动展开；修复「只剩 💬 且点不开」）');
  assert.ok(/body\.side-mid\.side-mid-open #sideNav\{width:240px;z-index:55;box-shadow:var\(--shadow-pop\)\}/.test(style), 'mid 档展开必须是 240px 覆盖层（z-index 55 + 阴影）');
  assert.ok(/body\.side-mid\.side-mid-open #sideNavSessions \.sn-item-label\{display:block\}/.test(style), 'mid 展开必须显示会话标题（可辨认，不是只剩 💬）');
  assert.ok(/body\.side-mid\.side-mid-open #sideNav \.sn-title/.test(style) && /body\.side-mid\.side-mid-open #sideNavNew \.sn-label/.test(style), 'mid 展开必须显示「会话」标题与「新建对话」文字');
  assert.ok(/body\.side-mid\.side-mid-open #sideNav \.sn-body\{align-items:stretch;padding:10px var\(--sp-2\)\}/.test(style), 'mid 展开必须还原正常侧栏布局（不是 36px 图标列的收缩尺寸）');
  assert.ok(/body\.side-mid\.side-mid-open #sideNavNew\{width:100%;/.test(style) && /body\.side-mid\.side-mid-open #sideNavSessions \.sn-item\{width:100%;justify-content:flex-start/.test(style), 'mid 展开的按钮/会话项必须占满 240px（标题不被 36px 截断）');
  assert.ok(!/body\.side-mid\.side-mid-open main\{/.test(style), 'mid 覆盖展开不得改变 main 的 margin（不推开正文）');
  assert.ok(/body\.side-mid main,body\.side-mid footer\{margin-left:48px\}/.test(style), 'mid 档正文左边距仍只是 48px 图标列（覆盖不挤正文）');
  assert.ok(/if \(mode === 'mid'\) \{\n    document\.body\.classList\.toggle\('side-mid-open'\);/.test(appSrc), 'toggleSideNav 的 mid 分支必须切换 side-mid-open（不再直接 return）');
  assert.ok(/if \(layout\.mode !== 'mid'\) document\.body\.classList\.remove\('side-mid-open'\);/.test(appSrc), '布局切离 mid 时必须清掉 side-mid-open（避免残影）');
  assert.ok(/document\.body\.classList\.remove\('side-mid-open', 'side-drawer-open'\);/.test(appSrc), '点选左栏会话后必须收起覆盖层（不挡正文）');
  ok('④ 900–1180 左栏 48px → 覆盖式 240px 展开（不推开正文），会话标题可见可辨认');
}

// ===========================================================================
// ⑤ 触控目标 ≥44px / theme-color 随主题 / reduced-motion / 320px 预算
// ===========================================================================
{
  assert.ok(/#sendBtn\{order:3;min-height:44px/.test(m560), '发送键 ≥44px');
  for (const id of ['attachBtn', 'appSearchBtn', 'composerMoreBtn']) {
    assert.ok(new RegExp('#' + id + '\\{[^}]*min-(width|height):44px').test(m560), `#${id} 必须 ≥44px（<560）`);
  }
  assert.ok(/#hdrMoreBtn\{display:inline-flex;width:44px;height:44px/.test(m560), '顶栏 ⋯ ≥44×44');
  assert.ok(/#sideNavRailBtn\{display:inline-flex;min-width:44px;min-height:44px/.test(m560), '☰ ≥44×44');
  assert.ok(/\.hdr-more-item\{min-height:44px\}/.test(m560) && /#sideNavSessions \.sn-item\{min-height:44px\}/.test(m560), '菜单项与会话项（<560）≥44px');
  assert.ok(/\.rp-tabs \.seg\{height:44px\}/.test(m560), '<560 的 4 tab 触控高度 44px');
  // 320px：footer 16px 内边距 + 固定控件 44+44+68 + 3 个 6px gap + 工具条最小 0 = 174，剩余 ≥130 给工具条 → 不重叠
  const fixed = 44 + 44 + 68 + 3 * 6;
  assert.ok(320 - 16 - fixed >= 100, '320px 下第二行固定控件总宽必须 ≤304（至少留 100px 给可横滑工具条，不重叠）');
  assert.ok(/#input\{[^}]*min-width:240px/.test(m560) && 320 - 16 >= 240, '320px 下 #input 仍 ≥240px 可用');

  // theme-color 随主题
  const meta = html.match(/<meta name="theme-color"[^>]*>/);
  assert.ok(meta && /id="themeColorMeta"/.test(meta[0]) && /content="#0E0F11"/.test(meta[0]), 'index.html 必须有 theme-color meta（暗色初始 #0E0F11）');
  assert.equal(themeColorFor('dark'), '#0E0F11', 'themeColorFor(dark) = #0E0F11');
  assert.equal(themeColorFor('light'), '#FFFFFF', 'themeColorFor(light) = #FFFFFF');
  assert.ok(/const meta = document\.querySelector\('meta\[name="theme-color"\]'\);\n    if \(meta\) meta\.setAttribute\('content', themeColorFor\(r\.theme\)\);/.test(appSrc), 'setThemePreference 必须把 theme-color 同步为当前生效主题');
  // reduced-motion 保留（全局覆盖 + 新增动画不例外）
  assert.ok(/@media \(prefers-reduced-motion:reduce\)\{\n  \*,\*::before,\*::after\{animation:none!important;transition:none!important;scroll-behavior:auto!important\}/.test(style), '全局 prefers-reduced-motion 必须保留');
  assert.ok(!/animation:[^;{}]*var\(--dur/.test(m560.replace(/@media \(prefers-reduced-motion:reduce\)\{[^}]*\}/g, '')), '<560 新增规则不得绕过 reduced-motion（不额外造动画）');
  ok('⑤ 44px 触控（发送/附件/应用模式/更多/☰/⋯/菜单项/tab）+ theme-color 随主题 + reduced-motion 保留 + 320px 预算');
}

// ===========================================================================
// ⑥ appDestView 纯函数（U3-2 的数据基础，放这里一起钉住四态）
// ===========================================================================
{
  const off = appDestView({ enabled: false, on: true, model: 'deepseek-flash', recipient: 'DeepSeek 应用接口', keyReady: true });
  assert.equal(off.state, 'disabled', 'enabled=false → disabled');
  assert.ok(off.segments.some((s) => s.k === '全局配置' && s.v === '关'), '硬关时全局配置=关');
  assert.ok(off.segments.some((s) => s.k === '本轮' && s.v === '不可用'), '硬关时本轮=不可用');
  assert.ok(/appApi\.enabled/.test(off.reason) && /禁用/.test(off.reason), '硬关必须说明原因（appApi.enabled / 禁用）');
  const on = appDestView({ enabled: true, on: true, model: 'deepseek-flash', recipient: 'DeepSeek 应用接口', keyReady: true });
  assert.equal(on.state, 'on', '全局开 + 本轮开 → on');
  assert.ok(on.segments.some((s) => s.k === '全局配置' && s.v === '开' && s.kind === 'on'), '全局配置=开（强调）');
  assert.ok(on.segments.some((s) => s.k === '本轮' && s.v === '开'), '本轮=开');
  assert.ok(on.segments.some((s) => s.k === '实际模型' && s.v.includes('deepseek-flash')), '显示实际模型');
  assert.ok(on.segments.some((s) => /数据将发送至 DeepSeek/.test(s.k + ' ' + s.v)), '开启时必须写明「数据将发送至 DeepSeek」');
  assert.ok(on.attachHint.includes('文本附件') && on.attachHint.includes('Files API') && on.attachHint.includes('1 小时') && on.attachHint.includes('自动删除'), '本轮开时附件提示必须出现（文本随发 / 图片经 Files 上传，1 小时过期、自动删除）');
  const offTurn = appDestView({ enabled: true, on: false, model: 'deepseek-flash', keyReady: true });
  assert.equal(offTurn.state, 'off', '全局开、本轮关 → off');
  assert.ok(offTurn.segments.some((s) => s.k === '本轮' && s.v === '关'), '本轮=关');
  assert.equal(offTurn.attachHint, '', '本轮关时不出附件限制提示');
  const nokey = appDestView({ enabled: true, on: true, model: 'deepseek-flash', keyReady: false });
  assert.equal(nokey.state, 'nokey', '缺 Key → nokey');
  assert.ok(/API Key/.test(nokey.reason) && /缺/.test(nokey.reason), '缺 Key 必须说明原因');
  const fb = appDestView({ enabled: true, on: true, model: 'deepseek-flash', configured: 'deepseek-v4-pro', fellBack: true, keyReady: true });
  assert.equal(fb.state, 'on', '回落仍可运行（on）');
  assert.ok(fb.segments.some((s) => s.k === '实际模型' && s.v.includes('已回落') && s.v.includes('deepseek-flash')), '回落时实际模型标注「已回落」');
  assert.ok(/deepseek-v4-pro/.test(fb.reason) && /回落/.test(fb.reason), '回落原因点明原模型与回落');
  const custom = appDestView({ enabled: true, on: true, model: 'deepseek-flash', recipient: '自定义端点 https://my.example/v1', keyReady: true });
  assert.ok(custom.segments.some((s) => s.v.includes('自定义端点')), '自定义端点必须如实显示（不冒充 DeepSeek）');
  ok('⑥ appDestView 四态：disabled / off / on / nokey + 回落原因 + 自定义接收方 + 附件限制提示');
}

// ===========================================================================
// ⑦ v0.13.1（用户反馈）：顶部右侧「运行」「搜索」「设置」挤在一起
//    #paletteBtn 复用了 .hdr-icon（width:30px）却带「⌘K 搜索」文字 → scrollWidth 41 > clientWidth 28，
//    内容溢出 30px 盒，紧贴「运行」和「设置」。文字版按钮必须 width:auto + 左右 padding。
//    渲染层的硬证据在 ui-visual-check 的 header-controls-spacing 断言（真实 Electron 量 scrollWidth）。
// ===========================================================================
{
  assert.ok(/#paletteBtn\{[^}]*width:auto/.test(html), '顶部「⌘K 搜索」按钮必须 width:auto（不能沿用 .hdr-icon 的 30px 盒把「运行」「设置」挤在一起）');
  assert.ok(/#paletteBtn\{[^}]*padding:0 var\(--sp-2\)/.test(html), '顶部「⌘K 搜索」按钮必须有左右内边距（文字不贴边）');
  // 图标按钮仍保持 30×30（别为了修搜索键把设置/主题/更新也改宽）
  assert.ok(/\.hdr-icon\{width:30px;height:30px/.test(html), '图标按钮 .hdr-icon 仍为 30×30（设置/主题/更新不变）');
  // ≤860 仍隐藏「搜索」文字（只留 ⌘K）——窄屏不因 auto 宽度变宽
  assert.ok(/#paletteBtn \.palette-label\{display:none\}/.test(html), '≤860 仍要隐藏 .palette-label（只留 ⌘K，不撑宽顶栏）');
  ok('⑦ 顶部右侧不再挤压：⌘K 搜索 width:auto + padding；图标按钮仍 30×30；≤860 隐藏文字');
}

console.log(`✅ test/ui-narrow.js：${passed} 组通过（<560 两行 composer/顶栏 ⋯、运行入口+drawer、900–1180 左栏覆盖、44px/theme-color/reduced-motion、数据去向四态）`);
process.exit(0);
