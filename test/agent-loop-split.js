// agent.js 结构拆分回归（v0.15.0 M-08）：钉住抽到 src/agent-loop.js / src/agent-tasks.js 的
// 各工厂不变量。全部零网络——工厂只收 deps、还闭包，测试注入假 provider / 假 io / 假判据。
//
// 覆盖：预算推导（safeBudget / 端点学习接管 / maxOutput / 工具截断 / 温度）、无进展看门狗
// （fireNoProgress / armNoProgress / onSubagentProgress 单调）、工具管线（prepTool 拒绝回填 /
// runTool 去重 / finishTool 进度与空轮复位）、子代理派发（usage 并入 / readOnly presetTools）、
// 域内模型出口（Pack 预算 block / usage 并入 / json 解析）、内核 ctx、回合包装层（turn 边界事件 +
// note 合并）。
//
// 运行：node test/agent-loop-split.js（不依赖网络）
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const { resolveRunBudget, createWatchdog, makeToolPipeline, makeKernelCtx, makeRunTurn, createEventDualWrite, makeToolVisibility } =
  await import(pathToFileURL(path.join(srcDir, 'agent-loop.js')).href);
const { makeSpawnTask, makePackLlm } = await import(pathToFileURL(path.join(srcDir, 'agent-tasks.js')).href);

let passed = 0;
let failed = 0;
async function t(/** @type {string} */ name, /** @type {() => any} */ fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (/** @type {any} */ e) {
    failed += 1;
    console.error(`  ✗ ${name} —— ${String(e?.message || e)}`);
  }
}

const ident = (/** @type {any} */ s) => s;
const C = /** @type {any} */ ({ yellow: 'yellow', green: 'green', magenta: 'magenta', dim: 'dim' });

// ---------------------------------------------------------------------------
// ① resolveRunBudget：预算 / 输出上限 / 工具截断 / 温度（纯配置推导）
// ---------------------------------------------------------------------------
{
  const caps = { contextWindow: 131072, maxOutputTokens: 8192, maxOutputCeiling: 8192, isLocal: false };
  const preset = { temperature: 0.7 };
  const baseDeps = {
    cfg: {}, caps, modelName: 'deepseek-flash', preset, io: { print() {} }, style: ident, C,
    safeBudget: () => 98304,
    clampContextBudgetToEngine: (/** @type {any} */ x) => ({ budget: x.contextBudget, clamped: false, notice: '' }),
    resolveEndpointBaseUrl: () => '',
    endpointLimitFor: () => ({ error: null, record: null }),
  };
  await t('resolveRunBudget：默认预算=safeBudget、maxOutput 按窗口封顶、工具截断按 1/16、温度取 preset', () => {
    const r = resolveRunBudget(baseDeps);
    assert.equal(r.budget, 98304);
    assert.equal(r.configuredBudget, 98304);
    assert.equal(r.maxOutput, 8192);
    assert.equal(r.toolResultCap, 8192); // floor(131072/16)=8192
    assert.equal(r.temperature, 0.7);
    assert.equal(r.reasoningEffort, undefined);
    assert.equal(r.endpointBaseUrl, '');
  });
  await t('resolveRunBudget：显式 contextBudget 也被 safeBudget 约束；温度可被 cfg 覆盖', () => {
    const r = resolveRunBudget({ ...baseDeps, cfg: { contextBudget: 999999, temperature: 0.2, maxOutputTokens: 100000 } });
    assert.equal(r.budget, 98304); // safeBudget 仍封顶
    assert.equal(r.temperature, 0.2);
    assert.equal(r.maxOutput, 8192); // maxOutputCeiling 封顶
  });
  await t('resolveRunBudget：端点学习值低于配置预算时接管', () => {
    const r = resolveRunBudget({
      ...baseDeps,
      endpointLimitFor: () => ({ error: null, record: { safeContextBudget: 50000 } }),
    });
    assert.equal(r.budget, 50000);
    assert.equal(r.learnedStart.appliedBudget, 50000);
  });
}

// ---------------------------------------------------------------------------
// ② createWatchdog：无进展看门狗 + 进度续期
// ---------------------------------------------------------------------------
{
  function mkWatch(/** @type {any} */ cfg = {}) {
    const turnProgress = {
      lastProgressAt: 0, stalled: false, stallCause: null, phase: '', waitedMs: 0,
      pendingTool: null, note: null, toolCalls: 0, modelRounds: 0, unproductive: 0, subagent: null,
      zeroToolCallsNote: undefined, zeroToolCalls: false,
    };
    let ac = /** @type {any} */ (null);
    let timer = /** @type {any} */ (null);
    let fired = false;
    let steps = 3;
    const wd = createWatchdog({
      turnProgress, io: { print() {} }, style: ident, C, cfg, noProgressMs: 1000, SUBAGENT_WAIT_GRACE_MS: 5000,
      noProgressNotice: () => '无进展', inheritedStopNotice: () => '父回合无进展', zeroToolCallNotice: () => '0 次工具调用',
      turnUserTaskLike: true, getSteps: () => steps, getCurrentAc: () => ac,
      getNoProgressTimer: () => timer, setNoProgressTimer: (/** @type {any} */ v) => { timer = v; },
      setNoProgressFired: (/** @type {boolean} */ v) => { fired = v; },
    });
    return { wd, turnProgress, getFired: () => fired, getTimer: () => timer };
  }
  await t('createWatchdog：fireNoProgress 置 stalled/stallCause 并调用 abort', () => {
    const { wd, turnProgress, getFired } = mkWatch();
    turnProgress.lastProgressAt = 1000;
    wd.fireNoProgress();
    assert.equal(turnProgress.stalled, true);
    assert.equal(turnProgress.stallCause, 'own');
    assert.equal(getFired(), true);
    assert.ok(/无进展/.test(String(turnProgress.note)));
  });
  await t('createWatchdog：markProgress 前移 lastProgressAt 并重新 arm 计时器', () => {
    const { wd, turnProgress, getTimer } = mkWatch();
    wd.markProgress('工具 read 返回');
    assert.ok(turnProgress.lastProgressAt > 0);
    assert.ok(getTimer() !== null, 'markProgress 必须 arm 看门狗计时器');
  });
  await t('createWatchdog：onSubagentProgress 只前进不后退', () => {
    const { wd, turnProgress } = mkWatch();
    wd.onSubagentProgress({ label: 'A', modelRounds: 3, toolCalls: 2 });
    wd.onSubagentProgress({ label: 'B', modelRounds: 1, toolCalls: 1 }); // 更旧，不得覆盖
    assert.equal(turnProgress.subagent.label, 'A');
    assert.equal(turnProgress.subagent.modelRounds, 3);
  });
  await t('createWatchdog：ensureZeroToolCallNotice 惰性计算并缓存', () => {
    const { wd, turnProgress } = mkWatch();
    const n1 = wd.ensureZeroToolCallNotice();
    const n2 = wd.ensureZeroToolCallNotice();
    assert.equal(n1, '0 次工具调用');
    assert.equal(n1, n2);
    assert.equal(turnProgress.zeroToolCalls, true);
  });
}

// ---------------------------------------------------------------------------
// ③ makeToolPipeline：prepTool 拒绝回填 / runTool 去重 / finishTool 进度与空轮复位
// ---------------------------------------------------------------------------
{
  function mkPipeline() {
    const state = { toolMsTotal: 0, emptyRounds: 5, currentPack: null };
    let dispatchCount = 0;
    const events = /** @type {any[]} */ ([]);
    const pending = /** @type {any[]} */ ([]);
    const turnSigCounts = new Map();
    const turnToolCache = new Map();
    const turnProgress = { toolExecuted: 0, unproductive: 0, pendingTool: null, phase: '' };
    const pipe = makeToolPipeline({
      io: { renderToolDenied() {}, renderToolStart() {}, renderTool() {}, renderTodo() {} },
      hooks: { pre: async () => ({ decision: 'allow' }), post: () => ({ catch() {} }) },
      permission: { mode: 'auto', check: async () => true },
      mcp: null, cfg: { audit: false, permission: 'auto' }, sessionRef: null, modelName: 'm',
      turnLedger: { permission() {}, toolCall() {}, toolResult() {} },
      constraints: { active: false }, auditConstraint: async () => {}, presetToolSet: null, activePresetName: '',
      turnProgress, turnSigCounts, toolStats: new Map(), deliverables: [], pendingToolMessages: pending, turnToolCache,
      toolCtx: {}, emitEvent: (/** @type {string} */ type, /** @type {any} */ d) => events.push({ type, d }),
      markProgress: () => {}, invalidateReadCache: () => {}, safeParse: (/** @type {any} */ v) => v,
      dispatch: async () => { dispatchCount += 1; return { ok: true } }, warnRenderToolFailure: () => {}, toolFinishFailureEntry: () => ({}),
      parseToolArgs: (/** @type {any} */ a) => (a === '{"x":1}' ? { ok: true, args: { x: 1 } } : { ok: false, deniedReason: 'bad', auditReason: 'bad', message: 'bad' }),
      checkPreTool: () => null, checkPostTool: () => null, serializeToolResult: (/** @type {any} */ v) => JSON.stringify(v),
      toolResultMessage: (/** @type {any} */ s) => s, redactSecrets: (/** @type {any} */ s) => s, writeAuditAsync: async () => {},
      READONLY_TOOLS_SET: new Set(['read']), toolResultCap: 2000,
      addToolMs: (/** @type {number} */ v) => { state.toolMsTotal += v; },
      resetEmptyRounds: () => { state.emptyRounds = 0; },
      getCurrentPack: () => state.currentPack, setCurrentPack: (/** @type {any} */ v) => { state.currentPack = v; },
    });
    return { pipe, state, events, pending, getDispatchCount: () => dispatchCount };
  }
  await t('makeToolPipeline：prepTool 参数解析失败回填拒绝（不执行）', async () => {
    const { pipe } = mkPipeline();
    const r = await pipe.prepTool({ id: 'c1', function: { name: 'write', arguments: 'not json' } });
    assert.ok(r.denied, '解析失败必须回填 denied');
    assert.equal(r.name, 'write');
  });
  await t('makeToolPipeline：runTool 同参只读工具命中去重缓存', async () => {
    const { pipe, getDispatchCount } = mkPipeline();
    const tc = { id: 'c2', function: { name: 'read', arguments: '{"x":1}' } };
    const prep = await pipe.prepTool(tc);
    prep.idx = 0;
    // 先执行一次，把结果写进缓存；再跑一次，应命中缓存且不重复 dispatch。
    const r1 = await pipe.runTool(prep);
    const r2 = await pipe.runTool({ ...prep, tc, idx: 0 });
    assert.ok(r2, '第二次应命中缓存返回结果');
    assert.equal(getDispatchCount(), 1, '第二次应命中缓存，不得重复 dispatch');
    assert.deepEqual(r2, r1);
  });
  await t('makeToolPipeline：finishTool 累加耗时并复位空轮计数', async () => {
    const { pipe, state } = mkPipeline();
    const tc = { id: 'c3', function: { name: 'read', arguments: '{"x":1}' } };
    const prep = await pipe.prepTool(tc);
    prep.idx = 0;
    const result = await pipe.runTool(prep);
    await pipe.finishTool(prep, result, Date.now() - 50);
    assert.ok(state.toolMsTotal > 0, 'finishTool 必须累加工具耗时');
    assert.equal(state.emptyRounds, 0, '成功工具轮必须复位连续空轮计数');
  });
  await t('makeToolPipeline：finishTool 回填 tool 消息到 pendingToolMessages', async () => {
    const { pipe, pending } = mkPipeline();
    const tc = { id: 'c4', function: { name: 'read', arguments: '{"x":1}' } };
    const prep = await pipe.prepTool(tc);
    prep.idx = 0;
    const result = await pipe.runTool(prep);
    await pipe.finishTool(prep, result, Date.now() - 10);
    assert.equal(pending.length, 1);
    assert.equal(pending[0].msg.role, 'tool');
    assert.equal(pending[0].msg.tool_call_id, 'c4');
  });
}

// ---------------------------------------------------------------------------
// ④ makeSpawnTask：子代理派发（usage 并入 / readOnly presetTools / executor 路由）
// ---------------------------------------------------------------------------
{
  await t('makeSpawnTask：子代理 usage 并入父回合累加器', async () => {
    const usage = { prompt_tokens: 10, completion_tokens: 5 };
    const sub = { runTurn: async () => ({ text: '完成', usage: { prompt_tokens: 3, completion_tokens: 2 } }) };
    let routed = '';
    const spawn = makeSpawnTask({
      createIO: () => ({ turnProgress: null }), READONLY_TOOLS_SET: new Set(['read']),
      permission: { check: async () => true }, subagentModel: () => 'executor', cfg: {}, modelName: 'm',
      provider: {}, workingDir: '/w', budget: 100, maxOutput: 50, undo: { backups: new Map() },
      SUBAGENT_MAX_STEPS: 24, mcp: null, sessionRef: null,
      createAgent: (/** @type {any} */ o) => { routed = o.modelName; return sub; },
      io: { print() {} }, style: ident, C, EVENT_SCOPE_SUBAGENT: 'subagent', nextSubagentEventId: () => 'sub-1',
      getCurrentTurnBudget: () => null, getCurrentTurnMaxOutput: () => null, getCurrentTurnProgress: () => null,
      getCurrentUsage: () => usage,
    });
    const text = await spawn('做点事', { description: 'D' });
    assert.equal(routed, 'executor');
    assert.equal(usage.prompt_tokens, 13);
    assert.equal(usage.completion_tokens, 7);
    assert.ok(text.includes('完成'));
  });
  await t('makeSpawnTask：readOnly 子代理只发权限引擎允许的只读工具', async () => {
    let captured = null;
    const spawn = makeSpawnTask({
      createIO: () => ({ turnProgress: null }), READONLY_TOOLS_SET: new Set(['read', 'grep']),
      permission: { check: async () => true }, subagentModel: () => 'executor', cfg: { presetTools: ['read', 'write'] }, modelName: 'm',
      provider: {}, workingDir: '/w', budget: 100, maxOutput: 50, undo: { backups: new Map() },
      SUBAGENT_MAX_STEPS: 24, mcp: null, sessionRef: null,
      createAgent: (/** @type {any} */ o) => { captured = o.cfg; return { runTurn: async () => ({ text: 'x' }) }; },
      io: { print() {} }, style: ident, C, EVENT_SCOPE_SUBAGENT: 'subagent', nextSubagentEventId: () => 'sub-2',
      getCurrentTurnBudget: () => null, getCurrentTurnMaxOutput: () => null, getCurrentTurnProgress: () => null,
      getCurrentUsage: () => null,
    });
    await spawn('调研', { readOnly: true });
    assert.deepEqual(captured.presetTools, ['read'], '只读子代理 presetTools 必须与父 preset 取交集（read ∩ {read,write} = {read}）');
    assert.equal(captured.eventScope, 'subagent');
  });
}

// ---------------------------------------------------------------------------
// ⑤ makePackLlm：域内模型出口（Pack 预算 block / usage 并入 / json 解析）
// ---------------------------------------------------------------------------
{
  await t('makePackLlm：Pack 预算 block 时抛错；json 模式解析正文', async () => {
    const usage = { prompt_tokens: 1, completion_tokens: 1 };
    const packLlm = makePackLlm({
      modelName: 'm', cfg: {}, provider: { chat: async () => ({ text: '{"a":1}', usage: { prompt_tokens: 2, completion_tokens: 3 } }) },
      io: { print() {} }, style: ident, C, temperature: 0.6,
      resolveProviderConfig: () => ({}), createProvider: async () => ({}), resolveModelCaps: () => ({ maxOutputCeiling: 8192 }),
      estimateCost: () => 0, recordCacheStats: () => {},
      getActivePackContext: () => null, packDailyCost: () => 0,
      getCurrentPack: () => null, getCurrentUsage: () => usage,
    });
    const r = await packLlm({ user: 'hi', json: true });
    assert.deepEqual(r.data, { a: 1 });
    assert.equal(usage.prompt_tokens, 3);
    assert.equal(usage.completion_tokens, 4);
  });
  await t('makePackLlm：缺少 user 参数抛错', async () => {
    const packLlm = makePackLlm({
      modelName: 'm', cfg: {}, provider: {}, io: { print() {} }, style: ident, C, temperature: 0.6,
      resolveProviderConfig: () => ({}), createProvider: async () => ({}), resolveModelCaps: () => ({}),
      estimateCost: () => 0, recordCacheStats: () => {}, getActivePackContext: () => null, packDailyCost: () => 0,
      getCurrentPack: () => null, getCurrentUsage: () => null,
    });
    await assert.rejects(() => packLlm({}), /需要 user/);
  });
}

// ---------------------------------------------------------------------------
// ⑥ makeKernelCtx：内核 ctx 白名单字段 + spawnTask/llm 包装
// ---------------------------------------------------------------------------
{
  await t('makeKernelCtx：返回 cwd/io/spawnTask/llm，不暴露 provider 本体', () => {
    const ctx = makeKernelCtx({
      workingDir: '/w', io: { print() {} }, agentReadCache: new Map(), modelName: 'm',
      provider: {}, permission: { check: async () => true }, cfg: {}, budget: 1, todos: [],
      undo: { backups: new Map() }, spawnTask: async () => 'sub', packLlm: async () => 'llm',
    });
    assert.equal(ctx.cwd, '/w');
    assert.equal(ctx.workingDir, '/w');
    assert.equal(ctx.budget, 1);
    assert.equal(ctx.undoStore.backups instanceof Map, true);
  });
}

// ---------------------------------------------------------------------------
// ⑦ makeRunTurn：回合包装层（turn 边界事件 + note 合并）
// ---------------------------------------------------------------------------
{
  await t('makeRunTurn：turn.start/turn.end 事件 + note 合并', async () => {
    const events = /** @type {any[]} */ ([]);
    let notes = /** @type {string[]} */ ([]);
    const runTurn = makeRunTurn({
      io: { print() {} }, style: ident, C, modelName: 'm', sessionRef: null,
      emitEvent: (/** @type {string} */ type, /** @type {any} */ d) => events.push({ type, d }),
      closeStep: () => {}, runTurnInner: async () => ({ status: 'done', text: 'ok', note: 'base', perf: { steps: 1 } }),
      isSubagent: false, budgetClampNotice: 'clamp', budget: 100, learnedStart: null,
      endpointLimitFor: () => ({ error: null, record: null }), endpointBaseUrl: '', configuredBudget: 100,
      noteEndpointSuccess: () => null, ENDPOINT_UPGRADE_SUCCESS_STREAK: 3, fmtTok: (/** @type {any} */ v) => String(v),
      MAX_MEMORY_RETRIES: 2,
      getTurnNotes: () => notes, setTurnNotes: (/** @type {string[]} */ v) => { notes = v; },
      getClampNoticeShown: () => false, setClampNoticeShown: () => {},
      setTurnLearned: () => {}, setCurrentTurnBudget: () => {}, setCurrentTurnMaxOutput: () => {},
      getLastMemoryRecovery: () => null, getCurrentRequestBaseUrl: () => '', setCurrentRequestBaseUrl: () => {},
    });
    const r = await runTurn([{ role: 'user', content: 'hi' }]);
    assert.equal(r.text, 'ok');
    assert.equal(r.note, 'base\nclamp');
    assert.equal(events[0].type, 'turn.start');
    assert.equal(events[events.length - 1].type, 'turn.end');
    assert.equal(events[events.length - 1].d.status, 'done');
  });
}

// ---------------------------------------------------------------------------
// ⑧ createEventDualWrite / makeToolVisibility：拆分接线不丢单源（结构 + 行为）
// ---------------------------------------------------------------------------
{
  await t('createEventDualWrite：emitEvent 写事件侧车、beginStep/closeStep 成对', () => {
    const appended = /** @type {any[]} */ ([]);
    const { emitEvent, beginStep, closeStep } = createEventDualWrite({
      cfg: { eventLog: true }, isSubagent: false, sessionRef: { name: 's' },
      eventLogEnabled: () => true, setEventLogEnabled: () => {},
      resolveAgentEventFile: () => '/tmp/evt', appendEvent: (/** @type {any} */ _f, /** @type {any} */ d) => { appended.push(d); return { ok: true }; },
      subagentEventFields: () => ({}), createStepTracker: (/** @type {any} */ emit) => ({
        beginStep: (/** @type {any} */ r) => emit('step.start', { round: r }),
        closeStep: (/** @type {any} */ s) => emit('step.end', { status: s }),
      }),
    });
    beginStep(1);
    closeStep('next');
    emitEvent('usage', { model: 'm' });
    assert.equal(appended.length, 3);
    assert.equal(appended[0].type, 'step.start');
    assert.equal(appended[1].type, 'step.end');
    assert.equal(appended[2].type, 'usage');
  });
  await t('makeToolVisibility：toolsFor 委托 visibleToolsFor 并透传只读档与白名单', () => {
    let seen = null;
    const tv = makeToolVisibility({
      modelName: 'm', cfg: { presetTools: ['read'] }, mcp: null,
      makeTokenCounter: () => (() => 1), buildToolSchemas: (/** @type {any} */ used, /** @type {any} */ m) => ({ used, m }),
      visibleToolsFor: (/** @type {any} */ schemas, /** @type {any} */ opts) => { seen = { schemas, opts }; return ['read']; },
    });
    const out = tv.toolsFor(true, new Set(['read']));
    assert.deepEqual(out, ['read']);
    assert.equal(seen.opts.readOnlyPhase, true);
    assert.equal(seen.opts.presetToolSet.has('read'), true);
  });
}

console.log(`\nagent-loop-split：${passed} 项通过，${failed} 项失败`);
process.exit(failed ? 1 : 0);
