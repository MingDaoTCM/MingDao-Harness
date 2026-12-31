// 批一百四十二（v0.16.0）：audit-core 工作流（O-0 / O-4 / SE-1 / X-3）的变异守卫。
//
// 覆盖（本批 26 条）：
//   · O-0 worker 结局映射（stalled/blocked → failed，note 写明原因，持久化 outcome/stalled）；
//   · O-0 schedule 依赖判定（done 且非 stalled/blocked 才算成功；stalled/blocked 后链节 skipped）；
//   · O-4 daemon 崩溃恢复（锁内重读再写，恢复期间 pause/remove 不得被旧快照覆盖；cli 只调 recoverScheduleLocked）；
//   · SE-1 子进程 env 白名单（proc.js 单一来源，schedule 两处 spawn + tasks worker spawn 都走 buildChildEnv）；
//   · X-3 hooks PreToolUse fail-closed（仅严格 approve 放行；deny/未知/缺 decision 阻止；空输出放行；非法 JSON/截断保持文案）。
//
// 用法：node test/mutate/batch142-audit-core.mjs（或经 node test/mutate/run.mjs batch142 跑）
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const CORE = () => M.suite('test/audit-016-core.js');

// ── O-0：worker 结局映射 ────────────────────────────────────────────────
M.mutate({
  name: '① worker 不再识别 stalled（无进展看门狗中止又被记成 done）',
  file: 'src/tasks/worker.js',
  from: "  const stalled = r.stalled === true || r.status === 'stalled';",
  to: '  const stalled = false;',
  expect: ['O-0：stalled 必须映射 failed'],
  run: CORE,
});

M.mutate({
  name: '② worker 不再识别 blocked（费用护栏拦截又被记成 done）',
  file: 'src/tasks/worker.js',
  from: "  const blocked = r.status === 'blocked';",
  to: '  const blocked = false;',
  expect: ['O-0：费用护栏 blocked 必须映射 failed'],
  run: CORE,
});

M.mutate({
  name: '③ worker 终态退回内联三目（不判 stalled/blocked，workerOutcome 形同虚设）',
  file: 'src/tasks/worker.js',
  from: '    const finalStatus = outcome.status;',
  to: "    const finalStatus = res.capHit ? 'failed' : res.truncated ? 'failed' : res.aborted ? 'killed' : 'done';",
  expect: ['O-0：worker 终态必须由 workerOutcome 决定'],
  run: CORE,
});

M.mutate({
  name: '④ worker stalled 的 note 不再写明「无进展中止」',
  file: 'src/tasks/worker.js',
  from: '        note: `无进展中止：看门狗判定长时间没有进展，任务未完成（不是步数上限，也不是用户停止）。${detail}`,',
  to: '        note: `看门狗中止：长时间没有进展，任务未完成。${detail}`,',
  expect: ['O-0：stalled 的 note 必须写明「无进展中止」'],
  run: CORE,
});

M.mutate({
  name: '⑤ worker blocked 的 note 不再写明「被费用护栏拦截」',
  file: 'src/tasks/worker.js',
  from: '      note: `被费用护栏拦截：今日费用达到上限，任务未执行或未完成。${detail}`,',
  to: '      note: `费用达到上限：任务未执行或未完成。${detail}`,',
  expect: ['O-0：blocked 的 note 必须写明「被费用护栏拦截」'],
  run: CORE,
});

M.mutate({
  name: '⑥ worker 不再把 outcome 持久化进任务记录',
  file: 'src/tasks/worker.js',
  from: '      outcome: outcome.outcome,',
  to: "      outcome: 'done',",
  expect: ['O-0：任务记录必须持久化 outcome 字段'],
  run: CORE,
});

M.mutate({
  name: '⑦ worker 不再把 stalled 持久化进任务记录',
  file: 'src/tasks/worker.js',
  from: '      stalled: outcome.stalled,',
  to: '      stalled: false,',
  expect: ['O-0：任务记录必须持久化 stalled 字段'],
  run: CORE,
});

// ── O-0：schedule 依赖判定 ──────────────────────────────────────────────
M.mutate({
  name: '⑧ dependencySucceeded 不再拒绝 stalled 记录（done+stalled 被当成功）',
  file: 'src/schedule.js',
  from: '  if (record.stalled === true) return false;',
  to: '  if (false) return false;',
  expect: ['O-0：done 但 stalled 不算成功'],
  run: CORE,
});

M.mutate({
  name: '⑨ dependencySucceeded 不再拒绝 outcome=stalled|blocked 记录',
  file: 'src/schedule.js',
  from: "  if (record.outcome === 'stalled' || record.outcome === 'blocked') return false;",
  to: '  if (false) return false;',
  expect: ['O-0：done 但 outcome=stalled 不算成功'],
  run: CORE,
});

M.mutate({
  name: '⑩ depsSatisfied 的任务分支退回只看 status===done（stalled/blocked 放行后续链节）',
  file: 'src/schedule.js',
  from: "      if (!dependencySucceeded(t)) return 'failed'; // O-0：stalled/blocked 不算成功",
  to: "      if (t.status !== 'done') return 'failed';",
  expect: ['O-0：stalled 依赖任务必须让后续链节 skipped'],
  run: CORE,
});

// ── O-4：daemon 崩溃恢复 ────────────────────────────────────────────────
M.mutate({
  name: '⑪ 崩溃恢复落盘改用旧快照（不锁内重读，pause 被旧快照写回 done）',
  file: 'src/schedule.js',
  from: "    // O-4：**锁内重读当前记录**——绝不能用 plan 里的旧快照覆盖恢复期间用户的 pause/remove。\n    const cur = readSchedule(home, id);\n    if (!cur) return { acted: false, outcome: 'removed' };",
  to: "    const cur = plan && plan.snapshot ? plan.snapshot : readSchedule(home, id);\n    if (!cur) return { acted: false, outcome: 'removed' };",
  expect: ['O-4：恢复期间被 pause 的任务不得被旧快照写回'],
  run: CORE,
});

M.mutate({
  name: '⑫ 恢复落盘去掉 paused 显式复查（暂停任务被当成 not-running 处理）',
  file: 'src/schedule.js',
  from: "    if (cur.status === 'paused') return { acted: false, outcome: 'paused' };",
  to: "    if (false) return { acted: false, outcome: 'paused' };",
  expect: ['O-4：暂停中的任务恢复必须识别为 paused'],
  run: CORE,
});

M.mutate({
  name: '⑬ 恢复落盘去掉 removed 复查（已删除任务被当作已恢复）',
  file: 'src/schedule.js',
  from: "    if (!cur) return { acted: false, outcome: 'removed' };",
  to: "    if (!cur) return { acted: true, outcome: 'done' };",
  expect: ['O-4：恢复期间被 remove 的任务不得被旧快照复活'],
  run: CORE,
});

M.mutate({
  name: '⑭ cli daemon 恢复段退回直接 writeSchedule 旧快照（不走 recoverScheduleLocked）',
  file: 'src/cli.js',
  from: '            recoverScheduleLocked(home0, j.id, { isSupervised: (jid) => supervising.has(jid) });',
  to: "            const { writeSchedule } = await import('./schedule.js');\n            await writeSchedule(home0, { ...j, status: 'pending' });",
  expect: ['O-4：cli daemon 恢复段必须走 recoverScheduleLocked'],
  run: CORE,
});

// ── SE-1：子进程 env 白名单 ─────────────────────────────────────────────
M.mutate({
  name: '⑮ spawnSleeper 退回 {...process.env, MINGDAO_HOME} 全量透传（API Key 进 worker）',
  file: 'src/schedule.js',
  from: '    // v0.16.0（SE-1）：子进程 env 走统一白名单（buildChildEnv，单一来源 src/proc.js），\n    // 不把宿主 process.env 里的 DEEPSEEK_API_KEY 等密钥交给调度 worker；PATH/TEMP/SystemRoot 保留。\n    env: { ...buildChildEnv({}, true), MINGDAO_HOME: home },',
  to: '    env: { ...process.env, MINGDAO_HOME: home },',
  expect: ['SE-1：schedule 子进程 env 必须走 buildChildEnv 白名单'],
  run: CORE,
});

M.mutate({
  name: '⑯ spawnDaemon 退回 {...process.env, MINGDAO_HOME} 全量透传（API Key 进 daemon）',
  file: 'src/schedule.js',
  from: '    // v0.16.0（SE-1）：同 spawnSleeper——daemon 子进程只拿白名单 env + MINGDAO_HOME。\n    env: { ...buildChildEnv({}, true), MINGDAO_HOME: home },',
  to: '    env: { ...process.env, MINGDAO_HOME: home },',
  expect: ['SE-1：schedule 子进程 env 必须走 buildChildEnv 白名单'],
  run: CORE,
});

M.mutate({
  name: '⑰ tasks.startTask 的 worker spawn 退回 {...process.env} 全量透传（API Key 进 worker）',
  file: 'src/tasks.js',
  from: "    env: { ...buildChildEnv({}, true), MINGDAO_HOME: home, ...(quietNotify ? { MINGDAO_TASK_QUIET_NOTIFY: '1' } : {}) },",
  to: "    env: { ...process.env, MINGDAO_HOME: home, ...(quietNotify ? { MINGDAO_TASK_QUIET_NOTIFY: '1' } : {}) },",
  expect: ['SE-1：worker 子进程 env 必须走 buildChildEnv 白名单'],
  run: CORE,
});

M.mutate({
  name: '⑱ buildChildEnv 不再剔除敏感变量（DEEPSEEK_API_KEY 进入子进程 env）',
  file: 'src/proc.js',
  from: '    if (!isSensitiveEnvName(k) || keep.has(k)) (/** @type {any} */ (env))[k] = v;',
  to: '    if (true) (/** @type {any} */ (env))[k] = v;',
  expect: ['SE-1：buildChildEnv 必须剔除 DEEPSEEK_API_KEY'],
  run: CORE,
});

// ── X-3：hooks PreToolUse fail-closed ────────────────────────────────────
M.mutate({
  name: '⑲ hooks 退回「非 block 即放行」（decision:"deny" 被当 approve）',
  file: 'src/hooks.js',
  from: "          if (j && j.decision === 'approve') continue;",
  to: "          if (j && j.decision !== 'block') continue;",
  expect: ['X-3：decision:"deny" 必须被阻止'],
  run: CORE,
});

M.mutate({
  name: '⑳ hooks 放行拼写错误 decision:"aprove"（未知值被当 approve）',
  file: 'src/hooks.js',
  from: "          if (j && j.decision === 'approve') continue;",
  to: "          if (j && (j.decision === 'approve' || j.decision === 'aprove')) continue;",
  expect: ['X-3：未知 decision（aprove）必须被阻止'],
  run: CORE,
});

M.mutate({
  name: '㉑ hooks 放行缺 decision 的 JSON 对象（{} 被当 approve）',
  file: 'src/hooks.js',
  from: "          if (j && j.decision === 'approve') continue;",
  to: "          if (j && (j.decision === 'approve' || !j.decision)) continue;",
  expect: ['X-3：缺 decision 必须被阻止'],
  run: CORE,
});

M.mutate({
  name: '㉒ hooks 空输出改为阻止（只审计不拦截的钩子被误伤）',
  file: 'src/hooks.js',
  from: '        if (!out) continue; // 空输出 = 放行',
  to: "        if (!out) { decision = 'block'; reason = 'empty'; break; }",
  expect: ['X-3：空输出必须仍放行'],
  run: CORE,
});

M.mutate({
  name: '㉓ hooks 非法 JSON 改为放行（fail-closed 失效）',
  file: 'src/hooks.js',
  from: "          decision = 'block';\n          reason = r.truncated",
  to: "          decision = 'approve';\n          reason = r.truncated",
  expect: ['X-3：非法 JSON 必须保持 fail-closed'],
  run: CORE,
});

M.mutate({
  name: '㉔ hooks 严格 approve 被误拦（正例回归）',
  file: 'src/hooks.js',
  from: "          if (j && j.decision === 'approve') continue;",
  to: "          if (j && j.decision === 'approve') { decision = 'block'; reason = 'force'; break; }",
  expect: ['X-3：严格 approve 必须放行'],
  run: CORE,
});

M.mutate({
  name: '㉕ hooks block 判定丢掉 hook 给出的 reason',
  file: 'src/hooks.js',
  from: "            reason = j.reason || '被 PreToolUse 钩子阻止';",
  to: "            reason = '被 PreToolUse 钩子阻止';",
  expect: ['X-3：block 必须保留 hook 给出的 reason'],
  run: CORE,
});

M.mutate({
  name: '㉖ hooks 截断输出不再走「被截断」文案（混淆截断与解析失败）',
  file: 'src/hooks.js',
  from: '          reason = r.truncated\n            ? `PreToolUse 钩子输出超过 64KB 被截断',
  to: '          reason = false\n            ? `PreToolUse 钩子输出超过 64KB 被截断',
  expect: ['X-3：截断输出必须保持既有「被截断」文案'],
  run: CORE,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
