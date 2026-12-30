# MingDao Harness v0.14.1 发布说明

> 状态：**未发布**（tag `v0.14.1` 存在但无任何产物；内容由 v0.14.2 首发，见 `RELEASE-NOTES-0.14.2.md`）
> 主题：**用户反馈两项修复：macOS 桌面版「立即重启安装」空转 + 帮助 5 项界面找不到**
> 性质：**patch（紧急修复）**——无新配置/协议/数据结构，不改 packs；仅缺陷修复 + 测试/文档同步
> 依据：用户 2026-12-30 反馈 + 本机 `~/.mingdao/logs/desktop.log` 证据
> 分诊：`docs/PLAN-v0.14.1.md`

---

## 0. 升级前必读（macOS 旧版本用户请手动装一次）

**v0.13.2 / v0.14.0 的 macOS 版自身带着「点『立即重启安装』不退出、不安装」的缺陷**（v0.13.2 引入）。
因此：

- **macOS 上仍停留在 v0.13.2 或 v0.14.0 的用户，无法通过应用内更新安装到 v0.14.1**——旧版本里的 updater 代码就是坏的。
  请**手动下载 v0.14.1 的 dmg**（官网 https://harness.mingdao.ai 或 Release），覆盖安装一次即可；配置、会话、工作空间都在 `~/.mingdao`，不会丢。
- **装到 v0.14.1 之后**，后续版本的「立即重启安装」恢复正常（本版修复）。Windows / Linux 用户不受影响，应用内更新照常。
- 本版不修改数据格式、配置 schema 与命令行参数；回退到 v0.14.0 也不会损坏既有数据（但不含这两项修复）。

## 1. 修复：macOS 桌面版更新点「立即重启安装」不重启不安装（Linux / Windows 正常）

- **现象（用户日志）**：`stage=verify 签名有效` → `stage=install 用户确认安装更新，退出并安装（0.14.0）` → 约 26 秒后又 `自动更新检查启动` → 再次发现 0.14.0 → 循环；应用不退出、版本不更新。
- **根因**：v0.13.2 审计 M-05(a) 的安全修复在 `update-downloaded` 入口立刻置 `autoInstallOnAppQuit=false`（防止验签 await 期间退出装未验签包）。electron-updater 的 `MacUpdater` 只有在 `autoInstallOnAppQuit=true` 时才会在下载完成时让 Squirrel.Mac 从本地代理拉包；而用户确认后旧代码把该值按 `confirmed` 改回 `true`，`MacUpdater.quitAndInstall()` 里「仅当 `!autoInstallOnAppQuit` 才调用 `nativeUpdater.checkForUpdates()`」这一分支因此不成立 → 注册完监听后空转，既不退出也不安装。Windows/Linux 的 `BaseUpdater.quitAndInstall()` 直接 `install()+app.quit()`，不看该值，所以正常。
- **修复**：`desktop/update-verify.js` 新增平台感知纯函数 `autoInstallOnAppQuitForConfirm(state, platform)`——macOS 恒 `false`（让 `quitAndInstall()` 触发 Squirrel 拉取**已验签**包 → 原生 `quitAndInstall` 真正退出安装并重启）；Windows/Linux 沿用状态机（`confirmed → true`）。`desktop/main.js` 确认分支改用它。**M-05(a) 安全语义不变**：入口/验签/拒绝/取消仍用 `autoInstallOnAppQuitForState`，确认前不拉包、不安装。
- **回归测试**：`test/desktop-update-guard.js` 新增 ⑬——含**真实 electron-updater `MacUpdater` 行为级夹具**：重现 v0.14.0 旧 bug 的空转（不拉包、不退出），并验证修复后「确认前不拉包 → 确认时拉取本地代理包、字节一致 → 原生 quitAndInstall 恰好 1 次」。变异批 `batch138` 覆盖平台矩阵/确认分支/导入；`batch125 ⑦` 重锚到新确认分支。

## 2. 修复：帮助 5 项（官网 / 检查更新 / 文档 / 问题反馈 / 关于）界面找不到

- **现状**：v0.14.0 把 Web 顶栏 `?` 帮助按钮在**桌面壳里隐藏**（原设计依赖 macOS 系统菜单栏的原生「帮助」；若系统开启「自动隐藏菜单栏」或用户只看窗口内，就完全找不到入口）；桌面壳内帮助菜单与顶栏 `⤓` 的「检查更新」也只给 Web/CLI 文案，点起来不像桌面功能。
- **修复**：
  - 桌面壳**也显示**顶栏 `?` 帮助入口（与浏览器端一致；5 项与原生「帮助」菜单同序：官网 / 检查更新 / 文档（Gitee）/ 问题反馈 / 关于 MingDao Harness）；macOS 系统菜单栏的原生「帮助」菜单保留，两处并存。
  - 桌面壳内帮助菜单的「检查更新」（以及顶栏 `⤓`）**真正触发主进程检查更新**（同一 `checkUpdatesFromMenu()` 流程，结果走原生对话框）：新增最小 preload 能力 `checkForUpdates()` → IPC `mdh:check-updates`（主进程校验必须是主窗口主框架 + 精确受信 origin；无参数、无敏感返回）。外链经 `setWindowOpenHandler` → 系统浏览器打开（既有围栏）。
  - `autoHideMenuBar` / `win.setMenuBarVisibility(false)` 改为**仅 Windows/Linux**（`process.platform !== 'darwin'`）：macOS 系统全局菜单栏（appMenu + 帮助）永不隐藏；Windows/Linux 仍默认隐藏、Alt 唤出「帮助」。
- **回归测试**：`test/prompt-enhance.js`、`test/desktop-menu-help.js` 更新旧契约（原「桌面壳必须隐藏帮助按钮」→ 新「桌面壳也显示」），新增 5 项与原生 `HELP_MENU_ITEMS` 一致性、`mdh:check-updates` 受信校验与触发、菜单栏平台条件断言；`test/desktop-origin-ipc.js` / `test/desktop-file-actions.js` 的 preload 白名单 3→4 键；变异批 `batch139` 覆盖帮助可见性/桌面检查更新 IPC/菜单栏平台条件；`batch133 ⑲⑳`、`batch134 ㉔` 重锚。

## 3. 门禁（本机 + CI 实测）

- typecheck 0 / typecheck:strict 0 / doc-lint ✓ / preflight ✓ / smoke ✓ / run-all **126/126** / 视觉门禁 **108/108**
- **CI 实测**（run `52656776596` @ `1bf9f3b`，attempt 1）：六腿全绿 **33m37s**（ubuntu20 33m29 / ubuntu24 26m04 / windows 23m06 / ubuntu18 20m36 / ubuntu22 20m14 / **macOS 14m33**）；dependency-audit ✓；`visual` 4 组合 / 20 屏 / **108/108** ✓（attempt 1，1m11s）；Windows shard3 **32 批全过**；新批 `batch138` 13/13（ubuntu22）、`batch139` 17/17（macOS/ubuntu18）；Linux 三腿 38 套件步 ✓；**coverage 76.1%**（29294/38504 code-lines；基线 74.8%，**+1.3pp**）· all-lines 53% · functions 82.9%。
- **本机全量变异**：**1652 条 / 127 批，4/4 片全中**（shard0 31 批、shard1 32、shard2 32、shard3 32；零逃逸 / 零跳过）。
- 变异 **1622 → 1652 条 / 127 批**（新增 `batch138` 13 条、`batch139` 17 条；`batch125`/`batch133`/`batch134` 重锚；`mutate:shard` 4/4 片全中）
- run-all 套件数不变（**126**）：回归断言并入既有 `desktop-update-guard` / `desktop-menu-help` / `prompt-enhance` / `desktop-origin-ipc` / `desktop-file-actions`，未新增套件文件。
- **测试时段 flaky 修复（test-only）**：`test/app-cost-breakdown.js` ⑧ 用 `handleApp`（其 `requestStartAt=Date.now()`）却按 OFFPEAK（空闲时段）算 token 期望；北京时间工作日 09:00–12:00 / 14:00–18:00 是高峰（2× 价）→ 白天跑必红、夜里跑绿（v0.13.0 起的潜在问题，CI 在高峰时段也会撞上）。修：该段把 `Date.now` 临时钉到 OFFPEAK 时间戳（`withFrozenNow`），不改变产品计价口径；本机高峰时段（09:30 北京时间）复跑通过。

## 4. 未做 / 未验证（如实）

- 真实 macOS Squirrel 安装链路：由行为级夹具（真实 electron-updater `MacUpdater` + 本地代理 + 桩 electron）验证；**真机升级需先手动装 v0.14.1**（见 §0），之后从 v0.14.1 起的版本才能验证应用内「立即重启安装」。
- 未在真机 Windows / Linux / UOS / 鸿蒙上回归（改动仅 macOS updater 分支 + 桌面帮助入口/菜单栏条件；Windows/Linux 自动更新路径未改）。
- M-08 结构拆分等仍按 `docs/PLAN-v0.14.0.md` 推后至 v0.15.0。

## 状态记录
- 2026-12-30T02:20:44.224Z | 状态：已发布 | commit：8d35b0681a803ccddaa49a5007c7486244b7767e | runner：local/darwin/node24 | by：agent-60 | note：v0.14.1 版本 bump 提交；tag v0.14.1 随此树打
- 2026-12-30T11:40:00.000Z | 状态：未发布 | commit：cdea08b4c912d73f4bc7e12265931724f213c645 | runner：github-actions/desktop-tag-run-52662038880 | by：agent-60 | note：Desktop tag run mutate(3) 红（test-only batch135 ⑰⑱ 锚点写死 README 的 v0.14.0 → 变异点未找到）→ publish skipped；无任何产物（无 Release/npm/feed/官网/镜像/公告）；bb5e1a4 修 batch135 锚点（版本无关化）；tag 保留不移动，内容由 v0.14.2 首发（先例 v0.6.36→v0.6.37）
