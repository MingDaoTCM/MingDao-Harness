// MingDao Harness 桌面壳纯策略层（v0.14.0，审计 §6.1 / L-01 / M-09）。
//
// 本模块**不 import electron**，只放纯数据与纯函数，便于三平台逻辑零图形环境逐条单测
// （test/desktop-menu-help.js）：
//   · HELP_MENU_ITEMS / helpMenuTemplate / applicationMenuTemplate —— 原生菜单只保留「帮助」
//     （macOS 另保留系统 appMenu：Cmd+Q/隐藏；Windows/Linux 仅「帮助」一个顶级菜单）；
//   · shortcutAction —— 删除「编辑 / 视图 / 窗口」菜单后 before-input-event 的快捷键兜底判定；
//   · shouldQuitOnAllClosed —— 托盘图标缺失（M-09 降级）时关闭全部窗口必须真正退出。
// main.js 只负责把回调接到 Electron 对象（shell / dialog / webContents / win）上。

/** 帮助菜单顶级标签（Windows/Linux 唯一顶级菜单；macOS 位于菜单栏最右，role:'help'）。 */
export const HELP_MENU_LABEL = '帮助';

/**
 * 帮助菜单 5 项（单一数据源，数组顺序即展示顺序）：
 *   官网 → 检查更新 → 文档（Gitee）→ 问题反馈 →（分隔线）→ 关于MingDao Harness
 * `helpMenuTemplate` 在 `HELP_SEPARATOR_BEFORE_KEY` 指向的项之前插入分隔线。
 * - url：交给 shell.openExternal 的地址（仅外链项有）；
 * - key：回调分派用（official/docs/feedback 开外链，checkUpdates 触发更新，about 弹关于框）。
 */
export const HELP_MENU_ITEMS = Object.freeze([
  Object.freeze({ key: 'official', label: '官网', url: 'https://harness.mingdao.ai' }),
  Object.freeze({ key: 'checkUpdates', label: '检查更新' }),
  Object.freeze({ key: 'docs', label: '文档（Gitee）', url: 'https://gitee.com/MingDaoTCM/MingDao-harness' }),
  Object.freeze({ key: 'feedback', label: '问题反馈', url: 'https://harness.mingdao.ai/forum/' }),
  Object.freeze({ key: 'about', label: '关于MingDao Harness' }),
]);

/** 分隔线插在该 key 的项之前（审计 §6.1：放在「问题反馈」与「关于」之间）。 */
export const HELP_SEPARATOR_BEFORE_KEY = 'about';

/**
 * 构造「帮助」菜单模板（纯函数，Electron `Menu.buildFromTemplate` 的直接输入）。
 * 点击回调只调用注入的依赖，不触碰 Electron，因此可在单测里用 spies 断言分派。
 *
 * @param {{
 *   openExternal?: (url: string) => void,
 *   checkUpdates?: () => void,
 *   showAbout?: () => void,
 * }} [deps]
 * @returns {{ role: string, label: string, submenu: Array<Record<string, any>> }}
 */
export function helpMenuTemplate(deps = {}) {
  const openExternal = typeof deps.openExternal === 'function' ? deps.openExternal : () => {};
  const checkUpdates = typeof deps.checkUpdates === 'function' ? deps.checkUpdates : () => {};
  const showAbout = typeof deps.showAbout === 'function' ? deps.showAbout : () => {};
  /** @type {Array<Record<string, any>>} */
  const submenu = [];
  for (const item of HELP_MENU_ITEMS) {
    if (item.key === HELP_SEPARATOR_BEFORE_KEY) submenu.push({ type: 'separator' });
    let click;
    if (item.key === 'checkUpdates') click = () => checkUpdates();
    else if (item.key === 'about') click = () => showAbout();
    else click = () => openExternal(item.url);
    submenu.push({ label: item.label, click });
  }
  return { role: 'help', label: HELP_MENU_LABEL, submenu };
}

/**
 * 应用菜单顶级模板（纯函数）：
 * - macOS：`[appMenu, help]` —— 系统 appMenu 必须保留（承载 Cmd+Q/隐藏等，它不是被删的
 *   文件/编辑/视图/窗口业务菜单）；「帮助」位于菜单栏最右（role:'help'）。
 * - Windows/Linux：只保留「帮助」一个顶级菜单（窗口菜单栏默认隐藏，按 Alt 唤出）。
 *
 * @param {string} platform `process.platform`
 * @param {{
 *   openExternal?: (url: string) => void,
 *   checkUpdates?: () => void,
 *   showAbout?: () => void,
 * }} [deps]
 * @returns {Array<Record<string, any>>}
 */
export function applicationMenuTemplate(platform, deps = {}) {
  const help = helpMenuTemplate(deps);
  return platform === 'darwin' ? [{ role: 'appMenu' }, help] : [help];
}

/**
 * 快捷键兜底判定（纯函数）：把 Electron `before-input-event` 的 input 映射为动作名。
 * 返回值 `null` 表示不拦截（交回页面/系统默认）；非 null 时主进程按 `action` 调用
 * `webContents.copy()/cut()/paste()/selectAll()/undo()/redo()/reload()/toggleDevTools()/
 * setZoomLevel()` 或 `win.setFullScreen()/win.close()`，并 `preventDefault()`。
 *
 * 规则（删除「编辑 / 视图 / 窗口」菜单后仍可用）：
 * - macOS 用 Cmd（meta）、Windows/Linux 用 Ctrl（control）；带 Alt 一律不接管；
 * - Cmd/Ctrl + C/X/V/A/Z（Shift+Z = redo）；Cmd/Ctrl+W 关闭窗口（原「窗口→关闭窗口」菜单已删）；
 *   Shift 修饰的 C/X/V/A/W 不接管；
 * - 开发态：Cmd/Ctrl+R 刷新、F12 开发者工具（F12 不要求修饰键；生产态不接管）；
 * - Cmd/Ctrl + `=`/`+` 放大、`-` 缩小、`0` 重置缩放；
 * - 全屏：macOS Cmd+Ctrl+F；Windows/Linux F11。
 *
 * @param {{ type?: string, key?: string, meta?: boolean, control?: boolean, alt?: boolean, shift?: boolean } | null | undefined} input
 * @param {string} [platform]
 * @param {boolean} [isDev]
 * @returns {{ action: string, preventDefault: boolean } | null}
 */
export function shortcutAction(input, platform = 'darwin', isDev = false) {
  if (!input || input.type !== 'keyDown') return null;
  const key = String(input.key || '');
  const lower = key.toLowerCase();
  const isMac = platform === 'darwin';

  // F12：不要求修饰键（放在 mod 检查之前）；仅开发态接管，生产态交回默认。
  if (lower === 'f12') return isDev ? { action: 'toggleDevTools', preventDefault: true } : null;

  // 全屏：macOS Cmd+Ctrl+F；Windows/Linux F11（无修饰键）。
  if (isMac && input.meta && input.control && !input.alt && lower === 'f') {
    return { action: 'toggleFullscreen', preventDefault: true };
  }
  if (!isMac && key === 'F11' && !input.control && !input.meta && !input.alt && !input.shift) {
    return { action: 'toggleFullscreen', preventDefault: true };
  }

  const mod = isMac ? !!input.meta : !!input.control;
  if (!mod || input.alt) return null;

  if (isDev && lower === 'r') return { action: 'reload', preventDefault: true };

  // 缩放（无菜单后保留）：'+' 在多数键盘上是 Shift+'='，所以 shift 不排除。
  if (key === '=' || key === '+') return { action: 'zoomIn', preventDefault: true };
  if (lower === '-' || key === '_') return { action: 'zoomOut', preventDefault: true };
  if (key === '0') return { action: 'resetZoom', preventDefault: true };

  if (lower === 'z') return { action: input.shift ? 'redo' : 'undo', preventDefault: true };
  // 其余动作不接受 Shift（Shift+Cmd+C 等不应误触发复制/粘贴/关闭窗口）。
  if (input.shift) return null;
  // 原「窗口 → 关闭窗口」菜单的 Cmd/Ctrl+W 加速键随菜单一起消失，这里补回（与 role:'close' 等价）。
  if (lower === 'w') return { action: 'closeWindow', preventDefault: true };
  if (lower === 'c') return { action: 'copy', preventDefault: true };
  if (lower === 'x') return { action: 'cut', preventDefault: true };
  if (lower === 'v') return { action: 'paste', preventDefault: true };
  if (lower === 'a') return { action: 'selectAll', preventDefault: true };
  return null;
}

/**
 * M-09：`window-all-closed` 时是否应退出应用（纯函数）。
 * - macOS：遵循系统惯例关窗不退出（Dock / activate 可重新打开；Cmd+Q 由 appMenu 提供）；
 * - Windows/Linux：有托盘 → 驻留托盘（托盘菜单「退出 MingDao Harness」才退出）；
 *   托盘图标缺失（降级）→ 关闭最后一个窗口即退出，绝不在后台留下无入口的孤儿进程。
 *
 * @param {string} platform `process.platform`
 * @param {boolean} hasTray 是否真的有可用托盘（`!!tray && !trayDegraded`）
 * @returns {boolean}
 */
export function shouldQuitOnAllClosed(platform, hasTray) {
  if (platform === 'darwin') return false;
  return !hasTray;
}
