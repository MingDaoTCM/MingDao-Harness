// 批一百一十五（v0.13.0，H-03 成本 Breakdown + MDH-M-004 CLI 长生成缓冲/阶段/取消）：
// 把本轮每处修复逐个改回缺陷，新建套件（app-cost-breakdown / cli-app-buffer）必须当场红。
//
// 覆盖（29 条）：
//   · H-03 单价表：搜索/抓取 0、未核实标记、OCR 1.5、TTS 0.3、ASR 0.78/小时；
//   · H-03 breakdown：complete/total（未知 ≠ 0）、缺 tool 价 → null、server_tool_use 缺席=0、
//     文件页未知、事件侧兜底、appUsageRecord 挂 breakdown；
//   · H-03 数据源：ASR duration_ms、TTS billedChars、asrSeconds=ceil、TTS 记账、cachestats 白名单/
//     非 token 成本/未完整计价计数、Web done 帧 breakdown、Web filePages；
//   · MDH-M-004 CLI：有界缓冲丢最早、非 TTY 静默、阶段节流、截断提示、拒答不泄漏、取消分支、
//     取消退出码/信号传递、SIGINT 监听器摘除。
//
// 用法：node test/mutate/batch115-cost-cli.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const COST = () => M.suite('test/app-cost-breakdown.js');
const BUFFER = () => M.suite('test/cli-app-buffer.js');

// ---------------------------------------------------------------------------
// H-03 单价表（官方文档日 2026-12-16 / 未核实）
// ---------------------------------------------------------------------------
M.mutate({
  name: '① 服务端搜索按 ¥5/千次计费（2026-11-18 起已并入 token，重复计费）',
  file: 'src/pricing.js',
  from: '  webSearchPer1k: 0,',
  to: '  webSearchPer1k: 5, // 变异：误用独立 Search API 的按次价',
  expect: ['服务端搜索/抓取'],
  run: COST,
});

M.mutate({
  name: '② 单价表标成「已核实」（verified:true，虚假可信）',
  file: 'src/pricing.js',
  from: '  verified: false,',
  to: '  verified: true, // 变异：未核实却标已核实',
  expect: ['单价必须标未核实'],
  run: COST,
});

M.mutate({
  name: '③ 文件解析/OCR 单价改成 0（按页成本消失）',
  file: 'src/pricing.js',
  from: '  filePagePer1k: 1.5,',
  to: '  filePagePer1k: 0, // 变异：OCR 免费',
  expect: ['文件解析/OCR'],
  run: COST,
});

M.mutate({
  name: '④ TTS 计费字符单价改成 0（语音合成免费）',
  file: 'src/pricing.js',
  from: '  ttsPer1kBilledChar: 3 / 10000 * 1000,',
  to: '  ttsPer1kBilledChar: 0, // 变异：TTS 免费',
  expect: ['TTS = ¥3/万'],
  run: COST,
});

// ---------------------------------------------------------------------------
// H-03 breakdown：unknown ≠ 0 / 缺价 → 未完整
// ---------------------------------------------------------------------------
M.mutate({
  name: '⑤ complete 恒 true（缺量/缺价也自称完整）',
  file: 'src/pricing.js',
  from: '  const complete = missing.length === 0;',
  to: '  const complete = true; // 变异：永远「完整」',
  expect: ['缺 usage → complete:false'],
  run: COST,
});

M.mutate({
  name: '⑥ total 在缺量/缺价时也求和（total 不为 null，假完整金额）',
  file: 'src/pricing.js',
  from: '  const total = complete ? sum : null;',
  to: '  const total = sum; // 变异：不完整也给出 total',
  expect: ['缺 usage → complete:false'],
  run: COST,
});

M.mutate({
  name: '⑦ 缺单价时按 0 计价（未知单价写成免费）',
  file: 'src/pricing.js',
  from: '  if (p === null) return null;',
  to: '  if (p === null) return 0; // 变异：未知单价当 0',
  expect: ['搜索次数已知 2'],
  run: COST,
});

M.mutate({
  name: '⑧ server_tool_use 缺席不再归 0（完整 usage 被标成次数未知）',
  file: 'src/pricing.js',
  from: '  if (webSearchRequests === null && tokenComplete) webSearchRequests = 0;',
  to: '  // 变异：缺席不归 0',
  expect: ['server_tool_use 缺席'],
  run: COST,
});

M.mutate({
  name: '⑨ filePages 恒 0（富解析文件页数未知被当成不计页费）',
  file: 'src/pricing.js',
  from: '  const filePages = input.filePages === undefined ? 0 : nonNegativeOrNull(input.filePages);',
  to: '  const filePages = 0; // 变异：忽略页数输入/未知',
  expect: ['富解析文件页数拿不到'],
  run: COST,
});

M.mutate({
  name: '⑩ appUsageRecord 不再把 breakdown 挂进 perf（账本拿不到明细）',
  file: 'src/app-protocol.js',
  from: '    perf.costBreakdown = breakdown;',
  to: '    // 变异：不挂 costBreakdown',
  expect: ['perf.costBreakdown'],
  run: COST,
});

M.mutate({
  name: '⑪ 事件侧兜底不数抓取（blocks 里 open_page 不计）',
  file: 'src/app-protocol.js',
  from: "      if (action === 'search') searchRequests += 1;\n      else if (action === 'open_page' || action === 'read_link' || action === 'find_in_page') fetchRequests += 1;\n    }\n    return { searchRequests, fetchRequests };\n  }\n  // 兜底：searches",
  to: "      if (action === 'search') searchRequests += 1;\n    }\n    return { searchRequests, fetchRequests };\n  }\n  // 兜底：searches",
  expect: ['blocks 兜底'],
  run: COST,
});

// ---------------------------------------------------------------------------
// H-03 数据来源：ASR duration_ms / TTS billedChars 传导
// ---------------------------------------------------------------------------
M.mutate({
  name: '⑫ ASR 又丢掉 duration_ms（只返回 text）',
  file: 'src/deepseek-app.js',
  from: '    const durationMs = Number.isFinite(durationRaw) && durationRaw >= 0 ? durationRaw : null;',
  to: '    const durationMs = null; // 变异：丢时长',
  expect: ['必须保留官方 duration_ms'],
  run: COST,
});

M.mutate({
  name: '⑬ TTS 不再返回 billedChars（计费字符丢失）',
  file: 'src/deepseek-app.js',
  from: '      billedChars = protocol.ttsBilledChars(text);',
  to: '      billedChars = null; // 变异：不返回计费字符',
  expect: ['synthesizeSpeech 返回 billedChars'],
  run: COST,
});

M.mutate({
  name: '⑭ ASR 秒数向下取整（不足 1 秒被漏计）',
  file: 'src/commands/app.js',
  from: '    const asrSeconds = Number.isFinite(asrDurationRaw) && asrDurationRaw >= 0 ? Math.ceil(asrDurationRaw / 1000) : null;',
  to: '    const asrSeconds = Number.isFinite(asrDurationRaw) && asrDurationRaw >= 0 ? Math.floor(asrDurationRaw / 1000) : null; // 变异：向下取整',
  expect: ['asrSeconds=3'],
  run: COST,
});

M.mutate({
  name: '⑮ TTS 入账写 0 计费字符（有记录但用量漏掉）',
  file: 'src/commands/app.js',
  from: '      ttsBilledChars: ttsBilled,',
  to: '      ttsBilledChars: 0, // 变异：计费字符写 0',
  expect: ['TTS 账本'],
  run: COST,
});

// ---------------------------------------------------------------------------
// H-03 cachestats / Web
// ---------------------------------------------------------------------------
M.mutate({
  name: '⑯ costBreakdown 不进账本白名单（写入时被裁掉）',
  file: 'src/cachestats.js',
  from: "    costBreakdown: entry.costBreakdown && typeof entry.costBreakdown === 'object' ? entry.costBreakdown : undefined,",
  to: '    costBreakdown: undefined, // 变异：白名单丢弃',
  expect: ['entry.costBreakdown 与 perf 一致'],
  run: COST,
});

M.mutate({
  name: '⑰ ASR/TTS 非 token 成本不覆盖 entry.cost（又记成 0 假免费）',
  file: 'src/cachestats.js',
  from: '  if (costBreakdown && costBreakdown.tokens && costBreakdown.tokens.applicable === false) {',
  to: '  if (false) { // 变异：非 token 成本不生效',
  expect: ['ASR 整笔成本'],
  run: COST,
});

M.mutate({
  name: '⑱ 未完整计价计数永远 +0（不可见）',
  file: 'src/cachestats.js',
  from: '      incompleteCostCount += 1;',
  to: '      incompleteCostCount += 0; // 变异：不计未完整',
  expect: ['未完整计价计数'],
  run: COST,
});

M.mutate({
  name: '⑲ Web done 帧丢掉 costBreakdown（UI 拿不到本轮明细）',
  file: 'src/web/app-mode-run.js',
  // v0.14.0（H-01）在成功 done 之前新增了 aborted done，两处都用同一段 spread；锚点带上
  // 成功 done 独有的注释行，确保变异落在成功帧（否则只改到 aborted 分支，套件仍绿 = 假逃逸）。
  from: `        // UI 运行条/费用明细可直接用，无需再读账本；旧前端忽略未知字段即可。
        ...(lastCostBreakdown ? { costBreakdown: lastCostBreakdown, costComplete: lastCostBreakdown.complete === true } : {}),`,
  to: `        // UI 运行条/费用明细可直接用，无需再读账本；旧前端忽略未知字段即可。
        ...{}, // 变异：done 帧不带成本明细`,
  expect: ['done 帧必须带 costBreakdown'],
  run: COST,
});

M.mutate({
  name: '⑳ Web 应用模式 filePages 写成 null（无附件的 Web 被标成未完整计价）',
  file: 'src/web/app-mode-run.js',
  // v0.14.0（M-11）：Web 有图片上传时 filePages 传 null（未完整计价）；无图仍是已知 0。
  // 这里把无图分支也改成 null → 未完整计价假阳性，app-cost-breakdown 必须红。
  from: '        filePages: uploadedFileIds.length > 0 ? null : 0,\n      });',
  to: '        filePages: null,\n      });',
  expect: ['Web：usage.server_tool_use 搜索 1 次'],
  run: COST,
});

// ---------------------------------------------------------------------------
// MDH-M-004 CLI 有界缓冲 / 阶段 / 取消
// ---------------------------------------------------------------------------
M.mutate({
  name: '㉑ 有界缓冲不再丢弃最早 delta（回到无界增长）',
  file: 'src/commands/app.js',
  from: '    while (bytes > limit && chunks.length > 1) {',
  to: '    while (false) { // 变异：不丢最早 delta',
  expect: ['超限：丢最早的 delta'],
  run: BUFFER,
});

M.mutate({
  name: '㉒ 非 TTY 也打阶段提示（污染脚本 stderr）',
  file: 'src/commands/app.js',
  from: '  const progressOn = !parsed.json && (overrides.isTTY !== undefined ? overrides.isTTY === true : Boolean(process.stderr.isTTY));',
  to: '  const progressOn = true; // 变异：无视 TTY/--json 判定',
  expect: ['非 TTY：默认不发阶段行'],
  run: BUFFER,
});

M.mutate({
  name: '㉓ 生成中阶段不节流（每个 delta 一行，长流刷屏）',
  file: 'src/commands/app.js',
  from: "    if (next === 'generating' && stage === 'generating' && !opts.force && now - lastStageAt < 1000) return;\n    if (next === stage && !opts.force) return;",
  to: '    // 变异：去掉阶段节流与同阶段去重',
  expect: ['只打 1 次「生成中」'],
  run: BUFFER,
});

M.mutate({
  name: '㉔ 超限截断不再提示「内容过长，前部已省略」',
  file: 'src/commands/app.js',
  from: '    if (truncatedByBuffer && text && !parsed.json) {',
  to: '    if (false) { // 变异：截断提示消失',
  expect: ['超限必须提示'],
  run: BUFFER,
});

M.mutate({
  name: '㉕ 拒答判定失效（被撤正文从缓冲泄漏到 stdout）',
  file: 'src/commands/app.js',
  from: "  const refused = result?.outcome === 'refused' || result?.stopReason === 'refusal' || result?.refused === true;",
  to: '  const refused = false; // 变异：拒答当失败路径输出缓冲',
  expect: ['拒答不得泄漏被撤正文'],
  run: BUFFER,
});

M.mutate({
  name: '㉖ 取消分支失效（未复审正文走正常输出）',
  file: 'src/commands/app.js',
  from: "  if (cancelled || result?.outcome === 'cancelled') {",
  to: '  if (false) { // 变异：取消不拦截',
  expect: ['取消不得输出未通过安全复审的正文'],
  run: BUFFER,
});

M.mutate({
  name: '㉗ 传给 streamAppChat 的不是可 abort 的 signal（SIGINT 无法中止请求）',
  file: 'src/commands/app.js',
  from: '        signal: ac.signal,',
  to: '        signal: new AbortController().signal, // 变异：外部信号永远不 abort',
  expect: ['SIGINT 必须 abort 传入 streamAppChat 的信号'],
  run: BUFFER,
});

M.mutate({
  name: '㉘ 成功后不摘 SIGINT 监听器（每次长生成泄漏一个监听器）',
  file: 'src/commands/app.js',
  from: "  } finally {\n    process.removeListener('SIGINT', onSigint);\n    externalSignal?.removeEventListener?.('abort', onExternalAbort);\n    if (cancelTimer) {",
  to: '  } finally {\n    externalSignal?.removeEventListener?.(\'abort\', onExternalAbort);\n    if (cancelTimer) { // 变异：不摘 SIGINT 监听器',
  expect: ['SIGINT 监听器用完必须摘除'],
  run: BUFFER,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
