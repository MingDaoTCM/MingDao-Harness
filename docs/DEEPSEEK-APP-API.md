# DeepSeek 应用全家桶 API（v0.8.0）

> 读这篇的人分两类：**用的人**只看 §1/§5，**维护的人**看 §3/§7。
> 实现：`src/deepseek-app.js`（零依赖、可注入 fetch）；回归：`test/deepseek-app.js`、
> `test/app-mode-roundtrip.js`（v0.11.1 往返套件）；变异守卫：`test/mutate/batch90-app-api.mjs`
> 与 `test/mutate/batch99-appmode-roundtrip.mjs`。协议以官方文档与
> [chat-demo 源码](https://github.com/deepseek-ai/chat-demo) 为准，本文不重复抄字段表。

## 1. 能力清单

| 能力 | 开关（Messages 请求） | 客户端要做的 |
| --- | --- | --- |
| 联网搜索 | `tools: [deepseek_web_search]`，`thinking` 关 | 渲染 `server_tool_use` + `web_search_tool_result`，引用用 `citations` |
| 深度思考搜索 | 同上，`thinking` 开 | 同上；多出 `open_page` / `find_in_page` 步骤 |
| 阅读链接 | `tools: [deepseek_read_url]`（默认开） | 保留 `web_fetch_tool_result` 的 `signature`，下一轮原样回传 |
| 文件输入 | 先 `POST /anthropic/v1/files` 拿 `file_id`，请求里放 `document` 块 | 上传时定 `purpose`；引用文件带 `anthropic-beta` 头 |
| 安全校验 | `safety_check: {level:'high'|'low'}` | 处理 `stop_reason: refusal`（换成拒答文案） |
| 会话标题 | `title: {enabled:true}` | 从 `message_delta.delta.title` 取，**不再单独调一次模型** |
| 日期/位置提醒 | `latest_reminder` 文本（见 §4） | 作为 `{role:'latest_reminder'}` **消息**紧贴 user 之前（不是 system 前缀） |
| ASR（语音转文字） | `POST {base}/v1/tools/asr`（multipart） | Bearer 鉴权；取回 `text` |
| TTS（朗读） | `POST {base}/v1/tools/tts`（JSON） | Bearer 鉴权；返回裸 PCM（24kHz 单声道 16-bit 小端） |

端点与鉴权：对话 `POST {base}/anthropic/v1/messages`（`x-api-key`）；文件 `POST {base}/anthropic/v1/files`
（`x-api-key` + beta 头）；语音两个端点用 `Authorization: Bearer`。模型用 `deepseek-flash`；
`supportsAppTools()` 之外的模型**不要**下发这些字段（400）。

文件 `purpose` 三档（官方用「解析两档 + user_data」表述）：

| `purpose` | 模型拿到什么 | 适用 |
| --- | --- | --- |
| `rich_layout_recognition`（默认） | 正文 + 原位置的图表/照片 | 报表、幻灯片、带图手册 |
| `text_recognition` | 仅正文，图全部丢弃 | 合同、论文、扫描文本 |
| `user_data` | 不解析：txt/md/csv/json/源码/XLSX/EPUB 直接转 Markdown | 纯文本与表格、电子书（不按页计费） |

## 2. 为什么是性能改进（可测口径，不编毫秒）

这不是「又接了一个功能」，而是把两次往返压成一次：

- **服务端搜索**：客户端工具循环里，每搜一次都要「模型 → 工具 → **再发一次带全上下文**」；
  应用模式里 `search → open_page → find_in_page → 作答` 全在一次 HTTP 请求内完成。
  可测口径：`test/deepseek-app.js` ⑰ 断言 **一轮深度思考搜索只发 1 次 `fetch`**（`calls === 1`），
  会话越长省下的重发 token 越多。
- **服务端标题**：标题随 `message_delta` 返回，省掉每个会话一次独立的标题补全请求（少 1 次调用）。
- **文件解析**：版面解析在服务端上传阶段完成，客户端不再整包读文本再塞进消息。

上述三条都能用「请求次数 / 重发 token 数」量，不需要秒表；我们不承诺具体延迟数字。

## 3. 协议要点与坑

1. **服务端工具与客户端工具互斥**：同一请求里不能既有 `deepseek_web_search`/`deepseek_read_url`
   又有自定义 `tools`——官方明确 400。所以本路径只服务「纯问答/搜索」；要改文件、跑命令走 Agent。
2. **`tool_choice` 不能指定服务端工具**（400）；设成 `none` 会把工具全关，**包括阅读链接**。
   搜索/阅读由模型自己决定。
3. **`safety_check` 会忽略一批采样参数**。请求同时声明服务端工具、`safety_check: high` 或 `title` 时，
   官方按 Chat Completions 列的忽略表为准：`temperature`、`top_p`、`frequency_penalty`、
   `presence_penalty`、`stop`、`seed`、`n`、`preserve_thinking`、`parallel_tool_calls`。
   另：`max_tokens` 正常生效，但只限**每一步推理**的输出，不是整轮总输出。
4. **`read_link` 的页面正文在 `signature` 里**，`content.source.data` 恒为空串。多轮必须把上一轮
   assistant 块**原样**（含 `kind`、`tool_use_id`、`signature`）回传，页面才会被还原进上下文；
   `signature` 丢了不报错、但页面静默丢失。`url`/`title`/`data` 只用于展示，改了没用。
5. **`stop_reason: refusal` 要替换为拒答文案**：`safety_check` 开启时，连接不会在模型吐完就关，
   服务端还要复审整段输出。已经流出的文本撤不回——收到 refusal 必须移除已显示答案、改显拒答文案。
   `stop_details.explanation` 可能带被拦图片的定位（如 `messages.1.content.0`），可记录但别原样展示。
6. **图片搜索**是 `deepseek_web_search` 的一部分：`kind=image_search`（深度思考搜索中为
   `deep_image_search`），`queries` 为空数组，结果多一个仅供展示的 `image_url`。
7. **深度思考搜索** 的 `kind=deep_search`，`input.action` 有 `search` / `open_page` / `find_in_page`；
   模型通常做最多约 20 次工具调用再作答。这里打开的页面只有 URL/标题/时间，`data` 为空且**没有**
   `signature`——与「读用户给的链接」不是一回事。
8. **流内 `error` 事件**：生成中途失败时 HTTP 仍是 200，流以 `type: "error"` 收尾（可能带 `usage`）。
   不识别就会把半截回答当成功——`streamAppChat` 用 `streamError` 判 `ok:false`，但保留已产出正文。
9. **文件上传顺序与预算（v0.12.6 对齐官方）**：multipart 里 `purpose`（以及可选过期字段
   `expires_after[anchor]` / `expires_after[seconds]`）必须排在 `file` **之前**（官方明确，否则 400）；
   引用文件的对话请求要带 `anthropic-beta: files-api-2025-04-14`。官方限制：**单请求最多 20 个文档**；
   富解析（`rich_layout_recognition` / `text_recognition`）**单文件 ≤100 MiB**；`user_data` 原文件
   **单文件 ≤32 MiB**；**解析后文本合计 ≤8 MiB 由服务端校验**（本地拿不到解析结果，所以 MDH 不再按
   「原文件字节合计 32 MiB」做伪协议闸——例如 33 MiB 的 PDF 官方允许、本地也必须放行）。
   MDH 本地只在读取/上传前判：数量 ≤20、富解析单文件 ≤100 MiB、`user_data` 原文件 ≤32 MiB。
10. **usage 口径**：`message_start.message.usage` 只覆盖第一步推理；最终用量读 `message_delta.usage`
    （含 `server_tool_use` 的次数统计：`web_search_requests` / `tool_search` /
    `web_fetch_requests` / `tool_fetch` / `tool_image_search`；仅任一项 > 0 时出现）。
11. **`max_tokens` 停止原因**：搜索/读链接后上下文耗尽也会是 `max_tokens`，别一概当成「输出太长」。
    v0.14.0（审计 M-01）：MDH 现在默认下发 `max_tokens`（`appApi.maxTokens`，默认保守 8192），
    `streamAppChat` 返回 `truncatedByLength`；Web `done` 帧带 `{status:'capped', truncated:true,
    note:'达到输出上限，回答可能不完整'}`（前端既有 `ev.truncated`/`ev.note` 渲染），CLI 人读模式
    打印 `⚠ 达到输出上限（max_tokens），回答可能不完整。`，`--json` 追加 `truncated:true`。
12. **带 web 工具的回复不能续写**（continue → 400），要重发上一轮请求。
13. **上传文件的生命周期（v0.12.6，审计 H-05；v0.14.0 审计 M-11 起 Web 同样接入）**：官方 Files API 在**不传 `expires_after` 时文件永久保存**。
    MDH 上传默认带 `expires_after[anchor]=created_at` + `expires_after[seconds]=3600`（1 小时；
    可用 `appApi.fileExpiresSeconds` 配置，官方范围 3600–2592000 秒即 1 小时~30 天，非法值回落 3600）。
    对话结束（成功 / 失败 / 拒答 / 中途上传失败）后，对每个已上传 `file_id` 调
    `DELETE {base}/anthropic/v1/files/{file_id}`（带 `anthropic-beta` 与 `x-api-key`）。
    删除失败**不吞**：CLI stderr 必打印、人读模式 stdout 再打一行，告警含 `file_id` 与失败原因（`--json`
    的 stdout 保持纯 JSON，只走 stderr）；Web 发 `banner{warn:true}`（含 `file_id` 与原因，排在
    `done`/`error` 帧之前）并写 srvlog；文件仍留在 DeepSeek 端直到过期，用户可凭 file_id 手动清理。
    `appApi.cleanupFiles=false` 可关闭 DELETE 调用（上传仍默认 1 小时过期，不会变成永久）。
    **Web 图片附件（v0.14.0，审计 M-11）**：Web 应用模式接收图片（与 Agent 视觉模型无关）——服务端把
    `buildUserContent` 产出的 dataURL 逐张 `uploadAppFile`（purpose 按扩展名：图片 =
    `rich_layout_recognition`，与 CLI 同源），本轮 user content 变为 `[{type:'text', text:persistText},
    ...{type:'document', source:{type:'file', file_id}}]`（DS-16：图片也只能用 document 引用）；无图片
    时仍是字符串。落盘 user 一直是 `persistText`（含 `[图片：name]` 占位）→ 下一轮回放是普通字符串，
    不会回灌临时 file_id。上传失败 → `error` 帧 + failed 收尾、不发请求；已上传的照样清理。
    图片走 `rich_layout_recognition`（按页计费、API 不给页数）→ Web 记账 `filePages: null`
    （`costComplete:false`／「未完整计价」）；无图片仍是已知 0。Web 附件入口仍限制单张 ≤5MB、最多 4 张
    （attachments.js），**不套用** `user_data` 的 32 MiB 限制；`checkDocumentsBudget` 作为同一兜底。
    前端可选图片并提示「应用模式：图片经 Files API 上传，默认 1 小时过期，对话结束后自动删除」。
    **假设边界**：以上字段名按官方 Files API 文档（`expires_after[anchor]`/`expires_after[seconds]`）；
    若旧服务端/第三方网关忽略该字段，文件会按官方默认永久保存——本地假 fetch 只能验证我们发送了字段。
14. **重试与超时（v0.14.0，审计 M-02）**：`streamAppChat` 仅在**尚未收到任何 SSE 数据前**对网络错误与
    HTTP 429/502/503/504 做最多 2 次指数退避重试（1s/2s，尊重 `Retry-After` 秒数或 HTTP 日期，上限 60s）；
    流内 `error` 帧不重试（避免重复内容/重复计费）。流空闲超时 `idleTimeoutMs`（默认 60s，每次收到数据重置）
    与总超时 `timeoutMs`（默认 600s）都会 abort 并返回可读错误（`应用接口流空闲超时（N 秒未收到数据）` /
    `应用接口请求超时`）；Web 空闲时先发 `banner` 提示再中止。CLI/Web 都传 `appApi.timeoutMs` /
    `appApi.idleTimeoutMs`。
15. **流式聚合上限（v0.14.0，审计 M-06）**：`MAX_AGG_TEXT_BYTES=8 MiB`（正文/思考 delta + 引用 + 原始块）、
    `MAX_SSE_LINE_BYTES=1 MiB`（单行无换行即中止）、`MAX_BLOCKS=500`（原始内容块数量）。超限返回
    `outcome:'failed'` + 可读错误，并**保留已产出的可读前文**（`out.text`/`rawBlocks` 不丢已收部分）。

响应块到 UI 的映射（详见 [官方 Build a Chatbot](https://api-docs.deepseek.com/guides/build_a_chatbot)）：

| 块 | 渲染 |
| --- | --- |
| `thinking` | 可折叠思考面板 |
| `server_tool_use` + `web_search_tool_result` | 搜索步骤 + 结果卡片（标题/站点/摘要） |
| `server_tool_use` + `web_fetch_tool_result` | 打开/阅读的页面 |
| `text`（带 `citations`） | 正文 + 引用角标 |
| `message_delta.delta.title` | 会话标题 |

## 4. latest_reminder

官方 demo 的格式是**五项逗号分隔**、日期用**本地**时区：

```
2026-11-14,Saturday,浙江杭州,Web,中文
```

`buildLatestReminder({now, weekday, location, channel, language})` 按此产出；缺省渠道 `Web`、语言 `中文`。
日期换成 UTC 会在跨时区时差一天，别改。

**接线方式（v0.11.1，审计 H-4）**：官方形状是 `messages` 里一条**独立消息**
`{"role":"latest_reminder","content":"<date>,<weekday>,<location>,<platform>,<language>"}`，
必须**紧贴**在它所属的 `user` 消息之前（否则 400）；`content` 必须是字符串（否则 422）。
**不要**把这段文本塞进 system——那不是官方约定的位置，也会污染既有系统提示。

- CLI（`mingdao app`）与 WebUI 应用模式都在发请求前用
  `withLatestReminder(buildAppMessages(...), appLatestReminder())` 注入；
- `withLatestReminder` **幂等**：同一文本已在位时不重复插入，文本变化只替换那一条；
- 地点是可选字段：本机没有可靠来源，只从环境变量 `MINGDAO_APP_LOCATION` 读取（可留空），
  绝不按 IP/时区猜城市；日期取**本地**时区；**地点不能含逗号**（五段逗号结构会被破坏，含逗号时
  整段丢弃并在进程内告警一次，v0.14.0 L-03）；
- 历史里旧轮次的 reminder 可以不补回（官方允许，只降低前缀缓存命中）。

## 5. MDH 里怎么用

```bash
mingdao app "问题"                     # 纯问答（默认只开阅读链接）
mingdao app "问题" --search           # 联网搜索（thinking 关）
mingdao app "问题" --think --search   # 深度思考搜索
mingdao app "问题" --file report.pdf  # 文件输入（自动上传 + 引用 file_id）
```

- 配置项 `appApi` **默认关闭**：不开就不把请求发往应用端点，避免悄悄换掉默认链路。
- `appApi` 字段（v0.12.6）：
  - `baseUrl`（默认 `https://api.deepseek.com`）：应用模式端点的**唯一**配置来源（另有显式
    `MINGDAO_APP_BASEURL` 环境变量覆盖，供自托管网关/测试桩）。**全局 `cfg.baseUrl` / `provider` /
    `customModels` 一律不参与**；请求前校验最终 origin 属于允许列表（官方 origin + 显式
    `appApi.baseUrl` / `MINGDAO_APP_BASEURL` 的 origin；只允许 https，本机回环可 http），否则
    fail-closed（可读错误、零请求）——防止 DeepSeek Key 被发往其他服务商 baseUrl。
  - `cleanupFiles`（默认 `true`）：对话结束后是否删除本次上传的 Files。
  - `fileExpiresSeconds`（默认 `3600`）：上传文件过期秒数（3600–2592000；0/负值/非法值回落 3600）。
  - `maxTokens`（默认 `8192`，上限 131072）：应用请求下发的 `max_tokens`（v0.14.0 M-01；非法/0/负值回落 8192）。
  - `maxTurns`（默认 `8`，1–50 整数；非法回落 8）：应用模式只带最近 N 轮对话（v0.14.0 M-11）；发生
    裁剪时 Web 发 `banner`「应用模式仅带最近 N 轮对话」，不再静默截断。
  - `timeoutMs`（默认 `600000`）：应用请求总超时毫秒（v0.14.0 M-02；非法/0/负值回落默认）。
  - `idleTimeoutMs`（默认 `60000`）：流空闲超时毫秒（v0.14.0 M-02；每次收到数据重置；非法/0/负值回落默认）。
  - 既有字段：`enabled`（默认 false）、`model`、`search`、`readUrl`、`thinking`、`safetyLevel`、`title`。
  - `baseUrl` 是 API **根**，不得带 query（`?…`）或 hash（`#…`）——`checkAppEndpointUrl` 直接拒绝并
    fail-closed（v0.14.0 L-03）。
- **分工**：需要工具/改文件/多步操作的走 **Agent 工具循环**；纯问答、搜索、读链接、文件问答走
  **app 模式**。原因是 §3.1 的互斥——两者不可能塞进同一个请求。
- **Web 设置（v0.14.0，审计 M-11）**：设置 ›「运行与权限」的「应用模式」分组可配 `safetyLevel`
  （high/low/off 含风险说明）、`maxTokens`、`fileExpiresSeconds`（3600–2592000）、`cleanupFiles`
  开关、`maxTurns`（1–50），并只读展示实际模型（deepseek-flash）与**实际数据接收方 origin**
  （来自 `resolveAppEndpoint`，尊重 `appApi.baseUrl` / `MINGDAO_APP_BASEURL`；官方名单精确比较，
  `evil.api.deepseek.com` 之类子域显示为自定义端点）。`POST /api/config` 接受 `appApi` 子对象：
  逐字段校验（非法 400、不写盘、不改内存），写入 draft → persist 成功后才 commit；`/api/state`
  暴露 `appApi`（有效配置 + `recipientOrigin`/`recipientOfficial`/`recipientError`）。旧的
  `appApiEnabled` 仍兼容；同时给出时 `appApi.enabled` 为准。

## 6. 费用

官方按「次/页/时长/字符」分别计费。**价格会变，以官方为准；MDH 的单价表是未核实的快照**：

- **服务端搜索 / 抓取**：调用模型时由服务端触发（`usage.server_tool_use`）——自北京时间
  **2026-11-18 12:00** 起**不再按次计费**（工具结果拼进上下文，按模型 token 计费）。
  `usage.server_tool_use = { web_search_requests, tool_search, web_fetch_requests, tool_fetch,
  tool_image_search }`（仅任一项 > 0 时返回；`web_search_requests` 是尝试次数、含失败/超限，累计值，
  流式取最后 `message_delta.usage`）。**独立** Search / Fetch API 才按 ¥5 / 1000 次成功请求计费
  （本应用的 app 模式不走那两个接口）。
- 文件：上传解析成功时**按页**计费（¥1.5 / 1000 页）；`user_data` 类（纯文本/表格/电子书）上传
  不收费；**页数 API 不返回** → `filePages` 只能记 `null`（未完整计价），不猜。
- 安全复审消耗的 token 计入 output，并在 `usage.output_tokens_details.safety_tokens` 单列；
  输入被拦（400）时输入 token 仍按缓存命中价计费。
- ASR 按音频时长计费：**按秒、不足 1 秒算 1 秒**（响应 `duration_ms` →
  `asrSeconds=ceil(ms/1000)`；`transcribeAudio()` 返回 `durationMs` / `duration_ms`）。
  ASR 的 WAV 采样率只支持 8000/16000/22050/24000/32000/44100/48000 Hz，声道 1 或 2
  （立体声只识别左声道）；超限由 MDH 本地拒绝、零网络。
- TTS 按**计费字符**计费：**汉字 2、其它 1**（按 Unicode 码点；`ttsBilledChars()`），单请求最多
  10000 计费字符，请求体 ≤64 KiB。`synthesizeSpeech()` 返回 `billedChars`。

官方入口：[Web Tools](https://api-docs.deepseek.com/guides/web_tools)、
[File Parsing](https://api-docs.deepseek.com/guides/document_parsing)、
[ASR](https://api-docs.deepseek.com/guides/asr)、[TTS](https://api-docs.deepseek.com/guides/tts)、
[模型 & 价格](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)。

### 6.1 成本口径：AppCostBreakdown（v0.13.0，审计 H-03）

`src/pricing.js#TOOL_PRICES` 是唯一单价表——**官方文档日 2026-12-16 / 未核实**（文档访问
2026-12-26；来源 `https://api-docs.deepseek.com/zh-cn/quick_start/pricing/`）：

| 项 | 字段 | 单价 | 备注 |
| --- | --- | --- | --- |
| 服务端搜索 | `webSearchPer1k` | 0 元/千次 | 2026-11-18 起仅 token 内计费；独立 Search API 才 ¥5/千次 |
| 服务端抓取 | `webFetchPer1k` | 0 元/千次 | 同上；独立 Fetch API 才 ¥5/千次 |
| 文件解析 / OCR | `filePagePer1k` | ¥1.5/千页 | `user_data` 不计；页数 API 不给 → `filePages:null` |
| ASR | `asrPerSecond` | ¥0.78/小时（刊例；限时 5 折 ¥0.39） | 按秒，不足 1 秒进 1 |
| TTS | `ttsPer1kBilledChar` | ¥0.3/千计费字符（= ¥3/万；限时 5 折 ¥1.5/万） | 汉字 2、其它 1 |

**全部标 `pricesVerified:false`（文档口径、未核实）**；不是已与真实账单核对的金额。
`TOOL_PRICES = { asOf:'2026-12-16', verified:false, currency:'CNY', source, webSearchPer1k,
webFetchPer1k, filePagePer1k, asrPerSecond, ttsPer1kBilledChar }`。

每次应用调用写进 `cache-stats.jsonl` 的记录新增 `entry.costBreakdown`
（`buildAppCostBreakdown`）：

- `tokens`: `{ applicable, input, output, cacheRead, cacheWrite, cost }`
- `webSearchRequests` / `webFetchRequests`：来自 `usage.server_tool_use`（缺失时事件侧
  `serverToolUse` 计数兜底；完整 usage 但 `server_tool_use` 缺席 = 官方语义「0 次」；用量整段
  缺失且无事件计数 = `null` 未知）
- `filePages`（`null` = 未知）、`asrSeconds`、`ttsBilledChars`
- `amounts`: `{ tokens, webSearch, webFetch, filePages, asr, tts }`，每项 `number|null`
- `total`：**全部有价**时 = 各项之和；任何一项未知 → `null`（**绝不写 0 冒充免费**）
- `complete` / `missing[]` / `usageUnknown` / `currency:'CNY'` / `pricedAt:'2026-12-16'` /
  `pricesVerified:false` / `source`
- `entry.costComplete`：`breakdown.complete === true` 才写 `true`（旧记录/无明细无此字段）
- `costBreakdown()` 汇总新增 `incompleteCostCount` / `todayIncompleteCostCount`（只加可见计数，
  **不改金额算法口径**）
- **`entry.cost` 的既有口径不变**：应用对话仍按 token 价（缓存命中口径同 `estimateCost`）；
  ASR/TTS 这类「tokens 不适用」（`tokens.applicable:false`）的记录，
  `entry.cost = breakdown.complete ? breakdown.total : null`。缺 usage 沿用 v0.12.6：
  `usageUnknown:true` + `cost:null`（未知 ≠ 0）。
- `appUsageRecord(usage, requestStartAt, extra?)`：Web（`web/app-mode-run.js`）与 CLI
  （`commands/app.js`）共用；`extra = { model, date, serverToolUse, filePages, asrSeconds,
  ttsBilledChars, tokenUsageApplicable, prices }`。Web 成功回合的 `done` 帧额外带
  `costBreakdown` / `costComplete`（本轮明细）。

### 6.2 CLI 长生成：阶段 / 有界缓冲 / 取消（v0.13.0，审计 MDH-M-004）

- **阶段**：`连接中 → 生成中（已收 N 字符 · X.Xs；安全复审完成后显示）→ 安全复审中 → 完成 /
  失败 / 已拒答 / 已取消`。只在 **TTY 且非 `--json`** 时写 **stderr**；非 TTY / `--json` 完全不发
  阶段行（stdout 保持纯净、`--json` 可解析）。`生成中` 首帧立即，之后最多 1 秒一行。
- **有界缓冲**：默认上限 **4 MiB（UTF-8）**（`APP_STREAM_BUFFER_MAX_BYTES`；
  `MINGDAO_APP_STREAM_BUFFER_BYTES` 或测试注入 `bufferMaxBytes` 可覆盖）。超限丢弃**最早**的
  已缓冲 delta 并置 `truncatedByBuffer`；最终输出先提示「⚠ 内容过长：前部已省略（N 字节，缓冲
  上限 M 字节），以下为末尾内容。」再输出保留的尾部。`--json` 不走 delta 缓冲（`text` 来自聚合
  结果），不受该上限影响。
- **取消**：`SIGINT`（Ctrl+C）或外部 `AbortSignal` → abort 传给 `streamAppChat` 的 signal、丢弃
  未通过安全复审的缓冲正文、提示「已取消」、退出码 **130**；最多等 800ms 让传输层落地，保证
  **<1s 返回**（`overrides.cancelGraceMs` 可调）；`--json` 输出 `{ok:false, outcome:"cancelled"}`
  （不含正文）；SIGINT 监听器用完即摘。
- **拒答**：仍整体撤回——即使缓冲已截断也不输出任何被撤正文 / 截断提示，只打固定拒答文案。
- 已知边界：`--json` 的完整 `text` 由 `streamAppChat` 聚合（无 delta 缓冲）；文件页数 API 不返回
  → 富解析文件 `filePages:null` → `complete:false`（显示「未完整计价」）；价格未核实。

### 6.3 应用模式回合生命周期（v0.14.0，审计 H-01/M-01/M-02/M-03/M-04/M-06）

- **停止生成（H-01）**：Web 应用模式在创建 `appAbort` 后立即注册 `entry.abortHandler`，`/api/abort`
  能真正中止上游（返回 `stopped:1`）；中止按取消收尾：`entry.status='aborted'`、发
  `done{ok:false, aborted:true, status:'aborted', note:'已停止本轮生成。'}`、**不发 error 帧、不写
  assistant**；已入账 usage 仍保留。`res.on('close')` 断连兜底保留。
- **已停止/失败不丢问题（M-04）**：`runAppModeChat` 在调用 `streamAppChat` **之前**用
  `withSessionLock` 把 user 消息落盘；成功只追加 assistant；失败/拒答/停止保留 user、不写被撤正文
  （与 Agent 路径一致，刷新后可编辑重发）。
- **流内 error 用量（M-03）**：`error` 帧的 usage 与 `message_start` 的 input/cache 浅合并
  （不再整对象覆盖），已计费调用不再被记成「用量未知」。
- **重试/超时/聚合上限**：见 §3.14、§3.15；ASR 失败**不写成本记录**（与 TTS 一致，v0.14.0 L-02）。
- **Web Files 图片（v0.14.0 M-11）**：上传/引用/清理生命周期见 §3.13；上传阶段被停止同样走
  `entry.status='aborted'` + `done.aborted`（不误报上传失败）；`maxTurns` 裁剪 banner 在请求前发出。

## 7. 合规

- **对外提供服务必须开 `safety_check: {level:'high'}`**。它只提供基础风控，不替代你的主体责任：
  内容安全审核、大模型登记（备案）、AI 生成内容标识等义务由服务提供方**自行承担**。
- 拒答是正常返回路径，不是异常：UI 必须能替换答案（§3.5），日志里不要只记「空回答」。
- 用户上传的文件/语音可能含个人信息：MDH 侧不做长期留存（上传后仅引用 `file_id`）；上传默认设
  1 小时过期（`expires_after`）并在对话结束后尝试 `DELETE`。**DeepSeek 端在未传过期字段时默认永久保存**；
  删除失败时文件会保留到过期（默认最长 1 小时，按 `appApi.fileExpiresSeconds`），告警会打印 file_id。
  你仍要在隐私政策里说明会转交 DeepSeek 服务端解析及保留时长。

## 8. 维护者清单

- 改 `src/deepseek-app.js` 后必须跑：`node test/deepseek-app.js` → `node test/mutate/batch90-app-api.mjs`
  → `node scripts/preflight.mjs` → `node scripts/doc-lint.mjs`。
- v0.12.6 新增回归：`node test/app-endpoint-binding.js`（H-03 端点绑定，CLI/Web/appChat）、
  `node test/app-security-lifecycle.js`（H-02 envKey/回退、H-05 文件生命周期、M-01 配置事务）、
  `node test/deepseek-app-contract.js` 的 DS-26/26b/28（预算）与 DS-29~32（TTS 计费字符 / ASR 白名单）；
  变异 `node test/mutate/batch111-app-security-protocol.mjs`（27 条）。改 `app-protocol.js` /
  `commands/app.js` / `web/routes/domains/config.js` 的相应锚点时同步 batch111（以及 batch91 的 user_data 锚点）。
- 改协议形状（请求字段/块类型）时，`batch90` 的 `from` 锚点要同步更新，否则批次会报「变异点未找到」。
- v0.13.0 新增：`node test/app-cost-breakdown.js`（H-03：TOOL_PRICES / breakdown / 工具次数 / 文件页 /
  ASR duration_ms / TTS billedChars / Web+CLI 对拍 / 缓存口径 / 向后兼容，14 项）、
  `node test/cli-app-buffer.js`（MDH-M-004：有界缓冲 / 阶段 / SIGINT 取消 / 拒答不泄漏，14 项）；
  变异 `node test/mutate/batch115-cost-cli.mjs`（28 条）。改 `pricing.js` / `app-protocol.js` /
  `commands/app.js` / `web/app-mode-run.js` / `cachestats.js` 的成本/缓冲锚点时同步更新该批次。
- v0.14.0 新增：`node test/app-mode-abort.js`（H-01：真实 HTTP + 慢 SSE + `/api/abort` 集成：stopped:1 /
  上游中止 / 1s 收尾 / 任务表 / 下一轮可发）、`node test/app-mode-lifecycle.js`（M-01/M-02/M-03/M-04/M-06/
  L-02/L-03 生命周期与协议边界）；变异 `node test/mutate/batch131-appmode-lifecycle.mjs`。
  `node test/web-app-files.js`（M-11：Web Files 图片上传/引用/清理/记账/maxTurns/接收方 origin +
  设置面板与 `/api/config` appApi 子字段）；变异 `node test/mutate/batch137-web-files-settings.mjs`。
  改 `web/app-files.js` / `web/app-mode-run.js` / `web/app-mode.js` / `web/viewmodel.js` /
  `web/routes/domains/config.js` / `web/app.js` / `web/index.html` 的对应锚点时同步 batch137；
  图片/清理/接收方口径改动同步 batch99/115/119/128 的旧锚点。
- 已知未覆盖：ASR 的 `Bearer` 头没有独立断言（改坏不会被现有测试抓到），见 `batch90` 注释。
- 多轮回放（v0.11.1 已修）：`applyAppEvent` 额外产出 `out.rawBlocks`——`content_block_start` 的
  **原始协议块深拷贝**（`server_tool_use` / `web_*_tool_result` / `thinking` / `text`，含
  `id`/`tool_use_id`/`kind`/`signature`/未知字段），`content_block_delta` 按 `index` 回填
  `text`/`thinking`/`signature`；Web 成功回合落盘 `content: rawBlocks`（无原始块才退回纯文本）。
  `out.blocks/searches/fetches` 仍是 UI 口径（`tool_use`/`fetch_result`），**不要**拿它们回传。
- 历史会话展示（v0.12.6 起）：应用模式落盘的是协议块数组，WebUI 重新打开历史会话时由
  `src/web/app-projection.js` 投影为展示/索引文本，**原始块仍原样保留在磁盘**（多轮回传真源）。

## 9. v0.16.0（U-IMG）：图片识别修复 / Web 文档输入 / vision 指引 / 能力矩阵同步

### 9.1 Web/桌面应用模式图片：补传 `hasFiles`（v0.15.0 实测无法识别图片的根因）

- **根因**：`src/web/app-mode-run.js` 调 `streamAppChat` 时未传 `hasFiles`；`src/deepseek-app.js`
  只有 `hasFiles === true` 才在 `/anthropic/v1/messages` 请求头加
  `anthropic-beta: files-api-2025-04-14`。CLI（`src/commands/app.js`）早已传
  `hasFiles: attachments.length > 0`，Web/桌面漏了 → 即使图片已经上传为 Files 并拼进
  `document(file)` 块，消息请求仍缺 beta 头（服务端不按 Files/富解析处理）。
- **修复**：`runAppModeChat` 现在传 `hasFiles: uploadedFileIds.length > 0 || documentBlocks.length > 0`
  （本轮确实上传/引用了文件才带；无附件时请求头与旧版逐字节一致，不凭空多出 beta 头）。
  图片与文档共用同一开关，文档稍后上传但 `documentBlocks` 非空时也带。
- **回归断言**：`test/web-app-files.js` 捕获 `/anthropic/v1/messages` 请求头——
  带图片/文档/混合附件时必须为 `files-api-2025-04-14`；无附件（含纯文本附件、第二轮无图）必须
  不带 `anthropic-beta`。`test/mutate/batch146-app-suite.mjs` ①②③ 反证（去掉/常开/只看图片）。
- **未线上验证边界**：本仓库环境无真实 DeepSeek 账号调用；以上只用假 fetch 断言「我们发出了
  该请求头与 document 块」，**未**实跑官方端点确认 Files 上传 → 识别 → 删除全链路。

### 9.2 普通 Agent 模式图片：可操作的 vision 指引

- `src/web/attachments.js#visionUnsupportedError(visionModels)` 重写拒绝文案：保留
  「当前模型不支持图片输入」与 `customModels` / `supportsVision` 关键词；给出四条路径——
  ① 切换到 vision 模型（官方 `/v1/models` 里名字带 vision 的模型，以账号实际返回为准）；
  ② `config.customModels.<模型名>.vision = true`；③ 自定义 Provider 导出的 `supportsVision = true`；
  ④ 开启应用模式（🔍）——应用模式图片走 Files API，不依赖 Agent 模型是否支持视觉。
- `src/web/server.js#attachmentErrorWithVisionHint` 在图片被拒时用
  `availableModels(cfg, modelName)` + `resolveVisionSupport` 从当前账号模型列表里挑出**真实**
  可用的 vision 模型名拼进错误（列表为空/模型发现失败时退回通用指引，不硬编码「当前可用」）。
- `src/models.js` vision 家族正则放宽为 flash/pro 前缀可选（覆盖 `deepseek-v4-flash-vision-exp`、
  `DeepSeek-V4.1-Flash-Vision 1017`，以及可能的 `DeepSeek-V4.1-Vision 1017` /
  `deepseek-v4-vision` / `DeepSeek-V4.1-Pro-Vision 1017`）；普通 flash/pro 不会被误判。
- 回归：`test/web-app-files.js` ①b；变异 batch146 ㉒㉓㉔；既有 smoke §29/§111/§146 仍绿。

### 9.3 Web 应用模式非图片文档（PDF/Word/PPT → `rich_layout_recognition`）

- **入口**：`#fileInput accept` 增加 `.pdf,.doc,.docx,.ppt,.pptx`；前端读取为 base64 dataURL
  （`type:'document'`）。未开启应用模式时选择文档、或带着文档发送时给出明确提示并保留输入
  （不静默丢、不发请求）。
- **链路**：`buildUserContent` 校验扩展名/大小并生成 `[文档：name]` 落盘占位与 `built.documents` →
  `app-mode-run` 用 `appModeDocumentPlan` 逐份 `uploadAppFile`（purpose 与 CLI 同一张
  `purposeForFile` 表 → `rich_layout_recognition`；MIME 取 `MIME_BY_EXT`）→ 本轮 user content 为
  `[{type:'text',text:persistText}, ...document(file_id)]`（图片在前、文档在后，按上传顺序）→
  成功/失败/拒答/中止统一 `cleanupUploads` DELETE；`filePages` 仍为 `null`（未知页数 → 未完整计价）。
  落盘 user 始终是 `persistText` 字符串（含 `[文档：name]`），历史回放不灌临时 file_id。
- **普通 Agent 模式**：`documentAppModeGate` 明确拒绝非图片文档（提示开启应用模式或改用
  `mingdao app --file`）；**文本附件行为不变**。
- **Web 传输上限（如实边界）**：`/api/chat` 请求体上限 40MB（JSON，附件以 base64 随消息发送），
  因此 Web 入口限制**单文档 ≤20MB、全部附件 dataURL 合计 ≤36MB**；超出时错误文案指路 CLI
  `--file`（富解析单文件协议上限仍为 100 MiB）。这是 Web 传输口径，不是官方协议上限。
- **失败/边界**：文档上传失败 → `error` 帧点名「文档上传失败（name）：原因」+ failed 收尾、不发
  请求、已上传的（含同轮图片）清理；文档计划被拒绝（格式/大小/预算）→ 不上传、不发请求；
  `checkDocumentsBudget` 仍为同一兜底（20 个/100 MiB 上限，与 CLI 同源）。
- 回归：`test/web-app-files.js` ①b/②（文档、混合、失败、计划拒绝）；变异 batch146 ④–⑲㉑。

### 9.4 能力矩阵最终口径（`src/web/capability-matrix.js`）

- 「文件输入（Files）」：`cli:true, webui:true`。note 写明 CLI `--file` 富解析单文件 ≤100 MiB、
  Web 应用模式图片 + PDF/Word/PPT 经 Files API 自动清理、Web 输入单文档 ≤20MB/总 base64 ≤36MB；
  `webuiEvidence` 指向 `src/web/app-mode-run.js` 的 `hasFiles: uploadedFileIds.length > 0 || documentBlocks.length > 0`、
  `appModeDocumentPlan`、`appDocumentBlock`（走 `test/capability-matrix.js` 的真实 token 复核）。
- 「语音识别 ASR」「语音合成 TTS」：本轮**仍只 CLI**（`webui:false`，`webuiGap` 保留），note 改为
  「CLI-only（WebUI 未接，v0.16.0 如实保留）」；四态矩阵 `CAPABILITY_VERIFY_ROWS` 仍沿用 9 行同源。
- 未做（遗留项）：Web ASR/TTS 入口（审计 C-2，见 §8 与发布说明「未做」清单）；Web 文档未线上实跑。

### 9.5 维护者清单（v0.16.0 新增）

- 新测试断言并入 `test/web-app-files.js`（不新增套件；仍在 `test/run-all.mjs` 既有条目内）。
- 新变异批 `test/mutate/batch146-app-suite.mjs`（30 条，覆盖 hasFiles/文档生命周期/文档校验/vision
  指引与家族正则/能力矩阵/前端 accept）。`batch104-uiv2-capability.mjs` ① 的 TTS 行锚点随 note 文案
  同步；`batch137` ③ 的 MIME 锚点仍唯一（文档计划改为复用 `decoded.mime`，不复制 `MIME_BY_EXT` 查表行）。
- 改 `web/app-mode-run.js` / `web/app-files.js` / `web/attachments.js` / `web/capability-matrix.js` /
  `models.js` / `web/index.html` / `web/app.js` 的对应锚点时，同步 batch146（以及 batch137/128/104/119）。
