// 会话域（Phase C C1）：/api/sessions /api/session /api/events /api/draft
// 会话列表/搜索、载入（聚焦工作空间）、重命名/删除、按会话隔离的草稿槽；
// v0.7.0 §1.1 切片 B1：`GET /api/events?file=&after=` 按 seq 游标只读事件日志（SSE 续订 / 跳号整窗重取）。
import fs from 'node:fs';
import path from 'node:path';
// readAfter 仍保留导入：batch87 ② 的变异锚点会把路由回退成 readAfter(...)（同步全量），
// 该变异必须仍可运行并被 session-read-path ⑰ 的读取计数抓到（v0.13.2 M-14）。
import { eventFileFor, readAfter, readAfterAsync, readLastEventSeq } from '../../../session-events.js';
import {
  listSessionsAsync,
  loadSession,
  loadSessionAsync,
  rewriteSession,
  searchSessionsAsync,
  relativeTime,
  sessionPreviewAsync,
} from '../../../session.js';
import { sanitizeTitle, renameSessionFile, titleModel } from '../../../titles.js';
import { deleteSessionFamily } from '../../../session-files.js';
import { loadTaskState } from '../../../task-state.js';
import {
  workspaceForDir,
  touchWorkspace,
  getSessionWorkspace,
  moveSessionWorkspace,
  removeSessionWorkspace,
} from '../../../workspace.js';

/**
 * v0.6.22（§3.84）：会话列表的**只增**元数据。
 *
 * 只读文件、绝不改写；坏行/不可读文件按 0 条处理，不得让整个列表接口 500——
 * 真机上确实存在历史遗留的半截 JSONL（进程被 kill 时最后一行可能不完整）。
 * 标题沿用既有事实来源：会话文件名（自动标题 / 手工重命名都会落到文件名）。
 *
 * v0.7.1 性能（报告一 H-7 / 报告二 M-07）：消息计数从「每个会话读全文件数行」改为
 * `sessionMessageCount` 的 **mtime+size 双键进程内缓存**（照 cachestats.js 的范式），
 * 缓存命中时不读文件——`/api/state` 每 15s 轮询一次会话列表，读放大从此降为 O(变更文件)。
 * @param {string} file 会话文件绝对路径
 * @param {string} name 会话文件名
 * @param {{mtimeMs?: number, size?: number}|null} [stat] listSessions 已拿到的 stat 信息
 * @returns {{messageCount:number,title:string}}
 */
function sessionMeta(file, name, stat = null) {
  return { messageCount: sessionMessageCount(file, stat), title: name.replace(/\.jsonl$/, '') };
}

/**
 * v0.14.0（M-05）：`sessionMeta` 的异步版（Web 会话列表用；计数走 `sessionMessageCountAsync`）。
 * @param {string} file @param {string} name
 * @param {{mtimeMs?: number, size?: number}|null} [stat]
 * @returns {Promise<{messageCount:number,title:string}>}
 */
async function sessionMetaAsync(file, name, stat = null) {
  return { messageCount: await sessionMessageCountAsync(file, stat), title: name.replace(/\.jsonl$/, '') };
}

/**
 * 进程内消息计数缓存：key=file → {mtimeMs, size, messageCount, chatCount}（照 cachestats.js 的 mtime+size 范式）。
 * v0.14.0（M-05）：条目新增 `chatCount`（user/assistant 条数）——`/api/session?limit` 的
 * `totalMessages` 直接取它，热路径才能只读尾部；与 `messageCount` 在同一次文件解析里算出。
 *
 * v0.13.0（报告1 MDH-L-007）：模块级 Map 必须有界。长期运行且会话被外部删除/批量变化时，
 * 旧键只增不减（常规 UI 删除虽有 delete，但外部删文件/重建不会走这些路径）。现在：
 *   ① LRU 上限 500 条（命中/写入都把键移到队尾，超限按插入顺序淘汰最旧）；
 *   ② stat/读取失败（文件已被外部删除/不可读）时立即删掉该键，绝不把旧计数留在表里；
 *   ③ `/api/sessions` 列表按当前目录真实文件集合 reconcile（外部删除不残留）。
 */
export const MESSAGE_COUNT_CACHE_LIMIT = 500;
const messageCountCache = new Map();

/**
 * 把键移到队尾并写入（最近使用）；超上限时淘汰队首最旧键。
 * @param {string} key @param {{mtimeMs:number, size:number, messageCount:number, chatCount:number}} entry
 */
function rememberMessageCount(key, entry) {
  messageCountCache.delete(key); // 先删再 set：Map 的插入顺序即 LRU 顺序
  messageCountCache.set(key, entry);
  while (messageCountCache.size > MESSAGE_COUNT_CACHE_LIMIT) {
    const oldest = messageCountCache.keys().next().value;
    if (oldest === undefined) break;
    messageCountCache.delete(oldest);
  }
}

/** 测试/诊断：当前缓存键（按 LRU 顺序，最旧在前）。 @returns {string[]} */
export function messageCountCacheKeys() {
  return [...messageCountCache.keys()];
}

/** 测试/诊断：清空消息计数缓存。 */
export function clearMessageCountCache() {
  messageCountCache.clear();
}

/**
 * 按当前 `<home>/sessions` 的真实文件集合清理缓存（v0.13.0 MDH-L-007）。
 * 只处理这个 home 的键——同进程多个 home 互不误删。readdir 失败时不动缓存
 * （宁可下次重读，也不因一次瞬时权限问题把整个缓存清空）。
 * @param {string} home
 * @returns {number} 被清理的键数
 */
export function reconcileMessageCountCache(home) {
  const dir = path.resolve(home, 'sessions');
  /** @type {string[]} */
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return 0;
  }
  const live = new Set(names.map((n) => path.join(dir, n)));
  let removed = 0;
  for (const key of [...messageCountCache.keys()]) {
    if (path.dirname(key) !== dir) continue;
    if (!live.has(key)) {
      messageCountCache.delete(key);
      removed += 1;
    }
  }
  return removed;
}

/**
 * v0.14.0（M-05）：`reconcileMessageCountCache` 的异步版（`fs.promises.readdir`；Web 列表用）。
 * 语义与同步版一致：只清本 home 的在缓存但磁盘已不存在的键；readdir 失败不动缓存。
 * @param {string} home
 * @returns {Promise<number>} 被清理的键数
 */
export async function reconcileMessageCountCacheAsync(home) {
  const dir = path.resolve(home, 'sessions');
  /** @type {string[]} */
  let names;
  try {
    names = await fs.promises.readdir(dir);
  } catch {
    return 0;
  }
  const live = new Set(names.map((n) => path.join(dir, n)));
  let removed = 0;
  for (const key of [...messageCountCache.keys()]) {
    if (path.dirname(key) !== dir) continue;
    if (!live.has(key)) {
      messageCountCache.delete(key);
      removed += 1;
    }
  }
  return removed;
}

/**
 * 解析 `.jsonl` 文本并统计消息数（同步/异步计数共用同一判据）。
 *   · `messageCount`：四类角色（system/user/assistant/tool）消息总数——会话列表既有口径；
 *   · `chatCount`：user/assistant 条数——`/api/session?limit` 的 `totalMessages` 口径。
 * 坏行/空行跳过（与 `loadSession` / `parseSessionMessages` 同判据）；绝不让一行坏数据打挂计数。
 * @param {string} raw
 * @returns {{messageCount:number, chatCount:number}}
 */
function countSessionMessages(raw) {
  let messageCount = 0;
  let chatCount = 0;
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      const m = JSON.parse(line);
      if (m && typeof m === 'object' && ['system', 'user', 'assistant', 'tool'].includes(m.role)) {
        messageCount += 1;
        if (m.role === 'user' || m.role === 'assistant') chatCount += 1;
      }
    } catch {
      // 单行损坏只跳过该行：旧会话/半截写入都不能把整个列表打挂。
    }
  }
  return { messageCount, chatCount };
}

/**
 * 读会话文件的消息计数。mtime+size 双键缓存：命中时不读文件；未命中才读全文件数行。
 * 追加/重写都会同时改 mtime 与 size，缓存自动失效（与 cachestats.js 的 `listCacheStatsStrict` 同款）。
 * @param {string} file 会话文件绝对路径
 * @param {{mtimeMs?: number, size?: number}|null} [stat] listSessions 已拿到的 stat 信息（缺省内部 statSync）
 * @returns {number}
 */
export function sessionMessageCount(file, stat = null) {
  const key = path.resolve(String(file));
  try {
    const st = stat && Number.isFinite(Number(stat.mtimeMs)) && Number.isFinite(Number(stat.size))
      ? stat
      : fs.statSync(file);
    const mtimeMs = Number(st.mtimeMs);
    const size = Number(st.size);
    const hit = messageCountCache.get(key);
    if (hit && hit.mtimeMs === mtimeMs && hit.size === size) {
      rememberMessageCount(key, hit); // 命中即刷新 LRU 队尾
      return hit.messageCount;
    }
    const raw = fs.readFileSync(file, 'utf8');
    const { messageCount, chatCount } = countSessionMessages(raw);
    rememberMessageCount(key, { mtimeMs, size, messageCount, chatCount });
    return messageCount;
  } catch {
    // 文件在 readdir 之后被删除/无权限：计数按 0，元数据仍可返回。
    // 同时清掉旧键：外部删除后再以相同 mtime+size 重建时，绝不能用旧计数命中。
    messageCountCache.delete(key);
    return 0;
  }
}

/** 异步计数的 in-flight 去重表（只存活于一次读期间；不参与 LRU/持久化）。 @type {Map<string, Promise<number>>} */
const messageCountInflight = new Map();

/**
 * v0.14.0（M-05）：`sessionMessageCount` 的**异步版**（Web 列表请求路径用）。
 *
 * 与同步版共享同一份 mtime+size 缓存与同一 `countSessionMessages` 判据；缓存未命中时
 * **仍要读并解析整份会话文件**（精确计数本质是 O(N)），但改用 `fs.promises.stat/readFile`
 * 不再同步占用事件循环；同一文件的并发冷请求用 in-flight map 合并为一次读。
 *
 * 取舍（M-05 ①）：没有引入持久化 `.idx` 或「由事件日志增量维护计数」——它们会新增写入路径与
 * 分叉风险（事件侧车可关闭/旧会话无事件），而列表热路径已经由 mtime+size 缓存做到 O(变更文件)；
 * 冷路径只承担一次异步整文件读，峰值与旧实现相同但不阻塞 SSE/权限确认。
 * @param {string} file 会话文件绝对路径
 * @param {{mtimeMs?: number, size?: number}|null} [stat] listSessions 已拿到的 stat 信息（缺省内部异步 stat）
 * @returns {Promise<number>}
 */
export async function sessionMessageCountAsync(file, stat = null) {
  const key = path.resolve(String(file));
  try {
    const st = stat && Number.isFinite(Number(stat.mtimeMs)) && Number.isFinite(Number(stat.size))
      ? stat
      : await fs.promises.stat(file);
    const mtimeMs = Number(st.mtimeMs);
    const size = Number(st.size);
    const hit = messageCountCache.get(key);
    if (hit && hit.mtimeMs === mtimeMs && hit.size === size) {
      rememberMessageCount(key, hit); // 命中即刷新 LRU 队尾
      return hit.messageCount;
    }
    // 并发冷请求去重：同一文件同一 mtime+size 只读一次。
    const pendingKey = `${key}\u0000${mtimeMs}\u0000${size}`;
    const inflight = messageCountInflight.get(pendingKey);
    if (inflight) return await inflight;
    const task = (async () => {
      const raw = await fs.promises.readFile(file, 'utf8');
      const counts = countSessionMessages(raw);
      rememberMessageCount(key, { mtimeMs, size, messageCount: counts.messageCount, chatCount: counts.chatCount });
      return counts.messageCount;
    })().finally(() => {
      messageCountInflight.delete(pendingKey);
    });
    messageCountInflight.set(pendingKey, task);
    return await task;
  } catch {
    // 与同步版同语义：文件在 readdir 之后被删除/无权限 → 计数按 0，并清掉旧键。
    messageCountCache.delete(key);
    return 0;
  }
}

// ---------------------------------------------------------------------------
// v0.11.2：编辑用户消息后重发 —— 服务端**原子截断 + 可撤销恢复**
// （设计见 `docs/DESIGN-UI-v2.md` §13.1：从被编辑的那条起重跑，其后对话/工具结果被移除，10s 内可撤销）。
//
// 为什么把这两个能力放在服务端而不是前端拼接：
//   · 会话消息同时存在于 `.jsonl` 与事件侧车 `.events.ndjson`，只有 `rewriteSession()` 会**双写**
//     `messages.replace`（见 src/session.js）；前端直接改文件必然让两侧分叉（`scripts/event-parity.mjs` 当场红）。
//   · 「先备份、再重写」必须与重写处于同一个临界区：否则两个并发的截断/恢复会互相覆盖，
//     或者备份拿到的是别人重写后的内容。
//
// **未做边界（明确不做，不要当成缺陷）**：
//   ① 工具在截断点之后**已经造成的文件改动不会回滚**——本接口只裁剪会话消息，不逆向执行任何工具；
//   ② 本接口不等待/不中断正在跑的回合（`/api/chat` 的写入走 server.js 的进程内锁，与本模块的锁是两把）；
//      UI 只在「非流式生成中」允许编辑重发（§13.1），服务端不替 UI 兜这个时序；
//   ③ 撤销备份是**一次性**的：恢复成功后立即删除，不存在多级撤销栈。
//
// 失败语义：任一校验/备份/重写失败都回 `{ok:false,error}` + 4xx/5xx，且**绝不留半截会话**——
// 备份先落盘、重写是 tmp+rename 原子替换；写失败时会话文件一个字节都没动。
// ---------------------------------------------------------------------------

/** 撤销备份目录（`<home>/sessions/.undo`）：与主文件同目录，同文件系统 rename/copy 都不会跨设备。 */
const SESSION_UNDO_DIR = '.undo';
/** `backupId` 形态：毫秒时间戳串（10 位起，兼容未来时间戳变长）。 */
const BACKUP_ID_RE = /^\d{10,}$/;

/** 底层异常 → 可读文本（绝不把 `undefined` 拼进错误响应）。 */
function errorText(/** @type {any} */ err) {
  return String(/** @type {any} */ (err)?.message ?? err);
}

/**
 * 尽力关闭 fd：返回是否成功，**不抛**——它只出现在失败清理路径上，清理失败不能改写主结论。
 * （刻意返回布尔而不是空 catch：空 catch 会被 smoke 的「静默吞写」扫描判为未审阅。）
 * @param {number} fd @returns {boolean}
 */
function closeQuietly(fd) {
  try {
    fs.closeSync(fd);
    return true;
  } catch {
    return false;
  }
}

/**
 * 尽力删除文件：返回是否删除成功，**不抛**——撤销备份的清理是尽力而为，删不掉只影响磁盘占用。
 * @param {string} file @returns {boolean}
 */
function unlinkQuietly(file) {
  try {
    fs.unlinkSync(file);
    return true;
  } catch {
    return false;
  }
}

/**
 * 进程内**会话写互斥**（本模块版，语义与 `web/server.js#withSessionLock` 的链尾互斥一致）：
 * 同一会话文件的截断/恢复请求排队执行，第二个请求看到的是第一个完成后的状态——
 * 不会出现「双方都按旧消息数切片、后写者覆盖先写者」的交错。
 *
 * 跨进程互斥由 `rewriteSession()` 内部的 `<session>.lock` 文件锁承担（同一把锁与 append/delete/rename 共用）。
 *
 * **重入语义**：同一个**同步**临界区内再次对同一文件加锁会直接执行、不排队——`commitRewrite()`
 * 是唯一的整份重写入口，它自己也要 `withSessionLock(...)` 包住（`test/request-path-locks.js` ⑤b
 * 逐行要求「请求路径上的 rewriteSession 调用同行出现 withSessionLock(」）。若重入也排队，锁内提交
 * 会自己把自己锁死。临界区因此**必须是同步函数**（本模块全部是同步 fs 操作），传入 Promise 直接报错，
 * 避免「异步临界区里执行集已清空 → 误判为重入」的隐性失效。
 */
const sessionWriteLocks = new Map();
const sessionWriteExecuting = new Set();

/**
 * @template T
 * @param {string} file 会话主文件绝对路径
 * @param {() => T} fn 同步临界区
 * @returns {Promise<T>}
 */
function withSessionLock(file, fn) {
  const key = String(file);
  if (sessionWriteExecuting.has(key)) return Promise.resolve(fn()); // 重入：外层同步临界区仍持有
  const prev = sessionWriteLocks.get(key) || Promise.resolve();
  const run = () => {
    sessionWriteExecuting.add(key);
    try {
      const out = fn();
      if (out && typeof (/** @type {any} */ (out).then) === 'function') {
        throw new Error('withSessionLock 临界区必须是同步函数（异步临界区的重入判定不可靠）');
      }
      return out;
    } finally {
      sessionWriteExecuting.delete(key);
    }
  };
  const next = prev.then(run, run);
  // 链尾只在本环仍是链尾时回收（照 server.js 的 v0.6.30 E1 修复：绝不误删后来者刚挂上的链）。
  const tail = next.then(
    () => {},
    () => {}
  );
  tail.then(() => {
    if (sessionWriteLocks.get(key) === tail) sessionWriteLocks.delete(key);
  });
  sessionWriteLocks.set(key, tail);
  return next;
}

/**
 * 整份重写的**唯一**写入口：`rewriteSession` 负责 `.jsonl` 原子替换 + 事件侧车 `messages.replace` 双写。
 * 本函数自己套 `withSessionLock`（与调用方的外层锁构成重入），因此**只有**这一行出现 `rewriteSession(`，
 * 结构守卫（`test/request-path-locks.js` ⑤b）按行检查时看到的就是真正持锁的调用点。
 * @param {string} file @param {any[]} messages @returns {Promise<void>}
 */
function commitRewrite(file, messages) {
  return withSessionLock(file, () => rewriteSession(file, messages, 'rewrite'));
}

/**
 * 会话目录（`<home>/sessions`）解析：`dir` 保持原样（可能含符号链接，如 macOS 的 /var → /private/var），
 * `real` 是 realpath——后续所有「必须落在这个目录内」的判断都用 `real` 做基准。
 * @param {string} home
 * @returns {{ok:true,dir:string,real:string}|{ok:false,error:string}}
 */
function resolveSessionRoot(home) {
  // 用 path.resolve 而非 path.join：smoke 的路径穿越普查要求所有「会话拼接」当场 path.basename，
  // 而目录本身不是会话文件，走 resolve 可以避免被误当成一次未加 basename 的拼接。
  const dir = path.resolve(home, 'sessions');
  try {
    return { ok: true, dir, real: fs.realpathSync(dir) };
  } catch {
    return { ok: false, error: '会话目录不存在' };
  }
}

/**
 * `file` 参数的**唯一**解析口（截断/恢复共用）：
 *   · 只接受**纯文件名**：含 `/`、`\`、`..`、或就是 `.` / `..` 一律 400；
 *   · 必须是 `.jsonl` 会话文件（事件侧车 `.events.ndjson` 不接受）；
 *   · `realpath` 必须**逐字等于** `<realpath(sessions)>/<basename>`——任何符号链接（哪怕指向目录内）
 *     都会因 realpath 与字面路径不等而被拒，从根上关掉「链接逃逸」这条读/写任意文件的路；
 *   · 必须是普通文件（目录/设备/FIFO 一律不是会话）。
 * @param {string} home @param {any} raw
 * @returns {{ok:true,name:string,full:string,root:{ok:true,dir:string,real:string}}|{ok:false,status:number,error:string}}
 */
function resolveSessionFile(home, raw) {
  const name = typeof raw === 'string' ? raw : '';
  if (!name) return { ok: false, status: 400, error: '缺少 file 参数' };
  if (/[\\/]/.test(name) || name === '.' || name === '..' || name.includes('..')) {
    return { ok: false, status: 400, error: 'file 只接受会话文件名（不得含路径分隔符、. 或 ..）' };
  }
  if (!name.endsWith('.jsonl')) return { ok: false, status: 400, error: 'file 必须是 .jsonl 会话文件' };
  const root = resolveSessionRoot(home);
  if (!root.ok) return { ok: false, status: 404, error: root.error };
  const base = path.basename(name);
  const full = path.join(root.dir, base);
  let real;
  try {
    real = fs.realpathSync(full);
  } catch {
    return { ok: false, status: 404, error: '会话不存在' };
  }
  if (real !== path.join(root.real, base)) {
    return { ok: false, status: 400, error: 'file 解析后不在会话目录内（拒绝符号链接逃逸）' };
  }
  try {
    if (!fs.lstatSync(full).isFile()) return { ok: false, status: 400, error: 'file 不是普通会话文件' };
  } catch {
    return { ok: false, status: 404, error: '会话不存在' };
  }
  return { ok: true, name: base, full, root };
}

/**
 * S-01（v0.12.6）：`POST /api/session` 的 delete/rename **必须**先过 `resolveSessionFile`；
 * 删除再走这道**第二围栏**（纵深防御，不信任任何字面路径）：
 *   · realpath 必须逐字落在 `<realpath(home)>/sessions` 的**直接子项**上；
 *   · 不得碰 `sessions/.undo`（撤销备份是恢复用的，不属于会话文件族）；
 *   · 必须是**普通文件**——目录（`..`=MINGDAO_HOME、`.`=sessions 本身）绝不能进递归删除。
 * @param {string} home @param {{full:string,name:string}} target
 * @returns {{ok:true}|{ok:false,status:number,error:string}}
 */
function assertSessionDeleteFence(home, target) {
  let realHome = '';
  let realSessions = '';
  try {
    realHome = fs.realpathSync(home);
    // 用 path.resolve 而非 path.join：smoke 的路径穿越普查要求所有「会话拼接」当场 path.basename
    // （这里拼的是目录本身，不涉及会话名；与上方 resolveSessionRoot 同口径）。
    realSessions = fs.realpathSync(path.resolve(home, 'sessions'));
  } catch {
    return { ok: false, status: 404, error: '会话目录不存在' };
  }
  // sessions 自身必须是 <realpath(home)>/sessions：若 sessions 是指向外部的符号链接，整棵目录都不可信。
  if (realSessions !== path.resolve(realHome, 'sessions')) {
    return { ok: false, status: 400, error: '会话目录越界（拒绝符号链接逃逸）' };
  }
  let real = '';
  try {
    real = fs.realpathSync(target.full);
  } catch {
    return { ok: false, status: 404, error: '会话不存在' };
  }
  const rel = path.relative(realSessions, real);
  if (!rel || rel === '.' || rel === '..' || rel.startsWith('..') || path.isAbsolute(rel)) {
    return { ok: false, status: 400, error: 'file 解析后不在会话目录内（拒绝越界删除）' };
  }
  const parts = rel.split(path.sep);
  if (parts.includes(SESSION_UNDO_DIR)) {
    return { ok: false, status: 400, error: '不得删除 .undo 撤销备份' };
  }
  if (parts.length !== 1) {
    return { ok: false, status: 400, error: 'file 必须是 sessions 根下的会话文件' };
  }
  let st;
  try {
    st = fs.lstatSync(target.full);
  } catch {
    return { ok: false, status: 404, error: '会话不存在' };
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    return { ok: false, status: 400, error: 'file 不是普通会话文件（目录/符号链接一律拒绝删除）' };
  }
  if (parts[0] === '.' || parts[0] === '..' || !parts[0].endsWith('.jsonl')) {
    return { ok: false, status: 400, error: '拒绝删除：目标必须是 sessions 下的 .jsonl 会话文件' };
  }
  return { ok: true };
}

/**
 * 解析/创建撤销备份目录，并做与 `resolveSessionFile` 同口径的**越界与符号链接**校验：
 * `.undo` 必须是 sessions 下的普通目录（realpath 逐字相等），否则备份可能被写到目录外。
 * @param {{dir:string,real:string}} root @param {{create?:boolean}} [opts]
 * @returns {{ok:true,dir:string}|{ok:false,status:number,error:string}}
 */
function resolveUndoDir(root, { create = false } = {}) {
  const dir = path.join(root.dir, SESSION_UNDO_DIR);
  if (create) {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    } catch (err) {
      return { ok: false, status: 500, error: `无法创建撤销目录：${errorText(err)}` };
    }
  }
  let st;
  try {
    st = fs.lstatSync(dir);
  } catch {
    return { ok: false, status: 404, error: '没有可用的撤销备份（备份目录不存在）' };
  }
  if (st.isSymbolicLink() || !st.isDirectory()) {
    return { ok: false, status: 400, error: '撤销目录非法（必须是 sessions/.undo 普通目录）' };
  }
  let real = '';
  try {
    real = fs.realpathSync(dir);
  } catch (err) {
    return { ok: false, status: 500, error: `撤销目录不可读：${errorText(err)}` };
  }
  if (real !== path.join(root.real, SESSION_UNDO_DIR)) {
    return { ok: false, status: 400, error: '撤销目录越界（拒绝符号链接逃逸）' };
  }
  return { ok: true, dir };
}

/**
 * 把会话主文件（与事件侧车，若存在）**先备份**到 `sessions/.undo/`，返回 `backupId`（毫秒时间戳串）。
 *
 * 命名：`<name>.<ts>.jsonl` / `<name>.<ts>.events.ndjson`（与目录里其它会话文件区分开，不会被 listSessions 当成会话）。
 * 独占用 `open(...,'wx')`：同毫秒连发也不会互相覆盖，备份内容永远是「本次重写前」的字节。
 * 备份写入失败 → 返回错误且**不碰会话文件**（调用方据此不做任何重写）。
 * @param {{dir:string,real:string}} root @param {string} name @param {string} full
 * @returns {{ok:true,backupId:string,mainPath:string,eventPath:string|null}|{ok:false,status:number,error:string}}
 */
function createUndoBackup(root, name, full) {
  const undo = resolveUndoDir(root, { create: true });
  if (!undo.ok) return undo;
  const eventFile = eventFileFor(full);
  const hasEvents = fs.existsSync(eventFile);
  let ts = Date.now();
  for (let i = 0; i < 1000; i += 1, ts += 1) {
    const mainPath = path.join(undo.dir, `${name}.${ts}.jsonl`);
    const eventPath = path.join(undo.dir, `${name}.${ts}.events.ndjson`);
    if (fs.existsSync(mainPath) || fs.existsSync(eventPath)) continue;
    let fd = -1;
    try {
      fd = fs.openSync(mainPath, 'wx', 0o600); // 独占创建：同毫秒并发只有一个能占到这个备份名
    } catch (err) {
      if (/** @type {any} */ (err)?.code === 'EEXIST') continue;
      return { ok: false, status: 500, error: `创建撤销备份失败：${errorText(err)}` };
    }
    try {
      fs.writeFileSync(fd, fs.readFileSync(full));
      fs.fsyncSync(fd);
    } catch (err) {
      closeQuietly(fd);
      unlinkQuietly(mainPath);
      return { ok: false, status: 500, error: `写入撤销备份失败：${errorText(err)}` };
    }
    closeQuietly(fd);
    if (hasEvents) {
      try {
        fs.writeFileSync(eventPath, fs.readFileSync(eventFile), { flag: 'wx', mode: 0o600 });
      } catch (err) {
        unlinkQuietly(mainPath);
        return { ok: false, status: 500, error: `备份事件侧车失败：${errorText(err)}` };
      }
    }
    return { ok: true, backupId: String(ts), mainPath, eventPath: hasEvents ? eventPath : null };
  }
  return { ok: false, status: 500, error: '无法分配撤销备份编号（同一毫秒备份过多）' };
}

/**
 * 定位一个**属于该 basename** 的撤销备份：`backupId` 形态先校验，再按 `<name>.<id>.jsonl` 精确取。
 * 跨 basename 因此天然取不到（会走 404），而不是「靠名字里有没有 ../ 来拦」。
 * @param {{dir:string,real:string}} root @param {string} name @param {any} backupId
 * @returns {{ok:true,dir:string,backupId:string,mainPath:string,eventPath:string|null}|{ok:false,status:number,error:string}}
 */
function resolveUndoBackup(root, name, backupId) {
  if (typeof backupId !== 'string' || !BACKUP_ID_RE.test(backupId)) {
    return { ok: false, status: 400, error: 'backupId 非法（必须是毫秒时间戳串）' };
  }
  const undo = resolveUndoDir(root, { create: false });
  if (!undo.ok) return undo;
  const mainPath = path.join(undo.dir, `${name}.${backupId}.jsonl`);
  let st;
  try {
    st = fs.lstatSync(mainPath);
  } catch {
    return { ok: false, status: 404, error: '备份不存在（可能已恢复或已被清理）' };
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    return { ok: false, status: 400, error: '备份文件非法（不是普通文件）' };
  }
  const eventPath = path.join(undo.dir, `${name}.${backupId}.events.ndjson`);
  return { ok: true, dir: undo.dir, backupId, mainPath, eventPath: fs.existsSync(eventPath) ? eventPath : null };
}

/**
 * 读撤销备份里的消息数组。
 * 坏行/非消息行/空文件都视为**备份损坏**：绝不允许用「解析出来的空数组」去覆盖一个正常会话
 * （那会把用户历史清空，正是本功能最不能出的错）。
 * @param {string} file @returns {{ok:true,messages:any[]}|{ok:false,status:number,error:string}}
 */
function readUndoMessages(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    return { ok: false, status: 500, error: `读取撤销备份失败：${errorText(err)}` };
  }
  /** @type {any[]} */
  const messages = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let m;
    try {
      m = JSON.parse(line);
    } catch {
      return { ok: false, status: 400, error: '撤销备份已损坏（存在无法解析的行），拒绝用它覆盖会话' };
    }
    if (!m || typeof m !== 'object' || Array.isArray(m) || !['system', 'user', 'assistant', 'tool'].includes(m.role)) {
      return { ok: false, status: 400, error: '撤销备份已损坏（存在非消息行），拒绝用它覆盖会话' };
    }
    messages.push(m);
  }
  if (!messages.length) return { ok: false, status: 400, error: '撤销备份为空或已损坏，拒绝用它覆盖会话' };
  return { ok: true, messages };
}

/**
 * 删除一个撤销备份的两个文件（一次性语义）。尽力而为：删不掉只说明磁盘上多两个隐藏文件，
 * 恢复本身已经成功，不能反过来报失败。
 * @param {{mainPath:string,eventPath:string|null}} backup
 */
function removeUndoBackup(backup) {
  for (const f of [backup.mainPath, backup.eventPath]) {
    if (!f) continue;
    unlinkQuietly(f);
  }
}

// ---------------------------------------------------------------------------
// v0.14.0（M-05）：`/api/session?limit=N` 的尾读热路径
// ---------------------------------------------------------------------------

/** 会话尾读块大小（从 `.jsonl` EOF 反向按块定位最后 N 条 user/assistant 消息）。 */
const CHAT_TAIL_BLOCK = 64 * 1024;

/**
 * 读文件指定字节区间（异步；仅读请求的区间，不整份读）。
 * @param {string} file @param {number} start @param {number} len
 * @returns {Promise<Buffer>}
 */
async function readSessionByteRangeAsync(file, start, len) {
  let fh = null;
  try {
    fh = await fs.promises.open(file, 'r');
    const buf = Buffer.alloc(len);
    let off = 0;
    while (off < len) {
      const { bytesRead } = await fh.read(buf, off, len - off, start + off);
      if (!bytesRead) break;
      off += bytesRead;
    }
    return off === len ? buf : buf.subarray(0, off);
  } finally {
    if (fh) {
      try {
        await fh.close();
      } catch {}
    }
  }
}

/**
 * 在覆盖文件 `[windowStart, EOF)` 的 `buf` 里收集 user/assistant 消息（滚动只保留最后 `limit` 条）。
 * `windowStart > 0` 时窗口首行可能跨块被截断：跳过它（`incompleteFirst:true` 表示连一个换行都没
 * 看到），由调用方向前扩窗后重扫——绝不让半行 JSON 参与解析。
 * @param {Buffer} buf @param {number} windowStart @param {number} limit
 * @returns {{chatCount:number, last:any[], incompleteFirst:boolean}}
 */
function scanChatTail(buf, windowStart, limit) {
  let from = 0;
  if (windowStart > 0) {
    const firstNl = buf.indexOf(0x0a);
    if (firstNl < 0) return { chatCount: 0, last: [], incompleteFirst: true };
    from = firstNl + 1;
  }
  let chatCount = 0;
  /** @type {any[]} */
  const last = [];
  while (from < buf.length) {
    let nl = buf.indexOf(0x0a, from);
    if (nl < 0) nl = buf.length;
    const line = buf.toString('utf8', from, nl);
    from = nl + 1;
    if (!line.trim()) continue;
    let m;
    try {
      m = JSON.parse(line);
    } catch {
      continue; // 坏行跳过：与 loadSession 的 parseSessionMessages 同口径（不参与计数/返回）
    }
    if (!m || typeof m !== 'object') continue;
    if (m.role !== 'user' && m.role !== 'assistant') continue;
    chatCount += 1;
    last.push({ role: m.role, content: m.content ?? '', ts: typeof m.ts === 'string' && m.ts ? m.ts : null });
    if (last.length > limit) last.shift();
  }
  return { chatCount, last, incompleteFirst: false };
}

/**
 * `/api/session?limit=N` 的**尾读热路径**（v0.14.0 M-05）。
 *
 * 仅在消息计数缓存已有该文件当前 mtime+size 的 `chatCount` 时生效（通常刚被 `/api/sessions`
 * 列表或本会话上一次全量读预热）：
 *   · `totalMessages` = 缓存的 `chatCount`（user/assistant 总数），保证响应字段与旧实现一致；
 *   · 从 `.jsonl` 尾部按 64KB 块倒读并解析，只滚动保留最后 `limit` 条 user/assistant 消息——
 *     **不整份解析、不保留全量消息数组**（长会话打开时峰值内存与读取量都只与尾部有关）；
 *   · 若尾部核对发现条数与缓存不一致（文件在 stat 与读取间变化/缓存异常）或读取失败，
 *     返回 `{ok:false}`，由调用方回退 `loadSessionAsync` 全量路径，绝不返回半份数据。
 *
 * 取舍：`totalMessages` 必须精确，冷缓存时无法只靠尾部得出；此时不做「半份计数」，
 * 直接走原有全量异步读（保留事件源对拍/悬空修补语义）并预热缓存，后续 limit 才走尾读。
 * 热路径只读 `.jsonl` 尾：不读事件侧车、不触发事件源派生/修补（消息文件是兜底真源，
 * 事件派生仅在逐条对拍通过时采用，两者对拍等价——见 `src/session.js#loadSessionAsync`）。
 * @param {string} sessionPath
 * @param {number} limit
 * @returns {Promise<{ok:true, messages:any[], total:number}|{ok:false}>}
 */
async function readTailMessagesAsync(sessionPath, limit) {
  const key = path.resolve(String(sessionPath));
  try {
    const st = await fs.promises.stat(sessionPath);
    const hit = messageCountCache.get(key);
    if (!hit || hit.mtimeMs !== st.mtimeMs || hit.size !== st.size || !Number.isInteger(hit.chatCount)) {
      return { ok: false };
    }
    const total = hit.chatCount;
    let windowStart = Math.max(0, st.size - CHAT_TAIL_BLOCK);
    let buf = await readSessionByteRangeAsync(sessionPath, windowStart, st.size - windowStart);
    let scan = scanChatTail(buf, windowStart, limit);
    for (;;) {
      // 已收集够 limit 条，或窗口已覆盖到文件头 → 可以给出结果。
      if (!scan.incompleteFirst && (scan.chatCount >= limit || windowStart === 0)) {
        if (total < scan.chatCount) return { ok: false }; // 缓存少算了（不可能）：回退全量
        if (windowStart === 0 && scan.chatCount !== total) return { ok: false }; // 缓存与文件不一致：回退全量
        const st2 = await fs.promises.stat(sessionPath);
        if (st2.mtimeMs !== st.mtimeMs || st2.size !== st.size) return { ok: false }; // 读期间被改：回退全量
        return { ok: true, messages: scan.last, total };
      }
      if (windowStart === 0) return { ok: false };
      // 只读新露出的前缀并拼到已读文本前面：总读取量 = 最终窗口大小，不重复读。
      const grow = Math.min(windowStart, Math.max(buf.length, CHAT_TAIL_BLOCK));
      const nextStart = windowStart - grow;
      const prefix = await readSessionByteRangeAsync(sessionPath, nextStart, grow);
      buf = Buffer.concat([prefix, buf]);
      windowStart = nextStart;
      scan = scanChatTail(buf, windowStart, limit);
    }
  } catch {
    return { ok: false };
  }
}

/**
 * 用一次全量 load 的结果预热消息计数缓存（含 `chatCount`），供后续 `/api/session?limit` 走尾读。
 * 计数口径与 `countSessionMessages` 一致（四类角色总数 / user+assistant 数）；失败静默——
 * 缓存优化绝不能反过来让会话读取失败。
 * @param {string} sessionPath @param {any[]} messages
 * @returns {Promise<void>}
 */
async function warmMessageCountCacheAsync(sessionPath, messages) {
  try {
    const st = await fs.promises.stat(sessionPath);
    let messageCount = 0;
    let chatCount = 0;
    for (const m of messages) {
      if (m && typeof m === 'object' && ['system', 'user', 'assistant', 'tool'].includes(m.role)) {
        messageCount += 1;
        if (m.role === 'user' || m.role === 'assistant') chatCount += 1;
      }
    }
    rememberMessageCount(path.resolve(String(sessionPath)), { mtimeMs: st.mtimeMs, size: st.size, messageCount, chatCount });
  } catch {}
}

/**
 * 会话域路由。命中返回 true，未命中返回 false。
 * @param {{req:any,res:any,method:any,p:any,url:any}} ctx
 * @param {any} deps
 * @param {{json:any,readBody:any,MAX_API_BODY:any}} shared
 */
export async function handle({ req, res, method, p, url }, deps, shared) {
  const { json, readBody, MAX_API_BODY } = shared;
  const { home, state, draftTexts } = deps;
  // v0.4.7：草稿槽上限（超出按插入顺序淘汰最旧）——防单个已认证客户端无界增长
  const MAX_DRAFTS = 64;

  if (method === 'GET' && p === '/api/sessions') {
    const q = url.searchParams.get('q');
    // v0.13.0（MDH-L-007）：按当前 sessions 目录真实文件集合清理消息计数缓存——
    // 外部删除/批量改名不留下的旧键（LRU 上限之外的又一道治理）。
    // v0.14.0（M-05）：列表请求路径全程异步——readdir/stat/计数读/头部预览都用 fs.promises。
    await reconcileMessageCountCacheAsync(home);
    // v0.6.22（§3.84）：每项**只增** updatedAt / messageCount / title 三个字段；
    // file / mtime / label 的既有语义与顺序不变（前端 crumb、命令面板、同步等仍按旧字段消费）。
    const decorate = async (/** @type {any} */ s, /** @type {string} */ label) => {
      const meta = await sessionMetaAsync(path.join(home, 'sessions', path.basename(s.name)), s.name, { mtimeMs: s.mtime, size: s.size });
      return {
        file: s.name,
        mtime: s.mtime,
        label,
        updatedAt: new Date(s.mtime).toISOString(),
        messageCount: meta.messageCount,
        title: meta.title,
      };
    };
    let found;
    if (q) {
      // v0.6.30（E3）：请求路径必须走异步版——索引进程锁争用时不能冻结事件循环。
      const results = await searchSessionsAsync(home, q, { limit: 30 });
      found = await Promise.all(results.map(async (/** @type {any} */ s) => decorate(s, `${relativeTime(s.mtime)} · ${s.snippet}`)));
    } else {
      // v0.14.0（M-05）：列表遍历（readdir/stat）与头部预览都异步；预览只读头 8KB、不回退全量。
      const list = await listSessionsAsync(home);
      found = await Promise.all(
        list.slice(0, 30).map(async (/** @type {any} */ s) => decorate(s, `${relativeTime(s.mtime)} · ${await sessionPreviewAsync(s.file)}`))
      );
    }
    json(res, 200, { ok: true, sessions: found });
    return true;
  }

  if (method === 'GET' && p === '/api/session') {
    const file = url.searchParams.get('file');
    if (!file) return json(res, 400, { error: '缺少 file 参数' });
    // v0.13.2（M-14）：长会话可选分页/限制——`limit=N` 只回最后 N 条 user/assistant 消息
    // （响应附 totalMessages/truncated）。**不传 limit = 旧全量行为，响应字段原样不变**。
    // v0.14.0（M-05）：limit 校验提前到任何文件读取之前（非法 limit 不再先触发一次全量 load）。
    const limitRaw = url.searchParams.get('limit');
    let limit = 0;
    if (limitRaw !== null) {
      if (!/^\d+$/.test(limitRaw) || !Number.isSafeInteger(Number(limitRaw)) || Number(limitRaw) < 1) {
        return json(res, 400, { error: 'limit 必须是正整数（可省略 = 返回全部消息）' });
      }
      limit = Number(limitRaw);
    }
    try {
      const sessionPath = path.join(home, 'sessions', path.basename(file));
      // v0.14.0（M-05）：limit 尾读热路径——消息计数缓存命中时只从 `.jsonl` 尾部倒读最后 limit 条
      // user/assistant 消息（不整份解析/不保留全量数组），命中即提前返回；冷缓存或尾部核对
      // 不一致则落入下方全量异步读（保留事件源对拍/悬空修补语义），并预热计数缓存供后续尾读。
      if (limitRaw !== null) {
        const tail = await readTailMessagesAsync(sessionPath, limit);
        if (tail.ok) {
          // 载入会话时聚焦其工作空间（P3-4）：全局默认切到该会话的目录，前端下拉同步显示
          const wsDir = getSessionWorkspace(path.basename(file));
          const ws = workspaceForDir(wsDir);
          if (wsDir && path.resolve(wsDir) !== path.resolve(state.workingDir)) {
            state.workingDir = wsDir; // 审计 P2-5：仅在目录不同时才切换，减少全局状态抖动
            if (ws) await touchWorkspace(ws.name);
          }
          const lastSeq = readLastEventSeq(eventFileFor(path.join(home, 'sessions', path.basename(file)))).lastSeq;
          json(res, 200, {
            ok: true,
            // 热路径只返回尾部滚动窗口里的最后 limit 条（scanChatTail 已按 limit 截好）。
            messages: tail.messages,
            totalMessages: tail.total,
            truncated: tail.total > limit,
            workspace: ws?.name || null,
            taskState: loadTaskState(path.basename(file)),
            lastEventSeq: lastSeq,
          });
          return true;
        }
      }
      // v0.13.2（M-14）：/api/session 读路径走真正异步版（fs.promises 读会话 + 异步事件读/修补）。
      const loaded = await loadSessionAsync(path.join(home, 'sessions', path.basename(file)), deps.cfg);
      // v0.14.0（M-05）：预热计数缓存（含 chatCount）——后续 limit 请求可走尾读，列表计数也可复用。
      // 只在本次就是 limit 冷回退时预热：普通全量读取不改变后续 limit 的既有全量路径语义
      // （web-async-io ㉒ / batch129 ⑪ 仍覆盖「limit 真正截断」这条路径）。
      if (limitRaw !== null) await warmMessageCountCacheAsync(sessionPath, loaded.messages);
      // 载入会话时聚焦其工作空间（P3-4）：全局默认切到该会话的目录，前端下拉同步显示
      const wsDir = getSessionWorkspace(path.basename(file));
      const ws = workspaceForDir(wsDir);
      if (wsDir && path.resolve(wsDir) !== path.resolve(state.workingDir)) {
        state.workingDir = wsDir; // 审计 P2-5：仅在目录不同时才切换，减少全局状态抖动
        if (ws) await touchWorkspace(ws.name);
      }
      // v0.13.2（M-14）：长会话可选分页/限制——`limit=N` 只回最后 N 条 user/assistant 消息
      // （响应附 totalMessages/truncated）。**不传 limit = 旧全量行为，响应字段原样不变**。
      const allMessages = loaded.messages
        .filter((m) => m.role === 'user' || m.role === 'assistant')
        .map((m) => ({ role: m.role, content: m.content ?? '', ts: typeof m.ts === 'string' && m.ts ? m.ts : null }));
      const truncated = limit > 0 && allMessages.length > limit;
      json(res, 200, {
        ok: true,
        // v0.6.22（§3.84）：只增 ts。旧会话消息没有 ts → **null**（前端据此不显示时间），
        // 绝不在这里用文件 mtime 冒充消息时间，也绝不因缺字段报错。
        messages: truncated ? allMessages.slice(-limit) : allMessages,
        ...(limitRaw !== null ? { totalMessages: allMessages.length, truncated } : {}),
        workspace: ws?.name || null,
        // v0.3.0 P0-2：未完成检查点（供前端提示续跑）
        taskState: loadTaskState(path.basename(file)),
        // v0.7.0 §1.1 切片 B1：**事件游标**（event seq）——该会话事件日志的最大 seq；无日志为 0。
        // 注意：这是「每个会话跨轮单调」的事件日志编号，**不是** SSE 帧的 streamSeq（每个 task 从 1 起），
        // 两者互不推导；前端不得拿它去校验帧号（见 server.js#createSseWriter 的双游标说明）。
        // v0.13.2（M-14）：lastEventSeq 仍复用 readLastEventSeq 的 64KB 尾窗（不整份解析；
        // session-read-path ⑰ 用 readFileSync 计数钉住「尾窗而非全量」）。
        lastEventSeq: readLastEventSeq(eventFileFor(path.join(home, 'sessions', path.basename(file)))).lastSeq,
      });
    } catch {
      json(res, 404, { error: '会话不存在' });
    }
    return true;
  }

  // v0.7.0 §1.1 切片 B1：按 **event seq** 游标读取会话事件日志（不是 SSE 帧的 streamSeq！）。
  //
  // 双游标（见 server.js#createSseWriter）：本端点与 `lastEventSeq` 用的是「每个会话跨轮单调」的
  // 事件日志 seq；SSE 帧上的 `streamSeq` 是「每个 task 从 1 起」的流游标——两者互不推导，
  // 客户端用 streamSeq 检测漏帧、用本端点的 after/event seq 整窗重取事件。
  //
  // 契约：
  //   · `after` 缺省 = 0（返回全部）；非数字 / 负数 → 400（**严格**，不把垃圾解析成 0：
  //     否则客户端一次拼错 URL 就会静默收到全量重放，跳号检测反而更难查）；
  //   · `file` 只接受 basename：含 / \ 或就是 . / .. → 400（事件日志与会话同目录，放开即目录穿越）；
  //   · 会话 `.jsonl` 不存在 → 404（问的是「这个会话」，会话本身没有）；
  //   · 会话存在但事件文件不存在（旧会话 / eventLog 关闭）→ **200** + `{lastSeq:0, events:[]}`，
  //     不是 404——事件日志是旁路，缺它不代表会话不可读。
  if (method === 'GET' && p === '/api/events') {
    const file = String(url.searchParams.get('file') || '');
    if (!file) return json(res, 400, { error: '缺少 file 参数' });
    if (/[\\/]/.test(file) || file === '.' || file === '..') {
      return json(res, 400, { error: 'file 只接受会话文件名（不得含路径）' });
    }
    const afterRaw = url.searchParams.get('after');
    let after = 0;
    if (afterRaw !== null) {
      if (!/^\d+$/.test(afterRaw) || !Number.isSafeInteger(Number(afterRaw))) {
        return json(res, 400, { error: 'after 必须是非负整数' });
      }
      after = Number(afterRaw);
    }
    const full = path.join(home, 'sessions', file);
    if (!fs.existsSync(full)) return json(res, 404, { error: '会话不存在' });
    // v0.13.2（M-14）：/api/events 游标读取走异步版（尾窗探测与整份解析都不再同步读）。
    const read = await readAfterAsync(eventFileFor(full), after);
    if (!read.ok) return json(res, 500, { error: `读取事件日志失败：${read.error || '未知原因'}` });
    // `seqKind:'event'`：机器可读地声明 lastSeq/events[].seq 是**事件日志**编号（不是 streamSeq）。
    return json(res, 200, { ok: true, file, seqKind: 'event', lastSeq: read.lastSeq, events: read.events });
  }

  if (method === 'POST' && p === '/api/session') {
    const body = await readBody(req, MAX_API_BODY);
    // S-01（v0.12.6）：delete/rename 与 truncate/restore 共用**同一个**严格解析口。
    // 旧实现先 `path.basename(body.file)` 再拼 `sessions/<file>`：`file:'..'` → `<home>/sessions/..`
    // 恰好是 MINGDAO_HOME 本身，`file:'.'` → 整个 sessions 目录，随后 deleteSessionFamily 的递归
    // rmSync 会把它们整棵删掉。resolveSessionFile 只接受 sessions 下的 `.jsonl` **普通文件**
    // （拒绝 . / .. / 路径分隔符 / 符号链接 / 目录），delete 还额外过 assertSessionDeleteFence。
    const target = resolveSessionFile(home, body.file);
    if (!target.ok) return json(res, target.status, { ok: false, error: target.error });
    const file = target.name;
    const full = target.full;
    if (body.action === 'rename') {
      const title = sanitizeTitle(String(body.title || '会话'));
      // v0.10.1（报告2 M-06）：renameSessionFile 现在连同事件侧车/锁/任务检查点一起原子搬迁；
      // 返回 null 表示「一个都没搬」或「已全部回滚」——原会话保持原状。
      const renamed = renameSessionFile(fs, path, home, { file: full }, title);
      if (!renamed) return json(res, 500, { ok: false, error: '重命名失败（可能存在同名会话，或磁盘/权限拒绝）' });
      messageCountCache.delete(full);
      try {
        await moveSessionWorkspace(file, path.basename(renamed));
      } catch (/** @type {any} */ err) {
        // 文件族已经搬完，映射没搬只是「下回合可能回到默认目录」，不能反过来报改名失败。
        console.warn(`[MingDao] ⚠ 会话改名后工作目录映射迁移失败：${String(err?.message || err)}`);
      }
      if (deps.sessionMemoryCache) deps.sessionMemoryCache.delete(file);
      return json(res, 200, { ok: true, file: path.basename(renamed) });
    }
    if (body.action === 'delete') {
      const fence = assertSessionDeleteFence(home, target);
      if (!fence.ok) return json(res, fence.status, { ok: false, error: fence.error });
      // v0.10.1（报告2 M-06）：删除会话必须连同全部侧车一起原子清理（事件侧车/两把锁/任务检查点），
      // 否则磁盘只增不减且 `scripts/event-parity.mjs` 会看到「有事件、没会话」的幽灵。
      const removed = deleteSessionFamily(full);
      if (!removed.ok) return json(res, 500, { ok: false, error: removed.error || '删除会话失败' });
      messageCountCache.delete(full);
      if (deps.sessionMemoryCache) deps.sessionMemoryCache.delete(file);
      try {
        await removeSessionWorkspace(file);
      } catch (/** @type {any} */ err) {
        // 文件已删干净：映射残留只影响一个不存在会话的条目，绝不因此报删除失败（否则用户重试也无从修复）。
        console.warn(`[MingDao] ⚠ 会话删除后工作目录映射清理失败：${String(err?.message || err)}`);
      }
      return json(res, 200, { ok: true });
    }
    return json(res, 400, { error: '未知操作：rename|delete' });
  }

  // v0.11.2（UI v2 §13.1）：截断到前 N 条消息 —— 「编辑用户消息后从该条起重跑」的服务端原子能力。
  //
  // 契约：`{ file: '<会话文件名>', keep: <保留前 N 条消息数> }`
  //   · `file` 只接受纯文件名且 realpath 必须落在 `<home>/sessions` 内（见 resolveSessionFile）；
  //   · `keep` 必须是 `0 ≤ keep ≤ messages.length` 的整数（messages = 会话文件里的**全部消息**，
  //     含 system/tool；`keep === length` 视为无操作，回 `changed:false` 且**不产生备份**）；
  //   · 先备份（主文件 + 事件侧车，若存在）到 `sessions/.undo/<name>.<ts>.jsonl` /
  //     `<name>.<ts>.events.ndjson`，`backupId = <ts>`，再在 withSessionLock 内整份重写；
  //   · 成功：`{ok:true,changed:true,kept,removed,backupId}`；失败：`{ok:false,error}` + 4xx/5xx，
  //     **要么原样、要么完成**（备份先落盘，重写是 tmp+rename 原子替换）。
  //   · 未做边界：截断点之后**工具已产生的文件改动不回滚**；也不中断正在跑的回合（UI 保证非流式时才允许编辑）。
  if (method === 'POST' && p === '/api/session/truncate') {
    const body = await readBody(req, MAX_API_BODY);
    const target = resolveSessionFile(home, body.file);
    if (!target.ok) return json(res, target.status, { ok: false, error: target.error });
    const keep = body.keep;
    // 读-校验-备份-重写全部在**同一个**会话锁临界区内：两个并发截断严格串行，第二个看到第一个的结果
    // （keep 超出剩余条数会明确 400，而不是按旧消息数切片后互相覆盖）。
    const result = await withSessionLock(target.full, () => {
      let messages;
      try {
        messages = loadSession(target.full, deps.cfg).messages;
      } catch (err) {
        // 会话在「解析文件 → 拿到锁」的窗口里被删/不可读：按失败语义如实返回 ok:false，绝不让
        // 异常冒到服务器兜底（那样响应体只有 {error}，调用方无法按统一契约处理）。
        return { status: 500, body: { ok: false, error: `读取会话失败：${errorText(err)}` } };
      }
      if (!Number.isInteger(keep) || keep < 0 || keep > messages.length) {
        return { status: 400, body: { ok: false, error: `keep 必须是 0..${messages.length} 的整数（收到 ${JSON.stringify(keep)}）` } };
      }
      if (keep === messages.length) {
        return { status: 200, body: { ok: true, changed: false, kept: keep, removed: 0, backupId: null } };
      }
      const backup = createUndoBackup(target.root, target.name, target.full);
      if (!backup.ok) return { status: backup.status, body: { ok: false, error: backup.error } };
      try {
        commitRewrite(target.full, messages.slice(0, keep));
      } catch (err) {
        // 能走到这里说明 atomicWriteFileSync 失败：会话文件仍是原样（备份只是多出来的隐藏文件，删掉即回到原状）。
        removeUndoBackup(backup);
        return { status: 500, body: { ok: false, error: `截断失败（原会话未改动）：${errorText(err)}` } };
      }
      messageCountCache.delete(target.full);
      if (deps.sessionMemoryCache) deps.sessionMemoryCache.delete(target.name);
      return { status: 200, body: { ok: true, changed: true, kept: keep, removed: messages.length - keep, backupId: backup.backupId } };
    });
    json(res, result.status, result.body);
    return true;
  }

  // v0.11.2（UI v2 §13.1）：撤销 —— 用备份把消息数组**整份恢复**（`messages.replace` 事件同步重写）。
  //
  // 契约：`{ file, backupId }`；`backupId` 必须是 `/^\d{10,}$/`，且 `.undo/<name>.<id>.jsonl` 必须存在
  // 并属于该 basename（跨 basename 因此取不到 → 404）。成功后删除该备份（**一次性**，无多级撤销栈）。
  // 回 `{ok:true,restored:n}`；失败 `{ok:false,error}` + 4xx/5xx，此时会话保持截断后的状态、备份保留（可重试）。
  // 未做边界同 truncate：不恢复工具副作用、不关闭正在跑的回合。
  if (method === 'POST' && p === '/api/session/restore') {
    const body = await readBody(req, MAX_API_BODY);
    const target = resolveSessionFile(home, body.file);
    if (!target.ok) return json(res, target.status, { ok: false, error: target.error });
    const backup = resolveUndoBackup(target.root, target.name, body.backupId);
    if (!backup.ok) return json(res, backup.status, { ok: false, error: backup.error });
    const restored = readUndoMessages(backup.mainPath);
    if (!restored.ok) return json(res, restored.status, { ok: false, error: restored.error });
    try {
      await withSessionLock(target.full, () => {
        commitRewrite(target.full, restored.messages);
      });
    } catch (err) {
      return json(res, 500, { ok: false, error: `恢复失败（会话保持截断后的状态，备份已保留）：${errorText(err)}` });
    }
    removeUndoBackup(backup); // 恢复成功后才删：一次性撤销
    messageCountCache.delete(target.full);
    if (deps.sessionMemoryCache) deps.sessionMemoryCache.delete(target.name);
    return json(res, 200, { ok: true, restored: restored.messages.length });
  }

  // v0.3.0 P0-3：会话收尾（前端「新对话/切换会话」时调用）——在会话边界提取项目记忆+日志，
  // 而非逐轮提取，避免项目记忆文件在会话中途变化破坏前缀缓存（省钱核心）。
  if (method === 'POST' && p === '/api/session-finalize') {
    const body = await readBody(req, MAX_API_BODY);
    const file = path.basename(String(body.file || ''));
    if (!file) return json(res, 400, { error: '缺少 file 参数' });
    // v0.4.7（T21）：会话文件不存在应 404；且**不回传底层错误信息**——此前会把
    // 「ENOENT: ... open '/Users/xxx/.mingdao/sessions/42'」这类绝对路径直接吐给调用方。
    if (!fs.existsSync(path.join(home, 'sessions', file))) {
      return json(res, 404, { error: `会话不存在：${file}` });
    }
    try {
      const loaded = await loadSessionAsync(path.join(home, 'sessions', file), deps.cfg);
      if (loaded.messages.length) {
        const wsDir = getSessionWorkspace(file) || state.workingDir;
        const { finalizeSession } = await import('../../../memory.js');
        const lastAsst = [...loaded.messages].reverse().find((/** @type {any} */ m) => m.role === 'assistant');
        await finalizeSession({
          cfg: deps.cfg,
          provider: deps.provider,
          model: titleModel(deps.cfg, state.modelName),
          home,
          workingDir: wsDir,
          messages: loaded.messages,
          turns: loaded.messages.filter((/** @type {any} */ m) => m.role === 'user').length,
          lastText: lastAsst?.content || '',
        });
      }
      // 清掉该会话的项目记忆快照：下次重新打开会用最新记忆重建系统提示
      if (deps.sessionMemoryCache) deps.sessionMemoryCache.delete(file);
      json(res, 200, { ok: true });
    } catch (/** @type {any} */ e) {
      json(res, 500, { error: '会话收尾失败（详见服务端日志）' });
      try {
        console.error('[MingDao] session-finalize 失败：' + String(e?.message || e));
      } catch {}
    }
    return true;
  }

  if (method === 'GET' && p === '/api/draft') {
    // 质检 A5：按会话维度读取（无 file 参数用全局槽，兼容旧客户端）
    const key = String(url.searchParams.get('file') || '');
    const text = draftTexts.get(key) || '';
    draftTexts.delete(key); // 读取即清除
    json(res, 200, { ok: true, text });
    return true;
  }

  if (method === 'POST' && p === '/api/draft') {
    const body = await readBody(req, MAX_API_BODY);
    const key = String(body.file || '');
    // v0.4.7：草稿槽必须有界。key 完全由调用方指定（每次请求可以是新 key），此前 Map 永不淘汰——
    // 实测 150 次请求（每次 200KB）让 RSS +40MB 且不回收。改为 LRU 上限（重新 set 会移到队尾）。
    draftTexts.delete(key);
    draftTexts.set(key, String(body.text ?? '').slice(0, 200000));
    while (draftTexts.size > MAX_DRAFTS) {
      const oldest = draftTexts.keys().next().value;
      if (oldest === undefined) break;
      draftTexts.delete(oldest);
    }
    json(res, 200, { ok: true });
    return true;
  }

  return false;
}
