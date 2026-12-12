// install.sh 供应链自测（v0.11.1，审计 H-6）。
//
// 为什么需要：install.sh 里 nvm 的安装脚本是「下载 → 直接 bash 执行」的代码，
// 是安装期唯一的远程代码执行点。v0.11.0 之前的实现有两处降级：
//   ① Gitee 镜像取 `raw/master`（可变分支，换的是信任根）；
//   ② 下载后不校验摘要就 bash 执行，且 `>/dev/null 2>&1 || true` 把失败全吞掉。
// 修复后必须**钉住**这几条，否则下次谁「顺手改成 master 更好维护」时没有任何门禁会红：
//   ① 版本钉死（NVM_VERSION），官方与镜像 URL 都走 tagged 路径，不再出现 raw/master；
//   ② 下载后先 verify_sha256，**再**执行；校验失败/无法校验 → 非零退出（fail-closed）；
//   ③ 镜像与 Node 二进制镜像都是显式 opt-in 开关，不能静默降级；
//   ④ bash 执行失败不再被吞（保留输出 + die）。
//
// 除了静态断言，还从 install.sh 里**截取真实的 sha256_of / verify_sha256 函数**，用真文件跑
// 「摘要对得上→0、对不上/长度非法/文件缺失→非 0」——测的是脚本里的代码，不是测试里另写一份。
//
// 运行：node test/install-sh-supply-chain.js（需要 bash；没有 bash 时静态断言仍跑，行为用例显式跳过）

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const scriptPath = path.join(root, 'install.sh');
const src = fs.readFileSync(scriptPath, 'utf8');

let passed = 0;
const ok = (/** @type {string} */ name) => {
  passed += 1;
  console.log(`  ✓ ${name}`);
};

// ---------------------------------------------------------------------------
// ① 静态断言：版本钉死 / 摘要常量 / 无 master 直装 / 校验先于执行 / 镜像显式 opt-in
// ---------------------------------------------------------------------------
{
  const version = /^NVM_VERSION="(v\d+\.\d+\.\d+)"/m.exec(src);
  assert.ok(version, 'install.sh 必须有钉死的 NVM_VERSION="vX.Y.Z"');
  assert.equal(version[1], 'v0.40.1', 'nvm 版本常量应为 v0.40.1（改版本时同步改下面的摘要与本测试）');
  assert.doesNotMatch(src, /raw\/master/, 'nvm 镜像不得再用 raw/master（可变分支 = 供应链降级）');
  assert.doesNotMatch(src, /gitee\.com\/mirrors\/nvm\/raw\/master/, 'Gitee 镜像必须走 tagged 路径');
  assert.match(src, /gitee\.com\/mirrors\/nvm\/raw\/\$\{NVM_VERSION\}\/install\.sh/, '镜像 URL 必须内插 ${NVM_VERSION}（钉版本）');
  ok('① 版本钉死 v0.40.1；官方/镜像 URL 均走 tagged 路径，无 raw/master');
}

{
  const digest = /^NVM_INSTALL_SHA256="([0-9a-f]{64})"/m.exec(src);
  assert.ok(digest, 'install.sh 必须有 64 位十六进制的 NVM_INSTALL_SHA256');
  // 交叉核对：摘要常量必须等于官方 v0.40.1 install.sh 的实测值。
  // 升级 nvm 时**两处一起改**（install.sh 常量 + 这里），逼着改的人重新走一遍官方摘要复核。
  assert.equal(
    digest[1],
    'abdb525ee9f5b48b34d8ed9fc67c6013fb0f659712e401ecd88ab989b3af8f53',
    'NVM_INSTALL_SHA256 与官方 v0.40.1 install.sh 的实测摘要不一致（复核方式见 install.sh 注释）',
  );
  ok('① 摘要常量存在且等于官方 v0.40.1 install.sh 的实测 SHA-256');
}

{
  const verifyAt = src.indexOf('verify_sha256 "$nvm_tmp"');
  const execAt = src.indexOf('bash "$nvm_tmp"');
  assert.ok(verifyAt > 0, 'install.sh 必须对下载的 nvm 安装脚本调用 verify_sha256');
  assert.ok(execAt > 0, 'install.sh 必须执行 nvm 安装脚本（否则自动装 Node 失效）');
  assert.ok(verifyAt < execAt, 'verify_sha256 必须排在 bash 执行**之前**（先校验再执行）');
  assert.doesNotMatch(src, /bash "\$nvm_tmp"[^\n]*\/dev\/null/, 'bash 执行不得再把输出/失败吞成 /dev/null');
  assert.doesNotMatch(src, /bash "\$nvm_tmp"[^\n]*\|\| true/, 'bash 执行失败不得用 || true 吞掉（必须非零退出）');
  ok('① 校验先于执行；bash 执行失败不再被 /dev/null 或 || true 吞掉');
}

{
  assert.match(src, /MINGDAO_INSTALL_NVM_MIRROR/, '镜像降级必须是显式 opt-in（MINGDAO_INSTALL_NVM_MIRROR）');
  assert.match(src, /MINGDAO_INSTALL_NODE_MIRROR/, 'Node 二进制镜像必须是第二道显式开关（MINGDAO_INSTALL_NODE_MIRROR）');
  // 镜像开关必须是「= 1 才启用」，不能写成默认开
  assert.match(src, /MINGDAO_INSTALL_NVM_MIRROR:-0/, '镜像开关缺省必须是 0（未设置时不启用镜像）');
  ok('① 镜像/Node 镜像均为显式 opt-in（缺省 0）');
}

// ---------------------------------------------------------------------------
// ② bash -n：脚本语法合法（没有 bash 的机器显式跳过，不让套件假绿也不假红）
// ---------------------------------------------------------------------------
/** @type {string|null} */
let bash =
  [
    'bash',
    '/bin/bash',
    '/usr/bin/bash',
    '/usr/local/bin/bash',
    // Windows 上的 Git Bash（GitHub Actions Windows 腿的 bash 不在默认 PATH 里也能命中）
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files\\Git\\usr\\bin\\bash.exe',
  ].find((candidate) => {
    const r = spawnSync(candidate, ['-c', 'exit 0'], { encoding: 'utf8' });
    return !r.error && r.status === 0;
  }) || null;
if (bash) {
  const r = spawnSync(bash, ['-n', 'install.sh'], { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 0, `bash -n install.sh 必须通过：${r.stderr}`);
  ok('② bash -n install.sh 通过');
} else {
  console.log('  ⚠ 本机没有 bash，跳过 bash -n 与函数级行为用例（静态断言已覆盖供应链关键点）');
}

// ---------------------------------------------------------------------------
// ③ 从 install.sh 截取真实的 sha256_of / verify_sha256，用真文件跑四个分支
// ---------------------------------------------------------------------------
/**
 * 从脚本源码里截出 `name() {` 到行首 `}` 之间的函数定义（含首尾行）。
 * @param {string} source
 * @param {string} name
 * @returns {string|null}
 */
function extractFunction(source, name) {
  const lines = source.split('\n');
  const start = lines.findIndex((line) => line === `${name}() {`);
  if (start < 0) return null;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (lines[i] === '}') return lines.slice(start, i + 1).join('\n');
  }
  return null;
}

// 行为用例需要本机有 SHA-256 工具（sha256sum / shasum / openssl 任一）。
// 全都没有时显式跳过（不是假绿：静态断言已覆盖"必须校验"的结构，缺工具时真实脚本本身也 fail-closed）。
const hasHashTool = bash
  ? spawnSync(bash, ['-c', 'command -v sha256sum || command -v shasum || command -v openssl'], { encoding: 'utf8' }).status === 0
  : false;

if (bash && !hasHashTool) {
  console.log('  ⚠ 本机没有 sha256sum / shasum / openssl，跳过函数级行为用例（真实脚本在同样环境会 fail-closed 拒绝安装）');
}

if (bash && hasHashTool) {
  const sha256Fn = extractFunction(src, 'sha256_of');
  const verifyFn = extractFunction(src, 'verify_sha256');
  assert.ok(sha256Fn, 'install.sh 必须有 sha256_of()');
  assert.ok(verifyFn, 'install.sh 必须有 verify_sha256()');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mdh-install-sh-'));
  try {
    const content = 'nvm install.sh fixture（供应链自测）\n';
    fs.writeFileSync(path.join(tmp, 'fixture.txt'), content, 'utf8');
    const good = crypto.createHash('sha256').update(Buffer.from(content, 'utf8')).digest('hex');

    // info/die/warn 由测试侧桩掉（真实版本依赖颜色与 exit 语义，这里只测校验判据）
    const harness = [
      'set -euo pipefail',
      'die(){ echo "DIE $*" >&2; exit 1; }',
      'info(){ echo "INFO $*"; }',
      'warn(){ echo "WARN $*" >&2; }',
      sha256Fn,
      verifyFn,
      'verify_sha256 "$1" "$2" "$3"',
    ].join('\n\n');
    const runVerify = (/** @type {string} */ file, /** @type {string} */ expected, /** @type {string} */ label) =>
      spawnSync(bash, ['-c', harness, 'install-sh-test', file, expected, label], { cwd: tmp, encoding: 'utf8' });

    // （a）摘要正确 → 0，且明确打印「校验通过」
    const goodRun = runVerify('fixture.txt', good, 'fixture');
    assert.equal(goodRun.status, 0, `摘要正确时必须通过：${goodRun.stderr}`);
    assert.match(goodRun.stdout, /校验通过/, '校验通过必须留下可见信息（不能静默）');

    // （b）摘要不匹配 → 非 0（fail-closed）
    const badRun = runVerify('fixture.txt', 'f'.repeat(64), 'fixture');
    assert.notEqual(badRun.status, 0, '摘要不匹配必须非零退出（绝不能带着错误摘要继续执行）');
    assert.match(badRun.stderr, /校验失败/, '摘要不匹配必须说明失败原因');

    // （c）预期摘要长度/字符非法 → 非 0
    const malformed = runVerify('fixture.txt', 'abc', 'fixture');
    assert.notEqual(malformed.status, 0, '预期摘要非法（非 64 位十六进制）必须非零退出');
    const nonHex = runVerify('fixture.txt', 'z'.repeat(64), 'fixture');
    assert.notEqual(nonHex.status, 0, '预期摘要含非十六进制字符必须非零退出');

    // （d）文件不存在 → 非 0
    const missing = runVerify('no-such-file.bin', good, 'fixture');
    assert.notEqual(missing.status, 0, '下载文件不存在时必须非零退出');

    // （e）sha256_of 的计算结果必须与 Node 的 crypto 一致（大小写不敏感）
    const fnOnly = ['set -euo pipefail', sha256Fn, 'sha256_of "$1"'].join('\n\n');
    const hashRun = spawnSync(bash, ['-c', fnOnly, 'install-sh-test', 'fixture.txt'], { cwd: tmp, encoding: 'utf8' });
    assert.equal(hashRun.status, 0, `sha256_of 必须能算出摘要：${hashRun.stderr}`);
    assert.equal(hashRun.stdout.trim().toLowerCase(), good, 'sha256_of 的结果必须等于 Node crypto 的 SHA-256');
    ok('③ 真实函数行为：正确→0 / 不匹配→非 0 / 非法长度与非十六进制→非 0 / 缺文件→非 0 / 与 Node 摘要一致');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

console.log(`\ninstall-sh-supply-chain：${passed} 组断言全部通过`);
