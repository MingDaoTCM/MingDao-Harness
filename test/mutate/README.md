# 变异验证（mutate）

「把修复逐个改回缺陷，回归断言必须当场失败」——本目录把这件**手工过程**变成可复跑的工具
（第三方报告一 §S-3② 指出：项目在发布说明里写「变异验证 7/7」，但全仓没有脚本，
**谁也复现不了**；这与项目自己「守卫必须可回归」的要求不一致）。

```bash
node test/mutate/run.mjs            # 跑全部批次
node test/mutate/run.mjs batch12    # 只跑某一批
```

- `lib.mjs`：脚手架（`makeMutator()` → `mutate({file, from, to, expect, run})`；
  `section('126')` 会把 `test/smoke.js` 的某一节**抽成独立脚本**后单独跑，便于快速迭代）。
- `batchNN-*.mjs`：每批一个文件，条目写清「改坏什么 → 期望哪条断言抓到（关键词）」。
- `.generated/`：抽出来的节脚本（可随时重建，不入库）。

**判据（v0.12.6 / 审计 M-11 起，实现见 `lib.mjs` 的 `judgeMutation`）**：每次变异**先跑一次未变异基线**
（本次 run 实际用到的 suite/section，批内缓存），再按下面分档：

- **基线不绿 → `baseline-red`**：该条结果无效（不算抓到、不算跳过；计入逃逸清单、`report()` 不会因此变绿）——
  先修基线；
- **变异后 exit ≠ 0 且基线绿 → 抓到**：命中 `expect` 关键词（`via=keyword`）算抓到；同一套件先撞到
  **其它断言**或崩溃（`via=assertion` / `nonzero`）同样算抓到——基线绿证明是变异引入的失败；
- **平台跳过 → `skipped`**：批次显式 `skipWhen`（本平台无可观测面，如符号链接能力 / POSIX 权限位 /
  Windows 盘根跨盘），或变异后输出新增平台跳过标记（`via=skip-output`）；**单列，绝不计入抓到**；
- **其余 → 逃逸**：exit=0 且未新增跳过标记（`via=exit0`）。

报告**按平台**如实分列：`变异验证：抓到 X/Y（跳过 S，逃逸 E）`，并逐条列出跳过/逃逸；`report()` 只在
**无逃逸**时返回 true（跳过不判失败，也不算抓到）。`expect` 里写的仍是断言原文关键词——现在它是**归因**
（`via=keyword`），不再是唯一判据。极少数拿不到基线的 run 退回旧的关键词判据（`baselineOk=null`）。

## 变异总数

变异总数：1857（由 `scripts/doc-lint.mjs` 守卫：文档里的数字必须等于各 `batch*.mjs` 里真实的 `name:` 条数，漂移即 CI 红；136 批）。

> **v0.16.0（minor：审计止血 + Pack 受约束起步 + 缓存分口径/子代理共享前缀 + 图片/文档）**：
> 新增 7 批 **187 条**（1670 → 1857；129 → 136 批）——
> `batch142-audit-core`（26 条：O-0 worker 结局/依赖判定、O-4 锁内重读、SE-1 子进程 env、X-3 hooks fail-closed）、
> `batch143-abort-layering`（28 条：T-0 工具实时 signal、bash/MCP/fetch/fs/git 中止、S-7 bwrap realpath、A-2 分层守卫）、
> `batch144-stability`（24 条：S-2 进程护栏限频/不退出、S-6 SECURITY/CHANGELOG 文档断言、X-4 技能围栏、X-5 摘要结构化标记）、
> `batch145-cache-attribution`（30 条：子代理共享 system 前缀、子账累计、命中率分口径与夹取、/cost 与 UI 接线）、
> `batch146-app-suite`（30 条：图片 hasFiles→anthropic-beta 头、Web 文档上传/清理、vision 指引、能力矩阵证据）、
> `batch147-pack-runtime`（13 条：Pack 受控能力面 fs/net/env 强制、storage 私有目录、隔离报告）、
> `batch148-team-orchestration`（36 条：team 工具 2–5 角色校验、并行 fan-out、部分失败/截断、schema/dispatch 接线）。
> 全量 `mutate:shard` 4/4 片结果见 `RELEASE-NOTES-0.16.0.md` §门禁。

> v2 M2（UI v2 主界面重排：工具行 / 消息节奏 / 流式增量 / 内联确认卡）：在既有
> `batch45-visual` 上追加 §165 的 9 条——⑩ 工具行成功默认展开（折叠策略失效）/
> ⑪ 超时态并进 fail（橙色消失）/ ⑫ 工具输出展开不再限高 480px（长输出淹没消息列表）/
> ⑬ 用户气泡不再限宽 80%（层级塌掉）/ ⑭ 思考过程流式强制展开（默认折叠失效）/
> ⑮ 流式恢复整段 innerHTML 重建（审计 M-1 的 O(n²) 回归）/ ⑯ 确认卡改回全屏遮罩
> （遮住输入区与停止键）/ ⑰ 确认卡命令块丢类（看不清要执行什么）/ ⑱ A 键失效
> （「始终允许本会话」只能靠鼠标）。另同步 batch36/43/44/45/49/54/56 的锚点到 M2 后的
> 顶栏/运行条/标签结构（缺陷语义未放宽）。batches 962 → 971。

> v0.11.2（UI v2 §13.3 交付物预览端点 + §13.1/§13.2 的纯计算层）：新增
> `batch103-uiv2-interactions`（16 条）——preview.js（10 条）：① `.svg` 从文本表移除 /
> ② 图片判定失效 / ③ `escHtml` 不转义 `<`（Markdown XSS）/ ④ 代码块内容不经转义直插 /
> ⑤ CSV 不识别双引号 / ⑥ CSV 预览不截 200 行 / ⑦ 其它文本预览不截 200 行 /
> ⑧ `truncateKeepFor` 把每条消息都当用户消息（keep 算错 → 截断点偏移）/
> ⑨ `.svg` MIME 变成 image/svg+xml（当图片渲染 = 在本源执行交付物脚本）/
> ⑩ 相对交付物路径不补工作空间根；workspace.js 的 `GET /api/artifact`（6 条）：
> ⑪ realpath 围栏整段删除 / ⑫ 错误文案回显请求路径 / ⑬ 8MB 上限删除 /
> ⑭ 512KB 文本截断失效 / ⑮ `.svg` 的 raw 响应改回 image/svg+xml /
> ⑯ `kind:'other'` 也返回正文。
> 对应行为测试：`test/preview.js`（17 项：类型判定/MIME/CSV/转义 XSS/Markdown 表格/
> 200 行截断/keep 计算/路径归一化）与 `test/artifact-api.js`（11 项：真实 HTTP 服务 +
> 临时工作目录，越界/目录/大文件/图片 raw/`.svg`/中文文件名/meta/raw 文本）。
> batches 971 → 987。

> v0.11.2（UI v2 §4.8 / §4.7，M3：设置「能力与平台」矩阵 + 空态轻量化）：新增
> `batch104-uiv2-capability`（21 条）——矩阵数据/诚实性（7 条）：① 删掉「语音合成 TTS」行
> （承诺少一项）/ ② 联网搜索的 CLI 列改成 —（实际有 `--search`）/ ③ 证据参数改成不存在的
> `--searchx`（矩阵变宣传）/ ④ 证据 label 不写文件路径（无法定位）/ ⑤ ASR 的 `webuiGap` 删除
> （WebUI「未接」失去可回归锚点）/ ⑥ 平台限制写死 linux / ⑦ `currentPlatform` 忽略
> `process.platform`；设置页接线（4 条）：⑧ 删导航按钮 / ⑨ `#capBody` 挂载点丢失 /
> ⑩ 行不加 `.cfg-searchable`（搜索过滤不到）/ ⑪ 平台限制写死 darwin 进 HTML；
> 空态轻量化（10 条）：⑫ 恢复编号步骤 / ⑬ 只剩两张示例卡 / ⑭ 小字截断 / ⑮ 删模型 chip /
> ⑯ `fillExampleTask` 调用 `send()`（示例变付费发送）/ ⑰ 离开空态不重置随机池标记（示例抖动）/
> ⑱ 缺 Key 文案退化 / ⑲ 删红色警示样式 / ⑳ 缺 Key 点击不打开设置 / ㉑ 示例不再走
> `pickExamples` 随机池。
> 对应行为测试：`test/capability-matrix.js`（10 组断言：9 行矩阵完整性 / 8 条 CLI `readFileSync`
> 证据 / 3 条 WebUI 缺口弱断言 / 平台限制随 `process.platform` 变化 / 单一真源接线 /
> 空态 DOM 与示例只填不发送）。batches 987 → 1008。
> `batch105-reminder-deliver`（8 条）——真机事故回归网（v0.12.1）：latest_reminder 星期必须随语言（真机 400 的原始形态）、
非法文本 fail-closed 不注入、未知语言回落 English、日期真实性校验、platform 白名单；聊天交付物卡必须挂 renderDeliverCard + openDeliverMenu；服务端必须校验 body.platform。
> `batch106-linux-install`（8 条）——Linux deb 更新真机事故（pkexec 退出码 127 = 找不到 dpkg）：绝对路径优先、
no-dpkg 直接 manual 且原因可区分、126 与 127 分开解释、os-release 去引号、发行版判定、main.js 双探测接线。
> `batch107-uos-install`（9 条）——UOS 不可变系统真机（`/usr/bin/dpkg` 是 immutable-adapter 软链、无 root → 127）+ v0.13.1 安装器 as user（不套 pkexec）：
adapter 识别、系统安装器优先、manual(immutable)、kind 标记、安装器退出 0 只算 handedOff、开发者模式文案、双探测接线。
> `batch108-oss-canonical`（4 条）——OSS 签名串必须用原始 key（真机：含空格产物名被编码成 `%20` → 403，v0.12.4 publish 8/12 失败）；
外加 publish 上传前必须 mv 空格→点号、必须直传 OSS。
> `batch109-persistence-fence`（10 条）——S-01 会话删除/改名路径围栏、M-02 分享写锁、M-06 锁 ENOENT 重试、MDH-M-008 非回环明文拒启。
> `batch110-desktop-origin-smoke`（19 条）——H-01/M-04 精确 origin、IPC 发送方、可信 root、smoke hook 引号。
> `batch111-app-security-protocol`（27 条）——H-03 端点绑定、H-02 envKey 与 custom 回退、H-05 文件过期与清理、M-01 配置回滚、M-03 TTS 计费字符/ASR 采样率、预算。
> `batch112-webapp-consistency`（24 条）——MDH-M-001 闸门、MDH-M-002 历史投影、MDH-M-003 usageUnknown、MDH-L-006 tint-brand。
> `batch113-release-deps-mutation`（13 条）——H-06 postversion、H-01 依赖审计门禁、M-11 变异判定、MDH-L-004 发布状态。
> `batch114-ui-a11y`（21 条）——U1 可访问性：overlay/focus 管理器、label、运行条 live 拆分、空态 banner 位置、cb-copy 真 button。
> `batch115-cost-cli`（28 条）——H-03 成本 Breakdown、MDH-M-004 CLI 阶段/有界缓冲/取消。
> `batch116-subagent-events`（15 条）——H-06 子代理事件作用域（scope/agentId，重放只认 main）。
> `batch118-schedule-perm`（14 条）——report1 M-02 调度权限闸门（无令牌+基线非 auto 拒绝 auto）。
> `batch119-ui-narrow-appmode`（29 条）——U2 窄屏/移动端（390 composer/发送键/⋯ 菜单/运行入口/左栏）+ U3 应用模式历史卡/数据去向/费用明细。
> `batch120-readonly-fetch`（12 条）——H-08 只读子代理 allowed 集从 READONLY_TOOLS 派生（不含 fetch/NET_TOOLS）。
> `batch121-security-medium`（20 条）——M-03 权限匹配器 / M-04 运行时 SSRF 钉扎 / M-06 Pack 符号链接指纹 / M-07 旧 sha256 口令升级。
> `batch122-desktop-hotfix`（19 条）——v0.13.1：A 6 条（系统安装器以用户身份运行、不套 pkexec；回退 pkexec dpkg）+ B 13 条（缺 app-update.yml 时跳过自动更新 / 提示开发构建）。
> `batch123-ui-u4`（19 条）——U4 虚拟化 / SSE 断流补偿 / 80ms 节流 / 回底胶囊 / 设置保存契约。
> `batch124-core-m11-13`（20 条）——M-11 tools 预算 / M-12 长回合增量落盘 / M-13 结局单源。
> `batch125-desktop-toctou-gate`（28 条）——M-05 更新 TOCTOU（autoInstallOnAppQuit 状态机 + pkexec root 侧 sha512 复验）/ M-15 tag 树=main / tarball 全文件。
> `batch126-live-contract`（14 条）——MDH-M-007 live 契约编排逻辑。
> `batch127-mutation-gaps`（16 条）——0 变异模块补位（tokenizer / compact / ui）+ L-01。
> `batch128-h07-m08-u6`（32 条）——H-07 生成中切会话 / M-08 应用模式附件 / U6 设置分组·Markdown 合并·四态矩阵 / appApi 设置面板开关 / markdown-core 白名单。
> `batch129-web-async-io`（14 条）——M-14 事件批写 / 异步读 / 分页。
> `batch130-residual-low`（21 条）——L-03 TTFT / MDH-L-007 LRU / MDH-L-005 计时 / M-07 同步事务回滚。
> `batch131-appmode-lifecycle`（26 条）——H-01 停止 / M-01 截断 / M-02 重试空闲超时 / M-03 usage 合并 / M-04 用户消息落盘 / M-06 聚合上限 / L-02 L-03。
> `batch132-security-core`（18 条）——H-02 跨模式投影 / H-03 沙箱凭证屏蔽 / M-10 CSP。
> `batch133-desktop-menu`（27 条）——§6.1 帮助菜单 + 快捷键兜底 + M-09 托盘降级。
> `batch134-enhance-ui`（26 条）——§6.2 增强提示词 + §6.3 Web 帮助入口/应用模式 chip。
> `batch135-release-governance`（27 条）——论坛公告自动化 / RELEASE-POLICY / SHA256SUMS / 覆盖率元数据。
> `batch136-perf-markdown`（18 条）——M-07 行内 code span / M-05 会话/事件读取尾读。
> `batch137-web-files-settings`（28 条）——Web 应用模式图片 Files 上传/引用/清理 + 设置面板 appApi 子字段（M-11）。
> `batch138-mac-restart`（13 条）——v0.14.1 macOS「立即重启安装」修复：`autoInstallOnAppQuitForConfirm` 平台矩阵（darwin 恒 false / win·linux 状态机）+ main.js 确认分支 + 导入/参数绊线。
> `batch139-help-menu`（17 条）——v0.14.1 帮助入口桌面可见（不再隐藏 `#helpBtn`）+ 桌面壳检查更新 IPC（`mdh:check-updates` 受信校验/触发/preload 通道）+ `autoHideMenuBar`/`setMenuBarVisibility` 平台条件 + 帮助 5 项一致性。> `batch139-help-menu`（17 条）
> `batch140-agent-split`（12 条）——v0.15.0 M-08 拆分 createAgent/runTurnInner 到 agent-tasks/agent-loop 子模块（预算推导/看门狗/工具管线/事件双写/工具可见性/spawnTask/packLlm）的不变量。> `batch140-agent-split`（12 条）
> `batch141-v0150-ui-version`（6 条）——v0.15.0 输入框去重（#enhanceMeta/停止符号/appModePop role）与「关于」版本 MINGDAO_VERSION 回退 + RR-2 cwd∈mdh 整目录 tmpfs 回归。

> v0.11.2（UI v2 §13.1，编辑用户消息后重发 —— 服务端原子截断 + 可撤销恢复）：新增
> `batch102-session-edit`（9 条）——① `file` 不校验路径字符（`../x.jsonl` 被 `path.basename`
> 静默降级成「会话不存在 404」，目录穿越从明确 400 退化）/ ② `file` 安全解析层整体失效
> （realpath 越界 + 普通文件校验一起删 → 符号链接可把读写引到会话目录外）/ ③ `keep` 不校验范围
> （负数按 `slice(0,-1)` 切片、超上界按全量重写，越界请求静默成功）/ ④ `keep` 不校验整数性
> （`1.5` 被 JS `slice` 截断成 1）/ ⑤ `keep === length` 不再视为无操作（无谓备份 + 重写，
> `changed:false` 语义失效）/ ⑥ 截断不落任何备份（`backupId` 有值但磁盘上没有可恢复字节）/
> ⑦ 备份不复制事件侧车（恢复后事件日志与消息文件分叉，event-parity 红）/ ⑧ 恢复成功后不删除备份
> （一次性撤销语义失效）/ ⑨ 空/损坏备份被放行（用空数组覆盖会话 = 清空用户历史）。
> 对应行为测试：`test/session-truncate.js`（17 项：真实 HTTP 服务 + 真实临时 home，含符号链接逃逸、
> 跨 basename、并发串行化与 `event-parity` 级对拍）。batches 953 → 962。

> v0.11.1（上版遗留 P2 + 结构基线，会话读放大 / repair 边界 / 引导码 / schedule 越界）：新增
> `batch101-p2-v0111`（9 条）——① 末条事件 >64KB 退回整份 `readFileSync`（事件读放大旧形态）/
> ② 追平轮询不再命中尾窗缓存（每次都重读尾窗）/ ③ `appendEvent` 写后校验整份重读日志（第二条
> 放大路径）/ ④ `repair` 对中段坏行退化成「从第一行坏行裁到尾」（连带删掉后面的合法事件）/
> ⑤ 引导码写盘退回 `writeFileSync`（跟随预置符号链接；`unlink` EPERM 后继续写穿）/ ⑥ 引导码目录
> 权限过宽时不收权（码可被同机他人读到）/ ⑦ 读取侧不 `O_NOFOLLOW`（跟随符号链接读到假码）/
> ⑧ 读取侧不校验权限位（0644 也读）/ ⑨ schedule 命令层不拒绝越界 `--at`（`nextRunAt=null` 落盘）。
> 对应行为测试：`test/session-read-path.js`（⑯ / ⑯b / ⑯c 读取字节上界）、`test/session-repair.js`
> （⑪ / ⑪b~⑪e `{ok,skipped,repaired,trimmed}` 边界）、`test/sync-registration-hardening.js`（F1-13）、
> `test/provider-cli-hardening.js`（⑪）。`structure-limits` 的结构基线属「只许降不许升」棘轮，
> 把基线改回旧值只会放松守卫（无法被行为测试捕获），故不设变异条目。
> batches 944 → 953（本道 9 条）。

> v0.11.1（审计 C-1 / H-4 / M-9，应用模式往返 + latest_reminder + 模型回落可见）：新增
> `batch99-appmode-roundtrip`（10 条）——① rawBlocks 被改写成 UI 块名（协议要求 `server_tool_use` /
> `web_fetch_tool_result`，`tool_use`/`fetch_result` 回传会 400 或静默丢上下文） / ② `text_delta` 不回填
> 对应原始块（落盘正文为空） / ③ 成功回合只落纯文本（C-1 原缺陷：协议块与 signature 全丢） /
> ④ Web 不注入 `latest_reminder` / ⑤ reminder 幂等失效（重复叠加） / ⑥ CLI 不注入 reminder /
> ⑦ Web 模型回落不提示（M-9 原缺陷） / ⑧ `done` 帧丢 model / ⑨ CLI 回落不打印提示 /
> ⑩ `--json` 回落字段缺失。都跑 `test/app-mode-roundtrip.js`（真实 SSE → 落盘 → 回放往返）。
> batches 931 → 953（含并行道 `batch100` 的 3 条、`batch101` 的 9 条；本道新增 10 条）。

> v0.11.1（审计 C-2 / H-7，bash 结局语义 + Windows 引号）：新增 `batch100-bash-v0111`（3 条）——
> ① forceTimer 兜底出口退回 `ok: true`（管道被孙进程持有、进程组被强杀，退出码不可知仍报成功）；
> ② close 出口退回 `ok: !timedOut`（非零退出码 / `code === null` 仍报成功，H-7 原缺陷）；
> ③ Windows 分支退回「参数数组 + cmd.exe」（C-2：`"` 被 Node 转义成 `\"`，cmd.exe 不认）。
> ③ 在 macOS/Linux 上靠 `test/tools-hardening.js` 的**结构断言**抓（win32 分支不执行），
> 行为断言留给 Windows 腿。另：`batch94` ⑨ 的 `from` 锚点随 close 出口新判据同步更新。
> batches 931 → 934。

> v0.11.0（patch，CI 实跑修正 3 条）：新增 `batch98-fs-home-fence`（3 条）——v0.11.0 的 P1 围栏修复
> 在 CI 四条腿上红：把**整个 MINGDAO_HOME** 当敏感目录 deny（家目录当工作区时普通文件写不了），
> 且 deny 侧未 realpath（macOS `/var → /private/var` 让这条安全修复整条失效，本地门禁全绿掩盖了它）。
> 本批 3 条分别改回：deny 侧不做 realpath / 整个 MINGDAO_HOME 当敏感目录 / 敏感清单漏掉
> `credentials.json`。`test/workspace-fence.js` 补 W17（cwd==MINGDAO_HOME 普通文件可写、凭证仍拒）
> 与 W18（符号链接路径下 realpath 同口径拒绝）。batches 928 → 931。

> v0.11.0（patch，会话与持久化域 11 条）：新增 `batch96-session-persist-v0110`（11 条）——删除不持会话主文件锁
> （并发写者把主文件重建出来）/ 删除把锁文件一起搬走（正被持有的锁被搬离，互斥当场失效）/ 改名退回「先查后 rename」
> （rename 覆盖语义让并发改名静默吃掉一整份会话）/ 改名冲突不换随机后缀重试 / 追加写不补残尾换行（新消息被拼进
> 半截行）/ 追加写后不 fsync / `loadSession` 坏行静默丢弃 / 修补器对尾部残行仍一律拒绝（崩溃后悬空 tool/turn 永不
> 合闭）/ 裁剪按字符数截断（中文行被切坏）/ cachestats 坏行不计数 / 费用护栏不告警坏行（少计不可见）。
> 本批新增 11 条（全仓总数含并行道批次；`883 → 892 → 901 → 915 → 926` 为各道增量累加）。

> v0.11.0（patch，Provider / 应用协议 / CLI 15 条）：新增 `batch95-provider-cli-v0110`（15 条）——
> `message_delta` 的 usage 整体覆盖 `message_start`（input/cache 丢失 → 应用模式账本 prompt=0、
> 日费用护栏恒放行） / 应用模式 `usage=null` 直接不记账（连「用量未知」都没有） / SSE 坏帧只
> warn+计数（半截回答判成功） / `sawFrame` 只在完整行置位（末帧无换行断流 → 重发非幂等 POST） /
> 预检「已连通但样本不可判定」被写成 unreachable（60s 失效 → 每回合重探） / CLI 自己再剥一次
> `/v1`（`.../anthropic/v1` → `/anthropic/anthropic/v1/messages`） / CLI 退出码漏 capHit/aborted /
> `finalizeSession` 无视 jsonMode 污染 `--format json` 的 stdout / 无 io 回退不净化 / sync 隐藏提问
> 在 stdin EOF 不 reject（悬空、exit 0） / `parseAt` 不校验时·分范围（`99:99`/`09:60` 静默归一） /
> `hasAfter` 把空数组当依赖（`--at` 缺值 → 立即执行） / schedule 删·暂停·恢复不存在 id 仍 exit 0 /
> 命令层 `console.log` 绕过净化（OSC 52 写剪贴板原样输出）。
> 本批新增 15 条（`batches 883 → 898` 为本批增量；全仓总数含并行道批次）。

> v0.11.0（patch，安全与 Web 边界 10 条）：新增 `batch97-web-security-v0110`（10 条）——无令牌沙箱
> 降级门禁失效（safe→off 放行）/ 写配置先改内存后写盘（500 却已生效）/ Authorization 只掩 Bearer
> （Basic/Digest/Token 明文）/ env 例外排除整个 `pwd` 段（`*_PWD` 透传给模型 bash）/ hook 崩溃
> fail-open（非 0 退出且无输出仍 approve）/ 「可空原子 + 下界重复」漏判（`^(a?){30,}$` 放行）/
> 路径围栏不排除家目录凭证目录（cwd=~ 零确认读 credentials.json）/ `/api/chat` 先开 SSE 200 再读
> body（坏 JSON/超限都回 200 + error 帧）/ 断连监听注册太晚（预检窗口 RST 后幽灵回合）/
> 断连后 await 边界不收手（锁释放后仍请求模型）。
> 本批新增 10 条（`batches 892 → 902` 为本批增量；全仓总数含并行道批次）。

> v0.11.0（patch，审计 Agent/工具域 7 条）：新增 `batch94-agent-tool-v0110`（9 条）——只读 git 工具
> 执行仓库配置的 `core.fsmonitor` 钩子 / 子进程 env 透传 API Key / `GIT_*` 注入缝未清空；
> `trimMessages` 经 `cleanToolPairing` 后只剩 system（末条是 tool 时不再成对兜底）；`io.renderTool`
> 抛错中断收尾（不再单独 try）/ `runToolBatch` 收尾抛错连坐整批（不再逐项 try/catch）；
> 云端 507 出口退回 `markOutcome('done')`；内存降级重试的事件步号重复；bash 超时强杀退回 `ok:true`。
> batches 883 → 892。（`fs-tools.js` 的 glob 扫描截断修复由道3 独占提交，其变异条目不在本批。）

> v0.10.1（patch，v0.8.1 审计遗留安全批）：新增 `batch93-security`（10 条）——提权型包装前缀缺项
> （`su`/`runuser`/`pkexec`/`chroot`/`nsenter`/`unshare`/`capsh`：真命令位置归一、`su -c` 命令串再分词、
> `chroot NEWROOT` 跳过、`pkexec` 无值选项不吞 PROGRAM）、软 deny 大小写不敏感与
> `cmd /c` / `cmd.exe /C` / powershell `-Command` 归一化、bash 沙箱降级"未隔离执行"用户可见披露、
> `/api/chat` 无令牌不得用请求体提权到 auto（batches 873 → 883）。

> v0.10.1（patch，v0.8.1 审计遗留四项）：新增 `batch93-v0101`（10 条）——会话文件族
> 侧车清单漏项 / 删除失败不回滚 / 改名失败不回滚 / 删除路由退回只 `unlink` 主文件；
> 配置保存失败仍回 200（`POST /api/config`）；`highlight()` 普通文本段不转义 / token 不转义（XSS）/
> 字符串高亮分支失效；符号链接能力探测不缓存 / 把 EPERM 当支持。batches 863 → 873。

> v0.9.0：新增 `batch92-deb-update`（8 条）——`desktop/deb-update.js`（deb 安装形态自动更新的
> 纯函数层，v0.9.0 新增）：`isNewer` 比较符反转（旧版被判成新版）、去掉「`-beta` 预发布小于同号正式版」、
> `verifySha512Base64` 校验恒通过（篡改包也放行）、`parseSigFile` 不剥 `ed25519:` 前缀（验签永远失败）、
> `installPlan` 的 `pkexec` 改成 `sh -c`（提权被绕过）、`parseDebFeed` 的 `url` 不拼 `/downloads/`（下载 404）、
> 缺 `sha512` 仍返回对象（无校验值也放行）、`debFeedUrl` 清单文件名拼错（拉不到 feed）。batches 855 → 863。

> v0.8.2：新增 `batch91-app-protocol`（15 条）——`app-protocol.js` 的本地预算器（单文件 100 MiB、
> 请求内合计 32 MiB、文档数量 20 的 `>`/`>=` 差一、ASR 8 MiB / 120 秒、TTS 10000 字符 / 64 KiB 请求体、
> ASR 扩展名白名单放行 `.mp3`）、`commands/app.js` 的图片引用块退回 `image`（v0.8.1 的 400 缺陷）、
> `deepseek-app.js` 的流终态机（缺 `message_stop` 当成功、`event:error` 只按 `payload.type` 识别）、
> 官方配对键（外层 `ev.tool_use_id` / 未知 ID 回落「最后一次 search」）、能力门子串匹配，
> 以及 `web/app-mode-run.js` 的拒答仍落盘（DS-12）。batches 840 → 855。

> v0.8.0：新增 `batch90-app-api`（12 条）——服务端工具丢声明、`safety_check` 恒不下发、`title`
> 恒不下发、`purpose` 排到 `file` 之后、文件请求丢 `anthropic-beta`、TTS 用 `x-api-key` 而非
> `Bearer`、搜索结果不挂回发起它的 search、`read_link` 丢 `signature`、`citations_delta` 不累积、
> 错误体只报 `HTTP <code>`、`latest_reminder` 少一项、流内 `error` 当成功（828 → 840）。

> v0.7.1（性能 H-7 / M-07）：新增 `batch87-read-path`（8 条）——readLastEventSeq 去掉 export、
> 路由 lastEventSeq 回退 readAfter、diffMessages 退回整段 stringify、readAfter 无视 after 仍全量、
> sessionPreview 又全文件读、loadSession 解析多次、计数缓存 key 不含 size、尾窗读成全量（820 → 828）。

> v0.7.1（性能 H-6 / M-6）：新增 `batch89-model-sse`（8 条）——并发退成串行、负缓存 TTL 恒命中、
> 成功不清负缓存、AbortController 死代码复活、res.write 返回值被忽略、drain 未监听、
> 写入异常被吞、背压上限被去掉（804 → 812）。

> v0.7.0 B2-b：新增 `batch86-event-source`（10 条）——对拍失败也采用派生、旧格式也派生、
> cfg 非法时回落 messages、回退时不 warn、warn 不带差异位置、派生结果不深拷贝、默认值回退成
> messages、事件读失败直接抛、无侧车用空数组冒充、环境变量被忽略（794 → 804）。

> v0.7.0（§1.1 B2-a）：新增 `batch85-completeness`（9 条）——rewrite 不写事件、写了但不带
> messages、replay 忽略 messages.replace、事件写失败拖垮 rewrite、eventLog=false 仍写、
> reason 丢失、replace 当作追加、大消息截断、先写事件后写会话（785 → 794）。

> v0.6.41（§1.1 B1 客户端）：新增 `batch84-seq-gap`（8 条）——跳号也 accept、重复帧当新帧、
> null 帧判 resync（旧服务端兼容破坏）、streamSeq 不回填、重取失败静默、首帧非 1 也 accept、
> gap 算差 1、`resyncPlan` 没有会话也选 snapshot（768 → 776）。

> v0.6.41（§1.1 B1 服务端）：新增 `batch83-event-cursor`（9 条）——streamSeq 全局递增（跨 task 共享）、
> streamSeq 从 0 起、跳号不检测、`after` 过滤用 `>=`、目录穿越不拦、旧会话返回 404、`lastEventSeq` 恒 0、
> 心跳帧不带 streamSeq、把工具配对 seq 覆盖成 streamSeq（双游标合流）（776 → 785）。

> v0.6.20（§3.79）：界面重排回滚到 v0.6.18，`batch42-ui-p2`（15 条）与 `batch43-ui-shell`（12 条）
> 断言的 P2/新骨架已不在代码里，随 `test/ui-p2.js` 一并移除（369 → 342）。
>
> v0.6.21（§3.81）：新增 `batch43-header-sheet`（10 条）——顶栏既有入口被删、会话设置里的
> 模型/预设选择器被删、模型 change 解绑、crumb 不刷新、⌘K 模型命令改用 label、`#sessSheet`
> 打不开、`ui-shot --open` 失效、`sheet.png` 不再截（342 → 352）。
>
> v0.6.21（§3.82）：新增 `batch44-run-tabs`（10 条）——标签切不动、默认标签错、任务面板被搬出
> 右栏、`#tpList` id 丢失、顶栏「任务」不切页、右栏不打开、任务标签不刷新 `updateTasksPanel`、
> 仪表盘不接 `renderDashboard`、切标签销毁节点、标签按钮 id 丢失（352 → 362）。
>
> v0.6.21（§3.83）：新增 `batch45-visual`（14 条）——对比度回退/漏点名 rp-foot/改 --dim token、
> 顶栏 `.hdr-right` 不再 overflow-x:auto、min-width:0 回退、`#envBadge` 不让位、历史会话被移出
> 容器、`#crumb` 不限宽、标签少一个 `seg` 类、`.rp-tabs` 分段控件外框回退、选中态回退、弹层 `.ss-body` 间距回退、
> `.ss-effective` 间距回退、弹层宽度回退（362 → 376）。
>
> v0.6.22（§3.84）：新增 `batch46-sessions`（12 条）——今天/昨天边界错、旧会话缺 ts 报错、
> 页面显示 undefined、分组顺序错、打开管理面板重算分组、分组标题文案错、跨天时间丢日期、
> `/api/sessions` 缺 updatedAt、title 未复用、缺失 ts 返回空串、messageCount 口径错、引入 setInterval（376 → 388）。
>
> v0.6.23（§3.86）：新增 `batch47-lock-retry`（9 条）——锁获取把 EACCES 当致命、把 EPERM 当致命、
> 重试耗尽折成「锁超时」、瞬时预算缩到 50ms、rename 不重试、tmp 写入不重试、写失败被静默吞掉、
> 成功返回值少了 `error:null`、锁成功后不释放（388 → 397）。
>
> v0.6.23（§3.87）：新增 `batch48-ts`（10 条）——不补 ts、ts 不是 ISO、已有 ts 被覆盖、补在副本上
> 导致重复写入刷新、压缩重写刷新时间、Web 自建第二份实现、Web 绕过 `appendMessages`、读取路径
> 回填 ts、读取路径改写旧文件、非法 ts 读取崩溃（397 → 407）。
>
> v0.6.26（§3.92）：新增 `batch52-layout-bp`（11 条）——右栏收起点改回 1180、JS `narrowRun` 判据回退、
> <900 正文补偿归零/缩到 30px、窄条恢复占流、1101–1180 右栏被 `display:none`、左/右抽屉丢失、
> 正文补偿加 `min-width` 与 `overflow-x:auto` 造成横向滚动、收起规则去掉 `narrow-run` 收口
> （§3.91 的 `batch52-memory-v2` 11 条先落地；439 + 11 + 11 = 461）。
>
> v0.6.28（§3.96）：新增 `batch56-layout-ttft`（8 条）——恢复 #trajRail 空窄条/`.rail-btn` 样式、
> 删除 header 的 z-index、面板 z-index 反超 header、面板 top 写死 52px、删除 JS 写入 `--hdr-h`、
> TTFT 恢复每轮都打、<900 正文恢复 48px 窄条补偿（484 → 492）。

## 日常 vs 发版：`--changed` 只跑受影响的批次（v0.6.41 起）

全量 **80 批 863 条**要 **20+ 分钟**（用 `npm run mutate:shard` 并行约 **8 分钟**），但绝大多数与本次改动无关。日常提交用：

```bash
node test/mutate/run.mjs --changed HEAD~1        # 只跑"锚点落在改动文件上"的批次
node test/mutate/run.mjs --changed HEAD~1 --select-only   # 只看会跑哪些，不执行
```

实测选择效果（改一个文件时）：

| 改动 | 选中批次 |
| --- | --- |
| `src/web/viewmodel.js` | 6 / 73 |
| `src/agent.js` | 17 / 73 |
| `src/session-events.js` | 5 / 73 |
| 只改 `README.md` | 0 / 73 |

**规则是保守的**：只要改动里出现 `test/**`（断言/expect 可能影响任意批次）→ 自动**退回全量**。
结构预检（批次必须有 `report/exit`）仍然检查**全部**批次，不会因为"这次没选中"漏掉坏批次。

> **发版前必须跑一次全量**（不带 `--changed`）；`--changed` 只服务于迭代。

## 三种跑法（v0.6.41 起）

| 场景 | 命令 | 实测耗时 |
| --- | --- | --- |
| **提交前**（2 秒，只查结构） | `npm run preflight` | **0.03 秒** |
| **日常迭代**（只跑受影响的批次） | `npm run mutate:changed` | 1–6 分钟（6–17/70 批） |
| **发版前**（全量，必须） | `node test/mutate/run.mjs`（136 批 1857 条） | ~25 分钟 |
| **发版前（推荐，并行）** | `npm run mutate:shard`（默认 4 片） | **约 8 分钟**（实测 73 批全中） |

`shard.mjs` 的做法：按批次体积做 LPT 分桶 → 每片一个 **独立 `git worktree`**（HEAD）+ 独立
`MINGDAO_MUTATE_LOCK_DIR` + 独立 `TMPDIR` → 同时跑 → 汇总。
注意它跑的是**已提交**的代码（worktree 检出 HEAD）；要跑未提交改动设 `SHARD_ALLOW_DIRTY=1`（会用 `git diff` 打补丁）。
