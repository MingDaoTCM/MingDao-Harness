// 批一百四十五（v0.16.0 U-CACHE）：子代理共享前缀 + 缓存分口径（总/主代理/子代理）的变异验证。
//
// 目标（用户 2026-12-31 点名项）：把「子代理共享主代理 system 前缀」「子账累计」「汇总口径」
// 「旧记录兼容夹取」「/cost 与 WebUI 分口径文案」「Web onUsage 逐轮/剩余分账」逐个改回缺陷，
// `test/cache-attribution.js` 必须当场红，且失败输出里出现对应 `expect` 关键词。
//
// 覆盖（30 条）：
//   · 共享前缀：不共享父 system / system 被职责文本替换 / delegation 丢失 / readOnly 文案丢失 /
//     只读 presetTools 交集丢失 / 非只读子代理被收窄；
//   · 子账累计：子代理 usage 不并入总账（v0.4.6 回归）/ 子账 calls 不累计；
//   · 兼容：无子代理也写 sub 字段 / 落盘漏写 sub 字段 / 子账不夹总账 / 负数不夹 0；
//   · 汇总口径：summarize mainRate 退化 / attributionOf mainPrompt 不减子账 /
//     formatCacheSummary 不分口径 / costBreakdown 与月度报告主代理 hit 用总 hit；
//   · Web 接线：onUsage 丢第三参 / 不累计子账 / remaining 不减去已入账子账；
//     agent.js 不传父 system / perf 子账恒零 / onUsage 第三参传累计而非本轮增量 / 不捕获父 system；
//   · 展示：/cost 汇总与月度报告不分口径 / REPL 去掉主代理文案 / WebUI 徽标与仪表盘文案退化。
//
// 用法：node test/mutate/run.mjs batch145（或 node test/mutate/batch145-cache-attribution.mjs）
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const SUITE = () => M.suite('test/cache-attribution.js');
const TASKS = 'src/agent-tasks.js';
const STATS = 'src/cachestats.js';
const AGENT = 'src/agent.js';
const LOOP = 'src/agent-loop.js';
const SERVER = 'src/web/server.js';
const UPDATE = 'src/commands/update.js';
const APP = 'src/web/app.js';

// ① 子代理不共享父 system：parentSystem 恒空（回退旧独立 system）→ 首请求仍无法命中主代理前缀。
M.mutate({
  name: '① 共享前缀失效：parentSystem 恒空（回退旧 system）',
  file: TASKS,
  from: "    const parentSystem = typeof getCurrentSystem === 'function' ? String(getCurrentSystem() || '') : '';",
  to: "    const parentSystem = ''; // 变异：不共享父 system",
  expect: ['子代理 messages[0] 必须复用主代理 system 原文'],
  run: SUITE,
});

// ② 共享前缀失效：messages[0] 仍用子代理职责文本替换父 system。
M.mutate({
  name: '② 共享前缀失效：system 被职责文本替换',
  file: TASKS,
  from: "          { role: 'system', content: parentSystem },",
  to: "          { role: 'system', content: subagentBrief }, // 变异：替换 system",
  expect: ['子代理 messages[0] 必须复用主代理 system 原文'],
  run: SUITE,
});

// ③ delegation 丢失：user 消息只剩原始 prompt（职责/只读限制/汇报要求全丢）。
M.mutate({
  name: '③ delegation 丢失：user 只剩原始 prompt',
  file: TASKS,
  from: '            content: `<subagent_delegation>\\n${subagentBrief}\\n</subagent_delegation>\\n\\n<subagent_task>\\n${prompt}\\n</subagent_task>`,',
  to: '            content: prompt, // 变异：delegation 丢失',
  expect: ['delegation 必须包在 <subagent_delegation> 中'],
  run: SUITE,
});

// ④ readOnly 文案丢失：只读限制/不得写入执行命令出网不再告诉子代理。
M.mutate({
  name: '④ readOnly 文案丢失',
  file: TASKS,
  from: "      (readOnly ? `本次为只读调研任务：只能使用 read/ls/glob/grep/skill/git 工具，不得写入、执行命令或出网。` : '') +",
  to: "      '' + // 变异：只读说明丢失",
  expect: ['只读说明必须保留在 delegation 中'],
  run: SUITE,
});

// ⑤ H-08 回归：只读子代理不再与父 preset 取交集（presetTools 丢失）。
M.mutate({
  name: '⑤ H-08 回归：只读子代理 presetTools 交集丢失',
  file: TASKS,
  from: `        ...(readOnly
          ? { presetTools: [...READONLY_TOOLS_SET].filter((n) => !Array.isArray(cfg.presetTools) || cfg.presetTools.includes(n)), presetName: cfg.presetName || '只读子代理' }
          : {}),`,
  to: `        ...(readOnly
          ? { presetName: cfg.presetName || '只读子代理' }
          : {}), // 变异：只读子代理不再与父 preset 取交集`,
  expect: ['只读子代理 presetTools 必须与父 preset 取交集'],
  run: SUITE,
});

// ⑥ 非只读子代理被收窄：工具集不得比父更窄（否则共享前缀的 tools 段也失配）。
M.mutate({
  name: '⑥ 非只读子代理被收窄（tools 比父更窄）',
  file: TASKS,
  from: `        ...(readOnly
          ? { presetTools: [...READONLY_TOOLS_SET].filter((n) => !Array.isArray(cfg.presetTools) || cfg.presetTools.includes(n)), presetName: cfg.presetName || '只读子代理' }
          : {}),`,
  to: `        ...(readOnly
          ? { presetTools: [...READONLY_TOOLS_SET].filter((n) => !Array.isArray(cfg.presetTools) || cfg.presetTools.includes(n)), presetName: cfg.presetName || '只读子代理' }
          : { presetTools: ['read'] }), // 变异：非只读子代理被收窄`,
  expect: ['非只读子代理工具集不得比父更窄'],
  run: SUITE,
});

// ⑦ v0.4.6 回归：子代理 usage 不再并入父回合总账（CLI/REPL/护栏漏计）。
M.mutate({
  name: '⑦ 子代理 usage 不再并入父回合总账（v0.4.6 回归）',
  file: TASKS,
  from: `      currentUsage.prompt_tokens += u.prompt_tokens || 0;
      currentUsage.completion_tokens += u.completion_tokens || 0;
      if (Number.isFinite(u.prompt_cache_hit_tokens)) {
        currentUsage.prompt_cache_hit_tokens = (currentUsage.prompt_cache_hit_tokens || 0) + u.prompt_cache_hit_tokens;
      }
      if (Number.isFinite(u.prompt_cache_miss_tokens)) {
        currentUsage.prompt_cache_miss_tokens = (currentUsage.prompt_cache_miss_tokens || 0) + u.prompt_cache_miss_tokens;
      }
      // v0.16.0 U-CACHE：子代理子账单独累计（不往 usage 对象加字段，避免影响既有 deepEqual）；`,
  to: `      // 变异：子代理 usage 不再并入父回合总账
      // v0.16.0 U-CACHE：子代理子账单独累计（不往 usage 对象加字段，避免影响既有 deepEqual）；`,
  expect: ['子代理 prompt 必须并入父 usage'],
  run: SUITE,
});

// ⑧ 子账 calls 不累计（子代理次数恒 0 → 分口径不触发）。
M.mutate({
  name: '⑧ 子账 calls 不累计',
  file: TASKS,
  from: '        currentSubUsage.calls += 1;',
  to: '        // 变异：子账 calls 不累计',
  expect: ['子账必须单独累计（calls=1）'],
  run: SUITE,
});

// ⑨ 无子代理也写 sub* 字段（旧记录/无子代理记录不再逐字不变）。
M.mutate({
  name: '⑨ 无子代理也写 sub 字段（兼容破坏）',
  file: STATS,
  from: '  const hasSub = !!rawSub && (subCalls > 0 || subPrompt > 0 || subCompletion > 0 || subHit > 0 || subMiss > 0);',
  to: '  const hasSub = true; // 变异：无子代理也写 sub 字段',
  expect: ['无子代理记录不得写 sub* 字段'],
  run: SUITE,
});

// ⑩ 落盘行漏写子账字段（recordUsage 写出的 entry 无 sub*）。
M.mutate({
  name: '⑩ 落盘行漏写子账字段',
  file: STATS,
  from: '    subPrompt: entry.subPrompt != null && Number.isFinite(Number(entry.subPrompt)) ? Number(entry.subPrompt) : undefined,',
  to: '    subPrompt: undefined, // 变异：子账字段不落盘',
  expect: ['有子代理时 entry 必须落盘 sub* 字段'],
  run: SUITE,
});

// ⑪ summarize 主代理命中率直接等于总口径（分口径名存实亡）。
M.mutate({
  name: '⑪ summarize mainRate 退化为总口径',
  file: STATS,
  from: '  sum.mainRate = sum.mainHit + sum.mainMiss > 0 ? sum.mainHit / (sum.mainHit + sum.mainMiss) : null;',
  to: '  sum.mainRate = sum.rate; // 变异：主代理命中率=总口径',
  expect: ['主代理命中率应为 600/700'],
  run: SUITE,
});

// ⑫ attributionOf 主代理 prompt 不减子账（主/子 prompt 相加超总账）。
M.mutate({
  name: '⑫ attributionOf mainPrompt 不减子账',
  file: STATS,
  from: '    mainPrompt: prompt - subPrompt,',
  to: '    mainPrompt: prompt, // 变异：主代理 prompt 不减子账',
  expect: ['主代理分量=总-子'],
  run: SUITE,
});

// ⑬ 子账上界不夹取（子账可超总账 → 主代理为负）。
M.mutate({
  name: '⑬ 子账不夹总账（可超总账）',
  file: STATS,
  from: '  return Math.min(n, t);',
  to: '  return n; // 变异：子账不夹到总账',
  expect: ['超总账 subPrompt 必须夹到总 prompt'],
  run: SUITE,
});

// ⑭ 负数子账不按 0 夹取（脏数据污染主代理/总口径）。
M.mutate({
  name: '⑭ 负数子账不按 0 夹取',
  file: STATS,
  from: '  if (!Number.isFinite(n) || n <= 0 || !Number.isFinite(t) || t <= 0) return 0;',
  to: '  if (!Number.isFinite(n) || !Number.isFinite(t) || t <= 0) return 0; // 变异：负数不夹 0',
  expect: ['负数子账必须全部按 0 夹取'],
  run: SUITE,
});

// ⑮ formatCacheSummary 不分口径（/cache 只剩总命中率）。
M.mutate({
  name: '⑮ formatCacheSummary 不分口径',
  file: STATS,
  from: '  const hasSub = Number(sum.subCalls || 0) > 0 || sum.subRate != null;',
  to: '  const hasSub = false; // 变异：摘要不分口径',
  expect: ['/cache 摘要必须显示主代理命中率'],
  run: SUITE,
});

// ⑯ costBreakdown 主代理 hit 直接用总 hit（主代理命中率虚高/等于总口径）。
M.mutate({
  name: '⑯ costBreakdown 主代理 hit 用总 hit',
  file: STATS,
  from: '    mainHit += a.mainHit;',
  to: '    mainHit += a.hit; // 变异：主代理 hit 用总 hit',
  expect: ['costBreakdown 主代理命中率必须分口径'],
  run: SUITE,
});

// ⑰ 月度报告主代理 hit 直接用总 hit。
M.mutate({
  name: '⑰ 月度报告主代理 hit 用总 hit',
  file: STATS,
  from: '    m.mainHit += a.mainHit;',
  to: '    m.mainHit += a.hit; // 变异：月度主代理 hit 用总 hit',
  expect: ['月度报告必须分主代理命中率'],
  run: SUITE,
});

// ⑱ Web onUsage 丢第三参（逐轮账带不上子代理分量）。
M.mutate({
  name: '⑱ Web onUsage 丢第三参 subDelta',
  file: SERVER,
  from: '    const onUsage = (/** @type {string} */ modelName, /** @type {any} */ delta, /** @type {any} */ subDelta) => {',
  to: '    const onUsage = (/** @type {string} */ modelName, /** @type {any} */ delta) => { // 变异：丢第三参',
  expect: ['Web onUsage 必须接收第三参 subDelta'],
  run: SUITE,
});

// ⑲ Web onUsage 不累计/不透传子账（逐轮账 perf 为 null）。
M.mutate({
  name: '⑲ Web onUsage 不累计/不透传子账',
  file: SERVER,
  from: '      const subPerf = recordSubDelta(recorded, subDelta); // v0.16.0 U-CACHE：第三参=本轮子代理增量，随该轮以 perf.subagentUsage 落账',
  to: '      const subPerf = null; // 变异：子代理增量不落账',
  expect: ['Web onUsage 必须累计子代理增量（子账）'],
  run: SUITE,
});

// ⑳ Web remaining 子代理量不减去已逐轮入账的子账（子账被重复计入）。
M.mutate({
  name: '⑳ Web remaining 子账不减去已入账部分',
  file: SERVER,
  from: '      prompt_tokens: Math.max(0, (total?.prompt_tokens || 0) - (recorded.sub.prompt_tokens || 0)),',
  to: '      prompt_tokens: Math.max(0, (total?.prompt_tokens || 0)), // 变异：不减去已入账子账',
  expect: ['remaining 子代理量必须 = 子账总量 − 已逐轮入账子账'],
  run: SUITE,
});

// ㉑ agent.js 不把父 system 传给 spawnTask（共享前缀断链）。
M.mutate({
  name: '㉑ agent.js 不把父 system 传给 spawnTask',
  file: AGENT,
  from: '    getCurrentSystem: () => currentSystemPrompt, getCurrentSubUsage: () => currentSubUsage,',
  to: "    getCurrentSystem: () => '', getCurrentSubUsage: () => currentSubUsage, // 变异：不传父 system",
  expect: ['agent.js 必须把父 system 传给 spawnTask'],
  run: SUITE,
});

// ㉒ agent.js perf 子账 getter 恒零（→ 分口径不触发）。
M.mutate({
  name: '㉒ agent.js perf 子账 getter 恒零',
  file: AGENT,
  from: 'getSubUsage: () => snapshotSubUsage(subUsage),',
  to: 'getSubUsage: () => ({ prompt_tokens: 0, completion_tokens: 0, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 0, calls: 0 }), // 变异：子账恒零',
  expect: ['perf.subagentUsage 必须是子代理子账'],
  run: SUITE,
});

// ㉚ agent-loop.js makeTurnPerf 不输出子账（恒零 → 分口径不触发）。
M.mutate({
  name: '㉚ makeTurnPerf 不输出子账',
  file: LOOP,
  from: '    subagentUsage: getSubUsage(), // v0.16.0 U-CACHE：子代理分量快照（总 usage 仍含子代理）',
  to: '    subagentUsage: { prompt_tokens: 0, completion_tokens: 0, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 0, calls: 0 }, // 变异：不输出子账',
  expect: ['perf.subagentUsage 必须是子代理子账'],
  run: SUITE,
});

// ㉓ agent.js onUsage 第三参传累计子账而非本轮增量（多轮边界会重复入账）。
M.mutate({
  name: '㉓ agent.js onUsage 第三参传累计而非本轮增量',
  file: AGENT,
  from: '        }, subUsageDelta(subUsage, roundSubStart)); // v0.16.0 U-CACHE：第三参 = 本轮子代理增量',
  to: '        }, snapshotSubUsage(subUsage)); // 变异：第三参传累计而非本轮增量',
  expect: ['onUsage 第三参必须是本轮子代理增量'],
  run: SUITE,
});

// ㉔ agent.js runTurnInner 不捕获 messages[0] 的 system 原文（共享前缀断链）。
M.mutate({
  name: '㉔ runTurnInner 不捕获父 system 原文',
  file: AGENT,
  from: "    currentSystemPrompt = messages?.[0]?.role === 'system' && typeof messages?.[0]?.content === 'string' ? messages[0].content : '';",
  to: "    currentSystemPrompt = ''; // 变异：不捕获父 system",
  expect: ['runTurnInner 必须捕获 messages[0] 的 system 原文'],
  run: SUITE,
});

// ㉕ CLI 月度报告不分口径（hasSub 恒 false）。
M.mutate({
  name: '㉕ CLI 月度报告不分口径',
  file: UPDATE,
  from: '      const hasSub = subCalls > 0 || r.subRate != null;',
  to: '      const hasSub = false; // 变异：月度报告不分口径',
  expect: ['月度报告必须显示主代理命中率'],
  run: SUITE,
});

// ㉖ CLI /cost 汇总 hitText 不分口径（有子代理仍走旧「命中」文案）。
M.mutate({
  name: '㉖ CLI /cost 汇总 hitText 不分口径',
  file: UPDATE,
  from: '        if (!(Number(r.subCalls || 0) > 0 || r.subRate != null)) return',
  to: '        if (true) return',
  expect: ['/cost 汇总输出必须含「主代理命中」分口径文案'],
  run: SUITE,
});

// ㉗ REPL /cost（costBoxLines）去掉「主代理命中率」文案（v0.16.0 结构收口后锚点在 cachestats.js）。
M.mutate({
  name: '㉗ REPL /cost（costBoxLines）去掉主代理命中率文案',
  file: STATS,
  from: '主代理命中率  ',
  to: '命中率  ',
  expect: ['REPL /cost 必须显示主代理命中率'],
  run: SUITE,
});

// ㉘ WebUI 费用徽标分口径条件失效（有子代理仍只显示总命中率）。
M.mutate({
  name: '㉘ WebUI 徽标分口径条件失效',
  file: APP,
  from: '  const hasSub=Number(bd.subCalls||0)>0||bd.subRate!=null;',
  to: '  const hasSub=false; // 变异：徽标不分口径',
  expect: ['费用徽标分口径必须以子代理数据为条件'],
  run: SUITE,
});

// ㉙ WebUI 省钱仪表盘去掉「含子代理总命中率」文案。
M.mutate({
  name: '㉙ WebUI 仪表盘去掉含子代理总命中率文案',
  file: APP,
  from: "    ? '含子代理总命中率 '+(totalRate!=null?(totalRate*100).toFixed(1)+'%':'—')+' · 主代理命中率 '+",
  to: "    ? '命中率 '+(totalRate!=null?(totalRate*100).toFixed(1)+'%':'—')+' · 主代理命中率 '+",
  expect: ['省钱仪表盘必须分口径显示主代理 / 含子代理总命中率'],
  run: SUITE,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
