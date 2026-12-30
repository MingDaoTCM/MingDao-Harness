// 批百三十八（v0.14.1）：macOS「立即重启安装」不重启不安装修复的变异守卫。
//
// 背景：electron-updater 6.8.12 `MacUpdater` 下载完成时仅在 `autoInstallOnAppQuit=true` 才让
//   Squirrel.Mac 从本地代理拉包；M-05(a) 在 update-downloaded 入口置 false（验签前不得安装）。
//   用户点「立即重启安装」时 v0.14.0 按 confirmed 把它置回 true → `quitAndInstall()` 里
//   `if (!autoInstallOnAppQuit) nativeUpdater.checkForUpdates()` 不触发 → 注册完监听后空转。
//   修：`autoInstallOnAppQuitForConfirm(state, platform)` 在 macOS 确认时保持 false，让 quitAndInstall
//   走 `!autoInstallOnAppQuit → checkForUpdates()` 分支拉**已验签**包；win/linux 仍 confirmed→true。
//
// 目标（每条把一处改回缺陷，`test/desktop-update-guard.js` 必须当场红）：
//   · 纯函数平台矩阵（⑬-a）：darwin 分支删掉 / 改成 ForState / 改成 true / 条件取反；
//     非 darwin 恒 false / 放行 verified / 恒 true；默认平台改成 darwin；autoInstallOnAppQuitForState 恒 false；
//   · main.js 源码绊线（⑫/⑬-b）：确认分支改回 ForState（复现 v0.14.0 空转）/ 漏传 process.platform /
//     硬编码 'win32' / import 去掉 autoInstallOnAppQuitForConfirm；
//   · 行为级回归（⑬-c）在 HEAD 上另行跑通：重现旧 bug（拉包 0 / 安装 0）与修复后（拉包 1 / 安装 1）。
//
// 用法：node test/mutate/batch138-mac-restart.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const GUARD = () => M.suite('test/desktop-update-guard.js');

// ─────────────────────────────────────────────────────────────────────────────
// A · autoInstallOnAppQuitForConfirm：平台判定矩阵（update-verify.js 纯函数）
// ─────────────────────────────────────────────────────────────────────────────

// ① 删掉 darwin 分支（macOS 确认按状态机 → true → quitAndInstall 空转，退回 v0.14.0 缺陷）
M.mutate({
  name: '① autoInstallOnAppQuitForConfirm 删掉 darwin 分支（macOS 确认时 confirmed → true，空转 bug 复现）',
  file: 'desktop/update-verify.js',
  from: "  if (platform === 'darwin') return false;\n",
  to: '',
  expect: ['macOS 确认时 autoInstallOnAppQuit 必须保持 false'],
  run: GUARD,
});

// ② darwin 分支改成 autoInstallOnAppQuitForState(state)（macOS 确认 → true）
M.mutate({
  name: '② autoInstallOnAppQuitForConfirm 的 darwin 分支改成 autoInstallOnAppQuitForState(state)',
  file: 'desktop/update-verify.js',
  from: "  if (platform === 'darwin') return false;",
  to: '  if (platform === \'darwin\') return autoInstallOnAppQuitForState(state);',
  expect: ['macOS 确认时 autoInstallOnAppQuit 必须保持 false'],
  run: GUARD,
});

// ③ darwin 分支恒 true（macOS 上非 confirmed 状态也允许退出时安装）
M.mutate({
  name: '③ autoInstallOnAppQuitForConfirm 的 darwin 分支改成恒 true（macOS 非 confirmed 也放行）',
  file: 'desktop/update-verify.js',
  from: "  if (platform === 'darwin') return false;",
  to: "  if (platform === 'darwin') return true;",
  expect: ['macOS 确认时 autoInstallOnAppQuit 必须保持 false'],
  run: GUARD,
});

// ④ 非 darwin 恒 false（Windows/Linux 确认时不再置 true → 与状态机/win·linux 行为不符）
M.mutate({
  name: '④ autoInstallOnAppQuitForConfirm 非 darwin 分支恒 false（win/linux 确认时不再按状态机置 true）',
  file: 'desktop/update-verify.js',
  from: '  return autoInstallOnAppQuitForState(state);',
  to: '  return false;',
  expect: ['Windows 确认时仍按状态机置 true'],
  run: GUARD,
});

// ⑤ 非 darwin 放行 verified（验签通过但用户未确认也允许退出时安装 → M-05(a) 语义被放宽）
M.mutate({
  name: "⑤ autoInstallOnAppQuitForConfirm 非 darwin 放行 verified（state === 'confirmed' || state === 'verified'）",
  file: 'desktop/update-verify.js',
  from: '  return autoInstallOnAppQuitForState(state);',
  to: "  return state === 'confirmed' || state === 'verified';",
  expect: ['非 confirmed 状态'],
  run: GUARD,
});

// ⑥ 非 darwin 恒 true（未知/空状态也允许退出时安装 → 不再 fail-closed）
M.mutate({
  name: '⑥ autoInstallOnAppQuitForConfirm 非 darwin 分支恒 true（未知/空状态也放行，不再 fail-closed）',
  file: 'desktop/update-verify.js',
  from: '  return autoInstallOnAppQuitForState(state);',
  to: '  return true;',
  expect: ['非 confirmed 状态'],
  run: GUARD,
});

// ⑦ 默认平台改成 darwin（不传 platform 时 confirmed → false，破坏 win/linux 默认行为）
M.mutate({
  name: "⑦ autoInstallOnAppQuitForConfirm 的默认平台改成 'darwin'（不传 platform 默认按 macOS 处理）",
  file: 'desktop/update-verify.js',
  from: "export function autoInstallOnAppQuitForConfirm(state, platform = 'win32') {",
  to: "export function autoInstallOnAppQuitForConfirm(state, platform = 'darwin') {",
  expect: ['不传 platform 默认按非 macOS 处理'],
  run: GUARD,
});

// ⑧ 条件取反（platform !== 'darwin'）→ 平台矩阵整体翻转（macOS 置 true、win/linux 置 false）
M.mutate({
  name: "⑧ autoInstallOnAppQuitForConfirm 条件取反（platform === 'darwin' → platform !== 'darwin'）",
  file: 'desktop/update-verify.js',
  from: "  if (platform === 'darwin') return false;",
  to: "  if (platform !== 'darwin') return false;",
  expect: ['macOS 确认时 autoInstallOnAppQuit 必须保持 false'],
  run: GUARD,
});

// ⑨ 状态机本身被放宽/收紧（autoInstallOnAppQuitForState 恒 false → M-05(a) 的 confirmed → true 语义丢失）
M.mutate({
  name: '⑨ autoInstallOnAppQuitForState 恒 false（状态机不变性被破坏：confirmed 也不再允许退出时安装）',
  file: 'desktop/update-verify.js',
  from: "  return state === 'confirmed';",
  to: '  return false;',
  expect: ['只有 confirmed（用户已确认）才允许退出时安装'],
  run: GUARD,
});

// ─────────────────────────────────────────────────────────────────────────────
// B · main.js 确认分支接线（源码绊线 + 行为级回归的接线前提）
// ─────────────────────────────────────────────────────────────────────────────

// ⑩ 确认分支改回 ForState（复现 v0.14.0：macOS 确认 → true → quitAndInstall 空转）
M.mutate({
  name: '⑩ 确认分支改回 autoInstallOnAppQuitForState(installGateState)（复现 v0.14.0 macOS 空转 bug）',
  file: 'desktop/main.js',
  from: "            installGateState = nextUpdateInstallState(installGateState, 'confirm');\n            autoUpdater.autoInstallOnAppQuit = autoInstallOnAppQuitForConfirm(installGateState, process.platform);",
  to: "            installGateState = nextUpdateInstallState(installGateState, 'confirm');\n            autoUpdater.autoInstallOnAppQuit = autoInstallOnAppQuitForState(installGateState);",
  expect: ['confirm 之后必须按平台判定 autoInstallOnAppQuitForConfirm'],
  run: GUARD,
});

// ⑪ 确认分支漏传 process.platform（默认 win32 → macOS 确认置 true → 空转）
M.mutate({
  name: '⑪ 确认分支漏传 process.platform（autoInstallOnAppQuitForConfirm(installGateState) 默认 win32 → macOS 置 true）',
  file: 'desktop/main.js',
  from: '            autoUpdater.autoInstallOnAppQuit = autoInstallOnAppQuitForConfirm(installGateState, process.platform);',
  to: '            autoUpdater.autoInstallOnAppQuit = autoInstallOnAppQuitForConfirm(installGateState);',
  expect: ['confirm 之后必须按平台判定 autoInstallOnAppQuitForConfirm'],
  run: GUARD,
});

// ⑫ 确认分支硬编码 'win32'（macOS 上仍按 win 分支置 true → 空转）
M.mutate({
  name: "⑫ 确认分支硬编码 'win32'（macOS 仍走非 darwin 分支置 true → 空转）",
  file: 'desktop/main.js',
  from: '            autoUpdater.autoInstallOnAppQuit = autoInstallOnAppQuitForConfirm(installGateState, process.platform);',
  to: "            autoUpdater.autoInstallOnAppQuit = autoInstallOnAppQuitForConfirm(installGateState, 'win32');",
  expect: ['confirm 之后必须按平台判定 autoInstallOnAppQuitForConfirm'],
  run: GUARD,
});

// ⑬ import 去掉 autoInstallOnAppQuitForConfirm（保留使用处 → 运行期 ReferenceError；静态绊线必须红）
M.mutate({
  name: '⑬ main.js 的 import 去掉 autoInstallOnAppQuitForConfirm（使用处仍在 → 运行期 ReferenceError）',
  file: 'desktop/main.js',
  from: 'import { autoInstallOnAppQuitForConfirm, autoInstallOnAppQuitForState, ',
  to: 'import { autoInstallOnAppQuitForState, ',
  expect: ['必须从 ./update-verify.js 导入 autoInstallOnAppQuitForConfirm'],
  run: GUARD,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
