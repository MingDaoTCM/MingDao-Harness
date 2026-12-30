// 批一百二十（v0.13.0，审计 H-08：只读子代理从 READONLY_TIER_SET 继承了 fetch，可绕过出网确认）。
//
// 对应回归套件：test/readonly-subagent-fetch.js（12 项：单一来源导出关系 / 只读子代理 schema /
// net off·warn+allow·block+allow 三态下 fetch 被拒 / 写工具被拒 + read 仍可用 / 普通子代理 fetch
// 走 permission.check / task 既有语义 / 源码绊线）。
//
// 覆盖（12 条）：
//   ① agent 的 READONLY_TOOLS_SET 改回从 READONLY_TIER_SET 派生（H-08 原缺陷）
//   ② 只读子代理不再收紧 schema（fetch/写工具重新发给模型）
//   ③ fetch 重新加回 READONLY_TOOLS（只读自动放行集）
//   ④ NET_TOOLS 不再归 fetch
//   ⑤ READONLY_TIER_SET 又写回手写第二份字面量（值相同、来源漂移）
//   ⑥ READONLY_TIER_SET 混入非只读工具 write（可见集漂移）
//   ⑦ 收口过度：READONLY_TOOLS_SET 把 read 也剔掉
//   ⑧ task(readOnly:true) 的自动放行被误删（既有语义回归）
//   ⑨ READONLY_TOOLS_SET 不再显式剔除 NET_TOOLS（防线被删）
//   ⑩ agent 把只读集写死成第二份字面量（值对但不是从 READONLY_TOOLS 派生）
//   ⑪ READONLY_TIER_SET 丢掉 todo/task（只读档不能再派只读子代理）
//   ⑫ READONLY_TIER_SET 丢掉 NET_TOOLS（只读档看不到 fetch）
//
// 用法：node test/mutate/batch120-readonly-fetch.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const SUITE = () => M.suite('test/readonly-subagent-fetch.js');
const AGENT = 'src/agent.js';
const INDEX = 'src/tools/index.js';
const FLOW = 'src/tools-flow.js';

const DERIVE = '  const READONLY_TOOLS_SET = new Set([...READONLY_TOOLS].filter((n) => n !== \'task\' && n !== \'todo\' && !NET_TOOLS.has(n)));';
const TIER = 'export const READONLY_TIER_SET = new Set([...READONLY_TOOLS, ...NET_TOOLS, \'todo\', \'task\']);';
const PRESET_BLOCK = [
  '        ...(readOnly',
  "          ? { presetTools: [...READONLY_TOOLS_SET].filter((n) => !Array.isArray(cfg.presetTools) || cfg.presetTools.includes(n)), presetName: cfg.presetName || '只读子代理' }",
  '          : {}),',
].join('\n');

// ① 核心回归：只读子代理的 allowed 集改回从「只读档可见集」派生（H-08 原文形态）。
M.mutate({
  name: '① READONLY_TOOLS_SET 改回从 READONLY_TIER_SET 派生（H-08 原缺陷）',
  file: AGENT,
  from: DERIVE,
  to: '  const READONLY_TOOLS_SET = new Set([...READONLY_TIER_SET].filter((n) => n !== \'task\' && n !== \'todo\')); // 变异：可见集当放行集',
  expect: ['只读子代理的工具 Schema 不得含 fetch'],
  run: SUITE,
});

// ② schema 收紧被删：只读子代理重新收到 fetch（以及写工具），"不提供"这一层失守。
M.mutate({
  name: '② 只读子代理不再收紧 schema（fetch/写工具重新发给模型）',
  file: 'src/agent-tasks.js',
  from: PRESET_BLOCK,
  to: '        // 变异：只读子代理不再收紧 schema（fetch/写工具重新发给模型）',
  expect: ['只读子代理的工具 Schema 不得含 fetch'],
  run: SUITE,
});

// ③ fetch 重新加回 READONLY_TOOLS：权限引擎把它当只读（C3 回归 + H-08 连带失效）。
M.mutate({
  name: '③ fetch 重新加回 READONLY_TOOLS（只读自动放行集）',
  file: INDEX,
  from: "export const READONLY_TOOLS = new Set(['read', 'glob', 'grep', 'ls', 'skill', 'git']);",
  to: "export const READONLY_TOOLS = new Set(['read', 'glob', 'grep', 'ls', 'skill', 'git', 'fetch']); // 变异：fetch 回只读集",
  expect: ['fetch 不得属于 READONLY_TOOLS'],
  run: SUITE,
});

// ④ NET_TOOLS 不再归 fetch：出网类分类失效，READONLY_TIER_SET 派生后也不再有 fetch。
M.mutate({
  name: '④ NET_TOOLS 不再归 fetch（出网类分类失效）',
  file: INDEX,
  from: "export const NET_TOOLS = new Set(['fetch']);",
  to: 'export const NET_TOOLS = new Set([]); // 变异：fetch 不再归入出网类',
  expect: ['fetch 必须归入 NET_TOOLS'],
  run: SUITE,
});

// ⑤ READONLY_TIER_SET 又写回手写第二份字面量（值恰好相同，但脱离 READONLY_TOOLS 单一来源）。
M.mutate({
  name: '⑤ READONLY_TIER_SET 又写回手写第二份字面量（值相同、来源漂移）',
  file: FLOW,
  from: TIER,
  to: "export const READONLY_TIER_SET = new Set(['read', 'ls', 'glob', 'grep', 'skill', 'todo', 'git', 'fetch', 'task']); // 变异：手写第二份",
  expect: ['READONLY_TIER_SET 必须从 READONLY_TOOLS ∪ NET_TOOLS ∪ {todo,task} 派生'],
  run: SUITE,
});

// ⑥ 可见集漂移：混入非只读工具 write（只读档会把写工具发给模型）。
M.mutate({
  name: '⑥ READONLY_TIER_SET 混入非只读工具 write（可见集漂移）',
  file: FLOW,
  from: TIER,
  to: "export const READONLY_TIER_SET = new Set([...READONLY_TOOLS, ...NET_TOOLS, 'todo', 'task', 'write']); // 变异：可见集混入写工具",
  expect: ['READONLY_TIER_SET 必须 = READONLY_TOOLS ∪ NET_TOOLS ∪ {todo,task}'],
  run: SUITE,
});

// ⑦ 收口过度：把 read 也从只读子代理的 allowed 集里剔掉（只读调研直接瘫痪）。
M.mutate({
  name: '⑦ 收口过度：READONLY_TOOLS_SET 把 read 也剔掉',
  file: AGENT,
  from: DERIVE,
  to: "  const READONLY_TOOLS_SET = new Set([...READONLY_TOOLS].filter((n) => n !== 'task' && n !== 'todo' && !NET_TOOLS.has(n) && n !== 'read')); // 变异：过度收紧",
  expect: ['只读子代理的工具 Schema 必须恰好是权限引擎的只读工具集'],
  run: SUITE,
});

// ⑧ task(readOnly:true) 的自动放行被误删：父 permission.check 返回 false 时只读子代理派不出去。
M.mutate({
  name: '⑧ task(readOnly:true) 的自动放行被误删（既有语义回归）',
  file: 'src/agent-loop.js',
  from: "    } else if (name === 'task' && args.readOnly === true) {",
  to: '    } else if (false) { // 变异：只读子代理不再自动放行',
  expect: ['task(readOnly:true) 必须仍自动放行'],
  run: SUITE,
});

// ⑨ READONLY_TOOLS_SET 不再显式剔除 NET_TOOLS：备份防线被删（将来 NET 工具误入只读集时无人拦）。
M.mutate({
  name: '⑨ READONLY_TOOLS_SET 不再显式剔除 NET_TOOLS（防线被删）',
  file: AGENT,
  from: DERIVE,
  to: "  const READONLY_TOOLS_SET = new Set([...READONLY_TOOLS].filter((n) => n !== 'task' && n !== 'todo')); // 变异：不再剔除 NET_TOOLS",
  expect: ['agent.js 的 READONLY_TOOLS_SET 必须从 READONLY_TOOLS 派生并显式剔除全部 NET_TOOLS'],
  run: SUITE,
});

// ⑩ agent 把只读集写死成第二份字面量（值恰好正确，但没有从 READONLY_TOOLS 派生 → 会漂移）。
M.mutate({
  name: '⑩ agent 把只读集写死成第二份字面量（值对但没有从 READONLY_TOOLS 派生）',
  file: AGENT,
  from: DERIVE,
  to: "  const READONLY_TOOLS_SET = new Set(['read', 'glob', 'grep', 'ls', 'skill', 'git']); // 变异：第二份写死字面量",
  expect: ['agent.js 的 READONLY_TOOLS_SET 必须从 READONLY_TOOLS 派生并显式剔除全部 NET_TOOLS'],
  run: SUITE,
});

// ⑪ READONLY_TIER_SET 丢掉 todo/task：只读档下主代理不能再派只读子代理（可见性回归）。
M.mutate({
  name: '⑪ READONLY_TIER_SET 丢掉 todo/task（只读档不能再派只读子代理）',
  file: FLOW,
  from: TIER,
  to: 'export const READONLY_TIER_SET = new Set([...READONLY_TOOLS, ...NET_TOOLS]); // 变异：可见集漏掉 todo/task',
  expect: ['READONLY_TIER_SET 必须含 task'],
  run: SUITE,
});

// ⑫ READONLY_TIER_SET 丢掉 NET_TOOLS：主代理只读档看不到 fetch（可见性回归）。
M.mutate({
  name: '⑫ READONLY_TIER_SET 丢掉 NET_TOOLS（只读档看不到 fetch）',
  file: FLOW,
  from: TIER,
  to: "export const READONLY_TIER_SET = new Set([...READONLY_TOOLS, 'todo', 'task']); // 变异：可见集漏掉 NET_TOOLS",
  expect: ['READONLY_TIER_SET（只读档可见集）仍须含 fetch'],
  run: SUITE,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
