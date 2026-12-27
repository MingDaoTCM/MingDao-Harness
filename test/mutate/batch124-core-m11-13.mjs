// 批一百二十四（v0.13.2 核心：报告1 M-11 / M-12 / M-13）：长回合 / 预算 / 结局一致性的变异验证。
//
// 目标：把每处修复逐个改回缺陷，`test/agent-budget-outcome.js` 必须当场红（基线先绿）。
// 覆盖（20 条）：
//   M-11（6）：tools schema 缓存失效 / promptTokens 不含 tools / trim 预算不含 tools /
//             compact 预算不含 tools / prefill 预估不含 tools / 费用预检不含 tools。
//   M-12（8）：step 边界钩子被删 / finally 钩子被删 / 钩子不被 await / 钩子从不被调用 /
//             Web 没接 onMessagesCommitted / 增量 cursor 不前移 / onCompact 不同步 cursor /
//             Web done 帧恒报 done。
//   M-13（6）：settled 丢 status / settled 丢 capHit / turn.end 又按标志位猜 /
//             507 error 出口丢 settled / 截断 capped 出口丢 settled / 护栏 blocked 出口漏 markOutcome。
//
// 用法：node test/mutate/batch124-core-m11-13.mjs
// 注：变异跑本套件时跳过 Web 端到端块（MDH_SKIP_WEB_OUTCOME=1）——Web 接线由结构守卫
//     （M-13⑫）与 agent 级增量提交行为覆盖；Web 端到端本身由默认套件与 `run.mjs` 正常跑。
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const ABO = () => M.suite('test/agent-budget-outcome.js', { MDH_SKIP_WEB_OUTCOME: '1' });

// ─────────────────────────── M-11：tools schema token 进预算 ───────────────────────────

// ① tools schema 缓存失效：同一 schema 每次重算（M-11③④“命中缓存不重复算”当场红）。
M.mutate({
  name: '① M-11 tools schema token 缓存失效（同 schema 重复计数）',
  file: 'src/token-budget.js',
  from: ['  const hit = byHash.get(hash);', '  if (hit !== undefined) return hit;'].join('\n'),
  to: ['  const hit = byHash.get(hash);', '  if (hit !== undefined) byHash.set(hash, hit); // 变异：不 return → 继续重算'].join('\n'),
  expect: ['同一 tools 数组二次调用命中缓存', '等值新数组也不得重算'],
  run: ABO,
});

// ② promptTokens 退回不含 tools（prefill 预告/费用预估随之偏低）。
M.mutate({
  name: '② M-11 promptTokens 退回只数 messages（不含 toolsTokens）',
  file: 'src/agent.js',
  from: '      let promptTokens = toolsTokens;',
  to: '      let promptTokens = 0; // 变异：tools 不进 promptTokens',
  expect: ['prefill 预告的 promptTokens 必须含 toolsTokens'],
  run: ABO,
});

// ③ trim 预算退回不含 tools（消息+tools 顶出预算）。
M.mutate({
  name: '③ M-11 trim 预算退回只用 turnBudget（不减 toolsTokens）',
  file: 'src/agent.js',
  from: '      const messageBudget = Math.max(0, turnBudget - toolsTokens);',
  to: '      const messageBudget = turnBudget; // 变异：tools 不进 trim/compact 预算',
  expect: ['trim 必须把「消息 + tools」裁进预算', 'tools 计入后必须真的裁掉了一部分历史'],
  run: ABO,
});

// ④ compact 触发线退回不含 tools（大工具集下压缩触发太晚）。
M.mutate({
  name: '④ M-11 compact 预算退回 turnBudget（不减 toolsTokens）',
  file: 'src/agent.js',
  from: '            budget: messageBudget,',
  to: '            budget: turnBudget, // 变异：compact 不看 tools',
  expect: ['必须触发自动压缩'],
  run: ABO,
});

// ⑤ prefill 预估的 promptTokens 退回不含 tools。
M.mutate({
  name: '⑤ M-11 prefill 预估的 promptTokens 退回不含 toolsTokens',
  file: 'src/agent.js',
  from: ['          const f = prefillForecast({', '            promptTokens,'].join('\n'),
  to: ['          const f = prefillForecast({', '            promptTokens: promptTokens - toolsTokens,'].join('\n'),
  expect: ['prefill 预告的 promptTokens 必须含 toolsTokens'],
  run: ABO,
});

// ⑥ 费用预检（最坏成本）退回不含 tools。
M.mutate({
  name: '⑥ M-11 费用预检 worst 退回不含 toolsTokens',
  file: 'src/agent.js',
  from: '          const worst = estimateCost(activeModel, promptTokens, turnMaxOutput, null, new Date());',
  to: '          const worst = estimateCost(activeModel, promptTokens - toolsTokens, turnMaxOutput, null, new Date()); // 变异：不含 tools',
  expect: ['费用预检必须在发送前拦截'],
  run: ABO,
});

// ─────────────────────────── M-12：长回合增量落盘 ───────────────────────────

// ⑦ 工具批次完成后的 step 边界钩子被删（assistant/tool 要等 runTurn 返回才落盘）。
M.mutate({
  name: '⑦ M-12 删掉 tool-batch 的 onMessagesCommitted 调用',
  file: 'src/agent.js',
  from: "        await notifyMessagesCommitted(onMessagesCommitted, messages, { step: steps, round, reason: 'tool-batch' }, io);\n",
  to: '',
  expect: ['step 边界必须回调 tool-batch'],
  run: ABO,
});

// ⑧ finally 的兜底钩子被删（abort 等出口的配对补齐消息没有增量落盘）。
M.mutate({
  name: '⑧ M-12 删掉 finally 的 onMessagesCommitted 调用',
  file: 'src/agent.js',
  from: "      await notifyMessagesCommitted(onMessagesCommitted, messages, { step: steps, round, reason: 'turn-finally' }, io);\n",
  to: '',
  expect: ['finally 里还必须兜一次 turn-finally'],
  run: ABO,
});

// ⑨ 钩子不被 await：落盘顺序与下一次模型请求脱钩（崩溃窗口再次出现）。
M.mutate({
  name: '⑨ M-12 tool-batch 钩子不 await（落盘与下一步并发）',
  file: 'src/agent.js',
  from: "        await notifyMessagesCommitted(onMessagesCommitted, messages, { step: steps, round, reason: 'tool-batch' }, io);",
  to: "        void notifyMessagesCommitted(onMessagesCommitted, messages, { step: steps, round, reason: 'tool-batch' }, io); // 变异：不 await",
  expect: ['钩子被 await'],
  run: ABO,
});

// ⑩ 钩子从未被调用（接线形同虚设）。
M.mutate({
  name: '⑩ M-12 notifyMessagesCommitted 直接 return（钩子从不被调用）',
  file: 'src/agent.js',
  from: ['async function notifyMessagesCommitted(hook, messages, info, io) {', "  if (typeof hook !== 'function') return;", '  try {'].join('\n'),
  to: ['async function notifyMessagesCommitted(hook, messages, info, io) {', '  return; // 变异：钩子从不被调用', '  try {'].join('\n'),
  expect: ['step 边界必须回调 tool-batch'],
  run: ABO,
});

// ⑪ Web /api/chat 不再接增量提交钩子（回到「runTurn 返回后才写整轮」）。
M.mutate({
  name: '⑪ M-12 Web 去掉 onMessagesCommitted 接线',
  file: 'src/web/server.js',
  from: '      onMessagesCommitted: createIncrementalMessageCommitter(session.file, withSessionLock, appendMessages, persisted), // v0.13.2（M-12）：step 边界增量落盘\n',
  to: '',
  expect: ['Web /api/chat 必须接入 M-12 增量提交钩子', 'Web 端到端：第一次工具执行后'],
  run: ABO,
});

// ⑫ 增量提交器落盘后 cursor 不前移（重复追加整段历史）。
M.mutate({
  name: '⑫ M-12 增量提交 cursor 不前移（消息重复落盘）',
  file: 'src/web/server.js',
  from: '    cursor.n = messages.length;',
  to: '    void messages; // 变异：cursor 不前移',
  expect: ['正常回合最终落盘必须与内存消息逐条一致'],
  run: ABO,
});

// ⑬ onCompact 整文件重写后 cursor 不同步（下一次增量追加重复/错位）。
M.mutate({
  name: '⑬ M-12 onCompact 重写后不同步增量 cursor',
  file: 'src/web/server.js',
  from: '        persisted.n = msgs.length;\n',
  to: '',
  expect: ['onCompact 重写后必须同步 cursor'],
  run: ABO,
});

// ⑭ Web done SSE 帧恒报 done（丢掉 r.status 的统一结局）。
M.mutate({
  name: '⑭ M-12/M-13 Web done 帧的 status 恒为 done（不取 r.status）',
  file: 'src/web/server.js',
  from: '        ok: true, status: r.status,',
  to: "        ok: true, status: 'done', // 变异：done 恒报 done",
  expect: ['Web done SSE 帧必须下发 status'],
  run: ABO,
});

// ─────────────────────────── M-13：回合结局单一来源 ───────────────────────────

// ⑮ settled 丢掉 status（旧 return 不带 status → 事件流按标志位记成 done）。
M.mutate({
  name: '⑮ M-13 settled 丢掉 status（返回值不再带统一结局）',
  file: 'src/agent.js',
  from: '    const settled = (/** @type {any} */ r) => ({ ...r, status: outcome.status, capHit: outcome.capHit, truncated: outcome.truncated, aborted: outcome.aborted, stalled: outcome.status === \'stalled\' });',
  to: '    const settled = (/** @type {any} */ r) => ({ ...r, capHit: outcome.capHit, truncated: outcome.truncated, aborted: outcome.aborted, stalled: outcome.status === \'stalled\' }); // 变异：丢 status',
  expect: ['返回值 status 应为 error'],
  run: ABO,
});

// ⑯ settled 丢掉 capHit（截断出口旧 bug：返回对象没有 capHit 字段）。
M.mutate({
  name: '⑯ M-13 settled 丢掉 capHit（截断出口不再显式带 capHit）',
  file: 'src/agent.js',
  from: '    const settled = (/** @type {any} */ r) => ({ ...r, status: outcome.status, capHit: outcome.capHit, truncated: outcome.truncated, aborted: outcome.aborted, stalled: outcome.status === \'stalled\' });',
  to: '    const settled = (/** @type {any} */ r) => ({ ...r, status: outcome.status, truncated: outcome.truncated, aborted: outcome.aborted, stalled: outcome.status === \'stalled\' }); // 变异：丢 capHit',
  expect: ['返回值必须显式带 capHit 字段'],
  run: ABO,
});

// ⑰ turn.end 又按 r.stalled/r.aborted/r.capHit 标志位猜（审计原 bug：截断出口被记成 done）。
M.mutate({
  name: '⑰ M-13 turn.end 又按标志位猜 status（截断出口被记成 done）',
  file: 'src/agent.js',
  from: "      status: String(r?.status || 'done'),",
  to: "      status: r?.stalled ? 'stalled' : r?.aborted ? 'aborted' : r?.capHit ? 'capped' : 'done', // 变异：按标志猜",
  expect: ['turn.end status 应为 capped'],
  run: ABO,
});

// ⑱ 507 error 出口丢 settled（审计原 bug：markOutcome('error') 后 return 不带 status）。
M.mutate({
  name: '⑱ M-13 507/内存错误出口不再经 settled 返回（漏 status）',
  file: 'src/agent.js',
  from: ["          markOutcome('error');", '          return settled({'].join('\n'),
  to: ["          markOutcome('error');", '          return ({ // 变异：漏 settled'].join('\n'),
  expect: ['返回值 status 应为 error'],
  run: ABO,
});

// ⑲ 截断续写出口丢 settled（审计原 bug：markOutcome('capped',{truncated:true}) 后 return 不带 capHit/status）。
M.mutate({
  name: '⑲ M-13 截断续写出口不再经 settled 返回（漏 status/capHit）',
  file: 'src/agent.js',
  from: ["            markOutcome('capped', { truncated: true }); // 截断续写也是「预算用尽」：账本/返回值/事件流三口径必须一致（审计报告1 S-1/H-2）", '            return settled({'].join('\n'),
  to: ["            markOutcome('capped', { truncated: true });", '            return ({ // 变异：漏 settled'].join('\n'),
  expect: ['返回值 status 应为 capped'],
  run: ABO,
});

// ⑳ 费用护栏拦截出口漏 markOutcome('blocked')（拒绝被记成 done）。
M.mutate({
  name: '⑳ M-13 费用护栏前置拦截出口漏 markOutcome(blocked)',
  file: 'src/agent.js',
  from: ['            markOutcome(\'blocked\');', '            finishTurn();', '            return settled({'].join('\n'),
  to: ['            finishTurn();', '            return settled({'].join('\n'),
  expect: ['返回值 status 应为 blocked'],
  run: ABO,
});

const okAll = M.report();
process.exit(okAll ? 0 : 1);
