// 分层守卫（v0.16.0 A-2 分层倒置）：内核模块不得静态 import Web 层。
//
// 背景（审计 A-2）：`src/agent.js` ← `web/viewmodel.js`、`src/tools/fs-tools.js` ← `web/constants.js`、
// `src/session-index.js` ← `web/app-projection.js`。内核依赖 UI 层：一旦 viewmodel 引入 DOM 依赖，
// Node 直测环境会被拖垮；也违反 ARCHITECTURE「内核不感知终端/浏览器」的承诺。
//
// 本守卫做四件事：
//   ① 遍历 `src/**/*.js`（**排除 `src/web/**` 自身**），只认**静态** import / export-from
//      （`import('…')` 动态 import 与注释里的示例不计——扫描前先剥注释，import( 形态天然不匹配）；
//   ② 任何非 web 模块静态 import 到解析后位于 `src/web/` 的目标 → 红；
//      **例外仅限「启动 Web 服务的入口」**：cli.js / commands/repl.js / commands/skill.js 对
//      `web/server.js` 的 import（它们就是 `mingdao web` 的启动点，属入口层而非内核；
//      已逐条列在 ALLOWED_WEB_EDGES，新增任何一条都会红）；
//   ③ A-2 迁移后三个原违规定位点必须指向新内核模块（agent-policy.js / constants.js / content-projection.js），
//      且 web 侧原路径仍能拿到同一个函数对象（re-export 接口连续）；
//   ④ 浏览器兼容：content-projection.js 必须零依赖且被 routes/api.js 同源伺服（否则前端模块链 404）。
//
// 运行：node test/layering-guard.js

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const webDir = path.join(srcDir, 'web');

let passed = 0;
function ok(/** @type {string} */ name) {
  passed += 1;
  console.log(`  ✓ ${name}`);
}

/** 递归列出目录下所有 .js 文件（绝对路径）。 */
function walk(/** @type {string} */ dir) {
  /** @type {string[]} */
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(full));
    else if (e.isFile() && e.name.endsWith('.js')) out.push(full);
  }
  return out;
}

/**
 * 剥掉 `//` 与 `/* *\/` 注释（字符串/模板字符串内容保留，避免把 URL 里的 `//` 当注释）。
 * 只需覆盖本仓代码形态：JS 字符串、模板字符串（不解析 `${}` 内部，内嵌 import 不存在）、正则字面量
 * 里的 `//` 极罕见（本仓正则不含 `//`）。误判方向：宁可多保留文本（最多让注释里的假 import 误报），
 * 绝不把真 import 吞掉。
 * @param {string} src
 */
function stripComments(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  /** @type {'code'|'line'|'block'|'single'|'double'|'template'} */
  let state = 'code';
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (state === 'code') {
      if (c === '/' && d === '/') {
        out += '  ';
        i += 2;
        state = 'line';
        continue;
      }
      if (c === '/' && d === '*') {
        out += '  ';
        i += 2;
        state = 'block';
        continue;
      }
      if (c === "'") state = 'single';
      else if (c === '"') state = 'double';
      else if (c === '`') state = 'template';
      out += c;
      i += 1;
      continue;
    }
    if (state === 'line') {
      if (c === '\n') {
        out += '\n';
        state = 'code';
      } else out += ' ';
      i += 1;
      continue;
    }
    if (state === 'block') {
      if (c === '*' && d === '/') {
        out += '  ';
        i += 2;
        state = 'code';
      } else {
        out += c === '\n' ? '\n' : ' ';
        i += 1;
      }
      continue;
    }
    // 字符串 / 模板：原样保留，处理转义
    if (c === '\\') {
      out += c + (d ?? '');
      i += 2;
      continue;
    }
    if ((state === 'single' && c === "'") || (state === 'double' && c === '"') || (state === 'template' && c === '`')) {
      state = 'code';
    }
    out += c;
    i += 1;
  }
  return out;
}

/**
 * 提取静态 import / export-from 的模块说明符。动态 `import(` 不匹配（import 后必须跟空白/引号，
 * 而不是 `(`）；`import.meta` 同理不匹配。
 * @param {string} src 已剥注释的源码
 * @returns {{ spec: string, raw: string }[]}
 */
function staticImports(src) {
  const out = [];
  const re = /(?:^|[;\n])\s*(?:import|export)\s+(?:[^'"`;]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  let m;
  while ((m = re.exec(src))) out.push({ spec: m[1], raw: m[0].trim().replace(/\s+/g, ' ') });
  return out;
}

// 合法入口例外：只有「启动 Web 服务」的入口层可以 import web/server.js（不是内核）。
const ALLOWED_WEB_EDGES = new Map([
  ['src/cli.js', new Set(['./web/server.js'])],
  ['src/commands/repl.js', new Set(['../web/server.js'])],
  ['src/commands/skill.js', new Set(['../web/server.js'])],
]);

/** 解析后落在 src/web/ 内的 import 才算「import web 层」。 */
function resolveSpec(/** @type {string} */ file, /** @type {string} */ spec) {
  if (!spec.startsWith('.')) return null;
  return path.resolve(path.dirname(file), spec);
}
function isWebTarget(/** @type {string|null} */ abs) {
  return Boolean(abs && (abs === webDir || abs.startsWith(webDir + path.sep)));
}

// ---------- ① 全 src 扫描：内核模块不得静态 import web ----------
{
  const files = walk(srcDir).filter((f) => !isWebTarget(f));
  assert.ok(files.length > 40, `扫描面异常：只找到 ${files.length} 个非 web 源文件`);
  /** @type {string[]} */
  const violations = [];
  /** @type {string[]} */
  const foundAllowed = [];
  for (const file of files) {
    const rel = path.relative(root, file).split(path.sep).join('/');
    const src = stripComments(fs.readFileSync(file, 'utf8'));
    for (const { spec } of staticImports(src)) {
      const abs = resolveSpec(file, spec);
      if (!isWebTarget(abs)) continue;
      if (ALLOWED_WEB_EDGES.get(rel)?.has(spec)) {
        foundAllowed.push(`${rel} -> ${spec}`);
        continue;
      }
      violations.push(`${rel} -> ${spec}`);
    }
  }
  assert.deepEqual(
    violations,
    [],
    '内核模块不得静态 import web 层（A-2 分层倒置）：\n    ' + violations.join('\n    ') + '\n  合法入口例外见 ALLOWED_WEB_EDGES（仅启动 Web 服务的入口可 import web/server.js）'
  );
  assert.ok(foundAllowed.length >= 1, '入口层对 web/server.js 的合法 import 应被逐条识别（防扫描器失效导致静默放行）');
  ok(`① 非 web 模块静态 import web：0 违规（扫描 ${files.length} 个源文件；入口例外 ${foundAllowed.length} 条已逐条核对）`);
}

// ---------- ② A-2 三个迁移点：指向新内核模块，不再 import web ----------
{
  const read = (/** @type {string} */ rel) => fs.readFileSync(path.join(srcDir, rel), 'utf8');
  const agentSrc = read('agent.js');
  const fsSrc = read('tools/fs-tools.js');
  const idxSrc = read('session-index.js');
  assert.ok(/import \{ shouldContinueAfterModel \} from '\.\/agent-policy\.js'/.test(agentSrc), 'agent.js 必须从内核 agent-policy.js import shouldContinueAfterModel');
  assert.ok(/import \{ MAX_FILE_READ_BYTES \} from '\.\.\/constants\.js'/.test(fsSrc), 'fs-tools.js 必须从内核 constants.js import MAX_FILE_READ_BYTES');
  assert.ok(/import \{ appContentToText \} from '\.\/content-projection\.js'/.test(idxSrc), 'session-index.js 必须从内核 content-projection.js import appContentToText');
  for (const [rel, src] of /** @type {[string, string][]} */ ([['agent.js', agentSrc], ['tools/fs-tools.js', fsSrc], ['session-index.js', idxSrc]])) {
    const specs = staticImports(stripComments(src)).map((x) => x.spec);
    assert.equal(specs.some((s) => isWebTarget(resolveSpec(path.join(srcDir, rel), s))), false, `${rel} 不得再静态 import web 层`);
  }
  ok('② A-2 三个迁移点：agent.js / fs-tools.js / session-index.js 均从新内核模块 import，无 web 静态 import');
}

// ---------- ③ 接口连续：web 原路径 re-export 同一个函数对象 ----------
{
  const load = (/** @type {string} */ rel) => import(pathToFileURL(path.join(srcDir, rel)).href);
  const policy = await load('agent-policy.js');
  const viewmodel = await load('web/viewmodel.js');
  assert.equal(typeof policy.shouldContinueAfterModel, 'function', 'agent-policy.js 必须导出 shouldContinueAfterModel');
  assert.equal(viewmodel.shouldContinueAfterModel, policy.shouldContinueAfterModel, 'web/viewmodel.js 必须 re-export 同一个函数对象（不能复制第二份实现）');
  assert.equal(policy.shouldContinueAfterModel({ steer: [{ text: 'a' }] }), true, '有插话 → 继续');
  assert.equal(policy.shouldContinueAfterModel({ steer: [{ text: 'a' }], aborted: true }), false, '中止优先：有插话也不继续');
  assert.equal(policy.shouldContinueAfterModel({ steer: [{ text: 'a' }], stalled: true }), false, '无进展看门狗优先');
  assert.equal(policy.shouldContinueAfterModel({ steer: [] }), false, '无插话 → 正常收尾');

  const proj = await load('content-projection.js');
  const webProj = await load('web/app-projection.js');
  assert.equal(typeof proj.appContentToText, 'function', 'content-projection.js 必须导出 appContentToText');
  assert.equal(typeof proj.projectAppContent, 'function', 'content-projection.js 必须导出 projectAppContent（appContentToText 的依赖）');
  assert.equal(webProj.appContentToText, proj.appContentToText, 'web/app-projection.js 必须 re-export 同一个 appContentToText');
  assert.equal(webProj.projectAppContent, proj.projectAppContent, 'web/app-projection.js 必须 re-export 同一个 projectAppContent');
  const sample = [{ type: 'text', text: '正文' }, { type: 'thinking', thinking: '想' }];
  assert.equal(proj.appContentToText(sample), '正文\n想', '数组 content 投影为纯文本');
  assert.equal(proj.appContentToText('纯文本直通'), '纯文本直通', '字符串直通');

  const constants = await load('constants.js');
  const webConstants = await load('web/constants.js');
  assert.equal(constants.MAX_FILE_READ_BYTES, 5 * 1024 * 1024, 'src/constants.js 必须定义 MAX_FILE_READ_BYTES=5MB（唯一来源）');
  assert.equal('MAX_FILE_READ_BYTES' in webConstants, false, 'web/constants.js 不再重复定义 MAX_FILE_READ_BYTES（单一来源在 src/constants.js）');
  // 浏览器要用的常量仍能从 web/constants.js 直接取（零依赖，可被同源伺服）
  for (const k of ['MAX_CONCURRENT', 'MAX_ATTACHMENTS', 'MAX_IMAGE_BYTES', 'MAX_IMAGE_DATAURL', 'MAX_TEXT_BYTES', 'THEME_INLINE_SCRIPT_SHA256', 'SECURITY_HEADERS']) {
    assert.ok(k in webConstants, `web/constants.js 必须保留浏览器可达常量 ${k}`);
  }
  ok('③ 接口连续：web 原路径 re-export 同一函数对象；MAX_FILE_READ_BYTES 单源在 src/constants.js，浏览器常量仍在 web/constants.js');
}

// ---------- ④ 浏览器兼容：新内核模块零依赖 + 同源伺服 ----------
{
  for (const rel of ['agent-policy.js', 'constants.js', 'content-projection.js']) {
    const src = fs.readFileSync(path.join(srcDir, rel), 'utf8');
    const specs = staticImports(stripComments(src)).map((x) => x.spec);
    assert.deepEqual(specs, [], `${rel} 必须零依赖（可安全被浏览器 import）`);
  }
  const apiSrc = fs.readFileSync(path.join(srcDir, 'web', 'routes', 'api.js'), 'utf8');
  assert.ok(apiSrc.includes("p === '/content-projection.js'"), 'routes/api.js 的 isStaticAsset 必须放行 /content-projection.js（否则带 token 时浏览器 import 401）');
  assert.ok(apiSrc.includes("'content-projection.js'"), 'routes/api.js 的 WEB_JS_FILES 必须同源伺服 content-projection.js');
  assert.ok(apiSrc.includes("const WEB_ROOT_JS = new Set(['content-projection.js', 'agent-policy.js']);"), 'routes/api.js 的 WEB_ROOT_JS 必须包含 content-projection.js 与 agent-policy.js（从 src/ 读取，不是 src/web/）');
  assert.ok(apiSrc.includes("WEB_ROOT_JS.has(p.slice(1))"), 'routes/api.js 必须从 src/（而非 src/web/）读取 content-projection.js');
  // v0.16.0：viewmodel.js re-export `../agent-policy.js` —— 浏览器把它解析成同源 `/agent-policy.js`；
  // 漏白名单/漏伺服会让 viewmodel 模块链 401 → app.js 整体不初始化（视觉门禁「设置面板打不开」已实测踩到）。
  assert.ok(apiSrc.includes("p === '/agent-policy.js'"), 'routes/api.js 的 isStaticAsset 必须放行 /agent-policy.js（否则带 token 时浏览器 import 401）');
  assert.ok(apiSrc.includes("'agent-policy.js'"), 'routes/api.js 的 WEB_JS_FILES 必须同源伺服 agent-policy.js');
  const vmSrc = fs.readFileSync(path.join(srcDir, 'web', 'viewmodel.js'), 'utf8');
  assert.ok(/export \{ shouldContinueAfterModel \} from '\.\.\/agent-policy\.js'/.test(vmSrc), 'web/viewmodel.js 必须以相对路径 re-export shouldContinueAfterModel（浏览器解析到 /agent-policy.js）');
  const webProjSrc = fs.readFileSync(path.join(srcDir, 'web', 'app-projection.js'), 'utf8');
  assert.ok(/export \{ appContentToText, projectAppContent \} from '\.\.\/content-projection\.js'/.test(webProjSrc), 'web/app-projection.js 必须以相对路径 re-export（浏览器解析到 /content-projection.js）');
  assert.ok(!/from '\.\/util\.js'/.test(webProjSrc), 'web/app-projection.js 不得 import util.js（既有不变量）');
  ok('④ 浏览器兼容：三个新内核模块零依赖；content-projection.js 由 routes/api.js 从 src/ 同源伺服，app-projection.js 的 re-export 可在浏览器解析');
}

console.log(`✅ test/layering-guard.js：${passed} 项通过（内核不得静态 import web / A-2 迁移点 / re-export 接口连续 / 浏览器兼容）`);
process.exit(0);
