#!/usr/bin/env node
// MingDao Harness CLI 入口：初始化向导、凭证管理、单次提问、交互式 TUI 会话。
// 会话能力：/plan 计划模式、/compact 上下文压缩、/init、/memory、/skills、
// /mode 模型快捷切换、/verbose 思考开关、/status、/cost、会话选择恢复。

import fs from 'node:fs';
import { DEFAULT_MODEL } from './models.js';
import path from 'node:path';
import readline from 'node:readline';
import { loadConfig, saveConfig, runWizard, ensureHome, mingdaoHome, readConfigStrict, quarantineCorruptConfig } from './config.js';
import { helpLines } from './help.js';
import { modelPreset, PROVIDERS } from './models.js';
import { maskKey, getStoredKey } from './credentials.js';
import { createProvider, resolveProviderConfig, helperProvider } from './providers/index.js';
import { compactConversation } from './compact.js';
import { makeTokenCounter } from './tokenizer.js';
import { messageTokens } from './context.js';
import { startMcpServers } from './mcp.js';
import { startTask, listTasks, patchTask, killTask, formatTaskRow } from './tasks.js';
import { installPipeGuards } from './proc.js';
import { installProcessGuards } from './process-guards.js';
import { enableAutostart, disableAutostart, autostartStatus, autostartPath } from './autostart.js';
import { isLocalBaseUrl } from './model-caps.js';
import { notifyTaskDone } from './notify.js';
import { addWorkspace, removeWorkspace, workspacePath, touchWorkspace, listWorkspaces, currentWorkspace } from './workspace.js';
import { finalizeSession, extractMemory, loadMemory, appendMemory, recentJournal, dedupeMemory, removeMemoryLines } from './memory.js';
import { recordUsage, listCacheStats, summarizeCacheStats, formatCacheSummary, costBreakdown } from './cachestats.js';
import { presetList, buildPreset } from './mcp-presets.js';
import {
  addSchedule,
  listSchedules,
  readSchedule,
  removeSchedule,
  pauseSchedule,
  resumeSchedule,
  chainSchedules,
  reconcileSchedules,
  runSleeper,
  formatScheduleRow,
  postRunStatus,
} from './schedule.js';
import { createAgent } from './agent.js';
import { saveTaskStateMerge, clearTaskState, checkpointHint } from './task-state.js';
import { createPermission } from './permissions.js';
import { buildSystemPrompt } from './prompts.js';
import { listSkills, tamperedSkillNames } from './skills.js';
import { costGuardStatus } from './cost-guard.js';
import { libraryList, searchLibrary, installSkill, uninstallSkill, reinstallSkill, trustSkill } from './skill-lib.js';
import { syncLogin, syncLogout, syncPush, syncPull, syncStatus, syncRemoteList, maybeAutoSync, syncChangePassword, syncShareCreate, syncShareList, syncShareAccept, syncShareRevoke, listSyncConflicts, resolveSyncConflict } from './sync.js';
import { runWebServer } from './web/server.js';
import { routeTask, routingConfig } from './routing.js';
import { detectSandbox } from './tools/bash.js';
import { generateTitle, renameSessionFile, titleModel } from './titles.js';
import { estimateCost, isPeakHour, deferToOffpeak } from './pricing.js';
import { createIO, style, C } from './ui.js';
import {
  createSession,
  latestSession,
  appendMessages,
  rewriteSession,
  loadSession,
  listSessions,
  sessionPreview,
  relativeTime,
  searchSessions,
} from './session.js';

const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

// v0.4.7（P3 T22）：帮助正文移到 src/help.js，与 REPL 共用一份（此前两份已分叉出三行差异）
function printHelpLines(/** @type {any} */ out) {
  for (const [text, code] of helpLines({ variant: 'cli', home: mingdaoHome() })) {
    out(code ? style(text, code) : text);
  }
}

function parseArgs(/** @type {any} */ argv) {
  const opts = /** @type {Record<string, any>} */ ({ prompt: [], model: null, continueSession: false, resume: false, format: 'text' });
  // P1-2 / P2-24（v0.4.5）：遇第一个位置参数后停止解析全局 flag——此前贪婪匹配任意位置的 --model/init，
  // 导致 `mingdao run "任务" --model X` 的 --model 被顶层剥除（后台/定时指定模型静默失效），
  // 且提问文本含「init」即误触发初始化向导。此后子命令 flag 原样收入 prompt 交子命令解析。
  let seenArg = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!seenArg) {
      if (a === '-h' || a === '--help') { opts.help = true; continue; }
      else if (a === '-v' || a === '--version') { opts.version = true; continue; }
      else if (a === '-c' || a === '--continue') { opts.continueSession = true; continue; }
      else if (a === '--journal') { opts.journal = true; continue; }
      else if (a === '-p' || a === '--preset') { opts.preset = argv[++i]; continue; }
      else if (a.startsWith('--preset=')) { opts.preset = a.slice(9); continue; }
      else if (a === '-r' || a === '--resume') { opts.resume = true; continue; }
      else if (a === '--init' || a === 'init') { opts.init = true; continue; }
      else if (a === '-m' || a === '--model') { opts.model = argv[++i]; continue; }
      else if (a.startsWith('--model=')) { opts.model = a.slice(8); continue; }
      else if (a === '-f' || a === '--format') { opts.format = argv[++i] || 'text'; continue; }
      else if (a.startsWith('--format=')) { opts.format = a.slice(9); continue; }
    }
    seenArg = true;
    opts.prompt.push(a);
  }
  if (!['text', 'json'].includes(opts.format)) opts.format = 'text';
  return opts;
}

async function generatePlan(/** @type {any} */ provider, /** @type {any} */ modelName, /** @type {any} */ task) {
  const res = await provider.chat({
    model: modelName,
    messages: [
      {
        role: 'system',
        content:
          '你是规划专家。为任务输出可执行计划：步骤列表（注明每步将使用的工具）、涉及的文件、风险点。不要执行任何工具、不要写代码。≤400 字，中文。',
      },
      { role: 'user', content: task },
    ],
    tools: [],
    temperature: 0.3,
    maxTokens: 2048,
  });
  return res.text || null;
}

// —— 后台任务 worker（Phase C C2）：已抽取至 src/tasks/worker.js，入口处动态导入 ——

/** CLI 子命令分发表（模块级常量：main 里每加一个命令都会让它变长，把它搬出来既不占函数行数、也少一层缩进）。 */
const DISPATCH_TABLE = /** @type {Record<string, any>} */ ({
    update: { module: 'update', handler: 'handleUpdateFamily' },
    rollback: { module: 'update', handler: 'handleUpdateFamily' },
    batch: { module: 'update', handler: 'handleUpdateFamily' },
    cost: { module: 'update', handler: 'handleUpdateFamily' },
    audit: { module: 'update', handler: 'handleUpdateFamily' },
    tasks: { module: 'schedule', handler: 'handleTasks' },
    schedule: { module: 'schedule', handler: 'handleSchedule' },
    workspace: { module: 'workspace', handler: 'handleWorkspace' },
    mcp: { module: 'workspace', handler: 'handleMcp' },
    sync: { module: 'sync', handler: 'handleSync' },
    skill: { module: 'skill', handler: 'handleSkill' },
    web: { module: 'skill', handler: 'handleWeb' },
    sessions: { module: 'skill', handler: 'handleSessions' },
    key: { module: 'key', handler: 'handleKey' },
    desktop: { module: 'desktop', handler: 'handleDesktop' },
    diagnose: { module: 'diagnose', handler: 'handleDiagnose' },
    pack: { module: 'pack', handler: 'handlePack' }, // v0.5.0：垂域 Pack 查看/校验/脚手架
    ledger: { module: 'ledger', handler: 'handleLedger' }, // v0.6.0 C1：执行账本（导出/校验）
    net: { module: 'net', handler: 'handleNet' }, // v0.6.0 C3：出网白名单与出网自证
    app: { module: 'app', handler: 'handleApp' }, // v0.8.0：DeepSeek 应用全家桶（服务端搜索/思考/阅读/文件/语音）
});

async function main() {
  // v0.6.2（B-UI-1/B-CLI-1/B-REPL-1）：先装管道兜底，再输出任何东西。
  // `mingdao … | head -1` 这类最常见的用法此前会因 stdout EPIPE 未捕获而带堆栈崩溃。
  installPipeGuards({ exitOnEpipe: true });
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelpLines(console.log);
    return;
  }
  if (opts.version) {
    console.log('mingdao ' + pkg.version);
    return;
  }
  // 最近会话日志默认不注入（新会话全新开始）；--journal 显式带上
  const withJournal = Boolean(opts.journal);
  // 审计 P2-5（v0.4.2）：jsonMode 提前到 opts 解析后判定——此前在单次提问分支内才判定，
  // 预设/tools/MCP 等提示在判定前已打到 stdout，污染 --format json 的单行 JSON 输出。
  const jsonMode = opts.format === 'json';

  // —— 命令分发（已拆至 src/commands/，评估 P0-1 拆 cli.js）——
  // 各 handler 返回 true = 已处理；false = 按普通提问继续（保留词劫持防护）。
  // 质检 M3：显式命令映射（命令 → {module, handler}），模块与命令一一对应、handler 名显式可查
  {
    const dispatchTable = DISPATCH_TABLE;
    const hit = dispatchTable[opts.prompt[0]];
    if (hit) {
      const mod = await import(`./commands/${hit.module}.js`);
      const fn = mod[hit.handler];
      const handled = await fn(opts.prompt[0], opts.prompt.slice(1));
      if (handled) return;
    }
  }

  // 质检 A9：run/run-worker 共用同一参数解析（此前两份重复且语义微妙不同）
  const parseRunArgs = (/** @type {any} */ argv, { questionFlag = false } = {}) => {
    // v0.13.0（M-02 报告1）：--permission-origin / --permission-grant 是 startTask 传给 worker 的
    // 权限来源/授权依据（worker 端据此复核 auto）；CLI 直接 `mingdao run` 不传 → 默认 'cli' 可信。
    const out = { question: '', permission: null, permissionOrigin: null, permissionGrant: null, model: null, offpeak: false };
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i];
      if (a === '--permission') out.permission = argv[++i];
      else if (a === '--permission-origin') out.permissionOrigin = argv[++i];
      else if (a === '--permission-grant') out.permissionGrant = argv[++i];
      else if (a === '--model') out.model = argv[++i];
      else if (a === '--offpeak') out.offpeak = true;
      else if (a === '--question') {
        const parts = [];
        while (i + 1 < argv.length && !['--permission', '--permission-origin', '--permission-grant', '--model', '--offpeak'].includes(argv[i + 1])) {
          parts.push(argv[++i]);
        }
        out.question = parts.join(' ');
      } else if (!out.question) out.question = a;
    }
    return out;
  };

  // 后台任务 worker（内部入口，由 mingdao run 启动；逻辑在 tasks/worker.js，Phase C C2）
  if (opts.prompt[0] === 'run-worker') {
    const id = opts.prompt[1];
    const { question, permission, model, offpeak, permissionOrigin, permissionGrant } = parseRunArgs(opts.prompt.slice(2));
    const { runWorkerTask } = await import('./tasks/worker.js');
    await runWorkerTask(id, question, { permission, model, offpeak, permissionOrigin, permissionGrant });
    return;
  }

  // 后台任务启动：mingdao run "<任务>" [--permission auto] [--model x]
  if (opts.prompt[0] === 'run') {
    const { question, permission, model, offpeak } = parseRunArgs(opts.prompt.slice(1));
    if (!question) {
      console.log('用法：mingdao run "<任务>" [--permission auto|readonly] [--model 模型名] [--offpeak]');
      process.exitCode = 1;
      return;
    }
    const home0 = ensureHome();
    reconcileSchedules(home0);
    const task = startTask(home0, question, { permission, model, cwd: process.cwd(), offpeak });
    console.log(`✓ 后台任务已启动 ${task.id}`);
    console.log(`  查看：mingdao tasks · 实时刷新：mingdao tasks watch · 停止：mingdao tasks kill ${task.id}`);
    return;
  }

  // 任务面板：mingdao tasks [watch|kill <id>]
  // 调度器 worker（内部入口，由 schedule 系统启动的 sleeper 进程）
  if (opts.prompt[0] === 'schedule-worker') {
    const home0 = ensureHome();
    await runSleeper(home0, opts.prompt[1]);
    return;
  }

  // 单守护进程调度器（评估 P3-5）：一进程监督全部调度任务（协程复用 runSleeper），无任务自动退出
  if (opts.prompt[0] === 'schedule-daemon') {
    // v0.16.0（审计 S-2 / X-2）：调度守护是长驻进程——安装全局 unhandledRejection 护栏
    // （记录 + 计数 + 限频，不退出）；uncaughtException 保持默认（同步崩溃仍退出）。
    // 只挂在这个分支：一次性 CLI 命令不安装，退出码与 stdout 输出保持不变。
    installProcessGuards({ label: 'schedule-daemon' });
    const home0 = ensureHome();
    const { listSchedules, runSleeper, sleeperAlive, procAlive, daemonPidFile, writeSchedule } = await import('./schedule.js');
    const { readTask, taskWorkerAlive } = await import('./tasks.js');
    const handled = new Set();
    const supervising = new Set(); // 本 daemon 正在监督的任务（防崩溃恢复误判正在执行的任务）
    const nonce = String(opts.prompt[1] || '');
    // v0.4.7（T15）：租约丢失后置位——在途的 runSleeper 协程据此立即退出。
    // every 型任务是常驻循环，不通知就永远不结束，旧 daemon 会一直被撑住 → 与新 daemon 并跑。
    let leaseLost = false;
    try {
      for (;;) {
        // 守护进程租约自检（2026-09-03，防双 daemon）：pidfile 不再等于「我的 pid nonce」
        // 即视为已被 stop 或已被新 daemon 取代——立即退出，绝不与新 daemon 并跑重复执行任务
        try {
          if (fs.readFileSync(daemonPidFile(home0), 'utf8').trim() !== `${process.pid} ${nonce}`) {
            leaseLost = true;
            break;
          }
        } catch {
          leaseLost = true;
          break; // pidfile 被删 = 已被 stop
        }
        const jobs = listSchedules(home0);
        if (!jobs.some((j) => j.status === 'pending' || j.status === 'running')) break;
        for (const j of jobs) {
          // 崩溃恢复（审计）：'running' 但无人监督且 worker 已死 → 按任务结果定案或重新排队，
          // 避免任务永久卡在 running（此前 daemon 重启后既不重跑也不收尾）
          if (j.status === 'running' && !supervising.has(j.id) && !sleeperAlive(j.pid, j.id)) {
            const t = j.lastTaskId ? readTask(home0, j.lastTaskId) : null;
            // v0.4.7（P2 T15）：先看「跑这个任务的宿主进程」是否仍存活。存活说明它正在跑
            // （可能还没写 lastTaskId），**等它**——否则「本 daemon 刚接管 + 旧 daemon 在途」
            // 会被当成崩溃残留 → 重置 pending → 并发重跑同一任务。
            //
            // v0.6.3（P1-5）：但「宿主就是自己」时必须例外——markRunning 写的 runnerPid 就是
            // 本 daemon 的 pid，于是 `procAlive(自己)` 恒真 → `continue` → 这条 job **永久跳过**：
            // 面板一直转圈、既不重跑也不收尾，用户只能 daemon stop + 删 pidfile 自愈。
            // 同理：宿主只是"标记"，真正在跑的是 detached worker，绝不能凭宿主死活就重排。
            const runnerIsSelf = Number(j.runnerPid) === process.pid;
            if (!runnerIsSelf && procAlive(j.runnerPid)) continue;
            // worker 仍活着（宿主被 SIGKILL 但 detached worker 还在跑）→ **绝不重排**，
            // 否则同一个任务会跑第二遍；等它收尾，下一轮恢复会走「t.status !== running」的定案分支。
            if (t && t.status === 'running' && taskWorkerAlive(t)) continue;
            if (!t) {
              await writeSchedule(home0, { ...j, status: 'pending' });
              continue;
            }
            if (t.status !== 'running') {
              const result = t.status === 'done' ? 'done' : t.status === 'timedout' ? 'timedout' : 'failed';
              // P1-4（v0.4.5）：every 周期任务崩溃恢复不能终态化——复用 postRunStatus 重排下一期回 pending，
              // 否则周期任务静默永停（此前与 once/after 一视同仁写成 done/failed，reconcile 永远跳过）。
              if (j.kind === 'every') {
                const ns = postRunStatus(j, result);
                await writeSchedule(home0, { ...j, ...(ns || { status: result }), lastRunAt: t.startedAt || j.lastRunAt, runs: (j.runs || 0) + 1 });
              } else {
                await writeSchedule(home0, { ...j, status: result, lastRunAt: t.startedAt || j.lastRunAt, runs: (j.runs || 0) + 1 });
              }
              continue;
            }
            // 走到这里：t.status === 'running' 但宿主进程已死 → 孤儿任务。
            // 显式重新排队（清掉宿主标记），而不是留一个永远 running 的 job。
            await writeSchedule(home0, { ...j, status: 'pending', runnerPid: null });
            continue;
          }
          if (j.status !== 'pending' || handled.has(j.id)) continue;
          if (sleeperAlive(j.pid, j.id)) continue; // 旧式 sleeper 仍在：交回给它，避免双跑
          if (j.lastTaskId) {
            const t = readTask(home0, j.lastTaskId);
            if (t && t.status === 'running') continue; // worker 仍在跑（异常窗口），不重拉
          }
          handled.add(j.id);
          supervising.add(j.id);
          runSleeper(home0, j.id, { shouldStop: () => leaseLost })
            // v0.6.3（P1-5）：不能静默吞。协程一次异常（锁超时/写盘失败）此前**无痕**消失，
            // 于是 job 停在 running、下一轮恢复又因 runnerPid 指向自己而跳过 → 永久卡住。
            // 现在至少留一条可诊断的日志（用户能在 daemon 日志里看到"为什么没跑"）。
            .catch((/** @type {any} */ e) => {
              try {
                console.error(`[MingDao] ⚠ 调度协程异常（任务 ${j.id}）：${e?.message || e}`);
              } catch {}
            })
            .finally(() => {
              handled.delete(j.id);
              supervising.delete(j.id);
            });
        }
        await new Promise((r) => setTimeout(r, 2000));
      }
    } finally {
      // 只删除「仍指向自己」的 pidfile：租约被改写/被新 daemon 取代而退出时，
      // 绝不误删新 daemon 的 pidfile（否则新 daemon 下一次租约检查会连锁退出，双守护全灭）
      try {
        if (fs.readFileSync(daemonPidFile(home0), 'utf8').trim() === `${process.pid} ${nonce}`) {
          fs.rmSync(daemonPidFile(home0), { force: true });
        }
      } catch {}
    }
    // v0.4.7（P2 T15）：租约丢失（或已无待办）后，**等在途任务收尾再主动退出进程**。
    // 此前只 break 出监督循环：已启动的 runSleeper 协程仍持有定时器把事件循环撑住，
    // 进程不退出、继续监督 → 与新 daemon 并跑同一批任务（重复执行的第二个来源）。
    // 上限 5 分钟兜底，避免某个任务卡死导致旧 daemon 永不退出。
    for (let i = 0; i < 300 && supervising.size > 0; i++) {
      await new Promise((r) => setTimeout(r, 1000));
    }
    process.exit(0);
  }

  // 任务队列与调度：mingdao schedule add/list/remove/pause/resume/chain
  // 开机自启：mingdao autostart on|off|status
  if (opts.prompt[0] === 'autostart') {
    const sub = opts.prompt[1] || 'status';
    if (sub === 'on') {
      console.log(enableAutostart() ? '✓ 已开启开机自启（登录后自动启动 mingdao web）' : '[错误] 设置失败');
    } else if (sub === 'off') {
      console.log(disableAutostart() ? '✓ 已关闭开机自启' : '[错误] 关闭失败');
    } else {
      console.log(autostartStatus() ? `✓ 开机自启已开启（${autostartPath()}）` : '✗ 未开启（mingdao autostart on 开启）');
    }
    return;
  }

  // 工作空间：mingdao workspace add|list|use|path|remove
  // 云同步：mingdao sync login|logout|push|pull|status · 自建服务端 mingdao sync-server [端口]
  if (opts.prompt[0] === 'sync-server') {
    const { runSyncServer } = await import('./sync-server.js');
    await runSyncServer({ port: Number(opts.prompt[1]) || undefined });
    return;
  }
  const home = ensureHome();
  // v0.6.3（H-7）：进向导**之前**先分清「没有配置」与「配置读不出来」。
  // 后者若被当成首次运行，向导会用全新对象整文件覆盖掉用户配置（customModels/mcpServers/
  // sync/net/costGuard 全丢）且不备份。这里先把损坏文件改名备份并告警，再继续走首次向导。
  const cfgStrict = readConfigStrict();
  if (cfgStrict.exists && !cfgStrict.ok) quarantineCorruptConfig(cfgStrict.error || '未知原因');
  let cfg = loadConfig();
  if (!cfg || opts.init) {
    const wio = createIO();
    cfg = await runWizard(wio);
    wio.close();
    if (opts.init) return;
  }

  // 模型回退链（向导允许跳过模型选择 → cfg.model 可缺省）：参数 > config > 该服务商首个预设模型 > flash
  let modelName = opts.model || cfg.model || /** @type {any} */ (PROVIDERS)[cfg.provider]?.models?.[0] || DEFAULT_MODEL;
  const io = createIO();
  const workingDir = process.cwd();

  // v0.4.0 Agent Preset：--preset <名> 应用声明式预设（工具白名单/权限/模型/参数 + 系统提示定制段）。
  // 预设覆盖优先级：CLI 显式参数 > 预设 > config.json。
  // 会话级 overlay：不改写 cfg（否则 REPL /model、/think 的 saveConfig 会把预设字段持久化进 config.json）。
  let activePreset = /** @type {any} */ (null);
  let presetBlock = '';
  let presetOverlay = /** @type {Record<string, any>} */ ({});
  if (opts.preset) {
    const { loadPreset, presetConfigOverrides, presetSystemBlock, presetPermissionOverride, listPresets } = await import('./presets.js');
    activePreset = loadPreset(workingDir, opts.preset);
    if (!activePreset) {
      const names = listPresets(workingDir).map((/** @type {any} */ p) => p.name).join(', ') || '（无可用预设）';
      if (!jsonMode) io.print(style(`⚠ 预设 "${opts.preset}" 不存在。可用：${names}`, C.yellow));
    } else {
      presetOverlay = { ...presetConfigOverrides(activePreset), presetName: activePreset.name };
      // P0（v0.4.1）：预设 permission 提权防护——预设不得把 ask/readonly 静默改成 auto
      const permOv = presetPermissionOverride(activePreset, cfg.permission ?? 'ask');
      if (permOv.escalated) {
        delete presetOverlay.permission;
        if (!jsonMode) io.print(style(`⚠ 预设 "${activePreset.name}" 声明 permission=${activePreset.permission} 属提权（当前 ${cfg.permission ?? 'ask'}），已忽略并保持 ${permOv.permission}。`, C.yellow));
      } else if (activePreset.permission !== undefined) {
        presetOverlay.permission = permOv.permission;
      }
      if (!opts.model && presetOverlay.model) modelName = presetOverlay.model;
      presetBlock = presetSystemBlock(activePreset);
      if (!jsonMode) io.print(style(`▣ 已应用智能体预设：${activePreset.name}${activePreset.label ? '（' + activePreset.label + '）' : ''}`, C.cyan));
    }
  }
  // agent 使用的配置 = cfg + 预设 overlay（presetTools/permission/参数按预设生效，cfg 本体保持干净）
  const agentCfgBase = Object.keys(presetOverlay).length ? { ...cfg, ...presetOverlay } : cfg;
  // v0.6.17 §3.64：本进程的权限来源随 cfg 进账本（`run.start.permissionSource`）。
  // 顺序与生效值一致：预设 overlay 里有 permission > config.json 的 permission > 内置缺省。
  // 注意**不写回 cfg**（agentCfg 是副本）：repl 的 saveConfig(cfg) 绝不能把来源字段持久化。
  const permissionSource = Object.prototype.hasOwnProperty.call(presetOverlay, 'permission')
    ? 'preset'
    : cfg.permission !== undefined && cfg.permission !== null
      ? 'config'
      : 'default';
  const agentCfg = { ...agentCfgBase, permissionSource };

  const pc0 = resolveProviderConfig(cfg, modelName);
  // v0.6.0 C4：内网/本机端点（vLLM、Ollama、OneAPI 等）通常不校验密钥，很多也不发放密钥。
  // 此前一律硬性要求 Key，等于把「不需要 Key」的私有化部署挡在门外——而那正是本期要服务的场景。
  // 判据复用 isLocalBaseUrl（与本地模型分层超时同一来源），不另起一套「什么算本地」的定义。
  if (!pc0.apiKey && !isLocalBaseUrl(pc0.baseUrl)) {
    io.print(
      style(
        `未找到 API Key。\n` +
          `  · 运行 ${C.bold}mingdao key set ${pc0.name}${C.reset} 保存密钥，或\n` +
          `  · 运行 ${C.bold}mingdao init${C.reset} 重新配置，或\n` +
          `  · 设置环境变量 ${C.bold}MINGDAO_API_KEY${C.reset}（或 ${pc0.envHint}）。`,
        C.red
      )
    );
    process.exitCode = 1;
    return;
  }
  if (!pc0.apiKey) {
    io.print(style(`使用本机/内网端点 ${pc0.baseUrl}（未配置 API Key——本地端点通常不校验，按无凭证发送：不发 Authorization 头）`, C.dim));
  }

  let provider = await createProvider(cfg, modelName);
  const permission = createPermission(agentCfg.permission ?? 'ask', io);
  // v0.4.0 契约化：挂载 config.tools 声明式第三方工具（幂等，重启生效）
  {
    const { mountConfigTools } = await import('./tools/index.js');
    const mounted = mountConfigTools(cfg);
    if (mounted.length && !jsonMode) io.print(style(`🔧 已挂载声明式工具（config.tools）：${mounted.join(', ')}`, C.dim));
  }
  // v0.5.0 阶段 A：挂载垂域 Pack（工具进注册表；约束与提示词段进进程级上下文）。
  // 坏 Pack 只告警不阻塞启动；未装 Pack 时全部惰性。
  {
    const { mountPacks } = await import('./packs.js');
    const packCtx = await mountPacks(cfg, { cwd: workingDir });
    for (const w of packCtx.warnings) console.error(`[MingDao] ⚠ ${w}`);
    if (packCtx.mounted.length && !jsonMode) {
      io.print(style(`📦 已加载垂域 Pack：${packCtx.mounted.map((p) => `${p.name} v${p.version}`).join(', ')}`, C.dim));
    }
  }
  // v0.6.0 阶段 C3：出网闸门（未配置 config.net 时不安装，既有行为零影响）
  {
    const { installEgressGate } = await import('./net-guard.js');
    if (installEgressGate(cfg.net) && !jsonMode) {
      const pol = cfg.net || {};
      io.print(style(`🌐 出网白名单已启用（mode=${pol.mode === 'block' ? 'block' : 'warn'}，${Array.isArray(pol.allow) ? pol.allow.length : 0} 条规则）：mingdao net report 查看明细`, C.dim));
    }
  }
  // 会话级 undo 备份仓：模型切换、子代理均共享，撤销记录不丢失
  const sessionUndoStore = { backups: new Map() };
  // MCP 服务器：后台启动（不阻塞交互），就绪后工具自动出现在后续轮次
  let mcpManager = /** @type {any} */ (null);
  const mcpFacade = {
    toolSchemas: () => (mcpManager ? mcpManager.toolSchemas() : []),
    call: (/** @type {any} */ n, /** @type {any} */ a) => (mcpManager ? mcpManager.call(n, a) : Promise.reject(new Error('MCP 未就绪'))),
    isReadonly: (/** @type {any} */ n) => (mcpManager ? mcpManager.isReadonly(n) : false),
    status: () => (mcpManager ? mcpManager.status() : [{ name: '（连接中…）', ok: false, tools: 0, error: '' }]),
    stop: () => {
      if (mcpManager) mcpManager.stop();
    },
  };
  if (cfg.mcpServers && Object.keys(cfg.mcpServers).length) {
    // A2：预热——await 连接（6s 超时）；超时本会话冻结工具集（不再中途注入，保护前缀缓存）。
    // 超时后输家 promise 仍在跑：迟到就绪的 manager 立即 stop，防 detached 子进程成孤儿（自查 #2）
    const mcpStartP = startMcpServers(cfg.mcpServers, workingDir, cfg).catch(() => null);
    mcpManager = await Promise.race([
      mcpStartP,
      new Promise((/** @type {any} */ r) => setTimeout(() => r(null), 6000)),
    ]);
    if (!mcpManager) mcpStartP.then((/** @type {any} */ m) => { if (m) m.stop(); });
    if (mcpManager) {
      const ready = mcpManager.status().filter((/** @type {any} */ s) => s.ok).length;
      if (io && !opts.prompt.length && !jsonMode) {
        io.print(style(`✓ MCP 就绪：${ready}/${mcpManager.status().length} 个服务器，共 ${mcpManager.toolSchemas().length} 个工具`, C.dim));
      }
    } else if (io && !opts.prompt.length && !jsonMode) {
      io.print(style('⚠ MCP 连接超时（6s）：本会话不注入 MCP 工具（重启 mingdao 可重试）', C.dim));
    }
  }
  const sessionRef = { name: null }; // 会话名在下方 REPL 初始化中回填（审计归因用）
  // 会话文件与落盘游标共享槽：REPL（commands/repl.js）创建会话/更新游标后回填，
  // TUI agent 的 onCompact 经此槽重写会话文件（Phase C C2 抽取后的正确连线，防 ReferenceError 静默吞掉压缩）
  const tuiState = /** @type {{session: any, persisted: number}} */ ({ session: null, persisted: 0 });
  let agent = createAgent({
    provider,
    permission,
    io,
    modelName,
    workingDir,
    cfg: agentCfg,
    undoStore: sessionUndoStore,
    mcp: mcpFacade,
    sessionRef,
    // 自动压缩后重写会话文件 + 同步落盘游标（经 tuiState 共享槽与 REPL 会话联动）
    onCompact: (/** @type {any} */ msgs) => {
      if (tuiState.session) rewriteSession(tuiState.session.file, msgs, 'compact');
      tuiState.persisted = msgs.length;
    },
  });
  const preset = modelPreset(modelName);

  // —— 单次提问模式 ——
  if (opts.prompt.length > 0) {
    const question = opts.prompt.join(' ');
    // 自动路由：规划类任务切 planner，执行类走 executor（JSON 模式静默）
    const route = await routeTask({ cfg, provider, currentModel: modelName, text: question });
    if (route.model !== modelName) {
      if (!jsonMode) io.print(style(`⤷ 自动路由 → ${route.model}（${route.reason}）`, C.dim));
      // 审计 P1-2（第五轮复审实证）：先按新模型重建 provider、再改模型名——
      // 此前顺序颠倒（先赋值再判断），条件恒假，跨服务商路由池会把 executor 模型名
      // 发到 planner 的 baseUrl/key 上（401/404）。默认同服务商配置不受影响。
      provider = await createProvider(cfg, route.model);
      modelName = route.model;
    }
    // JSON 模式：关闭流式输出，结果以单行 JSON 输出（脚本/管道友好）
    const turnIo = jsonMode ? createIO({ quiet: true }) : io;
    const session = createSession(home);
    const messages = [
      { role: 'system', content: buildSystemPrompt({ modelName, workingDir, withJournal, presetBlock }) },
      { role: 'user', content: question },
    ];
    let oneShotPersisted = messages.length;
    const oneShotRef = { name: path.basename(session.file) };
    const turnAgent = createAgent({
      provider,
      permission,
      io: turnIo,
      modelName,
      workingDir,
      cfg: agentCfg,
      undoStore: sessionUndoStore,
      mcp: mcpFacade,
      sessionRef: oneShotRef,
      onCompact: (/** @type {any} */ msgs) => {
        rewriteSession(session.file, msgs, 'compact');
        oneShotPersisted = msgs.length;
      },
    });
    appendMessages(session.file, messages);
    try {
      const res = await turnAgent.runTurn(messages);
      appendMessages(session.file, messages.slice(oneShotPersisted));
      if (!jsonMode && cfg.autoTitle !== false && res.text) {
        // 审计 P2-4（v0.4.2）：autoTitle 独立 try/catch——此前 titleModel 目标服务商无 Key 时
        // helperProvider 抛错落入外层 catch，成功回答已输出却被误报失败（exitCode=2）。
        try {
          const tModel = titleModel(cfg, modelName);
          const title = await generateTitle(await helperProvider(cfg, tModel, provider), tModel, question);
          if (title) {
            const renamed = renameSessionFile(fs, path, home, session, title);
            if (renamed) io.print(style(`✓ 会话标题：${path.basename(renamed)}`, C.dim));
          }
        } catch {}
      }
      // v0.3.0 P0-2：单次提问跑满步数/中断落检查点（--continue 可续跑），正常完成清除
      // v0.6.2：检查点写入结果必须被检查——上面 banner 已经承诺「发送『继续』即可」，
      // 写失败却不出声，就等于给了一个兑现不了的承诺。
      if (res.capHit || res.aborted) {
        const hint = checkpointHint(saveTaskStateMerge(path.basename(session.file), {
          goal: question,
          progress: res.text || '',
          artifacts: res.perf?.deliverables || [],
          status: res.capHit ? 'cap' : 'interrupted',
          updatedAt: new Date().toISOString(),
        }), 'save');
        if (hint) io.print(style(hint, C.yellow));
      } else {
        const hint = checkpointHint(clearTaskState(path.basename(session.file)), 'clear');
        if (hint) io.print(style(hint, C.yellow));
      }
      try {
        // v0.11.0 patch（审计 P1）：会话收尾走调用方的 io（净化后的出口），并把 jsonMode 传下去——
        // 此前 `--format json` 时项目记忆提示会直接 console.log 到 stdout，把唯一一行 JSON 污染成
        // 不可解析（审计 PoC：stdout 前后夹着「📝 项目记忆…」）。jsonMode 下必须完全静默。
        await finalizeSession({ cfg, provider, model: titleModel(cfg, modelName), home, workingDir, messages, turns: 1, lastText: res.text || '', io, jsonMode });
      } catch {}
      try {
        await maybeAutoSync();
      } catch {}
      if (jsonMode) {
        console.log(
          JSON.stringify({
            ok: true,
            text: res.text,
            reasoning: res.reasoning || null,
            usage: res.usage,
            durationMs: res.durationMs,
            steps: res.steps,
            finish: res.finish,
            aborted: res.aborted,
            truncated: res.truncated,
            session: session.name,
          })
        );
        recordUsage(res.perf?.usedModel || modelName, res.usage, /** @type {any} */ (res.perf));
        // 审计 P1（v0.11.0 patch）：跑满步数（capHit）/被中断（aborted）与截断一样是**非正常收尾**，
        // 必须计入退出码（此前 json 只算 truncated/aborted，文本模式连 aborted 都不算 → 脚本看到 0）。
        process.exitCode = res.truncated || res.capHit || res.aborted ? 1 : 0;
      } else {
        io.printUsageLine({ modelName, usage: res.usage, durationMs: res.durationMs });
        if (res.aborted) io.print(style('（已中断）', C.dim));
        recordUsage(res.perf?.usedModel || modelName, res.usage, /** @type {any} */ (res.perf));
        process.exitCode = res.truncated || res.capHit || res.aborted ? 1 : 0;
      }
    } catch (/** @type {any} */ err) {
      if (jsonMode) {
        console.log(JSON.stringify({ ok: false, error: String(err?.message || err) }));
      } else {
        io.print(style('\n[错误] ' + (err?.message || err), C.red));
      }
      process.exitCode = 2;
    }
    mcpFacade.stop();
    io.close();
    return;
  }

  // —— 交互式 TUI（Phase C C2：已抽取至 commands/repl.js） ——
  const { runRepl } = await import('./commands/repl.js');
  await runRepl({ io, cfg, agentCfg, home, pc0, opts, modelName, provider, permission, workingDir, sessionUndoStore, mcpFacade, mcpManager, sessionRef, agent, preset, withJournal, presetBlock, tuiState });
  return;

}

main().catch((err) => {
  console.error('[MingDao] ' + (err?.message || err));
  if (process.env.MINGDAO_DEBUG) console.error(err);
  process.exit(1);
});
