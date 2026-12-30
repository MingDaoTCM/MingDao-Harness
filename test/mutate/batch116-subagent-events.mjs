// 批一百一十六（v0.13.0，审计 H-06）：子代理与父代理共享事件侧车 → 子代理 compact 污染父会话重放。
//
// 把本版「事件作用域」的每一处修复逐个改回缺陷，`test/subagent-event-scope.js` 必须当场红，
// 且失败输出里出现该条 `expect` 关键词。
//
// 覆盖（15 条）：
//   ①  replay 不再过滤子代理事件（子代理 compact 替换父基线）；
//   ②  deriveTurnSummaries 不过滤（子代理 turn/step/tool/usage 计入父摘要）；
//   ③  findDangling 不过滤（子代理悬空被当成父会话悬空）；
//   ④  readAfter 过滤掉子代理事件（审计/事件 API 读不到）；
//   ⑤  appendEvent 丢弃 scope/agentId（子代理事件落成 main 形状）；
//   ⑥  readEvents 读侧丢弃 scope/agentId（审计读不到作用域）；
//   ⑦  eventScope 永远返回 main（子代理 compact 进重放）；
//   ⑧  eventScope 把无 scope 的旧事件当成 subagent（向后兼容破坏）；
//   ⑨  emitEvent 不给 appendEvent 传作用域（子代理事件无 scope）；
//   ⑩  spawnTask 不传 eventScope（子代理事件落成 main）；
//   ⑪  spawnTask 不传 eventAgentId（子代理事件无法按 agentId 归组）；
//   ⑫  main 事件也写 scope:'main'（破坏旧 {seq,time,type,data} 形状）；
//   ⑬  subagentEventFields 不检查 cfg.eventScope（main 事件也被标成 subagent）；
//   ⑭  appendEvent 不校验未知 scope（非法作用域落盘）；
//   ⑮  event-parity 分类不看作用域（子代理 compact 把父会话重放回归洗成 incomplete）。
//
// 用法：node test/mutate/batch116-subagent-events.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const SUITE = () => M.suite('test/subagent-event-scope.js');

// ① replay 不再过滤子代理事件
M.mutate({
  name: '① replay 不过滤子代理事件（子代理 compact 替换父基线）',
  file: 'src/session-events.js',
  from: [
    '  for (const ev of ordered(events)) {',
    '    // v0.13.0（H-06）：子代理事件只进审计；父会话基线只由 main 的 compact/message.append 决定。',
    '    if (!isMainEvent(ev)) continue;',
    '    if (ev.type === \'message.append\') {',
  ].join('\n'),
  to: [
    '  for (const ev of ordered(events)) {',
    '    if (false) continue; // 变异：replay 不过滤子代理事件',
    '    if (ev.type === \'message.append\') {',
  ].join('\n'),
  expect: ['子代理 compact 不得替换父会话重放基线'],
  run: SUITE,
});

// ② deriveTurnSummaries 不过滤
M.mutate({
  name: '② deriveTurnSummaries 不过滤子代理（turn/step/tool/usage 计入父摘要）',
  file: 'src/session-events.js',
  from: [
    '  let cur = null;',
    '  for (const ev of ordered(events)) {',
    '    if (!isMainEvent(ev)) continue; // v0.13.0（H-06）：子代理 turn/step/tool/usage 不计入父会话摘要',
    '    if (ev.type === \'turn.start\') {',
  ].join('\n'),
  to: [
    '  let cur = null;',
    '  for (const ev of ordered(events)) {',
    '    if (false) continue; // 变异：摘要不过滤子代理事件',
    '    if (ev.type === \'turn.start\') {',
  ].join('\n'),
  expect: ['deriveTurnSummaries 只统计 main 轮次（子代理 turn.start 不得新增轮次）'],
  run: SUITE,
});

// ③ findDangling 不过滤
M.mutate({
  name: '③ findDangling 不过滤子代理（子代理悬空被当成父会话悬空）',
  file: 'src/session-events.js',
  from: [
    '  for (const ev of ordered(events)) {',
    '    if (!isMainEvent(ev)) continue; // v0.13.0（H-06）：子代理事件不参与父会话悬空配对',
    '    if (ev.type === \'approval.asked\') {',
  ].join('\n'),
  to: [
    '  for (const ev of ordered(events)) {',
    '    if (false) continue; // 变异：悬空配对不过滤子代理事件',
    '    if (ev.type === \'approval.asked\') {',
  ].join('\n'),
  expect: ['子代理悬空 turn/tool/approval 不得被当成父会话悬空事件'],
  run: SUITE,
});

// ④ readAfter 过滤掉子代理事件（审计/事件 API 读不到）
M.mutate({
  name: '④ readAfter 过滤掉子代理事件（审计/事件 API 读不到子代理事件）',
  file: 'src/session-events.js',
  from: '  return { ok: true, error: null, events: read.events.filter((ev) => ev.seq > after), lastSeq: tail.lastSeq, skipped: read.skipped };',
  to: '  return { ok: true, error: null, events: read.events.filter((ev) => ev.seq > after && isMainEvent(ev)), lastSeq: tail.lastSeq, skipped: read.skipped }; // 变异：审计读取只留 main',
  expect: ['readAfter 必须带出全部事件（含子代理事件）', 'readAfter（审计/事件 API 路径）必须能读到 2 条子代理事件'],
  run: SUITE,
});

// ⑤ appendEvent 丢弃 scope/agentId
M.mutate({
  name: '⑤ appendEvent 丢弃 scope/agentId（子代理事件落成 main 形状）',
  file: 'src/session-events.js',
  from: [
    '    const scopeFields =',
    '      scope === EVENT_SCOPE_SUBAGENT',
    '        ? { scope: EVENT_SCOPE_SUBAGENT, ...(agentId ? { agentId: String(agentId) } : {}) }',
    '        : {};',
  ].join('\n'),
  to: '    const scopeFields = {}; // 变异：丢弃 scope/agentId',
  expect: ['子代理事件读回后必须保留 scope:subagent'],
  run: SUITE,
});

// ⑥ readEvents 读侧丢弃 scope/agentId
M.mutate({
  name: '⑥ readEvents 读侧丢弃 scope/agentId（审计读不到作用域）',
  file: 'src/session-events.js',
  from: [
    '      // v0.13.0（H-06）：可选作用域字段（旧事件没有 → 不加键；eventScope() 把缺省视为 main）。',
    '      if (parsed.scope === EVENT_SCOPE_MAIN || parsed.scope === EVENT_SCOPE_SUBAGENT) ev.scope = parsed.scope;',
    '      if (typeof parsed.agentId === \'string\' && parsed.agentId) ev.agentId = parsed.agentId;',
    '      events.push(ev);',
  ].join('\n'),
  to: '      events.push(ev); // 变异：读侧丢弃 scope/agentId',
  expect: ['子代理事件读回后必须保留 scope:subagent'],
  run: SUITE,
});

// ⑦ eventScope 永远返回 main
M.mutate({
  name: '⑦ eventScope 永远返回 main（子代理 compact 进重放）',
  file: 'src/session-events.js',
  from: '  return ev && ev.scope === EVENT_SCOPE_SUBAGENT ? EVENT_SCOPE_SUBAGENT : EVENT_SCOPE_MAIN;',
  to: '  return EVENT_SCOPE_MAIN; // 变异：所有事件都按 main',
  expect: ['scope:subagent 必须识别为子代理'],
  run: SUITE,
});

// ⑧ eventScope 把无 scope 的旧事件当成 subagent
M.mutate({
  name: '⑧ eventScope 把无 scope 的旧事件当成 subagent（向后兼容破坏）',
  file: 'src/session-events.js',
  from: '  return ev && ev.scope === EVENT_SCOPE_SUBAGENT ? EVENT_SCOPE_SUBAGENT : EVENT_SCOPE_MAIN;',
  to: '  return ev && ev.scope === EVENT_SCOPE_MAIN ? EVENT_SCOPE_MAIN : EVENT_SCOPE_SUBAGENT; // 变异：旧事件无 scope 被当成 subagent',
  expect: ['旧事件没有 scope 时必须按 main 读'],
  run: SUITE,
});

// ⑨ emitEvent 不给 appendEvent 传作用域
M.mutate({
  name: '⑨ emitEvent 不传作用域（子代理事件无 scope，落成 main）',
  file: 'src/agent-loop.js',
  from: '      const r = appendEvent(file, { type, data, ...subagentEventFields(cfg) });',
  to: '      const r = appendEvent(file, { type, data }); // 变异：不写作用域',
  expect: ['端到端：子代理必须在共享侧车写出至少 1 条带 scope 的 compact'],
  run: SUITE,
});

// ⑩ spawnTask 不传 eventScope
M.mutate({
  name: '⑩ spawnTask 不传 eventScope（子代理事件落成 main）',
  file: 'src/agent-tasks.js',
  from: '        ...(description ? { subagentLabel: description } : {}), eventScope: EVENT_SCOPE_SUBAGENT, eventAgentId: nextSubagentEventId(),',
  to: '        ...(description ? { subagentLabel: description } : {}), eventAgentId: nextSubagentEventId(), // 变异：不标子代理作用域',
  expect: ['端到端：子代理必须在共享侧车写出至少 1 条带 scope 的 compact'],
  run: SUITE,
});

// ⑪ spawnTask 不传 eventAgentId
M.mutate({
  name: '⑪ spawnTask 不传 eventAgentId（子代理事件无法按 agentId 归组）',
  file: 'src/agent-tasks.js',
  from: '        ...(description ? { subagentLabel: description } : {}), eventScope: EVENT_SCOPE_SUBAGENT, eventAgentId: nextSubagentEventId(),',
  to: "        ...(description ? { subagentLabel: description } : {}), eventScope: EVENT_SCOPE_SUBAGENT, eventAgentId: '', // 变异：不传 agentId",
  expect: ['端到端：每条子代理事件都必须带 scope:subagent 与 sub-* 的 agentId'],
  run: SUITE,
});

// ⑫ main 事件也写 scope:'main'（破坏旧事件形状）
M.mutate({
  name: "⑫ main 事件也写 scope:'main'（破坏旧 {seq,time,type,data} 形状）",
  file: 'src/session-events.js',
  from: [
    '    const scopeFields =',
    '      scope === EVENT_SCOPE_SUBAGENT',
    '        ? { scope: EVENT_SCOPE_SUBAGENT, ...(agentId ? { agentId: String(agentId) } : {}) }',
    '        : {};',
  ].join('\n'),
  to: "    const scopeFields = scope === EVENT_SCOPE_SUBAGENT ? { scope: EVENT_SCOPE_SUBAGENT, agentId } : { scope: EVENT_SCOPE_MAIN }; // 变异：main 也写 scope",
  expect: ['main 事件必须保持旧的 {seq,time,type,data} 形状（不得新增 scope 键）'],
  run: SUITE,
});

// ⑬ subagentEventFields 不检查 cfg.eventScope
M.mutate({
  name: '⑬ subagentEventFields 不检查 cfg.eventScope（main 事件也被标成 subagent）',
  file: 'src/agent.js',
  from: [
    'function subagentEventFields(cfg) {',
    '  if (cfg?.eventScope !== EVENT_SCOPE_SUBAGENT) return {};',
  ].join('\n'),
  to: [
    'function subagentEventFields(cfg) {',
    '  if (false) return {}; // 变异：不检查作用域（main 也被标成 subagent）',
  ].join('\n'),
  expect: ['端到端：每条子代理事件都必须带 scope:subagent 与 sub-* 的 agentId'],
  run: SUITE,
});

// ⑭ appendEvent 不校验未知 scope
M.mutate({
  name: '⑭ appendEvent 不校验未知 scope（非法作用域落盘）',
  file: 'src/session-events.js',
  from: [
    '    if (scope !== undefined && scope !== null && scope !== EVENT_SCOPE_MAIN && scope !== EVENT_SCOPE_SUBAGENT) {',
    '      return { ok: false, error: `未知事件作用域：${String(scope)}` };',
    '    }',
  ].join('\n'),
  to: '    // 变异：不校验未知 scope',
  expect: ['未知 scope 必须被 appendEvent 拒绝（不得落盘）'],
  run: SUITE,
});

// ⑮ event-parity 分类不看作用域（子代理 compact 把父会话重放回归洗成 incomplete）
M.mutate({
  name: '⑮ event-parity 分类不看作用域（子代理 compact 把父会话重放回归洗成 incomplete）',
  file: 'scripts/event-parity.mjs',
  from: '  const mainEvents = read.events.filter(isMainEvent);',
  to: '  const mainEvents = read.events; // 变异：分类不看作用域',
  expect: ['子代理 compact 不得把父会话重放不一致误判成 incomplete（main 没有 compact/messages.replace → 必须 fail）'],
  run: SUITE,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
