// 批一百四十（v0.15.0 M-08 agent.js 结构拆分）：拆分后 helper 不变量的变异验证。
//
// 目标：把抽到 src/agent-loop.js / src/agent-tasks.js 的每处判据改回缺陷，
// `test/agent-loop-split.js` 必须当场红（基线先绿）。零网络。
//
// 覆盖：预算推导（端点学习接管 / 温度覆盖）/ 无进展看门狗（fired 标记 / stalled / 子代理快照单调）/
//       工具管线（解析失败拒绝 / 只读去重 / 耗时累加 / 空轮复位）/ 子代理派发（usage 并入）/
//       域内模型出口（json 解析）/ 回合包装层（note 合并）。
// 用法：node test/mutate/batch140-agent-split.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const ALS = () => M.suite('test/agent-loop-split.js');

// ① resolveRunBudget：端点学习值不再接管（学习值低于配置预算时被静默忽略）。
M.mutate({
  name: '① resolveRunBudget 端点学习值被静默忽略',
  file: 'src/agent-loop.js',
  from: '  const budget = learnedApplied ? learnedBudget : configuredBudget;',
  to: '  const budget = configuredBudget; // 变异：忽略端点学习值',
  expect: ['端点学习值低于配置预算时接管'],
  run: ALS,
});

// ② resolveRunBudget：温度不再被 cfg/preset 覆盖（恒回退 0.6）。
M.mutate({
  name: '② resolveRunBudget 温度覆盖失效（恒 0.6）',
  file: 'src/agent-loop.js',
  from: '  const temperature = cfg.temperature ?? preset.temperature ?? 0.6;',
  to: '  const temperature = 0.6; // 变异：忽略 cfg/preset 温度',
  expect: ['温度可被 cfg 覆盖', '温度取 preset'],
  run: ALS,
});

// ③ createWatchdog：fireNoProgress 不再置 noProgressFired（看门狗触发后循环仍可继续）。
M.mutate({
  name: '③ createWatchdog fireNoProgress 漏置 fired 标记',
  file: 'src/agent-loop.js',
  from: '    setNoProgressFired(true);',
  to: '    // 变异：不再标记 fired',
  expect: ['fireNoProgress'],
  run: ALS,
});

// ④ createWatchdog：fireNoProgress 不再置 stalled（把无进展当成正常收尾）。
M.mutate({
  name: '④ createWatchdog fireNoProgress 漏置 stalled',
  file: 'src/agent-loop.js',
  from: '    turnProgress.stalled = true;',
  to: '      turnProgress.stalled = false; // 变异：不置 stalled',
  expect: ['fireNoProgress', 'stalled'],
  run: ALS,
});

// ⑤ createWatchdog：子代理快照允许旧值覆盖新值（进度倒退）。
M.mutate({
  name: '⑤ createWatchdog 子代理快照允许倒退',
  file: 'src/agent-loop.js',
  from: '    if (!prev || rounds + calls >= (Number(prev.modelRounds) || 0) + (Number(prev.toolCalls) || 0)) {',
  to: '    if (true) { // 变异：后到的旧快照覆盖新快照',
  expect: ['只前进不后退'],
  run: ALS,
});

// ⑥ makeToolPipeline：参数解析失败仍执行工具（不拒绝）。
M.mutate({
  name: '⑥ makeToolPipeline 解析失败仍执行工具',
  file: 'src/agent-loop.js',
  from: '      return { tc, name, denied: parsedArgs.message };',
  to: '      return { tc, name, args: {}, isMcp: false }; // 变异：解析失败也执行',
  expect: ['解析失败必须回填 denied'],
  run: ALS,
});

// ⑦ makeToolPipeline：同参只读工具去重缓存失效。
M.mutate({
  name: '⑦ makeToolPipeline 只读去重缓存失效',
  file: 'src/agent-loop.js',
  from: '      if (dedupKey && turnToolCache.has(dedupKey)) {',
  to: '      if (false) { // 变异：去重缓存失效',
  expect: ['命中缓存', 'cached'],
  run: ALS,
});

// ⑧ makeToolPipeline：工具耗时不再累加（费用分账与进度口径漂移）。
M.mutate({
  name: '⑧ makeToolPipeline 工具耗时漏累加',
  file: 'src/agent-loop.js',
  from: '    addToolMs(ms);',
  to: '    // 变异：不累加工具耗时',
  expect: ['累加工具耗时'],
  run: ALS,
});

// ⑨ makeToolPipeline：成功工具轮不复位连续空轮计数（空轮护栏误判）。
M.mutate({
  name: '⑨ makeToolPipeline 成功工具轮漏复位空轮计数',
  file: 'src/agent-loop.js',
  from: '    if (toolOk && repeatedBefore === 0) resetEmptyRounds();',
  to: '    // 变异：不复位空轮计数',
  expect: ['复位连续空轮计数'],
  run: ALS,
});

// ⑩ makeSpawnTask：子代理 prompt 消耗不再并入父回合 usage（费用少计）。
M.mutate({
  name: '⑩ makeSpawnTask 子代理 usage 不并入父回合',
  file: 'src/agent-tasks.js',
  from: '      currentUsage.prompt_tokens += u.prompt_tokens || 0;',
  to: '      // 变异：子代理 prompt 消耗不并入',
  expect: ['usage 并入父回合累加器'],
  run: ALS,
});

// ⑪ makePackLlm：json 模式不再解析正文（调用方拿到 null）。
M.mutate({
  name: '⑪ makePackLlm json 模式不解析正文',
  file: 'src/agent-tasks.js',
  from: '          data = JSON.parse(text.slice(a, b + 1));',
  to: '          data = null; // 变异：json 模式不解析',
  expect: ['json 模式解析'],
  run: ALS,
});

// ⑫ makeRunTurn：clamp/内存降级提示不再并入 note（WebUI done.note 与 CLI 收尾不同源）。
M.mutate({
  name: '⑫ makeRunTurn clamp 提示不并入 note',
  file: 'src/agent-loop.js',
  from: '      r.note = [r.note, ...notes].filter(Boolean).join(\'\\n\');',
  to: '      // 变异：clamp 提示不并入 note',
  expect: ['note 合并'],
  run: ALS,
});

const okAll = M.report();
process.exit(okAll ? 0 : 1);
