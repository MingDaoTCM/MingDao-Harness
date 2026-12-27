// v0.13.0（报告3 M-07）回归：同步多文件操作必须有跨文件事务/补偿，第二次写失败要按原字节回滚，
// 并公开降级状态（rollback / degraded / failedFile / committed + 日志）。
//
// 覆盖三条审计点名的多文件路径（都做「第二写失败注入」）：
//   · 改密：users.json → devices.json
//   · push：会话文件 → meta.json
//   · delete：删会话文件 → meta.json
// 外加：pair 旧 sha256 升级（users → devices）、准备阶段失败、读回校验失败、第一写失败、
// 回滚本身失败时的 degraded 公开状态，以及正常路径无 tmp 残留/后续可恢复。
//
// 注入方式（同进程、只命中指定目标，跨平台）：
//   · fs.renameSync 目标为 devices.json / meta.json 时抛 ENOSPC（「第二写」提交失败）；
//   · fs.openSync 目标为 devices.json.txn-* 时抛 ENOSPC（准备阶段 tmp 写失败）；
//   · fs.readFileSync 目标为 meta.json.txn-* 时返回被截断字节（读回校验失败）。
// 用 ENOSPC 而非 EACCES：EACCES 在 atomicWriteFileSync 里会走 2s 瞬时重试，ENOSPC 立即失败。
//
// 运行：node test/sync-transaction.js（真实 HTTP 同步服务 + 临时数据目录，离线）
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

process.env.MINGDAO_SYNC_REGISTRATION = 'open';
process.env.SYNC_TRUST_PROXY = '1'; // 让每个请求用不同 XFF 避开来源桶（限流不在本套件范围）
process.env.SYNC_REQUESTS_PER_MIN = '10000';
process.env.SYNC_QUOTA_MB_PER_DAY = '0';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const { runSyncServer } = await import(pathToFileURL(path.join(srcDir, 'sync-server.js')).href);

let passed = 0;
/** @param {string} name */
function ok(name) {
  passed += 1;
  console.log(`  ✓ ${name}`);
}

let xffSeq = 0;
/** 每个请求换一个来源 IP（SYNC_TRUST_PROXY=1 下取 XFF 最右一跳），避免触发来源桶。 */
function nextXff() {
  xffSeq = (xffSeq % 240) + 1;
  return `198.51.100.${xffSeq}`;
}

/**
 * @param {number} port @param {string} method @param {string} pathname
 * @param {{body?: any, token?: string}} [opts]
 */
function request(port, method, pathname, opts = {}) {
  const data = opts.body === undefined ? null : JSON.stringify(opts.body);
  return new Promise((resolve, reject) => {
    /** @type {any} */
    const headers = { Connection: 'close', 'X-Forwarded-For': nextXff() };
    if (data !== null) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(data);
    }
    if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
    const req = http.request({ host: '127.0.0.1', port, method, path: pathname, headers, agent: false }, (res) => {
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
    req.setTimeout(8000, () => req.destroy(new Error(`请求超时：${method} ${pathname}`)));
    req.on('error', reject);
    if (data !== null) req.write(data);
    req.end();
  });
}
/** @param {number} port @param {string} pathname @param {any} body @param {string} [token] */
const post = (port, pathname, body, token) => request(port, 'POST', pathname, { body, token });

/** 起一个真实同步服务（临时数据目录），结束后关闭并清理。 */
async function withServer(seed, fn) {
  if (typeof seed === 'function' && fn === undefined) {
    fn = seed;
    seed = null;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdh-sync-txn-'));
  if (seed) seed(dir);
  const srv = runSyncServer({ port: 0, host: '127.0.0.1', dataDir: dir });
  await new Promise((resolve, reject) => {
    srv.once('listening', resolve);
    srv.once('error', reject);
  });
  const port = /** @type {any} */ (srv.address()).port;
  try {
    return await fn({ dir, port });
  } finally {
    srv.closeAllConnections?.();
    await new Promise((resolve) => srv.close(() => resolve(undefined)));
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** @param {number} port @param {string} username @param {string} password @param {string} [deviceName] */
async function registerAndPair(port, username, password, deviceName = 'device') {
  const reg = await post(port, '/api/register', { username, password });
  assert.equal(reg.status, 200, `前置：注册 ${username} 应成功（${reg.status} ${reg.text}）`);
  const pair = await post(port, '/api/pair', { username, password, deviceName });
  assert.equal(pair.status, 200, `前置：配对 ${username} 应成功（${pair.status} ${pair.text}）`);
  return String(pair.json.token);
}

/** 造一个旧版 sha256 口令用户（v0.6.28 之前的存储形态）。 */
function seedLegacyUser(/** @type {string} */ dir, /** @type {string} */ username, /** @type {string} */ password) {
  const salt = crypto.randomBytes(12).toString('hex');
  const hash = crypto.createHash('sha256').update(`${salt}:${password}`).digest('hex');
  const usersPath = path.join(dir, 'users.json');
  let users = {};
  try {
    users = JSON.parse(fs.readFileSync(usersPath, 'utf8'));
  } catch {}
  users[username] = { salt, hash, createdAt: Date.now() };
  fs.writeFileSync(usersPath, JSON.stringify(users, null, 2) + '\n');
  return { salt, hash };
}

/** @param {string} what */
function enospc(what) {
  const e = new Error(`ENOSPC: no space left on device（测试注入：${what}）`);
  // @ts-ignore 测试注入的 errno
  e.code = 'ENOSPC';
  return e;
}

/**
 * 让所有目标为 targetPath 的 rename 抛 ENOSPC（即「该文件写失败」）。
 * @param {string} targetPath
 */
function failRenamesTo(targetPath) {
  const real = fs.renameSync;
  const state = { hits: 0 };
  fs.renameSync = /** @type {any} */ (
    (/** @type {any} */ src, /** @type {any} */ dest) => {
      if (String(dest) === targetPath) {
        state.hits += 1;
        throw enospc(`rename → ${path.basename(targetPath)}`);
      }
      return real.call(fs, src, dest);
    }
  );
  return {
    state,
    restore() {
      fs.renameSync = real;
    },
  };
}

/** 捕获 console.log（同步服务日志）而不打印，便于断言公开日志。 */
async function captureLogs(fn) {
  const logs = [];
  const real = console.log;
  console.log = /** @type {any} */ (
    (/** @type {any} */ ...args) => {
      logs.push(args.map((a) => String(a)).join(' '));
    }
  );
  try {
    const value = await fn();
    return { value, logs };
  } finally {
    console.log = real;
  }
}

/** 递归找出数据目录里残留的 `.txn-*` 临时文件（正常/失败路径都要求为空）。 */
function txnLeftovers(/** @type {string} */ dir) {
  /** @type {string[]} */
  const out = [];
  /** @param {string} d */
  const walk = (d) => {
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.includes('.txn-')) out.push(path.join(d, e.name));
      if (e.isDirectory()) walk(path.join(d, e.name));
    }
  };
  walk(dir);
  return out;
}

// ===========================================================================
// ① 改密：users → devices，第二次写（devices）失败 → users 按原字节回滚
// ===========================================================================
await withServer(async ({ dir, port }) => {
  const username = 'txn-alice-1';
  const oldPass = 'alice-old-pass-1';
  const newPass = 'alice-new-pass-1';
  const token = await registerAndPair(port, username, oldPass, 'dev1');
  const usersPath = path.join(dir, 'users.json');
  const devicesPath = path.join(dir, 'devices.json');
  const usersBefore = fs.readFileSync(usersPath);
  const devicesBefore = fs.readFileSync(devicesPath);

  const inj = failRenamesTo(devicesPath);
  let res;
  let logs = [];
  try {
    ({ value: res, logs } = await captureLogs(() => post(port, '/api/password', { oldPassword: oldPass, newPassword: newPass }, token)));
  } finally {
    inj.restore();
  }
  assert.equal(inj.state.hits, 1, `第二写注入点应命中一次 devices.json 的 rename（实际 ${inj.state.hits}）`);
  assert.equal(res.status, 500, `改密第二写失败应 500（实际 ${res.status} ${res.text}）`);
  assert.equal(res.json?.code, 'SYNC_TX_FAILED', `应公开 SYNC_TX_FAILED（实际 ${res.json?.code}）`);
  assert.equal(res.json?.rollback, 'ok', '回滚成功应公开 rollback:"ok"');
  assert.equal(res.json?.degraded, false, '回滚成功不得标 degraded');
  assert.equal(res.json?.failedFile, 'devices.json', '必须点名失败的第二次写文件');
  assert.deepEqual(res.json?.committed, ['users.json'], '必须公开已提交后又被回滚的文件列表');
  ok('M-07① 改密第二写失败 → 500 + 公开降级契约（code/rollback/degraded/failedFile/committed）');

  assert.deepEqual(fs.readFileSync(usersPath), usersBefore, 'users.json 必须恢复为原字节（哈希/盐/版本全回滚）');
  assert.deepEqual(fs.readFileSync(devicesPath), devicesBefore, 'devices.json 未提交，必须保持原字节');
  const usersAfter = JSON.parse(fs.readFileSync(usersPath, 'utf8'))[username];
  assert.equal(usersAfter.credentialVersion, 0, 'credentialVersion 不得递增（回滚）');
  assert.deepEqual(txnLeftovers(dir), [], '失败后不得留下 .txn-* 临时文件');
  assert.ok(logs.some((l) => l.includes('txn-failed')), `服务端日志必须公开 txn-failed（实际：${logs.join(' | ').slice(0, 240)}）`);
  ok('M-07② 改密回滚后 users/devices 逐字节原样、版本不递增、无 tmp 残留、日志公开 txn-failed');

  const oldTok = await post(port, '/api/sessions/list', {}, token);
  assert.equal(oldTok.status, 200, '回滚后旧设备 token 必须仍可用（未被误吊销）');
  const oldPair = await post(port, '/api/pair', { username, password: oldPass, deviceName: 'dev2' });
  assert.equal(oldPair.status, 200, `回滚后旧密码必须仍可配对（实际 ${oldPair.status}）`);
  const newPair = await post(port, '/api/pair', { username, password: newPass, deviceName: 'dev3' });
  assert.equal(newPair.status, 401, '被回滚的新密码不得生效');
  ok('M-07③ 改密回滚后旧密码/旧 token 仍可用、新密码不生效（没有留下半完成状态）');
});

// ===========================================================================
// ② 准备阶段失败（第二写 tmp 都没写成）与第一写失败：任何目标都不得变
// ===========================================================================
await withServer(async ({ dir, port }) => {
  const username = 'txn-alice-2';
  const oldPass = 'alice-old-pass-2';
  const token = await registerAndPair(port, username, oldPass, 'dev1');
  const usersPath = path.join(dir, 'users.json');
  const devicesPath = path.join(dir, 'devices.json');
  const usersBefore = fs.readFileSync(usersPath);
  const devicesBefore = fs.readFileSync(devicesPath);

  // —— 准备阶段：第二个条目（devices）的 tmp 写失败 → 此时一个目标都还没提交 ——
  const realOpen = fs.openSync;
  let openHits = 0;
  fs.openSync = /** @type {any} */ (
    (/** @type {any} */ p, /** @type {any} */ ...rest) => {
      if (String(p).includes('devices.json.txn-')) {
        openHits += 1;
        throw enospc('open devices tmp');
      }
      return realOpen.call(fs, p, ...rest);
    }
  );
  let res1;
  try {
    res1 = await post(port, '/api/password', { oldPassword: oldPass, newPassword: 'alice-new-pass-2' }, token);
  } finally {
    fs.openSync = realOpen;
  }
  assert.equal(openHits, 1, '准备阶段注入点应命中一次');
  assert.equal(res1.status, 500, `准备阶段失败也应 500（实际 ${res1.status}）`);
  assert.equal(res1.json?.code, 'SYNC_TX_FAILED', '准备阶段失败也必须公开 SYNC_TX_FAILED');
  assert.equal(res1.json?.rollback, 'ok', '准备阶段失败：rollback 应为 ok（没有已提交文件）');
  assert.equal(res1.json?.failedFile, 'devices.json', '准备阶段失败必须点名 devices.json');
  assert.deepEqual(res1.json?.committed, [], '准备阶段失败时不应有已提交文件');
  assert.deepEqual(fs.readFileSync(usersPath), usersBefore, '准备阶段失败：users.json 不得变');
  assert.deepEqual(fs.readFileSync(devicesPath), devicesBefore, '准备阶段失败：devices.json 不得变');
  assert.deepEqual(txnLeftovers(dir), [], '准备阶段失败：已写的 users tmp 必须清理');
  ok('M-07④ 准备阶段（第二写 tmp 写失败）→ 任何目标未变、已写 tmp 被清理、committed=[]');

  // —— 第一写失败：users 的提交 rename 失败 → committed=[]，两个文件与旧凭证都保持原样 ——
  const inj = failRenamesTo(usersPath);
  let res2;
  try {
    res2 = await post(port, '/api/password', { oldPassword: oldPass, newPassword: 'alice-new-pass-2' }, token);
  } finally {
    inj.restore();
  }
  assert.equal(inj.state.hits, 1, '第一写注入点应命中一次 users.json 的 rename');
  assert.equal(res2.status, 500, `第一写失败应 500（实际 ${res2.status}）`);
  assert.equal(res2.json?.rollback, 'ok', '第一写失败：rollback 应为 ok');
  assert.deepEqual(res2.json?.committed, [], '第一写失败时没有已提交文件');
  assert.equal(res2.json?.failedFile, 'users.json', '第一写失败必须点名 users.json');
  assert.deepEqual(fs.readFileSync(usersPath), usersBefore, '第一写失败：users.json 必须原样');
  assert.deepEqual(fs.readFileSync(devicesPath), devicesBefore, '第一写失败：devices.json 必须原样');
  const stillOld = await post(port, '/api/sessions/list', {}, token);
  assert.equal(stillOld.status, 200, '第一写失败后旧 token 仍应可用');
  ok('M-07⑤ 第一写失败 → committed=[]、两文件原样、旧凭证仍可用（不会误报已回滚）');
});

// ===========================================================================
// ③ push：会话文件 → meta。新会话/已有会话的第二写失败都必须回滚
// ===========================================================================
await withServer(async ({ dir, port }) => {
  const username = 'txn-push-1';
  const token = await registerAndPair(port, username, 'push-pass-1', 'dev1');
  const userDir = path.join(dir, 'data', username);
  const sessionsDir = path.join(userDir, 'sessions');
  const metaPath = path.join(userDir, 'meta.json');
  const sessionName = 'p.jsonl';
  const sessionPath = path.join(sessionsDir, sessionName);
  const content = '{"role":"user","content":"push-new"}\n';

  // —— 新会话（原文件不存在）：meta 写失败 → 已提交的新会话文件必须被撤销 ——
  const inj = failRenamesTo(metaPath);
  let res;
  try {
    res = await post(port, '/api/sessions/push', { name: sessionName, content }, token);
  } finally {
    inj.restore();
  }
  assert.equal(inj.state.hits, 1, 'push 第二写注入点（meta.json rename）应命中一次');
  assert.equal(res.status, 500, `push 第二写失败应 500（实际 ${res.status}）`);
  assert.equal(res.json?.code, 'SYNC_TX_FAILED', 'push 第二写失败必须公开 SYNC_TX_FAILED');
  assert.equal(res.json?.rollback, 'ok', 'push 第二写失败：rollback 应为 ok');
  assert.equal(res.json?.failedFile, 'meta.json', 'push 第二写失败必须点名 meta.json');
  assert.deepEqual(res.json?.committed, [sessionName], '应公开已提交后被撤销的会话文件');
  assert.equal(fs.existsSync(sessionPath), false, '新会话文件必须被撤销（原先不存在 → 回滚为不存在）');
  assert.equal(fs.existsSync(metaPath), false, 'meta 未提交，不得出现');
  const list0 = await post(port, '/api/sessions/list', {}, token);
  assert.equal(list0.status, 200);
  assert.equal(list0.json?.sessions?.length, 0, '列表必须为空（会话文件/meta 均未留半成品）');
  assert.deepEqual(fs.readdirSync(sessionsDir), [], 'sessions 目录不得留下 tmp 或残余文件');
  assert.deepEqual(txnLeftovers(dir), [], '数据目录不得留下 .txn-* 临时文件');
  ok('M-07⑥ push 新会话第二写失败 → 新会话文件被撤销、meta 不出现、列表为空、无 tmp 残留');

  // —— 已有会话：meta 写失败 → 会话文件必须恢复为旧内容原字节 ——
  const oldContent = '{"role":"user","content":"push-old"}\n';
  const first = await post(port, '/api/sessions/push', { name: sessionName, content: oldContent }, token);
  assert.equal(first.status, 200, `前置：正常 push 应成功（${first.status} ${first.text}）`);
  const oldSessionBytes = fs.readFileSync(sessionPath);
  const oldMetaBytes = fs.readFileSync(metaPath);
  const inj2 = failRenamesTo(metaPath);
  let res2;
  try {
    res2 = await post(port, '/api/sessions/push', { name: sessionName, content: '{"role":"user","content":"push-new-2"}\n' }, token);
  } finally {
    inj2.restore();
  }
  assert.equal(res2.status, 500, `已有会话 push 第二写失败应 500（实际 ${res2.status}）`);
  assert.equal(res2.json?.rollback, 'ok', '已有会话 push 第二写失败：rollback 应为 ok');
  assert.deepEqual(res2.json?.committed, [sessionName], '已有会话 push 第二写失败：应公开被恢复的会话文件');
  assert.deepEqual(fs.readFileSync(sessionPath), oldSessionBytes, '已有会话文件必须恢复为旧原字节（不半写）');
  assert.deepEqual(fs.readFileSync(metaPath), oldMetaBytes, 'meta 必须保持旧原字节');
  const pull = await post(port, '/api/sessions/pull', { name: sessionName }, token);
  assert.equal(pull.status, 200);
  assert.equal(pull.json?.content, oldContent, 'pull 必须读到旧内容（不是半写的新内容）');
  assert.deepEqual(txnLeftovers(dir), [], '第二次失败后不得留 tmp');
  ok('M-07⑦ push 已有会话第二写失败 → 会话文件按旧原字节恢复、meta 保持原样、pull 读到旧内容');

  // —— 读回校验失败：meta tmp 读回被截断 → 在提交任何目标之前中止 ——
  const realRead = fs.readFileSync;
  let readHits = 0;
  fs.readFileSync = /** @type {any} */ (
    (/** @type {any} */ p, /** @type {any} */ ...rest) => {
      if (String(p).includes('meta.json.txn-')) {
        readHits += 1;
        return Buffer.from('{"truncated":');
      }
      return realRead.call(fs, p, ...rest);
    }
  );
  let res3;
  try {
    res3 = await post(port, '/api/sessions/push', { name: 'readback.jsonl', content: '{"x":1}\n' }, token);
  } finally {
    fs.readFileSync = realRead;
  }
  assert.equal(readHits, 1, '读回校验注入点应命中一次');
  assert.equal(res3.status, 500, `读回校验失败应 500（实际 ${res3.status}）`);
  assert.equal(res3.json?.code, 'SYNC_TX_FAILED', '读回校验失败必须公开 SYNC_TX_FAILED');
  assert.equal(res3.json?.rollback, 'ok', '读回校验失败：rollback 应为 ok');
  assert.equal(res3.json?.failedFile, 'meta.json', '读回校验失败必须点名 meta.json');
  assert.deepEqual(res3.json?.committed, [], '读回校验在提交前失败 → 不应有已提交文件');
  assert.equal(fs.existsSync(path.join(sessionsDir, 'readback.jsonl')), false, '读回校验失败：不得写入新会话文件');
  assert.equal(fs.readFileSync(sessionPath).equals(oldSessionBytes), true, '读回校验失败：已有会话文件必须原样');
  assert.deepEqual(txnLeftovers(dir), [], '读回校验失败后不得留 tmp');
  ok('M-07⑧ 读回校验失败（meta tmp 被截断）→ 提交前中止、任何目标不变、committed=[]、tmp 清理');
});

// ===========================================================================
// ④ delete：删会话文件 → meta。meta 写失败 → 会话文件恢复、meta 保留
// ===========================================================================
await withServer(async ({ dir, port }) => {
  const username = 'txn-delete-1';
  const token = await registerAndPair(port, username, 'delete-pass-1', 'dev1');
  const userDir = path.join(dir, 'data', username);
  const sessionsDir = path.join(userDir, 'sessions');
  const metaPath = path.join(userDir, 'meta.json');
  const sessionName = 'd.jsonl';
  const sessionPath = path.join(sessionsDir, sessionName);
  const content = '{"role":"user","content":"keep-me"}\n';
  const push = await post(port, '/api/sessions/push', { name: sessionName, content }, token);
  assert.equal(push.status, 200, `前置：push 应成功（${push.status} ${push.text}）`);
  const sessionBefore = fs.readFileSync(sessionPath);
  const metaBefore = fs.readFileSync(metaPath);

  const inj = failRenamesTo(metaPath);
  let res;
  try {
    res = await post(port, '/api/sessions/delete', { name: sessionName }, token);
  } finally {
    inj.restore();
  }
  assert.equal(inj.state.hits, 1, 'delete 第二写注入点（meta.json rename）应命中一次');
  assert.equal(res.status, 500, `delete 第二写失败应 500（实际 ${res.status}）`);
  assert.equal(res.json?.code, 'SYNC_TX_FAILED', 'delete 第二写失败必须公开 SYNC_TX_FAILED');
  assert.equal(res.json?.rollback, 'ok', 'delete 第二写失败：rollback 应为 ok');
  assert.equal(res.json?.failedFile, 'meta.json', 'delete 第二写失败必须点名 meta.json');
  assert.deepEqual(res.json?.committed, [sessionName], '应公开已提交后被恢复的会话文件');
  assert.deepEqual(fs.readFileSync(sessionPath), sessionBefore, '被删会话文件必须按原字节恢复');
  assert.deepEqual(fs.readFileSync(metaPath), metaBefore, 'meta 必须保持原字节（仍挂着该会话）');
  const list = await post(port, '/api/sessions/list', {}, token);
  assert.equal(list.status, 200);
  assert.equal(list.json?.sessions?.length, 1, '列表仍应看到该会话（未半删）');
  const pull = await post(port, '/api/sessions/pull', { name: sessionName }, token);
  assert.equal(pull.status, 200);
  assert.equal(pull.json?.content, content, 'pull 必须仍能读到原内容');
  assert.deepEqual(txnLeftovers(dir), [], 'delete 回滚后不得留 tmp');
  ok('M-07⑨ delete 第二写失败 → 会话文件按原字节恢复、meta 保留，列表/pull 仍可见（无半删）');

  // 正常删除仍应成功；重复删返回 404；不留 tmp。
  const del = await post(port, '/api/sessions/delete', { name: sessionName }, token);
  assert.equal(del.status, 200, `正常 delete 应成功（${del.status} ${del.text}）`);
  assert.equal(fs.existsSync(sessionPath), false, '正常 delete 后会话文件应删除');
  assert.equal(Object.prototype.hasOwnProperty.call(JSON.parse(fs.readFileSync(metaPath, 'utf8')), sessionName), false, 'meta 应移除该会话');
  const del2 = await post(port, '/api/sessions/delete', { name: sessionName }, token);
  assert.equal(del2.status, 404, `重复删除应 404（实际 ${del2.status}）`);
  assert.deepEqual(txnLeftovers(dir), [], '正常 delete 后不得留 tmp');
  ok('M-07⑩ 回滚后正常 delete 成功（文件删净、meta 移除）、重复删除 404、全程无 tmp 残留');
});

// ===========================================================================
// ⑤ pair 旧 sha256 升级（users → devices）：第二写失败 → users 原字节回滚（不升级/不加设备）
// ===========================================================================
{
  const username = 'txn-legacy-1';
  const password = 'legacy-pass-1';
  await withServer(
    (dir) => seedLegacyUser(dir, username, password),
    async ({ dir, port }) => {
      const usersPath = path.join(dir, 'users.json');
      const devicesPath = path.join(dir, 'devices.json');
      const usersBefore = fs.readFileSync(usersPath);
      const devicesExisted = fs.existsSync(devicesPath);
      const before = JSON.parse(usersBefore)[username];
      assert.ok(!String(before.hash).startsWith('scrypt') && before.credentialVersion === undefined, '前置：旧记录是 sha256、无 credentialVersion');

      const inj = failRenamesTo(devicesPath);
      let res;
      try {
        res = await post(port, '/api/pair', { username, password, deviceName: 'd1' });
      } finally {
        inj.restore();
      }
      assert.equal(inj.state.hits, 1, 'pair 第二写注入点（devices.json rename）应命中一次');
      assert.equal(res.status, 500, `pair 第二写失败应 500（实际 ${res.status}）`);
      assert.equal(res.json?.code, 'SYNC_TX_FAILED', 'pair 第二写失败必须公开 SYNC_TX_FAILED');
      assert.equal(res.json?.rollback, 'ok', 'pair 第二写失败：rollback 应为 ok');
      assert.equal(res.json?.failedFile, 'devices.json', 'pair 第二写失败必须点名 devices.json');
      assert.deepEqual(res.json?.committed, ['users.json'], 'pair 第二写失败：应公开被回滚的 users.json');
      assert.deepEqual(fs.readFileSync(usersPath), usersBefore, 'pair 回滚后 users 必须恢复旧 sha256 原字节（未升级、版本未递增）');
      assert.equal(fs.existsSync(devicesPath), devicesExisted, 'devices 未提交 → 不得留下新设备文件');
      assert.equal(res.json?.token, undefined, '失败响应不得泄露新 token');

      // 回滚后仍能用旧口令配对，并正常完成升级。
      const retry = await post(port, '/api/pair', { username, password, deviceName: 'd1' });
      assert.equal(retry.status, 200, `回滚后旧口令重试配对应成功（${retry.status} ${retry.text}）`);
      const after = JSON.parse(fs.readFileSync(usersPath, 'utf8'))[username];
      assert.equal(after.credentialVersion, 1, '重试成功后 credentialVersion 应升级为 1');
      assert.notEqual(after.hash, before.hash, '重试成功后 hash 应变为 scrypt 新值');
      const list = await post(port, '/api/sessions/list', {}, retry.json.token);
      assert.equal(list.status, 200, '重试拿到的新 token 应可用');
      ok('M-07⑪ pair 旧哈希升级第二写失败 → users 原字节回滚（未升级、无新设备）；重试正常完成升级');
    }
  );
}

// ===========================================================================
// ⑥ 回滚本身失败 → 公开 degraded:true / rollback:'failed'（错误信息不泄露绝对路径）
// ===========================================================================
await withServer(async ({ dir, port }) => {
  const username = 'txn-degraded-1';
  const oldPass = 'degraded-old-pass-1';
  const token = await registerAndPair(port, username, oldPass, 'dev1');
  const usersPath = path.join(dir, 'users.json');
  const devicesPath = path.join(dir, 'devices.json');
  const devicesBefore = fs.readFileSync(devicesPath);

  const realRename = fs.renameSync;
  let usersRenames = 0;
  let injected = 0;
  fs.renameSync = /** @type {any} */ (
    (/** @type {any} */ src, /** @type {any} */ dest) => {
      const d = String(dest);
      if (d === devicesPath) {
        injected += 1;
        throw enospc('devices commit');
      }
      if (d === usersPath) {
        usersRenames += 1;
        // 第 1 次 = 提交 users（允许）；第 2 次 = 回滚 users 的原子写（也失败）→ degraded。
        if (usersRenames >= 2) {
          injected += 1;
          throw enospc('users rollback');
        }
      }
      return realRename.call(fs, src, dest);
    }
  );
  let res;
  let logs = [];
  try {
    ({ value: res, logs } = await captureLogs(() => post(port, '/api/password', { oldPassword: oldPass, newPassword: 'degraded-new-pass-1' }, token)));
  } finally {
    fs.renameSync = realRename;
  }
  assert.equal(injected, 2, `注入应命中 2 次（devices 提交 + users 回滚），实际 ${injected}`);
  assert.equal(res.status, 500, `回滚失败应 500（实际 ${res.status}）`);
  assert.equal(res.json?.code, 'SYNC_TX_ROLLBACK_FAILED', '回滚失败必须用独立 code 公开');
  assert.equal(res.json?.rollback, 'failed', 'rollback 必须标 failed');
  assert.equal(res.json?.degraded, true, 'degraded 必须为 true（公开降级状态）');
  assert.equal(res.json?.failedFile, 'devices.json', '回滚失败必须点名失败的 devices.json');
  assert.deepEqual(res.json?.committed, ['users.json'], '必须点名可能半完成的已提交文件');
  assert.ok(/回滚未完全成功|半完成/.test(res.json?.error || ''), '错误信息必须说明回滚未完全成功/可能半完成');
  assert.ok(/users\.json/.test(res.json?.error || ''), '错误信息必须点名可能半完成的文件');
  assert.equal(/\/Users\/|\/tmp\/|\/var\/folders\/|mdh-sync-txn-/.test(res.json?.error || ''), false, '错误信息不得向客户端泄露服务器绝对路径');
  assert.ok(logs.some((l) => l.includes('txn-rollback-failed')), `日志必须公开 txn-rollback-failed（实际：${logs.join(' | ').slice(0, 240)}）`);
  ok('M-07⑫ 回滚本身失败 → 500 + degraded:true / rollback:"failed" + 点名半完成文件 + 日志留痕（不泄露绝对路径）');

  // 公开的 degraded 描述必须与真实磁盘状态一致：users 已是新版本，devices 还没吊销 → 旧 token 仍可用。
  const usersAfter = JSON.parse(fs.readFileSync(usersPath, 'utf8'))[username];
  assert.equal(usersAfter.credentialVersion, 1, '降级现场：users 已提交新版本（半完成）');
  assert.deepEqual(fs.readFileSync(devicesPath), devicesBefore, '降级现场：devices 仍是旧设备表');
  const oldTok = await post(port, '/api/sessions/list', {}, token);
  assert.equal(oldTok.status, 200, '降级现场：devices 未吊销 → 旧 token 仍可用（正是必须公开的风险）');
  ok('M-07⑬ degraded 状态与真实半完成现场一致（users 已改、devices 未吊销、旧 token 仍有效）');
});

console.log(`\nsync-transaction：${passed} 项全部通过`);
