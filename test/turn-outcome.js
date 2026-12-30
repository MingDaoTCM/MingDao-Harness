// 回合结局与工具成败判定回归（v0.7.1 正确性止血，审计报告1 S-1/S-2/H-2 + 报告A H-1）。
//
// 覆盖四类「结局/成败口径分裂」缺陷：
//   ① runTool 渲染/去重键在 try 外抛错 → Promise 拒绝；Promise.all 下其余并行工具结果被丢弃；
//   ② Promise.all 非 allSettled —— 一个兄弟工具拒绝，整体拒绝；
//   ③ 截断续写（finish==='length' 且空轮超限）只 finishTurn 不 markOutcome → 账本记 done/truncated=false；
//   ④ 异常出口只 flush+finishTurn+throw 不 markOutcome('error') → 崩溃回合被账本记「正常完成」；
//   ⑤ toolOk 用 `!result.includes('"ok": false')` —— 正文出现该串即误判失败，应改用顶层 ok 解析。
//
// 判定口径：账本 run.end 的 status/truncated/capHit/aborted 必须与返回值**同一个来源**（outcome）；
// tool.end 事件与并行批次的结果回填必须「等量、同序、不丢兄弟」。行为不可区分处（allSettled /
// 渲染在 try 内 / 顶层解析）用**结构守卫**钉死（与 smoke §127 同款文本绊线）。
//
// 运行：node test/turn-outcome.js（不依赖网络）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const baseHome = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-turn-outcome-'));
process.env.MINGDAO_HOME = baseHome;

const { createAgent } = await import(pathToFileURL(path.join(srcDir, 'agent.js')).href);
const { createIO } = await import(pathToFileURL(path.join(srcDir, 'ui.js')).href);
const { createSession } = await import(pathToFileURL(path.join(srcDir, 'session.js')).href);
const { readRun } = await import(pathToFileURL(path.join(srcDir, 'ledger.js')).href);
const { readEvents, eventFileFor, deriveTurnSummaries } = await import(pathToFileURL(path.join(srcDir, 'session-events.js')).href);
const { registerTool } = await import(pathToFileURL(path.join(srcDir, 'tools', 'index.js')).href);

let passed = 0;
function ok(/** @type {string} */ name) {
  passed += 1;
  console.log(`  ✓ ${name}`);
}

/** 每个场景独立 home，避免账本/事件/会话文件跨场景串。 */
function freshHome(/** @type {string} */ name) {
  const dir = path.join(baseHome, name);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  process.env.MINGDAO_HOME = dir;
  return dir;
}

/** 读**最近一次**回合账本（同一 home 下会有多份 run，按 mtime 取最新）。 */
function lastRunEvents(/** @type {string} */ home) {
  const dir = path.join(home, 'ledger');
  let files = [];
  try {
    files = fs
      .readdirSync(dir)
      .filter((n) => n.endsWith('.jsonl'))
      .map((n) => ({ n, t: fs.statSync(path.join(dir, n)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
  } catch {
    return [];
  }
  if (!files.length) return [];
  return readRun(files[0].n.replace(/\.jsonl$/, ''));
}

// ===========================================================================
// ① runTool：渲染抛错不丢兄弟结果，抛错工具被记录为失败（不整体拒绝）
// ===========================================================================
{
  const home = freshHome('render-throw');
  fs.writeFileSync(path.join(home, 'a.txt'), 'A');
  fs.writeFileSync(path.join(home, 'b.txt'), 'B');
  fs.writeFileSync(path.join(home, 'c.txt'), 'C');
  const io = createIO({ quiet: true });
  io.renderToolStart = (/** @type {any} */ name, /** @type {any} */ args) => {
    if (args?.path === 'b.txt') throw new Error('render boom');
  };
  let t = 0;
  const fake = {
    async chat() {
      t += 1;
      if (t === 1) {
        return {
          text: '',
          toolCalls: ['a.txt', 'b.txt', 'c.txt'].map((f, k) => ({
            id: 'c' + k,
            type: 'function',
            function: { name: 'read', arguments: JSON.stringify({ path: f }) },
          })),
          usage: {},
          finish: 'tool_calls',
        };
      }
      return { text: '并行完成', toolCalls: null, usage: {}, finish: 'stop' };
    },
  };
  const agent = createAgent({
    provider: fake,
    permission: { mode: 'auto', async check() { return true; } },
    io,
    modelName: 'deepseek-v4-flash',
    workingDir: home,
    cfg: { permission: 'auto', maxRounds: 1 },
  });
  const messages = [{ role: 'system', content: '系统' }, { role: 'user', content: '读三个文件' }];
  const r = await agent.runTurn(messages);
  assert.equal(r.text, '并行完成', '渲染抛错不得让整回合拒绝');
  const toolMsgs = messages.filter((/** @type {any} */ m) => m.role === 'tool');
  assert.equal(toolMsgs.length, 3, '3 个工具调用必须回填 3 条 tool 消息');
  assert.ok(String(toolMsgs[0].content).includes('A'), '兄弟 a.txt 结果不得被丢弃');
  assert.ok(String(toolMsgs[1].content).includes('render boom'), 'b.txt 的渲染错误必须被记录');
  assert.ok(String(toolMsgs[2].content).includes('C'), '兄弟 c.txt 结果不得被丢弃');
  ok('runTool：渲染抛错不丢兄弟结果 + 抛错工具被记录为失败');
}

// ===========================================================================
// ②–④ 结构守卫：allSettled / 渲染与去重键在 try 内 / toolOk 顶层解析
// ===========================================================================
{
  const agentSrc = fs.readFileSync(path.join(srcDir, 'agent.js'), 'utf8');
  // v0.15.0 M-08（agent.js 结构拆分）：runTool / finishTool 已抽到 agent-loop.js，结构守卫改扫该模块。
  const loopSrc = fs.readFileSync(path.join(srcDir, 'agent-loop.js'), 'utf8');

  // v0.7.1：allSettled 抽成模块级 runToolBatch helper 后，正文只剩 1 处 Promise.allSettled，
  // 但两处并行批都必须调用 helper——所以同时钉「helper 内用 allSettled」与「两处调用 helper」。
  const allSettledCount = (agentSrc.match(/Promise\.allSettled\(/g) || []).length;
  // v0.11.0 patch（门禁修复）：此前匹配 `runToolBatch\(` 会把**函数定义**也数进去（3 条 = 定义 1 + 调用 2），
  // 删掉一处调用点后仍是 2，断言照样过。改为只数 `await runToolBatch(` 调用点。
  const runToolBatchCalls = (agentSrc.match(/await runToolBatch\(/g) || []).length;
  assert.ok(allSettledCount >= 1, `并行批次必须用 Promise.allSettled（退回 all 会整体丢弃兄弟结果），实际 ${allSettledCount} 处`);
  assert.ok(runToolBatchCalls >= 2, `两处并行批次（纯只读 + 前导子批）都必须调用 runToolBatch helper，实际 ${runToolBatchCalls} 个调用点`);
  ok('结构守卫：并行批次使用 Promise.allSettled（经 runToolBatch helper）');

  // v0.11.0 patch（审计 P1）：runToolBatch 必须逐项 try/catch（收尾抛错不连坐兄弟），
  // 且 io.renderTool 必须单独包 try（展示层失败不得中断审计/账本/tool 回填）。
  // 注意：不能用一个「后面才出现的函数名」当边界——`async function runTool(` 在 createAgent 内部，
  // 这样切会跨越半个 agent.js，任何 try/catch 都能让守卫通过（本守卫第一版就这么逃逸了）。
  // runToolBatch 是模块级函数。v0.13.2 起它与 createAgent 之间还夹着 createStepTracker /
  // toolFinishFailureEntry / warnRenderToolFailure 等模块级 helper，按 `createAgent` 切会把
  // warnRenderToolFailure 自己的 try/catch 也包含进来——即使逐项 try/catch 被删，这个结构守卫
  // 仍会「通过」（v0.13.2 变异验证实测逃逸）。边界改取 runToolBatch 函数体收尾的行首 `}`。
  const batchStart = agentSrc.indexOf('async function runToolBatch(');
  const batchEnd = agentSrc.indexOf('\n}\n', batchStart);
  const batchSrc = agentSrc.slice(batchStart, batchEnd > batchStart ? batchEnd : batchStart + 2000);
  assert.ok(/try\s*\{/.test(batchSrc) && /catch\s*\(/.test(batchSrc), 'runToolBatch 必须逐项 try/catch（否则收尾抛错会让整批拒绝、兄弟结果全丢）');
  assert.ok(batchSrc.includes('onFinishError'), 'runToolBatch 的 catch 必须回调 onFinishError 回填失败 tool 消息（否则 tool_calls 无响应 → 下一轮 400）');
  const finishSrc = loopSrc.slice(loopSrc.indexOf('async function finishTool('), loopSrc.indexOf('function emitDeniedToolEvents('));
  assert.ok(/try\s*\{[\s\S]{0,300}io\.renderTool\(/.test(finishSrc), 'io.renderTool 必须单独包 try（渲染抛错不得中断收尾）');
  ok('结构守卫：runToolBatch 逐项 try/catch + onFinishError 回填 + io.renderTool 单独 try');

  // 用带括号的形式避免前缀匹配到 `runToolBatch`（否则 try 会去 helper 里找，守卫失效）。
  const runToolSrc = loopSrc.slice(loopSrc.indexOf('async function runTool('), loopSrc.indexOf('async function finishTool('));
  const tryAt = runToolSrc.indexOf('try {');
  assert.ok(tryAt !== -1 && tryAt < runToolSrc.indexOf('io.renderToolStart'), 'io.renderToolStart 必须在 try 内（渲染抛错才不拒绝整批）');
  ok('结构守卫：io.renderToolStart 在 try 内');

  // v0.9.2：剥描述判据从进程内 `usedToolNames` 改为从消息历史派生（createAgent 的生命周期是
  // "一个用户回合"，进程内集合会在回合边界清零 → 工具 schema 在回合边界翻转 → 前缀缓存整体失效）。
  // 去重键仍是 `prep.name + ':' + JSON.stringify(prep.args)`，仍必须在 try 内（渲染抛错不能拒绝整批）。
  assert.ok(runToolSrc.indexOf('const dedupKey') > tryAt, '只读去重键必须在 try 内');
  assert.ok(runToolSrc.indexOf('JSON.stringify(prep.args') > tryAt, '去重键（JSON.stringify(prep.args)）必须在 try 内');
  ok('结构守卫：去重键在 try 内');

  const toolOkBlock = loopSrc.slice(loopSrc.indexOf('let toolOk = true'), loopSrc.indexOf('if (toolOk && repeatedBefore === 0)'));
  assert.ok(toolOkBlock.includes('JSON.parse(result)'), 'toolOk 必须用顶层 ok 解析（JSON.parse），不得退回字符串包含');
  ok('结构守卫：toolOk 用顶层 ok 解析');
}

// ===========================================================================
// ⑤ toolOk 行为：对象结果 ok:false / ok:true 都如实写入 tool.end 事件
// ===========================================================================
{
  const home = freshHome('toolok-behavior');
  const s = createSession(home);
  const io = createIO({ quiet: true });
  let t = 0;
  const fake = {
    async chat() {
      t += 1;
      if (t === 1) {
        return {
          text: '',
          toolCalls: [
            { id: 'tb', type: 'function', function: { name: 'outcome_bad', arguments: '{}' } },
            { id: 'tg', type: 'function', function: { name: 'outcome_good', arguments: '{}' } },
          ],
          usage: {},
          finish: 'tool_calls',
        };
      }
      return { text: 'ok', toolCalls: null, usage: {}, finish: 'stop' };
    },
  };
  registerTool({ name: 'outcome_bad', description: '返回 ok:false', run: async () => ({ ok: false, error: 'bad tool' }) });
  registerTool({ name: 'outcome_good', description: '返回 ok:true', run: async () => ({ ok: true, output: 'good tool' }) });
  const agent = createAgent({
    provider: fake,
    permission: { mode: 'auto', async check() { return true; } },
    io,
    modelName: 'deepseek-v4-flash',
    workingDir: home,
    sessionRef: { file: s.file, name: s.name },
    cfg: { permission: 'auto', maxRounds: 1 },
  });
  await agent.runTurn([{ role: 'system', content: '系统' }, { role: 'user', content: '跑两个工具' }]);
  const read = readEvents(eventFileFor(s.file));
  assert.equal(read.ok, true, `事件侧车必须可读：${read.error || ''}`);
  const toolEnds = read.events.filter((/** @type {any} */ e) => e.type === 'tool.end');
  const badEnd = toolEnds.find((/** @type {any} */ e) => e.data?.name === 'outcome_bad');
  const goodEnd = toolEnds.find((/** @type {any} */ e) => e.data?.name === 'outcome_good');
  assert.ok(badEnd && badEnd.data.ok === false, '对象结果 ok:false 必须如实记为失败');
  assert.ok(goodEnd && goodEnd.data.ok === true, '对象结果 ok:true 必须如实记为成功');
  ok('toolOk 行为：对象结果 ok:false / ok:true 如实写 tool.end');
}

// ===========================================================================
// ⑥ 截断续写：finish==='length' 空轮超限 → 账本 status=capped + truncated=true
// ===========================================================================
{
  const home = freshHome('truncation-outcome');
  const fake = {
    async chat() {
      return { text: '', toolCalls: null, usage: {}, finish: 'length' };
    },
  };
  const agent = createAgent({
    provider: fake,
    permission: { async check() { return true; } },
    io: createIO({ quiet: true }),
    modelName: 'deepseek-v4-flash',
    workingDir: home,
    cfg: { permission: 'auto', maxRounds: 1, maxEmptyRounds: 1 },
  });
  const r = await agent.runTurn([{ role: 'system', content: '系统' }, { role: 'user', content: '写长文' }]);
  assert.equal(r.truncated, true, '截断续写必须返回 truncated=true');
  const runEnd = lastRunEvents(home).find((/** @type {any} */ e) => e.type === 'run.end');
  assert.ok(runEnd, '账本必须有 run.end');
  assert.equal(runEnd.status, 'capped', `截断续写必须 markOutcome('capped')，账本不得记 done（实际 ${runEnd.status}）`);
  assert.equal(runEnd.truncated, true, '截断续写必须 markOutcome({truncated:true})，账本 truncated 不得为 false');
  ok('截断续写：markOutcome("capped",{truncated:true}) 三口径一致');
}

// ===========================================================================
// ⑦ 收尾渲染抛错：展示层失败不得吞掉工具结果 / 拒绝整批（v0.11.0 patch 新契约）
// ===========================================================================
//
// 旧契约（本文件 261 行，已废止）：io.renderTool 抛错 → 整批拒绝 → 回合异常退出。
// 问题是工具**已经执行**、兄弟结果也在内存里，异常一冒泡就全丢，历史成了"已中断、未执行"；
// 且并行批次里一个工具的渲染器抛错会连坐所有兄弟。新契约：渲染属展示层，失败对用户可见、
// 工具真实结果照常回填、回合正常继续；收尾的其它步骤（审计/账本/约束）不受影响。
{
  const home = freshHome('render-tool-throw');
  fs.writeFileSync(path.join(home, 'x.txt'), 'X');
  const io = createIO({ quiet: true });
  /** @type {string[]} */
  const logs = [];
  io.print = (/** @type {any} */ s) => logs.push(String(s));
  io.renderTool = () => {
    throw new Error('render tool boom');
  };
  let t = 0;
  const fake = {
    async chat() {
      t += 1;
      if (t === 1) {
        return {
          text: '',
          toolCalls: [{ id: 'c0', type: 'function', function: { name: 'read', arguments: JSON.stringify({ path: 'x.txt' }) } }],
          usage: {},
          finish: 'tool_calls',
        };
      }
      return { text: 'done', toolCalls: null, usage: {}, finish: 'stop' };
    },
  };
  const agent = createAgent({
    provider: fake,
    permission: { mode: 'auto', async check() { return true; } },
    io,
    modelName: 'deepseek-v4-flash',
    workingDir: home,
    cfg: { permission: 'auto', maxRounds: 1 },
  });
  const messages = [{ role: 'system', content: '系统' }, { role: 'user', content: '读文件' }];
  const r = await agent.runTurn(messages); // 不得 reject（旧契约已废止）
  assert.equal(r.text, 'done', '收尾渲染抛错不得让整回合异常退出');
  const toolMsgs = messages.filter((/** @type {any} */ m) => m.role === 'tool');
  assert.equal(toolMsgs.length, 1, '工具已执行，必须回填 1 条 tool 消息');
  assert.equal(toolMsgs[0].tool_call_id, 'c0', 'tool 响应的 tool_call_id 必须与调用配对');
  assert.ok(String(toolMsgs[0].content).includes('X'), '回填的必须是工具**真实结果**，不是异常占位');
  assert.ok(logs.some((/** @type {string} */ l) => l.includes('渲染失败')), '展示层失败必须对用户可见（不得静默）');
  const runEnd = lastRunEvents(home).find((/** @type {any} */ e) => e.type === 'run.end');
  assert.ok(runEnd, '回合正常收尾必须有 run.end');
  assert.equal(runEnd.status, 'done', '渲染失败不是回合失败：正常走到文本收尾应记 done');
  ok('收尾渲染抛错：真实结果照常回填 + 用户可见 + 回合正常收尾（新契约）');
}

// ===========================================================================
// ⑧ 异常出口（模型请求抛错）：仍必须异常退出且账本 status=error（不是 done）
// ===========================================================================
{
  const home = freshHome('exception-outcome');
  fs.writeFileSync(path.join(home, 'x.txt'), 'X');
  const io = createIO({ quiet: true });
  let t = 0;
  const fake = {
    async chat() {
      t += 1;
      if (t === 1) {
        return {
          text: '',
          toolCalls: [{ id: 'c0', type: 'function', function: { name: 'read', arguments: JSON.stringify({ path: 'x.txt' }) } }],
          usage: {},
          finish: 'tool_calls',
        };
      }
      throw new Error('provider boom');
    },
  };
  const agent = createAgent({
    provider: fake,
    permission: { mode: 'auto', async check() { return true; } },
    io,
    modelName: 'deepseek-v4-flash',
    workingDir: home,
    cfg: { permission: 'auto', maxRounds: 1 },
  });
  const messages = [{ role: 'system', content: '系统' }, { role: 'user', content: '读文件' }];
  let threw = false;
  try {
    await agent.runTurn(messages);
  } catch (/** @type {any} */ e) {
    threw = true;
    assert.match(String(e?.message || e), /provider boom/, '上游异常必须原样透出（不得被展示层/批次逻辑吞掉）');
  }
  assert.ok(threw, '模型请求抛错必须让回合异常退出');
  const runEnd = lastRunEvents(home).find((/** @type {any} */ e) => e.type === 'run.end');
  assert.ok(runEnd, '异常回合必须有 run.end');
  assert.equal(runEnd.status, 'error', `异常出口必须 markOutcome('error')，账本不得记 done（实际 ${runEnd.status}）`);
  ok('异常出口：模型请求抛错 → 账本 markOutcome("error")');
}

// ===========================================================================
// ⑨ 云端 507 / memory_refusal 出口：真实结局是失败，账本必须是 error（不是 done）
// ===========================================================================
{
  const home = freshHome('cloud-507-outcome');
  const boom = Object.assign(new Error('HTTP 507 insufficient memory'), { status: 507 });
  const fake = { async chat() { throw boom; } };
  const agent = createAgent({
    provider: fake,
    permission: { async check() { return true; } },
    io: createIO({ quiet: true }),
    modelName: 'deepseek-v4-flash',
    workingDir: home,
    cfg: { permission: 'auto', maxRounds: 1, baseUrl: 'https://api.deepseek.com/v1' },
  });
  const r = await agent.runTurn([{ role: 'system', content: '系统' }, { role: 'user', content: '写报告' }]);
  assert.equal(r.text, null, '507 出口不产出正文');
  assert.match(String(r.note || ''), /507|内存不足/, 'note 必须说明内存不足及处置');
  const runEnd = lastRunEvents(home).find((/** @type {any} */ e) => e.type === 'run.end');
  assert.ok(runEnd, '507 出口必须有 run.end');
  assert.equal(runEnd.status, 'error', `507 出口真实结局是失败，账本不得记 done（实际 ${runEnd.status}）`);
  ok('云端 507 出口：账本 status=error（与返回值/note 同口径）');
}

// ===========================================================================
// ⑩ 内存降级重试：step 事件号必须唯一（不得对同一步发两次 step.start）
// ===========================================================================
{
  const home = freshHome('memory-retry-steps');
  const s = createSession(home);
  let n = 0;
  const err = Object.assign(new Error('insufficient memory during prefill'), { status: 507 });
  const fake = {
    async chat() {
      n += 1;
      if (n === 1) throw err;
      return { text: '好了', toolCalls: null, usage: { prompt_tokens: 10, completion_tokens: 5 }, finish: 'stop' };
    },
  };
  const agent = createAgent({
    provider: fake,
    permission: { mode: 'auto', async check() { return true; } },
    io: createIO({ quiet: true }),
    modelName: 'deepseek-v4-flash',
    workingDir: home,
    sessionRef: { file: s.file, name: s.name },
    cfg: { permission: 'auto', maxRounds: 1, baseUrl: 'http://127.0.0.1:1234', contextBudget: 32000, ledger: false },
  });
  const r = await agent.runTurn([{ role: 'system', content: 'sys' }, { role: 'user', content: '你好' }]);
  assert.equal(r.text, '好了', '内存降级重试后必须正常拿到回复');
  assert.equal(n, 2, '内存降级必须真的重试一次（本地端点）');
  const read = readEvents(eventFileFor(s.file));
  assert.equal(read.ok, true, `事件侧车必须可读：${read.error || ''}`);
  const starts = read.events.filter((/** @type {any} */ e) => e.type === 'step.start').map((/** @type {any} */ e) => e.data.step);
  const ends = read.events.filter((/** @type {any} */ e) => e.type === 'step.end').map((/** @type {any} */ e) => e.data.step);
  assert.equal(new Set(starts).size, starts.length, `同一个 step 号不得重复 step.start（实际 ${JSON.stringify(starts)}）`);
  assert.deepEqual([...ends].sort((a, b) => a - b), [...starts].sort((a, b) => a - b), '每个 step.start 必须有同号 step.end');
  const summaries = deriveTurnSummaries(read.events);
  assert.equal(summaries[0].steps, starts.length, `summary 步数必须等于真实请求数（start ${starts.length} 次，summary ${summaries[0].steps}）`);
  ok('内存降级重试：step 号唯一 + start/end 配对 + summary 按真实请求计数');
}

// ===========================================================================
// ⑪ 会话写锁结构守卫：appendMessages / rewriteSession 共用同一把 <session>.lock
// ===========================================================================
{
  const sessionSrc = fs.readFileSync(path.join(srcDir, 'session.js'), 'utf8');
  const appendSrc = sessionSrc.slice(sessionSrc.indexOf('export function appendMessages'), sessionSrc.indexOf('export function rewriteSession'));
  const rewriteSrc = sessionSrc.slice(sessionSrc.indexOf('export function rewriteSession'), sessionSrc.indexOf('export function repairSessionEvents'));
  assert.ok(appendSrc.includes('withFileLockSync(sessionLockFile(file)'), 'appendMessages 必须持 <session>.lock');
  ok('结构守卫：appendMessages 持会话锁');

  assert.ok(rewriteSrc.includes('withFileLockSync(sessionLockFile(file)'), 'rewriteSession 必须与 appendMessages 共用同一把 <session>.lock');
  ok('结构守卫：rewriteSession 与 appendMessages 同锁');

  assert.ok(sessionSrc.includes('return `${String(file)}.lock`;'), '会话锁键必须是 `<session file>.lock`');
  ok('结构守卫：会话锁键 = <session file>.lock');
}

console.log(`\nturn-outcome：${passed} 项全部通过`);
process.env.MINGDAO_HOME = baseHome;
