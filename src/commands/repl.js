// 交互式 TUI REPL（Phase C C2：自 cli.js 抽取）。
// 会话主循环：斜杠命令 + 多行输入 + 回合执行 + 自动压缩/标题/记忆/同步。
import fs from 'node:fs';
import { spawnOpts } from '../proc.js';
import path from 'node:path';
import readline from 'node:readline';
import { loadConfig, saveConfig, runWizard, ensureHome, mingdaoHome } from '../config.js';
import { helpLines } from '../help.js';
import { modelPreset, PROVIDERS, DEFAULT_PLANNER_MODEL, DEFAULT_EXECUTOR_MODEL } from '../models.js';
import { maskKey, getStoredKey } from '../credentials.js';
import { createProvider, resolveProviderConfig, helperProvider } from '../providers/index.js';
import { compactConversation } from '../compact.js';
import { makeTokenCounter } from '../tokenizer.js';
import { messageTokens } from '../context.js';
import { startMcpServers } from '../mcp.js';
import { startTask, listTasks, patchTask, killTask, formatTaskRow } from '../tasks.js';
import { enableAutostart, disableAutostart, autostartStatus, autostartPath } from '../autostart.js';
import { notifyTaskDone } from '../notify.js';
import { addWorkspace, removeWorkspace, workspacePath, touchWorkspace, listWorkspaces, currentWorkspace } from '../workspace.js';
import { finalizeSession, extractMemory, loadMemory, appendMemory, recentJournal, dedupeMemory, removeMemoryLines } from '../memory.js';
import { recordUsage, listCacheStats, summarizeCacheStats, formatCacheSummary, costBreakdown } from '../cachestats.js';
import { presetList, buildPreset } from '../mcp-presets.js';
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
} from '../schedule.js';
import { createAgent } from '../agent.js';
import { createPermission } from '../permissions.js';
import { buildSystemPrompt } from '../prompts.js';
import { listSkills, tamperedSkillNames } from '../skills.js';
import { costGuardStatus } from '../cost-guard.js';
import { libraryList, searchLibrary, installSkill, uninstallSkill, reinstallSkill, trustSkill } from '../skill-lib.js';
import { syncLogin, syncLogout, syncPush, syncPull, syncStatus, syncRemoteList, maybeAutoSync, syncChangePassword, syncShareCreate, syncShareList, syncShareAccept, syncShareRevoke, listSyncConflicts, resolveSyncConflict } from '../sync.js';
import { runWebServer } from '../web/server.js';
import { routeTask, routingConfig } from '../routing.js';
import { detectSandbox } from '../tools/bash.js';
import { generateTitle, renameSessionFile, titleModel } from '../titles.js';
import { estimateCost, isPeakHour, deferToOffpeak } from '../pricing.js';
import { createIO, style, C } from '../ui.js';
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
} from '../session.js';
import { loadTaskState, saveTaskStateMerge, clearTaskState, resumePrompt, checkpointHint } from '../task-state.js';

const pkg = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));

// v0.4.7（P3 T22）：帮助正文与 CLI 共用 src/help.js（variant='repl' 多一行 /preset）
/** @param {any} out */
function printHelpLines(out) {
  for (const [text, code] of helpLines({ variant: 'repl', home: mingdaoHome() })) {
    out(code ? style(text, code) : text);
  }
}

/** @param {any} provider @param {any} modelName @param {any} task */
async function generatePlan(provider, modelName, task) {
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

/**
 * 交互式 TUI 主循环（cli.js 装配好 provider/permission/agent 后调用）。
 * 可变状态（modelName/provider/agent）在 ctx 上传递：切换模型时重建。
 * @param {any} ctx
 */
export async function runRepl(ctx) {
  const { io, cfg, home, pc0, opts, permission, workingDir, sessionUndoStore, mcpFacade, sessionRef, preset, withJournal, tuiState } = ctx;
  let presetBlock = ctx.presetBlock || ''; // v0.4.0 Agent Preset 系统提示定制段（/preset 可切换）
  let permissionNow = permission; // /preset 可换权限模式
  // v0.4.0 Agent Preset：agent 用 agentCfg（预设 overlay 会话级生效）；cfg 保持干净供 saveConfig 持久化。
  // v0.6.24 §3.89：REPL 启动时的来源沿用入口（cli.js）算好的值：未切预设 → `config`（config.json
  // 有 permission）或 `default`（内置缺省）；`--preset` 已声明 permission → `preset`。这里只兜底
  // 补齐、绝不写 null——"来源未知"与"来源就是配置"是两件事，REPL 属于后者。
  // 这里**保持同一对象**（不拷贝）：cli.js 装配的首回合 agent 持有的 cfg 就是这个 agentCfg，
  // 原地补来源才能让首回合同样可见；拷贝会让下面的补齐对已有 agent 失效。
  let agentCfg = ctx.agentCfg || { ...cfg };
  if (!agentCfg.permissionSource) {
    agentCfg.permissionSource = cfg.permission !== undefined && cfg.permission !== null ? 'config' : 'default';
  }
  let mcpManager = ctx.mcpManager;
  let modelName = ctx.modelName;
  let provider = ctx.provider;
  let agent = ctx.agent;

  // —— 交互式 TUI ——
  const storedKey = getStoredKey(pc0.name);
  const envKeyDetected = (pc0.envHint && process.env[pc0.envHint]) || process.env.MINGDAO_API_KEY;
  const keySource = envKeyDetected ? '环境变量' : storedKey ? `凭证库 ${maskKey(storedKey)}` : 'config 字段';
  const sandboxMode = cfg.sandbox || 'off';
  const sandboxLabel =
    sandboxMode === 'off' ? 'off' : detectSandbox() === 'bwrap' ? sandboxMode : `${sandboxMode}（bwrap 缺失，已降级）`;
  const routing = routingConfig(cfg);
  const wsNow = currentWorkspace(workingDir);
  io.print('');
  io.box(`MingDao Harness v${pkg.version}`, [
    `模型  ${modelName}${preset?.label ? '（' + preset.label + '）' : ''}`,
    `权限  ${permission.mode} · 密钥  ${keySource}`,
    `沙箱  ${sandboxLabel}${routing ? ` · 路由  ${routing.planner}⇄${routing.executor}` : ''}`,
    wsNow ? `工作空间  ${wsNow.name}（${wsNow.dir}）` : '',
  ].filter(Boolean));
  io.print(style('输入问题开始对话 · /help 查看命令 · Tab 补全 · Ctrl+C 中断生成\n', C.dim));

  // WebUI 自动启动（首次运行 mingdao web 时可选开启，存 config.web.autoStart）：
  // 独立后台进程拉起，退出 TUI 后 WebUI 继续可用；关闭：mingdao web --no-autostart
  if (cfg.web?.autoStart && !process.env.MINGDAO_NO_WEB_AUTOSTART) {
    try {
      const { spawn } = await import('node:child_process');
      const path = await import('node:path');
      const { fileURLToPath } = await import('node:url');
      // 审计 P1-1（v0.4.2）：此前 spawn 的是 repl.js 自身（纯模块无 main 入口），web 参数被静默
      // 丢弃、进程即退——自启 100% 失效还误报「后台启动中」。改为 spawn cli.js web（命令分发入口）。
      const cliEntry = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'cli.js');
      const child = spawn(process.execPath, [cliEntry, 'web'], {
        detached: true,
        stdio: 'ignore',
        env: process.env,
        ...spawnOpts({ detached: true }),
      });
      child.on('error', (err) => io.print(style(`[WebUI 自启失败] ${err?.message || err}（可手动运行 mingdao web ${cfg.web?.port || 3820}）`, C.red)));
      child.unref();
      io.print(style(`🌐 WebUI 后台启动中：http://127.0.0.1:${cfg.web?.port || 3820}（关闭自动启动：mingdao web --no-autostart）`, C.dim));
    } catch (/** @type {any} */ err) {
      io.print(style(`[WebUI 自启失败] ${err?.message || err}`, C.red)); // 质检 L6：不再静默吞掉
    }
  }

  /** @type {any} */
  let session = null;
  if (opts.resume) {
    const list = listSessions(home).slice(0, 10);
    if (!list.length) {
      io.print(style('没有可恢复的历史会话，已新建。', C.dim));
    } else {
      const choice = await io.choose(
        '选择要恢复的会话：',
        list.map((s) => ({ value: s.file, label: `${relativeTime(s.mtime)} · ${sessionPreview(s.file)}` }))
      );
      const loaded = loadSession(choice, cfg);
      if (loaded.messages.length) {
        session = loaded;
        io.print(style(`✓ 已载入会话 ${path.basename(choice)}（${loaded.messages.length} 条消息）`, C.green));
      }
    }
  }
  if (!session && opts.continueSession) {
    const latest = latestSession(home);
    if (latest) {
      const loaded = loadSession(latest.file, cfg);
      if (loaded.messages.length) {
        session = loaded;
        io.print(style(`已载入会话 ${latest.name}（${loaded.messages.length} 条消息）`, C.dim));
      }
    }
    if (!session) io.print('没有可继续的历史会话，已新建。');
  }
  if (!session) session = createSession(home);
  tuiState.session = session;
  sessionRef.name = path.basename(session.file);
  io.print(style(`会话  ${path.basename(session.file)}`, C.dim));

  const systemPrompt = buildSystemPrompt({ modelName, workingDir, withJournal, presetBlock });
  // 恢复会话时刷新 system prompt（用户记忆 / AGENTS.md / 技能清单 / 时间戳以当前为准），
  // 旧 system 消息保留在会话文件中，不影响追加历史。
  const loadedMsgs = session.messages || [];
  const hasOldSystem = loadedMsgs[0]?.role === 'system';
  let messages = hasOldSystem
    ? [{ role: 'system', content: systemPrompt }, ...loadedMsgs.slice(1)]
    : [{ role: 'system', content: systemPrompt }, ...loadedMsgs];
  // v0.3.0 P0-2：续跑——载入有未完成检查点的会话时注入进度摘要，让模型从断点继续
  const resumeTs = loadTaskState(path.basename(session.file));
  if (resumeTs && (resumeTs.status === 'cap' || resumeTs.status === 'interrupted')) {
    messages.push({ role: 'user', content: resumePrompt(resumeTs) });
    io.print(style('⚠ 检测到未完成任务，已注入续跑提示（完成后自动清除）。', C.yellow));
  }
  tuiState.persisted = messages.length;
  let lastUsage = null;
  let lastText = '';
  let planMode = false;
  let routingEnabled = Boolean(routing);
  let lastRouteModel = null; // 会话级路由粘滞（评估 P2-1：执行类会话不再逐轮分类）
  let autoTitled = Boolean(session.messages?.length);
  const stats = { turns: 0, promptTokens: 0, completionTokens: 0 };
  io.setHistory(messages.filter((m) => m.role === 'user').map((m) => m.content));

  /** @param {any} target */
  async function switchToModel(target, { silent = false, persist = true } = {}) {
    try {
      const npc = resolveProviderConfig(cfg, target);
      if (!npc.apiKey) {
        io.print(style('该模型没有可用的 API Key，请先运行 mingdao init 配置。', C.red));
        return false;
      }
      const newProvider = await createProvider(cfg, target);
      provider = newProvider;
      modelName = target;
      // 自动路由的切换只改会话内存态（评估 P3-6：不悄悄改写用户持久默认模型）；/model 显式切换才落盘
      if (persist) {
        cfg.model = target;
        saveConfig(cfg);
      }
      agent = createAgent({
        provider,
        permission: permissionNow,
        io,
        modelName,
        workingDir,
        cfg: agentCfg, // v0.4.0：预设 overlay 恒生效（/model 后白名单不丢）
        undoStore: sessionUndoStore,
        mcp: mcpFacade,
        sessionRef,
        onCompact: (/** @type {any} */ msgs) => {
          rewriteSession(session.file, msgs, 'compact');
          tuiState.persisted = msgs.length;
        },
      });
      messages[0] = { role: 'system', content: buildSystemPrompt({ workingDir, withJournal, presetBlock }) };
      if (!silent) {
        const p2 = modelPreset(modelName);
        io.print(style(`✓ 已切换到 ${C.bold}${modelName}${C.reset}${p2 ? `（${p2.label}）` : ''}`, C.green));
      }
      return true;
    } catch (/** @type {any} */ err) {
      io.print(style('[错误] ' + (err?.message || err), C.red));
      return false;
    }
  }

  for (;;) {
    let input;
    try {
      input = await io.askMultiline(style('你> ', C.green));
    } catch {
      break;
    }
    if (input === '') continue;

    if (input.startsWith('/')) {
      const [cmd, ...rest] = input.split(/\s+/);
      const arg = rest.join(' ');
      // 审计（第五轮 P1-1 教训）：斜杠命令统一 try/catch——单条命令异常只提示不退出，
      // 绝不再因一条命令的错误杀死整个 REPL 会话（历史 P1-1 曾导致会话上下文全丢）
      try {
      if (cmd === '/exit' || cmd === '/quit') break;
      else if (cmd === '/help') printHelpLines(io.print);
      else if (cmd === '/clear') {
        messages = [{ role: 'system', content: systemPrompt }];
        // 评估 P2-1：会话文件同步原子重写为仅新 system——否则旧上下文残留会被 --continue 读回，
        // 且后续 appendMessages 会把 system+新消息重复追加到旧历史之后。
        try {
          rewriteSession(session.file, messages);
        } catch {}
        tuiState.persisted = messages.length;
        // 同上：上下文被清空后，"这个文件你看过"的记忆也必须一起清掉
        agent.clearReadCache?.();
        io.print('已清空上下文（会话文件已同步重置）。');
      } else if (cmd === '/preset') {
        // v0.4.0 Agent Preset：列出/切换声明式智能体预设（工具白名单/权限/参数 + 系统提示定制段）
        const { listPresets, loadPreset, presetConfigOverrides, presetSystemBlock, presetPermissionOverride } = await import('../presets.js');
        if (!arg) {
          const ps = listPresets(workingDir);
          if (!ps.length) io.print(style('（无可用预设。目录：<项目>/.mingdao/presets/、~/.mingdao/presets/、内置 presets/）', C.dim));
          else for (const p of ps) io.print(`  - ${p.name}（${p.label || '无标签'}，${p.source === 'project' ? '项目' : p.source === 'user' ? '用户' : '内置'}）${p.description ? '：' + p.description : ''}`);
          continue;
        }
        const pname = arg.split(/\s+/)[0];
        const p = loadPreset(workingDir, pname);
        if (!p) {
          io.print(style(`预设 "${pname}" 不存在（/preset 列出全部）。`, C.yellow));
          continue;
        }
        const over = presetConfigOverrides(p);
        // 应用覆盖：权限/参数/工具白名单/模型建议——只进 agentCfg（会话级 overlay），
        // 绝不改写 cfg：否则后续 /model、/think 的 saveConfig 会把预设字段持久化进 config.json。
        // P0（v0.4.1）：预设 permission 提权防护——不得把 ask/readonly 静默改成 auto
        const permOv = presetPermissionOverride(p, cfg.permission ?? 'ask');
        if (permOv.escalated) {
          delete over.permission;
          io.print(style(`⚠ 预设 "${p.name}" 声明 permission=${p.permission} 属提权（当前 ${cfg.permission ?? 'ask'}），已忽略并保持 ${permOv.permission}。`, C.yellow));
        } else if (p.permission !== undefined) {
          over.permission = permOv.permission;
        }
        // v0.6.24 §3.89：`/preset` 换了本会话的规则环境，来源必须跟着换。只有预设真的声明、
        // 并被反提权判定采纳了 permission 才记 `preset`（与 cli.js 的 hasOwnProperty 同一口径）；
        // 仅换提示词/工具白名单/模型的预设不冒充来源，沿用切换前的来源。
        const permissionFromPreset = Object.prototype.hasOwnProperty.call(over, 'permission');
        agentCfg = {
          ...cfg,
          ...over,
          presetName: p.name,
          permissionSource: permissionFromPreset
            ? 'preset'
            : agentCfg.permissionSource ?? (cfg.permission !== undefined && cfg.permission !== null ? 'config' : 'default'),
        };
        if (over.model) await switchToModel(over.model, { silent: true, persist: false });
        presetBlock = presetSystemBlock(p);
        permissionNow = createPermission(agentCfg.permission ?? 'ask', io);
        agent = createAgent({
          provider, permission: permissionNow, io, modelName, workingDir, cfg: agentCfg,
          undoStore: sessionUndoStore, mcp: mcpFacade, sessionRef,
          onCompact: (/** @type {any} */ msgs) => {
            rewriteSession(session.file, msgs, 'compact');
            tuiState.persisted = msgs.length;
          },
        });
        messages[0] = { role: 'system', content: buildSystemPrompt({ workingDir, withJournal, presetBlock }) };
        io.print(style(`▣ 已应用智能体预设：${p.name}${p.label ? '（' + p.label + '）' : ''}${over.presetTools ? `，工具白名单 ${over.presetTools.length} 个` : ''}`, C.green));
      } else if (cmd === '/model') {
        if (!arg) {
          io.print(`当前模型：${modelName}`);
          continue;
        }
        await switchToModel(arg);
      } else if (cmd === '/mode') {
        const map = { pro: DEFAULT_PLANNER_MODEL, flash: DEFAULT_EXECUTOR_MODEL };
        const target = /** @type {Record<string, any>} */ (map)[arg] || arg;
        if (!target) {
          io.print('用法：/mode pro|flash|<模型名>（pro=deepseek-v4-pro，flash=deepseek-v4-flash）');
          continue;
        }
        await switchToModel(target);
      } else if (cmd === '/think') {
        const vals = ['low', 'high', 'max'];
        const cur = cfg.reasoningByModel?.[modelName] ?? cfg.reasoningEffort ?? '跟随模型默认';
        if (!arg) {
          io.print(`用法：/think low|high|max|off（当前：${cur}）`);
          continue;
        }
        if (arg === 'off' || vals.includes(arg)) {
          cfg.reasoningByModel = cfg.reasoningByModel || {};
          cfg.reasoningByModel[modelName] = arg; // 按模型独立：只改当前模型（off 转 thinking:{type:'disabled'}）
          saveConfig(cfg);
        } else { io.print(style('无效取值：low|high|max|off', C.red)); continue; }
        agent = createAgent({
          provider, permission: permissionNow, io, modelName, workingDir, cfg: agentCfg,
          undoStore: sessionUndoStore, mcp: mcpFacade, sessionRef,
          onCompact: (/** @type {any} */ msgs) => {
            rewriteSession(session.file, msgs, 'compact');
            tuiState.persisted = msgs.length;
          },
        });
        io.print(style(`✓ 思考强度（${modelName}）：${cfg.reasoningByModel[modelName]}`, C.green));
      } else if (cmd === '/plan') {
        planMode = !planMode;
        io.print(style(`✓ 计划模式：${planMode ? '开' : '关'}${planMode ? '（先出计划，确认后执行）' : ''}`, C.green));
      } else if (cmd === '/route') {
        if (!routing) {
          io.print(style(`未配置自动路由（config.json 的 routing 字段，如 {"enabled":true,"planner":"${DEFAULT_PLANNER_MODEL}","executor":"${DEFAULT_EXECUTOR_MODEL}"}）`, C.dim));
          continue;
        }
        if (arg === 'on' || arg === 'off') routingEnabled = arg === 'on';
        else routingEnabled = !routingEnabled;
        io.print(style(`✓ 自动路由：${routingEnabled ? '开' : '关'}（规划类→${routing.planner}，执行类→${routing.executor}）`, C.green));
      } else if (cmd === '/verbose') {
        io.setShowReasoning(!io.showReasoning);
        io.print(style(`✓ 思考过程显示：${io.showReasoning ? '开' : '关'}`, C.green));
      } else if (cmd === '/compact') {
        if (messages.length <= 6) {
          io.print(style('消息较少（≤6 条），无需压缩。', C.dim));
          continue;
        }
        io.startSpinner('正在压缩上下文…');
        let compacted = null;
        try {
          const count = makeTokenCounter(modelName);
          let total = 0;
          for (const m of messages) total += messageTokens(m, count);
          const budget = Math.max(1000, Math.round(total * 0.5)); // 手动触发：保留约 30% 尾部
          compacted = await compactConversation({
            messages,
            budget,
            count,
            provider,
            executorModel: modelName,
            triggerRatio: 0,
            force: true, // 手动意图明确：跳过最小裁剪门槛
          });
        } catch (/** @type {any} */ err) {
          io.print(style('[压缩失败] ' + (err?.message || err), C.red));
        }
        io.stopSpinner();
        if (!compacted?.messages) {
          io.print(style('未能压缩（被裁段落不足或摘要失败）。', C.dim));
          continue;
        }
        messages = compacted.messages;
        // v0.6.3（H-4）：手动 /compact 此前用**追加**落盘（再补一条"压缩点"标记），而压缩前的历史
        // 早已在文件里 → 每次 /compact 文件近乎翻倍，`-c/--continue` 恢复后历史重复并立刻再次触发压缩。
        // 自动压缩走的是 rewriteSession（原子重写）——两处写盘口径不一致，这里统一到重写。
        rewriteSession(session.file, messages, 'compact');
        tuiState.persisted = messages.length;
        // v0.6.3（M-1）：压缩把早期消息（含文件正文）换成了摘要，但读取去重缓存仍记着"这个文件你看过"
        // → 模型再读同一文件只会拿到「内容与上次读取一致」的占位串，而正文已不在上下文里。
        agent.clearReadCache?.();
        io.print(style(`✓ 已压缩上下文：${compacted.droppedCount} 条早期消息 → 摘要（回收约 ${compacted.droppedTokens} tokens）`, C.green));
      } else if (cmd === '/init') {
        const target = path.join(workingDir, 'AGENTS.md');
        if (fs.existsSync(target) && arg !== 'force') {
          io.print(style(`已存在 ${target}，如需覆盖：/init force`, C.yellow));
          continue;
        }
        const entries = fs.readdirSync(workingDir).slice(0, 20).join('、') || '（空目录）';
        const template =
          `# ${path.basename(workingDir)} 项目约定\n\n` +
          `## 项目概述\n\n（一句话说明项目用途）\n\n` +
          `## 常用命令\n\n（构建、测试、运行命令）\n\n` +
          `## 代码结构\n\n顶层内容：${entries}\n\n` +
          `## 约定与规范\n\n（团队约定、注意事项；MingDao 每次会话会自动读取本文件）\n`;
        fs.writeFileSync(target, template);
        io.print(style(`✓ 已生成 ${target}，将在后续会话自动注入。`, C.green));
      } else if (cmd === '/memory') {
        const memPath = path.join(mingdaoHome(), 'AGENTS.md');
        if (arg.startsWith('add ')) {
          const text = arg.slice(4).trim();
          if (!text) {
            io.print('用法：/memory add <内容>');
            continue;
          }
          // v0.6.7（报告二 P3-3）：此前是**裸 appendFileSync** —— ①没有日期戳（与 appendMemory 的
          // `- [date] …` 格式不一致，后续 dedupe/检索的日期解析会漏掉这类条目）；
          // ②文件不存在时按默认 0644 新建，绕过记忆文件 0600 的私有权纪律。改走同一条写路径。
          appendMemory([String(text)]); // 与 memoryFile() 同一路径（<home>/AGENTS.md，即上面的 memPath）
          io.print(style(`✓ 已追加到用户记忆 ${memPath}（后续会话自动生效）`, C.green));
        } else if (arg === 'extract') {
          io.startSpinner('正在从当前对话提炼记忆…');
          try {
            const existing = loadMemory();
            const lines = await extractMemory(provider, titleModel(cfg, modelName), messages, existing);
            io.stopSpinner();
            if (lines.length) {
              appendMemory(lines);
              io.print(style(`✓ 新增 ${lines.length} 条记忆：`, C.green));
              for (const l of lines) io.print(style('  ' + l, C.dim));
            } else {
              io.print(style('没有发现新的值得记住的内容。', C.dim));
            }
          } catch (/** @type {any} */ err) {
            io.stopSpinner();
            io.print(style('[错误] ' + (err?.message || err), C.red));
          }
        } else if (arg === 'show') {
          const raw = loadMemory();
          if (!raw.trim()) {
            io.print('记忆库为空。');
          } else {
            io.print(style('记忆库（' + memPath + '）：', C.bold));
            raw.split('\n').forEach((l, i) => {
              if (l.trim()) io.print(style(`  ${String(i + 1).padStart(3)}  ${l}`, C.dim));
            });
          }
        } else if (arg.startsWith('remove ')) {
          const kw = arg.slice(7).trim();
          if (!kw) {
            io.print('用法：/memory remove <关键词>（删除包含该词的条目）');
            continue;
          }
          const removed = removeMemoryLines(kw);
          io.print(removed > 0 ? style(`✓ 已删除 ${removed} 条（原文件备份于 ${memPath}.bak）`, C.green) : style('没有匹配的条目。', C.dim));
        } else if (arg === 'dedupe') {
          const removed = dedupeMemory();
          io.print(removed > 0 ? style(`✓ 去重完成：合并 ${removed} 条重复记忆`, C.green) : style('没有重复条目。', C.dim));
        } else if (arg === 'edit') {
          const editor = process.env.EDITOR || process.env.VISUAL;
          if (!editor) {
            io.print(style('未设置 EDITOR 环境变量。可 export EDITOR=nano（或 vim/code）后用 /memory edit 打开记忆文件。', C.yellow));
            continue;
          }
          const { spawnSync } = await import('node:child_process');
          spawnSync(editor, [memPath], { stdio: 'inherit' });
          io.print(style('✓ 记忆文件已编辑（后续会话自动生效）。', C.green));
        } else {
          io.print(style(`用户记忆文件：${memPath}${fs.existsSync(memPath) ? '' : '（尚不存在）'}`, C.dim));
          if (fs.existsSync(memPath)) io.print(style(fs.readFileSync(memPath, 'utf8').slice(0, 2000), C.dim));
          const journal = recentJournal(home, 5);
          if (journal.length) {
            io.print(style('最近会话：', C.bold));
            for (const e of journal.reverse()) io.print(style(`  ${new Date(e.at).toISOString().slice(0, 10)} ${e.firstUser?.slice(0, 40)}`, C.dim));
          }
          io.print('用法：/memory add <内容> 追加 · extract 自动提炼 · show 查看 · remove <词> 删除 · dedupe 去重 · edit 编辑器修改');
        }
      } else if (cmd === '/skills') {
        const skills = listSkills(workingDir);
        if (!skills.length) {
          io.print(
            style(
              '未安装技能。目录：~/.mingdao/skills/（用户级）、<项目>/.mingdao/skills/（项目级）与内置技能库',
              C.dim
            )
          );
          continue;
        }
        const label = (/** @type {any} */ s) => `${s.name}${s.source === 'user' ? '（用户级）' : s.source === 'builtin' ? '（内置）' : ''}`;
        io.box(
          `已安装技能（${skills.length}）`,
          skills.map((s) => `${label(s)}：${s.description || '（无描述）'}`)
        );
        io.print(style(`技能库安装：退出会话后运行 mingdao skill search [关键词] → mingdao skill install <名称>`, C.dim));
      } else if (cmd === '/title') {
        if (!arg) {
          io.print('用法：/title <别名>（给当前会话命名，便于 --resume 识别）');
          continue;
        }
        const safe = arg.replace(/[^\w\u4e00-\u9fa5.-]/g, '_').slice(0, 40);
        let newFile = path.join(home, 'sessions', safe + '.jsonl');
        try {
          fs.appendFileSync(session.file, ''); // 确保文件已创建（尚未写消息时也可能重命名）
          // 同名会话已存在时附加随机后缀，绝不静默覆盖
          if (fs.existsSync(newFile)) {
            newFile = path.join(home, 'sessions', safe + '-' + Math.random().toString(36).slice(2, 6) + '.jsonl');
          }
          fs.renameSync(session.file, newFile);
          session.file = newFile;
          io.print(style(`✓ 会话已命名为 ${path.basename(newFile)}`, C.green));
        } catch (/** @type {any} */ err) {
          io.print(style('[错误] ' + (err?.message || err), C.red));
        }
      } else if (cmd === '/audit') {
        const n = Number(arg) || 10;
        const { listAudit } = await import('../audit.js');
        const rows = listAudit(n);
        if (!rows.length) {
          io.print(style('暂无审计记录（工具调用会自动记录）。', C.dim));
          continue;
        }
        io.print(style(`最近 ${rows.length} 条工具调用审计：`, C.bold));
        for (const r of rows) {
          const when = new Date(r.at).toISOString().slice(0, 19).replace('T', ' ');
          const status = r.denied ? `✖拒绝(${r.reason || ''})` : r.ok ? '✓' : '✖错误';
          io.print(`  ${when}  ${status}  ${r.tool}  ${String(r.args || '').slice(0, 60)}`);
        }
      } else if (cmd === '/mcp') {
        const status = mcpFacade.status();
        if (status.length === 1 && status[0].name === '（连接中…）' && !status[0].ok && !mcpManager) {
          if (!cfg.mcpServers || !Object.keys(cfg.mcpServers).length) {
            io.print(style('未配置 MCP 服务器（config.json 的 mcpServers 字段）。', C.dim));
          } else {
            io.print(style('MCP 服务器连接中…（npx 首次下载依赖可能较慢）', C.dim));
          }
          continue;
        }
        io.box(
          `MCP 服务器（${status.length}）`,
          status.map((/** @type {any} */ s) => `${s.ok ? '✓' : '✖'} ${s.name}${s.ok ? ` · ${s.tools} 个工具` : `：${s.error}`}`)
        );
      } else if (cmd === '/sessions') {
        if (arg) {
          // 关键词全文检索历史会话
          const hits = /** @type {any[]} */ (searchSessions(home, arg));
          if (!hits.length) {
            io.print(style(`未找到包含「${arg}」的会话。`, C.dim));
          } else {
            io.box(`会话检索：${arg}（${hits.length} 个命中）`, hits.map((h) => `${h.name}（${relativeTime(h.mtime)}）`));
            for (const h of hits.slice(0, 5)) io.print(style(`  ${h.snippet}`, C.dim));
            io.print(style('恢复：mingdao --resume（或 mingdao sessions search 命令）', C.dim));
          }
        } else {
          const list = listSessions(home).slice(0, 10);
          if (!list.length) io.print('暂无历史会话。');
          else {
            io.box('历史会话（最近 10 个）', list.map((s) => `${relativeTime(s.mtime)} · ${sessionPreview(s.file)}`));
            io.print(style('检索：/sessions <关键词> · 恢复：mingdao --resume（文件：' + path.join(home, 'sessions') + '）', C.dim));
          }
        }
      } else if (cmd === '/save') {
        io.print(`当前会话自动保存于：${session.file}`);
      } else if (cmd === '/usage') {
        if (lastUsage) {
          io.print(
            style(
              `上轮用量：${lastUsage.prompt_tokens} prompt + ${lastUsage.completion_tokens} completion tokens`,
              C.dim
            )
          );
        } else io.print('尚无用量记录。');
      } else if (cmd === '/status') {
        const sc = estimateCost(modelName, stats.promptTokens, stats.completionTokens);
        io.box('会话状态', [
          `模型  ${modelName} · 权限 ${permission.mode}`,
          `沙箱  ${cfg.sandbox || 'off'}${routing ? ` · 自动路由  ${routingEnabled ? '开' : '关'}（${routing.planner}⇄${routing.executor}）` : ''}`,
          `会话  ${path.basename(session.file)}`,
          `轮次  ${stats.turns} · 消息 ${messages.length} 条`,
          `Tokens  ↑${stats.promptTokens} ↓${stats.completionTokens}`,
          `费用  ${sc == null ? '≈¥—（无价格数据）' : '≈¥' + sc.toFixed(5)}（累计·按当前模型计价）`,
          `计划模式  ${planMode ? '开' : '关'} · 思考显示  ${io.showReasoning ? '开' : '关'} · 任务 ${agent.getTodos().length} 项`,
        ]);
      } else if (cmd === '/cost') {
        const bd = costBreakdown();
        // v0.16.0 U-CACHE：有子代理数据时分开显示「含子代理总」与「主代理」命中率；无子代理保持旧文案。
        const hasSub = Number(bd.subCalls || 0) > 0 || bd.subRate != null;
        io.box('费用分账（含缓存折扣与 Batch 半价的真实口径）', [
          `累计  ≈¥${bd.totalCost.toFixed(5)} · 今日 ≈¥${bd.today.toFixed(5)}` +
            `${bd.totalSaved > 0 ? ` · 相比全未命中已省 ≈¥${bd.totalSaved.toFixed(5)}` : ''}`,
          `缓存命中率${hasSub ? '（含子代理总口径）' : ''}  ${bd.rate != null ? (bd.rate * 100).toFixed(0) + '%' : '暂无缓存数据'}${bd.batchCost > 0 ? ` · Batch 半价任务 ≈¥${bd.batchCost.toFixed(5)}` : ''}`,
          ...(hasSub ? [`主代理命中率  ${bd.mainRate != null ? (bd.mainRate * 100).toFixed(0) + '%' : '暂无缓存数据'} · 子代理 ${Number(bd.subCalls || 0)} 次${bd.subRate != null ? '（子代理命中率 ' + (bd.subRate * 100).toFixed(0) + '%）' : ''}`] : []),
          ...bd.byModel.slice(0, 8).map((m) => `  ${m.model}：${m.turns} 轮（${m.batchTurns ? m.batchTurns + ' 批' : ''}）· ↑${m.prompt} ↓${m.completion} · ≈¥${m.cost.toFixed(5)}${m.saved > 0 ? ` · 省 ¥${m.saved.toFixed(5)}` : ''}`),
        ]);
        const guard = costGuardStatus(modelName);
        if (guard) {
          io.print(
            style(
              `费用护栏：今日 ¥${(guard.cost ?? 0).toFixed(4)} / 上限 ¥${guard.limit.toFixed(2)}${guard.overLimit ? '（已达上限' + (guard.action === 'block' ? '，执行已暂停' : '，仅提醒') + '）' : ''}`,
              guard.overLimit ? C.yellow : C.dim
            )
          );
        }
        const sc2 = estimateCost(modelName, stats.promptTokens, stats.completionTokens);
        io.print(style('会话内累计（本次）' + (sc2 == null ? '≈¥—（无价格数据）' : '≈¥' + sc2.toFixed(5)), C.dim));
      } else if (cmd === '/cache') {
        const entries = listCacheStats();
        if (!entries.length) {
          io.print(style('暂无缓存统计（对话若干轮后自动累积）。', C.dim));
          continue;
        }
        const sum = summarizeCacheStats(entries);
        io.box('缓存命中率仪表盘', formatCacheSummary(sum));
        io.print(style('近 10 次命中率趋势：', C.dim));
        const recent = entries.slice(-10);
        const maxBar = 24;
        for (const e of recent) {
          const rate = e.hit != null && e.hit + e.miss > 0 ? e.hit / (e.hit + e.miss) : null;
          const bar = rate == null ? '—'.repeat(maxBar) : '█'.repeat(Math.round(rate * maxBar));
          io.print(style(`  ${bar.padEnd(maxBar)} ${rate == null ? 'n/a' : (rate * 100).toFixed(0) + '%'}  ${e.model}`, C.dim));
        }
      } else {
        io.print(style('未知命令，输入 /help 查看可用命令。', C.yellow));
      }
      continue;
      } catch (/** @type {any} */ err) {
        io.print(style('[错误] 命令执行失败：' + (err?.message || err), C.red));
        continue;
      }
    }

    // 自动路由：规划类任务切 planner，执行类走 executor（会话粘滞 + 分类缓存见 routing.js）
    if (routingEnabled) {
      const route = await routeTask({ cfg, provider, currentModel: modelName, text: input, sticky: lastRouteModel });
      lastRouteModel = route.model;
      if (route.model !== modelName) {
        const okSwitch = await switchToModel(route.model, { silent: true, persist: false });
        if (okSwitch) io.print(style(`⤷ 自动路由 → ${route.model}（${route.reason}）`, C.dim));
      }
    }

    // 计划模式：先出计划，确认后执行
    if (planMode) {
      io.startSpinner('正在生成计划…');
      let plan = null;
      try {
        plan = await generatePlan(provider, modelName, input);
      } catch (/** @type {any} */ err) {
        io.print(style('[计划生成失败] ' + (err?.message || err), C.red));
      }
      io.stopSpinner();
      if (plan == null) continue;
      io.print(style('── 执行计划 ──', C.bold + C.cyan));
      io.print(plan);
      const okGo = await io.confirm(style('是否按此计划执行？[y/N]', C.yellow));
      if (!okGo) {
        io.print(style('已取消执行，可修改要求后重试。', C.dim));
        continue;
      }
      const planMsg = { role: 'assistant', content: '[执行计划]\n' + plan };
      messages.push(planMsg);
      appendMessages(session.file, [planMsg]);
      tuiState.persisted += 1;
    }

    const userMsg = { role: 'user', content: input };
    messages.push(userMsg);
    appendMessages(session.file, [userMsg]);
    tuiState.persisted += 1;

    try {
      const res = await agent.runTurn(messages);
      lastUsage = res.usage;
      lastText = res.text || lastText;
      stats.turns += 1;
      recordUsage(res.perf?.usedModel || modelName, res.usage, res.perf);
      stats.promptTokens += res.usage.prompt_tokens || 0;
      stats.completionTokens += res.usage.completion_tokens || 0;
      const fresh = messages.slice(tuiState.persisted);
      appendMessages(session.file, fresh);
      tuiState.persisted = messages.length;
      if (!autoTitled && cfg.autoTitle !== false && res.text) {
        autoTitled = true; // 只尝试一次（失败多为缺 Key 这类确定性原因，逐轮重试没有意义）
        // v0.6.2（第三方代码审计 P2-12）：与 cli.js 的同名逻辑保持同一口径——
        // autoTitle 必须**独立** try/catch。此前标题模型所在服务商没有 Key 时
        // `helperProvider` 抛错会落到外层 catch，于是「回答已经成功输出」却被报成错误。
        try {
          const tModel = titleModel(cfg, modelName);
          const title = await generateTitle(await helperProvider(cfg, tModel, provider), tModel, input);
          if (title) {
            const renamed = renameSessionFile(fs, path, home, session, title);
            if (renamed) io.print(style(`✓ 会话标题：${path.basename(renamed)}`, C.dim));
          }
        } catch (/** @type {any} */ err) {
          // 不静默：标题失败不该影响本次回答，但用户有权知道"为什么这次没有标题"
          try {
            io.print(style(`（自动标题已跳过：${String(err?.message || err).slice(0, 80)}）`, C.dim));
          } catch {}
        }
      }
      // v0.3.0 P0-2：跑满步数(capHit)或中断(aborted)落检查点，正常完成清除
      // v0.6.2：检查点写入结果必须被检查（同上 banner 的承诺问题）
      if (res.capHit || res.aborted) {
        const hint = checkpointHint(saveTaskStateMerge(path.basename(session.file), {
          goal: input,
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
      if (res.aborted) {
        io.print(style('（已中断）', C.dim));
      }
      if (res.truncated) {
        io.print(style('[警告] 达到最大工具调用步数，任务可能未完成。', C.yellow));
      }
      if (res.finish === 'length') {
        io.print(style('[提示] 模型输出达到长度上限被截断。', C.yellow));
      }
      io.printUsageLine({ modelName, usage: res.usage, durationMs: res.durationMs });
    } catch (/** @type {any} */ err) {
      io.print(style('[错误] ' + (err?.message || err), C.red));
      io.print(style('提示：可直接继续对话，或 /exit 退出。', C.dim));
    }
  }

  mcpFacade.stop();
  if (stats.turns > 0) {
    io.startSpinner('正在沉淀会话记忆…');
    try {
      await finalizeSession({
        cfg,
        provider,
        model: titleModel(cfg, modelName),
        home,
        workingDir,
        messages,
        turns: stats.turns,
        lastText, io, // v0.11.0 patch：项目记忆提示走净化后的 io.print（与 CLI 同一出口）
      });
    } catch {}
    io.stopSpinner();
  }
  try {
    await maybeAutoSync();
  } catch {}
  io.print('再见，MingDao Harness 与你同行。');
  io.close();
}
