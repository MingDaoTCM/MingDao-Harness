// 批一百二十七（v0.13.2，报告1 M-17-b）：三个「>150 行且 0 条变异」的高价值模块补变异守卫。
//
// 背景：`node scripts/mutation-coverage.mjs` 的盲区清单（v0.13.x 实测 8 个 >150 行模块、2183 行
// 代码一条变异都没有）里挑了 3 个**无人在改**、且已有行为断言的模块：
//   · src/tokenizer.js（302 行，上下文预算/压缩/费用的计数底座 —— 计错 = 预算悄悄偏）
//   · src/compact.js（154 行，长会话自动压缩 —— 触发线/摘要回退/中断）
//   · src/ui.js（600 行，终端转义净化 / io.print 过滤 / box 宽度）
//
// 只做变异守，**不改这些模块的源码**。断言全部来自既有套件/ smoke 节（基线先绿）：
//   test/bench/bench-tokenizer.mjs → tokenizer 官方黄金值 / 特殊 token / DeepSeek 精确计数
//   section 97  → makeTokenCounter 的 identity 稳定（context.js 缓存守卫）
//   section 32  → compactConversation 触发/摘要/用量/失败回退/滞回
//   section 119 → compact 的 triggerRatio 越界夹上限+告警
//   section 62  → sanitizeTerminal（OSC/CSI/C0）
//   section 83  → sanitizeKeepingSgr（保 SGR、剥 OSC/清屏）+ io.print 必须走过滤
//   section 66  → box 边框行宽一致（CJK 按 2 列）
//   test/verify-release.js → 审计 L-01：Gitee token 只走 Authorization 头、不得拼回 URL query
//
// 注：smoke 有两个 `// ---------- 14.` 节头（Provider 中断 / 精确 tokenizer），
// extractSection 只认第一个 → tokenizer 的黄金值用 bench-tokenizer（同一组金值断言）来跑。
//
// 用法：node test/mutate/batch127-mutation-gaps.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const TOK_BENCH = () => M.suite('test/bench/bench-tokenizer.mjs');
const TOK97 = () => M.section('97');
const COMPACT32 = () => M.section('32');
const COMPACT119 = () => M.section('119');
const UI62 = () => M.section('62');
const UI83 = () => M.section('83');
const UI66 = () => M.section('66');
const VERIFY = () => M.suite('test/verify-release.js');

// ─────────────────────────────────────────────────────────────────────────────
// src/tokenizer.js —— 5 条
// ─────────────────────────────────────────────────────────────────────────────

// ① countTokens 对 DeepSeek 模型也走启发式（官方词表形同虚设；预算/压缩/费用口径全偏）
M.mutate({
  name: '① tokenizer：countTokens 的 DeepSeek 精确计数退化为启发式（官方词表形同虚设）',
  file: 'src/tokenizer.js',
  from: '  const n = countDeepseek(s);',
  to: '  const n = heuristicTokens(s); // 变异：DeepSeek 也走启发式估算',
  expect: ['黄金值'],
  run: TOK_BENCH,
});

// ② DeepSeek 模型不再走官方词表（全部退化为启发式估算）
M.mutate({
  name: '② tokenizer：isTokenizable 的 deepseek 前缀判断失效（DeepSeek 也走启发式）',
  file: 'src/tokenizer.js',
  from: "  if (modelName.startsWith('deepseek')) return true;",
  to: "  if (modelName.startsWith('deepseek')) return false; // 变异：DeepSeek 模型也走启发式估算",
  expect: ['黄金值'],
  run: TOK_BENCH,
});

// ③ 特殊 token（added_tokens）多计数：`前<｜begin▁of▁sentence｜>后` 应从 3 变 4
M.mutate({
  name: '③ tokenizer：added token 自身计 2（特殊 token 嵌入正文多算）',
  file: 'src/tokenizer.js',
  from: '      total += 1; // added token 自身计 1',
  to: '      total += 2; // 变异：added token 自身计 2',
  expect: ['黄金值'],
  run: TOK_BENCH,
});

// ④ 丢掉每个预分词片段的 BPE 合并结果（每片段只计 1）——计数从「官方值」变成「片段数」
M.mutate({
  name: '④ tokenizer：countGap 每个预分词片段只计 1（丢 BPE 合并）',
  file: 'src/tokenizer.js',
  from: '  for (const m of pretokenize(piece)) total += countPiece(m, d);',
  to: '  for (const m of pretokenize(piece)) total += 1; // 变异：每片段只计 1（丢 BPE 合并）',
  expect: ['黄金值'],
  run: TOK_BENCH,
});

// ⑤ makeTokenCounter 不再按模型名缓存函数对象（identity 不稳 → context.js 消息缓存永远 miss）
M.mutate({
  name: '⑤ tokenizer：makeTokenCounter 每次返回新函数（identity 失配，token 缓存白算）',
  file: 'src/tokenizer.js',
  from: '  const cached = tokenCounterCache.get(key);\n  if (cached) return cached;',
  to: '  const cached = tokenCounterCache.get(key);\n  if (false) return cached; // 变异：不返回缓存函数对象',
  expect: ['同一模型的计数器必须是同一个函数对象'],
  run: TOK97,
});

// ─────────────────────────────────────────────────────────────────────────────
// src/compact.js —— 5 条
// ─────────────────────────────────────────────────────────────────────────────

// ⑥ 默认提前压缩线 80% → 120%：90% 预算时不再触发（滞回缓冲失效，压缩直到超窗才发生）
M.mutate({
  name: '⑥ compact：默认触发线 80% → 120%（90% 预算不再提前压缩）',
  file: 'src/compact.js',
  from: 'const DEFAULT_TRIGGER_RATIO = 0.8;',
  to: 'const DEFAULT_TRIGGER_RATIO = 1.2; // 变异：提前压缩线抬到 120%',
  expect: ['达预算 90% 应提前触发压缩'],
  run: COMPACT32,
});

// ⑦ 被裁段落 token 数恒 0：用量口径里 droppedTokens 丢失（`>= 2000` 的最小阈值失效）
M.mutate({
  name: '⑦ compact：droppedTokens 累加被清零（被裁段落 token 口径丢失）',
  file: 'src/compact.js',
  from: '  for (let i = 1; i < boundary; i++) droppedTokens += sizes[i];',
  to: '  for (let i = 1; i < boundary; i++) droppedTokens += 0; // 变异：droppedTokens 恒 0',
  expect: ['被裁段落应满足最小阈值'],
  run: COMPACT32,
});

// ⑧ 摘要用量不带回（费用归因丢一次真实的大额请求；r1.usage 必须带 prompt_tokens）
M.mutate({
  name: '⑧ compact：摘要 usage 不带回（费用归因丢一次真实请求）',
  file: 'src/compact.js',
  from: [
    '    const j = JSON.parse(String(res?.text || \'\').trim());',
    '    text = String(j?.summary || \'\').trim();',
    '    usage = res?.usage || null;',
  ].join('\n'),
  to: [
    '    const j = JSON.parse(String(res?.text || \'\').trim());',
    '    text = String(j?.summary || \'\').trim();',
    '    usage = null; // 变异：摘要用量不带回',
  ].join('\n'),
  expect: ['摘要用量应带回计入费用'],
  run: COMPACT32,
});

// ⑨ JSON 结构化输出解析失败后不再回退纯文本（网关不支持 json_object 就永远压不了）
M.mutate({
  name: '⑨ compact：json 解析失败后不再回退纯文本（网关不支持 json_object 即压缩失败）',
  file: 'src/compact.js',
  from: [
    '  if (!text) {',
    '    try {',
    '      const res = await provider.chat({ ...base, ...withSignal, maxTokens: 1024 });',
  ].join('\n'),
  to: [
    '  if (false) { // 变异：不再回退纯文本',
    '    try {',
    '      const res = await provider.chat({ ...base, ...withSignal, maxTokens: 1024 });',
  ].join('\n'),
  expect: ['json 解析失败后应回退纯文本一次'],
  run: COMPACT32,
});

// ⑩ compactTrigger > 1 不再夹上限也不告警（自动压缩永久失效，长会话涨到窗口上限）
M.mutate({
  name: '⑩ compact：triggerRatio 越界（>1）不再夹上限也不告警（自动压缩永久失效）',
  file: 'src/compact.js',
  from: '  if (Number.isFinite(triggerIn) && triggerIn > 1) {',
  to: '  if (Number.isFinite(triggerIn) && triggerIn > 100) { // 变异：越界值（如 2）不夹上限也不告警',
  expect: ['越界值必须告警'],
  run: COMPACT119,
});

// ─────────────────────────────────────────────────────────────────────────────
// src/ui.js —— 5 条
// ─────────────────────────────────────────────────────────────────────────────

// ⑪ sanitizeTerminal 不再剥 OSC（改窗口标题 / OSC 52 写剪贴板 / 伪造界面）
M.mutate({
  name: '⑪ ui：sanitizeTerminal 的 OSC 剥离变成原样保留（改窗口标题/OSC 52 写剪贴板）',
  file: 'src/ui.js',
  from: String.raw`    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '') // OSC …（BEL 或 ST 结束）`,
  to: String.raw`    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '$&') // 变异：OSC 原样保留`,
  expect: ['OSC 序列（改窗口标题）必须被剥掉'],
  run: UI62,
});

// ⑫ sanitizeTerminal 的 C0 过滤放行 \r（回车键可覆盖已打印的行，伪造界面）
M.mutate({
  name: '⑫ ui：sanitizeTerminal 放行 \\r（回车覆盖已打印行，可伪造界面）',
  file: 'src/ui.js',
  from: String.raw`    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ''); // 保留 \t(09) \n(0a)，其余 C0/DEL 丢弃`,
  to: String.raw`    .replace(/[\x00-\x08\x0b-\x0c\x0e-\x1f\x7f]/g, ''); // 变异：放行 \r（0x0d）`,
  expect: ['回车必须被剥掉'],
  run: UI62,
});

// ⑬ sanitizeKeepingSgr 的 SGR 白名单变成「全部 ESC 原样保留」（清屏/OSC 漏网）
M.mutate({
  name: '⑬ ui：sanitizeKeepingSgr 白名单失效（非 SGR 的 OSC/清屏 CSI 也原样保留）',
  file: 'src/ui.js',
  from: String.raw`    (/** @type {string} */ m) => (/^\x1b\[[0-9;?]*[ -/]*m$/.test(m) ? m : '')`,
  to: String.raw`    (/** @type {string} */ m) => m // 变异：放行所有 ESC 序列（非 SGR CSI 也留）`,
  expect: ['OSC 必须全剥'],
  run: UI83,
});

// ⑭ io.print 绕过 sanitizeKeepingSgr 直通 console.log（模型/文件内容直入终端）
M.mutate({
  name: '⑭ ui：io.print 绕过 sanitizeKeepingSgr 直通 console.log（OSC/清屏进入终端）',
  file: 'src/ui.js',
  from: '      if (!quiet) console.log(sanitizeKeepingSgr(text));',
  to: '      if (!quiet) console.log(text); // 变异：io.print 不净化，直通 console.log',
  expect: ['io.print 的输出里不得有 OSC'],
  run: UI83,
});

// ⑮ CJK/全角显示宽度按 1 列计（box 边框的每行显示宽度不再一致）
M.mutate({
  name: '⑮ ui：displayWidth 不再按 2 列计 CJK/全角（box 边框行宽不等）',
  file: 'src/ui.js',
  from: '    w += wide ? 2 : 1;',
  to: '    w += 1; // 变异：CJK/全角按 1 列计',
  expect: ['每行显示宽度必须一致'],
  run: UI66,
});

// ─────────────────────────────────────────────────────────────────────────────
// scripts/verify-release.mjs —— 1 条（v0.13.2 审计 L-01 修复的回归守）
// ─────────────────────────────────────────────────────────────────────────────

// ⑯ Gitee token 又被拼回 URL query（会进代理/服务端访问日志与错误上报）
M.mutate({
  name: '⑯ L-01：Gitee token 又拼回 URL query（access_token 进访问日志/代理日志）',
  file: 'scripts/verify-release.mjs',
  from: [
    '    url: `https://gitee.com/api/v5/repos/${REPO.owner}/${REPO.name}/releases/tags/${encodeURIComponent(tag)}`,',
    '    headers: giteeToken ? { Authorization: `token ${giteeToken}` } : {},',
  ].join('\n'),
  to: [
    '    url: `https://gitee.com/api/v5/repos/${REPO.owner}/${REPO.name}/releases/tags/${encodeURIComponent(tag)}${giteeToken ? `?access_token=${giteeToken}` : \'\'}` ,',
    '    headers: {}, // 变异：token 又拼回 URL query',
  ].join('\n'),
  expect: ['Gitee token 绝不能拼进 URL'],
  run: VERIFY,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
