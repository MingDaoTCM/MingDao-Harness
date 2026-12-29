// DeepSeek「应用全家桶」API 客户端（v0.8.0）。
//
// 背景：2026-11-13 DeepSeek 把 App 的对话能力直接开在原有 API 上——联网搜索、深度思考搜索、
// 阅读链接、文件输入、安全校验、会话标题、日期/位置提醒；语音与 OCR/ASR/TTS 另开独立接口。
// 参考：https://api-docs.deepseek.com/guides/build_a_chatbot 与 https://github.com/deepseek-ai/chat-demo
//
// 为什么对本项目是**性能**改进（不是又一个功能）：
//   · 搜索/阅读由**服务端**执行：一次请求内多步完成，客户端不再「模型→工具→再发一次全上下文」
//     来回倒腾。会话越长，省下的重发 token 与往返延迟越多。
//   · 会话标题随 `message_delta` 一次返回：省掉 MDH 原本单独调用一次模型的标题生成（每会话 1 次请求）。
//   · 文件（PDF/Office/图片）由服务端解析成图文混排上下文：客户端不再整包读文本再塞进消息。
//
// 协议要点（以官方文档与 chat-demo 源码为准）：
//   · 会话：POST {base}/anthropic/v1/messages（Anthropic Messages 风格，`x-api-key` 鉴权）；
//   · 文件：POST {base}/anthropic/v1/files（multipart，`purpose` 字段必须排在 `file` 之前；
//     引用文件的请求要带 `anthropic-beta: files-api-2025-04-14`）；
//   · 语音：POST {base}/v1/tools/asr（multipart）、POST {base}/v1/tools/tts（JSON，返回裸 PCM）；
//   · 服务端工具（`deepseek_web_search` / `deepseek_read_url`）**不能与客户端工具同时声明**，
//     所以这条路径只用于「纯对话/搜索」模式；动作类 Agent 回合仍走 tools + OpenAI 兼容路径。
//
// 本模块保持零依赖、可注入 fetch（单测不触网）。

/** 支持应用全家桶能力的默认模型（官方：V4.1-Flash / deepseek-flash）。 */
export const APP_DEFAULT_MODEL = 'deepseek-flash';

/**
 * 应用请求的默认 `max_tokens`（v0.14.0，审计 M-01）。
 *
 * 此前全仓没有任何调用方传 `max_tokens`，输出上限完全由平台默认值决定、用户不可控。
 * 保守取 8192（官方文档未给统一默认上限；需要更长输出时用 `appApi.maxTokens` 调大）。
 */
export const APP_DEFAULT_MAX_TOKENS = 8192;
/** 应用请求总时长默认上限（毫秒；`appApi.timeoutMs` 可配置；v0.14.0，M-02）。 */
export const APP_DEFAULT_TIMEOUT_MS = 600000;
/** 应用流空闲超时默认值（毫秒；每次收到数据重置；`appApi.idleTimeoutMs` 可配置；v0.14.0，M-02）。 */
export const APP_DEFAULT_IDLE_TIMEOUT_MS = 60000;
/**
 * 单轮流式聚合内容上限：8 MiB（v0.14.0，审计 M-06）。
 * 统计正文/思考 delta、引用与原始内容块的字节；超限立即中止并保留已产出的可读前文。
 */
export const MAX_AGG_TEXT_BYTES = 8 * 1024 * 1024;
/** SSE 单行上限：1 MiB（v0.14.0，M-06：无换行的超长行不得无限撑大缓冲）。 */
export const MAX_SSE_LINE_BYTES = 1024 * 1024;
/** 单轮原始内容块数量上限：500（v0.14.0，M-06）。 */
export const MAX_BLOCKS = 500;

/**
 * 官方明确支持应用全家桶（server tools / safety_check / title）的模型 ID **精确表**。
 *
 * 为什么必须是精确表而不是子串匹配：v0.8.1 用 `/deepseek-flash/i`，会让
 * `custom-deepseek-flash-experimental`、`notdeepseek-flash` 这类名字通过能力门；
 * 请求随后带着服务端工具打到上游 → 400，用户只看到晦涩错误。
 *
 * 表里只放**官方 API id**。旧名/别名（如 models.js 的兼容别名）不在这里硬编码字面量：
 * 它们统一走 `resolveAppModel()` 的回落（等价到同一个官方模型），避免默认模型名散落多处
 * （`test/smoke.js` §86 的结构守卫：旧名字面量只允许出现在 `src/models.js`）。
 * 新增官方模型必须同时改这张表与回归断言，不写无边界正则。
 */
export const APP_TOOL_MODEL_IDS = Object.freeze([APP_DEFAULT_MODEL]);

/** 引用 Files API 上传文件时必带的 beta 头。 */
export const FILES_BETA = 'files-api-2025-04-14';

/** 上传文件默认有效期：1 小时（官方 expires_after[seconds] 下限也是 3600）。 */
export const APP_FILE_DEFAULT_EXPIRES_SECONDS = 3600;
/** 官方 expires_after[seconds] 允许范围：1 小时 ~ 30 天。 */
export const APP_FILE_MIN_EXPIRES_SECONDS = 3600;
export const APP_FILE_MAX_EXPIRES_SECONDS = 30 * 24 * 60 * 60;

/**
 * 归一化上传文件的过期秒数：未给/非法 → 默认 1 小时；**显式 null** → 0（不设过期，仅 API 调用方用）。
 *
 * 官方 Files API：`expires_after[anchor]=created_at` + `expires_after[seconds]` 必须成对出现，
 * seconds 介于 3600 与 2592000 之间；两字段都省略时文件**永久**保存（v0.12.5 审计 H-05）。
 * 配置层 `normalizeAppApi` 对 0/负值/越界一律回落默认 3600（保守：绝不因配置写错变成永久）。
 * @param {any} value
 * @returns {number}
 */
export function normalizeAppFileExpiresSeconds(value) {
  if (value === null) return 0;
  if (value === undefined) return APP_FILE_DEFAULT_EXPIRES_SECONDS;
  const n = Number(value);
  if (!Number.isFinite(n) || n < APP_FILE_MIN_EXPIRES_SECONDS || n > APP_FILE_MAX_EXPIRES_SECONDS) {
    return APP_FILE_DEFAULT_EXPIRES_SECONDS;
  }
  return Math.round(n);
}

/** TTS 返回的裸 PCM 参数（官方：24kHz、单声道、16-bit 小端）。 */
export const TTS_SAMPLE_RATE = 24000;

/**
 * 去掉尾部斜杠的 API 根（如 `https://api.deepseek.com`）。
 * @param {string} baseUrl
 * @returns {string}
 */
export function apiRoot(baseUrl) {
  // 兼容三种常见写法：`https://api.deepseek.com`、`.../v1`（OpenAI 兼容预设）、`.../anthropic/v1`。
  // 不归一就会拼成 `/v1/anthropic/v1/messages`（404）——provider.appChat 直接透传 baseUrl 时必须挡住。
  let s = String(baseUrl || '').trim().replace(/\/+$/, '');
  s = s.replace(/\/anthropic\/v1$/i, '').replace(/\/+$/, '');
  s = s.replace(/\/v1$/i, '').replace(/\/+$/, '');
  return s;
}

// ---------------------------------------------------------------------------
// 应用模式端点绑定（v0.12.6，审计 H-03）
//
// 缺陷：应用模式从 `resolveProviderConfig(cfg, 'deepseek-flash')` 取 `baseUrl`，而该函数用
// **全局** `cfg.baseUrl` 覆盖 provider 预设；`apiKey` 却按 provider 名（deepseek）解析。于是
// `{provider:'openai', baseUrl:'https://api.openai.com/v1', model:'gpt-5'}` 时应用模式回落
// `deepseek-flash`、拿 DeepSeek Key、却把请求发往 api.openai.com（Key 外泄）。
//
// 修法：应用模式端点**只**由应用专属配置决定（`MINGDAO_APP_BASEURL` 显式覆盖 > `appApi.baseUrl`
// > 官方默认根）；全局 `cfg.baseUrl` / `provider` / `customModels` 一律不参与。请求前再校验最终
// origin 属于允许列表（官方 origin + 显式 appApi.baseUrl 的 origin + 显式环境变量覆盖的 origin），
// 不一致即 fail-closed 并给出可读错误——**不发任何请求**。
// ---------------------------------------------------------------------------

/** 应用接口官方默认 API 根（固定值；绝不读取全局 cfg.baseUrl）。 */
export const APP_API_DEFAULT_BASE_URL = 'https://api.deepseek.com';
/** 应用接口始终允许的官方 origin。 */
export const APP_API_OFFICIAL_ORIGINS = Object.freeze(['https://api.deepseek.com']);

/** @param {string} hostname */
function isLoopbackHostname(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '127.0.0.1' || h === '::1';
}

/**
 * 校验一个应用接口 baseUrl 的 URL 形态（语法 / 协议 / 凭据 / 回环）。
 * 只判 URL 本身，不判 allowlist；allowlist 由 `resolveAppEndpoint` 统一判定。
 * @param {string} raw
 * @returns {{ok: true, origin: string, root: string} | {ok: false, error: string}}
 */
export function checkAppEndpointUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return { ok: false, error: '应用接口地址为空' };
  /** @type {URL} */
  let u;
  try {
    u = new URL(s);
  } catch {
    return { ok: false, error: `应用接口地址不是合法 URL：${s}` };
  }
  if (u.username || u.password) {
    return { ok: false, error: '应用接口地址不得包含用户名/口令（userinfo）' };
  }
  // 审计 L-03（v0.14.0）：baseUrl 是「API 根」而不是完整端点——`apiRoot()` 用字符串拼
  // `/anthropic/v1/messages`，带 `?query` / `#hash` 会把路径拼到查询/片段里（上游 404/422，
  // 错误信息难懂）。这里在解析阶段直接拒绝，要求把参数放到请求侧而不是 baseUrl。
  if (u.search || u.hash) {
    return { ok: false, error: '应用接口地址不得包含查询参数（?…）或片段（#…），请只填 API 根（如 https://api.deepseek.com）' };
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    return { ok: false, error: `应用接口地址协议 ${u.protocol} 不受支持（仅 https；本机回环可 http）` };
  }
  if (u.protocol === 'http:' && !isLoopbackHostname(u.hostname)) {
    return { ok: false, error: `应用接口地址必须使用 https（仅本机回环允许 http）：${u.origin}` };
  }
  return { ok: true, origin: u.origin, root: apiRoot(s) };
}

/**
 * 最终 origin 是否在允许列表内（默认只允许官方 origin；显式 appApi.baseUrl / MINGDAO_APP_BASEURL
 * 的 origin 由 `resolveAppEndpoint` 加入列表后再调用本函数）。
 * @param {string} origin
 * @param {readonly string[]} [allowedOrigins]
 * @returns {boolean}
 */
export function isAppEndpointOriginAllowed(origin, allowedOrigins = APP_API_OFFICIAL_ORIGINS) {
  return Array.isArray(allowedOrigins) && allowedOrigins.includes(String(origin || ''));
}

/**
 * 解析应用模式最终的 API 根（CLI / Web / provider.appChat 的单一来源）。
 *
 * 选择顺序：`MINGDAO_APP_BASEURL`（显式运维/测试注入） > `cfg.appApi.baseUrl` > 官方默认根。
 * 最终 origin 必须属于允许列表；允许列表 = 官方 origin ∪ 显式配置的 appApi.baseUrl origin ∪
 * 显式 MINGDAO_APP_BASEURL origin。**全局 cfg.baseUrl 从不参与选择，也不进入允许列表**——
 * 即使未来有代码误把全局 baseUrl 塞进候选，这里的 origin 校验也会 fail-closed。
 * @param {any} cfg
 * @param {Record<string, string|undefined>} [env]
 * @returns {{ok: true, baseUrl: string, origin: string, source: 'env'|'config'|'default', allowedOrigins: string[]} | {ok: false, code: string, error: string}}
 */
export function resolveAppEndpoint(cfg, env = globalThis.process?.env || {}) {
  const envRaw = String(env?.MINGDAO_APP_BASEURL || '').trim();
  const configuredRaw = String(cfg?.appApi?.baseUrl || '').trim();
  /** @type {Set<string>} */
  const allowed = new Set(APP_API_OFFICIAL_ORIGINS);
  for (const raw of [configuredRaw, envRaw]) {
    if (!raw) continue;
    const checked = checkAppEndpointUrl(raw);
    if (checked.ok) allowed.add(checked.origin);
  }
  const source = envRaw ? 'env' : configuredRaw ? 'config' : 'default';
  const chosenRaw = envRaw || configuredRaw || APP_API_DEFAULT_BASE_URL;
  const chosen = checkAppEndpointUrl(chosenRaw);
  if (!chosen.ok) {
    return {
      ok: false,
      code: 'APP_ENDPOINT_REJECTED',
      error: `应用接口地址被拒绝（${source}，fail-closed，本次未发送任何请求）：${chosen.error}`,
    };
  }
  if (!isAppEndpointOriginAllowed(chosen.origin, [...allowed])) {
    return {
      ok: false,
      code: 'APP_ENDPOINT_REJECTED',
      error: `应用接口地址 origin ${chosen.origin} 不在允许列表（${[...allowed].join(', ')}）内——fail-closed，本次未发送任何请求。`,
    };
  }
  return { ok: true, baseUrl: chosen.root, origin: chosen.origin, source, allowedOrigins: [...allowed] };
}

/**
 * 是否是可开启应用工具的模型（精确匹配官方 id，不做任意子串匹配）。
 * 不是它时**不要**下发 server tools / safety_check / title——否则 400。
 * 大小写与首尾空白归一后再查表（` DeepSeek-Flash ` 视为同一个官方 id）。
 * @param {string} model
 * @returns {boolean}
 */
export function supportsAppTools(model) {
  const id = String(model || '').trim().toLowerCase();
  return Boolean(id) && APP_TOOL_MODEL_IDS.includes(id);
}

/**
 * 解析本次应用请求实际使用的模型，同时**暴露“发生了回落”这一事实**（审计 M-9）。
 *
 * 为什么不能只返回字符串：`resolveAppModel()` 对不支持的模型一律回落 `deepseek-flash`，
 * 但调用方看不到“用户配的 pro 被换成了 flash”——能力与价格都变了却零提示。
 * 这里把候选值与 `fellBack` 一起返回，CLI / Web 据此给可见提示；判据仍只有这一份。
 * @param {any} cfg
 * @returns {{model: string, configured: string, fellBack: boolean}}
 */
export function resolveAppModelInfo(cfg) {
  const appModel = cfg && typeof cfg === 'object' ? cfg.appApi?.model : undefined;
  const candidate = typeof appModel === 'string' && appModel.trim()
    ? appModel.trim()
    : (cfg && typeof cfg === 'object' && typeof cfg.model === 'string' ? cfg.model.trim() : '');
  const supported = supportsAppTools(candidate);
  return {
    model: supported ? candidate : APP_DEFAULT_MODEL,
    configured: candidate,
    // 只有“用户确实配了一个模型、且它不被支持”才算回落；完全没配置时用默认值是正常缺省，不该刷提示。
    fellBack: Boolean(candidate) && !supported,
  };
}

/**
 * 解析本次应用请求实际使用的模型：`cfg.appApi.model` 优先，其次 `cfg.model`；
 * 候选值经 `supportsAppTools()` 校验，**不支持或缺失一律回落 `APP_DEFAULT_MODEL`**。
 *
 * 为什么必须在这里收口：CLI（`commands/app.js`）、Web（`web/app-mode.js`）与配置归一化
 * 如果各自保留一份“未支持也照发”的解析，就会出现「闸门看的是 flash、实际发的是 pro」，
 * 请求携带服务端工具 → 上游 400。单一判据保证三处结论一致。
 * @param {any} cfg
 * @returns {string}
 */
export function resolveAppModel(cfg) {
  return resolveAppModelInfo(cfg).model;
}

/**
 * 构造 Messages 请求体（纯函数，便于逐条钉边界）。
 * @param {{model?: string, system?: string, messages?: any[], thinking?: boolean, search?: boolean, readUrl?: boolean, safetyLevel?: 'high'|'low'|'off', title?: boolean, maxTokens?: number}} [opts]
 * @returns {Record<string, any>}
 */
export function buildAppRequest({
  model = APP_DEFAULT_MODEL,
  system,
  messages = [],
  thinking = false,
  search = false,
  readUrl = true,
  safetyLevel = 'high',
  title = false,
  maxTokens,
} = {}) {
  /** @type {Record<string, any>} */
  // `stream: true` 是**协议必填**：本客户端只会走 SSE。不下发时上游可能回整包 JSON，
  // v0.8.1 会把它当空流返回 ok:true（静默丢正文）。T01：固定写入，不提供关流开关。
  const body = { model, messages, stream: true };
  if (system) body.system = String(system);
  body.thinking = { type: thinking ? 'enabled' : 'disabled' };
  /** @type {any[]} */
  const tools = [];
  // 阅读链接默认开（与官方 demo 一致）；搜索开关单独控制（含「边想边搜」）。
  if (readUrl) tools.push({ type: 'deepseek_read_url', name: 'deepseek_read_url' });
  if (search) tools.push({ type: 'deepseek_web_search', name: 'deepseek_web_search' });
  if (tools.length) body.tools = tools;
  if (safetyLevel && safetyLevel !== 'off') body.safety_check = { level: safetyLevel };
  if (title) body.title = { enabled: true };
  if (maxTokens) body.max_tokens = maxTokens;
  return body;
}

/** `tool_use_id → 该次调用对应的 search/fetch 配对记录` 的索引（挂在聚合结果对象上）。
 *  官方明确：**按 tool_use_id 配对**，因为多个调用会先全部到达、结果随后才到（深度思考搜索尤甚）；
 *  键只取 `ev.content_block.tool_use_id`（结果块）与 `ev.content_block.id`（调用块）——
 *  外层 `ev.tool_use_id` 不是协议字段，v0.8.1 读错位置导致结果块全部成了孤儿。
 *  未知/缺失 ID **不再回落“最后一个 search”**：宁可不配对（进 blocks 供诊断），也不能把 A 的结果
 *  静默挂到 B 上。配对记录形如 `{ kind:'search', item, resultBlock }` /
 *  `{ kind:'fetch', item, resultItem, resultBlock }`。 */
const pairIndex = new WeakMap();

/** @param {any} out */
function pairingOf(/** @type {any} */ out) {
  let m = pairIndex.get(out);
  if (!m) {
    m = new Map();
    pairIndex.set(out, m);
  }
  return /** @type {Map<string, any>} */ (m);
}

/** `content_block.index → out.rawBlocks 里的原始块` 的索引（与 pairIndex 同款：按 out 隔离，
 *  不往返回对象上塞非协议字段）。text/thinking/signature delta 靠它回填到对应原始块。 */
const rawIndex = new WeakMap();

/** @param {any} out */
function rawIndexOf(/** @type {any} */ out) {
  let m = rawIndex.get(out);
  if (!m) {
    m = new Map();
    rawIndex.set(out, m);
  }
  return /** @type {Map<number, any>} */ (m);
}

/**
 * 原始协议块的**深拷贝**。
 *
 * 为什么不用 `structuredClone`：与 `web/app-mode.js#cloneProtocol` 同口径——历史/事件里可能混入
 * `instanceof` 未知的普通对象，递归拷贝只保留可枚举自有字段，不会因运行时特性差异整段抛错；
 * 同时保证聚合结果与上游事件对象**不共享引用**（调用方改事件不会污染已聚合的原始块）。
 * @param {any} value
 * @returns {any}
 */
function cloneRawBlock(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(cloneRawBlock);
  /** @type {Record<string, any>} */
  const out = {};
  for (const key of Object.keys(value)) out[key] = cloneRawBlock(value[key]);
  return out;
}

/** @param {any} out @returns {any[]} */
function rawBlocksOf(/** @type {any} */ out) {
  if (!Array.isArray(out.rawBlocks)) out.rawBlocks = [];
  return out.rawBlocks;
}

/**
 * 支持语言的星期名（下标 0=周日 … 6=周六）。
 *
 * 为什么必须按语言查表（v0.12.1 真机事故的直接原因）：
 * 官方 `latest_reminder` 的 content 是 `<date>,<weekday>,<location>,<platform>,<language>`，
 * 且 **weekday 必须是 language 那种语言的写法**。v0.11.1 里 weekday 恒为英文、language 默认 `中文`，
 * 于是发出 `2026-12-13,Sunday,,Web,中文`，服务端 400：
 *   `weekday 'Sunday' does not match date 2026-12-13 in language '中文', expected '星期日'`。
 * 这条错误会让**应用模式的每一次首问**都失败——比"少个功能"严重得多。
 */
export const LATEST_REMINDER_WEEKDAYS = Object.freeze({
  中文: ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'],
  English: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
  日本語: ['日曜日', '月曜日', '火曜日', '水曜日', '木曜日', '金曜日', '土曜日'],
  한국어: ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'],
  Español: ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'],
  Français: ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'],
});

/** 官方只接受这两个 platform 取值。 */
export const LATEST_REMINDER_PLATFORMS = Object.freeze(['App', 'Web']);

/** 本地时区的 YYYY-MM-DD（官方明确：换 UTC 会在跨时区差一天）。 */
function localDateText(/** @type {Date} */ now) {
  const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * 把「日期/星期/地点/渠道/语言」拼成官方约定的 latest_reminder 文本。
 *
 * 不变式（失败即降级，绝不输出会让服务端 400 的组合）：
 *   · language 必须是已知语言，否则回落 `English`；
 *   · weekday 必须取自**同一语言**的星期表（也与日期一致）；
 *   · platform 只能是 `App` / `Web`，其它回落 `Web`；
 *   · location 是自由文本但**不能含逗号**（会破坏五段结构），含逗号时整体丢弃并留空。
 * 官方 demo：`2026-11-14,Saturday,浙江杭州,Web,中文`。
 * @param {{now?: Date, weekday?: string, location?: string, channel?: string, language?: string}} [opts]
 * @returns {string}
 */
export function buildLatestReminder({ now = new Date(), weekday, location = '', channel = 'Web', language = '中文' } = {}) {
  const lang = Object.prototype.hasOwnProperty.call(LATEST_REMINDER_WEEKDAYS, language) ? language : 'English';
  const table = LATEST_REMINDER_WEEKDAYS[/** @type {keyof typeof LATEST_REMINDER_WEEKDAYS} */ (lang)];
  const platform = LATEST_REMINDER_PLATFORMS.includes(channel) ? channel : 'Web';
  const date = localDateText(now);
  const wd = weekday || table[now.getDay()];
  const loc = String(location || '').includes(',') ? '' : String(location || '');
  return [date, wd, loc, platform, lang].join(',');
}

/**
 * 解析 latest_reminder 文本；**不合法返回 null**（调用方据此降级为"不注入"，绝不把坏格式发给服务端）。
 * 校验项与官方报错一一对应：五段、日期真实存在、weekday 与 date+language 一致、platform 合法、language 已知。
 * @param {unknown} text
 * @returns {{date: string, weekday: string, location: string, platform: string, language: string} | null}
 */
export function parseLatestReminder(text) {
  const parts = String(text == null ? '' : text).split(',');
  if (parts.length !== 5) return null;
  const [date, weekday, location, platform, language] = parts;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const d = new Date(date + 'T00:00:00');
  if (Number.isNaN(d.getTime()) || localDateText(d) !== date) return null;
  const table = LATEST_REMINDER_WEEKDAYS[/** @type {keyof typeof LATEST_REMINDER_WEEKDAYS} */ (language)];
  if (!table) return null;
  if (table[d.getDay()] !== weekday) return null;
  if (!LATEST_REMINDER_PLATFORMS.includes(platform)) return null;
  return { date, weekday, location, platform, language };
}

/** `parseLatestReminder()` 的布尔形式。 */
export function isValidLatestReminder(/** @type {unknown} */ text) {
  return parseLatestReminder(text) !== null;
}

/**
 * 本轮应用请求要注入的 latest_reminder 文本（CLI 与 Web 的唯一来源）。
 *
 * 地点是可选字段（官方允许为空，但**不能含逗号**——latest_reminder 是五段逗号结构，
 * 含逗号会整段被丢弃）：本机没有可靠的地点来源，所以只从环境变量 `MINGDAO_APP_LOCATION` 取
 * （用户知情配置），缺省留空——绝不猜城市/时区名。含逗号时丢弃地点并告警一次（L-03）。
 * 日期仍取**本地**时区（官方明确：换 UTC 会在跨时区差一天）。
 * @param {{now?: Date, location?: string, channel?: string, language?: string}} [opts]
 * @returns {string}
 */
export function appLatestReminder({
  now = new Date(),
  location = String(process.env.MINGDAO_APP_LOCATION || '').trim(),
  channel = 'Web',
  language = '中文',
} = {}) {
  if (String(location || '').includes(',') && !appLocationCommaWarned) {
    appLocationCommaWarned = true;
    try {
      console.warn('[MingDao] MINGDAO_APP_LOCATION 含逗号：latest_reminder 的地点会被整体丢弃（官方五段逗号结构不允许逗号）。请改成不含逗号的地名。');
    } catch { /* 告警失败不影响请求 */ }
  }
  return buildLatestReminder({ now, location, channel, language });
}

/** 含逗号地点只告警一次（避免每个回合刷屏；v0.14.0，L-03）。 */
let appLocationCommaWarned = false;

/**
 * 把 latest_reminder 文本按官方约定接进 `messages`（审计 H-4：此前 `buildLatestReminder`
 * 只有定义与单测、主路径零调用，联网搜索拿不到当前日期/地点 → 命中历史内容）。
 *
 * 官方形状**不是** system 前缀，而是一条独立消息：
 *   `{ role: 'latest_reminder', content: '<date>,<weekday>,<location>,<platform>,<language>' }`，
 * 必须**紧贴**在它所属的 `user` 消息之前（否则 400），且 `content` 必须是字符串（否则 422）。
 * 这里注入到“最后一条 user”之前——即本轮提问；历史轮次的 reminder 允许不补（只降低缓存命中）。
 *
 * 幂等（可重复调用）：
 *   · 该 user 之前已是同一文本的 reminder → 原样返回，不叠加；
 *   · 文本不同（时钟变化 / 旧文本残留）→ 只替换那一条，不新增第二条；
 *   · reminder 为空 / 没有 user 消息 → 返回输入副本（不注入、不抛错）。
 * 纯函数：不改入参，返回新数组（浅拷贝，元素对象复用）。
 * @param {any[]} messages
 * @param {string} reminder
 * @returns {any[]}
 */
export function withLatestReminder(messages, reminder) {
  const list = Array.isArray(messages) ? messages : [];
  const out = list.slice();
  const line = String(reminder ?? '').trim();
  if (!line) return out;
  // 宁可**不注入**也不发坏格式：官方会整条请求 400（v0.12.1 真机事故），
  // 少一条 reminder 只影响日期感知，发坏格式则整轮回答都拿不到。
  if (!isValidLatestReminder(line)) return out;
  let at = -1;
  for (let i = out.length - 1; i >= 0; i -= 1) {
    const m = out[i];
    if (m && typeof m === 'object' && m.role === 'user') {
      at = i;
      break;
    }
  }
  if (at < 0) return out;
  const prev = at > 0 ? out[at - 1] : null;
  if (prev && typeof prev === 'object' && prev.role === 'latest_reminder') {
    if (String(prev.content ?? '').trim() === line) return out;
    out[at - 1] = { ...prev, content: line };
    return out;
  }
  out.splice(at, 0, { role: 'latest_reminder', content: line });
  return out;
}

/**
 * 解析一行 SSE（`event:` / `data:` / 注释 / 空行）。返回 null 表示这行不产生事件。
 * 注意：流式路径**不**用它逐行解析——多行 `data:` 必须按事件合并（见 `feedSseLine`），
 * 这里保留给“单行形状”断言与外部诊断。
 * @param {string} line
 * @returns {{event?: string, data?: string}|null}
 */
export function parseSseLine(line) {
  const s = String(line || '');
  if (!s || s.startsWith(':')) return null; // 空行与 keep-alive 注释
  if (s.startsWith('event:')) return { event: s.slice(6).trim() };
  if (s.startsWith('data:')) return { data: s.slice(5).trim() };
  return null;
}

/**
 * 流式 SSE 帧累积状态：一个事件由若干 `event:` / `data:` 行组成，空行结束。
 * @typedef {{event: string, dataLines: string[]}} SseState
 */

/** @returns {SseState} */
function createSseState() {
  return { event: '', dataLines: [] };
}

/**
 * 结束当前事件。同一事件的多个 `data:` 行按 SSE 规范用 `\n` 拼接后交给 JSON 解析；
 * 没有 `data:` 行的事件不产生负载（返回 null）。
 * @param {SseState} state
 * @returns {{event: string, data: string}|null}
 */
function finishSseEvent(state) {
  if (!state.dataLines.length) {
    state.event = '';
    return null;
  }
  const evt = { event: state.event || 'message', data: state.dataLines.join('\n') };
  state.event = '';
  state.dataLines = [];
  return evt;
}

/**
 * 喂入一行（调用方已去掉行尾 `\n` / `\r\n`）。
 * 空行 = 事件定界；`:` 开头是注释/keep-alive；`event:` / `data:` 累积。
 * EOF 的末尾残行也走这里，再由 `finishSseEvent()` 兜底没有空行收尾的残留事件。
 * @param {SseState} state
 * @param {string} line
 * @returns {{event: string, data: string}|null}
 */
function feedSseLine(state, line) {
  if (line === '') return finishSseEvent(state);
  if (line.startsWith(':')) return null;
  const colon = line.indexOf(':');
  const field = colon < 0 ? line : line.slice(0, colon);
  let value = colon < 0 ? '' : line.slice(colon + 1);
  if (value.startsWith(' ')) value = value.slice(1); // SSE：冒号后的单个前导空格属于语法
  if (field === 'event') state.event = value.trim();
  else if (field === 'data') state.dataLines.push(value);
  return null;
}

/**
 * 把字节数格式化成可读单位（错误文案里同时给阈值与单位）。
 * @param {number} bytes
 * @returns {string}
 */
function formatByteSize(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '0 B';
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MiB`;
  if (n >= 1024) return `${(n / 1024).toFixed(2)} KiB`;
  return `${n} B`;
}

/**
 * 解析 `Retry-After` 响应头为毫秒（支持秒数与 HTTP 日期；上限 60 秒）。解析不了返回 0。
 * @param {any} headers
 * @returns {number}
 */
function retryAfterMsOf(headers) {
  /** @type {any} */
  const raw = headers?.get?.('retry-after');
  if (raw === null || raw === undefined || raw === '') return 0;
  const secs = Number(raw);
  if (Number.isFinite(secs) && secs >= 0) return Math.min(60000, Math.round(secs * 1000));
  const at = Date.parse(String(raw));
  if (Number.isFinite(at)) return Math.max(0, Math.min(60000, at - Date.now()));
  return 0;
}

/** 可重试的 HTTP 状态（仅在尚未收到任何 SSE 数据前；v0.14.0，M-02）。 */
const APP_RETRYABLE_HTTP_STATUS = Object.freeze([429, 502, 503, 504]);

/**
 * 流式调用 Messages API，边解析边回调；返回聚合结果 + 机器可读终态。
 *
 * `outcome` 是 T01 的单一真源：
 *   · `'ok'`        —— 收到 `message_stop`，正文完整；
 *   · `'truncated'` —— EOF 前没有 `message_stop`（连接提前结束，半截不能算成功）；
 *   · `'failed'`    —— 非 SSE 2xx、坏 JSON 帧、`event:error` / `{error}` 帧、reader 异常、HTTP 错误；
 *   · `'refused'`   —— `stop_reason:'refusal'`（安全复审拒答，Web 层据此撤回已流出正文）。
 * `ok === true` **仅当** `outcome === 'ok'`；其余终态即使有部分正文也必须失败。
 *
 * v0.14.0（M-01/M-02/M-06）新增：
 *   · `truncatedByLength` —— `stop_reason === 'max_tokens'` 的机器可读标记（仍算 ok，但必须提示）；
 *   · `idleTimeoutMs` —— 流空闲超时（每次收到 chunk 重置；超时 abort 并给出可读错误）；
 *   · 最多 `retryMax` 次退避重试：仅尚未收到任何 SSE 数据前的网络错误与 HTTP 429/502/503/504，
 *     尊重 `Retry-After`；流内 `error` 帧不重试（避免重复内容/重复计费）；
 *   · 聚合上限 `MAX_AGG_TEXT_BYTES` / `MAX_SSE_LINE_BYTES` / `MAX_BLOCKS`（超限 failed，保留已产出正文）。
 *
 * 回调 `onDelta` 收到的事件（全部可选，调用方按需渲染）：
 *   { type:'thinking', text } / { type:'text', text } / { type:'citation', url, title }
 *   { type:'search', queries, results } / { type:'fetch', action, url, title }
 *   { type:'title', title } / { type:'usage', usage } / { type:'stop', reason }
 *   { type:'refusal' }（拒答终态，UI 必须撤回已显示的正文）
 *
 * @param {{baseUrl: string, apiKey?: string, model?: string, system?: string, messages?: any[], thinking?: boolean, search?: boolean, readUrl?: boolean, safetyLevel?: 'high'|'low'|'off', title?: boolean, maxTokens?: number, signal?: AbortSignal, onDelta?: (e: any) => void, onIdle?: (info: {idleTimeoutMs: number}) => void, fetchImpl?: typeof fetch, timeoutMs?: number, idleTimeoutMs?: number, retryMax?: number, retryBaseDelayMs?: number, sleepImpl?: (ms: number, signal?: AbortSignal) => Promise<any>, hasFiles?: boolean, maxAggTextBytes?: number, maxSseLineBytes?: number, maxBlocks?: number}} p
 * @returns {Promise<{ok: boolean, outcome: 'ok'|'truncated'|'failed'|'refused', error?: string, status?: number, text: string, thinking: string, blocks: any[], rawBlocks: any[], citations: any[], searches: any[], fetches: any[], title: string, usage: any, stopReason: string, truncatedByLength: boolean}>}
 */
export async function streamAppChat({
  baseUrl,
  apiKey,
  model = APP_DEFAULT_MODEL,
  system,
  messages = [],
  thinking = false,
  search = false,
  readUrl = true,
  safetyLevel = 'high',
  title = false,
  maxTokens,
  signal,
  onDelta,
  onIdle,
  fetchImpl = globalThis.fetch,
  timeoutMs = APP_DEFAULT_TIMEOUT_MS,
  idleTimeoutMs = APP_DEFAULT_IDLE_TIMEOUT_MS,
  retryMax = 2,
  retryBaseDelayMs = 1000,
  sleepImpl,
  hasFiles = false,
  maxAggTextBytes = MAX_AGG_TEXT_BYTES,
  maxSseLineBytes = MAX_SSE_LINE_BYTES,
  maxBlocks = MAX_BLOCKS,
} = /** @type {any} */ ({})) {
  const root = apiRoot(baseUrl);
  if (!root) return appFail('缺少 baseUrl');
  const body = buildAppRequest({ model, system, messages, thinking, search, readUrl, safetyLevel, title, maxTokens });
  /** @type {Record<string, string>} */
  const headers = { 'Content-Type': 'application/json', Accept: 'text/event-stream' };
  if (apiKey) headers['x-api-key'] = String(apiKey);
  if (hasFiles) headers['anthropic-beta'] = FILES_BETA;

  // 参数归一：非法/非正数一律回落默认，避免 0 毫秒定时器立刻误杀或 0 上限误报。
  const totalLimit = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : APP_DEFAULT_TIMEOUT_MS;
  const idleLimit = Number.isFinite(Number(idleTimeoutMs)) && Number(idleTimeoutMs) > 0 ? Number(idleTimeoutMs) : APP_DEFAULT_IDLE_TIMEOUT_MS;
  const retryLimit = Number.isFinite(Number(retryMax)) && Number(retryMax) >= 0 ? Math.floor(Number(retryMax)) : 2;
  const retryBase = Number.isFinite(Number(retryBaseDelayMs)) && Number(retryBaseDelayMs) > 0 ? Number(retryBaseDelayMs) : 1000;
  const aggLimit = Number.isFinite(Number(maxAggTextBytes)) && Number(maxAggTextBytes) > 0 ? Number(maxAggTextBytes) : MAX_AGG_TEXT_BYTES;
  const lineLimit = Number.isFinite(Number(maxSseLineBytes)) && Number(maxSseLineBytes) > 0 ? Number(maxSseLineBytes) : MAX_SSE_LINE_BYTES;
  const blockLimit = Number.isFinite(Number(maxBlocks)) && Number(maxBlocks) > 0 ? Math.floor(Number(maxBlocks)) : MAX_BLOCKS;

  const ctrl = new AbortController();
  /** 触发中止的来源：''（未中止）/ external（用户停止/断连）/ total（总超时）/ idle（流空闲超时）。 */
  let abortKind = '';
  let abortMessage = '';
  const onAbort = () => {
    abortKind = abortKind || 'external';
    ctrl.abort(signal?.reason);
  };
  if (signal?.aborted) onAbort();
  else signal?.addEventListener('abort', onAbort, { once: true });
  const totalTimer = setTimeout(() => {
    abortKind = abortKind || 'total';
    abortMessage = abortMessage || '应用接口请求超时';
    ctrl.abort(new Error(abortMessage));
  }, totalLimit);
  /** @type {any} */
  let idleTimer = null;
  const clearIdle = () => {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };
  const resetIdle = () => {
    clearIdle();
    if (abortKind) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (abortKind) return;
      abortKind = 'idle';
      abortMessage = `应用接口流空闲超时（${Math.round(idleLimit / 1000)} 秒未收到数据）`;
      try { onIdle?.({ idleTimeoutMs: idleLimit }); } catch { /* 提示失败不影响中止 */ }
      try { ctrl.abort(new Error(abortMessage)); } catch { /* 已中止 */ }
    }, idleLimit);
  };
  /** 等退避；外部取消/总超时会立刻醒来（随后由 abortKind 收尾）。 */
  const wait = async (/** @type {number} */ ms) => {
    if (!(ms > 0)) return;
    if (typeof sleepImpl === 'function') {
      await sleepImpl(ms, ctrl.signal);
      return;
    }
    await new Promise((resolve) => {
      /** @type {any} */
      let timer = null;
      const onStop = () => {
        if (timer) clearTimeout(timer);
        resolve(null);
      };
      if (ctrl.signal.aborted) { resolve(null); return; }
      ctrl.signal.addEventListener('abort', onStop, { once: true });
      timer = setTimeout(() => {
        ctrl.signal.removeEventListener('abort', onStop);
        resolve(null);
      }, ms);
    });
  };
  const retryDelay = (/** @type {number} */ attemptNumber, /** @type {number} */ retryAfter) =>
    Math.min(60000, Math.max(retryBase * 2 ** (Math.max(1, attemptNumber) - 1), Number(retryAfter) || 0));
  /** @param {any} err */
  const abortOrError = (err) => abortMessage || errorText(err);
  /** @type {{text: string, thinking: string, blocks: any[], rawBlocks: any[], citations: any[], searches: any[], fetches: any[], title: string, usage: any, stopReason: string}} */
  const out = { text: '', thinking: '', blocks: [], rawBlocks: [], citations: [], searches: [], fetches: [], title: '', usage: null, stopReason: '' };
  /** @type {Map<number, any>} */
  const openBlocks = new Map();
  /** @type {any} */
  let reader = null;
  let streamError = '';
  let badFrame = '';
  let limitError = '';
  let sawMessageStop = false;
  let refused = false;
  let started = false;
  let aggBytes = 0;
  /**
   * @param {string} error
   * @param {number} [status]
   * @returns {{ok: false, outcome: 'failed', error: string, status: number|undefined, text: string, thinking: string, blocks: any[], rawBlocks: any[], citations: any[], searches: any[], fetches: any[], title: string, usage: any, stopReason: string, truncatedByLength: boolean}}
   */
  const failed = (error, status) => ({ ...out, ok: false, outcome: 'failed', error, status, truncatedByLength: out.stopReason === 'max_tokens' });
  /** @param {string} text */
  const byteLen = (text) => Buffer.byteLength(String(text || ''), 'utf8');

  try {
    let attempt = 1;
    let done = false;
    while (!done) {
      clearIdle();
      resetIdle();
      /** @type {any} */
      let res;
      try {
        res = await fetchImpl(`${root}/anthropic/v1/messages`, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
          signal: ctrl.signal,
        });
      } catch (err) {
        clearIdle();
        // 仅尚未收到任何 SSE 数据前对网络错误重试（M-02）；外部停止/超时绝不重试。
        if (!abortKind && !signal?.aborted && attempt <= retryLimit) {
          await wait(retryDelay(attempt, 0));
          attempt += 1;
          continue;
        }
        return failed(abortOrError(err));
      }
      if (!res.ok) {
        const raw = await res.text().catch(() => '');
        clearIdle();
        const retryable = APP_RETRYABLE_HTTP_STATUS.includes(res.status);
        // 仅 429/502/503/504 且尚未收到事件前重试；尊重 Retry-After（M-02）。
        if (retryable && !abortKind && !signal?.aborted && attempt <= retryLimit) {
          await wait(retryDelay(attempt, retryAfterMsOf(res.headers)));
          attempt += 1;
          continue;
        }
        return failed(appErrorMessage(raw) || `HTTP ${res.status}`, res.status);
      }
      // T01：读 body **之前**校验成功响应必须是 SSE。v0.8.1 对 2xx JSON 直接 getReader()，
      // 流里没有 SSE 行 → 空正文 + ok:true（把“非流式回包”静默当成功）。
      const contentType = String(res.headers?.get?.('content-type') || '');
      if (!/text\/event-stream/i.test(contentType)) {
        clearIdle();
        return failed(
          `响应不是 SSE（Content-Type: ${contentType || '缺失'}），拒绝把非流式响应当成流式成功`,
          res.status,
        );
      }
      reader = /** @type {any} */ (res.body)?.getReader?.();
      if (!reader) {
        clearIdle();
        return failed('响应没有可读流', res.status);
      }

      /**
       * 处理一个完整 SSE 事件。返回 true 表示遇到终态，停止继续读取。
       * @param {{event: string, data: string}} evt
       * @returns {boolean}
       */
      const dispatch = (evt) => {
        started = true;
        const raw = evt.data;
        if (!raw) {
          if (evt.event === 'error') {
            streamError = '流内 error 事件没有 data';
            return true;
          }
          return false;
        }
        let payload;
        try {
          payload = JSON.parse(raw);
        } catch {
          // T01：坏帧不得静默跳过——即使后面还有 message_stop，也不能把这次回答判成功。
          badFrame = raw.length > 200 ? `${raw.slice(0, 200)}…` : raw;
          return true;
        }
        if (!payload || typeof payload !== 'object') {
          badFrame = raw.length > 200 ? `${raw.slice(0, 200)}…` : raw;
          return true;
        }
        /** @type {string} */
        const type = typeof payload.type === 'string' ? payload.type : '';
        if (type === 'message_stop') {
          sawMessageStop = true;
          return true;
        }
        // 官方：生成中途失败时 HTTP 仍是 200，流以错误帧收尾（可能带 usage）。
        // 三种形状都算失败：`event:error`、`{type:'error'}`、无顶层 `type` 但含 `{error:…}`。
        if (evt.event === 'error' || type === 'error' || (!type && payload.error)) {
          streamError = String(payload?.error?.message || payload?.error?.type || payload?.message || '生成中途失败');
          // 审计 M-03（v0.14.0）：error 帧的 usage 只带 output 侧——必须与 message_start 的
          // input/cache **浅合并**（与 message_delta 同口径），否则已计费调用被记成「用量未知」。
          if (payload.usage) out.usage = { ...(out.usage || {}), ...payload.usage };
          return true;
        }
        // 安全拒答：官方先给 `message_delta.delta.stop_reason='refusal'`，再收 `message_stop`。
        // 已流出的正文撤不回——这里先发拒答终态通知，由 Web 层撤回并改显固定文案。
        if (type === 'message_delta' && payload.delta?.stop_reason === 'refusal' && !refused) {
          refused = true;
          onDelta?.({ type: 'refusal' });
        }
        // 审计 M-06（v0.14.0）：聚合上限（原始块字节 + 正文/思考/引用 delta 字节 + 内容块数量）
        // 在并入前检查——超限立即停止并保留已产出的可读正文，绝不无界累加。
        if (type === 'content_block_start') {
          if (rawBlocksOf(out).length >= blockLimit) {
            limitError = `应用接口响应内容块数量超过上限（${blockLimit} 个），已中止读取`;
            return true;
          }
          aggBytes += byteLen(JSON.stringify(payload.content_block || {}));
        } else if (type === 'content_block_delta') {
          const d = payload.delta || {};
          let add = 0;
          if (typeof d.text === 'string') add += byteLen(d.text);
          if (typeof d.thinking === 'string') add += byteLen(d.thinking);
          if (d.citation && typeof d.citation === 'object') {
            add += byteLen(d.citation.cited_text || '') + byteLen(d.citation.url || '') + byteLen(d.citation.title || '');
          }
          if (aggBytes + add > aggLimit) {
            limitError = `应用接口响应内容超过大小上限（${formatByteSize(aggLimit)}），已保留已产出的前文`;
            return true;
          }
          aggBytes += add;
        }
        applyAppEvent(payload, out, openBlocks, onDelta);
        return false;
      };

      let stopped = false;
      try {
        const decoder = new TextDecoder();
        const sse = createSseState();
        let buf = '';
        while (!stopped) {
          const chunk = await reader.read();
          if (chunk.done) break;
          resetIdle();
          started = true;
          buf += decoder.decode(chunk.value, { stream: true });
          // M-06：缓冲里还没有换行且累计已超单行上限 → 立刻中止，不等 \n（否则内存无界）。
          if (buf.length > lineLimit && buf.indexOf('\n') < 0 && byteLen(buf) > lineLimit) {
            limitError = `应用接口响应单行超过上限（${formatByteSize(lineLimit)}），已中止读取`;
            stopped = true;
            break;
          }
          let idx = buf.indexOf('\n');
          while (idx >= 0) {
            let line = buf.slice(0, idx);
            buf = buf.slice(idx + 1);
            if (line.endsWith('\r')) line = line.slice(0, -1); // CRLF
            if (byteLen(line) > lineLimit) {
              limitError = `应用接口响应单行超过上限（${formatByteSize(lineLimit)}），已中止读取`;
              stopped = true;
              break;
            }
            const evt = feedSseLine(sse, line);
            if (evt && dispatch(evt)) { stopped = true; break; }
            idx = buf.indexOf('\n');
          }
        }
        if (!stopped) {
          // EOF：flush 解码器，把末尾没有换行符的残行也交给解析器，再兜底没有空行收尾的事件。
          buf += decoder.decode();
          if (buf) {
            const line = buf.endsWith('\r') ? buf.slice(0, -1) : buf;
            buf = '';
            if (byteLen(line) > lineLimit) {
              limitError = `应用接口响应单行超过上限（${formatByteSize(lineLimit)}），已中止读取`;
            } else {
              const evt = feedSseLine(sse, line);
              if (evt && dispatch(evt)) stopped = true;
            }
          }
          if (!stopped) {
            const tail = finishSseEvent(sse);
            if (tail) dispatch(tail);
          }
        }
        clearIdle();
        if (limitError) return failed(limitError);
        if (abortKind) return failed(abortOrError(null));
        done = true;
      } catch (err) {
        clearIdle();
        if (abortKind) return failed(abortOrError(err));
        // 尚未收到任何数据（started=false）的读取失败可重试；已流出内容绝不重试（防重复计费）。
        if (!started && attempt <= retryLimit) {
          try { await reader?.cancel?.(); } catch { /* 已关闭 */ }
          reader = null;
          await wait(retryDelay(attempt, 0));
          attempt += 1;
          continue;
        }
        return failed(errorText(err));
      }
    }
  } catch (err) {
    return failed(abortOrError(err));
  } finally {
    // T01：无论成功/失败/提前返回，reader、timeout、idle、外部 abort listener 都必须释放。
    clearTimeout(totalTimer);
    clearIdle();
    signal?.removeEventListener?.('abort', onAbort);
    try { await reader?.cancel?.(); } catch { /* 已关闭/已取消 */ }
  }
  if (limitError) return { ...out, ok: false, outcome: 'failed', error: limitError, truncatedByLength: out.stopReason === 'max_tokens' };
  if (badFrame) return { ...out, ok: false, outcome: 'failed', error: `应用接口返回无法解析的帧：${badFrame}`, truncatedByLength: out.stopReason === 'max_tokens' };
  if (streamError) return { ...out, ok: false, outcome: 'failed', error: streamError, truncatedByLength: out.stopReason === 'max_tokens' };
  if (refused) return { ...out, ok: false, outcome: 'refused', error: '安全拒答：服务端撤回了本次回答', truncatedByLength: false };
  if (!sawMessageStop) {
    return {
      ...out,
      ok: false,
      outcome: 'truncated',
      error: '流在 message_stop 之前结束（响应被截断）',
      truncatedByLength: out.stopReason === 'max_tokens',
    };
  }
  // 审计 M-01（v0.14.0）：`stop_reason:'max_tokens'` 不再静默当普通成功——ok 仍为 true（正文可读），
  // 但 `truncatedByLength` 让 Web done / CLI 输出明确提示「达到输出上限，回答可能不完整」。
  return { ...out, ok: true, outcome: 'ok', truncatedByLength: out.stopReason === 'max_tokens' };
}

/**
 * 把一个流事件并入聚合结果（纯函数式：只改传入的 out/openBlocks）。
 * 单独导出便于用录制帧做单测，不必起网络。
 * @param {any} ev
 * @param {{text:string, thinking:string, blocks:any[], rawBlocks?:any[], citations:any[], searches:any[], fetches:any[], title:string, usage:any, stopReason:string}} out
 * @param {Map<number, any>} openBlocks
 * @param {(e:any)=>void} [onDelta]
 */
export function applyAppEvent(ev, out, openBlocks, onDelta) {
  if (!ev || typeof ev !== 'object') return;
  if (ev.type === 'message_start') {
    if (ev.message?.usage) out.usage = ev.message.usage;
    return;
  }
  if (ev.type === 'content_block_start') {
    const block = ev.content_block || {};
    const index = Number(ev.index ?? 0);
    openBlocks.set(index, block);
    // 审计 C-1（v0.11.1）：**原始协议块**是多轮回放的真源——`server_tool_use` /
    // `web_search_tool_result` / `web_fetch_tool_result` / `thinking` 的 `type`/`id`/`tool_use_id`/
    // `kind`/`signature`/未知字段必须原样保留，绝不能落 `out.blocks` 里的 UI 化名字
    // （那里被改写成 tool_use/search_result/fetch_result，直接回传会 400 或静默丢上下文）。
    // 深拷贝：聚合结果不得与上游事件对象共享引用（调用方复用/改造事件时不能污染已聚合块）。
    const raw = cloneRawBlock(block);
    rawBlocksOf(out).push(raw);
    rawIndexOf(out).set(index, raw);
    if (block.type === 'thinking') return;
    if (block.type === 'text') { if (block.text) { out.text += block.text; onDelta?.({ type: 'text', text: block.text }); } return; }
    if (block.type === 'server_tool_use') {
      const action = block.input?.action || '';
      const kind = block.kind || '';
      const id = String(block.id || '');
      out.blocks.push({ type: 'tool_use', id, name: block.name, action, kind, url: block.input?.url || '', queries: block.input?.queries || [] });
      if (action === 'search') {
        const item = { id, queries: block.input?.queries || [], kind, results: [] };
        out.searches.push(item);
        if (id) pairingOf(out).set(id, { kind: 'search', item, resultBlock: null });
        onDelta?.({ type: 'search', queries: item.queries, kind, results: [] });
      } else if (action === 'open_page' || action === 'read_link' || action === 'find_in_page') {
        const item = { id, action, url: block.input?.url || '', kind };
        if (id) pairingOf(out).set(id, { kind: 'fetch', item, resultItem: null, resultBlock: null });
        onDelta?.({ type: 'fetch', action, url: block.input?.url || '', kind });
      }
      return;
    }
    if (block.type === 'web_search_tool_result') {
      const results = (block.content || []).filter((/** @type {any} */ r) => r && r.type === 'web_search_result');
      // 官方配对键在 `content_block.tool_use_id`；外层 `ev.tool_use_id` 不是协议字段（v0.8.1 读错位置）。
      const id = String(block.tool_use_id || '');
      const pair = id ? pairingOf(out).get(id) : undefined;
      const paired = Boolean(pair && pair.kind === 'search');
      // 同一 ID 重复结果：明确“后者替换前者”——重写挂回该调用的 results，不追加、不串到别的调用。
      if (paired) pair.item.results = results;
      /** @type {any} */
      let entry = paired ? pair.resultBlock : null;
      if (entry) Object.assign(entry, { type: 'search_result', id, results, paired });
      else {
        entry = { type: 'search_result', id, results, paired };
        out.blocks.push(entry);
        if (paired) pair.resultBlock = entry;
      }
      // 未知/缺失 ID：**不猜“最后一次搜索”**（并发时会把 A 的结果静默挂到 B）。
      // 结果块仍进 `out.blocks` 并带 tool_use_id 供诊断，但不改任何已有 search。
      if (paired) onDelta?.({ type: 'search', queries: pair.item.queries, kind: block.kind, results });
      return;
    }
    if (block.type === 'web_fetch_tool_result') {
      const content = block.content || {};
      const id = String(block.tool_use_id || '');
      const item = { id, url: content.url || '', title: content.content?.title || '', error: content.type === 'web_fetch_tool_result_error' ? content.error_code : '', signature: block.signature || '' };
      const pair = id ? pairingOf(out).get(id) : undefined;
      if (pair && pair.kind === 'fetch' && pair.resultItem) {
        // 同一 ID 重复结果：后者替换前者（原地覆盖，避免同一次抓取出现两条互相矛盾的记录）。
        Object.assign(pair.resultItem, item);
        if (pair.resultBlock) Object.assign(pair.resultBlock, { type: 'fetch_result', ...item });
      } else {
        out.fetches.push(item);
        const entry = { type: 'fetch_result', ...item };
        out.blocks.push(entry);
        if (pair && pair.kind === 'fetch') { pair.resultItem = item; pair.resultBlock = entry; }
      }
      onDelta?.({ type: 'fetch', action: 'result', ...item });
      return;
    }
    return;
  }
  if (ev.type === 'content_block_delta') {
    const delta = ev.delta || {};
    // 审计 C-1：delta 必须回填到**对应的原始块**（按 `content_block.index`），否则落盘的
    // `{type:'text', text:''}` / thinking 块没有正文，回放时等于把上一轮内容清空。
    const raw = rawIndexOf(out).get(Number(ev.index ?? 0));
    /** @param {string} field @param {any} piece */
    const appendRaw = (field, piece) => {
      const text = typeof piece === 'string' ? piece : '';
      if (!text || !raw || typeof raw !== 'object') return;
      raw[field] = String(raw[field] ?? '') + text;
    };
    if (delta.type === 'thinking_delta' && delta.thinking) {
      appendRaw('thinking', delta.thinking);
      out.thinking += delta.thinking;
      onDelta?.({ type: 'thinking', text: delta.thinking });
    }
    else if (delta.type === 'signature_delta' && delta.signature) {
      // 签名用于多轮回传原块（thinking / 页面内容），必须跟着原始块走。
      appendRaw('signature', delta.signature);
    }
    else if (delta.type === 'text_delta' && delta.text) {
      appendRaw('text', delta.text);
      out.text += delta.text;
      onDelta?.({ type: 'text', text: delta.text });
    }
    else if (delta.type === 'citations_delta' && delta.citation) {
      const c = { url: delta.citation.url || '', title: delta.citation.title || '', cited: delta.citation.cited_text || '' };
      out.citations.push(c);
      onDelta?.({ type: 'citation', ...c });
    }
    return;
  }
  if (ev.type === 'message_delta') {
    const delta = ev.delta || {};
    if (delta.title) { out.title = String(delta.title); onDelta?.({ type: 'title', title: out.title }); }
    if (delta.stop_reason) { out.stopReason = String(delta.stop_reason); onDelta?.({ type: 'stop', reason: out.stopReason }); }
    // 审计 P0（v0.11.0 patch）：官方把 usage **拆在两个事件**里下发——
    // `message_start.message.usage` 带 input/cache（prompt 侧），`message_delta.usage` 只带 output。
    // 此前这里整体覆盖，message_delta 一到就把 input_tokens/cache 全丢掉 → 应用模式账本 prompt=0、
    // 日费用护栏恒放行（PoC：input=12000/cache=10000 + output=500 → 换算后 prompt=0）。
    // 必须合并：prompt 侧取自 message_start，output 侧以 message_delta 的累计值为准。
    if (ev.usage) {
      out.usage = { ...(out.usage || {}), ...ev.usage };
      onDelta?.({ type: 'usage', usage: out.usage });
    }
    return;
  }
}

/**
 * 从错误响应体里取可读消息（`{error:{message}}` 或纯文本）。
 * @param {string} raw
 * @returns {string}
 */
export function appErrorMessage(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  try {
    const json = JSON.parse(text);
    const msg = json?.error?.message || json?.message;
    if (typeof msg === 'string' && msg.trim()) return msg.trim();
  } catch { /* 纯文本 */ }
  return text.slice(0, 500);
}

/**
 * 把任意抛出值归一成可见错误文案（AbortError 等也要有可读原因，不能变成空字符串）。
 * @param {any} err
 * @returns {string}
 */
function errorText(err) {
  const message = String(err?.message || err || '').trim();
  return message || '应用接口调用失败';
}

/**
 * @param {string} error
 * @param {number} [status]
 * @returns {{ok: false, outcome: 'failed', error: string, status: number|undefined, text: string, thinking: string, blocks: any[], rawBlocks: any[], citations: any[], searches: any[], fetches: any[], title: string, usage: any, stopReason: string, truncatedByLength: boolean}}
 */
function appFail(error, status) {
  return {
    ok: false, outcome: 'failed', error, status,
    text: '', thinking: '', blocks: [], rawBlocks: [], citations: [], searches: [], fetches: [], title: '', usage: null, stopReason: '', truncatedByLength: false,
  };
}

/**
 * 上传文件到 Files API（PDF/Office → 版面解析；文本/表格/电子书 → user_data）。
 * 注意：`purpose` 与 `expires_after[...]` 必须排在 `file` 之前，否则 400。
 *
 * v0.12.6（审计 H-05）：上传默认带 `expires_after[anchor]=created_at` +
 * `expires_after[seconds]=3600`（官方 Files API 字段；1 小时 ~ 30 天）。不传时官方会**永久**保存，
 * 因此默认 1 小时是隐私安全底线；`expiresAfterSeconds: null` 可显式省略（仅测试/特殊调用方）。
 * @param {{baseUrl: string, apiKey?: string, data: Uint8Array|ArrayBuffer|string, filename: string, purpose?: 'rich_layout_recognition'|'user_data', mime?: string, expiresAfterSeconds?: number|null, signal?: AbortSignal, fetchImpl?: typeof fetch, timeoutMs?: number}} p
 * @returns {Promise<{ok: boolean, error?: string, status?: number, fileId?: string, bytes?: number, expiresAfterSeconds?: number}>}
 */
export async function uploadAppFile({
  baseUrl, apiKey, data, filename, purpose = 'rich_layout_recognition', mime = 'application/octet-stream', expiresAfterSeconds = APP_FILE_DEFAULT_EXPIRES_SECONDS, signal, fetchImpl = globalThis.fetch, timeoutMs = 300000,
} = /** @type {any} */ ({})) {
  const root = apiRoot(baseUrl);
  if (!root) return { ok: false, error: '缺少 baseUrl' };
  const form = new FormData();
  form.append('purpose', purpose);
  // 过期字段先于 file 追加（与 purpose 同序），字段名按官方 Files API：expires_after[anchor] / [seconds]。
  const expiresSeconds = normalizeAppFileExpiresSeconds(expiresAfterSeconds);
  if (expiresSeconds > 0) {
    form.append('expires_after[anchor]', 'created_at');
    form.append('expires_after[seconds]', String(expiresSeconds));
  }
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const blob = new Blob([/** @type {any} */ (bytes)], { type: mime });
  form.append('file', blob, filename);
  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort(new Error('文件上传超时')); } catch {} }, timeoutMs);
  const onAbort = () => ctrl.abort(signal?.reason);
  if (signal?.aborted) onAbort(); else signal?.addEventListener('abort', onAbort, { once: true });
  try {
    /** @type {Record<string, string>} */
    const headers = { 'anthropic-beta': FILES_BETA };
    if (apiKey) headers['x-api-key'] = String(apiKey);
    const res = await fetchImpl(`${root}/anthropic/v1/files`, { method: 'POST', headers, body: form, signal: ctrl.signal });
    const raw = await res.text().catch(() => '');
    if (!res.ok) return { ok: false, status: res.status, error: appErrorMessage(raw) || `HTTP ${res.status}` };
    let json = null;
    try { json = JSON.parse(raw); } catch { json = null; }
    if (!json?.id) return { ok: false, status: res.status, error: '上传成功但没有返回 file_id' };
    return { ok: true, status: res.status, fileId: String(json.id), bytes: Number(json.size_bytes || json.bytes || 0), expiresAfterSeconds: expiresSeconds };
  } catch (err) {
    return { ok: false, error: String(/** @type {any} */ (err)?.message || err) };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.('abort', onAbort);
  }
}

/**
 * 删除 Files API 上的文件（v0.12.6，审计 H-05）：`DELETE {root}/anthropic/v1/files/{file_id}`。
 *
 * 与 `uploadAppFile` 同一条 Anthropic 兼容端点：带 `anthropic-beta` 与 `x-api-key`。
 * 成功判定：HTTP 2xx 且响应不是显式 `deleted:false`（官方删除返回 `{id,type:'file_deleted'}`）。
 * 失败**不抛**，返回 `{ok:false,error,status}`——调用方必须把失败变成**可见告警**（含 file_id）。
 * @param {{baseUrl: string, apiKey?: string, fileId: string, signal?: AbortSignal, fetchImpl?: typeof fetch, timeoutMs?: number}} p
 * @returns {Promise<{ok: boolean, error?: string, status?: number}>}
 */
export async function deleteAppFile({
  baseUrl, apiKey, fileId, signal, fetchImpl = globalThis.fetch, timeoutMs = 30000,
} = /** @type {any} */ ({})) {
  const root = apiRoot(baseUrl);
  if (!root) return { ok: false, error: '缺少 baseUrl' };
  const id = String(fileId || '').trim();
  if (!id) return { ok: false, error: '缺少 file_id，无法删除服务端文件' };
  /** @type {Record<string, string>} */
  const headers = { 'anthropic-beta': FILES_BETA };
  if (apiKey) headers['x-api-key'] = String(apiKey);
  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort(new Error('文件删除超时')); } catch {} }, timeoutMs);
  const onAbort = () => ctrl.abort(signal?.reason);
  if (signal?.aborted) onAbort(); else signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const res = await fetchImpl(`${root}/anthropic/v1/files/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers,
      signal: ctrl.signal,
    });
    const raw = await res.text().catch(() => '');
    if (!res.ok) return { ok: false, status: res.status, error: appErrorMessage(raw) || `HTTP ${res.status}` };
    let json = null;
    try { json = JSON.parse(raw); } catch { json = null; }
    if (json && json.deleted === false) return { ok: false, status: res.status, error: '服务端未确认删除（deleted:false）' };
    return { ok: true, status: res.status };
  } catch (err) {
    return { ok: false, error: String(/** @type {any} */ (err)?.message || err) };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.('abort', onAbort);
  }
}

/**
 * 语音识别（ASR）：上传 WAV/Ogg Opus，返回全文。
 * @param {{baseUrl: string, apiKey?: string, audio: Uint8Array|ArrayBuffer, filename?: string, mime?: string, signal?: AbortSignal, fetchImpl?: typeof fetch, timeoutMs?: number}} p
 * @returns {Promise<{ok: boolean, error?: string, text?: string, status?: number, durationMs?: number|null, duration_ms?: number|null}>}
 */
export async function transcribeAudio({ baseUrl, apiKey, audio, filename = 'recording.wav', mime = 'audio/wav', signal, fetchImpl = globalThis.fetch, timeoutMs = 180000 } = /** @type {any} */ ({})) {
  const root = apiRoot(baseUrl);
  if (!root) return { ok: false, error: '缺少 baseUrl' };
  const form = new FormData();
  form.append('file', new Blob([/** @type {any} */ (audio)], { type: mime }), filename);
  /** @type {Record<string, string>} */
  const headers = {};
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('ASR 超时')), timeoutMs);
  const onAbort = () => ctrl.abort(signal?.reason);
  if (signal?.aborted) onAbort(); else signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const res = await fetchImpl(`${root}/v1/tools/asr`, { method: 'POST', headers, body: form, signal: ctrl.signal });
    const raw = await res.text().catch(() => '');
    if (!res.ok) return { ok: false, status: res.status, error: appErrorMessage(raw) || `HTTP ${res.status}` };
    let json = null;
    try { json = JSON.parse(raw); } catch { json = null; }
    if (typeof json?.text !== 'string') return { ok: false, status: res.status, error: 'ASR 返回格式不符合预期' };
    // v0.13.0（H-03）：保留官方 `duration_ms`（ASR 按音频时长计费；此前只返回 text，丢了时长）。
    const durationRaw = Number(json?.duration_ms);
    const durationMs = Number.isFinite(durationRaw) && durationRaw >= 0 ? durationRaw : null;
    return { ok: true, status: res.status, text: json.text, durationMs, duration_ms: durationMs };
  } catch (err) {
    return { ok: false, error: String(/** @type {any} */ (err)?.message || err) };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.('abort', onAbort);
  }
}

/**
 * 语音合成（TTS）：返回裸 PCM 字节（24kHz 单声道 16-bit 小端）。
 * @param {{baseUrl: string, apiKey?: string, text: string, voice?: 'stella'|'tide', format?: 'pcm', filterMarkdown?: boolean, signal?: AbortSignal, fetchImpl?: typeof fetch, timeoutMs?: number}} p
 * @returns {Promise<{ok: boolean, error?: string, pcm?: Uint8Array, status?: number, billedChars?: number|null}>}
 */
export async function synthesizeSpeech({ baseUrl, apiKey, text, voice = 'stella', format = 'pcm', filterMarkdown = true, signal, fetchImpl = globalThis.fetch, timeoutMs = 180000 } = /** @type {any} */ ({})) {
  const root = apiRoot(baseUrl);
  if (!root) return { ok: false, error: '缺少 baseUrl' };
  if (!String(text || '').trim()) return { ok: false, error: '没有可朗读的文本' };
  /** @type {Record<string, string>} */
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('TTS 超时')), timeoutMs);
  const onAbort = () => ctrl.abort(signal?.reason);
  if (signal?.aborted) onAbort(); else signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const res = await fetchImpl(`${root}/v1/tools/tts`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ text, voice_id: voice, format, filter_markdown: filterMarkdown }),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      const raw = await res.text().catch(() => '');
      return { ok: false, status: res.status, error: appErrorMessage(raw) || `HTTP ${res.status}` };
    }
    const buf = await res.arrayBuffer();
    // v0.13.0（H-03）：返回本次 TTS 的**计费字符**（汉字 2、其它 1，按 Unicode 码点）——TTS 按字符
    // 计费，此前只返回 PCM，账本无任何记录。动态 import app-protocol：deepseek-app ← config ←
    // pricing ← app-protocol 有静态环，调用期再加载可避开模块求值期的 TDZ。
    let billedChars = null;
    try {
      const protocol = await import('./app-protocol.js');
      billedChars = protocol.ttsBilledChars(text);
    } catch {
      billedChars = null; // 计费字符算不出 → 账本标未知（null），绝不写 0
    }
    return { ok: true, status: res.status, pcm: new Uint8Array(buf), billedChars };
  } catch (err) {
    return { ok: false, error: String(/** @type {any} */ (err)?.message || err) };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.('abort', onAbort);
  }
}
