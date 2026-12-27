// v0.13.0（报告1 MDH-L-007）回归：会话消息计数缓存必须有界、可 reconcile、外部删除不残留。
//
// 旧缺陷：`src/web/routes/domains/sessions.js` 的 `messageCountCache` 是模块级 Map，没有容量
// 上限/LRU，也没有按当前目录 reconcile；长期运行 + 外部删除/批量变化时历史键只增不减。
// 修法（v0.13.0）：
//   · 有界 LRU 500 条：命中/写入都移到队尾，超上限淘汰最旧；
//   · stat/读取失败（外部删除/不可读）时立刻删除该键；
//   · GET /api/sessions 按当前 sessions 目录真实文件集合 reconcile；
//   · 外部删除后以相同 mtime+size 重建的文件不得命中旧计数（必须重新读）。
//
// 运行：node test/session-message-cache.js（真实临时会话文件；10 万键压力用只读 fs 假体）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const Routes = await import(pathToFileURL(path.join(srcDir, 'web', 'routes', 'domains', 'sessions.js')).href);

let passed = 0;
/** @param {string} name */
function ok(name) {
  passed += 1;
  console.log(`  ✓ ${name}`);
}

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-msgcount-cache-'));
let seq = 0;
/** 每个场景独立 home（sessions 目录 + 独立缓存键命名空间）。 */
function freshHome(/** @type {string} */ tag) {
  const dir = path.join(base, `${tag}-${seq}`);
  seq += 1;
  fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true });
  return dir;
}
/** @param {string} home @param {string} name @param {number} count */
function writeSession(home, name, count) {
  const file = path.join(home, 'sessions', name);
  const lines = [];
  for (let i = 0; i < count; i += 1) lines.push(JSON.stringify({ role: i % 2 ? 'assistant' : 'user', content: `m${i}` }));
  fs.writeFileSync(file, lines.join('\n') + '\n');
  return file;
}
/** @param {string} file @param {number} sec */
function pinMtime(file, sec) {
  fs.utimesSync(file, sec, sec);
}

const LIMIT = Routes.MESSAGE_COUNT_CACHE_LIMIT;

// ===========================================================================
// ① 常量 + 清空入口（测试基础设施）
// ===========================================================================
{
  assert.ok(Number.isInteger(LIMIT) && LIMIT > 0 && LIMIT <= 1000, `缓存上限应为 1..1000 的整数（实际 ${LIMIT}）`);
  assert.equal(typeof Routes.reconcileMessageCountCache, 'function', '必须导出 reconcileMessageCountCache');
  assert.equal(typeof Routes.messageCountCacheKeys, 'function', '必须导出 messageCountCacheKeys（可观测容量）');
  Routes.clearMessageCountCache();
  assert.deepEqual(Routes.messageCountCacheKeys(), [], '清空后缓存应为空');
  ok(`L-007① 有界容量常量存在且合理（LIMIT=${LIMIT}），缓存可观测/可清空`);
}

// ===========================================================================
// ② 超上限：LRU 淘汰最旧；命中刷新最近使用
// ===========================================================================
{
  Routes.clearMessageCountCache();
  const home = freshHome('lru');
  const files = [];
  for (let i = 0; i < LIMIT; i += 1) {
    const f = writeSession(home, `s-${String(i).padStart(4, '0')}.jsonl`, 1);
    files.push(f);
    assert.equal(Routes.sessionMessageCount(f), 1, `冷读 ${i} 应返回 1`);
  }
  let keys = Routes.messageCountCacheKeys();
  assert.equal(keys.length, LIMIT, `填满后缓存应恰为 LIMIT=${LIMIT}（实际 ${keys.length}）`);
  assert.equal(keys[0], files[0], 'LRU 顺序：最旧键在最前');
  assert.equal(keys[keys.length - 1], files[LIMIT - 1], 'LRU 顺序：最新键在最后');
  ok('L-007② 填满 LIMIT 条：缓存容量恰为上限（不多存、不少存）');

  // 访问最旧键 → 移到队尾（LRU），再插入新键时淘汰的应是原第二旧键而不是它。
  assert.equal(Routes.sessionMessageCount(files[0]), 1, '命中旧键');
  keys = Routes.messageCountCacheKeys();
  assert.equal(keys[keys.length - 1], files[0], '命中必须把键移到队尾（最近使用）');
  const extra = writeSession(home, 's-extra.jsonl', 1);
  assert.equal(Routes.sessionMessageCount(extra), 1);
  keys = Routes.messageCountCacheKeys();
  assert.equal(keys.length, LIMIT, '超上限后容量仍应为 LIMIT');
  assert.ok(keys.includes(files[0]), '被再次访问过的旧键（最近使用）不得被淘汰');
  assert.ok(!keys.includes(files[1]), '真正最旧的键（第二旧）必须被淘汰');
  assert.equal(keys[keys.length - 1], extra, '新写入键在队尾');
  ok('L-007③ 超上限淘汰最旧键；命中会刷新 LRU（淘汰的是真正最久未用者）');
}

// ===========================================================================
// ③ 外部删除：不返回旧计数；同 mtime+size 重建必须重读
// ===========================================================================
{
  Routes.clearMessageCountCache();
  const home = freshHome('external');
  const sec = Math.floor(Date.now() / 1000) - 30;
  const one = JSON.stringify({ role: 'user', content: 'A'.repeat(80) }) + '\n';
  const twoBase = JSON.stringify({ role: 'user', content: 'A' }) + '\n' + JSON.stringify({ role: 'assistant', content: '' }) + '\n';
  const pad = one.length - twoBase.length;
  assert.ok(pad >= 0, '前置：两消息版本不更长');
  const two =
    JSON.stringify({ role: 'user', content: 'A' }) +
    '\n' +
    JSON.stringify({ role: 'assistant', content: ' '.repeat(pad) }) +
    '\n';
  assert.equal(Buffer.byteLength(two), Buffer.byteLength(one), '前置：两版字节数必须相同（同 size）');

  const file = path.join(home, 'sessions', 'external.jsonl');
  fs.writeFileSync(file, one);
  pinMtime(file, sec);
  assert.equal(Routes.sessionMessageCount(file), 1, '冷读 1 条');
  assert.deepEqual(Routes.messageCountCacheKeys(), [file], '缓存已写入');

  // 外部删除 → 再查询必须返回 0，且键不得留在缓存里。
  fs.unlinkSync(file);
  assert.equal(Routes.sessionMessageCount(file), 0, '外部删除后必须返回 0（不得回旧计数）');
  assert.deepEqual(Routes.messageCountCacheKeys(), [], '外部删除后旧键必须被清掉（不残留）');
  ok('L-007④ 外部删除后不返回旧计数，且缓存键立即清除（不残留）');

  // 外部删除后再以相同 mtime/size 重建：删除时的查询已清键 → 必须重读得到 2。
  fs.writeFileSync(file, one);
  pinMtime(file, sec);
  assert.equal(Routes.sessionMessageCount(file), 1, '重建（1 条）缓存');
  fs.unlinkSync(file);
  assert.equal(Routes.sessionMessageCount(file), 0, '再次外部删除后查询返回 0 并清键');
  fs.writeFileSync(file, two);
  pinMtime(file, sec);
  assert.equal(Routes.sessionMessageCount(file), 2, '同 mtime+size 重建（2 条）必须重读，不能命中旧计数 1');
  ok('L-007⑤ 外部删除后以相同 mtime+size 重建：必须重读新内容（同 size 不误命中旧计数）');

  // reconcile 路径：文件被外部删除但期间没调用过 sessionMessageCount（键还在）→
  // reconcile 必须按当前目录清掉；之后再重建同 mtime+size 文件同样返回新计数。
  Routes.clearMessageCountCache();
  const file2 = path.join(home, 'sessions', 'external2.jsonl');
  fs.writeFileSync(file2, one);
  pinMtime(file2, sec);
  assert.equal(Routes.sessionMessageCount(file2), 1, '重建 1 条缓存');
  fs.unlinkSync(file2);
  const removed = Routes.reconcileMessageCountCache(home);
  assert.equal(removed, 1, `reconcile 应清掉 1 个外部删除的键（实际 ${removed}）`);
  assert.ok(!Routes.messageCountCacheKeys().includes(file2), '外部删除的键必须被 reconcile 清掉');
  fs.writeFileSync(file2, two);
  pinMtime(file2, sec);
  assert.equal(Routes.sessionMessageCount(file2), 2, 'reconcile 后同 mtime+size 重建必须重读（得到 2）');
  ok('L-007⑥ reconcile 按当前目录真实文件集合清理外部删除的键，重建后计数新鲜');
}

// ===========================================================================
// ④ reconcile 隔离：只清本 home 的键；存活文件保留；目录不可读时不清空缓存
// ===========================================================================
{
  Routes.clearMessageCountCache();
  const homeA = freshHome('iso-a');
  const homeB = freshHome('iso-b');
  const liveA = writeSession(homeA, 'live.jsonl', 1);
  const goneA = writeSession(homeA, 'gone.jsonl', 1);
  const liveB = writeSession(homeB, 'live.jsonl', 1);
  assert.equal(Routes.sessionMessageCount(liveA), 1);
  assert.equal(Routes.sessionMessageCount(goneA), 1);
  assert.equal(Routes.sessionMessageCount(liveB), 1);
  fs.unlinkSync(goneA);
  const removed = Routes.reconcileMessageCountCache(homeA);
  assert.equal(removed, 1, '只应清理 homeA 中已删除的 1 个键');
  const keys = Routes.messageCountCacheKeys();
  assert.ok(keys.includes(liveA), 'homeA 的存活文件必须保留');
  assert.ok(keys.includes(liveB), 'homeB 的缓存键绝不能被 homeA 的 reconcile 误删');
  assert.ok(!keys.includes(goneA), 'homeA 已删除的键必须清掉');
  ok('L-007⑦ reconcile 只清本 home 的失效键（存活文件与其他 home 不受影响）');

  // 目录不可读/不存在：readdir 失败时不得清空整张缓存（返回 0，键原样）。
  const before = Routes.messageCountCacheKeys().length;
  const missing = path.join(base, 'does-not-exist-home');
  const removedMissing = Routes.reconcileMessageCountCache(missing);
  assert.equal(removedMissing, 0, '目录不存在时 reconcile 返回 0');
  assert.equal(Routes.messageCountCacheKeys().length, before, 'readdir 失败不得误清缓存');
  ok('L-007⑧ 会话目录暂时不可读/不存在时 reconcile 不动缓存（不因一次故障清空）');
}

// ===========================================================================
// ⑤ 路由级：GET /api/sessions 真的调用 reconcile（外部删除后列表不残留旧键）
// ===========================================================================
{
  Routes.clearMessageCountCache();
  const home = freshHome('route');
  const sec = Math.floor(Date.now() / 1000) - 20;
  const one = JSON.stringify({ role: 'user', content: 'R'.repeat(80) }) + '\n';
  const twoBase = JSON.stringify({ role: 'user', content: 'R' }) + '\n' + JSON.stringify({ role: 'assistant', content: '' }) + '\n';
  const pad = one.length - twoBase.length;
  const two =
    JSON.stringify({ role: 'user', content: 'R' }) +
    '\n' +
    JSON.stringify({ role: 'assistant', content: ' '.repeat(pad) }) +
    '\n';
  assert.equal(Buffer.byteLength(two), Buffer.byteLength(one), '前置：两版字节数相同');
  const fileA = writeSession(home, 'a.jsonl', 1);
  const fileB = path.join(home, 'sessions', 'b.jsonl');
  fs.writeFileSync(fileB, one);
  pinMtime(fileB, sec);

  /** @type {any} */ let body = null;
  const ctx = { req: {}, res: {}, method: 'GET', p: '/api/sessions', url: new URL('http://x/api/sessions') };
  const deps = { home, state: {}, draftTexts: new Map(), cfg: {} };
  const shared = {
    json: (/** @type {any} */ _res, /** @type {any} */ _code, /** @type {any} */ b) => {
      body = b;
    },
    readBody: async () => ({}),
    MAX_API_BODY: 1024 * 1024,
  };
  const hit = await Routes.handle(ctx, deps, shared);
  assert.equal(hit, true, 'GET /api/sessions 必须命中处理');
  assert.ok(Array.isArray(body?.sessions), '/api/sessions 应返回 sessions 数组');
  assert.equal(body.sessions.find((/** @type {any} */ s) => s.file === 'b.jsonl')?.messageCount, 1, '首轮列表 b.jsonl 计数为 1');
  assert.ok(Routes.messageCountCacheKeys().includes(fileB), '首轮列表后 b.jsonl 进入缓存');

  // 外部删除 b.jsonl → 再拉一次列表：reconcile 必须把它从缓存里清掉（不留旧键）。
  fs.unlinkSync(fileB);
  const hit2 = await Routes.handle(ctx, deps, shared);
  assert.equal(hit2, true, '第二次 GET /api/sessions 必须命中');
  assert.ok(!body.sessions.some((/** @type {any} */ s) => s.file === 'b.jsonl'), '外部删除后列表不再含 b.jsonl');
  assert.ok(!Routes.messageCountCacheKeys().includes(fileB), 'GET /api/sessions 必须 reconcile 掉外部删除的缓存键');
  assert.ok(Routes.messageCountCacheKeys().includes(fileA), '存活会话 a.jsonl 的缓存保留');

  // 同 mtime+size 重建 b.jsonl（2 条）→ 再拉列表必须读到 2（旧键已被 reconcile 清掉）。
  fs.writeFileSync(fileB, two);
  pinMtime(fileB, sec);
  const hit3 = await Routes.handle(ctx, deps, shared);
  assert.equal(hit3, true, '第三次 GET /api/sessions 必须命中');
  assert.equal(body.sessions.find((/** @type {any} */ s) => s.file === 'b.jsonl')?.messageCount, 2, '外部重建（同 mtime+size）后列表必须读到新计数 2');
  ok('L-007⑨ GET /api/sessions 按当前文件集合 reconcile；外部删除后不返回旧计数，重建读到新值');
}

// ===========================================================================
// ⑥ 压力：10 万键只保留 LIMIT 条（用只读 fs 假体，不落 10 万文件）
// ===========================================================================
{
  Routes.clearMessageCountCache();
  const home = freshHome('stress');
  const dir = path.join(home, 'sessions');
  const realRead = fs.readFileSync;
  const fakeLine = '{"role":"user","content":"x"}\n';
  // 只拦截本场景的虚拟路径：读取永远返回 1 条消息；stat 由调用方传入（无需真实文件）。
  fs.readFileSync = /** @type {any} */ (
    (/** @type {any} */ p, /** @type {any} */ ...rest) => {
      if (typeof p === 'string' && p.startsWith(dir + path.sep)) return fakeLine;
      return realRead.call(fs, p, ...rest);
    }
  );
  try {
    const before = process.memoryUsage().heapUsed;
    const N = 100000;
    for (let i = 0; i < N; i += 1) {
      const f = path.join(dir, `stress-${i}.jsonl`);
      Routes.sessionMessageCount(f, { mtimeMs: 1000 + i, size: 100 + i });
    }
    const after = process.memoryUsage().heapUsed;
    const keys = Routes.messageCountCacheKeys();
    assert.equal(keys.length, LIMIT, `10 万键压力后缓存必须仍为 LIMIT=${LIMIT}（实际 ${keys.length}）`);
    assert.ok(keys.includes(path.join(dir, 'stress-99999.jsonl')), '最新键必须保留');
    assert.ok(!keys.includes(path.join(dir, 'stress-0.jsonl')), '最旧键必须已淘汰');
    const grewMb = (after - before) / 1048576;
    assert.ok(grewMb < 80, `10 万键后堆增长应有界（实际 +${grewMb.toFixed(1)}MB）`);
    ok(`L-007⑩ 10 万键压力：缓存恒为 ${LIMIT} 条、最旧淘汰、堆增长 ${grewMb.toFixed(1)}MB（有界）`);
  } finally {
    fs.readFileSync = realRead;
    Routes.clearMessageCountCache();
  }
}

console.log(`\nsession-message-cache：${passed} 项全部通过`);
