# MingDao Harness v0.13.1 发布说明

> 状态：**已验证**（tag `v0.13.1`）
> 主题：**桌面热修** —— UOS 20 deb 更新「安装器 as user（不套 pkexec）」+ macOS 开发构建 `app-update.yml` 守卫 + 视觉门禁 flake 重试
> 性质：**patch**
> 背景：v0.13.0 真机反馈（UOS 20 应用内更新 exit 1；macOS 本机 dev 构建更新 ENOENT）

---

## 1. UOS 20 应用内 deb 更新 exit 1（v0.12.4 的回归）

**现象**（UOS Desktop 20 Professional，v0.12.6 → 0.13.0）：下载 / sha512 / 来源签名 / 复验 全过，然后
`stage=install 安装进程退出码 1`（5.4s 后）：`系统 deb 安装器返回退出码 1`。
日志显示 `dpkg realpath=/usr/bin/dpkg`（**不是**不可变 adapter）、`系统安装器 → /usr/bin/deepin-deb-installer`。

**根因**：v0.12.4 为 UOS 25 不可变系统把「探到系统安装器就优先」写成了无条件规则 → 非不可变的 UOS 20 也被走了
`pkexec /usr/bin/deepin-deb-installer <deb>`。**pkexec 会清掉 DISPLAY / XAUTHORITY / WAYLAND_DISPLAY / DBUS_SESSION_BUS_ADDRESS**
（polkit 默认不保留）→ GUI 安装器起不来 → 退出码 1。
用户真机确认：**官网下载 .deb 手动安装可正常更新** —— 也就是安装器以普通用户身份运行是可行的。

**修复**（`desktop/deb-update.js installPlan` + `desktop/main.js`）：
- 探到系统安装器 → **一律以当前用户身份直接运行**：`cmd = installer`、`args = [installer, deb]`（**不套 pkexec**，无论是否 immutable）；
- 没有安装器 → 回退 `pkexec <dpkg 绝对路径> -i <deb>`（v0.12.2 路径；dpkg 是 CLI，不需要 GUI 环境）；
- 不可变且无安装器 → `manual(reason='immutable')`（开发者模式/手动指引，原语义）；
- `fallbackHint` 不带 pkexec；失败弹窗给可复制的 `<installer> <path>` + 「双击 .deb 用软件包安装器」提示；
- `explainInstallExit(0, 'system-installer')` 仍为 handedOff（"已交给系统安装器，请在安装器里完成安装"）。

## 2. macOS 本机「更新失败：ENOENT … app-update.yml」——开发构建的守卫

**不是发布产物问题**：出错的 `/…/desktop/dist/mac-arm64/MingDao Harness.app` 是 `electron-builder --dir` 的**本地开发构建**（无 `app-update.yml`）；
官网 0.13.0 mac zip 含 `app-update.yml`（已下载核对），`/Applications/MingDao Harness.app`（0.12.6）也有 → 正式安装包自动更新正常。
**修复**：
- 新 `desktop/updater-config.js::updaterConfigPresent()`（检查 `process.resourcesPath/app-update.yml`）；
- `setupAutoUpdate()`：缺 → 日志「本构建缺少 app-update.yml（本地 --dir 开发构建），跳过自动更新」并 return（electron-updater 之前）；
- `checkUpdatesFromMenu()`：deb 分支之后、electron-updater 之前 → 弹「此构建不支持自动更新」（当前版本 / 官网链接 / 日志路径），不再抛 raw ENOENT；
- deb 安装形态不受此守卫影响；`desktop/electron-builder.yml` 的 files 白名单已含新模块。

> 如果你正在跑 repo 里的 dev 构建：请退出它，改用 `/Applications/MingDao Harness.app` 检查更新（或官网下载 dmg）。

## 3. 视觉门禁 flake 自动重试

- `scripts/ui-visual-check.mjs`：**单个组合 UI 启动类失败**（`ui-shot` exit 5 / exit 1 / 输出含 `UnknownVizError`）自动重试 1 次；
  断言失败（exit 0 后检查项红）、exit 2/3/4、超时**不重试**；`--no-retry` 可关；
  report 带 `retries` / `attempts`，日志「↻ 重试 1/1（原因…）」；两次仍红照常 fail。
- `test/ui-visual-check.js` 11 → **15** 项；`docs/DEVELOPER.md §6.1` 记录。

## 3b. 顶部右侧「运行」「搜索」「设置」挤在一起（用户反馈）

- 根因：`#paletteBtn` 复用 `.hdr-icon`（30×30）却带「⌘K 搜索」文字 → `scrollWidth 41 > clientWidth 28`，内容溢出 30px 盒，
  紧贴新加的「运行」按钮与「设置」图标（实测几何：palette 30px 盒内塞 41px 字）。
- 修：`#paletteBtn{width:auto;padding:0 var(--sp-2)}`（`.hdr-icon` 的 30×30 留给设置/主题/更新，不变）；≤860 仍隐藏「搜索」文字。
- 守卫：`ui-narrow` ⑦ 源码断言；**视觉门禁新断言 `header-controls-spacing`**（真实 Electron 量 `scrollWidth`/`clientWidth` 与相邻重叠）；
  变异 `batch119` ㉙（退回 30px 宽 → 29/29 抓到）。

## 4. 门禁

- `run-all` **100 套**（99 + `desktop-update-guard`）；
- 变异 **1288 条**（1267 + `batch107` 8→9 + `batch122-desktop-hotfix` 19 + `batch119` 28→29）；
- `test/deb-update.js` 24 项；`test/desktop-update-guard.js` 9 项；`ui-visual-check` 16 项；`ui-narrow` 7 组；typecheck / strict / preflight / doc-lint / smoke 全绿；
- **CI 实测**：五腿（Node 18/20/22 + Windows + macOS）全绿 **38m56s**（run 52043236289，attempt 1）；dependency-audit ✓；`visual` **4 组合 / 20 屏 / 108 断言** ✓（run 52043236315，attempt 1，1m15s，未触发重试）；26 套件步在 3 条 Linux 腿通过；Windows shard3（含 batch107 重写）全过 — 本版无 Windows-red。
- **coverage**：**75.8%**（CI ubuntu20 实测 26686/35211 code-lines；基线 74.8%，+1.0pp）· all-lines 53% · functions 82.5%。

## 5. 未验证 / 边界

- **UOS 20 真机**：修复按「手动 .deb 安装可行」这条真机证据设计，**仍需你下一次应用内更新确认**；
- `--dir` 守卫的正式安装包路径未重测（已单测）；visual CI 重试待下次实跑；
- 其余同 v0.13.0（Electron 45 真机、签名/公证、真实更新「下载→安装→重启」、真机手机/读屏、真实 DeepSeek 上游）。

## 6. 升级

- 桌面：应用内「检查更新」→ 0.13.1（UOS 20 这次应走「系统安装器（用户身份）」并弹该安装器 UI）；
- CLI：`npm i -g mingdao-harness@0.13.1`；
- macOS 若还在 `/Applications` 的 0.12.6：先更新到 0.13.0/0.13.1 均可（feed 指向最新 0.13.1）。

## 状态记录

- 2026-12-27T02:56:28.735Z | 状态：已发布 | commit：bba415392dd83293f0200e8c86fdf9c59e1a053c | runner：local/darwin/node24 | by：agent-60 | note：v0.13.1 版本 bump 提交 bba4153；tag v0.13.1 随此树打
- 2026-12-27T03:45:56.300Z | 状态：已验证 | commit：c960dc33b33a8cae3e6ef4f56a5d61190d8a7117 | runner：local/darwin/node24 | by：verify-release | note：verify-release：四平台/feed/npm 一致性校验通过
