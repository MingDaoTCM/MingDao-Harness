// v0.13.2（报告1 M-11 / M-12 / M-13）回归：长回合 / 预算 / 结局一致性。
//
// M-11 tools schema token 进预算：promptTokens（含 prefill 预告）、trim/compact 预算、费用预检
//      都按「消息 + 实际发送的 tools schema」算；schema 按 hash + 计数器身份缓存，无 tools 行为不变。
// M-12 长回合增量落盘：onMessagesCommitted(messages, info) 在 step 边界（工具批次完成后/下一步前）
//      与 finally 被 await；Web 用 createIncrementalMessageCommitter 按 cursor 幂等追加，
//      崩溃中断后已完成的 assistant/tool 消息在会话文件 + 事件侧车里，重启可恢复、正常回合不重复。
// M-13 结局单一来源：runTurnInner 所有 return 经 settled(outcome) 带 status/capHit/truncated/aborted；
//      runTurn 的 turn.end 直接用 r.status；账本/返回值/事件流三口径一致（含 blocked/stalled/aborted）。
//
// 运行：node test/agent-budget-outcome.js（零网络；Web 块仅连本机随机端口 mock）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const baseHome = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-budget-outcome-'));
process.env.MINGDAO_HOME = baseHome;

const load = (/** @type {string} */ rel) => import(pathToFileURL(path.join(srcDir, rel)).href);
const { createAgent } = await load('agent.js');
const { createIO } = await load('ui.js');
const { createSession, appendMessages, loadSession } = await load('session.js');
const { readRun } = await load('ledger.js');
const { readEvents, eventFileFor, replayToMessages, diffMessages } = await load('session-events.js');
const { registerTool, buildToolSchemas } = await load('tools/index.js');
const { toolsSchemaTokens, toolsSchemaHash, clearToolsSchemaTokenCache } = await load('token-budget.js');
const { makeTokenCounter } = await load('tokenizer.js');
const { messageTokens, trimMessages } = await load('context.js');
const { estimateCost } = await load('pricing.js');
const { resolveModelCaps } = await load('model-caps.js');
const { createIncrementalMessageCommitter, runWebServer } = await load('web/server.js');

let passed = 0;
/** @param {string} name */
function ok(name) {
  passed += 1;
  console.log(`  ✓ ${name}`);
}

/** 每个场景独立 home，避免账本/事件/会话/费用统计跨场景串。 */
function freshHome(/** @type {string} */ name) {
  const dir = path.join(baseHome, name);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  process.env.MINGDAO_HOME = dir;
  return dir;
}

/** 读最近一次回合账本的 run.end（同 home 下按 mtime 取最新）。 */
function lastRunEnd(/** @type {string} */ home) {
  const dir = path.join(home, 'ledger');
  let files = [];
  try {
    files = fs
      .readdirSync(dir)
      .filter((n) => n.endsWith('.jsonl'))
      .map((n) => ({ n, t: fs.statSync(path.join(dir, n)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
  } catch {
    return null;
  }
  for (const f of files) {
    const evs = readRun(f.n.replace(/\.jsonl$/, ''));
    const end = [...evs].reverse().find((/** @type {any} */ e) => e.type === 'run.end');
    if (end) return end;
  }
  return null;
}

/** 读最近一个 main turn.end 事件。 */
function lastTurnEnd(/** @type {string} */ sessionFile) {
  const r = readEvents(eventFileFor(sessionFile));
  assert.equal(r.ok, true, `事件侧车必须可读：${r.error || ''}`);
  const ends = r.events.filter((/** @type {any} */ e) => e.type === 'turn.end' && (!e.scope || e.scope === 'main'));
  return ends.length ? ends[ends.length - 1] : null;
}

/**
 * 「一个回合结局一个来源」的统一断言：返回值 / 账本 run.end / 事件 turn.end 必须一致。
 * @param {string} label
 * @param {any} r runTurn 的返回值
 * @param {string} home
 * @param {string} sessionFile
 * @param {{status: string, capHit?: boolean, truncated?: boolean, aborted?: boolean, stalled?: boolean}} exp
 */
function assertOutcomeAgreement(label, r, home, sessionFile, exp) {
  const run = lastRunEnd(home);
  assert.ok(run, `${label}：账本必须有 run.end`);
  const end = lastTurnEnd(sessionFile);
  assert.ok(end, `${label}：事件流必须有 turn.end`);
  assert.equal(r.status, exp.status, `${label}：返回值 status 应为 ${exp.status}，实际 ${r.status}`);
  assert.equal(run.status, exp.status, `${label}：账本 status 应为 ${exp.status}，实际 ${run.status}`);
  assert.equal(end.data.status, exp.status, `${label}：turn.end status 应为 ${exp.status}，实际 ${end.data.status}`);
  for (const k of ['capHit', 'truncated', 'aborted']) {
    if (k in exp) {
      const want = Boolean(exp[k]);
      // 审计 M-13：「显式带统一 status / capHit / truncated」——缺字段（undefined）不算 false。
      assert.ok(Object.prototype.hasOwnProperty.call(r, k), `${label}：返回值必须显式带 ${k} 字段（统一口径）`);
      assert.equal(Boolean(r[k]), want, `${label}：返回值 ${k} 应为 ${want}（实际 ${r[k]}）`);
      assert.equal(Boolean(run[k]), want, `${label}：账本 ${k} 应为 ${want}（实际 ${run[k]}）`);
      assert.equal(Boolean(end.data[k]), want, `${label}：turn.end ${k} 应为 ${want}（实际 ${end.data[k]}）`);
    }
  }
  if ('stalled' in exp) assert.equal(Boolean(r.stalled), Boolean(exp.stalled), `${label}：返回值 stalled 应为 ${exp.stalled}`);
  return { run, end };
}

/** 可捕获 SIGINT 处理器的 io（触发 agent 的 aborted 出口）。 */
function interruptibleIO() {
  const io = createIO({ quiet: true });
  let handler = /** @type {any} */ (null);
  const real = io.onSigint.bind(io);
  io.onSigint = (/** @type {any} */ fn) => {
    handler = fn;
    return real(fn);
  };
  return { io, fire: () => handler?.() };
}

/** 最小权限对象（auto：工具直接放行）。 */
const AUTO_PERMISSION = { mode: 'auto', async check() { return true; } };

// ---------------------------------------------------------------------------
// 大 tools 夹具：12 个「MCP / 自定义」大 schema + 1 个最小工具。
// （注册在一次进程内全局：agent 的 buildToolSchemas / visibleToolsFor 会带上它们。）
// ---------------------------------------------------------------------------
for (let i = 0; i < 12; i += 1) {
  registerTool({
    name: `budget_big_${i}`,
    description: `大型 MCP 工具说明 ${i} ` + '这些描述模拟 MCP / Pack 工具目录里的大段 schema '.repeat(10),
    parameters: { type: 'object', properties: { path: { type: 'string', description: '要处理的路径 '.repeat(10) } } },
    run: async () => ({ ok: true, output: 'big-ok' }),
  });
}
registerTool({
  name: 'budget_ping',
  description: 'M-12/M-13 用的最小工具',
  parameters: { type: 'object', properties: {} },
  run: async () => ({ ok: true, output: 'pong' }),
});

const counter = makeTokenCounter('deepseek-v4-flash');
const allTools = buildToolSchemas(new Set(), []);
const bigToolsTokens = toolsSchemaTokens(allTools, counter);
assert.ok(bigToolsTokens >= 2000, `夹具前提：大 tools 集应显著（实际 ${bigToolsTokens} tokens）`);

/** 造一段 ~targetTokens 的多轮历史（system + 多对 user/assistant + 最后一条 user）。 */
function makeLongHistory(/** @type {number} */ targetTokens) {
  /** @type {any[]} */
  const msgs = [{ role: 'system', content: '你是预算测试助手。' }];
  let total = messageTokens(msgs[0], counter);
  let i = 0;
  while (total < targetTokens) {
    const user = { role: 'user', content: `第 ${i} 个问题：` + '这是一段用于撑大历史的消息内容 '.repeat(12) };
    const asst = { role: 'assistant', content: `第 ${i} 个回答：` + '这是助手的回复内容 '.repeat(12) };
    msgs.push(user, asst);
    total += messageTokens(user, counter) + messageTokens(asst, counter);
    i += 1;
  }
  msgs.push({ role: 'user', content: '请给出最终结论。' });
  total += messageTokens(msgs[msgs.length - 1], counter);
  return { msgs, total };
}

const okReply = (/** @type {string} */ text) => ({
  text,
  reasoning: '',
  toolCalls: null,
  usage: { prompt_tokens: 10, completion_tokens: 2 },
  finish: 'stop',
});
const pingCall = (/** @type {string} */ id) => ({
  id,
  type: 'function',
  function: { name: 'budget_ping', arguments: '{}' },
});

// ===========================================================================
// M-11：tools schema token 计入预算（≥8 项）
// ===========================================================================
{
  clearToolsSchemaTokenCache();
  const sample = [
    { type: 'function', function: { name: 'x', description: '一个样本工具', parameters: { type: 'object', properties: {} } } },
  ];
  let calls = 0;
  const c1 = (/** @type {string} */ t) => {
    calls += 1;
    return Math.ceil(String(t).length / 4);
  };
  assert.equal(toolsSchemaTokens([], c1), 0, '空 tools 必须返回 0');
  assert.equal(toolsSchemaTokens(null, c1), 0, '缺失 tools 必须返回 0');
  assert.equal(calls, 0, '空/缺失 tools 不得调用计数器');
  ok('M-11① 空/缺失 tools 恒为 0 且不触发计数（无 tools 行为不变）');

  const expected = Math.ceil(JSON.stringify(sample).length / 4);
  const t1 = toolsSchemaTokens(sample, c1);
  assert.equal(t1, expected, `tools schema token 应等于计数器对 JSON 的计数（期望 ${expected}，实际 ${t1}）`);
  assert.equal(calls, 1, '首次计数恰好调用计数器 1 次');
  ok('M-11② tools schema token = 计数器对实际 schema JSON 的计数');

  assert.equal(toolsSchemaTokens(sample, c1), expected, '同数组第二次应命中缓存');
  assert.equal(calls, 1, '同 schema 二次调用不得重复计数（hash 缓存命中）');
  ok('M-11③ 同一 tools 数组二次调用命中缓存、不重复计数');

  const clone = JSON.parse(JSON.stringify(sample));
  assert.equal(toolsSchemaTokens(clone, c1), expected, '等值新数组应命中缓存');
  assert.equal(calls, 1, '按内容哈希缓存：等值新数组也不得重算');
  ok('M-11④ 按内容哈希缓存：等值新数组同样命中');

  const changed = [{ ...sample[0], function: { ...sample[0].function, description: '改过的描述' } }];
  const t2 = toolsSchemaTokens(changed, c1);
  assert.ok(t2 !== expected || calls === 2, 'schema 变了必须重算');
  assert.equal(calls, 2, 'schema 内容变化后必须重算（不能拿旧 hash 命中）');
  ok('M-11⑤ schema 内容变化 → 重新计数');

  let calls2 = 0;
  const c2 = (/** @type {string} */ t) => {
    calls2 += 1;
    return 7 + Math.ceil(String(t).length / 4);
  };
  const t3 = toolsSchemaTokens(sample, c2);
  assert.equal(calls2, 1, '不同计数器（换模型）必须各自独立计数');
  assert.equal(t3, 7 + expected, '不同计数器的结果不得串缓存');
  assert.equal(toolsSchemaTokens(sample, c1), expected, '原计数器缓存不受影响');
  ok('M-11⑥ 缓存按计数器函数身份隔离（换模型各自计数、不串值）');

  assert.ok(toolsSchemaHash(allTools).length === 64, 'toolsSchemaHash 应是稳定的 sha256 hex');
  assert.equal(toolsSchemaHash(allTools), toolsSchemaHash(JSON.parse(JSON.stringify(allTools))), '同内容 hash 相同');
  ok('M-11⑦ tools schema hash 稳定（sha256、同内容同值）');
}

// —— M-11⑧：真实请求的 promptTokens / prefill 预告包含 tools ——
{
  const home = freshHome('m11-prompt');
  const io = createIO({ quiet: true });
  /** @type {any[]} */
  const captured = [];
  const provider = {
    async chat(/** @type {any} */ opts) {
      captured.push(opts);
      return okReply('好');
    },
  };
  const agent = createAgent({
    provider,
    permission: AUTO_PERMISSION,
    io,
    modelName: 'deepseek-v4-flash',
    workingDir: home,
    cfg: { permission: 'auto', contextBudget: 6000, autoCompact: false },
  });
  const messages = [
    { role: 'system', content: '你是预算测试助手。' },
    { role: 'user', content: '你好' },
  ];
  const r = await agent.runTurn(messages);
  assert.equal(r.text, '好');
  assert.ok(Array.isArray(captured[0].tools) && captured[0].tools.length >= 13, '请求必须带上大 tools 集');
  const msgTokens = captured[0].messages.reduce((/** @type {number} */ s, /** @type {any} */ m) => s + messageTokens(m, counter), 0);
  const toolTokens = toolsSchemaTokens(captured[0].tools, counter);
  assert.equal(toolTokens, bigToolsTokens, '请求里的 tools 应就是 buildToolSchemas 产物');
  assert.equal(io.turnProgress.forecast.promptTokens, msgTokens + toolTokens, 'prefill 预告的 promptTokens 必须含 toolsTokens');
  assert.ok(io.turnProgress.forecast.promptTokens > msgTokens, 'prefill 预估必须大于「仅消息」的旧口径');
  ok('M-11⑧ 请求侧 promptTokens / prefill 预告 = 消息 + tools schema tokens');
}

// —— M-11⑨/⑩：trim 预算把 tools 算进去（并且确实改变了裁剪结果） ——
{
  const home = freshHome('m11-trim');
  const io = createIO({ quiet: true });
  /** @type {any[]} */
  const captured = [];
  const provider = {
    async chat(/** @type {any} */ opts) {
      captured.push(opts);
      return okReply('裁完');
    },
  };
  const { msgs, total } = makeLongHistory(3000);
  const budget = 6000;
  const agent = createAgent({
    provider,
    permission: AUTO_PERMISSION,
    io,
    modelName: 'deepseek-v4-flash',
    workingDir: home,
    cfg: { permission: 'auto', contextBudget: budget, autoCompact: false },
  });
  await agent.runTurn(msgs.map((m) => ({ ...m })));
  const sent = captured[0].messages;
  const sentTokens = sent.reduce((/** @type {number} */ s, /** @type {any} */ m) => s + messageTokens(m, counter), 0);
  assert.ok(total > 2500 && total < budget, `夹具前提：历史总量 ${total} 应 < 预算 ${budget}`);
  assert.ok(
    sentTokens + bigToolsTokens <= budget,
    `trim 必须把「消息 + tools」裁进预算（消息 ${sentTokens} + tools ${bigToolsTokens} > ${budget}）`
  );
  assert.ok(sentTokens < total, 'tools 计入后必须真的裁掉了一部分历史');
  ok('M-11⑨ trim 预算计入 toolsTokens：消息 + tools 不超过上下文预算');

  const oldTrim = trimMessages(msgs.map((m) => ({ ...m })), budget, counter);
  const oldTokens = oldTrim.reduce((/** @type {number} */ s, /** @type {any} */ m) => s + messageTokens(m, counter), 0);
  assert.ok(oldTokens > sentTokens, '旧口径（只按 messages 预算）会保留更多历史');
  assert.ok(oldTokens + bigToolsTokens > budget, '旧口径会让「消息 + tools」超出预算（本项证明 M-11 确实改变了行为）');
  ok('M-11⑩ 反证：旧口径（不含 tools）会让 消息+tools 顶出预算 → tools 计入确实生效');
}

// —— M-11⑪：compact 触发门槛把 tools 算进去（有 tools 触发、无 tools 不触发） ——
{
  const makeRun = async (/** @type {string} */ name, /** @type {any} */ extraCfg) => {
    const home = freshHome(name);
    /** @type {any[]} */
    const calls = [];
    const provider = {
      async chat(/** @type {any} */ opts) {
        calls.push(opts);
        // 摘要请求由系统提示识别（无 tools 的对照回合主请求 tools 也是 []，不能只看 tools 是否为空）。
        if (String(opts.messages?.[0]?.content || '').includes('会话压缩器')) {
          return { text: JSON.stringify({ summary: '早期对话摘要（测试）' }), usage: { prompt_tokens: 5, completion_tokens: 2 }, finish: 'stop' };
        }
        return okReply('压缩后收尾');
      },
    };
    const agent = createAgent({
      provider,
      permission: AUTO_PERMISSION,
      io: createIO({ quiet: true }),
      modelName: 'deepseek-v4-flash',
      workingDir: home,
      cfg: { permission: 'auto', contextBudget: 12000, ...extraCfg },
    });
    const { msgs, total } = makeLongHistory(8000);
    await agent.runTurn(msgs.map((m) => ({ ...m })));
    const summaryCalls = calls.filter((/** @type {any} */ c) => String(c.messages?.[0]?.content || '').includes('会话压缩器'));
    return { calls, summaryCalls, total };
  };
  const withTools = await makeRun('m11-compact-tools', {});
  assert.equal(withTools.summaryCalls.length, 1, '有 tools：历史 8000 > (12000 - tools)×0.8 必须触发自动压缩（1 次摘要调用）');
  assert.ok(withTools.calls.length >= 2, '压缩后还要发主请求');
  const noTools = await makeRun('m11-compact-notools', { presetTools: [] });
  assert.equal(noTools.summaryCalls.length, 0, '无 tools：同样历史 8000 < 12000×0.8 不应触发压缩（证明 tools 进入了 compact 预算）');
  assert.equal(noTools.calls.length, 1, '无 tools 的对照回合只应有 1 次主请求');
  ok('M-11⑪ compact 触发线计入 tools：大 tools 下提前压缩；无 tools 对照不触发');
}

// —— M-11⑫/⑬：费用预检把 tools 算进去（同一个日限：有 tools 被拦、无 tools 放行） ——
{
  const caps = resolveModelCaps({ contextBudget: 6000 }, 'deepseek-v4-flash');
  const budget = 6000;
  const maxOut = Math.min(caps.maxOutputTokens, caps.maxOutputCeiling || Number.MAX_SAFE_INTEGER, Math.max(1024, caps.contextWindow - budget));
  const msgs = [
    { role: 'system', content: '你是预算测试助手。' },
    { role: 'user', content: '你好' },
  ];
  const msgOnly = msgs.reduce((/** @type {number} */ s, /** @type {any} */ m) => s + messageTokens(m, counter), 0);
  const promptWithTools = msgOnly + bigToolsTokens;
  const now = new Date();
  const wNoTools = estimateCost('deepseek-v4-flash', msgOnly, maxOut, null, now);
  const wWithTools = estimateCost('deepseek-v4-flash', promptWithTools, maxOut, null, now);
  assert.ok(wNoTools != null && wWithTools != null && wWithTools > wNoTools, '夹具前提：含 tools 的最坏成本必须更高');
  const limit = (wNoTools + wWithTools) / 2;

  const runPreflight = async (/** @type {string} */ name, /** @type {any} */ extraCfg) => {
    const home = freshHome(name);
    fs.writeFileSync(
      path.join(home, 'config.json'),
      JSON.stringify({ provider: 'deepseek', model: 'deepseek-v4-flash', permission: 'auto', costGuard: { dailyLimitYuan: limit, action: 'block' } })
    );
    let called = 0;
    const provider = {
      async chat() {
        called += 1;
        return okReply('不该被调用');
      },
    };
    const agent = createAgent({
      provider,
      permission: AUTO_PERMISSION,
      io: createIO({ quiet: true }),
      modelName: 'deepseek-v4-flash',
      workingDir: home,
      cfg: { permission: 'auto', contextBudget: budget, autoCompact: false, costGuard: { dailyLimitYuan: limit, action: 'block' }, ...extraCfg },
    });
    const r = await agent.runTurn(msgs.map((m) => ({ ...m })));
    return { r, called, home };
  };

  const withTools = await runPreflight('m11-preflight-tools', {});
  assert.equal(withTools.called, 0, '含 tools 的最坏成本越过日限 → 费用预检必须在发送前拦截（provider 不得被调用）');
  assert.match(String(withTools.r.note || ''), /护栏前置拦截|费用/, '被拦的 note 必须说明费用护栏前置拦截');
  assert.equal(withTools.r.status, 'blocked', '费用预检拦截的结局 status 必须是 blocked（不是 done）');
  ok('M-11⑫ 费用预检（最坏成本）计入 toolsTokens：含 tools 时发送前拦截');

  const noTools = await runPreflight('m11-preflight-notools', { presetTools: [] });
  assert.equal(noTools.called, 1, '同一个日限：无 tools 的对照请求应放行（证明差异来自 toolsTokens）');
  assert.equal(noTools.r.status, 'done', '无 tools 对照回合应正常 done');
  ok('M-11⑬ 费用预检对照：同一日限下无 tools 放行 → 拦截确实由 toolsTokens 触发');
}

// —— M-11⑭：无 tools 时 trim/预算行为与旧口径一致 ——
{
  const home = freshHome('m11-notools');
  const io = createIO({ quiet: true });
  /** @type {any[]} */
  const captured = [];
  const provider = {
    async chat(/** @type {any} */ opts) {
      captured.push(opts);
      return okReply('无工具');
    },
  };
  const { msgs, total } = makeLongHistory(3000);
  const budget = 6000;
  const agent = createAgent({
    provider,
    permission: AUTO_PERMISSION,
    io,
    modelName: 'deepseek-v4-flash',
    workingDir: home,
    cfg: { permission: 'auto', contextBudget: budget, autoCompact: false, presetTools: [] },
  });
  await agent.runTurn(msgs.map((m) => ({ ...m })));
  assert.equal(captured[0].tools.length, 0, 'presetTools:[] → 请求不得带 tools');
  const sentTokens = captured[0].messages.reduce((/** @type {number} */ s, /** @type {any} */ m) => s + messageTokens(m, counter), 0);
  assert.equal(sentTokens, total, '无 tools 时不得因 toolsTokens 多裁任何消息（token 总量与历史一致）');
  assert.equal(captured[0].messages.length, msgs.length, '无 tools 时消息条数应与旧行为一致（全量保留）');
  assert.equal(io.turnProgress.forecast.promptTokens, total, '无 tools 时 promptTokens 仅消息（行为不变）');
  ok('M-11⑭ 无 tools 行为不变：预算/裁剪/promptTokens 与旧口径逐字一致');
}

// ===========================================================================
// M-12：长回合 assistant/tool 消息增量落盘（agent + 会话文件 + 事件侧车）
// ===========================================================================

/**
 * 模拟 Web handleChat 的落盘流：先把初始（user）消息写入会话，再给 agent 一个
 * createIncrementalMessageCommitter 的钩子；回合结束后按 cursor 幂等补 tail。
 */
function makeWebLikePersistence(/** @type {string} */ sessionFile, /** @type {any[]} */ initialMessages) {
  const cursor = { n: 0 };
  const observed = /** @type {{reason: string, len: number, roles: string[]}[]} */ ([]);
  const order = /** @type {string[]} */ ([]);
  appendMessages(sessionFile, initialMessages);
  cursor.n = initialMessages.length;
  const committer = createIncrementalMessageCommitter(sessionFile, async (_file, fn) => fn(), appendMessages, cursor);
  const hook = async (/** @type {any[]} */ messages, /** @type {any} */ info) => {
    observed.push({ reason: String(info?.reason || ''), len: messages.length, roles: messages.map((m) => String(m?.role)) });
    await committer(messages);
    order.push('commit:' + String(info?.reason || ''));
  };
  return { cursor, observed, order, hook, committer };
}

// —— M-12①②③④：多步工具回合的 step 边界提交（含 await 顺序） ——
{
  const home = freshHome('m12-boundary');
  const s = createSession(home);
  const messages = [
    { role: 'system', content: '你是 M-12 测试助手' },
    { role: 'user', content: '跑一个工具然后回答' },
  ];
  const flow = makeWebLikePersistence(s.file, messages);
  const order = flow.order;
  let calls = 0;
  const provider = {
    async chat() {
      calls += 1;
      order.push('chat:' + calls);
      if (calls === 1) {
        return { text: '', reasoning: '', toolCalls: [pingCall('m12_call_1')], usage: { prompt_tokens: 10, completion_tokens: 2 }, finish: 'tool_calls' };
      }
      return okReply('多步完成');
    },
  };
  const io = createIO({ quiet: true });
  const agent = createAgent({
    provider,
    permission: AUTO_PERMISSION,
    io,
    modelName: 'deepseek-v4-flash',
    workingDir: home,
    sessionRef: { file: s.file, name: s.name },
    onMessagesCommitted: flow.hook,
    cfg: { permission: 'auto', maxRounds: 1 },
  });
  const r = await agent.runTurn(messages);
  assert.equal(r.text, '多步完成');
  assert.equal(r.status, 'done');
  const reasons = flow.observed.map((o) => o.reason);
  assert.ok(reasons.includes('tool-batch'), `step 边界必须回调 tool-batch（实际 ${JSON.stringify(reasons)}）`);
  assert.ok(reasons.includes('turn-finally'), 'finally 里还必须兜一次 turn-finally');
  ok('M-12① onMessagesCommitted 在 step 边界被调用（tool-batch + turn-finally），并带 step/round/reason');

  const batch = flow.observed.find((o) => o.reason === 'tool-batch');
  assert.ok(batch && batch.roles.includes('assistant') && batch.roles.includes('tool'), 'tool-batch 快照必须已含 assistant 与 tool 消息');
  assert.ok(order.indexOf('commit:tool-batch') >= 0 && order.indexOf('chat:2') > order.indexOf('commit:tool-batch'), '第 2 次模型请求必须发生在 tool-batch 落盘完成之后（钩子被 await）');
  ok('M-12② 钩子在工具批次完成后、下一次模型请求之前被 await（落盘顺序先于继续）');

  const tail = messages.slice(flow.cursor.n);
  if (tail.length) appendMessages(s.file, tail);
  const loaded = loadSession(s.file, { eventSource: 'messages' }).messages;
  assert.deepEqual(loaded, messages, '正常回合最终落盘必须与内存消息逐条一致');
  ok('M-12③ 正常回合：step 增量 + 末尾 tail 幂等补齐后，会话文件 === 内存消息（不重不漏）');
}

// —— M-12⑤⑥⑦⑧：第一次工具执行后模拟崩溃（不发 done）→ 已完成的 assistant/tool 已在文件与事件里 ——
let crashSessionFile = '';
let crashMessages = /** @type {any[]} */ ([]);
{
  const home = freshHome('m12-crash');
  const s = createSession(home);
  crashSessionFile = s.file;
  const messages = [
    { role: 'system', content: '你是 M-12 崩溃测试助手' },
    { role: 'user', content: '跑一个工具，然后在第二步崩溃' },
  ];
  crashMessages = messages;
  const flow = makeWebLikePersistence(s.file, messages);
  let calls = 0;
  const provider = {
    async chat() {
      calls += 1;
      if (calls === 1) {
        return { text: '', reasoning: '', toolCalls: [pingCall('m12_crash_call')], usage: { prompt_tokens: 10, completion_tokens: 2 }, finish: 'tool_calls' };
      }
      throw new Error('simulated crash after first tool');
    },
  };
  const io = createIO({ quiet: true });
  const agent = createAgent({
    provider,
    permission: AUTO_PERMISSION,
    io,
    modelName: 'deepseek-v4-flash',
    workingDir: home,
    sessionRef: { file: s.file, name: s.name },
    onMessagesCommitted: flow.hook,
    cfg: { permission: 'auto', maxRounds: 1 },
  });
  await assert.rejects(() => agent.runTurn(messages), /simulated crash after first tool/, '模拟崩溃必须原样抛出');
  // 注意：**不**执行「末尾 tail 追加」——模拟进程在 runTurn 返回前就死了（不发 done）。
  const onDisk = loadSession(s.file, { eventSource: 'messages' }).messages;
  const assistant = onDisk.find((/** @type {any} */ m) => m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length);
  const tool = onDisk.find((/** @type {any} */ m) => m.role === 'tool');
  assert.ok(assistant && assistant.tool_calls[0].id === 'm12_crash_call', '崩溃后会话文件里必须已有 assistant(tool_calls) 消息');
  assert.ok(tool && tool.tool_call_id === 'm12_crash_call', '崩溃后会话文件里必须已有配对的 tool 结果消息');
  assert.ok(String(tool.content).includes('pong'), '已完成的工具结果内容必须在会话文件里（不是占位）');
  assert.equal(assistant.tool_calls.length, tool.tool_call_id ? 1 : 0, 'tool_calls 与 tool 消息必须一一配对（1:1）');
  ok('M-12⑤ 第一次工具执行后模拟崩溃（不发 done）：已完成的 assistant/tool 消息已在会话文件里');

  const evRead = readEvents(eventFileFor(s.file));
  assert.equal(evRead.ok, true, '崩溃后事件侧车必须可读');
  const appended = evRead.events.filter((/** @type {any} */ e) => e.type === 'message.append').map((/** @type {any} */ e) => e.data?.message);
  assert.ok(appended.some((/** @type {any} */ m) => m?.role === 'assistant' && Array.isArray(m.tool_calls)), '事件侧车必须同步写入 assistant(tool_calls) 的 message.append');
  assert.ok(appended.some((/** @type {any} */ m) => m?.role === 'tool' && m?.tool_call_id === 'm12_crash_call'), '事件侧车必须同步写入 tool 的 message.append');
  ok('M-12⑥ 事件与消息同步提交：崩溃前已落盘的 assistant/tool 在 message.append 事件里同样存在');

  const replay = replayToMessages(evRead.events);
  const parity = diffMessages(onDisk, replay);
  assert.equal(parity.ok, true, `崩溃后的会话文件必须能由事件侧车完整重放（${parity.reason || ''}）`);
  ok('M-12⑦ 崩溃后事件重放 === 会话文件（事件与消息同步、可恢复）');
}

// —— M-12⑨⑩：重启恢复 + 正常收尾不重复 ——
{
  const home = process.env.MINGDAO_HOME;
  // 上面崩溃场景的 home 仍是当前 MINGDAO_HOME（freshHome('m12-crash')）
  void home;
  const loaded = loadSession(crashSessionFile, { eventSource: 'messages' }).messages;
  assert.equal(loaded.length, 4, `崩溃后文件应有 4 条消息（system/user/assistant/tool），实际 ${loaded.length}`);
  const resumed = [...loaded.map((m) => ({ ...m })), { role: 'user', content: '继续' }];
  let calls = 0;
  const provider = {
    async chat() {
      calls += 1;
      return okReply('恢复完成');
    },
  };
  const agent = createAgent({
    provider,
    permission: AUTO_PERMISSION,
    io: createIO({ quiet: true }),
    modelName: 'deepseek-v4-flash',
    workingDir: home,
    sessionRef: { file: crashSessionFile, name: path.basename(crashSessionFile) },
    cfg: { permission: 'auto', maxRounds: 1 },
  });
  const r = await agent.runTurn(resumed);
  assert.equal(r.text, '恢复完成', '从崩溃后会话文件恢复出的消息必须能继续跑完回合');
  const beforeTail = loadSession(crashSessionFile, { eventSource: 'messages' }).messages.length;
  appendMessages(crashSessionFile, resumed.slice(beforeTail));
  const finalMsgs = loadSession(crashSessionFile, { eventSource: 'messages' }).messages;
  const asstWithCalls = finalMsgs.filter((/** @type {any} */ m) => m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length);
  const toolMsgs = finalMsgs.filter((/** @type {any} */ m) => m.role === 'tool');
  const finals = finalMsgs.filter((/** @type {any} */ m) => m.role === 'assistant' && m.content === '恢复完成');
  assert.equal(asstWithCalls.length, 1, '恢复后 assistant(tool_calls) 不得重复');
  assert.equal(toolMsgs.length, 1, '恢复后 tool 结果不得重复');
  assert.equal(finals.length, 1, '恢复后最终回答恰好 1 条（不重复）');
  assert.equal(finalMsgs.length, 6, `恢复后会话应 6 条（system/user/assistant/tool/继续的 user/最终 assistant，实际 ${finalMsgs.length}）`);
  ok('M-12⑨ 重启恢复：loadSession 读回崩溃后的工具历史 → 新 agent 继续跑完，不重复任何消息');
}

// —— M-12⑩：正常回合最终落盘幂等（重复补 tail 不增行） ——
{
  const home = freshHome('m12-idempotent');
  const s = createSession(home);
  const messages = [
    { role: 'system', content: '你是 M-12 幂等测试助手' },
    { role: 'user', content: '跑工具' },
  ];
  const flow = makeWebLikePersistence(s.file, messages);
  let calls = 0;
  const provider = {
    async chat() {
      calls += 1;
      if (calls === 1) {
        return { text: '', reasoning: '', toolCalls: [pingCall('m12_idem_call')], usage: { prompt_tokens: 10, completion_tokens: 2 }, finish: 'tool_calls' };
      }
      return okReply('幂等完成');
    },
  };
  const agent = createAgent({
    provider,
    permission: AUTO_PERMISSION,
    io: createIO({ quiet: true }),
    modelName: 'deepseek-v4-flash',
    workingDir: home,
    sessionRef: { file: s.file, name: s.name },
    onMessagesCommitted: flow.hook,
    cfg: { permission: 'auto', maxRounds: 1 },
  });
  await agent.runTurn(messages);
  const tail1 = messages.slice(flow.cursor.n);
  appendMessages(s.file, tail1);
  const after1 = fs.readFileSync(s.file, 'utf8');
  // 再次按 Web 末尾路径补 tail（cursor 已到 messages.length → 空）与再调一次钩子（幂等）
  appendMessages(s.file, messages.slice(flow.cursor.n));
  await flow.hook(messages, { step: 99, round: 0, reason: 'turn-finally' });
  const after2 = fs.readFileSync(s.file, 'utf8');
  assert.equal(after2, after1, '正常回合落盘必须幂等：再补 tail / 再调钩子不得新增任何行');
  const loaded = loadSession(s.file, { eventSource: 'messages' }).messages;
  assert.deepEqual(loaded, messages, '落盘内容 === 内存消息');
  const evRead = readEvents(eventFileFor(s.file));
  assert.equal(evRead.ok, true);
  const parity = diffMessages(loaded, replayToMessages(evRead.events));
  assert.equal(parity.ok, true, `正常回合事件重放必须 === 会话文件（${parity.reason || ''}）`);
  ok('M-12⑩ 正常回合最终落盘幂等：重复补 tail / 重复钩子不增行，事件重放一致');
}

// —— M-12⑪：钩子抛错不改变回合结局（可降级，末尾 tail 仍兜底） ——
{
  const home = freshHome('m12-hook-error');
  const s = createSession(home);
  const messages = [
    { role: 'system', content: '你是 M-12 钩子异常测试助手' },
    { role: 'user', content: '普通回答' },
  ];
  appendMessages(s.file, messages);
  const cursor = { n: messages.length };
  const io = createIO({ quiet: true });
  /** @type {string[]} */
  const logs = [];
  io.print = (/** @type {any} */ t) => logs.push(String(t));
  let hookCalls = 0;
  const agent = createAgent({
    provider: { async chat() { return okReply('钩子坏了也要完成'); } },
    permission: AUTO_PERMISSION,
    io,
    modelName: 'deepseek-v4-flash',
    workingDir: home,
    sessionRef: { file: s.file, name: s.name },
    // 钩子总是抛：agent 必须降级（可见告警）而不是把回合判失败/抛错
    onMessagesCommitted: () => {
      hookCalls += 1;
      throw new Error('disk full (simulated)');
    },
    cfg: { permission: 'auto', maxRounds: 1 },
  });
  const r = await agent.runTurn(messages);
  assert.equal(r.text, '钩子坏了也要完成');
  assert.equal(r.status, 'done', '增量落盘失败不得改变回合结局（最终 tail 会再兜底）');
  assert.ok(hookCalls >= 1, '前置：钩子确实被调用过');
  assert.ok(logs.some((l) => l.includes('消息增量落盘失败')), '钩子失败必须可见告警（不得静默）');
  // 调用方（Web）在 runTurn 之后仍会按 cursor 补 tail：游标没前移 → 最终仍落盘
  const tail = messages.slice(cursor.n);
  appendMessages(s.file, tail);
  const loaded = loadSession(s.file, { eventSource: 'messages' }).messages;
  assert.deepEqual(loaded, messages, '钩子失败后末尾 tail 仍必须把本轮消息补齐');
  ok('M-12⑪ 钩子抛错：可见告警、不改变结局，末尾 tail 仍兜底落盘');
}

// —— M-12⑫：未提供 onMessagesCommitted 时行为不变 ——
{
  const home = freshHome('m12-no-hook');
  const s = createSession(home);
  const messages = [{ role: 'system', content: '系统' }, { role: 'user', content: '你好' }];
  let calls = 0;
  const agent = createAgent({
    provider: {
      async chat() {
        calls += 1;
        return okReply('没有钩子也正常');
      },
    },
    permission: AUTO_PERMISSION,
    io: createIO({ quiet: true }),
    modelName: 'deepseek-v4-flash',
    workingDir: home,
    sessionRef: { file: s.file, name: s.name },
    cfg: { permission: 'auto', maxRounds: 1 },
  });
  const r = await agent.runTurn(messages);
  assert.equal(r.text, '没有钩子也正常');
  assert.equal(r.status, 'done');
  assert.equal(calls, 1);
  ok('M-12⑫ 未提供钩子：agent 行为不变（不要求调用方提供 onMessagesCommitted）');
}

// —— M-12⑬：createIncrementalMessageCommitter 单元（cursor 前移 / 幂等 / 失败不前移） ——
{
  /** @type {any[]} */
  const appended = [];
  const cursor = { n: 0 };
  let lockCalls = 0;
  const lock = async (/** @type {any} */ _file, /** @type {any} */ fn) => {
    lockCalls += 1;
    return fn();
  };
  const commit = createIncrementalMessageCommitter('s.jsonl', lock, (_f, msgs) => appended.push(...msgs), cursor);
  await commit([{ id: 1 }, { id: 2 }]);
  assert.deepEqual(appended.map((m) => m.id), [1, 2], '首次提交应追加 cursor 之后的全部消息');
  assert.equal(cursor.n, 2, '落盘成功后 cursor 必须前移');
  assert.equal(lockCalls, 1, '提交必须走 withSessionLock（同一把会话锁）');
  await commit([{ id: 1 }, { id: 2 }]);
  assert.equal(appended.length, 2, 'cursor 之后没有新消息时不得重复追加（幂等）');
  assert.equal(lockCalls, 1, '空 delta 不应再进锁/写盘');
  await commit([{ id: 1 }, { id: 2 }, { id: 3 }]);
  assert.deepEqual(appended.map((m) => m.id), [1, 2, 3], '新增消息只追加 delta（不重写旧消息）');
  assert.equal(cursor.n, 3);
  ok('M-12⑬ createIncrementalMessageCommitter：只追加 delta、幂等、cursor 前移');

  const cur2 = { n: 0 };
  const bad = createIncrementalMessageCommitter('s.jsonl', async (_f, fn) => fn(), () => {
    throw new Error('disk full');
  }, cur2);
  await assert.rejects(() => bad([{ id: 1 }]), /disk full/, '写盘失败必须把错误抛给调用方（由 agent 可见告警）');
  assert.equal(cur2.n, 0, '写盘失败时 cursor 不得前移（否则消息就永远丢了）');
  ok('M-12⑬b 写盘失败：cursor 不前移，下一轮/末尾 tail 可重试');
}

// —— M-12⑭：中止（aborted）出口同样把已完成的工具消息落盘（finally 兜底） ——
{
  const home = freshHome('m12-abort');
  const s = createSession(home);
  const messages = [
    { role: 'system', content: '你是 M-12 中断测试助手' },
    { role: 'user', content: '跑两个工具，中间中断' },
  ];
  const flow = makeWebLikePersistence(s.file, messages);
  const { io, fire } = interruptibleIO();
  let checked = 0;
  const provider = {
    async chat() {
      return {
        text: '',
        reasoning: '',
        toolCalls: [pingCall('m12_abort_1'), pingCall('m12_abort_2')],
        usage: { prompt_tokens: 10, completion_tokens: 2 },
        finish: 'tool_calls',
      };
    },
  };
  const agent = createAgent({
    provider,
    permission: {
      mode: 'auto',
      async check() {
        checked += 1;
        // v0.16.0 T-0：停止优先——runTool 在 dispatch 前检查实时 signal，SIGINT 后不会再启动工具。
        // 这里在**第二个**工具权限检查时触发中断：第一条工具已真实执行（保留「已执行结果必须落盘」的
        // 回归语义），第二条得到可辨识的 aborted 结果，随后被 finishTurn 补齐/配对落盘。
        if (checked === 2) fire(); // 第二个工具执行前收到 SIGINT（第一条已执行完）
        return true;
      },
    },
    io,
    modelName: 'deepseek-v4-flash',
    workingDir: home,
    sessionRef: { file: s.file, name: s.name },
    onMessagesCommitted: flow.hook,
    cfg: { permission: 'auto', maxRounds: 1 },
  });
  const r = await agent.runTurn(messages);
  assert.equal(r.status, 'aborted', '工具执行期间中断 → 返回值 status=aborted');
  assert.equal(r.aborted, true);
  assert.equal(r.capHit, false);
  assert.equal(r.truncated, false);
  const onDisk = loadSession(s.file, { eventSource: 'messages' }).messages;
  const assistant = onDisk.find((/** @type {any} */ m) => m.role === 'assistant' && Array.isArray(m.tool_calls));
  const tools = onDisk.filter((/** @type {any} */ m) => m.role === 'tool');
  assert.ok(assistant, '中断前已回填的 assistant(tool_calls) 必须在文件里');
  assert.equal(tools.length, 2, '已执行工具的结果 + finishTurn 补齐的未执行占位都必须已落盘（不丢已执行结果）');
  assert.ok(tools.some((/** @type {any} */ m) => String(m.content).includes('pong')), '已执行工具的真实结果必须保留');
  ok('M-12⑭ 工具执行期间中止：已执行结果 + 占位成对落盘（finally 钩子兜底）');
}

// ===========================================================================
// M-13：回合结局统一（返回值 / 账本 / turn.end 三口径一致）
// ===========================================================================

/** 建一个带独立会话 + 带事件侧车的 agent 的公共工具。 */
function m13Agent(
  /** @type {string} */ home,
  /** @type {any} */ provider,
  /** @type {any} */ s,
  /** @type {any} */ cfgExtra = {},
  /** @type {any} */ ioExtra = null
) {
  return createAgent({
    provider,
    permission: AUTO_PERMISSION,
    io: ioExtra || createIO({ quiet: true }),
    modelName: 'deepseek-v4-flash',
    workingDir: home,
    sessionRef: { file: s.file, name: s.name },
    cfg: { permission: 'auto', maxRounds: 1, ...cfgExtra },
  });
}

// —— M-13①：正常收尾 → done（flags 全 false） ——
{
  const home = freshHome('m13-done');
  const s = createSession(home);
  const r = await m13Agent(home, { async chat() { return okReply('正常回答'); } }, s).runTurn([
    { role: 'system', content: '系统' },
    { role: 'user', content: '你好' },
  ]);
  assert.equal(r.text, '正常回答');
  assertOutcomeAgreement('M-13①', r, home, s.file, { status: 'done', capHit: false, truncated: false, aborted: false, stalled: false });
  ok('M-13① 正常收尾：返回值/账本/turn.end 均为 done，flags 一致为 false');
}

// —— M-13②：步数上限（末轮有正文 + tool_calls） → capped + capHit=true ——
{
  const home = freshHome('m13-capped-steps');
  const s = createSession(home);
  const provider = {
    async chat() {
      return { text: '部分正文', reasoning: '', toolCalls: [pingCall('m13_capped_call')], usage: { prompt_tokens: 10, completion_tokens: 2 }, finish: 'tool_calls' };
    },
  };
  const r = await m13Agent(home, provider, s, { maxRounds: 1 }, null).runTurn([{ role: 'system', content: '系统' }, { role: 'user', content: '做任务' }]);
  assertOutcomeAgreement('M-13②', r, home, s.file, { status: 'capped', capHit: true, truncated: false, aborted: false });
  assert.equal(r.text, '部分正文');
  ok('M-13② 步数上限出口：status=capped + capHit=true（return/账本/turn.end 同源）');
}

// —— M-13③：截断续写（finish=length 耗尽空轮） → capped + truncated=true（审计原案） ——
{
  const home = freshHome('m13-truncated');
  const s = createSession(home);
  const provider = { async chat() { return { text: '', reasoning: '', toolCalls: null, usage: {}, finish: 'length' }; } };
  const r = await m13Agent(home, provider, s, { maxEmptyRounds: 1 }).runTurn([{ role: 'system', content: '系统' }, { role: 'user', content: '写长文' }]);
  assertOutcomeAgreement('M-13③', r, home, s.file, { status: 'capped', capHit: false, truncated: true, aborted: false });
  ok('M-13③ 截断续写出口：status=capped + truncated=true + capHit 显式为 false（补上审计点名的 capHit 字段）');
}

// —— M-13④：步数耗尽 → 兜底总结出口（wrap-up） → capped + capHit=true ——
{
  const home = freshHome('m13-wrap');
  const s = createSession(home);
  const provider = {
    async chat(/** @type {any} */ opts) {
      if (!Array.isArray(opts.tools) || opts.tools.length === 0) return okReply('兜底总结正文');
      // 末轮只回 tool_calls（无正文）→ 跳出循环 → 兜底总结
      return { text: '', reasoning: '', toolCalls: [pingCall('m13_wrap_call')], usage: { prompt_tokens: 10, completion_tokens: 2 }, finish: 'tool_calls' };
    },
  };
  const r = await m13Agent(home, provider, s, { maxRounds: 1 }).runTurn([{ role: 'system', content: '系统' }, { role: 'user', content: '做任务' }]);
  assertOutcomeAgreement('M-13④', r, home, s.file, { status: 'capped', capHit: true, truncated: false, aborted: false });
  assert.equal(r.text, '兜底总结正文');
  ok('M-13④ 步数耗尽兜底总结出口：status=capped + capHit=true（wrap-up 分支同源）');
}

// —— M-13⑤：本地 507 内存错误出口 → error（审计点名：旧 return 漏 status） ——
{
  const home = freshHome('m13-507');
  const s = createSession(home);
  const boom = Object.assign(new Error('HTTP 507 insufficient memory'), { status: 507 });
  const r = await m13Agent(home, { async chat() { throw boom; } }, s, { baseUrl: 'https://api.deepseek.com/v1' }).runTurn([
    { role: 'system', content: '系统' },
    { role: 'user', content: '写报告' },
  ]);
  assert.equal(r.text, null);
  assertOutcomeAgreement('M-13⑤', r, home, s.file, { status: 'error', capHit: false, truncated: false, aborted: false });
  ok('M-13⑤ 本地 507/内存错误出口：status=error（旧 return 无 status → 被当 done）');
}

// —— M-13⑥：模型请求抛错（非 507） → 异常出口：turn.end=error 且账本 error ——
{
  const home = freshHome('m13-throw');
  const s = createSession(home);
  let threw = false;
  let r = null;
  try {
    r = await m13Agent(home, { async chat() { throw new Error('provider boom'); } }, s).runTurn([
      { role: 'system', content: '系统' },
      { role: 'user', content: '你好' },
    ]);
  } catch (/** @type {any} */ e) {
    threw = true;
    assert.match(String(e?.message || e), /provider boom/);
  }
  assert.ok(threw, '模型请求抛错必须让 runTurn 异常退出');
  assert.equal(r, null);
  const run = lastRunEnd(home);
  const end = lastTurnEnd(s.file);
  assert.equal(run?.status, 'error', '异常出口账本必须是 error');
  assert.equal(end?.data?.status, 'error', '异常出口 turn.end 必须是 error（不是 done）');
  ok('M-13⑥ 异常出口（provider 抛错）：账本 + turn.end 均为 error（不冒充满分 done）');
}

// —— M-13⑦：费用护栏前置拦截 → blocked（拒绝，不是 done） ——
{
  const home = freshHome('m13-blocked');
  const s = createSession(home);
  const budget = 6000;
  const msgs = [{ role: 'system', content: '你是预算测试助手。' }, { role: 'user', content: '你好' }];
  const msgOnly = msgs.reduce((/** @type {number} */ acc, /** @type {any} */ m) => acc + messageTokens(m, counter), 0);
  const caps = resolveModelCaps({ contextBudget: budget }, 'deepseek-v4-flash');
  const maxOut = Math.min(caps.maxOutputTokens, caps.maxOutputCeiling || Number.MAX_SAFE_INTEGER, Math.max(1024, caps.contextWindow - budget));
  const w = estimateCost('deepseek-v4-flash', msgOnly + bigToolsTokens, maxOut, null, new Date());
  const limit = Math.max(0.001, (w ?? 0) * 0.9); // 今日已用 0 + worst > limit → 预检拦截
  fs.writeFileSync(
    path.join(home, 'config.json'),
    JSON.stringify({ provider: 'deepseek', model: 'deepseek-v4-flash', permission: 'auto', costGuard: { dailyLimitYuan: limit, action: 'block' } })
  );
  let called = 0;
  const r = await m13Agent(
    home,
    { async chat() { called += 1; return okReply('不该被调用'); } },
    s,
    { contextBudget: budget, autoCompact: false, costGuard: { dailyLimitYuan: limit, action: 'block' } }
  ).runTurn(msgs.map((m) => ({ ...m })));
  assert.equal(called, 0, '费用预检拦截必须发生在请求发出前');
  assertOutcomeAgreement('M-13⑦', r, home, s.file, { status: 'blocked', capHit: false, truncated: false, aborted: false });
  ok('M-13⑦ 费用护栏前置拦截：status=blocked（拒绝出口不再被记成 done）');
}

// —— M-13⑧：降级档且已在最便宜模型（already-cheapest） → blocked ——
{
  const home = freshHome('m13-already-cheapest');
  const s = createSession(home);
  fs.writeFileSync(
    path.join(home, 'cache-stats.jsonl'),
    JSON.stringify({ at: Date.now(), model: 'deepseek-v4-flash', prompt: 10, completion: 1, cost: 5, hit: null, miss: null }) + '\n'
  );
  fs.writeFileSync(
    path.join(home, 'config.json'),
    JSON.stringify({ provider: 'deepseek', model: 'deepseek-v4-flash', permission: 'auto', costGuard: { dailyLimitYuan: 1, action: 'downgrade', downgradeModel: 'deepseek-v4-flash' } })
  );
  let called = 0;
  const r = await m13Agent(
    home,
    { async chat() { called += 1; return okReply('不该被调用'); } },
    s,
    { costGuard: { dailyLimitYuan: 1, action: 'downgrade', downgradeModel: 'deepseek-v4-flash' } }
  ).runTurn([{ role: 'system', content: '系统' }, { role: 'user', content: '做任务' }]);
  assert.equal(called, 0, 'already-cheapest 必须暂停执行（不得发请求）');
  assertOutcomeAgreement('M-13⑧', r, home, s.file, { status: 'blocked', capHit: false, truncated: false, aborted: false });
  ok('M-13⑧ 降级档 already-cheapest：status=blocked（拒绝出口与账本/turn.end 一致）');
}

// —— M-13⑨：SIGINT 中止（模型请求期间） → aborted ——
{
  const home = freshHome('m13-aborted');
  const s = createSession(home);
  const { io, fire } = interruptibleIO();
  const r = await m13Agent(
    home,
    { async chat() { fire(); throw new Error('aborted by user'); } },
    s,
    {},
    io
  ).runTurn([{ role: 'system', content: '系统' }, { role: 'user', content: '你好' }]);
  assert.equal(r.aborted, true);
  assertOutcomeAgreement('M-13⑨', r, home, s.file, { status: 'aborted', capHit: false, truncated: false, aborted: true });
  ok('M-13⑨ 用户中断出口：status=aborted，三口径一致');
}

// —— M-13⑩：无进展看门狗 → stalled（不是 done/capped/aborted） ——
{
  const home = freshHome('m13-stalled');
  const s = createSession(home);
  const provider = {
    async chat(/** @type {any} */ opts) {
      return await new Promise((_resolve, reject) => {
        // 看门狗定时器是 unref 的：测试里用非 unref 的 interval 撑住事件循环，等 abort 再清掉。
        const keep = setInterval(() => {}, 200);
        const onAbort = () => {
          clearInterval(keep);
          reject(new Error('aborted by no-progress watchdog'));
        };
        if (opts.signal?.aborted) onAbort();
        else opts.signal?.addEventListener('abort', onAbort, { once: true });
      });
    },
  };
  const r = await m13Agent(home, provider, s, { noProgressTimeoutMs: 1 }).runTurn([
    { role: 'system', content: '系统' },
    { role: 'user', content: '做一件很久都没进展的事' },
  ]);
  assertOutcomeAgreement('M-13⑩', r, home, s.file, { status: 'stalled', capHit: false, truncated: false, aborted: false, stalled: true });
  ok('M-13⑩ 无进展看门狗出口：status=stalled（不是 done/capped/aborted）');
}

// —— M-13⑪：结构守卫——所有 runTurnInner turn 出口都走 settled；runTurn / server 不再按标志猜 status ——
{
  const agentSrc = fs.readFileSync(path.join(srcDir, 'agent.js'), 'utf8');
  // v0.15.0 M-08（agent.js 结构拆分）：runTurn 包装层已抽到 agent-loop.js 的 makeRunTurn，
  // runTurnInner 仍在 agent.js（其 17 个 settled 出口不变）；turn.end status 守卫改扫两个模块。
  const loopSrc = fs.readFileSync(path.join(srcDir, 'agent-loop.js'), 'utf8');
  const innerStart = agentSrc.indexOf('async function runTurnInner(');
  const innerEnd = agentSrc.indexOf('const runTurn = makeRunTurn(', innerStart);
  const innerSrc = agentSrc.slice(innerStart, innerEnd);
  assert.ok(innerStart > 0 && innerEnd > innerStart, '应能定位 runTurnInner 源码区间');
  const settledCount = (innerSrc.match(/return settled\(/g) || []).length;
  assert.equal(settledCount, 17, `runTurnInner 的 17 个 turn 出口必须全部经 settled(outcome) 返回（实际 ${settledCount} 处）`);
  assert.ok(innerSrc.includes("markOutcome('blocked')"), '费用护栏拦截出口必须显式 markOutcome(blocked)');
  assert.equal((innerSrc.match(/return \{/g) || []).length, (innerSrc.match(/return \{ tc,|return \{ text,|return \{ text: fixed|return \{ text: blocked/g) || []).length,
    'runTurnInner 内不得残留未经 settled(...) 的 turn 级 return { ... }（仅允许嵌套 helper 的 {tc}/{text} 返回）');
  assert.ok(!/status: r\?\.stalled \? 'stalled'/.test(agentSrc + loopSrc), 'runTurn 不得再按 r.stalled/r.capHit 标志猜 turn.end status');
  assert.ok((agentSrc + loopSrc).includes("status: String(r?.status || 'done')"), 'turn.end 的 status 必须直接取 r.status');
  ok('M-13⑪ 结构守卫：runTurnInner 全部 17 个出口经 settled(outcome)；runTurn 的 turn.end 直接取 r.status');

  const serverSrc = fs.readFileSync(path.join(srcDir, 'web', 'server.js'), 'utf8');
  assert.ok(serverSrc.includes('entry.status = String(r.status || \'done\')'), 'Web 任务条目 status 必须取 r.status（与返回值/账本/事件同源）');
  assert.ok(serverSrc.includes('ok: true, status: r.status,'), 'Web done SSE 帧必须下发 status（前端/诊断可据同一来源判断结局）');
  assert.ok(serverSrc.includes('onMessagesCommitted: createIncrementalMessageCommitter('), 'Web /api/chat 必须接入 M-12 增量提交钩子');
  assert.ok(serverSrc.includes('messages.slice(persisted.n)'), 'Web 末尾 tail 必须与增量提交共用同一 cursor（幂等）');
  assert.ok(serverSrc.includes('persisted.n = msgs.length'), 'onCompact 重写后必须同步 cursor（否则会重复/漏写）');
  ok('M-13⑫ 结构守卫：Web task status/done.status 取 r.status；/api/chat 接线 onMessagesCommitted 且 cursor 共用');
}

// ===========================================================================
// M-12⑮：Web 端到端（真实 HTTP + 注入 provider 的 mock 上游）——第一次工具执行后
//        第二轮请求挂起期间，会话文件里必须已有 assistant/tool；完成后不重复。
// ===========================================================================
{
if (process.env.MDH_SKIP_WEB_OUTCOME !== '1') {
  const home = freshHome('m12-web');
  /** @type {any} */ let resolveSecond = null;
  const secondArrived = new Promise((r) => (resolveSecond = r));
  /** @type {any} */ let releaseSecond = null;
  const releaseGate = new Promise((r) => (releaseSecond = r));
  let mainCalls = 0;
  const mock = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      /** @type {any} */
      let parsed = {};
      try {
        parsed = JSON.parse(body);
      } catch {}
      const sse = (/** @type {any} */ payload) => {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
        res.end('data: [DONE]\n\n');
      };
      const tools = Array.isArray(parsed.tools) ? parsed.tools : [];
      const sys = String(parsed.messages?.[0]?.content || '');
      // runWebServer 启动预热会对本地端点点名做一次工具预检（mingdao_probe）：应答它，但不计入主回合请求。
      if (sys.includes('mingdao_probe')) {
        return sse({
          choices: [
            {
              delta: {
                tool_calls: [{ index: 0, id: 'probe_call', type: 'function', function: { name: 'mingdao_probe', arguments: '{"v":1}' } }],
                finish_reason: 'tool_calls',
              },
            },
          ],
          usage: { prompt_tokens: 5, completion_tokens: 2 },
        });
      }
      if (!tools.length) {
        // 摘要/辅助请求（本场景应没有；给了兜底）
        return sse({ choices: [{ delta: { content: '摘要' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 2 } });
      }
      mainCalls += 1;
      if (mainCalls === 1) {
        return sse({
          choices: [
            {
              delta: {
                tool_calls: [{ index: 0, id: 'web_m12_call', type: 'function', function: { name: 'budget_ping', arguments: '{}' } }],
                finish_reason: 'tool_calls',
              },
            },
          ],
          usage: { prompt_tokens: 20, completion_tokens: 5 },
        });
      }
      // 第二轮：先挂起，等测试确认会话文件里已有 assistant/tool 再放行
      resolveSecond();
      releaseGate.then(() =>
        sse({ choices: [{ delta: { content: '网页最终回答' }, finish_reason: 'stop' }], usage: { prompt_tokens: 30, completion_tokens: 6 } })
      );
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const mockPort = mock.address().port;
  fs.writeFileSync(
    path.join(home, 'config.json'),
    JSON.stringify({
      provider: 'custom',
      model: 'test-model',
      baseUrl: `http://127.0.0.1:${mockPort}/v1`,
      permission: 'auto',
      contextBudget: 32000,
    })
  );
  fs.writeFileSync(path.join(home, 'credentials.json'), JSON.stringify({ custom: 'sk-test-' + 'x'.repeat(20) }), { mode: 0o600 });
  const srv = await runWebServer({ host: '127.0.0.1', port: 0, authToken: null });
  if (!srv.listening) await new Promise((r) => srv.once('listening', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const resp = await fetch(base + '/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: '跑一个预算工具然后回答' }),
    });
    assert.equal(resp.status, 200, 'chat 应返回 200');
    await Promise.race([
      secondArrived,
      new Promise((_r, rej) => setTimeout(() => rej(new Error('等待第二轮模型请求超时（10s）')), 10000)),
    ]);
    // 此时：第一次工具已执行，第二轮模型请求已到、被挂起（还没发 done）
    const sessDir = path.join(home, 'sessions');
    const sessName = fs.readdirSync(sessDir).find((n) => n.endsWith('.jsonl') && !n.includes('.events.'));
    assert.ok(sessName, '应已创建会话文件');
    const mid = loadSession(path.join(sessDir, sessName), { eventSource: 'messages' }).messages;
    assert.ok(mid.some((/** @type {any} */ m) => m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length), 'Web 端到端：第一次工具执行后，会话文件里必须已有 assistant(tool_calls)（旧实现要等 runTurn 返回才写）');
    assert.ok(mid.some((/** @type {any} */ m) => m.role === 'tool' && m.tool_call_id === 'web_m12_call'), 'Web 端到端：第一次工具执行后，会话文件里必须已有 tool 结果');
    ok('M-12⑮ Web 端到端：第一次工具执行后（done 之前）会话文件已有 assistant/tool —— 崩溃不再丢整轮工具历史');

    releaseSecond();
    const raw = await resp.text();
    /** @type {any[]} */
    const events = [];
    for (const line of raw.split('\n')) {
      const t = line.trim();
      if (!t.startsWith('data:')) continue;
      try {
        events.push(JSON.parse(t.slice(5)));
      } catch {}
    }
    const done = events.find((e) => e.type === 'done');
    assert.ok(done, 'SSE 必须有 done 事件');
    assert.equal(done.status, 'done', 'Web done 帧必须带统一 status（来自 r.status）');
    // 新会话完成后会自动改名（自动标题）→ 以 done.session 为准读最终会话文件
    const finalSessName = String(done.session || sessName);
    const after = loadSession(path.join(sessDir, finalSessName), { eventSource: 'messages' }).messages;
    const asstCalls = after.filter((/** @type {any} */ m) => m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length);
    const tools = after.filter((/** @type {any} */ m) => m.role === 'tool');
    const finals = after.filter((/** @type {any} */ m) => m.role === 'assistant' && m.content === '网页最终回答');
    assert.equal(asstCalls.length, 1, 'Web 端到端：assistant(tool_calls) 恰好 1 条（增量提交 + 末尾 tail 不重复）');
    assert.equal(tools.length, 1, 'Web 端到端：tool 结果恰好 1 条（不重复）');
    assert.equal(finals.length, 1, 'Web 端到端：最终回答恰好 1 条（不重复）');
    ok('M-12⑯ Web 端到端：正常收尾后会话文件不重复（增量提交 + 末尾 tail 幂等），done.status=done');
  } finally {
    releaseSecond?.();
    try {
      srv.closeAllConnections?.();
      srv.close();
    } catch {}
    try {
      mock.closeAllConnections?.();
      mock.close();
    } catch {}
  }
}

}

// 清理（尽力而为）
try {
  process.env.MINGDAO_HOME = baseHome;
  fs.rmSync(baseHome, { recursive: true, force: true });
} catch {}

console.log(`\nagent-budget-outcome：${passed} 项全部通过`);
