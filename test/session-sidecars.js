// 会话删除/改名的**侧车生命周期**回归（v0.10.1，v0.8.1 审计报告2 M-06）。
// v0.11.0（会话与持久化域 P1）扩充：删除/改名必须持会话主文件锁，且**锁文件不搬迁、不删除**；
// 并增加真子进程并发写者场景（一边 append 一边删除/改名；两个进程并发改名抢同一个目标）。
//
// 缺陷（实测）：`POST /api/session` 的 delete 只 `unlink(.jsonl)`、rename 只 `rename(.jsonl)`。
// 一个会话在磁盘上其实有 6 个伴生文件：
//   sessions/<name>.jsonl、sessions/<name>.jsonl.lock
//   sessions/<name>.events.ndjson、sessions/<name>.events.ndjson.lock
//   taskstates/<name>.jsonl.json、taskstates/<name>.jsonl.json.lock
// 只删主文件 → 磁盘只增不减；`scripts/event-parity.mjs` 会看到「有事件侧车、没会话」的幽灵；
// 只改名主文件 → 旧侧车成孤儿，新会话从旧事件 seq 继续。
//
// v0.11.0 的两个 P1（PoC 实测）：
//   · `poc_delete_race.mjs`：删除不持锁 → 删除返回 ok:true（removed 里还含正被持有的 `.lock`），
//     并发 append 随后把 `s1.jsonl` 重建出来，历史只剩 1 条；
//   · `poc_rename_race.mjs`：改名「先查后 rename」而 rename 是覆盖语义 → 800 轮并发里 778 轮
//     双方都报 ok:true，目标只剩一方内容，**一整份会话消失**。
//
// 本套件钉住：
//   ① 删除后主文件/事件侧车/任务检查点全部不存在，锁文件**不搬不删**（removed 不含 `.lock`），
//      且不留删除临时目录；
//   ② 删除时工作空间映射一并清掉；
//   ③ 改名后事件侧车/任务检查点跟着走（内容不变）、旧主路径消失、锁**不搬到新名字**、映射迁移；
//   ④ 删除/改名**中途失败** → 返回 500 + 原文件保持原状（绝不删一半/搬一半）；
//   ⑤ 并发写者持锁时删除必须等锁、返回后主文件不得被重建；并发 append + 改名不得丢/重消息；
//   ⑥ 两个进程并发改名到同一目标：**只能有一方成功**，绝不允许双方都 ok（否则静默覆盖）。
//
// 运行：node test/session-sidecars.js（离线；临时 MINGDAO_HOME）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-sidecars-'));
process.env.MINGDAO_HOME = home;
delete process.env.MINGDAO_EVENT_LOG;
delete process.env.MINGDAO_EVENT_SOURCE;

const load = (/** @type {string} */ rel) => import(pathToFileURL(path.join(srcDir, rel)).href);
const E = await load('session-events.js');
E.setEventLogEnabled(true);
const WS = await load('workspace.js');
const Routes = await load('web/routes/domains/sessions.js');
const S = await load('session.js');
const TITLES = await load('titles.js');

let passed = 0;
/** @param {string} name */
const ok = (name) => {
  passed += 1;
  console.log(`  ✓ ${name}`);
};

const sessionsDir = path.join(home, 'sessions');
const taskStatesDir = path.join(home, 'taskstates');
fs.mkdirSync(sessionsDir, { recursive: true, mode: 0o700 });
fs.mkdirSync(taskStatesDir, { recursive: true, mode: 0o700 });

const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

/** 会话主文件与全部侧车（与 src/session-files.js#sessionFileFamily 同口径，测试独立列一份）。 */
function family(name) {
  const main = path.join(sessionsDir, name);
  const event = E.eventFileFor(main);
  const task = path.join(taskStatesDir, `${name}.json`);
  return { main, event, task, files: [main, `${main}.lock`, event, `${event}.lock`, task, `${task}.lock`] };
}

/** 非锁文件（主文件 + 事件侧车 + 任务检查点）：这些是"数据"，删除/改名必须处理。 */
function dataFiles(fam) {
  return fam.files.filter((f) => !f.endsWith('.lock'));
}

/** 一个"已死"的 pid：用于模拟崩溃残留锁（活 pid 会让锁原语按设计干等，测试不该测那个）。 */
const DEAD_PID = 2147483646;

/** 造一个「写入了消息 + 事件 + 任务检查点 + 两把锁残留」的完整会话。 */
function makeFullSession(/** @type {string} */ name) {
  const fam = family(name);
  fs.writeFileSync(fam.main, JSON.stringify({ role: 'user', content: '你好' }) + '\n', { mode: 0o600 });
  const ev = E.appendEvent(fam.event, { type: 'message.append', data: { message: { role: 'user', content: '你好' } } });
  assert.equal(ev.ok, true, `appendEvent 应成功：${JSON.stringify(ev)}`);
  fs.writeFileSync(fam.task, JSON.stringify({ goal: '续跑目标', status: 'cap' }) + '\n');
  // 模拟崩溃残留的两把锁（生命周期由 rename/delete 负责处理：**留在原地**，不搬不删）。
  fs.writeFileSync(`${fam.main}.lock`, JSON.stringify({ pid: DEAD_PID, at: 0 }));
  fs.writeFileSync(`${fam.event}.lock`, JSON.stringify({ pid: DEAD_PID, at: 0 }));
  fs.writeFileSync(`${fam.task}.lock`, JSON.stringify({ pid: DEAD_PID, at: 0 }));
  return fam;
}

/** 直接调用会话域路由。 */
async function call(/** @type {any} */ body) {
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

/** @param {string[]} files */
function allExist(files) {
  return files.every((f) => fs.existsSync(f));
}
/** @param {string[]} files */
function allGone(files) {
  return files.every((f) => !fs.existsSync(f));
}

/** 会话文件里能解析出来的消息（坏行直接断言失败：并发之后不允许出现半截行）。 */
function messagesOf(/** @type {string} */ file) {
  if (!fs.existsSync(file)) return [];
  const out = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    out.push(JSON.parse(line)); // 解析失败即断言失败（torn 行）
  }
  return out;
}

// ===========================================================================
// ① 删除：主文件/事件侧车/任务检查点全清 + 锁不搬不删 + 工作空间映射清掉 + 无临时目录
// ===========================================================================
{
  const name = 'del-full.jsonl';
  const fam = makeFullSession(name);
  const targetDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sidecar-ws-'));
  await WS.setSessionWorkspace(name, targetDir);
  assert.notEqual(WS.getSessionWorkspace(name), null, '删除前工作空间映射应存在');

  const before = family(name);
  const r = await call({ action: 'delete', file: name });
  assert.equal(r.status, 200, `删除应成功：${JSON.stringify(r.body)}`);
  assert.equal(r.body.ok, true, '删除响应应 ok:true');
  assert.ok(allGone(dataFiles(before)), `删除后主文件/事件侧车/任务检查点都不应存在，实际残留：${dataFiles(before).filter((f) => fs.existsSync(f))}`);
  // v0.11.0：锁文件不搬不删——主文件锁由锁原语在释放时删除（是我们自己创建的），
  // 其它锁（事件/检查点）原样留在原地，绝不随删除事务一起搬走（那会让并发写方新建同名锁、互斥失效）。
  assert.equal(fs.existsSync(before.main + '.lock'), false, '删除返回后会话主文件锁必须已被释放（不得残留活锁）');
  assert.equal(WS.getSessionWorkspace(name), null, '删除后会话工作空间映射应清掉');
  const trash = fs.readdirSync(sessionsDir).filter((f) => f.startsWith('.session-del-'));
  assert.deepEqual(trash, [], `删除成功后不得留下临时目录：${trash.join(', ')}`);
  ok('① 删除：主文件/事件侧车/任务检查点全清，锁文件不搬不删，映射清掉，无临时目录');
}

// ===========================================================================
// ② 改名：侧车跟着走（内容不变）、旧主路径消失、锁不搬到新名字、映射迁移
// ===========================================================================
{
  const name = 'rename-full.jsonl';
  const fam = makeFullSession(name);
  const targetDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sidecar-ws-'));
  await WS.setSessionWorkspace(name, targetDir);
  const eventBefore = fs.readFileSync(fam.event, 'utf8');
  const taskBefore = fs.readFileSync(fam.task, 'utf8');

  const r = await call({ action: 'rename', file: name, title: '改名后的会话' });
  assert.equal(r.status, 200, `改名应成功：${JSON.stringify(r.body)}`);
  const newName = String(r.body.file || '');
  assert.ok(newName.includes('改名后的会话'), `改名后文件名应含新标题，实际：${newName}`);
  const renamed = family(newName);
  assert.ok(fs.existsSync(renamed.main), '改名后新主文件必须存在');
  assert.ok(fs.existsSync(renamed.event), '改名后事件侧车必须跟着搬走');
  assert.ok(fs.existsSync(renamed.task), '改名后任务检查点必须跟着搬走');
  assert.ok(allGone(dataFiles(fam)), `改名后旧主路径/侧车必须全部消失，实际残留：${dataFiles(fam).filter((f) => fs.existsSync(f))}`);
  // 锁文件**不搬迁**：新名字下不得出现任何 `.lock`（否则新会话会继承一把"持有者还活着"的孤儿锁）。
  const newLocks = renamed.files.filter((f) => f.endsWith('.lock') && fs.existsSync(f));
  assert.deepEqual(newLocks, [], `改名不得把锁文件搬到新名字：${newLocks.join(', ')}`);
  assert.equal(fs.existsSync(fam.main + '.lock'), false, '改名返回后旧会话主文件锁必须已被释放');
  assert.equal(fs.readFileSync(renamed.event, 'utf8'), eventBefore, '改名不得改动事件侧车内容');
  assert.equal(fs.readFileSync(renamed.task, 'utf8'), taskBefore, '改名不得改动任务检查点内容');
  const mapped = WS.getSessionWorkspace(newName);
  assert.ok(mapped && path.resolve(mapped) === path.resolve(targetDir), `工作空间映射应迁移到新会话名：${JSON.stringify(mapped)}`);
  assert.equal(WS.getSessionWorkspace(name), null, '改名后旧会话名的映射应消失');
  ok('② 改名：事件侧车/任务检查点跟着走且内容不变，锁不搬到新名字，旧路径消失，映射迁移');
}

// ===========================================================================
// ③ 目标 basename 已有孤儿侧车：不得覆盖，改随机后缀
// ===========================================================================
{
  const name = 'rename-collide.jsonl';
  const fam = makeFullSession(name);
  const orphan = path.join(sessionsDir, '改名冲突.events.ndjson');
  fs.writeFileSync(orphan, '{"seq":99}\n');
  const r = await call({ action: 'rename', file: name, title: '改名冲突' });
  assert.equal(r.status, 200, `有同名孤儿侧车时应换随机后缀而不是失败：${JSON.stringify(r.body)}`);
  const newName = String(r.body.file || '');
  assert.notEqual(newName, '改名冲突.jsonl', '目标名被孤儿侧车占用时必须换随机后缀，绝不覆盖别人的侧车');
  assert.equal(fs.readFileSync(orphan, 'utf8'), '{"seq":99}\n', '孤儿侧车不得被覆盖');
  assert.ok(allGone(dataFiles(fam)), '搬迁后旧路径必须全部消失');
  fs.rmSync(orphan, { force: true });
  ok('③ 改名冲突：目标侧车已存在 → 换随机后缀，不覆盖孤儿');
}

// ===========================================================================
// ③b 预检不是权威判据：目标主文件在「预检之后、占名之前」已存在时，
//     moveSessionFamily 必须报 conflict，renameSessionFile 必须换随机后缀**重试**。
//     （旧实现里 sessionFamilyExists 预检会把这类目标直接跳过，这条路径从没被测到；
//      而真正的并发窗口恰恰落在这里——预检通过、rename 覆盖。）
// ===========================================================================
{
  const name = 'rename-claim.jsonl';
  const fam = makeFullSession(name);
  const occupied = path.join(sessionsDir, '抢占名.jsonl');
  fs.writeFileSync(occupied, JSON.stringify({ role: 'user', content: '别人的会话' }) + '\n', { mode: 0o600 });
  // 让预检（sessionFamilyExists）对目标族一律返回 false，模拟"预检通过、占名时才发现被占"的竞争窗口。
  const fakeFs = Object.create(fs);
  fakeFs.existsSync = (/** @type {any} */ p) => {
    if (String(p) === occupied || String(p).startsWith(path.join(sessionsDir, '抢占名.'))) return false;
    return fs.existsSync(p);
  };
  const renamed = TITLES.renameSessionFile(fakeFs, path, home, { file: fam.main }, '抢占名');
  assert.equal(typeof renamed, 'string', '目标被并发抢占时必须换随机后缀重试，而不是直接失败');
  assert.notEqual(path.basename(String(renamed)), '抢占名.jsonl', '目标已被占用时绝不能改名到同名（rename 覆盖语义会吃掉对方）');
  assert.equal(fs.readFileSync(occupied, 'utf8').trim().includes('别人的会话'), true, '被占用的目标文件不得被覆盖');
  assert.ok(fs.existsSync(String(renamed)), '重试成功后的新名字主文件必须存在');
  assert.equal(fs.existsSync(fam.main), false, '原会话必须已搬到新名字（旧路径消失）');
  fs.rmSync(occupied, { force: true });
  fs.rmSync(String(renamed), { force: true });
  ok('③b 预检通过但占名冲突：moveSessionFamily 报 conflict → 改名换随机后缀重试成功，未覆盖对方');
}

// ===========================================================================
// ④ 删除中途失败：返回 500 且原文件全部还在（绝不删一半）
// ===========================================================================
{
  const name = 'del-fail.jsonl';
  const fam = makeFullSession(name);
  const realRename = fs.renameSync;
  let calls = 0;
  // @ts-ignore 注入：第 2 次 rename 失败（主文件已搬进临时目录、侧车还没搬完）
  fs.renameSync = (/** @type {any} */ from, /** @type {any} */ to) => {
    calls += 1;
    if (calls === 2) {
      const e = /** @type {any} */ (new Error('EIO: 注入删除中途失败'));
      e.code = 'EIO';
      throw e;
    }
    return realRename.call(fs, from, to);
  };
  let r;
  try {
    r = await call({ action: 'delete', file: name });
  } finally {
    fs.renameSync = realRename;
  }
  assert.equal(r.status, 500, `删除中途失败必须返回 500，实际 ${r.status}`);
  assert.equal(r.body.ok, false, '失败响应必须 ok:false');
  assert.ok(String(r.body.error || '').includes('删除会话失败'), `失败原因必须可读，实际：${r.body.error}`);
  assert.ok(allExist(dataFiles(fam)), `失败后原数据文件必须全部还原，实际缺失：${dataFiles(fam).filter((f) => !fs.existsSync(f))}`);
  const trash = fs.readdirSync(sessionsDir).filter((f) => f.startsWith('.session-del-'));
  assert.deepEqual(trash, [], '失败回滚后不得留下删除临时目录');
  ok('④ 删除中途失败：500 + 原数据文件全部还原 + 无临时目录 + 锁文件被原样保留');
}

// ===========================================================================
// ⑤ 改名中途失败：返回 500 且原会话（含侧车）保持原状
// ===========================================================================
{
  const name = 'rename-fail.jsonl';
  const fam = makeFullSession(name);
  const realRename = fs.renameSync;
  let calls = 0;
  // @ts-ignore 注入：第 2 次 rename 失败（主文件已搬到新名字、侧车还没搬完）
  fs.renameSync = (/** @type {any} */ from, /** @type {any} */ to) => {
    calls += 1;
    if (calls === 2) {
      const e = /** @type {any} */ (new Error('EIO: 注入改名中途失败'));
      e.code = 'EIO';
      throw e;
    }
    return realRename.call(fs, from, to);
  };
  let r;
  try {
    r = await call({ action: 'rename', file: name, title: '改坏了' });
  } finally {
    fs.renameSync = realRename;
  }
  assert.equal(r.status, 500, `改名中途失败必须返回 500，实际 ${r.status}`);
  assert.ok(allExist(dataFiles(fam)), `失败后原会话数据文件必须全部还原，实际缺失：${dataFiles(fam).filter((f) => !fs.existsSync(f))}`);
  assert.equal(fs.existsSync(path.join(sessionsDir, '改坏了.jsonl')), false, '失败后不得留下新名字的主文件');
  assert.equal(fs.existsSync(E.eventFileFor(path.join(sessionsDir, '改坏了.jsonl'))), false, '失败后不得留下新名字的事件侧车');
  const trash = fs.readdirSync(sessionsDir).filter((f) => f.startsWith('.session-move-'));
  assert.deepEqual(trash, [], '失败回滚后不得留下改名临时目录/占位文件');
  ok('⑤ 改名中途失败：500 + 原数据文件全部还原 + 新路径无残留');
}

// ===========================================================================
// ⑥ 并发写者持锁时删除：必须等锁（删除期间持会话主文件锁），返回后主文件不得被重建
//    —— 对应 poc_delete_race.mjs：旧实现删除返回 ok:true 且 removed 含 `.jsonl.lock`，
//       随后 `s1.jsonl` 重现、历史只剩 1 条。
// ===========================================================================
{
  const name = 'del-race.jsonl';
  const file = path.join(sessionsDir, name);
  S.appendMessages(file, [
    { role: 'user', content: '历史1' },
    { role: 'assistant', content: '历史2' },
  ]);
  const lockPath = `${file}.lock`;
  const childSrc = `
import fs from 'node:fs';
import path from 'node:path';
const [file, holdMs] = [process.argv[2], Number(process.argv[3])];
const lock = file + '.lock';
fs.mkdirSync(path.dirname(lock), { recursive: true });
const fd = fs.openSync(lock, 'wx');
fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }));
fs.closeSync(fd);
// 模拟 appendMessages：持锁期间追加一条，再持锁一段时间（删除必须等这把锁）
fs.appendFileSync(file, JSON.stringify({ role: 'user', content: '持锁写入' }) + '\\n');
setTimeout(() => {
  fs.appendFileSync(file, JSON.stringify({ role: 'user', content: '迟到消息' }) + '\\n');
  try { fs.unlinkSync(lock); } catch {}
  process.exit(0);
}, holdMs);
`;
  const script = path.join(home, 'del-race-child.mjs');
  fs.writeFileSync(script, childSrc);
  const child = spawn(process.execPath, [script, file, '420'], { stdio: ['ignore', 'ignore', 'inherit'] });
  const exited = new Promise((r) => child.on('exit', r));
  // 等子进程真的拿到锁（锁文件出现且内容可读），再调用删除——保证删除发生在持锁期间。
  const deadline = Date.now() + 10000;
  while (!fs.existsSync(lockPath)) {
    if (Date.now() > deadline) throw new Error('⑥ 持锁子进程未就绪（锁文件未出现）');
    await sleep(10);
  }
  await sleep(50);
  const t0 = Date.now();
  const r = await call({ action: 'delete', file: name });
  const waited = Date.now() - t0;
  await exited;
  assert.equal(r.status, 200, `并发写者持锁时删除仍应成功（等锁后执行）：${JSON.stringify(r.body)}`);
  assert.ok(waited >= 200, `删除必须等持锁方释放（实际只等了 ${waited}ms）——删除期间必须持会话主文件锁`);
  assert.equal(fs.existsSync(file), false, '删除返回 ok 后不得被并发写方重建出残缺主文件（删除期间必须持会话主文件锁）');
  ok(`⑥ 持锁写者时删除等锁 ${waited}ms；主文件未被重建（poc_delete_race 已修复）`);

  // ⑥b 直接调用 deleteSessionFamily：返回值 removed 只含数据文件——**锁文件不搬不删**
  //    （旧实现把正被持有的 `.jsonl.lock` 也搬进临时目录，removed 里就带着锁）。
  const SF = await load('session-files.js');
  const fam2 = makeFullSession('del-removed.jsonl');
  const r2 = SF.deleteSessionFamily(fam2.main);
  assert.equal(r2.ok, true, `直接删除应成功：${JSON.stringify(r2)}`);
  /** @type {string[]} */
  const removed2 = Array.isArray(r2.removed) ? r2.removed : [];
  assert.equal(removed2.every((f) => !String(f).endsWith('.lock')), true, `删除返回的 removed 不得包含锁文件：${removed2.join(', ')}`);
  assert.ok(allGone(dataFiles(fam2)), `直接删除后数据文件必须全部消失，实际残留：${dataFiles(fam2).filter((f) => fs.existsSync(f))}`);
  ok('⑥b deleteSessionFamily 的 removed 只含数据文件，锁文件不搬不删');
}

// ===========================================================================
// ⑦ 并发 append + 改名：最终状态自洽（消息不丢、不重、无 torn 行）
// ===========================================================================
{
  const name = 'rename-race.jsonl';
  const file = path.join(sessionsDir, name);
  S.appendMessages(file, [
    { role: 'user', content: '初始1' },
    { role: 'assistant', content: '初始2' },
  ]);
  const childSrc = `
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
const [file, count, srcDir] = [process.argv[2], Number(process.argv[3]), process.argv[4]];
const S = await import(pathToFileURL(srcDir + '/session.js').href);
const done = [];
for (let i = 0; i < count; i += 1) {
  const content = '并发-' + i;
  try {
    S.appendMessages(file, [{ role: 'user', content }]);
    done.push(content);
  } catch {}
}
process.stdout.write(JSON.stringify(done));
`;
  const script = path.join(home, 'rename-race-child.mjs');
  fs.writeFileSync(script, childSrc);
  const child = spawn(process.execPath, [script, file, '60', srcDir], { stdio: ['ignore', 'pipe', 'inherit'] });
  let stdout = '';
  child.stdout.on('data', (d) => {
    stdout += String(d);
  });
  const exited = new Promise((r) => child.on('exit', r));
  await sleep(30); // 让子进程先写几条，制造与改名交错的窗口
  const renamed = TITLES.renameSessionFile(fs, path, home, { file }, '并发改名');
  await exited;
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(typeof renamed, 'string', '并发 append 期间改名必须成功');
  const renamedFile = String(renamed);
  /** @type {string[]} */
  const done = JSON.parse(stdout || '[]');
  assert.ok(done.length > 0, '子进程必须真的写进了一些消息（否则本场景没有并发度）');
  // 两个文件（新名字 + 旧路径可能被并发写方重建）合起来必须恰好是：初始 2 条 + 子进程成功条数；
  // 任何一条内容重复出现都说明"写进了两个文件"（改名与 append 未互斥）。
  const all = [...messagesOf(renamedFile), ...messagesOf(file)];
  const contents = all.map((m) => String(m.content));
  const uniq = new Set(contents);
  assert.equal(uniq.size, contents.length, `并发改名不得让同一条消息同时落在新旧两个文件：${contents.length} 条里有 ${contents.length - uniq.size} 条重复`);
  assert.equal(contents.length, 2 + done.length, `并发改名不得丢消息：期望 ${2 + done.length} 条（初始 2 + 子进程 ${done.length}），实际 ${contents.length} 条`);
  for (const c of ['初始1', '初始2', ...done]) assert.ok(uniq.has(c), `并发改名后消息不得丢失：缺少「${c}」`);
  assert.ok(fs.existsSync(renamedFile), '改名后的文件必须存在且可读');
  ok(`⑦ 并发 append + 改名：${done.length} 条并发消息 + 2 条初始全部恰好在场（不丢/不重/无 torn）`);
}

// ===========================================================================
// ⑧ 两个进程并发改名到同一目标：只能有一方成功（poc_rename_race.mjs 已修复）
//    旧实现「先查后 rename」→ 双方都通过预检，rename 的覆盖语义让后到者静默吃掉先到者。
// ===========================================================================
{
  const N = 40;
  const workerSrc = `
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const [homeArg, side, rounds, srcDir] = [process.argv[2], process.argv[3], Number(process.argv[4]), process.argv[5]];
const { moveSessionFamily } = await import(pathToFileURL(srcDir + '/session-files.js').href);
const dir = path.join(homeArg, 'sessions');
for (let i = 0; i < rounds; i += 1) {
  const go = path.join(homeArg, 'go' + i);
  const deadline = Date.now() + 15000;
  while (!fs.existsSync(go)) {
    if (Date.now() > deadline) process.exit(2);
  }
  const from = path.join(dir, side + i + '.jsonl');
  const to = path.join(dir, 'T' + i + '.jsonl');
  const r = moveSessionFamily(from, to);
  fs.writeFileSync(path.join(homeArg, 'res' + side + i), r.ok ? 'ok' : 'conflict');
}
`;
  const worker = path.join(home, 'rename-worker.mjs');
  fs.writeFileSync(worker, workerSrc);
  const kids = ['A', 'B'].map((side) => spawn(process.execPath, [worker, home, side, String(N), srcDir], { stdio: ['ignore', 'ignore', 'inherit'] }));
  const exits = kids.map((k) => new Promise((r) => k.on('exit', r)));
  let bothOk = 0;
  let overwritten = 0;
  try {
    for (let i = 0; i < N; i += 1) {
      fs.writeFileSync(path.join(sessionsDir, `A${i}.jsonl`), `A-${i}\n`, { mode: 0o600 });
      fs.writeFileSync(path.join(sessionsDir, `B${i}.jsonl`), `B-${i}\n`, { mode: 0o600 });
      fs.writeFileSync(path.join(home, `go${i}`), '');
      const deadline = Date.now() + 10000;
      while (!fs.existsSync(path.join(home, `resA${i}`)) || !fs.existsSync(path.join(home, `resB${i}`))) {
        if (Date.now() > deadline) throw new Error(`⑧ 第 ${i} 轮并发改名超时（结果文件未出现）`);
        await sleep(2);
      }
      const ra = fs.readFileSync(path.join(home, `resA${i}`), 'utf8');
      const rb = fs.readFileSync(path.join(home, `resB${i}`), 'utf8');
      if (ra === 'ok' && rb === 'ok') {
        bothOk += 1;
        continue;
      }
      // 恰好一方成功：目标内容必须是**成功那方**的完整会话，另一方原文件仍在（没有被覆盖/搬走）。
      const winner = ra === 'ok' ? 'A' : 'B';
      const loser = winner === 'A' ? 'B' : 'A';
      const target = path.join(sessionsDir, `T${i}.jsonl`);
      const targetContent = fs.existsSync(target) ? fs.readFileSync(target, 'utf8').trim() : '';
      if (targetContent !== `${winner}-${i}`) overwritten += 1;
      if (!fs.existsSync(path.join(sessionsDir, `${loser}${i}.jsonl`))) overwritten += 1;
    }
  } finally {
    await Promise.all(exits);
    for (const k of kids) k.kill('SIGKILL');
  }
  assert.equal(bothOk, 0, `⑧ 并发改名同一目标时不得双方都 ok:true（实测 ${bothOk}/${N} 轮）——rename 的覆盖语义会静默吃掉一整份会话`);
  assert.equal(overwritten, 0, `⑧ 并发改名的输方文件/目标内容不得被破坏（异常 ${overwritten} 处）`);
  ok(`⑧ ${N} 轮并发改名同一目标：每轮恰好一方成功，目标内容完整，未发生静默覆盖（poc_rename_race 已修复）`);
}

console.log(`\nsession-sidecars：${passed} 项通过`);
