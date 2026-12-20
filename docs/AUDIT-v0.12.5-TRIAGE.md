# v0.12.5 三份第三方审计 —— 逐项分诊与处置台账

> 审计材料：`../v0.12.5审计/`（3 份报告 + `缺陷跟踪表.csv` 21 行 + `P0-P1修复任务清单.md` 300 行）
> 被审基线：tag `v0.12.5` = `b4a16dc`
> 处置版本：**v0.12.6**（patch，安全/正确性批次）；其余列入 v0.13.0 / 后续。
> 原则：**未做就写未做**；"已修"必须能指到测试与变异守卫；"不在范围"要写理由。

## 0. 三份报告各自是什么

| 报告 | 行数 | 视角 | 最重发现 |
| --- | --- | --- | --- |
| `代码审计报告.md` | 877 | 独立红队式全量审计（S/H/M/L 编号） | **S-01** 会话删除路径穿越可删 `MINGDAO_HOME`；H-03 应用模式把 DeepSeek Key 发到别家 baseUrl；H-04 Windows smoke 必红→更新必回滚；H-01 桌面 origin/IPC；H-02 envKey 外泄；H-06 子代理事件污染；H-07 切换会话写错会话；H-08 只读子代理 fetch |
| `代码审计报告1.md` | 709 | 面向修复排期的审计（MDH-* 编号） | MDH-H-001 origin；H-002 依赖；M-001 appApi 闸门；M-002 历史投影；M-003 usageUnknown；M-004 CLI 缓冲；M-006 Windows smoke；M-008 同步 TLS；L-006 tint-brand |
| `完整审计与技术评估报告.md` | 572 | 完整评估 + CSV 跟踪表来源（H/M/L 编号） | H-01 依赖 21 项漏洞；H-02 文件预算 8MiB/32MiB；H-03 成本口径；H-04 历史投影；H-05 上传文件永久保存；H-06 postversion 绕钩子；M-01 配置回滚；M-02 分享锁；M-03 TTS/ASR；M-06 Windows ENOENT |

三份报告**互不重复、编号体系各自独立**（`H-01` 在三份里是三个不同问题）。本台账按"主题"合并去重，并标出各报告的别名。

---

## 1. v0.12.6（本轮）逐项

| # | 问题 | 来源（别名） | 级别 | 处置 | 归属道 |
| --- | --- | --- | --- | --- | --- |
| 1 | 会话 delete/rename 路径穿越（`.`/`..` 删 MINGDAO_HOME） | 报告1 **S-01** | 严重 P0 | **修**：统一 `resolveSessionFile` + realpath/sessions 围栏 + deleteSessionFamily 防御 + 回归 | 道P |
| 2 | Electron 导航 `startsWith` 前缀绕过 + IPC 不验发送方 + 信任渲染层 root | 报告1 H-01；报告2 MDH-H-001；报告3 M-04 | 高 | **修**：`new URL().origin` 精确比较 + will-redirect + IPC sender 校验 + 主进程 root 白名单 | 道D |
| 3 | Windows 含空格 Node 路径下 smoke 必红 → 更新必回滚 | 报告1 H-04；报告2 MDH-M-006 | 高 P0 | **修**：剩余 3 处 `${process.execPath}` 裸插值改 `JSON.stringify`（v0.11.1 只修了 1 处） | 道D |
| 4 | Web 自定义模型任意 `envKey` 外泄宿主密钥 + `getStoredKey('custom')` 回退 | 报告1 H-02 | 高 | **修**：Web API 禁任意 envKey（白名单）；移除 custom 回退 | 道A |
| 5 | 应用模式回落模型但端点用全局 `cfg.baseUrl` → DeepSeek Key 发往他处 | 报告1 H-03 | 高 P0 | **修**：`appApi.baseUrl`（默认官方根）+ origin 允许列表 + 冲突 fail-closed | 道A |
| 6 | 文件预算把 32MiB 原文件合计当协议限制（官方是 8MiB 解析文本） | 报告3 H-02；报告2 MDH-L-001 | 高 P0 | **修**：去伪闸，按 100MiB 单文件 / 20 个 / user_data 32MiB；文档同口径 | 道A |
| 7 | 上传文件默认永久保存在 DeepSeek 服务端 | 报告3 H-05 | 高 P0 | **修**：`expires_after`（默认 1h）+ 成功后/失败后 `DELETE /files/{id}` + 删除失败可见告警 | 道A |
| 8 | `postversion` `git commit --no-verify || true` 绕过钩子吞失败 | 报告3 H-06 | 高 P0 | **修**：删除 `--no-verify` 与 `|| true`，失败非零；守卫测试 | 道R |
| 9 | 配置保存失败仍污染内存（先写 cfg 再 persist） | 报告3 M-01 | 中 P0 | **修**：draft → persist → commit；失败不改内存/Key/autostart | 道A |
| 10 | 分享 create/revoke 无写锁 | 报告3 M-02 | 中 P0 | **修**：进 `withWriteLock`，锁内重读 | 道P |
| 11 | TTS 中文应计 2 字符；ASR 采样率/声道未校验 | 报告3 M-03 | 中 P0 | **修**：billed chars + 采样率白名单 8k/16k/22.05k/24k/32k/44.1k/48k + 声道 1/2 | 道A |
| 12 | Windows 锁竞争 ENOENT 瞬态未覆盖 | 报告3 M-06 | 中 P0 | **修**：父目录存在时有界重试 + 重 mkdir | 道P |
| 13 | `appApi.enabled` 闸门语义不一致（OR 语义） | 报告2 MDH-M-001；报告3 L-01 | 中 P1 | **修**：单一判定函数 + 硬总开关 `body.appMode && appModeEnabled(cfg)` + 可理解禁用原因 | 道W |
| 14 | 应用历史 rawBlocks 渲染成 `[object Object]`、检索忽略数组 | 报告3 H-04；报告2 MDH-M-002；报告1 M-09 | 高 P1 | **修**：共享 `projectAppContent()` 投影（渲染/索引/预览同一份），保留 rawBlocks 回放 | 道W |
| 15 | Web 缺失 usage 直接零落账（CLI 会写 usageUnknown） | 报告3 H-03 部分；报告2 MDH-M-003 | 中 P1 | **修**：抽共用记录函数，Web/CLI 同语义，unknown 落账 | 道W |
| 16 | 应用模式激活态 `--tint-brand` 未定义 | 报告2 MDH-L-006 | 低 P1 | **修**：深浅主题定义 + `aria-pressed` + 全站未定义 var 断言 | 道W |
| 17 | 非回环 + 无 TLS 同步服务默认启动（仅警告） | 报告2 MDH-M-008 | 中 P1 | **修**：默认拒启；`SYNC_ALLOW_INSECURE=1` 显式例外 + 持续风险日志 | 道P |
| 18 | 桌面依赖 21 项漏洞（2 critical/9 high），CI 不审计 | 报告3 H-01；报告2 MDH-H-002；CSV H-01 | 高 P0 | **部分修**：兼容依赖升级 + `npm audit` 门禁 + 例外清单（带到期日）+ SBOM；**Electron 大版本升级 → v0.13.0（H-002-B）** | 道R |
| 19 | 变异判定「非零 **且** 含关键词」+ 平台跳过被计通过 + UA 夹具与宿主同值 | 报告3 M-11 | 中 P0 | **修**：判定放宽到"同一用例断言失败即抓到"（基线先绿）；跳过显式计数；UA 取反 | 道R |
| 20 | 发布状态「待发布」不自更新、自报数字无机器绑定 | 报告2 MDH-L-004；报告1 M-15 部分；报告3 M-10 | 中 P1 | **修**：`release-state` 状态机 + 验证记录附录 | 道R |
| 21 | 文档漂移（SECURITY 支持版本/默认签名策略、ARCHITECTURE 版本、README 价率、CONFIG 无 appApi） | 报告3 M-10；报告2 MDH-L-001 | 中 P1 | **修**：本轮同步 | 道R |

---

## 2. 明确**不在 v0.12.6**（列 v0.13.0 / 后续，未做就是未做）

| 问题 | 来源 | 级别 | 去向 / 理由 |
| --- | --- | --- | --- |
| 子代理与父代理共享事件侧车（子代理 compact 污染父会话重放） | 报告1 H-06 | 高 | v0.13.0：需要给事件加 scope/agentId + 重放过滤 + 迁移评估 |
| 生成中切换会话/新建无守卫 → 旧轮 done 写回全局 currentSession | 报告1 H-07 | 高 | v0.13.0：turnContext 不可变化 + 切换确认；涉及 SSE 渲染状态机 |
| 只读子代理继承 `fetch`（READONLY_TIER_SET 含 fetch） | 报告1 H-08 | 高 | v0.13.0：与权限引擎只读集合收口（需重跑权限矩阵） |
| `/api/schedule` 可指定 `permission:"auto"` 绕过提权闸门 | 报告1 M-02 | 中 P1 | v0.13.0：统一 `resolveTurnPermission` 覆盖 schedule |
| Web 应用模式丢本轮附件 | 报告1 M-08 | 中 P1 | v0.13.0：Files API 接入（WebUI 目前无附件文件能力） |
| 权限匹配器 shell 包装器/allow 规则可绕过（`cmd /k`、`-EncodedCommand`、allow 前缀归一化） | 报告1 M-03 | 中 | v0.13.0 |
| provider 重定向 SSRF（运行时 fetch 不重校验内网） | 报告1 M-04 | 中 | v0.13.0 |
| 桌面更新 TOCTOU（验签 await 期间退出 / pkexec 等待期替换 .deb） | 报告1 M-05 | 中 | v0.13.0（v0.11.0 已做 spawn 前复验；审计指出更早窗口） |
| Pack 信任指纹忽略符号链接 | 报告1 M-06 | 中 | v0.13.0 |
| 同步旧 sha256 口令未升级 | 报告1 M-07 | 中 | v0.13.0 |
| 计费/成本口径（AppCostBreakdown、搜索/ASR/TTS 计价） | 报告3 H-03 完整版 | 高 | **部分**：v0.12.6 只做 usageUnknown 统一；完整成本拆分 → v0.13.0 |
| CLI 长生成缓冲/状态/取消 | 报告2 MDH-M-004 | 中 P1 | v0.13.0 |
| 结构拆分（app.js 4672 行 / createAgent）与 checkJs | 报告3 M-08；报告2 MDH-M-005 | 中 P1 | v0.13.0 架构列车 |
| 长会话虚拟化 / 视觉 CI / 真实上游验收 | 报告3 M-09；报告2 MDH-M-007 | 中 P1 | v0.13.0 |
| tools schema token 不进预算 / 长回合崩溃丢历史 / 结局与账本不一致 / Web 同步读锁 | 报告1 M-11..M-14 | 中 | v0.13.0 |
| Node 18/20 EOL、CI 矩阵加 Node 24 | 报告1 M-01 | 中 P1 | v0.13.0（改 engines 会破坏兼容承诺，需产品决定） |
| WebUI 移动端/无障碍 | 报告1 M-18 | 中 P1 | v0.13.0 |
| Gitee token 进 URL / TTFT 负值 / 事件循环阈值 / 消息计数缓存治理 | 报告1 L-01/L-03；报告2 L-005/L-007 | 低 | v0.13.0 |
| Electron / electron-builder 大版本升级 | 报告2 MDH-H-002-B | P0 启动 | v0.13.0（单独版本，三平台回归） |
| 真实 DeepSeek/Files/ASR/TTS/桌面三平台真机验收 | 报告2 MDH-M-007 | P1 | v0.13.0 验收列车 |

---

## 3. 对审计结论中"已知设计边界"的态度

- **第三方 Pack 同进程执行**（报告1 H-09）：`SECURITY.md` 已声明；本轮不假装解决，继续列为已知边界；中期方案（worker 隔离）→ v0.13+。
- **真实环境验收**（报告2 MDH-M-007 / 报告3 L-03）：本轮**不宣称**已做；CI 通过 ≠ 真机通过。UOS 适配仍待用户真机验证（v0.12.4 起）。
