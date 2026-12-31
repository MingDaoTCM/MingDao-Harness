// 文件系统工具：read / write / edit / ls / glob / grep。
// 所有工具返回 { ok, output? | error? }，由 agent 序列化后交给模型。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mingdaoHome } from '../config.js';
import { MAX_FILE_READ_BYTES } from '../constants.js'; // v0.16.0 A-2：内核常量迁出 web（web/constants.js 保持浏览器零依赖）
import { patternRejectionReason } from '../regex-safety.js'; // v0.6.7（M-5）/ v0.6.31（C-1）：ReDoS 判定的**唯一来源**

const MAX_SCAN_FILES = 20000;
const MAX_GLOB_RESULTS = 1000;
const MAX_GREP_MATCHES = 250;
const MAX_FILE_BYTES = MAX_FILE_READ_BYTES; // 单源化（v0.2.8 B2）：read/edit 单文件读取上限

/**
 * @param {any} cwd
 * @param {any} p
 */
function resolvePath(cwd, p) {
  if (path.isAbsolute(p)) return path.normalize(p);
  return path.resolve(cwd, p);
}

// —— v0.16.0 T-0：中止检查 ——
// 工具 ctx 的 `signal` 是**实时** getter（makeToolCtx）：每次进入读取/扫描循环前重新读一次，
// SIGINT / 无进展看门狗 abort 后立刻看到并退出（不再把整棵目录树/整个大文件扫完）。
// 返回可辨识结果（ok:false + aborted:true）；正常完成路径的返回值与字段集合逐字不变。
/** @param {any} ctx */
function abortSignal(ctx) {
  const s = ctx?.signal;
  return s && typeof s === 'object' ? s : null;
}
/** @param {string} what */
function aborted(what) {
  return { ok: false, aborted: true, error: `已中止：${what}（本回合已停止）。` };
}

// —— 路径穿越防护（P0 安全，v0.4.1）——
// 文件工具限定在「工作目录 + config.fsAllowDirs 白名单」内；realpath 逐级校验防软链接逃逸。
// auto 模式下模型（或被提示注入诱导）也无法 read ~/.ssh、~/.mingdao/credentials.json 等越界文件。
// 白名单：config.json 的 fsAllowDirs 数组（绝对目录），需要访问工作目录外时显式添加。
function normCmp(/** @type {any} */ p) {
  return process.platform === 'win32' ? String(p).toLowerCase() : String(p);
}
/**
 * @param {any} p
 * @param {any} [io] fs 实现（默认 node:fs；测试可注入桩）
 */
function realPathOrNull(/** @type {any} */ p, /** @type {any} */ io = fs) {
  try {
    return normCmp(io.realpathSync(p));
  } catch {
    return null;
  }
}
// 判断 target 是否在 root 内：对 target 逐级向上找最近的已存在祖先 realpath，再与 root realpath 比较。
// （write 新文件时父目录可能尚不存在，逐级向上即可正确处理；软链接已被 realpath 展开。）
//
// v0.6.5（独立审计 P0-1）：**悬空符号链接**此前是逃生通道——`realpathSync` 对悬空链接抛错，
// 于是逐级上跳到**父目录**（在根内）就判"合法"，而 `fs.writeFileSync` 会**跟随链接**写到根外。
// 实测：`ln -s <根外>/target.txt <工作区>/danglink` 后 `write({path:'danglink'})` 返回 ok 并在根外建出文件，
// 而同一条路径的 `read` 反而被拦（判定不一致 ⇒ 是缺陷不是取舍）。
// 现在遇到"realpath 失败"时先 `lstat` 区分两种情况：
//   · 真的不存在 → 正常上跳（新建文件的合法路径）；
//   · 存在且是符号链接（悬空）→ 读出链接目标、**递归判定目标**（目标不存在也照样判），
//     这样"悬空但指向根内"仍然放行，指向根外/链接成环则拒绝。
//
// v0.6.6（第三方评估 §4.1）：**导出 + 允许注入 fs 实现**。理由是这条围栏是安全边界，
// 而"能不能建出真符号链接"取决于机器（Windows 非管理员/未开开发者模式时建不出；
// 某些沙箱文件系统甚至会把建链请求降级成普通文件）——只在能建软链的机器上被测到，
// 等于这条边界在开发机上从没被验证过。有了 `io` 注入口，可以用桩 fs 在任何平台上
// 覆盖：悬空指向根外（拒）/ 悬空指向根内（放行）/ 成环（有界拒）/ 目标不存在（上跳）。
/**
 * @param {any} root @param {any} target @param {number} [depth] @param {any} [io]
 * @returns {boolean}
 */
export function withinRoot(/** @type {any} */ root, /** @type {any} */ target, /** @type {number} */ depth = 0, /** @type {any} */ io = fs) {
  if (depth > 16) return false; // 链接成环：fail-closed，不再递归
  const rr = realPathOrNull(root, io);
  if (!rr) return false;
  let cur = target;
  for (let i = 0; i < 64; i++) {
    const rp = realPathOrNull(cur, io);
    if (rp) return rp === rr || rp.startsWith(rr + path.sep);
    let lst = null;
    try {
      lst = io.lstatSync(cur);
    } catch {
      lst = null;
    }
    if (lst && lst.isSymbolicLink()) {
      let dest = null;
      try {
        dest = io.readlinkSync(cur);
      } catch {
        return false;
      }
      return withinRoot(root, path.resolve(path.dirname(cur), String(dest)), depth + 1, io);
    }
    const parent = path.dirname(cur);
    if (parent === cur) return false;
    cur = parent;
  }
  return false;
}
// ── v0.11.0（安全审计 #2 / P1）：围栏根内的**凭证目录**必须显式排除 ─────────────────────
//
// 围栏根 = ctx.cwd，而"家目录当工作区"是受支持形态（workspace.js 只校验目录存在，不禁止 ~）：
// CLI 在家里直接 `mingdao` 启动、或 WebUI 把 ~ 登记成工作空间，cwd 就是家目录。此时
// read('.mingdao/credentials.json') / read('.ssh/id_ed25519') 都在"根内"→ 直接返回明文，
// 而 read 属只读工具（ask/readonly 档自动放行、零确认）——被提示注入的模型一条命令即可窃取凭证。
//
// 判据：**无论它们是否落在某个围栏根/白名单里**，凭证目录与私钥文件一律拒绝；显式报错，
// 不静默失败。家目录可以被当工作区，但家目录里的密钥库不是"工作区文件"。
//
// v0.11.0 CI 实跑修正（两处**都不能再犯**）：
//   ① **两侧必须同口径 realpath**：deny 列表旧实现存的是未 realpath 的路径，而目标侧走 realpath，
//      macOS 上 `/var/...` vs `/private/var/...` 直接不匹配 → 这条安全修复在 macOS 上**整条失效**
//      （本地门禁全绿恰好掩盖了它）。
//   ② **只 deny 敏感目标，不 deny 整个 MINGDAO_HOME**：家目录当工作区是受支持形态，整目录 deny 会让
//      普通文件写不了（CI 上 smoke 的 workingDir 恰为临时 MINGDAO_HOME，四条腿全红）。
const SENSITIVE_DIR_SEGMENTS = new Set(['.ssh', '.gnupg', '.aws', '.kube', '.docker', '.mingdao']);
const SENSITIVE_HOME_FILES = new Set(['.netrc', '.git-credentials', '.npmrc', '.pypirc', '.vault-token']);
/** MINGDAO_HOME 内需要拒绝的**具体文件**（凭证库/配置/账本密钥/发布私钥/OSS 凭据）。
 *  刻意不把整个 MINGDAO_HOME 当敏感目录——见上方 ②。 */
const MINGDAO_SENSITIVE_FILES = ['credentials.json', 'config.json', 'ledger-key.json', 'update-signing-key.pem', 'oss.env'];

/** 取路径的"真实目标"：存在时 realpath；不存在时逐级向上找最近的已存在祖先再拼回尾部
 * （这样"指向 ~/.ssh 的新文件"也能在创建前被判定）。符号链接由 realpath 展开。
 * @param {string} p @returns {string} */
function realTargetPath(/** @type {string} */ p) {
  const norm = normCmp(p);
  const hit = realPathOrNull(norm);
  if (hit) return hit;
  let cur = norm;
  let tail = '';
  for (let i = 0; i < 64; i++) {
    const parent = path.dirname(cur);
    if (parent === cur) return norm;
    tail = tail ? path.join(path.basename(cur), tail) : path.basename(cur);
    cur = parent;
    const pr = realPathOrNull(cur);
    if (pr) return normCmp(path.join(pr, tail));
  }
  return norm;
}

/** 是否命中凭证/私钥路径（绝对家目录 + 任意围栏根内的首段目录名两条判据）。
 *
 * **两侧同口径**：目标与 deny 列表都先 realTargetPath（realpath），否则符号链接路径
 * （macOS `/var` → `/private/var`、自建链接）会让整条判据静默失效（v0.11.0 CI 实跑教训）。
 * @param {string} target @param {string[]} roots @returns {boolean} */
function isSensitiveTarget(/** @type {string} */ target, /** @type {string[]} */ roots) {
  const abs = realTargetPath(target);
  /** @type {string[]} */
  const denyDirs = [];
  /** @type {string[]} */
  const denyFiles = [];
  // ① MINGDAO_HOME 里的**具体**敏感文件（不 deny 整个 home：家目录当工作区是受支持形态）。
  try {
    const mhome = realTargetPath(mingdaoHome());
    for (const rel of MINGDAO_SENSITIVE_FILES) denyFiles.push(realTargetPath(path.join(mhome, rel)));
  } catch { /* 取不到 MINGDAO_HOME 时跳过；下面两条判据仍然生效 */ }
  // ② 用户家目录下的凭证目录与凭据/私钥文件。
  let userHome = '';
  try { userHome = realTargetPath(os.homedir()); } catch { userHome = ''; }
  if (userHome) {
    for (const seg of SENSITIVE_DIR_SEGMENTS) denyDirs.push(realTargetPath(path.join(userHome, seg)));
    for (const f of SENSITIVE_HOME_FILES) denyFiles.push(realTargetPath(path.join(userHome, f)));
    denyFiles.push(realTargetPath(path.join(userHome, '.aws', 'credentials')));
    denyFiles.push(realTargetPath(path.join(userHome, '.config', 'gh', 'hosts.yml')));
  }
  for (const d of denyDirs) {
    if (!d) continue;
    if (abs === d || abs.startsWith(d + path.sep)) return true;
  }
  for (const f of denyFiles) {
    if (f && abs === f) return true;
  }
  // ③ 家目录本身可以当工作区：根内**第一段**是敏感目录/文件名同样拒。
  // 这一条不依赖 os.homedir() 等于当前根——自定义 MINGDAO_HOME / 临时家目录都覆盖。
  for (const root of roots) {
    const rr = realPathOrNull(root);
    if (!rr) continue;
    if (!(abs === rr || abs.startsWith(rr + path.sep))) continue;
    const first = path.relative(rr, abs).split(path.sep)[0];
    if (SENSITIVE_DIR_SEGMENTS.has(first) || SENSITIVE_HOME_FILES.has(first)) return true;
  }
  return false;
}

/**
 * 解析路径并做工作目录边界检查。
 * @param {any} ctx
 * @param {any} p
 * @returns {{ ok: true, path: string } | { ok: false, error: string }}
 */
function boundedPath(/** @type {any} */ ctx, /** @type {any} */ p) {
  const cwd = ctx?.cwd || ctx?.workingDir || process.cwd();
  const raw = resolvePath(cwd, p ?? '');
  if (!raw) return { ok: false, error: '缺少 path 参数。' };
  const allowDirs = Array.isArray(ctx?.cfg?.fsAllowDirs) ? ctx.cfg.fsAllowDirs : [];
  const roots = [cwd, ...allowDirs.map((/** @type {any} */ d) => path.resolve(String(d)))];
  if (isSensitiveTarget(raw, roots)) {
    return {
      ok: false,
      error: `拒绝访问敏感路径（凭证/私钥目录不在任何工作区围栏内）：${raw}。工作目录与 fsAllowDirs 不能放行 ~/.ssh、~/.gnupg、~/.aws 或 mingdao 凭证库等目录。`,
    };
  }
  for (const r of roots) {
    if (withinRoot(r, raw)) return { ok: true, path: raw };
  }
  return { ok: false, error: `路径越界（工作目录外）：${raw}。如需访问请将目录加入 config.fsAllowDirs 白名单。` };
}

/**
 * @param {any} buf
 */
function isProbablyBinary(buf) {
  const head = buf.subarray(0, 8192);
  for (let i = 0; i < head.length; i++) {
    if (head[i] === 0) return true;
  }
  return false;
}

// —— undo 备份（会话级，每文件最多 10 份 + 全局上限，质检 M9） ——
const UNDO_MAX_FILES = 64;
const UNDO_MAX_BYTES = 20 * 1024 * 1024;
/**
 * @param {any} ctx
 * @param {any} p
 */
function backup(ctx, p) {
  try {
    const store = ctx?.undoStore?.backups;
    if (!(store instanceof Map)) return;
    const buf = fs.readFileSync(p);
    const list = store.get(p) || [];
    list.push({ time: Date.now(), content: buf });
    if (list.length > 10) list.shift();
    store.set(p, list);
    // 质检 M9：文件数超限删最旧文件；总字节超限按最旧时间戳逐条淘汰（防长会话内存膨胀）
    if (store.size > UNDO_MAX_FILES) {
      const first = store.keys().next().value;
      if (first !== undefined) store.delete(first);
    }
    let bytes = 0;
    for (const v of store.values()) for (const b of v) bytes += b.content.length;
    while (bytes > UNDO_MAX_BYTES && store.size) {
      let oldestKey = null;
      let oldestTime = Infinity;
      for (const [k, v] of store) {
        const t0 = v[0]?.time ?? Infinity;
        if (t0 < oldestTime) { oldestTime = t0; oldestKey = k; }
      }
      if (oldestKey == null) break;
      const v = store.get(oldestKey);
      bytes -= v[0]?.content.length ?? 0;
      v.shift();
      if (!v.length) store.delete(oldestKey);
    }
  } catch {}
}

/**
 * @param {any} args
 * @param {any} ctx
 */
export function undo(args, ctx) {
  const store = ctx?.undoStore?.backups;
  if (!(store instanceof Map) || !store.size) return { ok: false, error: '没有可撤销的修改。' };
  // P2 修复（v0.4.6）：显式传入 path 但越界/无效时必须报错。此前 boundedPath 失败会得到
  // p=null，代码静默落到下方「撤销最近一次」分支——模型指定 /etc/hosts，实际回滚的却是
  // **另一个无关文件**（实测 other.txt 被还原），还回报「已撤销成功」。指定路径与省略路径的
  // 语义必须分开，绝不互相回落。
  if (args.path) {
    const bb = boundedPath(ctx, args.path);
    if (!bb.ok) return bb;
    const p = bb.path;
    const list = store.get(p);
    if (!list?.length) return { ok: false, error: `${p} 没有可撤销的修改记录。` };
    const last = list.pop();
    try {
      fs.writeFileSync(p, last.content);
      return { ok: true, output: `已撤销 ${p} 的最近一次修改（该文件剩余备份 ${list.length} 个）。` };
    } catch (/** @type {any} */ err) {
      return { ok: false, error: `撤销失败：${err?.message || err}` };
    }
  }
  let latestFile = null;
  let latestTime = 0;
  for (const [file, list] of store) {
    const last = list[list.length - 1];
    if (last && last.time > latestTime) {
      latestTime = last.time;
      latestFile = file;
    }
  }
  if (!latestFile) return { ok: false, error: '没有可撤销的修改。' };
  const list = store.get(latestFile);
  const last = list.pop();
  try {
    fs.writeFileSync(latestFile, last.content);
    return { ok: true, output: `已撤销 ${latestFile} 的最近一次修改。` };
  } catch (/** @type {any} */ err) {
    return { ok: false, error: `撤销失败：${err?.message || err}` };
  }
}

const READ_CACHE_MAX = 200; // 每个代理实例的 read 缓存条数上限（超出清最旧，防止无界增长）

/**
 * 读取去重缓存**按代理实例隔离**（v0.6.2，第三方审计 P1-2 实证）。
 *
 * 此前它是**模块级 Map**（`const readCache = new Map()`），同一 Node 进程内所有代理
 * ——主代理、并列子代理、多个 WebUI 会话——共用一个缓存，键只是文件绝对路径。
 * 于是**子代理读过某文件后，主代理再读同一文件会拿到「内容与上次读取一致」占位串**，
 * 而主代理的上下文里从来没有这段内容，只能靠子代理转述。第三方审计正是在自己审计
 * 过程中踩中这一条（子代理先读了 bash.js / permissions.js / fetch.js，主上下文再读
 * 返回的正是占位串，于是 P1-1 的结论建立在「没读到内容」之上）。
 *
 * 现在缓存挂在 `ctx.readCache`（createAgent 每个实例建一份）：同一代理重复读仍去重省 token，
 * 跨代理不再互相污染。**没有 ctx.readCache 时不去重**——宁可多花 token，也不给错信息。
 */
function cacheOf(/** @type {any} */ ctx) {
  return ctx?.readCache instanceof Map ? ctx.readCache : null;
}

/**
 * @param {any} ctx
 * @param {any} p
 */
export function invalidateReadCache(ctx, p) {
  cacheOf(ctx)?.delete(p);
}

/**
 * @param {any} args
 * @param {any} ctx
 */
export function read(args, ctx) {
  try {
    const sig = abortSignal(ctx);
    if (sig?.aborted) return aborted('读取被取消');
    const b = boundedPath(ctx, args.path ?? '');
    if (!b.ok) return b;
    const p = b.path;
    const st = fs.statSync(p);
    if (st.isDirectory()) return { ok: false, error: `"${p}" 是目录，请使用 ls 查看。` };
    if (st.size > MAX_FILE_BYTES) {
      return {
        ok: false,
        error: `"${p}" 大小 ${(st.size / 1024 / 1024).toFixed(1)}MB，超过 ${MAX_FILE_BYTES / 1024 / 1024}MB 上限。请用 grep 搜索或 bash 分块查看。`,
      };
    }
    // 重复读取去重（审计 MiniMax P2-2）：同一文件 mtime+size 未变且非强制重读时，
    // 返回「内容未变化」标记（省下整段重复内容回填的 prompt token）；force=true 强制重读。
    // 注意：带 offset/limit 的切片读取不能走缓存标记（必须返回所请求的切片）。
    const wantsSlice = args.offset !== undefined || args.limit !== undefined;
    const cache = cacheOf(ctx);
    const cached = cache?.get(p);
    if (cache && !args.force && !wantsSlice && cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
      return { ok: true, output: `[内容与上次读取一致（未变化，共 ${cached.lines} 行）——如需强制重读请传 force:true]`, totalLines: cached.lines, cached: true };
    }
    const buf = fs.readFileSync(p);
    if (sig?.aborted) return aborted('读取被取消');
    if (isProbablyBinary(buf)) return { ok: false, error: `"${p}" 疑似二进制文件，无法按文本读取。` };
    const lines = buf.toString('utf8').split('\n');
    if (!wantsSlice && cache) {
      if (cache.size >= READ_CACHE_MAX) {
        const first = cache.keys().next().value;
        if (first !== undefined) cache.delete(first);
      }
      cache.set(p, { mtimeMs: st.mtimeMs, size: st.size, lines: lines.length });
    }
    const offset = Math.max(1, Number(args.offset) || 1);
    const limit = Math.max(1, Number(args.limit) || 400);
    // 审计质量项：offset 超出文件行数时明确提示，而非返回空内容让模型误以为文件为空
    if (offset > lines.length) {
      return { ok: true, output: `（offset=${offset} 超出文件总行数 ${lines.length}，文件已读完）`, totalLines: lines.length };
    }
    const end = Math.min(lines.length, offset - 1 + limit);
    const out = [];
    for (let i = offset - 1; i < end; i++) {
      if (sig?.aborted) return aborted('读取被取消');
      out.push(`${i + 1}\t${lines[i]}`);
    }
    const truncated = end < lines.length;
    return {
      ok: true,
      output:
        out.join('\n') + (truncated ? `\n…[共 ${lines.length} 行，已显示第 ${offset}-${end} 行]` : ''),
      totalLines: lines.length,
    };
  } catch (/** @type {any} */ err) {
    return { ok: false, error: `读取失败：${err?.message || err}` };
  }
}

const MAX_WRITE_BYTES = 2 * 1024 * 1024; // write 单次内容上限（防模型输出超大文件打爆磁盘）

/**
 * @param {any} args
 * @param {any} ctx
 */
export function write(args, ctx) {
  try {
    const sig = abortSignal(ctx);
    if (sig?.aborted) return aborted('写入被取消');
    const b = boundedPath(ctx, args.path ?? '');
    if (!b.ok) return b;
    const p = b.path;
    const content = String(args.content ?? '');
    if (Buffer.byteLength(content) > MAX_WRITE_BYTES) {
      return { ok: false, error: `内容超过 ${MAX_WRITE_BYTES / 1024 / 1024}MB 上限，请分多次写入。` };
    }
    if (fs.existsSync(p)) {
      const st = fs.statSync(p);
      if (st.size > MAX_FILE_BYTES) {
        return { ok: false, error: `目标文件 ${p} 超过 5MB，请改用 edit 精确修改。` };
      }
      backup(ctx, p);
    }
    fs.mkdirSync(path.dirname(p), { recursive: true });
    if (sig?.aborted) return aborted('写入被取消');
    fs.writeFileSync(p, content);
    invalidateReadCache(ctx, p);
    return { ok: true, output: `已写入 ${p}（${Buffer.byteLength(content)} 字节）。` };
  } catch (/** @type {any} */ err) {
    return { ok: false, error: `写入失败：${err?.message || err}` };
  }
}

// 提取替换区域（含上下文），供 TUI 渲染变更预览
/**
 * @param {any} text
 * @param {any} lineStart
 * @param {any} lineCount
 */
function regionAround(text, lineStart, lineCount, context = 2) {
  const lines = text.split('\n');
  const from = Math.max(0, lineStart - context);
  const to = Math.min(lines.length, lineStart + lineCount + context);
  return lines.slice(from, to).join('\n');
}

/**
 * @param {any} args
 * @param {any} ctx
 */
export function edit(args, ctx) {
  try {
    const sig = abortSignal(ctx);
    if (sig?.aborted) return aborted('编辑被取消');
    const b = boundedPath(ctx, args.path ?? '');
    if (!b.ok) return b;
    const p = b.path;
    const oldString = String(args.old_string ?? '');
    const newString = String(args.new_string ?? '');
    const replaceAll = Boolean(args.replace_all);
    if (!oldString) return { ok: false, error: '缺少 old_string 参数。' };
    try {
      if (fs.statSync(p).size > MAX_FILE_BYTES) {
        return { ok: false, error: `文件 ${p} 超过 5MB，请先 read 定位后用更小的改动。` };
      }
    } catch {}
    const text = fs.readFileSync(p, 'utf8');
    if (sig?.aborted) return aborted('编辑被取消');
    const count = text.split(oldString).length - 1;
    if (count === 0) {
      return { ok: false, error: `在 ${p} 中未找到 old_string 匹配。文件可能已变化，请先 read 确认最新内容。` };
    }
    if (count > 1 && !replaceAll) {
      return { ok: false, error: `old_string 匹配到 ${count} 处。请提供更精确的上下文，或设置 replace_all=true。` };
    }
    // P1 修复（v0.4.6）：单处替换必须用「函数式替换值」。String.replace 的字符串替换值会解释
    // `$&`（匹配文本）、`` $` ``（匹配前）、`$'`（匹配后）、`$$`（字面 $）等模式——new_string 里
    // 出现这些序列（写 shell/模板字符串/正则/sed/LaTeX 时极常见）会静默写坏文件甚至把文件尾部
    // 整段复制进来，而工具仍回报「已编辑成功」。replace_all 路径走 split/join 本就是字面量，
    // 这里统一为同一语义。
    const next = replaceAll ? text.split(oldString).join(newString) : text.replace(oldString, () => newString);
    if (sig?.aborted) return aborted('编辑被取消');
    backup(ctx, p);
    fs.writeFileSync(p, next);
    invalidateReadCache(ctx, p);
    const idx = text.indexOf(oldString);
    const lineStart = text.slice(0, idx).split('\n').length - 1;
    const before = regionAround(text, lineStart, oldString.split('\n').length);
    const after = regionAround(next, lineStart, newString.split('\n').length);
    return {
      ok: true,
      output: `已编辑 ${p}（替换 ${count} 处）。`,
      diff: { before, after },
    };
  } catch (/** @type {any} */ err) {
    return { ok: false, error: `编辑失败：${err?.message || err}` };
  }
}

/**
 * @param {any} args
 * @param {any} ctx
 */
export function ls(args, ctx) {
  try {
    const sig = abortSignal(ctx);
    if (sig?.aborted) return aborted('列目录被取消');
    const b = boundedPath(ctx, args.path || '.');
    if (!b.ok) return b;
    const p = b.path;
    const entries = fs.readdirSync(p, { withFileTypes: true });
    if (sig?.aborted) return aborted('列目录被取消');
    const rows = entries
      .map((e) => {
        const full = path.join(p, e.name);
        if (e.isDirectory()) return `${e.name}/`;
        let size = '';
        try {
          size = ` (${fs.statSync(full).size}B)`;
        } catch {}
        return e.name + size;
      })
      .sort((a, b) => {
        const ad = a.endsWith('/') ? 0 : 1;
        const bd = b.endsWith('/') ? 0 : 1;
        return ad - bd || a.localeCompare(b);
      });
    return { ok: true, output: rows.join('\n') || '(空目录)' };
  } catch (/** @type {any} */ err) {
    return { ok: false, error: `列目录失败：${err?.message || err}` };
  }
}

/**
 * @param {any} pattern
 */
function globToRegExp(pattern) {
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') {
          re += '(?:.*/)?'; // **/ 匹配零层或多层目录
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else {
        re += '[^/]*';
      }
    } else if (ch === '?') {
      re += '[^/]';
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      re += '\\' + ch;
    } else {
      re += ch;
    }
  }
  return new RegExp('^' + re + '$');
}

/**
 * @param {any} root
 * @param {(full: any) => any} visitor
 * @param {any} [signal] v0.16.0 T-0：实时中止信号（停止/看门狗后尽快结束扫描循环）
 */
function walkFiles(root, visitor, signal) {
  const stack = [root];
  let scanned = 0;
  // v0.11.0 patch（审计 Agent/工具域 P2，PoC 已复现）：扫描上限此前是**静默截断**——
  // walkFiles 把扫描条数当返回值丢掉，glob 只知道自己是否撞到"匹配上限"，
  // 于是只扫了 20000 条就报 "(无匹配)"，模型把"没扫完"当成"不存在"。
  // 现在同时回传 truncated（扫描条数用尽），由调用方把"可能不全"写进输出。
  let truncated = false;
  let aborted = false;
  while (stack.length) {
    // v0.16.0 T-0：每弹一个目录 / 每条目录项前检查 abort——大目录扫描不再跑到自然结束。
    if (signal?.aborted) {
      aborted = true;
      break;
    }
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (signal?.aborted) {
        aborted = true;
        return { scanned, truncated, aborted };
      }
      if (scanned >= MAX_SCAN_FILES) {
        truncated = true;
        return { scanned, truncated, aborted };
      }
      scanned += 1;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name === '.git' || e.name === 'node_modules') continue;
        stack.push(full);
      } else if (e.isFile()) {
        if (visitor(full) === false) return { scanned, truncated, aborted };
      }
    }
  }
  return { scanned, truncated, aborted };
}

/**
 * @param {any} args
 * @param {any} ctx
 */
export function glob(args, ctx) {
  try {
    const sig = abortSignal(ctx);
    if (sig?.aborted) return aborted('目录扫描被取消');
    const pattern = String(args.pattern ?? '*');
    const b = boundedPath(ctx, args.path || '.');
    if (!b.ok) return b;
    const root = b.path;
    if (!fs.existsSync(root)) return { ok: false, error: `目录不存在：${root}` };
    const re = globToRegExp(pattern);
    const matchRel = pattern.includes('/');
    /** @type {any[]} */
    const results = [];
    let truncated = false;
    const walk = walkFiles(root, (full) => {
      if (sig?.aborted) return false;
      if (results.length >= MAX_GLOB_RESULTS) {
        truncated = true;
        return false;
      }
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (re.test(matchRel ? rel : path.basename(full))) results.push(rel);
    }, sig);
    if (walk.aborted || sig?.aborted) return aborted('目录扫描被取消');
    // v0.11.0 patch（审计 P2）：扫描上限用尽时**必须说出来**——"(无匹配)"只有在真扫完时才成立，
    // 否则模型会把"没扫到"当成"不存在"（PoC：目录里其实有 zzz/hit.md，却报无匹配）。
    let output = results.join('\n');
    if (!results.length) output = walk.truncated ? '(未发现匹配——但目录未扫描完，结果可能不全)' : '(无匹配)';
    if (truncated) output += `\n…[结果超过 ${MAX_GLOB_RESULTS} 条，已截断]`;
    if (walk.truncated) output += `\n…[扫描上限已截断：已扫描 ${walk.scanned} 条，结果可能不全]`;
    return { ok: true, output, truncated: truncated || walk.truncated, scanTruncated: walk.truncated, scanned: walk.scanned };
  } catch (/** @type {any} */ err) {
    return { ok: false, error: `glob 失败：${err?.message || err}` };
  }
}

/**
 * @param {any} args
 * @param {any} ctx
 */
export function grep(args, ctx) {
  try {
    const sig = abortSignal(ctx);
    if (sig?.aborted) return aborted('内容搜索被取消');
    const pattern = String(args.pattern ?? '');
    if (!pattern) return { ok: false, error: '缺少 pattern 参数。' };
    // v0.6.31（核验报告 C-1 / 代码审计 H-13）：**只复用 regex-safety.patternRejectionReason**，
    // 不再在本文件维护第二份更弱的判据（旧判据连 `a*a*a*a*a*a*a*a*b`、`^(\d|[\d])+$` 都放行，
    // 实测 20KB 单行同步回溯 >45s，watchdog 都不触发）。拒绝原因原样透出，模型才知道怎么改。
    const unsafe = patternRejectionReason(pattern);
    if (unsafe) return { ok: false, error: `正则被拒：${unsafe}` };
    let re;
    try {
      re = new RegExp(pattern);
    } catch (/** @type {any} */ e) {
      return { ok: false, error: `无效的正则表达式：${e.message}` };
    }
    // 单行截断：超长行（如压缩的 JS/日志）截到 20KB 再匹配，防止正则开销失控
    const MAX_LINE = 20 * 1024;
    // v0.4.6：总时间预算——即使静态检查漏过某种回溯形态，也不让一次 grep 无限期占用事件循环。
    // v0.6.31（C-1）：预算**下推到行级**——旧实现只在「每个文件开始前」检查，单行内的
    // `re.test` 一旦回溯爆炸就再也回不到检查点（20KB 单行即可冻结 45s+，watchdog 不触发）。
    // 现在 testLine **前后各查一次**预算，行循环在 budgetHit 后立即停止 walkFiles。
    const grepStart = Date.now();
    const GREP_BUDGET_MS = 5000;
    const overBudget = () => Date.now() - grepStart > GREP_BUDGET_MS;
    let budgetHit = false;
    /** @type {(line: any) => any} */
    const testLine = (line) => {
      if (overBudget()) { budgetHit = true; return false; }
      const target = line.length > MAX_LINE ? line.slice(0, MAX_LINE) : line;
      const hit = re.test(target);
      if (overBudget()) budgetHit = true;
      return hit;
    };
    const root0 = boundedPath(ctx, args.path || '.');
    if (!root0.ok) return root0;
    const root = root0.path;
    const include = args.include ? globToRegExp(String(args.include)) : null;
    /** @type {any[]} */
    const matches = [];
    let truncated = false;
    let scannedFiles = 0;
    const walk = walkFiles(root, (full) => {
      if (sig?.aborted) return false;
      if (Date.now() - grepStart > GREP_BUDGET_MS) { budgetHit = true; return false; }
      if (include && !include.test(path.basename(full))) return;
      if (matches.length >= MAX_GREP_MATCHES) {
        truncated = true;
        return false;
      }
      scannedFiles += 1;
      let stat;
      try {
        stat = fs.statSync(full);
      } catch {
        return;
      }
      if (stat.size > MAX_FILE_BYTES) return;
      let text;
      try {
        text = fs.readFileSync(full, 'utf8');
      } catch {
        return;
      }
      const rel = path.relative(root, full).split(path.sep).join('/');
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (sig?.aborted) return false; // v0.16.0 T-0：行循环里也查 abort（大文件扫到一半即停）
        const hit = testLine(lines[i]);
        if (budgetHit) return false; // 行级预算用尽：立刻停扫（不再读完本文件/后续文件）
        if (hit) {
          matches.push(`${rel}:${i + 1}: ${lines[i].trimEnd()}`);
          if (matches.length >= MAX_GREP_MATCHES) {
            truncated = true;
            return false;
          }
        }
      }
    }, sig);
    if (walk.aborted || sig?.aborted) return aborted('内容搜索被取消');
    let output = matches.length ? matches.join('\n') : '(无匹配)';
    output += truncated
      ? `\n…[匹配超过 ${MAX_GREP_MATCHES} 条，已截断；已扫描 ${scannedFiles} 个文件]`
      : `\n[已扫描 ${scannedFiles} 个文件]`;
    if (budgetHit) {
      output += `\n…[已用满 ${GREP_BUDGET_MS / 1000}s 时间预算（行级检查），提前停止扫描；请缩小路径范围或改写 pattern]`;
    }
    return { ok: true, output };
  } catch (/** @type {any} */ err) {
    return { ok: false, error: `grep 失败：${err?.message || err}` };
  }
}
