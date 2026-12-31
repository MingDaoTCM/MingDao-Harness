// 后台任务 worker（Phase C C2）：独立进程执行一轮任务并写状态文件。
// 由 cli.js 的内部入口 `mingdao run-worker <id> ...` 启动（startTask 拉起的子进程）。
// 无交互：ask 权限降级 readonly；支持避峰顺延、MCP、自动标题、费用入账、完成通知与自动同步。
import fs from 'node:fs';
import { DEFAULT_MODEL } from '../models.js';
import path from 'node:path';
import { loadConfig, ensureHome } from '../config.js';
import { createProvider, resolveProviderConfig, helperProvider } from '../providers/index.js';
import { startMcpServers } from '../mcp.js';
import { patchTask } from '../tasks.js';
import { notifyTaskDone } from '../notify.js';
import { createAgent } from '../agent.js';
import { createPermission } from '../permissions.js';
import { buildSystemPrompt } from '../prompts.js';
import { createSession, appendMessages, rewriteSession } from '../session.js';
import { recordUsage } from '../cachestats.js';
import { maybeAutoSync } from '../sync.js';
import { isPeakHour, deferToOffpeak } from '../pricing.js';
import { createIO } from '../ui.js';
import { generateTitle, renameSessionFile, titleModel } from '../titles.js';

/**
 * v0.13.0（M-02 报告1）：worker 端的权限复核（纯函数，便于单测/变异）。
 *
 * 为什么 worker 还要再判一次：路由层的闸门只管**创建**任务那一刻；任务落盘后（或旧版本落盘的
 * 任务、或有人直接编辑了 schedule/<id>.json）worker 仍会照着 `permission: "auto"` 跑。这里按
 * **当前 config** 复核 auto 的来源：
 *   · permissionOrigin === 'cli'：CLI `mingdao run --permission auto` / CLI 创建的任务（用户在本机
 *     终端显式指定）→ 放行；
 *   · permissionGrant === 'token'：Web 创建时已启用访问令牌并通过 resolveExplicitPermission 闸门
 *     → 放行（job 文件 0600 归当前用户；同用户可改 config.json 本身，不在威胁模型内）；
 *   · 当前 config 基线本身就是 auto → 放行（用户写进文件的设置）；
 *   · 其余（webui/legacy 的 auto，无令牌、基线非 auto）→ **降级 readonly** 并给出可见 note。
 * ask 照旧降级 readonly（后台无交互）；readonly/非法值不改权限（非法值回落 config）。
 * @param {{permission?: any, configPermission?: any, permissionOrigin?: any, permissionGrant?: any}} [input]
 * @returns {{permission: any, mode: 'auto'|'readonly', note: string, downgraded: boolean, autoAllowed: boolean|null}}
 */
export function recheckWorkerPermission({ permission = null, configPermission = 'ask', permissionOrigin = 'cli', permissionGrant = '' } = {}) {
  const modeOf = (/** @type {any} */ v) => {
    const m = v && typeof v === 'object' ? String(v.mode ?? '') : String(v ?? '');
    return m === 'ask' || m === 'auto' || m === 'readonly' ? m : null;
  };
  const cfgMode = modeOf(configPermission) ?? 'ask';
  const hasExplicit = permission !== null && permission !== undefined && permission !== '';
  const perm = hasExplicit ? permission : configPermission;
  // 对象形态配置（{mode:'ask'}）的兼容锚点（smoke §128 的结构守卫要这行原文）：统一按 mode 归一，
  // 对象形态的 ask 不得漏判（v0.6.7 的既有修复，见下方纯函数说明）。
  const permMode = typeof perm === 'object' && perm ? String(perm.mode ?? '') : String(perm ?? '');
  const chosenMode = permMode === 'ask' || permMode === 'auto' || permMode === 'readonly' ? permMode : cfgMode;
  // 缺省来源按 cli：直接 `mingdao run-worker --permission auto`（CLI 终端显式指定）必须仍有效；
  // schedule 的旧任务由调用方显式传 'legacy'（不可信），不会被这里放行。
  const origin = String(permissionOrigin || 'cli');
  if (chosenMode === 'auto') {
    const autoAllowed = origin === 'cli' || String(permissionGrant || '') === 'token' || cfgMode === 'auto';
    if (autoAllowed) return { permission: perm, mode: 'auto', note: '', downgraded: false, autoAllowed: true };
    return {
      permission: 'readonly',
      mode: 'readonly',
      note: `排程任务的 auto 权限未通过 worker 复核（来源 ${origin}；当前 config 基线 ${cfgMode}；无令牌授权）→ 后台任务按只读执行`,
      downgraded: true,
      autoAllowed: false,
    };
  }
  if (chosenMode === 'ask') {
    return { permission: 'readonly', mode: 'readonly', note: 'ask 权限下后台任务按只读执行', downgraded: false, autoAllowed: null };
  }
  return { permission: perm, mode: 'readonly', note: '', downgraded: false, autoAllowed: null };
}

/**
 * 后台任务结局映射（v0.16.0 审计 O-0；纯函数，便于单测/变异）。
 *
 * 旧实现只判 capHit/truncated/aborted：`agent.runTurn` 的两类"不能当完成"的结局被漏掉——
 *   · 无进展看门狗中止：`res.stalled === true` / `res.status === 'stalled'`（零进展，不是步数上限）；
 *   · 费用护栏拦截：`res.status === 'blocked'`（今日费用达上限，请求未发出/未完成）。
 * 两者落到 worker 里都成了 `done` → 链式编排把「假成功」当依赖已满足，继续启动后续链节，
 * 通知也推「✓ 完成」（审计 O-0，高）。
 *
 * 现在与 capHit/truncated 同口径映射 `failed`（不能当完成），`aborted` 仍映射 `killed`；
 * 并在 note 里写明原因（`无进展中止` / `被费用护栏拦截`），供任务面板/调度历史用户可见。
 * 同时把 `outcome` / `stalled` 持久化进任务记录，供 schedule 依赖判定做纵深防御。
 * @param {any} res agent.runTurn 返回值
 * @returns {{ status: 'done'|'failed'|'killed', outcome: string, stalled: boolean, note: string }}
 */
export function workerOutcome(res) {
  const r = res && typeof res === 'object' ? res : {};
  const stalled = r.stalled === true || r.status === 'stalled';
  const blocked = r.status === 'blocked';
  if (stalled || blocked) {
    if (stalled) {
      const detail = r.note ? `详情：${String(r.note).slice(0, 200)}` : '';
      return {
        status: 'failed',
        outcome: 'stalled',
        stalled: true,
        note: `无进展中止：看门狗判定长时间没有进展，任务未完成（不是步数上限，也不是用户停止）。${detail}`,
      };
    }
    const detail = r.note ? `详情：${String(r.note).slice(0, 200)}` : '';
    return {
      status: 'failed',
      outcome: 'blocked',
      stalled: false,
      note: `被费用护栏拦截：今日费用达到上限，任务未执行或未完成。${detail}`,
    };
  }
  if (r.capHit) return { status: 'failed', outcome: 'capped', stalled: false, note: '' };
  if (r.truncated) return { status: 'failed', outcome: 'truncated', stalled: false, note: '' };
  if (r.aborted) return { status: 'killed', outcome: 'aborted', stalled: false, note: '' };
  return { status: 'done', outcome: String(r.status || 'done'), stalled: false, note: '' };
}

/**
 * 执行一轮后台任务：加载配置 → 建 agent → 跑回合 → 回写状态文件。
 * @param {string} id 任务 id
 * @param {string} question 任务内容
 * @param {{permission?: any, model?: any, offpeak?: any, permissionOrigin?: any, permissionGrant?: any}} opts
 */
export async function runWorkerTask(id, question, { permission, model, offpeak, permissionOrigin = 'cli', permissionGrant = '' }) {
  const home = ensureHome();
  // v0.4.7（P3 T20）：终态写与「普通补丁」区分——终态写不得复活用户已 kill 的任务
  const finish = (/** @type {any} */ patch, /** @type {any} */ opts = undefined) => patchTask(home, id, patch, opts);
  let mcpFacade = null;
  let cfg = null; // 提到 try 外：catch 分支也要读 cfg.notify
  try {
    cfg = loadConfig();
    if (!cfg) throw new Error('未初始化配置，请先运行 mingdao init');
    const modelName = model || cfg.model || DEFAULT_MODEL;
    const pc = resolveProviderConfig(cfg, modelName);
    if (!pc.apiKey) throw new Error(`模型 ${modelName} 没有可用 API Key`);
    const workingDir = process.cwd();
    // 后台无交互：ask 权限降级为 readonly 并注明（需要写权限请 mingdao run --permission auto）。
    // v0.13.0（M-02 报告1）：auto 也不能无条件信——按来源/当前 config 复核（见 recheckWorkerPermission）；
    // 无令牌 Web 创建 / 旧任务 / config 基线已不是 auto 的 auto 一律降级只读并写明原因。
    // v0.6.7（报告二 P3-4）：配置允许**对象形态** `{ mode: 'ask' }`，纯函数里按 mode 归一（对象形态的 ask
    // 此前会漏判 → 后台任务不退化 readonly，quiet IO 在非 TTY 下走 EOF 逐写拒绝）。
    const permDecision = recheckWorkerPermission({ permission, configPermission: cfg.permission ?? 'ask', permissionOrigin, permissionGrant });
    let perm = permDecision.permission;
    let note = permDecision.note;
    // v0.6.24 §3.89：把权限来源写进账本。此前 worker 路径恒写 null，后台任务/调度会话的
    // `permission` 是 auto 还是 readonly 单看生效值无法区分「任务规格显式定的」与「配置来的」。
    //   · 任务规格/CLI 显式给了 permission → `job`（**不复用 explicit**：那个值表示
    //     "用户在本回合交互里选的"，提交任务时写进规格是另一回事；spawn 时它经
    //     `--permission` 传入，语义仍是任务规格）；
    //   · 否则权限口径来自 `config.json` → `config`；
    //   · 配置里也没有 → 内置缺省 `default`（不冒充 config）。
    // 生效值必须用**降级后**的 perm（ask → readonly 已在上面完成），否则账本会记下实际没生效的 ask。
    const permissionSource = permission ? 'job' : cfg.permission !== undefined && cfg.permission !== null ? 'config' : 'default';
    const agentCfg = { ...cfg, permission: perm, permissionSource };
    // 避峰（评估 A2/Kimi P-1）：高峰时段（北京工作日 9:00–12:00、14:00–18:00）
    // 自动顺延到最近闲时起点（12:00 / 18:00）执行，输入价省 50%
    if (offpeak && isPeakHour(new Date())) {
      const defer = deferToOffpeak(new Date());
      finish({ note: `避峰等待至北京时间 ${defer.toISOString().slice(11, 16)}（闲时起执行，输入价省 50%）` });
      await new Promise((r) => setTimeout(r, defer.getTime() - Date.now() + 2000));
      finish({ note: '' });
    }
    const provider = await createProvider(cfg, modelName);
    const io = createIO({ quiet: true });
    // v0.4.0 契约化：后台任务同样挂载 config.tools 声明式工具（幂等）
    const { mountConfigTools } = await import('../tools/index.js');
    mountConfigTools(cfg);
    // v0.5.0 阶段 A：后台任务同样挂载垂域 Pack（独立进程，必须各自挂载）
    {
      const { mountPacks } = await import('../packs.js');
      const packCtx = await mountPacks(cfg, { cwd: process.cwd() });
      // v0.6.0 C3：worker 是独立进程，必须各自安装出网闸门（否则后台任务成为绕过口）
      const { installEgressGate } = await import('../net-guard.js');
      installEgressGate(cfg.net);
      for (const w2 of packCtx.warnings) console.error(`[MingDao] ⚠ ${w2}`);
    }
    const permissionObj = createPermission(perm, io);
    /** @type {any} */
    let mcpManager = null;
    if (cfg.mcpServers && Object.keys(cfg.mcpServers).length) {
      mcpFacade = {
        toolSchemas: () => (mcpManager ? mcpManager.toolSchemas() : []),
        call: (/** @type {any} */ n, /** @type {any} */ a) => (mcpManager ? mcpManager.call(n, a) : Promise.reject(new Error('MCP 未就绪'))),
        isReadonly: (/** @type {any} */ n) => (mcpManager ? mcpManager.isReadonly(n) : false),
        stop: () => {
          if (mcpManager) mcpManager.stop();
        },
      };
      startMcpServers(cfg.mcpServers, workingDir, cfg).then((m) => (mcpManager = m)).catch(() => {});
    }
    const sessionRef = /** @type {{name: any}} */ ({ name: null });
    let persistedCount = 0;
    const agent = createAgent({
      provider,
      permission: permissionObj,
      io,
      modelName,
      workingDir,
      cfg: agentCfg,
      mcp: mcpFacade || undefined,
      sessionRef,
      onCompact: (/** @type {any} */ msgs) => {
        rewriteSession(session.file, msgs, 'compact');
        persistedCount = msgs.length;
      },
    });
    const session = createSession(home);
    sessionRef.name = path.basename(session.file);
    const messages = [
      { role: 'system', content: buildSystemPrompt({ modelName, workingDir }) },
      { role: 'user', content: question },
    ];
    appendMessages(session.file, messages);
    persistedCount = messages.length;
    const t0 = Date.now();
    const res = await agent.runTurn(messages);
    appendMessages(session.file, messages.slice(persistedCount));
    if (cfg.autoTitle !== false && res.text) {
      try {
        const tModel = titleModel(cfg, modelName);
        const title = await generateTitle(await helperProvider(cfg, tModel, provider), tModel, question);
        if (title) renameSessionFile(fs, path, home, session, title);
      } catch {}
    }
    // P1-3（v0.4.5）：capHit（跑满步数上限后收尾）语义是「未真正完成、可续跑」——此前 worker 不判
    // capHit 直接判 done，后台任务/链式编排把未完成任务当成功（假完成）。
    // v0.6.7（报告二 P2-1 小项）：与 WebUI 同一口径——capHit/truncated **不算成功**。
    // WebUI 的会话任务条目标 'capped'，后台任务状态机（受 schedule 依赖判定约束）沿用 'failed'：
    // 两处一致的是"不能当完成"，差异只是各自词表里的取值。
    // v0.16.0（O-0）：stalled（无进展中止）/ blocked（费用护栏拦截）同样不得判 done——映射见 workerOutcome。
    const outcome = workerOutcome(res);
    const finalStatus = outcome.status;
    if (outcome.note) note = note ? `${note}；${outcome.note}` : outcome.note;
    else if (res.capHit && !note) note = '达到步数上限，任务未完成（可续跑）。';
    recordUsage(res.perf?.usedModel || modelName, res.usage, /** @type {any} */ (res.perf));
    const wrote = finish({
      status: finalStatus,
      outcome: outcome.outcome,
      stalled: outcome.stalled,
      text: (res.text || '').slice(0, 2000),
      usage: res.usage,
      durationMs: Date.now() - t0,
      session: path.basename(session.file),
      note,
    }, { terminal: true });
    // v0.4.7（P3 T20）：用户在收尾前 kill 过 → 锁内终态写保留 killed，此处必须按**真实生效**
    // 的状态决定通知，否则会向用户推送一条「任务完成」——与他刚做的停止动作直接矛盾。
    const effective = wrote?.status || finalStatus;
    // O-0：stalled/blocked 已映射 failed，故 effective 为 failed → notifyTaskDone 输出「✖ 失败」，
    // 不会把无进展中止/费用护栏拦截说成「✓ 完成」。
    if (effective !== 'killed' && cfg.notify !== false && !process.env.MINGDAO_TASK_QUIET_NOTIFY) {
      notifyTaskDone(question, effective === 'killed' ? 'failed' : effective);
    }
    try {
      await maybeAutoSync();
    } catch {}
    process.exitCode = res.truncated ? 1 : 0;
  } catch (/** @type {any} */ err) {
    const wroteErr = finish({ status: 'failed', error: String(err?.message || err) }, { terminal: true });
    if (wroteErr?.status !== 'killed' && cfg?.notify !== false && !process.env.MINGDAO_TASK_QUIET_NOTIFY) notifyTaskDone(question, 'failed');
    process.exitCode = 2;
  } finally {
    if (mcpFacade) mcpFacade.stop();
  }
}
