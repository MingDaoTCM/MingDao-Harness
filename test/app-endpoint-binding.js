// v0.12.6（道A）回归：审计 H-03 —— 应用模式 Key 不得发往其他服务商 baseUrl。
//
// 缺陷：`resolveProviderConfig(cfg, 'deepseek-flash')` 用**全局 cfg.baseUrl** 覆盖 provider 预设，
// 而 apiKey 按 provider 名（deepseek）解析。配置 `{provider:'openai', baseUrl:'https://api.openai.com/v1',
// model:'gpt-5'}` 时，应用模式回落 deepseek-flash、拿 DeepSeek Key，却把请求发往 api.openai.com。
//
// 修复口径：
//   · 应用模式端点只由 `MINGDAO_APP_BASEURL` > `appApi.baseUrl` > 官方 `https://api.deepseek.com` 决定；
//   · 全局 cfg.baseUrl / provider / customModels 不参与，也不进入 origin 允许列表；
//   · 请求前校验最终 origin ∈ 允许列表（官方 + 显式 appApi.baseUrl / 环境变量的 origin）；非法即
//     fail-closed（可读错误、零网络）——CLI、Web、provider.appChat 三条路径同一判据。
//
// 运行：node test/app-endpoint-binding.js（离线；假 streamAppChat / 假 fetch；临时 MINGDAO_HOME）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-app-endpoint-'));
const savedEnv = {};
for (const k of ['MINGDAO_HOME', 'MINGDAO_APP_BASEURL', 'DEEPSEEK_API_KEY', 'OPENAI_API_KEY', 'MINGDAO_API_KEY']) {
  savedEnv[k] = process.env[k];
}
process.env.MINGDAO_HOME = home;
delete process.env.MINGDAO_APP_BASEURL;
delete process.env.MINGDAO_API_KEY;
const DEEP_KEY = 'sk-deepseek-endpoint-' + 'x'.repeat(24);
const OPENAI_KEY = 'sk-openai-must-not-leak-' + 'x'.repeat(20);
process.env.DEEPSEEK_API_KEY = DEEP_KEY;
process.env.OPENAI_API_KEY = OPENAI_KEY;

const load = (/** @type {string} */ rel) => import(pathToFileURL(path.join(srcDir, rel)).href);
const D = await load('deepseek-app.js');
const P = await load('providers/index.js');
const C = await load('commands/app.js');
const W = await load('web/app-mode-run.js');
const Config = await load('config.js');

let passed = 0;
/** @param {string} name */
const ok = (name) => {
  passed += 1;
  console.log(`  ✓ ${name}`);
};

const LEAK_CFG = { provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-5' };

// ===========================================================================
// ① 纯函数：端点只认 appApi.baseUrl / env / 官方默认根；allowlist 含官方不含全局 baseUrl
// ===========================================================================
{
  // 基线复现（旧链路的缺陷形态）：resolveProviderConfig 把 DeepSeek Key 配到 openai baseUrl 上。
  const raw = P.resolveProviderConfig(LEAK_CFG, 'deepseek-flash');
  assert.equal(raw.baseUrl, 'https://api.openai.com/v1', '基线：旧 resolveProviderConfig 被全局 baseUrl 覆盖');
  assert.equal(raw.apiKey, DEEP_KEY, '基线：apiKey 按 deepseek 解析');

  const ep = D.resolveAppEndpoint(LEAK_CFG);
  assert.equal(ep.ok, true);
  assert.equal(ep.baseUrl, 'https://api.deepseek.com', '应用模式默认端点必须是官方根（不是 cfg.baseUrl）');
  assert.equal(ep.origin, 'https://api.deepseek.com');
  assert.equal(ep.source, 'default');
  assert.equal(ep.allowedOrigins.includes('https://api.openai.com'), false, '全局 cfg.baseUrl 的 origin 不得进入允许列表');

  const ap = P.resolveAppProviderConfig(LEAK_CFG, { model: 'deepseek-flash' });
  assert.equal(ap.ok, true);
  assert.equal(ap.baseUrl, 'https://api.deepseek.com');
  assert.equal(new URL(ap.baseUrl).origin, 'https://api.deepseek.com', '最终 URL 的 origin 必须是 api.deepseek.com');
  assert.equal(ap.baseUrl.includes('api.openai.com'), false, '绝不能拼出 api.openai.com');
  assert.equal(ap.apiKey, DEEP_KEY, 'Key 仍是 DeepSeek 凭据（与端点绑定）');
  ok('H-03 纯函数：openai 全局配置 + gpt-5 → 应用端点仍为 https://api.deepseek.com（非 api.openai.com）');

  // appApi.baseUrl 覆盖生效（只允许 https；显式 origin 才进允许列表）
  const ov = D.resolveAppEndpoint({ ...LEAK_CFG, appApi: { baseUrl: 'https://gateway.example.com/app' } });
  assert.equal(ov.ok, true);
  assert.equal(ov.baseUrl, 'https://gateway.example.com/app', 'appApi.baseUrl 必须生效');
  assert.equal(ov.origin, 'https://gateway.example.com');
  assert.equal(ov.source, 'config');
  assert.equal(ov.allowedOrigins.includes('https://gateway.example.com'), true, '显式 appApi.baseUrl origin 进入允许列表');
  assert.equal(ov.allowedOrigins.includes('https://api.openai.com'), false, '全局 baseUrl 仍不在列表');

  // 同一 origin 的路径写法（/v1、/anthropic/v1）归一为 API 根，不重复拼接
  const pathVariant = D.resolveAppEndpoint({ appApi: { baseUrl: 'https://api.deepseek.com/v1' } });
  assert.equal(pathVariant.ok, true);
  assert.equal(pathVariant.baseUrl, 'https://api.deepseek.com');
  ok('H-03 appApi.baseUrl 覆盖生效；同 origin 的 /v1 写法归一为 API 根');

  // 显式环境变量覆盖优先于 appApi.baseUrl（自托管网关/测试桩的既有注入点）
  process.env.MINGDAO_APP_BASEURL = 'https://stub.example.invalid/approot';
  try {
    const envEp = D.resolveAppEndpoint({ appApi: { baseUrl: 'https://gateway.example.com/app' } });
    assert.equal(envEp.ok, true);
    assert.equal(envEp.baseUrl, 'https://stub.example.invalid/approot', 'MINGDAO_APP_BASEURL 优先');
    assert.equal(envEp.source, 'env');
  } finally {
    delete process.env.MINGDAO_APP_BASEURL;
  }
  ok('H-03 MINGDAO_APP_BASEURL 显式注入优先（既有自托管/测试桩能力保留）');

  // 非法 origin fail-closed：http 非回环 / userinfo / 非 http(s) / 非 URL
  for (const bad of [
    'http://evil.example/v1',
    'http://api.deepseek.com/v1',
    'https://user:pw@api.deepseek.com/v1',
    'ftp://api.deepseek.com/v1',
    'javascript:alert(1)',
    'not a url',
  ]) {
    const r = D.resolveAppEndpoint({ appApi: { baseUrl: bad } });
    assert.equal(r.ok, false, `${bad} 必须被拒绝`);
    assert.equal(r.code, 'APP_ENDPOINT_REJECTED');
    assert.match(String(r.error), /fail-closed|未发送任何请求/, '拒绝文案必须明确 fail-closed / 未发请求');
  }
  // allowlist 判定本身：官方 origin 才默认允许；协议不同也不允许
  assert.equal(D.isAppEndpointOriginAllowed('https://api.deepseek.com'), true);
  assert.equal(D.isAppEndpointOriginAllowed('https://api.openai.com'), false, 'openai origin 不在默认允许列表');
  assert.equal(D.isAppEndpointOriginAllowed('http://api.deepseek.com'), false, '协议必须一致');
  assert.equal(
    D.isAppEndpointOriginAllowed('https://gateway.example.com', ['https://api.deepseek.com', 'https://gateway.example.com']),
    true,
  );
  ok('H-03 非法 origin fail-closed（http 非回环 / userinfo / 非 http(s) / 非 URL）；allowlist 精确比较 origin');

  // 归一化后的 appApi.baseUrl 经 loadConfig 保留（不会被 normalizeAppApi 丢掉）
  Config.saveConfig({ ...LEAK_CFG, appApi: { baseUrl: 'https://gateway.example.com/app' } });
  const loaded = Config.loadConfig();
  assert.equal(loaded.appApi.baseUrl, 'https://gateway.example.com/app', 'loadConfig 必须保留 appApi.baseUrl');
  const loadedEp = P.resolveAppProviderConfig(loaded, { model: 'deepseek-flash' });
  assert.equal(loadedEp.ok, true);
  assert.equal(loadedEp.baseUrl, 'https://gateway.example.com/app');
  assert.equal(loadedEp.baseUrl.includes('api.openai.com'), false, '即使配置 provider=openai，应用端点也不得用全局 baseUrl');
  ok('H-03 env/config 归一：loadConfig 保留 appApi.baseUrl，应用端点仍不碰全局 baseUrl');
}

// ===========================================================================
// ② CLI 路径（真实 resolveProviderConfig + 假 streamAppChat，零网络）
// ===========================================================================
{
  /** 跑一次 CLI，捕获 stdout/退出码。 */
  async function runCli(/** @type {string[]} */ argv, /** @type {any} */ cfg, /** @type {any} */ extra = {}) {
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
      const ret = await C.handleApp('app', argv, {
        cfg,
        // 真实 resolveProviderConfig —— 旧实现正是它把 cfg.baseUrl 带进应用端点。
        resolveProviderConfig: (/** @type {any} */ c, /** @type {string} */ m) => P.resolveProviderConfig(c, m),
        recordUsage: () => ({ ok: true }),
        checkCostGuard: () => null,
        ...extra,
        out,
      });
      return { ret, exitCode: Number(process.exitCode || 0), output };
    } finally {
      process.exitCode = prev;
    }
  }
  const CLI_OK = {
    ok: true, text: '答案', thinking: '', title: '', searches: [], citations: [], fetches: [], usage: null, stopReason: 'end_turn',
  };

  // CLI-1：provider=openai + baseUrl=api.openai.com + model=gpt-5 → 请求发往 DeepSeek，Key 为 DeepSeek Key
  {
    /** @type {any} */ let seen = null;
    const r = await runCli(['问题', '--json'], LEAK_CFG, {
      streamAppChat: async (/** @type {any} */ o) => {
        seen = o;
        return CLI_OK;
      },
    });
    assert.equal(r.exitCode, 0, `CLI 应成功：${r.output}`);
    assert.ok(seen, '必须调用 streamAppChat');
    assert.equal(seen.baseUrl, 'https://api.deepseek.com', 'CLI 请求端点必须是 DeepSeek 官方根');
    assert.equal(new URL(seen.baseUrl).origin, 'https://api.deepseek.com');
    assert.equal(seen.baseUrl.includes('api.openai.com'), false, '绝不能是 api.openai.com');
    assert.equal(seen.apiKey, DEEP_KEY, 'CLI 用的是 DeepSeek Key');
    assert.equal(seen.model, 'deepseek-flash', '模型回落仍生效');
    ok('H-03 CLI：provider=openai + baseUrl=api.openai.com → 实际请求 https://api.deepseek.com（DeepSeek Key）');
  }

  // CLI-2：appApi.baseUrl 覆盖生效；即使注入的 resolver 仍返回 openai baseUrl 也不得采用
  {
    /** @type {any} */ let seen = null;
    const cfg = { ...LEAK_CFG, appApi: { model: 'deepseek-flash', baseUrl: 'https://gateway.example.com/app' } };
    const r = await runCli(['问题', '--json'], cfg, {
      resolveProviderConfig: () => ({ baseUrl: 'https://api.openai.com/v1', apiKey: DEEP_KEY, envHint: 'DEEPSEEK_API_KEY' }),
      streamAppChat: async (/** @type {any} */ o) => {
        seen = o;
        return CLI_OK;
      },
    });
    assert.equal(r.exitCode, 0);
    assert.equal(seen.baseUrl, 'https://gateway.example.com/app', 'appApi.baseUrl 覆盖生效（resolver 的 baseUrl 被忽略）');
    assert.equal(seen.apiKey, DEEP_KEY);
    ok('H-03 CLI：appApi.baseUrl 覆盖生效，resolver 返回的 baseUrl 不参与端点选择');
  }

  // CLI-3：非法 appApi.baseUrl → fail-closed，零请求，非零退出
  {
    let calls = 0;
    const cfg = { ...LEAK_CFG, appApi: { model: 'deepseek-flash', baseUrl: 'http://evil.example/v1' } };
    const r = await runCli(['问题'], cfg, {
      streamAppChat: async () => {
        calls += 1;
        return CLI_OK;
      },
    });
    assert.notEqual(r.exitCode, 0, '非法端点必须非零退出');
    assert.equal(calls, 0, '非法端点不得发起任何请求');
    assert.match(r.output, /fail-closed|拒绝|未发送任何请求/, '错误必须可读并说明未发请求');
    ok('H-03 CLI：非法 origin fail-closed（非零退出 + 零请求 + 可读错误）');
  }
}

// ===========================================================================
// ③ Web 路径（真实 runAppModeChat + 假 globalThis.fetch；零网络）
// ===========================================================================
{
  const SSE = (
    [
      { type: 'message_start', message: { usage: { input_tokens: 3 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } },
      { type: 'message_stop' },
    ]
      .map((f) => `event: ${f.type}\ndata: ${JSON.stringify(f)}\n\n`)
      .join('')
  );
  let seq = 0;
  /** 跑一轮 Web 应用模式（真实编排 + 假 fetch）。 */
  async function runWeb(/** @type {any} */ cfg) {
    const sent = /** @type {any[]} */ ([]);
    const requests = /** @type {any[]} */ ([]);
    const finished = /** @type {any[]} */ ([]);
    const origFetch = globalThis.fetch;
    globalThis.fetch = /** @type {any} */ (async (/** @type {any} */ url, /** @type {any} */ init) => {
      requests.push({ url: String(url), headers: init?.headers || {}, body: JSON.parse(String(init?.body || '{}')) });
      return new Response(SSE, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    });
    seq += 1;
    const entry = { status: 'running', startedAt: Date.now() };
    try {
      await W.runAppModeChat({
        cfg,
        body: { appMode: true },
        session: { messages: [], file: path.join(home, 'sessions', `web-${seq}.jsonl`) },
        built: { persistText: '问题' },
        userMessage: '问题',
        home,
        taskId: `endpoint-web-${seq}`,
        send: (/** @type {any} */ frame) => sent.push(frame),
        srvlog: () => {},
        entry,
        res: { on: () => {} },
        fs,
        path,
        withSessionLock: async (/** @type {any} */ _f, /** @type {any} */ fn) => fn(),
        appendMessages: () => {},
        renameSessionFile: () => null,
        moveSessionWorkspace: async () => {},
        claimSessionKey: () => {},
        chatFailure: (/** @type {any} */ message) => ({ __chatFailure: true, message: String(message || ''), prefix: '' }),
        finishChat: (/** @type {any} */ cause) => finished.push(cause || null),
      });
    } finally {
      globalThis.fetch = origFetch;
    }
    return { sent, requests, entry, finished };
  }

  // Web-1：openai 全局配置 + gpt-5 → 应用请求 URL 是 api.deepseek.com
  {
    const cfg = { ...LEAK_CFG, appApi: { enabled: true, model: 'deepseek-flash', title: false } };
    const r = await runWeb(cfg);
    assert.equal(r.entry.status, 'done', `Web 应成功：${JSON.stringify(r.sent)}`);
    assert.equal(r.requests.length, 1, '一轮只发 1 次应用请求');
    assert.equal(r.requests[0].url, 'https://api.deepseek.com/anthropic/v1/messages', 'Web 请求必须发往 api.deepseek.com');
    assert.equal(r.requests[0].url.includes('api.openai.com'), false, '绝不能是 api.openai.com');
    assert.equal(r.requests[0].headers['x-api-key'], DEEP_KEY, 'x-api-key 是 DeepSeek Key，且端点与之一致');
    assert.equal(r.sent.some((f) => f.type === 'done' && f.ok === true), true, '成功 done 帧仍正常');
    ok('H-03 Web：provider=openai + baseUrl=api.openai.com → 请求 https://api.deepseek.com/anthropic/v1/messages');
  }

  // Web-2：appApi.baseUrl 覆盖生效
  {
    const cfg = { ...LEAK_CFG, appApi: { enabled: true, model: 'deepseek-flash', title: false, baseUrl: 'https://gateway.example.com/app' } };
    const r = await runWeb(cfg);
    assert.equal(r.entry.status, 'done', `Web 应成功：${JSON.stringify(r.sent)}`);
    assert.equal(r.requests.length, 1);
    assert.equal(r.requests[0].url, 'https://gateway.example.com/app/anthropic/v1/messages', 'appApi.baseUrl 覆盖生效');
    assert.equal(r.requests[0].headers['x-api-key'], DEEP_KEY);
    ok('H-03 Web：appApi.baseUrl 覆盖生效');
  }

  // Web-3：非法 appApi.baseUrl → 不 fetch，error 帧 + failed
  {
    const cfg = { ...LEAK_CFG, appApi: { enabled: true, model: 'deepseek-flash', title: false, baseUrl: 'http://evil.example/v1' } };
    const r = await runWeb(cfg);
    assert.equal(r.requests.length, 0, '非法端点不得发任何请求');
    assert.equal(r.entry.status, 'failed', '非法端点必须 failed');
    const err = r.sent.find((f) => f.type === 'error');
    assert.ok(err, '必须给 error 帧（不能静默）');
    assert.match(String(err.message), /fail-closed|拒绝|未发送任何请求/, '错误必须可读并说明未发请求');
    ok('H-03 Web：非法 origin fail-closed（零 fetch + error 帧 + failed）');
  }

  // Web-4：含 /anthropic/v1 的 appApi.baseUrl 不重复拼接路径
  {
    const cfg = { ...LEAK_CFG, appApi: { enabled: true, model: 'deepseek-flash', title: false, baseUrl: 'https://api.deepseek.com/anthropic/v1' } };
    const r = await runWeb(cfg);
    assert.equal(r.entry.status, 'done');
    assert.equal(r.requests.length, 1);
    assert.equal(r.requests[0].url, 'https://api.deepseek.com/anthropic/v1/messages', '不得拼成 /anthropic/v1/anthropic/v1/messages');
    ok('H-03 Web：appApi.baseUrl 的 /anthropic/v1 写法正确归一');
  }
}

// ===========================================================================
// ④ provider.appChat 兜底路径：同样不吃 pc.baseUrl（全局 baseUrl），只走应用端点
// ===========================================================================
{
  const prov = await P.createProvider(LEAK_CFG, 'deepseek-flash');
  let seenUrl = '';
  const r = await prov.appChat({
    messages: [{ role: 'user', content: 'hi' }],
    fetchImpl: /** @type {any} */ (async (/** @type {any} */ url) => {
      seenUrl = String(url);
      const body = [
        { type: 'message_start', message: { usage: { input_tokens: 1 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
        { type: 'message_stop' },
      ]
        .map((f) => `event: ${f.type}\ndata: ${JSON.stringify(f)}\n\n`)
        .join('');
      return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    }),
  });
  assert.equal(r.ok, true);
  assert.equal(seenUrl, 'https://api.deepseek.com/anthropic/v1/messages', 'provider.appChat 也必须用应用端点（不是 pc.baseUrl）');
  assert.equal(seenUrl.includes('api.openai.com'), false);
  ok('H-03 provider.appChat：统一走 resolveAppEndpoint（不吃 pc.baseUrl）');
}

console.log(`\napp-endpoint-binding：${passed} 项通过`);

for (const [k, v] of Object.entries(savedEnv)) {
  if (v === undefined) delete process.env[k];
  else process.env[k] = v;
}
fs.rmSync(home, { recursive: true, force: true });
