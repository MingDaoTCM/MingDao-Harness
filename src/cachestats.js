// 缓存命中统计：记录每次用量的缓存命中/未命中，支撑「缓存命中率仪表盘」。
// 落盘 <home>/cache-stats.jsonl，每行：{at, model, prompt, completion, hit, miss, cost, saved}

import fs from 'node:fs';
import path from 'node:path';
import { mingdaoHome, ensureHome } from './config.js';
import { estimateCost, cacheSplit, beijingDayStart, beijingParts } from './pricing.js';
import { withFileLockSync, withFileLock, atomicWriteFileSync, appendFilePrivateSync } from './atomic-write.js';

export function cacheStatsFile() {
  return path.join(mingdaoHome(), 'cache-stats.jsonl');
}

// 低频轮转（评估 P3-3：此前无限增长且每次全量解析）
// v0.6.2（第三方代码审计 P2-2）：触发改为**文件大小**，删掉进程内计数。
// 三份「追加 + 超限截断」实现（audit / journal / cachestats）此前都用进程内计数，
// 对 CLI 用户永远不成立（每次只写几条、进程结束归零）——轮转全是**死代码**，文件无界增长。
// 这里尤其要紧：todayCost() 与日费用护栏读的就是本文件。
const MAX_LINES = 20000;
const KEEP_LINES = 10000;
const MAX_BYTES = 4 * 1024 * 1024; // 约合 20000 行

// v0.6.2（第三方报告 B-WS-1/2 第三处）：写入失败**不再静默**。
//
// 为什么这一处特别要紧：cache-stats.jsonl 是 todayCost() 与日费用护栏（costGuard）的**唯一数据源**。
// 读侧早就做了「读不了就告警一次、返回 null 表示无法判断」（见 cost-guard.js）——
// 而写侧一直 `catch {}`：**追加失败时文件根本不变**，于是读侧的 mtime 缓存继续命中旧值，
// 护栏拿到一个「看起来正常」的偏小数字，用户可能超支而毫不知情。
// 读侧已经会说真话，写侧不会——这就是本次要补的不对称。
let writeWarned = false;
let rotateWarned = false;
let lastWriteError = /** @type {string|null} */ (null);

/** 费用明细最近一次写失败原因（无则 null）。给诊断与测试用，避免只能靠 console 观察。 */
export function cacheStatsWriteError() {
  return lastWriteError;
}

/**
 * @param {any} entry
 * @returns {{ok: boolean, error: string|null, phase: 'append'|'rotate'|null}}
 */
/**
 * 构造要落盘的那一行（含 ensureHome）；同步/异步写入口共用，防止两份 JSON 字段漂移。
 * @param {any} entry @returns {string}
 */
function buildCacheStatsLine(/** @type {any} */ entry) {
  ensureHome(); // 审计 B10：与 audit/journal 一致，目录缺失不静默丢统计
  return JSON.stringify({
    at: Date.now(),
    model: entry.model || '',
    prompt: entry.prompt || 0,
    completion: entry.completion || 0,
    hit: entry.hit ?? null,
    miss: entry.miss ?? null,
    cost: entry.cost ?? null,
    saved: entry.saved ?? null,
    batch: entry.batch === true ? true : undefined, // Batch API 半价任务标记（/cost 分账展示）
    steps: entry.steps ?? undefined, // 本回合步数（状态栏 步数统计）
    llmMs: entry.llmMs ?? undefined, // 模型调用总耗时（状态栏 LLM 时长/tok-s）
    toolMs: entry.toolMs ?? undefined, // 工具执行总耗时（状态栏 工具调用时长）
    firstTokenMs: entry.firstTokenMs ?? undefined, // 首 token 延迟（状态栏平均首 token）
    reasoning: entry.reasoning ?? undefined, // 省钱 B3：推理 token 估算（费用二级分账维度）
    byTool: Array.isArray(entry.byTool) ? entry.byTool : undefined, // 省钱 B3：逐工具 {tool,calls,ms}
    // v0.5.0 A4：垂域 Pack 归因（**标记记录**：cost 记 null 不计入 todayCost，
    // 真实费用仍在回合级记录里 —— 两者相加不会重复计费；packCost 仅供 --by pack 展示）
    pack: entry.pack ? String(entry.pack) : undefined,
    purpose: entry.purpose ? String(entry.purpose) : undefined,
    packCost: Number.isFinite(Number(entry.packCost)) ? Number(entry.packCost) : undefined,
    // v0.4.7（T17）：辅助模型调用（路由分类器 / 自动标题 / 记忆提炼）标记——
    // 这些调用不在 agent 回合 usage 里，单独入账，不与回合级重复计费。
    aux: entry.aux === true ? true : undefined,
    auxReason: entry.auxReason ? String(entry.auxReason) : undefined,
    // v0.6.7（报告一 H-4 / M-10）：这笔消费**用量未知**（服务端没回 usage、或批次在拿不到
    // token 数的情况下失败/被取消）。金额按 null 记，但 todayCost 会把条数汇总成可见信号，
    // 免得"没记账"被读成"没花钱"。
    usageUnknown: entry.usageUnknown === true ? true : undefined,
    // v0.13.0（H-03）：应用全家桶成本明细（token + 搜索/抓取/文件/ASR/TTS；缺量/缺价 = null，
    // complete:false / total:null）。旧记录没有该字段 → 读取端按「无明细」容忍，不做 0 填充。
    costBreakdown: entry.costBreakdown && typeof entry.costBreakdown === 'object' ? entry.costBreakdown : undefined,
    costComplete: entry.costComplete === true ? true : undefined,
    // v0.16.0 U-CACHE：子代理分量（主代理命中率分口径）。仅在有子代理用量时写入——
    // 无子代理的旧/新记录**逐字不变**；旧记录读取端按 0 处理 → main 口径与总口径一致。
    subPrompt: entry.subPrompt != null && Number.isFinite(Number(entry.subPrompt)) ? Number(entry.subPrompt) : undefined,
    subCompletion: entry.subCompletion != null && Number.isFinite(Number(entry.subCompletion)) ? Number(entry.subCompletion) : undefined,
    subHit: entry.subHit != null && Number.isFinite(Number(entry.subHit)) ? Number(entry.subHit) : undefined,
    subMiss: entry.subMiss != null && Number.isFinite(Number(entry.subMiss)) ? Number(entry.subMiss) : undefined,
    subCalls: entry.subCalls != null && Number.isFinite(Number(entry.subCalls)) ? Number(entry.subCalls) : undefined,
    note: entry.note ? String(entry.note).slice(0, 200) : undefined,
  });
}

/**
 * 锁内临界区：追加 + 低频轮转。**追加与轮转必须同一把锁**（v0.6.3 BUG-009）：
 * 原实现「锁外追加 + 锁内轮转」时，B 的行落在 A 的读/写之间会被整文件替换覆盖；
 * 丢的是费用明细，而它是日费用护栏的依据（少计 → 超支而不自知）。
 * `markAppended` 在追加成功、**轮转之前**调用：轮转失败要如实报成 rotate，不能报成 append。
 * @param {string} line @param {() => void} markAppended
 */
function appendCacheStatsUnderLock(/** @type {string} */ line, /** @type {() => void} */ markAppended) {
  appendFilePrivateSync(cacheStatsFile(), line + '\n');
  markAppended();
  if (fs.statSync(cacheStatsFile()).size > MAX_BYTES) {
    // 审计 P2-3（v0.4.2）：轮转的 read-modify-write 同样有并发窗口，现在它与追加在同一锁内。
    // v0.4.6 P2：轮转必须保留**当天全部**记录。此前只保留最后 KEEP_LINES 行——
    // 单进程写满 2 万条后，当天早先的费用会被裁掉，todayCost() 随之变小，
    // 日费用护栏被静默重置（用户可再次超支而不自知）。当天行（最多 MAX_LINES 条）
    // 与最近 KEEP_LINES 行取并集，去重且保持原顺序。
    const raw = fs.readFileSync(cacheStatsFile(), 'utf8');
    const rows = raw.split('\n').filter(Boolean);
    if (rows.length > MAX_LINES) {
      const dayStart = beijingDayStart().getTime();
      const todayLines = rows.filter((/** @type {string} */ l) => {
        try {
          return (JSON.parse(l).at || 0) >= dayStart;
        } catch {
          return false;
        }
      });
      const tail = rows.slice(-KEEP_LINES);
      const tailSet = new Set(tail);
      const todayCapped = todayLines.length > MAX_LINES ? todayLines.slice(-MAX_LINES) : todayLines;
      const todaySet = new Set(todayCapped);
      const merged = [...todayCapped, ...tail.filter((l) => !todaySet.has(l))];
      // 顺序按原文件恢复（避免打乱 byDay 折线的时间序）
      const order = new Map(rows.map((l, k) => [l, k]));
      merged.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
      atomicWriteFileSync(cacheStatsFile(), merged.join('\n') + '\n');
    }
  }
}

/** 写失败的统一收口：区分「追加失败（真的丢账）」与「轮转失败（文件会变大，不丢账）」。
 * @param {any} err @param {boolean} appended
 * @returns {{ok: false, error: string, phase: 'append'|'rotate'}} */
function cacheStatsFailure(/** @type {any} */ err, /** @type {boolean} */ appended) {
  const msg = String(/** @type {any} */ (err)?.message ?? err);
  lastWriteError = msg;
  if (!appended) {
    // 只提示一次：写不进去通常是持续性问题（磁盘满/权限），每回合刷屏反而让人忽略它
    if (!writeWarned) {
      writeWarned = true;
      console.warn(
        `[MingDao] ⚠ 费用明细写入失败：${msg}\n` +
          `  今日费用护栏会**少计**这部分消费（可能超支而不知）；请检查 ${cacheStatsFile()} 的磁盘空间与权限。`
      );
    }
    return { ok: false, error: msg, phase: 'append' };
  }
  // 追加已成功、只有轮转失败：丢的不是账，而是文件会持续增长
  if (!rotateWarned) {
    rotateWarned = true;
    console.warn(`[MingDao] ⚠ 费用明细轮转失败：${msg}\n  ${cacheStatsFile()} 会持续增长（不影响计费，但请检查磁盘空间/权限）。`);
  }
  return { ok: false, error: msg, phase: 'rotate' };
}

/**
 * 记录一条缓存/用量明细（**同步版**：CLI/REPL 与 tasks worker 进程用）。
 * @param {any} entry
 * @returns {{ok: boolean, error: string|null, phase: 'append'|'rotate'|null}}
 */
export function recordCacheStats(/** @type {any} */ entry) {
  let line;
  try {
    line = buildCacheStatsLine(entry);
  } catch (err) {
    return cacheStatsFailure(err, false);
  }
  let appended = false;
  try {
    withFileLockSync(cacheStatsFile() + '.lock', () => appendCacheStatsUnderLock(line, () => {
      appended = true;
    }));
  } catch (err) {
    return cacheStatsFailure(err, appended);
  }
  return { ok: true, error: null, phase: null };
}

/**
 * 记录一条缓存/用量明细 —— **WebUI 请求路径用它**（v0.7.0 §1.4）。
 * 本函数在聊天收尾路径上、每回合至少一条；同步版在锁争用时用 `Atomics.wait` 睡眠，
 * 会把整个 WebUI 事件循环（含其它会话的 SSE）冻住。这里 `await withFileLock` 让出事件循环。
 * @param {any} entry
 * @returns {Promise<{ok: boolean, error: string|null, phase: 'append'|'rotate'|null}>}
 */
export async function recordCacheStatsAsync(/** @type {any} */ entry) {
  let line;
  try {
    line = buildCacheStatsLine(entry);
  } catch (err) {
    return cacheStatsFailure(err, false);
  }
  let appended = false;
  try {
    await withFileLock(cacheStatsFile() + '.lock', () => appendCacheStatsUnderLock(line, () => {
      appended = true;
    }));
  } catch (err) {
    return cacheStatsFailure(err, appended);
  }
  return { ok: true, error: null, phase: null };
}

// listCacheStats 读取缓存（审计：costGuard 每步 / WebUI 每 15s / /cost 命令都调用——
// 四报告共识 P2-2/§3.3-A：全文件读+逐行 parse 会随 JSONL 增长线性放大 IO。
// 按 mtimeMs+size 双键缓存；写入追加会改两者，轮转重写同样改，缓存自动失效）
let /** @type {any} */ _statsCache = null;

export function listCacheStats(limit = 2000) {
  const r = listCacheStatsStrict(limit);
  return r.ok ? r.entries : [];
}

/**
 * 严格读取（v0.6.7 / 报告一 H-3）：区分「文件不存在」与「真的读不出来」。
 *
 * 为什么必须区分：`todayCost()` 护栏此前经过**宽松版**读取——`listCacheStats` 内部 `catch → []`，
 * 于是"statSync 能过、readFileSync 失败"（Windows 杀软锁文件、权限竞态、盘符瞬断）会被当成
 * **空列表 = 今日消费 ¥0**，护栏据此判定"没超支"并继续放行，且**没有任何告警**——
 * 与该文件自己写下的「绝不静默当 0」（cost-guard.js）的纪律直接冲突。
 * 护栏要的是「能不能读到」，不是「读到几条」。
 *
 * v0.11.0（会话与持久化域 P2）：逐行 `JSON.parse` 失败的行不再被**静默丢弃**——崩溃/掉电
 * 留下的半截行会让今日费用与护栏少计，而调用方此前连"少了几条"都无从得知。现在返回
 * `skipped` 计数，由费用护栏处打一条可见告警（**不阻断执行**）。
 * @param {number} [limit]
 * @returns {{ok: true, entries: any[], skipped: number} | {ok: false, error: string, code: string}}
 */
export function listCacheStatsStrict(limit = 2000) {
  try {
    const file = cacheStatsFile();
    const st = fs.statSync(file);
    if (!/** @type {any} */ _statsCache || _statsCache.mtimeMs !== st.mtimeMs || _statsCache.size !== st.size || _statsCache.limit < limit) {
      const raw = fs.readFileSync(file, 'utf8');
      const out = [];
      let skipped = 0;
      for (const l of raw.split('\n')) {
        if (!l.trim()) continue;
        try {
          out.push(JSON.parse(l));
        } catch {
          // 坏行必须计数并上抛给调用方（可见），不能静默丢——它是"今日费用少计"的直接来源。
          skipped += 1;
        }
      }
      _statsCache = { mtimeMs: st.mtimeMs, size: st.size, limit, lines: out, skipped };
    }
    return { ok: true, entries: _statsCache.lines.slice(-limit), skipped: Number(_statsCache.skipped) || 0 };
  } catch (/** @type {any} */ err) {
    // 读失败时**不能**复用旧缓存：这份数据是护栏的判据，宁可说"读不到"也不能给一份过期账
    return { ok: false, error: String(err?.message ?? err), code: String(err?.code || '') };
  }
}

// v0.16.0 U-CACHE：子代理分量夹取——子账不得超过总账；负数/NaN/异常一律按 0。
// 旧记录无 sub* 字段 → 全为 0，于是 main 口径与总口径逐字一致、subRate 为 null。
function subAmount(/** @type {any} */ v, /** @type {any} */ total) {
  const n = Number(v);
  const t = Number(total);
  if (!Number.isFinite(n) || n <= 0 || !Number.isFinite(t) || t <= 0) return 0;
  return Math.min(n, t);
}

/**
 * 拆一条记录的「总量 / 子代理分量 / 主代理分量」（v0.16.0 U-CACHE）。
 * 纯函数；对旧记录/脏数据（负数、子账 > 总账）安全：子账夹取到 [0, total]。
 * @param {any} e
 */
function attributionOf(/** @type {any} */ e) {
  const prompt = Number(e?.prompt) || 0;
  const completion = Number(e?.completion) || 0;
  const hit = Number(e?.hit) || 0;
  const miss = Number(e?.miss) || 0;
  const subPrompt = subAmount(e?.subPrompt, prompt);
  const subCompletion = subAmount(e?.subCompletion, completion);
  const subHit = subAmount(e?.subHit, hit);
  const subMiss = subAmount(e?.subMiss, miss);
  const subCalls = Math.max(0, Math.trunc(Number(e?.subCalls) || 0));
  return {
    prompt, completion, hit, miss,
    subPrompt, subCompletion, subHit, subMiss, subCalls,
    mainPrompt: prompt - subPrompt,
    mainCompletion: completion - subCompletion,
    mainHit: hit - subHit,
    mainMiss: miss - subMiss,
  };
}

export function summarizeCacheStats(/** @type {any} */ entries) {
  const sum = /** @type {any} */ ({
    turns: entries.length, prompt: 0, completion: 0, hit: 0, miss: 0, cost: 0, saved: 0, steps: 0, llmMs: 0, toolMs: 0, firstTokenCount: 0, firstTokenSumMs: 0,
    // v0.16.0 U-CACHE：分口径聚合（总口径 hit/miss/rate 保持不变；无子代理时 main* 与总口径相同）
    mainPrompt: 0, mainCompletion: 0, mainHit: 0, mainMiss: 0,
    subPrompt: 0, subCompletion: 0, subHit: 0, subMiss: 0, subCalls: 0,
  });
  for (const e of entries) {
    sum.prompt += e.prompt || 0;
    sum.completion += e.completion || 0;
    sum.hit += e.hit || 0;
    sum.miss += e.miss || 0;
    const a = attributionOf(e);
    sum.mainPrompt += a.mainPrompt;
    sum.mainCompletion += a.mainCompletion;
    sum.mainHit += a.mainHit;
    sum.mainMiss += a.mainMiss;
    sum.subPrompt += a.subPrompt;
    sum.subCompletion += a.subCompletion;
    sum.subHit += a.subHit;
    sum.subMiss += a.subMiss;
    sum.subCalls += a.subCalls;
    sum.cost += e.cost || 0;
    sum.saved += e.saved || 0;
    sum.steps += e.steps || 0;
    sum.llmMs += e.llmMs || 0;
    sum.toolMs += e.toolMs || 0;
    if (e.firstTokenMs != null) {
      sum.firstTokenCount += 1;
      sum.firstTokenSumMs += e.firstTokenMs;
    }
  }
  sum.rate = sum.hit + sum.miss > 0 ? sum.hit / (sum.hit + sum.miss) : null;
  // v0.16.0 U-CACHE：rate 仍是含子代理总口径；mainRate 排除子代理（旧记录 === rate）；subRate 无子代理数据时 null。
  sum.mainRate = sum.mainHit + sum.mainMiss > 0 ? sum.mainHit / (sum.mainHit + sum.mainMiss) : null;
  sum.subRate = sum.subHit + sum.subMiss > 0 ? sum.subHit / (sum.subHit + sum.subMiss) : null;
  sum.firstTokenAvgMs = sum.firstTokenCount > 0 ? sum.firstTokenSumMs / sum.firstTokenCount : null;
  sum.tokensPerSec = sum.llmMs > 0 ? (sum.completion / (sum.llmMs / 1000)) : null;
  return sum;
}

// 记录一次用量（agent 侧调用）：自动计算命中拆分与节省额；perf 为回合性能指标（状态栏）
/** 计算并组装一条用量记录（纯计算，不落盘）；同步/异步入口共用，防口径漂移。
 * @param {any} modelName @param {any} usage @param {any} perf */
function buildUsageEntry(/** @type {any} */ modelName, /** @type {any} */ usage, /** @type {any} */ perf) {
  const split = cacheSplit(usage);
  // v0.4.6：峰谷单价按「请求发起时刻」判定。响应落地与发起可能跨 12:00/18:00 边界，
  // 用 new Date()（落账时刻）会把高峰调用记成闲时价（或少记一半），日累计与护栏随之偏移。
  const priceAt = Number(perf?.requestStartAt) > 0 ? new Date(Number(perf.requestStartAt)) : undefined;
  const prompt = usage?.prompt_tokens || 0;
  const completion = usage?.completion_tokens || 0;
  // v0.6.7（报告一 H-4 / 报告二 S-2「未知 ≠ 0」）：服务端没回 usage 的调用**绝不能**以 ¥0 入账——
  // 那会让"少计"看起来像"没花钱"，护栏（warn/block/downgrade）随之失明且无信号。
  // 这里记 cost:null + usageUnknown:true，todayCost 会把它计成"今日有 N 次用量未知"，
  // 由护栏给出可见告警（金额无法估算，但事实被记下来了）。
  const usageUnknown = perf?.usageUnknown === true;
  let cost = null;
  let saved = null;
  if (usageUnknown) {
    cost = null;
    saved = null;
  } else if (split) {
    const base = estimateCost(modelName, prompt, completion, null, priceAt);
    cost = estimateCost(modelName, prompt, completion, split, priceAt);
    if (base != null && cost != null) saved = base - cost;
  } else {
    // P0-4（v0.4.5）：estimateCost 无价返 null，直接记录 null（未知）而非 0（免费）——
    // 覆盖内置定价 + 外部定价 + config.pricing.overrides 三条来源，不再依赖 modelPreset 单一判断。
    cost = estimateCost(modelName, prompt, completion, null, priceAt);
  }
  // v0.13.0（H-03）：ASR/TTS 等「tokens 不适用」的调用，整笔成本 = breakdown.total（不完整 → null，
  // 绝不写 0 假免费）。**应用对话的 token 口径不变**：仍按上面的 estimateCost 结果记账。
  const costBreakdown = perf?.costBreakdown && typeof perf.costBreakdown === 'object' ? perf.costBreakdown : null;
  if (costBreakdown && costBreakdown.tokens && costBreakdown.tokens.applicable === false) {
    cost = costBreakdown.complete === true ? costBreakdown.total : null;
    saved = null;
  }
  // v0.16.0 U-CACHE：子代理分量（perf.subagentUsage → entry.sub*）。合并进总 usage 的语义不变，
  // 这里只把「其中有多少来自子代理」写进记录，供分口径展示。无子代理用量时**不写字段**（旧契约不变）。
  const rawSub = perf?.subagentUsage && typeof perf.subagentUsage === 'object' ? perf.subagentUsage : null;
  const subPrompt = subAmount(rawSub?.prompt_tokens, prompt);
  const subCompletion = subAmount(rawSub?.completion_tokens, completion);
  const subHit = subAmount(rawSub?.prompt_cache_hit_tokens, split?.hit ?? 0);
  const subMiss = subAmount(rawSub?.prompt_cache_miss_tokens, split?.miss ?? 0);
  const subCalls = Math.max(0, Math.trunc(Number(rawSub?.calls) || 0));
  const hasSub = !!rawSub && (subCalls > 0 || subPrompt > 0 || subCompletion > 0 || subHit > 0 || subMiss > 0);
  return {
    model: modelName,
    prompt,
    completion,
    hit: split?.hit ?? null,
    miss: split?.miss ?? null,
    cost,
    saved,
    // v0.6.7（H-4）：显式标记"这次用量未知"，供 todayCost 汇总出可见信号
    ...(usageUnknown ? { usageUnknown: true } : {}),
    // v0.13.0（H-03）：成本明细（旧调用方不传 → undefined，行为不变）
    costBreakdown: costBreakdown || undefined,
    costComplete: costBreakdown ? costBreakdown.complete === true : undefined,
    steps: perf?.steps ?? undefined,
    llmMs: perf?.llmMs ?? undefined,
    toolMs: perf?.toolMs ?? undefined,
    firstTokenMs: perf?.firstTokenMs ?? undefined,
    reasoning: perf?.reasoningTokens ?? undefined, // 省钱 B3
    byTool: perf?.toolStats ?? undefined, // 省钱 B3
    // v0.16.0 U-CACHE：仅在有子代理用量时写入（旧记录/无子代理记录逐字不变）
    ...(hasSub ? { subPrompt, subCompletion, subHit, subMiss, subCalls } : {}),
  };
}

/** 同步记录一次用量（CLI/REPL/worker 进程）。
 * @param {any} modelName @param {any} usage @param {any} perf */
export function recordUsage(/** @type {any} */ modelName, /** @type {any} */ usage, /** @type {any} */ perf = null) {
  return recordCacheStats(buildUsageEntry(modelName, usage, perf));
}

/**
 * 异步记录一次用量 —— **WebUI 聊天收尾路径用它**（每回合至少一条，v0.7.0 §1.4）。
 * @param {any} modelName @param {any} usage @param {any} perf
 * @returns {Promise<{ok: boolean, error: string|null, phase: 'append'|'rotate'|null}>}
 */
export async function recordUsageAsync(/** @type {any} */ modelName, /** @type {any} */ usage, /** @type {any} */ perf = null) {
  return recordCacheStatsAsync(buildUsageEntry(modelName, usage, perf));
}

/**
 * REPL `/cost` 的「费用分账」文本行（v0.16.0 结构收口：从 `commands/repl.js` 的 runRepl 抽出，
 * 让分口径展示的文案增长不再顶高结构基线；输出与抽出前逐字一致）。
 * 有子代理数据时分别显示含子代理总命中率与主代理命中率；无子代理时文案保持旧版。
 * @param {any} bd costBreakdown() 的返回值
 * @returns {string[]}
 */
export function costBoxLines(bd) {
  const hasSub = Number(bd?.subCalls || 0) > 0 || bd?.subRate != null;
  const pct = (/** @type {any} */ r) => (r != null ? (r * 100).toFixed(0) + '%' : '暂无缓存数据');
  return [
    `累计  ≈¥${bd.totalCost.toFixed(5)} · 今日 ≈¥${bd.today.toFixed(5)}` +
      `${bd.totalSaved > 0 ? ` · 相比全未命中已省 ≈¥${bd.totalSaved.toFixed(5)}` : ''}`,
    `缓存命中率${hasSub ? '（含子代理总口径）' : ''}  ${pct(bd.rate)}${bd.batchCost > 0 ? ` · Batch 半价任务 ≈¥${bd.batchCost.toFixed(5)}` : ''}`,
    ...(hasSub
      ? [`主代理命中率  ${pct(bd.mainRate)} · 子代理 ${Number(bd.subCalls || 0)} 次${bd.subRate != null ? '（子代理命中率 ' + pct(bd.subRate) + '）' : ''}`]
      : []),
    ...bd.byModel.slice(0, 8).map((/** @type {any} */ m) => `  ${m.model}：${m.turns} 轮（${m.batchTurns ? m.batchTurns + ' 批' : ''}）· ↑${m.prompt} ↓${m.completion} · ≈¥${m.cost.toFixed(5)}${m.saved > 0 ? ` · 省 ¥${m.saved.toFixed(5)}` : ''}`),
  ];
}

export function formatCacheSummary(/** @type {any} */ sum) {
  const fmt = (/** @type {any} */ n) => (n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(n));
  const pct = (/** @type {any} */ r) => (r != null ? (r * 100).toFixed(0) + '%' : '暂无缓存数据');
  // v0.16.0 U-CACHE：有子代理数据时分口径展示；无子代理时三行文案与旧实现逐字一致。
  const hasSub = Number(sum.subCalls || 0) > 0 || sum.subRate != null;
  const lines = [
    `轮次  ${sum.turns} · ↑${fmt(sum.prompt)} ↓${fmt(sum.completion)} tokens`,
    `缓存命中率  ${pct(sum.rate)}`,
    ...(hasSub
      ? [`分口径  主代理命中率 ${pct(sum.mainRate)} · 含子代理总命中率 ${pct(sum.rate)}（子代理 ${Number(sum.subCalls || 0)} 次${sum.subRate != null ? ' · 子代理命中率 ' + pct(sum.subRate) : ''}）`]
      : []),
    `实际费用  ≈¥${sum.cost.toFixed(5)} · 相比全未命中节省 ≈¥${sum.saved.toFixed(5)}`,
  ];
  return lines;
}

// 分账统计（评估 /cost 升级）：按模型分账、今日费用、batch 半价任务、节省归因
/**
 * 记录一次**辅助模型调用**（路由分类器 / 自动标题 / 记忆提炼）的用量（v0.4.7 T17）。
 * 这些调用各自独立 `provider.chat`，不在 agent 回合的 usage 里，因此单独入账不会重复计费。
 * 此前它们从不入账：「自动路由省钱」在本框架自己的账本里无法验证，日费用护栏也少计这部分消费。
 * @param {any} modelName @param {any} usage @param {string} [reason]
 * @param {{requestStartAt?: number}|null} [perf] 峰谷价锚点（请求发起时刻）；缺省时退回落账时刻
 */
/** 组装一条辅助调用记录；返回 null 表示"没有可记的 token"（不算错误）。
 * @param {any} modelName @param {any} usage @param {string} reason @param {any} perf */
function buildAuxEntry(/** @type {any} */ modelName, /** @type {any} */ usage, /** @type {string} */ reason, /** @type {any} */ perf) {
  const prompt = usage.prompt_tokens || 0;
  const completion = usage.completion_tokens || 0;
  if (!prompt && !completion) return null;
  const split = cacheSplit(usage);
  // 审计 BUG-048（实测复现）：辅助调用（路由分类/标题/记忆抽取）此前**漏传 priceAt**，
  // 于是 estimateCost 的第 5 参走默认 `new Date()` —— 按**落账时刻**选峰谷价，
  // 与 recordUsage 的「按请求发起时刻」两套口径（实测同一笔调用 0.48 元 vs 0.24 元，
  // 在 09:00/12:00/14:00/18:00 边界上正好差一倍）。这里与 recordUsage 对齐。
  const startAt = Number(perf?.requestStartAt) || 0;
  const priceAt = startAt > 0 ? new Date(startAt) : undefined;
  const cost = split
    ? estimateCost(modelName, prompt, completion, split, priceAt)
    : estimateCost(modelName, prompt, completion, null, priceAt);
  return {
    model: modelName,
    prompt,
    completion,
    hit: split?.hit ?? null,
    miss: split?.miss ?? null,
    cost,
    saved: null,
    aux: true,
    auxReason: reason,
  };
}

export function recordAuxUsage(/** @type {any} */ modelName, /** @type {any} */ usage, /** @type {string} */ reason = 'aux', /** @type {{requestStartAt?: number}|null} */ perf = null) {
  if (!usage) return { ok: true, error: null, phase: null };
  try {
    const entry = buildAuxEntry(modelName, usage, reason, perf);
    if (!entry) return { ok: true, error: null, phase: null };
    return recordCacheStats(entry);
  } catch (err) {
    // 辅助调用的计费同样不能静默丢（自动路由/标题/记忆提炼的费用也是钱）。
    // 注意不在这里写 lastWriteError：本 try 也覆盖计价计算，真正的**写**失败已由
    // recordCacheStats 自己记录，在此覆盖会把「计算失败」误报成「写入失败」。
    const msg = String(/** @type {any} */ (err)?.message ?? err);
    return { ok: false, error: msg, phase: null };
  }
}

/**
 * 异步记录一次辅助模型调用（v0.7.0 §1.4）——**WebUI 的自动标题 / 记忆提炼 / 路由分类**用它。
 * 这些调用都在请求路径上（常在回合收尾 await），同步锁争用会冻结其它会话。
 * @param {any} modelName @param {any} usage @param {string} [reason]
 * @param {{requestStartAt?: number}|null} [perf]
 * @returns {Promise<{ok: boolean, error: string|null, phase: 'append'|'rotate'|null}>}
 */
export async function recordAuxUsageAsync(/** @type {any} */ modelName, /** @type {any} */ usage, /** @type {string} */ reason = 'aux', /** @type {{requestStartAt?: number}|null} */ perf = null) {
  if (!usage) return { ok: true, error: null, phase: null };
  try {
    const entry = buildAuxEntry(modelName, usage, reason, perf);
    if (!entry) return { ok: true, error: null, phase: null };
    return await recordCacheStatsAsync(entry);
  } catch (err) {
    const msg = String(/** @type {any} */ (err)?.message ?? err);
    return { ok: false, error: msg, phase: null };
  }
}

/**
 * v0.5.0 A4.5：某垂域 Pack 的「今日」费用（北京自然日）。
 * 来源是 ctx.llm 写的归因标记记录（packCost 字段）——标记记录本身 cost=null 不计入总额，
 * 因此这里不会与回合级总账重复。
 * @param {any} pack
 */
export function packDailyCost(pack) {
  const want = String(pack || '');
  if (!want) return 0;
  const start = beijingDayStart().getTime();
  let sum = 0;
  for (const e of listCacheStats(100000)) {
    if (e.pack !== want) continue;
    if (!(e.at >= start)) continue;
    sum += Number(e.packCost) || 0;
  }
  return sum;
}

// 省钱 B3：新增 reasoning 维度、byTool 逐工具累加、byDay 近 14 天按日折线数据
export function costBreakdown() {
  const entries = listCacheStats(100000);
  const byModel = new Map();
  const byTool = /** @type {Map<string, {calls: number, ms: number}>} */ (new Map());
  const byDay = /** @type {Map<string, number>} */ (new Map()); // 'MM-DD' → cost（近 14 个北京日，含 0 值日）
  // v0.5.0 A4：垂域 Pack 分账（来自 ctx.llm 的标记记录；cost 为 null 不入总额，取 packCost 展示）
  const byPack = /** @type {Map<string, {prompt: number, completion: number, cost: number, calls: number}>} */ (new Map());
  const start = beijingDayStart().getTime();
  // v0.6.31（核验报告 H-1）：byDay **预计算 14 个北京日界再分桶**（此前每条记录一次
  // beijingParts → 2 万条 = 2 万次 ICU 格式化，单请求阻塞 0.85~8.16 秒）。
  // 日界本身用 beijingDayStart 算（与旧实现「start - i*86400000 → beijingParts」同一个自然日，
  // 跨夏令时也一致）；分桶只用数值比较，与记录条数线性相关。
  const DAYS = 14;
  /** @type {number[]} */
  const dayBounds = [];
  for (let i = DAYS - 1; i >= 0; i--) dayBounds.push(beijingDayStart(new Date(start - i * 86400000)).getTime());
  // 明日 0 点（+36h 跨过夏令时 23/25 小时日）：未来日记录在旧实现里 key 也不在输出窗口，直接排除。
  const tomorrowStart = beijingDayStart(new Date(start + 36 * 3600000)).getTime();
  const dayKeys = dayBounds.map((t) => {
    const p = beijingParts(new Date(t));
    return `${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
  });
  let totalCost = 0;
  let totalSaved = 0;
  let today = 0;
  let batchCost = 0;
  let hit = 0;
  let miss = 0;
  // v0.16.0 U-CACHE：分口径聚合（总 hit/miss/rate 保持不变；main* 排除子代理分量，sub* 单列）
  let mainHit = 0;
  let mainMiss = 0;
  let mainPrompt = 0;
  let mainCompletion = 0;
  let subHit = 0;
  let subMiss = 0;
  let subPrompt = 0;
  let subCompletion = 0;
  let subCalls = 0;
  let reasoning = 0;
  // v0.13.0（H-03）：明显可见的「未完整计价」信号（只加计数，**不改**金额算法口径）。
  // 旧记录无 costBreakdown → 不计入（不能把旧账当不完整）。
  let incompleteCostCount = 0;
  let todayIncompleteCostCount = 0;
  for (const e of entries) {
    totalCost += e.cost || 0;
    totalSaved += e.saved || 0;
    hit += e.hit || 0;
    miss += e.miss || 0;
    const a = attributionOf(e);
    mainHit += a.mainHit;
    mainMiss += a.mainMiss;
    mainPrompt += a.mainPrompt;
    mainCompletion += a.mainCompletion;
    subHit += a.subHit;
    subMiss += a.subMiss;
    subPrompt += a.subPrompt;
    subCompletion += a.subCompletion;
    subCalls += a.subCalls;
    reasoning += e.reasoning || 0;
    if (e.batch) batchCost += e.cost || 0;
    if (e.at >= start) today += e.cost || 0;
    if (e.costBreakdown && e.costBreakdown.complete === false) {
      incompleteCostCount += 1;
      if (e.at >= start) todayIncompleteCostCount += 1;
    }
    if (e.pack) {
      const pk = byPack.get(e.pack) || { prompt: 0, completion: 0, cost: 0, calls: 0 };
      pk.prompt += e.prompt || 0;
      pk.completion += e.completion || 0;
      pk.cost += Number(e.packCost) || 0;
      pk.calls += 1;
      byPack.set(e.pack, pk);
    }
    const m = byModel.get(e.model) || { prompt: 0, completion: 0, cost: 0, saved: 0, turns: 0, batchTurns: 0, reasoning: 0 };
    m.prompt += e.prompt || 0;
    m.completion += e.completion || 0;
    m.cost += e.cost || 0;
    m.saved += e.saved || 0;
    m.turns += 1;
    m.reasoning += e.reasoning || 0;
    if (e.batch) m.batchTurns += 1;
    byModel.set(e.model, m);
    if (Array.isArray(e.byTool)) {
      for (const t of e.byTool) {
        const tt = byTool.get(t.tool) || { calls: 0, ms: 0 };
        tt.calls += t.calls || 0;
        tt.ms += t.ms || 0;
        byTool.set(t.tool, tt);
      }
    }
    if (e.at && e.at >= dayBounds[0] && e.at < tomorrowStart) {
      let idx = DAYS - 1;
      while (idx > 0 && e.at < dayBounds[idx]) idx -= 1;
      const key = dayKeys[idx];
      byDay.set(key, (byDay.get(key) || 0) + (e.cost || 0));
    }
  }
  // 折线 x 轴连续（含无记录的 0 值日）：key 与旧实现逐条一致
  const days = dayKeys.map((day) => ({ day, cost: byDay.get(day) || 0 }));
  return {
    totalCost,
    totalSaved,
    today,
    batchCost,
    hit,
    miss,
    rate: hit + miss > 0 ? hit / (hit + miss) : null,
    // v0.16.0 U-CACHE：主代理 / 子代理分口径（rate 仍是含子代理总口径；旧记录 mainRate===rate、subRate===null）
    mainHit,
    mainMiss,
    mainPrompt,
    mainCompletion,
    mainRate: mainHit + mainMiss > 0 ? mainHit / (mainHit + mainMiss) : null,
    subHit,
    subMiss,
    subPrompt,
    subCompletion,
    subCalls,
    subRate: subHit + subMiss > 0 ? subHit / (subHit + subMiss) : null,
    reasoning,
    // v0.13.0（H-03）：成本明细含「有用量但未完整计价」的记录数（金额仍只累计已记录费用）
    incompleteCostCount,
    todayIncompleteCostCount,
    byModel: [...byModel.entries()].map(([model, m]) => ({ model, ...m })).sort((a, b) => b.cost - a.cost),
    byTool: [...byTool.entries()].map(([tool, t]) => ({ tool, ...t })).sort((a, b) => b.ms - a.ms),
    byDay: days,
    // v0.5.0 A4：垂域 Pack 分账（ctx.llm 归因；cost 为 null 的标记记录不计入 totalCost，故不重复计费）
    byPack: [...byPack.entries()].map(([pack, v]) => ({ pack, ...v })).sort((a, b) => b.cost - a.cost),
  };
}

// 月度费用报告（/cost 导出）：按北京时间月份聚合，month 形如 'YYYY-MM'，缺省返回全部月份
// 省钱 B3：月度聚合增加 reasoning 与 byTool 维度
export function costMonthlyReport(/** @type {any} */ month) {
  const entries = listCacheStats(100000);
  const want = String(month || '').trim();
  const months = new Map();
  for (const e of entries) {
    const p = beijingParts(new Date(e.at));
    const key = `${p.year}-${String(p.month).padStart(2, '0')}`;
    if (want && key !== want) continue;
    let m = months.get(key);
    if (!m) {
      m = { month: key, cost: 0, saved: 0, prompt: 0, completion: 0, hit: 0, miss: 0, batchCost: 0, reasoning: 0, days: new Map(), models: new Map(), tools: new Map(), mainHit: 0, mainMiss: 0, mainPrompt: 0, mainCompletion: 0, subHit: 0, subMiss: 0, subPrompt: 0, subCompletion: 0, subCalls: 0 };
      months.set(key, m);
    }
    m.cost += e.cost || 0;
    m.saved += e.saved || 0;
    m.prompt += e.prompt || 0;
    m.completion += e.completion || 0;
    m.hit += e.hit || 0;
    m.miss += e.miss || 0;
    // v0.16.0 U-CACHE：月度报告同样分主代理 / 子代理口径
    const a = attributionOf(e);
    m.mainHit += a.mainHit;
    m.mainMiss += a.mainMiss;
    m.mainPrompt += a.mainPrompt;
    m.mainCompletion += a.mainCompletion;
    m.subHit += a.subHit;
    m.subMiss += a.subMiss;
    m.subPrompt += a.subPrompt;
    m.subCompletion += a.subCompletion;
    m.subCalls += a.subCalls;
    m.reasoning += e.reasoning || 0;
    if (e.batch) m.batchCost += e.cost || 0;
    const day = String(p.day).padStart(2, '0');
    m.days.set(day, (m.days.get(day) || 0) + (e.cost || 0));
    const mm = m.models.get(e.model) || { prompt: 0, completion: 0, cost: 0, turns: 0 };
    mm.prompt += e.prompt || 0;
    mm.completion += e.completion || 0;
    mm.cost += e.cost || 0;
    mm.turns += 1;
    m.models.set(e.model, mm);
    if (Array.isArray(e.byTool)) {
      for (const t of e.byTool) {
        const tt = m.tools.get(t.tool) || { calls: 0, ms: 0 };
        tt.calls += t.calls || 0;
        tt.ms += t.ms || 0;
        m.tools.set(t.tool, tt);
      }
    }
  }
  return [...months.values()]
    .sort((a, b) => a.month.localeCompare(b.month))
    .map((m) => ({
      month: m.month,
      cost: m.cost,
      saved: m.saved,
      prompt: m.prompt,
      completion: m.completion,
      hit: m.hit,
      miss: m.miss,
      rate: m.hit + m.miss > 0 ? m.hit / (m.hit + m.miss) : null,
      // v0.16.0 U-CACHE：主代理 / 子代理分口径（旧数据 mainRate===rate、subRate===null）
      mainHit: m.mainHit,
      mainMiss: m.mainMiss,
      mainPrompt: m.mainPrompt,
      mainCompletion: m.mainCompletion,
      mainRate: m.mainHit + m.mainMiss > 0 ? m.mainHit / (m.mainHit + m.mainMiss) : null,
      subHit: m.subHit,
      subMiss: m.subMiss,
      subPrompt: m.subPrompt,
      subCompletion: m.subCompletion,
      subCalls: m.subCalls,
      subRate: m.subHit + m.subMiss > 0 ? m.subHit / (m.subHit + m.subMiss) : null,
      batchCost: m.batchCost,
      reasoning: m.reasoning,
      days: [...m.days.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([day, cost]) => ({ day, cost })),
      models: [...m.models.entries()].map(([model, x]) => ({ model, ...x })).sort((a, b) => b.cost - a.cost),
      tools: [...m.tools.entries()].map(([tool, t]) => ({ tool, ...t })).sort((a, b) => b.ms - a.ms),
    }));
}
