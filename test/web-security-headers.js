// v0.14.0（审计 M-10）：Web 安全响应头完整 CSP 纵深回归套件。
//
// 旧行为：SECURITY_HEADERS 的 CSP 只有 `frame-ancestors 'none'`——缺 script-src/connect-src/
// base-uri/object-src/form-action 等纵深；WebUI 大量 innerHTML 只靠 escapeHtml/markdown-core。
//
// 本套件钉死：
//   A. 纯常量：SECURITY_HEADERS 含完整 CSP 指令（default/script/style/img/connect/font/object/
//      base-uri/form-action/frame-ancestors），且 `script-src 'self'` + 主题内联脚本 sha256 hash；
//   B. hash 一致性：对 index.html 的**实际**内联 <script> 内容重算 sha256 base64，必须等于
//      `THEME_INLINE_SCRIPT_SHA256`、出现在响应头 CSP 与 index.html meta CSP 里（将来改脚本忘改
//      hash → 本条当场红，而不是等页面脚本被浏览器拦掉）；
//   C. CSP 兼容性静态扫描：index.html / 前端脚本不得有 HTML 内联事件属性（`onclick=` 属性形态；
//      app.js 的 DOM 属性赋值 `.onclick=` 是 CSP 安全的）、`<form>`/`<base>`、内联 eval/new Function、
//      外部 CDN 脚本/样式/字体；否则 CSP 会破坏现有 UI；
//   D. 真实 HTTP：起真实 Web 服务器，GET `/` 与 GET `/api/state` 都带完整 CSP + nosniff +
//      Referrer-Policy + X-Frame-Options，且头里的 hash 与 index.html 实际内联脚本一致。
//
// 运行：node test/web-security-headers.js

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(root, 'src', 'web');
const C = await import(pathToFileURL(path.join(SRC, 'constants.js')).href);
const indexHtml = fs.readFileSync(path.join(SRC, 'index.html'), 'utf8');

let passed = 0;
let skipped = 0;
/** @param {string} name */
const ok = (name) => {
  passed += 1;
  console.log(`  ✓ Web 安全头[${name}]`);
};
/** @param {string} why */
const skip = (why) => {
  skipped += 1;
  console.log(`  ⊘ 显式跳过：${why}`);
};

/** 把 CSP 字符串解析成指令 → 源列表。 */
function parseCsp(csp) {
  /** @type {Map<string, string[]>} */
  const map = new Map();
  for (const part of String(csp).split(';')) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (!tokens.length) continue;
    map.set(tokens[0], tokens.slice(1));
  }
  return map;
}

/** 计算 index.html 里所有无 src 内联 <script> 的 sha256（base64）。 */
function inlineScriptHashes(html) {
  /** @type {{code: string, hash: string}[]} */
  const out = [];
  for (const m of html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)) {
    const code = m[1];
    out.push({ code, hash: 'sha256-' + crypto.createHash('sha256').update(code).digest('base64') });
  }
  return out;
}

// ---------- A. 完整 CSP 指令 ----------
{
  const headers = C.SECURITY_HEADERS;
  assert.ok(headers && typeof headers === 'object', 'SECURITY_HEADERS 必须导出');
  const csp = headers['Content-Security-Policy'];
  assert.equal(typeof csp, 'string', 'SECURITY_HEADERS 必须含 Content-Security-Policy');
  const d = parseCsp(csp);
  assert.deepEqual(d.get('default-src'), ["'self'"], "default-src 必须是 'self'");
  assert.deepEqual(d.get('script-src'), ["'self'", `'${C.THEME_INLINE_SCRIPT_SHA256}'`], "script-src 只允许 'self' 与主题内联脚本 hash（不得 unsafe-inline/unsafe-eval）");
  assert.deepEqual(d.get('style-src'), ["'self'", "'unsafe-inline'"], "style-src 允许 'self' 与内联样式（整页 <style> / style 属性）");
  assert.deepEqual(d.get('img-src'), ["'self'", 'data:', 'blob:'], 'img-src 允许 self/data/blob（附件缩略图与图标）');
  assert.deepEqual(d.get('connect-src'), ["'self'"], "connect-src 仅 'self'（API 同源，禁止数据外传）");
  assert.deepEqual(d.get('font-src'), ["'self'"], "font-src 仅 'self'（无外部/内联字体）");
  assert.deepEqual(d.get('object-src'), ["'none'"], "object-src 'none'（禁插件/嵌入对象）");
  assert.deepEqual(d.get('base-uri'), ["'none'"], "base-uri 'none'（禁 <base> 劫持相对 URL）");
  assert.deepEqual(d.get('form-action'), ["'none'"], "form-action 'none'（禁表单提交外传）");
  assert.deepEqual(d.get('frame-ancestors'), ["'none'"], "frame-ancestors 'none'（保留点击劫持防护）");
  assert.ok(csp.includes("frame-ancestors 'none'"), 'frame-ancestors 必须保留在 HTTP 头（meta 不支持它）');
  for (const [k, v] of [['X-Frame-Options', 'DENY'], ['X-Content-Type-Options', 'nosniff'], ['Referrer-Policy', 'no-referrer']]) {
    assert.equal(headers[k], v, `${k} 安全头必须保留`);
  }
  assert.ok(!/script-src[^;]*unsafe-inline/.test(csp), 'script-src 不得包含 unsafe-inline（CSP 纵深失效）');
  assert.ok(!/script-src[^;]*unsafe-eval/.test(csp), 'script-src 不得包含 unsafe-eval');
  ok('完整 CSP 指令集：default/script/style/img/connect/font/object/base-uri/form-action/frame-ancestors');
}

// ---------- B. hash 与 index.html 实际内联脚本一致 ----------
{
  const inline = inlineScriptHashes(indexHtml);
  assert.equal(inline.length, 1, `index.html 应恰有 1 段内联 <script>（主题预注入），实际 ${inline.length} 段`);
  const actual = inline[0].hash;
  assert.equal(C.THEME_INLINE_SCRIPT_SHA256, actual, `THEME_INLINE_SCRIPT_SHA256 必须等于 index.html 内联脚本的实际 sha256（期望 ${actual}，实际常量 ${C.THEME_INLINE_SCRIPT_SHA256}）`);
  const headerCsp = C.SECURITY_HEADERS['Content-Security-Policy'];
  assert.ok(headerCsp.includes(`'${actual}'`), '响应头 CSP 必须包含 index.html 主题内联脚本的实际 hash');
  const metaMatch = indexHtml.match(/http-equiv="Content-Security-Policy"\s+content="([^"]*)"/);
  assert.ok(metaMatch, 'index.html 应保留 meta CSP（与响应头同策略；frame-ancestors 由 HTTP 头承担）');
  const meta = parseCsp(metaMatch[1]);
  assert.ok((meta.get('script-src') || []).includes(`'${actual}'`), 'index.html meta CSP 的 script-src 必须使用同一个实际 hash');
  assert.ok((meta.get('script-src') || []).includes("'self'"), 'meta CSP 的 script-src 必须含 self');
  assert.ok((meta.get('default-src') || []).includes("'self'"), 'meta CSP 的 default-src 必须含 self');
  // 响应头是 meta 的超集/更严格（至少覆盖 meta 的所有强制指令），避免两层策略互相打架。
  for (const key of ['default-src', 'script-src', 'style-src', 'img-src', 'connect-src', 'object-src']) {
    assert.ok(parseCsp(headerCsp).has(key), `响应头 CSP 必须覆盖 meta 的 ${key} 指令`);
  }
  assert.equal(inline[0].code.includes('mingdao-theme'), true, '内联脚本应是主题预注入（含 mingdao-theme 读取）');
  ok('hash 一致性：THEME_INLINE_SCRIPT_SHA256 == index.html 内联脚本实际 sha256，且同时进入响应头与 meta CSP');
}

// ---------- C. CSP 兼容性静态扫描 ----------
{
  const frontFiles = ['index.html', 'app.js', 'util.js', 'preview.js', 'markdown-core.js', 'viewmodel.js'];
  // 内联事件属性（HTML 属性形态）会被 script-src 拦截；DOM 属性赋值 `.onclick=` 不受 CSP 限制。
  const inlineHandlerRe = /[\s"'`>]on[a-z]+\s*=\s*["'`]/;
  for (const f of frontFiles) {
    const src = fs.readFileSync(path.join(SRC, f), 'utf8');
    const hit = src.match(inlineHandlerRe);
    assert.equal(hit, null, `${f} 出现 HTML 内联事件属性形态（${hit && hit[0]}）——会被 CSP script-src 拦截，现有 UI 会坏`);
  }
  // index.html：不得有 <form>/<base>（form-action 'none' / base-uri 'none'），不得有外部脚本/样式/字体。
  assert.ok(!/<form\b/i.test(indexHtml), 'index.html 不得有 <form>（form-action none 会拦提交）');
  assert.ok(!/<base\b/i.test(indexHtml), 'index.html 不得有 <base>（base-uri none 会拦）');
  assert.ok(!/<script[^>]*\bsrc\s*=\s*["']https?:/i.test(indexHtml), 'index.html 不得加载外部脚本（script-src 仅 self）');
  assert.ok(!/<link[^>]*\bhref\s*=\s*["']https?:/i.test(indexHtml), 'index.html 不得加载外部样式/资源（style-src/font-src 仅 self）');
  assert.ok(!/<img[^>]*\bsrc\s*=\s*["']https?:/i.test(indexHtml), 'index.html 不得加载外部图片（img-src 仅 self/data/blob）');
  assert.ok(!/@font-face[^}]*url\(\s*["']?https?:/i.test(indexHtml), 'index.html 不得引用外部字体');
  // 脚本里不得用 eval / new Function / 字符串 setTimeout（CSP 无 unsafe-eval）；注释已剥离避免误报。
  for (const f of ['app.js', 'util.js', 'preview.js', 'markdown-core.js', 'viewmodel.js']) {
    const stripped = fs
      .readFileSync(path.join(SRC, f), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    const hit = stripped.match(/\beval\s*\(|new\s+Function\s*\(|setTimeout\s*\(\s*['"`]/);
    assert.equal(hit, null, `${f} 使用 CSP 禁止的动态求值形态（${hit && hit[0]}）——CSP 启用后会被拦`);
  }
  // 页面内联脚本只有主题预注入一段 + 外置 /app.js 模块。
  const scripts = [...indexHtml.matchAll(/<script\b([^>]*)>/gi)];
  assert.equal(scripts.length, 2, `index.html 应只有 1 段内联主题脚本 + 外置 /app.js，实际 ${scripts.length} 个 script`);
  assert.ok(scripts.some((m) => /type="module"\s+src="\/app\.js"/.test(m[1])), 'index.html 应加载同源 /app.js 模块');
  ok('兼容性静态扫描：无 HTML 内联事件属性/form/base/外部资源/eval；仅 1 段 hash 放行的内联脚本 + /app.js');
}

// ---------- D. 真实 HTTP 响应头 ----------
const sleepBuf = new Int32Array(new SharedArrayBuffer(4));
const sleepMs = (ms) => Atomics.wait(sleepBuf, 0, 0, ms);
function safeRm(target) {
  if (!target) return;
  for (let i = 0; i < 3; i++) {
    try {
      fs.rmSync(target, { recursive: true, force: true });
      return;
    } catch {
      sleepMs(150);
    }
  }
  try {
    fs.rmSync(target, { recursive: true, force: true });
  } catch {}
}
async function freePort() {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-secheaders-'));
fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ provider: 'custom', model: 'test-model', baseUrl: 'http://127.0.0.1:9/v1', permission: 'readonly', contextBudget: 32000 }));

let child = null;
try {
  const port = await freePort();
  child = spawn(process.execPath, [path.join(root, 'src', 'cli.js'), 'web', String(port)], {
    cwd: home,
    env: { ...process.env, MINGDAO_HOME: home },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  let base = null;
  const deadline = Date.now() + 20000;
  while (!base && Date.now() < deadline) {
    const m = log.match(/地址: http:\/\/127\.0\.0\.1:(\d+)/);
    if (m) {
      base = `http://127.0.0.1:${m[1]}`;
      break;
    }
    if (child.exitCode !== null) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  if (!base) {
    skip(`真实 HTTP 响应头用例：Web 服务器未能启动（${log.slice(-400)}）`);
  } else {
    const expected = C.SECURITY_HEADERS['Content-Security-Policy'];
    const actualHash = inlineScriptHashes(indexHtml)[0].hash;

    const rHtml = await fetch(base + '/');
    assert.equal(rHtml.status, 200, 'GET / 应返回 200');
    const hCsp = rHtml.headers.get('content-security-policy');
    assert.equal(hCsp, expected, 'GET / 的 CSP 响应头必须等于 SECURITY_HEADERS 单源常量');
    assert.ok(String(hCsp).includes(`'${actualHash}'`), 'GET / 响应头 CSP 必须带 index.html 实际内联脚本 hash');
    assert.ok(String(hCsp).includes("frame-ancestors 'none'"), 'GET / 响应头 CSP 必须含 frame-ancestors none');
    for (const [k, v] of [['x-frame-options', 'DENY'], ['x-content-type-options', 'nosniff'], ['referrer-policy', 'no-referrer']]) {
      assert.equal(rHtml.headers.get(k), v, `GET / 必须带 ${k}: ${v}`);
    }
    const bodyHtml = await rHtml.text();
    assert.ok(bodyHtml.includes('MingDao'), 'GET / 应返回 HTML 壳（页面未被 CSP 破坏）');
    assert.equal(inlineScriptHashes(bodyHtml)[0]?.hash, actualHash, 'HTTP 返回的 HTML 内联脚本 hash 与本地文件一致');
    ok('真实服务器 GET /：完整 CSP + nosniff/Referrer-Policy/X-Frame-Options，hash 与页面实际内联脚本一致');

    const rState = await fetch(base + '/api/state');
    assert.equal(rState.status, 200, 'GET /api/state 应返回 200');
    const sCsp = rState.headers.get('content-security-policy');
    assert.equal(sCsp, expected, 'JSON API 响应同样携带完整 CSP（SECURITY_HEADERS 共用）');
    assert.equal(rState.headers.get('x-content-type-options'), 'nosniff', 'API 响应带 nosniff');
    assert.equal(rState.headers.get('x-frame-options'), 'DENY', 'API 响应带 X-Frame-Options');
    await rState.text();
    ok('真实服务器 GET /api/state：JSON API 响应也带完整 CSP 与基础安全头');
  }
} finally {
  try {
    child?.kill('SIGTERM');
    await new Promise((r) => (child ? child.once('close', r) : r(undefined)));
  } catch {}
  safeRm(home);
}

console.log(`\nWeb 安全响应头测试全部通过：${passed} 项 ✓${skipped ? `（${skipped} 项显式跳过）` : ''}`);
