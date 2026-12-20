// M-02（v0.12.6，v0.12.5 完整审计 M-02）：分享创建/撤销未持同步写锁 → shares.json 读改写竞态。
//
// 缺陷：`doShareCreate` / `doShareRevoke` 此前在锁外 `readShares()` → 改 → `writeShares()`；
// 同一把 `withWriteLock`（doShareAccept / 注册 / 配对 / 改密都用）没包住它们。只要两个写方
// 基于同一份旧快照先后写回，就会丢分享（create/create）或让已撤销的分享"复活"（create/revoke）。
// 修复：两个函数都进 withWriteLock，并在**锁内**重新读 shares.json 后再改；路由 await 其结果。
//
// 本套件钉住：
//   ① 并发 create/create：N 个分享全部落盘、shareId 互不重复；
//   ② 并发 create/revoke：被撤销的 shareId 最终一定不在 shares.json（不被旧快照写回）；
//   ③ 并发 revoke/accept：撤销后 shareId 绝不复活；accept 若输掉竞争必须 404 且不留半套记账；
//   ④ 撤销后再 accept 仍 404（不会因 accepted 残留而复活）；
//   ⑤ 源码级守卫：两个函数都包在 withWriteLock 内、readShares 在锁内、路由 await。
// 运行：node test/sync-share-lock.js（真实 HTTP 同步服务 + 临时数据目录，离线）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

process.env.MINGDAO_SYNC_REGISTRATION = 'open';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const syncServerPath = path.join(srcDir, 'sync-server.js');
const { runSyncServer } = await import(pathToFileURL(syncServerPath).href);

let passed = 0;
/** @param {string} name */
const ok = (name) => {
  passed += 1;
  console.log(`  ✓ ${name}`);
};

/** @param {number} port @param {string} pathname @param {any} body @param {string} [token] */
function post(port, pathname, body, token) {
  const data = JSON.stringify(body ?? {});
  return new Promise((resolve, reject) => {
    /** @type {any} */
    const headers = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), Connection: 'close' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: pathname, headers, agent: false }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (d) => (text += d));
      res.on('end', () => {
        /** @type {any} */
        let json = null;
        try {
          json = text ? JSON.parse(text) : null;
        } catch {}
        resolve({ status: Number(res.statusCode), text, json });
      });
    });
    req.setTimeout(8000, () => req.destroy(new Error(`请求超时：${pathname}`)));
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdh-share-lock-'));
const srv = runSyncServer({ port: 0, host: '127.0.0.1', dataDir });
await new Promise((resolve, reject) => {
  srv.once('listening', resolve);
  srv.once('error', reject);
});
const port = srv.address().port;

const sharesPath = path.join(dataDir, 'shares.json');
const acceptedPath = path.join(dataDir, 'accepted.json');
/** @returns {any} */
const readJsonFile = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));

/** @param {string} username @param {string} password @param {string} [deviceName] */
async function registerAndPair(username, password, deviceName = 'device') {
  const reg = await post(port, '/api/register', { username, password });
  assert.equal(reg.status, 200, `前置：注册 ${username} 应成功（${reg.status} ${reg.text}）`);
  const pair = await post(port, '/api/pair', { username, password, deviceName });
  assert.equal(pair.status, 200, `前置：配对 ${username} 应成功（${pair.status} ${pair.text}）`);
  return String(pair.json.token);
}

/** 在 owner 的数据目录里放一个会话文件（share-create 只查存在，accept 只读原文）。 @param {string} user @param {string} name @param {string} content */
function putSession(user, name, content) {
  const dir = path.join(dataDir, 'data', user, 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), content, { mode: 0o600 });
}

try {
  const alice = await registerAndPair('alice', 'alice-password-1', 'alice-dev');
  const bob = await registerAndPair('bob', 'bob-password-1', 'bob-dev');

  // =========================================================================
  // ① 并发 create/create：8 个分享必须全部落盘（旧实现/锁外快照会互相覆盖而丢分享）
  // =========================================================================
  putSession('alice', 'c1.jsonl', JSON.stringify({ role: 'user', content: '并发创建' }) + '\n');
  const N = 8;
  const created = await Promise.all(
    Array.from({ length: N }, () => post(port, '/api/share/create', { name: 'c1.jsonl' }, alice))
  );
  for (const r of created) assert.equal(r.status, 200, `C1：并发 create 应全部 200（实际 ${r.status} ${r.text}）`);
  const createdIds = created.map((r) => String(r.json?.shareId || ''));
  assert.equal(new Set(createdIds).size, N, 'C1：N 个 create 的 shareId 必须互不重复');
  assert.ok(createdIds.every((id) => /^[0-9a-f]{16}$/.test(id)), 'C1：shareId 应为 16 位 hex');
  const sharesAfterCreate = readJsonFile(sharesPath);
  for (const id of createdIds) {
    assert.equal(sharesAfterCreate[id]?.owner, 'alice', `C1：share ${id} 必须落盘且 owner=alice`);
    assert.equal(sharesAfterCreate[id]?.name, 'c1.jsonl', `C1：share ${id} 的 name 必须正确`);
  }
  // 列表接口也必须能看到全部（读的是同一份 shares.json）。
  const list1 = await post(port, '/api/share/list', {}, alice);
  assert.equal(list1.status, 200, 'C1：share/list 应 200');
  assert.equal(
    (list1.json?.mine || []).filter((/** @type {any} */ s) => s.name === 'c1.jsonl').length,
    N,
    'C1：share/list 应列出全部 N 个分享'
  );
  ok(`① 并发 create/create：${N} 个分享全部落盘、shareId 不重复、列表一致`);

  // =========================================================================
  // ② 并发 create/revoke：被撤销的 shareId 最终绝不能被旧快照写回
  // =========================================================================
  putSession('alice', 'c2.jsonl', JSON.stringify({ role: 'user', content: '创建撤销' }) + '\n');
  const s1 = await post(port, '/api/share/create', { name: 'c2.jsonl' }, alice);
  assert.equal(s1.status, 200, 'C2 前置：创建旧分享应 200');
  const victimId = String(s1.json.shareId);
  const [revokeRes, createRes] = await Promise.all([
    post(port, '/api/share/revoke', { shareId: victimId }, alice),
    post(port, '/api/share/create', { name: 'c2.jsonl' }, alice),
  ]);
  assert.equal(revokeRes.status, 200, `C2：并发 revoke 应 200（实际 ${revokeRes.status} ${revokeRes.text}）`);
  assert.equal(createRes.status, 200, `C2：并发 create 应 200（实际 ${createRes.status} ${createRes.text}）`);
  const newId = String(createRes.json.shareId);
  assert.notEqual(newId, victimId, 'C2：新分享 id 不得等于被撤销的 id');
  const sharesAfterRace = readJsonFile(sharesPath);
  assert.equal(victimId in sharesAfterRace, false, 'C2：被撤销的分享不得被并发 create 的旧快照写回复活');
  assert.equal(sharesAfterRace[newId]?.owner, 'alice', 'C2：并发创建的新分享必须落盘');
  assert.equal(
    Object.values(sharesAfterRace).filter((/** @type {any} */ s) => s?.name === 'c2.jsonl').length,
    1,
    'C2：c2.jsonl 最终应只剩 1 个分享（新 id）'
  );
  ok('② 并发 create/revoke：被撤销的 shareId 不复活，新分享仍在（最终恰好 1 个）');

  // =========================================================================
  // ③ 并发 revoke/accept：撤销后 shareId 绝不复活；accept 输掉竞争要 404 且不留半套
  // =========================================================================
  putSession('alice', 'c3.jsonl', JSON.stringify({ role: 'user', content: '撤销与接受' }) + '\n');
  const s3 = await post(port, '/api/share/create', { name: 'c3.jsonl' }, alice);
  assert.equal(s3.status, 200, 'C3 前置：创建分享应 200');
  const id3 = String(s3.json.shareId);
  const [revoke3, accept3] = await Promise.all([
    post(port, '/api/share/revoke', { shareId: id3 }, alice),
    post(port, '/api/share/accept', { shareId: id3 }, bob),
  ]);
  assert.equal(revoke3.status, 200, `C3：并发 revoke 应 200（实际 ${revoke3.status} ${revoke3.text}）`);
  assert.ok([200, 404].includes(accept3.status), `C3：accept 只能是 200（先到）或 404（已被并发撤销），实际 ${accept3.status} ${accept3.text}`);
  const sharesAfter3 = readJsonFile(sharesPath);
  assert.equal(id3 in sharesAfter3, false, 'C3：撤销后的 shareId 绝不能被 accept 写回 shares.json（不得复活）');
  const acceptedAfter3 = fs.existsSync(acceptedPath) ? readJsonFile(acceptedPath) : {};
  const bobDir = path.join(dataDir, 'data', 'bob', 'sessions');
  const bobGotFile = fs.existsSync(path.join(bobDir, 'c3.jsonl'));
  if (accept3.status === 200) {
    assert.equal(accept3.json?.savedAs, 'c3.jsonl', 'C3：accept 成功时 savedAs 应为 c3.jsonl');
    assert.equal(acceptedAfter3?.bob?.[id3]?.owner, 'alice', 'C3：accept 成功时应记 accepted（owner=alice）');
    assert.ok(bobGotFile, 'C3：accept 成功时应落盘会话副本');
    assert.ok(fs.readFileSync(path.join(bobDir, 'c3.jsonl'), 'utf8').includes('撤销与接受'), 'C3：副本内容应来自源会话');
  } else {
    assert.equal(acceptedAfter3?.bob?.[id3], undefined, 'C3：accept 404 时不得留下 accepted 记账');
    assert.equal(bobGotFile, false, 'C3：accept 404 时不得落盘半套会话文件');
  }
  ok('③ 并发 revoke/accept：shareId 不复活；accept 输掉竞争时 404 且 accepted/文件均无残留');

  // =========================================================================
  // ④ 撤销后再 accept：必须 404，且 shares.json 仍无该 id（不会被旧 accepted 带回）
  // =========================================================================
  const again = await post(port, '/api/share/accept', { shareId: id3 }, bob);
  assert.equal(again.status, 404, `C4：已撤销的分享再次 accept 应 404（实际 ${again.status} ${again.text}）`);
  assert.equal(id3 in readJsonFile(sharesPath), false, 'C4：再次 accept 后 shares.json 仍不得出现已撤销 id');
  ok('④ 撤销后再 accept 仍 404，已撤销 shareId 不会因 accepted 残留而复活');

  // =========================================================================
  // ⑤ 源码级守卫：两个函数都在 withWriteLock 内、锁内重读 shares、路由 await
  // =========================================================================
  {
    const src = fs.readFileSync(syncServerPath, 'utf8').replace(/\r\n?/g, '\n');
    /** @param {string} name */
    const bodyOf = (name) => {
      const m = src.match(new RegExp(`function ${name}\\([^)]*\\)\\s*\\{`));
      if (!m) return '';
      const open = src.indexOf('{', m.index);
      let depth = 0;
      for (let i = open; i < src.length; i += 1) {
        if (src[i] === '{') depth += 1;
        else if (src[i] === '}') {
          depth -= 1;
          if (depth === 0) return src.slice(open, i + 1);
        }
      }
      return '';
    };
    for (const fn of ['doShareCreate', 'doShareRevoke']) {
      const body = bodyOf(fn);
      assert.ok(body.length > 0, `S1：应能定位 ${fn} 的函数体`);
      const lockAt = body.indexOf('withWriteLock(');
      assert.ok(lockAt >= 0, `S2：${fn} 必须在 withWriteLock 内执行（M-02 写锁）`);
      const readAt = body.indexOf('readShares()');
      assert.ok(readAt >= 0, `S3：${fn} 必须在锁内读取 shares`);
      assert.ok(readAt > lockAt, `S4：${fn} 的 readShares() 必须位于 withWriteLock 内（锁内重读，而非锁外快照）`);
      const before = body.slice(0, lockAt);
      assert.equal(/readShares\s*\(/.test(before), false, `S5：${fn} 不得在拿锁前先读 shares（旧快照写回）`);
    }
    assert.ok(/await doShareCreate\(/.test(src), 'S6：/api/share/create 路由必须 await doShareCreate（写锁是 async）');
    assert.ok(/await doShareRevoke\(/.test(src), 'S7：/api/share/revoke 路由必须 await doShareRevoke（写锁是 async）');
  }
  ok('⑤ 源码守卫：doShareCreate/doShareRevoke 均在 withWriteLock 内重读 shares，路由均 await');

  console.log(`\nsync-share-lock：全部通过（${passed} 组） ✓`);
} finally {
  srv.closeAllConnections?.();
  await new Promise((resolve) => srv.close(() => resolve(undefined)));
  fs.rmSync(dataDir, { recursive: true, force: true });
}
