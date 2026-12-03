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
// ① bash 超时 → ok:false（与 tools/index.js 同口径）
// ---------------------------------------------------------------------------
{
  const { runBash } = await load('tools/bash.js');
  // 用 node 自身睡眠：Windows 的 cmd.exe 没有 sleep，跨平台用 process.execPath。
  const sleepCmd = `${JSON.stringify(process.execPath)} -e "setTimeout(() => console.log('SHOULD_NOT_APPEAR'), 4000)"`;
  const timed = await runBash({ command: sleepCmd, timeout: 1 }, { cwd: workDir, cfg: {} });
  assert.equal(timed.timedOut, true, '超时结果必须带 timedOut:true');
  assert.equal(timed.ok, false, `超时强杀必须 ok:false（实际 ok=${timed.ok}）——否则模型把被强杀的命令当成功`);
  assert.ok(!String(timed.stdout || '').includes('SHOULD_NOT_APPEAR'), '超时后不得出现命令的后续输出');

  const normal = await runBash({ command: 'echo bash-tool-ok', timeout: 20 }, { cwd: workDir, cfg: {} });
  assert.equal(normal.ok, true, '正常命令必须仍然 ok:true');
  assert.equal(normal.timedOut, false, '正常命令不得被误标超时');
  assert.ok(String(normal.stdout || '').includes('bash-tool-ok'), '正常命令的输出必须完整返回');
  ok('bash① 超时强杀 ok:false（timedOut 仍为 true），正常命令不受影响');
}

// ---------------------------------------------------------------------------
// ② glob 扫描截断 → 输出必须带「已扫描 N 条，结果可能不全」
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
  ok('glob② 扫描上限截断时回传标志并输出「已扫描 N 条，结果可能不全」；正常/无匹配不变');
}

console.log(`\ntools-hardening：${passed} 组断言全部通过`);
