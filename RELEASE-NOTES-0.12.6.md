# MingDao Harness v0.12.6 发布说明

> 状态：**已验证**（tag `v0.12.6`）
> 主题：**v0.12.5 三份第三方审计的 P0/P1 修复批**（安全 / 应用模式 / 持久化 / 发布门禁）
> 性质：**patch，安全与正确性**
> 依据：`v0.12.5审计/`（3 份报告 + 缺陷跟踪表 21 行 + P0-P1 任务清单 300 行）；分诊见 `docs/AUDIT-v0.12.5-TRIAGE.md`

---

## 1. 最严重的一条（仅报告 1 发现）

**S-01 `POST /api/session` delete/rename 路径穿越** —— `path.basename(body.file)` 之后直接拼 sessions 目录：

```
POST /api/session {"action":"delete","file":".."}   → path.join(home,'sessions','..') = MINGDAO_HOME → 递归删除
POST /api/session {"action":"delete","file":"."}    → 整个 sessions/
```

→ 可删掉凭据 / 账本私钥 / 配置 / 全部会话。**修**：delete/rename 统一走已有 `resolveSessionFile`
（只接受 `.jsonl` 普通文件、realpath 在 sessions 内），删除前再校验 realpath 直下、非目录、禁 `.undo`；
`deleteSessionFamily` 内加纵深防御；补 `.`/`..`/符号链接/目录/`.undo` 等 32 项回归。

## 2. 桌面信任边界

- **H-01 / M-04**：`will-navigate` 用 `startsWith(allowedOrigin)` → `http://127.0.0.1:<port>@evil.example/`
  能通过但真实 origin 是 attacker。IPC 不验发送方、`root` 由渲染层任意传。
  修：`new URL(url).origin` 精确比较 + `will-redirect`；IPC 统一 `createFileIpcGate`
  （sender === 主窗 webContents、senderFrame === mainFrame、frame.url 精确 origin）；
  主进程 `collectTrustedRoots()` 自持可信根（cwd + workspaces.json + session-workspaces.json），
  渲染层 root 必须 realpath 落在其内（只可收窄）；`mdh:pick-directory` 也验发送方。
- **H-04 / MDH-M-006**：Windows 默认 Node 路径（`C:\Program Files\nodejs\node.exe`）下 `test/smoke.js` 必红
  → `mingdao update` 必回滚。v0.11.1 只修了 `readAllCmd` 一处；同块 `closeStdinCmd` / `hooks2` / `hooks3`
  仍是裸 `${process.execPath}`。**全改 `JSON.stringify` + 引号回归断言**。

## 3. 应用模式凭据与协议

| 问题 | 修法 |
| --- | --- |
| **H-03** 回落 flash 但端点用全局 `cfg.baseUrl` → DeepSeek Key 外发 | `appApi.baseUrl`（默认官方根，不受全局 baseUrl 影响）+ origin 允许列表 fail-closed（CLI/Web） |
| **H-02** Web 自定义模型任意 `envKey` 外泄宿主 env + `getStoredKey('custom')` 回退 | Web API 拒 envKey；去回退；`testCustom` 剥离 |
| **H-05** 上传文件默认永久留在 DeepSeek | `expires_after` 默认 3600s + `deleteAppFile` + finally 清理 + 失败告警（含 file_id） |
| **H-02（完整审计）** 32MiB 原文件合计是伪协议限制 | 删伪闸；100MiB/单文件、20 个、user_data 32MiB；8MiB 解析文本由服务端校验写进文档 |
| **M-03** TTS 中文计费字符；ASR 采样率/声道 | 中文（汉字）计 **2** 字符；采样率 7 档白名单；声道 1–2 |
| **M-01** 配置保存失败仍污染内存 | draft → persist → commit；失败不改内存/Key/autostart |
| **MDH-M-001** `appApi.enabled` 闸门 OR 语义 | 单一 `resolveAppGate`：`body.appMode && appModeEnabled(cfg)` 硬总闸；被拒给 reason；**保留**不支持模型→回落 flash 的可见 banner |
| **MDH-M-002 / H-04** 历史 rawBlocks `[object Object]`、检索忽略数组 | 共享 `app-projection.js` 投影（渲染/索引/预览同一份），rawBlocks 回放不变 |
| **MDH-M-003** Web 缺失 usage 零落账 | 共用 `appUsageRecord`：缺/空/部分 → `usageUnknown:true`、`cost:null` |
| **MDH-L-006** 激活态 `--tint-brand` 未定义 | 深浅主题定义 + 文字/图标 + `aria-pressed`；修 `--faint` |

## 4. 持久化 / 同步

- **M-02** 分享 create/revoke 无写锁 → `withWriteLock` 锁内重读；
- **M-06** Windows 锁竞争 `ENOENT` 瞬态 → 2s 有界重试 + 每次重试前 `mkdirSync` 父目录；
- **MDH-M-008** 非回环 + 无 TLS 的同步服务 → **默认拒绝启动**；`SYNC_ALLOW_INSECURE=1` 显式例外 + 周期风险日志。

## 5. 发布工程 / 依赖 / 变异

- **H-06** `postversion` 去掉 `--no-verify` 和 `|| true`（失败非零退出）；
- **H-01 / MDH-H-002-A** `npm audit fix` 21→18 项（critical 1 / high 9 / moderate 8），**生产依赖 0**；
  双口径 `npm audit` 门禁（`--omit=dev` fail-closed + 构建链阈値）+ 例外清单（带到期日 2027-04-30）+ SBOM。
  **Electron 31 未动 —— 大版本升级（→45）+ electron-builder 26 是 v0.13.0 的 MDH-H-002-B。**
- **M-11** 变异判定：基线先绿 + 非零即算抓到（关键词或其它断言）；平台跳过显式 `skipped` 不计通过；UA 夹具取反；
- **MDH-L-004** 发布状态机 + 验证记录（`verify-release` 成功自动升「已验证」）；0.12.5 已回填；
- **文档**：SECURITY 支持版本/默认签名策略、ARCHITECTURE 模块数、README 价率、CONFIG(.en) 补 `appApi`。

## 6. 门禁（本机实测）

| 门禁 | 结果 |
| --- | --- |
| typecheck / strict | 0 / 0 |
| preflight / doc-lint | ✓ / ✓ |
| smoke | ✓ |
| `run-all` | **89 套 / 89 通过**（74 + 15 新套件） |
| `mutate:shard` | **1128 条**（1036 + 92）/ 4 片全中（本机 macOS）；CI Windows 腿 14 条按平台不可观测 `skipped`（batch66 13 条 + batch110 ⑮ 1 条），其余 **1114 条真跑全中、0 逃逸**（CI 实测 `批次：25/25 全中`） |
| 覆盖率 | **75.2%**（CI ubuntu20 实测 25153/33454 code-lines；基线 74.8%，**+0.4pp**）· all-lines 52.6% · functions 82%；本机 Node24 实测 75.2%（25147/33454） |

## 7. 明确**未做**（v0.13.0，逐项见 `docs/AUDIT-v0.12.5-TRIAGE.md` §2）

子代理共享事件侧车（H-06 报告1）· 生成中切换会话写错会话（H-07）· 只读子代理 `fetch`（H-08）·
`/api/schedule` 的 `permission:auto` 提权（M-02 报告1）· Web 应用模式附件（M-08）· 成本 Breakdown 完整版 ·
CLI 长生成缓冲（MDH-M-004）· `agent.js`/`app.js` 结构拆分（M-08）· Electron 大版本（H-002-B）·
真实 DeepSeek/桌面三平台验收（MDH-M-007）· 各类中低风险项（权限匹配器/Pack 符号链接/旧 sha256 等）。

**真机未验证**：Electron `will-navigate`/IPC sender 的真机行为、Windows 含空格 Node 的实际路径、UOS 安装、
真实 DeepSeek 上游（`expires_after`/DELETE/ASR/TTS 均假 fetch）。

## 8. 升级方式

- CLI：`npm i -g mingdao-harness@0.12.6`；桌面：应用内「检查更新」；UOS：仍需先手动装一次（v0.12.4 说明）。

## 状态记录

- 2026-12-20T11:43:26.836Z | 状态：已发布 | commit：a50f3eab3407b224dc6f2f86e9d0d43df6c7fe4a | runner：local/darwin/node24 | by：agent-60 | note：v0.12.6 版本 bump 提交 a50f3ea；tag v0.12.6 随此树打
- 2026-12-20T12:22:37.084Z | 状态：已验证 | commit：1d36d2db3102575a680b5654d09af3a50e9230a8 | runner：local/darwin/node24 | by：verify-release | note：verify-release：四平台/feed/npm 一致性校验通过
