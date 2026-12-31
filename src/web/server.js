// MingDao WebUI 服务器：零依赖 node:http + SSE。
// 复用 Agent 核心：createAgent + createPermission + createWebIO（io 适配层）。
// 路由：
//   GET  /                 前端单页（src/web/index.html）
//   GET  /api/state        模型/权限/会话列表
//   GET  /api/sessions     会话列表（含预览与相对时间）
//   GET  /api/session?file= 载入会话消息（含 lastEventSeq 基线）
//   GET  /api/events?file=&after= 按游标读会话事件日志（SSE 续订 / 跳号整窗重取）
//   GET  /api/skills       技能列表
//   POST /api/chat         {message, file?} → 运行一轮，SSE 事件流
//   POST /api/permission   {id, answer} → 应答权限确认
//   POST /api/abort        中断当前生成
//   POST /api/steer        {taskId, message} → 插话（下一步边界注入当前轮）
// SSE 事件：banner/text/reasoning/code/tool/toolDenied/todo/usage/ask/steer/error/done

import http from 'node:http';
import { DEFAULT_MODEL } from '../models.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
// 审计 BUG-075：权限确认的等待上限（可用 MINGDAO_ASK_TIMEOUT_MS 覆盖，测试用）
const ASK_TIMEOUT_MS = Number(process.env.MINGDAO_ASK_TIMEOUT_MS) || 120000;
import { createLogWriter } from '../log-writer.js';
import { createApiDispatch } from './routes/api.js';
import { ensureHome, loadConfig, saveConfig, mingdaoHome } from '../config.js';
import { setStoredKey, removeStoredKey, getStoredKey, maskKey } from '../credentials.js';
import { availableModels, fetchProviderModels, providerHasKey, probeEndpoint, adaptiveTimeouts, probeMemoUsable } from '../model-discovery.js';
import { isLocalBaseUrl, resolveModelCaps } from '../model-caps.js';
import { createProvider, resolveProviderConfig, helperProvider, resolveVisionSupport, setLocalQueueObserver } from '../providers/index.js';
// v0.7.0 §1.5：访问控制判定与 Provider 缓存从本文件切出（行为不变）。
import { isLoopbackHost, resolveWebToken, extractRequestToken, resolveAuthDecision, isTrustedHost, authStartupNotice } from './auth.js';
import { createProviderCache } from './provider-cache.js';
import { MODELS, modelPreset, PROVIDERS } from '../models.js';
import { routeTask, routingConfig } from '../routing.js';
import { buildUserContent, documentAppModeGate, visionUnsupportedError } from './attachments.js';
// v0.8.1：应用模式（联网搜索 / 深度思考 / 阅读链接）——纯映射/裁剪 + 服务端编排各一模块。
// v0.12.6（MDH-M-001）：状态接口与 chat 入口共用 resolveAppGate 单一闸门（硬总开关语义）。
import { resolveAppGate, appApiSettingsOf } from './app-mode.js';
import { runAppModeChat } from './app-mode-run.js';
// v0.14.0（审计 M-11）：应用模式 Web Files 的真实上传/删除实现（由 runAppModeChat 注入，可单测替换）。
import { uploadAppFile, deleteAppFile } from '../deepseek-app.js';
// v0.14.0（审计 H-02）：跨模式协议投影——应用模式写入的 Anthropic 块数组在 Agent 请求边界转纯文本。
import { projectHistoryForAgentWithRestore } from './app-projection.js';
// v0.11.0 §9：断连监听 / await 边界检查 / 会话 claim 生命周期收进独立模块（行数回收，行为不变）。
import { attachClientDisconnect, createSessionClaim } from './chat-lifecycle.js';
import { MAX_CONCURRENT, SECURITY_HEADERS } from './constants.js';
// v0.6.13（A）：进度行文案与 Agent 共用同一份纯函数（口径不漂移）
import { createAgent, formatTurnProgress } from '../agent.js';
import { createPermission } from '../permissions.js';
import { isPrivateHost as sharedIsPrivateHost, isMetadataHost, resolveHostGuarded } from '../ssrf-guard.js';
import { buildSystemPrompt } from '../prompts.js';
import { loadProjectMemory, loadProjectMemoryEntries, retrieveRelevant, extractAndAppendProjectMemory } from '../memory.js';
import { saveTaskStateMergeAsync, clearTaskState, loadTaskState, resumePrompt, checkpointHint } from '../task-state.js';
import { createWebIO } from './web-io.js';
// v0.6.40：插话的纯语义（上限/字节口径/全量取走）与前端共用同一份实现，避免服务端另写一套。
import { enqueueSteer, drainSteer, STEER_MAX, STEER_TEXT_MAX } from './viewmodel.js';
import { installPipeGuards } from '../proc.js';
import { installProcessGuards } from '../process-guards.js';
import { startMcpServers } from '../mcp.js';
import {
  createSession,
  listSessions,
  loadSessionAsync,
  appendMessages,
  rewriteSession,
  sessionPreview,
  relativeTime,
  searchSessions,
} from '../session.js';
import { listSkills, tamperedSkillNames } from '../skills.js';
import { libraryList, installSkill, uninstallSkill, installedUserSkillNames } from '../skill-lib.js';
import { detectSandbox } from '../tools/bash.js';
import { generateTitle, renameSessionFile, titleModel, sanitizeTitle } from '../titles.js';
import {
  addSchedule,
  listSchedules,
  removeSchedule,
  pauseSchedule,
  resumeSchedule,
  chainSchedules,
  reconcileSchedules,
} from '../schedule.js';
import { enableAutostart, disableAutostart, autostartStatus } from '../autostart.js';
import { currentWorkspace, workspaceForDir, listWorkspaces, addWorkspace, removeWorkspace, renameWorkspace, setWorkspaceDir, workspacePath, touchWorkspace, getSessionWorkspace, setSessionWorkspace, removeSessionWorkspace, moveSessionWorkspace } from '../workspace.js';
import { loadMemory, writeMemory, dedupeMemory } from '../memory.js';
import { recordUsageAsync, listCacheStats, summarizeCacheStats, costBreakdown } from '../cachestats.js';
import { PRICE_DATA_AS_OF } from '../pricing.js';
import { costGuardStatus } from '../cost-guard.js';
import { presetList, buildPreset } from '../mcp-presets.js';
// v0.6.12：resolveTurnPermission() 需要预设反提权判定——改为静态导入（该模块本就无副作用，
// 域路由 /api/presets 也在用它；动态导入留在别处只是为了少加载，这里必须能同步取到）。
import { presetPermissionOverride } from '../presets.js';
// v0.13.0（M-02 报告1）：显式权限「不得靠请求体提升到 auto」的单一判定——chat / config / schedule 共用。
import { PERMISSION_MODES, permissionModeOf, resolveExplicitPermission } from './permission-gate.js';
import { syncStatus, syncLogin, syncLogout, syncPush, syncPull, syncRemoteList, maybeAutoSync, syncChangePassword, syncShareCreate, syncShareList, syncShareAccept, syncShareRevoke, listSyncConflicts, resolveSyncConflict } from '../sync.js';

const INDEX_HTML = path.join(path.dirname(fileURLToPath(import.meta.url)), 'index.html');

// v0.6.23（§3.87）：Web 落盘**不再自建 stamp**——ts 的唯一补齐点是 `src/session.js` 的
// `appendMessages()`（CLI / REPL / 调度 / Web 共用）；下面两处 chat 落盘都只调它，不引入第二套时间来源。

/** 合法权限模式与提权判定统一由 ./permission-gate.js 提供（chat / config / schedule 同一口径）。 */
/** 各档位的"会发生什么"人话说明（可见说明与前端提示共用同一份文案）。 */
const PERM_HINT = /** @type {Record<string, string>} */ ({
  ask: '写文件 / 执行命令前逐次确认',
  auto: '不再逐次确认，工具直接执行',
  readonly: '仅只读工具直接放行，其余逐次询问是否本次放行',
});
/**
 * v0.6.19 §3.76（P2）：设置项「默认值」列的只读数据源。
 *
 * 为什么放在这一层：`/api/state` 的响应体由 `routes/domains/config.js` 组装，本轮允许的后端改动面
 * 只有本文件；这里按路径补一个**纯只读**字段（不参与任何判定、不写入 config.json）。
 * 字段与 `src/config.js` 的内置默认表保持同一口径：
 *   permission=ask / sandbox=off / routing=false / contextBudget=128000 /
 *   timeout 未设置（= 按模型自适应）/ autostart=false / notify=true。
 * 前端把它显示在设置项的「默认」列；读不到时前端有同值兜底（诚实标注来源）。
 * @type {Readonly<Record<string, any>>}
 */
const SETTING_DEFAULTS = Object.freeze({
  permission: 'ask',
  sandbox: 'off',
  routing: false,
  contextBudget: 128000,
  timeout: Object.freeze({ firstTokenMs: null, streamIdleMs: null, totalMs: null }),
  autostart: false,
  notify: true,
  reasoningEffort: 'high',
  theme: 'system',
  language: 'auto',
});
/**
 * v0.6.17 §3.64：`resolveTurnPermission().source` → 账本 `run.start.permissionSource`。
 * 两套名字必须分开：`webui` 是「本模块内部从哪来」的措辞（既有测试与 banner 都依赖它），
 * 账本枚举是跨入口的公共契约，显式选择统一叫 `explicit`（CLI/调度同样适用）。
 * 这里是唯一的翻译点——不要在别处再写一份映射。
 */
const LEDGER_PERMISSION_SOURCE = /** @type {Record<string, string>} */ ({ webui: 'explicit', preset: 'preset', config: 'config' });

/**
 * 解析「本回合的有效权限」——把"谁说了算"收成**单源纯函数**（v0.6.12，用户实测 bug）。
 *
 * 优先级：**WebUI/CLI 显式选择 > 预设 > config.json**（这段注释在 v0.6.12 之前只是注释，
 * `body.permission` 全文件无人读取：前端把权限只写进 config.json，服务端便分不清
 * "用户此刻选了 auto"与"config.json 里躺着 auto"，预设的 readonly 因此静默压过用户的选择）。
 *
 * 边界（与 v0.4.1 的反提权语义共存，不是替换）：
 *   · **预设不得提权**：预设声明的 permission 比基准更宽松（readonly→ask/auto、ask→auto）时
 *     一律忽略并置 `escalated=true`（调用方据此照旧发那条 ⚠ banner）——有显式选择时基准就是显式选择；
 *   · **用户自己选 auto 是正当的**：显式选择是终值，预设既不能借"更保守"静默压低它，也不能提权；
 *   · 非法/缺失的显式值一律忽略（回落预设/配置），绝不 fail-open。
 *
 * v0.10.1（审计 H-10，已核实成立）：**无令牌（本机信任模式）时请求体不得把权限提升到 auto**。
 * `/api/chat` 的显式 permission 此前是最高优先级且**从不检查 authEnabled**——同机任意进程发一个
 * `{"permission":"auto"}` 就能让 Agent 整轮免确认执行（而 POST /api/config 早就以同一理由 403）。
 * 现在 `authEnabled` 不是 true 且 config.json 本身不是 auto 时，显式 auto **不生效**：回落预设/配置
 * 并把原因写进 banner（`bodyEscalationRefused`）——这是"降级 ask/readonly + 明确说明"，不是静默忽略。
 * `authEnabled` 默认 true：其它调用方（/api/state、纯函数测试）语义不变。
 *
 * @param {{ preset?: any, explicit?: any, configPermission?: any, authEnabled?: boolean }} [input]
 * @returns {{ permission: any, mode: string, source: 'webui'|'preset'|'config', sourceLabel: string,
 *            presetNote: string|null, escalated: boolean, usePresetPermission: boolean, baseMode: string, banner: string }}
 */
export function resolveTurnPermission({ preset = null, explicit = null, configPermission = 'ask', authEnabled = true } = {}) {
  const norm = (/** @type {any} */ v) => {
    const m = v && typeof v === 'object' ? String(v.mode ?? '') : String(v ?? '');
    return PERMISSION_MODES.has(m) ? m : null;
  };
  const explicitModeRaw = PERMISSION_MODES.has(String(explicit)) ? String(explicit) : null;
  const configMode = norm(configPermission) ?? 'ask';
  // v0.10.1 H-10：判定与文案的单一来源是 chatPermissionBodyRejection（纯函数，可单测）。
  // 预设**只能收紧不能提权**（presetPermissionOverride），所以基准取 configMode 已足够。
  const bodyEscalationRefused = chatPermissionBodyRejection({ explicit: explicitModeRaw, authEnabled, baselineMode: configMode });
  const explicitMode = bodyEscalationRefused ? null : explicitModeRaw;
  const declared = preset && preset.permission !== undefined && PERMISSION_MODES.has(String(preset.permission)) ? String(preset.permission) : null;
  const presetName = String(preset?.name ?? '');
  const RANK = /** @type {Record<string, number>} */ ({ readonly: 0, ask: 1, auto: 2 });
  const baseMode = explicitMode ?? configMode;
  /** 单位置结果装配：一切分支都从这里出去，避免"某个分支忘了带 banner/来源" */
  const build = (/** @type {any} */ permission, /** @type {'webui'|'preset'|'config'} */ source, /** @type {string|null} */ presetNote, /** @type {boolean} */ escalated) => {
    const mode = norm(permission) ?? 'ask';
    const sourceLabel =
      source === 'webui' ? 'WebUI 显式选择' : source === 'preset' ? `预设 ${presetName}` : 'config.json';
    // 被拒绝的请求体提权必须在 banner 里说出来（否则用户以为 auto 生效了，实际按 ask/readonly 跑）
    const refusalNote = bodyEscalationRefused ? `；⚠ ${bodyEscalationRefused}` : '';
    return {
      permission,
      mode,
      source,
      sourceLabel,
      presetNote,
      escalated,
      usePresetPermission: source === 'preset',
      baseMode,
      banner: `🔐 本会话权限：${mode}（来源：${sourceLabel}）——${PERM_HINT[mode]}${presetNote ? `；${presetNote}` : ''}${refusalNote}`,
    };
  };
  // ① 显式选择：终值。预设只保留"它想提权"这个信号（安全告警不能因为用户恰好选了更宽的档就消失）
  if (explicitMode) {
    const escalated = Boolean(declared && RANK[declared] > RANK[explicitMode]);
    const presetNote =
      declared && declared !== explicitMode ? `预设 ${presetName} 声明 permission=${declared}，已按你的显式选择 ${explicitMode} 执行` : null;
    // config.json 的**对象形态**（{mode, allow, deny}，docs/CONFIG.md 推荐写法）里的 allow/deny 是
    // 用户自己写的规则，切换档位不能把它们丢掉——只换 mode、其余原样保留（与 presets.js 的
    // presetPermissionOverride "对象进→对象出" 同一纪律；前端 permSel 只发得出 mode 字符串）。
    const permission = configPermission && typeof configPermission === 'object' ? { ...configPermission, mode: explicitMode } : explicitMode;
    return build(permission, 'webui', presetNote, escalated);
  }
  // ② 无显式选择：预设按既有反提权规则生效（或回落 config.json）
  if (!preset || declared === null) return build(configPermission, 'config', null, false);
  const ov = presetPermissionOverride(preset, configPermission);
  if (ov.escalated) return build(ov.permission, 'config', null, true);
  return build(ov.permission, 'preset', null, false);
}

/**
 * v0.10.1（遗留安全批：v0.8.1 自审 H-10，已核实成立）：`POST /api/chat` 请求体**能不能把权限提升到 auto**？
 *
 * 缺陷：`resolveTurnPermission` 把请求体里的显式 `permission` 当最高优先级，而 /api/chat 这条路径
 * **从不检查 authEnabled**。无令牌＝本机信任模式（回环 + 无 token：同机任意进程都能 POST /api/chat
 * 并自行应答权限确认）——于是一个本地进程只需 `{"message":"…","permission":"auto"}` 就能让 Agent
 * 整轮免确认执行 bash/fs 工具。这与 POST /api/config 的既有闸门自相矛盾：config 路径早就写明
 * 「无令牌不得改 auto」并 403（routes/domains/config.js 的 PERMISSION_AUTO_REQUIRES_TOKEN），
 * chat 路径却是敞开的（审计报告 2 的 H-10 / 自审报告的 972、978、990 行证据）。
 *
 * 修法（只收紧）：无令牌 + config.json 本身不是 auto 时，请求体显式 auto **不生效**——
 * 回落预设/配置（降级 ask/readonly）并在 banner 里写明被拒原因；配置路径的语义照旧（403）。
 * 允许 auto 的两条路都是"已授权来源"，不是同机任意进程的临时请求体：
 *   · 配置了访问令牌（authEnabled=true）：请求方必须持有 token 才能走到这里；
 *   · config.json 本来就写着 permission=auto：那是用户写进文件的设置（`baselineMode` 传入），不拦。
 * 纯函数（便于单测）；调用点是 resolveTurnPermission（返回 null 表示允许显式 auto）。
 * @param {{ explicit?: any, authEnabled?: boolean, baselineMode?: string }} [input]
 * @returns {string|null} 拒绝原因（null = 允许请求体中的显式权限）
 */
export function chatPermissionBodyRejection({ explicit = null, authEnabled = false, baselineMode = '' } = {}) {
  // v0.13.0（M-02）：判定一律走 resolveExplicitPermission（与 /api/schedule、/api/config 同一份）；
  // 本函数只负责 chat 的措辞——它拒绝的方式是"降级 + banner 说明"而不是 403。
  if (resolveExplicitPermission({ explicit, authEnabled, baselineMode }).allowed) return null;
  return (
    '未配置访问令牌：本机信任模式下不能通过 /api/chat 请求体把权限提升为 auto' +
    '（同机任意进程都可 POST /api/chat 并自行应答权限确认，等于把确认这道门整个移除）。' +
    '请先启用访问令牌（mingdao web --auth-token <令牌>，或 config.json 的 web.token / 环境变量 MINGDAO_WEB_TOKEN）；' +
    '或在 config.json 里显式写 permission=auto 后重试。'
  );
}

// 供测试/其它模块从 server.js 取用同一份纯函数（实际实现在 ./permission-gate.js）。
export { resolveExplicitPermission, permissionModeOf };

/** @param {any} res @param {any} code @param {any} obj */
function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY_HEADERS });
  res.end(JSON.stringify(obj));
  // 返回 truthy：域路由 `return json(...)` 必须被编排器视为「已处理」——
  // 否则兜底 404 会对已结束的响应二次写入（Node 18 下 write-after-end 未捕获 → 整服务崩溃）
  return true;
}

// ---------------------------------------------------------------------------
// H-01（v0.6.28 审计）：畸形 request-target 的解析必须是**纯函数 + 同步边界内**。
//
// 旧实现把 `new URL(String(req.url || '/'), 'http://localhost')` 直接写在 http 回调里、
// 且在 `dispatch(...).catch(...)` **之外**同步执行。Promise 的 .catch 捕不到它前面的同步异常，
// 源码也没有 uncaughtException 兜底 —— 原始 TCP 发 `GET http://[::1 HTTP/1.1` 即可让整个
// WebUI 进程退出（报告实测 stderr 指向 :1229）。
//
// 现在解析只此一份：非法目标返回 `{ok:false,reason}`，由回调回 400 并关连接；
// 回调整体还套一层同步 try/catch（防御解析之后的其它同步异常）。
// 这里**不**接受代理形式的绝对 URI（`http://host/path`）/ 协议相对 URI（`//host`）/
// 反斜杠（WHATWG URL 会把 `\` 当 `/`，`/\evil.com` 会被解析成另一个主机）/ 控制字符 /
// 超长目标 —— 本服务是 origin server，只应收到 origin-form。
// ---------------------------------------------------------------------------
const MAX_REQUEST_TARGET = 8192;
/**
 * 解析 HTTP request-target（origin-form）。纯函数：不改请求/响应，不读全局状态。
 * @param {any} raw
 * @returns {{ok: true, url: URL} | {ok: false, reason: string}}
 */
export function parseRequestTarget(raw) {
  if (typeof raw !== 'string' || raw === '') return { ok: false, reason: '请求目标为空' };
  if (raw.length > MAX_REQUEST_TARGET) return { ok: false, reason: `请求目标过长（>${MAX_REQUEST_TARGET} 字节）` };
  // 原始控制字符（含 CR/LF/NUL/TAB）不得出现在 request-target 里
  if (/[\u0000-\u001f\u007f]/.test(raw)) return { ok: false, reason: '请求目标含控制字符' };
  // origin-form：必须以单个 '/' 开头；'//' 是协议相对 URI，'\' 会被 URL 解析器当成 '/'
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) {
    return { ok: false, reason: '仅接受 origin-form 请求目标（不以 / 开头或含 // / \\）' };
  }
  let url;
  try {
    url = new URL(raw, 'http://localhost');
  } catch {
    return { ok: false, reason: '请求目标不是合法 URL（IPv6/端口等格式错误）' };
  }
  // 防御性复核：origin-form 不应改变作者/协议（`new URL` 的容错行为不应被信任）
  if (url.protocol !== 'http:' || url.hostname !== 'localhost' || url.port !== '') {
    return { ok: false, reason: '请求目标解析后主机/端口/协议异常' };
  }
  return { ok: true, url };
}

/** 读取请求体。limit 默认 40MB（附件 base64 上限：4×5MB 图片 + 文本）；
 * 普通 JSON 接口必须显式传较小 limit（质检 A4；此前第二参数被忽略 → 1MB 限制形同虚设）。 */
/** @param {any} req @param {number} [limit] */
function readBody(req, limit = 40 * 1024 * 1024) {
  const MAX_BODY = limit; // 附件 base64 上限（4×5MB 图片 + 文本）留余量
  return new Promise((resolve, reject) => {
    /** @type {any[]} */
    const chunks = [];
    let size = 0;
    let settled = false;
    const settle = (/** @type {any} */ fn, /** @type {any} */ v) => {
      if (settled) return;
      settled = true;
      clearTimeout(slowTimer);
      fn(v);
    };
    // 审计 P2-6：慢速连接防护——60s 未传完请求体即断开，防占满 socket
    const slowTimer = setTimeout(() => {
      const err = /** @type {Error & { status?: number }} */ (new Error('请求体上传超时（60s）'));
      err.status = 408;
      req.destroy();
      settle(reject, err);
    }, 60000);
    // P1-6（v0.4.5）：body 上传中断（客户端刷新/abort）时 Node 通常只触发 close 不发 error/end——
    // 此前 close 仅 clearTimeout 不 reject → Promise 永久 pending → /api/chat 的 inflight 槽永久泄漏，
    // 重复 N 次后服务对所有会话 429。close 且未 settle 时 reject（status 499）。
    req.on('close', () => {
      if (!settled) {
        const err = /** @type {Error & { status?: number }} */ (new Error('请求体上传中断（客户端断开）'));
        err.status = 499;
        settle(reject, err);
      }
    });
    req.on('data', (/** @type {any} */ d) => {
      size += d.length;
      if (size > MAX_BODY) {
        const err = /** @type {Error & { status?: number }} */ (new Error(`请求体过大（>${Math.round(MAX_BODY / 1048576)}MB）`));
        err.status = 413;
        // 排空残余数据但保留连接：让上层 catch 返回真 413（此前 destroy 导致客户端只收到连接重置）
        req.pause();
        req.resume();
        settle(reject, err);
        return;
      }
      chunks.push(d);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      try {
        settle(resolve, raw ? JSON.parse(raw) : {});
      } catch (/** @type {any} */ e) {
        // v0.4.7（T21）：非法 JSON 此前被静默当成 {} → 200，且 /api/config 这类会「空 body 也落盘」
        // 的接口会把配置重写一遍；客户端序列化 bug 被完全隐藏。现显式 400。
        e.status = 400;
        e.message = `请求体不是合法 JSON：${String(e.message || '').slice(0, 120)}`;
        settle(reject, e);
      }
    });
    req.on('error', (/** @type {any} */ e) => settle(reject, e));
  });
}

/**
 * v0.16.0（U-IMG）：普通 Agent 模式图片被拒时，把模型发现里**真实可用**的视觉模型名拼进错误文案。
 *
 * `attachments.js#visionUnsupportedError` 只给规则性指引（不硬编码不存在的模型名）；这里有
 * cfg / 模型发现，可以列出当前账号模型列表里检测到的 vision 模型（官方 /v1/models 或内置家族）。
 * 只对「当前模型不支持图片输入」生效；模型发现失败时回退通用指引，绝不因为提示失败改变拒绝语义。
 * @param {string} message
 * @param {any} cfg
 * @param {string} modelName
 * @returns {Promise<string>}
 */
async function attachmentErrorWithVisionHint(message, cfg, modelName) {
  const err = String(message || '');
  if (!/不支持图片输入/.test(err)) return err;
  /** @type {string[]} */
  const names = [];
  try {
    const models = await availableModels(cfg, modelName);
    for (const m of Array.isArray(models) ? models : []) {
      const n = String(/** @type {any} */ (m)?.name || /** @type {any} */ (m)?.id || '').trim();
      if (!n || names.includes(n)) continue;
      if (await resolveVisionSupport(cfg, n)) names.push(n);
    }
  } catch {
    // 模型发现失败（离线/探测超时）：保留通用指引，不阻断拒绝路径
  }
  return visionUnsupportedError(names);
}

// ---------------------------------------------------------------------------
// SSE 帧写入（v0.7.0 §1.1 切片 B1）：**双游标**——本函数只负责流游标，别把两套编号对齐。
//
//   · `streamSeq`（本函数）：**每个 task** 从 1 起的单调帧号，同时写标准 `id: <streamSeq>` 行
//     （EventSource 断线续订的 Last-Event-ID 就是它）。客户端只用它判断「**这条流**有没有漏帧」，
//     发现跳号 → 整窗重取。作用域必须是 task：全局/会话级计数器会让并发任务互相占号，
//     两个都正常的流各自看到"跳号"，检测直接失效。
//   · 事件日志的 seq（`session-events.js`）：**每个会话**跨 task 单调，供 `lastEventSeq` /
//     `GET /api/events?after=` 的事件游标（B2 的事件派生）使用——与 streamSeq 互不推导，
//     客户端**不得**拿 lastEventSeq 去校验帧号。
//   · 帧上既有的 `seq` 字段（toolStart/tool/toolDenied）是**工具卡片配对号**（同一工具调用的
//     开始/完成同号），语义早已存在且被前端消费；本函数不碰它，只新增 `streamSeq`。
//
// 心跳 progress 也走这一个函数——它同样是状态更新，跳号检测不能漏它。
// ---------------------------------------------------------------------------
// v0.7.1（审计报告1 M-6 / 报告2 M-08）：SSE 背压。
// 此前 `res.write(...)` 的返回值被忽略——缓冲区满时仍继续写，慢读客户端会让服务端为单个连接
// 无界缓存 SSE 帧；写入异常也被空 catch 吞掉。现在：
//   · 检查 res.write 返回值：false → 暂停后续写入，等 'drain' 恢复（恢复前积压的帧有界排队）；
//   · 写入异常显式 warn（每连接一次）并停止该连接的后续写入；
//   · 用帧计数做保守上限：积压超过上限即断开慢客户端（客户端按 streamSeq 跳号整窗重取）。
// streamSeq 仍在**每次 send 时单调 +1**，帧格式逐字不变——暂停/断线都不会让序号出现空洞。
export const SSE_MAX_BUFFERED_FRAMES = 128;

/**
 * 为一个 task 创建 SSE 写入器（计数器闭包在该 task 内，`handleChat` 每次请求新建一个）。
 * @param {any} res
 * @param {string} taskId
 * @returns {(obj: any) => void}
 */
export function createSseWriter(res, taskId) {
  let streamSeq = 0;
  let paused = false;   // 上次 res.write 返回 false：暂停后续写入，等 drain
  let stopped = false;  // 写异常 / 背压超限：不再写任何帧
  let warned = false;   // 写异常只 warn 一次
  /** @type {string[]} */
  const queue = [];     // paused 期间积压的帧（有界）

  const stop = (/** @type {string} */ reason) => {
    if (stopped) return;
    stopped = true;
    queue.length = 0;
    if (!warned) {
      warned = true;
      try {
        console.warn(`[MingDao] ⚠ SSE 写入中止（${taskId}）：${reason}`);
      } catch {}
    }
    // 释放慢客户端连接：断线后客户端按 streamSeq 跳号整窗重取。
    try {
      res.end();
    } catch {
      try {
        res.destroy();
      } catch {}
    }
  };

  const writeNow = (/** @type {string} */ frame) => {
    try {
      if (res.write(frame) === false) paused = true;
    } catch (e) {
      const ee = /** @type {any} */ (e);
      stop(`写入异常：${String(ee?.message || ee)}`);
    }
  };

  const flush = () => {
    if (paused || stopped) return;
    while (queue.length && !paused && !stopped) writeNow(/** @type {string} */ (queue.shift()));
  };

  res.on('drain', () => {
    paused = false;
    flush();
  });

  return (obj) => {
    if (stopped) return;
    streamSeq += 1;
    const frame = `id: ${streamSeq}\ndata: ${JSON.stringify({ ...obj, taskId, streamSeq })}\n\n`;
    if (paused) {
      queue.push(frame);
      if (queue.length > SSE_MAX_BUFFERED_FRAMES) stop('背压超限（慢客户端），已断开连接');
      return;
    }
    writeNow(frame);
  };
}

// ---------------------------------------------------------------------------
// 插话（v0.6.40）：生成中 Cmd/Ctrl+Enter → 插入**当前轮**（不是下一轮）。
//
// 每个 task 一份缓冲；agent 在**每个 step 边界**全量 drain 一次，所以此刻 POST 的三条
// 会一起进入下一次请求，而不是一条一步。上限/字节口径复用 viewmodel.js 的纯函数
// （前端 chip 与服务端拒绝同一套判据），本工厂只负责"按 taskId 存取 + HTTP 应答 + SSE 通知"。
// ---------------------------------------------------------------------------
/** 普通 JSON 接口的请求体上限（与 routes/api.js 的 MAX_API_BODY 同值）。 */
const STEER_BODY_LIMIT = 1024 * 1024;

/**
 * 创建插话缓冲与其唯一消费者（放在 runWebServer 内，多个 server 实例互不串味）。
 *
 * @param {{ tasks: Map<string, any>, srvlog?: (line: string) => void }} deps
 * @returns {{
 *   state: {buffers: Map<string, Array<{id:string,text:string,at?:number}>>, seq: number},
 *   handleSteer: (req: any, res: any) => Promise<boolean>,
 *   drain: (taskId: string) => Array<{id:string,text:string,at?:number}>,
 *   clear: (taskId: string) => void,
 * }}
 */
export function createSteering({ tasks, srvlog }) {
  const state = { buffers: new Map(), seq: 0 };
  /** @param {string} taskId */
  const clear = (taskId) => {
    state.buffers.delete(taskId);
  };
  /** @param {string} taskId @returns {Array<{id:string,text:string,at?:number}>} */
  const drain = (taskId) => {
    const list = state.buffers.get(taskId) || [];
    if (!list.length) return [];
    const r = drainSteer(list);
    state.buffers.set(taskId, r.steer);
    return r.taken;
  };
  /** POST /api/steer 的唯一实现（鉴权/CSRF 由 routes/api.js 在域分发之前统一完成）。 */
  const handleSteer = async (/** @type {any} */ req, /** @type {any} */ res) => {
    let body;
    try {
      body = await readBody(req, STEER_BODY_LIMIT);
    } catch (/** @type {any} */ e) {
      return json(res, e?.status || 400, { error: e?.message || '请求体读取失败' });
    }
    const taskId = String(body?.taskId || '');
    const entry = tasks.get(taskId);
    // 只接受**运行中**的任务：已完成的任务保留在 tasks 里 10 分钟只是任务面板历史，
    // 往它的缓冲里写东西永远没人消费（泄漏），而且对用户是"假成功"。
    if (!entry || entry.status !== 'running') {
      return json(res, 404, { error: '任务不存在或已结束（插话只能发给运行中的任务）' });
    }
    state.seq += 1;
    const list = state.buffers.get(taskId) || [];
    const r = enqueueSteer(list, String(body?.message == null ? '' : body.message), 's' + state.seq, Date.now());
    if (!r.ok) {
      if (r.reason === 'too-long') {
        return json(res, 413, { error: `插话过长（上限 ${Math.round(STEER_TEXT_MAX / 1024)}KB，UTF-8 字节）——请拆短或改用排队（Enter）分次发送。` });
      }
      if (r.reason === 'full') {
        return json(res, 429, { error: `插话队列已满（上限 ${STEER_MAX} 条）——等下一步注入后再插，或按 Enter 排队。` });
      }
      return json(res, 400, { error: '插话不能为空。' });
    }
    state.buffers.set(taskId, r.steer);
    const text = r.steer[r.steer.length - 1].text;
    // 入队成功 → 即时应答（queued:true）；真正注入时 agent 还会再推 injected:true。
    try {
      entry.send?.({ type: 'steer', text, queued: true, queuedCount: r.steer.length });
    } catch {}
    srvlog?.(`chat 插话入队 ${taskId} 第 ${r.steer.length} 条（${String(text).length} 字）`);
    return json(res, 200, { ok: true, queued: r.steer.length });
  };
  return { state, handleSteer, drain, clear };
}

/**
 * v0.13.2（报告1 M-12）：`/api/chat` 的**增量消息提交器**。
 *
 * agent 在 step 边界（工具批次完成 / 下一步之前）调用它 → 把 `messages[cursor.n..]` 追加进会话
 * 文件（`appendMessages` 同步双写 message.append 事件）；游标只在**落盘成功后**前移。
 * 与 `onCompact` / 回合末尾的 tail 追加共用同一个 cursor，所以正常回合末尾是幂等空操作，
 * 崩溃时则已留下已完成的 assistant/tool 消息（重启可从会话文件恢复）。
 * @param {any} sessionFile
 * @param {(file: any, fn: any) => Promise<any>} withSessionLock
 * @param {(file: any, messages: any[]) => void} appendMessages
 * @param {{ n: number }} cursor
 * @returns {(messages: any[]) => Promise<void>}
 */
export function createIncrementalMessageCommitter(sessionFile, withSessionLock, appendMessages, cursor) {
  return async (/** @type {any[]} */ messages) => {
    if (!Array.isArray(messages) || messages.length <= cursor.n) return;
    const delta = messages.slice(cursor.n);
    await withSessionLock(sessionFile, () => appendMessages(sessionFile, delta));
    cursor.n = messages.length;
  };
}

// v0.16.0 U-CACHE：`/api/chat` 逐轮记账的分口径辅助（模块级，避免把收尾细节塞进 runWebServer/handleChat）。
// recorded 额外带 `sub` 子账：逐轮已入账的子代理分量（onUsage 第三参）。总账仍由 agent 的 usage 增量决定，
// 子账只用于把「其中有多少来自子代理」写进每条 cache-stats 记录（perf.subagentUsage）。
function makeRecordedUsage() {
  return {
    prompt_tokens: 0, completion_tokens: 0, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 0,
    sub: { prompt_tokens: 0, completion_tokens: 0, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 0, calls: 0 },
  };
}

/** 累计本轮子代理增量；返回该轮记录要带的 perf（无子代理用量 → null，旧契约不变）。 */
function recordSubDelta(/** @type {any} */ recorded, /** @type {any} */ subDelta) {
  const sd = subDelta && typeof subDelta === 'object' ? subDelta : null;
  if (!sd) return null;
  recorded.sub.prompt_tokens += sd.prompt_tokens || 0;
  recorded.sub.completion_tokens += sd.completion_tokens || 0;
  recorded.sub.prompt_cache_hit_tokens += sd.prompt_cache_hit_tokens || 0;
  recorded.sub.prompt_cache_miss_tokens += sd.prompt_cache_miss_tokens || 0;
  recorded.sub.calls += sd.calls || 0;
  const has = (Number(sd.calls) || 0) > 0 || (Number(sd.prompt_tokens) || 0) > 0 || (Number(sd.completion_tokens) || 0) > 0 ||
    (Number(sd.prompt_cache_hit_tokens) || 0) > 0 || (Number(sd.prompt_cache_miss_tokens) || 0) > 0;
  return has ? { subagentUsage: sd } : null;
}

/** 最终补记用的 perf：用「回合子账总量 − 已逐轮入账的子账」覆盖 subagentUsage，避免重复计入。 */
function finalUsagePerf(/** @type {any} */ perf, /** @type {any} */ recorded) {
  if (!perf) return null;
  const total = perf.subagentUsage;
  return {
    ...perf,
    subagentUsage: {
      prompt_tokens: Math.max(0, (total?.prompt_tokens || 0) - (recorded.sub.prompt_tokens || 0)),
      completion_tokens: Math.max(0, (total?.completion_tokens || 0) - (recorded.sub.completion_tokens || 0)),
      prompt_cache_hit_tokens: Math.max(0, (total?.prompt_cache_hit_tokens || 0) - (recorded.sub.prompt_cache_hit_tokens || 0)),
      prompt_cache_miss_tokens: Math.max(0, (total?.prompt_cache_miss_tokens || 0) - (recorded.sub.prompt_cache_miss_tokens || 0)),
      calls: Math.max(0, (total?.calls || 0) - (recorded.sub.calls || 0)),
    },
  };
}

/** @param {{ host?: string, port?: number, authToken?: string|null, onBusy?: (busy: boolean) => void, [key: string]: any }} [opts] */
export async function runWebServer({ host = '127.0.0.1', port = 3820, authToken, onBusy } = {}) {
  // v0.6.2：常驻服务**不能**因日志管道断开而自杀——重新安装为「静默吞掉 EPIPE」策略。
  // CLI 入口默认是 exitOnEpipe:true（那里对方关了管道就该停），走到服务模式必须改回来。
  installPipeGuards({ exitOnEpipe: false });
  // v0.16.0（审计 S-2 / X-2）：长驻 Web 服务的全局 unhandledRejection 护栏——记录 + 计数 + 限频告警，
  // 不退出。只接管 unhandledRejection；uncaughtException 保持 Node 默认（同步崩溃仍退出）。
  // 入口结构断言见 test/process-guards.js（防止后续重构把护栏静默删掉）。
  installProcessGuards({ label: 'web' });
  const home = ensureHome();
  const cfg = loadConfig();
  if (!cfg) {
    console.error('[MingDao] 未初始化配置：请先运行 mingdao init');
    process.exitCode = 1;
    return;
  }
  // v0.6.18 §3.68（P0-4）：/api/state 透出 permissionSource——「生效的权限值」与「这个值是谁定的」
  // 必须成对出现，否则用户看到 permission=auto 仍分不清"我选的 / 预设压的 / config 默认"。
  // 来源只取 resolveTurnPermission 的返回值（经 LEDGER_PERMISSION_SOURCE 翻译成 explicit/preset/config），
  // 不在这里另立一套判定；最近一回合优先，尚未跑过回合时按 config.json 的现状算。
  /** @type {string|null} */
  let lastTurnPermissionSource = null;
  /** @returns {string} */
  const statePermissionSource = () =>
    lastTurnPermissionSource ??
    LEDGER_PERMISSION_SOURCE[resolveTurnPermission({ configPermission: cfg.permission ?? 'ask' }).source] ??
    'config';
  // v0.7.0 §1.5：从 server.js 切出，行为不变——令牌/Host 判定见 web/auth.js（含非回环强制生成令牌的口径）；
  // 401/403 的响应仍由 routes/api.js 唯一写入，这里只把判定接成既有的 deps 形状。
  const { token: webToken, generated: tokenGenerated, authEnabled } = resolveWebToken({ authToken, configToken: cfg?.web?.token, host });
  const tokenMatches = (/** @type {any} */ got) => resolveAuthDecision({ authToken: webToken, headers: got ? { 'x-mingdao-token': String(got) } : {}, isLoopback: isLoopbackHost(host) }).decision === 'ok';
  const requestToken = (/** @type {any} */ req, /** @type {any} */ url) => extractRequestToken({ url, headers: req.headers }).token;
  // Host 白名单（P1-4，防 DNS rebinding）：回环名 + 绑定地址；0.0.0.0 + 令牌时放行任意 Host。
  let boundPort = port;
  const trustedHost = (/** @type {any} */ reqHost) => isTrustedHost({ hostHeader: reqHost, bindHost: host, boundPort, authEnabled });
  let modelName = cfg.model || DEFAULT_MODEL;

  let workingDir = process.cwd(); // 工作空间切换时随之更新（后续会话/工具都跟随新目录）
  const startupCwd = workingDir; // 质检 A3：启动工作目录恒为合法浏览根（工作空间切换后仍可浏览原位）
  // 服务端诊断日志：<mingdao-home>/logs/web-server.log（2MB 滚动，桌面版与 WebUI 共用；
  // append + 按行截断 + 原子替换，与桌面 appLog 同款）。必须定义在 provider 预热之前——
  // 本地端点预检在 getProviderFor 里就要落日志（TDZ：定义在后会 ReferenceError）。
  const srvlog = createLogWriter(path.join(mingdaoHome(), 'logs', 'web-server.log'));
  // v0.7.0 §1.5：从 server.js 切出，行为不变（缓存/指纹/代际/探测备忘见 web/provider-cache.js）。
  const providerRuntime = createProviderCache({
    cfg, log: srvlog, warn: (/** @type {string} */ line) => console.error(line), resolveProviderConfig, createProvider,
    probeEndpoint, probeMemoUsable, adaptiveTimeouts, isLocalBaseUrl, setLocalQueueObserver,
  });
  const { providerCache, invalidateProviderCache, getProviderFor, ensureProbe, provider } = await providerRuntime.start(modelName);
  const undoStore = { backups: new Map() };

  // v0.4.0 契约化：挂载 config.tools 声明式第三方工具（幂等，重启生效）
  {
    const { mountConfigTools } = await import('../tools/index.js');
    const mounted = mountConfigTools(cfg);
    if (mounted.length) console.error(`[MingDao] 🔧 已挂载声明式工具（config.tools）：${mounted.join(', ')}`);
  }

  // v0.5.0 阶段 A：挂载垂域 Pack（工具/约束/提示词段）——启动一次，进程级生效
  {
    const { mountPacks } = await import('../packs.js');
    const packCtx = await mountPacks(cfg, { cwd: process.cwd() });
    // v0.6.0 C3：Web 服务是同进程的出网主体之一（模型调用/技能库），必须同样过闸门
    const { installEgressGate } = await import('../net-guard.js');
    installEgressGate(cfg.net);
    for (const w of packCtx.warnings) console.error(`[MingDao] ⚠ ${w}`);
    if (packCtx.mounted.length) console.error(`[MingDao] 📦 已加载垂域 Pack：${packCtx.mounted.map((p) => `${p.name} v${p.version}`).join(', ')}`);
  }

  // MCP：A2 预热——await 连接（6s 超时）；超时本会话冻结工具集（不再中途注入，保护前缀缓存）
  /** @type {any} */
  let mcpManager = null;
  if (cfg.mcpServers && Object.keys(cfg.mcpServers).length) {
    // 超时后输家 promise 仍在跑：迟到就绪的 manager 立即 stop，防 detached 子进程成孤儿（自查 #2）
    const mcpStartP = startMcpServers(cfg.mcpServers, workingDir, cfg).catch(() => null);
    mcpManager = await Promise.race([
      mcpStartP,
      new Promise((/** @type {any} */ r) => setTimeout(() => r(null), 6000)),
    ]);
    if (!mcpManager) {
      console.error('[MingDao] ⚠ MCP 连接超时（6s）：本会话不注入 MCP 工具（重启 mingdao web 可重试）');
      mcpStartP.then((/** @type {any} */ m) => { if (m) m.stop(); });
    }
  }
  const mcpFacade = {
    toolSchemas: () => (mcpManager ? mcpManager.toolSchemas() : []),
    call: (/** @type {any} */ n, /** @type {any} */ a) => (mcpManager ? mcpManager.call(n, a) : Promise.reject(new Error('MCP 未就绪'))),
    isReadonly: (/** @type {any} */ n) => (mcpManager ? mcpManager.isReadonly(n) : false),
    status: () => (mcpManager ? mcpManager.status() : []),
    stop: () => {
      if (mcpManager) mcpManager.stop();
    },
  };

  // 任务注册表：支持多会话并行——每个任务独立的 SSE 流、权限确认、中断控制
  let inflight = 0; // 质检 S2：在途聊天请求计数（与请求生命周期绑定，防 readBody 期间并发超限）
  const tasks = new Map(); // taskId -> { res, send, abortHandler, pendingAsk, session, startedAt, status, message, durationMs }
  const steering = createSteering({ tasks, srvlog }); // v0.6.40：每任务一份插话缓冲（结束后 clear）
  // v0.4.7（T10）：正在跑回合的会话文件集合——同一会话同一时刻只允许一个回合。
  // 此前 /api/chat 各自 loadSession → 各自推理 → 按完成顺序追加：会话记录会交错
  // （A/B 互相看不到对方的 user 消息、回答归属错乱）；若其中一路触发自动压缩，
  // onCompact 的整文件重写会直接丢掉另一路刚追加的消息。不同会话仍可并行（多任务招牌不变）。
  const busySessions = new Set();
  // 忙状态通知（v0.4.3 network error 修复）：有 running 任务即「忙」——桌面版据此在生成期
  // 防睡眠/防熄屏（macOS 熄屏会中断 Chromium 网络栈导致 SSE 断连）。onBusy 由调用方注入。
  let lastBusy = false;
  function notifyBusy() {
    const busy = [...tasks.values()].some((/** @type {any} */ t) => t.status === 'running');
    if (busy !== lastBusy) {
      lastBusy = busy;
      try {
        onBusy?.(busy);
      } catch {}
    }
  }
  // 会话文件互斥（质检 C1/M3）：同一 session 文件的 append 与 compact 整文件重写必须串行
  const sessionLocks = new Map();
  /** @param {any} file @param {any} fn */
  function withSessionLock(file, fn) {
    const prev = sessionLocks.get(file) || Promise.resolve();
    const next = prev.then(fn, fn);
    // v0.6.30 E1：链尾 = 本环（吞掉结果/异常，只在 settle 后做 GC）。
    // 旧实现每次都无条件 `sessionLocks.delete(file)`：A 完成时会把 **B/C 刚挂上的链**删掉，
    // 于是 A 之后的第 4 个任务（D）看到"无锁"立刻开跑，与仍在途的 B 重叠——同一会话的
    // append 与 compact 整文件重写交错，用户消息被覆盖丢失（第 4 个并发互斥失效）。
    const tail = next.then(
      () => {},
      () => {}
    );
    // 只有"当前链仍是我这一环"时才 delete（比较引用）。若已被后来者替换，说明后面还有人排队，
    // 由最后那一环负责清理；绝不误删别人的链。tail 不会 reject，异常路径也一定走到这里（无泄漏）。
    tail.then(() => {
      if (sessionLocks.get(file) === tail) sessionLocks.delete(file);
    });
    sessionLocks.set(file, tail);
    return next;
  }
  const draftTexts = new Map(); // 质检 A5：草稿按会话维度存储（此前单槽多客户端互相覆盖）
  const sessionMemoryCache = new Map(); // v0.3.0 P0-3：项目记忆「会话内快照」——同一会话系统提示恒定（保前缀缓存）
  // v0.6.12：本会话**已播报过的**有效权限（`mode|source`），用于"会话开始说一次、档位变了再说一次"。
  // 放在这里而不是模块级：同一进程多次 runWebServer（测试/嵌入）不互相串味。
  const permissionNotices = new Map();

  // —— SSRF 防护（质检 S1）：远端地址校验 ——
  // v0.4.6 P1：本文件的 isPrivateHost 副本已删除，改用单一实现。
  // 副本只识别 `::ffff:` + 点分四段，而 URL 解析器会把该形态规范化成十六进制
  // （[::ffff:127.0.0.1] → [::ffff:7f00:1]），副本判为公网 → 私网目标放行。
  // v0.6.7（报告 1 M-14①「同一规则多份实现」）：判定本身也搬到了 ssrf-guard.js——
  // 这里只保留"什么场景该判"（对外监听才判、元数据无条件判），不再自己写一份解析逻辑。
  const isPrivateHost = (/** @type {any} */ h) => sharedIsPrivateHost(h);
  /** @param {any} raw */
  async function validateRemoteUrl(raw) {
    let u;
    try {
      u = new URL(String(raw));
    } catch {
      return { error: '地址必须是合法的 http(s) URL' };
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { error: '仅支持 http/https 地址' };
    // v0.6.3（P1-8）：云元数据端点**无条件拒绝**——它不在"本机可信模型服务"那一类里，
    // 因此回环绑定与 web.allowPrivateEndpoints 都不放行（原实现把整段校验都跳过了）。
    if (isMetadataHost(String(u.hostname || ''))) {
      return { error: `拒绝访问云元数据端点（${u.hostname}）——SSRF 防护，此地址无任何放行开关` };
    }
    // 威胁模型：本机回环绑定时（默认/桌面版），本机模型服务（如 Ollama）属可信场景，放行；
    // 对外监听（0.0.0.0）时拒绝私网目标——除非显式 allowPrivateEndpoints。
    // 域名目标：解析后逐条校验（防 DNS 重绑定把域名指向内网绕过字面量检查）。
    const serverBoundLocal = isLoopbackHost(host);
    if (!cfg.web?.allowPrivateEndpoints && !serverBoundLocal) {
      const h = String(u.hostname || '').toLowerCase();
      // v0.6.7：判定与 DNS 复检统一走 ssrf-guard.js（单一来源），并且**解析失败即拒绝**——
      // 此前这里是「DNS 解析失败：保持放行」，与 safe-fetch 的 fail-closed 口径相反。
      // 注意这里不接受 allowPrivate：本分支的前提就是"服务已对外监听"，私网目标必须拒。
      const v = await resolveHostGuarded(h, { allowPrivate: false });
      if (v.blocked) {
        return { error: `${String(v.reason).replace(/——SSRF 防护。$/, '')}——服务已对外监听，如确需连接可信内网服务，请在 config.json 设 web.allowPrivateEndpoints: true` };
      }
    }
    return { ok: true };
  }

  function pruneTasks() {
    // 质检 L3：完成条目 10 分钟后或总量超 60 时清理（任务面板展示最近完成历史），
    // 持留的 res/闭包随条目一并释放；运行中任务不受影响
    const cutoff = Date.now() - 10 * 60 * 1000;
    for (const [id, t] of tasks) {
      if (t.status !== 'running' && t.startedAt && Date.now() - (t.durationMs || 0) - t.startedAt > 0) {
        // startedAt+durationMs 为完成时刻
        if (t.startedAt + (t.durationMs || 0) < cutoff) tasks.delete(id);
      }
    }
    if (tasks.size > 60) {
      for (const [id, t] of tasks) {
        if (t.status !== 'running') tasks.delete(id);
        if (tasks.size <= 30) break;
      }
    }
  }

  /** @param {any} res @param {any} body */
  async function handleChat(res, body) {
    // v0.4.7（T2）：taskId 改为不可枚举的随机值。此前是 t1/t2/… 的顺序号，配合
    // GET /api/tasks 的全量列举，任何持有同一 token 的一方都能枚举并中断他人任务。
    // 顺序号虽不是漏洞根因（根因见下），但把它改成随机值可消除「盲猜」这一层。
    // 说明：共享 token 场景下**没有**每客户端隔离——`/api/tasks` 仍会列出同一 token 下的全部任务。
    // 完整的每客户端作用域需要引入客户端 cookie 作用域语义（产品决策，见 docs/internal/AUDIT-v0.4.6.md T2）。
    const taskId = `t${crypto.randomBytes(8).toString('hex')}`;
    const entry = /** @type {any} */ ({ res, send: null, abortHandler: null, pendingAsk: null, session: null, startedAt: Date.now(), status: 'running', message: '', durationMs: 0 });
    // M-03（v0.6.28 审计）：任务一旦注册就拥有**幂等收尾** finishChat()。
    //
    // 旧实现的收尾（清计时器/挂起确认、释放会话 claim、置终态、notifyBusy、res.end、prune）
    // 只写在 `agent.runTurn` 外层那一个 finally 里；而任务注册之后、走到那个 finally 之前还有
    // resolveVisionSupport / 自动路由 / setSessionWorkspace / 会话落盘 / Provider 创建等多个 await。
    // 这些早期异常会直接跳到 routes/domains/misc.js 的外层兜底，兜底只发一条 SSE error + res.end
    // + pruneTasks()，于是 /api/tasks 永远显示 running、onBusy 停在 true、5s 进度计时器继续跑。
    //
    // 现在把收尾收敛成**唯一函数**：所有早退分支（附件错误、会话忙、Provider 不可用、意外异常）
    // 与主路径 finally 都调它；重复调用由 finished 保证无副作用。entry.finish 同时暴露给路由层
    // 的 try/catch/finally（misc.js）作为最后一道边界——即使这里再冒出未预期异常，也不会漏收尾。
    let progressTimer = /** @type {any} */ (null);
    let finished = false;
    /** @type {() => void} */
    let releaseSessionClaim = () => {};
    /** 显式早退分支的错误载体：prefix 为 '' 表示沿用该分支既有的用户可见文案（不加「对话失败：」）。 */
    const chatFailure = (/** @type {any} */ message, /** @type {any} */ prefix = '') => ({ __chatFailure: true, message: String(message ?? ''), prefix: String(prefix) });
    /** @param {any} [cause] */
    const finishChat = (cause) => {
      if (finished) return;
      finished = true;
      // ① 计时器 / 挂起确认 / 中止回调
      if (progressTimer) {
        try {
          clearInterval(progressTimer);
        } catch {}
        progressTimer = null;
      }
      if (entry.pendingAsk) {
        try {
          entry.pendingAsk.resolve('');
        } catch {}
        entry.pendingAsk = null;
      }
      entry.abortHandler = null;
      // ② 释放会话 claim（未占用时是 no-op；重复调用由模块内部的 released 防抖）
      try {
        releaseSessionClaim();
      } catch {}
      // ③ 终态与耗时（正常路径调用方已先置 done/aborted/stalled/capped）
      let message = '';
      let prefix = '';
      if (cause) {
        const explicit = Boolean(cause && typeof cause === 'object' && cause.__chatFailure === true);
        message = explicit ? String(cause.message ?? '') : String(cause?.message || cause);
        prefix = explicit ? String(cause.prefix ?? '') : '对话失败：';
        entry.status = 'failed';
      } else if (entry.status === 'running') {
        // 防御：没有任何结局却被收尾 —— 绝不留假 running
        entry.status = 'failed';
        message = '任务在未完成时结束（内部收尾兜底）';
        prefix = '对话失败：';
      }
      entry.durationMs = Date.now() - entry.startedAt;
      // ④ 忙状态（必须在置终态之后：notifyBusy 按 status==='running' 计算）
      notifyBusy();
      // ⑤ 错误事件（结束响应之前；send 已清空时直接写 res，保证客户端一定看到 error）
      if (message) {
        try {
          if (entry.send) entry.send({ type: 'error', message: prefix + message });
          else res.write(`data: ${JSON.stringify({ type: 'error', message: prefix + message, taskId })}\n\n`);
        } catch {}
      }
      // ⑥ 结束响应
      try {
        res.end();
      } catch {}
      // ⑦ prune + 释放闭包（插话缓冲随任务结束清掉，避免 Map 随会话数无限增长）
      entry.send = null;
      steering.clear(taskId);
      try {
        pruneTasks();
      } catch {}
      srvlog('chat 收尾 ' + taskId + ' status=' + entry.status + ' 耗时=' + entry.durationMs + 'ms' + (message ? ' 错误=' + message : ''));
    };
    srvlog('chat 开始 ' + taskId + ' session=' + (body.file || '新会话') + ' 消息长度=' + String(body.message || '').length);
    tasks.set(taskId, entry);
    notifyBusy(); // 进入 running → 忙
    // v0.11.0（安全审计 #9）：断连监听必须在 tasks.set 之后**立刻**挂上（预检/RST 窗口的幽灵回合），
    // 断连后每个 await 边界收手——状态机见 web/chat-lifecycle.js（行为与切分前逐字一致）。
    const ensureLive = attachClientDisconnect({
      res, entry, taskId, log: srvlog, onBusyChanged: notifyBusy, prune: pruneTasks, finish: finishChat, failure: chatFailure,
    });
    // 每帧带 streamSeq/id（切片 B1）：流游标随本 task 新建，两个并发请求互不占号。
    const send = createSseWriter(res, taskId);
    entry.send = send;
    entry.finish = finishChat; // 路由层最外层 try/catch/finally 的入口（见 routes/domains/misc.js）
    // 进度心跳（审计：长时间健康生成的可感知性——模型持续输出工具参数期间可能长时间
    // 无任何 SSE 事件，界面看似卡死；每 8 秒发一次 progress，前端实时显示已工作时长/步数，
    // 同时充当客户端无活动看门狗的活动源）
    //
    // v0.6.13（A / 真机实测：本地 35B 审计回合跑了 4+ 小时、web-server.log 零行）：
    //   · SSE 心跳照旧 5s 一次，但**日志必须定期留痕**（30s 一行）——否则"在跑"与"卡死"
    //     在事后取证时完全无法区分（本次现场就是如此：日志只有"chat 开始"一行）。
    //   · 首帧时延（TTFT）与发送前规模预告各留一行：本地模型 prefill 是几十分钟级的事件，
    //     它必须自己说话，而不是等用户来问"是不是死了"。
    let lastProgressLogAt = 0;
    let forecastLogged = false;
    let ttftLogged = false;
    // v0.6.13（探针误报修复）：本回合实际用到的预检结论——首帧一到/回合结束就复核它（见下）。
    let probeForTurn = /** @type {any} */ (null);
    let probeRecheckLogged = false;
    /**
     * 预检判"不可达"、但本回合**真的出过首帧** → 写一行复核日志（只写一次）。
     * 这是"探针误报"这件事唯一的自动化证据：真机 web-server.log:799 判不可达、:803 首帧 8.7s
     * （事后只能靠人肉对时间线才能看出来，于是"预检判据有问题"这个结论一直没人能得出）。
     * 判据取 `ttftMs != null`：**收到过首帧 = 端点确实可用**；回合失败/没出首帧时一个字都不写，
     * 否则等于替一次真的"引擎没起来"洗白。
     */
    const logProbeRecheck = () => {
      if (probeRecheckLogged) return;
      if (!probeForTurn || probeForTurn.state !== 'unreachable') return;
      const tp = /** @type {any} */ (io?.turnProgress);
      const ttft = tp?.ttftMs;
      if (ttft == null) return;
      probeRecheckLogged = true;
      srvlog(
        `chat 预检复核 ${taskId} 预检曾判不可达${probeForTurn.reason ? `（reason=${probeForTurn.reason}）` : ''}，` +
          `但本回合实际可用（首帧 ${(ttft / 1000).toFixed(1)}s）——预检判据需复核`
      );
    };
    const logTurnProgress = () => {
      const tp = /** @type {any} */ (io?.turnProgress);
      if (!tp) return;
      if (!forecastLogged && tp.forecast) {
        forecastLogged = true;
        srvlog(`chat 预告 ${taskId} ${String(tp.forecast.text).replace(/\s*\n\s*/g, ' ｜ ')}`);
      }
      if (!ttftLogged && tp.ttftMs != null) {
        ttftLogged = true;
        srvlog(`chat 首帧 ${taskId} ${(tp.ttftMs / 1000).toFixed(1)}s（请求发出→第一帧；本地模型此项直接反映 prefill 快慢）`);
        // v0.6.13（探针误报修复）：预检判"不可达"但本回合**实际可用**——长回合在首帧时就先留一行
        // （短回合不会走到这里的进度心跳，回合结束时还有一次复核，见 logProbeRecheck 的调用点）。
        logProbeRecheck();
      }
      if (Date.now() - lastProgressLogAt < 30000) return;
      lastProgressLogAt = Date.now();
      const seconds = Math.max(1, (Date.now() - entry.startedAt) / 1000);
      const ttftS = tp.ttftMs != null ? tp.ttftMs / 1000 : null;
      const decodeS = ttftS != null ? Math.max(1, seconds - ttftS) : null;
      srvlog(
        `chat 进度 ${taskId} ` +
          formatTurnProgress({
            phase: entry.pendingAsk ? '等待权限确认' : tp.phase,
            elapsedMs: Date.now() - entry.startedAt,
            modelRounds: tp.modelRounds || 0,
            toolCalls: tp.toolCalls || 0,
            toolExecuted: tp.toolExecuted || 0,
            contentChars: tp.contentChars || 0,
            ttftMs: tp.ttftMs ?? null,
            tokensPerSec: decodeS && tp.contentTokens ? tp.contentTokens / decodeS : null,
            pendingTool: tp.pendingTool ? { name: tp.pendingTool.name, ms: Date.now() - tp.pendingTool.startedAt } : null,
            // v0.6.13（问题 3）：等 `task` 子代理时把子代理自己的进度也写进日志——
            // 真机现场只有"正在等待工具 task（已 620s）"，看不出子代理是在干活还是卡死。
            subagent: tp.subagent ?? null,
            // v0.6.15（§3.59）：本地端点因内存压力串行化时，进度行必须写"已串行化"
            localQueue: tp.localQueue ?? null,
          })
      );
    };
    progressTimer = setInterval(() => {
      try {
        const tp = /** @type {any} */ (io?.turnProgress);
        // 质检（静默深度优化）：progress 附带阶段语义与子代理数，客户端顶部常驻活动条据此实时播报
        const phase = entry.pendingAsk ? '等待权限确认' : tp?.phase || (io?._turnActive ? '模型推理中' : '执行工具中');
        const seconds = Math.max(1, (Date.now() - entry.startedAt) / 1000);
        const ttftS = tp?.ttftMs != null ? tp.ttftMs / 1000 : null;
        const decodeS = ttftS != null ? Math.max(1, seconds - ttftS) : null;
        send({
          type: 'progress',
          seconds: Math.round(seconds),
          steps: io?.stats?.().toolCount || 0,
          tasks: io?.stats?.().taskCount || 0,
          phase,
          // v0.6.13（A）：本地模型场景最要紧的几个数（0 次工具调用必须显示为 0，不能省）
          toolCalls: tp?.toolCalls ?? 0,
          modelRounds: tp?.modelRounds ?? 0,
          ttftMs: tp?.ttftMs ?? null,
          lastTtftMs: tp?.lastTtftMs ?? null,
          contentChars: tp?.contentChars ?? 0,
          tokensPerSec: decodeS && tp?.contentTokens ? Number((tp.contentTokens / decodeS).toFixed(1)) : null,
          pendingTool: tp?.pendingTool ? { name: tp.pendingTool.name, ms: Date.now() - tp.pendingTool.startedAt } : null,
          // v0.6.13（问题 3）：正在跑的子代理快照——界面状态条据此显示"子 Agent 已跑 N 轮 / M 次工具调用"
          subagent: tp?.subagent
            ? { label: tp.subagent.label ?? '', modelRounds: tp.subagent.modelRounds ?? 0, toolCalls: tp.subagent.toolCalls ?? 0, ms: tp.subagent.at ? Date.now() - tp.subagent.at : null }
            : null,
          stalled: Boolean(tp?.stalled),
          // v0.6.15（§3.59）：本地端点串行化状态——界面据此显示"已串行化（防内存压力）"
          localQueue: tp?.localQueue ?? null,
        });
      } catch {}
      try {
        logTurnProgress();
      } catch {}
    }, 5000);
    const userMessage = String(body.message ?? '').trim();
    entry.message = (userMessage || '[附件]').slice(0, 40);
    // v0.6.3（下游 Dify 工作流反馈）：门控必须**也咨询自定义 Provider**。
    // 原式只看内置预设与 customModels，于是自定义 Provider（Dify/网关适配器）永远被判不支持图片；
    // 而为了让门控通过去写 customModels，又会把 provider 解析劫持到 openai-compatible 直连
    // （见 providers/index.js 的 isEndpointDeclaration 注释）。现在统一走 resolveVisionSupport。
    const visionSupported = await resolveVisionSupport(cfg, modelName);
    if (!ensureLive()) return;
    // v0.14.0（M-11）应用模式图片走 Files API（不看 Agent vision）；v0.16.0（U-IMG）非图片文档仅应用模式。
    const docGate = documentAppModeGate(body.attachments, body.appMode === true); if (!docGate.ok) { finishChat(chatFailure(docGate.error)); return; }
    const built = buildUserContent(userMessage, body.attachments, visionSupported || body.appMode === true);
    if (built.error) { finishChat(chatFailure(await attachmentErrorWithVisionHint(built.error, cfg, modelName))); return; }

    /** @type {any} */
    let session = null;
    const isNew = !body.file;
    if (body.file) {
      try {
        const loaded = await loadSessionAsync(path.join(home, 'sessions', path.basename(body.file)), cfg);
        if (loaded.messages.length) session = loaded;
      } catch {}
    }
    if (!session) session = createSession(home);
    entry.session = session;

    // v0.4.7（T10）：同一会话串行化——已有回合在跑就直接拒绝并给出引导（不同会话可并行）
    const sessKey = session.file;
    if (busySessions.has(sessKey)) {
      finishChat(chatFailure('该会话已有任务在运行：请等待它完成，或新建会话后再并行（不同会话之间仍可并行）。'));
      return;
    }
    // v0.6.2（自评报告 P2-4）：占位键必须能**随会话改名迁移**（见 web/chat-lifecycle.js）。
    // v0.11.0（#9）：claim **只在回合结束时释放**（finishChat 中的 releaseSessionClaim）——
    // 断连不再直接放锁：onClientClose 只 abort，等 runTurn/早期 await 真正收尾后由 finishChat 放，
    // 否则长回合仍在跑时同会话第二轮会被受理，两个回合并发写同一个会话文件（交错/丢一轮）。
    const sessionClaim = createSessionClaim(busySessions, sessKey);
    releaseSessionClaim = sessionClaim.release;

    // 自动路由（与 CLI 一致）：规划/生成类任务 → planner（大输出），执行类 → executor；
    // 会话粘滞 + 分类缓存（评估 P2-1），路由结果挂在会话对象上（进程内，不落盘）
    let runModel = modelName;
    let routeReason = null;
    if (routingConfig(cfg)) {
      try {
        const route = await routeTask({
          cfg,
          provider,
          currentModel: modelName,
          text: built.persistText || userMessage,
          sticky: session.lastRoute || null,
          sessionStats: session.routeStats || null, // 会话级步数/截断统计（路由升级检测）
        });
        session.lastRoute = route.model;
        if (route.model !== modelName) {
          runModel = route.model;
          routeReason = route.reason;
        }
      } catch {}
    }
    if (!ensureLive()) return;
    if (routeReason) send({ type: 'banner', text: `⤷ 自动路由 → ${runModel}（${routeReason}）` });

    // 会话级工作空间（P3-4）：已记录工作空间的会话固定用自己目录——运行中的任务不受全局切换影响；
    // 新会话/首次继续的旧会话记录当前全局工作空间。全局 workingDir 只决定新会话的默认目录。
    const sessionName = path.basename(session.file);
    const sessionWsDir = getSessionWorkspace(sessionName);
    const taskDir = sessionWsDir || workingDir;
    if (!sessionWsDir) {
      await setSessionWorkspace(sessionName, taskDir, currentWorkspace(workingDir)?.name || null);
    }
    if (!ensureLive()) return;
    // v0.3.0 P0-3：项目记忆会话内快照——本会话全程用同一份快照（前缀稳定），
    // 每轮结束提取的新条目只写文件、不回灌当前会话。
    let projectMemorySnapshot = sessionMemoryCache.get(sessionName);
    if (projectMemorySnapshot === undefined) {
      // v0.3.1 语义检索：用本轮任务（新会话即首条消息）取「相关记忆条目」，而非全量截 4K——
      // 换任务只注入相关记忆、省 token；快照保证同一会话前缀稳定。
      const allEntries = loadProjectMemoryEntries(taskDir);
      const query = String(built.persistText || '');
      projectMemorySnapshot = query ? retrieveRelevant(allEntries, query, 6).join('\n') : loadProjectMemory(taskDir);
      sessionMemoryCache.set(sessionName, projectMemorySnapshot);
      if (sessionMemoryCache.size > 200) {
        const oldest = sessionMemoryCache.keys().next().value;
        sessionMemoryCache.delete(oldest);
      }
    }
    // v0.6.12（用户实测 bug：选了「自动」仍被按只读跑）：**WebUI 的权限选择必须随请求显式传入**。
    // 此前 `#permSel` 只走 POST /api/config（把 permission 写进 config.json），chat 请求体里从不带
    // permission，服务端便无从区分「用户此刻显式择了 auto」与「config.json 里躺着 auto」——
    // 于是一旦勾了 local-audit 预设（声明 permission=readonly），预设就静默压过用户的选择：
    // 每调用一次非只读工具（如 task/todo）都弹「只读模式将拦截 …」。注释里承诺的
    // 「CLI/WebUI 显式 > 预设 > config.json」在这一格是空的（body.permission 全文件无人读取）。
    const explicitPermission = PERMISSION_MODES.has(String(body.permission)) ? String(body.permission) : null;
    // v0.4.0 Agent Preset：body.preset 按会话一次选定（新会话或显式传值）；应用工具白名单/参数覆盖，
    // 系统提示注入预设定制段。预设覆盖优先级：CLI/WebUI 显式 > 预设 > config.json（v0.6.12 起真的成立）。
    let chatPreset = /** @type {any} */ (null);
    let presetBlock = '';
    let chatCfg = cfg;
    let turnPerm = resolveTurnPermission({ explicit: explicitPermission, configPermission: cfg.permission ?? 'ask', authEnabled });
    if (typeof body.preset === 'string' && body.preset) {
      const { loadPreset, presetConfigOverrides, presetSystemBlock } = await import('../presets.js');
      chatPreset = loadPreset(taskDir, body.preset);
      if (chatPreset) {
        // v0.6.15（C）：老名字（local-audit）走到别名时**必须说出来**——改名可以兼容，但不能静默。
        if (chatPreset.aliasedFrom) {
          send({ type: 'banner', text: `ℹ 预设「${chatPreset.aliasedFrom}」已更名为「${chatPreset.name}」（本次已按 ${chatPreset.name} 执行；老名字保留为别名）。` });
          srvlog(`预设别名 ${taskId} ${chatPreset.aliasedFrom} → ${chatPreset.name}`);
        }
        const over = presetConfigOverrides(chatPreset);
        // P0（v0.4.1）：预设 permission 提权防护——不得把 ask/readonly 静默改成 auto
        turnPerm = resolveTurnPermission({ preset: chatPreset, explicit: explicitPermission, configPermission: cfg.permission ?? 'ask', authEnabled });
        if (turnPerm.escalated) {
          send({
            type: 'banner',
            text: `⚠ 预设 "${chatPreset.name}" 声明 permission=${chatPreset.permission} 属提权（当前 ${turnPerm.baseMode}），已忽略并保持 ${turnPerm.mode}。`,
          });
        }
        if (turnPerm.usePresetPermission) over.permission = turnPerm.permission;
        else delete over.permission; // 显式选择最高优先级：预设不得借"更保守"静默压低
        chatCfg = { ...cfg, ...over, presetName: chatPreset.name };
        presetBlock = presetSystemBlock(chatPreset);
      } else {
        // 预设不存在：不静默——banner 告知（前端下拉与磁盘不同步/项目级预设未带入时可见）
        send({ type: 'banner', text: `⚠ 预设 "${String(body.preset)}" 不存在，已按当前配置继续。` });
      }
    }
    // v0.6.12：**无论有没有预设，本回合生效的权限都以 turnPerm 为准**——显式选择在"没勾预设"这一格
    // 同样必须生效（此前 createPermission 读的是 chatCfg.permission，即 config.json 的值）。
    // v0.6.17 §3.64：来源也随 cfg 进账本（`run.start.permissionSource`）。用户那次"选自动却按只读跑"
    // 之所以难自查，一部分原因正是账本只留下生效值、看不出这个值是显式选的还是预设/配置压的。
    chatCfg = { ...chatCfg, permission: turnPerm.permission };
    // 来源单独赋值：上面这一行是 smoke §137 的结构守卫锚点（chatCfg 的 permission 必须单源来自
    // resolveTurnPermission），不要为了少一行把它并进对象字面量。
    chatCfg.permissionSource = LEDGER_PERMISSION_SOURCE[turnPerm.source] ?? null;
    lastTurnPermissionSource = chatCfg.permissionSource; // /api/state.permissionSource（同一来源，不另算）
    // v0.6.12：**把"本会话的有效权限"说出来**。这次用户困惑的根源不是权限算错了，而是
    // 「我选了自动、它按只读跑、而且没有任何一处告诉我」——预设是会话级粘滞的（下拉一直选着），
    // 用户以为换个权限档就覆盖了它。新会话开始与档位变更各说一次，不刷屏。
    const noticeKey = `${turnPerm.mode}|${turnPerm.source}`;
    const prevNotice = permissionNotices.get(sessionName);
    if (prevNotice !== noticeKey) {
      permissionNotices.set(sessionName, noticeKey);
      if (permissionNotices.size > 200) permissionNotices.delete(permissionNotices.keys().next().value);
      // v0.14.0（审计 H-03 建议）：auto 档 + 沙箱 off 时 bash 不经确认即可执行，且能读取宿主可读文件——
      // 同一条权限提示里附上一次可见风险说明（安全边界见 SECURITY.md「Known boundaries」）。
      const riskOn = turnPerm.mode === 'auto' && String(chatCfg.sandbox ?? cfg.sandbox ?? 'off') === 'off';
      send({ type: 'banner', warn: riskOn, text: (prevNotice ? `🔐 本会话权限已变更：${prevNotice.split('|')[0]} → ${turnPerm.mode}（来源：${turnPerm.sourceLabel}）——${PERM_HINT[turnPerm.mode]}` : turnPerm.banner) + (riskOn ? '\n⚠ 自动模式 + 沙箱 off：bash 不经确认即可执行，且能读取宿主可读文件（如 ~/.mingdao 凭证、~/.ssh 私钥）；建议「设置 → 沙箱」选 safe/readonly（需 Linux + bubblewrap；其它平台请改用 ask 档），工作空间用具体项目目录（不要 / 或家目录）。见 SECURITY.md 边界表。' : '') });
    }

    // v0.8.1：应用模式（联网搜索 / 深度思考 / 阅读链接）——独立路径；v0.12.6（MDH-M-001）唯一闸门 resolveAppGate：显式开启但总开关关闭 → 明确失败（不静默走 Agent）。
    { const appGate = resolveAppGate(cfg, body, runModel); if (appGate.run) return await runAppModeChat({ cfg, body, session, built, userMessage, home, taskId, send, srvlog, entry, res, fs, path, withSessionLock, appendMessages, renameSessionFile, moveSessionWorkspace, claimSessionKey: sessionClaim.claim, chatFailure, finishChat, uploadAppFile, deleteAppFile }); if (appGate.requested) { srvlog(`chat 应用模式闸门拒绝 ${taskId} ${appGate.code}`); finishChat(chatFailure(appGate.reason, '')); return; } }
    const systemPrompt = buildSystemPrompt({ workingDir: taskDir, withJournal: body.withJournal === true, projectMemory: projectMemorySnapshot, presetBlock });
    let messages =
      session.messages?.length && session.messages[0]?.role === 'system'
        ? session.messages
        : [{ role: 'system', content: systemPrompt }, ...(session.messages || [])];
    messages[0] = { role: 'system', content: systemPrompt }; // 总是刷新 system（记忆/技能/AGENTS.md 最新）
    // v0.3.0 P0-2：续跑——继续一个有未完成检查点的会话时，先注入进度摘要让模型从断点接着做
    if (!isNew) {
      const ts = loadTaskState(sessionName);
      if (ts && (ts.status === 'cap' || ts.status === 'interrupted')) {
        messages.push({ role: 'user', content: resumePrompt(ts) });
      }
    }
    messages.push({ role: 'user', content: built.content });
    const agentHistory = projectHistoryForAgentWithRestore(messages); messages = agentHistory.messages; // v0.14.0（审计 H-02）：跨模式协议投影——应用模式的 Anthropic 块数组→纯文本，只投影请求副本（磁盘真源与 signature 原样）；restore 供 onCompact；详见 app-projection.js
    // 落盘用文本版（图文数组只发给模型，会话文件保持字符串可渲染）。
    // v0.6.23（§3.87）：ts 由 session.appendMessages 统一补齐（唯一来源）；把落盘对象上的 ts
    // 同步回内存里的这条消息，后续自动压缩整文件重写时才不会把这一轮刚写下的时间冲掉。
    /** @type {any} */
    const persistUser = { role: 'user', content: built.persistText };
    await withSessionLock(session.file, () => appendMessages(session.file, [persistUser]));
    if (!ensureLive()) return;
    {
      const lastUserMsg = messages[messages.length - 1];
      if (lastUserMsg && typeof lastUserMsg === 'object' && !lastUserMsg.ts && persistUser.ts) lastUserMsg.ts = persistUser.ts;
    }
    const persisted = { n: messages.length }; // v0.13.2（M-12）：增量提交游标——step 边界钩子 / onCompact / 末尾 tail 共用

    // 权限/选择类交互：发 ask 事件（带 taskId），等待 POST /api/permission 应答
    const askHandler = (/** @type {any} */ { question, hidden, options, label, confirm }) =>
      new Promise((resolve) => {
        // P1 修复（v0.4.6）：ask id 必须是不可猜测的随机值，且服务端在应答时校验它——
        // 此前用 Math.random().toString(36) 且 /api/permission 从不核对 id，导致任何能访问
        // API 的一方（局域网共享 token、或回环下的本机进程）只要知道可枚举的 taskId，
        // 就能替他人的挂起确认直接答「允许」，把默认 ask 档这道唯一的人工闸门整个绕过。
        const id = crypto.randomBytes(16).toString('hex');
        // 审计 BUG-075：挂起的确认**必须有超时**。此前前端 POST /api/permission 失败（网络抖动、
        // 页面被关、事件丢包）时 `entry.pendingAsk` 会一直挂着，回合永久停在"等待权限确认"，
        // 用户既看不到错误也无法继续（实测 1.5s 仍未 settle，且没有任何超时机制）。
        // 超时按 **拒绝** 处理（绝不因超时而放行），并清掉挂起项 + 明确告知。
        const askTimer = setTimeout(() => {
          if (entry.pendingAsk?.id !== id) return; // 已被应答/已中止：什么都不做
          entry.pendingAsk = null;
          send({ type: 'error', message: '权限确认超时（120 秒未收到应答），本次操作按「拒绝」处理。请重新发送上一条消息。' });
          resolve('');
        }, ASK_TIMEOUT_MS);
        entry.pendingAsk = { id, options: options || null, resolve: (/** @type {any} */ v) => {
          clearTimeout(askTimer);
          resolve(v);
        } };
        send({
          type: 'ask',
          id,
          question: question ?? label ?? '',
          options: options ? options.map((/** @type {any} */ o) => ({ value: o.value, label: o.label })) : null,
          confirm: Boolean(confirm ?? !options),
          hidden: Boolean(hidden),
        });
      });

    const io = /** @type {any} */ (createWebIO({
      send,
      askHandler,
      setAbortHandler: (/** @type {any} */ fn) => {
        entry.abortHandler = fn;
      },
    }));
    const permission = createPermission(chatCfg.permission ?? 'ask', io);
    let providerNow;
    try {
      // 首次使用引导：未配置密钥时给明确指引，而不是晦涩的 401 原始报错
      if (!(resolveProviderConfig(cfg, runModel) || {}).apiKey) {
        throw new Error(`模型 ${runModel} 尚未配置 API Key：请点击右上角 ⚙ 设置 →「模型与端点」填入密钥。`);
      }
      providerNow = await getProviderFor(runModel); // 审计 P1-1：失败时清理任务占位，避免僵尸 running 耗尽并发
      if (!ensureLive()) return;
      // v0.6.13（A 追加）：**本地端点先预检、再开工**——"这个端点能不能跑这种任务"必须几秒内有答案。
      // 预检结果：① 打到界面上（banner，发送前可见）；② 落 web-server.log；③ 随 chatCfg 传给 agent，
      // 让"发送前规模预告"把实测 TTFT 与本任务上下文一起说出来；④ 没配超时时按它自适应看门狗阈值。
      //
      // v0.6.13（探针误报修复）：整段**尽力而为、失败只降级不阻断**——外层 try/catch 兜住一切异常，
      // 预检判"不可达/超时"也照常开工（只影响 banner 文案与自适应超时取值）；
      // 探针自身的耗时有硬上限（单次 1.5s × 3 + 退避，总预算 15s，见 probeEndpoint）。
      try {
        const probe = await ensureProbe(runModel);
        if (probe) {
          probeForTurn = probe;
          const adapt = adaptiveTimeouts({
            probeTtftMs: probe.ttftMs,
            probePrefillMs: probe.prefillMs,
            isLocal: true,
            timeoutCfg: cfg.timeout,
            noProgressCfg: cfg.noProgressTimeoutMs,
          });
          send({ type: 'banner', text: `🔎 本地端点预检：${probe.note}` });
          // v0.6.13（问题 2）：**配置超出引擎能力**必须是一条独立的告警 banner，而且要在开工前出现。
          // 真机根因（web-server.log:229）：配置 contextWindow=131072，引擎（llama.cpp）自述 n_ctx=32768，
          // 长上下文在 prefill 阶段被引擎直接拒绝（insufficient memory）；用户当时反复"换预设"无效——
          // 因为预设只改 contextBudget，**改不了引擎的 n_ctx**。所以这条要说清"换预设也没用"。
          try {
            const capsNow = resolveModelCaps(cfg, runModel);
            if (Number(probe.engineCtx) > 0 && Number(capsNow.contextWindow) > Number(probe.engineCtx)) {
              send({
                type: 'banner',
                warn: true,
                text:
                  `⚠ 引擎自述上下文 ${probe.engineCtx} vs 配置 ${capsNow.contextWindow} —— 配置超出引擎能力，长上下文将直接被引擎拒绝` +
                  `（真机现场报的是 insufficient memory / 显存不足）。换预设、调 config.contextBudget、调 timeout.* 都**改不了引擎上限**：` +
                  `要么在引擎侧把上下文窗口调大（llama.cpp 的 --ctx-size / --context-window），要么把 customModels.${runModel}.contextWindow 改成 ≤ ${probe.engineCtx}。`,
              });
            } else if (probe.engineProbed && !(Number(probe.engineCtx) > 0)) {
              // 真的读了却没读到 → 也要说一句（"读不到就跳过并说明"），否则用户会以为内核核对过引擎能力了。
              // 条件是 engineProbed：压根没读（非本地端点 / 端点未自报模型名）时不刷这条噪音，
              // 那种情形的原因已经写在 probe.note 的"引擎自述上下文：跳过（…）"里。
              send({
                type: 'banner',
                text: 'ℹ 引擎自述上下文：未读到（该端点不提供 /props 或其中没有 n_ctx 字段）——无法核对配置是否超出引擎能力；不影响继续使用。',
              });
            }
          } catch {}
          send({
            type: 'banner',
            text:
              `   自适应：首帧上限 ${Math.round(adapt.firstTokenMs / 1000)}s、无进展看门狗 ${Math.round(adapt.noProgressTimeoutMs / 60000)} 分钟` +
              `（依据：${adapt.basis}${adapt.adapted ? '，未显式配置 config.timeout' : '；你已显式配置，按你的值'}）`,
          });
          chatCfg = { ...chatCfg, endpointProbe: probe };
          if (!(Number(cfg.noProgressTimeoutMs) > 0)) chatCfg.noProgressTimeoutMs = adapt.noProgressTimeoutMs;
          srvlog(`chat 预检 ${taskId} ${probe.state}${probe.reason ? ` reason=${probe.reason}` : ''} ${probe.note}`);
        }
      } catch (/** @type {any} */ e) {
        // 预检失败**不得**影响本回合发起（"尽力而为：失败只降级不阻断"）——这里只留一行日志。
        srvlog(`chat 预检失败（忽略，按既有默认继续） ${taskId} ${String(e?.message || e)}`);
      }
    } catch (/** @type {any} */ err) {
      finishChat(chatFailure(`模型 ${runModel} 不可用：${String(err?.message || err)}`));
      return;
    }
    if (!ensureLive()) return;
    // v0.4.4：长任务费用逐轮入账——记录已按轮入账的累计 usage，最终补记最后一轮 + 兜底总结的剩余。
    // v0.4.5：onUsage 收 (modelName, delta)——主/子代理各自按实际模型归属（子代理经 spawnTask 透传，费用不漏计）。
    const recorded = makeRecordedUsage(); // v0.16.0 U-CACHE：另带子代理子账（onUsage 第三参），最终补记算子代理剩余量
    // v0.7.0 §1.4：聊天收尾的用量落盘改**异步**。onUsage 由 agent 在流式循环里同步调用（不能 await），
    // 因此用一条串行链保证"落盘顺序 = 调用顺序"，同时不阻塞事件循环——同步锁争用会冻结所有会话的 SSE。
    let usageWriteChain = /** @type {Promise<any>} */ (Promise.resolve());
    const onUsage = (/** @type {string} */ modelName, /** @type {any} */ delta, /** @type {any} */ subDelta) => {
      recorded.prompt_tokens += delta?.prompt_tokens || 0;
      recorded.completion_tokens += delta?.completion_tokens || 0;
      recorded.prompt_cache_hit_tokens += delta?.prompt_cache_hit_tokens || 0;
      recorded.prompt_cache_miss_tokens += delta?.prompt_cache_miss_tokens || 0;
      const subPerf = recordSubDelta(recorded, subDelta); // v0.16.0 U-CACHE：第三参=本轮子代理增量，随该轮以 perf.subagentUsage 落账
      usageWriteChain = usageWriteChain.then(() => recordUsageAsync(modelName, delta, /** @type {any} */ (subPerf))).catch(() => {});
    };
    const agent = createAgent({
      provider: providerNow,
      permission,
      io, steering: { drain: () => steering.drain(taskId) }, // v0.6.40：每步边界全量取走本任务插话
      modelName: runModel,
      workingDir: taskDir,
      cfg: chatCfg, // v0.4.0：预设覆盖后的配置（工具白名单 presetTools/参数/权限）
      undoStore,
      mcp: mcpFacade,
      // 自动压缩后重写会话文件（否则每次加载历史都会重新触发压缩），并同步落盘游标
      onCompact: (/** @type {any} */ msgs) => {
        withSessionLock(session.file, () => rewriteSession(session.file, agentHistory.restore(msgs))).catch(() => {}); // onCompact 为同步回调：入队串行即可；v0.14.0（H-02）：重写前还原原始协议块（rawBlocks/signature），磁盘真源不因 Agent 投影丢失
        persisted.n = msgs.length;
      },
      // 每轮结束回调本轮增量 usage → 逐轮入账（长任务期间「今日费用」实时累计）
      onUsage,
      onMessagesCommitted: createIncrementalMessageCommitter(session.file, withSessionLock, appendMessages, persisted), // v0.13.2（M-12）：step 边界增量落盘
      sessionRef: { name: path.basename(session.file) },
    });

    // v0.11.0（#9）：断连处理已提前到 tasks.set 之后（onClientClose），此处不再注册第二份。

    try {
      // runTurn 前最后一道：整个发起阶段（预检/provider/会话落盘）期间客户端若已断开，绝不进入回合
      if (!ensureLive()) return;
      const r = await agent.runTurn(messages);
      srvlog('chat 回合完成 ' + taskId + ' text=' + String(r.text || '').length + ' ' + (Date.now() - entry.startedAt) + 'ms');
      // v0.6.13（探针误报修复）：**回合结束后**的复核行——"预检判不可达、但本回合实际可用"必须留痕。
      // 真机现场（web-server.log:799 判不可达 → :803 首帧 8.7s → :844 已跑 21m）此前只能靠人肉对时间线
      // 才能看出，于是"探针判据有问题"这个结论一直没人能得出（用户反而去重启了引擎）。
      // 判据用 `ttftMs != null`：真的收到过首帧 = 端点确实可用（回合失败/没出首帧时不写，避免误导）。
      logProbeRecheck();
      // 会话级路由统计（Hermes C2 升级检测）：累计工具步数与截断次数，粘滞 flash 会话复杂度上来后自动升 planner
      const st = session.routeStats || { steps: 0, truncated: 0 };
      session.routeStats = { steps: st.steps + (io.stats().toolCount || 0), truncated: st.truncated + (r.truncated ? 1 : 0) };
      // v0.6.23（§3.87）：本回合新增的 assistant/tool 消息由 appendMessages 就地补 ts，
      // 内存数组随之带上时间戳——之后自动压缩整文件重写保留这些时间（历史消息不动）。
      {
        const tail = messages.slice(persisted.n);
        await withSessionLock(session.file, () => appendMessages(session.file, tail));
      }
      io.printUsageLine({ modelName: runModel, usage: r.usage, durationMs: r.durationMs });
      // v0.4.4：补记最后一轮 + 兜底总结的剩余 usage（自动续跑轮已在 onUsage 逐轮入账，避免重复计）
      const remaining = {
        prompt_tokens: Math.max(0, (r.usage?.prompt_tokens || 0) - recorded.prompt_tokens),
        completion_tokens: Math.max(0, (r.usage?.completion_tokens || 0) - recorded.completion_tokens),
        prompt_cache_hit_tokens: Math.max(0, (r.usage?.prompt_cache_hit_tokens || 0) - recorded.prompt_cache_hit_tokens),
        prompt_cache_miss_tokens: Math.max(0, (r.usage?.prompt_cache_miss_tokens || 0) - recorded.prompt_cache_miss_tokens),
      };
      await usageWriteChain; // 先让逐轮入账落完，顺序不颠倒
      await recordUsageAsync(r.perf?.usedModel || runModel, remaining, /** @type {any} */ (finalUsagePerf(r.perf, recorded))); // v0.16.0 U-CACHE：最终记录用剩余子账覆盖，逐轮已入账不重复计
      // v0.3.0 P0-3：轮末提取项目记忆（有工具工作才提，fire-and-forget）。写文件供「未来会话」用，
      // 当前会话用快照（上文已注入），故不会中途改系统提示、不破坏前缀缓存。
      if (io.stats().toolCount > 0) {
        extractAndAppendProjectMemory({ cfg, provider: providerNow, model: titleModel(cfg, runModel), messages, workingDir: taskDir }).catch(() => {});
      }
      maybeAutoSync().catch(() => {});
      // 新会话自动标题（可配置关闭）
      srvlog('chat 标题生成前 ' + taskId);
      if (isNew && cfg.autoTitle !== false && r.text) {
        try {
          const tModel = titleModel(cfg, runModel);
          const title = await generateTitle(await helperProvider(cfg, tModel, providerNow), tModel, built.persistText);
          srvlog('chat 标题完成 ' + taskId + ' ' + (title || '（无标题）'));
          if (title) {
            const oldName = path.basename(session.file);
            const renamed = renameSessionFile(fs, path, home, session, title);
            if (renamed) {
              await moveSessionWorkspace(oldName, path.basename(renamed)); // 会话改名 → 工作空间映射跟随
              sessionClaim.claim(session.file); // 忙锁键同步迁移，否则新文件名发起的回合不会被判「忙」
            }
          }
        } catch {}
      }
      // v0.3.0 P0-2：任务检查点——跑满步数(capHit)或中断(aborted)时落盘供续跑，正常完成清除
      const finalSessionName = path.basename(session.file);
      // v0.6.2：检查点写入结果必须被检查。WebUI 用 warn 横幅（io.print 走同一通道，
      // 但这里显式带 warn 让前端按告警样式呈现）
      if (r.capHit || r.aborted) {
        const hint = checkpointHint(await saveTaskStateMergeAsync(finalSessionName, {
          goal: built.persistText,
          progress: r.text || '',
          artifacts: io.stats().deliverables,
          status: r.capHit ? 'cap' : 'interrupted',
          updatedAt: new Date().toISOString(),
        }), 'save');
        if (hint) send({ type: 'banner', text: hint, warn: true });
      } else {
        const hint = checkpointHint(clearTaskState(finalSessionName), 'clear');
        if (hint) send({ type: 'banner', text: hint, warn: true });
      }
      // v0.6.7（报告二 P2-1 小项）：跑满步数(capHit)此前在 Web 侧被标成 'done'，而 worker 同情形标
      // 'failed' —— 同一件事两个说法。统一口径：**capped 不是成功**（任务未真正完成、可续跑）。
      // 这里用 'capped'（前端按非 done 渲染成警示色 + 未完成任务横幅），worker 侧维持其既有词表
      // 里的 'failed'（任务状态机 status 取值受 task-state/schedule 依赖判定约束，不新增取值）。
      // v0.6.13（A）：无进展中止是**独立结局**（不是 done、也不是 capped）——前端按非 done 呈现
      entry.status = String(r.status || 'done'); // v0.13.2（M-13）：与返回值/账本/事件同一来源
      notifyBusy();
      entry.durationMs = Date.now() - entry.startedAt;
      srvlog('chat 发送 done ' + taskId + ' status=' + entry.status + ' 总耗时=' + entry.durationMs + 'ms');
      // 预算可视化（评估 A5）：会话当前 token 占用 / 预算
      let budgetInfo = null;
      try {
        const { makeTokenCounter } = await import('../tokenizer.js');
        const { messageTokens } = await import('../context.js');
        const counter = makeTokenCounter(runModel);
        const used = messages.reduce((/** @type {any} */ sum, /** @type {any} */ m) => sum + messageTokens(m, counter), 0);
        // v0.3.2：展示用 total 与 Agent 实际预算同源（safeBudget 按窗口推导），避免「显示 128k 实际 98k」的误导
        const { resolveModelCaps, safeBudget } = await import('../model-caps.js');
        budgetInfo = { used, total: safeBudget(cfg, resolveModelCaps(cfg, runModel)) };
      } catch {}
      // v0.6.13（问题 4）：**stalled 必须有用户可见的说明**。
      // 真机现场：内核写了 `chat 发送 done … status=stalled`，而桌面壳日志里只有
      // `[renderer] [MingDao] 回合收尾：generating=false，按钮恢复发送` —— 用户完全不知道
      // 这一轮是"跑满了步数（可续跑）""我点了停止"还是"再等下去也不会有新东西"。
      // 这里发一条**告警 banner**（与 done.note 同一份文案，单一来源就是 agent 的 r.note），
      // 前端 renderBanner 直接渲染；done.note 仍照旧带上，两条通道都不丢。
      if (r.stalled) {
        send({
          type: 'banner',
          warn: true,
          text:
            `⏹ 本轮因**长时间无进展**已中止（不是步数上限 capped、也不是你点的停止 aborted）。\n` +
            String(r.note || '').trim(),
        });
      }
      // v0.6.13（A）：**"0 次工具调用"必须出现在收尾里**——否则端点不返回 tool_calls 时，
      // 界面看起来一切正常（ok:true + 正文），实际一次工具都没调（"看起来在工作、其实什么都没做"）。
      const zeroNote = String(r.perf?.zeroToolCalls || '');
      const baseNote = r.note || (r.text ? '' : `（任务已执行 ${io.stats().toolCount} 步工具操作${io.stats().deliverables.length ? `、交付 ${io.stats().deliverables.length} 个文件` : ''}，自动收尾总结未能生成——可追问「总结一下刚才的工作」）`);
      // v0.6.18 §3.74：内存降级/clamp 的事实必须同时进 **web-server.log**（不只 done.note 与 banner）——
      // 真机事后取证只拿得到日志文件；「重试了几次、压缩前后多少、最后成没成」不能只存在于界面里。
      const mergedNote = [baseNote, zeroNote].filter(Boolean).join('\n');
      if (/已压缩上下文|内存降级重试|已自动 clamp|引擎自述上下文/.test(mergedNote)) {
        srvlog('chat 内存降级 ' + taskId + ' ' + mergedNote.replace(/\n/g, ' | '));
      }
      send({
        type: 'done',
        budget: budgetInfo,
        ok: true, status: r.status,
        text: r.text,
        usage: r.usage,
        durationMs: r.durationMs,
        truncated: r.truncated,
        aborted: r.aborted,
        stalled: Boolean(r.stalled),
        // v0.6.13（问题 3/4）：stalled 的**原因**也一并下发——'inherited' = 父回合整轮零进展
        //（子代理被一起收口），'own' = 本回合自己零进展。前端据此给出不同的处置建议。
        stallCause: r.perf?.stallCause ?? null,
        perf: r.perf ? { llmCalls: r.perf.llmCalls ?? null, toolCalls: r.perf.toolCalls ?? null, ttftMs: r.perf.ttftMs ?? null, noToolCalls: Boolean(r.perf.noToolCalls) } : null,
        note: [baseNote, zeroNote].filter(Boolean).join('\n'),
        stats: io.stats(),
        session: path.basename(session.file),
      });
    } catch (/** @type {any} */ err) {
      // 主回合异常：finishChat 负责置 failed、发 SSE error、清计时器/claim、notifyBusy、结束响应
      srvlog('chat 错误 ' + taskId + ' ' + String(err?.message || err));
      finishChat(err);
    } finally {
      // 正常路径也统一走同一收尾（幂等；重复调用无副作用）
      finishChat();
    }
  }

  const dispatch = createApiDispatch({
    json, srvlog, readBody, cfg, home,
    providerCache, invalidateProviderCache, getProviderFor, tasks,
    MAX_CONCURRENT, pruneTasks, handleChat, handleSteer: steering.handleSteer,
    mcpFacade, provider, validateRemoteUrl, isPrivateHost,
    authEnabled, tokenMatches, requestToken, trustedHost, INDEX_HTML, draftTexts, startupCwd, sessionMemoryCache,
    state: { get modelName() { return modelName; }, set modelName(v) { modelName = v; },
             get workingDir() { return workingDir; }, set workingDir(v) { workingDir = v; } },
    refs: { get inflight() { return inflight; }, set inflight(v) { inflight = v; } },
  });
  const server = http.createServer((req, res) => {
    // H-01：整个回调（含 request-target 解析、响应头补丁安装与 dispatch 调用）都在同步 try 内。
    // 任何解析/装配阶段的同步异常都收敛到这一层，绝不允许冒泡成 uncaughtException 终止进程。
    try {
      const parsed = parseRequestTarget(req.url);
      if (!parsed.ok) {
        // 非法目标：400 + 结束/关闭连接（不进入认证与域分发）。
        try {
          res.setHeader('Connection', 'close');
        } catch {}
        json(res, 400, { error: `非法请求目标：${parsed.reason}` });
        return;
      }
      const target = parsed.url;
      // v0.6.18 §3.68：/api/state 的响应体在配置域（routes/domains/config.js）里组装，而本轮允许的
      // 后端改动面只有本文件——在这一层按路径补 permissionSource，避免与并行执行者争同一个文件。
      // v0.6.19 §3.76（P2）：同时补只读的 defaults（设置项「默认值」列的数据源；不参与判定）。
      // 只补 GET /api/state 的成功响应；其余 API/静态资源原样通过。
      if (req.method === 'GET' && target.pathname === '/api/state') {
        const rawEnd = res.end.bind(res);
        /**
         * @param {any} chunk
         * @param {any[]} rest
         */
        const patchedEnd = (chunk, ...rest) => {
          try {
            if (res.statusCode === 200 && (typeof chunk === 'string' || Buffer.isBuffer(chunk))) {
              const body = JSON.parse(String(chunk));
              if (body && body.ok === true && Array.isArray(body.permissions)) {
                body.permissionSource = statePermissionSource();
                body.defaults = SETTING_DEFAULTS; { const gate = resolveAppGate(cfg, null, cfg?.model); body.appMode = gate.enabled; body.appModeGate = gate; } body.appApi = appApiSettingsOf(cfg); // v0.12.6（MDH-M-001）：appMode = 配置硬开关（不再 OR flash 模型）；appModeGate 给 UI 披露原因/实际模型/接收方；v0.14.0（M-11）：appApi = 设置面板回显（有效配置 + 实际接收方 origin）
                chunk = JSON.stringify(body);
              }
            }
          } catch {}
          return rawEnd(chunk, ...rest);
        };
        /** @type {any} */ (res).end = patchedEnd;
      }
      // 异步错误仍由 dispatch 的 .catch 处理（同步异常已被外层 try 捕获）。
      dispatch(req, res).catch((e) => {
        if (!res.headersSent) {
          json(res, e?.status || 500, { error: e?.message || '服务器内部错误' });
        } else {
          try {
            res.end();
          } catch {}
        }
      });
    } catch (e) {
      // 同步边界兜底：未发头 → 500；已发头 → 结束；两者都失败 → 销毁连接，绝不冒泡。
      try {
        if (!res.headersSent) {
          json(res, 500, { error: String((/** @type {any} */ (e))?.message || e) });
        } else {
          res.end();
        }
      } catch {
        try {
          res.destroy();
        } catch {}
      }
    }
  });

  await /** @type {Promise<void>} */ (new Promise((resolve, reject) => {
    server.once('error', (/** @type {Error & { code?: string }} */ err) => {
      if (err.code === 'EADDRINUSE') {
        console.error(`[MingDao] 端口 ${port} 已被占用，请换一个端口：mingdao web <端口号>`);
      } else {
        console.error('[MingDao] 服务器错误：' + err.message);
      }
      reject(err); // 质检 C2/D1：绑定失败向上抛——CLI/桌面端可感知并重试，而非黑屏空转
    });
    server.listen(port, host, () => {
      server.removeAllListeners('error');
      server.on('error', (/** @type {Error & { code?: string }} */ err) => {
        console.error('[MingDao] 服务器运行期错误：' + (err?.message || err));
      });
      resolve();
    });
  }));
  {
    const actual = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
    boundPort = actual;
    const displayHost = host === '0.0.0.0' ? '127.0.0.1' : host;
    console.log('');
    console.log(`  MingDao WebUI 已启动`);
    console.log(`  地址: http://${displayHost}:${actual}`);
    // v0.7.0 §1.5：令牌相关的启动文案随判定一起切出（web/auth.js），这里只负责打印。
    for (const n of authStartupNotice({ authEnabled, token: webToken, generated: tokenGenerated, host, displayHost, port: actual })) (n.warn ? console.warn : console.log)(n.text);
    console.log(`  模型: ${modelName} · 权限: ${cfg.permission ?? 'ask'} · 工作目录: ${workingDir}`);
    if (cfg.mcpServers && Object.keys(cfg.mcpServers).length) console.log('  MCP:  后台连接中，/api/state 可查看状态');
    console.log(`  退出: Ctrl+C`);
    console.log('');
  }

  const shutdown = () => {
    mcpFacade.stop();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  return server;
}
