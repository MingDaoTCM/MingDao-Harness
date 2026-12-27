# Linux deb 安装形态 · 更新链路人工验收清单

> 为什么需要人工验收：`pkexec` 提权、polkit 密码框、`dpkg -i` 真实安装都要 root 与真实桌面环境，
> **CI 不能安装系统包**，所以这些步骤永远无法自动化。发布前请在真实 Linux 桌面机上逐条走一遍并记录结果。
>
> 适用版本：v0.10.0 及以后（deb 安装形态，即 `$APPIMAGE` 为空、程序在 `/opt/MingDao Harness/`）

## 0. 环境准备

```bash
# 确认是 deb 安装形态
ls -d "/opt/MingDao Harness" && echo "$APPIMAGE"   # $APPIMAGE 应为空
dpkg -l | grep -i mingdao                          # 能看到已安装版本
which pkexec                                       # 有则记录路径；没有也要记录（走手动安装分支）
```

| 项 | 期望 | 实测 | 结论 |
| --- | --- | --- | --- |
| 安装形态 | `/opt/MingDao Harness` 存在、`$APPIMAGE` 为空 | | |
| 当前版本 | 与应用内「关于/版本」一致 | | |
| `pkexec` | 记录路径或"不存在" | | |

## 1. 检查更新（正常路径）

1. 菜单/入口点「检查更新」；
2. 应用应弹「发现新版本 vX（当前 vY）」，并说明"将下载安装包并做双重校验"；
3. 点「下载并安装」。

| 项 | 期望 | 实测 | 结论 |
| --- | --- | --- | --- |
| 弹窗出现 | 有版本号、有说明 | | |
| 下载开始 | **窗口标题**出现「正在下载更新 N%」 | | |
| 进度推进 | 百分比递增，`~/.mingdao/logs/desktop.log` 每整十百分比一行 | | |
| 下载完成 | 弹出"已校验通过。安装需要管理员授权" | | |
| 日志 | 含 `stage=download`、`stage=verify`、`endpoint=sz|hk probe=xxms` | | |

## 2. 授权安装

> 注（v0.13.1）：UOS/Deepin 等**有系统安装器**的机器走「系统安装器 as user（不套 pkexec）」——
> 由安装器自己弹授权，退出 0 只算「已交给系统安装器」（handedOff）；不适用下面的「pkexec 密码框」步骤。

1. 确认后应弹 **polkit 密码框**；
2. 输入密码 → 安装完成 → 弹「安装完成，重启后生效」；
3. 点「立即重启」。

| 项 | 期望 | 实测 | 结论 |
| --- | --- | --- | --- |
| polkit 弹窗 | 出现，标题为安装包相关 | | |
| 安装结果 | 弹窗提示安装完成 | | |
| 重启后版本 | `mingdao --version` 与「关于」均为新版本 | | |
| 日志 | 含 `stage=install`、安装退出码 0 | | |

## 3. 取消授权（必须验）

1. 再来一次更新流程，在 polkit 密码框点**取消**；
2. 期望：弹出「安装未完成（退出码 N）」+ **可复制的 `sudo dpkg -i <path>`** + 安装包路径 + 官网链接；
3. 用弹窗里给的命令手动安装，应成功。

| 项 | 期望 | 实测 | 结论 |
| --- | --- | --- | --- |
| 取消后的提示 | 有退出码、有可复制命令、有包路径 | | |
| 手动安装 | 命令可执行且成功 | | |

## 4. 无 `pkexec` 的机器（如能做到）

若无 `pkexec`：点「下载并安装」后应**直接**给出手动安装对话框（不进入授权步骤）。

## 5. 网络异常与坏包

| 场景 | 期望 | 实测 | 结论 |
| --- | --- | --- | --- |
| 拔网线后点检查更新 | 「检查更新失败」+「打开日志」按钮 | | |
| 下载中断（下载中拔网） | 30 秒内提示"网络停滞"/下载失败，**不是干等 5 分钟** | | |
| 人为改坏 feed 里的 sha512（一位） | 「更新包未通过校验，已删除下载文件，未安装」 | | |
| 用未签名包替换（签名不匹配） | 同上；日志含 `sha512=mismatch` 或 `签名=invalid` | | |

## 6. 线路选择

| 项 | 期望 | 实测 | 结论 |
| --- | --- | --- | --- |
| 大陆网络 | 日志 `endpoint=sz`（深圳优先） | | |
| 用 `MINGDAO_UPDATE_BASE=https://harness.mingdao.ai` 启动 | 日志 `endpoint=hk`（env 覆盖生效） | | |
| 深圳镜像某文件缺失时 | 自动回退香港并成功（日志可见回退） | | |
| 速度对比 | 记录深圳 vs 香港各自的实际 MB/s | | |

## 7. 结果汇总

- 通过项：____ / 总项：____
- 阻塞项与日志片段（贴 `~/.mingdao/logs/desktop.log` 里 `stage=` 行）：
- 结论：☐ 可发布 ☐ 需修复后再发

> 记录里**不要**包含 API Key、账户密码或私人内容。

---

## v0.12.2 新增：无 dpkg / 127 场景（真机事故后补）

> 2026-12-13 真机日志：下载、sha512、来源签名、安装前复验全部通过后，
> `pkexec dpkg -i` 返回 **127**，界面只说"安装未完成"。
> 127 = pkexec 找不到要执行的程序（不是授权失败，授权失败是 126）。

**验收项**：

1. **有 dpkg 的系统**（Ubuntu/Debian/deepin）：更新应使用**绝对路径** `/usr/bin/dpkg` 安装；
   `desktop.log` 出现 `stage=install 探测工具链 which pkexec → …；which dpkg → /usr/bin/dpkg；系统 → …`。
2. **没有 dpkg 的系统**（Arch/Fedora/NixOS 等）：更新**不再下载 72MB 后才失败在 spawn**——
   应直接弹出「当前系统没有 dpkg」，给 AppImage 下载页与 `sudo dpkg -i` 命令，日志 `reason=no-dpkg`。
3. **取消授权**：应显示「管理员授权被取消或失败（pkexec 退出码 126）」+ 重试指引。
4. **dpkg 存在但安装失败（依赖缺失等）**：对话框必须显示**原始退出码**与可复制的绝对路径命令
   （终端里能看到 dpkg 的具体报错），日志含 `PATH=` 与系统名。

**怎么模拟**：

```bash
# 126：在 polkit 弹窗上点"取消"
# 127：临时把 dpkg 挪走（仅测试机！）
sudo mv /usr/bin/dpkg /usr/bin/dpkg.bak && # 触发更新 → 应看到"当前系统没有 dpkg" → 再挪回
sudo mv /usr/bin/dpkg.bak /usr/bin/dpkg
```

---

## v0.12.4 新增：UOS / Deepin 不可变系统（真机：统信 UOS 25 Professional）

> 真机现象：`/usr/bin/dpkg` 是软链 → `/usr/libexec/deepin-immutable-ctl/immutable-adapter.sh`；
> 普通账号无 root；`pkexec dpkg -i` 退出码 127，旧提示误报"找不到 dpkg"。

**验收项**：

1. **有系统安装器**（UOS/Deepin 通常自带 `deepin-deb-installer`）：点更新后应**以当前用户身份直接**
   打开系统 deb 安装器（`cmd=安装器`、`args=[安装器, deb]`，**不套 pkexec**——v0.13.1 已更正；旧版
   "或 pkexec 授权后打开它"会让 UOS 20 退出码 1），日志出现 `系统安装器 → /usr/bin/deepin-deb-installer`、
   `dpkg（realpath=…immutable-adapter.sh，不可变系统 adapter）` 与 `安装计划 kind=system-installer cmd=…`；
   安装器退出 0 时**不得**弹"安装完成，立即重启"，而应提示"已交给系统安装器，请按提示完成"。
2. **没有系统安装器**：应直接弹「系统处于不可变模式」，提示「控制中心 → 通用 → 开发者模式」，
   不再 spawn 一个必然失败的 adapter。
3. **开发者模式开启后**：`sudo dpkg -i <包>` 应能正常安装（该命令用户可手动执行验证）。
4. **非 UOS 的 Debian 系**：行为不变（仍走 `pkexec /usr/bin/dpkg -i`）。

**怎么确认是哪种机器**：

```bash
readlink -f /usr/bin/dpkg          # 指向 immutable-adapter → 不可变系统
command -v deepin-deb-installer uos-deb-installer kylin-deb-installer
```

---

## v0.13.1 新增：UOS Desktop 20（非不可变）deb 更新安装失败（真机）

> 2026-12-27 真机：UOS Desktop 20 Professional，v0.12.6 → 0.13.0。`/usr/bin/dpkg` 正常（非 adapter），
> 但 v0.12.4 的「探到系统安装器就优先」让更新走 `pkexec /usr/bin/deepin-deb-installer <deb>`：
> pkexec 会清掉 DISPLAY / XAUTHORITY / WAYLAND_DISPLAY / DBUS_SESSION_BUS_ADDRESS 等 GUI 环境，
> 安装器 GUI 起不来 → 退出码 1。用户从官网下载 .deb 后以普通用户手动运行 `deepin-deb-installer <deb>`
> （双击/软件包安装器）可正常安装 → 规则改为「**系统安装器一律 as user，不套 pkexec**」。

**v0.13.1 最终规则**（`desktop/deb-update.js` 的 `installPlan`）：

1. **探到系统安装器 → 一律用它，且不套 pkexec**（无论是否不可变）：`cmd = <installer>`、
   `args = [<installer>, <deb>]`，以当前用户身份直接运行，授权由安装器自己走 polkit 弹窗。
   `fallbackHint = "<installer> <deb>"`（不带 pkexec）。
2. **没有安装器**才回退 `pkexec <dpkg 绝对路径> -i <deb>`（pkexec + dpkg 都在、非不可变系统）。
3. 不可变且没有安装器 → 仍 `manual(reason='immutable')`，提示开发者模式/手动安装；缺 pkexec / 缺 dpkg →
   仍 `manual(no-pkexec / no-dpkg)`。
4. 安装器退出 0 仍只算 **handedOff**（「已交给系统安装器」，不弹「安装完成」）；非零退出时失败弹窗
   额外给出可复制的 `<installer> <path>` 与「或双击 .deb 用软件包安装器」。

**验收项（UOS Desktop 20 / 非不可变）**：

| 项 | 期望 | 实测 | 结论 |
| --- | --- | --- | --- |
| 更新日志 | `stage=install 安装计划 kind=system-installer cmd=/usr/bin/deepin-deb-installer manual=false` | | |
| 进程 | 系统安装器由当前用户直接启动（**不是** `pkexec deepin-deb-installer`）；安装器里按提示授权 | | |
| 结果 | 退出 0 → 弹「已交给系统安装器」，提示「请在系统安装器里按提示完成安装」；安装完成重启后版本更新 | | |
| 失败（如安装器异常退出） | 弹窗带 `<installer> <path>` 与「或双击 .deb 用软件包安装器」；`explainInstallExit` 标题「系统安装器未能完成安装」 | | |

**其它机器对照**：

- **无系统安装器的 Debian/Ubuntu**：仍走 `pkexec /usr/bin/dpkg -i <deb>`（行为不变，见 v0.12.2 验收）；
- **不可变系统（UOS 25 等，`readlink -f /usr/bin/dpkg` → immutable-adapter）**：有安装器 → 同 as-user
  安装器（不套 pkexec）；无安装器 → 「系统处于不可变模式」manual。

**怎么确认走的是哪条**：

```bash
grep -E 'stage=install 安装计划|探测工具链' ~/.mingdao/logs/desktop.log | tail -5
# kind=system-installer + cmd=/usr/bin/deepin-deb-installer → as user 安装器（不套 pkexec）
# kind=pkexec + cmd=/usr/bin/pkexec           → 无安装器，回退 pkexec dpkg -i
```
