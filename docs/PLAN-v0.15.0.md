# v0.15.0 范围与状态 —— v0.14.2 审计修复 + 输入框 UI 优化 + M-08 结构拆分 + Playwright e2e + live 契约

> 依据：`MingDao-Harness-v0.14.2-代码审计报告.md`（R-01..R-09 / RR-1..RR-9 / I-01..I-11）+ `MingDao-Harness-v0.14.2-输入框UI优化示意.html`
> 性质：**minor**（含 M-08 结构拆分、Playwright 真浏览器 e2e、live 契约扩展、输入框 UI 变化）
> 状态：**已实现，已发布 v0.15.0**（2026-12-30；直接发布、跳过 RC soak——按 RELEASE-POLICY §7 记录于 `RELEASE-NOTES-0.15.0.md` §8 与 CHANGELOG；详见 `RELEASE-NOTES-0.15.0.md`）

## 1. 用户直接点名的「关于」版本 bug

- `/api/version` 在桌面壳打包态读不到 package.json（`../../../../package.json` 解析到 `resources/package.json`）→ Web「关于」恒空。修：桌面 `main.js#startServer` 注入 `MINGDAO_VERSION=app.getVersion()`；`misc.js` 优先读 env 回退 package.json。回归：`test/prompt-enhance.js` ⑦ 增 env 注入断言。

## 2. 审计处置（R-01..R-09 / RR-1..RR-9）

| 编号 | 项 | 状态 |
| --- | --- | --- |
| R-01 | SECURITY.md 支持版本 0.12.x→0.14.x + 签名状态澄清 | ✅ 修 |
| R-02 | docs/CONFIG(.en).md 补 appApi maxTokens/timeoutMs/idleTimeoutMs/maxTurns | ✅ 修 |
| R-03 | M-08 结构拆分 | ✅ 修（agent.js 一半） |
| R-04 | Playwright e2e（4 旅程 + CI 腿） | ✅ 修 |
| R-05 | live 契约扩展 read_url/title/refusal + LIVE-ACCEPTANCE-0.15.0 | ✅ 修 |
| R-06 | L-05 注释考古 / RELEASE-NOTES 迁移 | ⏳ 部分（RELEASE-NOTES 迁移留后续） |
| R-07 | coverage-baseline 元数据刷新 0.14.2/110→0.15.0/112 | ✅ 修 |
| R-08 | npm OIDC/tag 签名：排期 + 启用步骤写入 RELEASE-POLICY §9 | ✅ 文档（运维待闭环） |
| R-09 | 真机待验证（RR-1 等） | ⏳ 如实记录 |
| RR-2 | bwrap 遮蔽 cwd∈~/.mingdao 边界 | ✅ 修（单文件/子目录遮蔽 + 测试） |
| RR-3 | 跨模式投影 compaction 回归 | ✅ 修（真实 compactConversation + restore 测试） |
| RR-5 | prompt-enhance 记账失败留痕 | ✅ 修 |
| RR-6 | CSP img-src https | ✅ 明确产品口径（外链打开，不放开） |

## 3. 输入框 UI（I-01..I-11，按示意稿）

- **I-01** 删 `#enhanceMeta`（模型·权限去重）✅
- **I-02** 统一停止符号 ■ ✅
- **I-03** 附件 pending 占位 ✅
- **I-04** 空输入禁用发送 ✅
- **I-06** 插话 toast「已注入当前轮」✅
- **I-10** `#appModePop` role dialog→region ✅
- **I-05**（窄屏增强图标 / 4000 字计数）、**I-07**（附件规则前置）、**I-08/I-09/I-11**（滚动提示/条带优先级/字符计数）⏳ 留 v0.15.x 后续

## 4. 门禁与发布

- 见 `RELEASE-NOTES-0.15.0.md`（typecheck / strict / doc-lint / preflight / smoke / run-all / 视觉 / 变异全量 / CI 六腿 / Desktop / npm / feed / 官网 / 论坛公告）。

## 5. 未做 / 未验证（如实）

- app.js（6,116 行）/ viewmodel.js（1,781 行）前端拆分、tsconfig.full.json exclude 清空（M-08 仅完成 agent.js 一半，前端拆分留后续）。
- 真实 macOS Squirrel 应用内更新、Linux+bwrap、macOS 三平台快捷键、UOS/Windows 菜单真机验证（RR-1/R-09）。
- 真实 live 契约（read_url/title/refusal 需真 key 实跑）；Playwright CI 标准 chromium 未本机实跑（下载被 CDN 拦，本地用 Chrome channel 验证）。
- L-05 RELEASE-NOTES 迁移（83 文件）、空 catch 分级留痕。
