// S-01（v0.12.6，v0.12.5 代码审计报告 S-01 / P0）：`POST /api/session` 的 delete/rename 路径穿越围栏。
//
// 缺陷（实测）：路由只做 `path.basename(body.file)` 就直接拼 `sessions/<file>`：
//   · `file:'..'` → `<home>/sessions/..` = **MINGDAO_HOME 本身** → 递归 rmSync 整棵删掉（含 credentials.json）；
//   · `file:'.'`  → 整个 sessions 目录；
//   · `file:'sessions/.undo'` 之类也能绕过 basename 落到目录/备份上。
// 修复：delete/rename 统一先走 `resolveSessionFile`（只接受 sessions 下 `.jsonl` 普通文件，
// 拒绝 . / .. / 分隔符 / 符号链接 / 目录），delete 再过 `assertSessionDeleteFence`（realpath 必须
// 直接落在 <realpath(home)>/sessions 下、不是目录、不碰 .undo），`deleteSessionFamily` 内也有同口径
// 纵深防御（basename 为 . / .. / 非 .jsonl 或主文件不是普通文件一律拒绝）。
//
// 运行：node test/session-delete-fence.js（临时 MINGDAO_HOME，离线）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-del-fence-'));
process.env.MINGDAO_HOME = home;
delete process.env.MINGDAO_EVENT_LOG;
delete process.env.MINGDAO_EVENT_SOURCE;

const load = (/** @type {string} */ rel) => import(pathToFileURL(path.join(srcDir, rel)).href);
const Routes = await load('web/routes/domains/sessions.js');
const SF = await load('session-files.js');

let passed = 0;
/** @param {string} name */
const ok = (name) => {
  passed += 1;
  console.log(`  ✓ ${name}`);
};

const sessionsDir = path.join(home, 'sessions');
const undoDir = path.join(sessionsDir, '.undo');
fs.mkdirSync(undoDir, { recursive: true, mode: 0o700 });

// ---------- 夹具：被攻击时必须原样存活的东西 ----------
const credPath = path.join(home, 'credentials.json');
const keepPath = path.join(home, 'keep.json');
fs.writeFileSync(credPath, JSON.stringify({ token: 'SECRET-SENTINEL' }), { mode: 0o600 });
fs.writeFileSync(keepPath, JSON.stringify({ keep: true }), { mode: 0o600 });

const targetPath = path.join(home, 'outside.jsonl');
fs.writeFileSync(targetPath, 'OUTSIDE-SENTINEL\n', { mode: 0o600 });

const linkPath = path.join(sessionsDir, 'link.jsonl');
const innerLinkPath = path.join(sessionsDir, 'inner-link.jsonl');
const dirSessionsPath = path.join(sessionsDir, 'dir.jsonl');
const noextPath = path.join(sessionsDir, 'noext');
const undoBackupPath = path.join(undoDir, 'a.jsonl.1700000000000.jsonl');

/** 造一个能通过 resolveSessionFile 的正常会话文件。 @param {string} name @param {string} [text] */
function makeSession(name, text = JSON.stringify({ role: 'user', content: name }) + '\n') {
  const p = path.join(sessionsDir, name);
  fs.writeFileSync(p, text, { mode: 0o600 });
  return p;
}

makeSession('a.jsonl');
const victimPath = makeSession('victim.jsonl', 'VICTIM\n');
const renamePath = makeSession('ren.jsonl', 'RENAME-ME\n');
fs.writeFileSync(noextPath, 'NOEXT\n', { mode: 0o600 });
fs.mkdirSync(dirSessionsPath, { recursive: true });
fs.writeFileSync(path.join(dirSessionsPath, 'inside.txt'), 'INSIDE-DIR\n', { mode: 0o600 });
fs.writeFileSync(undoBackupPath, 'UNDO-BACKUP\n', { mode: 0o600 });
fs.symlinkSync(targetPath, linkPath);
fs.symlinkSync(victimPath, innerLinkPath);

/** 每次攻击后都要成立的不变量：home / credentials / 各哨兵都在。 */
function assertHomeIntact(/** @type {string} */ label) {
  assert.ok(fs.existsSync(home), `${label}：MINGDAO_HOME 必须仍然存在`);
  assert.ok(fs.existsSync(sessionsDir), `${label}：sessions 目录必须仍然存在`);
  assert.equal(fs.readFileSync(credPath, 'utf8'), JSON.stringify({ token: 'SECRET-SENTINEL' }), `${label}：credentials.json 必须原样`);
  assert.equal(fs.readFileSync(keepPath, 'utf8'), JSON.stringify({ keep: true }), `${label}：home 下其它文件必须原样`);
  assert.equal(fs.readFileSync(targetPath, 'utf8'), 'OUTSIDE-SENTINEL\n', `${label}：sessions 外的符号链接目标必须原样`);
  assert.equal(fs.readFileSync(undoBackupPath, 'utf8'), 'UNDO-BACKUP\n', `${label}：.undo 备份必须原样`);
  assert.ok(fs.statSync(dirSessionsPath).isDirectory(), `${label}：目录 dir.jsonl 必须仍然存在`);
  assert.ok(fs.existsSync(path.join(dirSessionsPath, 'inside.txt')), `${label}：目录内文件必须仍然存在`);
}

/** 直接调用会话域路由（POST /api/session）。 @param {any} body */
async function call(body) {
  const ctx = {
    req: { body },
    res: {},
    method: 'POST',
    p: '/api/session',
    url: new URL('http://127.0.0.1/api/session'),
  };
  const deps = { home, state: { workingDir: home }, draftTexts: new Map(), cfg: {} };
  /** @type {{status:number, body:any}} */
  const out = { status: 0, body: null };
  const shared = {
    MAX_API_BODY: 1024 * 1024,
    json: (/** @type {any} */ _res, /** @type {number} */ status, /** @type {any} */ obj) => {
      out.status = status;
      out.body = obj;
      return true;
    },
    readBody: async (/** @type {any} */ req) => req.body,
  };
  const hit = await Routes.handle(ctx, deps, shared);
  assert.equal(hit, true, 'POST /api/session 必须命中会话域');
  return out;
}

// ===========================================================================
// 一、函数级：deleteSessionFamily 的纵深防御
// ===========================================================================
{
  // ① `..`（规范化后 = MINGDAO_HOME 本身）——审计实测 PoC：曾返回 ok:true 并删掉 home + credentials.json。
  const r1 = SF.deleteSessionFamily(path.join(sessionsDir, '..'));
  assert.equal(r1.ok, false, 'F1：deleteSessionFamily(home 即 sessions/..) 必须拒绝');
  assertHomeIntact('F1');

  // ② 未规范化的 `<sessions>/..`：basename 就是 '..'。
  const r2 = SF.deleteSessionFamily(`${sessionsDir}${path.sep}..`);
  assert.equal(r2.ok, false, 'F2：basename 为 .. 的路径必须拒绝');
  assertHomeIntact('F2');

  // ③ `.`（= sessions 目录本身）。
  const r3 = SF.deleteSessionFamily(`${sessionsDir}${path.sep}.`);
  assert.equal(r3.ok, false, 'F3：basename 为 . 的路径必须拒绝');
  assert.ok(fs.existsSync(path.join(sessionsDir, 'a.jsonl')), 'F3：sessions 内会话必须仍在');
  assertHomeIntact('F3');

  // ④ sessions 目录本身（basename 不是 .jsonl）。
  const r4 = SF.deleteSessionFamily(sessionsDir);
  assert.equal(r4.ok, false, 'F4：deleteSessionFamily(sessions 目录) 必须拒绝');
  assertHomeIntact('F4');

  // ⑤ .undo 目录 / 其中的备份：不能删。
  const r5 = SF.deleteSessionFamily(undoDir);
  assert.equal(r5.ok, false, 'F5：deleteSessionFamily(.undo 目录) 必须拒绝');
  assert.equal(SF.deleteSessionFamily(undoBackupPath).ok, false, 'F5b：.undo 里以 .jsonl 结尾的备份也不能按会话删');
  assertHomeIntact('F5');

  // ⑥ 非 .jsonl 的普通文件（旧实现会把它当会话删掉）。
  const r6 = SF.deleteSessionFamily(noextPath);
  assert.equal(r6.ok, false, 'F6：非 .jsonl 文件必须拒绝');
  assert.equal(fs.readFileSync(noextPath, 'utf8'), 'NOEXT\n', 'F6：noext 文件必须原样');

  // ⑦ 以 .jsonl 结尾的**目录**：绝不能进递归删除。
  const r7 = SF.deleteSessionFamily(dirSessionsPath);
  assert.equal(r7.ok, false, 'F7：.jsonl 结尾的目录必须拒绝');
  assertHomeIntact('F7');

  // ⑧ 符号链接（指向 sessions 外的普通文件）：不能跟随删除/搬迁。
  const r8 = SF.deleteSessionFamily(linkPath);
  assert.equal(r8.ok, false, 'F8：符号链接必须拒绝');
  assert.ok(fs.lstatSync(linkPath).isSymbolicLink(), 'F8：符号链接本身必须仍在');
  assert.equal(fs.readFileSync(targetPath, 'utf8'), 'OUTSIDE-SENTINEL\n', 'F8：链接目标必须原样');
  assertHomeIntact('F8');

  // ⑨ 正常 `a.jsonl` 删除仍然工作（修复不能把正常路径也堵死）。
  const r9 = SF.deleteSessionFamily(path.join(sessionsDir, 'a.jsonl'));
  assert.equal(r9.ok, true, `F9：正常会话删除应成功：${JSON.stringify(r9)}`);
  assert.ok(r9.removed.includes(path.join(sessionsDir, 'a.jsonl')), 'F9：removed 应含被删会话');
  assert.ok(!fs.existsSync(path.join(sessionsDir, 'a.jsonl')), 'F9：a.jsonl 应已删除');
  assertHomeIntact('F9');

  // ⑩ 不存在的合法名保持「无可删」语义（不创建锁、不报错）。
  const r10 = SF.deleteSessionFamily(path.join(sessionsDir, 'missing.jsonl'));
  assert.deepEqual(r10, { ok: true, error: null, removed: [] }, 'F10：不存在会话应返回 ok:true/removed:[]');
  assertHomeIntact('F10');
  ok('函数级 ⑩ 项：deleteSessionFamily 拒绝 . / .. / 目录 / .undo / 非 .jsonl / 符号链接，正常会话仍可删');
}

// ===========================================================================
// 二、路由级：POST /api/session 的 delete / rename 攻击面
// ===========================================================================
{
  /** 每个攻击输入都做：必须 4xx、home 与哨兵原样。 @param {string} label @param {any} body @param {number} expectStatus */
  const attack = async (label, body, expectStatus) => {
    const res = await call(body);
    assert.equal(res.status, expectStatus, `${label}：应 ${expectStatus}（实际 ${res.status} / ${JSON.stringify(res.body)}）`);
    assert.notEqual(res.body?.ok, true, `${label}：拒绝响应不得带 ok:true`);
    assertHomeIntact(label);
  };

  // ①–⑥ delete 路径穿越与危险目标
  await attack('R1 delete "."', { action: 'delete', file: '.' }, 400);
  await attack('R2 delete ".."', { action: 'delete', file: '..' }, 400);
  await attack('R3 delete "../x"', { action: 'delete', file: '../x' }, 400);
  await attack('R4 delete "../credentials.json"', { action: 'delete', file: '../credentials.json' }, 400);
  await attack('R5 delete 绝对路径', { action: 'delete', file: credPath }, 400);
  await attack('R6 delete "sessions/.undo"', { action: 'delete', file: 'sessions/.undo' }, 400);
  await attack('R7 delete ".undo"', { action: 'delete', file: '.undo' }, 400);
  await attack('R8 delete 符号链接 link.jsonl', { action: 'delete', file: 'link.jsonl' }, 400);
  await attack('R9 delete 内部符号链接 inner-link.jsonl', { action: 'delete', file: 'inner-link.jsonl' }, 400);
  await attack('R10 delete 目录 dir.jsonl', { action: 'delete', file: 'dir.jsonl' }, 400);
  await attack('R11 delete 非 .jsonl 的 noext', { action: 'delete', file: 'noext' }, 400);
  await attack('R12 delete 不存在 nope.jsonl', { action: 'delete', file: 'nope.jsonl' }, 404);
  assert.ok(fs.lstatSync(linkPath).isSymbolicLink(), 'R8：link.jsonl 符号链接必须仍在');
  assert.ok(fs.lstatSync(innerLinkPath).isSymbolicLink(), 'R9：inner-link.jsonl 符号链接必须仍在');
  assert.equal(fs.readFileSync(victimPath, 'utf8'), 'VICTIM\n', 'R9：内部符号链接指向的 victim.jsonl 必须原样');
  assert.ok(fs.existsSync(path.join(sessionsDir, 'dir.jsonl')), 'R10：dir.jsonl 目录必须仍在');
  assert.ok(fs.existsSync(noextPath), 'R11：noext 必须仍在');

  // ⑦ rename 同样的输入：必须先过 resolveSessionFile，绝不能再走 basename 后 append/rename
  await attack('R13 rename ".."', { action: 'rename', file: '..', title: 'x' }, 400);
  await attack('R14 rename "."', { action: 'rename', file: '.', title: 'x' }, 400);
  await attack('R15 rename "../credentials.json"', { action: 'rename', file: '../credentials.json', title: 'x' }, 400);
  await attack('R16 rename 绝对路径', { action: 'rename', file: credPath, title: 'x' }, 400);
  await attack('R17 rename 符号链接 link.jsonl', { action: 'rename', file: 'link.jsonl', title: 'x' }, 400);
  await attack('R18 rename 目录 dir.jsonl', { action: 'rename', file: 'dir.jsonl', title: 'x' }, 400);
  await attack('R19 rename 不存在 nope.jsonl', { action: 'rename', file: 'nope.jsonl', title: 'x' }, 404);
  assert.ok(fs.lstatSync(linkPath).isSymbolicLink(), 'R17：rename 被拒后 link.jsonl 必须仍是符号链接（不得被 appendFileSync 写穿）');

  // ⑧ 未知 action（在合法存在的会话上）→ 400，且会话不能被误删/误改
  {
    const res = await call({ action: 'nope', file: 'victim.jsonl' });
    assert.equal(res.status, 400, 'R20：未知 action 必须 400');
    assert.equal(fs.readFileSync(victimPath, 'utf8'), 'VICTIM\n', 'R20：未知 action 不得改动会话');
    assertHomeIntact('R20');
  }

  // ⑨ 正常 delete 仍成功
  {
    const res = await call({ action: 'delete', file: 'victim.jsonl' });
    assert.equal(res.status, 200, `R21：正常删除应 200：${JSON.stringify(res.body)}`);
    assert.equal(res.body.ok, true, 'R21：正常删除应 ok:true');
    assert.ok(!fs.existsSync(victimPath), 'R21：victim.jsonl 应已删除');
    assertHomeIntact('R21');
  }

  // ⑩ 正常 rename 仍成功（事件侧车/锁等由 session-sidecars 套件另行覆盖）
  {
    const res = await call({ action: 'rename', file: 'ren.jsonl', title: '改名后的会话' });
    assert.equal(res.status, 200, `R22：正常改名应 200：${JSON.stringify(res.body)}`);
    assert.equal(res.body.ok, true, 'R22：正常改名应 ok:true');
    assert.ok(!fs.existsSync(renamePath), 'R22：旧名 ren.jsonl 应已不存在');
    const newName = String(res.body.file || '');
    assert.ok(newName.endsWith('.jsonl'), 'R22：返回应有新 .jsonl 文件名');
    assert.ok(newName.includes('改名后的会话'), `R22：新文件名应含标题（实际 ${newName}）`);
    assert.ok(fs.existsSync(path.join(sessionsDir, newName)), 'R22：新会话文件应存在');
    assertHomeIntact('R22');
  }

  ok(`路由级 22 项：delete/rename 的 . / .. / ../ / 绝对路径 / .undo / 符号链接 / 目录 / 非 .jsonl / 不存在全部拒绝，正常删除/改名仍工作`);
}

console.log(`\nsession-delete-fence：全部通过（${passed} 组 / ≥12 项断言） ✓`);
fs.rmSync(home, { recursive: true, force: true });
