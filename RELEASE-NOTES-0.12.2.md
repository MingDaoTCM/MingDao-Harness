# MingDao Harness v0.12.2 发布说明

> 状态：**待发布**（tag `v0.12.2`）
> 主题：**Linux deb 更新失败修复** —— `pkexec` 退出码 127（找不到 dpkg）
> 性质：**patch，纯修复**

---

## 1. 事故（用户真机）

日志顺序：下载 72MB → sha512 ✓ → 来源签名 ✓ → 安装前复验 ✓ → **`pkexec dpkg -i` 退出码 127** → 界面只说"安装未完成"。
用户连续三个版本（0.11.0 / 0.11.1 / 0.12.0）都卡在同一步。

`127` 在 pkexec 里的含义是**"要执行的程序找不到"**（授权失败是 `126`）。

**根因（两处）**：
1. 安装前只探测 `pkexec`，**从不探测 `dpkg`**，并把裸名 `dpkg` 交给 pkexec 的 PATH 查找——
   系统没有 dpkg（非 Debian 系，如 Arch/Fedora/NixOS）或 dpkg 不在 pkexec 的 PATH 里，都表现为 127；
2. 126 / 127 / 其它退出码统一显示"安装未完成（退出码 N）"，用户没有可行动的下一步。

## 2. 修复

- 探测**两个**工具（`pkexec` + `dpkg`），有绝对路径就用绝对路径执行（绕开 pkexec 的 PATH 查找）；
- 探到 dpkg 缺失 → 直接给「当前系统没有 dpkg」对话框（**不再 spawn 必然 127 的命令**），
  附 AppImage 下载页与 `sudo dpkg -i` 命令；
- `explainInstallExit()`：`0 / 126 / 127 / -1 / 其它` 五类可行动文案（126=重新授权并检查 polkit 代理；
  127=改用 AppImage 或终端手动装；其它=带原始码与终端命令）；
- 读 `/etc/os-release`（`PRETTY_NAME / ID / ID_LIKE`）判定发行版：非 Debian 系不再建议 `sudo dpkg -i`；
- 日志新增工具链与系统信息，失败时追加 `PATH`、两个工具路径（下次一眼定位）。

## 3. 验证

- `test/deb-update.js` 新增 ⑪c/⑪d/⑪e（绝对路径优先 / no-dpkg / 五类退出码 / os-release / 发行版判定）；
- 变异 `batch106`（8 条，8/8 抓住），总数 1024；
- 门禁：typecheck 0 / strict 0 / preflight ✓ / doc-lint ✓ / smoke ✓ / `run-all` **73/73** / 变异 **1024 条 4/4 片全中**。

## 4. 未验证 / 需要真机

本轮只在 macOS 上验证纯函数与源码绊线；**真机行为需下一次 Linux 实测**，验收清单见
`docs/MANUAL-ACCEPTANCE-linux-deb.md` 的「v0.12.2 新增：无 dpkg / 127 场景」：

1. 有 dpkg 的系统 → 日志出现两条探测与系统名，安装成功；
2. 无 dpkg → 立即弹「当前系统没有 dpkg」+ AppImage 指引，**不再下载后才失败**；
3. 取消授权 → 「管理员授权被取消（126）」；
4. dpkg 存在但安装失败 → 显示原始退出码 + 可复制绝对路径命令。

## 5. 升级方式

- 本次仍可用**手动命令**完成升级：
  `sudo dpkg -i /tmp/mingdao-update-*/mingdao-update-0.12.2.deb`
- 之后版本起，Linux deb 应用内更新应可正常工作（取决于本版修复的真机验证结果）。
