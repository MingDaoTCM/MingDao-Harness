// 批一百三十三（v0.14.0 桌面壳 UI 优化：审计 §6.1 原生菜单只保留「帮助」/ L-01 快捷键兜底 / M-09 托盘降级退出）。
//
// 被测套件：test/desktop-menu-help.js（纯函数 + 源码绊线，零 Electron，~0.2s/次）。
// 判据来自该套件断言原文（expect 关键词对不上即算逃逸）；每条变异先跑未变异基线（批内缓存），
// 在 finally 里恢复原始字节。
//
// 覆盖：
//   · help-menu.js：5 项顺序/文案/URL、分隔线位置、回调分派、macOS/Windows 顶级模板、
//     shortcutAction（redo/copy/closeWindow/reload/F12/zoom/fullscreen）、shouldQuitOnAllClosed（darwin/无托盘/有托盘）；
//   · main.js：autoHideMenuBar 按平台条件（v0.14.1 重锚：macOS 不隐藏系统菜单栏、Win/Linux 默认隐藏）+
//     setMenuBarVisibility 仅 Win/Linux（v0.14.1 重锚）、before-input-event 经 shortcutAction、
//     buildTray 失败留痕/置降级标志、close 仅在托盘可用时拦截、window-all-closed 调 app.quit()、
//     不得恢复「编辑」业务菜单、关于弹窗显示版本；
//   · electron-builder.yml：files 白名单含 help-menu.js（main.js 顶部静态 import，漏打包 = 主进程起不来）。
//
// 用法：node test/mutate/batch133-desktop-menu.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const MENU = () => M.suite('test/desktop-menu-help.js');

// ─────────────────────────────────────────────────────────────────────────────
// desktop/help-menu.js —— 帮助菜单数据 / 模板 / 回调（①–⑧）
// ─────────────────────────────────────────────────────────────────────────────

// ① 帮助项顺序：官网与检查更新互换（子菜单顺序错位）
M.mutate({
  name: '① §6.1：帮助菜单「官网」与「检查更新」顺序互换',
  file: 'desktop/help-menu.js',
  from: [
    "  Object.freeze({ key: 'official', label: '官网', url: 'https://harness.mingdao.ai' }),",
    "  Object.freeze({ key: 'checkUpdates', label: '检查更新' }),",
  ].join('\n'),
  to: [
    "  Object.freeze({ key: 'checkUpdates', label: '检查更新' }),",
    "  Object.freeze({ key: 'official', label: '官网', url: 'https://harness.mingdao.ai' }),",
  ].join('\n'),
  expect: ['帮助菜单 5 项顺序必须是'],
  run: MENU,
});

// ② 问题反馈文案退回「（社区论坛）」
M.mutate({
  name: '② §6.1：问题反馈文案退回「问题反馈（社区论坛）」（需求要求去括号）',
  file: 'desktop/help-menu.js',
  from: "  Object.freeze({ key: 'feedback', label: '问题反馈', url: 'https://harness.mingdao.ai/forum/' }),",
  to: "  Object.freeze({ key: 'feedback', label: '问题反馈（社区论坛）', url: 'https://harness.mingdao.ai/forum/' }),",
  expect: ['帮助菜单 5 项顺序必须是'],
  run: MENU,
});

// ③ 文档链接指向仓库子目录（审计：目录直链会 404，必须指仓库根）
M.mutate({
  name: '③ §6.1：文档（Gitee）链接改成仓库 /tree/main/docs 子目录直链',
  file: 'desktop/help-menu.js',
  from: "  Object.freeze({ key: 'docs', label: '文档（Gitee）', url: 'https://gitee.com/MingDaoTCM/MingDao-harness' }),",
  to: "  Object.freeze({ key: 'docs', label: '文档（Gitee）', url: 'https://gitee.com/MingDaoTCM/MingDao-harness/tree/main/docs' }),",
  expect: ['文档（Gitee）必须指向仓库根'],
  run: MENU,
});

// ④ 关于项加回空格（需求逐字是「关于MingDao Harness」）
M.mutate({
  name: '④ §6.1：关于项文案改成带空格的「关于 MingDao Harness」',
  file: 'desktop/help-menu.js',
  from: "  Object.freeze({ key: 'about', label: '关于MingDao Harness' }),",
  to: "  Object.freeze({ key: 'about', label: '关于 MingDao Harness' }),",
  expect: ['帮助菜单 5 项顺序必须是'],
  run: MENU,
});

// ⑤ 分隔线不再插入（问题反馈与关于之间缺分隔线）
M.mutate({
  name: '⑤ §6.1：helpMenuTemplate 不再在「问题反馈」与「关于」之间插入分隔线',
  file: 'desktop/help-menu.js',
  from: "    if (item.key === HELP_SEPARATOR_BEFORE_KEY) submenu.push({ type: 'separator' });",
  to: '    // 变异：不插入分隔线',
  expect: ['帮助子菜单必须是 5 项 + 1 条分隔线'],
  run: MENU,
});

// ⑥ 「检查更新」错接外链（openExternal(undefined)）→ 不触发 checkUpdates
M.mutate({
  name: '⑥ §6.1：「检查更新」点击错接为 openExternal（不调用 checkUpdatesFromMenu）',
  file: 'desktop/help-menu.js',
  from: "    if (item.key === 'checkUpdates') click = () => checkUpdates();",
  to: "    if (item.key === 'checkUpdates') click = () => openExternal(item.url);",
  expect: ['点击「检查更新」必须调用 checkUpdates'],
  run: MENU,
});

// ⑦ macOS 顶级模板丢掉系统 appMenu（Cmd+Q/隐藏消失）
M.mutate({
  name: '⑦ §6.1：macOS 顶级模板丢掉系统 appMenu（只剩帮助）',
  file: 'desktop/help-menu.js',
  from: "  return platform === 'darwin' ? [{ role: 'appMenu' }, help] : [help];",
  to: "  return platform === 'darwin' ? [help] : [help]; // 变异：丢 appMenu",
  expect: ['macOS 顶级菜单必须是 [appMenu, 帮助]'],
  run: MENU,
});

// ⑧ Windows/Linux 也带 appMenu（系统应用菜单出现在非 mac 平台）
M.mutate({
  name: '⑧ §6.1：Windows/Linux 顶级模板也带 appMenu（应只有帮助）',
  file: 'desktop/help-menu.js',
  from: "  return platform === 'darwin' ? [{ role: 'appMenu' }, help] : [help];",
  to: "  return platform === 'darwin' ? [{ role: 'appMenu' }, help] : [{ role: 'appMenu' }, help]; // 变异：非 mac 也加 appMenu",
  expect: ['Windows 顶级菜单必须只有「帮助」一个'],
  run: MENU,
});

// ─────────────────────────────────────────────────────────────────────────────
// desktop/help-menu.js —— 快捷键兜底 shortcutAction（⑨–⑮）
// ─────────────────────────────────────────────────────────────────────────────

// ⑨ Shift+Cmd/Ctrl+Z 不再映射 redo（退化成 undo）
M.mutate({
  name: '⑨ L-01：Shift+Cmd/Ctrl+Z 退化为 undo（redo 丢失）',
  file: 'desktop/help-menu.js',
  from: "  if (lower === 'z') return { action: input.shift ? 'redo' : 'undo', preventDefault: true };",
  to: "  if (lower === 'z') return { action: 'undo', preventDefault: true };",
  expect: ['Cmd/Ctrl+Shift+Z 必须映射到 redo'],
  run: MENU,
});

// ⑩ 复制映射丢失（Cmd/Ctrl+C 不再被接管）
M.mutate({
  name: '⑩ L-01：删除 Cmd/Ctrl+C → copy 映射（剪贴板复制失效）',
  file: 'desktop/help-menu.js',
  from: "  if (lower === 'c') return { action: 'copy', preventDefault: true };",
  to: '  // 变异：copy 映射丢失',
  expect: ['剪贴板快捷键 c 必须被接管'],
  run: MENU,
});

// ⑪ reload 不再限开发态（生产态也接管 Cmd/Ctrl+R）
M.mutate({
  name: '⑪ L-01：reload 去掉 isDev 门禁（生产态也接管 Cmd/Ctrl+R）',
  file: 'desktop/help-menu.js',
  from: "  if (isDev && lower === 'r') return { action: 'reload', preventDefault: true };",
  to: "  if (lower === 'r') return { action: 'reload', preventDefault: true };",
  expect: ['生产态 Cmd/Ctrl+R 不得接管 reload'],
  run: MENU,
});

// ⑫ 开发态 F12 不再触发 DevTools
M.mutate({
  name: '⑫ L-01：开发态 F12 不再映射 toggleDevTools',
  file: 'desktop/help-menu.js',
  from: "  if (lower === 'f12') return isDev ? { action: 'toggleDevTools', preventDefault: true } : null;",
  to: '  if (lower === \'f12\') return null; // 变异：F12 失效',
  expect: ['开发态 F12 必须触发 toggleDevTools'],
  run: MENU,
});

// ⑬ 放大键映射成缩小（Cmd/Ctrl+= 反向缩放）
M.mutate({
  name: '⑬ §6.1：Cmd/Ctrl+= / + 错映射为 zoomOut（放大变缩小）',
  file: 'desktop/help-menu.js',
  from: "  if (key === '=' || key === '+') return { action: 'zoomIn', preventDefault: true };",
  to: "  if (key === '=' || key === '+') return { action: 'zoomOut', preventDefault: true };",
  expect: ['缩放快捷键必须映射'],
  run: MENU,
});

// ⑭ Windows/Linux F11 全屏失效
M.mutate({
  name: '⑭ §6.1：Windows/Linux F11 → toggleFullscreen 映射失效（改成 F10）',
  file: 'desktop/help-menu.js',
  from: "  if (!isMac && key === 'F11' && !input.control && !input.meta && !input.alt && !input.shift) {",
  to: "  if (!isMac && key === 'F10' && !input.control && !input.meta && !input.alt && !input.shift) {",
  expect: ['全屏快捷键必须映射'],
  run: MENU,
});

// ⑮ Cmd/Ctrl+W 关闭窗口映射丢失（原「窗口 → 关闭窗口」菜单已删）
M.mutate({
  name: '⑮ §6.1：删除 Cmd/Ctrl+W → closeWindow 映射（关闭窗口快捷键失效）',
  file: 'desktop/help-menu.js',
  from: "  if (lower === 'w') return { action: 'closeWindow', preventDefault: true };",
  to: '  // 变异：closeWindow 映射丢失',
  expect: ['Cmd/Ctrl+W 必须映射到 closeWindow'],
  run: MENU,
});

// ─────────────────────────────────────────────────────────────────────────────
// desktop/help-menu.js —— M-09 托盘降级退出判定 shouldQuitOnAllClosed（⑯–⑱）
// ─────────────────────────────────────────────────────────────────────────────

// ⑯ 去掉 darwin 早退：macOS 关窗也退出（违背系统惯例）
M.mutate({
  name: '⑯ M-09：shouldQuitOnAllClosed 去掉 darwin 早退（macOS 无托盘时关窗会退出）',
  file: 'desktop/help-menu.js',
  from: [
    "  if (platform === 'darwin') return false;",
    '  return !hasTray;',
  ].join('\n'),
  to: '  return !hasTray; // 变异：darwin 也按 !hasTray 判定',
  expect: ['macOS 关闭全部窗口不得退出'],
  run: MENU,
});

// ⑰ 永远不退出：Windows/Linux 无托盘关窗 → 进程残留（M-09 原缺陷）
M.mutate({
  name: '⑰ M-09：shouldQuitOnAllClosed 恒 false（无托盘关窗后进程残留，原缺陷复现）',
  file: 'desktop/help-menu.js',
  from: [
    "  if (platform === 'darwin') return false;",
    '  return !hasTray;',
  ].join('\n'),
  to: [
    "  if (platform === 'darwin') return false;",
    '  return false; // 变异：永不退出',
  ].join('\n'),
  expect: ['Windows 无托盘关闭全部窗口必须退出'],
  run: MENU,
});

// ⑱ 永远退出：有托盘也退出（托盘常驻能力被破坏）
M.mutate({
  name: '⑱ M-09：shouldQuitOnAllClosed 恒 true（有托盘也退出，破坏托盘驻留）',
  file: 'desktop/help-menu.js',
  from: [
    "  if (platform === 'darwin') return false;",
    '  return !hasTray;',
  ].join('\n'),
  to: [
    "  if (platform === 'darwin') return false;",
    '  return true; // 变异：有托盘也退出',
  ].join('\n'),
  expect: ['有托盘应驻留托盘'],
  run: MENU,
});

// ─────────────────────────────────────────────────────────────────────────────
// desktop/main.js —— 菜单/快捷键/托盘接线（⑲–㉖）
// ─────────────────────────────────────────────────────────────────────────────

// ⑲ v0.14.1：autoHideMenuBar 改回写死的 true（macOS 系统菜单栏里的「帮助」也被自动隐藏）
M.mutate({
  name: '⑲ §6.1/v0.14.1：autoHideMenuBar 改回写死的 true（macOS 系统菜单栏也被隐藏，用户找不到「帮助」）',
  file: 'desktop/main.js',
  from: "    autoHideMenuBar: process.platform !== 'darwin',",
  to: '    autoHideMenuBar: true, // 变异：macOS 也隐藏系统菜单栏',
  expect: ["BrowserWindow 必须 autoHideMenuBar: process.platform !== 'darwin'"],
  run: MENU,
});

// ⑳ v0.14.1：去掉 setMenuBarVisibility(false) 的 darwin 守卫（macOS 也无条件隐藏菜单栏）
M.mutate({
  name: '⑳ §6.1/v0.14.1：去掉 win.setMenuBarVisibility(false) 的 darwin 守卫（macOS 也无条件隐藏系统菜单栏）',
  file: 'desktop/main.js',
  from: "  if (process.platform !== 'darwin') win.setMenuBarVisibility(false);",
  to: '  win.setMenuBarVisibility(false); // 变异：无条件隐藏（macOS 系统菜单栏也被隐藏）',
  expect: ['只有 Windows/Linux 才能调用 win.setMenuBarVisibility(false)'],
  run: MENU,
});

// ㉑ window-all-closed 退回空实现（M-09 原缺陷）
M.mutate({
  name: '㉑ M-09：window-all-closed 退回空实现（无托盘关闭全部窗口不退出）',
  file: 'desktop/main.js',
  from: [
    "  app.on('window-all-closed', () => {",
    '    if (shouldQuitOnAllClosed(process.platform, !!tray && !trayDegraded)) app.quit();',
    '  });',
  ].join('\n'),
  to: [
    "  app.on('window-all-closed', () => {",
    '    // 变异：交给托盘，不退出',
    '  });',
  ].join('\n'),
  expect: ['window-all-closed 必须按 shouldQuitOnAllClosed'],
  run: MENU,
});

// ㉒ buildTray 图标缺失分支：不置降级标志、不写日志
M.mutate({
  name: '㉒ M-09：托盘图标缺失分支不置 trayDegraded、不写 appLog（降级无留痕）',
  file: 'desktop/main.js',
  from: [
    '    trayDegraded = true;',
    "    appLog('托盘图标缺失：关闭窗口将直接退出');",
    '    return;',
  ].join('\n'),
  to: '    return; // 变异：无标志、无日志',
  expect: ['托盘图标缺失分支必须置 trayDegraded=true 并写 appLog'],
  run: MENU,
});

// ㉓ close 处理器忽略托盘/降级判断（无托盘也 preventDefault+hide → 进程幽灵常驻）
M.mutate({
  name: '㉓ M-09：close 处理器去掉托盘判断（!quitting 就 preventDefault+hide）',
  file: 'desktop/main.js',
  from: '    if (!quitting && tray && !trayDegraded) {',
  to: '    if (!quitting) { // 变异：无托盘也拦截关闭',
  expect: ['close 处理器必须只在托盘可用'],
  run: MENU,
});

// ㉔ before-input-event 不再经 shortcutAction 判定（快捷键兜底整体失效）
M.mutate({
  name: '㉔ L-01：before-input-event 的 decision 恒为 null（快捷键兜底不生效）',
  file: 'desktop/main.js',
  from: '    const decision = shortcutAction(input, process.platform, isDev);',
  to: '    const decision = null; // 变异：绕过 shortcutAction',
  expect: ['before-input-event 必须经 shortcutAction(input, process.platform, isDev) 判定'],
  run: MENU,
});

// ㉕ 恢复「编辑」业务顶级菜单（违背 §6.1 只保留帮助）
M.mutate({
  name: '㉕ §6.1：buildMenu 重新加入「编辑」顶级菜单',
  file: 'desktop/main.js',
  from: '  const template = applicationMenuTemplate(process.platform, {',
  to: "  const template = [{ label: '编辑', submenu: [{ role: 'copy', label: '复制' }] }, ...applicationMenuTemplate(process.platform, {",
  expect: ['main.js 不得再构建 文件/编辑/视图/窗口 顶级菜单'],
  run: MENU,
});

// ㉖ 关于弹窗不再显示当前版本（只剩简介/官网）
M.mutate({
  name: '㉖ §6.1：关于弹窗去掉当前版本（app.getVersion()）',
  file: 'desktop/main.js',
  from: '    detail: `版本 v${app.getVersion()}\\n零依赖 DeepSeek-V4 智能体框架\\nhttps://harness.mingdao.ai`,',
  to: '    detail: `零依赖 DeepSeek-V4 智能体框架\\nhttps://harness.mingdao.ai`,',
  expect: ['关于弹窗必须显示当前版本'],
  run: MENU,
});

// ─────────────────────────────────────────────────────────────────────────────
// desktop/electron-builder.yml —— 新静态 import 的打包白名单（㉗）
// ─────────────────────────────────────────────────────────────────────────────

// ㉗ files 白名单漏掉 help-menu.js（打包版主进程 ERR_MODULE_NOT_FOUND）
M.mutate({
  name: '㉗ §6.1：electron-builder.yml files 白名单漏掉 help-menu.js（打包版主进程起不来）',
  file: 'desktop/electron-builder.yml',
  from: [
    '  # v0.14.0：帮助菜单数据/快捷键兜底/托盘降级判定的纯函数层，main.js 顶部静态 import（审计 §6.1 / M-09）。',
    '  - help-menu.js',
  ].join('\n'),
  to: '  # 变异：漏打包 help-menu.js',
  expect: ['electron-builder.yml 的 files 白名单必须包含 help-menu.js'],
  run: MENU,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
