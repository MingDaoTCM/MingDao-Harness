// Web 请求路径异步 IO / 事件批量落盘回归套件（v0.13.2 报告1 M-14）。
//
// 审计缺陷：Web 请求路径同步全量读会话（/api/chat 的 loadSession → readFileSync）、事件落盘
// 每条一次锁 + fsync + 回读、异步锁被同步调用穿透。本套件把修复钉死在三层：
//   ① 事件批量（appendEvents）：N 条事件 → 一次锁 / 一次 fsync / 一次 append / 一次回读；
//      崩溃安全（torn 尾行补换行、整批校验全有或全无、seq 锁内连续分配、并发不重号）；
//      appendMessages 双写与 repairEventLog 闭合事件也改批量（次数用 fs 注入计数实测）；
//   ② 真异步读（loadSessionAsync / readEventsAsync / readLastEventSeqAsync / readAfterAsync /
//      repairEventLogAsync）：与同步版逐项等价；用 fs 注入计数证明 async 路径不碰 readFileSync；
//      注入 400ms 慢读时 40ms 心跳照常（对照组同步 loadSession 心跳必须为 0）；
//   ③ 锁争用：真子进程持事件追加锁，appendEventsAsync 等待期间 50ms 心跳照常、释放后成功；
//      对照组同步 appendEvents 等同一把锁时心跳为 0；/api/chat、/api/session、/api/events
//      的源码绊线钉住请求路径必须 await 异步入口。
//
// 运行：node test/web-async-io.js（不依赖网络；跨进程锁争用 + 慢读注入，约 4s）

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const E = await import(pathToFileURL(path.join(srcDir, 'session-events.js')).href);
const S = await import(pathToFileURL(path.join(srcDir, 'session.js')).href);
const Routes = await import(pathToFileURL(path.join(srcDir, 'web', 'routes', 'domains', 'sessions.js')).href);

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-web-async-io-'));
process.env.MINGDAO_HOME = path.join(base, 'home');
fs.mkdirSync(path.join(process.env.MINGDAO_HOME, 'sessions'), { recursive: true });
// 回滚开关/事件源环境变量不得污染本套件（测试机可能带 MINGDAO_EVENT_LOG=0）。
delete process.env.MINGDAO_EVENT_SOURCE;
delete process.env.MINGDAO_EVENT_LOG;
delete process.env.MINGDAO_EVENT_SOURCE;

let passed = 0;
/** @param {string} name */
const ok = (name) => {
  passed += 1;
  console.log(`  ✓ ${name}`);
};
const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * fs 注入计数：记录每个文件路径上的锁获取（openSync 'wx' 且以 .lock 结尾）、fsync、append、
 * 同步 readFileSync、异步 promises.readFile、以及 readSync（回读计数）。
 * 用真实 fd→path 映射把 fsyncSync 归到文件上（appendFilePrivateSync 用 openSync('r+') 取 fd）。
 */
function makeFsSpy() {
  const counts = { lock: new Map(), fsync: new Map(), append: new Map(), syncReadFile: new Map(), asyncReadFile: new Map(), readSync: new Map() };
  /** @type {Map<number, string>} */
  const fdPath = new Map();
  const real = {
    openSync: fs.openSync,
    closeSync: fs.closeSync,
    fsyncSync: fs.fsyncSync,
    appendFileSync: fs.appendFileSync,
    readFileSync: fs.readFileSync,
    readSync: fs.readSync,
    asyncReadFile: fs.promises.readFile,
  };
  /** @param {Map<string, number>} m @param {string} k */
  const bump = (m, k) => m.set(k, (m.get(k) || 0) + 1);
  fs.openSync = /** @type {any} */ (
    function (/** @type {any} */ p, /** @type {any} */ flags, ...rest) {
      const fd = real.openSync.call(fs, p, flags, ...rest);
      const sp = path.resolve(String(p));
      fdPath.set(fd, sp);
      if (String(flags) === 'wx' && sp.endsWith('.lock')) bump(counts.lock, sp);
      return fd;
    }
  );
  fs.closeSync = /** @type {any} */ (
    function (/** @type {any} */ fd) {
      fdPath.delete(fd);
      return real.closeSync.call(fs, fd);
    }
  );
  fs.fsyncSync = /** @type {any} */ (
    function (/** @type {any} */ fd) {
      bump(counts.fsync, fdPath.get(fd) || '?');
      return real.fsyncSync.call(fs, fd);
    }
  );
  fs.appendFileSync = /** @type {any} */ (
    function (/** @type {any} */ p, ...rest) {
      bump(counts.append, path.resolve(String(p)));
      return real.appendFileSync.call(fs, p, ...rest);
    }
  );
  fs.readFileSync = /** @type {any} */ (
    function (/** @type {any} */ p, ...rest) {
      bump(counts.syncReadFile, path.resolve(String(p)));
      return real.readFileSync.call(fs, p, ...rest);
    }
  );
  fs.readSync = /** @type {any} */ (
    function (/** @type {any} */ fd, ...rest) {
      bump(counts.readSync, fdPath.get(fd) || '?');
      return real.readSync.call(fs, fd, ...rest);
    }
  );
  fs.promises.readFile = /** @type {any} */ (
    async function (/** @type {any} */ p, ...rest) {
      bump(counts.asyncReadFile, path.resolve(String(p)));
      return real.asyncReadFile.apply(fs.promises, [p, ...rest]);
    }
  );
  return {
    /** @param {string} m @param {string} p */
    get: (m, p) => counts[m].get(path.resolve(p)) || 0,
    restore() {
      fs.openSync = real.openSync;
      fs.closeSync = real.closeSync;
      fs.fsyncSync = real.fsyncSync;
      fs.appendFileSync = real.appendFileSync;
      fs.readFileSync = real.readFileSync;
      fs.readSync = real.readSync;
      fs.promises.readFile = real.asyncReadFile;
    },
  };
}

/** 起一个持锁子进程：O_EXCL 建锁 → 写 {pid,at} → stdout locked → holdMs 后 unlink。 */
const HOLDER_SRC = [
  "import fs from 'node:fs';",
  "const lock = process.argv[2];",
  "const holdMs = Number(process.argv[3]);",
  "const fd = fs.openSync(lock, 'wx');",
  "fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }));",
  "fs.closeSync(fd);",
  "process.stdout.write('locked\\n');",
  "setTimeout(() => { try { fs.unlinkSync(lock); } catch {} process.exit(0); }, holdMs);",
].join('\n');

/** @param {string} lockPath @param {number} holdMs */
function startHolder(lockPath, holdMs) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const script = path.join(base, `holder-${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(script, HOLDER_SRC);
  const child = spawn(process.execPath, [script, lockPath, String(holdMs)], { stdio: ['ignore', 'pipe', 'pipe'] });
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`持锁子进程未就绪（${lockPath}）`)), 8000);
    child.stdout.once('data', () => {
      clearTimeout(timer);
      resolve(undefined);
    });
    child.once('error', reject);
  });
  const done = new Promise((resolve) => child.on('close', resolve));
  return { ready, done, child };
}

/** 等待文件出现（持锁子进程写 stdout 与真正建锁之间没有别的同步点，再兜一层轮询）。 */
async function waitForFile(/** @type {string} */ file, /** @type {number} */ timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(file)) return true;
    await sleep(5);
  }
  return false;
}

/** 一份可重放的样例消息（4 条，含 tool 调用）。 */
function sampleMessages() {
  return [
    { role: 'user', content: '批写测试' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: 'result' },
    { role: 'assistant', content: '完成' },
  ];
}

// ===========================================================================
// ① appendEvents：N 条事件 → 一次锁 / 一次 fsync / 一次 append / 一次回读
// ===========================================================================
{
  const dir = path.join(base, 'batch');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'batch.events.ndjson');
  const N = 12;
  const events = Array.from({ length: N }, (_, i) => ({
    type: 'message.append',
    data: { message: { role: i % 2 ? 'assistant' : 'user', content: `m${i}` } },
    at: 1700000000000 + i,
  }));
  const spy = makeFsSpy();
  let r;
  try {
    r = E.appendEvents(file, events);
  } finally {
    spy.restore();
  }
  assert.equal(r.ok, true, `批量追加必须成功：${r.error}`);
  assert.equal(spy.get('lock', `${file}.lock`), 1, 'N 条事件只取一次追加锁（批量追加）');
  assert.equal(spy.get('fsync', file), 1, 'N 条事件只 fsync 一次（整批一次 fsync）');
  assert.equal(spy.get('append', file), 1, 'N 条事件只 append 一次（整批一次 write）');
  assert.equal(spy.get('readSync', file), 1, 'N 条事件只回读一次（写后逐字节校验）');
  assert.deepEqual(r.seqs, Array.from({ length: N }, (_, i) => i + 1), '批量追加必须一次分配连续 seq（1..N，无洞无重号）');
  assert.equal(r.firstSeq, 1, 'appendEvents 必须返回 firstSeq=1');
  assert.equal(r.lastSeq, N, 'appendEvents 必须返回 lastSeq=N');
  const read = E.readEvents(file);
  assert.equal(read.ok, true, '批量追加后必须能读回事件');
  assert.equal(read.events.length, N, '批量追加后必须能读回 N 条事件');
  assert.deepEqual(read.events.map((e) => e.seq), r.seqs, '批量追加读回 seq 必须与返回的 seqs 一致');
  assert.deepEqual(read.events.map((e) => e.time), events.map((e) => e.at), '批量追加的每条 at 必须原样保留');
  ok('① appendEvents：N 条事件一次锁 / 一次 fsync / 一次 append / 一次回读，seq 连续');
}

// ② 对照：逐条 appendEvent 仍是 N 次锁 / N 次 fsync（证明断言能区分批量与逐条）
{
  const dir = path.join(base, 'singles');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'singles.events.ndjson');
  const N = 6;
  const spy = makeFsSpy();
  try {
    for (let i = 0; i < N; i += 1) {
      const r = E.appendEvent(file, { type: 'turn.start', data: { i }, at: 1700000000000 + i });
      assert.equal(r.ok, true, `逐条 appendEvent 必须成功：${r.error}`);
    }
  } finally {
    spy.restore();
  }
  assert.equal(spy.get('lock', `${file}.lock`), N, '对照：逐条 appendEvent 取 N 次锁');
  assert.equal(spy.get('fsync', file), N, '对照：逐条 appendEvent fsync N 次');
  ok('② 对照：逐条 appendEvent 仍是 N 次锁/N 次 fsync（批量路径确实把次数降到 1）');
}

// ===========================================================================
// ③④ 批量 vs 逐条等价；重放与消息数组等价
// ===========================================================================
{
  const dir = path.join(base, 'equiv');
  fs.mkdirSync(dir, { recursive: true });
  const a = path.join(dir, 'batch.events.ndjson');
  const b = path.join(dir, 'single.events.ndjson');
  const msgs = sampleMessages();
  const events = msgs.map((m, i) => ({ type: 'message.append', data: { message: m }, at: 1700000001000 + i }));
  assert.equal(E.appendEvents(a, events).ok, true, '批量写入必须成功');
  for (const ev of events) assert.equal(E.appendEvent(b, ev).ok, true, '逐条写入必须成功');
  assert.deepEqual(E.readEvents(a).events, E.readEvents(b).events, '批量追加与逐条 appendEvent 读回必须逐条等价');
  ok('③ 批量追加 vs 逐条 appendEvent：读回逐条等价（seq/time/type/data）');
}
{
  const file = path.join(base, 'replay.events.ndjson');
  const msgs = sampleMessages();
  // 消息里带 ts（appendMessages 的归一化点）才能与重放逐字段对齐。
  for (const m of msgs) m.ts = '2026-01-01T00:00:00.000Z';
  const batch = [
    { type: 'session.start', data: { session: 'replay.jsonl', format: E.EVENT_LOG_FORMAT } },
    ...msgs.map((m) => ({ type: 'message.append', data: { message: m } })),
  ];
  const r = E.appendEvents(file, batch);
  assert.equal(r.ok, true, 'session.start + message.append 批次必须成功');
  assert.deepEqual(E.replayToMessages(E.readEvents(file).events), msgs, '批量追加的 message.append 重放必须与消息数组逐条等价');
  ok('④ 批量追加的 message.append 重放与消息数组等价（replayToMessages）');
}

// ===========================================================================
// ⑤ 整批校验全有或全无：非法 type / scope 拒绝整批且文件零改动
// ===========================================================================
{
  const file = path.join(base, 'validate.events.ndjson');
  assert.equal(E.appendEvents(file, [{ type: 'turn.start', data: {} }]).ok, true, '夹具写入必须成功');
  const before = fs.readFileSync(file);
  const bad = E.appendEvents(file, [
    { type: 'turn.end', data: { status: 'done' } },
    { type: 'not.a.type', data: {} },
    { type: 'turn.start', data: {} },
  ]);
  assert.equal(bad.ok, false, '批次中非法 type 必须整批拒绝（ok:false）');
  assert.ok(String(bad.error).includes('未知事件类型') && String(bad.error).includes('第 2 条'), '整批拒绝必须说明非法类型与位置');
  assert.equal(fs.readFileSync(file).equals(before), true, '整批拒绝时事件文件一个字节都不得改变（全有或全无）');
  const badScope = E.appendEvents(file, [{ type: 'turn.end', data: {} }, { type: 'turn.start', data: {}, scope: 'bogus' }]);
  assert.equal(badScope.ok, false, '批次中非法 scope 必须整批拒绝（ok:false）');
  assert.equal(fs.readFileSync(file).equals(before), true, '非法 scope 同样不得留下半批写入');
  ok('⑤ 整批校验全有或全无：非法 type/scope 拒绝整批且文件零改动');
}

// ⑥ 空批次是零 IO 的 no-op；非数组返回 ok:false 不抛
{
  const file = path.join(base, 'empty.events.ndjson');
  const spy = makeFsSpy();
  let r;
  let bad;
  try {
    r = E.appendEvents(file, []);
    bad = E.appendEvents(file, null);
  } finally {
    spy.restore();
  }
  assert.equal(r.ok, true, '空批次必须 ok:true');
  assert.deepEqual(r.seqs, [], '空批次 seqs 必须为空数组');
  assert.equal(spy.get('lock', `${file}.lock`), 0, '空批次不得取锁');
  assert.equal(spy.get('fsync', file), 0, '空批次不得 fsync');
  assert.equal(fs.existsSync(file), false, '空批次不得创建事件文件');
  assert.equal(bad.ok, false, '非数组批次必须返回 ok:false');
  ok('⑥ 空批次是零 IO 的 no-op；非数组返回 ok:false 不抛');
}

// ===========================================================================
// ⑦ torn 尾行：先补换行再批量追加，新事件独立成行、seq 接续、坏行 skipped 可见
// ===========================================================================
{
  const file = path.join(base, 'torn-batch.events.ndjson');
  fs.writeFileSync(file, JSON.stringify({ seq: 1, time: 1, type: 'turn.start', data: {} }) + '\n{"seq":2,"type":"turn.');
  const r = E.appendEvents(file, [{ type: 'turn.end', data: { status: 'done' }, at: 2 }, { type: 'turn.start', data: {}, at: 3 }]);
  assert.equal(r.ok, true, `torn 尾行后批量追加必须成功：${r.error}`);
  assert.deepEqual(r.seqs, [2, 3], 'torn 尾行之后的批量 seq 必须接在最后一条可解析事件之后');
  const read = E.readEvents(file);
  assert.equal(read.skipped, 1, 'torn 行仍被跳过并计数');
  assert.deepEqual(read.events.map((e) => e.seq), [1, 2, 3], '新事件必须独立成行、seq 接续');
  ok('⑦ torn 尾行：先补换行再批量追加，新事件独立成行、seq 接续、坏行 skipped 可见');
}

// ===========================================================================
// ⑧⑨ appendMessages 双写批量：N 条消息 → 一次事件锁 / 一次事件 fsync
// ===========================================================================
{
  const file = path.join(base, 'doublewrite-batch.jsonl');
  const msgs = sampleMessages();
  const spy = makeFsSpy();
  let read;
  try {
    S.appendMessages(file, msgs);
    read = E.readEvents(E.eventFileFor(file));
  } finally {
    spy.restore();
  }
  const ef = E.eventFileFor(file);
  assert.equal(spy.get('lock', `${ef}.lock`), 1, 'appendMessages N 条消息双写只取一次事件追加锁');
  assert.equal(spy.get('fsync', ef), 1, 'appendMessages N 条消息双写只 fsync 一次事件日志');
  assert.equal(spy.get('append', ef), 1, 'appendMessages N 条消息双写只 append 一次事件日志');
  assert.equal(spy.get('lock', `${file}.lock`), 1, 'appendMessages 会话文件本身仍只取一次会话锁');
  assert.equal(read.ok, true, '双写后事件日志必须可读');
  assert.deepEqual(
    read.events.map((e) => e.type),
    ['session.start', ...msgs.map(() => 'message.append')],
    '首次双写必须一批写入 session.start + 每条消息一条 message.append'
  );
  assert.deepEqual(E.replayToMessages(read.events), msgs, '双写批量后事件重放必须与消息数组逐条等价');
  ok('⑧ appendMessages 双写批量：N 条消息一次事件锁/一次 fsync，session.start+message.append 且重放等价');
}
{
  const file = path.join(base, 'doublewrite-existing.jsonl');
  S.appendMessages(file, [{ role: 'user', content: 'first' }]);
  const ef = E.eventFileFor(file);
  const more = sampleMessages();
  const spy = makeFsSpy();
  let read;
  try {
    S.appendMessages(file, more);
    read = E.readEvents(ef);
  } finally {
    spy.restore();
  }
  assert.equal(spy.get('lock', `${ef}.lock`), 1, '已有事件文件时 appendMessages 仍只取一次事件锁');
  assert.equal(spy.get('fsync', ef), 1, '已有事件文件时 appendMessages 只 fsync 一次事件日志');
  assert.equal(read.events.filter((e) => e.type === 'session.start').length, 1, '已有事件文件时不得重复写 session.start');
  assert.equal(read.events.length, 1 + 1 + more.length, '已有事件文件时事件总数必须 = session.start + 首条 + 本批 N 条');
  ok('⑨ 已有事件文件：再次 appendMessages 仍一次锁，且不重复 session.start');
}

// ===========================================================================
// ⑩ repairEventLog 闭合事件批量写：N 个 closer → 一次锁 / 一次 fsync
// ===========================================================================
{
  const file = path.join(base, 'repair-batch.events.ndjson');
  assert.equal(E.appendEvent(file, { type: 'tool.start', data: { callId: 'c1', name: 'bash' } }).ok, true, '夹具 tool.start 必须成功');
  assert.equal(E.appendEvent(file, { type: 'turn.start', data: {} }).ok, true, '夹具 turn.start 必须成功');
  const spy = makeFsSpy();
  let r;
  try {
    r = E.repairEventLog(file, { reason: '批量修补测试' });
  } finally {
    spy.restore();
  }
  assert.equal(r.ok, true, `repairEventLog 必须成功：${r.error}`);
  assert.equal(r.repaired, 2, '两条悬空（tool + turn）必须恰好补两条闭合事件');
  assert.equal(spy.get('lock', `${file}.lock`), 1, 'N 个闭合事件修补只取一次追加锁（批量修补）');
  assert.equal(spy.get('fsync', file), 1, 'N 个闭合事件修补只 fsync 一次（批量修补）');
  const read = E.readEvents(file);
  assert.deepEqual(read.events.map((e) => e.seq), [1, 2, 3, 4], '修补后 seq 必须 1..4 连续');
  assert.deepEqual(read.events.map((e) => e.type), ['tool.start', 'turn.start', 'tool.end', 'turn.end'], '修补顺序必须是 tool.end → turn.end');
  ok('⑩ repairEventLog 闭合事件批量写：N 个 closer 一次锁/一次 fsync，seq 连续、顺序正确');
}

// ⑪ repairEventLogAsync 与同步版等价（同 seq/type/data/数量）
{
  const dir = path.join(base, 'repair-async');
  fs.mkdirSync(dir, { recursive: true });
  const a = path.join(dir, 'sync.events.ndjson');
  const b = path.join(dir, 'async.events.ndjson');
  for (const f of [a, b]) {
    E.appendEvent(f, { type: 'tool.start', data: { callId: 'c9', name: 'read' } });
    E.appendEvent(f, { type: 'turn.start', data: { n: 1 } });
  }
  const ra = E.repairEventLog(a, { reason: '等价测试' });
  const rb = await E.repairEventLogAsync(b, { reason: '等价测试' });
  assert.equal(rb.ok, true, `repairEventLogAsync 必须成功：${rb.error}`);
  assert.equal(rb.repaired, ra.repaired, 'repairEventLogAsync 的 repaired 必须与同步版一致');
  const shape = (/** @type {any} */ f) =>
    E.readEvents(f).events.map((/** @type {any} */ e) => ({ seq: e.seq, type: e.type, data: e.data }));
  assert.deepEqual(shape(b), shape(a), 'repairEventLogAsync 与同步版必须补出同样的 seq/type/data');
  assert.equal(E.repairEventLogAsync(b, { reason: '等价测试' }) instanceof Promise, true, 'repairEventLogAsync 必须返回 Promise');
  const again = await E.repairEventLogAsync(b, { reason: '等价测试' });
  assert.equal(again.repaired, 0, 'repairEventLogAsync 第二次必须幂等（repaired:0）');
  ok('⑪ repairEventLogAsync 与同步版等价（seq/type/data/数量），第二次幂等');
}

// ===========================================================================
// ⑫ readEventsAsync / readAfterAsync / readLastEventSeqAsync 与同步版逐项等价
// ===========================================================================
{
  const file = path.join(base, 'read-async.events.ndjson');
  for (let i = 0; i < 4; i += 1) E.appendEvent(file, { type: 'step.start', data: { i }, at: 1700000002000 + i });
  // 追加一条未知 type 与一条 torn 行（读侧应当跳过并计数）
  fs.appendFileSync(file, JSON.stringify({ seq: 5, time: 9, type: 'future.event', data: {} }) + '\n');
  fs.appendFileSync(file, '{"seq":6,"type":"turn.end","data":');
  for (const after of [0, 2, 4, 999, -3, 'x']) {
    assert.deepEqual(await E.readAfterAsync(file, after), E.readAfter(file, after), `readAfterAsync(${JSON.stringify(after)}) 与 readAfter 必须逐项等价`);
  }
  assert.deepEqual(await E.readLastEventSeqAsync(file), E.readLastEventSeq(file), 'readLastEventSeqAsync 与 readLastEventSeq 必须逐项等价');
  assert.deepEqual(await E.readEventsAsync(file), E.readEvents(file), 'readEventsAsync 与 readEvents 必须逐项等价（含 torn/未知类型/skipped）');
  const missing = path.join(base, 'no-such.events.ndjson');
  assert.deepEqual(await E.readEventsAsync(missing), E.readEvents(missing), '事件文件不存在：异步与同步都必须返回空流（旧会话正常形态）');
  assert.deepEqual(await E.readAfterAsync(missing, 0), E.readAfter(missing, 0), '事件文件不存在：readAfterAsync 与同步必须一致');
  ok('⑫ readEventsAsync / readAfterAsync / readLastEventSeqAsync 与同步版逐项等价（含 torn/未知类型/游标/缺失文件）');
}

// ⑬ 末条事件 >64KB：异步尾窗探测与同步版一致（读放大修复保留，不整份读）
{
  const file = path.join(base, 'huge-tail.events.ndjson');
  const r = E.appendEvents(file, [
    { type: 'turn.start', data: {}, at: 1 },
    { type: 'message.append', data: { message: { role: 'assistant', content: 'x'.repeat(70 * 1024) } }, at: 2 },
  ]);
  assert.equal(r.ok, true, '大事件批量写入必须成功');
  const syncR = E.readLastEventSeq(file);
  const asyncR = await E.readLastEventSeqAsync(file);
  assert.equal(syncR.lastSeq, 2, '大事件尾窗：同步版必须取到 seq=2');
  assert.deepEqual(asyncR, syncR, '大事件尾窗：readLastEventSeqAsync 必须与同步版一致（尾窗增长，读放大修复保留）');
  const viaAfter = await E.readAfterAsync(file, 1);
  assert.deepEqual(viaAfter.events.map((e) => e.seq), [2], 'readAfterAsync 必须从大事件尾窗后正确取到 seq=2');
  ok('⑬ 末条事件 >64KB：异步尾窗探测与同步版一致（不整份读、仍取到正确 lastSeq）');
}

// ===========================================================================
// ⑭ loadSessionAsync 与 loadSession 逐项等价：有事件侧车 / 无侧车 / 坏行 / eventSource=messages
// ===========================================================================
{
  const dir = path.join(base, 'load-equiv');
  fs.mkdirSync(dir, { recursive: true });
  const withEvents = path.join(dir, 'with-events.jsonl');
  S.appendMessages(withEvents, sampleMessages());
  const noSidecar = path.join(dir, 'no-sidecar.jsonl');
  fs.writeFileSync(noSidecar, sampleMessages().map((m) => JSON.stringify(m)).join('\n') + '\n');
  const corrupt = path.join(dir, 'corrupt.jsonl');
  fs.writeFileSync(
    corrupt,
    [JSON.stringify({ role: 'user', content: 'u1' }), '{not-json', JSON.stringify({ role: 'assistant', content: 'a1' })].join('\n') + '\n'
  );
  const cases = [
    ['有事件侧车（默认 events）', withEvents, null],
    ['无事件侧车（旧会话）', noSidecar, null],
    ['消息文件含坏行', corrupt, null],
    ['eventSource=messages', withEvents, { eventSource: 'messages' }],
    ['事件修补开关关闭 eventLog=false', withEvents, { eventLog: false }],
  ];
  for (const [label, file, cfg] of cases) {
    const syncR = S.loadSession(file, cfg);
    const asyncR = await S.loadSessionAsync(file, cfg);
    assert.deepEqual(asyncR, syncR, `loadSessionAsync 与 loadSession 必须逐项等价（${label}）`);
  }
  ok('⑭ loadSessionAsync 与 loadSession 逐项等价：有侧车/无侧车/坏行/eventSource=messages/eventLog=false');
}

// ⑮ 异步读取路径的悬空修补：首次 loadSessionAsync 补闭合事件，二次去重不再写
{
  const file = path.join(base, 'async-repair.jsonl');
  S.appendMessages(file, [{ role: 'user', content: 'u' }, { role: 'assistant', content: 'a' }]);
  const ef = E.eventFileFor(file);
  E.appendEvent(ef, { type: 'tool.start', data: { callId: 'cx', name: 'bash' } });
  E.appendEvent(ef, { type: 'turn.start', data: {} });
  const before = E.readEvents(ef).events.length;
  const loaded = await S.loadSessionAsync(file);
  assert.deepEqual(loaded.messages.map((m) => m.content), ['u', 'a'], '异步读取必须返回正确消息（修补不改变消息数组）');
  const mid = E.readEvents(ef);
  assert.equal(mid.events.length, before + 2, '首次 loadSessionAsync 必须补写 2 条闭合事件（tool.end + turn.end）');
  assert.deepEqual(mid.events.slice(-2).map((e) => e.type), ['tool.end', 'turn.end'], '异步修补必须按 tool.end → turn.end 追加');
  const again = await S.loadSessionAsync(file);
  assert.equal(again.messages.length, 2, '第二次异步读取仍必须正常返回消息');
  assert.equal(E.readEvents(ef).events.length, before + 2, '第二次异步读取不得重复追闭合事件（每进程去重）');
  ok('⑮ 异步路径悬空修补：首次 loadSessionAsync 批量补 2 条闭合事件，二次读取去重不再写');
}

// ===========================================================================
// ⑯ loadSessionAsync 全链路异步读：fs.promises 读会话 + 异步读侧车，零 readFileSync
// ===========================================================================
{
  const file = path.join(base, 'no-sync-read.jsonl');
  S.appendMessages(file, sampleMessages());
  const ef = E.eventFileFor(file);
  const spy = makeFsSpy();
  let loaded;
  try {
    loaded = await S.loadSessionAsync(file);
  } finally {
    spy.restore();
  }
  assert.equal(loaded.messages.length, 4, 'loadSessionAsync 必须正确返回消息');
  assert.equal(spy.get('syncReadFile', file), 0, 'loadSessionAsync 不得同步读会话文件（readFileSync 计数必须为 0）');
  assert.equal(spy.get('syncReadFile', ef), 0, 'loadSessionAsync 不得同步读事件侧车（readEvents 必须走异步版）');
  assert.ok(spy.get('asyncReadFile', file) >= 1, 'loadSessionAsync 必须用 fs.promises.readFile 读会话文件');
  assert.ok(spy.get('asyncReadFile', ef) >= 1, 'loadSessionAsync 必须用 readEventsAsync 异步读事件侧车');
  ok('⑯ loadSessionAsync 全链路异步读：fs.promises 读会话 + 异步读侧车，零 readFileSync');
}

// ===========================================================================
// ⑰⑱ 注入慢读：loadSessionAsync 让出事件循环（心跳照常）；同步对照组心跳必须为 0
// ===========================================================================
{
  const dir = path.join(base, 'slow-read');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'slow.jsonl');
  S.appendMessages(file, sampleMessages());
  const realAsyncRead = fs.promises.readFile;
  let ticks = 0;
  const timer = setInterval(() => {
    ticks += 1;
  }, 40);
  let result;
  let elapsed = 0;
  try {
    // 只给该会话文件的异步读注入 400ms 延迟（模拟慢盘/大文件读）
    fs.promises.readFile = /** @type {any} */ (
      async function (/** @type {any} */ p, ...rest) {
        if (path.resolve(String(p)) === path.resolve(file)) await sleep(400);
        return realAsyncRead.apply(fs.promises, [p, ...rest]);
      }
    );
    const t0 = Date.now();
    result = await S.loadSessionAsync(file);
    elapsed = Date.now() - t0;
  } finally {
    fs.promises.readFile = realAsyncRead;
    clearInterval(timer);
  }
  assert.ok(elapsed >= 350, `慢读注入必须真的生效（elapsed=${elapsed}ms）`);
  assert.ok(ticks >= 5, `loadSessionAsync 的慢读必须让出事件循环（40ms 心跳应 ≥5 次，实际 ${ticks}）`);
  assert.equal(result.messages.length, 4, '慢读注入下 loadSessionAsync 仍须返回正确消息');
  ok('⑰ loadSessionAsync 注入 400ms 慢读：事件循环心跳照常（不阻塞），返回正确消息');
}
{
  const dir = path.join(base, 'slow-read-control');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'slow.jsonl');
  S.appendMessages(file, sampleMessages());
  const realReadFileSync = fs.readFileSync;
  let ticks = 0;
  const timer = setInterval(() => {
    ticks += 1;
  }, 40);
  try {
    fs.readFileSync = /** @type {any} */ (
      function (/** @type {any} */ p, ...rest) {
        if (path.resolve(String(p)) === path.resolve(file)) {
          // 同步读阻塞 400ms（对照：证明上面的心跳断言真的能区分同步/异步）
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400);
        }
        return realReadFileSync.call(fs, p, ...rest);
      }
    );
    const t0 = Date.now();
    const loaded = S.loadSession(file);
    assert.equal(loaded.messages.length, 4, '对照组同步读取必须返回正确消息');
    assert.ok(Date.now() - t0 >= 350, '对照组同步读注入必须真的阻塞');
  } finally {
    fs.readFileSync = realReadFileSync;
    clearInterval(timer);
  }
  assert.equal(ticks, 0, '对照组：同步 loadSession 的 400ms 读期间心跳必须为 0（断言能区分同步/异步）');
  ok('⑱ 对照：同步 loadSession 的慢读冻结事件循环（心跳 0）——心跳断言有能力区分');
}

// ===========================================================================
// ⑲ 跨进程锁争用：appendEventsAsync 等锁期间事件循环不冻结，释放后成功
// ===========================================================================
{
  const dir = path.join(base, 'contend');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'contend.events.ndjson');
  fs.writeFileSync(file, '');
  const lock = `${file}.lock`;
  const holder = startHolder(lock, 900);
  await holder.ready;
  assert.equal(await waitForFile(lock), true, '持锁子进程必须真的建出锁文件');
  let ticks = 0;
  const timer = setInterval(() => {
    ticks += 1;
  }, 50);
  let r;
  let elapsed = 0;
  try {
    const t0 = Date.now();
    r = await E.appendEventsAsync(file, [{ type: 'turn.start', data: {} }, { type: 'turn.end', data: { status: 'done' } }]);
    elapsed = Date.now() - t0;
  } finally {
    clearInterval(timer);
  }
  await holder.done;
  assert.equal(r.ok, true, `appendEventsAsync 等锁后必须成功：${r.error}`);
  assert.ok(elapsed >= 600, `appendEventsAsync 必须真的等过持锁者（实际 ${elapsed}ms）`);
  assert.ok(ticks >= 5, `appendEventsAsync 等锁期间事件循环不得冻结（50ms 心跳 ≥5，实际 ${ticks}）`);
  assert.deepEqual(r.seqs, [1, 2], 'appendEventsAsync 等锁后 seq 必须从 1 连续');
  assert.deepEqual(E.readEvents(file).events.map((e) => e.seq), [1, 2], 'appendEventsAsync 等锁后写入必须可读');
  ok('⑲ 跨进程锁争用：appendEventsAsync 异步等锁（心跳照常），释放后成功且 seq 连续');
}

// ⑳ 对照：同步 appendEvents 等同一把锁时事件循环被冻结（心跳 0）
{
  const dir = path.join(base, 'contend-sync');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'contend.events.ndjson');
  fs.writeFileSync(file, '');
  const lock = `${file}.lock`;
  const holder = startHolder(lock, 500);
  await holder.ready;
  assert.equal(await waitForFile(lock), true, '持锁子进程必须真的建出锁文件');
  let ticks = 0;
  const timer = setInterval(() => {
    ticks += 1;
  }, 50);
  let r;
  try {
    r = E.appendEvents(file, [{ type: 'turn.start', data: {} }]);
  } finally {
    clearInterval(timer);
  }
  await holder.done;
  assert.equal(r.ok, true, `同步 appendEvents 等锁释放后必须成功：${r.error}`);
  assert.equal(ticks, 0, '对照组：同步 appendEvents 等锁期间心跳必须为 0（证明确实会冻结）');
  ok('⑳ 对照：同步 appendEvents 等同一把锁时事件循环被冻结（心跳 0）');
}

// ===========================================================================
// ㉑ 并发批量追加：3 进程 × 5 条 → 15 条 seq 连续无重号
// ===========================================================================
{
  const dir = path.join(base, 'concurrent');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'concurrent.events.ndjson');
  const moduleUrl = pathToFileURL(path.join(srcDir, 'session-events.js')).href;
  const childCode = [
    `import { appendEvents } from ${JSON.stringify(moduleUrl)};`,
    'const file = process.argv[2]; const tag = Number(process.argv[3]);',
    "process.stdout.write('READY\\n');",
    'process.stdin.once("data", () => {',
    "  const events = Array.from({ length: 5 }, (_, i) => ({ type: 'step.start', data: { tag, i }, at: 1700000000000 + tag * 10 + i }));",
    '  const r = appendEvents(file, events);',
    "  process.stdout.write(JSON.stringify({ ok: r.ok, seqs: r.seqs, error: r.error }) + '\\n');",
    '  process.exit(r.ok ? 0 : 1);',
    '});',
  ].join('\n');
  const script = path.join(dir, 'child.mjs');
  fs.writeFileSync(script, childCode);
  const kids = [0, 1, 2].map((tag) => {
    const child = spawn(process.execPath, [script, file, String(tag)], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (c) => (out += c));
    const ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`并发子进程未 READY：${out}`)), 10000);
      const onData = () => {
        if (out.includes('READY')) {
          clearTimeout(timer);
          child.stdout.off('data', onData);
          resolve(undefined);
        }
      };
      child.stdout.on('data', onData);
    });
    const done = new Promise((resolve) => child.on('close', (code) => resolve({ code, out })));
    return { child, ready, done };
  });
  try {
    await Promise.all(kids.map((k) => k.ready));
    for (const k of kids) k.child.stdin.end('GO\n');
    const results = await Promise.all(kids.map((k) => k.done));
    for (const res of results) assert.equal(res.code, 0, `并发批量追加子进程必须成功：${res.out}${res.out}`);
  } finally {
    for (const k of kids) {
      try {
        k.child.kill('SIGKILL');
      } catch {}
    }
  }
  const read = E.readEvents(file);
  assert.equal(read.ok, true, '并发批量追加后必须可读');
  assert.equal(read.events.length, 15, '3 进程各 5 条并发批量追加必须恰好 15 条');
  assert.deepEqual(read.events.map((e) => e.seq), Array.from({ length: 15 }, (_, i) => i + 1), '并发批量追加的 seq 必须 1..15 连续无重号');
  ok('㉑ 并发批量追加：3 进程 × 5 条 → 15 条 seq 连续无重号（锁内整批分配）');
}

// ===========================================================================
// ===========================================================================
// ㉒ 长会话可选分页/限制：limit=N 只回最后 N 条；不传 = 旧全量行为不变
// ===========================================================================
{
  const home = path.join(base, 'limit-home');
  fs.mkdirSync(path.join(home, 'sessions'), { recursive: true });
  const file = path.join(home, 'sessions', 'limit.jsonl');
  const msgs = [];
  for (let i = 0; i < 6; i += 1) msgs.push({ role: i % 2 ? 'assistant' : 'user', content: `m${i}` });
  S.appendMessages(file, msgs);
  /**
   * @param {string} query
   * @returns {Promise<{status:number, body:any}>}
   */
  const get = async (query) => {
    let out = { status: 0, body: null };
    await Routes.handle(
      { req: {}, res: {}, method: 'GET', p: '/api/session', url: new URL(`http://x/api/session?${query}`) },
      { home, state: { workingDir: path.join(home, 'work') }, draftTexts: new Map(), cfg: {} },
      {
        json: (/** @type {any} */ res, /** @type {number} */ code, /** @type {any} */ b) => {
          out = { status: code, body: b };
        },
        readBody: async () => ({}),
        MAX_API_BODY: 1024 * 1024,
      }
    );
    return out;
  };
  const full = await get('file=limit.jsonl');
  assert.equal(full.status, 200, `不带 limit 的 /api/session 必须 200（实际 ${full.status}）`);
  assert.equal(full.body.messages.length, 6, '不带 limit 时必须返回全部 6 条消息（旧全量行为不变）');
  assert.equal('totalMessages' in full.body, false, '不带 limit 时响应字段必须与旧版一致（不得新增 totalMessages）');
  assert.equal('truncated' in full.body, false, '不带 limit 时响应字段必须与旧版一致（不得新增 truncated）');
  const limited = await get('file=limit.jsonl&limit=2');
  assert.equal(limited.status, 200, '带 limit 的 /api/session 必须 200');
  assert.deepEqual(limited.body.messages.map((m) => m.content), ['m4', 'm5'], 'limit=2 必须只返回最后 2 条消息');
  assert.deepEqual(limited.body.messages, full.body.messages.slice(-2), 'limit=N 的消息必须与全量响应最后 N 条逐项一致');
  assert.equal(limited.body.totalMessages, 6, 'limit 响应必须带 totalMessages=总条数');
  assert.equal(limited.body.truncated, true, 'limit 小于总条数时 truncated 必须为 true');
  const wide = await get('file=limit.jsonl&limit=99');
  assert.equal(wide.body.messages.length, 6, 'limit 大于总条数时必须返回全部消息');
  assert.equal(wide.body.truncated, false, 'limit 大于总条数时 truncated 必须为 false');
  assert.equal(wide.body.totalMessages, 6, 'limit 大于总条数时 totalMessages 仍为总数');
  for (const bad of ['abc', '0', '-1']) {
    const r = await get(`file=limit.jsonl&limit=${bad}`);
    assert.equal(r.status, 400, `非法 limit=${bad} 必须 400（不是静默全量）`);
    assert.ok(String(r.body.error).includes('limit 必须是正整数'), '非法 limit 的 400 必须说明原因');
  }
  ok('㉒ 长会话分页：limit=N 只回最后 N 条（totalMessages/truncated），不传 limit 行为/字段不变，非法 limit 400');
}

// ㉓㉔㉕㉖ 源码绊线：请求路径必须 await 异步入口；异步函数体内不得回退同步读
// ===========================================================================
{
  const serverSrc = fs.readFileSync(path.join(srcDir, 'web', 'server.js'), 'utf8');
  assert.ok(
    /import\s*\{[^}]*\bloadSessionAsync\b[^}]*\}\s*from\s*'\.\.\/session\.js'/s.test(serverSrc),
    'server.js 必须从 session.js 导入 loadSessionAsync'
  );
  assert.ok(
    serverSrc.includes("const loaded = await loadSessionAsync(path.join(home, 'sessions', path.basename(body.file)), cfg);"),
    'Web /api/chat 必须 await loadSessionAsync（请求路径不得同步 loadSession）'
  );
  assert.ok(!/\bloadSession\s*\(/.test(serverSrc), 'Web server.js 不得再调用同步 loadSession(（/api/chat 读路径必须异步）');
  ok('㉓ 源码绊线：/api/chat 已改 await loadSessionAsync，server.js 无同步 loadSession( 调用');
}
{
  const routeSrc = fs.readFileSync(path.join(srcDir, 'web', 'routes', 'domains', 'sessions.js'), 'utf8');
  assert.ok(
    routeSrc.includes("const loaded = await loadSessionAsync(path.join(home, 'sessions', path.basename(file)), deps.cfg);"),
    'Web /api/session 读路径必须 await loadSessionAsync'
  );
  assert.ok(routeSrc.includes('await readAfterAsync(eventFileFor(full), after)'), 'Web /api/events 必须 await readAfterAsync');
  assert.ok(routeSrc.includes('await loadSessionAsync(path.join(home, \'sessions\', file), deps.cfg)'), 'Web /api/session-finalize 必须 await loadSessionAsync');
  // 只看调用点（import 行保留 readAfter 是为了 batch87 ② 的回退变异仍可运行，不算调用）。
  const routeCode = routeSrc
    .split('\n')
    .filter((line) => !/^\s*(\/\/|\*|\/\*|import\b)/.test(line))
    .join('\n');
  assert.ok(!/\breadAfter\s*\(/.test(routeCode), 'sessions 路由不得再调用同步 readAfter(');
  // lastEventSeq 仍用 readLastEventSeq 的 64KB 尾窗（session-read-path ⑰ 用 readFileSync 计数钉住；
  // 不得回退 readAfter 全量解析）。
  assert.ok(routeSrc.includes('lastEventSeq: readLastEventSeq(eventFileFor('), 'lastEventSeq 必须复用 readLastEventSeq 尾窗（不得回退 readAfter 全量）');
  ok('㉔ 源码绊线：/api/session、/api/session-finalize、/api/events 走异步入口，lastEventSeq 仍复用尾窗');
}
{
  const sessSrc = fs.readFileSync(path.join(srcDir, 'session.js'), 'utf8');
  const start = sessSrc.indexOf('export async function loadSessionAsync');
  const end = sessSrc.indexOf('// 会话预览：第一条用户消息', start);
  assert.ok(start >= 0 && end > start, 'session.js 必须导出 loadSessionAsync');
  const body = sessSrc.slice(start, end);
  assert.ok(body.includes("await fs.promises.readFile(file, 'utf8')"), 'loadSessionAsync 必须用 fs.promises.readFile 读会话文件');
  assert.ok(body.includes('await readEventsAsync(eventFile)'), 'loadSessionAsync 必须用 readEventsAsync 异步读事件侧车');
  assert.ok(body.includes('await repairSessionEventsAsync('), 'loadSessionAsync 必须 await repairSessionEventsAsync（异步修补）');
  assert.ok(!/readFileSync|readEvents\s*\(|repairEventLog\s*\(|readLastEventSeq\s*\(|existsSync/.test(body), 'loadSessionAsync 体内不得出现同步读（readFileSync/readEvents/repairEventLog）');
  ok('㉕ 源码绊线：loadSessionAsync 全链路为异步（fs.promises + readEventsAsync + repairSessionEventsAsync）');
}
{
  const sessSrc = fs.readFileSync(path.join(srcDir, 'session.js'), 'utf8');
  assert.match(sessSrc, /r = appendEvents\(eventFile, batch\);/, 'doubleWriteSessionEvents 必须用 appendEvents 批量写（不得逐条 appendEvent）');
  const evSrc = fs.readFileSync(path.join(srcDir, 'session-events.js'), 'utf8');
  assert.ok(
    evSrc.includes('const r = appendEvents(file, closers.map((closer) => ({ type: closer.type, data: closer.data, at: closer.time })));'),
    'repairEventLog 必须批量追加闭合事件'
  );
  assert.ok(/export async function appendEventsAsync\s*\(/.test(evSrc), 'session-events.js 必须提供 appendEventsAsync（真正的异步批量追加）');
  assert.ok(evSrc.includes('return await withFileLock('), 'appendEventsAsync 必须 await withFileLock（异步等锁，不是同步版换皮）');
  ok('㉖ 源码绊线：消息双写与悬空修补走 appendEvents 批量入口；appendEventsAsync 走异步锁');
}

console.log(`\nweb-async-io：${passed} 项全部通过`);
