# Pack API 变更日志（Changelog-PACK）

只记录 **Pack API**（`pack.json` / `pack.mjs` / 约束引擎 / `ctx.llm()` / CLI）的契约变更。
产品功能变更见根目录 `CHANGELOG.md`。

兼容策略：同一 major 内向后兼容（minor 只增不改）；支持窗口 = 最近 2 个 minor。
任何改动必须同步更新 `PACK-API.md` 与兼容性矩阵。

## v1.2（2026-12-31，随内核 v0.16.0）— 受控能力面落地 + permissions 强制（A-3/E-1 第一刀）

**兼容性**：只增不改。旧 Pack 不使用新能力时行为不变；直接 node 访问仍不受约束（同进程）。
新增 `permissions` 强制只作用于受控 API；新增 CLI flag `--isolation`。

- **受控能力面实现并强制**：`createPack(ctx)` 与工具 `run(args, toolCtx)` 现在提供
  readJson / writeJsonAtomic / fetch / env / audit / storage（+ 既有的 `toolCtx.llm`）：
  - `permissions.fs`：目录/文件前缀（相对 packDir；支持 `~` / `$HOME` / `<home>` / `$PACK_DIR`；
    声明末尾 `/**`、`/*` 按目录前缀处理）；realpath 后按路径分隔符边界比较；`..` 越界、符号链接逃逸拒绝；
  - `permissions.net`：精确 host 或 `*.example.com` 通配（通配不匹配裸域），仅 http/https，
    重定向手动逐跳复检；未声明域直接拒绝且**不调用 fetch**；
  - `permissions.env`：键名精确匹配（区分大小写）；
  - 未声明/空数组 = 全部拒绝（fail-closed）；非法声明项忽略并加载告警；
  - 拒绝统一返回 `{ok:false, code:'PACK_PERMISSION_DENIED', error, capability, requested, declared}` +
    `console.warn` + `audit.jsonl`（`kind:'pack-permission-denied'`）。
- **装载期 `ctx.llm` 更正**：明确抛错（`code:'PACK_CTX_LLM_UNAVAILABLE'`）并指向工具执行期 `toolCtx.llm`；
  此前文档写成 `ctx.llm()` 可调用，与实现不符。
- **`ctx` / `toolCtx` 补齐**：`ctx.cfg` = 生效配置的脱敏深冻结快照；`ctx.storage` 位于
  `<MINGDAO_HOME>/packs/<name>/data`（独立于 permissions.fs）；工具期包装层实时转发 `signal` 等 getter、
  保持冻结且不泄漏 permission/spawnTask/provider/io。
- **告警口径更新**：从「permissions 只是声明、内核不据此强制」改为「受控 API 已强制；直接
  `import node:fs` / 全局 `fetch` / `process.env` 仍与宿主同进程、不受内核约束」。静态扫描把
  `ctx.fetch(` / `toolCtx.fetch(` 视为受控 API（不计直接全局 fetch）。
- **CLI**：`mingdao pack verify <dir> --isolation` 输出纯静态隔离等级报告（不执行 `pack.mjs`）；
  `--runtime` 先打印同一份静态报告，再走既有运行时契约校验（**会执行 `pack.mjs`**，H-9 语义不变）；
  不带 flag 的输出与行为不变。
- **参考 Pack**：新增 `examples/packs/tcm-intake`（十问完整性、跨患者必填、结论性措辞拦截、受控 API、`eval/cases.json` 样例）。
- **仍未实现（诚实边界）**：进程级隔离（worker/子进程）、直接 fs/fetch/env 拦截、
  `permissions.fs` 与 `config.fsAllowDirs` 交叉校验、受控 fetch 的 SSRF/出网闸门与账本 `purpose` 强制入账、
  注册表签名、storage 加密。详见 `PACK-API.md §10`。

## v1.1（2026-09-11，随内核 v0.6.0）— 约束引擎勘误与收紧

**兼容性**：`result-forbid` 属**补实现**（PACK-API.md 的 v1 表格本就列出它，但 kind 集合与引擎都没有）；
pattern 校验收紧会让**本来就写错**的 Pack 从「静默装载成功」变为「装载失败」——这是刻意的行为变更，
下面说明理由。正常写法不受影响。

- **修 fail-open**：`arg-forbid` 给了非法正则时，求值失败 → `re` 为 null → 红线**永不命中**，
  且不进 `invalid`、装载也不报错。作者以为有红线、实际没有——这与约束引擎自己声明的
  「fail-closed：求值异常一律按阻断处理」直接矛盾。`output-forbid` 的同类情况则是被丢进
  `invalid` 后从生效集合消失，同样是红线静默消失。现已改为：装载时拒绝坏 pattern；
  运行期对作用域类 kind（`arg-forbid`/`result-forbid`）按 fail-closed 只阻断该工具并说明配置有误。
- **修「缺 pattern 比写的严」**：缺失 pattern 会退化成 `new RegExp('')`（匹配一切），
  即「忘了写」变成「该参数任何取值都拦」，且理由印出 `/undefined/`。现由装载校验直接拒绝。
- **补 `arg-forbid` 的 `arg` 必填校验**：此前只校验 `tool`，漏写 `arg` 时引擎读 `args[undefined]`
  并与字符串 `"undefined"` 做匹配，属于「看起来在跑、其实判错对象」。
- **实现 `result-forbid`**（契约已列、实现缺席）：结果序列化后命中 pattern 即拒绝该结果并要求重采。
- **kind 集合单一来源**：`packs.js` 曾另有一份 `CONSTRAINT_KINDS` 副本，已与引擎 `KINDS` 漂移；
  现统一为引擎那一个（`CONSTRAINT_KINDS` 保留为别名）。
- **契约缺口登记**：`require-citation` 与 `mingdao constraint test <pack>` 在 PACK-API.md 中列出但
  尚未实现，已在 `PACK-API.md §4.1` 明确标注「请勿依赖」，不再作为承诺留在文档里。

## v1（2026-09-11，随内核 v0.5.0 冻结）

**首次冻结。** 范围：

- `pack.json` manifest：`apiVersion` / `name` / `version` / `engines.mingdao` / `permissions` / `contributes`
- `pack.mjs` contributions：`tools` / `promptSections` / `constraints` / `memorySchema`
- 约束引擎 kind：`tool-deny` / `tool-arg-require` / `arg-forbid` / `output-forbid` / `completeness` / `confirm`
- 约束执行时机：PreToolUse / PostToolUse / 输出前
- `ctx.llm()` 统一模型出口（自动入账 + 四维归因）
- CLI：`mingdao pack list|verify|new|info|test`
- 兼容窗口：内核 0.5.x / 0.6.x 支持 `apiVersion: 1`

**已拍板的三条约束**（见 `PACK-API.md` §9）：Pack 不得覆盖内置 Provider；`block-and-rewrite` 计费归 Pack；Pack 内 `fetch` 允许但需白名单 + 入账 + 静态告警。
