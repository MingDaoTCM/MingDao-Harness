# 配置详解（~/.mingdao/config.json）

配置文件**不含任何密钥**，团队内可安全共享、可提交仓库。API Key 一律存独立凭证库
`~/.mingdao/credentials.json`（权限 600），解析优先级：**环境变量 > 凭证库 > 配置字段**。

## 基本字段

```json
{
  "provider": "deepseek",
  "model": "deepseek-v4-flash",
  "baseUrl": "https://api.deepseek.com/v1",
  "permission": "ask",
  "sandbox": "off",
  "contextBudget": 128000
}
```

| 字段 | 说明 |
| --- | --- |
| `provider` | `deepseek` / `openai` / `qwen` / `glm` / `moonshot` / `custom` / 自定义 Provider 模块名 |
| `model` | 模型名（预设见 `src/models.js`；自定义端点可任意命名） |
| `baseUrl` | OpenAI 兼容 API 地址（可覆盖内置服务商默认值） |
| `permission` | `ask`（默认）/ `auto` / `readonly`，或规则对象（见下） |
| `sandbox` | `off` / `readonly` / `safe`（Linux + bubblewrap；其余平台自动降级） |
| `contextBudget` | 期望的上下文预算 tokens；实际预算按模型窗口自动收紧（见「本地模型自适应」） |

可选字段：`temperature`、`maxOutputTokens`、`includeUsage`（流式请求 usage 统计，个别网关不支持
`stream_options` 时设 `false`）、`autoTitle`（自动生成会话标题，默认开）、`notify`（任务桌面通知，默认开）、
`autoCompact`（上下文自动压缩，默认开，见下）、`audit`（工具调用审计，默认开，见下）、
`eventLog`（会话事件日志双写，默认开，见下）、`eventSource`（会话读取真源，`events`（默认）/
`messages`，见下——**默认已翻到事件源**；出问题可设环境变量 `MINGDAO_EVENT_SOURCE=messages`
一键回退，不必改配置。**风险一句话**：`events` 用事件日志派生消息，与消息文件对拍不一致时
warn 并回退到消息数组；旧格式日志/无侧车/读失败静默回退消息数组）。

### WebUI 设置项的「默认值」列（只读，不落盘）

设置面板每个可改项显示 **默认 / 当前 / 影响** 三列。默认值来自 `src/config.js` 的内置默认表，
`GET /api/state` 以**只读字段 `defaults`** 透出（不接受写入，也不参与任何判定）：

```json
"defaults": {
  "permission": "ask", "sandbox": "off", "routing": false,
  "contextBudget": 128000, "timeout": { "firstTokenMs": null, "streamIdleMs": null, "totalMs": null },
  "autostart": false, "notify": true, "reasoningEffort": "high",
  "theme": "system", "language": "auto"
}
```

- `timeout.*` 为 `null` 表示**按模型自适应**（与「留空」同义）。
- `theme` / `language` 是浏览器侧偏好：`theme` 落 `mingdao-theme`、`language` 落 `mingdao-lang`；
  `language: "auto"` 表示跟随 `navigator.language`。
- 「影响」一句话写在前端映射表（`src/web/app.js` 的 `SETTING_IMPACT`，英文文案在
  `src/web/i18n.js` 的 `impact.*`），说明「改了会怎样」，例如改小 `contextBudget` 会减少可容纳历史、
  长任务更易触发压缩。

## 应用全家桶（`appApi`，v0.12.6）

`appApi` 控制 DeepSeek 应用模式（`mingdao app` 与 WebUI 的应用模式开关）。**默认关闭**：不开就不把
请求发往应用端点。缺省不落盘（不配置时既有配置文件字节不变）；非法值按字段回落到安全默认，不抛错。

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `false` | 硬总开关；只认字面量 `true`（`"true"`/`1` 不算） |
| `model` | `deepseek-flash` | 应用模式模型；不支持应用工具的模型回落 `deepseek-flash` |
| `search` | `false` | 联网搜索 |
| `readUrl` | `true` | 读取链接 |
| `thinking` | `false` | 深度思考 |
| `safetyLevel` | `high` | `high` / `low` / `off`，其余（含拼错/大小写不符）回落 `high` |
| `title` | `true` | 自动生成会话标题 |
| `baseUrl` | `https://api.deepseek.com` | 应用模式端点的**唯一**配置来源（显式 `MINGDAO_APP_BASEURL` 环境变量可覆盖，供自托管网关/测试桩）；全局 `baseUrl`/`provider`/`customModels` 不参与；只允许 https，本机回环可 http，否则 fail-closed |
| `cleanupFiles` | `true` | 对话结束（成功/失败/拒答）后是否 `DELETE` 本次上传的 Files；显式 `false` 可保留 |
| `fileExpiresSeconds` | `3600` | 上传文件过期秒数；合法范围 3600–2592000（1 小时~30 天），非法值回落 3600 |
| `maxTokens` | `8192` | 应用请求最大输出 token（`max_tokens`）；只接受正整数（上限 131072），缺省/0/负值/非数字回落 8192 |
| `timeoutMs` | `600000` | 应用请求**总超时**毫秒（默认 10 分钟）；只接受正整数，非法值回落 600000 |
| `idleTimeoutMs` | `60000` | 应用请求**流空闲超时**毫秒（默认 60 秒）；只接受正整数，非法值回落 60000 |
| `maxTurns` | `8` | 应用模式历史片段保留轮数（Web `buildAppMessages` 只带最近 N 轮）；只接受 1–50 整数，非法值回落 8 |

```json
"appApi": { "enabled": true, "model": "deepseek-flash", "search": true, "baseUrl": "https://api.deepseek.com" }
```

完整协议与费用口径见 [DEEPSEEK-APP-API.md](DEEPSEEK-APP-API.md)。

## 工具调用审计（P3-5）

每个工具调用（含被拒/被钩子阻止/参数解析失败）自动落 `~/.mingdao/audit.jsonl`（600 权限）：
时间、会话、模型、工具名、参数（`sk-` 系 Key 自动脱敏）、执行结果/退出码/超时/耗时/输出大小、
拒绝原因。查看：`mingdao audit [数量]`（默认 20 条）或会话内 `/audit`；`"audit": false` 关闭。
超过 **4 MB**（约 2 万行，按平均 200 字节/条估算）触发轮转，保留最近 **10000 行**。
判据是**字节数**而不是行数（`src/audit.js`：进程内行计数对 CLI 会话永远不触发）；工具参数很长时
实际保留的行数会明显少于 2 万行。

## 技能完整性（P3-3）

registry 技能安装时逐文件校验索引声明的 `sha256`（不符即拒绝安装）；安装后在
`.mingdao-source.json` 记录目录指纹，加载时校验——被本地篡改的技能**拒绝加载**并在
`mingdao skill` 列表 / WebUI 技能面板中警示。确认是自己改的：`mingdao skill trust <名称>`
重新记录指纹；否则卸载重装。

## 上下文自动压缩（auto-compaction）

长会话超出 `contextBudget`、静默裁剪即将丢弃早期段落时（被裁段落 ≥3 条且 ≥2000 tokens），
MingDao 先用 executor 模型（路由关闭时为当前模型）把被裁段落压成 ≤500 字摘要，以单条 user
消息注入，替代「失忆」；压缩后会话文件同步重写为压缩形态，不会每轮重复压缩。摘要失败自动
回退普通裁剪，绝不阻塞会话。设置 `"autoCompact": false` 可关闭（回到纯静默裁剪）。

触发线（滞回缓冲）：默认达到预算 **80%** 即提前压缩、压到约 60%——避免在预算线附近反复
裁剪/压缩导致缓存前缀频繁失效（每次失效 = 该轮 prompt 全额按未命中计费）。可用
`"compactTrigger": 0.9` 调整触发线（0–1 之间的小数；**超出 0–1 会被夹到边界并告警**——
此前只夹下限，配成 >1 会让自动压缩永不触发）。

## 会话检索索引（P3-2）

`mingdao sessions search <关键词>` 与 WebUI 历史会话搜索走增量词表索引
（`~/.mingdao/sessions-index/` 分片目录，v0.2.8 起按会话名 sha1 前 2 位分 256 片）：
中文按 bigram+单字、英文按词，多词 AND 匹配；只有内容变化（mtime/size）的会话才重新
分词，删除的会话自动清出索引。索引目录可随时删除（下次搜索自动重建）。

## 会话事件日志（v0.7.0 §1.1）

每个会话在消息文件旁多一条 append-only 的事件流 `<session>.events.ndjson`（0600，与
`<session>.jsonl` 同级）：每条 `{seq,time,type,data}`，seq 单调、是 turn/step/tool/message
之间的唯一关联键。当前 13 类事件：`session.start` / `turn.start` / `turn.end` / `step.start` /
`step.end` / `tool.start` / `tool.end` / `message.append` / `usage` / `compact` /
`messages.replace` / `interrupt` / `checkpoint`。

- **双写、旁路**：`appendMessages()` 在会话消息落盘**之后**追加 `message.append`；
  `rewriteSession()`（压缩 / `--resume` / `/clear` / CLI 全量重写）在会话文件**写盘成功之后**
  追加 `messages.replace`（`data={messages,reason}`，reason 为 `compact` / `resume` / `rewrite`）——
  语义是「把当前派生窗口整体替换为 data.messages」，append-only、不删旧行。agent 在
  turn/step/工具/用量/压缩/中断边界追加结构事件。事件日志写失败只 warn，**不影响会话写入**，
  也不改变 `loadSession()` / `rewriteSession()` 的返回值。
- **确定性重放**：`replayToMessages(events)` 由事件流派生消息数组（`compact` 与
  `messages.replace` 重置基线、`interrupt` 补 tool 占位），已对拍单轮 / 工具调用 / 压缩 /
  resume / 空会话 / `tool_calls` 等场景与消息数组 deepEqual。
- **回滚开关**：`"eventLog": false`（默认开）或环境变量 `MINGDAO_EVENT_LOG=0`。关闭后**完全**
  停止事件写入（含 `message.append` 与 `messages.replace` 双写），会话文件照常写入。
- **读取真源（默认 `events`）**：`"eventSource": "events"`（默认）时 `loadSession()` 用事件日志
  重放派生消息；只有 `session.start.data.format >= 2` **且**与 `.jsonl` 消息数组逐条对拍一致才
  采用。日志缺失 / 格式戳缺失或过旧 / 读失败 → **静默**回退消息数组（旧会话常态，不刷 warn）；
  对拍不一致 → warn 一行（含文件与首个差异位置：`第 N 条`）并回退。返回值形状不变。
  显式写 `"eventSource": "messages"` 时只读消息数组、与 0.6.x 逐字节一致（配置优先于默认）。
  翻默认的依据是真实会话证据：`node scripts/event-parity.mjs` 在 4 类真实写入路径上
  **fail = 0**、双读 `deepEqual` 4/4（见 [EVENT-SOURCE-EVIDENCE.md](EVENT-SOURCE-EVIDENCE.md)）。
- **一键回退（运维级）**：环境变量 `MINGDAO_EVENT_SOURCE=messages` **优先于配置文件**，
  出事时不必改 config.json、不必换文件——设这个变量重启进程即退回旧真源；撤销变量即恢复
  配置里的值（环境变量不会被写进配置文件）。`MINGDAO_EVENT_SOURCE=events` 可反向强制事件源；
  非法值按「未设」处理，继续走配置/默认 `events`（**不会**悄悄回落 `messages`）。
  **风险一句话**：事件源是派生真源，日志缺失/损坏/对拍不一致时以消息数组兜底；若发现历史
  变形，立即设 `MINGDAO_EVENT_SOURCE=messages` 并保留现场，再用 `scripts/event-parity.mjs` 定位。
- **兼容**：新增类型只追加、不改变既有事件形状；读侧对未知 type 一律跳过并计入 `skipped`，
  因此旧版本读到 `messages.replace` 只会当它不存在，旧日志（没有该类型）在新版本照常可读。
  旧会话没有 events 文件时读取返回空流；事件侧车不会出现在会话列表/最近会话中；事件文件不
  参与云同步。SSE 帧与 UI 不受影响。
- **已知边界**：自动标题重命名会话文件不会搬迁事件侧车；WebUI 的 `onCompact` 目前按默认
  `rewrite` 记 reason（本轮不改 `src/web/**`）；本版之前写下的日志没有 `messages.replace`，
  `scripts/event-parity.mjs` 将这类「不可回溯」会话判为 `incomplete`（不计失败）。

## 会话级工作空间（P3-4）

WebUI 中每个会话记住自己的工作目录：新会话记录创建时的全局工作空间；继续该会话时任务
固定写回它的目录，**全局切换工作空间只影响新会话**，多任务并行互不串目录（服务端不再
`process.chdir`）。载入历史会话时全局工作空间自动聚焦到该会话的目录；头部下拉显式切换
时当前会话跟随。映射存于 `~/.mingdao/session-workspaces.json`，会话改名/删除自动维护。

**目录围栏（v0.6.4 起按真实路径判定）**：可登记/可浏览的目录限定在 家目录 / 启动目录 /
当前工作空间 / `web.browseRoots` 显式授权 之内（Windows 上为 桌面·文档·下载 三个常用目录）。
判定走 `realpath`，因此：

- **符号链接不会成为逃生通道**——指向围栏之外的链接目录会被 403（此前只做字符串前缀比较，
  `ln -s / <家>/escape` 之后 `?dir=…/escape` 就能枚举全盘）；
- **悬空的符号链接同样不是通道（v0.6.5 起）**：Agent 的文件工具（`write`/`edit`）此前会跟随
  "目标还不存在"的链接把内容写到围栏之外（`realpath` 对悬空链接报错时退回字符串比较所致）。
  现在解析失败就按 `lstat` 判定并**递归解析链接目标**，围栏外的悬空链接一律拒绝，
  链接成环也**有界返回失败**；指向围栏**内**的悬空链接照常可用；
- 登记与切换返回的是**规范化后的真实路径**（macOS 上 `/var/folders/…` 会显示为
  `/private/var/folders/…`），围栏判定与返回值同口径；
- 确需家目录之外的位置（外置卷/网络盘）：`web.browseRoots` 加进白名单，或
  `web.allowAnyWorkspaceDir: true`（**这会整体放开围栏**，仅在完全可信的本机环境使用）。

## 权限规则（工具级 allow/deny）

```json
{
  "permission": {
    "mode": "ask",
    "allow": ["bash", "bash:git *"],
    "deny": ["write"]
  }
}
```

- `allow` / `deny` 为工具名列表，支持「工具名:参数前缀」匹配（如 `bash:git *` 只放行 git 命令）；
- **`deny` 按「归一后的命令」匹配（v0.6.30 起，审计 S1）**：bash 命令先按 shell 分隔符拆段
  （`;` `&&` `||` `|` `&`、换行、`$()`、反引号、子 shell 括号），每段**去引号与反斜杠转义**
  （`r''m` / `\rm` → `rm`）、取可执行文件的 **basename**（`/bin/rm` → `rm`）、剥掉**包装前缀**
  （`env` / `sudo` / `doas` / `xargs` / `command` / `builtin` / `exec` / `nohup` / `time` / `nice` /
  `ionice` / `timeout` / `stdbuf` / `setsid` / `watch` / `busybox`，含其选项与 `A=1` 赋值，
  `sudo -u x` / `nice -n 5` / `timeout 5` 都能正确跨过）；`sh -c "…"`、`bash -lc '…'`、`eval "…"`
  会把参数里的真命令**递归**归一（深度上限 5）。归一后同时用**全名**与 **basename** 匹配 deny，
  任一段命中即拒——`/bin/rm`、`env rm`、`sudo -u root rm`、`xargs rm`、`FOO=1 rm`、
  `sh -c "rm"`、`rm|cat`、`a && rm` 与裸 `rm` 一视同仁。
  **不覆盖**（字符串层面不可静态判定，必须靠 `denyStrict` + 沙箱/OS 级管控兜底）：
  `find / -delete`、`bash evil.sh`（脚本**文件内容**）、`$VAR` 展开、自定义包装器。
- `deny` 优先于 `allow`；匹配不到时回落到 `mode`（`ask` 逐次确认）；
- **需要特殊授权时弹窗交互**：被 `deny` 规则拦截、或 `readonly` 模式下执行写操作时，WebUI/TUI 会弹出询问（「是否本次强制放行？」），同意即放行、拒绝/无响应即拒绝——不再静默拦截。提示里会**点名命中了哪条规则**，便于判断这次放行是不是你想要的；
- **`denyStrict: true`（v0.6.4 起）**：把 `deny` 升级为**不可临时放行**的硬拦截（连弹窗都没有，直接拒绝并在输出里说明命中了哪条规则）。默认 `false`，保持上面那条"可放行"的既有语义。

```json
{ "permission": { "mode": "auto", "deny": ["bash:rm *", "fetch:*"], "denyStrict": true } }
```

> 什么时候该开：无人值守 / 强合规场景（定时任务、CI 门禁、下游容器），
> 那里"一次误按 y 就绕过自己写的禁令"是不可接受的；
> 交互式日常使用保持默认即可——每次放行都是一次明确的、点名规则的确认。

### 权限优先级与预设（v0.6.14，v0.6.16 收窄）

口径：**显式选择 > 预设建议（`recommendedPermission`）> config.json**。
（这句说的是"档位意图从哪来"的优先序；落到判定上，`recommendedPermission` **只是建议**——不参与判定、
不自动改档。真正会改档的只有两处：你的显式选择，以及老/第三方预设声明的 `permission`（受反提权约束）。）

| 层级 | 从哪来 | 性质 |
| --- | --- | --- |
| 显式选择 | CLI `mingdao run "…" --permission auto\|ask\|readonly`、REPL `/mode`、WebUI「权限模式」下拉（随本次请求发出） | **覆盖**：本回合的终值，任何预设都压不过它 |
| 预设建议 | 预设 JSON 的 `recommendedPermission`（**内置预设不使用它**；字段支持保留给第三方/自写预设）；`GET /api/presets` 会透出该字段 | **只是建议**：不参与权限判定、不静默改档；想让建议生效，就在上面那一层显式选它 |
| config.json | `permission` 字段（支持 `{mode, allow, deny}` 对象形态） | **兜底**：没有显式选择、预设也没声明 `permission` 时才用它 |

三条要点（别再踩）：

- **要"只读"，请自己组合权限档与工具白名单。** 预设的 `tools` 白名单是只读的**硬约束**
  （白名单里没有 `write`/`edit`，写工具根本不会出现在模型可见的工具表里——这比任何权限档都硬，
  权限档只决定"要不要逐次询问"）；把会话钉在 `readonly` 档则是另一层。内置预设**不替你决定**这两件事，
  正确的做法是在权限档里显式选 `readonly`，并在自己的预设里收 `tools` 白名单。
- **`permission` 字段是覆盖。** 预设声明它会改本回合的档位（更宽松的方向被反提权拦掉：
  `readonly→auto` 一律拒绝并只发一条 ⚠ banner）。**内置预设不携带任何权限字段**——`permission`
  的实际效果只是"沉默覆盖用户的选择"：负责人实测的坑就是界面上选了「自动」，勾上当时的审计预设后仍按
  `readonly` 跑，于是每调用一次非只读工具都弹「只读模式将拦截 task，是否本次放行？」。
  第三方/老预设仍可声明（兼容），但同样受反提权约束，且要自己承担"覆盖用户选择"的后果。
- **`recommendedPermission` 只是建议，且内置预设不使用它。** 它是预设对"我适合跑在哪个档"的表达，
  只做展示/透出，不写进任何权限判定；权限档以你的显式选择为准，其次才是 config.json 里的默认值。
  v0.6.16 起**内置预设连这个字段也不用**（避免任何形式的权限覆盖/权限偏好暗示）——字段本身保留，
  第三方/自写预设可以继续用它。

> **内置预设只提供参数类默认值。** 发行版面向普通大众，不为某种任务做定制，因此内置只保留
> `local-model`（只调 `contextBudget`/`maxOutputTokens`/`maxRounds`，**不加人格、不限制工具、
> 不涉及权限**）。v0.6.16 已**删除**原来的内置「只读代码审计」预设 `readonly-audit`（它只是负责人
> 拿 MDH 做的一次较长任务的测试）；老名字 `local-audit` 仍可用，但会提示已更名为 `local-model`。
> 另：审计日志/账本与预设无关——那是 `config.audit` 与 `mingdao audit` / `mingdao ledger` 的事，
> 别把任何预设当合规审计开关。

## 项目记忆（自动写入项目目录，默认已自忽略）

会话收尾时会从对话里提炼几条长期有效的结论，写进**当前项目**目录：

```
<你的项目>/.mingdao/memory.md      # 形如「- [2026-09-11] 决定：配置拆成多文件」
```

- 开关：`config.autoProjectMemory`（默认 `true`）；全局记忆另在 `~/.mingdao/memory.md`（`/memory add` 写入）。
- **这个目录会自忽略**：`appendProjectMemory` 在创建 `.mingdao/` 时一并写入 `.gitignore`（内容 `*`），
  以免「关于你和你的工作」的笔记被一次 `git add -A` 顺手提交并推到远端。
- 想跟团队共享项目记忆（例如把约定随仓库传递）：删掉 `<项目>/.mingdao/.gitignore` 即可——
  已存在的 `.gitignore` 不会被程序覆盖，所以你的改动是安全的。
- 记忆按工作空间隔离：A 项目的记忆不会出现在 B 项目的系统提示里。

## 出网白名单（v0.6.0 C3）

`config.json` 的 `net` 字段把「数据不出门」从口头承诺变成可导出的记录：

```json
{
  "net": {
    "allow": ["api.deepseek.com", "*.internal.corp", "10.0.0.0/8", "192.168.1.50"],
    "mode": "warn",
    "allowLoopback": true
  }
}
```

| 字段 | 说明 |
| --- | --- |
| `allow` | 允许的出网目标。四种写法：精确主机（`api.deepseek.com`）、通配子域（`*.example.com`，**不隐含裸域**）、IPv4 CIDR（`10.0.0.0/8`）、精确 IP |
| `mode` | `warn`（默认）：越界请求**放行但逐条记账**，适合「先观测再收紧」；`block`：越界请求直接拒绝并给出放行指引 |
| `allowLoopback` | 默认 `true`。回环（`localhost` / `127.0.0.0/8` / `::1`）始终豁免——它出不了本机，把它算成外发只会制造噪音（本地模型 Ollama/vLLM 是主力场景）。**私网不算回环**，要放行需显式写进 `allow` |

**未配置 `net` 时的默认行为（v0.6.30 起，审计 H2/H-12）**：

- 全局出网闸门**仍不安装**（内核既有自动路径——模型 API、技能库、模型发现、云同步——行为零影响，
  与约束引擎同款不变量；这也是 `test/smoke.js` §126 的既有行为断言）；
- **但模型面向的 `fetch` 工具默认拒绝出网**（fail-closed）：未配置白名单时调用 `fetch` 会直接失败，
  并在工具结果里给出可见提示「未配置 config.net 出网白名单，默认禁止出网」+ 该把哪个域名加进
  `config.net.allow`。回环/私网/元数据地址不走这条默认拒绝——它们由 SSRF 防护给出更准确的
  「内网」「元数据」拒绝理由（本来就连不出去）。
- `fetch` **不再属于只读工具**（v0.6.30 起归入出网类 `NET_TOOLS`）：默认 `ask` 档逐次确认，
  `readonly` 档也不再自动放行（要放行请显式配置 `config.net` 或逐次确认）。
- **`read` → `fetch` 的叠加提示**：同一交互窗口内先 `read` 过本地文件、随后 `fetch` 出网时，
  确认文案会标出「该请求可能携带刚读取的本地内容（文件列表）」+ 目标 URL，让"读文件 → 外传"
  这条链路在用户眼前显形，而不是混在一条普通的出网询问里。

查看与自证：

```bash
mingdao net policy                      # 当前策略与是否生效
mingdao net report                      # 本机访问过哪些外部地址（次数 / 放行 / 拦截 / 命中哪条规则）
mingdao net report --since 7d --json    # 支持 7d / 24h / 90m
```

自更新的 git 远端也会过闸门：`mingdao update` 会先解析远端 URL 并判定，block 模式下若**所有**远端
都不在白名单内则直接拒绝联网（多镜像部署里只要有一个可达即放行）。SSH 的 `git@host:path` 写法同样支持——
否则「白名单里写了 `github.com` 却依然被拦」会变成一个功能故障。

记账写在 `~/.mingdao/net.jsonl`（600 权限，低频轮转），**只记主机、端口、判定与命中规则，不记请求体、不记完整 URL**。启用白名单后，每个回合的账本（`mingdao ledger show`）里也会出现 `net.egress` 事件，与其它事件同处一条时间线。

> ⚠ **这个闸门覆盖什么、不覆盖什么（完整版，请按此理解，不要扩大）**
> 
> 覆盖（内核自己发起、且经过 `globalThis.fetch` 或已显式接线的路径）：
> 模型 API · `fetch` 工具 · 技能库 registry · 模型发现 · 定价数据 · Batch · 云同步（含自签名证书的 `node:https` 路径）
> · **自更新 `git fetch/pull`**（远端 URL 先过闸门，见下）。
> 
> **不**覆盖（都是「内核拉起的别的进程」，它们自己发请求，闸门看不到）：
> - **MCP 服务器**：内核只负责拉起，网络请求由 MCP 进程自己发；
> - **`config.tools` / Pack 工具自己起的子进程**：同上；
> - **桌面版（Electron）外壳自身的更新检查**：那是 Electron 侧的网络栈；
> - **用户在 `bash` 里自己敲的命令**（`curl`/`git`/`pip`…）。
> 
> 所以它证明的是「**内核经由 HTTP 出口与自更新去联系的目标**都在白名单内」，
> 而**不是**「这台机器绝对没有外传」。把它当后者用就是误用——需要进程级强制时，
> 应在操作系统/网关层面做（出网代理、防火墙、EDR），本闸门是**内核自证**工具，不是沙箱。

## Hooks（工具调用生命周期）

```json
{
  "hooks": {
    "PreToolUse":  [{ "matcher": "write|edit|bash", "cmd": "node ~/hooks/pre.js" }],
    "PostToolUse": [{ "matcher": "*", "cmd": "curl -X POST http://localhost:9000/audit" }]
  }
}
```

- `PreToolUse`：工具执行前调用；stdout 非空时必须是合法 JSON 对象且 `decision` **严格为 `"approve"`** 才放行：
  `{"decision":"block","reason":"…"}` 阻止并展示 `reason`；`{"decision":"deny"}`、拼写错误/未知值、缺 `decision`、
  非对象 JSON 一律按 fail-closed **阻止**（v0.16.0 审计 X-3 收紧：旧版只认 `block`，其余都当放行，
  与同文件对非法 JSON 的 fail-closed 矛盾）。输出为空仍放行（只审计不拦截的钩子）；非 JSON 的非空输出、
  超过 64KB 被截断同样 fail-closed 阻止（截断与解析失败文案分开）。
  > 勘误（v0.6.11）：此处此前写作"命令输出非空即阻止执行"，与实现不符——照它写合规钩子会以为
  > "随便打印点什么就能拦住"，实际必须回那个 JSON 结构。
- `PostToolUse`：执行后调用（审计/日志）；
- 协议：stdin 收 JSON（工具名/参数），stdout 回 JSON；`matcher` 支持 `|` 分隔与 `*` 通配；
- ⚠ **hooks 命令以 `shell: true` 执行——配置即代码执行**：命令会在每次工具调用时运行，请只填自己完全信任的命令（例如不直接填 `curl <不可信地址>`）。

## MCP 服务器

```json
{
  "mcpServers": {
    "filesystem": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "/你的/目录"] },
    "everything": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-everything"] }
  }
}
```

格式与 Claude Code 相同；工具以 `mcp__<服务器>__<工具>` 并入 Agent 循环。

- **只读自动放行需显式授信（v0.4.1 P0）**：带 `readOnlyHint` 的工具默认**不再**自动放行——
  服务器可谎称只读绕过权限确认。只有加了 `"trusted": true` 的服务器，其 `readOnlyHint` 才被
  信任（只读档自动放行、ask 档不询问）；未授信服务器的全部工具（含标注只读的）都走权限确认。

```json
{
  "mcpServers": {
    "filesystem": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "/你的/目录"], "trusted": true }
  }
}
```

会话内 `/mcp` 查看状态；`mingdao mcp preset list/add` 一键接入常用服务器。

## WebUI 服务器

```json
{
  "web": { "host": "127.0.0.1", "port": 3820, "token": "可选访问令牌" }
}
```

- 仅本机使用保持默认 `127.0.0.1`（**本机信任模式**：不校验令牌）。启动横幅会明确提示这一点——
  同机的其它进程/其它用户可以直接访问 `/api/*`，多用户机器与共享 CI 上请启用令牌；
- 绑定 `0.0.0.0`/局域网地址时**强制令牌认证**：未配置则每次启动随机生成并打印
  `http://<地址>:<端口>/?token=…` 访问链接；固定令牌（优先级从高到低）：
  `mingdao web --auth-token <令牌>`（或 `--auth-token=-` 从 stdin 读）、环境变量 `MINGDAO_WEB_TOKEN`、`web.token`
  ——即**命令行 > 环境变量 > 配置**（`src/commands/skill.js` 的 `--auth-token` 分支 > `MINGDAO_WEB_TOKEN` > `config.web.token`）。
  > 勘误（v0.6.11）：此处此前把顺序写反成"环境变量、配置、命令行"。文档审计（F-M2 同批）核对了代码，
  > 实际是"命令行优先"——照旧文档配置的人会以为环境变量最高，从而留下一个自己没意识到的固定令牌。
  **命令行字面量会进入 argv 与 shell 历史（`ps` 可见）**，故用它时会给出告警；
- 令牌同时接受 URL `?token=`、请求头 `X-MingDao-Token` 或 `Authorization: Bearer`；
- 服务端校验 `Host` 头必须等于回环名或绑定地址（防 DNS rebinding），代理场景会 403 属预期。
  **例外（v0.6.8 补记）**：当 `host: 0.0.0.0` 且已启用令牌时，服务端**不再校验 Host**——
  此时访问边界是令牌（攻击者页面拿不到令牌）。这是为局域网/手机访问设计的模式，
  所以**必须**配令牌；未显式配置时服务端会自动生成随机令牌（见上文 `web.token`）；
- **跨站浏览器请求一律 403**（按 `Sec-Fetch-Site` 判定，含 `<img>`/`no-cors` 盲打）：
  本机端口不受同源策略保护，这是"任意网页盲打本机 API"的唯一有效拦截点；
- 云元数据端点（`169.254.169.254` 等）在任何绑定与任何开关下**都拒绝**。

## 沙箱环境变量过滤

bash 工具**默认**从子进程环境中剥离敏感变量（`*_API_KEY`、`*_TOKEN`、`*_SECRET`、
`*_PASSWORD`、`*_CREDENTIAL` 等），防止模型驱动的命令一条 `env` 读走密钥——与沙箱档位
无关（`sandbox: "off"` 同样过滤）。按名放行 / 整体关闭：

```json
{ "bashEnvKeep": ["NPM_TOKEN"], "bashEnvFilter": false }
```

v0.6.29 起，**子进程 env 名单与日志脱敏词表是同一份判定**（`src/redact.js` 的
`SENSITIVE_ENV_NAMES` / `SECRET_NAME_SEGMENTS` / `isSensitiveEnvName`）：`PGPASSWORD`、
`MY_CRED`（`*_CRED` 段）、`DATABASE_URL` / `*_URL|URI|DSN` 连接串，以及大写 `SK-` 前缀
都同时覆盖"从子进程剔除"与"日志/账本/审计脱敏"两侧；新增一项只改这一处，测试会扫源码
禁止第二份名单。账本另在**对象层**按键名整值掩码（`api_key`/`apikey`/`token`/`password`/
`passwd`/`secret`/`credential`/`authorization`/`cookie`/`private_key` 等，大小写与 `-`/`_`
归一），再叠加值级规则做双保险（`redactDeep` 导出路径同样适用）。

v0.16.0（审计 SE-1）起，同一路白名单也用于**调度与后台任务子进程**：`schedule` 的
sleeper / daemon、以及 `tasks.js` 启动的后台 worker 不再继承完整 `process.env`（宿主里的
`DEEPSEEK_API_KEY` 等密钥不会进入这些子进程）；`MINGDAO_HOME`、`PATH`、`TEMP`、`SystemRoot`
等运行必需变量保留。统一实现为 `src/proc.js` 的 `buildChildEnv`（`src/tools/bash.js` 再导出
同一个函数对象）。这表示**只靠环境变量提供的 API Key 不会被后台 worker/调度继承**——请用
`mingdao key set` 或 `config.json` 的 `apiKey`。

### 测试/排障注入缝：`MINGDAO_SANDBOX=none`（v0.10.1）

bash 沙箱的能力由 `detectSandbox()` **实测探测**（Linux + bubblewrap 且最小沙箱命令能跑通才算可用）。
为了能**确定性地**验证"沙箱不可用"这条路径，v0.10.1 增加了一个显式注入缝：

```bash
MINGDAO_SANDBOX=none node test/permissions-batch93.js   # 把宿主伪装成"没有沙箱"
```

**语义与边界（务必读完再用）**：

- 只认 `none` 这一个值（其它值一律忽略，不会"强制 bwrap"之类的越权模拟）；
- 只影响**能力判定**，不改命令执行路径，也不读用户配置——**必须显式设置环境变量**，
  默认（未设置）行为逐字不变；
- 设置后 bash 工具会在**未隔离**状态下执行，并且按 H-1 原则**仍然打印披露**
  （stdout 首行 + note 都是 `⚠ 沙箱不可用：本次命令未隔离执行`）——它不是"静默关沙箱"，
  只是把"宿主本来就没有沙箱"这个事实如实呈现；
- **只应在测试/排障时显式设置**。生产环境不要设它：那等于主动关掉隔离。

**为什么需要它**：CI 的 ubuntu runner 自带 bwrap，若测试按宿主能力分支（`detectSandbox()==='bwrap'`），
"降级披露"这条路径在 CI 上**永不执行**，守卫就变成空转（v0.10.1 首次 tag 的变异闸门 ⑧
正是因此在 Linux 三腿逃逸，而本机 macOS 无 bwrap 反而全中）。有显式注入缝，测试才能在任何宿主上
走同一条路径。

## 定价覆盖

内置价格表数据时点为 2026-08（`/api/state` 的 `pricingAsOf` 字段），官方调价后无需等
发版即可覆盖（单位：元/百万 tokens）：

```json
{
  "pricing": {
    "overrides": {
      "deepseek-v4-flash": { "input": 1.5, "output": 4.5, "cacheHit": 0.05, "peak": { "input": 3 } }
    }
  }
}
```

`peak` 缺省的字段沿用闲时价；未覆盖的模型继续用内置价格表。峰谷判断默认锚定**北京时间**
（`Asia/Shanghai`，与 DeepSeek 计费口径一致，海外用户本机时区不再错位），可覆盖：
`"pricing": { "timezone": "Asia/Shanghai" }`。

其他护栏字段：`maxEmptyRounds`（连续空输出续写轮数上限，默认 3——每轮空输出都是全额
completion 计费，防止推理吃满上限时空轮白烧）、`compactTrigger`（自动压缩触发线，默认 0.8）、
`schemaTier`（**默认 `false`**：工具 schema 默认保持恒定——DeepSeek 的 wire format 把 `## Tools`
拼在 system 之后、所有消息之前，工具字节一变整段历史就按未命中价重计；设 `true` 才启用
「只读档收缩 + 已用工具剥描述」的省 token 模式，代价是前缀缓存会在工具集变化时整体失效）。

## 费用护栏（costGuard）

按北京时间自然日累计实际费用（含缓存折扣与 Batch 半价后的真实口径），Agent 每轮开始前检查：

```json
{ "costGuard": { "dailyLimitYuan": 10, "warnAtYuan": 8, "action": "block" } }
```

- `action: "warn"`（默认）超限仅提醒；`"block"` 到达上限暂停执行（明天自动恢复）；`"downgrade"` 触顶后自动切换到同服务商更便宜模型（如 flash）继续执行并提示（已是 flash 则按 block 处理）；
- `/cost` 与 WebUI 头部费用徽标实时显示「今日费用 / 上限百分比」。

## 缓存命中率与自测（v0.10.0）

WebUI 底部状态栏的「缓存命中」口径是 `hit/(hit+miss)`（分母为**总 prompt**），并给出绝对量，
如 `缓存命中 93.8%（120.0K/127.9K tok）`；悬停看说明：新会话首个请求、压缩后首轮、以及端点侧
**固定的未缓存尾段**（实测约 130~170 token）都会拉低它——小 prompt 上它占百分之十几，
16K 上下文实测 99.2%，**不是实现缺陷**。省钱仪表盘缓存栏给出同一句说明。

自测（开发用，走真机需 Key，约几分钱）：
`node scripts/measure-cache.mjs` 打印四段命中率与结论；
`node scripts/measure-cache.mjs --pad 20000` 把 MDH 真实 system+tools 前置一段确定性合成历史、
撑到约 16K token，验证尾段被稀释到 <1%（实测 prompt 16129 / hit 15995 = 99.2%）。

## 战略省钱：Batch 半价 + 避峰调度

- **Batch API（50% off）**：`mingdao batch <问题文件|->` 每行一个问题，单轮批量任务走
  批处理通道（无工具无流式），结果落 `mingdao-batch-result-<时间戳>.jsonl` 并计入 `/cost`
  分账（`batch` 标记）。端点不支持的网关会明确报错；可用 `config.batchBaseUrl` 指定支持
  批处理的网关、`batchEndpoint`/`batchWindow` 覆盖协议字段。
- **避峰执行（高峰输入价 2 倍）**：`mingdao run --offpeak` / `mingdao schedule add --offpeak`
  ——高峰时段（北京时间工作日 9:00–12:00、14:00–18:00 两段）自动顺延到最近闲时（12:00 / 18:00）执行；**周末与午间 12:00–14:00 按闲时计价**
  · `pricing.peakWindows`：高峰窗口覆盖（[[起,止],...] 北京时间整点）；`pricing.timezone`：计价时区
  · `pricing.source`：官方价格 JSON 地址（`mingdao update --pricing` 拉取，TTL 默认 7 天，`pricing.ttlDays` 可调）；`pricing.overrides`：按模型覆盖价格
  · `reasoningByModel`：思考强度按模型独立覆盖，`{ "deepseek-v4-pro": "low" }`（`off`/`low`/`high`/`max`，默认模型内置 high；`off` 显式关闭思考省推理 token；REPL `/think` 或 WebUI 设置「模型与密钥」→ 思考模式开关 + 推理等级）；旧版全局 `reasoningEffort` 仍兼容，优先级低于 `reasoningByModel`
  · `routing.upgradeSteps` / `routing.upgradeTruncated`：粘滞 flash 会话累计步数/截断超过阈值自动升 planner（默认 10 / 2）
  （DeepSeek 官方邮件确认），不触发避峰等待。WebUI 调度面板勾选「🌙 避峰执行」。

## 云同步

```json
{
  "sync": {
    "url": "https://session.mingdao.ai",
    "username": "you",
    "deviceName": "我的笔记本",
    "auto": true
  }
}
```

设备 token 存凭证库（`credentials.json` 的 `sync` 字段），配置里只留非秘密项。自建自签证书
过渡阶段可加 `"insecure": true`（正式证书就绪后删除）。详见 README「云同步与多用户协作」。

同步**服务端**（`mingdao sync-server`）的安全默认（**v0.6.29 起变更，v0.6.30 收紧**）：
`SYNC_HOST` 默认 **`127.0.0.1`**（仅本机），注册默认 **`closed`**。对外提供服务需显式设置
`SYNC_HOST=0.0.0.0` 并配置 `SYNC_CERT`/`SYNC_KEY`（TLS）；接纳新用户需显式设置
`MINGDAO_SYNC_REGISTRATION=invite` + `MINGDAO_SYNC_INVITE_CODES=码1,码2`（推荐）或 `open`。
**已有账号不受影响**（配对/同步/改密不变）。

- **本机首启**：v0.6.30（N-10）起默认 closed **无条件**成立，不再按「回环来源」自动放行
  （反代部署下外部客户端的 socket 恒为 `127.0.0.1`，且 `X-Forwarded-For` 可由客户端自填）。
  本机直连自助注册有两条**显式**引导：① 设置 `MINGDAO_SYNC_ALLOW_LOOPBACK_REGISTRATION=1`——仅当
  请求来自本机直连、未启用可信反代配置且不带任何转发头时生效；② 默认 closed 且首次启动（还没有
  账号）时，服务端在 `<系统临时目录>/mingdao-sync-bootstrap/code-<端口>.txt`（专用目录 **0700**、
  文件 **0600**；v0.11.1 起从可预测的单个 /tmp 文件名搬入专用目录，写入用 `O_EXCL` 且拒绝跟随
  符号链接）生成**一次性引导码**，本机 `mingdao sync login` 会自动读取（读取前做 lstat/属主/
  权限校验）并随注册请求提交；每成功注册一次即轮换（旧码失效），服务器关闭时删除文件。
  经代理/带 `X-Forwarded-For` 的请求即使持有引导码也仍被拒绝。
- **可信反代**：`SYNC_TRUST_PROXY=1` 或 `SYNC_TRUST_PROXY_HOPS=<n>` 才读 `X-Forwarded-For`。
  `SYNC_TRUST_PROXY_HOPS=1` 取**右起第 1 跳**（最靠近服务端）；未设置这两个变量时完全忽略 XFF，
  来源限流不可用轮换 XFF 绕过。
- **数据面配额**：`/api/sessions/push`、`/api/sessions/pull` 每账号每分钟最多
  `SYNC_REQUESTS_PER_MIN`（默认 **60**）次，每日字节配额 `SYNC_QUOTA_MB_PER_DAY`
  （默认 **512** MB，`0` = 关闭）；超限返回 429，并带 `ACCOUNT_RATE_LIMIT` /
  `DAILY_QUOTA_EXCEEDED`、`usedBytes`、`limitBytes`、`resetAt` 等可见说明。
- **WebUI 权限**：未配置访问令牌时只能选 `ask` / `readonly`，`auto` 会被服务端拒绝
  （`PERMISSION_AUTO_REQUIRES_TOKEN`）；`/api/state` 的 `permissionAutoAllowed` / `permissionNote`
  会说明该限制。配置 `web.token` / `--auth-token` / `MINGDAO_WEB_TOKEN` 后不再受限。

公网自建建议至少 `invite`。

## 会话日志与「带上文」（跨会话连续性）

每个会话结束时写入 `~/.mingdao/journal.jsonl`（首条用户消息 + 结果摘要）。**默认不注入**新会话的
系统提示——新会话应当全新开始，避免「新会话却接着上一次会话的工作」的上下文混淆；需要延续上次
工作时显式开启：

- WebUI：输入框下方「📌 带上文」勾选（仅本次发送生效）；
- CLI：`mingdao --journal`（新会话或 `--continue` 均可叠加）。

长期偏好仍走用户记忆（`AGENTS.md`，见上），不受此开关影响。

### WebUI 会话列表字段与消息时间（v0.6.22，§3.84）

`GET /api/sessions` 的每一项在既有 `file` / `mtime` / `label` 之外**只增**三个只读字段：

| 字段 | 含义 | 来源 |
| --- | --- | --- |
| `updatedAt` | 会话最后更新时间，ISO 字符串 | 会话文件 mtime |
| `messageCount` | 该会话的 JSONL 消息条数（坏行跳过） | 只读解析文件 |
| `title` | 会话标题（已有文件名即标题；自动标题/重命名都落在文件名上） | 文件名去 `.jsonl` |

`GET /api/session?file=` 的每条消息**只增** `ts`（ISO 字符串）。旧会话（v0.6.21 及以前写的
JSONL 没有 `ts`）返回 `"ts": null`，其余字段语义不变；WebUI 对 `ts` 为 `null` 的消息不渲染时间，
不会出现 `Invalid Date` / `undefined`。`ts` 由 `session.appendMessages` **统一补齐**（v0.6.23，§3.87）：
CLI / REPL / 调度 / Web 写入都走这一个入口，只补缺少 `ts` 的消息、已有值原样保留（重复写入与压缩
重写不刷新时间）；读取路径不回填、不改写旧文件，因此旧会话仍返回 `null`。前端不自行推算历史消息时间。
分组（今天/昨天/本周/更早）与时间显示都在 `src/web/app.js`；分组只在会话列表刷新时计算一次，不引入轮询。

## 模型名称以 API 为准（v0.6.19，§3.67）

**仓库不维护具体版本号，只维护「家族能力 / 定价模式」。** 官方改名、升版本（例如
`deepseek-v4-flash` → `deepseek-flash` → `DeepSeek-V4.1-Flash 1017` → 未来的 V4.2/V5）
**不需要改代码**：模型名一律以 `GET /v1/models` 实时返回的官方名为准。

> 官方**宣传名**（如 `DeepSeek-V4.1-Flash 1017`）与实际 API id（如 `deepseek-flash`）不一致时，
> **不要**把它写进请求：用下面的「显示别名 `config.modelLabels`」，请求仍用 API id。

### 家族模式表

`src/models.js` 的 `MODEL_FAMILIES` 用正则匹配名字，能力（上下文窗口、单次输出上限、工具调用、
视觉）与定价挂在**模式**上：

| 家族 | 匹配（大小写 / 空格 / 连字符 / 版本号无关） | 典型官方名 |
| --- | --- | --- |
| `pro` | `deepseek` + 可选版本 + `pro` | `DeepSeek-V4.1-Pro 1017` |
| `flash` | `deepseek` + 可选版本 + `flash` | `DeepSeek-V4.1-Flash 1017` |
| `vision` | `deepseek` + 可选版本 + `flash` + `vision` | `DeepSeek-V4.1-Flash-Vision 1017` |

- 精确 id 只作为**已知别名**存在（如旧名 `deepseek-v4-flash`），老配置与历史会话照常可用；
  路由比较前会归一化到家族代表名，不会因为厂家改名而静默失效。
- 比已核对规格更新的版本（例如 `DeepSeek-V4.2-Flash 1101`）**仍可选中**，列表会标
  「能力未知（新版本）」并按家族规格保守估算上下文与价格；需要精确规格时用
  `customModels.<模型名>.contextWindow` / `config.pricing.overrides` 覆盖。

### 默认值如何解析

默认模型（新建配置、WebUI 模型下拉、自动路由的 planner / executor）在**运行时**按下列顺序解析：

1. 用户显式配置优先：`config.model`、`config.routing.planner`、`config.routing.executor`；
2. 否则从**当前 API 名单**里按家族挑官方名：planner → `pro` 家族，executor → `flash` 家族，
   多个版本并存时取最高版本；
3. 名单里没有对应家族、或 API 不可达时，才退回**内置家族代表名**，并输出提示：
   - 服务端日志：`[MingDao] ⚠ … 默认模型走兜底 …`
   - WebUI / HTTP：`GET /api/models` 与 `GET /api/state` 的 `note` 字段，离线时
     `offlineFallback: true`，文案为「离线兜底：模型名可能不是最新的」。

离线时模型列表使用内置家族代表名（不是最新官方版本），并在每个条目上标
「离线兜底」；连上 API 后刷新即恢复官方名。

**自定义端点不主动探测。** `provider: "custom"`（以及未内置的服务商）不会收到
`GET /models` 请求——很多自定义网关只实现 chat，空 body 的 `/models` 请求会让它们直接崩。
这类端点的默认 planner / executor 用家族代表名兜底，需要指定时在 `config.routing.*`
里写端点自己的模型名。

### 旧名与自定义模型

- 旧名（`deepseek-v4-flash`、`deepseek-flash`、`deepseek-v4-pro`、`deepseek-v4-flash-vision-exp`）
  仍可作为 `--model` / `config.model` 的取值；能力与定价照旧按家族解析。
- 完全不属于任何家族的线上新模型（例如非 DeepSeek 命名）仍会出现在列表里，可直接选中；
  能力未知时按远程模型保守默认（上下文 128k）估算，可用 `customModels` 显式覆盖。

### 显示别名 `config.modelLabels`（v0.6.20，§3.69）

**厂家的「官方宣传名 / 构建名」不等于 API id，不能拿去请求。** 实测（2026-10，真机）：

```text
GET  https://api.deepseek.com/v1/models
→ ["deepseek-flash", "deepseek-v4-pro"]

POST /v1/chat/completions {"model":"deepseek-flash"}
→ 200（响应 model = "deepseek-flash"）

POST /v1/chat/completions {"model":"DeepSeek-V4.1-Flash 1017"}
→ 400 {"message":"The supported API model names are deepseek-flash, deepseek-v4-pro,
                    but you passed DeepSeek-V4.1-Flash 1017."}
```

也就是说：`DeepSeek-V4.1-Flash 1017` **既不会出现在 `/models` 里，也不能用于请求**。
界面想显示官方宣传名，只能用「显示别名」——它**只影响渲染**，绝不参与出网请求的
`model` 字段（`config.model` / `config.routing.*` / 请求体 `model` 始终是 API id）。

```json
{
  "model": "deepseek-flash",
  "modelLabels": {
    "deepseek-flash": "DeepSeek-V4.1-Flash 1017",
    "deepseek-v4-pro": "DeepSeek-V4.1-Pro 1017"
  }
}
```

校验规则（`src/models.js` 的 `normalizeModelLabels`，在 `loadConfig()` 时执行）：

| 规则 | 非法时的行为 |
| --- | --- |
| `modelLabels` 必须是对象（不能是数组 / null / 字符串） | 整个字段忽略 + `console.warn` |
| key（API id）去空白后必须非空 | 该项忽略 + `console.warn` |
| value 必须是字符串、去空白后必须非空 | 该项忽略 + `console.warn` |
| value 长度 ≤ 80 字符（`MODEL_LABEL_MAX_LENGTH`） | 该项忽略 + `console.warn` |
| key 为 `__proto__` / `constructor` / `prototype` | 该项忽略 + `console.warn`（原型污染防线） |

非法项**不会阻断启动**（配置写坏一个字不该让应用起不来）；同一非法项每个进程只提醒一次。
合法映射的值会去掉首尾空白后生效。

接口形状（`GET /api/models` 与 `GET /api/state` 的 `models[]`，**服务商线上模型**条目）：

| 字段 | 含义 |
| --- | --- |
| `id` | API 实际 id（出网请求用它） |
| `name` | 同 `id`（保留给现有前端的选择 value，选择逻辑不变） |
| `label` | 显示名：`modelLabels[id]`；没有映射时**回退 `id`** |
| `labelSource` | 仅当 `label !== id` 时为 `"config"`（显示名来自 `config.modelLabels`） |
| `detail` | 能力 / 来源说明（原来的组合标签：离线兜底、能力未知、来源标注） |

`config.customModels` 的条目保持既有的「名字 — 用户标签（来源）」展示——它们不是官方
API id，不参与 `modelLabels`（其条目仍带 `id`，等于自定义模型名）。

回归：`test/model-names.js` 第 ⑧ 组断言 + `test/mutate/batch37-model-labels.mjs`（10/10 全中）。

### TODO（UI：显示别名落地，待另一道 / 下一轮实现；本次不改 UI 文件）

> 本次（v0.6.20 §3.69）只做内核 / 接口 / 文档；`src/web/app.js`、`src/web/index.html` 由并行
> UI 线持有（P1 已合入 `878d4cb`），故以下三处**尚未落地**。行号为 `878d4cb` 时；
> 后续改动会漂移，请以 `o.value=m.name; o.textContent=m.name; o.title=m.label` 等代码锚点为准。

1. **模型选择器显示 `label`、`title` 显示 API id**（只改显示，不改选择逻辑）
   - 位置：`src/web/app.js` 两处重复的选项渲染（`:1859` 与 `:2189`），锚点
     `o.value=m.name; o.textContent=m.name; o.title=m.label;`。
   - 建议改法：
     ```js
     const id = m.id || m.name;
     const label = m.label || id;
     const o = document.createElement('option');
     o.value = id;                                   // 选择 / 请求仍用 API id
     o.textContent = label;                          // 界面显示官方宣传名
     o.title = 'API id: ' + id + (m.detail ? ' · ' + m.detail : '');
     if (id === j.model) o.selected = true;
     ```
   - 期望效果：下拉显示 `DeepSeek-V4.1-Flash 1017`；悬浮提示能对上
     `API id: deepseek-flash · （能力/来源说明）`；选择后提交的仍是 id。
2. **会话设置一行小字（仅当 `label !== id` 时出现）**
   - `src/web/index.html`：会话设置的模型行（`:653` 已有 `ssModelLabel` / `ssModelId`），
     在 `ssModelSrc` 后加：
     ```html
     <div class="ss-src" id="ssModelAliasHint" hidden>显示名来自 config.modelLabels，请求使用 API id。</div>
     ```
   - `src/web/app.js`：`renderSessionSettings()` 中 `set('#ssModelId', ...)` 附近加：
     ```js
     const hint = $('#ssModelAliasHint');
     if (hint) hint.hidden = !(md.label && md.label !== md.name);
     ```
     （`md` 即已有的 `modelDisplay(当前模型条目)`，`app.js:966`。）
   - 期望效果：配了映射的模型显示这行说明，没配时不出现。
3. **设置页说明文案（不是新表单）**
   - `src/web/index.html`：`模型与 API Key` 标题下（`:757`）加一条
     `cfg-hint`（带 `data-kw` 便于设置搜索命中，不新增任何输入框）：
     ```html
     <div class="cfg-hint" data-kw="模型 id 官方名 宣传名 modelLabels 显示名">模型 id 以 API 返回为准；官方宣传名可在 <code>config.modelLabels</code> 里映射为显示名（请求仍用 API id）。</div>
     ```

## 自定义模型（WebUI 添加后落盘的结构）

```json
{
  "customModels": {
    "my-gpt4": { "label": "我的 GPT-4 网关", "baseUrl": "https://gateway.example.com/v1" },
    "my-ds": { "label": "自建 DeepSeek 网关", "baseUrl": "https://gw.example.com/v1", "tokenizer": "deepseek" },
    "local-qwen": { "label": "本机 Qwen", "baseUrl": "http://127.0.0.1:8081/v1", "contextWindow": 131072, "maxOutputTokens": 8192 }
  }
}
```

自定义模型的 Key 存凭证库 `custom:<模型名>` 键下；增删改建议直接用 WebUI 设置面板完成。

> **Key 掩码口径（v0.6.29）**：WebUI / HTTP API（`/api/models-config` 的 `keyMasked`）只返回
> **末 4 位**（固定形态 `…wxyz`），**不再回显前 6 位**——Web 响应可能进入浏览器历史、截图或
> 剪贴板，前缀也是不该外露的指纹。本机 CLI（`mingdao key list`）仍显示「前 6…后 4」，
> 便于在终端里辨认是哪把 Key；完整 Key 任何出口都不会返回。

自定义端点若跑的是 DeepSeek 系模型（模型名不以 `deepseek` 开头时默认走启发式估算、预算误差
可达 ±2 倍），加 `"tokenizer": "deepseek"` 即按官方词表精确计数：

### 本地模型自适应（v0.3.2）

本机/内网部署的推理框架（baseUrl 为 `127.0.0.1`/`localhost`/私网 IP）自动按「资源有限」对待，
避免长任务把上下文撑到窗口边缘后 prefill 指数恶化、被客户端超时掐断（典型：127k 上下文首 token
需 200s+，客户端 3 分钟无响应断开 → network error）。机制：

- **上下文窗口感知**：`customModels.<name>.contextWindow` 显式声明模型真实窗口；未声明时本地
  模型兜底 **32k**、远程兜底 **128k**。
- **安全预算**：`contextBudget` 会被自动收紧到 `min(contextBudget, 窗口×75%, 窗口−maxOutput−余量)`，
  prompt 永不逼近窗口边缘（75% 舒适区以上 prefill 时间陡增）。
- **按引擎自述 `n_ctx` clamp（v0.6.18 §3.74）**：预检（`GET /props`）读到引擎真实 `n_ctx` 后，
  若预算超过 `n_ctx × 0.8`，**发请求前**就 clamp 到该上限并打印
  `⚠ 引擎自述上下文 32768：config.contextBudget 131072 超过其 80%（26214），发请求前已自动 clamp …`。
  这是为了避免"明知引擎装不下还照发"——那种请求只会在 prefill 阶段被 `insufficient memory` 拒绝。
  想真正用更大上下文，必须调引擎侧 `--ctx-size`，改 `config.contextBudget` 只会被 clamp。
- **边缘检测**：模型每轮上报真实 `prompt_tokens`，≥ 窗口 85% 时下一轮强制压缩历史（即使启发式
  计数低估也强制触发）。
- **工具输出截断**：单条工具结果按 `窗口/16` 封顶（最少 2000 字），小窗口不再整条回灌大段代码。
- **分层超时**：`timeout.firstTokenMs`（首 token 等待，本地默认 600s / 远程 300s）、
  `timeout.streamIdleMs`（流式空闲，默认 120s）、`timeout.totalMs`（总量，本地 30min / 远程 10min），
  留空则自适应；本地慢 prefill 不再被一刀切超时误杀。

```json
{ "timeout": { "firstTokenMs": 600000, "streamIdleMs": 120000, "totalMs": 1800000 } }
```

#### 单请求超时之外的"回合级"护栏（v0.6.13）

上面三个超时**都是单请求级**：一次请求最多耗到 `totalMs`。而一个回合最坏是
`maxRounds × stepLimit` 次请求（默认 3 × 24 = 72），`task` 子代理各自还有一整套预算且可递归派生——
真机实测出现过「本地 35B 的审计回合跑了 4 小时 20 分、界面 0 步、`web-server.log` 只有一行」的现场
（`audit.jsonl` 里那 4 小时里有 610 次工具调用，绝大多数是**逐字重复**的失败调用）。
所以补了一条回合级判据：

```json
{ "noProgressTimeoutMs": 3600000 }
```

- **判据**：连续 N 分钟**既没有"成功且不重复的工具结果"、也没有新的正文/推理增量** → 主动中止整个
  回合，并如实报告「连续 N 分钟没有任何工具调用、也没有新内容，已中止」+ 已发生的模型轮次/工具调用数，
  外加**中止时正在等待哪个工具、等了多久**，以及与 `capped`/`aborted` 的区别
  （capped = 跑满步数上限、可续跑；aborted = 你点的停止；stalled = 再等下去也不会产出新东西）。
  重复调用（name+args 完全相同）与失败调用**不算进展**——真机现场正是它们把时间烧光的。
- **默认 60 分钟**的依据：现有单请求总量上限是本地 1800s；回合级阈值取它的 **2 倍**，
  保证"一次慢 prefill"永远由更具体的请求级超时（首帧/空闲/总量各有文案）先说话，看门狗不抢答；
  而真干活的回合每隔几秒就有工具结果或正文增量，60 分钟零增量在任何正常回合都不可能。
- 该值**不能**用 0/负数/Infinity 关掉（一律回落默认，fail-safe）；子代理会**继承父回合的阈值**
  （24 个并行子代理不会各跑各的几小时），且继承的**截止时刻是活的**——它随父回合的进展前移。
- **子代理的进展算父回合的进展**（v0.6.13 真机修复）：父回合在 `await task` 期间拿不到任何中间信号，
  所以子代理每有一次真实进展（成功且不重复的工具结果 / 新正文增量）就回调父回合，父回合据此续期，
  并把快照挂在 `io.turnProgress.subagent` 上——`web-server.log` 的进度行与界面状态条因此能写出
  「正在等待工具 task（已 620s）· 子代理「审计 agent.js」已跑 12 轮 / 17 次工具调用，最后进展 3s 前」，
  "在等子代理"与"卡死"才分得开（真机现场日志里只有前者，看不出子代理是在干活还是死了）。
- **子代理卡住由它自己的看门狗先响**：父回合在等待子代理时只多等 15s
  （`SUBAGENT_WAIT_GRACE_MS`，相对默认 60 分钟是 0.4%——**不是**放宽阈值），
  这样子代理的收口结论（"自己无进展"还是"父回合整轮无进展"）能原样回传父回合，
  而不是被父回合抢先掐断、只剩一句"父回合中止"。
- **stalled 在界面上必须有说明**：内核发一条告警 banner（内容与 `done.note` 同源），
  前端在消息下方再留一条，并把结局（含两种 stalled 原因）写进控制台
  ——桌面壳日志取的就是渲染进程 console，此前那里只有「回合收尾：generating=false」，
  与内核的 `status=stalled` 对不上。

#### 端点预检（v0.6.13，本地端点自动执行；v0.6.13 修复误报）

对**本地端点**（baseUrl 是回环/内网，或 `customModels.<名>.local: true`）在开工前做一次轻量预检
（结果缓存 10 分钟，只读不写你的配置）：

1. 读**引擎自述上下文**（`GET /props`，见下一条）——配置的 `contextWindow` 超没超引擎能力，只有这里能知道；
2. 发 **3 次**极小请求（1 条 user + 1 个工具声明 + `max_tokens: 256`），看 `tool_calls` 与 `finish_reason`，
   给出三态之一：**稳定支持**（3/3）/ **不稳定**（N/3，会提示"agent 任务可能步数为 0"）/ **不支持**（0/3）；
   被 `max_tokens` 截断的样本（`finish_reason: length`，思考型模型常见）判为**不可判定**，不当作"不支持"；
   （引擎实际加载的模型名从 chat 响应的 `model` 字段读——**不**额外打 `GET /models`：有的端点没实现它，
   而 llama.cpp 在流式响应里直接回完整文件路径，语义等价且少一个请求。）
3. 再发一次 **参考 prefill**（约 2000 tokens 的提示）测耗时；
4. 与本机历史值比对：**同一端点明显变慢**（≥3 倍）会提示"该端点可能仍在处理上一个请求，建议重启引擎"。

**预检的耗时与"失败不阻断"（v0.6.13 修复）**

- **探针只打 `POST {base}/chat/completions`**（与主请求同一个 URL），**不发** `GET /models`；
  `GET /props` 只在引擎自报模型名后才打。所以"只实现了 chat 的端点"**一个 GET 都不会收到**，
  不会被预检打扰（`test/smoke.js` §141 用桩服务钉住"GET 次数 = 0"）。
- **单次尝试 1.5s、共 3 次、尝试之间退避 300/700ms**，整个探针的时间预算 15s（`timeoutMs` 是**总预算**，
  不是单次超时）；参考 prefill 单独放宽到 20s（本机 35B 实测 6.6~7.8s/2000 tokens）。
  单次超时**覆盖到首帧**：引擎"回了响应头、卡在 prefill 或正在启动"也算超时，不会把回合发起一直挂着。
- **预检是尽力而为：失败只降级、不阻断**。探针自身任何异常都被吞掉（只在 `web-server.log` 留一行
  "预检 … 失败（忽略，按默认超时继续）"），本回合照常发起——预检结论只影响 banner、日志与自适应超时。
- **失败原因分开判、分开说**（`web-server.log` 的 `chat 预检 … reason=…` 和 banner 文案都跟着变）：

  | `reason` | 判据 | 文案（节选） | 你该做什么 |
  | --- | --- | --- | --- |
  | `refused` | `ECONNREFUSED` | `❌ 不可达：连接被拒（端口没人监听）` | 这才是"引擎没起来/端口不对"：确认端口与进程 |
  | `timeout` | 1.5s 内没有首帧 | `⏱ 探针超时：1.5s 内没有首帧` | 端口是通的：引擎在 prefill 或**正在启动**；不代表主请求会失败 |
  | `reset` | 连接被对端断开 | `❌ 连接被断开` | 引擎可能刚崩/正在重启 |
  | `http-unimplemented` | HTTP 404/405/501 | `❌ 探针被拒绝：HTTP 404（端点未实现该探针请求）` | 该端点没有实现 `POST {base}/chat/completions`（探针与主请求同一个 URL） |
  | `http-auth` / `http` | 401/403、其它 4xx/5xx | `HTTP 401（鉴权被拒）` 等 | 端口是通的：按状态码排查密钥/路由 |
  | `other` | 其它网络错误 | `❌ 探针失败：其它错误（…）` | 按错误码排查，不要当成"引擎没起来" |

- **失败结论只保鲜 60 秒**（成功结论仍缓存 10 分钟）。这条是**真机误报的根因**：v0.6.13 早期版本的
  进程内备忘没有 TTL，进程启动时（引擎还没起来）留下的"不可达"被之后**每一个新回合**原样重放
  （真机 `web-server.log:413` 07:03:02 的真实探测 → `:416` 07:08:13、`:799` 10:13:58 两次重放，
  相隔 7 小时 10 分钟），而同一回合其实完全可用（`:803` 首帧 8.7s）。现在超过 60 秒会**重测**。
- **复核行**：如果预检判过"不可达"，而这一回合**真的出过首帧**，回合结束后日志会留一行
  `chat 预检复核 <taskId> 预检曾判不可达（reason=…），但本回合实际可用（首帧 Xs）——预检判据需复核`
  ——看到它说明"预检判据"该被质疑，而不是"引擎没起来"。

#### 预检读「引擎自述上下文」（v0.6.13）

本地端点预检时**额外读一次引擎自述**（`GET /props`，只读、不改配置）：

- llama.cpp 的 `/props` 通常返回 `default_generation_settings.n_ctx`（有的版本另有顶层 `n_ctx`/`n_ctx_train`）；
  其他引擎能读多少读多少（`max_model_len`、`context_length`、`model_info.*.context_length`），
  **读不到就跳过并说明**（不猜、不编造、也不据此判定端点不行）。
  `/props` 挂在根上，而 `baseUrl` 通常带 `/v1`，预检会先剥掉 `/v\d+` 再试，失败再退回原样。
- **什么时候会去打这个请求**：只有端点**自报了模型名**才打。llama.cpp 家族（含 llama-cpp-python/
  koboldcpp/LM Studio）总会在响应里回模型名或模型文件路径；回不了名的多半是"只实现了
  `/v1/chat/completions`"的网关或测试桩——它们不认识 `/props`，多打一个 GET 可能把对方打断
  （本仓 `test/e2e-web.js` 的 mock 就是这样被打挂的：它只按 `POST + JSON body` 解析）。
  跳过时结论里会写「引擎自述上下文：跳过（该端点未自报模型名，不确认它实现 /props）」，
  不会假装核对过。
- 结论会与配置**并排**写出来，同时出现在界面 banner、`web-server.log`
  （`预检 <模型> … 引擎自述上下文=… 配置=…`）与发送前的规模预告里：

  ```
  ⚠ 引擎自述上下文 32768 vs 配置 131072 —— 配置超出引擎能力，长上下文将直接被引擎拒绝
  ```

- 为什么这条必须有：真机实测配置 `contextWindow: 131072`、引擎只装了 32768，
  15,983 tokens 的 prompt 在 prefill 阶段就被引擎拒绝（`insufficient memory: the request exceeded
  available GPU memory … during prefill`）。此时**换预设、调小 `contextBudget`、调大 `timeout.*`
  都无效**——它们改不了引擎的 `n_ctx`；要么在引擎侧把上下文窗口调大
  （llama.cpp 的 `--ctx-size` / `--context-window`），要么把 `customModels.<名>.contextWindow` 改成 ≤ 引擎值。

#### 发送前的规模预告由预检实测推导（v0.6.13）

回合开始前的 `📏 本轮上下文 ≈ …` 预告，在**有预检实测**时按
`参考 prefill 耗时 × 本轮 tokens ÷ 参考 tokens` 线性外推，并在文案里注明这是外推、以及
"长上下文下引擎可能显著变慢"的实测差值（本机 16k tokens 首帧 53.7s，而按同一份预检外推只有 0.6s）——
只报乐观值会训练用户忽略这条告警。**只有拿不到预检数据**（端点不可达 / 不可判定）时才退回
"prefill 可能需数分钟至数十分钟"的保守文案；外推超过 60s（`PREFILL_SLOW_WARN_MS`）才告警，
且必须写出依据（预检实测值 + 本轮 tokens + 阈值）。

预检结论会出现在：回合开始时的界面 banner、`web-server.log`（`预检 <模型> …` 行）、
以及发送前的规模预告里。并且**按实测 TTFT 自适应**超时：首帧上限 = clamp(max(实测首帧×20, 参考prefill×5),
既有默认, 1800s)、无进展看门狗 = clamp(max(实测首帧×100, 参考prefill×20), 10min, 60min)；
**你显式配置的 `timeout.*` / `noProgressTimeoutMs` 永远优先**（显式 > 自适应）。

#### 本地模型：并发与内存（v0.6.15）

真机证据（v0.6.14，8081 的 `mtplx-qwen38-27b-optimized-quality`）：长任务中途被引擎拒绝——
`insufficient memory: the request exceeded available GPU memory (sustained critical memory pressure
during prefill; aborted before the allocator wall). The engine shed its caches and stays up; this
request failed.` 同一错误此前在 60091 的 35B 上也出现过 → **不是模型问题，是本机内存压力**。
观测到该回合此前有子代理在跑（13 轮 / 17 次工具调用）→ **父回合 + 子代理同时向同一本地引擎
发大 prefill**（各自要一份 KV cache）是主要来源。所以内核现在对**同一 `baseUrl`** 的本地端点
在途请求做**串行化/限量**：

- **默认 1 并发**：父回合、子代理（`task`）、**端点预检**（探针打的是同一个 `/chat/completions`）
  共用同一条**进程级 Promise 队列**，谁先到谁先跑，后到的排队（不是忙等，释放即移交名额）。
- **配置**（与 `timeout` 同级，写在 `config.json` 顶层）：

  ```json
  {
    "localConcurrency": 1,
    "localQueueTimeoutMs": 1800000
  }
  ```

  | 字段 | 默认 | 含义 |
  | --- | --- | --- |
  | `localConcurrency` | `1` | 同一本地 `baseUrl` 的同时在途请求上限。`0` = **显式退出串行化**（不限并发）；正整数上限 16；非法/负数回落 1 |
  | `localQueueTimeoutMs` | `1800000`（30 分钟） | 排队等待上限。超过即报**可见错误**（不重试、不死等），避免"看起来在跑、其实永远排不到" |

- **云端端点不受影响**：`baseUrl` 不是回环/内网（如 `api.deepseek.com`）时直接放行——不排队、
  不记日志、不增加任何延迟。`customModels.<名>.local: true` 可把经反代的本地端点纳入串行化。
- **可见性**：入队时写一行 `本地端点串行化：等待 N 个在途请求（端点，并发上限 1）`
  （WebUI 落 `~/.mingdao/logs/web-server.log`；CLI 写 stderr）；界面状态条/进度行显示
  `本地端点已串行化（防内存压力）`，发送前的 `📏 本轮上下文` 预告在**已有在途请求**时会加一条强警告
  `并发会加剧内存压力 … 建议减少子代理数量`。
- **排队超时的报错**（`code=LOCAL_QUEUE_TIMEOUT`）：
  `本地端点排队超时（等待 1800.0s，仍有 1 个在途请求，并发上限 1）：为避免内存压力已在本机端点串行化——可调大 config.localQueueTimeoutMs，或减少子代理/并行会话。`
- **引擎活着但丢了缓存**：上游文案含 `engine shed its caches and stays up` / `allocator wall` 时，
  错误分型会明确"**该引擎未崩溃**（自己丢弃缓存后继续运行）"、**不要重启引擎**，处置是
  压上下文（`contextBudget` / `/compact`）、减少并发、等它自行恢复后重试。这与"引擎崩了/连接被拒"
  （`ECONNREFUSED`、连接被断开）是**不同**的两种判定，后者才需要确认端口与进程。
- **排查步骤**（还遇到内存拒绝时）：
  1. 看 `web-server.log` 有没有 `本地端点串行化：等待 N 个在途请求`——有排队说明闸门在工作，
     若仍被拒绝，说明单请求本身就超了引擎内存（压 `contextBudget`，或让 `customModels.<名>.contextWindow`
     ≤ 引擎自述的 `n_ctx`，见上一节）；
  2. 确认没有多个会话/多个本地模型同时跑长任务（每个模型各占一份显存与 KV cache）；
  3. 临时把 `localConcurrency` 保持 `1`，并减少子代理数量（读只读子代理在本地模型下已不并行）；
  4. **不要**因为 `engine shed its caches and stays up` 去重启引擎——它没有崩；重启只会重新加载模型。

#### 内存/显存不足时的多级压缩 + 端点级学习（v0.6.26 §3.91，v2）

即使有串行化，本地引擎仍可能因**子代理并发 / 长解码 / 其他进程占显存**在 prefill 时拒绝请求：

```
insufficient memory: the request exceeded available GPU memory
(sustained critical memory pressure during prefill; aborted before the allocator wall).
The engine shed its caches and stays up; this request failed.
```

真机（10-18 / 10-19 / 10-26 三次同形态）证明 v0.6.18 的「一级压缩 + 一次重试」不够：
32,768 → 19,660 之后仍被拒绝，整回合直接失败；更关键的是**内核不记住**——下一回合又从
32,768 撞同一堵墙。现在对**本地端点**（`isLocalBaseUrl` 为真，或 `customModels.<名>.local: true`）
改为两级压缩 + 端点级学习：

| 动作 | 数值 |
| --- | --- |
| 第 1 级压缩 | 预算 `× 0.6`（例：32,768 → 19,660）、输出上限 `× 0.5`（8,192 → 4,096） |
| 第 2 级压缩 | 第 1 级仍失败 → 预算 `× 0.35`（32,768 → 11,468）、输出上限 `× 0.25`（8,192 → 2,048） |
| 下限 | 预算 **4,096**、输出上限 **512**（再低连系统提示 + 一轮工具结果都放不下） |
| 串行化加强 | 每次重试传 `localConcurrency: 1`（复用既有的 `acquireLocalSlot`），即便你配了 0/2 |
| 重试次数 | **硬性上限 2 次**；两级都失败即如实报错，绝不无限重试 |

> 两级比例都相对**本回合起手值**计算，不是逐级连乘——这样日志/文档里的数字一一对应，
> 不会被 0.6×0.35 悄悄压到连系统提示都放不下。

- **每次重试都可见**：界面与日志各一行
  `♻ 内存降级重试 第 1/2 次：…已压缩上下文（32,768 → ~19,660）、输出上限 8,192 → 4,096…`，
  第 2 级再来一行；回合成功时 `done.note` 追加两级链路、次数与最终结果
  （`↩ 内存降级重试（2 次，最多 2 次，已压缩上下文）：预算 32,768 → 19,660 → 11,468…`）。
- **两级都失败 → 端点级学习**：把**最后尝试的预算**写入 `<mingdao-home>/endpoint-limits.json`
  （键 = 归一化 `baseUrl`）：
  ```json
  {
    "version": 1,
    "endpoints": {
      "http://127.0.0.1:8081/v1": {
        "safeContextBudget": 11468,
        "learnedAt": "2026-10-26T01:00:22.000Z",
        "source": "memory-failure",
        "attempts": 2,
        "maxOutputTokens": 2048
      }
    }
  }
  ```
- **下一回合起手就用学习值**：该 `baseUrl` 的请求直接以 `safeContextBudget` 为预算
  （若配置预算本来就比它小，则用户配置优先），并在 `chat 预告` 里说明出处：
  `📉 该端点曾因内存不足降级，本轮预算 11,468（来自 2026-10-26 的失败学习；端点安全预算 11,468）`。
  同一进程内的后续回合会**重新读取**该文件，不必重启。
- **恢复策略（上调）**：连续 **3 次**「干净成功」（本回合无内存压缩、无中断/无进展/截断）后，
  学习值 `× 1.25`（+25%），上限 = 用户配置的预算；上调会写日志
  `📈 该端点已连续 3 次干净成功：内存安全预算上调 8,192 → 10,240（+25%）`。
  上调后若再撞内存墙，两级压缩仍失败会把它重新学下来——降级/恢复都基于真实结果。
- **学习文件坏/不可写不阻断会话**：读失败（损坏/权限）→ 打一条 warn，按"无学习值"继续，
  且**不覆盖**损坏文件（留待人工修复）；写失败 → warn + 降级，回合仍按正常内存失败文案收口。
- **失败建议与学习值一致**：错误文案不再给一个临时数字，而是
  `已把该端点内存安全预算记为 11,468（写入 …/endpoint-limits.json），下轮起手自动使用——config.contextBudget 也可手动调到 11,468。`
- **子代理继承**：父回合压缩后派出的子代理，请求直接使用父回合**当前生效**的压缩预算/输出上限
  （不再是压缩前的原预算）；子代理自己也会独立执行同一套两级压缩（两条路都在）。
- **云端端点不重试**：云 API 的 507/容量问题不是本地上下文能改的，压缩重试只会多烧一次请求；
  400/401/429 等非内存错误同样不触发该恢复。
- **判据单一来源**：`isMemoryPressureError`（协议层：507 / `insufficient memory` / `memory_refusal` /
  `allocator wall` / `engine shed its caches and stays up` / OOM 措辞）＋
  `describeUpstreamError(err, { isLocal })` 的 `recoverableByShrinking` 才决定是否重试。

### 用本地模型测 harness（测试者步骤清单）

> 这一段是**操作清单**，不是原理说明。按顺序做，能在几分钟内区分"端点不行"和"harness 不行"。

**第 0 步：确认引擎在跑、名字对不对**

```bash
curl -s http://127.0.0.1:8081/v1/models | head -c 400      # 端口按你的部署改
```

- 返回里应当看到**配置项名**对应的模型。若引擎回的是完整文件路径/别的名字（本机实测：
  配置 `MLocalModel3.6.2`，引擎回 `/Users/…/mLocalModel3.6.2.gguf`），预检会把两者都写出来——
  先确认"配的就是跑的那个"，再谈性能。

**第 1 步：先跑预检（一条命令看到 TTFT 与工具支持）**

预检在**每轮对话开始前自动执行**（仅本地端点），界面上会出现两行：

```
🔎 本地端点预检：✅ 稳定支持工具调用（3/3） · 首帧 1.22s · 参考 prefill 2000 tokens 9.71s · 引擎加载 …gguf
   自适应：首帧上限 600s、无进展看门狗 60 分钟（依据：预检实测 首帧 1220ms + 参考 prefill 9708ms）
```

同一条结论会落进 `~/.mingdao/logs/web-server.log`（`预检 <模型> <状态>(<toolState> N/M) ttft=… prefill2000=…`）。
看到这些就说明通路与能力都测过了；**不要**跳过这步直接放大任务。

**第 2 步：小任务验证通路**

```
帮我看看这个仓库的 README，列出三层小标题
```

验收标准：几十秒内出现正文；`web-server.log` 里有 `chat 首帧 <taskId> <秒>` 与每 30s 一行的
`chat 进度 <taskId> 已跑 …阶段=… 模型轮次=… 工具调用=…`；界面状态条上有「工具调用 N 次」（0 也要显示为 0）。

**第 3 步：按模块切分，再放大**

35B 级模型 + 131k 窗口做**全量仓库审计**时：上下文越大，prefill 越久（本机实测 35B Q4_K_M
约 4.9ms/token：2 万 tokens ≈ 1.6 分钟；13 万窗口 ≈ 10 分钟以上，且会顶满引擎内存预算）。
所以：

- 先用预设 `local-model`（`contextBudget` 65536）或自己在预设里调小 `contextBudget`；
- 一次只做一个模块/一个目录，别一次喂整仓；
- 真要长跑，把 `timeout.firstTokenMs` 调大（例如 900000）——但要知道**这只会让失败更晚被发现**，
  不会让 prefill 变快。

**第 4 步：认识四类"卡住"分别长什么样**

| 现象 | 内核会给什么信号 |
| --- | --- |
| 引擎没起来 / 端口不对 | 预检 `❌ 不可达：连接被拒（端口没人监听）`（`reason=refused`）；请求以 `网络请求失败：fetch failed` 报错（几秒内）。**注意区分**：`⏱ 探针超时`（端口是通的）/ `❌ 探针被拒绝：HTTP 404`（端点没实现该请求）都不是"引擎没起来"——见上面「端点预检」的失败原因表 |
| 引擎正在启动（端口刚 bind、模型在加载） | 预检会退避重试（300/700ms）；仍没等到首帧则记 `reason=timeout`——**它不代表本回合会失败**，主请求照常发起；若本回合真的出过首帧，回合结束后日志会写「预检曾判不可达 … 但本回合实际可用（首帧 Xs）——预检判据需复核」 |
| 连上但不发首帧 | 到 `timeout.firstTokenMs` 报「首 token 等待超限（Ns，本地模型长上下文 prefill 可能很慢）——可调大 config.timeout.firstTokenMs…」 |
| 有帧但长时间没新数据 | 到 `timeout.streamIdleMs`（默认 120s）报「流式响应空闲超限（Ns 无新数据）」 |
| 每轮都能返回、但什么都没做成 | 到 `noProgressTimeoutMs`（默认 60min，快端点自适应到 10min）报「连续 N 分钟没有任何工具调用、也没有新内容，已中止」，并附**中止时正在等待哪个工具/等了多久**；界面另有告警 banner（与 `capped` 跑满步数、`aborted` 你点的停止**区分开**） |
| 一直在等 `task` 子代理 | 进度行/状态条会写出**子代理自己的进度**（第几轮、几次工具调用、最后进展距今多久）；子代理有进展时父回合不会被判无进展，子代理真卡住则由**它自己的**看门狗先中止并把原因回传父回合 |
| 引擎装不下配置的窗口 | 预检读 `GET /props` 得到引擎自述上下文，与配置并排；配置超出即告警「配置超出引擎能力，长上下文将直接被引擎拒绝」（换预设/调 `contextBudget` 都无效） |
| 上游 4xx/5xx（模板/内存/鉴权…） | 错误里带**上游原文**并附一条可操作判断（例如"该端点的模板不接受当前 messages 形态"） |

**第 5 步：模型不支持工具调用时会怎样**

若预检判定 **不支持/不稳定**，或整回合 0 次工具调用：回合结束时界面会明确写出
「⚠ 本回合 0 次工具调用（共 N 轮模型请求 / M 步）：该端点看起来不返回 tool_calls」——
不会出现"看起来在工作、其实什么都没做"。此时换支持 function calling 的端点，或只把它用于纯问答。

### 文件访问边界（v0.4.1 P0 路径穿越防护）

read/write/edit/ls/glob/grep/undo 默认限定在**工作目录**内——auto 权限模式下，模型（或被提示注入
诱导）也无法读 `~/.ssh`、`~/.mingdao/credentials.json`（API Key 明文）等越界文件；`realpath` 逐级
校验防软链接逃逸。需要访问工作目录外时，显式加白名单：

```json
{ "fsAllowDirs": ["/home/you/projects/shared", "/tmp/build-output"] }
```

白名单目录同样受 `realpath` 校验（目录内的软链接指向白名单外仍拒绝）。

## 自定义 Provider 模块（非 OpenAI 兼容协议）

在 `~/.mingdao/providers/<name>.mjs` 导出：

```js
export async function createProvider(cfg) {
  // cfg: { name, baseUrl, apiKey, envHint, ... }
  return { name: 'my-provider', async chat(opts) { /* 返回流式响应对象 */ } };
}
```

`provider` 填模块名即生效。完整协议见 [PROVIDERS.md](PROVIDERS.md)。

## 辅助调用结构化输出与并行子代理

- 标题生成/记忆提取/路由分类器三类辅助调用走 `response_format: json_object`（maxTokens
  120→50、300→200、80→20），解析失败自动回退纯文本路径——不支持的网关静默兼容。
- `task` 子代理工具支持 `readOnly: true`：只读调研任务（read/ls/glob/grep/skill）自动并行
  执行（auto 权限模式下），写类任务仍串行。
- 调度器为**单守护进程**：`mingdao schedule daemon [status|stop]` 查看/停止；有任务时任意
  schedule 命令自动拉起，无任务自动退出（每任务一个 sleeper 进程的旧方案仅作兜底）。

## 持久状态文件的锁与原子写（v0.7.0 §1.3）

`~/.mingdao` 下的六类状态文件会被**多个进程同时写**（WebUI 服务、CLI、同步命令、守护进程、
并发会话）。单进程顺序调用看不出问题，但两个进程各拿一份旧快照做「读 → 改 → 写」时，后写者会
把前者刚写的字段整份覆盖——用户看到的是「我明明填了 Key/改了模型/学到的预算，过一会自己变回去了」。
v0.7.0 起这六处统一走 `src/atomic-write.js` 的既有原语：`withFileLock`（异步，请求路径）/
`withFileLockSync`（CLI）/ `atomicWriteFileSync`（tmp + fsync + rename + 目录 fsync）。

| 文件 | 锁 | 写入语义 |
| --- | --- | --- |
| `config.json` | `config.json.lock` | 锁内**重读磁盘**，只合并本次相对读入快照真正改变的字段；删除字段仍生效。`saveConfig(cfg)` 签名不变，返回 `{ok,error}`；WebUI 用 `saveConfigAsync` |
| `credentials.json` | `credentials.json.lock` | 锁内重读；`setStoredKey` 只改一把 Key。并发设两把不同 provider 的 Key 都会保留 |
| `model-cache.json` | `model-cache.json.lock` | 唯一读写入口 `readModelCache()` / `writeModelCache()`（`src/config.js`）；锁内重读再改，原子替换。写中崩溃只会留下旧版本或临时文件，**不会**留下半截 JSON |
| `endpoint-limits.json` | `endpoint-limits.json.lock` | 锁内重读整表、只更新本 `baseUrl` 那一条，再原子写；并发学习不同端点不会整表覆盖 |
| `ledger/<run>.jsonl` | `<run>.jsonl.lock` | 追加一行在锁内完成；哈希链 `prev = digestOf(本行)` 语义不变 |
| `net.jsonl`（出网日志） | `net.jsonl.lock` | 追加与轮转（按大小、原子替换）在**同一把锁**内完成；不再有无锁整文件重写 |

**写失败必须可见**：以上写路径失败时都会 `console.warn` 一条 `[MingDao] ⚠ …失败…`，并返回
`{ok:false,error}`（账本/出网日志降级不中断执行）。不存在「静默成功」或「静默吞掉」。

**并发证据**：`node test/state-locks.js`（16 路真子进程写 config、并发设 Key、写中 `kill -9`、
并发学习端点、并发账本/出网日志、注入 `EACCES` 的告警断言）；变异验证：
`node test/mutate/batch69-state-locks.mjs`。

## 账本来源签名（v0.6.11：`mingdao ledger --sign-key`）

哈希链 + 封条证明的是「这份账本自写入后没被改动、尾部没被截断」，但它们的全部输入都来自
账本自身、算法（sha256）是公开的——**改内容 + 逐行重算 prev + 改写封条**之后照样逐项吻合
（实测复现，见 `docs/internal/AUDIT-v0.6.1-第三方报告登记.md` §3.45）。来源签名补上的是另一半：
「这条账本是不是**持有本机那把密钥**的一方写的」。

```bash
mingdao ledger --sign-key                 # 查看密钥状态（只显示公钥与指纹，绝不回显私钥）
mingdao ledger --sign-key --generate      # 生成密钥 → <home>/ledger-key.json（权限 600）
mingdao ledger --sign-key --generate --force   # 覆盖已有密钥（会让旧账本变成"另一把密钥签发"，先备份）
mingdao ledger verify <runId>             # 链/封条 + 来源签名（默认用本机密钥验签）
mingdao ledger verify <runId> --key <文件>     # 用指定公钥验签（本模块密钥文件，或 PEM/SPKI 公钥）
```

- **算法 ed25519**（`node:crypto` 原生，零新增依赖）：非对称，公钥可以交给第三方复核，
  对方能验证「由那把密钥签发且未被改动」，但**不能**补签一份新账本。HMAC 做不到这一点——
  它的验证密钥就是签名密钥，把审查权交出去等于把伪造能力一起交出去。
- **密钥文件** `<home>/ledger-key.json`：权限 600、原子写、**绝不进 `config.json`、凭证库
  （`credentials.json`）与仓库**。不并进凭证库是因为 `key remove` / `key import` 会全量重写它，
  顺手一次就会把签名密钥清掉、让全部历史账本变成"另一把密钥签发"。
- **默认开启**：新账本在首次收尾时若本机还没有密钥会**自动生成**并签名（可选签名在合规上等于
  没有签名）。封条里带 `sig{alg,keyId,value}`，`run.end` 链内带 `sigKey`（公钥指纹）。
- **`run.start.permissionSource`（v0.6.17 §3.64，v0.6.24 §3.89 补全 worker/REPL）**：记录本回合
  生效权限的**来源**。`permission` 仍是生效值，两者分开记——单看生效值无法回答「是谁定的」。
  **完整枚举**（`src/ledger.js` 的 `PERMISSION_SOURCES`；缺失/非法一律写 `null`，不猜）：

  | 值 | 含义 |
  | --- | --- |
  | `explicit` | 用户/调用方在**本回合交互**里显式选择（WebUI 权限档） |
  | `preset` | 预设声明并被采纳的 `permission`（已过反提权判定） |
  | `config` | `config.json` 的 `permission` |
  | `cli` | 前台 CLI 显式参数（保留值；`mingdao run --permission` 属后台任务，按下面的 `job` 记） |
  | `job` | **后台任务/调度**的任务规格显式指定 `permission`（`mingdao run --permission ...`、`schedule add --permission ...`）。v0.6.24 §3.89 新增；刻意不复用 `explicit`，避免与「用户跑的时候按了权限档」混淆 |
  | `default` | 以上都没有，落到内置缺省 `ask` |

  **各入口取值口径**：

  | 入口 | 写入值 | 时机 |
  | --- | --- | --- |
  | WebUI | `explicit` / `preset` / `config` | 显式权限档 → `explicit`；预设声明 → `preset`；都不发 → `config`（`resolveTurnPermission` 的既有语义，配置缺字段也归 `config`） |
  | CLI 单次问答 | `preset` / `config` / `default` | `--preset` 声明 permission → `preset`；`config.permission` 存在 → `config`；否则 → `default` |
  | 后台 worker / 调度 | `job` / `config` / `default` | 任务规格（含 `mingdao run --permission`、schedule 的 `permission`）显式指定 → `job`；否则 `config.permission` → `config`；都没有 → `default`。worker 的 `ask → readonly` 降级只改生效值，来源仍按上述口径记 |
  | REPL | `preset` / `config` / `default` | 启动时 `--preset` 已声明 permission → `preset`；否则 `config`（有 `permission`）/ `default`（无）。会话内 `/preset` 且预设 permission 被采纳 → `preset`；仅换提示词/工具白名单的预设不冒充来源，沿用切换前的值。当前没有 `/permission` 命令 |

  `LEDGER_VERSION` 不变；旧账本没有该字段照样 `verify` 通过（`show` 只是少一行可选的「权限来源」）。
- **`ledger verify` 的三种结论**（前两者退出码 0，第三者非 0）：

  | 结论 | 含义 | 退出码 |
  | --- | --- | --- |
  | 链完整 + 签名有效 | 由持有该密钥的一方写入，且内容/封条自签名后未被改动 | 0 |
  | 链完整但无签名 | 写于启用签名之前的老账本（或签名证据被整体抹除，两者本项无法区分）——只证明哈希链完整 | 0 |
  | 链完整但签名无效 | 内容被改写后重算过链，或换了一把密钥签发（含"本条账本来自另一台机器"） | 非 0 |

  另有第四态「签名无法校验」（本机/`--key` 没有对应公钥）同样非 0——**不能确认来源**不等于通过。
- **诚实边界**：私钥与账本同机同权限，能改账本的对手通常也能读私钥，本层不防同权限的本机对手；
  不含可信时间戳，不等同于审计级不可否认；私钥丢失后历史账本只能报"由另一把密钥签发"。

## 月度费用报告

`mingdao cost` 控制台速览；`mingdao cost report [YYYY-MM|all]` 导出 Markdown 报告
（按模型分账、每日费用柱状图、缓存命中率、Batch 子项），文件落当前目录
`mingdao-cost-report-<月>.md`。数据源为 cache-stats.jsonl（含缓存折扣与 Batch 半价的真实口径）。


## 开发工具：变异验证的 fail-safe

`node test/mutate/run.mjs` 启动时会先自检残留标记（能自愈的自愈，冲突/在飞则拒绝），
并用 `test/mutate/.generated/mutate.lock` 做互斥；详见 `test/mutate/FAILSAFE.md`。
手工自检：`node test/mutate/check.mjs`（`--allow-dirty` 可放行脏工作树）。
