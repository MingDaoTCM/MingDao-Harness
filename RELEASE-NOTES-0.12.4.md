# MingDao Harness v0.12.4 发布说明

> 状态：**待发布**（tag `v0.12.4`）
> 主题：**UOS 不可变系统支持** + **发布链去掉 83 分钟冗余步骤**
> 性质：**patch**

---

## 1. UOS / Deepin 不可变系统（真机反馈）

**现象**：统信 UOS Desktop 25 Professional 上，deb 更新能下载、能校验、能复验，
但安装失败：`pkexec dpkg -i` → **退出码 127**，提示还说是"找不到 dpkg"。

**真机诊断**（用户提供）：

```
PRETTY_NAME="UOS Desktop 25 Professional"
/usr/bin/dpkg -> /usr/libexec/deepin-immutable-ctl/immutable-adapter.sh   ← 不是真 dpkg
sudo dpkg -i … → 无root权限，如想获得root权限可以在控制中心选择进入开发者模式
```

UOS 是**不可变系统**：`dpkg` 被替换成 adapter 脚本，未开「开发者模式」时不允许安装系统包；
普通账号也没有 root。

**修复**：

| 场景 | 行为 |
| --- | --- |
| 有发行版安装器（`deepin-deb-installer` / `uos-deb-installer` / `kylin-deb-installer`） | **优先用它**：`pkexec <installer> <deb>`；它自带系统授权流程 |
| 不可变且没有安装器 | 明确弹「系统处于不可变模式」+ 开启开发者模式 / 用系统安装器双击的指引 |
| 系统安装器退出 0 | **只算"已交给安装器"**（`handedOff`），不弹"安装完成，立即重启"——GUI 可能还没装完 |
| 日志 | 打印 `which dpkg（realpath=…，不可变 adapter）`、系统安装器路径、系统名、`PATH` |

## 2. 发布链去掉冗余步骤

v0.12.2 / v0.12.3 的 Desktop run 分别被拖到 **72 / 83 分钟**，元凶是 publish job 里
「直推产物到源站」的 `scp`（~500MB，香港上行 ~0.13MB/s，且 `continue-on-error` 让 run 看起来"没结束"）。

- **删除该步骤**：安装包分发本来就只走 OSS（官网 `downloads/*` 302 → OSS，深圳镜像再中继）；
- publish 改为**直接上传 OSS**（GitHub→OSS ~1 分钟 + 匿名 206 冒烟）；
- 修正分片日志计数（`wc -l` 无尾换行会少算一批）。

## 3. 验证

- `test/deb-update.js` 新增 ⑪f：adapter 识别 / 安装器优先 / `manual(immutable)` / `handedOff` / 文案；
- 变异 `batch107`（8 条，8/8 抓住），总数 **1032**；
- 门禁：typecheck 0 / strict 0 / preflight ✓ / doc-lint ✓ / smoke ✓ / `run-all` **73/73** /
  变异 **1032 条 4/4 片全中**。

## 4. 未验证（必须说清）

- **UOS 真机安装未验证**：本机只有 macOS；「deepin-deb-installer 是否存在」「开发者模式开启后行为」
  按 UOS 文档实现，需要下一轮真机确认。
- 若用户机器上没有系统安装器且不想开开发者模式 → 只能改用 AppImage。

## 5. 升级方式

- **UOS 用户（从 ≤0.12.3 升级）**：这一版仍需**手动装一次**（旧版更新器还在用旧逻辑）：
  1. 文件管理器里双击 `.deb` → 选择「软件包安装器」；或
  2. 控制中心 → 通用 → 开发者模式 → 开启后 `sudo dpkg -i <包>`。
  装到 v0.12.4 之后，后续更新会自动走系统安装器。
- CLI：`npm i -g mingdao-harness@0.12.4`
- 桌面（mac/win/AppImage）：应用内「检查更新」。
