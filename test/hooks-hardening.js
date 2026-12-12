// Hooks 失败语义独立套件（v0.11.0 安全审计 #4 / P1）
//
// 运行：node test/hooks-hardening.js
//
// 缺陷：PreToolUse 钩子崩溃/不存在时**fail-open**——旧判据只看"载荷是否送达"，
// 于是 `exit 3`、命令不存在（127）、stderr+exit 1、语法错四种崩溃全部返回 approve：
// 一个本该拦写的合规钩子只要坏掉，策略就静默失效（安全工具最坏的默认值）。
//
// 本套件钉住四类崩溃必须 block（fail-closed），同时钉住三个**不得误伤**的对照：
//   · 正常 approve 输出（exit 0）；
//   · 有输出时仍尊重其判定（block + 非 0 退出 → block，不因退出码覆盖输出）；
//   · 读完 stdin 但没意见（空输出 + exit 0）→ 仍放行（否则所有"只审计不拦截"的钩子被误拦）。

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const srcDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
process.env.MINGDAO_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-hooks-'));
const { createHooks } = await import(pathToFileURL(path.join(srcDir, 'hooks.js')).href);

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-hooks-wd-'));
let passed = 0;
/** @param {string} name */
function ok(name) {
  passed += 1;
  console.log(`  ✓ hooks-hardening：${name}`);
}
/** @param {string} cmd */
const mk = (cmd) => ({ PreToolUse: [{ matcher: '*', cmd }] });
/** @param {string} cmd */
async function pre(cmd) {
  return createHooks(mk(cmd), workDir, {}).pre('write', { path: 'a.txt' });
}

// ── ① 四类崩溃：必须 block（旧实现全部 approve）──────────────────────────────
const crashes = [
  ['exit 3', 'node -e "process.exit(3)"', /退出码 3/],
  // Windows cmd 对「命令不存在」返回 9009、POSIX shell 返回 127——只钉「失败且理由说退出码」，不钉平台具体值
  ['命令不存在', 'definitely-not-a-command-mingdao-xyz', /退出码/],
  ['stderr + exit 1', `node -e "console.error('boom');process.exit(1)"`, /退出码 1/],
  ['语法错', 'node -e "this is not js"', /退出码 1/],
];
for (const [label, cmd, codeRe] of crashes) {
  const r = await pre(cmd);
  assert.equal(r.decision, 'block', `hook ${label} 必须 fail-closed（旧实现 fail-open 返回 approve），实际 ${r.decision}`);
  assert.ok(codeRe.test(String(r.reason || '')), `hook ${label} 的拒绝理由必须说明退出码，实际：${r.reason}`);
}
ok('四类崩溃（exit3/127/stderr+exit1/语法错）全部 block 且理由说明退出码');

// ── ② 对照：有输出时仍尊重输出判定（非 0 退出不覆盖它）────────────────────────
{
  const r = await pre(`node -e "console.log(JSON.stringify({decision:'block',reason:'policy-x'}));process.exit(1)"`);
  assert.equal(r.decision, 'block', '有 block 输出 + 非 0 退出：必须按输出判定');
  assert.equal(r.reason, 'policy-x', '必须用 hook 给出的 reason');
  ok('非 0 退出但给出了 block 判定 → 仍按输出判定（不误伤既有策略）');
}

// ── ③ 对照：正常 approve（exit 0 有输出）→ 放行 ─────────────────────────────
{
  // v0.11.1（审计 H-8）：**不能用 `echo '{"decision":"approve"}'`**——POSIX 单引号在
  // cmd.exe 里是普通字符，输出会带字面单引号（`'{"decision":"approve"}'`），JSON.parse
  // 必失败 → hooks.js fail-closed 判 block。测试本身不可移植，Windows 腿由此必红。
  // 改为直接跑 node：`process.stdout.write(JSON.stringify({decision:'approve'}))`。
  // 引号处理：exe 路径用 JSON.stringify 整体加引号（含空格的安装路径必须），
  // `-e` 的脚本用双引号包住、对象键用单引号——cmd.exe 与 POSIX shell 都会原样保留它们。
  const approveCmd = `${JSON.stringify(process.execPath)} -e "process.stdout.write(JSON.stringify({decision:'approve'}))"`;
  const r = await pre(approveCmd);
  assert.equal(r.decision, 'approve', `正常 approve 必须放行，实际 ${r.decision} ${r.reason || ''}`);
  ok('exit 0 + approve 输出 → 放行');
}

// ── ④ 对照：读完 stdin 但没意见（空输出 + exit 0）→ 放行 ────────────────────
{
  const readAll = `node -e "let n=0;process.stdin.on('data',d=>{n+=d.length});process.stdin.on('end',()=>process.exit(0))"`;
  const r = await pre(readAll);
  assert.equal(r.decision, 'approve', `空输出 + exit 0 必须放行（不得把只审计的钩子误拦），实际 ${r.decision} ${r.reason || ''}`);
  ok('空输出 + exit 0 → 放行（只审计不拦截的钩子不被误伤）');
}

// ── ⑤ 结构：close 收口必须有"非 0 退出且无输出 → ok:false"这条判据 ─────────────
{
  const src = fs.readFileSync(path.join(srcDir, 'hooks.js'), 'utf8');
  assert.match(src, /if \(!String\(out\)\.trim\(\) && code !== 0\) \{/, 'hooks.js 必须有 close 时「非 0 退出且无输出 → 失败」的判据');
  assert.match(src, /hook 执行失败（退出码/, '拒绝理由必须点明是退出码导致失败');
  ok('结构：close 收口判据存在（非 0 退出且无输出 → ok:false）');
}

console.log(`\nhooks-hardening：${passed} 项通过`);
