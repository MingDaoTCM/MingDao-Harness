// 会话「文件族」生命周期（v0.10.1，v0.8.1 审计报告2 M-06）；
// v0.11.0（会话与持久化域 P1）：删除/改名全程持会话主文件锁，且**锁文件不搬迁、不删除**。
//
// 为什么需要这个模块：此前 `POST /api/session` 的 delete 只 `unlink(.jsonl)`、rename 只
// `rename(.jsonl)`，而一个会话在磁盘上实际有 6 个文件（以实际代码为准，见 `sessionFileFamily()`）：
//
//   <home>/sessions/<name>.jsonl                     消息本体
//   <home>/sessions/<name>.jsonl.lock                会话写锁（append / rewrite）
//   <home>/sessions/<name>.events.ndjson             事件侧车（v0.7.0 §1.1）
//   <home>/sessions/<name>.events.ndjson.lock        事件追加锁（session-events.js）
//   <home>/taskstates/<name>.jsonl.json              任务检查点侧车（task-state.js，名字就是「会话文件名 + .json」）
//   <home>/taskstates/<name>.jsonl.json.lock         检查点写锁
//
// 残留的后果（审计实测）：磁盘只增不减；`scripts/event-parity.mjs` 的对拍集合里出现
// 「有事件侧车、没有会话」的幽灵；删除后再新建同名会话会继承旧事件日志（seq 从旧值继续），
// 客户端按游标重取时拿到不属于本会话的事件。
//
// v0.11.0 两个 P1 修复（都有 PoC 实测）：
//   ① **删除/改名必须持 `<main>.lock`**（与 appendMessages/rewriteSession 同一把锁）。
//      此前删除不持锁：并发 append 在删除把主文件搬走之后照常写 → 主文件被重建，历史只剩
//      最后一条（`poc_delete_race.mjs`）；并发改名同理会把一份会话覆盖没（`poc_rename_race.mjs`）。
//   ② **锁文件绝不 rename/unlink**：锁的互斥就是「文件存在」这件事本身。把别人正持有的锁
//      搬进临时目录/删掉，会让并发写方立刻新建同名锁 → 两个写方同时进入临界区，互斥当场失效
//      （这正是 ① 的 PoC 里 `removed` 含正被持有的 `.jsonl.lock` 的原因）。现在锁文件留在原地，
//      只有主文件锁由锁原语在释放时 unlink（它本来就是我们自己创建的）。
//
// 两个操作都做**要么全成、要么不留半套**：
//   · 删除：持锁 → 锁内二次确认 → 先把全部现存**非锁**文件 `rename` 进同目录隐藏临时目录
//     （同一文件系统内 rename 是原子的）→ 全部搬完才 `rm -rf`；中途失败 → 逆序搬回并报错。
//   · 改名：持锁 → 锁内二次确认 → 用 `open(...,'wx')` **原子占名**目标主文件（抢不到 → 冲突，
//     调用方换随机后缀）→ 逐个 rename 非锁侧车；失败逆序搬回，占位文件一并清掉。
//
// 为什么用 rename 而不是先备份内容：会话文件可能几十 MB，复制既慢又可能写失败；
// rename 不搬数据、同设备内原子，而且天然保留权限/时间戳。
import fs from 'node:fs';
import path from 'node:path';
import { withFileLockSync, createExclusiveFileSync } from './atomic-write.js';
import { eventFileFor } from './session-events.js';

/** 会话文件族：主文件 + 会话写锁 + 事件侧车 + 事件锁 + 任务检查点 + 检查点锁。
 * @param {string} sessionFile @returns {{main:string,event:string,taskState:string,files:string[]}} */
export function sessionFileFamily(sessionFile) {
  const main = String(sessionFile);
  const event = eventFileFor(main);
  // 会话在 <home>/sessions/ 下，任务检查点在 <home>/taskstates/ 下（见 task-state.js#taskStateFile）。
  const home = path.dirname(path.dirname(main));
  const taskState = path.join(home, 'taskstates', `${path.basename(main)}.json`);
  return {
    main,
    event,
    taskState,
    files: [main, `${main}.lock`, event, `${event}.lock`, taskState, `${taskState}.lock`],
  };
}

/** 供调用方判断「目标 basename 是否已被占用」（主文件或任一侧车存在都算）。
 * @param {string} sessionFile @param {any} [io] @returns {boolean} */
export function sessionFamilyExists(sessionFile, io = fs) {
  return sessionFileFamily(sessionFile).files.some((f) => {
    try {
      return io.existsSync(f);
    } catch {
      return false;
    }
  });
}

/** 会话主文件锁路径（与 `session.js#sessionLockFile` 同口径：`<file>.lock`）。 @param {string} sessionFile */
function sessionLockFile(sessionFile) {
  return `${String(sessionFile)}.lock`;
}

/** @param {string} p */
function isLockPath(p) {
  return String(p).endsWith('.lock');
}

/** @param {any} err */
function errorText(err) {
  return String(/** @type {any} */ (err)?.message ?? err);
}

/** 族里是否存在（existsSync 失败按「存在」处理：不好判断时交给 rename 报错，绝不静默跳过）。 @param {any} io @param {string} p */
function familyPresent(io, p) {
  try {
    return io.existsSync(p);
  } catch {
    return true;
  }
}

/**
 * 逆序搬回。返回回滚失败的原因（空串 = 全部还原成功）。
 * @param {any} io @param {{from:string,to:string}[]} moved
 */
function rollbackMoved(io, moved) {
  const failed = [];
  for (let i = moved.length - 1; i >= 0; i -= 1) {
    const m = moved[i];
    try {
      io.renameSync(m.to, m.from);
    } catch (err) {
      // 回滚失败必须可见：它会留下半套文件，调用方/用户需要知道去手工处理哪几个路径。
      console.warn(`[MingDao] ⚠ 会话文件回滚失败：无法还原 ${m.from}（${errorText(err)}）`);
      failed.push(`${m.from}（${errorText(err)}）`);
    }
  }
  return failed.length ? `以下文件未能还原：${failed.join('、')}` : '';
}

/**
 * 删除一个会话的文件族（持主文件锁的临界区）。只由 `deleteSessionFamily` 在锁内调用。
 * @param {{main:string,files:string[]}} fam @param {any} io
 * @returns {{ok: boolean, error: string|null, removed: string[]}}
 */
function deleteSessionFamilyLocked(fam, io) {
  // 锁内二次确认：快路径判断之后、拿到锁之前，别的进程可能已经删完/改名/重建。
  // 这里重新扫一遍，且只搬**非锁**文件——锁文件（尤其我们正持有的主文件锁）绝不 rename/unlink。
  /** @type {string[]} */
  const existing = [];
  for (const f of fam.files) {
    if (isLockPath(f)) continue;
    if (familyPresent(io, f)) existing.push(f);
  }
  if (!existing.length) return { ok: true, error: null, removed: [] };
  const dir = path.dirname(fam.main);
  /** @type {string} */
  let trash;
  try {
    trash = io.mkdtempSync(path.join(dir, '.session-del-'));
  } catch (err) {
    return { ok: false, error: `删除会话失败（无法创建临时目录）：${errorText(err)}`, removed: [] };
  }
  /** @type {{from:string,to:string}[]} */
  const moved = [];
  try {
    for (let i = 0; i < existing.length; i += 1) {
      const from = existing[i];
      const to = path.join(trash, `${i}-${path.basename(from)}`);
      io.renameSync(from, to);
      moved.push({ from, to });
    }
  } catch (err) {
    const rollbackError = rollbackMoved(io, moved);
    try {
      io.rmSync(trash, { recursive: true, force: true });
    } catch (err) {
      // 临时目录清不掉不影响「已回滚」的结论，但会占磁盘，必须留下可见告警。
      console.warn(`[MingDao] ⚠ 会话删除的临时目录清不掉：${trash}（${errorText(err)}）`);
    }
    return {
      ok: false,
      error: `删除会话失败：${errorText(err)}${rollbackError ? `；${rollbackError}` : '（已回滚，原文件保持未删）'}`,
      removed: [],
    };
  }
  try {
    io.rmSync(trash, { recursive: true, force: true });
  } catch (err) {
    // 全部文件已搬进临时目录后才失败：回滚，保证「要么删掉、要么保持原状」。
    const rollbackError = rollbackMoved(io, moved);
    try {
      io.rmSync(trash, { recursive: true, force: true });
    } catch (err) {
      // 见上：全部文件都已在临时目录里，清不掉只会占磁盘。
      console.warn(`[MingDao] ⚠ 会话删除的临时目录清不掉：${trash}（${errorText(err)}）`);
    }
    return {
      ok: false,
      error: `删除会话失败：${errorText(err)}${rollbackError ? `；${rollbackError}` : '（已回滚，原文件保持未删）'}`,
      removed: [],
    };
  }
  return { ok: true, error: null, removed: existing };
}

/**
 * 原子删除一个会话的文件族。
 *
 * 成功 = 主文件/事件侧车/任务检查点都不再以原来的名字存在；锁文件按上面的纪律**留在原地**
 * （主文件锁由锁原语在释放时删除，别的锁一字节不碰）；失败 = 原状保留（或如实报告没能还原的）。
 *
 * 全程持 `<main>.lock`：与 `appendMessages` / `rewriteSession` 是同一把锁，因此删除期间
 * 不会有并发 append 把主文件写回来。
 *
 * @param {string} sessionFile 会话主文件绝对路径
 * @param {{io?: any}} [opts] io 仅给单测注入（默认 node:fs）
 * @returns {{ok: boolean, error: string|null, removed: string[]}}
 */
export function deleteSessionFamily(sessionFile, { io = fs } = {}) {
  // S-01（v0.12.6）：纵深防御——即便调用方绕过了路由层的 `resolveSessionFile`，这里也**拒绝**
  // 任何不是 `<...>/<name>.jsonl` 普通文件的输入。旧实现的 `path.join(home,'sessions','..')`
  // 就是 MINGDAO_HOME 本身（`'.'` 是 sessions 目录），会被当成"文件族"递归 rmSync 整棵删掉。
  const raw = String(sessionFile ?? '');
  const base = path.basename(raw);
  if (!raw || base === '.' || base === '..' || !base.endsWith('.jsonl')) {
    return { ok: false, error: '拒绝删除：sessionFile 必须是以 .jsonl 结尾的会话文件（不得是目录、. 或 ..）', removed: [] };
  }
  // `.undo` 是撤销备份目录（恢复用），不属于会话文件族——任何层级出现都拒绝。
  if (raw.split(/[\\/]/).includes('.undo')) {
    return { ok: false, error: '拒绝删除：不得删除 .undo 撤销备份', removed: [] };
  }
  // 主文件存在时必须是**普通文件**：目录（哪怕名字以 .jsonl 结尾）或符号链接一律拒绝。
  // 不存在（lstat 抛错）保持既有「无可删」语义，由下面的快路径/锁内二次确认返回。
  /** @type {any} */
  let st = null;
  try {
    st = io.lstatSync(raw);
  } catch {
    st = null;
  }
  if (st && (st.isSymbolicLink() || !st.isFile())) {
    return { ok: false, error: '拒绝删除：会话主文件不是普通文件（目录/符号链接一律拒绝）', removed: [] };
  }
  const fam = sessionFileFamily(raw);
  // 快路径：整族都不存在 → 没有可删的（也不创建锁文件）。
  if (!sessionFamilyExists(fam.main, io)) return { ok: true, error: null, removed: [] };
  try {
    return withFileLockSync(sessionLockFile(fam.main), () => deleteSessionFamilyLocked(fam, io));
  } catch (err) {
    return { ok: false, error: `删除会话失败（无法获取会话写锁）：${errorText(err)}`, removed: [] };
  }
}

/**
 * 释放目标主文件上的「占名」占位文件（只删我们自己刚用 O_EXCL 创建的那一个）。
 * 返回是否真的删掉了：ENOENT 说明它已被正式 rename 覆盖或被回滚挪走，属于正常路径。
 * @param {any} io @param {string} targetMain
 * @returns {boolean}
 */
function releaseClaim(io, targetMain) {
  try {
    io.unlinkSync(targetMain);
    return true;
  } catch {
    // 已被后续 rename 覆盖 / 已被回滚挪走：占位不再存在 = 这个名字已不归我们独占。
    return false;
  }
}

/**
 * 改名事务（持源会话主文件锁的临界区）。只由 `moveSessionFamily` 在锁内调用。
 *
 * 目标占名用 `open(...,'wx')`：这是本修复的**权威判据**（先前是「先 existsSync 查、再 rename」，
 * 查与 rename 之间的竞争窗口会让两个并发改名方都通过检查，而 rename 覆盖语义使后到者
 * 静默覆盖先到者——实测 800 轮 778 轮双方都报 ok:true、一整份会话消失）。
 *
 * @param {{main:string,event:string,taskState:string,files:string[]}} from
 * @param {{main:string,event:string,taskState:string,files:string[]}} to
 * @param {any} io
 * @returns {{ok: boolean, error: string|null, moved: {from:string,to:string}[], conflict?: boolean}}
 */
function moveSessionFamilyLocked(from, to, io) {
  // 锁内二次确认：持锁前可能已被删除/改名。
  if (!familyPresent(io, from.main)) return { ok: false, error: '会话主文件不存在', moved: [] };
  // 非锁文件的「源→目标」一一对应（主文件单独处理：它就是占名的那一个）。
  const sidecarPairs = [
    { from: from.event, to: to.event },
    { from: from.taskState, to: to.taskState },
  ];
  // 目标族的**锁**文件不占名也不搬运（见文件头 ②）；只把它们当"名字已被人用着"的冲突信号，
  // 让调用方换随机后缀（残留锁属于瞬时文件，正常情况下该 basename 很快会被回收）。
  const targetLocks = to.files.filter((f) => isLockPath(f));
  // ① 原子占名：先抢目标主文件。抢不到 = 并发方已占了同一个 basename → 冲突。
  const claim = createExclusiveFileSync(to.main, { mode: 0o600 });
  if (!claim.ok) {
    return { ok: false, conflict: true, error: `目标位置已存在同名文件：${to.main}`, moved: [] };
  }
  /** 正式源主文件是否已经搬到目标（决定回滚时能不能安全删掉目标主文件）。 */
  let mainMoved = false;
  /**
   * 失败/回滚时的公共收尾：先逆序搬回已移动的，再清理占位主文件。
   * **只有占位文件还是我们创建的那个空文件时才能删**：若正式源主文件已搬过去且回滚失败，
   * 目标主文件可能承载着唯一一份会话内容，删掉就是数据丢失。
   * @param {any} err @param {{from:string,to:string}[]} moved
   */
  const rollback = (err, moved) => {
    const rollbackError = rollbackMoved(io, moved);
    if (!mainMoved) releaseClaim(io, to.main);
    return {
      ok: false,
      error: `会话改名失败：${errorText(err)}${rollbackError ? `；${rollbackError}` : '（已回滚，原会话保持原状）'}`,
      moved: [],
    };
  };
  try {
    // ② 目标族的其它非锁文件（事件侧车/任务检查点）已存在 → 冲突（不覆盖别人的侧车）。
    for (const pair of sidecarPairs) {
      if (familyPresent(io, pair.to)) {
        releaseClaim(io, to.main);
        return { ok: false, conflict: true, error: `目标位置已存在同名文件：${pair.to}`, moved: [] };
      }
    }
    // ③ 目标锁：只在"目标族根本没有主文件/侧车"的前提下才会走到这里，因此这些锁只可能是
    //    崩溃残留。**不删它们**（锁文件不删的纪律），但如果锁有活持有者，说明确实有并发方在
    //    用这个 basename（它一定已经创建了主文件或事件侧车）——按冲突处理，绝不抢。
    for (const p of targetLocks) {
      if (!familyPresent(io, p)) continue;
      releaseClaim(io, to.main);
      return { ok: false, conflict: true, error: `目标位置存在锁文件：${p}`, moved: [] };
    }
    // ④ 正式搬迁：主文件 rename 覆盖我们自己的占位文件（O_EXCL 已保证这个 basename 归我们）。
    /** @type {{from:string,to:string}[]} */
    const moved = [];
    try {
      io.renameSync(from.main, to.main);
      mainMoved = true;
      moved.push({ from: from.main, to: to.main });
      for (const pair of sidecarPairs) {
        if (!familyPresent(io, pair.from)) continue;
        io.renameSync(pair.from, pair.to);
        moved.push({ from: pair.from, to: pair.to });
      }
    } catch (err) {
      return rollback(err, moved);
    }
    return { ok: true, error: null, moved };
  } catch (err) {
    // 非 rename 的意外错误（mkdir/占名后的清理等）：同一套回滚。
    return rollback(err, []);
  }
}

/**
 * 原子搬迁一个会话的文件族（改名 / 移动工作空间时使用）。
 *
 * 目标族的任一非锁文件已存在 → 返回 `{ok:false, conflict:true}`（调用方另选名字，绝不覆盖）；
 * 目标主文件用 O_EXCL 原子占名，并发改名抢同一个 basename 时**只有一方成功**；
 * 中途失败 → 逆序搬回 + 清掉占位，原会话保持原状。
 *
 * 锁文件（`*.lock`）：源族的锁留在原地（不搬到新名字）；若把别人（或自己）正持有的锁改名到
 * 新会话名下，锁的释放路径仍去 unlink 旧路径，新名下就会留下一个"持有者还活着的"孤儿锁，
 * 改名后的会话下一次写入会白等超时——更重要的是 unlink/rename 正在被持有的锁会让互斥失效。
 *
 * @param {string} oldSessionFile @param {string} newSessionFile
 * @param {{io?: any}} [opts]
 * @returns {{ok: boolean, error: string|null, moved: {from:string,to:string}[], conflict?: boolean}}
 */
export function moveSessionFamily(oldSessionFile, newSessionFile, { io = fs } = {}) {
  const from = sessionFileFamily(oldSessionFile);
  const to = sessionFileFamily(newSessionFile);
  if (path.resolve(from.main) === path.resolve(to.main)) {
    return { ok: false, error: '目标名与原会话相同', moved: [] };
  }
  if (!familyPresent(io, from.main)) return { ok: false, error: '会话主文件不存在', moved: [] };
  try {
    return withFileLockSync(sessionLockFile(from.main), () => moveSessionFamilyLocked(from, to, io));
  } catch (err) {
    return { ok: false, error: `会话改名失败（无法获取会话写锁）：${errorText(err)}`, moved: [] };
  }
}
