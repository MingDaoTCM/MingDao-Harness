// v0.13.0（报告1 L-03）回归：TTFT 必须按「请求」计时，而不是拿回合首次时间戳减每次重置的 llmT0。
//
// 旧缺陷：`firstTokenAt` 每回合只初始化一次；后续每次 provider.chat 都会重置 llmT0 →
// 多步回合第 2 个请求起 `ttft = firstTokenAt - llmT0 < 0`，`turnProgress.lastTtftMs` 与
// 账本 `model.round.firstTokenMs` 都不可用（状态条首值因只赋值一次而掩盖了问题）。
// 修法（src/agent.js，最小改动）：
//   · 新增 per-request 的 `requestFirstTokenAt`（每次发请求前重置）；
//   · `lastTtftMs` / TTFT 提示 / 账本 firstTokenMs 一律用请求级计时并 clamp ≥0；
//   · `firstTokenAt` 仍代表「回合首个增量」，`turnProgress.ttftMs` 仍是回合首次请求的值
//     （`perf.firstTokenMs` 语义不变）。
//
// 运行：node test/agent-ttft-request.js（零网络；真实 createAgent + 假 provider）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const baseHome = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-ttft-'));
process.env.MINGDAO_HOME = baseHome;

const load = (/** @type {string} */ rel) => import(pathToFileURL(path.join(srcDir, rel)).href);
const { createAgent } = await load('agent.js');
const { createIO } = await load('ui.js');
const { createSession, appendMessages } = await load('session.js');
const { readRun } = await load('ledger.js');
const { registerTool } = await load('tools/index.js');

let passed = 0;
/** @param {string} name */
function ok(name) {
  passed += 1;
  console.log(`  ✓ ${name}`);
}

const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

/** 每个场景独立 home，避免账本/会话/节流状态串味。 */
function freshHome(/** @type {string} */ name) {
  const dir = path.join(baseHome, name);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  process.env.MINGDAO_HOME = dir;
  return dir;
}

const AUTO_PERMISSION = { mode: 'auto', async check() { return true; } };

registerTool({
  name: 'ttft_ping',
  description: 'L-03 用的最小工具（触发第 2 次模型请求）',
  parameters: { type: 'object', properties: {} },
  run: async () => ({ ok: true, output: 'pong' }),
});

/** 读该 home 最近一份含 model.round 的账本事件（按 mtime 排序）。 */
function latestLedger(/** @type {string} */ home) {
  const dir = path.join(home, 'ledger');
  let names = [];
  try {
    names = fs
      .readdirSync(dir)
      .filter((n) => n.endsWith('.jsonl'))
      .map((n) => ({ n, t: fs.statSync(path.join(dir, n)).mtimeMs }))
      .sort((a, b) => b.t - a.t)
      .map((x) => x.n);
  } catch {
    return [];
  }
  for (const n of names) {
    const evs = readRun(n.replace(/\.jsonl$/, ''));
    if (evs.some((/** @type {any} */ e) => e.type === 'model.round')) return evs;
  }
  return [];
}

/** 建一个两轮消息的会话文件并把消息写入（与真实 Web 回合前置一致）。 */
function prepareTurn(/** @type {string} */ home) {
  const s = createSession(home);
  const messages = [
    { role: 'system', content: '你是 L-03 TTFT 测试助手' },
    { role: 'user', content: '先调用工具，再回答' },
  ];
  appendMessages(s.file, messages);
  return { s, messages };
}

// ===========================================================================
// ① 多步回合：第 2 个请求的 TTFT 必须是「本次请求」的真实值（非负）
// ===========================================================================
{
  const home = freshHome('multi');
  const { s, messages } = prepareTurn(home);
  const io = createIO({ quiet: true });
  let calls = 0;
  /** @type {{calls:number, ttft:any, turnTtft:any, elapsed:number}[]} */
  const seen = [];
  const provider = {
    async chat(/** @type {any} */ opts) {
      calls += 1;
      const startAt = Date.now();
      const delay = calls === 1 ? 25 : 140;
      await sleep(delay);
      const deltaAt = Date.now();
      opts.onDelta?.({ text: calls === 1 ? '先查一下' : '最终回答' });
      const tp = /** @type {any} */ (io.turnProgress);
      seen.push({ calls, ttft: tp.lastTtftMs, turnTtft: tp.ttftMs, elapsed: deltaAt - startAt });
      if (calls === 1) {
        return {
          text: '先查一下',
          reasoning: '',
          toolCalls: [{ id: 'ttft_call_1', type: 'function', function: { name: 'ttft_ping', arguments: '{}' } }],
          usage: { prompt_tokens: 10, completion_tokens: 2 },
          finish: 'tool_calls',
        };
      }
      return { text: '最终回答', reasoning: '', toolCalls: null, usage: { prompt_tokens: 10, completion_tokens: 2 }, finish: 'stop' };
    },
  };
  const agent = createAgent({
    provider,
    permission: AUTO_PERMISSION,
    io,
    modelName: 'deepseek-v4-flash',
    workingDir: home,
    sessionRef: { file: s.file, name: s.name },
    cfg: { permission: 'auto', maxRounds: 1 },
  });
  const res = await agent.runTurn(messages);
  const tp = /** @type {any} */ (io.turnProgress);

  assert.equal(calls, 2, `前置：应是含工具调用的多步回合（实际 ${calls} 次模型请求）`);
  assert.equal(res.status, 'done', '多步回合应正常收尾');
  assert.equal(seen.length, 2, '两次请求的 onDelta 都必须被捕获');

  // 第 2 个请求：延迟 140ms 后才有首增量。回合级 old 算法 firstTokenAt(≈25ms) - 新 llmT0 ≈ -115ms。
  assert.ok(
    seen[1].ttft >= 100 && seen[1].ttft <= seen[1].elapsed + 150,
    `L-03：第 2 个请求的 TTFT 应为本请求真实耗时（延迟 140ms，实际 ${seen[1].ttft}ms，elapsed=${seen[1].elapsed}ms）`
  );
  ok('L-03① 多步回合第 2 个请求 TTFT 非负，且等于本次请求的首帧耗时（不再为负）');

  assert.ok(seen[1].ttft !== seen[0].ttft, `第 2 个请求的 TTFT 不得复用第 1 个请求的值（${seen[0].ttft} vs ${seen[1].ttft}）`);
  assert.ok(seen[0].ttft >= 10 && seen[0].ttft < 1000, `第 1 个请求 TTFT 应量出 25ms 延迟（实际 ${seen[0].ttft}ms）`);
  ok('L-03② lastTtftMs 按请求刷新（第 2 个请求有自己的值，不是首请求残留）');

  assert.equal(tp.ttftMs, seen[0].ttft, 'turnProgress.ttftMs 必须仍是回合首次请求的 TTFT（既有语义）');
  assert.equal(res.perf.ttftMs, seen[0].ttft, 'perf.ttftMs 必须与 turnProgress.ttftMs 同源且为回合首次值');
  ok('L-03③ turnProgress.ttftMs / perf.ttftMs 保持「回合首次请求」语义不回归');

  assert.ok(
    res.perf.firstTokenMs >= res.perf.ttftMs && res.perf.firstTokenMs < 2000,
    `perf.firstTokenMs（回合首个增量相对 startedAt）应 ≥ ttftMs（实际 ${res.perf.firstTokenMs} vs ${res.perf.ttftMs}）`
  );
  ok('L-03④ perf.firstTokenMs 仍是回合首个增量相对 startedAt 的口径（未因请求级计时被改写）');

  const evs = latestLedger(home);
  const rounds = evs.filter((/** @type {any} */ e) => e.type === 'model.round');
  assert.equal(rounds.length, 2, `账本应有 2 条 model.round（实际 ${rounds.length}）`);
  assert.equal(rounds[0].firstTokenMs, seen[0].ttft, '第 1 条 model.round.firstTokenMs 应等于第 1 个请求的 TTFT');
  assert.equal(rounds[1].firstTokenMs, seen[1].ttft, '第 2 条 model.round.firstTokenMs 应等于第 2 个请求的 TTFT');
  assert.ok(rounds.every((/** @type {any} */ r) => typeof r.firstTokenMs === 'number' && r.firstTokenMs >= 0), '所有 model.round.firstTokenMs 必须非负');
  ok('L-03⑤ 账本每个 model.round.firstTokenMs 为该次请求 TTFT（非负、按请求取值）');
}

// ===========================================================================
// ② 单步回合：既有行为不变（ttftMs = lastTtftMs = 账本值）
// ===========================================================================
{
  const home = freshHome('single');
  const { s, messages } = prepareTurn(home);
  const io = createIO({ quiet: true });
  let calls = 0;
  const provider = {
    async chat(/** @type {any} */ opts) {
      calls += 1;
      await sleep(35);
      opts.onDelta?.({ text: '你好' });
      return { text: '你好', reasoning: '', toolCalls: null, usage: { prompt_tokens: 8, completion_tokens: 2 }, finish: 'stop' };
    },
  };
  const agent = createAgent({
    provider,
    permission: AUTO_PERMISSION,
    io,
    modelName: 'deepseek-v4-flash',
    workingDir: home,
    sessionRef: { file: s.file, name: s.name },
    cfg: { permission: 'auto' },
  });
  const res = await agent.runTurn(messages);
  const tp = /** @type {any} */ (io.turnProgress);
  assert.equal(calls, 1, '单步回合只应发 1 次模型请求');
  assert.ok(tp.ttftMs >= 15 && tp.ttftMs < 1000, `单步回合 TTFT 应量出 35ms 延迟（实际 ${tp.ttftMs}ms）`);
  assert.equal(tp.lastTtftMs, tp.ttftMs, '单步回合 lastTtftMs 必须等于 ttftMs');
  assert.equal(res.perf.ttftMs, tp.ttftMs, '单步回合 perf.ttftMs 必须等于 turnProgress.ttftMs');
  ok('L-03⑥ 单步回合 TTFT 行为不变（ttftMs = lastTtftMs = perf.ttftMs，仍为非负的真实值）');

  assert.ok(res.perf.firstTokenMs >= res.perf.ttftMs && res.perf.firstTokenMs < 1000, '单步回合 perf.firstTokenMs 口径不回归');
  const rounds = latestLedger(home).filter((/** @type {any} */ e) => e.type === 'model.round');
  assert.equal(rounds.length, 1, '单步回合账本应有 1 条 model.round');
  assert.equal(rounds[0].firstTokenMs, tp.ttftMs, '单步回合账本 firstTokenMs 必须等于 ttftMs');
  ok('L-03⑦ 单步回合 perf / 账本首帧口径不回归');
}

// ===========================================================================
// ③ 时钟回拨/异常计时：TTFT 必须 clamp 到 0（绝不为负）
// ===========================================================================
{
  const home = freshHome('clamp');
  const { s, messages } = prepareTurn(home);
  const io = createIO({ quiet: true });
  const realNow = Date.now;
  let fake = 1800000000000; // 固定假时钟，避免受真实时间影响
  let fakeAtDelta = 0;
  const provider = {
    async chat(/** @type {any} */ opts) {
      fake += 1000; // 模拟本请求花了 1s
      fake -= 5000; // 时钟回拨（NTP 校时 / 伪计时）：首帧时刻早于 llmT0 → 差值为负
      fakeAtDelta = fake;
      opts.onDelta?.({ text: '回拨' });
      return { text: '回拨', reasoning: '', toolCalls: null, usage: { prompt_tokens: 5, completion_tokens: 1 }, finish: 'stop' };
    },
  };
  const agent = createAgent({
    provider,
    permission: AUTO_PERMISSION,
    io,
    modelName: 'deepseek-v4-flash',
    workingDir: home,
    sessionRef: { file: s.file, name: s.name },
    cfg: { permission: 'auto' },
  });
  let res;
  try {
    Date.now = () => fake;
    res = await agent.runTurn(messages);
  } finally {
    Date.now = realNow;
  }
  const tp = /** @type {any} */ (io.turnProgress);
  assert.ok(fakeAtDelta > 0, '前置：假时钟已回拨并产生增量');
  assert.equal(tp.lastTtftMs, 0, `时钟回拨时 lastTtftMs 必须 clamp 到 0（实际 ${tp.lastTtftMs}）`);
  assert.equal(tp.ttftMs, 0, `时钟回拨时 turnProgress.ttftMs 必须 clamp 到 0（实际 ${tp.ttftMs}）`);
  ok('L-03⑧ 时钟回拨导致负差值时，lastTtftMs / ttftMs 均 clamp 到 0（不为负）');

  assert.equal(res.perf.ttftMs, 0, 'perf.ttftMs 同样不得为负');
  const rounds = latestLedger(home).filter((/** @type {any} */ e) => e.type === 'model.round');
  assert.equal(rounds.length, 1, '回拨场景账本应有 1 条 model.round');
  assert.equal(rounds[0].firstTokenMs, 0, `账本 firstTokenMs 必须 clamp 到 0（实际 ${rounds[0].firstTokenMs}）`);
  ok('L-03⑨ 时钟回拨时 perf.ttftMs 与账本 firstTokenMs 同样 clamp 到 0');
}

console.log(`\nagent-ttft-request：${passed} 项全部通过`);
