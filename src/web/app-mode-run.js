// v0.8.1：WebUI「应用模式」的服务端编排（从 web/server.js 的 handleChat 切出）。
//
// 为什么单独成文件：`test/structure-limits.js` 对 `runWebServer` / `handleChat` 有**只许降不许升**
// 的行数红线（单函数 >500 行即结构债务）。应用模式的收尾/落盘/标题改动约 100 行，直接内联会把
// 两个函数的实测行数顶出基线；切出来后 handleChat 只保留**一行分派**，行为完全等价。
//
// 与 Agent 路径的关系：应用接口的服务端工具（`deepseek_web_search` / `deepseek_read_url`）与
// 客户端工具**不能同时声明**，所以这条路径不经过 `src/agent.js` 的工具循环（该文件一行未改）。
// 一次请求内完成「搜索 → 阅读 → 回答 → 标题」，省掉「模型 → 工具 → 再发一次全上下文」的往返。
//
// 本模块只做编排，不做纯计算（delta→帧、历史裁剪在 `web/app-mode.js`）。
// 与 agent 路径共用：会话 claim（busySessions）、幂等收尾 finishChat()、§3.87 的唯一落盘入口
// appendMessages()、以及会话改名（renameSessionFile）。SSE 帧一律走 `send()`（entry.send）封装，
// 因此 taskId / streamSeq 与既有流完全同款（断线续订/跳号检测不需要第二套编号）。
//
// v0.8.2（T02/T06 接线）：
//   · 拒答（stop_reason:'refusal' / outcome:'refused'）是**撤回**终态：发 `appRefusal` 帧，
//     不发 `done.ok:true`，走唯一失败收尾；v0.14.0（M-04）起 user 消息发请求前已落盘并保留，
//     被撤下的 assistant 正文不落盘；
//   · 发送前跑 `cost-guard` 判据；用量落 `cache-stats`（失败只 warn，绝不影响已产出的回答）。

import { appFrameOf, buildAppMessages, appModelInfoOf, APP_NO_KEY_MESSAGE } from './app-mode.js';
import {
  APP_DEFAULT_MODEL,
  APP_DEFAULT_MAX_TOKENS,
  APP_DEFAULT_TIMEOUT_MS,
  APP_DEFAULT_IDLE_TIMEOUT_MS,
  appLatestReminder,
  streamAppChat,
  withLatestReminder,
} from '../deepseek-app.js';
import { resolveAppProviderConfig } from '../providers/index.js';
import { recordUsageAsync } from '../cachestats.js';
import { checkCostGuard } from '../cost-guard.js';
import { APP_REFUSAL_MESSAGE, appServerToolUseCounts, appUsageRecord } from '../app-protocol.js';

/** 应用模式（Web 未接 Files）不支持图片附件时的固定提示（UI 与服务端同口径）。 */
export const APP_MODE_IMAGE_UNSUPPORTED =
  '应用模式暂不支持图片附件（Web 未接 Files）：请移除图片附件，或关闭应用模式后再发送；文本附件会随本轮消息发送。';

/**
 * M-08：应用模式首轮发给模型的用户正文（纯函数，便于直测）。
 *   · built.persistText 与落盘逐字一致，优先用它（文本附件已拼进正文，见 attachments.js#buildUserContent）；
 *   · built.content 是数组（含 image_url 图片 part）→ 应用模式没有 Files API 路径，**明确拒绝**，
 *     绝不能只用 userMessage 建消息而把附件静默丢掉；
 *   · 无 built / 旧调用方 → 退回 userMessage（无附件行为不变）。
 * @param {any} built
 * @param {any} userMessage
 * @returns {{ok: boolean, text: string, error: string}}
 */
export function appModeUserText(built, userMessage) {
  const b = built && typeof built === 'object' ? built : {};
  const content = b.content;
  if (Array.isArray(content)) {
    const hasImage = content.some((p) => p && (p.type === 'image_url' || p.type === 'image' || p.type === 'input_image'));
    if (hasImage) return { ok: false, text: '', error: APP_MODE_IMAGE_UNSUPPORTED };
  }
  if (typeof b.persistText === 'string' && b.persistText.trim()) return { ok: true, text: b.persistText, error: '' };
  if (typeof content === 'string' && content.trim()) return { ok: true, text: content, error: '' };
  if (Array.isArray(content)) {
    const joined = content
      .map((p) => (p && p.type === 'text' && typeof p.text === 'string' ? p.text : ''))
      .filter(Boolean)
      .join('\n\n');
    if (joined.trim()) return { ok: true, text: joined, error: '' };
  }
  return { ok: true, text: String(userMessage ?? ''), error: '' };
}

/**
 * 执行一轮 WebUI 应用模式对话。调用方（handleChat）负责：已通过 `body.appMode === true &&
 * appModeEnabled(cfg)` 双闸门、已占用会话 claim 并注册好幂等收尾 finishChat。
 *
 * @param {{
 *   cfg: any, body: any, session: any, built: any, userMessage: string, home: string, taskId: string,
 *   send: (obj: any) => void, srvlog: (line: string) => void, entry: any, res: any,
 *   fs: any, path: any,
 *   withSessionLock: (file: any, fn: () => any) => Promise<any>,
 *   appendMessages: (file: any, messages: any[]) => any,
 *   renameSessionFile: (fs: any, pathMod: any, home: any, session: any, title: any) => any,
 *   moveSessionWorkspace: (oldName: string, newName: string) => Promise<any> | any,
 *   claimSessionKey: (key: any) => void,
 *   chatFailure: (message: any, prefix?: any) => any,
 *   finishChat: (cause?: any) => void,
 * }} deps
 * @returns {Promise<void>}
 */
export async function runAppModeChat(deps) {
  const {
    cfg, body, session, built, userMessage, home, taskId, send, srvlog, entry, res,
    fs, path, withSessionLock, appendMessages, renameSessionFile, moveSessionWorkspace, claimSessionKey,
    chatFailure, finishChat,
  } = deps;
  try {
    // v0.13.2（M-08）：首轮附件必须进入应用请求，且必须与落盘一致（文本用 built.persistText，
    // 即已拼入附件内容的正文）；图片无 Files API 路径 → 明确报错，不静默丢弃。
    const appUser = appModeUserText(built, userMessage);
    if (!appUser.ok) {
      entry.status = 'failed';
      entry.durationMs = Date.now() - entry.startedAt;
      srvlog(`chat 应用模式附件被拒绝 ${taskId} ${appUser.error}`);
      send({ type: 'error', message: appUser.error });
      finishChat(chatFailure(appUser.error, ''));
      return;
    }
    // 审计 M-9（v0.11.1）：`resolveAppModel` 会静默把不支持的模型换成 flash；这里拿到回落事实，
    // 用户可见地披露（banner 帧 + done 帧 model 字段），不再只写 srvlog。
    const modelInfo = appModelInfoOf(cfg);
    const appModel = modelInfo.model;
    const appCfg = /** @type {any} */ (cfg?.appApi) || {};
    // v0.12.6（审计 H-03）：应用模式端点**只**由 appApi.baseUrl / MINGDAO_APP_BASEURL / 官方默认根
    // 决定，不再使用 resolveProviderConfig 的 baseUrl（它会被全局 cfg.baseUrl 覆盖 → DeepSeek Key
    // 发往其他服务商）。apiKey 仍按 DeepSeek 凭据解析；端点 origin 不在允许列表时 fail-closed。
    const appProvider = resolveAppProviderConfig(cfg, { model: appModel });
    if (!appProvider.ok) {
      entry.status = 'failed';
      srvlog(`chat 应用模式端点被拒绝 ${taskId} ${appProvider.error}`);
      send({ type: 'error', message: appProvider.error });
      finishChat();
      return;
    }
    const appBaseUrl = String(appProvider.baseUrl || '');
    const appApiKey = String(appProvider.apiKey || '');
    if (!appApiKey) {
      // 与 CLI 同一口径：缺 Key 说明去哪填，而不是把 401 原文丢给用户。
      entry.status = 'failed';
      send({ type: 'error', message: APP_NO_KEY_MESSAGE });
      finishChat();
      return;
    }
    if (modelInfo.fellBack) {
      // 回落是“正常可用但降级”：只提示，不拦截（banner 走既有非阻断通道）。
      srvlog(`chat 应用模式模型回落 ${taskId} ${modelInfo.configured} → ${appModel}`);
      send({
        type: 'banner',
        text: `应用模式仅支持 ${APP_DEFAULT_MODEL}（服务端工具要求），本轮已从 ${modelInfo.configured} 切换；如需该模型请关闭应用模式。`,
      });
    }
    // 发送前的费用护栏（与 Agent 路径同一判据）：日上限超限时**不发请求**并说明原因。
    // 护栏自身读失败/无配置时返回 null（放行）——护栏不得成为聊天的新单点故障。
    try {
      const guard = checkCostGuard(appModel);
      // 超限即拒绝：`block` 档直接拦；`downgrade` 档在应用模式**无法降级**（服务端工具只在
      // flash 家族可用，换模型会 400），所以同样按拒绝处理并把原因说清楚。
      if (guard && (guard.blocked || guard.downgrade)) {
        const base = String(guard.message || '今日费用已达上限，已暂停执行。');
        const message = guard.downgrade ? `${base}（应用模式不支持自动降级，本次请求已拒绝。）` : base;
        entry.status = 'failed';
        entry.durationMs = Date.now() - entry.startedAt;
        srvlog(`chat 应用模式费用护栏拦截 ${taskId} ${message}`);
        send({ type: 'error', message });
        finishChat(chatFailure(message, ''));
        return;
      }
      // 非阻断提示（warn 线 / 无价格数据 / 用量未知）走既有 banner，不拦住回答。
      if (guard && guard.message) send({ type: 'banner', text: String(guard.message) });
    } catch (/** @type {any} */ err) {
      srvlog(`chat 应用模式费用护栏检查失败（忽略，继续）：${String(err?.message || err)}`);
    }
    // 上游请求的 AbortController：客户端断开（res close）→ 中止生成，避免白烧 token。
    // v0.14.0（审计 H-01）：`/api/abort` 只调 `entry.abortHandler`——此前这里只监听 res close、
    // 从未注册 abortHandler，导致 Web 应用模式点「停止」必定返回 stopped:0、上游继续计费。
    // 创建后**立即**注册取消器；finishChat 幂等收尾时会清空 abortHandler。
    // finishChat 幂等，连接关闭后的收尾仍由它统一负责（与 agent 路径同一收尾出口）。
    const appAbort = new AbortController();
    entry.abortHandler = () => {
      try {
        appAbort.abort(new Error('用户停止'));
      } catch { /* 已中止 */ }
    };
    res.on('close', () => {
      try {
        appAbort.abort();
      } catch {}
    });
    srvlog(`chat 应用模式 ${taskId} model=${appModel} search=${body.search === true} think=${body.think === true}`);
    // 历史裁剪：服务端工具路径只发文本消息（tool/system 不进 Messages 请求；文本附件已拼进
    // 首轮正文，图片附件在应用模式被明确拒绝——见上 appModeUserText）。
    // v0.8.2（T04）：assistant 的协议原始块（数组 content）原样深拷贝回传，按完整回合原子裁剪。
    // 审计 H-4（v0.11.1）：官方 latest_reminder 是**一条独立消息**（不是 system 前缀），必须紧贴
    // 本轮 user 之前——`withLatestReminder` 幂等注入，日期取本地时区，地点可选（MINGDAO_APP_LOCATION）。
    // v0.12.1：platform 只接受 App/Web（桌面壳与 CLI = App，浏览器 = Web），由前端 body.platform 指明；
    // 非法/缺失回落 Web。地点仍只取 MINGDAO_APP_LOCATION（绝不猜城市）。
    const reminderChannel = body.platform === 'App' ? 'App' : 'Web';
    const reminder = appLatestReminder({ channel: reminderChannel });
    const appMessages = withLatestReminder(
      buildAppMessages(session.messages, appUser.text, { maxTurns: 8 }),
      reminder,
    );
    // 用量入账（v0.8.2 应用模式记账）：锚定**请求发起时刻**，与 recordUsage 的峰谷价口径一致。
    const requestStartAt = Date.now();
    /** 最近一次应用接口聚合结果（v0.13.0 H-03：供用量入账从中数 server_tool_use 次数）。 */
    /** @type {any} */
    let lastAppResult = null;
    /** @type {any} */
    let lastCostBreakdown = null;
    /**
     * 把应用接口 usage 记进 cache-stats；**失败只 warn**——记账不能吞掉已经产出的回答。
     * @param {any} usage
     */
    const recordAppUsage = async (usage) => {
      // v0.12.6（MDH-M-003）：与 CLI 共用 appUsageRecord——缺 usage / 空对象 / 部分字段都写
      // usageUnknown:true（金额未知，不是 0）；不再在 appUsageToCost 返回 null 时直接 return。
      // v0.13.0（H-03）：带 model + 服务端工具次数 → perf.costBreakdown（token + 搜索/抓取成本；
      // Web 应用模式没有附件上传 → filePages=0）。
      const rec = appUsageRecord(usage, requestStartAt, {
        model: appModel,
        date: new Date(requestStartAt),
        serverToolUse: appServerToolUseCounts(lastAppResult),
        filePages: 0,
      });
      lastCostBreakdown = rec.costBreakdown || null;
      try {
        const written = await recordUsageAsync(appModel, rec.usage, rec.perf);
        if (written && written.ok === false) {
          srvlog(`chat 应用模式用量记账失败（warn，不影响回答） ${taskId} ${written.error || '未知原因'}`);
        }
      } catch (/** @type {any} */ err) {
        srvlog(`chat 应用模式用量记账失败（warn，不影响回答） ${taskId} ${String(err?.message || err)}`);
      }
    };
    /** 拒答撤回帧是否已由 onDelta 发过（同一条拒答只发一次）。 */
    let refusalSent = false;
    // v0.14.0（审计 M-04）：先把本轮 user 消息落盘（与 Agent 路径同一把锁 / 同一个写入口）——
    // 失败 / 拒答 / 停止后刷新会话问题仍在，可编辑重发；成功时只追加 assistant（拒答不写被撤正文）。
    // M-08：落盘必须与**实际发送**的首轮正文逐字一致（文本附件已含在内）。
    /** @type {any} */
    const persistUser = { role: 'user', content: appUser.text };
    await withSessionLock(session.file, () => appendMessages(session.file, [persistUser]));
    // 发送前的审计注释：user 已在发请求前持久化，下面的失败/拒答/停止分支都保留它、不写 assistant。
    const r = await streamAppChat({
      baseUrl: appBaseUrl,
      apiKey: appApiKey,
      model: appModel,
      // 不传 agent 的系统提示：它描述的是客户端工具（本路径没有这些工具，服务端工具与它们互斥）；
      // 与 `mingdao app` 命令同一口径（CLI 也不传 system）。
      system: '',
      messages: appMessages,
      thinking: body.think === true,
      search: body.search === true,
      // 默认值与 config.DEFAULT_APP_API 一致：readUrl/title 默认开，safetyLevel 默认 high。
      readUrl: appCfg.readUrl !== false,
      safetyLevel: appCfg.safetyLevel || 'high',
      title: appCfg.title !== false,
      // v0.14.0（M-01）：默认下发 max_tokens（8192），CLI/Web 同一配置源 appApi.maxTokens。
      maxTokens: Number.isFinite(Number(appCfg.maxTokens)) && Number(appCfg.maxTokens) > 0 ? Number(appCfg.maxTokens) : APP_DEFAULT_MAX_TOKENS,
      // v0.14.0（M-02）：总超时与流空闲超时（appApi 可配；空闲时先发 banner 再中止）。
      timeoutMs: Number.isFinite(Number(appCfg.timeoutMs)) && Number(appCfg.timeoutMs) > 0 ? Number(appCfg.timeoutMs) : APP_DEFAULT_TIMEOUT_MS,
      idleTimeoutMs: Number.isFinite(Number(appCfg.idleTimeoutMs)) && Number(appCfg.idleTimeoutMs) > 0 ? Number(appCfg.idleTimeoutMs) : APP_DEFAULT_IDLE_TIMEOUT_MS,
      onIdle: (/** @type {any} */ info) => {
        const secs = Math.max(1, Math.round(Number(info?.idleTimeoutMs || 0) / 1000));
        send({
          type: 'banner',
          text: `⚠ 应用接口长时间未收到数据（${secs} 秒），已中止本轮；可重试。`,
        });
      },
      onDelta: (/** @type {any} */ d) => {
        const f = appFrameOf(d);
        if (!f) return;
        if (f.type === 'appRefusal') refusalSent = true;
        send(f);
      },
      signal: appAbort.signal,
    });
    lastAppResult = r;
    // v0.14.0（审计 H-01）：用户点「停止」（/api/abort → entry.abortHandler）或断连导致的中止，
    // 不能走失败提示、也不能写 assistant 正文：保留已入账 usage、置 aborted 终态并发 aborted done 帧
    // （前端既有 done.aborted 渲染据此显示「已中止」）；user 消息已在发请求前落盘（M-04）。
    if (appAbort.signal.aborted) {
      await recordAppUsage(r?.usage);
      entry.status = 'aborted';
      entry.durationMs = Date.now() - entry.startedAt;
      srvlog(`chat 应用模式已停止 ${taskId} ${entry.durationMs}ms`);
      send({
        type: 'done',
        ok: false,
        aborted: true,
        session: path.basename(session.file),
        status: 'aborted',
        note: '已停止本轮生成。',
        model: appModel,
        usage: r?.usage,
        durationMs: entry.durationMs,
        ...(lastCostBreakdown ? { costBreakdown: lastCostBreakdown, costComplete: lastCostBreakdown.complete === true } : {}),
      });
      finishChat();
      return;
    }
    // v0.8.2（T02）：拒答是撤回终态——即使传输层还没给出 `outcome`（依赖 T01 落地），
    // `stopReason:'refusal'` 也必须按拒答收尾，绝不能落盘正文/发成功 done。
    const refused = r?.outcome === 'refused' || r?.stopReason === 'refusal';
    if (refused) {
      if (!refusalSent) send({ type: 'appRefusal', message: APP_REFUSAL_MESSAGE });
      // 拒答也是一次真实上游调用：保留 usage 入账（审计需要），但**不落正文**。
      // v0.14.0（M-04）：user 消息已在发请求前落盘（保留问题、可编辑重发）；这里绝不写 assistant 正文。
      await recordAppUsage(r.usage);
      entry.status = 'failed';
      entry.durationMs = Date.now() - entry.startedAt;
      srvlog(`chat 应用模式拒答 ${taskId} 已撤回已流出正文，会话保留 user 消息、不写 assistant ${entry.durationMs}ms`);
      finishChat(chatFailure(APP_REFUSAL_MESSAGE, ''));
      return;
    }
    if (r.ok) {
      // 成功：user 已在发请求前落盘（M-04），这里**只追加** assistant（同一把锁 / 同一个写入口）。
      // 审计 C-1（v0.11.1）：落盘必须是**原始协议块数组**（server_tool_use / web_*_tool_result /
      // thinking / text，含 id / tool_use_id / kind / signature），否则下一轮回放拿不到上一轮读过的
      // 网页内容（官方：丢 server_tool_calls 不报错，但页面静默丢失）。无原始块时才退回纯文本。
      /** @type {any} */
      const persistAssistant = {
        role: 'assistant',
        content: Array.isArray(r.rawBlocks) && r.rawBlocks.length ? r.rawBlocks : (r.text || ''),
      };
      await withSessionLock(session.file, () => appendMessages(session.file, [persistAssistant]));
      // 应用接口在一次请求里顺带返回会话标题：只在会话还是「默认时间戳名」时采用，
      // 绝不覆盖用户自己起的名字（与 Web 自动标题共用 renameSessionFile）。
      if (r.title && /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-/.test(path.basename(session.file))) {
        try {
          const oldName = path.basename(session.file);
          const renamed = renameSessionFile(fs, path, home, session, r.title);
          if (renamed) {
            await moveSessionWorkspace(oldName, path.basename(renamed));
            claimSessionKey(session.file); // 忙锁键随改名迁移（否则新文件名发起的回合不判「忙」）
          }
        } catch {}
      }
      // 成功回合的 usage 落账（cache-stats）；失败只 warn。
      await recordAppUsage(r.usage);
      // v0.14.0（M-01）：`stop_reason:'max_tokens'` 明确标 capped（正文可读，但提示可能不完整）。
      const truncatedByLength = r.truncatedByLength === true || r.stopReason === 'max_tokens';
      entry.status = truncatedByLength ? 'capped' : 'done';
      entry.durationMs = Date.now() - entry.startedAt;
      srvlog('chat 应用模式完成 ' + taskId + ' text=' + String(r.text || '').length + ' status=' + entry.status + ' ' + entry.durationMs + 'ms');
      send({
        type: 'done',
        ok: true,
        session: path.basename(session.file),
        text: r.text || '',
        // 审计 M-9：把**实际使用的**模型回给前端（回落时用户可对照 banner 提示）。
        model: appModel,
        usage: r.usage,
        durationMs: entry.durationMs,
        // v0.14.0（M-01）：前端既有 done 渲染读 `ev.truncated` / `ev.note`（app.js 的 endStatus=capped、
        // 消息下方 warning 行）；`status:'capped'` 供日志/任务面板同口径。
        ...(truncatedByLength
          ? { truncated: true, status: 'capped', note: '达到输出上限，回答可能不完整' }
          : { status: 'done' }),
        // v0.13.0（H-03）：本轮成本明细（token + 搜索/抓取；完整/未知都在 complete/total 里）——
        // UI 运行条/费用明细可直接用，无需再读账本；旧前端忽略未知字段即可。
        ...(lastCostBreakdown ? { costBreakdown: lastCostBreakdown, costComplete: lastCostBreakdown.complete === true } : {}),
      });
      finishChat();
      return;
    }
    // 失败：正文/思考已经通过 onDelta 发完（先发完再报错），这里只补一条错误；
    // v0.14.0（M-04）：user 消息已在发请求前落盘并保留，失败不写 assistant；
    // prefix='' 表示沿用 streamAppChat 的错误原文（不加「对话失败：」前缀，与 CLI 输出同款）。
    // 流内错误也计费（上游可能已跑完一段）：保留 usage 入账，便于审计对账。
    await recordAppUsage(r.usage);
    finishChat(chatFailure(r.error || '应用模式请求失败', ''));
  } catch (/** @type {any} */ err) {
    // 未预期异常：仍走唯一收尾出口（置 failed / 发 error / 释放 claim / 结束响应）。
    finishChat(err);
  }
}
