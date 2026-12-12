// Provider / 应用协议 / CLI 审计修复回归（v0.11.0 patch，2026-12）。
//
// 本套件只覆盖**审计 PoC 复现过的那几条**（每条都能把修复改回缺陷后当场红）：
//   ① 应用协议 usage 合并：message_delta 整体覆盖 message_start → input/cache 丢失（账本 prompt=0）；
//   ② 应用模式 usage=null：不记账（连「用量未知」都没有）→ 日费用护栏静默失明；
//   ③ openai-compatible 坏帧：badFrames 无人消费 → 半截回答判成功；
//   ④ openai-compatible sawFrame 只在完整行置位 → 末帧不带换行断流时重发非幂等 POST（重复计费）；
//   ⑤ model-discovery：已连通但样本不可判定要判 'inconclusive'（按成功 TTL 缓存），不得写成 'unreachable'；
//   ⑥ CLI 应用根地址单一来源：`.../anthropic/v1` 不得被拼成 `/anthropic/anthropic/v1/messages`；
//   ⑦ CLI 退出码：truncated/capHit/aborted 都要非零（含结构守卫：三者在同一判据里）；
//   ⑧ 命令层输出净化：schedule 打印的外部内容不得原样直通终端（OSC 52/CSI）；
//   ⑨ `--format json` 收尾静默 + sync stdin EOF 显式失败（不再悬空/exit 0）；
//   ⑩ schedule.parseAt 范围校验 + hasAfter 只认非空依赖（--at 缺值不得"立即执行"）。
//
// 运行：node test/provider-cli-hardening.js（全程假 fetch / 临时 MINGDAO_HOME，不产生真实费用）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const load = (/** @type {string} */ rel) => import(pathToFileURL(path.join(srcDir, rel)).href);
const enc = new TextEncoder();

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-provider-cli-'));
process.env.MINGDAO_HOME = tmpHome;

let passed = 0;
function ok(/** @type {string} */ name) {
  passed += 1;
  console.log(`  ✓ ${name}`);
}

function cleanup() {
  try { fs.rmSync(tmpHome, { recursive: true, force: true }); } catch {}
}

/** 把帧数组编码成 SSE（与官方形状一致）。 */
function sseText(/** @type {any[]} */ frames) {
  return frames.map((f) => `event: ${f.type}\ndata: ${JSON.stringify(f)}\n\n`).join('');
}
function bodyStream(/** @type {string} */ text) {
  return new ReadableStream({
    start(c) {
      c.enqueue(enc.encode(text));
      c.close();
    },
  });
}

// ---------------------------------------------------------------------------
// ① 应用协议 usage 合并（P0）
// ---------------------------------------------------------------------------
{
  const { streamAppChat } = await load('deepseek-app.js');
  const { appUsageToCost } = await load('app-protocol.js');
  const body = sseText([
    { type: 'message_start', message: { usage: { input_tokens: 12000, cache_read_input_tokens: 10000, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '答' } },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 500 } },
    { type: 'message_stop' },
  ]);
  const r = await streamAppChat({
    baseUrl: 'https://api.deepseek.com',
    apiKey: 'k',
    messages: [{ role: 'user', content: 'q' }],
    fetchImpl: async () =>
      new Response(bodyStream(body), { status: 200, headers: { 'Content-Type': 'text/event-stream' } }),
  });
  assert.equal(r.ok, true);
  assert.deepEqual(
    r.usage,
    { input_tokens: 12000, cache_read_input_tokens: 10000, output_tokens: 500 },
    'message_delta 必须**合并**进 message_start 的 usage（整体覆盖会把 input/cache 丢掉）',
  );
  const cost = appUsageToCost(r.usage);
  assert.equal(cost?.prompt_tokens, 22000, '账本 prompt = input 12000 + cache_read 10000（旧实现是 0，护栏恒放行）');
  assert.equal(cost?.completion_tokens, 500, 'output 侧以 message_delta 的累计值为准');
  assert.equal(cost?.prompt_cache_hit_tokens, 10000);
  ok('① usage 合并：input=12000/cache=10000 + output=500 → prompt=22000 / completion=500（旧实现 prompt=0）');
}

// ---------------------------------------------------------------------------
// ② 应用模式 usage=null 也要落一条「用量未知」（P1）
// ---------------------------------------------------------------------------
{
  const { handleApp } = await load('commands/app.js');
  /** @type {any[]} */
  const calls = [];
  const out = { write() {}, print() {} };
  const ret = await handleApp('app', ['问一句'], {
    cfg: { provider: 'deepseek', model: 'deepseek-flash' },
    resolveProviderConfig: () => ({ baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-test' }),
    out,
    streamAppChat: async () => ({
      ok: true,
      text: '答',
      thinking: '',
      title: '',
      searches: [],
      citations: [],
      fetches: [],
      usage: null,
      stopReason: 'end_turn',
    }),
    recordUsage: (/** @type {any} */ model, /** @type {any} */ usage, /** @type {any} */ perf) => {
      calls.push({ model, usage, perf });
      return { ok: true };
    },
  });
  assert.equal(ret, true);
  assert.equal(calls.length, 1, 'usage 缺失的真实调用必须仍然入账（旧实现直接 return，账本里完全没有这次调用）');
  assert.equal(calls[0].model, 'deepseek-flash');
  assert.deepEqual(calls[0].usage, {}, 'usage 归一失败时记空用量（不是假造成 0 token 的有价记录）');
  assert.equal(calls[0].perf?.usageUnknown, true, '必须显式 usageUnknown:true——todayCost 才会汇总出「今日 N 次用量未知」');
  assert.equal(Number(calls[0].perf?.requestStartAt) > 0, true, '仍要带请求发起时刻（峰谷价锚点）');
  ok('② 应用模式 usage=null：照记一条 usageUnknown（不再让这次调用在账本里消失）');
}

// ---------------------------------------------------------------------------
// ③ 坏帧必须有消费者：badFrames>0 → truncated（P1）
// ---------------------------------------------------------------------------
{
  const { parseStream } = await load('providers/openai-compatible.js');
  const warns = [];
  const oldWarn = console.warn;
  console.warn = (/** @type {any[]} */ ...args) => warns.push(args.map(String).join(' '));
  /** @type {any} */
  let r;
  try {
    r = await parseStream(
      bodyStream(
        'data: {"choices":[{"delta":{"content":"前半段"}}]}\n\n' +
          'data: {"choices":[{"delta":{"content":"被坏帧吞掉的正文"}}\n\n' + // 截断的 JSON = 坏帧
          'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n' +
          'data: [DONE]\n\n',
      ),
      null,
    );
  } finally {
    console.warn = oldWarn;
  }
  assert.equal(r.badFrames, 1, '坏帧必须计数');
  assert.equal(r.truncated, true, '坏帧意味着内容已确认丢失 → 必须 truncated（否则半截回答被判成功）');
  assert.equal(r.finish, 'stop', 'finish 仍是网关给的 stop（判据不能被改写，只是结论要如实标截断）');
  assert.equal(warns.length, 1, '坏帧仍只 warn 一次（可见但不刷屏）');
  ok('③ 坏帧：badFrames=1 且 truncated=true（半截回答不再判成功）');
}

// ---------------------------------------------------------------------------
// ④ sawFrame 收到字节即置位：末帧不带换行就断流，不得重发 POST（P2）
// ---------------------------------------------------------------------------
{
  const { createProvider } = await load('providers/index.js');
  const realFetch = globalThis.fetch;
  try {
    // ① 首帧已吐字节（无换行）后 ECONNRESET：只能发 1 次请求（旧实现会重发非幂等 POST）
    {
      let n = 0;
      // @ts-ignore 测试注入
      globalThis.fetch = async () => {
        n += 1;
        if (n > 1) {
          // 若真的重试了，第二次给出"成功"响应——旧实现会静默返回它（重复计费的直接证据）
          return new Response(bodyStream('data: {"choices":[{"delta":{"content":"第二次"}}]}\n\ndata: [DONE]\n\n'), {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' },
          });
        }
        let pulled = 0;
        return new Response(
          new ReadableStream({
            pull(c) {
              pulled += 1;
              if (pulled === 1) {
                c.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"上游已生成这一段"}}]')); // 无 \n
                return;
              }
              c.error(new Error('read ECONNRESET'));
            },
          }),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
        );
      };
      const provider = await createProvider(
        { provider: 'deepseek', baseUrl: 'https://api.invalid/v1', apiKey: 'k' },
        'deepseek-flash',
        { retries: 1 },
      );
      let err = null;
      try {
        await provider.chat({ model: 'deepseek-flash', messages: [{ role: 'user', content: 'q' }] });
      } catch (e) {
        err = e;
      }
      assert.equal(n, 1, '收到过字节就说明上游已受理并可能已计费 → 绝不能再发一次 POST（实际发了 ' + n + ' 次）');
      assert.ok(err, '首帧已到达后断流必须把错误交回调用方，而不是悄悄用第二次请求的结果顶替');
    }
    // ② 对照：一个字节都没收到时的瞬态错误仍必须重试（修复不能把重试整条关掉）
    {
      let n = 0;
      // @ts-ignore 测试注入
      globalThis.fetch = async () => {
        n += 1;
        if (n === 1) throw new Error('read ECONNRESET');
        return new Response(bodyStream('data: {"choices":[{"delta":{"content":"重试成功"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'), {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      };
      const provider = await createProvider(
        { provider: 'deepseek', baseUrl: 'https://api.invalid/v1', apiKey: 'k' },
        'deepseek-flash',
        { retries: 1 },
      );
      const r = await provider.chat({ model: 'deepseek-flash', messages: [{ role: 'user', content: 'q' }] });
      assert.equal(n, 2, '未收到任何字节的瞬态错误仍要重试（有界 1 次）');
      assert.equal(r.text, '重试成功');
    }
  } finally {
    globalThis.fetch = realFetch;
  }
  ok('④ sawFrame 收到字节即置位：首帧无换行断流 → 1 次请求；零字节瞬态仍重试');
}

// ---------------------------------------------------------------------------
// ⑤ model-discovery：已连通但样本不可判定 → 'inconclusive'，按成功 TTL 缓存
// ---------------------------------------------------------------------------
{
  const M = await load('model-discovery.js');
  assert.equal(M.probeVerdictFailed({ state: 'inconclusive' }), false, 'inconclusive 是「结论」不是「失败结论」');
  assert.equal(M.probeVerdictFailed({ state: 'unreachable' }), true);
  const fiveMinAgo = Date.now() - 5 * 60 * 1000;
  assert.equal(
    M.probeMemoUsable({ at: fiveMinAgo, value: { state: 'inconclusive' } }),
    true,
    '已连通但不可判定的结论必须按成功 TTL（10 分钟）缓存；写成 unreachable 会 60s 失效 → 每回合重探',
  );
  assert.equal(M.probeMemoUsable({ at: fiveMinAgo, value: { state: 'unreachable' } }), false, '真正没打通仍只缓存 60s（失败可瞬时恢复）');

  const mkRes = (/** @type {any} */ { frames }) => ({
    ok: true,
    status: 200,
    json: async () => null,
    text: async () => '',
    body: {
      getReader() {
        let i = 0;
        return {
          async read() {
            if (i >= frames.length) return { done: true, value: undefined };
            return { done: false, value: enc.encode(frames[i++]) };
          },
          cancel() {},
        };
      },
    },
  });
  const truncated = { choices: [{ index: 0, delta: { reasoning_content: '我先想想…' }, finish_reason: null }], model: 'local-x' };
  const finishLen = { choices: [{ index: 0, delta: {}, finish_reason: 'length' }] };
  const frames = [truncated, finishLen].map((o) => `data: ${JSON.stringify(o)}\n\n`).concat(['data: [DONE]\n\n']);
  const cfgProbe = { model: 'local-x', customModels: { 'local-x': { label: '本地部署', baseUrl: 'http://127.0.0.1:60091/v1' } } };
  // attemptMs/budgetMs 放大：并发跑变异/其它套件时机器负载高，1.5s 单次尝试会把"立即返回"的桩读成超时（假红）。
  const p = await M.probeEndpoint(cfgProbe, 'local-x', {
    fetchImpl: async () => mkRes({ frames }),
    force: true,
    persist: false,
    attemptMs: 8000,
    budgetMs: 180000,
  });
  assert.equal(p.toolState, 'unknown', '被 max_tokens 截断的样本不能当结论');
  assert.equal(p.state, 'inconclusive', `已连通但样本不可判定必须判 inconclusive（实际 ${p.state}）——不得写成 unreachable`);

  // 边界：HTTP 头已回、但**每一次尝试都失败**（读流抛错）不是"样本不可判定"，仍须判 unreachable
  // （否则会被按成功 TTL 缓存 10 分钟，而它其实连一个结论都没拿到）。
  const allFailed = () => ({
    ok: true,
    status: 200,
    text: async () => '',
    body: { getReader() { throw new Error('no reader'); } },
  });
  const q = await M.probeEndpoint(
    { model: 'cloud-inconclusive-edge', customModels: { 'cloud-inconclusive-edge': { baseUrl: 'http://127.0.0.1:1/v1' } } },
    'cloud-inconclusive-edge',
    { fetchImpl: allFailed, force: true, persist: false, timeoutMs: 1500, attemptMs: 300 },
  );
  assert.equal(q.state, 'unreachable', `已连通但每一次尝试都失败仍判 unreachable（实际 ${q.state}）——它不是"样本不可判定"`);
  assert.equal(M.probeVerdictFailed(q), true, '全失败的结论必须按失败结论保鲜（60s），不能按成功 TTL 缓存');
  ok('⑤ 预检 inconclusive 态：已连通 + 样本不可判定 → 按成功 TTL 缓存（不再 60s 重探）');
}

// ---------------------------------------------------------------------------
// ⑥ CLI 应用根地址：单一来源 apiRoot()，不得双拼 /anthropic
// ---------------------------------------------------------------------------
{
  const { normalizeAppBaseUrl, handleApp } = await load('commands/app.js');
  const { apiRoot } = await load('deepseek-app.js');
  for (const input of [
    'https://api.deepseek.com/v1',
    'https://api.deepseek.com/anthropic/v1',
    'https://gw.example.com//anthropic/v1/',
    'https://api.deepseek.com',
    '',
  ]) {
    assert.equal(normalizeAppBaseUrl(input), apiRoot(input), `CLI 归一必须复用 apiRoot()（单一来源）：${input}`);
  }
  assert.equal(apiRoot(normalizeAppBaseUrl('https://api.deepseek.com/anthropic/v1')), 'https://api.deepseek.com');
  assert.equal(
    `${apiRoot(normalizeAppBaseUrl('https://api.deepseek.com/anthropic/v1'))}/anthropic/v1/messages`,
    'https://api.deepseek.com/anthropic/v1/messages',
    '不得拼成 /anthropic/anthropic/v1/messages',
  );
  /** @type {any} */
  let seen = null;
  const ret = await handleApp('app', ['问'], {
    cfg: { provider: 'deepseek', model: 'deepseek-flash' },
    resolveProviderConfig: () => ({ baseUrl: 'https://api.deepseek.com/anthropic/v1', apiKey: 'sk-test' }),
    out: { write() {}, print() {} },
    streamAppChat: async (/** @type {any} */ opts) => {
      seen = opts;
      return { ok: true, text: '答', thinking: '', title: '', searches: [], citations: [], fetches: [], usage: null, stopReason: 'end_turn' };
    },
    recordUsage: () => ({ ok: true }),
    checkCostGuard: () => null,
  });
  assert.equal(ret, true);
  assert.equal(seen.baseUrl, 'https://api.deepseek.com', 'CLI 传给 streamAppChat 的必须是单次归一后的 API 根');
  ok('⑥ CLI 应用根地址复用 apiRoot()：anthropic/v1 不再双拼（PoC 的 404 URL 消失）');
}

// ---------------------------------------------------------------------------
// ⑦ CLI 退出码：truncated / capHit / aborted 都要非零
// ---------------------------------------------------------------------------
{
  // 结构守卫：三者必须在**同一判据**里（json 与文本两个分支），变异回旧实现立刻红。
  const cliSrc = fs.readFileSync(path.join(srcDir, 'cli.js'), 'utf8');
  const hits = cliSrc.match(/process\.exitCode = res\.truncated \|\| res\.capHit \|\| res\.aborted \? 1 : 0;/g) || [];
  assert.equal(hits.length, 2, `文本与 --format json 两个分支都必须计入 truncated/capHit/aborted（实际 ${hits.length} 处）——否则脚本看到 0`);

  // 行为守卫：本地假服务回 finish_reason='length' → 进程退出码必须 1（--format json 的 JSON 仍可解析）。
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      let parsed = /** @type {any} */ ({});
      try { parsed = JSON.parse(body); } catch {}
      const hasTools = Array.isArray(parsed?.tools) && parsed.tools.length > 0;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      // 带工具的对话请求：finish_reason=length（截断）；标题/记忆等辅助请求：正常 stop。
      res.write(
        `data: ${JSON.stringify({
          choices: [{ delta: { content: hasTools ? '半截回答' : '标题' }, finish_reason: hasTools ? 'length' : 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 2 },
        })}\n\n`,
      );
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = /** @type {any} */ (server.address()).port;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-exitcode-'));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-exitcode-work-'));
  fs.writeFileSync(
    path.join(home, 'config.json'),
    JSON.stringify({ provider: 'custom', model: 'test-model', baseUrl: `http://127.0.0.1:${port}/v1`, permission: 'auto', contextBudget: 32000 }),
  );
  fs.writeFileSync(path.join(home, 'credentials.json'), JSON.stringify({ custom: 'sk-test-' + 'x'.repeat(20) }), { mode: 0o600 });
  const runCli = (/** @type {string[]} */ args) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(srcDir, 'cli.js'), ...args], {
        cwd: work,
        env: { ...process.env, MINGDAO_HOME: home },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let out = '';
      let err = '';
      child.stdout.on('data', (d) => (out += d));
      child.stderr.on('data', (d) => (err += d));
      const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 60000);
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code, out, err });
      });
    });
  try {
    const json = await runCli(['--format', 'json', '生成内容']);
    assert.equal(json.code, 1, `finish=length 的回合必须以非零退出（json 分支；stderr=${json.err.slice(0, 200)}）`);
    const payload = JSON.parse(json.out.trim().split('\n').filter(Boolean).pop() || '{}');
    assert.equal(payload.truncated, true, 'JSON 里 truncated 必须为 true');
    const text = await runCli(['生成内容']);
    assert.equal(text.code, 1, 'finish=length 的回合必须以非零退出（文本分支）');
  } finally {
    server.close();
    try { fs.rmSync(home, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(work, { recursive: true, force: true }); } catch {}
  }
  ok('⑦ CLI 退出码：truncated 行为级退 1（文本 + json 两分支）；capHit/aborted 在同一判据里（结构守卫）');
}

// ---------------------------------------------------------------------------
// ⑧ 命令层输出净化：schedule list 打印的外部内容不得原样直通终端
// ---------------------------------------------------------------------------
{
  const { writeSchedule } = await load('schedule.js');
  const { handleSchedule } = await load('commands/schedule.js');
  const evil = '任务名\x1b]52;c;ZXZpbA==\x07\x1b[2J伪造界面';
  writeSchedule(tmpHome, {
    id: 'scpoc1',
    status: 'pending',
    question: evil,
    interval: 3600000,
    anchor: null,
    after: [],
    permission: null,
    model: null,
    cwd: tmpHome,
    nextRunAt: Date.now() + 3600000,
    lastRunAt: null,
    lastTaskId: null,
    runs: 0,
    pid: null,
    createdAt: Date.now(),
    note: '',
  });
  const lines = [];
  const oldLog = console.log;
  console.log = (/** @type {any[]} */ ...args) => lines.push(args.map((a) => String(a)).join(' '));
  try {
    await handleSchedule('schedule', ['list']);
  } finally {
    console.log = oldLog;
  }
  const printed = lines.join('\n');
  assert.ok(printed.includes('调度队列'), 'schedule list 必须真的打印了队列（空守卫不算通过）');
  assert.ok(!printed.includes('\x1b]'), 'OSC 序列必须被剥掉（否则可写剪贴板/改窗口标题）');
  assert.ok(!printed.includes('52;c;'), 'OSC 52 载荷必须消失');
  assert.ok(!/\x1b\[2J/.test(printed), '清屏 CSI 不得由外部内容带入（tasks watch 的清屏是本进程常量，走 rawLog）');

  // 结构守卫：命令层 7 个会打印外部内容的文件必须都走 safeLog（直接 console.log 只剩 helper 本身）。
  const files = ['desktop', 'pack', 'schedule', 'skill', 'sync', 'update', 'workspace'];
  for (const name of files) {
    const src = fs.readFileSync(path.join(srcDir, 'commands', name + '.js'), 'utf8');
    assert.ok(src.includes('const safeLog ='), `src/commands/${name}.js 必须走 safeLog`);
    const bare = src.split('\n').filter((l) => l.includes('console.log(') && !l.includes('const safeLog') && !l.includes('const rawLog'));
    assert.equal(bare.length, 0, `src/commands/${name}.js 仍有 ${bare.length} 处 console.log 绕过净化`);
  }
  ok('⑧ 命令层净化：schedule list 的 OSC/CSI 被剥掉；7 个命令文件统一 safeLog');
}

// ---------------------------------------------------------------------------
// ⑨ finalizeSession：jsonMode 静默 / 有 io 走 io.print / 无 io 回退也要净化
// ---------------------------------------------------------------------------
{
  const { finalizeSession } = await load('memory.js');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-mem-proj-'));
  const evilLine = '项目规则\x1b]52;c;ZXZpbA==\x07 不要用 npm';
  const provider = {
    name: 'deepseek',
    async chat() {
      return { text: JSON.stringify({ items: [evilLine] }), usage: null };
    },
  };
  const cfg = { model: 'deepseek-v4-flash', autoMemory: false };
  const messages = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'q' },
    { role: 'tool', content: 'ok' },
  ];
  // ① jsonMode：stdout 必须一个字节都不多（否则 --format json 不可解析）
  {
    const oldLog = console.log;
    let leaked = '';
    console.log = (/** @type {any[]} */ ...args) => { leaked += args.map(String).join(' ') + '\n'; };
    try {
      await finalizeSession({ cfg, provider, model: 'deepseek-v4-flash', home: tmpHome, workingDir: work, messages, turns: 1, lastText: 'ok', jsonMode: true });
    } finally {
      console.log = oldLog;
    }
    assert.equal(leaked, '', '--format json 时项目记忆提示必须完全静默（stdout 只能有唯一一行 JSON）');
  }
  // ② 有 io：走 io.print（cli.js 的出口，本身带 sanitizeKeepingSgr）
  {
    /** @type {string[]} */
    const printed = [];
    await finalizeSession({
      cfg,
      provider,
      model: 'deepseek-v4-flash',
      home: tmpHome,
      workingDir: work,
      messages,
      turns: 1,
      lastText: 'ok',
      io: { print: (/** @type {string} */ t) => printed.push(String(t)) },
    });
    assert.ok(printed.some((t) => t.includes('项目记忆')), '非 json 模式必须把「写了什么」告诉用户');
  }
  // ③ 无 io（WebUI 收尾）：回退 console.log 也必须先净化
  {
    const oldLog = console.log;
    let out = '';
    console.log = (/** @type {any[]} */ ...args) => { out += args.map(String).join(' ') + '\n'; };
    try {
      await finalizeSession({ cfg, provider, model: 'deepseek-v4-flash', home: tmpHome, workingDir: work, messages, turns: 1, lastText: 'ok' });
    } finally {
      console.log = oldLog;
    }
    assert.ok(out.includes('项目记忆'), '无 io 的调用方仍应看到提示');
    assert.ok(!out.includes('\x1b]'), '无 io 回退路径也必须净化（记忆条目是模型产出 = 外部内容）');
  }
  try { fs.rmSync(work, { recursive: true, force: true }); } catch {}
  ok('⑨ finalizeSession：jsonMode 静默 / io.print 出口 / 无 io 回退净化');
}

// ---------------------------------------------------------------------------
// ⑩ sync stdin EOF：隐藏提问不得悬空、退出码必须非零
// ---------------------------------------------------------------------------
{
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-sync-eof-'));
  const child = spawn(process.execPath, [path.join(srcDir, 'cli.js'), 'sync', 'login', 'someuser', 'http://127.0.0.1:9'], {
    env: { ...process.env, MINGDAO_HOME: home },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdin.end(); // stdin EOF：旧实现会永远 pending（空转 exit 0）
  const result = await new Promise((resolve) => {
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 15000);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out, err });
    });
  });
  try { fs.rmSync(home, { recursive: true, force: true }); } catch {}
  assert.notEqual(result.code, 0, `stdin EOF 时不得 exit 0 空转（实际 code=${result.code}，out=${JSON.stringify(result.out).slice(0, 160)}）`);
  assert.match(result.out + result.err, /输入已结束|未输入密码/, '必须给出可见错误（隐藏提问不能悬空）');
  ok('⑩ sync login + stdin EOF：显式报错并退非零（不再悬空/exit 0）');
}

// ---------------------------------------------------------------------------
// ⑪ schedule.parseAt 范围校验 + hasAfter 只认非空依赖
//
// v0.11.1（上版遗留 P2）：越界必须**报错（parseAt 返回 null → 命令层非零退出）**，不得静默
// 四舍五入/归一。旧 PoC：'99:99' → Date.setHours 归一成 +81h 之类的"明天"；'09:60' → 静默变
// 10:00；'24:00' → 次日 00:00。v0.11.0 已加范围校验，本轮补**边界表**与命令层断言。
// ---------------------------------------------------------------------------
{
  const { parseAt, addSchedule } = await load('schedule.js');
  // 越界 / 缺位 / 非法形态一律 null（不得静默归一成另一个时间）
  const rejected = [
    '99:99',
    '09:60',
    '24:00',
    '24:59',
    '23:60',
    '00:60',
    '2:30', // 缺位：必须是 HH:MM 两位
    '09:5',
    '',
    '   ',
    'abc',
    '2026-01-01 09:60',
    '2026-01-01 24:00',
    '2026-01-01 25:00',
    '2026-01-01T09:60',
    '2026-01-01 9:00',
    '2026-02-30 09:00', // 非法日期：Date 会静默回滚到 3 月
  ];
  for (const v of rejected) {
    assert.equal(parseAt(v), null, `parseAt('${v}') 必须拒绝（越界/缺位不得静默四舍五入成别的时间）`);
  }
  // 边界内必须仍可用（00:00 / 23:59 与完整日期形态）
  for (const v of ['00:00', '00:01', '23:59', '09:00', '2026-01-01 00:00', '2026-01-01 23:59']) {
    assert.equal(typeof parseAt(v), 'number', `parseAt('${v}') 必须仍可用（不要为校验把合法值也拒掉）`);
  }
  const noAt = addSchedule(tmpHome, '缺 --at', { at: undefined, every: undefined, after: [] });
  assert.match(String(noAt.error || ''), /--at|--every|--after/, '空 after 数组不是依赖：--at 缺值必须报错，不得"立即执行"');

  // 命令层：`--at` 缺值 / 越界值都必须非零退出，且**一个任务都不许落盘**（不得静默"立即执行"）。
  const { handleSchedule } = await load('commands/schedule.js');
  const schedHome = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-sched-bound-'));
  const prevHome = process.env.MINGDAO_HOME;
  const prevExit = process.exitCode;
  process.env.MINGDAO_HOME = schedHome;
  try {
    const cases = [
      [['add', '缺 --at 值', '--at'], '--at 缺值必须非零退出（不得静默"立即执行"）'],
      [['add', '越界小时', '--at', '24:00'], '--at 24:00 必须被拒绝并非零退出'],
      [['add', '越界分钟', '--at', '09:60'], '--at 09:60 必须被拒绝并非零退出'],
      [['add', '越界日期时间', '--at', '2026-01-01 25:00'], '--at 完整日期形态越界也必须非零退出'],
    ];
    for (const [argv, why] of cases) {
      process.exitCode = 0;
      await handleSchedule(/** @type {any} */ (null), argv);
      assert.equal(process.exitCode, 1, `${why}（argv=${JSON.stringify(argv)}）`);
    }
    const schedDir = path.join(schedHome, 'schedule');
    const jobs = fs.existsSync(schedDir) ? fs.readdirSync(schedDir).filter((f) => f.endsWith('.json')) : [];
    assert.deepEqual(jobs, [], `缺值/越界都不得创建调度任务（不应落盘任何任务，实际 ${jobs.join(',')}）`);
  } finally {
    process.env.MINGDAO_HOME = prevHome ?? '';
    process.exitCode = prevExit ?? 0;
    fs.rmSync(schedHome, { recursive: true, force: true });
  }
  ok('⑪ parseAt 时/分/日期范围校验（16 组越界）+ --at 缺值/越界在命令层非零退出且不落盘');
}

// ---------------------------------------------------------------------------
// ⑫ schedule 命令：删/暂停/恢复不存在 id、未知子命令都必须非零退出
// ---------------------------------------------------------------------------
{
  const { handleSchedule } = await load('commands/schedule.js');
  const prev = process.exitCode;
  const cases = [
    [['remove', 'scmissing1'], '删不存在的 id 不得 exit 0'],
    [['pause', 'scmissing1'], '暂停不存在的 id 不得 exit 0'],
    [['resume', 'scmissing1'], '恢复不存在的 id 不得 exit 0'],
    [['bogus'], '未知子命令不得 exit 0'],
  ];
  try {
    for (const [args, name] of cases) {
      process.exitCode = 0;
      await handleSchedule('schedule', args);
      assert.equal(process.exitCode, 1, name);
    }
  } finally {
    process.exitCode = prev;
  }
  ok('⑫ schedule 命令：删/暂停/恢复不存在 id + 未知子命令均退 1（与 ledger/key/net 同口径）');
}

cleanup();
console.log(`\nprovider-cli-hardening：${passed} 组断言全部通过`);
