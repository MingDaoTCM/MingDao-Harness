// v0.12.6（MDH-M-001）应用模式闸门契约套件。
//
// 旧契约（v0.8.1）把 `appApi.enabled` 解释成「默认预开启」：`appModeEnabled(cfg) ||
// supportsAppTools(runModel)` 的 OR 让「配置关闭 + flash 模型」仍能进入应用端点——直接 API
// 请求可绕过总开关，与「配置关闭即不发往应用端点」矛盾。v0.12.6 起 `resolveAppGate` 是唯一
// 判定：硬总闸 = 本轮显式开启 && 配置总开关；被拒时给可读原因，不静默走 Agent；模型不支持的
// 回落（resolveAppModel → flash + 可见 banner）是另一层，保持不变。
//
// 覆盖：纯函数矩阵 + 真实 HTTP（配置关/开两个服务）：/api/state 的 appMode/appModeGate、
// 被拒 error 帧且零应用/Agent 请求、开启 + 本轮关 → Agent 路径、回落仍进入、缺 Key。
//
// 运行：node test/app-gate.js（全程假 fetch/本地桩，临时 MINGDAO_HOME，零真实费用）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const load = (/** @type {string} */ rel) => import(pathToFileURL(path.join(srcDir, rel)).href);
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-app-gate-'));
process.env.MINGDAO_HOME = home;
delete process.env.DEEPSEEK_API_KEY;
delete process.env.MINGDAO_API_KEY;

const FAKE = (/** @type {string} */ p) => p + 'x'.repeat(20);
const A = await load('web/app-mode.js');
const { saveConfig } = await load('config.js');
const { setStoredKey } = await load('credentials.js');
const { runWebServer } = await load('web/server.js');

let passed = 0;
/** @param {string} name */
const ok = (name) => {
  passed += 1;
  console.log(`  ✓ 应用模式闸门[${name}]`);
};
const eq = (/** @type {any} */ a, /** @type {any} */ b, /** @type {string} */ msg) => assert.deepEqual(a, b, msg);
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

// ===========================================================================
// ① 纯函数矩阵：硬总闸（配置关闭不得被 flash / 显式请求绕过）
// ===========================================================================
{
  const off = { appApi: { enabled: false, model: 'deepseek-flash' } };
  const on = { appApi: { enabled: true, model: 'deepseek-flash' } };
  const turnOn = { appMode: true };
  const turnOff = { appMode: false };

  // 配置关 + 本轮开 + deepseek-flash → 旧 OR 会放行；新契约必须拒绝并给原因。
  const g1 = A.resolveAppGate(off, turnOn, 'deepseek-flash');
  eq([g1.run, g1.code, g1.requested, g1.enabled], [false, 'config-disabled', true, false], '配置关 + 本轮开 + flash：不进入（旧 OR 缺陷）');
  assert.match(String(g1.reason), /appApi\.enabled/, '拒绝原因必须点名总开关 appApi.enabled');
  assert.match(String(g1.reason), /未调用应用接口/, '拒绝原因必须说明没有调用应用接口');
  ok('① 配置关 + 本轮开 + deepseek-flash → run=false / config-disabled + 可读原因');

  const g2 = A.resolveAppGate(off, turnOff, 'deepseek-flash');
  eq([g2.run, g2.code, g2.requested], [false, 'config-disabled', false], '配置关 + 本轮关：不进入（状态接口也能拿到禁用原因）');
  ok('② 配置关 + 本轮关 → run=false / config-disabled（状态可解释）');

  const g3 = A.resolveAppGate(on, turnOff, 'deepseek-flash');
  eq([g3.run, g3.code, g3.requested, g3.enabled], [false, 'not-requested', false, true], '配置开 + 本轮关：不进入');
  eq(g3.reason, '', '本轮未开（且配置已开）不是错误，不产生拒绝文案');
  ok('③ 配置开 + 本轮关 → run=false / not-requested（不进入，无错误）');

  const g4 = A.resolveAppGate(on, turnOn, 'deepseek-flash');
  eq([g4.run, g4.code, g4.modelSupported, g4.runModelSupported, g4.appModel], [true, 'ok', true, true, 'deepseek-flash'], '配置开 + 本轮开 + 支持模型：进入');
  eq(g4.reason, '', '放行时无 reason');
  ok('④ 配置开 + 本轮开 + deepseek-flash → run=true / ok');

  // 关键口径（lead 2026-12-20 确认）：不支持 runModel 不拒绝——由 resolveAppModel 回落 flash，
  // 可见 banner 照旧（v0.11.1 M-9）。gate 只断言「解析后的 appModel 支持」。
  const onPro = { model: 'deepseek-v4-pro', appApi: { enabled: true, model: 'deepseek-v4-pro' } };
  const g5 = A.resolveAppGate(onPro, turnOn, 'deepseek-v4-pro');
  eq([g5.run, g5.code, g5.modelSupported, g5.runModelSupported], [true, 'ok', true, false], '配置开 + 本轮开 + 不支持的 runModel：仍进入（回落）');
  eq([g5.appModel, g5.configured, g5.fellBack], ['deepseek-flash', 'deepseek-v4-pro', true], 'gate 披露回落事实：appModel=flash / fellBack=true');
  assert.match(String(g5.reason), /^$/, '回落不是拒绝：reason 为空（走 banner 不是 error）');
  ok('⑤ 配置开 + 本轮开 + 不支持的模型 → 仍进入（appModel=flash、fellBack=true，banner 照旧）');

  const g6 = A.resolveAppGate({ appApi: { enabled: true, model: 'custom-deepseek-flash-experimental' } }, turnOn, 'deepseek-flash');
  eq([g6.run, g6.appModel, g6.fellBack], [true, 'deepseek-flash', true], '伪冒 flash 名字被 resolveAppModel 精确表回落，gate 不因 runModel 拒绝');
  ok('⑥ 伪冒 flash 模型名 → resolveAppModel 回落 flash 后仍放行（能力表精确匹配）');

  const g7 = A.resolveAppGate({ appApi: { enabled: 'true', model: 'deepseek-flash' } }, turnOn, 'deepseek-flash');
  eq([g7.run, g7.code, g7.enabled], [false, 'config-disabled', false], '字符串 "true" 不算配置开启（只认字面量 true）');
  ok('⑦ 配置 enabled="true"（字符串）→ 仍按关闭处理，不给 flash 绕过机会');

  // 状态接口口径：body=null → 只看配置事实（requested=false），enabled/reason 可读。
  const stOff = A.resolveAppGate(off, null, 'deepseek-flash');
  eq([stOff.enabled, stOff.requested, stOff.run, stOff.code], [false, false, false, 'config-disabled'], '状态口径：appMode=配置开关（off）');
  const stOn = A.resolveAppGate(on, null, 'deepseek-flash');
  eq([stOn.enabled, stOn.requested, stOn.run, stOn.code, stOn.appModel], [true, false, false, 'not-requested', 'deepseek-flash'], '状态口径：appMode=配置开关（on）+ 实际模型');
  ok('⑧ 状态接口口径与 chat 入口共用 resolveAppGate（body=null：enabled/appModel/reason）');

  // 旧调用名兼容：shouldRunAppMode 必须与 resolveAppGate().run 完全一致（不留第二套 OR）。
  for (const [cfg, body, model] of /** @type {any[]} */ ([[off, turnOn, 'deepseek-flash'], [on, turnOn, 'deepseek-flash'], [on, turnOff, 'deepseek-flash'], [onPro, turnOn, 'deepseek-v4-pro']])) {
    eq(A.shouldRunAppMode(body, cfg, model), A.resolveAppGate(cfg, body, model).run, 'shouldRunAppMode 只是 resolveAppGate().run 的别名');
  }
  ok('⑨ shouldRunAppMode 仅是 resolveAppGate().run 别名（无第二套 OR 判据）');

  // 数据接收方披露（UI title 用）：默认官方；显式配置自定义 https 端点时如实显示。
  // v0.14.0（审计 M-11）：接收方带实际 origin，官方/自定义由 origin 精确比较（不再是子串正则）。
  eq(A.resolveAppGate(on, turnOn, 'deepseek-flash').recipient, 'DeepSeek 应用接口（https://api.deepseek.com）', '默认数据接收方 = DeepSeek 应用接口 + 实际 origin');
  eq(A.resolveAppGate(on, turnOn, 'deepseek-flash').recipientOfficial, true, '默认官方 origin 标为 official');
  const custom = A.resolveAppGate({ appApi: { enabled: true, model: 'deepseek-flash', baseUrl: 'https://gateway.example.com/app' } }, turnOn, 'deepseek-flash');
  eq(custom.recipient, '自定义端点 https://gateway.example.com', '显式自定义端点必须如实披露实际 origin（不显示完整路径）');
  eq(custom.recipientOfficial, false, '自定义端点不得标为官方');
  eq(A.resolveAppGate({ appApi: { enabled: true, model: 'deepseek-flash', baseUrl: 'https://api.deepseek.com/v1' } }, turnOn, 'deepseek-flash').recipient, 'DeepSeek 应用接口（https://api.deepseek.com）', '官方端点仍显示 DeepSeek 应用接口 + origin');
  ok('⑩ 数据接收方披露：默认官方 / 自定义端点 / 官方别名');
}

// ===========================================================================
// ② 真实 HTTP：本地 Anthropic / OpenAI 兼容桩
// ===========================================================================
/** @type {any[]} */
const appCalls = [];
/** @type {any[]} */
const agentCalls = [];
const stub = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    const url = String(req.url || '');
    let parsed = {};
    try {
      parsed = JSON.parse(body);
    } catch {}
    if (url === '/approot/anthropic/v1/messages') {
      appCalls.push({ url, body: parsed, headers: req.headers });
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      /** @param {any} o */
      const ev = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
      ev({ type: 'message_start', message: { usage: { input_tokens: 12 } } });
      ev({ type: 'content_block_start', index: 0, content_block: { type: 'text' } });
      ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '闸门放行的应用回答' } });
      ev({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } });
      ev({ type: 'message_stop' });
      res.end();
      return;
    }
    if (url === '/v1/chat/completions') {
      agentCalls.push({ url, body: parsed });
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '普通 Agent 回答' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 3 } })}\n\n`);
      res.end('data: [DONE]\n\n');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: [], object: 'list', n_ctx: 32768 }));
  });
});
await new Promise((r) => stub.listen(0, '127.0.0.1', r));
const stubPort = /** @type {import('node:net').AddressInfo} */ (stub.address()).port;
process.env.MINGDAO_APP_BASEURL = `http://127.0.0.1:${stubPort}/approot`;

/**
 * 启动一个 Web 服务（临时 home 已设为 MINGDAO_HOME）。
 * @returns {Promise<{srv: any, base: string}>}
 */
async function startServer() {
  const srv = await runWebServer({ host: '127.0.0.1', port: 0, authToken: null });
  assert.ok(srv, 'runWebServer 必须返回 server（配置已写入）');
  if (!srv.listening) await new Promise((r) => srv.once('listening', r));
  const base = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (srv.address()).port}`;
  return { srv, base };
}

/**
 * 发一轮 chat 并读完 SSE 帧。
 * @param {string} base
 * @param {any} body
 * @returns {Promise<any[]>}
 */
async function chat(base, body) {
  const resp = await fetch(base + '/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  assert.equal(resp.status, 200, 'chat 必须返回 200（SSE）');
  /** @type {any[]} */
  const frames = [];
  const reader = /** @type {any} */ (resp.body).getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl = buf.indexOf('\n');
    while (nl >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line.startsWith('data:')) {
        try {
          frames.push(JSON.parse(line.slice(5)));
        } catch {}
      }
      nl = buf.indexOf('\n');
    }
  }
  return frames;
}

// ===========================================================================
// ③ 配置关闭服务：/api/state 报关闭；显式 appMode 请求被拒（error 帧 + 原因，零应用/Agent 请求）
// ===========================================================================
{
  saveConfig({
    provider: 'custom',
    model: 'deepseek-flash',
    baseUrl: `http://127.0.0.1:${stubPort}/v1`,
    permission: 'auto',
    contextBudget: 32000,
    appApi: { enabled: false, model: 'deepseek-flash' },
  });
  assert.equal(setStoredKey('custom', FAKE('sk-test-gate-custom-')).ok, true, '写入 custom 测试密钥');
  assert.equal(setStoredKey('deepseek', FAKE('sk-test-gate-deepseek-')).ok, true, '写入 deepseek 测试密钥');

  const { srv, base } = await startServer();
  try {
    // ③-1 /api/state：硬总闸语义（不再因 flash 模型显示为开启）
    const st = await (await fetch(base + '/api/state')).json();
    eq(st.appMode, false, '/api/state.appMode 必须是配置开关（关）——不再 OR flash 模型');
    assert.ok(st.appModeGate, '/api/state 必须带 appModeGate 细节');
    eq([st.appModeGate.enabled, st.appModeGate.appModel, st.appModeGate.modelSupported], [false, 'deepseek-flash', true], 'appModeGate 披露 enabled=false / 实际模型 / 模型支持');
    assert.match(String(st.appModeGate.reason), /appApi\.enabled/, 'appModeGate.reason 必须可读（为什么关）');
    ok('⑪ /api/state：配置关 → appMode=false（硬开关）+ appModeGate 可读原因，不再被 flash 绕过显示为开');

    // ③-2 显式 appMode：必须拒绝，不是静默走 Agent，也不是打应用端点。
    const appBefore = appCalls.length;
    const agentBefore = agentCalls.length;
    const rejected = await chat(base, { message: '配置关却想开应用模式', appMode: true, search: true });
    const err = rejected.find((f) => f.type === 'error');
    assert.ok(err, '被闸门拒绝必须发 error 帧（不能静默走 Agent）');
    assert.match(String(err.message), /应用模式未开启/, 'error 文案必须说明应用模式未开启');
    assert.match(String(err.message), /appApi\.enabled/, 'error 文案必须点名配置总开关 appApi.enabled');
    assert.match(String(err.message), /未调用应用接口/, 'error 文案必须说明没有调用应用接口');
    eq(appCalls.length, appBefore, '配置关 + 本轮开：绝不得进入应用端点');
    eq(agentCalls.length, agentBefore, '配置关 + 本轮开：也不得静默回退到 Agent 端点');
    eq(rejected.some((f) => f.type === 'text'), false, '被拒回合不得产出正文帧');
    eq(rejected.some((f) => f.type === 'done' && f.ok === true), false, '被拒回合不得发成功 done');
    ok('⑫ 配置关 + 本轮开 + flash：error 帧含 appApi.enabled 原因 / 零应用请求 / 零 Agent 请求 / 无成功 done');

    // ③-3 不带 appMode：普通 Agent 路径照常可用（证明只拒“显式开但配置关”，不是全站禁聊）。
    const plain = await chat(base, { message: '普通消息' });
    const types = plain.map((f) => f.type);
    eq([types.includes('text'), types.includes('done')], [true, true], '不带 appMode 的普通消息仍走 Agent 路径（text+done）');
    assert.ok(agentCalls.length > agentBefore, '普通消息应打到 Agent 端点（可能含标题/分类等辅助调用）');
    eq(appCalls.length, appBefore, '普通消息不得命中应用端点');
    ok('⑬ 配置关 + 本轮关（不带 appMode）→ 原 Agent 路径照常（text/done）');
  } finally {
    await new Promise((r) => srv.close(r));
  }
}

// ===========================================================================
// ④ 配置开启服务（appApi.model=deepseek-v4-pro 不支持）：回落 flash 仍进入 + 本轮关 Agent
// ===========================================================================
{
  saveConfig({
    provider: 'custom',
    model: 'deepseek-flash',
    baseUrl: `http://127.0.0.1:${stubPort}/v1`,
    permission: 'auto',
    contextBudget: 32000,
    // 配置开 + appApi.model 不受支持 → gate 放行，app-mode-run 走回落 banner（v0.11.1 M-9）。
    appApi: { enabled: true, model: 'deepseek-v4-pro' },
  });
  const { srv, base } = await startServer();
  try {
    // ④-1 /api/state：配置开 → appMode=true，gate 披露回落事实
    const st = await (await fetch(base + '/api/state')).json();
    eq(st.appMode, true, '配置开 → /api/state.appMode=true');
    eq(
      [st.appModeGate.enabled, st.appModeGate.appModel, st.appModeGate.configured, st.appModeGate.fellBack, st.appModeGate.modelSupported, st.appModeGate.runModelSupported],
      [true, 'deepseek-flash', 'deepseek-v4-pro', true, true, true],
      'appModeGate 披露：实际模型 flash、配置 pro 被回落、解析后的模型受支持',
    );
    ok('⑭ /api/state：配置开 → appMode=true + appModeGate（appModel=flash / fellBack=true）');

    // ④-2 配置开 + 本轮开：进入应用端点；不支持的配置模型回落 flash 并给可见 banner。
    const appBefore = appCalls.length;
    const frames = await chat(base, { message: '应用问题', appMode: true });
    eq(appCalls.length, appBefore + 1, '配置开 + 本轮开：应进入应用端点（一轮 1 次）');
    eq(appCalls[appCalls.length - 1].body.model, 'deepseek-flash', 'appApi.model=pro 不受支持 → 实际请求 flash（回落）');
    const banner = frames.filter((f) => f.type === 'banner').find((f) => /deepseek-flash|deepseek-v4-pro/.test(String(f.text || '')));
    assert.ok(banner, '回落必须发可见 banner（v0.11.1 M-9 不可回退）');
    assert.match(String(banner.text), /deepseek-v4-pro/, 'banner 必须点名被替换的配置模型');
    assert.match(String(banner.text), /deepseek-flash/, 'banner 必须说明实际模型');
    const done = frames.find((f) => f.type === 'done');
    eq([done && done.ok, done && done.model], [true, 'deepseek-flash'], 'done.ok=true + done.model=实际模型 flash');
    eq(frames.some((f) => f.type === 'error'), false, '回落不是错误：不得发 error 帧');
    ok('⑮ 配置开 + 本轮开 + appApi.model 不支持 → 回落 flash 进入应用端点（banner + done.model，无 error）');

    // ④-3 配置开 + 本轮关 → 不进入应用端点，走 Agent 路径
    const appBefore2 = appCalls.length;
    const agentBefore = agentCalls.length;
    const plain = await chat(base, { message: '普通消息' });
    const types = plain.map((f) => f.type);
    eq([types.includes('text'), types.includes('done')], [true, true], '配置开 + 本轮关：Agent 路径 text+done');
    eq(appCalls.length, appBefore2, '配置开 + 本轮关：不得进入应用端点');
    assert.ok(agentCalls.length > agentBefore, '配置开 + 本轮关：走 Agent 端点');
    ok('⑯ 配置开 + 本轮关 → 不进入应用端点，原 Agent 路径照常');

    // ④-4 缺 Key（配置开 + 本轮开 + 模型支持）：可读 error 文案、零应用请求。
    assert.equal(setStoredKey('deepseek', '').ok, true, '删除 deepseek 测试密钥');
    const appBefore3 = appCalls.length;
    const noKey = await chat(base, { message: '缺 Key 的应用模式', appMode: true });
    const noKeyErr = noKey.find((f) => f.type === 'error');
    assert.ok(noKeyErr, '缺 Key 必须给 error 帧（不静默走 Agent）');
    eq(noKeyErr.message, A.APP_NO_KEY_MESSAGE, '缺 Key 文案与 CLI/常量一致（含 mingdao key set deepseek）');
    eq(appCalls.length, appBefore3, '缺 Key 不得发应用请求');
    eq(noKey.some((f) => f.type === 'text'), false, '缺 Key 不得产出正文帧');
    ok('⑰ 配置开 + 本轮开 + 缺 Key → APP_NO_KEY_MESSAGE error 帧，零应用请求');
  } finally {
    await new Promise((r) => srv.close(r));
  }
}

// 清理
await new Promise((r) => stub.close(r));
for (let i = 0; i < 3; i += 1) {
  try {
    fs.rmSync(home, { recursive: true, force: true });
    break;
  } catch {
    await sleep(120);
  }
}

console.log(`✅ test/app-gate.js：${passed} 项通过（resolveAppGate 硬总闸矩阵 + 配置关/开真实 HTTP 契约 + 回落/缺 Key/本轮关）`);
process.exit(0);
