// 工作空间 / 路径围栏行为套件（v0.7.0 §1.2「变异补盲」）：`src/workspace.js` 此前 0 条变异。
//
//   node test/workspace-fence.js
//
// 这里刻意把「围栏」按真实实现拆成三层，每层都用**行为**断言：
//   ① `src/workspace.js`：工作空间注册表 / 会话→目录映射 / 路径归一 / 跨进程锁 / 写失败可见
//   ② `src/tools/fs-tools.js` 的 `withinRoot` 与 read/write：`..`、绝对路径、符号链接、
//      **悬空符号链接**（v0.6.5 的真实逃生通道）、链接成环
//   ③ `src/web/routes/domains/workspace.js`：登记闸门与目录浏览的 realpath 围栏
//      （只按字符串前缀比较的话，一个 `ln -s /` 就能越界枚举）
//
// 断言带 `W<n>：` 前缀；变异批次 batch74 用这些关键词证明红的是对应变异。

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createLinkSupport, makeRealSymlink } from './_link-support.js';

const srcDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const load = (/** @type {string} */ rel) => import(pathToFileURL(path.join(srcDir, rel)).href);

process.env.MINGDAO_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-ws-boot-'));
const ws = await load('workspace.js');
const { withinRoot, read, write } = await load('tools/fs-tools.js');
const { handle } = await load('web/routes/domains/workspace.js');

const cleanups = [];
const tmp = (/** @type {string} */ tag) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `mingdao-ws-${tag}-`));
  cleanups.push(d);
  return d;
};
/** 建在 cwd 下的临时目录：`path.relative(cwd, dir)` 在 Windows 跨盘时返回**绝对路径**，
 * 会让 W3/W8 的"相对路径归一"断言在 Windows 上失去判别力（v0.6.33 Windows 变异腿：
 * batch74 ②④⑦ 逃逸就是因为 rel 变成了绝对路径）。放在 cwd 下保证 rel 恒为相对。
 */
function tmpUnderCwd(/** @type {string} */ tag) {
  const d = fs.mkdtempSync(path.join(process.cwd(), `.mingdao-ws-${tag}-`));
  cleanups.push(d);
  return d;
}
/** 切到一个隔离的 MINGDAO_HOME（注册表/会话映射都写在这里）。 */
function setHome(/** @type {string} */ tag) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), `mingdao-ws-home-${tag}-`));
  cleanups.push(home);
  process.env.MINGDAO_HOME = home;
  return home;
}
// 真实存在、且不在允许根（家目录 / os.tmpdir()）内的目录：W14/W15 的软链越界目标。
// 不能用 `/etc`（Windows 上不存在），也不能用 os.tmpdir() 子目录（tmpdir 是允许根）。
const OUTSIDE_REAL_DIR = () =>
  process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'Temp') : '/var/tmp';
// 符号链接能力探测（v0.10.1，报告3 H-3）：Windows 非管理员建链会 EPERM。首次探测后记住结果，
// 依赖软链的子项**显式跳过并打印**（绝不静默跳过、也绝不因此让套件红）。
const links = createLinkSupport();
let passed = 0;
const ok = (/** @type {string} */ n) => {
  passed += 1;
  console.log(`  ✓ ${n}`);
};
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
/** @param {any} cond @param {string} tag @param {string} detail */
function check(cond, tag, detail) {
  assert.ok(cond, `${tag}：${detail}`);
}
const ctxFor = (/** @type {string} */ cwd) => ({ cwd, cfg: { fsAllowDirs: [] }, readCache: new Map(), undoStore: { backups: new Map() } });
/** @param {any} r */
const errorText = (r) => String(r?.error || r?.output || '');

try {
  // -------------------------------------------------------------------------
  // W1 注册表基本行为：add / list / path / currentWorkspace
  // -------------------------------------------------------------------------
  {
    setHome('basic');
    const dir = tmp('basic-dir');
    const r = await ws.addWorkspace('proj-one', dir);
    check(r.ok === true && r.dir === dir, 'W1：addWorkspace 必须返回登记后的绝对目录', JSON.stringify(r));
    check(ws.workspacePath('proj-one') === dir, 'W1：workspacePath 必须能取回目录', String(ws.workspacePath('proj-one')));
    check(ws.listWorkspaces().some((w) => w.name === 'proj-one'), 'W1：listWorkspaces 必须列出已登记项', JSON.stringify(ws.listWorkspaces()));
    check(ws.currentWorkspace(dir)?.name === 'proj-one', 'W1：currentWorkspace 必须按目录认出来', JSON.stringify(ws.currentWorkspace(dir)));
    ok('W1 注册表：add/list/path/current');
  }

  // -------------------------------------------------------------------------
  // W2 输入校验与错误可见：空名 / 路径分隔符 / 目录不存在
  // -------------------------------------------------------------------------
  {
    setHome('validate');
    const dir = tmp('validate-dir');
    const r1 = await ws.addWorkspace('   ', dir);
    check(r1.error === '名称不能为空', 'W2：空名必须报错', JSON.stringify(r1));
    const r2 = await ws.addWorkspace('a/b', dir);
    check(String(r2.error || '').includes('路径分隔符'), 'W2：含路径分隔符的名称必须报错', JSON.stringify(r2));
    const missing = path.join(tmp('validate-missing'), 'nope');
    const r3 = await ws.addWorkspace('ghost', missing);
    check(String(r3.error || '').includes('目录不存在'), 'W2：不存在的目录必须报错且带路径', JSON.stringify(r3));
    check(ws.listWorkspaces().length === 0, 'W2：校验失败不得留下半截登记', JSON.stringify(ws.listWorkspaces()));
    ok('W2 输入校验：错误可见且不产生副作用');
  }

  // -------------------------------------------------------------------------
  // W3 挂载点归一：相对路径必须落成绝对路径（否则 UI 里同目录会登记成两个）
  // -------------------------------------------------------------------------
  {
    setHome('normalize');
    const dir = tmpUnderCwd('normalize-dir');
    const rel = path.relative(process.cwd(), dir);
    const r = await ws.addWorkspace('rel-proj', rel);
    check(r.ok === true, 'W3：相对路径登记必须成功', JSON.stringify(r));
    check(path.isAbsolute(r.dir), 'W3：登记的目录必须是绝对路径', String(r.dir));
    check(r.dir === path.resolve(rel), 'W3：登记的目录必须归一（消解 .. 与重复分隔符）', `${r.dir} vs ${path.resolve(rel)}`);
    check(r.dir === dir, 'W3：归一后的路径必须等于真实目录', `${r.dir} vs ${dir}`);
    check(ws.currentWorkspace(rel)?.name === 'rel-proj', 'W3：按相对 cwd 反查工作空间也必须命中（currentWorkspace 要先归一）', JSON.stringify(ws.currentWorkspace(rel)));
    ok('W3 挂载点归一：相对路径 → 绝对路径');
  }

  // -------------------------------------------------------------------------
  // W4 覆盖登记：目录更新但 createdAt 保留（"何时加进来的"不因改目录而重置）
  // -------------------------------------------------------------------------
  {
    setHome('overwrite');
    const d1 = tmp('overwrite-1');
    const d2 = tmp('overwrite-2');
    await ws.addWorkspace('same', d1);
    const created = ws.loadWorkspaces()['same'].createdAt;
    await sleep(15);
    const r = await ws.addWorkspace('same', d2);
    const entry = ws.loadWorkspaces()['same'];
    check(r.ok === true && entry.dir === d2, 'W4：同名再次登记必须覆盖目录', JSON.stringify(entry));
    check(entry.createdAt === created, 'W4：覆盖目录不得重置 createdAt', `${entry.createdAt} vs ${created}`);
    check(entry.lastUsed > created, 'W4：覆盖登记必须刷新 lastUsed', `${entry.lastUsed} vs ${created}`);
    ok('W4 覆盖登记：目录更新、createdAt 保留');
  }

  // -------------------------------------------------------------------------
  // W5 改名：成功 / 不存在 / 重名 / 原名空操作
  // -------------------------------------------------------------------------
  {
    setHome('rename');
    const dir = tmp('rename-dir');
    await ws.addWorkspace('old-name', dir);
    const r1 = await ws.renameWorkspace('old-name', 'new-name');
    check(r1.ok === true, 'W5：改名必须成功', JSON.stringify(r1));
    check(ws.workspacePath('new-name') === dir && ws.workspacePath('old-name') === null, 'W5：改名后旧名必须消失', JSON.stringify(ws.loadWorkspaces()));
    const r2 = await ws.renameWorkspace('missing', 'whatever');
    check(String(r2.error || '').includes('不存在'), 'W5：改名不存在的项必须报错', JSON.stringify(r2));
    await ws.addWorkspace('dup', dir);
    const r3 = await ws.renameWorkspace('new-name', 'dup');
    check(String(r3.error || '').includes('已存在'), 'W5：改名为已存在的名称必须报错', JSON.stringify(r3));
    const r4 = await ws.renameWorkspace('new-name', 'new-name');
    check(ws.workspacePath('new-name') === dir, 'W5：原名改名必须是无操作（不得自删）', JSON.stringify(r4));
    ok('W5 改名：成功/不存在/重名/自改名');
  }

  // -------------------------------------------------------------------------
  // W6 删除：存在返回 true，不存在返回 false（不是错误）
  // -------------------------------------------------------------------------
  {
    setHome('remove');
    const dir = tmp('remove-dir');
    await ws.addWorkspace('gone-soon', dir);
    check((await ws.removeWorkspace('gone-soon')) === true, 'W6：删除已存在项必须返回 true', '');
    check((await ws.removeWorkspace('gone-soon')) === false, 'W6：删除不存在项必须返回 false', '');
    check(ws.workspacePath('gone-soon') === null, 'W6：删除后不得还能取到目录', String(ws.workspacePath('gone-soon')));
    ok('W6 删除：存在 true / 不存在 false');
  }

  // -------------------------------------------------------------------------
  // W7 sort：按 lastUsed 降序（不是按名字，也不是按插入顺序）
  // -------------------------------------------------------------------------
  {
    const home = setHome('sort');
    const dir = tmp('sort-dir');
    fs.writeFileSync(
      path.join(home, 'workspaces.json'),
      JSON.stringify({
        aaa: { dir, createdAt: 1, lastUsed: 100 },
        bbb: { dir, createdAt: 1, lastUsed: 300 },
        ccc: { dir, createdAt: 1, lastUsed: 200 },
      })
    );
    const names = ws.listWorkspaces().map((w) => w.name);
    check(names.join(',') === 'bbb,ccc,aaa', 'W7：最近使用的工作空间必须排在最前（lastUsed 降序）', names.join(','));
    ok('W7 排序：lastUsed 降序');
  }

  // -------------------------------------------------------------------------
  // W8 会话→目录映射：相对路径归一 / 改名迁移 / 删除
  // -------------------------------------------------------------------------
  {
    setHome('session');
    const dir = tmpUnderCwd('session-dir');
    const rel = path.relative(process.cwd(), dir);
    await ws.setSessionWorkspace('sess-1', rel);
    check(ws.getSessionWorkspace('sess-1') === path.resolve(rel), 'W8：会话目录必须归一为绝对路径', String(ws.getSessionWorkspace('sess-1')));
    await ws.moveSessionWorkspace('sess-1', 'sess-2');
    check(ws.getSessionWorkspace('sess-2') === path.resolve(rel), 'W8：会话改名后目录必须跟着走', String(ws.getSessionWorkspace('sess-2')));
    check(ws.getSessionWorkspace('sess-1') === null, 'W8：会话改名后旧键必须删除', String(ws.getSessionWorkspace('sess-1')));
    check((await ws.removeSessionWorkspace('sess-2')) === true, 'W8：删除会话映射必须返回 true', '');
    check((await ws.removeSessionWorkspace('sess-2')) === false, 'W8：删除不存在的会话映射必须返回 false', '');
    check(ws.getSessionWorkspace('sess-2') === null, 'W8：删除后不得还能取到目录', String(ws.getSessionWorkspace('sess-2')));
    ok('W8 会话映射：归一 / 迁移 / 删除');
  }

  // -------------------------------------------------------------------------
  // W9 跨进程锁：外部持有 workspaces.json.lock 时 addWorkspace 必须等，不能直接读-改-写
  // -------------------------------------------------------------------------
  {
    const home = setHome('lock');
    const lockPath = path.join(home, 'workspaces.json.lock');
    fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, at: Date.now(), cmd: 'workspace-fence.js' }));
    let settled = false;
    const pending = ws.addWorkspace('waits-for-lock', tmp('lock-dir')).then((r) => {
      settled = true;
      return r;
    });
    await sleep(250);
    check(settled === false, 'W9：addWorkspace 必须在跨进程锁内（外部持锁时应等待）', `250ms 内就完成了：${settled}`);
    fs.unlinkSync(lockPath);
    const r = await pending;
    check(r.ok === true && ws.workspacePath('waits-for-lock') !== null, 'W9：锁释放后登记必须完成', JSON.stringify(r));
    ok('W9 跨进程锁：外部持锁会等待，释放后完成');
  }

  // -------------------------------------------------------------------------
  // W10 写失败可见：注册表不可写时返回 {error}，不得假成功
  // -------------------------------------------------------------------------
  {
    const home = setHome('writefail');
    const dir = tmp('writefail-dir');
    fs.mkdirSync(path.join(home, 'workspaces.json')); // 目标路径被目录占住 → 原子写 rename 必失败
    const r = await ws.addWorkspace('cannot-write', dir);
    check(Boolean(r && r.error), 'W10：注册表写入失败必须返回 error（不得报 ok）', JSON.stringify(r));
    check(String(r.error).includes('写入失败'), 'W10：写失败原因必须可操作（包含"写入失败"）', String(r.error));
    ok('W10 写失败可见：返回 error 而不是假成功');
  }

  // -------------------------------------------------------------------------
  // W11 withinRoot：`..` / 绝对路径 / 符号链接 / 悬空链接 / 成环
  // -------------------------------------------------------------------------
  {
    const root = tmp('fence-root');
    const outside = tmp('fence-outside');
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'outside-secret');
    fs.mkdirSync(path.join(root, 'inside'));
    fs.writeFileSync(path.join(root, 'inside', 'ok.txt'), 'inside-ok');
    // 符号链接逃逸（真实建链接）。建不出真链的平台（Windows 非管理员 EPERM）**显式跳过**，
    // 不能直接崩：`withinRoot` 的软链判定另有桩 fs 单测覆盖（smoke §124），这里只测真实链路。
    let symlinksReady = links.supported();
    const makeLinks = [
      [outside, path.join(root, 'escape'), 'dir'], // 逃逸到根外
      [path.join(outside, 'new-target.txt'), path.join(root, 'dangling-out'), 'file'], // 悬空、指向根外
      [path.join(root, 'inside', 'new-file.txt'), path.join(root, 'dangling-in'), 'file'], // 悬空、指向根内
      ['cycle', path.join(root, 'cycle'), 'file'], // 链接成环
    ];
    for (const [target, linkPath, type] of makeLinks) {
      if (!links.makeLink(target, linkPath, /** @type {any} */ (type))) symlinksReady = false;
    }

    check(withinRoot(root, path.join(root, 'inside', 'ok.txt')) === true, 'W11：根内文件必须放行', '');
    check(withinRoot(root, path.join(root, 'inside', 'not-created.txt')) === true, 'W11：根内新文件（父目录存在）必须放行', '');
    check(withinRoot(root, path.join(root, '..', 'x.txt')) === false, 'W11：.. 逃逸必须拒绝', '');
    check(withinRoot(root, path.join(outside, 'secret.txt')) === false, 'W11：绝对路径越界必须拒绝', '');
    if (symlinksReady) {
      check(withinRoot(root, path.join(root, 'escape', 'secret.txt')) === false, 'W11：符号链接逃逸必须拒绝（realpath 一层不能少）', '');
      check(withinRoot(root, path.join(root, 'dangling-out')) === false, 'W11：悬空符号链接指向根外必须拒绝', '');
      check(withinRoot(root, path.join(root, 'dangling-in')) === true, 'W11：悬空符号链接指向根内必须放行', '');
      check(withinRoot(root, path.join(root, 'cycle')) === false, 'W11：链接成环必须 fail-closed（有界拒绝）', '');
    } else {
      links.skip('W11 符号链接逃逸 / 悬空链接 / 链接成环');
    }
    ok(`W11 withinRoot：.. / 绝对路径${symlinksReady ? ' / 软链 / 悬空 / 成环' : '（软链子项已跳过）'}`);
  }

  // -------------------------------------------------------------------------
  // W12 read 工具：越界必须拒绝且错误可见
  // -------------------------------------------------------------------------
  {
    const workdir = tmp('read-work');
    const outside = tmp('read-outside');
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'outside-secret');
    const linkReady = links.makeLink(outside, path.join(workdir, 'link-dir'), 'dir');
    const ctx = ctxFor(workdir);

    const r1 = read({ path: path.relative(workdir, path.join(outside, 'secret.txt')) }, ctx);
    check(r1.ok === false && errorText(r1).includes('路径越界'), 'W12：read ../ 越界必须拒绝且报错可见', JSON.stringify(r1));
    if (linkReady) {
      const r2 = read({ path: 'link-dir/secret.txt' }, ctx);
      check(r2.ok === false && errorText(r2).includes('路径越界'), 'W12：read 经符号链接越界必须拒绝且报错可见', JSON.stringify(r2));
      check(!String(r2.output || '').includes('outside-secret'), 'W12：越界读取不得把内容返回给模型', String(r2.output || ''));
    } else {
      links.skip('W12 read 经符号链接越界');
    }
    ok(`W12 read 围栏：越界拒绝且错误可见${linkReady ? '' : '（软链子项已跳过）'}`);
  }

  // -------------------------------------------------------------------------
  // W13 write 经悬空符号链接逃逸：拒绝落盘，且根外目标文件不得被创建
  // -------------------------------------------------------------------------
  {
    const workdir = tmp('write-work');
    const outside = tmp('write-outside');
    const target = path.join(outside, 'pwned.txt');
    if (links.makeLink(target, path.join(workdir, 'dangle'), 'file')) {
      const r = write({ path: 'dangle', content: 'pwn' }, ctxFor(workdir));
      check(r.ok === false && errorText(r).includes('路径越界'), 'W13：write 经悬空链接越界必须拒绝', JSON.stringify(r));
      check(!fs.existsSync(target), 'W13：被拒绝的写入不得在根外创建文件', target);
      ok('W13 write 围栏：悬空链接逃逸被拒且无副作用');
    } else {
      links.skip('W13 write 经悬空链接逃逸');
    }
  }

  // -------------------------------------------------------------------------
  // W14 Web 登记闸门：符号链接指向允许根之外必须拒；允许根内必须放行
  // -------------------------------------------------------------------------
  {
    const home = setHome('web-add');
    const workRoot = tmp('web-root');
    // 软链目标必须**真实存在**且**不在允许根**（家目录 / os.tmpdir()）里：
    //   · 不用 `/etc`：Windows 上它解析成当前盘根的 `\\etc`（不存在），`statSync` 先报
    //     「目录不存在」，走不到「不在允许范围」那条判据（v0.6.33 Windows 变异腿暴露）；
    //   · 也不用另一个 os.tmpdir() 子目录：tmpdir 本身是允许根，会被正常放行（本机复现 200）。
    // `/var/tmp` 与 `%SystemRoot%\\Temp` 都真实存在且在允许根之外，语义不变：软链指向根外。
    const outside = OUTSIDE_REAL_DIR();
    const link = path.join(workRoot, 'link-to-outside');
    const linkReady = links.makeLink(outside, link, 'dir');
    const deps = { cfg: {}, state: { workingDir: workRoot }, startupCwd: workRoot };
    const shared = {
      MAX_API_BODY: 1024 * 1024,
      json: (/** @type {any} */ res, /** @type {number} */ status, /** @type {any} */ obj) => {
        res.status = status;
        res.body = obj;
      },
      readBody: async (/** @type {any} */ req) => req.body,
    };
    const call = async (/** @type {string} */ method, /** @type {string} */ p, /** @type {any} */ body = null, /** @type {string} */ search = '') => {
      const req = { body };
      const res = { status: 0, body: null };
      const hit = await handle({ req, res, method, p, url: new URL(`http://x${p}${search}`) }, deps, shared);
      return { hit, status: res.status, body: res.body };
    };

    if (linkReady) {
      const bad = await call('POST', '/api/workspaces', { action: 'add', name: 'zz-etc', dir: link, create: false });
      check(bad.status === 400, 'W14：符号链接指向允许根之外时必须拒绝登记', JSON.stringify(bad));
      check(String(bad.body?.error || '').includes('不在允许范围'), 'W14：拒绝理由必须可见（不在允许范围）', JSON.stringify(bad.body));
    } else {
      links.skip('W14 Web 登记闸门的软链越界');
    }

    const goodDir = path.join(workRoot, 'proj');
    const good = await call('POST', '/api/workspaces', { action: 'add', name: 'zz-inside', dir: goodDir, create: true });
    check(good.status === 200 && good.body?.ok === true, 'W14：允许根内的目录必须可以登记', JSON.stringify(good));
    check(fs.existsSync(goodDir), 'W14：允许根内的目录必须按请求创建', goodDir);
    check(ws.workspacePath('zz-inside') !== null, 'W14：登记必须真的写进注册表', JSON.stringify(ws.loadWorkspaces()));
    ok(`W14 Web 登记闸门：软链越界拒绝 / 根内放行${linkReady ? '' : '（软链子项已跳过）'}`);
  }

  // -------------------------------------------------------------------------
  // W15 Web 目录浏览围栏：软链指向允许根之外必须 403；允许根内必须 200
  // -------------------------------------------------------------------------
  {
    const home = setHome('web-browse');
    const workRoot = tmp('browse-root');
    const inside = path.join(workRoot, 'visible');
    fs.mkdirSync(inside);
    const outside = OUTSIDE_REAL_DIR();
    const link = path.join(workRoot, 'link-to-outside');
    const linkReady = links.makeLink(outside, link, 'dir');
    const deps = { cfg: {}, state: { workingDir: workRoot }, startupCwd: workRoot };
    const shared = {
      MAX_API_BODY: 1024 * 1024,
      json: (/** @type {any} */ res, /** @type {number} */ status, /** @type {any} */ obj) => {
        res.status = status;
        res.body = obj;
      },
      readBody: async (/** @type {any} */ req) => req.body,
    };
    const call = async (/** @type {string} */ search) => {
      const res = { status: 0, body: null };
      const hit = await handle({ req: {}, res, method: 'GET', p: '/api/fs-browse', url: new URL(`http://x/api/fs-browse${search}`) }, deps, shared);
      return { hit, status: res.status, body: res.body };
    };

    if (linkReady) {
      const bad = await call(`?dir=${encodeURIComponent(link)}`);
      check(bad.status === 403, 'W15：目录浏览的软链逃逸必须 403', JSON.stringify(bad));
      check(String(bad.body?.error || '').includes('不在可浏览范围'), 'W15：403 理由必须可见', JSON.stringify(bad.body));
    } else {
      links.skip('W15 Web 目录浏览的软链逃逸');
    }

    const good = await call(`?dir=${encodeURIComponent(workRoot)}`);
    check(good.status === 200 && good.body?.ok === true, 'W15：允许根内目录必须可浏览', JSON.stringify(good));
    check((good.body?.entries || []).some((e) => e.name === 'visible'), 'W15：浏览结果必须列出根内子目录', JSON.stringify(good.body?.entries));
    ok(`W15 Web 浏览围栏：软链 403 / 根内 200${linkReady ? '' : '（软链子项已跳过）'}`);
  }

  // -------------------------------------------------------------------------
  // W16 家目录作工作区：凭证/私钥目录必须显式拒绝（v0.11.0 安全审计 #2）
  //
  // 家目录当工作区是受支持形态（workspace.js 只校验存在），旧围栏根=cwd 于是
  // read('.mingdao/credentials.json') / read('.ssh/id_ed25519') 在"根内"直接返回明文
  // （read 是只读工具，ask/readonly 档零确认放行）。现在必须**显式拒绝且错误可见**。
  // -------------------------------------------------------------------------
  {
    const fakeHome = tmp('home-fence');
    const fakeMdh = path.join(fakeHome, '.mingdao');
    fs.mkdirSync(fakeMdh, { recursive: true });
    fs.mkdirSync(path.join(fakeHome, '.ssh'), { recursive: true });
    fs.mkdirSync(path.join(fakeHome, '.gnupg'), { recursive: true });
    fs.writeFileSync(path.join(fakeMdh, 'credentials.json'), '{"deepseek":"sk-cred-LEAK"}', { mode: 0o600 });
    fs.writeFileSync(path.join(fakeHome, '.ssh', 'id_ed25519'), '-----BEGIN OPENSSH PRIVATE KEY-----');
    fs.writeFileSync(path.join(fakeHome, 'notes.txt'), 'ordinary workspace file');
    const prevHome = process.env.MINGDAO_HOME;
    process.env.MINGDAO_HOME = fakeMdh; // 让 mingdaoHome() 指向这个临时家目录的凭证库
    try {
      const ctx = ctxFor(fakeHome);
      const cred = read({ path: '.mingdao/credentials.json' }, ctx);
      check(cred.ok === false, 'W16：cwd=家目录时 read(.mingdao/credentials.json) 必须拒绝', JSON.stringify(cred));
      check(/敏感路径/.test(errorText(cred)), 'W16：凭证库拒绝理由必须可见（敏感路径）', errorText(cred));
      check(!String(cred.output || '').includes('sk-cred-LEAK'), 'W16：凭证库内容不得返回给模型', String(cred.output || ''));
      const priv = read({ path: '.ssh/id_ed25519' }, ctx);
      check(priv.ok === false && /敏感路径/.test(errorText(priv)), 'W16：cwd=家目录时 read(.ssh/id_ed25519) 必须拒绝', JSON.stringify(priv));
      const gnupg = write({ path: '.gnupg/gpg.conf', content: 'x' }, ctx);
      check(gnupg.ok === false && /敏感路径/.test(errorText(gnupg)), 'W16：write 到 .gnupg 必须拒绝', JSON.stringify(gnupg));
      check(!fs.existsSync(path.join(fakeHome, '.gnupg', 'gpg.conf')), 'W16：被拒绝的写入不得落盘', '');
      // 白名单也不能"解禁"凭证目录（凭证目录是边界，不是普通越界）
      const ctxAllow = { ...ctx, cfg: { fsAllowDirs: [fakeMdh, path.join(fakeHome, '.ssh')] } };
      const allowCred = read({ path: path.join(fakeMdh, 'credentials.json') }, ctxAllow);
      check(allowCred.ok === false && /敏感路径/.test(errorText(allowCred)), 'W16：fsAllowDirs 不得放行凭证目录', JSON.stringify(allowCred));
      // 对照：普通工作区文件仍必须放行（不能因为堵凭证把正常文件也拦掉）
      const normal = read({ path: 'notes.txt' }, ctx);
      check(normal.ok === true && String(normal.output || '').includes('ordinary workspace file'), 'W16：家目录里的普通文件仍必须可读', JSON.stringify(normal));
      ok('W16 cwd=家目录：凭证库/私钥/.gnupg 拒绝且理由可见，普通文件放行');

      // -----------------------------------------------------------------------
      // W17：cwd **就是** MINGDAO_HOME（家目录当工作区的最直接形态）
      //
      // v0.11.0 CI 实跑抓到的回归：安全批把**整个 MINGDAO_HOME** 当敏感目录 deny，
      // 于是"工作目录 = MINGDAO_HOME"时连普通文件都写不进去（smoke 的续跑闭环因此红在
      // 四条腿）。家目录可以被当工作区 → 普通文件必须放行，只有敏感文件仍拒。
      // -----------------------------------------------------------------------
      const ctxHome = ctxFor(fakeMdh);
      const wHome = write({ path: 'a.txt', content: 'ordinary' }, ctxHome);
      check(wHome.ok === true && fs.existsSync(path.join(fakeMdh, 'a.txt')), 'W17：cwd==MINGDAO_HOME 时普通文件必须可写', JSON.stringify(wHome));
      const credHome = read({ path: 'credentials.json' }, ctxHome);
      check(credHome.ok === false && /敏感路径/.test(errorText(credHome)), 'W17：cwd==MINGDAO_HOME 时 read(credentials.json) 必须拒绝', JSON.stringify(credHome));
      const configHome = read({ path: 'config.json' }, ctxHome);
      check(configHome.ok === false && /敏感路径/.test(errorText(configHome)), 'W17：cwd==MINGDAO_HOME 时 read(config.json) 必须拒绝', JSON.stringify(configHome));
      ok('W17 cwd==MINGDAO_HOME：普通文件可写，凭证/配置仍拒绝');

      // -----------------------------------------------------------------------
      // W18：deny 与目标**两侧 realpath 同口径**（v0.11.0 macOS 漏判的回归）
      //
      // 旧实现 deny 列表存未 realpath 的路径、目标侧走 realpath：macOS 的 `/var` → `/private/var`
      // 让这条安全修复整条失效（本地门禁全绿、CI 才红）。这里用自建目录软链复现，
      // 不依赖平台的 /var 链接；软链不可用的平台显式跳过（绝不静默）。
      // -----------------------------------------------------------------------
      let w18LinkReady = true;
      {
        const linkRoot = tmp('home-symlink');
        const linkHome = path.join(linkRoot, 'home-link');
        // 用 junction 兜底：Windows 上目录 junction **不需要**管理员/开发者模式，而符号链接需要；
        // 非 Windows 平台 type 被忽略（等同普通软链）。这样「realpath 同口径」在所有平台都有观测面，
        // 不会因为 CI 建链权限差异让 batch98 ① 在 Windows 上静默逃逸。
        w18LinkReady = makeRealSymlink(fakeMdh, linkHome, 'junction');
        if (!w18LinkReady && links.supported()) w18LinkReady = links.makeLink(fakeMdh, linkHome, 'dir');
        if (w18LinkReady) {
          const prevMdh = process.env.MINGDAO_HOME;
          process.env.MINGDAO_HOME = linkHome; // deny 侧是链接路径，目标侧是 realpath —— 必须仍拒
          try {
            const viaReal = read({ path: path.join(fakeMdh, 'credentials.json') }, ctxFor(fakeMdh));
            check(viaReal.ok === false && /敏感路径/.test(errorText(viaReal)), 'W18：MINGDAO_HOME 是符号链接时（realpath 访问）凭证必须拒绝', JSON.stringify(viaReal));
            const viaLink = read({ path: path.join(linkHome, 'credentials.json') }, ctxFor(linkHome));
            check(viaLink.ok === false && /敏感路径/.test(errorText(viaLink)), 'W18：经符号链接路径访问凭证必须拒绝', JSON.stringify(viaLink));
          } finally {
            process.env.MINGDAO_HOME = prevMdh;
          }
        } else {
          links.skip('W18 符号链接路径下的凭证拒绝');
        }
      }
      ok(`W18 realpath 同口径：符号链接路径访问凭证仍拒绝${w18LinkReady ? '' : '（软链子项已跳过）'}`);
    } finally {
      process.env.MINGDAO_HOME = prevHome;
    }
  }

  console.log(`\nworkspace-fence：${passed} 项全部通过（软链子项按本机能力跳过时已显式打印）`);
} finally {
  for (const dir of cleanups) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 清理失败不影响结论 */
    }
  }
}
