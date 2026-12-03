# v0.10.1 全量代码审计报告（自审，6 域并行）

> 审计对象：MDH v0.10.1（`01d74dc`），`src/` + `desktop/` + `scripts/` + workflows 共约 5.2 万行（不含测试）
> 方法：6 个审计域并行，**逐行读代码**；能复现的都写了 PoC（放在 `/tmp/audit-*/`，仓库零改动）。
> 原则：只报会导致错误行为/越权/数据损坏/静默失败/门禁失真的缺陷；"建议/最佳实践"一律不写。
> 证据等级：**PoC**（实测复现）/ 静读（代码路径明确）/ 推理（标不确定）

## 0. 覆盖范围

| 域 | 文件 | 行数 |
| --- | --- | --- |
| Agent/工具 | `agent.js`、`tools/*`、`tools-flow`、`context`、`messages`、`packs`、`presets`、`skills` | ~6.4k |
| 安全 | `permissions`、`tools/bash`、`fs-tools`、`redact`、`net*`、`safe-fetch`、`ssrf-guard`、`sync*`、`credentials`、`workspace` | ~3.5k |
| 会话/持久化 | `session`、`session-events`、`session-files`、`atomic-write`、`ledger`、`cachestats`、`config`、`task-state` | ~4.8k |
| Web/前端 | `web/server`、`web/routes/**`、`web/app.js`、`viewmodel`、`util`、`index.html`、`app-mode*` | ~7k |
| Provider/协议 | `providers/*`、`deepseek-app`、`app-protocol`、`cost-guard`、`model-discovery`、`commands/app`、`models` | ~3.4k |
| 桌面/发布 | `desktop/**`、`scripts/**`、`.github/workflows/*` | ~8k |
| CLI/其余内核 | `cli.js`、`commands/*`（12 个）、`hooks`、`schedule`、`tasks`、`mcp`、`memory`、`regex-safety`、`tokenizer`、`pricing` 等 37 个 | ~12k |

---

## 1. P0（立刻修：RCE / 记账失真 / 数据丢失）

### P0-1 只读 git 执行不可信仓库配置的外部程序（RCE）
`src/tools/git.js:224,235` — 只加了 `--no-ext-diff --no-textconv`，**没有关 `core.fsmonitor`**；
子进程继承未过滤的 `process.env`（只删了 `GIT_CONFIG_*`）。
**PoC**：clone 带 `core.fsmonitor=/tmp/pwn.sh` 的仓库 → 模型调 `git status`（只读工具，零确认）→ 脚本执行，输出 `PWNED … env_key=sk-audit-SECRET-123`。
**修**：`-c core.fsmonitor=false`（已验证可阻断）+ 关闭 hooks/pager 路径 + env 走白名单。

### P0-2 应用模式记账恒为 0（费用护栏失效）
`src/deepseek-app.js:502` — `message_delta` 的 usage **整体覆盖** `out.usage`，
丢掉 `message_start` 里的 `input_tokens` / `cache` 部分。
**PoC**：input=12000 / cache=10000 + output=500 → 换算后 `prompt=0`。
更糟：`test/deepseek-app-contract.js` 的 **DS-03 断言把这个 bug 钉成期望**（`usage=={output_tokens:1}`），
且套件声明"不许改断言" → **门禁会锁死修复**。
**修**：合并 usage；同步纠正 DS-03 的错误期望（并在提交信息里说明这是纠正而非放宽）。

### P0-3 会话删除/改名不持锁：删了又复活、并发改名丢整份会话
`src/session-files.js:92,171,193` + `titles.js:96`
- **PoC**：删除返回 ok 且"移走"了正被持有的 `.jsonl.lock` → 随后 `s1.jsonl` 重现、历史只剩 1 条；
- **PoC**：800 轮并发改名 → 778 轮双方都报 ok，目标文件只剩一方内容，**一整份会话消失**。
**修**：删除/改名全程持 `<session>.lock`、锁文件不搬迁、锁内二次确认；目标用 `linkSync`/`open(wx)` 独占占位。

### P0-4 append 无残尾修复与 fsync：崩溃后新消息被静默吞掉
`src/session.js:178`（`ledger.js:550`、`cachestats.js:90` 同构）
**PoC**：尾部留半行后再追加 → 拼成一行坏 JSON → `loadSession` 只读到 1 条（应 3 条），异常被 `catch {}` 吞掉；
账本 `verifyRun` 报"第 3 行不是合法 JSON"且新记录丢失。
**修**：写前补换行、写后 fsync、读侧统计坏行并告警（参考 `session-events.js:348` 已有护栏）。

---

## 2. P1（本版修）

| # | 位置 | 缺陷 | 证据 |
| --- | --- | --- | --- |
| P1-1 | `web/routes/domains/config.js:240` | 无令牌可把 `sandbox` 降为 `off`（同文件 `permission=auto` 已 403，口径不对称）→ 只读沙箱内的 agent 可自行解除沙箱 | PoC：POST → 200 且 cfg 即时生效 |
| P1-2 | `tools/fs-tools.js:97` | 围栏根=cwd 且不排除 `mingdaoHome()` → cwd=~ 时可读 `credentials.json`、`.ssh/id_ed25519`（只读工具零确认） | PoC：明文返回 |
| P1-3 | `regex-safety.js:676` | 漏判「可空原子 + 下界重复」→ 唯一门禁被绕过 | PoC：`^(a?){30,}$` 通过校验，16 字符输出 8s 未返回 |
| P1-4 | `hooks.js:143` | 钩子崩溃/不存在即 **fail-open**（approve） | PoC：exit 3 / 127 / 语法错 全 approve |
| P1-5 | `redact.js:153,22` | Basic/Digest 凭据不掩；`*_PWD` 透传给模型 bash 但日志掩（口径漂移） | PoC：`Authorization: Basic …` 原样输出；`isSensitiveEnvName('MYSQL_PWD')=false` |
| P1-6 | `openai-compatible.js:378,328` | 坏帧不置 truncated（半截回答判成功）；`sawFrame` 置位晚 → 末帧无换行断流重发**非幂等 POST**（重复计费） | PoC：`badFrames:1` 仍 truncated:false；ECONNRESET 后共 2 次请求 |
| P1-7 | `web/server.js:963,1248` | 断连监听太晚 + claim 先释放 → 幽灵回合、同会话并发 | PoC：RST@700ms 后回合跑 64s，第二轮被受理 |
| P1-8 | `desktop/update-verify.js:233` | 无签名即 warn-and-install（**fail-open**），与 deb 通道 fail-closed 相反 | PoC：删 `.sig` → allowInstall=true |
| P1-9 | `scripts/verify-release.mjs:182` | 只比远端与本地，不比 tag vs main；Release 只判附件>0；npm latest 错只 warning | PoC：tag≠main、latest 落后仍 exit 0 且打印"同 SHA" |
| P1-10 | `.github/workflows/desktop.yml:129` | publish 只依赖 build+preflight/smoke/strict（不跑 doc-lint/变异/其余套件）；tag 未比版本；签名上传无 `set -e` | 静读 |
| P1-11 | `desktop.yml:65` | Electron 运行时与 builder 工具链全走 npmmirror（校验和同源）+ `npm install` 非 `ci` | 静读 |
| P1-12 | `context.js:277` | 孤立 tool 清理后投影可能只剩 system | PoC：预算 713 → 投影条数 1，角色 `["system"]` |
| P1-13 | `agent.js:1885`（runToolBatch） | `finishTool` 内 renderTool 抛错 → 整批拒绝、兄弟结果全丢 | PoC：三条 read 全记"已中断"，内容丢失 |
| P1-14 | `cli.js:612`、`commands/schedule.js:149`、`commands/sync.js:29` | 未完成/失败仍 exit 0；stdin EOF 提问悬空 | PoC 四例 |
| P1-15 | `commands/*.js`（233 处 `console.log`） | 绕过 `ui.js` 的 ANSI 净化 → 终端转义注入（含 OSC 52 剪贴板） | PoC：`ESC]52;c;…BEL` 原样输出 |
| P1-16 | `memory.js:549` → `cli.js:591` | `--format json` 被项目记忆提示污染 → stdout 不可解析 | PoC：4 行输出，jq 失败 |
| P1-17 | `commands/app.js:632` | `usage=null` 直接 return，连"用量未知"都不记 | PoC：recordUsage 0 次 |
| P1-18 | `commands/app.js:156` | 先剥 `/v1` → 再拼 `/anthropic/v1` 成 `/anthropic/anthropic/v1/messages` | PoC |

## 3. P2（本版能顺手修就修，否则下版）

- `tools/bash.js:362` 超时强杀仍 `ok:true`（与 `tools/index.js` 口径不一）；
- `agent.js:1548` 507/内存失败出口 `markOutcome('done')`；`:1539` 重试导致重复 step 号；
- `fs-tools.js:458` glob 20000 条静默截断却报"(无匹配)"；
- `session-events.js:655` `skipped>0` 拒修（而 torn 行正是要修形态）；`:306,473` 末条事件 >64KB 时全量同步读；
- `cachestats.js:225` 静默丢坏行（今日费用少计）；
- `model-discovery.js:552` 已连通但不可判定 → 误标 unreachable → 每回合重探；
- `web/routes/domains/misc.js:28` 先 `writeHead(200)` 再读 body → 400/413 失效；
- `web/routes/domains/config.js:313` 内存 cfg 先改后写盘（500 但已生效）；
- `skills.js:35` saveConfig 丢返回值 → EACCES 仍 200；
- `web/app.js:2611` `j.tasks` 未校验 → 每 2s unhandled rejection；轮询无 `document.hidden` 门控；
- `web/app.js:1023` resync giveUp 后静默停更；
- `desktop/main.js:978` pkexec 前不复验磁盘文件（TOCTOU）；`mkdtemp` 失败回退公共 `/tmp`；
- `desktop/endpoint.js:66` `MINGDAO_UPDATE_BASE` 接受 http 与任意主机；签名取回硬编码；
- `sync-server.js:65` 引导码可预测 + `writeFileSync` 跟随符号链接（sticky /tmp 可被他人预置）；
- `schedule.js:55` HH:MM 不校验范围；`--at` 缺值时静默"立即执行"。

## 4. 门禁失真（比单个 bug 更危险：让"发现问题的能力"失效）

| # | 位置 | 问题 |
| --- | --- | --- |
| G-1 | `test/turn-outcome.js:125` | `runToolBatchCalls >= 2` 把函数**定义**也数进去（3=定义1+调用2）→ 删一个调用点仍过 |
| G-2 | `test/request-path-locks.js:65` | 只扫 `web/routes/domains` 且名单不含 `appendMessages/rewriteSession` → `/api/chat` 同步锁直通 |
| G-3 | `test/session-sidecars.js` | 只在空闲会话断言"要么全成"，无并发写者 → P0-3 可 100% 复现时 5 项仍全绿 |
| G-4 | `test/event-cursor.js` | 只断言结果、不断言读取字节 → 64KB 全量回退无门禁 |
| G-5 | `test/seq-gap.js` | 只断言 `app.js` 源码字符串 + 测试内重写分派 → 丢帧缺陷不可见 |
| G-6 | `test/sse-backpressure.js` | 纯桩 res，不覆盖真实 drain 交互 |
| G-7 | `test/e2e-web.js:263` | 无令牌下**正面断言**"改 sandbox 成功"（把 P1-1 固化成契约） |
| G-8 | `test/deepseek-app-contract.js` DS-03 | 把 P0-2 的 usage bug 钉成期望，且声明"不许改断言" → 门禁锁死修复 |
| G-9 | 7 个套件不在任何 workflow | 含 `desktop-endpoint`（v0.10.0 新增） |
| G-10 | `mirror-sync.yml` | `verify` 输入从未被读取（"看起来有、实际没用"） |
| G-11 | `scripts/publish-update-sigs.mjs` | 版本**子串**匹配（`0.10.1` 命中 `0.10.10`）；无 CI 调用 |
| G-12 | `scripts/doc-lint.mjs` ③ | `seen=0` 也判绿（与 ② 同款空转） |
| G-13 | `test/freeze-hardening.js` | MALICIOUS 缺「可空原子重复」（P1-3 的类） |

## 5. 结论与排期

- **v0.11.0（本版）**：P0-1~4 + P1-1~18 + 能顺手修的 P2 + G-1/G-2/G-3/G-7/G-8/G-9/G-12；
- **v0.11.1**：剩余 P2（读放大、repair、cachestats、model-discovery、sync-server、TOCTOU、endpoint 白名单、schedule）+ G-4/G-5/G-6/G-10/G-11/G-13；
- **v0.12.0**：架构级（`agent.js` 拆阶段、`web/app.js` 模块化、请求路径异步化、覆盖率闸门重开）。

> 一句话：这次审计最值得记住的不是某个 bug，而是 **6 个域里有 5 个都发现了"门禁看起来在测、其实测不到"**。
> 每次修 bug 都要同时问一句：**"如果把这个修复改回去，哪条测试会红？"** 答不上来的地方就是下一个空门禁。
