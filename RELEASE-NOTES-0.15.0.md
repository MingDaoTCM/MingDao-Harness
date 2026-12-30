# MingDao Harness v0.15.0 发布说明

> 状态：**待发布**（tag `v0.15.0`）
> 主题：**v0.14.2 审计修复（R-01..R-09 / RR-2..RR-6）+ 输入框 UI 去重 + M-08 结构拆分（agent.js）+ Playwright e2e + live 契约扩展 + 修复「关于」版本获取失败**
> 性质：**minor**（含结构拆分、真浏览器 e2e、live 契约扩展、输入框 UI 变化）
> 依据：`MingDao-Harness-v0.14.2-代码审计报告.md`、`MingDao-Harness-v0.14.2-输入框UI优化示意.html`；分诊 `docs/PLAN-v0.15.0.md`

---

## 0. 用户直接点名：修复「关于 MingDao Harness」获取不到版本

- **根因**：桌面壳打包态里 `src` 位于 `Resources/src`，`misc.js` 的 `/api/version` 用 `../../../../package.json` 相对解析会落到 `Resources/package.json`（不存在）→ Web「关于」恒显示「版本信息暂不可用」。
- **修复**：`desktop/main.js#startServer` 注入 `process.env.MINGDAO_VERSION = app.getVersion()`；`misc.js` 的 `/api/version` 优先读该环境变量、回退读 package.json。CLI/Web/npm 无该变量时行为不变。
- **回归**：`test/prompt-enhance.js` ⑦ 增「注入 MINGDAO_VERSION 时返回注入版本」断言；变异 `batch141 ①`。

## 1. 审计处置（R-01..R-09 / RR-2..RR-6）

| 编号 | 项 | 状态 |
| --- | --- | --- |
| R-01 | SECURITY.md 支持版本 0.12.x→0.14.x + 签名状态澄清 | ✅ |
| R-02 | docs/CONFIG(.en).md 补 appApi 四字段 | ✅ |
| R-03 / M-08 | 结构拆分（agent.js 一半） | ✅（createAgent 2220→1586、runTurnInner 1707→1347） |
| R-04 | Playwright 真浏览器 e2e（4 旅程 + CI 腿） | ✅ |
| R-05 | live 契约扩展 read_url/title/refusal + LIVE-ACCEPTANCE-0.15.0 | ✅ |
| R-07 | coverage-baseline 元数据刷新 0.14.2/110→0.15.0/112 | ✅ |
| R-08 | npm OIDC/tag 签名：启用步骤写入 RELEASE-POLICY §9 | ✅ 文档（运维待闭环） |
| RR-2 | bwrap 遮蔽 cwd∈~/.mingdao 边界 | ✅（单文件/子目录遮蔽 + 测试 + batch141 ⑥） |
| RR-3 | 跨模式投影 compaction 回归 | ✅（真实 compactConversation + restore 测试） |
| RR-5 | prompt-enhance 记账失败留痕 | ✅ |
| RR-6 | CSP img-src https | ✅（明确口径：外链打开，不放开） |

## 2. 输入框 UI（按示意稿，去重 + 状态反馈）

- **I-01** 删 `#enhanceMeta`（模型·权限同屏两份 → 唯一入口 = 会话设置 chip）✅
- **I-02** 全站停止符号统一「■」✅
- **I-03** 附件选中即插「处理中…」占位（大图 base64 转换期间有反馈）✅
- **I-04** 空输入且无附件时发送键 disabled（生成中除外）✅
- **I-06** 插话成功 toast「已注入当前轮」✅
- **I-10** `#appModePop` role dialog→region（非模态 popover 的 a11y）✅
- 变异 `batch141 ②③④⑤`；视觉门禁已重跑。
- **遗留（留 v0.15.x）**：I-05 窄屏增强图标 + 4000 字计数提示、I-07 附件规则前置、I-08/I-09/I-11 细节。

## 3. M-08 结构拆分（本次完成 agent.js 一半）

- `createAgent` 2220 → **1586** 行、`runTurnInner` 1707 → **1347** 行（`test/structure-limits.js` 基线同步，只降不升）。
- 抽出 `src/agent-tasks.js`（spawnTask/packLlm）、`src/agent-loop.js`（看门狗/工具管线/发送前预告/预算推导/内核 ctx/回合包装层/事件双写/工具可见性）——工厂注入依赖、零 electron/真实网络，行为逐字不变。
- 回归：`test/agent-loop-split.js`（19 项）+ `batch140`（12 条）；15 个既有变异批重锚到新模块（`8b1964f`）。
- **未做（如实）**：app.js（6,116 行）/ viewmodel.js 前端拆分、`tsconfig.full.json` exclude 清空仍留后续。

## 4. Playwright 真浏览器 e2e（R-04）

- 引入 `@playwright/test@1.66.1`，`test/e2e-playwright/` 4 条旅程：① 发送→ask→停止；② 应用模式（搜索）→停止；③ 设置保存 appApi（落盘校验）；④ 增强提示词 应用/撤销。
- CI 新增独立 `playwright-e2e` job（ubuntu，非 macOS；`npx playwright install --with-deps chromium`）。
- 本机用已装 Chrome channel 实跑 4 spec 全绿；标准 chromium 下载被本机 CDN 拦截，需 CI 验证（如实）。

## 5. live 契约扩展（R-05）

- `scripts/live-contract.mjs` 新增 `read_url` / `title` / `refusal` 三项（仍 opt-in、限 10 次真实请求、缺 `--live` 即 SKIP）；`docs/LIVE-ACCEPTANCE-0.15.0.md` 模板。
- `test/live-contract-logic.js` 28 组离线全绿。

## 6. 门禁（本机）

- typecheck 0 / typecheck:strict 0 / doc-lint ✓ / preflight ✓ / smoke ✓ / run-all **126/126** / 视觉门禁 **108/108**
- 变异 **1652 → 1670 条 / 129 批**（`batch140` 12、`batch141` 6；`batch113/132/135` 与 15 个 agent.js 批重锚）——全量 `mutate:shard` 4/4 片全中
- CI 实测 / coverage：待发布时回填。

## 7. 未做 / 未验证（如实）

- app.js / viewmodel.js 前端结构拆分、`tsconfig.full.json` exclude 清空（M-08 仅 agent.js 一半）。
- L-05 注释考古 / 83 个 RELEASE-NOTES 迁移、空 catch 分级留痕（R-06 部分）。
- 真实 macOS Squirrel 应用内升级、Linux+bwrap、macOS 三平台快捷键、UOS/Windows 菜单（RR-1/R-09）。
- 真实 live 契约（read_url/title/refusal 需真 key 实跑）；Playwright CI 标准 chromium 未本机实跑（下载被 CDN 拦）。

## 状态记录

