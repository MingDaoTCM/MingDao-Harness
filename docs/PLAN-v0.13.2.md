# v0.13.2 范围与状态 —— v0.13.0 计划剩余项 + UOS 20 argv 修复

> v0.13.2 的定位：**UOS 20 应用内更新的真机修复** + **把 `docs/PLAN-v0.13.0.md` 里没做的部分一并收口**（用户 2026-12-27 指示）。
> 状态：**已实现**（门禁与发布实测见 `RELEASE-NOTES-0.13.2.md` / 状态记录）。

## A. 真机修复（本轮新报）

| 项 | 状态 | 证据 |
| --- | --- | --- |
| UOS 20 更新退出码 1（argv 形态：`args:[installer,p]` → `[p]`） | ✅ | `desktop/deb-update.js`；`test/deb-update.js` argv 断言；batch107/122 |
| 设置面板可开关 `appApi.enabled`（用户反馈） | ✅ | `POST /api/config appApiEnabled`；`#appApiEnabledChk`；`ui-appmode-setting` 11 组；batch128 |
| 顶部右侧控件挤压（v0.13.1 已修） | ✅ | `#paletteBtn width:auto`；`header-controls-spacing` 视觉断言 |

## B. v0.13.0 计划里本轮补上的（原「未做」）

| 项 | 状态 | 备注 |
| --- | --- | --- |
| **U4** 虚拟化 / SSE 断流补偿 / 80ms 节流 / hidden 暂停 / 回底胶囊 / 设置保存契约 | ✅ | `ui-u4` 17 组；batch123 19；1000 条 → 60 节点 |
| **H-07** 生成中切会话（turnContext 冻结 / 停止并切换确认 / viewEpoch） | ✅ | `ui-h07-session-switch` 14 组；batch128 |
| **M-08** Web 应用模式附件（首轮用 built 文本 / 图片明确报错） | ✅ | `ui-app-attach` 9 组；batch128 |
| **U6** Markdown 共享（markdown-core.js）/ 设置 11→6 组 / 四态能力矩阵 | ✅（部分） | 术语 / Intl 时间 **未做** |
| **M-11** tools schema token 进预算（token-budget.js，hash 缓存） | ✅ | 14 项；batch124 |
| **M-12** 长回合 step 级增量落盘（onMessagesCommitted，Web 幂等补齐） | ✅ | 16 项（含 kill 恢复）；仅 Web `/api/chat` 接入 |
| **M-13** 回合结局统一 status/capHit/truncated/aborted（17 出口） | ✅ | 11 项状态表；batch124 |
| **M-14** 事件批写 / loadSessionAsync / 异步读 / limit 分页 | ✅ | 26 项；batch129 14 |
| **M-05** 更新 TOCTOU（autoInstallOnAppQuit 状态机 + pkexec root 侧 sha512 复验） | ✅ | 31 项；batch125 |
| **M-15** tag 树=main 断言 / npm tarball 全文件 sha256 | ✅（部分） | OIDC/provenance、tag 签名 **未做**（需外部配置/密钥） |
| **M-17** install-sh 进 run-all / 0 变异模块补位 / coverage 环境对比 | ✅ | batch127 16 |
| **M-01** Node 24 CI 腿 | ✅ | ubuntu-latest/node24/shard1 |
| **L-01** Gitee token 改 Authorization 头 | ✅ | verify-release 修正 |
| **L-03** TTFT 请求级计时 | ✅ | 9 项；batch130 |
| **MDH-L-007** messageCountCache LRU | ✅ | 10 项 |
| **MDH-L-005** 计时阈值采样 | ✅ | test-only |
| **M-07（报告3）** 同步多文件事务回滚 | ✅ | 13 项；batch130 |
| **MDH-M-007** 真实 DeepSeek 契约（opt-in） | ✅ | `scripts/live-contract.mjs` 真 key 实跑 5 PASS |
| **M-05（报告3）** install.sh pin 到 tag | ✅ | `MINGDAO_VERSION` 默认 `v0.13.2` |
| **真机台账** | ✅ | `docs/MANUAL-ACCEPTANCE.md` |

## C. 仍未做 / 延期（如实）

| 项 | 去向 | 原因 |
| --- | --- | --- |
| **结构拆分**（app.js / createAgent / checkJs 扩大） | **v0.14** | 本轮时间/风险；未动 |
| npm OIDC trusted publishing / `--provenance` | 运维 | 需 npm 侧配置 |
| tag 签名 / 禁止移动 tag 的强制 | 运维 | 需密钥与仓库规则 |
| install.sh 的 sha256/签名清单；README 引导 URL 仍 main | v0.14 | 本轮只做 tag pin |
| 术语 / Intl 时间 | v0.14 | U6 量力未做 |
| H-07 真浏览器 A/B 切换 e2e；appApi 开关真实点击 e2e | 后续 | 仅假 DOM/纯函数/视觉渲染 |
| 真实 DeepSeek 的 thinking / read_url / refusal / 多轮 / 富解析文件 | 后续 | live 只覆盖 5 项 |
| UOS 20 0.13.2 应用内更新；Electron 45 真机；签名/公证；真实更新重启；读屏/手机 | 待真机 | 用户确认后才算 |
