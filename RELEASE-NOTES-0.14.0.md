# MingDao Harness v0.14.0 发布说明

> 状态：**已验证**（tag `v0.14.0`）
> 主题：**v0.13.2 审计修复（H-01/H-02/H-03 等）+ UI 优化（帮助菜单 / 增强提示词）+ Web 应用模式图片（Files）+ 发布治理**
> 性质：**minor**（含新功能与新配置）
> 依据：`../MingDao-Harness-v0.13.2-代码审计报告.md`、`../MingDao-Harness-v0.13.2-UI优化示意.html`；分诊 `docs/PLAN-v0.14.0.md`

---

## 1. 用户点名：应用模式图片支持（Web / 桌面版，Files API）

- 新增 `src/web/app-files.js`：**应用模式下图片附件现在真的可用**（此前「Web 未接 Files」被明确拒绝）：
  - 图片 dataURL → `uploadAppFile`（`purpose=rich_layout_recognition`，`expires_after` = `appApi.fileExpiresSeconds`，默认 **3600 秒**）；
  - 本轮 user content = `[text(persistText), {type:'document', source:{type:'file', file_id}}]`（DS-16：Files API 引用**一律 document 块**，图片也是）；
  - 成功 / 失败 / 拒答 / 中止 / 上传中途失败 **都会 DELETE 远程文件**（`appApi.cleanupFiles=false` 可关）；删除失败会发含 `file_id` 的可见 banner；
  - `filePages` 未知 → 成本明细标「未完整计价」；落盘 user 仍为 `persistText` 字符串（含 `[图片：name]` 占位），第二轮历史回放正常。
- 前端：`appModeAttachmentGate` 放行图片；附件按钮/data 去向文案改为「图片经 Files 上传 · 1 小时过期 · 对话结束自动删除」。
- 设置面板补齐（M-11）：`安全等级` / `最大输出 token` / `文件保留秒数` / `对话后自动删除上传文件` / `历史轮数` / 只读实际模型与**真实接收方 origin**；
  `maxTurns` 1–50（默认 8），发生裁剪时 banner 提示「应用模式仅带最近 N 轮对话」。`POST /api/config` 接受 `appApi` 七子字段（非法 400，draft→persist→commit）。

## 2. 审计高危（H-01 / H-02 / H-03）

- **H-01 应用模式停止**：`/api/abort` 现在真的能停（此前 `entry.abortHandler` 未注册 → stopped:0、上游继续计费）；`done{aborted:true,status:'aborted'}`，不写失败消息。
- **H-02 跨模式协议投影**：应用模式（Anthropic 原始块）→ Agent 模式（OpenAI 兼容）请求边界投影为纯文本（不改磁盘、不破坏 `signature` 回放）。
- **H-03 沙箱凭证屏蔽**：bwrap 在 `--ro-bind / /` 与 cwd bind 之后用 `--tmpfs` / `--ro-bind /dev/null` 遮蔽 `$MINGDAO_HOME`、`~/.ssh`、`~/.gnupg`、`~/.aws`、`~/.kube`、`~/.docker`、`~/.netrc`、`~/.git-credentials` 等 12 类；
  `safe` + `cwd=/` 降级只读并可见；auto+沙箱 off 的权限 banner 附风险说明；`SECURITY.md` 补边界第 6 条。

## 3. 应用模式客户端收口（M-01..M-04 / M-06 / L-02 / L-03）

- **M-01** `stop_reason=max_tokens` 不再当成功：`truncatedByLength` → Web `done.status:'capped'` + note；CLI 提示；新增 `appApi.maxTokens`（默认 **8192**）并真正下发。
- **M-02** 应用模式无重试/无空闲超时：`idleTimeoutMs`（默认 60s）+ 总超时；未收到任何 SSE 事件前对 429/502/503/504/网络错误退避重试 ≤2 次（尊重 `Retry-After`）；Web idle banner。
- **M-03** 流内 `error` 的 usage 浅合并（不再丢 input/cache 已计费 token）。
- **M-04** 发送前先落盘 user；失败/拒答也保留问题（可编辑重发）；成功只追加 assistant。
- **M-06** 聚合上限 8MiB / SSE 单行 1MiB / blocks 500；超限可读失败、保留已产出。
- **L-02** ASR 失败不记成本；**L-03** `appApi.baseUrl` 拒 query/hash + 地点逗号告警。

## 4. UI 优化（按审计 §6 + UI 示意）— 重点

- **§6.1 原生菜单只保留「帮助」**：macOS `[appMenu, help]`（系统 appMenu 保留）、Win/Linux 仅 `[help]` + `autoHideMenuBar`（Alt 唤出）。
  帮助 5 项：官网 / 检查更新 / 文档（Gitee）/ 问题反馈 / ─ / 关于MingDao Harness。
  删「编辑/视图」后 `before-input-event` 兜底 Cmd/Ctrl+C·X·V·A·Z（Shift=redo）、Cmd/Ctrl+W、缩放、全屏、dev 的 R/F12。
  **M-09**：托盘图标缺失 → `window-all-closed` 真退出（不再幽灵常驻），并记 `appLog` 降级标志。
- **§6.2 「增强提示词」端到端**：输入框下方 `#enhanceBar` → `✨ 增强提示词`（`⌘/Ctrl+I`）→ 调 `POST /api/enhance-prompt`；
  上方 `#enhancePanel` 显示「优化前 / 优化后」对照 + 替换输入 / 重新优化 / 撤销 / 关闭；
  - 只改写文本、**不自动发送**；结果全 `textContent`；`send()` 未改；
  - 限流：并发 ≤2、每分钟 ≤10、20s 服务端超时 + 25s 客户端超时、可取消；无 Key → 503 指引；本地模型可用；用量入账 `prompt-enhance`；
  - 输入已变不自动覆盖；applied 后可撤销直到下次编辑；空输入禁用；Esc 关闭并聚焦输入框。
- **§6.3**：Web 顶栏 `?` 帮助菜单（5 项 + 版本，桌面壳隐藏，<560 收进 ⋯）；**应用模式状态 chip**（`应用模式 · DeepSeek 官方` / `自建网关` / `未开启` + 说明 + 去设置）。
- **M-07** 共享 Markdown 行内 code span 回归修复：`` `**a**` `` 不再变 `<code><b>a</b></code>`。

## 5. 性能 / 安全 / 测试

- **M-05**：`/api/sessions` 列表全程异步（readdir/stat/计数/预览）；`sessionPreview` 只读 8KB 头；`readAfter/readAfterAsync` 尾读 64KB 块；`limit` 热路径只读尾部块。
- **M-10**：完整 CSP（`default-src 'self'` + 主题内联脚本 sha256 hash），视觉门禁无 CSP 报错。
- 新增 12 个测试套件（app-mode-abort / app-mode-lifecycle / prompt-enhance / web-app-files / cross-mode-projection / sandbox-secrets / web-security-headers /
  desktop-menu-help / forum-announce / release-governance / markdown-inline-code / session-read-perf）→ **run-all 126 套**；
  变异 **1452 → 1622 条 / 110 批**（batch131..137）。

## 6. 发布治理

- **论坛公告自动化**（用户要求）：`npm run forum:announce -- <version>`（幂等查重 → ssh 追加 posts.jsonl → API 回验；`--dry-run`/`--force`），并写进 `docs/RELEASE-CHECKLIST.md`；
  本次发布后会自动补 v0.14.0 公告。
- `docs/RELEASE-POLICY.md`（semver 纪律 / 发布列车 / 单一真源 / 验证机器化 / 反馈闭环）。
- README/README.en 安装命令钉 `v0.14.0` tag；`scripts/gen-sha256sums.mjs`；`coverage-baseline.json` 补 version/srcFiles/commit 元数据（floor 不变）。

## 7. 门禁（发布前本机）

- typecheck 0 / strict 0 / doc-lint ✓ / preflight ✓ / smoke ✓ / run-all **126/126** / 视觉门禁 108/108 / 变异 **1622**（4 片）；
- **CI 实测**（run 52565290696 @ 5d46f21，attempt 1）：六腿（Ubuntu 18/20/22/**24** + Windows 20 + macOS 20）全绿 **36m41s**（ubuntu20 36m19 最长、ubuntu24 28m42、ubuntu18 25m21、windows 19m43、ubuntu22 18m15、macOS 16m24）；dependency-audit ✓；`visual` 4 组合 / 20 屏 / 108 断言 ✓（attempt 1，1m18s）；38 套件步 3 条 Linux 腿 ✓；Windows shard3 32 批全过。
- **coverage**：**76.1%**（CI ubuntu20 实测 29287/38497 code-lines；基线 74.8%，**+1.3pp**）· all-lines 53% · functions 82.9%。
- **Windows 腿修复（test-only，2 个 commit）**：`1b56a57`（release-scripts 用 `cmd.exe /d /s /c + windowsVerbatimArguments` 调 npm.cmd；deb-update 补 `copy="$d/update.deb"` 静态断言）+ `5d46f21`（Windows 下 postversion 提交信息容忍 cmd 不展开 `$npm_package_version`）。

## 8. 未做 / 未验证（如实）

- **M-08 结构拆分**（app.js / createAgent）→ **v0.15.0**；Playwright 真浏览器 e2e（本轮：视觉门禁 + 假 DOM）；live 契约扩展（thinking/read_url/refusal/title/多轮）；
  L-05 注释考古 / RELEASE-NOTES 迁移；npm OIDC/provenance、tag 签名。
- **真实 DeepSeek Files 上传/删除/过期** 未线上验证（假 fetch 注入）；**Linux + bwrap 集成** 仅 CI Linux 会跑（本机 macOS skip）；**macOS 真机快捷键**、
  **UOS/Windows 菜单** 待真机确认。
- 其余：`docs/CONFIG*.md` 未补 `maxTurns` 等新字段（可在下版补）。

## 状态记录

- 2026-12-29T17:17:51.576Z | 状态：已发布 | commit：29eef9588c530626bd91bc2ff4cb77539f50ea6d | runner：local/darwin/node24 | by：agent-60 | note：v0.14.0 版本 bump 提交；tag v0.14.0 随此树打
- 2026-12-29T19:01:20.234Z | 状态：已验证 | commit：87e468885c36294d213bcd601a4449e89ca1b2af | runner：local/darwin/node24 | by：verify-release | note：verify-release：四平台/feed/npm 一致性校验通过
