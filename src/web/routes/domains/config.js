// 配置域（Phase C C1）：/api/state /api/config /api/models-config
// 服务商 Key 管理、自定义模型增删改、API 地址覆盖、系统状态快照。
import fs from 'node:fs';
import crypto from 'node:crypto';
import { DEFAULT_MODEL } from '../../../models.js';
import path from 'node:path';
import { loadConfig, saveConfigAsync } from '../../../config.js';
import { setStoredKeyAsync, removeStoredKeyAsync, getStoredKey, maskKeyTail } from '../../../credentials.js';
import { availableModels, fetchProviderModels, providerHasKey, isDiscoveredModel, resolveDefaultModel, resolveRoutingDefaults, modelsCatalogNote } from '../../../model-discovery.js';
import { createProvider, resolveProviderConfig } from '../../../providers/index.js';
import { MODELS, PROVIDERS, modelPreset } from '../../../models.js';
import { detectSandbox } from '../../../tools/bash.js';
import { enableAutostart, disableAutostart, autostartStatus } from '../../../autostart.js';
import { PRICE_DATA_AS_OF } from '../../../pricing.js';
import { listSessions, relativeTime, sessionPreview } from '../../../session.js';
import { currentWorkspace } from '../../../workspace.js';
// v0.13.0（M-02 报告1）：请求体提权到 auto 的判定与 /api/chat、/api/schedule 共用同一份纯函数。
import { resolveExplicitPermission } from '../../permission-gate.js';
// v0.14.0（审计 M-11）：应用模式设置（安全等级/文件保留/历史轮数…）与真实接收方 origin 披露。
import { appApiSettingsOf, APP_MAX_TURNS_LIMIT } from '../../app-mode.js';
import { APP_FILE_MIN_EXPIRES_SECONDS, APP_FILE_MAX_EXPIRES_SECONDS } from '../../../deepseek-app.js';

/**
 * 取 origin（协议 + 主机 + 端口）。非法或空地址返回空串。
 * @param {any} u
 * @returns {string}
 */
function originOf(u) {
  try {
    return new URL(String(u || '')).origin;
  } catch {
    return '';
  }
}

/**
 * v0.6.5（独立审计 P1-20；主审已复现）：**改「出网目的地」＝改「已存储的 Key 交给谁」**，
 * 属于**凭证级操作**，必须在同一请求里重新提交该 Key 才放行。
 *
 * 为什么不靠"弹窗确认"：WebUI 默认是无令牌的回环服务（本机信任模式），调用方可能是
 * **同机任意进程**（也可能来自被跨站带上的请求），弹窗只约束"看得见界面的那个人"。
 * 所以判据必须落在服务端：`current`（生效中的 provider 配置）与 `next`（本次改动后）的
 * 目的地不同、且 `current.apiKey` 非空时，要求提交与已存 Key 等价的 apiKey。
 *
 * @param {{apiKey?: any, baseUrl?: any}} current 改动前的 provider 配置
 * @param {{apiKey?: any, baseUrl?: any}} next 改动后的 provider 配置
 * @param {any} submitted 本次请求提交的 apiKey（明文）
 * @returns {string} 空串表示放行；否则为拒绝理由
 */
function endpointChangeGuard(current, next, submitted) {
  if (!current?.apiKey || originOf(next?.baseUrl) === originOf(current?.baseUrl)) return '';
  const given = String(submitted || '');
  /** 摘要化后再比对：两个秘密不进入同一条比较分支（顺带常数时间化）。 */
  const digest = (/** @type {any} */ s) => crypto.createHash('sha256').update(String(s)).digest('hex');
  if (given && digest(given) === digest(current.apiKey)) return '';
  return '改 API 地址会把已存储的 Key 发往新地址，属于凭证级操作——请重新输入该服务商的 API Key 以确认。';
}

/**
 * 把配置保存失败翻译成**给用户看的原因**，用于 5xx 响应体。
 *
 * v0.10.1（v0.8.1 审计报告2 M-07）：此前 4 个写配置的接口都 `await saveConfigAsync(cfg)` 后
 * 无条件 200 + `ok:true`——磁盘满 / 目录只读 / 锁超时都会被显示成「保存成功」，用户以为改生效了。
 * 现在失败返回 500 + `ok:false` + 本条原因。
 *
 * **只回传 errno 级别的可操作原因**：不原样回显底层 message——那里可能带出配置文件内容片段、
 * 凭证路径之外的其它敏感串；完整错误已由 `saveConfigAsync` 打一条服务端 warn 日志。
 * @param {any} error
 * @returns {string}
 */
function saveFailureMessage(error) {
  const raw = String(error || '');
  let reason = '写入配置文件失败';
  if (/ENOSPC|no space left/i.test(raw)) reason = '磁盘空间不足';
  else if (/EROFS|read-only file system/i.test(raw)) reason = '文件系统只读';
  else if (/EACCES|EPERM|permission denied/i.test(raw)) reason = '没有写入权限（目录只读或权限不足）';
  else if (/EISDIR|ENOTDIR/i.test(raw)) reason = '配置文件路径被目录/文件占用';
  else if (/锁|lock|timeout/i.test(raw)) reason = '配置文件锁超时';
  return `配置保存失败：${reason}，本次修改未保存，请检查磁盘空间/目录权限后重试`;
}

/**
 * 校验并合并 `body.appApi` 子字段（v0.14.0 审计 M-11）——纯函数，非法即 400 文案（不落盘、不改内存）。
 * 支持：enabled / safetyLevel / maxTokens / cleanupFiles / fileExpiresSeconds / maxTurns / model；
 * 未知字段显式拒绝（不静默忽略用户提交的设置）。合法值合并进现有 appApi 副本（未提交的字段保留），
 * 返回 `{ok:true, value, enabled?}` 交给调用方写入 draft（persist 成功后才提交）。
 * @param {any} raw body.appApi
 * @param {any} current draft.appApi
 * @returns {{ok: true, value: Record<string, any>, enabled?: boolean} | {ok: false, error: string}}
 */
function mergeAppApiPatch(raw, current) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'appApi 必须是对象（可含 enabled / safetyLevel / maxTokens / cleanupFiles / fileExpiresSeconds / maxTurns / model）' };
  }
  const patch = /** @type {Record<string, any>} */ (raw);
  const allowed = ['enabled', 'safetyLevel', 'maxTokens', 'cleanupFiles', 'fileExpiresSeconds', 'maxTurns', 'model'];
  const unknown = Object.keys(patch).filter((k) => !allowed.includes(k));
  if (unknown.length) {
    return { ok: false, error: `不支持的 appApi 字段：${unknown.join(', ')}（可设置：${allowed.join(' / ')}）` };
  }
  const value = { ...(current && typeof current === 'object' ? current : {}) };
  /** @type {boolean|undefined} */
  let enabled;
  if (patch.enabled !== undefined) {
    if (typeof patch.enabled !== 'boolean') return { ok: false, error: 'appApi.enabled 必须是 true 或 false（应用模式总开关）' };
    value.enabled = patch.enabled;
    enabled = patch.enabled;
  }
  if (patch.safetyLevel !== undefined) {
    if (!['high', 'low', 'off'].includes(String(patch.safetyLevel))) {
      return { ok: false, error: 'appApi.safetyLevel 必须是 high / low / off（内容安全复审等级）' };
    }
    value.safetyLevel = String(patch.safetyLevel);
  }
  if (patch.maxTokens !== undefined) {
    const n = Number(patch.maxTokens);
    if (!Number.isInteger(n) || n < 1 || n > 131072) {
      return { ok: false, error: 'appApi.maxTokens 必须是 1–131072 的整数（单次最大输出 token）' };
    }
    value.maxTokens = n;
  }
  if (patch.cleanupFiles !== undefined) {
    if (typeof patch.cleanupFiles !== 'boolean') {
      return { ok: false, error: 'appApi.cleanupFiles 必须是 true 或 false（对话结束后是否删除上传的 Files）' };
    }
    value.cleanupFiles = patch.cleanupFiles;
  }
  if (patch.fileExpiresSeconds !== undefined) {
    const n = Number(patch.fileExpiresSeconds);
    if (!Number.isInteger(n) || n < APP_FILE_MIN_EXPIRES_SECONDS || n > APP_FILE_MAX_EXPIRES_SECONDS) {
      return { ok: false, error: `appApi.fileExpiresSeconds 必须是 ${APP_FILE_MIN_EXPIRES_SECONDS}–${APP_FILE_MAX_EXPIRES_SECONDS} 的整数秒（3600=1 小时，2592000=30 天）` };
    }
    value.fileExpiresSeconds = n;
  }
  if (patch.maxTurns !== undefined) {
    const n = Number(patch.maxTurns);
    if (!Number.isInteger(n) || n < 1 || n > APP_MAX_TURNS_LIMIT) {
      return { ok: false, error: `appApi.maxTurns 必须是 1–${APP_MAX_TURNS_LIMIT} 的整数（应用模式保留的最近对话轮数）` };
    }
    value.maxTurns = n;
  }
  if (patch.model !== undefined) {
    const m = typeof patch.model === 'string' ? patch.model.trim() : '';
    if (!m || m.length > 100) {
      return { ok: false, error: 'appApi.model 必须是非空模型名（应用接口当前仅支持 deepseek-flash，其它值会回落并提示）' };
    }
    value.model = m;
  }
  return { ok: true, value, ...(enabled !== undefined ? { enabled } : {}) };
}

/**
 * 配置域路由。命中返回 true，未命中返回 false。
 * @param {{req:any,res:any,method:any,p:any,url:any}} ctx
 * @param {any} deps
 * @param {{json:any,readBody:any,MAX_API_BODY:any,validateRemoteUrl:any}} shared
 */
export async function handle({ req, res, method, p, url }, deps, shared) {
  const { json, readBody, MAX_API_BODY } = shared;
  const { cfg, home, state, providerCache, invalidateProviderCache, getProviderFor, mcpFacade } = deps;
  // 可注入的保存实现（单测用假 `{ok:false}` 复现磁盘满/只读；生产默认真实 saveConfigAsync）。
  const persist = typeof deps.saveConfigAsync === 'function' ? deps.saveConfigAsync : saveConfigAsync;
  // v0.12.6（审计 M-01）：开机自启属于「外部副作用」——必须等 persist 成功后才执行；
  // 另留注入点，单测可断言「写盘失败时 enable/disable 一次都没被调用」。
  const enableAuto = typeof deps.enableAutostart === 'function' ? deps.enableAutostart : enableAutostart;
  const disableAuto = typeof deps.disableAutostart === 'function' ? deps.disableAutostart : disableAutostart;
  /** 保存失败 → 500 + `ok:false` + 原因；成功 → true（调用方再返回既有成功形状）。
   * @param {any} [candidate] 要落盘的配置对象（默认当前内存 cfg）。
   * @returns {Promise<boolean>} */
  const persistConfig = async (candidate = cfg) => {
    /** @type {{ok?: boolean, error?: any}} */
    let result;
    try {
      result = await persist(candidate);
    } catch (err) {
      result = { ok: false, error: /** @type {any} */ (err)?.message ?? err };
    }
    if (result && result.ok === true) return true;
    json(res, 500, { ok: false, error: saveFailureMessage(result?.error) });
    return false;
  };
  // v0.6.30（H-11）：WebUI 是否配置了访问令牌。无令牌时服务处于「本机信任」模式——同机任意进程
  // 都能 POST /api/chat 并自行应答权限确认，因此**权限档位 auto 必须要求令牌**（见 POST /api/config）。
  const tokenAuthEnabled = deps.authEnabled === true;

  // v0.6.29（审计 H-04）：配置变更统一走「代际失效」——provider 实例与本地端点预检备忘一起清。
  // 旧版只 providerCache.clear()，而 setBaseUrl 连这一步都没有：切换后旧实例的 chat 闭包仍用
  // 创建时的 baseUrl/apiKey，正文和 Authorization 继续发往旧端点。未注入该函数的旧调用方
  // 退回 clear，保持向后兼容。
  /** @param {string} reason */
  const dropProviderCache = (reason) => {
    if (typeof invalidateProviderCache === 'function') invalidateProviderCache(reason);
    else providerCache.clear();
  };

  if (method === 'GET' && p === '/api/state') {
    const sessions = listSessions(home)
      .slice(0, 30)
      .map((s) => ({ file: s.name, mtime: s.mtime, label: `${relativeTime(s.mtime)} · ${sessionPreview(s.file)}` }));
    // 模型列表：只列已设置 Key 的服务商，名称以 /models 接口线上名单为准（预设仅回退与补价）
    const models = await availableModels(cfg, state.modelName);
    // 思考模式 / 推理等级（v0.2.8）：当前模型是否支持 reasoning、当前档位与可选档位。
    // 按模型独立：reasoningByModel[当前模型] 覆盖 > 全局 reasoningEffort（旧配置兼容）> 模型预设默认。
    const rp = modelPreset(state.modelName);
    const reasoning = {
      supported: Boolean(rp?.supportsReasoning),
      effort: cfg.reasoningByModel?.[state.modelName] ?? cfg.reasoningEffort ?? rp?.reasoningEffort?.default ?? (rp?.supportsReasoning ? 'high' : 'off'),
      options: rp?.reasoningEffort?.options ?? ['low', 'high', 'max'],
    };
    json(res, 200, {
      ok: true,
      model: state.modelName,
      models,
      // §3.67：模型名以 API 官方名为准；离线兜底 / 新版本能力未知时把提示一并给界面
      modelsNote: modelsCatalogNote(models),
      modelsOfflineFallback: models.some((m) => /** @type {any} */ (m).offlineFallback === true),
      // 首次使用引导：当前模型无可用 API Key 时前端显示「去 ⚙ 设置填 Key」横幅
      keyReady: Boolean((resolveProviderConfig(cfg, state.modelName) || {}).apiKey),
      permissions: ['ask', 'auto', 'readonly'],
      // H-11 可见性：无令牌时 auto 不可选的真实原因必须能被界面/调用方读到，而不是只在提交时报错。
      permissionAutoAllowed: tokenAuthEnabled,
      permissionNote: tokenAuthEnabled ? null : '未配置访问令牌：本机信任模式下只能选「询问 / 只读」；启用 auto 需先配置访问令牌（mingdao web --auth-token 或 config.json 的 web.token）。',
      permission: cfg.permission ?? 'ask',
      sandbox: cfg.sandbox || 'off',
      sandboxSupported: detectSandbox() !== 'none',
      routing: cfg.routing?.enabled ? cfg.routing : null,
      reasoning,
      contextBudget: cfg.contextBudget || 128000,
      timeout: cfg.timeout || null, // v0.3.2：分层超时（firstTokenMs/streamIdleMs/totalMs）
      pricingAsOf: PRICE_DATA_AS_OF,
      autostart: autostartStatus(),
      notify: cfg.notify !== false,
      workspace: currentWorkspace(state.workingDir)?.name || null,
      home,
      workingDir: state.workingDir,
      mcp: mcpFacade.status(),
      sessions,
    });
    return true;
  }

  // v0.6.19（§3.67）：模型清单 + **运行时解析出的默认 planner/executor 官方名**。
  // `/api/state` 也带 models，但这里把「默认值怎么来的」说清楚（source=config/api/fallback，
  // offline/note 供界面 banner 使用），便于用户核对是不是拿到了 API 的官方名。
  if (method === 'GET' && p === '/api/models') {
    const models = await availableModels(cfg, state.modelName);
    const defaults = await resolveRoutingDefaults(cfg);
    const note = modelsCatalogNote(models) || defaults.note;
    json(res, 200, {
      ok: true,
      model: state.modelName,
      models,
      note,
      offlineFallback: models.some((m) => /** @type {any} */ (m).offlineFallback === true) || defaults.offline,
      defaultPlanner: defaults.planner.model,
      defaultExecutor: defaults.executor.model,
      defaults: { planner: defaults.planner, executor: defaults.executor },
    });
    return true;
  }

  if (method === 'POST' && p === '/api/config') {
    const body = await readBody(req, MAX_API_BODY);
    // v0.11.0（安全审计 #8：内存 cfg 先改后写盘）：**先在副本上计算，persist 成功后才 commit**。
    // 旧实现直接改内存 cfg 再写盘：磁盘只读/磁盘满时返回 500「本次修改未保存」，
    // 但进程里已经生效（审计实测 contextBudget=77777 得 500，/api/state 却已变成 77777，
    // 磁盘仍是 32000）——响应与真实状态相反，重启后设置又"回滚"，用户无法判断。
    // 副本是浅拷贝；下面会替换/深拷贝需要就地修改的嵌套对象（timeout/reasoningByModel/sync）。
    const draft = /** @type {any} */ ({ ...cfg });
    // 内存 cfg 可能比磁盘旧（如 CLI 改过同步地址）：先从磁盘刷新 sync，避免保存时回滚
    draft.sync = loadConfig()?.sync || cfg.sync;
    if (cfg.timeout && typeof cfg.timeout === 'object') draft.timeout = { ...cfg.timeout };
    if (cfg.reasoningByModel && typeof cfg.reasoningByModel === 'object') draft.reasoningByModel = { ...cfg.reasoningByModel };
    if (draft.sync && typeof draft.sync === 'object') draft.sync = { ...draft.sync };
    const next = /** @type {any} */ ({ model: state.modelName, permission: draft.permission ?? 'ask' });
    if (body.model !== undefined) {
      const target = String(body.model).trim();
      if (!target) return json(res, 400, { error: '模型名不能为空' });
      // v0.4.7：必须校验模型名本身。此前只校验「能否解析出 apiKey + 预热」，任何字符串都会落盘
      // （实测 {model:12345} → 200，并把 config.json 的 model 写成 "12345"，后续对话直接 404）。
      // 例外：`provider: "custom"` 的「任意 OpenAI 兼容端点」形态下，模型名由用户端点决定，
      // 内核无从枚举——此时不校验（这正是 README「mingdao init → custom → 填 baseUrl」的用法）。
      const genericEndpoint = resolveProviderConfig(cfg, target).name === 'custom';
      if (!genericEndpoint) {
        const known =
          Object.prototype.hasOwnProperty.call(cfg.customModels || {}, target) ||
          Object.prototype.hasOwnProperty.call(MODELS, target) ||
          Boolean(modelPreset(target)) ||
          // v0.6.0 修复：设置界面显示的是**动态拉取**的名单，切换时却只认静态表，
          // 于是「应用自己列出来的模型选不了」。DeepSeek 官方把 deepseek-v4-flash
          // 改名成 deepseek-flash 后，用户一点就报「未知模型」并弹回旧模型——
          // 厂家改名/上新不该等内核发版才能用。判据仍是有界集合（服务商 /models 的返回）。
          // 审计 BUG-026：只认**该模型所属服务商**的名单，不再跨服务商放行。
          isDiscoveredModel(target, resolveProviderConfig(cfg, target).name);
        if (!known) {
          return json(res, 400, { error: `未知模型 "${target}"——请先在 ⚙ 设置里选择内置模型，或添加自定义模型后再切换。` });
        }
      }
      const tpc = resolveProviderConfig(cfg, target);
      if (!tpc.apiKey) {
        const hint = tpc.name.startsWith('custom:')
          ? '请在 设置 → 模型与端点 中填写该模型的 Key'
          : `请先运行 mingdao key set ${tpc.name}`;
        return json(res, 400, { error: `模型 ${target} 没有可用 API Key（服务商 ${tpc.name}），${hint}` });
      }
      await getProviderFor(target); // 预热（失败会抛错）
      next.model = target;
    }
    if (body.permission !== undefined) {
      const perm = String(body.permission);
      if (!['ask', 'auto', 'readonly'].includes(perm)) {
        return json(res, 400, { error: '权限模式必须是 ask / auto / readonly' });
      }
      // v0.6.30（H-11）：**无令牌的 WebUI 不得把权限档位改成 auto**。
      // 无令牌＝本机信任模式：同机任意进程（或共享 CI 上的其它用户）都能 POST /api/chat 并自行
      // 应答权限确认——auto 等于把"确认"这道门整个移除。只允许收紧到 ask/readonly；
      // 配置令牌（web.token / --auth-token / MINGDAO_WEB_TOKEN）后不再受限。
      // v0.13.0（M-02 报告1）：判定统一走 resolveExplicitPermission（chat / schedule 同一份）。
      // 配置是**改持久设置**：无令牌时基线一律按非 auto 处理（即使磁盘上已是 auto 也不通过 API 重复
      // 授予——只允许用户直接编辑 config.json）；有令牌则放行。
      if (!resolveExplicitPermission({ explicit: perm, authEnabled: tokenAuthEnabled, baselineMode: 'ask' }).allowed) {
        return json(res, 403, {
          error:
            '未配置访问令牌：本机信任模式下权限只能选「询问 / 只读」，不能改为 auto（同机任意进程可 POST /api/chat 并自答权限确认）。' +
            '请先启用访问令牌（mingdao web --auth-token <令牌>，或 config.json 的 web.token / 环境变量 MINGDAO_WEB_TOKEN）后重试。',
          code: 'PERMISSION_AUTO_REQUIRES_TOKEN',
          permissionAutoAllowed: false,
        });
      }
      next.permission = perm;
    }
    if (body.sandbox !== undefined) {
      const sbx = String(body.sandbox);
      if (!['off', 'readonly', 'safe'].includes(sbx)) {
        return json(res, 400, { error: '沙箱模式必须是 off / readonly / safe' });
      }
      // v0.11.0（安全审计 #1：与 permission=auto 同口径）：**无令牌只许收紧，降级需令牌**。
      // 无令牌＝本机信任模式：同机任意进程都能调用本接口；而 readonly/safe 档**放行网络**，
      // 于是"沙箱内的 agent 自己 curl 回环 API 把 sandbox 降为 off"成立——下一回合就变成全权限直跑。
      // 严重度顺序 off < readonly < safe（safe 额外断网，隔离更强）；只拦降级，升档/不变照常放行。
      const sandboxRank = /** @type {Record<string, number>} */ ({ off: 0, readonly: 1, safe: 2 });
      const curSbx = String(draft.sandbox || 'off');
      if (sandboxRank[sbx] < sandboxRank[curSbx] && !tokenAuthEnabled) {
        return json(res, 403, {
          error:
            `未配置访问令牌：本机信任模式下沙箱只能「收紧」（当前 ${curSbx} → ${sbx} 属于降级），` +
            '因为同机任意进程都能调用本接口；且 readonly/safe 沙箱放行网络，沙箱内的命令可回环调用本接口自行解除隔离。' +
            '请先启用访问令牌（mingdao web --auth-token <令牌>，或 config.json 的 web.token / 环境变量 MINGDAO_WEB_TOKEN）后重试。',
          code: 'SANDBOX_DOWNGRADE_REQUIRES_TOKEN',
          sandboxDowngradeRequiresToken: true,
        });
      }
      next.sandbox = sbx;
      draft.sandbox = sbx;
    }
    if (body.routing !== undefined) {
      const on = body.routing === true || body.routing === 'on';
      // v0.6.19（§3.67）：planner/executor 缺省时**运行时从 API 名单解析官方名**
      // （pro/flash 家族），不再写死某个版本；解析不到才退回家族代表名并在 note 里说明。
      if (on) {
        const defaults = await resolveRoutingDefaults(cfg);
        draft.routing = {
          enabled: true,
          planner: draft.routing?.planner || defaults.planner.model,
          executor: draft.routing?.executor || defaults.executor.model,
        };
        if (defaults.planner.fallback || defaults.executor.fallback) {
          console.warn(`[MingDao] ⚠ 自动路由默认名走兜底：${defaults.note || '模型名可能不是最新的'}`);
        }
      } else {
        draft.routing = {
          enabled: false,
          planner: draft.routing?.planner || (await resolveDefaultModel(cfg, 'planner')).model,
          executor: draft.routing?.executor || (await resolveDefaultModel(cfg, 'executor')).model,
        };
      }
      next.routing = on;
    }
    if (body.contextBudget !== undefined) {
      const n = Number(body.contextBudget);
      if (!Number.isInteger(n) || n < 1000) {
        return json(res, 400, { error: '上下文预算必须是 ≥1000 的整数' });
      }
      next.contextBudget = n;
      draft.contextBudget = n;
    }
    // v0.3.2 超时分层：firstTokenMs（首 token 等待）/ streamIdleMs（流式空闲）/ totalMs（总量）
    let timeoutChanged = false;
    if (body.timeout !== undefined && body.timeout && typeof body.timeout === 'object') {
      timeoutChanged = true;
      draft.timeout = draft.timeout || {};
      for (const k of ['firstTokenMs', 'streamIdleMs', 'totalMs']) {
        const v = Number(body.timeout[k]);
        if (Number.isFinite(v) && v > 0) draft.timeout[k] = Math.round(v);
        else if (body.timeout[k] === null || body.timeout[k] === '') delete draft.timeout[k];
      }
    }
    if (body.reasoningEffort !== undefined) {
      const re = String(body.reasoningEffort);
      if (!['off', 'low', 'high', 'max'].includes(re)) {
        return json(res, 400, { error: '思考强度必须是 off / low / high / max' });
      }
      // 按模型独立：写入当前模型的覆盖档位（不污染其他模型）
      draft.reasoningByModel = draft.reasoningByModel || {};
      draft.reasoningByModel[state.modelName] = re;
    }
    // v0.12.6（审计 M-01）：先只记下「想要的自启状态」，等配置写入成功后再动系统自启文件。
    // 旧实现先 enableAutostart() 再 persistConfig：写盘失败时 500 说「未保存」，系统却已开机自启。
    /** @type {null | boolean} */
    let autostartDesired = null;
    if (body.autostart !== undefined) {
      autostartDesired = body.autostart === true || body.autostart === 'on';
    }
    if (body.notify !== undefined) {
      next.notify = body.notify === true || body.notify === 'on';
      draft.notify = next.notify;
    }
    if (body.syncAuto !== undefined) {
      draft.sync = draft.sync || {};
      draft.sync.auto = body.syncAuto === true || body.syncAuto === 'on';
    }
    // v0.13.2（用户反馈）：设置面板直接开关应用模式总闸 appApi.enabled——不用手改 config.json、不用重启。
    // 只接受 strict boolean（避免 "false" 字符串/其它真值被误当开启）；先在副本上改，persist 成功后才 commit。
    if (body.appApiEnabled !== undefined) {
      if (typeof body.appApiEnabled !== 'boolean') {
        return json(res, 400, { error: 'appApiEnabled 必须是 true 或 false（应用模式总开关）' });
      }
      draft.appApi = { ...(draft.appApi && typeof draft.appApi === 'object' ? draft.appApi : {}), enabled: body.appApiEnabled };
      next.appApiEnabled = body.appApiEnabled;
    }
    // v0.14.0（审计 M-11）：设置面板补齐应用模式子字段（body.appApi 对象）——逐字段校验，非法 400
    // （不落盘、不改内存）；全部写入 draft.appApi，persist 成功后才随 commit 循环提交。
    if (body.appApi !== undefined) {
      const merged = mergeAppApiPatch(body.appApi, draft.appApi);
      if (!merged.ok) return json(res, 400, { error: merged.error });
      draft.appApi = merged.value;
      if (merged.enabled !== undefined) next.appApiEnabled = merged.enabled;
    }
    draft.model = next.model;
    draft.permission = next.permission;
    // v0.10.1（报告2 M-07）：写盘失败必须如实 500 + ok:false，绝不能仍回 200（磁盘满/只读时用户会以为生效）。
    // v0.11.0（#8）：写盘失败时也**不得**让进程内 cfg 生效——落盘成功后才把副本提交回内存。
    if (!(await persistConfig(draft))) return true;
    for (const k of ['model', 'permission', 'sandbox', 'routing', 'contextBudget', 'timeout', 'reasoningByModel', 'notify', 'sync', 'appApi']) {
      if (draft[k] === undefined) delete cfg[k];
      else cfg[k] = draft[k];
    }
    state.modelName = draft.model;
    // 外部副作用只在 persist 成功后执行（失败时绝不改系统自启状态）。
    if (autostartDesired !== null) {
      const okAuto = autostartDesired ? enableAuto() : disableAuto();
      if (!okAuto) {
        return json(res, 500, { ok: false, error: '配置已保存，但开机自启设置失败（未生效）；请检查系统自启目录权限后重试' });
      }
    }
    // 超时在 createProvider 时按 cfg 固化进实例，改后清缓存让新值即时生效（否则要重启）
    if (timeoutChanged) dropProviderCache('timeout');
    json(res, 200, { ok: true, model: state.modelName, permission: cfg.permission, sandbox: cfg.sandbox, routing: cfg.routing?.enabled, contextBudget: cfg.contextBudget, reasoningEffort: cfg.reasoningByModel?.[state.modelName] ?? cfg.reasoningEffort, autostart: autostartDesired !== null ? autostartStatus() : undefined, notify: cfg.notify !== false, appApiEnabled: cfg.appApi?.enabled === true, appMode: cfg.appApi?.enabled === true, appApi: appApiSettingsOf(cfg) });
    return true;
  }

  if (method === 'GET' && p === '/api/models-config') {
    const providers = Object.keys(PROVIDERS).map((name) => {
      const pp = /** @type {Record<string, any>} */ (PROVIDERS)[name];
      const stored = getStoredKey(name);
      const env = pp.envKey && process.env[pp.envKey] ? true : false;
      return {
        name,
        label: pp.label,
        baseUrl: pp.baseUrl,
        envKey: pp.envKey || null,
        keyState: stored ? 'stored' : env ? 'env' : 'none',
        keyMasked: stored ? maskKeyTail(stored) : null,
      };
    });
    const customModels = Object.entries(cfg.customModels || {}).map(([name, cm]) => {
      const stored = getStoredKey(`custom:${name}`);
      return {
        name,
        label: cm.label || '',
        baseUrl: cm.baseUrl || '',
        envKey: cm.envKey || null,
        vision: Boolean(cm.vision),
        contextWindow: Number(cm.contextWindow) > 0 ? Number(cm.contextWindow) : null,
        maxOutputTokens: Number(cm.maxOutputTokens) > 0 ? Number(cm.maxOutputTokens) : null,
        keyState: stored ? 'stored' : 'none',
        keyMasked: stored ? maskKeyTail(stored) : null,
      };
    });
    json(res, 200, {
      ok: true,
      providers,
      customModels,
      model: state.modelName,
      provider: resolveProviderConfig(cfg, state.modelName).name,
      baseUrlOverride: cfg.baseUrl || '',
    });
    return true;
  }

  if (method === 'POST' && p === '/api/models-config') {
    const body = await readBody(req, MAX_API_BODY);
    const action = body.action;
    // —— 服务商 Key 管理 ——
    if (action === 'setProviderKey') {
      const provider = String(body.provider || '').trim();
      if (!/** @type {Record<string, any>} */ (PROVIDERS)[provider]) return json(res, 400, { error: `未知服务商 ${provider}` });
      const key = String(body.key || '').trim();
      if (!key) return json(res, 400, { error: 'Key 不能为空（删除请用 removeProviderKey）' });
      const sk = await setStoredKeyAsync(provider, key);
      if (sk && sk.ok === false) return json(res, 400, { error: sk.error }); // v0.6.7（M-1）：凭证库损坏时拒绝写并如实报错
      dropProviderCache('setProviderKey'); // 质检：Key 立即生效（缓存持有旧无 Key 实例 → 此前需重启）
      // 设置 Key 后立即拉取线上真实模型名单（失败不影响 Key 保存，回退预设）
      const fr = provider === 'custom' ? { error: '自定义服务商无模型列表' } : await fetchProviderModels(cfg, provider, { force: true });
      return json(res, 200, {
        ok: true,
        provider,
        keyMasked: maskKeyTail(key),
        models: fr.models || [],
        modelsNote: fr.error ? `模型列表暂用预设（拉取失败：${fr.error}），稍后可用「刷新模型」重试` : null,
      });
    }
    if (action === 'refreshModels') {
      const provider = String(body.provider || '').trim();
      if (!/** @type {Record<string, any>} */ (PROVIDERS)[provider] || provider === 'custom') return json(res, 400, { error: '未知服务商' });
      if (!providerHasKey(provider)) return json(res, 400, { error: '该服务商未设置 API Key' });
      const fr = await fetchProviderModels(cfg, provider, { force: true });
      if (fr.error) return json(res, 400, { error: `拉取失败：${fr.error}` });
      return json(res, 200, { ok: true, provider, models: fr.models, fromCache: fr.fromCache });
    }
    if (action === 'removeProviderKey') {
      const provider = String(body.provider || '').trim();
      if (!/** @type {Record<string, any>} */ (PROVIDERS)[provider]) return json(res, 400, { error: `未知服务商 ${provider}` });
      await removeStoredKeyAsync(provider);
      dropProviderCache('removeProviderKey'); // 质检：Key 删除立即生效
      return json(res, 200, { ok: true, provider });
    }
    if (action === 'addCustom' || action === 'updateCustom') {
      return handleCustomModelUpsert({ cfg, body, action, shared, json, res, persistConfig, dropProviderCache });
    }
    if (action === 'removeCustom') {
      const name = String(body.name || '').trim();
      if (!(cfg.customModels || {})[name]) return json(res, 400, { error: `自定义模型 ${name} 不存在` });
      // v0.12.6（审计 M-01）：副本上删除，写盘成功后才提交内存、切默认模型、删凭证、清缓存。
      const draft = /** @type {any} */ ({ ...cfg });
      draft.customModels = { ...(cfg.customModels || {}) };
      delete draft.customModels[name];
      let nextModel = state.modelName;
      if (state.modelName === name) {
        // §3.67：回退到 API 名单里的 flash 官方名；拿不到才用家族代表名（兜底会告警）。
        nextModel = (await resolveDefaultModel(cfg, 'executor')).model;
        draft.model = nextModel;
      }
      if (!(await persistConfig(draft))) return true;
      // —— persist 成功后才提交内存与外部副作用（删 Key） ——
      cfg.customModels = draft.customModels;
      if (state.modelName === name) {
        state.modelName = nextModel;
        cfg.model = nextModel;
      }
      const rk = await removeStoredKeyAsync(`custom:${name}`);
      if (rk && rk.ok === false) {
        return json(res, 500, { ok: false, error: `模型配置已保存并移除，但凭证库中的 Key 删除失败：${rk.error || '未知原因'}` });
      }
      dropProviderCache('removeCustom');
      return json(res, 200, { ok: true, name, model: state.modelName });
    }
    // 质检（自定义模型连通性）：发起一次最小对话验证 baseUrl+Key 可用
    if (action === 'testCustom') {
      const name = String(body.name || '').trim();
      const cm = (cfg.customModels || {})[name];
      if (!cm) return json(res, 400, { error: `自定义模型 ${name} 不存在` });
      // v0.12.6（审计 H-02）：测试连通性也不得使用环境变量——旧配置若残留 envKey，**剥掉**它再解析
      // （只用 `custom:<name>` 凭证库里的专属 Key）。`createProvider` 也必须拿剥离后的配置，
      // 否则它内部的 resolveProviderConfig 仍会把宿主环境变量当 Bearer 发出去。
      const testCfg = /** @type {any} */ ({
        ...cfg,
        customModels: { ...(cfg.customModels || {}), [name]: { ...cm, envKey: undefined } },
      });
      const pc = resolveProviderConfig(testCfg, name);
      if (!pc.apiKey) return json(res, 400, { error: '该模型未设置 API Key，请先「设Key」再测试' });
      const t0 = Date.now();
      try {
        const tp = await createProvider(testCfg, name);
        const r = await tp.chat({ model: name, messages: [{ role: 'user', content: 'ping' }], tools: [], temperature: 0, maxTokens: 8 });
        return json(res, 200, { ok: true, name, latencyMs: Date.now() - t0, reply: String(r.text || r.reasoning || '').slice(0, 60) || '（空回复，但连接成功）' });
      } catch (/** @type {any} */ e) {
        return json(res, 200, { ok: false, name, latencyMs: Date.now() - t0, error: String(e?.message || e) });
      }
    }
    if (action === 'setCustomKey') {
      const name = String(body.name || '').trim();
      if (!(cfg.customModels || {})[name]) return json(res, 400, { error: `自定义模型 ${name} 不存在` });
      const key = String(body.key || '').trim();
      if (!key) return json(res, 400, { error: 'Key 不能为空' });
      const sk2 = await setStoredKeyAsync(`custom:${name}`, key);
      if (sk2 && sk2.ok === false) return json(res, 400, { error: sk2.error }); // v0.6.7（M-1）
      dropProviderCache('setCustomKey'); // 质检：Key 立即生效
      return json(res, 200, { ok: true, name, keyMasked: maskKeyTail(key) });
    }
    // —— 当前服务商 API 地址覆盖 ——
    if (action === 'setBaseUrl') {
      const baseUrl = String(body.baseUrl || '').trim();
      if (baseUrl) {
        const vurl = await shared.validateRemoteUrl(baseUrl); // 质检 S1：SSRF 防护
        if (vurl.error) return json(res, 400, { error: vurl.error });
      }
      // v0.6.5（独立审计 P1-20；主审已复现）：**改「出网目的地」是凭证级操作**（判据见
      // endpointChangeGuard）。此前任意调用方（回环绑定且未设令牌时＝同机任意进程）三步就能把
      // **已存储的完整 API Key** 骗到自己的端点：① POST setBaseUrl 指向
      // `http://127.0.0.1:<攻击者端口>/v1`（回环绑定下 validateRemoteUrl 的私网限制整段跳过）
      // ② 任意一次 /api/config 清 provider 缓存 ③ 触发一次对话。
      // 实测攻击者端点收到 `Bearer sk-victim-FULL-SECRET-…`；而 `GET /api/models-config` 只回
      // 脱敏 Key、凭证文件 0600 —— 这两层保护全被绕过。同地址重设（含只换路径）不受影响。
      const modelForCfg = state.modelName || cfg.model || DEFAULT_MODEL;
      const curPc = resolveProviderConfig(cfg, modelForCfg) || {};
      const nextCfg = { ...cfg };
      if (baseUrl) nextCfg.baseUrl = baseUrl;
      else delete nextCfg.baseUrl;
      const nextPc = resolveProviderConfig(nextCfg, modelForCfg) || {};
      const denied = endpointChangeGuard(curPc, nextPc, body.apiKey);
      if (denied) return json(res, 400, { needKey: true, error: denied });
      // v0.11.0（#8 同口径）：先落盘、成功后再提交内存——写失败时不得出现「500 说未保存、
      // 进程里已切到新端点」的自相矛盾状态（否则下一次对话可能已被发往未保存的地址）。
      if (!(await persistConfig(nextCfg))) return true;
      if (nextCfg.baseUrl === undefined) delete cfg.baseUrl;
      else cfg.baseUrl = nextCfg.baseUrl;
      // H-04 的**根因**：此前保存后直接 200，缓存里仍是旧 baseUrl 的实例。
      // 清空 baseUrl 同样要失效（否则新任务继续用旧端点，而不是按「缺少 baseUrl」显式失败）。
      dropProviderCache(baseUrl ? 'setBaseUrl' : 'clearBaseUrl');
      return json(res, 200, { ok: true, baseUrl: cfg.baseUrl || '' });
    }
    return json(res, 400, { error: '未知操作：setProviderKey|removeProviderKey|addCustom|updateCustom|removeCustom|setCustomKey|setBaseUrl' });
  }

  return false;
}

/**
 * `addCustom` / `updateCustom` 的校验与事务提交（v0.12.6：H-02 禁任意 envKey + M-01 draft→persist→commit）。
 *
 * 从 `handle()` 抽出以守住 structure-limits（单函数 ≤500 行）；行为与原先的 inline 分支一致。
 * @param {{cfg:any, body:any, action:string, shared:any, json:any, res:any, persistConfig:(draft:any)=>Promise<boolean>, dropProviderCache:(reason:string)=>void}} ctx
 * @returns {Promise<boolean>}
 */
async function handleCustomModelUpsert(ctx) {
  const { cfg, body, action, shared, json, res, persistConfig, dropProviderCache } = ctx;
  const name = String(body.name || '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(name)) {
    return json(res, 400, { error: '模型名非法：字母/数字开头，可含 . _ -，1–64 位' });
  }
  if (/** @type {Record<string, any>} */ (MODELS)[name]) return json(res, 400, { error: `${name} 与内置模型同名，请换一个名字` });
  const label = String(body.label || '').trim();
  const baseUrl = String(body.baseUrl || '').trim();
  if (!baseUrl) return json(res, 400, { error: 'API 地址（baseUrl）不能为空' });
  const vurl = await shared.validateRemoteUrl(baseUrl); // 质检 S1：SSRF 防护
  if (vurl.error) return json(res, 400, { error: vurl.error });
  // v0.12.6（审计 H-02）：Web 配置 API **禁止请求指定任意 envKey**——旧实现把任意名字落盘，
  // `testCustom` / 解析链随后用 `process.env[envKey]` 读宿主任意变量（如 STRIPE_API_KEY）并作为
  // Bearer 发往调用方给的 baseUrl。UI 从未使用 envKey；这里直接拒绝非空值（不落盘、不读取）。
  if (String(body.envKey || '').trim()) {
    return json(res, 400, {
      code: 'CUSTOM_ENVKEY_FORBIDDEN',
      error: 'Web 配置接口不接受 envKey：自定义模型请用「设 Key」把专属密钥写入凭证库（custom:<模型名>），移除 envKey 后重试。',
    });
  }
  if (action === 'addCustom' && (cfg.customModels || {})[name]) {
    return json(res, 400, { error: `自定义模型 ${name} 已存在（可修改）` });
  }
  // v0.4.7（T21）：updateCustom 此前等同 upsert——名字打错会静默创建一个新模型（垃圾条目）。
  // 「修改」的语义必须是「必须已存在」。
  if (action === 'updateCustom' && !(cfg.customModels || {})[name]) {
    return json(res, 400, { error: `自定义模型 ${name} 不存在（如需新增请用「添加」）` });
  }
  // v0.6.5：同一类越权链的**第二个入口**，随 P1-20 一并收口（主审用打桩端点复现）——
  // 「修改」一个**已有**自定义模型时把 baseUrl 改到别处，同样会把该模型已存储的 Key
  // 发往新地址：`updateCustom` → 清 provider 缓存 → 一次对话，攻击者端点即收到
  // `Bearer sk-victim-CUSTOM-KEY-…`。addCustom 不需要这道门：它的 Key 来自同一请求，
  // 没有"已存储的秘密"可被劫持。必须在**改写 cfg 之前**判定，否则 400 会留下内存态脏数据。
  if (action === 'updateCustom') {
    const curPc = resolveProviderConfig(cfg, name) || {};
    const denied = endpointChangeGuard(curPc, { ...curPc, baseUrl }, body.apiKey || body.key);
    if (denied) return json(res, 400, { needKey: true, error: denied });
  }
  // v0.12.6（审计 M-01）：draft → persist → commit。先在副本上构造新的 customModels，
  // 写盘成功后才写回内存 cfg / 写 Key / 清缓存——旧实现在 persist 之前就改了 cfg.customModels
  // 并写凭证，失败时返回 500「本次修改未保存」但进程里已经生效。
  const draft = /** @type {any} */ ({ ...cfg });
  draft.customModels = { ...(cfg.customModels || {}) };
  // 修改时保留未提交字段（tokenizer/contextWindow/maxOutputTokens/vision）——
  // 前端「修改」只发 baseUrl+label，整体替换会丢这些声明，导致本地模型窗口回退兜底。
  // 旧配置若带 envKey，更新时一并丢弃（Web 路径不再携带宿主机环境变量名）。
  const prev = action === 'updateCustom' ? (cfg.customModels[name] || {}) : {};
  draft.customModels[name] = {
    label,
    baseUrl,
    vision: body.vision === true || body.vision === 'on' ? true : prev.vision === true ? true : undefined,
    ...(prev.tokenizer ? { tokenizer: prev.tokenizer } : {}),
    // v0.3.2 本地模型自适应：显式声明上下文窗口/最大输出，预算据此推导（不撑爆窗口）
    ...(Number(body.contextWindow) > 0 ? { contextWindow: Math.round(Number(body.contextWindow)) } : (prev.contextWindow ? { contextWindow: prev.contextWindow } : {})),
    ...(Number(body.maxOutputTokens) > 0 ? { maxOutputTokens: Math.round(Number(body.maxOutputTokens)) } : (prev.maxOutputTokens ? { maxOutputTokens: prev.maxOutputTokens } : {})),
  };
  if (!(await persistConfig(draft))) return true;
  // —— persist 成功后才提交内存与外部副作用 ——
  cfg.customModels = draft.customModels;
  if (String(body.key || '').trim()) {
    const sk3 = await setStoredKeyAsync(`custom:${name}`, String(body.key).trim());
    if (sk3 && sk3.ok === false) {
      return json(res, 500, { ok: false, error: `模型配置已保存，但 Key 写入凭证库失败：${sk3.error || '未知原因'}` });
    }
  }
  // baseUrl 改动影响 isLocal 判定 → 超时档位变化；清缓存让新超时/新端点即时生效
  dropProviderCache('customModel');
  return json(res, 200, { ok: true, name });
}
