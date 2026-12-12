# v0.11.1 修复方案（基于 v0.11.0 两份审计 + 上版遗留 P2）

> 基线：v0.11.0（`d45df0d`）
> 依据：`0.11.0审计/MingDao-Harness-v0.11.0-审计报告.md`（1049 行，C×2 / H×8 / M×10 / L×若干 + 11 维度评估）
> 与 `0.11.0审计/MingDao-harness-v0.11.0-AUDIT.md`（715 行，C-01/C-02 / H-01~H-04 / 14 节）
> 附 PoC：`poc-appmode-replay.mjs`、`verify-runbash-quotes.mjs`、`verify-runbash-timeout.mjs`、`verify-hook-echo.mjs`、`verify-cmd-arrow.mjs`
> 原则：v0.11.1 只收**正确性/安全/门禁**；架构拆分留 v0.12.0（拆分本身不改行为，但风险与验证成本远高于一个 patch 版本）

---

## 0. 两份审计的交叉共识（都已在本机代码复核）

| 共识 | 报告1 | 报告2 | 我在代码里看到的 |
| --- | --- | --- | --- |
| **应用模式多轮协议块从未落盘** | C-1（P0） | DC/集成缺陷 | ✅ `app-mode-run.js:160` 只落 `r.text`，`r.blocks`/`signature` 全丢；且 `out.blocks` 的 `type` 已被改写成非协议名 |
| **bash 非零退出仍 `ok:true`** | H-7（P1） | C-01（P0） | ✅ `bash.js:346/371` 都是 `ok: !timedOut`（只覆盖超时维度） |
| **Windows 含引号命令被破坏** | C-2（P0） | 间接（Windows 套件红） | 需 Windows 复现；`spawn(cmd.exe,[...数组])` 会转义 `"` → `\"` |
| **agent.js 双巨型函数** | H-1 | H-01 | ✅ 2220 / 1707 行 |
| **覆盖率门禁关闭 + 基线陈旧** | H-2 | 测试节 | ✅ `COVERAGE_GATE=1` 才是开 |
| **变异盲区阈值 13 > 实测 8** | H-5 | — | ✅ `ci.yml:449 --fail-over 13`，实测盲区 8 |
| **`latest_reminder` 未接线** | H-4 | — | ✅ 除 `deepseek-app.js` 自身外零调用 |

---

## 1. v0.11.1 范围（P0 → P1，共 6 组）

### A. 应用模式往返（C-1，P0）
- `deepseek-app.js#applyAppEvent`：新增 `out.rawBlocks`，`content_block_start` 时**原样深拷贝** `ev.content_block`（保留 `type`/`id`/`tool_use_id`/`kind`/`signature`/未知字段），`content_block_delta` 把文本累积到对应原始块；
- `app-mode-run.js:160`：落盘改 `content: r.rawBlocks`（数组），空则回退 `r.text`；
- **往返集成测试**：真实 SSE 帧 → `streamAppChat` → 落盘 → `buildAppMessages` → 断言第二轮 `messages` 含 `server_tool_use` + `signature` + `web_fetch_tool_result`；
- `docs/DEEPSEEK-APP-API.md` 的「已知未覆盖」条目更新。

### B. bash 工具结局（C-01 + C-2 + H-8，P0）
- `ok: !timedOut && (code ?? 0) === 0`（两处出口，`code` 为 `null` 时按失败）；
- Windows 分支改 `spawn(command, { shell: true, ... })` 或 `windowsVerbatimArguments: true`（按报告建议二者择一，以实测为准）；
- 测试：非零退出 → `ok:false`；含双引号命令；含空格 exe 路径（用 `JSON.stringify(process.execPath)`）；
- 三项 Windows 测试可移植性：`hooks-hardening` 的 `echo '{...}'` 改 `process.execPath -e`；`smoke` 的 `readAllCmd` 给路径加引号；`link-support` 的 `probeSymlinkSupport` 与 `makeLink` 判据一致；
- `test/run-all.mjs:154` 消除 DEP0190。

### C. 上版遗留 P2（用户点名）
- 事件读放大：末条事件 >64KB 时不再全量同步读（扩大尾窗/二分定位）；
- `repair` 边界：尾部残行可裁可修（v0.11.0 已改 reject→裁尾，本轮补边界用例）；
- `sync-server` 引导码：专用 0700 目录 + `flag:'wx'`（防符号链接覆盖/泄露）；
- `schedule`：HH:MM 越界校验（v0.11.0 已改 `parseAt`/`hasAfter`，本轮补越界断言与文档）。

### D. 门禁与发布工程（H-2/H-3/H-5/H-6 + C-02）
- `ci.yml`：加 `permissions: contents: read`、`concurrency`、`timeout-minutes`；Action 按 SHA 钉（至少 `actions/checkout`）；
- **3 个新套件入 CI**（报告 C-02 指出未接入；其中 2 个 Windows 实跑红 → B 组修好后自然绿）；
- 变异盲区 `--fail-over 13` → **8**（实测值，只许降）；
- `install.sh`：镜像源钉版本 + SHA-256 校验，禁止 `master` 直装。

### E. 覆盖率（H-2，用户点名"闸门重开"）
- 重新生成基线（srcFiles 101）并修 `coverage-report.mjs` 过期注释；
- **前置条件**：子进程覆盖聚合稳定（三次同树差 ≤0.2pp）→ 满足后 `COVERAGE_GATE=1` 进 CI；
- 若稳定条件不满足 → **不强行开**，改为"报告 + 棘轮差异告警"，并在发布说明写清原因（宁可诚实，不要假闸门）。

### F. 结构与文档（H-1 + M-4/M-5/M-7）
- `ALLOWED_LONG_FUNCTIONS` 同步到 v0.11.0 实测值（2220/1707/986/673）——**把已取得的下降锁进基线**；
- `mingdao app` 补两份 README；修 npm 包内 README 死链；修正 6 处 `v0.9.2` 未发布版本引用。

---

## 2. 明确不在 v0.11.1

| 项 | 理由 | 去向 |
| --- | --- | --- |
| `agent.js` / `app.js` 架构拆分 | 拆分本身不改行为，但涉及主循环与前端全局脚本，回归面巨大；审计自己也把它列为 v0.12.0 | **v0.12.0**（分阶段：先拆 runTurnInner 四阶段，再拆 app.js 模块群） |
| Web 流式渲染 O(n²)、对比度、focus-visible、能力面板 | UI 改动需要截图基线 + 人工验收，混进 patch 会放大风险 | v0.11.2 |
| WebUI 接 Files/ASR/TTS（H-02） | 新能力，属 minor | v0.12.0 |
| 默认沙箱 off 的平台方案（M-10） | 需要 Windows/macOS 隔离方案调研，不能拍脑袋 | v0.12.0 调研 |

---

## 3. 验收标准（v0.11.1 DoD）

1. C-1 往返测试全绿（第二轮 messages 含 `server_tool_use`/`signature`/`web_fetch_tool_result`）；
2. `bash` 非零退出 `ok:false`，Windows 引号/空格路径有回归断言；Windows 67 套全绿（或明确记录不可移植项）；
3. 三个 P2 各有行为测试 + 变异守卫；
4. `ci.yml` 权限/并发/超时就位，3 个新套件在 CI 中运行，盲区阈值 8；
5. 覆盖率：基线刷新；若开闸门，需三次稳定证据；若不开，写清原因；
6. 全量门禁绿：run-all 67+、变异全中、typecheck/strict/preflight/smoke/doc-lint；
7. 发布说明逐条注明"修了什么 / 未修什么 / 未验证什么"。

---

## 4. 关于"架构拆分"的实话

用户点名的 `agent.js` / `app.js` 拆分，我建议**放到 v0.12.0 且分三段**：
1. `runTurnInner` 抽 `callModel / execToolBatch / accountRound / finalize`（纯搬运，行为不变）；
2. `app.js` 按 send/SSE、渲染、侧栏、设置、面板拆 ESM 模块，并**同步纳入 `checkJs`**；
3. 拆分完成后再开 `COVERAGE_GATE=1`（拆小了才测得动）。

**理由**：这两个文件是"每次发布都要跑 67 套 + 928 条变异"的风险中枢；把它们和 P0 正确性修复放同一个 patch 里，等于把不可回退的风险叠加。v0.11.1 先把**测试能锁住的行为**修对，v0.12.0 再动结构——这样拆分时才有回归网。
