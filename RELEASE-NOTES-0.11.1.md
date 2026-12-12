# MingDao Harness v0.11.1 发布说明

> 状态：**待发布**（tag `v0.11.1`）
> 主题：**v0.11.0 两份审计的 P0/P1 收口 + 上版遗留 P2 + 覆盖率闸门恢复**
> 性质：**patch，纯修复**（不新增能力）
> 依据：`0.11.0审计/MingDao-Harness-v0.11.0-审计报告.md`（1049 行）、`0.11.0审计/MingDao-harness-v0.11.0-AUDIT.md`（715 行）、
> 5 个 PoC 脚本、`docs/PLAN-v0.11.1.md`

---

## 1. 两条 P0：我们上一轮"只修了一半"

### 1.1 应用模式多轮：协议块与 `signature` 从不落盘（审计 C-1）

- 聚合层确实拿到了 `signature`，但**落盘只写纯文本**（`app-mode-run.js:160`）；
- 回放端的数组分支因此**永不命中**；且 `out.blocks` 的 type 被改名成 `tool_use`/`search_result`/`fetch_result`
  （**直接落盘也仍然错**，协议要求 `server_tool_use`/`web_search_tool_result`/`web_fetch_tool_result`）；
- 官方明确：丢了不报错，但**之前读过的网页不再进入上下文** → 追问答案退化、重复搜索计费；
- 测试给的是**假保证**：读取端用合成数据断言，写入端从没测过。

**修**：`applyAppEvent` 新增 `out.rawBlocks`（原样深拷贝 `content_block`，不改名、保留未知字段），
`text/thinking/signature` delta 按 index 回填；成功回合落盘数组；新增**往返集成测试**
（真实 SSE → `streamAppChat` → 真实会话落盘 → 第二轮 `runAppModeChat` 请求体断言含 `server_tool_use`/`signature`/`web_fetch_tool_result`），
并接入 CI。

### 1.2 `bash` 工具把失败命令报告为成功（审计 C-01 / H-7）

v0.11.0 只修了"超时"维度，**非零退出码仍然 `ok:true`** → 模型会把失败的构建/测试/部署当成功继续推进。

**修**：两处出口 `ok = !timedOut && code !== null && code === 0`；forceTimer 兜底也判失败。
新断言：`exit 1`、不存在的命令、超时 → `ok:false`。

---

## 2. P1 修复

| 项 | 内容 |
| --- | --- |
| **Windows 引号缺陷**（C-2） | `spawn('cmd.exe',[...])` 会被 Node 转义成 `\"`，cmd 不认 → 含引号命令输出污染/失败、含空格 exe 路径失败。win32 改 `spawn(command,{shell:true})` 单字符串；POSIX 分支未改 |
| **Windows 测试可移植性**（H-8） | hooks-hardening 用 `execPath -e` 造 JSON；smoke 的 exe 路径加引号；link-support 改真实建链探测；`run-all` 消 DEP0190 |
| **`latest_reminder` 接线**（H-4） | 此前实现但零调用。现以官方独立 `role:'latest_reminder'` 消息注入本轮 user 前（幂等），联网搜索拿到当前日期/地点/语言 |
| **模型回落可见**（M-9） | Web banner + `done.model`；CLI 一行提示；`--json` 带 `model/fellBackFrom` |
| **结构基线同步**（H-1） | 2220 / 1707 / 986 / 673 写入 `ALLOWED_LONG_FUNCTIONS`，锁住 v0.11.0 的下降 |
| **CI 硬化**（H-3/H-5/C-02） | `permissions: contents:read`、`concurrency`、job 90min / 变异 60min、4 个 action 按 SHA 钉；3 个新套件 + `app-mode-roundtrip` 入 CI；变异盲区阈值 **13 → 8** |
| **安装供应链**（H-6） | `install.sh` nvm 钉 `v0.40.1` + 内置官方 SHA-256，**先校验后执行**；镜像源显式 opt-in |
| **文档**（M-4/M-5/M-7） | 两份 README 补 `mingdao app`；npm `files` 补文档修死链；`v0.9.2` → 实际版本（6 处注释 + 3 处文档） |

## 3. 上版遗留 P2（四项）

| 项 | 修法 |
| --- | --- |
| 事件读放大 | 末条事件 >64KB 时反向尾窗扫描、只补读前缀；追平轮询只 `stat`。测试用 70KB 末条事件 fixture 计数读取字节：冷读 <全文件一半、追平 0 字节、append 校验 <一半 |
| `repair` 边界 | 返回加 `skipped`；尾 1 行坏→裁尾；**中间坏行拒修**（不裁有效数据）；无换行/空文件幂等 |
| `sync-server` 引导码 | 0700 专用目录、0600 文件、`flag:'wx'` 独占、属主与符号链接校验、EPERM fail-closed；读取侧 `O_NOFOLLOW` |
| `schedule` 越界 | `hour∈[0,23]`、`minute∈[0,59]`；`--at` 缺值/越界非零退出且不落盘 |

## 4. 覆盖率闸门恢复（审计 H-2）

- 基线重生成：`srcFiles 94 → 101`，`code-lines 19746/27239(72.5%) → 23649/30916(76.5%)`；
- **三次同树实测**：76.5 / 76.5 / 76.5%（23654/23651/23649 行，极差 **0.02pp** ≤ 0.2pp 门槛）；
- CI 恢复 `COVERAGE_GATE=1`（采集前清空 `.coverage`、失败打 `::error`、三口径仍全量输出）；
- **反证**：基线人为 +0.5pp → GATE exit 1、不设 GATE exit 0；覆盖数据缺一半（52.2%）→ GATE exit 1。

## 5. 门禁

| 门禁 | 结果 |
| --- | --- |
| typecheck / typecheck:strict | 0 / 0 |
| preflight / doc-lint | ✓ / ✓ |
| smoke（私有 TMPDIR） | ✓ |
| `run-all` | **68 套 / 68 通过** |
| `mutate:shard` | **4 片全中，953 条** |
| coverage | **76.5%**（闸门已恢复） |

## 6. 未验证 / 边界

- **Windows 行为只能靠 CI windows 腿验证**（引号/空格路径、4 个原本红的套件）；
- **覆盖率基线是 macOS + Node 24 实测，CI 是 Linux + Node 20**：首跑若因平台/V8 差异点红，按
  `docs/DEVELOPER.md §7.4` 用 **CI 实测值重建基线**（不是回退闸门）；
- `agent.js` / `app.js` **架构拆分不在本版**（按方案留 v0.12.0：先拆主循环四阶段，再拆前端模块群，最后开覆盖率闸门）；
- Web UI 的流式渲染 O(n²)、WCAG 对比度、`:focus-visible` → v0.11.2；
- WebUI 接 Files/ASR/TTS（审计 H-02，新能力）→ v0.12.0。

## 7. 回滚

- 无数据格式变更；会话/账本/事件日志格式不变，可直接降级到 v0.11.0；
- 新增的 `test/app-mode-roundtrip.js` 与 CI 步骤不影响运行时；
- 若 `COVERAGE_GATE=1` 在 CI 上误红：**先按 §7.4 重建 CI 基线**；确属平台噪声再临时 `COVERAGE_GATE=0` 并在发布说明记录原因（不许静默关）。
