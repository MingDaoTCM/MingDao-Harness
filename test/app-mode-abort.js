// v0.14.0（审计 H-01）：Web 应用模式「停止生成」集成回归。
//
// 为什么必须有这一套：`app-mode-run.js` 创建了 appAbort 却从未注册 `entry.abortHandler`，
// `/api/abort` 只调 `entry.abortHandler` 与 `pendingAsk` → 应用模式下两者皆无，返回 stopped:0，
// 前端重试 3 次后「停止失败」，上游继续生成并计费。旧套件全部是「mock streamAppChat」或单次请求，
// 没有任何「运行中取消」的集成用例，H-01 因此漏网。
//
// 本套件用真实 `runWebServer` + 本地慢速 Anthropic SSE 桩（每 150ms 一帧、持续不结束）：
//   POST /api/chat {appMode:true} → 等到首段正文帧 → POST /api/abort {taskId}
//   断言：/api/abort 返回 stopped:1；上游连接被中止（signal.aborted）；SSE 在 1 秒内收到
//         done{aborted:true,status:'aborted',ok:false,note}；无 error 帧；任务表无 running（aborted）；
//         会话只保留 user（M-04：不写 assistant）；同一会话下一轮可立即发送并成功。
//
// 运行：node test/app-mode-abort.js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-appmode-abort-'));
const savedEnv = {
  MINGDAO_HOME: process.env.MINGDAO_HOME,
  MINGDAO_APP_BASEURL: process.env.MINGDAO_APP_BASEURL,
  MINGDAO_APP_LOCATION: process.env.MINGDAO_APP_LOCATION,
  DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY,
  MINGDAO_API_KEY: process.env.MINGDAO_API_KEY,
};
process.env.MINGDAO_HOME = home;
delete process.env.DEEPSEEK_API_KEY;
delete process.env.MINGDAO_API_KEY;
delete process.env.MINGDAO_APP_LOCATION;
fs.mkdirSync(path.join(home, 'sessions'), { recursive: true });

const S = await import(pathToFileURL(path.join(srcDir, 'session.js')).href);
const { saveConfig } = await import(pathToFileURL(path.join(srcDir, 'config.js')).href);
const { setStoredKey } = await import(pathToFileURL(path.join(srcDir, 'credentials.js')).href);
const { runWebServer } = await import(pathToFileURL(path.join(srcDir, 'web', 'server.js')).href);

let passed = 0;
/** @param {string} name */
const ok = (name) => {
  passed += 1;
  console.log(`  ✓ 应用模式停止[${name}]`);
};
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
const FAKE = (/** @type {string} */ p) => p + 'x'.repeat(24);

/** @param {() => any} fn @param {number} [ms] @param {string} [label] */
async function waitFor(fn, ms = 4000, label = '条件') {
  const started = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - started > ms) throw new Error(`等待超时：${label}`);
    await sleep(20);
  }
}

/** @param {Promise<any>} p @param {number} ms @param {string} label */
async function withTimeout(p, ms, label) {
  return Promise.race([
    p,
    sleep(ms).then(() => {
      throw new Error(`${label}（${ms}ms 内未完成）`);
    }),
  ]);
}

let upstreamAborted = false;
let appRequests = 0;
const stub = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    if (String(req.url || '') === '/approot/anthropic/v1/messages') {
      appRequests += 1;
      const slow = appRequests === 1;
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      /** @param {any} o */
      const ev = (o) => {
        try {
          if (!res.writableEnded && !res.destroyed) res.write(`event: ${o.type || 'message'}\ndata: ${JSON.stringify(o)}\n\n`);
        } catch {}
      };
      ev({ type: 'message_start', message: { usage: { input_tokens: 10 } } });
      ev({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
      if (!slow) {
        ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '第二轮回答' } });
        ev({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } });
        ev({ type: 'message_stop' });
        res.end();
        return;
      }
      // 慢 SSE：每 150ms 一帧，直到客户端中止或 50 帧后兜底结束。
      let n = 0;
      const timer = setInterval(() => {
        if (res.writableEnded || res.destroyed) {
          clearInterval(timer);
          return;
        }
        n += 1;
        ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: `片段${n}` } });
        if (n >= 50) {
          ev({ type: 'message_stop' });
          res.end();
          clearInterval(timer);
        }
      }, 150);
      res.on('close', () => {
        if (!res.writableEnded) upstreamAborted = true;
        clearInterval(timer);
      });
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{}');
  });
});
await new Promise((r) => stub.listen(0, '127.0.0.1', r));
const stubPort = /** @type {import('node:net').AddressInfo} */ (stub.address()).port;

saveConfig({
  provider: 'deepseek',
  model: 'deepseek-flash',
  permission: 'auto',
  contextBudget: 32000,
  appApi: { enabled: true, model: 'deepseek-flash', title: false, search: false, readUrl: true, safetyLevel: 'high' },
});
const put = setStoredKey('deepseek', FAKE('sk-test-abort-'));
assert.equal(put.ok, true, '写入 deepseek 测试密钥必须成功');
process.env.MINGDAO_APP_BASEURL = `http://127.0.0.1:${stubPort}/approot`;

const srv = await runWebServer({ host: '127.0.0.1', port: 0, authToken: null });
if (!srv.listening) await new Promise((r) => srv.once('listening', r));
const base = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (srv.address()).port}`;

/**
 * 发起一轮 chat 并后台读取 SSE 帧。返回实时帧数组与「读到 EOF」的 promise。
 * @param {any} body
 */
function startChat(body) {
  /** @type {any[]} */
  const frames = [];
  const state = /** @type {{taskId: string|null}} */ ({ taskId: null });
  const donePromise = (async () => {
    const resp = await fetch(base + '/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
    assert.equal(resp.status, 200, 'chat 必须返回 200（SSE）');
    const reader = /** @type {any} */ (resp.body).getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl = buf.indexOf('\n');
      while (nl >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line.startsWith('data:')) {
          try {
            const frame = JSON.parse(line.slice(5));
            frames.push(frame);
            if (frame.taskId && !state.taskId) state.taskId = String(frame.taskId);
          } catch {}
        }
        nl = buf.indexOf('\n');
      }
    }
    return frames;
  })();
  return { frames, state, donePromise };
}

try {
  // =========================================================================
  // ① 停止生成：/api/abort 必须真正中止上游并收尾
  // =========================================================================
  const first = startChat({ message: '慢问题', appMode: true });
  const taskId = await waitFor(() => first.state.taskId, 5000, '收到 taskId');
  assert.ok(taskId, 'chat 首帧必须带 taskId');
  await waitFor(() => first.frames.some((f) => f.type === 'text'), 6000, '收到首段应用模式正文帧（确认上游在流式输出）');
  await sleep(80);
  const t0 = Date.now();
  const abortResp = await fetch(base + '/api/abort', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ taskId }),
  });
  const abortJson = await abortResp.json();
  assert.equal(abortResp.status, 200, '/api/abort 必须返回 200');
  assert.equal(abortJson.stopped, 1, '/api/abort 必须返回 stopped:1（应用模式取消器已注册，H-01）');
  assert.equal(abortJson.found, true, '/api/abort 必须找到运行中的应用模式任务');
  ok('/api/abort 返回 stopped:1（应用模式 entry.abortHandler 已注册）');

  const frames = await withTimeout(first.donePromise, 3000, '停止后 SSE 收尾');
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 1000, `取消后 SSE 必须在 1 秒内结束（实际 ${elapsed}ms）`);
  ok(`取消后 SSE 在 1 秒内结束（实测 ${elapsed}ms）`);

  await waitFor(() => upstreamAborted, 1500, '上游连接被中止（取消传到 fetch signal）');
  ok('上游 signal.aborted===true（连接被中止，不再继续生成计费）');

  const doneFrames = frames.filter((f) => f.type === 'done');
  assert.ok(doneFrames.length >= 1, '停止后必须发 done 帧收尾');
  const done = doneFrames[doneFrames.length - 1];
  assert.equal(done.aborted, true, 'done 帧必须带 aborted:true（H-01）');
  assert.equal(done.status, 'aborted', 'done 帧 status 必须为 aborted（H-01）');
  assert.equal(done.ok, false, '停止的 done.ok 必须为 false');
  assert.match(String(done.note || ''), /已停止/, 'done.note 必须说明已停止本轮生成');
  assert.equal(frames.some((f) => f.type === 'error'), false, '用户停止不得写失败提示（不发 error 帧）');
  ok('SSE 收到 done{aborted:true,status:"aborted",ok:false,note}，且无 error 帧');

  // 任务表：不再有 running 任务，该任务终态为 aborted（H-01 / 并发槽释放）
  await waitFor(
    async () => {
      const j = await (await fetch(base + '/api/tasks')).json();
      return j.running === 0;
    },
    2000,
    '任务表无 running 任务',
  );
  const tasksJson = await (await fetch(base + '/api/tasks')).json();
  const taskEntry = (tasksJson.tasks || []).find((/** @type {any} */ t) => t.id === taskId);
  assert.ok(taskEntry, '任务表应保留该任务条目（终态）');
  assert.equal(taskEntry.status, 'aborted', '任务表该任务终态必须为 aborted（不再 running）');
  assert.equal(tasksJson.running, 0, '停止后不得残留 running 任务（占并发槽）');
  ok('任务表：running=0、该任务终态 aborted（并发槽已释放）');

  // 会话：user 已在发请求前落盘（M-04），停止不写 assistant、不写失败提示
  const sessName = String(done.session || '');
  assert.ok(sessName.endsWith('.jsonl'), 'aborted done 帧必须带 session 名');
  const sessFile = path.join(home, 'sessions', sessName);
  await waitFor(() => fs.existsSync(sessFile), 1500, 'user 消息已落盘');
  const afterAbort = S.loadSession(sessFile).messages;
  assert.deepEqual(afterAbort.map((m) => m.role), ['user'], '停止后会話只保留 user 消息（不写 assistant 正文，M-04）');
  assert.equal(afterAbort[0].content, '慢问题', '停止后保留本轮 user 问题原文');
  assert.equal(JSON.stringify(afterAbort).includes('片段'), false, '已流出的片段不得落盘为 assistant');
  ok('停止后会话只保留 user 消息（不写 assistant / 不写失败正文）');

  // =========================================================================
  // ② 停止后同一会话下一轮可立即发送并成功（claim 已释放）
  // =========================================================================
  const second = startChat({ message: '第二轮问题', appMode: true, file: sessName });
  const frames2 = await withTimeout(second.donePromise, 5000, '第二轮 SSE 收尾');
  const done2 = frames2.find((f) => f.type === 'done');
  assert.ok(done2 && done2.ok === true, '停止后同一会话下一轮必须可发并成功（会话 claim 已释放）');
  assert.equal(done2.text, '第二轮回答', '下一轮正文正常返回');
  await waitFor(
    () => S.loadSession(sessFile).messages.some((m) => m.role === 'assistant'),
    1500,
    '下一轮 assistant 落盘',
  );
  const finalMsgs = S.loadSession(sessFile).messages;
  assert.equal(finalMsgs.filter((m) => m.role === 'assistant').length, 1, '下一轮成功只追加 1 条 assistant');
  assert.equal(JSON.stringify(finalMsgs).includes('第二轮回答'), true, '下一轮 assistant 正文已落盘');
  ok('停止后下一轮可发（done.ok:true）；会话 = 上轮 user + 本轮 user + assistant');

  console.log(`\n✅ test/app-mode-abort.js：${passed} 项通过（真实 HTTP + 慢 SSE：/api/abort stopped:1 / 上游中止 / 1s 收尾 / 任务表清空 / 下一轮可发）`);
} finally {
  delete process.env.MINGDAO_APP_BASEURL;
  await new Promise((r) => srv.close(r));
  await new Promise((r) => stub.close(r));
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    fs.rmSync(home, { recursive: true, force: true });
  } catch {}
}
