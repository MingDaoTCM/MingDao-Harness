# v0.16.0 待办（用户 2026-12-31 点名，**未开始 / 本轮不动代码**）

> 来源：用户反馈（2026-12-31）。明确要求「这两点先记住，下个版本一并考虑，暂时不做更新迭代」。
> 状态：**待排期**（本轮仅记录只读排查结论与验收口径；不改 `src/**`、不 bump 版本、不发版）。
> 基线：v0.15.0（已发布/已验证；main `3477e3f`，tag `v0.15.0` → `e1ddbf1`）。

---

## 一、缓存命中率分口径展示 + 子代理共享前缀（对齐 DSH 统计口径）

### 1.1 已核实的事实（只读排查）

- 本机 `~/.mingdao/cache-stats.jsonl`（240 条）按 UI 口径 `hit/(hit+miss)` 合计 **80.3%**（与用户看到的「80% 左右」吻合）。
- 按 `byTool` 是否含 `task` 归因（DeepSeek 主回合，能区分 `byTool` 的 15 条）：
  - 带 `task` 子代理的回合 8 个：**79.9%**；单回合 prompt 总量 8.8M–14.2M（含子代理并入）。
  - 不带 `task` 的回合 7 个：**93.7%**（多步回合 94.1%）；prompt 总量 0.25M–1.66M。
- `src/agent-tasks.js:101` 起：每个子代理使用**全新的 system prompt**（「你是主智能体 MingDao 派出的子代理…」）+ 全新 messages，与主代理前缀完全不同 → 子代理首个请求 0% 命中。
- `src/agent-tasks.js:118-127`：子代理的 `prompt_tokens / prompt_cache_hit_tokens / prompt_cache_miss_tokens` **并入父回合 usage**（v0.4.6 为「子代理完全不计费」所加）。
- 对照 DSH（安装包 `app.asar` 内源码）：
  - `dsh-token-meter` / `dsh-client-ui-chat`：`缓存命中 % = cacheRead / (uncachedInput + cacheRead + cacheWrite)`，StatsPills 按**整个会话日志**汇总，TurnUsagePanel 按本轮汇总。
  - `dsh-subagent/src/child-agent.ts`：子代理是**独立 child session**（带 `parentSession` 元数据）；`SUBAGENT_DELEGATION_CONTEXT` 是 **runtime-context contribution** 而非 system-prompt section（「deployment's system prompt stays uniform across parents and children」）→ 子代理与父共享同一 system prompt + 工具集，首请求可命中父已缓存前缀；子代理用量记在子代理会话，不并入父会话统计。
  - `dsh-agent-loop` 等包 README 的「KV Cache effect」：历史 append-only、运行期提醒追加在已有消息之后、system 分段更新不重写历史、工具 schema 集合/顺序稳定、仅压缩重写历史。
- 主代理自身残余未命中（94% vs 99.5% 的差距来源）：回合首个请求、回合间空闲超过上下文缓存存活期、自动压缩（80% 触发）重写历史、`trimMessages` 超预算时「轻量语义回收」改写早期消息、`routing` 在 `deepseek-v4-pro`/`deepseek-v4-flash` 间切换（缓存按模型隔离）。`schemaTier` 默认关、工具集会话内恒定、system 无日期/模型等易变字段这些已有优化保持。

> 边界：`cache-stats.jsonl` 只有回合级汇总，无法逐请求拆出主代理/子代理各自 token（上面 93.7% vs 79.9% 是按 `byTool` 归因，非逐请求拆分）；DSH 的 99.5% 为用户现场观察值，未在本机复算；「DSH 父会话统计不含子代理会话」由源码/文档结构推断，未运行实测。

### 1.2 待做（下个版本）

1. **子代理共享前缀**：子代理不复用「替换式」全新 system prompt；改为与主代理相同的 system prompt + 工具集，把「子代理职责说明」作为 runtime-context / user 消息追加（等价 DSH 的 `SUBAGENT_DELEGATION_CONTEXT` 做法），使 `task` 首请求能命中主代理已缓存的 system+tools 前缀；`readOnly` 子代理尽量保持工具集与父一致或用附加上下文而非裁剪前缀。
2. **命中率分口径展示**：WebUI 费用徽标/仪表盘与 `mingdao /cost` 分开显示「主代理命中率」与「含子代理总命中率」（或子代理单列）；子代理用量仍并入总账（计费/护栏需要），但**汇总命中率**区分主会话与含子代理口径，与 DSH 的会话级口径对齐。
3. **可选**：增加「本轮/最近一次请求命中率」展示（对应 DSH「本轮用量」）；减少 `trimMessages` 早期消息改写（优先一次性压缩）；routing 尽量会话级粘滞避免中途换模型。
4. 验证：改后以本机 `cache-stats.jsonl` 新数据 + 单测/变异（`test/cache-stability.js`、`test/cache-stats*`）确认主代理命中率不降、含子代理口径明显上升；若同步改 Web 应用模式，注意 `/api/version` 等无关路径不受影响。

---

## 二、图片识别（实测 v0.15.0 仍无法识别）+ 桌面版 DeepSeek API「应用全家桶」全面性核查

### 2.1 已定位线索（只读）

**普通 Agent 模式（非应用模式）**
- `src/web/attachments.js:25`：图片仅在 `visionSupported` 为真时放行，否则返回「当前模型不支持图片输入…」错误。
- `src/models.js:45`：`supportsVision: true` **只在 vision 家族**（名称含 `flash…vision`，如 `deepseek-v4-flash-vision-exp`）；默认 `deepseek-flash` / `deepseek-v4-flash` / `deepseek-v4-pro` 均不支持。
- `src/web/server.js:958`：`buildUserContent(userMessage, body.attachments, visionSupported || body.appMode === true)` → 普通模式下用默认模型发图会被门禁直接拒绝；桌面版默认模型即 `deepseek-flash`（用户 `config.json` 实测 `model: deepseek-flash`，且 `routing` 开：`planner: deepseek-v4-pro` / `executor: deepseek-v4-flash`）。
- 待确认：用户 DeepSeek 账号的模型列表里是否有可用 vision 模型；桌面模型下拉是否把它展示出来并给出一键切换指引。

**应用模式（DeepSeek API 应用全家桶）图片走 Files API（v0.14.0+）**
- **强嫌疑根因（代码级，已确认缺失）**：`src/web/app-mode-run.js:333` 调用 `streamAppChat({...})` 时**没有传 `hasFiles`**；而 `src/deepseek-app.js:646/657` 只有 `hasFiles === true` 才加请求头 `anthropic-beta: files-api-2025-04-14`（`docs/DEEPSEEK-APP-API.md` 明确「引用文件的请求要带 anthropic-beta 头」）。对照 CLI：`src/commands/app.js:830` 有 `hasFiles: attachments.length > 0`。→ Web/桌面应用模式上传了图片、发了 `document(file_id)` 块，但 `/anthropic/v1/messages` 请求缺 beta 头，极可能就是「模型看不到图片」的原因（上传本身走了 `/anthropic/v1/files` 且上传请求自带 beta 头）。
- 其它待真机实测确认（上游行为，不能仅凭代码断言）：
  - DeepSeek 应用接口是否接受图片经 `rich_layout_recognition` 上传后用 `document` 块引用（DS-16 假设：Files 引用只接受 `document`，图片也是）；
  - 上传→引用→识别→DELETE 的完整真机链路（v0.14.0/v0.15.0 发布说明均标注「真实 Files 未线上验证」）；
  - `appApi.fileExpiresSeconds` / `cleanupFiles` 在真机的行为。

### 2.2 桌面版（= WebUI，桌面壳内置同一份 `src/web/server.js`）应用全家桶覆盖核查

| 能力 | CLI | 桌面/Web | 依据 / 缺口 |
| --- | --- | --- | --- |
| 联网搜索 | ✓ `--search` | ✓ | `src/web/app.js:1464-1467` 应用模式开启时 `payload.search=true`；`app-mode-run.js:342` `search: body.search` |
| 深度思考 | ✓ `--think` | ✓（需「思考模式」下拉非 `off`） | `src/web/app.js:1466` `think=(reasoningSel!=='off')`；`app-mode-run.js:341` `thinking: body.think === true` |
| 阅读链接 | ✓ 默认开 | ✓ | `app-mode-run.js:344` `readUrl: appCfg.readUrl !== false`（默认 true） |
| 文件输入 — 图片（Files） | ✓ `--file` | ✓ 代码已实现，**待修 beta 头** | `src/web/app-files.js`、`app-mode-run.js:213+` |
| 文件输入 — 非图片文档（PDF/Word/PPT） | ✓ `--file` → `rich_layout_recognition` | ✗ | Web 附件仅收图片+文本：`src/web/index.html:1515`（accept）、`src/web/app.js:1170-1188`；`purposeForFile` 仅 CLI 用 |
| 安全校验 | ✓ | ✓ | `app-mode-run.js:345` `safetyLevel: appCfg.safetyLevel` |
| 会话标题 | —（矩阵口径） | ✓ | `app-mode-run.js:346` `title: appCfg.title !== false` |
| latest_reminder | ✓ | ✓ | `app-mode-run.js:276-287`（`body.platform` App/Web）；桌面壳 `platform='App'` |
| 语音识别 ASR | ✓ `--asr` | ✗ | `src/web/capability-matrix.js:100-106` 自认 WebUI 缺口；Web 无入口/请求 |
| 语音合成 TTS | ✓ `--tts` | ✗ | `src/web/capability-matrix.js:108-114` 自认 WebUI 缺口；Web 无入口/请求 |
| 拒答处理 | ✓ | ✓ | `app-mode-run.js` 拒答不发 assistant 正文（M-04） |

- 矩阵漂移：`src/web/capability-matrix.js:67`「文件输入（Files）」仍标 `webui: false`（v0.14.0 起 Web 已支持图片 Files，矩阵过时）；`100/108` 的 ASR/TTS `webui: false` 是真实缺口。

### 2.3 待做（下个版本）

1. **修 Web/桌面应用模式图片**：`src/web/app-mode-run.js` 调 `streamAppChat` 时传 `hasFiles: uploadedFileIds.length > 0`（或等价条件）；补 `test/web-app-files.js` 断言请求头含 `anthropic-beta: files-api-2025-04-14`；真机 live 实测：上传 → `document` 引用 → 模型识别 → DELETE（并记录到 `docs/LIVE-ACCEPTANCE-*.md`）。
2. **普通模式图片体验**：明确默认模型是否应切 vision，或在门禁报错里给出可点击/一键切换指引；核对官方模型列表中的 vision 模型名与 `models.js` vision 家族匹配是否覆盖。
3. **应用全家桶补全（桌面/Web）**：
   - ASR/TTS：在 WebUI/桌面提供入口（或由产品明确声明 CLI-only 并同步矩阵/文档）；
   - 非图片文档（PDF/Word/PPT）Files 输入：Web 附件放开并通过 `rich_layout_recognition` 上传引用；
   - 同步 `capability-matrix.js`（文件输入改为部分/已支持，ASR/TTS 按实现结果填）。
4. 验收：上述能力在 `npm run typecheck` + 相关套件 + 真机 live 实测通过；发布说明如实写「未验证边界」。

---

## 三、本轮范围声明

- 本文件仅记录待办与排查线索，**不改 `src/**`、不改 `desktop/**`、不 bump 版本、不发版**；下个版本一并考虑。
