// 批九十五（v0.11.0 patch）：Provider / 应用协议 / CLI 审计修复的变异验证。
//
// 目标：把本批修好的缺陷逐条改回去，`test/provider-cli-hardening.js`（新套件）或
// `test/deepseek-app-contract.js`（T07 契约套件）必须当场红，且失败输出里出现该条 `expect` 关键词
// （关键词 = 断言原文/断言值，防止"红是红了，但不是你改坏的那条"）。
//
// 覆盖（14 条）：
//   应用协议 usage 合并（P0） / 应用模式 usage=null 记 usageUnknown / 坏帧→truncated /
//   sawFrame 收到字节即置位 / 预检 inconclusive 态 / CLI 复用 apiRoot() 单一来源 /
//   CLI 退出码计入 capHit+aborted / finalizeSession jsonMode 静默 / 无 io 回退净化 /
//   sync stdin EOF reject / schedule.parseAt 时·分范围校验 / hasAfter 只认非空依赖 /
//   schedule 删/暂停/恢复不存在 id 非零退出 / 命令层 safeLog 净化。
//
// 用法：node test/mutate/batch95-provider-cli-v0110.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const CONTRACT = () => M.suite('test/deepseek-app-contract.js');
const HARDENING = () => M.suite('test/provider-cli-hardening.js');
const APP_CMD = () => M.suite('test/app-command.js');

// ① [P0] message_delta usage 整体覆盖：input/cache 丢失 → 账本 prompt=0（契约 DS-03 与新套件①）
M.mutate({
  name: '① message_delta usage 整体覆盖 message_start（input/cache 丢失）',
  file: 'src/deepseek-app.js',
  from: '    if (ev.usage) {\n      out.usage = { ...(out.usage || {}), ...ev.usage };\n      onDelta?.({ type: \'usage\', usage: out.usage });\n    }',
  to: '    if (ev.usage) {\n      out.usage = ev.usage; // 变异：整体覆盖（input/cache 丢失）\n      onDelta?.({ type: \'usage\', usage: ev.usage });\n    }',
  expect: ['input_tokens'],
  run: CONTRACT,
});

// ② [P1] 应用模式 usage=null 直接 return：这次调用在账本里完全不存在（连 usageUnknown 都没有）
M.mutate({
  name: '② 应用模式 usage=null 不记账（账本空白、护栏无信号）',
  file: 'src/commands/app.js',
  from: '    const normalized = appUsageToCost(usage);\n    try {\n      const written = recordUsageFn(model, normalized || {}, { requestStartAt, ...(normalized ? {} : { usageUnknown: true }) });',
  to: '    const normalized = appUsageToCost(usage);\n    if (!normalized) return; // 变异：用量缺失直接不记账\n    try {\n      const written = recordUsageFn(model, normalized, { requestStartAt });',
  expect: ['usage 缺失'],
  run: HARDENING,
});

// ③ [P1] 坏帧只 warn+计数：badFrames 无消费者 → 半截回答判成功（truncated=false）
M.mutate({
  name: '③ 坏帧不置 truncated（半截回答被判完整交付）',
  file: 'src/providers/openai-compatible.js',
  from: '  const truncated = badFrames > 0 || (!doneFlag && finish == null && (content.length > 0 || reasoning.length > 0 || calls.size > 0));',
  to: '  const truncated = !doneFlag && finish == null && (content.length > 0 || reasoning.length > 0 || calls.size > 0); // 变异：badFrames 无人消费',
  expect: ['truncated'],
  run: HARDENING,
});

// ④ [P2] sawFrame 只在完整行（含 \\n）后置位：末帧无换行断流 → 重发非幂等 POST（重复计费）
M.mutate({
  name: '④ sawFrame 只在完整行置位（末帧无换行断流 → 重发 POST）',
  file: 'src/providers/openai-compatible.js',
  from: '      if (value.byteLength > 0) onActivity?.();\n',
  to: '',
  expect: ['收到过字节'],
  run: HARDENING,
});

// ⑤ [P2] 已连通但样本不可判定写成 unreachable：60s 失效 → 每回合重探
M.mutate({
  name: '⑤ 预检 inconclusive 态退回 unreachable（60s 后每回合重探）',
  file: 'src/model-discovery.js',
  from: "info.state = info.toolState === 'stable-tools' ? 'ok-tools' : info.toolState === 'unstable-tools' ? 'unstable-tools' : info.toolState === 'unknown' ? 'inconclusive' : 'ok-textonly';",
  to: "info.state = info.toolState === 'stable-tools' ? 'ok-tools' : info.toolState === 'unstable-tools' ? 'unstable-tools' : info.toolState === 'unknown' ? 'unreachable' : 'ok-textonly'; // 变异：并回 unreachable",
  expect: ['不可判定必须判 inconclusive'],
  run: HARDENING,
});

// ⑤b [P2 边界] 已连通但**每一次尝试都失败**仍须判 unreachable（不能被按成功 TTL 缓存）
M.mutate({
  name: '⑤b 全失败结论被当成 inconclusive（按成功 TTL 缓存）',
  file: 'src/model-discovery.js',
  from: "      // 这里显式覆盖，否则\"连上了但全失败\"会被按成功 TTL 缓存 10 分钟。\n      info.state = 'unreachable';\n      info.reason = f.kind;",
  to: '      info.reason = f.kind; // 变异：全失败不覆盖 state',
  expect: ['每一次尝试都失败'],
  run: HARDENING,
});

// ⑥ [P2] CLI 自己再实现一遍「先剥 /v1」：.../anthropic/v1 → .../anthropic → 双拼 /anthropic/anthropic/v1
M.mutate({
  name: '⑥ CLI baseUrl 归一不再复用 apiRoot()（anthropic 前缀双拼）',
  file: 'src/commands/app.js',
  from: 'export function normalizeAppBaseUrl(baseUrl) {\n  return apiRoot(baseUrl);\n}',
  to: 'export function normalizeAppBaseUrl(baseUrl) {\n  return String(baseUrl || \'\').trim().replace(/\\/+$/, \'\').replace(/\\/v1$/i, \'\').replace(/\\/+$/, \'\'); // 变异：自己实现一遍\n}',
  expect: ['anthropic'],
  run: HARDENING,
});

// ⑦ [P1] CLI 退出码漏掉 capHit/aborted（文本模式连 aborted 都不计）
M.mutate({
  name: '⑦ CLI 退出码不计 capHit/aborted（脚本看到 0）',
  file: 'src/cli.js',
  from: '        process.exitCode = res.truncated || res.capHit || res.aborted ? 1 : 0;',
  to: '        process.exitCode = res.truncated ? 1 : 0; // 变异：漏 capHit/aborted',
  expect: ['两个分支都必须计入'],
  run: HARDENING,
});

// ⑧ [P1] finalizeSession 无视 jsonMode：项目记忆提示污染 --format json 的 stdout
M.mutate({
  name: '⑧ finalizeSession 无视 jsonMode（stdout 被项目记忆提示污染）',
  file: 'src/memory.js',
  from: '    if (mem.written && !jsonMode) {',
  to: '    if (mem.written) { // 变异：jsonMode 不静默',
  expect: ['必须完全静默'],
  run: HARDENING,
});

// ⑨ [P1] 无 io 回退到未净化的 console.log：记忆条目（模型产出）直通终端
M.mutate({
  name: '⑨ finalizeSession 无 io 回退不净化（OSC 直通）',
  file: 'src/memory.js',
  from: '        else console.log(sanitizeKeepingSgr(line));',
  to: '        else console.log(line); // 变异：不净化',
  expect: ['无 io 回退路径也必须净化'],
  run: HARDENING,
});

// ⑩ [P1] sync stdin EOF 不 reject 挂起提问：进程悬空、退出码 0
M.mutate({
  name: '⑩ sync 隐藏提问在 stdin EOF 时不 reject（悬空/exit 0）',
  file: 'src/commands/sync.js',
  from: "  rl.on('close', () => {\n    closedError = eofError();\n    while (waiters.length) {",
  to: "  rl.on('close', () => {\n    closedError = eofError();\n    while (false) { // 变异：close 不 reject 挂起提问",
  expect: ['不得 exit 0 空转'],
  run: HARDENING,
});

// ⑪ [P2] parseAt 不校验范围：'99:99' 静默 +81h、'09:60' 静默变 10:00
M.mutate({
  name: '⑪ parseAt 不校验时/分范围（99:99 / 09:60 被静默归一）',
  file: 'src/schedule.js',
  from: "    if (hour > 23 || minute > 59) return null; // v0.11.0 patch：'99:99'/'09:60' 必须拒绝",
  to: '    if (false) return null; // 变异：不校验范围',
  expect: ['99:99'],
  run: HARDENING,
});

// ⑫ [P2] hasAfter 把空数组（命令层固定传 after: []）当成依赖：--at 缺值 → 立即执行
M.mutate({
  name: '⑫ hasAfter 把空数组当依赖（--at 缺值 → 立即执行）',
  file: 'src/schedule.js',
  from: '  const hasAfter = afterList.length > 0;',
  to: '  const hasAfter = afterList.length > 0 || (after !== undefined && after !== null); // 变异：空数组也算依赖',
  expect: ['空 after 数组不是依赖'],
  run: HARDENING,
});

// ⑬ [P1] schedule remove/pause/resume 不存在 id 仍 exit 0
M.mutate({
  name: '⑬ schedule 删不存在的 id 仍 exit 0（脚本无法区分"删掉了"与"什么都没做"）',
  file: 'src/commands/schedule.js',
  from: '    if (!removed) process.exitCode = 1;',
  to: '    if (false) process.exitCode = 1; // 变异：删失败不报错',
  expect: ['删不存在的 id 不得 exit 0'],
  run: HARDENING,
});

// ⑭ [P1] 命令层 console.log 直通：外部内容里的 OSC/CSI 原样输出（写剪贴板/清屏）
M.mutate({
  name: '⑭ 命令层 safeLog 退回不净化（OSC 52 原样输出）',
  file: 'src/commands/schedule.js',
  from: "const safeLog = (/** @type {any} */ ...args) => console.log(...args.map((/** @type {any} */ a) => (typeof a === 'string' ? sanitizeKeepingSgr(a) : a)));",
  to: 'const safeLog = (/** @type {any} */ ...args) => console.log(...args); // 变异：不净化',
  expect: ['OSC'],
  run: HARDENING,
});

if (!M.report()) process.exit(1);
