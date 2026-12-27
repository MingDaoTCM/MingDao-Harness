# MingDao Harness v0.13.2 发布说明

> 状态：**已验证**（tag `v0.13.2`）
> 主题：**UOS 20 更新修复 + v0.13.0 计划剩余项全部收口**（U4 长流/长会话 · H-07 · M-08 · U6 · M-11..14 · M-05 · M-15 · M-17 · M-01 · 真实契约）
> 性质：**patch**（内容为 v0.13.0 计划里剩下的 P1/P2）
> 依据：`docs/PLAN-v0.13.0.md`、`docs/AUDIT-v0.12.5-TRIAGE.md`、用户真机反馈

---

## 1. UOS 20 应用内更新仍退出码 1 —— 根因：argv 形态

- v0.13.1 把 `cmd` 从 `pkexec` 改成 `deepin-deb-installer`，但 `args` 留了 pkexec 时代的 `[installer, deb]`
  → Node `spawn(cmd, args)` 组成 `argv=[installer, installer, deb]` → 安装器把 argv[1]（它自己）当待装文件 → 退出码 1（无日志/无窗）；
  手动双击时文件管理器传 `[installer, deb]` → 正常（你已确认）。
- **修**：`desktop/deb-update.js` installer 分支 `args: [p]`；`test/deb-update.js` 加 **argv 形态断言**（`argv=[cmd,...args]` 恰好 2 项、argv[1]=.deb）；
  `batch107` 重锚、`batch122` 反向变异。

## 2. 设置面板可开关 `appApi.enabled`（用户反馈）

- `POST /api/config` 新增 `appApiEnabled: boolean`（draft→persist→commit，失败不污染内存、其它 appApi 字段保留）→ `/api/state.appMode` 立即反映；
- 设置 `#cfgModal` 新增 `#appApiEnabledChk` 开关；保存后自动刷新 🔍 应用模式按钮与勾选（**不用改 config.json、不用重启**）；失败行内报错+勾选回退；
- 三处旧文案「在 config.json 里设为 true 并重启」→「设置 → 应用模式」。

## 3. U4 长流 / 长会话 / 恢复

- **虚拟化**：末 60 条 + 「加载更早」60/批（滚动锚点）；1000 条消息 → 60 个消息节点。
- **SSE 断流补偿**：退避 400–6400ms（≤5 次）→ 按 event seq 读 `/api/events` + 快照；运行条/读屏「重连中… / 已恢复 / 可能缺少中间步骤」；token 仍走 `X-MingDao-Token` 头。
- **rAF + 80ms 节流**；`document.hidden` 暂停 `/api/tasks`、`/api/cache-stats` 轮询；代码预览限 300 行。
- **回到底部胶囊**：上滚不抢滚 → 「有新内容 ↓」（90px 内自动跟随）。
- **设置保存契约**：脏检查（无改动禁存）、await 保存、失败不关弹窗 + 行内错误、成功才关。

## 4. H-07 / M-08 / U6

- **H-07 生成中切会话**：每轮冻结 `turnContext`（session/msg/abort/viewEpoch）；请求/恢复/done 只读 `turn.session`；
  生成中切换/新建先确认「停止并切换」；晚到帧（viewEpoch 旧）不渲染；生成中删当前会话被挡。
- **M-08 应用模式附件**：首轮 user 用 `appModeUserText(built)`（persistText 优先，**发送=落盘**）；图片明确报错（不发上游/不落盘）；发送前 UI 闸门。
- **U6**：新 `web/markdown-core.js` 共享（预览有序列表修复、聊天正文表格）；设置 **11→6 组**（保留 11 面板/全部 id/深链）；
  **四态能力矩阵**（代码支持 / 本地测试 / 线上已验证 / 真机已验证）；`api.js` 白名单补 markdown-core。

## 5. 核心：M-11 / M-12 / M-13

- **M-11**：新 `src/token-budget.js`（schema hash + 计数缓存）→ `toolsTokens` 并入 promptTokens / prefill / trim-compact 预算 / 费用预检。
- **M-12**：`onMessagesCommitted` 在工具批次/step 边界 await；Web 用增量 committer + persisted 游标幂等补齐；**崩溃后已成功的工具结果仍在**。
- **M-13**：17 个出口统一 `status/capHit/truncated/aborted`；`turn.end`/`entry.status`/`done.status` 都取 `r.status`（单一来源）。

## 6. M-14 异步 IO / 事件批写

- `appendEvents` 批写（一批一锁/一次 fsync/一次回读；torn 换行处理）+ `appendEventsAsync`；`loadSessionAsync` 全链路；
  `/api/chat`、`/api/session`、`/api/events` 异步读；`limit=N` 分页；心跳测试证明异步等锁不冻结事件循环。

## 7. M-05 更新 TOCTOU + M-15 发布门禁

- **M-05(a)**：`update-downloaded` 入口（首个 await 前）即 `autoInstallOnAppQuit=false`；状态机只在 verified→confirmed 为 true。
- **M-05(b)**：pkexec 分支改 **root 侧 sha512 复验**（期望值来自 feed；`/bin/sh -c` argv 数组，路径不拼 shell；root 副本验过再 dpkg -i 同一副本；失败 90/91/92）。
- **M-15**：desktop.yml 加 **「tag 树 = main」** 机器断言（merge-base + `src test packs scripts` diff 空）；`verify-npm-tarball` 升级 **全文件 sha256**（0.13.1 实测 170/170）。
  未做：npm OIDC/provenance、tag 签名、禁移 tag（文档写明）。

## 8. M-17 / M-01 / L-01 / L-03 / 低项

- `install-sh-supply-chain` 进 run-all；`batch127` 补 0 变异模块（tokenizer/compact/ui）；coverage 环境对比提示；**Node 24 CI 腿**（ubuntu-latest/node24/shard1）；
- **L-01** Gitee token 改 `Authorization: token` 头；**L-03** TTFT 请求级计时（不再负值）；**MDH-L-007** 缓存 LRU；**MDH-L-005** 阈值采样；**M-07（报告3）** 同步多文件事务回滚；**L-002** 注释。

## 9. 真实验收 / 安装链

- `scripts/live-contract.mjs`（opt-in；无 `--live` 即 SKIP）：**真 key 实跑 5 PASS / 0 FAIL / 0 SKIP** —— chat / search / files（上传→引用→DELETE）/ tts / asr；7 请求、max_tokens 64。
  见 `docs/LIVE-ACCEPTANCE-0.13.2.md`；真机台账 `docs/MANUAL-ACCEPTANCE.md`。
- **install.sh pin**：`MINGDAO_VERSION` 默认 `v0.13.2` → 三平台 tag 归档 URL、clone `--branch <tag>`；已有 repo fetch tag + detach；
  见 `docs/INSTALL-SUPPLY-CHAIN.md`。未做：sha256/签名清单；README 引导 URL 仍 main。

## 10. 门禁

- run-all **114 套**；变异 **1452 条 / 103 批**（1288 + batch123 19 / 124 20 / 125 28 / 126 14 / 127 16 / 128 32 / 129 14 / 130 21）；
- typecheck / strict / preflight / doc-lint / smoke / 视觉门禁 108/108；
- **CI 实测**：六腿（Ubuntu 18/20/22/**24** + Windows 20 + macOS 20）全绿 **33m20s**（run 52100618878，attempt 1；**Node 24 腿首次实跑 ✓ 20m14s**）；dependency-audit ✓；`visual` 4 组合 / 20 屏 / **108/108** ✓（run 52100618839，attempt 1，1m14s，未触发重试）；Windows shard3 **30/30 全中**；26 套件步 3 条 Linux 腿通过。
- **coverage**：**75.5%**（CI ubuntu20 实测 27558/36491 code-lines；基线 74.8%，+0.7pp）· all-lines 52.6% · functions 82.4%。

## 11. 未验证 / 未做

- **UOS 20 0.13.2 应用内更新**：按 argv 根因修复，**待你下一次「检查更新」确认**。
- **结构拆分**（app.js / createAgent）→ **v0.14**（本轮未做；见 `docs/PLAN-v0.13.2.md`）。
- npm OIDC/provenance、tag 签名；H-07 真浏览器 A/B e2e、appApi 开关真实 Electron 点击 e2e（假 DOM/纯函数/视觉渲染已测）；术语 / Intl 时间未做；
- Electron 45 真机、签名/公证、真实更新重启、读屏/手机、真实 DeepSeek（thinking/read_url/refusal 等未 live）。

## 12. 升级

- 桌面：应用内「检查更新」→ 0.13.2（UOS 20 这次安装器 argv 与双击一致）；
- CLI：`npm i -g mingdao-harness@0.13.2`；`install.sh` 默认钉 `v0.13.2`。

## 状态记录

- 2026-12-27T11:54:08.339Z | 状态：已发布 | commit：7ecd1031986f513964277388c5c9dc4f0ea83ce3 | runner：local/darwin/node24 | by：agent-60 | note：v0.13.2 版本 bump 提交；tag v0.13.2 随此树打
- 2026-12-27T13:03:06.450Z | 状态：已验证 | commit：ac5918edba78f2e738d19e2dda02acadd33e77bd | runner：local/darwin/node24 | by：verify-release | note：verify-release：四平台/feed/npm 一致性校验通过
