// v0.16.0 T-0 / S-7 回归：AbortSignal 贯穿工具层 + bwrap cwd realpath 判定。
//
// 背景（审计 T-0，高）：`agent.js` 每 step 新建 currentAc，SIGINT / 无进展看门狗只 abort 它；工具层
// （makeToolCtx / runTool / bash / mcp / fetch / fs / git）拿不到 signal → 用户停止后 in-flight
// bash / MCP 仍跑到自然结束。本套件钉住修复后的行为：
//   ① runBash：abort 后 1s 内返回、进程组（含孙进程）被杀；预中止不启动命令；正常路径 schema 逐字不变；
//   ② makeToolCtx：工具 ctx 的 `signal` 是**实时**只读 getter（每 step 新 signal 可见）、冻结/白名单不变量不破；
//   ③ McpClient：request abort → 发 notifications/cancelled → reject（可辨识 aborted），预中止不发请求，
//      正常响应后摘监听（不再发 cancelled）；
//   ④ createAgent + 假 provider：模型发起 bash 工具调用 → 外部经 io.onSigint 回调（真实 SIGINT 路径）
//      中止 → 回合 1s 级返回、bash 进程被杀、不再发下一次请求；
//   ⑤ 工具管线：停止后不再 dispatch；MCP 收到实时 signal；MCP 的 aborted 失败在 runTool 里保持可辨识；
//   ⑥ fs 读取/扫描循环与 fetch / git：预中止/在途中止都返回 aborted:true，正常路径不变；
//   ⑦ S-7：cwd 经符号链接进入 ~/.mingdao 时 bwrap 走 mdh 单文件遮蔽（不整目录 tmpfs），realpath 失败
//      时保守回退旧字符串前缀判定。
//
// 零外部网络：⑦ 只用 127.0.0.1 的临时 hanging server；其余全本地/假 provider/假 child。
// 运行：node test/abort-tools.js

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const load = (/** @type {string} */ rel) => import(pathToFileURL(path.join(srcDir, rel)).href);

// 独立 home（账本/审计/事件写临时目录，不碰真实 ~/.mingdao）
const baseHome = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-abort-tools-'));
process.env.MINGDAO_HOME = baseHome;

const { runBash, buildBwrapArgs } = await load('tools/bash.js');
const { dispatch, registerTool, makeToolCtx } = await load('tools/index.js');
const { McpClient } = await load('mcp.js');
const { safeFetchText } = await load('safe-fetch.js');
const { runFetch } = await load('tools/fetch.js');
const { runGit } = await load('tools/git.js');
const { createAgent } = await load('agent.js');
const { createIO } = await load('ui.js');
const { createPermission } = await load('permissions.js');
const { makeToolPipeline } = await load('agent-loop.js');
const { makeRealSymlink } = await import(pathToFileURL(path.join(root, 'test/_link-support.js')).href);

const IS_WIN = process.platform === 'win32';
const POSIX = !IS_WIN;
/** 每个用例独立临时目录，结尾统一清理。 */
const tmpDirs = [];
function tmpDir(/** @type {string} */ tag) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `mingdao-abort-${tag}-`));
  tmpDirs.push(d);
  return d;
}

let passed = 0;
let failed = 0;
async function t(/** @type {string} */ name, /** @type {() => any} */ fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (/** @type {any} */ e) {
    failed += 1;
    console.error(`  ✗ ${name} —— ${String(e?.message || e)}`);
  }
}
/** 统一平台跳过文案（含「已跳过：」，与项目惯例/mutate-judge 口径一致）。 */
function skip(/** @type {string} */ why) {
  console.log(`  ⚠ 已跳过：${why}`);
}
const delay = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
/** 轮询等待条件成立（默认 5s）。 */
async function waitFor(/** @type {() => boolean} */ pred, /** @type {number} */ timeoutMs = 5000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (pred()) return true;
    await delay(20);
  }
  return false;
}
/** POSIX shell 单引号安全转义。 */
function shq(/** @type {string} */ s) {
  return "'" + String(s).replace(/'/g, `'\\''`) + "'";
}
function alive(/** @type {number} */ pid) {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (/** @type {any} */ e) {
    return e?.code === 'EPERM';
  }
}
function killPid(/** @type {number} */ pid) {
  if (!alive(pid)) return;
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {}
  }
}
/** 带超时的 await：超时抛带关键词的错误（变异验证靠它把「挂住」变成可读失败）。 */
function withTimeout(/** @type {Promise<any>} */ p, /** @type {number} */ ms, /** @type {string} */ msg) {
  /** @type {any} */
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(msg)), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

// ===========================================================================
// ① runBash：abort 杀进程组（SIGTERM→SIGKILL）+ 预中止 + 正常路径不变
// ===========================================================================
{
  await t('① runBash 正常路径结果 schema 不变（无 aborted 字段）', async () => {
    const cwd = tmpDir('bash-normal');
    const r = await runBash({ command: 'echo hi' }, { cwd, cfg: {} });
    assert.equal(r.ok, true, '普通命令应成功：' + JSON.stringify(r));
    assert.equal(r.exitCode, 0, '退出码 0');
    assert.equal(r.timedOut, false, '未超时');
    assert.equal(r.sandbox, 'off', '默认 sandbox=off');
    assert.equal(r.stdout, 'hi\n', 'stdout 原样');
    assert.equal('aborted' in r, false, '正常路径不得多出 aborted 字段（schema 不变）');
  });

  await t('① runBash 预中止：不启动命令、返回可辨识 aborted 结果', async () => {
    const cwd = tmpDir('bash-preabort');
    const marker = path.join(cwd, 'should-not-exist');
    const ac = new AbortController();
    ac.abort();
    const t0 = Date.now();
    const r = await runBash({ command: `echo x > ${shq(marker)}` }, { cwd, cfg: {}, signal: ac.signal });
    assert.equal(Date.now() - t0 < 300, true, '预中止应立即返回');
    assert.equal(r.ok, false, '预中止必须失败');
    assert.equal(r.aborted, true, '预中止结果必须标 aborted:true');
    assert.match(String(r.error), /未执行/, '错误文案说明命令未执行');
    assert.equal(fs.existsSync(marker), false, '预中止时不得启动命令（marker 不得出现）');
  });

  await t('① runBash signal abort 后 1s 内结束且进程组（含孙进程）被杀', async () => {
    if (!POSIX) {
      skip('Windows 无 POSIX 进程组信号语义 —— runBash abort 杀进程组（child.kill 路径由实现兜底）');
      return;
    }
    const cwd = tmpDir('bash-abort');
    const pidFile = path.join(cwd, 'pid');
    const gpidFile = path.join(cwd, 'gpid');
    const ac = new AbortController();
    const command = `sleep 30 & echo $! > ${shq(gpidFile)}; echo $$ > ${shq(pidFile)}; wait`;
    const p = runBash({ command }, { cwd, cfg: {}, signal: ac.signal });
    const started = await waitFor(() => fs.existsSync(pidFile) && fs.existsSync(gpidFile), 5000);
    assert.equal(started, true, '测试命令应已启动并写出 pid 文件');
    const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
    const gpid = Number(fs.readFileSync(gpidFile, 'utf8').trim());
    assert.equal(alive(pid), true, 'abort 前 shell 进程应存活');
    assert.equal(alive(gpid), true, 'abort 前孙进程（sleep）应存活');
    const t0 = Date.now();
    ac.abort();
    /** @type {any} */
    let res;
    try {
      res = await withTimeout(p, 1200, 'runBash signal abort 后未在 1s 内结束（in-flight 命令仍在跑）');
    } finally {
      killPid(pid);
      killPid(gpid);
    }
    const elapsed = Date.now() - t0;
    assert.equal(elapsed < 1000, true, `abort 后应在 1s 内返回（实际 ${elapsed}ms）`);
    assert.equal(res.ok, false, '被中止的命令不能报成功：' + JSON.stringify(res));
    assert.equal(res.aborted, true, 'aborted 结果必须可辨识（aborted:true）：' + JSON.stringify(res));
    assert.equal(res.timedOut, false, '中止不是超时（timedOut 必须为 false）');
    assert.equal('exitCode' in res, true, '中止结果保持 exitCode 字段（schema 同族）');
    const dead = await waitFor(() => !alive(pid) && !alive(gpid), 500);
    assert.equal(dead, true, `abort 后进程组必须被杀（shell=${pid} alive=${alive(pid)}, sleep=${gpid} alive=${alive(gpid)}）`);
  });
}

// ===========================================================================
// ② makeToolCtx：实时 signal getter + 冻结/白名单不变量
// ===========================================================================
{
  await t('② 工具 ctx 读到实时 signal：getter 逐次读 getSignal、冻结/白名单不变量不破', async () => {
    /** @type {any} */
    let current = null;
    const kernel = {
      cwd: baseHome,
      workingDir: baseHome,
      cfg: { sandbox: 'off' },
      todos: [],
      readCache: new Map(),
      undoStore: { backups: new Map() },
      llm: async () => ({ text: 'x' }),
      spawnTask: async () => 'x',
      permission: { mode: 'ask', check: async () => true },
      getSignal: () => current?.signal ?? null,
    };
    const tctx = makeToolCtx(kernel);
    assert.equal(Object.isFrozen(tctx), true, '工具 ctx 必须仍然冻结');
    assert.equal(tctx.signal, undefined, '尚无 signal 时读到 undefined');
    const ac1 = new AbortController();
    current = ac1;
    assert.equal(tctx.signal, ac1.signal, '工具 ctx 必须读到实时 signal（getSignal → currentAc.signal）');
    ac1.abort();
    assert.equal(tctx.signal.aborted, true, 'abort 后工具 ctx 立即读到 aborted=true');
    const ac2 = new AbortController();
    current = ac2;
    assert.equal(tctx.signal.aborted, false, '下一个 step 新 currentAc 必须可见（不得缓存旧 signal）');
    assert.equal(tctx.signal, ac2.signal, '新 step 读到新 signal 对象');
    // 冻结 + 只读 getter：不可枚举、不可改写
    assert.equal(Object.keys(tctx).includes('signal'), false, 'signal 必须以不可枚举 accessor 暴露（既有白名单字段清单 Object.keys 不变）');
    assert.equal(Object.getOwnPropertyDescriptor(tctx, 'signal')?.enumerable, false, 'signal 描述符 enumerable=false');
    assert.equal(typeof Object.getOwnPropertyDescriptor(tctx, 'signal')?.get, 'function', 'signal 是只读 getter');
    assert.throws(() => {
      tctx.signal = ac2.signal;
    }, TypeError, '冻结后的工具 ctx 不得被写入 signal');
    // 第三方档同样拿到实时 signal，且白名单字段集合保持不变（pack-ctx-privesc 的逐字断言同口径）
    const strict = makeToolCtx(tctx, { thirdParty: true });
    assert.equal(strict.signal, ac2.signal, '第三方档（Pack/config.tools）也读到实时 signal');
    assert.deepEqual(Object.keys(strict).sort(), ['cfg', 'cwd', 'llm', 'readCache', 'todos', 'undoStore', 'workingDir'], '第三方档 Object.keys 白名单不得变化');
    assert.equal(Object.isFrozen(strict), true, '第三方档仍冻结');
    // 直接传静态 signal 的库使用方/测试也支持
    const staticAc = new AbortController();
    const plain = makeToolCtx({ cwd: baseHome, cfg: {}, signal: staticAc.signal });
    assert.equal(plain.signal, staticAc.signal, '内核 ctx 直接挂 signal 时同样可读');
    staticAc.abort();
    assert.equal(plain.signal.aborted, true, '静态 signal 的 abort 可见');
  });

  await t('② dispatch 交给自定义工具（Pack 档）的 ctx 也带实时 signal；内置工具按 signal 预中止', async () => {
    const seen = /** @type {any} */ ({});
    const name = 'pack__abortprobe__probe';
    registerTool({
      name,
      description: 'T-0 探针：读取工具 ctx 的实时 signal',
      parameters: { type: 'object', properties: {} },
      readOnly: true,
      run: async (/** @type {any} */ _a, /** @type {any} */ ctx) => {
        seen.ctx = ctx;
        seen.frozen = Object.isFrozen(ctx);
        seen.keys = Object.keys(ctx).sort();
        return { ok: true, output: 'probe' };
      },
    });
    /** @type {any} */
    let current = null;
    const kernel = { cwd: baseHome, cfg: {}, getSignal: () => current?.signal ?? null };
    const ac = new AbortController();
    current = ac;
    const r = await dispatch(name, {}, kernel);
    assert.equal(r.ok, true, '探针工具应执行');
    assert.equal(seen.frozen, true, '第三方档工具 ctx 冻结');
    assert.equal(seen.keys.includes('signal'), false, 'Object.keys 白名单不含 signal（不可枚举）');
    assert.equal(seen.ctx.signal, ac.signal, '工具拿到的 ctx.signal 是当前 live signal');
    ac.abort();
    assert.equal(seen.ctx.signal.aborted, true, 'abort 后工具持有的同一 ctx 立即读到 aborted');
    // 内置工具：预中止时 dispatch 直接返回 aborted（不执行副作用）
    const dir = tmpDir('dispatch-abort');
    const target = path.join(dir, 'out.txt');
    const ac2 = new AbortController();
    ac2.abort();
    const k2 = { cwd: dir, cfg: {}, getSignal: () => ac2.signal };
    const w = await dispatch('write', { path: target, content: 'x' }, k2);
    assert.equal(w.aborted, true, '预中止的 write 必须返回 aborted:true');
    assert.equal(fs.existsSync(target), false, '预中止的 write 不得落盘');
    const b = await dispatch('bash', { command: 'echo x > out.txt' }, k2);
    assert.equal(b.aborted, true, '预中止的 bash 必须返回 aborted:true');
    assert.equal(fs.existsSync(path.join(dir, 'out.txt')), false, '预中止的 bash 不得执行');
  });
}

// ===========================================================================
// ③ MCP：abort → notifications/cancelled → reject；预中止/正常路径兼容
// ===========================================================================
{
  /** 假 child：只记录 stdin.write（零进程、零网络）。 */
  function fakeClient(/** @type {string} */ name) {
    const c = new McpClient(name, { command: 'fake' }, process.cwd());
    /** @type {string[]} */
    const writes = [];
    c.child = /** @type {any} */ ({
      killed: false,
      pid: 0,
      stdin: {
        write(/** @type {any} */ buf) {
          writes.push(String(buf));
          return true;
        },
      },
    });
    return { c, writes };
  }
  const parsed = (/** @type {string} */ line) => JSON.parse(line);

  await t('③ mcp request abort：发 notifications/cancelled（含 requestId）后 reject，错误可辨识', async () => {
    const { c, writes } = fakeClient('abort-mid');
    const ac = new AbortController();
    const p = c.request('tools/call', { name: 'slow', arguments: {} }, { signal: ac.signal });
    assert.equal(writes.length, 1, '应已写出 tools/call 请求');
    const req = parsed(writes[0]);
    ac.abort();
    /** @type {any} */
    let err = null;
    try {
      await withTimeout(p, 1500, 'mcp request abort 后未在 1s 级 reject（abort 监听未生效）');
    } catch (e) {
      err = e;
    }
    assert.ok(err, '中止后 request 必须 reject');
    assert.equal(err.aborted, true, 'reject 错误必须带 aborted:true（runTool 据此回 aborted 结果）');
    assert.equal(err.code, 'ABORT_ERR', 'reject 错误 code=ABORT_ERR');
    assert.match(String(err.message), /已取消/, '错误文案写明已取消');
    assert.equal(writes.length, 2, '中止时还应尽力发一条 notifications/cancelled');
    const cancel = parsed(writes[1]);
    assert.equal(cancel.method, 'notifications/cancelled', '第二条必须是 notifications/cancelled');
    assert.equal(cancel.params?.requestId, req.id, 'cancelled.requestId 必须对应原请求 id');
    assert.equal(c.pending.size, 0, 'pending 必须清空（不得等 60s 超时）');
    // 迟到的响应必须被忽略（pending 已删），不得抛错/二次 settle
    c._onData(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { content: [] } }) + '\n');
    assert.equal(c.pending.size, 0, '迟到响应后 pending 仍为空');
  });

  await t('③ mcp 预中止：不发请求直接 reject；正常响应后摘掉 abort 监听（不再发 cancelled）', async () => {
    const { c, writes } = fakeClient('preabort');
    const ac = new AbortController();
    ac.abort();
    /** @type {any} */
    let err = null;
    try {
      await withTimeout(c.request('ping', {}, { signal: ac.signal }), 1000, 'mcp 预中止未立即 reject（仍向子进程发请求）');
    } catch (e) {
      err = e;
    }
    assert.ok(err, '预中止必须 reject');
    assert.equal(err.aborted, true, '预中止错误 aborted:true');
    assert.equal(writes.length, 0, '预中止不得写 stdin（不向子进程发请求）');
    // 正常路径：响应先到 → resolve；之后才 abort，不得再发 cancelled
    const ac2 = new AbortController();
    const p2 = c.request('ping', {}, { signal: ac2.signal });
    assert.equal(writes.length, 1, '正常请求已写出');
    const id2 = parsed(writes[0]).id;
    c._onData(JSON.stringify({ jsonrpc: '2.0', id: id2, result: { pong: true } }) + '\n');
    const res = await withTimeout(p2, 1500, 'mcp 正常响应未 resolve');
    assert.deepEqual(res, { pong: true }, '正常响应结果不变');
    ac2.abort();
    await delay(30);
    assert.equal(writes.length, 1, '请求已结算后 abort 不得再发 notifications/cancelled（监听已摘除）');
  });

  await t('③ mcp.callTool 透传 signal：中止后 reject 且发 cancelled', async () => {
    const { c, writes } = fakeClient('calltool');
    const ac = new AbortController();
    const p = c.callTool('slow', { x: 1 }, { signal: ac.signal });
    const req = parsed(writes[0]);
    assert.equal(req.method, 'tools/call', 'callTool 仍发 tools/call');
    ac.abort();
    /** @type {any} */
    let err = null;
    try {
      await withTimeout(p, 1500, 'mcp callTool abort 后未在 1s 级 reject');
    } catch (e) {
      err = e;
    }
    assert.equal(err?.aborted, true, 'callTool 中止必须 reject aborted 错误');
    const cancel = parsed(writes[writes.length - 1]);
    assert.equal(cancel.method, 'notifications/cancelled', 'callTool 中止同样发 cancelled');
    assert.equal(cancel.params?.requestId, req.id, 'requestId 对应 tools/call 的 id');
  });
}

// ===========================================================================
// ④ createAgent + 假 provider：bash 工具调用期间外部 SIGINT（onSigint 回调）→ 工具被杀、回合返回
// ===========================================================================
{
  await t('④ createAgent：SIGINT 中止在途 bash → 1s 级返回 aborted 回合、进程被杀、不再发下一次请求', async () => {
    if (!POSIX) {
      skip('Windows 无 POSIX 进程组信号语义 —— createAgent SIGINT 杀在途 bash 进程组');
      return;
    }
    const work = tmpDir('agent-abort');
    const pidFile = path.join(work, 'bash.pid');
    const baseIo = createIO({ quiet: true });
    /** @type {any} */
    let sigintFn = null;
    const io = {
      ...baseIo,
      onSigint(/** @type {any} */ fn) {
        sigintFn = fn;
        return () => {
          if (sigintFn === fn) sigintFn = null;
        };
      },
    };
    let chatCalls = 0;
    const usage = { prompt_tokens: 1, completion_tokens: 1 };
    const provider = {
      async chat() {
        chatCalls += 1;
        if (chatCalls === 1) {
          return {
            text: '',
            reasoning: '',
            finish: 'tool_calls',
            usage,
            toolCalls: [
              {
                id: 'call_bash_1',
                type: 'function',
                function: { name: 'bash', arguments: JSON.stringify({ command: `echo $$ > ${shq(pidFile)}; sleep 30` }) },
              },
            ],
          };
        }
        return { text: '不应到达（停止后不得再发请求）', reasoning: '', finish: 'stop', usage, toolCalls: null };
      },
    };
    const agent = createAgent({
      provider,
      permission: createPermission('auto'),
      io,
      modelName: 'deepseek-v4-flash',
      workingDir: work,
      cfg: { permission: 'auto', autoCompact: false, maxRounds: 1, audit: false, ledger: false },
    });
    const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }];
    let pid = 0;
    try {
      const turn = agent.runTurn(messages);
      const started = await waitFor(() => fs.existsSync(pidFile), 5000);
      assert.equal(started, true, 'bash 工具应已启动（pid 文件出现）');
      pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
      assert.equal(alive(pid), true, '中止前 bash 进程应存活');
      assert.equal(typeof sigintFn, 'function', 'createAgent 必须注册 io.onSigint（SIGINT 路径）');
      const t0 = Date.now();
      sigintFn();
      /** @type {any} */
      let res;
      try {
        res = await withTimeout(turn, 2500, '外部 SIGINT 后回合未在 1s 级返回（in-flight bash 仍在跑）');
      } finally {
        killPid(pid);
      }
      const elapsed = Date.now() - t0;
      assert.equal(elapsed < 1500, true, `SIGINT 后回合应在 1s 级返回（实际 ${elapsed}ms）`);
      assert.equal(res.status, 'aborted', '回合结局必须是 aborted：' + JSON.stringify({ status: res.status, aborted: res.aborted }));
      assert.equal(res.aborted, true, '返回值 aborted 必须为 true');
      assert.equal(chatCalls, 1, '停止后不得再发下一次模型请求（chat 只应被调用 1 次）');
      const toolMsg = messages.find((m) => m.role === 'tool');
      assert.ok(toolMsg, '必须回填 tool 消息（保持 tool_call_id 配对）');
      const content = String(toolMsg.content);
      assert.match(content, /"aborted":true/, '工具结果必须可辨识（aborted:true）：' + content.slice(0, 200));
      assert.match(content, /"ok":false/, '被中止的工具结果 ok:false');
      const dead = await waitFor(() => !alive(pid), 500);
      assert.equal(dead, true, `SIGINT 后 bash 进程必须被杀（pid=${pid} 仍存活）`);
    } finally {
      if (pid) killPid(pid);
    }
  });
}

// ===========================================================================
// ⑤ 工具管线（runTool）：停止后不再 dispatch；MCP 收到实时 signal；aborted 失败可辨识
// ===========================================================================
{
  /** runTool 返回的既可能是结构化对象（dispatch 直接返回对象）也可能是 JSON 字符串（MCP 路径）。 */
  const asObj = (/** @type {any} */ v) => (typeof v === 'string' ? JSON.parse(v) : v);
  function mkPipeline(/** @type {any} */ over = {}) {
    const state = { toolMsTotal: 0, emptyRounds: 5, currentPack: null };
    let dispatchCount = 0;
    const events = /** @type {any[]} */ ([]);
    const pending = /** @type {any[]} */ ([]);
    const turnSigCounts = new Map();
    const turnToolCache = new Map();
    const turnProgress = { toolExecuted: 0, unproductive: 0, pendingTool: null, phase: '' };
    const pipe = makeToolPipeline({
      io: { renderToolDenied() {}, renderToolStart() {}, renderTool() {}, renderTodo() {} },
      hooks: { pre: async () => ({ decision: 'allow' }), post: () => ({ catch() {} }) },
      permission: { mode: 'auto', check: async () => true },
      mcp: over.mcp ?? null,
      cfg: { audit: false, permission: 'auto' },
      sessionRef: null,
      modelName: 'm',
      turnLedger: { permission() {}, toolCall() {}, toolResult() {} },
      constraints: { active: false },
      auditConstraint: async () => {},
      presetToolSet: null,
      activePresetName: '',
      turnProgress,
      turnSigCounts,
      toolStats: new Map(),
      deliverables: [],
      pendingToolMessages: pending,
      turnToolCache,
      toolCtx: over.toolCtx ?? {},
      emitEvent: (/** @type {string} */ type, /** @type {any} */ d) => events.push({ type, d }),
      markProgress: () => {},
      invalidateReadCache: () => {},
      safeParse: (/** @type {any} */ v) => v,
      dispatch: async (/** @type {any} */ name, /** @type {any} */ args, /** @type {any} */ ctx) => {
        dispatchCount += 1;
        if (over.dispatch) return over.dispatch(name, args, ctx);
        return { ok: true };
      },
      warnRenderToolFailure: () => {},
      toolFinishFailureEntry: () => ({}),
      parseToolArgs: (/** @type {any} */ raw) => {
        try {
          return { ok: true, args: JSON.parse(raw || '{}') };
        } catch {
          return { ok: false, deniedReason: 'bad', auditReason: 'bad', message: 'bad' };
        }
      },
      checkPreTool: () => null,
      checkPostTool: () => null,
      serializeToolResult: (/** @type {any} */ v) => JSON.stringify(v),
      toolResultMessage: (/** @type {any} */ s) => s,
      redactSecrets: (/** @type {any} */ s) => s,
      writeAuditAsync: async () => {},
      READONLY_TOOLS_SET: new Set(['read']),
      toolResultCap: 2000,
      addToolMs: (/** @type {number} */ v) => {
        state.toolMsTotal += v;
      },
      resetEmptyRounds: () => {
        state.emptyRounds = 0;
      },
      getCurrentPack: () => state.currentPack,
      setCurrentPack: (/** @type {any} */ v) => {
        state.currentPack = v;
      },
    });
    return { pipe, state, events, pending, getDispatchCount: () => dispatchCount };
  }

  await t('⑤ 停止已触发：runTool 不再 dispatch / 调 MCP，直接回可辨识 aborted 结果', async () => {
    const ac = new AbortController();
    ac.abort();
    const kernel = { cwd: baseHome, cfg: {}, getSignal: () => ac.signal };
    const toolCtx = makeToolCtx(kernel);
    let mcpCalls = 0;
    const { pipe, getDispatchCount } = mkPipeline({
      toolCtx,
      mcp: { call: async () => { mcpCalls += 1; return { ok: true }; } },
    });
    const prep = { tc: { id: 'c1' }, name: 'bash', args: { command: 'echo x' }, isMcp: false, idx: 0 };
    const raw = await pipe.runTool(prep);
    const res = JSON.parse(raw);
    assert.equal(res.ok, false, '停止后工具不得报成功');
    assert.equal(res.aborted, true, '停止后工具结果必须 aborted:true');
    assert.equal(getDispatchCount(), 0, '停止后不得再 dispatch（预中止工具不执行）');
    const prepMcp = { tc: { id: 'c2' }, name: 'mcp__s__t', args: {}, isMcp: true, idx: 0 };
    const rawMcp = await pipe.runTool(prepMcp);
    assert.equal(JSON.parse(rawMcp).aborted, true, '停止后 MCP 调用也直接 aborted');
    assert.equal(mcpCalls, 0, '停止后不得调用 mcp.call');
  });

  await t('⑤ runTool：dispatch 拿到带实时 signal 的 toolCtx；mcp.call 收到实时 signal', async () => {
    const ac = new AbortController();
    const kernel = { cwd: baseHome, cfg: {}, getSignal: () => ac.signal };
    const toolCtx = makeToolCtx(kernel);
    /** @type {any} */
    let seenSignal = null;
    /** @type {any} */
    let mcpOpts = null;
    const { pipe } = mkPipeline({
      toolCtx,
      dispatch: async (/** @type {any} */ _n, /** @type {any} */ _a, /** @type {any} */ ctx) => {
        seenSignal = ctx?.signal;
        return { ok: true };
      },
      mcp: {
        call: async (/** @type {any} */ _n, /** @type {any} */ _a, /** @type {any} */ opts) => {
          mcpOpts = opts;
          return { ok: true, output: 'mcp-ok' };
        },
      },
    });
    const raw = await pipe.runTool({ tc: { id: 'c3' }, name: 'read', args: {}, isMcp: false, idx: 0 });
    assert.equal(asObj(raw).ok, true, '正常 dispatch 成功');
    assert.equal(seenSignal, ac.signal, 'dispatch 路径拿到的 ctx.signal 必须是当前实时 signal');
    const rawMcp = await pipe.runTool({ tc: { id: 'c4' }, name: 'mcp__s__t', args: {}, isMcp: true, idx: 0 });
    assert.equal(asObj(rawMcp).ok, true, '正常 MCP 调用成功');
    assert.equal(mcpOpts?.signal, ac.signal, 'mcp.call 必须收到实时 signal（第三参）');
  });

  await t('⑤ runTool：MCP abort reject（aborted:true）在工具结果里保持可辨识', async () => {
    const ac = new AbortController();
    const kernel = { cwd: baseHome, cfg: {}, getSignal: () => ac.signal };
    const toolCtx = makeToolCtx(kernel);
    const { pipe } = mkPipeline({
      toolCtx,
      mcp: {
        call: async () => {
          const err = new Error('MCP [s] 请求已取消：tools/call');
          /** @type {any} */ (err).aborted = true;
          /** @type {any} */ (err).code = 'ABORT_ERR';
          throw err;
        },
      },
    });
    const raw = await pipe.runTool({ tc: { id: 'c5' }, name: 'mcp__s__t', args: {}, isMcp: true, idx: 0 });
    const res = asObj(raw);
    assert.equal(res.ok, false, 'MCP 中止必须失败');
    assert.equal(res.aborted, true, 'MCP 中止结果必须保留 aborted:true（不得被 catch 洗成普通错误）');
    assert.match(String(res.error), /取消/, '错误文案保留取消原因');
  });
}

// ===========================================================================
// ⑥ fs 读取/扫描循环 + fetch + git：中止尽早退出且可辨识
// ===========================================================================
{
  await t('⑥ fs 工具：预中止的 read/write/edit/ls/glob/grep 全部返回 aborted 且无副作用', async () => {
    const dir = tmpDir('fs-abort');
    fs.writeFileSync(path.join(dir, 'a.txt'), 'hello\nworld\n');
    const ac = new AbortController();
    ac.abort();
    const kernel = { cwd: dir, cfg: {}, getSignal: () => ac.signal };
    const read = await dispatch('read', { path: 'a.txt' }, kernel);
    assert.equal(read.aborted, true, '预中止 read 必须 aborted:true');
    assert.match(String(read.error), /已中止/, 'read 错误文案含已中止');
    const glob = await dispatch('glob', { pattern: '**/*.txt' }, kernel);
    assert.equal(glob.aborted, true, '预中止 glob 必须 aborted:true');
    const grep = await dispatch('grep', { pattern: 'hello' }, kernel);
    assert.equal(grep.aborted, true, '预中止 grep 必须 aborted:true');
    const ls = await dispatch('ls', { path: '.' }, kernel);
    assert.equal(ls.aborted, true, '预中止 ls 必须 aborted:true');
    const write = await dispatch('write', { path: 'new.txt', content: 'x' }, kernel);
    assert.equal(write.aborted, true, '预中止 write 必须 aborted:true');
    assert.equal(fs.existsSync(path.join(dir, 'new.txt')), false, '预中止 write 不得落盘');
    const edit = await dispatch('edit', { path: 'a.txt', old_string: 'hello', new_string: 'bye' }, kernel);
    assert.equal(edit.aborted, true, '预中止 edit 必须 aborted:true');
    assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'hello\nworld\n', '预中止 edit 不得改文件');
    // 正常路径（带未中止 signal）结果不变
    const ac2 = new AbortController();
    const k2 = { cwd: dir, cfg: {}, getSignal: () => ac2.signal };
    const okRead = await dispatch('read', { path: 'a.txt' }, k2);
    assert.equal(okRead.ok, true, '未中止的 read 正常成功');
    assert.match(String(okRead.output), /hello/, 'read 输出正常');
    const okGlob = await dispatch('glob', { pattern: '*.txt' }, k2);
    assert.equal(okGlob.ok, true, '未中止的 glob 正常成功');
    assert.match(String(okGlob.output), /a\.txt/, 'glob 输出正常');
    const okGrep = await dispatch('grep', { pattern: 'hello' }, k2);
    assert.equal(okGrep.ok, true, '未中止的 grep 正常成功');
    assert.match(String(okGrep.output), /a\.txt:1/, 'grep 命中正常');
  });

  await t('⑥ fetch：预中止不发请求（未发起抓取）；在途 abort 中断本地 hanging server（零外网）', async () => {
    const pre = new AbortController();
    pre.abort();
    const r = await runFetch({ url: 'http://example.com/' }, { signal: pre.signal });
    assert.equal(r.ok, false, '预中止 fetch 必须失败');
    assert.equal(r.aborted, true, '预中止 fetch 必须 aborted:true');
    assert.match(String(r.error), /未发起抓取/, '预中止不应走到真实抓取（文案：未发起抓取）');
    // 本机 hanging server：只发响应头/部分正文、永不结束
    const srv = http.createServer((req, res) => {
      // /silent：连响应头都不发（纯超时路径 → AbortError）；其余：发部分正文后挂住（在途 abort 路径）
      if (req.url === '/silent') return;
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.write('partial');
    });
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve(undefined)));
    const port = /** @type {any} */ (srv.address()).port;
    try {
      const ac = new AbortController();
      const t0 = Date.now();
      const p = safeFetchText(`http://127.0.0.1:${port}/`, { allowPrivate: true, timeoutMs: 15000, signal: ac.signal });
      await delay(150);
      ac.abort();
      const out = await withTimeout(p, 1500, 'safeFetchText 在途 abort 后未在 1s 级返回（请求未被中断）');
      const elapsed = Date.now() - t0;
      assert.equal(out.aborted, true, 'external signal abort 必须返回 aborted:true：' + JSON.stringify(out));
      assert.equal(elapsed < 1200, true, `在途 abort 应尽快返回（实际 ${elapsed}ms）`);
      assert.equal(/超时/.test(String(out.error)), false, '外部中止不得被误报为下载超时：' + String(out.error));
      // 正常超时口径不变（未触发外部 abort）：/silent 不发响应头 → 内部 timeout abort → 下载超时
      const timeoutOut = await safeFetchText(`http://127.0.0.1:${port}/silent`, { allowPrivate: true, timeoutMs: 250 });
      assert.match(String(timeoutOut.error), /下载超时/, '纯超时仍报下载超时（不回归）：' + JSON.stringify(timeoutOut));
      assert.equal(timeoutOut.aborted, undefined, '纯超时不得标 aborted');
    } finally {
      try {
        srv.closeAllConnections?.();
      } catch {}
      await new Promise((resolve) => srv.close(() => resolve(undefined)));
    }
  });

  await t('⑥ git：预中止不启动子进程；在途中止杀掉 git 子进程（POSIX 假 git）', async () => {
    const work = tmpDir('git-abort');
    const ac = new AbortController();
    ac.abort();
    const pre = await runGit({ command: 'status' }, { workingDir: work, cfg: {}, signal: ac.signal });
    assert.equal(pre.ok, false, '预中止 git 必须失败');
    assert.equal(pre.aborted, true, '预中止 git 必须 aborted:true');
    assert.match(String(pre.error), /未执行/, '预中止 git 文案说明未执行');
    if (!POSIX) {
      skip('Windows 无 POSIX 可执行脚本语义 —— git 在途中止杀子进程');
      return;
    }
    // 假 git：写 pid 后长时间睡眠；通过临时 PATH 让 execFileAsync('git') 命中它
    const bin = tmpDir('git-fakebin');
    const pidFile = path.join(work, 'git.pid');
    const fakeGit = path.join(bin, 'git');
    fs.writeFileSync(fakeGit, `#!/bin/sh\necho $$ > ${shq(pidFile)}\nsleep 30\n`, { mode: 0o755 });
    const oldPath = process.env.PATH || '';
    let pid = 0;
    try {
      process.env.PATH = bin + path.delimiter + oldPath;
      const ac2 = new AbortController();
      const p = runGit({ command: 'status' }, { workingDir: work, cfg: {}, signal: ac2.signal });
      const started = await waitFor(() => fs.existsSync(pidFile), 5000);
      assert.equal(started, true, '假 git 应已启动');
      pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
      assert.equal(alive(pid), true, '中止前假 git 进程应存活');
      const t0 = Date.now();
      ac2.abort();
      /** @type {any} */
      let res;
      try {
        res = await withTimeout(p, 1500, 'git 在途中止后未在 1s 级返回（execFile signal 未生效）');
      } finally {
        killPid(pid);
      }
      const elapsed = Date.now() - t0;
      assert.equal(elapsed < 1200, true, `git 中止应尽快返回（实际 ${elapsed}ms）`);
      assert.equal(res.ok, false, '中止的 git 调用必须失败');
      assert.equal(res.aborted, true, '中止的 git 调用必须 aborted:true：' + JSON.stringify(res));
      const dead = await waitFor(() => !alive(pid), 500);
      assert.equal(dead, true, '中止后 git 子进程必须被杀');
    } finally {
      process.env.PATH = oldPath;
      if (pid) killPid(pid);
    }
  });
}

// ===========================================================================
// ⑦ S-7：bwrap cwd 判定走 realpath（符号链接进 ~/.mingdao 不误判），失败保守回退
// ===========================================================================
{
  /** args 中是否存在 `--tmpfs <p>` 这一对。 */
  function hasTmpfs(/** @type {string[]} */ args, /** @type {string} */ p) {
    for (let i = 0; i < args.length - 1; i++) if (args[i] === '--tmpfs' && args[i + 1] === p) return true;
    return false;
  }
  function hasRoNull(/** @type {string[]} */ args, /** @type {string} */ p) {
    for (let i = 0; i < args.length - 2; i++) if (args[i] === '--ro-bind' && args[i + 1] === '/dev/null' && args[i + 2] === p) return true;
    return false;
  }

  await t('⑦ S-7 bwrap：cwd 经符号链接进 ~/.mingdao → 走 mdh 单文件遮蔽（不整目录 tmpfs 清空 cwd）', async () => {
    const rootDir = tmpDir('bwrap-mdh');
    const home = path.join(rootDir, 'home');
    const mdh = path.join(home, '.mingdao');
    fs.mkdirSync(path.join(mdh, 'work'), { recursive: true });
    fs.writeFileSync(path.join(mdh, 'credentials.json'), '{"secret":true}');
    fs.writeFileSync(path.join(mdh, 'work', 'a.txt'), 'x');
    const outside = path.join(rootDir, 'outside');
    fs.mkdirSync(outside, { recursive: true });

    // 直接位于 mdh 内：旧逻辑就正确（文件级遮蔽）
    const direct = buildBwrapArgs({ mode: 'safe', cwd: path.join(mdh, 'work'), command: 'pwd', home, mdhHome: mdh });
    assert.equal(hasTmpfs(direct, mdh), false, 'cwd 在 mdh 内时不得整目录 tmpfs mdh');
    assert.equal(hasRoNull(direct, path.join(mdh, 'credentials.json')), true, 'mdh 敏感单文件应 --ro-bind /dev/null');

    // 符号链接进 mdh：旧字符串前缀会判 false → 整目录 tmpfs；realpath 后必须走文件级遮蔽
    const linkIn = path.join(rootDir, 'link-to-mdh-work');
    const linkReady = makeRealSymlink(path.join(mdh, 'work'), linkIn, 'dir');
    if (!linkReady) {
      skip('本机不支持符号链接 —— ⑦ S-7 cwd 经符号链接进 ~/.mingdao 的 realpath 判定');
    } else {
      const viaLink = buildBwrapArgs({ mode: 'safe', cwd: linkIn, command: 'pwd', home, mdhHome: mdh });
      assert.equal(hasTmpfs(viaLink, mdh), false, 'S-7：cwd 经符号链接进 mdh 时不得整目录 tmpfs mdh（否则工作目录被清空）');
      assert.equal(hasRoNull(viaLink, path.join(mdh, 'credentials.json')), true, 'S-7：符号链接进 mdh 必须走 mdh 单文件遮蔽');

      // 反向对照：符号链接指向 mdh 之外 → 仍判不在 mdh 内（整目录遮蔽保留，realpath 不得过判）
      const linkOut = path.join(rootDir, 'link-to-outside');
      const outReady = makeRealSymlink(outside, linkOut, 'dir');
      if (outReady) {
        const viaOut = buildBwrapArgs({ mode: 'safe', cwd: linkOut, command: 'pwd', home, mdhHome: mdh });
        assert.equal(hasTmpfs(viaOut, mdh), true, 'cwd 经符号链接指向 mdh 之外时应保留整目录 tmpfs mdh（不得过度匹配）');
      } else {
        skip('本机不支持符号链接 —— ⑦ 反向对照（符号链接指向 mdh 之外）');
      }
    }

    // realpath 失败（cwd 不存在）：保守回退旧字符串前缀判定——字面在 mdh 内 → 仍文件级遮蔽
    const fallbackIn = buildBwrapArgs({ mode: 'safe', cwd: path.join(mdh, 'future-dir'), command: 'pwd', home, mdhHome: mdh });
    assert.equal(hasTmpfs(fallbackIn, mdh), false, 'cwd 不存在时回退旧前缀判定：字面在 mdh 内 → 不整目录 tmpfs');
    // 字面不在 mdh 内且不存在 → 旧前缀判定 false → 整目录遮蔽
    const fallbackOut = buildBwrapArgs({ mode: 'safe', cwd: path.join(rootDir, 'future-outside'), command: 'pwd', home, mdhHome: mdh });
    assert.equal(hasTmpfs(fallbackOut, mdh), true, 'cwd 不存在且字面不在 mdh 内 → 回退旧判定 → 整目录 tmpfs mdh');
  });
}

// 清理
for (const d of tmpDirs) {
  try {
    fs.rmSync(d, { recursive: true, force: true });
  } catch {}
}
try {
  fs.rmSync(baseHome, { recursive: true, force: true });
} catch {}

console.log(`\n${failed ? '❌' : '✅'} test/abort-tools.js：${passed} 项通过，${failed} 项失败`);
process.exit(failed ? 1 : 0);
