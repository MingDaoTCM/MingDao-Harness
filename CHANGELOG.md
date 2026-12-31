# 更新日志（Changelog）

本项目自 v0.1.69 起维护变更日志；此前版本（0.1.0–0.1.68）的演进见 git 历史（`git log --reverse`）。


> **已知问题（0.9.0 的 npm 包，桌面安装包不受影响）**：npm 上的 0.9.0 tarball 里
> `packs/example-hello/pack.json` 的引擎窗口仍是 `>=0.4.6 <0.9`（应为 `<0.10`）——
> 恰好排除了 0.9.0 自己，`mingdao pack install example-hello` 会拒绝加载这个示例包。
> 原因：发版时 tag 被重打两次，而 `npm publish` 用了更早的工作树快照；既有门禁只检查工作树，
> 不检查"用户实际拿到的 tarball"。**修正**：新增 `scripts/verify-npm-tarball.mjs`（发布后强制比对
> tarball 与 tag 树的 sha256，已写入 RELEASE-CHECKLIST），并在下一个版本重新发布修正后的包。
> 桌面版 / GitHub Release / feed / 镜像的 0.9.0 **没有**此问题。**已在 v0.9.1 修正 npm 包。**

## v0.16.0（2026-12-31）— 审计止血与地基收口 + 垂域 Pack 受约束第一刀 + 小团队编排 + 缓存分口径/子代理共享前缀 + 图片 hasFiles 修复/Web 文档输入

> **minor**。详见 `RELEASE-NOTES-0.16.0.md`。
>
> - **用户点名（缓存）**：子代理复用主代理同一 system prompt（职责/只读限制作为 `<subagent_delegation>` 追加 user 消息），同模型首请求命中前缀；子代理 usage 仍并入总账，同时记独立子账；命中率按「含子代理总/主代理/子代理」分口径（WebUI 徽标+仪表盘、`/cost`、月度报告、REPL）；旧记录向后兼容（`mainRate===rate`、`subRate===null`）。
> - **用户点名（图片/应用）**：根因 `src/web/app-mode-run.js` 调 `streamAppChat` 未传 `hasFiles` → 缺 `anthropic-beta: files-api-2025-04-14`；修复并真机实测（`docs/LIVE-ACCEPTANCE-0.16.0.md`：带头识别出图中文字 `MDH-0.16`；不带头上游报 `Missing or invalid anthropic-beta header`）。新增 Web 应用模式 PDF/Word/PPT 文档输入（`rich_layout_recognition`，单文档 ≤20MB/合计 ≤36MB）、普通模式 vision 指引（真实可用模型列表）、能力矩阵同步（Files WebUI ✓；ASR/TTS 仍 CLI-only 如实标注）。
> - **审计高优先**：O-0 worker stalled/blocked→failed + 依赖判定 `!stalled`（`workerOutcome`/`dependencySucceeded`）；T-0 AbortSignal 贯穿工具层（工具 ctx 实时只读 `signal` getter；bash 进程组/ MCP `notifications/cancelled` / fetch/safe-fetch/fs/git 中止）；S-1 桌面 js-yaml override → 4.3.3（`dependency-audit` 退出 0、根/desktop audit 0）。
> - **审计中低**：S-2/X-2 长驻进程 `unhandledRejection` 护栏（Web/桌面/调度守护，记录+计数+限频+不退出）；SE-1 schedule/worker 子进程 env 白名单（`proc.js#buildChildEnv` 单源；env-only Key 不再被后台继承）；X-3 hooks 仅严格 `approve` 放行；O-4 恢复改「锁外规划+锁内重读+指纹校验」；A-2 分层倒置（`agent-policy.js`/`constants.js`/`content-projection.js` + 保留 re-export + 结构守卫；并补 `/agent-policy.js` 同源伺服避免浏览器模块链 401）；S-6 SECURITY/CHANGELOG 文档守卫（`doc-lint-security.mjs`）；S-7 bwrap cwd realpath；X-4 技能描述围栏；X-5 压缩摘要结构化定位 + 旧格式兼容。
> - **路线图阶段 1 第一刀**：Pack 受控能力面（`readJson`/`writeJsonAtomic`/`fetch`/`env`/`audit`/`storage`）按 `manifest.permissions` 强制（fs realpath 前缀边界 / net 精确与 `*.` 通配 / env 键白名单，fail-closed，拒绝告警+审计）；`pack verify --isolation`（纯静态）/`--runtime`（先报告再执行）；`examples/packs/tcm-intake` opt-in 参考 Pack（5 工具/5 约束/9 评测样例）；受控 API 强制 ≠ 进程沙箱（同进程直接 `node:fs`/`fetch`/`process.env` 仍未拦截，遗留）。`team` 工具：2–5 角色并行 fan-out/fan-in（部分失败/截断显式标注）——最小可用，无 DAG/跨轮记忆。
> - **结构**：按实测下调 `createAgent 1586→1562`、`runTurnInner 1347→1333`、`runWebServer 986→985`、`handleChat 673→670`、`runRepl 687→683`（抽 `makeTurnPerf`/`createKernelCtxFactory`/`costBoxLines`）。
> - 门禁：run-all **133/133**、smoke exit 0、视觉 **108/108**、变异 **1670 → 1857 条 / 129 → 136 批**（+7 批 187 条；重锚 batch24/71/113/143）、真机 live 图片链路通过；CI 见 `RELEASE-NOTES-0.16.0.md`。
> - **CI 实测**（run 52961555640 @d7eff21 attempt 1）：六腿全绿 35m12s（含 macOS 26m59 / playwright-e2e 41s 4 passed）、audit ✓、visual 108/108、coverage code-lines **77.2%**（31413/40689，+2.4pp）；本机全量变异 **4/4 片全中**（136 批 1857 条）。
> - **发布方式偏离（RELEASE-POLICY §2，按 §7 记录）**：v0.16.0（minor）未走 RC soak 直接发布正式版（同 v0.14.0/v0.15.0；RC 工具链仍未落，S-5 继续列 v0.17.0 前置）。

## v0.15.0（2026-12-30）— v0.14.2 审计修复（R-01..R-09 / RR-2..RR-6）+ 输入框 UI 去重 + M-08 结构拆分（agent.js）+ Playwright e2e + live 契约扩展 + 修复「关于」版本

> **minor**。详见 `RELEASE-NOTES-0.15.0.md`。
>
> - **修复「关于」版本获取失败（用户点名）**：桌面壳打包态 `/api/version` 相对解析到 `Resources/package.json`（不存在）→ 恒空。`desktop/main.js` 注入 `MINGDAO_VERSION`，`misc.js` 优先读 env 回退 package.json。
> - **审计 P0/P2**：SECURITY.md 支持版本刷 0.14.x、docs/CONFIG(.en).md 补 appApi 四字段、coverage-baseline 元数据刷新（110→112 / 76.1%）、npm OIDC/tag 签名启用步骤写入 RELEASE-POLICY §9。
> - **回归修复**：RR-2 bwrap cwd∈~/.mingdao 单文件/子目录遮蔽；RR-3 跨模式投影真实 compact 回归；RR-5 prompt-enhance 记账失败留痕；RR-6 CSP img-src 口径明确。
> - **输入框 UI 去重/反馈**：删 #enhanceMeta、统一停止符号 ■、附件 pending、空输入禁发、插话 toast、appModePop role=region（batch141）。
> - **M-08（agent.js 一半）**：createAgent 2220→1586、runTurnInner 1707→1347；抽出 `agent-tasks.js`/`agent-loop.js`（batch140；15 个既有批重锚）。
> - **Playwright e2e**：@playwright/test 4 条旅程 + CI 腿；**live 契约**：read_url/title/refusal（限 10 次真实请求）。
> - 门禁：run-all **126/126**、变异 **1652 → 1670 条 / 129 批**、视觉 108/108；CI 实测（run 52779661714 @7003b87 attempt 2）六腿全绿 47m16s（含 macOS 16m54 / playwright-e2e 51s 真 Chromium 4/4）、coverage 76.3%（29725/38942）；详见 `RELEASE-NOTES-0.15.0.md` §6。
> - **发布方式偏离（RELEASE-POLICY §2，按 §7 记录）**：v0.15.0（minor）**未走 `v0.15.0-rc.N` + ≥24h soak、直接发布正式版**。原因：本仓 RC 工具链尚不存在（install.sh 版本正则只认 X.Y.Z、desktop publish 不标 prerelease、verify-release/feed/官网/镜像/公告均按正式版设计）；已过周三窗口；门禁充分（六腿含 macOS、playwright 4/4、visual 108/108、变异 1670/129、coverage 76.3%）；先例 v0.14.0/v0.13.0 直接发。**纠正**：RC 预发流程脚本化列入后续 v0.15.x/运维待办（详见 `RELEASE-NOTES-0.15.0.md` §8）。
> - **未做**：app.js/viewmodel.js 前端拆分、tsconfig exclude 清空、L-05 注释考古/RELEASE-NOTES 迁移；真机（macOS Squirrel/bwrap/快捷键/菜单）与真实 live 待验证。

## v0.14.2（2026-12-30）— v0.14.1 内容首发（tag v0.14.1 未发布）+ batch135 锚点版本无关化 + tar 8.2.3

> **patch（紧急修复）**。v0.14.2 = v0.14.1 的全部修复内容（macOS 桌面版「立即重启安装」空转 + 帮助 5 项界面找不到 + app-cost-breakdown 高峰时段 flaky）**+** `bb5e1a4`（`test/mutate/batch135` ⑰⑱ 锚点版本无关化，test-only）**+** `a84e530`（`tar` override 8.2.1 → 8.2.3，修 GHSA-h4px-73qx-fmc4，low，dev/build 链）。
>
> **v0.14.1 未发布说明**：tag `v0.14.1` 曾指 commit `cdea08b` 并已推三平台，但 Desktop tag run（`52662038880`）中四台 build 与 `test` 均通过、`mutate (3)` 因 **test-only 变异锚点**（`batch135` ⑰⑱ 写死了 README 的 `v0.14.0`，bump 到 0.14.1 后「变异点未找到」）失败 → `publish` skipped。**无任何产物发布**（无 GitHub Release、无 npm 0.14.1、无 feed/签名、无官网下载区、无镜像、无论坛公告）。按 `docs/RELEASE-POLICY.md`「禁止移动已发布 tag；有问题发修正版本」+ 本仓先例 **v0.6.36 → v0.6.37**：保留 `v0.14.1` tag 不移动、视为未发布，**以 v0.14.2 首发**。
>
> **升级注意（macOS）**：v0.13.2 / v0.14.0 的 macOS 版自身带着第 1 项的缺陷，**无法应用内升到 v0.14.2**——请手动下载 **v0.14.2** 的 dmg 覆盖安装一次（数据/配置保留）；装到 v0.14.2 之后自动更新恢复正常。Windows / Linux 不受影响。
>
> - **macOS 更新「立即重启安装」不重启不安装**（v0.13.2 引入的回归；Linux/Windows 正常）：`MacUpdater` 只在 `!autoInstallOnAppQuit` 时于 `quitAndInstall()` 触发 Squirrel 拉包，而 v0.14.0 确认时按 `confirmed` 把它置回 `true` → 空转。修：`update-verify.js` 新增 `autoInstallOnAppQuitForConfirm(state, platform)`（macOS 恒 false、Win/Linux 沿用状态机）；`main.js` 确认分支改用。M-05(a) 安全语义不变（入口/验签/拒绝/取消仍 false；确认前不拉包）。
> - **帮助 5 项（官网/检查更新/文档/问题反馈/关于）界面找不到**：桌面壳恢复顶栏 `?` 帮助入口（不再隐藏；与原生「帮助」菜单并存，5 项同序）；桌面壳内帮助菜单/顶栏 `⤓` 的「检查更新」改走主进程真实检查（preload `checkForUpdates` → IPC `mdh:check-updates`，受信发送方校验）；`autoHideMenuBar` / `setMenuBarVisibility` 仅 Windows/Linux（macOS 系统菜单栏永不隐藏）。
> - 回归：`test/desktop-update-guard.js` 新增 ⑬（含真实 `MacUpdater` 行为级夹具：重现旧 bug + 修复后拉包/安装次数）；`prompt-enhance`、`desktop-menu-help` 新契约；`desktop-origin-ipc`/`desktop-file-actions` preload 白名单 3→4 键；变异 `batch138`（13 条）、`batch139`（17 条），重锚 `batch125 ⑦`/`batch133 ⑲⑳`/`batch134 ㉔`；`batch135 ⑰⑱` 锚点版本无关化（v0.14.1 事故根因，test-only）。
> - **依赖**：`tar` override 8.2.1 → **8.2.3**（GHSA-h4px-73qx-fmc4，low，Windows symlink；仅 dev/build 链；desktop 全量/`--omit=dev` audit 均 0）。
> - 门禁：run-all **126/126**、变异 **1652 条 / 127 批**（4/4 片全中）、视觉 108/108；CI/发布实测见 `RELEASE-NOTES-0.14.2.md`。测试时段 flaky 修复（test-only）：`app-cost-breakdown` 高峰时段按 OFFPEAK 期望断言 token 价必红 → 该段 `Date.now` 临时钉 OFFPEAK，不改产品计价口径。

## v0.14.1（2026-12-30）— 用户反馈两项修复（patch/紧急修复）：macOS 桌面版「立即重启安装」空转 + 帮助 5 项界面找不到（**未发布；由 v0.14.2 首发**）

> **patch（紧急修复）**。无新配置/协议/数据结构、不改 packs；只修缺陷 + 同步测试/文档。详见 `RELEASE-NOTES-0.14.1.md`。
>
> **升级注意（macOS）**：v0.13.2 / v0.14.0 的 macOS 版自身带着第 1 项的缺陷，**无法应用内升到 v0.14.1**——请手动下载 v0.14.1 的 dmg 覆盖安装一次（数据/配置保留）；装到 v0.14.1 之后自动更新恢复正常。Windows / Linux 不受影响。
>
> - **macOS 更新「立即重启安装」不重启不安装**（v0.13.2 引入的回归；Linux/Windows 正常）：`MacUpdater` 只在 `!autoInstallOnAppQuit` 时于 `quitAndInstall()` 触发 Squirrel 拉包，而 v0.14.0 确认时按 `confirmed` 把它置回 `true` → 空转。修：`update-verify.js` 新增 `autoInstallOnAppQuitForConfirm(state, platform)`（macOS 恒 false、Win/Linux 沿用状态机）；`main.js` 确认分支改用。M-05(a) 安全语义不变（入口/验签/拒绝/取消仍 false；确认前不拉包）。
> - **帮助 5 项（官网/检查更新/文档/问题反馈/关于）界面找不到**：桌面壳恢复顶栏 `?` 帮助入口（不再隐藏；与原生「帮助」菜单并存，5 项同序）；桌面壳内帮助菜单/顶栏 `⤓` 的「检查更新」改走主进程真实检查（preload `checkForUpdates` → IPC `mdh:check-updates`，受信发送方校验）；`autoHideMenuBar` / `setMenuBarVisibility` 仅 Windows/Linux（macOS 系统菜单栏永不隐藏）。
> - 回归：`test/desktop-update-guard.js` 新增 ⑬（含真实 `MacUpdater` 行为级夹具：重现旧 bug + 修复后拉包/安装次数）；`prompt-enhance`、`desktop-menu-help` 新契约；`desktop-origin-ipc`/`desktop-file-actions` preload 白名单 3→4 键；变异 `batch138`（13 条）、`batch139`（17 条），重锚 `batch125 ⑦`/`batch133 ⑲⑳`/`batch134 ㉔`。
> - 门禁：run-all **126/126**、变异 **1622 → 1652 条 / 127 批**、视觉 108/108；CI/发布实测见 `RELEASE-NOTES-0.14.1.md`。测试时段 flaky 修复（test-only）：`app-cost-breakdown` 高峰时段按 OFFPEAK 期望断言 token 价必红 → 该段 `Date.now` 临时钉 OFFPEAK，不改产品计价口径。

## v0.14.0（2026-12-29）— v0.13.2 审计修复（H-01/H-02/H-03 等）+ UI 优化（帮助菜单 / 增强提示词）+ Web 应用模式图片（Files）+ 发布治理

> **minor**。依据 `../MingDao-Harness-v0.13.2-代码审计报告.md` + `../MingDao-Harness-v0.13.2-UI优化示意.html`；分诊见 `docs/PLAN-v0.14.0.md`。
>
> **审计高优先（H）**
> - **H-01 应用模式无法停止**：`app-mode-run` 的 `appAbort` 现注册 `entry.abortHandler` → `/api/abort` 返回 `stopped:1`、上游 signal 中止、
>   `done{aborted:true,status:'aborted'}`；新增 `test/app-mode-abort.js`（真 HTTP + mock 慢 SSE）。
> - **H-02 跨模式协议投影**：`app-projection.js` 新增 `contentForAgent`/`projectHistoryForAgent`；Agent 路径请求边界把 Anthropic 块数组投影为纯文本（
>   system 首条 / withJournal 之后，磁盘原样；`onCompact` 重写前还原 rawBlocks）；应用模式回放仍拿原始块含 `signature`。
> - **H-03 沙箱凭证屏蔽**：`bash.js` 新增 `sandboxMaskPaths`/`buildBwrapArgs`/`guardSandboxCwd` —— bwrap 在 `--ro-bind / /` 与 cwd bind 之后用
>   `--tmpfs`/`--ro-bind /dev/null` 遮蔽 `$MINGDAO_HOME`、`~/.ssh`、`~/.gnupg`、`~/.aws`、`~/.kube`、`~/.docker`、`~/.netrc`、`~/.git-credentials` 等 12 类；
>   `safe` + `cwd=/` 降级 readonly 并可见；auto+沙箱 off 的权限 banner 附风险提示；SECURITY.md 边界表补第 6 条。
>
> **应用模式客户端收口（M-01..M-04、M-06、L-02、L-03）**
> - **M-01**：`streamAppChat` 返回 `truncatedByLength`（`stop_reason=max_tokens`）；Web `done` 帧 `status:'capped'` + note；CLI 提示；新增 `appApi.maxTokens`（默认 8192）并真正下发。
> - **M-02**：`idleTimeoutMs`（默认 60s）+ 总超时；仅「尚未收到任何 SSE 事件」前对 429/502/503/504/网络错误退避重试 ≤2 次（尊重 Retry-After）；Web idle banner。
> - **M-03**：流内 `error` usage 改浅合并（保留 message_start 的 input/cache）。
> - **M-04**：发送前先落盘 user（失败/拒答也保留问题）；成功只追加 assistant。
> - **M-06**：聚合上限 8MiB / SSE 单行 1MiB / blocks 500，超限可读失败并保留已产出。
> - **L-02** ASR 失败不记成本；**L-03** `appApi.baseUrl` 拒 query/hash + 地点逗号告警。
>
> **Web/桌面应用模式图片支持（Files API）**
> - 新 `src/web/app-files.js`（复用 CLI 的 purpose/MIME/预算口径）：附件图片 dataURL → `uploadAppFile`（`rich_layout_recognition`；`expires_after` = `appApi.fileExpiresSeconds`，默认 3600）→
>   本轮 user content `[text(persistText), {type:'document', source:{type:'file', file_id}}]`（DS-16：图片也一律 document 块）；无图仍是纯字符串。
> - 成功 / 上游失败 / 拒答 / 中止 / 上传中途失败 **均 DELETE**（`appApi.cleanupFiles=false` 可关）；删除失败发含 `file_id` 的 banner；上传失败 → error 不发请求；
>   `filePages` 有图传 `null` → costComplete false「未完整计价」。落盘 user 仍是 `persistText` 字符串（含 `[图片：name]` 占位），第二轮回放正常。
> - 前端：`appModeAttachmentGate` 放行图片；附件/data 去向/aria 文案改「Files 上传 · 1 小时过期 · 对话结束删除」。
> - **M-11 设置补齐**：`POST /api/config` 接受 `appApi` 七子字段（enabled/safetyLevel/maxTokens/cleanupFiles/fileExpiresSeconds/maxTurns/model，非法 400）；
>   `/api/state` 暴露 `appApi`；设置面板新增安全等级 / 最大 token / 保留秒数 / 自动删除 / 历史轮数 + 只读实际模型与接收方 origin；
>   `recipient` 改 `resolveAppEndpoint().origin` 实际 origin；`maxTurns` 1–50 默认 8，裁剪发 banner「应用模式仅带最近 N 轮对话」。
>
> **UI 优化（审计 §6 + UI 示意）**
> - **§6.1 原生菜单只保留「帮助」**：新 `desktop/help-menu.js`（纯数据/纯函数）；macOS `[appMenu, help]`，Win/Linux 仅 `[help]` + `autoHideMenuBar`；
>   帮助 5 项：官网 / 检查更新 / 文档（Gitee）/ 问题反馈 / ─ / 关于MingDao Harness；删「编辑」后 `before-input-event` 兜底
>   Cmd/Ctrl+C·X·V·A·Z（Shift=redo）、Cmd/Ctrl+W、缩放、全屏、dev 的 R/F12；**M-09** 托盘缺失 → `window-all-closed` 真退出（+ appLog 降级标志）。
> - **§6.2 增强提示词**：新 `src/prompt-enhance.js`（清洗/围栏/输出清洗/20s 超时）+ `POST /api/enhance-prompt`（1–4000 字、并发 2、每分钟 10、无 Key 503、本地模型可用、
>   `titleModel`+`helperProvider`、`recordAuxUsageAsync('prompt-enhance')`）；前端 `#enhanceBar`（输入框下）+ `#enhancePanel`（优化前后对照 / 替换输入 / 重新优化 / 撤销 / 关闭 /
>   Esc / 25s 超时 / 输入已变不覆盖 / 全 textContent）+ `⌘/Ctrl+I`；不自动发送；`send()` 未改。
> - **§6.3**：Web 顶栏 `?` 帮助菜单（5 项 + 版本；桌面壳隐藏；<560 进 ⋯）；应用模式状态 chip（官方 / 自建网关 / 未开启 + 说明 + 去设置）。
> - **M-07**：`markdown-core.inlineMarkdown` 行内 code span 先占位再解析强调/链接 → `` `**a**` `` 不再变 `<code><b>a</b></code>`。
>
> **性能 / 测试**
> - **M-05**：`/api/sessions` 列表全程异步（readdir/stat/计数/预览）；`sessionPreview` 只读 8KB 头；`readAfter/readAfterAsync` 尾读 64KB 块；
>   `limit` 热路径只读尾部块并缓存预热。`test/session-read-perf.js` 9 项。
> - **M-10**：完整 CSP（`default-src 'self'` + 主题内联脚本 sha256 hash）；`test/web-security-headers.js`。
> - 新测试：`app-mode-abort`、`app-mode-lifecycle`、`prompt-enhance`、`web-app-files`、`cross-mode-projection`、`sandbox-secrets`、`web-security-headers`、
>   `desktop-menu-help`、`forum-announce`、`release-governance`、`markdown-inline-code`、`session-read-perf` → run-all **114 → 126 套**。
> - 变异 **1452 → 1622 条 / 110 批**（batch131 26、132 18、133 27、134 26、135 27、136 18、137 28）。
>
> **发布治理 / 文档（M-12~M-14、L-04）**
> - **论坛公告自动化**：`scripts/forum-announce.mjs` / `npm run forum:announce -- <ver>`（幂等查重 → ssh 追加 posts.jsonl → API 回验；`--dry-run`/`--force`）。
> - **docs/RELEASE-POLICY.md**（语义化版本纪律 / 发布列车 / 单一真源 / 验证机器化 / 反馈闭环）；RELEASE-CHECKLIST 加公告与 SHA256SUMS 步骤。
> - **README/README.en** 安装 URL 钉 `v0.14.0` tag；`scripts/gen-sha256sums.mjs`；`coverage-baseline.json` 元数据补 version/srcFiles/commit（floor 不变）。
> - **M-09/M-12 部分**：SECURITY 支持版本/sign 句（随 H-03 一并）、ARCHITECTURE 110 模块。
>
> **未做 / 延期（`docs/PLAN-v0.14.0.md`）**：**M-08 结构拆分**（app.js / createAgent）→ v0.15.0；Playwright 真浏览器 e2e（本轮用视觉门禁 + 假 DOM）；
> live 契约扩展（thinking/read_url/refusal/title/多轮）；L-05 注释考古 / RELEASE-NOTES 迁移；npm OIDC/provenance、tag 签名；Linux+bwrap 真机（CI Linux 才会跑）。

## v0.13.2（2026-12-27）— UOS 20 argv 修复 + v0.13.0 计划剩余项（U4 / H-07 / M-08 / U6 / M-11..14 / M-05 / M-15 / M-17 / M-01 / 真实契约）

> patch。**① UOS 20 应用内更新仍退出码 1 的根因修复**（v0.13.1 的 argv 形态 bug）；
> **② 把 v0.13.0 计划里未做的部分一并做完**（用户要求）。
>
> **真机修复**
> - **UOS 20 安装器 argv**：v0.13.1 把 cmd 从 pkexec 改成 installer 时 args 仍留 `[installer, p]` → Node `spawn(cmd,args)` 组成
>   `argv=[installer,installer,deb]` → 安装器把自身当待装文件 → 退出码 1（手动双击正常）。修：`args:[p]`；测试加 argv 形态断言；`batch107`/`batch122` 变异改锚/反向。
> - **设置面板可开关 `appApi.enabled`（用户反馈）**：`POST /api/config appApiEnabled`（draft→persist→commit）→ `/api/state.appMode` 立即反映；
>   `#cfgModal` 新增 `#appApiEnabledChk` 开关（保存后刷新 🔍 与勾选，无需刷新/重启）；三处旧「config.json+重启」文案改「设置 → 应用模式」。
>
> **U4 长流 / 长会话 / 恢复**
> - 消息窗口虚拟化（末 60 条 + 「加载更早」60/批，滚动锚点；1000 条 → 60 节点）；
> - SSE 断流补偿：退避 400–6400ms（≤5 次）→ `/api/events` seq 重放 + 快照；运行条/读屏「重连中… / 已恢复 / 可能缺少中间步骤」；token 仅走 `X-MingDao-Token`；
> - rAF + 80ms 节流；`document.hidden` 暂停 `/api/tasks`、`/api/cache-stats` 轮询；预览限 300 行；
> - 上滚不抢滚 + 「有新内容 ↓」胶囊（90px 内自动跟随）；
> - 设置保存契约：脏检查、await 保存、失败不关弹窗 + 行内 `#cfgSaveMsg`、成功才关。
>
> **H-07 / M-08 / U6（wave2）**
> - **H-07**：每轮冻结 `turnContext`（session/msg/abort/viewEpoch）；请求/恢复/done 只读 `turn.session`（`turnDonePlan` 单源）；
>   生成中切换/新建先确认「停止并切换」；viewEpoch 晚到帧不渲染；生成中删当前会话被挡。
> - **M-08**：应用模式首轮 user = `appModeUserText(built)`（persistText 优先；发送=落盘）；图片明确 error（不发上游/不落盘）；UI 闸门。
> - **U6**：新 `web/markdown-core.js` 共享（预览有序列表修复 / 聊天正文表格）；设置 **11→6 组**（保留 11 面板 / 全部 id / 深链）；
>   四态能力矩阵（代码支持/本地测试/线上已验证/真机已验证）；`api.js` 同源白名单补 `markdown-core.js`。
>
> **核心 M-11 / M-12 / M-13**
> - **M-11**：新 `src/token-budget.js`（schema hash + 计数器缓存）→ `toolsTokens` 并入 promptTokens / prefill / trim-compact 预算 / 费用预检。
> - **M-12**：`onMessagesCommitted` 在 tool-batch / step-start / finally await；Web `createIncrementalMessageCommitter` + persisted 游标幂等补齐（含 onCompact）；崩溃后已成功工具结果仍在。
> - **M-13**：17 个出口统一 `settled(outcome)` 带 `status/capHit/truncated/aborted`（4 处护栏出口 `blocked`）；`turn.end`/`entry.status`/`done.status` 直接取 `r.status`。
>
> **M-14**：`appendEvents` 批写（一批一锁/fsync/回读，torn 补换行）+ `appendEventsAsync`；`loadSessionAsync` 全链路；`/api/chat` `/api/session` `/api/events` 异步；`limit=N` 分页。
>
> **M-05 / M-15**
> - **M-05**：`update-downloaded` 入口（首个 await 前）置 `autoInstallOnAppQuit=false`，状态机 `autoInstallOnAppQuitForState` 只有 verified→confirmed 才 true；
>   pkexec 分支改 **root 侧 sha512 复验**（feed 的 hex，`/bin/sh -c` argv 数组，root 副本验后才 dpkg -i 同一副本；失败 90/91/92）。
> - **M-15**：desktop.yml 加「tag 树 = main」机器断言（merge-base + 发布路径 diff 空）；`verify-npm-tarball` 升级**全文件 sha256**（0.13.1 实测 170/170）；
>   未做：npm OIDC/provenance、tag 签名、禁移 tag（文档写明）。
>
> **M-17 / M-01 / L-01 / L-03 / 低项**
> - `install-sh-supply-chain` 进 run-all；`batch127` 补 0 变异模块（tokenizer/compact/ui）；coverage 环境对比提示；
>   **Node 24 CI 腿**（ubuntu-latest/node24/shard1；shards [0,1,2,3,1,0] 覆盖 4 片）；**L-01** Gitee token 改 `Authorization: token` 头；
> - **L-03** TTFT 请求级计时（不再负值）；**MDH-L-007** messageCountCache LRU; **MDH-L-005** 计时阈值采样；**M-07（报告3）** 同步多文件事务回滚；
>   **L-002** 注释修正；ARCHITECTURE sha256 漂移。
>
> **真实验收 / 安装链**
> - `scripts/live-contract.mjs`（opt-in，无 `--live` 即 SKIP）：**真 key 实跑 5 PASS / 0 FAIL / 0 SKIP**（chat / search / files 上传→引用→DELETE / tts / asr；7 请求，max_tokens 64）；
>   `docs/LIVE-ACCEPTANCE-0.13.2.md`、`docs/MANUAL-ACCEPTANCE.md`（真机台账）、`docs/INSTALL-SUPPLY-CHAIN.md`；
> - **install.sh pin**：`MINGDAO_VERSION` 默认 `v0.13.2`（env 可覆盖）→ 三平台 tag 归档 URL、clone `--branch <tag>`；已有 repo 改 fetch tag + detach；
> - 未做：无 sha256/签名清单（install 脚本）；README 引导 URL 仍 main（边界）。
>
> **门禁**：run-all **114 套**（106 + 4 + 4）；变异 **1452 条 / 103 批**（1288 + batch128 32 + 129 14 + 130 21 + 123 19 + 124 20 + 125 28 + 126 14 + 127 16）；
> **未做/延期**：结构拆分（app.js / createAgent）→ v0.14；npm OIDC/provenance、tag 签名 → 运维；H-07 真浏览器 e2e、术语/Intl 时间未做；真机 UOS 0.13.2 待用户。

## v0.13.1（2026-12-27）— 桌面热修：UOS 20 安装器 as user（不套 pkexec）+ 开发构建更新守卫 + 视觉 flake 重试

> patch。修 v0.13.0 真机反馈的两处失败（UOS 20 应用内 deb 更新 exit 1；macOS 本机 `--dir` 构建更新 ENOENT）。
>
> - **UOS 20 deb 更新 exit 1（v0.12.4 回归）**：v0.12.4 为 UOS 25 不可变系统加了「探到系统安装器就优先」→ 非不可变的 UOS 20 也走了
>   `pkexec /usr/bin/deepin-deb-installer <deb>`；**pkexec 清 GUI 环境**（DISPLAY/XAUTHORITY/WAYLAND_DISPLAY/DBUS）→ 安装器起不来 → 退出码 1。
>   用户真机确认：**官网下载 .deb 手动安装可正常更新**（= 安装器以普通用户身份运行可行）。
>   修：`installPlan` —— 探到系统安装器 → **一律以当前用户身份直接运行**（`cmd=installer`, `args=[installer, deb]`，**不套 pkexec**，无论是否 immutable）；
>   无安装器才回退 `pkexec <dpkg 绝对路径> -i`；不可变且无安装器 → `manual(immutable)`。`fallbackHint` 不带 pkexec；失败弹窗给 `<installer> <path>` + 双击提示。
> - **macOS `--dir` 开发构建更新 ENOENT（app-update.yml）**：`electron-builder --dir` 产出的本地构建没有 `app-update.yml` → electron-updater 读它 ENOENT
>   （正式 0.13.0 mac zip 有该文件，已核对；`/Applications` 的 0.12.6 也有 → 正式安装包自动更新不受影响）。
>   修：新 `desktop/updater-config.js::updaterConfigPresent()`；`setupAutoUpdate` 缺 yml → 日志 + 跳过；`checkUpdatesFromMenu` 在 deb 分支之后、electron-updater 之前
>   弹「此构建不支持自动更新」（版本/官网/日志），不再抛 raw ENOENT。deb 分支不受影响。
> - **视觉门禁 flake 重试**：`scripts/ui-visual-check.mjs` 对**单个组合 UI 启动类失败**（`ui-shot` exit 5 / exit 1 / `UnknownVizError`）自动重试 1 次；
>   断言失败、exit 2/3/4、超时不重试；`--no-retry` 可关；report 带 `retries`/`attempts`。测试 11→15。
> - **顶部右侧控件挤压（用户反馈）**：`#paletteBtn`（⌘K 搜索）复用 `.hdr-icon` 的 30×30 盒却带 41px 文字 → 溢出贴到「运行」「设置」；
>   改 `#paletteBtn{width:auto;padding:0 var(--sp-2)}`（图标按钮仍 30×30；≤860 仍隐藏「搜索」文字）；视觉门禁新增 `header-controls-spacing`
>   断言（真实 Electron 量 scrollWidth/clientWidth 与相邻重叠）。
> - 测试：`test/desktop-update-guard.js` 9 项（新）；`test/deb-update.js` 24 项；`batch107` 按新规则重写（9 条）；新 `batch122-desktop-hotfix` 19 条（A 6 + B 13）；
>   `ui-narrow` 7 组；`ui-visual-check` 16 项；`batch119` 28→29。
> - 门禁：run-all **100 套**（99 + desktop-update-guard）；变异 **1288 条**（1267 + batch107 +1 + batch122 19 + batch119 +1）。
> - 未验证：UOS 20 真机（待用户）；`--dir` 守卫在正式安装包路径未重测；visual CI 重试待下次实跑。

## v0.13.0（2026-12-26）— 审计驱动的 UI/UX 收口 + Electron 45 升级 + 剩余 P1（可访问性 / 窄屏 / 应用模式可视化 / 成本 / 安全中危）

> **minor**。v0.12.6 之后按 `docs/PLAN-v0.13.0.md` 执行（U1–U3、U5 已做；**U4 长会话/SSE 与 H-07 / M-08 留 v0.13.1**）。
> 依据：`v0.12.5审计/` 的 UI 章节（报告1 §6 / 报告2 §8 / 报告3 §7）、M-18、L-006、M-09、M-10、
> 报告1 M-02/M-03/M-04/M-06/M-07、H-06/H-08、报告3 H-03、报告2 MDH-M-004 / MDH-H-002-B。
>
> **UI / 可访问性（U1）**
> - **统一 overlay/focus 管理器**：8 个 overlay + prompt/confirm/alert + 右键/交付物菜单全部接入 —— `role=dialog|alertdialog`
>   + `aria-modal` + `aria-labelledby`、打开存焦点/关闭还原、Tab 焦点循环、背景 `inert`、Esc 栈式关闭、删除确认默认「取消」。
> - **表单 label**：设置 39/39、全站 50/50 控件有名（`viewmodel.auditFormLabels`），提示挂 `aria-describedby`。
> - **运行条 live 区拆分**：`runStrip` 去掉 `aria-live`；`#srStatus` 只播阶段变化（同态 30 次 0 播报）；秒表/停止不在 live 区。
> - **语义**：`#chat` `role=log`；skip-link；图标按钮 `aria-label`；复制代码块改真 `<button>`（util.js）。
> - **空态修复**：无 Key banner 移出 `#chat`（`#bannerSlot`）→ 三张示例卡恢复；术语「模型与端点」。
>
> **窄屏 / 移动端（U2，报告1 §6.3 P0）**
> - **390px 可用**：`<560` composer 两行（`#input` 374px 宽、`min-width:240`；发送键 68×44 不折行）；顶栏收敛 `☰ / 标题 / ⋯`
>   （⋯ 含 运行 / ⌘K / 设置 / 主题 / 更新）。
> - **窄屏右栏/左栏**：常驻「运行」入口（态点+任务数）→ `<1100` 覆盖式 drawer（4 tab + 交付物）；900–1180 左栏 48→240
>   覆盖展开（会话标题可读）；触控 ≥44px；`theme-color` 随主题。
>
> **应用模式可视化 / 费用（U3，报告2 §8.2 / 报告3 §7.2–7.4）**
> - **历史协议块组件**：thinking 折叠（字数）、搜索卡（含错误态）、阅读卡（不暴露 signature）、引用编号互跳、拒答、
>   未知块「暂不支持的协议块」；XSS 转义；旧纯文本会话不变。
> - **数据去向条**：全局配置 开/关 · 本轮 开/关 · 实际模型 · 发往 DeepSeek；硬关时禁用本轮开关并给原因。
> - **模型回落 banner** + 「恢复原模型」。
> - **费用**：`usageUnknown` → 「未知」/「部分费用未知」；六行 `costBreakdown`（token/搜索/抓取/文件/ASR/TTS）；
>   缺价 → 「未完整计价」（绝不 ¥0）；日上限注明「只覆盖已记录费用」；应用模式附件限制提示。
>
> **视觉门禁（U5）**
> - 新 `scripts/ui-visual-check.mjs`：4 组合（1440×900 暗/亮、1000×800、390×844@2x）× 5 屏真实 Electron 断言
>   （页面错误/尺寸/主题/无横向溢出/关键 DOM/390 输入≥240+发送单行/1000 运行入口）+ `report.json`；**不做像素 hash**（跨环境不稳定，写明理由）。
> - 新 `.github/workflows/visual.yml`（ubuntu + xvfb-run + Electron 45）；`scripts/ui-shot.mjs` 适配 Electron 45。
>
> **运行时 / 依赖**
> - **MDH-H-002-B**：Electron **31 → 45.8.2**、electron-builder **26.18.1**、electron-updater 6.8.12（保持）；
>   overrides tar 8.2.1 / minimatch 11.0.27 / semver 7.8.6；desktop `npm audit` **10 → 0**（旧例外清单清空，门禁 fail-closed 不变）。
>   main.js 兼容：`console-message`/`will-navigate` 优先新事件字段（旧位置参数兜底）；builder 26 `mac.notarize: true`；
>   build job Node 20 → 22（engines ≥22.12）。本机 macOS arm64 `--dir` 打包 + 启动 smoke 通过；Windows/Linux 构建未验证。
>
> **安全中危（报告1 M-03/M-04/M-06/M-07）**
> - **M-03** 权限匹配器：`bash -c --`、`cmd /k|/r`、PowerShell `-e/-EncodedCommand`（base64 解码）归一；allow 路径 realpath /
>   URL 归一化，拒 `..` / userinfo / 借主机名。
> - **M-04** provider 运行时 SSRF：新 `providers/guarded-fetch.js` 逐跳校验、跨源剥 `Authorization`/`x-api-key`、
>   `node:http(s)+lookup` DNS 钉扎（保留 `AbortSignal.reason`）；本地模型仅首跳/同源豁免。
> - **M-06** Pack 信任指纹记 symlink 类型+目标；外指链接拒 trust / 判 symlink-escape。
> - **M-07** 同步旧 sha256 口令：`verifyPassword` 返回 needsRehash → 成功配对后锁内新盐写 scrypt 并 credentialVersion+1（不吊销既有设备）。
> - **H-08** 只读子代理：allowed 集改从 `READONLY_TOOLS` 派生（**不含 fetch/NET_TOOLS/写工具**），schema 同源；`READONLY_TIER_SET` 从权限引擎派生（单一来源）。
>
> **事件 / 调度 / 成本 / CLI**
> - **H-06** 子代理事件作用域：`scope:'subagent'` + `agentId`；`replayToMessages`/`deriveTurnSummaries`/`findDangling`/event-parity 只认 main；
>   `readEvents/readAfter` 仍可审计；旧无 scope 事件=main。
> - **M-02（报告1）** 调度权限闸门：新 `web/permission-gate.js` `resolveExplicitPermission` chat/config/schedule 共用 →
>   无令牌+基线非 auto 的 schedule `auto` **403**（先拦不落盘）；任务记 `permissionOrigin`；worker 复核降级。
> - **H-03 成本 Breakdown**：`costBreakdown`（tokens 6 项 + 搜索/抓取/文件页/ASR 秒/TTS 计费字符）、`total`（未知 null）、
>   `complete`、`missing`、`pricesVerified:false`、`pricedAt`；服务端搜索/抓取 2026-11-18 起仅 token；ASR `duration_ms`→秒（ceil）、TTS billedChars 接线；
>   `cachestats` 白名单/透传 + `incompleteCostCount`；**缺价/缺页数 → complete:false，绝不 0**。
> - **MDH-M-004** CLI 长生成：4 MiB 有界缓冲（丢最早 delta + `truncatedByBuffer`）、TTY 阶段（连接中/生成中/安全复审中/完成|失败|拒答|已取消）走 stderr、
>   SIGINT abort（<1s exit 130）、拒答/取消不泄漏；`--json` 不污染。
>
> **工程 / 门禁**
> - **Windows**：`sync.js readLocalBootstrapCode` 补 `lstat`+`dev/ino` → `sync-registration-hardening` Windows 基线绿 →
>   移除 batch66 / batch101 ⑤⑦ 的 Windows skipWhen（恢复 Windows 可观测性）；`test/mutate/README.md` 判据段改 M-11 实际口径（v0.12.6 欠账）。
> - **计数正则**：`doc-lint`/`preflight` 的变异计数原来只认 `/^\s{2}name:'/` → 漏 batch119（双引号+4 空格）等 → 改 `/^\s*name:\s*['"]/`。
> - **CI**：审计修复批套件步 15 → **25**（Linux 腿）；新 `visual` workflow。
> - **门禁**：run-all **99 套**（94+5：ui-narrow / app-history-ui / ui-visual-check / security-medium / readonly-subagent-fetch）；
>   变异 **1267 条**（1205 + batch119 28 / 120 12 / 121 20）。
> - **v0.13.1 待办**：U4 长会话虚拟化 / SSE 断线恢复；报告1 **H-07** 生成中切会话；**M-08** Web 应用模式附件；
>   U6（app.js 拆分、Markdown 解析器合并、设置分组、四态能力矩阵）；结构拆分；真人线上/真机验收。

## v0.12.6（2026-12-20）— v0.12.5 三份第三方审计 P0/P1 修复批（安全 / 应用模式 / 发布门禁）

> **patch，安全与正确性修复批次**。依据 `v0.12.5审计/`：3 份报告（877 + 709 + 572 行）+ 缺陷跟踪表 21 行 +
> P0-P1 修复任务清单 300 行。逐项分诊见 **`docs/AUDIT-v0.12.5-TRIAGE.md`**。
>
> **严重（S-01，仅报告1指出）**
> - **`POST /api/session` delete/rename 路径穿越**：`path.basename(body.file)` 后拼接 → `file:".."` 可递归删除整个
>   `MINGDAO_HOME`（含凭据/账本/配置），`file:"."` 删整个 `sessions/`。修：delete/rename 统一 `resolveSessionFile`
>   （只收 `.jsonl` 普通文件、realpath 在 sessions 内）+ 删除二次围栏（禁目录/`.undo`）+ `deleteSessionFamily` 纵深防御。
>
> **桌面信任边界 / Windows**
> - **H-01/M-04**：Electron `will-navigate` 的 `startsWith` 前缀绕过（`http://127.0.0.1:PORT@evil.example/`）；IPC 不验
>   发送方且信任渲染层 `root`。修：`new URL().origin` 精确比较 + `will-redirect` + IPC sender/frame/origin 统一校验
>   + 主进程自持可信 roots（`collectTrustedRoots`）；`pickDirectory` 也验发送方。
> - **H-04/MDH-M-006**：Windows 默认 Node 路径（含空格）下 smoke 必红 → `mingdao update` 必回滚。
>   v0.11.1 只修了 1 处，同块里 `closeStdinCmd` / `hooks2` / `hooks3` 仍是裸 `${process.execPath}` → 全改 `JSON.stringify`，
>   并加含空格/`&`/非 ASCII 路径的引号回归断言。
>
> **应用模式凭据 / 协议**
> - **H-03**：应用模式回落 `deepseek-flash` 但端点仍用全局 `cfg.baseUrl` → DeepSeek Key 被发往他处。
>   修：`appApi.baseUrl`（默认官方根，**不受全局 baseUrl 影响**）+ origin 允许列表 fail-closed（CLI/Web 同源）。
> - **H-02**：Web 自定义模型可指定任意 `envKey` 外泄宿主环境变量 + 回退 `getStoredKey('custom')`。修：Web API 拒 `envKey`、
>   移除 custom 回退、`testCustom` 剥离。
> - **H-05**：上传文件默认永久保存在 DeepSeek 服务端。修：`expires_after`（默认 3600s，可配）+ `deleteAppFile` +
>   成功/失败 finally 清理 + 删除失败可见告警（含 file_id）。
> - **H-02（完整审计）**：文件预算把「原文件合计 32MiB」当协议限制。修：删伪闸；100MiB 单文件 / 20 个 / user_data 32MiB；
>   「解析文本合计 8MiB 由服务端校验」写进文档。
> - **M-03**：TTS 中文应计 **2** 个计费字符；ASR 采样率白名单（8k/16k/22.05k/24k/32k/44.1k/48k）+ 声道 1–2。
> - **M-01**：配置保存失败仍污染内存/Key/autostart。修：draft → persist → commit。
> - **MDH-M-001**：`appApi.enabled` 双闸门 OR 语义（配置关也可能进应用端点）。修：单一 `resolveAppGate` 硬总闸
>   `body.appMode && appModeEnabled(cfg)`；被拒发 error 帧 + 可理解原因；**保留**「不支持 runModel → 回落 flash（banner）」。
> - **MDH-M-002 / 报告3 H-04**：应用历史 rawBlocks 渲染成 `[object Object]`、检索忽略数组。修：共享 `app-projection.js`
>   `projectAppContent`（渲染/索引/预览同一投影），保留 rawBlocks 回放。
> - **MDH-M-003**：Web 缺失 usage 直接零落账（CLI 会写 usageUnknown）。修：共用 `appUsageRecord`，缺/空/部分 → `usageUnknown:true`、`cost:null`。
> - **MDH-L-006**：激活态 `--tint-brand` 未定义。修：深浅主题补齐 + 文字/图标 + `aria-pressed`；顺手修 `--faint`。
>
> **持久化 / 同步**
> - **M-02**：分享 create/revoke 无写锁 → 进 `withWriteLock` 锁内重读。
> - **M-06**：Windows 锁竞争 `ENOENT` 瞬态 → 2s 有界重试 + 每次重试前 `mkdirSync` 父目录。
> - **MDH-M-008**：非回环 + 无 TLS 的同步服务默认仅警告。修：默认拒绝启动（非零退出）；`SYNC_ALLOW_INSECURE=1` 显式例外 +
>   周期风险日志；回环默认可用；证书/私钥缺一仍 fail-closed。
>
> **发布工程 / 依赖 / 变异**
> - **H-06**：`postversion` `git commit --no-verify || true` → 去掉两者，失败非零退出。
> - **H-01 / MDH-H-002-A**：桌面依赖 21 项公告 → `npm audit fix` 至 18（critical 1、high 9）；生产依赖 0；
>   双口径审计门禁 + 例外清单（带到期日）+ SBOM。**Electron 31→45 大版本升级留 v0.13.0（H-002-B）**。
> - **M-11**：变异判定「非零且含关键词」→ 基线绿 + 非零即抓到（关键词或其它断言）；平台跳过单列 `skipped` 不计通过；
>   `currentPlatform` 夹具改相反 UA。
> - **MDH-L-004**：发布状态机（候选/已发布/已验证）+ 验证记录；`verify-release` 成功自动升「已验证」；0.12.5 回填。
> - **文档**：SECURITY 支持版本/默认签名策略、ARCHITECTURE 模块数、README 价率、CONFIG(.en) 补 `appApi` 全字段。
>
> **门禁**：`run-all` **89 套**（74 + 15 新）；变异 **1128 条**（1036 + 92）；typecheck/strict 0；preflight/doc-lint/smoke ✓。
> **未做（v0.13.0，见分诊台账 §2）**：子代理事件侧车、生成中切会话写错会话、只读子代理 fetch、schedule auto、
> Web 应用模式附件、cost Breakdown 完整版、CLI 长生成缓冲、结构拆分、Electron 大版本、真实上游/桌面验收。
## v0.12.5（2026-12-13）— 发布链修复：OSS 签名串用原始 key（含空格产物名 403）

> **patch**。v0.12.4 新增的 publish 直传 OSS 在真机发布时 **8/12 成功、4 个 403**
> （mac 的 4 个空格名 zip/blockmap），Release 资产已建、产物靠手动 MirrorSync 补齐。
>
> **根因**：`scripts/oss-sync.mjs` 的签名串（CanonicalizedResource）此前逐段 `encodeURIComponent`，
> 含空格的对象名在签名串里变成 `%20`，与 OSS 端计算的原始串不一致 → 403。
> **已在真机 OSS 上对照验证**：canonical 用原始 key → 200；用 `%20` → 403（空格名与中文名都试过）。
>
> **修复**：
> - `ossResource()` 用**原始 key** 作为签名串（请求 URL 仍编码，两件事不能混）；
> - publish 上传前把工件名里的**空格换成点号**（与 Release 资产/更新清单的命名一致，否则 feed 指向的对象不存在）；
> - 新增 `test/oss-sync.js`（签名串原始 key / 不得出现 `%20`）+ smoke 绊线（必须 mv 改名、必须直传 OSS）。
>
> **验证**：真机 OSS 上传空格名与中文名均成功（探针对象已删除）；变异 `batch108`（4 条 4/4）；
> 总数 1032→**1036**；门禁 typecheck/strict 0、preflight、doc-lint、smoke、`run-all` 74/74、
> 变异 1036 条 4/4 片全中。
>
## v0.12.4（2026-12-13）— UOS 不可变系统支持 + 发布链去掉 83 分钟冗余步骤

> **patch**。两件事：UOS/Deepin 不可变系统装不上更新；发版链里有一个把 run 拖到 83 分钟的冗余 scp。
>
> **① UOS 真机（统信 UOS Desktop 25 Professional）发现新平台约束**
> `/usr/bin/dpkg` 实为软链 → `/usr/libexec/deepin-immutable-ctl/immutable-adapter.sh`，
> 且普通账号无 root（`sudo` 提示"控制中心开开发者模式"）。旧流程 `pkexec dpkg -i` 在 adapter 上失败
> （pkexec 退出码 127），提示还说成"找不到 dpkg"。
> 修：识别 immutable adapter（`isImmutableDpkg`）；**优先用发行版 deb 安装器**
> （`deepin-deb-installer` / `uos-deb-installer` / `kylin-deb-installer`）；
> 无安装器时明确指引「开启开发者模式」；**系统安装器退出 0 只算"已交给安装器"（handedOff）**，
> 不再弹"安装完成，立即重启"（GUI 可能还没装完）。
>
> **② 发布链**
> - 删掉「直推产物到源站」的 scp 步骤：v0.12.2/v0.12.3 实测它把 Desktop run 拖到 **72 / 83 分钟**
>   （HK 上行 ~0.13MB/s，`continue-on-error` 让 run 看起来"没结束"）；安装包分发本来就只走 OSS；
> - publish job 改为**直接上传 OSS**（GitHub→OSS ~1 分钟 + 匿名 206 冒烟）；
> - 修正分片日志计数 `wc -l` 少算一批（v0.12.3 日志里 23 批实为 24 批）。
>
> **验证**：`test/deb-update.js` 新增 ⑪f（adapter 识别 / 安装器优先 / manual(immutable) / handedOff / 文案）；
> 变异 `batch107`（8 条 8/8）；总数 **1032**；门禁 typecheck/strict 0、preflight、doc-lint、smoke、
> `run-all` 73/73、变异 1032 条 4/4 片全中。
> **未验证**：UOS 真机安装需用户实测（本机只有 macOS）；Developer Mode 与系统安装器行为按 UOS 文档实现。
>
## v0.12.3（2026-12-13）— 发版提速：变异分片 + tag 不再跑全量 CI + MirrorSync 自动触发

> **patch，纯工程效率**（不改产品行为、不改测试强度）。
> 背景：v0.12.1 实测从 CI 先行到 released **3 小时 20 分**，其中约 2 小时是同一套全量变异
> 在 5 条 CI 腿各跑一遍（36–51 min/腿），并且 **tag 推送又触发一次同样的 60 分钟 CI**。
>
> **① CI 变异分片**：`test/mutate/shard.mjs` 新增 `--print-shard i/N`（与本地并行同一套 LPT 分桶），
> `ci.yml` 矩阵给每条腿分配 `shard 0..3`，每条腿只跑一片（~10–13 min）。4 片并集仍覆盖全部 95 批 / 1024 条变异。
> **② tag 不再触发全量 CI**：`ci.yml` 去掉 `tags: ['v*']`；tag 树由 `desktop.yml` 的 test job
> （preflight + smoke + strict + doc-lint + run-all）与**新增的 `mutate` 4 片矩阵 job** 守，且 `publish` 依赖二者。
> 依据：打 tag 前的硬不变式是 `git diff <main>..<tag> -- src test packs` 为空（只差版本号）。
> **③ Desktop 变异拆片**：原 test job 串行 `mutate:shard`（12.5 min）拆成 4 片并行 job（~3–4 min）。
> **④ MirrorSync 自动触发**：`on: release: types: [published]`，发版后无需人工派发；
> 手动 dispatch 保留用于补发历史 tag。
>
> **验证**：`--print-shard` 4 片并集 = 95/95 批（smoke §167 每次必算）；CI 形态命令
> `--only` 实跑验证；三份 workflow 通过 YAML 解析；门禁 typecheck/strict 0、preflight、doc-lint、
> smoke、`run-all` **73/73**、本地 `mutate:shard` **1024 条 4/4 片全中**。
> **预期**：发版墙钟 3h20m → **~1h**（CI 60→~20 min，tag CI 60→0，Desktop 门禁 21→~12 min）。
> **取舍（如实记录）**：变异从"5 个平台各跑一遍全量"变为"全量跑一次、分散到平台"；
> 跨平台语义差异的批次（如 win32 跳过路径）只会在它被分到的腿上验证。
>
## v0.12.2（2026-12-13）— Linux deb 更新修复：`pkexec` 退出码 127（找不到 dpkg）

> **patch，纯修复**。用户真机：下载 / sha512 / 来源签名 / 安装前复验全部通过后，`pkexec dpkg -i` 退出码 **127**，
> 界面只说"安装未完成"，连续三个版本卡在同一步。
>
> **根因（两处）**：① 只探测 `pkexec`、**从不探测 `dpkg`**，把裸名 `dpkg` 交给 pkexec 的 PATH 查找——
> 系统没有 dpkg（非 Debian 系）或 dpkg 不在 pkexec 的 PATH 里，都表现为 127；② 126/127/其它退出码统一显示
> "安装未完成（退出码 N）"，用户没有可行动的下一步。
>
> **修复**：双工具探测（pkexec + dpkg）并优先使用**绝对路径**；探到 dpkg 缺失直接弹「当前系统没有 dpkg」
> （不再 spawn 必然 127 的命令）并给 AppImage 指引；`explainInstallExit()` 把 0/126/127/-1/其它五类分开解释；
> 读 `/etc/os-release` 判定发行版（非 Debian 系不再建议 `sudo dpkg -i`）；日志带工具链、系统名与 `PATH` 诊断。
>
> **验证**：`test/deb-update.js` 新增 ⑪c/⑪d/⑪e；变异 `batch106`（8 条 8/8 抓住）+ `batch92` ⑤ 锚点跟随，
> 总数 **1024**；门禁 typecheck/strict 0、preflight、doc-lint、smoke、`run-all` **73/73**、
> 变异 **1024 条 4/4 片全中**。
> **边界**：真机 126/127/无 dpkg 三种场景需下轮 Linux 实测（`docs/MANUAL-ACCEPTANCE-linux-deb.md` 已写模拟步骤）。
>
## v0.12.1（2026-12-13）— 真机反馈修复：latest_reminder 格式 400 + 聊天交付物卡操作

> **patch，纯修复**。两处都是 v0.12.0 真机实测暴露的缺陷。
>
> **① 应用模式首问必失败（严重）**：`latest_reminder` 的星期恒为英文、语言默认中文，发出
> `2026-12-13,Sunday,,Web,中文` → 官方 400（`weekday 'Sunday' does not match … expected '星期日'`），整轮回答拿不到。
> 修：星期按语言查表（中文/English/日本語/한국어/Español/Français，未知语言回落 English）；
> 新增 `parseLatestReminder` / `isValidLatestReminder` 校验（五段 / 日期真实存在 / 星期与日期+语言一致 / platform 合法）；
> 非法文本 **fail-closed 不注入**；platform 随渠道（桌面壳/CLI = App，浏览器 = Web）。
> 并修掉旧测试的假保证：v0.11.1 的 roundtrip 夹具**本身就是坏格式**，断言只查形状正则。
>
> **② 聊天里的交付物卡没有操作**：右栏「轨迹」有「打开所在文件夹 / 另存为 / 默认应用打开」，
> 主聊天窗口的卡片只是路径列表。修：`renderDeliverCard()` 与右栏**共用**同一套操作
> （预览 / ⋯ 菜单），hover/聚焦才显示按钮。
>
> **验证**：真实 API 对照（新格式 200 / 旧格式 400 原文一致）；366 天 × 6 语言自校准 0 失败；
> 真机 Electron 驱动（卡片 3 行 × 2 按钮 / hover 可见 / 预览抽屉打开 / 零 console 错误）；
> 门禁 typecheck/strict 0、preflight、doc-lint、smoke、`run-all` **73/73**、变异 **1016 条 4/4 片全中**。
>
## v0.12.0（2026-12-12）— UI v2：产品级界面与交互（设计体系 / 主界面重排 / 消息与交付物交互）

> **minor：用户可见的新界面与交互能力**。设计规范 `docs/DESIGN-UI-v2.md`（含 WorkBuddy 实测规范吸收 §14），
> 高保真设计稿 `docs/design/ui-preview-v2.html`（8 屏），实施截图 `ui-v2-impl/`。
>
> **M1 设计系统**
> - v2.1 令牌全量落地：间距/字号 6 阶/圆角（6·8·12·16）/`color-mix` 描边/黑白 alpha 阶梯/负扩散双层阴影/分级动效
>   （默认 **100ms**）；组件区 **0 裸色值、0 px 字号**（1132 处 `var()`、63 个令牌）。
> - **主控件近黑/近白**（吸收 WorkBuddy）：品牌绿只做状态与点缀（运行点/成功/当前会话/进度）。
> - 暗/亮/**跟随系统**三态主题，`<head>` 内联 IIFE 预注入（不闪白）；全局 `:focus-visible` 焦点环；
>   `prefers-reduced-motion` 关闭动效；修掉 `#composer` 重复定义与未定义 `var(--cyan)`。
>
> **M2 主界面重排**
> - **顶栏瘦身到 6 组**（Logo/工作空间/会话标题/⌘K/设置/主题·更新）：搜索框移入 ⌘K，费用移入右栏，任务移入右栏 tab；
> - **运行条成为唯一状态出口**：`● 状态 · 阶段 · 已用时长 · 本轮费用 · 上下文% · 停止`；底部 6 指标长条删除；
> - **工具行一行一条**：成功默认折叠、失败默认展开错误首行、超时橙色、输出等宽内滚（同 seq 复用节点）；
> - **内联权限确认**替换全屏遮罩：命令块 + 风险 + `本次放行 / 拒绝 / 始终允许本会话` + 倒计时 + `Y/N/A/Esc`，非阻塞；
> - **消息节奏**：用户消息右对齐气泡、助手正文无气泡、思考过程折叠为一行；
> - **流式渲染改增量**（审计 M-1 的 O(n²) 整段重建）：文本分段冻结，每帧只重渲染活跃分段。
>
> **三项交互（用户点名）**
> - **消息复制 / 编辑后重发**：hover 工具条；就地编辑 + 截断提示（"该条之后的对话与工具结果会被移除；已产生的文件改动不会回滚"）；
>   服务端原子截断 + **10 秒撤销**（`POST /api/session/truncate|restore`，带 `.undo/` 备份与恢复）；
> - **选中文本右键菜单**：复制 / 复制为 Markdown / 复制代码（仅代码块内）/ 全选 / 搜索选中内容 → ⌘K；
> - **交付物**：右栏列表（大小·时间）+ `⋯`（打开所在文件夹 / 复制路径 / 另存为 / 用默认应用打开）+
>   **720 预览抽屉**（md / csv / 代码高亮+行号 / 图片 / 文本；`.svg` 按 `text/plain`；`.html` 不执行脚本）；
>   新增只读 `GET /api/artifact`（realpath 围栏、≤8MB、错误不回显服务器路径）；
>   桌面新增 `fileActions` IPC（`reveal/saveAs/open`，主进程独立校验路径必须落在工作空间内）。
>
> **M3 边路**
> - 设置 ›「能力与平台」：9 项能力 × CLI/WebUI 矩阵（**单一真源** `src/web/capability-matrix.js`，
>   CLI 的每个 ✓ 都有源码证据并由测试逐条断言；WebUI 的 — 为弱断言并注释边界）+ 平台限制动态生成；
> - 空态轻量化：一行标题 + 三张示例卡（办公/生活/编程随机池）+ 模型/工作空间 chip。
>
> **门禁**：typecheck/strict 0 · preflight ✓ · doc-lint ✓ · smoke 191 ✓ · `run-all` **73 套全绿** ·
> 变异 **1008 条 4/4 片全中** · 新增 `preview`/`artifact-api`/`capability-matrix`/`session-truncate`/`desktop-file-actions` 等套件。
> **边界**：M4（1100–1280 右栏图标条、>200 条消息虚拟化、窄屏）未做；桌面 IPC 未在真桌面壳点验；
> `/api/artifact` 围栏以 `process.cwd()` 为界（工作空间在启动目录外时 400）。

## v0.11.1（2026-12-12）— v0.11.0 两份审计的 P0/P1 收口 + 上版遗留 P2 + 覆盖率闸门恢复

> **patch，纯修复**。依据 `0.11.0审计/` 下两份审计（1049 行 + 715 行，附 5 个 PoC）与 `docs/PLAN-v0.11.1.md`。
> 完整说明见 `RELEASE-NOTES-0.11.1.md`。
>
> **P0（两条是我们上一轮"只修了一半"）**
> 1. **应用模式协议块/signature 从不落盘**：`app-mode-run` 只写 `r.text`，第二轮追问时上一轮读过的页面静默丢失
>    （官方明确"不报错"）。修：`applyAppEvent` 新增 **`out.rawBlocks`**（原样保留 `server_tool_use` /
>    `web_search_tool_result` / `web_fetch_tool_result` / `signature`，**不改协议名**），成功回合落盘数组；
>    新增**往返集成测试**（真实 SSE → 落盘 → 第二轮请求体断言 signature 在），并入 CI。
> 2. **`bash` 非零退出仍 `ok:true`**：v0.11.0 只修了超时维度。修：两处出口 `ok = !timedOut && code!==null && code===0`，
>    forceTimer 兜底判失败——模型不再把失败的构建/测试当成功。
>
> **P1**
> - **Windows 引号缺陷**：`spawn('cmd.exe',[...])` 会被 Node 转义成 `\"`，cmd 不认 → 含引号命令输出污染/执行失败、含空格路径失败。
>   修：win32 改 `spawn(command,{shell:true})` 单字符串；三项 Windows 测试可移植性（hooks 用 `execPath -e`、smoke 给路径加引号、
>   link-support 真实建链探测）；`run-all` 消除 DEP0190。
> - **`latest_reminder` 接线**（此前零调用）：以官方独立 `role:'latest_reminder'` 消息注入本轮 user 前（幂等），让联网搜索拿到当前日期/地点/语言。
> - **模型静默回落可见**：Web banner + `done.model`，CLI 一行提示，`--json` 带 `model/fellBackFrom`。
> - **结构基线同步**：2220 / 1707 / 986 / 673 写进 `ALLOWED_LONG_FUNCTIONS`（把 v0.11.0 取得的下降锁死）。
> - **CI 硬化**：`permissions: contents:read`、`concurrency`、job 90min / 变异步 60min、4 个 action 按 SHA 钉；
>   3 个 v0.11.0 新套件 + `app-mode-roundtrip` 补进 CI；**变异盲区阈值 13 → 8**（实测值，只许降）。
> - **安装供应链**：`install.sh` 的 nvm 钉 `v0.40.1` + 内置官方 SHA-256，**先校验后执行**；镜像源显式 opt-in，不再 `master` 直装。
> - **文档**：两份 README 补 `mingdao app`；npm `files` 补文档修死链；6 处未发布版本引用 `v0.9.2` → 实际版本。
>
> **上版遗留 P2**
> - 事件读放大：末条事件 >64KB 时不再全量同步读（反向尾窗 + 只补读前缀；追平轮询只 stat）；
> - `repair` 边界：裁尾可修 / 中间坏行拒修不裁有效数据 / 空文件与无换行幂等；
> - `sync-server` 引导码：0700 专用目录 + `wx` 独占 + 属主/符号链接校验，EPERM fail-closed；
> - `schedule` 越界：hour∈[0,23]、minute∈[0,59]，`--at` 缺值/越界非零退出且不落盘。
>
> **覆盖率闸门恢复（审计 H-2）**：重生成基线（srcFiles 94→101），三次同树实测 76.5/76.5/76.5%（极差 **0.02pp** ≤ 0.2pp 门槛），
> CI 恢复 `COVERAGE_GATE=1`；反证：基线人为 +0.5pp → exit 1、缺一半覆盖数据 → exit 1。
> **门禁**：typecheck 0 / strict 0 / preflight ✓ / smoke ✓ / `run-all` **68 套全绿** / 变异 **953 条 4 片全中** / doc-lint ✓ / coverage 76.5%。
> **边界**：Windows 行为（引号/空格路径/4 套件）只能靠 CI windows 腿验证；覆盖率基线是 macOS+Node24 实测，
> CI 为 Linux+Node20——首跑若因平台差异点红，按 `DEVELOPER §7.4` 用 CI 实测值重建基线（不是回退闸门）。
> `agent.js`/`app.js` 架构拆分按方案留 v0.12.0（先拆主循环四阶段，再拆前端模块群）。

## v0.11.0（2026-12-03）— 全量代码审计修复（P0×4 + P1×18 + 门禁硬化 13）

> **patch，纯修复**：不新增能力。依据 `docs/AUDIT-v0.10.1.md`（6 域并行审计 5.2 万行，PoC 复现）。
> 完整说明见 `RELEASE-NOTES-0.11.0.md`。
>
> **P0（都有 PoC）**
> 1. **只读 git 执行不可信仓库配置的外部程序**：`git status` 会跑 `core.fsmonitor` 且子进程拿到完整 `process.env`
>    → 加 `-c core.fsmonitor=false` / `core.hooksPath=/dev/null` / `pager=cat` / `diff.external=` / `protocol.ext.allow=never`，
>    env 改白名单并清空 `GIT_*`。**这是唯一"打开别人的仓库即中招"的路径。**
> 2. **应用模式记账恒为 0**：`message_delta` 的 usage 整体覆盖，丢掉 input/cache → 合并 usage；
>    并**纠正契约测试 DS-03 的错误期望**（它此前把这个 bug 钉成期望，等于门禁锁死修复）。
> 3. **会话删除/改名不持锁**：删除后会话复活、并发改名**丢整份会话** → 全程持 `<session>.lock`、
>    锁文件不搬不删、锁内二次确认；改名目标用 `open(wx)` 独占占名，冲突改随机后缀。
> 4. **append 无残尾修复/fsync**：崩溃后新消息被静默吞、账本不可校验 → 补残尾换行 + fsync + 坏行可见。
> **P1（18 条）**：无令牌不能把 `sandbox` 降级（与 `permission=auto` 同闸门）· 家目录工作区不得读 `credentials.json`/`.ssh` ·
> `regex-safety` 补「可空原子重复」（此前 16 字符输出**冻死 8 秒**）· hooks 崩溃改 fail-closed · 脱敏补 Basic/Digest 与 `*_PWD` ·
> 坏帧置 truncated / 断流不重发非幂等 POST · 断连监听提前挂载（消除幽灵回合）· 更新签名默认 fail-closed ·
> `verify-release` 补六类判据 · desktop.yml publish 纳入全量门禁 · CLI 失败非零退出 · 命令层 ANSI 净化 · `--format json` 不被污染 · 等。
> **门禁硬化（13 条）**：把"看起来在测、其实测不到"的断言逐条修好——把 bug 钉成期望的 DS-03、只扫半个目录的守卫、
> 只在空闲状态测并发、纯桩 SSE、7 个不在 CI 的套件、`doc-lint ③` 匹配 0 也绿、`publish-update-sigs` 子串匹配版本 …
> **结构**：回合生命周期收进 `src/web/chat-lifecycle.js`；`createAgent` 2294→2220、`runTurnInner` 1760→1707、
> `runWebServer` 1036→986、`handleChat` 723→673（只许降不许升的基线守住了）。
> **门禁**：typecheck 0 / strict 0 / preflight ✓ / smoke ✓ / `run-all` **67 套全绿** /
> 变异 **931 条 · 4 片全中**（新增 batch94/95/96/97/98 共 48 条）/ event-parity 0 / doc-lint ✓。
> **CI 首次实跑修正**：`fs-tools` 围栏在 Linux/Windows 误拒「家目录当工作区」，且 macOS 上因 `/var` 符号链接
> 让 deny 侧 realpath 不同口径而整条失效 → 两侧一律 realpath + 只 deny 具体敏感文件（违规计数 928→931，新增 batch98）。
> **边界**：部分 P2（读放大、repair 边界、sync-server 引导码、TOCTOU 之外的时序、schedule 越界）留待 v0.11.1；
> `desktop.yml` 与 `.github` 改动无法本地验证，需下次 tag 实跑；Linux deb 真机验收清单仍需人工走。

## v0.10.1（2026-11-20）— 审计遗留安全批 + 四项正确性修复 + 发版联动根治

> **patch，纯修复**：不新增能力、不改版本语义。完整说明见 `RELEASE-NOTES-0.10.1.md`。
>
> **① 安全批（5 份 v0.8.1 审计连续两版标"未修"的项）**
> - `src/permissions.js` 的包装前缀补 `su` / `runuser` / `pkexec` / `chroot` / `nsenter` / `unshare` / `capsh`。
>   此前 `pkexec rm -rf /`、`su -c 'rm -rf /'`、`chroot /srv rm -rf /` **无法被归一化到真正执行的命令**，
>   deny 规则看不到它们 → 绕过。`su/runuser` 的 `-c/--command` 值按 shell 分词**再归一化**（同 `env -S`）；
>   `chroot` 用 `skipOperand` 跳过 `NEWROOT`；不确定选项按"吃值"处理（fail-closed）。
> - 软 deny 改为**大小写不敏感**，并识别 `cmd /c`、`/C`、`cmd.exe /C`、`cmd /d /s /c`、`powershell -Command`，
>   `/c` 后的命令串再分词归一。
> - `bash` 沙箱不可用时**明确披露**（stdout 首行 + note：「⚠ 沙箱不可用：本次命令未隔离执行」），此前只在 note 里写。
> - **H-10（先核实后修）**：无令牌本机信任模式下，`POST /api/chat` 请求体的 `permission=auto` 此前可**直接提权**
>   （`server.js:972/978/990` 全程不查 `authEnabled`，而 `config.js:65/190` 早已以同理由返回 403）。
>   现在无令牌时 body 的 auto 失效、回落 config/preset 并在 banner 说明；有令牌或 config 本为 auto 不受影响。
> **② 正确性四项**
> - **会话侧车事务化**：删/改名会话时同步处理 `.jsonl` 与 `.events.ndjson` 等同一 basename 的所有侧车，
>   失败**逆序回滚**（不再留半删状态、不再留孤儿事件文件）。
> - **配置保存不再假成功**：`saveConfigAsync` 写失败返回 **500 + ok:false**（此前磁盘满/只读也返回 200）。
> - **`highlight()` 字符串高亮修复**：此前先转义再用原始引号正则匹配 → 字符串分支永不命中；
>   改为先按原文定位、切出片段再逐段转义包裹（XSS 安全不变）。
> - **符号链接能力探测**：非管理员 Windows 上创建符号链接抛 EPERM 会让套件直接崩；
>   现在探测一次并**显式打印"已跳过：本机不支持符号链接"**（不静默跳过、也不让套件红）。
> **③ 发版联动根治（v0.7.0 / v0.10.0 各踩一次的复发）**
> `scripts/sync-versions.mjs` 现在在 bump 时**自动把官方 Pack 的 `engines.mingdao` 上界放宽到下一个 minor**
> （`<0.10` → `<0.11`），只替换 `<…` 段、前导 `>=…` 逐字保留、非该形状不猜；`--dry-run` 只打印。
> `postversion` 的 `git add` 相应纳入 `desktop/package.json` 与 `packs`。
> **门禁**：typecheck 0 / strict 0 / preflight ✓ / smoke ✓ / `run-all` **64 套全绿**（新增 5 套）/
> 变异 **883 条**（新增 `batch93-security`、`batch93-v0101` 共 20 条）/ doc-lint ✓。
> **边界**：非管理员 Windows 的 EPERM 路径未在真机验证；`find -delete`、脚本文件、`$VAR`、自定义包装器
> 仍不可静态判定；删/改名会话时未持有会话锁（另有锁保护写入路径）。

## v0.10.0（2026-11-19）— 用户三项报障修复：deb 更新可用、线路自动选择、缓存命中

> **minor（用户可见能力变化）**：Linux deb 安装形态的更新链路真正可用、桌面更新/下载按地区自动选线路；
> 另含一项性能修正（缓存前缀稳定性）与状态栏口径诚实化。完整说明见 `RELEASE-NOTES-0.10.0.md`。
>
> **① deb 更新"确认后没反应"（真 bug，已定位到行）**：`dialog.showMessageBox(mainWindow ?? undefined, opts)`
> 在无父窗口时把 `undefined` 当成 options → 抛错被 `.catch(() => ({response:1}))` 吞成"用户点了稍后" →
> 流程静默终止。修：按有无窗口分别调用、异常记录并抛出；叠加**30s 空闲超时**（原来只有 5 分钟总超时）、
> **窗口标题进度**（`setProgressBar` 在多数 Linux 桌面不显示）、**先探测 `pkexec`** 再决定授权安装还是给手动命令、
> 失败弹窗统一加「打开日志」、每步日志带 `stage=feed|confirm|download|save|verify|sig|install`。
> **② 线路自动选择（此前只写在文档里、从未实现）**：新增 `desktop/endpoint.js`——香港/深圳双候选、
> 3s TTFB 探测、24h 缓存（`userData/endpoint.json`）、`MINGDAO_UPDATE_BASE` 覆盖、镜像 403/404/410/DNS
> 失败自动回退香港一次；应用于 deb feed / deb 包 / `.sig` / electron-updater `setFeedURL` / "去官网下载"链接。
> **③ 缓存命中率（真机实测定位，非猜测）**：`schemaTier`（只读档收缩 + 已用工具剥描述）默认开启，
> 且 WebUI 每回合新建 agent 会把"已用工具"集合清零 → **工具 schema 在回合边界反复翻转**，
> 而 tools 位于缓存前缀最前面 → 整段历史按未命中价重计（实测"只换 tools"命中掉到 63.9%，差 10.6 个百分点）。
> 修：`schemaTier` 默认关、剥描述由消息历史派生、请求只发协议字段（`wireMessages`）、reasoning 裁剪纯函数化。
> **实测口径**（`scripts/measure-cache.mjs`，真实端点）：2728 token → 93.8%；**16129 token → 99.2%**
> （未命中仅 134 token，是端点固定尾段，小 prompt 占比大、16K 会话 <1%）。
> **④ 状态栏口径诚实化**：`缓存命中 93.8%（120.0K/127.9K tok）` + tooltip 说明"新会话首个请求 / 压缩后首轮 /
> 端点固定尾段（约 130~170 token）都会拉低它；16K 上下文实测 99.2%"。**不改** `hit/(hit+miss)` 公式，不伪造指标。
> **门禁**：typecheck 0 / strict 0 / preflight ✓ / smoke ✓ / `run-all` **59 套全绿** / 变异 4 片 20 批全中 /
> doc-lint ✓；新增 `test/cache-stability.js`（25 项）、`test/desktop-endpoint.js`（17 项）、`test/deb-update.js` 扩到 20 项。
> **边界**：`pkexec`/polkit 弹窗、`dpkg -i` 实际安装、窗口标题进度、深/港真实速度**只能在 Linux 桌面机人工验收**（CI 不装系统包）。

## v0.9.1（2026-11-15）— 修正 npm 包的示例 pack 窗口（0.9.0 的 npm tarball 与 tag 漂移）

> **patch，纯打包修正**：产品代码与 v0.9.0 **逐字节相同**，桌面安装包同理。
> 完整说明见 `RELEASE-NOTES-0.9.1.md`。
>
> **问题**：npm 上的 0.9.0 tarball 里 `packs/example-hello/pack.json` 的引擎窗口仍是
> `>=0.4.6 <0.9`（tag 树是 `<0.10`），**恰好排除了 0.9.0 自己** →
> `npm i -g mingdao-harness@0.9.0` 的用户执行 `mingdao pack install example-hello` 会被拒绝。
> 根因：发版时 tag 被重打两次（修 pack 引擎窗口 / 补 `desktop/deb-update.js` 打包白名单），
> 而 `npm publish` 用的是**更早**的工作树快照；既有门禁只检查工作树，不检查用户实际拿到的 tarball。
>
> **修正**：本版从 tag 树重新打包发布，tarball 与 tag **逐字节一致**（已用新门禁核对）。
> **新增门禁**：`scripts/verify-npm-tarball.mjs`——发布后从 registry 拉 tarball，与 tag 树逐字节比对
> `package.json` / `packs/example-hello/pack.json` / `packs/example-hello/pack.mjs` /
> `src/deepseek-app.js` / `src/app-protocol.js` 的 sha256，并核对版本号；不一致即 exit 1。
> 已写入 `docs/RELEASE-CHECKLIST.md`（npm 发布后**强制**执行）。
> **门禁**：typecheck 0 / strict 0 / preflight ✓ / smoke ✓ / `run-all` 57 套 / 变异 863 条 / doc-lint ✓。

## v0.9.0（2026-11-15）— Linux deb 安装形态自动更新

> **minor（新能力）**：按项目版本语义，对外可见的新能力走 minor，patch 只收修复。
> 完整说明见 `RELEASE-NOTES-0.9.0.md`。
>
> **背景**：此前 deb 安装形态（`/opt/MingDao Harness/`）在检查更新时只弹"请到官网下载"——
> `electron-updater` 的 Linux 自更新只支持 AppImage。deb 用户因此拿不到任何应用内更新。
>
> **做法**：不走 electron-updater，改走**我方独立 feed** `updates/latest-linux-deb.yml`
> （`gen-update-feeds.sh` 产出：version / path / sha512 / size / releaseDate；不复用 `latest-linux.yml`
> 的 `files:`，以免干扰 electron-updater 对 AppImage 的选择）。客户端流程：
> 拉 feed → 语义化版本比较 → 下载 `.deb`（≤400 MiB、带进度）→ **sha512 + 来源签名（ed25519）双校验** →
> `pkexec dpkg -i`（一次管理员授权）→ 提示重启。
> **任一校验不过即删除文件并拒绝安装**；提权失败/取消会给出可复制的 `sudo dpkg -i <path>` 与安装包路径。
> 新增 `desktop/deb-update.js`（6 个纯函数，零依赖）与 16 项单测 + `batch92` 变异守卫。
>
> **已回填**：`latest-linux-deb.yml` 已为 0.8.2 补一份（sha512 与 OSS 上的 deb 逐字一致），
> 0.8.2 的 deb 用户因此能收到本版更新。
> **打包白名单（发布前拦截）**：`desktop/main.js` 顶部静态 import 新增 `deb-update.js`，但
> `electron-builder.yml` 的 `files` 是穷举白名单、漏了它 → 打包版主进程 `ERR_MODULE_NOT_FOUND`，
> Electron 弹「A JavaScript error occurred in the main process」模态框，CI 的 Linux 冒烟在 xvfb 里
> 无人点确定而**永久挂住**（build 不结束 → publish 不跑）。已补白名单，并把 smoke §138 ④ 改成
> 从 `main.js` **派生**本地静态 import 逐个校验（不再靠人肉列举，杜绝同一齿根）。
> **版本窗口维护**：bump 到 0.9.0 会改变 `engines.mingdao` 的语义——旧窗口 `>=0.4.6 <0.9` 不覆盖 0.9.0，
> 会让官方示例 Pack 自身校验失败（v0.7.0 同类事故，已有 `test/pack-window.js` 守卫）。本版把它放宽为
> `>=0.4.6 <0.10`，smoke 夹具同步；这是版本元数据维护，不是产品逻辑变更。
> **门禁**：typecheck 0 / strict 0 / preflight ✓ / smoke ✓ / `run-all` **57 套全绿** / 变异 4 片全中 /
> doc-lint ✓。
> **边界（重要）**：真实的 `dpkg -i`、polkit 授权弹窗、`pkexec` 失败回落**无法在 CI 验证**（CI 不安装系统包），
> 只覆盖"决定装不装"的纯逻辑与源码接线，需在 Linux 桌面机人工验收；AppImage / Windows / macOS 路径一行未改。

## v0.8.2（2026-11-15）— DeepSeek 应用协议收尾（错误不再成功）+ 两处门禁诚实化 + 应用模式记账

> **patch，纯修复**：不引入新能力，应用模式仍 experimental / 默认关闭。
> 依据 5 份 v0.8.1 审计报告（1 份自审 + 4 份第三方）与审计方给出的 24 项协议准入套件。
> 完整说明见 `RELEASE-NOTES-0.8.2.md`，路线见 `docs/PLAN-v0.8.2.md`。
>
> **① 错误不再"成功"（T01/T02/T03/T04）**：请求固定 `stream:true`；2xx 但非 SSE 明确失败；
> 新增机器可读 `outcome`（`ok|truncated|failed|refused`，`ok===true` 仅当 `ok`）；SSE 按空行分派、
> 合并多行 `data:`、正确处理 CRLF 与 EOF 残行；缺 `message_stop` → `truncated`；坏帧与
> `event: error` 不再静默放过；**拒答撤回**（不落盘、不发成功通知、CLI 非零退出、前端清屏）；
> 工具结果按官方 `content_block.tool_use_id` 配对（删除"最后一次搜索"回落）；多轮历史原样保留
> 原始内容块（`signature`/`kind`/`id`）。
> **② 预算与能力（T05/T06）**：新增 `src/app-protocol.js` 纯函数预算层——文档 100 MiB / 合计 32 MiB / ≤20 个、
> ASR 仅 WAV/Ogg Opus ≤8 MiB ≤120s、TTS ≤10000 字符 ≤64 KiB，**超限在读取/上传前失败（零网络调用）**；
> `supportsAppTools` 改精确表，`resolveAppModel` 三入口统一回落 `deepseek-flash`。
> **③ 记账（4/4 报告共识）**：应用模式此前完全不进 `cache-stats`、日上限形同虚设——现在 CLI/Web 都记账
> 并受成本护栏约束。
> **④ 门禁诚实化（G1/G2/T07）**：`doc-lint` ② 因 v0.8.0 分发表重构而**匹配 0 个却判绿**（空转守卫）→
> 现在读 `DISPATCH_TABLE`、输出 20 个、**0 个或 <15 即红**；`mutation-coverage` 不认 `const F='…'` 别名，
> 把 `deepseek-app.js` 的 12 条变异记成 0 条 → 已修并加"大模块零变异"告警；24 项协议套件入 `run-all` 与 CI。
> **⑤ 账本/预算（F1/F2）**：Ctrl+C 中断两处出口补 `markOutcome('aborted')`（此前记成 `done`）；
> 非末轮步数耗尽不再吞掉 `maxRounds-1` 轮续跑预算。
> **门禁**：typecheck 0 / strict 0 / preflight ✓ / smoke ✓ / `run-all` **56 套全绿** / 协议套件 **24/24** /
> 变异 4 片全中（含 `batch91` 新代码守卫）/ event-parity exit 0 / doc-lint ✓。
> **边界**：真实开发账户验收未执行（全部假 fetch 契约测试）；WebUI 附件不进应用接口；`latest_reminder` 未接线；
> 覆盖率闸门仍关闭。

## v0.8.1（2026-11-14）— WebUI 应用模式开关 + 空态示例随机化

> 本版给 WebUI 输入区加一个 **🔍「应用模式」开关**：开启后这一轮交给 DeepSeek 应用接口
> 在服务端执行**联网搜索 / 深度思考 / 阅读链接**，一轮只发 **1 次 HTTP 请求**；同时把新建对话的
> 空态示例改成**办公 / 生活 / 编程三类各 5 条随机抽三条**（每次进入空态都不一样，旧的开发向
> 三条已移除）。**默认关闭**：不开启时请求体与行为逐字节不变；`src/agent.js` 的工具循环
> **一行未改**，`server.js#handleChat` 只加一行分派。完整说明见 `RELEASE-NOTES-0.8.1.md`。

### 一、WebUI 应用模式开关（`21b7f2f` / `5039296` / `da82c78` / `8aa14e9`）

- 新增 `src/web/app-mode.js`（纯函数层，零依赖、无 IO）：
  `appFrameOf`（`streamAppChat` 的 delta → 既有 SSE 帧：thinking→reasoning、text→text、
  search/fetch/citation/title→appSearch/appFetch/appCitation/appTitle，usage/stop/未知不产帧）、
  `buildAppMessages`（只留 user/assistant 的字符串 content、丢 tool/system/附件数组/附加字段、
  取最后 `maxTurns*2` 条并追加当前文本）、`appModeEnabled` / `appModelOf` / `shouldRunAppMode`。
- 新增 `src/web/app-mode-run.js`（服务端编排，从 `handleChat` 切出）：解析 provider
  （`MINGDAO_APP_BASEURL` 可注入）→ `streamAppChat` → 逐帧 `send()`（沿用既有 taskId/streamSeq）→
  成功 `appendMessages(user+assistant)`、仅默认时间戳名按服务端标题改名、发 `done`、`finishChat()`；
  失败先发完已产出正文再报错；连接关闭 abort 上游。
- `src/web/server.js`：`handleChat` 只加**一行**分派；`/api/state` 透出 `appMode`（前端据此决定
  按钮可见性）。`src/agent.js` 与 Agent 路径**一行未改**。
- 前端（`index.html` / `app.js`）：composer 内 `#appSearchBtn`（**图标 🔍**，默认关闭、`.on` 高亮）；
  开启时 `send()` 带 `appMode/search/think`（关闭时请求体与改动前逐字节一致）；
  `appSearch`/`appFetch` 以 `msg-sys` 插正文前，`appCitation` 正文后汇总「参考：…」（≤5 条）；
  入口兼容 `ev.delta ?? ev.text`（不复制第二套渲染分支）。
- **可见性口径**：当前配置模型是 **flash 家族**（`deepseek-flash*`）即显示开关（`appApi.enabled`
  也会显示），不再「默认关就永远看不见」。执行闸门 `shouldRunAppMode` =
  **显式 UI 开关**（`body.appMode===true`）**且**（`appApi.enabled` **或** 本回合模型是 flash 家族）——
  UI 开关本身即显式同意，与 CLI `mingdao app` 同口径。
- **结构守卫**：判据移进 `shouldRunAppMode` 后，`runWebServer` 1009→**1008**、`handleChat` 696→**695**
  （实测各降 1 行，基线按实测同步，只许降不许升）。
- **发布前门禁修复（`8aa14e9`，仅注释移动）**：`da82c78` 把 `shouldRunAppMode` 的 JSDoc 插在
  `appModelOf` 的 JSDoc 与函数之间，`appModelOf(cfg)` 因此丢掉 `@param` → `tsc` 报 `TS7006`
  （typecheck / strict 双红）。发布前门禁复跑发现；修复只移动注释位置，函数体与行为零变化。

### 二、空态示例随机化（`5039296`）

- `src/web/viewmodel.js`：新增 `EXAMPLE_PROMPTS`（**办公 / 生活 / 编程各 5 条**，每条 ≤26 字）与
  `pickExamples()`（每类先随机 1 条保证三类覆盖，再 Fisher–Yates 打散；同批不重复；
  `rng` 可注入、`count` 越界安全）。
- 前端 `renderEmptyState()` 用一次性标记 `emptyExamplesDrawn`：**每次进入空态重抽一次**
  （新建对话 / 删空消息），输入与频繁重绘时不抖动；离开空态重置。
- 旧的开发向三条（「给这个仓库写 README / 跑测试修失败 / 解释 agent.js」）已移除；编程类只保留
  1 条与本仓库相关的（`解释 src/agent.js 的主循环`），其余为通用任务。

### 三、占位文案收紧（`5039296`）

- 输入框占位改为 `输入任务…（Enter 发送 · 生成中 ⌘/Ctrl+Enter 插话）`——
  图标按钮占位后原长文案在 1440 宽下换行被裁切。

### 四、测试与门禁

- 新增 `test/app-mode.js` **21 项**：帧映射六种 + 未知/null、历史裁剪、配置默认值、
  **真实 HTTP 服务 + 本地 Anthropic SSE 桩**的完整链路（无 Key 文案 / 一轮 1 次请求 / 服务端工具与
  think / 帧序列 / 会话落盘 user+assistant / 服务端标题改名 / **关闭态回落 Agent 路径且零应用帧**）、
  接线绊线（按钮 / 请求字段 / 三帧渲染 / 双闸门 / Agent 路径仍在）。
- `test/viewmodel.js`：新增示例池断言（三类覆盖 / 每条 ≤26 字 / 同批不重复 / 固定 rng 可复现 /
  连续抽签有随机性 / `count` 越界安全）。
- `test/run-all.mjs` **54 → 55 套**；`ci.yml` 增加 `app-mode` 一步（失败原文进注解，与其它步骤同口径）。
- `test/structure-limits.js` 基线按实测同步（1008 / 695）。
- 门禁（发布树）：typecheck 0 / strict 0-0 / preflight ✓ / smoke ✓（单独 + 私有 TMPDIR）/
  run-all **55/55** / `mutate:shard` 4 片 **840 条 0 逃逸** / event-parity / coverage（只报告）/
  doc-lint ✓ / diagnose ✓。

## v0.8.0（2026-11-14）— DeepSeek 应用全家桶接入（搜索/文件/语音）+ 两处性能优化

> 本版接入 DeepSeek「应用全家桶」API：服务端联网搜索 / 深度思考搜索 / 阅读链接 / 文件解析 /
> 安全校验 / 服务端会话标题 / 语音（ASR、TTS），并新增 `mingdao app` 命令。**用户可见：有**，
> 但**默认关闭**——`cfg.appApi` 不配置时行为一字不变，Agent 工具循环零改动。另外两处性能：
> 应用模式一轮深度思考搜索只发 **1 次 HTTP 请求**；每步 token 总数只遍历一次（M-5）。
> 完整说明见 `RELEASE-NOTES-0.8.0.md`。

### 一、应用全家桶 API 客户端（`5951291` / `c3cfb4d`）

- 新增 `src/deepseek-app.js`（零依赖、可注入 fetch）：`buildAppRequest`（Anthropic Messages 形状）、
  `applyAppEvent`（流式块解析）、`streamAppChat`、`uploadAppFile`、`transcribeAudio`、
  `synthesizeSpeech`、`buildLatestReminder`、`supportsAppTools`、`apiRoot`。
  - **Messages 服务端工具**：`deepseek_web_search`（含图片搜索、深度思考搜索 `deep_search`）与
    `deepseek_read_url`；`safety_check`（`high`/`low`/`off`）、`title`（服务端会话标题）。
  - **Files API**：`purpose` 解析两档（`rich_layout_recognition` / `text_recognition`）+ `user_data`；
    上传顺序钉死（`purpose` 必须在 `file` 之前），引用文件带 `anthropic-beta`。
  - **ASR / TTS**：`POST {base}/v1/tools/asr`（multipart）与 `POST {base}/v1/tools/tts`（JSON，
    返回裸 PCM 24kHz 单声道 16-bit 小端），都走 `Authorization: Bearer`。
  - `latest_reminder`：官方五项逗号分隔、日期用**本地**时区（UTC 会差一天）。
- 并发修正（`c3cfb4d`）：搜索结果按 `tool_use_id` 配对，并发调用不再错配；流内 `error` 事件判
  `ok:false` 但保留已产出正文（生成中途失败 HTTP 仍是 200）。
- `provider.appChat(opts)`（`src/providers/index.js`）：供库调用方直接使用，复用同一次
  `resolveProviderConfig` 的 `baseUrl`/`apiKey`（`...opts` 在后，可覆盖）。

### 二、`mingdao app` 命令（`cfe4a0d`）

- `src/commands/app.js`（723 行）：
  `mingdao app "问题" [--search|--think|--no-url|--file <路径>|--json|--out|--voice stella|tide]`，
  以及 **`--asr <音频>` / `--tts "文本"`** 两种单接口调用。
  - `--file` 可多次；按扩展名决定 purpose（PDF/Word/PPT/图片 → 版面解析；md/csv/源码 → `user_data`）。
  - `--voice` 时聊天后把正文合成 PCM；`--json` 输出 8 个字段的结构化结果。
  - 无 API Key / 缺问题 / 非法参数都**非零退出并给可操作提示**（不静默成功）。
- `cfg.appApi`（`src/config.js`）：**默认关闭**，且缺省**不落盘、不在内存新增字段**；
  归一化只认字面量 `true`（`"true"` 不算），`safetyLevel` 白名单外回落 `high`，
  `model` 非 flash 系回落 `deepseek-flash`。
- `src/cli.js`：分发表提升为模块级常量 `DISPATCH_TABLE`（结构守卫只许降不许升，`main` 反而变短）。

### 三、性能

- **应用模式一轮深度思考搜索只发 1 次 HTTP 请求**：客户端工具循环里每搜一次都要「模型 → 工具 →
  再发一次带全上下文」；服务端把 `search → open_page → find_in_page → 作答` 全放在一次请求内。
  钉成断言：`test/deepseek-app.js` ⑰ 断言 `fetch` 调用次数 `=== 1`（会话越长省下的重发 token 越多）。
- **服务端标题省一次模型调用**：标题随 `message_delta.delta.title` 返回，不再单独补全一次。
- **M-5 单遍 token（`src/agent.js`）**：`sanitized` 本步内不变，`promptTokens` 只遍历一次；
  此前成本护栏与 prefill 预告各遍历一遍（每步 2 次 O(n)）。

### 四、对拍分类修正（`scripts/event-parity.mjs`）

- `format=2` 但**只有 `compact` 没有 `messages.replace`**（某次整份重写未落事件）单列
  `incomplete` 并点明原因，不再误判为「重放回归（fail）」——这类日志无法从事件流回溯，
  是历史写失败，不是本版 bug。

### 五、测试与门禁

- 新增 `test/deepseek-app.js` **19 项**、`test/app-command.js` **32 项**；
  `test/mutate/batch90-app-api.mjs` **12 条**变异；`test/run-all.mjs` **52 → 54 套**。
- `ci.yml` 增加两步（`deepseek-app` / `app-command`），失败时同样把断言原文做成注解。
- `packs/example-hello/pack.json`：`engines.mingdao` 放宽为 `>=0.4.6 <0.9`；
  `test/smoke.js` 同步 16 处 manifest 夹具窗口（`<0.8` → `<0.9`，断言意图不变）——
  v0.7.0 教训：版本 bump 本身就是一次代码变更，`pack-window` 守卫与 smoke 夹具都会当场红。

## v0.7.2（2026-11-10）— 修复桌面更新无法自动关闭

> 本版是**桌面端补丁**：macOS 点「立即重启安装」后应用不退出、需手动关闭才能继续安装。
> **用户可见**：更新安装现在会真正自动退出并完成。完整说明见 `RELEASE-NOTES-0.7.2.md`。

### 修复

- `desktop/main.js`：放行分支在 `quitAndInstall()` 前**显式**置位 `autoInstallOnAppQuit = true` 与
  `quitting = true`，保证「重启安装」一定先真正退出应用。
  - 根因①：`autoInstallOnAppQuit` 曾因「拒绝更新」被置 false 时，`quitAndInstall()` 会直接
    `install()` 而不 `app.quit()` → 运行中的 .app 无法被替换（macOS 替换 bundle 需进程先退）。
  - 根因②：托盘 close 处理器在 `quitting` 未置位时把窗口 `hide` 而非 `close`。

### 发布流程

- `docs/RELEASE-CHECKLIST.md`：更新来源签名发布**必须排在 `gen-update-feeds` / `update-downloads`
  之前**（v0.7.1 空窗事故：feed 已翻到新版、`.sig` 仍 404 → 客户端弹「未验证来源签名」）。

## v0.7.1（2026-11-10）— 四份审计报告的止血与性能

> 本版是四份审计报告（S/H/M/A）的**止血与性能**收口。**用户可见的翻车级修复**：桌面自动更新
> 主路径从 legacy 单钥改为密钥环 `UPDATE_PUBLIC_KEYS`——否则 0.6.45 起发布的 current 签名会被
> 真实客户端「验签失败 → 拒绝」。**用户可见**：只读 git 不再能触发外部 diff/textconv 程序；
> 会话加载更快（事件读放大修复）。完整说明见 `RELEASE-NOTES-0.7.1.md`。

### 一、止血（H-02，翻车级）

- `desktop/update-verify.js`：`evaluateUpdate` 主路径改用密钥环 `UPDATE_PUBLIC_KEYS`（含
  `role: 'current'`），不再走 legacy 单钥；否则 0.6.45 起发布的 current 签名会被「验签失败 → 拒绝」。

### 二、性能

- **S4 事件读放大**：`readLastEventSeq` 导出、`loadSession` 一次解析、`diffMessages` 结构化、
  `readAfter` 尾窗游标、`sessionPreview` 8KB 上限、消息计数缓存。
- **H-7 会话列表**：N×2 读收为一次读。
- **H-6 模型发现**：并发 + 负缓存 + single-flight。
- **M-6 SSE 背压**：`write` 返回 false 时暂停、`drain` 恢复、128 帧未消费即断开。

### 三、正确性

- **S-5 会话写锁**：`withFileLockSync`；`state-locks` 16 子进程场景。
- **S-1/S-2/H-2 agent outcome 漏网出口**：`allSettled` 抽 `runToolBatch`、`markOutcome` 补点、
  `toolOk` 顶层解析。

### 四、安全

- **H-01 只读 git 外部 diff/textconv 围栏**：PoC 级回归 C2-14/15。

### 五、门禁接线

- **S2**：`ci.yml` 增加 tag 触发；`desktop.yml` 新增 `test` job，`publish` 依赖 `needs: [build, test]`。
- **M-11**：`session-events` 注册进 `test/run-all.mjs`（52 套）；覆盖率步骤名诚实化。

### 六、已知遗留（本轮为控风险未做）

- S-3 事件 append 与 S-5 会话写锁仍用同步锁（审计点名要异步化）；覆盖率门禁仍关闭（趋势参考）；
  strict 靠 1270 处 `@type {any}`；agent.js 仍未拆分；`.sig` 默认档仍 warn-and-install。
- 未做：Windows Authenticode、版本语义重整、Pack 子进程隔离。


## v0.7.0（2026-11-08）— 会话真源翻转为事件日志（可一键回退）

> **本版把会话读取真源从 `.jsonl` 消息数组翻到事件日志（`events`）**——0.x 的 minor，
> 语义上是「会话真源翻转」。**用户可见：无强制变化**：历史会话仍按原样显示（旧格式
> `session.start.data.format < 2` 永远回退消息数组），新会话以事件日志为真源；任何对拍不一致
> 只 warn（带文件与首个差异位置）并自动回退消息数组。**运维级一键回退**：
> `MINGDAO_EVENT_SOURCE=messages` 立即回到旧真源，不改配置、不重启改文件。
> 证据见 `docs/EVENT-SOURCE-EVIDENCE.md`（4 类真实会话对拍 4/4、双读 `deepEqual` 4/4）。
> 完整说明见 `RELEASE-NOTES-0.7.0.md`。

### 一、默认真源翻转为 `events`（`6378034`）

- `src/config.js`：`DEFAULT_EVENT_SOURCE = EVENT_SOURCE_EVENTS`（`EVENT_SOURCE_ENV = 'MINGDAO_EVENT_SOURCE'`）。
- 优先级链：**`MINGDAO_EVENT_SOURCE`（环境变量）> `config.eventSource` > 默认 `events`**。
  环境变量只在**读取时**生效、**不落盘**（写回配置仍只走配置值；撤销变量即恢复配置文件的值）。
- **非法值视为「未设」**：拼错 / 大小写不符 / 空串都继续走 `config.eventSource` / 默认 `events`，
  **不会**悄悄回落 `messages`（否则一个拼错的变量就能把真源切回旧路径）。
- **旧格式日志永远回退**：`session.start.data.format < 2`、无事件侧车、侧车读失败一律静默回退
  消息数组——旧会话的读取字节不变。
- 对拍不一致 → warn（带文件与首个差异位置）+ 回退（既有机制，**判据未改**；消息数组始终是兜底真源）。

### 二、运维级一键回退

```bash
MINGDAO_EVENT_SOURCE=messages mingdao ...   # 立即回到旧真源（不必改 config.json）
```

- 也可显式写 `"eventSource": "messages"`；环境变量优先于配置文件，适合「先止血再排查」。
- 事件侧车仍照常双写，回退只影响**读取路径**，不丢数据。

### 三、过时文案修正

- `desktop/update-verify.js`：签名缺失的 warn 日志不再说「发布链路尚未接入签名」，改为
  「没能取得本版更新的发布签名」（阶段二已在 0.6.45 接入，旧文案与事实不符）。

### 四、证据与测试

- `docs/EVENT-SOURCE-EVIDENCE.md`：4 类真实写入路径（工具调用 / 自动压缩 / 手动 `/compact` /
  resume 继续）对拍 **4/4**、`eventSource=events` 与 `messages` 双读 `deepEqual` **4/4**，
  `fail=0`、`incomplete=0`——满足翻默认门槛。
- `scripts/make-event-fixtures.mjs`：可重复造上述 4 类真实会话（临时 `MINGDAO_HOME` + 桩 provider
  驱动真实 CLI/REPL，不手写 `.jsonl`），造完即跑对拍与双读交叉验证，`--rm` 清理。
- `docs/ROADMAP-v0.7.md` §1.1 标记 B2-b 完成。
- 套件：`event-source` **27 项**、`update-signing` **12 项**、`batch86` **10/10**；变异总数 **804 条**。

### 五、兼容性修复：示例 Pack 的引擎窗口

- `packs/example-hello/pack.json` 的 `engines.mingdao` 从 `>=0.4.6 <0.7` 放宽到 `>=0.4.6 <0.8`。
  否则本版（0.7.0）自身会让**官方示例 Pack 校验失败、无法挂载**——这是版本号翻到 0.7.0 后
  在 tag 树上跑 smoke 才暴露的（本地门禁跑在 0.6.45 的版本号下，CI 是第一次以 0.7.0 执行）。
  这是**版本窗口元数据**，不是产品逻辑变更。
- `test/smoke.js` 的 manifest 夹具同步放宽（16 处），断言意图不变（合法 manifest 仍必须通过、
  各类非法 manifest 仍必须被拒）。
- 待办：Pack 生态的 `engines` 窗口应随内核 minor 定期复核；本版只修官方示例与夹具。

### 六、未做 / 已知边界

- 派生以**对拍为门**：不一致只 warn + 回退，不阻断会话读取，也不改名/不迁移文件。
- 未覆盖的样本类型（翻转后仍建议补样）：中断占位（`interrupt` + 悬空 tool 回填）、审批拒绝、
  `/clear` 产生的 `messages.replace`、工具执行失败 / 参数解析失败、WebUI 服务端写入路径、
  真实远端 provider 的 usage/reasoning 字段差异。
- 更新来源签名（`.sig`）阶段二**已接入（0.6.45）**——本版不再是待办；**Windows Authenticode 仍未接**；
  桌面更新下载仍走 **OSS 香港**，国内镜像提速待做。
- 默认档签名策略沿用 0.6.45：`warn-and-install`（缺失签名时提示后放行）；
  `MINGDAO_REQUIRE_UPDATE_SIGNATURE=1` 仍可 fail-closed。


## v0.6.45（2026-11-08）— 更新来源签名接入发布链路（阶段二）

> **本版起，更新包的「来源签名」真正进入发布链路**：CI 签出的 `<安装包>.sig` 由
> `scripts/publish-update-sigs.mjs` 搬到官网 `/updates/`，客户端按 `/updates/<包名>.sig`
> 取签名并用内置 `current` 公钥验签。**≥0.6.36 的客户端**更新时不再弹「未验证来源签名」，
> 直接走 `install`；**≤0.6.35 的客户端**只认已丢弃私钥的 `legacy-2025` 公钥，会看到
> 「更新包来源不可信，已拒绝」，**需手动下载一次**。默认档仍是 `warn-and-install`
> （签名缺失时提示后放行），`MINGDAO_REQUIRE_UPDATE_SIGNATURE=1` 仍可 fail-closed。
> 完整说明见 `RELEASE-NOTES-0.6.45.md`。

### 一、发布侧：`publish-update-sigs.mjs`（阶段二）

- 新增 `scripts/publish-update-sigs.mjs <版本>`：从 GitHub Release 取本版 `.sig` →
  `scp` 到源站 `/opt/1panel/www/sites/mingdao-site/updates/`；`--dry-run` 只列计划，
  `--dir <目录>` 可从本地已有签名发布（离线或 Release 取不到时）。
- 纯函数 `planSignaturePublish(assets, version)` 决定发哪些签名：
  - **只发本版安装包**的签名（别的版本混进来 → 旧 feed 验签会莫名失败）；
  - `latest.yml.sig` / `latest-linux.yml.sig` / `latest-mac.yml.sig` **不进 `/updates/`**
    ——客户端只对下载到的安装包验签；把清单签名放上去会让 `rm *.sig` 的回滚语义变模糊。
- 回滚：`ssh mingdao-server 'rm -f /opt/1panel/www/sites/mingdao-site/updates/*.sig'`
  → 立即回到「无签名 → 提示后照常安装」（warn-and-install）。
- 已实测端到端（2026-11-08）：`latest.yml` 里的包名 → 下载 `mingdao-setup-0.6.44-x64.exe`
  （80,202,343 字节）→ 取 `/updates/<包名>.sig` → 用客户端内置 `current` 公钥验签**通过**。
- **0.6.44 的 7 个安装包签名已在线上**（发布前手工发过并逐项验过）。

### 二、用户可见变化（重要）

- **≥0.6.36 的客户端**（内置 `current` 公钥）：更新时取到 `/updates/<包名>.sig`，验签通过 →
  走 `install`，**不再提示「未验证来源签名」**。
- **≤0.6.35 的客户端**（只认 `legacy-2025` 公钥，其私钥已丢弃）：本版签名由 `current` 密钥
  签发，验签失败 → 显示「更新包来源不可信，已拒绝」，**自动更新被拒**。
  这些用户需**手动下载一次**（<https://harness.mingdao.ai/#downloads>）；
  装成 0.6.45 之后，再往后的版本恢复正常自动更新。
- 文案更新：删掉过时的「发布链路下一版接入」，改为「没能取得本版更新的发布签名」。

### 三、文档与测试

- `docs/CODE-SIGNING.md §五` 状态改为「已接入」，写明版本门槛与回滚方式；
  `docs/RELEASE-CHECKLIST.md` 增加「发版后发布签名」一步与验收命令。
- 新增 `test/update-sig-publish.js` **5 项**（只发本版 / 清单签名不误发 / 由 sig 名还原
  安装包名 / 空输入 / 目标目录常量）；`test/update-signing.js` 11 项仍绿。
- `batch77 ⑦⑧` 的变异锚点跟随本版文案（失配必须红，不写宽容匹配）；`run-all` **46 套**。
- 一并纳入 0.7.0 翻默认的**覆盖性证据**（`e5d5a2c`，不改 `src/` 产品逻辑）：
  `scripts/make-event-fixtures.mjs` 用桩 provider 驱动真实 CLI/REPL，造「工具调用 / 自动压缩 /
  手动 `/compact` / resume 继续」四类真实会话并跑对拍 + 双读 `deepEqual`；
  `docs/EVENT-SOURCE-EVIDENCE.md` 记录门槛判定、构造方式、原样输出与未覆盖边界。

### 四、未做 / 已知边界

- **默认档未改成 fail-closed**：仍是 `warn-and-install`——签名缺失（发布侧故障 / 网络取不到 /
  feed 被剥离签名）时宁可提示后放行，也不把用户挡在更新之外；
  `MINGDAO_REQUIRE_UPDATE_SIGNATURE=1` 仍可用于强制拒绝。
- **`legacy-2025` 客户端没有回退通道**：其私钥已丢弃，无法为它们补签名；只能手动下载一次。
- **Windows Authenticode 未接入**：与更新来源签名是两件事，SmartScreen 提示不变。

## v0.6.44（2026-11-08）— 事件为源的灰度开关（默认不变）+ 判据单源

> **本版不改变任何用户可见行为**：默认读取路径仍是 `.jsonl` 消息数组，与 v0.6.43 逐字节一致。
> 新增的 `config.eventSource` 只是一个**默认关闭的灰度开关**：只有显式设为 `"events"` 时，
> `loadSession()` 才会尝试用事件日志重放，并且**必须与消息数组对拍一致才采用**；不一致就
> warn（带文件与首个差异位置）并回退。对拍判据从「脚本与实现各一份」收敛为**单源**
> （`src/session-events.js#diffMessages`）。同时处理了一次**变异锚点跟随**——`batch48 ⑨` 因
> `loadSession` 返回形状变化而失配时**响亮失败**（不是静默通过），已更新锚点恢复 10/10。
> 完整说明见 `RELEASE-NOTES-0.6.44.md`。

### 一、`config.eventSource` 灰度开关（默认 `messages`）

- 新增 `src/config.js` 导出：`EVENT_SOURCE_MESSAGES` / `EVENT_SOURCE_EVENTS` /
  `DEFAULT_EVENT_SOURCE = 'messages'`；`normalizeEventSource()` **只认字面量 `'events'`**，
  其余（缺省 / 大小写不符 / 任意非法值）一律回落 `'messages'`。读配置、写回、直接调用
  `loadSession(file, cfg)` 三条路径共用同一判据。
- 配置对象里**没有** `eventSource` 字段时**不新增**——旧配置文件字节不变。
- `loadSession(file, cfg)`：
  - 默认（`messages`）：只读 `.jsonl` 消息数组，**不读事件源、不 warn**，返回值形状
    `{file, messages}` 与旧版完全一致；
  - `events`：仅当 `session.start.data.format >= EVENT_LOG_FORMAT`（2）**且**与消息数组逐条
    对拍一致时才采用 `replayToMessages` 派生结果；
  - 对拍不一致：`console.warn` 一行（含会话文件、原因、`差异位置：第 N 条`），并**回退消息数组**；
  - 侧车缺失 / 格式戳缺失或过旧 / 读失败：**静默回退**（灰度常态，不刷 warn）。
- `src/commands/repl.js`、`src/web/server.js`、`src/web/routes/domains/sessions.js` 把 `cfg`
  传给 `loadSession`；`repairSessionEvents(file, cfg)` 仍在派生之后执行，顺序与对拍工具同口径。
- **默认路径字节级不变**：用 75 个真实会话逐一 `JSON.stringify(loadSession(file))` 对比，
  **75/75 一致**。
- **风险**：`events` 分支仅用于灰度验证，不能当成新默认；翻默认必须等
  `scripts/event-parity.mjs` 的真实会话证据（pass 覆盖足够广、incomplete 清零），**本版不翻**。

### 二、判据单源：`diffMessages` 收敛到 `src/session-events.js`

- 此前 `diffMessages` / `isPrefixPair` 在 `scripts/event-parity.mjs` 与 `src/session-events.js`
  各有一份（B2-b 引入时复制），**两份判据迟早漂移**：对拍工具说「等价」、被测代码却按另一把
  尺子回退。
- 现在实现只住在 `src/session-events.js`，`scripts/event-parity.mjs` **import 并再导出**，
  对外签名不变；脚本只做采集与汇总。
- `test/event-source.js` 同时覆盖脚本入口与实现，防止「单源」退化回复制。

### 三、变异锚点跟随：失配必须红，不能静默通过

- `loadSession` 返回 `messages: result` 后，`batch48 ⑨` 的锚点字符串失配。变异器**响亮失败**
  （`变异点未找到`），而不是静默算作「已变异且未逃逸」——这正是我们想要的失败模式。
- 已更新 `test/mutate/batch48-ts.mjs` 锚点，batch48 恢复 **10/10**。
- 原则：代码形状变了，变异锚点必须跟着改；锚点找不到要**红**，否则变异测试会变成空转。

### 四、测试、CI 与门禁

- 新增 `test/event-source.js` **19 项**：默认逐字节一致 / 非法值当 messages / events 对拍一致
  才采用 / 不一致 warn 且回退（含差异位置）/ 条数不同 / 格式戳缺失或过旧静默 / 无侧车 /
  半行损坏 / 读失败 / `messages.replace` 后 append / 返回值形状与修补副作用 / 深拷贝 /
  配置读回归一化 / 空事件文件 / 派生新数组。
- `test/run-all.mjs` → **45 套**（新增 `event-source`）；CI 新增独立步骤 `event-source`
  （Linux / Windows，macOS 跳过），失败时把断言原文做成 `::error` 注解。
- `test/mutate/batch86-event-source.mjs` **9 条**；变异总数 **74 批 803 条**。
- 本版门禁：typecheck / strict / preflight / smoke（单独 + 私有 `TMPDIR`）/ run-all 45 /
  变异 74 批 803 条 / event-parity / coverage（只报告）/ doc-lint / diagnose 全绿。

## v0.6.43（2026-11-08）— 修主入口守卫的静默失效 + 事件日志格式戳

> **修掉一个「看起来成功」的失效**：`scripts/event-parity.mjs` 经**符号链接路径**调用时，主入口守卫
> `import.meta.url === file://${argv[1]}` 永远不成立——Node 把模块解析成 realpath，而 `argv[1]`
> 仍是链接路径，于是整段 CLI 不执行却 **exit 0、零输出**。现在改为比较 `fs.realpathSync`，
> 并补 `test/event-parity.js ②`：专门经符号链接调用，断言**必须有输出**。
> 同时给事件日志加**格式戳** `EVENT_LOG_FORMAT = 2`（`session.start.data.format`），让双读对拍
> 能可靠区分「旧日志不可回溯」与「新日志重放回归」——初版靠「无 `messages.replace`」猜，
> 会把**内容不一致**误判成历史噪声。
> **用户可见：无变化**（事件日志是旁路，读取路径与 UI 均未改）。
> 完整说明见 `RELEASE-NOTES-0.6.43.md`。

### 一、主入口守卫改 realpath（`cf77afc`）

- 现象：`node scripts/event-parity.mjs` 经 `/tmp/...`（macOS 上符号链接到 `/private/tmp/...`）调用时
  **静默 exit 0、零输出**。根因是 `import.meta.url`（realpath）与 `file://${argv[1]}`（链接路径）
  字符串永不相等，`if (isMainModule())` 整块被跳过；失败模式是「看起来跑过了」，比报错更危险。
- 修复：`event-parity.mjs` 与 `oss-sync.mjs` 的主入口改为
  `fs.realpathSync(fileURLToPath(import.meta.url))` vs `fs.realpathSync(argv[1])`，两侧都归一化；
  realpath 失败时返回 `false`（不误判为主模块）。
- **同类错误第三次出现**：`sign-release-assets`（Windows 盘符）、`prune-downloads`（同）、这次（符号链接）。
  根因都是**用字符串比路径**；主入口判定必须比较 realpath。
- 回归：`test/event-parity.js ②` 专门经符号链接目录调用脚本，断言 stdout 含「对拍结果」；
  仅断言 exit 0 不够——静默失效恰好也是 exit 0。

### 二、事件日志格式戳 `EVENT_LOG_FORMAT = 2`（`cf77afc`）

- `session.start` 的 `data` 新增 `format`：`1` = 0.6.35–0.6.41（`rewriteSession()` 不写事件，
  旧日志无法回溯）；`2` = 0.6.42 起（有 `messages.replace`）。
- 只在**新建**事件侧车时写一次（与既有 `session.start` 同口径）；旧日志没有该字段，读侧照常可读。
- 对拍据此三分类：
  - **pass**：逐条等价；
  - **fail**（exit 1）：不一致，且有**新格式戳**（`format >= 2`）**或**日志里已有 `messages.replace`
    ——能重放的日志对不上就是真回归；
  - **incomplete**（不计失败）：不一致，且**既没有新格式戳、整条日志也没有 `messages.replace`**
    （确属 0.6.41 及以前）——历史噪声；
  - **skip**：无事件侧车。
- 初版判据「无 `messages.replace` 且不一致 → incomplete」过宽：0.6.43 新建的日志带 `format: 2`，
  但只要没发生重写就没有 replace，内容被改坏也会被误判成历史噪声。现在 incomplete 必须同时满足
  「没有新格式戳」与「没有 replace」；0.6.42 的日志（有 replace、无戳）也按 fail 处理。
  `isPrefixPair` 仅保留为辅助诊断，不参与判定。

### 三、测试、CI 与门禁

- 新套件 `test/event-parity.js` **5 项**：等价会话 exit 0 有汇总 / **经符号链接调用仍有输出** /
  新格式 + 内容不一致 exit 1 / 无侧车跳过 / 旧格式 + 不一致判 incomplete。
- `test/run-all.mjs` → **44 套**；CI 新增独立步骤 `event-parity`（Linux/Windows，macOS 跳过）。
- 本版门禁：typecheck / strict / preflight / smoke（单独 + 私有 `TMPDIR`）/ run-all 44 /
  变异 73 批 794 条 / event-parity / coverage（只报告）/ doc-lint / diagnose 全绿。

## v0.6.42（2026-11-08）— §1.1 B2-a：事件日志完整记录消息 + 双读对拍

> **事件流终于能重建整份历史**：`rewriteSession()`（手动 `/compact`、`/clear`、CLI/worker 全量
> 重写等）此前**一个事件都不写**——重写后的消息窗口只存在于 `.jsonl`，事件重放永远停在旧基线
> （自动压缩路径另有一条 agent 侧 `compact` 事件携带基线，其余重写路径没有）。
> 本版新增 append-only 的 `messages.replace{messages, reason:'compact'|'resume'|'rewrite'}`，
> 在会话文件**写盘成功之后**追加；事件写失败只 warn，**会话写入不受影响**；`eventLog=false` 时
> 完全不写。同时新增双读对拍工具 `scripts/event-parity.mjs`（pass / fail / incomplete 三分类），
> 为 v0.7.0 B2-b「切真源」立硬门槛：**真实会话对拍 fail 必须为 0**。
> **用户可见：无可见变化**（内部事件日志更完整，读取路径与 UI 均未改）。
> 完整说明见 `RELEASE-NOTES-0.6.42.md`。

### 一、事件类型 13 类：新增 `messages.replace`（`708036b`）

- `EVENT_TYPES` 12 → 13；语义：`data.messages` 是**新基线**，按 seq 顺序把当前派生窗口
  **整体替换**（后续 `message.append` 接在它后面）；append-only，**不删历史行**。
- `reason` 只收 `compact` / `resume` / `rewrite`（缺省或非法一律 `rewrite`）——reason 是有限集合，
  保证审计/排障时机器可读；生产侧目前只有压缩路径显式传 `compact`，`/clear`、WebUI `onCompact`
  与其它整份重写走默认 `rewrite`（`resume` 已支持，留给后续调用点）。
- `replayToMessages()` 把 `messages.replace` 与既有 `compact` 当**同义**的「替换基线」处理，按 seq
  顺序生效；未知 type 仍按旧策略跳过并计入 `skipped`——**旧读者遇到新类型只当它不存在**，
  旧日志（没有该类型）在新版本照常可读，两个方向都不破坏兼容。

### 二、`rewriteSession` 双写与容错（`708036b`）

- 顺序固定：**先原子写会话文件，写盘成功之后**才追加 `messages.replace`；会话写失败则**一个事件
  都不写**（避免「事件侧车已前进、消息文件没动」的分叉）。
- 事件侧车不存在时先补一条 `session.start`（与 `appendMessages` 同口径），再写 replace。
- 事件写失败（含 EACCES / EISDIR 注入）**只 warn**，不抛、不回滚——旁路完整性不能反过来决定
  会话是否成功；`eventLog=false` / `MINGDAO_EVENT_LOG=0` 时整条路径直接跳过。
- 压缩调用点（`cli.js` ×2、`repl.js` ×4、`tasks/worker.js` ×1）显式传 `'compact'`。

### 三、修「单条事件 > 64KB 写后校验误判失败」（`708036b`）

- `appendEvent()` 写后校验原先只看尾部 64KB（`TAIL_BYTES`）的最后一行；整份 `messages.replace`
  很容易超过 64KB，尾窗会把最后一行截断 → `JSON.parse` 失败 → 误判为「写失败」。
- 现在仅在**尾窗没覆盖整个文件**（`size > TAIL_BYTES`）且首次校验失败时，回退整文件重验最后一行；
  小事件路径不变，大事件代价与事件大小同阶。

### 四、双读对拍工具 `scripts/event-parity.mjs`（`708036b`）

- 对同一会话比较「消息数组（旧真源）」与「事件重放（候选真源）」：按 role / content /
  tool_calls（按 id 排序）/ tool_call_id 逐条比较，不看 `_` 开头的运行时注记。
- 三分类：`pass`（等价）/ `fail`（不一致且日志里**有** `messages.replace`）/ `incomplete`
  （不一致且整条日志**没有** `messages.replace`——日志写于本版之前，历史不可回溯，不计失败）；
  无事件侧车为 `skip`。退出码 `0` = 无 fail，`1` = 有 fail，`2` = 用法/环境错误。
- 支持 `--home` / `--limit` / `--verbose`；本机真实会话实测：**pass 1 / incomplete 3 / fail 0**（exit 0）。

### 五、测试、CI 与文档

- 新套件 `test/event-completeness.js` **17 项**（类型清单、双写内容/顺序、三种 reason、混合序列
  ⋅压缩/resume/空会话/tool_calls、append↔replace 顺序、`eventLog=false`、EACCES 注入、200KB
  大消息不截断、旧日志兼容、未知 type、写盘失败零事件、重放纯函数）。
- 新变异 `batch85-completeness` **9 条**：总数 785 → **794**（73 批）。
- `test/run-all.mjs` → **43 套**；CI 新增独立步骤 `event-completeness`（Linux/Windows，macOS 跳过）。
- `docs/ROADMAP-v0.7.md` 把 B2 拆成 **B2-a / B2-b**，并写入硬门槛：
  **B2-b 开始前，真实会话 `event-parity` 的 fail 必须为 0**（incomplete 不算失败）。
- `docs/ARCHITECTURE.md` / `docs/CONFIG.md` 同步 13 类事件、双写顺序、容错与回滚语义。

## v0.6.41（2026-11-08）— §1.1 切片 B1：SSE 帧号 / 事件游标 / 跳号整窗重取（+ 开发效率工具）

> **传输层补两套编号**：SSE 每一帧新增 `streamSeq`（**每个 task** 从 1 起）并同时写标准
> `id: <n>` 行，既有的 `seq`（工具卡片配对号）**一个字节都没动**；会话事件日志另有一套
> `eventSeq`（**每个会话**跨轮单调），由 `GET /api/events?file=&after=` 与
> `/api/session.lastEventSeq` 暴露。**两套编号绝不互相推导。**
> **用户可见**：SSE 断流/丢帧时界面会**自动整窗重新同步**（不再静默错位），重取失败有明确提示；
> 其余无可见变化。**开发效率**：`npm run preflight`（0.03 秒结构预检）、
> `npm run mutate:changed`（只跑受影响批次）、`npm run mutate:shard`（4 片并行，全量 25 分钟 → 7 分钟级）。
> 完整说明见 `RELEASE-NOTES-0.6.41.md`。

### 一、服务端：SSE 帧号 + 事件游标（`25b28cc`）

- `createSseWriter(res, taskId)`：每帧 `streamSeq` 从 1 起单调 +1、同时写 `id: <streamSeq>` 行；
  计数器是**每个 task 一个闭包**（并发任务各自从 1 起，不互相占号）；心跳 `progress` 同走该函数。
- 帧上既有 `seq` **保持原语义**（`toolStart` ↔ `tool` 的工具卡片配对号，e2e 有断言），
  新字段叫 `streamSeq`，不覆盖、不复用。
- `session-events.js` 新增 `readAfter(eventFile, afterSeq)`（只返回 `seq > after`，`lastSeq` 取整条日志
  最大值；事件文件不存在按 `{ok:true,events:[],lastSeq:0}`）与 `continuityOf(seqs)`（从 1 起逐条 +1，
  报 `gaps:[{after,before}]`）。
- `GET /api/events?file=&after=`：`after` 缺省 0；非数字/负数 **400**；`file` 只接受 basename
  （含 `/` `\` 或 `.`/`..` → **400**，防目录穿越）；会话不存在 **404**；旧会话无事件文件 **200 空窗口**；
  返回体带 `seqKind:'event'`，机器可读地声明这是事件日志编号。
- `GET /api/session` **只增** `lastEventSeq`（事件日志最大 seq；无日志为 0），既有字段不变。

### 二、前端：跳号 → 整窗重取（`1a1b4aa`）

- `seqContinuity`：首帧必须 1；`last+1` accept；重复/乱序 ignore；跳号 `resync` + `gap`；
  无 `streamSeq`（旧服务端）ignore 且**业务照常分派**。
- `resyncPlan`：**只有 `snapshot` / `none` 两态**——有会话文件走 `loadSession` 整窗重取；
  没有会话（新会话尚未落盘）只提示、不重建空窗口。事件→UI 投影属 B2，B1 **不做** `events` 重放。
- `seqBanner`：成功重取后插「已跳过 N 条事件，正在重新同步…」；重取失败插可见
  「⚠ 事件流中断且重取失败，请刷新页面」，并把游标推进到触发帧以便后续帧继续渲染；
  连续两次补不回来即停手，不每帧打网络。
- `loadSession` 改为**先取快照、成功后再清窗**：重取失败时当前窗口原样保留。
- `test/viewmodel.js` +51 条，`test/seq-gap.js` **44 项**。

### 三、开发效率工具（`4d04457`）

- `npm run preflight`（**0.03 秒**）：批次必须有 `M.report()` + `process.exit(…)`、必须真的有
  `M.mutate({...})`、`src/**` 不得残留变异标记、总数必须与 README 一致；`test/preflight.js` **6 项**
  专门验证"坏批次真的会被抓到"。
- `npm run mutate:changed`：只跑"锚点落在本次改动文件上"的批次；改到 `test/**` 自动退回全量。
- `npm run mutate:shard`：4 片 LPT 分桶并行，每片独立 `git worktree`（HEAD）+ 独立锁目录 + 独立
  `TMPDIR`；**全量 72 批 / 785 条**由约 25 分钟压到 **7 分钟级**（本版实测见发布说明）。

### 四、文档与接线（`200f8d5` / `bae88a7` / `f6c6c18`）

- `docs/ROADMAP-v0.7.md`：§1.1 拆成 A / B1 / B2，并写明 `streamSeq`（每 task）与 `eventSeq`
  （每会话）两套编号域；`test/seq-gap.js`、`test/event-cursor.js` 进入 `run-all`（**42 套**）与 CI
  独立步骤（连同 `test/preflight.js` 共 **3 个新步骤**）。
- `docs/ARCHITECTURE.md` 同步双游标；`docs/RELEASE-CHECKLIST.md` 增加"发版后推一份到深圳镜像本地目录"。
- `test/event-cursor.js` **18 项**、`test/seq-gap.js` **44 项**、`batch83` **9 条**、`batch84` **8 条**；
  变异总数 768 → **785**。

### 五、未做 / 已知边界

- **B2 未做**：UI/账本从事件派生、`session-format-*` 迁移用例仍留 v0.7.0。
- `Last-Event-ID` **只写 `id:` 行**，未实现按它补尾页（断线重连仍靠快照重取）。
- `.sig` 站点发布（阶段二）未开，`/updates/latest.yml.sig` 保持 **404**；Windows Authenticode 未接入。
- 0.6.40 登记的"跨进程同时自愈同一会话"仍未处理（只追加 + `synthetic` 标记，不影响正确性）。

## v0.6.40（2026-11-07）— 插话（steer）+ 悬空事件闭合

> **两条交互车道**：生成中按 `Enter` 仍是排队（0.6.39 既有行为不变，本轮结束后发）；
> 按 **`Cmd/Ctrl+Enter` = 插话**，在下一次 step 边界把内容作为新的 user 消息注入**当前轮**，
> 当前任务不会因此结束；若模型本要收尾，刚插话则继续下一步。输入框上方用**橙色 ⚡ `#steerStrip`**
> 与**蓝色 `#queueStrip`** 区分两条车道。上限 8 条 / 单条 200KB（UTF-8 字节）。
> **事件侧车自愈**：崩溃/强杀后无配对的 `approval.asked` / `tool.start` / `turn.start` 在会话加载时
> **合成闭合事件**（`synthetic:true` + `reason`），只追加不改历史、幂等、损坏日志零写。
> 完整说明见 `RELEASE-NOTES-0.6.40.md`。

### 一、插话（steer）闭环（`95be24b`）

- 生成中 `Cmd/Ctrl+Enter` → `POST /api/steer`，插入**当前轮**；`Enter` 仍为排队到下一轮。
- 服务端按 task 维护缓冲，agent 在**每个 step 边界全量取走**（`src/agent.js:1086`），
  并在"模型没有工具调用、本要收尾"处再 drain 一次——有插话就 `continue`（`:2112-2113`），本轮不结束。
- SSE 两种事件：入队即推 `{type:'steer',queued:true}`；真正注入时推 `{type:'steer',injected:true}`。
  前端只用 `injected` 在对话流留痕「↳ 已插入本轮」，避免同一句显示两次。
- `/api/steer` 状态码：**200** 入队 / **400** 空文本 / **404** 任务不存在或已结束 /
  **413** 单条超 200KB / **429** 满 8 条。
- 失败回落：网络错误或 404/413/429 时自动转为**排队**并提示，输入不丢；本轮结束时尚未注入的插话也转回排队。
- UI：橙色 ⚡ `#steerStrip`（点文本回填编辑、✕ 撤销）与蓝色 `#queueStrip` 区分；
  默认隐藏，未插话时界面与 0.6.39 一致。
- `test/steering.js` **18 项**（纯函数 / agent 桩 / 真实 HTTP+SSE），`batch81` **10 条**变异。

### 二、悬空事件闭合（`c00b796`）

- 新增 `findDangling` / `synthClosers` / `repairEventLog`（`src/session-events.js`）与
  `repairSessionEvents`（`src/session.js`）：会话首次加载时补齐崩溃/强杀留下的
  `approval.asked`、`tool.start`、`turn.start` 的闭合事件。
- 闭合顺序：`approval.decided(aborted)` → `tool.end(ok:false, error:进程中断，工具结果未知)` →
  `turn.end(aborted)`；每条带 `data.synthetic=true` 与 `data.reason`，与真实结束可区分。
- **只追加**、不改写/删除既有行；合成事件由 `appendEvent` 在锁内分配连续 `seq`；重复读取**幂等**
  （第二次 `repaired:0`、文件字节不变）。
- **损坏日志零写**：`readEvents` 有 `skipped > 0` 时直接 `ok:false`，一个字节都不写。
- `cfg.eventLog === false` 时完全跳过；同一会话在本进程内只修补一次。
- `test/session-repair.js` **15 项**，`batch82` **8 条**变异。

### 三、接线与门禁（`b76fe33` / `c651e9d`）

- `steering`、`session-repair` 进入 `test/run-all.mjs`（**39 套**）与 CI 两个独立步骤。
- 变异总数 750 → **768**（`batch79` 补 `report/exit`，被结构预检拦下后修正）。
- 发布门禁：typecheck 0 / strict 0 / smoke 156 组 / run-all 39/39 / 变异 70 批 768 条 0 逃逸 /
  coverage / doc-lint / diagnose 全绿。

### 四、未做 / 已知边界

- 插话**只在 step 边界生效**，不会打断正在进行的模型调用（不做"中途取消当前请求"）。
- **`.sig` 站点发布（阶段二）仍未开**：`/updates/*.sig` 保持 404。
- **Windows Authenticode** 未接入（与更新来源签名是两件事）。
- 已知边界：**跨进程同时修复同一会话**可能各写一份 closers（只追加、不影响正确性，留 0.6.41）。

## v0.6.39（2026-11-06）— 输入队列 + CI 直推产物 + 更新签名阶段一

> **桌面端体验**：生成中继续输入不再被"仍在执行"吞掉——按 Enter 入队（输入框上方 chips：
> 序号 / 截断文本 / ✕；点文本回填编辑），本轮结束后**自动依次发送**；**用户中止时队列保留、
> 不自动发**（中止=停下）。上限 20 条，队列只在内存（刷新即丢）。纯逻辑在 `viewmodel.js`，
> `test/viewmodel.js` 110 → **134 条**，新增 `batch78` **8 条**变异。
> **CI 两处新能力（本版首次真实生效）**：publish 用新 secret `DEPLOY_SSH_KEY` 把安装包
> scp 直推源站 `downloads/`（`continue-on-error: true`，收割仍是兜底）；`UPDATE_SIGNING_KEY`
> 存在时签安装包与 `latest*.yml`，`.sig` **只上传 GitHub Release**——站点 `/updates/`
> **绝不放** `.sig`（存量客户端只有旧公钥，放了会让它们永久拒绝更新）。阶段二（复制到
> `/updates/`）等 0.6.36+ 密钥环覆盖绝大多数活跃用户后再做。
> `scripts/ui-shot.mjs` 新增 `--eval`；新增 `docs/REVIEW-v0.7-vs-DSH-Octop.md` 复盘。
> 完整说明见 `RELEASE-NOTES-0.6.39.md`。

### 一、输入队列（`a2886bd` / `d1768dd`）

- 生成中按 Enter **入队**，不再只弹"上一个任务仍在执行"；本轮结束（完成/出错）后自动依次发出下一条。
- chips 显示 `序号. 截断文本 ✕`：点文本把该条**放回输入框编辑**（同时移出队列，避免发两次），点 ✕ 删除。
- 上限 **20** 条，空文本拒绝；满员给出可读提示。点「■ 停止」中止时**不排空**，队列保留待用户处置。
- 队列是"这一刻的输入意图"，只在内存，页面刷新即丢（不是持久任务）。
- 纯逻辑 `enqueueMessage/dequeueMessage/shouldDrainQueue/queueView/queueLabel` 放 `viewmodel.js`；
  `test/viewmodel.js` 110 → 134 条，`batch78` 8 条变异。

### 二、CI 直推产物（`.github/workflows/desktop.yml`）

- publish 新增一步：用 `DEPLOY_SSH_KEY`（配套 `DEPLOY_HOST/DEPLOY_USER/DEPLOY_DIR`）把安装包与
  `.blockmap` scp 到源站 `$DEPLOY_DIR/downloads/`；`continue-on-error: true`——失败不判红，
  官网收割（`HARVEST_PROXY` + 续传）仍是兜底。
- 只推安装包与 blockmap；`latest*.yml` 不直推（双架构合并版由服务器侧 `gen-update-feeds.sh` 生成）。
- 发布前修正：`download-artifact` 把文件放在 `artifacts/<name>/` 子目录，首版的 `artifacts/*.exe`
  一个都匹配不到且被 `|| true` 吞掉——改为 `find` 收集并打印 `DIRECT_PUSH_DONE` / 失败告警。

### 三、更新来源签名阶段一

- `UPDATE_SIGNING_KEY` 存在时，对安装包与 `latest*.yml` 做 ed25519 签名，`.sig` **只上传 GitHub Release**。
- **边界（最容易搞错）**：站点 `/updates/` **不放任何 `.sig`**。`decideUpdatePolicy` 对"有签名但验不过"
  是 reject，而存量客户端（≤0.6.35）只有旧公钥——现在放上去会让它们**永久拒绝更新**。
- 阶段二切换条件：0.6.36+（含密钥环）覆盖绝大多数活跃用户后，把 `.sig` 复制到 `/updates/`
  （不改代码）；切换前必须实测 0.6.35/0.6.37/0.6.38 客户端能从新版正常更新，若被拒立即删掉
  `/updates/*.sig`（回滚只需删文件）。
- 发布前修正：原写法 `if: secrets.X != ''` 在 GitHub 的 step 级 `if` 里是**非法上下文**（整份
  workflow 会失效），改为 job 级 env 折算布尔标记；签名脚本改为**默认递归**并保留相对目录
  （不同平台的 `latest.yml` 不再互相覆盖）。

### 四、工具与文档

- `scripts/ui-shot.mjs` 新增 `--eval "<js>"`：首次截图前在页面执行 JS，用于只能由交互产生的界面状态
  （如队列条）；会影响同一次运行的全部截图。
- 新增 `docs/REVIEW-v0.7-vs-DSH-Octop.md`（对照 DSH/Octop 实码的复盘，纠正两处归属并列出 0.6.40 路线）。

### 五、未做

- **插话（steer）** 在 0.6.40：本版只有"排队"一条 lane，不能打断当前步。
- **`.sig` 站点发布**留到阶段二（见上）；本版 `/updates/*.sig` 必须保持 404。
- **Windows Authenticode** 仍未接入（与更新来源签名是两件事）。


## v0.6.38（2026-11-06）— 修 macOS CI 两条确定性测试缺陷（无产品行为变化）

> **纯测试改动（仅 `test/`）。** 0.6.37 的 macOS CI 红在变异自审（step 44），两次同点：不是"慢 runner 的
> 运气"，而是**测试期望缺口**。本版把两条判据改成确定性：`batch47 ④` 预算 50ms → **300ms**（跨过
> 5+10+20=35ms 退避窗口，仍远小于 2000ms，缺陷语义不变）并把两条可能的失败文案都列入 `expect`；
> `batch60 ⑩` 新增**外部持锁时必须等待**的确定性判据（子进程先持锁再报 READY），
> `state-integrity` **10 → 11 项**。界面/API/行为零变化，5 张截图 sha256 与 0.6.37 全同。
> 完整说明见 `RELEASE-NOTES-0.6.38.md`。

### 一、`batch47 ④`：预算 50ms → 300ms（`b670aef`）

- 原变异把瞬时重试预算改成 50ms，而注入的 EACCES 退避是 5+10+20=**35ms**；慢 runner 上
  "35ms + 开销"超过 50ms，套件在**更早**一条断言（"遇 EACCES 不得直接失败"）先红，文案不含本条的
  `expect` → 判为逃逸（0.6.37 的 macOS 腿连续 3 次复现）。
- 改为 300ms 后，本意那条断言（预算≈2s）来红；同时 `expect` 兼容两条失败文案（任一命中即算抓到）。
  复跑 **9/9**。

### 二、`batch60 ⑩`：新增确定性锁等待判据（`b670aef`）

- 原判据靠"同一刻放行"的并发交错，快机器上**可能不复现**（0.6.37 macOS 首跑 `exit=0`）。
- 新增：子进程**先持锁再报 READY**，父进程再调 `dedupeMemory()`，断言它必须等待（实测 **625ms**）；
  无锁变异会立刻返回 → 当场红，与机器快慢无关。`state-integrity` 10 → 11 项，`batch60` 复跑 **11/11**。

### 三、门禁（`b670aef`）

- typecheck **0** / typecheck:strict **0**（基线 0）；smoke **156 组**通过；run-all **35/35**；doc-lint 全绿；
  全量变异 **66/66 批、735 条全中（有效判定，0 逃逸）**；`diagnose` exit 0（已脱敏）。
- 发布树 5 张截图 sha256 与 v0.6.37 逐字节一致（本版纯测试改动）。

### 四、未做

- **本版仍不发布 `.sig`**（测试修复版）：密钥环与签名脚本沿用 0.6.37；签发顺延到下一版。
- **Windows 代码签名仍未接入**（Authenticode），与更新来源签名是两件事。


## v0.6.37（2026-11-06）— v0.6.36 内容首发；修复 macOS runner 退役、Windows CLI 守卫与事件锁 EPERM

> **v0.6.36 未发布。** tag `v0.6.36`（提交 `9afae53`）已推三平台，但 GitHub 于 **2026-11-02 退役 macOS 14
> runner 镜像**，两个 mac 构建 job 在 1 秒内 cancelled（`The configuration 'macos-14-arm64-us-default'
> is not supported`），`publish` 因此 skipped——**没有 GitHub Release、没有 npm 包、官网未改、无任何下载**。
> 按「tag 打过不再移动」的纪律，本版从 `929409b` 以 **0.6.37** 发布，内容 = v0.6.36 全部 + 三处修复 + 国内镜像。
> 完整说明见 `RELEASE-NOTES-0.6.37.md`。

### 一、v0.6.36 内容（本版首次实际发布）

- **更新来源签名密钥环**（`70613cd`）：`UPDATE_PUBLIC_KEYS` 内置旧钥 `legacy-2025` + 新钥 `2026-11`，
  `verifyArtifactSignatureWithKeyring()` 任一验过即通过并返回 `keyId`；本版仍**不发布** `.sig`（下一版签发）。
- **签名脚本**（`70613cd`）：`scripts/sign-release-assets.mjs` 只签安装包与 `latest*.yml`，产物
  `ed25519:<base64>`，缺私钥 CLI 非零退出；规程见 `docs/CODE-SIGNING.md §六`。
- **弹窗文案分层**（`70613cd`、`3406ae6`）：两行内写明「Apple 公证不受影响；未接入的是更新来源签名」，
  防再被读成「没签名/没公证」。
- **测试基础设施修复**（`c9b86d8`）：补齐 `batch47/54/67/77` 缺失的 `M.report()` 收尾（此前这 4 批
  「永远不会红」）+ `batch77 ⑧` 锚点跟随 + `run.mjs` 开跑前结构预检；全量变异 **66/66 批、735 条**为有效判定。
- **官网 404 与收割**（站点仓 `7ad37a9`、`b704ed6`）：`/downloads/` 与 `/updates/` 缺失文件由
  「200 + HTML」改为**真 404**；harvest 新增 `HARVEST_PROXY` 与断点续传，633MB 由 1.5–6 小时降到 **<3 分钟**。
- **深圳拨测 / 备份节点**（`6891756`）：`deploy/nodes/mdh-probe.py` 大陆视角拨测 + `mdh-backup.sh`
  异地备份，说明见 `docs/DEPLOY-NODES.md`。

### 二、v0.6.37 修复（v0.6.36 卡住的根因）

1. **macOS runner 退役（外部）**：`desktop.yml` 两个 mac job `macos-14` → **`macos-15`**（同为 arm64 公共池，
   Intel 仍 Rosetta 交叉构建 x64）。见 GitHub Actions macOS 14 runner image retirement（2026-10-01 公告，
   2026-11-02 退役）。
2. **Windows CLI 守卫 bug**：`scripts/sign-release-assets.mjs` 用 `file://${process.argv[1]}` 判断
   「是否被当脚本执行」，Windows 上 `D:\…` 拼出的 URL 与 `file:///D:/…` **永不相等** → CLI 整段不执行、
   静默 exit 0。改用 `pathToFileURL(process.argv[1]).href`；这正是 Windows 腿 `update-signing ⑦b` 红、
   `batch77 ⑦` 逃逸的根因。
3. **事件日志锁的 Windows 语义**：`openSync(lock,'wx')` 在「锁已被别人创建」时 Windows 可能报 **EPERM**
   而非 EEXIST；`src/session-events.js` 现把 EEXIST/EPERM/EACCES/EBUSY 统一按竞争处理（仍有超时兜底），
   修掉 Windows 腿 `batch76` 的 5 条逃逸。
4. **CI 覆盖**：`update-signing` 步骤从「只 Linux」改为 **Linux + Windows**——它正是靠 Windows 路径才抓出
   上述 CLI bug，只在 Linux 跑等于永不发现。

### 三、国内镜像上线（`929409b`）

- **`https://harness.southdns.com`**（深圳节点 + 已备案域名）：`/downloads/` 反代香港源站 +
  **nginx 本地缓存**（8G / 30 天淘汰，`proxy_force_ranges on` 支持续传）；`/updates/` 直通、`no-store`；
  缺文件 **404 透传**；Let's Encrypt 证书 + `certbot.timer` 自动续期（`renew --dry-run` 已过）。
- 实测：首页 151ms、feed 324ms、首次拉 97.5MB **6.9 秒**（~14MB/s）、二次 `X-MDH-Cache: HIT`、
  `/downloads/nope.dmg` → **404**；拨测新增 `mirror_home` / `mirror_feed` / `mirror_range`。

### 四、门禁（`929409b`）

- typecheck **0** / typecheck:strict **0**（基线 0）；smoke **156 组**通过；run-all **35/35**；doc-lint 全绿；
  全量变异 **66/66 批、735 条全中（有效判定，0 逃逸）**；`npm run coverage` exit 0（只报告，code-lines 69.4%）；
  `diagnose` exit 0（已脱敏）。发布树 5 张截图 sha256 与 v0.6.35 逐字节一致（前端零改动）。

### 五、未做

- **本版不发布 `.sig`**：`UPDATE_SIGNING_ENABLED` 保持关闭，`/updates/*.sig` 不应存在（下一版才签发）。
- **Windows 代码签名仍未接入**（Authenticode），与更新来源签名是两件事。
- v0.6.36 的 tag 保留（公开事实），但**无 Release / 无 npm / 无下载**；其内容随本版首发。


## v0.6.36（2026-11-06）— 更新来源签名密钥环与文案分层（仍不发布 `.sig`）；官网 404 修复

> **⚠ 未发布（2026-11-06）。** tag `v0.6.36`（`9afae53`）已推三平台，但 GitHub 退役 macOS 14 runner，
> mac 构建 job 全部 cancelled、Release 未创建；npm/官网/镜像均未发布。内容随 **v0.6.37** 首发。

> **无产品行为变化。** 核心是给下一版签发更新来源签名铺路：本版先让客户端内置**新旧两把公钥**
> （密钥环），仍**不发布**任何 `.sig`；弹窗只改文案，把「Apple 公证」与「更新来源签名」分开。
> 另含站点仓的 nginx 404 修复与收割脚本代理/续传、深圳拨测/备份节点文档，以及一处**测试基础设施修复**
> （4 个"永远不会红"的变异批次 + 结构性预检）。除测试外均不改产品代码。
> 完整说明见 `RELEASE-NOTES-0.6.37.md`（v0.6.36 说明已并入本版）。

### 一、更新来源签名密钥环（`70613cd`）

- `desktop/update-verify.js` 新增 `UPDATE_PUBLIC_KEYS`（旧钥 `legacy-2025` + 新钥 `2026-11`）与
  `verifyArtifactSignatureWithKeyring()`：任一内置公钥验过即通过，并返回命中的 `keyId`。
- **为什么分两版**：`decideUpdatePolicy` 对「有签名但验不过」是 **reject**。若本版直接用新钥签发，
  存量客户端（只内置旧公钥）会**永久拒绝更新**。所以本版只扩密钥环、不签发；
  下一版 0.6.37 再签发 `.sig`，届时旧客户端已通过本版认识新钥。
- `test/update-signing.js` 明确断言「内置密钥环 ≥2 把且都是 ed25519」「旧钥签名仍可验」。

### 二、签名脚本（`70613cd`）

- `scripts/sign-release-assets.mjs`：只签安装包（`.exe/.dmg/.zip/.AppImage/.deb`）与
  `latest(-linux|-mac)?.yml`；产物 `<文件名>.sig`，内容 `ed25519:<base64>`。
- 缺私钥时 **CLI 非零退出**（`UPDATE_SIGNING_KEY` 或 `UPDATE_SIGNING_KEY_FILE`），
  不允许静默发出「无签名」的发布产物。
- 私钥不入库：`~/.mingdao/update-signing-key.pem`（0600）；上线规程见 `docs/CODE-SIGNING.md §六`。

### 三、更新弹窗文案分层（`70613cd`、`3406ae6`）

- 弹窗仍保持**两行**：第一行说明「未验证更新来源签名」，并明确
  **「macOS 的 Apple 公证不受影响」**（非 darwin 平台为「系统级代码签名不受影响」）；
  第二行说明它防的是「更新源被投毒」，给出 `MINGDAO_REQUIRE_UPDATE_SIGNATURE=1` 收紧开关与详情入口。
- 目的：用户此前把「未验证来源签名」读成「没签名 / 没公证」。这是两层信任：
  Apple 公证管 `.app` 能不能运行；更新来源签名管更新包是否由发布私钥签发。

### 四、测试与 CI（`70613cd`、`c9b86d8`）

- 新增 `test/update-signing.js` **10 项**（密钥环多钥/篡改必拒/签名脚本产物可验/缺钥 CLI 非零/
  文案分层）；`test/mutate/batch77-update-signing.mjs` **8 条**。
- 已接入 `test/run-all.mjs`（35 套）与 CI（Linux 腿的 `update-signing` 步骤）；变异总数 727 → **735**。
- **测试基础设施修复（发布前门禁复跑时抓到）**：`batch47/54/67/77` 四个批次文件末尾漏了
  `const ok = M.report(); process.exit(ok ? 0 : 1);`——无论多少条逃逸或锚点失配都 exit 0，
  门禁"66/66 全中"对这些批次**永远成立**；`batch77 ⑧` 的 `from` 还停在旧文案（`3406ae6` 改文案后从未真正变异）。
  现已补齐四处收尾、锚点跟随，并在 `test/mutate/run.mjs` 加**开跑前结构预检**：任何 `batch*.mjs`
  缺 `M.report()` 或 `process.exit(` 直接拒绝开跑并点名。反验证两条：删 report → 拒绝开跑；
  `batch67 ①` 锚点改不存在 → 该批 **exit=1、5/6 + 变异点未找到**（修复前 exit 0）。
  4 批复跑 9/9、10/10、6/6、8/8，**没有**暴露新的真逃逸；全量 **66/66 批、735 条全中（有效判定）**。

### 五、官网下载/更新 404 修复与收割提速（站点仓 `7ad37a9`、`b704ed6`）

- nginx 的 `location /` SPA 回退把**任何未知路径**都回成 200 + HTML：
  `/downloads/nope.dmg` 与 `/updates/latest.yml.sig` 因此「看起来存在」，缺文件被伪装成下载成功。
  现为 `/downloads/` 与 `/updates/` 加 `try_files $uri =404`，**真 404**；其余人类路由仍走 SPA 回退。
- `scripts/harvest-release.mjs` 新增 `HARVEST_PROXY`（镜像代理）与**断点续传**（Range 从已有长度续传、
  大小不一致自动重下）；实测 633MB 收割从 1.5–6 小时降到 **<3 分钟**。

### 六、深圳拨测 / 备份节点（`6891756`）

- 新增 `deploy/nodes/mdh-probe.py`（大陆视角 cron 拨测：首页 / feed / 当前版 Range / 缺文件 404，
  安装包名从 feed 动态取）与 `deploy/nodes/mdh-backup.sh`（香港 → 深圳异地备份 nginx 配置、
  站点静态与安装包 sha256 清单，保留 14 份），说明见 `docs/DEPLOY-NODES.md`。
- 深圳节点**不**做公网下载站（大陆服务器绑域名需 ICP 备案），有备案后可升级为国内镜像；
  实测香港直连 GitHub 1.6MB/s、代理 2.07MB/s，故采集走 `HARVEST_PROXY` + 续传即可。

### 七、未做

- **本版不发布 `.sig`**：CI 开关 `UPDATE_SIGNING_ENABLED` 保持关闭，站点 `/updates/*.sig` 不应存在
  （下一版 0.6.37 才签发）。
- **Windows 代码签名仍未接入**（Authenticode），与更新来源签名是两件事。


## v0.6.35（2026-11-05）— v0.7.0 §1.1 切片 A：会话事件日志与确定性重放（双写，未改读取路径）

> **无行为变化、无界面变化。** 本版为 v0.7.0 §1.1 事件溯源打地基：会话消息仍是唯一事实源，
> 事件日志只是**旁路侧车**（`<会话>.events.ndjson`）；`loadSession` / `rewriteSession` / SSE / UI /
> 账本 / 同步**一行未改**，旧会话没有事件文件照样可读。5 张真实界面截图 sha256 与 v0.6.34
> **逐字节一致**。完整说明见 `RELEASE-NOTES-0.6.35.md`。

### 一、append-only 事件日志（`7cd5c30`）

- 新增 `src/session-events.js`（533 行）：12 类事件 `{seq,time,type,data}` 追加到
  `<session>.events.ndjson`（0600）。`seq` 单调、是事件之间唯一关联键。
- `appendEvent`：跨进程短临界区锁（`O_EXCL`，毫秒级）内「读尾行 → last+1 → 单次 append →
  回读校验」，同进程再以 Map 缓存上一条，避免 8 子进程并发重号；所有失败折成 `{ok:false}`，
  绝不抛给调用方。
- `readEvents`：跳过 torn 行与未知 type，并返回 `skipped` 计数（可见，不静默丢）；
  `replayToMessages` 是**纯函数**（`message.append` 提供消息本体、`compact` 重置基线、
  `interrupt` 延迟补 tool 占位）；另有 `deriveTurnSummaries` / `missingToolCallIds` /
  `warnEventFailure`（按文件去重）。
- 新增 `test/session-events.js` **34 项**（seq 无洞、8 子进程并发、torn/未知 type、
  4 个重放场景与消息数组 deepEqual、旧会话兼容等）；`batch76` **12 条**变异。

### 二、双写（`3582bc6`）

- `session.appendMessages` 在消息落盘**之后**追加 `message.append`（首写补 `session.start`）；
  `agent.js` 在 turn / step / tool / usage / compact / interrupt 边界追加结构事件。
- 开关：`config.eventLog=false` 或环境变量 `MINGDAO_EVENT_LOG=0`；关闭后**完全**停止事件写入
  （含 `message.append`），会话文件照常写入。事件写失败只 warn，**不影响会话写入与回合结果**。
- **既有读取路径完全未改**：`loadSession` / `rewriteSession` 返回形状不变，旧会话无事件文件可读；
  会话列表显式排除侧车，避免「幽灵会话」抢占最近会话。

### 三、侧车扩展名 `.events.ndjson`（`c441c35`）

- 初版叫 `.events.jsonl` 时，全仓/测试里 `readdirSync(sessions).filter(f => f.endsWith('.jsonl'))`
  会把它当会话 → `e2e-local` / `e2e-web` 双红（"分享失败：你还没有这个会话"）。
- 改扩展名让这类命名碰撞在源头消失（同格式、不同扩展名）；`isEventLogName()` 与
  `listSessions` 的显式排除保留为双保险。

### 四、覆盖率改为只报告（`02ec7b3`）

- 同树三次测量 code-lines **73.7% / 72.5% / 69.7%**（覆盖行数差 760 行），根因是套件 spawn
  大量子进程时 V8 覆盖数据聚合不稳定。
- `npm run coverage` 现在只输出趋势与回落提示、**不返回非零**；`COVERAGE_GATE=1` 可恢复闸门。
  恢复前提（收集确定化 + 连续 3 次同树差 ≤0.2pp）写进 `docs/DEVELOPER.md §7.4`。

### 五、结构守卫基线（`8a35410`）与变异逃逸修复（`1139f9c`）

- `test/structure-limits.js` 记录一次基线抬高：`createAgent 2177 → 2265`、
  `runTurnInner 1718 → 1743`（事件边界双写所致），**并写明回收期限**：
  切片 B 把事件写入搬出后必须回到 ≤2177 / ≤1718。
- 修 4 处变异逃逸：覆盖率文案、棘轮锚点、侧车判定（并补「正常会话必须仍在列表」断言）。

### 六、未做

- SSE 帧**无 seq / Last-Event-ID**，断线重连不按事件续传；UI 与账本仍只读消息数组；
  事件不参与云同步。
- 手动 `/compact` 走 `rewriteSession` 时不搬侧车、不写 `compact` 事件；自动标题改名不搬迁侧车；
  `checkpoint` 类型已定义但**无写入点**。
- `runTurnInner` 仍约 **1743 行**未降（切片 B 的目标）；事件写入尚未搬出 agent 主循环。

## v0.6.34（2026-11-05）— v0.7.0 地基第三批：内核切分（文案层/server 切块）+ 死代码清理

> **无新功能、无界面变化。** 本版只做 v0.7.0 §1.5「内核切分」与顺手治理：
> 把 `agent.js` 的文案/预测层、`server.js` 的鉴权与 provider 缓存切出去，删掉零引用的 `i18n.js`，
> 并把「单函数 ≤500 行」变成 CI 守卫。5 张真实界面截图 sha256 与 v0.6.33 **逐字节一致**。
> 完整说明见 `RELEASE-NOTES-0.6.34.md`；路线图见 `docs/ROADMAP-v0.7.md`。

### 一、§1.5 文案/预测层切出（`0be8fa8`）

- 新增 `src/messages.js`（534 行，**零 I/O、无状态**）：把 `agent.js` 的 **21 个零依赖导出**
  逐字搬出（TTFT 提示判定与进程级节流、无进展看门狗阈值与中止文案、内存降级两级压缩、
  端点学习值预告、prefill 外推与发送前规模预告、上游错误解读、回合进度行、只读档判定）。
  `agent.js` **2762 → 2303 行**，只保留循环与编排。
- 导出面用**显式列名** `export { … } from './messages.js'`（不用 `export *`，便于 grep）；
  既有 `import { X } from './agent.js'` 的测试与 `src/web/server.js` **一行未改**。
- 依赖单向 `agent.js → messages.js`（无环）；**29 条变异锚点**跟随到 `messages.js`，一条未删。
- 新增 `test/messages.js` **66 项**（21 个导出逐个 ≥3 组断言，含边界）。

### 二、§1.5 server.js 切块（`277ff83` / `4900a7e`）

- 新增 `src/web/auth.js`（199 行）：`resolveWebToken` / `extractRequestToken` / `resolveAuthDecision` /
  `tokenEquals` / `isTrustedHost` / `authStartupNotice` 六个**纯函数**（不读全局、不写 `res`），
  401/403 仍由 `routes/api.js` 唯一写入。
- 新增 `src/web/provider-cache.js`（208 行）：`createProviderCache(deps)` 依赖注入工厂，
  缓存键含代际 + baseUrl + apiKey 摘要 + timeout 指纹；`invalidateProviderCache` 实例与探测备忘双清。
- `runWebServer` **1211 → 1007 行**、`server.js` **1509 → 1308 行**；逻辑逐字搬运，行为不变。
- 6 条预检**文本绊线改成跨文件判定**（一条未删）；`batch59` / `batch30` / `batch29` 仅锚点跟随；
  新增 `test/web-auth.js`（20 项）/ `test/provider-cache.js`（19 项）。

### 三、结构守卫（`4900a7e`）

- 新增 `test/structure-limits.js`（4 项）：**单函数 ≤500 行**。超限函数必须进基线名单，
  且基线**只降不升**（新增长函数直接失败）。当前基线：`runWebServer = 1007`。
  `runTurnInner`（约 1725 行）是明确的下一步，不在本版范围内。

### 四、删死代码 + 覆盖率容差分口径（`b16568b`）

- 删除 `src/web/i18n.js`（349 行 / 225 行代码）：全仓**零引用**（无 import、不在静态白名单、无测试），
  但 `ARCHITECTURE.md` 宣称在用（审计 M-4 / L-11）→ 删除并修正文档（`src/` 模块 91 → **93**）。
- `RATCHET_TOLERANCE_PP` 从统一 0.2pp 改为**分口径**：code-lines 0.2 / all-lines 1.0 / functions 2.0。
  实测同树重复跑，functions 可差 2.6pp（子进程覆盖聚合），统一 0.2pp 只会变成噪声。
  `test/coverage-metric.js` 同步改为「各口径超出各自容差必须失败」。
- 重生成基线：**code-lines 73.7% / all-lines 53.2% / functions 79%**。

### 五、接线与测试夹具（`11446fc` / `bf16b72` / `403d056` / `ab33708`）

- 4 个新套件（`messages` / `web-auth` / `provider-cache` / `structure-limits`）进 `run-all`（**34 套**）
  与 CI（**4 个步骤，挂 Linux 腿**）。
- 变异总数 700 → **715**：`batch75`（15 条）随 server 切块新增，`batch68 ④` 锚点自修。
- `test/state-locks.js` 锁等待 3s → 15s（修 macOS CI 假红，**断言未放宽**）。

### 六、未做

- **`runTurnInner` 仍约 1725 行**，未降到 §1.5 验收的 ≤900 行——需先做 §1.1 事件溯源。
- **§1.1 事件溯源未开始**；0.7.1–0.7.3（工具契约 / 人机协作 / 多 agent）未动。
- 4 个新套件只挂 Linux 腿，**未在 Windows 实机点验**。

## v0.6.33（2026-11-05）— v0.7.0 地基第二批：前端可测化（viewmodel）+ 变异补盲

> **无新功能、界面零变化。** 只做一件事：**让测试开始能证明前端行为**。
> 搬家前后的 5 张真实界面截图 **sha256 完全一致**；本版不提功能、只提"以后 UI 改错能被测出来"。
> 完整说明见 `RELEASE-NOTES-0.6.33.md`；路线图见 `docs/ROADMAP-v0.7.md`。

### 一、§1.2 前端可测化（`ce2a2a7`）

- 新增 `src/web/viewmodel.js`（447 行，**纯计算层：不读 DOM / 不读全局**）：
  `sideNavLayout` / `errCardParts` / `runStripView` / `traceRoundView` 及其依赖
  （`fmtRun*` / `toolStepView` / `subagentRowView` 等）；`src/web/app.js` 减去约 254 行，只负责渲染。
- **对拍**：`test/viewmodel.js`（425 行、**110 条断言**）。`REF_*` 是搬家前 `app.js` 的原实现
  （逐字复制），与 `viewmodel.js` 导出用**同一批输入**跑 `deepEqual` 全过；输出字段名逐个钉死
  （`data-k` 六项 → `Object.keys(runStripView)`；`width240` → `sideNavLayout(1440,false).width`；
  `rpModel` → `runPanelView.modelLabel`）。
- **40 条源码正则守卫 → 行为断言**：`test/smoke.js` 里 40 条 `grep 源码` 改成直接调用函数断言输出。
- **UI 零变化**：改动前后 5 张截图 sha256 完全一致（本版最关键的验收）。
- **必要越界**：`src/web/routes/api.js` 的静态白名单加 `viewmodel.js`——否则浏览器 ESM `import`
  无 `?token=` 会 401（实测：设置面板打不开）。
- 覆盖率：`viewmodel` **92.3%**、`src/web/app.js` **0 → 46.9%**、全局 code-lines **68.4 → 73.9%**
  （19869/26873）。functions 从 87.8% 降到 **81.7%** 是**分母变大**（`app.js` 首次进入统计，
  1828 → 2294 条函数），不是退步——基线 note 已写明。

### 二、§1.2 变异补盲（`27fcf51` / `48bc098`）

- 三个**行为套件**：`sync-state`（16）/ `packs-capabilities`（16）/ `workspace-fence`（15）。
- 三批变异：`batch72`（10）/ `batch73`（10）/ `batch74`（11），全中、0 逃逸。
- 新增 `scripts/mutation-coverage.mjs`：列出"代码行 > 150 且 0 条变异"的模块，
  盲区 **15 → 13**，并进 CI 做 ratchet（`--fail-over 13`，不允许新增盲区）。

### 三、接线与文档（`48bc098` / `eab78e8`）

- 4 个新套件进 `run-all`（**30 套**）与 CI（Linux 腿，**4 个步骤**）；盲区 ratchet 同挂 Linux 腿。
- `docs/ARCHITECTURE.md` 补 `web/viewmodel.js`（模块 90 → **91**）；变异总数 669 → **700**。

### 四、发布前 CI 首轮暴露的测试夹具修复

- `sync-state` 的桩服务端沿用默认 5s keep-alive：E8 写 19MB 会话耗时数秒，客户端连接池里的空闲
  socket 正好被服务端按 `keepAliveTimeout` 关闭，下一次 pull 复用它 → `read ECONNRESET`
  （Node 18.20.8 本机必现，ubuntu-18 CI 腿必红）。桩服务端改为 `Connection: close`，
  **16 项断言一条未放宽**（Node 18 与 Node 24 均全过）。
- `workspace-fence` 有两处**只在 POSIX 成立**的夹具假设，Windows 变异腿暴露：
  ① W14/W15 的软链目标写死 `/etc`——Windows 上解析为不存在的 `\etc`，先报「目录不存在」，
  走不到「不在允许范围」；改用真实存在且在允许根之外的 `/var/tmp` / `%SystemRoot%\Temp`。
  ② W3/W8 用 `path.relative(os.tmpdir(), 仓库 cwd)` 造相对路径——Windows 跨盘时返回**绝对路径**，
  「相对路径归一」失去判别力（`batch74 ②④⑦` 因此逃逸）；改在 cwd 下建临时目录。
  **断言一条未放宽**；本机 macOS 与 Windows（探针 PR #18）均 15/15、batch74 11/11。

## v0.6.32（2026-11-04）— v0.7.0 地基第一批：覆盖率口径修正 + 六类状态写入加固 + 请求路径去同步锁

> **无新功能。** 只修两件地基：**门禁不可信**（覆盖率虚高 88.7%、同步锁守卫可被别名绕过）与
> **状态会丢**（六类持久状态无锁/非原子、请求路径同步锁冻结事件循环）。完整说明见
> `RELEASE-NOTES-0.6.32.md`；路线图见 `docs/ROADMAP-v0.7.md`。

### 一、§1.2 覆盖率改按最内层区间判定（`8406f73`）

- 旧实现把文件里**所有 `count>0` 的区间取并集**，而模块外壳区间横跨全文——文件只要被 import 过就
  几乎整份算已覆盖。现改为**最内层（叶子）区间**：行锚点 = 该行首个非空白**代码字符**的偏移，
  父区间不再代表子行覆盖；跨进程同一区间计数取 **max**。
- **旧算法 88.7% 已逐位复现**（同一份数据：all-lines 88.7% / code-lines 86.9%），新算法
  **code-lines 68.3%（18354/26854）、all-lines 49.7%（18354/36918）、functions 87.8%（1605/1828）**。
- 审计报告 63.9 / 70.5 属"行尾锚点 + 注释计覆盖"口径，同数据实测 64.3 / 71.1——**不是数字错，
  是锚点约定不同**（已写进 `AUDIT §6.1` 与 `DEVELOPER §7.1`）。
- 新增 `scripts/coverage-baseline.json`（过渡基线）与 ratchet：任一指标低于基线即 exit 1，
  容差 **-0.2pp**；抬升只能显式 `npm run coverage:baseline`。新增 `npm run coverage`。
- "覆盖率最低的 8 个文件"名单改按 code-lines 升序（旧实现按行数降序取末 8 个 = **最小**的 8 个文件，
  标题从未与内容对应）。

### 二、§1.3 六类持久状态加锁 / 原子化（`0dec8aa`）

- config/credentials：**锁内重读 + 按字段增量合并**（`saveConfig` 签名不变，新增异步版供 WebUI）；
  `setStoredKey` 遇到损坏的凭证库**拒绝写入**（原文件字节不变），不再静默清空其余凭据。
- model-cache：**单一读写入口 + 原子替换**（崩溃不再半截）；endpoint-limits：锁内**按 baseUrl 合并**；
  ledger `append` 持锁；egress 追加与轮转**同一把锁**，禁止无锁整文件重写。
- 六条写失败路径均打 **可见 warn** + 返回 `{ok:false}`。

### 三、§1.4 请求路径同步锁改异步（`7715907` + `6624de8`）

- 18 条文本命中实为 **14 个真实调用点**（另 3 行 import、1 行注释）；schedule / tasks / task-state /
  sync 全部改 `*Async`（Web 路由 await）；第二提交补齐 cachestats（`recordUsage`/`recordAuxUsage`）与
  audit（`writeAudit`），由 `/api/chat` 的 onUsage、回合末补记、titles/memory/routing 直达请求路径。
- **持锁 5s 不再冻结事件循环**：基线 `pauseSchedule` 心跳 **0 次/2334ms**；改后
  `listSchedulesAsync` 等 4548ms 心跳 **44 次**、`pauseScheduleAsync` **24 次**、`listTasksAsync` **22 次**。
- 同步版保留给 CLI / REPL / worker / daemon，并**逐处注释**说明为什么可以同步。

### 四、§109 守卫别名感知（`6b25fe5`，审计 H-05）

- 旧守卫只 grep 字面量，`import { withFileLockSync as X }` 可整份绕过"新增即失败"（实测 **7 文件 18 处**）。
  现解析别名后计数，且清单每条必须写明"为什么它可以同步"（CLI / daemon / 非 web 之一），否则 CI 红。

### 五、门禁接线与逃逸收口（`b9a5b9e` / `8a3e41c` / `292872d`）

- `state-locks`（10 项）、`request-path-locks`（9 项）、`coverage-metric`（8 项）进 run-all（**26 套**）与
  CI（**Linux 腿**）；变异总数 **633 → 669**（batch68/69/70/71 共 36 条）。
- 全量变异 **57/60** 暴露 3 处：**1 真逃逸**（`setStoredKey` 损坏时宽松读，此前无断言）→ 补
  `state-locks ②b`（必须拒写 + 原文件字节不变）；2 锚点漂移（`spawnDaemon` 缩进 6→4、endpoint-limits
  加锁后形态变化）。顺带发现旧锚点 2 空格命中的是**另一处**调用（打错靶），已锚定 6 空格 + 唯一性判据。
- **Windows 腿修复**（首次推送后 CI 暴露）：§109 清单键取自 `path.relative`，Windows 上返回
  `providers\index.js`，与用 `/` 写的清单对不上 → windows 腿 smoke 红（报"新增 2 处同步锁"，
  实际两处早已在清单内）。已把键归一化为 `/`；本地三平台同源、CI windows 腿复核。
  同一次 CI 还暴露第二处：`state-locks` 用子进程**自我 SIGKILL** 模拟"写中崩溃"，而 Windows
  没有 POSIX 信号（TerminateProcess → `code=1 / signal=null`），断言写死 `signal==='SIGKILL'`
  → 套件在 Windows 上先红，`batch69 ④–⑩` 被连带判成 7 条"逃逸"。判据已分平台（两边都要求
  "确实死在写中"：非 0 退出 + 未打印 SHOULD-NOT-REACH + stderr 无第一版写失败）。
- `docs/ROADMAP-v0.7.md` 落盘（DSH/Octop 对照 + 本轮实测数字）。

### 六、未做

`src/web/app.js` 仍 **0% 覆盖**（viewmodel 抽取是下一批）；事件溯源未开始；0.7.1–0.7.3 未动。

## v0.6.31（2026-11-03）— TTFT 提示改为会话级节流（长审计不再刷屏）

> 本版只做一件事：修掉**负责人实测**的一条体验缺陷——本地模型跑长审计时，聊天区被
> 「⏱ 首帧 10.9s（第 1 次模型请求…）」刷了十几次。**提示文案本身、状态条上的首帧值、
> 模型调用与审计逻辑一律未动。** 另修一条 `546771a` 引入的类型错误（TS2345，运行行为不变）。

### 一、现象（负责人实测）

本地模型（prefill 慢）跑长审计时，聊天区反复出现同一行提示，**十几次**，且每次都写「第 1 次」：

```
⏱ 首帧 10.9s（第 1 次模型请求；本地模型这一项直接反映 prefill 快慢）
```

这行本意是「本次只有第 1 次请求会报一次首帧」，逐回合看没错；连起来看就是刷屏，
而且「第 1 次」被重复十几次，读起来像是计数坏了。

### 二、根因：判定是**回合级**的，而长审计是**任务链级**

- 打印条件是 `turnProgress.llmCalls === 1`，而 `turnProgress` **每个回合新建**。
- 长审计里用户点「继续」/自动续跑都会开始**新回合**，`llmCalls` 从 0 起 → 该条件对每个回合都成立。
- 于是「每回合 1 次」被放大成「一条长任务十几次」。**不是计数 bug，是作用域放错了层。**

### 三、修法（`src/agent.js`，`546771a`）

1. **判定抽成纯函数** `shouldPrintTtftNotice({ llmCalls, ttftMs, lastMs, lastAt, now, quietMs, slowdownRatio })`
   —— 可单测、可变异，不再埋在 1,600 行的 `runTurnInner` 里。
2. **状态放进程级** `ttftNoticeStateFor(sessionKey)`：WebUI 每请求新建 agent，只有进程级才能跨回合；
   键 = 会话名 / 工作目录，**上限 200 个键**防泄漏（超出淘汰最旧）。
3. **规则**：
   - 同回合只在第 1 次请求时考虑（保留原短路）；
   - 同会话 **10 分钟**静默期内不重复（`TTFT_NOTICE_DEFAULT_QUIET_MS`）；
   - **劣化例外**：首帧比上次打印时明显变慢（**≥2×**）→ **立刻再报**，并用**告警色**——劣化信号不能被节流吃掉。
4. **可配置**：`config.ttftNoticeQuietMs`（毫秒，≤0/NaN 回落默认 10 分钟）。

### 四、验证

- `test/ttft-notice.js` **13 项**：判定表 8（首次打 / 同回合第 2、3 次不打 / 静默期内不打 / 超静默期再打 /
  ≥2× 例外 / <2× 仍节流 / NaN 不打）+ 状态表 2（同键共享·异键隔离 / 上限不无限增长）+
  行为级 **「6 回合 × 3 请求只打印 1 次」** + **劣化例外**（40s vs 10s 立即再报并标 slowdown）。
- `test/mutate/batch67-ttft-notice.mjs` **6/6**：去掉回合判定 / 去掉静默期 / 去掉劣化例外 /
  阈值失效 / 状态不跨回合 / NaN 也打印——每一条都让上面的套件当场红。
- `smoke §163` 守卫改为**钉不变量**（必须经该函数、必须传 `llmCalls`、必须带 `quietMs`、
  必须保留「非第 1 次 → 不打印」短路），不再按旧字面量匹配实现。
- `batch56 ⑦` 锚点跟随重构，并改挂 `ttft-notice`（单回合重复已被会话节流兜住，smoke 的 3 请求桩抓不到）。
- 变异总数 **627 → 633**；`ttft-notice` 已接入 `run-all.mjs`（23 套）与 CI（Linux 腿）。

### 五、未改（明确边界）

- **提示文案本身未改**：普通提示仍是「⏱ 首帧 Xs（第 N 次模型请求；本地模型这一项直接反映 prefill 快慢）」；
  只有劣化例外那条改用「比上次明显变慢」措辞与告警色。
- **状态条 / 右栏上的首帧值不变**（仍是每回合的实测值）。
- 不改采样、不改超时、不改审计内容与模型调用次数——**只是少打印几行**。

### 六、顺带修：`546771a` 的 TS2345（本版门禁发现）

`ttftNoticeState.keys().next().value` 在 TS7 + `@types/node` 26 下是 `string | undefined`，
`Map#delete` 要 `string`：`npm run typecheck` 报 `src/agent.js(122,61): error TS2345`，
strict 棘轮 1/基线 0（CI 的「类型门禁」步骤会同样红）。修法只是**类型收窄**（先取 `oldest`
判 `!== undefined` 再删），该分支仅在 `size>=200` 时进入、表必非空，**运行时行为不变**。
原门禁漏跑了 typecheck，本版起把它列为必跑项。

---

## v0.6.30（2026-11-02）— 二轮审计修复：4 个严重级 + N-10/N-11/N-12 + 门禁可信度

> 本版回应第三方《v0.6.29 修复情况核验报告》（下称「核验」）与两份 v0.6.29 复审报告，收口三类问题：
> ① **v0.6.29 一行未动的 4 条严重级**（C-1 ReDoS 冻结 / C-2 重定向带走凭据 / C-3 SSE 兜底
> `tool_call_id` 撞号 / C-4 `withSessionLock` 无条件 delete）；② **v0.6.29 自己新引入的 3 条**
> （N-10 注册绕过 / N-11 请求路径同步锁冻结 / N-12 迁移失败仍删唯一副本）；③ 其余高危与中危
> （凭据脱敏、deny 绕过、git 只读、fetch 出网、多模态计数、原子写 fsync、配额、Intl 性能）。
> 同时修掉**门禁自身**的两条假红与一条可静默逃逸的变异，并给 `src/**` 加了「变异残留」CI 守卫。
>
> **⚠ 本版有三个行为变更**：同步注册**默认 `closed` 且无条件**（本机首启也需显式开关或一次性引导码）、
> **`fetch` 在未配置 `config.net` 时默认拒绝出网**、**`git` 只读工具改为选项白名单（fail-closed）**。
> 另：**无令牌的 WebUI 不能把权限改成 `auto`**、同步数据面新增**每账号 60 次/分 + 512MB/日**配额。
> 升级步骤逐条见 `RELEASE-NOTES-0.6.30.md`。

### 一、四个严重级：四个 PoC 从「原样复现」变为「拒绝 / 正确」

#### C-1　grep 的 ReDoS 判据漏「相邻无界量词」→ 事件循环完全冻结

**证据（核验 §3.1）**：`pattern=a*a*a*a*a*a*a*a*b` + 目录内 1 个 20KB 单行文件，
`node audit-evidence/poc-2-grep-redos-freeze.mjs` **退出码 124**（45s 超时被杀，
连 watchdog 定时器都无法触发——事件循环完全冻结）；`patternRejectionReason` 返回 `null`
（放行）；`fs-tools.js` 的 5 秒预算**只在文件之间**检查，单行内的 `testLine` 没有任何检查点。
pattern 来自模型输出，而模型输出又可被它读到的网页/文件通过提示注入影响。

**修法**：

- `src/regex-safety.js` 增加**顶层相邻无界量词**判定：相邻两个原子量词都无上界（`*`/`+`/`{n,}`）
  且首/末字符集**相交**时拒绝（`a*a*`、`a+a+`、`\d*\d*`）。字符集求交而非「同类即拒」，
  因此 `(abc|abd)+`、`[a-z]+@[a-z]+` 这类**首末字符不同**的组合不再误伤。
- 交替分支判定从「分支首字符集相交就拒」换成 **NFA 语言级判定**：每个分支编译成 NFA
  （Thompson 构造，组按分支展开、量词按计数展开，带状态数/乘积预算），只拒
  **分支语言有交集**或**一支是另一支的前缀**。于是 `(abc|abd)+`、`.*\d+`、
  `\w+\s+\d+`、`[a-z]+@[a-z]+` 全部**放行**；`(a|aa)+`、`(a+)+`、`a*a*`、`(\d|[\d])+`、
  `(a|)+` 仍然**拒绝**。
- `src/tools/fs-tools.js` **删掉自维护的第二份弱判据**，只复用一个 `patternRejectionReason`；
  **5s 预算下推到行级**，行循环里每次 `testLine` 前后都查预算，超时立即停扫并回报。

**验证**（`test/freeze-hardening.js` A1）：同一 PoC **45s 超时 124 → 0ms 被拒**；
正常 grep 20KB 单行 **145ms**；12 个恶意 pattern 全部被装载时拒绝且原因可见；
5s 预算用**假时钟**证明行级检查确实存在（不是只看返回值）。

#### C-2　safe-fetch 跨源重定向不剥凭据头 → Provider API Key 被 302 带走

**证据（核验 §3.1）**：`poc-1-redirect-credential-leak.mjs` 里重定向目标收到
`Authorization: Bearer sk-VICTIM-FULL-SECRET-KEY-1234567890`；而 `net-guard.js` 里
**正确实现早就写好了**（注释还标着审计 BUG-034），两条路径的差距一直留着。
`model-discovery.js` 传 `allowPrivate: true`，所以重定向目标还可以是内网地址。

**修法**：`src/net-guard.js` 抽出**唯一**的 `prepareRedirectHeaders(headers, from, to)`：
协议 / 端口 / 主机任一变化即判跨源，`https→http` 另记**降级**；返回
`{ headers, crossOrigin, downgrade, stripped }`。`safe-fetch` 与 `net-guard` 的重定向循环
**共用同一份**判定与裁剪（不再各写一套）。`allowPrivate` **只在首跳**（以及首跳同源的重定向）
生效，跨源后一律按公网口径复检。跨源（含降级）后剥 `Authorization` / `Cookie` / `Proxy-Authorization`。

**验证**（`test/credential-hardening.js` B1）：PoC 目标 **0 命中**、收到的
`Authorization` 为 `null`；同源重定向仍保留头、`https→http` 降级也剥头；
`allowPrivate` 跨源后不再豁免内网地址。

#### C-3　SSE 兜底 `tool_call_id` 只用工具名 → 会话永久 400

**证据（核验 §3.1）**：`openai-compatible.js` 的 `id: c.id || \`call_${c.name || 'x'}\``——
同名工具并行调用（并行 read / 并行 grep / 多城市天气）会生成两条相同 id，下一轮请求被网关 400；
消息已落盘，**该会话之后每一轮都必然 400**。v0.6.29 改过同一个文件（M-8/M-9），却漏了这 1 行。

**修法**：兜底 id 改为 `call_<name>_<idx>_<ts/rand>`（序号 + 随机后缀，跨响应不重复），
并用 `usedIds` 集合去重：显式 id 与另一条兜底 id 恰好同名时继续加 `_<n>` 直到唯一。

**验证**（`test/agent-context-hardening.js` D4）：同一响应内两条同名并行调用 → id 不同且
全部进入 `usedIds`；重复回放 200 次无碰撞。

#### C-4　`withSessionLock` 无条件 delete → 第 4 个并发任务的互斥失效

**证据（核验 §3.1）**：A 的 cleanup 把 B/C 刚入队的链也删掉，`poc-3-session-lock-race.mjs`
的执行序是 `A start | A end | B start | D start | D end | B end | C start | C end`——**D 与 B 重叠**。
后果：`appendMessages` 与 `rewriteSession` 并发 → **用户消息凭空消失**。

**修法**：cleanup 只在 `sessionLocks.get(file) === tail`（自己仍是尾链）时才 delete，
否则保留后来者；`releaseSessionClaim` 的键迁移逻辑不变。

**验证**（`test/fs-integrity-hardening.js` E1）：四个并发任务的进入/退出区间**两两不重叠**，
且尾链在全部结束后被清空（无泄漏）。

### 二、v0.6.29 自己新引入的三条

- **N-10 注册绕过**：默认 `closed` 改为**无条件**——删掉「回环 IP 即允许」的隐式豁免
  （伪造 `X-Forwarded-For: 127.0.0.1` 就能自助注册）。本机首启改为两条显式路径：
  `MINGDAO_SYNC_ALLOW_LOOPBACK_REGISTRATION=1`（**仅**本机直连、无代理配置、无转发头）
  与**首启一次性引导码**（`os.tmpdir()/mingdao-sync-bootstrap-<port>.txt`，`0600`，
  每注册一次轮换，关闭即删）。`clientIp` 改为 `SYNC_TRUST_PROXY_HOPS=n` 时取
  **XFF 右起第 n 跳**（左起第一段客户端可自填）；**未设则完全忽略 XFF**（轮换 XFF 仍按来源桶限流）。
  两条 PoC（伪造 XFF / 回环 + 反代形态）**均 403**，显式 `ALLOW` 的直连 200。
- **N-11 请求路径同步锁冻结**：新增 `syncSessionIndexAsync` / `searchSessionsAsync` /
  `appendMemoryAsync` / `writeMemoryAsync` / `dedupeMemoryAsync`；WebUI 的 `/api/sessions?q=`、
  `finalizeSession`、`POST /api/memory` 改用异步版；同步版保留给 CLI / REPL 并注明边界。
  PoC 实测事件循环**冻结 2008ms → 不冻结**（100ms 心跳全程正常触发）。
- **N-12 迁移失败仍删唯一副本**：`saveShard` 的 `{ok:false}` 参与 `allOk`；任一分片写失败
  即**保留旧索引**、打印可见 warn、下次自动重试，不再出现「新索引没写成、旧索引已删」。

### 三、其余高危 / 中危（逐条）

| 项 | 问题 | 修法 |
| --- | --- | --- |
| 凭据·账本 | 脱敏只逐「叶子值」执行，`{api_key:'…'}` 的**键名与值被拆开** → 明文落盘 | 键名层脱敏：`api_key\|token\|password\|secret\|credential\|authorization\|cookie\|private_key` 等整值 `***` |
| 凭据·单一来源 | 脱敏词表与子进程 env 名单**各一份**（`PGPASSWORD` 进了 env 侧没进脱敏表） | `src/redact.js` 导出唯一名单与函数，`tools/bash.js` 再导出同一函数；补 `MY_CRED`、大写 `SK-` 形态 |
| 授权·deny | `/bin/rm`、`env rm`、`sudo -u x rm`、`xargs rm`、`sh -c "rm"`、`\rm`、`r''m` 全绕过 | deny 归一化：basename、剥 `env/sudo/doas/xargs/command/builtin/exec/nohup/time/nice/timeout/stdbuf/setsid/watch/busybox`、`sh -c`/`eval` 递归、**全名 + 基名双匹配**；`denyStrict` 保持严格档不解释脚本 |
| 授权·git | `git` 全量列为只读：`blame --contents` 读仓库外文件；`branch <名>`/`tag <名>` 建 ref 免询问 | 只读**白名单化**（`ALLOWED_LONG` / `ALLOWED_SHORT`）：未登记选项一律拒绝；`branch`/`tag` 仅允许列 ref 的形态；`stash`/`remote`/`push` 等写类子命令拒绝 |
| 授权·fetch | `fetch` 在只读集合里 + 未配置 `config.net` 时闸门不安装 → 零确认外传 | `fetch` 移出只读集合；**未配置 `config.net` = 默认拒绝出网**（fail-closed），并给出放行指引 |
| Agent·多模态 | `content` 数组被 `String()` 成 `[object Object]` → 204KB 图文只计 13 token | 按 `parts` 逐块计数（文本 + 图片按尺寸估算），同一 PoC 计出数千 token |
| Agent·裁剪 | `trimMessages` 尾部贪心遇超预算即 break → **最新用户消息被整条丢弃** | 末条必留；中间截断改**二分**并在消息里标注截断 |
| Agent·中断 | 只清最后一条消息 → 孤儿 `tool_calls` 让会话永久 400 | 中断时按 `tool_call_id` **补齐孤儿占位**（等量、同序） |
| Agent·顺序 | 拒绝项就地 push、成功项执行完才 push → `tool` 消息与 `tool_calls` 顺序不一致 | 按 `tool_calls` **原序回填**结果/拒绝 |
| 写完整性 | 原子写只 rename，不 fsync 文件与目录 | 补文件 + 目录 `fsync`；Windows 显式标 `skipped` 并 `chmod` 收权（不再依赖继承 ACL） |
| 会话列表 | `listSessionsDetailed` 单个 `stat` 失败清空整个列表 | 逐项 `try/catch`，坏条目跳过并计数，列表仍返回 |
| 同步·配额 | 数据面无限流 | 每账号 **60 次/分**（`SYNC_REQUESTS_PER_MIN`）+ **512MB/日**（`SYNC_QUOTA_MB_PER_DAY`）；超限 429 并返回用量；0 = 关闭 |
| Web·权限 | 无令牌（回环）也能把 `permission` 改成 `auto` | 无令牌拒绝 → **403 `PERMISSION_AUTO_REQUIRES_TOKEN`** |
| 性能·Intl | `beijingParts` 每次新建 2 个 `Intl.DateTimeFormat`；2 万条 `costBreakdown` 阻塞 ~1s | formatter 缓存 + 按**北京日预分桶**：2 万条 `costBreakdown` **994ms → 17ms**、`beijingParts` **849ms → 72ms**，且与旧逐条算法**逐条对拍一致**（含 12:00 / 18:00 / 23:59:59 / 00:00:01 边界） |

### 四、门禁可信度（本轮的另一半）

- **四条时限假红**改为「**软阈值告警 + 硬上限**」：慢机器只告警，超硬上限才失败
  （阈值按平台/负载给余量，不再用「本机跑多快」当判据）。其中 `freeze-hardening` 的 A2 两条
  （2 万次 `beijingParts`、2 万条 `costBreakdown`）改法更彻底：**判定改由「Intl 构造/格式化次数」
  确定性承担**，计时只留告警 + 20s 硬上限——旧写法在 ubuntu-18 上未变异就要 1.25s，500ms 硬阈值
  先于变异点自己的断言炸掉，把 batch61 ⑬⑭ 顶成「逃逸」。
- **`batch57 ②` 改能力探测**：root 容器下「读失败」观测面不存在，旧写法会**静默逃逸**
  （变异未被抓到却显示通过）；现在先探测能力，不具备则**如实跳过并计入跳过数**，CI 可见。
- **新增 `M-17c` 确定性断言**：merge 遇持锁**必须等待**（真子进程持锁 + 时间窗断言），
  不再依赖「恰好并发」的时序运气。
- **`doc-lint ⑩` 新守卫**：`src/**` 出现 `// 变异：` 残留即 CI 红。本版据此修掉了
  `74ec0a1` 误提交的 `pendingTool: null` 变异残留（`1ba5b1f`）。
- **Windows 变异腿三处平台差异**（v0.6.29 留的尾，本版一并收）：
  ① `freeze-hardening` 的子进程探针用**裸绝对路径**动态 `import`——POSIX 恰好当文件路径接受，
  Windows 上 `D:\…` 被解析成 `d:` scheme 直接抛 `ERR_UNSUPPORTED_ESM_URL_SCHEME`，整批变异被
  误判成「逃逸」；改走 `pathToFileURL`。
  ② `fs-integrity-hardening` 的「Windows 模拟下 mode 应为 0600」在**真 Windows** 上没有观测面
  （`chmod` 不改变 `stat.mode`，实测 438 ≠ 384）；真 Windows 只断言可观测的返回值
  （`chmod: 'applied'`）并**打印跳过**，POSIX 宿主上的 win32 模拟仍断言 mode 位。
  ③ `batch60 ⑩` 接受 `EBUSY` 作为「去重失去锁」的证据（与同批 ⑪ 同口径）。

### 五、接线与统计

- **六个新套件**接入 `test/run-all.mjs` 与 CI（仅 Linux 腿，避免 Windows 腿时长翻倍与平台假红）：
  `freeze-hardening`（A1/A2）、`permission-hardening`（C1/C2/C3）、`credential-hardening`（B1/B2/B3）、
  `agent-context-hardening`（D1–D5）、`fs-integrity-hardening`（E1–E5）、
  `sync-registration-hardening`（F1–F4 + 配额/权限）。
- **新增变异批次**：`batch63-permission-hardening`、`batch64-agent-context`、
  `batch65-fs-integrity`、`batch66-sync-registration`（配合既有批次扩条）。
  全仓变异总数 **541 → 627**，权威全量 `node test/mutate/run.mjs` = **55/55 批、627/627 条全中**。
- **最终 HEAD 门禁**：`typecheck` 0、`typecheck:strict` 当前 0 / 基线 0、`smoke`（单独跑）全绿、
  `run-all` **22 套全绿**、`mutate` 55/55、`doc-lint` 全绿、`diagnose` 正常（密钥/路径脱敏）。
- 发布提交只含版本与文档；`git diff --name-only <门禁SHA>..<tag> -- src test` → **0 行**。

### 六、文档漂移

- `SECURITY.md` / `README.en.md` 支持版本 **0.6.14 → 0.6.30**；
- `ARCHITECTURE.md` 模块计数统一为 **90**（与 `doc-lint ⑤` 同源）；
- 去掉指向不存在 `docs/QA-REPORT.md` 的链接；
- `batch52` 重号拆开（`batch52-memory-v2.mjs` → `batch52b-memory-v2.mjs`，并同步 README 计数）。

## v0.6.29（2026-10-27）— v0.6.28 审计修复：4 高危 + 13 中低危 + 测试隔离

> 本版是**安全/状态一致性专项**：关闭第三方代码审计的**全部 4 条高危**（H-01 畸形 `request-target`
> 杀进程、H-02 损坏状态被当空库覆盖、H-03 改密↔配对 TOCTOU、H-04 改 `baseUrl` 后仍向旧端点发
> 请求与凭据），以及 minimax 报告的 **13 条中低危**（M-01/M-02/M-03/M-08/M-09/M-10/M-11/M-12/
> M-13/M-14/M-17/L-9/L-13），并修掉并行跑 smoke 的测试隔离假红。
> **⚠ 其中 M-14 是行为变更**：`SYNC_HOST` 默认 `0.0.0.0` → `127.0.0.1`、注册默认 `open` → `closed`；
> 对外部署必须显式配置（升级步骤见 `RELEASE-NOTES-0.6.29.md`）。
> 细节登记见 `docs/internal/AUDIT-v0.6.1-第三方报告登记.md` §3.97（同步）/ §3.98（Web）/ §3.99（Provider）/ §4.1（状态）。

### 一、Web 高危：单个畸形请求不再杀进程（H-01）+ 聊天早期异常不留假 `running`（M-03）

**证据**：原始 TCP 发 `GET http://[::1 HTTP/1.1`，`new URL(...)` 在 `dispatch(...).catch(...)`
之外同步抛 `TypeError: Invalid URL`，整个 Web 进程退出——一个未认证请求即可打掉全部会话。
M-03：把 `session-workspaces.json.lock` 制造成不可满足的锁后，客户端收到「获取文件锁超时」，
但 `/api/tasks` 仍 `running:1`、任务仍 `running`、`onBusy` 只记录到 `true`。

**修法**：

- H-01：新增导出纯函数 `parseRequestTarget(raw)` 作为**唯一解析点**——只接受 origin-form；
  拒绝空目标、控制字符、协议相对 `//`、反斜杠（WHATWG 会把 `\` 当 `/`）、绝对形式 URI、
  超长目标（>8192B）与 URL 解析异常（非法 IPv6/端口）。`http.createServer` 回调整体进同步
  `try/catch`：解析失败 → **400 + `Connection: close`**，不进入认证与域分发；解析后的其它同步
  异常 → 未发头 500 / 已发头 `res.end()` / 再失败 `res.destroy()`。**没有**引入
  `process.on('uncaughtException')` 兜底（报告明确反对）。兼容边界：本服务是 origin server，
  代理形式的绝对 URI 现在一律 400（反代需求见已知边界）。
- M-03：任务注册后立即定义幂等 `finishChat(error?)`：清 5s `progressTimer` → 解除挂起确认/中止
  回调 → 释放会话 claim（含改名迁移键）→ 置终态与耗时 → `notifyBusy()` → 发 SSE error →
  `res.end()` → `pruneTasks()`；`finished` 保证重复调用无副作用。附件错误、同会话忙、Provider
  不可用、工作空间锁、落盘失败、建会话失败与主路径 `finally` **全部**复用同一函数；
  `routes/domains/misc.js` 的 `/api/chat` 再包一层 `try/catch/finally` 调 `entry.finish` 兜底。

**验证**：`test/web-robustness.js` **8 项**（解析表驱动 6 合法/15 非法；7 类畸形目标后进程存活且
`/api/state` 与静态页仍 200；4 个 M-03 故障点逐一断言 SSE 恰好 1 条 error、任务 `failed`、
`running=0`、`onBusy` 恰好 `true→false`、计时器已清、同会话可再次请求）。

### 二、同步服务：损坏状态不再被当空库覆盖（H-02）+ 改密↔配对 TOCTOU（H-03）+ 畸形 URL（M-01）+ 双维限流（M-02）+ 安全默认（M-14）

**证据**：预置含 Alice 数据但语法损坏的 `users.json`，注册 `newuser` 返回 200，写回后原数据
全丢；可控 `scrypt` 屏障下「旧密码配对先验证、改密先完成、配对后入锁」仍拿到新设备令牌；
原始 socket 发畸形目标后连接悬挂到客户端超时；3 个来源 IP 对同一账号各 5 次错误配对全部 401
（限流只绑 IP）。

**修法**：

- **H-02 严格读取 + schema + 隔离备份**：`readState()` **只有 `ENOENT`** 返回 `{}`；读取失败 /
  空文件 / JSON 解析失败 / 顶层不是对象 / 字段类型不符一律抛 `StateCorruptError`。users、devices、
  meta、shares、accepted 各有最小 schema（含 `credentialVersion` 非负整数、拒绝 `__proto__` 等
  危险键），写前**再校验一次**。损坏时统一回 **500 + `code:"STATE_CORRUPT"` + 文件名 + 备份名**；
  备份为 `<file>.corrupt-<时间戳>[-n]`，用**复制**而非 rename（**原文件字节一个不动**），同秒重名
  顺延；原件不可读（EACCES）时回退硬链接备份。push/delete/share-accept/change-password 先严格读
  meta/accepted/devices 再落盘，避免「文件已写、元数据报 500」的半截状态。
- **H-03 `credentialVersion`**：用户记录新增单调 `credentialVersion`（旧记录缺失视为 0）。`doPair`
  仍在锁外跑 `scrypt`，**入锁后重读 users 比对版本**，变了 → 401 且不新增设备；`doChangePassword`
  锁内核对预期版本，不一致 → 409（并发改密只有一个成功），成功后版本 +1 并吊销全部设备。
- **M-01**：同步服务的 URL 解析收进内层 `try`，失败 → 400 + `Connection: close`；外层
  `handle(...).catch` 不再空吞：未发头 500、已发头 `res.destroy()`。
- **M-02 两维限流**：拆成**来源桶**（IP + 路由，60s/10 次）与**账号桶**（路由 + 规范化账号，
  跨 IP 共享；5 次失败后 5s 起指数退避、上限 5min，成功即清零）。任一命中即 429；账号桶只在
  失败认证后累计（register 只对「用户名已占用」计），避免误锁正常用户。
- **M-14 安全默认（行为变更）**：`SYNC_HOST` 默认 `0.0.0.0` → **`127.0.0.1`**；
  `MINGDAO_SYNC_REGISTRATION` 默认 `open` → **`closed`**。迁移缓冲：**未显式设置**注册变量且
  监听回环地址时，回环来源仍可自助注册（本机首启/测试）；绑定非回环即默认 closed；显式 `closed`
  连回环也拒绝（`invite`/`open` 仍可显式开启）。启动日志明确打印监听地址、注册策略与迁移命令。

**验证**：`test/sync-hardening.js` **24 项**（五种损坏形态只有「不存在」可初始化、其余 500 且原件
字节不变/备份字节一致；devices/meta/shares/accepted 各一次 schema 违例；读侧同样 500；同秒二次
损坏两份备份都保留；H-03 时序复现 401/无新设备/旧 token 401，并发改密 `[200,409]`，legacy 缺版本
按 0 处理；M-01 六次畸形全部 <1s 400 并关闭，20 次后活动连接不增长；M-02 多来源同账号第 6 次 429、
锁定期间正确密码也 429、不同账号不被连坐、成功清零；M-14 默认日志为 `127.0.0.1` + `closed`、
绑 `0.0.0.0` 默认拒绝注册、显式 closed 回环也拒绝）。

### 三、Provider 高危：改 `baseUrl` 后仍向旧端点发请求与凭据（H-04）+ SSE/脱敏/掩码（M-08/M-09/M-13/L-9）

**证据**：对话到端点 A（返回 `reply-a`）→ `setBaseUrl` 切到 B 返回 200 → 第二轮仍返回 `reply-a`；
A 共记录 10 次请求、B 为 0，A 仍收到 `Authorization: Bearer …`（含自动标题、记忆等后续请求）。

**修法**：

- **H-04**：provider 缓存键从「只按模型名」改为「模型 + 出网配置指纹」——**代际号 + `baseUrl` +
  `apiKey` 的 sha256 摘要 + `timeout`**；新增 `invalidateProviderCache()`（代际 +1、清 provider
  实例**与本地端点预检备忘**）。`setBaseUrl`（含清空）、Key 增删、自定义模型增删改、超时修改
  全部走它；创建期间配置再变化时**旧实例不写回缓存**；已开始的旧任务持旧实例自然结束。
- **M-08**：SSE 改为**事件级解析**——同一事件的多行 `data:` 按规范以 `\n` 连接，空行派发；
  坏帧 warn 一次并在返回值 `badFrames` 计数（预览先脱敏再截断，告警不成为新泄露面）；兼容
  「不发空行、每行一个完整 JSON」的网关；`[DONE]` 立即派发，其后紧跟的 usage 尾帧仍被捕获。
- **M-09**：`parseStream` 读取循环 `try/finally`，成功/失败/中断/坏帧一律幂等 `reader.cancel()`。
- **M-13**：`SECRET_PREFIXES` 新增 `hf_`、`shpat_`、`dckr_pat_`、`xai-`、`gsk_`、`pplx-`、`r8_`、
  `npm_`、`sk_live_`、`sk_test_`、`fal_`（每行带 `sample`）；敏感名段增加 `passphrase`。子进程
  env 增加 `SSH_PASSPHRASE`、`PGPASSWORD`、`DATABASE_URL`、`MYSQL_URL`、`POSTGRES_URL`、
  `REDIS_URL`、`MONGODB_URI`、`AMQP_URL`、`RABBITMQ_URL`，并加「库类型 + `*_URL|URI|DSN`」兜底。
- **L-9**：新增 `maskKeyTail()`（固定形态 `…末4位`，≤8 位回 `******`），`/api/models-config` 全部
  改用它，**浏览器侧不再拿到前 6 位**；本机 CLI 的 `maskKey` 保留「前 6…后 4」（受既有
  `test/smoke.js:958` 约束，已登记），该口径已写入 `docs/CONFIG.md`。

**验证**：`test/provider-hardening.js` **5 组**（A/B 双桩端点：切 B 后 A 请求数不再增长、A 不再收到
Bearer 与第二问正文，同地址重写/清空/并发切换均只到 B；多行拼接 + 坏帧计数 + `[DONE]` 后 usage；
注入 reader 抛错断言 `cancel()` 被调用；每个新增前缀与 env 名各有断言，且断言「这些前缀必须有
对应行」防表驱动假绿；`maskKeyTail` 与 HTTP `keyMasked` 均不含前 6 位）。

### 四、状态一致性：`emptyRounds`/`finish` 复位 + 检查点/索引/记忆加锁（M-10/L-13/M-17/M-11/M-12）

- **M-10 `emptyRounds` 永不复位**：文案写「**连续** N 轮」、实现是**累计**，于是「空→有进展→空→空」
  在第 4 次请求被误中止。现在有进展即复位：成功且不重复的工具轮、非 `length` 截断的非空模型轮
  （失败/重复调用不算进展，截断轮即使有正文也不清零）；阈值与文案不变。
- **L-13 `finish` 跨轮残留**：`finish = res.finish ?? finish` 在网关不返回 `finish_reason` 时会保留
  上一轮的 `length`，把正常收尾记成 `capped/truncated`。每个模型请求开始重置 `finish = null`。
- **M-17 `saveTaskState` 无锁并存**：抽出 `writeTaskStateLocked(sessionName, ts, merge)` 作为**唯一
  临界区**，裸写（`merge=false`）与合并写（`merge=true`）共用同一把 `<检查点>.lock`；
  锁内才 `loadTaskState → mergeTaskState → atomicWrite`，异步合并写复用同一实现（可重入）。
- **M-11 会话索引分片无锁写**：读-改-写抽成 `syncShardGroup`，调用方持 `<分片>.json.lock`
  （256 片，不同分片仍可并行）；主循环、旧索引迁移、无存活会话分片清理三处 RMW 全部持锁。
  锁不可用时维持「本次检索仍可用」——内存计算、**不落盘**、记 `shardWriteError()`，**绝不退回
  无锁整片写**。
- **M-12 `AGENTS.md` 去重/删除无锁**：`appendMemory` / `dedupeMemory` / `removeMemoryLines` /
  `writeMemory` 四条写路径共用 `<AGENTS.md>.lock`，去重/删除的读-改-写与备份全程在锁内。

**验证**：`test/state-integrity.js` **9 项**（连续空轮第 3 次中止 vs 空-有进展-空-空不中止、阈值
边界；上一轮 `length` 不影响下一轮 `truncated`；跨进程持锁 500ms 期间裸写必须等待 ≥300ms、
8 路并发合并 artifacts 并集不丢；2 个真子进程同时同步同一分片 60+60 条终态 120/120；4 路追加
1000 条与 `dedupeMemory` 并发后逐条仍在）。

### 五、测试隔离：并发跑 smoke 不再假红（§120 私有 `TMPDIR`）

**证据**：两个 worktree 同时跑 `node test/smoke.js` 时，§120 的「失败路径不得留下临时目录」断言
报 `mingdao-skill-git-*`——那是**另一个 run 正在用**的目录；旧断言扫的是全机共享 `os.tmpdir()`。

**修法（只改测试，产品零改动）**：§120 开始处建**本 run 私有目录**
`os.tmpdir()/mingdao-smoke-<pid>-<epoch>-<rand>`，把 `TMPDIR`（POSIX）/`TMP`+`TEMP`（Windows）
指向它；`leftovers120()` 只扫该私有目录，保留前/后快照差集语义，段末恢复原值并删除。
新增**结构守卫**：smoke 源文件不得在全局临时目录上列目录、残留扫描必须只针对 `runTmpRoot120`、
`os.tmpdir()` 必须等于私有根。
**验证**：同噪声下改前必红、改后 191 项全过；并发双 worktree 两边 `EXIT:0`；故障注入（额外漏一个
`mingdao-skill-git-*`）断言仍红——守卫没有被放宽。

### 六、接线与变异（492 → 541）

- 四个新套件已进 `test/run-all.mjs` 与 CI（仅 Linux 腿）：`sync-hardening`（24）、`web-robustness`（8）、
  `provider-hardening`（5 组）、`state-integrity`（9）。
- 新增变异批次 `batch57-sync-hardening`（16）、`batch58-web-robustness`（10）、
  `batch59-provider-hardening`（12）、`batch60-state-integrity`（11）；全仓变异总数 **492 → 541**，
  权威全量 `node test/mutate/run.mjs` **49/49 批、541/541 条全中**（`test/mutate/README.md` 计数行同步）。

### 七、验证与已知边界

- 最终 HEAD 上逐项门禁：`typecheck` 0、`typecheck:strict` 当前 0 / 基线 0、`smoke` 单独跑全绿、
  `run-all`（六套套件 + 四新套件 + bench + 自验）全绿、`mutate` **49/49 / 541 条**、`doc-lint` 全绿、
  `diagnose` 正常（密钥脱敏）。
- 发布提交只含版本/日志/发布说明文件；`git diff --name-only <门禁SHA>..<tag> -- src test` → **0 行**。
- **未修 M-19**：pair 的 404/401 用户名枚举与 push 无速率限制——`src/sync.js` 依赖 404 判断
  「用户不存在 → 自动注册」，统一改 401 会破坏客户端首登，需先改客户端自动注册协议；账号桶已限制
  枚举频率，但响应区分仍在。**另 3 条中危也未修**：M-15/M-16（同步推送/拉取的状态增量与
  `localMtime` 丢失，导致重复全量推送）与 M-18（压缩回退丢 `usage`、费用少计），
  它们牵动同步协议/账本口径，与 M-19 的客户端协议改动一并留到下一波；minimax 其余 L 项
  与第 2/3 波修复同样留待后续版本。
- 其它边界：CLI `maskKey` 仍保留前 6 位（`smoke:958` 约束）；M-02 多来源用 `SYNC_TRUST_PROXY=1`
  + XFF 模拟（本机 macOS 无 `127.0.0.2` 别名），真实多 IP 未实测；EACCES 备份依赖硬链接；
  绝对形式 URI 现在一律 400（反代需另做显式放行）；Windows 真机未验，以 CI `test (windows-latest, 20)`
  腿与四个桌面构建为准。


## v0.6.28（2026-10-27）— 去掉空窄条 + 面板不遮顶栏（--hdr-h 不变量）+ TTFT 提示去重

> 本版三件事，都来自负责人的实测反馈：① **左侧 42px 空窄条**（按钮在 v0.6.27 已删、列还在白占宽）
> 整体删除，左栏贴 `left:0`，正文补偿 `282/90/48` → **`240/48/0`**，`<900` 的抽屉开关移入顶栏；
> ② **固定面板不再遮挡顶栏**：header `position:relative;z-index:70`，新增 `--hdr-h` 不变量
> （加载 / resize / `ResizeObserver` 实测 header 高度写入，所有面板 `top:var(--hdr-h,56px)`，
> 不再写死 52）；③ **TTFT 每回合只打一行**：`llmCalls === 1` 才打印，长审计不再被十几次
> 「⏱ 首帧」刷屏。细节见 `docs/internal/AUDIT-v0.6.1-第三方报告登记.md` **§3.96**。

### 一、删除空的左窄条 `#trajRail`（§3.96，`src/web/index.html` + `src/web/app.js`）

**证据**：`#trajRail` 里的轨迹/子Agent 按钮在 v0.6.25 已删，但 42px 的固定列还在：左栏从
`left:42px` 才开始、正文补偿里也一直含着这 42px；负责人截图里左缘能直接看到这条空列。

**修法**：

- 删除 `#trajRail` 元素与全部相关 CSS（`#trajRail`、`.rail-btn`、`.rail-badge`、
  `body.narrow-side #trajRail{width:44px}`）；
- `#sideNav` 从 `left:42px` 改为 `left:0`；布局补偿改为**只留左栏自身宽度**：
  `side-wide 282→240`、`side-wide.side-collapsed 90→48`、`side-mid 90→48`、
  `<900 side-drawer 48→0`（覆盖式抽屉默认不占列，正文左缘回到 0）；
- `<900` 的抽屉开关不能丢：`#sideNavRailBtn` 从窄条移入顶栏，只在 `body.side-drawer` 显示，
  仍复用 `toggleSideNav`；宽屏/mid 由左栏自带的折叠按钮负责，顶栏开关不占列；
- `#trajPanel` **保留**（不是死节点）：`openTraj()` 仍写 `#tjList`、`#tjClose` 仍绑定，
  只是 `left:42px → 0`、`top` 改为 `var(--hdr-h,56px)`。

### 二、面板不再遮挡顶栏：`--hdr-h` 不变量（§3.96）

**证据**：所有固定面板（右栏、任务、子Agent、轨迹、仪表盘、左栏）都写死 `top:52px`；header 的真实
高度不是常数（`padding` + `min-height` + 横向滚动条/字体），一旦被撑到 56+ 面板就会压住顶栏。

**修法**：

- `header{position:relative;z-index:70}`——高于右栏抽屉 60、任务/子Agent/轨迹 40、仪表盘 45；
  `.modal-mask` 同步 `50 → 90`，避免顶栏浮到模态遮罩之上（模态期间 header 仍不可点）。
- 新增 `syncHeaderHeight()`：用 `header.getBoundingClientRect().height || offsetHeight` 实测，
  写入 `document.documentElement.style.setProperty('--hdr-h', h+'px')`；`applyResponsiveLayout()`
  在加载与 resize 都调用，并用 `ResizeObserver` 兜住顶栏自身尺寸变化（无该 API 时回退到两次测量）。
- 六处固定面板的 `top` 统一为 `var(--hdr-h,56px)`：`#runPanel`、`#tasksPanel`、`#subPanel`、
  `#trajPanel`、`#dashPanel`、`#sideNav`（含窄屏右栏抽屉）；全文不再有 `top:52px`。

**实测（880 视口，Electron 真实渲染）**：`--hdr-h=52px`、`panelTop=52`、`gap=0`、
`headerZ=70 > panelZ=60`；把 header 人为撑到 68 后 `--hdr-h=68`、`overlap=false`。
本机覆盖式滚动条下 header 就是 52，所以旧视觉上不一定看得出遮挡——但面板 `top` 已不依赖 52。

### 三、TTFT 提示去重（§3.96，`src/agent.js`）

**证据**：本地模型长审计每回合十几次模型请求，`⏱ 首帧 …` 每 30s 以上就打印，同一回合反复刷屏。

**修法**：`if (turnProgress.llmCalls === 1 || ttft >= 30000)` → `if (turnProgress.llmCalls === 1)`，
每回合只在第 1 次模型请求打印一行；首帧值仍在状态条/右栏可见。
**未做**「后续请求明显劣化警告」：现有 `firstTokenAt` 是回合级的，用它量后续请求会得到负值，
不为一条提示改测量口径（如实登记在发布说明「已知边界」）。

### 四、测试与变异（492 条）

- `test/smoke.js` 新增 **§163**：①`#trajRail` 元素/CSS 不存在、左栏 `left:0`、240/48/0 补偿、
  正文左缘几何（880 左缘 0、1440 紧邻左栏）、抽屉开关在顶栏、`#trajPanel` 仍被 handler 使用；
  ②header `z-index:70` 高于所有面板、六处面板 `top:var(--hdr-h,56px)`、无 `top:52px`、JS 加载/
  resize 实测写入；③桩 agent 跑 3 次模型请求，`⏱ 首帧` 只出现 1 次（行为断言）；④四标签/⌘K/
  设置/状态条六项/错误卡/内联确认/左栏新建入口不回归。
- 新建 `test/mutate/batch56-layout-ttft.mjs` **8/8 全中**（恢复空窄条 / 恢复 `.rail-btn` /
  删 header z-index / 面板 z-index 反超 header / `top` 写死 52 / 删 JS 写 `--hdr-h` /
  TTFT 每轮都打 / `<900` 恢复 48px 补偿）。
- **同步旧锚点（未放宽语义）**：§158/§159/§160 原静态断言「窄条必须存在、44px、正文补偿 48px」，
  与 §163「窄条必须不存在、正文左缘 0」互斥，只能做**只改旧窄条事实**的最小同步；同时同步
  batch49 ⑪ 的 `margin-left`、batch51 ①② 的窄条锚点、batch52 ③④⑤⑦⑧ 的窄条/补偿锚点。
- 变异总数 **484 → 492**（batch56 8 条）。

## v0.6.27（2026-10-26）— verify-release 三态 + 顶栏精简/兼容节点清理 + Windows 夹具修复

> 本版三件事，都是「把上一轮留下的债收干净」：① **`verify-release` 三态**（§3.95）——
> 发版收尾那道闸不再把一次网络超时说成「四平台不一致」：`ok=0` / `mismatch=1` /
> **`unreachable=2`**，只有真不一致才退 1；peel 拿不到时也不再回退比较 tag 对象。
> ② **界面清理与顶栏精简**（§3.94）——删掉 v0.6.25 留下的两个 hidden 兼容节点，
> 顶栏可见入口 **13 → 11**、可交互控件 **10 → 8**，会话管理移入左栏「最近会话」。
> ③ **Windows CI 夹具修复**（§3.93）——`memory-recovery` 不再用 `chmod` 造「不可写目录」
> （Windows 上无效），改为 fs 门面注入，所有平台走同一条路径。细节见
> `docs/internal/AUDIT-v0.6.1-第三方报告登记.md` **§3.93 / §3.94 / §3.95**。

### 一、`verify-release` 三态：网络不可达不再冒充「发布不一致」（§3.95）

**证据**：`scripts/verify-release.mjs` 是每次发版收尾的最后一道闸，但 v0.6.24 发布后关机守护
跑出了「✗ 四平台未对齐：GitHub/main 期望 1696b02f…，实得 取不到（spawnSync git ETIMEDOUT）」，
而同一时刻负责人手工连跑三次全绿——**一次网络超时被渲染成了「发布不一致」**；同版还出现过
peel 失败后回退未 peel 的 tag 对象（`d2788e96`）去和 main 比较，必然不等，同样是假失败。
误报会训练人忽略这条告警，而它恰恰是防半发布的最后一道闸。

**修法**：

- **三态与退出码**：`ok` → **0**；`mismatch`（真的不同 SHA / Release 或附件缺失 / npm 未发）
  → **1**，文案仍为「四平台未对齐……这不算发布完成」；`unreachable`（超时 / 网络 / DNS /
  HTTP 5xx / 鉴权限流，以及**任何 git 读取失败**——TLS/代理/凭据/仓库不可访问都算「无法判定」
  而非「不一致」）→ **2**，文案写「取不到（网络/服务不可达）……**这不是发布失败，请重试**」。
  两者同时存在时以 mismatch 优先（真问题不能被网络噪声掩盖）。
- **`--retry N`（默认 2）**：只对 unreachable 重试（1s/2s 指数退避），mismatch/ok 一次即返回；
  **`--timeout-ms N`（默认 20000）**：单次 `git ls-remote` / HTTP 请求超时。
- **peel 失败不回退比较 tag 对象**：拿不到 `refs/tags/<tag>^{}` 时，先看未 peel 的 SHA 是否
  恰好等于本地提交（轻量 tag）；不等则经 GitHub API（`git/ref/tags/<tag>` → 必要时
  `git/tags/<sha>`）取 peeled 提交，且**只有 API 的 tag 对象 SHA 与目标平台未 peel SHA 一致时
  才借用**（防拿别的仓库/旧 tag 假绿）；仍取不到按 unreachable（exit 2），文案写
  「无法确定 tag 指向的提交」。
- 脚本重构为**纯函数 + 薄 I/O**（`classifyChecks` / `makeMainCheck` / `makeTagCheck` /
  `withRetry` / `parseArgs` / `formatSummary` 等导出），**成功输出逐字不变**：
  `✓ 四平台一致（GitHub / Gitee / GitCode 的 main 与 tag 同 SHA，Release 齐备，npm 已发该版本）`。

**测试与变异**：新建独立套件 `test/verify-release.js`（不连网、不起服务）**6 项**：
①全绿→0 且成功文案与旧版一致；②一个 mismatch→1 且文案「未对齐/不算发布完成」；
③一个 unreachable→2 且文案含「不是发布失败」「重试」、不出现「未对齐」；
④peel 失败→2（不回退比较 tag 对象；API 解析成功按提交判、API 也失败仍 2；轻量 tag 仍 ok）；
⑤`--retry` 桩计数（ok/mismatch 各 1 次，unreachable 3 次，抖动两次后成功共 3 次且退避
100ms→200ms）；⑥超时/读失败（DNS、HTTP 5xx、TLS/代理/凭据）→unreachable，HTTP 404 仍 mismatch。
新建 `test/mutate/batch55-verify-release.mjs` **7/7 全中**；套件接入 `test/run-all.mjs` 与
CI **仅 Linux 腿**。

### 二、界面清理与顶栏精简（§3.94，`src/web/index.html` + `src/web/app.js`）

**证据**：v0.6.25 为保住旧变异锚点保留了两个 hidden 兼容节点（`#legacyRailCompat` /
`#newChatCompat`）；同时左栏会话列表上线后，顶栏「历史会话」`#sessions` 与「会话管理」
`#sessMgrBtn` 与左栏重复。本轮只删冗余、不删能力。

**修法**：

- 删除 **`#newChatCompat`** 包裹层：`#newChat` 直接以 `hidden` 保留（左侧 `#sideNavNew` 与 ⌘K
  复用同一 handler）。
- 删除 **`#legacyRailCompat`**（连同其内 `#trajRailBtn` / `#subRailBtn`）：轨迹/子Agent 由右栏
  四标签唯一承接；同步删掉 `#tasksBtn` / `#costBadge` handler 里对两个已删按钮的
  `classList.remove('on')`——否则空引用会先抛错、标签切不动（这是删节点后真正的行为回归点）。
- 顶栏「会话管理」移入左栏「最近会话」标题右侧：新增 `#sideNavSessMgr`（✎，复用
  `openSessModal`）；原 `#sessMgrBtn` 只保留 hidden 兼容节点。
- 顶栏「历史会话」`#sessions` 保留但加 `hidden`：左栏点击仍写回它并派发 change（能力不变）。
- **顶栏可见入口 13 → 11（可交互控件 10 → 8）**：历史会话、会话管理不再显示；1440 截图中原先
  被 `.hdr-right` 横向溢出挤出的「任务」按钮在腾出空间后露出。未引入设计稿 CSS、未改 `.app`
  网格/顶栏高度/主题/字号。

**测试与变异**：`test/smoke.js` 新增 **§162**（6 组断言：两个兼容节点及其子按钮不存在；
新建入口唯一可见；右栏四标签绑定不丢；会话管理在左栏且复用 `openSessModal`；
顶栏 8 个可交互/11 个可见项且 `#sessions`/`#sessMgrBtn`/`#newChat` 均 hidden；既有能力回归）。
§159② 的包裹层断言同步改为「已删除 + `#newChat` 直接 hidden」；既有锚点同步
（batch43① / 44⑤ / 45⑦ / 49② / 51③，缺陷语义未放宽）。新建 `batch54-cleanup` **10/10 全中**。

### 三、Windows CI 夹具修复：`memory-recovery` 改用 fs 门面注入（§3.93）

**证据**：v0.6.26 的 windows 腿红在 `test/memory-recovery.js`——⑧ 用
`fs.chmodSync(home, 0o500)` 造「目录不可写」，而 **Windows（尤其 admin runner）上 chmod
不阻止写入**，写入成功→没有「写入失败」warn→断言红；套件崩在 ⑧，batch40 的 ⑦–⑩
因根本没跑到而连带被判「逃逸」。产品代码无回归。

**修法（测试侧，无产品改动）**：⑧ 不再碰权限位，改为给 `endpoint-limits.json` 的**原子写临时
文件注入 fs 门面**——只匹配 `dirname === home && basename.startsWith('.endpoint-limits.json.')
&& endsWith('.tmp')`，第一次写抛 `EACCES`；注入在 `finally` 第一行还原，再用真实 fs 恢复备份，
不污染后续用例。所有平台走同一条路径，不再依赖 POSIX 权限位。

**测试与变异**：`test/smoke.js` 新增 **§161** 结构守卫（禁 chmod / 平台跳过 / `/tmp` 硬编码，
要求门面作用域、两条 warn 断言与 `finally` 还原仍在）；新建
`test/mutate/batch53-portable-fixtures.mjs` **6/6 全中**；`batch40` **11/11**（⑦–⑩ 重新被抓到），
`batch52-memory-v2` 复跑 **11/11**。

### 四、变异总数校正与门禁

- `test/mutate/README.md` 的变异总数由 **461 校正为 484**（本轮 batch53 +6 / batch54 +10 /
  batch55 +7 落库后的真实计数；`doc-lint` ⑥ 会校验文档数字 = 各 `batch*.mjs` 的 `name:` 条数）。
- 全量变异：**44/44 批次、484 条全中、0 逃逸**。
- 本机门禁逐项见发布报告；`verify-release` 套件（6 项）单独跑，`smoke` 单独跑。
- 未改产品逻辑：发布提交只含 `CHANGELOG.md` / `RELEASE-NOTES-0.6.27.md` / `package.json` /
  `package-lock.json` / `desktop/package.json`，`git diff --name-only <门禁SHA>..<tagSHA> -- src test`
  为 **0 行**。

## v0.6.26（2026-10-26）— 本地引擎内存韧性 v2 + 布局断点修复

> 本版两件事：① **内存恢复 v2**（§3.91，`src/agent.js` + `src/providers/index.js`）——
> 本地引擎（Ollama 等）在上下文装不下时不再「压一次就放弃」：改为**两级压缩（硬上限 2 次重试）**，
> 并把「这个端点装不下」**学到** `~/.mingdao/endpoint-limits.json`，**下一回合起手即用**
> （`chat 预告` 注明来源）；子代理继承父回合的压缩预算，且自己也能两级压缩。
> ② **布局断点修复**（§3.92，`src/web/index.html` + `src/web/app.js`）——<900 的窄条不再压住
> 正文（主区/输入区右移 48px），右栏收起点 **1180 → 1100**（1100 / 1180 整点都是三栏）。
> 细节见 `docs/internal/AUDIT-v0.6.1-第三方报告登记.md` **§3.91 / §3.92**。

### 一、内存恢复 v2：两级压缩 + 端点级学习 + 子代理继承（§3.91）

**证据**：`~/.mingdao/logs/web-server.log` 在 10-18 / 10-19 / 10-26 三次出现同一形态——
子代理跑到 31 轮 / 50 次工具调用后，本地引擎返回
`insufficient memory … aborted before the allocator wall`，v0.6.18 的「一级压缩（×0.6）+ 一次重试」
压到 19,660 仍被拒，整回合直接失败。三条根因：①只有一级压缩，没有下一级；②内核**不记住**
「这个端点装不下」，下一回合又从 32,768 撞同一堵墙（建议里的 13,762 只是文案，没有落盘）；
③子代理仍按父回合压缩**前**的预算发请求，父子预算不一致，29 分钟白跑。

**修法**：

- **两级压缩，硬上限 2 次重试**：`MEMORY_RECOVERY_LEVELS` 两级，比例都相对**本回合起手值**
  （不是逐级连乘）：第 1 级预算 **×0.6** / 输出 **×0.5**；第 2 级预算 **×0.35** / 输出 **×0.25**；
  下限预算 **4,096**、输出 **512**；`MAX_MEMORY_RETRIES = 2`，第三次失败直接报错，不存在无限重试。
  每次重试各打一行日志（第几次 + 压缩前后数值），`done.note` 带完整链路
  `32,768 → 19,660 → 11,468`。
- **端点级学习**：`<mingdao-home>/endpoint-limits.json`，键 = 归一化 `baseUrl`，值
  `{safeContextBudget, learnedAt, source:'memory-failure', attempts, maxOutputTokens}`。
  **两级压缩都失败**才把「最后尝试的预算」写入；下一回合（`createAgent` / 每回合起手）
  重读该文件，直接以 `safeContextBudget` 起手（用户配置本来更小则用户优先），并在 `chat 预告`
  写明 `该端点曾因内存不足降级，本轮预算 N（来自 YYYY-MM-DD 的失败学习…）`。
  恢复：连续 **3 次干净成功**（无压缩 / 无中断 / 无截断）→ 学习值 **+25%**，上限 = 用户配置预算。
  读失败（损坏 / 权限）→ warn + 按无学习值继续且**不覆盖**损坏文件；写失败 → warn + 降级，
  回合仍按正常内存失败文案收口，**不阻断会话**。
- **子代理继承（两条都实现）**：父回合压缩时同步更新 `currentTurnBudget/currentTurnMaxOutput`，
  `spawnTask` 用它们作为子代理的 `contextBudget/maxOutputTokens`；子代理自己也走同一套两级压缩
  （独立于父回合，父回合没压缩时也能自救）。
- **提示词与学习值对齐**：`describeUpstreamError` 的 hint 与最终失败文案改用**同一个学习值数字**
  （`已把该端点内存安全预算记为 11,468（写入 …/endpoint-limits.json），下轮起手自动使用——config.contextBudget 也可手动调到 11,468`），
  不再出现「建议值」与「实际起手值」分裂。
- `docs/CONFIG.md` 的「本地引擎内存不足」一节按 v2 重写（两级表格、学习文件 schema、上调策略、边界）。

### 二、布局断点修复：<900 窄条不再压正文、右栏收起点 1180→1100（§3.92）

**证据**：负责人对 v0.6.25 指出两处已确认的布局缺陷（只动布局、不动功能）：①<900 左栏变成
覆盖式抽屉后，44/42px 的固定窄条仍压住居中正文的左缘（880×900 截图里欢迎语/消息卡左缘落在
窄条下方）；②`#runPanel` 的 `@media (max-width:1180px)` 在 1180 整点把右栏 `display:none`，
1180 因此不是设计稿要求的三栏。

**修法**：

- **① <900 窄条不再压正文**：`body.side-drawer main,body.side-drawer footer` 的左边距由 0 改为
  **48px**（44px 窄条 + 4px 间隙）；窄条仍是 `position:fixed`（不占文档流），补偿只加偏移、
  不设宽度。880 下主区宽 832px、`#chat` 左缘 48px ≥ 窄条右缘 44px，正文不再被压，也不出现横向滚动。
- **② 右栏收起点 1180 → 1100（由 `body.narrow-run` 收口）**：收起规则由
  `@media (max-width:1180px)` 下调为 `@media (max-width:1100px)`，并加 `body.narrow-run` 限定
  （`body.narrow-run #runPanel{display:none}`、`body.narrow-run.run-drawer #runPanel{display:flex}`）；
  `narrow-run` 只在 `w < 1100` 时挂上，因此 **1100 与 1180 整点都是三栏**。
- **③ 1101–1180 右栏 260px**：新增 `@media (min-width:1101px) and (max-width:1180px)`
  （`#runPanel{width:260px}`、`body.run-open{padding-right:260px}`，`#sessSheet`/`#scrollBottomBtn`
  同步右移），右栏仍可见、内部照常滚动，1180 三栏时正文仍有 638px。
- **④ 1000 / 880 仍是抽屉**：左栏三档（1180 / 900）与左右抽屉的 `display:flex` 未动；
  `src/web/app.js` 的 `layoutClassesFor()` 只改阈值：`narrowRun: w < 1180` → `w < 1100`。
- **⑤ 测试夹具同步**：`test/mutate/batch38-ui-p1.mjs` ⑦ 的变异锚点写死了旧
  `return { narrow: w < 900, narrowRun: w < 1180 };`，仅把该锚点的 `< 1180` 同步为 `< 1100`
  （缺陷语义与断言「900px 以下必须收起侧栏」不变，**未放宽语义**）。

### 三、测试与变异

- `test/memory-recovery.js`：**5 项 → 11 项**（两级压缩各自生效、学习值落盘 / 生效 / 预告、
  子代理继承、子代理自压缩、+25% 上调、损坏 / 不可写降级；保留云端 507 不重试、`n_ctx` clamp、
  400/401/429 不触发）。
- `test/mutate/batch40-memory-recovery.mjs` 按 v2 判据重写（**11/11**）；
  新建 `test/mutate/batch52-memory-v2.mjs`（**11/11**）。
- `test/smoke.js` 新增 **§160**（窄条不占流 / 48px 补偿 / 正文左缘 ≥ 窄条右缘 / 无横向滚动 /
  1100 与 1180 整点三栏 / 1101–1180 右栏 260px / 1000 与 880 仍抽屉）。
- 新建 `test/mutate/batch52-layout-bp.mjs`：**11/11**（收起点改回 1180、JS 阈值回退、补偿归零 /
  缩到 30px、窄条恢复占流、1101–1180 右栏 `display:none`、左右抽屉丢失、补偿加 `min-width`
  与 `body{overflow-x:auto}` 造成横向滚动、收起规则去掉 `narrow-run` 收口）。
- 全仓变异总数 **439 → 461**（41 批；`test/mutate/README.md` 计数行同步）。

### 四、验证

- 本机 macOS，门禁在最终提交 `df615d31feb9821176e1a27ea38a7259bb1eddd4`（= `v0.6.25` 之后、发布提交之前）上跑，`MINGDAO_HOME` 为临时目录。
- `typecheck` 0；`typecheck:strict` 当前 0 / 基线 0；`smoke` **156 组断言**（含新增 §160，单独跑）；
  `e2e-local` 17 / `e2e-web` 24 / `e2e-schedule` 11 / `api-contracts` 8；
  `pack-ctx-privesc` 4 组 / `ledger-source` 11 组 / `model-names` 8 组 /
  `memory-recovery` **11** / `ui-sessions` 5 → 全通过。
- `mutate/selfcheck` 14/14；`npm run bench` 5 套基准全通过；
  `node test/mutate/run.mjs` → **41/41 批、461/461 条全中、0 逃逸**。
- `scripts/doc-lint.mjs` 全通过（变异总数 461）；`src/cli.js diagnose` 报告正常、密钥脱敏。
- 发布提交只含五个发布文件；`git diff --name-only df615d3..v0.6.26^{commit} -- src test` → **0 行**。

### 五、已知边界（逐条如实登记）

- **两级压缩后仍可能失败**：引擎显存是硬限制，本版只保证「有界地多试一次 + 记住能用的预算 +
  给出一致的建议值」，不保证一定能跑完；若第 3 次仍失败，回合如实失败并给出该端点的学习值建议。
- **学习值只按 `baseUrl` 记录，不含模型名**：同一个 Ollama 端口换成更小/更大的模型不会自动重置
  学习值；换端口或反代地址会形成第二条记录（刻意：不同端口/反代可能对应不同显存与并发配置）。
- **连续 3 次干净成功才 +25%**：恢复是**渐进的**，不会在一次成功后立刻回到用户配置；
  上调后若再撞墙会被重新学下来（不保证一次收敛到最优值）。
- **1180 顶栏右侧仍需横向滚动**：`hdr-right` 仍是 `overflow-x:auto` 的可滚动容器（v0.6.21 §3.83 既定），
  本版只下调右栏收起点，未重排顶栏入口；1180 下仍可能需要横向滚动才能看到最右侧按钮。
- **未在真 Windows / 真机逐按钮验收**：本版改动为内存恢复（本地引擎路径）与布局断点，
  Windows 侧证据只有 CI 的 `test (windows-latest, 20)`；未在标准 Windows 账户上跑 `npm test`，
  也未逐按钮点选验收。

## v0.6.25（2026-10-26）— UI 去重（左栏/顶栏/最近会话）+ 右栏标签上移与概览折叠

> 本版只改 WebUI（`src/web/index.html` + `src/web/app.js`），按负责人的四条意见做「去重 + 提密度」：
> ① 左窄条删掉与右栏四标签重复的 🧭 轨迹 / 🤖 子Agent 两个按钮；② 顶栏「新对话」删除，
> **可见的新建入口只剩左侧「＋ 新建对话」**；③「最近会话」可折叠（chevron + 计数，偏好记忆）；
> ④ 右栏顺序改为 **标题 → 四标签 → 概览（默认折叠为一行摘要）→ 内容区**，四个标签的可视高度
> **约 204px → 约 637px**。细节见 `docs/internal/AUDIT-v0.6.1-第三方报告登记.md` **§3.90**。

### 一、四条 UI 去重 / 提密度（`src/web/index.html` + `src/web/app.js`）

**证据**：负责人对 v0.6.24 的三栏界面提了四条具体意见：① 42px 窄条里的 🧭（轨迹）/ 🤖（子Agent）
与右栏四个标签页重复；② 顶栏「新对话」与左侧「＋ 新建对话」重复；③「最近会话」整块不能折叠，
长列表一直占左栏；④ 右栏「轨迹/子Agent/任务/仪表盘」标签栏位置偏低（在「会话配置 + 本轮数据」
之后），四个标签的可视面积偏小。

**修法**：

- **① 窄条去重**：删除窄条里的 `#trajRailBtn` / `#subRailBtn` 两个可见按钮，以及
  `$('#trajRailBtn').onclick`、`$('#subRailBtn').onclick`、`lastMsgWithTraj()`、
  `toggleSubPanel()` 等绑定/死函数；窄条只剩 ☰ / ＋ / 📁 / 💬（抽屉开关
  `#sideNavRailBtn` 为窄条唯一可见按钮）。右栏「轨迹」「子Agent」标签仍是详情入口
  （默认仍为轨迹），顶栏「任务」与费用徽标仍分别走 `activateRailTab('tasks'|'dash')`。
  为保住既有变异批次的锚点，保留 `#legacyRailCompat` **hidden 兼容节点**
  （无点击绑定、不参与布局/可见性）。
- **② 顶栏「新对话」删除**：`<button id="newChat">新对话</button>` 收进
  `<span id="newChatCompat" hidden>` 兼容节点——`#newChat` 的 id 与 onclick 语义仍在
  （左侧 `#sideNavNew` 与 ⌘K 仍点它），但**可见的新建入口只剩左侧「＋ 新建对话」**。
- **③「最近会话」可折叠**：标题改为按钮 `#sideNavRecentToggle`（chevron + 标题 + 数量
  `#sideNavRecentCount`）；点击只切 `#sideNavSessions.hidden`，标题与计数常驻；
  状态写 `localStorage['mingdao-recent-collapsed']`（默认展开），`initSideNav()` 启动恢复。
- **④ 右栏标签上移 + 概览折叠**：DOM 顺序改为「`rp-head` → 四标签 `rp-tabs` →
  `#rpOverview`（会话配置 + 本轮数据）→ `rp-tabbody` → `rp-foot`」；`#rpOverview`
  **默认折叠**为一行摘要（`deepseek-flash · ask · 空闲 · 0 次工具调用`，四段完全取
  `runPanelView()` 的 `model/permission/phase/tools`），展开偏好写
  `localStorage['mingdao-rp-overview-expanded']`；展开后字段 id 与数据来源一个未改
  （`#rpModel`/`#rpPerm`/六个 `data-rk` 仍由 `renderRunPanel()` 写）。
  `.rp-tabbody`/`.rp-tab` 保持 `flex:1;min-height:0` + 内部滚动，收起概览后内容区可视高度
  由约 **204px** 增至约 **637px**（1440×900 实测）。
- 未引入设计稿 CSS；未改 `.app` 网格列宽、顶栏高度、主题 token、字号阶。

**测试与变异**：`test/smoke.js` 新增 **§159**，六条覆盖：① 左窄条无重复按钮（id/aria-label/
图标都不在、只剩一个可见按钮、两个 onclick 绑定已删）且右栏四标签与顶栏任务/费用不回归；
② 可见新建入口唯一（`#newChat` 唯一且包在 hidden 兼容节点里、`#sideNavNew` 仍转发 click）；
③ 最近会话可折叠且记忆（`mingdao-recent-collapsed` 写/读/模拟重载，`aria-expanded` 与计数仍在）；
④ 右栏 DOM 顺序「标题→四标签→概览→内容区→底部」+ 内容区 `flex:1/min-height:0` 与内部滚动；
⑤ 概览默认折叠且展开后字段同源（`#rpModel`/`#rpPerm` 仍取 `v.modelLabel||v.model` /
`v.permission`）；⑥ 既有能力不回归（四标签切换、⌘K、设置、状态条、错误卡、内联确认各至少一条
结构断言）。新增 `test/mutate/batch51-ui-dedupe.mjs` **14/14 全中**；全仓变异总数
**425 → 439**（39 批）。

### 二、验证

- 门禁逐项见下（本机 macOS，最终提交 HEAD = `4ec66b5`，`MINGDAO_HOME` 临时目录）：
  `typecheck` 0 / `typecheck:strict` 0（基线 0）/ `smoke` **156 组断言**全通过（含新增 §159，单独跑）
- `e2e-local` 17 项 / `e2e-web` 24 项 / `e2e-schedule` 11 项 / `api-contracts` 8 项；
  `pack-ctx-privesc` 4 组 / `ledger-source` 11 组 / `model-names` 8 组 / `memory-recovery` 5 项 /
  `ui-sessions` 5 项 → 全通过
- `mutate/selfcheck` 14/14；`npm run bench` 5 套基准全通过；
  `node test/mutate/run.mjs` → **39/39 批、439/439 条全中、0 逃逸**（跑完自动还原，无残留）
- `scripts/doc-lint.mjs` 全通过；`src/cli.js diagnose` 报告正常、密钥脱敏
- 发布提交只含五个发布文件（`CHANGELOG.md` / `RELEASE-NOTES-0.6.25.md` / `package.json` /
  `package-lock.json` / `desktop/package.json`）；
  `git diff --name-only <门禁SHA>..<tagSHA> -- src test` → **0 行**
- 发布树 Electron 截图：`/tmp/shots-0625`（1440×900）、`/tmp/shots-0625-1000`（1000×900）、
  `/tmp/shots-0625-narrow`（narrow 880×900）

### 三、已知边界（逐条如实登记）

- **为保住旧变异锚点保留了 hidden 兼容节点**（`#legacyRailCompat` / `#newChatCompat`，后续可清理）：
  两者都是 `hidden`、无点击绑定、不渲染、不进入任何用户路径；只服务于既有测试锚点与历史 class
  清理，清理时需同步改 batch 里的锚点。
- **1180 整点右栏仍按既有规则收起**：视口恰好 1180 时右栏不推开正文（覆盖式），严格三栏需要
  **>1180**；该既有规则本版未改。
- **<900 左栏为覆盖式抽屉**：默认收起，由窄条 ☰ 打开，覆盖在主区之上，不改变正文宽度。
- **880px 下既有窄条会压住正文左缘**（v0.6.23 起存在，**未修**）：窄条是固定定位、
  主区 `margin-left` 在 <900 归零，因此抽屉收起时正文左缘仍被 42px 窄条覆盖。
- **顶栏其余重复入口本轮未删**：历史会话 `#sessions` / 会话管理 `#sessMgrBtn` 与左栏
  「最近会话」仍是两份入口指向同一逻辑；本轮只处理负责人点名的「新对话」与窄条两枚。
- 未改 `src/providers/**`、`src/session.js`、`src/agent.js`、`presets/**`、`desktop/**`
  （版本号除外）、`ide/**`、`scripts/ui-shot.mjs`；不新增后端、请求或轮询。

## v0.6.24（2026-10-25）— 新增左侧会话栏（三栏成型）+ 账本权限来源补全

> 本版两件事：① **新增左侧会话栏**（§3.88，**只增不删**）——按设计稿补上「窄条 42 → 会话栏
> 240（折叠 48；<900 覆盖式抽屉）→ 主区 → 右栏」，`+ 新建对话` / 工作空间 / 最近会话
> （今天·昨天·本周·更早）第一次有常驻位置；顶栏九个既有入口**一个都没删**。
> ② **账本 `permissionSource` 覆盖 worker / REPL**（§3.89）——新增枚举 `job`，
> 后台/REPL 会话的 `auto`/`readonly` 是谁定的，事后能回答了。
> 细节见 `docs/internal/AUDIT-v0.6.1-第三方报告登记.md` **§3.88 / §3.89**。

### 一、§3.88 左侧会话栏（`src/web/index.html` + `src/web/app.js`）

**证据**：设计稿是「窄条 → 会话栏 → 主区 → 右栏」三栏骨架，而 v0.6.23 只有 42px 窄条 +
主区 + 右栏：新建对话、历史会话、工作空间全挤在顶栏，1000px 下顶栏已要横向滚动。
v0.6.19 的翻车教训是「重排时把顶栏入口删掉」——本次按**只增不删**做。

**修法**：

- 新增 `<aside id="sideNav">`，固定在既有窄条右侧（`left:42px`），宽 **240px**；折叠 **48px**；
  **≥1180** 展开、**900–1180** 自动折叠为 48px 图标列、**<900** 变**覆盖式抽屉**
  （默认收起，窄条新增 `#sideNavRailBtn` 打开）。主区/输入区 `margin-left` 右移
  **282 / 90 / 0**，左栏不遮正文；**顶栏保持整条横贯、高度与九个入口不动**，
  `#runPanel` 宽度、主题 token、字号阶均未改。
- 内容只复用既有数据与 handler，**不新增后端、请求或轮询**：`+ 新建对话` 转发
  `#newChat.click()`；最近会话复用 `refreshSessions()` 的 `sessionsGroupedCache`
  （**今天/昨天/本周/更早**），当前会话高亮，点击写回 `#sessions.value` 并派发 `change`；
  工作空间新增 `#sideNavWs` **镜像**顶栏 `#wsSel` 并回写、派发 `change`（顶栏原控件、
  原 id、原位置保留）；折叠按钮把偏好写 `localStorage['mingdao-sidenav-collapsed']`，
  `initSideNav()` 启动时恢复。不引入设计稿 CSS / 外部样式表，复用既有 token。
- **防回归核心**：顶栏九个入口 `#wsSel` / `#sessions` / `#sessMgrBtn` / `#tasksBtn` /
  `#newChat` / `#themeBtn` / `#costBadge` / `#paletteBtn` / `#cfgBtn` **全部保留且 id 唯一**，
  `test/smoke.js` **§158** 逐个点名断言仍在 `<header>` 内。
- **顺带修的测试日期炸弹**：`test/ui-sessions.js` 原用硬编码日期（2026-10-21），跨天必红；
  改成**相对今天**构造夹具，batch46 ⑤/⑫ 由逃逸转为稳定断言（`ui-sessions` 套件仍是 5 项，
  batch46 现 **12/12 全中**）。

**测试与变异**：`test/smoke.js` 新增 §158（左栏结构/新建/会话四组/工作空间/折叠按钮；
顶栏九个入口逐个点名 + id 唯一；桩 DOM 渲染与点击回传；折叠写 `localStorage` 并模拟重载恢复；
三档断点类名与宽度 240/48/抽屉 + resize 接线）。新增 `test/mutate/batch49-side-nav.mjs`
**11/11 全中**；变异总数 **407 → 418**（与 §3.89 合并后校正为 **425**）。

### 二、§3.89 账本 `permissionSource` 补全 worker / REPL（`src/ledger.js` / `src/tasks/worker.js` / `src/commands/repl.js`）

**证据**：§3.64 的 `run.start.permissionSource` 只覆盖 WebUI 与 CLI 前台。
worker（后台任务/调度）不向 agent 传来源，REPL 的 `/preset` 切换会重建 `agentCfg` 并丢掉来源
——两条路径的 `permissionSource` 恒为 `null`。worker 另有一处**生效值**口径问题：
`agent.js` 记 `cfg.permission ?? permission.mode`，`--permission auto` 被
`config.permission=readonly` 盖过时，账本记的是**没有生效**的 readonly。

**修法**：

- `src/ledger.js`：`PERMISSION_SOURCES` 新增 **`job`**（后台任务/调度任务规格显式指定的
  `permission`）；`cli` 注释改为「保留给前台 CLI 的显式权限参数（当前无前台入口）」；
  导出物来源图例同步补 `job`。**不复用 `explicit`**：`explicit` 是「本回合交互里选的」，
  `job` 是提交任务时写进规格的，混用会让人误以为跑的时候有人按了权限档。
- `src/tasks/worker.js`：来源口径 = 任务规格显式 `permission` → **`job`**；否则
  `config.permission` → `config`；都没有 → `default`。同时把**降级后**的权限放进
  `agentCfg.permission`，使账本 `permission` 记实际生效值（降级只改生效值，来源不变）。
  不写回 `loadConfig()` 的 `cfg`。
- `src/commands/repl.js`：启动时原地沿用入口（`cli.js`）算好的来源——未切预设 →
  `config` / `default`（**不再写 `null`**）；`--preset` 已声明 permission → `preset`；
  会话内 `/preset` 仅当预设声明、**且被反提权判定采纳了 `permission`** 才记 `preset`。
- 兼容：`LEDGER_VERSION` 不变；旧账本（无该字段）`verify` 仍通过，`show` 只是少一行可选的
  「权限来源」。`docs/CONFIG.md` 补完整枚举表与四类入口口径。

**测试与变异**：`test/ledger-source.js` **7 组 → 11 组**（新增 worker 默认 → `config`；
任务规格显式 permission → `job`，并钉住显式 `auto` 压过 `config=readonly` 的生效值；
REPL 启动 → `config`/`default`；REPL `/preset` → `preset`；旧账本兼容回归保留）。
新增 `test/mutate/batch50-perm-source.mjs` **7/7 全中**；变异总数 **407 → 425**（38 批）。

### 三、验证

- `npm run typecheck` → **0**；`npm run typecheck:strict` → **0 / 基线 0**
- `node test/smoke.js` 单独跑 → **全部通过：156 组断言**（含新增 §158）
- `node test/e2e-local.js` → 17 项；`node test/e2e-web.js` → 24 项；
  `node test/e2e-schedule.js` → 11 项；`node test/api-contracts.js` → 8 项
- `pack-ctx-privesc` 4 / `ledger-source` **11** / `model-names` 8 / `memory-recovery` 5 /
  `ui-sessions` 5 → 全通过（batch46 变异 12/12）
- `node test/mutate/selfcheck.mjs` → 自检通过；`npm run bench` → 5 套基准全通过
- `node test/mutate/run.mjs` → **38/38 批、425/425 条全中、0 逃逸**
- `node scripts/doc-lint.mjs` → 全通过；`node src/cli.js diagnose` → 报告正常、密钥脱敏
- 发布提交只含五个发布文件；`git diff --name-only <门禁SHA>..<tagSHA> -- src test` → **0 行**
- 发布树 Electron 截图：`/tmp/shots-0624`（1440×900）、`/tmp/shots-0624-1000`（1000×900）、
  `/tmp/shots-0624-narrow`（narrow 880×900）

### 四、已知边界（逐条如实登记）

- **1180 整点不是严格三栏**：视口恰好 1180 时右栏仍按既有 `max-width:1180px` 规则
  **不推开正文**（覆盖式），严格三栏需要 **>1180**；该既有规则本版未改。
- **<900 的左栏是覆盖式抽屉**，不是推挤式：默认收起，由窄条 `☰` 打开，覆盖在主区之上。
- **顶栏重复入口本轮未删**：`#wsSel` 与 `#sideNavWs`、`#newChat` 与左栏「+ 新建对话」
  是**两份入口指向同一逻辑**；这是「只增不删」的刻意取舍，下一轮逐个迁出，本版未删/未移动
  任何顶栏控件。
- **REPL 无 `/permission` 命令**（当前不存在）：REPL 显式改权限仍只能靠 `/preset`（记
  `preset`），因此本版不会在 REPL 路径产生 `explicit`；`explicit` 仍只由 WebUI 权限档写入。
- **未改 `src/agent.js` 的 permission 取值顺序**（`cfg.permission ?? permission.mode`）：
  worker 通过传入「已降级的生效值」修正自己的账本，其它入口口径不变。
- 左栏工作空间是**镜像控件**：顶栏 `#wsSel` 仍是唯一真实状态源，左栏只回写并派发 `change`。
- 左栏会话列表**只在 `refreshSessions()` 时刷新**（与既有下拉同一数据源），没有新增轮询；
  未做虚拟滚动。
- 本版未改 `src/providers/**`、`src/session.js`、`presets/**`、`desktop/**`（版本号除外）、
  `ide/**`、`scripts/ui-shot.mjs`。

## v0.6.23（2026-10-21）— Windows 文件锁争用硬化 + 消息时间戳统一

> 本版两件事：① **Windows 锁/重命名争用硬化**（§3.86）——把 NTFS delete-pending 与杀软/索引器
> 造成的 `EACCES`/`EPERM`/`EBUSY` 从「永久失败」改判为「争用」，给独立的有界退避预算；
> ② **消息 `ts` 统一到会话层**（§3.87）——CLI / REPL / 调度 / Web 共用唯一写入口
> `appendMessages()`，只补缺失的 `ts`、已有值原样保留。细节见
> `docs/internal/AUDIT-v0.6.1-第三方报告登记.md` **§3.86 / §3.87**。

### 一、§3.86 Windows 锁/重命名争用硬化（`src/atomic-write.js`）

**证据**：v0.6.21 发布时 CI Windows 腿的 BUG-068（8 个子进程并发 `saveTaskStateMerge`）
出现 7/8、6/8，`rerun` 换运气才绿；macOS/Linux 万条×5 轮、64 进程×5 轮 0 丢。
§3.85 已把测试侧改成「判提交」并能把 `{ok:false,error}` 带出来，**产品侧仍把瞬时拒绝当永久失败**。

**修法**：

- `tryAcquire` 返回结构化 `{ok,code,error}`；`EEXIST` **以及** `EACCES`/`EPERM`/`EBUSY` 都算争用，
  其余错误（路径非法等）仍直接抛。
- 两条等待路径**分开**：`EEXIST` 保持既有 `timeoutMs=5s` / `staleMs=4s` 与陈旧锁回收；
  瞬时拒绝单独 **2s 预算：首次 5ms、每次 ×2、封顶 100ms**（同步 `Atomics.wait` / 异步
  `sleepAsync` 同一判据；异步 `pollMs` 由固定 25ms 改为同样的指数退避）。
- `atomicWriteFileSync` 的 `writeFileSync(tmp)` + `renameSync(tmp,target)` **共享同一份 2s
  deadline**（避免两段各等 2s），只对这三个 errno 重试；耗尽后**原样 rethrow 原始 errno**
  （保留 path，不折成「锁超时」、不 `catch{}` 吞），并清理 `.tmp`。
- 成功路径零开销、返回值形状与合并语义不变（`{ok:true,error:null}`）。

**测试与变异**：`test/smoke.js` 新增 §156（真实子进程持锁 300ms 的 EEXIST 等待；fs 门面注入
`openSync` `EACCES`×3 / `EPERM`×2 含异步路径后成功；持续 `EACCES` 约 2s 耗尽返回含原始
errno 的 `{ok:false}`；`rename` `EPERM`×2 后成功、持续 `EPERM` 抛原始 errno 且目标保持旧值、
不留 `.tmp`；`writeFileSync(tmp)` `EACCES`×2 后成功）。新增
`test/mutate/batch47-lock-retry.mjs` **9/9 全中**；变异总数 **388 → 397**。

### 二、§3.87 消息 `ts` 统一到会话层（`src/session.js`）

- 新增 `stampMessageTs(messages, now)`，在唯一公共写入口 `appendMessages()` 内调用：
  **只补缺少 `ts` 的消息**（ISO 字符串），已有 `ts` 原样保留——CLI / REPL / 调度 / Web 从此
  走同一个补齐点。
- **幂等**：同一对象重复写入、自动压缩 `rewriteSession` 整文件重写都不刷新时间；
  补齐是就地写回同一批消息对象，内存数组也带上 `ts`，压缩重写不会把刚写下的时间冲掉。
- **兼容**：读取路径（`loadSession` / `/api/session`）完全不动；旧消息没有 `ts` 就返回
  `null`，**不补、不推测、不用文件 mtime 冒充，也不批量改写旧文件**。
- **去重**：删除 `src/web/server.js` 里的 `stampMessageTs`；Web 用户消息与回合新增消息都只调
  `appendMessages`，两处落盘不再有第二套时间来源。`docs/CONFIG.md` 同步口径。

**测试与变异**：`test/smoke.js` 新增 §157（写入即补合法 ISO `ts`；已有 `ts` 不覆盖、重复写入
与 `rewriteSession` 后均不变；旧会话经真实 `/api/session` 读取返回 `null` 且文件 mtime 未变；
`server.js` 不得自建第二份实现、Web 两处落盘必须走 `appendMessages`；非法 `ts` 读取不崩）。
新增 `test/mutate/batch48-ts.mjs` **10/10 全中**；变异总数 **397 → 407**。

### 三、验证

- `npm run typecheck` → **0**；`npm run typecheck:strict` → **0 / 基线 0**
- `node test/smoke.js` 单独跑 → 全通过（含新增 §156 / §157）
- `node test/e2e-local.js` → 17 项；`node test/e2e-web.js` → 24 项；
  `node test/e2e-schedule.js` → 11 项；`node test/api-contracts.js` → 8 项
- `pack-ctx-privesc` / `ledger-source` / `model-names` / `memory-recovery` / `ui-sessions` → 全通过
- `node test/mutate/selfcheck.mjs` → 自检通过；`npm run bench` → 5 套基准全通过
- `node test/mutate/run.mjs` → **36/36 批、407/407 条全中、0 逃逸**
- `node scripts/doc-lint.mjs` → 全通过；`node src/cli.js diagnose` → 报告正常、密钥脱敏
- 发布提交只含五个发布文件；`git diff --name-only <门禁SHA>..<tagSHA> -- src test` → **0 行**

### 四、已知边界（逐条如实登记）

- **未在真实 Windows 机器上验证**：本机（macOS）只能按 Node fs 行为注入 errno 复现；
  Windows CI 是第一次真实证据，注入无法复现 NTFS delete-pending 的具体时序。
- `releaseLock` 的 `unlinkSync` 仍是 **best-effort**（`catch {}`）：若 unlink 被拒且持有者 pid
  还活着，下一个写方会等到 5s 超时（持有者退出后可立刻回收）。
- `mkdirSync(dir)` 的 `EACCES`/`EPERM` **不重试**（父目录 ACL 是永久错误，不是瞬时争用）；
  锁文件 `writeSync` 失败也不重试。
- Windows 上把目标路径占成**目录**时 `rename` 也可能报 `EPERM`，这类**永久**错误同样会先等
  2s 才报出（无法与杀软瞬时占用区分）。
- **未回填旧会话 `ts`**：旧会话在界面上仍不显示时间，直到该会话产生新消息。
- `rewriteSession` **不为压缩生成的合成摘要补 `ts`**：摘要没有真实发生时间；已有 `ts` 由内存
  对象原样带入，缺失的仍保持缺失。
- **前端本轮未改**（`src/web/app.js` / `index.html`）：`msgTimeText()` 的缺失/非法口径 §3.84 已实现。

## v0.6.22（2026-10-21）— 会话分组/消息时间戳 + CI 断言确定性

> 本版两件事：① **会话分组 + 消息时间戳**（§3.84）——按「只增字段、不新增面板、不改布局」
> 的小步做法，把会话列表按本地时间分「今天/昨天/本周/更早」，并给 Web 新落盘的消息加 `ts`；
> ② **CI 不可判定断言**（§3.85）——v0.6.21 发布时 Windows 首跑红、`rerun` 才绿的
> BUG-068 并发 merge 写断言，改成「等全部写入提交后再断言终态」，判提交而不判中间态。
> 细节见 `docs/internal/AUDIT-v0.6.1-第三方报告登记.md` **§3.84 / §3.85**。

### 一、§3.84 会话列表按 updatedAt 分组 + 消息时间戳

**后端（只增字段，既有字段语义不变）**

- `GET /api/sessions` 每项在既有 `file` / `mtime` / `label` 之外**只增**三个字段：
  `updatedAt`（文件 mtime 的 ISO 字符串）、`messageCount`（JSONL 里合法 `role` 的行数，坏行跳过）、
  `title`（复用既有文件名标题：自动标题 / 手工重命名都落在文件名上）。
- `GET /api/session?file=` 每条消息**只增** `ts`：旧会话没有 `ts` → **`null`**；
  `role` / `content` 等既有字段的值与语义不变；**不用文件 mtime 冒充消息时间**。
- **半截 JSONL 跳坏行不 500**：末尾未写完的行、损坏的行只跳过，不影响其余消息。
- 新消息在 **Web 服务端落盘时**写 ISO `ts`（`stampMessageTs()`：只为缺 ts 的新增消息补，
  已有 ts 原样保留；压缩重写不冲掉历史时间）。未改 `src/session.js`、`src/agent.js`。

**前端（只加展示，不动布局）**

- `groupSessionsByUpdatedAt()` / `sessionGroupKey()` 纯函数：按**本地 00:00 边界**分
  「今天 / 昨天 / 本周（本地周一 00:00 起）/ 更早」，「现在」可注入（测试固定 now，不跨午夜抖动）；
  旧接口的 `mtime`（毫秒）也能分组。
- 落点：既有顶栏「历史会话」下拉用原生 `<optgroup label="今天|昨天|本周|更早">`；既有
  「会话管理」弹层 `#sessList` 用 `.sess-group` 小号次要文本（`--dim`）显示同样四组。
- **分组只算一次**：只在 `refreshSessions()` 里算并缓存，渲染不重算，**没有新增 `setInterval`**。
- 消息显示小号时间：同日 `14:32`、跨天 `10-19 14:32`；`ts` 缺失/非法返回空串，
  `addUser` / `newAiMsg` **不建时间节点**——不出现 `Invalid Date` / `undefined`。

**测试与变异**

- 新增 `test/ui-sessions.js`（5 组）：分组边界（固定 now）/ API 三字段 + 旧会话（无 ts、
  半截 JSONL）不报错 / 真实 `addUser`·`newAiMsg` 源码渲染（有 ts 显示、无 ts 不显示）/
  标题文案与顺序 / 分组只算一次 + 无 `setInterval`。已接入 `test/run-all.mjs` 与 CI（**仅 Linux 腿**）。
- 新增 `test/mutate/batch46-sessions.mjs`：**12/12 全中**。变异总数 **376 → 388**
  （34 批 / 388 条，`test/mutate/README.md` 计数行已改，`doc-lint` 通过）。

### 二、§3.85 CI 不可判定断言：BUG-068 并发 merge 写改成「判提交」

**现象**：v0.6.21 发布时 CI 第 1 次尝试只有 **windows 腿**红在 `test/smoke.js` 的 BUG-068
并发 merge 写检查点（终态 6/8），`rerun-failed-jobs` 后第 2 次五腿全绿，产品代码未改；
历史同类红还有 7/8、6/8 各一次，其余四腿同期全绿。

**根因（时序）**：不是「父进程读早了」——子进程走同步合并写（`writeFileSync(tmp)` +
`renameSync`，都在 `exit` 之前返回）。不可判定的是**失败被抹平**：旧写法把子进程
`saveTaskStateMerge()` 的返回值丢进 `stdio: 'ignore'`，只用「进程退了没有」当完成信号；
而这一步在 Windows 上偶发返回 `{ ok: false }`（最可能是 `s1.json.lock` 处于 NTFS
delete-pending 时 `openSync(…, 'wx')` 被拒 EACCES/EPERM，或杀软扫描刚写的 `.tmp` 时
`rename` 被拒），子进程**照常 exit 0**，父进程只看到条数少 1–2。

**改成什么（三条都不看时序）**：

1. **发令栅栏**：8 个子进程先 `READY` 报到，父进程收齐 8 个才 `stdin.end('go\n')`——
   8 个写**必然重叠**；没报到就退出的立刻带 stderr 报错，而不是静默少一条。
2. **判提交，不判退出**：子进程把 `{ ok, error, seen, hasOwn }` 从 stdout 交回，父进程等
   `'close'`（管道读空）后逐条核对；任何一次合并 `ok !== true` 就用它自己的 OS 错误文案失败。
3. **终态集合判等**：`artifacts` 排序后必须**恰好等于** 8 个预期标记（不再是 `length === 8`），
   且每个子进程自报「提交后自己的标记仍在」——锁内合并不得丢**已提交**项。

**没有做的事**：没有放宽成 `≥6`、没有加重试、没有改 `src/**`（含 `src/atomic-write.js`）。
Windows 上「锁获取遇到 EACCES/EPERM 应算争用而不是失败」是产品侧硬化项，按约束未动；
若那条腿再红，新断言会把 errno 原文打进 CI 注解，可据此立项，不再靠 rerun 猜。

### 三、验证

- `npm run typecheck` → 0；`npm run typecheck:strict` → 0 / 基线 0
- `node test/smoke.js` 单独连跑 **2 次** → 均全通过（§3.85：不再出现 6/8 / 7/8；开发期另跑过 3 次）
- `e2e-local` 17 项 / `e2e-web` 24 项 / `e2e-schedule` 11 项 / `api-contracts` 8 项 → 全通过
- `pack-ctx-privesc` / `ledger-source` / `model-names` / `memory-recovery` / `ui-sessions` → 全通过
- `mutate/selfcheck` 通过；`npm run bench` 5 套基准 0 失败
- `node test/mutate/run.mjs` → **34/34 批、388/388 条全中、0 逃逸**
- `doc-lint` 通过（变异总数 388）；`diagnose` 报告正常、密钥脱敏

### 四、已知边界

- **当前没有左栏**：v0.6.19 的三栏骨架已在 v0.6.20 整体回滚（§3.79），本版未重排 `.app`，
  分组只落在**既有**的「历史会话」下拉与**既有**的「会话管理」列表，没有新建面板/左栏。
- **CLI / REPL / 调度写入的消息暂无 `ts`**：本版只有 **Web 服务端落盘**会写 `ts`，
  `src/session.js` 未动。因此**旧会话**与**非 Web 会话**接口返回 `ts: null`、前端**不显示时间**
  ——这是「缺失不建节点」的正确行为。要覆盖所有入口需在 `src/session.js` 的 `appendMessages`
  统一补 ts（不在本版改动面）。
- `updatedAt` 取会话文件 mtime（ISO），不是「最后一条消息的 ts」；手工 `touch` 会改变分组。
  分组按本地时区计算，「本周」从本地周一 00:00 起算。
- 组标题不可点击、不可折叠（原生 `<optgroup>` 行为）；`messageCount` 只计合法 `role` 的行。
- 本版未改 `src/providers/**`、`src/agent.js`、`src/session.js`、`presets/**`、`desktop/**`
  （除版本号）、`ide/**`；未改 `.app` 网格、顶栏、右栏、`#sessSheet`、主题变量或字号阶。

## v0.6.21（2026-10-19）— 界面重排（三步走，每步截图验证）

> v0.6.19 的界面重排在真机翻车、v0.6.20 已逐字节回滚到 v0.6.18。本版按「小步、每步先出
> Electron 截图、经负责人过目」重新上线界面重排：① 顶栏补当前会话面包屑、会话设置补预设
> 来源；② 右栏改成轨迹/子Agent/任务/仪表盘四标签页；③ 只做视觉细节（对比度、1000px 顶栏、
> seg 标签、会话设置间距）。**所有既有入口保留**，右栏面板节点原样搬迁、id 保留、handler
> 未重写。细节与截图见 `docs/internal/AUDIT-v0.6.1-第三方报告登记.md` **§3.81 / §3.82 / §3.83**。

### 一、三步改动（每步独立提交，先截图后进入下一步）

**步骤 1（§3.81）顶栏 crumb + 会话设置预设来源 + 截图工具 `--open`**

- 顶栏 logo 后新增 `#crumbWs › #crumbSession`（工作空间 › 当前会话），复用 `.badge`，
  不新增 CSS 骨架；`renderCrumb()` 只读 `currentWorkspaceName` / `sessionsCache` /
  `currentSession`，不新增后端字段，在 `refreshSessions()` / `refreshWsSel()` /
  `loadSession()` / 新对话后刷新。
- **既有入口全部保留**：工作空间 / 历史会话 / 会话管理 / 任务 / 新对话 / 主题 / 费用一个未删。
  模型 / 预设 / 权限本来就在 `#sessSheet`（v0.6.18 起），本步未搬 DOM、未重写 change handler。
- `#sessSheet` 新增 `#ssPresetSrc`：显示「当前：… · 来源：你的选择 · 仅下一轮」。
- `scripts/ui-shot.mjs` 新增 `--open <css-selector>`（`#sessSheet` 退回点击
  `#sessSettingsBtn`）与每次运行额外输出 `sheet.png`，并校验弹层三个选择器可见。
- `smoke §153` + `batch43-header-sheet`（10 条）钉住「入口不回归 / 弹层可开 / `--open` 有效」。

**步骤 2（§3.82）右栏四个标签页：轨迹 / 子Agent / 任务 / 仪表盘**

- `#runPanel` 内：`rp-head` → `rp-top`（会话配置 + 本轮六项）→ `rp-tabs`（`#tabTrace` /
  `#tabSub` / `#tabTasks` / `#tabDash`，均 `role="tabpanel"`）→ `rp-foot`；默认轨迹。
- **`#trajPanel` / `#subPanel` / `#tasksPanel` / `#dashPanel` 节点原样搬迁、id 保留、
  handler 未重写**：`#tjList` / `#sbList` / `#tpList` / `#kpiToday` / `#trendChart` 等子节点
  全在，`updateTasksPanel()` / `renderDashboard()` / `openTraj()` / `renderSubPanel()` 的
  数据逻辑与调用点未改。
- 新增 `railTabDisplay(tab)` 纯函数与 `setRailTab(tab)`：只改 `display` / `.on` /
  `aria-selected`，不重建节点；未知标签回退轨迹。`syncPanelLayout()` 不再用
  `traj-open/sub-open/tasks-open/dash-open` 推正文。
- 顶栏「任务」、费用徽标、左栏 🧭 / 🤖 改为 `activateRailTab()` = 切标签 + 开右栏；关闭仍用
  「收起」/ ✕。窄屏仍是顶栏「运行」抽屉，内容同一套标签。
- `smoke §154` + `batch44-run-tabs`（10 条）。

**步骤 3（§3.83）视觉细节四条**

- **对比度**：28 个承载信息的选择器 `color:var(--faint)` → `var(--dim)`（时间戳、来源、计数、
  说明等）；`--faint` / `--dim` token 本身未改。暗色：bg 4.92→8.54、bg2 4.64→8.06、
  panel 3.76→6.53、bg3 3.26→5.67；亮色最小 4.21→6.73，修后均达 WCAG AA。
- **顶栏 1000px 裁切修复**：新增 `header .hdr-right`（`display:flex;flex:1 1 auto;
  min-width:0;overflow-x:auto`、4px 滚动条），费用 / 搜索 / 历史会话 / 任务 / ✎ / 新对话
  收进容器；`#wsSel` 130→110px、`#crumb` 180→120px；新增 `@media (max-width:1100px)`
  收窄间距并隐藏 `#envBadge`。实测 `#sessions` 从视口外 **1055–1153px** 变为视口内
  **886–984px**。
- **右栏标签 `.seg` 化**：`.rp-tabs` 外框 bg3 + 3px padding + 9px 圆角；内按钮 26px / 透明底 /
  6px 圆角；选中 panel 底 + text 字 + 600。只加类与 CSS，`app.js` 未改。
- **会话设置弹层间距圆角**：宽 410→400，head/body padding 10/12→11/13，field 标题下间距
  4→5，effective 外边距 12/8→13/11，foot 8/12→9/13。
- `smoke §155` + `batch45-visual`（14 条）。

### 二、v0.6.19 的翻车与处置

- v0.6.19 一次性合入约 3,000 行前端改动（设计稿 CSS 整段追加、三栏骨架与旧样式叠加、面板
  默认态统一接管），真机表现为界面凌乱、菜单/设置消失、按钮失灵、主按钮亮色硬编码，而
  `smoke` 字符串断言与桩 DOM 测试**全绿**。
- v0.6.20 处置：`src/web/index.html` / `src/web/app.js` 逐字节回滚到 v0.6.18，并移除断言被
  回滚骨架的 `smoke §153`、`test/ui-p2.js`、`batch43-ui-shell`、`batch42-ui-p2`。
- 同时新增 `scripts/ui-shot.mjs`（真实 Electron `capturePage()`），并在 `docs/DEVELOPER.md §六`
  立下硬纪律：**UI 改动必须先截图、经负责人过目再提交**；字符串断言不能当界面可用的证据。
  本版三步每一步都先出 wide / 1000px 截图再进入下一步。

### 三、变异与测试

- 新增 `batch43-header-sheet`（10）、`batch44-run-tabs`（10）、`batch45-visual`（14），
  变异总数 **362 → 376**（共 **33 批 / 376 条**，全中，0 逃逸）。
- `smoke` 重新启用 §153（回滚时删除的节号），并新增 §154 / §155。

### 四、已知边界（如实登记）

- 设计稿里**未做**：会话分组 / 副标题、轮次时间戳 / 权限 chip、折叠动画、toast、
  **980px 图标化侧栏**（现为 **<880px 抽屉**）、「更多 ▾」下拉。
- **1000px 下「任务 / ✎ / 新对话」仍需横向滚动**才能触达（历史会话已在视口内），本步只修
  任务书点名的裁切，未搬下拉菜单。
- `--faint → --dim` **只改承载信息的用法**（28 个选择器）；纯装饰文字仍保留 `--faint`。
- **动态运行文案仍中文**：运行阶段 / 任务状态等文案未接 i18n；`src/web/i18n.js` 仍未被引用。
- `#envBadge` 在 ≤1100px 隐藏；`#wsSel` / `#crumb` 限宽只影响视觉宽度（完整名称在 `title`）。
- 未改 `.app` 网格、顶栏高度、`#runPanel` 宽度、`body.run-open` 推开量、主题变量、字号阶；
  未引设计稿样式表。

## v0.6.20（2026-10-19）— 紧急回滚界面重排，恢复 v0.6.18 可用 UI

> **紧急 hotfix**：v0.6.19 的界面骨架重排（§3.78）在真机翻车——界面凌乱、菜单/设置消失、
> 按钮失灵。按既定决策把 `src/web/index.html` / `src/web/app.js` **逐字节回滚到 v0.6.18**
> （`git diff v0.6.18 -- src/web/index.html src/web/app.js` 为空），这是唯一可靠的恢复手段；
> 与 UI 无关的改进全部保留。移除断言被回滚骨架/交互的 `§153`、`test/ui-p2.js`、
> `batch43-ui-shell`，以及只跑 ui-p2、锚点已不存在的 `batch42-ui-p2`；变异 **369 → 342 条
> （32 → 30 批）**。真机现象、根因（约 3,000 行前端改动 + 无视觉验证 + 设计稿 CSS 整段覆盖）
> 与重新上线前置条件见 `docs/internal/AUDIT-v0.6.1-第三方报告登记.md` **§3.79**。

### 一、回滚（§3.79）

- `git checkout v0.6.18 -- src/web/index.html src/web/app.js`：顶栏 / 侧栏 / 右栏 / 底部
  回到 v0.6.18 的已知可用结构；`diff` 为空（逐字节恢复）。
- 随回滚下线：§3.78 三栏骨架与右栏四标签页、§3.77 设置三列 / 六类危险操作二次确认 /
  dialog 无障碍 / 语言选择（`src/web/i18n.js` 文件保留但**不再被引用**）。
- v0.6.19 的「id 与 handler 保留」没有救回现场：id 在、节点搬家后默认态与 CSS 级联变了，
  字符串断言全绿而真机整页不可用——这条教训写进 §3.79。

### 二、移除失效的 UI 断言与批次

- `test/smoke.js`：删除 **§153**（界面骨架整节，含设计稿 CSS 逐值/对比度断言）。
- 删除 `test/ui-p2.js`（P2 只测回滚后的 `app.js`，已不可测），并从 `test/run-all.mjs` 与
  `.github/workflows/ci.yml` 移除注册。
- 删除 `test/mutate/batch43-ui-shell.mjs`（12 条，锚定新骨架）。
- 连带删除 `test/mutate/batch42-ui-p2.mjs`（15 条）：每条都锚定回滚后**已不存在**的 P2 代码、
  且只跑 `test/ui-p2.js`，保留必然「变异点未找到」。
- `test/mutate/README.md` 计数按 `node scripts/doc-lint.mjs` 实测：**342**。

### 三、保留（与 UI 无关）

- `src/web/i18n.js`：**暂不引用**，作为后续重建的资产保留（zh/en 同键，零依赖）。
- `src/web/server.js` 的 `/api/state.defaults`：**纯新增只读字段**，不参与判定、不写盘，
  向后兼容；前端当前不消费它。
- 端口治理（`listen(0)` 运行时端口 + `doc-lint ⑨` 守卫）、本地引擎内存不足自动恢复（§3.74）、
  变异跨 worktree 全局锁（§3.75）、调度熔断测试进程内确定性驱动等，一行未动。

### 四、重新上线的前置条件（硬要求）

- **必须用 Electron 截图验证再上线**：真实 Electron 窗口，覆盖 **≥1280 / 1000 / 880** 三档宽度、
  暗/亮两主题，逐页打开顶栏/侧栏/右栏四标签/会话设置/危险确认/空态，截图随 PR 与发布说明存档；
  截图不通过不得发布。
- **字符串断言不能代替渲染验证**：`smoke` 是回归底线，不是 UI 可用的证据。
- 重建时不要整段覆盖设计稿 CSS：`header` 只留一处基准定义、主按钮只用主题令牌、
  面板默认态由单一函数决定，初始化失败要回退到可用布局而不是「全部隐藏」。

### 五、新增 Electron 截图工具（§3.80）

- 新增 `scripts/ui-shot.mjs`：起真实 `src/cli.js web`（临时 `MINGDAO_HOME` + token），用真实
  Electron 加载页面并 `capturePage()` 输出 `home/settings/palette/session` 四张 PNG；支持
  `--viewport wide|mid|narrow`（1440/1000/880）、`--theme dark|light`、`--mobile`、`--out`，
  服务/参数/Electron/页面报错/截图失败分别以非 0 退出。
- `docs/DEVELOPER.md` 新增 §六：**UI 改动必须先用 `node scripts/ui-shot.mjs` 截图自查**，
  至少覆盖三档宽度与暗/亮两主题，截图不对不提交。
- 本版起 UI 改动必须先跑 `node scripts/ui-shot.mjs` 截图自查（工具见 `docs/DEVELOPER.md §六`）。

### 六、验证

- `npm run typecheck` 0；`node test/smoke.js`（单独跑）**156 组断言全通过**；
  `e2e-local` 17 项 / `e2e-web` 24 项 / `e2e-schedule` 11 项 / `api-contracts` 8 项全部通过。
- `node test/mutate/run.mjs --allow-dirty`：**30/30 批、342/342 条全中、0 逃逸**
  （跑前 `pgrep -f "test/mutate"` 为空，全局锁正常获取/释放）。
- `node scripts/doc-lint.mjs` 全通过（⑥ 实际 342 = README 342；⑨ 固定端口 0 处）。
- 回滚提交与发布提交分离：发布提交只含 CHANGELOG / RELEASE-NOTES / `package.json` /
  `package-lock.json` / `desktop/package.json` 五个文件；`git diff --name-only <门禁SHA>..<tagSHA>
  -- src test` 为空。

## v0.6.19（2026-10-18）— 界面骨架照设计稿重排 + UI P2 收口 + 测试端口全部动态化

> 补丁版，三件事：① **界面骨架照设计稿重排**（§3.78）——三栏 `.app`（264 / 1fr / 300、48px 顶栏），
> 顶栏只留 brand / 面包屑 / 草稿徽标 / `⌘K` / 设置；侧栏会话 / 工作空间 / 新对话 / 搜索；底部
> `#runStrip` 六项 + `#composer` + `#statusBar`；右栏 `#runPanel` 四标签页（轨迹 / 子Agent / 任务 /
> 仪表盘），**原 5 个并列面板全部搬进右栏且 id 与 handler 保留**；设计稿布局/组件 CSS 原样搬运
> （约 760 行，只做颜色变量映射 + 9 个新增变量照抄）；`--faint → --dim` 61 条规则（对比度
> 3.26/3.76 → 5.67/6.53）；`§153` **从设计稿解析 59 个选择器**逐条比对。② **UI P2**（§3.77）——
> 设置项三列（默认 / 当前 / 影响，默认值由 `/api/state.defaults` 透出）、六类危险操作二次确认
> （初始焦点在取消、回车不确认、Esc 取消）、无障碍（`role=dialog` / `aria-modal` / 焦点陷阱 /
> Esc 回焦 / `aria-live` 节流 / 图标 `aria-label`）、i18n（`src/web/i18n.js`，zh/en **109 键同键**，
> 缺失回退 zh）。③ **固定端口治理**（§3.76）——测试中 **8 个写死监听端口全部改 `listen(0)`**
> 运行时端口（含 §145 两次 `listen(0)` 且断言端口不同）、`e2e-web` 的 `40000+random` 改
> `freePort()`；`doc-lint ⑨` 守卫拦 `listen(4xxxx/5xxxx)` 字面量。变异验证 **32 批 369 条全中**
> （原 357 + batch42 的 15 + batch43 的 12；计数由 `scripts/doc-lint.mjs` ⑥ 守卫）。

### 一、界面骨架照设计稿重排（§3.78）

**骨架**：`.app` = `264px minmax(0,1fr) 300px`、行 `48px minmax(0,1fr) auto`、areas
`"top top top" / "side main run" / "side foot run"`，与设计稿逐字一致。顶栏只留
**brand / 面包屑（`#crumbWs › #crumbSession`）/ 草稿徽标 / `⌘K` / 设置**；`#modelSel`、`#presetSel`、
`#permSel` 只在**会话设置弹层** `#sessSheet` 里；工作空间、搜索、会话列表、新对话、环境徽标、
成本徽标、会话管理、主题切换移入侧栏。**底部合并成一条区**：`#runStrip`（六项 `data-k` + 上下文
`.bar#rsCtxBar` + 停止）+ `#composer`（附件 / 输入 / 当前值胶囊 / 发送）+ `#hint` + `#statusBar`。

**右栏四标签页**：`.runpanel` 头部（运行状态 + 本轮 + 收起）→ 会话配置 `.kv` → 本轮数据
`.metrics`（六项 `data-rk`）→ `#rpTabs .seg` 四页；原 `#trajPanel` / `#subPanel` / `#tasksPanel` /
`#dashPanel` 全部搬入且 **id 保留**，`#trajRailBtn` / `#subRailBtn` / `#subBadge` / `#tasksBtn` 变成
标签按钮/徽章；handler（`openTraj()` / `renderSubPanel()` / `updateTasksPanel()` /
`renderDashboard()`）**未重写**，显隐统一由 `railPanelDisplay()` + `syncPanelLayout()` 控制
（同一时刻只显示一页）。

**CSS 原样搬运**：设计稿 `<style>` 的布局/组件规则体约 **760 行**直接进 `src/web/index.html`
（新增 §3.78 样式块），只做颜色令牌映射（14 个）；设计稿有、既有变量没有的 **9 个新增变量照抄数值**
（`--line-strong`、`--ok`、`--tint-warn/err/ok`、`--sh-panel/overlay`、`--scroll/hover`、`--on-accent`、
`--btn-primary-*`）。class 名与设计稿一致。

**可访问性对比度**：承载信息的次要文本 `--faint → --dim` 共 **61 条规则 + 2 处行内 style**，
`--panel` 上 3.76:1 → 6.53:1、`--bg3` 上 3.26:1 → 5.67:1；纯装饰（分隔符/三角/禁用占位）仍用
`--faint`，令牌原值未动。设计稿的 `--t3` 用法是**唯一有意偏离**，已在 CSS 就地注明。

**断点**：≥1180 三栏；900–1180 右栏为覆盖式抽屉（`body.run-drawer`）；<900 侧栏为抽屉
（`body.side-drawer`，顶栏 `#sideToggle`），Esc 分层关闭（先侧栏再右栏）；宽屏收起右栏时
`body.rail-collapsed` 把第 3 列归零。

**断言**：`test/smoke.js` 新增 **§153**（①顶栏不含模型/预设/权限等 10 个控件；②右栏四标签 +
原面板 id + `railPanelDisplay` 行为 + handler 仍查原 id；③侧栏五件套 + `renderSessionNav` 复用
`sessionsCache`；④底部 composer 胶囊 + 状态条六项；⑤1280/1000/880 断点类名；⑥**从设计稿解析**
颜色映射/新增变量/字号间距圆角/**59 个选择器**逐声明比对；⑦对比度现算 ≥4.5:1）。新建
`batch43-ui-shell.mjs`：**12/12 全中**。

### 二、UI P2：设置三列 / 危险操作二次确认 / 无障碍 / i18n（§3.77）

- **设置三列**：每个可改项在控件下渲染 `默认 / 当前 / 影响`（`.cfg-cols[data-cols]`）。默认值来自
  `src/config.js` 内置默认表，经 `GET /api/state` 新增的**只读** `defaults` 透出（不参与判定、
  不写盘），前端有同值兜底 `SETTING_DEFAULTS_FALLBACK`；影响文案在 `SETTING_IMPACT`，英文在
  `i18n.js` 的 `impact.*`。
- **六类危险操作**：删除工作空间 / 删除会话 / 清空记忆 / 恢复默认配置 / 切 `permission=auto` /
  关闭沙箱，统一走 `runDanger()`（**先 await confirm，取消直接返回、绝不 execute**）；`#dangerDialog`
  说明后果，初始焦点在「取消」，**回车不确认**，Esc 取消，确认按钮 `type=button`。
- **无障碍**：`installDialog()` 统一 `role=dialog` + `aria-modal` + `aria-label`、Tab/Shift+Tab
  焦点陷阱、Esc 关闭、关闭后焦点归还触发元素（⌘K / 会话设置 / 危险确认三个弹层已接入）；
  状态条/轨迹/子Agent 行 `aria-live="polite"`，另有节流的 `#a11yLive`；图标按钮补 `aria-label`。
- **i18n**：`src/web/i18n.js` 零依赖，zh/en **109 键同键**；默认跟随 `navigator.language`，
  `localStorage['mingdao-lang']` 可覆盖，设置 › 外观可选语言；缺失回退 zh，zh 也没有返回空串。
  只抽静态 UI 文案，不翻译日志/错误原文。
- **断言**：`test/ui-p2.js` 6 项（三列数据源/影响非空、六类危险操作取消不执行/确认才执行、
  dialog 语义与焦点陷阱/回焦/aria-live/对比度、i18n 同键与回退、语言持久化、`defaults` 同口径）；
  `batch42-ui-p2.mjs` **15/15 全中**。

### 三、测试固定端口 → `listen(0)` 运行时端口（§3.76）

全仓 `test/**` 扫描出 **8 个写死的监听端口值、20 处代码引用**：`smoke.js` §34 / §116 / §123 /
§144 / §145（两个实例）/ §146 / §148，`api-contracts.js` 启动端口，`e2e-web.js` 的
`40000 + random * 20000`。全部改为 `port: 0` 后取 `srv.address().port`；`e2e-web` 复用既有
`freePort()` 并从子进程就绪日志解析实际端口；§145 两次 `listen(0)` 并断言
`base145b !== base145a`（语义是"两个不同端口"，不是两个特定数字）。未改任何断言语义。

**结构守卫**：`scripts/doc-lint.mjs` 新增 ⑨——扫描 `test/**/*.js|*.mjs`（排除
`test/mutate/.generated/`），先抹块注释再按行剔行注释（`://` 不误伤），命中
`/\blisten\(\s*([45]\d{4})\b/` 即失败；`listen(0)`、`listen(port)`、`freePort()` 均不误报。

**验证**：smoke 连跑多次 **0 `EADDRINUSE`**；`e2e-local` 17 / `e2e-web` 24 / `e2e-schedule` 11 /
`api-contracts` 8 全部通过；全量变异 **32 批 / 369 条全中、0 逃逸**。

## v0.6.18（2026-10-18）— 本地内存不足自动降级一次 + 轨迹收纳 + 变异跨 worktree 互斥

> 补丁版，四件事：① **本地引擎内存/显存不足自动恢复**——`isMemoryPressureError()` 单一判据
> （507 / `insufficient memory` / `memory_refusal` / `allocator wall` / `shed-caches` / OOM 词边界），
> **仅本地端点**压缩上下文（×0.6，下限 4k）+ 输出 ×0.5 + 强制并发 1，**只重试一次**；二次失败把
> 具体数值与建议一并抛出（§3.74）；② **轨迹/子 Agent 收纳**——宽屏进右栏「轨迹」「子Agent」
> 可折叠区，<1180px 落到对话流末尾 `#traceDock`，对话流每轮只留一行摘要（§3.73）；③ **变异跨
> worktree 互斥**——全局锁 `os.tmpdir()/mingdao-mutate.lock/`，陈旧判据「pid 不在 **且**
> mtime>15min」双条件，接管用 `.takeover` 令牌 + rename（§3.75）；④ **更新未验证来源签名提示
> 精简为两行**（§3.72）。变异验证 **30 批 342 条全中**（原 323 + batch40 的 11 + batch41 的 8；
> 计数由 `scripts/doc-lint.mjs` ⑥ 守卫）。

### 一、本地引擎内存不足自动恢复（§3.74）

**判据单一**：`src/providers/openai-compatible.js` 的 `isMemoryPressureError()` 认 HTTP **507**、
`insufficient memory`、`memory_refusal`、`allocator wall`、
`engine shed its caches and stays up`、OOM（**词边界**，`room` / `zoom` 不误判）；
**不含** 400/401/429 与普通 5xx。`describeUpstreamError()` 新增 `recoverableByShrinking`，
**只对本地端点**为真（`isLocalBaseUrl` 或 `customModels.<名>.local`）；provider 的瞬态重试对内存
错误直接放行，避免 500+`insufficient memory` 被白重发两次。

**一次有界降级**（`src/agent.js`，`MAX_MEMORY_RETRIES = 1`）：命中后本回合 `contextBudget × 0.6`
（**下限 4096**——压到连系统提示都放不下就永远失败）、`maxOutputTokens × 0.5`，重试请求带
`localConcurrency: 1`（provider 复用既有 `acquireLocalSlot` 把并发压回 1）；第二次仍失败即如实
抛错，**不无限重试**。降级不额外消耗 `maxSteps` 的一步（否则 `maxSteps=1` 时根本没机会重试）。

**不掩盖**：界面/日志打 `♻ 因本地引擎内存不足，已压缩上下文（32,768 → ~19,660）…并重试一次
（串行化：并发上限 1）`；失败路径的文案带压缩前后数值、输出上限、`config.contextBudget` 建议值与
`--ctx-size` / q8 KV 建议；`done.note` 追加压缩前后数值与重试结果，`src/web/server.js` 把同一份
说明写进 `web-server.log`。

**自适应 clamp**：新增纯函数 `clampContextBudgetToEngine()`；预检读到引擎 `n_ctx` 且预算 >
`n_ctx × 0.8` 时，**发请求前**（创建 agent 时）clamp 并提示；没读到 `n_ctx` 时不猜、不 clamp。

**云端不变**：云 API 的 507 仍走既有路径（不重试），400/401/429 行为不变——上下文压缩改不了
远端容量，重试只会多烧一次请求。

**断言**：新套件 `test/memory-recovery.js`（5 项）接 `test/run-all.mjs` 与 CI（仅 Linux 腿），
桩引擎逐条覆盖：降级后成功 / 两次失败 / 云端 507 / clamp 与 0.8 比例 / 4xx 不变；
新建 `batch40-memory-recovery.mjs`（11 条变异）逐条抓回退。

### 二、轨迹与子 Agent 收纳（§3.73）

**对话流只留一行**：每轮正文末尾一行 `🧭 本轮 12 次工具调用 · 3 个子代理 · 1m42s ›`（复用既有
`.trace-row`，失败轮加 `has-fail`），不再把工具卡与子代理内联堆在正文之间；无工具且无子代理时
整行隐藏。

**宽屏进右栏**：`≥1180` 时「轨迹」「子Agent」两块在右栏，均可折叠；子代理行显示名称 · 轮次 ·
工具次数 · 最后进展 · 状态（运行中/完成/失败），运行中由既有 `progress.subagent` 快照实时更新，
**不新增轮询**。

**窄屏落末尾**：`<1180` 且右栏收起时，两块移到对话流末尾 `#traceDock`（`traceDockVisible()` 判定，
与 `layoutClassesFor()` 同一断点）；点摘要按钮定位该轮：窄屏滚到 dock、宽屏/抽屉已开则定位右栏。

**同一函数 / 同一数据源**：摘要与右栏都走 `traceRoundForMsg()` → `traceRoundView()`，只读
`msg._traj` 与会话子代理列表，不读 `runState`、不另算一套（§151 断言两处都调用同一函数）。

### 三、变异跨 worktree 互斥（§3.75）

**全局锁**：从「各 worktree 一把 `<worktree>/.generated/mutate.lock`」改为
`os.tmpdir()/mingdao-mutate.lock/`；`mkdirSync` 原子创建，锁内 `owner.json` 记
`pid` / `startedAt` / `cwd`（被变异的 worktree 根）/ `argv` / `host`。同 pid 重复获取幂等
（引用计数归零才真正释放）；批次子进程经 `MINGDAO_MUTATE_LOCK` 继承父进程的锁。

**严格两条件陈旧判据**：① 锁里的 pid 已不在；② 锁目录 mtime 已超过 **15 分钟**。两条**同时**
满足才判陈旧；只有 ① 时明确拒绝（"锁很新但 pid 已死"→ 不接管）；owner 还读不到（刚 `mkdir`、
尚未落盘）同样拒绝。接管不裸删：先拿 `.takeover` 令牌串行化，再把锁目录整体 `rename` 成唯一
tombstone 后重建。释放覆盖正常/异常/`SIGINT`/`SIGTERM`；`SIGKILL` 留给陈旧判据或
`check.mjs` 显式自愈兜底。

**错误信息**统一含 pid / cwd / 已运行秒数 / 锁目录，并给出手工解锁入口。
`selfcheck` **14/14**（原 8 + 新增 6，含今天踩的坑的回归：活锁但 mtime 很新、pid 已死 → 不接管；
两个 worktree 同时跑只有一个进入）；全量 **30/30 批次、342/342 条**。

### 四、更新提示精简为两行（§3.72）

桌面版 `warn-and-install`（无签名 + 默认档）的更新就绪弹窗正文由五句缩成两行：
`本次更新未验证来源签名（发布链路尚未接入签名）——已按默认策略安装。` /
`高安全场景可设 MINGDAO_REQUIRE_UPDATE_SIGNATURE=1 拒绝无签名更新；详情见日志与官网。`
标题与主句不变，`allowInstall` 仍为 `true`，**判据一行未动**；弹窗短了，日志反而更详细
（`logLine` 追加「完整说明」：为何放行、投毒不可区分、官网与 `docs/CODE-SIGNING.md §五`）。
`smoke` §135 补断言：用户可见文案 `title+message+detail` **≤220 字符**、正文 ≤2 行、四类关键串
必须在、日志行仍含完整说明。仍**每次更新提示一次**（没有"不再提示"配置）。

### 五、测试与文档

- 新增 `test/memory-recovery.js`（5 项）并接入 `test/run-all.mjs` 与 CI（仅 Linux 腿）。
- 新增 `batch40-memory-recovery.mjs`（11 条）、`batch41-ui-trace.mjs`（8 条）；`batch31 ①` 的
  `acquireLocalSlot` 锚点跟随新增的 `localConcurrency` 传参更新；`src/web/server.js` 的
  `note: [baseNote, zeroNote]…` 行保持原形，`batch33 ⑧` 无需改动。
- `test/mutate/README.md` / `FAILSAFE.md` 同步锁语义与计数；`node scripts/doc-lint.mjs` ⑥
  核对 **342** 条；`smoke` 补 §151 收纳断言与 §135 文案上限断言。

## v0.6.17（2026-10-18）— UI P1 八项 + 模型显示别名（界面看官方宣传名，请求仍用 API id）

> 功能版，两件事：① `docs/DESIGN-UI-v1.md` 的 **P1 八项**落地：工具调用时间线卡片、`⌘K` 命令面板、
> 快捷键表（`⌘/`）、右栏「本轮运行」、会话设置弹层、空态三步引导、设置分组 + 搜索、
> 明暗主题 + 窄屏断点（§3.70）；② 模型名称新增**显示别名** `config.modelLabels`：
> 官方宣传名（如 `DeepSeek-V4.1-Flash 1017`）只影响界面显示，**请求体 `model` 始终是 API id**
> （§3.69 后端 + §3.71 UI 接线）。顺带把 §145 的时序断言改为**负载自适应**（限频语义不变，
> 去掉限频的变异仍会失败）。逐条根因与取舍见
> `docs/internal/AUDIT-v0.6.1-第三方报告登记.md` §3.69–§3.71。
> 变异验证 **28 批 323 条全中**（数字由 `scripts/doc-lint.mjs` ⑥ 守卫）。

### 一、UI P1：工具时间线 / ⌘K / 快捷键表 / 右栏本轮运行 / 会话设置 / 空态 / 设置分组搜索 / 主题与断点（§3.70）

**工具调用时间线卡片**：同一轮工具调用聚合成**一张** `.toolcard`（头部「工具时间线 · N 步 ·
总耗时 · K 个失败」+ 整卡折叠）；每步一行「序号 · 状态 · 工具名 · 参数摘要 · 耗时」，
失败步 `li.tl-step.fail`（红色边条 + 8% 红底 + `✖`）；点击展开完整参数（JSON）与输出，
长输出默认折叠并显示**真实行数/字节数**（`TextEncoder` 计字节）；默认只显示前 3 步 +
**所有失败步**，其余收成「展开其余 K 步」；开始/完成复用同一 DOM 节点（`msg._toolTimeline`
+ `tl.steps.get(seq)`），不再删卡重建。

**`⌘K` / `Ctrl+K` 命令面板**（纯前端）：分组列出 会话 / 工作空间 / 模型 / 预设 / 权限 / 命令 / 设置；
打开时只刷新一次 `/api/sessions` 与 `/api/workspaces`（不是轮询）；↑↓/Home/End 选择、
Enter 执行、Esc 关闭、焦点回到打开前元素，`e.isComposing` 期间不响应。动作覆盖新对话、切换会话/
工作空间/模型/预设/权限、停止本轮、快捷键表、收起展开右栏、切换明暗、打开设置（可深链到四个主分组）、
诊断路径。**Web 端没有 `/compact` 就不列该项**，不造新后端。

**快捷键表**（`⌘/` / `Ctrl+/`）：只列**实际实现**的 7 项（`⌘K`、`⌘/`、`Esc`、`Enter`、
`Shift+Enter`、`⌘Enter`、权限确认 `y/n`）；不列 `⌘N`、`F5` 等未实现项。

**右栏「本轮运行」**：宽屏（≥1180）默认展开并推开正文 300px；<1180 默认收起，顶栏「运行」
chip 点开为覆盖式抽屉。字段为模型 label + `API id` + 来源、预设、权限 + 来源，以及
**六项本轮数据**（阶段/首帧/吞吐/上下文/工具步数/费用）+ 停止按钮与压缩入口（无后端时 hidden）。
六项与 P0 状态条**同源**：`renderRunPanel()` 只调用 `runPanelView()`，后者只调用
`runStripView()`、只读同一个 `runState`，不另算、不加轮询。

**会话设置弹层**：模型 / 预设 / 权限三件套收进 `#sessSheet`，输入区只留一个「⚙ 会话设置」按钮
（按钮上直接印当前模型 label 与权限标签）；模型显示服务端 `/api/state.models` 的 `label` 与
`API id: <name>` 副标题（缺失回退 id，不编造）；预设标「仅下一轮」；权限显示
`permission=auto（来源：explicit/preset/config/default）`；底部「本轮实际生效」由同一 `runState` 组装。
原 `#modelSel`/`#presetSel`/`#permSel`/`#reasoningSel` 保留在弹层内，既有契约不变。

**空态引导**：无消息且非生成中显示三步（选模型 → 选工作空间 → 输入任务），每步有完成状态；
缺模型时第①步直接给「选择模型…」；3 个示例任务点击**只填进输入框并聚焦，不发送**。

**设置分组 + 搜索**：导航改为 10 组（模型与端点 / 运行与超时 / 权限与沙箱 / 外观 / 工作空间 /
调度队列 / 云同步与协作 / 长期记忆 / MCP 生态 / 技能库）；顶部 `#cfgSearch` 按标题/说明/
placeholder/`data-kw` 过滤，不匹配项带 `hidden`，命中项描边高亮，自动切到首个命中分组并显示匹配数。

**明暗主题 + 窄屏断点**：`<html data-theme>` 两套 token；偏好写
`localStorage['mingdao-theme']`（`light|dark|system`），选 system 时用
`matchMedia('(prefers-color-scheme: dark)')` 跟随并监听 `change`；顶栏一键切换。
`<1180` 切 `body.narrow-run`（右栏收起）、`<900` 切 `body.narrow-side`（隐藏次要顶栏项、
图标轨收窄、空态留白收紧），判据与类名由 `layoutClassesFor(width)` 单一函数给出；
补 `prefers-reduced-motion`。

### 二、模型显示别名后端 `config.modelLabels`（§3.69）

**起因**：负责人真机实测 `GET /v1/models` 只返回 `deepseek-flash` / `deepseek-v4-pro`；
拿宣传名 `DeepSeek-V4.1-Flash 1017` 请求会被 400 拒绝。因此宣传名只能做**显示别名**。

- `src/models.js`：新增 `MODEL_LABEL_MAX_LENGTH`（80）、`normalizeModelLabels()`、
  `modelDisplayLabel()`；key 非空、value 为字符串且去空白非空、≤80 字符，拦
  `__proto__`/`constructor`/`prototype`；**非法项忽略并 `console.warn`，不阻断启动**
  （同一项每进程只提醒一次）；不写回 `config.model` / `routing.*`。
- `src/config.js`：`loadConfig()` / `ensureMinimalConfig()` 读配置时就地归一化，非法值在内存丢弃，
  磁盘原文不静默改写。
- `src/model-discovery.js`：服务商线上条目新增 `id`（API 实际 id）与 `detail`（能力/来源说明），
  `label = modelLabels[id] || id`，`label !== id` 时附 `labelSource: "config"`；`name` 仍是 id。
  `/api/models` 与 `/api/state` 都走 `availableModels()`，两个接口同时获得上述字段。
- **请求 `model` 仍是 API id**：显示别名只出现在 `label`/`detail`；`/api/config` 切换模型仍按
  `body.model`（id）校验落盘；有 `/api/chat` 桩断言**所有出网请求**（含预检）的 `model` 都等于 API id。
- 文档：`docs/CONFIG.md` 新增「显示别名 `config.modelLabels`」一节（400 实测证据、校验表、接口字段表）。

### 三、UI 接上别名：下拉 / 会话设置 / 设置页 / ⌘K（§3.71）

- **两处模型下拉**（`init()` / `reloadModels()`）：`value` 取 `m.id`、可见文本取 `m.label`（回退 id）、
  `title` 含 `API id: <id>` 与 detail；选择比较与 `modelsCache` 查找统一按 id。
- **会话设置**：新增默认 `hidden` 的 `#ssModelAliasHint`（「显示名来自 config.modelLabels，
  请求使用 API id。」），仅在 `label !== id` 时显示。
- **设置页**：模型与 API Key 标题下补说明「模型 id 以 API 返回为准；官方宣传名可在
  `config.modelLabels` 里映射为显示名（请求仍用 API id）。」，**不新增控件**。
- **`⌘K` 模型项**：文本 `m.label || m.id`（旧快照无 id 时回退 `m.name`），提示带「API id: <id>」，
  执行仍 `setModel(id)`；搜索同时匹配 label / id / name，新旧名字都搜得到。

### 四、§145 时序断言改为负载自适应（负责人要求）

原断言「11 秒回合日志里恰好 1 行进度」和 `slowMs>=5000` 在并发/慢机下会把基线打红
（表现为变异「逃逸」）。现改为：`slowMs >= 10000`（命令固定 `sleep 11s`，覆盖 5s/10s 两次心跳）；
进度行上限 = `ceil(slowMs / 30000)`（30s 限频的语义上限，随实测耗时增长）。
去掉了限频的变异（每 5s 一行）仍会超过该上限——**这是收紧语义，不是松断言**。

### 五、测试

- `test/smoke.js` 追加 §149（P1 八项的结构与行为断言）与 §150（模型显示别名的下拉/会话设置/
  设置页/请求仍 id/⌘K）；既有 P0/P1 守卫保持绿。
- `test/model-names.js` 追加第 ⑧ 组（label/id 分离、非法值 ignore+warn、无映射回退、
  `/api/chat` 桩断言请求 model 仍是 API id）。
- 新变异批：`batch37-model-labels` **10 条**、`batch38-ui-p1` **14 条**、
  `batch39-ui-label` **7 条**；总数 292 → **323**（28 批）。
- `scripts/doc-lint.mjs` ⑥ 守卫核对 README 计数 323。

## v0.6.16（2026-10-18）— 模型名称与能力判定以 API 实时官方名为准 + UI P0（常驻状态条 / 错误折叠卡 / 内联权限确认）

> 功能版，两件事：① 官方升级模型（如 `DeepSeek-V4.1-Flash 1017`）后，默认值与界面提示仍指着旧名 →
> 模型名称与能力判定改为**以 API 实时返回的官方名为准**（家族正则匹配，精确 id 只作别名；
> 未知新版本可选中并标"能力未知"，不拒绝；§3.67）；② `docs/DESIGN-UI-v1.md` 的 **P0 三项**落地：
> 常驻运行状态条、错误折叠卡、对话流内联权限确认，并透出 `/api/state.permissionSource`（§3.68）。
> 逐条根因与取舍见 `docs/internal/AUDIT-v0.6.1-第三方报告登记.md` §3.67–§3.68。
> 变异验证 **25 批 292 条全中**（数字由 `scripts/doc-lint.mjs` ⑥ 守卫）。

### 一、模型名称与能力判定以 API 实时官方名为准（§3.67）

**起因**：负责人反馈"DeepSeek 官方已推出 DeepSeek-V4.1-Flash 1017，API 拉取到的也是该版本，
模型名称应该相应改为官方名称，或者一步到位，以后版本一律以 API 实时拉取到的官方名称为准"。
旧实现把 `deepseek-v4-pro` / `deepseek-flash` / `deepseek-v4-flash` / `deepseek-v4-flash-vision-exp`
写成精确键，官方每升一次版本就要改一次代码。

- **家族模式表 `MODEL_FAMILIES`**（`src/models.js`）：用正则匹配 **pro / flash / vision**
  （大小写、空格/下划线/连字符、`v4`/`v4.1`/`V5` 版本号均兼容）；上下文窗口、输出上限、
  工具/推理/视觉能力与峰谷定价挂在**模式**上。精确 id 只作已知别名表 `MODELS_KNOWN`，
  旧名 `deepseek-v4-flash` 仍可用（标签注明"旧名别名"）。
- **默认值运行时解析**（`src/model-discovery.js`）：新增 `resolveDefaultModel(role)` /
  `resolveRoutingDefaults(cfg)`，优先级 `config.routing.planner|executor`、`config.model`
  → 当前 `/v1/models` 名单按家族挑官方名（多版本取最高）→ 内置家族代表名兜底，
  并同时返回 `fallback`/`offline` 与提示。`ensureMinimalConfig` / `loadConfig` / 向导 /
  WebUI 路由开关全部接入；新增 `GET /api/models`（含默认 planner/executor、
  `source=config|api|fallback`、`offlineFallback`、`note`）。
- **不打扰只实现 chat 的网关**：`provider: custom` 与未内置服务商**不主动探测** `GET /models`
  （空 body 会 `JSON.parse` 崩，e2e-web 回归即由此而来）；默认值用家族代表名兜底，
  显式 `config.routing.*` 仍优先。
- **未知新版本可选、不拒绝**：家族能匹配但比已核对规格新的版本（如 `DeepSeek-V4.2-Flash 1101`）
  可选中、标"能力未知（新版本）"，按家族规格保守估算；非家族线上新模型同样列在列表里。
- **离线兜底显式**：API 不可达时列表回退内置家族代表名，每条标 `offlineFallback: true`，
  并统一提示"离线兜底：模型名可能不是最新的（API 不可达，已使用内置家族代表名）"。
- **四处文案去版本号**：`cost-guard.js`（pro/flash 家族）、`help.js`（家族 + 以 API 为准）、
  `web/attachments.js`（vision 家族）、`web/routes/domains/config.js`（路由默认值不再写死版本）。
- 文档：`docs/CONFIG.md` 新增「模型名称以 API 为准」。

### 二、UI P0：常驻状态条 / 错误折叠卡 / 内联权限确认（§3.68）

- **P0-1 常驻运行状态条**：`index.html` 用 `#runStrip` 替换 `#workStatus`（六项 `data-k`：
  阶段/首帧/吞吐/上下文/工具数/本轮费用）；删除查不存在 `#liveBar` 的 `renderLiveBar()` 死代码，
  `renderWorkStatus()` 收成**唯一**刷新出口。数据只来自既有 SSE（progress/usage/done）与
  `/api/state.contextBudget`，**不新增轮询**。阶段收敛五档；生成中的上下文标 `≈`（done 后才精确）；
  无工具调用时明写"0 次"；窄窗 `flex-wrap` 换行。
- **P0-3 错误折叠卡**：多行长错误改走 `.err-card`——首行摘要 + 归属标签、处置建议独立成行
  （`white-space:pre-line`）、上游原文默认折叠（`<pre>` + `pre-wrap` 保留换行）、带"展开原文"与"复制"。
  普通横幅（已停止/已保存/预设提示）保持原样。
- **P0-2 内联权限确认**：`askModal` 改为对话流里的 `.perm-card`（普通文档流），不再
  `position:fixed;inset:0` 遮罩——输入区、附件、停止键、滚动全程可用；三键为**本次放行 / 拒绝 /
  始终允许本会话**，`y`/`n` 可用、`Esc`=拒绝；同一轮多个确认串行展示；**120s 超时按拒绝、停止优先于超时**。
- **P0-4 `/api/state` 透出 `permissionSource`**（`explicit|preset|config`），与账本
  `LEDGER_PERMISSION_SOURCE` / `resolveTurnPermission()` 同源，不另立判定；前端放进状态条悬浮详情。
- **§144 测试卫生**：`test/smoke.js` §144 的写盘标记改为 `fs.mkdtempSync(os.tmpdir())` +
  `finally` 清理，`.gitignore` 加 `.tmp-p144-*` 兜底。

### 三、测试与门禁

- 新套件 `test/model-names.js`（7 组断言）接入 `test/run-all.mjs` 与 `.github/workflows/ci.yml`
  （仅 Linux 腿，带失败注解）：官方名显示/选中、未知新版本可选、默认值解析顺序、旧名别名、
  custom 端点 0 次 `/models` 探测、离线兜底提示。
- 新变异批 `batch35-modelnames` **9 条** + `batch36-ui-p0` **12 条**，总数 271 → **292**
  （25 批，`doc-lint` ⑥ 守卫）；`smoke` 追加 §148（状态条六字段/错误卡/内联确认/来源/§144 卫生）。

## v0.6.15（2026-10-17）— 变异框架 fail-safe + 本地端点并发串行化 + 工具参数解析纯函数（含空值回填修复）

> 补丁版，三件事分别来自**两次真实事故**与两轮已登记的审计债：① 变异在飞被扫描误报成"残留"、
> 进程被强杀后补丁留在工作树（曾差点把"停止键失效"发进版本）→ 变异框架补 fail-safe（§3.61）；
> ② v0.6.14 真机上本地引擎在长任务中途报内存不足 → 同一 baseUrl 串行化、并区分"引擎活着丢缓存"（§3.59/§3.60）；
> ③ P1-1 前置门的第四刀：工具参数解析抽成纯函数，并修掉顶层空值被回填成字面量 `"undefined"`/`"null"`（§3.62）。
> 逐条根因与取舍见 `docs/internal/AUDIT-v0.6.1-第三方报告登记.md` §3.60–§3.62。
> 变异验证 **23 批 271 条全中**（数字由 `scripts/doc-lint.mjs` ⑥ 守卫）。

### 一、变异框架 fail-safe：残留标记 + 互斥锁 + 开跑前字节级自愈（§3.61）

两次真实事故：① 变异**在飞**时被扫描误报成"残留"；② 进程被**强杀**后补丁留在工作树，
看起来像"有意改动"（曾差点把"停止键失效"发进版本）。

- **持久残留标记**：`mutate()` 写补丁前先落 `test/mutate/.generated/pending/<hash>.json`
  （`file` / `from` / `to` / `pid` / 时间戳 + **原始字节** + 补丁全文），还原后删除；
  **原子写**，强杀不留半截 JSON。
- **开跑前自检 `check.mjs`**：文件仍等于 patched → **按原始字节自动还原**（含 CRLF）；
  文件被第三方改过 / 标记里的 pid 还活着（**在飞**）→ **拒绝运行并列清单**，绝不误碰。
- **互斥锁** `.generated/mutate.lock`（pid + 启动时间）：第二个 mutator 被告知"已有 mutator 在跑"；
  陈旧锁自动清理；`run.mjs` 全程持锁、批次子进程继承；`exit`/`SIGINT`/`SIGTERM` 清锁并**还原在途补丁**。
- **强杀可感知**：`run.mjs` 启动时与**每批之间**自检；脏工作树（`src/**`、`test/**`）默认拒绝，
  `--allow-dirty` 放行。stdout/journal 落「变异进行中：<file>」/「已还原：<file>」——**在飞与残留可区分**。
- 新增 `test/mutate/selfcheck.mjs` **8/8**：干净启动 / 残留自愈 / 冲突拒绝 + 在飞不误治 / 活锁 /
  脏树 / SIGTERM（143 还原）/ **SIGKILL（标记 + 陈旧锁留下 → 下次 check 自愈）**。
  文档：新增 `test/mutate/FAILSAFE.md`，`docs/CONFIG.md` 加指路。

### 二、本地端点并发与内存：同一 baseUrl 串行化 + "引擎活着丢缓存"独立分型（§3.60，§3.59 收口）

复现：v0.6.14 真机 8081 qwen 长任务中途被引擎拒绝（`insufficient memory` / `allocator wall` /
`engine shed its caches and stays up`）；同错在 60091 的 35B 上也出现 → 不是模型问题，是**本机内存压力**；
该回合此前有子代理在跑（13 轮 / 17 次调用）→ **父回合 + 子代理同时向同一本地引擎发大 prefill** 是主要来源。

- **进程级 `acquireLocalSlot` 串行化**（`src/providers/index.js`）：默认 `localConcurrency=1`，
  `0` 关闭、上限 **16**；`localQueueTimeoutMs` 默认 **30 分钟**，排队超时报 `LOCAL_QUEUE_TIMEOUT`
  （**可见错误、不重试**）。覆盖**父回合 / 子代理 / 预检**（`model-discovery.js` 的 `open()` 同过闸门）；
  **云端 baseUrl 直接放行**。
- **计时口径**：首帧计时在**取得名额后**起算；**总时长含排队**且可中断（Ctrl-C 排队中也能停）。
- **四处可见"已串行化（防内存压力）"**：入队日志、进度行、界面状态条、发送前预告。
- **错误分型**：`describeUpstreamError` 新增 `shed-caches` 独立分支——明确"**引擎未崩溃、不要重启**"；
  `agent` 的 507 早退排除该措辞。`prefillForecast` 在本地端点已有在途请求时给**并发强警告**
  （"并发会加剧内存压力 / 已串行化 / 减少子代理"）。
- 文档：`docs/CONFIG.md` 新增「本地模型：并发与内存」；`docs/CONFIG.en.md` 同步。
- 回归：`test/smoke.js` §142（真桩实测最大并发=1、云端并发=2、排队超时可见、预检串行化、
  shed-caches 分型、并发预告强警告、配置/进度行/结构守卫）；`batch31-localconcurrency.mjs` **8 条全中**。

### 三、P1-1 第四刀：`parseToolArgs` 抽成纯函数 + 顶层空值回填修复（§3.62）

第三刀刻意否决了整个前置门（hooks → 白名单 → 权限 → 约束确认的顺序与短路、账本 `toolCall`
内容依赖门的结果）；本刀只取门前最前端、**零 await 零副作用**的一步。

- `src/tools-flow.js` 新增 `export parseToolArgs(raw)`，**行为清单 8 条**（原表达式逐条对照钉在 §143）：
  假值 raw（`undefined`/`null`/`''`/`0`/`false`/`NaN`）→ `{}`；合法 JSON 对象 → 原样；
  合法但非对象（`'null'`/`'[]'`/`'42'`/`'"s"'`/`'true'`）→ `{}`；空白串 / 非法 JSON → 三段文案逐字一致；
  **不做前后缀宽容**（代码围栏、多余尾巴都失败）；**不做长度上限**；非字符串走 `JSON.parse` 的隐式 ToString。
- `src/agent.js` 不再内联 `JSON.parse` / `|| '{}'` / 非对象归一化与三段文案，改为调用；
  三条副作用（`renderToolDenied` / 审计 / `messages.push` 分块指引）按原顺序保留。
- **空值回填修复**：`serializeToolResult(undefined)` 此前经 `clampText` 的 `String()` 变成字面量
  `"undefined"`（顶层 `null` 则是 `"null"`），模型会把它们当成工具输出。现在顶层
  `undefined`/`null`/**函数**/**符号**统一回填**空串**；**嵌套 null 与字符串 `"null"` 保留**。
- 回归：`test/smoke.js` §143（21 个输入与抽取前表达式逐条对照、三段文案逐字、超长不设闸门、
  空值回填、三条端到端、单源结构守卫）；`batch32-toolargs.mjs` **10 条全中**；`batch22` 锚点随新实现同步。
- 变异总数 **219 → 271**（`batch31` 8 条 + `batch32` 10 条 + `batch34` 7 条 + 并行道 `batch33` 27 条），README 与 `doc-lint` ⑥ 同一提交一致。

### 四、同批确认（核对结论，不重复计入）

- `docs/DESKTOP-AUTO-UPDATE.md`、`test/mutate/FAILSAFE.md` 等文档**已在库内**；
- 前置门整体仍未抽（`prepTool` 里的顺序/短路仍是原样）——本版只切了 `parseToolArgs`，见发布说明「已知边界」。

### 五、同批并入的并行道（§3.63 / §3.64 / §3.65）

- **账本 `run.start.permissionSource`（§3.64）**：把"生效的权限值"与"这个值是谁定的"分开记——
  `explicit`（用户显式选择）/ `preset`（预设声明的 permission 生效）/ `config` / `cli` / `default`；
  **非法或缺失一律 `null`**（来源未知，不猜成 `config`）。`LEDGER_VERSION` 仍为 1，旧账本照常校验，
  `ledger show` 只在字段存在时多一行（输出契约不变）。
- 回归：新增独立套件 `test/ledger-source.js`（7 组，已接 `run-all` 与 CI 的 Linux 腿）、
  `batch34-ledger-source.mjs` **7 条全中**。边界：`worker.js` / `schedule.js` / `repl.js` 不在本轮
  改动清单，**后台任务与 REPL 内 `/preset` 切换的来源暂为 `null`**（来源未知）。
- **英文文档同步（§3.65）**：`README.en.md` / `SECURITY.md` / `docs/CONFIG.en.md` 与中文文档、代码对齐
  （本地串行化、无进展看门狗、端点预检、账本签名）。
- **M-8 源码守卫收口（§3.63）**：`src/web/server.js` 的全部 **43 处**单行源码文本守卫**整簇处理**
  （25 处改为行为化断言，真起 Web 服务 + 桩 provider 从 SSE/日志取证；18 处加固为行尾归一化并标注
  "文本绊线，不是行为证明"）。新增 `batch33-guards2.mjs` **27 条全中**，并修掉一处
  「守卫被同文件另一处字面量满足」的假绿（§141 的 `reason=` 被引擎探针日志行顶替）。
- **测试可移植性修复（两处）**：① `test/smoke.js` §145 的 11 秒慢命令改为平台自带等待
  （Unix `sleep 11` / Windows `ping -n 12`）——原命令 `node -e "…"` 在 `bash -lc` 下可能丢 toolcache PATH、
  在 `cmd.exe /d /s /c` 下嵌套引号被吃掉；② §134 不再改**全局** `child_process.spawn`，改为经
  `Module._load` 只把桩 spawn 注入给被加载的 IDE 扩展——Node 18 下同进程 ESM 导入的 bash 工具
  （`src/tools/bash.js`）会拿到桩 child（只有 `kill`、没有 `stdout`），把 §145 的 11 秒回合打成 **15ms**，
  这就是 CI ubuntu-18 与 windows 上「本用例需要跨过 5s 心跳」假红的真正根因。
- **UI 设计提案 v1（§3.66，仅文档）**：`docs/DESIGN-UI-v1.md` + `docs/design/ui-preview.html`，**不改产品代码**。
- 本版全批次 **23 批 271 条全中**（含 `batch33` 27 条与 `batch34` 7 条）。

## v0.6.14（2026-10-09）— 预检误报"不可达"修复（失败分型 + 失败结论只保鲜 60s）+ 内置预设精简为唯一 local-model

> 补丁版，两件事都来自**负责人真机使用 v0.6.13 的过程**，不是代码审查的推演。
> ① 内核把一条 **7 小时 10 分钟前**的失败结论原样念给用户、并据此把用户引去重启引擎，
> 而**同一回合其实完全可用**（首帧 8.7s）；② 发行版面向普通大众，**不替用户决定任务类型**，
> 于是内置预设收窄为只提供参数类默认值的唯一一个 `local-model`。
> 逐条现场证据、根因与取舍见 `docs/internal/AUDIT-v0.6.1-第三方报告登记.md` §3.56 / §3.57。
> 变异验证 **19 批 219 条全中**（数字由 `scripts/doc-lint.mjs` ⑥ 守卫）。

### 一、端点预检误报"不可达"：失败分型 + 超时覆盖首帧 + 退避 + **失败结论只保鲜 60s**（§3.56）

- 现场（真机 `~/.mingdao/logs/web-server.log`，可复核）：`:413`（07:03:02）**进程启动**时引擎还没起来，
  唯一一次真实探测得到 `unreachable`，**这条结论进了进程内备忘且没有任何 TTL**；
  `:415/:416`（07:08:13.912/.931，相距 **19ms**）与 `:798/:799`（10:13:58.877/.900，相距 **23ms**）
  两次 `chat 预检 … ❌ 不可达：fetch failed（本地引擎没起来？先确认端口/进程）`，
  两次都**没有** `预检 <模型>` 行 ⇒ **没重测，直接念旧结论**。而 `:419`（07:08:59）引擎已 `ok-tools`、
  `:803` 同一回合 `chat 首帧 … 8.7s`、`:844` 已跑 21m06s——`:799` 距 `:413` 已 **7h10m**。
  **用户照这句话去重启了引擎。**
- 根因（改前行号）：①`src/web/server.js:312/337` 的 `probeByModel` 备忘**只按"有没有"判**，
  短路了 `model-discovery` 的 10 分钟缓存（`probeCache` / `PROBE_TTL_MS`）；
  ②`src/model-discovery.js:306-310` 所有网络层失败（超时/被断开/HTTP 4xx/裸 `fetch failed`）**共用一句"不可达"**；
  ③`:222-230` `once()` 在**响应头**到达时就 `clearTimeout`，而探针是 `stream:true` ⇒ **超时不覆盖首帧**
  （引擎"回了头、卡在 prefill"时探针一直挂着，而它在回合发起前被 `await`）；
  ④`:252-274` 三次尝试**无退避**（引擎"正在启动"时 1ms 内连撞 3 次判不可达）；
  ⑤`:346/410` `toolState=unknown → state=unreachable` + "多为被 max_tokens 截断" ⇒ **HTTP 404 的真实原因被盖住**。
- **修法**：
  - **失败结论只保鲜 60s**：新增 `PROBE_FAIL_TTL_MS = 60 * 1000` + 纯函数 `probeVerdictFailed()` /
    `probeMemoUsable()`，模块级 `probeCache` 与 `server.js` 的 `probeByModel` **两处统一按它判**；
    **成功结论仍按 `PROBE_TTL_MS`（10 分钟）复用**。这是"7h10m 重放"的根治点。
  - **失败原因分型 + 文案分叉**：`classifyProbeError()` → `refused`（连接被拒 / `ECONNREFUSED`）/
    `reset`（被对端断开）/ `timeout` / `other`；`classifyProbeHttp()` → `http-unimplemented`（404/405/501）/
    `http-auth`（401/403）/ `http`；结论带 `probe.reason`，**日志与文案都跟着判据走**（`probeFailureNote()`）。
    **只有连接被拒 / 被断开才说"不可达"**；超时说"⏱ 探针超时：1.5s 内没有首帧（端口是通的，引擎在
    prefill 或**正在启动**）"；404 说"❌ 探针被拒绝：HTTP 404（端点未实现该探针请求）"；**不再出现裸 `fetch failed`**。
  - **超时覆盖到首帧**：`timeoutMs` 改为**整个探针的时间预算**（`server.js` 仍传 15000），单次
    `attemptMs = PROBE_ATTEMPT_MS`（**1.5s**）且**只在读到首帧后才 clear**（body 阶段触发首帧超时会被抛出
    并按"超时"归类）；参考 prefill 单独放宽到 20s（本机 35B 实测 6.6~7.8s / 2000 tokens），
    样本数仍 `PROBE_ATTEMPTS = 3`（工具三态判据不变）。
  - **退避重试** `PROBE_BACKOFF_MS = [300, 700]`；**降级语义显式化**（`ensureProbe` 吞掉一切探针异常，
    只留一行"失败（忽略，按默认超时继续）"，回合级预检整段 try/catch，每句失败文案都带
    "**预检是尽力而为，失败只降级、不阻断本回合**"）。
  - **新增复核日志行**：`chat 预检复核 <taskId> 预检曾判不可达（reason=…），但本回合实际可用（首帧 Xs）
    ——预检判据需复核`——**判错了要留痕**。
  - **不打扰"只实现 chat 的端点"**：探针只打 `POST {base}/chat/completions`（与主请求同构），
    `GET /props` 仍只在引擎自报模型名后才打 ⇒ 桩验证 GET 次数 = **0**。
- 回归：`test/smoke.js` §141（真桩服务 + 桩引擎：拒连 / 只实现 chat / 首帧慢 / 永不回帧 / 404 /
  启动中 / 保鲜期 / 探针异常只降级 / 结构守卫）；`test/mutate/batch30-preflight.mjs` **10 条全中**。

### 二、内置预设精简：**只剩 `local-model` 一个参数预设**（§3.57）

- **删除** `presets/readonly-audit.json`；内置预设只剩 `presets/local-model.json`，定位收窄为
  **只提供参数类默认值**（`contextBudget` / `maxOutputTokens` / `maxRounds`）——
  **不携带人格、不限制工具、不涉及权限**。需要"只读"请自行组合**权限档**（`readonly`）
  与**工具白名单**（`tools`）。
- 老名 `local-audit` **保留为别名**并指向 `local-model`，加载时打印
  「已更名为 local-model（本次已按 local-model 执行；建议尽快改用新名字）」。
- 决策理由（负责人原话，登记 §3.57）：代码审计只是他作为一项较大型较长任务对 MDH 做的**测试**；
  **发行版面向普通大众**，不是某种任务的定制——用户可能执行不同任务、不一定用本地模型、
  也不一定用来审计代码。**发行版不替用户决定任务类型。**
- `src/presets.js`：文件头新增「内置预设的定位」整段；`PRESET_ALIASES` 保持
  `{ 'local-audit': 'local-model' }`；`KNOWN_FIELDS` 保留 `recommendedPermission`
  并注明"内置预设不使用它"（第三方预设声明它仍应通过校验）。
- `test/api-contracts.js`：契约改为——内置预设（`source === 'builtin'`）**深比较等于 `['local-model']`**、
  **不得含** `permission` / `recommendedPermission`、`local-audit` 解析到 `local-model` 且带 `aliasedFrom`、
  **`readonly-audit` 必须已不存在**（`loadPreset` 为 `null` + 无别名 + 文件不存在）。

### 三、同批测试残留清理

- `test/smoke.js` §47 / §139 断言按新契约改写（内置**只应有 `local-model`**、`readonly-audit`
  必须不存在 / 加载为空、项目级遮蔽用例改用 `local-model.json`）。
- `test/mutate/batch28-stall.mjs` 删 ㉖（随 `readonly-audit` 删除），条数 **26 → 25**；
  `batch27-preset.mjs` 锚点改指 `presets/local-model.json`，条数**保持 6 条**。
- 变异总数 **210 → 219**（新增 `batch30-preflight.mjs` 10 条）。

### 四、本次未纳入的既有内容（核对结论）

- `aa76304`《桌面版自动更新实现指南》**已在 v0.6.13 的 tag 内**（`git merge-base --is-ancestor` 已确认），
  本版**不重复计入**。


## v0.6.13（2026-10-09）— 真机四问题：预告由预检推导 + 引擎自述上下文 + 子代理进展算父回合进展 + stalled 用户可见

> 补丁版，全部内容来自**负责人用 v0.6.12 做的一轮真机测试**（本机 llama.cpp 端点，跑"用本地模型
> 审计 MDH 代码"这类长任务），不是代码审查的推演。四个问题各自独立，但都是同一个毛病的不同表现：
> **内核拿到了数据，却不拿它做判断**——v0.6.12 把"看得见"做出来了，这一版把"看得见的东西真的影响结论"补上。
> 逐条现场证据、根因与取舍见 `docs/internal/AUDIT-v0.6.1-第三方报告登记.md` §3.55。
> 变异验证 **18 批 210 条全中**（数字由 `scripts/doc-lint.mjs` ⑥ 守卫）。

### 一、`chat 预告` 改为**由预检实测线性外推**，并如实标注外推的局限（问题 1）

- 现场：`web-server.log:304`（04:13:27）同一条预告里写着「prefill 可能需**数分钟至数十分钟**」，
  后半句又写着「参考 prefill 2000 tokens **0.08s**」——**自己打自己**；52 秒后 `:307`
  `chat 首帧 t424aaab2aecab8a3 53.7s`，按同一份预检外推只有 **0.6s**（差 **90 倍**）。
- 根因：本地分支是**与端点无关的固定文案**，预检实测只被当附注拼在后面，**从不参与推导**。
  后果不是"数字不准"，而是同一条横幅自相矛盾 → 用户学会忽略这条告警。
- 新增 `prefillEstimateMs()`（纯函数）：有 `probe.prefillMs` 时按
  `参考耗时 × 本轮 tokens ÷ 参考 tokens` 外推，没有则返回 `null`。
  `prefillForecast()` 改为三分支、**顺序即优先级**：
  ①有实测 → 报外推值（`按预检 0.08s/2,000 tokens 外推，本轮 ≈0.6s`）并**如实**附上真机差值
  （常量 `PREFILL_LONGCTX_EVIDENCE`，文案与注释同源）；②无预检数据（不可达/不可判定/未预检）→
  **退回**原保守文案；③远程端点 → 各自一句。
- 三条告警线据实调整：占窗口 ≥80% 照旧；**外推 ≥ `PREFILL_SLOW_WARN_MS`（60s）**才告警且**写出依据**；
  「本地端点 + ≥60k tokens」**降级为仅无实测时的兜底**——"0.08s 的端点被说成需要数十分钟"正是它造成的。

### 二、预检新增 `GET /props`：读**引擎自述上下文**并与配置并排（问题 2）

- 现场：`web-server.log:229` 引擎报 `insufficient memory … during prefill`，而配置
  `customModels.MLocalModel3.6.2.contextWindow = 131072`、引擎自述 `n_ctx = 32768`（配置是能力的 **4 倍**）。
- 根因：预检只测"能不能跑"，**从不问"引擎装得下多少"**。这正是负责人"**换预设也没用**"的根因——
  预设只改 `contextBudget`，改不了引擎的 `n_ctx`。
- 新增 `engineContextFromProps()` / `engineContextNotice()`（均为纯函数）：本地端点额外读一次
  `GET /props`（`baseUrl` 带 `/v1` 时先剥前缀再试），按"越贴近引擎真实装载值越靠前"抽
  `default_generation_settings.n_ctx` / `n_ctx` / `n_ctx_train` / `max_model_len` / `context_length`，
  一律要求**正整数**（假值不拿去和配置比）。
- **门槛**：只有引擎**自报了模型名**才多打这一个请求。llama.cpp 家族总会回模型名/文件路径；
  回不了名的多半是只实现 `/v1/chat/completions` 的网关或测试桩，它们**不认识 `/props`**
  （实测教训：`test/e2e-web.js` 的 mock 只按 `POST + JSON body` 解析，收到空 body 的 GET 会抛
  `JSON.parse('')` 把整条 e2e 打挂）。**不认识 `/props` 的端点一个字节都不多发。**
- 三态结论**不合并、不省略**：配置 ≤ 引擎 → 明说"一致"（用户才知道这条核对**做过**了）；
  配置 > 引擎 → 警告并点明**换预设/调 `contextBudget` 都改不了引擎上限**，给出两条真修法；
  读不到/跳过 → 如实说"未读到/跳过"，**不猜**、不据此否定端点、不假装核对过。
- 内核：配置超限时发**独立告警 banner**；`预检 <模型> …` 日志行改为带 `prefill2000=`、
  真实四态 `tools=` 与 `引擎自述上下文=… 配置=…`（此前用的是**从来不存在**的 `probe.toolCalls`，
  真机日志里恒为 `tools=未知`）。

### 三、子代理进展**算父回合进展**（问题 3）

- 现场：`web-server.log:292-300`（02:42:31→03:13:16，**30m45s**）父回合 `status=stalled`；
  同会话 `:28/29` 两条 `task` 结果写着「连续 **1 分钟**没有任何工具调用（模型请求 **15 轮**、
  工具调用 **18 次**）」——**子代理一直在干活**，却被判"连续 1 分钟没有进展"。
- 根因（**两个原因同时成立**）：父回合在 `await task` 期间的进展判据只认"工具结果/正文增量"，
  **子代理的进展不在其中**（主因，决定整轮结局）；子代理继承的截止时刻是 spawn 时刻的**绝对快照**，
  到点即掐，触发时又拿"子代理自己的最后进展"当等待时长 → **谎报"连续 1 分钟"**（次因）。
- 修法：①子代理每次真实进展（成功且不重复的工具结果 / 新正文增量）经 `cfg.onSubagentProgress`
  **回调父回合**（增量帧节流 1s，工具结果不节流）→ 父回合续期；
  ②`turnProgress.subagent` 记录"在等哪个子任务、第几轮/几次工具调用/最后进展距今多久"；
  ③继承的截止时刻改为**活的**——`max(spawn 快照, 父回合 lastProgressAt + noProgressMs)`，
  **只前移不倒退**；④父回合等子代理时多等 `SUBAGENT_WAIT_GRACE_MS`（**15s**），
  保证**子代理自己的看门狗先响**并把原因回传；⑤看门狗带 `cause`（`own`/`inherited`），
  `inherited` 走 `inheritedStopNotice()`——明说"父回合整轮无进展，**不是子代理卡住**"，并如实报出
  子代理自己的轮次/工具调用数；⑥`task` 结果带上子代理进度与收口原因；
  ⑦**不足 1 分钟按秒说**（不再把 300ms 说成"连续 1 分钟"）。

### 四、`stalled` 用户可见，且与 `capped`/`aborted` 显式区分（问题 4）

- 现场：桌面壳 `mingdao.log:2996` 只有一行 `回合收尾：generating=false，按钮恢复发送`；
  同刻内核写的是 `chat 发送 done … status=stalled 总耗时=1845271ms`——**两条日志对不上**。
- 根因：`stalled` 只有内核状态与一条 `done.note`，没有 banner；前端 `done` 处理只打印 session
  不打印 status，而**桌面壳日志取的就是渲染进程 console**。
- 修法：内核 `stalled` 发**告警 banner**（与 `done.note` **同源**），`done` 事件新增 `stallCause`；
  收尾文案（`noProgressNotice()`）必须同时说清"多久没进展""发生了什么""**在等谁、等了多久**"
  与"下一步怎么办"，并**显式**说明"这是整轮零进展——不是 `capped`（跑满预算、可续跑），
  也不是 `aborted`（你点的停止）"；前端把结局（`done`/`capped`/`aborted`/两种 `stalled`）**写进控制台**，
  并在消息下方留一条 `stalled` 说明；进度行/进度条显示子代理轮次、工具数与最后进展。

### 升级须知（行为变更）

- **`chat 预告`的耗时数字换了口径**：有预检数据时报的是**线性外推值**（可能显著小于真实值，
  真机差 90 倍），文案已写明这条实测差值——**当量级参考，别当承诺**；无预检数据时与 v0.6.12 完全一致。
- **本地端点会多打一个 `GET /props`**（仅当引擎自报了模型名），随预检缓存 10 分钟。
- **「配置超出引擎能力」是警告，不是自动修复**：内核**不**替你改 `contextWindow`、
  **不**重启也不杀引擎进程。
- **看门狗默认值与判据未变**（默认仍 60 分钟、仍关不掉、自适应仍
  `clamp(max(ttft×100, prefill×20), 10min, 60min)`）；变的只有**"子代理的真实进展现在算进展"**。
- **父回合等子代理会多等 15s 才收口**（相对默认 60 分钟是 0.4%），换的是"子代理自己的结论能回传"。

### 断言与变异

- `test/smoke.js` 新增 **§140**（接 §139）：预告外推/保守分支/慢端点告警/线性关系/行为级接线、
  `/props` 读数（含"未自报模型名时**一个字节都不多发**"）/三态结论、父回合**不误杀**有进展的子代理、
  快照到期但父回合仍活时**不**收口、父回合真零进展时按 `inherited` 收口、进度行含子代理进度、
  `stalled` 文案与 `capped`/`aborted` 区分、内核 banner / `done.stallCause` / 前端控制台结局。
- 新建 `test/mutate/batch29-localmodel.mjs`：**27 条**，独立 worktree 跑 **27/27 全中**
  （全批次 **18/18、210/210**）。
- `test/mutate/README.md` 变异总数 183 → **210**（= `node scripts/doc-lint.mjs` 打印的"实际 210 条"，同提交）。
- 结构守卫**未被顺手改掉**：`test/smoke.js` §139 与 `batch28-stall.mjs` 里钉着
  `noProgressTimer = setTimeout(fireNoProgress, left);` 与 spawnTask 的三行 spread；
  本轮第一版改形状导致两条既有变异**假绿**（"变异点未找到"），已改回原形状——
  触发原因改由 `noProgressCause` 闭包变量传递，新增行追加在 spread 之后。**变异脚本是守卫，不是注释。**

### 已知边界

- **线性外推仍然只是外推**：长上下文下引擎会显著变慢（真机 90 倍），只在文案里**如实标注**，
  **不**按上下文长度分段建模、**不**按引擎内存压力动态修正（那需要引擎侧 KV/显存数据）。
- **`/props` 只读这一个只读端点、只认这几个字段名**：引擎不实现或字段另有其名时只能"说明未读到"，
  **不猜**；也没读 `n_ctx_per_seq`/并发 slot 数——**单条请求实际可用上下文可能因并行 slot 更小**。
- **不自动改配置、不自动重启引擎**：只告警 + 给修法。
- **15s 宽限是固定值**：未按子代理数量/历史时延自适应；只影响"父回合等子代理"这一种形态。
- **子代理进展靠回调而非"读取子代理状态"**：子代理在**单次模型请求内部**长时间无增量（本地长 prefill）
  时父回合同样看不到——那种形态仍由请求级首帧超时负责。
- **`stalled` 的界面呈现只做了 WebUI/桌面壳共用的 `src/web/app.js`**：**CLI/REPL 仍只有一行 `io.print`**，
  无额外 TUI 状态条；`desktop/**` 本轮未改动。
- **进度日志仍是 30s 一行**（沿用 v0.6.12 取舍），本轮只加了子代理字段，未做自适应频率。

## v0.6.12（2026-10-08）— 本地模型可观测性与无进展看门狗 + 模型来源标注 + 预设按语义拆分

> 补丁版，起因是**一次真机实测**而不是代码审查的推演：负责人用本地 `MLocalModel3.6.2`
> （llama.cpp，`llama-server` 常驻 32.6GB / CPU 11%）跑全量仓库审计，引擎跑了 **4 小时 30 分**，
> 而 `web-server.log` **8 小时零行**、界面只有一个「生成中」、`audit.jsonl` 里 610 次工具调用
> 绝大多数是**逐字重复**的失败调用。复核结论：**没有一次"挂住的 await"**，
> 缺的是**回合级判据**与**可观测性**——既有三个超时全是"单请求级"，
> 而一个回合最坏是 `maxRounds × stepLimit = 72` 次请求（子代理还可递归派生），
> "每十几分钟返回一次、什么都没做成"的回合可以**合法地**跑掉几小时。
> 这一版把"看起来在工作"变成"看得见、说得清、停得下来"。
> 变异验证 **17 批 183 条全中**（数字由 `scripts/doc-lint.mjs` ⑥ 守卫）。
> 逐条复现与取舍见 `docs/internal/AUDIT-v0.6.1-第三方报告登记.md` §3.54。

### 一、本地模型可观测性与无进展看门狗（A）

- **回合级无进展看门狗**（`src/agent.js`，新增 `config.noProgressTimeoutMs`，默认 **60 分钟**）：
  判据 = 连续 N 分钟**既无"成功且不重复的工具结果"、也无新的正文/推理增量**；
  **重复调用与失败调用不算进展**（真机现场正是它们）。命中即以 `stalled` 结局收尾并如实报告
  （模型轮次 / 工具调用数 / 其中多少次重复或失败），不再冒充 `done`/`capped`。
  默认取 60 分钟 = 现有本地单请求总量上限（1800s）的 **2 倍**，保证"一次慢 prefill"永远由更具体的
  请求级超时先说话；该值**关不掉**（`0`/负数/`NaN`/`Infinity` 一律回落默认）；
  子代理**继承父回合的截止时刻**（`cfg.turnProgressDeadlineAt`），一整棵树一起收口。
- **上游/引擎错误透出原文 + 可操作解读**（`describeUpstreamError`）：模板/Jinja、内存拒绝、
  三类超时、401/403/404/429/5xx 各给一条"这是什么 + 该怎么办"；识别不出时**一字不改**保留原文。
- **"0 次工具调用"必须说出来**：`perf.zeroToolCalls` 单一来源，WebUI `done.note` 直接取它——
  不会再出现"看起来在工作、其实一次工具都没调用"。
- **可观测性三件套**：发送前**规模预告**（估算本轮 prompt tokens + 窗口占比 + 生效首帧上限 +
  预检结论，≥80% 或"本地端点 + ≥60k tokens"时告警）；**TTFT 首帧时延**（界面 + `chat 首帧` 日志行）；
  运行中**进度**（阶段/模型轮次/工具调用数/已收字符/≈tok/s/正在等待哪个工具），
  `web-server.log` **每 30 秒定期落一行** `chat 进度 …`（此前只在回合首尾各一行）。
- **端点预检**（`probeEndpoint`，仅本地端点，缓存 10 分钟）：`/v1/models` 对照引擎实际加载的模型名
  （`modelNameMismatch`）；**3 次**极小请求（带工具声明、`max_tokens: 256`）判
  **稳定支持 / 不稳定（N/3）/ 不支持**，被 `max_tokens` 截断的样本判为**不可判定**（思考型模型常见）；
  另测一次**参考 prefill**（约 2000 tokens），与本机历史值比对，**≥3 倍变慢**提示"可能仍有旧请求占着"。
- **按实测自适应超时**（`adaptiveTimeouts`）：首帧上限 = `clamp(max(实测首帧×20, 参考prefill×5),
  既有默认, 1800s)`；看门狗 = `clamp(max(实测首帧×100, 参考prefill×20), 10min, 60min)`。
  **用户显式配置永远优先**（显式 > 自适应）。

### 二、模型下拉的**来源标注**（B）

- 下游环境里 Dify chatflow 的应用名混进"模型"列表、看不出是不是官方模型。核实结论（写进
  `src/model-discovery.js` 注释作为单源说明）：下拉是**配置驱动**的——自定义条目**只来自
  `config.customModels`**，`fetchProviderModels` 显式跳过 `custom`，自定义端点的 `/models`
  **从不写进 `model-cache.json`**，**不存在跨环境运行时串数据**；但此前只标 `providerLabel='自定义'`，
  看不出**来自哪个端点**。
- 现在每条自定义条目带 `source`（`custom-endpoint`/`custom-capability`）/`sourceLabel`/`endpoint`/
  `isLocalEndpoint`/`note`（`customSourceOf`），下拉**分组名本身就是来源**，例如
  「自定义端点 · dify.example.com/v1」，不再与官方模型混在一起。判据走 `resolveProviderConfig`，
  不另抄一份"哪些字段算端点声明"的键表。

### 三、内置预设按语义**拆分**（C）

- 负责人定位："本地模型只是用来代替云模型 API 而已，功能是一样的；预设的目的是预设上下文窗口/
  最大输出 tokens 等，让本地模型正常工作——它并不是专为代码审计而设。" 原内置 `local-audit`
  **一个名字扛了三件事**（本地参数 + 审计人格 + 只读白名单），名实不符。现拆为：
  - `local-model` —— 只放保守参数（`contextBudget: 65536`/`maxOutputTokens: 4096`/`maxRounds: 4`），
    **不加人格、不限制工具、不建议权限档**；
  - `readonly-audit` —— 审计人格 + 只读工具白名单 + `recommendedPermission: "readonly"` + 保守参数。
- **老名字 `local-audit` 保留为别名**（`PRESET_ALIASES` → `local-model`）：仍可用，但**会说出来**
  （CLI `console.warn` 一次 + WebUI banner，经 `aliasedFrom` 透出）；**兼容但不静默**。
  若项目级/用户级自己写了 `local-audit.json`，**以磁盘为准**（别名只在没找到同名预设时兜底）。
- ⚠ **升级须知（行为变更）**：`--preset local-audit` 现在解析到 `local-model`，
  **不再有审计人格与只读工具白名单**——此前用它做只读审计的调用点会**失去只读约束**。
  请改用 `readonly-audit`；两个预设**不能叠加**。

### 断言与变异

- `test/smoke.js` 新增 **§139**（8 组行为 + 结构断言；桩 provider **全部尊重 `signal`**，
  与真实 provider 同形，否则测的是"不会挂的假桩"）。
- `test/mutate/batch28-stall.mjs`：**26 条**，**26/26 全中**；
  `test/mutate/README.md` 变异总数 **157 → 183**。
- `test/api-contracts.js`：契约改为钉 `local-model`（**不得**带 `systemPrompt`/`tools`/`permission`/
  `recommendedPermission`，必须带保守参数与 `aliases: ["local-audit"]`）与 `readonly-audit`
  （必须带人格 + 只读白名单 + `recommendedPermission`，**不得**带 `permission`）。

### 已知边界

- **不做自动重启引擎**：预检只能提示"建议重启"，内核不会替用户杀进程；
- **预检只覆盖本地端点**（远程不预检，避免每次开聊多打请求）；
- **工具调用预检是启发式**（同一端点实测两次结论相反 2.7s / 23.9s），四态并提示后果，**不保证**一致；
- **`contextBudget` 不感知引擎内存**（65536 是本机经验值，按量化/显存自调）；
- **进度日志 30s 一行是折中**（未做自适应频率）；
- **看门狗判据依赖"成功且不重复"**：本身就要反复调用同一工具且次次成功的轮询型任务会被判"无进展"，
  这类任务请调大 `config.noProgressTimeoutMs`；
- **`recommendedPermission` 本版只透出、未接界面**（只出现在 `GET /api/presets` 的 JSON 里，
  前端无任何消费点），且**不参与判定**；只读硬约束始终是 `tools` 白名单；
- **更新包签名校验默认档未变**：无签名 → `warn-and-install`（发布链路仍未接签名步骤），
  有签名但验不过 → 一律 `reject`；严格模式需 `MINGDAO_REQUIRE_UPDATE_SIGNATURE=1`。

## v0.6.11（2026-10-07）— Pack 反向提权 + 两项「来源信任」+ 三个用户实测缺陷

> 补丁版。这一版**不是**清理版：每个条目都对应一个可复现的缺陷或一个明确的合规缺口。
> 最重的是审计 M-1 的 **P0**——第三方 Pack 的工具拿到内核 `ctx` 本身，一行改写就能让权限引擎失效。
> 另有三个**用户实测**的 WebUI 缺陷（权限模式被预设静默压过 / 停止键在等权限确认时形同虚设 /
> 内置预设写死 `permission`），以及桌面版**打包漏 `preload.cjs`**。
> 变异验证 **16 批 157 条全中**（数字由 `scripts/doc-lint.mjs` ⑥ 守卫）。
> 逐条复现与取舍见 `docs/internal/AUDIT-v0.6.1-第三方报告登记.md` §3.44~§3.53。

### 一、安全：Pack 反向提权（审计 M-1，P0）+ 两处来源信任

- **Pack 反向提权收口**：此前第三方 Pack 的工具拿到的就是内核 `ctx`——不是"能不能读文件"的问题，
  而是**能不能关掉管它的那道门**（`ctx.permission.check = () => ({allow:true})` 一行即可）。
  现在给第三方 Pack 的 ctx 做**白名单裁剪 + 冻结**（`cfg` 去掉 `providers`/`io`/`permission`/`spawnTask`/`provider`），
  分档**只能收紧**（内置 → 第三方会重建），内核 ctx 不裁剪不冻结（否则误伤内置工具）。
  回归套件 `test/pack-ctx-privesc.js`（4 组）**已接入 CI**：改写 `permission`/替换 `provider` 全部无效。
- **账本来源签名 `ledger --sign-key`（ed25519）**：哈希链 + 封条的**全部输入都来自账本自身**、算法公开——
  改 `ok:false`→`ok:true`、逐行重算 `prev`、按新末行改写封条，**不需要任何密钥**，旧 `verify` 三项逐项通过。
  即旧 verify 只回答"自写入后没被随手改过"，回答不了**"是谁写的"**。签名落在**封条**上
  （规范载荷 runId/v/total/head/at），公钥指纹 `sigKey` 写进**链内**（否则只删封条就能伪装成"历史无签名账本"）。
  默认开启、密钥 `<home>/ledger-key.json`（600、原子写、**不并进 `credentials.json`**——凭证库的
  读-改-全量重写会顺手清掉它）；`LEDGER_VERSION` **保持 1**。`verify` 四态：
  有效 → 0；**无签名（历史账本）→ 0**（升级不得把历史账本判成坏账本）；**签名无效 → 非 0**；
  **无法验签 → 非 0**（"无法确认来源"不等于通过）。`verifyRun` 的 `ok` 含义不变，来源结论另放
  `provenance`/`trusted`——塞进 `ok` 会让所有旧调用点在没读新字段的情况下改变行为。
- **桌面版更新包来源签名校验（K-8 完整版）**：electron-updater 的 sha512 只说"字节与**同一份 feed**
  的清单一致"，控制 feed 的一方两边一起换——**不构成来源信任**。客户端内置公钥（**不从网络取**，
  从网络取等于没 pin），判据是纯函数 `decideUpdatePolicy()` → `install / warn-and-install / reject`：
  **有签名但验不过一律 reject**；**无签名默认 `warn-and-install`**（发布链路还没有签名步骤，
  默认 reject 等于一夜之间掐死所有存量用户的自动更新），UI + 日志都如实写"本次更新未验证来源签名"；
  `MINGDAO_REQUIRE_UPDATE_SIGNATURE=1` 转 reject 并**同时关掉 `autoInstallOnAppQuit`**
  （否则用户点"稍后"、退出时被拒的包照样会装上）。发布侧 `scripts/update-sign.mjs` 与客户端**同一实现**。
- **IDE 插件令牌（K-9）**：改存 VS Code `SecretStorage` / JetBrains `PasswordSafe`，
  **工作区级旧令牌一律忽略**（顺带堵掉"克隆一个仓库即注入 `mingdao.port`/`mingdao.token`"），
  结果分 `ok / unauthorized / unreachable` 三态——此前"只认 200"，401 被当成"连不上"，
  用户看不到真正的原因。

### 二、用户实测缺陷：权限模式 / 停止键 / 预设覆盖

- **WebUI「权限模式」显式选择被预设静默压过**（选了「自动」仍按只读跑，不报错、无提示）：
  优先级固化为**显式选择 > 预设建议 > `config.json`**，界面显示生效档位与来源（banner）。
- **停止键在等待权限确认时形同虚设**：服务端挂在一个 120 秒等待上，停止要等它自然到点。
  现在**解除挂起确认优先于超时**；前端所有停止路径收敛到唯一出口 `stopTurn()`（失败重试 3 次 + 可见提示）；
  权限确认遮罩不再盖住停止按钮，作废弹窗不再留在界面上。
- **内置预设「本地模型审计」写死 `permission: "readonly"`**：`permission` 是**覆盖**语义，
  等于把"建议"写成了"覆盖"。改为 `recommendedPermission: "readonly"`（**建议**语义），
  `label` 改「只读代码审计（本地模型）」——只读效果本来就由 `tools` 白名单保证（里面没有 `write`/`edit`）。
  `src/presets.js` 的字段白名单收下 `recommendedPermission` 并校验取值域；
  **`presetPermissionOverride()` 的反提权语义一字未改**（老/第三方预设仍可声明 `permission`，仍只拦"变宽松"），
  但在注释里写死纪律：**内置预设不得声明 `permission`**。
  `test/api-contracts.js` 新增三条契约断言（在列表里 / 透出 `recommendedPermission` / **不带 `permission`**）。
- **桌面版打包漏 `preload.cjs` + `update-verify.js`**：两个文件进 asar 的配置补齐
  （漏 `preload.cjs` = 桌面版前端桥整个失效）；设置面板「＋ 登记工作空间」接上目录选择器
  （v0.6.8 只接了主界面那条路，设置面板此前只能手打绝对路径）。

### 三、重构与守卫（审计 P1-1 第三刀 / M-8 第一批）

- `src/tools-flow.js`（新增）：工具编排两端——**可见性判据**（只读档 / 白名单 / 已用工具 / MCP 三态 / 顺序）
  与**回填正文**（原样 / 紧凑 JSON / 复用前缀 / 约束拒绝 / 截断且前缀不计入）抽成纯函数（P1-1 第三刀；
  前两刀为 `src/cost-guard.js` 的护栏前置判据与每轮决策）。
- **M-8 结构守卫收口第一批（15 处）**：7 处"跨行源码文本匹配"改**行为化**断言、8 处加固为**单源**守卫——
  守卫自己也会腐化，"文档里写了"≠"代码里做了"。
- 新增变异批次 `batch17`~`batch27`（含 `privesc`/`perm-mode`/`stop`/`preset` 四条针对性批次），
  总数 **157**；`test/e2e-schedule.js` 墙钟断言改为**按本机实测的自适应预算** +
  **进程内确定性**断言（写死 25s 曾在 Windows 腿假红）。
- 新增英文配置文档 `docs/CONFIG.en.md`；修两处已核实的中文文档勘误。

> 升级须知与已知边界（`recommendedPermission` 未接界面、老预设仍可 `permission`、
> 更新包签名默认仍 warn-and-install、Electron 真机点击未验证、账本签名不防同权限本机对手等）
> 见 `RELEASE-NOTES-0.6.11.md`。

## v0.6.10（2026-10-01）— 公开仓库不再出现"形似密钥"的字面量

> 补丁版，**零行为变化**：只改样例的写法与测试夹具。
> 来源：下游 PR #10（已合并）+ 它对"PR #1 暴露密钥"的澄清。

下游先报了"PR #1 暴露了密钥"。查证结论：那是 `app-<24 位 base62>` 这类**占位样例**（字母表顺序拼接，
不是任何真实凭据），但在公开仓库里长得就像密钥——会被密钥扫描命中，也会让人误以为仓库漏了真钥。

- `src/redact.js`：前缀表的 `sample` 改为**运行时拼装**（`sampleOf(prefix) = prefix + 'x'.repeat(24)`），
  与 PR #10 一致（该 PR 已合并）；表驱动断言的语义完全不变。
- 其余同类字面量一次清完：`test/smoke.js`（§11 掩码期望、§54c/§71/§112/§130 的样例）、
  `test/e2e-local.js` / `e2e-web.js` / `e2e-schedule.js` 的夹具密钥 → 统一用 `FAKE(prefix, n)` 拼装；
  新增 `test/fixtures/fake-secrets.mjs` 说明为什么不能用字面量。
- `docs/internal/` 里的下游反馈归档：样例改为 `<24 位 base62>` 形态说明。
- 全仓 `grep` 已无 `(app|dataset)-[A-Za-z0-9]{20,}` / `sk-[A-Za-z0-9]{12,}` 形态字面量。

**配套（仓库设置，代码之外）**：GitHub 端已开启 **secret scanning** 与 **push protection** ——
以后真有密钥被 push 会被直接拦下，而不是等下游来报。PR #1 的正文/评论已改写为占位形式、
来源分支已删除（PR 页面本身 GitHub 不提供删除接口）。

## v0.6.9（2026-10-01）— 下游反馈的脱敏缺口 + 文档债清偿 + 变异脚手架的平台假设

> 补丁版。三件事：**脱敏器漏 Dify 密钥**（下游实测反馈 + PR #1）、**第三方 v0.6.7 文档审计的逐条清偿**、
> 以及 CI 在 Windows 上**变异验证整批假红**的根因。变异验证本批 **6/6**（累计 **47** 条，
> 数字由 `scripts/doc-lint.mjs` 守卫）。逐条复现与处置见
> `docs/internal/AUDIT-v0.6.1-第三方报告登记.md` §3.43。

### 一、脱敏器：Dify `app-` 密钥原样漏出（下游反馈）

下游在"每人一把密钥私下分发"的场景里实测：同一份日志中 DeepSeek 的 `sk-…` 被掩成 `sk-***`，
而 **Dify 的 `app-…` 原样漏出**——**半掩比不掩更危险**，贴日志的人会以为"已经脱敏了"。
影响面是审计日志、WebUI 日志、以及用户会主动贴到公开渠道的**诊断包**。

修法不止补一行：前缀表以前散在 `redactSecrets` 里的若干行 `replace`，**每接一个厂商就多一个漏点、
而且漏了不会报错**（v0.6.3 漏 PEM/JWT/赋值式，这次漏 Dify，同一句话：**"表里有规则"≠"规则认得你正在用的那种 key"**）。
现在收敛成单一来源的 **`SECRET_PREFIXES` 表**，每行 `{vendor, re, mask, sample}`；
`redactSecrets` 只是逐行替换的循环。**每行必须带 `sample`**，由 `test/smoke.js` §130 的**表驱动断言**
验证"这一行真的认得它声称认得的形态"——新增厂商忘配或正则写错，测试当场红。

- 采纳 PR #1 的判据：`\bapp-[A-Za-z0-9]{20,}`（**不含** `-`/`_`，避免误掩 `app-deployment-config-2024`）；
- 同厂商的 `dataset-`（知识库 Key）一并补上（同源扩展，已在登记文档说明）；
- **刻意不做"高熵兜底"**：熵启发会对 sha256/会话 id/base64 大量误报，而"脱敏器误伤"的直接后果是**被人关掉**；
- 边界如实写进断言：`my-app-<长 base62>` 会被掩（`\b` 在 `-` 处成立）——fail-closed，刻意取舍。

### 二、文档债清偿（第三方 v0.6.7 文档审计，1 高 3 / 中 12 / 低 9）

- **重建 `docs/ARCHITECTURE.md`**（290 行）：旧版只提到 12/88 个模块、把已发布功能写成"路线图"、
  还把内置 762KB 官方 BPE 词表的精确分词写成"启发式、无分词器依赖"。新版覆盖 **88/88** 模块 +
  数据流 + **12 条已知边界（如实）**；
- **`PROVIDERS.md` 不再教用户把 Key 写进 `config.json`**（与三处"绝不写 config"的承诺直接冲突）；
- **英文入口**：新增 `README.en.md`（定位 / 3 步上手 / **安全模型表：机制 + 边界逐行** / 命令索引）
  与英文 `SECURITY.md`（私密披露渠道、范围、8 条部署加固清单、已知边界）；语言政策写进两个 README；
- **`@stable` API 表生成**：旧表只列 32/70，且完全没有 Pack API v1 与约束引擎（下游 Pack 作者最需要的面）。
  新增 `scripts/gen-api-table.mjs` 从 `src/index.js` 生成（现 **70 `@stable` + 19 `@experimental`**）；
- **内部过程文档不再随 npm 分发**：19 个计划/评估/审计登记移到 `docs/internal/`，
  `package.json` 的 `files` 只列用户面文档（此前 `npm i -g` 会把 ~500KB 内部策略与审计散文装进 `node_modules`）；
- 其余逐条：`PACK-API` 给未实现的 `require-citation` 打标、`CONFIG` 的 Host 例外与审计轮转口径、
  README 的 CI 矩阵/模型 id/零依赖口径/目录树、`--help` 补齐 `batch`/`cost`/`pack`/`mcp`/`ledger replay`/`sync` 子命令、
  删掉仓库根那个被 commit 的 4 字节垃圾文件 `1200`、`install.sh` 不再推荐（且**运行期拒绝**）`curl … | bash`、
  新增 `CONTRIBUTING.md`/`CODE_OF_CONDUCT.md`/issue 模板/PR 模板/dependabot；
- **新增文档守卫 `scripts/doc-lint.mjs`（8 项，已接入 CI）**：相对链接、子命令覆盖、PACK-API kind、
  模型 id、**ARCHITECTURE 是否覆盖全部 src 模块**、变异总数、API 表一致性、只读工具集合。
  报告只建议"加两个守卫"，这里做了 8 项——上面每一条漂移都能被机械判定，留给人肉复查才是浪费。

### 三、变异脚手架的平台假设：Windows 上整批"变异点未找到"

v0.6.8 的 Windows 腿红的**不是产品**，而是第 13 步的变异验证：4 个批次 7/8、6/10、9/10、12/13，
原因清一色 `变异点未找到`。根因：多行锚点用 `'\n'` 拼，而 Git for Windows 默认把工作树检出成 CRLF
→ `includes()` 永不匹配（单行锚点全过，相关系数 100%）。

- `test/mutate/lib.mjs`：匹配前做行尾归一化，**还原时写回原始字节**（跑完工作树 sha256 不变）；
  `suite()` 的临时目录改用 `os.tmpdir()`；`run.mjs` 增加行尾归一化自检（删了它任何平台当场红）；
- 仓库级配套：新增 **`.gitattributes`（`* text=auto eol=lf`）**。本仓测试与文档守卫大量按 `\n`
  匹配源码文本，CRLF 检出已**四次**造成假红，钉死 LF 是这一类的根治。

## v0.6.8（2026-09-30）— v0.6.7 审计收口（外圈质量洼地）+ 桌面版目录选择器

> 补丁版。来源：第三方 v0.6.7 审计报告（50 项：1 严重 / 9 高 / 22 中 / 18 低）与文档专项报告，
> 以及负责人在桌面版实测后提出的交互要求。报告对项目缺陷模式的总结值得原样引用：
> **「检测能力很强，收口环节偏弱」**——检测到**局部**事实后升级成**全局**结论。
> 本版按「局部失败 → 局部影响」逐条收口；变异验证 13/13（本批累计 41 条）。
> 逐项复现见 `docs/internal/AUDIT-v0.6.1-第三方报告登记.md` §3.42。

### 一、K-1（严重）：hook 的"载荷是否送达"判据不可靠 → Windows 上合规 hook 被误拦

`src/hooks.js` 用 `child.stdin` 的 `'finish'` 事件判定"载荷已交给内核"，注释还写着"这个判据不依赖事件先后"。
实测它在 **Windows 命名管道上不可靠**：Node 24.14.0 下 40 次复现 **0 次通过**（24.21.0 才 40/40），
于是「载荷已送达」被误判成「未送达」→ 任何读 stdin 的合规 hook 在大文件写入时都被拦，
测试/发布链路在 Windows 上断裂。

现在改用**可计量的证据**：写入回调（**必须判 `err`**）交付的字节数 ≥ 载荷字节数。
本机探针：300KB 载荷下读 stdin 的 hook 收到 **307,296 字节 = 我们发出的字节数**并放行；
不读 stdin 的 hook 明确 `block`（理由 `write EPIPE`）。
顺带修掉一处 fail-open——Node 的写回调**出错时也会被调用**，不判 `err` 会把 EPIPE 当成送达成功。

### 二、K-3/K-4（高）：一个坏字节毁掉整段输出

严格 UTF-8 解码一抛错就把**整个缓冲区**按 GBK 重解：一个被截断的多字节序列或网络噪声字节
（0xFF）能让 360KB 合法中文全部变乱码（报告实测 `输出.includes('测') === false`）。
现在分层：严格 UTF-8 成功即用；失败时看**首个非法字节之前**的合法多字节序列数（≥2 → 非致命 UTF-8，
坏字节只影响自己，输出里 1 个 `U+FFFD`）；否则才按 GBK 解（Windows `cmd.exe` 输出仍然正确）。
断言改为**逐字保真**（比"含某个字"强：整段按 GBK 解时 300 字里可能碰巧命中）。

### 三、K-5/K-6/K-7（高）：三道能"假绿"的质量门禁

- **K-5**：V8 覆盖率数据里的 `file://` URL 用 `replace('file://','')` 解路径——Windows 上留下 `/D:/…`，
  分母恒为 0，脚本打印 `0%（0/0 行）`。改用 `fileURLToPath`；且**分母为 0 即失败**（数据采不到 ≠ 覆盖率低）。
- **K-6**：未加载的文件此前被**直接从分母剔除**——"少测一个文件"反而让覆盖率更好看。
  现在分母 = `src/**/*.js` 全部文件，未加载的按 0 计入并逐个列出。
- **K-7**：strict 棘轮走 `npx tsc`——`npx` 会去网上找 `tsc` 存根，**工具缺失被算成 0 错误**。
  改用仓库内 `node_modules/typescript/bin/tsc`，缺失即 exit 1。
- **M-6**：变异脚本的切片边界取"文件里第一处收尾标记"（可能在节之前 → 空切片 → 生成的脚本
  一条断言都没有，变异验证变假绿）。改为**本节之后的第一个节头**，并断言切片里必须有实质断言；
  同时把**变异套件接入 CI**（报告点名的欠账：「发布说明写 28/28，但 CI 从不跑它」）。

### 四、K-2（高）：IDE 插件的命令注入

- **JetBrains**：`sh -c "nohup ${s.binary} web ${s.port} >/dev/null 2>&1 &"` ——binary 里填
  `x; rm -rf ~ #` 就是一次真实命令注入（Windows 分支经 `cmd /c` 同样会被再解析）。
  改为 argv 数组直接 `ProcessBuilder(binary, "web", port)` + 输出丢弃，注入面归零。
- **VS Code**：`getConfiguration('mingdao').get('binary')` 会返回**工作区级**的值，而工作区级设置来自
  被打开仓库的 `.vscode/settings.json` ——恶意仓库填 `"mingdao.binary": "./payload.sh"`，
  用户点一次「启动服务」就执行了仓库自带的程序。现在只读 `inspect().globalValue`（用户级），
  并拒绝工作区内的相对路径，`spawn` 显式 `shell: false`。

### 五、K-8 的两处廉价部分 + 桌面版目录选择器（负责人要求）

- 窗口内导航此前放行 `http://127.0.0.1:` 的**任意端口**（本机常有别的服务），现在钉死到本窗口端口；
  外链 `openExternal` 此前不校验协议（`file:`/`smb:` 会被交给系统），现在限 http(s)。
- **登记/添加工作空间时弹系统原生目录选择器，默认停在当前用户家目录**：
  新增 `desktop/preload.cjs`（contextBridge **只**暴露 `pickDirectory`/`isDesktop`）+
  `ipcMain.handle('mdh:pick-directory')`（`dialog.showOpenDialog`，`defaultPath = os.homedir()`）；
  前端优先用原生选择器，浏览器场景回退内置弹窗且起点同样是家目录；
  `/api/fs-browse` 不带 `dir` 时默认家目录并在响应里带 `home`；弹窗新增「🏠 用户目录」按钮。
  **踩到并修掉一个真坑**：`desktop` 是 `"type":"module"`，而 `sandbox: true` 下 Electron 不支持 ESM preload
  —— preload 必须是 `.cjs`。

### 六、桌面版实测日志的读法（负责人提供）

`~/Library/Application Support/mingdao-desktop/logs/mingdao.log` + `~/.mingdao/logs/web-server.log` 显示
v0.6.7 在真机上是好的：自动更新已到 0.6.7、4 个回合正常完成（含 17–43 分钟的本地长任务）；
唯一一条 `网络请求失败：fetch failed` 是模型端点瞬时不可达——`isTransient` 命中后已退避重试 2 次
（1s+2s，与日志里 3 秒的窗口一致）后如实报错。**这不是丢数据**，但错误信息不够可操作（第三批登记）。

## v0.6.7（2026-09-30）— 三份 v0.6.6 审计报告收口（出网单一口径 / 账本与计费诚实性 / 安全面中危 + P3 速修）

> 这一版**只做正确性与安全**，零新功能。内容是三份第三方报告（全量代码审计、第六轮复审、
> 安全与质量审计）的共同头号发现与其 v0.6.7 建议范围。三份报告独立地把
> 「**同一规则多份实现 → 最弱的那份说了算**」指为本项目安全缺陷的唯一共性根因——
> 本版的四个批次正是按这条根因收口。
> 每批走「**先复现 → 定级 → 修复 → 回归断言 → 变异验证断言本身**」；
> 变异验证脚本首次**入库**（`test/mutate/`，报告一 S-3② 的欠账：此前"7/7"是手工过程，谁也复现不了），
> 本批累计 **38 条**变异全部被抓到（其中 3 条曾被指出是"假绿"，已收紧后重验）。
> 逐条复现与机制核实见 `docs/internal/AUDIT-v0.6.1-第三方报告登记.md` §3.41。

### 一、出网收成一条管道（报告一 C-1/H-1、报告二 P2-2、报告三 P1）

- **`fetch` 工具此前自己维护了一份更弱的 SSRF 实现**：DNS 复检的 catch 是**放行**（fail-open）、
  校验用 `lookup()` 而连接由 undici **再解析一次**（DNS rebinding 窗口）、元数据只按主机名判。
  而 `safe-fetch.js` 早在 BUG-057 就把这三条修好了（fail-closed + 把已校验 IP **钉给连接层** + 逐跳复检）
  ——只是没同步到 fetch 工具。`fetch` 属只读免确认工具，提示注入经网页内容即可触发完整攻击链。
- 现在：新增 `src/ssrf-guard.js` 作为**判定与钉扎的单一来源**（IPv4/IPv6 全形态、IPv4-mapped、
  NAT64、zone-id 与解析不出的形态一律 fail-closed），`runFetch` 整条走 `safeFetchText`，
  `tools/fetch.js` 只保留工具契约并再导出**同一个函数对象**。
- **出网闸门盲区**（报告三 M1）：`safe-fetch` 走 `node:http(s)`，完全绕过只钩 `globalThis.fetch` 的闸门
  ——「skill 下载 / registry 拉取 / 模型发现」三条自动出口既不受 block 拦截也不进出网账本。
  现在 net-guard 暴露 `guardEgress()`，safe-fetch 每跳显式过闸 + 记账（与 `sync.js` 的既有做法同款）。
- **`fetch(Request, init)` 静默降级成空 GET**（报告二 P2-3）：带 `{signal}` 的常见写法会丢掉
  method/body/headers → 现在逐字段合并，服务端收到的是 POST + 正文。
- **跨 origin 只剥三个头**（报告一 M-4）→ 改**反向白名单**：没被点名的头一律不跨源
  （`x-api-key` 这类自定义凭据头此前会原样送给重定向目标）。

### 二、账本与计费诚实性（报告一 H-3/H-4/M-10、报告二 P2-1、登记 §3.39①）

- **账本结局口径分裂**（报告二 P2-1）：`runEnd` 在 finally 里拿不到返回值，只能用 `finish` 重算，
  于是跑满步数时返回值 `capHit:true` 而账本记 `done/capHit:false`；`'max_steps'` 是**死条件**；
  截断方向还反向分裂。现在 runTurn 内只有一个 `outcome`，所有出口写它、账本与返回值都从它取。
- **费用护栏读失败当 0**（报告一 H-3）：此前经宽松读取（`catch → []`），"文件存在但读不出来"
  被当成今日 ¥0 → 护栏放行且无告警。新增严格读取：ENOENT 是 0、"读不出来"是 **null**（护栏降级 + 告警）。
- **usage 缺失记 ¥0**（报告一 H-4）：网关不回 usage 时这回合在账上"不存在"，三档护栏全部失明。
  现在记 `cost:null + usageUnknown`、账本带 `usageUnknown` 字段、护栏给出"今日 N 次用量未知"的可见提示。
  **「未知」绝不等于「0」**。
- **Batch 通道**：失败/取消/超窗/轮询失败四条路径此前**一条记录都不写**（账单在涨、账上没有这笔），
  现在记「用量未知」；且 Batch 提交前**也要过费用护栏**（block 档直接拒绝，服务端零请求）。
- **降级不是免检通道**：`action:'downgrade'` 此前完全不看在途费用（单回合可烧穿日限），
  现在换上便宜模型后按同一口径复查，仍超限即停。

### 三、安全面中危（报告一 H-2/H-5/M-1/M-2/M-3/M-5）

- **脱敏器不认带引号的键**（`{"api_key": …}`、`{'api_key': '…'}`）→ 明文进审计日志与诊断包。已修。
- **凭证写用宽松读**：`credentials.json` 损坏时，一次 `init` 或 WebUI 设 Key 就会**清空其余全部凭据**。
  现在写函数内置严格读、损坏即拒绝写，且三个入口把失败**说出来**。
- **deny 拆段**补上命令替换/子 shell/`
`/续行；`denyStrict` 下 `sh -c '…'` 这类包装执行**直接拒绝**
  （deny 规则看不穿参数里的真实命令）。
- **bash 子进程 env 词表**与脱敏器共用同一来源——此前漏了 `key` 段，`OPENAI_KEY`/`GITHUB_KEY`
  会原样透传（一条 `env` 就进模型上下文）。
- **ReDoS 判定单一来源**（新增 `src/regex-safety.js`）：约束引擎此前只看嵌套量词，
  `(a|aa)+`、`(a|a?)+`、`((a|ab)x)+` 装载即通过（实测 28 字符可卡死进程）；grep 另有一份不完整实现。现在三处共用。
- **`workspaces set` 存未归一化路径** → 登记一个合法目录后把符号链接改指向 `/`，围栏整体塌陷（登记 P1-21 的 set 入口）。

### 四、P3 速修与测试基建

- `redactDeep` 对象键数无上限（10 万键对象拖慢每次写账本）、`/memory add` 裸 `appendFileSync`
  （0644 且无日期戳）、worker 的 ask 判定漏对象形态 `{mode:'ask'}`、`pack new` 写进**不在发现路径**的
  `cwd/packs`、自定义 Provider 模块按 `Date.now()` **无限重载**（ESM 缓存按 URL 计）、
  `clampText` 裸 slice 可切出半个代理对、schedule **锁内**做同步 `ps`/`killTask`（持锁数秒 → 等锁方超时）、
  share-accept 的会话文件写在**锁外**且非原子写、会话 id 同秒碰撞静默覆盖。
- **变异验证入库**：`test/mutate/`（`node test/mutate/run.mjs`）。这是报告一点名的欠账：
  「项目在发布说明里写变异验证 7/7，但全仓没有脚本，**谁也复现不了**」——与项目自己
  「守卫必须可回归」的要求不一致。现在每批一个脚本，条目写清「改坏什么 → 期望哪条断言抓到」。

## v0.6.6（2026-09-23）— 补丁版：Windows 测试门禁收口（bench 静默空转 / 调度接管延迟 / 软链用例假失败）

> 这一版**只做正确性**，零新功能：内容来自第三方对 v0.6.5 的技术评估报告 §4.1–§4.3。
> 三处都是同一形态——**CI 五腿全绿，但在标准 Windows 账户上跑不起来**，也就是"门禁本身在真机上是空的"。
> 每处都走「**先复现 → 定级 → 修复 → 回归断言 → 变异验证断言本身**」，变异验证 **7/7**
> （把每处修复逐个改回缺陷，断言当场失败）。
> 逐条复现结论与机制核实见 `docs/internal/AUDIT-v0.6.1-第三方报告登记.md` §3.40。

### 一、bench 的 214 条断言在 Windows 上从不执行（评估 §4.3）

- `test/run-all.mjs` 是 `npm test` 与 `npm run coverage` 的入口。Node ≥18.20.2 / 20.12.2
  （CVE-2024-27980 那批修复）起，**spawn `.cmd`/`.bat` 而不开 shell 会同步抛 EINVAL**；
  此时 ChildProcess 根本没被创建，`child.on('error')` 永远收不到，Promise 直接 reject →
  汇总器崩溃，前面套件的失败详情与汇总表一起丢失。后果：**bench 五套（214 断言，含"省钱只降不升"
  的基准回归）在 Windows 上从未运行过**。
- 为什么 CI 是绿的：run-all 的唯一自动化入口 `npm run coverage` 只在 **Linux + Node 20**
  那条腿上跑，Windows 腿从不执行它。
- 修复：win32 给 spawn 加 `shell: true`，并把同步启动路径包进 `try/catch`（记为套件失败，
  不崩汇总器）。该失败模式只在 Windows 出现（POSIX 上 spawn 不存在的 `.cmd` 是异步 ENOENT），
  本机无法行为级复现，故补**源码级守卫**（§125）并如实标注验证层级。

### 二、被接管后旧 daemon 最坏 60s 才退出（评估 §4.2，主审复现）

- `every` 型任务的等待是**一整段** `min(max(nextRunAt−now, 1s), 60s)` 的 sleep，期间不查租约。
  探针实测（`--every 60s` + 预热 5s 让 sleeper 进入等待片，再篡改 pidfile 租约）：
  **旧 daemon >40s 仍存活**；修复后同一探针 **4.0s 退出**。虽然不会双跑（唤醒后才查租约），
  但这 60s 窗口里新旧 daemon 会交错操作同一批调度状态——它同时是 e2e-schedule 租约用例
  在标准 Windows 账户上确定性失败的根因（用例只等 20s）。
- 修复：`every` 与 `once`（**同一处缺陷的第二个入口**，报告只点了 `every`）都改走
  `waitGuarded(…, 3000)`——≤3s 切片、逐片复查租约，最坏接管延迟 60s → **≈5s**
  （监督轮询 2s + 一个等待片 3s），语义不变（睡够才继续）。

### 三、软链用例把"没抛错"当成"建出了链接"（评估 §4.1）

- 未开开发者模式/非管理员的 Windows 上（Node 通常抛 EPERM；某些受限或沙箱文件系统会
  **静默把建链请求降级成普通文件**），`try { fs.symlinkSync(...) } catch {}` 只判"抛不抛错"
  ——于是用例实际测的是"读/写一个普通文件"，断言必然失败；而 CI runner 有管理员权限能建真链，
  所以长期是绿的（v0.2.5 的 `%TEMP%`⊂`%USERPROFILE%` 是同一类事故）。
- 修复：新增 `makeRealSymlink()` 能力探测（建链后用 `lstat().isSymbolicLink()` **复核**），
  替换**全部 6 处**软链用例（报告只点了 2 处）；建不成显式打印「⚠ 跳过」，绝不假装测过。
- 反向自检（§125）：`test/smoke.js` 里再出现裸 `fs.symlinkSync` 即测试失败。

### 四、围栏判据平台无关化（评估 §4.1 后半，采纳其建议）

- `withinRoot(root, target, depth, io = fs)`：导出并支持注入 fs 实现。
- 新增 `test/smoke.js` §124：用桩 fs 覆盖 **悬空指向围栏外（拒）/ 悬空指向围栏内（放行）/
  链接成环（有界拒，断言 readlink 调用 ≤20 次）/ 新建文件（放行）/ 根与子路径（放行）**
  ——**任何平台都跑**；另加探测器自身的桩测试（静默降级 / 真建成 / EPERM 三种环境）。
  符号链接围栏是安全边界，**不该由"机器有没有开开发者模式"决定它是否被验证**。

### 五、流程补强

- `docs/RELEASE-CHECKLIST.md` 新增 §1.3「Windows 实机验收」：**在未开 Developer Mode 的普通
  Windows 账户上 `npm test` 必须全绿且产出汇总表**，并写明两次"CI 绿而实机红"的事故与成因。

## v0.6.5（2026-09-22）— 补丁版：三条越权链收口（悬空软链写逃逸 / `pack info` 执行未信任代码 / 改 API 地址外带 Key）

> 这一版**只做安全**，范围由负责人指定：独立审计报告（8 名审计员、58 项发现）里**唯三的
> 越权／任意执行链**，外加把这三条钉死的回归断言。其余发现按报告 §10 的优先级排队，
> **不在本版范围内** —— 补丁版的价值就在于"可整包升级、风险面收敛"，掺进功能修复就失去这个性质。
> 审计报告本体随交付提供（含 55 项**尚未修复**的问题，故不随仓库发布）；
> 已修部分的机制、复现与变异验证记录在 `docs/internal/AUDIT-v0.6.1-第三方报告登记.md` §3.39。
> 四条修复都走「**先复现 → 定级 → 修复 → 回归断言 → 变异验证断言本身**」，
> 变异验证 4/4 全部被抓到（把修复逐个改回去，断言当场失败）。

### 一、悬空符号链接可以把写操作送出工作目录围栏（P0-1，主审已复现）

- `withinRoot()` 用 `realpathSync` 归一后做前缀比较，而 `realpathSync` 对**目标不存在**的链接抛
  `ENOENT` —— 旧实现于是回退到"只比较字符串路径"，判定**链接本身**（而非它的目标）在工作目录内并放行；
  随后 `writeFileSync` **跟随链接**把文件建到围栏之外。实测：工作目录里放一个
  `link.txt -> /tmp/out/created.txt`（目标不存在），`write link.txt` 返回成功且围栏外文件真的被创建。
  同一条路径 `read` 会被拒 —— 读写判定不一致，不是设计取舍。
  可覆盖 `~/.ssh/authorized_keys`、`~/.zshrc`、`~/.mingdao/config.json`，`auto` 档下无人工闸门。
- 修复：`realpathSync` 失败时不再"上跳一级猜"，改判 `lstatSync` —— 是符号链接就 `readlinkSync`
  解析目标后**递归**判定，并加 16 层深度上限（链接成环**有界返回 false**，不再可能无限解析）。
- 断言同时钉住反向用例：**悬空但指向围栏内**的链接必须照常可写 —— 修复不能退化成
  "凡悬空链接一律拒绝"，否则会误伤"先建链接、后建目标"的正常工作流。

### 二、`pack info` 执行未信任 Pack 的代码（P0-2，主审已复现）

- v0.6.2 修"clone 一个仓库 → 跑个子命令 → 任意代码执行"时，把信任门加在了 `mountPacks` 这条路径上，
  `pack list` 也会正确显示「⛔ 未信任（不挂载）」并给出 trust 指引 —— 但 `pack info`
  （帮助文本第 15 行主动推荐它）直接 `loadPack` → `import pack.mjs`。
  于是"换个子命令就能执行"：未信任第三方代码以**完整 Node 权限**在同进程跑（可读
  `~/.mingdao/credentials.json`、可出网）。
- 修复：`info` 分支在 `loadPack` 之前判 `found.gate`（与 `mountPacks` 同口径），未信任则打印
  「为什么（完整 Node 权限）+ 怎么办（`mingdao pack trust <目录>`）」并以非 0 退出。
- 断言钉住三点：未信任不执行、拒绝理由要点明"未信任"、**显式 trust 后必须恢复可用**
  （门挂在信任状态上，不是"永远拒绝"）；另外钉住"信任后内容一变即失效"的既有语义。

### 三、改 API 地址＝把已存储的 Key 交给谁（P1-20，主审已复现）

- `setBaseUrl` 是**凭证级操作**，但旧实现只校验地址格式不看凭证：回环绑定（默认）下
  `validateRemoteUrl` 的私网校验**整段跳过**，任意调用方（无令牌模式下＝同机任意进程）
  三步就能把**已存储的完整 API Key** 骗到自己的端点：① `POST setBaseUrl` 指向
  `http://127.0.0.1:<攻击者端口>/v1` ② 任意一次 `/api/config` 清 provider 缓存 ③ 触发一次对话。
  实测攻击者端点收到 `Bearer sk-victim-FULL-SECRET-…`。而 `GET /api/models-config` 只回脱敏 Key
  （`sk-vic…3456`）、凭证文件 0600、`~/.mingdao` 0700 —— **这条链把三层保护一起绕过**；
  且改动是持久的，受害者后续每次对话都继续把 Key 发给攻击者。
- 修复：新增 `endpointChangeGuard()` —— 该 Provider **已有存储 Key** 且本次改动会改变目的地
  `origin` 时，必须在同一请求里重新提交该 Key（SHA-256 摘要比对），否则返回 `{needKey:true}`；
  WebUI 收到 `needKey` 后用隐藏输入提示补输并自动重试一次。
  判据是"**目的地变了**"而不是"字符串变了"：同 origin 只换路径（本机模型 `/v1` → `/v2`）照旧放行，
  该服务商本来就没有 Key 时也不受任何影响（没有可外带的秘密）。
- **同类第二个入口一并收口**（修复期间新发现，主审复现）：「修改」已有自定义模型
  （`updateCustom`）同样会把该模型已存 Key 发往新地址 —— 实测攻击者端点收到
  `Bearer sk-victim-CUSTOM-KEY-…`。它用的是同一个 `endpointChangeGuard`；
  `addCustom` 不需要这道门（它的 Key 来自同一请求，没有已存秘密可被劫持）。
  这条回归断言是**行为级**的：先断言正常端点真的收到了 Key（证明这条链平时是通的，
  而不是"因为链坏了所以没外带"），再断言改向被拒后攻击者端点**0 次访问**。

### 四、验证与边界

- 新增 `test/smoke.js` §123（220 行断言），覆盖上述四条 + 反例保护 + 环状链接有界返回；
  变异验证 4/4：把每处修复逐个改回缺陷，断言当场失败。
- **如实声明边界**：`test/` 里钉住的是**行为级**链路（起真实 WebUI + 真实凭据文件 + 打桩端点），
  但 UI 交互本身（补输 Key 的弹窗）在无浏览器环境下只能做**源码级**断言，已在断言里标注层级。
- 本版**未**处理的相邻项（避免"看起来修完了"）：同一"改端点即外带凭证"的类别里，
  `workspace.js` 的符号链接"注册后改指向"（报告 P1-21，审计员复现）仍按原样存在 ——
  它是另一个机制的同类越权，已列入报告 §10 的下一批第一项。

## v0.6.4（2026-09-21）— 第三方审计九批收口（凭据 / fail-open / 合规空转 / 数据损失 / Web / 供应链 / 并发 / 计费）

> 这一版**不掺新功能**：内容是 v0.6.1 三份第三方审计报告与 v0.6.2 自审报告的**收口修复**（九批）。
> v0.6.3 发布说明「已知边界」里列的那批条目，大部分在本版处理掉了。
> 每批都按「**先复现 → 再定级 → 修复 → 回归断言 → 变异验证断言本身**」推进；
> 复现记录、被推翻的报告结论与自我更正逐条写在 `docs/internal/AUDIT-v0.6.1-第三方报告登记.md`（§3.28–§3.35）。

### 一、凭据暴露面（批一）

- **凭证库损坏后静默清空其余凭据**（实测复现，本批最严重）：`loadCredentials()` 把「文件不存在」
  与「解析失败」都当成 `{}`，而 key 的写路径是「读 → 改一条 → 全量重写」——截断一个字符后再
  `key set`，**其余凭据全部消失且打印成功**。新增严格读取（区分 ENOENT 与损坏，并容错
  PowerShell 写的 BOM：那是可解析的，不该被当成损坏而永久拒绝写入）；三个写路径读不出来即
  **拒绝写**并退非 0，原文件原样保留供人工抢救。
- **会话/记忆/任务文件 0644 且正文含明文密钥**（同仓账本/审计/凭据早已 0600，同模块两套口径）：
  新增 `appendFilePrivateSync` / `atomicWritePrivateSync`（创建即 0600 + **每次写补 chmod 自愈**，
  因为 mode 只在创建时生效），落到 session / memory / cachestats / workspace / session-index /
  schedule / tasks / ledger 共 10 处；相关目录补 0700。
- **会话原文不脱敏就上传云同步**（自动同步默认开启，粘贴过的密钥会明文上传）：
  推送前过 `redactSecrets`——本地文件保持原样，远端与其它设备只拿掩码版；
  并把「上传前已脱敏」的会话数告诉 CLI 与 WebUI。
- **脱敏器自身漏了 PEM / JWT / 赋值式**（不补上，上面两条就是虚假安全感）：赋值式改为
  **按名字分段判定**（`_`/`-` 分段后任一段是密钥词即掩码），覆盖 `AWS_SECRET_ACCESS_KEY=`、
  `MY_TOKEN_V2=`、`x-api-key:`；补 PEM 私钥块、JWT、GitLab `glpat-`；同时反向断言「不误伤」
  （普通中文、`max_tokens: 4096`、JSON 配置、`monkey=` 一律不动，`Bearer <token>` 只掩 token）。
- **自建 registry 允许明文 http**：索引里的 sha256 与正文**同源自证**，TLS 是这条链上唯一的
  外部信任锚 → 非回环的 http 与其它协议一律拒绝（回环仍允许，便于本地开发）。

### 二、安全 fail-open（批二）

- **预设「未提权」分支把 `allow`/`deny` 整体丢掉**（实测）：`{mode:'auto', deny:['fetch:*']}`
  配预设 `permission:'readonly'` → 只读档下 fetch 禁令**静默消失**，方向是**放宽**权限，
  与该函数「只能收紧」的意图相反。改为对象进对象出（只改 mode，保留 allow/deny）。
- **hook 载荷写失败被当成「空输出 = 放行」**（实测）：v0.4.6 为防崩溃加的
  `child.stdin.on('error', () => {})` 只吞不报，而本模块把空输出当放行 → 本该拦截的策略静默通过。
  收口为「**载荷没送到且 hook 无输出 → 按 hook 失败处理（fail-closed）**」；若 hook 仍给出
  输出（它本就没打算读 stdin）则尊重其判定，避免误伤。
- **completeness 的「缺失」哨兵只认中文「未提及」**（实测）：英文/多语种会话里模型写
  `not mentioned` / `N/A` / `unknown` 判不中 → **必填项红线因为语言而静默停止生效**。
  改为保守的多语种哨兵集合并支持约束自声明 `missingValues`；**刻意不含 `无`/`none`**——
  医疗等域里「过敏史: 无」是有效数据，当缺失会误拒。
- **deny 的「硬拦截」——先纠正报告的前提**：报告称「deny 命中后按 y 仍可放行」与文档矛盾。
  核实：**不矛盾**，`docs/CONFIG.md` 明确写着「同意即放行」（v0.4.6 有意加的"不再静默拦截"）；
  与文档不符的是**代码注释**。故不推翻文档化行为，改为三件事：① 新增 **`denyStrict: true`**
  显式选择硬拦截；② 放行提示**点名命中了哪条规则**（知情同意）；③ 注释与文档对齐。
- **`mcpEnvFilter=false` 会把整机凭据交给每一个 MCP 服务器**（多为 npx 拉来的第三方进程）：
  核实**默认是过滤**（未发现默认关闭路径），不改显式配置，改为**一次性告警**点明后果
  并指向更窄的 `mcpEnvKeep`，同时加断言锁住「默认必须过滤」。

### 三、合规静默失效（批三）

共同形态是「不报错、不崩溃，只是主打能力实际空转」。

- **约束事件无 `id`**：账本（`agent.js`）与回放（`replay.js`）两个消费方都读 `id`，
  而 `event()` 只产出 `constraint` → 每次被红线拦下，「是哪条红线拦的」**恒为 null**。补 `id`。
- **`confirm` 从不求值**：它是 `KINDS` 成员、能过装载校验、会计入 `size`（于是 `active=true`），
  却落进 output 桶被 `kind !== 'output-forbid'` 跳过。改为真正求值：权限放行之后仍走
  `io.confirm`，答否或拿不到交互通道（`-p` / 调度 / 子 Agent）一律阻断；回放无交互通道，
  单列 `confirm-required` 如实报告而不是静默算通过。**连带自查出顺序陷阱**：`confirm` 与阻断类
  同轮求值会让「`confirm` 写在 `tool-deny` 之前」遮住 deny → `checkPreTool` 改为两遍，
  先阻断类再 confirm；`packs.js` 同时要求 `confirm` 必须带 `tool`（不带则恒不命中 = 永不生效的红线）。
- **CLI 回放恒假阴性**：命令分发发生在挂 Pack 之前 → 约束恒空 → `ledger replay` 恒报
  「没有任何生效的领域约束」，当 CI 门禁时**恒通过**。replay 分支按启动路径同口径挂 Pack。
- **`--json` 恒失效**：布尔开关是取值型解析、写在末尾取不到值 → 恒走人读分支。
  布尔开关与取值型参数分开解析。
- **失败路径退 0**：`diagnose` 的 `[错误]`、`ledger` 的非法 runId / 找不到账本 / 未知子命令、
  `key` 与 `net` 的未知子命令统一退 1（报告点名的 `update.js` 经复核**不成立**，
  那是子命令劫持防护的设计行为）。

### 四、静默数据损失（批四）

共同形态是「没有报错，数据就是少了一部分」，都发生在并发或多进程场景。

- **配置「读不出来」被当成「没有配置」**：改坏一个字符后跑 init / 桌面首启，
  `customModels` / `mcpServers` / `sync` / `net` / `costGuard` 会被全新对象**整文件覆盖且不备份**。
  新增 `readConfigStrict()` + `quarantineCorruptConfig()`（改名备份而不是覆盖 + 明确告警），
  CLI 向导与桌面首启前先隔离；顺带修掉「带 BOM 的合法 JSON 被误判为损坏」与
  「同秒两次隔离时备份互相覆盖」。
- **手动 `/compact` 用追加落盘**（文件近乎翻倍、`-c` 恢复后历史重复），而自动压缩走的是
  原子重写——同一件事两套口径，统一到重写。
- **压缩后不清读取去重缓存**：正文已被摘要替换，缓存仍说「你看过」→ 模型只拿到占位串。
  压缩成功路径与 `/compact`、`/clear` 都清缓存。
- **费用明细追加在锁外**：A 追加 → B 追加 → A 锁内读到含 A 的快照并替换，B 那一行被覆盖；
  追加与轮转收进同一把锁。
- **审计日志轮转窗口吃行**（审计是合规证据，丢一行等于证据链有洞）：与 cachestats 同法。
  Web 日志跑在请求路径上，加同步锁会引入阻塞 → 改为**改名式轮转**（整文件 rename + create
  语义），没有读-改-写窗口因此不需要锁。

### 五、Web 攻击面（批五）

- **符号链接逃逸（P0-3，实测复现）**：围栏只做 `path.resolve` 前缀比较，而 `statSync`/`readdirSync`
  **跟随符号链接** → `ln -s / <家>/escape` 即可任意目录枚举，再 `POST /api/workspaces` 登记
  就让 Agent 的 bash/write/edit 整体跑到围栏外。改为按 **realpath** 判定，且**目标与允许根
  两边都归一化**（只归一化一边会误判合法目录，macOS `/var`→`/private/var` 即是实例）；
  目标不存在时回退到最近存在祖先；直接访问链接路径也 403。报告的另一半（readdir 不过滤链接条目）
  实测**不可利用**（`Dirent.isDirectory()` 对链接本就是 false）——已在注释里如实写明，
  不把它当防线，断言也换成能真失败的那条。
- **回环绑定整段跳过 SSRF**：元数据端点改为**无条件拒绝**（`isMetadataHost` 单一来源，
  `allowPrivate` 也不放行）；刻意**不采纳**「CGNAT 段无条件拒绝」——100.64/10 正是 Tailscale
  地址段，无条件拒绝会打断真实自托管用法。
- **无令牌 + GET 有副作用可被跨站盲打**：引入 `Sec-Fetch-Site` 判定，cross-site / same-site
  一律 403（覆盖 `<img>`/no-cors 盲打，含「读取即删除」的 `GET /api/draft`）；
  Origin 校验扩展到所有方法。**不采纳**「回环也强制令牌」（桌面版本就随机生成令牌，
  强制会让 CLI 日常用法每次回终端取令牌），改为启动横幅明说「本机信任模式」并如实登记残留。
- **自定义 Provider 名穿越 import**：`provider: '../evil'` 原本可 `import` 目录之外的模块
  （`path.join(providers, name + '.mjs')`）→ 名字白名单 + 路径包含性检查，
  非法名退化为「没有自定义模块」，并用「恶意模块放在 providers/ 之外」端到端验证其未被执行。

### 六、供应链（批六）

- **`pack verify` 会执行被审代码**：帮助文本写「只做静态校验」，实现却无条件 `loadPack` →
  `import pack.mjs`。下游 CI 拿它当门禁，等于**以完整 Node 权限执行被审仓库的任意代码**。
  新增 `loadPackStatic()`（manifest / 兼容窗口 / 声明文件 / `pack.mjs` 存在性，全程不 import），
  `verify` 默认静态，要执行必须显式 `--runtime` 且先警告。
- **未信任的项目级同名 Pack 能把内置版本静默顶掉**（而它自己又不挂载 = 两边都没生效）：
  未信任 tier 不再参与遮蔽，同名冲突变成启动告警；已信任的遮蔽同样可见。
- **项目级预设按名静默遮蔽内置/用户级**（可注入 `systemPrompt`/`tools`）：不改变遮蔽语义，
  但命中时打印含两份路径的告警。
- **git 安装器**加形态白名单（只收 `https`/`ssh`/`git`/`git@host:path`），
  `file://` 与本地路径明确拒绝。
- 技能库 sha256 与索引**同源自证**，不宜擅自改成签名制——改为安装后如实说明这条边界。

### 七、并发与长驻（批七）

- **同步服务的写锁没有 `await`** → 临界区异常变 `unhandledRejection` → 整个同步服务退出。
  补 `await` + try/catch 留痕，并加**扫描式守卫**（任何未 await 的调用行即失败）。
- **锁外读快照、锁内整份写回**：revoke 后并发 accept 会把 `shareId` 写回（分享复活）；
  改密时锁外删设备会让已吊销 token 复活。改为锁内重读 / 整体持锁。
- **调度 `markRunning` 把 `runnerPid` 写成自己**，而恢复判据是「该 pid 是否存活」→ 恒真
  → 任务永久卡 `running`；宿主死了但 worker 还活着时又会重排 → **同一任务跑两遍**。
  加「宿主即自己」例外 + worker 存活则不重排 + 协程异常留痕。
- **锁陈旧回收只看 pid 存活**，**pid 复用**会让锁僵死：锁内记入口脚本名，回收前用
  `pidOwnedBy` 复核身份（读不到命令行时维持原判据）。
- 避峰长等待按 **≤60s 切片**，每片复查租约。

### 八、计费与可用性（批八）

- **非幂等重试导致重复计费**：`chat` 是 POST，上游一旦开始生成就按量计费，而重试只看
  「错误是否瞬态」——流式空闲超时（已开始输出）也会重试 → **用户看到一份回答、账本记两次**。
  改为「收到过任何一帧就不再重试」；代价（已开始输出后不再静默重试）如实写进注释与登记。
- **重试循环头部复查总量护栏**（原来只在 catch 里看，退避期间超时仍会再发一次）；
  **退避 sleep 接 signal**，Ctrl+C 立即中断（原来最长干等 30s）。
- **`compactTrigger` 只夹下限不夹上限**：写成 >1 会让自动压缩**永久失效**；上限夹到 1 并告警。
- **降级回合按 `modelName` 计价** → 与实际调用的模型单价差数倍，「降级省钱」反而看不出来；
  改用 `activeModel`。
- **上游提前关流**（无 `[DONE]`、无 `finish_reason`）标 `truncated` → 界面提示 + 账本标记 +
  回合结果 `upstreamTruncated`（刻意不复用既有 `truncated` 字段，那个含义是「兜底总结失败」）。
- **content-type 被网关改写成 `application/json`** 时按内容嗅探回退，正文不再整段丢失。

### 九、上游能力与文档（批九）

- **skill 安装器的临时目录清理**原先只在「校验失败」这一条早退上删，中途抛异常就留下整个目录
  → 收进 `finally`；`readSkillMeta` 返回 null 时给可读错误而不是 `TypeError`。
- **检查点文件名可 `../../` 穿越**到目录之外 → 加包含性检查（`path.relative` 必须落在
  `taskstates/` 内），非法会话名如实返回失败。
- **`--auth-token` 写在命令行会进 argv / `ps` / shell 历史** → 支持 `--auth-token=-` 从 stdin 读，
  字面量令牌给出明确告警并指向环境变量。
- **P3 文档漂移**：`pack verify` 静态/`--runtime`、目录围栏 realpath 语义与规范路径契约、
  本机信任模式与令牌三来源、跨站请求 403、元数据端点无条件拒绝、`compactTrigger` 0–1
  逐处对齐，并**加断言钉住文档**（文档回退即失败）。

### 工程侧收尾（不影响使用）

- 界面文案：右侧面板与详情的 **9 处用户可见字符串**「子代理」→「子 Agent」；
  代码注释与标识符一律未动（`sessionSubs`/`curTasks`/`subLabel` 等）。
- 两处跨平台测试夹具修正（Windows CI 红）：符号链接逃逸用例改用**平台相关且真实存在**的目标
  （原写 `path.sep + 'usr'`，Windows 上不存在 → realpath 回退到最近存在祖先，护栏被绕过）；
  源码级正则断言容忍 CRLF。**教训**：在「文本」上断言，就要按各平台的文本形态写。
- hook stdin 失败用例改为**确定性触发**（关闭 fd0 + 存活 300ms），并消除「判据依赖 error
  事件到达时机」的跨平台竞态；Linux 上原载荷 200KB 会被 AF_UNIX 发送缓冲整个吞下
  （"写不完"这个事实没被暴露），提到 4MB。
- 修 `loadPackStatic` 的 JSDoc 返回类型（`tsc` strict 棘轮曾因此 13 条超基线）。

### 验证

- `smoke` **148 组断言**、`e2e-local` / `e2e-web` / `e2e-schedule` / `api-contracts` /
  `bench` 全通过；`tsc` 0 错误、strict 棘轮 **0/0**；CI 五腿（ubuntu 18/20/22 + macOS + Windows）全绿。
- 每一批都用**变异验证断言本身**：批一 7 / 批二 5 / 批三 9 / 批四 8 / 批五 8，其余批次逐条同类验证。
  被如实记录的失败情形包括 **3 处等价变异**（删掉那行断言照旧全绿，说明它本就不是防线）
  与若干处「断言第一版抓不到变异」（收紧后重验才算数）。

### 已知边界（如实说明）

- 仍有 **15 处**同步文件锁在极端争用下会阻塞其所在进程——已核实不在 WebUI 请求路径上
  （`schedule` 在守护进程内、`sync` 是 CLI 一次性命令、`cachestats` 仅在 >4MB 轮转时），
  且列成受审阅清单（新增即测试失败）。**不宣称"阻塞面已彻底消除"。**
- 账本**可选签名**（`--sign-key`）仍未实现：封条只提升到「防误删/漏写」，
  **不等同审计级不可否认**，这一点已写进导出物。
- `audit-report.md` 里其余约 15 项只有**代号**（明细需逐条复现），`B-CS-1` 记为
  「部分落实」——**不宣称穷尽**。

> 版本标注说明：这九批改动在开发期按 `v0.6.3/批一…批九` 标记（提交信息与部分源码注释仍是该标记），
> 但 v0.6.3 已于 2026-09-15 发版，因此它们**实际随 v0.6.4 发布**；
> 用户文档（`docs/CONFIG.md`、`docs/PACK-API.md`）中的「v0.6.3 起」已按实际发布版本更正。

## v0.6.3（2026-09-15）— 下游与桌面版的三个卡点（域内指令拿不到工具 / bash 乱码 / vision 门控）

> 这一版不掺新功能，只修**下游与桌面版实际被卡住**的三件事，外加两项工程侧收尾。
> 三项都是"本来该能用却用不了"，且用户看不出原因——所以优先打包发出来。

### 一、域内任务拿不到工具（下游实测：只读档挡住了「回访」）

原实现要求**命中写意图关键词**才给全量工具，否则整回合只读档（write/edit/bash 对模型**不可见**）。
而域内任务用的是**开集**动词/名词——回访、排班、盘点、对账……永远枚举不完。
下游实测：「请生成回访看板」命中"生成"→ 能用；**「回访」不命中 → 工具不可见 → 高频入口直接废掉**。
更糟的是释放条件（"模型文字里出现写意图"）也等不到：工具看不见时模型只会答一段话，根本不进第二轮。

已修（不做关键词堆砌，那是对着开集打补丁）：
1. **判定方向反转**：只有"看起来是纯提问 **且** 无写意图"才进只读档，其余一律全量工具；
2. **域内 Pack 在场时永不进只读档**——这类部署的价值在"任务能做"，不在省 schema token；
3. **自愈**：只读档若以纯文本收尾且透出"做不到/需要…"，放开工具集重试一次（与词表无关，只放一次）。

> 代价说明：非提问的普通消息现在也走全量档，那部分轮次的输入 token 会上升（刻意取舍：能力 > 省 token）。
> `config.schemaTier=false` 仍可整体关掉。

### 二、桌面版 bash 输出乱码（两处独立根因）

| 根因 | 机制 | 修法 |
| --- | --- | --- |
| **逐块解码** | 采集时把 Buffer **逐块** `toString()`：3 字节汉字被管道切成两半，两半各自解出 `�` | 按 Buffer 累积、结束时**一次**解码 |
| **Windows 代码页** | Windows 上 bash 工具走 `cmd.exe /d /s /c`，输出是 OEM 代码页（中文 = GBK/936），按 UTF-8 解就是花屏 | 严格 UTF-8 失败时用 **GBK** 再解一次 |

顺带修两处同类问题：按字节裁剪会把 UTF-8 从字符中间切断 → 严格解码失败 → **误走 GBK 回退反而花屏**
（这是修复过程中被单测抓出来的自身缺陷），现已"裁剪后对齐字符边界"；`tail()` 的截断不再劈开代理对。

### 三、vision 门控不认自定义 Provider（下游 Dify 工作流已支持视觉）

原门控只看"内置预设 `supportsVision`"或 `customModels.<名>.vision`，于是**自定义 Provider
（Dify/网关适配器）永远被判不支持图片**；而为了让门控通过去写 `customModels`，又会把
provider 解析**劫持**到 `custom:<模型名>` 的 OpenAI 兼容直连——**自定义 Provider 模块被整个绕开**，
请求发去了 `baseUrl` 而不是适配器。一句话：「打开一个能力开关」不该改变「请求发给谁」。

已修（两条都做，覆盖两种表达方式）：
1. `customModels` 条目分两类：含 `baseUrl`/`apiKey`/`envKey`/`headers`/`path`/`kind`
   → **声明式端点**（原行为不变）；只含能力字段 → **纯能力覆盖，不改变 transport**
   （其中 `provider` 只作路由提示，可指向自定义模块）；
2. 自定义 Provider 模块可**静态声明**：`export const supportsVision = true`
   或 `export const capabilities = { vision: true }`；门控统一走 `resolveVisionSupport`
   （显式声明 > 内置预设 > Provider 静态声明 > 保守 false），只读静态导出、按 mtime 缓存。

附件被拒时的文案改为给出**三条**正确做法；`docs/PROVIDERS.md` 补「声明能力」一节与对照表。

### 工程侧收尾

- **文件锁的阻塞面**：新增异步锁 `withFileLock`（等待时让出事件循环），WebUI 请求路径上的
  `workspace`（7 处锁）已迁移；临界区里不再做外部进程调用；同步锁等待上限依实测从 20s 收到 **5s**
  （实测最坏临界区 6ms）。残留 15 处同步锁已列受审阅清单，新增即测试失败。
- **发布校验脚本**：瞬时网络失败不再误报「四平台未对齐」（加三次有界重试，
  并区分「取不到」与「真的不一致」）；发版清单里那条会把 token 写进 ssh argv 的命令已改正。

**诚实边界**：文件锁仍有 15 处在极端争用下会阻塞其所在进程（不在请求路径上，已列清单）；
三份历史第三方报告与一份 v0.6.2 自审报告共有约 **60 条**待处理条目（凭据暴露面、fail-open、
并发与长驻稳定性等），本版**未包含**，正按优先级分批推进。

## v0.6.2（2026-09-14）— 第三方审计欠账清算（26 批）+ 四平台发布纪律固化

> 本轮把三份第三方报告的**可执行条目**按 `docs/internal/AUDIT-v0.6.1-第三方报告登记.md` §5 的优先级清完，
> 共 **26 批**、42 个提交。每一批都要求：**先复现 → 再定级 → 修复 → 回归断言 → 变异验证断言本身**。
> 过程中两次推翻自己的结论（把"未发现缺陷"改成"确有缺陷"、把一处"已设防"改成"可被绕过"），
> 也多次抓出**自己写的假绿断言**——这些过程都记在登记表里，没有抹掉。

### 两处最严重（均为实测复现，不是推测）

- **registry 索引名可清空用户家底（B-SR-1）**：安装技能时，拼路径用的是**索引里的 name**，
  而校验的是**下载文件里的 frontmatter.name**——两个独立输入。入口那道
  `^[A-Za-z0-9_.-]+$` 看着像白名单，**却允许 `.` 与 `..`**：
  `{"name": "."}` 让 `rmSync` 递归删除**全部已装技能**；`{"name": ".."}`
  实测**清空整个 `MINGDAO_HOME`**（配置/凭据/会话/账本全没）**且返回安装成功**。
  索引是网络内容且不在任何哈希覆盖范围内（文件的 sha256 是**对着索引**校验的）。
  已修：入口先校验索引名 + 安装目录改用校验过的 frontmatter 名 + 底层兜底校验（三道）。
- **账本"尾部截断"查不出来（A-LG-1）**：旧 `verifyRun` 只比对链内 `prev`，
  而删掉尾部若干行（含 `run.end`）后链内**完全自洽**——实测「只留前 3 行」照样报 `ok:true`。
  而尾部截断恰恰是最常见的形状（部分写入、误删、随手截断）。
  已加**封条侧车**（`<runId>.seal.json`：应有条数 + 链头哈希）：条数少了报截断、多了报追加、
  末行链头不符报尾部改写；**没有封条时不再谎报完整**，而是明确警告。
  命令层同步收紧：`mingdao ledger verify` 对"链内一致但完整性未知"**退出码 1**（行为变更）。

### 一类系统性问题：写入失败却报告成功

对合规物与用户数据而言，这比"少一个文件"严重得多——**用户被告知成功**。
本轮把这一类**穷举后**逐个处理：账本（`ledger`）、任务检查点（`task-state`）、
费用明细（`cachestats`）、会话索引（`session-index`）、工作空间注册表（`workspace`）、
守护进程 pidfile（`schedule`）、项目记忆去重（`memory`）、审计日志（`audit`）。
其中 `schedule` 的 pidfile 写失败会让 `daemonAlive()` 永远为 false → **每次调用都再拉起一个守护进程**
→ 同一批定时任务被并发执行多次，**正是那段锁注释要防的 P0 被静默重新引进门**。

关键手段不是"这次仔细点"，而是**把穷举固化成测试**：一个全仓扫描器找出所有
「`catch` 里不打日志、不抛、不返回，而 `try` 块含写操作」的位置，与一份**已审阅白名单**比对——
白名单每处都写明"为什么可以吞"。新增一处或数量变化，测试**立即失败**。

### 其余修复（按类别）

- **安全/注入**：约束 pattern 的灾难性回溯（实测 `(a+)+$` 对 29 字符耗时 **4786ms**，
  一个 Pack 就能让内核卡死）→ 装载期拒绝嵌套量词并给出具体原因；SSRF 逐跳复检收成
  `safe-fetch.js` 单一来源；出网闸门保留 `Request` 的方法与正文（不再静默降级为 GET）；
  能力声明与实现一致（deny 按段匹配、git 缩写前缀双向拦截）；诊断包结构脱敏 + 0600。
- **崩溃/资源**：`process.stdout.write` 的 EPIPE 此前会**带堆栈崩溃**（`mingdao … | head -1`
  这种最常见的用法正好命中）→ 新增 `installPipeGuards()`，CLI 安静退出 0、常驻服务静默降级；
  文件锁陈旧判据改看持有者 pid（消除 15 秒死区，并不再误抢活锁）。
- **静默失效**：词表读失败**终生锁死**（一次失败后永远走启发式估算，误差可达 ±2 倍，且无声）
  → 改为有界重试 + 一次性说清后果；默认模型名单一来源（旧名不再让自动路由静默失效）；
  自启文件按格式转义；MCP 预设区分目录/文件参数；启动日志轮转改按**文件大小**触发
  （此前用进程内计数，对 CLI 永远是死代码）。
- **注入面**：项目记忆注入围栏加固（伪造闭合被中和、零宽字符剥掉、声明为数据非指令）；
  `io.print` 统一过滤终端控制序列（OSC/清屏必剥、SGR 保留）。
- **发布链路凭据（D-REL-1/2）**：`publish-mirror-releases.sh` 此前把 token 当 **ssh argv** 传给
  服务器、还把那一行**连明文一起回显**，gitee 的 token 又写在 URL 查询串里——
  三条泄露路径同时存在（上传跑几小时，argv 就挂几小时）。改为经 **ssh stdin** 落到
  `umask 077` 的临时文件、**读后即删**，两个平台都改用 HTTP 头鉴权
  （gitee `Authorization: token …` 已实测：真 200 / 假 401 / 匿名 401）。
  同时补上**内层脚本从未被送达到服务器**（回显的运行命令其实跑不起来）。
- **发布纪律固化**：新增 `scripts/verify-release.mjs`，把「四平台（GitHub + Gitee + GitCode + npm）」
  从口头约定变成**发版最后一步的自动校验**——git refs、Release、npm 版本与 dist-tags 逐项核对，
  任一缺失即退出非 0。

### 处理方式上的一条经验

**「库里有函数」不等于修好**。本轮多次遇到"修复只做了一半"：
只加校验而后面的破坏性操作没挪、只改库而命令层还在说反话、
只修一处而同类还有九处。因此现在每处修复都要求：
**接线（调用点）+ 断言（含对照组）+ 变异验证（把守卫拆掉必须让测试变红）**。

## v0.6.1（2026-09-12）— 厂家改名后模型选不了也计不了费（补丁版）

- **DeepSeek 把 `deepseek-v4-flash` 改名为 `deepseek-flash`**（依据：`GET /v1/models` 现只返回
  `deepseek-flash` 与 `deepseek-v4-pro`），而内核里「设置界面用动态名单、切换接口只认静态表」
  两处不同步 → 应用自己列出来的模型选不了（报「未知模型」并弹回旧模型）。
  已修：切换接口接纳动态发现的模型（拦任意字符串的护栏仍在），并把 `deepseek-flash` 补成一等公民
  （含上下文上限与**价格**——否则费用会退化成「无法估算」）；旧名保留以兼容老配置与历史会话。
- 工程侧：修 e2e-web 挑端口落在 Linux 临时端口范围（32768–60999）导致 `EADDRINUSE` 的偶发 CI 失败；
  官网 `/updates/` 的 macOS feed 由 dmg 改为 **zip**（electron-updater 的硬性要求，对已装 0.6.0 的用户即时生效）。

## v0.6.0（2026-09-12）— 合规与确定性（确定性③）

> 落地计划与滚动进度见 `docs/internal/PLAN-v0.6.0.md`。目标：给定一次历史执行，能离线回答并证明
> 「每一步做了什么、触发了哪条规则、花了多少钱、数据有没有出网」，且结论可脱敏导出供第三方复核。

- **内网 / 信创部署（C4）**：`install.sh --offline`（Linux/macOS）与 **`install.ps1 -Offline`（Windows）**
  两侧对齐，均支持**完全断网**安装（不下载 Node、不走 npm、
  直接软链；本项目运行时零依赖），已用「屏蔽 curl/wget/git/npm + 代理指向黑洞」实测通过；
  `scripts/build-offline-bundle.sh` 产出带内网操作说明与校验值的离线包。新增 `vllm` / `ollama` /
  `oneapi` 预设覆盖国产推理栈（昇腾 MindIE、海光 DCU、寒武纪等以 vLLM 为后端的栈）与内网聚合网关。
  **本机/内网端点免除「必须有 API Key」的硬校验**（这类端点通常不校验也不发密钥，此前会把私有化部署
  挡在门外），公网端点仍必须有 Key；无 Key 时不再发空的 `Authorization` 头（部分网关会因此 401）。
  顺带修掉 `install.ps1` 的同类版本判断缺陷：此前只看 major（`-lt 18`），于是 18.0–18.16 被判合格，
  而内核 `engines` 要求 ≥18.17——用户会拿到「装得上、跑不起来」的安装（POSIX 侧修过同类问题 T23，Windows 侧漏了）。
  诚实登记：离线模式不支持 `mingdao update` 自更新，离线包不含 Node 运行时。
- **出网白名单 + 出网自证（C3）**：新增 `config.net`（`allow` 支持精确主机 / `*.子域` / IPv4 CIDR，
  `mode: warn|block`）与 `mingdao net report|policy`。出口只在一处收口——包 `globalThis.fetch`，
  而不是逐个改调用点（出网点分散在 Provider / fetch 工具 / 技能库 / 模型发现 / 定价 / Batch，
  逐个改既易漏、也会随时间漂移）。记账写 `~/.mingdao/net.jsonl`，**只记主机/端口/判定/命中规则，
  不记请求体与完整 URL**；启用后每个回合的账本里也会出现 `net.egress` 事件。回环（localhost/127/::1）
  始终豁免——它出不了本机，本地模型场景不该被当外发；私网不豁免，需显式列入。
  **未配置 `net` 时闸门完全不安装**，既有行为零影响。`sync.js` 自签名证书走 `node:https` 会绕过
  全局 fetch，已显式过闸。**诚实边界**：只覆盖内核自己发起的请求，用户在 bash 里自己敲的 `curl`
  不走这里——它证明「内核没有偷偷外传」，不等于「这台机器绝对没有外传」。
- **执行账本（C1，进行中）**：新增 `src/ledger.js` 与 `mingdao ledger list|show|export|verify`。
  一次回合一个账本文件（`~/.mingdao/ledger/<runId>.jsonl`），统一记录**八类事件**：
  回合开始 / 模型轮次 / 工具调用 / 工具结果 / 约束触发 / 权限决策 / 费用 / 回合结束。
  **不改造 `audit.jsonl`**——后者有 20000 行截断（回放会缺段，被静默截断的合规账本比不记账更糟）
  且只记工具调用，粒度不足以回答「这个结论是怎么来的」；`mingdao audit` 行为不变。
  两条不可让步的纪律：**写入即脱敏**（明细先过密钥规则再落盘，不留「先存明文靠导出兜底」的口子）
  与**摘要替代原文**（`argsDigest`/`resultDigest` = sha256 前 16 位，可比对、可防篡改、不泄露内容）；
  约束事件只记「哪条约束/什么时机/如何处理」，**不回显命中原文**（否则账本自身成为泄露渠道）。
  导出时在密钥规则之上再叠加私网 IP + 家目录掩码；无价模型落 `priced:false` 与「无法估算」，
  绝不写 `¥0.0000` 冒充免费。每行以 `prev` 串成**哈希链**，`ledger verify` 能发现改行**与删行**。
  诚实边界：哈希链只能证明「自写入后未被改动」，**不含可信时间戳**，不等同于审计级不可否认。

## v0.5.0（2026-09-11）— 垂域 Pack 契约 v1（约束确定性 + 成本确定性）

定位升级：从「省钱 Coding Agent + 开放内核」→ **可私有化的垂域智能体内核**（详见 `docs/internal/STRATEGY-0.5.md`）。
本期落地上游与下游之间的正式契约：垂域团队**不改内核源码**即可把领域工具、领域红线、领域提示词、领域费用接进内核。
决策已确认：v0.5 做确定性①约束 + ②成本；③行为确定性（执行账本/可回放/合规导出）放 v0.6.0。

- **Pack API v1（契约冻结）**：`pack.json`（manifest）+ `pack.mjs`（contributions）。三级遮蔽发现（项目 > 用户 > 内置）+ `config.packs` 声明；manifest 严格校验（未知字段/版本窗口/保留名/权限/贡献项），错误信息可操作；极简 semver 按 npm 语义（`^` 对 0.x 锁 minor）；挂载**幂等**；**坏 Pack 只告警、不阻塞启动**。契约见 `docs/PACK-API.md`，变更史 `docs/internal/CHANGELOG-PACK.md`
- **约束引擎（确定性①）**：领域红线从「提示词里的一句话」升级为**内核强制**——`tool-deny` / `tool-arg-require` / `arg-forbid` / `output-forbid` / `completeness` / `confirm`，三个时机（调用工具前 / 工具返回后 / 正文输出前）强制执行，命中写审计。**fail-closed**（求值异常按阻断处理）；**零约束时三处检查点全部惰性**（对既有行为零影响）。输出约束在**回填会话历史之前**生效，避免违规措辞被当既成事实喂回；`block`/`block-and-rewrite` **不回显**命中措辞
- **成本确定性（②）**：`ctx.llm()` 统一模型出口——Pack 内模型调用复用内核 Provider 解析/重试/超时/能力表，usage 并入当前回合 → **今日费用 / 缓存命中率 / 峰谷 / 日费用护栏同时生效**（对照：垂域层此前把调用写在 Provider 里，usage 硬编码 0，完全不计费也不触护栏）。新增 **Pack 归因记录**（`cost=null` 标记，与回合级总账不重复计费）与 `mingdao cost --by pack` 分账视图；Pack 级预算 `budget.dailyYuan` + `action`（block/warn）在调用前拦截
- **领域提示词段**：`promptSections` 注入系统提示（预设/记忆/技能之后），按 `order` + `pack/id` 确定性排序，**字节稳定不破坏前缀缓存**
- **CLI**：`mingdao pack list / verify / new / info`；`pack verify` 为静态校验（不 import 代码）→ 可直接作**下游 CI 门禁**；`pack verify` 对「Pack 自建模型调用（fetch 且不用 ctx.llm）」给出静态告警（先剥注释，防脚手架模板注释掩盖真实调用）
- **内置中立示例** `packs/example-hello/`（1 工具 + 1 输出红线 + 1 提示词段）；随 npm 包与桌面版分发，并有静态护栏断言
- **文档**：`PACK-API.md`（v1 冻结）/ `internal/PLAN-v0.5.0.md`（落地计划与进度）/ **`MIGRATION-DEYI-v0.5.md`（下游回迁指南）**；README 增「垂域 Pack」小节；`DEVELOPER.md` 增 Pack 章节
- 测试：smoke 81→**86 组断言**；6/6 套测试全绿 · tsc 0 错误 · strict 棘轮 0/0 · 三平台 CI（Ubuntu 18/20/22 + Windows + macOS）全绿

> 下游衔接：按决策「v0.5.0 发布即迁」，`Deyi-TCM-Harness` 的 3 个域工具从 `providers/dify.mjs` 的 `chat()` 搬进 `pack-tcm`，
> 并让 `mingdao pack verify` 进下游 CI。迁移前域内调用硬编码 `usage: 0`（完全不计费），迁移后进入 `cost --by pack`。

## v0.4.6（2026-09-11）— 迁移 macOS 后首次全量审计：P0 费用护栏盲区 + 50 项根因修复 + 省钱口径自纠

- **省钱口径自纠（重要）**：`bench-savings`「综合省 64%」系虚高，真实值 **51%**——④Schema 瘦身 / ⑤只读阶段此前用**启发式**计数去测「面向 DeepSeek 的省钱主张」（工具 Schema 是 JSON，结构字符占 46%，两种计数偏差 1.1–1.8 倍），且 ⑤ 的基准里维护了一份**过期 6 工具副本**（实现的只读档自 v0.4.4 起已含 `task`）。两项改用随包官方词表**精确**计数、只读档集合从 `agent.js` 单源导出，并新增类别化断言防止再次虚高；真实值 ④48.9%（1145→585）、⑤28.9%（1145→814）。`docs/SAVINGS-BENCHMARK.md` 与 `docs/internal/STRATEGY-NEXT.md` 同步修正
- P0 费用护栏盲区：`effectivePricing` 在读 `pricing.overrides` **之前**就因无内置价返回 null → gpt-5/qwen/glm/kimi/本地/动态发现模型全部 hasPricing=false、estimateCost=null、cost 记 null（当 0 累计）→ 今日费用看不到消费、护栏永不拦截；而护栏给出的补救办法恰是这条不生效的路径。现 overrides 与内置/外部价等价作为来源，并要求仅靠 overrides 供价时 input+output 均为有限正数
- P1 安全 ×5：**WebUI 权限确认可被任意客户端代答**（`/api/permission` 从不校验 ask id，而 taskId 是顺序号且 `/api/tasks` 全量列出 → 任何能访问 API 的一方都能替他人挂起的写文件/执行命令确认答「允许」，绕过默认 ask 档唯一人工闸门）· **任意环境变量外泄**（自定义模型 `envKey`+`baseUrl` 均用户可控，密钥解析把宿主任意变量当 Bearer 发到攻击者端点，不填 envKey 还回落主密钥）· **SSRF 绕过**（URL 解析器把 `[::ffff:127.0.0.1]` 规范化成 `[::ffff:7f00:1]`，旧判定只认点分四段 → 可抓回环 WebUI/内网/云元数据）· **`deny` 规则 fail-open**（防 allow 提权的白名单字符校验被同一函数用于 deny，命令含 `& ; | @ = ' "` 即失配，auto 档下 deny 形同不存在）· **sync-server 限流可用随机查询串绕过**（桶键用含 query 的 `req.url` 而路由用 pathname）
- P1 正确性 ×8：**`git` 工具 100% 失效**（`await execFile` 非 thenable → 输出恒 `[object Object][object Object]`、退出码/ENOENT/timeout 全被吞）· **`edit` 静默写坏文件**（`$&`/`$'`/`$$` 被当替换模式）· **read-after-write 命中旧缓存**（写后再读返回写前内容，模型误判写入未生效）· **自动压缩吞掉整段会话**（`compactTrigger<0.6` 或 force 时除 system 外全部压成摘要，WebUI 还会永久写回会话文件）· **`reasoning_content` 不计入预算**（思考型会话低估 61 倍）· **冲突备份对产品不可见**（producer/consumer 文件名正则不一致 → 「冲突三选一」100% 失效，且备份被当普通会话推送到其他设备变成幽灵会话）· **hooks/MCP 子进程 stdin 无 error 监听**（载荷 >64KB 且子进程先退出时 EPIPE 未捕获异常带走整个进程）· **步数上限兜底总结被静默丢弃**（长任务终端只看到一屏工具调用、没有最终答复）
- P1 费用 ×2：**子代理 token 从不并入父回合**（CLI/REPL 恒漏计，README 主推的「多方向并行调研」漏计最重）· **启发式计数并非其自称的「保守上界」**（纯标点低估 3 倍、单字母词/随机字母数字 2 倍 → 非 DeepSeek 模型预算/压缩/批量预检系统性偏小）
- P1 打包 ×2：**`skills-lib/` 未随 npm 包与桌面版分发**（README/官网主打的「36 个技能」在两条主分发渠道只剩 14 个，失败还被 try/catch 静默吞）· **桌面版版本漂移**（`desktop/package.json` 停在 0.2.0，而 README 教用户的 `dist:linux|win|mac` 不跑同步 → 本地打包产出 0.2.0）
- P2 安全/健壮性：预设提权防护对**对象形态** `{mode,allow,deny}`（文档推荐写法）失效（只读档可被静默提权为 ask）· 点击劫持防护缺失（`frame-ancestors` 不支持 meta 标签而服务端未下发 HTTP 头）· 审计日志泄漏 URL 内嵌凭据 · `config.tools` 子进程不筛敏感环境变量 · `undo` 越界回落回滚**无关文件** · hook `matcher` 不支持文档写明的 `|`（策略钩子永不触发）· `grep` ReDoS 可绕过（`(a|aa)+$` 同步回溯 >180s 冻结整个进程）· `fetch` 上限在整包下载后才判（实测写满 30MB 才报错）· 深嵌套 MCP schema 抛 RangeError · `SSH_AUTH_SOCK` 被误剥离致 git-over-SSH 失效 · TLS 静默降级
- P2/P3 成本与平台：**峰谷单价按落账时刻判定**（跨 12:00/18:00 边界错记一档）· **cache-stats 轮转丢当天费用**（日费用护栏被静默重置）· **日界/避峰时区错位**（`beijingToDate` 硬编码 UTC+8，而 `beijingParts` 用可配置时区 → 覆盖 `pricing.timezone` 后错 12 小时）· Batch `--max-cost` 对无价模型静默失效 · `maxOutputCeiling`(384K) 只定义不生效（README 的「单次输出上限 384K」拿不到）· **macOS 自启必然静默失败**（plist 用裸命令 `mingdao`，launchd 极简 PATH 找不到，且从不 `launchctl` 注册）→ 改绝对路径 + 注入 PATH + bootstrap/bootout · 日志轮转写放大（达上限后每次追加整文件重写，2000 次 ≈1GB I/O；中文日志因字节/码元混用几乎不截断）· CI strict 棘轮排在 `npm ci` 之前空转假通过（tsc 缺失被当成 0 错误）
- 测试与工程：smoke 74→**81 组断言** · bench 208→**214 断言** · 全绿门禁 + strict 0/0 + tsc 0 错误；**并修正两处「测试自身编码缺陷行为」**——smoke 曾断言 `git status` 在非 git 目录**成功**（只有坏实现才成立）、tokenizer 断言锁定旧口径，二者都会让回归测试反过来保护 bug
- 官网（独立仓库）：论坛板块名未转义进列表页 `<h2>`（存储型 XSS）· 反代下限速按 `127.0.0.1` 聚合成全站共享配额 · `deploy.sh` 漏部署 `site-stats.mjs`
- 审计方法与剩余项：六路并行只读审计 + 独立复核，逐项给出 `file:line` 与复现证据；完整报告见 `docs/internal/AUDIT-v0.4.6.md`（含 14 项登记待办与「已确认无问题」清单）

## v0.4.5（2026-09-07）— 费用护栏根因修复 + 本地模型 507 中断根治 + 调度/CLI/安全收尾

- P0 费用护栏：`estimateCost` 无价返 null（0 与「未知」语义分离）+ `costGuard` 显式 `noPricing` 告警，不再静默当「没花钱」；`recordUsage` 记录 null 成本（覆盖内置/外部/overrides 三来源）
- P0 任务锁与 kill：`withFileLockSync` 可重入（killTask 持锁二次抢锁自死锁 5s）；schedule pause/remove 的 killTask 包 try/catch；非 Linux（无 /proc）kill 降级为按 pid 存活即杀
- 调度器 pause 语义：标记 running / once-after 终态 / skipped / offpeak note / runOnce 元数据五处状态写全部「加锁 + 复查 paused」，执行期间 pause 不再被覆盖（every 已有防护，once/after 补齐）
- MacBook 本地 507 根治：parseStream/parseNonStream 识别 200 里夹带的 error 对象（memory_refusal）并上抛；agent 507 直结合回合透出降级提示（不计空轮、不空烧续写）；isLocalBaseUrl 补 /etc/hosts 复检 + customModels.local/isLocal 显式本地档（mtplx 自定义主机名不再误判远程）
- SSE [DONE] 后有界排空（捕获尾帧 usage 又不挂网关）；readBody close→499 释放 inflight 槽
- CLI `--model` 贪婪解析修复（后台/定时指定模型不再被顶层剥除、文本含 init 不误触发向导）
- worker 判 capHit（跑满步数上限判 failed）；every 崩溃恢复经 postRunStatus 重排回 pending
- git 只读工具拒绝 `--no-index`/`--output`/`-D`/`-f`/`-m` 等越界/破坏性参数；技能目录拒绝符号链接（lstat + containsSymlink）
- memory/pricing 整写改原子写；子代理 onUsage 透传；task(readOnly) 自动放行；fetch 重定向死代码；onUsage 带模型名归属

## v0.4.4（2026-09-07）— macOS 熄屏断连根治 + 审计可用性 + 技术评估修复

- macOS 长任务 network error 根治：生成期 `powerSaveBlocker('prevent-display-sleep')` 防熄屏（熄屏/Idle Sleep 中断 Chromium 网络栈是最终根因）；SSE 异常日志 JSON 化（此前 Electron 落 [object Object]）；统一中断续跑提示
- 审计可用性：`task` 工具加入只读档（审计/调研只读长任务可派 readOnly 子代理）；`recordUsage` 改逐轮入账（长任务期间「今日费用」实时累计、中断不丢）
- 技术评估 6.x：fs-browse 先 path.resolve 消解 `..` 段（中危）；MCP 子进程环境变量过滤（中危）；调度器 resume/once/after 状态写加锁；hooks spawn detached 整组清理；工作空间注册表原子写；附件文本上限按字节数

## v0.4.3（2026-09-06）— 正确性收尾（审计修复 + network error 诊断）

- network error 诊断闭环：渲染层 SSE 异常补全量诊断日志（此前静默中断零日志）；服务端断连日志区分「正常收尾 vs 客户端中途断开」；「网络错误」兜底改为可操作提示（检查点已保存，发「继续」续跑）
- 审计 P1×3：WebUI 自启 100% 失效（spawn 目标改 cli.js web）；sync-server 内容落盘锁内原子写；skill 安装 spawnSync→异步 spawn（不再冻结事件循环）
- 审计 P2×6：installFromUrl SSRF 防护（CLI 显式 URL 放行内网）；pricing ttlDays 初值 bug；cachestats 轮转加文件锁；autoTitle 独立 try/catch；--format json 输出纯净；孤儿 tool_calls 清理
- 低成本 P3×5：家目录脱敏边界、预设 name 字段遮蔽、IPv6 本地判定、hook 环境变量过滤、sandbox 空串归一化
- 项目简称 MDH 写入 README（自 v0.4.3 起统一使用）

## v0.4.2（2026-09-06）— 预设下拉体验修复 + 本地模型长任务 507 截断缓解

- Agent Preset 下拉：桌面版打包补 `presets/` 目录（此前漏打包致内置预设恒空、下拉无可选）；预设下拉接入自绘 tooltip（悬停秒现，不再等原生 title）；选中即时弹出「这是什么 + 覆盖字段」反馈；占位符改「无预设」显式退出；内置 local-audit 预设 permission auto→readonly（语义更准且避免 ask 用户被提权拦截静默忽略）
- 本地模型 507 截断缓解（依据排查报告）：只读子代理目标为本地模型时串行化（不再 Promise.all 无并发上限，避免多路大 prefill 打满内存）；本地模型压缩触发线默认 60%（远程仍 80%）；API 507 附「内存不足：压缩上下文/减少并发子任务/重启服务」可操作提示

## v0.4.1（2026-09-06）— 安全版本（偿还 v0.4.0 审计安全债 + macOS 本地模型修复）

- P0 安全 ×5：路径穿越防护（fs-tools 全工具限定工作目录 + `config.fsAllowDirs` 白名单 + `realpath` 逐级校验防软链接逃逸）；SSRF 302 重定向绕过（`redirect:'manual'` 手动跟随每跳复检、上限 5 跳）；权限前缀规则黑名单改白名单字符 `[A-Za-z0-9_ ./\\:-]`；预设 permission 提权拦截（`presetPermissionOverride` 三入口统一）；MCP 只读自动放行收紧为「仅 `trusted:true`」
- P1 正确性 ×6：turnToolCache 去重跨步生效（声明提到 for 轮内）；windowPressure 压缩成功后复位；mountConfigTools spawnSync→异步 spawn；batch.js 超窗口预检跟进 model-caps；语义检索无匹配回退最近 N 条；detectSandbox 改最小真实沙箱探测（bwrap 不可用降级 none）
- P2 质量 ×6：正则笔误 `/^f[c d]/`→`/^f[cd]/`；git log/diff 限量实现；cost-guard TDZ 前置；registerTool 增 `readOnly` 选项；context.js 死代码移除；reasoning 清洗 O(n²)→O(n)
- macOS 本地模型双根因：routing 开启时 `subagentModel` 恒返回 executor 致本地/自定义模型子代理 400 全灭 → 池外跟随当前模型；兜底总结全量历史（≈98k prefill 逼近 600s 超时被静默吞）→ 轻量输入 + 失败不再静默
- 子代理空输出透出 note 原因；`diagnose` 新增「当前模型能力」报告（本地模型未声明 contextWindow 时提示兜底 32k 后果）
- 桌面版 WebUI 自定义模型「修改」可直接改 API 地址/标签/上下文窗口/最大输出（留空不变）

## v0.4.0（2026-09-05）— 开放内核（Agent Preset · 第三方工具 · 公共 API）

- Agent Preset：声明式智能体预设 JSON（系统提示+工具白名单+权限+模型+参数），项目/用户/内置三级遮蔽 + schema 严格校验 + 会话级 overlay（不污染 config.json）+ 白名单硬拦截；CLI `--preset` / REPL `/preset` / WebUI 预设下拉三入口；内置「本地模型审计」示例
- 第三方工具：`registerTool` 程序化注册（进权限/审计/省钱 schema 链路，mcp__ 前缀护栏、坏条目不崩启动）+ `config.tools` 声明式 shell 命令包装（参数经 MINGDAO_TOOL_ARGS 环境变量防注入，幂等）
- 公共 API 冻结：`src/index.js` 按 @stable/@experimental 分组，24 个 stable 导出有契约测试锁定（minor 内向后兼容）；新增 `docs/DEVELOPER.md`（预设格式/工具注册/库嵌入/API 速查）
- 战略定调（STRATEGY-NEXT）：垂直产品 × 开放内核；本地/私有化第一公民与 DeepSeek 省钱并列双主攻；不引入插件内核、不做云平台
- 测试：smoke 72 / e2e-local 17 / e2e-web 22（CLI+WebUI 预设真实进程端到端：白名单真实下发/系统提示到达服务端/cfg 不污染）

## v0.3.2（2026-09-05）— 本地模型自适应（资源受限部署长任务不再中断）

- 本地模型自适应：本机/内网推理框架自动按「资源有限」对待——上下文窗口/预算/超时/工具输出截断按模型能力自动收紧，小模型低内存部署不撑爆、不误杀
- 安全预算推导：`budget = min(期望, 窗口×75% 舒适区, 窗口−输出−余量)`，prompt 永不逼近窗口边缘（根治长上下文 prefill 指数恶化 → 首 token 200s+ 被客户端掐断的 network error）
- 分层超时：首 token 等待（本地 600s/远程 300s）+ 流式空闲（120s）+ 总量（本地 30min/远程 10min），按「帧到达」判定存活，慢 prefill 不再被 3 分钟一刀切超时误杀；`config.timeout.*` 可覆盖
- 边缘检测 + 强制压缩：模型上报真实 prompt_tokens ≥ 窗口 85% 时下轮强制压缩（绕过非 DeepSeek 模型启发式计数 ±2 倍低估门槛）
- 工具输出截断自适应：单条工具结果按窗口/16 封顶（2k–20k 字），小窗口不再整条回灌大段代码
- 自定义模型声明 `contextWindow`/`maxOutputTokens`（WebUI 打通）；超时/自定义模型改配置即时生效（清 provider 缓存）

## v0.3.1（2026-09-04）— 真·省钱仪表盘 + 语义检索 + 只读调研 + 自动续跑

- 真·省钱仪表盘：费用徽标从设置移出、置顶主界面，点击展开（KPI 卡 + 命中率环状仪表 + 14 天趋势面积图 + 模型/工具 Top5 条形 + 最近缓存明细）
- 语义检索（零依赖）：项目记忆从「全量截断注入」→「按任务取相关条目」（分词 Jaccard），换任务只注入相关记忆、省 token 且保前缀缓存
- 只读调研工具：`git`（只读子命令白名单 + execFile 防注入）与 `fetch`（公网只读抓取，SSRF 防护 + DNS 复检），只读档扩至 8 工具；子代理步数 12→24 防截断
- 自动续跑：跑满步数不再中断，注入进度摘要自动续下一轮（`cfg.maxRounds` 默认 3）；收尾指令仅末轮注入，中间轮不提前打断
- 统一脱敏：`redact.js` 收敛审计/日志/诊断密钥脱敏（sk-/ghp_/Bearer/私网 IP/家目录路径）
- 续跑检查点合并（保留原始 goal + 合并 artifacts）+ CLI/REPL 交付物收集 + journal 工作空间归属
- 增量上下文（基线+变化）顺延 v0.3.2

## v0.3.0（2026-09-04）— 记忆与长跑

- 省钱基准：`bench-savings`（8 任务·综合省 63% 基线）+ `docs/SAVINGS-BENCHMARK.md` 并入 bench 链（bench 208 断言）
- 任务续跑 v1：agent `capHit` + task-state 侧车检查点；`--continue`/WebUI 恢复会话时注入进度摘要续跑（24 步不再死，已完成文件不重做）
- 项目级自动记忆 v1：`<工作空间>/.mingdao/memory.md` 轮末自动沉淀「决定/事实/结构/教训」并去重注入；会话内快照保证前缀缓存稳定
- `mingdao diagnose`：一键生成脱敏诊断包（环境/配置脱敏/日志尾/审计尾/工作空间 + 项目记忆定位）
- 增量上下文（基线+变化）顺延 v0.3.1（风险高，续跑进度摘要已覆盖主场景）

## v0.2.8（2026-09-03）

- 任务收尾总结对齐 DSH：跑满步数前注入收尾指令、末轮仍调工具时补 no-tool 兜底总结，交付物清单随总结输出（agent.js + server.js 兜底文案改写 + smoke 5c/5d 回归）
- B/C/D 计划：会话索引按会话名 sha1 分片（256 片，>1000 会话免单文件全量解析 + 增量只写脏片 + 旧单文件自动迁移）· 常量单源化（MAX_CONCURRENT/5MB/200KB 附件上限收敛到 src/web/constants.js，app.js/attachments.js/fs-tools.js 不再漂移）· WebUI ES Modules 拆分（app.js → util.js 纯工具 + constants.js）· 文档门禁（QA-REPORT 断言规模快照、CONFIG 补 downgrade/思考档位、CI 类型门禁统一 tsconfig.full.json）
- 思考模式/推理等级**按模型独立**（`reasoningByModel[模型]` 覆盖，旧全局 reasoningEffort 兼容；/api/state reasoning 字段 + /api/config 校验 + REPL /think 同步）
- UI 对齐 DSH：模型（紧凑选择器）、权限、思考下拉下移到输入区（发送键左侧），顶栏瘦身；权限/思考中文选项（询问/自动/只读 · 关/低/高/最高）
- 自绘悬浮气泡 tooltip 替换原生 title（权限/模型/思考/附件按钮/后台任务 chip，暗色主题一致）；轨迹/子代理「关闭」按钮字号缩小 + 不换行

## v0.2.7（2026-09-02）

- 自查 6 条修复 + 界面三项：stopDaemon 解析 pid + daemon 租约自退（防双守护重复执行，含 finally 条件删 pidfile 自检拦截的连锁退出回归）+ e2e-schedule 回归 · MCP 超时孤儿清理 · 护栏徽标 NaN 守卫 · 价格源协议/大小校验 · 日志权限 600 · 任务活动条宽度自适应+阶段回归 · task 子代理派发时机引导 · 后台任务 chip 详情 tooltip

## v0.2.6（2026-09-02）

- A 计划（前缀缓存稳定性与费用基准）：A1 工具 Schema 两态冻结（回合内 ≤2 payload，剥描述按回合快照）· A2 MCP 预热（6s 超时本会话冻结工具集）· A3 bench-cost 费用基准（schema 收益/两态冻结/护栏拦截/batch 半价 14 断言入 bench 链）· A4 回收幂等守卫（修复嵌套重截导致保留区字节逐轮漂移）+ 前沿对齐结论入基准

## v0.2.5（2026-09-01）

- Phase C 结构渐进：routes/api.js 按域拆分（7 域 + 编排器 + API 契约测试 8 组，修 icon 路径 bug）· cli REPL→commands/repl.js、worker→tasks/worker.js（tuiState 共享槽修复 onCompact 跨文件闭包）· strict 棘轮 1112→0（全量注解 + annotate-strict 辅助器，基线归零）

## v0.2.4（2026-08-31）

- Phase B 省钱第二轮：工具 schema 按需挂载（只读阶段收缩/已用工具瘦身-48%）· Batch 去重回填/超窗口预检/--max-cost · 费用二级分账（reasoning/byTool/byDay + WebUI Top5/折线）· 护栏 downgrade 切 flash · bench 扩到 150+ 断言 + 覆盖率阈值 60%

## v0.2.3（2026-08-31）

- 紧急修复 0.2.2 桌面三平台启动即崩：main.js 顶层 createLogWriter 漏导入（A6 重构遗留）——改为顶层 await import(srcRoot/log-writer.js)；新增静态护栏 + CI 打包冒烟（xvfb + MINGDAO_DESKTOP_SMOKE）

## v0.2.2（2026-08-31）

- Phase A 正确性收尾：sync 写锁、密码隐藏输入、fs-browse 基目录、body 分级、草稿按会话、日志统一、崩溃护栏、notify 结构化、run 参数合一

## v0.2.1（2026-08-31）

- Phase 3 工程化：测试汇总运行器、V8 覆盖率门禁、strict 棘轮、bench 入 CI、CHANGELOG 发布钩子；桌面 deb 更新引导、后台任务横幅、活动条合并、模型连通性测试、轨迹窄栏同显

## v0.2.0（2026-08-28）— Phase 2 结构治理

### 结构
- **server.js 拆路由模块**：全部 HTTP 路由抽至 `src/web/routes/api.js`（1299 → 579 行），服务器局部状态经 deps 显式传入（可变原语 state/refs 包装）
- **SPA JS 外置**：index.html 内联脚本抽至 `src/web/app.js`，CSP 收紧移除 `script-src 'unsafe-inline'`（417 行壳 + 1008 行逻辑）
- **cli.js 命令分发显式化**：`命令 → {module, handler}` 映射表替换字符串拼接三元嵌套；死导入清理

### 安全与正确性
- **SSRF 防护**：自定义模型/同步端点校验目标地址——对外监听时拒绝私网/回环/链路本地（本机回环绑定时放行本机模型服务，`web.allowPrivateEndpoints` 显式放行）
- **并发上限修复**：inflight 计数绑定请求生命周期（readBody 期间不再并发超限）
- **会话写互斥**：同一会话文件的追加与压缩重写按文件串行化
- **listen 修复**：runWebServer 等待绑定成功才 resolve，失败 reject；桌面端端口占用自动换端口重试（6 次），CLI 明确报错
- **sync-server 限流加固**：整表 clear → 最旧淘汰；键含用户名（防分布式 IP 绕过）；SYNC_TRUST_PROXY 控制 X-Forwarded-For；maxConnections 500
- **API Key 即时生效**：设置/删除 Key 后 provider 缓存失效，无需重启
- **更新下载失败可见**：发现新版本后下载出错弹窗提示官网手动下载；下载进度写日志

## v0.1.70（2026-08-28）— 更新器修复 · 静默可见性 · 布局重构

### 修复
- **Linux 自动更新下载失败根因**：打包环境下 `update-available` 回调的 info 参数为 undefined，旧代码 `info.version` 在监听器内抛 TypeError，中断 updater 事件派发导致 autoDownload 永不启动——全部监听器改 null-safe 且绝不在事件回调抛错
- **阶段静默深度优化**：服务端 progress 心跳新增阶段语义（模型推理中/执行工具中/等待权限确认）与子代理计数；客户端新增**顶部常驻活动条**（生成期间始终可见、滚动不影响：阶段 + 第 N 步 + 已 X 分 Y 秒 + N 工具步 + M 子代理）；回合边界（turnStart/turnEnd）继续播报
- **text=0 补偿反馈**：模型执行完工具但未输出总结时，done 提示改为「本轮共执行 N 步工具操作、交付 M 个文件，模型没有输出总结文字——可追问『总结一下刚才的工作』」

### 界面
- 输入框上方状态条文案缩短（⏳ N 步 · X 分 Y 秒 · N 工具步），移除冗余停止提示（按钮就在下方）
- **轨迹面板固定左侧栏**：聊天框左侧常驻「🧭 轨迹」栏，点击展开本轮轨迹详情（回合/工具/子代理），与消息顶部按钮等效
- **子代理面板右置**：顶栏「🤖 子代理 N」按钮展开右侧面板，列出本会话全部子代理（任务 + 结果可展开），与任务面板互斥
- Windows 更新完成弹窗改为友好提示（「更新已就绪」+ 正向文案，不再是报错观感）

## v0.1.69（2026-08-28）— 质量加固版（Phase 1）

### 修复
- 计费：`pricing.overrides` 根级价格现在同时传播到高峰价——此前高峰时段自定义价格被内置 peak 价替代，费用估算/护栏口径失真（H1）
- 调度：修复 every 任务执行期间 `pause` 被隐式恢复的确定性 bug（H2）；kill 前校验 PID 归属，防 PID 复用误杀（M11）
- 并发：新增 `src/atomic-write.js`（pid+随机 tmp 原子写 + O_EXCL 文件锁与陈旧锁回收）；config/credentials/update-state/session/session-index/sync 状态全部原子化；调度与任务读改写加锁（H3/H4）
- 压缩：手动 `/compact` 与自动压缩统一实现（同款 `<conversation_summary>` 标记，增量压缩可识别），修复双实现分叉（M7）
- 记忆：日期戳统一走配置时区（默认北京时间），修复 journal UTC 口径漂移（M8）
- 内存：undo 备份增加全局上限（64 文件 / 20MB，超限淘汰最旧），防长会话内存膨胀（M9）
- WebUI：主「■ 停止」只中断本任务（带 taskId），不再误伤其他标签页并发任务（L1）；`_activeTools` 被拒条目即时清理（L2）；任务面板保留最近完成历史并按年龄+数量双阈值清理（L3）
- 桌面/后台：worker/daemon/sleeper spawn 补 error 监听，ENOENT 不再崩进程（M12）；WebUI 自启失败给出可见提示（L6）

### 性能
- 上下文语义回收改为增量 token 求和（原每步全量重算，≤500×n）（M10）
- 费用护栏今日累计按 cache-stats 文件 mtime 缓存，不再每步全量解析（M10）

### 测试
- smoke 52 组 / e2e 21+16+7 / bench 38 断言全绿；新增原子写与文件锁、计费覆盖传播、pause 状态决策三组回归
