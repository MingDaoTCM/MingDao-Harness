// 批一百（v0.11.1 审计 C-2 / H-7）：bash 工具结局语义 + Windows 引号修复的变异验证（3 条）。
//
// 覆盖（3 条）：
//   H-7（P1）两处出口的 `ok` 语义：
//     ① forceTimer 兜底出口（管道被孙进程持有、进程组被我们强杀）退回 `ok: true`；
//     ② close 出口退回 `ok: !timedOut`（非零退出码 / `code === null` 仍报成功——原缺陷形态）。
//   C-2（P0）Windows 分支：
//     ③ 退回「参数数组 + cmd.exe」（`"` 被 Node 转义成 `\"`，cmd.exe 不认）。
//
// 为什么 ③ 只能靠**结构守卫**：win32 分支在 macOS/Linux 上根本不执行，CI 三条 POSIX 腿
// 也走不到；行为断言留给 Windows 腿（`test/tools-hardening.js` 的双引号/空格路径两组），
// 本机可验证的那一半就是结构断言（tools-hardening bash②）。
//
// 用法：node test/mutate/batch100-bash-v0111.mjs（或 node test/mutate/run.mjs batch100）
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const BASH = 'src/tools/bash.js';
const TOOLS_SUITE = () => M.suite('test/tools-hardening.js');

// ① H-7：forceTimer 兜底出口退回成功。
// 触发形状：命令自身很快退出，但 `detached: true` 的孙进程继承 stdout 且不退出 →
// 杀掉直接子进程组后管道仍被持有、close 永不到 → 收尾只能走 `timeout+3s` 的 forceTimer。
// 该出口没有 `code`（退出码不可知），必须按失败处理；改回 ok:true 后断言当场红。
M.mutate({
  name: '① bash forceTimer 兜底出口退回 ok:true（管道被孙进程持有、强杀后仍报成功）',
  file: BASH,
  from: '        ok: false,',
  to: '        ok: true, // 变异：forceTimer 兜底（退出码不可知）仍报成功',
  // v0.11.1（CI windows 腿首次实跑）：Windows 上"管道被孙进程持有"的构造会先让**普通超时**
  // 用例（tools-hardening ①）观测到 ok:true —— 同一变异（forceTimer 出口退回成功）先被
  // 「超时强杀必须 ok:false」抓到，还没走到 forceTimer 那条专用断言。两条文案都验的是同一缺陷，
  // 故都列入 expect；POSIX 上仍由 forceTimer 专用断言命中（不弱化任何一条断言）。
  expect: ['管道被孙进程持有、由 forceTimer 兜底收尾时必须 ok:false', '超时强杀必须 ok:false'],
  run: TOOLS_SUITE,
});

// ② H-7：close 出口退回只看超时（非零退出码仍报成功）。
// 注意与 batch94 ⑨ 的分工：⑨ 改回的是**超时**维度（ok:true 恒成功），本条的 from 是
// v0.11.1 的新判据 `code !== null && (code ?? 0) === 0`，改回 `ok: !timedOut` 后
// **非零退出**（`exitCode:1`）仍会报成功——由「非零退出码必须 ok:false」抓到。
M.mutate({
  name: '② bash close 出口退回 ok: !timedOut（非零退出码/code=null 仍报成功）',
  file: BASH,
  from: '        ok: !timedOut && code !== null && (code ?? 0) === 0,',
  to: '        ok: !timedOut, // 变异：只看超时，不看退出码',
  expect: ['非零退出码必须 ok:false'],
  run: TOOLS_SUITE,
});

// ③ C-2：Windows 分支退回参数数组（Node 会把命令里的 `"` 转义成 `\"`，cmd.exe 不认）。
// macOS/Linux 上这条分支不执行，由 tools-hardening bash② 的结构断言抓（源码形态）。
M.mutate({
  name: '③ bash Windows 分支退回参数数组 + cmd.exe（C-2：双引号被转义成全角失败）',
  file: BASH,
  from: '      ? spawn(command, { ...childBaseOpts, ...spawnOpts({ piped: true }), shell: true })',
  to: '      ? spawn(spawnCmd, spawnArgs, { ...childBaseOpts, ...spawnOpts({ piped: true }) }) // 变异：Windows 退回参数数组',
// v0.11.1（CI windows 腿首次实跑）：Windows 上这条变异**先**打坏 runBash 的启动路径
// （退回参数数组后 cmd.exe 拒绝该命令行 → 拿不到超时结果），于是 tools-hardening ① 的
// 「超时结果必须带 timedOut:true」先红，还没走到结构守卫那条专用断言。两条文案都指向
// 同一处 Windows 分支缺陷，故都列入 expect；POSIX 上仍由结构断言命中（不弱化任何断言）。
  expect: ['Windows 分支必须用', '超时结果必须带 timedOut:true'],
  run: TOOLS_SUITE,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
