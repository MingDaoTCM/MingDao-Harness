// 会话持久化：JSONL 格式存放在 <mingdao-home>/sessions/。
// 每轮自动追加；mingdao --continue 载入最近一次会话。

import fs from 'node:fs';
import path from 'node:path';
import { appendEvent, appendEvents, eventFileFor, eventLogEnabled, diffMessages, isEventLogName, readEvents, readEventsAsync, replayToMessages, repairEventLog, repairEventLogAsync, warnEventFailure, EVENT_LOG_FORMAT } from './session-events.js';
// v0.7.0 B2-b：读取真源开关。归一化放在 config.js（配置读取/写回/直接传 cfg 三条路径共用），
// 对拍比较函数抽在 session-events.js 的 `diffMessages`（与 scripts/event-parity.mjs 同一判据）。
import { normalizeEventSource, EVENT_SOURCE_EVENTS } from './config.js';

// —— 冲突备份名（单一事实来源，v0.4.6）——
// 同步冲突时写入的备份：<会话名>.server-<时间戳>[-<随机后缀>].jsonl（远端版本）与 .remote-（远端拉取版本）。
// 教训：producer（sync.js conflictCopyName）带随机后缀，而 consumer 的正则只认 <数字>.jsonl，
// 导致 listSyncConflicts/resolveSyncConflict 永远匹配不到自己的备份——「冲突三选一」100% 失效；
// 且这些备份被 listSessions 当成普通会话推出/拉取，在其他设备上变成无法解析的幽灵会话。
// 现由本模块统一给出「识别 + 排除」，写入 / 冲突面板 / 会话列表与同步三处共用同一判定。
export const CONFLICT_BACKUP_RE = /^(.+)\.(server|remote)-(\d+)(?:-[a-z0-9]+)?\.jsonl$/;
/** @param {any} n */
export function isConflictBackupName(n) {
  return typeof n === 'string' && CONFLICT_BACKUP_RE.test(n);
}

/**
 * 会话列表（带诊断）：**单个条目失败不得清空整个列表**（v0.6.30 E5）。
 *
 * 根因：原实现把 `statSync` 放在一个包住整个 readdir+map 的 try 里——只要有一个条目
 * stat 失败（悬空符号链接、权限、并发删除、网络盘瞬时 EIO），异常冒到外层 catch，
 * 整个列表返回 `[]`：用户看到"会话全没了"，最近会话/搜索/同步推送也一起空。
 *
 * 现在每个条目独立 try/catch：失败的**跳过并计数**（`skipped`），其余照常返回；
 * 同时打一条可见 warning（含文件名与原因），避免"少了几条"完全无感。
 * `listSessions()` 保持既有的数组返回形状（调用方很多），需要诊断时用本函数。
 * v0.7.1 性能：条目新增 `size`（同一 statSync 顺带取回），供会话列表消息计数的 mtime+size 缓存。
 * @param {any} home
 * @returns {{ list: {file:string,name:string,mtime:number,size:number}[], skipped: {file:string,name:string,error:string}[] }}
 */
export function listSessionsDetailed(home) {
  const dir = path.join(home, 'sessions');
  /** @type {{file:string,name:string,mtime:number,size:number}[]} */
  const list = [];
  /** @type {{file:string,name:string,error:string}[]} */
  const skipped = [];
  let entries;
  try {
    entries = fs.readdirSync(dir);
  } catch {
    // 目录不存在/不可读：会话目录整体不可用（首次运行/路径错），空列表是正确语义。
    return { list, skipped };
  }
  for (const f of entries) {
    // 冲突备份不是会话：排除后不再出现在会话列表/最近会话/搜索/云同步推送集合中
    // v0.7.0 §1.1：事件侧车 `<session>.events.ndjson` 不是会话——必须排除，否则它会变成
    // 「没有消息的幽灵会话」，甚至因 mtime 更新而抢走 latestSession()。旧会话行为不变。
    if (!f.endsWith('.jsonl') || isEventLogName(f) || isConflictBackupName(f)) continue;
    const file = path.join(dir, f);
    try {
      // v0.7.1 性能：同一次 statSync 同时取 mtime 与 size（size 给会话列表消息计数的 mtime+size 缓存用，
      // 不再为计数单独 stat）。
      const st = fs.statSync(file);
      list.push({ file, name: f, mtime: st.mtimeMs, size: st.size });
    } catch (err) {
      skipped.push({ file, name: f, error: String(/** @type {any} */ (err)?.code || /** @type {any} */ (err)?.message || err) });
    }
  }
  list.sort((a, b) => b.mtime - a.mtime);
  warnSkippedSessionEntries(list, skipped);
  return { list, skipped };
}

/**
 * 会话列表的「跳过条目」可见告警（同步/异步共用同一文案）。
 * @param {{file:string,name:string,mtime:number,size:number}[]} list
 * @param {{file:string,name:string,error:string}[]} skipped
 */
function warnSkippedSessionEntries(list, skipped) {
  if (!skipped.length) return;
  try {
    const sample = skipped.slice(0, 3).map((s) => `${s.name}（${s.error}）`).join('、');
    console.warn(
      `[MingDao] ⚠ 会话列表：${skipped.length} 个会话文件无法读取，已跳过，不影响其余 ${list.length} 个会话：${sample}` +
        (skipped.length > 3 ? ` 等 ${skipped.length} 个` : '')
    );
  } catch {}
}

/**
 * v0.14.0（M-05）：`listSessionsDetailed` 的**异步版**（`fs.promises.readdir/stat`）。
 *
 * 语义与同步版逐项一致：排除事件侧车/冲突备份；每个条目独立容错（失败只跳过并计数，绝不清空
 * 整个列表）；按 mtime 降序；跳过条目打同一句可见告警。Web 请求路径（`GET /api/sessions`、
 * `searchSessionsAsync`）必须用这一版——同步 readdir/stat 在网络盘/大量会话时同样会冻结事件循环。
 * @param {any} home
 * @returns {Promise<{list: {file:string,name:string,mtime:number,size:number}[], skipped: {file:string,name:string,error:string}[]}>}
 */
export async function listSessionsDetailedAsync(home) {
  const dir = path.join(home, 'sessions');
  /** @type {{file:string,name:string,mtime:number,size:number}[]} */
  const list = [];
  /** @type {{file:string,name:string,error:string}[]} */
  const skipped = [];
  let entries;
  try {
    entries = await fs.promises.readdir(dir);
  } catch {
    // 目录不存在/不可读：与同步版同语义，空列表是正确返回值。
    return { list, skipped };
  }
  for (const f of entries) {
    if (!f.endsWith('.jsonl') || isEventLogName(f) || isConflictBackupName(f)) continue;
    const file = path.join(dir, f);
    try {
      const st = await fs.promises.stat(file);
      list.push({ file, name: f, mtime: st.mtimeMs, size: st.size });
    } catch (err) {
      const e = /** @type {any} */ (err);
      skipped.push({ file, name: f, error: String(e?.code || e?.message || err) });
    }
  }
  list.sort((a, b) => b.mtime - a.mtime);
  warnSkippedSessionEntries(list, skipped);
  return { list, skipped };
}

/** @param {any} home */
export function listSessions(home) {
  return listSessionsDetailed(home).list;
}

/** v0.14.0（M-05）：`listSessions` 的异步版（Web 请求路径用；CLI/REPL 继续用同步版）。
 * @param {any} home @returns {Promise<{file:string,name:string,mtime:number,size:number}[]>} */
export async function listSessionsAsync(home) {
  return (await listSessionsDetailedAsync(home)).list;
}

/** @param {any} home */
export function latestSession(home) {
  return listSessions(home)[0] || null;
}

/** @param {any} home */
export function createSession(home) {
  const dir = path.join(home, 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  // v0.6.7（报告一 L-10）：同秒 + 4 位随机仍有碰撞概率，而此前**不检查存在性**——
  // 撞上就静默覆盖别人的会话。与 schedule 的 id 生成对齐：存在就换（最多 20 次），
  // 仍撞则退化为递增序号（确定性兜底，不引入新的随机源）。
  for (let i = 0; i < 20; i += 1) {
    const rand = Math.random().toString(36).slice(2, 6);
    const file = path.join(dir, `${stamp}-${rand}.jsonl`);
    if (!fs.existsSync(file)) return { file, name: path.basename(file) };
  }
  for (let i = 1; i < 1000; i += 1) {
    const file = path.join(dir, `${stamp}-x${i}.jsonl`);
    if (!fs.existsSync(file)) return { file, name: path.basename(file) };
  }
  const file = path.join(dir, `${stamp}-${Date.now()}.jsonl`);
  return { file, name: path.basename(file) };
}

/**
 * v0.6.23（§3.87）：会话消息 `ts` 的**唯一补齐点**。
 *
 * 为什么放在这一层：CLI / REPL / 调度 worker / Web 落盘最终都走 appendMessages；
 * 此前只有 Web server 在落盘前自己 stamp，导致旧会话与非 Web 会话的消息在界面上没有时间。
 * 规则：只给**缺少 ts** 的消息补一个 ISO 字符串，已有 ts 原样保留（重复写入不刷新时间）；
 * 就地写回同一批消息对象，这样自动压缩的整文件重写（rewriteSession）能带上刚写下的 ts。
 * 读取路径不调用它：旧会话缺 ts 仍返回 null，绝不回填/改写历史文件。
 * @param {any[]} messages
 * @param {Date} [now]
 */
export function stampMessageTs(messages, now = new Date()) {
  const ts = now.toISOString();
  for (const m of messages) {
    if (!m || typeof m !== 'object' || m.ts) continue;
    m.ts = ts;
  }
  return messages;
}

/**
 * v0.7.0 §1.1：会话消息的**双写**（消息文件写完之后的旁路）。
 *
 * 纪律：会话文件已经落盘，这里任何失败都只 warn 并返回；**绝不改变 appendMessages 的结果**，
 * 也绝不把异常抛给调用方。`cfg.eventLog=false` 由 agent 侧把进程开关关掉，这里自然一并停止。
 * @param {any} file
 * @param {any[]} messages
 */
function doubleWriteSessionEvents(file, messages) {
  if (!eventLogEnabled()) return;
  const eventFile = eventFileFor(file);
  if (!eventFile) return;
  try {
    // v0.13.2（M-14）：一次 appendMessages 的 N 条消息合成**一批**事件——只取一次追加锁、
    // 一次 fsync、一次回读校验（旧实现逐条 appendEvent → N 次锁/N 次 fsync/N 次回读）。
    // 首条 session.start（新事件文件）也并进同一批：首次落盘同样只有一次锁。
    /** @type {{type:string, data:any}[]} */
    const batch = [];
    // 事件流的第一条：只在文件尚不存在时写一次（并发下最多重复一条 session.start，无害）。
    if (!fs.existsSync(eventFile)) {
      batch.push({ type: 'session.start', data: { session: path.basename(String(file)), format: EVENT_LOG_FORMAT } });
    }
    for (const m of messages) {
      batch.push({ type: 'message.append', data: { message: m } });
    }
    let r;
    {
      r = appendEvents(eventFile, batch);
      if (!r.ok) {
        warnEventFailure(eventFile, r.error ?? null);
        return; // 写不进去就停：后面的每一条都只会重复同一条告警
      }
    }
  } catch (err) {
    warnEventFailure(eventFile, String(/** @type {any} */ (err)?.message ?? err));
  }
}

/**
 * 会话写路径的跨进程互斥键：`<session file>.lock`。
 * append（追加）与 rewrite（tmp+rename 原子替换）必须用**同一把锁**，否则并发下 append 会
 * 写到被 rename 掉的旧 inode → 消息静默丢失（审计报告1 S-5/H2）。
 * @param {any} file
 */
function sessionLockFile(file) {
  return `${String(file)}.lock`;
}

/** @param {any} file @param {any} messages */
export function appendMessages(file, messages) {
  if (!messages?.length) return;
  stampMessageTs(messages); // 单一来源：所有写入路径在这里补 ts（已有 ts 不覆盖）
  const lines = messages.map((/** @type {any} */ m) => JSON.stringify(m)).join('\n') + '\n';
  withFileLockSync(sessionLockFile(file), () => {
    appendFilePrivateSync(file, lines);
    doubleWriteSessionEvents(file, messages); // 旁路：失败只 warn，不影响上面的会话写入
  });
}

/** 允许的整份重写原因；认不出的一律按 `rewrite`（事件里的 reason 永远是有限集合）。 */
const REWRITE_REASONS = new Set(['compact', 'resume', 'rewrite']);

/**
 * 归一化 `rewriteSession` 的 reason：`compact` / `resume` / `rewrite`，其余（含缺省）→ `rewrite`。
 * @param {any} value
 * @returns {string}
 */
function normalizeRewriteReason(value) {
  const s = String(value ?? '').trim();
  return REWRITE_REASONS.has(s) ? s : 'rewrite';
}

/**
 * v0.7.0 B2-a：整份重写（压缩 / --resume / /clear / CLI 全量重写）的双写。
 *
 * 必须在会话文件**写盘成功之后**调用：`messages.replace` 的语义是「把当前派生窗口整体替换为
 * data.messages」，不是增量。先写事件后写会话，一旦会话写失败就会留下「事件侧车已前进、消息
 * 文件没动」的分叉。事件写入失败只 warn（与 appendMessages 同口径），绝不回滚也不抛出——
 * 会话文件已经落盘，事件的完整性不能反过来决定会话是否成功。
 * @param {any} file
 * @param {any[]} messages
 * @param {any} reason
 */
function doubleWriteReplaceEvents(file, messages, reason) {
  if (!eventLogEnabled()) return;
  const eventFile = eventFileFor(file);
  if (!eventFile) return;
  try {
    // 与 appendMessages 一致：事件流的第一条 session.start 只在文件尚不存在时写一次。
    if (!fs.existsSync(eventFile)) {
      const start = appendEvent(eventFile, { type: 'session.start', data: { session: path.basename(String(file)), format: EVENT_LOG_FORMAT } });
      if (!start.ok) {
        warnEventFailure(eventFile, start.error ?? null);
        return;
      }
    }
    const r = appendEvent(eventFile, {
      type: 'messages.replace',
      data: { messages, reason: normalizeRewriteReason(reason) },
    });
    if (!r.ok) warnEventFailure(eventFile, r.error ?? null);
  } catch (err) {
    warnEventFailure(eventFile, String(/** @type {any} */ (err)?.message ?? err));
  }
}

// 整文件原子重写：自动压缩后把会话文件同步为压缩形态（否则每次加载历史都会重新触发压缩）
/**
 * @param {any} file
 * @param {any} messages
 * @param {string} [reason] `compact` / `resume` / `rewrite`（缺省或非法 = `rewrite`）
 */
export function rewriteSession(file, messages, reason = 'rewrite') {
  const lines = messages.map((/** @type {any} */ m) => JSON.stringify(m)).join('\n');
  withFileLockSync(sessionLockFile(file), () => {
    atomicWriteFileSync(file, lines + (lines ? '\n' : ''), { mode: 0o600 }); // 质检 H4：会话文件原子写
    // v0.7.0 B2-a：重写是「整体替换窗口」，必须以 messages.replace 落事件（append-only，不删旧行）。
    // 只有会话文件写成功之后才写；失败只 warn（见 doubleWriteReplaceEvents）。
    doubleWriteReplaceEvents(file, messages, reason);
  });
}

/** 每个会话文件每进程只尝试修补一次；失败也不重试（避免每次读取都整份读事件日志）。 */
const repairAttempted = new Set();

/**
 * v0.6.40：首次读取会话时闭合「悬空事件」——`approval.asked` 没有 decided、`tool.start`
 * 没有 tool.end、`turn.start` 没有 turn.end（进程被 kill / 崩溃 / 用户等审批时关应用）。
 *
 * 纪律：
 *   · **只追加**闭合事件，不改写/删除既有行；修补失败只 warn，绝不影响会话读取；
 *   · 同一会话文件在进程内只跑一次（`repairAttempted`），后续读取直接跳过；
 *   · `cfg.eventLog === false`（或环境变量关闭）时完全不碰事件文件。
 * @param {any} file 会话文件（不是事件文件；内部换算成 `<session>.events.ndjson`）
 * @param {any} [cfg] 传入时尊重 `cfg.eventLog === false`
 * @param {{ok: boolean, error: string|null, events: any[], skipped: number}|null} [pre] v0.7.1 性能：调用方已 `readEvents` 解析好的
 *   产物（loadSession 一次解析复用）；缺省时内部读。
 * @returns {{ok:boolean,error:string|null,repaired:number,dangling:{asks:any[],tools:any[],turns:any[]},skipped?:boolean|number,deduped?:boolean}} v0.11.1：`skipped` 在「本次跳过修补」（eventLog=false）时是 `true`，
 *   实际跑了修补时是**修补前读到的坏行数**（0 = 日志干净；来自 repairEventLog 的可见留痕）。
 */
export function repairSessionEvents(file, cfg = null, pre = null) {
  /** @type {{asks:any[],tools:any[],turns:any[]}} */
  const empty = { asks: [], tools: [], turns: [] };
  try {
    if (cfg && cfg.eventLog === false) return { ok: true, error: null, repaired: 0, dangling: empty, skipped: true };
    if (!eventLogEnabled(cfg)) return { ok: true, error: null, repaired: 0, dangling: empty, skipped: true };
    const sessionFile = String(file || '');
    if (!sessionFile) return { ok: false, error: '会话文件路径为空', repaired: 0, dangling: empty };
    const key = path.resolve(sessionFile);
    if (repairAttempted.has(key)) return { ok: true, error: null, repaired: 0, dangling: empty, deduped: true };
    // 先登记再修补：即使修补失败也不再重试（同一会话每进程只跑一次是硬约束）。
    repairAttempted.add(key);
    const eventFile = eventFileFor(key);
    const result = repairEventLog(eventFile, { reason: '进程中断：启动/首次读取会话时合成闭合事件' }, pre);
    if (!result.ok) warnEventFailure(eventFile, result.error ?? null);
    return result;
  } catch (err) {
    const error = String(/** @type {any} */ (err)?.message ?? err);
    try {
      warnEventFailure(eventFileFor(String(file || '')), error);
    } catch {}
    return { ok: false, error, repaired: 0, dangling: empty };
  }
}

/**
 * `repairSessionEvents` 的异步版（v0.13.2 M-14）：`loadSessionAsync` 的修补入口。
 * 与同步版共用 `repairAttempted`（同一会话每进程仍只尝试一次）与全部返回口径；
 * 区别只在锁等待与读/写走 `repairEventLogAsync`（`fs.promises` + `await withFileLock`）。
 * @param {any} file
 * @param {any} [cfg]
 * @param {{ok: boolean, error: string|null, events: any[], skipped: number}|null} [pre]
 * @returns {Promise<{ok:boolean,error:string|null,repaired:number,dangling:{asks:any[],tools:any[],turns:any[]},skipped?:boolean|number,deduped?:boolean}>}
 */
export async function repairSessionEventsAsync(file, cfg = null, pre = null) {
  /** @type {{asks:any[],tools:any[],turns:any[]}} */
  const empty = { asks: [], tools: [], turns: [] };
  try {
    if (cfg && cfg.eventLog === false) return { ok: true, error: null, repaired: 0, dangling: empty, skipped: true };
    if (!eventLogEnabled(cfg)) return { ok: true, error: null, repaired: 0, dangling: empty, skipped: true };
    const sessionFile = String(file || '');
    if (!sessionFile) return { ok: false, error: '会话文件路径为空', repaired: 0, dangling: empty };
    const key = path.resolve(sessionFile);
    if (repairAttempted.has(key)) return { ok: true, error: null, repaired: 0, dangling: empty, deduped: true };
    // 先登记再修补：即使修补失败也不再重试（同一会话每进程只跑一次是硬约束）。
    repairAttempted.add(key);
    const eventFile = eventFileFor(key);
    const result = await repairEventLogAsync(eventFile, { reason: '进程中断：启动/首次读取会话时合成闭合事件' }, pre);
    if (!result.ok) warnEventFailure(eventFile, result.error ?? null);
    return result;
  } catch (err) {
    const error = String(/** @type {any} */ (err)?.message ?? err);
    try {
      warnEventFailure(eventFileFor(String(file || '')), error);
    } catch {}
    return { ok: false, error, repaired: 0, dangling: empty };
  }
}

/**
 * v0.7.0 B2-b：从事件侧车派生消息（灰度读取真源）。
 *
 * 返回 `null` 表示**不采用事件源**——无侧车 / 格式戳缺失或早于本版 / 事件日志读失败。
 * 这三种都是灰度期常态（旧会话本来就没有 `messages.replace`），调用方必须**静默**回退到
 * 消息数组，不刷 warn；只有「格式够新、派生出来了、但与消息文件对拍不一致」才是需要可见的异常。
 * @param {any} file 会话文件（.jsonl）
 * @param {any[]|null} [events] v0.7.1 性能：调用方已用 `readEvents` 解析好的事件数组（loadSession 一次解析复用）；
 *   缺省（null）时自己读。
 * @returns {any[]|null}
 */
function messagesFromEvents(file, events = null) {
  const eventFile = eventFileFor(file);
  if (!eventFile) return null;
  try {
    let list = events;
    if (list == null) {
      if (!fs.existsSync(eventFile)) return null;
      const read = readEvents(eventFile);
      if (!read.ok) return null;
      list = read.events;
    }
    // 与 scripts/event-parity.mjs 同一判据：format >= EVENT_LOG_FORMAT 才认为日志可完整回溯
    // （旧日志没有 rewrite 记录，派生出来必然缺窗口，不能拿它当读取真源）。
    const newFormat = list.some((ev) => ev.type === 'session.start' && Number(ev.data?.format) >= EVENT_LOG_FORMAT);
    if (!newFormat) return null;
    return replayToMessages(list);
  } catch {
    // 事件侧车是旁路：任何异常都只意味着「这次不用事件源」，绝不能让会话读不出来。
    return null;
  }
}

/** 坏行告警去重：`文件路径 → <文件尺寸>:<坏行数>`（同一份坏文件每进程只报一次）。 */
const corruptSessionLinesWarned = new Map();

/**
 * 会话文件有坏行时打一条**可见** warn（同一份坏文件不重复刷屏）。
 * @param {string} file @param {number} corrupt @param {number} size @param {string} sample
 */
function warnCorruptSessionLines(file, corrupt, size, sample) {
  try {
    const key = `${size}:${corrupt}`;
    if (corruptSessionLinesWarned.get(file) === key) return;
    corruptSessionLinesWarned.set(file, key);
    console.warn(
      `[MingDao] ⚠ 会话文件有 ${corrupt} 行无法解析（已跳过，历史可能不完整）：${file}` +
        (sample ? `；首条坏行示例：${JSON.stringify(sample)}` : '') +
        '——常见原因是进程崩溃/掉电写了一半；可人工修复该行后重新打开（新写入已自动补换行，不会再粘连）。'
    );
  } catch {}
}

/**
 * 解析会话 `.jsonl` 文本（`loadSession` / `loadSessionAsync` 共用）：只保留四类角色的对象行，
 * 坏行计数并留样（由调用方打可见 warn）。v0.13.2（M-14）：同步/异步读必须同一判据，
 * 因此把解析抽成纯函数，异步版不再另写一份逐行解析。
 * @param {string} raw
 * @returns {{messages:any[], corrupt:number, corruptSample:string}}
 */
function parseSessionMessages(raw) {
  const messages = [];
  let corrupt = 0;
  let corruptSample = '';
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      const m = JSON.parse(line);
      if (m && typeof m === 'object' && ['system', 'user', 'assistant', 'tool'].includes(m.role)) {
        messages.push(m);
      }
    } catch {
      corrupt += 1;
      if (!corruptSample) corruptSample = line.slice(0, 80);
    }
  }
  return { messages, corrupt, corruptSample };
}

/**
 * 读取会话。默认（`eventSource` 缺省或 `events`）尝试事件日志派生，但必须通过**对拍兜底**：
 * 派生结果与消息文件逐条等价才采用；不一致就 warn（带文件与首个差异位置）并回退到消息数组。
 * 事件源缺失 / 格式旧 / 读失败一律静默回退。`cfg.eventSource === 'messages'`（或环境变量
 * `MINGDAO_EVENT_SOURCE=messages`）时只读 `.jsonl` 消息数组，行为与 0.6.x 完全一致。
 *
 * v0.7.0 B2-b：默认已翻到 `events`；证据见 `docs/EVENT-SOURCE-EVIDENCE.md`。
 *
 * v0.11.0（会话与持久化域 P1）：无法解析的行**不再静默丢弃**——崩溃留下的半截行此前被
 * `catch {}` 吞掉，用户只看到「历史少了几条」而没有任何信号。现在统计坏行数并按
 * 「文件 + 尺寸 + 坏行数」去重告警（同一份坏文件不刷屏，文件再变就重新告警）。
 *
 * @param {any} file
 * @param {any} [cfg] 传入时尊重 `cfg.eventSource` 与 `cfg.eventLog === false`（后者只影响修补器）
 * @returns {{file:any, messages:any[]}} 形状与旧版完全一致
 */
export function loadSession(file, cfg = null) {
  const raw = fs.readFileSync(file, 'utf8');
  const { messages, corrupt, corruptSample } = parseSessionMessages(raw);
  if (corrupt > 0) warnCorruptSessionLines(String(file), corrupt, raw.length, corruptSample);
  let result = messages;
  // v0.7.1 性能：事件真源翻转后，一次 loadSession 之前要读事件日志**两次**（派生 + 修补）。
  // 这里只 `readEvents` 一次，把同一份产物同时喂给 `messagesFromEvents` 与 `repairSessionEvents`。
  // 读失败/无侧车时 `parsed` 为 null，二者各自按旧语义兜底（派生静默回退、修补按需自读）。
  const wantEvents = normalizeEventSource(cfg?.eventSource) === EVENT_SOURCE_EVENTS;
  const eventFile = eventFileFor(file);
  const parsed = wantEvents && eventFile && fs.existsSync(eventFile) ? readEvents(eventFile) : null;
  const events = parsed && parsed.ok ? parsed.events : null;
  if (wantEvents) {
    const derived = messagesFromEvents(file, events);
    if (derived) {
      const d = diffMessages(messages, derived);
      if (d.ok) result = derived;
      else {
        // 对拍失败是**真异常**（新格式日志理应可完整重放）：必须可见，并带首个差异位置。
        // 但读取结果仍回退到消息数组——灰度期不能让实验分支改变用户看到的历史。
        const at = d.index >= 0 ? `第 ${d.index + 1} 条` : '未知';
        try {
          console.warn(
            `[MingDao] ⚠ 会话事件源对拍不一致（${file}）：${d.reason}；差异位置：${at}——已回退到消息数组` +
              `（消息数组始终是兜底真源；可设 MINGDAO_EVENT_SOURCE=messages 强制回退）。`
          );
        } catch {}
      }
    }
  }
  // v0.6.40：消息读完后顺带闭合悬空事件。失败只 warn（repairSessionEvents 内部吞掉），
  // 返回值与消息数组一字不动——事件侧车坏了/修不了，会话照样可读。
  // v0.7.0 B2-b：放在事件派生之后，派生读到的是修补前的日志（与 scripts/event-parity.mjs 同口径）。
  repairSessionEvents(file, cfg, parsed && parsed.ok ? parsed : null);
  return { file, messages: result };
}

/**
 * 异步读取会话（v0.13.2 M-14）：与 `loadSession` **逐项等价**（同一 `parseSessionMessages`
 * 判据、同一事件源派生/对拍/静默回退、同一修补去重），但整条读取链路都走 `fs.promises`：
 *   · 会话 `.jsonl` 用 `await fs.promises.readFile`（大历史不再同步占用事件循环）；
 *   · 事件侧车用 `readEventsAsync` / `repairEventLogAsync`（尾窗/锁等待也异步）；
 *   · 事件源缺失/读失败时静默回退消息数组（与同步版同口径，绝不因为异步路径改变用户看到的历史）。
 *
 * Web 请求路径（`/api/chat`、`/api/session`、`/api/session-finalize`）必须用这一版；
 * CLI/REPL/worker 的同步链继续用 `loadSession`。
 * @param {any} file
 * @param {any} [cfg]
 * @returns {Promise<{file:any, messages:any[]}>}
 */
export async function loadSessionAsync(file, cfg = null) {
  const raw = await fs.promises.readFile(file, 'utf8');
  const { messages, corrupt, corruptSample } = parseSessionMessages(raw);
  if (corrupt > 0) warnCorruptSessionLines(String(file), corrupt, raw.length, corruptSample);
  let result = messages;
  const wantEvents = normalizeEventSource(cfg?.eventSource) === EVENT_SOURCE_EVENTS;
  const eventFile = eventFileFor(file);
  let parsed = null;
  if (wantEvents && eventFile) {
    try {
      await fs.promises.access(eventFile);
      parsed = await readEventsAsync(eventFile);
    } catch {
      parsed = null; // 无侧车（旧会话正常形态）/ 不可访问 → 静默回退消息数组
    }
  }
  const events = parsed && parsed.ok ? parsed.events : null;
  if (wantEvents) {
    // 只有本次异步解析成功才派生：绝不在异步路径里回落到 messagesFromEvents 的同步 readEvents。
    const derived = events ? messagesFromEvents(file, events) : null;
    if (derived) {
      const d = diffMessages(messages, derived);
      if (d.ok) result = derived;
      else {
        const at = d.index >= 0 ? `第 ${d.index + 1} 条` : '未知';
        try {
          console.warn(
            `[MingDao] ⚠ 会话事件源对拍不一致（${file}）：${d.reason}；差异位置：${at}——已回退到消息数组` +
              `（消息数组始终是兜底真源；可设 MINGDAO_EVENT_SOURCE=messages 强制回退）。`
          );
        } catch {}
      }
    }
  }
  // 与同步版同序：派生之后再修补（派生读到的是修补前的日志，与 event-parity 同口径）。
  await repairSessionEventsAsync(file, cfg, parsed && parsed.ok ? parsed : null);
  return { file, messages: result };
}

// 会话预览：第一条用户消息（用于会话选择器）
/** 预览头部读取窗口：首条用户消息必在文件开头，8KB 足够覆盖绝大多数会话的开头几条消息。 */
const PREVIEW_HEAD_BYTES = 8 * 1024;

/**
 * 从文本里找第一条 user 消息的预览串；找不到返回 null。
 * 注意：JSON.parse **不捕获**——坏行让它上抛，由 sessionPreview 的外层 catch 折成「(无法读取)」
 * （与旧实现逐字一致：旧实现同样不捕获单行 parse 失败）。
 * @param {string} text
 * @returns {string|null}
 */
function previewFromText(text) {
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const m = JSON.parse(line);
    if (!m || typeof m !== 'object') continue; // 审计 B4：null/非对象行跳过而非中断预览
    if (m.role === 'user') {
      const s = String(m.content).split('\n')[0].trim().slice(0, 60);
      return s || '(空消息)';
    }
  }
  return null;
}

/**
 * 头部没有首条 user 时的**有界摘要**（v0.14.0 M-05）：只从已读到的头部文本里取第一条有内容的
 * 消息，绝不为了预览回退读整份文件。头部只有被截断的半行时返回 null（调用方折成 `(无内容)`）。
 * @param {string} text
 * @returns {string|null}
 */
function previewSummaryFromText(text) {
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let m;
    try {
      m = JSON.parse(line);
    } catch {
      continue;
    }
    if (!m || typeof m !== 'object') continue;
    if (!['system', 'user', 'assistant', 'tool'].includes(m.role)) continue;
    const content = m.content == null ? '' : String(m.content);
    const s = content.split('\n')[0].trim().slice(0, 60);
    if (s) return s;
  }
  return null;
}

/**
 * 只读文件头 PREVIEW_HEAD_BYTES 字节（v0.7.1 性能：会话列表 N×2 全文件读的一半来源）。
 * 头部没覆盖整个文件时，丢弃被截断的最后半行，避免把它当坏行误判。
 * @param {string} file
 * @returns {string}
 */
function readPreviewHead(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, PREVIEW_HEAD_BYTES);
    const buf = Buffer.alloc(len);
    if (len > 0) fs.readSync(fd, buf, 0, len, 0);
    let text = buf.toString('utf8');
    if (len < size && !text.endsWith('\n')) {
      const cut = text.lastIndexOf('\n');
      text = cut >= 0 ? text.slice(0, cut) : '';
    }
    return text;
  } finally {
    try {
      fs.closeSync(fd);
    } catch {}
  }
}

/**
 * v0.14.0（M-05）：`readPreviewHead` 的异步版（`fs.promises` open/fstat/read）。
 * 同样只读头部 PREVIEW_HEAD_BYTES 字节，并丢弃被截断的最后半行。
 * @param {string} file
 * @returns {Promise<string>}
 */
async function readPreviewHeadAsync(file) {
  let fh = null;
  try {
    fh = await fs.promises.open(file, 'r');
    const size = (await fh.stat()).size;
    const len = Math.min(size, PREVIEW_HEAD_BYTES);
    const buf = Buffer.alloc(len);
    if (len > 0) await fh.read(buf, 0, len, 0);
    let text = buf.toString('utf8');
    if (len < size && !text.endsWith('\n')) {
      const cut = text.lastIndexOf('\n');
      text = cut >= 0 ? text.slice(0, cut) : '';
    }
    return text;
  } finally {
    if (fh) {
      try {
        await fh.close();
      } catch {}
    }
  }
}

/** @param {any} file */
export function sessionPreview(file) {
  try {
    // v0.14.0（M-05）：只读头部 PREVIEW_HEAD_BYTES 字节；头部没有首条 user 时按头部摘要/空返回，
    // **不再回退整文件 readFileSync**（长会话/超长首行会让会话列表 N×全量读）。
    const found = previewFromText(readPreviewHead(file));
    if (found) return found;
    return previewSummaryFromText(readPreviewHead(file)) || '(无内容)';
  } catch {
    return '(无法读取)';
  }
}

/**
 * v0.14.0（M-05）：`sessionPreview` 的异步版——Web 会话列表（`GET /api/sessions`）必须用它。
 * 只读头部 PREVIEW_HEAD_BYTES 字节（`fs.promises`），找不到首条 user 就返回头部摘要/空。
 * @param {any} file
 * @returns {Promise<string>}
 */
export async function sessionPreviewAsync(file) {
  try {
    const head = await readPreviewHeadAsync(file);
    return previewFromText(head) || previewSummaryFromText(head) || '(无内容)';
  } catch {
    return '(无法读取)';
  }
}

/** @param {any} mtime */
export function relativeTime(mtime) {
  const diff = Date.now() - mtime;
  if (diff < 60000) return '刚刚';
  if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`;
  return `${Math.floor(diff / 86400000)} 天前`;
}

// 全文检索历史会话（P3-2 索引化）：增量词表倒排 + AND 匹配（中文 bigram），
// 只对命中的少数文件读原文生成片段；未命中/无关键词时回退列表。
// v0.6.30（E3）：新增异步版 searchSessionsAsync —— WebUI 请求路径必须用异步版（索引同步的
// 锁等待不能阻塞事件循环）；CLI/REPL 保留同步版 searchSessions。
import { syncSessionIndex, syncSessionIndexAsync, tokenize, extractSessionText } from './session-index.js';
import { atomicWriteFileSync, appendFilePrivateSync, withFileLockSync } from './atomic-write.js';

/** 用已同步好的索引做匹配 + 片段（同步/异步两版共用）。 @param {any[]} sessions @param {any} idx @param {string} kw */
function matchSessions(/** @type {any[]} */ sessions, /** @type {any} */ idx, /** @type {string} */ kw, /** @type {number} */ limit) {
  const qTerms = [...tokenize(kw).keys()];
  if (!qTerms.length) return [];
  const lower = kw.toLowerCase();
  const out = [];
  for (const s of sessions) {
    if (out.length >= limit) break;
    const e = idx.files[s.name];
    if (!e?.terms) continue;
    let hit = true;
    for (const t of qTerms) {
      if (!e.terms[t]) {
        hit = false;
        break;
      }
    }
    if (!hit) continue;
    // 命中（数量受 limit 约束）：读原文生成干净片段
    let snippet = '';
    try {
      const text = extractSessionText(s.file);
      const at = text.toLowerCase().indexOf(lower);
      if (at !== -1) {
        snippet = `…${text.slice(Math.max(0, at - 30), at + kw.length + 50).replace(/\s+/g, ' ').trim()}…`;
      } else {
        snippet = `…${text.slice(0, 80).replace(/\s+/g, ' ').trim()}…`;
      }
    } catch {}
    out.push({ ...s, snippet });
  }
  return out;
}

/** 同步检索：CLI / REPL 用（纯同步调用链）。WebUI 用 searchSessionsAsync。
 * @param {any} home @param {any} keyword */
export function searchSessions(home, keyword, { limit = 20 } = {}) {
  const kw = String(keyword ?? '').trim();
  if (!kw) return listSessions(home).slice(0, limit);
  const sessions = listSessions(home);
  const idx = syncSessionIndex(home, sessions);
  return matchSessions(sessions, idx, kw, limit);
}

/** 异步检索：WebUI `GET /api/sessions?q=` 用——索引同步走异步文件锁，不冻结事件循环。
 * 结果与同步版逐字一致（同一套匹配/片段逻辑）。
 * @param {any} home @param {any} keyword */
export async function searchSessionsAsync(home, keyword, { limit = 20 } = {}) {
  const kw = String(keyword ?? '').trim();
  // v0.14.0（M-05）：Web 检索的列表遍历也必须走异步版（readdir/stat 不再阻塞事件循环）。
  const sessions = (await listSessionsDetailedAsync(home)).list;
  if (!kw) return sessions.slice(0, limit);
  const idx = await syncSessionIndexAsync(home, sessions);
  return matchSessions(sessions, idx, kw, limit);
}
