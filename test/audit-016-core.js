// v0.16.0 audit-core 回归套件：O-0 / O-4 / SE-1 / X-3。
//
// 运行：node test/audit-016-core.js
//
// 对应审计条目（基线 v0.15.0，代码以当前为准）：
//   O-0  worker 把 stalled/blocked 记为 done → 链式编排假成功
//        · workerOutcome：stalled/blocked → failed，note 写明「无进展中止 / 被费用护栏拦截」；
//        · schedule 依赖判定：done 且非 stalled/blocked 才算成功（stalled/blocked 后后续链节 skipped）；
//   O-4  daemon 崩溃恢复写回不持锁、不复查 paused
//        · recoverScheduleLocked：锁外规划 → 锁内重读再写；恢复期间被 pause/remove 不得被旧快照覆盖；
//   SE-1 schedule/worker 子进程透传完整 process.env（含 API Key）
//        · buildChildEnv 单一来源（src/proc.js），schedule/tasks spawn 均走白名单；
//   X-3  hooks 未知 decision 被当放行
//        · PreToolUse 非空输出必须严格 decision === 'approve' 才放行；deny/未知/缺 decision 一律 block。
//
// 风格参考 test/hooks-hardening.js / test/e2e-schedule.js：离线、临时 home、不触网、不调用真实模型。

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const srcDir = path.join(root, 'src');
const src = (/** @type {string} */ p) => path.join(srcDir, p);
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mdh-audit016-'));
process.env.MINGDAO_HOME = path.join(tmpRoot, 'home');
fs.mkdirSync(process.env.MINGDAO_HOME, { recursive: true });

const { workerOutcome } = await import(pathToFileURL(src('tasks/worker.js')).href);
const schedule = await import(pathToFileURL(src('schedule.js')).href);
const tasks = await import(pathToFileURL(src('tasks.js')).href);
const { buildChildEnv } = await import(pathToFileURL(src('proc.js')).href);
const BASH = await import(pathToFileURL(src('tools/bash.js')).href);
const { createHooks } = await import(pathToFileURL(src('hooks.js')).href);

let passed = 0;
/** @param {string} name */
function ok(name) {
  passed += 1;
  console.log(`  ✓ audit-core：${name}`);
}

/** 建一个独立的 home（避免各用例的任务/调度状态互相污染）。 */
function mkHome(/** @type {string} */ label) {
  const home = path.join(tmpRoot, `home-${label}`);
  fs.mkdirSync(home, { recursive: true });
  return home;
}
/** @param {any} home */
function jsonFilesIn(/** @type {string} */ dir) {
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  } catch {
    return [];
  }
}
/** 按名取 env（Windows 上 PATH 常以 `Path` 键存在；大小写不敏感匹配，避免腿间假红）。 */
function envGet(/** @type {any} */ obj, /** @type {string} */ name) {
  const k = Object.keys(obj || {}).find((x) => x.toLowerCase() === name.toLowerCase());
  return k ? obj[k] : undefined;
}

// ============================================================================
// 一、O-0：worker 结局映射 + 依赖判定
// ============================================================================
{
  // ① 无进展看门狗中止：res.stalled / res.status === 'stalled' → failed（旧实现落成 done）
  const stalled = workerOutcome({ status: 'stalled', stalled: true, note: '看门狗：长时间无进展' });
  assert.equal(stalled.status, 'failed', 'O-0：stalled 必须映射 failed（不得记为 done）');
  assert.equal(stalled.outcome, 'stalled', 'O-0：stalled 结局应持久化为 outcome=stalled');
  assert.equal(stalled.stalled, true, 'O-0：stalled 结局应持久化 stalled=true');
  assert.ok(stalled.note.includes('无进展中止'), 'O-0：stalled 的 note 必须写明「无进展中止」');
  assert.equal(workerOutcome({ stalled: true }).status, 'failed', 'O-0：只有 res.stalled=true（无 status）也必须映射 failed');
  assert.equal(workerOutcome({ status: 'stalled' }).status, 'failed', 'O-0：只有 res.status=stalled 也必须映射 failed');

  // ② 费用护栏拦截：res.status === 'blocked' → failed
  const blocked = workerOutcome({ status: 'blocked', note: '今日费用已达上限 ¥1.00，已暂停执行。' });
  assert.equal(blocked.status, 'failed', 'O-0：费用护栏 blocked 必须映射 failed（不得记为 done）');
  assert.equal(blocked.outcome, 'blocked', 'O-0：blocked 结局应持久化为 outcome=blocked');
  assert.equal(blocked.stalled, false, 'O-0：blocked 不应被误标为 stalled');
  assert.ok(blocked.note.includes('被费用护栏拦截'), 'O-0：blocked 的 note 必须写明「被费用护栏拦截」');

  // ③ 既有语义不得回归：capHit/truncated 保持 failed；aborted→killed；其余 done
  assert.equal(workerOutcome({ capHit: true }).status, 'failed', 'O-0：capHit 保持 failed');
  assert.equal(workerOutcome({ truncated: true }).status, 'failed', 'O-0：truncated 保持 failed');
  assert.equal(workerOutcome({ aborted: true }).status, 'killed', 'O-0：aborted 映射 killed');
  assert.equal(workerOutcome({ text: '正常完成' }).status, 'done', 'O-0：正常完成仍为 done（正例）');
  assert.equal(workerOutcome({ status: 'done' }).status, 'done', 'O-0：显式 done 仍为 done（正例）');
  ok('O-0 workerOutcome：stalled/blocked→failed 且 note 写明原因；capHit/truncated/aborted/done 保持');
}

{
  // ④ 结构守卫：worker 必须使用 workerOutcome、持久化 outcome/stalled、通知口径不误报成功
  const wsrc = fs.readFileSync(src('tasks/worker.js'), 'utf8');
  assert.ok(/const finalStatus = outcome\.status;/.test(wsrc), 'O-0：worker 终态必须由 workerOutcome 决定（不得退回内联三目）');
  assert.ok(/outcome: outcome\.outcome/.test(wsrc), 'O-0：任务记录必须持久化 outcome 字段（依赖判定纵深防御）');
  assert.ok(/stalled: outcome\.stalled/.test(wsrc), 'O-0：任务记录必须持久化 stalled 字段（依赖判定纵深防御）');
  assert.ok(/const effective = wrote\?\.status \|\| finalStatus;/.test(wsrc), 'O-0：通知必须按写入后真实生效的状态决定');
  const nsrc = fs.readFileSync(src('notify.js'), 'utf8');
  assert.ok(/status === 'done' \? '✓ 完成' : '✖ 失败'/.test(nsrc), 'O-0：notifyTaskDone 仅对 done 报成功（failed/killed 必须是「失败」）');
  ok('O-0 结构：worker 走 workerOutcome、持久化 outcome/stalled、完成通知不会把 stalled/blocked 说成成功');
}

{
  // ⑤ 依赖判定纯函数：done 且非 stalled/blocked 才算成功
  assert.equal(schedule.dependencySucceeded({ status: 'done' }), true, 'O-0：正常 done 依赖应判成功（正例）');
  assert.equal(schedule.dependencySucceeded({ status: 'done', outcome: 'done' }), true, 'O-0：outcome=done 的 done 依赖应判成功（旧数据兼容）');
  assert.equal(schedule.dependencySucceeded({ status: 'done', stalled: true }), false, 'O-0：done 但 stalled 不算成功（不得放行后续链节）');
  assert.equal(schedule.dependencySucceeded({ status: 'done', outcome: 'stalled' }), false, 'O-0：done 但 outcome=stalled 不算成功');
  assert.equal(schedule.dependencySucceeded({ status: 'done', outcome: 'blocked' }), false, 'O-0：done 但 outcome=blocked 不算成功');
  assert.equal(schedule.dependencySucceeded({ status: 'failed' }), false, 'O-0：failed 不算成功');
  assert.equal(schedule.dependencySucceeded({ status: 'running' }), false, 'O-0：running 不算成功');
  assert.equal(schedule.dependencySucceeded({ status: 'paused' }), false, 'O-0：paused 不算成功');
  assert.equal(schedule.dependencySucceeded(null), false, 'O-0：缺失记录不算成功');
  ok('O-0 dependencySucceeded：done 且非 stalled/blocked 才算成功（含旧数据兼容）');
}

{
  // ⑥ runSleeper 集成：stalled / blocked 的任务依赖都让后续链节 skipped，且不启动新任务
  const home = mkHome('dep-task');
  const fixture = { id: 'tstall101', status: 'done', stalled: true, outcome: 'stalled', startedAt: Date.now(), pid: null };
  tasks.writeTask(home, fixture);
  schedule.writeSchedule(home, {
    id: 'scafter101',
    kind: 'after',
    question: 'stalled 依赖的后续链节',
    status: 'pending',
    after: ['tstall101'],
    runs: 0,
    nextRunAt: Date.now(),
  });
  await schedule.runSleeper(home, 'scafter101');
  const j1 = schedule.readSchedule(home, 'scafter101');
  assert.equal(j1.status, 'skipped', 'O-0：stalled 依赖任务必须让后续链节 skipped（不得启动）');
  const taskFiles1 = jsonFilesIn(path.join(home, 'tasks')).filter((f) => f !== 'tstall101.json');
  assert.equal(taskFiles1.length, 0, `O-0：stalled 依赖后不得启动新的后续任务，实际多出：${taskFiles1.join(',')}`);

  tasks.writeTask(home, { id: 'tblock102', status: 'done', outcome: 'blocked', startedAt: Date.now(), pid: null });
  schedule.writeSchedule(home, {
    id: 'scafter102',
    kind: 'after',
    question: 'blocked 依赖的后续链节',
    status: 'pending',
    after: ['tblock102'],
    runs: 0,
    nextRunAt: Date.now(),
  });
  await schedule.runSleeper(home, 'scafter102');
  assert.equal(schedule.readSchedule(home, 'scafter102').status, 'skipped', 'O-0：blocked（费用护栏）依赖任务必须让后续链节 skipped（不得启动）');
  const taskFiles2 = jsonFilesIn(path.join(home, 'tasks')).filter((f) => f !== 'tstall101.json' && f !== 'tblock102.json');
  assert.equal(taskFiles2.length, 0, `O-0：blocked 依赖后不得启动新的后续任务，实际多出：${taskFiles2.join(',')}`);

  // 调度任务作为依赖：done 但带 stalled 标记同样不得放行
  schedule.writeSchedule(home, { id: 'scdep103', kind: 'once', question: 'stalled 的调度任务', status: 'done', stalled: true, runs: 1 });
  schedule.writeSchedule(home, {
    id: 'scafter103',
    kind: 'after',
    question: 'stalled 调度依赖的后续链节',
    status: 'pending',
    after: ['scdep103'],
    runs: 0,
    nextRunAt: Date.now(),
  });
  await schedule.runSleeper(home, 'scafter103');
  assert.equal(schedule.readSchedule(home, 'scafter103').status, 'skipped', 'O-0：done+stalled 的调度依赖必须让后续链节 skipped');
  ok('O-0 链路：stalled/blocked 的任务依赖与调度依赖都让后续链节 skipped（不启动后续任务）');
}

// ============================================================================
// 二、O-4：daemon 崩溃恢复（锁外规划 → 锁内重读再写）
// ============================================================================
{
  // ① 正常崩溃恢复（对照）：worker 已结束，锁内重读后定案 done / runs+1 / lastRunAt
  const home = mkHome('rec-normal');
  tasks.writeTask(home, { id: 'tdone201', status: 'done', startedAt: 12345, pid: null });
  schedule.writeSchedule(home, {
    id: 'screc201',
    kind: 'once',
    question: 'q',
    status: 'running',
    lastTaskId: 'tdone201',
    runnerPid: null,
    pid: null,
    runs: 0,
  });
  const plan = schedule.planScheduleRecovery(home, 'screc201');
  assert.equal(plan.action, 'final', 'O-4：running 且 worker 已结束应规划为 final');
  assert.equal(plan.result, 'done', 'O-4：worker 正常完成应定案 done');
  const r = schedule.applyScheduleRecoveryLocked(home, 'screc201', plan);
  assert.equal(r.acted, true, 'O-4：正常恢复应实际写回');
  const j = schedule.readSchedule(home, 'screc201');
  assert.equal(j.status, 'done', 'O-4：恢复定案应为 done');
  assert.equal(j.runs, 1, 'O-4：恢复定案应累计 runs+1');
  assert.equal(j.lastRunAt, 12345, 'O-4：恢复定案应写入 lastRunAt（取任务 startedAt）');
  ok('O-4 正常崩溃恢复（对照）：锁内重读后定案 done/runs+1/lastRunAt');
}

{
  // ② 核心验收：恢复期间用户 pause → 旧快照不得写回 pending/done
  const home = mkHome('rec-pause');
  tasks.writeTask(home, { id: 'tdone202', status: 'done', startedAt: 222, pid: null });
  schedule.writeSchedule(home, {
    id: 'screc202',
    kind: 'once',
    question: 'q',
    status: 'running',
    lastTaskId: 'tdone202',
    runnerPid: null,
    pid: null,
    runs: 0,
  });
  // 锁外规划（daemon 拿到旧快照）→ 之后用户 pause（真实 pauseSchedule 锁内写 paused）
  const plan = schedule.planScheduleRecovery(home, 'screc202');
  assert.equal(plan.action, 'final', 'O-4：规划阶段应判 final（旧快照视角）');
  assert.equal(schedule.pauseSchedule(home, 'screc202'), true, 'O-4：pauseSchedule 应成功');
  const r = schedule.applyScheduleRecoveryLocked(home, 'screc202', plan);
  assert.equal(r.acted, false, 'O-4：恢复期间被 pause 的任务不得被旧快照写回（O-4）');
  assert.equal(r.outcome, 'paused', 'O-4：暂停中的任务恢复必须识别为 paused（不得写回）');
  const j = schedule.readSchedule(home, 'screc202');
  assert.equal(j.status, 'paused', 'O-4：恢复期间被 pause 的任务不得被旧快照写回（必须保持 paused）');
  assert.equal(j.runs, 0, 'O-4：被 pause 的任务不得被旧快照改写 runs/lastRunAt');
  ok('O-4 并发 pause：旧快照不得把 paused 写回 done（锁内重读生效）');
}

{
  // ③ 恢复期间用户 remove → 旧快照不得复活任务
  const home = mkHome('rec-remove');
  tasks.writeTask(home, { id: 'tdone203', status: 'done', startedAt: 333, pid: null });
  schedule.writeSchedule(home, {
    id: 'screc203',
    kind: 'once',
    question: 'q',
    status: 'running',
    lastTaskId: 'tdone203',
    runnerPid: null,
    pid: null,
    runs: 0,
  });
  const plan = schedule.planScheduleRecovery(home, 'screc203');
  assert.equal(plan.action, 'final', 'O-4：规划阶段应判 final');
  assert.equal(schedule.removeSchedule(home, 'screc203'), true, 'O-4：removeSchedule 应成功');
  const r = schedule.applyScheduleRecoveryLocked(home, 'screc203', plan);
  assert.equal(r.acted, false, 'O-4：恢复期间被 remove 的任务不得被旧快照复活（O-4）');
  assert.equal(r.outcome, 'removed', 'O-4：已删除任务恢复必须返回 removed');
  assert.equal(schedule.readSchedule(home, 'screc203'), null, 'O-4：被 remove 的调度任务不得被旧快照写回（文件应保持不存在）');
  ok('O-4 并发 remove：旧快照不得复活已删除任务');
}

{
  // ④ paused 快照直接跳过；孤儿 worker / 无任务 → pending；every → postRunStatus 重排
  const home = mkHome('rec-other');
  schedule.writeSchedule(home, { id: 'scpause204', kind: 'once', question: 'q', status: 'paused', runs: 0 });
  const pp = schedule.planScheduleRecovery(home, 'scpause204');
  assert.equal(pp.action, 'skip', 'O-4：paused 任务不应进入恢复规划');
  assert.equal(pp.reason, 'paused', 'O-4：paused 任务应明确返回 paused 原因');
  const pr = schedule.recoverScheduleLocked(home, 'scpause204');
  assert.equal(pr.acted, false, 'O-4：paused 任务不得被恢复写回');
  assert.equal(schedule.readSchedule(home, 'scpause204').status, 'paused', 'O-4：paused 任务恢复后必须保持 paused');

  // 孤儿 worker（t.status=running 但 worker pid 已死）→ 重新排队并清 runnerPid
  tasks.writeTask(home, { id: 'torphan205', status: 'running', startedAt: 444, pid: 99999999 });
  schedule.writeSchedule(home, {
    id: 'scorphan205',
    kind: 'once',
    question: 'q',
    status: 'running',
    lastTaskId: 'torphan205',
    runnerPid: null,
    pid: null,
    runs: 0,
  });
  const or = schedule.recoverScheduleLocked(home, 'scorphan205');
  assert.equal(or.acted, true, 'O-4：孤儿 worker 任务应被重新排队');
  assert.equal(or.outcome, 'pending', 'O-4：孤儿 worker 任务应重置为 pending');
  const oj = schedule.readSchedule(home, 'scorphan205');
  assert.equal(oj.status, 'pending', 'O-4：孤儿 worker 任务应重新排队为 pending');
  assert.equal(oj.runnerPid, null, 'O-4：重新排队应清掉宿主标记 runnerPid');

  // 无 lastTaskId 的 running 任务 → pending
  schedule.writeSchedule(home, { id: 'scnotask206', kind: 'once', question: 'q', status: 'running', lastTaskId: null, runnerPid: null, pid: null, runs: 0 });
  const nr = schedule.recoverScheduleLocked(home, 'scnotask206');
  assert.equal(nr.acted, true, 'O-4：无 lastTaskId 的 running 任务应重新排队');
  assert.equal(schedule.readSchedule(home, 'scnotask206').status, 'pending', 'O-4：无 lastTaskId 的 running 任务应重置为 pending');

  // every 周期任务 + worker 已失败 → postRunStatus 重排下一期（不能终态化）
  tasks.writeTask(home, { id: 'tfail207', status: 'failed', startedAt: 555, pid: null });
  schedule.writeSchedule(home, {
    id: 'scevery207',
    kind: 'every',
    interval: 60000,
    anchor: null,
    consecutiveFailures: 0,
    question: 'q',
    status: 'running',
    lastTaskId: 'tfail207',
    runnerPid: null,
    pid: null,
    runs: 2,
  });
  const er = schedule.recoverScheduleLocked(home, 'scevery207');
  assert.equal(er.acted, true, 'O-4：every 周期任务恢复应写回');
  const ej = schedule.readSchedule(home, 'scevery207');
  assert.equal(ej.status, 'pending', 'O-4：every 周期任务恢复不能终态化，应重排 pending');
  assert.equal(ej.runs, 3, 'O-4：every 恢复应累计 runs+1');
  assert.ok(ej.nextRunAt > Date.now(), 'O-4：every 重排应设置未来 nextRunAt');
  ok('O-4 其他恢复分支：paused 跳过 / 孤儿与缺任务重排 / every 周期重排 / runnerPid 清理');
}

{
  // ⑤ 指纹变化（规划后任务结果被改写）→ 放弃本次写入，留给下一轮监督重算
  const home = mkHome('rec-changed');
  tasks.writeTask(home, { id: 'tdone208', status: 'done', startedAt: 666, pid: null });
  schedule.writeSchedule(home, {
    id: 'screc208',
    kind: 'once',
    question: 'q',
    status: 'running',
    lastTaskId: 'tdone208',
    runnerPid: null,
    pid: null,
    runs: 0,
  });
  const plan = schedule.planScheduleRecovery(home, 'screc208');
  assert.equal(plan.action, 'final', 'O-4：规划阶段应判 final');
  tasks.writeTask(home, { id: 'tdone208', status: 'failed', startedAt: 666, pid: null });
  const r = schedule.applyScheduleRecoveryLocked(home, 'screc208', plan);
  assert.equal(r.acted, false, 'O-4：规划后任务状态已变必须放弃写入（指纹校验）');
  assert.equal(r.outcome, 'changed', 'O-4：指纹变化应返回 changed');
  assert.equal(schedule.readSchedule(home, 'screc208').status, 'running', 'O-4：指纹变化时不得写入陈旧判定');
  ok('O-4 指纹校验：规划后任务状态变化 → 放弃写入并留给下一轮重算');
}

{
  // ⑥ 结构守卫：cli daemon 恢复段必须走 recoverScheduleLocked，不得回到直接 writeSchedule 旧快照
  const cliSrc = fs.readFileSync(src('cli.js'), 'utf8');
  const start = cliSrc.indexOf("opts.prompt[0] === 'schedule-daemon'");
  const end = cliSrc.indexOf("opts.prompt[0] === 'autostart'", start);
  assert.ok(start >= 0 && end > start, 'O-4：应能定位 cli.js 的 schedule-daemon 分支');
  const daemonSrc = cliSrc.slice(start, end);
  assert.ok(/recoverScheduleLocked\(home0, j\.id/.test(daemonSrc), 'O-4：cli daemon 恢复段必须走 recoverScheduleLocked 且不得直接 writeSchedule 旧快照（O-4）');
  assert.ok(!/writeSchedule\(home0/.test(daemonSrc), 'O-4：cli daemon 恢复段不得再直接 writeSchedule 覆盖旧快照');
  ok('O-4 结构：cli daemon 恢复段只调 recoverScheduleLocked（无直接 writeSchedule 旧快照）');
}

// ============================================================================
// 三、SE-1：子进程 env 白名单（buildChildEnv 单一来源）
// ============================================================================
{
  assert.equal(BASH.buildChildEnv, buildChildEnv, 'SE-1：bash.js 与 proc.js 必须导出同一个 buildChildEnv（单一来源）');
  const envHome = path.join(tmpRoot, 'env-home');
  const testEnv = {
    DEEPSEEK_API_KEY: 'sk-' + 'a'.repeat(24),
    MINGDAO_API_KEY: 'md-' + 'b'.repeat(24),
    MY_GITHUB_TOKEN: 'ghp_' + 'c'.repeat(24),
    AWS_SECRET_ACCESS_KEY: 'aws-secret-' + 'd'.repeat(12),
    DATABASE_URL: 'postgres://user:pass@127.0.0.1/db',
    MYSQL_PWD: 'mysql-password',
    PGPASSWORD: 'pg-password',
    TEMP: 'C:\\Temp-keep',
    SystemRoot: 'C:\\Windows-keep',
    MINGDAO_HOME: envHome,
    NODE_OPTIONS: '--max-old-space-size=512',
    PATH: process.env.PATH || '/usr/bin',
  };
  /** @type {Record<string, string | undefined>} */
  const saved = {};
  for (const [k, v] of Object.entries(testEnv)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  try {
    const env = buildChildEnv({}, true);
    for (const k of ['DEEPSEEK_API_KEY', 'MINGDAO_API_KEY', 'MY_GITHUB_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'DATABASE_URL', 'MYSQL_PWD', 'PGPASSWORD']) {
      assert.equal(env[k], undefined, `SE-1：buildChildEnv 必须剔除 ${k}（不得进入子进程 env）`);
    }
    for (const k of ['TEMP', 'SystemRoot', 'MINGDAO_HOME', 'NODE_OPTIONS', 'PATH']) {
      assert.equal(envGet(env, k), testEnv[k], `SE-1：buildChildEnv 必须保留 ${k}（子进程正常运行所需）`);
    }
    const keep = buildChildEnv({ cfg: { bashEnvKeep: ['DEEPSEEK_API_KEY'] } }, true);
    assert.equal(keep.DEEPSEEK_API_KEY, testEnv.DEEPSEEK_API_KEY, 'SE-1：bashEnvKeep 显式放行仍有效');
    assert.equal(buildChildEnv({}, false), process.env, 'SE-1：filterSensitive=false 保持既有逃生口语义');

    // 实测子进程收到的 env：不得含密钥，PATH/TEMP/SystemRoot/MINGDAO_HOME 必须保留
    const child = spawnSync(process.execPath, ['-e', 'process.stdout.write(JSON.stringify(process.env))'], {
      env: { ...buildChildEnv({}, true), MINGDAO_HOME: envHome },
      encoding: 'utf8',
      timeout: 20000,
    });
    assert.equal(child.status, 0, `SE-1：env 探针子进程应正常退出（实际 ${child.status} ${child.stderr || ''}）`);
    const childEnv = JSON.parse(child.stdout);
    assert.equal(childEnv.DEEPSEEK_API_KEY, undefined, 'SE-1：子进程 env 不得含 DEEPSEEK_API_KEY（实测）');
    assert.equal(childEnv.MINGDAO_API_KEY, undefined, 'SE-1：子进程 env 不得含 MINGDAO_API_KEY（实测）');
    assert.equal(childEnv.MY_GITHUB_TOKEN, undefined, 'SE-1：子进程 env 不得含 *_TOKEN（实测）');
    assert.equal(childEnv.DATABASE_URL, undefined, 'SE-1：子进程 env 不得含 DATABASE_URL（实测）');
    assert.equal(childEnv.MINGDAO_HOME, envHome, 'SE-1：子进程必须保留 MINGDAO_HOME');
    assert.equal(envGet(childEnv, 'PATH'), testEnv.PATH, 'SE-1：子进程必须保留 PATH');
    assert.equal(envGet(childEnv, 'TEMP'), testEnv.TEMP, 'SE-1：子进程必须保留 TEMP（Windows 必需）');
    assert.equal(envGet(childEnv, 'SystemRoot'), testEnv.SystemRoot, 'SE-1：子进程必须保留 SystemRoot（Windows 必需）');
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
  ok('SE-1 buildChildEnv：剔除密钥、保留 PATH/TEMP/SystemRoot/MINGDAO_HOME，子进程实测不含 DEEPSEEK_API_KEY');
}

{
  // 结构守卫：schedule 两处 spawn（sleeper/daemon）与 tasks 的 worker spawn 都必须走白名单
  const schedSrc = fs.readFileSync(src('schedule.js'), 'utf8');
  const tasksSrc = fs.readFileSync(src('tasks.js'), 'utf8');
  assert.ok(/import \{[^}]*buildChildEnv[^}]*\} from '\.\/proc\.js'/.test(schedSrc), 'SE-1：schedule.js 必须从 proc.js 引入 buildChildEnv（单一来源）');
  assert.ok(!/env:\s*\{\s*\.\.\.process\.env/.test(schedSrc), 'SE-1：schedule 子进程 env 必须走 buildChildEnv 白名单（不得 ...process.env 全量透传）');
  assert.ok(!/env:\s*\{\s*\.\.\.process\.env/.test(tasksSrc), 'SE-1：worker 子进程 env 必须走 buildChildEnv 白名单（不得 ...process.env 全量透传）');
  const schedNoComments = schedSrc.replace(/\/\/[^\n]*/g, '');
  const spawnEnvMatches = schedNoComments.match(/env: \{ \.\.\.buildChildEnv\(\{\}, true\), MINGDAO_HOME: home \}/g) || [];
  assert.equal(spawnEnvMatches.length, 2, 'SE-1：schedule 的 sleeper 与 daemon 两处 spawn 都必须用 buildChildEnv 白名单（MINGDAO_HOME 显式保留）');
  assert.ok(
    /env: \{ \.\.\.buildChildEnv\(\{\}, true\), MINGDAO_HOME: home,/.test(tasksSrc),
    'SE-1：tasks.startTask 的 worker spawn 必须用 buildChildEnv 白名单（MINGDAO_HOME 显式保留）'
  );
  ok('SE-1 结构：schedule 两处 spawn 与 tasks worker spawn 均使用 buildChildEnv 白名单');
}

// ============================================================================
// 四、X-3：hooks PreToolUse 的 decision 语义（fail-closed）
// ============================================================================
{
  const wd = path.join(tmpRoot, 'hooks-wd');
  fs.mkdirSync(wd, { recursive: true });
  const hookDir = path.join(tmpRoot, 'hook-scripts');
  fs.mkdirSync(hookDir, { recursive: true });
  /** @param {string} name @param {string} body */
  const mkScript = (name, body) => {
    const f = path.join(hookDir, `${name}.mjs`);
    fs.writeFileSync(f, body);
    return `"${process.execPath}" "${f}"`;
  };
  /** @param {string} cmd */
  const pre = async (cmd) => createHooks({ PreToolUse: [{ matcher: '*', cmd }] }, wd, {}).pre('write', { path: 'a.txt' });
  const jsonHook = (/** @type {any} */ value) =>
    mkScript(
      `json-${String(value?.decision ?? 'missing')}`,
      `process.stdin.on('data',()=>{});process.stdin.on('end',()=>process.stdout.write(JSON.stringify(${JSON.stringify(value)})));`
    );

  // ① 严格 approve → 放行（正例）
  {
    const r = await pre(jsonHook({ decision: 'approve' }));
    assert.equal(r.decision, 'approve', 'X-3：严格 approve 必须放行（正例）');
  }
  // ② 明确 block + reason → 阻止并保留 reason（既有语义）
  {
    const r = await pre(jsonHook({ decision: 'block', reason: 'policy-x' }));
    assert.equal(r.decision, 'block', 'X-3：decision:"block" 必须阻止');
    assert.equal(r.reason, 'policy-x', 'X-3：block 必须保留 hook 给出的 reason');
  }
  // ③ deny → 阻止（旧实现当作放行）
  {
    const r = await pre(jsonHook({ decision: 'deny', reason: 'go away' }));
    assert.equal(r.decision, 'block', 'X-3：decision:"deny" 必须被阻止（fail-closed）');
    assert.ok(String(r.reason).includes('deny'), `X-3：拒绝理由应指出实际 decision，实际：${r.reason}`);
  }
  // ④ 未知值 / 拼写错误 → 阻止
  for (const bad of ['allow', 'aprove', 'APPROVE', 'approved']) {
    const r = await pre(jsonHook({ decision: bad }));
    assert.equal(r.decision, 'block', `X-3：未知 decision（${bad}）必须被阻止（fail-closed）`);
    assert.ok(String(r.reason).includes('非 approve 判定'), `X-3：未知 decision 的拒绝理由应说明非 approve 判定，实际：${r.reason}`);
  }
  // ⑤ 缺 decision / 非对象 JSON → 阻止
  {
    const missing = await pre(jsonHook({ reason: 'no decision here' }));
    assert.equal(missing.decision, 'block', 'X-3：缺 decision 必须被阻止（fail-closed）');
    assert.ok(String(missing.reason).includes('非 approve 判定'), 'X-3：缺 decision 的拒绝理由应说明非 approve 判定');
    const str = await pre(mkScript('json-str', `process.stdout.write(JSON.stringify('approve'))`));
    assert.equal(str.decision, 'block', 'X-3：非对象 JSON（"approve"）必须被阻止（fail-closed）');
    const nul = await pre(mkScript('json-null', `process.stdout.write('null')`));
    assert.equal(nul.decision, 'block', 'X-3：JSON null 必须被阻止（fail-closed）');
  }
  // ⑥ 空输出 + exit 0 → 仍放行（只审计不拦截的钩子不被误伤）
  {
    const r = await pre(mkScript('empty', `process.stdin.on('data',()=>{});process.stdin.on('end',()=>process.exit(0));`));
    assert.equal(r.decision, 'approve', 'X-3：空输出必须仍放行（正例，不得误伤只审计的钩子）');
  }
  // ⑦ 非法 JSON → 保持既有 fail-closed 文案（无法解析）
  {
    const r = await pre(mkScript('bad-json', `process.stdin.on('data',()=>{});process.stdin.on('end',()=>process.stdout.write('not json at all'))`));
    assert.equal(r.decision, 'block', 'X-3：非法 JSON 必须保持 fail-closed');
    assert.ok(String(r.reason).includes('无法解析'), `X-3：非法 JSON 必须保持既有「无法解析」文案，实际：${r.reason}`);
  }
  // ⑧ 截断（>64KB）→ 保持既有 fail-closed 文案（指出截断）
  {
    const r = await pre(mkScript('trunc', `process.stdin.on('data',()=>{});process.stdin.on('end',()=>process.stdout.write('x'.repeat(70000)))`));
    assert.equal(r.decision, 'block', 'X-3：截断输出必须保持 fail-closed');
    assert.ok(String(r.reason).includes('被截断'), `X-3：截断输出必须保持既有「被截断」文案，实际：${r.reason}`);
  }
  // ⑨ 多钩子：前一个 approve 后一个 deny → 仍阻止（逐条收紧）
  {
    const hooks = createHooks(
      {
        PreToolUse: [
          { matcher: '*', cmd: jsonHook({ decision: 'approve' }) },
          { matcher: 'write', cmd: jsonHook({ decision: 'deny' }) },
        ],
      },
      wd,
      {}
    );
    const r = await hooks.pre('write', { path: 'a.txt' });
    assert.equal(r.decision, 'block', 'X-3：多钩子中任一非 approve 必须阻止（只能收紧）');
  }
  ok('X-3 hooks：approve 放行 / block 保留 reason / deny 与未知与缺 decision 一律阻止 / 空输出放行 / 非法 JSON 与截断保持 fail-closed');
}

console.log(`\naudit-016-core：${passed} 项通过`);
try {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
} catch {}
