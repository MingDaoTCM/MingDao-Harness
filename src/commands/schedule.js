// 命令族：mingdao tasks / schedule（自 cli.js 拆出，评估 P0-1 拆包）
import {
  listSchedules,
  addSchedule,
  removeSchedule,
  pauseSchedule,
  resumeSchedule,
  chainSchedules,
  reconcileSchedules,
  formatScheduleRow,
  daemonAlive,
  stopDaemon,
} from '../schedule.js';
import { listTasks, killTask, formatTaskRow, flushKillEscalation } from '../tasks.js';
import { ensureHome } from '../config.js';
import { sanitizeKeepingSgr } from '../ui.js';

// 输出净化（审计 P1，v0.11.0 patch）：命令层要打印的外部内容（模型输出/文件名/远端索引/账本/
// 同步日志/任务正文）不得原样直通终端——OSC 52 可写剪贴板、OSC 0 可改窗口标题、CSI 可清屏伪造界面。
// 统一走 ui.js 的 sanitizeKeepingSgr（只放行 SGR 颜色），非字符串参数原样交给 console.log。
const safeLog = (/** @type {any} */ ...args) => console.log(...args.map((/** @type {any} */ a) => (typeof a === 'string' ? sanitizeKeepingSgr(a) : a)));
// tasks watch 的**清屏序列**由本进程自己生成（常量，非外部内容）：单独留一个原始出口，避免被净化。
const rawLog = (/** @type {any} */ ...args) => console.log(...args);

function printTasks(/** @type {any} */ home) {
  const tasks = listTasks(home);
  if (!tasks.length) {
    safeLog('暂无任务。启动：mingdao run "<任务>"');
    return;
  }
  safeLog(`任务面板（共 ${tasks.length} 个，新→旧）`);
  for (const t of tasks.slice(0, 20)) safeLog('  ' + formatTaskRow(t));
  const running = tasks.filter((t) => t.status === 'running').length;
  safeLog(running ? `\n${running} 个运行中 · mingdao tasks watch 实时刷新 · kill <id> 停止` : '\n无运行中任务');
}

async function watchTasks(/** @type {any} */ home) {
  if (!process.stdout.isTTY) {
    printTasks(home);
    return;
  }
  for (;;) {
    const tasks = listTasks(home);
    rawLog('\n\x1b[2J\x1b[H' + `任务面板 ${new Date().toLocaleTimeString()}`);
    if (!tasks.length) safeLog('  暂无任务。启动：mingdao run "<任务>"');
    for (const t of tasks.slice(0, 20)) safeLog('  ' + formatTaskRow(t));
    const running = tasks.filter((t) => t.status === 'running');
    if (!running.length) {
      safeLog('\n全部任务已结束');
      return;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
}

export async function handleTasks(/** @type {any} */ cmd, /** @type {any} */ args) {
  const home0 = ensureHome();
  reconcileSchedules(home0);
  const sub = args[0];
  if (sub === 'kill') {
    const id = args[1];
    if (!id) {
      safeLog('用法：mingdao tasks kill <id>');
      process.exitCode = 1;
      return true;
    }
    const okKill = killTask(home0, id);
    if (!okKill) {
      safeLog('任务不存在');
      process.exitCode = 1; // v0.11.0 patch：id 不存在必须非零退出（与 ledger/key/net 同口径）
      return true;
    }
    // v0.6.2（P2-10）：CLI 是短命进程，必须显式等升级跑完——否则 SIGTERM 发出后进程就退出，
    // 「仍在跑就 SIGKILL」的定时器随之丢失，遇到忽略 SIGTERM 的 worker 会变成"面板已停止、
    // 实际还在改文件"。worker 正常退出时这里几乎立刻返回，只有真卡住的才吃满宽限期。
    const outcome = await flushKillEscalation();
    safeLog(
      outcome === 'sigkilled'
        ? `已停止任务 ${id}（SIGTERM 无效，已强制 SIGKILL 整组）`
        : `已停止任务 ${id}`
    );
    return true;
  }
  if (sub === 'watch') {
    await watchTasks(home0);
    return true;
  }
  printTasks(home0);
  return true;
}

export async function handleSchedule(/** @type {any} */ cmd, /** @type {any} */ args) {
  const home0 = ensureHome();
  reconcileSchedules(home0);
  const sub = args[0];
  const rest = args.slice(1);
  if (sub === 'daemon') {
    if (rest[0] === 'stop') {
      stopDaemon(home0);
      safeLog('✓ 调度守护进程已停止（有待执行任务时任意 schedule 命令会自动再拉起）');
    } else {
      safeLog(daemonAlive(home0) ? '调度守护进程：运行中 ✓' : '调度守护进程：未运行（有任务时自动拉起）');
    }
    return true;
  }
  if (sub === 'add') {
    let question = '';
    let at = null;
    let every = null;
    let anchor = null;
    let /** @type {any} */ after = [];
    let permission = null;
    let model = null;
    let offpeak = false;
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i];
      if (a === '--at') at = rest[++i];
      else if (a === '--every') every = rest[++i];
      else if (a === '--anchor') anchor = rest[++i];
      else if (a === '--after') after = String(rest[++i]).split(',').map((x) => x.trim()).filter(Boolean);
      else if (a === '--permission') permission = rest[++i];
      else if (a === '--model') model = rest[++i];
      else if (a === '--offpeak') offpeak = true;
      else if (question === '') question = a;
    }
    if (!question) {
      safeLog('用法：mingdao schedule add "<任务>" [--at "YYYY-MM-DD HH:MM" | --every 2h [--anchor 09:00]] [--after 任务ID,...] [--permission auto] [--model 名] [--offpeak 高峰顺延至 14:00 后]');
      process.exitCode = 1;
      return true;
    }
    const r = addSchedule(home0, question, { at, every, /** @type {any} */ after, permission, model, cwd: process.cwd(), anchor, offpeak });
    if (r.error) {
      safeLog('[错误] ' + r.error);
      process.exitCode = 1;
      return true;
    }
    safeLog(`✓ 调度任务已创建 ${r.id}`);
    safeLog(`  查看：mingdao schedule list · 删除：mingdao schedule remove ${r.id}`);
    return true;
  }
  if (sub === 'list') {
    const jobs = listSchedules(home0);
    if (!jobs.length) {
      safeLog('暂无调度任务。创建：mingdao schedule add "<任务>" --at "2026-08-21 09:00" 或 --every 2h');
      return true;
    }
    safeLog(`调度队列（共 ${jobs.length} 个，按下次运行排序）`);
    for (const j of jobs.slice(0, 30)) safeLog('  ' + formatScheduleRow(j));
    return true;
  }
  if (sub === 'remove') {
    const id = rest[0];
    if (!id) {
      safeLog('用法：mingdao schedule remove <id>');
      process.exitCode = 1;
      return true;
    }
    const removed = removeSchedule(home0, id);
    safeLog(removed ? `已删除调度任务 ${id}` : '任务不存在');
    // v0.11.0 patch（审计 P1）：删不存在的 id 不得 exit 0——脚本无法区分「删掉了」与「什么都没做」。
    if (!removed) process.exitCode = 1;
    return true;
  }
  if (sub === 'pause') {
    const id = rest[0];
    if (!id) {
      safeLog('用法：mingdao schedule pause <id>');
      process.exitCode = 1;
      return true;
    }
    const paused = pauseSchedule(home0, id);
    safeLog(paused ? `已暂停 ${id}（mingdao schedule resume ${id} 恢复）` : '任务不存在或不可暂停');
    if (!paused) process.exitCode = 1; // v0.11.0 patch：暂停失败不得 exit 0
    return true;
  }
  if (sub === 'resume') {
    const id = rest[0];
    if (!id) {
      safeLog('用法：mingdao schedule resume <id>');
      process.exitCode = 1;
      return true;
    }
    const resumed = resumeSchedule(home0, id);
    safeLog(resumed ? `已恢复 ${id}` : '任务不存在或未暂停');
    if (!resumed) process.exitCode = 1; // v0.11.0 patch：恢复失败不得 exit 0
    return true;
  }
  if (sub === 'chain') {
    if (rest.length < 2) {
      safeLog('用法：mingdao schedule chain "任务A" "任务B" "任务C"（按顺序执行，后者依赖前者成功）');
      process.exitCode = 1;
      return true;
    }
    const r = /** @type {any} */ (chainSchedules(home0, rest));
    if (r.error) {
      safeLog('[错误] ' + r.error);
      process.exitCode = 1;
      return true;
    }
    safeLog(`✓ 链式队列已创建：${r.ids.join(' → ')}`);
    return true;
  }
  safeLog('用法：mingdao schedule add|list|remove|pause|resume|chain');
  process.exitCode = 1; // v0.11.0 patch：未知子命令不得 exit 0（此前静默空转）
  return true;
}
