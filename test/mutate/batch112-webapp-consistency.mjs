// 批一百一十二（v0.12.6，道W：应用模式闸门 / 历史投影 / 未知用量 / 激活态令牌）：
// 把本轮四项修复逐个改回缺陷，新建套件必须当场红，且失败输出里出现对应断言关键词。
//
// 覆盖（24 条）：
//   · MDH-M-001 闸门：OR 语义复活 / 配置关分支失效 / chat 入口静默回落 Agent / 状态接口 OR /
//     appModeGate 丢失 / 未显式开启也被当开启 / 拒绝原因清空；
//   · MDH-M-002 投影：String(array) 回归 / 未知块不转义 / 引用不收集 / 搜索 queries 丢失 /
//     投影改写 rawBlocks / 检索索引仍忽略数组 / loadSession 退回直接 renderMarkdown；
//   · MDH-M-003 用量：Web 再次丢弃 unknown / 部分 usage 不标 unknown / 丢 requestStartAt /
//     CLI 再次跳过 unknown；
//   · MDH-L-006 令牌：深色 / 浅色 --tint-brand 缺失 / .on 退回旧弱样式 / 禁用态引用未定义令牌 /
//     util.js 的 --faint 回归 / aria-pressed 不再更新。
//
// 用法：node test/mutate/batch112-webapp-consistency.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const GATE = () => M.suite('test/app-gate.js');
const PROJ = () => M.suite('test/app-projection.js');
const USAGE = () => M.suite('test/app-usage.js');
const UI = () => M.suite('test/app-ui-tokens.js');

// ---------------------------------------------------------------------------
// MDH-M-001 闸门
// ---------------------------------------------------------------------------
M.mutate({
  name: '① 闸门复活 OR 语义：配置关 + flash 模型可绕过（旧缺陷原形）',
  file: 'src/web/app-mode.js',
  from: '  const enabled = appModeEnabled(cfg);',
  to: "  const enabled = appModeEnabled(cfg) || supportsAppTools(String(runModel || '')); // 变异：OR 绕过总开关",
  expect: ['配置关 + 本轮开 + flash'],
  run: GATE,
});

M.mutate({
  name: '② 删除硬总开关分支（!enabled 不再拒绝，配置关被静默放行）',
  file: 'src/web/app-mode.js',
  from: '  if (!enabled) {\n    code = \'config-disabled\';',
  to: '  if (false) {\n    code = \'config-disabled\';',
  expect: ['配置关 + 本轮开 + flash'],
  run: GATE,
});

M.mutate({
  name: '③ chat 入口被拒后静默回落 Agent（不再发 error 帧）',
  file: 'src/web/server.js',
  from: 'if (appGate.requested) { srvlog(',
  to: 'if (false) { srvlog(',
  expect: ['被闸门拒绝必须发 error 帧'],
  run: GATE,
});

M.mutate({
  name: '④ 状态接口 appMode 退回 OR（配置关 + flash 仍显示为开启）',
  file: 'src/web/server.js',
  from: 'body.appMode = gate.enabled; body.appModeGate = gate;',
  to: 'body.appMode = gate.enabled || gate.modelSupported; body.appModeGate = gate;',
  expect: ['必须是配置开关（关）'],
  run: GATE,
});

M.mutate({
  name: '⑤ 状态接口不再透出 appModeGate（UI 拿不到原因/实际模型/接收方）',
  file: 'src/web/server.js',
  from: 'body.appMode = gate.enabled; body.appModeGate = gate;',
  to: 'body.appMode = gate.enabled; body.appModeGate = null;',
  expect: ['必须带 appModeGate'],
  run: GATE,
});

M.mutate({
  name: '⑥ 未显式开启（body.appMode 缺失）也被当成开启 → 普通聊天被拦',
  file: 'src/web/app-mode.js',
  from: '  const requested = Boolean(body && body.appMode === true);',
  to: '  const requested = Boolean(body && body.appMode !== false); // 变异：缺省视为开启',
  expect: ['普通消息仍走 Agent 路径'],
  run: GATE,
});

M.mutate({
  name: '⑦ 配置关的拒绝原因被清空（error 帧无可理解原因）',
  file: 'src/web/app-mode.js',
  // v0.13.2：appApi 设置面板开关改了文案（指向「设置 → 应用模式」）；锚点跟随新文案，语义不变。
  from: "    reason = '应用模式未开启：配置总开关 appApi.enabled 未开启（硬总开关）。可在 设置 → 应用模式 中开启（保存后立即生效，无需重启）；或关闭本轮「应用模式」开关；本轮未调用应用接口，也没有回退到 Agent。';",
  to: "    reason = '';",
  expect: ['拒绝原因必须点名总开关'],
  run: GATE,
});

// ---------------------------------------------------------------------------
// MDH-M-002 历史协议块投影
// ---------------------------------------------------------------------------
M.mutate({
  name: '⑧ 投影退回 String(array)（[object Object] 原缺陷）',
  file: 'src/web/app-projection.js',
  from: '  let blocks;\n  if (Array.isArray(content)) blocks = content;\n  else if (typeof content === \'object\') blocks = [content];',
  to: '  if (Array.isArray(content)) { out.text = String(content); return out; }\n  let blocks;\n  if (typeof content === \'object\') blocks = [content];',
  expect: ['text 块按出现顺序拼接'],
  run: PROJ,
});

M.mutate({
  name: '⑨ 未知块降级提示不转义（XSS：类型/标签直出 HTML）',
  file: 'src/web/util.js',
  from: "  for (const u of p.unknown) html.push('<div class=\"msg-sys\">⚠ ' + esc(u.label) + '</div>');",
  to: "  for (const u of p.unknown) html.push('<div class=\"msg-sys\">⚠ ' + u.label + '</div>');",
  expect: ['不得出现注入的 <svg> 标签'],
  run: PROJ,
});

M.mutate({
  name: '⑩ citation 块不再进参考列表',
  file: 'src/web/app-projection.js',
  from: "      if (Array.isArray(block.citations)) for (const c of block.citations) addCitation(c);\n      else addCitation(block);\n      continue;",
  to: "      if (Array.isArray(block.citations)) for (const c of block.citations) addCitation(c);\n      continue; // 变异：不收集 citation 块",
  expect: ['citation 进参考列表'],
  run: PROJ,
});

M.mutate({
  name: '⑪ server_tool_use 搜索分支失效 → 搜索 queries 丢失',
  file: 'src/web/app-projection.js',
  from: "      if (action === 'search' || name === 'deepseek_web_search') {",
  to: '      if (false) {',
  expect: ['搜索 queries 保留'],
  run: PROJ,
});

M.mutate({
  name: '⑫ 投影改写传入的 rawBlocks（清空 thinking 原文 → 回放真源被破坏）',
  file: 'src/web/app-projection.js',
  from: '      if (t) out.thinking.push(t);',
  to: "      if (t) { out.thinking.push(t); block.thinking = ''; } // 变异：改写原始块",
  // 先失败的是「历史渲染含折叠思考」（thinking 已被清空）——保留 key 关键词，确保命中的是改坏的那条。
  expect: ['不得修改传入的 rawBlocks', '历史渲染含折叠思考', '思考与正文都可见'],
  run: PROJ,
});

M.mutate({
  name: '⑬ 检索索引重新只认字符串 content（数组回答搜不到）',
  file: 'src/session-index.js',
  from: '        : Array.isArray(m.content) || (m.content && typeof m.content === \'object\')',
  to: '        : false',
  expect: ['数组 content 的正文必须索引到'],
  run: PROJ,
});

M.mutate({
  name: '⑭ loadSession 退回对所有 assistant 直接 renderMarkdown（历史 [object Object]）',
  file: 'src/web/app.js',
  from: "typeof m.content==='string'?renderMarkdown(m.content):appHistoryHtml(m.content)",
  to: 'renderMarkdown(m.content)',
  expect: ['loadSession：字符串仍走原 renderMarkdown'],
  run: PROJ,
});

// ---------------------------------------------------------------------------
// MDH-M-003 未知用量统一
// ---------------------------------------------------------------------------
M.mutate({
  name: '⑮ Web 再次跳过 usageUnknown（空/部分 usage 零落账原缺陷）',
  file: 'src/web/app-mode-run.js',
  from: '      lastCostBreakdown = rec.costBreakdown || null;\n      try {',
  to: '      if (rec.usageUnknown) return; // 变异：未知用量不落账\n      lastCostBreakdown = rec.costBreakdown || null;\n      try {',
  expect: ['空 usage 也必须有账本记录'],
  run: USAGE,
});

M.mutate({
  name: '⑯ 部分 usage 不再标 usageUnknown（旧 CLI 按可计价金额落账）',
  file: 'src/app-protocol.js',
  from: '  if (!complete) perf.usageUnknown = true;',
  to: '  if (!normalized) perf.usageUnknown = true; // 变异：只按归一是否为空判断',
  expect: ['部分 usage：保留 prompt=50', '部分 usage：保留已知 prompt 但标记 usageUnknown'],
  run: USAGE,
});

M.mutate({
  name: '⑰ 丢失请求发起时刻（峰谷价锚点 requestStartAt）',
  file: 'src/app-protocol.js',
  from: '  if (Number(requestStartAt) > 0) perf.requestStartAt = Number(requestStartAt);',
  to: '  // 变异：丢 requestStartAt',
  expect: ['perf 只带 requestStartAt'],
  run: USAGE,
});

M.mutate({
  name: '⑱ CLI 再次跳过 unknown 用量（跨端语义不一致）',
  file: 'src/commands/app.js',
  from: '    const rec = appUsageRecord(usage, requestStartAt, extra);\n    try {',
  to: '    const rec = appUsageRecord(usage, requestStartAt, extra);\n    if (rec.usageUnknown) return; // 变异：CLI 不记未知\n    try {',
  expect: ['CLI 每次成功调用必须写 1 条账本'],
  run: USAGE,
});

// ---------------------------------------------------------------------------
// MDH-L-006 --tint-brand / 激活态
// ---------------------------------------------------------------------------
M.mutate({
  name: '⑲ 深色主题 --tint-brand 未定义（原缺陷）',
  file: 'src/web/index.html',
  from: '  --tint-brand:color-mix(in srgb,var(--brand) 12%,transparent);',
  to: '  --tint-brand-disabled:color-mix(in srgb,var(--brand) 12%,transparent);',
  expect: ['深色 :root 必须定义 --tint-brand'],
  run: UI,
});

M.mutate({
  name: '⑳ 浅色主题 --tint-brand 未定义（原缺陷）',
  file: 'src/web/index.html',
  from: '  --tint-brand:color-mix(in srgb,var(--brand) 10%,transparent);',
  to: '  --tint-brand-disabled:color-mix(in srgb,var(--brand) 10%,transparent);',
  expect: ['浅色 :root[data-theme="light"] 必须定义 --tint-brand'],
  run: UI,
});

M.mutate({
  name: '㉑ .on 激活态退回旧弱样式（只靠背景色，无边界/前景/字重变化）',
  file: 'src/web/index.html',
  from: '#appSearchBtn.on{background:var(--tint-brand);border-color:var(--line-brand);color:var(--fg-1);font-weight:600}',
  to: '#appSearchBtn.on{background:var(--tint-brand);border-color:var(--border);color:var(--fg-2)}',
  expect: ['激活态边框用已定义 --line-brand'],
  run: UI,
});

M.mutate({
  name: '㉒ 组件引用新的未定义令牌（全站 var(--x) 扫描必须抓到）',
  file: 'src/web/index.html',
  from: '#appSearchBtn:disabled{opacity:.45;cursor:not-allowed}',
  to: '#appSearchBtn:disabled{opacity:.45;cursor:not-allowed;color:var(--ghost-token)}',
  expect: ['未定义且无 fallback'],
  run: UI,
});

M.mutate({
  name: '㉓ util.js 的 var(--faint) 回归（另一处未定义令牌）',
  file: 'src/web/util.js',
  from: 'style="color:var(--fg-2)"',
  to: 'style="color:var(--faint)"',
  expect: ['--faint'],
  run: UI,
});

M.mutate({
  name: '㉔ aria-pressed 不再随点击更新（只剩颜色线索）',
  file: 'src/web/app.js',
  from: "b.setAttribute('aria-pressed',on?'true':'false'); ",
  to: '',
  expect: ['点击必须同步 aria-pressed'],
  run: UI,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
