# v0.16.0 计划：审计止血 + 垂域 Pack 平台起步 + DeepSeek 应用能力补全

> 输入：`MingDao-Harness-v0.15.0-审计与竞品分析报告.md`、`MingDao-Harness-v0.15.0-竞品矩阵与路线图.html`、
> 用户 2026-12-31 点名的两项待办（缓存分口径/子代理共享前缀、图片识别 + DeepSeek 应用全家桶）。
> 基线：v0.15.0（main `3477e3f`，tag `v0.15.0` → `e1ddbf1`）。本文件在开发过程中持续更新；
> 发布时以 `RELEASE-NOTES-0.16.0.md` 为准。
>
> **主题**：先按路线图「阶段 0 · 止血与地基」把审计高/中项收口（这些本该在 v0.15.x 落地，v0.15.0 已先发），
> 同时迈出路线图「阶段 1 · v0.16.0 垂域 Pack 平台 MVP」的第一刀（Pack 受约束能力面），并把用户点名的
> DeepSeek 对齐两项（缓存命中率分口径 + 子代理共享前缀；图片识别 hasFiles 修复 + 应用全家桶核对）做掉。
>
> 原则：保持既有架构/接口/行为连续——默认路径字节级不变；新增行为用显式字段/开关表达；旧数据（cache-stats 等）向后兼容；
> 每项配回归测试 + 变异守卫；全部门禁通过后按 v0.15.0 同一发布链发 v0.16.0。

---

## 0. 范围总览（按优先级）

### P0 审计高优先（路线图阶段 0 必做）

| 编号 | 等级 | 问题 | v0.16.0 处置 |
| --- | --- | --- | --- |
| O-0 | 高 | worker 把 stalled/blocked 记为 done，链式编排「假成功」 | `tasks/worker.js` 结局映射 + `schedule.js` 依赖判定 `!stalled` + 通知口径 + 测试 |
| T-0 | 高 | AbortSignal 未贯穿工具层，停止/看门狗对在途 bash/MCP/task 无效 | 工具 ctx 暴露实时 signal；bash 进程组 kill、MCP `notifications/cancelled`、fetch/fs 检查 abort；测试「停止后 1s 内在途 bash 被杀」 |
| S-1 | 高 | 桌面 `js-yaml@4.3.2` 高危公告，依赖审计门禁当前为红 | `desktop/package.json` overrides → 4.3.3，刷新 lock，`dependency-audit` 回绿 |

### P1 审计中/低优先（可落地的止血与地基）

| 编号 | 等级 | 问题 | v0.16.0 处置 |
| --- | --- | --- | --- |
| S-2/X-2 | 中 | 长驻进程无全局 `unhandledRejection` 护栏 | 新增 `src/process-guards.js`；Web 服务 / 桌面主进程 / 调度守护安装「记录+计数+限频告警+不退出」护栏；子进程实测 |
| SE-1 | 中 | schedule/worker 子进程透传完整 `process.env`（含 API Key） | spawn 改用现有 `buildChildEnv` 白名单；测试断言子进程 env 不含 `DEEPSEEK_API_KEY` |
| X-3 | 中 | hooks 未知 decision 被当放行 | 非 `approve`（含 `deny`/拼写错误/无 decision）一律 block，保持空输出放行；测试 |
| O-4 | 中 | daemon 崩溃恢复写回不持锁、不复查 paused | 恢复路径改「锁内重读再写」，不覆盖恢复期间 pause/remove；测试 |
| S-6 | 低 | `SECURITY.md` 支持版本漂移、doc-lint 无断言 | 更新 SECURITY 到 `0.16.x`；`doc-lint` 加「SECURITY 支持版本含当前 minor」断言 |
| A-2 | 中 | 内核 import Web 层模块（分层倒置） | `shouldContinueAfterModel` → `src/agent-policy.js`；`MAX_FILE_READ_BYTES` → `src/constants.js`；`appContentToText` → `src/content-projection.js`；web 侧原路径保留 re-export（接口连续）；结构守卫「`src/` 非 web 模块不得 import `./web/*`」 |
| S-7 | 低 | bwrap `cwdInsideMdh` 用字符串前缀而非 realpath | realpath 后比较；测试 |
| X-4 | 低 | 技能描述进 system 无围栏 | 技能清单改用 `fencedBlock`（与记忆同口径） |
| X-5 | 低 | 压缩摘要定位靠子串匹配 | 结构化/带标记定位 + 旧格式兼容；测试 |
| A-3/E-1 | 中 | Pack `permissions` 只声明不强制、Pack 与宿主同进程 | **第一刀**：为 Pack 的**受控能力面**（`ctx.readJson` / `writeJsonAtomic` / `fetch` / `env` / `audit` / `storage`）建立宿主代理并按 `manifest.permissions` **强制**（fs 白名单目录、net 域名白名单、env 键白名单，fail-closed）；`pack verify --runtime` 输出隔离等级报告；文档如实区分「受控 API 已强制 / 直接 node:fs、fetch、process.env 仍与宿主同进程（进程级隔离留 v0.16.x–v0.17）」；测试 + 变异 |

### P2 用户 2026-12-31 点名（必须进 v0.16.0）

| 编号 | 用户诉求 | v0.16.0 处置 |
| --- | --- | --- |
| U-CACHE | 子代理共享前缀 + 命中率分口径展示，对齐 DSH 统计口径 | ① 子代理复用主代理 system prompt（`SUBAGENT_DELEGATION` 作为追加 user/runtime-context 消息，不再替换 system）；工具集与父保持一致（非只读子代理）；② 子代理 usage 继续并入总账（计费/护栏不变），但 `cache-stats` 记录子代理分量；汇总/仪表盘/`/cost` 分「主代理命中率」「含子代理总命中率」；③ 旧记录向后兼容 |
| U-IMG | v0.15.0 实测仍无法识别图片；核查桌面版 DeepSeek API 应用全家桶是否全面实现 | ① `app-mode-run.js` 调 `streamAppChat` 补传 `hasFiles`（修复缺 `anthropic-beta: files-api-2025-04-14` 的强嫌疑根因）+ 断言 beta 头的测试；② 普通模式图片门禁给出可操作的 vision 模型指引；③ Web/桌面应用模式支持非图片文档（PDF/Word/PPT → `rich_layout_recognition`）或明确边界；④ 同步 `capability-matrix.js`（文件输入、文档、ASR/TTS 的真实状态）；ASR/TTS 本轮若未接 Web 入口，矩阵与文档如实保留 `—` 并写明 CLI-only，列入遗留项；⑤ 真机 live 如条件允许则实跑并记录，否则在发布说明如实写「未线上验证」 |

### 不在 v0.16.0（如实列为遗留项）

- **路线图阶段 1 剩余**：Pack 工具进 worker/子进程（真隔离）、真实中医 Pack `tcm-intake` 评测、Pack 注册表 sha256 + ed25519 签名、3–5 角色 `team` 编排（C-1/O-2）。本轮只把「受约束能力面 + 验证报告」做成第一刀；完整 MVP 需要独立版本窗口。
- **审计其余项**：A-1（TurnState 收敛 39 依赖）、A-4（app.js 拆分 + checkJs）、S-3（请求路径同步事件追加）、S-4（`.sig` 接入 CI + feed 探针）、S-5（RC 工具链 + release-state 闸门；v0.16.0 仍需在发布说明 §偏离记录）、O-1（审批持久化挂起）、E-2（MCP Streamable HTTP + OAuth）、T-1（Windows/macOS 沙箱）、E-3（工具渐进加载）、U-1（输入框 I-05/I-07/I-08/I-09/I-11）、U-2（设置概念收敛）、X-1（空 catch 分级）、SE-2（版本 IPC）。
- **真机待验证**：macOS Squirrel 更新、Linux+bwrap、UOS/鸿蒙真机、Windows MCP npx spawn、Playwright 本机执行、真实 DeepSeek read_url/title/refusal 与 Files 上传→识别→DELETE（如本轮未实跑）。

---

## 1. 用户点名项（2026-12-31 只读排查结论，保留备查）

### 1.1 缓存分口径 + 子代理共享前缀

- 本机 `~/.mingdao/cache-stats.jsonl`（240 条）按 UI 口径 `hit/(hit+miss)` 合计 **80.3%**。
- 按 `byTool` 是否含 `task` 归因（DeepSeek 主回合 15 条）：带 `task` 回合 8 个 **79.9%**（单回合 prompt 8.8M–14.2M）；不带 `task` 回合 7 个 **93.7%**（多步 94.1%）。
- `src/agent-tasks.js:101` 起：子代理使用全新 system prompt（「你是主智能体 MingDao 派出的子代理…」）→ 首请求 0% 命中；`:118-127` 把子代理 usage 并入父回合。
- DSH 对照：`dsh-token-meter` / `dsh-client-ui-chat` 口径 `cacheRead/(uncached+cacheRead+cacheWrite)` 按整会话日志汇总；`dsh-subagent/src/child-agent.ts` 子代理是独立 child session，`SUBAGENT_DELEGATION_CONTEXT` 是 runtime-context 而非 system section（「system prompt stays uniform across parents and children」）；子代理用量不并入父会话。
- 边界：`cache-stats.jsonl` 只有回合级汇总，无法逐请求拆主/子；DSH 99.5% 为用户现场观察，未复算。

### 1.2 图片识别 + 应用全家桶

- **强嫌疑根因**：`src/web/app-mode-run.js:333` 调 `streamAppChat` 未传 `hasFiles`；`src/deepseek-app.js:646/657` 只有 `hasFiles===true` 才加 `anthropic-beta: files-api-2025-04-14`。CLI `src/commands/app.js:830` 有 `hasFiles: attachments.length > 0`。
- 普通 Agent 模式：`src/web/attachments.js:25` 图片仅 `visionSupported` 放行；`src/models.js:45` 只有 vision 家族 `supportsVision:true`；默认 `deepseek-flash`/`deepseek-v4-pro` 不支持 → 报「当前模型不支持图片输入…」。
- 应用全家桶（桌面=内置同一份 WebUI）：搜索/深度思考/阅读链接/安全校验/标题/latest_reminder/拒答 ✓；图片 Files 代码已实现待修 beta 头；非图片文档（PDF/Word/PPT）仅 CLI `--file`；ASR/TTS 仅 CLI。
- 矩阵漂移：`capability-matrix.js:67`「文件输入（Files）」仍标 `webui:false`。

---

## 2. 验收口径（发布前逐条核对）

1. `npm run typecheck`、`npm run typecheck:strict`、`node scripts/doc-lint.mjs`、`npm run -s preflight` 全绿。
2. `TMPDIR=$(mktemp -d) node test/smoke.js`、`TMPDIR=$(mktemp -d) node test/run-all.mjs` 全绿（含新增套件）。
3. 视觉门禁 `node scripts/ui-visual-check.mjs --out …` 108/108（或按本轮基线更新）。
4. `npm run -s mutate:shard`（四片）无逃逸；新批次登记进 README 变异总数。
5. 新行为有回归断言与变异守卫；旧数据/旧接口向后兼容有断言。
6. `node scripts/dependency-audit.mjs` 退出 0；根/desktop audit 0。
7. 发布：CI 六腿+audit+visual+playwright 绿 → bump 0.16.0 → tag → Desktop（4 job/OSS 12/12）→ npm publish + verify-npm-tarball → 签名 → 4 feed → 官网 → 深圳镜像 → verify-release → 状态「已验证」→ 论坛公告。
8. `RELEASE-NOTES-0.16.0.md` 如实写：已做/未做、live 未验证边界、审计条目对应关系、政策偏离（minor 未经 RC soak，同 v0.14.0/v0.15.0 记录）。

---

## 3. 工作流与文件归属（并行开发，避免写冲突）

> 约定：`test/run-all.mjs`、`.github/workflows/ci.yml`、`test/mutate/README.md`、`docs/ARCHITECTURE.md`、`README*.md`、`package.json`、
> `install.sh`、`docs/RELEASE-POLICY.md`、`SECURITY.md` 的版本联动由 lead 在集成阶段统一收口（SE-1/S-6 的 doc-lint 改动由 stability 工作流只改 `scripts/doc-lint.mjs`）。

| 工作流 | 范围 | 主要文件 |
| --- | --- | --- |
| audit-core | O-0、O-4、SE-1、X-3 | `src/tasks/worker.js`、`src/schedule.js`、`src/hooks.js`、`src/cli.js`（daemon 恢复段）、`src/tasks.js`、`src/tools/index.js`（仅 env 相关如有） |
| abort-tools | T-0、S-7、A-2 | `src/agent.js`、`src/agent-loop.js`、`src/tools/index.js`、`src/tools/bash.js`、`src/mcp.js`、`src/tools/fetch.js`、`src/tools/fs-tools.js`、`src/tools/git.js`、`src/agent-policy.js`、`src/constants.js`、`src/content-projection.js`、`src/web/viewmodel.js`、`src/web/constants.js`、`src/web/app-projection.js`、`src/session-index.js` |
| stability | S-1、S-2/X-2、S-6、X-4、X-5 | `desktop/package.json`、`desktop/package-lock.json`、`desktop/main.js`、`src/process-guards.js`、`src/web/server.js`（仅入口护栏）、`src/cli.js`（仅 daemon 入口护栏，与 audit-core 协调）、`src/skills.js`、`src/compact.js`、`scripts/doc-lint.mjs` |
| cache-align | U-CACHE | `src/agent-tasks.js`、`src/agent.js`（仅缓存接线，与 abort-tools 协调）、`src/cachestats.js`、`src/web/server.js`（onUsage 记账）、`src/web/app.js`（徽标/仪表盘）、`src/commands/update.js`（/cost）、`src/commands/repl.js`（/cost 如涉及） |
| app-suite | U-IMG | `src/web/app-mode-run.js`、`src/web/app-mode.js`、`src/web/app-files.js`、`src/web/attachments.js`、`src/web/index.html`、`src/web/app.js`（附件区）、`src/web/server.js`（附件校验）、`src/web/capability-matrix.js`、`src/models.js`（如需） |
| pack-runtime | A-3/E-1 第一刀 | `src/packs.js`、`src/pack-permissions.js`（新）、`src/commands/pack.js`、`docs/PACK-API.md`、`packs/**`、`src/index.js`（如导出面变动需同步 gen-api-table） |

**集成（lead）**：合并/审查、`ARCHITECTURE.md` 模块登记、`run-all`/CI 套件登记、变异 README 总数、版本联动、全量门禁、发布链、`RELEASE-NOTES-0.16.0.md` 与最终报告。

---

## 4. 开发中变更记录（已回填，2026-12-31）

| 项 | 落点（摘要） | 测试 | 变异批 | 状态 |
| --- | --- | --- | --- | --- |
| O-0 | `tasks/worker.js#workerOutcome`；`schedule.js#dependencySucceeded`；`notifyTaskDone` 仅 done 报完成 | `test/audit-016-core.js` | batch142（10） | ✅ |
| O-4 | `schedule.js#planScheduleRecovery`/`applyScheduleRecoveryLocked`/`recoverScheduleLocked`；`cli.js` 恢复段改调用 | `test/audit-016-core.js` | batch142（4） | ✅ |
| SE-1 | `proc.js#buildChildEnv` 单源；schedule sleeper/daemon + `tasks.startTask` worker 白名单 env；docs/CONFIG(.en).md 同步 | `test/audit-016-core.js` | batch142（4） | ✅ |
| X-3 | `hooks.js` 仅严格 `approve` 放行；docs/CONFIG(.en).md、ARCHITECTURE 同步 | `test/audit-016-core.js` + `hooks-hardening` | batch142（8） | ✅ |
| S-1 | `desktop/package.json` overrides js-yaml 4.3.3；lock 仅 js-yaml 3 行 | `test/dependency-audit.js`；audit exit 0 | —（锁文件） | ✅ |
| S-2/X-2 | `process-guards.js`；`runWebServer`/`desktop/main.js`/`schedule-daemon` 入口 | `test/process-guards.js`（9 组） | batch144（8） | ✅ |
| S-6 | `scripts/doc-lint-security.mjs` + doc-lint ⑪⑫；`SECURITY.md`→0.16.x；`release-scripts` 改同口径函数 | `test/process-guards.js` + doc-lint | batch144（6） | ✅ |
| X-4 | `skills.js` 技能清单 `fencedBlock('skills_registry')` | `test/process-guards.js` | batch144（3） | ✅ |
| X-5 | `compact.js` 结构化摘要（固定头+随机 marker+闭合锚定，兼容旧格式） | `test/process-guards.js` | batch144（5） | ✅ |
| A-2 | `agent-policy.js` / `constants.js` / `content-projection.js`；原 web 路径 re-export；`layering-guard.js`；浏览器伺服 `/content-projection.js` + `/agent-policy.js`（后者为集成时截获的 401 修复） | `test/layering-guard.js`（4 项） | batch143（4） | ✅ |
| S-7 | `tools/bash.js` cwdInsideMdh realpath 比较 | `test/abort-tools.js` | batch143（2） | ✅ |
| T-0 | `agent.js#getSignal`；`makeToolCtx` 实时只读 signal getter；`runTool` 预中止/aborted；bash 进程组、MCP cancelled、fetch/safe-fetch/fs/git；`task`/`team` 派发未接 signal（遗留） | `test/abort-tools.js`（16 项） | batch143（22） | ✅（含遗留） |
| A-3/E-1 | `pack-permissions.js`；`packs.js` 受控能力面 + 强制 + `buildPackIsolationReport`；`commands/pack.js` `--isolation`/`--runtime`；docs/PACK-API 更新；`examples/packs/tcm-intake`（opt-in 参考 Pack，5 工具/5 约束/9 样例） | `test/pack-permissions.js`（21 项） | batch147（13） | 🟡 第一刀（进程隔离/注册表签名遗留） |
| C-1/O-2 | `team-orchestration.js`；`tools/index.js` `team`（第 14 个内置工具，末尾追加）；`team` 不进 READONLY_TIER_SET | `test/team-orchestration.js`（17 项） | batch148（36） | 🟡 最小可用 |
| U-CACHE | `agent-tasks.js` 共享父 system + delegation user 消息 + 子账；`agent.js` 接线；`agent-loop.js#makeTurnPerf`；`cachestats.js` 分口径；`server.js` onUsage 三参；`web/app.js` 徽标/仪表盘；`commands/update.js`+`repl.js` `/cost` | `test/cache-attribution.js`（13 项） | batch145（30） | ✅（边界见 RELEASE-NOTES §0.1） |
| U-IMG | `app-mode-run.js` `hasFiles` 修复；Web 文档输入（`attachments/app-files/app-mode-run/app.js/index.html`）；vision 指引 + `models.js` 正则；`capability-matrix.js` 同步；真机 live（`docs/LIVE-ACCEPTANCE-0.16.0.md`）；ASR/TTS 未做（CLI-only 如实标注） | `test/web-app-files.js`（36 组）+ capability-matrix（10）+ ui-app-attach（9） | batch146（30） | ✅（ASR/TTS 遗留） |
| 结构收口 | `agent.js` perf → `agent-loop.js#makeTurnPerf`（getter 活读）；ctx 工厂 → `createKernelCtxFactory`；REPL `/cost` 行 → `cachestats.js#costBoxLines`；基线按实测下调 | `test/structure-limits.js` | — | ✅ |
| 文档/套件登记 | `docs/ARCHITECTURE.md`（118 模块 + 边界/口径）；run-all 133 套；CI 45 套件步；`test/mutate/README.md` 1857 条/136 批 | doc-lint / preflight | — | ✅ |

**集成中修复的两个真实缺陷（如实体现在发布说明 §4）**：① `packs/tcm-intake` 默认挂载会向所有默认会话注入 TCM 提示/约束/工具并挤爆紧预算用例 → 改为 `examples/packs/tcm-intake` opt-in（`sync-versions`/`pack-window`/`pack-permissions`/文档同步）；② A-2 把 `shouldContinueAfterModel` 移到 `src/agent-policy.js` 并让 `viewmodel.js` re-export 后，浏览器请求 `/agent-policy.js` 得到 401（同源白名单缺失）→ 整个前端不初始化（视觉门禁「点击 #cfgBtn 设置面板未打开」暴露）→ 加入同源伺服并从 `src/` 读取，`test/layering-guard.js` 补守卫。

**最终门禁结果**：见 `RELEASE-NOTES-0.16.0.md` §3（发布时回填 CI 实测与全量变异 4/4 片结果）。
