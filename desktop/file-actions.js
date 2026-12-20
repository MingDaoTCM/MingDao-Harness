// 交付物文件操作（UI v2 §13.3）的**纯逻辑**层：路径围栏 + 默认文件名派生；
// v0.12.6 起还承载 Electron 信任边界判据（H-01 / M-04）：导航 origin 精确比较、
// IPC 发送方校验、可信 root 白名单、统一 IPC 门（见文件末尾）。
//
// 为什么单独一层：main.js 是 Electron 主进程（单测里起不来），而「这个路径到底能不能碰」
// 是安全判据，必须能零 electron、零窗口、零网络地逐条钉边界
// （`test/desktop-file-actions.js` / `test/desktop-origin-ipc.js`）。本文件只 import
// Node 内置 `node:fs` / `node:path`。
//
// 安全模型（与 `src/workspace.js` 的 realpath 围栏同一口径）：
//   · 渲染进程送来的 `root` / `path` 一律**不可信**——本模块只回答「这个绝对路径是否真的
//     在 root 的 realpath 之内」，不接受任何"请信任我"的标记；
//   · 判据是 realpath 之后的**目录包含**，不是字符串前缀——`/a/b-evil` 不是 `/a/b` 的子路径；
//   · 符号链接按解析后的真实位置判定：链到 root 外面 → 拒绝；
//   · 目标尚不存在时（交付物被删/改名），沿最近的已存在祖先做 realpath 再拼剩余段，
//     仍走同一套包含判据；悬空/成环/不可解析的软链视为"不可判定" → 拒绝。
import fs from 'node:fs';
import path from 'node:path';

/** 「另存为」默认文件名的长度上限（按 Unicode 码点计，不切断代理对）。 */
export const MAX_SAVE_NAME_LENGTH = 120;

/** 派生不出名字时的回落值（空名/纯控制字符/`..` 等）。 */
export const DEFAULT_SAVE_NAME = '交付物';

/** @typedef {{ok: true, path: string}} ResolveOk */
/** @typedef {{ok: false, reason: string}} ResolveFail */

/** @param {string} text @returns {ResolveFail} */
const fail = (text) => ({ ok: false, reason: text });

/**
 * 把目标解析成「真实路径」；返回 null 表示**无法判定**（一律拒绝）。
 *
 * 三种形态：
 *   ① 目标存在 → `fs.realpathSync`（软链自动解析到真实位置）；
 *   ② 目标存在但 realpath 失败（悬空软链 / 软链成环 / 权限）→ null（不猜）；
 *   ③ 目标不存在 → 找最近的**已存在**祖先前做 realpath，再把剩余段拼回。这样即使父目录
 *      本身是逃逸软链，拼出来的真实路径也会落在 root 外面，被同一套包含判据拒绝。
 *
 * @param {string} target
 * @returns {string | null}
 */
function realPathOf(target) {
  try {
    return fs.realpathSync(target);
  } catch {
    // 交给下面判定「存在但不可解析」还是「确实不存在」。
  }
  /** @type {fs.Stats | null} */
  let lst = null;
  try {
    lst = fs.lstatSync(target);
  } catch (/** @type {any} */ e) {
    const code = e && e.code;
    // 只有「确实不存在」才允许走 ③；权限/环路/非法名等一律不可判定 → 拒绝。
    if (code !== 'ENOENT' && code !== 'ENOTDIR') return null;
  }
  if (lst) return null; // 存在但 realpath 失败：悬空软链 / 环路 / 权限，不猜
  let cur = path.resolve(target);
  /** @type {string[]} */
  const tail = [];
  for (;;) {
    const parent = path.dirname(cur);
    if (parent === cur) return null; // 一路到根仍不存在（异常路径）
    tail.unshift(path.basename(cur));
    cur = parent;
    /** @type {string | null} */
    let real = null;
    try {
      real = fs.realpathSync(cur);
    } catch {
      // 祖先存在却规范化失败（权限/环路/悬空）→ 不可判定；只有 ENOENT/ENOTDIR 才继续向上。
      try {
        fs.lstatSync(cur);
        return null;
      } catch (/** @type {any} */ e2) {
        const code = e2 && e2.code;
        if (code === 'ENOENT' || code === 'ENOTDIR') continue;
        return null;
      }
    }
    if (real) return path.join(real, ...tail);
    return null;
  }
}

/**
 * 路径围栏：`target` 是否**真的**位于 `rootDir` 之内（含等于 rootDir）。
 *
 * 入口规则：
 *   · 两者都必须是非空字符串，且都是**绝对路径**（本函数不做「相对路径猜基准目录」这种危险推断）；
 *   · 含 NUL 等非法字符直接拒绝；
 *   · `rootDir` 必须存在且是目录（root 不存在时没有任何"内部"可言）；
 *   · 目标不存在也允许（交付物可能刚被删/改名），但按 ③ 的祖先 realpath 判包含。
 *
 * @param {unknown} rootDir 渲染进程声明的根目录（不可信）
 * @param {unknown} target 要操作的文件绝对路径（不可信）
 * @returns {ResolveOk | ResolveFail}
 */
export function resolveInside(rootDir, target) {
  if (typeof rootDir !== 'string' || !rootDir.trim()) return fail('根目录为空');
  if (typeof target !== 'string' || !target.trim()) return fail('路径为空');
  if (rootDir.includes('\0') || target.includes('\0')) return fail('路径含非法字符');
  if (!path.isAbsolute(rootDir)) return fail('根目录必须是绝对路径');
  if (!path.isAbsolute(target)) return fail('路径必须是绝对路径');

  /** @type {string} */
  let realRoot;
  try {
    realRoot = fs.realpathSync(rootDir);
  } catch {
    return fail('根目录不存在');
  }
  try {
    if (!fs.statSync(realRoot).isDirectory()) return fail('根目录不是目录');
  } catch {
    return fail('根目录不存在');
  }

  const realTarget = realPathOf(target);
  if (!realTarget) return fail('路径无法解析');

  // 目录包含判据：补分隔符再比，`/a/b-evil` 不会被当成 `/a/b` 的子路径。
  const rootWithSep = realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep;
  if (realTarget === realRoot || realTarget.startsWith(rootWithSep)) {
    return { ok: true, path: realTarget };
  }
  return fail('路径越界');
}

/**
 * 从交付物文件名派生「另存为」对话框的默认文件名（不碰磁盘、不猜目录）。
 *
 * 规则（只做减法，绝不引入路径信息）：
 *   · 只取最后一段（同时按 `/` 与 `\\` 切，跨平台同名）；
 *   · 去掉控制字符（U+0000–U+001F、U+007F）；
 *   · 首尾空白清理；空串 / `.` / `..` 回落到 {@link DEFAULT_SAVE_NAME}；
 *   · 按 Unicode 码点截到 {@link MAX_SAVE_NAME_LENGTH}（不把代理对切成半个字符）。
 *
 * @param {unknown} name
 * @returns {string}
 */
export function safeFileNameForSave(name) {
  if (typeof name !== 'string') return DEFAULT_SAVE_NAME;
  const lastSegment = name.split(/[\\/]/).filter((s) => s !== '').pop() || '';
  /** @type {string} */
  let cleaned = '';
  for (const ch of lastSegment) {
    const cp = /** @type {number} */ (ch.codePointAt(0));
    if (cp <= 0x1f || cp === 0x7f) continue;
    cleaned += ch;
  }
  cleaned = cleaned.trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') return DEFAULT_SAVE_NAME;
  const chars = Array.from(cleaned);
  if (chars.length > MAX_SAVE_NAME_LENGTH) cleaned = chars.slice(0, MAX_SAVE_NAME_LENGTH).join('');
  return cleaned;
}

// ─────────────────────────────────────────────────────────────────────────────
// v0.12.6（审计 H-01 / M-04）：Electron 主进程的**信任边界判据**（零 electron，可单测）。
//
// 这些判据与路径围栏同属"必须在单测里逐条钉边界"的安全逻辑，所以放在本模块；main.js 只接线：
//   · isAllowedAppOrigin —— 窗口内导航 / 重定向 / IPC 发送方的 origin **精确**比较
//     （new URL(url).origin === allowedOrigin；不是 startsWith）；
//   · isTrustedIpcSender —— IPC 必须来自**主窗口的主框架**，且该框架当前仍是受信 origin；
//   · trustedRootOf —— 渲染层送来的 root 必须落在主进程自持的可信工作空间根之内；
//   · createFileIpcGate —— 三个交付物 IPC handler 的统一注册器（发送方 + 可信 root 校验只做一处）。
// 判据不做"前缀/字符串包含"这类可绕过比较；解析失败/畸形对象/异常一律 false（fail-closed）。
// ─────────────────────────────────────────────────────────────────────────────

/** Windows 路径比较大小写不敏感（与 workspace.js 的 normPath 同口径）。 */
const normTrustPath = (/** @type {string} */ s) => (process.platform === 'win32' ? s.toLowerCase() : s);

/**
 * 窗口内导航（含重定向）与 IPC 发送方 URL 是否属于**本窗口这一个 origin**。
 *
 * 判据是 `new URL(url).origin === new URL(allowedOrigin).origin` 的**精确相等**：
 *   · `http://127.0.0.1:3210@evil.example/` 的 origin 是 `http://evil.example` → 拒；
 *   · 子域 / 相似主机名 / 错端口 / http↔https / `javascript:` / `file:` / `data:` / `blob:` → 拒；
 *   · 带 userinfo 的 URL 一律拒（即使 host 恰好是回环——没有理由让带凭据的 URL 进来）；
 *   · 空白/空串/非字符串/解析失败 → 拒。
 * 注意：WHATWG 解析会把 `http://2130706433:3210/`、`http://127.1:3210/` 归一成同一个回环
 * origin——那是**同一个源**，放行不构成跨源；`http://127.0.0.1:3210\\@evil.example/` 会被
 * 归一成 `http://127.0.0.1:3210/@evil.example/`（回环主机、路径以 @ 开头），同样是本 origin。
 *
 * @param {unknown} url 待判 URL（字符串；URL 实例也接受）
 * @param {unknown} allowedOrigin 只接受 `http://127.0.0.1:<port>` 这种**纯 origin** 字符串
 * @returns {boolean}
 */
export function isAllowedAppOrigin(url, allowedOrigin) {
  if (typeof allowedOrigin !== 'string' || !allowedOrigin) return false;
  /** @type {URL} */
  let expected;
  try {
    expected = new URL(allowedOrigin);
  } catch {
    return false;
  }
  if (expected.protocol !== 'http:' && expected.protocol !== 'https:') return false;
  // allowedOrigin 必须是纯 origin（不能带路径/查询/片段/userinfo）——调用方传错时宁可全拒。
  if (expected.username || expected.password || expected.pathname !== '/' || expected.search || expected.hash) return false;
  /** @type {string} */
  let raw;
  if (typeof url === 'string') raw = url;
  else if (url instanceof URL) raw = url.href;
  else return false;
  /** @type {URL} */
  let u;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  if (u.username || u.password) return false; // 带 userinfo 的 URL 一律拒（含 user:pass@127.0.0.1）
  return u.origin === expected.origin;
}

/**
 * 两个 WebFrameMain 是否同一框架：优先对象身份（Electron 对同一 frame 返回同一实例），
 * 再兜底比较 frameTreeNodeId（Electron 文档保证该整数唯一标识一棵 frame tree 的节点）。
 * 两者都拿不到/为 undefined 时按"不同"处理（fail-closed）。
 *
 * @param {any} a
 * @param {any} b
 * @returns {boolean}
 */
function sameWebFrame(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  const idA = a.frameTreeNodeId;
  const idB = b.frameTreeNodeId;
  return Number.isInteger(idA) && Number.isInteger(idB) && idA === idB;
}

/**
 * IPC 事件是否来自**主窗口的主框架**，且该框架当前仍位于受信 origin。
 *
 * 三道判据（全部必须为真）：
 *   ① `event.sender === mainWindow.webContents` —— 其它窗口 / 其它 webContents 的发送方一律拒；
 *   ② `event.senderFrame` 是主框架 —— iframe/子框架**即使同源**也拒；
 *   ③ `event.senderFrame.url` 的 origin 精确等于 allowedOrigin —— 页面若被导航到外站
 *      （导航守卫失效时的纵深防御）preload 能力也不再被接受。
 * 任何字段缺失/畸形/getter 抛错 → false（fail-closed）。
 *
 * @param {any} event Electron IpcMainInvokeEvent 形状的对象
 * @param {{allowedOrigin?: unknown, mainWindow?: any}} [options]
 * @returns {boolean}
 */
export function isTrustedIpcSender(event, options) {
  try {
    const allowedOrigin = options && options.allowedOrigin;
    const mainWindow = options && options.mainWindow;
    if (!event || !mainWindow || !mainWindow.webContents) return false;
    const wc = mainWindow.webContents;
    if (event.sender !== wc) return false;
    const mainFrame = wc.mainFrame;
    const frame = event.senderFrame;
    if (!mainFrame || !frame) return false;
    if (!sameWebFrame(frame, mainFrame)) return false;
    if (typeof frame.url !== 'string' || !frame.url) return false;
    return isAllowedAppOrigin(frame.url, allowedOrigin);
  } catch {
    return false;
  }
}

/**
 * 规范化一个目录路径（realpath + 必须是已存在目录）；非法/不存在/非目录 → null。
 * @param {unknown} p
 * @returns {string | null}
 */
function realDirOf(p) {
  if (typeof p !== 'string' || !p.trim() || p.includes('\0')) return null;
  if (!path.isAbsolute(p)) return null;
  try {
    const real = fs.realpathSync(p);
    return fs.statSync(real).isDirectory() ? real : null;
  } catch {
    return null;
  }
}

/**
 * 渲染层送来的 `root` 是否落在**主进程自持的可信根**之内；通过时返回规范化后的 root 本身。
 *
 * 为什么不是"直接信 root"：`resolveInside(root, target)` 只保证 target 在**调用方自己给的**
 * root 里——root 任意时这条围栏等于没有。这里的 `trustedRoots` 只能来自主进程能独立读到的
 * 清单（启动 cwd / workspaces.json / session-workspaces.json），渲染层无从扩写。
 *
 * 判定：root realpath 后**等于**某个可信根，或位于其**子目录**（子目录只会收窄范围，不是提权）；
 * 父目录/前缀近似兄弟目录（`/a/b-evil`）/符号链接逃逸（realpath 到外面）/不存在/非目录 → 拒。
 * 返回的 root 是 realpath 后的路径，后续 resolveInside 的围栏仍照常生效。
 *
 * @param {unknown} root 渲染层声明的 root（不可信）
 * @param {unknown} trustedRoots 主进程收集的可信根列表（可迭代）
 * @returns {{ok: true, root: string} | {ok: false, reason: string}}
 */
export function trustedRootOf(root, trustedRoots) {
  const realRoot = realDirOf(root);
  if (!realRoot) return { ok: false, reason: 'root 不存在或不是目录' };
  /** @type {unknown[]} */
  let list = [];
  if (Array.isArray(trustedRoots)) list = trustedRoots;
  else if (trustedRoots && typeof (/** @type {any} */ (trustedRoots))[Symbol.iterator] === 'function') list = Array.from(/** @type {any} */ (trustedRoots));
  const nr = normTrustPath(realRoot);
  for (const t of list) {
    const realT = realDirOf(t);
    if (!realT) continue; // 不存在的可信根条目直接忽略（不猜、不扩大范围）
    const nt = normTrustPath(realT);
    const withSep = nt.endsWith(path.sep) ? nt : nt + path.sep;
    if (nr === nt || nr.startsWith(withSep)) return { ok: true, root: realRoot };
  }
  return { ok: false, reason: 'root 不在主进程可信工作空间清单内' };
}

/**
 * 交付物文件操作 IPC 的**统一注册器**（v0.12.6 审计 H-01 / M-04）：发送方校验 + 可信 root 校验
 * 收在一处，三个 handler 全部经它注册（main.js 不再直接 ipcMain.handle 这三个通道）。
 *
 * 校验顺序：
 *   ① isTrustedIpcSender —— 不是主窗口主框架 / 非受信 origin → `{ok:false,error:'拒绝：非受信来源'}`，
 *      handler 绝不执行；审计日志**只记通道名**（不记 URL/路径：URL 可能带访问令牌，路径可能含用户名）；
 *   ② 载荷归一只按对象读（畸形载荷当空对象，不因 TypeError 崩主进程）；
 *   ③ root 必须通过 trustedRootOf(rendererRoot, await readTrustedRoots()) → 否则走 deny()；
 *   ④ 才调用 handler(payload, canonicalRoot)（handler 内仍先用 resolveInside 复核 target）。
 *
 * 依赖注入（本模块零 electron）：单测用假 ipcMain / event 即可行为级验证整条门禁。
 *
 * @param {{
 *   ipcMain: {removeHandler: (channel: string) => void, handle: (channel: string, listener: (...args: any[]) => any) => void},
 *   allowedOrigin?: unknown,
 *   mainWindow?: any,
 *   readTrustedRoots?: () => (string[] | Promise<string[]>),
 *   log?: (line: string) => void,
 *   deny?: (channel: string, target: any) => any,
 * }} deps
 * @returns {(channel: string, handler: (payload: any, root: string) => any) => void}
 */
export function createFileIpcGate({ ipcMain, allowedOrigin, mainWindow, readTrustedRoots, log, deny }) {
  if (!ipcMain || typeof ipcMain.handle !== 'function' || typeof ipcMain.removeHandler !== 'function') {
    throw new TypeError('createFileIpcGate 需要 ipcMain（removeHandler/handle）');
  }
  const writeLog = typeof log === 'function' ? log : () => {};
  const denyRoot = typeof deny === 'function' ? deny : () => ({ ok: false, error: '越界路径' });
  return function registerFileIpc(/** @type {string} */ channel, /** @type {(payload: any, root: string) => any} */ handler) {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (/** @type {any} */ event, /** @type {any} */ payload) => {
      if (!isTrustedIpcSender(event, { allowedOrigin, mainWindow })) {
        writeLog('[file-actions] 拒绝非受信 IPC 来源 channel=' + channel);
        return { ok: false, error: '拒绝：非受信来源' };
      }
      const p = payload && typeof payload === 'object' ? payload : {};
      /** @type {unknown[]} */
      let roots = [];
      try {
        if (typeof readTrustedRoots === 'function') roots = (await readTrustedRoots()) || [];
      } catch {
        roots = []; // 读不到可信根 → 清单为空 → 一律拒（fail-closed）
      }
      const trust = trustedRootOf(p.root, roots);
      if (!trust.ok) {
        writeLog('[file-actions] 拒绝非受信 root channel=' + channel);
        return denyRoot(channel, p.path);
      }
      return handler(p, trust.root);
    });
  };
}
