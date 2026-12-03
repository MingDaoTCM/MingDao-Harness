// 命令族：mingdao desktop —— 任意目录启动 Electron 桌面版
// 定位仓库 → 检查 desktop/node_modules 里的 electron → 拉起；缺依赖给出镜像安装指引。
import { spawn } from 'node:child_process';
import { spawnOpts } from '../proc.js';
import fs from 'node:fs';
import path from 'node:path';
import { findRepoRoot } from '../update.js';
import { sanitizeKeepingSgr } from '../ui.js';

// 输出净化（审计 P1，v0.11.0 patch）：命令层要打印的外部内容（模型输出/文件名/远端索引/账本/
// 同步日志/任务正文）不得原样直通终端——OSC 52 可写剪贴板、OSC 0 可改窗口标题、CSI 可清屏伪造界面。
// 统一走 ui.js 的 sanitizeKeepingSgr（只放行 SGR 颜色），非字符串参数原样交给 console.log。
const safeLog = (/** @type {any} */ ...args) => console.log(...args.map((/** @type {any} */ a) => (typeof a === 'string' ? sanitizeKeepingSgr(a) : a)));

export async function handleDesktop(/** @type {any} */ args) {
  const repo = findRepoRoot();
  if (!repo) {
    safeLog('mingdao desktop 需要「仓库安装形态」（npm 全局安装不含桌面壳）。');
    safeLog('  方案一（推荐）：下载三平台安装包（GitHub Releases 或 CI 产物，带自动更新）；');
    safeLog('  方案二：git clone 任一平台仓库后，在仓库目录运行 mingdao desktop。');
    safeLog('  克隆地址：https://gitee.com/MingDaoTCM/MingDao-harness · https://gitcode.com/MingDaoTCM/MingDao-Harness');
    process.exitCode = 1;
    return true;
  }
  const desktopDir = path.join(repo, 'desktop');
  if (!fs.existsSync(path.join(desktopDir, 'main.js'))) {
    safeLog('[错误] 仓库缺少 desktop/ 目录（版本过旧？先运行 mingdao update）。');
    process.exitCode = 1;
    return true;
  }
  const isWin = process.platform === 'win32';
  const localBin = path.join(desktopDir, 'node_modules', '.bin', isWin ? 'electron.cmd' : 'electron');
  if (!fs.existsSync(localBin)) {
    safeLog('[提示] 首次运行需要安装 Electron（约 120MB，仅桌面版构建依赖，运行时仍零依赖）：');
    safeLog(`  cd "${desktopDir}"`);
    safeLog('  npm install');
    safeLog('  国内网络先执行：export ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/（Windows 用 set）');
    process.exitCode = 1;
    return true;
  }
  safeLog('正在启动 MingDao Harness 桌面版…（窗口弹出即成功；托盘常驻，关闭窗口 = 最小化到托盘）');
  const child = spawn(localBin, [desktopDir], { cwd: desktopDir, stdio: 'ignore', detached: true, ...spawnOpts({ detached: true }) });
  child.on('error', (err) => {
    safeLog('[错误] 启动 Electron 失败：' + (err?.message || err));
    process.exitCode = 1;
  });
  child.unref(); // CLI 退出后应用继续运行
  return true;
}
