# v0.14.0 范围与状态 —— v0.13.2 审计修复 + UI 优化 + Web 应用模式图片

> 依据：`../MingDao-Harness-v0.13.2-代码审计报告.md`（753 行）+ `../MingDao-Harness-v0.13.2-UI优化示意.html`
> 状态：**已实现**（门禁/发布实测见 `RELEASE-NOTES-0.14.0.md` 与状态记录）

## 1. 审计问题处置

| 编号 | 问题 | 状态 | 备注 |
| --- | --- | --- | --- |
| **H-01** | 应用模式无法停止（abortHandler 未注册） | ✅ 修 | `entry.abortHandler` 注册；`done{aborted}`；`test/app-mode-abort.js` |
| **H-02** | 应用模式→Agent 模式协议块被当 OpenAI 消息 | ✅ 修 | `projectHistoryForAgent` 请求边界投影（磁盘不改） |
| **H-03** | bash 沙箱可读宿主凭证；safe cwd=/ | ✅ 修 | 12 类敏感路径 tmpfs 遮蔽 + `safe`+`/`降级；SECURITY 边界第 6 条 |
| **M-01** | stop_reason=max_tokens 当成功、从未下发 max_tokens | ✅ 修 | `truncatedByLength`；`appApi.maxTokens` 默认 8192；CLI/Web 提示 |
| **M-02** | 无重试、无流空闲超时 | ✅ 修 | idle 60s；未收到事件前 429/5xx 重试 ≤2（Retry-After） |
| **M-03** | 流内 error usage 整对象覆盖 | ✅ 修 | 浅合并 |
| **M-04** | 失败/拒答不持久化 user | ✅ 修 | 请求前落盘 user；成功只追加 assistant |
| **M-05** | 会话列表/事件读取同步全量 | ✅ 修（部分） | 列表全程异步；preview 8KB 头；readAfter 尾读；limit 尾部块；**`/api/state` 同步路径未改** |
| **M-06** | 流式聚合/SSE 单行无上限 | ✅ 修 | 8MiB / 1MiB / 500 blocks |
| **M-07** | 行内 code span 被二次解析 | ✅ 修 | 占位符 + 回填 |
| **M-08** | 结构拆分 / checkJs / 巨函数 | ⏳ **v0.15.0** | 本轮未做（audit M-08） |
| **M-09** | 托盘图标缺失 → 关窗进程残留 | ✅ 修 | `window-all-closed` 无托盘退出 + 降级日志 |
| **M-10** | CSP 仅 frame-ancestors | ✅ 修 | 完整 CSP + inline script sha256 hash |
| **M-11** | 应用模式 Web 披露不完整 | ✅ 修 | Files 图片 + appApi 七子字段设置 + recipient 实际 origin + maxTurns banner |
| **M-12** | 文档漂移 | ✅ 修（大部分） | SECURITY/ARCHITECTURE/DEEPSEEK-APP-API 已改；CHANGELOG 重复 v0.13.2 已合并；README URL 已钉 tag |
| **M-13** | 版本迭代治理 | ✅ 文档 | `docs/RELEASE-POLICY.md`（semver 纪律 / 列车 / 单一真源…） |
| **M-14** | 安装链路 pin / 摘要清单 | ✅ 部分 | README tag URL；`gen-sha256sums.mjs`；**install.sh 自校验清单 / npm provenance 未做** |
| **M-15** | 真浏览器 e2e / 前端类型 / 空 catch | ⏳ 部分 | 新增 app-mode-abort 等；**Playwright 真浏览器 e2e 未做**；checkJs 未扩 |
| **L-01** | 删菜单后 macOS 快捷键风险 | ✅ 已实现 | before-input-event 兜底（真机待验） |
| **L-02** | ASR 失败也记成本 | ✅ 修 | 仅成功记 |
| **L-03** | baseUrl query/hash；地点逗号 | ✅ 修 | |
| **L-04** | 覆盖率基线元数据陈旧 | ✅ 修 | version/srcFiles/commit 补齐（floor 不变） |
| **L-05** | 注释考古 / release notes 堆积 | ⏳ 未做 | 留 v0.15 |

## 2. UI 优化（审计 §6 + UI 示意）

| 项 | 状态 |
| --- | --- |
| §6.1 原生菜单只留「帮助」（macOS appMenu 保留；Win/Linux autoHideMenuBar）+ 快捷键兜底 | ✅ 实现（真机验证待做） |
| §6.2 「增强提示词」端到端（`/api/enhance-prompt`、`#enhanceBar`/`#enhancePanel`、状态机、限流） | ✅ |
| §6.3 Web `?` 帮助入口、应用模式状态 chip | ✅ |
| §6.3 顶栏收敛（≤5 主控件 / SVG 图标集）、术语 / Intl 时间、长会话「已加载 N/M」、空态增强 | ⏳ 未做（部分并入 v0.15） |

## 3. 用户点名 / 历史欠账

| 项 | 状态 |
| --- | --- |
| **Web/桌面应用模式图片支持（Files API）**：上传→document(file_id) 引用→清理→成本 filePages unknown→UI 文案 | ✅ |
| **应用模式设置面板补齐**（安全等级 / maxTokens / 保留秒 / 自动删除 / 历史轮数 / 实际模型 / 接收方 origin） | ✅ |
| **论坛公告自动化**（`npm run forum:announce -- <ver>`，幂等） | ✅（v0.14.0 发布后实跑） |
| 发布政策 `RELEASE-POLICY.md` / README tag URL / SHA256SUMS 生成 / coverage 元数据 | ✅ |
| 结构拆分（app.js / createAgent）、Playwright e2e、live 契约扩展（thinking/read_url/refusal/title/多轮）、术语/Intl、L-05 | ⏳ **v0.15.0** |
| npm OIDC/provenance、tag 签名、install.sh 自校验 | ⏳ 运维/后续 |
| UOS 20 0.13.2 应用内更新、Electron 45 真机、真机快捷键、Linux bwrap | ⏳ 待真机/CI |

## 4. 门禁

- run-all **126 套**（114 + 12 新套件）
- 变异 **1622 条 / 110 批**（1452 + 131..137：26/18/27/26/27/18/28）
- typecheck / strict / preflight / doc-lint / smoke / 视觉 108/108
