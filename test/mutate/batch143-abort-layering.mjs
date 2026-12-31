// 批一百四十三（v0.16.0 T-0 / S-7 / A-2）：AbortSignal 贯穿工具层 + bwrap realpath + 分层倒置。
//
// 目标：把本版每一处关键修复逐个改回缺陷，对应回归套件（test/abort-tools.js / test/layering-guard.js）
// 必须当场红且基线先绿。零外网（abort-tools 只用 127.0.0.1 临时 hanging server 与本机假 git/假 child）。
//
// 覆盖（28 条）：
//   T-0：agent.js 实时 getSignal 接线 / makeToolCtx 只读 getter / runTool 停止后不再 dispatch、aborted 可辨识、
//        mcp.call 收到实时 signal、aborted 失败不被洗白 / bash abort 监听、aborted 结果标记、预中止 /
//        mcp notifications/cancelled、abort 监听、预中止不请求 / fs read/glob/grep 预中止 / fetch 预中止、
//        safeFetchText 外部 signal 监听与中止错误口径 / git 预中止与 execFile signal 透传；
//   S-7：bwrap cwd 判定 realpath（符号链接进 mdh）与 realpath 失败回退旧前缀；
//   A-2：agent.js 不得 import web / shouldContinueAfterModel 中止优先 / viewmodel re-export 同一函数对象 /
//        appContentToText 投影 / MAX_FILE_READ_BYTES 单源 / routes/api 从 src/ 伺服 content-projection.js。
//
// 平台跳过（skipWhen）：POSIX 进程组/脚本语义（bash abort、git 在途中止）与符号链接能力（S-7 符号链接用例）。
// 用法：node test/mutate/batch143-abort-layering.mjs（或 node test/mutate/run.mjs batch143）
import { makeMutator } from './lib.mjs';
import { probeSymlinkSupport } from '../_link-support.js';

const M = makeMutator();
const POSIX = process.platform !== 'win32';
const SYMLINK_OK = probeSymlinkSupport();
const ABORT = () => M.suite('test/abort-tools.js');
const LAYER = () => M.suite('test/layering-guard.js');

// ── T-0：agent / tools / agent-loop ────────────────────────────────────────

// ① agent.js 不给内核 ctx 实时 signal（工具层永远拿不到 currentAc.signal）→ SIGINT 后 bash 不被杀。
M.mutate({
  name: '① agent.js 工具 ctx 实时 signal 接线失效（getSignal 恒 null）',
  file: 'src/agent.js',
  from: '    ctx.getSignal = () => currentAc?.signal ?? null; // v0.16.0 T-0：工具 ctx 实时 signal 来源——currentAc 每 step 重建，makeToolCtx 的只读 getter 逐次读这里（SIGINT/看门狗 abort 的就是它）',
  to: '    ctx.getSignal = () => null; // 变异：工具 ctx 拿不到实时 signal',
  expect: ['SIGINT 后回合未在 1s 级返回'],
  run: ABORT,
});

// ② makeToolCtx 的 signal getter 不读 getSignal（实时 signal 失效）。
M.mutate({
  name: '② makeToolCtx signal getter 不读实时 getSignal',
  file: 'src/tools/index.js',
  from: [
    "        if (typeof src.getSignal === 'function') return src.getSignal() ?? undefined;",
    '        return src.signal ?? undefined;',
  ].join('\n'),
  to: '        return undefined; // 变异：工具 ctx 不暴露实时 signal',
  expect: ['工具 ctx 必须读到实时 signal'],
  run: ABORT,
});

// ③ runTool 停止后仍 dispatch（不检查 signal.aborted）。
M.mutate({
  name: '③ runTool 停止后仍 dispatch 工具',
  file: 'src/agent-loop.js',
  from: [
    '      if (signal?.aborted) {',
    "        result = JSON.stringify({ ok: false, aborted: true, error: '已中止：本回合已停止（用户停止或看门狗触发），工具未执行。' });",
    '      } else if (prep.isMcp) {',
  ].join('\n'),
  to: [
    '      if (false) { // 变异：停止后仍 dispatch',
    "        result = JSON.stringify({ ok: false, aborted: true, error: '已中止：本回合已停止（用户停止或看门狗触发），工具未执行。' });",
    '      } else if (prep.isMcp) {',
  ].join('\n'),
  expect: ['停止后不得再 dispatch'],
  run: ABORT,
});

// ④ runTool 停止后的 aborted 结果不标 aborted（工具结果不可辨识）。
M.mutate({
  name: '④ runTool 停止后的工具结果漏标 aborted:true',
  file: 'src/agent-loop.js',
  from: "        result = JSON.stringify({ ok: false, aborted: true, error: '已中止：本回合已停止（用户停止或看门狗触发），工具未执行。' });",
  to: "        result = JSON.stringify({ ok: false, aborted: false, error: '已中止：本回合已停止（用户停止或看门狗触发），工具未执行。' }); // 变异：不标 aborted",
  expect: ['停止后工具结果必须 aborted:true'],
  run: ABORT,
});

// ⑤ runTool 不把实时 signal 传给 mcp.call。
M.mutate({
  name: '⑤ runTool 不向 mcp.call 传实时 signal',
  file: 'src/agent-loop.js',
  from: '        result = await mcp.call(prep.name, prep.args, { signal });',
  to: '        result = await mcp.call(prep.name, prep.args); // 变异：不把实时 signal 给 MCP',
  expect: ['mcp.call 必须收到实时 signal'],
  run: ABORT,
});

// ⑥ runTool catch 把 MCP 的中止错误洗成普通错误（aborted 丢失）。
M.mutate({
  name: '⑥ runTool 把 MCP 中止失败洗成普通错误（aborted 不可辨识）',
  file: 'src/agent-loop.js',
  from: [
    '      if (err?.aborted || err?.code === \'ABORT_ERR\') {',
    '        return JSON.stringify({ ok: false, aborted: true, error: String(err?.message || err) });',
    '      }',
  ].join('\n'),
  to: '      if (false) { // 变异：aborted 失败被洗成普通错误\n      }',
  expect: ['MCP 中止结果必须保留 aborted:true'],
  run: ABORT,
});

// ── T-0：bash ──────────────────────────────────────────────────────────────

// ⑦ runBash 不挂 abort 监听（signal 中止对在途命令无效）。
M.mutate({
  name: '⑦ runBash 不挂 abort 监听（停止对在途命令无效）',
  file: 'src/tools/bash.js',
  from: [
    '    if (signal) {',
    '      if (signal.aborted) onAbort();',
    "      else signal.addEventListener('abort', onAbort, { once: true });",
    '    }',
  ].join('\n'),
  to: '    // 变异：不挂 abort 监听',
  expect: ['runBash signal abort 后未在 1s 内结束'],
  run: ABORT,
  skipWhen: () => !POSIX,
});

// ⑧ runBash 中止结果漏标 aborted:true（模型/账本无法识别是停止而非完成/超时）。
M.mutate({
  name: '⑧ runBash 中止结果漏标 aborted:true',
  file: 'src/tools/bash.js',
  from: ['      aborted: true,', '      exitCode: code ?? null,'].join('\n'),
  to: ['      aborted: false, // 变异：不标 aborted', '      exitCode: code ?? null,'].join('\n'),
  expect: ['aborted 结果必须可辨识'],
  run: ABORT,
  skipWhen: () => !POSIX,
});

// ⑨ runBash 预中止仍启动命令。
M.mutate({
  name: '⑨ runBash 预中止仍启动命令',
  file: 'src/tools/bash.js',
  from: "  if (signal?.aborted) return { ok: false, aborted: true, error: '已中止：本回合已停止（用户停止或看门狗触发），命令未执行。' };",
  to: "  if (false) return { ok: false, aborted: true, error: '已中止：本回合已停止（用户停止或看门狗触发），命令未执行。' }; // 变异：预中止仍启动命令",
  expect: ['预中止必须失败', '预中止结果必须标 aborted:true'],
  run: ABORT,
});

// ── S-7：bash cwdInsideMdh realpath ────────────────────────────────────────

// ⑩ S-7 退回字符串前缀判定（cwd 经符号链接进 ~/.mingdao 被误判 → 整目录 tmpfs 清空工作目录）。
M.mutate({
  name: '⑩ S-7 bwrap cwdInsideMdh 退回字符串前缀（符号链接进 mdh 被误判）',
  file: 'src/tools/bash.js',
  from: [
    '  const cwdInsideMdh = mdh',
    '    ? cwdReal && mdhReal',
    '      ? insideOrSame(cwdReal, mdhReal)',
    '      : insideOrSame(cwdAbs, mdh)',
    '    : false;',
  ].join('\n'),
  to: '  const cwdInsideMdh = mdh ? insideOrSame(cwdAbs, mdh) : false; // 变异：退回字符串前缀判定',
  expect: ['cwd 经符号链接进 mdh 时不得整目录 tmpfs mdh'],
  run: ABORT,
  skipWhen: () => !SYMLINK_OK,
});

// ⑪ S-7 realpath 失败时不再回退旧前缀判定（不存在路径的 cwd 判错）。
M.mutate({
  name: '⑪ S-7 realpath 失败不回退旧前缀判定',
  file: 'src/tools/bash.js',
  from: '      : insideOrSame(cwdAbs, mdh)',
  to: '      : false // 变异：realpath 失败直接判不在 mdh 内',
  expect: ['cwd 不存在时回退旧前缀判定'],
  run: ABORT,
});

// ── T-0：MCP ───────────────────────────────────────────────────────────────

// ⑫ mcp abort 时不发 notifications/cancelled。
M.mutate({
  name: '⑫ mcp abort 不发 notifications/cancelled',
  file: 'src/mcp.js',
  from: [
    '        try {',
    "          this.notify('notifications/cancelled', { requestId: id, reason: 'client aborted (user stop / no-progress watchdog)' });",
    '        } catch {}',
  ].join('\n'),
  to: '        // 变异：不发 notifications/cancelled',
  expect: ['第二条必须是 notifications/cancelled'],
  run: ABORT,
});

// ⑬ mcp request 不挂 abort 监听（在途请求只能等 60s 超时）。
M.mutate({
  name: '⑬ mcp request 不挂 abort 监听',
  file: 'src/mcp.js',
  from: "      if (signal) signal.addEventListener('abort', onAbort, { once: true });",
  to: '      // 变异：不挂 abort 监听',
  expect: ['mcp request abort 后未在 1s 级 reject'],
  run: ABORT,
});

// ⑭ mcp 预中止仍向子进程发请求。
M.mutate({
  name: '⑭ mcp 预中止仍发请求（不立即 reject）',
  file: 'src/mcp.js',
  from: [
    '    if (signal?.aborted) {',
    '      return Promise.reject(abortedError(`MCP [${this.name}] 请求已取消：${method}`));',
    '    }',
  ].join('\n'),
  to: [
    '    if (false) { // 变异：预中止仍发请求',
    '      return Promise.reject(abortedError(`MCP [${this.name}] 请求已取消：${method}`));',
    '    }',
  ].join('\n'),
  expect: ['mcp 预中止未立即 reject', '预中止必须 reject'],
  run: ABORT,
});

// ── T-0：fs-tools ──────────────────────────────────────────────────────────

// ⑮ fs 工具的 abort 入口失效（abortSignal 恒 null → read/write/edit/ls/glob/grep 都不再检查预中止）。
// 说明：fs 的读取/扫描是同步循环，单线程下「运行中 abort」不可观测（顶层检查与循环内检查在预中止
// 场景下等价），因此以「统一入口失效」作为可观测变异点，覆盖全部 fs 工具。
M.mutate({
  name: '⑮ fs 工具 abort 检查入口失效（abortSignal 恒 null）',
  file: 'src/tools/fs-tools.js',
  from: [
    'function abortSignal(ctx) {',
    '  const s = ctx?.signal;',
    "  return s && typeof s === 'object' ? s : null;",
    '}',
  ].join('\n'),
  to: 'function abortSignal(ctx) {\n  return null; // 变异：不检查预中止\n}',
  expect: ['预中止 read 必须 aborted:true'],
  run: ABORT,
});

// ⑯ mcp abort reject 丢失 aborted 标记（runTool 会把取消洗成普通错误）。
M.mutate({
  name: '⑯ mcp abort reject 丢失 aborted 标记',
  file: 'src/mcp.js',
  from: '        reject(abortedError(`MCP [${this.name}] 请求已取消：${method}`));',
  to: '        reject(new Error(`MCP [${this.name}] 请求已取消：${method}`)); // 变异：丢失 aborted 标记',
  expect: ['reject 错误必须带 aborted:true'],
  run: ABORT,
});

// ⑰ git 中止结果丢失 aborted 标记（不可辨识）。
M.mutate({
  name: '⑰ git 中止结果丢失 aborted 标记',
  file: 'src/tools/git.js',
  from: "      return { ok: false, aborted: true, error: '已中止：git 查询被取消（本回合已停止）。' };",
  to: "      return { ok: false, aborted: false, error: '已中止：git 查询被取消（本回合已停止）。' }; // 变异：丢失 aborted 标记",
  expect: ['中止的 git 调用必须 aborted:true'],
  run: ABORT,
});

// ── T-0：fetch / safe-fetch ────────────────────────────────────────────────

// ⑱ fetch 工具预中止仍进入抓取（未发起抓取 → 实际发起）。
M.mutate({
  name: '⑱ fetch 预中止不拦（仍进入抓取路径）',
  file: 'src/tools/fetch.js',
  from: "  if (signal?.aborted) return { ok: false, aborted: true, error: '已中止：本回合已停止（用户停止或看门狗触发），未发起抓取。' };",
  to: "  if (false) return { ok: false, aborted: true, error: '已中止：本回合已停止（用户停止或看门狗触发），未发起抓取。' }; // 变异：预中止仍抓取",
  expect: ['未发起抓取'],
  run: ABORT,
});

// ⑲ safeFetchText 不接外部 signal（在途抓取无法被停止）。
M.mutate({
  name: '⑲ safeFetchText 不接外部 signal（在途抓取无法中断）',
  file: 'src/safe-fetch.js',
  from: [
    '  if (externalSignal) {',
    '    if (externalSignal.aborted) onExternalAbort();',
    "    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });",
    '  }',
  ].join('\n'),
  to: '  // 变异：不接外部 signal',
  expect: ['safeFetchText 在途 abort 后未在 1s 级返回'],
  run: ABORT,
});

// ⑳ safeFetchText 把外部中止误报成下载超时。
M.mutate({
  name: '⑳ safeFetchText 外部中止被误报为下载超时',
  file: 'src/safe-fetch.js',
  from: [
    '  } catch (/** @type {any} */ e) {',
    '    // v0.16.0 T-0：外部中止优先于超时文案（两者都表现为 AbortError；口径必须可区分）。',
    "    if (externalSignal?.aborted) return { error: '请求已中止', aborted: true };",
  ].join('\n'),
  to: [
    '  } catch (/** @type {any} */ e) {',
    '    // 变异：外部中止被误报为超时',
    "    if (false) return { error: '请求已中止', aborted: true };",
  ].join('\n'),
  expect: ['external signal abort 必须返回 aborted:true'],
  run: ABORT,
});

// ── T-0：git ───────────────────────────────────────────────────────────────

// ㉑ git 预中止仍启动子进程。
M.mutate({
  name: '㉑ git 预中止仍启动子进程',
  file: 'src/tools/git.js',
  from: "  if (signal?.aborted) return { ok: false, aborted: true, error: '已中止：本回合已停止（用户停止或看门狗触发），git 查询未执行。' };",
  to: "  if (false) return { ok: false, aborted: true, error: '已中止：本回合已停止（用户停止或看门狗触发），git 查询未执行。' }; // 变异：预中止仍执行 git",
  expect: ['预中止 git 必须 aborted:true'],
  run: ABORT,
});

// ㉒ git execFile 不接 signal（在途 git 子进程不被杀）。
M.mutate({
  name: '㉒ git execFile 不接 signal（在途 git 子进程不被杀）',
  file: 'src/tools/git.js',
  from: '      ...(signal ? { signal } : {}),',
  to: '      // 变异：不把 signal 交给 execFile',
  expect: ['git 在途中止后未在 1s 级返回'],
  run: ABORT,
  skipWhen: () => !POSIX,
});

// ── A-2：分层倒置 / 迁移 ───────────────────────────────────────────────────

// ㉓ agent.js 退回 import web/viewmodel.js（分层倒置回归）。
M.mutate({
  name: '㉓ agent.js 退回 import web/viewmodel.js（内核 import Web 层）',
  file: 'src/agent.js',
  from: "import { shouldContinueAfterModel } from './agent-policy.js';",
  to: "import { shouldContinueAfterModel } from './web/viewmodel.js'; // 变异：内核 import Web 层",
  expect: ['内核模块不得静态 import web'],
  run: LAYER,
});

// ㉔ shouldContinueAfterModel 丢掉「中止/看门狗优先于插话」。
M.mutate({
  name: '㉔ shouldContinueAfterModel 漏掉 aborted/stalled 优先',
  file: 'src/agent-policy.js',
  from: '  return list.length > 0 && !st?.aborted && !st?.stalled;',
  to: '  return list.length > 0; // 变异：忽略 aborted/stalled 优先',
  expect: ['中止优先'],
  run: LAYER,
});

// ㉕ viewmodel 复制一份实现而非 re-export（接口连续性/单一来源破）。
M.mutate({
  name: '㉕ viewmodel 复制 shouldContinueAfterModel 实现而非 re-export',
  file: 'src/web/viewmodel.js',
  from: "export { shouldContinueAfterModel } from '../agent-policy.js';",
  to: [
    'export function shouldContinueAfterModel(st) { // 变异：复制一份实现（漏 aborted/stalled 优先）',
    '  return Array.isArray(st?.steer) && st.steer.length > 0;',
    '}',
  ].join('\n'),
  expect: ['re-export 同一个函数对象'],
  run: LAYER,
});

// ㉖ appContentToText 正文拼接丢换行（迁移后的实现回归）。
M.mutate({
  name: '㉖ appContentToText 多段正文拼接丢换行',
  file: 'src/content-projection.js',
  from: "  return parts.join('\\n');",
  to: "  return parts.join(''); // 变异：多段正文粘成一句",
  expect: ['数组 content 投影为纯文本'],
  run: LAYER,
});

// ㉗ MAX_FILE_READ_BYTES 单源值漂移（5MB → 1MB）。
M.mutate({
  name: '㉗ MAX_FILE_READ_BYTES 单源值漂移',
  file: 'src/constants.js',
  from: 'export const MAX_FILE_READ_BYTES = 5 * 1024 * 1024;',
  to: 'export const MAX_FILE_READ_BYTES = 1024 * 1024; // 变异：单源值漂移',
  expect: ['MAX_FILE_READ_BYTES=5MB'],
  run: LAYER,
});

// ㉘ 浏览器侧不再从 src/ 伺服 content-projection.js（前端模块链 404）。
M.mutate({
  name: '㉘ routes/api 不再从 src/ 伺服 content-projection.js',
  file: 'src/web/routes/api.js',
  // v0.16.0 集成修复：viewmodel re-export `../agent-policy.js` 后，WEB_ROOT_JS 同时包含 content-projection.js
  // 与 agent-policy.js（漏 agent-policy 时浏览器 viewmodel 401 → 前端整体不初始化）。重锚到新白名单。
  from: "    const WEB_ROOT_JS = new Set(['content-projection.js', 'agent-policy.js']);",
  to: '    const WEB_ROOT_JS = new Set([]); // 变异：不从 src/ 读取 content-projection.js',
  expect: ['WEB_ROOT_JS 必须包含 content-projection.js'],
  run: LAYER,
});

const okAll = M.report();
process.exit(okAll ? 0 : 1);
