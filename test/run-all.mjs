// 测试汇总运行器（质检 Phase 3）：顺序执行全部套件，任何一套失败都继续跑完，
// 最后输出通过/失败汇总表并以非零码退出——替代「失败即中止、拿不到完整坏点清单」。
// 用法：node test/run-all.mjs [--coverage] [--suite name]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SUITES = [
  ['smoke', 'node', ['test/smoke.js']],
  // v0.9.2：DeepSeek 前缀缓存稳定性（system/tools 字节恒定 / 请求投影纯函数 / 压缩不改前缀；零网络）
  ['cache-stability', 'node', ['test/cache-stability.js']],
  ['e2e-local', 'node', ['test/e2e-local.js']],
  ['e2e-web', 'node', ['test/e2e-web.js']],
  ['e2e-schedule', 'node', ['test/e2e-schedule.js']],
  ['api-contracts', 'node', ['test/api-contracts.js']],
  // v0.6.26 §3.95：发版校验三态（ok/mismatch/unreachable）+ peel 失败不回退比较 tag 对象
  ['verify-release', 'node', ['test/verify-release.js']],
  // v0.6.22 §3.84：会话列表分组 + 消息时间戳（纯函数 + /api/sessions 新增字段 + 旧会话 ts 兼容）
  ['ui-sessions', 'node', ['test/ui-sessions.js']],
  // v0.6.18 §3.74：本地引擎内存/显存不足 → 压缩上下文 + 输出减半 + 串行，只重试一次
  ['memory-recovery', 'node', ['test/memory-recovery.js']],
  // v0.6.19 §3.67：模型名称以 API 实时返回的官方名为准（家族模式 / 默认值解析 / 未知新版本 / 离线兜底）
  ['model-names', 'node', ['test/model-names.js']],
  // v0.6.17 §3.64：账本来源（run.start.permissionSource）+ 旧账本向后兼容
  ['ledger-source', 'node', ['test/ledger-source.js']],
  // 审计 M-1 §2.1 第 4 条（Pack 反向提权）：工具拿到的 ctx 必须被裁剪 + 冻结
  ['pack-ctx-privesc', 'node', ['test/pack-ctx-privesc.js']],
  // v0.6.29 审计收口：同步服务（H-02 损坏严格读 / H-03 凭证版本 / M-01 畸形 URL / M-02 双维限流 / M-14 安全默认）
  ['sync-hardening', 'node', ['test/sync-hardening.js']],
  // v0.6.29 审计收口：Web 请求目标解析与聊天收尾（H-01 进程存活 / M-03 幂等收尾）
  ['web-robustness', 'node', ['test/web-robustness.js']],
  // v0.6.29 审计收口：provider 代际缓存 / SSE 多行与 reader 释放 / 脱敏与掩码（H-04, M-8, M-9, M-13, L-9）
  ['provider-hardening', 'node', ['test/provider-hardening.js']],
  // v0.6.29 审计收口：轮次状态复位与并发写加锁（minimax M-10, L-13, M-17, M-11, M-12）
  ['state-integrity', 'node', ['test/state-integrity.js']],
  // v0.6.30 审计收口：事件循环冻结（ReDoS 判据 + 行级预算 + Intl 缓存/预分桶）
  ['freeze-hardening', 'node', ['test/freeze-hardening.js']],
  // v0.6.30 审计收口：授权边界（deny 归一化 / git 只读白名单 / fetch 出网默认拒绝）
  ['permission-hardening', 'node', ['test/permission-hardening.js']],
  // v0.11.0 patch（审计 Agent/工具域 P2）：bash 超时 ok:false / glob 扫描截断必须可见
  ['tools-hardening', 'node', ['test/tools-hardening.js']],
  // v0.11.0 patch（审计 Provider / 应用协议 / CLI）：usage 合并 / badFrames→truncated / sawFrame 字节 /
  // 预检 inconclusive / apiRoot 单一来源 / 退出码 / 命令层净化 / jsonMode 静默 / sync EOF / parseAt 范围
  ['provider-cli-hardening', 'node', ['test/provider-cli-hardening.js']],
  // v0.10.1 遗留安全批（v0.8.1 审计 H-1/H-2/H-3 + 自审 H-10）：提权型包装器前缀、软 deny 大小写与
  // cmd /c 归一化、bash 沙箱降级用户可见披露、/api/chat 无令牌不得用请求体提权到 auto
  ['permissions-batch93', 'node', ['test/permissions-batch93.js']],
  // v0.6.30 审计收口：凭据（跨源重定向剥头 / 单一脱敏表 / 账本键名脱敏）
  ['credential-hardening', 'node', ['test/credential-hardening.js']],
  // v0.6.30 审计收口：Agent/上下文（孤儿 tool_calls / 多模态计数 / 末条必留 / 兜底 id / 回填顺序）
  ['agent-context-hardening', 'node', ['test/agent-context-hardening.js']],
  // v0.6.30 审计收口：文件锁与写完整性（会话锁尾链 / 迁移副本 / 异步锁 / fsync / 列表容错）
  ['fs-integrity-hardening', 'node', ['test/fs-integrity-hardening.js']],
  // v0.6.30 审计收口：同步注册边界（默认 closed 不推断回环 / XFF 右起 / 单锁 / 配额 / 无令牌禁 auto）
  ['sync-registration-hardening', 'node', ['test/sync-registration-hardening.js']],
  // v0.6.31：TTFT 提示节流（长审计里每个「继续」= 新回合，绝不能每个回合各打一次）
  ['ttft-notice', 'node', ['test/ttft-notice.js']],
  // v0.7.0 §1.3：六类持久状态写入加锁 + 原子化（config/credentials/model-cache/endpoint-limits/ledger/egress）
  ['state-locks', 'node', ['test/state-locks.js']],
  // v0.7.0 §1.4：请求路径同步锁改异步（持锁 5s 不再冻结事件循环）
  ['request-path-locks', 'node', ['test/request-path-locks.js']],
  // v0.10.1（报告2 M-07）：写配置失败必须 500 + ok:false（磁盘满/只读不得报成功）
  ['config-save-failure', 'node', ['test/config-save-failure.js']],
  // v0.11.0（安全审计 #4）：hook 崩溃/不存在/非 0 退出且无输出必须 fail-closed（block），不得 approve
  ['hooks-hardening', 'node', ['test/hooks-hardening.js']],
  // v0.7.0 §1.2：覆盖率口径（最内层区间计数；三口径 + ratchet）
  ['coverage-metric', 'node', ['test/coverage-metric.js']],
  // v0.7.0 §1.2：补盲——sync 状态增量 / Pack 能力与版本 / 路径围栏（此前 0 条变异）
  ['sync-state', 'node', ['test/sync-state.js']],
  ['packs-capabilities', 'node', ['test/packs-capabilities.js']],
  ['workspace-fence', 'node', ['test/workspace-fence.js']],
  // v0.7.0 §1.2：前端纯函数 viewmodel（搬家后与原实现 deepEqual 对拍；app.js 从此可测）
  ['viewmodel', 'node', ['test/viewmodel.js']],
  // v0.10.1（报告3 M-3）：代码高亮的字符串分支（原文切 token + 逐段转义，XSS 安全）
  ['highlight', 'node', ['test/highlight.js']],
  // v0.6.41 §1.1 B1：SSE 跳号 → 整窗重取（streamSeq 与 eventSeq 两套编号域，B1 只用前者）
  ['seq-gap', 'node', ['test/seq-gap.js']],
  // v0.7.0 §1.5：文案/预测层（从 agent.js 切出到 messages.js，行为逐字不变）
  ['messages', 'node', ['test/messages.js']],
  // v0.7.0 §1.5：server.js 切块后的两块（auth / provider-cache）+ 结构上限守卫
  ['web-auth', 'node', ['test/web-auth.js']],
  ['provider-cache', 'node', ['test/provider-cache.js']],
  ['structure-limits', 'node', ['test/structure-limits.js']],
  // v0.6.36：更新来源签名（密钥环 / 签名脚本 / 弹窗文案分层）
  ['update-signing', 'node', ['test/update-signing.js']],
  // v0.8.3：deb 安装形态（无 $APPIMAGE）的自动更新——feed 解析 / 版本比较 / sha512+来源签名双校验 / 安装计划（纯函数）
  ['deb-update', 'node', ['test/deb-update.js']],
  // v0.9.2：更新线路选择（香港/深圳）——候选/探测排序/24h 缓存/env 覆盖/镜像 404 回退香港 + main.js 接线（纯函数，零网络）
  ['desktop-endpoint', 'node', ['test/desktop-endpoint.js']],
  // UI v2 §13.3：交付物文件操作（打开所在文件夹 / 另存为 / 默认应用打开）——路径围栏纯函数 +
  // preload 暴露面 / main.js 接线绊线（零网络、零 electron）
  ['desktop-file-actions', 'node', ['test/desktop-file-actions.js']],
  // v0.6.39：安装包目录裁剪（保留最近 N 版），纯逻辑
  ['prune-downloads', 'node', ['test/prune-downloads.js']],
  // v0.6.39：OSS 自定义域名证书绑定的 XML 语义（两个静默失败点）
  ['oss-cname-cert', 'node', ['test/oss-cname-cert.js']],
  ['oss-sync', 'node', ['test/oss-sync.js']],
  // v0.6.40：悬空事件闭合（崩溃/强杀后的 approval/tool/turn 收尾）
  ['session-repair', 'node', ['test/session-repair.js']],
  // v0.6.40：插话（steer）——两车道语义 + agent 注入/不结束 + 真实 HTTP 与 SSE
  ['steering', 'node', ['test/steering.js']],
  // v0.6.41：SSE 帧带 streamSeq/id + /api/events 事件游标（双游标作用域 / 过滤 / 旧会话 / 跳号自检）
  ['event-cursor', 'node', ['test/event-cursor.js']],
  // v0.6.41：预检自身（守卫必须有守卫）
  ['preflight', 'node', ['test/preflight.js']],
  // v0.7.0 B2-a：事件完整性（rewriteSession 也必须记事件）
  ['event-completeness', 'node', ['test/event-completeness.js']],
  // v0.6.42：双读对拍工具（含主入口守卫的符号链接回归）
  ['event-parity', 'node', ['test/event-parity.js']],
  // v0.10.1（报告3 H-3）：符号链接能力探测 helper 自身（ENOSPC/EPERM 注入、只探测一次）
  ['link-support', 'node', ['test/link-support.js']],
  // v0.7.0 B2-b：事件读取真源灰度开关（默认 messages / events 对拍兜底与静默回退）
  ['event-source', 'node', ['test/event-source.js']],
  // v0.6.45：签名发布计划的纯逻辑（只发本版安装包签名）
  ['update-sig-publish', 'node', ['test/update-sig-publish.js']],
  // v0.7.1：官方 Pack 的版本窗口必须覆盖当前内核版本（0.7.0 事故的守卫）
  ['pack-window', 'node', ['test/pack-window.js']],
  // v0.7.1（审计报告2 M-11）：此前 session-events 从未进默认运行器，"46/46"含水分
  ['session-events', 'node', ['test/session-events.js']],
  // v0.7.1 审计收口（四份报告）
  ['session-read-path', 'node', ['test/session-read-path.js']],
  // v0.10.1（报告2 M-06）：删除/改名必须原子清理/搬迁全部侧车（事件日志/两把锁/任务检查点）
  ['session-sidecars', 'node', ['test/session-sidecars.js']],
  // v0.11.2（UI v2 §13.1）：编辑用户消息后重发——服务端原子截断 + 可撤销恢复（真实 HTTP 服务）
  ['session-truncate', 'node', ['test/session-truncate.js']],
  // v0.11.2（UI v2 §13.3）：交付物只读预览端点（真实 HTTP 服务 + 临时工作目录）
  ['artifact-api', 'node', ['test/artifact-api.js']],
  // v0.11.2（UI v2 §13.3/§13.1）：预览/CSV/Markdown/XSS/keep 计算的纯函数层（零 DOM 直测）
  ['preview', 'node', ['test/preview.js']],
  // UI v2 §4.8/§4.7（M3）：设置 ›「能力与平台」9 行矩阵单一真源（CLI 证据 readFileSync 复核 +
  // WebUI 缺口弱断言 + 平台限制随 process.platform 变化）与空态轻量化 DOM 守卫（零 DOM 直测）
  ['capability-matrix', 'node', ['test/capability-matrix.js']],
  ['turn-outcome', 'node', ['test/turn-outcome.js']],
  ['model-discovery-parallel', 'node', ['test/model-discovery-parallel.js']],
  ['sse-backpressure', 'node', ['test/sse-backpressure.js']],
  // v0.8.0：DeepSeek 应用全家桶（服务端搜索/阅读/文件/语音）客户端与 CLI
  ['deepseek-app', 'node', ['test/deepseek-app.js']],
  ['app-command', 'node', ['test/app-command.js']],
  // v0.8.1：WebUI 应用模式开关（帧映射/历史裁剪 + 真实 HTTP 链路 + 关闭态回落 Agent 路径）
  ['app-mode', 'node', ['test/app-mode.js']],
  // v0.8.2 T07：审计方的 24 项协议准入套件（node:test；假 fetch，描述目标行为而非反向特征）
  ['deepseek-app-contract', 'node', ['test/deepseek-app-contract.js']],
  // v0.11.1（审计 C-1/H-4/M-9）：应用模式**往返**——真实 SSE → 落盘 → 回放含 signature；
  // latest_reminder 消息接线；模型回落可见（假 fetch + 临时 home，零网络）
  ['app-mode-roundtrip', 'node', ['test/app-mode-roundtrip.js']],
  // v0.14.0（审计 H-01）：Web 应用模式停止生成集成回归（真实 HTTP + 慢 SSE + /api/abort）
  ['app-mode-abort', 'node', ['test/app-mode-abort.js']],
  // v0.14.0（审计 M-01/M-02/M-03/M-04/M-06/L-02/L-03）：应用模式生命周期与协议边界
  ['app-mode-lifecycle', 'node', ['test/app-mode-lifecycle.js']],
  ['web-app-files', 'node', ['test/web-app-files.js']], // v0.14.0（审计 M-11）：Web 应用模式 Files 图片生命周期 + 应用模式设置补齐
  // —— v0.12.6 审计修复批次（三份 v0.12.5 审计）——
  // 持久化/锁/同步：S-01 会话删除围栏、M-02 分享写锁、M-06 锁 ENOENT 重试、MDH-M-008 非回环明文拒启
  ['session-delete-fence', 'node', ['test/session-delete-fence.js']],
  ['sync-share-lock', 'node', ['test/sync-share-lock.js']],
  ['lock-enoent-retry', 'node', ['test/lock-enoent-retry.js']],
  ['sync-tls-fence', 'node', ['test/sync-tls-fence.js']],
  // 应用模式安全/协议：H-03 端点绑定、H-02 envKey、H-05 文件生命周期、M-01 配置回滚、M-03 TTS/ASR
  ['app-endpoint-binding', 'node', ['test/app-endpoint-binding.js']],
  ['app-security-lifecycle', 'node', ['test/app-security-lifecycle.js']],
  // 应用模式一致性：MDH-M-001 闸门、MDH-M-002 历史投影、MDH-M-003 usageUnknown、MDH-L-006 tint-brand
  ['app-gate', 'node', ['test/app-gate.js']],
  ['app-projection', 'node', ['test/app-projection.js']],
  ['app-usage', 'node', ['test/app-usage.js']],
  ['app-ui-tokens', 'node', ['test/app-ui-tokens.js']],
  // 桌面：H-01/M-04 精确 origin + IPC 发送方 + 可信 root
  ['desktop-origin-ipc', 'node', ['test/desktop-origin-ipc.js']],
  ['desktop-update-guard', 'node', ['test/desktop-update-guard.js']],
  ['ui-u4', 'node', ['test/ui-u4.js']],
  // v0.13.2 Wave2：H-07 生成中切会话 / M-08 应用模式附件 / U6 收口（设置 6 组·Markdown 合并·四态矩阵）
  ['ui-h07-session-switch', 'node', ['test/ui-h07-session-switch.js']],
  ['ui-app-attach', 'node', ['test/ui-app-attach.js']],
  ['ui-u6-consistency', 'node', ['test/ui-u6-consistency.js']],
  ['ui-appmode-setting', 'node', ['test/ui-appmode-setting.js']],
  // v0.14.0（审计 §6.2 / §6.3）：增强提示词端到端（后端纯函数+路由契约+前端视图/接线）+ Web 帮助入口 + 应用模式状态 chip
  ['prompt-enhance', 'node', ['test/prompt-enhance.js']],
  ['agent-budget-outcome', 'node', ['test/agent-budget-outcome.js']],
  ['verify-npm-tarball', 'node', ['test/verify-npm-tarball.js']],
  ['release-gates-0.13.2', 'node', ['test/release-gates-0.13.2.js']],
  ['live-contract-logic', 'node', ['test/live-contract-logic.js']],
  ['install-sh-supply-chain', 'node', ['test/install-sh-supply-chain.js']],
  ['web-async-io', 'node', ['test/web-async-io.js']],
  ['agent-ttft-request', 'node', ['test/agent-ttft-request.js']],
  ['session-message-cache', 'node', ['test/session-message-cache.js']],
  ['sync-transaction', 'node', ['test/sync-transaction.js']],
  // 发布/依赖/变异判定：H-06 postversion、H-01 依赖审计门禁、M-11 判定、MDH-L-004 发布状态
  ['release-scripts', 'node', ['test/release-scripts.js']],
  ['dependency-audit', 'node', ['test/dependency-audit.js']],
  ['release-state', 'node', ['test/release-state.js']],
  ['mutate-judge', 'node', ['test/mutate-judge.js']],
  // —— v0.13.0（minor：UI/UX 审计改进 + 剩余审计 P1）——
  ['ui-a11y', 'node', ['test/ui-a11y.js']],
  ['app-cost-breakdown', 'node', ['test/app-cost-breakdown.js']],
  ['cli-app-buffer', 'node', ['test/cli-app-buffer.js']],
  ['subagent-event-scope', 'node', ['test/subagent-event-scope.js']],
  ['schedule-permission', 'node', ['test/schedule-permission.js']],
  ['ui-narrow', 'node', ['test/ui-narrow.js']],
  ['app-history-ui', 'node', ['test/app-history-ui.js']],
  ['ui-visual-check', 'node', ['test/ui-visual-check.js']],
  ['security-medium', 'node', ['test/security-medium.js']],
  ['readonly-subagent-fetch', 'node', ['test/readonly-subagent-fetch.js']],
  // —— v0.14.0（minor：v0.13.2 审计修复 + UI 优化 + 增强提示词）——
  ['cross-mode-projection', 'node', ['test/cross-mode-projection.js']],
  ['sandbox-secrets', 'node', ['test/sandbox-secrets.js']],
  ['web-security-headers', 'node', ['test/web-security-headers.js']],
  ['desktop-menu-help', 'node', ['test/desktop-menu-help.js']],
  ['forum-announce', 'node', ['test/forum-announce.js']],
  ['release-governance', 'node', ['test/release-governance.js']],
  ['markdown-inline-code', 'node', ['test/markdown-inline-code.js']],
  ['session-read-perf', 'node', ['test/session-read-perf.js']],
  // —— v0.16.0（minor：审计止血 + Pack 受约束起步 + 缓存分口径/子代理共享前缀 + 图片/文档）——
  ['audit-016-core', 'node', ['test/audit-016-core.js']],
  ['abort-tools', 'node', ['test/abort-tools.js']],
  ['process-guards', 'node', ['test/process-guards.js']],
  ['layering-guard', 'node', ['test/layering-guard.js']],
  ['cache-attribution', 'node', ['test/cache-attribution.js']],
  ['pack-permissions', 'node', ['test/pack-permissions.js']],
  ['team-orchestration', 'node', ['test/team-orchestration.js']],
  // Windows 上 npm 需以 npm.cmd 调用（workbuddy 报告：spawn('npm') 无 shell 在 Windows 必 ENOENT）
  ['bench', process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'bench']],
];

const args = process.argv.slice(2);
const coverage = args.includes('--coverage');
const only = args.find((a) => a.startsWith('--suite='))?.split('=')[1];

function run(cmd, cmdArgs, suite) {
  return new Promise((resolve) => {
    // Windows 上 npm 是 npm.cmd，而 Node ≥18.20.2 / 20.12.2（CVE-2024-27980 那批修复）起
    // **spawn .cmd/.bat 未开 shell 会同步抛 EINVAL**——此时 ChildProcess 根本没被创建，
    // 下面的 child.on('error') 永远收不到，Promise 直接 reject → 汇总器崩溃，
    // 前面套件的失败详情与汇总表全部丢失（bench 的 214 条断言就此在 Windows 上静默空转）。
    //
    // v0.11.1（审计 H-8 附带发现）：旧实现的绕法是 `shell: true` + 参数数组，Node 会报
    // **DEP0190**（「参数未经转义、仅拼接」= 注入形态）。现在改为**显式 cmd.exe /d /s /c 包装**
    // 且 `shell: false`：整条命令行由我们拼成**一个**参数交给 cmd（`windowsVerbatimArguments`
    // 保证 Node 不再二次转义/加引号），与 Node 内部 shell:true 的形态一致但去掉了弃用告警。
    // 参数是**硬编码**的套件名/测试文件名（SUITES 表，不含任何外部输入、当前也不含空格），
    // 不经过 shell 解释用户数据。
    const env = coverage ? { ...process.env, NODE_V8_COVERAGE: path.join(root, '.coverage') } : process.env;
    let child;
    try {
      if (process.platform === 'win32') {
        const line = [cmd, ...cmdArgs].join(' ');
        child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], {
          cwd: root,
          stdio: 'pipe',
          shell: false,
          windowsVerbatimArguments: true, // 命令行已按 cmd 形态拼好，禁止 Node 再转义
          env,
        });
      } else {
        child = spawn(cmd, cmdArgs, { cwd: root, stdio: 'pipe', shell: false, env });
      }
    } catch (/** @type {any} */ err) {
      console.log(`❌ ${suite}（进程启动失败：${err?.message || err}）`);
      resolve({ suite, ok: false, out: String(err?.message || err) });
      return;
    }
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    // spawn 错误监听（workbuddy 报告）：npm 缺失等 ENOENT 不再让汇总器整体崩溃
    child.on('error', (/** @type {any} */ err) => {
      console.log(`❌ ${suite}（进程启动失败：${err?.message || err}）`);
      resolve({ suite, ok: false, out: out + String(err?.message || err) });
    });
    child.on('close', (code) => {
      const ok = code === 0;
      console.log(`${ok ? '✅' : '❌'} ${suite}${ok ? '' : '（详见末尾失败输出）'}`);
      resolve({ suite, ok, out });
    });
  });
}

const results = [];
for (const [suite, cmd, cmdArgs] of SUITES) {
  if (only && suite !== only) continue;
  results.push(await run(cmd, cmdArgs, suite));
}

console.log('\n—— 测试汇总 ——');
let failed = 0;
for (const r of results) {
  if (!r.ok) {
    failed += 1;
    console.log(`\n❌ ${r.suite} 失败输出（尾部 1200 字符）：`);
    console.log(r.out.slice(-1200));
  }
}
console.log(`\n共 ${results.length} 套：${results.length - failed} 通过 / ${failed} 失败`);
if (coverage && fs.existsSync(path.join(root, '.coverage'))) {
  console.log('V8 覆盖率原始数据已写入 .coverage/（用 npm run coverage:report 汇总）');
}
process.exit(failed ? 1 : 0);
