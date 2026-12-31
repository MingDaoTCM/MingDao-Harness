// Agent 核心循环（v0.15.0 M-08 结构拆分）：把 createAgent 里两个与「子任务派发 / 域内模型出口」
// 相关的闭包（spawnTask / packLlm）抽成模块级工厂，注入依赖、不 import electron/网络，
// 方便 node 直接 import 单测（test/agent-loop-split.js 用假 provider/io 钉住不变量）。
//
// 行为与拆分前逐字一致：工厂只做「收 deps → 还闭包」，函数体与 createAgent 内的原实现同源
// （createAgent 内把可稳定读取的闭包变量在函数开头捕获，其余通过 deps 显式传入）。

// v0.16.0 U-CACHE：子代理子账（与父回合 usage 同生命周期；不往 usage 对象加字段，避免影响既有 deepEqual）。
/** @returns {{ prompt_tokens: number, completion_tokens: number, prompt_cache_hit_tokens: number, prompt_cache_miss_tokens: number, calls: number }} */
export function makeSubUsage() {
  return { prompt_tokens: 0, completion_tokens: 0, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 0, calls: 0 };
}

/** 子账快照（轮起点/返回值）——浅拷贝，后续累加不会改写已返回的快照。 */
export function snapshotSubUsage(/** @type {any} */ u) {
  return {
    prompt_tokens: u?.prompt_tokens || 0,
    completion_tokens: u?.completion_tokens || 0,
    prompt_cache_hit_tokens: u?.prompt_cache_hit_tokens || 0,
    prompt_cache_miss_tokens: u?.prompt_cache_miss_tokens || 0,
    calls: u?.calls || 0,
  };
}

/** 本轮子代理增量（当前子账 − 轮起点快照）；供 onUsage 第三参与 Web 逐轮入账。 */
export function subUsageDelta(/** @type {any} */ u, /** @type {any} */ start) {
  return {
    prompt_tokens: (u?.prompt_tokens || 0) - (start?.prompt_tokens || 0),
    completion_tokens: (u?.completion_tokens || 0) - (start?.completion_tokens || 0),
    prompt_cache_hit_tokens: (u?.prompt_cache_hit_tokens || 0) - (start?.prompt_cache_hit_tokens || 0),
    prompt_cache_miss_tokens: (u?.prompt_cache_miss_tokens || 0) - (start?.prompt_cache_miss_tokens || 0),
    calls: (u?.calls || 0) - (start?.calls || 0),
  };
}

/**
 * 子任务派发（原 createAgent 内的 spawnTask，v0.15.0 M-08 抽出）。
 * @param {any} deps
 * @returns {(prompt: any, opts?: any) => Promise<string>}
 */
export function makeSpawnTask(deps) {
  const {
    createIO,
    READONLY_TOOLS_SET,
    permission,
    subagentModel,
    cfg,
    modelName,
    provider,
    workingDir,
    budget,
    maxOutput,
    undo,
    SUBAGENT_MAX_STEPS,
    mcp,
    sessionRef,
    createAgent,
    io,
    style,
    C,
    EVENT_SCOPE_SUBAGENT,
    nextSubagentEventId,
    getCurrentTurnBudget,
    getCurrentTurnMaxOutput,
    getCurrentTurnProgress,
    getCurrentUsage,
    // v0.16.0 U-CACHE：主代理当前 system prompt（共享前缀）与子代理子账累加器；缺省回退旧行为/不记子账。
    getCurrentSystem,
    getCurrentSubUsage,
  } = deps;
  return async function spawnTask(/** @type {any} */ prompt, { description = '', readOnly = false } = {}) {
    // 子代理继承用：父回合当前生效的预算/输出上限/进度对象——spawnTask 执行期间父回合这些槽位稳定
    // （runTurn 开始时赋值、finally 清空），捕获一次与逐次读取等价；currentUsage 是引用，合并时改它的属性。
    const currentTurnBudget = getCurrentTurnBudget();
    const currentTurnMaxOutput = getCurrentTurnMaxOutput();
    const currentTurnProgress = getCurrentTurnProgress();
    const currentUsage = getCurrentUsage();
    const currentSubUsage = typeof getCurrentSubUsage === 'function' ? getCurrentSubUsage() : null;
    const subIo = createIO({ quiet: true });
    // 只读子代理（评估 A4：可并行）：只读工具自动放行、写类直接拒绝，无交互询问
    const subPermission = readOnly
      ? { mode: 'readonly-noask', check: (/** @type {any} */ name) => READONLY_TOOLS_SET.has(name) }
      : { check: (/** @type {any} */ name, /** @type {any} */ args) => permission.check(name, args, '（子任务）') };
    // 自动路由：子代理固定走 executor 模型（便宜的执行单元）
    const subModel = subagentModel(cfg, modelName);
    // v0.6.13（A）：子代理**继承父回合的无进展截止时刻**——24 个并行子代理各自跑几十分钟时，
    // 父回合不该等它们把各自的看门狗超时跑完（真机实测：一个回合因此跑了 4+ 小时）。
    // v0.6.13（问题 3 修法）：这个 `turnProgressDeadlineAt` **只是 spawn 时刻的快照兜底**；
    // 真正的判据在子代理侧取 `parentProgress`（父回合的进度对象，**活的引用**）：
    //   · 快照版的问题（真机 02:42–03:13）：子代理刚有进展（15 轮 / 18 次工具调用）也被
    //     "父回合剩余时间"掐掉，而且触发时按子代理自己的最后进展算等待时长 → 谎报"连续 1 分钟"；
    //   · 现在子代理每次真实进展都会回调父回合（onSubagentProgress）→ 父回合续期 →
    //     父回合的 lastProgressAt 前移 → 子代理读到的截止时刻随之前移。**真在干活就不收口**。
    const subAgent = createAgent({
      provider,
      permission: subPermission,
      io: subIo,
      modelName: subModel,
      workingDir,
      cfg: {
        ...cfg,
        // v0.6.26 §3.91（子代理继承）：优先用**父回合当前生效**的预算/输出上限——
        // 父回合因内存不足压到 19,660/4,096 后，子代理不得再按 32,768/8,192 发（那会再次撞墙）。
        // 子代理自己也会走同一套多级压缩（createAgent 内部逻辑相同），两条路都保留。
        contextBudget: Math.min(currentTurnBudget ?? budget, 64000),
        maxOutputTokens: currentTurnMaxOutput ?? maxOutput,
        ...(currentTurnProgress
          ? { turnProgressDeadlineAt: currentTurnProgress.lastProgressAt + currentTurnProgress.noProgressMs }
          : {}),
        // 下面是 v0.6.13（问题 3）补的两项。**上面 `turnProgressDeadlineAt` 那个 spread 一个字都不动**：
        // 它是 §139 与 batch28 ⑥ 共同钉住的形状（改缩进/换写法会让既有变异变成"变异点未找到"——
        // 本轮实际踩到过），而它现在的语义只当"spawn 时刻的快照兜底"，真正的判据是 parentProgress（活引用）。
        ...(currentTurnProgress ? { parentProgress: currentTurnProgress } : {}),
        ...(description ? { subagentLabel: description } : {}), eventScope: EVENT_SCOPE_SUBAGENT, eventAgentId: nextSubagentEventId(),
        onSubagentProgress: (/** @type {any} */ info) => {
          try {
            currentTurnProgress?.onSubagentProgress?.(info);
          } catch {}
        },
        // v0.13.0 H-08：只读子代理只发权限引擎允许的只读工具——schema 与放行集同源；与父 preset 取交集。
        ...(readOnly
          ? { presetTools: [...READONLY_TOOLS_SET].filter((n) => !Array.isArray(cfg.presetTools) || cfg.presetTools.includes(n)), presetName: cfg.presetName || '只读子代理' }
          : {}),
      },
      undoStore: undo,
      maxSteps: SUBAGENT_MAX_STEPS,
      mcp,
      sessionRef, // 子代理的审计记录归入主会话
      // 注意：这里**不**透传 onUsage。子代理的消耗改为在下方 runTurn 返回后一次性并入父回合 usage
      // （v0.4.6）。若同时透传 onUsage 又并入总量，WebUI 会对子代理已逐轮入账的部分重复计费。
    });
    // v0.16.0 U-CACHE：子代理职责/只读限制/汇报要求（作为 runtime-context 追加进 user 消息）。
    const subagentBrief =
      `你是主智能体 MingDao 派出的子代理，独立完成一项子任务。` +
      `你与主线程共享同一台电脑与项目（工作目录：${workingDir}）。` +
      (readOnly ? `本次为只读调研任务：只能使用 read/ls/glob/grep/skill/git 工具，不得写入、执行命令或出网。` : '') +
      `完成后用简洁中文汇报结果、关键结论与涉及的文件路径；不要向用户提问。`;
    // v0.16.0 U-CACHE（对齐 DSH 口径）：子代理复用**主代理同一个 system prompt 原文**（不替换 system），
    // 把「子代理职责/只读限制/汇报要求」作为 runtime-context 追加进 user 消息首部（`<subagent_delegation>`），
    // 与用户任务清晰分隔。这样同模型前提下 task 首请求能命中主代理已缓存的 system+tools 前缀
    // （只读子代理 tools 仍按 H-08 裁剪 → 仅 system 部分可命中）。
    // 拿不到父 system（直接构造 makeSpawnTask 的单测/旧路径）时回退旧行为：独立 system + 原始 user prompt。
    const parentSystem = typeof getCurrentSystem === 'function' ? String(getCurrentSystem() || '') : '';
    const messages = parentSystem
      ? [
          { role: 'system', content: parentSystem },
          {
            role: 'user',
            content: `<subagent_delegation>\n${subagentBrief}\n</subagent_delegation>\n\n<subagent_task>\n${prompt}\n</subagent_task>`,
          },
        ]
      : [
          { role: 'system', content: subagentBrief },
          { role: 'user', content: prompt },
        ];
    io.print(style(`  ↳ 子任务${description ? '：' + description : ''}`, C.magenta));
    const t0 = Date.now();
    const res = await subAgent.runTurn(messages);
    const ms = Date.now() - t0;
    // v0.4.6 P1 修复：子代理 token 消耗并入父回合 usage（缓存命中/未命中字段一并累加）——
    // 否则子代理完全不计费：CLI/REPL（无 onUsage）恒漏计；WebUI 仅在子代理跨轮时偶发计入。
    // 并入后父回合 res.usage 即「真总量」，护栏在途估算、分账、今日费用同时变准。
    if (currentUsage && res?.usage) {
      const u = res.usage;
      currentUsage.prompt_tokens += u.prompt_tokens || 0;
      currentUsage.completion_tokens += u.completion_tokens || 0;
      if (Number.isFinite(u.prompt_cache_hit_tokens)) {
        currentUsage.prompt_cache_hit_tokens = (currentUsage.prompt_cache_hit_tokens || 0) + u.prompt_cache_hit_tokens;
      }
      if (Number.isFinite(u.prompt_cache_miss_tokens)) {
        currentUsage.prompt_cache_miss_tokens = (currentUsage.prompt_cache_miss_tokens || 0) + u.prompt_cache_miss_tokens;
      }
      // v0.16.0 U-CACHE：子代理子账单独累计（不往 usage 对象加字段，避免影响既有 deepEqual）；
      // 总账/计费/护栏仍按上方并入父回合后的 usage 走。
      if (currentSubUsage) {
        currentSubUsage.prompt_tokens += u.prompt_tokens || 0;
        currentSubUsage.completion_tokens += u.completion_tokens || 0;
        if (Number.isFinite(u.prompt_cache_hit_tokens)) currentSubUsage.prompt_cache_hit_tokens += u.prompt_cache_hit_tokens;
        if (Number.isFinite(u.prompt_cache_miss_tokens)) currentSubUsage.prompt_cache_miss_tokens += u.prompt_cache_miss_tokens;
        currentSubUsage.calls += 1;
      }
    }
    // v0.4.1：子代理空输出给主线程可用的失败信号（含 note 原因），而非笼统「无输出」——
    // 主智能体据此决定是否重试/换法，而非把子代理静默当作「已完成但没说话」。
    // v0.6.13（问题 3）：把子代理**自己跑到哪一步**一并回传（轮次/工具调用/最后进展距今）——
    // 真机上父回合只知道"在等 task 620s"，完全看不出子代理是在干活还是卡死；
    // 而子代理被收口的**原因**（自己无进展 / 父回合整轮无进展）也必须原样带给父回合。
    const subTp = /** @type {any} */ (/** @type {any} */ (subIo).turnProgress);
    const subStat = subTp
      ? `已跑 ${Number(subTp.modelRounds) || 0} 轮 / ${Number(subTp.toolCalls) || 0} 次工具调用` +
        (Number(subTp.lastProgressAt) > 0 ? `，最后进展 ${Math.max(0, Math.round((Date.now() - Number(subTp.lastProgressAt)) / 1000))}s 前` : '') +
        (subTp.stallCause === 'inherited' ? '（因父回合整轮无进展而收口）' : subTp.stalled ? '（子代理自身无进展而收口）' : '')
      : '';
    const text =
      res.text ||
      `（子任务${res.stalled ? '被无进展看门狗中止' : res.truncated ? '达到步骤上限，未完成' : '无输出'}` +
        (subStat ? `；${subStat}` : '') +
        (res.note ? '：' + res.note : '') +
        ')';
    io.print(style(`  ↳ 子任务完成（${ms}ms${res.stalled ? '，被无进展看门狗中止' : ''}）`, C.magenta));
    return text;
  };
}

/**
 * v0.5.0 A4：Pack 统一模型出口 `ctx.llm()`（原 createAgent 内的 packLlm，v0.15.0 M-08 抽出）。
 *
 * 为什么必须有它：垂域层此前把模型调用写在 Provider 的 chat() 里（Deyi 的 dify.mjs 就是如此），
 * usage 硬编码为 0 —— 域内调用**完全不计费、不触发日费用护栏、无法归因**。
 * 走这里则：复用内核的 Provider 解析/重试/超时/能力表；usage 并入当前回合累加器 →
 * 今日费用、缓存命中率、峰谷判断、日费用护栏在途估算**同时生效**。
 * @param {any} deps
 * @returns {(opts?: any) => Promise<any>}
 */
export function makePackLlm(deps) {
  const {
    modelName,
    cfg,
    provider,
    io,
    style,
    C,
    temperature,
    resolveProviderConfig,
    createProvider,
    resolveModelCaps,
    estimateCost,
    recordCacheStats,
    getActivePackContext,
    packDailyCost,
    getCurrentPack,
    getCurrentUsage,
  } = deps;
  return async function packLlm(/** @type {any} */ opts = {}) {
    // currentPack / currentUsage 在 packLlm 执行期间稳定（工具执行路径串行），捕获引用后逐字段合并。
    const currentPack = getCurrentPack();
    const currentUsage = getCurrentUsage();
    const usedModel = String(opts.model || modelName);
    const system = String(opts.system || '');
    const user = String(opts.user ?? opts.prompt ?? '');
    if (!user) throw new Error('ctx.llm 需要 user（或 prompt）参数');
    // v0.5.0 A4.5：Pack 级预算前置检查（与日费用护栏同语义，粒度到 Pack）。
    // 预算在 pack.json 的 budget 声明；超限按 action 处理（block 抛错 / warn 放行并提示）。
    const packBudget = getActivePackContext()?.mounted?.find((/** @type {any} */ x) => x.name === currentPack)?.budget;
    if (packBudget && Number(packBudget.dailyYuan) > 0) {
      const spent = packDailyCost(currentPack);
      if (spent >= Number(packBudget.dailyYuan)) {
        const msg = `垂域 Pack「${currentPack}」今日费用 ≈¥${spent.toFixed(5)} 已达上限 ¥${Number(packBudget.dailyYuan).toFixed(2)}`;
        if (String(packBudget.action || 'block') === 'block') throw new Error(`${msg}（budget.action=block，已阻止本次模型调用）`);
        try { io.print(style(`⚠ ${msg}（budget.action=warn，本次放行）`, C.yellow)); } catch {}
      }
    }
    const messages = [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: user }];
    let prov = provider;
    if (usedModel !== modelName) {
      const pc = resolveProviderConfig(cfg, usedModel);
      if (!pc || !pc.apiKey) throw new Error(`ctx.llm：模型 ${usedModel} 未配置 API Key`);
      prov = await createProvider(cfg, usedModel);
    }
    const subCaps = resolveModelCaps(cfg, usedModel);
    const maxTokens = Math.min(
      Number(opts.maxTokens) > 0 ? Number(opts.maxTokens) : 2048,
      subCaps.maxOutputCeiling || subCaps.maxOutputTokens
    );
    const t0 = Date.now();
    const res = await prov.chat({
      model: usedModel,
      messages,
      tools: [],
      temperature: opts.temperature ?? temperature,
      maxTokens,
      ...(opts.reasoningEffort ? { reasoningEffort: opts.reasoningEffort } : {}),
      ...(opts.json ? { responseFormat: { type: 'json_object' } } : {}),
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    // 并入当前回合 usage（与子代理同一机制）：CLI 直接按 res.usage 入账，
    // WebUI 的 remaining 补记与护栏在途估算随之变准。
    if (currentUsage && res?.usage) {
      const u = res.usage;
      currentUsage.prompt_tokens += u.prompt_tokens || 0;
      currentUsage.completion_tokens += u.completion_tokens || 0;
      if (Number.isFinite(u.prompt_cache_hit_tokens)) {
        currentUsage.prompt_cache_hit_tokens = (currentUsage.prompt_cache_hit_tokens || 0) + u.prompt_cache_hit_tokens;
      }
      if (Number.isFinite(u.prompt_cache_miss_tokens)) {
        currentUsage.prompt_cache_miss_tokens = (currentUsage.prompt_cache_miss_tokens || 0) + u.prompt_cache_miss_tokens;
      }
    }
    // v0.5.0 A4：写一条 **Pack 归因标记记录**（cost=null，不计入 todayCost → 与回合级记录不重复计费；
    // packCost 仅供 `mingdao cost report --by pack` 展示）。这样垂域团队能看到「自己的红线/工具花了多少」。
    try {
      const u = res?.usage || {};
      const pack = currentPack || opts.pack || null;
      const pCost = estimateCost(usedModel, u.prompt_tokens || 0, u.completion_tokens || 0, null);
      recordCacheStats({
        model: usedModel,
        prompt: u.prompt_tokens || 0,
        completion: u.completion_tokens || 0,
        hit: null,
        miss: null,
        cost: null,
        saved: null,
        pack,
        purpose: opts.purpose || null,
        packCost: pCost,
      });
    } catch {}

    const text = String(res?.text || '');
    let data = null;
    if (opts.json) {
      const a = text.indexOf('{');
      const b = text.lastIndexOf('}');
      if (a >= 0 && b > a) {
        try {
          data = JSON.parse(text.slice(a, b + 1));
        } catch {}
      }
    }
    return { text, data, usage: res?.usage || null, model: usedModel, purpose: opts.purpose || null, durationMs: Date.now() - t0 };
  };
}
