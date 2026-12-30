// v0.13.0（H-03）应用全家桶成本 Breakdown 套件。
//
// 审计 H-03：estimateCost 只算 token；server_tool_use 搜索/抓取次数、Files 按页、ASR 时长、TTS
// 计费字符都没计；Web 缺 usage 曾零落账（v0.12.6 已 usageUnknown 统一，本轮补**非 token 成本**）。
// 这里钉死：
//   · TOOL_PRICES 元数据（官方文档日 2026-12-16 / 未核实、来源、单位）+ 定价（服务端搜索/抓取
//     2026-11-18 起仅 token → 0；OCR 1.5/千页；TTS 0.3/千计费字符；ASR 0.78/小时按秒）；
//   · breakdown 字段/金额/complete/total（未知 → null，**不是 0**）；
//   · usage.server_tool_use 次数 + 事件侧兜底 + 缺 tool 价 → complete:false；
//   · ASR duration_ms / TTS billedChars 传导（deepseek-app → CLI 账本）；
//   · filePages 未知（富解析文件上传，API 不给页数）→ complete:false；
//   · Web / CLI 同一 breakdown；缓存命中口径不回归；cache-stats 读取兼容 + 未完整计价计数。
// 全部零真实网络/零真实费用（假 fetch + 临时 MINGDAO_HOME）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const load = (/** @type {string} */ rel) => import(pathToFileURL(path.join(srcDir, rel)).href);
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-app-cost-'));
fs.mkdirSync(path.join(home, 'sessions'), { recursive: true });
process.env.MINGDAO_HOME = home;
process.env.MINGDAO_APP_BASEURL = 'https://example.invalid/approot';
process.env.DEEPSEEK_API_KEY = 'sk-cost-test-' + 'x'.repeat(24);
delete process.env.MINGDAO_API_KEY;
delete process.env.MINGDAO_APP_STREAM_BUFFER_BYTES;

const P = await load('pricing.js');
const A = await load('app-protocol.js');
const D = await load('deepseek-app.js');
const C = await load('cachestats.js');
const S = await load('session.js');
const { runAppModeChat } = await load('web/app-mode-run.js');
const { handleApp } = await load('commands/app.js');

let passed = 0;
/** @param {string} name */
const ok = (name) => {
  passed += 1;
  console.log(`  ✓ 成本明细[${name}]`);
};
const eq = (/** @type {any} */ a, /** @type {any} */ b, /** @type {string} */ msg) => assert.deepEqual(a, b, msg);
const approx = (/** @type {number} */ a, /** @type {number} */ b, /** @type {string} */ msg) => {
  assert.ok(Math.abs(a - b) < 1e-9, `${msg}（${a} ≠ ${b}）`);
};
// v0.14.1（时段 flaky 修复）：CLI handleApp 以 Date.now() 作 requestStartAt（峰谷计价锚点），而本套件按
// OFFPEAK（周六空闲）算 token 期望；北京时间工作日 09:00–12:00 / 14:00–18:00 是高峰（2× 价），
// 于是同样的代码白天跑就红、夜里跑就绿（v0.13.0 起的潜在时段依赖，CI 在高峰时段也会撞上）。
// 需要断言 token 期望的 CLI 段把时钟临时钉到 T（OFFPEAK），跑完恢复——消除时段 flaky，不改产品口径。
/** @param {number} ts @param {() => Promise<any>} fn */
const withFrozenNow = async (ts, fn) => {
  const realNow = Date.now;
  Date.now = () => ts;
  try {
    return await fn();
  } finally {
    Date.now = realNow;
  }
};

// 2026-07-04 是周六 → 北京时间全天空闲时段（峰谷口径确定）；requestStartAt 与 breakdown date 同锚点。
const OFFPEAK = new Date('2026-07-04T04:00:00Z');
const T = OFFPEAK.getTime();
const MODEL = 'deepseek-flash';
const cacheFile = path.join(home, 'cache-stats.jsonl');
/** @returns {any[]} */
const readStats = () => {
  try {
    return fs.readFileSync(cacheFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return [];
  }
};
/** @returns {any} */
const lastStats = () => {
  const all = readStats();
  return all[all.length - 1];
};
/** 清空账本，让计数类断言确定。 */
const resetStats = () => {
  try {
    fs.rmSync(cacheFile, { force: true });
  } catch {}
};
const PC_OK = { baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-test', envHint: 'DEEPSEEK_API_KEY' };
const CFG = { provider: 'deepseek', model: 'deepseek-flash' };

const USAGE = {
  input_tokens: 1000,
  cache_read_input_tokens: 200,
  output_tokens: 100,
  server_tool_use: { web_search_requests: 2, tool_search: 2, web_fetch_requests: 1, tool_fetch: 1 },
};
const TOKEN_COST = P.estimateCost(MODEL, 1200, 100, { hit: 200, miss: 1000 }, OFFPEAK);

// ===========================================================================
// ① 单价表：元数据 + 取值 + 未核实标注
// ===========================================================================
{
  eq(P.TOOL_PRICES.asOf, '2026-12-16', '单价快照日 = 官方文档日 2026-12-16');
  eq(P.TOOL_PRICES.verified, false, '单价必须标未核实');
  eq(P.TOOL_PRICES.currency, 'CNY');
  assert.match(String(P.TOOL_PRICES.source), /api-docs\.deepseek\.com/, '单价表必须带官方来源链接');
  eq([P.TOOL_PRICES.webSearchPer1k, P.TOOL_PRICES.webFetchPer1k], [0, 0], '服务端搜索/抓取 2026-11-18 起仅 token 计费 → 每千次 0');
  eq(P.TOOL_PRICES.filePagePer1k, 1.5, '文件解析/OCR = ¥1.5/千页');
  approx(P.TOOL_PRICES.asrPerSecond, 0.78 / 3600, 'ASR = ¥0.78/小时，按秒');
  approx(P.TOOL_PRICES.ttsPer1kBilledChar, 0.3, 'TTS = ¥3/万计费字符 = ¥0.3/千计费字符');
  ok('① TOOL_PRICES：asOf 2026-12-16 / verified:false / 来源链接 / 搜索0·抓取0·OCR1.5·TTS0.3·ASR0.78每小时');
}

// ===========================================================================
// ② 完整 usage + server_tool_use 计数：金额与 breakdown 正确
// ===========================================================================
{
  const b = P.buildAppCostBreakdown({ model: MODEL, usage: USAGE, date: OFFPEAK, filePages: 0 });
  eq([b.webSearchRequests, b.webFetchRequests, b.filePages, b.asrSeconds, b.ttsBilledChars], [2, 1, 0, 0, 0], '工具次数/页/秒/字符取自 usage.server_tool_use + 显式输入');
  eq([b.complete, b.missing, b.usageUnknown], [true, [], false], '完整有价：complete=true、missing=[]、usageUnknown=false');
  eq([b.amounts.webSearch, b.amounts.webFetch, b.amounts.filePages, b.amounts.asr, b.amounts.tts], [0, 0, 0, 0, 0], '零次用量 = 已知 0 元');
  approx(b.amounts.tokens, TOKEN_COST, 'token 金额 = estimateCost(缓存命中口径)');
  approx(b.total, TOKEN_COST, 'total = 全部有价项之和（token + 工具）');
  eq([b.currency, b.pricedAt, b.pricesVerified], ['CNY', '2026-12-16', false], 'breakdown 自带币种/价表日期/未核实标记');
  assert.match(String(b.source), /api-docs\.deepseek\.com/);
  eq(Object.keys(b.amounts).sort(), ['asr', 'filePages', 'tokens', 'tts', 'webFetch', 'webSearch'], 'amounts 六项与 U3-5 六行一致');
  ok('② 完整 usage + tool 计数（2 搜 1 抓）：breakdown 字段/金额/total=token（搜索抓取按次 0）/日期/来源');
}

// ===========================================================================
// ③ 缓存命中口径不回归（recordUsage → cache-stats 的 hit/miss/prompt/cost）
// ===========================================================================
{
  resetStats();
  const rec = A.appUsageRecord(USAGE, T, { model: MODEL, date: OFFPEAK, filePages: 0 });
  assert.ok(rec.perf.costBreakdown, 'appUsageRecord 带 extra → perf.costBreakdown');
  eq(rec.usage, { prompt_tokens: 1200, completion_tokens: 100, prompt_cache_hit_tokens: 200, prompt_cache_miss_tokens: 1000 }, 'usage 归一不变（prompt=input+读+写；hit=读）');
  C.recordUsage(MODEL, rec.usage, rec.perf);
  const e = lastStats();
  eq([e.prompt, e.completion, e.hit, e.miss, e.usageUnknown], [1200, 100, 200, 1000, undefined], '缓存命中口径：prompt=1200 / hit=200 / miss=1000（不回归）');
  approx(e.cost, TOKEN_COST, 'entry.cost 仍是既有 token 价（缓存命中折扣）');
  assert.ok(e.cost < P.estimateCost(MODEL, 1200, 100, null, OFFPEAK), '命中价格必须低于全未命中（折扣生效）');
  eq(e.costBreakdown, rec.perf.costBreakdown, 'entry.costBreakdown 与 perf 一致（透传不丢）');
  eq(e.costComplete, true, 'entry.costComplete=true（完整有价）');
  approx(e.costBreakdown.amounts.tokens, e.cost, 'breakdown token 金额与 entry.cost 同口径');
  ok('③ 缓存命中口径不回归（prompt=1200/hit=200/miss=1000/cost=缓存折扣），breakdown 透传进账本且 token 金额一致');
}

// ===========================================================================
// ④ 缺 usage → usageUnknown，cost null，**不是 0**；breakdown 也标未知
// ===========================================================================
{
  for (const u of [undefined, null, {}]) {
    resetStats();
    const rec = A.appUsageRecord(u, T, { model: MODEL, date: OFFPEAK, serverToolUse: { searchRequests: 0, fetchRequests: 0 }, filePages: 0 });
    eq([rec.usageUnknown, rec.perf.usageUnknown], [true, true], `缺 usage(${JSON.stringify(u)}) → usageUnknown:true`);
    eq([rec.costBreakdown.complete, rec.costBreakdown.total, rec.costBreakdown.usageUnknown], [false, null, true], '缺 usage → complete:false / total:null / usageUnknown:true');
    eq(rec.costBreakdown.amounts.tokens, null, '缺 usage → token 金额 null（未知，不是 0）');
    eq(rec.costBreakdown.tokens.input, null, '缺 usage → token 用量 null（不是假造 0）');
    C.recordUsage(MODEL, rec.usage, rec.perf);
    const e = lastStats();
    eq([e.cost, e.usageUnknown], [null, true], '账本：cost=null + usageUnknown=true');
    assert.notEqual(e.cost, 0, '缺 usage 绝不能记成 0 元');
    eq([e.costBreakdown.complete, e.costBreakdown.total], [false, null], '账本 breakdown：complete:false / total:null');
    eq(e.costComplete, undefined, '未完整计价不写 costComplete:true');
  }
  ok('④ 缺 usage（undefined/null/{}）：usageUnknown:true / entry.cost=null（不是 0）/ breakdown.total=null');
}

// ===========================================================================
// ⑤ 有 token 但缺 tool 单价 → complete:false、amounts 该项 null、total:null（假完整禁止）
// ===========================================================================
{
  resetStats();
  const prices = { ...P.TOOL_PRICES, webSearchPer1k: null };
  const rec = A.appUsageRecord(USAGE, T, { model: MODEL, date: OFFPEAK, filePages: 0, prices });
  const b = rec.costBreakdown;
  eq([b.complete, b.total], [false, null], '缺搜索单价 → complete:false / total:null');
  eq([b.webSearchRequests, b.amounts.webSearch], [2, null], '搜索次数已知 2，但金额 null（不是 0）');
  eq(b.missing, ['webSearch'], 'missing 精确指出 webSearch');
  approx(b.amounts.tokens, TOKEN_COST, 'token 部分仍可计价（金额不丢）');
  C.recordUsage(MODEL, rec.usage, rec.perf);
  const e = lastStats();
  approx(e.cost, TOKEN_COST, '既有 app 对话 entry.cost 口径不变：仍是 token 价（不被改成 0/null）');
  eq([e.costBreakdown.complete, e.costBreakdown.total, e.costComplete], [false, null, undefined], '账本：breakdown 标未完整，costComplete 不写 true');
  eq([...new Set([e.costBreakdown.missing.includes('webSearch')])], [true], '账本 breakdown.missing 可见');
  ok('⑤ 有 token 但缺 tool 价：complete:false / total:null / webSearch 金额 null / missing 指出该项；entry.cost 仍为 token 价（口径不变）');
}

// ===========================================================================
// ⑥ 用量未知 vs 已知 0：server_tool_use 缺席语义（官方：仅 >0 时出现）
// ===========================================================================
{
  const b = P.buildAppCostBreakdown({ model: MODEL, date: OFFPEAK });
  eq([b.webSearchRequests, b.webFetchRequests], [null, null], 'usage 缺失且无事件计数 → 次数未知（null，不是 0）');
  assert.ok(b.missing.includes('webSearch') && b.missing.includes('webFetch'));
  eq(b.usageUnknown, true, '缺量 → usageUnknown:true');

  const b0 = P.buildAppCostBreakdown({ model: MODEL, date: OFFPEAK, serverToolUse: { searchRequests: 0, fetchRequests: 0 }, filePages: 0 });
  eq([b0.webSearchRequests, b0.webFetchRequests], [0, 0], '事件侧明确 0 次 → 已知 0');

  // 完整 usage 但没带 server_tool_use 对象 = 官方语义「没有工具调用」（0 次），不是未知。
  const b1 = P.buildAppCostBreakdown({ model: MODEL, usage: { input_tokens: 10, output_tokens: 1 }, date: OFFPEAK, filePages: 0 });
  eq([b1.webSearchRequests, b1.webFetchRequests, b1.complete], [0, 0, true], 'usage 完整但 server_tool_use 缺席 → 0 次（官方省略语义）且仍完整');
  ok('⑥ 次数未知(null) 与已知 0 严格区分；完整 usage 缺席 server_tool_use = 0 次（官方省略语义）');
}

// ===========================================================================
// ⑦ 事件侧计数兜底（rawBlocks / blocks / searches+fetches）与协议优先级
// ===========================================================================
{
  const rawResult = {
    rawBlocks: [
      { type: 'server_tool_use', name: 'deepseek_web_search', input: { action: 'search', queries: ['q'] }, kind: 'deep_search' },
      { type: 'web_search_tool_result', tool_use_id: 's1', content: [] },
      { type: 'server_tool_use', name: 'deepseek_web_search', input: { action: 'open_page', url: 'u' }, kind: 'deep_search' },
      { type: 'server_tool_use', name: 'deepseek_web_search', input: { action: 'find_in_page', url: 'u' }, kind: 'deep_search' },
      { type: 'server_tool_use', name: 'deepseek_read_url', input: { action: 'read_link', url: 'u' }, kind: 'read_link' },
      { type: 'text', text: '答' },
    ],
  };
  eq(A.appServerToolUseCounts(rawResult), { searchRequests: 1, fetchRequests: 3 }, 'rawBlocks：search=1；open_page/find_in_page/read_link 各算 1 次抓取');
  eq(A.appServerToolUseCounts({ blocks: [{ type: 'tool_use', action: 'search' }, { type: 'tool_use', action: 'open_page' }] }), { searchRequests: 1, fetchRequests: 1 }, 'blocks 兜底');
  eq(A.appServerToolUseCounts({ searches: [{}, {}], fetches: [{}] }), { searchRequests: 2, fetchRequests: 1 }, 'searches/fetches 兜底');
  eq(A.appServerToolUseCounts(null), { searchRequests: 0, fetchRequests: 0 }, '空结果 → 0');

  // 协议 usage.server_tool_use 优先于事件侧计数（权威：含失败尝试）。
  const b = P.buildAppCostBreakdown({
    model: MODEL,
    usage: { input_tokens: 10, output_tokens: 1, server_tool_use: { web_search_requests: 4, web_fetch_requests: 0 } },
    serverToolUse: A.appServerToolUseCounts(rawResult),
    date: OFFPEAK,
    filePages: 0,
  });
  eq([b.webSearchRequests, b.webFetchRequests], [4, 0], 'usage.server_tool_use 是权威计数（4/0），覆盖事件侧 1/3');
  ok('⑦ 事件侧计数兜底（rawBlocks 搜索/抓取、blocks、searches/fetches）+ usage.server_tool_use 优先级');
}

// ===========================================================================
// ⑧ 文件按页：未知页数 → complete:false；已知页数 → 1.5 元/千页
// ===========================================================================
{
  const bNull = P.buildAppCostBreakdown({ model: MODEL, usage: USAGE, date: OFFPEAK, filePages: null });
  eq([bNull.complete, bNull.total, bNull.filePages, bNull.amounts.filePages], [false, null, null, null], '富解析文件页数拿不到（null）→ complete:false / total:null');
  assert.ok(bNull.missing.includes('filePages'), 'missing 含 filePages');
  eq(bNull.usageUnknown, true, '页数未知 → breakdown.usageUnknown:true（用量侧未知）');

  const bKnown = P.buildAppCostBreakdown({ model: MODEL, usage: USAGE, date: OFFPEAK, filePages: 2000 });
  eq([bKnown.complete, bKnown.filePages], [true, 2000], '已知 2000 页 → 完整');
  approx(bKnown.amounts.filePages, 3, '2000 页 × ¥1.5/千页 = ¥3');
  approx(bKnown.total, TOKEN_COST + 3, 'total = token + 3 元页费');

  // CLI 带富解析文件（PDF）：页数拿不到 → entry.costBreakdown.complete=false，token 价照旧。
  resetStats();
  const r = await withFrozenNow(T, () => handleApp('app', ['读这个 PDF', '--file', 'doc.pdf'], {
    cfg: CFG,
    resolveProviderConfig: () => PC_OK,
    readFile: () => new Uint8Array([1, 2, 3]),
    uploadAppFile: async () => ({ ok: true, fileId: 'file-rich' }),
    deleteAppFile: async () => ({ ok: true }),
    checkCostGuard: () => null,
    streamAppChat: async () => ({ ok: true, text: '摘要', thinking: '', title: '', searches: [], citations: [], fetches: [], usage: USAGE, stopReason: 'end_turn' }),
    out: { write() {}, print() {} },
  }));
  eq(r, true, '带富解析文件的 app 调用应成功');
  let e = lastStats();
  eq([e.costBreakdown.filePages, e.costBreakdown.complete, e.costBreakdown.missing.includes('filePages')], [null, false, true], 'CLI 富解析文件：filePages=null → complete:false');
  approx(e.cost, TOKEN_COST, '富解析文件时 entry.cost 仍是 token 价（既有口径不变）');
  eq(e.costComplete, undefined, '未完整计价不写 costComplete:true');

  // 只带 user_data（md/txt）→ 不按页计费 → filePages=0 已知。
  resetStats();
  await withFrozenNow(T, () => handleApp('app', ['读这个 md', '--file', 'notes.md'], {
    cfg: CFG,
    resolveProviderConfig: () => PC_OK,
    readFile: () => new Uint8Array([1, 2, 3]),
    uploadAppFile: async () => ({ ok: true, fileId: 'file-text' }),
    deleteAppFile: async () => ({ ok: true }),
    checkCostGuard: () => null,
    streamAppChat: async () => ({ ok: true, text: '摘要', thinking: '', title: '', searches: [], citations: [], fetches: [], usage: USAGE, stopReason: 'end_turn' }),
    out: { write() {}, print() {} },
  }));
  e = lastStats();
  eq([e.costBreakdown.filePages, e.costBreakdown.complete, e.costComplete], [0, true, true], 'user_data 文件不按页计费 → filePages=0、complete:true');
  ok('⑧ 文件按页：富解析页数未知 → filePages:null/complete:false；user_data → 0；已知 2000 页 = ¥3');
}

// ===========================================================================
// ⑨ ASR：duration_ms 传导（deepseek-app 返回 + CLI 账本 asrSeconds=ceil(ms/1000)）
// ===========================================================================
{
  const fakeFetch = async () => new Response(JSON.stringify({ text: '转写', duration_ms: 2345, request_id: 'r1' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  const a = await D.transcribeAudio({ baseUrl: 'https://example.invalid', apiKey: 'k', audio: new Uint8Array([1, 2]), filename: 'a.wav', mime: 'audio/wav', fetchImpl: /** @type {any} */ (fakeFetch) });
  eq([a.ok, a.text, a.durationMs, a.duration_ms], [true, '转写', 2345, 2345], 'transcribeAudio 必须保留官方 duration_ms');
  const a2 = await D.transcribeAudio({ baseUrl: 'https://example.invalid', apiKey: 'k', audio: new Uint8Array([1]), fetchImpl: /** @type {any} */ (async () => new Response(JSON.stringify({ text: 'x' }), { status: 200 })) });
  eq(a2.durationMs, null, '没有 duration_ms → null（未知，不编造）');

  // 合法 16-bit PCM WAV（1 秒）
  const sampleRate = 24000;
  const dataSize = sampleRate * 2;
  const wav = Buffer.alloc(44 + dataSize);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + dataSize, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(sampleRate, 24); wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(dataSize, 40);

  const runAsr = async (/** @type {any} */ transcribeImpl) => {
    resetStats();
    const ret = await handleApp('app', ['--asr', 'talk.wav'], {
      cfg: CFG,
      resolveProviderConfig: () => PC_OK,
      readFile: () => wav,
      transcribeAudio: transcribeImpl,
      checkCostGuard: () => null,
      out: { write() {}, print() {} },
    });
    assert.equal(ret, true);
    return lastStats();
  };

  const e = await runAsr(async () => ({ ok: true, text: '转写', durationMs: 2345 }));
  eq([e.costBreakdown.asrSeconds, e.costBreakdown.tokens.applicable, e.costBreakdown.complete], [3, false, true], 'ASR 2345ms → asrSeconds=3（不足 1 秒进 1）、tokens 不适用、complete:true');
  eq([e.usageUnknown, e.prompt, e.completion], [undefined, 0, 0], 'ASR 是完整可计价记录：不标 usageUnknown、无 token');
  approx(e.cost, 3 * (0.78 / 3600), 'entry.cost = 3 秒 × ¥0.78/小时（ASR 整笔成本）');
  approx(e.costBreakdown.total, 3 * (0.78 / 3600), 'breakdown.total = ASR 成本');
  eq(e.costComplete, true, 'costComplete:true');
  eq(e.costBreakdown.asrSeconds, 3, 'asrSeconds 落账可见');

  // duration_ms 缺失 → 用量未知（usageUnknown + cost null），仍不写 0。
  const e2 = await runAsr(async () => ({ ok: true, text: '转写' }));
  eq([e2.costBreakdown.asrSeconds, e2.costBreakdown.complete, e2.costBreakdown.total], [null, false, null], '缺 duration_ms → asrSeconds:null / complete:false / total:null');
  eq([e2.usageUnknown, e2.cost], [true, null], '缺时长 → usageUnknown:true + cost:null（不是 0）');
  ok('⑨ ASR：duration_ms 保留 → asrSeconds=ceil(ms/1000)=3 → cost=3×0.78/3600；缺 duration_ms → usageUnknown/cost null');
}

// ===========================================================================
// ⑩ TTS：billedChars 传导（deepseek-app 返回 + CLI 记录 ttsBilledChars/金额）
// ===========================================================================
{
  const fakeFetch = async () => new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
  const t = await D.synthesizeSpeech({ baseUrl: 'https://example.invalid', apiKey: 'k', text: '你好ab', fetchImpl: /** @type {any} */ (fakeFetch) });
  eq([t.ok, t.billedChars, Array.from(t.pcm || [])], [true, 6, [1, 2, 3, 4]], 'synthesizeSpeech 返回 billedChars（汉字 2、其它 1：你好=4 + ab=2）');
  assert.equal(A.ttsBilledChars('你好ab'), 6);

  resetStats();
  /** @type {any} */ let ttsArgs = null;
  const ret = await handleApp('app', ['--tts', '你好ab'], {
    cfg: CFG,
    resolveProviderConfig: () => PC_OK,
    synthesizeSpeech: async (/** @type {any} */ args) => {
      ttsArgs = args;
      return { ok: true, pcm: new Uint8Array([1, 2]), billedChars: 6 };
    },
    writeFile: () => {},
    checkCostGuard: () => null,
    out: { write() {}, print() {} },
  });
  eq(ret, true);
  eq(ttsArgs.text, '你好ab');
  const e = lastStats();
  eq([e.costBreakdown.ttsBilledChars, e.costBreakdown.tokens.applicable, e.costBreakdown.complete], [6, false, true], 'TTS 账本：ttsBilledChars=6、tokens 不适用、complete:true');
  approx(e.cost, 6 * 0.3 / 1000, 'entry.cost = 6 计费字符 × ¥0.3/千字符 = ¥0.0018');
  approx(e.costBreakdown.total, e.cost, 'breakdown.total = TTS 成本');
  eq([e.usageUnknown, e.costComplete], [undefined, true], 'TTS 有价：不标 usageUnknown、costComplete:true');

  // 注入的假实现未返回 billedChars → 用 ttsBilledChars(text) 现算（同一口径）。
  resetStats();
  await handleApp('app', ['--tts', '汉字'], {
    cfg: CFG,
    resolveProviderConfig: () => PC_OK,
    synthesizeSpeech: async () => ({ ok: true, pcm: new Uint8Array([1]) }),
    writeFile: () => {},
    checkCostGuard: () => null,
    out: { write() {}, print() {} },
  });
  const e2 = lastStats();
  eq([e2.costBreakdown.ttsBilledChars, e2.costBreakdown.complete], [4, true], '假实现无 billedChars → CLI 按 ttsBilledChars("汉字")=4 现算');
  ok('⑩ TTS：synthesizeSpeech 返回 billedChars=6 → CLI 账本 ttsBilledChars=6 → cost=¥0.0018；无 billedChars 时按同一口径现算');
}

// ===========================================================================
// ⑪ Web 路径：真实 SSE → costBreakdown 入账 + done 帧带 breakdown
// ===========================================================================
const APP_CFG = {
  provider: 'deepseek',
  model: 'deepseek-flash',
  appApi: { enabled: true, model: 'deepseek-flash', title: false, readUrl: true, search: false, thinking: false, safetyLevel: 'high' },
};
/** @param {any[]} frames @returns {string} */
const sseText = (frames) => frames.map((f) => `event: ${f.type || 'message'}\ndata: ${JSON.stringify(f)}\n\n`).join('');
/** @param {any[]} frames */
function stubFetch(frames) {
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(sseText(frames), { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
  return () => {
    globalThis.fetch = original;
  };
}
/** 跑一轮真实 runAppModeChat（假 SSE；真 recordUsageAsync 写 cache-stats）。 */
async function webLedger(/** @type {any[]} */ frames, /** @type {string} */ tag) {
  const before = readStats().length;
  const sent = [];
  const finished = [];
  const entry = { status: 'running', startedAt: Date.now() };
  const restore = stubFetch(frames);
  try {
    await runAppModeChat({
      cfg: APP_CFG,
      body: { appMode: true },
      session: { messages: [], file: path.join(home, 'sessions', `${tag}.jsonl`) },
      built: { persistText: '成本问题' },
      userMessage: '成本问题',
      home,
      taskId: `cost-${tag}`,
      send: (/** @type {any} */ f) => sent.push(f),
      srvlog: () => {},
      entry,
      res: { on: () => {} },
      fs,
      path,
      withSessionLock: async (/** @type {any} */ _f, /** @type {any} */ fn) => fn(),
      appendMessages: (/** @type {any} */ f, /** @type {any} */ msgs) => S.appendMessages(f, msgs),
      renameSessionFile: () => null,
      moveSessionWorkspace: () => {},
      claimSessionKey: () => {},
      chatFailure: (/** @type {any} */ message) => new Error(String(message || 'chat failure')),
      finishChat: (/** @type {any} */ cause) => finished.push(cause || null),
    });
  } finally {
    restore();
  }
  const after = readStats();
  return { entry: after[before], added: after.length - before, sent, run: entry, finished };
}

{
  const frames = [
    { type: 'message_start', message: { usage: { input_tokens: 500 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'server_tool_use', id: 'S1', name: 'deepseek_web_search', input: { action: 'search', queries: ['q'] }, kind: 'search' } },
    { type: 'content_block_start', index: 1, content_block: { type: 'web_search_tool_result', tool_use_id: 'S1', content: [{ type: 'web_search_result', url: 'https://a.invalid' }], kind: 'search' } },
    { type: 'content_block_start', index: 2, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: '带搜索的回答' } },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 10, server_tool_use: { web_search_requests: 1, tool_search: 1, web_fetch_requests: 0, tool_fetch: 0 } } },
    { type: 'message_stop' },
  ];
  const w = await webLedger(frames, 'web-search');
  assert.ok(w.entry, 'Web 带搜索回合必须落账');
  const b = w.entry.costBreakdown;
  assert.ok(b, 'Web 账本 entry.costBreakdown 必须存在');
  eq([b.webSearchRequests, b.webFetchRequests, b.filePages, b.complete], [1, 0, 0, true], 'Web：usage.server_tool_use 搜索 1 次、完整有价');
  eq([w.entry.costComplete, w.entry.usageUnknown], [true, undefined], 'Web entry.costComplete:true / 无 usageUnknown');
  assert.equal(typeof w.entry.cost, 'number', 'Web entry.cost 仍为数字 token 价');
  const done = w.sent.find((/** @type {any} */ f) => f.type === 'done');
  assert.ok(done && done.costBreakdown, 'done 帧必须带 costBreakdown（UI 可直接显示本轮成本明细）');
  eq([done.costBreakdown.webSearchRequests, done.costComplete], [1, true], 'done 帧 breakdown 与账本一致');
  ok('⑪ Web 路径：SSE server_tool_use → 账本 costBreakdown（搜索 1 次/complete:true）+ done 帧带 breakdown/costComplete');
}
{
  const frames = [
    { type: 'message_start', message: {} },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '缺 usage 的回答' } },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
    { type: 'message_stop' },
  ];
  const w = await webLedger(frames, 'web-nousage');
  assert.ok(w.entry, 'Web 缺 usage 也必须落账（v0.12.6 语义保持）');
  eq([w.entry.cost, w.entry.usageUnknown, w.entry.costBreakdown.complete, w.entry.costBreakdown.total], [null, true, false, null], 'Web 缺 usage：cost:null / usageUnknown:true / breakdown 未完整、total:null');
  const done = w.sent.find((/** @type {any} */ f) => f.type === 'done');
  eq(done?.costComplete, false, 'Web done 帧 costComplete:false（UI 显示未知而非 ¥0）');
  ok('⑫ Web 缺 usage：cost null + usageUnknown:true（不回归）+ breakdown.complete:false/total:null + done.costComplete:false');
}

// ===========================================================================
// ⑬ CLI 与 Web 同输入 → 同一 breakdown 语义（token/工具/complete/amounts）
// ===========================================================================
{
  resetStats();
  await handleApp('app', ['成本问题'], {
    cfg: CFG,
    resolveProviderConfig: () => PC_OK,
    checkCostGuard: () => null,
    out: { write() {}, print() {} },
    streamAppChat: async () => ({
      ok: true,
      text: '带搜索的回答',
      thinking: '',
      title: '',
      searches: [{ queries: ['q'], results: [] }],
      citations: [],
      fetches: [],
      rawBlocks: [
        { type: 'server_tool_use', id: 'S1', name: 'deepseek_web_search', input: { action: 'search', queries: ['q'] }, kind: 'search' },
        { type: 'web_search_tool_result', tool_use_id: 'S1', content: [], kind: 'search' },
        { type: 'text', text: '带搜索的回答' },
      ],
      usage: { input_tokens: 500, output_tokens: 10, server_tool_use: { web_search_requests: 1, tool_search: 1, web_fetch_requests: 0, tool_fetch: 0 } },
      stopReason: 'end_turn',
    }),
  });
  const cli = lastStats();
  resetStats();
  const frames = [
    { type: 'message_start', message: { usage: { input_tokens: 500 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'server_tool_use', id: 'S1', name: 'deepseek_web_search', input: { action: 'search', queries: ['q'] }, kind: 'search' } },
    { type: 'content_block_start', index: 1, content_block: { type: 'web_search_tool_result', tool_use_id: 'S1', content: [], kind: 'search' } },
    { type: 'content_block_start', index: 2, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: '带搜索的回答' } },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 10, server_tool_use: { web_search_requests: 1, tool_search: 1, web_fetch_requests: 0, tool_fetch: 0 } } },
    { type: 'message_stop' },
  ];
  const w = await webLedger(frames, 'web-parity');
  const web = w.entry;
  eq([cli.model, cli.prompt, cli.completion], [web.model, web.prompt, web.completion], 'CLI/Web token 统计一致');
  eq([cli.costBreakdown.webSearchRequests, cli.costBreakdown.webFetchRequests], [web.costBreakdown.webSearchRequests, web.costBreakdown.webFetchRequests], 'CLI/Web 工具次数一致');
  eq([cli.costBreakdown.complete, cli.costBreakdown.missing], [web.costBreakdown.complete, web.costBreakdown.missing], 'CLI/Web complete/missing 一致');
  eq([cli.costBreakdown.pricedAt, cli.costBreakdown.pricesVerified], [web.costBreakdown.pricedAt, web.costBreakdown.pricesVerified], 'CLI/Web 价表日期/未核实一致');
  eq([cli.costComplete, web.costComplete], [true, true], 'CLI/Web costComplete 一致');
  ok('⑬ CLI/Web 同一输入（搜索 1 次 + 500/10 token）：工具次数、complete、missing、价表日期、costComplete 完全一致');
}

// ===========================================================================
// ⑭ 向后兼容：2 参 appUsageRecord 形状不变；旧 cache-stats 记录无 breakdown 不崩、不计未完整
// ===========================================================================
{
  const old = A.appUsageRecord({ input_tokens: 10, output_tokens: 2 }, T);
  eq(Object.keys(old.perf), ['requestStartAt'], '2 参调用：perf 仍只有 requestStartAt（不新增 costBreakdown，旧契约不变）');
  eq([old.usageUnknown, old.costBreakdown], [false, undefined], '2 参调用：无 costBreakdown / 不标 usageUnknown');
  eq(old.usage, { prompt_tokens: 10, completion_tokens: 2 }, 'appUsageToCost 归一不变');
  eq(A.appUsageRecord(undefined, T).perf.usageUnknown, true, '2 参缺 usage 仍 usageUnknown');

  resetStats();
  // 旧格式记录（无 costBreakdown）直接追加：读取端必须容忍，绝不能当成「未完整计价」。
  fs.appendFileSync(cacheFile, JSON.stringify({ at: Date.now(), model: MODEL, prompt: 10, completion: 2, cost: 0.5, saved: 0 }) + '\n');
  const oldRec = lastStats();
  eq(oldRec.costBreakdown, undefined, '旧记录无 costBreakdown（不补 0）');
  const before = C.costBreakdown();
  eq([before.incompleteCostCount, before.todayIncompleteCostCount], [0, 0], '旧记录（无 breakdown）不计入未完整计价');

  // 追加一条完整 + 一条未完整（缺 tool 价）→ 只计未完整那条；金额口径只加 entry.cost。
  const recOk = A.appUsageRecord({ input_tokens: 10, output_tokens: 2 }, T, { model: MODEL, date: OFFPEAK, filePages: 0 });
  C.recordUsage(MODEL, recOk.usage, recOk.perf);
  const recBad = A.appUsageRecord(USAGE, T, { model: MODEL, date: OFFPEAK, filePages: 0, prices: { ...P.TOOL_PRICES, webSearchPer1k: null } });
  C.recordUsage(MODEL, recBad.usage, recBad.perf);
  const after = C.costBreakdown();
  eq([after.incompleteCostCount - before.incompleteCostCount, after.todayIncompleteCostCount - before.todayIncompleteCostCount], [1, 1], '未完整计价计数：仅缺 tool 价那条 +1（完整/旧记录不计）');
  assert.equal(typeof after.incompleteCostCount, 'number', 'costBreakdown() 暴露 incompleteCostCount');
  const entries = readStats();
  eq(entries.filter((e) => e.costBreakdown && e.costBreakdown.complete === false).length, 1, '账本里仅 1 条 costBreakdown.complete===false');
  eq(entries[0].costBreakdown, undefined, '旧记录读回仍无 costBreakdown 字段');
  ok('⑭ 向后兼容：2 参 appUsageRecord 形状不变；旧记录无 breakdown 不崩/不补 0/不计未完整；incompleteCostCount 仅计新未完整记录');
}

// 清理
try {
  fs.rmSync(home, { recursive: true, force: true });
} catch {}

console.log(`✅ test/app-cost-breakdown.js：${passed} 项通过（H-03 AppCostBreakdown：单价表/工具计数/文件页/ASR duration/TTS chars/Web+CLI 对拍/缓存口径/向后兼容）`);
process.exit(0);
