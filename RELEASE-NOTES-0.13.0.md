# MingDao Harness v0.13.0 发布说明

> 状态：**已验证**（tag `v0.13.0`）
> 主题：**审计驱动的 UI/UX 收口**（可访问性 / 窄屏 / 应用模式可视化 / 费用 / 视觉门禁）+ **Electron 45 升级** + 剩余 P1
> 性质：**minor**（含 Electron 大版本；engines Node ≥22.12）
> 依据：`docs/PLAN-v0.13.0.md`、`docs/AUDIT-v0.12.5-TRIAGE.md`；审计材料 `v0.12.5审计/`

---

## 1. UI / 可访问性（U1）

- **统一 overlay/focus 管理器**：8 个 overlay + prompt/confirm/alert + 右键/交付物菜单统一走 `openOverlay/closeOverlay` ——
  `role="dialog"|"alertdialog"` + `aria-modal` + `aria-labelledby`、打开保存焦点/关闭还原、Tab 焦点循环、背景 `inert`、
  Esc 栈式关闭、删除确认默认聚焦「取消」。
- **表单 label**：设置 39/39、全站 50/50 控件有可计算名字（`viewmodel.auditFormLabels`），提示挂 `aria-describedby`
  （审计实测原为 33/34 无 label）。
- **运行条 live 区拆分**：`runStrip` 不再 `aria-live`；新增 visually-hidden `#srStatus` 只播阶段变化（同一状态 30 次 → 0 次播报）；
  秒表与停止按钮不在 live 区。
- **语义**：`#chat` `role="log"`、skip-link、图标按钮 `aria-label`、复制代码块改真 `<button>`。
- **空态修复**：无 Key 的 banner 移到 `#chat` 外（`#bannerSlot`）→ 三张示例卡 + 模型/工作空间 chip 恢复可见；术语「模型与端点」。

## 2. 窄屏 / 移动端（U2，报告1 §6.3 P0）

- **390px 可用**：`<560` composer 两行（`#input` 374px 宽、`min-width:240`；发送键 68×44 不折行）；顶栏收敛 `☰ / 标题 / ⋯`
  （⋯ 内：运行 / ⌘K / 设置 / 主题 / 更新）。
- **窄屏右栏/左栏**：常驻「运行」入口（态点 + 任务数）→ `<1100` 覆盖式 drawer（4 tab + 交付物）；
  900–1180 左栏 48→240 覆盖展开且会话标题可读；触控 ≥44px；`theme-color` 随主题。
- 真实手机浏览器 / 读屏**未真机验收**（本机 Electron 视口验证）。

## 3. 应用模式可视化 / 费用（U3）

- **历史协议块组件**：thinking 折叠（字数）、搜索卡（含错误态）、阅读卡（不暴露 signature）、引用编号互跳、拒答、
  未知块「暂不支持的协议块」；XSS 转义；旧纯文本会话原路径不变 —— `[object Object]` 不再出现。
- **数据去向条**：全局配置 开/关 · 本轮 开/关 · 实际模型 · 发往 DeepSeek；配置硬关时禁用本轮开关并说明原因。
- **模型回落 banner** + 「恢复原模型」。
- **费用**：`usageUnknown` → 「未知」/「部分费用未知」；六行明细 tokens/搜索/抓取/文件/ASR/TTS；
  缺价/缺页数 → 「未完整计价」（绝不 ¥0）；日上限注明「只覆盖已记录费用」；应用模式附件限制提示。
- **成本模型（H-03）**：`costBreakdown` + `complete` + `missing` + `pricesVerified:false` + `pricedAt`；
  服务端搜索/抓取 2026-11-18 起仅在 token 内计费；ASR `duration_ms`→秒、TTS 计费字符已接线；`cachestats` 记录；
  **价格来自官方文档（2026-12-16 口径，文档访问 2026-12-26），未与真实账单核对**。

## 4. 视觉门禁（U5）

- 新 `scripts/ui-visual-check.mjs`：**4 组合**（1440×900 暗/亮、1000×800、390×844@2x）× **5 屏**真实 Electron 断言
  （页面错误 / 截图尺寸 / 主题 / 无横向溢出 / 关键 DOM / 390 输入≥240 + 可输入 + 发送单行 / 1000 运行入口）→ `report.json`。
  **不做像素 hash**（跨环境字体渲染不稳定；改断言稳定量，文档已写明）。
- 新 `.github/workflows/visual.yml`（ubuntu + xvfb-run + Electron 45）；`scripts/ui-shot.mjs` 适配 Electron 45。
- **CI 已实跑**（run 51947904379，ubuntu-latest + xvfb-run + Electron 45.8.2）：**4 组合 / 20 屏 / 93 断言全过**（约 1m24s）。首次实跑发现并修了 2 处环境问题：Electron 45 的 npm 包无 postinstall（改显式 `install.js`）；Linux 下 `electron --version` 撞 userns sandbox（改 `ELECTRON_RUN_AS_NODE` 探针）。另遇一次 CI 环境 flake：run 51949959796 attempt 1 首组合 `desktop-dark` 报 `ui-shot exit=5 · UnknownVizError`（Chromium viz 初始化；同 run 后 3 组合与上一 run 4/4 均过）→ `rerun-failed-jobs` attempt 2 通过（v0.13.1 加自动重试）。权限确认/预览/费用/读屏未纳入。

## 5. 运行时 / 依赖（MDH-H-002-B）

- **Electron 31 → 45.8.2**、**electron-builder 26.18.1**、electron-updater 6.8.12；overrides tar 8.2.1 / minimatch 11.0.27 / semver 7.8.6。
- desktop `npm audit` **10 → 0**；6 条旧例外全部删除（例外清单为空，门禁仍 fail-closed）。
- main.js 兼容：`console-message` / `will-navigate` 优先新事件字段（旧位置参数兜底）；builder 26 `mac.notarize: true`；build job Node 20→22；engines ≥22.12。
- 本机 macOS arm64 `electron-builder --dir --mac` 成功 + 启动 smoke 通过（`MINGDAO_DESKTOP_SMOKE_OK`）。
- **Electron 45 无 postinstall**：npm 包不再自动下载二进制（package.json 无 scripts，改由 bin `install-electron` 显式装）→ 本机 `npm start` / `ui-shot` 需先 `node desktop/node_modules/electron/install.js`（visual.yml 已加该步）；`electron-builder` 打包自行下载 Electron（`downloadElectronArtifactZip`，未配 `electronDist`），不依赖 npm electron 的 `dist/` → desktop.yml build 无需该步。
- **未验证**：Windows NSIS / Linux AppImage+deb 构建、签名/公证、真实更新「下载→安装→重启」、Windows/Linux 真机。

## 6. 安全中危（报告1 M-03/M-04/M-06/M-07）+ H-08

| 项 | 修复 |
| --- | --- |
| **M-03** 权限匹配器 | `bash -c --`、`cmd /k|/r`、PowerShell `-e/-EncodedCommand`（base64 解码）归一；allow 路径 realpath / URL 归一化，拒 `..` / userinfo / 借主机名 |
| **M-04** provider SSRF | 新 `providers/guarded-fetch.js`：逐跳校验、跨源剥 `Authorization`/`x-api-key`、`node:http(s)+lookup` DNS 钉扎（保留 `AbortSignal.reason`）；本地模型仅首跳/同源豁免 |
| **M-06** Pack 指纹 | `skillDirHash` 记 symlink 类型 + 目标；外指链接拒 trust / 判 symlink-escape |
| **M-07** 旧 sha256 口令 | `verifyPassword` → `{ok, needsRehash}`；成功配对后锁内新盐写 scrypt + credentialVersion+1（不吊销既有设备） |
| **H-08** 只读子代理 fetch | allowed 集改从 `READONLY_TOOLS` 派生（不含 fetch/NET_TOOLS/写工具）；schema 同源；`READONLY_TIER_SET` 从权限引擎派生（单一来源） |

## 7. 事件 / 调度 / CLI

- **H-06 子代理事件作用域**：`scope:'subagent'` + `agentId`；重放 / 摘要 / 悬空 / event-parity 只认 main；审计仍可读（`readEvents/readAfter` 保留 scope）；旧无 scope 事件 = main。
- **M-02（报告1）调度权限闸门**：新 `web/permission-gate.js` `resolveExplicitPermission`，chat/config/schedule 共用 →
  无令牌 + 基线非 auto 的 schedule `auto` **403**（先拦不落盘）；worker 复核降级。
- **MDH-M-004 CLI 长生成**：4 MiB 有界缓冲（丢最早 delta + `truncatedByBuffer`）、TTY 阶段提示（stderr）、
  SIGINT abort（<1s exit 130）、拒答/取消不泄漏；`--json` 不受污染。

## 8. 工程 / 门禁

- **Windows**：`sync.js readLocalBootstrapCode` 补 `lstat` + `dev/ino` → `sync-registration-hardening` Windows 基线绿 →
  移除 batch66 / batch101 ⑤⑦ 的 Windows skipWhen（恢复这两处 Windows 可观测性）；`test/mutate/README.md` 判据段改为 M-11 实际口径。
- **变异计数正则**：`doc-lint`/`preflight` 原来只认 `/^\s{2}name:'/` → 漏掉 batch119（双引号 + 4 空格）等 → 改 `/^\s*name:\s*['"]/`（实际 1267）。
- **CI**：审计修复批套件步 15 → **25**（Linux 腿）；新 `visual` workflow。
- **门禁（本机）**：`run-all` **99 套 / 99 通过**；变异 **1267 条**（输出见下方发布验证）；
  typecheck / strict / preflight / doc-lint / smoke 全绿；覆盖率 **75.8%**（CI ubuntu20 实测 26682/35211 code-lines，基线 74.8%，**+1.0pp**；all-lines 53% / functions 82.5%）。
- **CI 实测**：五腿（Node 18/20/22 + Windows + macOS）全绿 **42m23s**（run 51949959761，attempt 1）；dependency-audit ✓；`visual` 4 组合 / 20 屏 / 93 断言 ✓（attempt 2 rerun 通过）；25 套件步在 3 条 Linux 腿通过；Windows shuffle 后 shard3 27 批全过。
- **v0.13.1 待办**：U4 长会话虚拟化 / SSE 断线恢复；**H-07** 生成中切会话；**M-08** Web 应用模式附件；
  U6（app.js 拆分、Markdown 解析器合并、设置分组、四态能力矩阵）；结构拆分；真实线上/真机验收。

## 9. 升级须知

- Node **≥22.12**（Electron 45 / electron-builder 26 要求）；桌面端需重新下载安装（Electron 大版本）。
- CLI：`npm i -g mingdao-harness@0.13.0`；桌面：应用内「检查更新」（旧版 31.x → 45.x 的自动更新路径**未真机验证**，必要时手动重装）。
- v0.12.6 → v0.13.0 无配置格式破坏；旧事件无 scope 视为 main；旧 sha256 同步口令会在下次成功配对时自动升级。
- **本版为 minor**：官方示例 Pack 引擎窗口 `>=0.4.6 <0.13` → `<0.14`（`npm run desktop:sync` 自动放宽）+ `test/smoke.js` 16 处 manifest 夹具窗口同步（v0.11.0 / v0.12.0 同一模式），无配置格式破坏。

## 状态记录

- 2026-12-26T13:34:20.135Z | 状态：已发布 | commit：895c3d04cc498a500565de044011bf2769d32c15 | runner：local/darwin/node24 | by：agent-60 | note：v0.13.0 版本 bump 提交 895c3d0；tag v0.13.0 随此树打
- 2026-12-26T14:36:47.937Z | 状态：已验证 | commit：0f269f05a71581bdaca3a0aaa516769b32d67bb2 | runner：local/darwin/node24 | by：verify-release | note：verify-release：四平台/feed/npm 一致性校验通过
