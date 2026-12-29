// v0.14.0（审计 H-01 相邻生命周期 + M-01/M-02/M-03/M-04/M-06/L-02/L-03）回归套件。
//
// 覆盖（全部假 fetch / 临时 home，零真实网络与费用）：
//   M-01：max_tokens 截断 → streamAppChat.truncatedByLength；appApi.maxTokens 默认 8192 且下发；
//         Web done 帧 status:'capped'/truncated/note；CLI 人读提示 + --json truncated:true（正常输出不变）。
//   M-02：429/502/503/504 与网络错误重试（最多 2 次、尊重 Retry-After）；流内 error 不重试；
//         流空闲超时（可读错误 + onIdle + 保留半截正文）；总超时；Web 空闲 banner。
//   M-03：流内 error 帧 usage 浅合并（保留 message_start 的 input/cache）。
//   M-04：user 消息在发请求前落盘；失败/拒答后重载会话 user 仍在、不写 assistant 正文；成功只追加 1 条 assistant。
//   M-06：MAX_AGG_TEXT_BYTES / MAX_SSE_LINE_BYTES / MAX_BLOCKS 超限 failed 且保留已产出正文。
//   L-02：CLI ASR 失败不写成本记录；成功写 1 条（asrSeconds=ceil(ms/1000)）。
//   L-03：baseUrl 拒绝 query/hash（fail-closed）；latest_reminder 地点含逗号整段丢弃 + 告警一次。
//
// 运行：node test/app-mode-lifecycle.js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-appmode-lifecycle-'));
const savedEnv = {
  MINGDAO_HOME: process.env.MINGDAO_HOME,
  MINGDAO_APP_BASEURL: process.env.MINGDAO_APP_BASEURL,
  MINGDAO_APP_LOCATION: process.env.MINGDAO_APP_LOCATION,
  DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY,
  MINGDAO_API_KEY: process.env.MINGDAO_API_KEY,
};
process.env.MINGDAO_HOME = home;
process.env.MINGDAO_APP_BASEURL = 'https://example.invalid/approot';
delete process.env.MINGDAO_APP_LOCATION;
// 假密钥：只经 x-api-key 发出；本套件所有 fetch 都是内存桩，不会出网。
process.env.DEEPSEEK_API_KEY = 'sk-lifecycle-' + 'x'.repeat(24);
delete process.env.MINGDAO_API_KEY;
fs.mkdirSync(path.join(home, 'sessions'), { recursive: true });

const D = await import(pathToFileURL(path.join(srcDir, 'deepseek-app.js')).href);
const Config = await import(pathToFileURL(path.join(srcDir, 'config.js')).href);
const S = await import(pathToFileURL(path.join(srcDir, 'session.js')).href);
const C = await import(pathToFileURL(path.join(srcDir, 'commands', 'app.js')).href);
const { runAppModeChat } = await import(pathToFileURL(path.join(srcDir, 'web', 'app-mode-run.js')).href);
const P = await import(pathToFileURL(path.join(srcDir, 'app-protocol.js')).href);

let passed = 0;
/** @param {string} name */
const ok = (name) => {
  passed += 1;
  console.log(`  ✓ 应用模式生命周期[${name}]`);
};
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
const FAKE = (/** @type {string} */ p) => p + 'x'.repeat(24);

/** @param {Promise<any>} p @param {number} ms @param {string} label */
async function withTimeout(p, ms, label) {
  let timer = null;
  try {
    return await Promise.race([
      p,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label}（${ms}ms 内未完成）`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const messageStart = (usage = { input_tokens: 10 }) => ({ type: 'message_start', message: { usage } });
const textStart = { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } };
const textDelta = (text) => ({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } });
const endTurn = { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } };
const messageStop = { type: 'message_stop' };

/** @param {any[]} frames */
function sseText(frames) {
  return frames.map((f) => `event: ${f.type || 'message'}\ndata: ${JSON.stringify(f)}\n\n`).join('');
}
/** @param {any[]} frames */
function sseResponse(frames) {
  return new Response(sseText(frames), { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
}

/**
 * 慢/卡流：先一次性投入若干帧，然后既不结束也不返回；到 failAfterMs 抛合成错误（让「超时未触发」
 * 的变异快速失败而不是挂住套件），或在 signal abort 时立刻按 reason 报错（模拟真实 fetch 中止）。
 * @param {any} init
 * @param {any[]} frames
 * @param {{failAfterMs?: number, failMessage?: string}} [opts]
 */
function stallingResponse(init, frames, { failAfterMs = 400, failMessage = 'synthetic stream failure' } = {}) {
  const enc = new TextEncoder();
  /** @type {any} */
  let timer = null;
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const f of frames) controller.enqueue(enc.encode(`event: ${f.type || 'message'}\ndata: ${JSON.stringify(f)}\n\n`));
        const signal = init?.signal;
        const onAbort = () => {
          if (timer) clearTimeout(timer);
          try {
            controller.error(signal?.reason || new Error('aborted'));
          } catch {}
        };
        if (signal?.aborted) {
          onAbort();
          return;
        }
        signal?.addEventListener('abort', onAbort, { once: true });
        timer = setTimeout(() => {
          try {
            controller.error(new Error(failMessage));
          } catch {}
        }, failAfterMs);
      },
      cancel() {
        if (timer) clearTimeout(timer);
      },
    }),
    { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } },
  );
}

/** 跑一轮 CLI `mingdao app`，返回 stdout 与退出码（恢复 process.exitCode）。 */
async function runCli(/** @type {string[]} */ argv, /** @type {any} */ overrides = {}) {
  const prev = process.exitCode;
  process.exitCode = 0;
  let output = '';
  const out = {
    /** @param {string} t */
    write: (t) => {
      output += t;
    },
    /** @param {string} [t] */
    print: (t = '') => {
      output += `${t}\n`;
    },
  };
  try {
    await C.handleApp('app', argv, {
      cfg: { provider: 'deepseek', model: 'deepseek-flash' },
      resolveProviderConfig: () => ({ baseUrl: 'https://api.deepseek.com', apiKey: FAKE('sk-life-'), envHint: 'DEEPSEEK_API_KEY' }),
      recordUsage: () => ({ ok: true }),
      checkCostGuard: () => null,
      ...overrides,
      out,
    });
    return { output, exitCode: Number(process.exitCode || 0) };
  } finally {
    process.exitCode = prev;
  }
}

const APP_CFG_BASE = {
  provider: 'deepseek',
  model: 'deepseek-flash',
  appApi: { enabled: true, model: 'deepseek-flash', title: false, search: false, readUrl: true, safetyLevel: 'high' },
};

/**
 * 跑一轮真实 runAppModeChat（真实 appendMessages 落盘；fetch 用全局桩）。
 * @param {{frames?: any[], tag: string, cfg?: any, fetchImpl?: (url: any, init: any) => any, question?: string}} p
 */
async function runWebTurn({ frames = [], tag, cfg = APP_CFG_BASE, fetchImpl, question = '生命周期问题' }) {
  let captured = null;
  const original = globalThis.fetch;
  globalThis.fetch = fetchImpl
    ? fetchImpl
    : async (/** @type {any} */ _url, /** @type {any} */ init) => {
        captured = JSON.parse(String(init?.body || '{}'));
        return sseResponse(frames);
      };
  const sent = [];
  const finished = [];
  const entry = { status: 'running', startedAt: Date.now() };
  const file = path.join(home, 'sessions', `${tag}.jsonl`);
  try {
    await runAppModeChat({
      cfg,
      body: { appMode: true },
      session: { messages: [], file },
      built: { persistText: question },
      userMessage: question,
      home,
      taskId: `life-${tag}`,
      send: (/** @type {any} */ frame) => sent.push(frame),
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
      finishChat: (/** @type {any} */ cause) => {
        // 模拟真实 finishChat 的终态映射：失败 cause → entry.status=failed（成功/停止已由编排层先置）。
        if (cause && entry.status === 'running') entry.status = 'failed';
        finished.push(cause || null);
      },
    });
  } finally {
    globalThis.fetch = original;
  }
  return { sent, finished, entry, file, captured };
}

/** 合法 16-bit PCM WAV（ASR 本地头校验用）。 */
function pcm16Wav(/** @type {number} */ seconds) {
  const sampleRate = 24000;
  const dataSize = seconds * sampleRate * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVEfmt ', 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);
  return buffer;
}

try {
  // =========================================================================
  // ① M-01：max_tokens 不再被静默当普通成功（协议层）
  // =========================================================================
  {
    /** @type {any} */
    let seenBody = null;
    const cut = await D.streamAppChat({
      baseUrl: 'https://example.invalid',
      apiKey: 'k',
      messages: [{ role: 'user', content: '长问题' }],
      maxTokens: 1234,
      timeoutMs: 5000,
      fetchImpl: async (/** @type {any} */ _url, /** @type {any} */ init) => {
        seenBody = JSON.parse(String(init?.body || '{}'));
        return sseResponse([
          messageStart(),
          textStart,
          textDelta('半截回答'),
          { type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: { output_tokens: 5 } },
          messageStop,
        ]);
      },
    });
    assert.equal(cut.ok, true, 'max_tokens + message_stop 仍是可读成功（ok:true）');
    assert.equal(cut.outcome, 'ok', 'max_tokens 的传输终态仍是 ok');
    assert.equal(cut.stopReason, 'max_tokens', 'stopReason 必须保留 max_tokens');
    assert.equal(cut.truncatedByLength, true, 'max_tokens 必须返回 truncatedByLength:true（M-01）');
    assert.equal(seenBody?.max_tokens, 1234, 'maxTokens 必须下发为 max_tokens（M-01）');
    const full = await D.streamAppChat({
      baseUrl: 'https://example.invalid',
      apiKey: 'k',
      messages: [{ role: 'user', content: '短问题' }],
      timeoutMs: 5000,
      fetchImpl: async () => sseResponse([messageStart(), textStart, textDelta('完整回答'), endTurn, messageStop]),
    });
    assert.equal(full.ok, true);
    assert.equal(full.truncatedByLength, false, '正常结束 truncatedByLength 必须为 false');
    assert.equal(JSON.stringify(full).includes('"truncatedByLength":true'), false, '正常结束不得标 truncatedByLength');
    ok('M-01 streamAppChat：max_tokens → ok 且 truncatedByLength:true；正常 end_turn → false；max_tokens 已下发');
  }

  // =========================================================================
  // ② M-01/M-02 配置：appApi.maxTokens / timeoutMs / idleTimeoutMs
  // =========================================================================
  {
    assert.equal(Config.DEFAULT_APP_API.maxTokens, 8192, 'appApi.maxTokens 默认必须 8192（M-01）');
    assert.equal(Config.DEFAULT_APP_API.timeoutMs, 600000, 'appApi.timeoutMs 默认必须 600000（M-02）');
    assert.equal(Config.DEFAULT_APP_API.idleTimeoutMs, 60000, 'appApi.idleTimeoutMs 默认必须 60000（M-02）');
    assert.equal(Config.normalizeAppApi({}).maxTokens, 8192, 'maxTokens 缺省必须 8192');
    for (const bad of [0, -5, 'abc', null, NaN, Infinity]) {
      assert.equal(Config.normalizeAppApi({ maxTokens: bad }).maxTokens, 8192, `非法 maxTokens=${String(bad)} 必须回落 8192`);
    }
    assert.equal(Config.normalizeAppApi({ maxTokens: 4096 }).maxTokens, 4096, '合法 maxTokens 保留');
    assert.equal(Config.normalizeAppApi({ maxTokens: '2048' }).maxTokens, 2048, '数字字符串按数值归一');
    assert.equal(Config.normalizeAppApi({ maxTokens: 999999999 }).maxTokens, 131072, 'maxTokens 上限保护 131072');
    assert.equal(Config.normalizeAppApi({ timeoutMs: 0 }).timeoutMs, 600000, '非法 timeoutMs 回落 600000');
    assert.equal(Config.normalizeAppApi({ timeoutMs: 12345 }).timeoutMs, 12345, '合法 timeoutMs 保留');
    assert.equal(Config.normalizeAppApi({ idleTimeoutMs: -1 }).idleTimeoutMs, 60000, '非法 idleTimeoutMs 回落 60000');
    assert.equal(Config.normalizeAppApi({ idleTimeoutMs: 30000 }).idleTimeoutMs, 30000, '合法 idleTimeoutMs 保留');
    ok('M-01/M-02 配置：默认 8192 / 600000 / 60000，合法值保留、非法值与上限回落');
  }

  // =========================================================================
  // ③ M-01 CLI：默认/自定义 max_tokens、截断提示与 --json truncated
  // =========================================================================
  {
    /** @type {any} */
    let seen = null;
    await runCli(['问'], {
      streamAppChat: async (/** @type {any} */ opts) => {
        seen = opts;
        return { ok: true, text: '答', thinking: '', title: '', searches: [], citations: [], fetches: [], usage: null, stopReason: 'end_turn' };
      },
    });
    assert.equal(seen?.maxTokens, 8192, 'CLI 默认必须下发 maxTokens=8192（M-01）');
    assert.equal(seen?.timeoutMs, 600000, 'CLI 必须传 timeoutMs（M-02）');
    assert.equal(seen?.idleTimeoutMs, 60000, 'CLI 必须传 idleTimeoutMs（M-02）');
    let seenCustom = null;
    await runCli(['问'], {
      cfg: { provider: 'deepseek', model: 'deepseek-flash', appApi: { maxTokens: 4096, timeoutMs: 1234, idleTimeoutMs: 567 } },
      streamAppChat: async (/** @type {any} */ opts) => {
        seenCustom = opts;
        return { ok: true, text: '答', thinking: '', title: '', searches: [], citations: [], fetches: [], usage: null, stopReason: 'end_turn' };
      },
    });
    assert.deepEqual(
      [seenCustom?.maxTokens, seenCustom?.timeoutMs, seenCustom?.idleTimeoutMs],
      [4096, 1234, 567],
      'CLI 必须透传 appApi.maxTokens/timeoutMs/idleTimeoutMs',
    );

    const truncatedResult = {
      ok: true,
      text: '半截答案',
      thinking: '',
      title: '',
      searches: [],
      citations: [],
      fetches: [],
      usage: { input_tokens: 10, output_tokens: 8192 },
      stopReason: 'max_tokens',
      truncatedByLength: true,
    };
    /** 模拟真实流式：正文 delta 先流出（人读模式从 delta 缓冲输出），返回值带截断标记。 */
    const truncatedStream = async (/** @type {any} */ opts) => {
      opts.onDelta?.({ type: 'text', text: '半截答案' });
      return truncatedResult;
    };
    const human = await runCli(['长问题'], { streamAppChat: truncatedStream });
    assert.equal(human.exitCode, 0, 'max_tokens 截断仍是成功退出（正文可读）');
    assert.match(human.output, /⚠ 达到输出上限（max_tokens），回答可能不完整。/, 'CLI 人读模式必须打印达到输出上限提示（M-01）');
    assert.ok(human.output.includes('半截答案'), '截断时已产出的正文仍要输出');
    const jsonCut = await runCli(['长问题', '--json'], { streamAppChat: truncatedStream });
    const payloadCut = JSON.parse(jsonCut.output);
    assert.equal(payloadCut.truncated, true, 'CLI --json 截断必须输出 truncated:true（M-01）');
    assert.equal(payloadCut.stopReason, 'max_tokens', 'CLI --json 保留 stopReason=max_tokens');
    assert.equal(jsonCut.exitCode, 0, '--json 截断退出码 0');
    const normal = await runCli(['短问题', '--json'], {
      streamAppChat: async () => ({
        ok: true,
        text: '完整',
        thinking: '',
        title: '',
        searches: [],
        citations: [],
        fetches: [],
        usage: null,
        stopReason: 'end_turn',
      }),
    });
    const payloadNormal = JSON.parse(normal.output);
    assert.equal('truncated' in payloadNormal, false, '正常结束 --json 不得新增 truncated 字段（旧形状不变）');
    ok('M-01 CLI：默认/自定义 maxTokens 透传；人读打印上限提示；--json truncated:true；正常输出形状不变');
  }

  // =========================================================================
  // ④ M-01 Web：done 帧 status:'capped'/truncated/note + 请求带 max_tokens
  // =========================================================================
  {
    const cfgCut = {
      ...APP_CFG_BASE,
      appApi: { ...APP_CFG_BASE.appApi, maxTokens: 4096 },
    };
    const cut = await runWebTurn({
      tag: 'web-capped',
      cfg: cfgCut,
      frames: [
        messageStart({ input_tokens: 10 }),
        textStart,
        textDelta('半截'),
        { type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: { output_tokens: 4096 } },
        messageStop,
      ],
    });
    assert.equal(cut.captured?.max_tokens, 4096, 'Web 请求必须下发 appApi.maxTokens 为 max_tokens（M-01）');
    const doneCut = cut.sent.find((f) => f.type === 'done');
    assert.ok(doneCut, '截断回合必须发 done 帧');
    assert.equal(doneCut.ok, true, '截断仍是可读成功 done.ok:true');
    assert.equal(doneCut.status, 'capped', '截断 done 帧 status 必须为 capped（M-01）');
    assert.equal(doneCut.truncated, true, '截断 done 帧必须带 truncated:true（供前端既有 capped 渲染）');
    assert.match(String(doneCut.note || ''), /达到输出上限/, '截断 done 帧 note 必须提示回答可能不完整');
    assert.equal(cut.entry.status, 'capped', 'entry.status 必须为 capped（不是普通 done）');
    assert.deepEqual(S.loadSession(cut.file).messages.map((m) => m.role), ['user', 'assistant'], '截断仍落盘 user+assistant（正文可读）');

    const normal = await runWebTurn({
      tag: 'web-normal',
      frames: [messageStart({ input_tokens: 10 }), textStart, textDelta('完整回答'), endTurn, messageStop],
    });
    assert.equal(normal.captured?.max_tokens, 8192, 'Web 未配置 maxTokens 时也必须默认下发 8192（M-01）');
    const doneNormal = normal.sent.find((f) => f.type === 'done');
    assert.equal(doneNormal.status, 'done', '正常回合 done status 必须为 done');
    assert.equal('truncated' in doneNormal, false, '正常回合 done 不得带 truncated');
    assert.equal(doneNormal.note, undefined, '正常回合 done 不得带截断 note');
    assert.equal(normal.entry.status, 'done');
    ok('M-01 Web：done{status:capped,truncated:true,note} + entry capped；默认/配置 max_tokens 均下发；正常回合无截断字段');
  }

  // =========================================================================
  // ⑤ M-03：流内 error 帧 usage 浅合并（保留 input/cache）
  // =========================================================================
  {
    const r = await D.streamAppChat({
      baseUrl: 'https://example.invalid',
      apiKey: 'k',
      messages: [{ role: 'user', content: '问' }],
      timeoutMs: 5000,
      fetchImpl: async () =>
        sseResponse([
          { type: 'message_start', message: { usage: { input_tokens: 1000, cache_read_input_tokens: 200 } } },
          textStart,
          textDelta('半截'),
          { type: 'error', error: { type: 'api_error', message: '内容安全复审失败' }, usage: { output_tokens: 60 } },
        ]),
    });
    assert.equal(r.ok, false, '流内 error 必须失败');
    assert.equal(r.outcome, 'failed');
    assert.match(String(r.error), /内容安全复审失败/);
    assert.deepEqual(
      r.usage,
      { input_tokens: 1000, cache_read_input_tokens: 200, output_tokens: 60 },
      'error 帧 usage 必须与 message_start 浅合并（保留 input_tokens/cache_read_input_tokens，M-03）',
    );
    assert.equal(P.appUsageComplete(r.usage), true, '合并后的 usage 必须可完整计价（appUsageComplete=true）');
    assert.equal(r.text, '半截', '流内 error 仍保留已产出正文');
    ok('M-03 流内 error usage 浅合并：保留 input/cache，appUsageComplete=true');
  }

  // =========================================================================
  // ⑥ M-02：重试（HTTP 429/503 + 网络错误 + Retry-After + 最多 2 次）与不重试（流内 error）
  // =========================================================================
  {
    // 429 + Retry-After:1 → 200 成功；等待时间必须尊重 Retry-After（>=1000ms）
    let calls = 0;
    const sleeps = [];
    const r429 = await D.streamAppChat({
      baseUrl: 'https://example.invalid',
      apiKey: 'k',
      messages: [{ role: 'user', content: '问' }],
      timeoutMs: 5000,
      retryBaseDelayMs: 1,
      sleepImpl: async (/** @type {number} */ ms) => {
        sleeps.push(ms);
      },
      fetchImpl: async () => {
        calls += 1;
        if (calls === 1) {
          return new Response(JSON.stringify({ error: { message: 'rate limited' } }), {
            status: 429,
            headers: { 'Content-Type': 'application/json', 'Retry-After': '1' },
          });
        }
        return sseResponse([messageStart(), textStart, textDelta('重试成功'), endTurn, messageStop]);
      },
    });
    assert.equal(r429.ok, true, '429 后必须重试并成功（M-02）');
    assert.equal(calls, 2, '429→200 只应多打 1 次（共 2 次）');
    assert.equal(r429.text, '重试成功');
    assert.equal(sleeps.length, 1, '429 后应退避 1 次');
    assert.ok(sleeps[0] >= 1000, `Retry-After:1 必须被尊重（实际等待 ${sleeps[0]}ms）`);

    // 503 → 429 → 200：最多 2 次重试（共 3 次尝试），指数退避（base=5 → 5ms、10ms）
    calls = 0;
    const sleeps2 = [];
    const r3 = await D.streamAppChat({
      baseUrl: 'https://example.invalid',
      apiKey: 'k',
      messages: [{ role: 'user', content: '问' }],
      timeoutMs: 5000,
      retryBaseDelayMs: 5,
      sleepImpl: async (/** @type {number} */ ms) => {
        sleeps2.push(ms);
      },
      fetchImpl: async () => {
        calls += 1;
        if (calls === 1) return new Response('upstream unavailable', { status: 503 });
        if (calls === 2) return new Response('rate limited', { status: 429 });
        return sseResponse([messageStart(), textStart, textDelta('两次重试成功'), endTurn, messageStop]);
      },
    });
    assert.equal(r3.ok, true, '503→429→200 应重试成功（M-02）');
    assert.equal(calls, 3, '最多重试 2 次（共 3 次尝试）');
    assert.equal(sleeps2.length, 2, '两次失败各退避一次');
    assert.deepEqual(sleeps2, [5, 10], '指数退避应为 5ms、10ms');

    // 重试耗尽：503 三次后失败，且错误可读
    calls = 0;
    const rExhaust = await D.streamAppChat({
      baseUrl: 'https://example.invalid',
      apiKey: 'k',
      messages: [{ role: 'user', content: '问' }],
      timeoutMs: 5000,
      retryBaseDelayMs: 1,
      sleepImpl: async () => {},
      fetchImpl: async () => {
        calls += 1;
        return new Response('', { status: 503 });
      },
    });
    assert.equal(rExhaust.ok, false, '503 重试耗尽必须失败');
    assert.equal(rExhaust.outcome, 'failed');
    assert.match(String(rExhaust.error), /HTTP 503/, '重试耗尽错误必须可读');
    assert.equal(calls, 3, '重试耗尽共 3 次尝试（初始 + 2 次重试）');

    // 网络错误（fetch 抛 TypeError）→ 重试成功后不再重试
    calls = 0;
    const rNet = await D.streamAppChat({
      baseUrl: 'https://example.invalid',
      apiKey: 'k',
      messages: [{ role: 'user', content: '问' }],
      timeoutMs: 5000,
      retryBaseDelayMs: 1,
      sleepImpl: async () => {},
      fetchImpl: async () => {
        calls += 1;
        if (calls <= 2) throw new TypeError('fetch failed');
        return sseResponse([messageStart(), textStart, textDelta('网络恢复'), endTurn, messageStop]);
      },
    });
    assert.equal(rNet.ok, true, '网络错误必须重试并成功（M-02）');
    assert.equal(calls, 3, '网络错误最多 2 次重试（共 3 次尝试）');
    assert.equal(rNet.text, '网络恢复');

    // 流内 error 不重试（已收到 SSE 事件，重试会导致重复内容/重复计费）
    calls = 0;
    const rStreamErr = await D.streamAppChat({
      baseUrl: 'https://example.invalid',
      apiKey: 'k',
      messages: [{ role: 'user', content: '问' }],
      timeoutMs: 5000,
      retryBaseDelayMs: 1,
      sleepImpl: async () => {},
      fetchImpl: async () => {
        calls += 1;
        return sseResponse([
          messageStart(),
          textStart,
          textDelta('半截'),
          { type: 'error', error: { message: '生成中途失败' }, usage: { output_tokens: 2 } },
        ]);
      },
    });
    assert.equal(rStreamErr.ok, false);
    assert.equal(calls, 1, '流内 error 不得重试（已收到 SSE 事件，M-02）');
    assert.equal(rStreamErr.text, '半截', '流内 error 保留已产出正文');
    ok('M-02 重试：429/503/网络错误最多 2 次退避重试 + 尊重 Retry-After；耗尽可读失败；流内 error 不重试');
  }

  // =========================================================================
  // ⑦ M-02：流空闲超时 / 总超时（合成流在 400ms 才失败，超时必须更早触发）
  // =========================================================================
  {
    const partialFrames = [messageStart(), textStart, textDelta('半截')];
    const idleAt = [];
    let calls = 0;
    const t0 = Date.now();
    const rIdle = await withTimeout(
      D.streamAppChat({
        baseUrl: 'https://example.invalid',
        apiKey: 'k',
        messages: [{ role: 'user', content: '问' }],
        timeoutMs: 5000,
        idleTimeoutMs: 30,
        retryBaseDelayMs: 1,
        onIdle: (/** @type {any} */ info) => idleAt.push(info),
        fetchImpl: async (/** @type {any} */ _url, /** @type {any} */ init) => {
          calls += 1;
          return stallingResponse(init, partialFrames, { failAfterMs: 400, failMessage: 'synthetic stream failure' });
        },
      }),
      2000,
      '流空闲超时必须触发',
    );
    assert.equal(rIdle.ok, false, '流空闲超时必须失败');
    assert.equal(rIdle.outcome, 'failed');
    assert.match(String(rIdle.error), /空闲超时/, '流空闲超时必须返回可读的空闲超时错误（M-02）');
    assert.equal(rIdle.text, '半截', '流空闲超时保留已产出的可读正文');
    assert.equal(idleAt.length, 1, 'onIdle 空闲回调必须触发一次');
    assert.equal(idleAt[0]?.idleTimeoutMs, 30, 'onIdle 必须携带 idleTimeoutMs');
    assert.equal(calls, 1, '空闲超时不得重试（流已开始）');
    assert.ok(Date.now() - t0 < 350, `空闲超时应在合成流失败（400ms）之前触发（实际 ${Date.now() - t0}ms）`);

    let callsTotal = 0;
    const t1 = Date.now();
    const rTotal = await withTimeout(
      D.streamAppChat({
        baseUrl: 'https://example.invalid',
        apiKey: 'k',
        messages: [{ role: 'user', content: '问' }],
        timeoutMs: 40,
        idleTimeoutMs: 5000,
        retryBaseDelayMs: 1,
        fetchImpl: async (/** @type {any} */ _url, /** @type {any} */ init) => {
          callsTotal += 1;
          return stallingResponse(init, partialFrames, { failAfterMs: 400, failMessage: 'synthetic stream failure' });
        },
      }),
      2000,
      '总超时必须触发',
    );
    assert.equal(rTotal.ok, false, '总超时必须失败');
    assert.match(String(rTotal.error), /请求超时/, '总超时必须返回可读的请求超时错误（M-02）');
    assert.ok(Date.now() - t1 < 350, `总超时应在合成流失败（400ms）之前触发（实际 ${Date.now() - t1}ms）`);
    assert.equal(callsTotal, 1, '总超时不得重试');
    ok('M-02 超时：流空闲 30ms 触发（onIdle + 保留半截正文 + 不重试）；总超时 40ms 触发（可读错误）');
  }

  // =========================================================================
  // ⑧ M-02 Web：空闲时先发 banner 再中止（失败原因可读）
  // =========================================================================
  {
    let calls = 0;
    const idleCfg = {
      ...APP_CFG_BASE,
      appApi: { ...APP_CFG_BASE.appApi, idleTimeoutMs: 30, timeoutMs: 5000 },
    };
    const r = await withTimeout(
      runWebTurn({
        tag: 'web-idle',
        cfg: idleCfg,
        fetchImpl: (/** @type {any} */ _url, /** @type {any} */ init) => {
          calls += 1;
          return stallingResponse(init, [messageStart(), textStart, textDelta('半截')], {
            failAfterMs: 400,
            failMessage: 'synthetic stream failure',
          });
        },
      }),
      3000,
      'Web 空闲超时必须收尾',
    );
    const banner = r.sent.find((f) => f.type === 'banner');
    assert.ok(banner, 'Web 空闲时必须发 banner 提示（M-02）');
    assert.match(String(banner.text), /未收到数据/, '空闲 banner 必须说明长时间未收到数据');
    assert.equal(r.sent.some((f) => f.type === 'done'), false, '空闲失败不得发成功 done 帧');
    assert.equal(r.sent.some((f) => f.type === 'error'), false, '错误通过 finishChat 的失败出口发出（本桩只记录 cause）');
    assert.equal(r.finished.length, 1, '空闲失败必须走一次 finishChat');
    assert.match(String(r.finished[0]?.message || ''), /空闲超时/, '空闲失败原因必须可读（空闲超时）');
    assert.equal(r.entry.status, 'failed', '空闲超时 entry.status=failed');
    assert.equal(calls, 1, 'Web 空闲超时不得重试');
    const msgs = S.loadSession(r.file).messages;
    assert.deepEqual(msgs.map((m) => m.role), ['user'], '空闲失败后会话保留 user 消息、不写 assistant（M-04）');
    ok('M-02 Web：空闲先发 banner，再中止并给可读失败原因；保留 user、不写 assistant');
  }

  // =========================================================================
  // ⑨ M-04：失败 / 拒答 / 成功三种收尾的会话落盘
  // =========================================================================
  {
    // 失败（流内 error）：user 已落盘且保留；不写 assistant
    const fail = await runWebTurn({
      tag: 'persist-fail',
      frames: [
        messageStart({ input_tokens: 10 }),
        textStart,
        textDelta('失败回合半截正文'),
        { type: 'error', error: { message: '上游生成失败' }, usage: { output_tokens: 2 } },
      ],
    });
    assert.equal(fail.entry.status, 'failed', '流内失败 entry.status=failed');
    assert.equal(fail.sent.some((f) => f.type === 'done' && f.ok === true), false, '失败不得发成功 done');
    assert.equal(fail.finished.length, 1, '失败必须走 finishChat');
    assert.match(String(fail.finished[0]?.message || ''), /上游生成失败/, '失败原因沿用 streamAppChat 原文');
    assert.equal(fs.existsSync(fail.file), true, '失败后重载会话：user 消息必须仍在、不写 assistant（M-04）');
    const failLoaded = S.loadSession(fail.file).messages;
    assert.deepEqual(failLoaded.map((m) => m.role), ['user'], '失败后重载会话：user 消息必须仍在、不写 assistant（M-04）');
    assert.equal(failLoaded[0].content, '生命周期问题', '失败后 user 内容保持本轮问题原文');
    assert.equal(JSON.stringify(failLoaded).includes('失败回合半截正文'), false, '失败不得把半截 assistant 正文落盘');

    // 拒答：user 保留，拒答正文不得落盘
    const refused = await runWebTurn({
      tag: 'persist-refuse',
      frames: [
        messageStart({ input_tokens: 10 }),
        textStart,
        textDelta('不得落盘的拒答正文'),
        { type: 'message_delta', delta: { stop_reason: 'refusal' }, usage: { output_tokens: 5 } },
        messageStop,
      ],
    });
    assert.equal(refused.sent.some((f) => f.type === 'appRefusal'), true, '拒答必须发 appRefusal 撤回帧');
    assert.equal(refused.sent.some((f) => f.type === 'done' && f.ok === true), false, '拒答不得发成功 done');
    assert.equal(fs.existsSync(refused.file), true, '拒答后重载会话：user 消息必须仍在、不写 assistant（M-04）');
    const refusedLoaded = S.loadSession(refused.file).messages;
    assert.deepEqual(refusedLoaded.map((m) => m.role), ['user'], '拒答后重载会话：user 消息必须仍在、不写 assistant（M-04）');
    assert.equal(refusedLoaded[0].content, '生命周期问题');
    assert.equal(JSON.stringify(refusedLoaded).includes('不得落盘的拒答正文'), false, '被撤下的拒答正文不得落盘');

    // 成功：user 只出现一次（预落盘）+ 只追加 1 条 assistant
    const good = await runWebTurn({
      tag: 'persist-ok',
      frames: [messageStart({ input_tokens: 10 }), textStart, textDelta('成功回答'), endTurn, messageStop],
    });
    const goodMsgs = S.loadSession(good.file).messages;
    assert.deepEqual(goodMsgs.map((m) => m.role), ['user', 'assistant'], '成功回合落盘恰好 user+assistant 各一条（预落盘不得重复写 user，M-04）');
    assert.equal(goodMsgs[0].content, '生命周期问题');
    assert.equal(JSON.stringify(goodMsgs[1]).includes('成功回答'), true, '成功 assistant 正文已落盘');
    ok('M-04 持久化：失败/拒答重载 user 仍在且不写 assistant；成功只追加 1 条 assistant（user 不重复）');
  }

  // =========================================================================
  // ⑩ M-06：聚合/SSe 单行/块数量上限（超限 failed + 保留已产出正文）
  // =========================================================================
  {
    assert.equal(D.MAX_AGG_TEXT_BYTES, 8 * 1024 * 1024, 'MAX_AGG_TEXT_BYTES 必须为 8 MiB（M-06）');
    assert.equal(D.MAX_SSE_LINE_BYTES, 1024 * 1024, 'MAX_SSE_LINE_BYTES 必须为 1 MiB（M-06）');
    assert.equal(D.MAX_BLOCKS, 500, 'MAX_BLOCKS 必须为 500（M-06）');

    // 单行超限：已产出正文保留、failed 可读错误
    const hugeLine = `: ${'x'.repeat(600)}\n`;
    const rLine = await D.streamAppChat({
      baseUrl: 'https://example.invalid',
      apiKey: 'k',
      messages: [{ role: 'user', content: '问' }],
      timeoutMs: 5000,
      maxSseLineBytes: 256,
      fetchImpl: async () =>
        new Response(sseText([messageStart(), textStart, textDelta('已产出正文')]) + hugeLine, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        }),
    });
    assert.equal(rLine.ok, false, 'SSE 单行超限必须失败');
    assert.equal(rLine.outcome, 'failed');
    assert.match(String(rLine.error), /单行超过上限/, 'SSE 单行超限必须给出可读错误（M-06）');
    assert.equal(rLine.text, '已产出正文', '单行超限时保留已产出的可读正文');

    // 内容块超量：maxBlocks:3 + 4 个块 → failed；正文保留
    /** @type {any[]} */
    const manyBlocks = [messageStart(), textStart, textDelta('已产出')];
    for (let i = 0; i < 4; i += 1) {
      manyBlocks.push({ type: 'content_block_start', index: i + 1, content_block: { type: 'text', text: '' } });
    }
    manyBlocks.push(messageStop);
    const rBlocks = await D.streamAppChat({
      baseUrl: 'https://example.invalid',
      apiKey: 'k',
      messages: [{ role: 'user', content: '问' }],
      timeoutMs: 5000,
      maxBlocks: 3,
      fetchImpl: async () => sseResponse(manyBlocks),
    });
    assert.equal(rBlocks.ok, false, '内容块数量超限必须失败');
    assert.equal(rBlocks.outcome, 'failed');
    assert.match(String(rBlocks.error), /内容块数量超过上限/, '内容块超量必须给出可读错误（M-06）');
    assert.equal(rBlocks.text, '已产出', '内容块超量时保留已产出正文');
    assert.ok(rBlocks.rawBlocks.length <= 3, `rawBlocks 不得超过上限（实际 ${rBlocks.rawBlocks.length}）`);

    // 聚合正文超限：两段 60 字节 + 块 JSON 25 字节 → 100 上限在第二段前中止；保留第一段
    const rAgg = await D.streamAppChat({
      baseUrl: 'https://example.invalid',
      apiKey: 'k',
      messages: [{ role: 'user', content: '问' }],
      timeoutMs: 5000,
      maxAggTextBytes: 100,
      fetchImpl: async () =>
        sseResponse([messageStart(), textStart, textDelta('a'.repeat(60)), textDelta('b'.repeat(60)), messageStop]),
    });
    assert.equal(rAgg.ok, false, '聚合正文超过上限必须失败');
    assert.equal(rAgg.outcome, 'failed');
    assert.match(String(rAgg.error), /超过大小上限/, '聚合正文超限必须给出可读错误（M-06）');
    assert.equal(rAgg.text, 'a'.repeat(60), '聚合正文超限时保留已产出的截断正文（不含超限 delta）');
    ok('M-06 上限：单行 1MiB/块 500/正文 8MiB 常量；超限 failed + 可读错误 + 保留已产出正文');
  }

  // =========================================================================
  // ⑪ L-02：CLI ASR 失败不写成本记录，成功写 1 条
  // =========================================================================
  {
    const records = [];
    const failed = await runCli(['--asr', 'talk.wav'], {
      readFile: () => pcm16Wav(1),
      transcribeAudio: async () => ({ ok: false, error: '识别失败' }),
      recordUsage: (/** @type {any} */ model, /** @type {any} */ usage, /** @type {any} */ perf) => {
        records.push([model, usage, perf]);
        return { ok: true };
      },
    });
    assert.notEqual(failed.exitCode, 0, 'ASR 失败必须非零退出');
    assert.match(failed.output, /语音转写失败/, 'ASR 失败必须说明原因');
    assert.equal(records.length, 0, 'ASR 失败不得写成本记录（L-02）');

    const good = await runCli(['--asr', 'talk.wav'], {
      readFile: () => pcm16Wav(1),
      transcribeAudio: async () => ({ ok: true, text: '转写结果', durationMs: 2345 }),
      recordUsage: (/** @type {any} */ model, /** @type {any} */ usage, /** @type {any} */ perf) => {
        records.push([model, usage, perf]);
        return { ok: true };
      },
    });
    assert.equal(good.exitCode, 0, 'ASR 成功退出码 0');
    assert.equal(records.length, 1, 'ASR 成功必须写 1 条成本记录（L-02）');
    assert.equal(records[0][0], 'deepseek-flash', 'ASR 记录使用实际应用模型');
    assert.equal(records[0][2]?.costBreakdown?.asrSeconds, 3, 'ASR 成功 asrSeconds=ceil(2345/1000)=3');
    ok('L-02 ASR 成本口径：失败不写记录、成功写 1 条（asrSeconds=3），与 TTS 一致');
  }

  // =========================================================================
  // ⑫ L-03：baseUrl 拒绝 query/hash；地点含逗号整段丢弃 + 告警一次
  // =========================================================================
  {
    for (const raw of [
      'https://api.deepseek.com?k=1',
      'https://api.deepseek.com/v1?k=1',
      'https://api.deepseek.com#frag',
      'https://gateway.example.com/app?x=1',
    ]) {
      const checked = D.checkAppEndpointUrl(raw);
      assert.equal(checked.ok, false, `baseUrl 含 query/hash 必须拒绝（L-03）：${raw}`);
      assert.match(String(checked.error), /查询参数|片段/, '拒绝文案必须说明查询参数/片段');
      // 传空 env：本套件顶部把 MINGDAO_APP_BASEURL 固定为测试桩，这里要验证配置源/环境源本身
      // 携带 query/hash 时都会被 fail-closed。
      const ep = D.resolveAppEndpoint({ appApi: { baseUrl: raw } }, {});
      assert.equal(ep.ok, false, `resolveAppEndpoint 对 query/hash 必须 fail-closed：${raw}`);
      assert.equal(ep.code, 'APP_ENDPOINT_REJECTED');
      const epEnv = D.resolveAppEndpoint({}, { MINGDAO_APP_BASEURL: raw });
      assert.equal(epEnv.ok, false, `MINGDAO_APP_BASEURL 含 query/hash 也必须 fail-closed：${raw}`);
      assert.equal(epEnv.code, 'APP_ENDPOINT_REJECTED');
    }
    assert.equal(D.checkAppEndpointUrl('https://api.deepseek.com/v1').ok, true, '合法 API 根（带 /v1）仍放行');
    assert.equal(D.checkAppEndpointUrl('https://gateway.example.com/app').ok, true, '合法自托管网关根仍放行');

    const date = new Date(2026, 10, 14); // 2026-11-14 星期六
    const built = D.buildLatestReminder({ now: date, location: '浙江,杭州' });
    assert.equal(built, '2026-11-14,星期六,,Web,中文', '地点含逗号必须整段丢弃（保持五段结构，L-03）');
    assert.equal(D.isValidLatestReminder(built), true, '丢弃地点后的 reminder 仍合法');
    const warns = [];
    const origWarn = console.warn;
    console.warn = (/** @type {any[]} */ ...args) => {
      warns.push(args.map(String).join(' '));
    };
    try {
      D.appLatestReminder({ now: date, location: '浙江,杭州' });
      D.appLatestReminder({ now: date, location: '浙江,杭州' });
    } finally {
      console.warn = origWarn;
    }
    assert.equal(warns.length, 1, '含逗号地点必须告警一次（不刷屏，L-03）');
    assert.match(warns[0], /逗号|地点/, '告警必须说明地点/逗号问题');
    ok('L-03 baseUrl 拒绝 query/hash（fail-closed）；地点含逗号整段丢弃并告警一次');
  }

  console.log(`\n✅ test/app-mode-lifecycle.js：${passed} 项通过（M-01/M-02/M-03/M-04/M-06/L-02/L-03 生命周期与协议边界）`);
} finally {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    fs.rmSync(home, { recursive: true, force: true });
  } catch {}
  // 确保任何未清理的测试定时器不阻塞退出（套件内所有请求都应有界）。
  await sleep(0);
}
