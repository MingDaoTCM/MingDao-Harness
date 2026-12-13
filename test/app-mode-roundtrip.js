// v0.11.1：应用模式**往返**集成套件（审计 C-1 / H-4 / M-9）。
//
// 为什么必须有这一套：v0.11.0 的缺口不是「读不到」，而是「从来没写进去」——
//   · `applyAppEvent` 把 `server_tool_use` 改写成 `tool_use`、`web_fetch_tool_result` 改写成
//     `fetch_result`（UI 口径），`signature` 只进 `fetches` 不进协议块；
//   · `app-mode-run.js` 落盘只写 `r.text` 字符串，`buildAppMessages` 的数组分支永不命中。
// 旧测试只对读取端用合成历史断言（test/app-mode.js / deepseek-app-contract DS-15），写端零覆盖，
// 于是「功能存在」是假象。本套件用**真实 SSE 帧 → streamAppChat → 真实落盘（临时 home/session）
// → buildAppMessages → 第二轮请求 messages** 的完整往返把读写契约闭合钉死。
//
// 另覆盖：
//   · `latest_reminder` 接线（H-4）：官方形状是 `{role:'latest_reminder'}` **消息**，必须紧跟
//     它所属的 user（不是 system 前缀）；断言两轮请求都注入、且不重复/不污染 system；
//   · 模型回落可见（M-9）：Web banner + done.model，CLI 一行提示 / --json 字段；
//   · 纯函数幂等（`withLatestReminder` 可重复调用不叠加）。
//
// 全部用假 fetch（响应对象由内存 SSE 构造），不触网。
//
// 运行：node test/app-mode-roundtrip.js

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-appmode-roundtrip-'));
// 隔离真实密钥/端点：runAppModeChat 优先读 MINGDAO_APP_BASEURL，凭证走 DEEPSEEK_API_KEY。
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
// 假密钥：只经 x-api-key 发出，本套件所有 fetch 都是内存桩，不会出网。
process.env.DEEPSEEK_API_KEY = 'sk-roundtrip-' + 'x'.repeat(24);
delete process.env.MINGDAO_API_KEY;
fs.mkdirSync(path.join(home, 'sessions'), { recursive: true });

const D = await import(pathToFileURL(path.join(srcDir, 'deepseek-app.js')).href);
const W = await import(pathToFileURL(path.join(srcDir, 'web', 'app-mode.js')).href);
const S = await import(pathToFileURL(path.join(srcDir, 'session.js')).href);
const { runAppModeChat } = await import(pathToFileURL(path.join(srcDir, 'web', 'app-mode-run.js')).href);
const C = await import(pathToFileURL(path.join(srcDir, 'commands', 'app.js')).href);

let passed = 0;
/** @param {string} name */
const ok = (name) => {
  passed += 1;
  console.log(`  ✓ 应用模式往返[${name}]`);
};
// v0.6.10 同款：源码里不放密钥形态字面量。
const FAKE_KEY = (/** @type {string} */ p) => p + 'x'.repeat(24);

/** @type {any[]} 每次假 fetch 收到的请求体（按调用顺序）。 */
let captured = [];
const originalFetch = globalThis.fetch;

/**
 * 一轮「阅读链接」回合的真实 SSE 帧序列（官方块形状，见 docs/DEEPSEEK-APP-API.md §3）。
 * `future_field` 是官方当前未定义、但协议允许透传的未知字段——用来钉「原样深拷贝」。
 */
const ROUND1_FRAMES = [
  { type: 'message_start', message: { usage: { input_tokens: 100 } } },
  {
    type: 'content_block_start',
    index: 0,
    content_block: {
      type: 'server_tool_use',
      id: 'R1',
      name: 'deepseek_read_url',
      input: { action: 'read_link', url: 'https://example.com/a' },
      kind: 'read_link',
      future_field: 'keep-me',
    },
  },
  {
    type: 'content_block_start',
    index: 1,
    content_block: {
      type: 'web_fetch_tool_result',
      tool_use_id: 'R1',
      kind: 'read_link',
      signature: 'SIGNED-PAGE-CONTENT',
      content: {
        type: 'web_fetch_result',
        url: 'https://example.com/a',
        content: { type: 'document', source: { type: 'text', media_type: 'text/plain', data: '' }, title: '页面 A' },
      },
    },
  },
  { type: 'content_block_start', index: 2, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: '第一轮' } },
  { type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: '答案' } },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } },
  { type: 'message_stop' },
];

/** 第二轮只需一条纯文本回答（证明历史里的协议块被带回来了，而不是本轮又抓了一次）。 */
const ROUND2_FRAMES = [
  { type: 'message_start', message: { usage: { input_tokens: 200 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '第二轮答案' } },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } },
  { type: 'message_stop' },
];

/** @param {any[]} frames */
function sseText(frames) {
  return frames.map((f) => `event: ${f.type || 'message'}\ndata: ${JSON.stringify(f)}\n\n`).join('');
}

/** @param {any[]} frames */
function sseResponse(frames) {
  return new Response(sseText(frames), {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
  });
}

/**
 * 用内存 SSE 桩替换全局 fetch，并记录每个请求体。返回还原函数。
 * @param {any[]} frames
 */
function stubFetch(frames) {
  captured = [];
  globalThis.fetch = async (/** @type {any} */ _url, /** @type {any} */ init) => {
    captured.push({ url: String(_url), body: JSON.parse(String(init?.body || '{}')) });
    return sseResponse(frames);
  };
  return () => {
    globalThis.fetch = originalFetch;
  };
}

const APP_CFG = {
  provider: 'deepseek',
  model: 'deepseek-flash',
  appApi: { enabled: true, model: 'deepseek-flash', title: false, readUrl: true, search: false, thinking: false, safetyLevel: 'high' },
};

/**
 * 跑一轮应用模式（真实 runAppModeChat + 真实 appendMessages 落盘）。
 * @param {{cfg?: any, messages?: any[], question: string, file: string, taskId: string}} p
 * @returns {Promise<{sent: any[], entry: any, finished: any[]}>}
 */
async function runRound({ cfg = APP_CFG, messages = [], question, file, taskId }) {
  const sent = [];
  const finished = [];
  const entry = { status: 'running', startedAt: Date.now() };
  await runAppModeChat({
    cfg,
    body: { appMode: true },
    session: { messages, file },
    built: { persistText: question },
    userMessage: question,
    home,
    taskId,
    send: (/** @type {any} */ frame) => sent.push(frame),
    srvlog: () => {},
    entry,
    res: { on: () => {} },
    fs,
    path,
    withSessionLock: async (/** @type {any} */ _file, /** @type {any} */ fn) => fn(),
    appendMessages: (/** @type {any} */ f, /** @type {any} */ msgs) => S.appendMessages(f, msgs),
    renameSessionFile: () => null,
    moveSessionWorkspace: () => {},
    claimSessionKey: () => {},
    chatFailure: (/** @type {any} */ message) => new Error(String(message || 'chat failure')),
    finishChat: (/** @type {any} */ cause) => finished.push(cause || null),
  });
  return { sent, entry, finished };
}

const REMINDER_RE = /^\d{4}-\d{2}-\d{2},[^,]*,[^,]*,Web,中文$/;
// v0.12.1：CLI 走应用接口按 platform=App 上报（官方只接受 App/Web）。星期与语言的强一致由
// test/deepseek-app-contract.js 的 DS-25 逐日扫描保证，这里只钉平台与语言两段。
const CLI_REMINDER_RE = /^\d{4}-\d{2}-\d{2},[^,]*,[^,]*,App,中文$/;

try {
  // =========================================================================
  // ① 传输层：rawBlocks 原样深拷贝 + delta 回填；out.blocks/searches/fetches 保持旧语义
  // =========================================================================
  {
    const r = await D.streamAppChat({
      baseUrl: 'https://example.invalid',
      apiKey: 'k',
      messages: [{ role: 'user', content: '第一轮问题' }],
      fetchImpl: async () => sseResponse(ROUND1_FRAMES),
      timeoutMs: 5000,
    });
    assert.equal(r.ok, true, 'SSE 完整时必须成功');
    assert.ok(Array.isArray(r.rawBlocks), 'streamAppChat 必须返回 rawBlocks 数组');
    assert.deepEqual(
      r.rawBlocks.map((b) => b.type),
      ['server_tool_use', 'web_fetch_tool_result', 'text'],
      'rawBlocks 必须保留**协议原名**（不是 tool_use / fetch_result 的 UI 名）',
    );
    assert.deepEqual(
      r.rawBlocks[2],
      { type: 'text', text: '第一轮答案' },
      'text_delta 必须按 index 累积到对应原始块（而不是只进 out.text）',
    );
    assert.equal(r.rawBlocks[0].future_field, 'keep-me', '未知字段必须原样保留');
    assert.equal(r.rawBlocks[0].id, 'R1', 'server_tool_use.id 必须保留');
    assert.equal(r.rawBlocks[1].tool_use_id, 'R1', '结果块 tool_use_id 必须保留');
    assert.equal(r.rawBlocks[1].signature, 'SIGNED-PAGE-CONTENT', 'web_fetch_tool_result.signature 必须保留');
    // 旧 UI 产物不动：out.blocks 仍是 UI 口径，searches/fetches 仍带 signature。
    assert.deepEqual(r.blocks.map((b) => b.type), ['tool_use', 'fetch_result'], 'out.blocks 必须保持 UI 口径（v0.8.x 渲染不变）');
    assert.equal(r.fetches.length, 1, 'out.fetches 仍保留');
    assert.equal(r.fetches[0].signature, 'SIGNED-PAGE-CONTENT', 'out.fetches 仍能诊断 signature');
    assert.equal(r.text, '第一轮答案', 'out.text 不因 rawBlocks 改动而变化');
    // 深拷贝：改上游事件对象不得污染聚合结果。
    ROUND1_FRAMES[1].content_block.id = 'MUTATED';
    ROUND1_FRAMES[2].content_block.content.url = 'https://example.com/mutated';
    assert.equal(r.rawBlocks[0].id, 'R1', 'rawBlocks 必须是深拷贝（不与事件对象共享引用）');
    assert.equal(r.rawBlocks[1].content.url, 'https://example.com/a', '嵌套对象同样深拷贝');
    ROUND1_FRAMES[1].content_block.id = 'R1';
    ROUND1_FRAMES[2].content_block.content.url = 'https://example.com/a';
    ok('rawBlocks：协议原名 + delta 累积 + signature/未知字段 + 深拷贝；out.blocks 旧语义不变');
  }

  // =========================================================================
  // ② 纯函数：latest_reminder 消息注入（官方形状 / 幂等 / 不改入参）
  // =========================================================================
  {
    const input = [{ role: 'user', content: '问题' }];
    const got = D.withLatestReminder(input, '2026-11-14,星期六,浙江杭州,Web,中文');
    assert.deepEqual(
      got,
      [
        { role: 'latest_reminder', content: '2026-11-14,星期六,浙江杭州,Web,中文' },
        { role: 'user', content: '问题' },
      ],
      'reminder 必须是独立消息、紧贴 user 之前（不是 system 前缀）',
    );
    assert.equal(input.length, 1, '不得修改入参');
    assert.deepEqual(D.withLatestReminder(got, '2026-11-14,星期六,浙江杭州,Web,中文'), got, '重复注入必须幂等（不叠加）');
    const replaced = D.withLatestReminder(got, '2026-11-15,星期日,浙江杭州,Web,中文');
    assert.equal(replaced.length, 2, '文本变化时只替换原 reminder，不新增第二条');
    assert.equal(replaced[0].content, '2026-11-15,星期日,浙江杭州,Web,中文');
    assert.deepEqual(D.withLatestReminder([], 'x'), [], '没有 user 时不注入');
    assert.deepEqual(D.withLatestReminder(input, ''), [input[0]], '空 reminder 不注入');
    assert.equal(D.withLatestReminder(input, '').length, 1, '空 reminder 不新增消息');
    // v0.12.1 真机事故：坏格式（中文语言 + 英文星期）必须**不注入**——发出去就是整轮 400。
    assert.deepEqual(
      D.withLatestReminder(input, '2026-11-14,Saturday,浙江杭州,Web,中文'),
      input,
      '非法 reminder 必须 fail-closed（宁可不注入，也不发 400）',
    );
    assert.equal(
      D.appLatestReminder({ now: new Date(2026, 10, 14), location: '浙江杭州' }),
      '2026-11-14,星期六,浙江杭州,Web,中文',
      'appLatestReminder：本地日期 + 官方五项格式',
    );
    ok('withLatestReminder：紧贴 user / 幂等 / 替换不叠加 / 不改入参 / 空值安全');
  }

  // =========================================================================
  // ③ 往返：第一轮真实 SSE → 真实落盘 → 第二轮请求 messages 含协议块
  // =========================================================================
  {
    const restore1 = stubFetch(ROUND1_FRAMES);
    const file = path.join(home, 'sessions', 'roundtrip.jsonl');
    let round1;
    try {
      round1 = await runRound({ question: '第一轮问题', file, taskId: 'rt-1' });
    } finally {
      restore1();
    }
    assert.equal(round1.finished.length, 1, '一轮只收尾一次');
    assert.equal(round1.finished[0], null, '成功回合的 finishChat 不带 cause');
    const done1 = round1.sent.find((f) => f.type === 'done');
    assert.ok(done1 && done1.ok === true, '成功回合必须发 done.ok:true');
    assert.equal(done1.model, 'deepseek-flash', 'done 帧必须带实际使用的 model（审计 M-9）');
    assert.equal(round1.sent.some((f) => f.type === 'banner'), false, '未回落时不应有回落 banner');

    // 第一轮请求体：reminder 紧贴 user，且 system 不被污染。
    assert.equal(captured.length, 1, '一轮只发 1 次应用接口请求');
    const req1 = captured[0].body;
    assert.deepEqual(
      req1.messages.map((m) => m.role),
      ['latest_reminder', 'user'],
      '第一轮 messages = latest_reminder + user（官方要求紧跟 user）',
    );
    assert.match(req1.messages[0].content, REMINDER_RE, 'reminder 是五项逗号格式');
    assert.equal(req1.messages[1].content, '第一轮问题', 'reminder 后紧跟本轮 user');
    assert.equal(Object.prototype.hasOwnProperty.call(req1, 'system'), false, '不得把 reminder 塞进 system（system 保持空）');

    // 真实落盘：user + assistant 两条；assistant 是原始协议块数组。
    const loaded = S.loadSession(file).messages;
    assert.deepEqual(loaded.map((m) => m.role), ['user', 'assistant'], '落盘只有 user + assistant 两条');
    assert.equal(loaded[0].content, '第一轮问题');
    assert.ok(Array.isArray(loaded[1].content), 'assistant.content 必须是数组（原始协议块），而不是纯文本');
    assert.deepEqual(
      loaded[1].content.map((b) => b.type),
      ['server_tool_use', 'web_fetch_tool_result', 'text'],
      '落盘必须保留协议原名（tool_use/fetch_result 是 UI 名，回传会 400/丢上下文）',
    );
    assert.equal(loaded[1].content[0].id, 'R1', 'server_tool_use.id 落盘不丢');
    assert.equal(loaded[1].content[1].tool_use_id, 'R1', '结果块 tool_use_id 落盘不丢');
    assert.equal(loaded[1].content[1].signature, 'SIGNED-PAGE-CONTENT', 'signature 必须落盘（上一轮页面正文的唯一凭据）');
    assert.equal(loaded[1].content[2].text, '第一轮答案', 'text_delta 已累积进落盘块');
    assert.equal(
      JSON.stringify(loaded[1].content).includes('"type":"tool_use"') || JSON.stringify(loaded[1].content).includes('"type":"fetch_result"'),
      false,
      '落盘数组里不得出现 UI 改名后的类型',
    );
    ok('往返①：SSE → streamAppChat → 真实落盘（协议块 + signature + 累积正文）');

    // —— 第二轮：用落盘历史 buildAppMessages，断言请求里带回协议块 ——
    const restore2 = stubFetch(ROUND2_FRAMES);
    let round2;
    try {
      round2 = await runRound({ messages: loaded, question: '第二轮追问', file, taskId: 'rt-2' });
    } finally {
      restore2();
    }
    const done2 = round2.sent.find((f) => f.type === 'done');
    assert.ok(done2 && done2.ok === true, '第二轮成功');
    const req2 = captured[0].body;
    // 官方：latest_reminder 直接紧跟它所属的 user；历史里的 reminder 不补也可以（只降低缓存命中）。
    assert.deepEqual(
      req2.messages.map((m) => m.role),
      ['user', 'assistant', 'latest_reminder', 'user'],
      '第二轮 messages = 历史(user+assistant) + 本轮 reminder + 本轮 user',
    );
    assert.equal(req2.messages.at(-1).content, '第二轮追问');
    assert.equal(req2.messages.at(-2).role, 'latest_reminder', 'reminder 必须紧贴本轮 user 之前');
    assert.match(req2.messages.at(-2).content, REMINDER_RE, '第二轮 reminder 格式');
    assert.equal(req2.messages.filter((m) => m.role === 'latest_reminder').length, 1, 'reminder 不得重复注入');
    const asst = req2.messages[1];
    assert.equal(asst.role, 'assistant');
    assert.ok(Array.isArray(asst.content), '第二轮回放的 assistant.content 必须是数组');
    assert.deepEqual(
      asst.content.map((b) => b.type),
      ['server_tool_use', 'web_fetch_tool_result', 'text'],
      '第二轮 messages 必须含 server_tool_use / web_fetch_tool_result（不是 UI 名）',
    );
    assert.equal(JSON.stringify(asst.content).includes('SIGNED-PAGE-CONTENT'), true, '第二轮 messages 必须含 signature');
    assert.equal(asst.content[2].text, '第一轮答案', '第二轮仍能拿到上一轮正文');
    assert.equal(Object.prototype.hasOwnProperty.call(req2, 'system'), false, '第二轮同样不污染 system');
    ok('往返②：落盘 → buildAppMessages → 第二轮 messages 含 server_tool_use/signature/web_fetch_tool_result');
  }

  // =========================================================================
  // ④ 模型回落可见（M-9）：Web banner + done.model；纯函数三处同口径
  // =========================================================================
  {
    const fallbackCfg = {
      provider: 'deepseek',
      model: 'deepseek-v4-pro',
      appApi: { enabled: true, model: 'deepseek-v4-pro', title: false },
    };
    const info = D.resolveAppModelInfo(fallbackCfg);
    assert.deepEqual(info, { model: 'deepseek-flash', configured: 'deepseek-v4-pro', fellBack: true }, '回落事实必须可判定');
    assert.deepEqual(W.appModelInfoOf(fallbackCfg), info, 'Web 与 deepseek-app 同口径');
    assert.deepEqual(C.resolveAppModelInfo(fallbackCfg), info, 'CLI 与 deepseek-app 同口径');
    assert.equal(W.appModelInfoOf({ appApi: { model: 'deepseek-flash' } }).fellBack, false, '受支持模型不算回落');
    assert.equal(W.appModelInfoOf({}).fellBack, false, '完全未配置时用默认值不算回落（不刷提示）');

    const restore = stubFetch(ROUND2_FRAMES);
    let round;
    try {
      round = await runRound({
        cfg: fallbackCfg,
        question: '回落问题',
        file: path.join(home, 'sessions', 'fallback.jsonl'),
        taskId: 'rt-3',
      });
    } finally {
      restore();
    }
    const banner = round.sent.find((f) => f.type === 'banner');
    assert.ok(banner, '回落必须发一条可见 banner（不能只写 srvlog）');
    assert.match(String(banner.text), /deepseek-flash/, 'banner 必须说明实际使用的模型');
    assert.match(String(banner.text), /deepseek-v4-pro/, 'banner 必须点名被替换的原模型');
    const done = round.sent.find((f) => f.type === 'done');
    assert.equal(done.model, 'deepseek-flash', 'done 帧必须带实际模型');
    assert.equal(captured[0].body.model, 'deepseek-flash', '请求实际发的是 flash');
    ok('M-9 Web：回落 → banner 可见 + done.model + 请求模型一致');
  }

  // =========================================================================
  // ⑤ CLI 接线：latest_reminder 注入 + 回落提示（--json 不污染 stdout）
  // =========================================================================
  {
    /** @type {any} */
    let seen = null;
    const fakeStream = async (/** @type {any} */ opts) => {
      seen = opts;
      return { ok: true, text: '答案', thinking: '', title: '', searches: [], citations: [], fetches: [], usage: null, stopReason: 'end_turn' };
    };
    const baseOverrides = () => ({
      cfg: { provider: 'deepseek', model: 'deepseek-flash' },
      resolveProviderConfig: () => ({ baseUrl: 'https://api.deepseek.com', apiKey: FAKE_KEY('sk-test-'), envHint: 'DEEPSEEK_API_KEY' }),
      streamAppChat: fakeStream,
      recordUsage: () => ({ ok: true }),
      checkCostGuard: () => null,
    });

    // ⑤-1 正常模型：reminder 注入、--json 仍是旧 8 字段形状（不因新增功能改变正常输出）。
    {
      let output = '';
      const prev = process.exitCode;
      process.exitCode = 0;
      try {
        await C.handleApp('app', ['问题', '--json'], {
          ...baseOverrides(),
          out: { write: (/** @type {string} */ t) => { output += t; }, print: (/** @type {string} */ t = '') => { output += `${t}\n`; } },
        });
      } finally {
        process.exitCode = prev;
      }
      assert.ok(seen, 'fake streamAppChat 必须被调用');
      assert.deepEqual(seen.messages.map((/** @type {any} */ m) => m.role), ['latest_reminder', 'user'], 'CLI 必须注入 reminder（紧贴 user）');
      assert.match(seen.messages[0].content, CLI_REMINDER_RE, 'CLI reminder 格式（platform=App）');
      assert.equal(seen.messages[1].content, '问题');
      assert.equal(seen.system, undefined, 'CLI 不传 system（reminder 不塞 system）');
      const payload = JSON.parse(output);
      assert.deepEqual(
        Object.keys(payload).sort(),
        ['citations', 'fetches', 'searches', 'stopReason', 'text', 'thinking', 'title', 'usage'],
        '未回落时 --json 仍恰好 8 字段（旧语义不变）',
      );
      ok('CLI：latest_reminder 注入 + 正常模型 --json 形状不变');
    }

    // ⑤-2 回落（人读模式）：stdout 一行提示，点名原模型与 flash。
    {
      let output = '';
      const prev = process.exitCode;
      process.exitCode = 0;
      try {
        await C.handleApp('app', ['问题'], {
          ...baseOverrides(),
          cfg: { provider: 'deepseek', model: 'deepseek-v4-pro', appApi: { model: 'deepseek-v4-pro' } },
          out: { write: (/** @type {string} */ t) => { output += t; }, print: (/** @type {string} */ t = '') => { output += `${t}\n`; } },
        });
      } finally {
        process.exitCode = prev;
      }
      assert.match(output, /提示：应用模式仅支持 deepseek-flash/, 'CLI 必须打印一行回落提示');
      assert.match(output, /deepseek-v4-pro/, '提示必须点名被替换的原模型');
      assert.equal(seen.model, 'deepseek-flash', 'CLI 实际发 flash');
      ok('CLI：回落打印一行可见提示（原模型 → deepseek-flash）');
    }

    // ⑤-3 回落（--json）：提示不能污染 stdout，改为 model/fellBackFrom 字段。
    {
      let output = '';
      const prev = process.exitCode;
      process.exitCode = 0;
      try {
        await C.handleApp('app', ['问题', '--json'], {
          ...baseOverrides(),
          cfg: { provider: 'deepseek', model: 'deepseek-v4-pro', appApi: { model: 'deepseek-v4-pro' } },
          out: { write: (/** @type {string} */ t) => { output += t; }, print: (/** @type {string} */ t = '') => { output += `${t}\n`; } },
        });
      } finally {
        process.exitCode = prev;
      }
      const payload = JSON.parse(output); // 解析失败即说明 stdout 被提示行污染
      assert.equal(payload.model, 'deepseek-flash', '--json 回落时必须带 model 字段');
      assert.equal(payload.fellBackFrom, 'deepseek-v4-pro', '--json 回落时必须带 fellBackFrom');
      ok('CLI：--json 回落字段（stdout 仍是纯 JSON）');
    }
  }

  console.log(`\n应用模式往返套件：${passed} 项全部通过`);
} finally {
  globalThis.fetch = originalFetch;
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    fs.rmSync(home, { recursive: true, force: true });
  } catch {}
}
