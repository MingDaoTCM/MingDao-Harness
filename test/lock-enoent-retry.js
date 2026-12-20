// M-06（v0.12.6，v0.12.5 完整审计 M-06）：文件锁竞争里的 ENOENT 瞬态必须有界重试。
//
// 缺陷：`src/atomic-write.js#tryAcquire` 只把 EEXIST/EACCES/EPERM/EBUSY 当可重试竞争，
// ENOENT 直接抛出。Windows 高频写（账本/事件/锁目录被并发清理或 delete-pending 窗口）实测
// 偶发锁文件 ENOENT → 整批写入失败（state-locks / session-events 首轮都出现过）。
// 修复：ENOENT 也返回结构化"稍后再试"，同步/异步锁循环把它纳入同一份 2s 有界预算，
// 并且**每次重试前** `mkdirSync(dirname, {recursive:true})` 重建父目录；父目录重建失败
// （非法路径/盘符）立刻抛原始 errno，绝不无限重试永久路径错误。
// EEXIST（别人持锁 → timeoutMs）与 EACCES/EPERM/EBUSY 的语义保持不变。
//
// 运行：node test/lock-enoent-retry.js（纯函数级注入 fs，离线、临时目录）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { withFileLockSync, withFileLock, retryDefaults } = await import(
  pathToFileURL(path.join(root, 'src', 'atomic-write.js')).href
);

let passed = 0;
/** @param {string} name */
const ok = (name) => {
  passed += 1;
  console.log(`  ✓ ${name}`);
};

/** 造一个 ENOENT 错误（errno 原文形状）。 @param {string} msg */
function enoent(msg) {
  /** @type {any} */
  const e = new Error(msg);
  e.code = 'ENOENT';
  return e;
}

const realOpenSync = fs.openSync;
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mdh-lock-enoent-'));

/**
 * 注入 fs.openSync：仅当目标路径 === lockPath 时按 hook 行为（可抛错/先删目录），其它路径照常。
 * @param {string} lockPath
 * @param {(attempt: number) => any} hook 返回 undefined = 交回真实 openSync；返回 Error 则抛出
 */
function withOpenHook(lockPath, hook) {
  let attempts = 0;
  // @ts-ignore 运行时替换内置函数（只影响本测试进程）
  fs.openSync = function (p, ...args) {
    if (String(p) === lockPath) {
      attempts += 1;
      const r = hook(attempts);
      if (r instanceof Error) throw r;
    }
    return realOpenSync.call(fs, p, ...args);
  };
  return {
    get attempts() {
      return attempts;
    },
    restore() {
      fs.openSync = realOpenSync;
    },
  };
}

try {
  // =========================================================================
  // ① 同步锁：一次 ENOENT 瞬态 → 重试后成功；回调只跑一次、锁文件最终释放
  // =========================================================================
  {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'sync-once-'));
    const lock = path.join(dir, 'x.lock');
    const hook = withOpenHook(lock, (n) => (n === 1 ? enoent('ENOENT: injected transient (sync)') : undefined));
    try {
      let ran = 0;
      let ret;
      try {
        ret = withFileLockSync(lock, () => {
          ran += 1;
          return 'done-sync';
        });
      } catch (err) {
        assert.fail(`T1：ENOENT 瞬态应被重试成功，而不是直接抛出（${/** @type {any} */ (err)?.code || err}）`);
      }
      assert.equal(ret, 'done-sync', 'T1：ENOENT 瞬态后同步锁应成功拿到并执行回调');
      assert.equal(ran, 1, 'T1：临界区只能执行一次');
      assert.equal(hook.attempts, 2, `T1：应恰好重试一次（实际 ${hook.attempts} 次 openSync）`);
      assert.equal(fs.existsSync(lock), false, 'T1：成功返回后锁文件必须已释放');
    } finally {
      hook.restore();
    }
  }
  ok('① 同步 withFileLockSync：注入一次 ENOENT → 重试成功、回调只执行一次、锁已释放');

  // =========================================================================
  // ② 同步锁：父目录被并发清掉（open 时真的 rmSync 目录）→ 重试前 mkdir 重建 → 最终成功
  // =========================================================================
  {
    const base = fs.mkdtempSync(path.join(tmpRoot, 'sync-rmdir-'));
    const locksDir = path.join(base, 'locks');
    fs.mkdirSync(locksDir);
    const lock = path.join(locksDir, 'x.lock');
    let removedOnce = false;
    const hook = withOpenHook(lock, (n) => {
      if (n === 1) {
        // 模拟"锁目录刚被并发清理"：目录消失 → open 会 ENOENT。
        fs.rmSync(locksDir, { recursive: true, force: true });
        removedOnce = true;
        return enoent('ENOENT: injected after dir removal');
      }
      return undefined;
    });
    try {
      let ret;
      try {
        ret = withFileLockSync(lock, () => 'recreated');
      } catch (err) {
        assert.fail(`T2：父目录被移除后应 mkdirSync 重建并重试成功，而不是抛出（${/** @type {any} */ (err)?.code || err}）`);
      }
      assert.equal(ret, 'recreated', 'T2：目录被临时移除后应重建父目录并成功');
      assert.equal(removedOnce, true, 'T2：（前置）注入确实移除了父目录');
      assert.ok(fs.statSync(locksDir).isDirectory(), 'T2：重试前必须 mkdirSync(dirname) 把父目录重建出来');
      assert.equal(hook.attempts, 2, `T2：重建后第二次 openSync 应成功（实际 ${hook.attempts} 次）`);
      assert.equal(fs.existsSync(lock), false, 'T2：成功返回后锁文件必须已释放');
    } finally {
      hook.restore();
    }
  }
  ok('② 同步锁：父目录被临时移除 → 每次重试前 mkdirSync(recursive) 重建 → 最终成功');

  // =========================================================================
  // ③ 异步锁：一次 ENOENT 瞬态 → 重试后成功（withFileLock 同样修复）
  // =========================================================================
  {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'async-once-'));
    const lock = path.join(dir, 'a.lock');
    const hook = withOpenHook(lock, (n) => (n === 1 ? enoent('ENOENT: injected transient (async)') : undefined));
    try {
      let ran = 0;
      const ret = await withFileLock(lock, async () => {
        ran += 1;
        return 'done-async';
      });
      assert.equal(ret, 'done-async', 'T3：ENOENT 瞬态后异步锁应成功');
      assert.equal(ran, 1, 'T3：异步临界区只能执行一次');
      assert.equal(hook.attempts, 2, `T3：异步锁应重试一次（实际 ${hook.attempts} 次）`);
      assert.equal(fs.existsSync(lock), false, 'T3：异步锁成功后锁文件必须已释放');
    } finally {
      hook.restore();
    }
  }
  ok('③ 异步 withFileLock：注入一次 ENOENT → 重试成功、锁已释放');

  // =========================================================================
  // ④ 永久 ENOENT：必须**有界**退出（2s 预算内抛原始 errno），回调绝不执行
  // =========================================================================
  {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'perm-'));
    const lock = path.join(dir, 'p.lock');
    const hook = withOpenHook(lock, () => enoent('ENOENT: injected permanent'));
    try {
      let ran = 0;
      let caught = null;
      const t0 = Date.now();
      try {
        withFileLockSync(lock, () => {
          ran += 1;
        });
      } catch (err) {
        caught = err;
      }
      const elapsed = Date.now() - t0;
      assert.ok(caught, 'T4：永久 ENOENT 必须抛出错误（不能静默成功）');
      assert.equal(/** @type {any} */ (caught).code, 'ENOENT', 'T4：应保留原始 errno（ENOENT）');
      assert.equal(ran, 0, 'T4：拿不到锁时回调绝不能执行');
      assert.ok(elapsed >= 1500, `T4：应在有界预算内重试而不是立刻放弃（elapsed=${elapsed}ms）`);
      assert.ok(elapsed < 5000, `T4：永久 ENOENT 必须有界退出（elapsed=${elapsed}ms，预算=${retryDefaults().budgetMs}ms）`);
      assert.ok(hook.attempts >= 3, `T4：应有多次重试（实际 ${hook.attempts} 次）`);
      assert.ok(hook.attempts <= 60, `T4：重试次数必须有界（实际 ${hook.attempts} 次）`);
      // 预算结束后锁文件不得残留（我们从未成功创建它）。
      assert.equal(fs.existsSync(lock), false, 'T4：失败的锁尝试不得留下锁文件');
    } finally {
      hook.restore();
    }
  }
  ok('④ 永久 ENOENT：在 2s 预算内有界退出、抛原始 ENOENT、回调不执行、重试次数有界');

  // =========================================================================
  // ⑤ 非 ENOENT 的永久错误（EINVAL）仍立即抛出：不能被"瞬态化"
  // =========================================================================
  {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'einval-'));
    const lock = path.join(dir, 'e.lock');
    const hook = withOpenHook(lock, () => {
      /** @type {any} */
      const e = new Error('EINVAL: injected permanent');
      e.code = 'EINVAL';
      return e;
    });
    try {
      const t0 = Date.now();
      assert.throws(() => withFileLockSync(lock, () => 'never'), /EINVAL/, 'T5：EINVAL 应原样抛出');
      const elapsed = Date.now() - t0;
      assert.equal(hook.attempts, 1, `T5：非瞬态 errno 不得重试（实际 ${hook.attempts} 次）`);
      assert.ok(elapsed < 800, `T5：EINVAL 应立即失败而不是空转预算（elapsed=${elapsed}ms）`);
    } finally {
      hook.restore();
    }
  }
  ok('⑤ 非 ENOENT 永久错误（EINVAL）仍立即抛出、不重试（保留其它 errno 语义）');

  // =========================================================================
  // ⑥ EEXIST 语义不变：锁被活进程持有 → 等待到 timeoutMs 抛"获取文件锁超时"
  // =========================================================================
  {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'eexist-'));
    const lock = path.join(dir, 'held.lock');
    // 与 tryAcquire 写入口径一致：本进程存活 + 入口脚本 basename 作身份凭据。
    fs.writeFileSync(
      lock,
      JSON.stringify({ pid: process.pid, at: Date.now(), cmd: path.basename(process.argv[1] || process.execPath) }),
      { mode: 0o600 }
    );
    const t0 = Date.now();
    let caught = null;
    try {
      withFileLockSync(lock, () => 'never', { timeoutMs: 120, staleMs: 5000 });
    } catch (err) {
      caught = err;
    }
    const elapsed = Date.now() - t0;
    assert.ok(caught, 'T6：EEXIST 活锁必须等待到超时并抛出');
    assert.match(String(/** @type {any} */ (caught).message), /获取文件锁超时/, 'T6：EEXIST 超时文案应保持"获取文件锁超时"');
    assert.ok(elapsed >= 100, `T6：EEXIST 应等待到 timeoutMs（elapsed=${elapsed}ms）`);
    assert.ok(elapsed < 2000, `T6：EEXIST 不得被 2s 瞬态预算吞掉（elapsed=${elapsed}ms）`);
    assert.ok(fs.existsSync(lock), 'T6：别人的活锁不得被等待方删除');
  }
  ok('⑥ EEXIST 语义不变：活锁等待到 timeoutMs 抛"获取文件锁超时"，不误删他人锁');

  console.log(`\nlock-enoent-retry：全部通过（${passed} 组） ✓`);
} finally {
  fs.openSync = realOpenSync;
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
