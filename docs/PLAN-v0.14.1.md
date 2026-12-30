# v0.14.1 范围与状态 —— 用户反馈两项 hotfix（macOS 重启安装 + 帮助入口）

> 依据：用户 2026-12-30 反馈（1. macOS 桌面版更新点「立即重启安装」不重启不安装，Linux/Windows 正常；2. 菜单帮助 5 项隐藏在哪里，界面找不到）
> 性质：**patch（紧急修复）**；不改 `packs/`、配置 schema、协议字段
> 状态：**已实现；v0.14.1 tag 未发布（Desktop `mutate(3)` test-only 锚点失败 → publish skipped，无任何产物），内容由 v0.14.2 首发**（门禁/发布实测见 `RELEASE-NOTES-0.14.2.md` 与状态记录）

## 1. 问题与处置

| # | 用户反馈 | 根因 | 处置 | 状态 |
| --- | --- | --- | --- | --- |
| 1 | macOS 桌面版「立即重启安装」不重启不安装（本机 `~/.mingdao/logs/desktop.log` 循环下载 0.14.0；Linux/Windows 正常） | v0.13.2 M-05(a) 入口置 `autoInstallOnAppQuit=false` → `MacUpdater` 下载完成时不拉包；用户确认时旧代码按 `confirmed` 改回 `true` → `MacUpdater.quitAndInstall()` 的 `!autoInstallOnAppQuit → checkForUpdates()` 分支不成立 → 空转 | `update-verify.js` 新增 `autoInstallOnAppQuitForConfirm(state, platform)`（macOS 恒 false；Win/Linux 沿用状态机）；`main.js` 确认分支改用；M-05(a) 入口/验签/拒绝/取消不变 | ✅ 修 |
| 2 | 帮助 5 项（官网/检查更新/文档/问题反馈/关于）界面找不到 | 用户实际停留在 v0.13.2（因 #1 未升上 v0.14.0）；且 v0.14.0 在桌面壳隐藏了 Web `?` 按钮，唯一入口是系统菜单栏原生「帮助」（系统自动隐藏菜单栏/只看窗口时找不到）；桌面壳内「检查更新」仅 Web/CLI 文案 | 桌面壳恢复顶栏 `?` 帮助入口（5 项与原生一致并保留原生菜单）；桌面壳内检查更新走主进程真实流程（preload `checkForUpdates` → IPC `mdh:check-updates`，受信校验）；`autoHideMenuBar`/`setMenuBarVisibility` 仅 Win/Linux | ✅ 修 |

## 2. 影响面

- `desktop/update-verify.js`、`desktop/main.js`、`desktop/preload.cjs`、`src/web/app.js`、`src/web/index.html`
- 测试：`test/desktop-update-guard.js`、`test/desktop-menu-help.js`、`test/prompt-enhance.js`、`test/desktop-origin-ipc.js`、`test/desktop-file-actions.js`；变异 `batch138`/`batch139` 新增，`batch125`/`batch133`/`batch134` 重锚
- **不改**：`packs/**`、配置 schema、协议字段、命令/参数、数据结构
- 顺带 test-only：`test/app-cost-breakdown.js` ⑧ 冻结 `Date.now` 到 OFFPEAK，修高峰时段（北京时间 9–12/14–18 点）token 价 2× 导致的时段 flaky（不改产品计价）

## 3. 升级注意

- **macOS v0.13.2 / v0.14.0 用户必须先手动安装 v0.14.2 一次**（旧版 updater 自身带缺陷，应用内更新到 v0.14.2 仍会空转）；之后从 v0.14.2 起自动更新恢复正常。
- Windows / Linux：应用内更新照常。

## 4. 未做 / 未验证

- 真实 macOS Squirrel 真机升级（行为级夹具 + 发布后真机确认）；真机 Windows/Linux/UOS 回归。
- v0.14.0 计划中推后的项（M-08 结构拆分、Playwright e2e、live 契约扩展、npm OIDC/tag 签名等）不变，见 `docs/PLAN-v0.14.0.md`。
