// Agent 核心循环（v0.15.0 M-08 结构拆分）：把 runTurnInner 里三个大型闭包单元抽成模块级工厂
// —— 无进展看门狗 / 工具管线（prepTool+runTool+finishTool）/ 发送前 prefill 预告。
// 全部注入依赖（不 import electron/网络），方便 node 直接 import 单测。
//
// 行为与拆分前逐字一致：共享的可变原始槽位（toolMsTotal / emptyRounds / currentPack /
// noProgressTimer / noProgressFired / currentAc / steps）由 createAgent/runTurnInner 以 getter/setter
// 或闭包形式注入，其余对象引用（turnProgress / turnSigCounts / pendingToolMessages 等）直接传入。

/**
 * 回合级无进展看门狗 + 进度续期（原 runTurnInner 内联实现，v0.15.0 M-08 抽出）。
 *
 * @param {any} deps
 * @returns {{
 *   inheritedDeadlineAt: () => number|null,
 *   fireNoProgress: () => void,
 *   armNoProgress: () => void,
 *   ensureZeroToolCallNotice: () => string|null,
 *   markProgress: (why: string) => void,
 *   onSubagentProgress: (info: any) => void,
 * }}
 */
export function createWatchdog(deps) {
  const {
    turnProgress,
    io,
    style,
    C,
    cfg,
    noProgressMs,
    SUBAGENT_WAIT_GRACE_MS,
    noProgressNotice,
    inheritedStopNotice,
    zeroToolCallNotice,
    turnUserTaskLike,
    getSteps,
    getCurrentAc,
    getNoProgressTimer,
    setNoProgressTimer,
    setNoProgressFired,
  } = deps;

  /**
   * 继承来的"整棵树一起收口"截止时刻——**每次都重新取**，不是 spawn 那一刻的快照。
   *
   * 真机 bug（02:42–03:13，`status=stalled`）：快照版把子代理的等待压到"父回合剩余时间"，
   * 子代理刚有进展（会话记录里写着「模型请求 15 轮、工具调用 18 次」）就被掐掉，
   * 且文案按子代理自己的最后进展算时长 → 谎报"连续 1 分钟没有任何工具调用"。
   * 现在父回合的 lastProgressAt 会被子代理的进展续期（见 markProgress / onSubagentProgress），
   * 于是这个截止时刻**只前移不倒退**：真在干活就不收口，真停了才一起收口。
   */
  const inheritedDeadlineAt = () => {
    const snap = Number(cfg.turnProgressDeadlineAt) > 0 ? Number(cfg.turnProgressDeadlineAt) : 0;
    const pp = /** @type {any} */ (cfg.parentProgress);
    const live = pp && Number(pp.noProgressMs) > 0 && Number(pp.lastProgressAt) > 0 ? Number(pp.lastProgressAt) + Number(pp.noProgressMs) : 0;
    const d = Math.max(snap, live);
    return d > 0 ? d : null;
  };
  /**
   * 看门狗到点。`cause` 必须如实区分（问题 3/4）：
   *   · 'own'       —— 本回合自己连续 N 没有真实进展；
   *   · 'inherited' —— 父回合已判定整轮无进展，子代理随整棵树收口（**不是**子代理卡住）。
   */
  let noProgressCause = /** @type {'own'|'inherited'} */ ('own');
  const fireNoProgress = () => {
    const cause = noProgressCause;
    setNoProgressFired(true);
    const waited = Date.now() - turnProgress.lastProgressAt;
    turnProgress.stalled = true;
    turnProgress.stallCause = cause;
    turnProgress.phase = cause === 'inherited' ? '已中止（父回合无进展）' : '已中止（无进展）';
    turnProgress.waitedMs = waited;
    const pt = turnProgress.pendingTool;
    turnProgress.note =
      cause === 'inherited'
        ? inheritedStopNotice({ waitedMs: waited, toolCalls: turnProgress.toolCalls, modelRounds: turnProgress.modelRounds })
        : noProgressNotice({
            waitedMs: waited,
            toolCalls: turnProgress.toolCalls,
            modelRounds: turnProgress.modelRounds,
            unproductive: turnProgress.unproductive,
            // 问题 4：必须说清"在等哪个工具、等了多久"，否则用户无从判断该调什么
            pendingTool: pt ? { name: String(pt.name || ''), ms: Date.now() - Number(pt.startedAt || Date.now()) } : null,
            subagent: turnProgress.subagent,
          });
    try { io.print(style(turnProgress.note, C.yellow)); } catch {}
    try { getCurrentAc()?.abort(new Error(`无进展 ${Math.max(1, Math.round(waited / 60000))} 分钟，已中止`)); } catch {}
  };
  const armNoProgress = () => {
    const prev = getNoProgressTimer();
    if (prev) clearTimeout(prev);
    const ownDeadline = turnProgress.lastProgressAt + noProgressMs;
    const inh = inheritedDeadlineAt();
    // 正等子代理时给一点点宽限，保证**子代理自己的看门狗先响**并把原因回传父回合（见常量注释）。
    const grace = turnProgress.subagent && turnProgress.pendingTool ? SUBAGENT_WAIT_GRACE_MS : 0;
    // 继承的截止时刻只**提前**（"一整棵树一起收口"）；自己的判据之外只多那点宽限。
    const useInherited = inh != null && inh < ownDeadline;
    const target = useInherited ? inh : ownDeadline + grace;
    const left = Math.max(1000, target - Date.now());
    noProgressCause = useInherited ? 'inherited' : 'own';
    const timer = setTimeout(fireNoProgress, left);
    setNoProgressTimer(timer);
    try { timer.unref?.(); } catch {} // 不因为这个计时器拖住进程退出
  };
  /** 收尾提示：惰性计算一次并缓存（perf() 与 finally 都取它，界面只打印一次）。 */
  const ensureZeroToolCallNotice = () => {
    if (turnProgress.zeroToolCallsNote === undefined || turnProgress.zeroToolCallsNote === null) {
      const n = zeroToolCallNotice({ modelRounds: turnProgress.modelRounds, steps: getSteps(), taskLike: turnUserTaskLike });
      turnProgress.zeroToolCallsNote = n || null;
      if (n) turnProgress.zeroToolCalls = true;
    }
    return turnProgress.zeroToolCallsNote;
  };
  /** 有真实进展才续期：工具结果返回 / 模型正文或推理增量。 */
  let lastSubNotifyAt = 0;
  const markProgress = (/** @type {string} */ why) => {
    const now = Date.now();
    turnProgress.lastProgressAt = now;
    turnProgress.progressReason = why;
    armNoProgress();
    // v0.6.13（问题 3 的核心修法）：**子代理的进展必须算父回合的进展**。
    // 真机现场：父回合第 12 轮派出两个只读子代理，子代理在 10 分钟里跑了 15 轮 / 18 次工具调用
    // （会话记录原文），父回合却只看得到"正在等待工具 task（已 620s）"→ 看门狗判"整轮无进展"
    // 把父子一起掐了。父回合此刻并不能从工具结果里拿到任何中间信号，所以进展必须由子代理
    // **主动回传**（onSubagentProgress）——父回合据此续期，并把快照挂到 turnProgress.subagent，
    // 让界面/日志能写出"在等哪个子任务、它跑到第几轮"。
    // 节流 1s：增量帧可能成百上千，父回合的续期只需"还在动"这个事实。
    // 例外：**工具结果**是低频且高价值的进展信号（"子代理跑到第几步"就靠它），一律照原样回传。
    const isToolStep = /^工具 /.test(why);
    if (typeof cfg?.onSubagentProgress === 'function' && (isToolStep || now - lastSubNotifyAt >= 1000)) {
      lastSubNotifyAt = now;
      try {
        cfg.onSubagentProgress({
          label: String(cfg?.subagentLabel || ''),
          modelRounds: turnProgress.modelRounds,
          toolCalls: turnProgress.toolCalls,
          reason: why,
        });
      } catch {}
    }
  };
  /** 子代理进展 → 本回合续期 + 记录快照（供 UI/日志"在等哪个子任务、它到哪一步了"）。 */
  const onSubagentProgress = (/** @type {any} */ info) => {
    const label = String(info?.label || '');
    const rounds = Number(info?.modelRounds) || 0;
    const calls = Number(info?.toolCalls) || 0;
    // 只前进不后退：并行子代理里"后到的旧快照"不得把更靠前的进展覆盖回去
    const prev = turnProgress.subagent;
    if (!prev || rounds + calls >= (Number(prev.modelRounds) || 0) + (Number(prev.toolCalls) || 0)) {
      turnProgress.subagent = { label, modelRounds: rounds, toolCalls: calls, at: Date.now(), reason: String(info?.reason || '') };
    } else if (prev) {
      prev.at = Date.now();
    }
    markProgress(`子代理进展${label ? `（${label}）` : ''}`);
  };

  return { inheritedDeadlineAt, fireNoProgress, armNoProgress, ensureZeroToolCallNotice, markProgress, onSubagentProgress };
}

/**
 * 工具管线（原 runTurnInner 内联实现，v0.15.0 M-08 抽出）：prepTool / runTool / finishTool +
 * 拒绝项的 start/end 事件与回填、收尾抛错兜底回填。
 *
 * 只把三个可变原始槽位（toolMsTotal 累加、emptyRounds 复位、currentPack 读写）换成注入的
 * getter/setter，其余对象引用（turnProgress/turnSigCounts/pendingToolMessages/turnToolCache 等）
 * 直接传入；函数体与拆分前同源。
 *
 * @param {any} deps
 * @returns {{
 *   prepTool: (tc: any) => Promise<any>,
 *   runTool: (prep: any) => Promise<any>,
 *   finishTool: (prep: any, result: any, t0: any) => Promise<void>,
 *   emitDeniedToolEvents: (prep: any) => void,
 *   finishDenied: (prep: any) => void,
 *   finishToolFailed: (prep: any, err: any) => void,
 * }}
 */
export function makeToolPipeline(deps) {
  const {
    io,
    hooks,
    permission,
    mcp,
    cfg,
    sessionRef,
    modelName,
    turnLedger,
    constraints,
    auditConstraint,
    presetToolSet,
    activePresetName,
    turnProgress,
    turnSigCounts,
    toolStats,
    deliverables,
    pendingToolMessages,
    turnToolCache,
    toolCtx,
    emitEvent,
    markProgress,
    invalidateReadCache,
    safeParse,
    dispatch,
    warnRenderToolFailure,
    toolFinishFailureEntry,
    parseToolArgs,
    checkPreTool,
    checkPostTool,
    serializeToolResult,
    toolResultMessage,
    redactSecrets,
    writeAuditAsync,
    READONLY_TOOLS_SET,
    toolResultCap,
    addToolMs,
    resetEmptyRounds,
    getCurrentPack,
    setCurrentPack,
  } = deps;

  // 预检：解析参数 → PreToolUse 钩子 → 权限检查；拒绝/失败只回填不执行。
  // v0.6.29（H-02）：拒绝项不再就地 push（那会与成功项的执行顺序错位），而是返回
  // `{denied}`，由批次循环按 `tool_calls` 原序排入回填队列。
  // task 工具标记 readOnly 时也可并行（评估 A4：只读子代理 Promise.all）
  async function prepTool(/** @type {any} */ tc) {
    const name = tc.function?.name || '';
    // 审计（P3-5）：参数与拒绝原因都记录（配置 audit:false 可关）
    const auditOn = cfg.audit !== false;
    const auditArgs = () => redactSecrets(JSON.stringify(args ?? {})).slice(0, 2000);
    // v0.7.0 §1.4：工具执行路径上的审计（每次工具调用一条）改异步写，锁等待让出事件循环。
    const auditEntry = async (extra = {}) =>
      writeAuditAsync({
        at: Date.now(),
        session: sessionRef?.name ?? null,
        model: modelName,
        tool: name,
        args: auditArgs(),
        ...extra,
      });
    let args = /** @type {any} */ (null);
    // 参数解析/容错/归一化单源在 tools-flow.js 的 parseToolArgs()（v0.6.17，P1-1 第四刀）：
    // 本函数只返回判据，下面三条副作用（渲染拒绝 / 审计 / 回填分块指引）仍按原顺序执行。
    const parsedArgs = parseToolArgs(tc.function?.arguments);
    if (!parsedArgs.ok) {
      // 参数 JSON 解析失败：回填错误给模型，不拿空参数去执行工具
      io.renderToolDenied(name, {}, parsedArgs.deniedReason);
      if (auditOn) await auditEntry({ denied: true, reason: parsedArgs.auditReason });
      // 审计（长生成截断循环）：给出明确分块指引，避免模型反复用单个超大 write 撞输出上限
      return { tc, name, denied: parsedArgs.message };
    }
    args = parsedArgs.args;

    // PreToolUse 钩子
    const hook = await hooks.pre(name, args);
    if (hook.decision === 'block') {
      io.renderToolDenied(name, args, '被钩子阻止');
      if (auditOn) await auditEntry({ denied: true, reason: `PreToolUse 钩子阻止：${String(hook.reason || '').slice(0, 200)}` });
      return { tc, name, denied: `工具被 PreToolUse 钩子阻止：${hook.reason}` };
    }

    const isMcp = name.startsWith('mcp__');
    // v0.4.0 Agent Preset：白名单强制（模型可能调用白名单外工具——schema 已不发，此处兜底硬拦）
    if (presetToolSet && !presetToolSet.has(isMcp ? name.slice(5) : name)) {
      io.renderToolDenied(name, args, `不在预设工具白名单内（${activePresetName || 'preset'}）`);
      if (auditOn) await auditEntry({ denied: true, reason: '预设工具白名单拦截' });
      return { tc, name, denied: `工具 ${name} 不在当前预设的工具白名单内，已拒绝执行。` };
    }
    let allowed = false;
    if (isMcp && mcp?.isReadonly(name)) {
      allowed = true; // MCP 工具的只读标注自动放行
    } else if (name === 'task' && args.readOnly === true) {
      allowed = true; // P2-2（v0.4.5）：只读子代理自动放行——它本身只读（readOnly 子代理只能读），
      // 与 release note「可派 readOnly 子代理」意图一致；非 readOnly 的 task 仍走权限询问
    } else {
      try {
        allowed = await permission.check(name, args);
      } catch {
        allowed = false; // 交互通道异常（如 stdin EOF）时按拒绝处理，不中断整个回合
      }
    }
    if (!allowed) {
      io.renderToolDenied(name, args, '未授权');
      if (auditOn) await auditEntry({ denied: true, reason: '未授权' });
      // v0.6.0 C1：权限拒绝是「为什么没执行」的头号答案，必须入账
      turnLedger.permission({ name, mode: permission?.mode ?? cfg.permission ?? null, decision: 'deny', source: 'permission.check' });
      turnLedger.toolCall({ callId: tc.id, name, rawArgs: args, args, permission: { decision: 'deny' } });
      turnLedger.toolResult({ callId: tc.id, name, ok: false, blocked: true, ms: 0, error: '权限拒绝' });
      return { tc, name, denied: '用户拒绝了该工具的执行权限。' };
    }
    // v0.5.0 A3 ①：领域约束（PreToolUse）——权限放行之后、执行之前强制。
    // 与权限引擎的分工：权限回答「用户是否允许」，约束回答「领域是否允许」；两者都通过才执行。
    const cv = checkPreTool(constraints, name, args);
    // v0.6.3（P1-2）：confirm 类约束——权限放行之后**仍要人工确认**。
    // 它存在的意义正是「权限档位是 auto 时也要问一次」；拿不到确认通道（非交互：
    // -p / 调度 / 子 Agent）或用户答否，一律按阻断处理，与权限引擎在同一情形下的
    // 「按拒绝处理」保持同一口径（fail-closed，见下方 permission.check 的 catch）。
    let confirmFailure = /** @type {string|null} */ (null);
    if (cv?.needsConfirm) {
      let granted = false;
      try {
        granted = await io.confirm(`【领域约束】${cv.reason}。是否继续执行？(y/N)`);
      } catch {
        granted = false;
      }
      if (granted) {
        if (auditOn) await auditEntry({ confirmRequired: true, granted: true, reason: cv.reason });
        turnLedger.permission({ name, mode: permission?.mode ?? cfg.permission ?? null, decision: 'confirm-granted', source: 'constraint.confirm', rule: cv.event?.id ?? null });
      } else {
        confirmFailure = `领域约束「${cv.event?.id ?? ''}」要求人工确认，未获确认（拒绝或当前环境无法交互）——已按 fail-closed 阻止执行`;
      }
    }
    // v0.6.0 C1：工具调用事件——参数留「脱敏明细 + 原文指纹」两份，指纹用于比对/防篡改；
    // 权限与约束**两者都记**：受监管场景要能回答「权限放行了，但领域红线拦住了」这类问题。
    turnLedger.toolCall({
      callId: tc.id,
      name,
      pack: /^pack__([a-z0-9-]+)__/.exec(String(name || ''))?.[1] ?? null,
      rawArgs: args,
      args,
      permission: { decision: 'allow', source: 'permission.check' },
      constraint: cv?.blocked || confirmFailure ? { blocked: true, id: cv?.event?.id ?? null, kind: cv?.event?.kind ?? null } : null,
    });
    if (cv?.blocked || confirmFailure) {
      const reason = confirmFailure ?? cv?.reason ?? '领域约束拦截';
      io.renderToolDenied(name, args, reason);
      if (auditOn) await auditEntry({ denied: true, reason });
      if (cv?.event) await auditConstraint(cv.event);
      // 被约束拦下的调用不会有 tool.result，这里补一条终态，避免账本出现「只有调用没有结果」的悬空步
      turnLedger.toolResult({ callId: tc.id, name, ok: false, blocked: true, ms: 0, error: '领域约束拦截' });
      return { tc, name, denied: `【领域约束】${reason}` };
    }
    return { tc, name, args, isMcp };
  }

  // 执行单个工具（渲染「执行中」→ dispatch → 捕获异常转错误结果）
  // 审计 Hermes C4：同回合相同参数的只读工具（read/ls/glob/grep/skill）合并执行一次，
  // 后续相同调用直接复用结果（仍逐个回填 tool 消息以保持 tool_call_id 配对）
  async function runTool(/** @type {any} */ prep) {
    // 渲染 / 去重键 / 进度登记全部移入 try：任何一步抛错都落成错误结果，绝不把整批拖进 Promise 拒绝
    // （审计报告1 S-1/S-2/H-2：渲染在 try 外抛错即 Promise 拒绝，Promise.all 下其余并行工具结果被丢弃）。
    const prevPending = turnProgress.pendingTool;
    const prevPack = getCurrentPack();
    try {
      io.renderToolStart?.(prep.name, prep.args);
      // v0.7.0 §1.1：工具边界事件（只记 id/名字/是否命中缓存，不记参数正文）
      emitEvent('tool.start', { callId: prep.tc?.id ?? null, name: String(prep.name || ''), cached: Boolean(prep.cached) });
      // v0.6.13（A）：登记"正在等待哪个工具"——`task` 子代理/长命令动辄几十分钟，
      // 界面与日志必须能显示"在等谁、等了多久"，否则与卡死无法区分。
      turnProgress.pendingTool = { name: String(prep.name || ''), startedAt: Date.now() };
      turnProgress.phase = `执行工具 ${prep.name}`;
      // Pack 工具名形如 pack__<pack>__<tool>；执行期间标注来源，供 ctx.llm 归因
      const pkMatch = /^pack__([a-z0-9-]+)__/.exec(String(prep.name || ''));
      setCurrentPack(pkMatch ? pkMatch[1] : null);
      const dedupKey = !prep.isMcp && READONLY_TOOLS_SET.has(prep.name) ? prep.name + ':' + JSON.stringify(prep.args || {}) : null;
      if (dedupKey && turnToolCache.has(dedupKey)) {
        prep.cached = true;
        turnProgress.pendingTool = prevPending;
        return turnToolCache.get(dedupKey);
      }
      // v0.16.0 T-0：实时中止信号（toolCtx.signal 是只读 getter，每次读取都指向当前 step 的
      // currentAc.signal——SIGINT 与无进展看门狗 abort 的就是它）。dispatch 拿到的 toolCtx 自带
      // 这个活 getter；MCP 不经 toolCtx，所以显式把 signal 传进 mcp.call（abort 时发
      // notifications/cancelled 后 reject）。停止已触发时**不再启动任何工具**：并行批次里的兄弟
      // 工具、同批后续工具都直接得到可辨识的 aborted 结果（ok:false + aborted:true）。
      const signal = toolCtx?.signal ?? null;
      let result;
      if (signal?.aborted) {
        result = JSON.stringify({ ok: false, aborted: true, error: '已中止：本回合已停止（用户停止或看门狗触发），工具未执行。' });
      } else if (prep.isMcp) {
        if (!mcp) throw new Error('MCP 工具未启用');
        result = await mcp.call(prep.name, prep.args, { signal });
      } else {
        // 交出去的是 `toolCtx`（工具面向：白名单 + 冻结），**不是** `ctx`（内核那个）。
        // 内置工具与 Pack / config.tools 工具走同一入口，因此在这一行之后没有任何工具
        // 能碰到内核的 permission / provider / io（审计 M-1 §2.1 第 4 条）。
        result = await dispatch(prep.name, prep.args, toolCtx);
      }
      invalidateReadCache(prep); // 有副作用 → 作废本回合只读缓存（写后再读必须看到新内容）
      if (dedupKey) turnToolCache.set(dedupKey, result);
      return result;
    } catch (/** @type {any} */ err) {
      // 失败也可能已产生副作用（半写入/部分执行）→ 同样作废缓存
      invalidateReadCache(prep);
      // v0.16.0 T-0：中止导致的失败必须可辨识（aborted:true），与普通工具错误分开。
      if (err?.aborted || err?.code === 'ABORT_ERR') {
        return JSON.stringify({ ok: false, aborted: true, error: String(err?.message || err) });
      }
      return JSON.stringify({ ok: false, error: String(err?.message || err) });
    } finally {
      setCurrentPack(prevPack); // 还原（并行只读批次下 finally 保证不乱序）
      turnProgress.pendingTool = prevPending;
    }
  }

  // 收尾：渲染结果 → todo 更新 → PostToolUse 钩子 → 回填消息（顺序与串行一致）
  // v0.7.0 §1.4：审计写改为异步（工具执行路径），收尾顺序用 await 保持原序。
  async function finishTool(/** @type {any} */ prep, /** @type {any} */ result, /** @type {any} */ t0) {
    const ms = Date.now() - t0;
    addToolMs(ms);
    // v0.6.13（A）：**只有"成功且不重复"的工具结果才算进展**。
    // 真机现场（610 次工具调用、4+ 小时零交付）里大量是**完全相同**的重复调用
    // （`skill {}` 155 次、同一个 `git clone` 43 次…）与失败调用——若把它们也算进展，
    // 看门狗永远不会响，"工具在跑但什么都没做成"就永远抓不住。
    turnProgress.toolExecuted += 1;
    const sig = `${prep.name}|${JSON.stringify(prep.args || {})}`;
    const repeatedBefore = turnSigCounts.get(sig) || 0;
    turnSigCounts.set(sig, repeatedBefore + 1);
    let toolOk = true;
    if (typeof result === 'string') {
      // 顶层 ok 解析（与下方审计/账本的 rObj 判定同款）：字符串是合法 JSON 且带顶层 ok 时看顶层，
      // 正文里出现 `"ok": false` 只是文本、不是失败信号（审计报告A H-1）。
      let rObj = null;
      try { rObj = JSON.parse(result); } catch { rObj = null; }
      toolOk = rObj ? rObj.ok !== false : !result.includes('"ok": false');
    } else if (result && typeof result === 'object') {
      toolOk = result.ok !== false;
    }
    if (toolOk && repeatedBefore === 0) markProgress(`工具 ${prep.name} 返回`);
    else if (toolOk) { turnProgress.unproductive += 1; turnProgress.repeatedCalls = (turnProgress.repeatedCalls || 0) + 1; }
    else turnProgress.unproductive += 1;
    // v0.6.28（M-10）：有进展的工具轮复位空轮计数（失败/重复调用不算进展，与看门狗同判据）。
    if (toolOk && repeatedBefore === 0) resetEmptyRounds();
    emitEvent('tool.end', { callId: prep.tc?.id ?? null, name: String(prep.name || ''), ok: toolOk, ms, cached: Boolean(prep.cached) });
    // 省钱 B3：逐工具调用/耗时累加（费用二级分账的 byTool 维度）
    const ts = toolStats.get(prep.name) || { calls: 0, ms: 0 };
    ts.calls += 1;
    ts.ms += ms;
    toolStats.set(prep.name, ts);
    // v0.11.0 patch（审计 Agent 域 P1）：渲染属展示层，抛错只打可见 warn（见模块级
    // warnRenderToolFailure），工具结果照常回填，不连坐兄弟。
    try { io.renderTool(prep.name, prep.args, result, ms); }
    catch (/** @type {any} */ renderErr) { warnRenderToolFailure(io, prep, renderErr); }
    // v0.3.1 P1-2 修复：write/edit 成功落盘的路径记入交付物（CLI/REPL 续跑检查点用）
    if ((prep.name === 'write' || prep.name === 'edit') && prep.args?.path && result && result.ok !== false) {
      const p = String(prep.args.path);
      if (p && !deliverables.includes(p)) deliverables.push(p);
    }
    if (prep.name === 'todo' && result?.todos) io.renderTodo(result.todos);
    hooks.post(prep.name, prep.args, typeof result === 'string' ? { output: result } : result).catch(() => {});
    // 审计（P3-5）：执行结果摘要（含退出码/超时/输出大小）
    if (cfg.audit !== false) {
      let rObj = result;
      if (typeof result === 'string') {
        try {
          rObj = JSON.parse(result);
        } catch {
          rObj = null;
        }
      }
      await writeAuditAsync({
        at: Date.now(),
        session: sessionRef?.name ?? null,
        model: modelName,
        tool: prep.name,
        args: redactSecrets(JSON.stringify(prep.args ?? {})).slice(0, 2000),
        denied: false,
        ok: rObj ? rObj.ok !== false : !String(result ?? '').includes('"ok": false'),
        exitCode: rObj?.exitCode ?? null,
        timedOut: Boolean(rObj?.timedOut),
        durationMs: ms,
        outputBytes: Buffer.byteLength(typeof result === 'string' ? result : JSON.stringify(result ?? {}), 'utf8'),
      });
    }
    // v0.6.0 C1：工具结果事件（只记指纹/大小/成败/耗时，不记正文——正文可能很长且含敏感内容）
    {
      let rObj2 = result;
      if (typeof result === 'string') {
        try { rObj2 = JSON.parse(result); } catch { rObj2 = null; }
      }
      turnLedger.toolResult({
        callId: prep.tc?.id ?? null,
        name: prep.name,
        ok: rObj2 ? rObj2.ok !== false : !String(result ?? '').includes('"ok": false'),
        exitCode: rObj2?.exitCode ?? null,
        ms,
        result,
        error: rObj2?.error ?? null,
      });
    }
    // 序列化（字符串原样 / 对象紧凑 JSON）单源在 tools-flow.js：**先序列化、再问约束**，
    // 与抽取前的求值顺序一字不差（原来这两步就是这个先后）。
    const text = serializeToolResult(result); // 紧凑 JSON（评估 B3）：嵌套结果省 10-20% 回填 token，且下轮按 prompt 重复计费
    // v0.5.0 A3 ②：领域约束（PostToolUse）——completeness 缺项时**拒绝该工具结果**，
    // 让模型必须继续采集而不是把「未提及」当作已完成（「缺项绝不编造」从提示词升级为内核强制）。
    const pv = checkPostTool(constraints, prep.name, typeof result === 'string' ? safeParse(result) : result);
    if (pv?.rejected) await auditConstraint(pv.event);
    // 回填正文（复用前缀 / 约束拒绝文案 / 按窗口截断）单源在 tools-flow.js 的 toolResultMessage()
    // v0.6.29（H-02）：不在这里直接 push——先按 `tool_calls` 原序入队，整批结束后统一回填。
    pendingToolMessages.push({
      idx: prep.idx,
      msg: {
        role: 'tool',
        tool_call_id: prep.tc.id,
        content: toolResultMessage(text, { cached: prep.cached, cap: toolResultCap, post: pv }),
      },
    });
  }

  // 拒绝项（参数解析失败/钩子阻止/预设白名单/权限拒绝/领域约束）同样按原序入队。
  // 它们没有执行、没有耗时/账本结果，只回填一条 tool 消息——顺序必须与成功项一致。
  function emitDeniedToolEvents(/** @type {any} */ prep) {
    // 拒绝项没有执行/耗时，但同样是「一次工具调用」：补 start/end 让时间线成对。
    emitEvent('tool.start', { callId: prep.tc?.id ?? null, name: String(prep.name || ''), denied: true });
    emitEvent('tool.end', { callId: prep.tc?.id ?? null, name: String(prep.name || ''), ok: false, denied: true, ms: 0 });
  }

  function finishDenied(/** @type {any} */ prep) {
    pendingToolMessages.push({
      idx: prep.idx,
      msg: { role: 'tool', tool_call_id: prep.tc.id, content: prep.denied },
    });
  }

  // v0.11.0 patch（审计 Agent 域 P1）：收尾抛错时的兜底回填（队列项构造见模块级
  // toolFinishFailureEntry）——保证 assistant.tool_calls ↔ tool 响应仍一一对应。
  const finishToolFailed = (/** @type {any} */ prep, /** @type {any} */ err) => {
    pendingToolMessages.push(toolFinishFailureEntry(prep, err));
  };

  return { prepTool, runTool, finishTool, emitDeniedToolEvents, finishDenied, finishToolFailed };
}

/**
 * v0.6.13（A）：**发送前的规模预告**——本地模型"prefill 数十分钟"必须先说出来（原 runTurnInner
 * 内联块，v0.15.0 M-08 抽出）。
 * @param {any} deps
 * @returns {void}
 */
export function emitPrefillForecast(deps) {
  const {
    cfg,
    caps,
    provider,
    localGateSnapshot,
    localConcurrencyLimit,
    prefillForecast,
    promptTokens,
    turnBudget,
    turnProgress,
    turnLearned,
    io,
    style,
    C,
  } = deps;
  const effFirstTokenMs =
    Number(cfg?.timeout?.firstTokenMs) > 0 ? Number(cfg.timeout.firstTokenMs) : caps.isLocal ? 600000 : 300000;
  try {
    // v0.6.15（§3.59 第 3 条）：本地端点是否已有在途/排队请求（父回合、子代理、预检共用同一队列）。
    // 这里读的是**进程级闸门快照**（provider.config.baseUrl），不是猜——云端端点恒为 0。
    let gate = { active: 0, queued: 0, limit: 1 };
    try {
      if (caps.isLocal) gate = localGateSnapshot(provider?.config?.baseUrl);
    } catch {}
    const f = prefillForecast({
      promptTokens,
      contextWindow: caps.contextWindow,
      isLocal: caps.isLocal,
      firstTokenMs: Number(cfg?.timeout?.firstTokenMs) > 0 ? Number(cfg.timeout.firstTokenMs) : effFirstTokenMs,
      budget: turnBudget,
      probe: cfg?.endpointProbe || null,
      localBusy: Boolean(caps.isLocal && (gate.active > 0 || gate.queued > 0)),
      localActive: gate.active,
      localQueued: gate.queued,
      localConcurrency: localConcurrencyLimit(cfg),
      // v0.6.26 §3.91：只在**本回合第一次**请求的预告里说明"预算来自哪天的失败学习"
      // （后续每轮重复同一条说明只会刷屏）。
      learned: turnProgress.llmCalls === 0 ? turnLearned : null,
    });
    turnProgress.forecast = f;
    // 首次请求一定说；之后只在命中告警线时说（否则每步一条横幅会刷屏）
    if (turnProgress.llmCalls === 0 || f.warn) io.print(style(f.text, f.warn ? C.yellow : C.dim));
  } catch {}
}

/**
 * v0.15.0 M-08（结构拆分）：把 createAgent 里「预算 / 输出上限 / 工具截断 / 温度 / reasoning」的
 * 纯配置推导抽成工厂（原 createAgent 内联实现）。无闭包、无网络、无 electron。
 * @param {any} deps
 * @returns {any}
 */
export function resolveRunBudget(deps) {
  const {
    cfg,
    caps,
    modelName,
    preset,
    io,
    style,
    C,
    safeBudget,
    clampContextBudgetToEngine,
    resolveEndpointBaseUrl,
    endpointLimitFor,
  } = deps;
  // safeBudget 恒用：即使用户显式 contextBudget 也套「窗口−输出−余量」上限与 75% 舒适区，
  // 防显式值撑爆窗口（本地模型窗口可能只有 32k/131k，用户却留了默认 128000）。
  const safeB = safeBudget(cfg, caps);
  // v0.6.18 §3.74（自适应上下文）：预检若已读到**引擎自述 n_ctx**，配置预算再大也没用——
  // 发出去就会在 prefill 阶段被引擎以 insufficient memory 拒绝。这里在**创建 agent 时**
  // （即第一次请求之前）就 clamp 到 n_ctx×0.8，并在第一回合开始前打印一条明确提示。
  const budgetClamp = clampContextBudgetToEngine({
    contextBudget: safeB,
    configuredBudget: Number(cfg?.contextBudget) > 0 ? Number(cfg.contextBudget) : null,
    engineCtx: cfg?.endpointProbe?.engineCtx ?? null,
  });
  const configuredBudget = budgetClamp.budget ?? safeB;
  // v0.6.26 §3.91（端点级学习）：该 baseUrl 若曾"多级压缩后仍失败"，**本回合起手就用学到的
  // safeContextBudget**，而不是每回合从同一个注定失败的预算重撞一次（真机三次同形态失败）。
  // 读文件失败只打一条 warn 并退化为"无学习值"，绝不影响会话（见 readEndpointLimits）。
  const endpointBaseUrl = resolveEndpointBaseUrl(cfg, modelName);
  const learnedLookup = endpointLimitFor(endpointBaseUrl);
  if (learnedLookup.error) {
    try { if (io?.print) io.print(style(`⚠ ${learnedLookup.error}`, C.yellow)); } catch {}
  }
  const learnedBudget = Math.floor(Number(learnedLookup.record?.safeContextBudget) || 0);
  // 只在学习值**确实小于**配置预算时接管；配置本来就比学习值小时，用户的选择优先。
  const learnedApplied = Boolean(learnedBudget > 0 && learnedBudget < configuredBudget);
  const budget = learnedApplied ? learnedBudget : configuredBudget;
  const learnedStart = learnedApplied ? { ...learnedLookup.record, appliedBudget: budget } : null;
  const budgetClampNotice = budgetClamp.clamped ? budgetClamp.notice : '';
  // maxOutput 也按窗口封顶：显式配超大 maxOutputTokens 时，prompt(预算)+output 仍不得越过窗口
  // （预算已按 caps.maxOutputTokens 留余量，但显式值可能更大——此处兜底，防服务端截断/拒绝）
  const maxOutput = Math.min(
    cfg.maxOutputTokens || caps.maxOutputTokens,
    // v0.4.6：显式 maxOutputTokens 也要受官方单次输出规格（maxOutputCeiling，DeepSeek 384K）约束——
    // 该字段此前只定义不生效，README 的「单次输出上限 384K」实际拿不到。
    caps.maxOutputCeiling || Number.MAX_SAFE_INTEGER,
    Math.max(1024, caps.contextWindow - budget)
  );
  // v0.3.2 工具输出截断自适应：窗口越小截得越狠（单条工具结果按窗口 1/16 封顶，最少 2000 字），
  // 但绝不超过旧默认 20000（大窗口模型如 1M 不因公式放大回灌、不推高成本）。
  // 本地小模型（32k 窗口 → 2k 字）不再把大段代码/日志整条回灌，省 prompt 且不撑爆窗口。
  const toolResultCap = Math.min(20000, Math.max(2000, Math.floor(caps.contextWindow / 16)));
  const temperature = cfg.temperature ?? preset.temperature ?? 0.6;
  const reasoningEffort = cfg.reasoningByModel?.[modelName] ?? cfg.reasoningEffort ?? preset.reasoningEffort?.default ?? undefined;
  return { budget, configuredBudget, learnedStart, budgetClampNotice, maxOutput, toolResultCap, temperature, reasoningEffort, endpointBaseUrl };
}

/**
 * v0.15.0 M-08（结构拆分）：内核 ctx 工厂（原 createAgent 内的 makeCtx，行为逐字不变）。
 * @param {any} deps
 * @returns {any}
 */
export function makeKernelCtx(deps) {
  const { workingDir, io, agentReadCache, modelName, provider, permission, cfg, budget, todos, undo, spawnTask, packLlm } = deps;
  return {
    cwd: workingDir,
    io,
    readCache: agentReadCache,
    workingDir,
    modelName,
    provider,
    permission,
    cfg,
    budget,
    todos,
    undoStore: undo,
    spawnTask: (/** @type {any} */ prompt, /** @type {any} */ opts) => spawnTask(prompt, opts),
    // v0.5.0 A4：Pack 内所有模型调用必须走这里（禁止自己 fetch 模型接口）——
    // 否则费用隐身、护栏失效、无法归因。详见 PACK-API §5。
    llm: (/** @type {any} */ opts) => packLlm(opts),
  };
}

/**
 * 内核 ctx 工厂的依赖组装器（v0.16.0 结构收口）：原样调用 `makeKernelCtx`，只是把
 * 依赖对象留在 `agent-loop.js` 这一侧，避免 `createAgent` 里十几行的对象字面量随每轮
 * 新状态继续膨胀（结构基线只许降不许升）。行为与直接调用完全一致。
 * @param {any} deps
 * @returns {() => any}
 */
export function createKernelCtxFactory(deps) {
  return () => makeKernelCtx(deps);
}

/**
 * 回合性能快照（v0.16.0 结构收口：从 `runTurnInner` 的 `perf()` 闭包整块搬出，行为逐字不变）。
 * 输入是创建 `runTurnInner` 局部状态时捕获的字段；返回一个**惰性**构造新对象的工厂——
 * 调用方仍以 `perf()` 每次现算（`zeroToolCalls` 提示是惰性的，返回值不能提前冻结）。
 * @param {any} deps
 */
export function makeTurnPerf(deps) {
  const {
    getLlmMsTotal,
    getToolMsTotal,
    getFirstTokenAt,
    startedAt,
    getSteps,
    getReasoningTokens,
    toolStats,
    getActiveModel,
    getLastRequestStartAt,
    deliverables,
    getSubUsage,
    outcome,
    getTurnProgress,
    getEnsureZeroToolCallNotice,
  } = deps;
  // 标量状态必须**每轮读取时**现取（getter）——它们在循环里持续更新（steps/activeModel/subUsage…），
  // 若在创建时按值解构，perf() 会永久停在初始值（activeModel 初始化前还会踩 TDZ）。
  // turnProgress / ensureZeroToolCallNotice 在 runTurnInner 里声明于 perf 之后（函数提升/闭包语义），
  // 同样必须经 getter 惰性读取。
  return () => {
    const tp = getTurnProgress();
    return {
    llmMs: getLlmMsTotal(),
    toolMs: getToolMsTotal(),
    firstTokenMs: getFirstTokenAt() == null ? null : getFirstTokenAt() - startedAt,
    steps: getSteps(),
    reasoningTokens: getReasoningTokens(),
    toolStats: [...toolStats.entries()].map(([tool, s]) => ({ tool, calls: s.calls, ms: s.ms })),
    usedModel: getActiveModel(), // 省钱 B4：本回合实际使用模型（降级后归属它）
    requestStartAt: getLastRequestStartAt(), // v0.4.6：峰谷计价锚点（请求发起时刻，非落账时刻）
    deliverables: [...deliverables], // v0.3.1：CLI/REPL 续跑检查点复用（此前 artifacts 恒空）
    subagentUsage: getSubUsage(), // v0.16.0 U-CACHE：子代理分量快照（总 usage 仍含子代理）
    // v0.6.7（报告一 H-4）：本回合是否出现过"模型有响应但服务端没回 usage"
    usageUnknown: outcome.usageUnknown,
    // v0.6.13（A/可观测性）：工具调用与首帧时延随 perf 一起回给调用方（WebUI 的 done 事件
    // 用它写"本回合 0 次工具调用"，状态栏/账本也能读到 TTFT）。
    toolCalls: tp.toolCalls,
    noToolCalls: tp.toolCalls === 0,
    llmCalls: tp.llmCalls,
    ttftMs: tp.ttftMs,
    stalled: tp.stalled,
    // v0.6.13（问题 3/4）：stalled 的**原因**（'own' 自己零进展 / 'inherited' 父回合整轮零进展）——
    // 前端与日志据此区分"子代理卡住"和"父回合没算子代理的进展"（真机上这两者被混成一句）。
    stallCause: tp.stallCause,
    subagent: tp.subagent,
    // v0.6.13（A）：收尾提示的**单一来源**（服务端直接取这条字符串，不再自己拼一遍文案）。
    // 注意：return 里的 perf() 先于 finally 求值，所以这里必须**惰性计算**（否则返回值里恒为 null，
    // 而日志/界面那边却已经打印过——同一事实两个说法，正是本项目反复栽过的那类不一致）。
    zeroToolCalls: getEnsureZeroToolCallNotice()(),
    };
  };
}

/**
 * 回合包装层（原 createAgent 内的 runTurn，v0.15.0 M-08 抽出；注入依赖，行为逐字不变）。
 *
 * 为什么需要包装：`runTurnInner` 有十几个 return 路径（工具收尾、cap、stalled、aborted…），
 * 逐条补 note 必漏。这里只做两件事：
 *   ① 第一回合发请求前打印「按引擎 n_ctx clamp 预算」的提示（只打一次，避免每回合刷屏）；
 *   ② 回合结束后把 clamp 提示与内存降级重试的**压缩前后数值 / 重试次数 / 最终结果**
 *      追加到 `note`——WebUI 的 done.note、CLI 的收尾说明因此共用同一份口径。
 * @param {any} deps
 * @returns {(messages: any) => Promise<any>}
 */
export function makeRunTurn(deps) {
  const {
    io,
    style,
    C,
    modelName,
    sessionRef,
    emitEvent,
    closeStep,
    runTurnInner,
    isSubagent,
    budgetClampNotice,
    budget,
    learnedStart,
    endpointLimitFor,
    endpointBaseUrl,
    configuredBudget,
    noteEndpointSuccess,
    ENDPOINT_UPGRADE_SUCCESS_STREAK,
    fmtTok,
    MAX_MEMORY_RETRIES,
    getTurnNotes,
    setTurnNotes,
    getClampNoticeShown,
    setClampNoticeShown,
    setTurnLearned,
    setCurrentTurnBudget,
    setCurrentTurnMaxOutput,
    getLastMemoryRecovery,
    getCurrentRequestBaseUrl,
    setCurrentRequestBaseUrl,
  } = deps;
  return async function runTurn(/** @type {any} */ messages) {
    setTurnNotes([]);
    if (budgetClampNotice && !getClampNoticeShown()) {
      setClampNoticeShown(true);
      try { io.print(style(budgetClampNotice, C.yellow)); } catch {}
      getTurnNotes().push(budgetClampNotice);
    }
    // v0.6.26 §3.91：**每回合重读**端点学习值——同一 agent 连续多回合时，上一回合可能刚学到一个
    // 更低的预算（或成功上调了一个更高的值）；只用 createAgent 时读到的那份会过时。
    // 学习值只在**低于**当前起手预算时接管（配置本来就小 → 用户选择优先）。
    let startBudget = budget;
    setTurnLearned(learnedStart);
    const freshLearned = endpointLimitFor(endpointBaseUrl);
    if (freshLearned.error) {
      try { io.print(style(`⚠ ${freshLearned.error}`, C.yellow)); } catch {}
    }
    const freshSafe = Math.floor(Number(freshLearned.record?.safeContextBudget) || 0);
    if (freshSafe > 0 && freshSafe < budget) {
      startBudget = freshSafe;
      setTurnLearned({ ...freshLearned.record, appliedBudget: freshSafe });
    }
    let r = /** @type {any} */ (null);
    // v0.7.0 §1.1：turn 边界（双写旁路；cfg.eventLog=false 时 emitEvent 内部直接 no-op）
    emitEvent('turn.start', { model: modelName, session: sessionRef?.name ?? null, messages: Array.isArray(messages) ? messages.length : 0 });
    try {
      r = await runTurnInner(messages, startBudget);
    } catch (err) {
      closeStep('error');
      emitEvent('turn.end', { status: 'error', error: String(/** @type {any} */ (err)?.message ?? err) });
      throw err;
    } finally {
      setTurnLearned(null);
      setCurrentTurnBudget(null);
      setCurrentTurnMaxOutput(null);
    }
    // 收尾：最后一个 step 也要有 step.end（事件流里不留下永远不结束的 step），再写 turn.end。
    closeStep(r?.status === 'aborted' ? 'aborted' : r?.status === 'stalled' ? 'stalled' : 'completed');
    emitEvent('turn.end', {
      // v0.13.2（报告1 M-13）：结局单一来源 = 返回值 r.status（由 runTurnInner 的 settled/markOutcome 取）。
      status: String(r?.status || 'done'),
      steps: Number(r?.perf?.steps) || 0,
      usage: r?.usage ?? null,
      aborted: Boolean(r?.aborted),
      capHit: Boolean(r?.capHit),
      truncated: Boolean(r?.truncated),
    });
    const lastMemoryRecovery = getLastMemoryRecovery();
    // v0.6.26 §3.91（端点级学习·上调）：**干净成功**（无内存压缩、无中断/无进展/截断）才计数，
    // 连续 3 次把学习值 +25%（上限 = 用户配置的预算）。上调后若再撞内存墙，
    // 两级压缩仍失败会把它重新学下来——降级与恢复都基于真实结果。
    if (!isSubagent && r && r.text && !r.aborted && !r.stalled && !r.truncated && !lastMemoryRecovery) {
      try {
        const success = noteEndpointSuccess(getCurrentRequestBaseUrl() || endpointBaseUrl, {
          budget: startBudget,
          ceiling: configuredBudget,
        });
        if (success?.raised && success.record) {
          const msg =
            `📈 该端点已连续 ${ENDPOINT_UPGRADE_SUCCESS_STREAK} 次干净成功：内存安全预算上调 ` +
            `${fmtTok(success.previous?.safeContextBudget)} → ${fmtTok(success.record.safeContextBudget)}（+25%），下轮起手使用`;
          try { io.print(style(msg, C.green)); } catch {}
          getTurnNotes().push(msg);
        }
      } catch {}
    }
    setCurrentRequestBaseUrl('');
    const notes = getTurnNotes().filter(Boolean);
    if (lastMemoryRecovery && r) {
      const rec = lastMemoryRecovery;
      const final = r.aborted ? '重试后被中断' : r.stalled ? '重试后无进展中止' : r.text ? '重试后成功' : '重试后仍无正文';
      const chain =
        Array.isArray(rec.history) && rec.history.length
          ? rec.history.map((/** @type {any} */ h) => fmtTok(h.fromBudget)).concat(fmtTok(rec.toBudget)).join(' → ')
          : `${fmtTok(rec.fromBudget)} → ${fmtTok(rec.toBudget)}`;
      const outChain =
        Array.isArray(rec.history) && rec.history.length
          ? rec.history.map((/** @type {any} */ h) => fmtTok(h.fromMaxOutput)).concat(fmtTok(rec.toMaxOutput)).join(' → ')
          : `${fmtTok(rec.fromMaxOutput)} → ${fmtTok(rec.toMaxOutput)}`;
      notes.push(
        `↩ 内存降级重试（${Number(rec.attempts) || 0} 次，最多 ${MAX_MEMORY_RETRIES} 次，已压缩上下文）：预算 ${chain}、` +
          `输出上限 ${outChain}；${final}。`
      );
    }
    if (notes.length && r && typeof r === 'object') {
      r.note = [r.note, ...notes].filter(Boolean).join('\n');
    }
    return r;
  };
}

/**
 * v0.15.0 M-08（结构拆分）：事件双写开关 + 会话事件侧车缓存 + emitEvent 出口 + step 边界状态机
 * （原 createAgent 内联实现，行为逐字不变）。emitEvent/beginStep/closeStep 由调用方收回继续使用。
 * @param {any} deps
 * @returns {{ emitEvent: (type: string, data: any) => void, beginStep: (round: number) => void, closeStep: (status: string) => void }}
 */
export function createEventDualWrite(deps) {
  const { cfg, isSubagent, sessionRef, eventLogEnabled, setEventLogEnabled, resolveAgentEventFile, appendEvent, subagentEventFields, createStepTracker } = deps;
  // v0.7.0 §1.1：事件双写的开关与出口（旁路：任何失败只 warn，绝不影响回合结果）。
  // `cfg.eventLog === false` 时**同时**停掉 session.appendMessages 的 message.append 双写，
  // 否则只会关掉 agent 事件、留下半份事件流。子代理不重复设置进程开关（父代理已设）。
  const eventsOn = eventLogEnabled(cfg);
  if (!isSubagent) setEventLogEnabled(eventsOn);
  let eventFileKey = '';
  let eventFileCache = /** @type {string|null} */ (null);
  let eventWarned = false;
  const sessionEventFile = () => {
    const ref = /** @type {any} */ (sessionRef || {});
    const key = `${String(cfg?.eventFile || '')}|${String(ref.file || '')}|${String(ref.name || '')}`;
    if (key !== eventFileKey) {
      eventFileKey = key;
      eventFileCache = resolveAgentEventFile(sessionRef, cfg);
    }
    return eventFileCache;
  };
  /** @param {string} type @param {any} data */
  const emitEvent = (type, data) => {
    try {
      if (!eventLogEnabled(cfg)) return;
      const file = sessionEventFile();
      if (!file) return;
      const r = appendEvent(file, { type, data, ...subagentEventFields(cfg) });
      if (!r.ok && !eventWarned) {
        eventWarned = true;
        console.warn(`[MingDao] ⚠ 会话事件日志写入失败（${file}）：${r.error}——事件日志本次不完整，不影响会话与回合结果。`);
      }
    } catch {}
  };
  // step 边界事件状态机由模块级 createStepTracker 维护（v0.11.0 patch，审计 Agent 域 P2：
  // 事件步号独立单调递增，内存降级重试不再对同一步发两次 step.start）。
  const { beginStep, closeStep } = createStepTracker(emitEvent);
  return { emitEvent, beginStep, closeStep };
}

/**
 * v0.15.0 M-08（结构拆分）：工具可见性 / token 计数 / MCP schema / 剥描述开关 / 预设白名单
 * （原 createAgent 内联实现，行为逐字不变）。
 * @param {any} deps
 * @returns {any}
 */
export function makeToolVisibility(deps) {
  const { modelName, cfg, mcp, makeTokenCounter, buildToolSchemas, visibleToolsFor } = deps;
  // 精确 token 计数：DeepSeek 词表，其他模型回退启发式
  const count = makeTokenCounter(modelName);
  // MCP 工具集（每次取，服务器晚就绪也能在后续轮次出现）
  const mcpSchemas = () => (mcp ? mcp.toolSchemas() : []);
  // 前缀缓存（v0.10.0 实测修复）：DeepSeek 的 wire format 把 `## Tools` 拼在 system 之后、**所有消息
  // 之前**（见 api-docs「Context Caching」与工具调用格式）——工具 schema 字节一变，整段历史立刻按
  // 未命中价重计（约 10 倍差价）。所以「按需挂载 / 已用工具剥描述」这两项省 token 的优化默认**关闭**：
  // 默认值只取决于 cfg/preset/MCP（会话内恒定）→ 同一会话内 system + tools 字节恒定。
  // 想优先省 schema token（接受缓存失效）的用户显式配 `config.schemaTier: true`。
  const toolTierEnabled = cfg?.schemaTier === true;
  // A1（前缀稳定，v0.10.0 修正）：剥描述集合**从消息历史派生**，不再用「回合冻结快照」——
  // 快照是进程内的，而 WebUI 每个用户回合都 createAgent()，进程内集合每回合清零，于是同一会话在
  // 回合边界上把 schema 从剥描述态翻回全量描述态，整段历史前缀失配。历史是跨回合/跨实例的真源
  // （`usedToolNamesFromMessages`），同一份历史永远派生同一个集合。
  // v0.4.0 Agent Preset：cfg.presetTools 白名单恒生效（在只读档过滤之后收紧——预设只减不增）。
  const presetToolSet = Array.isArray(cfg.presetTools) ? new Set(cfg.presetTools.map(String)) : null;
  const activePresetName = String(cfg.presetName || ''); // 白名单拦截提示用
  // 工具可见性判据（v0.6.11 / P1-1 第三刀）：白名单过滤 + 只读档过滤的实现已单源到 `tools-flow.js`。
  // 这里只负责把"当前拿得到的东西"递进去（判据本身不在本文件里；结构守卫见 smoke §136）。
  const toolsFor = (/** @type {boolean} */ readOnlyPhase, /** @type {Set<string>} */ usedNames) =>
    visibleToolsFor(buildToolSchemas(usedNames, mcpSchemas()), {
      readOnlyPhase,
      usedNames,
      presetToolSet,
      // MCP 的只读标注按名查询；`isReadonly` 是 mcp 对象上的方法（内部用 this），必须包一层
      isMcpReadonly: mcp ? (/** @type {string} */ n) => mcp.isReadonly(n) : null,
    });
  return { count, mcpSchemas, toolTierEnabled, presetToolSet, activePresetName, toolsFor };
}
