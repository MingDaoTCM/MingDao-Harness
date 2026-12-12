// 交付物只读预览端点 `GET /api/artifact` 的回归套件（UI v2 §13.3）。
//
// 运行：node test/artifact-api.js（离线；真实 HTTP 服务 + 真实临时工作目录）
//
// 端点契约见 `src/web/routes/domains/workspace.js`。本套件钉住：
//   ① 校验矩阵：缺少 path / 相对路径 / 不存在 / 目录 / 越界（含 `..` 穿越与符号链接逃逸）/
//      超过 8MB —— 全部 4xx，且**错误文案不回显服务器路径**（既不回显请求的绝对路径，
//      也不回显 cwd：错误响应本身就是信息泄露面）；
//   ② 文本类：返回 JSON `{ok,name,size,kind:'text',text,truncated}`；> 512KB 截断并标 truncated；
//      中文文件名原样返回；
//   ③ 图片类：不带 raw 返回 `{ok:true,kind:'binary',name,size}`；带 raw 返回**逐字节一致**的
//      二进制 + 正确 Content-Type + `X-Content-Type-Options: nosniff`；
//   ④ `.svg` 必须按文本返回（JSON）且 `raw=1` 时 Content-Type 是 `text/plain`，**绝不能**是
//      `image/svg+xml`（否则交付物里的脚本会在本源执行）；
//   ⑤ 其它类型：`{ok:true,kind:'other',name,size}`（前端提示用默认应用打开）；
//   ⑥ `meta=1` 轻量元数据：name/size/mtimeMs/kind，不含正文；
//   ⑦ `raw=1` 对文本同样回原始字节（浏览器「另存为」回落 `<a download>` 需要）+ 下载语义头。
//
// 隔离：MINGDAO_HOME 与**工作目录**都在 os.tmpdir() 下新建，结束时删除；不碰仓库与 ~/.mingdao。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createLinkSupport } from './_link-support.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-artifact-'));
const home = path.join(base, 'home');
const workspace = path.join(base, 'workspace');
fs.mkdirSync(home, { recursive: true, mode: 0o700 });
fs.mkdirSync(workspace, { recursive: true });
process.env.MINGDAO_HOME = home;

const load = (/** @type {string} */ rel) => import(pathToFileURL(path.join(srcDir, rel)).href);
const { saveConfig } = await load('config.js');
const { runWebServer } = await load('web/server.js');

saveConfig({ provider: 'deepseek', model: 'deepseek-v4-flash', permission: 'ask', sandbox: 'off', contextBudget: 128000 });

// 端点围栏是 `process.cwd()`（WebUI 的工作空间根）：必须在起服务前把工作目录切到临时工作区。
// 工作目录由此成为「允许预览的根」，与真实 `mingdao web` 在本项目根启动时一致。
process.chdir(workspace);

const srv = await runWebServer({ host: '127.0.0.1', port: 0, authToken: null });
if (!srv.listening) await new Promise((r) => srv.once('listening', r));
const baseUrl = `http://127.0.0.1:${srv.address().port}`;

let passed = 0;
/** @param {string} name */
function ok(name) {
  passed += 1;
  console.log(`  ✓ ${name}`);
}

/** GET 一个 URL。 @param {string} p @returns {Promise<{status:number, headers:any, body:any}>} */
async function getJson(p) {
  const res = await fetch(baseUrl + p);
  const raw = await res.text();
  /** @type {any} */
  let body = null;
  try {
    body = JSON.parse(raw);
  } catch {
    body = { __raw: raw };
  }
  return { status: res.status, headers: res.headers, body };
}

const links = createLinkSupport();

// 1x1 透明 PNG（真实字节，用来验 raw=1 的 Content-Type 与逐字节一致）
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
);

try {
  // 夹具
  fs.writeFileSync(path.join(workspace, 'note.md'), '# 你好\n\n这是交付物预览。\n');
  fs.writeFileSync(path.join(workspace, '交付物-测试.md'), '# 中文名\n');
  fs.writeFileSync(path.join(workspace, 'data.csv'), 'a,b\n1,2\n');
  fs.writeFileSync(path.join(workspace, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  fs.writeFileSync(path.join(workspace, 'pic.png'), PNG);
  fs.writeFileSync(path.join(workspace, 'report.pdf'), '%PDF-1.4 fake');
  fs.writeFileSync(path.join(workspace, 'big.txt'), 'a'.repeat(600 * 1024));
  fs.writeFileSync(path.join(workspace, 'toobig.bin'), Buffer.alloc(9 * 1024 * 1024, 7));
  fs.mkdirSync(path.join(workspace, 'subdir'), { recursive: true });

  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-artifact-out-'));
  const outsideFile = path.join(outsideDir, 'secret.txt');
  fs.writeFileSync(outsideFile, 'secret');

  /**
   * 断言错误响应不回显任何服务器路径（请求路径 / cwd）。
   *
   * ⚠ Windows 必须**还原 JSON 转义**再比（v0.12.0 CI 首跑 windows 腿抓到 batch103 ⑫ 逃逸）：
   * Windows 路径是 `C:\Users\…\Temp\mingdao-artifact-…`，`JSON.stringify` 会把每个反斜杠写成
   * `\\`，于是对 JSON 文本直接 `includes(workspace)` 恒为 false——错误文案明明回显了路径，
   * 断言却仍通过，变异就被判"存活"。这里同时查 JSON 原文与**还原反斜杠后**的文本。
   * `/Users/` 片段只在 POSIX 上有意义，Windows 上跳过（另有 workspace/base 两条通用判据）。
   */
  const noPathEcho = (/** @type {any} */ body) => {
    const s = JSON.stringify(body);
    const decoded = s.replace(/\\\\/g, '\\');
    for (const needle of [workspace, base]) {
      assert.ok(!s.includes(needle) && !decoded.includes(needle), `错误响应不得回显服务器路径：${s}`);
    }
    if (process.platform !== 'win32') assert.ok(!s.includes('/Users/'), `错误响应不得回显绝对路径片段：${s}`);
  };

  // =========================================================================
  // ① 校验矩阵
  // =========================================================================
  {
    const r = await getJson('/api/artifact');
    assert.equal(r.status, 400, `缺少 path 必须 400：${JSON.stringify(r.body)}`);
    assert.equal(r.body.ok, false);
    noPathEcho(r.body);

    const rel = await getJson('/api/artifact?path=' + encodeURIComponent('note.md'));
    assert.equal(rel.status, 400, '相对路径必须 400（不做"猜基准目录"的推断）');
    assert.match(String(rel.body.error), /绝对路径/);
    noPathEcho(rel.body);

    const missing = await getJson('/api/artifact?path=' + encodeURIComponent(path.join(workspace, 'nope.md')));
    assert.equal(missing.status, 404, '不存在的文件必须 404');
    noPathEcho(missing.body);

    const dir = await getJson('/api/artifact?path=' + encodeURIComponent(path.join(workspace, 'subdir')));
    assert.equal(dir.status, 400, '目录必须 400（不是普通文件）');
    assert.match(String(dir.body.error), /普通文件/);
    noPathEcho(dir.body);

    const big = await getJson('/api/artifact?path=' + encodeURIComponent(path.join(workspace, 'toobig.bin')));
    assert.equal(big.status, 400, '超过 8MB 必须 400');
    assert.match(String(big.body.error), /8MB/);
    noPathEcho(big.body);
    ok('① 校验：缺 path / 相对路径 / 不存在 / 目录 / >8MB 全 4xx，且错误不回显服务器路径');
  }

  // =========================================================================
  // ② 越界：绝对路径在外 / `..` 穿越 / 符号链接逃逸
  // =========================================================================
  {
    const out = await getJson('/api/artifact?path=' + encodeURIComponent(outsideFile));
    assert.equal(out.status, 400, '工作空间外的绝对路径必须 400');
    assert.match(String(out.body.error), /工作空间/);
    noPathEcho(out.body);

    // 注意：path.join 会把字面 `..` **词法折叠**（workspace/.. 直接被消掉），所以这里用字符串拼接
    // 造一个真正的 `..` 段，让服务端的 realpath 真的落到工作空间外。
    const viaDotDot = workspace + path.sep + '..' + path.sep + '..' + path.sep + path.basename(outsideDir) + path.sep + 'secret.txt';
    const dd = await getJson('/api/artifact?path=' + encodeURIComponent(viaDotDot));
    assert.equal(dd.status, 400, '`..` 穿越必须 400（realpath 后仍在围栏外）');
    noPathEcho(dd.body);

    if (links.supported()) {
      const link = path.join(workspace, 'escape.txt');
      assert.ok(links.makeLink(outsideFile, link, 'file'), '本机支持软链时应能建链');
      const lr = await getJson('/api/artifact?path=' + encodeURIComponent(link));
      assert.equal(lr.status, 400, '符号链接逃逸必须 400（围栏按 realpath 判定，不是字符串前缀）');
      noPathEcho(lr.body);
      ok('② 越界：绝对路径在外 / `..` 穿越 / 符号链接逃逸全部 400 且不回显路径');
    } else {
      ok('② 越界：绝对路径在外 / `..` 穿越全部 400（本机不支持软链，跳过链接用例）');
    }
  }

  // =========================================================================
  // ③ 文本类 JSON
  // =========================================================================
  {
    const r = await getJson('/api/artifact?path=' + encodeURIComponent(path.join(workspace, 'note.md')));
    assert.equal(r.status, 200, `文本预览应 200：${JSON.stringify(r.body)}`);
    assert.equal(r.body.ok, true);
    assert.equal(r.body.kind, 'text');
    assert.equal(r.body.name, 'note.md');
    assert.equal(r.body.size, fs.statSync(path.join(workspace, 'note.md')).size);
    assert.equal(r.body.truncated, false);
    assert.match(r.body.text, /# 你好/, 'text 必须是原文件内容（Markdown 源文本）');
    assert.ok(Number(r.body.mtimeMs) > 0, '必须带 mtimeMs（列表行时间）');

    const csv = await getJson('/api/artifact?path=' + encodeURIComponent(path.join(workspace, 'data.csv')));
    assert.equal(csv.body.kind, 'text', '.csv 属于文本类（由前端解析成表格）');
    ok('③ 文本类：md/csv 返回 {ok,kind:text,name,size,text,truncated,mtimeMs}');
  }
  {
    // 中文文件名 + URL 编码
    const p = '/api/artifact?path=' + encodeURIComponent(path.join(workspace, '交付物-测试.md'));
    const r = await getJson(p);
    assert.equal(r.status, 200, `中文文件名应可预览：${JSON.stringify(r.body)}`);
    assert.equal(r.body.name, '交付物-测试.md', 'name 必须原样返回中文文件名');
    assert.match(r.body.text, /中文名/);
    ok('④ 中文文件名：URL 编码后可用，name 原样回中文');
  }
  {
    // 512KB 截断（字节口径）
    const r = await getJson('/api/artifact?path=' + encodeURIComponent(path.join(workspace, 'big.txt')));
    assert.equal(r.status, 200);
    assert.equal(r.body.kind, 'text');
    assert.equal(r.body.truncated, true, '超过 512KB 必须标 truncated:true');
    assert.equal(Buffer.byteLength(r.body.text, 'utf8'), 512 * 1024, 'text 必须是前 512KB（字节口径）');
    assert.equal(r.body.size, 600 * 1024, 'size 是文件真实大小（不是截断后的长度）');
    ok('⑤ 512KB 截断：truncated:true、text 字节数恰为上限、size 仍为真实大小');
  }

  // =========================================================================
  // ④ 图片：JSON 元数据 + raw=1 二进制
  // =========================================================================
  {
    const p = '/api/artifact?path=' + encodeURIComponent(path.join(workspace, 'pic.png'));
    const meta = await getJson(p);
    assert.equal(meta.status, 200);
    assert.deepEqual(
      { ok: meta.body.ok, kind: meta.body.kind, name: meta.body.name, size: meta.body.size },
      { ok: true, kind: 'binary', name: 'pic.png', size: PNG.length },
      '不带 raw 的图片必须是 {ok:true,kind:"binary",name,size}'
    );
    assert.equal(meta.body.text, undefined, '图片 JSON 不夹带正文');

    const res = await fetch(baseUrl + p + '&raw=1');
    assert.equal(res.status, 200, 'raw=1 应 200');
    assert.equal(res.headers.get('content-type'), 'image/png', 'Content-Type 必须是真实图片类型');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff', '必须带 nosniff');
    const bytes = Buffer.from(await res.arrayBuffer());
    assert.deepEqual(bytes, PNG, 'raw=1 必须逐字节返回原图（不是 base64、不是 JSON）');
    ok('⑥ 图片：JSON 元数据（kind:binary）+ raw=1 逐字节一致 + image/png + nosniff');
  }

  // =========================================================================
  // ⑤ `.svg` 必须按文本
  // =========================================================================
  {
    const p = '/api/artifact?path=' + encodeURIComponent(path.join(workspace, 'logo.svg'));
    const meta = await getJson(p);
    assert.equal(meta.body.kind, 'text', '.svg 必须判定为 text（不能当图片预览）');
    assert.match(meta.body.text, /<script>/, 'svg 内容按原文（转义交给前端渲染层）');

    const res = await fetch(baseUrl + p + '&raw=1');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'text/plain; charset=utf-8', '.svg 的 raw 响应只能是 text/plain');
    assert.notEqual(res.headers.get('content-type'), 'image/svg+xml', '绝不能把 .svg 当 image/svg+xml 返回');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    ok('⑦ .svg：按文本返回；raw=1 是 text/plain（绝不是 image/svg+xml）+ nosniff');
  }

  // =========================================================================
  // ⑥ 其它类型
  // =========================================================================
  {
    const r = await getJson('/api/artifact?path=' + encodeURIComponent(path.join(workspace, 'report.pdf')));
    assert.equal(r.status, 200);
    assert.equal(r.body.kind, 'other');
    assert.equal(r.body.name, 'report.pdf');
    assert.equal(r.body.text, undefined, '其它类型不返回正文（前端提示用默认应用打开）');
    ok('⑧ 其它类型：{ok:true,kind:"other",name,size}，不返回正文');
  }

  // =========================================================================
  // ⑦ meta=1 轻量元数据
  // =========================================================================
  {
    const r = await getJson('/api/artifact?meta=1&path=' + encodeURIComponent(path.join(workspace, 'note.md')));
    assert.equal(r.status, 200);
    assert.equal(r.body.name, 'note.md');
    assert.equal(r.body.kind, 'text');
    assert.equal(r.body.text, undefined, 'meta=1 不得读正文');
    assert.equal(r.body.truncated, undefined);
    assert.equal(r.body.size, fs.statSync(path.join(workspace, 'note.md')).size);
    assert.ok(Math.abs(Number(r.body.mtimeMs) - fs.statSync(path.join(workspace, 'note.md')).mtimeMs) < 5);
    const img = await getJson('/api/artifact?meta=1&path=' + encodeURIComponent(path.join(workspace, 'pic.png')));
    assert.equal(img.body.kind, 'image', 'meta 里图片保留 image（列表图标用），不当 binary');
    ok('⑨ meta=1：只回 name/size/mtimeMs/kind（不读正文；图片 kind 仍是 image）');
  }

  // =========================================================================
  // ⑧ raw=1 文本：原始字节（浏览器「另存为」回落需要）
  // =========================================================================
  {
    const p = '/api/artifact?path=' + encodeURIComponent(path.join(workspace, '交付物-测试.md')) + '&raw=1';
    const res = await fetch(baseUrl + p);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'text/plain; charset=utf-8');
    assert.match(String(res.headers.get('content-disposition')), /attachment;/, '文本 raw 必须按下载语义回（另存为回落用）');
    assert.equal(await res.text(), fs.readFileSync(path.join(workspace, '交付物-测试.md'), 'utf8'), '文本 raw 必须逐字一致');
    ok('⑩ raw=1 文本：原始 UTF-8 字节 + text/plain + attachment（另存为回落）');
  }

  // =========================================================================
  // ⑨ 子目录内的文件同样可预览（只要仍在工作空间内）
  // =========================================================================
  {
    fs.writeFileSync(path.join(workspace, 'subdir', 'inner.js'), 'const a = 1;\n');
    const r = await getJson('/api/artifact?path=' + encodeURIComponent(path.join(workspace, 'subdir', 'inner.js')));
    assert.equal(r.status, 200, '工作空间子目录里的文件必须可预览');
    assert.equal(r.body.name, 'inner.js');
    assert.equal(r.body.kind, 'text');
    ok('⑪ 子目录：工作空间内任意深度的普通文件都可预览');
  }
} finally {
  try {
    srv.close();
  } catch {}
  process.chdir(root);
  try {
    fs.rmSync(base, { recursive: true, force: true });
  } catch {}
}

console.log(`\n✅ test/artifact-api.js：${passed} 项通过`);
