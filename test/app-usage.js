// v0.12.6（MDH-M-003）Web / CLI 未知用量统一套件。
//
// 旧缺陷：Web `app-mode-run.js` 在 `appUsageToCost()` 返回 null 时直接 return → usage 缺失的
// 应用调用在 cache-stats 里**完全不存在**（CLI 会写 usageUnknown:true）；CLI 只在“归一失败”
// 时补 usageUnknown，**部分字段**（如只有 input_tokens）仍被当成可计价金额落账。
// 现在 Web / CLI 共用 app-protocol.js#appUsageRecord：undefined/null/{}/部分字段 → usageUnknown:true
// （金额 null = 未知，不是 0），已拿到的 token 保留；完整 usage 的金额/token 统计不回归。
//
// 覆盖：纯函数判定 + 真实 runAppModeChat（假 fetch SSE）+ 真实 handleApp + 同一输入跨端账本对拍。
// 运行：node test/app-usage.js（临时 MINGDAO_HOME，零真实费用）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const load = (/** @type {string} */ rel) => import(pathToFileURL(path.join(srcDir, rel)).href);
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-app-usage-'));
fs.mkdirSync(path.join(home, 'sessions'), { recursive: true });
process.env.MINGDAO_HOME = home;
process.env.MINGDAO_APP_BASEURL = 'https://example.invalid/approot';
process.env.DEEPSEEK_API_KEY = 'sk-usage-test-' + 'x'.repeat(24);
delete process.env.MINGDAO_API_KEY;

const P = await load('app-protocol.js');
const S = await load('session.js');
const { runAppModeChat } = await load('web/app-mode-run.js');
const { handleApp } = await load('commands/app.js');
const { todayCostUnknownCount } = await load('cost-guard.js');

let passed = 0;
/** @param {string} name */
const ok = (name) => {
  passed += 1;
  console.log(`  ✓ 应用用量[${name}]`);
};
const eq = (/** @type {any} */ a, /** @type {any} */ b, /** @type {string} */ msg) => assert.deepEqual(a, b, msg);
const cacheFile = path.join(home, 'cache-stats.jsonl');
/** @returns {any[]} */
const readStats = () => {
  try {
    return fs
      .readFileSync(cacheFile, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  } catch {
    return [];
  }
};

const APP_CFG = {
  provider: 'deepseek',
  model: 'deepseek-flash',
  appApi: { enabled: true, model: 'deepseek-flash', title: false, readUrl: true, search: false, thinking: false, safetyLevel: 'high' },
};

/** @param {any[]} frames @returns {string} */
const sseText = (frames) => frames.map((f) => `event: ${f.type || 'message'}\ndata: ${JSON.stringify(f)}\n\n`).join('');

/** 把全局 fetch 换成内存 SSE 桩，返回还原函数。 @param {any[]} frames */
function stubFetch(frames) {
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(sseText(frames), { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
  return () => {
    globalThis.fetch = original;
  };
}

/** 跑一轮真实 runAppModeChat（真 streamAppChat 解析假 SSE；真 recordUsageAsync 写 cache-stats）。 */
async function runWeb(/** @type {any[]} */ frames, /** @type {string} */ tag) {
  const sent = [];
  const finished = [];
  const entry = { status: 'running', startedAt: Date.now() };
  const restore = stubFetch(frames);
  try {
    await runAppModeChat({
      cfg: APP_CFG,
      body: { appMode: true },
      session: { messages: [], file: path.join(home, 'sessions', `${tag}.jsonl`) },
      built: { persistText: '用量问题' },
      userMessage: '用量问题',
      home,
      taskId: `usage-${tag}`,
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
  return { sent, entry, finished };
}

/** 跑完 Web 回合，返回本次新增的账本条目。 */
async function webLedger(/** @type {any[]} */ frames, /** @type {string} */ tag) {
  const before = readStats().length;
  const r = await runWeb(frames, tag);
  const after = readStats();
  return { entry: after[before], added: after.length - before, run: r };
}

/** 构造含 usage 的 SSE 帧。shape: full|empty|partial|refusal|streamfail|cached */
function framesOf(/** @type {string} */ shape) {
  if (shape === 'full') {
    return [
      { type: 'message_start', message: { usage: { input_tokens: 100 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '完整用量回答' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 20 } },
      { type: 'message_stop' },
    ];
  }
  if (shape === 'cached') {
    return [
      { type: 'message_start', message: { usage: { input_tokens: 100, cache_read_input_tokens: 40 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '缓存用量回答' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 10 } },
      { type: 'message_stop' },
    ];
  }
  if (shape === 'empty') {
    // 服务端完全没回 usage（r.usage === null）——旧 Web 实现直接 return，账本零记录。
    return [
      { type: 'message_start', message: {} },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '空用量回答' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
      { type: 'message_stop' },
    ];
  }
  if (shape === 'partial') {
    // 只有 input_tokens，没有 output_tokens → 不完整：usageUnknown，但已知 prompt 保留。
    return [
      { type: 'message_start', message: { usage: { input_tokens: 50 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '部分用量回答' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
      { type: 'message_stop' },
    ];
  }
  if (shape === 'refusal') {
    return [
      { type: 'message_start', message: { usage: { input_tokens: 30 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '会被撤回的正文' } },
      { type: 'message_delta', delta: { stop_reason: 'refusal' }, usage: { output_tokens: 5 } },
      { type: 'message_stop' },
    ];
  }
  if (shape === 'streamfail') {
    return [
      { type: 'message_start', message: { usage: { input_tokens: 60 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '半截正文' } },
      { type: 'error', error: { message: '上游生成失败' }, usage: { input_tokens: 60, output_tokens: 7 } },
    ];
  }
  throw new Error(`unknown shape ${shape}`);
}

// ===========================================================================
// ① 纯函数：appUsageComplete / appUsageRecord 判定矩阵
// ===========================================================================
{
  const incomplete = [undefined, null, {}, { input_tokens: 10 }, { output_tokens: 10 }, { input_tokens: 0, output_tokens: 0 }, { input_tokens: -1, output_tokens: 5 }, { input_tokens: 'x', output_tokens: 5 }];
  for (const u of incomplete) eq(P.appUsageComplete(u), false, `不完整 usage 必须判 false：${JSON.stringify(u)}`);
  const complete = [{ input_tokens: 100, output_tokens: 20 }, { prompt_tokens: 5, completion_tokens: 2 }, { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 40 }, { input_tokens: 0, output_tokens: 3 }];
  for (const u of complete) eq(P.appUsageComplete(u), true, `完整 usage 必须判 true：${JSON.stringify(u)}`);
  ok('① appUsageComplete：undefined/null/{}/只给一半/全 0/负数 → false；完整双字段（含别名/缓存字段）→ true');

  const recFull = P.appUsageRecord({ input_tokens: 100, output_tokens: 20 }, 1234567890);
  eq([recFull.usage.prompt_tokens, recFull.usage.completion_tokens, recFull.usageUnknown], [100, 20, false], '完整 usage：归一到 prompt/completion，usageUnknown=false');
  eq(recFull.perf, { requestStartAt: 1234567890 }, '完整 usage：perf 只带 requestStartAt（无 usageUnknown）');
  ok('② appUsageRecord（完整）：prompt/completion + requestStartAt，无 usageUnknown');

  const recMissing = P.appUsageRecord(undefined, 1234567890);
  eq([recMissing.usage, recMissing.usageUnknown, recMissing.perf.usageUnknown], [{}, true, true], 'undefined usage：空用量 + usageUnknown:true（保留 requestStartAt）');
  eq(recMissing.perf.requestStartAt, 1234567890, '缺 usage 仍锚定请求发起时刻（峰谷价口径）');
  const recPartial = P.appUsageRecord({ input_tokens: 50 }, 1234567890);
  eq([recPartial.usage.prompt_tokens, recPartial.usage.completion_tokens, recPartial.usageUnknown, recPartial.perf.usageUnknown], [50, 0, true, true], '部分 usage：保留已知 prompt 但标记 usageUnknown');
  ok('③ appUsageRecord（缺/部分）：usageUnknown:true + 已拿到的 token 保留 + requestStartAt 保留');
}

// ===========================================================================
// ② Web 五条：成功 / 拒答 / 流内失败 / 空 usage / 部分 usage
// ===========================================================================
/** @type {Record<string, any>} */
const web = {};
{
  // 成功 + 完整 usage：金额/token 统计不回归
  const full = await webLedger(framesOf('full'), 'web-full');
  web.full = full.entry;
  assert.ok(full.entry, '成功 + 完整 usage 必须落账');
  eq([full.entry.model, full.entry.prompt, full.entry.completion, full.entry.usageUnknown], ['deepseek-flash', 100, 20, undefined], '成功：token 正确、无 usageUnknown');
  eq(typeof full.entry.cost, 'number', '成功：完整 usage 的 cost 必须是数字（正常计价不回归）');
  assert.ok(full.entry.cost > 0, '成功：cost > 0（不是 0/未知）');
  assert.equal(full.run.sent.some((f) => f.type === 'done' && f.ok === true), true, '成功回合发 done.ok=true');
  ok('④ Web 成功 + 完整 usage：落账 prompt=100/completion=20/cost=数字，无 usageUnknown（正常统计不回归）');

  // 缓存命中口径：prompt = input + cache_read（与旧 appUsageToCost 口径一致）
  const cached = await webLedger(framesOf('cached'), 'web-cached');
  web.cached = cached.entry;
  eq([cached.entry.prompt, cached.entry.completion, cached.entry.hit, cached.entry.miss, cached.entry.usageUnknown], [140, 10, 40, 100, undefined], '缓存 usage：prompt=140/hit=40/miss=100，无 usageUnknown');
  eq(typeof cached.entry.cost, 'number', '缓存 usage 正常计价');
  ok('⑤ Web 完整 usage（含缓存字段）：prompt=input+cache_read、hit/miss 口径不回归');

  // 成功 + 空 usage：旧实现零落账 → 现在必须有一条 usageUnknown、cost=null
  const empty = await webLedger(framesOf('empty'), 'web-empty');
  web.empty = empty.entry;
  assert.ok(empty.entry, '空 usage 也必须有账本记录（旧 Web 实现直接 return → 零记录）');
  eq([empty.entry.prompt, empty.entry.completion, empty.entry.cost, empty.entry.usageUnknown], [0, 0, null, true], '空 usage：prompt=0/completion=0/cost=null/usageUnknown=true（未知 ≠ 0）');
  assert.equal(empty.run.sent.some((f) => f.type === 'done' && f.ok === true), true, '空 usage 不影响成功回合（仍 done.ok=true）');
  ok('⑥ Web 成功 + 空 usage：落账 usageUnknown:true / cost=null（不再零落账；未知 ≠ ¥0）');

  // 成功 + 部分 usage（只有 input）：usageUnknown 但保留已知 prompt
  const partial = await webLedger(framesOf('partial'), 'web-partial');
  web.partial = partial.entry;
  assert.ok(partial.entry, '部分 usage 必须落账');
  eq([partial.entry.prompt, partial.entry.completion, partial.entry.cost, partial.entry.usageUnknown], [50, 0, null, true], '部分 usage：保留 prompt=50，但 cost=null + usageUnknown=true');
  ok('⑦ Web 成功 + 部分 usage：保留已知 prompt=50，cost=null / usageUnknown:true（不再按可计价金额落账）');

  // 拒答：撤回正文但仍入账（完整 usage → 正常计价）
  const refusal = await webLedger(framesOf('refusal'), 'web-refusal');
  web.refusal = refusal.entry;
  assert.ok(refusal.entry, '拒答回合也是一次真实上游调用：必须落账');
  eq([refusal.entry.prompt, refusal.entry.completion, refusal.entry.usageUnknown], [30, 5, undefined], '拒答：usage 30/5 正常入账（无 usageUnknown）');
  eq(typeof refusal.entry.cost, 'number', '拒答：完整 usage cost=数字');
  assert.equal(refusal.run.sent.some((f) => f.type === 'appRefusal'), true, '拒答发 appRefusal 撤回帧');
  // v0.14.0（审计 M-04）：拒答仍撤回正文、不写 assistant，但**用户消息在发请求前已落盘**——
  // 刷新会话后问题仍在、可编辑重发；被撤下的拒答正文绝不能出现在会话里。
  const refusalLoaded = S.loadSession(path.join(home, 'sessions', 'web-refusal.jsonl')).messages;
  eq(refusalLoaded.map((m) => m.role), ['user'], '拒答只落盘 user 消息（不写 assistant 正文）');
  eq(refusalLoaded[0].content, '用量问题', '拒答后 user 消息内容保持本轮问题原文');
  assert.equal(JSON.stringify(refusalLoaded).includes('拒答'), false, '拒答正文不得落盘');
  ok('⑧ Web 拒答：appRefusal 撤回 + 只保留 user 消息、不写 assistant，usage 仍入账（30/5，有价）');

  // 流内失败：半截回答失败，但 usage 仍入账（旧实现也会记，但依赖 appUsageToCost 非 null）
  const fail = await webLedger(framesOf('streamfail'), 'web-streamfail');
  web.fail = fail.entry;
  assert.ok(fail.entry, '流内失败也必须落账（上游可能已跑完一段）');
  eq([fail.entry.prompt, fail.entry.completion, fail.entry.usageUnknown], [60, 7, undefined], '流内失败：错误帧携带的 usage 60/7 正常入账');
  eq(typeof fail.entry.cost, 'number', '流内失败：完整 usage cost=数字');
  assert.ok(fail.run.finished.length > 0, '流内失败必须走 finishChat 收尾（真实 server 据此置 failed）');
  assert.match(String(fail.run.finished[0]?.message || ''), /上游生成失败/, '收尾错误信息沿用 streamAppChat 的原文');
  ok('⑨ Web 流内失败：回合 failed + 错误帧 usage 60/7 仍入账（有价）');

  // 流内失败且没有 usage：unknown 落账（否则这类调用又消失）
  const failNoUsageFrames = [
    { type: 'message_start', message: {} },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '半截' } },
    { type: 'error', error: { message: '上游生成失败' } },
  ];
  const failNoUsage = await webLedger(failNoUsageFrames, 'web-streamfail-nousage');
  assert.ok(failNoUsage.entry, '流内失败 + 无 usage 也必须落账');
  eq([failNoUsage.entry.cost, failNoUsage.entry.usageUnknown], [null, true], '流内失败 + 无 usage：cost=null + usageUnknown=true');
  ok('⑩ Web 流内失败 + 无 usage：仍落 usageUnknown:true / cost=null（不再静默消失）');
}

// ===========================================================================
// ③ CLI 同一输入语义一致（真实 handleApp + 真实 recordUsage 写同一 cache-stats）
// ===========================================================================
{
  /**
   * 跑一轮真实 CLI app（streamAppChat 用假结果，recordUsage 用真值写账本）。
   * @param {any} usage
   * @returns {Promise<any>} 本次新增的账本条目
   */
  async function cliLedger(usage) {
    const before = readStats().length;
    const out = { write() {}, print() {} };
    const ret = await handleApp('app', ['用量问题'], {
      cfg: { provider: 'deepseek', model: 'deepseek-flash' },
      resolveProviderConfig: () => ({ baseUrl: 'https://api.deepseek.com', apiKey: 'sk-usage-test-' + 'x'.repeat(24), envHint: 'DEEPSEEK_API_KEY' }),
      out,
      streamAppChat: async () => ({ ok: true, text: '答', thinking: '', title: '', searches: [], citations: [], fetches: [], usage, stopReason: 'end_turn' }),
      checkCostGuard: () => null,
    });
    assert.equal(ret, true, `CLI handleApp 必须成功（usage=${JSON.stringify(usage)}）`);
    const after = readStats();
    assert.equal(after.length, before + 1, 'CLI 每次成功调用必须写 1 条账本（含未知）');
    return after[after.length - 1];
  }

  // 完整 usage：CLI 与 Web 的账本字段完全一致（同模型同 token → 同金额）
  const cliFull = await cliLedger({ input_tokens: 100, output_tokens: 20 });
  eq(
    [cliFull.model, cliFull.prompt, cliFull.completion, cliFull.cost, cliFull.saved, cliFull.usageUnknown],
    [web.full.model, web.full.prompt, web.full.completion, web.full.cost, web.full.saved, web.full.usageUnknown],
    '完整 usage：CLI 与 Web 账本语义一致（同 prompt/completion/cost/saved）',
  );
  ok('⑪ 跨端一致（完整 usage）：CLI 与 Web 的 model/prompt/completion/cost/saved/usageUnknown 完全相同');

  // 缺失 usage（undefined）：CLI 旧契约仍写 {}+usageUnknown:true，与 Web 空 usage 对齐
  const cliMissing = await cliLedger(undefined);
  eq(
    [cliMissing.prompt, cliMissing.completion, cliMissing.cost, cliMissing.usageUnknown],
    [web.empty.prompt, web.empty.completion, web.empty.cost, web.empty.usageUnknown],
    '缺失 usage：CLI 与 Web 同语义（0/0/cost=null/usageUnknown:true）',
  );
  ok('⑫ 跨端一致（缺失 usage）：CLI 与 Web 都是 usageUnknown/cost=null，token 同为 0');

  // 部分 usage：两端口径必须都标 unknown（旧 CLI 会错误地按 50 prompt 计价）
  const cliPartial = await cliLedger({ input_tokens: 50 });
  eq(
    [cliPartial.prompt, cliPartial.completion, cliPartial.cost, cliPartial.usageUnknown],
    [web.partial.prompt, web.partial.completion, web.partial.cost, web.partial.usageUnknown],
    '部分 usage：CLI 与 Web 同语义（prompt=50 / cost=null / usageUnknown:true）',
  );
  assert.equal(cliPartial.usageUnknown, true, '旧 CLI 对部分 usage 不标 usageUnknown 的缺陷已修');
  ok('⑬ 跨端一致（部分 usage）：CLI 与 Web 都保留 prompt=50 且 cost=null/usageUnknown:true');

  // 空对象与 null：都走 unknown（不是 0 元）
  for (const u of [{}, null]) {
    const e = await cliLedger(u);
    eq([e.prompt, e.completion, e.cost, e.usageUnknown], [0, 0, null, true], `CLI usage=${JSON.stringify(u)} → usageUnknown:true / cost=null`);
  }
  ok('⑭ CLI 空对象 / null usage：与 undefined 同语义（usageUnknown:true / cost=null）');

  // 日护栏「用量未知」计数可见（todayCost 汇总）
  const unknownCount = todayCostUnknownCount();
  assert.ok(unknownCount >= 3, `今日护栏必须能看到 unknown 调用次数（实际 ${unknownCount}，期望 ≥3：Web 空/部分/流内失败+CLI 缺失/部分/空）`);
  ok('⑮ 日护栏未知计数：未知用量进入 todayCost 汇总（今日 N 次用量未知，不再无痕）');
}

// 清理
try {
  fs.rmSync(home, { recursive: true, force: true });
} catch {}

console.log(`✅ test/app-usage.js：${passed} 项通过（usageUnknown 纯函数矩阵 + Web 五条 + CLI 跨端对拍 + 护栏未知计数）`);
process.exit(0);
