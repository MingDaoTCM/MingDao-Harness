// 批一百一十九（v0.13.0 U2 窄屏/移动端 + U3 应用模式可视化与费用）：
// 把每处修复逐个改回缺陷，对应守卫 test/ui-narrow.js（U2）/ test/app-history-ui.js（U3）必须当场红。
//
// 覆盖（28 条）：
//   U2（①–⑫）：<560 composer 两行 / #input 满宽 ≥240 / 发送 44px 不折行 / 顶栏收敛隐藏 / ⋯ 菜单项 /
//              运行入口接线 / 态点 / 900–1180 左栏 mid 覆盖展开 / 会话标题可见 / theme-color 随主题 /
//              themeColorFor / <560 tab 触控 44px；
//   U3（⑬–㉘）：硬关原因 / disabled 态 / thinking 默认折叠 / 搜索错误卡 / 引用定位 / URL XSS /
//              未知块标签 / fmtRunCost 未知 / 缺价→未完整计价 / 合计未知 / 已确认费用标签 /
//              done.costBreakdown 未知不当 0 / 日上限只覆盖已记录费用 / 附件限制提示 /
//              回落 banner 恢复原模型 / 费用明细刷新。
//
// 用法：node test/mutate/batch119-ui-narrow-appmode.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const NARROW = () => M.suite('test/ui-narrow.js');
const APPUI = () => M.suite('test/app-history-ui.js');
const RUNS = { narrow: NARROW, appui: APPUI };

const CASES = [
  {
    name: "① <560 composer 不换行（回到一行挤压 #input）",
    file: "src/web/index.html",
    from: "#composer{display:flex;flex-wrap:wrap;gap:6px;align-items:flex-end}",
    to: "#composer{display:flex;gap:6px;align-items:flex-end}",
    expect: ["<560 的 #composer 必须 flex-wrap:wrap（两行布局的前提）"],
    run: NARROW,
  },
  {
    name: "② <560 #input 不再独占第一行（宽被挤到 <240）",
    file: "src/web/index.html",
    from: "#input{flex:1 1 100%;width:100%;order:0;min-width:240px;min-height:48px}",
    to: "#input{order:0;min-width:240px;min-height:48px}",
    expect: ["<560 的 #input 必须独占第一行且 min-width≥240px"],
    run: NARROW,
  },
  {
    name: "③ 发送键允许折行（审计原缺陷：文字 2 行）",
    file: "src/web/index.html",
    from: "#sendBtn{order:3;min-height:44px;min-width:68px;padding:0 var(--sp-3);white-space:nowrap;flex:none}",
    to: "#sendBtn{order:3;min-height:44px;min-width:68px;padding:0 var(--sp-3);flex:none}",
    expect: ["<560 的发送键必须 44px 高、单行不折（white-space:nowrap）"],
    run: NARROW,
  },
  {
    name: "④ <560 不隐藏 ⌘K（顶栏挤爆、⋯ 菜单重复入口）",
    file: "src/web/index.html",
    from: "#paletteBtn,#cfgBtn,#themeBtn,#updateBtn,#runEntryBtn{display:none}",
    to: "#cfgBtn,#themeBtn,#updateBtn,#runEntryBtn{display:none}",
    expect: ["<560 必须隐藏 ⌘K/设置/主题/更新/运行（收进 ⋯）"],
    run: NARROW,
  },
  {
    name: "⑤ ⋯ 菜单缺「检查更新」",
    file: "src/web/index.html",
    from: "  <button type=\"button\" role=\"menuitem\" class=\"hdr-more-item\" data-more-act=\"update\">⤓ 检查更新</button>\n",
    to: "",
    expect: ["⋯ 菜单必须包含 update 项"],
    run: NARROW,
  },
  {
    name: "⑥ 常驻「运行」入口不接 toggleRunPanel（点了没反应）",
    file: "src/web/app.js",
    from: "  if(runEntry) runEntry.onclick=()=>{ toggleRunPanel(); };",
    to: "  if(runEntry) runEntry.onclick=()=>{};",
    expect: ["#runEntryBtn 必须走既有 toggleRunPanel（宽屏开合 / <1100 覆盖式 drawer 同一出口）"],
    run: NARROW,
  },
  {
    name: "⑦ 运行入口态点永不亮（is-busy 恒 false）",
    file: "src/web/app.js",
    from: "    b.classList.toggle('is-busy', busy);",
    to: "    b.classList.toggle('is-busy', false);",
    expect: ["updateRunEntry 必须同步运行态点 / aria-expanded"],
    run: NARROW,
  },
  {
    name: "⑧ 900–1180 左栏 mid 档又直接 return（点不开、只剩 💬）",
    file: "src/web/app.js",
    from: "  if (mode === 'mid') {\n    document.body.classList.toggle('side-mid-open');\n    syncSideNavToggle();\n    return;\n  }",
    to: "  if (mode === 'mid') {\n    return;\n  }",
    expect: ["toggleSideNav 的 mid 分支必须切换 side-mid-open（不再直接 return）"],
    run: NARROW,
  },
  {
    name: "⑨ mid 覆盖展开不显示会话标题（仍只剩 💬）",
    file: "src/web/index.html",
    from: "body.side-mid.side-mid-open #sideNavSessions .sn-item-label{display:block}\n",
    to: "",
    expect: ["mid 展开必须显示会话标题（可辨认，不是只剩 💬）"],
    run: NARROW,
  },
  {
    name: "⑩ theme-color 不随主题（切亮色仍写暗色）",
    file: "src/web/app.js",
    from: "    if (meta) meta.setAttribute('content', themeColorFor(r.theme));",
    to: "    /* 变异：主题切换不再同步 theme-color */",
    expect: ["setThemePreference 必须把 theme-color 同步为当前生效主题"],
    run: NARROW,
  },
  {
    name: "⑪ themeColorFor(light) 返回暗色（颜色口径错）",
    file: "src/web/viewmodel.js",
    from: "  return theme === 'light' ? '#FFFFFF' : '#0E0F11';",
    to: "  return '#0E0F11';",
    expect: ["themeColorFor(light) = #FFFFFF"],
    run: NARROW,
  },
  {
    name: "⑫ <560 运行 drawer 的 4 tab 触控高度回退 26px",
    file: "src/web/index.html",
    from: "  .rp-tabs .seg{height:44px}",
    to: "  .rp-tabs .seg{height:26px}",
    expect: ["<560 的 4 tab 触控高度 44px"],
    run: NARROW,
  },
  {
    name: "⑬ 硬关数据去向条不再说明原因",
    file: "src/web/viewmodel.js",
    from: "    reason = '本轮开关已禁用：全局配置 appApi.enabled=false（硬总开关）——可在 设置 → 应用模式 中开启（保存后立即生效，无需重启）。';",
    to: "    reason = '';",
    expect: ["硬关必须说明原因（appApi.enabled / 禁用）"],
    run: NARROW,
  },
  {
    name: "⑭ appDestView 硬关状态落成 off（不标 disabled）",
    file: "src/web/viewmodel.js",
    from: "  const state = !enabled ? 'disabled' : !keyReady ? 'nokey' : on ? 'on' : 'off';",
    to: "  const state = !keyReady ? 'nokey' : on ? 'on' : 'off';",
    expect: ["enabled=false → disabled"],
    run: NARROW,
  },
  {
    name: "⑮ 思考过程默认展开（原审计：历史一大坨思考）",
    file: "src/web/util.js",
    from: "'<details class=\"reasoning\"><summary><span class=\"r-chev\" aria-hidden=\"true\">▸</span><span>思考过程</span><span class=\"think-meta\">' + chars + ' 字</span></summary>' +",
    to: "'<details class=\"reasoning\" open><summary><span class=\"r-chev\" aria-hidden=\"true\">▸</span><span>思考过程</span><span class=\"think-meta\">' + chars + ' 字</span></summary>' +",
    expect: ["思考过程必须默认折叠（无 open 属性）"],
    run: APPUI,
  },
  {
    name: "⑯ 搜索错误分支失效（错误被当 0 条静默）",
    file: "src/web/util.js",
    from: "    if (s.error) {",
    to: "    if (false) {",
    expect: ["搜索/阅读失败都用错误卡（app-card-err）"],
    run: APPUI,
  },
  {
    name: "⑰ 引用卡不再给「定位来源」",
    file: "src/web/util.js",
    from: "      const jump = src\n        ? ' <a class=\"app-cite-jump\" href=\"#' + esc(src.anchor) + '\" data-jump=\"' + esc(src.anchor) + '\" aria-label=\"定位到引用 ' + num + ' 的来源\">↩ 定位来源</a>'\n        : '';",
    to: "      const jump = '';",
    expect: ["引用项必须有「↩ 定位来源」"],
    run: APPUI,
  },
  {
    name: "⑱ 搜索/引用 URL 不再 esc（XSS：URL 里的脚本直出）",
    file: "src/web/util.js",
    from: "  return '<a class=\"' + cls + '\" href=\"' + esc(safe) + '\" target=\"_blank\" rel=\"noopener noreferrer\">' + text + '</a>';",
    to: "  return '<a class=\"' + cls + '\" href=\"' + safe + '\" target=\"_blank\" rel=\"noopener noreferrer\">' + text + '</a>';",
    expect: ["HTML 中不得出现可执行 <script>（全字段转义）"],
    run: APPUI,
  },
  {
    name: "⑲ 未知块标签退回「无法显示的历史协议块」",
    // v0.16.0（A-2）：实现迁到 src/content-projection.js（web/app-projection.js 仅 re-export）。
    file: "src/content-projection.js",
    from: "      label: `暂不支持的协议块（${(type || '未知类型').slice(0, 60)}）——已略过；不影响正文与其他内容。`,",
    to: "      label: `无法显示的历史协议块（${(type || '未知类型').slice(0, 60)}）——已略过；不影响正文与其他内容。`,",
    expect: ["未知块降级为「暂不支持的协议块」并点名类型"],
    run: APPUI,
  },
  {
    name: "⑳ fmtRunCost 不再识别「未知」（运行条回退 —，未知被吞）",
    file: "src/web/viewmodel.js",
    from: "  if (s.includes('未知')) return '未知';",
    to: "  if (false) return '未知';",
    expect: ["fmtRunCost(未知) 保留「未知」"],
    run: APPUI,
  },
  {
    name: "㉑ costBreakdownView 把缺失金额当已知（空串，不回退「未完整计价」）",
    file: "src/web/viewmodel.js",
    from: "    const known = typeof value === 'string' && value !== '';",
    to: "    const known = true;",
    expect: ["缺价行必须显示「未完整计价」而不是 ¥0"],
    run: APPUI,
  },
  {
    name: "㉒ 不完整成本合计显示 ¥0.0000（虚假 0）",
    file: "src/web/viewmodel.js",
    from: "    total: complete ? yuan(bd.total) : '未完整计价',",
    to: "    total: complete ? yuan(bd.total) : '¥0.0000',",
    expect: ["不完整时合计显示「未完整计价」"],
    run: APPUI,
  },
  {
    name: "㉓ 运行条费用标签恒为「本轮费用」（不显示已确认）",
    file: "src/web/viewmodel.js",
    from: "  return fmtRunCost(s) ? '本轮已确认费用' : '本轮费用';",
    to: "  return '本轮费用';",
    expect: ["已确认金额 → 标签「本轮已确认费用」"],
    run: APPUI,
  },
  {
    name: "㉔ done.costBreakdown 不完整时也写成 ≈¥0.0000（未知当 0）",
    file: "src/web/app.js",
    from: "          runState.cost=complete&&typeof cb.total==='number'?('≈¥'+cb.total.toFixed(4)):(anyKnown?'部分费用未知':'未知');",
    to: "          runState.cost=complete&&typeof cb.total==='number'?('≈¥'+cb.total.toFixed(4)):'≈¥0.0000';",
    expect: ["done 帧必须把 costBreakdown 写进 runState，并区分「部分费用未知 / 未知」"],
    run: APPUI,
  },
  {
    name: "㉕ 仪表盘删掉日上限「只覆盖已记录费用」说明",
    file: "src/web/app.js",
    from: "    costNote.textContent='日上限只覆盖已记录费用：未完整计价或用量未知的调用不计入'+(inc>0?'；今日另有 '+inc+' 次未完整计价。':'。');",
    to: "    costNote.textContent='';",
    expect: ["仪表盘必须写明日上限只覆盖已记录费用"],
    run: APPUI,
  },
  {
    name: "㉖ 应用模式开启时附件按钮不再提示限制",
    file: "src/web/app.js",
    // v0.14.0（M-11）：图片改走 Files API 上传（1 小时过期、对话结束自动删除）——锚点跟随新文案。
    from: "  at.title='上传图片或文本文件（普通模式图片需支持视觉的模型）'+(on?' · 应用模式：文本附件随消息发送；应用模式：图片经 Files API 上传，默认 1 小时过期，对话结束后自动删除':'');",
    to: "  at.title='上传图片或文本文件';",
    expect: ["应用模式开时附件按钮 title/aria-label 必须写明图片经 Files 上传/1 小时过期/自动删除"],
    run: APPUI,
  },
  {
    name: "㉗ 回落 banner 不再识别原模型 / 无「恢复原模型」",
    file: "src/web/app.js",
    from: "  const fbMatch = ev.action==='restoreModel' ? null : text.match(/已从\\s+([^\\s；;]+)\\s+切换/);",
    to: "  const fbMatch = null;",
    expect: ["app.js 必须从既有回落 banner 文案取原模型（不新增协议字段）"],
    run: APPUI,
  },
  {
    name: "㉘ renderRunPanel 不再刷新费用明细",
    file: "src/web/app.js",
    from: "  renderCostDetail();\n}\n\n/**\n * v0.13.0 U3-5：本轮费用明细（costBreakdown 六行）。",
    to: "}\n\n/**\n * v0.13.0 U3-5：本轮费用明细（costBreakdown 六行）。",
    expect: ["renderRunPanel 必须刷新费用明细"],
    run: APPUI,
  },
  {
    name: "㉙ 顶部「⌘K 搜索」按钮退回 30px 宽（.hdr-icon 固定宽 → 与「运行」「设置」挤在一起）",
    file: "src/web/index.html",
    from: "#paletteBtn{display:inline-flex;align-items:center;gap:6px;white-space:nowrap;width:auto;padding:0 var(--sp-2)}",
    to: "#paletteBtn{display:inline-flex;align-items:center;gap:6px;white-space:nowrap}",
    expect: ["顶部「⌘K 搜索」按钮必须 width:auto"],
    run: NARROW,
  },
];

for (const c of CASES) {
  M.mutate({ name: c.name, file: c.file, from: c.from, to: c.to, expect: c.expect, run: c.run });
}

const ok = M.report();
process.exit(ok ? 0 : 1);
