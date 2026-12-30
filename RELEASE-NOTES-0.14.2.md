# MingDao Harness v0.14.2 发布说明

> 状态：**已验证**（tag `v0.14.2`）
> 主题：**用户反馈两项修复（v0.14.1 内容首发）：macOS 桌面版「立即重启安装」空转 + 帮助 5 项界面找不到**
> 性质：**patch（紧急修复）**——无新配置/协议/数据结构，不改 packs；仅缺陷修复 + 测试/文档同步
> 依据：用户 2026-12-30 反馈 + 本机 `~/.mingdao/logs/desktop.log` 证据
> 分诊：`docs/PLAN-v0.14.1.md`（v0.14.1 未发布；内容由 v0.14.2 首发）

---

## 0. v0.14.1 未发布说明（为何首发是 v0.14.2）

- **tag `v0.14.1` 存在，但未发布任何产物**：`v0.14.1`（commit `cdea08b`）已推三平台；Desktop tag run `52662038880` 中四台 build（linux / windows / mac-arm64 / mac-x64）与 `test` 均通过，但 `mutate (3)` 因 **test-only 变异锚点**（`batch135` ⑰⑱ 写死了 README 的 `v0.14.0`，bump 到 0.14.1 后「变异点未找到」）失败 → `publish` skipped。**没有任何产物发布**：无 GitHub Release、无 npm 0.14.1、无更新 feed / 签名、无官网下载区、无镜像、无论坛公告。
- **处置**（按 `docs/RELEASE-POLICY.md`「禁止移动已发布 tag；有问题发修正版本」+ 本仓先例 **v0.6.36 → v0.6.37**）：保留 `v0.14.1` tag 不移动、视为未发布，**以 v0.14.2 首发**。v0.14.2 = v0.14.1 的全部修复内容 + `bb5e1a4`（`batch135` ⑰⑱ 锚点版本无关化，test-only）+ `a84e530`（`tar` override 8.2.1 → 8.2.3，修 GHSA-h4px-73qx-fmc4，low，dev/build 链）。
- 另：桌面依赖 `tar` 升级仅影响构建工具链（dev/build），不影响运行时；`desktop` 全量 audit 与 `--omit=dev` audit 均为 **0 条**。

## 0.1 升级前必读（macOS 旧版本用户请手动装一次）

**v0.13.2 / v0.14.0 的 macOS 版自身带着「点『立即重启安装』不退出、不安装」的缺陷**（v0.13.2 引入）。
因此：

- **macOS 上仍停留在 v0.13.2 或 v0.14.0 的用户，无法通过应用内更新安装到 v0.14.2**——旧版本里的 updater 代码就是坏的。
  请**手动下载 v0.14.2 的 dmg**（官网 https://harness.mingdao.ai 或 Release），覆盖安装一次即可；配置、会话、工作空间都在 `~/.mingdao`，不会丢。
- **装到 v0.14.2 之后**，后续版本的「立即重启安装」恢复正常（本版修复）。Windows / Linux 用户不受影响，应用内更新照常。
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
- **CI 实测**（run `52671016569` @ `a84e530`，attempt 2）：六腿全绿（wall **52m06s**，03:27:06→04:19:12Z；5 腿在 attempt 1 通过，macOS 腿因 runner 容量被取消后 attempt 2 补齐）：ubuntu22 33m32 / ubuntu20 32m31 / ubuntu24 23m19 / ubuntu18 18m23 / windows 16m08 / **macOS 12m46**（attempt 2 于 04:06:26Z 起跑）；dependency-audit ✓；`visual` 4 组合 / 20 屏 / **108/108** ✓（attempt 1，1m38s）；Windows shard3 **32 批全过**（含 `batch135` 27/27、`batch138` 13/13）；`batch139` 17/17（macOS / ubuntu18）；Linux 四腿 38 套件步 ✓；**coverage 76.1%**（29291/38504 code-lines；基线 74.8%，**+1.3pp**）· all-lines 53% · functions 82.9%。
- **本机全量变异**（`@1bf9f3b`）：**1652 条 / 127 批，4/4 片全中**（shard0 31 批、shard1 32、shard2 32、shard3 32；零逃逸 / 零跳过）；v0.14.1 Desktop 中被取消的 shard1（32 批）已本机补跑 **4/4 片全中**。
- 变异 **1622 → 1652 条 / 127 批**（新增 `batch138` 13 条、`batch139` 17 条；`batch125`/`batch133`/`batch134` 重锚；`mutate:shard` 4/4 片全中）
- run-all 套件数不变（**126**）：回归断言并入既有 `desktop-update-guard` / `desktop-menu-help` / `prompt-enhance` / `desktop-origin-ipc` / `desktop-file-actions`，未新增套件文件。
- **依赖**：`tar` override 8.2.1 → **8.2.3**（GHSA-h4px-73qx-fmc4，low，Windows symlink；仅 dev/build 链；`cd desktop && npm audit` 全量 0 条 / `--omit=dev` 0 条 / `npm ls tar` 全部 8.2.3）；`test/dependency-audit.js` 三处断言与文档同步。
- **测试时段 flaky 修复（test-only）**：`test/app-cost-breakdown.js` ⑧ 用 `handleApp`（其 `requestStartAt=Date.now()`）却按 OFFPEAK（空闲时段）算 token 期望；北京时间工作日 09:00–12:00 / 14:00–18:00 是高峰（2× 价）→ 白天跑必红、夜里跑绿（v0.13.0 起的潜在问题，CI 在高峰时段也会撞上）。修：该段把 `Date.now` 临时钉到 OFFPEAK 时间戳（`withFrozenNow`），不改变产品计价口径；本机高峰时段（09:30 北京时间）复跑通过。

## 4. 未做 / 未验证（如实）

- 真实 macOS Squirrel 安装链路：由行为级夹具（真实 electron-updater `MacUpdater` + 本地代理 + 桩 electron）验证；**真机升级需先手动装 v0.14.2**（见 §0.1），之后从 v0.14.2 起的版本才能验证应用内「立即重启安装」。
- 未在真机 Windows / Linux / UOS / 鸿蒙上回归（改动仅 macOS updater 分支 + 桌面帮助入口/菜单栏条件；Windows/Linux 自动更新路径未改）。
- M-08 结构拆分等仍按 `docs/PLAN-v0.14.0.md` 推后至 v0.15.0。

## 状态记录
- 2026-12-30T11:40:00.000Z | 状态：未发布 | commit：cdea08b4c912d73f4bc7e12265931724f213c645 | runner：github-actions/desktop-tag-run-52662038880 | by：agent-60 | note：v0.14.1 tag 未发布（Desktop mutate(3) test-only 锚点失败 → publish skipped，无任何产物）；bb5e1a4 修 batch135 锚点；tag 保留不移动，内容由 v0.14.2 首发（先例 v0.6.36→v0.6.37）
- 2026-12-30T04:24:24.596Z | 状态：已发布 | commit：3726620fd3b54f48e0f8ef5401c9e2787647b701 | runner：local/darwin/node24 | by：agent-60 | note：v0.14.2 版本 bump 提交（v0.14.1 未发布，内容由 v0.14.2 首发）；tag v0.14.2 随此树打
- 2026-12-30T05:32:32.908Z | 状态：已验证 | commit：5f0c861b521bf3cf69ce1ce3a5aff5eb59806718 | runner：local/darwin/node24 | by：verify-release | note：verify-release：四平台/feed/npm 一致性校验通过
