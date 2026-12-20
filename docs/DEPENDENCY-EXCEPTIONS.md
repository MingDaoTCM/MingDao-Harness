# 桌面依赖例外清单（v0.12.6，审计 H-01 / MDH-H-002-A）

> 机器可读真源：`desktop/dependency-exceptions.json`（门禁 `scripts/dependency-audit.mjs` 只读它）。
> 本文档由该 JSON 生成/核对，供评审直接阅读：**每条公告的 URL、可达性、负责人、到期日**。

## 结论（2026-12-20，官方 registry）

- 修复前：`desktop npm audit` **21** 项（critical 2 / high 9 / moderate 10）。
- 兼容修复后（非 `--force`、无 Electron 大版本升级）：**18** 项全量公告；其中 `npm audit --omit=dev`（production）**0 项**。
- 修复掉：`cross-spawn` 2 条（含 critical GHSA-ghv9-86vm-4v8m）经 lock 升到 7.1.2；`electron-updater` 6.8.9→6.8.12 + 受控 override `semver@7.8.6` 修掉 GHSA-rfgr-cjwv-66j6（production 的 2 条 moderate 归零）；`builder-util-runtime` 9.7.0→9.7.1。
- 剩余 **18 个受影响包**（npm audit 口径：critical 1 / high 9 / moderate 8），按「包 × 公告」展开为 **75 条公告**，全部在 **dev/build** 链：Electron 31.7.7 本体 + electron-builder 24 构建链；均由下列 6 条例外覆盖。

| 例外 | 包 | 范围 | 最高严重度 | 公告数 | 负责人 | 到期日 |
| --- | --- | --- | --- | --- | --- | --- |
| EXC-2026-001 | `app-builder-lib` | dev | high | 1 | desktop-release（桌面与发布维护） | **2027-04-30** |
| EXC-2026-002 | `builder-util-runtime` | dev | high | 1 | desktop-release（桌面与发布维护） | **2027-04-30** |
| EXC-2026-003 | `electron` | dev | high | 45 | desktop-release（桌面与发布维护） | **2027-04-30** |
| EXC-2026-004 | `extract-zip` | dev | high | 2 | desktop-release（桌面与发布维护） | **2027-04-30** |
| EXC-2026-005 | `glob` | dev | moderate | 1 | desktop-release（桌面与发布维护） | **2027-04-30** |
| EXC-2026-006 | `tar` | dev | critical | 25 | desktop-release（桌面与发布维护） | **2027-04-30** |

合计 6 条例外覆盖 75 条公告（按「包 × 公告」去重；npm audit 的 vulnerabilities 条目数会因传递依赖折叠而略少）。

## 可达性 / 处置

### EXC-2026-001 — `app-builder-lib`（dev / high / 到期 **2027-04-30**）

- **负责人**：desktop-release（桌面与发布维护）
- **可达性**：仅构建期/打包：electron-builder 24 内部库，不随安装包分发。
- **处置/缓解**：随 electron-builder 26 大版本升级（MDH-H-002-B）修复。
- **复核工单**：MDH-H-002-B（Electron / electron-builder 大版本升级，v0.13.0）
- **公告 URL**：
  - [GHSA-7g7r-gx96-252g](https://github.com/advisories/GHSA-7g7r-gx96-252g) — electron-updater: Uncontrolled search path elements within `AppImage` built by `app-builder-lib`

### EXC-2026-002 — `builder-util-runtime`（dev / high / 到期 **2027-04-30**）

- **负责人**：desktop-release（桌面与发布维护）
- **可达性**：构建期：electron-builder 24 链内的 builder-util-runtime 9.2.4；运行时由 electron-updater 6.8.12 带入的 9.7.1 已修复。
- **处置/缓解**：随 electron-builder 26 大版本升级（MDH-H-002-B）修复。
- **复核工单**：MDH-H-002-B（Electron / electron-builder 大版本升级，v0.13.0）
- **公告 URL**：
  - [GHSA-p2f4-r6v6-j797](https://github.com/advisories/GHSA-p2f4-r6v6-j797) — electron-updater: Cross-origin redirect leaks `PRIVATE-TOKEN` and mixed-case `Authorization` credentials in `builder-util-runtime`

### EXC-2026-003 — `electron`（dev / high / 到期 **2027-04-30**）

- **负责人**：desktop-release（桌面与发布维护）
- **可达性**：随安装包分发的运行期组件（devDependency 由 electron-builder 打入 app）。当前只加载本地打包页面与 127.0.0.1 WebUI，不加载远程内容；公告多针对远程内容/特定 API，本项目未逐项验证其可利用性。按 MDH-H-002-B 在 v0.13.0 升级 Electron 45.x 时统一消除。
- **处置/缓解**：v0.13.0 升级 Electron 后重跑门禁，并删除本例外；未升级前禁止新增加可加载远程内容的入口。
- **复核工单**：MDH-H-002-B（Electron / electron-builder 大版本升级，v0.13.0）
- **公告 URL**：
  - [GHSA-2p8c-gr87-2676](https://github.com/advisories/GHSA-2p8c-gr87-2676) — Electron: SameSite cookie restrictions are not applied to windows opened from links
  - [GHSA-3c8v-cfp5-9885](https://github.com/advisories/GHSA-3c8v-cfp5-9885) — Electron: Out-of-bounds read in second-instance IPC on macOS and Linux
  - [GHSA-3qxv-5xgr-q7w9](https://github.com/advisories/GHSA-3qxv-5xgr-q7w9) — Electron: Frame subscription trusts GPU-supplied frame geometry
  - [GHSA-4f78-qhmw-8j8m](https://github.com/advisories/GHSA-4f78-qhmw-8j8m) — Electron: DevTools JavaScript Injection via Unsanitized Dock State Parameter
  - [GHSA-4p4r-m79c-wq3v](https://github.com/advisories/GHSA-4p4r-m79c-wq3v) — Electron: HTTP Response Header Injection in custom protocol handlers and webRequest
  - [GHSA-532v-xpq5-8h95](https://github.com/advisories/GHSA-532v-xpq5-8h95) — Electron: Use-after-free in offscreen child window paint callback
  - [GHSA-5c9j-mhmv-5xgx](https://github.com/advisories/GHSA-5c9j-mhmv-5xgx) — Electron: shell.openPath path validation bypass via embedded null byte
  - [GHSA-5rqw-r77c-jp79](https://github.com/advisories/GHSA-5rqw-r77c-jp79) — Electron: AppleScript injection in app.moveToApplicationsFolder on macOS
  - [GHSA-8337-3p73-46f4](https://github.com/advisories/GHSA-8337-3p73-46f4) — Electron: Use-after-free in WebContents fullscreen, pointer-lock, and keyboard-lock permission callbacks
  - [GHSA-9899-m83m-qhpj](https://github.com/advisories/GHSA-9899-m83m-qhpj) — Electron: USB device selection not validated against filtered device list
  - [GHSA-98mx-cjp9-gchm](https://github.com/advisories/GHSA-98mx-cjp9-gchm) — Electron: Extension tabs.query returns tab URLs and titles without the tabs permission
  - [GHSA-997q-gvvc-jwmx](https://github.com/advisories/GHSA-997q-gvvc-jwmx) — Electron: openExternal permission requests can be attributed to the wrong origin
  - [GHSA-9f4c-93c8-jc8g](https://github.com/advisories/GHSA-9f4c-93c8-jc8g) — Electron: Sandboxed iframe can bypass the allow-popups restriction via the OpenURL navigation path
  - [GHSA-9pf5-hg6p-4pwp](https://github.com/advisories/GHSA-9pf5-hg6p-4pwp) — Electron: Permission Check Handler Receives Main Frame Origin Instead of Requesting Iframe Origin
  - [GHSA-9qh4-3jw8-366w](https://github.com/advisories/GHSA-9qh4-3jw8-366w) — Electron: <webview> can enable Node.js integration in Web Workers despite embedder restrictions
  - [GHSA-9w97-2464-8783](https://github.com/advisories/GHSA-9w97-2464-8783) — Electron: Use-after-free in download save dialog callback
  - [GHSA-9wfr-w7mm-pc7f](https://github.com/advisories/GHSA-9wfr-w7mm-pc7f) — Electron: Renderer command-line switch injection via undocumented commandLineSwitches webPreference
  - [GHSA-f2r8-jv7c-xqmp](https://github.com/advisories/GHSA-f2r8-jv7c-xqmp) — Electron: DevTools embedder handler executes arbitrary files via shell open
  - [GHSA-f37v-82c4-4x64](https://github.com/advisories/GHSA-f37v-82c4-4x64) — Electron: Crash in clipboard.readImage() on malformed clipboard image data
  - [GHSA-f3pv-wv63-48x8](https://github.com/advisories/GHSA-f3pv-wv63-48x8) — Electron: Named window.open targets not scoped to the opener's browsing context
  - [GHSA-ff2p-hmqr-hxm4](https://github.com/advisories/GHSA-ff2p-hmqr-hxm4) — Electron: contextBridge object copy honors prototype setters
  - [GHSA-fw47-9c62-h3vw](https://github.com/advisories/GHSA-fw47-9c62-h3vw) — Electron: HID and USB permission checks can be attributed to the wrong origin
  - [GHSA-gr2m-v5gq-v685](https://github.com/advisories/GHSA-gr2m-v5gq-v685) — Electron: Windows opened from a sandboxed top-level document do not inherit its sandbox restrictions
  - [GHSA-h3v5-h239-pg29](https://github.com/advisories/GHSA-h3v5-h239-pg29) — Electron: Off-screen rendering on macOS trusts GPU-supplied frame geometry
  - [GHSA-h7rp-cf8h-j98x](https://github.com/advisories/GHSA-h7rp-cf8h-j98x) — Electron: Context isolation bypass via Function.prototype.bind hijack
  - [GHSA-hq2x-r82h-9wj4](https://github.com/advisories/GHSA-hq2x-r82h-9wj4) — Electron drops inherited HTML sandbox restrictions for popups opened through OpenURLFromTab
  - [GHSA-j84w-jfhq-vhvj](https://github.com/advisories/GHSA-j84w-jfhq-vhvj) — Electron: File and HTTP protocol handlers allow cross-origin reads without corsEnabled
  - [GHSA-jfqx-fxh3-c62j](https://github.com/advisories/GHSA-jfqx-fxh3-c62j) — Electron: Unquoted executable path in app.setLoginItemSettings on Windows
  - [GHSA-jjp3-mq3x-295m](https://github.com/advisories/GHSA-jjp3-mq3x-295m) — Electron: Use-after-free in PowerMonitor on Windows and macOS
  - [GHSA-jm7p-cc5g-qwxx](https://github.com/advisories/GHSA-jm7p-cc5g-qwxx) — Electron: Parent process code-sign check is spoofable
  - [GHSA-jr5w-w6x2-84p9](https://github.com/advisories/GHSA-jr5w-w6x2-84p9) — Electron: Mitigation for compromised eMudhra intermediate certificates
  - [GHSA-m55f-7gqj-fr98](https://github.com/advisories/GHSA-m55f-7gqj-fr98) — Electron: Extension tab APIs operate across session boundaries
  - [GHSA-mwmh-mq4g-g6gr](https://github.com/advisories/GHSA-mwmh-mq4g-g6gr) — Electron: Registry key path injection in app.setAsDefaultProtocolClient on Windows
  - [GHSA-p2rr-rvmm-c5fp](https://github.com/advisories/GHSA-p2rr-rvmm-c5fp) — Electron: Sandboxed iframes can launch external protocol handlers
  - [GHSA-pfmc-3mgc-p6fp](https://github.com/advisories/GHSA-pfmc-3mgc-p6fp) — Electron: Off-screen rendering trusts GPU-supplied geometry over shared-memory size
  - [GHSA-r5p7-gp4j-qhrx](https://github.com/advisories/GHSA-r5p7-gp4j-qhrx) — Electron: Incorrect origin passed to permission request handler for iframe requests
  - [GHSA-v3j7-r9gq-3gjw](https://github.com/advisories/GHSA-v3j7-r9gq-3gjw) — Electron: Custom protocol with supportFetchAPI but not corsEnabled allows cross-origin reads
  - [GHSA-v64r-4m7r-3mvq](https://github.com/advisories/GHSA-v64r-4m7r-3mvq) — Electron: HTTP redirect followed into local file loader
  - [GHSA-v93f-fgjr-hjrj](https://github.com/advisories/GHSA-v93f-fgjr-hjrj) — Electron: window.open features string controls some window options considered privileged
  - [GHSA-vmqv-hx8q-j7mg](https://github.com/advisories/GHSA-vmqv-hx8q-j7mg) — Electron has ASAR Integrity Bypass via resource modification
  - [GHSA-vv43-5jgx-7qv8](https://github.com/advisories/GHSA-vv43-5jgx-7qv8) — Electron: Local race condition in Squirrel.Mac update installation on macOS
  - [GHSA-x562-297c-g43g](https://github.com/advisories/GHSA-x562-297c-g43g) — Electron: Pointer lock permission requests can be attributed to the wrong frame
  - [GHSA-x8rc-wpg4-grpf](https://github.com/advisories/GHSA-x8rc-wpg4-grpf) — Electron: Cross-origin iframe can position native autofill popup
  - [GHSA-xj5x-m3f3-5x3h](https://github.com/advisories/GHSA-xj5x-m3f3-5x3h) — Electron: Service worker can spoof executeJavaScript IPC replies
  - [GHSA-xwr5-m59h-vwqr](https://github.com/advisories/GHSA-xwr5-m59h-vwqr) — Electron: nodeIntegrationInWorker not correctly scoped in shared renderer processes

### EXC-2026-004 — `extract-zip`（dev / high / 到期 **2027-04-30**）

- **负责人**：desktop-release（桌面与发布维护）
- **可达性**：仅构建期：Electron 下载/解压阶段（@electron/get postinstall）使用；不处理用户上传的归档。
- **处置/缓解**：随 Electron 45 升级（MDH-H-002-B）修复。
- **复核工单**：MDH-H-002-B（Electron / electron-builder 大版本升级，v0.13.0）
- **公告 URL**：
  - [GHSA-7pqw-9j4j-h8q3](https://github.com/advisories/GHSA-7pqw-9j4j-h8q3) — extract-zip allows arbitrary file writes through symlink archive entries
  - [GHSA-jmr9-qjv8-65gv](https://github.com/advisories/GHSA-jmr9-qjv8-65gv) — extract-zip unvalidated symlink path traversal

### EXC-2026-005 — `glob`（dev / moderate / 到期 **2027-04-30**）

- **负责人**：desktop-release（桌面与发布维护）
- **可达性**：仅构建期（electron-builder 依赖的 glob 7.x），不随安装包分发。
- **处置/缓解**：随 electron-builder 26 大版本升级（MDH-H-002-B）修复。
- **复核工单**：MDH-H-002-B（Electron / electron-builder 大版本升级，v0.13.0）
- **公告 URL**：
  - [GHSA-c6wh-w8c3-cv3g](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g) — Glob: Absolute `ignore` pattern silently bypassed when `root`/`cwd` path contains braces

### EXC-2026-006 — `tar`（dev / critical / 到期 **2027-04-30**）

- **负责人**：desktop-release（桌面与发布维护）
- **可达性**：仅构建期：electron-builder 解包构建工具链/归档时使用（node_modules 内的 tar@6.2.1）；CI 只在受信任 tag / 受保护分支执行，不处理用户上传的归档。
- **处置/缓解**：随 electron-builder 升级（MDH-H-002-B）修复；不把 tar 暴露给不可信归档。
- **复核工单**：MDH-H-002-B（Electron / electron-builder 大版本升级，v0.13.0）
- **公告 URL**：
  - [GHSA-23hp-3jrh-7fpw](https://github.com/advisories/GHSA-23hp-3jrh-7fpw) — node-tar: Decompression/parse DoS via unlimited input
  - [GHSA-343g-5v7x-x325](https://github.com/advisories/GHSA-343g-5v7x-x325) — node-tar: Uncapped linkpath drives quadratic getDirs in async path reservation causing uncatchable OOM DoS
  - [GHSA-34x7-hfp2-rc4v](https://github.com/advisories/GHSA-34x7-hfp2-rc4v) — node-tar Vulnerable to Arbitrary File Creation/Overwrite via Hardlink Path Traversal
  - [GHSA-5qxq-cgm8-6j7r](https://github.com/advisories/GHSA-5qxq-cgm8-6j7r) — node-tar async extract: deep symlink linkpath reaches quadratic getDirs, causing uncatchable heap-exhaustion DoS
  - [GHSA-7c32-79xj-j3jp](https://github.com/advisories/GHSA-7c32-79xj-j3jp) — node-tar: A small archive exhausts memory or CPU through path-reservation bookkeeping
  - [GHSA-83g3-92jg-28cx](https://github.com/advisories/GHSA-83g3-92jg-28cx) — Arbitrary File Read/Write via Hardlink Target Escape Through Symlink Chain in node-tar Extraction
  - [GHSA-8qq5-rm4j-mr97](https://github.com/advisories/GHSA-8qq5-rm4j-mr97) — node-tar is Vulnerable to Arbitrary File Overwrite and Symlink Poisoning via Insufficient Path Sanitization
  - [GHSA-8x88-c5mf-7j5w](https://github.com/advisories/GHSA-8x88-c5mf-7j5w) — node-tar: Negative tar entry size causes infinite loop in archive replace
  - [GHSA-9239-v992-p74f](https://github.com/advisories/GHSA-9239-v992-p74f) — node-tar: Denial of service via unbounded memory allocation bypassing maxDecompressionRatio
  - [GHSA-9hmx-4f52-v64x](https://github.com/advisories/GHSA-9hmx-4f52-v64x) — node-tar: Decompression within the ratio limit is buffered in memory without backpressure, and zero-size entries queue without bound
  - [GHSA-9ppj-qmqm-q256](https://github.com/advisories/GHSA-9ppj-qmqm-q256) — node-tar Symlink Path Traversal via Drive-Relative Linkpath
  - [GHSA-ffhw-4r4q-5cwv](https://github.com/advisories/GHSA-ffhw-4r4q-5cwv) — node-tar: Global PAX extended header injects attacker-controlled linkpath into tar.Parser entries, bypassing strict-mode validation
  - [GHSA-gvrf-jx37-rjv5](https://github.com/advisories/GHSA-gvrf-jx37-rjv5) — node-tar: Symlink linkpath escape check is lexical: '..' after an in-archive symlink creates symlinks outside the extraction directory
  - [GHSA-gvwx-54wh-qm9j](https://github.com/advisories/GHSA-gvwx-54wh-qm9j) — node-tar: Uncaught Exception DoS via NUL byte in PAX path/linkpath records
  - [GHSA-hqgx-p3r3-2cfg](https://github.com/advisories/GHSA-hqgx-p3r3-2cfg) — node-tar: SymbolicLink extraction escapes the extraction directory on non-Windows hosts via a backslash separator differential
  - [GHSA-mhqm-9wj8-w7r4](https://github.com/advisories/GHSA-mhqm-9wj8-w7r4) — node-tar: Symlink containment bypass via nested symlink + '..' (lexical linkpath check)
  - [GHSA-mpg7-vg3p-wc3m](https://github.com/advisories/GHSA-mpg7-vg3p-wc3m) — node-tar: Newline injection in PAX extended-header records enables entry-attribute forgery (path overwrite → npm postinstall RCE on Windows)
  - [GHSA-qffp-2rhf-9h96](https://github.com/advisories/GHSA-qffp-2rhf-9h96) — tar has Hardlink Path Traversal via Drive-Relative Linkpath
  - [GHSA-qv2w-fc3h-pm27](https://github.com/advisories/GHSA-qv2w-fc3h-pm27) — node-tar: Archive framing differential from PAX size still being applied to GNU/PAX meta entries via ReadEntry and related size/precedence inconsistencies
  - [GHSA-r292-9mhp-454m](https://github.com/advisories/GHSA-r292-9mhp-454m) — node-tar: Uncontrolled recursion in mapHas/filesFilter allows uncatchable stack-overflow DoS via crafted long-path tar with member selection
  - [GHSA-r6q2-hw4h-h46w](https://github.com/advisories/GHSA-r6q2-hw4h-h46w) — Race Condition in node-tar Path Reservations via Unicode Ligature Collisions on macOS APFS
  - [GHSA-vmf3-w455-68vh](https://github.com/advisories/GHSA-vmf3-w455-68vh) — node-tar applies PAX size override to intermediary GNU long-name/long-link headers, causing tar parser interpretation differential (file smuggling)
  - [GHSA-w8wr-v893-vjvp](https://github.com/advisories/GHSA-w8wr-v893-vjvp) — node-tar: Process crash via PAX numeric path type confusion
  - [GHSA-wpwg-r92p-fjjh](https://github.com/advisories/GHSA-wpwg-r92p-fjjh) — node-tar: Incomplete NUL-byte truncation in ustar, GNU, and PAX names causes name differentials and async crashes
  - [GHSA-xm6h-2993-3ch9](https://github.com/advisories/GHSA-xm6h-2993-3ch9) — node-tar PathReservations.getDirs() quadratic memory amplification via unbounded symlink linkpath depth — uncatchable OOM process kill

## 门禁口径（fail-closed）

```bash
node scripts/dependency-audit.mjs          # production 与 dev/build 双口径；任何未登记/过期公告 → exit 1
node scripts/desktop-sbom.mjs              # 生成 desktop/sbom.json（不入库，CI artifact）
```

- production（`npm audit --omit=dev`）与 dev/build 分开统计，**两栏都不允许未登记公告**；
- 例外必须带 `advisories` + `urls` + `owner` + `expires` + `reachability`，缺字段直接红；
- 到期日（2027-04-30）后若公告仍在 → 门禁红；必须完成 MDH-H-002-B（Electron 45 / electron-builder 26 大版本升级）并删掉对应例外；
- **本版不做 Electron 大版本升级**（MDH-H-002-B，v0.13.0）；SBOM 绑定 git commit 与 `desktop/package-lock.json` 的 sha256，由 `.github/workflows/dependency-audit.yml` 上传 artifact；
- 修复动作：`npm audit fix`（非 `--force`）+ `desktop/package.json` 的 `overrides.electron-updater.semver=7.8.6`；`cd desktop && npm ci --no-audit --no-fund` 可复现安装，`npx electron-builder --dir` 本机 macOS arm64 打包通过（三平台签名/公证/更新回归不在本机验证范围）。
