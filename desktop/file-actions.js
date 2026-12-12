// 交付物文件操作（UI v2 §13.3）的**纯逻辑**层：路径围栏 + 默认文件名派生。
//
// 为什么单独一层：main.js 是 Electron 主进程（单测里起不来），而「这个路径到底能不能碰」
// 是安全判据，必须能零 electron、零窗口、零网络地逐条钉边界
// （`test/desktop-file-actions.js`）。本文件只 import Node 内置 `node:fs` / `node:path`。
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
