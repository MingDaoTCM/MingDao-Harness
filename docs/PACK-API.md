# 垂域 Pack API v1（草案）

> 状态：**v1 已冻结（2026-09-11，决策已确认）**，随 v0.5.0 发布生效。本文是上游与下游之间的接口契约。
> v0.16.0 增量：`ctx` / `toolCtx` 的受控能力面（readJson / writeJsonAtomic / fetch / env / audit / storage）
> **已实现并按 manifest.permissions 强制**（fail-closed）；`pack verify --isolation` 输出隔离等级报告。
> **诚实边界**：受控 API 强制 ≠ 进程沙箱——pack.mjs 仍与宿主同进程，直接 `import node:fs` / 全局 `fetch` /
> `process.env` 不受内核约束（见 §1.1、§2、§10）。Pack API v1 只增不改。
> 变更纪律：v1 冻结后，minor 版本只增不改；任何改动必须同步更新本文 + `internal/CHANGELOG-PACK.md` + 兼容性矩阵。
> 定位：让垂域团队（中医、法律、教育、制造、政务…）**不修改内核源码**就能做出可私有化、可审计、受约束的智能体。
> 关联：`internal/STRATEGY-0.5.md`（战略）、`DEVELOPER.md`（现有扩展点）、`CONFIG.md`（配置）。

---

## 0. 为什么需要 Pack（下游实证）

`Deyi-TCM-Harness` 今天把整个中医域逻辑写进了 `<home>/providers/dify.mjs` 的 `chat()` 里。这不是下游的错——是上游缺抽象。由此造成的损失：

| 应有的能力 | 现状 |
| --- | --- |
| 权限引擎门控 | 域内「工具」是 `chat()` 里的正则匹配，绕过 `permissions.js` |
| 审计追溯 | 不写 `audit.jsonl` |
| 费用与护栏 | 域内模型调用硬编码 `usage: 0`，不计费、不触护栏 |
| UI 工具卡片 / 流式思考 | 只能手工 `onDelta({text})` |
| 独立版本与兼容 | 整文件覆盖，无 `apiVersion`、无 CI 校验 |
| 记忆 / 技能 / 预设复用 | 全部用不上 |

**Pack 就是把这个缺口补上**：把垂域能力变成内核的一等公民，与内置工具走同一条链路（权限 → 审计 → schema 瘦身 → 费用归因 → 约束校验）。

---

## 1. 目录与文件

```
<pack-dir>/
  pack.json          # manifest：身份、版本、兼容窗口、贡献声明（可静态校验）
  pack.mjs           # contributions：导出 createPack(ctx) → { tools, ... }（按需）
  prompts/*.md       # 可选：提示词段
  skills/*/SKILL.md  # 可选：随包技能（复用现有 SKILL.md 格式）
```

安装位置（三级遮蔽，优先级高者胜）：
1. `<项目>/.mingdao/packs/<name>/`（项目级，私有）—— **默认不挂载，需先信任**（见 §1.1）
2. `<MINGDAO_HOME>/packs/<name>/`（用户级）
3. 包内 `packs/`（内置，仅官方参考实现使用）

`config.json` 声明：

```jsonc
{
  "packs": [
    "./packs/tcm",                          // ① 直接指向 Pack 目录（该目录下有 pack.json）
    "./packs",                              // ② 或指向"装着若干 Pack 的根目录"（扫其子目录）
    "npm:@mingdao/pack-legal",              // npm 包（需 --allow-npm）
    "https://example.com/pack-tcm.tgz"      // 归档（需 --allow-remote + sha256）
  ]
}
```

> 两种形态**都支持**（v0.6.2 起）。此前实现只认形态②（一律当根目录扫子目录），
> 而文档与 `MIGRATION-DEYI-v0.5.md` 写的都是形态①——于是**按文档声明的 Pack 一个都发现不了**。
> 顺带修掉 `mingdao pack list` 硬传 `{}` 读不到 `config.packs` 的问题（代码审计 P2-4）。

### 1.1 项目级 Pack 的信任门（v0.6.2 起，**行为变更**）

**项目级 Pack 默认不挂载。** 必须先显式信任：

```bash
mingdao pack trust <项目目录>      # 记录当前内容指纹为已信任
mingdao pack untrust <项目目录>    # 撤销
mingdao pack list                 # 未信任的显示「⛔ 未信任（不挂载）」+ 开启命令
```

**为什么**：`pack.mjs` 是 `await import()` 进来的——**同进程、完整 Node 权限**。而项目级
目录来自工作目录，等于「`git clone` 一个不可信仓库 → `cd` 进去 → 跑任意 `mingdao` 子命令」
就会执行仓库里的任意代码：可读 `~/.mingdao/credentials.json`、可出网外传、可读 bash 工具
专门过滤掉的敏感环境变量（`bash.js` 的环境变量黑名单在**进程内代码**面前毫无意义），
而且**与 `permission` 模式（`ask` / `readonly`）完全无关，也不会询问用户**。
这不是假想威胁：它是一条只需一次 clone 就能完成的本地代码执行路径。

**信任模型**（与 `mingdao skill trust` 同一套「内容指纹」口径）：

- 指纹 = 目录内全部文件的逐文件 sha256 再聚合（与技能复用同一实现 `skillDirHash`）；
- **指纹变化即自动失效**，需重新 `trust`——改过一行就等于没信任过；
- 目录键按 `realpath` 归一。否则 macOS 上 `/tmp` → `/private/tmp` 这类符号链接会让
  「trust 记一个路径、运行时查另一个路径」，信任看起来完全不生效
  （这是 CLI 端到端实测抓到的，单元测试因两处用同一字符串而漏掉）；
- 信任表在 `${MINGDAO_HOME}/pack-trust.json`，权限 `0600`。

`config.packs` 里**显式声明**的目录**不受此门限制**——那是用户自己写下的授权，
与「工作目录里恰好躺着的东西」性质不同。用户级（`${MINGDAO_HOME}/packs/`）与内置
Pack 同样不受限制：前者是用户自己装的，后者随内核分发。

> 未信任时**不会静默跳过**：启动会打印告警，说明目录、原因与开启命令。
> 静默执行与静默跳过同样糟糕——前者是漏洞，后者让人以为 Pack 生效了。

> **v0.16.0 补充**：受控 API（`ctx.readJson` / `writeJsonAtomic` / `fetch` / `env` / `audit` / `storage`）
> 现在按 `manifest.permissions` **强制**（见 §2、§3）。但 pack.mjs 仍由宿主**同进程** `import()`——
> 直接 `import node:fs`、全局 `fetch`、`process.env` 不受内核约束（进程级隔离未做，见 §10）。
> 因此**信任门仍是必需的主边界**：它拦的是「未经你同意就执行任意 Node 代码」，permissions 只管
> 受控 API 的访问；两者不是替代关系。

---

## 2. `pack.json`（manifest）

```jsonc
{
  "apiVersion": 1,                       // 必填：本 Pack 面向的 Pack API 主版本
  "name": "tcm",                         // 必填：唯一名（[a-z0-9-]{2,32}）
  "displayName": "中医垂域层",
  "version": "0.2.0",                    // 必填：Pack 自身版本（semver）
  "engines": { "mingdao": ">=0.5 <0.7" },// 必填：兼容的内核版本窗口
  "description": "中医问诊采集 / 复诊四态 / 回访追踪",
  "author": "…",
  "license": "private",

  "permissions": {                       // 对**受控 API** 强制（见下方：直接 node 访问仍不隔离）
    "fs": ["$PACK_DIR/notes", "~/tcm-data"],   // 目录/文件前缀；相对 packDir；支持 ~ / $HOME / <home> / $PACK_DIR
    "net": ["dify.example.com", "*.example.com"], // 主机名（精确或 *.通配）；仅 http/https
    "env": ["DIFY_API_KEY"]              // 环境变量键名（精确、区分大小写）
  },

  "budget": {                             // 可选：Pack 级预算（v0.5.0 A4.5）
    "dailyYuan": 20,                      // 该 Pack 当日模型调用费用上限（元）；经 toolCtx.llm 归因统计
    "action": "block"                     // 超限处理：block（阻止调用，默认）/ warn（放行并提示）
  },

  "contributes": {
    "tools": true,                       // 由 pack.mjs 提供
    "provider": "dify",                  // 复用/覆盖 Provider 名
    "presets": ["presets/tcm.json"],
    "promptSections": ["prompts/tcm-domain.md"],
    "constraints": ["constraints.json"],
    "skills": ["skills/tcm-intake"],
    "commands": ["tcm:recall", "tcm:followup"]
  }
}
```

**校验规则（加载时即失败并告警，绝不崩启动）：**
> ### `permissions` 的强制语义（v0.16.0 更正；替代 v0.6.2「只是声明」的口径）
>
> **已强制（fail-closed）**：`pack.mjs` 通过宿主注入的**受控 API** 访问资源时，按 `manifest.permissions`
> 判定，未声明 / 空数组 / 越界一律拒绝（返回可读错误 + `console.warn` + 写 `audit.jsonl`，见 §3）：
>
> | 能力 | 受哪条声明约束 | 规则 |
> | --- | --- | --- |
> | `readJson` / `writeJsonAtomic` | `permissions.fs` | 目录/文件前缀；相对路径按 packDir 解析；realpath 后比较（不存在的写目标取最近存在父目录）；`..` 逃出前缀、符号链接逃逸、前缀边界（`/a/b` 不命中 `/a/bcv`）均拒绝 |
> | `fetch` | `permissions.net` | 仅 `http`/`https`；主机名精确命中或 `*.example.com` 通配；重定向逐跳复检；未声明直接拒绝（**不会调用 fetch**） |
> | `env` | `permissions.env` | 键名精确匹配（区分大小写）；未声明拒绝 |
> | `storage` | 不依赖 `permissions.fs` | 只允许 `<MINGDAO_HOME>/packs/<name>/data/` 内；`..`、绝对越界、符号链接逃逸拒绝 |
> | `audit` | 无（始终允许） | 写 `audit.jsonl`，自动带 `pack` 名并脱敏 |
>
> **未隔离（同进程，内核不拦截）**：`pack.mjs` 由宿主同进程 `import()`，直接 `import node:fs` /
> 全局 `fetch` / `process.env` 以及任意其它 Node API **不受** `permissions` 约束。
> 进程级隔离（worker_threads / 子进程 + JSON-RPC 代理）**尚未实现**，列入 §10 遗留项。
>
> **所以**：
> 1. 受控 API 的拒绝是真实的——走 `ctx` / `toolCtx` 能力就按声明放行/拒绝（fail-closed）；
> 2. 但不要把它当沙箱——恶意 Pack 仍可绕过受控 API 直接访问宿主资源；
> 3. 安装第三方 Pack 仍须人工审阅 `pack.mjs` + `mingdao pack trust` 信任门（§1.1）；
> 4. 加载时保留**静态对照扫描**：若 `pack.mjs` 直接用到未声明能力（直接 `fetch(` / 字面量 URL → net、
>    `fs.xxx` → fs、`process.env` → env），启动告警会说明「受控 API 已强制、直接访问仍不强制」；
>    `ctx.fetch(` / `toolCtx.fetch(` 视为受控 API，不算直接全局 fetch；
> 5. `mingdao pack verify <dir> --isolation`（纯静态，不执行代码）或 `--runtime`（先打印同一份静态报告，
>    再 import `pack.mjs` 做运行时契约校验）输出隔离等级报告：声明权限 / 受控能力面 / 未隔离边界 / 静态扫描发现。
>
> 历史备注：v0.6.2 第三方审计（P2-1）指出当时 `permissions` 全仓无执行点；v0.16.0 之前本文一直如实标注
> 「仅声明、内核不强制」。本版起上表所列受控 API 已真正强制；其余边界仍如实列在 §10。

- `apiVersion` 不在内核支持列表 → 拒绝加载，提示升级内核或降级 Pack；
- `engines.mingdao` 与本内核版本不匹配 → 拒绝加载；
- `name` 冲突 / 保留名（`mcp`、`core`）→ 拒绝；
- `permissions.fs` 越出 `config.fsAllowDirs` → **尚未交叉校验**（`config.fsAllowDirs` 是内置 fs 工具的目录围栏；
  Pack 的 `permissions.fs` 目前只按自身声明前缀强制，二者不取交集——列在 §10）；
- `permissions` 形状：键名限 `fs` / `net` / `env`，值必须是字符串数组；非法/无法归一化的项**不生效**
  （fail-closed，并在加载时告警，例如 `net` 里的 `ftp://`、裸 `*`）；
- 任何 contributions 声明但文件缺失 → 拒绝该条并告警，其余继续。

---

## 3. `pack.mjs`（contributions）

```js
// 垂域 Pack 入口：纯 ESM，**不引入任何 npm 依赖**（与内核同约束）
export const apiVersion = 1;

export function createPack(ctx) {
  // ctx（宿主注入，**冻结只读** + 受控能力；完整清单/规则见 §3.1）：
  //   ctx.home / ctx.packDir / ctx.packName / ctx.workingDir   只读路径信息
  //   ctx.cfg             生效配置的**脱敏**只读快照（深冻结；apiKey 等已掩码）
  //   ctx.log(msg)        写入内核日志（[pack:<name>]，自动脱敏）
  //   ctx.readJson(p) / ctx.writeJsonAtomic(p, value)   受 permissions.fs 强制
  //   ctx.fetch(url, opts) 受 permissions.net 强制（直接全局 fetch 不受约束）
  //   ctx.env(key)        受 permissions.env 强制
  //   ctx.audit(entry)    写审计事件（自动带 pack 名，自动脱敏）
  //   ctx.storage         包私有持久化命名空间（<home>/packs/<name>/data/）
  //   ctx.llm             装载期**不可用**：调用会抛错（无 agent/Provider 上下文）——
  //                       模型调用请在工具执行期用 toolCtx.llm(...)（见 §5）
  return {
    tools: [
      {
        name: 'intake_collect',            // 内核自动加前缀：pack__tcm__intake_collect
        description: '中医问诊采集：缺失必填项必须继续追问，不得编造。',
        parameters: { type: 'object', properties: { patientId: { type: 'string' } }, required: ['patientId'] },
        readOnly: false,                   // 进权限引擎；readOnly 的进只读档与只读子代理
        // 声明本工具受哪些约束（约束引擎在 PreToolUse / PostToolUse 强制）
        constraints: ['ten-questions-complete', 'no-cross-patient'],
        async run(args, toolCtx) {         // toolCtx = ctx 的受控能力 + dispatch 工具档字段（含实时 signal；见 §3.1）
          // 受控读：{ ok:true, data } | { ok:false, error }，**不抛异常**；越权时 error 带 code='PACK_PERMISSION_DENIED'
          const prevRes = await toolCtx.readJson(`~/tcm-data/intake/${args.patientId}/latest.json`);
          const prev = prevRes.ok ? prevRes.data : null;
          const saved = await toolCtx.storage.writeJsonAtomic(`${args.patientId}.json`, { prev });
          if (!saved.ok) return { ok: false, error: saved.error };
          const summary = await toolCtx.llm({ model: 'deepseek-v4-flash', system: '…', user: '…' });
          return { ok: true, output: '…', data: { prev, summary } };  // data 不进模型上下文，仅供 UI/约束
        },
      },
    ],

    // 领域提示词段：注入系统提示的独立段落（预设/记忆/技能之后，可声明顺序）
    promptSections: [{ id: 'tcm-domain', order: 100, content: '你是中医知识工作助手，不输出诊疗结论。' }],

    // 领域约束（见 §4）
    constraints: [
      { id: 'no-diagnosis-conclusion', kind: 'output-forbid', pattern: '有效|好转|治愈|确诊为', action: 'block' },
      { id: 'ten-questions-complete', kind: 'completeness', tool: 'intake_collect',
        fields: ['zhushu','zhenduan','hanre','han','toushen','erbian','yinshi','xiongfu','kouke','jiubing'],
        onMissing: 'reject' },
      { id: 'no-cross-patient', kind: 'tool-arg-require', tool: 'intake_read', requireArg: 'patientId', action: 'block' },
    ],

    // 可选：领域记忆条目的结构（内核按此做语义检索与注入）
    memorySchema: { fields: ['patientId', 'fact', 'source', 'at'] },
  };
}
```

### 3.1 受控能力面（v0.16.0 实现并已强制）

以下能力由宿主注入到**装载期 `ctx`**（`createPack(ctx)`）与**工具期 `toolCtx`**（`run(args, toolCtx)`）：
每次调用都按该 Pack 的 `manifest.permissions` 判定，**fail-closed**（未声明/空数组/越界 = 拒绝）。

**统一错误口径**：受控能力**不抛异常**，失败返回 `{ ok:false, ... }`；权限拒绝统一为

```js
{
  ok: false,
  code: 'PACK_PERMISSION_DENIED',
  error: 'Pack「<name>」无权访问 <capability>：<请求值> <原因>（permissions 已声明：<声明值或「（未声明）」>）',
  capability: 'fs.read' | 'fs.write' | 'net.fetch' | 'env' | 'storage.read' | 'storage.write',
  requested: '请求值（截断/原样）',
  declared: ['已声明的 raw 值'],
}
```

每次拒绝都会：① `console.warn('[pack:<name>] ⚠ …')`；② 尽力写一条 `audit.jsonl`
（`kind:'pack-permission-denied'`，含 `pack` / `capability` / `requested` / `declared` / `error`）。
非权限失败（文件不存在、坏 JSON、网络错误、超时）同样返回 `{ ok:false, error }`，但不带 `PACK_PERMISSION_DENIED`。

| 能力 | 位置 | 签名 / 返回 | 强制规则与边界 |
| --- | --- | --- | --- |
| `readJson(path)` | `ctx` / `toolCtx` | `Promise<{ok:true,data,path} \| {ok:false,error}>`；JSON 解析失败/读取失败返回 `{ok:false,error}` | `permissions.fs`（read）。相对路径按 **packDir** 解析；支持 `~` / `$HOME` / `<home>` / `$PACK_DIR` 前缀展开；经 **realpath**（不存在的目标取最近已存在祖先）后必须落在某个声明前缀内；前缀按路径分隔符边界比较（`/a/b` 不命中 `/a/bcv`）；文件级声明只放行该文件本身；`..` 逃出 / 符号链接逃逸 / NUL 一律拒绝 |
| `writeJsonAtomic(path, value)` | `ctx` / `toolCtx` | `Promise<{ok:true,path} \| {ok:false,error}>`；临时文件 + rename 原子写，mode 0600 | `permissions.fs`（write）。路径规则同上；父目录不存在时**仅在允许前缀内**递归创建（父目录也过白名单）；失败不留半截文件 |
| `fetch(url, opts?)` | `ctx` / `toolCtx` | `Promise<{ok:true,status,contentType,output} \| {ok:false,error}>`；`output` 超 20K 截断；`opts`: `method`(GET/HEAD/POST/PUT/PATCH/DELETE)、`headers`、`body`、`timeoutMs`(默认 15000，上限 120000) | `permissions.net`。仅 `http`/`https`；主机名（小写、去尾点）**精确**命中或 `*.example.com` 通配（通配只匹配子域，不匹配裸域）；端口/路径不参与匹配；**重定向手动跟随（≤5 跳）并逐跳复检白名单**；未声明域/非 http(s) 直接拒绝且**不会调用全局 fetch**；继承 `toolCtx.signal`（实时 getter）以支持停止/看门狗。⚠ 不走内置 `safe-fetch` 的 DNS/IP 钉扎与 `config.net` 出网闸门；受控 `fetch` 的账本 `purpose` 强制入账也未实现（§10） |
| `env(key)` | `ctx` / `toolCtx` | 同步 `{ok:true,key,value:string\|null} \| {ok:false,error}`（未设置 → `value:null`） | `permissions.env`；键名 `trim` 后**精确匹配**（区分大小写，不支持前缀/通配）；未声明拒绝 |
| `audit(entry)` | `ctx` / `toolCtx` | 同步 `{ok:true} \| {ok:false,error}` | 不受 permissions 约束（始终允许）。写 `audit.jsonl`；`pack` 强制为当前 Pack、`at` 由宿主写入（调用方不可覆盖）；`kind` 默认 `'pack-audit'`；整条记录经 `redactSecrets` 脱敏 |
| `storage` | `ctx` / `toolCtx` | `{ dir, readJson(name), writeJsonAtomic(name, value) }`（前两者返回同 readJson/writeJsonAtomic 形状） | 私有目录 **`<MINGDAO_HOME>/packs/<name>/data/`**；相对 name 以该目录为基准；不依赖 `permissions.fs`；仅允许该目录内，`..` / 绝对越界 / 符号链接逃逸拒绝；`dir` 在首次写入时按需创建 |
| `toolCtx.llm(opts)` | **仅工具执行期** | 见 §5 | 统一模型出口：自动入账/护栏/Pack 预算；**不属 fs/net/env 白名单**（由 agent 注入）。装载期 `ctx.llm` 不可用：调用会**同步抛错**（`code:'PACK_CTX_LLM_UNAVAILABLE'`，消息指向 `toolCtx.llm`），不会让装载静默成功 |
| `home` / `packDir` / `packName` / `workingDir` / `log(msg)` | `ctx` / `toolCtx` | 只读字符串 / 函数 | `ctx.workingDir` 取挂载时工作目录；`log` 输出 `[pack:<name>]` 并脱敏；不授予任何权限 |
| `cfg` | `ctx` / `toolCtx` | 冻结对象 | 装载期 `ctx.cfg` = 生效配置的**脱敏**只读快照（深冻结）；工具期 `toolCtx.cfg` 沿用 dispatch 工具档裁剪（`sandbox` / `fsAllowDirs` / `bashEnvKeep` / `bashEnvFilter`） |

**工具期 `toolCtx` 的形状**：`run(args, toolCtx)` 拿到的是在 dispatch 传入的**第三方档冻结 toolCtx**
之上追加本 Pack 受控能力后的**冻结对象**：
- 保留 dispatch 给的工具档字段：`cwd` / `workingDir` / `cfg`（裁剪）/ `todos` / `readCache` / `undoStore` / `llm`；
- 追加 per-pack 能力：`readJson` / `writeJsonAtomic` / `fetch` / `env` / `audit` / `storage` + `home` / `packDir` / `packName` / `log`；
- **实时 getter 转发**：若上游给 toolCtx 加了 `signal` 等 getter（abort-tools T-0），包装层按属性描述符转发、
  每次读取取最新值（不是一次性展开的快照）；
- 不转发/不泄漏 `permission` / `spawnTask` / `provider` / `io`；赋值新字段或改写属性会抛 `TypeError`。

**命名与隔离**
- 所有 Pack 工具在内核注册为 `pack__<packName>__<toolName>`，避免跨 Pack 与内置冲突；
- 权限规则、审计事件、费用分账、UI 卡片全部带 `pack` 维度；
- Pack 之间默认互不可见（除非 manifest 显式 `dependsOn`）。

> **边界再强调一次**：上表所有强制都只覆盖**受控 API**。Pack 若直接 `import node:fs`、调用全局 `fetch`、
> 读取 `process.env`，内核**不拦截**（同进程）。`pack verify --isolation` 的报告会把这条边界和静态扫描发现一起打印出来。

---

## 4. 约束引擎 v1

约束是**内核级强制**，不是提示词建议。执行时机三处：

| 时机 | 可用的 kind | 行为 |
| --- | --- | --- |
| PreToolUse | `tool-deny`、`tool-arg-require`、`arg-forbid`、`confirm` | 前三个命中即阻止执行，回填工具错误给模型，写审计；`confirm` 见下方说明 |
| PostToolUse | `completeness`、`result-forbid` | `completeness` 缺项 → 拒绝该工具结果，要求模型补采；`result-forbid` → 屏蔽结果并提示 |
| 输出前 | `output-forbid`、`require-citation`（❌ **未实现，见 §4.1，请勿依赖**：`KINDS` 里没有它，写进 Pack 会被判 kind 非法、整个 Pack 装载失败） | 命中 → 按 `action` 处理：`block`（改为固定合规文案）/ `block-and-rewrite`（再请求一次修正）/ `warn`（放行并标注） |

**`confirm`（v0.6.4 起真正求值）**：即使在 `auto` 权限档位下，命中的工具调用也**必须**先得到人工确认才执行
——它的存在意义正是「权限已经放行，领域还要再问一次」。两种情形一律按 fail-closed 阻止：

- 用户答否；
- 当前环境**无法交互**（`-p` 单次提问、调度任务、子 Agent 等）——拿不到确认即不执行，
  与权限引擎在同类情形下「按拒绝处理」保持同一口径。

求值顺序上，`tool-deny` / `tool-arg-require` / `arg-forbid` **永远先于** `confirm`，
因此把 `confirm` 写在 `tool-deny` 之前不会遮住后者。

> `confirm` 在 v0.5.0–v0.6.2 之间是 `KINDS` 里的一个字符串：能通过装载校验、会被计入约束条数
> （于是 `active=true`），但引擎里没有任何一处求值它——作者以为「这条工具要人工确认」，实际零效果。
> 这是「红线静默消失」，与本文档的 fail-closed 声明相反；v0.6.4 补齐实现并补了回归断言。

约束事件统一结构（进执行账本）：

```jsonc
{ "at": 1757…, "id": "no-diagnosis-conclusion", "pack": "tcm", "constraint": "no-diagnosis-conclusion",
  "kind": "output-forbid", "stage": "pre-output", "action": "block-and-rewrite",
  "matched": "好转", "session": "…", "model": "deepseek-v4-flash" }
```

> `id` 自 v0.6.4 起写入事件。此前事件只有 `constraint` 字段，而账本与回放两处消费方都读 `id`，
> 于是「是哪条红线拦的」在账本里恒为 `null`——不报错、只输出 null，任何断言都不会失败。

**字段要求（v0.6.0 起在装载时强制校验，写错不会静默失效）**

| kind | 必填 | 说明 |
| --- | --- | --- |
| `tool-deny` | `tool` | |
| `tool-arg-require` | `tool`、`requireArg` | |
| `arg-forbid` | `tool`、`arg`、`pattern` | `pattern` 必须是**合法且非空**的正则 |
| `output-forbid` | `pattern`、`action` | 同上 |
| `result-forbid` | `tool`、`pattern` | 同上 |
| `completeness` | `tool`、`fields[]` | |
| `confirm` | `tool` | 无 `tool` 的 `confirm` 在 `toolMatches` 里恒不命中，等于红线不存在，故装载即拒绝 |

**pattern 写错会怎样（这一条值得单独读）**：v0.5.0 的行为是**静默放行**——
`arg-forbid` 给一个非法正则时求值失败、`re` 为 null，红线**永不命中**且不进 `invalid` 列表，
作者以为自己有红线、实际没有；给一个缺失的 pattern 则退化成 `new RegExp('')`（匹配一切），
比本意严得多。这与「fail-closed」的原则直接矛盾。v0.6.0 起：

1. **装载即拒绝**：`pack.json`/`pack.mjs` 里 pattern 类约束的 pattern 缺失或非法 → Pack 装载失败
   并给出可操作的错误（`pack verify` 是下游 CI 门禁，因此拼写错误在 CI 就会被拦下）；
2. **运行期 fail-closed**：作用域限于某工具的 `arg-forbid` / `result-forbid` 若 pattern 仍然坏掉
   （例如绕过装载校验直接传约束），只阻断**那个工具**并明说「配置有误」，而不是放行、也不是拦下全部；
3. `output-forbid` 的 pattern 坏掉时不进生效集合（否则「一个正则写错」会变成「整个会话无法输出」），
   但会被计入 `invalid` 并在装载/校验时报告。

**设计原则**
- 约束**只能收紧、不能放松**权限（约束不授予任何权限）；
- 约束失败**默认 fail-closed**（拿不准就阻断并提示），与 hooks 同口径；
- 每条约束必须有 `id`，便于审计与测试；
- 约束 kind 的**唯一来源**是引擎（`src/constraints.js` 的 `KINDS`）。此前 `packs.js` 另有一份副本，
  已经真实漂移并导致下游照契约写的 `result-forbid` 被判「kind 非法」而整包装载失败。

**§4.1 已知缺口（v1 契约中列出、但尚未实现——请勿依赖）**

| 项 | 状态 |
| --- | --- |
| `require-citation`（输出前 kind） | ❌ **未实现**。当前 `KINDS` 中没有它，写进 Pack 会被判 kind 非法。需要先定「什么算引用来源」的规格（与下游一起定），故不在此处擅自实现 |
| `mingdao constraint test <pack>` | ❌ **未实现**。目前请用 `pack verify`（静态校验）+ 自己写的反例测试 |

> 把缺口写在契约里而不是留在文档里当承诺：下游按本文档迁移时，能一眼看到哪些不能依赖。

---

## 5. 统一模型出口 `toolCtx.llm()`（装载期 `ctx.llm` 不可用）

Pack 内**禁止**自己 `fetch` 模型接口（否则费用隐身、护栏失效、无法归因）。统一走工具执行期的 `toolCtx.llm()`：

```js
const out = await toolCtx.llm({
  model: 'deepseek-v4-flash',
  system: '…', user: '…',
  maxTokens: 2000,
  reasoningEffort: 'off',        // 复用内核的模型能力表与参数校验
  json: true,                    // 结构化输出：内核发 response_format=json_object，并把回复解析到 data
  purpose: 'patient-extract',    // 归因标签（进账本与分账）
});
// → { text, data, usage: { prompt_tokens, completion_tokens, prompt_cache_hit_tokens, … } }
```

> **v0.16.0 更正**：此前本文把入口写成 `ctx.llm()`。实际上 `createPack(ctx)` 装载期**没有 agent/Provider
> 上下文**，`ctx.llm` 现在是一个**明确抛错**的函数（`code:'PACK_CTX_LLM_UNAVAILABLE'`，错误消息指向
> `toolCtx.llm`）——不会让装载静默失败，也不会假装可用。真正可用的模型出口是**工具执行期**的
> `toolCtx.llm()`（由 agent 注入到第三方档工具 ctx，包装层原样保留）。`toolCtx.llm` **不属** fs/net/env
> 白名单（它是内核算账/预算链路的一部分，不是资源访问权限）。

内核在 `toolCtx.llm()` 内自动完成：
1. 走 `resolveProviderConfig` 与 Provider 重试/超时策略；
2. usage 并入当前回合 → **今日费用、缓存命中率、峰谷、日费用护栏全部生效**；
3. 分账维度记录 `(pack, tool?, purpose, model, session)`；
4. 写审计事件（脱敏）；
5. 受当前权限模式与预算约束（超预算按护栏 action 处理）。

> 这一条直接修复「域内调用 `usage: 0`」问题——**Pack 内不可能再有隐身花费**。

### Pack 级预算

manifest 可声明 `budget.dailyYuan` + `budget.action`。超限时 `toolCtx.llm()` 在**发起调用前**拦截
（`action: block`）或放行并告警（`action: warn`），粒度到 Pack 而非整个进程——
垂域团队能为自己包住的模型调用单独设上限，不必与宿主的日费用护栏争额度。
查看某 Pack 今日花费：`mingdao cost --by pack`。

---

**`json: true` 的确切语义（v0.6.0 更正）**：内核会带上 `response_format: {type:'json_object'}`，
并把回复解析到 `data`——解析方式与下游 `deepseekJson` 同款：取文本里**第一个 `{` 到最后一个 `}`**
再 `JSON.parse`。两点请注意：
- **不重试**（此前文档写「负责解析与重试」，重试并不存在）；
- 解析失败时 `data` 为 **null**，**不抛错**——因此调用方自己判断 `data` 是否为空，
  不要把「拿不到结构化结果」当成异常路径。

## 6. 兼容性与版本策略

| 内核版本 | Pack API | 承诺 |
| --- | --- | --- |
| 0.5.x | v1 | 冻结；minor 只增不改；Pack 无需改动即可升级 |
| 0.6.x | v1 | 继续支持（窗口 = 最近 2 个 minor） |
| 0.16.x | v1 | **只增不改**：新增受控能力面 `ctx`/`toolCtx` 的 readJson / writeJsonAtomic / fetch / env / audit / storage，并按 `permissions` 强制（fail-closed）；`pack verify --isolation` 静态隔离等级报告；不使用新能力、仍走直接 node 访问的旧 Pack 行为不变（只是告警口径更准确）；进程级隔离仍未做（§10） |
| 1.0.x | v2（若需要） | major 升级，提供迁移指南 + codemod（可行时） |

**下游义务**：在 `pack.json` 声明 `apiVersion` 与 `engines.mingdao`，并把 `mingdao pack verify` 放进 CI。

> v0.6.4 更正：此前帮助文本写的是"只做静态校验"，实现却会 `import pack.mjs` —— 于是按文档把
> `pack verify` 当 CI 门禁，等于**在 CI 上执行被审仓库的任意 Node 代码**（且不经 `pack trust` 信任门）。
> 现在默认确实是静态的；约束与提示词段的合法性由代码产出，静态阶段无法校验，需要那种覆盖请显式加 `--runtime`。
>
> v0.16.0 补充：`--runtime` 的语义**不变**——会 import `pack.mjs` 做运行时契约校验；它现在会先打印一份
> **纯静态**的隔离等级报告（报告本身不执行 Pack 代码）。只要报告、不执行代码请用 `--isolation`。

**上游义务**：任何 Pack API 变更必须同步更新本文 + 兼容性矩阵 + `docs/internal/CHANGELOG-PACK.md`。

---

## 7. CLI

```bash
mingdao pack list                 # 已加载 Pack / 来源 / 版本 / 兼容状态
mingdao pack verify <dir>         # **静态**校验（manifest + 文件齐全 + pack.mjs 存在性）——**不执行 Pack 代码**，下游 CI 门禁用这个
mingdao pack verify <dir> --isolation  # **纯静态**「隔离等级报告」：声明的 permissions / 受控能力面 / 未隔离边界 / 静态扫描发现——**不执行 Pack 代码**
mingdao pack verify <dir> --runtime    # **先打印静态隔离等级报告**，再 import pack.mjs 验证运行时契约（**会以完整 Node 权限执行 Pack 代码**，仅在你审过代码时用）
mingdao pack new <name>           # 脚手架
mingdao pack info <name>          # 贡献面：工具/约束/提示词段/权限/费用统计（未信任的项目级 Pack 拒绝加载，见下）
mingdao pack test <name>          # 跑内置反例样本（约束 + 工具契约）
mingdao constraint test <name>    # 单独跑约束反例
```

> v0.6.5 更正：`pack info` 会 `import pack.mjs`（＝执行 Pack 代码），但此前**没有**经过 `pack trust`
> 信任门——于是"clone 一个仓库 → `pack list` 明明写着 ⛔ 未信任 → 换个 `pack info` 就执行了"。
> 现在它与挂载路径同口径：**未信任则拒绝加载**并给出 `mingdao pack trust <目录>` 指引、退出码非 0；
> 这与 `pack verify` 默认静态是同一个原则——**"看一眼"不该等于"执行它"**。

> v0.16.0：`pack verify <dir> --isolation` 与 `--runtime` 打印的**隔离等级报告**包含：
> ① 声明权限（`permissions.fs/net/env` + 归一化后的前缀/域名/键）；② 受控能力面（已强制，逐项列出边界）；
> ③ 未隔离的直接访问（同进程：`import node:fs` / 全局 `fetch` / `process.env` 不受约束）；
> ④ 静态扫描发现（源码直接用了哪些能力、是否未声明；`ctx.fetch(`/`toolCtx.fetch(` 算受控 API 不算直接 fetch）。
> 报告是**启发式静态信息**，不是行为证明；`--isolation` 绝不 import `pack.mjs`。`--runtime` 在报告之后
> 仍会 import `pack.mjs`（既有 H-9 opt-in 语义），因此**不要把 `--runtime` 误当静态校验**。

---

## 8. 与现有扩展点的关系（不替代，只补位）

| 现有扩展点 | 定位 | Pack 的关系 |
| --- | --- | --- |
| 自定义 Provider（`providers/*.mjs`） | 接入非 OpenAI 兼容协议 | Pack 可**贡献** Provider，但域逻辑不应再写进 `chat()` |
| Agent Preset（JSON） | 声明式智能体（提示词+工具白名单+权限+模型） | Pack 可携带 Preset；Preset 仍是用户可选的「档位」 |
| `registerTool`（程序化） | 单工具注册 | Pack 是其**批量 + 声明式 + 可分发**的封装（内核内部仍走 `registerTool`） |
| `config.tools`（shell 包装） | 无代码的简单工具 | 保持不变（零代码场景）；需要状态/约束/归因时用 Pack |
| Hooks | 生命周期拦截（外部进程） | 约束引擎是**进程内、可移植、可测试**的规则层；Hooks 仍可叠加 |

---

## 9. 关键决策（✅ 已拍板 2026-09-11，v1 冻结）

1. **Pack 不得覆盖内置同名 Provider**——只允许新增。理由：内置 Provider 名称是内核契约的一部分，允许覆盖会让「内核行为」变成 Pack 可劫持的对象，安全与可预测性都受损。同名冲突在 `pack verify` 与加载时都会被拒绝并给出明确原因。
2. **`block-and-rewrite` 的修正请求计费归 Pack**。理由：修正是 Pack 的约束触发的额外开销，归到 Pack 才能让垂域团队看到「自己的红线花了多少钱」，也让 Pack 级预算真实反映其成本。
3. **Pack 内 `fetch` 允许，但必须**：① 目标在 `permissions.net` 白名单内——**v0.16.0 起对受控 API `ctx`/`toolCtx.fetch` 已强制**（仅 http/https、精确/通配 host、逐跳重定向复检；未声明直接拒绝且**不调用 fetch**）；**直接全局 `fetch` 仍不受约束**（同进程，见 §10）；② 调用强制入账（`purpose` 标记）并可审计——⚠ **仍未实现**（内核只做静态提示；受控 fetch 的账本 `purpose` 强制入账未做）；③ `mingdao pack verify` 对「直连模型端点」的 `fetch` 给出静态告警（引导改用 `toolCtx.llm()`）——**已实现**（v0.16.0 起 `ctx.fetch(`/`toolCtx.fetch(` 视为受控 API，不误报为直接 fetch）。理由：部分垂域必须直连业务系统（HIS/ERP），一刀切禁止会把 Pack 逼回 Provider 里写 `chat()` 的老路——那正是本设计要消灭的形态。

### 仍未定（不阻塞 v1，随 v0.5.x 落地）

- Pack 私有存储是否加密（医疗/法律 PII）→ **仍未实现**（v0.16.0 现状：`<home>/packs/<name>/data/` 明文 JSON，0600 权限）。
- `npm:` 来源的离线缓存策略（内网无 npm 时的分发）→ **仍未实现**。

---

## 10. 隔离边界与遗留项（v0.16.0 现状）

**先记结论：受控 API 强制 ≠ 进程沙箱。** 下表是 v0.16.0 发布时的真实边界：

| 边界 | 状态 | 说明 |
| --- | --- | --- |
| 受控 API 按 `permissions` 强制（readJson / writeJsonAtomic / fetch / env / storage） | ✅ v0.16.0 | fail-closed；拒绝返回 `PACK_PERMISSION_DENIED` + 未声明/越界文案 + `console.warn` + `audit.jsonl` |
| `pack verify --isolation` 静态隔离等级报告 | ✅ v0.16.0 | 不 import `pack.mjs`；输出声明权限 / 受控面 / 未隔离边界 / 静态扫描发现 |
| `pack verify --runtime` 运行时契约校验 | ✅ 既有（H-9 opt-in） | 先打印静态报告，再 `import pack.mjs`；**会执行 Pack 代码** |
| Pack 工具进 `worker_threads` / 子进程（真隔离） | ❌ 未做 | 进程级隔离 + 宿主代理 fs/net/env；路线图阶段 1 剩余项，留 v0.16.x–v0.17 |
| 直接 `import node:fs` / 全局 `fetch` / `process.env` 的拦截 | ❌ 未做 | `pack.mjs` 与宿主同进程；静态扫描只能提示，不能阻止；信任门仍是主边界 |
| `permissions.fs` 与 `config.fsAllowDirs` 交叉校验 | ❌ 未做 | Pack 的 `permissions.fs` 只按自身声明前缀强制，不与全局目录围栏取交集 |
| 受控 `fetch` 的 SSRF/私网/元数据防护与 `config.net` 出网闸门 | ❌ 未接入 | 只按 `manifest.net` 域名白名单 + 重定向逐跳复检；不走 `safe-fetch` 的 DNS/IP 钉扎与内置出网闸门 |
| 受控 `fetch` 的账本 `purpose` 强制入账 | ❌ 未做 | 只做静态提示；模型调用请走 `toolCtx.llm()`（已入账/受预算约束） |
| 注册表 `sha256` + `ed25519` 签名 | ❌ 未做 | 当前边界是内容指纹信任门（§1.1）+ 人工审阅 |
| `storage` 加密（医疗/法律 PII） | ❌ 未做 | 明文 JSON，0600 文件权限；加密方案仍待定 |
| realpath 检查与文件操作之间的 TOCTOU 窗口 | ⚠ 同进程无法根除 | 受控 `readJson` / `writeJsonAtomic` 在检查后执行 fs 操作；同进程恶意代码可并发替换路径，句柄级校验/进程隔离是后续工作 |
| 装载期 `ctx.llm` 延迟绑定 | ❌ 不做 | 装载期不可用：调用会抛错并指向 `toolCtx.llm` |
| 真实中医 Pack 临床评测 | ⚠ 参考实现 | `examples/packs/tcm-intake` 是 opt-in 领域参考 Pack（默认不自动挂载，配置 `packs: ["./examples/packs/tcm-intake"]` 启用）（十问完整性 / 跨患者 / 结论性措辞 + 受控 API + `eval/cases.json` 样例），不是临床验证产品 |

**给下游的选型建议**：需要强隔离时，不要把 `permissions` 当沙箱；把第三方 Pack 视为
「需要人工审阅的本地代码」，用 `mingdao pack trust` 管住项目级 Pack，并用
`mingdao pack verify --isolation` 检查声明与静态扫描的差距。
