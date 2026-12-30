# 桌面依赖例外清单（v0.13.0，MDH-H-002-B）

> 机器可读真源：`desktop/dependency-exceptions.json`（门禁 `scripts/dependency-audit.mjs` 只读它）。
> 当前（2026-12-26）：**exceptions 为空**——Electron / electron-builder 大版本升级后，desktop 全量
> `npm audit` 与 `npm audit --omit=dev` 均为 **0 条**。门禁机制保留且仍 fail-closed：任何新公告都必须
> 逐条登记（公告 URL / 可达性 / 负责人 / 到期日），未登记或到期即红；**不得**因为当前为空就把门禁关掉。
> 逐条公告的 URL / 可达性 / 负责人 / 到期日仍以 `desktop/dependency-exceptions.json` 为准。

## 结论（2026-12-26，官方 registry，npm 12.0.2）

| 口径 | 升级前（v0.12.6 lock） | 升级后（v0.13.0） | 例外数 |
| --- | --- | --- | --- |
| `npm audit` 全量（prod + dev/build） | **10** 项（critical 1 / high 9；包×公告 74 条） | **0** 项 | 6 → **0** |
| `npm audit --omit=dev`（production） | 0 项 | **0** 项 | 0 |

> 口径说明：v0.12.6 文档记录为 18 项（critical 1 / high 9 / moderate 8；包×公告 75 条）。2026-12-26
> 对**同一把** v0.12.6 lock 复测得 10 项（critical 1 / high 9；包×公告 74 条）——期间 npm 公告库
> 变化（`glob` 的 GHSA-c6wh-w8c3-cv3g 不再被报告、moderate 受影响包归零）。本文前后数字统一取
> 2026-12-26 复测口径；v0.12.6 原 6 条例外（EXC-2026-001..006）覆盖的公告已全部修复，条目已删除。

## 目标版本（以 npm registry 实测为准）

| 包 | v0.12.6 | v0.13.0（lock 实测） | 选型理由 |
| --- | --- | --- | --- |
| `electron`（devDependency） | 31.7.7（已 EOL） | **45.8.2**（`^45.8.2`） | 当前受支持主线 45.x 的最新稳定版（2026-12-18 发布）；`npm audit` 给出的修复版本即 45.8.2。审计时点建议 45.7.0 / dependabot 45.8.1，本版取更新 patch。 |
| `electron-builder`（devDependency） | 24.13.3 | **26.18.1**（`^26.18.1`） | 审计建议 26.18.0 及以上；`latest` dist-tag 仍指 26.18.0，但 `v26` dist-tag 已到 **26.18.1**（2026-10-26，含 NSIS 差分包 LZMA2 块大小固定等修复，对 CI 产物稳定性直接相关）。`npm audit` fixAvailable 阈值 26.18.0，26.18.1 满足。 |
| `electron-updater`（dependency，运行时） | 6.8.12 | **6.8.12**（`^6.8.12`，保持） | v0.12.6 已升到当前修复版（`v26` dist-tag；`latest` 为 6.8.11、`next` 为 7.0.0-alpha.17，均不取）。生产口径仍 0 条。 |

### 受控 overrides（非 `--force` 盲升）

只升 electron-builder 到 26.18.1 后，全量 audit 仍报 8 项（critical 0 / high 1 / moderate 7）：
`tar@7.5.24`（22 条公告，high）、`minimatch@10.2.6` + `@electron/universal` 的 `minimatch@9.0.9`（2 条，moderate）、
`app-builder-lib` 内嵌 `semver@7.7.4`（1 条，moderate）。这些修复版本都跨了主版本（electron-builder 26.18.1
的依赖范围够不到），故用**版本限定**的 overrides 精准替换，旧 API 的副本保持原样：

```jsonc
"overrides": {
  "minimatch@>=9.0.0 <11.0.1": "11.0.27",  // 只换 9.x/10.x（vulnerable）；3.1.5、5.1.9 保持给老调用方
  "semver@>=7.0.0 <7.8.6": "7.8.6",         // 只换 7.x 的 vulnerable 副本；5.7.3、6.3.2 保持
  "tar@>=7.5.7 <8.2.2": "8.2.3"             // tar 8.2.3（>=8.2.2 修 GHSA-h4px-73qx-fmc4；v0.14.2 再升）
}
```

- `semver@7.8.6` 同时修 `electron-updater` 链的 GHSA-rfgr-cjwv-66j6（6.8.12 仍声明 `semver ~7.7.3`，
  该范围无修复版，必须 override 到 7.8.6；v0.12.6 的写法是 `overrides.electron-updater.semver`，本版改为
  版本限定的全局 override，效果相同且覆盖 `app-builder-lib` 的 7.7.4）。
- **为什么敢跨主版本 override**（已读调用点，不是盲升）：
  - `tar`：`app-builder-lib/out/util/electronGet.js` 只用 `await tar.extract({ file, cwd, strip })`；tar 8 仍是
    同名 `extract()` + 同名选项，且返回 Promise。`node-gyp` 的 tar 仅 `npmRebuild:false` 下不执行。tar 8 要求 Node >=22。
  - `minimatch`：`app-builder-lib/out/fileMatcher.js` 用 `new Minimatch(...)`；`@electron/universal` 用
    `minimatch(...)` 函数式调用；minimatch 11 保留这两个导出。`dir-compare` 的 minimatch 3.1.5（依赖
    `__importDefault(...).default(...)` 老式可调用导出）**不在** override 范围，保持 3.1.5。
  - `semver`：同一主版本 7.x 内的修复版，API 不变。
- **Node 版本**：Electron 45 的 npm 包 engines 为 `>=22.12.0`；tar 8 / minimatch 11 要求 Node >=22。
  已在 `desktop/package.json` 增加 `engines.node: ">=22.12.0"`，并把 `.github/workflows/desktop.yml`
  的 **build job `node-version: 20 → 22`**（仅此一行；test/mutate 原本就是 22，dependency-audit 也是 22）。
- **备选/回退**：若三平台 CI 的某平台因 override 失败，先只回退该 override 并为残留公告登记带到期日的例外
  （由 desktop-release 复核），或等 electron-builder 正式版吸收修复版本；**不得** `npm audit fix --force`
  或升到 `27.0.0-alpha.*`。

## 本轮关闭的旧例外（全部删除）

| 旧例外 | 包 | 旧最高严重度 | 关闭原因 |
| --- | --- | --- | --- |
| EXC-2026-001 | `app-builder-lib` | high | electron-builder 26.18.1 + 版本限定 overrides 后不再命中 |
| EXC-2026-002 | `builder-util-runtime` | high | electron-builder 26.18.1 链内 9.7.1（已修复） |
| EXC-2026-003 | `electron` | high | Electron 45.8.2 不再命中旧 45 条公告 |
| EXC-2026-004 | `extract-zip` | high | Electron 45 改用 `@electron-internal/extract-zip@1.0.11`，旧 `extract-zip` 已不在树内 |
| EXC-2026-005 | `glob` | moderate | 公告已不再报告；electron-builder 26 链内 glob 7.2.3 无命中 |
| EXC-2026-006 | `tar` | critical | 版本限定 override 到 8.2.1（≥8.0.2），22 条公告全部消除 |

（旧例外覆盖的 45 条 Electron 公告、25 条 tar 公告等不再逐条列出——它们已不在 `npm audit` 输出中。）

## 2026-12-30 追加（v0.14.2）

- 新公告 **GHSA-h4px-73qx-fmc4**（`node-tar`，low，Windows 上 `extract()` 经符号链接写入；影响 `tar` 8.2.0–8.2.1，仅 desktop dev/build 链）→ **升级而非登记例外**：`tar` override 范围扩为 `"tar@>=7.5.7 <8.2.2": "8.2.3"`（8.2.2 修复，latest 8.2.3；同时覆盖 7.x 与 8.2.0/8.2.1）。
  实测：`cd desktop && npm audit` **0 条**、`npm audit --omit=dev` **0 条**、`npm ls tar` 全部 **8.2.3**；`node test/dependency-audit.js` 通过。

## 三平台构建与验证边界（2026-12-26 本机）

| 项 | 结果 |
| --- | --- |
| `cd desktop && npx electron-builder --dir --mac`（macOS arm64 本机，Electron 45.8.2，builder 26.18.1） | ✅ 见下方「实测记录」 |
| 本地 `MINGDAO_DESKTOP_SMOKE=1` 运行打包产物主进程 | 见下方「实测记录」 |
| Windows NSIS / Linux AppImage+deb 构建 | ⚠ **未在本机验证**（待 `.github/workflows/desktop.yml` 三平台 CI） |
| 代码签名 / 公证 / 更新 feed / 真机「下载→安装→重启」 | ⚠ **未在本机验证**（签名 Secrets 未配置、无三平台环境） |
| Linux GTK4（Electron 36+ GNOME 默认 GTK4）与 deepin/Wayland 实机 | ⚠ **未验证**；沿用 `ozone-platform=x11`。若遇 GTK 混合符号崩溃可按 Electron 文档加 `--gtk-version=3` |

### 实测记录

- **打包（macOS arm64，本机）**：`cd desktop && CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --dir --mac`
  → exit 0，产物 `desktop/dist/mac-arm64/MingDao Harness.app`（约 265 MB）；日志关键行：
  `electron-builder version=26.18.1`、`packaging platform=darwin arch=arm64 electron=45.8.2`、
  `downloaded electron zip extracted successfully`、`downloaded label=icons-bundle.tar.gz progress=100%`、
  `skipped macOS application code signing`（本机无签名证书，符合预期）。
- **Electron 版本核验**：产物内二进制 `ELECTRON_RUN_AS_NODE=1 ... -e` → `node 24.24.0 electron 45.8.2`；
  `Info.plist`：`CFBundleShortVersionString=0.12.6`、`LSMinimumSystemVersion=13.0`（electron-builder 依 Electron 45
  自动写入，验证 macOS 13+ 门槛）、`CFBundleIdentifier=com.mingdao.harness`。
- **下载完整性**：本机拉官方 GitHub Release zip（121,176,633 字节），SHA-256
  `4b70082b29acbb746d1a0d4f20290ca7f988f2c07a29a2082b2b3b88bac79b1e` 与官方 `SHASUMS256.txt` 一致；
  electron-builder 26.18.1 自带的下载/缓存路径（`@electron/get` 5 的哈希缓存目录）预置该 zip 后 `--dir` 打包成功。
- **打包产物冒烟**：`MINGDAO_DESKTOP_SMOKE=1` 运行 `dist/mac-arm64/MingDao Harness.app/Contents/MacOS/MingDao Harness`
  → stdout `MINGDAO_DESKTOP_SMOKE_OK`，exit 0（主进程模块求值 + `app.whenReady` 通过）。
  ⚠ 本机 DSH 环境继承 `ELECTRON_RUN_AS_NODE=1`，需 `env -u ELECTRON_RUN_AS_NODE` 才进入 Electron 应用模式
  （否则二进制按 Node 模式运行，exit 0 但无窗口——不是应用故障；CI 无此变量）。
- **真实启动（本机，未签名包）**：以 Electron 应用模式启动后，`mingdao.log` 记录
  `窗口加载 http://127.0.0.1:50904/?token=***` → `页面加载完成` → `自动更新检查启动` → `updater 已是最新 0.12.6`。
  即 Electron 45 + 打包版 WebUI 加载 + 更新检查链路在本机 macOS arm64 实测可用；**签名/公证、三平台真机、
  真实「下载→验签→安装→重启」仍未验证**。
- Electron 42+ 不再在 `npm install` 的 postinstall 下载自身；electron-builder 26.18.1 会在打包时自行下载并解压
  Electron 45.8.2（本机首次下载走了官方 GitHub Release；第二次构建命中缓存）。开发态首次 `npx electron --version`
  会按需下载二进制；CI 只需 `npm ci` + electron-builder。

> 详细打包日志原文见 PR/提交说明与本轮报告；未做事项以"未验证"标注，不写"已回归"。

## Electron 大版本 breaking changes 核对（31 → 45，只做必要改动）

已对照官方 `breaking-changes`（45/44/…/32）逐项核对本项目用到的 API：

- **45 沙箱 preload 移除 Node 模块 shim / `Buffer` / `setImmediate`**：`desktop/preload.cjs` 只 `require('electron')`
  的 `contextBridge` / `ipcRenderer`，不用 `events`/`timers`/`url`/`Buffer`/`setImmediate` → 无需改动。
- **35 起事件详情移到事件对象**（旧位置参数废弃）：`desktop/main.js` 的 `console-message` 改为优先读
  `details.message`；`will-navigate` / `will-redirect` 的导航守卫改为优先读 `details.url`
  （再 `details.preventDefault()`）。两处都保留旧位置参数兜底（Electron 45 仍两者都传），
  避免未来移除旧参数时把本机导航全部误拒 → 这是 **main.js 仅有的两处兼容改动**（均为读法切换，不改判据）。
- **32 移除 `File.path`**：渲染层（`src/web/app.js`）只用 `FileReader`，无 `File.path` 读取 → 无需改动；
  不改 preload 暴露面。
- **43 Dialog 默认目录改为 Downloads**：`showOpenDialog`/`showSaveDialog` 均已显式传 `defaultPath` → 行为不变。
- **42 macOS 通知改用 UNNotification（需签名）/ 44 移除 macOS 12、38 移除 macOS 11**：未使用 `Notification`；
  Electron 45 要求 **macOS 13+**（Ventura）——发布说明需更新最低系统要求（本仓未在真机验证 macOS 13）。
- **44 移除 Windows ia32 与 Linux armv7l**：本仓只构建 x64 / arm64，不受影响。
- **33 自定义协议 Windows URL 处理 / 36 `app.commandLine` 大写转小写 / 37 ProtocolResponse**
  等：本项目未注册自定义协议，`appendSwitch('ozone-platform','x11')` 已是小写 → 不受影响。
- **45 `window.open` 子窗口 sandbox / 39 popup 可缩放 / 34 Windows 全屏菜单栏**：`setWindowOpenHandler`
  一律 `deny`（交系统浏览器），不受影响。
- **45 ASAR 内 fd 只可经 `fs`、安全存储 API 弃用**：只 `fs.readFileSync` 读 `build/icon.png`，未用 safeStorage → 不受影响。
- `update-verify.js` / `deb-update.js` / `endpoint.js` / `file-actions.js` 均为纯 Node 逻辑，不依赖 Electron API → 未改。

## 门禁口径（fail-closed，保留）

```bash
node scripts/dependency-audit.mjs          # production 与 dev/build 双口径；未登记/过期公告 → exit 1
node scripts/desktop-sbom.mjs              # 生成 desktop/sbom.json（不入库，CI artifact）
cd desktop && npm audit --json             # 当前：0 条（全量）
cd desktop && npm audit --omit=dev --json  # 当前：0 条（production）
```

- production（`npm audit --omit=dev`）与 dev/build 分开统计，**两栏都不允许未登记公告**；
- 例外必须带 `advisories` + `urls` + `owner` + `expires` + `reachability`，缺字段直接红；
- **当前 exceptions 为空**：`scripts/dependency-audit.mjs` 对空清单 + 0 公告通过；出现任何新公告即 unlisted → 红
  （`test/dependency-audit.js` 的合成夹具继续钉死这条 fail-closed 规则）；
- SBOM 绑定 git commit 与 `desktop/package-lock.json` 的 sha256，由 `.github/workflows/dependency-audit.yml` 上传 artifact；
- 可复现安装：`cd desktop && npm ci --no-audit --no-fund`（官方 registry，锁文件固定）；`overrides` 写在
  `desktop/package.json`，lock 已同步（`npm ci` 与 package.json 不一致会直接失败）。
