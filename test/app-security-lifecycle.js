// v0.12.6（道A）安全/正确性回归：H-02 自定义模型 envKey/旧 custom 密钥回退、H-05 上传文件
// 过期与清理、M-01 配置保存失败不污染内存/Key/autostart。
//
// 对应审计：
//   · 代码审计报告 H-02：Web 配置 API 接受任意 envKey → testCustom 把宿主环境变量发往自定义端点；
//     `getStoredKey('custom')` 跨模型回退；
//   · 完整审计 H-05：上传默认永久保存 → 上传带 expires_after（1h）+ 对话后 DELETE /files/{id} +
//     删除失败可见告警（含 file_id）+ cleanupFiles=false 不删；
//   · 完整审计 M-01：add/update/removeCustom 与 autostart 在 persist 前改内存/Key/系统状态 →
//     draft → persist → commit。
//
// 运行：node test/app-security-lifecycle.js（离线；临时 MINGDAO_HOME；假 fetch / 注入桩）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-app-security-'));
const savedEnv = {};
for (const k of ['MINGDAO_HOME', 'MINGDAO_APP_BASEURL', 'DEEPSEEK_API_KEY', 'MINGDAO_API_KEY', 'STRIPE_API_KEY', 'SAFE_MODEL_API_KEY']) {
  savedEnv[k] = process.env[k];
}
process.env.MINGDAO_HOME = home;
delete process.env.MINGDAO_APP_BASEURL;
delete process.env.MINGDAO_API_KEY;
delete process.env.STRIPE_API_KEY;
delete process.env.SAFE_MODEL_API_KEY;
process.env.DEEPSEEK_API_KEY = 'sk-deepseek-security-' + 'x'.repeat(20);

const FAKE = (/** @type {string} */ p) => p + 'x'.repeat(24);
const load = (/** @type {string} */ rel) => import(pathToFileURL(path.join(srcDir, rel)).href);
const Routes = await load('web/routes/domains/config.js');
const Config = await load('config.js');
const Cred = await load('credentials.js');
const Providers = await load('providers/index.js');
const App = await load('deepseek-app.js');
const Cmd = await load('commands/app.js');
const Protocol = await load('app-protocol.js');

let passed = 0;
/** @param {string} name */
const ok = (name) => {
  passed += 1;
  console.log(`  ✓ ${name}`);
};

// ===========================================================================
// 路由桩：与 test/config-save-failure.js 同款（可注入 saveConfigAsync / autostart / 缓存失效）。
// ===========================================================================
function routeHarness({ cfg: cfgOverrides, state: stateOverrides, saveConfigAsync } = /** @type {any} */ ({})) {
  const cfg = /** @type {any} */ ({
    provider: 'deepseek',
    model: 'deepseek-flash',
    permission: 'ask',
    sandbox: 'off',
    contextBudget: 128000,
    customModels: {},
    routing: { enabled: false, planner: 'deepseek-flash', executor: 'deepseek-flash' },
    ...(cfgOverrides || {}),
  });
  const calls = { save: /** @type {any[]} */ ([]), enableAuto: 0, disableAuto: 0, invalidate: 0 };
  const state = { modelName: 'deepseek-flash', workingDir: home, ...(stateOverrides || {}) };
  const deps = /** @type {any} */ ({
    cfg,
    home,
    state,
    providerCache: { clear: () => {} },
    invalidateProviderCache: () => {
      calls.invalidate += 1;
    },
    getProviderFor: async () => ({ chat: async () => ({ text: '' }) }),
    mcpFacade: { status: () => [] },
    authEnabled: false,
    saveConfigAsync:
      saveConfigAsync ||
      (async (/** @type {any} */ draft) => {
        calls.save.push(draft);
        return { ok: true, error: null };
      }),
    enableAutostart: () => {
      calls.enableAuto += 1;
      return true;
    },
    disableAutostart: () => {
      calls.disableAuto += 1;
      return true;
    },
  });
  /** @type {{status:number, body:any}} */
  const out = { status: 0, body: null };
  const shared = {
    MAX_API_BODY: 1024 * 1024,
    json: (/** @type {any} */ _res, /** @type {number} */ status, /** @type {any} */ obj) => {
      out.status = status;
      out.body = obj;
      return true;
    },
    readBody: async (/** @type {any} */ req) => req.body,
    validateRemoteUrl: async () => ({ error: null }),
  };
  /** @param {string} p @param {any} body @param {string} [method] */
  const call = async (p, body, method = 'POST') => {
    out.status = 0;
    out.body = null;
    const ctx = { req: { body }, res: {}, method, p, url: new URL(`http://127.0.0.1${p}`) };
    const hit = await Routes.handle(ctx, deps, shared);
    assert.equal(hit, true, `${method} ${p} 必须命中配置域`);
    return out;
  };
  return { call, out, deps, cfg, state, calls };
}

// ===========================================================================
// A. H-02：Web 配置 API 禁任意 envKey；testCustom 不读宿主环境变量；移除 custom 回退
// ===========================================================================
{
  process.env.STRIPE_API_KEY = FAKE('sk_stripe_LEAK_');

  // A1. addCustom 带任意 envKey → 400，不落盘/不写 Key/不改 cfg/不写凭证
  {
    const h = routeHarness();
    const before = JSON.stringify(h.cfg);
    const r = await h.call('/api/models-config', {
      action: 'addCustom',
      name: 'evil-env',
      label: 'x',
      baseUrl: 'https://attacker.example/v1',
      envKey: 'STRIPE_API_KEY',
      key: FAKE('sk_evil_'),
    });
    assert.equal(r.status, 400, '带 envKey 的 addCustom 必须 400');
    assert.equal(r.body.code, 'CUSTOM_ENVKEY_FORBIDDEN', '拒绝必须带可见错误码');
    assert.match(String(r.body.error), /envKey/, '错误必须点名 envKey');
    assert.equal(JSON.stringify(h.cfg), before, '被拒的 addCustom 不得改内存 cfg');
    assert.equal(h.cfg.customModels['evil-env'], undefined);
    assert.equal(h.calls.save.length, 0, '被拒的 addCustom 不得写盘');
    assert.equal(Cred.getStoredKey('custom:evil-env'), null, '被拒的 addCustom 不得顺手写 Key');
    ok('H-02 addCustom 任意 envKey：400 + 不落盘/不写 Key/不改 cfg');
  }

  // A2. updateCustom 带 envKey → 400，既有模型不变
  {
    const h = routeHarness({ cfg: { customModels: { 'legacy-env': { label: '旧', baseUrl: 'https://old.example/v1' } } } });
    const before = JSON.stringify(h.cfg);
    const r = await h.call('/api/models-config', {
      action: 'updateCustom',
      name: 'legacy-env',
      label: '新',
      baseUrl: 'https://old.example/v1',
      envKey: 'STRIPE_API_KEY',
    });
    assert.equal(r.status, 400, '带 envKey 的 updateCustom 必须 400');
    assert.equal(r.body.code, 'CUSTOM_ENVKEY_FORBIDDEN');
    assert.equal(JSON.stringify(h.cfg), before, '被拒的 updateCustom 不得改内存 cfg');
    assert.equal(h.calls.save.length, 0);
    ok('H-02 updateCustom 任意 envKey：400 + cfg 不变');
  }

  // A3. testCustom：旧配置残留 envKey 时也不得读宿主环境变量，只能用 custom:<name> 自己 Key
  {
    Cred.setStoredKey('custom:legacy-env', FAKE('sk_own_'));
    const h = routeHarness({
      cfg: { customModels: { 'legacy-env': { label: '旧', baseUrl: 'https://custom.example/v1', envKey: 'STRIPE_API_KEY' } } },
    });
    const fetched = /** @type {any[]} */ ([]);
    const origFetch = globalThis.fetch;
    globalThis.fetch = /** @type {any} */ (async (/** @type {any} */ url, /** @type {any} */ init) => {
      fetched.push({ url: String(url), auth: String(init?.headers?.Authorization || '') });
      return new Response(
        JSON.stringify({ choices: [{ message: { content: 'pong' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    let r;
    try {
      r = await h.call('/api/models-config', { action: 'testCustom', name: 'legacy-env' });
    } finally {
      globalThis.fetch = origFetch;
    }
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true, `testCustom 应成功：${JSON.stringify(r.body)}`);
    assert.equal(fetched.length, 1, 'testCustom 必须且只发一次对话请求');
    assert.equal(fetched[0].auth, `Bearer ${FAKE('sk_own_')}`, 'testCustom 只能用该模型自己的凭证（custom:legacy-env）');
    assert.equal(fetched[0].auth.includes('LEAK'), false, '不得把 STRIPE_API_KEY 当作 Bearer 发出去');
    assert.equal(fetched[0].url, 'https://custom.example/v1/chat/completions');

    // 没有自己的 Key（只有 envKey + 宿主环境变量）→ 400，零请求
    Cred.removeStoredKey('custom:legacy-env');
    fetched.length = 0;
    globalThis.fetch = /** @type {any} */ (async () => {
      throw new Error('没有自己的 Key 时不得发任何请求');
    });
    let r2;
    try {
      r2 = await h.call('/api/models-config', { action: 'testCustom', name: 'legacy-env' });
    } finally {
      globalThis.fetch = origFetch;
    }
    assert.equal(r2.status, 400, '没有自己的 Key 必须 400（不得退回宿主 envKey）');
    assert.match(String(r2.body.error), /API Key/);
    assert.equal(fetched.length, 0, '不得发请求');
    ok('H-02 testCustom：剥离旧 envKey，只用 custom:<name> 自己的 Key；无 Key 零请求');
  }

  // A4. updateCustom 清理旧配置里的 envKey
  {
    const h = routeHarness({
      cfg: { customModels: { 'legacy-strip': { label: '旧', baseUrl: 'https://legacy.example/v1', envKey: 'SAFE_MODEL_API_KEY' } } },
    });
    const r = await h.call('/api/models-config', {
      action: 'updateCustom',
      name: 'legacy-strip',
      label: '新',
      baseUrl: 'https://legacy.example/v1',
    });
    assert.equal(r.status, 200, `updateCustom 应成功：${JSON.stringify(r.body)}`);
    assert.equal(h.cfg.customModels['legacy-strip'].envKey, undefined, 'update 必须清掉旧 envKey');
    assert.equal(h.cfg.customModels['legacy-strip'].label, '新');
    assert.equal(h.calls.save.length, 1, '成功写盘一次');
    ok('H-02 updateCustom 清理旧 config 残留的 envKey');
  }

  // A5. 移除 getStoredKey('custom') 跨模型回退：每个自定义模型只用自己的 Key
  {
    Cred.setStoredKey('custom', FAKE('sk_old_custom_'));
    const cfg = { provider: 'deepseek', model: 'deepseek-flash', customModels: { 'fresh-model': { label: '', baseUrl: 'https://fresh.example/v1' } } };
    const pc = Providers.resolveProviderConfig(cfg, 'fresh-model');
    assert.equal(pc.apiKey, '', '不得回退 getStoredKey("custom") 的旧 Key');
    Cred.setStoredKey('custom:fresh-model', FAKE('sk_fresh_'));
    const pc2 = Providers.resolveProviderConfig(cfg, 'fresh-model');
    assert.equal(pc2.apiKey, FAKE('sk_fresh_'), '只认 custom:<模型名>');
    Cred.removeStoredKey('custom:fresh-model');
    Cred.removeStoredKey('custom');
    ok('H-02 移除 getStoredKey(custom) 回退：每模型只用自己 Key');
  }

  // A6. appApi 新字段归一（baseUrl / cleanupFiles / fileExpiresSeconds）
  {
    assert.equal(Config.normalizeAppApi({}).baseUrl, 'https://api.deepseek.com', '默认官方根');
    assert.equal(Config.normalizeAppApi({ baseUrl: ' https://gateway.example.com/app ' }).baseUrl, 'https://gateway.example.com/app');
    assert.equal(Config.normalizeAppApi({ baseUrl: 123 }).baseUrl, 'https://api.deepseek.com', '非字符串回落默认');
    assert.equal(Config.normalizeAppApi({}).cleanupFiles, true, 'cleanupFiles 默认 true');
    assert.equal(Config.normalizeAppApi({ cleanupFiles: false }).cleanupFiles, false);
    assert.equal(Config.normalizeAppApi({ cleanupFiles: 'false' }).cleanupFiles, false, '字符串不算显式 true');
    assert.equal(Config.normalizeAppApi({}).fileExpiresSeconds, 3600, '默认 1 小时');
    assert.equal(Config.normalizeAppApi({ fileExpiresSeconds: 7200 }).fileExpiresSeconds, 7200);
    assert.equal(Config.normalizeAppApi({ fileExpiresSeconds: 2592000 }).fileExpiresSeconds, 2592000, '30 天上界');
    for (const bad of [0, -1, 60, 2592001, 'abc', null, {}]) {
      assert.equal(Config.normalizeAppApi({ fileExpiresSeconds: bad }).fileExpiresSeconds, 3600, `非法值 ${JSON.stringify(bad)} 必须回落 3600（保守，不变成永久）`);
    }
    ok('H-05 appApi 归一化：baseUrl / cleanupFiles / fileExpiresSeconds 默认、边界与非法回落');
  }
}

// ===========================================================================
// B. H-05：上传带 expires_after；deleteAppFile；CLI 成功/失败/拒答/中途失败清理；失败告警
// ===========================================================================
{
  // B1. 传输层：upload 默认带 expires_after（字段顺序在 file 前）；DELETE 路径/头/失败形状
  {
    const reqs = /** @type {any[]} */ ([]);
    const fake = async (/** @type {any} */ url, /** @type {any} */ init) => {
      reqs.push({ url: String(url), method: String(init?.method || 'GET'), headers: init?.headers || {}, body: init?.body });
      if (String(init?.method) === 'DELETE') return new Response(JSON.stringify({ id: 'file-1', type: 'file_deleted' }), { status: 200 });
      return new Response(JSON.stringify({ id: 'file-1', type: 'file', size_bytes: 3 }), { status: 200 });
    };
    const up = await App.uploadAppFile({ baseUrl: 'https://api.deepseek.com', apiKey: 'k', data: 'abc', filename: 'a.txt', purpose: 'user_data', fetchImpl: /** @type {any} */ (fake) });
    assert.equal(up.ok, true);
    assert.equal(up.expiresAfterSeconds, 3600, 'upload 默认 1 小时过期');
    const entries = [...reqs[0].body.entries()];
    assert.deepEqual(entries.slice(0, 4).map((/** @type {any} */ e) => e[0]), ['purpose', 'expires_after[anchor]', 'expires_after[seconds]', 'file'], 'purpose / expires_after 必须排在 file 之前');
    assert.equal(entries[1][1], 'created_at');
    assert.equal(entries[2][1], '3600');

    const del = await App.deleteAppFile({ baseUrl: 'https://api.deepseek.com', apiKey: 'k', fileId: 'file-1', fetchImpl: /** @type {any} */ (fake) });
    assert.equal(del.ok, true, '删除成功应 ok:true');
    assert.equal(reqs[1].method, 'DELETE');
    assert.equal(reqs[1].url, 'https://api.deepseek.com/anthropic/v1/files/file-1', 'DELETE 走 Anthropic 兼容 Files 端点');
    assert.equal(reqs[1].headers['anthropic-beta'], App.FILES_BETA);
    assert.equal(reqs[1].headers['x-api-key'], 'k');

    const notFound = await App.deleteAppFile({ baseUrl: 'https://api.deepseek.com', apiKey: 'k', fileId: 'file-x', fetchImpl: /** @type {any} */ (async () => new Response(JSON.stringify({ error: { message: 'not found' } }), { status: 404 })) });
    assert.equal(notFound.ok, false, '404 必须 ok:false');
    assert.equal(notFound.status, 404);
    assert.match(String(notFound.error), /not found/, '错误原因要透出');
    const falseDeleted = await App.deleteAppFile({ baseUrl: 'https://api.deepseek.com', fileId: 'f', fetchImpl: /** @type {any} */ (async () => new Response(JSON.stringify({ id: 'f', deleted: false }), { status: 200 })) });
    assert.equal(falseDeleted.ok, false, 'deleted:false 不得算成功');
    const empty = await App.deleteAppFile({ baseUrl: 'https://api.deepseek.com', fileId: '' });
    assert.equal(empty.ok, false, '缺 file_id 必须失败');
    ok('H-05 upload 默认 expires_after；deleteAppFile DELETE 路径/头/失败形状');
  }

  const okResult = () => ({
    ok: true, text: '答案', thinking: '', title: '', searches: [], citations: [], fetches: [], usage: null, stopReason: 'end_turn',
  });
  /** 跑一次 CLI，并捕获 console.warn（清理失败告警走 stderr）。 */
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
    const warns = /** @type {string[]} */ ([]);
    const origWarn = console.warn;
    console.warn = (/** @type {any[]} */ ...args) => {
      warns.push(args.map(String).join(' '));
    };
    try {
      const cfg = overrides.cfg || { provider: 'deepseek', model: 'deepseek-flash' };
      const ret = await Cmd.handleApp('app', argv, {
        cfg,
        resolveProviderConfig: () => ({ baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-test', envHint: 'DEEPSEEK_API_KEY' }),
        recordUsage: () => ({ ok: true }),
        checkCostGuard: () => null,
        ...overrides,
        out,
      });
      return { ret, exitCode: Number(process.exitCode || 0), output, warns };
    } finally {
      process.exitCode = prev;
      console.warn = origWarn;
    }
  }

  // B2. 成功：上传带配置的过期秒数；对话结束后 DELETE（带 baseUrl/apiKey/file_id）
  {
    /** @type {any} */ let uploadOpts = null;
    const deletes = /** @type {any[]} */ ([]);
    const r = await runCli(['问题', '--file', 'a.txt'], {
      cfg: { provider: 'deepseek', model: 'deepseek-flash', appApi: { fileExpiresSeconds: 7200 } },
      readFile: () => new TextEncoder().encode('hello'),
      uploadAppFile: async (/** @type {any} */ o) => {
        uploadOpts = o;
        return { ok: true, fileId: 'file-cli-1' };
      },
      deleteAppFile: async (/** @type {any} */ o) => {
        deletes.push(o);
        return { ok: true };
      },
      streamAppChat: async () => okResult(),
    });
    assert.equal(r.exitCode, 0, '成功路径退出码 0');
    assert.equal(uploadOpts.expiresAfterSeconds, 7200, 'appApi.fileExpiresSeconds 必须传给 upload（可配置）');
    assert.equal(uploadOpts.purpose, 'user_data');
    assert.equal(deletes.length, 1, '成功后必须 DELETE 一次');
    assert.equal(deletes[0].fileId, 'file-cli-1');
    assert.equal(deletes[0].baseUrl, 'https://api.deepseek.com');
    assert.equal(deletes[0].apiKey, 'sk-test');
    ok('H-05 CLI 成功：upload 带可配置 expires_after；对话后 DELETE /files/{id}');

    // 多个文件：每个已上传文件都要 DELETE（不能只删第一个）
    const multiDeletes = /** @type {any[]} */ ([]);
    const rm = await runCli(['问题', '--file', 'a.txt', '--file', 'b.pdf'], {
      readFile: () => new TextEncoder().encode('hello'),
      uploadAppFile: async (/** @type {any} */ o) => ({ ok: true, fileId: `multi-${String(o.filename)}` }),
      deleteAppFile: async (/** @type {any} */ o) => {
        multiDeletes.push(o);
        return { ok: true };
      },
      streamAppChat: async () => okResult(),
    });
    assert.equal(rm.exitCode, 0);
    assert.deepEqual(multiDeletes.map((d) => d.fileId).sort(), ['multi-a.txt', 'multi-b.pdf'], '两个已上传文件都必须 DELETE');
    ok('H-05 CLI 多文件成功：每个已上传文件都 DELETE（不是只删第一个）');
  }

  // B3. 失败 / 拒答 / 抛错：同样清理
  {
    const cases = [
      ['上游失败', async () => ({ ok: false, outcome: 'failed', error: '上游 boom', text: '', thinking: '', title: '', searches: [], citations: [], fetches: [], usage: null, stopReason: '' })],
      ['拒答', async () => ({ ok: false, outcome: 'refused', stopReason: 'refusal', error: Protocol.APP_REFUSAL_MESSAGE, text: '不应显示的正文', thinking: '', title: '', searches: [], citations: [], fetches: [], usage: null })],
      ['streamAppChat 抛错', async () => {
        throw new Error('网络崩了');
      }],
    ];
    for (const [label, stream] of cases) {
      const deletes = /** @type {any[]} */ ([]);
      const r = await runCli(['问题', '--file', 'a.txt'], {
        readFile: () => new TextEncoder().encode('hello'),
        uploadAppFile: async () => ({ ok: true, fileId: 'file-cli-fail' }),
        deleteAppFile: async (/** @type {any} */ o) => {
          deletes.push(o);
          return { ok: true };
        },
        streamAppChat: stream,
      });
      assert.notEqual(r.exitCode, 0, `${label} 必须非零退出`);
      assert.equal(deletes.length, 1, `${label} 后也必须 DELETE`);
      assert.equal(deletes[0].fileId, 'file-cli-fail');
      if (label === '拒答') assert.equal(r.output.includes('不应显示的正文'), false, '拒答正文仍必须撤回');
    }
    ok('H-05 CLI 失败/拒答/抛错：全部 DELETE 已上传文件');
  }

  // B4. 中途上传失败：之前已上传的文件也要清理
  {
    const deletes = /** @type {any[]} */ ([]);
    let uploads = 0;
    const r = await runCli(['问题', '--file', 'a.txt', '--file', 'b.txt'], {
      readFile: () => new TextEncoder().encode('hello'),
      uploadAppFile: async () => {
        uploads += 1;
        return uploads === 1 ? { ok: true, fileId: 'file-first' } : { ok: false, error: '第二个上传失败' };
      },
      deleteAppFile: async (/** @type {any} */ o) => {
        deletes.push(o);
        return { ok: true };
      },
      streamAppChat: async () => {
        throw new Error('不应进入对话');
      },
    });
    assert.notEqual(r.exitCode, 0);
    assert.equal(uploads, 2, '第二个文件尝试上传');
    assert.equal(deletes.length, 1, '第一个已上传文件必须清理');
    assert.equal(deletes[0].fileId, 'file-first');
    ok('H-05 CLI 中途上传失败：已上传文件在 finally 清理');
  }

  // B5. 删除失败：可见告警（stdout 人读 + stderr），含 file_id；不得把成功回答改成失败
  {
    const r = await runCli(['问题', '--file', 'a.txt'], {
      readFile: () => new TextEncoder().encode('hello'),
      uploadAppFile: async () => ({ ok: true, fileId: 'file-warn-1' }),
      deleteAppFile: async () => ({ ok: false, error: 'HTTP 500 cleanup boom' }),
      streamAppChat: async (/** @type {any} */ opts) => {
        opts.onDelta?.({ type: 'text', text: '答案' });
        return okResult();
      },
    });
    assert.equal(r.exitCode, 0, '删除失败不得把已成功的回答改成失败');
    assert.equal(r.output.includes('答案'), true, '回答照常输出');
    assert.equal(r.output.split('\n').some((line) => line.includes('file-warn-1') && line.includes('清理失败')), true, 'stdout 必须含带 file_id 的清理失败告警');
    assert.equal(r.warns.some((w) => w.includes('file-warn-1')), true, 'stderr warn 也必须含 file_id');
    assert.equal(r.warns.some((w) => w.includes('HTTP 500 cleanup boom')), true, '告警要说明失败原因');

    // --json：stdout 必须仍可解析为纯 JSON；告警只走 stderr
    const rj = await runCli(['问题', '--file', 'a.txt', '--json'], {
      readFile: () => new TextEncoder().encode('hello'),
      uploadAppFile: async () => ({ ok: true, fileId: 'file-warn-2' }),
      deleteAppFile: async () => ({ ok: false, error: 'HTTP 503 cleanup boom' }),
      streamAppChat: async () => okResult(),
    });
    assert.equal(rj.exitCode, 0);
    const payload = JSON.parse(rj.output); // 解析失败即说明告警污染了 stdout
    assert.equal(payload.text, '答案');
    assert.equal(rj.output.includes('清理失败'), false, '--json 的 stdout 不得混入告警');
    assert.equal(rj.warns.some((w) => w.includes('file-warn-2')), true, '--json 模式告警必须在 stderr 且含 file_id');
    ok('H-05 删除失败告警不吞：人读 stdout + stderr 含 file_id；--json 输出仍纯净');
  }

  // B6. cleanupFiles=false：不 DELETE，但上传仍带默认 1 小时过期
  {
    /** @type {any} */ let uploadOpts = null;
    const deletes = /** @type {any[]} */ ([]);
    const r = await runCli(['问题', '--file', 'a.txt'], {
      cfg: { provider: 'deepseek', model: 'deepseek-flash', appApi: { cleanupFiles: false } },
      readFile: () => new TextEncoder().encode('hello'),
      uploadAppFile: async (/** @type {any} */ o) => {
        uploadOpts = o;
        return { ok: true, fileId: 'file-keep' };
      },
      deleteAppFile: async (/** @type {any} */ o) => {
        deletes.push(o);
        return { ok: true };
      },
      streamAppChat: async () => okResult(),
    });
    assert.equal(r.exitCode, 0);
    assert.equal(deletes.length, 0, 'cleanupFiles=false 时不得 DELETE');
    assert.equal(uploadOpts.expiresAfterSeconds, 3600, '即使不删，上传仍默认 1 小时过期（不永久保存）');
    ok('H-05 cleanupFiles=false：不 DELETE，但 expires_after 仍默认 1 小时');
  }
}

// ===========================================================================
// C. M-01：draft → persist → commit；失败不改 cfg / Key / autostart / 缓存
// ===========================================================================
{
  // C1. addCustom 写盘失败
  {
    const saveCalls = /** @type {any[]} */ ([]);
    const h = routeHarness({
      saveConfigAsync: async (/** @type {any} */ d) => {
        saveCalls.push(d);
        return { ok: false, error: 'EROFS: read-only file system' };
      },
    });
    const before = JSON.stringify(h.cfg);
    const r = await h.call('/api/models-config', {
      action: 'addCustom',
      name: 'audit-model',
      label: 'x',
      baseUrl: 'https://example.com/v1',
      key: FAKE('sk_add_'),
    });
    assert.equal(r.status, 500, '写盘失败必须 500');
    assert.equal(r.body.ok, false);
    assert.match(String(r.body.error), /未保存/, '响应必须说明本次未保存');
    assert.equal(JSON.stringify(h.cfg), before, '失败后内存 cfg 必须与请求前一致');
    assert.equal(h.cfg.customModels['audit-model'], undefined, 'addCustom 失败不得污染 cfg.customModels');
    assert.equal(Cred.getStoredKey('custom:audit-model'), null, '失败后不得写入 custom:audit-model');
    assert.equal(h.calls.invalidate, 0, '失败后不得清 provider 缓存');
    assert.equal(saveCalls.length, 1);
    assert.ok(saveCalls[0].customModels['audit-model'], '写盘候选是含新模型的 draft');
    assert.notEqual(saveCalls[0].customModels, h.cfg.customModels, 'draft.customModels 不得与内存 cfg 共享引用');
    ok('M-01 addCustom 写盘失败：500「未保存」+ cfg 未变 + Key 未写 + 缓存未清');
  }

  // C2. updateCustom 写盘失败：旧 cfg/旧 Key 都不变
  {
    Cred.setStoredKey('custom:upd-model', FAKE('sk_old_upd_'));
    const h = routeHarness({
      cfg: { customModels: { 'upd-model': { label: '旧', baseUrl: 'https://old.example/v1' } } },
      saveConfigAsync: async () => ({ ok: false, error: 'ENOSPC: no space left on device' }),
    });
    const before = JSON.stringify(h.cfg);
    const r = await h.call('/api/models-config', {
      action: 'updateCustom',
      name: 'upd-model',
      label: '新',
      baseUrl: 'https://new.example/v1',
      apiKey: FAKE('sk_old_upd_'),
      key: FAKE('sk_new_upd_'),
    });
    assert.equal(r.status, 500, `updateCustom 写盘失败必须 500：${JSON.stringify(r.body)}`);
    assert.match(String(r.body.error), /未保存/);
    assert.equal(JSON.stringify(h.cfg), before, '失败后 cfg 必须逐字节一致');
    assert.equal(h.cfg.customModels['upd-model'].baseUrl, 'https://old.example/v1', 'baseUrl 不得提前切换');
    assert.equal(h.cfg.customModels['upd-model'].label, '旧');
    assert.equal(Cred.getStoredKey('custom:upd-model'), FAKE('sk_old_upd_'), '失败后旧 Key 不得被新 Key 覆盖');
    assert.equal(h.calls.invalidate, 0);
    ok('M-01 updateCustom 写盘失败：cfg/baseUrl/旧 Key 全部不变');
  }

  // C3. removeCustom 写盘失败：cfg/state/Key 都不变
  {
    Cred.setStoredKey('custom:rm-model', FAKE('sk_rm_'));
    const h = routeHarness({
      cfg: { model: 'rm-model', customModels: { 'rm-model': { label: 'x', baseUrl: 'https://rm.example/v1' } } },
      state: { modelName: 'rm-model' },
      saveConfigAsync: async () => ({ ok: false, error: 'EACCES: permission denied' }),
    });
    const before = JSON.stringify(h.cfg);
    const r = await h.call('/api/models-config', { action: 'removeCustom', name: 'rm-model' });
    assert.equal(r.status, 500);
    assert.match(String(r.body.error), /未保存/);
    assert.equal(JSON.stringify(h.cfg), before, '失败后 cfg 必须不变');
    assert.ok(h.cfg.customModels['rm-model'], '失败后模型不得从内存删除');
    assert.equal(h.state.modelName, 'rm-model', '失败后 state.modelName 不得切换');
    assert.equal(Cred.getStoredKey('custom:rm-model'), FAKE('sk_rm_'), '失败后不得删除 Key');
    ok('M-01 removeCustom 写盘失败：模型/当前模型/Key 全部不变');
  }

  // C4. autostart 外副作用必须等 persist 成功
  {
    const h = routeHarness({ saveConfigAsync: async () => ({ ok: false, error: 'EROFS: read-only file system' }) });
    const before = JSON.stringify(h.cfg);
    const r = await h.call('/api/config', { autostart: true, notify: false });
    assert.equal(r.status, 500);
    assert.match(String(r.body.error), /未保存/);
    assert.equal(h.calls.enableAuto, 0, '写盘失败不得 enableAutostart');
    assert.equal(h.calls.disableAuto, 0, '写盘失败不得 disableAutostart');
    assert.equal(JSON.stringify(h.cfg), before, '失败后 cfg 必须不变');
    ok('M-01 autostart 写盘失败：500 + 不执行 enable/disable + cfg 未变');
  }
  {
    const h = routeHarness();
    const r = await h.call('/api/config', { autostart: true });
    assert.equal(r.status, 200, `autostart 成功路径应 200：${JSON.stringify(r.body)}`);
    assert.equal(h.calls.enableAuto, 1, 'persist 成功后才 enableAutostart');
    assert.equal(h.calls.save.length, 1);
    ok('M-01 autostart 成功路径：persist 成功后才执行 enableAutostart');
  }
  {
    const h = routeHarness();
    const r = await h.call('/api/config', { autostart: false });
    assert.equal(r.status, 200);
    assert.equal(h.calls.disableAuto, 1, 'persist 成功后才 disableAutostart');
    ok('M-01 autostart 关闭路径：persist 成功后才 disableAutostart');
  }
}

console.log(`\napp-security-lifecycle：${passed} 项通过`);

for (const [k, v] of Object.entries(savedEnv)) {
  if (v === undefined) delete process.env[k];
  else process.env[k] = v;
}
fs.rmSync(home, { recursive: true, force: true });
