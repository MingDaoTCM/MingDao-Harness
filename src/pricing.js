// 费用估算：统一计价逻辑（cli /status、/cost 与 ui/web 状态行共用）。
// DeepSeek V4 缓存感知计价：usage 提供 prompt_cache_hit_tokens / prompt_cache_miss_tokens 时，
// 命中部分按 cacheHit 价（约为未命中的 1/30），未命中按 input 价；否则按全未命中（保守上界）。
// 价格覆盖（P3-10）：config.json 的 pricing.overrides.<模型名> 可覆盖内置价格表，
//   结构 { input, output, cacheHit, peak?: { input, output, cacheHit } }（单位：元/百万 tokens）。

import fs from 'node:fs';
import path from 'node:path';
import { modelPreset } from './models.js';
import { atomicWriteFileSync } from './atomic-write.js';
import { mingdaoHome } from './config.js';

// 内置价格表的数据时点（定价可能调整，配置覆盖可随时更新）
export const PRICE_DATA_AS_OF = '2026-08';

// 价格表外置（Hermes C1）：~/.mingdao/pricing.json 由「mingdao update --pricing」从
// cfg.pricing.source 拉取（TTL 默认 7 天，cfg.pricing.ttlDays 可调）；TTL 内覆盖内置表，
// 过期自动回退内置并置 stale 标记（/cost 与费用标签会提示）。
function pricingFilePath() { return path.join(mingdaoHome(), 'pricing.json'); }
/** @type {{ mtime: number, ttlDays: number, data: any, stale: boolean }} */
let extCache = { mtime: -1, ttlDays: 7, data: null, stale: false };
function externalPricing() {
  try {
    // 审计 P2-2（v0.4.2）：此前直接读 tzCache.ttlDays——首次调用若早于 peakCfg()（isPeakHour），
    // tzCache 还是初值（无 ttlDays），用户配的 pricing.ttlDays 被忽略按 7 天判过期且缓存整个进程寿命。
    // 改走 peakCfg()（mtime 缓存，代价极低）；ttlDays 变化也触发重算（不依赖 pricing.json mtime 变化）。
    const ttlDays = Number(peakCfg().ttlDays || 7);
    const f = pricingFilePath();
    const st = fs.statSync(f);
    if (st.mtimeMs !== extCache.mtime || ttlDays !== extCache.ttlDays) {
      const d = JSON.parse(fs.readFileSync(f, 'utf8'));
      const age = Date.now() - Number(d?.fetchedAt || 0);
      extCache = { mtime: st.mtimeMs, ttlDays, data: d, stale: !Number.isFinite(age) || age > ttlDays * 86400000 };
    }
  } catch {
    extCache = { mtime: -1, ttlDays: 7, data: null, stale: false };
  }
  return extCache;
}
export function pricingDataStale() { return externalPricing().stale; }

// 拉取官方价格表（零依赖 fetch）：cfg.pricing.source 为 JSON 地址，返回 { models: { <模型名>: { input, output, cacheHit, peak? } } }
/**
 * @param {any} cfg
 */
export async function refreshPricingFromSource(cfg) {
  const src = String(cfg?.pricing?.source || '').trim();
  if (!src) return { ok: false, lines: ['未配置 pricing.source（config.json 的 pricing.source 填官方价格 JSON 地址后重试）'] };
  // 自查 #4：与 sync/自定义模型同类的第三外联入口——协议白名单 + 响应大小上限（防误配/恶意源灌内存）
  try {
    const u = new URL(src);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, lines: ['价格源仅支持 http/https 地址'] };
  } catch {
    return { ok: false, lines: ['价格源必须是合法的 http(s) URL'] };
  }
  const res = await fetch(src, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) return { ok: false, lines: ['价格源请求失败：HTTP ' + res.status] };
  const buf = await res.arrayBuffer();
  if (buf.byteLength > 512 * 1024) return { ok: false, lines: ['价格源响应超过 512KB 上限，已拒绝'] };
  const d = JSON.parse(Buffer.from(buf).toString('utf8'));
  const models = d && typeof d === 'object' && !Array.isArray(d) ? /** @type {any} */ (d).models : null;
  if (!models || typeof models !== 'object' || Array.isArray(models)) {
    return { ok: false, lines: ['价格源格式不符：应为 {"models": {"模型名": {"input":…,"output":…,"cacheHit":…,"peak":{…}}}}'] };
  }
  const file = pricingFilePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  atomicWriteFileSync(file, JSON.stringify({ fetchedAt: Date.now(), source: src, models }, null, 2));
  extCache = { mtime: -1, ttlDays: 7, data: null, stale: false };
  const names = Object.keys(models).join('、');
  return { ok: true, lines: ['✓ 价格表已刷新（' + names + '），TTL 内费用估算/护栏/避峰自动跟随'] };
}

// 峰谷判断锚定北京时间（DeepSeek 官方定价页：高峰时段 = 北京时间周一至周五
// 9:00–12:00、14:00–18:00 两段；其余（含午间 12:00–14:00 与周末全天）为闲时，闲时价 = 高峰一半）。
// 用本机时区判断会让海外用户计费错位。config.pricing.timezone 可覆盖时区、
// config.pricing.peakWindows 可覆盖高峰窗口（[[起,止],...] 北京时间整点），mtime 缓存避免每次读盘。
const DEFAULT_PEAK_WINDOWS = [[9, 12], [14, 18]];
/** @type {{ mtime: number, timezone: string, peakWindows: number[][], ttlDays?: number }} */
let tzCache = { mtime: 0, timezone: 'Asia/Shanghai', peakWindows: DEFAULT_PEAK_WINDOWS };
function peakCfg() {
  try {
    const file = path.join(mingdaoHome(), 'config.json');
    const st = fs.statSync(file);
    if (st.mtimeMs !== tzCache.mtime) {
      const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
      const pw = cfg?.pricing?.peakWindows;
      tzCache = {
        mtime: st.mtimeMs,
        timezone: String(cfg?.pricing?.timezone || 'Asia/Shanghai'),
        peakWindows: Array.isArray(pw) && pw.length ? pw : DEFAULT_PEAK_WINDOWS,
        ttlDays: Number(cfg?.pricing?.ttlDays || 7),
      };
    }
  } catch {}
  return tzCache;
}

// —— Intl.DateTimeFormat 缓存（核验报告 H-1 / 本轮 A2）——
// 旧实现每次 beijingParts() 都 new 两个 Intl.DateTimeFormat（activeTimezone 校验一个 + 墙钟一个），
// 实测 0.04~0.41 ms/op；costBreakdown() 对 2 万条记录逐条格式化 → 单请求阻塞 0.85~8.16 秒，
// 前端两个 15s 轮询器叠加就能把 WebUI 冻死。formatter 构造/ICU 绑定只与时区有关，按 tz 缓存即可。
/** @type {Map<string, Intl.DateTimeFormat>} */
const formatterCache = new Map();
/** @type {Map<string, boolean>} */
const tzValidity = new Map();

/** 取缓存的 formatter（构造可能抛 RangeError；调用方决定回退）。 @param {string} tz @param {'wall'|'peak'} kind */
function formatterFor(tz, kind) {
  const key = `${kind}|${tz}`;
  let f = formatterCache.get(key);
  if (f) return f;
  f =
    kind === 'peak'
      ? new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: 'numeric', hourCycle: 'h23' })
      : new Intl.DateTimeFormat('en-US', {
          timeZone: tz,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hourCycle: 'h23',
        });
  formatterCache.set(key, f);
  return f;
}

/** formatToParts → { type: value }（一次遍历；避免每个字段都 find 一遍）。 @param {Intl.DateTimeFormatPart[]} parts */
function partsObject(parts) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const p of parts) out[p.type] = p.value;
  return out;
}

/** 取某时刻在指定时区的「星期 + 小时」（h23）。时区非法时 Intl 会抛，由调用方决定回退。 */
function peakWallClock(/** @type {Date} */ date, /** @type {string} */ timezone) {
  const parts = partsObject(formatterFor(timezone, 'peak').formatToParts(date));
  const weekday = parts.weekday;
  const hour = Number(parts.hour);
  return { weekday, hour };
}

export function isPeakHour(date = new Date()) {
  const { timezone, peakWindows } = peakCfg();
  let weekday;
  let hour;
  try {
    ({ weekday, hour } = peakWallClock(date, timezone));
  } catch {
    // 非法时区（审计 BUG-027）：回退必须与**日界/费用护栏**同一个来源（`activeTimezone()`
    // → Asia/Shanghai），此前这里回退的是**本机墙钟**，于是同一笔 usage 的峰谷单价
    // 与按日累计窗口能差 8~13 小时（实测 TZ=America/New_York + 非法 timezone 时，
    // 峰谷按纽约 09:30 判、日界却按上海 22:30 算）。
    try {
      ({ weekday, hour } = peakWallClock(date, activeTimezone()));
    } catch {
      // 连回退时区都不可用（极小 ICU 构建）：最后才用本机墙钟，且只用于峰谷判定
      weekday = undefined;
      hour = date.getHours();
    }
  }
  // 周末全天按闲时计价
  if (weekday === 'Sat' || weekday === 'Sun') return false;
  return peakWindows.some(([s, e]) => hour >= s && hour < e);
}

// —— 计价时区墙钟工具（避峰调度/费用护栏按天统计用，零依赖 Intl） ——
// v0.4.6：抽出「生效时区」解析（坏配置回退 Asia/Shanghai，绝不让计费/护栏崩溃）。
function activeTimezone() {
  const tz = peakCfg().timezone;
  const known = tzValidity.get(tz);
  if (known !== undefined) return known ? tz : 'Asia/Shanghai';
  try {
    formatterFor(tz, 'wall').format(); // 非法时区在此抛错（formatter 只构造一次，之后走缓存）
    tzValidity.set(tz, true);
    return tz;
  } catch {
    tzValidity.set(tz, false);
    return 'Asia/Shanghai';
  }
}

/** @param {Date} date @param {string} tz 该时刻在 tz 的墙钟与 UTC 的偏移（毫秒） */
function tzOffsetMs(date, tz) {
  const parts = partsObject(formatterFor(tz, 'wall').formatToParts(date));
  const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

export function beijingParts(date = new Date()) {
  const tz = activeTimezone();
  // H-1：formatter 按 tz 缓存（此前每次调用都新建 2 个 Intl.DateTimeFormat）
  const parts = partsObject(formatterFor(tz, 'wall').formatToParts(date));
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

// 时区墙钟 → Date。
// v0.4.6 P3 修复：此前硬编码 `- 8h`（只管 Asia/Shanghai），而 beijingParts() 用的是可配置的
// `pricing.timezone`——用户按文档覆盖时区后，日界（费用护栏按自然日累计）与 --offpeak 顺延
// 会同时算错（美东实测错 12 小时：日界落在当地中午、避峰时刻整体偏移）。
// 现按目标时区真实偏移换算，用「两遍法」处理含夏令时的时区。
/**
 * @param {any} parts
 */
export function beijingToDate(parts) {
  const tz = activeTimezone();
  const guessMs = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  let ts = guessMs;
  for (let i = 0; i < 3; i++) {
    const next = guessMs - tzOffsetMs(new Date(ts), tz);
    if (next === ts) break;
    ts = next;
  }
  return new Date(ts);
}

// 避峰顺延：当前处于高峰 → 顺延到该高峰段的结束整点（即最近一个闲时起点）
//   · 9:00–12:00 高峰 → 12:00（午间闲时）
//   · 14:00–18:00 高峰 → 18:00（晚间闲时）
// 其余（午间/晚间/清晨/周末）原时刻执行。窗口可经 pricing.peakWindows 覆盖。
export function deferToOffpeak(date = new Date()) {
  if (!isPeakHour(date)) return date;
  const p = beijingParts(date);
  const w = peakCfg().peakWindows.find(([s, e]) => p.hour >= s && p.hour < e);
  const targetHour = w ? w[1] : 18;
  return beijingToDate({ ...p, hour: targetHour, minute: 0, second: 0 });
}

// 当前时段的人类可读描述（设置面板/调度备注共用）
export function peakStatusLabel(date = new Date()) {
  if (!isPeakHour(date)) return '闲时';
  const p = beijingParts(date);
  const w = peakCfg().peakWindows.find(([s, e]) => p.hour >= s && p.hour < e);
  return `高峰（至 ${String(w ? w[1] : 18).padStart(2, '0')}:00）`;
}

// 北京时间当日 0 点（费用护栏按自然日累计）
export function beijingDayStart(date = new Date()) {
  const p = beijingParts(date);
  return beijingToDate({ ...p, hour: 0, minute: 0, second: 0 });
}

// —— Batch API 半价计价：批量任务无缓存语义，按闲时全未命中 × 0.5 ——
export const BATCH_DISCOUNT = 0.5;
/**
 * @param {any} modelName
 * @param {any} promptTokens
 * @param {any} completionTokens
 */
export function estimateBatchCost(modelName, promptTokens, completionTokens) {
  const pricing = effectivePricing(modelName);
  // P0-4 同口径（v0.4.6）：无价模型返 null 而非 0。Batch 路径此前恒返 0，导致
  // ① `--max-cost` 预算拦截对「无内置/外部/覆盖价格」的模型静默失效（0 > maxCost 恒 false），
  // ② /cost 把未知费用显示成 ≈¥0.00000 冒充免费。与 estimateCost 的语义保持一致。
  if (!pricing) return null;
  return ((promptTokens * pricing.offpeak.input + completionTokens * pricing.offpeak.output) / 1e6) * BATCH_DISCOUNT;
}

// usage 中的缓存拆分（DeepSeek 返回字段）
/**
 * @param {any} usage
 */
export function cacheSplit(usage) {
  const hit = usage?.prompt_cache_hit_tokens;
  const miss = usage?.prompt_cache_miss_tokens;
  if (Number.isFinite(hit) && Number.isFinite(miss)) {
    return { hit, miss, rate: hit + miss > 0 ? hit / (hit + miss) : 0 };
  }
  return null;
}

// 合并内置价与用户覆盖：offpeak 字段覆盖 offpeak，over.peak 覆盖 peak（缺省沿用 offpeak）
/** @type {{ mtime: number, overrides: Record<string, any> }} */
let overridesCache = { mtime: 0, overrides: {} };
function pricingOverrides() {
  try {
    const file = path.join(mingdaoHome(), 'config.json');
    const st = fs.statSync(file);
    if (st.mtimeMs !== overridesCache.mtime) {
      const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
      overridesCache = { mtime: st.mtimeMs, overrides: cfg?.pricing?.overrides || {} };
    }
  } catch {}
  return overridesCache.overrides;
}
/**
 * @param {any} modelName
 */
// P0-4（v0.4.5）：判断模型是否有价格数据（内置定价或外部定价或 overrides）——
// 无价模型 estimateCost 恒 0，费用护栏/仪表盘/分账静默失真，必须显式暴露给调用方告警。
export function hasPricing(/** @type {any} */ modelName) {
  return Boolean(modelName && effectivePricing(modelName));
}

/** @param {any} modelName */
function effectivePricing(modelName) {
  const preset = modelPreset(modelName);
  const ext = externalPricing().data?.models?.[modelName] || null;
  const over = pricingOverrides()[modelName] || {}; // 审计 Q3：mtime 缓存替代每轮读盘
  const base = ext || preset?.pricing || null;
  // P0 修复（v0.4.6）：overrides 本身就是一条价格来源，必须与 ext/preset 等价对待。
  // 此前「先判 base 是否存在」就 return null，导致用户按护栏提示给 gpt-5 / 本地模型配的
  // config.pricing.overrides 完全不生效：hasPricing=false → estimateCost=null →
  // cache-stats 记 cost=null（当 0 累计）→ todayCost 看不到这些消费 → 护栏永不拦截。
  // 内置 12 个模型里只有 3 个 DeepSeek 带 pricing，即「每日上限防超支」对另外 9 个
  // 以及全部动态发现/自定义模型形同虚设，而护栏给出的补救办法恰是这条不生效的路径。
  const hasOver = Object.keys(over).length > 0;
  if (!base && !hasOver) return null;
  // 仅靠 overrides 供价时，要求 input 与 output 都是有限正数：半张价格表会把缺失的一侧
  // 静默当成 0（输出免费 / 命中免费），比「未知（null）」更危险——宁可报无价并告警。
  if (!base) {
    const ok = (/** @type {any} */ v) => Number.isFinite(Number(v)) && Number(v) > 0;
    if (!ok(over.input) || !ok(over.output)) return null;
  }
  /** @type {(b: any, o?: any) => { input: number, output: number, cacheHit: number }} */
  const merge = (b, o = {}) => ({
    input: Number(o.input ?? b?.input ?? 0),
    output: Number(o.output ?? b?.output ?? 0),
    cacheHit: Number(o.cacheHit ?? b?.cacheHit ?? 0),
  });
  // 审计 H1（质检 0.1.68）：根级 overrides.{input,output,cacheHit} 是价格主体（offpeak 口径），
  // 必须同样传播到 peak——此前 peak 只吃 over.peak，高峰时段自定义价格被内置 peak 价替代，
  // 费用估算/护栏/前置预估全部失真且无任何信号。现在：peak 缺省沿用根级覆盖，over.peak 可再细分。
  const peakOver = {
    input: over.peak?.input ?? over.input,
    output: over.peak?.output ?? over.output,
    cacheHit: over.peak?.cacheHit ?? over.cacheHit,
  };
  return {
    offpeak: merge(base?.offpeak || base || {}, over),
    peak: merge(base?.peak || base?.offpeak || base || {}, peakOver),
  };
}

/**
 * @param {any} modelName
 * @param {any} promptTokens
 * @param {any} completionTokens
 * @param {{ hit: number, miss: number, rate?: number } | null} [cache]
 * @param {Date} [date]
 */
export function estimateCost(modelName, promptTokens, completionTokens, cache = null, date = new Date()) {
  const pricing = effectivePricing(modelName);
  // P0-4（v0.4.5）：无价返 null 而非 0——0 与「未知」语义完全混淆（0 被当作「免费/没花钱」），
  // 下游护栏/分账/仪表盘据此静默失真。返回 null 强制调用方显式区分「未知」与「免费（0）」（技术评估 P0-4）。
  if (!pricing) return null;
  const price = isPeakHour(date) ? pricing.peak : pricing.offpeak;
  if (cache && Number.isFinite(cache.hit) && Number.isFinite(cache.miss)) {
    const hitPrice = price.cacheHit ?? 0;
    // 网关 hit+miss 与 prompt_tokens 口径不一致时，余量按未命中计价，避免漏计
    const miss = cache.miss + Math.max(0, promptTokens - cache.hit - cache.miss);
    return (cache.hit * hitPrice + miss * price.input + completionTokens * price.output) / 1e6;
  }
  return (promptTokens * price.input + completionTokens * price.output) / 1e6;
}

/**
 * @param {any} modelName
 * @param {any} promptTokens
 * @param {any} completionTokens
 * @param {any} [usage]
 */
export function estimateCostLabel(modelName, promptTokens, completionTokens, usage = null) {
  const cache = cacheSplit(usage);
  const c = estimateCost(modelName, promptTokens, completionTokens, cache);
  // P0-4（v0.4.5）：无价返 null → 标签置空（不显示「≈¥0.0000」冒充免费）
  if (c == null) return '';
  const yuan = c.toFixed(5);
  const hitPart =
    cache && cache.hit + cache.miss > 0 ? ` · 缓存命中 ${(cache.rate * 100).toFixed(0)}%` : ' · 未计缓存折扣';
  return ` ≈¥${yuan}（${isPeakHour() ? '高峰' : '闲时'}${hitPart}）${pricingDataStale() ? ' · ⚠ 价格表过期，运行 mingdao update --pricing 刷新' : ''}`;
}

// ============================================================================
// v0.13.0（H-03）：应用全家桶成本 Breakdown —— 非 token 工具成本（搜索/抓取/文件/ASR/TTS）
// ============================================================================
//
// 审计 H-03：estimateCost 只算 token；`server_tool_use` 次数、Files 按页、ASR 时长、TTS 字符
// 都没计，费用护栏与 /cost 失真。这里把**非 token 用量**也纳入一份可审计的 breakdown：
//   · 用量（次数/页数/秒数/计费字符）来自协议（usage.server_tool_use / ASR duration_ms / TTS billedChars）；
//   · 单价外置在 TOOL_PRICES（带日期 + 来源）；**官方文档日 2026-12-16 / 未核实**；
//   · 拿不到用量、或没有单价 → 对应金额 null（未知），`complete:false`、`total:null`；
//     绝不把未知显示成近似 ¥0。"0 次" 是已知的 0 元，与 "未知" 严格区分。
//   · 与既有 `estimateCost` / cache-stats 的 token 口径完全兼容：token 金额仍走 estimateCost。

/** 官方价格页快照日期（按 v0.13.0 计划口径；实际访问 2026-12-26）。价格未核实。 */
export const APP_TOOL_PRICE_AS_OF = '2026-12-16';
/** 官方价格文档链接（2026-12-26 访问）。 */
export const APP_TOOL_PRICE_SOURCE = 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing/';

/**
 * 应用全家桶「非 token」工具单价表 —— **官方文档日 2026-12-16 / 未核实**。
 *
 * 单位统一为「元 / 下表单位」：`*Per1k` = 元 / 1000 次（搜索/抓取）或 1000 页（文件）或
 * 1000 计费字符（TTS）；`asrPerSecond` = 元 / 秒。**刊例价（未计限时折扣）**，保守上界。
 *
 * 官方文档（2026-12-26 访问，价格页 2026-12-14 更新）：
 *   · 服务端搜索/抓取（Messages 联网工具，即 `usage.server_tool_use` 所计）：
 *     自北京时间 **2026-11-18 12:00** 起**不再按次计费**——结果拼进上下文，按模型 token 计费。
 *     所以 `webSearchPer1k = webFetchPer1k = 0`；**不是**漏计。
 *   · 独立 Search / Fetch API 才按次：¥5 / 1000 次成功请求（本模块的 app 路径不走那两个接口）。
 *   · 文件解析 / OCR：¥1.5 / 1000 页（`user_data` 原文件不计费；页数 API 不返回 → 只能标未知）。
 *   · TTS：¥3 / 10,000 计费字符（汉字 2、其它 1）→ ¥0.3 / 1000 计费字符；限时 5 折 ¥1.5/万。
 *   · ASR：¥0.78 / 小时（刊例价；限时 5 折 ¥0.39/小时），按秒、不足 1 秒进 1。
 *
 * 价格会变、且未与真实账单核对 → 所有 breakdown 带 `pricesVerified:false` / `pricedAt` / `source`；
 * 调用方/UI 不得把它当作已核实金额。要改价请改这里（不是散落在 UI）。
 *
 * @type {Readonly<{asOf: string, currency: string, verified: boolean, source: string, webSearchPer1k: number|null, webFetchPer1k: number|null, filePagePer1k: number|null, asrPerSecond: number|null, ttsPer1kBilledChar: number|null}>}
 */
export const TOOL_PRICES = Object.freeze({
  asOf: APP_TOOL_PRICE_AS_OF,
  currency: 'CNY',
  verified: false,
  source: APP_TOOL_PRICE_SOURCE,
  // 2026-11-18 起模型内服务端搜索/抓取不再按次计费（仅 token）；独立 API 才是 ¥5/千次。
  webSearchPer1k: 0,
  webFetchPer1k: 0,
  // 文件解析 / OCR：¥1.5 / 1000 页。
  filePagePer1k: 1.5,
  // ASR：¥0.78 / 小时，按秒（不足 1 秒进 1）。
  asrPerSecond: 0.78 / 3600,
  // TTS：¥3 / 10,000 计费字符 → ¥0.3 / 1000 计费字符。
  ttsPer1kBilledChar: 3 / 10000 * 1000,
});

/**
 * @typedef {Object} AppCostAmounts
 * @property {number|null} tokens token 金额（元）
 * @property {number|null} webSearch 服务端搜索金额（元）
 * @property {number|null} webFetch 服务端抓取金额（元）
 * @property {number|null} filePages 文件解析/OCR 金额（元）
 * @property {number|null} asr ASR 金额（元）
 * @property {number|null} tts TTS 金额（元）
 */

/**
 * @typedef {Object} AppCostBreakdown
 * @property {{applicable: boolean, input: number|null, output: number|null, cacheRead: number|null, cacheWrite: number|null, cost: number|null}} tokens
 * @property {number|null} webSearchRequests 服务端搜索次数（`usage.server_tool_use.web_search_requests`，含失败尝试）
 * @property {number|null} webFetchRequests 服务端抓取次数（`usage.server_tool_use.web_fetch_requests`）
 * @property {number|null} filePages 文件解析/OCR 页数（API 不返回 → 通常为 null）
 * @property {number|null} asrSeconds ASR 秒数（向上取整；未传/未知 → null）
 * @property {number|null} ttsBilledChars TTS 计费字符（汉字 2、其它 1）
 * @property {AppCostAmounts} amounts 逐项金额；null = 未知（无价或缺量），不是 0
 * @property {number|null} total 全部有价时 = 各项之和；有任何未知 = null
 * @property {boolean} usageUnknown 是否存在未知用量（token 缺失，或次数/页数/秒数/字符缺失）
 * @property {boolean} complete 是否全部有价（无 missing）
 * @property {string[]} missing 未知项（tokens/webSearch/webFetch/filePages/asr/tts）
 * @property {string} currency 币种（CNY）
 * @property {string} pricedAt 单价表日期（官方文档日 2026-12-16）
 * @property {boolean} pricesVerified 单价是否经真实账单核实（当前恒 false）
 * @property {string} source 单价的官方文档链接
 */

/**
 * 把任意值归一成「有限非负数或 null」。
 * @param {any} value
 * @returns {number|null}
 */
function nonNegativeOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/**
 * 按「元 / 1k 单位」计价；次数为 0 → 0（已知免费），次数未知 → null，缺单价（null）→ null。
 * @param {number|null} count
 * @param {any} per1k
 * @returns {number|null}
 */
function pricePer1k(count, per1k) {
  if (count === null) return null;
  if (count === 0) return 0;
  const p = nonNegativeOrNull(per1k);
  if (p === null) return null;
  return (count * p) / 1000;
}

/**
 * 构造一次应用调用的 **AppCostBreakdown**（v0.13.0 H-03；Web / CLI 共用，纯计算）。
 *
 * token 部分复用 `estimateCost`（缓存命中口径与 cachestats 完全一致：prompt = input + cacheRead
 * + cacheWrite；hit = cacheRead；miss = input + cacheWrite）。非 token 部分按 TOOL_PRICES 定价。
 * 任何一项「用量未知」或「单价未知」→ 该项金额 null、`complete:false`、`total:null`；
 * 未知绝不写成 0。
 *
 * @param {{
 *   model?: string|null,
 *   usage?: any,
 *   serverToolUse?: {searchRequests?: any, fetchRequests?: any}|null,
 *   filePages?: number|null,
 *   asrSeconds?: number|null,
 *   ttsBilledChars?: number|null,
 *   tokenUsageApplicable?: boolean,
 *   date?: Date,
 *   prices?: any,
 * }} [input]
 * @returns {AppCostBreakdown}
 */
export function buildAppCostBreakdown(input = {}) {
  const rawPrices = input.prices && typeof input.prices === 'object' ? input.prices : {};
  const prices = { ...TOOL_PRICES, ...rawPrices };
  const tokenApplicable = input.tokenUsageApplicable !== false;
  const usage = input.usage && typeof input.usage === 'object' ? /** @type {any} */ (input.usage) : null;
  const u = /** @type {any} */ (usage || {});

  const rawInput = u.input_tokens ?? u.prompt_tokens;
  const rawOutput = u.output_tokens ?? u.completion_tokens;
  const inputTokens = nonNegativeOrNull(rawInput);
  const outputTokens = nonNegativeOrNull(rawOutput);
  const tokenComplete = !tokenApplicable || (inputTokens !== null && outputTokens !== null && inputTokens + outputTokens > 0);
  const cacheRead = tokenApplicable ? (usage ? nonNegativeOrNull(u.cache_read_input_tokens) ?? 0 : null) : 0;
  const cacheWrite = tokenApplicable ? (usage ? nonNegativeOrNull(u.cache_creation_input_tokens) ?? 0 : null) : 0;

  /** @type {{applicable: boolean, input: number|null, output: number|null, cacheRead: number|null, cacheWrite: number|null, cost: number|null}} */
  let tokens;
  if (!tokenApplicable) {
    // ASR / TTS：没有 token 用量（不是「未知」）——0 是已知的 0，不参与 token 计价。
    tokens = { applicable: false, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
  } else {
    let tokenCost = null;
    if (tokenComplete) {
      const prompt = /** @type {number} */ (inputTokens) + /** @type {number} */ (cacheRead) + /** @type {number} */ (cacheWrite);
      const hit = /** @type {number} */ (cacheRead);
      const miss = /** @type {number} */ (inputTokens) + /** @type {number} */ (cacheWrite);
      const cache = hit + miss > 0 ? { hit, miss } : null;
      tokenCost = estimateCost(String(input.model || ''), prompt, /** @type {number} */ (outputTokens), cache, input.date || new Date());
    }
    tokens = {
      applicable: true,
      input: inputTokens,
      output: outputTokens,
      cacheRead,
      cacheWrite,
      cost: tokenCost,
    };
  }

  // —— 工具计数：协议 usage.server_tool_use 为准；缺失时用事件侧计数兜底 ——
  const st = usage && u.server_tool_use && typeof u.server_tool_use === 'object' ? u.server_tool_use : null;
  const eventSearch = nonNegativeOrNull(input.serverToolUse?.searchRequests);
  const eventFetch = nonNegativeOrNull(input.serverToolUse?.fetchRequests);
  let webSearchRequests = st ? nonNegativeOrNull(st.web_search_requests) : null;
  let webFetchRequests = st ? nonNegativeOrNull(st.web_fetch_requests) : null;
  if (webSearchRequests === null) webSearchRequests = eventSearch;
  if (webFetchRequests === null) webFetchRequests = eventFetch;
  // 官方：server_tool_use 仅在任一项 > 0 时出现 → 有 usage 但字段缺席 = 0 次（已知）。
  // 但 usage 本身缺失（token 未知）且事件侧也没计数 → 次数未知（null），不能假装 0。
  if (webSearchRequests === null && tokenComplete) webSearchRequests = 0;
  if (webFetchRequests === null && tokenComplete) webFetchRequests = 0;

  // —— 非 token 用量：未传 = 0（没有该调用）；显式 null/非法 = 未知 ——
  const filePages = input.filePages === undefined ? 0 : nonNegativeOrNull(input.filePages);
  const asrSeconds = input.asrSeconds === undefined ? 0 : nonNegativeOrNull(input.asrSeconds);
  const ttsBilledChars = input.ttsBilledChars === undefined ? 0 : nonNegativeOrNull(input.ttsBilledChars);

  // —— 逐项金额（null = 未知，不是 0）——
  /** @type {AppCostAmounts} */
  const amounts = {
    tokens: tokens.cost,
    webSearch: pricePer1k(webSearchRequests, prices.webSearchPer1k),
    webFetch: pricePer1k(webFetchRequests, prices.webFetchPer1k),
    filePages: pricePer1k(filePages, prices.filePagePer1k),
    asr: asrSeconds === null ? null : asrSeconds === 0 ? 0 : (() => {
      const p = nonNegativeOrNull(prices.asrPerSecond);
      return p === null ? null : asrSeconds * p;
    })(),
    tts: ttsBilledChars === null ? null : ttsBilledChars === 0 ? 0 : (() => {
      const p = nonNegativeOrNull(prices.ttsPer1kBilledChar);
      return p === null ? null : (ttsBilledChars * p) / 1000;
    })(),
  };

  /** @type {string[]} */
  const missing = [];
  for (const key of /** @type {(keyof AppCostAmounts)[]} */ (['tokens', 'webSearch', 'webFetch', 'filePages', 'asr', 'tts'])) {
    if (amounts[key] === null) missing.push(key);
  }
  const complete = missing.length === 0;
  let sum = 0;
  for (const key of /** @type {(keyof AppCostAmounts)[]} */ (['tokens', 'webSearch', 'webFetch', 'filePages', 'asr', 'tts'])) {
    const v = amounts[key];
    if (v !== null) sum += v;
  }
  const total = complete ? sum : null;
  const usageUnknown =
    (tokenApplicable && !tokenComplete) ||
    webSearchRequests === null ||
    webFetchRequests === null ||
    filePages === null ||
    asrSeconds === null ||
    ttsBilledChars === null;

  return {
    tokens,
    webSearchRequests,
    webFetchRequests,
    filePages,
    asrSeconds,
    ttsBilledChars,
    amounts,
    total,
    usageUnknown,
    complete,
    missing,
    currency: String(prices.currency || 'CNY'),
    pricedAt: String(prices.asOf || APP_TOOL_PRICE_AS_OF),
    pricesVerified: prices.verified === true,
    source: String(prices.source || APP_TOOL_PRICE_SOURCE),
  };
}
