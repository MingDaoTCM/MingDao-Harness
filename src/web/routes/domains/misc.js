// 杂项域（Phase C C1）：/api/chat /api/permission /api/abort /api/memory /api/cache-stats
// 对话 SSE 流（并发上限 + 生命周期计数）、权限确认、任务中断、长期记忆、费用/缓存统计。
// v0.6.30（E3）：/api/memory 的写路径改用异步锁——v0.6.29 在这里用同步 withFileLockSync，
// 实测锁争用会把 WebUI 事件循环冻结约 2 秒（SSE / 权限确认全部无响应）。
import { loadMemory, writeMemoryAsync, dedupeMemoryAsync } from '../../../memory.js';
import { recordUsage, recordAuxUsageAsync, listCacheStats, summarizeCacheStats, costBreakdown } from '../../../cachestats.js';
import { costGuardStatus } from '../../../cost-guard.js';
import { listPresets } from '../../../presets.js';
import fs from 'node:fs';
import { helperProvider, resolveProviderConfig } from '../../../providers/index.js';
import { titleModel } from '../../../titles.js';
import { isLocalBaseUrl } from '../../../model-caps.js';
import {
  ENHANCE_DEFAULT_TIMEOUT_MS,
  ENHANCE_NO_KEY_ERROR,
  ENHANCE_USAGE_REASON,
  sanitizeEnhanceInput,
  enhancePrompt,
  createEnhanceLimiter,
} from '../../../prompt-enhance.js';

// 每进程一个限流器：并发 ≤2 + 每分钟 ≤10 次（审计 §6.2）。deps.enhanceLimiter 仅供单测注入。
const ENHANCE_LIMITER = createEnhanceLimiter();

/**
 * 杂项域路由。命中返回 true，未命中返回 false。
 * @param {{req:any,res:any,method:any,p:any,url:any}} ctx
 * @param {any} deps
 * @param {{json:any,readBody:any,MAX_API_BODY:any}} shared
 */
export async function handle({ req, res, method, p, url }, deps, shared) {
  const { json, readBody, MAX_API_BODY } = shared;
  const { tasks, refs, MAX_CONCURRENT, handleChat, pruneTasks, srvlog } = deps;

  if (method === 'POST' && p === '/api/chat') {
    // 质检 S2：inflight 计数绑定请求生命周期（进入 ++ / 结束 --）。
    // 此前检查发生在 readBody 之前且占位即删，多请求可同时卡在 readBody 后批量登记 → 瞬时超并发
    refs.inflight += 1;
    if (refs.inflight > MAX_CONCURRENT) {
      refs.inflight -= 1;
      return json(res, 429, { error: `并发任务已达上限（${MAX_CONCURRENT}），请等待任务完成或中断` });
    }
    // v0.11.0（安全审计 #7 / P2）：**先读请求体，再写 SSE 头**。
    // 旧顺序是先 writeHead(200, text/event-stream) 再 readBody：于是坏 JSON、41MB 超限、
    // 上传超时全都已经以 200 开流，只能往 SSE 里塞一条 error 帧——readBody 里的 400/413/408
    // 状态码整段失效，客户端/网关看到的是"成功"。现在错误走真正的 JSON 400/413/408。
    let body;
    try {
      // chat 保留默认 40MB 上限（附件 base64 可达 ~26MB）；普通 JSON 接口才用 MAX_API_BODY=1MB
      body = await readBody(req);
    } catch (/** @type {any} */ e) {
      refs.inflight -= 1;
      const status = Number(e?.status) >= 400 ? Number(e.status) : 400;
      return json(res, status, { error: String(e?.message || e) });
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    /**
     * M-03（v0.6.28 审计）：路由层是覆盖整个聊天生命周期的**最外层边界**。
     * handleChat 在任务注册后立刻把幂等 finishChat 挂到 entry.finish；这里在 catch/finally
     * 统一调用它——即使 handleChat 在早期 await 抛出、绕过它自己的收尾，也不会留下
     * 假 running / 忙状态 / 未清的 5s 计时器 / 未释放的会话 claim。
     * @param {any} [error]
     * @returns {boolean} 是否找到并调用了任务收尾
     */
    const finishChatForResponse = (error) => {
      let hit = false;
      for (const entry of tasks.values()) {
        if (entry?.res !== res) continue;
        try {
          if (typeof entry.finish === 'function') {
            hit = true;
            entry.finish(error);
          }
        } catch {}
      }
      return hit;
    };
    try {
      await handleChat(res, body);
    } catch (/** @type {any} */ err) {
      // 兜底（审计：「点发送无反应」根因防护）：handleChat 若把异常直接外抛（理论上不应再发生），
      // 优先走它会话自己的幂等收尾（置 failed / 发 error / 恢复忙状态 / 清计时器与 claim）；
      // 连任务都没注册成功时才退回纯 SSE 错误 + res.end。
      const finished = finishChatForResponse(err);
      if (!finished) {
        try {
          res.write(`data: ${JSON.stringify({ type: 'error', message: '对话失败：' + String(err?.message || err) })}\n\n`);
        } catch {}
        try {
          res.end();
        } catch {}
        pruneTasks();
      }
    } finally {
      // 幂等：正常路径 handleChat 内部已收尾；异常路径 catch 已收尾；这里再叫一次无副作用。
      finishChatForResponse();
      refs.inflight -= 1; // 与请求生命周期绑定：任何退出路径都必须归还并发槽
    }
    return true;
  }

  if (method === 'POST' && p === '/api/permission') {
    const body = await readBody(req, MAX_API_BODY);
    const entry = tasks.get(body.taskId);
    if (!entry || !entry.pendingAsk) return json(res, 409, { error: '没有挂起的权限确认' });
    const pa = entry.pendingAsk;
    // P1 修复（v0.4.6）：必须校验服务端下发、仅经该任务 SSE 流送达的 ask id。
    // 此前只凭 taskId 取 pendingAsk（taskId 是 t1/t2… 顺序号，且 GET /api/tasks 全量列出），
    // 任何能访问 API 的一方都能替他人挂起的确认直接答「允许」，绕过默认 ask 档人工闸门。
    if (!pa.id || String(body.id || '') !== String(pa.id)) {
      return json(res, 403, { error: '权限确认标识不匹配（该确认属于另一个客户端会话）' });
    }
    entry.pendingAsk = null;
    const answer = String(body.answer ?? '');
    if (pa.options && Array.isArray(pa.options)) {
      const opt = pa.options.find((/** @type {any} */ o) => String(o.value) === answer);
      pa.resolve(opt ? opt.value : answer);
    } else {
      pa.resolve(answer);
    }
    json(res, 200, { ok: true });
    return true;
  }

  // v0.6.40：插话（next-step 车道）。鉴权/CSRF 已由 routes/api.js 统一完成，这里只做域分发；
  // 缓冲/上限/SSE 应答的唯一实现在 server.js 的 createSteering（路由层不另写一套判定）。
  if (method === 'POST' && p === '/api/steer') {
    return deps.handleSteer(req, res);
  }

  if (method === 'POST' && p === '/api/abort') {
    const body = await readBody(req, MAX_API_BODY);
    /**
     * 停止一个任务：**必须同时做两件事**——
     *   ① 置中断标志：`abortHandler()`（agent.js 注册的回调：`aborted = true; currentAc?.abort()`）；
     *   ② 解除挂起的权限确认（`pendingAsk`）。
     * 只做 ① 是本次用户实测 bug 的根因：回合正卡在 `await io.ask()` 上时，`aborted` 置真不会让
     * 那个 await 醒来，工具循环要一直等到 ASK_TIMEOUT_MS（120 秒）超时才继续——用户看到的就是
     * 「按停止没反应」，日志里则是连着一串「权限确认超时（120 秒未收到应答）」（见 §138）。
     * 顺序：**先置中断标志、再解除 ask**——`aborted=true` 必须在 ask 的 await 续体被调度前生效，
     * 否则工具按「拒绝」返回后循环会照常发起下一次模型请求（停止＝没停）。
     * 与超时的交互：`pendingAsk.resolve()` 内部会 `clearTimeout(askTimer)`，所以停止**优先于**
     * 120 秒 ask 超时，停止之后不会再冒一条"权限确认超时"的 error。
     * @param {any} entry
     * @returns {{ abortedTurn: boolean, releasedAsk: boolean }}
     */
    const stopTask = (entry) => {
      let abortedTurn = false;
      if (typeof entry?.abortHandler === 'function') {
        try {
          entry.abortHandler();
          abortedTurn = true;
        } catch {}
      }
      let releasedAsk = false;
      if (entry?.pendingAsk) {
        const pa = entry.pendingAsk;
        entry.pendingAsk = null; // 先摘掉引用：await 续体唤醒后不得再看到这个挂起项
        try {
          pa.resolve(''); // 空串 = 拒绝（与超时同一口径：绝不因停止而放行）
          releasedAsk = true;
        } catch {}
      }
      return { abortedTurn, releasedAsk };
    };
    /** @type {any[]} */
    const hits = [];
    let found = true;
    if (body.taskId) {
      const entry = tasks.get(body.taskId);
      if (!entry) found = false;
      else hits.push({ entry, ...stopTask(entry) });
    } else {
      // 未指定任务：中断全部运行中任务
      for (const t of tasks.values()) {
        if (t.status === 'running') hits.push({ entry: t, ...stopTask(t) });
      }
      if (!hits.length) found = false; // 没有运行中的任务可停——别回一个"成功"让前端以为停了
    }
    const stopped = hits.filter((h) => h.abortedTurn).length;
    const releasedAsk = hits.filter((h) => h.releasedAsk).length;
    // 可见反馈（前端点击后必须有东西发生）：停止是用户主动动作，SSE 流里留一句。
    // 特别是「等权限确认时被停止」这条路径——此前的表现是界面完全静默 120 秒。
    for (const h of hits) {
      if (!h.abortedTurn && !h.releasedAsk) continue; // 什么都没有停下就不吹哨（如实）
      try {
        h.entry.send?.({
          type: 'banner',
          text: h.releasedAsk
            ? '■ 已停止本轮：同时解除了挂起的权限确认（按「拒绝」处理，不会放行本次操作）。'
            : '■ 已停止本轮生成。',
        });
      } catch {}
    }
    // 如实回报，便于前端区分「停了」「任务已结束」「没有可停的东西」——不再一律 200 静默。
    json(res, 200, {
      ok: true,
      found,
      stopped,
      releasedAsk,
      status: hits.length === 1 ? hits[0].entry.status : null,
    });
    return true;
  }

  if (method === 'GET' && p === '/api/memory') {
    json(res, 200, { ok: true, content: loadMemory() });
    return true;
  }

  // v0.4.0 Agent Preset：列出可用预设（项目 → 用户 → 内置，同名遮蔽）
  if (method === 'GET' && p === '/api/presets') {
    const workingDir = deps.state?.workingDir || process.cwd();
    json(res, 200, { ok: true, presets: listPresets(workingDir) });
    return true;
  }

  if (method === 'POST' && p === '/api/memory') {
    const body = await readBody(req, MAX_API_BODY);
    if (body.action === 'dedupe') {
      const removed = await dedupeMemoryAsync();
      return json(res, 200, { ok: true, removed });
    }
    if (body.content !== undefined) {
      await writeMemoryAsync(body.content);
      return json(res, 200, { ok: true });
    }
    return json(res, 400, { error: '缺少 content 或 action=dedupe' });
  }

  if (method === 'GET' && p === '/api/cache-stats') {
    const entries = listCacheStats();
    json(res, 200, {
      ok: true,
      summary: summarizeCacheStats(entries),
      breakdown: costBreakdown(),
      guard: costGuardStatus(),
      recent: entries.slice(-10).reverse(),
    });
    return true;
  }

  // —— 版本（v0.14.0 §6.3 / v0.15.0 修复）：Web 帮助菜单「关于」显示用；不造 /api/update，仅只读版本号 ——
  // 优先读进程注入的 MINGDAO_VERSION（桌面壳由 main.js 用 app.getVersion() 注入——打包态 src 在
  // resourcesPath 下，`../../../../package.json` 会解析到 resources/package.json（不存在），v0.14.x 因此
  // 在桌面壳里「关于」恒空；CLI/Web/npm 则无该环境变量，回退读包根 package.json）；两者都取不到返回空串。
  if (method === 'GET' && p === '/api/version') {
    let version = String(process.env.MINGDAO_VERSION || '');
    if (!version) {
      try {
        const pkg = JSON.parse(fs.readFileSync(new URL('../../../../package.json', import.meta.url), 'utf8'));
        version = String(pkg?.version || '');
      } catch {}
    }
    json(res, 200, { ok: true, version });
    return true;
  }

  // —— 增强（优化）提示词（v0.14.0，审计 §6.2）——
  // 鉴权 / CSRF / Host 已由 routes/api.js 统一完成，这里只做：输入校验 → 无 Key 判定 → 限流 →
  // 选辅助模型/provider → 20s 超时 + 客户端断开中止 → 记账 → 返回 { ok:true, text, model }。
  // 只改写文本：不写会话 / 记忆 / 日志正文；应用模式开启时也走普通 provider（不调用 appApi）。
  if (method === 'POST' && p === '/api/enhance-prompt') {
    let body;
    try {
      body = await readBody(req, MAX_API_BODY);
    } catch (/** @type {any} */ e) {
      const status = Number(e?.status) >= 400 ? Number(e.status) : 400;
      return json(res, status, { ok: false, code: 'bad-body', error: String(e?.message || e) });
    }
    const input = sanitizeEnhanceInput(body && body.text);
    if (!input.ok) {
      return json(res, 400, { ok: false, code: input.code || 'bad-input', error: input.error });
    }
    // 模型选择与现有辅助调用同源：路由开启时用 executor，否则用当前模型（titles.js#titleModel）。
    const cfg = deps.cfg || {};
    const model = titleModel(cfg, deps.state?.modelName || cfg.model || '');
    const info = resolveProviderConfig(cfg, model) || {};
    const cm = cfg?.customModels?.[model];
    // 本地/内网端点（或显式 customModels.<名>.local/isLocal）无 Key 也可用；其余无 Key → 503 引导去设置。
    const isLocal = isLocalBaseUrl(info.baseUrl) || cm?.local === true || cm?.isLocal === true;
    if (!info.apiKey && !isLocal) {
      return json(res, 503, { ok: false, code: 'no-key', error: ENHANCE_NO_KEY_ERROR });
    }
    const limiter = deps.enhanceLimiter && typeof deps.enhanceLimiter.acquire === 'function' ? deps.enhanceLimiter : ENHANCE_LIMITER;
    const slot = limiter.acquire();
    if (!slot.ok) {
      try {
        res.setHeader('Retry-After', String(Math.max(1, Math.ceil((Number(slot.retryAfterMs) || 0) / 1000))));
      } catch {}
      return json(res, 429, {
        ok: false,
        code: slot.code || 'rate-limit',
        error: slot.error,
        retryAfterMs: Math.max(0, Number(slot.retryAfterMs) || 0),
      });
    }
    const timeoutMs = Number(deps.enhanceTimeoutMs) > 0 ? Number(deps.enhanceTimeoutMs) : ENHANCE_DEFAULT_TIMEOUT_MS;
    const ac = new AbortController();
    const timer = setTimeout(() => {
      try {
        ac.abort(new Error('enhance-timeout'));
      } catch {}
    }, timeoutMs);
    const onClose = () => {
      if (ac.signal.aborted) return;
      try {
        ac.abort(new Error('client-closed'));
      } catch {}
    };
    try {
      if (req && typeof req.on === 'function') req.on('aborted', onClose);
    } catch {}
    try {
      if (res && typeof res.on === 'function') res.on('close', onClose);
    } catch {}
    try {
      let provider;
      try {
        provider = await helperProvider(cfg, model, deps.provider);
      } catch {
        provider = null;
      }
      if (!provider || typeof provider.chat !== 'function') {
        return json(res, 503, { ok: false, code: 'no-provider', error: '当前模型未配置可用的对话服务，请先到设置检查模型与端点' });
      }
      const result = await enhancePrompt({ text: input.text, provider, model, signal: ac.signal, timeoutMs });
      if (result.ok) {
        // 计费透明：辅助调用照常入账（reason = prompt-enhance），入账失败不影响已拿到的结果。
        try {
          await recordAuxUsageAsync(model, result.usage, ENHANCE_USAGE_REASON, { requestStartAt: result.requestStartAt });
        } catch (err) {
          // v0.15.0（RR-5）：入账失败（磁盘满/锁超时）不影响返回，但留痕（与 app-mode 记账失败同口径）。
          try { srvlog?.(`chat 增强提示词记账失败（warn，不影响返回） ${String((/** @type {any} */ (err))?.message || err)}`); } catch {}
        }
        return json(res, 200, { ok: true, text: result.text, model });
      }
      const code = result.code || 'upstream';
      const status = code === 'timeout' ? 504 : code === 'aborted' ? 499 : code === 'bad-input' ? 400 : code === 'no-provider' ? 503 : 502;
      return json(res, status, { ok: false, code, error: result.error || '优化失败，请重试' });
    } finally {
      clearTimeout(timer);
      try {
        if (req && typeof req.off === 'function') req.off('aborted', onClose);
      } catch {}
      try {
        if (res && typeof res.off === 'function') res.off('close', onClose);
      } catch {}
      limiter.release();
    }
  }

  return false;
}
