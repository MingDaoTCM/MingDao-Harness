// 批九十四（v0.11.0 patch 审计 Agent/工具域）：7 条修复的变异验证（9 条）。
//
// 目标：把本轮修复逐条改回缺陷，对应套件必须当场红，且失败输出里出现该条 `expect` 关键词
// （关键词 = 断言原文，防止"红是红了，但不是你改坏的那条"）。
//
// 覆盖（9 条）：
//   P0 git 配置级外部程序围栏：core.fsmonitor 关闭被删（只读 status 重新执行仓库配置脚本）/
//      子进程 env 退回透传 process.env（API Key 泄漏）/ GIT_* 注入缝不再清空；
//   P1 context：cleanToolPairing 后 tail 为空的成对兜底被删（投影只剩 system）；
//   P1 agent 收尾：io.renderTool 不再单独 try（渲染抛错中断收尾）/ runToolBatch 不再逐项
//      try/catch（收尾抛错连坐整批兄弟）；
//   P2 agent：云端 507 出口退回 markOutcome('done') / 事件步号不再独立递增（重试重号）；
//   P2 bash：超时强杀退回 ok:true（模型把被强杀的命令当成功）。
//
// 不在本批：fs-tools.js 的 glob 扫描截断修复（该文件由 v0.11.0 道3 独占提交，避免共享工作树
// 并发写冲突；对应行为断言在 test/tools-hardening.js glob②）。
//
// 用法：node test/mutate/batch94-agent-tool-v0110.mjs（或 node test/mutate/run.mjs batch94）
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const GIT = 'src/tools/git.js';
const CTX = 'src/context.js';
const AGENT = 'src/agent.js';
const BASH = 'src/tools/bash.js';
const PERM_SUITE = () => M.suite('test/permission-hardening.js');
const CTX_SUITE = () => M.suite('test/agent-context-hardening.js');
const TURN_SUITE = () => M.suite('test/turn-outcome.js');
const TOOLS_SUITE = () => M.suite('test/tools-hardening.js');

// ① P0：core.fsmonitor 围栏被删 → 只读 status 重新执行仓库配置里的脚本。
M.mutate({
  name: '① git 的 -c core.fsmonitor=false 被删（只读 status 执行仓库配置脚本）',
  file: GIT,
  from: "    'core.fsmonitor=false', // 仓库配置的 fsmonitor 钩子/守护进程——只读查询绝不执行",
  to: '    // 变异：fsmonitor 围栏被删除',
  // 双关键词：POSIX 上行为断言（脚本真的会跑）抓到；Windows 上 fsmonitor 钩子可能根本
  // 起不来，由 C2-18 的结构守卫（源码里必须还有 -c core.fsmonitor=false）兜底。
  expect: ['只读 git status 不得执行仓库配置的 fsmonitor 钩子', '必须用 -c core.fsmonitor=false'],
  run: PERM_SUITE,
});

// ② P0：子进程 env 退回透传 process.env → MINGDAO_API_KEY 等敏感变量进入 git 子进程。
M.mutate({
  name: '② git 子进程 env 退回透传 process.env（敏感变量泄漏）',
  file: GIT,
  from: '  const env = { ...buildChildEnv(ctx, ctx?.cfg?.bashEnvFilter !== false) };',
  to: '  const env = { ...process.env }; // 变异：不再过滤敏感变量',
  // 双关键词：POSIX 用 shim 落盘 env 验证；Windows 上 C2-17 跳过，由结构守卫兜底。
  expect: [
    '敏感变量（MINGDAO_API_KEY）不得透传给 git 子进程',
    '不得直接透传 process.env',
    // Windows 上 C2-17 的 shim 用例不跑，先命中的是 C2-18 结构守卫（同一缺陷的另一判据）。
    '子进程 env 必须经 buildChildEnv 构建',
  ],
  run: PERM_SUITE,
});

// ③ P0：GIT_* 注入缝不再清空（GIT_EXTERNAL_DIFF / GIT_CONFIG_* / GIT_DIR…）。
M.mutate({
  name: '③ git 的 GIT_* 注入缝清空被删（外部 diff 等注入缝复活）',
  file: GIT,
  from: "  for (const k of Object.keys(env)) {\n    if (/^GIT_/i.test(k)) delete env[k];\n  }",
  to: '  // 变异：不再清空 GIT_* 注入缝',
  // 双关键词：行为（env dump 里不得出现 GIT_*）+ 结构（清空循环必须存在；Windows 上 C2-17 跳过）。
  expect: ['不得有任何 GIT_*', '必须清空 GIT_* 注入缝'],
  run: PERM_SUITE,
});

// ④ P1：cleanToolPairing 之后「tail 为空」的成对兜底被删 → 预算极紧 + 末条是 tool 时只剩 system。
M.mutate({
  name: '④ context 清理后 tail 为空的成对兜底被删（投影只剩 system）',
  file: CTX,
  from: '    if (projected.length > system.length) return projected;\n    if (!tail.length) return projected;',
  to: '    return projected; // 变异：清理后为空不再成对兜底',
  expect: ['投影不得只剩 system'],
  run: CTX_SUITE,
});

// ⑤ P1：io.renderTool 不再单独 try → 渲染抛错中断收尾（审计/账本/tool 回填全丢）。
M.mutate({
  name: '⑤ finishTool 的 io.renderTool 单独 try 被删（渲染抛错中断收尾）',
  file: AGENT,
  from: [
    '          try { io.renderTool(prep.name, prep.args, result, ms); }',
    '          catch (/** @type {any} */ renderErr) { warnRenderToolFailure(io, prep, renderErr); }',
  ].join('\n'),
  to: '          io.renderTool(prep.name, prep.args, result, ms); // 变异：渲染不再单独 try',
  expect: ['io.renderTool 必须单独包 try'],
  run: TURN_SUITE,
});

// ⑥ P1：runToolBatch 不再逐项 try/catch → 一个收尾抛错让整批拒绝、兄弟结果全丢。
M.mutate({
  name: '⑥ runToolBatch 的逐项 try/catch 被删（收尾抛错连坐整批）',
  file: AGENT,
  from: [
    '    try {',
    "      if (s.status === 'fulfilled') await finishTool(prep, s.value.r, s.value.t0);",
    "      else await finishTool(prep, JSON.stringify({ ok: false, error: String(s.reason?.message || s.reason) }), Date.now());",
    '    } catch (/** @type {any} */ err) {',
    '      try { onFinishError?.(prep, err); } catch {}',
    '    }',
  ].join('\n'),
  to: [
    "    if (s.status === 'fulfilled') await finishTool(prep, s.value.r, s.value.t0);",
    "    else await finishTool(prep, JSON.stringify({ ok: false, error: String(s.reason?.message || s.reason) }), Date.now()); // 变异：不再逐项兜错",
  ].join('\n'),
  expect: ['runToolBatch 必须逐项 try/catch'],
  run: TURN_SUITE,
});

// ⑦ P2：云端 507 出口退回 markOutcome('done') → 账本把失败记成正常完成。
M.mutate({
  name: '⑦ 云端 507 出口退回 markOutcome(\'done\')（账本与真实结局分裂）',
  file: AGENT,
  from: [
    "          markOutcome('error');",
    '          return {',
    '            text: null,',
    "            reasoning: '',",
    '            usage,',
    '            steps,',
    '            finish,',
    '            truncated: false,',
    '            aborted: false,',
    '            upstreamTruncated,',
  ].join('\n'),
  to: [
    "          markOutcome('done'); // 变异：507 失败记成 done",
    '          return {',
    '            text: null,',
    "            reasoning: '',",
    '            usage,',
    '            steps,',
    '            finish,',
    '            truncated: false,',
    '            aborted: false,',
    '            upstreamTruncated,',
  ].join('\n'),
  expect: ['507 出口真实结局是失败'],
  run: TURN_SUITE,
});

// ⑧ P2：事件步号不再独立递增（退回预算步数）→ 内存降级重试对同一步发两次 step.start。
M.mutate({
  name: '⑧ 事件步号独立递增被删（内存降级重试重复 step 号）',
  file: AGENT,
  from: '    eventStep += 1;\n    openStep = { step: eventStep, round };',
  to: '    openStep = { step: eventStep, round }; // 变异：事件步号不再递增',
  expect: ['同一个 step 号不得重复 step.start'],
  run: TURN_SUITE,
});

// ⑨ P2：bash 超时强杀退回 ok:true（模型把被强杀的命令当成功）。
//
// **Windows 显式跳过（打印原因，不静默）**：该变异只改 `child.on('close')` 出口；Windows 上
// 强杀后 close 可能迟迟不到，收尾由 forceTimer 路径完成（那条 `ok: !timedOut` 没被变异），
// 于是套件观测不到 close 出口的变化（CI Windows 腿实测：timedOut 断言先红、与 expect 文案不符）。
// POSIX（CI 三腿 + macOS）仍必须抓到这条——跳过只发生在 win32。
const mutateUnlessWindows = (m) => {
  if (process.platform === 'win32') {
    console.log(`⚠ 跳过：${m.name}（Windows 强杀收尾走 forceTimer 路径，close 出口不可观测）`);
    return;
  }
  M.mutate(m);
};
mutateUnlessWindows({
  name: '⑨ bash 超时 close 出口退回 ok:true',
  file: BASH,
  // v0.11.1（道2）：锚点随 H-7 修复更新——close 出口现在是
  // `ok: !timedOut && code !== null && (code ?? 0) === 0`（非零退出码/code=null 也判失败）。
  // 本条仍只验**超时**维度（改回恒成功），非零退出维度由 batch100 ② 单独覆盖。
  from: '        ok: !timedOut && code !== null && (code ?? 0) === 0,',
  to: '        ok: true, // 变异：超时仍报成功',
  expect: ['超时强杀必须 ok:false'],
  run: TOOLS_SUITE,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
