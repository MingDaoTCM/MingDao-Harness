// v0.14.0 M-05（会话列表/事件/会话读取的残余同步、全量 O(N) 路径）回归套件。
//
// 审计缺陷（v0.13.2 仍存在）：
//   · `GET /api/sessions` 走同步 readdir/stat + `sessionMessageCount` 冷读整文件同步解析；
//   · `sessionPreview` 在头部没找到首条 user 时回退整文件 readFileSync；
//   · `readAfterAsync` 需要 after 之后的事件时先读整份事件日志再 filter；
//   · `GET /api/session?limit=N` 先 loadSessionAsync 全量加载再 slice。
// 本套件钉住修复后的硬性质（不写脆弱毫秒阈值，只断言「读字节 / 读调用次数 / 同步调用」）：
//   ① `listSessionsDetailedAsync` / `listSessionsAsync` 与同步版逐项等价，且不调用同步 readdir/stat；
//   ② `GET /api/sessions` 全异步（同步文件读会抛错）、预热后只读头部 8KB（不整文件读）；
//   ③ `sessionPreview` / `sessionPreviewAsync` 只读头 8KB、不回退全量（长文件字节计数）；
//   ④ `readAfter` / `readAfterAsync` 尾读：近尾只读尾部（< 全文件一半）、结果正确；
//      after 在中部时扩窗只读「边界之后」的字节；大末条事件仍正确；同步/异步逐项等价；
//   ⑤ `/api/session?limit=N`：热路径只从 `.jsonl` 尾部读最后 N 条（不 readFile 全量），
//      totalMessages/truncated 与全量响应逐项一致；冷缓存回退全量且预热缓存；坏行/极值边界正确；
//      非法 limit 在任何文件读取之前 400。
//
// 运行：node test/session-read-perf.js（真实临时文件；不依赖网络）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-session-read-perf-'));
const home = path.join(base, 'home');
const homeSessions = path.join(home, 'sessions');
fs.mkdirSync(homeSessions, { recursive: true, mode: 0o700 });
process.env.MINGDAO_HOME = home;
delete process.env.MINGDAO_EVENT_LOG;
delete process.env.MINGDAO_EVENT_SOURCE;

const E = await import(pathToFileURL(path.join(srcDir, 'session-events.js')).href);
E.setEventLogEnabled(false); // 本套件自写 JSONL 夹具，不引入事件侧车（读路径行为与侧车无关）
const S = await import(pathToFileURL(path.join(srcDir, 'session.js')).href);
const Routes = await import(pathToFileURL(path.join(srcDir, 'web', 'routes', 'domains', 'sessions.js')).href);

let passed = 0;
/** @param {string} name */
const ok = (name) => {
  passed += 1;
  console.log(`  ✓ ${name}`);
};

/** 写会话 JSONL（直接落盘，不走写锁/事件双写）。 */
function writeSession(file, messages, { trailingNewline = true } = {}) {
  const body = messages.map((m) => JSON.stringify(m)).join('\n');
  fs.writeFileSync(file, body + (trailingNewline && body ? '\n' : ''));
  return file;
}

/** 写 N 条合法事件。 */
function writeEvents(file, n) {
  const lines = [];
  for (let i = 1; i <= n; i += 1) {
    lines.push(JSON.stringify({ seq: i, time: 1000 + i, type: 'message.append', data: { message: { role: 'user', content: `m${i}` } } }));
  }
  fs.writeFileSync(file, lines.join('\n') + '\n');
  return file;
}
/** 单条合法事件行（可指定 seq）。 */
function eventLine(seq) {
  return JSON.stringify({ seq, time: 1000 + seq, type: 'message.append', data: { message: { role: 'user', content: `m${seq}` } } });
}

/**
 * fs 注入探针：统计目标路径（文件或目录）上的同步/异步读取字节与调用次数。
 *   · openSync/closeSync/readSync + readFileSync + promises.open(FileHandle.read) + promises.readFile；
 *   · 只统计 targets 里的路径，不影响其他路径。
 * @param {string[]} targets
 */
function fsProbe(targets) {
  const set = new Set(targets.map((p) => path.resolve(String(p))));
  let syncBytes = 0;
  let asyncBytes = 0;
  let syncReadFileCalls = 0;
  let asyncReadFileCalls = 0;
  /** @type {Map<number, string>} */
  const fdPath = new Map();
  const real = {
    openSync: fs.openSync,
    closeSync: fs.closeSync,
    readSync: fs.readSync,
    readFileSync: fs.readFileSync,
    asyncOpen: fs.promises.open,
    asyncReadFile: fs.promises.readFile,
  };
  fs.openSync = /** @type {any} */ (
    function (/** @type {any} */ p, ...rest) {
      const fd = real.openSync.call(fs, p, ...rest);
      fdPath.set(fd, path.resolve(String(p)));
      return fd;
    }
  );
  fs.closeSync = /** @type {any} */ (
    function (/** @type {any} */ fd) {
      fdPath.delete(fd);
      return real.closeSync.call(fs, fd);
    }
  );
  fs.readSync = /** @type {any} */ (
    function (/** @type {any} */ fd, /** @type {any} */ buffer, /** @type {any} */ offset, /** @type {any} */ length, /** @type {any} */ position, ...rest) {
      if (set.has(fdPath.get(fd) || '')) syncBytes += Number(length) || 0;
      return real.readSync.call(fs, fd, buffer, offset, length, position, ...rest);
    }
  );
  fs.readFileSync = /** @type {any} */ (
    function (/** @type {any} */ p, ...rest) {
      const r = real.readFileSync.call(fs, p, ...rest);
      if (set.has(path.resolve(String(p)))) {
        syncReadFileCalls += 1;
        syncBytes += typeof r === 'string' ? Buffer.byteLength(r, 'utf8') : r.length;
      }
      return r;
    }
  );
  fs.promises.open = /** @type {any} */ (
    async function (/** @type {any} */ p, ...rest) {
      const fh = await real.asyncOpen.call(fs.promises, p, ...rest);
      if (set.has(path.resolve(String(p)))) {
        const realRead = fh.read.bind(fh);
        fh.read = /** @type {any} */ (
          async function (/** @type {any} */ buffer, /** @type {any} */ offset, /** @type {any} */ length, /** @type {any} */ position) {
            asyncBytes += Number(length) || 0;
            return realRead(buffer, offset, length, position);
          }
        );
      }
      return fh;
    }
  );
  fs.promises.readFile = /** @type {any} */ (
    async function (/** @type {any} */ p, ...rest) {
      const r = await real.asyncReadFile.apply(fs.promises, [p, ...rest]);
      if (set.has(path.resolve(String(p)))) {
        asyncReadFileCalls += 1;
        asyncBytes += typeof r === 'string' ? Buffer.byteLength(r, 'utf8') : r.length;
      }
      return r;
    }
  );
  return {
    syncBytes: () => syncBytes,
    asyncBytes: () => asyncBytes,
    syncReadFileCalls: () => syncReadFileCalls,
    asyncReadFileCalls: () => asyncReadFileCalls,
    reset() {
      syncBytes = 0;
      asyncBytes = 0;
      syncReadFileCalls = 0;
      asyncReadFileCalls = 0;
    },
    restore() {
      fs.openSync = real.openSync;
      fs.closeSync = real.closeSync;
      fs.readSync = real.readSync;
      fs.readFileSync = real.readFileSync;
      fs.promises.open = real.asyncOpen;
      fs.promises.readFile = real.asyncReadFile;
    },
  };
}

/**
 * 同步文件读闸门：目标路径上的 readdirSync/statSync/readFileSync/openSync 一律抛错。
 * 用来证明异步路径真的没有同步文件读（不是「读得少」而是「同步调用为 0」）。
 * @param {string[]} targets
 */
function forbidSyncReads(targets) {
  const set = new Set(targets.map((p) => path.resolve(String(p))));
  const saved = {
    readdirSync: fs.readdirSync,
    statSync: fs.statSync,
    readFileSync: fs.readFileSync,
    openSync: fs.openSync,
  };
  /** @param {string} name */
  const wrap = (name) => {
    // @ts-ignore - 测试注入：按路径拦截
    fs[name] = function (/** @type {any} */ p, ...rest) {
      if (set.has(path.resolve(String(p)))) throw new Error(`不应同步读：${path.basename(String(p))} (${name})`);
      // @ts-ignore
      return saved[name].call(fs, p, ...rest);
    };
  };
  wrap('readdirSync');
  wrap('statSync');
  wrap('readFileSync');
  wrap('openSync');
  return () => {
    fs.readdirSync = saved.readdirSync;
    fs.statSync = saved.statSync;
    fs.readFileSync = saved.readFileSync;
    fs.openSync = saved.openSync;
  };
}

/**
 * 调路由 `/api/sessions` 或 `/api/session`。
 * @param {string} homeDir @param {string} query
 * @returns {Promise<{status:number, body:any, hit:boolean}>}
 */
async function getApi(homeDir, query) {
  let out = { status: 0, body: /** @type {any} */ (null), hit: false };
  const p = query.startsWith('q=') || query === '' ? '/api/sessions' : '/api/session';
  const url = new URL(`http://x${p}${query ? `?${query}` : ''}`);
  out.hit = await Routes.handle(
    { req: {}, res: {}, method: 'GET', p, url },
    { home: homeDir, state: { workingDir: path.join(homeDir, 'work') }, draftTexts: new Map(), cfg: {} },
    {
      json: (/** @type {any} */ res, /** @type {number} */ code, /** @type {any} */ b) => {
        out = { status: code, body: b, hit: out.hit };
      },
      readBody: async () => ({}),
      MAX_API_BODY: 1024 * 1024,
    }
  );
  return out;
}

/** 会话用的小型混合消息（含 tool/system：totalMessages 只数 user/assistant）。 */
function mixedMessages() {
  return [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'u1' },
    { role: 'assistant', content: 'a1' },
    { role: 'tool', tool_call_id: 't1', content: 'tool-result' },
    { role: 'user', content: 'u2' },
    { role: 'assistant', content: 'a2', ts: '2026-01-01T00:00:02.000Z' },
  ];
}

// ===========================================================================
// ① listSessionsDetailedAsync / listSessionsAsync：与同步版等价、纯异步
// ===========================================================================
{
  const dir = path.join(base, 'list-home');
  const sd = path.join(dir, 'sessions');
  fs.mkdirSync(sd, { recursive: true });
  const t = Math.floor(Date.now() / 1000);
  const a = writeSession(path.join(sd, 'a.jsonl'), [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'a2' }]);
  const b = writeSession(path.join(sd, 'b.jsonl'), [{ role: 'user', content: 'b' }]);
  fs.utimesSync(a, t - 20, t - 20);
  fs.utimesSync(b, t - 10, t - 10);
  // 事件侧车 / 冲突备份不是会话，必须排除
  fs.writeFileSync(path.join(sd, 'a.events.ndjson'), '');
  writeSession(path.join(sd, 'b.server-1730000000000.jsonl'), [{ role: 'user', content: 'conflict' }]);

  const sync = S.listSessionsDetailed(dir);
  const asy = await S.listSessionsDetailedAsync(dir);
  assert.deepEqual(asy, sync, 'listSessionsDetailedAsync 必须与同步版逐项等价（list+skipped）');
  assert.deepEqual(asy.list.map((s) => s.name), ['b.jsonl', 'a.jsonl'], '按 mtime 降序；事件侧车/冲突备份被排除');
  assert.deepEqual((await S.listSessionsAsync(dir)).map((s) => s.name), ['b.jsonl', 'a.jsonl'], 'listSessionsAsync 与同步版同序');

  const restore = forbidSyncReads([dir, sd, a, b]);
  let guarded;
  try {
    guarded = await S.listSessionsDetailedAsync(dir);
  } finally {
    restore();
  }
  assert.deepEqual(guarded, sync, '异步列表在同步 readdir/stat 被禁时仍必须成功（确实只走 fs.promises）');
  assert.deepEqual(await S.listSessionsDetailedAsync(path.join(base, 'no-such-home')), { list: [], skipped: [] }, '目录不存在：异步版与同步版同为 {list:[],skipped:[]}');
  ok('① listSessionsDetailedAsync / listSessionsAsync 与同步版等价，零同步 readdir/stat，过滤侧车/冲突备份');

  // reconcile 异步版：同步 readdir 被禁时仍必须真正清理（不能把同步读异常吞成“目录不可读”）。
  const recHome = path.join(base, 'reconcile-home');
  const recSd = path.join(recHome, 'sessions');
  fs.mkdirSync(recSd, { recursive: true });
  const recFile = writeSession(path.join(recSd, 'gone.jsonl'), [{ role: 'user', content: 'x' }]);
  Routes.clearMessageCountCache();
  assert.equal(Routes.sessionMessageCount(recFile), 1, '夹具：计数缓存写入 gone.jsonl');
  fs.unlinkSync(recFile);
  const restoreRec = forbidSyncReads([recHome, recSd]);
  let removed = -1;
  try {
    removed = await Routes.reconcileMessageCountCacheAsync(recHome);
  } finally {
    restoreRec();
  }
  assert.equal(removed, 1, '异步 reconcile 必须真正删除外部删除的缓存键（同步 readdir 被禁时不得吞成目录不可读）');
  assert.equal(Routes.messageCountCacheKeys().includes(recFile), false, '异步 reconcile 后旧键必须消失');
  ok('①b reconcileMessageCountCacheAsync 真正清理外部删除键（零同步 readdir；异常不吞）');
}

// ===========================================================================
// ② GET /api/sessions：全程异步；预热后只读头部 8KB（不整文件读）
// ===========================================================================
{
  Routes.clearMessageCountCache();
  const dir = path.join(base, 'list-route-home');
  const sd = path.join(dir, 'sessions');
  fs.mkdirSync(sd, { recursive: true });
  E.setEventLogEnabled(false);
  const small = writeSession(path.join(sd, 'small.jsonl'), mixedMessages());
  const bigMsgs = [];
  for (let i = 0; i < 400; i += 1) bigMsgs.push({ role: i % 2 ? 'assistant' : 'user', content: `m${i}:` + 'x'.repeat(4096) });
  const big = writeSession(path.join(sd, 'big.jsonl'), bigMsgs);
  fs.writeFileSync(path.join(sd, 'big.events.ndjson'), '');

  // 首次列表：缓存冷 → 计数要异步整份读；但同步文件读必须一个都不发生。
  const restore = forbidSyncReads([dir, sd, small, big, path.join(sd, 'big.events.ndjson')]);
  let first;
  try {
    first = await getApi(dir, '');
  } finally {
    restore();
  }
  assert.equal(first.status, 200, '/api/sessions 在同步读被禁时仍必须 200');
  assert.equal(first.body.sessions.length, 2, '列表应返回 2 个会话');
  const smallRow = first.body.sessions.find((/** @type {any} */ s) => s.file === 'small.jsonl');
  const bigRow = first.body.sessions.find((/** @type {any} */ s) => s.file === 'big.jsonl');
  assert.equal(smallRow.messageCount, 6, 'small.jsonl messageCount=6（四类角色总数，含 system/tool）');
  assert.equal(bigRow.messageCount, 400, 'big.jsonl messageCount=400');
  assert.ok(smallRow.label.endsWith(' · u1'), '列表 label 取头部首条 user 预览（u1）');
  assert.ok(bigRow.label.endsWith(' · ' + 'm0:' + 'x'.repeat(57)), 'big.jsonl label 只取首条 user 预览前 60 字符');
  assert.ok(Routes.messageCountCacheKeys().includes(small), '列表后 small.jsonl 进入计数缓存');
  assert.ok(Routes.messageCountCacheKeys().includes(big), '列表后 big.jsonl 进入计数缓存');

  // 第二次列表：计数缓存命中 → 只读每个会话的头部 8KB（3 个文件：small/big/big.events 不算会话）
  const probe = fsProbe([dir, sd, small, big]);
  let second;
  try {
    second = await getApi(dir, '');
  } finally {
    probe.restore();
  }
  assert.equal(second.status, 200, '第二次 /api/sessions 必须 200');
  assert.equal(second.body.sessions.length, 2, '第二次列表仍是 2 个会话');
  assert.equal(probe.syncBytes(), 0, '预热后的 /api/sessions 不得有同步读字节');
  assert.equal(probe.asyncReadFileCalls(), 0, '预热后的 /api/sessions 不得整文件 readFile（只读头部）');
  assert.ok(
    probe.asyncBytes() <= 2 * 8192,
    `预热后的 /api/sessions 读取字节应 ≤ 2×8KB（实际 ${probe.asyncBytes()}B）`
  );
  ok('② GET /api/sessions 全异步、零同步读；预热后只读头部 8KB（字节 ≤ 2×8KB，不整文件 readFile）');
}

// ===========================================================================
// ③ sessionPreview / sessionPreviewAsync：只读头 8KB、不回退全量
// ===========================================================================
{
  // 首条 user 在头部 + 文件其余部分 > 200KB
  const bigFile = path.join(base, 'preview-big.jsonl');
  const bigMsgs = [{ role: 'user', content: 'big-prefix' }];
  for (let i = 0; i < 50; i += 1) bigMsgs.push({ role: 'assistant', content: 'y'.repeat(4096) });
  writeSession(bigFile, bigMsgs);
  assert.ok(fs.statSync(bigFile).size > 200 * 1024, '夹具前提：preview-big 必须 > 200KB');

  {
    const probe = fsProbe([bigFile]);
    let r = '';
    try {
      r = S.sessionPreview(bigFile);
    } finally {
      probe.restore();
    }
    assert.equal(r, 'big-prefix', 'sessionPreview 首条 user 在头部 → 返回预览');
    assert.equal(probe.syncBytes() <= 8192, true, `sessionPreview 只读头 8KB（实际 ${probe.syncBytes()}B）`);
    assert.equal(probe.syncReadFileCalls(), 0, 'sessionPreview 头部命中时不得整文件 readFileSync');
  }
  {
    const probe = fsProbe([bigFile]);
    let r = '';
    try {
      r = await S.sessionPreviewAsync(bigFile);
    } finally {
      probe.restore();
    }
    assert.equal(r, 'big-prefix', 'sessionPreviewAsync 首条 user 在头部 → 返回预览');
    assert.ok(probe.asyncBytes() <= 8192, `sessionPreviewAsync 只读头 8KB（实际 ${probe.asyncBytes()}B）`);
    assert.equal(probe.syncBytes(), 0, 'sessionPreviewAsync 不得有同步读');
  }

  // 头部没有 user（system 在前、user 在 8KB 之后）：按头部摘要返回，不整文件回退
  const summaryFile = path.join(base, 'preview-summary.jsonl');
  writeSession(summaryFile, [
    { role: 'system', content: '系统摘要' },
    { role: 'assistant', content: 'z'.repeat(20 * 1024) },
    { role: 'user', content: 'late-user' },
  ]);
  {
    const probe = fsProbe([summaryFile]);
    let r = '';
    try {
      r = S.sessionPreview(summaryFile);
    } finally {
      probe.restore();
    }
    assert.equal(r, '系统摘要', '头部无 user：sessionPreview 按头部摘要返回（不回退全量找 late-user）');
    assert.equal(probe.syncReadFileCalls(), 0, '头部回退摘要时不得整文件 readFileSync');
    assert.ok(probe.syncBytes() <= 2 * 8192, `头部摘要回退最多读两次头 8KB（实际 ${probe.syncBytes()}B）`);
  }
  {
    const probe = fsProbe([summaryFile]);
    let r = '';
    try {
      r = await S.sessionPreviewAsync(summaryFile);
    } finally {
      probe.restore();
    }
    assert.equal(r, '系统摘要', 'sessionPreviewAsync 头部无 user → 同样按头部摘要返回');
    assert.ok(probe.asyncBytes() <= 8192, `sessionPreviewAsync 只读一次头 8KB（实际 ${probe.asyncBytes()}B）`);
  }

  // 首行本身 > 8KB（超长 user）：头部没有完整行 → 不整文件回退，返回 (无内容)
  const longFirst = path.join(base, 'preview-long-first.jsonl');
  fs.writeFileSync(longFirst, JSON.stringify({ role: 'user', content: 'q'.repeat(20000) }) + '\n');
  {
    const probe = fsProbe([longFirst]);
    let r = '';
    try {
      r = S.sessionPreview(longFirst);
    } finally {
      probe.restore();
    }
    assert.equal(r, '(无内容)', '超长首行：sessionPreview 不再回退全量，按头部摘要/空返回');
    assert.equal(probe.syncReadFileCalls(), 0, '超长首行不得整文件 readFileSync');
    assert.ok(probe.syncBytes() <= 2 * 8192, `超长首行最多读两次头 8KB（实际 ${probe.syncBytes()}B）`);
  }
  assert.equal(S.sessionPreview(path.join(base, 'no-such-preview.jsonl')), '(无法读取)', '不存在的文件 → (无法读取)');
  ok('③ sessionPreview / sessionPreviewAsync 只读头 8KB、不回退全量；头部无 user 按摘要/空；(无法读取) 边界保留');
}

// ===========================================================================
// ④ readAfter / readAfterAsync：尾读（近尾只读尾部）、中部扩窗、逐项等价
// ===========================================================================
{
  // 4a. 5000 事件文件：after=4990（近尾）只读尾部
  E.setEventLogEnabled(false);
  const big = writeEvents(path.join(base, 'big.events.ndjson'), 5000);
  const size = fs.statSync(big).size;
  const probe = fsProbe([big]);
  let near;
  let nearBytes = 0;
  let nearFileCalls = 0;
  try {
    near = await E.readAfterAsync(big, 4990);
    nearBytes = probe.asyncBytes();
    nearFileCalls = probe.asyncReadFileCalls();
  } finally {
    probe.restore();
  }
  assert.deepEqual(near.events.map((e) => e.seq), Array.from({ length: 10 }, (_, i) => 4991 + i), 'after=4990 必须返回 seq 4991..5000');
  assert.equal(near.lastSeq, 5000, 'after=4990 lastSeq 必须为最大 seq 5000');
  assert.equal(near.skipped, 0, '干净日志 skipped=0');
  assert.equal(nearFileCalls, 0, '近尾游标不得整文件 readFile（readEventsAsync）');
  assert.ok(nearBytes < size / 2, `近尾游标读取字节必须 < 全文件一半（${nearBytes} vs ${Math.floor(size / 2)}）`);
  assert.ok(nearBytes <= 2 * 64 * 1024 + 4096, `近尾游标读取字节应 ≤ 尾窗探测 + 尾读各一块（实际 ${nearBytes}B）`);

  // 同步版与异步版逐项等价
  assert.deepEqual(E.readAfter(big, 4990), near, 'readAfter 与 readAfterAsync 在近尾游标上必须逐项等价');

  // 4b. 中部游标（after=3000）：扩窗只读边界之后的字节，仍小于全文件
  const probe2 = fsProbe([big]);
  let mid;
  let midBytes = 0;
  try {
    mid = await E.readAfterAsync(big, 3000);
    midBytes = probe2.asyncBytes();
  } finally {
    probe2.restore();
  }
  assert.deepEqual(mid.events.map((e) => e.seq), Array.from({ length: 2000 }, (_, i) => 3001 + i), 'after=3000 必须返回 seq 3001..5000');
  assert.equal(mid.lastSeq, 5000, 'after=3000 lastSeq 仍为 5000');
  assert.ok(midBytes < size, `中部游标也必须只读边界之后的字节（${midBytes} < 全文件 ${size}）`);
  assert.deepEqual(E.readAfter(big, 3000), mid, 'readAfter 与 readAfterAsync 在中部游标上必须逐项等价');

  // 4c. 含坏行/未知类型的日志：游标边界之前不再读取（skipped 只统计实际读到的后缀），两侧一致
  const dirtyLines = [];
  for (let i = 1; i <= 1500; i += 1) dirtyLines.push(eventLine(i));
  dirtyLines.push(JSON.stringify({ seq: 1501, time: 1, type: 'future.event', data: {} })); // 未知类型
  dirtyLines.push('{"seq":1502,"type":"message.append","data":'); // torn 行
  for (let i = 1502; i <= 3000; i += 1) dirtyLines.push(eventLine(i));
  const dirty = path.join(base, 'dirty.events.ndjson');
  fs.writeFileSync(dirty, dirtyLines.join('\n') + '\n');
  assert.equal(E.readLastEventSeq(dirty).lastSeq, 3000, '夹具前提：脏日志 lastSeq=3000');
  assert.equal(E.readAfter(dirty, 0).skipped, 2, '夹具前提：after=0 全量解析数到 2 条坏行（未知类型+torn）');
  for (const after of [0, 1, 2, 1500, 1501, 1502, 2999, 3000, 3001, -1, 'x']) {
    const syncR = E.readAfter(dirty, after);
    const asyncR = await E.readAfterAsync(dirty, after);
    assert.deepEqual(asyncR, syncR, `readAfterAsync(${JSON.stringify(after)}) 与 readAfter 必须逐项等价（含坏行/未知类型）`);
  }
  const at1502 = await E.readAfterAsync(dirty, 1502);
  assert.equal(at1502.skipped, 0, 'after=1502：边界之前的坏行不再读取（skipped 只统计后缀，不得计 2）');
  assert.deepEqual(at1502.events.map((e) => e.seq), Array.from({ length: 1498 }, (_, i) => 1503 + i), 'after=1502 返回 seq 1503..3000');
  const at1500 = await E.readAfterAsync(dirty, 1500);
  assert.equal(at1500.skipped, 2, 'after=1500：后缀含未知类型+torn 两条坏行，skipped=2');
  assert.equal(at1500.events.length, 1499, 'after=1500 返回 seq 1502..3000 共 1499 条有效事件');
  ok('④ readAfter/readAfterAsync：近尾只读尾窗（< 全文件一半）、中部扩窗、坏行边界 skipped 语义一致；同步/异步逐项等价');
}

// ===========================================================================
// ⑤ 末条事件 > 64KB：async 尾读仍正确（不退回整份 readFile）
// ===========================================================================
{
  const huge = path.join(base, 'huge-tail.events.ndjson');
  const lines = [];
  for (let i = 1; i <= 200; i += 1) lines.push(eventLine(i));
  const hugeLine = JSON.stringify({
    seq: 201,
    time: 1201,
    type: 'messages.replace',
    data: { messages: [{ role: 'user', content: 'h'.repeat(70 * 1024) }] },
  });
  lines.push(hugeLine);
  fs.writeFileSync(huge, lines.join('\n') + '\n');
  const probe = fsProbe([huge]);
  let r;
  let fileCalls = 0;
  try {
    r = await E.readAfterAsync(huge, 200);
    fileCalls = probe.asyncReadFileCalls();
  } finally {
    probe.restore();
  }
  assert.deepEqual(r.events.map((e) => e.seq), [201], '末条事件 > 64KB：async 尾读必须返回该大事件');
  assert.equal(r.lastSeq, 201, '末条事件 > 64KB：lastSeq 必须正确');
  assert.equal(r.skipped, 0, '末条事件 > 64KB：干净日志 skipped=0');
  assert.equal(fileCalls, 0, '末条事件 > 64KB：async 尾读不得整文件 readFile');
  assert.deepEqual(await E.readAfterAsync(huge, 200), E.readAfter(huge, 200), '大事件尾读：同步/异步逐项等价');
  assert.deepEqual(await E.readAfterAsync(path.join(base, 'no-such.events.ndjson'), 0), E.readAfter(path.join(base, 'no-such.events.ndjson'), 0), '事件文件不存在：同步/异步逐项等价');
  ok('⑤ 末条事件 > 64KB 与缺失文件：async 尾读仍正确、不整文件 readFile、与同步版等价');
}

// ===========================================================================
// ⑥ GET /api/session?limit=N：热路径只读尾部（不整文件 readFile）；结果与全量一致
// ===========================================================================
{
  Routes.clearMessageCountCache();
  const dir = path.join(base, 'limit-home');
  const sd = path.join(dir, 'sessions');
  fs.mkdirSync(sd, { recursive: true });
  E.setEventLogEnabled(false);
  const mixed = writeSession(path.join(sd, 'mixed.jsonl'), mixedMessages());
  // big.jsonl 以 system 开头：messageCount = 401（四类角色），chatCount/totalMessages = 400
  // （user/assistant）——用来钉住 totalMessages 口径不把 system/tool 计进去。
  const bigMsgs = [{ role: 'system', content: 'sys' }];
  for (let i = 0; i < 400; i += 1) {
    bigMsgs.push({ role: i % 2 ? 'assistant' : 'user', content: `m${i}:` + 'w'.repeat(4096) });
  }
  const big = writeSession(path.join(sd, 'big.jsonl'), bigMsgs);
  const bigSize = fs.statSync(big).size;
  assert.ok(bigSize > 1024 * 1024, '夹具前提：big.jsonl 必须 > 1MB');

  // 6a. 冷缓存 + limit：回退全量异步读（仍正确），并预热计数缓存
  const coldProbe = fsProbe([mixed]);
  let cold;
  let coldFileCalls = 0;
  try {
    cold = await getApi(dir, `file=mixed.jsonl&limit=2`);
    coldFileCalls = coldProbe.asyncReadFileCalls();
  } finally {
    coldProbe.restore();
  }
  assert.equal(cold.status, 200, '冷缓存 limit 必须 200');
  assert.deepEqual(cold.body.messages.map((/** @type {any} */ m) => m.content), ['u2', 'a2'], 'limit=2 返回最后 2 条 user/assistant（跳过 tool/system）');
  assert.equal(cold.body.totalMessages, 4, 'totalMessages=4（user/assistant 总数，不含 system/tool）');
  assert.equal(cold.body.truncated, true, 'total > limit → truncated=true');
  assert.ok(coldFileCalls >= 1, '冷缓存 limit 走全量异步读（允许 readFile 一次）');
  assert.ok(Routes.messageCountCacheKeys().includes(mixed), '冷缓存 limit 后必须预热计数缓存（后续可走尾读）');

  // 6b. 预热后 limit（small）：只读 tail（不得 readFile 整份）
  const probeSmall = fsProbe([mixed]);
  let warmSmall;
  try {
    warmSmall = await getApi(dir, `file=mixed.jsonl&limit=2`);
  } finally {
    probeSmall.restore();
  }
  assert.equal(warmSmall.status, 200, '热缓存 limit 必须 200');
  assert.deepEqual(warmSmall.body.messages, cold.body.messages, '热缓存 limit 与冷缓存结果逐项一致');
  assert.equal(warmSmall.body.totalMessages, 4, '热缓存 totalMessages 仍为 4');
  assert.equal(warmSmall.body.truncated, true, '热缓存 truncated 仍为 true');
  assert.equal(probeSmall.asyncReadFileCalls(), 0, '热缓存 limit 不得 readFile 整份会话');
  assert.equal(probeSmall.syncReadFileCalls(), 0, '热缓存 limit 不得 readFileSync');
  assert.equal(probeSmall.syncBytes(), 0, '热缓存 limit 不得有同步读字节');
  assert.ok(probeSmall.asyncBytes() <= fs.statSync(mixed).size, '小文件尾读读取字节不超过文件本身');
  assert.ok(Routes.messageCountCacheKeys().includes(mixed), '热缓存 limit 后计数缓存仍保留');

  // 6c. 预热后 limit（大文件）：只读尾部 64KB 块，不整文件读；与全量响应最后 N 条逐项一致
  //     先用 /api/sessions 预热 big.jsonl 的 chatCount（列表路径会整份异步计数，属预期）。
  const listRes = await getApi(dir, '');
  assert.equal(listRes.status, 200, '预热列表必须 200');
  assert.equal(listRes.body.sessions.find((/** @type {any} */ s) => s.file === 'big.jsonl')?.messageCount, 401, 'big.jsonl messageCount=401（四类角色总数，含 system）');
  const probeBig = fsProbe([big]);
  let limitedBig;
  let bigReadFileCalls = 0;
  let bigAsyncBytes = 0;
  try {
    limitedBig = await getApi(dir, 'file=big.jsonl&limit=2');
    bigReadFileCalls = probeBig.asyncReadFileCalls();
    bigAsyncBytes = probeBig.asyncBytes();
  } finally {
    probeBig.restore();
  }
  assert.equal(limitedBig.status, 200, '热缓存大文件 limit 必须 200');
  assert.deepEqual(
    limitedBig.body.messages.map((/** @type {any} */ m) => m.content),
    ['m398:' + 'w'.repeat(4096), 'm399:' + 'w'.repeat(4096)],
    'limit=2 必须返回最后 2 条消息（m398/m399）'
  );
  assert.equal(limitedBig.body.totalMessages, 400, '大文件 totalMessages=400');
  assert.equal(limitedBig.body.truncated, true, '大文件 total > limit → truncated=true');
  assert.equal(bigReadFileCalls, 0, '大文件 limit 热路径不得整文件 readFile');
  assert.ok(bigAsyncBytes <= 64 * 1024 + 4096, `大文件 limit 热路径只读尾块（实际 ${bigAsyncBytes}B，文件 ${bigSize}B）`);
  assert.ok(bigAsyncBytes < bigSize / 10, `大文件 limit 读字节必须远小于文件（${bigAsyncBytes} < ${Math.floor(bigSize / 10)}）`);

  // 与全量响应比较（不带 limit 的全量路径；此时缓存已预热，不会走尾读）
  const full = await getApi(dir, 'file=big.jsonl');
  assert.equal(full.status, 200, '不带 limit 的 /api/session 必须 200');
  assert.equal('totalMessages' in full.body, false, '不带 limit 时响应不得新增 totalMessages');
  assert.equal('truncated' in full.body, false, '不带 limit 时响应不得新增 truncated');
  assert.deepEqual(limitedBig.body.messages, full.body.messages.slice(-2), 'limit=2 的消息必须与全量响应最后 2 条逐项一致');
  assert.deepEqual(
    { workspace: limitedBig.body.workspace, taskState: limitedBig.body.taskState, lastEventSeq: limitedBig.body.lastEventSeq },
    { workspace: full.body.workspace, taskState: full.body.taskState, lastEventSeq: full.body.lastEventSeq },
    'limit 热路径的 workspace/taskState/lastEventSeq 必须与全量响应一致'
  );

  // 6d. limit > total：truncated=false，返回全部 user/assistant，total 仍为总数
  const wide = await getApi(dir, 'file=mixed.jsonl&limit=99');
  assert.equal(wide.status, 200, 'limit>total 必须 200');
  assert.equal(wide.body.totalMessages, 4, 'limit>total：totalMessages 仍为 4');
  assert.equal(wide.body.truncated, false, 'limit>total：truncated=false');
  assert.equal(wide.body.messages.length, 4, 'limit>total：返回全部 4 条 user/assistant');
  assert.ok(wide.body.messages.some((/** @type {any} */ m) => m.content === 'a2'), 'limit>total：返回内容正确');

  // 6e. 非法 limit：在读取任何文件之前 400（探针字节必须为 0）
  const probeBad = fsProbe([big]);
  let badStatuses = [];
  let badBytes = 0;
  try {
    for (const bad of ['abc', '0', '-1', '1.5']) {
      const r = await getApi(dir, `file=big.jsonl&limit=${bad}`);
      badStatuses.push(r.status);
    }
    badBytes = probeBad.asyncBytes() + probeBad.syncBytes();
  } finally {
    probeBad.restore();
  }
  assert.deepEqual(badStatuses, [400, 400, 400, 400], '非法 limit（abc/0/-1/1.5）必须全部 400');
  assert.equal(badBytes, 0, '非法 limit 必须在任何文件读取之前返回 400（读取字节必须为 0）');
  ok('⑥ /api/session?limit=N：冷缓存全量回退+预热；热路径只读尾块（≤64KB+4KB、< 全文件 1/10）；全量/limit 逐项一致；非法 limit 零读取 400');
}

// ===========================================================================
// ⑦ limit 尾读的边界：坏行 / 仅尾部 / 空会话 / 缺失文件
// ===========================================================================
{
  Routes.clearMessageCountCache();
  const dir = path.join(base, 'limit-edge-home');
  const sd = path.join(dir, 'sessions');
  fs.mkdirSync(sd, { recursive: true });
  const corrupt = path.join(sd, 'corrupt.jsonl');
  fs.writeFileSync(
    corrupt,
    [
      JSON.stringify({ role: 'user', content: 'c1' }),
      '{not-json',
      JSON.stringify({ role: 'assistant', content: 'c2' }),
      JSON.stringify({ role: 'user', content: 'c3' }),
      '{"seq":9,"type":"broken"',
    ].join('\n') + '\n'
  );
  // 先通过列表预热（坏行跳过：messageCount/chatCount=3）
  const list = await getApi(dir, '');
  assert.equal(list.status, 200, '含坏行会话列表必须 200');
  assert.equal(list.body.sessions[0]?.messageCount, 3, '坏行跳过：messageCount=3（不含坏行）');
  const limited = await getApi(dir, 'file=corrupt.jsonl&limit=2');
  assert.equal(limited.status, 200, '含坏行会话 limit 必须 200');
  assert.deepEqual(limited.body.messages.map((/** @type {any} */ m) => m.content), ['c2', 'c3'], '坏行/尾部半截行跳过，返回最后 2 条有效消息');
  assert.equal(limited.body.totalMessages, 3, '坏行会话 totalMessages=3');
  assert.equal(limited.body.truncated, true, '坏行会话 truncated=true');

  const empty = writeSession(path.join(sd, 'empty.jsonl'), []);
  const emptyList = await getApi(dir, '');
  assert.equal(emptyList.status, 200, '空会话列表必须 200');
  const emptyLimit = await getApi(dir, 'file=empty.jsonl&limit=2');
  assert.equal(emptyLimit.status, 200, '空会话 limit 必须 200');
  assert.deepEqual(emptyLimit.body.messages, [], '空会话 limit messages=[]');
  assert.equal(emptyLimit.body.totalMessages, 0, '空会话 totalMessages=0');
  assert.equal(emptyLimit.body.truncated, false, '空会话 truncated=false');
  assert.equal(fs.statSync(empty).size, 0, '夹具前提：empty.jsonl 为空文件');

  const missing = await getApi(dir, 'file=no-such.jsonl&limit=2');
  assert.equal(missing.status, 404, '不存在的会话 + limit → 404');
  ok('⑦ limit 尾读边界：坏行/尾部半截行跳过、空会话 totalMessages=0/truncated=false、缺失会话 404');
}

// ===========================================================================
// ⑧ searchSessionsAsync：空关键词的列表遍历也走异步版
// ===========================================================================
{
  const dir = path.join(base, 'search-home');
  const sd = path.join(dir, 'sessions');
  fs.mkdirSync(sd, { recursive: true });
  const f = writeSession(path.join(sd, 's.jsonl'), [{ role: 'user', content: 'keyword-alpha' }]);
  const restore = forbidSyncReads([dir, sd, f]);
  let rows;
  try {
    rows = await S.searchSessionsAsync(dir, '');
  } finally {
    restore();
  }
  assert.equal(rows.length, 1, 'searchSessionsAsync 空关键词返回会话列表');
  assert.equal(rows[0].name, 's.jsonl', 'searchSessionsAsync 返回会话名');
  ok('⑧ searchSessionsAsync：空关键词列表遍历走异步 readdir/stat（同步读被禁仍成功）');
}

console.log(`\nsession-read-perf：${passed} 项全部通过`);
