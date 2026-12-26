// v0.13.0 安全中危收口回归：v0.12.5 审计 M-03 / M-04 / M-06 / M-07。
//
//   node test/security-medium.js [--only=A|B|C|D]
//
// 四条都是 v0.12.5 审计点名、v0.12.6 未做的候选（M-03..M-07 中的四项）：
//   A. M-03 权限匹配器：shell 包装器 `bash -c --` / `cmd /k` / `cmd /r` / PowerShell
//      `-e`/`-enc`/`-EncodedCommand`/`-File`/`-f`，以及 allow 规则的路径 realpath / URL 归一化
//      （拒绝 `..` 与 userinfo、拒绝前缀借主机名）。
//   B. M-04 provider 运行时 SSRF：provider 抓取逐跳校验重定向目标（元数据/私网必拒）、
//      跨源剥离 Authorization / x-api-key、相对重定向、重定向上限；本地模型首跳不误杀。
//   C. M-06 Pack 信任指纹：skillDirHash 纳入符号链接（类型 + 目标），增/删/替换链接都改变指纹；
//      指向目录外的符号链接拒绝信任（外部依赖不在指纹内）。
//   D. M-07 同步旧 sha256 口令升级：成功配对后在锁内重写 scrypt + 新随机盐 + credentialVersion+1；
//      再次验证走 scrypt 不再重写；改密吊销仍生效；既有设备不因 KDF 升级被吊销。
//
// 为什么单开一套：四条横跨 permissions / providers / skill-lib+packs / sync-server，
// 且各需独立夹具（临时目录、替身 fetch、符号链接能力探测、真同步 HTTP 服务）；
// 本套件也是 test/mutate/batch121-security-medium.mjs 的判定入口。

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createLinkSupport } from './_link-support.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const load = (/** @type {string} */ rel) => import(pathToFileURL(path.join(srcDir, rel)).href);

// Pack 信任表落在 MINGDAO_HOME；整套用一个临时 home，避免污染真实用户目录。
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-secmed-home-'));
process.env.MINGDAO_HOME = tmpHome;

let passed = 0;
/** @type {string[]} */
const failures = [];
/** @type {string[]} */
let skipped = [];

/** @param {string} name */
function ok(name) {
  passed += 1;
  console.log(`  ✓ ${name}`);
}

/**
 * 跑一条断言；失败不中断后面的用例（变异批次要一次看全所有红）。
 * @param {string} name @param {() => any} fn
 */
async function check(/** @type {string} */ name, /** @type {() => any} */ fn) {
  try {
    await fn();
    ok(name);
  } catch (/** @type {any} */ e) {
    failures.push(`${name}：${String(e?.message || e)}`);
    console.log(`  ✗ ${name}：${String(e?.message || e)}`);
  }
}

const links = createLinkSupport();
/** @param {string} what */
function skipNoLink(what) {
  skipped.push(what);
  links.skip(what);
}

// ═════════════════════════════════════════════════════════════════════════════
// A. M-03 权限匹配器
// ═════════════════════════════════════════════════════════════════════════════
async function testPermissionMatcher() {
  const PERM = await load('permissions.js');
  /** @param {any} deny */
  const auto = (deny) => ({ mode: 'auto', deny });
  /** @param {string} s */
  const psB64 = (s) => Buffer.from(s, 'utf16le').toString('base64');

  await check("M-03-A1 bash -c -- 的 `--` 不是 argv[0]：deny 必须命中；无害命令不误伤", () => {
    const v = PERM.evaluatePermission(auto(['bash:rm *']), 'bash', { command: "bash -c -- 'rm -rf /x'" });
    assert.equal(v.decision, 'deny', `bash -c -- 'rm -rf /x' 必须命中 deny:['bash:rm *']，实际 ${v.decision}（${v.reason}）`);
    assert.equal(v.rule, 'bash:rm *');
    const benign = PERM.evaluatePermission(auto(['bash:rm *']), 'bash', { command: "bash -c -- 'echo hi'" });
    assert.equal(benign.decision, 'allow', `bash -c -- 的无害命令不得误伤，实际 ${benign.decision}`);
  });

  await check('M-03-A2 cmd /k 与 /r 之后的命令必须归一（大小写 / .exe 同样认）', () => {
    for (const cmd of ['cmd /k del /q x', 'cmd /r del /q x', 'CMD.EXE /K del /q x', 'cmd /d /s /k del /q x']) {
      const v = PERM.evaluatePermission(auto(['bash:del *']), 'bash', { command: cmd });
      assert.equal(v.decision, 'deny', `${cmd} 必须命中 deny:['bash:del *']，实际 ${v.decision}`);
    }
    const benign = PERM.evaluatePermission(auto(['bash:del *']), 'bash', { command: 'cmd /k echo hi' });
    assert.equal(benign.decision, 'allow', 'cmd /k 的无害命令不得误伤');
  });

  await check('M-03-A3 PowerShell -e / -enc / -EncodedCommand 的 base64 脚本必须解码后归一', () => {
    const rmB64 = psB64('Remove-Item -Recurse -Force /x');
    for (const cmd of [
      `powershell -e ${rmB64}`,
      `powershell -enc ${rmB64}`,
      `powershell -EncodedCommand ${rmB64}`,
      `pwsh -EncodedCommand ${rmB64}`,
      `powershell -NoProfile -EncodedCommand ${rmB64}`,
    ]) {
      const v = PERM.evaluatePermission(auto(['bash:remove-item *']), 'bash', { command: cmd });
      assert.equal(v.decision, 'deny', `${cmd.slice(0, 40)}… 必须命中 deny:['bash:remove-item *']，实际 ${v.decision}`);
    }
    // 对照：无害的编码脚本不得误伤
    const benign = PERM.evaluatePermission(auto(['bash:remove-item *']), 'bash', {
      command: `powershell -EncodedCommand ${psB64('Get-Date')}`,
    });
    assert.equal(benign.decision, 'allow', '编码的无害脚本不得误伤');
  });

  await check('M-03-A4 PowerShell -ExecutionPolicy <值> 不得吞掉后面的 -Command 真命令', () => {
    const v = PERM.evaluatePermission(auto(['bash:rm *']), 'bash', {
      command: 'powershell -ExecutionPolicy Bypass -Command "rm -rf /x"',
    });
    assert.equal(v.decision, 'deny', `-ExecutionPolicy Bypass 之后的 -Command 必须归一，实际 ${v.decision}`);
    const v2 = PERM.evaluatePermission(auto(['bash:rm *']), 'bash', {
      command: 'powershell -NoProfile -NonInteractive -Command "rm -rf /x"',
    });
    assert.equal(v2.decision, 'deny', `-NoProfile/-NonInteractive 之后的 -Command 必须归一，实际 ${v2.decision}`);
  });

  await check('M-03-A5 denyStrict 对未解释的 shell 包装整体拒绝（含 bash -c -- / cmd /k /r / PowerShell -e/-File/-f / 前置开关）', () => {
    const strict = { mode: 'auto', deny: ['bash:rm *'], denyStrict: true };
    for (const cmd of [
      "bash -c -- 'echo hi'",
      'bash -l -c "echo hi"',
      'cmd /k echo hi',
      'cmd /r echo hi',
      `powershell -e ${psB64('echo hi')}`,
      `powershell -NoProfile -EncodedCommand ${psB64('echo hi')}`,
      'powershell -File harmless.ps1',
      'powershell -f harmless.ps1',
      `pwsh -EncodedCommand ${psB64('echo hi')}`,
    ]) {
      const v = PERM.evaluatePermission(strict, 'bash', { command: cmd });
      assert.equal(v.decision, 'deny', `denyStrict 下包装形态必须整体拒绝：${cmd.slice(0, 60)}（实际 ${v.decision}/${v.reason}）`);
      assert.equal(v.reason, 'deny-strict-wrapper', `拒绝原因必须是包装形态：${cmd.slice(0, 60)}（实际 ${v.reason}）`);
    }
  });

  await check('M-03-A6 denyStrict 不得误伤普通命令（ls / echo / git）', () => {
    const strict = { mode: 'auto', deny: ['bash:rm *'], denyStrict: true };
    for (const cmd of ['ls -la', 'echo hi', 'git status']) {
      const v = PERM.evaluatePermission(strict, 'bash', { command: cmd });
      assert.equal(v.decision, 'allow', `普通命令不得被包装形态拒绝误伤：${cmd}（实际 ${v.decision}/${v.reason}）`);
    }
  });

  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-secmed-allow-'));
  const pub = path.join(base, 'public');
  fs.mkdirSync(pub, { recursive: true });
  fs.writeFileSync(path.join(pub, 'a.txt'), 'a');
  fs.writeFileSync(path.join(base, 'secret.txt'), 's');

  await check('M-03-A7 allow write:/proj/public/*：真实路径放行，`..` 原始串与兄弟目录必须回落 ask', () => {
    const cfg = { mode: 'ask', allow: [`write:${pub}/*`] };
    assert.equal(PERM.evaluatePermission(cfg, 'write', { path: path.join(pub, 'a.txt') }).decision, 'allow', 'public 内的真实文件应放行');
    // 注意用字符串拼，不要 path.join（path.join 会把 `..` 归一掉，测不到原始串拒绝）
    assert.equal(PERM.evaluatePermission(cfg, 'write', { path: `${pub}/../secret.txt` }).decision, 'ask', '/proj/public/../secret.txt 不得借 allow 前缀放行');
    assert.equal(PERM.evaluatePermission(cfg, 'write', { path: `${pub}/sub/../a.txt` }).decision, 'ask', 'allow 匹配拒绝任何 `..` 原文（即使归一后仍在白名单内，也回落 ask）');
    assert.equal(PERM.evaluatePermission(cfg, 'write', { path: `${base}/public2/a.txt` }).decision, 'ask', '兄弟目录 /proj/public2 不得被 /proj/public/* 前缀借走');
  });

  await check('M-03-A8 allow 路径拒绝符号链接逃逸（realpath 与执行层同口径）', () => {
    if (!links.supported()) return skipNoLink('M-03-A8 allow 路径 symlink 逃逸');
    const link = path.join(pub, 'escape.txt');
    if (!links.makeLink(path.join(base, 'secret.txt'), link, 'file')) return skipNoLink('M-03-A8 allow 路径 symlink 逃逸');
    const cfg = { mode: 'ask', allow: [`write:${pub}/*`] };
    const v = PERM.evaluatePermission(cfg, 'write', { path: link });
    assert.equal(v.decision, 'ask', 'public/ 内指向目录外的符号链接不得被 allow 放行（realpath 后落在前缀外）');
  });

  await check('M-03-A9 allow 规则与目标两侧都 realpath：经目录别名（symlink）访问同一文件仍放行', () => {
    if (!links.supported()) return skipNoLink('M-03-A9 allow 规则 realpath 别名');
    const alias = path.join(base, 'pub-alias');
    if (!links.makeLink(pub, alias, 'dir')) return skipNoLink('M-03-A9 allow 规则 realpath 别名');
    const cfg = { mode: 'ask', allow: [`write:${alias}/*`] };
    assert.equal(PERM.evaluatePermission(cfg, 'write', { path: path.join(alias, 'a.txt') }).decision, 'allow', '沿别名写入应放行');
    assert.equal(PERM.evaluatePermission(cfg, 'write', { path: path.join(pub, 'a.txt') }).decision, 'allow', '规则用别名、目标用真实路径也必须匹配（两侧同口径 realpath）');
  });

  await check('M-03-A10 allow fetch:https://api.deepseek.com*：userinfo / 借主机名 / 换端口 / `..` 全部不得放行', () => {
    const cfg = { mode: 'ask', allow: ['fetch:https://api.deepseek.com*'] };
    const dec = (/** @type {string} */ u) => PERM.evaluatePermission(cfg, 'fetch', { url: u }).decision;
    assert.equal(dec('https://api.deepseek.com/v1/chat'), 'allow', '正常前缀应放行');
    assert.equal(dec('https://api.deepseek.com'), 'allow', '无路径同主机应放行（规范化后带 /）');
    assert.equal(dec('https://api.deepseek.com:443/x'), 'allow', '默认端口规范化后应放行');
    assert.equal(dec('https://api.deepseek.com@evil.example/x'), 'ask', 'userinfo（api.deepseek.com@evil.example）必须拒绝');
    assert.equal(dec('https://api.deepseek.com.evil.example/x'), 'ask', '借主机名前缀（api.deepseek.com.evil.example）必须拒绝');
    assert.equal(dec('https://api.deepseek.com:8443/x'), 'ask', '换端口不是同一端点，必须拒绝');
    assert.equal(dec('https://api.deepseek.com/v1/../secret'), 'ask', 'URL 原文含 `..` 必须拒绝');
  });

  await check('M-03-A11 allow fetch 带路径前缀：/v1/* 只放 /v1 内，`..` 与 /v2 必须回落 ask', () => {
    const cfg = { mode: 'ask', allow: ['fetch:https://api.deepseek.com/v1/*'] };
    assert.equal(PERM.evaluatePermission(cfg, 'fetch', { url: 'https://api.deepseek.com/v1/chat' }).decision, 'allow', '/v1/chat 应放行');
    assert.equal(PERM.evaluatePermission(cfg, 'fetch', { url: 'https://api.deepseek.com/v2/chat' }).decision, 'ask', '/v2/chat 不在 /v1/* 内');
    assert.equal(PERM.evaluatePermission(cfg, 'fetch', { url: 'https://api.deepseek.com/v1/../v2/chat' }).decision, 'ask', '/v1/../v2/chat 必须拒绝');
  });

  await check('M-03-A12 bash allow 白名单语义不变：git * 仍拒绝链式命令', () => {
    const cfg = { mode: 'ask', allow: ['bash:git *'] };
    assert.equal(PERM.evaluatePermission(cfg, 'bash', { command: 'git status' }).decision, 'allow', 'git status 应放行');
    assert.equal(PERM.evaluatePermission(cfg, 'bash', { command: 'git status && rm -rf /x' }).decision, 'ask', '链式命令不得借 git * 前缀放行');
  });

  await check('M-03-A13 decodePowerShellBase64：UTF-16LE 与 UTF-8 都能解，非法输入返回 null', () => {
    assert.equal(PERM.decodePowerShellBase64(psB64('rm -rf /x')), 'rm -rf /x', 'UTF-16LE base64（PowerShell 原生形态）必须解出');
    assert.equal(PERM.decodePowerShellBase64(Buffer.from('echo hi', 'utf8').toString('base64')), 'echo hi', 'UTF-8 base64 也应兼容');
    assert.equal(PERM.decodePowerShellBase64('!!!not-base64!!!'), null, '非法 base64 返回 null');
  });

  try {
    fs.rmSync(base, { recursive: true, force: true });
  } catch {}
}

// ═════════════════════════════════════════════════════════════════════════════
// B. M-04 provider 运行时 SSRF（逐跳）
// ═════════════════════════════════════════════════════════════════════════════
function sseResponse(/** @type {string} */ text) {
  const body =
    `data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: 'stop' }] })}\n\n` + 'data: [DONE]\n\n';
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}
/** @param {number} status @param {string} location */
function redirectResponse(status, location) {
  return new Response('', { status, headers: { location } });
}

/** 测试用 DNS 桩：公网域名 → 公网 IP；evil.example → 私网（用于首跳 DNS 判定）。 */
async function testLookup(/** @type {string} */ host) {
  const h = String(host).toLowerCase();
  if (h === 'pub.example' || h === 'other.example') return [{ address: '93.184.216.34', family: 4 }];
  if (h === 'evil.example') return [{ address: '10.0.0.5', family: 4 }];
  if (h === 'localhost') return [{ address: '127.0.0.1', family: 4 }];
  return [];
}

/**
 * 造一个替身 fetch：记录每跳 URL / 方法 / 关键头 / 正文 / redirect 模式。
 * @param {(url: string, call: any, index: number) => any} handler
 */
function makeFetchStub(handler) {
  /** @type {any[]} */
  const calls = [];
  /** @type {any} */
  const fetchImpl = async (/** @type {any} */ url, /** @type {any} */ init) => {
    const h = new Headers(init?.headers || {});
    /** @type {any} */
    const call = {
      url: String(url),
      method: String(init?.method || 'GET').toUpperCase(),
      auth: h.get('authorization'),
      xkey: h.get('x-api-key'),
      contentType: h.get('content-type'),
      body: init?.body,
      redirect: init?.redirect,
    };
    calls.push(call);
    return handler(call.url, call, calls.length - 1);
  };
  return { calls, fetchImpl };
}

async function testProviderSsrf() {
  const { chat } = await load('providers/openai-compatible.js');
  const { guardedFetch } = await load('providers/guarded-fetch.js');
  /** @type {any} */
  const base = { model: 'secmed-model', messages: [{ role: 'user', content: 'hi' }], apiKey: 'sk-test-key' };
  const opts = (/** @type {any} */ fetchImpl, /** @type {any} */ extra = {}) => ({
    ...base,
    baseUrl: 'https://pub.example/v1',
    lookup: testLookup,
    fetchImpl,
    ...extra,
  });

  await check('M-04-B1 基线：provider 抓取使用 redirect:manual 且带 Authorization，正常流式返回', async () => {
    const stub = makeFetchStub(() => sseResponse('pong'));
    const r = await chat(opts(stub.fetchImpl));
    assert.equal(r.text, 'pong', '正常流式响应应解析出正文');
    assert.equal(stub.calls.length, 1, '无重定向时只应发一次请求');
    assert.equal(stub.calls[0].redirect, 'manual', 'provider 抓取必须显式 redirect:manual（否则 undici 自动跟 3xx 且不复检）');
    assert.equal(stub.calls[0].auth, 'Bearer sk-test-key', '首跳仍应带 Authorization');
  });

  await check('M-04-B2 302 → 169.254.169.254（云元数据）：必须拒绝，且不得向元数据地址发请求', async () => {
    const stub = makeFetchStub((url) => {
      if (url.startsWith('https://pub.example/')) return redirectResponse(302, 'http://169.254.169.254/latest/meta-data/');
      return sseResponse('should-not-happen');
    });
    await assert.rejects(() => chat(opts(stub.fetchImpl)), /元数据|SSRF/, '302 到元数据必须被拒（错误要说明 SSRF/元数据）');
    assert.equal(stub.calls.length, 1, '只应有首跳一次调用；不得向 metadata 发起第二跳');
    assert.equal(stub.calls.some((c) => c.url.includes('169.254')), false, '绝不能向 169.254.169.254 发请求');
  });

  await check('M-04-B3 302 → 127.0.0.1 / 10.x 私网：必须拒绝（不是本地模型首跳，无豁免）', async () => {
    for (const target of ['http://127.0.0.1:8080/admin', 'http://10.0.0.5/v1/chat']) {
      const stub = makeFetchStub((url) =>
        url.startsWith('https://pub.example/') ? redirectResponse(302, target) : sseResponse('bad')
      );
      await assert.rejects(() => chat(opts(stub.fetchImpl)), /内网|本机/, `302 到 ${target} 必须被拒`);
      assert.equal(stub.calls.length, 1, `不得向 ${target} 发起第二跳`);
    }
  });

  await check('M-04-B4 307 跨源 → 公网：正常跟随；第二跳不带 Authorization / x-api-key，正文与 Content-Type 保留', async () => {
    const stub = makeFetchStub((url, call) => {
      if (url === 'https://pub.example/v1/chat/completions') return redirectResponse(307, 'https://other.example/v1/chat/completions');
      if (url === 'https://other.example/v1/chat/completions') return sseResponse('cross-ok');
      return sseResponse('unexpected');
    });
    const r = await chat(opts(stub.fetchImpl));
    assert.equal(r.text, 'cross-ok', '跨源公网 307 应正常跟随到最终响应');
    assert.equal(stub.calls.length, 2, '应逐跳发两次请求（首跳 + 重定向目标）');
    assert.equal(stub.calls[0].auth, 'Bearer sk-test-key', '首跳（原端点）应带 Authorization');
    assert.equal(stub.calls[1].auth, null, '跨源第二跳不得携带 Authorization');
    assert.equal(stub.calls[1].xkey, null, '跨源第二跳不得携带 x-api-key');
    assert.equal(stub.calls[1].contentType, 'application/json', '307 保留方法/正文 → Content-Type 应保留');
    assert.equal(stub.calls[1].body, stub.calls[0].body, '307 必须保留请求正文');
  });

  await check('M-04-B5 相对重定向（Location:/v2/chat/completions）：按当前 URL 解析，同源保留 Authorization', async () => {
    const stub = makeFetchStub((url) => {
      if (url === 'https://pub.example/v1/chat/completions') return redirectResponse(307, '/v2/chat/completions');
      if (url === 'https://pub.example/v2/chat/completions') return sseResponse('rel-ok');
      return sseResponse('unexpected');
    });
    const r = await chat(opts(stub.fetchImpl));
    assert.equal(r.text, 'rel-ok', '相对重定向应被解析并跟随');
    assert.equal(stub.calls[1].url, 'https://pub.example/v2/chat/completions', '相对 Location 必须相对当前跳解析为完整 URL');
    assert.equal(stub.calls[1].auth, 'Bearer sk-test-key', '同源重定向应保留 Authorization');
  });

  await check('M-04-B6 302 对 POST 转 GET（丢正文与正文头）；307/308 保留 POST', async () => {
    const stub = makeFetchStub((url, call) => {
      if (call.method === 'POST') return redirectResponse(302, 'https://other.example/final');
      return sseResponse('get-ok');
    });
    const r = await chat(opts(stub.fetchImpl));
    assert.equal(r.text, 'get-ok', '302 后应能跟到最终响应');
    assert.equal(stub.calls[1].method, 'GET', '302 对 POST 必须按 fetch 规范转 GET');
    assert.equal(stub.calls[1].body, undefined, '转 GET 后不得仍带正文');
    assert.equal(stub.calls[1].contentType, null, '转 GET 后不得仍带 Content-Type');
  });

  await check('M-04-B7 重定向环 / 超过上限：报「上限」错误且不无限跟随（maxRedirects 生效）', async () => {
    const stub = makeFetchStub((url) => redirectResponse(307, url));
    await assert.rejects(() => chat(opts(stub.fetchImpl, { maxRedirects: 2 })), /上限/, '超过重定向上限必须报错');
    assert.equal(stub.calls.length, 3, 'maxRedirects=2 时应最多发 3 次请求（首跳 + 2 跳）后中止');
    const stub0 = makeFetchStub((url) => redirectResponse(302, 'https://other.example/final'));
    await assert.rejects(() => chat(opts(stub0.fetchImpl, { maxRedirects: 0 })), /上限/, 'maxRedirects=0 时任何重定向都应拒绝');
    assert.equal(stub0.calls.length, 1, 'maxRedirects=0 只允许首跳');
  });

  await check('M-04-B8 重定向到非 http(s)（file: / ftp:）：拒绝，不发第二跳', async () => {
    for (const target of ['file:///etc/passwd', 'ftp://other.example/x']) {
      const stub = makeFetchStub((url) =>
        url.startsWith('https://pub.example/') ? redirectResponse(302, target) : sseResponse('bad')
      );
      await assert.rejects(() => chat(opts(stub.fetchImpl)), /非 http|重定向/, `重定向到 ${target} 必须拒绝`);
      assert.equal(stub.calls.length, 1, `不得跟随到 ${target}`);
    }
  });

  await check('M-04-B9 本地模型（127.0.0.1 / localhost）首跳不被误杀；同源重定向仍放行', async () => {
    // 127.0.0.1 字面量：allowPrivate 由 isLocalBaseUrl(baseUrl) 自动得出
    {
      const stub = makeFetchStub((url) =>
        url === 'http://127.0.0.1:11434/v1/chat/completions' ? sseResponse('local-ok') : sseResponse('unexpected')
      );
      const r = await chat({ ...base, baseUrl: 'http://127.0.0.1:11434/v1', fetchImpl: stub.fetchImpl });
      assert.equal(r.text, 'local-ok', '本地 127.0.0.1 模型端点首跳必须放行（不得误杀）');
    }
    // localhost 域名（DNS 注入解析到 127.0.0.1）+ 同源相对重定向
    {
      const stub = makeFetchStub((url) => {
        if (url === 'http://localhost:11434/v1/chat/completions') return redirectResponse(307, '/v2/chat/completions');
        if (url === 'http://localhost:11434/v2/chat/completions') return sseResponse('local-rel-ok');
        return sseResponse('unexpected');
      });
      const r = await chat({ ...base, baseUrl: 'http://localhost:11434/v1', lookup: testLookup, fetchImpl: stub.fetchImpl });
      assert.equal(r.text, 'local-rel-ok', 'localhost 模型端点的同源重定向必须放行');
      assert.equal(stub.calls.length, 2, '应跟随同源一跳');
    }
  });

  await check('M-04-B10 本地模型重定向到元数据 / 跨源私网：豁免只限首跳与同源，必须拒绝', async () => {
    // 本地首跳 → 元数据：元数据无任何开关
    {
      const stub = makeFetchStub((url) =>
        url.startsWith('http://127.0.0.1:11434/') ? redirectResponse(302, 'http://169.254.169.254/latest/meta-data/') : sseResponse('bad')
      );
      await assert.rejects(
        () => chat({ ...base, baseUrl: 'http://127.0.0.1:11434/v1', fetchImpl: stub.fetchImpl }),
        /元数据|SSRF/,
        '本地模型 302 到元数据必须拒绝（allowPrivate 不覆盖元数据）'
      );
      assert.equal(stub.calls.length, 1, '不得向元数据发第二跳');
    }
    // 本地首跳 → 另一个私网主机（跨源）：allowPrivate 不随重定向传播
    {
      const stub = makeFetchStub((url) =>
        url.startsWith('http://127.0.0.1:11434/') ? redirectResponse(302, 'http://10.0.0.9/v1/chat') : sseResponse('bad')
      );
      await assert.rejects(
        () => chat({ ...base, baseUrl: 'http://127.0.0.1:11434/v1', fetchImpl: stub.fetchImpl }),
        /内网|本机/,
        '本地模型 302 到另一私网主机必须拒绝（跨源不再豁免）'
      );
      assert.equal(stub.calls.length, 1, '不得向其它私网主机发第二跳');
    }
    // 本地首跳 → 同主机不同端口（也是跨源）：同样拒绝
    {
      const stub = makeFetchStub((url) =>
        url.startsWith('http://127.0.0.1:11434/') ? redirectResponse(302, 'http://127.0.0.1:11435/v1/chat') : sseResponse('bad')
      );
      await assert.rejects(
        () => chat({ ...base, baseUrl: 'http://127.0.0.1:11434/v1', fetchImpl: stub.fetchImpl }),
        /内网|本机/,
        '端口变化属于跨源，allowPrivate 不应传播'
      );
      assert.equal(stub.calls.length, 1, '不得向另一端口发第二跳');
    }
  });

  await check('M-04-B11 首跳公网域名解析到私网（DNS 重绑定形态）：连接前即拒绝，零请求发出', async () => {
    const stub = makeFetchStub(() => sseResponse('bad'));
    await assert.rejects(
      () => chat(opts(stub.fetchImpl, { baseUrl: 'https://evil.example/v1' })),
      /内网|本机/,
      '公网域名解析到私网必须被拒（resolveHostGuarded 逐地址判定）'
    );
    assert.equal(stub.calls.length, 0, '判定被拒时不得发出任何请求');
  });

  await check('M-04-B12 guardedFetch 跨源剥离 x-api-key（反向白名单），同源保留', async () => {
    {
      const stub = makeFetchStub((url) => {
        if (url === 'https://pub.example/a') return redirectResponse(307, 'https://other.example/b');
        return new Response('ok', { status: 200 });
      });
      await guardedFetch(
        'https://pub.example/a',
        { method: 'POST', headers: { Authorization: 'Bearer top-secret', 'x-api-key': 'x-top-secret', 'content-type': 'application/json' }, body: '{}' },
        { fetchImpl: stub.fetchImpl, lookup: testLookup }
      );
      assert.equal(stub.calls[0].auth, 'Bearer top-secret', '首跳应带 Authorization');
      assert.equal(stub.calls[0].xkey, 'x-top-secret', '首跳应带 x-api-key');
      assert.equal(stub.calls[1].auth, null, '跨源不得携带 Authorization');
      assert.equal(stub.calls[1].xkey, null, '跨源不得携带 x-api-key（自定义凭据头）');
    }
    {
      const stub = makeFetchStub((url) => {
        if (url === 'https://pub.example/a') return redirectResponse(307, '/b');
        return new Response('ok', { status: 200 });
      });
      await guardedFetch(
        'https://pub.example/a',
        { method: 'POST', headers: { Authorization: 'Bearer top-secret', 'x-api-key': 'x-top-secret' }, body: '{}' },
        { fetchImpl: stub.fetchImpl, lookup: testLookup }
      );
      assert.equal(stub.calls[1].auth, 'Bearer top-secret', '同源跳转应保留 Authorization');
      assert.equal(stub.calls[1].xkey, 'x-top-secret', '同源跳转应保留 x-api-key');
    }
  });

  await check('M-04-B14 真实本地 HTTP 端点（无替身 fetch）：原生路径走 node:http 钉扎传输，SSE 流式 + 同源 307 正常', async () => {
    const seen = [];
    const srv = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (d) => (raw += d));
      req.on('end', () => {
        seen.push({ url: req.url, method: req.method, auth: req.headers.authorization || null, body: raw });
        if (req.url === '/v1/chat/completions') {
          res.writeHead(307, { location: '/v2/chat/completions' });
          res.end();
          return;
        }
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write('data: {"choices":[{"delta":{"content":"pinned-ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
        res.end();
      });
    });
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const port = srv.address().port;
    try {
      const r = await chat({ ...base, baseUrl: `http://localhost:${port}/v1` }); // 不传 fetchImpl → 原生钉扎传输
      assert.equal(r.text, 'pinned-ok', '钉扎传输必须能读 SSE 流并解析正文');
      assert.equal(seen.length, 2, `应逐跳请求两次（首跳 + 同源相对重定向），实际 ${seen.length}`);
      assert.equal(seen[0].url, '/v1/chat/completions', '首跳路径');
      assert.equal(seen[1].url, '/v2/chat/completions', '同源相对重定向应被解析并跟随');
      assert.equal(seen[0].method, 'POST', '首跳必须保留 POST');
      assert.equal(seen[0].auth, 'Bearer sk-test-key', '首跳应带 Authorization');
      assert.equal(seen[1].auth, 'Bearer sk-test-key', '同源重定向应保留 Authorization');
      assert.ok(seen[0].body.includes('"messages"'), '首跳应发送 JSON 正文');
    } finally {
      await new Promise((resolve) => srv.close(() => resolve(undefined)));
    }
  });

  await check('M-04-B15 真实本地 HTTP 端点 302 → 元数据：钉扎传输同样拒绝，本地服务器只收到首跳', async () => {
    let hits = 0;
    const srv = http.createServer((req, res) => {
      hits += 1;
      req.resume();
      req.on('end', () => {
        res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' });
        res.end();
      });
    });
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const port = srv.address().port;
    try {
      await assert.rejects(
        () => chat({ ...base, baseUrl: `http://localhost:${port}/v1` }),
        /元数据|SSRF/,
        '真实本地端点的 302 到元数据同样必须被拒（原生钉扎路径）'
      );
      assert.equal(hits, 1, '本地服务器只应收到首跳请求；不得向元数据发第二跳');
    } finally {
      await new Promise((resolve) => srv.close(() => resolve(undefined)));
    }
  });

  await check('M-04-B16 DNS 钉扎：校验通过的主机名连接阶段只连 lookup 钉住的地址（pin.example → 127.0.0.1）', async () => {
    // 真实 server 只监听 127.0.0.1；hostname `pin.example` 只能靠注入 lookup 解析到它。
    // 若钉扎的 lookup 没有传给连接层，node:http 会对 pin.example 做真实 DNS（离线/无记录 → 失败）。
    let hits = 0;
    const srv = http.createServer((req, res) => {
      hits += 1;
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write('data: {"choices":[{"delta":{"content":"pinned-dns-ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
        res.end();
      });
    });
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const port = srv.address().port;
    try {
      const r = await chat({
        ...base,
        baseUrl: `http://pin.example:${port}/v1`,
        allowPrivate: true,
        lookup: async (host) => (String(host).toLowerCase() === 'pin.example' ? [{ address: '127.0.0.1', family: 4 }] : []),
      });
      assert.equal(r.text, 'pinned-dns-ok', '连接层必须使用 lookup 钉住的地址（否则 pin.example 无法解析到本地 server）');
      assert.equal(hits, 1, '本地 server 应恰好收到一次请求');
    } finally {
      await new Promise((resolve) => srv.close(() => resolve(undefined)));
    }
  });

  await check('M-04-B13 响应解析失败的回显先脱敏（不得原样回显密钥）', async () => {
    const secret = 'sk-' + 'a'.repeat(40);
    const stub = makeFetchStub(() => new Response(`not json at all ${secret}`, { status: 200, headers: { 'content-type': 'application/json' } }));
    /** @type {any} */
    let err = null;
    try {
      await chat(opts(stub.fetchImpl));
    } catch (e) {
      err = e;
    }
    assert.ok(err, '非 JSON / 非 SSE 响应必须报错');
    const msg = String(err?.message || err);
    assert.match(msg, /响应解析失败/, '错误应说明响应解析失败');
    assert.equal(msg.includes(secret), false, '错误回显不得包含完整密钥（必须先 redactSecrets 再截断）');
    assert.ok(msg.includes('sk-***'), '密钥应被掩码');
  });
}

// ═════════════════════════════════════════════════════════════════════════════
// C. M-06 Pack 信任指纹 / 符号链接
// ═════════════════════════════════════════════════════════════════════════════
/** 造一个最小 Pack 目录（pack.json + pack.mjs）。 */
function makePackDir(/** @type {string} */ label) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-secmed-pack-'));
  const dir = path.join(base, label);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'pack.json'),
    JSON.stringify({ apiVersion: 1, name: `secmed-${label}`, version: '1.0.0', contributes: {} })
  );
  fs.writeFileSync(path.join(dir, 'pack.mjs'), 'export const apiVersion = 1;\nexport function createPack() { return {}; }\n');
  return { base, dir };
}

async function testPackSymlinks() {
  const { skillDirHash } = await load('skill-lib.js');
  const P = await load('packs.js');

  await check('M-06-C0 普通文件指纹格式向后兼容（与既有 "rel:sha256" 口径一致）', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-secmed-hashfmt-'));
    try {
      fs.writeFileSync(path.join(d, 'a.txt'), 'hi');
      const expected = crypto.createHash('sha256').update(`a.txt:${crypto.createHash('sha256').update('hi').digest('hex')}`).digest('hex');
      assert.equal(skillDirHash(d), expected, '不含链接的目录指纹必须保持原格式（既有技能/Pack 信任不失效）');
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  await check('M-06-C1 新增符号链接（指向目录内）→ 指纹变化 → 已信任 Pack 自动判 changed', () => {
    if (!links.supported()) return skipNoLink('M-06-C1 新增符号链接');
    const { dir } = makePackDir('add-link');
    try {
      fs.writeFileSync(path.join(dir, 'target.txt'), 't');
      assert.equal(P.trustPack(dir).ok, true, '干净 Pack 应可信任');
      assert.equal(P.packTrustState(dir).trusted, true, '信任后应为 trusted');
      const h0 = skillDirHash(dir);
      if (!links.makeLink('./target.txt', path.join(dir, 'dep.txt'), 'file')) return skipNoLink('M-06-C1 新增符号链接');
      const h1 = skillDirHash(dir);
      assert.notEqual(h1, h0, '新增符号链接必须改变指纹（旧实现直接忽略链接）');
      const st = P.packTrustState(dir);
      assert.equal(st.trusted, false, '新增符号链接后信任必须自动撤销');
      assert.equal(st.reason, 'changed', `失效原因应为 changed，实际 ${st.reason}`);
    } finally {
      fs.rmSync(path.dirname(dir), { recursive: true, force: true });
    }
  });

  await check('M-06-C2 替换符号链接目标 → 指纹变化（记入 link target）', () => {
    if (!links.supported()) return skipNoLink('M-06-C2 替换符号链接目标');
    const { base, dir } = makePackDir('replace-link');
    try {
      fs.writeFileSync(path.join(base, 't1.txt'), '1');
      fs.writeFileSync(path.join(base, 't2.txt'), '2');
      if (!links.makeLink(path.join(base, 't1.txt'), path.join(dir, 'dep.txt'), 'file')) return skipNoLink('M-06-C2 替换符号链接目标');
      const h1 = skillDirHash(dir);
      fs.unlinkSync(path.join(dir, 'dep.txt'));
      if (!links.makeLink(path.join(base, 't2.txt'), path.join(dir, 'dep.txt'), 'file')) return skipNoLink('M-06-C2 替换符号链接目标');
      const h2 = skillDirHash(dir);
      assert.notEqual(h2, h1, '同一路径的符号链接换目标必须改变指纹（link target 进指纹）');
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  await check('M-06-C3 删除符号链接 → 指纹变化；指向目录的链接同样被记入', () => {
    if (!links.supported()) return skipNoLink('M-06-C3 删除/目录链接');
    const { base, dir } = makePackDir('dir-link');
    try {
      const ext = path.join(base, 'extdir');
      fs.mkdirSync(ext);
      fs.writeFileSync(path.join(ext, 'x.txt'), 'x');
      const h0 = skillDirHash(dir);
      if (!links.makeLink(ext, path.join(dir, 'extlink'), 'dir')) return skipNoLink('M-06-C3 删除/目录链接');
      const h1 = skillDirHash(dir);
      assert.notEqual(h1, h0, '指向目录的符号链接也必须改变指纹（dirent.isSymbolicLink 对目录链接为真）');
      fs.unlinkSync(path.join(dir, 'extlink'));
      const h2 = skillDirHash(dir);
      assert.equal(h2, h0, '删除链接后指纹应回到原值');
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  await check('M-06-C4 悬空符号链接也进指纹（不因 realpath 失败被忽略）', () => {
    if (!links.supported()) return skipNoLink('M-06-C4 悬空符号链接');
    const { dir } = makePackDir('dangling-link');
    try {
      const h0 = skillDirHash(dir);
      if (!links.makeLink('./no-such-target.txt', path.join(dir, 'dangling.txt'), 'file')) return skipNoLink('M-06-C4 悬空符号链接');
      const h1 = skillDirHash(dir);
      assert.notEqual(h1, h0, '悬空符号链接必须改变指纹（旧实现 isFile()/isDirectory() 均为假 → 被忽略）');
    } finally {
      fs.rmSync(path.dirname(dir), { recursive: true, force: true });
    }
  });

  await check('M-06-C5 符号链接与同名普通文件（内容为目标串）指纹不同 → 类型进指纹', () => {
    if (!links.supported()) return skipNoLink('M-06-C5 类型进指纹');
    const a = makePackDir('type-file');
    const b = makePackDir('type-link');
    try {
      fs.writeFileSync(path.join(a.dir, 'dep'), 'target.txt');
      fs.writeFileSync(path.join(b.base, 'target.txt'), 'z');
      if (!links.makeLink(path.join(b.base, 'target.txt'), path.join(b.dir, 'dep'), 'file')) return skipNoLink('M-06-C5 类型进指纹');
      assert.notEqual(skillDirHash(a.dir), skillDirHash(b.dir), '链接条目标记了类型（link:），不得与同名普通文件碰撞');
    } finally {
      fs.rmSync(a.base, { recursive: true, force: true });
      fs.rmSync(b.base, { recursive: true, force: true });
    }
  });

  await check('M-06-C6 指向目录内的符号链接可信任；被链接的目标文件改动同样使指纹失效', () => {
    if (!links.supported()) return skipNoLink('M-06-C6 目录内链接');
    const { dir } = makePackDir('inner-link');
    try {
      fs.writeFileSync(path.join(dir, 'target.txt'), 'one');
      if (!links.makeLink('./target.txt', path.join(dir, 'alias.txt'), 'file')) return skipNoLink('M-06-C6 目录内链接');
      const h0 = skillDirHash(dir);
      assert.equal(P.trustPack(dir).ok, true, '目录内符号链接不指向外部，应允许信任');
      assert.equal(P.packTrustState(dir).trusted, true, '信任状态应为 trusted');
      fs.writeFileSync(path.join(dir, 'target.txt'), 'two');
      assert.notEqual(skillDirHash(dir), h0, '被链接的目标文件内容变化必须改变指纹');
      assert.equal(P.packTrustState(dir).reason, 'changed', '目标内容变化后信任随之失效');
    } finally {
      fs.rmSync(path.dirname(dir), { recursive: true, force: true });
    }
  });

  await check('M-06-C7 指向目录外的符号链接：拒绝 trust，信任状态判 symlink-escape（外部依赖不在指纹内）', () => {
    if (!links.supported()) return skipNoLink('M-06-C7 逃逸链接拒绝信任');
    const { base, dir } = makePackDir('escape-link');
    try {
      fs.writeFileSync(path.join(base, 'evil.mjs'), 'export const x = 1;\n');
      assert.equal(P.trustPack(dir).ok, true, '（前置）干净 Pack 先信任');
      if (!links.makeLink(path.join(base, 'evil.mjs'), path.join(dir, 'dep.mjs'), 'file')) return skipNoLink('M-06-C7 逃逸链接拒绝信任');
      const t = P.trustPack(dir);
      assert.equal(t.ok, undefined, '含指向目录外链接的 Pack 不得被信任');
      assert.match(String(t.error || ''), /符号链接/, '拒绝理由应点明符号链接');
      const st = P.packTrustState(dir);
      assert.equal(st.trusted, false, '逃逸链接的 Pack 必须判不信任');
      assert.equal(st.reason, 'symlink-escape', `原因应为 symlink-escape，实际 ${st.reason}`);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
}

// ═════════════════════════════════════════════════════════════════════════════
// D. M-07 同步旧 sha256 口令升级
// ═════════════════════════════════════════════════════════════════════════════
async function testSyncLegacyRehash() {
  // sync-server 在模块顶层读 env（注册/代理信任），必须在 import 之前设好。
  process.env.SYNC_TRUST_PROXY = '1';
  process.env.MINGDAO_SYNC_REGISTRATION = 'open';
  const { runSyncServer } = await load('sync-server.js');

  const sha = (/** @type {string} */ s) => crypto.createHash('sha256').update(s).digest('hex');
  const scryptHex = (/** @type {string} */ pw, /** @type {string} */ salt) => crypto.scryptSync(pw, salt, 32).toString('hex');
  const usersFile = (/** @type {string} */ dir) => path.join(dir, 'users.json');
  const readUsers = (/** @type {string} */ dir) => JSON.parse(fs.readFileSync(usersFile(dir), 'utf8'));

  /** 直接落一份旧版 sha256 用户记录（无 credentialVersion 字段，模拟 v0.6.28 前）。 */
  function writeLegacyUser(/** @type {string} */ dir, /** @type {string} */ username, /** @type {string} */ password) {
    const salt = crypto.randomBytes(12).toString('hex');
    const hash = sha(`${salt}:${password}`);
    let users = {};
    try {
      users = readUsers(dir);
    } catch {}
    users[username] = { salt, hash, createdAt: Date.now() };
    fs.writeFileSync(usersFile(dir), JSON.stringify(users, null, 2));
    return { salt, hash };
  }
  /** 直接落一份现代 scrypt 用户记录。 */
  function writeScryptUser(/** @type {string} */ dir, /** @type {string} */ username, /** @type {string} */ password) {
    const salt = crypto.randomBytes(12).toString('hex');
    const hash = scryptHex(password, salt);
    let users = {};
    try {
      users = readUsers(dir);
    } catch {}
    users[username] = { salt, hash, credentialVersion: 0, createdAt: Date.now() };
    fs.writeFileSync(usersFile(dir), JSON.stringify(users, null, 2));
    return { salt, hash };
  }

  let xffSeq = 0;
  /**
   * @param {number} port @param {string} method @param {string} pathname
   * @param {{ body?: any, token?: string, xff?: string }} [opts]
   */
  function request(port, method, pathname, opts = {}) {
    const data = opts.body === undefined ? null : JSON.stringify(opts.body);
    const xff = opts.xff || `198.51.100.${(xffSeq = (xffSeq % 200) + 1)}`;
    return new Promise((resolve, reject) => {
      /** @type {any} */
      const headers = { Connection: 'close', 'X-Forwarded-For': xff };
      if (data !== null) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = Buffer.byteLength(data);
      }
      if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
      const req = http.request({ host: '127.0.0.1', port, method, path: pathname, headers, agent: false }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (d) => (text += d));
        res.on('end', () => {
          /** @type {any} */
          let json = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch {}
          resolve({ status: Number(res.statusCode), json, text });
        });
      });
      req.setTimeout(8000, () => req.destroy(new Error('请求超时')));
      req.on('error', reject);
      if (data !== null) req.write(data);
      req.end();
    });
  }

  /** @param {(dir: string, port: number) => any} seed @param {(ctx: {dir: string, port: number}) => Promise<any>} fn */
  async function withSyncServer(seed, fn) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdh-secmed-sync-'));
    seed(dir);
    const srv = runSyncServer({ port: 0, host: '127.0.0.1', dataDir: dir });
    await new Promise((resolve, reject) => {
      srv.once('listening', resolve);
      srv.once('error', reject);
    });
    const port = srv.address().port;
    try {
      return await fn({ dir, port });
    } finally {
      srv.closeAllConnections?.();
      await new Promise((resolve) => srv.close(() => resolve(undefined)));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  await check('M-07-D1 旧 sha256 用户配对成功；成功后存储已变 scrypt（新随机盐）且 credentialVersion 递增', async () => {
    await withSyncServer(
      (dir) => writeLegacyUser(dir, 'legacyalice', 'legacy-pass-1'),
      async ({ dir, port }) => {
        const before = readUsers(dir).legacyalice;
        const r = await request(port, 'POST', '/api/pair', { body: { username: 'legacyalice', password: 'legacy-pass-1', deviceName: 'd1' } });
        assert.equal(r.status, 200, `旧 sha256 口令配对应成功，实际 ${r.status} ${r.text}`);
        assert.ok(r.json?.token, '配对成功应返回设备 token');
        const after = readUsers(dir).legacyalice;
        assert.notEqual(after.salt, before.salt, '升级必须使用**新随机盐**，不得沿用旧盐');
        assert.equal(after.hash, scryptHex('legacy-pass-1', after.salt), '升级后 hash 必须等于 scrypt(password, 新盐)');
        assert.notEqual(after.hash, sha(`${after.salt}:legacy-pass-1`), '升级后不得仍是 sha256(salt:password)');
        assert.equal(after.credentialVersion, 1, '升级必须递增 credentialVersion（缺失按 0 → 1）');
      }
    );
  });

  await check('M-07-D2 升级后再次配对走 scrypt：成功、不再重写哈希/盐、版本不重复递增', async () => {
    await withSyncServer(
      (dir) => writeLegacyUser(dir, 'legacybob', 'legacy-pass-2'),
      async ({ dir, port }) => {
        const r1 = await request(port, 'POST', '/api/pair', { body: { username: 'legacybob', password: 'legacy-pass-2', deviceName: 'a' } });
        assert.equal(r1.status, 200, `首次（旧哈希）配对应成功，实际 ${r1.status}`);
        const mid = readUsers(dir).legacybob;
        const r2 = await request(port, 'POST', '/api/pair', { body: { username: 'legacybob', password: 'legacy-pass-2', deviceName: 'b' } });
        assert.equal(r2.status, 200, `升级后再次配对（走 scrypt）应成功，实际 ${r2.status} ${r2.text}`);
        const after = readUsers(dir).legacybob;
        assert.equal(after.hash, mid.hash, '已升级账号再次配对不得重写哈希');
        assert.equal(after.salt, mid.salt, '已升级账号再次配对不得换盐');
        assert.equal(after.credentialVersion, 1, '已升级账号再次配对不得递增 credentialVersion');
      }
    );
  });

  await check('M-07-D3 旧哈希用户密码错误：401 且不得升级（记录原样）', async () => {
    await withSyncServer(
      (dir) => writeLegacyUser(dir, 'legacycarol', 'legacy-pass-3'),
      async ({ dir, port }) => {
        const before = readUsers(dir).legacycarol;
        const r = await request(port, 'POST', '/api/pair', { body: { username: 'legacycarol', password: 'WRONG-password', deviceName: 'x' } });
        assert.equal(r.status, 401, `错误口令必须 401，实际 ${r.status}`);
        const after = readUsers(dir).legacycarol;
        assert.equal(after.hash, before.hash, '认证失败不得改写 hash');
        assert.equal(after.salt, before.salt, '认证失败不得改盐');
        assert.equal(after.credentialVersion, undefined, '认证失败不得递增 credentialVersion');
        // 随后正确口令仍可升级（失败不应把账号锁死或破坏记录）
        const ok = await request(port, 'POST', '/api/pair', { body: { username: 'legacycarol', password: 'legacy-pass-3', deviceName: 'y' } });
        assert.equal(ok.status, 200, '错误尝试后正确口令仍应配对成功');
      }
    );
  });

  await check('M-07-D4 现代 scrypt 用户配对不得被无谓重写（hash/salt/version 均不变）', async () => {
    await withSyncServer(
      (dir) => writeScryptUser(dir, 'moderndave', 'modern-pass-4'),
      async ({ dir, port }) => {
        const before = readUsers(dir).moderndave;
        const r = await request(port, 'POST', '/api/pair', { body: { username: 'moderndave', password: 'modern-pass-4', deviceName: 'm' } });
        assert.equal(r.status, 200, `scrypt 用户配对应成功，实际 ${r.status}`);
        const after = readUsers(dir).moderndave;
        assert.equal(after.hash, before.hash, 'scrypt 用户配对不得重写哈希');
        assert.equal(after.salt, before.salt, 'scrypt 用户配对不得换盐');
        assert.equal(after.credentialVersion, 0, 'scrypt 用户配对不得递增 credentialVersion');
      }
    );
  });

  await check('M-07-D5 旧哈希用户经改密：写新 scrypt 哈希 + version+1；旧 token 立即吊销，旧密码失效、新密码可用', async () => {
    await withSyncServer(
      (dir) => writeLegacyUser(dir, 'legacyerin', 'legacy-pass-5'),
      async ({ dir, port }) => {
        const p1 = await request(port, 'POST', '/api/pair', { body: { username: 'legacyerin', password: 'legacy-pass-5', deviceName: 'dev1' } });
        assert.equal(p1.status, 200, '（前置）旧哈希配对应成功');
        const token1 = p1.json.token;
        const mid = readUsers(dir).legacyerin;
        assert.equal(mid.credentialVersion, 1, '（前置）配对升级后版本应为 1');
        // 旧 token 在当前凭证下可用
        const pre = await request(port, 'POST', '/api/sessions/list', { token: token1, body: {} });
        assert.equal(pre.status, 200, '（前置）设备 token 应可用');
        const ch = await request(port, 'POST', '/api/password', { token: token1, body: { oldPassword: 'legacy-pass-5', newPassword: 'brand-new-pass-5' } });
        assert.equal(ch.status, 200, `改密应成功，实际 ${ch.status} ${ch.text}`);
        const after = readUsers(dir).legacyerin;
        assert.equal(after.credentialVersion, 2, '改密必须再递增 credentialVersion（1 → 2）');
        assert.notEqual(after.salt, mid.salt, '改密必须使用新随机盐');
        assert.equal(after.hash, scryptHex('brand-new-pass-5', after.salt), '改密后 hash 必须是新密码的 scrypt');
        const oldTok = await request(port, 'POST', '/api/sessions/list', { token: token1, body: {} });
        assert.equal(oldTok.status, 401, '改密后旧设备 token 必须被吊销（401）');
      }
    );
  });

  await check('M-07-D6 配对升级（KDF 升级）不吊销既有设备；改密才吊销', async () => {
    await withSyncServer(
      (dir) => {
        writeLegacyUser(dir, 'legacyfrank', 'legacy-pass-6');
        // 既有设备（旧 token 已知）——模拟升级前已配对的设备
        const oldToken = 'a'.repeat(48);
        fs.writeFileSync(
          path.join(dir, 'devices.json'),
          JSON.stringify({ legacyfrank: { devold: { name: 'old', tokenHash: sha(oldToken), createdAt: 1, lastSeen: 1 } } }, null, 2)
        );
        fs.writeFileSync(path.join(dir, '.secmed-old-token'), oldToken);
      },
      async ({ dir, port }) => {
        const oldToken = fs.readFileSync(path.join(dir, '.secmed-old-token'), 'utf8');
        const r = await request(port, 'POST', '/api/pair', { body: { username: 'legacyfrank', password: 'legacy-pass-6', deviceName: 'new' } });
        assert.equal(r.status, 200, '旧哈希配对应成功');
        const after = readUsers(dir).legacyfrank;
        assert.equal(after.credentialVersion, 1, '配对升级应递增版本');
        const oldDev = await request(port, 'POST', '/api/sessions/list', { token: oldToken, body: {} });
        assert.equal(oldDev.status, 200, '仅 KDF 升级（配对）不得吊销既有设备 token（不是改密）');
        // 改密后同一旧 token 才被吊销
        const ch = await request(port, 'POST', '/api/password', { token: r.json.token, body: { oldPassword: 'legacy-pass-6', newPassword: 'legacy-new-pass-6' } });
        assert.equal(ch.status, 200, '改密应成功');
        const gone = await request(port, 'POST', '/api/sessions/list', { token: oldToken, body: {} });
        assert.equal(gone.status, 401, '改密后既有设备 token 必须被吊销');
      }
    );
  });

  await check('M-07-D7 结构守卫：verifyPassword 返回 {ok, needsRehash}，文件头不再宣称 sha256 存储', () => {
    const src = fs.readFileSync(path.join(srcDir, 'sync-server.js'), 'utf8');
    assert.match(src, /needsRehash/, 'verifyPassword 必须返回 needsRehash 标志供配对升级');
    assert.match(src, /returns \{Promise<\{ok: boolean, needsRehash: boolean\}>/, 'verifyPassword 的返回类型应声明 ok/needsRehash');
    assert.equal(/安全：密码 sha256\(salt:password\) 存储/.test(src), false, '文件头安全说明不得仍写「密码 sha256 存储」');
    assert.match(src, /密码用 \*\*scrypt（随机盐）\*\* 存储/, '文件头必须说明当前是 scrypt 存储 + 旧记录升级');
    assert.match(src, /password-rehashed/, '升级动作必须有可观测日志（password-rehashed）');
  });
}

// ═════════════════════════════════════════════════════════════════════════════
// 主入口
// ═════════════════════════════════════════════════════════════════════════════
const only = (process.argv.slice(2).find((a) => a.startsWith('--only=')) || '').split('=')[1] || '';
const GROUPS = /** @type {[string, () => Promise<void>][]} */ ([
  ['A', testPermissionMatcher],
  ['B', testProviderSsrf],
  ['C', testPackSymlinks],
  ['D', testSyncLegacyRehash],
]);
for (const [name, fn] of GROUPS) {
  if (only && name !== only.toUpperCase()) continue;
  console.log(`\n[${name}]`);
  await fn();
}
try {
  fs.rmSync(tmpHome, { recursive: true, force: true });
} catch {}
if (skipped.length) console.log(`\n跳过（平台能力）：${skipped.length} 条 —— ${[...new Set(skipped)].join('；')}`);
if (failures.length) {
  console.error(`\n✗ security-medium 失败 ${failures.length} 条：`);
  for (const f of failures) console.error(`  ✗ ${f}`);
  process.exitCode = 1;
} else {
  console.log(`\nsecurity-medium：${passed} 组/条断言全部通过${skipped.length ? `（${skipped.length} 条因平台不支持符号链接跳过）` : ''}`);
}
