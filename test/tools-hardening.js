// 工具层结局/真源硬化回归（v0.11.0 patch 审计 Agent/工具域 P2）。
//
// 覆盖两条「工具自己报的结局与真实结局分裂」的缺陷：
//   ① src/tools/bash.js：超时强杀（SIGKILL 后 close 才到 / 管道未释放兜底）仍返回 ok:true——
//      与 config.tools 子进程、schema 声明的 `ok: timedOut ? false : true` 相反，
//      模型会把被强杀的命令当成执行成功（PoC：sleep 5 + timeout:1 → ok=true）；
//   ② src/tools/fs-tools.js：glob 的扫描上限（MAX_SCAN_FILES=20000 条 dirent）是**静默截断**——
//      只扫了 20000 条就报 "(无匹配)"，模型把"没扫完"当成"不存在"
//      （PoC：目录里其实有 zzz/hit.md，glob '*.md' 却报无匹配）。
//
// 运行：node test/tools-hardening.js（不依赖网络；超时用 node 自身，不依赖 sleep/Unix 工具）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const load = (/** @type {string} */ rel) => import(pathToFileURL(path.join(srcDir, rel)).href);

let passed = 0;
function ok(/** @type {string} */ name) {
  passed += 1;
  console.log(`  ✓ ${name}`);
}

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-tools-hardening-'));
process.env.MINGDAO_HOME = workDir;

// ---------------------------------------------------------------------------
// ① bash 结局语义：超时 / 非零退出 / 命令不存在都 → ok:false（与 tools/index.js:396 同口径）
//    （v0.11.1 审计 C-2 + H-7；旧实现只看超时，`exitCode:1` 仍 ok:true）
// ---------------------------------------------------------------------------
{
  const { runBash } = await load('tools/bash.js');
  // 用 node 自身执行：Windows 的 cmd.exe 没有 sleep/echo 语义差异，`process.execPath`
  // 是唯一跨平台可执行体。路径一律 `JSON.stringify`——含空格的安装路径
  // （`C:\Program Files\nodejs\node.exe`）必须整体带引号，否则 cmd.exe 按空格拆词
  // （审计 H-8：smoke 的 readAllCmd 就是这样在 Windows 上红的）。
  const NODE = JSON.stringify(process.execPath);

  // ① 超时强杀（close 出口）：ok:false 且 timedOut:true
  const sleepCmd = `${NODE} -e "setTimeout(() => console.log('SHOULD_NOT_APPEAR'), 4000)"`;
  const timed = await runBash({ command: sleepCmd, timeout: 1 }, { cwd: workDir, cfg: {} });
  assert.equal(timed.timedOut, true, '超时结果必须带 timedOut:true');
  assert.equal(timed.ok, false, `超时强杀必须 ok:false（实际 ok=${timed.ok}）——否则模型把被强杀的命令当成功`);
  assert.ok(!String(timed.stdout || '').includes('SHOULD_NOT_APPEAR'), '超时后不得出现命令的后续输出');

  // ② 超时强杀走 **forceTimer 兜底**（另一个出口）：命令自身很快退出，但它 spawn 的
  // 孙进程 `detached:true` 另立进程组并继承 stdout——杀掉直接子进程组后管道仍被持有，
  // close 永远不来，收尾只能由 `timeout+3s` 的 forceTimer 完成。
  // 这里钉住 `ok:false`：退出码未知（进程是被我们杀的）绝不能报成功。
  // （变异守卫 batch100 ② 就是把这条出口改回 ok:true；没有本断言它只会在真机上偶发。）
  const holderFile = path.join(workDir, 'hold-pipe.js');
  fs.writeFileSync(
    holderFile,
    "const { spawn } = require('node:child_process');\n" +
      "spawn(process.execPath, ['-e', 'setTimeout(() => {}, 8000)'], { stdio: 'inherit', detached: true }).unref();\n" +
      'setTimeout(() => process.exit(0), 50);\n'
  );
  const held = await runBash({ command: `${NODE} ${JSON.stringify(holderFile)}`, timeout: 1 }, { cwd: workDir, cfg: {} });
  assert.equal(held.ok, false, `管道被孙进程持有、由 forceTimer 兜底收尾时必须 ok:false（实际 ok=${held.ok}）`);
  assert.equal(held.timedOut, true, 'forceTimer 兜底收尾仍应带 timedOut:true（timer 到点后管道未释放）');
  assert.match(String(held.note || ''), /命令超时，已强杀进程组/, `forceTimer 兜底必须保留超时 note，实际：${held.note}`);

  // ③ 非零退出码 → ok:false（H-7 的核心：旧实现 exitCode:1 仍 ok:true）
  const nonzero = await runBash({ command: `${NODE} -e "process.exit(1)"`, timeout: 20 }, { cwd: workDir, cfg: {} });
  assert.equal(nonzero.exitCode, 1, `非零退出用例的 exitCode 必须是 1，实际 ${nonzero.exitCode}`);
  assert.equal(nonzero.ok, false, `非零退出码必须 ok:false（实际 ok=${nonzero.ok}）——旧实现只看超时，模型会把失败命令当成功`);

  // ④ 不存在的命令 → ok:false（POSIX 127 / Windows 9009；只钉"失败且非 0"，不钉具体值）
  const missing = await runBash({ command: 'definitely-not-a-command-mingdao-xyz-0', timeout: 20 }, { cwd: workDir, cfg: {} });
  assert.equal(missing.ok, false, `命令不存在必须 ok:false（实际 ok=${missing.ok}）`);
  assert.notEqual(missing.exitCode, 0, '命令不存在时 exitCode 不得为 0');

  // ⑤ 含双引号的命令必须成功且输出不被转义污染（审计 C-2 的直接回归）
  // Windows 旧实现把 `"` 交给 Node 参数数组转义成 `\"`，cmd.exe 不认 → 输出变 `\"hello world\"`。
  const quoted = await runBash({ command: 'echo "hello world"', timeout: 20 }, { cwd: workDir, cfg: {} });
  assert.equal(quoted.ok, true, `含双引号命令必须成功（Windows C-2 回归），实际 ok=${quoted.ok} stderr=${String(quoted.stderr || '')}`);
  assert.ok(
    String(quoted.stdout || '').includes('hello world'),
    `含双引号命令的输出必须完整（期望含 hello world），实际 ${JSON.stringify(quoted.stdout)}`
  );
  assert.ok(!String(quoted.stdout || '').includes('\\"'), `输出不得出现被转义的 \\"（C-2 的污染形态），实际 ${JSON.stringify(quoted.stdout)}`);

  // ⑥ 含空格路径的 exe/脚本必须能执行（跨平台：临时目录名里带空格）
  const spacedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao bash space '));
  const spacedFile = path.join(spacedDir, 'spaced-probe.js');
  fs.writeFileSync(spacedFile, "process.stdout.write('SPACED_PATH_OK');\n");
  try {
    const spaced = await runBash({ command: `${NODE} ${JSON.stringify(spacedFile)}`, timeout: 20 }, { cwd: workDir, cfg: {} });
    assert.equal(spaced.ok, true, `含空格路径必须能执行（Windows C-2 回归），实际 ok=${spaced.ok} stderr=${String(spaced.stderr || '')}`);
    assert.ok(String(spaced.stdout || '').includes('SPACED_PATH_OK'), `含空格路径脚本的输出必须返回，实际 ${JSON.stringify(spaced.stdout)}`);
  } finally {
    fs.rmSync(spacedDir, { recursive: true, force: true });
  }

  // ⑦ 正常命令不受影响（反向对照：不能为了修结局语义把成功命令也判失败）
  const normal = await runBash({ command: 'echo bash-tool-ok', timeout: 20 }, { cwd: workDir, cfg: {} });
  assert.equal(normal.ok, true, '正常命令必须仍然 ok:true');
  assert.equal(normal.timedOut, false, '正常命令不得被误标超时');
  assert.ok(String(normal.stdout || '').includes('bash-tool-ok'), '正常命令的输出必须完整返回');
  ok('bash① 超时（含 forceTimer 兜底）/非零退出/命令不存在 → ok:false；含双引号与含空格路径命令成功；正常命令不受影响');
}

// ---------------------------------------------------------------------------
// ② bash Windows 分支：**结构守卫**（本机 macOS/Linux 无法实跑 win32，只能钉启动形态）
//
// 为什么必须单独钉：C-2 的修复只在 `process.platform === 'win32'` 分支生效，而全部开发机
// 与三条 CI 腿里的 Linux/macOS 永远走不到它——没有结构断言时，任何人把 Windows 分支改回
// 「参数数组 + cmd.exe」都只会在 Windows 腿上红（甚至不红：Windows 腿本来就没人看）。
// 断言的是**形态**而不是字符串美容：win32 必须 `spawn(command, { shell: true })` 单字符串，
// 不得再出现 `windowsVerbatimArguments`（方案 B 已被放弃，见 bash.js 注释）。
// ---------------------------------------------------------------------------
{
  const src = fs.readFileSync(path.join(srcDir, 'tools', 'bash.js'), 'utf8');
  assert.match(
    src,
    /\? spawn\(command, \{ \.\.\.childBaseOpts, \.\.\.spawnOpts\(\{ piped: true \}\), shell: true \}\)/,
    'Windows 分支必须用 `spawn(command, { ...childBaseOpts, ...spawnOpts({...}), shell: true })`（整条命令串 + shell，传参数数组会被 Node 转义 `"` → `\\"`）'
  );
  assert.match(
    src,
    /: spawn\(spawnCmd, spawnArgs, \{ \.\.\.childBaseOpts, \.\.\.spawnOpts\(\{ piped: true \}\) \}\)/,
    'POSIX 分支必须仍是 `spawn(spawnCmd, spawnArgs, {...})`（/bin/bash -lc / bwrap 参数数组）'
  );
  // 只禁止**真选项**（`windowsVerbatimArguments:`），注释里讨论方案 B 不算——
  // 去掉行注释后再判，避免"注释里提一句方案 B"就把守卫判红（也避免反向：注释掉了选项还通过）。
  const codeOnly = src.replace(/^\s*\/\/.*$/gm, '');
  assert.ok(
    !/windowsVerbatimArguments\s*:/.test(codeOnly),
    '不得使用 windowsVerbatimArguments 选项（方案 B：把 cmd 引号规则的责任推回调用方，已弃用）'
  );
  ok('bash② 结构守卫：win32 走 shell:true 单字符串（方案 A），POSIX 仍走参数数组');
}


// ---------------------------------------------------------------------------
// ③ glob 扫描截断 → 输出必须带「已扫描 N 条，结果可能不全」
// ---------------------------------------------------------------------------
{
  const { glob } = await load('tools/fs-tools.js');
  const many = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-glob-many-'));
  fs.mkdirSync(path.join(many, 'zzz'));
  fs.writeFileSync(path.join(many, 'zzz', 'hit.md'), 'TARGET');
  // 20 条超过单目录/遍历顺序不可控，必须铺满扫描上限（MAX_SCAN_FILES=20000）之外。
  for (let i = 0; i < 20050; i++) fs.writeFileSync(path.join(many, `f${i}.txt`), '');
  const r = glob({ pattern: '*.md', path: many }, { cwd: many, cfg: {} });
  assert.equal(r.ok, true, '扫描被截断不是工具失败（仍有可用结果）');
  assert.equal(r.scanTruncated, true, '必须回传扫描截断标志（而不是只截断不吭声）');
  assert.match(String(r.output), /已扫描 \d+ 条，结果可能不全/, '输出必须追加"已扫描 N 条，结果可能不全"');
  assert.match(String(r.output), /截断/, '输出必须出现"截断"字样，模型/用户才能看见');
  assert.ok(!/^\(无匹配\)$/m.test(String(r.output)), '没扫完时不得断言"(无匹配)"（把没扫到当成不存在）');

  // 负面对照：小目录里真无匹配时仍是 (无匹配)，且不得出现截断提示
  const small = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-glob-small-'));
  fs.writeFileSync(path.join(small, 'a.txt'), 'a');
  const r2 = glob({ pattern: '*.md', path: small }, { cwd: small, cfg: {} });
  assert.equal(r2.ok, true, '小目录 glob 必须成功');
  assert.equal(r2.scanTruncated, false, '小目录不得被标扫描截断');
  assert.equal(r2.output, '(无匹配)', `真无匹配时仍应是 (无匹配)，实际 ${JSON.stringify(r2.output)}`);

  // 正常匹配：命中文件 + 不触发截断
  fs.writeFileSync(path.join(small, 'hit.md'), '#');
  const r3 = glob({ pattern: '*.md', path: small }, { cwd: small, cfg: {} });
  assert.equal(r3.output, 'hit.md', '正常匹配必须原样返回相对路径');
  assert.equal(r3.scanTruncated, false, '正常匹配不得误标截断');
  ok('glob③ 扫描上限截断时回传标志并输出「已扫描 N 条，结果可能不全」；正常/无匹配不变');
}

console.log(`\ntools-hardening：${passed} 组断言全部通过`);
