// 批一百三十九（v0.14.1：用户反馈「界面找不到帮助」——桌面壳帮助入口可见 / 帮助 5 项与原生一致 /
// 桌面「检查更新」走主进程真实 IPC / 菜单栏按平台条件）。
//
// 目标：把 v0.14.1 的修复逐个改回缺陷或改坏契约，以下任一被测套件必须**当场红**，且失败输出里
// 出现对应 `expect` 关键词（关键词 = 断言原文片段，防止"红是红了，但不是你改坏的那条"）：
//   · test/prompt-enhance.js        —— 桌面壳也显示 #helpBtn（hb.hidden=false）/ helpShowUpdateInfo 与
//                                      #updateBtn 的桌面 checkForUpdates 分支 / 帮助 5 项与原生 HELP_MENU_ITEMS 一致；
//   · test/desktop-menu-help.js     —— autoHideMenuBar 按平台条件、setMenuBarVisibility 仅 Win/Linux、
//                                      mdh:check-updates 注册/受信校验/无参数/触发 checkUpdatesFromMenu、
//                                      preload checkForUpdates 通道、桌面壳帮助入口可见；
//   · test/desktop-origin-ipc.js    —— 行为级加载 preload：暴露面四键白名单 + checkForUpdates 无参走 mdh:check-updates。
//
// 覆盖（17 条）：
//   · src/web/app.js（7）：桌面壳重新隐藏 / 删掉 hb.hidden=false / helpShowUpdateInfo 桌面分支删除、条件取反、
//     不再 await checkForUpdates / #updateBtn 桌面分支删除、调用错误方法 openExternal；
//   · desktop/preload.cjs（2）：checkForUpdates 通道改错（mdh:pick-directory）、删除暴露键；
//   · desktop/main.js（6）：删 mdh:check-updates 注册、去掉 isTrustedIpcSender 校验、不触发 checkUpdatesFromMenu、
//     autoHideMenuBar 改回 true / 改 false、setMenuBarVisibility 去掉 darwin 守卫（无条件隐藏）；
//   · src/web/index.html（1）：帮助菜单删掉「文档（Gitee）」项（5 项顺序/完整性破坏）；
//   · desktop/help-menu.js（1）：原生 5 项顺序互换（Web 与原生一致性断言必须抓到）。
//
// 用法：node test/mutate/batch139-help-menu.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const PE = () => M.suite('test/prompt-enhance.js');
const MENU = () => M.suite('test/desktop-menu-help.js');
const ORIGIN = () => M.suite('test/desktop-origin-ipc.js');

// ─────────────────────────────────────────────────────────────────────────────
// src/web/app.js —— 桌面壳帮助入口可见 + 桌面检查更新分支（①–⑦）
// ─────────────────────────────────────────────────────────────────────────────

// ① 桌面壳重新隐藏 #helpBtn（v0.14.1 用户反馈「界面找不到帮助」的复现）
M.mutate({
  name: '① v0.14.1：桌面壳重新隐藏 Web 帮助按钮（hb.hidden = true，复现界面找不到帮助）',
  file: 'src/web/app.js',
  from: '    hb.hidden = false;\n',
  to: '    try { if (window.__MDH_DESKTOP__ && window.__MDH_DESKTOP__.isDesktop === true) hb.hidden = true; } catch {} // 变异：桌面壳隐藏帮助\n',
  expect: ['桌面壳也必须显示 Web 帮助按钮'],
  run: PE,
});

// ② 删掉显式 hb.hidden = false（不再保证桌面壳显示帮助入口）
M.mutate({
  name: '② v0.14.1：删除 hb.hidden = false（不再显式保证桌面壳显示帮助入口）',
  file: 'src/web/app.js',
  from: '    hb.hidden = false;\n',
  to: '    // 变异：不显式显示帮助按钮\n',
  expect: ['桌面壳也必须显示 Web 帮助按钮'],
  run: PE,
});

// ③ helpShowUpdateInfo 删掉桌面壳分支（桌面点「检查更新」又弹 Web/CLI 提示）
M.mutate({
  name: '③ v0.14.1：helpShowUpdateInfo 删除桌面壳分支（桌面点检查更新只弹 Web/CLI 提示）',
  file: 'src/web/app.js',
  from: [
    '  const d = window.__MDH_DESKTOP__;',
    "  if (d && d.isDesktop === true && typeof d.checkForUpdates === 'function') {",
    "    try { await d.checkForUpdates(); } catch (e) { uiAlert('检查更新失败：' + String((e && /** @type {any} */ (e).message) || e || '未知原因')); }",
    '    return;',
    '  }',
  ].join('\n'),
  to: '  // 变异：删除桌面壳检查更新分支（直接落到 Web/CLI 提示）',
  expect: ['helpShowUpdateInfo 桌面壳分支必须读取 window.__MDH_DESKTOP__'],
  run: PE,
});

// ④ helpShowUpdateInfo 桌面分支条件取反（真实桌面壳反而不走 IPC）
M.mutate({
  name: '④ v0.14.1：helpShowUpdateInfo 桌面分支条件取反（typeof checkForUpdates !== function）',
  file: 'src/web/app.js',
  from: [
    "  if (d && d.isDesktop === true && typeof d.checkForUpdates === 'function') {",
    "    try { await d.checkForUpdates(); } catch (e) { uiAlert('检查更新失败：' + String((e && /** @type {any} */ (e).message) || e || '未知原因')); }",
  ].join('\n'),
  to: [
    "  if (d && d.isDesktop === true && typeof d.checkForUpdates !== 'function') {",
    "    try { await d.checkForUpdates(); } catch (e) { uiAlert('检查更新失败：' + String((e && /** @type {any} */ (e).message) || e || '未知原因')); }",
  ].join('\n'),
  expect: ['helpShowUpdateInfo 桌面壳分支条件必须是'],
  run: PE,
});

// ⑤ helpShowUpdateInfo 桌面分支不再 await d.checkForUpdates()（点了没反应）
M.mutate({
  name: '⑤ v0.14.1：helpShowUpdateInfo 桌面分支不再 await d.checkForUpdates()（点了没反应）',
  file: 'src/web/app.js',
  from: "    try { await d.checkForUpdates(); } catch (e) { uiAlert('检查更新失败：' + String((e && /** @type {any} */ (e).message) || e || '未知原因')); }",
  to: "    try { await Promise.resolve(); } catch (e) { uiAlert('检查更新失败：' + String((e && /** @type {any} */ (e).message) || e || '未知原因')); } // 变异：不触发检查更新",
  expect: ['helpShowUpdateInfo 桌面壳分支必须 await d.checkForUpdates()'],
  run: PE,
});

// ⑥ #updateBtn 删掉桌面分支（顶栏 ⤓ 在桌面壳只弹 Web/CLI 提示）
M.mutate({
  name: '⑥ v0.14.1：#updateBtn 删除桌面分支（顶栏 ⤓ 在桌面壳只弹 Web/CLI 提示）',
  file: 'src/web/app.js',
  from: "  if (d && d.isDesktop === true && typeof d.checkForUpdates === 'function') { Promise.resolve(d.checkForUpdates()).catch(()=>{}); return; }\n",
  to: '  // 变异：删除 #updateBtn 桌面分支（直接落到 Web/CLI 提示）\n',
  expect: ['#updateBtn 桌面壳内必须调用 d.checkForUpdates()'],
  run: PE,
});

// ⑦ #updateBtn 调用了不存在的方法（d.openExternal）而不是 d.checkForUpdates()
M.mutate({
  name: '⑦ v0.14.1：#updateBtn 桌面分支调错方法（d.openExternal 而非 d.checkForUpdates）',
  file: 'src/web/app.js',
  from: 'Promise.resolve(d.checkForUpdates()).catch(()=>{});',
  to: 'Promise.resolve(d.openExternal()).catch(()=>{});',
  expect: ['#updateBtn 桌面壳内必须调用 d.checkForUpdates()'],
  run: PE,
});

// ─────────────────────────────────────────────────────────────────────────────
// desktop/preload.cjs —— checkForUpdates 暴露面与通道（⑧–⑨）
// ─────────────────────────────────────────────────────────────────────────────

// ⑧ checkForUpdates 通道改错为 mdh:pick-directory（桌面检查更新会弹出目录选择器）
M.mutate({
  name: '⑧ v0.14.1：preload checkForUpdates 通道改错为 mdh:pick-directory（弹目录选择器而非检查更新）',
  file: 'desktop/preload.cjs',
  from: "  checkForUpdates: () => ipcRenderer.invoke('mdh:check-updates'),",
  to: "  checkForUpdates: () => ipcRenderer.invoke('mdh:pick-directory'),",
  expect: ['checkForUpdates 必须走 mdh:check-updates 通道且不携带参数'],
  run: ORIGIN,
});

// ⑨ 删除 checkForUpdates 暴露键（白名单从 4 键退回 3 键，渲染层拿不到检查更新能力）
M.mutate({
  name: '⑨ v0.14.1：删除 preload 的 checkForUpdates 暴露键（白名单 4→3 键）',
  file: 'desktop/preload.cjs',
  from: "  checkForUpdates: () => ipcRenderer.invoke('mdh:check-updates'),\n",
  to: '  // 变异：删除 checkForUpdates 暴露键\n',
  expect: ['暴露面必须只有四个白名单键'],
  run: ORIGIN,
});

// ─────────────────────────────────────────────────────────────────────────────
// desktop/main.js —— mdh:check-updates 接线 + 菜单栏平台条件（⑩–⑮）
// ─────────────────────────────────────────────────────────────────────────────

// ⑩ 删除 mdh:check-updates 注册（渲染层 invoke 无 handler，检查更新无响应）
M.mutate({
  name: '⑩ v0.14.1：删除 mdh:check-updates handler 注册（桌面壳检查更新无响应）',
  file: 'desktop/main.js',
  from: [
    "  ipcMain.removeHandler('mdh:check-updates');",
    "  ipcMain.handle('mdh:check-updates', async (evt) => {",
    '    if (!isTrustedIpcSender(evt, { allowedOrigin, mainWindow: win })) {',
    "      appLog('[ipc] 拒绝非受信 IPC 来源 channel=mdh:check-updates');",
    "      return { ok: false, error: '拒绝：非受信来源' };",
    '    }',
    '    void checkUpdatesFromMenu();',
    '    return { ok: true };',
    '  });',
  ].join('\n'),
  to: '  // 变异：删除 mdh:check-updates 注册（桌面壳检查更新无响应）',
  expect: ['main.js 必须注册 mdh:check-updates'],
  run: MENU,
});

// ⑪ handler 去掉 isTrustedIpcSender 发送方校验（任意帧/来源都能触发主进程检查更新）
M.mutate({
  name: '⑪ v0.14.1：mdh:check-updates handler 去掉 isTrustedIpcSender 校验（非受信来源也能触发）',
  file: 'desktop/main.js',
  from: [
    "  ipcMain.handle('mdh:check-updates', async (evt) => {",
    '    if (!isTrustedIpcSender(evt, { allowedOrigin, mainWindow: win })) {',
  ].join('\n'),
  to: [
    "  ipcMain.handle('mdh:check-updates', async (evt) => {",
    '    if (false) { // 变异：去掉发送方校验',
  ].join('\n'),
  expect: ['mdh:check-updates handler 必须先用 isTrustedIpcSender'],
  run: MENU,
});

// ⑫ handler 不调用 checkUpdatesFromMenu()（通过校验也什么都不做）
M.mutate({
  name: '⑫ v0.14.1：mdh:check-updates handler 不触发 checkUpdatesFromMenu()（通过校验也空转）',
  file: 'desktop/main.js',
  from: ['    void checkUpdatesFromMenu();', '    return { ok: true };'].join('\n'),
  to: ['    // 变异：不触发检查更新', '    return { ok: true };'].join('\n'),
  expect: ['mdh:check-updates 必须在校验通过后才触发 checkUpdatesFromMenu()'],
  run: MENU,
});

// ⑬ autoHideMenuBar 改回写死的 true（macOS 系统菜单栏也被自动隐藏，用户找不到「帮助」）
M.mutate({
  name: '⑬ v0.14.1：autoHideMenuBar 改回写死的 true（macOS 系统菜单栏也被隐藏）',
  file: 'desktop/main.js',
  from: "    autoHideMenuBar: process.platform !== 'darwin',",
  to: '    autoHideMenuBar: true, // 变异：写死 true（macOS 也隐藏）',
  expect: ["BrowserWindow 必须 autoHideMenuBar: process.platform !== 'darwin'"],
  run: MENU,
});

// ⑭ setMenuBarVisibility 去掉 darwin 守卫（macOS 也无条件隐藏菜单栏）
M.mutate({
  name: '⑭ v0.14.1：setMenuBarVisibility(false) 去掉 darwin 守卫（macOS 也无条件隐藏系统菜单栏）',
  file: 'desktop/main.js',
  from: "  if (process.platform !== 'darwin') win.setMenuBarVisibility(false);",
  to: '  win.setMenuBarVisibility(false); // 变异：无条件隐藏（macOS 系统菜单栏也被隐藏）',
  expect: ['只有 Windows/Linux 才能调用 win.setMenuBarVisibility(false)'],
  run: MENU,
});

// ⑮ autoHideMenuBar 改回写死的 false（Windows/Linux 菜单栏常驻，原「默认隐藏、Alt 唤出」缺失）
M.mutate({
  name: '⑮ v0.14.1：autoHideMenuBar 改回写死的 false（Win/Linux 菜单栏常驻，失去 Alt 唤出默认隐藏）',
  file: 'desktop/main.js',
  from: "    autoHideMenuBar: process.platform !== 'darwin',",
  to: '    autoHideMenuBar: false, // 变异：写死 false（Win/Linux 菜单栏常驻）',
  expect: ["BrowserWindow 必须 autoHideMenuBar: process.platform !== 'darwin'"],
  run: MENU,
});

// ─────────────────────────────────────────────────────────────────────────────
// 帮助菜单两处入口：Web 5 项完整性 + 与原生 HELP_MENU_ITEMS 一致性（⑯–⑰）
// ─────────────────────────────────────────────────────────────────────────────

// ⑯ index.html 帮助菜单删掉「文档（Gitee）」项（Web 帮助菜单不再 5 项完整）
M.mutate({
  name: '⑯ v0.14.1：Web 帮助菜单删掉「文档（Gitee）」项（5 项完整性被破坏）',
  file: 'src/web/index.html',
  from: '  <a class="hdr-more-item" role="menuitem" href="https://gitee.com/MingDaoTCM/MingDao-harness" target="_blank" rel="noopener noreferrer" data-help-act="docs">文档（Gitee）<span class="hmi-k" aria-hidden="true">↗</span></a>\n',
  to: '  <!-- 变异：删除文档（Gitee）项 -->\n',
  expect: ['帮助菜单 5 项顺序必须为'],
  run: PE,
});

// ⑰ 原生 HELP_MENU_ITEMS 前两项顺序互换（与 Web 帮助菜单顺序不再一一对应）
M.mutate({
  name: '⑰ v0.14.1：原生 HELP_MENU_ITEMS「官网」与「检查更新」顺序互换（与 Web 帮助菜单不再一致）',
  file: 'desktop/help-menu.js',
  from: [
    "  Object.freeze({ key: 'official', label: '官网', url: 'https://harness.mingdao.ai' }),",
    "  Object.freeze({ key: 'checkUpdates', label: '检查更新' }),",
  ].join('\n'),
  to: [
    "  Object.freeze({ key: 'checkUpdates', label: '检查更新' }),",
    "  Object.freeze({ key: 'official', label: '官网', url: 'https://harness.mingdao.ai' }),",
  ].join('\n'),
  expect: ['必须与原生 HELP_MENU_ITEMS keys'],
  run: PE,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
