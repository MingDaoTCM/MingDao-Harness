# MingDao Harness v0.16.0 发布说明

> 状态：**已验证**（tag `v0.16.0`）
> 主题：**审计止血与地基收口（O-0/T-0/S-1/S-2/SE-1/X-3/O-4/A-2/S-6/S-7/X-4/X-5）+ 垂域 Pack 受约束能力面第一刀（A-3/E-1）+ 小团队并行编排（C-1/O-2 最小版）+ 用户点名两项：缓存分口径/子代理共享前缀（对齐 DSH 口径）、图片识别 hasFiles 根因修复 + Web 文档输入 + 应用全家桶矩阵同步**
> 性质：**minor**（含安全边界/依赖/行为变化，见 §7 行为变更与边界）
> 依据：`MingDao-Harness-v0.15.0-审计与竞品分析报告.md`、`MingDao-Harness-v0.15.0-竞品矩阵与路线图.html`、用户 2026-12-31 点名事项；分诊与验收口径 `docs/PLAN-v0.16.0.md`

---

## 0. 用户点名（2026-12-31）：缓存命中率分口径/子代理共享前缀 + 图片识别/应用全家桶

### 0.1 缓存命中率分口径 + 子代理共享主代理前缀（对齐 DSH 统计口径）

- **根因（只读排查 + 本机账单复算）**：本机 `~/.mingdao/cache-stats.jsonl` 按 UI 口径 `hit/(hit+miss)` 合计 **80.3%**；按 `byTool` 是否含 `task` 归因：带子代理回合 8 个 **79.9%**、不带子代理回合 7 个 **93.7%**（多步 94.1%）。`src/agent-tasks.js` 此前给每个子代理**全新 system prompt**（「你是主智能体 MingDao 派出的子代理…」）并把子代理 usage **并入父回合**，于是「父回合命中率」被首请求 0% 命中的子代理按权重拉低。对照 DSH：`dsh-token-meter`/`dsh-client-ui-chat` 按整会话日志 `cacheRead/(uncached+cacheRead+cacheWrite)` 汇总；`dsh-subagent` 子代理是独立 child session、`SUBAGENT_DELEGATION_CONTEXT` 是 runtime-context 而非 system section（「system prompt stays uniform across parents and children」）。
- **子代理共享前缀**：`spawnTask` 现在令子代理 `messages[0]` **复用主代理同一个 system prompt 原文**（逐字节相同）；子代理职责/只读限制/汇报要求作为 `<subagent_delegation>` 追加进 user 消息首部（与 `<subagent_task>` 清晰分隔）。同模型前提下 `task` 首请求即可命中主代理已缓存的 system+tools 前缀；拿不到父 system 的旧调用路径回退旧行为（兼容 `agent-loop-split` 等直接构造 `makeSpawnTask` 的调用）。
- **分口径统计与展示**：子代理 usage 继续**全额并入父回合总账**（计费/护栏/`res.usage` 语义不变，v0.4.6），同时累计独立子账（`prompt/completion/hit/miss/calls`，不往 `usage` 加字段）→ `cache-stats` 仅在有子代理用量时写 `subPrompt/subCompletion/subHit/subMiss/subCalls`（全零不写，旧记录读侧按 0 → `mainRate===rate`、`subRate===null`；子账夹取不超过总账）。`summarizeCacheStats`/`costBreakdown`/`costMonthlyReport` 新增 `mainRate`（主代理）/`subRate`（子代理）/`subCalls`；`rate` 仍为含子代理总口径。展示：WebUI 费用徽标（有子代理：`含子代理总命中 X% · 主代理命中 Y%`）、省钱仪表盘 `#dashCacheNote`、CLI `/cost` 与月度报告、REPL `/cost`（`costBoxLines`）均分口径；**无子代理时文案与数值逐字不变**。
- **回归**：`test/cache-attribution.js` 13 项；`batch145` **30 条**全中；`smoke §44/§50b/§140`、`agent-loop-split`、`cache-stability`、`memory-recovery`、`e2e-local`、`readonly-subagent-fetch`、`subagent-event-scope` 全绿。
- **边界（如实）**：① `routing` 打开且子代理走 executor（与父模型不同）时，首请求仍不命中前缀缓存（缓存按模型隔离）；② 只读子代理 system 共享但 tools 仍按 `READONLY_TOOLS_SET ∩ presetTools` 裁剪 → 仅 system 段可命中；③ 子代理自动压缩会把 user 里的 delegation 替换为摘要（权限/工具白名单仍强制，汇报要求可能弱化）；④ `cfg.schemaTier=true`（显式省 token 旋钮）下父子历史差异可能让 tools 字节不同，默认关闭；⑤ 旧 `cache-stats` 记录无法追溯主/子拆分；⑥ `ctx.llm`（Pack 模型调用）计入主代理桶；⑦ 本机 80.3%→分口径 93.7% 是按 `byTool` 归因的既有数据，未逐请求拆分；DSH 99.5% 为用户现场观察值，未在本机复算。

### 0.2 图片识别仍失败（用户实测 v0.15.0）——根因修复 + 真机验证 + 应用全家桶

- **根因（代码 + 真机对照确认）**：`src/web/app-mode-run.js` 调 `streamAppChat` **未传 `hasFiles`**；而 `src/deepseek-app.js` 只有 `hasFiles===true` 才加 `anthropic-beta: files-api-2025-04-14`（CLI 一直有传）。真机实测（`docs/LIVE-ACCEPTANCE-0.16.0.md`）：同一上传图片，**不带头**时上游直接报 `Missing or invalid anthropic-beta header`；**带头**时模型正确识别图中文字 `MDH-0.16` 与红色圆形。修复：传 `hasFiles: uploadedFileIds.length > 0 || documentBlocks.length > 0`；`test/web-app-files.js` 断言有图/有文档/混合 → 带头，无附件/第二轮无图 → 不带头。
- **普通 Agent 模式 vision 指引**：`attachments.js#visionUnsupportedError(visionModels)` 重写错误文案（保留旧关键词 `customModels`/`supportsVision`），并从当前账号真实模型发现结果中列出可用 vision 模型；`models.js` vision 家族正则放宽覆盖 `deepseek-v4-flash-vision-exp`、`DeepSeek-V4.1-Flash-Vision 1017`、`DeepSeek-V4.1-Vision 1017`、`deepseek-v4-vision`、`DeepSeek-V4.1-Pro-Vision 1017`，普通 flash/pro 不误判。默认 `deepseek-flash`/`deepseek-v4-pro` 仍不支持图片（门禁保留），但报错给出四条可操作路径（含应用模式）。
- **Web/桌面应用模式新增非图片文档输入**：PDF / Word / PPT（`.pdf .doc .docx .ppt .pptx`）→ base64 dataURL → `uploadAppFile`（`purpose=rich_layout_recognition`，MIME/purpose 复用 `commands/app.js` 口径）→ `document(file)` 块，与图片共用上传/引用/清理/失败中止生命周期；落盘 user 仍为 `[文档：name]` 文本；Web 传输上限单文档 ≤20MB、全部附件 dataURL 合计 ≤36MB（受 `/api/chat` 40MB 请求体约束；更大文件指路 CLI `--file` 100 MiB）；普通 Agent 模式选文档被明确拒绝并提示开应用模式或走 CLI。
- **能力矩阵诚实化**（`src/web/capability-matrix.js`）：「文件输入（Files）」→ `webui:true`，note 写明 CLI `--file` 与 Web 图片+PDF/Word/PPT 经 Files API、自动清理、Web 20MB/36MB 口径，并补 `webuiEvidence`（测试真实复核 token）；ASR/TTS 保持 `webui:false`，note 改 `CLI-only（WebUI 未接，v0.16.0 如实保留）`；WebUI ✓ 6→7、— 3→2。
- **ASR/TTS Web 入口未做**（审计 C-2 仍未关闭）：需完整音频采集/上传/播放 UI + API + 计费/采样率校验 + 测试，本轮不做半截入口，如实列遗留。
- **真机未覆盖**：PDF/Word/PPT 的 `rich_layout_recognition` 上传与版面解析效果只有假 fetch 本地契约测试；WebUI/桌面端点击上传的端到端 UI 流程未在安装包内实跑；`scripts/live-contract.mjs` 全量 8 项未重跑；v0.15.0 台账中待跑项仍待跑。详见 `docs/LIVE-ACCEPTANCE-0.16.0.md`。
- **回归**：`test/web-app-files.js` **36 组**；`capability-matrix` 10 项；`ui-app-attach` 9 组；`app-mode*` 全绿；`batch146` **30 条**全中；smoke §29/§111/§146 全绿。

---

## 1. 审计处置（v0.15.0 报告 → v0.16.0）

| 编号 | 等级 | 项 | 状态与落点 |
| --- | --- | --- | --- |
| O-0 | 高 | worker 把 stalled/blocked 记为 done，链式编排假成功 | ✅ `tasks/worker.js#workerOutcome`（stalled/blocked→failed，note 写明原因；capHit/truncated→failed、aborted→killed）；任务记录持久化 `outcome/stalled`；`schedule.js#dependencySucceeded` 要求 `done` 且非 stalled/blocked（旧记录兼容）；`depsSatisfied` 与 `runOnce` 共用；`notifyTaskDone` 只在 done 报完成。`test/audit-016-core.js` + `batch142`（10 条） |
| O-4 | 中 | daemon 崩溃恢复写回不持锁、不复查 paused | ✅ `schedule.js#planScheduleRecovery`（锁外存活检查，遵守 M-6）+ `applyScheduleRecoveryLocked`（锁内重读+指纹校验+写回）+ `recoverScheduleLocked`；`cli.js` 恢复段改调用它。恢复窗口内 pause/remove 不被旧快照覆盖。`audit-016-core` + `batch142`（4 条） |
| SE-1 | 中 | schedule/worker 子进程透传完整 env | ✅ `buildChildEnv` 单源移到 `src/proc.js`（`bash.js` 再导出同一函数）；schedule sleeper/daemon 与 `tasks.startTask` worker 均改白名单 + `MINGDAO_HOME`。**行为变化**：仅靠环境变量提供 API Key 且未存 key 的用户，后台 worker/调度子进程不再继承该 Key（见 §7）。`audit-016-core` + `batch142`（4 条） |
| X-3 | 中 | hooks 未知 decision 当放行 | ✅ PreToolUse 非空输出必须是 JSON 对象且 `decision` 严格等于 `approve` 才放行；block/deny/未知/缺 decision/非对象一律 fail-closed；空输出仍放行；非法 JSON 与截断文案保留。`docs/CONFIG(.en).md` 同步。`audit-016-core` + `batch142`（8 条） |
| S-1 | 高 | 桌面 `js-yaml@4.3.2` 高危公告、依赖审计门禁红 | ✅ `desktop/package.json` overrides `js-yaml@>=4.0.0 <4.3.3 → 4.3.3`，lock 仅 js-yaml 3 行变化；`node scripts/dependency-audit.mjs` **exit 0**；根/desktop audit 0。`test/dependency-audit.js` |
| S-2/X-2 | 中 | 长驻进程无 `unhandledRejection` 护栏 | ✅ 新增 `src/process-guards.js`（记录+计数+限频告警+不退出；同进程多入口引用计数共享监听器；不接管 `uncaughtException`）；Web `runWebServer` / `desktop/main.js` / `schedule-daemon` 三入口安装。`test/process-guards.js` 9 组（含子进程存活 + 对照组）+ `batch144`（8 条） |
| S-6 | 低 | SECURITY 支持版本漂移、doc-lint 无断言 | ✅ `SECURITY.md` → `0.16.x (current: 0.16.0)`；新增 `scripts/doc-lint-security.mjs` 纯函数 + doc-lint ⑪（支持版本含当前 minor；开发窗口允许领先一个 minor 且需有对应 PLAN）与 ⑫（CHANGELOG 版本章节唯一）；`test/release-scripts.js` 改用同口径函数。`batch144`（6 条） |
| X-4 | 低 | 技能描述进 system 无围栏 | ✅ `skills.js` 技能清单走 `fencedBlock('skills_registry')`（保留 200 字截断/折叠语义）。`batch144`（3 条） |
| X-5 | 低 | 压缩摘要定位靠子串匹配 | ✅ `compact.js` 结构化摘要定位（固定摘要头 + 随机 marker + 闭合锚定），兼容旧格式；用户消息含 `<conversation_summary>` 不再误切；摘要正文闭合标签中和。`batch144`（5 条） |
| A-2 | 中 | 内核 import Web 层模块（分层倒置） | ✅ 新增 `src/agent-policy.js`（shouldContinueAfterModel）、`src/constants.js`（MAX_FILE_READ_BYTES 单源）、`src/content-projection.js`（projectAppContent/appContentToText）；`agent.js`/`fs-tools.js`/`session-index.js` 改 import 新模块；`web/viewmodel.js`/`web/app-projection.js` 保留 re-export（同一函数对象）；`test/layering-guard.js` 守卫「非 web 模块不得静态 import web」（仅 3 条启动入口白名单例外）；浏览器同源伺服 `/content-projection.js` 与 `/agent-policy.js`。`batch143`（4 条） |
| S-7 | 低 | bwrap `cwdInsideMdh` 用字符串前缀而非 realpath | ✅ `tools/bash.js` 对存在路径 realpath 后比较；任一侧失败保守回退旧判定。`test/abort-tools.js`（符号链接进 mdh 走文件级遮蔽 + 反向对照）+ `batch143`（2 条） |
| T-0 | 高 | AbortSignal 未贯穿工具层 | ✅ `agent.js` 内核 ctx 挂 `getSignal`；`makeToolCtx` 冻结对象加**不可枚举只读实时 `signal` getter**（两档都可用；`Object.keys` 白名单不变）；`runTool` 预中止不 dispatch、结果 `aborted:true`；bash 进程组 SIGTERM→150ms SIGKILL→600ms 兜底返回；MCP abort 发 `notifications/cancelled` 后 reject；fetch/safe-fetch/fs/git 检查并透传 signal；`task`/`team` 派发本身未接 signal（遗留）。`test/abort-tools.js` 16 项 + `batch143`（22 条） |
| A-3/E-1 | 中 | Pack `permissions` 只声明不强制、同进程 | 🟡 **第一刀（部分）**：受控能力面 `readJson/writeJsonAtomic/fetch/env/audit/storage` 按 manifest `permissions` 强制（fs realpath 前缀边界、net 精确/`*.` 通配仅 http/https、env 键白名单；未声明=拒绝；拒绝 `PACK_PERMISSION_DENIED` + 可见告警 + 审计）；`pack.mjs` 仍与宿主同进程，直接 `node:fs`/全局 `fetch`/`process.env` 未拦截；`pack verify --isolation`（纯静态）/`--runtime`（先报告再执行运行时校验，H-9 语义不变）；`docs/PACK-API.md` 如实边界 + §10 遗留。`test/pack-permissions.js` 21 项 + `batch147`（13 条） |
| C-1/O-2 | 中 | 无小团队并行编排 | 🟡 **最小可用**：新增 `team` 工具（`TOOLS` 末尾，第 14 个内置工具）：2–5 角色并行 fan-out（`Promise.allSettled`）、按输入顺序汇合、部分失败显式标注、单角色 6000 / 总 24000 字符截断、失败原因、`onEvent` 可观测；走既有权限/审计/子代理链路。`test/team-orchestration.js` 17 项 + `batch148`（36 条） |

### 未做（如实，留后续版本）

- **路线图阶段 1 剩余**：Pack 工具进 worker/子进程真隔离、`permissions.fs × config.fsAllowDirs` 交叉校验、受控 fetch 的 SSRF/DNS 钉扎与 `config.net` 闸门、Pack 注册表 sha256 + ed25519 签名、storage 加密、真实中医 Pack 临床评测；`team` 的 DAG/角色间消息/跨轮角色记忆/团队级取消/审批聚合，只读档（`schemaTier=true`）下 `team` 不可见，`roles` 全只读不自动放行。
- **审计其余项**：A-1（TurnState 收敛 39 依赖）、A-4（app.js 拆分 + checkJs）、S-3（请求路径同步事件追加）、S-4（`.sig` 接入 CI + feed 探针）、S-5（RC 工具链 + release-state 闸门）、O-1（审批持久化挂起）、E-2（MCP Streamable HTTP + OAuth）、T-1（Windows/macOS 沙箱）、E-3（工具渐进加载）、U-1（输入框 I-05/I-07/I-08/I-09/I-11）、U-2（设置概念收敛）、X-1（空 catch 分级）、SE-2（版本 IPC）、C-2（Web ASR/TTS）。
- **T-0 边界**：`task`/`team` 子代理派发未接当前 step signal（停止父回合仍需等子代理收口）；Windows 的进程组 kill 仅 `child.kill` + 兜底，未实机验证；`git` 在途中止仅 POSIX 假脚本验证。
- **O-0 边界**：`agent.runTurn` 返回 `status:'error'`（如本地模型 507）仍映射 `done`（但持久化 `outcome:'error'`）；worker `process.exitCode` 仍只由 `res.truncated` 决定（stalled/blocked 状态为 failed、退出码 0）。
- **参考 Pack 位置**：`examples/packs/tcm-intake`（**opt-in**，不随内置 `packs/` 默认挂载；避免把中医约束/提示/5 个工具强加给所有默认会话——默认挂载示例见 `packs/example-hello`；启用：`config.packs: ["./examples/packs/tcm-intake"]`）；`pack verify --isolation` 或 `loadPack` 直测。
- **真机待验证**：macOS Squirrel 更新、Linux+bwrap、UOS/鸿蒙真机、Windows MCP `npx` spawn、Playwright 本机标准 Chromium（CI 已实跑）、真实 PDF/Word/PPT 富解析、桌面安装包内图片/文档上传 UI 端到端、`/updates/` `.sig` 状态（历史遗留）。

---

## 2. 行为变更 / 兼容性说明（升级前请读）

1. **环境变量 API Key 的后台继承（SE-1）**：只通过环境变量提供 API Key、未写入 `mingdao key set`/`config.json.apiKey` 的用户，`schedule`/`tasks` 后台子进程不再继承该 Key（`DEEPSEEK_API_KEY`/`MINGDAO_API_KEY`/`*_TOKEN`/`DATABASE_URL` 等敏感名被过滤，保留 PATH/TEMP/SystemRoot/NODE_OPTIONS/MINGDAO_HOME 等）。需在凭证库保存 Key，或为后台任务显式配置。
2. **hooks PreToolUse（X-3）**：以前只认 `{"decision":"block"}`，其它值（`deny`、拼写错误、缺字段）被放行；现在**只有严格 `approve` 才放行**，其余 fail-closed；空输出仍放行。自定义 hook 请输出合法 JSON 且 decision 为 `approve`/`block`（并配 `reason`）。
3. **Pack 权限（A-3 第一刀）**：使用受控能力面（`ctx`/`toolCtx` 的 `readJson`/`writeJsonAtomic`/`fetch`/`env`/`storage`）的 Pack 必须声明对应 `permissions`；未声明/越界会被拒绝（`code:'PACK_PERMISSION_DENIED'`）并写告警/审计。直接 `node:fs`/全局 `fetch`/`process.env` 的旧 Pack 行为不变（仍不受约束，告警文案已准确化）。`ctx.llm` 在 `createPack` 装载期不可用（明确抛错，执行期用 `toolCtx.llm`）。
4. **tcm-intake 不在内置默认挂载**：参考 Pack 移至 `examples/packs/tcm-intake`（opt-in），默认工具数仍为 14（13 旧 + `team`），不会自动挂 TCM 提示/约束/工具。
5. **`team` 工具**：新增第 14 个内置工具（追加在 `TOOLS` 末尾，既有 0–12 顺序不变）；走 `permission.check('team', args)`；不属 `READONLY_TOOLS`、不进 `READONLY_TIER_SET`。
6. **子代理 system prompt**：由全新子代理 system 改为复用父 system + user 首部 `<subagent_delegation>`（同模型可命中前缀缓存）；依赖旧子代理 system 文案的外部观察/测试请改识别 delegation 标记（仓库内相关测试已同步）。
7. **缓存统计展示**：有子代理数据时出现「主代理/含子代理总/子代理」分口径文案；无子代理时文案、数值与旧版逐字一致；旧 `cache-stats` 记录保持可读（`mainRate===rate`、`subRate===null`）。
8. **Web 应用模式文档输入**：`.pdf/.doc/.docx/.ppt/.pptx` 允许在应用模式上传（单文档 ≤20MB、全部附件 dataURL ≤36MB）；普通 Agent 模式文档被拒绝；图片/文本附件行为不变。
9. **worker 结局映射（O-0）**：stalled/blocked 由 `done` 改为 `failed`（依赖链不再放行）；任务记录新增 `outcome`/`stalled` 字段；历史记录缺字段向后兼容。
10. **结构基线（只降）**：`createAgent 1586→1562`、`runTurnInner 1347→1333`、`runWebServer 986→985`、`handleChat 673→670`、`runRepl 687→683`（本轮新增接线由 lead 抽取 `makeTurnPerf`/`createKernelCtxFactory`/`costBoxLines` 抵消，全部低于旧基线）。

---

## 3. 门禁（本机 + CI 实测）

- 本机：`typecheck` **0** / `typecheck:strict` **0/0** / `doc-lint` ✓ / `preflight` ✓ / `smoke` **exit 0**（193 条 ✓）/ `run-all` **133/133** / 视觉门禁 **108/108**（4 组合 × 5 屏）/ `dependency-audit` **exit 0**（根 + desktop audit 0）。
- 变异：**1670 → 1857 条 / 129 → 136 批**；新增 `batch142`（26）、`batch143`（28）、`batch144`（24）、`batch145`（30）、`batch146`（30）、`batch147`（13）、`batch148`（36）；重锚 `batch24 ⑦`、`batch71 ⑧`、`batch113 ⑪⑫`、`batch143 ㉘`（另 `batch142`/`batch147`/`batch148` 为新批）。**本机全量 `mutate:shard` 4/4 片全中（136 批 1857 条，0 逃逸）**（HEAD `d7eff21`；`/tmp/mutate-v016-final3.log`）。
- 真机 live：图片 Files 上传→引用→识别→DELETE 4 请求实测通过 + 无 beta 头对照报错（`docs/LIVE-ACCEPTANCE-0.16.0.md`）。
- **CI 实测**（run `52961555640` @ `d7eff21`，attempt 1，12:06:16→12:41:29Z）：六腿全绿 **35m12s**——ubuntu18 34m51 / windows 28m34 / macOS 26m59 / ubuntu20 22m00 / ubuntu22 21m55 / ubuntu24 16m59；`playwright-e2e` **41s**（Chrome for Testing + Headless Shell 真下载，4 spec 7.4s 全过）；Dependency Audit ✓（21s）；Visual Gate ✓（108/108，2m00s）；coverage（ubuntu20 腿，src 118 文件）：**code-lines 77.2%**（31413/40689，基线 74.8%，**+2.4pp**）· **all-lines 53.8%**（31413/58399）· **functions 83.3%**（2764/3317）；Windows shard3 **34/34 批**（含 batch132 18/18）。
- 新增套件 7 个已接入 `test/run-all.mjs` 与 `.github/workflows/ci.yml`（45 套件 Linux 步）：`audit-016-core`、`abort-tools`、`process-guards`、`layering-guard`、`cache-attribution`、`pack-permissions`、`team-orchestration`。

---

## 4. 未做/未验证（汇总）

见 §1「未做（如实）」；`scripts/coverage-baseline.json` 元数据未刷新到 0.16.0（沿用 v0.14.2 实测；floor 74.8%/52.5%/81.8% 未抬升，CI 本轮实测覆盖率见 §3）。另外本轮把 `packs/tcm-intake` 从内置 `packs/` 移到 `examples/packs/`（opt-in）并同步 `sync-versions.mjs`/`pack-window.js`/`pack-permissions`/PACK-API/CHANGELOG-PACK，原因是默认挂载会向所有会话注入 TCM 提示/约束/5 工具并把全量工具数推高、挤爆紧预算用例；同时发现并修复 A-2 浏览器兼容的一处真实缺口：`viewmodel.js` re-export `../agent-policy.js` 后浏览器请求 `/agent-policy.js` 曾 401 → 整个前端不初始化（由视觉门禁「点击 #cfgBtn 设置面板未打开」暴露；已加入同源伺服白名单 + `test/layering-guard.js` 守卫）。

---

## 5. 发布方式说明：跳过 RC soak（RELEASE-POLICY §2 偏离，按 §7 记录）

- **政策原文**（`docs/RELEASE-POLICY.md` §2）：minor **必须先出** `vX.Y.Z-rc.N` + RC soak ≥24h 才可转正式版。
- **本次实际**：v0.16.0（minor）**未走 `v0.16.0-rc.N` + ≥24h soak**，直接发布正式版（同 v0.14.0、v0.15.0 先例）。
- **原因**：① 本仓 RC 工具链仍不存在（`install.sh` 版本正则只认 `X.Y.Z`、`desktop.yml` publish 对 `v*` 建普通 Release 不标 prerelease、`verify-release`/feed/官网/镜像/公告均按正式版设计）——审计 S-5 已列为待办，但本轮范围优先审计止血 + Pack 第一刀 + 用户点名两项，RC 工具链仍未落地；② 门禁充分：本机 133 套 + 视觉 108/108 + 变异 1857/136 批（4/4 片）+ 真机 live 图片链路 + CI 六腿（含 macOS、Playwright 真浏览器）；③ 本轮含行为变更（见 §2），均已有回归/变异守卫与发布说明。
- **纠正措施**：RC 工具链（install.sh/README 版本断言支持预发布、Desktop prerelease 标记、feed/官网/镜像/公告 RC 分支、release-state RC 闸门）继续列 v0.17.0 前置项（审计 S-5 未关闭）。
- **影响评估**：若真机暴露问题，按既有流程发 patch（v0.16.x）纠正。

## 状态记录
- 2026-12-31T12:53:47.476Z | 状态：已发布 | commit：3b86c8d6da9d7a3dce1147122381cdedb7d8332d | runner：local/darwin/node24 | by：agent-60 | note：v0.16.0 版本 bump 提交；tag v0.16.0 随此树打
- 2026-12-31T13:56:30.320Z | 状态：已验证 | commit：c4b708f57bea7058165a7b669605f0632f64d028 | runner：local/darwin/node24 | by：verify-release | note：verify-release：四平台/feed/npm 一致性校验通过
